// 커서(999 3.1절, 032 33절, rawdev 2026-11-22). 작업마다 누가 개념을 고치는지를 하나로 정한다. 커서가 AI 에게 있으면 사람은 AI 가 끝날
// 때까지 기다리고, 커서가 사람에게 있으면 AI 의 작업이 기다린다. 사람이 작업하는 것을 AI 가 일일이 알 필요는 없고, 커서가 넘어갈 때 한 번 맞춘다.
// - 쥔 쪽은 사람 하나, AI 대화 하나, 또는 아무도 쥐지 않은 빈 상태다(032 47절, rawdev 2026-12-06). 사람은 참여자(키)마다 하나이고, 한 사람이
//   화면을 여럿 열어도 하나다. 처음은 빈 상태다(사람이 한 명이어도 같다).
// - 빈 커서는 커서가 필요한 쓰기를 처음 보낸 쪽이 묻지 않고 쥔다. AI 도 그렇다. 빈 커서를 AI 에게 주는 데 사람이 허락할 까닭이 없기 때문이다.
//   사람은 화면 위쪽의 [Edit] 으로도 쥔다.
// - AI 는 마지막 요청에 끝났다고 적어(done) 돌려주고, 커서는 빈 상태가 된다.
// - 쥔 쪽이 있으면 [Edit] 도 쓰기도 가져오지 않고, 거절하면서 쥔 쪽에게 요청을 접수한다. 한 쪽(사람은 참여자, AI 는 대화)의 요청은 하나다.
//   쥔 쪽이 사람이면 그 사람의 화면에 [Allow] [Not now] 가 뜨고, 수락하면 요청한 쪽으로 넘어간다. 거절하면 요청한 쪽의 다음 시도가
//   cursor_request_declined 로 거절되고, 그 뒤의 시도는 새 요청이다. 쥔 쪽이 AI 대화면 그 대화의 다음 응답에 요청이 한 번 실리고, AI 의 done 이
//   수락이다(커서는 빈 상태가 된다). 요청에 시간 한도는 없다.
// - 사람은 AI 가 쥔 커서를 [Force take back] 으로 확인을 거쳐 가져온다. 붙어 있는 사람 누구나 한다. 가져온 사람이 쥐고, 그 작업에 요청을 보낸
//   AI 대화는 다시 읽을 때까지(read_changes, read_concept) 쓰지 못한다. 그러지 않으면 하던 일을 잇는 AI 의 다음 요청이 바로 다시 쓰려 한다.
//   사람이 쥔 커서는 누구도 강제로 가져오지 않는다. 답이 없는 원격 사람은 설정에서 빼면 화면이 닫히고 15초 뒤 빈 상태가 된다.
// - 사람은 시간으로 돌려주지 않는다. 고치는 중에 고민하는 시간이 있기 때문이다. [Done], 요청 수락, 또는 그 사람의 화면이 모두 닫힌 채
//   15초가 지나면 돌려준다. 15초는 화면을 새로 고치는 동안 놓이지 않게 하려는 것이다.
// - 메모와 작업 의도(코어 조작), 읽기, 생성, 열린 제안에 대한 답은 커서와 상관없다.
// - AI 가 돌려주는 것을 잊고 한동안 아무 요청도 보내지 않으면 저절로 빈 상태가 된다(기본 5분). 가져온 것이 아니라서 AI 가 일을 이으면
//   다시 읽지 않고도 커서를 다시 쥔다.
// - AI 쪽에서 커서를 쥐는 것은 AI 대화다(032 33절 12번, rawdev 2026-12-01). 참여자는 나누지 않고 MCP 세션 하나를 대화 하나로 본다. 다른
//   대화가 쥐고 있으면 그 대화가 끝날 때까지 쓰지 못하고, 쥔 대화의 MCP 연결이 코어에서 닫히면 빈 상태가 된다.
// 지금 상태일 뿐 기록이 아니므로 AI 의 활동(activity.ts)처럼 코어의 메모리에만 둔다. 코어를 다시 켜면 빈 상태로 시작한다.
import type { CursorRequestView, CursorView, ParticipantId, WaitingCursor } from '@aic/protocol';
import { doingLine } from '../activity/activity.ts';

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

/** 커서를 쥐거나 요청하는 쪽. 사람이면 참여자, AI 면 대화(참여자와 연결)다. */
export interface CursorParty {
  kind: 'human' | 'ai';
  participant: ParticipantId;
  /** AI 대화의 연결. 사람과 MCP 가 아닌 AI 요청은 없다. */
  connection?: RequestConnection;
  /** 참여자의 보이는 이름. */
  name: string;
}

interface Holder {
  kind: 'human' | 'ai';
  participant: ParticipantId;
  /** 쥔 대화의 MCP 세션 번호. 사람이거나 MCP 가 아닌 AI 키의 요청이면 null 이다. */
  session: string | null;
  app: string | null;
  ip: string | null;
  /** 보이는 이름 "<앱> (conversation <n>)". 사람이거나 MCP 가 아닌 요청이면 null 이다. */
  label: string | null;
  /** 쥔 사람의 보이는 이름. AI 대화면 null 이다. */
  name: string | null;
}

/** 쥔 쪽에게 온 요청 하나. key 는 요청한 쪽(conversationKey)이고 한 쪽에 하나다. */
interface Request extends CursorRequestView {
  key: string;
  /** 수락하면 커서를 쥘 쪽. */
  holder: Holder;
  /** 쥔 쪽이 AI 대화일 때 그 대화의 응답에 실었는가. 한 번만 싣는다. */
  delivered: boolean;
}

interface Entry {
  /** 커서를 쥔 사람이나 AI 대화. 빈 상태면 null 이다. */
  holder: Holder | null;
  /** 지금 쥔 쪽이 쥔 때. 한 번도 넘어간 적이 없으면 null 이다. */
  since: string | null;
  /** 사람이 커서를 가져간 뒤 아직 다시 읽지 않은 AI 대화(conversationKey). */
  mustReread: Set<string>;
  /** 코어를 켠 뒤 이 작업에 요청을 보낸 AI 대화(conversationKey). 사람이 가져가면 모두 다시 읽어야 쓴다. 붙어 있는 AI 의 목록이기도 하다. */
  seen: Set<string>;
  /** AI 대화마다 doing 칸에 마지막으로 적은 한 줄(conversationKey). 붙어 있는 참여자 표시에 보인다. */
  doings: Map<string, { text: string; at: string }>;
  /** 쥔 쪽에게 온 요청. 온 차례다. 쥔 쪽이 바뀌면 지운다. */
  requests: Request[];
  /** 쥔 사람이 [Not now] 를 누른 요청의 쪽(conversationKey). 그 쪽의 다음 시도가 한 번 cursor_request_declined 로 거절된다. */
  declined: Set<string>;
  /** 마지막으로 강제 회수한 사람과 때. AI 의 cursor_taken 거절 글이 누가 가져갔는지 적는다. */
  forced: { participant: ParticipantId; name: string; at: string } | null;
  /** 커서를 쥔 AI 대화의 마지막 요청(ms). */
  lastAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** 쥔 사람의 화면이 모두 닫힌 뒤 돌려줄 때를 기다리는 타이머. */
  away: ReturnType<typeof setTimeout> | null;
  /**
   * 쥔 사람이 [Allow] 로 AI 대화에 넘긴 커서를 그 대화의 watch 가 깨워 알릴 것(rawdev 2026-12-09). 그 대화가 이 작업에 요청을 보내거나 쥔 쪽이
   * 바뀌면 지운다. delivered 는 aic watch 가 한 번 가져갔다는 표시다.
   */
  allowed: Allowed | null;
}

/** [Allow] 로 넘어간 커서의 깨우기 하나(rawdev 2026-12-09). key 는 받은 대화(conversationKey)다. */
interface Allowed {
  key: string;
  participant: ParticipantId;
  session: string | null;
  request: string;
  /** 허락한 사람의 보이는 이름. */
  name: string;
  at: string;
  delivered: boolean;
}

/** 붙어 있는 AI 대화 하나(032 47절). */
export interface ConversationSeen {
  participant: ParticipantId;
  session: string | null;
  label: string | null;
  doing: { text: string; at: string } | null;
}

/** 쥔 쪽(붙어 있는 참여자 표시와 엔진이 쓴다). */
export interface HolderInfo {
  kind: 'human' | 'ai';
  participant: ParticipantId;
  session: string | null;
  label: string | null;
  name: string | null;
  doing: { text: string; at: string } | null;
}

/** AI 의 요청이 이만큼 없으면 커서가 저절로 빈 상태가 된다. 환경 변수 AIC_CURSOR_IDLE_MS 로 바꾸고 0 이면 저절로 돌려주지 않는다. */
export const CURSOR_IDLE_MS = 5 * 60 * 1000;

/**
 * 커서를 쥔 사람의 화면이 모두 닫힌 뒤 이만큼 지나도 다시 열리지 않으면 빈 상태가 된다(032 47절 5번). 화면을 새로 고치는 동안 놓이지 않게
 * 하려는 것이다. 환경 변수 AIC_CURSOR_SCREEN_GRACE_MS 로 바꾸고 0 이면 화면이 닫혀도 돌려주지 않는다.
 */
export const CURSOR_SCREEN_GRACE_MS = 15 * 1000;

function envMs(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
}

export function cursorIdleMs(): number {
  return envMs('AIC_CURSOR_IDLE_MS', CURSOR_IDLE_MS);
}

export function cursorScreenGraceMs(): number {
  return envMs('AIC_CURSOR_SCREEN_GRACE_MS', CURSOR_SCREEN_GRACE_MS);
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

/** 같은 대화인지 가르는 열쇠. 참여자와 세션 번호만 쓴다. 사람은 세션이 없으므로 참여자 하나가 한 쪽이다. */
function conversationKey(participant: ParticipantId, session: string | null | undefined): string {
  return `${participant}\n${session ?? ''}`;
}

/** conversationKey 를 참여자와 세션 번호로 나눈다. 참여자 id 에는 줄바꿈이 없다. */
function splitKey(key: string): { participant: ParticipantId; session: string | null } {
  const at = key.indexOf('\n');
  return { participant: key.slice(0, at), session: key.slice(at + 1) || null };
}

function holderKey(h: Holder): string {
  return conversationKey(h.participant, h.session);
}

export class Cursors {
  private readonly docs = new Map<string, Entry>();
  /** MCP 세션마다 보이는 이름. 처음 볼 때 붙이고 세션이 닫히면 지운다. */
  private readonly labels = new Map<string, string>();
  /** 앱마다 지금까지 붙인 마지막 번호. 코어를 켠 뒤 줄지 않는다. */
  private readonly numbers = new Map<string, number>();
  /** 요청마다 붙이는 번호. 화면이 수락과 거절에 쓴다. 코어를 켠 뒤 줄지 않는다. */
  private requestNumber = 0;
  /**
   * 그 MCP 세션이 아직 코어에 열려 있는가. 서버(server.ts)가 자기 세션 목록으로 정한다. 엔진만 만들어 쓰는 곳은 늘 열려 있는 것으로 본다.
   * 닫힌 세션이 쥔 커서는 다른 대화가 가져간다.
   */
  connectionOpen: (session: string) => boolean = () => true;
  /**
   * 커서로 쓰기를 막는가. 엔진이 cursorOn 으로 정한다. 꺼져 있으면 보이는 모양이 예전 그대로(holder 가 human, participant 가 null)다.
   * 커서를 끈 코어와 엔진만 쓰는 곳의 화면과 응답이 바뀌지 않게 하려는 것이다.
   */
  enabled: () => boolean = () => true;
  /** 그 사람의 화면이 그 작업에 열려 있는가. 엔진이 붙어 있는 사람(Presence)으로 정한다. 화면이 닫힌 뒤 돌려줄 때 다시 본다. */
  screenOpen: (documentId: string, participant: ParticipantId) => boolean = () => false;
  /** 붙어 있는 AI 대화가 바뀌었다(처음 요청을 보냄, 세션이 닫힘). 엔진이 presence 알림으로 보낸다. */
  onPresence: (documentId: string) => void = () => {};
  /** 쥔 사람에게 온 요청이 바뀌었다(접수, 거절, 취소). 쥔 쪽은 그대로다. 엔진이 cursor 알림으로 보내 쥔 사람의 화면이 요청을 다시 읽는다. */
  onRequests: (documentId: string) => void = () => {};

  /** 쥔 쪽이 바뀌면 부른다. 서버가 event: cursor 알림으로 보낸다. */
  constructor(
    private readonly changed: (documentId: string) => void = () => {},
    private readonly now: () => string = () => new Date().toISOString(),
    /** AI 의 요청이 이만큼(ms) 없으면 저절로 돌려준다. 0 이면 하지 않는다. */
    private readonly idleMs: number = cursorIdleMs(),
    /** 쥔 사람의 화면이 모두 닫힌 뒤 이만큼(ms) 지나면 돌려준다. 0 이면 하지 않는다. */
    private readonly graceMs: number = cursorScreenGraceMs(),
  ) {}

  /** AI 대화의 쉬는 시간을 다시 잰다. 쥔 대화가 그대로일 때만 돌려준다. 사람은 시간으로 돌려주지 않는다. 프로세스를 붙잡지 않는다. */
  private watch(documentId: string, e: Entry): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    if (e.holder?.kind !== 'ai' || this.idleMs <= 0) return;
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

  /** 쥔 쪽을 바꾼다. 앞의 쥔 사람에게 온 요청과 거절 표시, 화면이 닫힌 뒤의 타이머는 그 사람의 것이라 지운다. 알린다. */
  private hand(documentId: string, e: Entry, holder: Holder | null): void {
    e.holder = holder;
    e.since = this.now();
    e.lastAt = Date.now();
    e.requests = [];
    e.declined.clear();
    // 깨울 것은 그 허락으로 쥔 대화의 것이라 쥔 쪽이 바뀌면 지운다. [Allow] 는 넘긴 뒤에 다시 둔다
    e.allowed = null;
    if (e.away) clearTimeout(e.away);
    e.away = null;
    this.watch(documentId, e);
    this.changed(documentId);
  }

  /** 빈 상태로 돌리고 알린다. */
  private free(documentId: string, e: Entry): void {
    this.hand(documentId, e, null);
  }

  private entry(documentId: string): Entry {
    let e = this.docs.get(documentId);
    if (!e) {
      e = { holder: null, since: null, mustReread: new Set(), seen: new Set(), doings: new Map(), requests: [], declined: new Set(), forced: null, lastAt: 0, timer: null, away: null, allowed: null };
      this.docs.set(documentId, e);
    }
    return e;
  }

  /** 그 대화를 붙어 있는 AI 로 넣는다. 처음이면 알린다. */
  private see(documentId: string, e: Entry, key: string): void {
    if (e.seen.has(key)) return;
    e.seen.add(key);
    this.onPresence(documentId);
  }

  private holderOfParty(party: CursorParty): Holder {
    const c = party.kind === 'ai' ? party.connection : undefined;
    return {
      kind: party.kind,
      participant: party.participant,
      session: c?.session ?? null,
      app: c?.app ?? null,
      ip: c?.ip ?? null,
      label: c ? this.label(c) : null,
      name: party.kind === 'human' ? party.name : null,
    };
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

  /**
   * AI 대화가 그 작업에 요청을 보냈다(어느 도구든). 커서를 쥔 대화면 쉬는 시간을 처음부터 다시 잰다. doing 을 적었으면 그 대화의 한 줄로
   * 둔다(붙어 있는 참여자 표시가 보인다).
   */
  touch(documentId: string, participant: ParticipantId, connection?: RequestConnection, doing?: string): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    if (connection) this.label(connection);
    const line = doingLine(doing);
    if (line) e.doings.set(key, { text: line, at: this.now() });
    if (e.holder?.kind === 'ai' && holderKey(e.holder) === key) e.lastAt = Date.now();
    // [Allow] 로 커서를 받은 대화가 이 작업에 요청을 보냈다. 깨어난 것이므로 깨울 것을 지운다(rawdev 2026-12-09)
    if (e.allowed?.key === key) e.allowed = null;
    this.see(documentId, e, key);
  }

  /**
   * 보이는 모양. viewer 를 주면 그 쪽에 맞춘다. 쥔 쪽 자신에게는 온 요청(requests)을, 요청하고 기다리는 쪽에게는 그 요청(requested)을 싣는다.
   * 다른 쪽에는 싣지 않는다. 쥔 AI 대화에게도 답하기 전의 요청을 싣는다(describe_document).
   */
  view(documentId: string, viewer?: { participant: ParticipantId; connection?: RequestConnection }): CursorView {
    if (!this.enabled()) return { holder: 'human', participant: null, since: null };
    const e = this.docs.get(documentId);
    const h = e?.holder;
    if (!e || !h) return { holder: null, participant: null, since: e?.since ?? null };
    const viewerKey = viewer ? conversationKey(viewer.participant, viewer.connection?.session) : null;
    const mine = viewerKey !== null && viewerKey === holderKey(h) && e.requests.length > 0 ? { requests: e.requests.map(requestView) } : {};
    const asked = viewerKey !== null ? e.requests.find((r) => r.key === viewerKey) : undefined;
    const waiting = asked ? { requested: { id: asked.id, at: asked.at } } : {};
    if (h.kind === 'human') {
      return { holder: 'human', participant: h.participant, since: e.since, ...(h.name !== null ? { name: h.name } : {}), ...mine, ...waiting };
    }
    return {
      holder: 'ai',
      participant: h.participant,
      since: e.since,
      ...(h.app !== null ? { app: h.app } : {}),
      ...(h.label !== null ? { label: h.label } : {}),
      ...(h.ip !== null && !isLoopback(h.ip) ? { ip: h.ip } : {}),
      ...mine,
      ...waiting,
    };
  }

  /** 커서를 쥔 AI 참여자. 사람이 쥐었거나 빈 상태면 null 이다. */
  heldByAi(documentId: string): ParticipantId | null {
    const h = this.docs.get(documentId)?.holder;
    return h?.kind === 'ai' ? h.participant : null;
  }

  /** 커서를 쥔 사람. AI 가 쥐었거나 빈 상태면 null 이다. */
  heldByPerson(documentId: string): { participant: ParticipantId; name: string } | null {
    const h = this.docs.get(documentId)?.holder;
    return h?.kind === 'human' ? { participant: h.participant, name: h.name ?? h.participant } : null;
  }

  /**
   * 다른 AI 대화가 커서를 쥐고 있고 그 연결이 아직 열려 있으면 그 대화의 보이는 이름(MCP 가 아닌 대화면 null)을 담아 돌려준다. 사람이 쥐었거나,
   * 빈 상태거나, 이 대화가 쥐고 있거나, 쥔 대화의 연결이 닫혔으면 null 이다.
   */
  heldByOther(documentId: string, participant: ParticipantId, connection?: RequestConnection): { label: string | null } | null {
    const h = this.docs.get(documentId)?.holder;
    if (!h || h.kind !== 'ai' || holderKey(h) === conversationKey(participant, connection?.session)) return null;
    if (h.session !== null && !this.connectionOpen(h.session)) return null;
    return { label: h.label };
  }

  /** 다른 사람이 커서를 쥐었으면 그 사람과 이름을 돌려준다. 아니면 null 이다. */
  heldByOtherPerson(documentId: string, participant: ParticipantId): { participant: ParticipantId; name: string } | null {
    const held = this.heldByPerson(documentId);
    return held && held.participant !== participant ? held : null;
  }

  /** 사람이 가져간 뒤 그 AI 대화가 아직 다시 읽지 않았다. */
  mustReread(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    return this.docs.get(documentId)?.mustReread.has(conversationKey(participant, connection?.session)) ?? false;
  }

  /**
   * AI 대화가 커서가 필요한 쓰기를 보냈다. 이미 그 대화가 쥐고 있으면 아무것도 바꾸지 않는다. 다른 대화나 사람이 쥐었는지는 부르는 쪽이
   * 먼저 본다.
   */
  take(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    this.see(documentId, e, key);
    e.lastAt = Date.now();
    if (e.holder?.kind === 'ai' && holderKey(e.holder) === key) return;
    this.hand(documentId, e, this.holderOfParty({ kind: 'ai', participant, ...(connection ? { connection } : {}), name: participant }));
  }

  /**
   * 사람이 커서를 쥔다([Edit], 빈 커서에서 바로 고침). 이미 그 사람이 쥐고 있으면 아무것도 바꾸지 않고 false 다. AI 나 다른 사람이 쥐었는지는
   * 부르는 쪽이 먼저 본다. AI 에게서 가져오는 것은 takeBack 이다.
   */
  takeByPerson(documentId: string, participant: ParticipantId, name: string): boolean {
    const e = this.entry(documentId);
    if (e.holder?.kind === 'human' && e.holder.participant === participant) return false;
    this.hand(documentId, e, this.holderOfParty({ kind: 'human', participant, name }));
    this.leftAlone(documentId, e);
    return true;
  }

  /** 사람이 [Done] 을 눌렀다. 그 사람이 쥐고 있을 때만 빈 상태로 돌아간다. */
  giveBack(documentId: string, participant: ParticipantId): boolean {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'human' || e.holder.participant !== participant) return false;
    this.free(documentId, e);
    return true;
  }

  /** AI 대화가 끝났다고 적었다. 그 대화가 쥐고 있을 때만 빈 상태로 돌아간다. */
  release(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'ai' || holderKey(e.holder) !== conversationKey(participant, connection?.session)) return false;
    this.free(documentId, e);
    return true;
  }

  /**
   * 사람이 AI 에게서 강제로 가져온다([Force take back]). 가져온 사람이 쥔다. 쥐고 있던 대화와 코어를 켠 뒤 이 작업에 요청을 보낸 모든 AI 대화는
   * 다시 읽을 때까지 쓰지 못한다. 쥐고 있던 대화만 막으면 다른 대화가 바로 쓰려 하기 때문이다. 누가 가져갔는지 둔다. AI 가 쥐고 있지 않으면
   * 아무것도 바꾸지 않는다. 사람이 쥔 커서는 강제로 가져오지 않는다.
   */
  takeBack(documentId: string, person: { participant: ParticipantId; name: string }): boolean {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'ai') return false;
    e.mustReread.add(holderKey(e.holder));
    for (const key of e.seen) e.mustReread.add(key);
    e.forced = { participant: person.participant, name: person.name, at: this.now() };
    this.hand(documentId, e, this.holderOfParty({ kind: 'human', ...person }));
    this.leftAlone(documentId, e);
    return true;
  }

  /**
   * 쥔 쪽에게 요청을 접수한다(032 47절 6번, 6-1번). 같은 쪽의 요청은 하나라서 이미 있으면 그것을 돌려준다. 새로 접수하면 쥔 사람의 화면이
   * 다시 읽도록 알린다. 쥔 쪽이 AI 대화면 그 대화의 다음 응답에 실린다(deliver). 빈 상태면 null 이다.
   */
  request(documentId: string, party: CursorParty): CursorRequestView | null {
    const e = this.docs.get(documentId);
    if (!e?.holder) return null;
    const key = conversationKey(party.participant, party.kind === 'ai' ? party.connection?.session : null);
    const found = e.requests.find((r) => r.key === key);
    if (found) return requestView(found);
    const holder = this.holderOfParty(party);
    this.requestNumber += 1;
    const r: Request = {
      id: `q${this.requestNumber}`,
      participant: party.participant,
      kind: party.kind,
      name: party.name,
      ...(holder.label !== null ? { label: holder.label } : {}),
      at: this.now(),
      key,
      holder,
      delivered: false,
    };
    e.requests.push(r);
    this.onRequests(documentId);
    return requestView(r);
  }

  /** 쥔 사람이 그 쪽의 요청을 거절했는가. 거절 표시는 한 번만 쓰고 지운다. 그 뒤의 시도는 새 요청이 된다. */
  takeDeclined(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    return this.docs.get(documentId)?.declined.delete(conversationKey(participant, connection?.session)) ?? false;
  }

  /**
   * 쥔 사람이 요청을 수락했다([Allow]). 커서가 요청한 쪽으로 넘어간다. AI 면 그 대화가 쥐고 다음 쓰기가 된다. 쥔 사람이 아니거나 그 요청이
   * 없으면 null 이다. AI 대화에 넘겼으면 그 대화의 watch 가 깨울 것을 둔다(rawdev 2026-12-09). cursor_with_person 으로 거절된 AI 는 턴을 끝냈을
   * 수 있어, 깨우지 않으면 커서를 쥔 채 5분이 지나야 풀린다.
   */
  allow(documentId: string, participant: ParticipantId, requestId: string): CursorRequestView | null {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'human' || e.holder.participant !== participant) return null;
    const r = e.requests.find((x) => x.id === requestId);
    if (!r) return null;
    const by = e.holder.name ?? participant;
    this.hand(documentId, e, r.holder);
    if (r.holder.kind === 'ai') e.allowed = { key: r.key, participant: r.holder.participant, session: r.holder.session, request: r.id, name: by, at: this.now(), delivered: false };
    this.leftAlone(documentId, e);
    return requestView(r);
  }

  /**
   * [Allow] 로 커서를 받은 AI 대화를 깨울 것(rawdev 2026-12-09). 그 대화가 아직 이 작업에 요청을 보내지 않았고 아직 쥐고 있을 때만 있다.
   * mine 은 읽는 watch 가 그 대화(MCP 세션)의 것인가이고, 서버가 Codex 대화 번호와 세션으로 가른다. 가르지 못하면 null 이다. take 면 한 번만
   * 준다(aic watch 는 깨우고 끝난다). Codex 의 watcher 는 take 하지 않고, 그 대화가 요청을 보내 이것이 사라지면 처리된 것으로 본다.
   */
  allowedWake(documentId: string, participant: ParticipantId, mine: (session: string | null) => boolean, take: boolean): WaitingCursor | null {
    const w = this.docs.get(documentId)?.allowed;
    if (!w || w.participant !== participant || w.delivered || !mine(w.session)) return null;
    if (take) w.delivered = true;
    return { request: w.request, name: w.name, at: w.at };
  }

  /** 쥔 사람이 요청을 거절했다([Not now]). 요청을 지우고, 그 쪽의 다음 시도가 cursor_request_declined 를 받는다. */
  decline(documentId: string, participant: ParticipantId, requestId: string): CursorRequestView | null {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'human' || e.holder.participant !== participant) return null;
    const at = e.requests.findIndex((x) => x.id === requestId);
    if (at < 0) return null;
    const [r] = e.requests.splice(at, 1);
    e.declined.add(r.key);
    this.onRequests(documentId);
    return requestView(r);
  }

  /** 요청한 사람이 자기 요청을 거두었다([Cancel]). 없으면 false 다. */
  cancelRequest(documentId: string, participant: ParticipantId): boolean {
    const e = this.docs.get(documentId);
    const key = conversationKey(participant, null);
    const at = e ? e.requests.findIndex((r) => r.key === key) : -1;
    if (!e || at < 0) return false;
    e.requests.splice(at, 1);
    this.onRequests(documentId);
    return true;
  }

  /**
   * 이 AI 대화가 쥔 커서에 온 요청 가운데 아직 그 대화에 싣지 않은 것(032 47절 6-1번). MCP 가 그 대화의 다음 응답에 싣는다. 한 번만 싣도록
   * 실었다고 표시한다. 작업마다 온 차례다.
   */
  deliver(participant: ParticipantId, connection?: RequestConnection): Array<{ documentId: string; request: CursorRequestView }> {
    const key = conversationKey(participant, connection?.session);
    const out: Array<{ documentId: string; request: CursorRequestView }> = [];
    for (const [documentId, e] of this.docs) {
      if (e.holder?.kind !== 'ai' || holderKey(e.holder) !== key) continue;
      for (const r of e.requests) {
        if (r.delivered) continue;
        r.delivered = true;
        out.push({ documentId, request: requestView(r) });
      }
    }
    return out;
  }

  /** 마지막으로 강제 회수한 사람. 없으면 null 이다. */
  forcedBy(documentId: string): { participant: ParticipantId; name: string; at: string } | null {
    return this.docs.get(documentId)?.forced ?? null;
  }

  /** 그 AI 대화가 변경이나 개념을 다시 읽었다. 읽기도 이 작업에 보낸 요청이다. */
  reread(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = conversationKey(participant, connection?.session);
    e.mustReread.delete(key);
    this.see(documentId, e, key);
  }

  /**
   * 그 사람의 화면이 그 작업에서 모두 닫혔다(엔진이 Presence 로 부른다). 그 사람이 쥐고 있으면 graceMs 뒤에도 화면이 다시 열리지 않았을 때
   * 빈 상태로 돌린다. 새로 고침처럼 곧 다시 열리면 그대로다.
   */
  screensClosed(documentId: string, participant: ParticipantId): void {
    const e = this.docs.get(documentId);
    if (!e || e.holder?.kind !== 'human' || e.holder.participant !== participant || this.graceMs <= 0) return;
    if (e.away) clearTimeout(e.away);
    const holder = e.holder;
    e.away = setTimeout(() => {
      e.away = null;
      if (e.holder === holder && !this.screenOpen(documentId, participant)) this.free(documentId, e);
    }, this.graceMs);
    e.away.unref?.();
  }

  /** 그 사람의 화면이 그 작업에 다시 열렸다. 기다리던 돌려주기를 그만둔다. */
  screensOpened(documentId: string, participant: ParticipantId): void {
    const e = this.docs.get(documentId);
    if (!e?.away || e.holder?.participant !== participant) return;
    clearTimeout(e.away);
    e.away = null;
  }

  /** 사람이 쥐었는데 그 사람의 화면이 이미 하나도 없으면(화면이 닫힌 뒤 수락으로 넘어온 경우) 화면이 닫힌 것과 같이 기다린다. */
  private leftAlone(documentId: string, e: Entry): void {
    const h = e.holder;
    if (h?.kind === 'human' && !this.screenOpen(documentId, h.participant) && this.wasSeenOnScreen(documentId, h.participant)) this.screensClosed(documentId, h.participant);
  }

  /** 그 사람이 이 작업에 화면을 연 적이 있는가. 화면 없이 API 로만 쓰는 쪽(시험, 엔진만 쓰는 곳)은 화면이 닫혔다고 보지 않는다. */
  private wasSeenOnScreen(documentId: string, participant: ParticipantId): boolean {
    return this.screened.get(documentId)?.has(participant) ?? false;
  }

  /** 작업마다 화면을 연 적이 있는 사람. 엔진이 Presence 로 넣는다. */
  private readonly screened = new Map<string, Set<ParticipantId>>();

  /** 그 사람이 그 작업에 화면을 열었다(엔진이 Presence 로 부른다). */
  screenSeen(documentId: string, participant: ParticipantId): void {
    const set = this.screened.get(documentId) ?? new Set<ParticipantId>();
    set.add(participant);
    this.screened.set(documentId, set);
    this.screensOpened(documentId, participant);
  }

  /**
   * 이 작업에 붙어 있는 AI 대화(032 47절). 코어를 켠 뒤 이 작업에 요청을 보냈고 MCP 연결이 열려 있는 대화다. MCP 가 아닌 AI 키의 요청은
   * 연결이 없으므로 넣지 않는다(커서를 쥐었으면 부르는 쪽이 쥔 쪽으로 넣는다). 처음 본 차례다.
   */
  conversations(documentId: string): ConversationSeen[] {
    const e = this.docs.get(documentId);
    if (!e) return [];
    const out: ConversationSeen[] = [];
    for (const key of e.seen) {
      const { participant, session } = splitKey(key);
      if (session === null || !this.connectionOpen(session)) continue;
      out.push({ participant, session, label: this.labels.get(session) ?? null, doing: e.doings.get(key) ?? null });
    }
    return out;
  }

  /** 커서를 쥔 쪽. 빈 상태면 null 이다. */
  holderOf(documentId: string): HolderInfo | null {
    const e = this.docs.get(documentId);
    const h = e?.holder;
    if (!e || !h) return null;
    return { kind: h.kind, participant: h.participant, session: h.session, label: h.label, name: h.name, doing: h.kind === 'ai' ? (e.doings.get(holderKey(h)) ?? null) : null };
  }

  /**
   * MCP 세션이 코어에서 닫혔다(032 33절 12번, 대화를 닫음, 앱이 MCP 를 다시 붙임, bridge 가 다시 연결함). 그 대화가 쥔 커서를 모두 빈 상태로
   * 돌려주고 알린다. 다시 붙은 같은 대화가 "다른 대화가 고치는 중" 으로 막히지 않게 하려는 것이다. 사람이 가져간 것이 아니므로 다시 읽으라고
   * 표시하지 않는다. 닫힌 세션은 요청을 다시 보내지 못하므로 그 대화의 기록(요청을 보낸 대화, 다시 읽을 대화, 이름, 쥔 사람에게 보낸 요청)도
   * 지운다. 그 대화가 붙어 있던 작업에는 붙어 있는 참여자가 바뀌었다고 알린다.
   */
  closed(session: string): void {
    this.labels.delete(session);
    const tail = `\n${session}`;
    for (const [documentId, e] of this.docs) this.forget(documentId, e, (key) => key.endsWith(tail), (h) => h.kind === 'ai' && h.session === session);
  }

  /**
   * 참여자를 뺐다(032 47절 4번, 키를 모두 거둠). 그 참여자의 대화 기록과 요청을 지운다. 다음 요청부터 키가 거절되므로 다시 쓸 일이 없다. 그
   * 참여자가 AI 면 쥔 커서를 곧바로 빈 상태로 돌린다(세션이 닫힌 것과 같다). 사람이면 화면이 모두 닫힌 것과 같이 graceMs 뒤에 빈 상태가 된다
   * (draft_participant_cursor.md 3.5절). 거둔 키로는 화면을 다시 열지 못하므로 그대로 풀린다.
   */
  dropParticipant(participant: ParticipantId): void {
    const head = `${participant}\n`;
    for (const [documentId, e] of this.docs) {
      this.screened.get(documentId)?.delete(participant);
      this.forget(documentId, e, (key) => key.startsWith(head), (h) => h.kind === 'ai' && h.participant === participant);
      if (e.holder?.kind === 'human' && e.holder.participant === participant) this.screensClosed(documentId, participant);
    }
  }

  private forget(documentId: string, e: Entry, match: (key: string) => boolean, holds: (h: Holder) => boolean): void {
    let gone = false;
    for (const key of e.seen) if (match(key)) gone = e.seen.delete(key) || gone;
    for (const key of e.mustReread) if (match(key)) e.mustReread.delete(key);
    for (const key of e.doings.keys()) if (match(key)) e.doings.delete(key);
    for (const key of e.declined) if (match(key)) e.declined.delete(key);
    const before = e.requests.length;
    e.requests = e.requests.filter((r) => !match(r.key));
    if (e.holder && holds(e.holder)) {
      this.free(documentId, e);
      return;
    }
    if (e.requests.length !== before) this.onRequests(documentId);
    if (gone) this.onPresence(documentId);
  }
}

function requestView(r: Request): CursorRequestView {
  return { id: r.id, participant: r.participant, kind: r.kind, name: r.name, ...(r.label !== undefined ? { label: r.label } : {}), at: r.at };
}
