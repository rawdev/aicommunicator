import { randomUUID } from 'node:crypto';
import { assigned, checkRoutine, flatten, running } from '@aic/protocol/routine';
import { z } from 'zod';
import { AicError } from '../engine/engine.ts';
import { Dispatcher, needsExitCheck, type Delivery } from './dispatch.ts';
import { advance, answerStep, machine, parseAnswer, retry, stopAt } from './machine.ts';
import { changed, hash, type Target } from './roles.ts';
import { live, RunStore, summary, type Execution } from './store.ts';
import { emptyContext, nextContext } from './context.ts';

const engine = z.enum(['claude', 'codex']);
const change = z.strictObject({
  role: z.string().min(1),
  ai: z.strictObject({ engine, mode: z.enum(['existing', 'new', 'background']) }),
  ref: z.string().optional(),
});
const command = z.strictObject({
  action: z.enum(['review', 'start', 'stop', 'retry', 'revoke', 'extend', 'continue', 'open', 'cancel-open']),
  run: z.string().uuid().optional(), role: z.string().optional(), engine: engine.optional(),
  revision: z.number().int().optional(), change: change.optional(), seen: z.string().optional(),
  permissions: z.unknown().optional(), confirmHigh: z.boolean().optional(), checkFile: z.boolean().optional(),
  startFresh: z.boolean().optional(),
  extra: z.number().int().positive().safe().optional(),
});
const high = () => new AicError('INVALID_INPUT', 'Review the high usage warning before starting.', 'routine_high');
const busy = () => new AicError('INVALID_STATE', 'This routine has already started.', 'routine_busy');

export class RoutineRuns {
  private readonly store: RunStore;
  readonly dispatch: Dispatcher;
  private closed = false;
  private readonly damaged = new Set<Execution>();
  private readonly pending = new Set<Execution>();
  private readonly poll: NodeJS.Timeout;
  private readonly dirty = new Set<string>();
  constructor(private readonly opts: Delivery & {
    changed: (document: string) => void;
    present: (target: Target) => Promise<boolean>;
  }) {
    this.store = new RunStore(opts.data, opts.log);
    this.dispatch = new Dispatcher({ ...opts, active: e => this.active(e), save: e => this.save(e), drive: e => this.drive(e) });
    this.poll = setInterval(() => {
      for (const e of this.store.all()) {
        if (this.active(e) && running(e.machine.view.state) && Object.values(e.machine.jobs).some(j => e.seats[j.role].chat))
          this.dispatch.sync(e);
      }
    }, 2000);
    this.poll.unref();
  }
  private readonly started = new Set<Execution>();
  private active(e: Execution) {
    return !this.closed && this.started.has(e) && this.store.current(e) && !this.damaged.has(e);
  }
  // 짧은 코드 단계 여러 개가 연달아 끝나도 한 번만 화면에 변경을 알린다.
  private changed(e: Execution) {
    const { document } = e.design;
    if (this.dirty.has(document)) return;
    this.dirty.add(document);
    setTimeout(() => {
      this.dirty.delete(document);
      if (!this.closed) this.opts.changed(document);
    }, 80).unref();
  }
  private save(e: Execution) {
    if (!this.active(e)) throw changed();
    this.changed(e);
    try { this.store.save(e); }
    catch (error) {
      this.damaged.add(e);
      stopAt(e.machine, 'failed', Date.now(), undefined, 'storage');
      this.dispatch.sync(e);
      this.opts.log('Local AI Agents state was not saved. This execution is suspended.');
      throw error;
    }
  }
  private drive(e: Execution) {
    if (!this.active(e) || this.pending.has(e)) return;
    this.pending.add(e);
    setImmediate(() => {
      this.pending.delete(e);
      if (!this.active(e)) return;
      try {
        // 긴 코드 구간에서도 사람의 멈추기와 다른 임무의 결과를 받는다.
        for (let i = 0; i < 24; i++) {
          if (!advance(e.design.plan, e.machine, Date.now())) break;
          this.save(e);
          if (i === 23) this.drive(e);
        }
      } catch {
        if (this.active(e)) {
          stopAt(e.machine, 'failed', Date.now(), undefined, 'variable');
          try { this.save(e); } catch { /* save가 이미 막았다. */ }
        }
      }
      this.dispatch.sync(e);
    });
  }

  async status(target: Target, since?: string | null, past?: string | null, step?: string | null, lap?: string | null) {
    const d = await this.opts.roles.design(target);
    const e = this.store.get(d);
    if (!e || e.design.origin !== d.origin) return { stamp: 'empty', view: null, history: [] };
    const { view } = e.machine;
    const stamp = [view.id, e.revision, d.version].join('.');
    if (past) {
      const old = this.store.history(e, past);
      if (step && lap) return { stamp, mark: this.store.earlier(e, old.view, Number(lap), step) };
      const version = view.id === past ? e.design.version : e.past.find(p => p.summary.id === past)?.version;
      return { stamp, view: old.view, ...(version !== d.version ? { pinned: old.plan } : {}) };
    }
    if (since === stamp) return { stamp };
    const pinned = d.version !== e.design.version;
    const history = e.past.map(p => p.summary);
    if (pinned && !live(e)) return { stamp, view: null, history: [summary(view), ...history], changed: true };
    const assignments = Object.entries(e.seats).map(([role, seat]) => ({
      role, name: e.design.plan.roles.find(r => r.key === role)?.name, ai: seat.ai,
      alias: this.opts.roles.alias(d.document, seat.chat),
      steps: flatten(e.design.plan.steps).filter(s => assigned(s) === role).map(s => s.key),
      access: Object.entries(seat.grant?.allow ?? {}).filter(([, enabled]) => enabled).map(([name]) => name),
      revoked: !!e.revoked?.includes(role),
    }));
    return { stamp, view, assignments, revision: e.revision, history,
      ...(pinned ? { pinned: e.design.plan } : {}) };
  }

  async act(target: Target, input: unknown) {
    const parsed = command.safeParse(input);
    if (!parsed.success) throw new AicError('INVALID_INPUT', 'Select a valid execution action.');
    const b = parsed.data;
    if (b.startFresh && b.action !== 'start') throw changed();
    const { roles } = this.opts;
    const current = await roles.design(target);
    const old = this.store.get(target);
    if (this.closed || old && (old.design.origin !== current.origin || this.damaged.has(old))) throw changed();
    const v = old?.machine.view;
    if (b.run && b.run !== v?.id) throw changed();
    if (b.action === 'stop' || b.action === 'revoke' || b.action === 'extend' || b.action === 'continue') {
      if (!b.run || !old || !v || !live(old)) throw changed();
      if (b.action === 'stop') {
        stopAt(old.machine, 'stopped', Date.now(), undefined, 'person');
      } else if (b.action === 'revoke') {
        if (v.state === 'limit' || !b.role || !Object.hasOwn(old.seats, b.role)) throw changed();
        old.seats[b.role].grant = null;
        old.revoked = [...new Set([...(old.revoked ?? []), b.role])];
        stopAt(old.machine, 'paused', Date.now(), Object.values(old.machine.jobs).find(j => j.role === b.role)?.key, 'revoked');
      } else {
        if (v.state !== 'limit' || b.revision !== old.revision || !v.where) throw changed();
        const extra = b.action === 'extend' ? b.extra : undefined;
        if (b.action === 'extend' && !extra) throw changed();
        if (extra) {
          if (!b.confirmHigh) throw high();
          const n = v.marks[v.where].max! + extra;
          if (!Number.isSafeInteger(n)) throw changed();
        }
        retry(old.design.plan, old.machine, Date.now(), extra);
      }
      roles.clearTemporary(v.id);
      this.save(old);
      this.dispatch.sync(old);
      this.drive(old);
      return { run: v.id };
    }
    if (b.action === 'open' || b.action === 'cancel-open') {
      if (!old || !b.run || !v || v.state !== 'paused') throw changed();
      if (b.action === 'cancel-open') { roles.clearTemporary(v.id); return {}; }
      if (!b.role || !b.engine || !Object.hasOwn(old.seats, b.role)) throw changed();
      return roles.newChat(old.design, v.id, b.role, b.engine, () => this.active(old) && v.state === 'paused');
    }
    const resuming = !!b.run;
    if (resuming) {
      if (!old || v?.state !== 'paused' || !this.active(old) || b.action === 'start') throw changed();
    } else {
      if (old && live(old)) throw busy();
      if (b.action === 'retry' || b.change) throw changed();
    }
    const d = resuming ? old!.design : current;
    const rev = old?.revision;
    const review = await roles.review(d, resuming ? { id: v!.id, seats: old!.seats } : undefined, b.change);
    if (this.closed || this.store.get(target) !== old || rev !== old?.revision) throw changed();
    // 이전 실행 파일은 작업과 설계창, 루틴별로 분리되고 위에서 같은 출처인지 확인했다.
    const context = resuming ? old!.machine.context ?? emptyContext()
      : nextContext(d.plan, old && { plan: old.design.plan, context: old.machine.context });
    const seen = hash([d.version, v?.id ?? null, rev ?? null, review.rows.map(row => row.fingerprint), context]);
    const checked = checkRoutine(d.plan);
    const uncertain = resuming && Object.values(old!.machine.jobs).some(j => j.saving);
    if (b.action === 'review') return {
      // 확인하는 사람에게만 보인다. AI가 읽는 설계와 플러그인에 보내는 상태에는 싣지 않는다.
      local: { onDisk: !!this.opts.data, kept: context.kept,
        notes: context.notes.map(({ role, step, item, text, at }) => ({ role, step, item, text, at })) },
      seen, plan: d.plan, roles: review.rows.map(row => row.public), conflict: review.conflict, high: checked.high, calls: checked.calls,
      uncertain, ...(resuming ? { issue: v?.issue, where: v?.where, files: v?.files, revoked: old!.revoked } : {}),
    };
    if (b.seen !== seen || (uncertain && !b.checkFile)) throw changed();
    if (checked.high && !b.confirmHigh) throw high();
    const seats = roles.approve(review, b.permissions);
    if (Object.values(seats).some(row => row.grant?.allow.save && !this.opts.data))
      throw new AicError('INVALID_STATE', 'Saving requires a local data directory.', 'routine_storage');
    let next: Execution;
    if (resuming) {
      next = old!;
      next.seats = seats;
      delete next.revoked;
      roles.clearTemporary(v!.id);
      for (const job of Object.values(next.machine.jobs)) job.saving = false;
      retry(d.plan, next.machine, Date.now());
      this.save(next);
    } else {
      next = this.store.start(d, seats, machine(d.plan, randomUUID(), Date.now(), b.startFresh ? emptyContext() : context));
      if (old) this.started.delete(old);
      this.started.add(next);
      this.changed(next);
    }
    this.drive(next);
    return { run: next.machine.view.id };
  }

  // 설계 변경은 승인된 이전 버전을 계속 쓴다. 루틴 자체를 지웠으면 화면에서 제어할 수 없으므로 중지한다.
  afterCommit(document: string) {
    for (const e of this.started) {
      if (e.design.document !== document || !this.active(e) || !live(e)) continue;
      void this.opts.present(e.design).then(present => {
        if (present || !this.active(e) || !live(e)) return;
        stopAt(e.machine, 'stopped', Date.now(), undefined, 'removed');
        this.opts.roles.clearTemporary(e.machine.view.id);
        this.dispatch.sync(e);
        this.save(e);
      }).catch(() => this.opts.log('Could not verify the running AI Agents design after a work change.'));
    }
  }

  async resume(find: (id: string) => Promise<'unknown' | null | { storage: string; createdAt: string; imported: string | null; trashed: boolean }>) {
    for (const e of this.store.all()) {
      if (this.closed || this.started.has(e)) continue;
      const item = await find(e.design.document);
      if (this.closed || !this.store.current(e) || this.started.has(e)) continue;
      if (item !== 'unknown' && (!item || item.trashed || e.design.origin !== hash([item.storage, e.design.document, item.createdAt, item.imported]))) {
        this.store.remove(e);
        continue;
      }
      const present = item === 'unknown' ? null : !live(e) || await this.opts.present(e.design).catch(() => null);
      if (this.closed || !this.store.current(e) || this.started.has(e)) continue;
      this.started.add(e);
      if (live(e) && present === false) {
        stopAt(e.machine, 'stopped', Date.now(), undefined, 'removed');
        try { this.save(e); } catch { /* save가 이미 막았다. */ }
        continue;
      }
      if (!running(e.machine.view.state)) continue;
      try {
        if (present === null) stopAt(e.machine, 'paused', Date.now(), undefined, 'review');
        for (const job of Object.values(e.machine.jobs)) {
          if (!running(e.machine.view.state)) break;
          const seat = e.seats[job.role];
          const step = flatten(e.design.plan.steps).find(s => s.key === job.key)!;
          if (job.saving || (!job.received && e.machine.view.marks[job.key].files?.length)) {
            stopAt(e.machine, 'paused', Date.now(), job.key, 'file');
          } else if (job.received) {
            // 종료 시점에만 앱의 접근 거절을 알 수 있다. 추가 권한을 쓴 작업은 성공으로 단정하지 않는다.
            if (needsExitCheck(seat)) {
              stopAt(e.machine, 'paused', Date.now(), job.key, 'interrupted');
            } else {
              answerStep(e.design.plan, e.machine, job.key, parseAnswer(e.design.plan, step, job.received), Date.now());
            }
          } else if (seat.chat && job.stage === 'read') {
            stopAt(e.machine, 'paused', Date.now(), job.key, 'uncertain');
          } else if (!seat.chat && job.stage === 'sent') {
            if (job.tries >= 2) stopAt(e.machine, 'paused', Date.now(), job.key, 'no_result');
            else {
              job.stage = 'ready';
              job.id = e.machine.view.id + '.' + ++e.machine.serial;
            }
          }
        }
        this.save(e);
        this.drive(e);
      } catch {
        this.damaged.add(e);
        stopAt(e.machine, 'failed', Date.now(), undefined, 'storage');
        this.opts.log('Could not resume an AI Agents execution.');
      }
    }
  }

  workGone(document: string) {
    for (const e of this.store.all()) if (e.design.document === document) {
      this.started.delete(e);
      this.dispatch.sync(e);
      this.opts.roles.clearTemporary(e.machine.view.id);
      if (live(e)) {
        stopAt(e.machine, 'stopped', Date.now());
        try { this.store.save(e); } catch { this.opts.log('Could not save an interrupted execution.'); }
      }
      this.store.remove(e);
    }
  }
  close() {
    this.closed = true;
    clearInterval(this.poll);
    this.dispatch.close();
  }
}
