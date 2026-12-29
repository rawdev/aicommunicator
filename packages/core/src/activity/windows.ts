// 같은 Claude Code 대화를 연 창들(turn-taking.md 4절). 대화의 번호는 다시 열어도 같으므로, 같은 대화를 창 둘에서 열면 번호도 같다. 창마다의 aic bridge 가
// 자기만의 번호와 켜진 때를 함께 알리고, 열려 있는 창 가운데 가장 나중에 켜진 것만 그 대화다. 앞의 창은 자기만의 번호를 쓰는 다른 대화이고, 나중 창이
// 닫히면 번호를 되찾는다. 켜진 때는 열려 있는 창끼리만 견주므로, 시계가 뒤로 가도 다시 연 창이 닫힌 창에 밀리지 않는다. 메모리에만 둔다.
import type { BridgeWindow } from '../host/start-guide.ts';
import { BRIDGE_GAP_MS } from './bridges.ts';

/** 기억하는 대화의 수. 넘으면 오래 쓰지 않은 것부터 버린다. */
const CHATS_KEPT = 1000;

interface Opened {
  /** 지금 그 대화의 번호를 쓰는 창. */
  top: BridgeWindow | null;
  /** 이 코어에 붙은 적이 있는 창. 창의 번호에서 창으로. */
  known: Map<string, BridgeWindow>;
}

const later = (a: BridgeWindow, b: BridgeWindow) => a.at > b.at || (a.at === b.at && a.own > b.own);

export class ChatWindows {
  private readonly chats = new Map<string, Opened>();
  /** 창마다 마지막으로 본 때. */
  private readonly seen = new Map<string, number>();
  private readonly now: () => number;

  /** 그 창의 연결이 지금 있는가. 끊긴 뒤의 짧은 재연결은 여기서 따로 본다. 서버가 정한다. */
  connected: (own: string) => boolean = () => false;
  /** 코어를 막 켰고, 이 창이 자기 번호로 하던 일이 저장돼 있는가. 앞 코어에서 나중 창에 밀린 창이므로 나중 창이 붙기를 잠깐 기다린다. 서버가 정한다. */
  waits: (own: string) => boolean = () => false;
  /**
   * 그 대화를 이 창이 이제부터 잇는다. before 는 그 번호를 쓰던 창의 번호이고, 이 코어가 아는 창이 없었으면 null 이다. again 은 다른 창이 받아 둔 것을 이
   * 창이 모르는가다. 서버가 정한다.
   */
  onTaken: (chat: string, now: BridgeWindow, before: string | null, again: boolean) => void = () => {};

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 이 창이 쓸 대화의 번호. 창을 알리지 않는 옛 bridge 면 chat 그대로다. 요청마다 부른다. */
  resolve(chat: string, window: BridgeWindow | null): string {
    if (!window) return chat;
    const c = this.chats.get(chat) ?? { top: null, known: new Map<string, BridgeWindow>() };
    this.chats.delete(chat);
    this.chats.set(chat, c);
    if (this.chats.size > CHATS_KEPT) this.chats.delete(this.chats.keys().next().value!);
    const met = c.known.has(window.own);
    c.known.set(window.own, window);
    this.touch(window.own);
    if (c.top?.own === window.own) return chat;
    if (c.top && later(c.top, window) && this.open(c.top.own)) return window.own;
    if (!c.top && this.waits(window.own)) return window.own;
    this.take(chat, c, window, met);
    return chat;
  }

  /** 그 창의 연결이 방금 있었다. */
  touch(own: string): void {
    this.seen.set(own, this.now());
  }

  /** 창이 닫혔을 수 있다. 번호를 쓰던 창이 없어졌으면 열려 있는 창 가운데 가장 나중 것이 잇는다. */
  settle(): void {
    for (const [chat, c] of this.chats) {
      for (const own of [...c.known.keys()]) if (own !== c.top?.own && !this.open(own)) c.known.delete(own);
      const best = [...c.known.values()].filter((w) => this.open(w.own)).reduce<BridgeWindow | null>((a, b) => (a && later(a, b) ? a : b), null);
      if (best && best.own !== c.top?.own && (c.top || !this.waits(best.own))) this.take(chat, c, best, true);
    }
    const known = new Set([...this.chats.values()].flatMap((c) => [...c.known.keys()]));
    for (const own of this.seen.keys()) if (!known.has(own)) this.seen.delete(own);
  }

  /** 나중 창에 밀렸거나 나중 창을 기다려 자기 번호를 쓰는 창이면 원래 대화의 번호. */
  displacedFrom(own: string): string | null {
    for (const [chat, c] of this.chats) if (c.top?.own !== own && c.known.has(own)) return chat;
    return null;
  }

  private open(own: string): boolean {
    return this.connected(own) || this.now() - (this.seen.get(own) ?? -Infinity) <= BRIDGE_GAP_MS;
  }

  private take(chat: string, c: Opened, window: BridgeWindow, met: boolean): void {
    const before = c.top?.own ?? null;
    // 닫힌 창은 잊는다. 아래의 onTaken 이 그 창의 남은 연결을 끊을 때 touch 를 불러, 두면 열린 창으로 보고 번호를 다시 넘긴다. 살아 있던 창이면 다음 요청 때 다시 알게 된다
    for (const own of [...c.known.keys()]) if (own !== window.own && !this.open(own)) c.known.delete(own);
    c.top = window;
    this.onTaken(chat, window, before, before !== null || met);
  }
}
