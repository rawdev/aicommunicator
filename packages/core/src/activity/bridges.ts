// aic bridge 가 스스로 깨우는 Claude Code 대화(turn-taking.md 5절). bridge 는 작업마다, 그리고 작업에 매이지 않는 것 하나로 알림 연결을 열고
// ?chat=<번호>&wake=inbox 를 붙인다. 그 연결이 살아 있는 동안만 코어가 그 대화를 깨울 수 있다고 본다. 사람의 선택과 옮기기 제안을 어느 대화가 받을지도
// 여기서 정한다. 모두 메모리에만 두고, 코어를 다시 켜면 bridge 가 다시 잇는다.
import { realClock, type ShowClock } from '../show/show.ts';

/** 연결이 끊긴 뒤 이만큼은 다시 잇는 중으로 본다. */
export const BRIDGE_GAP_MS = 15_000;
/** 코어를 켠 뒤 이만큼은 붙지 않은 대화도 돌아오는 중으로 보고, 그 대화가 받을 선택을 다른 대화에 넘기지 않는다. */
export const BRIDGE_RETURN_MS = 30_000;
/** 받을 대화가 없어졌는지 다시 보는 간격. */
const LOOK_MS = 5_000;
/** 받을 대화를 기억하는 알림의 수. 넘으면 오래된 것부터 버린다. */
const NOTICES_KEPT = 200;

export type NoticeKind = 'selection' | 'switch';

/** 한 대화의 연결들. open 은 열린 연결마다 하나이고, endedAt 은 마지막 것이 닫힌 때(ms)다. 연 적이 없으면 null 이다. */
interface Link {
  open: Set<object>;
  endedAt: number | null;
}
const link = (): Link => ({ open: new Set(), endedAt: null });

/** 알림 하나를 받을 대화의 차례. 맨 앞이 지금 받을 대화이고 from 은 그 대화의 차례가 된 때다. */
interface Notice {
  document: string;
  kind: NoticeKind;
  order: string[];
  from: number;
  /** 알림이 생길 때 먼저 받을 차례였던 대화. 화면이 누구를 지나쳤는지 보인다. */
  first: string | null;
  /** 차례가 된 적이 있는 대화와 그때. 모두 지나친 뒤 다시 골라도 그 대화를 처음부터 다시 기다리지 않는다. */
  tried: Map<string, number>;
}

export class BridgeWatches {
  private readonly clock: ShowClock;
  private readonly startedAt: number;
  /** 대화(bridge 의 번호)마다 모든 연결과 작업마다의 연결. */
  private readonly chats = new Map<string, { all: Link; works: Map<string, Link> }>();
  private readonly notices = new Map<string, Notice>();
  private looking: (() => void) | null = null;
  private closed = false;

  /** 그 대화를 깨울 수 있는지가 바뀌었다. */
  onReach: (chat: string) => void = () => {};
  /** 받을 대화가 다음으로 넘어갔거나 남지 않았다. 서버가 그 작업을 지켜보는 이 컴퓨터의 AI 에 다시 읽게 한다. */
  onMoved: (documentId: string, kind: NoticeKind) => void = () => {};
  /** 그 작업에서 받을 차례의 대화(claude:<번호>, codex:<번호>, 번호를 모르는 대화). 받겠다고 등록한 것, 도구를 부른 것의 차례이고 나중 것이 앞이다. 서버가 정한다. */
  callers: (documentId: string) => string[] = () => [];
  /** bridge 가 깨우지 않는 대화가 그 알림을 스스로 받을 수 있는가. bridge 가 깨우는 대화면 null 이고, 그때는 연결로 본다. 서버가 정한다. */
  others: (documentId: string, chat: string) => boolean | null = () => null;

  constructor(clock: ShowClock = realClock) {
    this.clock = clock;
    this.startedAt = clock.now();
  }

  // ---- 연결 ----

  /** bridge 가 연결을 열었다. 작업에 매이지 않는 연결이면 documentId 가 null 이다. 닫힐 때 부를 것을 돌려준다. */
  open(chat: string, documentId: string | null): () => void {
    const before = this.alive(chat);
    const c = this.chats.get(chat) ?? { all: link(), works: new Map<string, Link>() };
    this.chats.set(chat, c);
    this.gone.delete(`claude:${chat}`);
    const token = {};
    c.all.open.add(token);
    if (documentId !== null) {
      const work = c.works.get(documentId) ?? link();
      c.works.set(documentId, work);
      work.open.add(token);
    }
    if (!before) this.onReach(chat);
    return () => {
      const now = this.clock.now();
      const work = documentId === null ? undefined : c.works.get(documentId);
      if (work?.open.delete(token) && work.open.size === 0) work.endedAt = now;
      // forget 이 이미 지운 연결이면 할 일이 없다
      if (!c.all.open.delete(token) || c.all.open.size > 0) return;
      c.all.endedAt = now;
      this.clock.later(() => {
        if (this.closed || this.chats.get(chat) !== c || this.alive(chat)) return;
        this.chats.delete(chat);
        this.onReach(chat);
      }, BRIDGE_GAP_MS + 1);
    };
  }

  /** 그 대화의 bridge 가 그만두었거나 대화창이 닫혔다. 다시 잇기를 기다리지 않는다. */
  forget(chat: string): void {
    const before = this.alive(chat);
    const c = this.chats.get(chat);
    if (!c) return;
    c.all.open.clear();
    for (const work of c.works.values()) work.open.clear();
    this.chats.delete(chat);
    if (before) this.onReach(chat);
  }

  private fresh(l: Link | undefined): boolean {
    return !!l && (l.open.size > 0 || (l.endedAt !== null && this.clock.now() - l.endedAt <= BRIDGE_GAP_MS));
  }

  /** 그 대화의 연결이 하나라도 살아 있는가. 짧은 재연결은 끊긴 것으로 보지 않는다. 차례와 질문함의 답은 이것이면 닿는다. */
  alive(chat: string): boolean {
    return this.fresh(this.chats.get(chat)?.all);
  }

  /** 연결이 살아 있는 대화들. bridge 는 대화가 AIC 의 도구를 처음 부른 뒤에 연결하므로 모두 AIC 를 쓴 대화다. */
  living(): string[] {
    return [...this.chats.keys()].filter((chat) => this.alive(chat));
  }

  /** 지금 열린 연결이 있는가. */
  connected(chat: string): boolean {
    return (this.chats.get(chat)?.all.open.size ?? 0) > 0;
  }

  /** 그 대화가 이 작업을 지켜보는가. */
  watches(documentId: string, chat: string): boolean {
    return this.fresh(this.chats.get(chat)?.works.get(documentId));
  }

  // ---- 사람의 선택과 옮기기 제안을 받을 대화 ----

  private keyOf = (documentId: string, kind: NoticeKind) => `${kind} ${documentId}`;

  /** 알림이 생겼다. callers 의 맨 앞 대화가 받는다. 읽을 때마다 다시 고르지 않는다. */
  arise(documentId: string, kind: NoticeKind): void {
    this.put(documentId, kind, new Map());
  }

  /** 사람이 받을 대화를 바꿨다. 다음에 읽을 때 그때의 대화들에서 다시 고른다. */
  again(documentId: string): void {
    for (const kind of ['selection', 'switch'] as const) this.notices.delete(this.keyOf(documentId, kind));
  }

  private put(documentId: string, kind: NoticeKind, tried: Notice['tried']): Notice {
    const order = this.callers(documentId);
    const n: Notice = { document: documentId, kind, order, from: this.turnAt(tried, order[0]), first: order[0] ?? null, tried };
    const key = this.keyOf(documentId, kind);
    this.notices.delete(key);
    this.notices.set(key, n);
    if (this.notices.size > NOTICES_KEPT) this.notices.delete(this.notices.keys().next().value!);
    this.look();
    return n;
  }

  /** 그 대화의 차례가 된 때. 처음이면 지금이고 적어 둔다. */
  private turnAt(tried: Notice['tried'], chat: string | undefined): number {
    const at = (chat !== undefined && tried.get(chat)) || this.clock.now();
    if (chat !== undefined) tried.set(chat, at);
    return at;
  }

  /** 그 작업의 마지막 알림을 받을 대화. 없으면 null 이다. 남은 대화가 없으면 다음에 읽을 때 그때의 대화들에서 다시 고른다. */
  recipient(documentId: string, kind: NoticeKind): string | null {
    const known = this.notices.get(this.keyOf(documentId, kind));
    const before = known?.order[0] ?? null;
    const n = known?.order.length ? known : this.put(documentId, kind, known?.tried ?? new Map());
    this.pass(n);
    const now = n.order[0] ?? null;
    // 다른 대화가 읽는 사이에 넘어갔으면 새로 받을 대화는 모른다. 다시 읽게 한다
    if (now !== before) this.clock.later(() => { if (!this.closed) this.onMoved(documentId, kind); }, 0);
    return now;
  }

  /** 그 작업의 마지막 알림에서 먼저 받을 차례였던 대화. */
  firstOf(documentId: string, kind: NoticeKind): string | null {
    return this.notices.get(this.keyOf(documentId, kind))?.first ?? null;
  }

  /** 지금 알림이 생기면 받을 대화. 알림을 만들지 않는다. */
  next(documentId: string): string | null {
    return this.callers(documentId).find((chat) => this.stays(documentId, chat, this.clock.now())) ?? null;
  }

  /** 지금 이 대화가 받을 차례인 알림이 있는 작업. 나중 것이 앞이다. */
  worksOf(chat: string): string[] {
    return [...new Set([...this.notices.values()].filter((n) => n.order[0] === chat).map((n) => n.document))].reverse();
  }

  /** 없어진 대화를 지나 다음 대화로 넘긴다. 넘겼으면 true 다. */
  private pass(n: Notice): boolean {
    let moved = false;
    while (n.order.length > 0 && !this.stays(n.document, n.order[0], n.from)) {
      n.order.shift();
      n.from = this.turnAt(n.tried, n.order[0]);
      moved = true;
    }
    return moved;
  }

  private stays(documentId: string, chat: string, from: number): boolean {
    const now = this.clock.now();
    const other = this.others(documentId, chat);
    if (other) return true;
    if (this.returning(chat)) return true;
    if (other === false) return false;
    const c = this.chats.get(chat.slice('claude:'.length));
    if (!c || !this.fresh(c.all)) return false;
    const work = c.works.get(documentId);
    if (work?.open.size) return true;
    // 이 작업을 아직 지켜보지 않으면 차례가 된 때부터, 지켜보다 끊겼으면 끊긴 때부터 기다린다
    return now - (work?.endedAt ?? from) <= BRIDGE_GAP_MS;
  }

  /** 코어를 켠 지 얼마 되지 않아, 붙지 않은 그 대화가 아직 돌아올 수 있는가. 번호를 모르는 대화는 이 코어에 이미 붙은 것이라 기다리지 않는다. */
  returning(chat: string): boolean {
    return !chat.startsWith('session:') && this.clock.now() - this.startedAt <= BRIDGE_RETURN_MS && !this.gone.has(chat);
  }

  /** 이 코어에 붙었다가 닫힌 대화. 코어를 켠 뒤의 기다림에서 뺀다. */
  private readonly gone = new Set<string>();

  /** 그 대화창이 닫혔다(세션을 스스로 닫았다). chat 은 claude:<번호> 나 codex:<번호> 다. */
  left(chat: string): void {
    this.gone.add(chat);
  }

  hasLeft(chat: string): boolean {
    return this.gone.has(chat);
  }

  /** 그 대화가 도구를 불렀다. */
  back(chat: string): void {
    this.gone.delete(chat);
  }

  /**
   * 받을 대화가 있는 동안 그 대화가 없어졌는지 이따금 본다. 없어진 것에는 알림이 오지 않기 때문이다. 마지막 하나가 없어진 것도 알린다. 받을 대화를
   * 정하지 못했을 때 받는 번호 없는 aic watch 가 다시 읽어야 한다.
   */
  private look(): void {
    if (this.closed || this.looking || ![...this.notices.values()].some((n) => n.order.length > 0)) return;
    this.looking = this.clock.later(() => {
      this.looking = null;
      for (const n of [...this.notices.values()]) if (n.order.length > 0 && this.pass(n)) this.onMoved(n.document, n.kind);
      this.look();
    }, LOOK_MS);
  }

  close(): void {
    this.closed = true;
    this.looking?.();
    this.looking = null;
  }
}
