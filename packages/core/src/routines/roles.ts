// 설계창의 로컬 선택. 설계에 든 제안과 따로 보관하고 실행을 시작하는 허락으로 쓰지 않는다.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, type TurnChatView } from '@aic/protocol';
import { assigned, checkRoutine, flatten, type Assignment, type Routine, type Worker } from '@aic/protocol/routine';
import { z } from 'zod';
import { approveBackground, checkApprovals, checkGrant, storedGrant, type BackgroundGrant, type PermissionScope } from '../background/permissions.ts';
import { AicError } from '../engine/engine.ts';
import { startLine } from '../launch/address.ts';
import type { Launch } from '../launch/launch.ts';
import type { Reads } from '../reads/reads.ts';
import { pickedRun, type BackgroundRuns, type BackgroundStatus } from '../turns/background.ts';

export type Target = { document: string; instance: string; record: string };
type Chat = { chat: string; view: TurnChatView };
type Request = Target & { role: string };
export type Design = Target & { plan: Routine; version: string; origin: string; parallel: [string, string][] };
export type Binding = { ai: Assignment; chat: string | null; grant: BackgroundGrant | null };
export type Bindings = Record<string, Binding>;
export type Change = { role: string; ai: Assignment; ref?: string };
type Entry = Request & { version: string; chat: string | null; grant: BackgroundGrant | null; id: string };
type Link = Request & { version: string; before: Set<string>; until: number; engine: string; run?: string; linked?: string };
type Options = {
  data?: string;
  read: (target: Target) => ReturnType<Reads['routineRecord']>;
  storage: (document: string) => string | null;
  chats: (document: string) => Promise<Chat[]>;
  known: () => string[];
  alias: (document: string, chat: string) => string | null;
  runs: Pick<BackgroundRuns, 'status'>;
  launch: Pick<Launch, 'openRole'>;
  log: (line: string) => void;
};
export const hash = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
export const targetKey = (r: Target) => JSON.stringify([r.document, r.instance, r.record]);
const seat = (r: Request) => JSON.stringify([r.document, r.instance, r.record, r.role]);
export const changed = () => new AicError('INVALID_STATE', 'The design, chat or AI changed. Review the current choices.', 'routine_changed');
const linkError = () =>
  new AicError(
    'INVALID_STATE',
    'This link does not match a pending role for this new chat. Ask the person to check the role in AIC.',
    'routine_link',
  );
const conflict = () => new AicError('INVALID_STATE', 'Parallel steps need different chats.', 'routine_parallel');
const dataError = () =>
  new AicError('INVALID_STATE', 'Could not read or save local role choices. The design is intact.', 'routine_storage');
const entry = z.strictObject({
  document: z.string(),
  instance: z.string(),
  record: z.string(),
  version: z.string(),
  role: z.string(),
  id: z.string().uuid(),
  chat: z
    .string()
    .regex(/^(codex|claude):.+$/)
    .nullable(),
  grant: z.unknown(),
});

export class RoutineRoles {
  private readonly file: string | null;
  private rows = new Map<string, Entry>();
  private readonly waiting = new Map<string, Link>();
  private damaged = false;

  constructor(private readonly opts: Options) {
    this.file = opts.data ? path.join(opts.data, 'routine-roles.json') : null;
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const saved = z
        .strictObject({ format: z.literal(1), roles: z.array(entry) })
        .parse(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      for (const row of saved.roles) {
        const grant = row.grant === null ? null : storedGrant(row.grant);
        if (!grant && row.grant !== null) continue;
        this.rows.set(seat(row), { ...row, grant });
      }
    } catch {
      this.damaged = true;
      opts.log('Could not read routine-roles.json. No local choices will be used.');
    }
  }

  private write(next: Map<string, Entry>) {
    if (this.damaged) throw dataError();
    if (this.file) {
      const tmp = this.file + '.' + randomUUID() + '.tmp';
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(tmp, JSON.stringify({ format: 1, roles: [...next.values()] }), { mode: 0o600, flag: 'wx' });
        fs.renameSync(tmp, this.file);
      } catch {
        throw dataError();
      } finally {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          this.opts.log('Could not remove a temporary routine role file.');
        }
      }
    }
    this.rows = next;
  }

  workGone(document: string) {
    for (const [code, r] of this.waiting) if (r.document === document) this.waiting.delete(code);
    const kept = new Map([...this.rows].filter(([, r]) => r.document !== document));
    if (kept.size !== this.rows.size) {
      try {
        this.write(kept);
      } catch {
        this.rows = kept;
        this.opts.log('Could not remove local routine choices for a removed work.');
      }
    }
  }

  async design(target: Target): Promise<Design> {
    if (this.damaged) throw dataError();
    const { document, instance, record } = target;
    const { content, created, imported, rev } = await this.opts.read(target);
    const checked = checkRoutine(content);
    if (checked.errors.length) throw changed();
    const version = hash([this.opts.storage(document), document, created, imported, instance, record, rev, content]);
    for (const [code, link] of this.waiting) {
      if (link.until <= Date.now() || (!link.run && targetKey(link) === targetKey(target) && link.version !== version)) this.waiting.delete(code);
    }
    return { document, instance, record, plan: content as Routine, version, parallel: checked.parallel,
      origin: hash([this.opts.storage(document), document, created, imported]) };
  }

  private role(d: Design, key: string) {
    const role = d.plan.roles.find((r) => r.key === key);
    if (!role || role.part === 'lead') throw changed();
    return role;
  }

  private state(d: Design, role: Worker, runs: BackgroundStatus[], binding?: Binding) {
    const identity = { document: d.document, instance: d.instance, record: d.record, role: role.key };
    const row = this.rows.get(seat(identity));
    const selected = binding ? { ...binding, id: binding.grant?.id ?? null } : row?.version === d.version ? row : null;
    const link = [...this.waiting].find(([, link]) => !link.run && seat(link) === seat(identity) && link.version === d.version)?.[0];
    const bg = role.ai.mode === 'background';
    const run = bg ? runs.find((r) => r.engine === role.ai.engine) : undefined;
    const chat = selected?.chat ?? null;
    const seen = hash([
      d.version,
      role.key,
      selected?.id ?? null,
      link ?? null,
      run?.account ?? null,
      run?.pays ?? null,
      run?.models ?? null,
      run?.ready ?? null,
    ]);
    let scope: PermissionScope | null = null;
    let problem: string | null = null;
    if (bg || role.part === 'record') {
      let model: string | null = null,
        effort: string | null = null;
      if (bg) {
        try {
          const pick = pickedRun(role.ai, runs);
          model = pick.model ?? run?.models.find((m) => m.isDefault)?.id ?? null;
          effort = pick.effort ?? null;
        } catch {
          problem = run?.ready ? 'model' : (run?.why ?? 'missing');
        }
      }
      scope = {
        document: d.document,
        owner: bg ? d.version : hash([d.version, chat]),
        role: role.key,
        kind: role.part === 'record' ? 'record' : 'task',
        engine: role.ai.engine,
        model,
        effort,
        account: run?.account ?? null,
        pays: run?.pays ?? 'unknown',
      };
    }
    let allow = null;
    if (scope && !problem && selected?.grant) {
      try {
        allow = checkGrant(selected.grant, scope, this.opts.data ?? null);
      } catch {
        problem = 'review';
      }
    }
    return { identity, seen, chat, scope, link, allow, problem, run };
  }

  private replace(d: Design, r: Request, chat: string | null, grant: BackgroundGrant | null, clear = false) {
    if (chat) {
      for (const [a, b] of d.parallel) {
        const other = r.role === a ? b : r.role === b ? a : null;
        if (!other) continue;
        const picked = this.rows.get(seat({ ...r, role: other }));
        if (picked?.version === d.version && picked.chat === chat) throw conflict();
      }
    }
    const next = new Map(this.rows);
    for (const [key, row] of next) if (targetKey(row) === targetKey(r) && row.version !== d.version) next.delete(key);
    if (clear) next.delete(seat(r));
    else
      next.set(seat(r), {
        document: r.document,
        instance: r.instance,
        record: r.record,
        role: r.role,
        version: d.version,
        id: randomUUID(),
        chat,
        grant,
      });
    this.write(next);
    for (const [code, link] of this.waiting) if (!link.run && seat(link) === seat(r)) this.waiting.delete(code);
  }

  // 담당 변경으로 연 창은 이번 실행에만 연결한다. 설계창에서 고른 대화는 바꾸지 않는다.
  clearTemporary(id: string) {
    for (const [code, link] of this.waiting) if (link.run === id) this.waiting.delete(code);
  }

  async newChat(d: Design, id: string, role: string, engine: Assignment['engine'], valid: () => boolean) {
    this.role(d, role);
    const before = new Set([...this.opts.known(), ...(await this.opts.chats(d.document)).map(c => c.chat)]);
    if (!valid()) throw changed();
    this.clearTemporary(id);
    const code = randomUUID();
    const link = { document: d.document, instance: d.instance, record: d.record, role, run: id,
      version: d.origin, before, until: Date.now() + 15 * 60_000, engine };
    this.waiting.set(code, link);
    return this.opts.launch.openRole(engine === 'claude' ? 'claude' : 'chatgpt', d.document, code,
      () => valid() && this.waiting.get(code) === link);
  }

  // 코어가 직접 읽은 설계와 선택을 묶는다. 호스트에는 대화의 일시 참조만 넘긴다.
  async review(d: Design, previous?: { id: string; seats: Bindings }, change?: Change) {
    const used = new Set(flatten(d.plan.steps).map(assigned));
    const workers = d.plan.roles.filter((r): r is Worker => r.part !== 'lead' && used.has(r.key));
    if (change && (!previous || !workers.some(r => r.key === change.role))) throw changed();
    const roles = workers.map(r => ({ ...r, ai: change?.role === r.key ? change.ai : previous?.seats[r.key]?.ai ?? r.ai }));
    const engines = [...new Set(roles.flatMap(r => r.ai.mode === 'background' ? [r.ai.engine] : []))];
    const [runs, chats] = await Promise.all([
      this.opts.runs.status(engines, true),
      roles.some(r => r.ai.mode !== 'background') ? this.opts.chats(d.document) : [],
    ]);
    const current = await this.design(d);
    if (current.origin !== d.origin || (!previous && current.version !== d.version)) throw changed();
    const fresh = [...this.waiting].find(([, v]) => v.run && v.run === previous?.id && v.role === change?.role && v.engine === change?.ai.engine);
    const rows = roles.map(r => {
      const replacing = r.key === change?.role;
      let binding = previous?.seats[r.key];
      if (replacing) {
        const old = change?.ai.mode === 'existing' ? chats.find(c => c.view.ref === change.ref && c.chat.startsWith(r.ai.engine + ':'))?.chat : null;
        binding = { ai: r.ai, chat: r.ai.mode === 'new' ? fresh?.[1].linked ?? null : old ?? null, grant: null };
      }
      const info = this.state(d, r, runs, binding);
      const { chat, scope, allow, problem } = info;
      const live = chats.find(c => c.chat === chat)?.view ?? null;
      const bg = r.ai.mode === 'background';
      const blocker = bg ? (problem === 'review' ? null : problem) : !chat ? 'unassigned'
        : !live && (!previous || replacing) ? 'offline' : null;
      return {
        key: r.key, chat, scope,
        fingerprint: [r.key, r.ai, chat, info.seen],
        public: { role: r.key, ai: r.ai, problem: blocker, live, allow, model: scope?.model, effort: scope?.effort, pays: scope?.pays,
          ...(replacing && r.ai.mode === 'existing' ? { choices: chats.filter(c => c.chat.startsWith(r.ai.engine + ':')).map(c => c.view) } : {}),
          ...(replacing && r.ai.mode === 'new' && fresh && !chat ? { line: startLine(d.document, fresh[0]) } : {}) },
      };
    });
    const chatsByRole = new Map(rows.map(row => [row.key, row.chat]));
    const conflict = d.parallel.some(([a, b]) => chatsByRole.get(a) && chatsByRole.get(a) === chatsByRole.get(b));
    return { rows, conflict };
  }

  approve(review: Awaited<ReturnType<RoutineRoles['review']>>, allow: unknown): Bindings {
    if (review.conflict) throw conflict();
    const accepted = checkApprovals(allow, review.rows.filter(r => r.scope).map(r => r.key));
    const seats: Bindings = {};
    for (const { key, public: shown, scope, chat } of review.rows) {
      if (shown.problem || (shown.ai.mode !== 'background' && (!chat || !chat.startsWith(shown.ai.engine + ':')))) throw changed();
      const choice = accepted.find(a => a.role === key);
      seats[key] = { ai: shown.ai, chat, grant: scope ? approveBackground(scope, choice?.allow, this.opts.data ?? null) : null };
    }
    return seats;
  }

  async permitted(d: Design, key: string, binding: Binding) {
    const role = { ...this.role(d, key), ai: binding.ai };
    const bg = binding.ai.mode === 'background';
    const runs = bg ? await this.opts.runs.status([role.ai.engine], true) : [];
    const { problem, scope, allow } = this.state(d, role, runs, binding);
    if (problem || (scope && !allow) || (!bg && !binding.chat?.startsWith(role.ai.engine + ':'))) throw changed();
    return scope;
  }

  async available(document: string, chat: string) {
    const live = (await this.opts.chats(document)).find(c => c.chat === chat)?.view;
    return !live ? 'offline' : live.discussion || live.state === 'busy' ? 'busy' : live.state === 'ready' ? null : 'offline';
  }

  alias(document: string, chat: string | null) {
    return chat ? this.opts.alias(document, chat) : null;
  }

  /** 본문과 로컬 정보는 호스트만 읽는다. 플러그인이 받는 것은 책상 옆에 보일 상태뿐이다. */
  async view(target: Target, roleKey: string | null, fresh = false) {
    const d = await this.design(target);
    const only = roleKey ? this.role(d, roleKey) : null;
    const roles = only ? [only] : d.plan.roles.filter((r): r is Worker => r.part !== 'lead');
    const engines = [...new Set(roles.flatMap((r) => (r.ai.mode === 'background' ? [r.ai.engine] : [])))];
    const [runs, chats] = await Promise.all([
      this.opts.runs.status(engines, fresh),
      roles.some((r) => r.ai.mode !== 'background') ? this.opts.chats(d.document) : [],
    ]);
    const states = roles.map((role) => {
      const { link, problem, chat, scope, allow } = this.state(d, role, runs);
      const live = chats.find((c) => c.chat === chat)?.view;
      const state = link
        ? 'waiting'
        : problem
          ? 'review'
          : role.ai.mode !== 'background' && !chat
            ? 'unassigned'
            : chat && !live
              ? 'offline'
              : live && (live.state === 'busy' || live.discussion)
                ? 'busy'
                : live?.state === 'stuck'
                  ? 'stuck'
                  : scope && !allow
                    ? 'unchecked'
                    : 'selected';
      // 이 작업에서 join_work로 등록한 짧은 이름만 쓴다. 앱의 창 제목과 다른 작업의 이름은 호스트 밖으로 나가지 않는다.
      const alias = chat ? this.opts.alias(d.document, chat) : null;
      return { role: role.key, state, ...(alias ? { alias } : {}) };
    });
    if (!only) return { states };
    const { seen, chat, link, allow, problem, run } = this.state(d, only, runs);
    const current = chats.find((c) => c.chat === chat);
    return {
      states,
      seen,
      plan: d.plan,
      role: only.key,
      allow,
      problem,
      pays: run?.pays,
      chats: chats.filter((c) => c.chat.startsWith(only.ai.engine + ':')).map((c) => c.view),
      selected: current?.view.ref ?? null,
      assigned: !!chat,
      line: link ? startLine(d.document, link) : null,
    };
  }

  async act(r: Request, input: { action?: unknown; seen?: unknown; chat?: unknown; allow?: unknown }) {
    const before = await this.design(r);
    const role = this.role(before, r.role);
    const bg = role.ai.mode === 'background';
    const [runs, chats] = await Promise.all([
      bg ? this.opts.runs.status([role.ai.engine], true) : [],
      bg ? [] : this.opts.chats(r.document),
    ]);
    const d = await this.design(r);
    if (d.version !== before.version) throw changed();
    const { identity, seen, chat, scope, link, problem } = this.state(d, role, runs);
    if (input.seen !== seen) throw changed();
    if (input.action === 'clear') {
      this.replace(d, identity, null, null, true);
      return {};
    }
    if (input.action === 'open') {
      if (role.ai.mode !== 'new' || chat || link) throw changed();
      const code = randomUUID();
      const pending = {
        ...identity,
        version: d.version,
        engine: role.ai.engine,
        before: new Set([...this.opts.known(), ...chats.map((c) => c.chat)]),
        until: Date.now() + 15 * 60_000,
      };
      this.waiting.set(code, pending);
      const opened = await this.opts.launch.openRole(
        role.ai.engine === 'claude' ? 'claude' : 'chatgpt',
        d.document,
        code,
        () => this.waiting.get(code) === pending,
      );
      return { opened: opened.opened };
    }
    if (input.action !== 'choose' || link || (problem && problem !== 'review')) throw changed();
    let nextChat = chat;
    if (bg) {
      if (input.chat != null) throw changed();
      nextChat = null;
    } else {
      const current = chats.find((c) => c.view.ref === input.chat && c.chat.startsWith(role.ai.engine + ':'));
      if (!current || (role.ai.mode === 'new' && current.chat !== chat)) throw changed();
      nextChat = current.chat;
    }
    if (!scope && input.allow != null) throw changed();
    if (!bg && scope) scope.owner = hash([d.version, nextChat]);
    // 대화창을 연결하는 것만으로 기록할 폴더나 저장 권한까지 고르지는 않는다.
    const grant = scope && (bg || input.allow !== undefined) ? approveBackground(scope, input.allow, this.opts.data ?? null) : null;
    this.replace(d, identity, nextChat, grant);
    return {};
  }

  /** join_work가 등록하는 실제 대화만 받는다. 새 창을 열기 전에 알던 대화나 다른 프로그램에 넘긴 번호로는 안 된다. */
  async connect(document: string, chat: string, code: string, join: () => string) {
    const link = this.waiting.get(code);
    if (!link || document !== link.document || !chat.startsWith(link.engine + ':') || link.before.has(chat)) throw linkError();
    const d = await this.design(link);
    if (link.run) {
      if (this.waiting.get(code) !== link || link.linked || link.version !== d.origin || link.until <= Date.now()) throw linkError();
      const name = join();
      link.linked = chat;
      return name;
    }
    if (link !== this.waiting.get(code) || link.version !== d.version || link.until <= Date.now()) throw linkError();
    const role = this.role(d, link.role);
    if (
      role.ai.mode !== 'new' ||
      role.ai.engine !== link.engine ||
      [...this.rows.values()].some((row) => row.version === d.version && row.chat === chat)
    )
      throw linkError();
    // 등록과 번호 폐기 사이에는 다른 요청이 끼어들지 않는다.
    const name = join();
    this.replace(d, link, chat, null);
    return name;
  }
}
