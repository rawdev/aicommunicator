// 시작 창에서 고른 대화에 넣을 시작하는 말(start-app.md 5절). 사람이 누를 때만 하나 생기고 대화마다 하나다. Claude Code 의 대화는 그 대화의 aic bridge 나 aic watch 가
// 읽어 가고, Codex 의 대화는 코어를 켠 쪽이 준 방법으로 넣는다. 정해 둔 글과 작업 id 뿐이다. 메모리에만 둔다.
import { randomUUID } from 'node:crypto';
import type { WaitingLaunch } from '@aic/protocol';
import { realClock, type ShowClock } from '../show/show.ts';

/** 이만큼 지나면 없앤다. */
export const LAUNCH_KEEP_MS = 10 * 60_000;
/**
 * 넣었거나 대화가 시작한 뒤 이만큼은 다시 눌러도 하나 더 넣지 않는다. 대화는 1초 안에 start_work 를 부르기도 해서, 그것으로 풀면 두 번 누른 것이 두 번
 * 들어간다. 시작 창이 확인할 것을 보이는 때(start.js 의 SLOW_MS)와 같다.
 */
export const LAUNCH_REPEAT_MS = 60_000;
/** 넣었다는 알림을 누른 사람이 기다리는 시간. */
const PUT_WAIT_MS = 6_000;
/** 아직 넣지 못한 것이 있는 동안 그 대화에 다시 읽게 하는 간격. 앞의 알림(토론의 차례 같은 것)이 끝난 것을 이것으로 안다. */
const TELL_MS = 2_500;

/** Codex 에 넣은 결과. queued 는 넣었지만 대화가 이어졌는지 모르는 것, not_sent 는 보내지 못한 것이 확실한 것, unsure 는 보낸 뒤 오류가 나 알 수 없는 것이다. */
export type CodexSent = 'sent' | 'queued' | 'not_sent' | 'unsure';
/** already 는 조금 전에 넣어 다시 넣지 않은 것, waiting 은 대화가 앞의 알림을 받은 뒤에 넣을 것, started 는 넣었다는 알림보다 그 대화의 start_work 가 먼저 온 것이다. */
export type LaunchSent = CodexSent | 'already' | 'waiting' | 'started';

interface Row extends WaitingLaunch {
  at: number;
  /** 넣은 때. */
  put: number | null;
  /** 넣은 결과. 아직 모르면 null 이다. */
  result: LaunchSent | null;
  /** Codex 에 넣는 방법. 없으면 대화가 읽어 간다. */
  send?: () => Promise<LaunchSent>;
  /** 넣은 것을 기다리는 요청들. */
  waiters: Set<() => void>;
}

export class LaunchNotices {
  private readonly rows = new Map<string, Row>();
  private readonly sending = new Map<string, { document: string | undefined; done: Promise<LaunchSent> }>();
  private ticking: (() => void) | null = null;
  private closed = false;

  /** 그 대화가 이 알림을 읽을 수 있는가. 서버가 정한다. */
  reachable: (chat: string) => boolean = () => false;
  /** 그 Codex 대화에 먼저 들어갈 알림이 있는가. 서버가 정한다. */
  held: (chat: string) => boolean = () => false;
  /** 그 대화의 지켜보기에 다시 읽게 한다. */
  tell: (chat: string) => void = () => {};

  constructor(private readonly clock: ShowClock = realClock) {}

  private row(chat: string): Row | undefined {
    const r = this.rows.get(chat);
    if (!r || this.clock.now() - r.at < LAUNCH_KEEP_MS) return r;
    this.drop(chat);
    return undefined;
  }

  private drop(chat: string): void {
    const r = this.rows.get(chat);
    this.rows.delete(chat);
    for (const wake of r?.waiters ?? []) wake();
  }

  private add(chat: string, document: string | undefined): Row {
    this.drop(chat);
    const r: Row = { id: `launch-${randomUUID()}`, ...(document === undefined ? {} : { document }), at: this.clock.now(), put: null, result: null, waiters: new Set() };
    this.rows.set(chat, r);
    return r;
  }

  /** 아직 넣지 못한 같은 것. */
  private unsent(chat: string, document: string | undefined): Row | undefined {
    const r = this.row(chat);
    return r && r.put === null && r.document === document ? r : undefined;
  }

  private settle(r: Row, sent: LaunchSent): void {
    r.put = this.clock.now();
    r.result = sent;
    for (const wake of r.waiters) wake();
  }

  /** 조금 전에 같은 글을 넣었는가. */
  private justPut(chat: string, document: string | undefined): boolean {
    const r = this.row(chat);
    return !!r && r.put !== null && r.document === document && this.clock.now() - r.put < LAUNCH_REPEAT_MS;
  }

  /** 사람이 Claude Code 의 대화를 눌렀다. 아직 넣지 못한 같은 것이 있으면 그것을 기다린다. */
  async ask(chat: string, document?: string): Promise<LaunchSent> {
    if (this.justPut(chat, document)) return 'already';
    if (this.closed || !this.reachable(chat)) return 'not_sent';
    return this.hold(chat, document);
  }

  private async hold(chat: string, document: string | undefined, send?: () => Promise<LaunchSent>): Promise<LaunchSent> {
    const r = this.unsent(chat, document) ?? this.add(chat, document);
    r.send = send;
    this.tell(chat);
    this.tick();
    await new Promise<void>((resolve) => {
      const done = () => {
        r.waiters.delete(done);
        stop();
        resolve();
      };
      const stop = this.clock.later(done, PUT_WAIT_MS);
      r.waiters.add(done);
    });
    if (r.result) return r.result;
    // 그사이 다른 작업의 것으로 바뀌었다
    if (this.rows.get(chat) !== r) return this.closed ? 'not_sent' : 'already';
    if (r.send || this.reachable(chat)) return 'waiting';
    this.drop(chat);
    return 'not_sent';
  }

  /** 사람이 Codex 의 대화를 눌렀다. 넣는 동안 다시 누르면 같은 결과를 준다. 먼저 들어갈 알림이 있으면 기다렸다가 넣는다. */
  async send(chat: string, document: string | undefined, put: () => Promise<CodexSent>): Promise<LaunchSent> {
    const now = this.sending.get(chat);
    if (now) {
      const sent = await now.done;
      if (now.document === document) return sent;
    }
    if (this.justPut(chat, document)) return 'already';
    const queue = () => this.queue(chat, document, put);
    return this.held(chat) ? this.hold(chat, document, queue) : queue();
  }

  private queue(chat: string, document: string | undefined, put: () => Promise<CodexSent>): Promise<LaunchSent> {
    const done = put().then((sent): LaunchSent => {
      const held = this.unsent(chat, document);
      // 확실하지 않으면 적지 않는다. 사람이 그 대화를 보고 다시 누를 수 있다
      if (sent === 'sent' || sent === 'queued') this.settle(held ?? this.add(chat, document), sent);
      else if (held) {
        held.result = sent;
        this.drop(chat);
      }
      return sent;
    }).finally(() => this.sending.delete(chat));
    this.sending.set(chat, { document, done });
    return done;
  }

  /** 그 대화에 아직 넣지 않은 것. */
  waiting(chat: string): WaitingLaunch | null {
    const r = this.row(chat);
    return r && r.put === null ? { id: r.id, ...(r.document === undefined ? {} : { document: r.document }) } : null;
  }

  /** 대화에 넣었다. */
  delivered(chat: string, id: string): void {
    const r = this.row(chat);
    if (!r || r.id !== id || r.put !== null) return;
    this.settle(r, 'sent');
  }

  /**
   * 그 대화가 start_work 를 불러 이미 시작했다. 다른 도구의 호출은 하던 일의 것일 수 있어 보지 않는다. 아직 넣지 못한 것은 넣지 않는다. 지우지는 않는다. 빠른
   * 대화의 start_work 는 넣었다는 bridge 의 알림보다 먼저 와서, 지우면 곧바로 다시 누른 것이 또 들어간다(2026-12-23 실제 Claude Code 로 확인).
   */
  started(chat: string): void {
    const r = this.row(chat);
    if (r && r.put === null) this.settle(r, 'started');
  }

  private tick(): void {
    if (this.closed || this.ticking) return;
    this.ticking = this.clock.later(() => {
      this.ticking = null;
      const left = [...this.rows.keys()].filter((chat) => this.row(chat)?.put === null);
      for (const chat of left) {
        const { send } = this.rows.get(chat)!;
        if (!send) this.tell(chat);
        else if (!this.held(chat) && !this.sending.has(chat)) void send();
      }
      if (left.length > 0) this.tick();
    }, TELL_MS);
  }

  close(): void {
    this.closed = true;
    this.ticking?.();
    this.ticking = null;
    for (const chat of [...this.rows.keys()]) this.drop(chat);
  }
}
