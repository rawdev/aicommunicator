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
// - 도는 AI 토론에서만 다르다(cursor.md 6절 9번). 차례를 쥔 AI 가 이 커서에 막혔고 쥔 사람이 2분 동안 고치지 않았으면 AIC 가 거둔다. 언제
//   거두는지는 turns.ts 가 정하고, 여기는 마지막으로 고친 때만 안다.
// - 메모와 작업 의도(코어 조작), 읽기, 생성, 열린 제안에 대한 답은 커서와 상관없다.
// - AI 가 돌려주는 것을 잊고 한동안 아무 요청도 보내지 않으면 저절로 빈 상태가 된다(기본 5분). 가져온 것이 아니라서 AI 가 일을 이으면
//   다시 읽지 않고도 커서를 다시 쥔다.
// - AI 쪽에서 커서를 쥐는 것은 AI 대화다(032 33절 12번, rawdev 2026-12-01). 참여자는 나누지 않고 MCP 세션 하나를 대화 하나로 본다. 다른
//   대화가 쥐고 있으면 그 대화가 끝날 때까지 쓰지 못하고, 쥔 대화의 MCP 연결이 코어에서 닫히면 빈 상태가 된다.
// - 같은 Codex 대화(대화 번호가 같음)가 새 MCP 세션으로 다시 붙으면 서버가 알리고(reconnected), 옛 세션의 대화 상태를 새 세션으로 옮긴다
//   (rawdev 2026-12-11). 그 뒤 옛 세션의 요청도 같은 대화의 것으로 본다. 깨운 Codex 가 새 세션으로 붙을 때 [Allow] 로 옛 세션에 간 커서를 쓰지
//   못했고, 붙어 있는 표시가 깨울 때마다 늘었다.
// - 붙어 있는 AI 대화는 그 작업에 오래(기본 5분) 요청이 없으면 표시에서 빠진다. 다시 요청하면 다시 나온다(rawdev 2026-12-11).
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
  /**
   * 코어를 켠 뒤 이 작업에 요청을 보낸 AI 대화(conversationKey)와 그 대화의 마지막 요청(ms). 사람이 가져가면 모두 다시 읽어야 쓴다. 붙어 있는 AI 의
   * 목록이기도 하다(오래 요청이 없는 대화는 빼고 보인다). 처음 본 차례다.
   */
  seen: Map<string, number>;
  /** AI 대화마다 doing 칸에 마지막으로 적은 한 줄(conversationKey). 붙어 있는 참여자 표시에 보인다. */
  doings: Map<string, { text: string; at: string }>;
  /** 쥔 쪽에게 온 요청. 온 차례다. 쥔 쪽이 바뀌면 지운다. */
  requests: Request[];
  /** 쥔 사람이 [Not now] 를 누른 요청의 쪽(conversationKey). 그 쪽의 다음 시도가 한 번 cursor_request_declined 로 거절된다. */
  declined: Set<string>;
  /** 쥔 사람이 마지막으로 고친 때(ms). 쥔 때, 저장한 쓰기, 화면이 알린 고치는 기미다. */
  editedAt: number;
  /** 도는 토론 때문에 커서를 거둔 사람과 때. 그 사람이 다시 쥐면 지운다. */
  returned: { participant: ParticipantId; at: string } | null;
  /** 마지막으로 강제 회수한 사람과 때. AI 의 cursor_taken 거절 글이 누가 가져갔는지 적는다. */
  forced: { participant: ParticipantId; name: string; at: string } | null;
  /** 커서를 쥔 AI 대화의 마지막 요청(ms). */
  lastAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** 쥔 사람의 화면이 모두 닫힌 뒤 돌려줄 때를 기다리는 타이머. */
  away: ReturnType<typeof setTimeout> | null;
  /** 붙어 있는 AI 대화가 오래 요청이 없어 표시에서 빠질 때를 알리는 타이머. 가장 먼저 빠질 대화에 맞춘다. */
  idle: ReturnType<typeof setTimeout> | null;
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

/**
 * 도는 AI 토론에서 차례를 쥔 AI 가 사람의 커서에 막혔을 때, 쥔 사람이 이만큼 고치지 않았으면 커서를 거둔다(cursor.md 6절 9번). 토론 밖에서는
 * 쓰지 않는다. 환경 변수 AIC_CURSOR_QUIET_MS 로 바꾸고 0 이면 거두지 않는다.
 */
export const CURSOR_QUIET_MS = 2 * 60 * 1000;

/**
 * 붙어 있는 AI 대화가 그 작업에 이만큼 요청을 보내지 않으면 표시에서 뺀다(rawdev 2026-12-11). 대화창이 MCP 세션을 닫지(DELETE) 않고 프로세스를
 * 끝내면 코어는 대화가 끝난 것을 모르기 때문이다. 다시 요청하면 다시 나온다. 커서를 쥐었거나 쥔 쪽에게 보낸 요청이 기다리는 대화는 빼지 않는다.
 * 커서가 저절로 빈 상태가 되는 시간(CURSOR_IDLE_MS)과 같다. 서버는 대화 번호를 모르는 Codex 연결을 짐작할 때도 이 시간으로 낡은 연결을 뺀다.
 * 환경 변수 AIC_PRESENCE_IDLE_MS 로 바꾸고 0 이면 빼지 않는다.
 */
export const PRESENCE_IDLE_MS = 5 * 60 * 1000;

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

export function cursorQuietMs(): number {
  return envMs('AIC_CURSOR_QUIET_MS', CURSOR_QUIET_MS);
}

export function presenceIdleMs(): number {
  return envMs('AIC_PRESENCE_IDLE_MS', PRESENCE_IDLE_MS);
}

/** 보이는 앱 이름. MCP initialize 의 clientInfo.name 에서 줄바꿈 같은 제어 문자를 빼고 60자로 자른다. 비면 AI 다. */
export function appName(name: unknown): string {
  const clean = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60).trim() : '';
  return clean || 'AI';
}

/** AI 대화창의 종류(turn-taking.md 4절). 앱이 initialize 에서 알린 이름으로 정한다. Codex 는 codex-mcp-client, Claude Code 는 claude-code 로 알린다. */
export type AppKind = 'codex' | 'claude' | 'other';
export function appKind(app: string): AppKind {
  if (/codex/i.test(app)) return 'codex';
  return /^claude[ -]?code/i.test(app) ? 'claude' : 'other';
}

/** 사람이 알아보는 대화창 이름. 종류를 알면 그 이름이고 모르면 앱이 알린 이름 그대로다. */
export function appTitle(app: string): string {
  const kind = appKind(app);
  return kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude Code' : app;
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
  /**
   * 같은 대화가 새 MCP 세션으로 다시 붙었을 때 옛 세션 번호에서 지금 세션 번호로(reconnected, rawdev 2026-12-11). 값은 늘 이어진 끝의 세션이다.
   * 옛 세션의 요청도 이것으로 같은 대화의 열쇠를 쓴다. 지금 세션이 닫히면 지운다.
   */
  private readonly moved = new Map<string, string>();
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
    /** 붙어 있는 AI 대화가 그 작업에 이만큼(ms) 요청이 없으면 표시에서 뺀다. 0 이면 빼지 않는다. 서버가 낡은 MCP 연결을 가를 때도 읽는다. */
    readonly presenceMs: number = presenceIdleMs(),
  ) {}

  /** 그 세션이 이어진 지금 세션 번호. 이어진 적이 없으면 그대로다. */
  sessionNow(session: string): string {
    return this.moved.get(session) ?? session;
  }

  /** 같은 대화인지 가르는 열쇠. 다시 붙은 대화의 옛 세션은 지금 세션의 열쇠를 쓴다. */
  private keyOf(participant: ParticipantId, connection?: RequestConnection): string {
    return conversationKey(participant, connection ? this.sessionNow(connection.session) : null);
  }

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
    e.editedAt = Date.now();
    if (holder?.kind === 'human' && e.returned?.participant === holder.participant) e.returned = null;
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
      e = { holder: null, since: null, mustReread: new Set(), seen: new Map(), doings: new Map(), requests: [], declined: new Set(), editedAt: 0, returned: null, forced: null, lastAt: 0, timer: null, away: null, idle: null, allowed: null };
      this.docs.set(documentId, e);
    }
    return e;
  }

  /**
   * 그 대화를 붙어 있는 AI 로 넣고 마지막 요청을 적는다. 처음이거나 오래 요청이 없어 표시에서 빠졌던 대화면 알린다. 처음 본 차례는 그대로다.
   */
  private see(documentId: string, e: Entry, key: string): void {
    const last = e.seen.get(key);
    e.seen.set(key, Date.now());
    if (last === undefined || this.idleSince(last)) this.onPresence(documentId);
    this.watchIdle(documentId, e);
  }

  /** 그때의 요청 뒤로 표시에서 뺄 만큼 지났는가. */
  private idleSince(at: number): boolean {
    return this.presenceMs > 0 && Date.now() - at >= this.presenceMs;
  }

  /**
   * 오래 요청이 없어도 표시에서 빼지 않는 대화인가. 커서를 쥐었거나 쥔 쪽에게 보낸 요청이 기다리는 대화다. 사람이 답할 때까지 그 대화는 기다리는
   * 중이기 때문이다. 쥔 쪽이 바뀌거나 요청이 지워지면 cursor 알림으로 화면이 다시 읽는다.
   */
  private keeps(e: Entry, key: string): boolean {
    return (e.holder !== null && holderKey(e.holder) === key) || e.requests.some((r) => r.key === key);
  }

  /**
   * 붙어 있는 AI 대화가 오래 요청이 없어 표시에서 빠질 때 알린다(presence). 가장 먼저 빠질 대화에 맞춰 잰다. 요청마다 다시 잰다. 프로세스를 붙잡지
   * 않는다.
   */
  private watchIdle(documentId: string, e: Entry): void {
    if (e.idle) clearTimeout(e.idle);
    e.idle = null;
    if (this.presenceMs <= 0) return;
    const now = Date.now();
    let next = Infinity;
    for (const at of e.seen.values()) if (at + this.presenceMs > now) next = Math.min(next, at + this.presenceMs);
    if (next === Infinity) return;
    e.idle = setTimeout(() => {
      e.idle = null;
      this.onPresence(documentId);
      this.watchIdle(documentId, e);
    }, Math.max(1, next - now));
    e.idle.unref?.();
  }

  private holderOfParty(party: CursorParty): Holder {
    const c = party.kind === 'ai' ? party.connection : undefined;
    return {
      kind: party.kind,
      participant: party.participant,
      session: c ? this.sessionNow(c.session) : null,
      app: c?.app ?? null,
      ip: c?.ip ?? null,
      label: c ? this.label(c) : null,
      name: party.kind === 'human' ? party.name : null,
    };
  }

  /**
   * 그 연결의 보이는 이름 "<앱> (conversation <n>)". 코어를 켠 뒤 앱마다 처음 본 차례로 번호를 붙인다. 다시 붙은 대화의 옛 세션은 지금 세션의
   * 이름이다.
   */
  label(connection: RequestConnection): string {
    const session = this.sessionNow(connection.session);
    let label = this.labels.get(session);
    if (label === undefined) {
      const n = (this.numbers.get(connection.app) ?? 0) + 1;
      this.numbers.set(connection.app, n);
      label = `${connection.app} (conversation ${n})`;
      this.labels.set(session, label);
    }
    return label;
  }

  /**
   * AI 대화가 그 작업에 요청을 보냈다(어느 도구든). 커서를 쥔 대화면 쉬는 시간을 처음부터 다시 잰다. doing 을 적었으면 그 대화의 한 줄로
   * 둔다(붙어 있는 참여자 표시가 보인다).
   */
  touch(documentId: string, participant: ParticipantId, connection?: RequestConnection, doing?: string): void {
    const e = this.entry(documentId);
    const key = this.keyOf(participant, connection);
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
    const back = viewer && e?.returned?.participant === viewer.participant ? { returned: e.returned.at } : {};
    if (!e || !h) return { holder: null, participant: null, since: e?.since ?? null, ...back };
    const viewerKey = viewer ? this.keyOf(viewer.participant, viewer.connection) : null;
    const mine = viewerKey !== null && viewerKey === holderKey(h) && e.requests.length > 0 ? { requests: e.requests.map(requestView) } : {};
    const asked = viewerKey !== null ? e.requests.find((r) => r.key === viewerKey) : undefined;
    const waiting = asked ? { requested: { id: asked.id, at: asked.at } } : {};
    if (h.kind === 'human') {
      return { holder: 'human', participant: h.participant, since: e.since, ...(h.name !== null ? { name: h.name } : {}), ...mine, ...waiting, ...back };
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
      ...back,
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
    if (!h || h.kind !== 'ai' || holderKey(h) === this.keyOf(participant, connection)) return null;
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
    return this.docs.get(documentId)?.mustReread.has(this.keyOf(participant, connection)) ?? false;
  }

  /**
   * AI 대화가 커서가 필요한 쓰기를 보냈다. 이미 그 대화가 쥐고 있으면 아무것도 바꾸지 않는다. 다른 대화나 사람이 쥐었는지는 부르는 쪽이
   * 먼저 본다.
   */
  take(documentId: string, participant: ParticipantId, connection?: RequestConnection): void {
    const e = this.entry(documentId);
    const key = this.keyOf(participant, connection);
    this.see(documentId, e, key);
    e.lastAt = Date.now();
    if (e.holder?.kind === 'ai' && holderKey(e.holder) === key) return;
    this.hand(documentId, e, this.holderOfParty({ kind: 'ai', participant, ...(connection ? { connection } : {}), name: participant }));
  }

  /**
   * 사람이 커서를 쥔다([Edit], 빈 커서에서 바로 고침). 이미 그 사람이 쥐고 있으면 고친 때만 적고 false 다. AI 나 다른 사람이 쥐었는지는
   * 부르는 쪽이 먼저 본다. AI 에게서 가져오는 것은 takeBack 이다.
   */
  takeByPerson(documentId: string, participant: ParticipantId, name: string): boolean {
    const e = this.entry(documentId);
    if (e.holder?.kind === 'human' && e.holder.participant === participant) {
      e.editedAt = Date.now();
      return false;
    }
    this.hand(documentId, e, this.holderOfParty({ kind: 'human', participant, name }));
    this.leftAlone(documentId, e);
    return true;
  }

  /** 쥔 사람의 화면이 고치는 기미(글자를 침, 누름)를 알렸다. 그 사람이 쥐고 있을 때만 적는다. */
  editing(documentId: string, participant: ParticipantId): void {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind === 'human' && e.holder.participant === participant) e.editedAt = Date.now();
  }

  /** 쥔 사람이 마지막으로 고친 때(ms). 사람이 쥐지 않았으면 null 이다. */
  editedAt(documentId: string): number | null {
    const e = this.docs.get(documentId);
    return e?.holder?.kind === 'human' ? e.editedAt : null;
  }

  /** 사람이 쥔 커서를 도는 토론 때문에 거둔다고 적는다. 그 사람의 화면이 까닭을 보인다. 쥔 쪽은 부른 쪽이 바꾼다. */
  noteReturned(documentId: string): void {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind === 'human') e.returned = { participant: e.holder.participant, at: this.now() };
  }

  /** 도는 토론에서 오래 고치지 않은 사람의 커서를 빈 상태로 돌린다. 쥐고 있던 사람의 이름을 돌려주고, 사람이 쥐지 않았으면 null 이다. */
  returnQuiet(documentId: string): string | null {
    const e = this.docs.get(documentId);
    if (e?.holder?.kind !== 'human') return null;
    const name = e.holder.name ?? e.holder.participant;
    this.noteReturned(documentId);
    this.free(documentId, e);
    return name;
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
    if (e?.holder?.kind !== 'ai' || holderKey(e.holder) !== this.keyOf(participant, connection)) return false;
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
    for (const key of e.seen.keys()) e.mustReread.add(key);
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
    const key = this.keyOf(party.participant, party.kind === 'ai' ? party.connection : undefined);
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

  /**
   * 그 쪽이 쥔 쪽에게 보낸 요청이 아직 답을 기다리는가(rawdev 2026-12-11). 엔진이 같은 대화가 다시 보낸 쓰기의 거절 글을 처음 것과 다르게 쓴다.
   */
  requestPending(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    const key = this.keyOf(participant, connection);
    return this.docs.get(documentId)?.requests.some((r) => r.key === key) ?? false;
  }

  /** 쥔 사람이 그 쪽의 요청을 거절했는가. 거절 표시는 한 번만 쓰고 지운다. 그 뒤의 시도는 새 요청이 된다. */
  takeDeclined(documentId: string, participant: ParticipantId, connection?: RequestConnection): boolean {
    return this.docs.get(documentId)?.declined.delete(this.keyOf(participant, connection)) ?? false;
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
   * 사람이 쥔 작업마다 기다리는 AI 의 요청 가운데 먼저 온 것 하나를 [Allow] 처럼 수락한다. 사람의 요청은 건너뛴다. 커서를 바로 넘기는 설정을 켤 때
   * 부른다(cursor.md 6절 8번). 요청하고 턴을 끝낸 AI 는 다시 쓰지 않으므로, 그대로 두면 설정을 켜도 깨어나지 않는다.
   */
  allowWaitingAi(): Array<{ documentId: string; from: string; to: string }> {
    const out: Array<{ documentId: string; from: string; to: string }> = [];
    for (const [documentId, e] of this.docs) {
      const from = e.holder;
      const r = from?.kind === 'human' ? e.requests.find((x) => x.kind === 'ai') : undefined;
      if (!from || !r || !this.allow(documentId, from.participant, r.id)) continue;
      out.push({ documentId, from: from.name ?? from.participant, to: r.label ?? r.participant });
    }
    return out;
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
    e.editedAt = Date.now();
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
    const key = this.keyOf(participant, connection);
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
    const key = this.keyOf(participant, connection);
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
   * 연결이 없으므로 넣지 않는다(커서를 쥐었으면 부르는 쪽이 쥔 쪽으로 넣는다). 이 작업에 오래(presenceMs) 요청이 없는 대화는 빼되, 커서를 쥐었거나
   * 요청이 기다리는 대화는 넣는다(rawdev 2026-12-11). 처음 본 차례다.
   */
  conversations(documentId: string): ConversationSeen[] {
    const e = this.docs.get(documentId);
    if (!e) return [];
    const out: ConversationSeen[] = [];
    for (const [key, at] of e.seen) {
      const { participant, session } = splitKey(key);
      if (session === null || !this.connectionOpen(session)) continue;
      if (this.idleSince(at) && !this.keeps(e, key)) continue;
      out.push({ participant, session, label: this.labels.get(session) ?? null, doing: e.doings.get(key) ?? null });
    }
    return out;
  }

  /**
   * 코어를 켠 뒤 이 작업에 요청을 보낸 그 참여자의 MCP 세션(쉬는 대화와 쥔 대화 포함). 원격 참여자를 작업의 목록에서 뺐을 때 서버가 그 세션을
   * 닫는다(cursor.md 13절 10번). 처음 본 차례다.
   */
  sessionsOf(documentId: string, participant: ParticipantId): string[] {
    const e = this.docs.get(documentId);
    if (!e) return [];
    const out = new Set<string>();
    for (const key of e.seen.keys()) {
      const k = splitKey(key);
      if (k.participant === participant && k.session !== null) out.add(k.session);
    }
    if (e.holder?.kind === 'ai' && e.holder.participant === participant && e.holder.session !== null) out.add(e.holder.session);
    return [...out];
  }

  /** MCP 유휴 정리에서 보호할 편집자와 커서 요청자. 마지막으로 연 작업 외에 다른 작업도 본다. */
  busySessions(): Set<string> {
    const busy = new Set<string>();
    for (const e of this.docs.values()) {
      if (e.holder?.session) busy.add(e.holder.session);
      for (const r of e.requests) if (r.holder.session) busy.add(r.holder.session);
    }
    return busy;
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
    // 이 세션으로 이어졌던 옛 세션은 이제 따로인 대화다. 그 세션이 다시 요청하면 새 이름을 받는다(rawdev 2026-12-11)
    this.moved.delete(session);
    for (const [old, now] of this.moved) if (now === session) this.moved.delete(old);
    const tail = `\n${session}`;
    for (const [documentId, e] of this.docs) this.forget(documentId, e, (key) => key.endsWith(tail), (h) => h.kind === 'ai' && h.session === session);
  }

  /**
   * 같은 AI 대화가 새 MCP 세션 to 로 다시 붙었다(rawdev 2026-12-11). 서버가 Codex 대화 번호가 같은 세션을 보고 부른다. 깨운 Codex 는 새 MCP
   * 프로세스로 붙는데, 옛 프로세스는 세션을 닫지(DELETE) 않고 끝날 수 있어 코어가 옛 세션을 다른 대화로 보았다. 그래서 사람이 [Allow] 로 옛 세션에
   * 넘긴 커서를 새 세션이 쓰지 못했고 붙어 있는 표시가 늘었다.
   * 옛 세션 from 의 대화 상태를 모든 작업에서 to 로 옮긴다. 붙어 있는 표시(처음 본 차례와 마지막 요청), 쥔 커서, 쥔 쪽에게 보낸 요청, 사람이 거절한
   * 표시, 다시 읽을 표시, doing 의 한 줄, [Allow] 의 깨우기, 보이는 이름이다. 그 뒤 from 으로 오는 요청도 같은 대화(to)의 것으로 본다. 옛 연결은 닫지
   * 않는다. to 가 이 작업에 먼저 요청을 보낸 적이 있으면 다시 읽을 표시와 doing 은 to 의 것이 새것이라 그대로 둔다. 보이는 이름은 옛 대화의 것을
   * 쓴다. to 가 앞서 다른 세션으로 이어졌던 것이면 그것을 거둔다(to 가 지금 쓰는 세션이다). 옮긴 옛 대화의 보이는 이름을 돌려준다(코어의 기록).
   */
  reconnected(participant: ParticipantId, from: string, to: string): string | null {
    this.moved.delete(to);
    const old = this.sessionNow(from);
    if (old === to) return this.labels.get(to) ?? null;
    for (const [s, now] of this.moved) if (now === old) this.moved.set(s, to);
    this.moved.set(old, to);
    if (from !== old) this.moved.set(from, to);
    const label = this.labels.get(old) ?? null;
    if (label !== null) {
      this.labels.set(to, label);
      this.labels.delete(old);
    }
    const fromKey = conversationKey(participant, old);
    const toKey = conversationKey(participant, to);
    for (const [documentId, e] of this.docs) if (this.carry(e, fromKey, toKey, to)) this.onPresence(documentId);
    return label;
  }

  /** 한 작업의 대화 상태를 fromKey 에서 toKey 로 옮긴다(reconnected). 옮긴 것이 있으면 true 다. */
  private carry(e: Entry, fromKey: string, toKey: string, to: string): boolean {
    const toSeen = e.seen.has(toKey);
    let moved = false;
    const last = e.seen.get(fromKey);
    if (last !== undefined) {
      // 처음 본 차례는 둘 가운데 앞의 것이고, 마지막 요청은 둘 가운데 늦은 것이다
      const at = Math.max(last, e.seen.get(toKey) ?? 0);
      e.seen = new Map([...e.seen].map(([k, v]): [string, number] => (k === fromKey || k === toKey ? [toKey, at] : [k, v])));
      moved = true;
    }
    if (e.mustReread.delete(fromKey)) {
      if (!toSeen) e.mustReread.add(toKey);
      moved = true;
    }
    const doing = e.doings.get(fromKey);
    if (doing) {
      e.doings.delete(fromKey);
      if (!e.doings.has(toKey)) e.doings.set(toKey, doing);
      moved = true;
    }
    if (e.declined.delete(fromKey)) {
      e.declined.add(toKey);
      moved = true;
    }
    // 쥔 쪽과 요청은 세션과 보이는 이름을 to 의 것으로 고친다. to 가 먼저 쥐었거나 요청했어도 이름은 이어받은 것으로 맞춘다. 쥔 쪽 객체는 바꾸지
    // 않고 고친다. 쉬는 시간의 타이머가 같은 쥔 쪽인지 객체로 본다
    const label = this.labels.get(to) ?? null;
    const retag = (h: Holder) => {
      h.session = to;
      if (label !== null) h.label = label;
    };
    if (e.requests.some((r) => r.key === fromKey || r.key === toKey)) {
      // 한 쪽의 요청은 하나다. 둘 다 있으면 먼저 온 것을 남긴다
      let kept = false;
      e.requests = e.requests.filter((r) => {
        if (r.key !== fromKey && r.key !== toKey) return true;
        if (kept) return false;
        kept = true;
        r.key = toKey;
        retag(r.holder);
        if (label !== null) r.label = label;
        return true;
      });
      moved = true;
    }
    if (e.holder && (holderKey(e.holder) === fromKey || holderKey(e.holder) === toKey)) {
      retag(e.holder);
      moved = true;
    }
    if (e.allowed?.key === fromKey) {
      e.allowed.key = toKey;
      e.allowed.session = to;
      moved = true;
    }
    return moved;
  }

  /**
   * 참여자를 뺐다(032 47절 4번, 키를 모두 거둠). 그 참여자의 대화 기록과 요청을 지운다. 다음 요청부터 키가 거절되므로 다시 쓸 일이 없다. 그
   * 참여자가 AI 면 쥔 커서를 곧바로 빈 상태로 돌린다(세션이 닫힌 것과 같다). 사람이면 화면이 모두 닫힌 것과 같이 graceMs 뒤에 빈 상태가 된다
   * (draft_participant_cursor.md 3.5절). 거둔 키로는 화면을 다시 열지 못하므로 그대로 풀린다.
   * only 를 주면 그 작업에서만 한다. 원격 참여자를 작업의 목록에서 뺐을 때다(cursor.md 13절 10번). 목록에 없으면 그 작업의 화면을 다시 열지 못한다.
   */
  dropParticipant(participant: ParticipantId, only?: string): void {
    const head = `${participant}\n`;
    for (const [documentId, e] of this.docs) {
      if (only !== undefined && documentId !== only) continue;
      this.screened.get(documentId)?.delete(participant);
      this.forget(documentId, e, (key) => key.startsWith(head), (h) => h.kind === 'ai' && h.participant === participant);
      if (e.holder?.kind === 'human' && e.holder.participant === participant) this.screensClosed(documentId, participant);
    }
  }

  private forget(documentId: string, e: Entry, match: (key: string) => boolean, holds: (h: Holder) => boolean): void {
    let gone = false;
    for (const key of e.seen.keys()) if (match(key)) gone = e.seen.delete(key) || gone;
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
