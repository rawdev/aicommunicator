// 토론의 백그라운드 참가자(대화 번호 run:). 대화창 대신, 차례마다 이 컴퓨터의 AI 프로그램을 창 없이 한 번 실행한다. 여기는 실행하는 쪽(packages/cli)과 주고받는
// 모양과, 언제 켜고 끄고 다시 켜는가만 안다. 차례는 turns.ts 가, 접속과 막기는 server.ts 와 mcp.ts 가, 프로그램을 켜는 일은 runner 가 한다.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { BackgroundCause, BackgroundChoice, BackgroundEngine, BackgroundPays, WaitingTurn } from '@aic/protocol';
import { realClock, type ShowClock } from '../show/show.ts';
import { backgroundPrompt } from './background-text.ts';

export type { BackgroundCause, BackgroundEngine } from '@aic/protocol';

export interface BackgroundStatus {
  engine: BackgroundEngine;
  app: 'Claude Code';
  ready: boolean;
  why: 'missing' | 'signed_out' | 'unchecked' | null;
  pays: BackgroundPays;
  /** 로그인을 견주는 해시. 이메일을 담지 않는다. 화면에 주지 않는다. */
  account: string | null;
}

export interface BackgroundStart {
  id: string;
  engine: BackgroundEngine;
  /** http://127.0.0.1:<port>/mcp */
  url: string;
  ticket: string;
  prompt: string;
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
 * AI 프로그램을 켜는 쪽. status 는 60초 기억하고 fresh 면 다시 본다. onEnd 는 실행마다 한 번만 부르고, stop 으로 끝난 것에도 부른다. 코어는 스스로 끝낸 것을 무시한다. stopAll 은 코어를 닫을
 * 때 코어도 부른다(여러 번 불러도 된다). 켠 쪽이 먼저 부르면 코어는 아직 닫는 줄 모르므로, stopAll 뒤에는 onEnd 를 부르지 않고 새로 켜지도 않는다.
 */
export interface BackgroundRunner {
  status(fresh?: boolean): Promise<BackgroundStatus[]>;
  start(o: BackgroundStart, onEnd: (e: BackgroundEnd) => void): void;
  stop(id: string): void;
  stopAll(): Promise<void>;
}

/** 백그라운드 참가자의 대화 번호. */
export const RUN_PREFIX = 'run:';
export const isRunChat = (chat: string | null | undefined): boolean => chat?.startsWith(RUN_PREFIX) === true;
export const newRunChat = () => `${RUN_PREFIX}${randomUUID()}`;
export const BACKGROUND_APP = 'Claude Code' as const;
export const BACKGROUND_CAUSES: readonly BackgroundCause[] = ['limit', 'login', 'account', 'missing', 'other'];
export const BACKGROUND_NOTE_MAX = 300;

/** 같은 차례에 실행하는 횟수. 둘 다 저장하지 못하고 끝나면 멈춘다. */
const TRIES_MAX = 2;
/** 답을 저장한 뒤 프로그램이 스스로 끝나기를 기다리는 시간. */
export const RUN_LEAVE_MS = 30_000;
/** 코어를 닫을 때 실행이 모두 끝나기를 기다리는 시간. */
export const RUN_CLOSE_MS = 5_000;

/** 오류의 글을 한 줄로 줄인다. 실행하는 쪽도 지키지만 화면에 가는 글이라 여기서도 본다. */
export const runNote = (raw: unknown) => [...(typeof raw === 'string' ? raw : '').replace(/[\p{C}\u2028\u2029]+/gu, ' ').trim()].slice(0, BACKGROUND_NOTE_MAX).join('');

/** 도는 토론에 남아 있는 백그라운드 참가자 하나. at 은 쥔 차례의 때이고 쥐지 않았으면 null 이다. */
export interface RunMember {
  document: string;
  exchange: string;
  chat: string;
  engine: BackgroundEngine;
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
  private last: BackgroundStatus[] | null = null;
  /** 마지막으로 켤 수 있던 때의, 값을 내는 방법. 로그인이 잠시 없는 동안에도 남는다. */
  private paid: BackgroundPays | null = null;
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

  /** 켤 수 있는 AI 의 상태. runner 가 없으면 빈 목록이다. 읽지 못했으면 확인하지 못한 것이다. */
  async status(fresh = false): Promise<BackgroundStatus[]> {
    if (!this.o.runner) return [];
    let now: BackgroundStatus[];
    try {
      now = await this.o.runner.status(fresh);
    } catch (e) {
      this.o.log?.(`Background AI: could not check the program: ${runNote((e as Error).message)}`);
      now = [{ engine: 'claude', app: BACKGROUND_APP, ready: false, why: 'unchecked', pays: 'unknown', account: null }];
    }
    const seen = () => JSON.stringify([this.unreachable(), this.paid]);
    const before = seen();
    this.last = now;
    const s = now.find((x) => x.engine === 'claude');
    if (s?.ready) this.paid = s.pays;
    if (!this.closed && seen() !== before) this.o.reached();
    return now;
  }

  /** 화면에 주는 모양. 로그인의 해시를 뺀다. 로그인을 보는 데 오래 걸릴 수 있어 마지막으로 본 것을 바로 주고, 다시 보는 것은 기다리지 않는다. */
  choices(): BackgroundChoice[] {
    if (!this.o.runner) return [];
    void this.status();
    return this.last?.map(({ engine, app, ready, why, pays }) => ({ engine, app, ready, why, pays })) ?? [{ engine: 'claude', app: BACKGROUND_APP, ready: false, why: 'checking', pays: 'unknown' }];
  }

  /** 켤 수 없는 까닭. 마지막으로 본 상태로 말하고, 아직 본 적이 없으면 켤 수 있는 것으로 본다. 정말 켤 수 있는지는 누를 때 다시 본다. */
  unreachable(): string | null {
    if (!this.o.runner) return 'background_missing';
    const s = this.last?.find((x) => x.engine === 'claude');
    return !this.last || s?.ready ? null : `background_${s?.why ?? 'missing'}`;
  }

  /** 그 대화의 지금 차례에서 도는 실행을 켠 때. 없으면 null 이다. */
  since(chat: string, at: number): number | null {
    const run = this.runs.get(chat);
    return run && run.at === at ? run.since : null;
  }

  /** 지금의 로그인이 무엇으로 값을 내는가. 아직 본 적이 없으면 null 이다. */
  pays(): BackgroundPays | null {
    return this.paid;
  }

  /** 그 실행이 아직 표를 쓰는가. */
  uses(id: string): boolean {
    return [...this.runs.values()].some((r) => r.id === id);
  }

  /** 그 표의 실행. 없거나 끝났으면 null 이다. */
  byTicket(ticket: string): RunTicket | null {
    return this.tickets.get(hashOf(ticket)) ?? null;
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
      if (m?.at === run.at && !m.failed) run.refused ||= m.waits;
      // 답을 저장했다. 다음 차례가 오기 전이면 스스로 끝나게 둔다
      else if (m && m.at === null) run.leave ??= this.clock.later(() => this.stop(run), RUN_LEAVE_MS);
      else this.stop(run);
    }
    for (const chat of [...this.tries.keys()]) if (!members.some((m) => m.chat === chat)) this.tries.delete(chat);
    for (const m of members) if (m.at !== null && !m.waits && !m.failed && !this.runs.has(m.chat) && !this.settling.has(m.chat)) this.start(m, m.at);
  }

  private start(m: RunMember, at: number): void {
    const { runner, turns } = this.o;
    if (!runner) {
      turns.runFailed(m.exchange, m.chat, at, 'missing', '');
      this.o.changed(m.document, m.exchange);
      return;
    }
    const run: Run = { id: randomUUID(), chat: m.chat, document: m.document, exchange: m.exchange, at, since: this.clock.now(), ticket: randomBytes(32).toString('hex'), refused: false, leave: null };
    this.runs.set(m.chat, run);
    this.tickets.set(hashOf(run.ticket), run);
    turns.runStarted(m.exchange, m.chat, at);
    try {
      runner.start(
        { id: run.id, engine: m.engine, url: this.o.url(), ticket: run.ticket, prompt: backgroundPrompt(m.document, m.turn!, { folder: m.folder, again: m.again }), folder: m.folder, account: m.account },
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
      if (m?.at === run.at && !m.failed) this.unsaved(run, end, run.refused || m.waits);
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
