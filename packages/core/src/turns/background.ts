// 토론의 백그라운드 참가자(대화 번호 run:). 대화창 대신, 차례마다 이 컴퓨터의 AI 프로그램을 창 없이 한 번 실행한다. 여기는 실행하는 쪽(packages/cli)과 주고받는
// 모양과, 언제 켜고 끄고 다시 켜는가만 안다. 차례는 turns.ts 가, 접속과 막기는 server.ts 와 mcp.ts 가, 프로그램을 켜는 일은 runner 가 한다.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { BackgroundApp, BackgroundCause, BackgroundChoice, BackgroundEngine, BackgroundModel, BackgroundPays, PermissionRequest, WaitingTurn } from '@aic/protocol';
import { AicError } from '../engine/engine.ts';
import { realClock, type ShowClock } from '../show/show.ts';
import { BACKGROUND_REFUSALS, backgroundPrompt } from './background-text.ts';
import { backgroundPolicy, noPermissions, type BackgroundPolicy } from '../background/permissions.ts';

export type { BackgroundCause, BackgroundEngine, BackgroundPays } from '@aic/protocol';

export interface BackgroundStatus {
  engine: BackgroundEngine;
  app: BackgroundApp;
  ready: boolean;
  why: 'missing' | 'signed_out' | 'unchecked' | null;
  pays: BackgroundPays;
  /** 로그인을 견주는 해시. 이메일을 담지 않는다. 화면에 주지 않는다. */
  account: string | null;
  /** 고를 수 있는 모델. 비었으면 ready 여도 확인하지 못한 것으로 본다. */
  models: BackgroundModel[];
  /** BACKGROUND_AIS 의 것과 같다. */
  readsFiles: boolean;
}

export interface BackgroundStart {
  id: string;
  policy?: BackgroundPolicy;
  pays?: BackgroundPays;
  engine: BackgroundEngine;
  /** http://127.0.0.1:<port>/mcp */
  url: string;
  ticket: string;
  prompt: string;
  /** 고른 것. null 이면 프로그램의 기본값이다. */
  model: string | null;
  effort: string | null;
  /** 사용자가 허락한 실제 폴더. 프로그램의 작업 경로로 쓰지 않는다. */
  folder: string | null;
  /** 토론을 시작할 때의 것. 지금의 로그인이 이것과 다르면 켜지 않고 cause 'account' 로 끝낸다. */
  account: string | null;
}

export interface BackgroundEnd {
  cause: BackgroundCause | null;
  /** 프로그램의 마지막 오류 한 줄. 300자까지, 제어 문자 없음. */
  note: string;
}

/**
 * AI 프로그램을 켜는 쪽. status 는 engine 하나를 본다. 느린 쪽이 다른 쪽을 막지 않게 따로 묻는다. 60초 기억하고 fresh 면 다시 본다. onEnd 는 실행마다 한 번만 부르고, stop 으로 끝난 것에도 부른다. 코어는 스스로 끝낸 것을 무시한다. stopAll 은 코어를 닫을
 * 때 코어도 부른다(여러 번 불러도 된다). 켠 쪽이 먼저 부르면 코어는 아직 닫는 줄 모르므로, stopAll 뒤에는 onEnd 를 부르지 않고 새로 켜지도 않는다.
 */
export interface BackgroundRunner {
  status(engine: BackgroundEngine, fresh?: boolean): Promise<BackgroundStatus>;
  start(o: BackgroundStart, onEnd: (e: BackgroundEnd) => void): void;
  stop(id: string): void;
  stopAll(): Promise<void>;
}

/** 백그라운드 참가자의 대화 번호. */
export const RUN_PREFIX = 'run:';
export const isRunChat = (chat: string | null | undefined): boolean => chat?.startsWith(RUN_PREFIX) === true;
export const newRunChat = () => `${RUN_PREFIX}${randomUUID()}`;
/** 실행할 수 있는 프로그램과, 이 컴퓨터의 파일을 읽게 하는가. */
export const BACKGROUND_AIS = {
  claude: { app: 'Claude Code', readsFiles: true },
  codex: { app: 'Codex', readsFiles: true },
} as const satisfies Record<BackgroundEngine, { app: BackgroundApp; readsFiles: boolean }>;
export const BACKGROUND_ENGINES = Object.keys(BACKGROUND_AIS) as BackgroundEngine[];
export const BACKGROUND_CAUSES: readonly BackgroundCause[] = ['limit', 'login', 'account', 'missing', 'permission', 'other'];
export const BACKGROUND_NOTE_MAX = 300;

/** 같은 차례에 실행하는 횟수. 둘 다 저장하지 못하고 끝나면 멈춘다. */
const TRIES_MAX = 2;
/** 답을 저장한 뒤 프로그램이 스스로 끝나기를 기다리는 시간. */
export const RUN_LEAVE_MS = 30_000;
/** 코어를 닫을 때 실행이 모두 끝나기를 기다리는 시간. */
export const RUN_CLOSE_MS = 5_000;

/** 오류의 글을 한 줄로 줄인다. 실행하는 쪽도 지키지만 화면에 가는 글이라 여기서도 본다. */
export const runNote = (raw: unknown) => [...(typeof raw === 'string' ? raw : '').replace(/[\p{C}\u2028\u2029]+/gu, ' ').trim()].slice(0, BACKGROUND_NOTE_MAX).join('');

/** 파일에 적고 프로그램에 주는 모델과 강도의 모양. 80자까지의 한 줄이다. */
export const isRunWord = (v: unknown): v is string => typeof v === 'string' && v !== '' && [...v].length <= 80 && runNote(v) === v;

/** 역할에 넣을 백그라운드 AI. model 과 effort 는 고른 것만 있다. */
export interface RunPick {
  engine: BackgroundEngine;
  permissions?: PermissionRequest;
  model?: string;
  effort?: string;
}

const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);

/** 그 프로그램을 지금 켤 수 있는가. 아니면 까닭을 말하며 거절한다. */
export function readyRun(engine: BackgroundEngine, now: readonly BackgroundStatus[]): BackgroundStatus {
  const s = now.find((x) => x.engine === engine);
  if (!s?.ready) throw refuse('turn_background_missing', BACKGROUND_REFUSALS.missing(BACKGROUND_AIS[engine].app, s?.why ?? null));
  return s;
}

/** 그 모델에서 고를 수 있는 강도. 모델을 고르지 않았으면 기본 모델의 것이고, 어느 것이 기본인지 모르면 어느 모델에든 있는 것이다. */
export function effortsFor(models: readonly BackgroundModel[], id: string | undefined): string[] {
  const at = models.find((m) => (id === undefined ? m.isDefault : m.id === id));
  return (at ? [at] : models).flatMap((m) => m.efforts);
}

/** AI 와 사람이 고른 모델과 강도를 그 프로그램이 지금 쓸 수 있는 것에서 찾는다. 이름은 대소문자, 띄어쓰기, 붙임표를 가리지 않는다. 찾지 못하면 쓸 수 있는 것을 모두 적어 거절한다. */
export function pickedRun(want: RunPick, now: readonly BackgroundStatus[]): RunPick {
  const { app, models } = readyRun(want.engine, now);
  const loose = (v: string) => v.toLowerCase().replace(/[\s\p{Pd}]/gu, '');
  const no = (what: 'model' | 'effort', said: string) => refuse('turn_background_model', BACKGROUND_REFUSALS.model(app, what, [...runNote(said)].slice(0, 80).join(''), models));
  const model = want.model === undefined ? undefined : (models.find((m) => m.id === want.model) ?? models.find((m) => [m.id, m.name].some((v) => loose(v) === loose(want.model!))));
  if (want.model !== undefined && !model) throw no('model', want.model);
  const effort = want.effort === undefined ? undefined : effortsFor(models, model?.id).find((v) => loose(v) === loose(want.effort!));
  if (want.effort !== undefined && effort === undefined) throw no('effort', want.effort);
  return { engine: want.engine, ...(model ? { model: model.id } : {}), ...(effort === undefined ? {} : { effort }) };
}

/** 도는 토론에 남아 있는 백그라운드 참가자 하나. at 은 쥔 차례의 때이고 쥐지 않았으면 null 이다. */
export interface RunMember {
  document: string;
  policy?: BackgroundPolicy;
  grantId?: string;
  pays?: BackgroundPays;
  blocked?: boolean;
  exchange: string;
  chat: string;
  engine: BackgroundEngine;
  model: string | null;
  effort: string | null;
  at: number | null;
  /** 커서를 기다리는가. 그동안은 켜지 않는다. */
  waits: boolean;
  failed: boolean;
  /** 이 차례에 앞서 켠 적이 있는가. 코어를 다시 켜도 안다. */
  again: boolean;
  turn: WaitingTurn | null;
  folder: string | null;
  account: string | null;
}

/** 이 파일이 토론에 하는 일(turns.ts 의 Turns). */
export interface RunTurns {
  runMembers(): RunMember[];
  runAllowed(document: string, exchange: string, chat: string, at: number, grantId: string): boolean;
  runStarted(exchange: string, chat: string, at: number): void;
  /** 그 작업의 요청을 모두 처리한 뒤에 부른다. 저장 중인 답보다 먼저 실패로 보지 않는다. */
  settled(documentId: string, then: () => void): void;
  runFailed(exchange: string, chat: string, at: number, cause: BackgroundCause, note: string): void;
}

/** 표가 가리키는 실행. */
export interface RunTicket {
  id: string;
  chat: string;
  document: string;
  folder: string | null;
  policy: BackgroundPolicy;
  grantId?: string;
}

interface Run extends RunTicket {
  exchange: string;
  at: number;
  since: number;
  ticket: string;
  /** 이 실행의 쓰기가 커서 때문에 거절된 적이 있다. 끝나도 실패가 아니다. */
  refused: boolean;
  leave: (() => void) | null;
}

const hashOf = (ticket: string) => createHash('sha256').update(ticket).digest('hex');

/** 백그라운드 참가자의 실행. 무엇이 돌아야 하는지는 늘 토론의 지금 상태에서 정하므로, 알림이 여러 번 와도 하나만 돈다. */
export class BackgroundRuns {
  /** 대화마다 도는 실행 하나. 끄라고 한 것은 바로 뺀다. */
  private readonly runs = new Map<string, Run>();
  /** 표의 해시에서 실행으로. 표는 메모리에만 있다. */
  private readonly tickets = new Map<string, Run>();
  /** 대화마다 지금 차례에 저장하지 못하고 끝난 실행의 수. */
  private readonly tries = new Map<string, { at: number; count: number }>();
  /** 실행은 끝났고, 저장 중인 답을 모두 처리한 뒤 그 끝을 볼 대화. 그 전에는 새로 켜지 않는다. */
  private readonly settling = new Set<string>();
  /** engine 마다 마지막으로 본 상태. */
  private readonly last: Partial<Record<BackgroundEngine, BackgroundStatus>> = {};
  /** engine 마다 마지막으로 켤 수 있던 때의, 값을 내는 방법. 로그인이 잠시 없는 동안에도 남는다. */
  private readonly paid: Partial<Record<BackgroundEngine, BackgroundPays>> = {};
  private readonly accounts: Partial<Record<BackgroundEngine, string | null>> = {};
  private open = false;
  private closed = false;

  constructor(
    private readonly o: {
      runner: BackgroundRunner | null;
      turns: RunTurns;
      url: () => string;
      /** 표가 없어졌다. 그 실행의 MCP 세션을 닫는다. */
      ended: (run: string) => void;
      /** 도는 것이 바뀌었다. 화면이 다시 읽게 한다. */
      changed: (documentId: string, exchange: string) => void;
      /** 켤 수 있는지나 값을 내는 방법이 바뀌었다. 백그라운드 참가자가 있는 토론의 화면이 다시 읽게 한다. */
      reached: () => void;
      clock?: ShowClock;
      log?: (line: string) => void;
    },
  ) {}

  private get clock(): ShowClock {
    return this.o.clock ?? realClock;
  }

  /** 물은 AI 의 상태. runner 가 없으면 빈 목록이다. 답이 온 것부터 화면에 알리고, 쓸 것만 물으면 다른 쪽을 기다리지 않는다. */
  async status(engines: readonly BackgroundEngine[] = BACKGROUND_ENGINES, fresh = false): Promise<BackgroundStatus[]> {
    const { runner } = this.o;
    return runner ? Promise.all(engines.map((engine) => this.look(runner, engine, fresh))) : [];
  }

  /** 읽지 못했거나 모델의 목록이 비었으면 확인하지 못한 것이다. */
  private async look(runner: BackgroundRunner, engine: BackgroundEngine, fresh: boolean): Promise<BackgroundStatus> {
    let now: BackgroundStatus;
    try {
      const s = await runner.status(engine, fresh);
      const models = s.models.filter((m) => isRunWord(m.id)).map((m) => ({ ...m, efforts: m.efforts.filter(isRunWord) }));
      now = { ...s, models, ...(s.ready && !models.length ? { ready: false, why: 'unchecked' as const } : {}) };
    } catch (e) {
      this.o.log?.(`Background AI: could not check the program: ${runNote((e as Error).message)}`);
      now = { engine, ...BACKGROUND_AIS[engine], ready: false, why: 'unchecked', pays: 'unknown', account: null, models: [] };
    }
    const seen = () => JSON.stringify([this.unreachable(engine), this.paid[engine], this.account(engine), this.defaultModel(engine)]);
    const before = seen();
    this.last[engine] = now;
    if (now.ready) {
      this.paid[engine] = now.pays;
      this.accounts[engine] = now.account;
    }
    if (!this.closed && seen() !== before) this.o.reached();
    return now;
  }

  /** 화면에 주는 모양. 로그인의 해시를 뺀다. 로그인을 보는 데 오래 걸릴 수 있어 마지막으로 본 것을 바로 주고, 다시 보는 것은 기다리지 않는다. */
  choices(): BackgroundChoice[] {
    if (!this.o.runner) return [];
    void this.status();
    return BACKGROUND_ENGINES.map((engine) => {
      const { ready, why, pays, models } = this.last[engine] ?? { ready: false, why: 'checking' as const, pays: 'unknown' as const, models: [] };
      return { engine, ...BACKGROUND_AIS[engine], ready, why, pays, models };
    });
  }

  /** 그 프로그램을 켤 수 없는 까닭. 마지막으로 본 상태로 말하고, 아직 본 적이 없으면 켤 수 있는 것으로 본다. 정말 켤 수 있는지는 누를 때 다시 본다. */
  unreachable(engine: BackgroundEngine): string | null {
    if (!this.o.runner) return 'background_missing';
    const s = this.last[engine];
    return !s || s.ready ? null : `background_${s.why ?? 'missing'}`;
  }

  /** 모델의 이름. 마지막으로 본 목록에 없으면 undefined 다. */
  modelName(engine: BackgroundEngine, id: string): string | undefined {
    return this.last[engine]?.models.find((m) => m.id === id)?.name;
  }

  /** 그 대화의 지금 차례에서 도는 실행을 켠 때. 없으면 null 이다. */
  since(chat: string, at: number): number | null {
    const run = this.runs.get(chat);
    return run && run.at === at ? run.since : null;
  }

  /** 그 프로그램의 지금의 로그인이 무엇으로 값을 내는가. 아직 본 적이 없으면 null 이다. */
  pays(engine: BackgroundEngine): BackgroundPays | null {
    return this.paid[engine] ?? null;
  }

  account(engine: BackgroundEngine): string | null {
    return this.accounts[engine] ?? null;
  }

  defaultModel(engine: BackgroundEngine): string | null {
    return this.last[engine]?.models.find((m) => m.isDefault)?.id ?? null;
  }

  /** 그 실행이 아직 표를 쓰는가. */
  uses(id: string): boolean {
    return [...this.runs.values()].some((r) => r.id === id);
  }

  /** 그 표의 실행. 없거나 끝났으면 null 이다. */
  byTicket(ticket: string): RunTicket | null {
    const run = this.tickets.get(hashOf(ticket));
    return run && !run.leave ? run : null;
  }

  /** MCP 요청마다 확인한다. 이미 답한 차례와 취소하거나 바꾼 배정은 실행 종료를 기다리지 않는다. */
  active(ticket: RunTicket): boolean {
    const run = this.runs.get(ticket.chat);
    if (!run || run.id !== ticket.id || run.leave || this.closed || !run.grantId) return false;
    return this.o.turns.runAllowed(run.document, run.exchange, run.chat, run.at, run.grantId);
  }

  /** 코어를 켜고 토론을 다시 읽은 뒤부터 켠다. */
  begin(): void {
    this.open = true;
    this.sync();
  }

  /** 토론의 지금 상태에 맞게 켜고 끈다. 토론이 바뀔 때마다 부른다. */
  sync(): void {
    if (!this.open || this.closed) return;
    const members = this.o.turns.runMembers();
    for (const run of [...this.runs.values()]) {
      const m = members.find((x) => x.chat === run.chat && x.exchange === run.exchange);
      if (m && (m.failed || m.blocked || m.grantId !== run.grantId)) this.stop(run);
      else if (m?.at === run.at) run.refused ||= m.waits;
      // 답을 저장했다. 다음 차례가 오기 전이면 스스로 끝나게 둔다
      else if (m && m.at === null) run.leave ??= this.clock.later(() => this.stop(run), RUN_LEAVE_MS);
      else this.stop(run);
    }
    for (const chat of [...this.tries.keys()]) if (!members.some((m) => m.chat === chat)) this.tries.delete(chat);
    for (const m of members) if (m.at !== null && !m.waits && !m.failed && !this.runs.has(m.chat) && !this.settling.has(m.chat)) this.start(m, m.at);
  }

  private start(m: RunMember, at: number): void {
    const { runner, turns } = this.o;
    if (m.blocked) {
      turns.runFailed(m.exchange, m.chat, at, 'permission', 'Check the permissions and approved folder before retrying.');
      this.o.changed(m.document, m.exchange);
      return;
    }
    if (!runner) {
      turns.runFailed(m.exchange, m.chat, at, 'missing', '');
      this.o.changed(m.document, m.exchange);
      return;
    }
    const policy = m.policy ?? backgroundPolicy('discussion', noPermissions());
    const run: Run = { id: randomUUID(), chat: m.chat, document: m.document, exchange: m.exchange, at, since: this.clock.now(), ticket: randomBytes(32).toString('hex'), refused: false, leave: null, grantId: m.grantId, folder: m.folder, policy };
    this.runs.set(m.chat, run);
    this.tickets.set(hashOf(run.ticket), run);
    turns.runStarted(m.exchange, m.chat, at);
    try {
      runner.start(
        { id: run.id, engine: m.engine, url: this.o.url(), ticket: run.ticket, prompt: backgroundPrompt(m.document, m.turn!, { folder: m.folder, again: m.again, policy }), model: m.model, effort: m.effort, folder: m.folder, account: m.account, pays: m.pays, policy },
        // 켜는 도중에 바로 끝났다고 하면 지금의 sync 가 끝난 뒤에 본다
        (e) => queueMicrotask(() => this.over(run, e)),
      );
    } catch (e) {
      this.o.log?.(`Background AI: could not start the program: ${runNote((e as Error).message)}`);
      queueMicrotask(() => this.over(run, { cause: 'other', note: 'The program could not be started' }));
    }
    this.o.changed(m.document, m.exchange);
  }

  /** 표를 없애고 그 실행을 잊는다. 이미 잊은 것이면 false 다. */
  private forgetRun(run: Run): boolean {
    if (this.runs.get(run.chat) !== run) return false;
    run.leave?.();
    this.runs.delete(run.chat);
    this.tickets.delete(hashOf(run.ticket));
    this.o.ended(run.id);
    return true;
  }

  private stop(run: Run): void {
    if (!this.forgetRun(run)) return;
    try {
      this.o.runner?.stop(run.id);
    } catch (e) {
      this.o.log?.(`Background AI: could not stop the program: ${runNote((e as Error).message)}`);
    }
  }

  /** 프로그램이 스스로 끝났다. 코어가 끈 것은 이미 잊어서 여기서 아무 일도 없다. */
  private over(run: Run, end: BackgroundEnd): void {
    if (this.closed || !this.forgetRun(run)) return;
    // 켜는 쪽이 켜기 전에 로그인을 다시 보았다. 화면이 그것을 알게 한다
    void this.status();
    this.settling.add(run.chat);
    this.o.turns.settled(run.document, () => {
      this.settling.delete(run.chat);
      if (this.closed) return;
      const m = this.o.turns.runMembers().find((x) => x.chat === run.chat && x.exchange === run.exchange);
      if (m?.at === run.at && m.grantId === run.grantId && !m.failed) this.unsaved(run, end, run.refused || m.waits);
      this.sync();
      this.o.changed(run.document, run.exchange);
    });
  }

  /** 답을 저장하지 못하고 끝났다. 커서 때문이면 실패가 아니다. 한도와 로그인처럼 다시 켜도 같은 까닭이면 바로 멈춘다. */
  private unsaved(run: Run, end: BackgroundEnd, refused: boolean): void {
    const hard = end.cause !== null && end.cause !== 'other';
    if (refused && !hard) return void this.tries.delete(run.chat);
    const before = this.tries.get(run.chat);
    const count = (before?.at === run.at ? before.count : 0) + 1;
    this.tries.set(run.chat, { at: run.at, count });
    if (!hard && count < TRIES_MAX) return;
    this.tries.delete(run.chat);
    this.o.turns.runFailed(run.exchange, run.chat, run.at, end.cause ?? 'other', runNote(end.note));
  }

  /** 코어를 닫는다. 도는 것을 모두 끄고 잠시 기다린다. 이 끝은 실패가 아니다. 차례는 남아 다음에 켤 때 이어진다. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const run of [...this.runs.values()]) this.stop(run);
    if (!this.o.runner) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.o.runner.stopAll().catch(() => undefined), new Promise<void>((done) => (timer = setTimeout(done, RUN_CLOSE_MS)))]);
    clearTimeout(timer);
  }
}
