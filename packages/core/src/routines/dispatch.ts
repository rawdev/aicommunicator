// 임무 번호와 임시 접속 표의 수명은 현재 실행의 한 번의 시도와 같다.
// 대화에 보내는 알림에는 임무 번호만 있다. 실제 입력은 지정된 대화가 읽는다.
import { randomBytes, randomUUID } from 'node:crypto';
import { flatten, running } from '@aic/protocol/routine';
import { backgroundPolicy, checkGrant, type PermissionScope } from '../background/permissions.ts';
import { recording } from '../background/records.ts';
import { openBackgroundStep, type StepRecorder } from '../background/tools.ts';
import { AicError } from '../engine/engine.ts';
import { RUN_LEAVE_MS, type BackgroundEnd, type BackgroundRunner, type RunTicket } from '../turns/background.ts';
import { answerStep, parseAnswer, stopAt, type Job } from './machine.ts';
import { instructions } from './prompt.ts';
import { hash, type Binding, type RoutineRoles } from './roles.ts';
import type { Execution } from './store.ts';

export type Delivery = {
  data?: string;
  roles: RoutineRoles;
  runner: BackgroundRunner | null;
  url: () => string;
  ended: (id: string) => void;
  notify: (document: string, chat: string) => void;
  log: (line: string) => void;
};
type Task = { e: Execution; job: Job; id: string; scope: PermissionScope | null; recorder?: StepRecorder };
type Process = Task & { ticket: RunTicket; secret: string; grace?: NodeJS.Timeout };
const denied = () => new AicError('PERMISSION_DENIED', 'This step is not assigned to this chat or this request has expired.', 'routine_inactive');
const stepOf = ({ e, job }: Task) => flatten(e.design.plan.steps).find(s => s.key === job.key)!;
// 일부 프로그램은 종료할 때 권한 거절을 알린다. 중단된 프로그램의 잠정 결과를 다음 단계에 쓰지 않는다.
export function needsExitCheck(seat: Binding) {
  const allow = seat.grant?.allow;
  return !!(allow?.webFetch || allow?.webSearch || allow?.readFolder || allow?.save);
}
export type ChatAction =
  | { action: 'read' }
  | { action: 'save'; title: string; text?: string; preview?: boolean }
  | { action: 'submit'; result: string };

export class Dispatcher {
  private readonly starting = new Set<string>();
  private readonly programs = new Map<string, Process>();
  private readonly chats = new Map<string, Task>();

  constructor(private o: Delivery & {
    active: (e: Execution) => boolean;
    save: (e: Execution) => void;
    drive: (e: Execution) => void;
  }) {}

  private valid(t: Pick<Task, 'e' | 'job' | 'id'>) {
    const { e, job, id } = t;
    return this.o.active(e) && running(e.machine.view.state) && e.machine.jobs[job.key] === job && job.id === id;
  }

  private block(t: Pick<Task, 'e' | 'job' | 'id'>, issue: string, reason?: string) {
    if (!this.valid(t)) return;
    stopAt(t.e.machine, 'paused', Date.now(), t.job.key, issue, reason);
    this.o.save(t.e);
    this.sync(t.e);
  }

  private recorder(t: Task): StepRecorder | undefined {
    const { e, job, scope } = t;
    const { grant } = e.seats[job.role];
    if (!scope || !grant?.allow.save) return;
    const active = () => this.valid(t) && !job.received && !!checkGrant(grant, scope, this.o.data ?? null);
    const recorder = recording(grant, this.o.data ?? '', active);
    const m = e.machine.view.marks[job.key];
    return {
      get saved() { return [...(m.files ?? [])]; },
      previous: title => recorder.previous(title),
      save: (title, text) => {
        const name = title.trim().replace(/\.md$/i, '').toLowerCase();
        if (!active() || job.saving || job.titles?.includes(name) || (m.files?.length ?? 0) >= 5)
          throw new AicError('INVALID_INPUT', 'Do not repeat a saved document. At most five different titles are allowed.');
        // 쓰기 직전 표시를 먼저 남긴다. 코어가 이 사이에 꺼지면 사용자가 확인하기 전에는 재시도하지 않는다.
        job.saving = true;
        this.o.save(e);
        try {
          const saved = recorder.save(title, text);
          (job.titles ??= []).push(name);
          (m.files ??= []).push(saved.name);
          e.machine.view.files.push(saved.name);
          job.saving = false;
          this.o.save(e);
          return saved;
        } catch {
          this.block(t, 'file');
          throw new AicError('INVALID_STATE', 'Could not confirm this save. Check the folder before retrying.', 'routine_save');
        }
      },
    };
  }

  private accept(t: Task, raw: string) {
    if (!this.valid(t)) throw denied();
    const { e, job } = t;
    const answer = parseAnswer(e.design.plan, stepOf(t), raw);
    if (t.recorder && !t.recorder.saved.length && answer.status !== 'stuck')
      throw new AicError('INVALID_INPUT', 'Call save_file before submitting the recording result.');
    answerStep(e.design.plan, e.machine, job.key, answer, Date.now());
    this.o.save(e);
    this.o.drive(e);
  }

  private wait(t: Pick<Task, 'e' | 'job' | 'id'>, issue: string) {
    if (!this.valid(t)) return;
    const { view, jobs } = t.e.machine;
    const m = view.marks[t.job.key];
    const state = Object.keys(jobs).every(k => k === t.job.key || view.marks[k].state === 'waiting') ? 'waiting' : 'running';
    if (m.state === 'waiting' && m.issue === issue && view.state === state) return;
    view.state = state;
    if (m.state !== 'waiting') m.at = Date.now();
    Object.assign(m, { state: 'waiting', issue });
    this.o.save(t.e);
  }

  // 권한과 대화 상태를 읽는 사이에 멈추거나 역할을 바꾸면 이어서 보내지 않는다.
  private async prepare(e: Execution, job: Job) {
    const t: Task = { e, job, id: job.id, scope: null };
    if (this.starting.has(t.id)) return;
    this.starting.add(t.id);
    try {
      const { ai, chat } = e.seats[job.role];
      const m = e.machine.view.marks[job.key];
      m.ai = ai;
      if (chat) {
        const busy = await this.o.roles.available(e.design.document, chat);
        if (!this.valid(t)) return;
        const current = this.chats.get(chat);
        if (current?.id === t.id) {
          if (busy) {
            if (job.stage === 'read') {
              if (busy === 'offline') this.block(t, 'uncertain');
            } else this.wait(t, busy);
          } else if (job.stage === 'sent' && !busy && m.state === 'waiting') {
            Object.assign(m, { state: 'running', issue: undefined, at: Date.now() });
            e.machine.view.state = 'running';
            this.o.save(e);
            this.o.notify(e.design.document, chat);
          }
          return;
        }
        if (busy || current) return this.wait(t, busy ?? 'busy');
      }
      t.scope = await this.o.roles.permitted(e.design, job.role, e.seats[job.role]);
      if (!this.valid(t)) return;
      if (chat && this.chats.has(chat)) return this.wait(t, 'busy');
      t.recorder = this.recorder(t);
      if (job.stage === 'ready') {
        job.tries++;
        m.attempt = (m.attempt ?? 0) + 1;
        e.machine.view.calls++;
        job.stage = 'sent';
      }
      e.machine.view.state = 'running';
      Object.assign(m, { state: 'running', at: Date.now(), issue: undefined });
      this.o.save(e);
      if (chat) {
        this.chats.set(chat, t);
        this.o.notify(e.design.document, chat);
      } else this.startProgram(t);
    } catch {
      this.block(t, 'review');
    } finally {
      this.starting.delete(t.id);
    }
  }

  sync(e: Execution) {
    for (const p of this.programs.values()) if (p.e === e && !this.valid(p)) this.forget(p, true);
    for (const [chat, t] of this.chats) if (t.e === e && !this.valid(t)) {
      this.chats.delete(chat);
      this.o.notify(e.design.document, chat);
    }
    if (!this.o.active(e) || !running(e.machine.view.state)) return;
    for (const job of Object.values(e.machine.jobs)) {
      if (job.stage === 'ready' || e.seats[job.role].chat)
        void this.prepare(e, job).catch(() => this.o.log('Could not prepare an AI Agents step.'));
    }
  }

  private startProgram(t: Task) {
    const { e, job, scope } = t;
    const { grant } = e.seats[job.role];
    const runner = this.o.runner;
    if (!scope || !grant || !runner) return this.block(t, 'missing');
    const allow = checkGrant(grant, scope, this.o.data ?? null);
    const ticket = randomBytes(32).toString('hex'), id = randomUUID();
    const policy = backgroundPolicy(scope.kind, allow);
    const folder = allow.readFolder ?? null;
    const p: Process = { ...t, secret: hash(ticket), ticket: {
      id, chat: 'run:' + id, document: e.design.document, policy, folder, grantId: grant.id,
    } };
    this.programs.set(p.secret, p);
    const over = (end: BackgroundEnd) => queueMicrotask(() => this.over(p, end));
    try {
      runner.start({ id, engine: scope.engine, url: this.o.url(), ticket, prompt: instructions(e, job),
        account: scope.account, pays: scope.pays, model: scope.model, effort: scope.effort, folder, policy }, over);
    } catch { over({ cause: 'other', note: '' }); }
  }

  byTicket(ticket: string) {
    if (!/^[0-9a-f]{64}$/.test(ticket)) return null;
    const p = this.programs.get(hash(ticket));
    return p && this.valid(p) && !p.job.received ? p.ticket : null;
  }
  uses(id: string) { return [...this.programs.values()].some(p => p.ticket.id === id && this.valid(p)); }

  server(ticket: RunTicket) {
    const p = [...this.programs.values()].find(item => item.ticket === ticket);
    if (!p || !p.scope || !this.valid(p)) throw denied();
    const { e, job, scope } = p;
    const grant = e.seats[job.role].grant!;
    return openBackgroundStep({
      dataDir: this.o.data ?? '',
      current: () => this.valid(p) && !job.received ? { id: p.id, scope, grant } : null,
      recorder: p.recorder,
      validate: raw => parseAnswer(e.design.plan, stepOf(p), raw).status === 'stuck' ? 'stuck' : 'done',
      submit: (id, result) => {
        if (id !== p.id || !this.valid(p) || job.received) throw denied();
        // 프로그램이 종료할 때 알려 주는 도구 거절을 먼저 확인한다.
        job.received = result;
        this.o.save(e);
        p.grace = setTimeout(() => this.over(p, { cause: null, note: '' }, true), RUN_LEAVE_MS);
        p.grace.unref();
      },
    }).server;
  }

  private forget(p: Process, stop: boolean) {
    if (!this.programs.delete(p.secret)) return false;
    clearTimeout(p.grace);
    this.o.ended(p.ticket.id);
    if (stop) {
      try { this.o.runner?.stop(p.ticket.id); } catch { this.o.log('Could not stop the AI Agents background process.'); }
    }
    return true;
  }

  private over(p: Process, end: BackgroundEnd, stop = false) {
    if (!this.forget(p, stop) || !this.valid(p)) return;
    const { e, job } = p;
    try {
      if (end.cause && end.cause !== 'other') {
        // 프로그램이 보낸 오류 원문에는 경로나 인증 정보가 있을 수 있다.
        const tool = end.cause === 'permission' && end.note.match(/\b(?:WebSearch|WebFetch|web_search|read_file|search_files|list_files|save_file|submit_result)\b/)?.[0];
        return this.block(p, end.cause, tool || undefined);
      }
      if (job.received) {
        if ((stop || end.cause === 'other') && needsExitCheck(e.seats[job.role])) return this.block(p, 'interrupted');
        return this.accept(p, job.received);
      }
      if (job.saving || p.recorder?.saved.length) return this.block(p, 'file');
      if (job.tries >= 2) return this.block(p, 'no_result');
      job.stage = 'ready';
      job.id = e.machine.view.id + '.' + ++e.machine.serial;
      this.o.save(e);
      this.o.drive(e);
    } catch { this.block(p, 'storage'); }
  }

  waiting(chat: string, document?: string) {
    const t = this.chats.get(chat);
    if (!t || !this.valid(t) || t.job.stage !== 'sent' || t.e.machine.view.marks[t.job.key].state !== 'running' ||
        (document && t.e.design.document !== document)) return null;
    return { document: t.e.design.document, request: t.id };
  }

  handle(document: string, chat: string, request: string, payload: ChatAction) {
    const t = this.chats.get(chat);
    if (!t || !this.valid(t) || t.id !== request || t.e.design.document !== document || t.e.seats[t.job.role].chat !== chat)
      throw denied();
    const { e, job } = t;
    if (t.scope) checkGrant(e.seats[job.role].grant!, t.scope, this.o.data ?? null);
    if (payload.action === 'read') {
      if (job.stage === 'sent') {
        if (!this.waiting(chat, document)) throw denied();
        job.stage = 'read';
        this.o.save(e);
        this.o.notify(document, chat);
      }
      return { ok: true, document, request, instructions: instructions(e, job) };
    }
    if (job.stage !== 'read') throw denied();
    if (payload.action === 'save') {
      if (!t.recorder) throw denied();
      if (payload.preview) return { ok: true, previous: t.recorder.previous(payload.title) };
      if (!payload.text) throw new AicError('INVALID_INPUT', 'Supply the document text.');
      return { ok: true, ...t.recorder.save(payload.title, payload.text) };
    }
    try { this.accept(t, payload.result); }
    catch (error) {
      if (error instanceof AicError) throw error;
      throw new AicError('INVALID_INPUT', (error as Error).message, 'routine_result');
    }
    return { ok: true };
  }

  close() {
    for (const p of this.programs.values()) this.forget(p, true);
    this.chats.clear();
  }
}
