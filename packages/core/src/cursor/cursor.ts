// 커서(999 3.1절, 032 33절, rawdev 2026-11-22). 작업마다 누가 개념을 고치는지를 하나로 정한다. 커서가 AI 에게 있으면 사람은 AI 가 끝날
// 때까지 기다리고, 커서가 사람에게 있으면 AI 의 작업이 기다린다. 사람이 작업하는 것을 AI 가 일일이 알 필요는 없고, 커서가 넘어갈 때 한 번 맞춘다.
// - 처음에는 사람에게 있다. AI 가 커서가 필요한 쓰기를 처음 보내면 AI 로 넘어간다(사람이 대화창에서 시킨 일이다).
// - AI 는 마지막 요청에 끝났다고 적어(done) 사람에게 돌려준다.
// - 사람은 언제든 도로 가져올 수 있다. 가져온 뒤에는 그 작업에 요청을 보낸 AI 대화가 다시 읽을 때까지(read_changes, read_concept) 그 대화의
//   쓰기를 거절한다. 그러지 않으면 하던 일을 잇는 AI 의 다음 요청이 커서를 바로 다시 가져간다.
// - 메모와 작업 의도(코어 조작), 읽기, 생성, 열린 제안에 대한 답은 커서와 상관없다.
// - AI 가 돌려주는 것을 잊고 한동안 아무 요청도 보내지 않으면 저절로 사람에게 돌아간다(기본 5분). 가져온 것이 아니라서 AI 가 일을 이으면
//   다시 읽지 않고도 커서를 다시 쥔다.
// - 커서를 쥐는 것은 AI 대화다(032 33절 12번, rawdev 2026-12-01). 모든 AI 가 참여자 하나(ai-1)라서 Claude 와 Codex 를 오가면 둘의 변경이
//   섞였다. 참여자는 나누지 않고 MCP 세션 하나를 대화 하나로 본다. 다른 대화가 쥐고 있으면 그 대화가 끝날 때까지 쓰지 못하고, 쥔 대화의
//   MCP 연결이 코어에서 닫히면 사람에게 돌아간다.
// 지금 상태일 뿐 기록이 아니므로 AI 의 활동(activity.ts)처럼 코어의 메모리에만 둔다. 코어를 다시 켜면 사람에게 있는 것으로 시작한다.
import type { CursorView, ParticipantId } from '@aic/protocol';

/**
 * AI 의 요청이 온 연결(032 33절 12번). Claude Code 는 대화마다 aic bridge 로, Codex 도 대화마다 MCP 연결을 따로 열므로 MCP 세션 하나가 AI
 * 대화 하나다. MCP 세션이 없는 AI 키의 요청(호스트 API)은 연결이 없고 참여자마다 대화 하나로 본다. 같은 대화인지는 참여자와 세션 번호로만
 * 가른다. 앱 이름과 IP 는 보여 주는 값이다.
 */
export interface RequestConnection {
  /** MCP 세션 번호(Mcp-Session-Id). */
  session: string;
  /** MCP initialize 의 clientInfo.name 이고 없으면 AI 다(appName). 앱이 스스로 알리는 값이라 보안 장치로 쓰지 않는다. */
  app: string;
  /** 그 연결의 IP. */
  ip?: string;
}

interface Holder {
  participant: ParticipantId;
  /** 쥔 대화의 MCP 세션 번호. MCP 가 아닌 AI 키의 요청이면 null 이다. */
  session: string | null;
  app: string | null;
  ip: string | null;
  /** 보이는 이름 "<앱> (conversation <n>)". MCP 가 아닌 요청이면 null 이다. */
  label: string | null;
}

interface Entry {
  /** 커서를 쥔 AI 대화. 사람에게 있으면 null 이다. */
  holder: Holder | null;
  /** 지금 쥔 쪽이 쥔 때. 한 번도 넘어간 적이 없으면 null 이다. */
  since: string | null;
  /** 사람이 커서를 가져간 뒤 아직 다시 읽지 않은 AI 대화(conversationKey). */
  mustReread: Set<string>;
  /** 코어를 켠 뒤 이 작업에 요청을 보낸 AI 대화(conversationKey). 사람이 가져가면 모두 다시 읽어야 쓴다. */
  seen: Set<string>;
  /** 커서를 쥔 AI 대화의 마지막 요청(ms). */
  lastAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** AI 의 요청이 이만큼 없으면 커서가 저절로 사람에게 돌아간다. 환경 변수 AIC_CURSOR_IDLE_MS 로 바꾸고 0 이면 저절로 돌려주지 않는다. */
export const CURSOR_IDLE_MS = 5 * 60 * 1000;

export function cursorIdleMs(): number {
  const v = Number(process.env.AIC_CURSOR_IDLE_MS);
  return process.env.AIC_CURSOR_IDLE_MS !== undefined && Number.isFinite(v) && v >= 0 ? v : CURSOR_IDLE_MS;
}

/** 보이는 앱 이름. MCP initialize 의 clientInfo.name 에서 줄바꿈 같은 제어 문자를 빼고 60자로 자른다. 비면 AI 다. */
export function appName(name: unknown): string {
  const clean = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60).trim() : '';
  return clean || 'AI';
}

/** 이 컴퓨터 안의 주소인가. 화면과 응답에는 이 컴퓨터가 아닐 때만 IP 를 싣는다. */
export function isLoopback(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
  return v4.startsWith('127.') || ip === '::1';
}

/** 같은 AI 대화인지 가르는 열쇠. 참여자와 세션 번호만 쓴다. */
function conversationKey(participant: ParticipantId, session: string | null | undefined): string {
  return `${participant}\n${session ?? ''}`;
}

export class Cursors {
  private readonly docs = new Map<string, Entry>();
  /** MCP 세션마다 보이는 이름. 처음 볼 때 붙이고 세션이 닫히면 지운다. */
  private readonly labels = new Map<string, string>();
  /** 앱마다 지금까지 붙인 마지막 번호. 코어를 켠 뒤 줄지 않는다. */
  private readonly numbers = new Map<string, number>();
  /**
   * 그 MCP 세션이 아직 코어에 열려 있는가. 서버(server.ts)가 자기 세션 목록으로 정한다. 엔진만 만들어 쓰는 곳은 늘 열려 있는 것으로 본다.
   * 닫힌 세션이 쥔 커서는 다른 대화가 가져간다.
   */
  connectionOpen: (session: string) => boolean = () => true;

  /** 쥔 쪽이 바뀌면 부른다. 서버가 event: cursor 알림으로 보낸다. */
  constructor(
    private readonly changed: (documentId: string) => void = () => {},
    private readonly now: () => string = () => new Date().toISOString(),
    /** AI 의 요청이 이만큼(ms) 없으면 저절로 돌려준다. 0 이면 하지 않는다. */
    private readonly idleMs: number = cursorIdleMs(),
  ) {}

  /** 쉬는 시간을 다시 잰다. 쥔 대화가 그대로일 때만 돌려준다. 프로세스를 붙잡지 않는다. */
  private watch(documentId: string, e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    if (!e.holder || this.idleMs <= 0) return;
    const holder = e.holder;
    e.timer = setTimeout(() => {
      e.timer = null;
      if (e.holder !== holder) return;
      const left = e.lastAt + this.idleMs - Date.now();
      if (left > 0) this.watch(documentId, e);
      else this.free(documentId, e);
    }, Math.max(1, e.lastAt + this.idleMs - Date.now()));
    e.timer.unref?.();
  }

  /** 사람에게 돌려주고 알린다. */
  private free(documentId: string, e: Entry): void {
    e.holder = null;
    e.since = this.now();
    this.watch(documentId, e);
    this.changed(documentId);
  }

  private entry(documentId: string): Entry {
    let e = this.docs.get(documentId);
    if (!e) {
      e = { holder: null, since: null, mustReread: new Set(), seen: new Set(), lastAt: 0, timer: null };
      this.docs.set(documentId, e);
    }
    return e;
  }

  /** 그 연결의 보이는 이름 "<앱> (conversation <n>)". 코어를 켠 뒤 앱마다 처음 본 차례로 번호를 붙인다. */
  label(connection: RequestConnection): string {
    let label = this.labels.get(connection.session);
    if (label === undefined) {
      const n = (this.numbers.get(connection.app) ?? 0) + 1;
      this.numbers.set(connection.app, n);
      label = `${connection.app} (conversation ${n})`;
      this.labels.set(connection.session, label);
    }
    return label;
  }

  /** AI 대화가 그 작업에 요청을 보냈다(어느 도구든). 커서를 쥔 대화면 쉬는 시간을 처음부터 다시 잰다. */
  touch(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    e.seen.add(key);
    if (connection) this.label(connection);
    if (e.holder && conversationKey(e.holder.participant, e.holder.session) === key) e.lastAt = Date.now();
  }

  view(documentId: string): CursorView {
    const e = this.docs.get(documentId);
    const h = e?.holder;
    if (!e || !h) return { holder: 'human', participant: null, since: e?.since ?? null };
    return {
      holder: 'ai',
      participant: h.participant,
      since: e.since,
      ...(h.app !== null ? { app: h.app } : {}),
      ...(h.label !== null ? { label: h.label } : {}),
      ...(h.ip !== null && !isLoopback(h.ip) ? { ip: h.ip } : {}),
    };
  }

  /** 커서를 쥔 AI 참여자. 사람에게 있으면 null 이다. */
  heldByAi(documentId: string): ParticipantId | null {
    return this.docs.get(documentId)?.holder?.participant ?? null;
  }

  /**
   * 다른 AI 대화가 커서를 쥐고 있고 그 연결이 아직 열려 있으면 그 대화의 보이는 이름(MCP 가 아닌 대화면 null)을 담아 돌려준다. 사람에게
   * 있거나, 이 대화가 쥐고 있거나, 쥔 대화의 연결이 닫혔으면 null 이다.
   */
  heldByOther(documentId: string, participant: ParticipantId, connection?: RequestConnection): { label: string | null } | null {
    const h = this.docs.get(documentId)?.holder;
    if (!h || conversationKey(h.participant, h.session) === conversationKey(participant, connection?.session)) return null;
    if (h.session !== null && !this.connectionOpen(h.session)) return null;
    return { label: h.label };
  }

  /** 사람이 가져간 뒤 그 AI 대화가 아직 다시 읽지 않았다. */
  mustReread(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    return this.docs.get(documentId)?.mustReread.has(conversationKey(participant, connection?.session)) ?? false;
  }

  /** AI 대화가 커서가 필요한 쓰기를 보냈다. 이미 그 대화가 쥐고 있으면 아무것도 바꾸지 않는다. 다른 대화를 막는 것은 부르는 쪽이 본다. */
  take(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    e.seen.add(key);
    e.lastAt = Date.now();
    if (e.holder && conversationKey(e.holder.participant, e.holder.session) === key) return;
    e.holder = {
      participant,
      session: connection?.session ?? null,
      app: connection?.app ?? null,
      ip: connection?.ip ?? null,
      label: connection ? this.label(connection) : null,
    };
    e.since = this.now();
    this.watch(documentId, e);
    this.changed(documentId);
  }

  /** AI 대화가 끝났다고 적었다. 그 대화가 쥐고 있을 때만 사람에게 돌아간다. */
  release(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    const e = this.docs.get(documentId);
    if (!e?.holder || conversationKey(e.holder.participant, e.holder.session) !== conversationKey(participant, connection?.session)) return false;
    this.free(documentId, e);
    return true;
  }

  /**
   * 사람이 도로 가져온다. 쥐고 있던 대화와 코어를 켠 뒤 이 작업에 요청을 보낸 모든 AI 대화는 다시 읽을 때까지 쓰지 못한다. 쥐고 있던 대화만
   * 막으면 다른 대화가 바로 커서를 가져가기 때문이다. 이미 사람에게 있으면 아무것도 바꾸지 않는다.
   */
  takeBack(documentId: string): boolean {
    const e = this.docs.get(documentId);
    if (!e?.holder) return false;
    e.mustReread.add(conversationKey(e.holder.participant, e.holder.session));
    for (const key of e.seen) e.mustReread.add(key);
    this.free(documentId, e);
    return true;
  }

  /** 그 AI 대화가 변경이나 개념을 다시 읽었다. 읽기도 이 작업에 보낸 요청이다. */
  reread(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    e.seen.add(key);
    e.mustReread.delete(key);
  }

  /**
   * MCP 세션이 코어에서 닫혔다(032 33절 12번, 대화를 닫음, 앱이 MCP 를 다시 붙임, bridge 가 다시 연결함). 그 대화가 쥔 커서를 모두 사람에게
   * 돌려주고 알린다. 다시 붙은 같은 대화가 "다른 대화가 고치는 중" 으로 막히지 않게 하려는 것이다. 사람이 가져간 것이 아니므로 다시 읽으라고
   * 표시하지 않는다. 닫힌 세션은 요청을 다시 보내지 못하므로 그 대화의 기록(요청을 보낸 대화, 다시 읽을 대화, 이름)도 지운다.
   */
  closed(session: string): void {
    this.labels.delete(session);
    const tail = `\n${session}`;
    for (const [documentId, e] of this.docs) {
      for (const set of [e.seen, e.mustReread]) for (const key of set) if (key.endsWith(tail)) set.delete(key);
      if (e.holder?.session === session) this.free(documentId, e);
    }
  }
}
