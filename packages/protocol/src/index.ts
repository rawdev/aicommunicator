// 코어와 플러그인과 화면이 함께 쓰는 형식(017 3.1절). 동작하는 코드는 canonicalJson, 형식 검사, 결과물의 구간 나누기뿐이다.

export type RecordId = string; // "n1", "s3", "p1", "mp1"
export type TempName = string; // "$사실"
export type RevisionId = string; // "h17"
export type ParticipantId = string;

export interface RecordValue {
  id: RecordId;
  type: string;
  owner: RecordId | null; // 인스턴스 record 는 코어 몫이라 비운다(011 5.1절)
  content: unknown;
}

/** plan 이 내는 변경 하나. after 가 null 이면 지운다. */
export interface Change {
  id: RecordId | TempName;
  type: string;
  after: unknown | null;
  prefix?: string; // 새 record 의 id 앞 글자. 정의한 쪽이 정한다(011 5.1절)
  refs?: Record<string, RecordId | TempName>; // 위치 참조. 내용 참조는 넣지 않는다
  moved?: boolean; // 위치 참조로 삼은 쪽에 "옮겨졌다" 고 알리기 위한 표시
}

export interface ContentRef {
  from: RecordId;
  to: RecordId;
  kind: string;
  /** 무른 참조. 대상이 지워져도 부딪힘이나 거절이 아니라 알림이 된다(029 6절). */
  soft?: boolean;
}

export type NoticeKind = 'position_moved' | 'position_removed' | 'ref_changed' | 'display_text_differs' | 'ref_target_removed';

/** 코어 메모의 글 조각. text 는 표시를 쓸 때의 글자이고, 대상이 지워져도 이 글자로 보인다(029 2.1절). */
export type CoreSegment = string | { ref: RecordId; text: string };

/** 코어가 예약한 조작 이름의 앞 글자와 id 앞 글자(029 2.1절, 3.1절). lnk 는 record 묶음을 가리키는 코어 링크다(rawdev 2026-12-11). ask 와 ans 는
 * 질문과 답이다(questions.md 2절). talk 는 끝난 토론의 기록이다(turn-taking.md).
 * 앞 글자 link 는 예제 플러그인(examples/outside-tool)이 이미 자기 record 에 쓰고 있어 예약하지 않는다. */
export const CORE_OP_PREFIX = 'core.';
export const CORE_ID_PREFIXES: readonly string[] = ['memo', 'intent', 'brief', 'lnk', 'ask', 'ans', 'talk'];
export const INTENT_ID = 'intent1';
/** 작업 개요(draft_work_reading_note.md). AI 가 다음 AI 에게 남기는 작업마다 하나인 평문이다. */
export const BRIEF_ID = 'brief1';

/** 코어 record 의 id 인가. 앞 글자가 예약돼 있어 플러그인 record 와 겹치지 않는다. */
export function isCoreId(id: string): boolean {
  return /^(memo|intent|brief|lnk|ask|ans|talk)\d+$/.test(id);
}

export interface Notice {
  kind: NoticeKind;
  record: RecordId;
  by?: ParticipantId;
  detail?: unknown;
  message?: string; // 사람이 읽는 글. 읽을 때 코어가 단다
}

export type ErrorCode =
  | 'STALE_BASE'
  | 'INVALID_INPUT'
  | 'INVALID_STATE'
  | 'CONFLICT'
  | 'TARGET_NOT_FOUND'
  | 'UNSUPPORTED_CAPABILITY'
  | 'INCOMPATIBLE_VERSION'
  | 'PERMISSION_DENIED'
  | 'RESOURCE_LIMIT'
  | 'PLUGIN_FAILURE'
  | 'REQUEST_ID_REUSED'
  | 'STORE_BUSY';

export const ERROR_CODES: readonly ErrorCode[] = [
  'STALE_BASE',
  'INVALID_INPUT',
  'INVALID_STATE',
  'CONFLICT',
  'TARGET_NOT_FOUND',
  'UNSUPPORTED_CAPABILITY',
  'INCOMPATIBLE_VERSION',
  'PERMISSION_DENIED',
  'RESOURCE_LIMIT',
  'PLUGIN_FAILURE',
  'REQUEST_ID_REUSED',
  // 다른 프로세스가 같은 SQLite 파일에 쓰고 있어 기다리다 넘었다(032 2.2절)
  'STORE_BUSY',
];

/** 옮기기와 편집 인스턴스의 거절 이유(032 3.3절, 3.4절). 오류 코드는 모두 INVALID_STATE 다. */
export type SwitchReason = 'not_editing_instance' | 'switched_since_base' | 'switch_pending' | 'proposal_closed' | 'stale_view';
export const SWITCH_REASONS: readonly SwitchReason[] = ['not_editing_instance', 'switched_since_base', 'switch_pending', 'proposal_closed', 'stale_view'];

/** 인스턴스의 종류(032 3.1절). 외부 연결 인스턴스의 패키지는 aic.link 이고 코어에 들어 있다. */
export type InstanceKind = 'concept' | 'link';

/** 작업의 인스턴스 하나. 인스턴스 record 의 내용에 이름과 종류를 더한 것이다. */
export interface InstanceInfo {
  id: RecordId;
  kind: InstanceKind;
  package: string;
  version: string;
  dataVersion: number;
  title: string;
  active: boolean;
  /** 지운 화면이다(032 41절). active 가 false 인 것과 같고, AI 가 "비활성" 의 뜻을 따로 알지 않아도 되게 함께 싣는다. 지우지 않았으면 없다. */
  removed?: true;
  /**
   * 사람이 목록에서 뺀 지운 화면이다(instances-and-switching.md 9절, rawdev 2026-12-19). removed 와 함께 있다. 화면의 지운 화면 칸과 describe_document 의
   * 목록에 나오지 않고 되살리지 않는다. 이력 읽기와 id 로 찾기는 그대로다. 빼지 않았으면 없다.
   */
  unlisted?: true;
  /** 그 화면이 든 그룹의 id(032 43.2절). 그룹 밖이면 null 이다. */
  group: string | null;
  /**
   * 보관 작업으로 옮긴 화면이다(032 43.4절 2번). 이 작업에는 인스턴스 record 만 표시로 남고 active 는 false 다. document 는 보관 작업의 id,
   * instance 는 그 작업에서 받은 id 다. 옮기지 않았으면 없다. 옮긴 화면에는 removed 가 없다.
   */
  movedTo?: MovedTo;
  connection?: string;
  /**
   * 이 컴퓨터의 플러그인으로 열리지 않거나, 같은 버전인데 코드가 바뀐 것을 알리는 한 줄(036 9절, 14.4절). 문제가 없으면 없다.
   * unopenable 이 참이면 열리지 않는다.
   */
  notice?: string;
  unopenable?: boolean;
}

/** 보관 작업으로 옮긴 화면이 간 곳(032 43.4절 2번). */
export interface MovedTo {
  document: string;
  instance: RecordId;
}

/**
 * 화면 그룹 하나(032 43.2절). 공통 record(type group, owner 없음)의 내용에 id 를 더한 것이다. order 가 작은 것이 같은 부모 안에서 앞이다.
 * suggested 는 AI 가 add_instance 의 group 으로 제안했고 사람이 아직 확정하지 않은 그룹이다. instances 는 그 그룹에 바로 든 화면의 id 이고 옮긴
 * 화면은 들지 않는다. 그룹은 폴더처럼 5단계까지 겹친다(instances-and-switching.md 8절 6번, rawdev 2026-12-17). parent 는 이 그룹이 든 그룹(맨 위면
 * null), path 는 맨 위부터 이름을 / 로 이은 경로다. 목록은 나무 차례(위 그룹 다음에 그 안의 그룹)다.
 */
export interface GroupInfo {
  id: RecordId;
  name: string;
  order: number;
  suggested: boolean;
  instances: RecordId[];
  parent: RecordId | null;
  path: string;
}

/**
 * 화면 그룹 바꾸기(032 43.2절, 폴더 나무는 instances-and-switching.md 8절 6번). 사람만 한다. action 마다 쓰는 칸이 다르다.
 * - add: name(새 그룹의 이름), parent(넣을 그룹, 없거나 null 이면 맨 위), instances(함께 넣을 화면, 없어도 된다)
 * - rename: group, name. 이름은 같은 부모 안에서만 겹치지 않으면 된다
 * - remove: group. 그룹만 지우고 그 화면과 그 안의 그룹은 한 단계 위(지운 그룹의 부모)로 간다
 * - move: 화면을 옮기면 instances, group(넣을 그룹, null 이면 그룹 밖으로). 그룹을 옮기면 instances 없이 group(옮길 그룹), parent(넣을
 *   그룹, null 이면 맨 위), before(새 부모 안에서 이 그룹의 앞에 둔다. 없으면 맨 뒤)
 * - confirm: group. AI 가 제안한 그룹을 확정한다. 그룹마다 따로다
 * - order: groups(그룹 id 전체를 보일 차례로). 같은 부모 안의 차례만 뜻이 있다
 */
export interface GroupsRequest {
  requestId: string;
  base: RevisionId;
  action: 'add' | 'rename' | 'remove' | 'move' | 'confirm' | 'order';
  group?: string | null;
  name?: string;
  instances?: string[];
  groups?: string[];
  parent?: string | null;
  before?: string | null;
}

/** 다른 화면에서 시작해 지우려는 record 를 가리키는 링크 하나(거절 linked_from). screen 은 출발 record 의 화면이다. */
export interface InboundLink {
  link: RecordId;
  label?: string;
  from: RecordId;
  screen: RecordId;
  target: RecordId;
}

/** 여러 화면을 함께 지우거나 옮길 때 화면 하나가 걸린 까닭(032 43.2절 6번). reason 은 41.2절 표의 것과 referenced_by 같은 것이다. */
export interface InstanceRefusal {
  instance: RecordId;
  reason: string;
  /** generation_open 이면 그 화면의 끝나지 않은 생성, referenced_by 면 가리키는 곳이다. */
  openGenerations?: OpenGenerationView[];
  referencedBy?: Array<{ record: RecordId; owner: RecordId | null; target: RecordId }>;
  /** linked_from 이면 다른 화면에서 이 화면의 record 를 가리키는 링크다. */
  links?: InboundLink[];
}

/**
 * 여러 화면 지우기(032 43.2절 6번). revision 하나로 지운다. 하나라도 41.2절의 거절에 걸리면 아무것도 바꾸지 않고 걸린 화면과 까닭을 모두
 * details.refused 로 돌려준다. closeGenerations 는 41.9절과 같다. 사람은 호스트 API 로, AI 는 MCP 의 remove_instance 로 보낸다.
 */
export interface DeactivateInstancesRequest {
  requestId: string;
  base: RevisionId;
  instances: string[];
  closeGenerations?: boolean;
}

/**
 * 보관 작업으로 옮기기(032 43.4절 1번과 2번). 사람만 한다. moveId 는 화면이 옮기기마다 정하는 id 이고, 2번이 실패해 같은 moveId 로 다시
 * 부르면 1번(보관 작업에 넣기)은 이미 넣은 것을 알고 건너뛴다. storage 는 처음 옮길 때 보관 작업을 만들 저장소다. 빼면 원래 작업과 같은
 * 저장소이고(rawdev 2026-11-30), 보관 작업이 이미 있으면 쓰지 않는다.
 */
export interface ArchiveMoveRequest {
  requestId: string;
  base: RevisionId;
  instances: string[];
  moveId: string;
  storage?: string;
}

/** 지금 편집 인스턴스(032 3.5절). 쓰기 응답과 편집 인스턴스에 걸린 거절에 붙는다. */
export interface EditingInfo {
  id: RecordId;
  title: string;
  kind: InstanceKind;
}

/**
 * 커서(999 3.1절, 032 33절). 작업마다 누가 개념을 고치는지다. holder 가 ai 면 participant 가 그 AI 이고 사람은 기다린다.
 * since 는 지금 쥔 쪽이 쥔 때이고, 한 번도 넘어간 적이 없으면 null 이다. 코어의 메모리에만 있다.
 * 커서를 쥐는 것은 AI 대화(MCP 세션)이고(032 33절 12번), 그 대화가 MCP 로 왔으면 app, label, ip 가 붙는다. 옛 코어와 MCP 가 아닌 AI 요청에는
 * 없으므로 화면은 없을 때 "AI" 로 보인다.
 * 사람도 참여자마다 커서를 쥔다(032 47절, rawdev 2026-12-06). 사람이 쥐면 holder 가 human 이고 participant 와 name 이 그 사람이다. 아무도
 * 쥐지 않은 빈 상태는 holder 와 participant 가 null 이고, 처음은 빈 상태다. 커서를 끈 코어(AIC_CURSOR=off)와 옛 코어는 holder 가 human 이고
 * participant 가 null 이다. 화면은 이 모양이면 [Edit] 을 보이지 않는다.
 */
export interface CursorView {
  holder: 'human' | 'ai' | null;
  participant: ParticipantId | null;
  since: string | null;
  /** 쥔 사람의 보이는 이름. 사람이 쥐었을 때만 있다. AI 는 label 이다. */
  name?: string;
  /** 쥔 사람에게 온 요청(032 47절 6번). 온 차례다. 쥔 사람 자신이 읽을 때만 싣는다. */
  requests?: CursorRequestView[];
  /** 읽는 쪽이 쥔 사람에게 보내 놓고 답을 기다리는 요청. 요청한 쪽이 읽을 때만 싣는다. */
  requested?: { id: string; at: string };
  /** 쥔 대화의 앱 이름(MCP initialize 의 clientInfo.name, 없으면 AI). 앱이 스스로 알리는 값이다. */
  app?: string;
  /** 쥔 대화의 보이는 이름 "<앱> (conversation <n>)". n 은 코어를 켠 뒤 그 앱의 연결을 처음 본 차례다. */
  label?: string;
  /** 쥔 대화의 IP. 이 컴퓨터(loopback)가 아닐 때만 있다. */
  ip?: string;
  /** 읽는 사람이 쥐고 있던 커서를 AI 토론이 이어지도록 AIC 가 거둔 때(cursor.md 6절 9번). 그 사람이 다시 쥘 때까지 그 사람에게만 싣는다. */
  returned?: string;
}

/**
 * 사람이 쥔 커서에 온 요청 하나(032 47절 6번). AI 나 다른 사람이 쓰려 하면 거절하면서 접수한다. 한 쪽(사람은 참여자, AI 는 대화)에 하나다.
 * id 로 수락하거나 거절한다. 주소와 키는 싣지 않는다.
 */
export interface CursorRequestView {
  id: string;
  participant: ParticipantId;
  kind: 'human' | 'ai';
  /** 요청한 참여자의 보이는 이름. */
  name: string;
  /** 요청한 AI 대화의 보이는 이름 "<앱> (conversation <n>)". MCP 연결일 때만 있다. */
  label?: string;
  at: string;
}

/**
 * 작업에 붙어 있는 참여자 하나(032 47절). 사람은 그 사람의 키로 작업의 알림(SSE)을 받는 화면이 하나 이상 있으면 붙어 있다. AI 는 코어를 켠 뒤
 * 그 작업에 요청을 보냈고 MCP 연결이 열려 있는 대화 하나가 한 줄이다. 커서를 쥔 쪽은 붙어 있지 않아도 넣는다. 코어의 메모리에만 있다.
 * 주소와 키는 싣지 않는다.
 */
export interface PresenceView {
  participant: ParticipantId;
  kind: 'human' | 'ai';
  /** 참여자의 보이는 이름. */
  name: string;
  /** AI 대화의 보이는 이름 "<앱> (conversation <n>)". MCP 연결일 때만 있다. */
  label?: string;
  /** 지금 커서를 쥐었는가. */
  holding: boolean;
  /** 읽는 쪽 자신인가. 사람은 같은 참여자, AI 는 같은 참여자의 같은 MCP 연결이다. */
  self: boolean;
  /** AI 대화가 doing 칸에 마지막으로 적은 한 줄과 그때. */
  doing?: { text: string; at: string };
}

export type SwitchStatus = 'waiting_human' | 'waiting_ai' | 'needs_resolution' | 'committed' | 'declined' | 'replaced' | 'cancelled';
/** 열린 제안의 상태. 작업마다 열린 제안은 하나다(032 3.4절). */
export const OPEN_SWITCH_STATUSES: readonly SwitchStatus[] = ['waiting_human', 'waiting_ai', 'needs_resolution'];

/**
 * direct 는 사람이 화면에서 고른 목적지로 AI 의 확인 없이 바로 옮긴 것이다(032 3.4절, rawdev 2026-11-22).
 * ai_direct 는 커서를 쥔 AI 가 사람의 동의 없이 바로 옮긴 것이다(032 33절 11번, rawdev 2026-11-25).
 */
export type SwitchMode = 'agreed' | 'without_ai' | 'direct' | 'ai_direct';

/** 옮기기 제안(032 5절 switch_proposals). 화면의 띠와 AI 의 응답이 같은 모양을 읽는다. */
export interface SwitchProposalView {
  id: string;
  from: RecordId;
  to: RecordId;
  toTitle: string;
  proposedBy: ParticipantId;
  proposedByKind: 'human' | 'ai';
  reason: string | null;
  base: RevisionId;
  status: SwitchStatus;
  /** AI 의 마지막 답. 그 기준 revision 까지만 동의가 유효하다. */
  aiAnswer: { accept: boolean; reason: string | null; base: RevisionId } | null;
  /** 사람이 마지막으로 확인한 화면의 기준 revision. */
  humanBase: RevisionId | null;
  commitRevision: RevisionId | null;
  createdAt: string;
  closedAt: string | null;
}

/**
 * aic watch 가 AI 를 깨울 때 싣는 답의 재료(032 22절 1번, GET /api/documents/:id/waiting). latest 는 read_concept 가 주는
 * 기준과 같은 마지막 revision 이다. pending 은 요청한 참여자의 몫이 아닌 아직 공통에 들지 않은 변경을 시간 순으로 열 개까지
 * 싣고, 나머지는 more 에 개수만 적는다.
 */
export interface WaitingRead {
  latest: RevisionId;
  pending: Array<{ revision: RevisionId; participant: ParticipantId; name: string; summary: string }>;
  more: number;
  /**
   * 요청한 참여자가 아직 read_selection 으로 읽지 않은 사람의 지금 선택(rawdev 2026-11-18). 없거나, 이 코어가 켜지기 전에 만든
   * 선택이면 null 이다. 이 칸이 없는 옛 코어는 선택으로 깨우지 않는다.
   */
  selection?: WaitingSelection | null;
  /**
   * 열린 옮기기 제안. /instances 의 proposal 과 같다. aic watch 가 이 읽기 하나로 깨울지 정한다(032 22절 7번). 이 칸이 없는 옛 코어에서는
   * aic watch 가 /instances 를 따로 읽는다.
   */
  proposal?: SwitchProposalView | null;
  /**
   * 쥔 사람이 [Allow] 를 눌러 이 watch 의 AI 대화로 넘어온 커서(rawdev 2026-12-09). 그 대화가 아직 이 작업에 요청을 보내지 않았고 아직 쥐고 있을
   * 때만 있다. 코어가 이 watch 가 그 대화의 것인지 가르지 못하면 싣지 않는다. 이 칸이 없는 옛 코어는 커서로 깨우지 않는다.
   */
  cursor?: WaitingCursor | null;
  /**
   * 이 watch 의 대화가 받은 차례(turn-taking.md 5절). 그 대화가 차례를 받은 뒤 이 작업의 도구를 부르면 없어지고, 다시 깨울 때 wake 가 늘어 다시
   * 온다. 질의 chat 이나 thread 로 어느 대화인지 말한 watch 만 받는다. 이 칸이 있으면 시작의 결과와 커서는 이 읽기에 싣지 않는다.
   */
  turn?: WaitingTurn | null;
  /**
   * 이 watch 의 대화가 받을, 질문함의 답과 사람의 질문(questions.md 4절). turn 처럼 대화를 말한 watch 만 받는다. aic watch(/waiting)는 한 번만
   * 가져가고, Codex 의 watcher(/watch-waiting)는 그 대화가 받을 때까지 본다. 이 칸이 없는 옛 코어는 질문으로 깨우지 않는다.
   */
  questions?: WaitingQuestions | null;
  /** aic bridge 가 이 대화를 스스로 깨우고 있어 aic watch --chat 에 아무것도 주지 않았다. 그 명령은 필요 없으므로 끝난다. */
  inbox?: true;
}

/**
 * GET /api/watch-focus?chat= 의 답에 더하는 칸. aic bridge 가 지켜볼 작업을 정하고, aic watch --chat 이 필요 없는지 본다. 이 칸이 없으면 옛 코어다.
 */
export interface ChatWatchView {
  /** 이 대화가 도구를 부른 작업. 가장 나중 것이 앞이다. */
  works: string[];
  /** 이 대화가 든 토론이 기다리거나 도는 작업과 이 대화가 받을 답이 있는 작업. works 와 상관없이 늘 지켜본다. */
  due: string[];
  /** aic bridge 가 지금 이 대화를 스스로 깨우고 있는가. */
  inbox: boolean;
  /** 이 대화가 연 시작의 결과나, 이 대화가 물은 것의 답을 아직 받지 못했다. 다시 연 대화의 bridge 가 도구 호출을 기다리지 않고 지켜본다. */
  open?: true;
}

/** GET /api/watch-waiting 이 휴대폰의 요청을 받는 대화의 aic bridge 나 Codex watcher 에게 주는 것(phone-link.md). words 는 사람이 앱에 쓴 말이고, wake 는 같은 요청을 다시 알릴 때마다 커진다. */
export interface WaitingPhone {
  id: string;
  wake: number;
  words: string;
}

/** 휴대폰의 요청을 받는 대화: 지금 깨울 수 있음, 등록했지만 닿지 않음, 없음. */
export type PhoneChat = 'ready' | 'away' | 'none';

/** GET /api/phone 의 답(휴대폰 창의 앱 칸). code 는 QR 코드의 글이고 비밀 값이 들어 있다. 받는 주소가 없으면 null 이다. used 는 지금 QR 코드로 휴대폰이 마지막으로 쓴 때(ms)다. */
export interface PhoneView {
  on: boolean;
  port: number | null;
  addresses: string[];
  problems: { address: string; code: string }[];
  code: string | null;
  used: number | null;
  chat: PhoneChat;
}

/** ids 는 질문의 id 를 열 개까지, count 는 모두의 수다. at 은 깨울 때이고 같은 묶음을 알아보는 데 쓴다. */
export interface WaitingQuestions {
  ids: RecordId[];
  count: number;
  at: string;
  /** 깨우는 글에 싣는 사람의 말(questions.md 4절, rawdev 2026-12-23). words=1 을 붙인 읽기에만 있다. 이 칸이 없는 옛 코어이거나 읽지 못했으면 id 만으로 깨운다. */
  words?: WaitingWords[];
}

/** 이 컴퓨터의 사람이 화면에 쓴 답(answer)이나 AI 에게 한 질문(question)의 글. id 는 질문의 id 다. */
export interface WaitingWords {
  id: RecordId;
  kind: 'answer' | 'question';
  text: string;
}

/** 질문이나 답을 쓴 이(questions.md 2절). 코어가 정한다. 토론에 든 대화면 name 이 참가자 이름이다. */
export interface QuestionWriter {
  kind: 'human' | 'ai';
  name: string;
  app?: string;
}

/** 코어 record question 의 내용(questions.md 2절). 더하기만 하고 고치지 않는다. */
export interface QuestionContent {
  text: string;
  to: 'person' | 'ai';
  from: QuestionWriter;
  /** 답이 올 때까지 무엇을 하는지. 쓰는 가정이나 남겨 두는 것이다. */
  assumed?: string;
  options?: string[];
  /** 물은 화면(인스턴스)의 id 다(questions.md 2절 8번). 코어가 정한다. 칸이 생기기 전의 질문에는 없다. */
  screen?: RecordId;
  at: string;
}

/** screen 은 사람이 화면에 쓴 답, assumed 는 [가정대로], chat 은 대화창의 답을 AI 가 적은 것, ai 는 AI 의 답이다. */
export type AnswerHow = 'screen' | 'assumed' | 'chat' | 'ai';

/** 코어 record answer 의 내용. assumed 인 답에는 글이 없다. */
export interface AnswerContent {
  question: RecordId;
  text?: string;
  from: QuestionWriter;
  how: AnswerHow;
  at: string;
}

/** 누가 썼는가. revision 의 참여자로 정한다. person 은 이 컴퓨터의 사람, remote 는 다른 사람(가져온 작업의 사람도), ai 는 AI 다. */
export type QuestionBy = 'person' | 'remote' | 'ai';

export interface AnswerView extends AnswerContent {
  id: RecordId;
  by: QuestionBy;
  revision: RevisionId;
  /** 이 작업을 파일에서 가져오기 전에 쓴 것이다. */
  imported?: true;
}

/** 질문 하나와 그 답(questions.md 2절). answers 는 쓴 차례이고 answer 는 쓰는 답의 id 다. 답이 없으면 null 이다. */
export interface QuestionView extends QuestionContent {
  id: RecordId;
  by: QuestionBy;
  revision: RevisionId;
  imported?: true;
  answers: AnswerView[];
  answer: RecordId | null;
}

// ---- 토론의 맥락(turn-taking.md). AI 가 아니라 AIC 가 사람의 말과 앞 토론의 결론을 다음 토론에 전한다 ----

/** 사람의 말 하나. person 은 이 컴퓨터의 AIC 창에 사람이 쓴 것, ai 는 진행 대화가 자기 대화창에서 옮겨 적은 것, import 는 가져온 작업의 기록에 있던 것이다. text 는 2000자까지고 여러 줄일 수 있다. */
export interface TalkWord {
  text: string;
  by: 'person' | 'ai' | 'import';
}

/** 빼자고 하거나 미뤄 둔 것 하나와 까닭. 하나에 300자다. cover 는 사람이 [빼지 않기] 를 누른 것이다. */
export interface TalkAside {
  what: string;
  why: string;
  cover?: true;
}

/** 진행 대화가 끝내며 쓴 답. answer(3000자)는 처음 물은 것에 대한 답이고 aside 는 미뤄 둔 것이다. */
export interface TalkResult {
  answer: string;
  aside?: TalkAside[];
  /** 함께 작업에서 확인하지 못한 채 끝낸 것. 진행 대화의 말이다(joint-work.md). 1000자. */
  unchecked?: string;
}

/** 토론 하나에 전하는 것. after 는 이어 가는 앞 토론의 기록이고, 새로 시작하면 null 이다. first 는 처음 말씀, words 는 이번 토론에서 하신 말씀이다(first 는 들지 않는다). */
export interface TurnTalkView {
  after: RecordId | null;
  first: TalkWord;
  words: TalkWord[];
  leavesOut: TalkAside[];
  /** finish 로 끝난 뒤에만 있다. */
  result?: TalkResult;
  /** 요청할 때 이 작업에 앞 토론이 있었는데 기록이 없었다. 처음 말씀이 맨 처음 말이 아닐 수 있다. */
  unrecorded?: true;
}

/** 코어 record talk 의 내용. 시작한 토론이 끝날 때 코어가 한 번 쓴다. 조작으로는 쓰지 못한다. */
export interface TalkContent {
  /** 토론의 id(TurnsView 의 id). */
  exchange: string;
  topic: string;
  screen: RecordId | null;
  after?: RecordId;
  first: TalkWord;
  words: TalkWord[];
  leavesOut: TalkAside[];
  ended: TurnEndReason;
  result?: TalkResult;
  /** 함께 작업이었으면 바뀐 횟수와 끝난 상태. 토론이면 이 칸이 없다. */
  made?: { changes: number; outcome: TurnOutcome };
  unrecorded?: true;
  startedAt: string;
  endedAt: string;
}

/** 끝난 토론 하나를 읽는 모양. imported 는 작업을 가져오기 전의 것이고, 그 말은 모두 이 컴퓨터의 사람의 말이 아니다(by 는 import 다). ended 는 모르는 까닭이면 null 이다. */
export interface TalkView extends Omit<TalkContent, 'ended'> {
  id: RecordId;
  revision: RevisionId;
  imported?: true;
  ended: TurnEndReason | null;
}

/**
 * GET /api/documents/:id/turns?talks=1 의 talks 한 줄. chain 은 이 기록부터 거슬러 이어진 기록들의 id 이고(자기가 처음), resultOf 는 그 가운데 결론이 있는
 * 가장 새 기록이다. 결론이 하나도 없으면 null 이다. 이 기록에 이어 시작하면 AI 들은 resultOf 의 결론을 받는다.
 */
export interface TalkRow extends TalkView {
  chain: RecordId[];
  resultOf: RecordId | null;
}

/**
 * GET /api/documents/:id/turns?talks=1 의 답. 이 컴퓨터의 사람만 읽는다(원격 사람과 AI 는 403). 창을 열 때 한 번 읽는다. talks 는 새것이 앞이고 모두 준다.
 * 가져오기 전의 것(imported)도 들며 화면은 그것을 미리 고르지 않는다. unrecorded 는 앞서 토론을 한 적이 있는데 가져오지 않은 기록이 하나도 없는 작업이다.
 */
export interface TalksRead {
  turns: TurnsView | null;
  talks: TalkRow[];
  unrecorded: boolean;
}

/**
 * 토론을 시작하며 창에서 정한 것. POST turns 의 talk 칸이다. 번호는 모두 0 부터다.
 *
 * { action: 'start', id, seen, rounds?, talk?, setup? }: talk 를 빼면 AI 가 요청한 그대로 시작한다. setup 은 TurnSetup 이다.
 * { action: 'assign', id, member, seen, background: 'claude' | 'codex', model?, effort? }: chat 대신 적으면 백그라운드 AI 가 그 역할을 맡는다. model 과 effort 는 BackgroundChoice 의 것이고, 빼면
 *   프로그램의 기본값이다. 이미 백그라운드인 역할에 다시 보내면 통째로 바꾼다. 쓸 수 없는 것이면 turn_background_model 로 거절한다. start 도 그때의 목록으로 다시 본다.
 * { action: 'back', id, member }: 도는 토론에서 빠진(dropped 가 quiet) 참가자를 다시 넣는다. 차례는 진행 대화의 다음 give 부터 받는다. 거절의 까닭은 turn_not_started, turn_only_discussion(함께 작업),
 *   turn_not_out(빠지지 않았다), turn_no_rounds(남은 횟수가 없다), turn_chat_busy(다른 작업의 토론에 들었다)와, skip 과 drop 에도 있는 것이다.
 * { action: 'more', id, rounds, from }: 도는 토론이나 함께 작업에서 AI 마다 답하는 횟수를 rounds(1부터 10)만큼 늘린다. from 은 화면이 보인 지금의 횟수(turns.rounds)다. 지금과 다르면 turn_rounds_changed 로,
 *   모두 합해 100 을 넘으면 turn_rounds_full 로 거절한다. 시작 전이면 turn_not_started 다.
 * { action: 'retry', id, member, pays }: 실행이 실패해 멈춘 백그라운드 참가자를 다시 켠다. 이 컴퓨터의 사람만 한다.
 * - pays: 화면이 보인 값을 내는 방법({ ...turns.background.pays, ...turns.background.now }). 백그라운드 참가자가 있는 start 와 retry 에 꼭 있어야 한다. 토론에 든 engine 이 하나라도 빠졌으면
 *   turn_make_unseen 으로, 지금의 로그인과 다르면 turn_changed 로 거절한다. start 는 토론에 든 engine 모두를, retry 는 그 참가자의 engine 만 견준다.
 * - after: 'new' 이거나 GET turns?talks=1 의 id 다. AI 가 요청한 것과 달라도 된다.
 * - removed: [지우기] 한 말의 번호. AI 가 요청한 말의 차례로, turns.talk.after 가 null 이면 [first, ...words] 의 번호이고 아니면 words 의 번호다. 고른 after 와는
 *   상관없다. 'new' 면 남은 첫 말이 처음 말씀이 되므로 하나는 있어야 한다(more 도 된다).
 * - more: [더 전할 말]. 2000자까지. 사람이 쓴 말로 맨 끝에 붙는다.
 * - cover: turns.talk.leavesOut 에서 [빼지 않기] 한 것의 번호.
 * - coverAside: 고른 기록의 resultOf 가 가리키는 기록의 result.aside 에서 [빼지 않기] 한 것의 번호.
 *
 * { action: 'open', instance, topic, lead, members, rounds?, talk?, setup? }: talk 는 after, more, coverAside 만 쓴다. more 가 창의 [처음 말씀] 이나 [이번에 하실 말씀] 이다.
 * talk 를 빼면 topic 이 처음 말씀인 새 토론이다.
 */
export interface TalkChoice {
  after: RecordId | 'new';
  removed?: number[];
  more?: string;
  cover?: number[];
  coverAside?: number[];
}

/**
 * 토론에서 역할이 맡은 일이나 모두가 지킬 규칙. by 가 person 이면 이 컴퓨터의 사람이 AIC 의 창에 쓰거나 고치거나 저장한 글이고, ai 면 진행 대화가 요청하며 쓴 것을
 * 사람이 시작 전에 고치지 않은 것이다. 줄바꿈이 있을 수 있다.
 */
export interface RoleText {
  text: string;
  by: 'person' | 'ai';
}

/** 저장한 팀의 역할 하나. name 은 20자(따옴표 없이 한 줄), job 은 400자, note 는 사람만 보는 한 줄로 60자다. job 은 비울 수 없다. */
export interface TeamRole {
  name: string;
  job: string;
  note?: string;
}

/** 저장한 토론 팀. name(40자, 한 줄)이 열쇠이고 대소문자와 빈칸의 수가 다른 것은 같은 이름이다. rounds 는 1부터 10까지나 100, rules 는 600자, roles 는 1~4 다. */
export interface TalkTeam {
  name: string;
  rounds: number;
  rules?: string;
  roles: TeamRole[];
}

/**
 * GET /api/talk-teams 의 답은 { ok: true, ...TalkTeamsRead } 다. 이 컴퓨터의 사람만 읽고 바꾼다(AI 는 person_only, 원격은 local_only 로 거절한다).
 * - teams: 마지막에 쓰거나 저장한 것이 앞이다. 30개까지다.
 * - readable: 파일이 있는데 읽지 못하면 false 다. 그때 teams 는 비어 있고 저장과 지우기는 거절된다. 화면은 그렇다고 말한다.
 * - damaged: 읽지 못해 보이지 않는 팀의 수. 파일에는 그대로 남아 있다.
 *
 * POST /api/talk-teams 는 바뀐 뒤의 같은 모양을 답한다.
 * - { action: 'save', team: TalkTeam }: 같은 이름의 팀이 있으면 바꾸고 없으면 더한다.
 * - { action: 'remove', name }: 지운다. 없으면 team_gone 이다.
 *
 * 거절은 { ok: false, error, reason, summary } 다. reason: team_unreadable, team_not_saved(파일에 쓰지 못함), team_full(31번째), team_gone, team_job_empty, team_role_app(역할 이름이 앱 이름뿐),
 * team_role_same(역할 이름이 겹침), team_invalid(길이, 보이지 않는 글자, 그 밖의 모양). 모두 아무것도 바꾸지 않았다.
 */
export interface TalkTeamsRead {
  teams: TalkTeam[];
  readable: boolean;
  damaged: number;
}

/**
 * POST turns 의 start 와 open 의 setup 칸. 창에 보인 맡은 일과 규칙 모두다. 코어는 이것을 그대로 적고 팀을 다시 읽지 않는다. 누가 썼는지(by)는 코어가
 * 적어 둔 것(TurnMemberView.job, 앞 토론의 TurnPart.job)과 글이 같으면 그 by 를 지키고, 아니면 person 이다. 사람이 고치지 않은 AI 의 글이면 창이 by: 'ai' 를 함께 보내고, 그러면
 * 늘 AI 의 것이다.
 * - jobs: 역할마다 맡은 일. name 은 역할 이름이고 job 은 400자까지다. 들지 않았거나 빈 글인 역할은 맡은 일이 없다. 없거나 뺀 역할이 있으면 turn_job_role 로 거절한다.
 * - rules: 공통 규칙. 600자까지다. 빼거나 비우면 없다. 고치지 않은 AI 의 글이면 창이 rulesBy: 'ai' 를 함께 보낸다.
 * - team: 불러온 저장한 팀의 이름. 이름표일 뿐이다. open 에서 이것이 있으면 일과 규칙은 모두 person 이다. 앞 토론의 것을 불러왔으면 넣지 않는다.
 * setup 을 빼면 start 는 AI 가 요청한 그대로이고 open 은 맡은 일이 없는 토론이다.
 */
export interface TurnSetup {
  jobs: Array<{ name: string; job: string; by?: 'ai' }>;
  rules?: string;
  rulesBy?: 'ai';
  team?: string;
  /** 백그라운드 Claude Code 가 읽을 폴더의 전체 경로. 빈 글이면 폴더가 없고, 빼면 요청한 그대로다. 그런 참가자가 있는 토론의 start 에만 쓴다. */
  folder?: string;
}

// ---- 백그라운드 참가자 ----

/** 백그라운드 참가자의 차례에 AIC 가 창 없이 실행하는 AI 프로그램. */
export type BackgroundEngine = 'claude' | 'codex';
/** 그 프로그램의 이름. */
export type BackgroundApp = 'Claude Code' | 'Codex';
/** 실행이 차례를 마치지 못한 까닭. limit 은 사용 한도, login 은 로그인이 없음, account 는 시작한 뒤 계정이 바뀜, missing 은 프로그램이 없음, other 는 그 밖이다. */
export type BackgroundCause = 'limit' | 'login' | 'account' | 'missing' | 'other';
/** 무엇으로 값을 내는가. plan 은 구독의 사용량, key 는 API 요금이다. */
export type BackgroundPays = 'plan' | 'key' | 'unknown';
/** 백그라운드 참가자가 쓸 수 있는 모델 하나. efforts 는 고를 수 있는 강도이고 낮은 것부터다. isDefault 는 고르지 않으면 쓰는 모델이다. 프로그램이 알려 주지 않으면 없다. */
export interface BackgroundModel {
  id: string;
  name: string;
  efforts: string[];
  isDefault?: boolean;
}

/** 역할에 넣을 수 있는 백그라운드 AI 하나. GET /api/documents/:id/turn-chats 의 background 에 있고, 이 컴퓨터의 사람에게만 준다. 기능이 없는 코어면 빈 목록이다. */
export interface BackgroundChoice {
  engine: BackgroundEngine;
  app: BackgroundApp;
  /** 지금 고를 수 있는가. 아니면 why 가 까닭이다. */
  ready: boolean;
  /** checking 은 아직 보는 중이다. 잠시 뒤 다시 읽으면 바뀐다. */
  why: 'missing' | 'signed_out' | 'unchecked' | 'checking' | null;
  pays: BackgroundPays;
  /** 고를 수 있는 모델. ready 면 하나는 있다. */
  models: BackgroundModel[];
  /** 이 컴퓨터의 파일을 읽는가. 아니면 토론의 폴더와 상관없다. */
  readsFiles: boolean;
}

/**
 * 백그라운드 참가자 하나의 지금. running 은 답하는 중, waiting 은 커서를 기다리는 중, failed 는 실행이 실패해 멈춘 것([다시 하기]), idle 은 차례가 아닌 것이다. since 는 지금의 실행을 켠
 * 때(ms)이고 도는 실행이 없으면 null 이다. runs 는 지금까지 실행한 횟수다. model(BackgroundModel 의 id)과 effort 는 고른 것만 있고, 없으면 프로그램의 기본값이다.
 */
export interface BackgroundView {
  app: BackgroundApp;
  model?: string;
  /** 그 모델의 이름. 코어가 아직 목록을 읽지 못했으면 없다. */
  modelName?: string;
  effort?: string;
  state: 'idle' | 'running' | 'waiting' | 'failed';
  since: number | null;
  runs: number;
  cause?: BackgroundCause;
  /** 프로그램의 마지막 오류 한 줄. 이 컴퓨터의 사람에게만 준다. */
  note?: string;
}

/** GET /api/documents/:id/questions 의 답. questions 는 물은 차례다. */
export interface QuestionsRead {
  base: RevisionId;
  questions: QuestionView[];
}

/**
 * 사람이 화면에서 답하거나 물은 것이 언제 AI 에게 닿는가(questions.md 7절). will_wake 는 곧 깨운다, next_turn 은 토론이 돌아 다음 도구 답에 싣는다,
 * saved 는 저장만 했다(닿는 대화가 없거나 깨우지 않는 답이다).
 */
export type QuestionDelivery = 'will_wake' | 'next_turn' | 'saved';

/** [Allow] 로 AI 대화에 넘어온 커서(rawdev 2026-12-09). request 는 허락한 요청의 id, name 은 허락한 사람의 이름, at 은 허락한 때다. */
export interface WaitingCursor {
  request: string;
  name: string;
  at: string;
}

/**
 * 대화 하나가 받은 차례(turn-taking.md 5절 6번). 깨우는 글의 재료라서 AI 가 적은 주제와 다른 AI 의 글은 없다. exchange 는 토론의 id, give 는 맡기기 번호,
 * wake 는 이 차례에서 몇 번째로 깨우는가(1부터)다. 셋을 이으면 알림의 열쇠다. name 은 받은 쪽의 이름이고 진행 대화는 앱 이름이다. posts 는 읽을 글의
 * 화면과 record 다. dropped 는 이번 맡기기에서 조용해서 빠진 참가자다.
 */
export interface WaitingTurn {
  exchange: string;
  give: number;
  wake: number;
  round: number;
  rounds: number;
  role: 'control' | 'member';
  name: string;
  posts: TurnPost[];
  dropped?: string[];
  /** 이 차례가 시작된 깨우기 번호. 없으면 1 이다. wake 가 이보다 크면 다시 깨우는 것이다. 한 맡기기에서 진행 대화가 차례를 여러 번 받으면(quiet) 번호가 이어진다. */
  first?: number;
  /**
   * 진행 대화에게 조용한 참가자를 어떻게 할지 묻는 차례에만 있다. 이 차례에는 글을 쓰지 않는다. closed 는 창이 닫힌 것이 확실하다는 표시다. 그 AI 가 하고 있다고 적은 말(doing)은 다른 AI 의
   * 글이라 여기에 없고 read_changes 의 답에 있다.
   */
  quiet?: Array<{ name: string; minutes: number; closed?: true }>;
  /** 이번 차례를 건너뛴 참가자. 진행 대화의 차례에는 그 이름들이고, 건너뛴 차례를 쥔 참가자에게는 자기 이름이다. 늦은 답도 받는다. */
  skipped?: string[];
  /** 토론에서 진행 대화의 차례에만 있다. 지난 맡기기 뒤에 사람이 다시 넣은 참가자다. 하나도 없으면 이 칸이 없다. */
  back?: string[];
  /** 진행 대화의 차례에만 있다. 지난 맡기기 뒤에 사람이 화면에서 늘린 횟수다. 늘린 뒤의 모두는 rounds 다. 늘리지 않았으면 이 칸이 없다. */
  more?: number;
  /** 진행 대화의 차례에만 있다. 이번 차례를 건너뛰었고 실행도 멈춘 백그라운드 참가자다. 사람이 다시 켜야만 답이 오므로 skipped 에는 넣지 않는다. */
  stopped?: string[];
  /** 토론에서 진행 대화의 차례에만 있다. 마지막 답에 합의하지 않았고 답할 횟수가 남은 참가자다. 하나도 없으면 이 칸이 없다. */
  notAgreed?: string[];
  /**
   * 사람이 AIC 의 화면에서 시작한 토론에서 진행 대화가 여는 글을 쓸 차례에만 있다(turn-taking.md 6절). topic 은 이 컴퓨터의 사람이 AIC 의 창에 적은 글이라
   * 깨우는 글에 싣는다. AI 가 적은 주제는 싣지 않는다.
   */
  opening?: { topic: string; members: string[] };
  /** 함께 작업에만 있다. 사람이 시작하며 허락한 폴더와 명령, 이 차례의 일(진행 대화면 없다), 마지막 변경의 번호와 그것을 만든 쪽의 이름이다. AI 의 글은 없다. */
  make?: { folder?: string; commands?: string[]; task?: TurnTask; change: number; by?: string };
  /** 진행 대화의 차례에, 백그라운드 참가자가 있을 때만 있다. 그 이름과, 그들이 읽을 수 있는 폴더다. 폴더가 없으면 파일을 읽지 못한다. noFiles 는 폴더가 있어도 파일을 읽지 못하는 참가자이고, 없으면 이 칸이 없다. */
  background?: { members: string[]; folder?: string; noFiles?: string[] };
}

/**
 * 함께 작업의 설정(joint-work.md). 토론에 이것이 있으면 AI 들이 글만 쓰지 않고 번갈아 만들고 확인한다. 빈 값이면 이 작업의 화면만 고친다. folder 는 고칠 수 있는 폴더 하나이고,
 * commands 는 그 폴더에서 실행할 수 있는 명령이다. AIC 는 명령을 실행하지 않는다.
 */
export interface TurnMake {
  folder?: string;
  commands?: string[];
}
/** 함께 작업에서 받은 차례의 일. make 는 한 대화에만 준다. */
export type TurnTask = 'make' | 'check';
export type TurnCheck = 'ok' | 'problems' | 'not_checked';
/** 끝난 상태. checked: 마지막 변경까지 다른 AI 가 확인했다. open: 확인하지 못한 것이 있다. unchanged: 바뀐 것이 없다. */
export type TurnOutcome = 'checked' | 'open' | 'unchanged';
/** 함께 작업의 글에 함께 적는 것. 파일과 화면이 바뀌었는지는 AIC 가 직접 견주고, 종료 코드는 AI 의 말이다. */
export interface TurnReport {
  changed?: string[];
  ran?: Array<{ command: string; exit: number }>;
  check?: TurnCheck;
}

/** 토론의 글 하나가 있는 곳. instance 는 화면이고 records 는 그 요청이 만든 record 다. */
export interface TurnPost {
  instance: RecordId;
  records: RecordId[];
}

/**
 * 토론을 요청(ask)하거나 시작을 기다리는 요청을 고칠(change) 때 AI 가 넣는 설정. ask 에서 빠진 칸은 기본값이고, change 에서 빠진 칸은 그대로 둔다. 칸 하나라도 있어야 change 다.
 * 요청한 대화만 고칠 수 있고, 시작은 사람만 누른다.
 */
export interface TurnSettings {
  /** 역할 이름 모두. ask 에서는 team 을 준 첫 요청에만 없을 수 있다. change 에서는 새 목록 전체다. 남은 이름의 대화, 줄의 코드, 맡은 일은 그대로이고, 사람이 뺀 역할은 여기에 이름이 있을 때만 돌아온다. */
  members?: string[];
  /** 첫 차례를 받을 역할. 없으면 모두다. */
  to?: string[];
  /** 1부터 10까지나 100. 100은 사용자가 그렇게 말했을 때만이다. 없으면 저장한 팀의 횟수이고, 팀도 없으면 5다. */
  rounds?: number;
  after?: string;
  /** 사용자의 말. change 에서는 앞의 말 뒤에 더한다. after 를 바꾸지 않으면 있던 말의 번호(TalkChoice 의 removed)는 그대로다. */
  words?: string[];
  /** change 에서는 새 목록 전체다. */
  leavesOut?: Array<{ what: string; why: string }>;
  /** 저장한 팀. members 는 그 팀의 역할 가운데 일부여도 된다. 팀에 없는 이름은 jobs 에 맡은 일이 있을 때만 받는다. */
  team?: string;
  /** 맡은 일. 이름을 적은 역할의 것만 바꾼다. 빈 글이면 맡은 일이 없다. 팀과 함께 주면 이번 토론에서만 팀의 것을 대신하고 AI 의 것(by: ai)이 된다. */
  jobs?: Array<{ name: string; job: string }>;
  /** 공통 규칙. 300자까지. 빈 글이면 규칙이 없다. 팀과 함께 줄 때는 jobs 와 같다. */
  rules?: string;
  /**
   * 사용자가 역할에 맡기라고 말한 대화. name 은 역할이고 chat 은 사용자가 부른 말 그대로다(앱의 이름, 화면의 이름과 번호, 대화창의 제목이나 작업의 이름. 한 줄, 60자까지). 코어가 열린
   * 대화에서 찾아 넣는다. 찾았는지는 AI 에게 알리지 않는다. 알리면 제목을 짐작해 맞혀 볼 수 있다. 사람의 화면만 결과를 본다(TurnMemberView 의 asked).
   * chat 대신 background 를 주면 그 역할을 백그라운드 AI 가 맡는다. 둘 가운데 하나만 준다. model 과 effort 는 background 와만 주고, 사용자가 말한 그대로 적는다. 코어가 쓸 수 있는 것에서
   * 찾고, 없으면 turn_background_model 로 거절하며 모두 알려 준다. 빈 글은 기본값이다. change 에서 같은 프로그램인 역할에 하나만 적으면 다른 것은 그대로 두고, 바꾼 모델에 없는 강도만 기본값이 된다.
   * open 은 요청한 AI 가 자기 앱의 도구로 새 대화창을 열어 그 역할을 맡긴다는 말이다. 사용자가 새 대화창을 말했을 때만 쓰고, 다른 칸과 함께 주지 않는다. AIC 는 창을 열지 않고 역할을 비워 둔다.
   */
  chats?: Array<{ name: string; chat?: string; background?: BackgroundApp; model?: string; effort?: string; open?: true }>;
  /** 백그라운드 Claude Code 가 읽을 폴더의 전체 경로. 진행하는 AI 가 일하는 폴더다. 그런 참가자가 있을 때만 받는다. change 에서 빈 글이면 폴더를 없앤다. */
  folder?: string;
  /** 함께 작업으로 요청한다. change 에서는 통째로 바꾸고, null 이면 다시 토론이 된다. 저장한 팀에는 들지 않는다. */
  make?: TurnMake | null;
}

/**
 * apply_operation 의 turn 칸(turn-taking.md 3절). 번갈아 쓰기의 신호이고 OperationRequest 에는 넣지 않는다. 요청의 같음 검사와 저장에 들지
 * 않게 하려는 것이다.
 */
export type TurnRequest =
  /** hold 는 시간이 지났다고 조용한 참가자를 빼거나 토론을 끝내지 않는 요청이다(TurnsView 의 hold). ask 에만 있고 change 로는 바꾸지 못한다. */
  | ({ do: 'ask'; topic: string; hold?: true } & TurnSettings)
  | ({ do: 'change'; topic?: string } & TurnSettings)
  | { do: 'join'; as: string }
  | ({ do: 'give'; to: string[]; task?: TurnTask } & TurnReport)
  | ({ do: 'answer'; agree?: boolean } & TurnReport)
  | TurnQuiet
  /** 진행 대화가 사용자의 말을 듣고 도는 토론이나 함께 작업의 횟수를 늘린다. rounds 는 더할 횟수(1부터 10)다. 글은 쓰지 않는다. */
  | { do: 'more'; rounds: number }
  | ({ do: 'finish'; result?: { answer: string; aside?: Array<{ what: string; why: string }>; unchecked?: string } } & TurnReport);

/** 토론에서 진행 대화가 조용한 참가자를 어떻게 할지 정한다. 글은 쓰지 않는다. wait 는 더 기다리기, skip 은 이번 차례만 건너뛰기, drop 은 토론에서 빼기, back 은 빠진 참가자를 다시 넣기다. */
export interface TurnQuiet {
  do: 'wait' | 'skip' | 'drop' | 'back';
  to: string[];
}

/** 토론이 끝난 까닭(turn-taking.md 7절). */
export type TurnEndReason = 'agreed' | 'finished' | 'stopped' | 'no_answer' | 'declined' | 'work_gone';

/** turn 요청의 답과 read_changes 의 turn 줄. left 는 참가자마다 남은 횟수, waiting 은 답을 기다리는 참가자다. note 는 AI 가 다음에 할 일이다. */
export interface TurnAnswer {
  state: 'waiting' | 'running' | 'ended';
  rounds: number;
  left?: Record<string, number>;
  waiting?: string[];
  reason?: TurnEndReason;
  /** join 의 답에만 있다. 참가한 AI 가 어느 언어로 말할지 안다. */
  topic?: string;
  note: string;
}

/** 토론 하나를 사람의 화면이 보는 모양(GET /api/documents/:id/turns). 대화 번호는 싣지 않는다. */
export interface TurnsView {
  id: string;
  state: 'waiting' | 'running' | 'ended';
  /** AI 가 요청한 토론이면 AI 가 쓴 글이고, 화면이 그렇게 밝힌다. */
  topic: string;
  /** 토론의 화면(인스턴스)의 id. 모르면 null 이다. */
  screen: RecordId | null;
  /** 누가 시작했는가. person 은 사람이 화면에서 대화를 골라 바로 시작한 것, ai 는 진행 대화가 요청한 것이다. */
  openedBy: 'person' | 'ai';
  /** AI 마다 답하는 횟수. 도는 동안 늘렸으면 늘린 뒤의 모두다. */
  rounds: number;
  /** 도는 동안 횟수를 늘렸을 때만 있다. 시작할 때의 횟수이고, 새 토론이나 팀의 설정으로 다시 쓸 때는 이것을 쓴다. 늘린 뒤의 것은 고를 수 있는 값이 아닐 수 있다. */
  startRounds?: number;
  /** 도는 동안 마지막으로 횟수를 늘린 쪽과, 그쪽이 잇달아 늘린 횟수. 늘리지 않았으면 이 칸이 없다. */
  added?: { by: 'person' | 'ai'; rounds: number };
  /** 지금 몇 회째인가. 시작 전에는 0 이다. */
  round: number;
  reason: TurnEndReason | null;
  at: { asked: string; started: string | null; ended: string | null };
  control: TurnPartyView;
  members: TurnMemberView[];
  /** 지금 답을 기다리는 참가자의 이름. 진행 대화의 차례면 비어 있다. 건너뛴 참가자는 들지 않는다. */
  waiting: string[];
  /** 토론에서 30분 넘게 조용해, 어떻게 할지 진행 대화에게 묻고 있는 참가자의 이름. 묻고 있지 않으면 이 칸이 없다. 그동안에도 답이 오면 받는다. */
  asking?: string[];
  /** 남은 참가자가 모두 들어왔고 진행 대화까지 모두 깨울 수 있어 [시작] 을 누를 수 있는가. */
  startable: boolean;
  /** 첫 차례를 일부만 받는 토론이면 그 참가자의 이름. 모두 함께 받으면 이 칸이 없다. */
  first?: string[];
  /** 요청한 AI 가 시작 전에 요청을 고친 횟수. 0 부터다. 값이 그대로인 요청도 넣는다. 늘었으면 화면은 닫힌 창을 다시 열고, 무엇이 바뀌었는지는 앞서 그린 것과 견주어 적는다. */
  changes: number;
  /**
   * 고친 칸마다 마지막으로 고친 때의 changes. 값이 그대로여도 요청에 적힌 칸은 든다. 사람이 창에서 고른 것은 코어가 모르므로, 화면이 이것으로 그 칸에 고른 것을 버린다. 열쇠는 도구의
   * 칸 이름(rounds, rules, after, words, leaves_out 등)과 job:<역할>, chat:<역할>, 새 여는 글의 text 다. 한 번도 고치지 않았으면 이 칸이 없다.
   */
  touched?: Record<string, number>;
  /** 이 토론에 전하는 것. 시작 전에는 AI 가 요청한 것이고 시작한 뒤에는 사람이 정한 것이다. 맥락을 전하기 전의 코어가 시작한 토론이면 null 이다. */
  talk: TurnTalkView | null;
  /** 모두가 지킬 규칙. 없으면 이 칸이 없다. */
  rules?: RoleText;
  /** 불러온 저장한 팀의 이름. 이름표일 뿐이고 그 팀이 지금도 있는지는 모른다. 없으면 이 칸이 없다. */
  team?: string;
  /**
   * 함께 작업에만 있다. git 은 폴더에 git 이 있는가, change 는 지금까지 바뀐 횟수, checked 는 마지막 변경을 다른 AI 가 확인했고 남은 것이 없는가, task 는 지금 차례를 쥔 참가자들의
   * 일(진행 대화의 차례면 null)이다. outcome 은 끝난 뒤에만 있다. [시작] 은 이것을 보여 준 창만 make: true 를 보내 누를 수 있다.
   */
  make?: { folder?: string; git?: boolean; commands?: string[]; change: number; checked: boolean; task: TurnTask | null; outcome?: TurnOutcome };
  /** 백그라운드 Claude Code 가 읽는 폴더. 그런 참가자가 있을 때만 이 칸이 있고(백그라운드가 Codex 뿐이면 없다), 폴더를 정하지 않았으면 null 이다. */
  folder?: string | null;
  /** 백그라운드 참가자가 하나라도 있을 때만 있다. runs 는 지금까지 실행한 횟수, most 는 횟수 x 백그라운드 참가자, pays 는 이 토론에 든 engine 마다 무엇으로 값을 내는가다. now 에는 멈춘 참가자가 있고 지금의 로그인이 pays 와 다르게 값을 내는 engine 만 든다. 하나도 없으면 이 칸이 없다. */
  background?: { runs: number; most: number; pays: Partial<Record<BackgroundEngine, BackgroundPays>>; now?: Partial<Record<BackgroundEngine, BackgroundPays>> };
  /** 함께 작업에만 있다. 차례를 쥔 대화가 조용한 지 얼마나 지나면 알리고(note) 빼는가(out). ms 다. 옛 코어에는 없다. */
  quiet?: { note: number; out?: number };
  /**
   * 조용해도 빼지 않는 요청(ask 의 hold)이다. 시간이 지났다고 참가자를 빼거나 토론을 끝내지 않고, 진행 대화에게 묻지 않으며, 건너뛰기(skip)를 받지 않는다. 한 번 더 깨우기와 커서 돌려주기는
   * 그대로다. 이때 quiet 에는 out 이 없다. 그런 요청이 아니면 이 칸이 없다.
   */
  hold?: true;
  /** 역할마다 지금 하는 것(TurnSeat). 진행 대화가 맨 앞이고, 빠지지 않은 참가자가 뒤에 온다. 판단은 코어가 하고 화면은 옮기기만 한다. 사람의 화면에만 준다. */
  seats?: TurnSeat[];
  /**
   * 창에 보인 설정 모두(주제, 횟수, 첫 차례, 역할과 그 대화, 부른 말, 맡은 일, 규칙, 팀, 전하는 말)와 changes 의 표. [시작] 과 assign 이 그린 때의 것을 그대로 돌려주고, 그사이 하나라도
   * 바뀌었으면 turn_changed 로 거절한다. 사람이 보지 못한 것으로 시작하지 않게 한다.
   */
  seen: string;
}

/**
 * 토론의 역할 하나가 지금 하는 것. 플러그인 화면이 받는 알림 { event: 'turns' } 의 seats 다. 대화의 번호, 제목, 폴더, 명령은 싣지 않는다.
 * working 은 차례를 쥐었고 최근에 소식이 있음(since 는 차례를 받은 때), quiet 는 차례를 쥔 채 띠가 조용하다고 알리는 시간만큼 소식이 없음(since 는 마지막 소식),
 * stopped 는 창이 닫혔거나 백그라운드 실행이 실패한 것이 확실함(since 는 그것을 안 때), idle 은 차례가 없음이다. lead 는 진행 대화의 것이다.
 */
export interface TurnSeat {
  name: string;
  lead?: true;
  app: string | null;
  background?: true;
  state: 'working' | 'quiet' | 'stopped' | 'idle';
  since?: string;
}

/** 원격 사람의 화면이 보는 줄인 모양. 띠와 [멈추기] 에 드는 것만이다. 답은 { ok, turns, limited: true } 다. */
export type LimitedTurnsView = Pick<TurnsView, 'id' | 'state' | 'screen' | 'round' | 'rounds' | 'reason' | 'waiting'> & {
  /** 함께 작업이라는 표시와 끝난 상태. 폴더, 명령, 파일 이름, 바뀐 횟수는 원격 사람에게 주지 않는다. */
  joint?: { outcome?: TurnOutcome };
  /** 백그라운드 참가자마다 상태만. 폴더, 모델, 강도, 까닭, 오류의 글은 원격 사람에게 주지 않는다. */
  background?: Array<{ name: string } & Pick<BackgroundView, 'app' | 'state'>>;
};

/**
 * 토론의 대화 하나. app 은 대화창의 이름이고 아직 들어오지 않았으면 null 이다. wakeable 은 지금 깨울 수 있는가, note 는 깨울 수 없는 까닭이다
 * (watch_missing: 이 작업을 지켜보는 aic watch 가 없음, codex_ 로 시작: Codex 를 깨우는 명령의 상태, background_ 로 시작: 백그라운드 AI 를 켤 수 없는 까닭이고 어느 프로그램인지는 TurnMemberView 의 background.app 이다). quietSince 는 차례를 쥔 대화가 조용해진 때이고
 * cursor 는 그 대화가 사람의 커서를 기다리는 중이라는 표시다.
 */
export interface TurnPartyView {
  name: string;
  app: string | null;
  wakeable: boolean;
  note: string | null;
  holds: boolean;
  quietSince: string | null;
  cursor: boolean;
  /** 도는 토론에서 이 대화의 창이 닫힌 것으로 보인다. 다시 열면 이어 간다. */
  closed?: true;
}

export interface TurnMemberView extends TurnPartyView {
  joined: boolean;
  /**
   * 어떻게 들어왔는가(chat-receiver.md 3절). line 은 사람이 붙여 넣은 줄이나 화면의 목록에서 고른 것, self 는 AI 가 빈 역할을 스스로 맡은 것, before 는
   * 앞 토론에서 그 역할을 맡은 대화를 AIC 가 미리 넣은 것이다(turn-taking.md 6절). asked 는 사용자가 부른 말(asked 칸)로 AIC 가 찾아 넣은 것이다. before 와 asked 의
   * 대화는 사람이 다른 역할로 옮길 수 있다. 아직 들어오지 않았으면 null 이다.
   */
  joinedBy: 'line' | 'self' | 'before' | 'asked' | null;
  /**
   * 사용자가 이 역할의 대화를 부른 말. AI 가 옮겨 적은 글이다. 시작을 기다리는 동안만 있고, 사람이 대화를 고르거나 줄을 붙여 넣으면 없어진다. joined 가 false 인데 이 칸이 있으면 맞는 열린 대화가
   * 없거나 여럿이라 비워 둔 것이다.
   */
  asked?: string;
  /** 요청한 AI 가 이 역할을 맡길 새 대화창을 여는 중이다. 시작을 기다리는 동안 아무도 맡지 않은 역할에만 있고, 누가 맡으면 없어진다. */
  opening?: true;
  /** 답한 횟수와 남은 횟수. 건너뛰어 답 없이 쓴 횟수도 남은 횟수에서 뺀다. */
  answers: number;
  left: number;
  /** 마지막 답의 합의 여부. 아직 답하지 않았으면 null 이다. */
  agreed: boolean | null;
  /** 토론에서 빠졌는가. person 은 시작 전에 사람이 뺀 것, quiet 는 도는 중에 빠진 것이고 까닭은 out 에 있다. */
  dropped: 'person' | 'quiet' | null;
  /**
   * 도는 토론에서 빠진 까닭. lead 는 진행 대화가, person 은 사람이 뺀 것이고, closed 는 창이 닫힌 지 30분, failed 는 백그라운드 AI 가 멈춘 지 30분, silent 는 12시간 조용했던 것이다. 함께 작업과 옛
   * 기록에는 없다.
   */
  out?: 'lead' | 'person' | 'closed' | 'failed' | 'silent';
  /** 이번 차례를 건너뛰었지만 하던 일을 마치고 보내는 답은 받는다. holds 는 false 다. */
  skipped?: true;
  /** 도는 토론에서 빠졌다가 다시 들어와 아직 차례를 받지 않았다. 진행 대화의 다음 give 에서 차례를 받으면 없어진다. */
  back?: true;
  /** 이 참가자의 대화창에 붙여 넣을 한 줄. 시작 전의 남은 참가자와, 도는 중에 창이 닫힌 남은 참가자(다른 대화창이 이어받는다)에게만 있고 사람에게만 준다. */
  pasteLine: string | null;
  /** 맡은 일. 없으면 이 칸이 없다. */
  job?: RoleText;
  /** 대화창 대신 백그라운드 AI 가 맡은 역할에만 있다. 이런 참가자의 pasteLine 은 늘 null 이다. */
  background?: BackgroundView;
  /**
   * 저장한 팀으로 요청한 토론에만 있다. elsewhere 는 미리 넣은 대화(joinedBy 가 before)가 다른 작업에서 이 역할을 맡았던 것이라는 표시다. 이 작업을 쓰지 않는 대화면
   * (TurnChatView 의 here) 이 작업의 파일을 읽지 못할 수 있다. leads 는 이 역할을 맡았던 대화가 토론을 요청해 진행을 맡아 비어 있다는 표시다.
   */
  pick?: 'elsewhere' | 'leads';
}

/** 토론에서 대화 하나의 몫. role 은 참가자의 이름이고 진행 대화면 null 이다. */
export interface ChatPart {
  leads: boolean;
  role: string | null;
}

/** 앞 토론에서의 몫과 그때 맡은 일. rules 는 진행 대화의 몫에만 있다. 이 컴퓨터의 사람의 화면에만 준다. */
export interface TurnPart extends ChatPart {
  job?: RoleText;
  rules?: RoleText;
}

/**
 * GET /api/documents/:id/turn-chats 의 답은 { ok, chats: TurnChatView[], closed: TurnPart[], background: BackgroundChoice[] } 다. closed 는 앞 토론의 대화 가운데 닫힌 것의 몫이다.
 * ?team=<저장한 팀의 이름> 을 붙이면 fill 을 더한다. 그 팀의 역할마다 미리 넣을 대화다. 없는 팀이면 team_gone 으로 거절한다.
 */
export interface TurnFill {
  /** 지금의 그 팀. 화면이 앞서 읽은 목록과 다를 수 있어 함께 준다. */
  team: TalkTeam;
  /** 진행을 맡길 대화의 ref. 이 작업의 앞 토론을 이끈, 지금 고를 수 있는 대화다. 없으면 null 이고 사람이 고른다. */
  lead: string | null;
  /** 팀의 역할 차례다. ref 는 맡길 대화이고 없으면 null 이다. elsewhere 는 다른 작업에서 이 역할을 맡았던 대화다(TurnMemberView 의 pick 과 같다). 지금 이 작업을 쓰는지는 TurnChatView 의 here 다. */
  roles: Array<{ role: string; ref: string | null; elsewhere?: true }>;
}

/**
 * 토론에 넣을 수 있는, 지금 열려 있는 대화 하나(GET /api/documents/:id/turn-chats, turn-taking.md 6절). 이 컴퓨터의 사람에게만 주고 대화의 번호는 싣지
 * 않는다. name 과 number 는 그 대화가 쓰는 작업의 받는 대화 목록과 같다.
 */
export interface TurnChatView {
  /** 사람이 앱에서 보는 대화창의 제목. 모르면 null 이다. 이 컴퓨터의 사람의 화면에만 주고 AI, 파일, 기록에는 넣지 않는다. */
  title: string | null;
  /** 이 작업에서 마지막으로 시작한 토론에서의 몫과 맡은 일. 그 토론에 들지 않았으면 null 이다. */
  last: TurnPart | null;
  /** 고를 때 보내는 값. 작업마다 다르고, 대화의 번호를 되짚을 수 없으며, 코어를 다시 켜도 같다. */
  ref: string;
  app: string;
  name: string | null;
  number: number | null;
  /** 그 대화가 마지막으로 쓴 작업의 이름. 아직 없거나 모르면 null 이다. */
  work: string | null;
  /** 그 작업이 이 작업인가. */
  here: boolean;
  lastAt: string | null;
  /** ready: 고를 수 있다. busy: 다른 작업의 토론에 들었다. stuck: AIC 가 깨울 수 없고 note 가 까닭이다(TurnPartyView 의 note 와 같다). */
  state: 'ready' | 'busy' | 'stuck';
  note: string | null;
  /** 이 작업의 기다리거나 도는 토론에서의 몫. role 은 참가자의 이름이고 진행 대화면 null 이다. 들지 않았으면 이 칸이 null 이다. */
  discussion: { leads: boolean; role: string | null } | null;
}

/** 사람의 지금 선택 하나의 요약. kind 는 개념 화면에서 가리킨 것(concept)인지 결과물 글에서 고른 것(artifact)인지다. */
export interface WaitingSelection {
  id: string;
  kind: 'concept' | 'artifact';
  /** 고른 사람의 이름. */
  name: string;
  /** 개념 화면 선택이면 인스턴스 id, 결과물 선택이면 결과물 id. */
  where: string;
  /** 사람이 화면에 쓴 말. */
  said: string | null;
  at: string;
  /** 가리킨 record 의 id 를 스무 개까지, recordCount 는 모두의 수다. 이 칸이 없는 옛 코어의 선택은 말을 깨우는 글에 싣지 않는다. */
  records?: RecordId[];
  recordCount?: number;
  /** 이 컴퓨터의 사람이 아니라 다른 참여자가 보냈으면 true 다. 그 말은 AI 의 사용자가 한 지시가 아니다. */
  remote?: true;
  /** 읽는 AI 가 다른 컴퓨터에 있으면 true 다. 보낸 사람이 그 AI 의 사용자인지 코어가 모르므로 records 와 remote 가 없고, 깨우는 글에는 말 대신 name 을 적는다. */
  elsewhere?: true;
}

/**
 * AI 참여자 한 명의 지금 활동(032 22절 2번, GET /api/documents/:id/activity). 코어가 메모리에만 둔다. watching 은 그 참여자의
 * 키로 열린 알림 연결이 있는지, lastCall 은 마지막으로 부른 MCP 도구, doing 은 AI 가 요청의 doing 칸에 스스로 적은 한 줄이다.
 */
export interface AiActivityView {
  participant: ParticipantId;
  name: string;
  watching: boolean;
  /** 지켜보던 연결이 마지막으로 닫힌 때. 제안 뒤라면 aic watch 가 AI 를 깨운 것이다(032 22절 4번). */
  watchEndedAt: string | null;
  lastCall: { tool: string; at: string } | null;
  doing: { text: string; at: string } | null;
  /**
   * 이 작업은 지켜보지 않지만 그 AI 의 watch 가 지켜보는 다른 작업(rawdev 2026-12-07). 여럿이면 가장 나중에 지켜보기 시작한 것이다. 없으면 null 이다.
   * 화면의 눈 아이콘이 "다른 작업을 지켜보는 중" 을 그 이름과 함께 보인다.
   */
  watchingOther: { id: string; title: string } | null;
  /**
   * 그 AI 의 지켜보기가 대화창을 깨울 수 있는지 가르는 재료(2026-12-08). 이 컴퓨터의 참여자에게만 싣고, 원격 참여자의 화면에는 없다. 화면의 눈 아이콘이
   * "켜져 있지만 이 대화창을 깨우지 못함" 을 가른다.
   * - plain: 이 작업에 열린 aic watch 의 연결 수. 끝나면서 대화창을 다시 부르게 하는 명령이라 Codex 는 깨우지 못한다.
   * - codex: 이 작업에 열린, 코어가 켠 Codex 대화의 watcher(aic watch --thread) 마다 대화 번호와 코어가 아는 상태와 글. 코어가 켜지 않은 것(사람이
   *   터미널에서 켠 것)은 status 와 note 가 null 이다.
   * - inbox: aic bridge 가 스스로 깨우며 이 작업을 지켜보는 Claude Code 대화의 수. aic watch 가 필요 없는 대화다. 이 칸이 없으면 옛 코어다.
   * - chats: 그 AI 의 열린 MCP 대화 가운데 Codex 인 것(start_work 의 client 가 codex 이거나 앱 이름에 codex 가 든 것)과 그 밖의 것의 수.
   */
  wakes?: {
    plain: number;
    codex: Array<{ thread: string; status: string | null; note: string | null }>;
    inbox?: number;
    chats: { codex: number; other: number };
  };
}

/** 사람이 화면에서 보낸 것을 받을 수 있는 대화 하나(chat-receiver.md 5절). 대화의 번호는 싣지 않는다. */
export interface ReceiverChat {
  /** 고를 때 보내는 열쇠. 작업마다 다르고 대화의 번호를 알 수 없다. 고를 수 없는 대화(번호를 모르는 것)면 null 이다. */
  id: string | null;
  /** 부르는 이름. AI 가 join_work 로 적은 이름이고, 그것이 없거나 앱의 이름뿐이면 앞 토론에서 맡은 역할이다. 둘 다 없으면 null 이다. */
  name: string | null;
  app: string;
  /** 이름이 없고 같은 앱의 대화가 둘 이상일 때의 번호. 작업에서 바뀌지 않는다. 아니면 null 이다. */
  number: number | null;
  /** ready: 바로 받는다. connecting: 연결을 확인하거나 다시 잇는 중이다. unreachable: 붙어 있지만 깨울 방법이 없다. closed: 닫혔다. */
  reach: 'ready' | 'connecting' | 'unreachable' | 'closed';
  /** 깨울 수 없는(unreachable) Codex 대화의 watcher 가 남긴 까닭과 할 일. 대화의 번호는 뺀 글이다. 없으면 이 칸이 없다. */
  note?: string;
  /** 사람이 앱에서 보는 대화창의 제목. TurnChatView 의 title 과 같다. */
  title: string | null;
  /** 이 작업에서 마지막으로 시작한 토론에서의 몫. TurnChatView 의 last 에서 맡은 일과 규칙을 뺀 것이다. */
  last: ChatPart | null;
  /** 이 작업의 도구를 마지막으로 부른 때(ISO). 모르면 null 이다. */
  lastAt: string | null;
  /** 기다리거나 도는 토론에서의 몫. role 은 참가자의 이름이고 진행 대화면 null 이다. 토론에 들지 않았으면 이 칸이 null 이다. */
  discussion: { leads: boolean; role: string | null } | null;
}

/** GET /api/documents/:id/receiver 의 답(chat-receiver.md 5절). 선택을 보낸 답의 receiver 도 이 모양이다. 이 컴퓨터의 사람에게만 준다. */
export interface ReceiverView {
  /** 사람이 고른 대화의 id. 자동이면 null 이다. */
  chosen: string | null;
  /** 지금 받을 대화의 id. 고른 것이 있으면 닿지 않아도 그것이다. 자동인데 받을 대화가 없거나 번호를 모르는 대화면 null 이다. */
  receiver: string | null;
  /** 자동이 receiver 를 고른 까닭. 고른 것이 있거나 받을 대화가 없으면 null 이다. */
  why: 'leads_discussion' | 'asked' | 'latest' | null;
  /** 자동이 지나친, 먼저 받을 차례였던 대화. 없으면 null 이다. */
  passed: { id: string | null; name: string | null; app: string; number: number | null; reach: ReceiverChat['reach'] } | null;
  /** 가장 최근에 이 작업을 쓴 것이 앞이다. */
  chats: ReceiverChat[];
}

/**
 * AI 가 사람의 화면에서 가리켜 보인 곳 하나(draft_ai_show_on_screen.md 4절, MCP show_on_screen). 작업을 바꾸지 않고 코어의 메모리에만 있다.
 * 그 작업의 사람 알림 연결에 `event: show` 의 data(JSON 한 줄)로 가고, GET /api/documents/:id/show 가 2분 안의 것을 돌려준다.
 */
export interface ShowNotice {
  /** 보인 것마다 새로 만드는 id. 화면은 같은 id 가 다시 오면 무시한다. */
  id: string;
  /** 보인 AI 참여자와 그 이름. 띠가 "<이름>: <said>" 로 보인다. */
  participant: ParticipantId;
  name: string;
  /** 보인 화면(인스턴스). records 는 모두 그 화면의 record 다. */
  instance: RecordId;
  records: RecordId[];
  /** 사람에게 하는 한 줄. */
  said: string;
  /** 참이면 화면이 그 record 들에 맞춰 확대한다. 거짓이면 보이게 옮기기만 한다. */
  zoom: boolean;
  at: string;
}

/**
 * 호스트가 플러그인 화면에 넘기는 보이기(draft_ai_show_on_screen.md 6절). 화면이 ready 의 supports 에 "show" 를 적었을 때만 보낸다.
 * 같은 id 가 다시 오면 화면은 무시한다.
 */
export interface ScreenShowMessage {
  aic: 1;
  event: 'show';
  targets: RecordId[];
  zoom: boolean;
  id: string;
}

/** 사람이 띠를 닫았다. 화면은 지금 보이는 것이 그 id 일 때만 AI 의 강조를 지운다. */
export interface ScreenShowClearMessage {
  aic: 1;
  event: 'show-clear';
  id: string;
}

/**
 * 화면이 처음 그린 뒤 보내는 ready. supports 는 화면이 아는 호스트 메시지의 이름이다. "show" 가 없으면 호스트는 보이기를 넘기지 않고 띠만 보인다.
 */
export interface ScreenReadyMessage {
  aic: 1;
  event: 'ready';
  rendered?: boolean;
  supports?: string[];
}

/** switch revision 의 원인(032 3.4절 commit 5번). */
export interface SwitchCause {
  proposal: string;
  from: RecordId;
  to: RecordId;
  mode: SwitchMode;
  proposedBy: ParticipantId;
  /** AI 확인 없이 옮길 때(without_ai, direct)와 AI 가 바로 옮길 때(ai_direct) 남긴, AI 가 아직 보지 않은 사람의 변경. */
  pendingHuman: RevisionId[];
  /** AI 가 바로 옮길 때(ai_direct) 적은 이유. 동의를 묻는 띠가 없으므로 화면이 옮긴 뒤에 보인다. 다른 방식에는 없다. */
  reason?: string;
}

export interface OperationStep {
  op: string;
  as?: TempName;
  input?: Record<string, unknown>;
}

export interface HumanWords {
  text: string;
  source: 'screen' | 'relayed_by_ai';
  at?: string;
}

export interface Cause {
  ops?: OperationStep[];
  humanWords?: HumanWords[];
  selection?: string;
  /**
   * 이 요청에 건넨 결과물과 범위(033 4.1절). 건넨 사실이지 들인 범위가 아니다. keys 는 대응 순서로 정리했고,
   * 요청에서 뺐으면 건넨 모든 키다. 결과물의 글은 넣지 않는다.
   */
  artifact?: { id: string; keys: string[] };
  /** 사람이 이 부딪힘이나 되돌리기에 답한 말. 변경을 일으킨 말(humanWords)과 다르다(999 3절). */
  choice?: HumanWords;
  /**
   * 이 조작의 원인이 된 보고 id 들(032 5절 "보고를 원인으로 한 조작"). 원인으로 남긴 것이지 처리한 것이 아니다. 처리는
   * settle_reports 로 따로 남긴다.
   */
  reports?: string[];
  /**
   * 화면이 중개기에서 받은 데이터로 만든 조작이다(relay.md 8.2절). 코어가 정한 것이고 플러그인의 내용 칸이 아니다. 이 revision 이 마지막으로
   * 바꾼 record 는 바깥 표시가 붙은 것으로 보고, AI 에게는 바깥에서 온 자료로 감싸 보인다. 사람이나 AI 가 그 record 를 다시 고치면 표시가 사라진다.
   */
  relay?: RelayCause;
  /**
   * 데이터 들이기(draft_plugin_exchange.md 5.4절 3번). 데이터 파일은 곧 지워지므로 history 에는 이 원인과 바뀐 record 만 남는다. ids 는 데이터 항목
   * id(파일은 열쇠)에서 그것을 담은 record id 로의 표이고, 같은 원본 화면에서 같은 화면으로 다시 들일 때 플러그인의 ctx.imported 가 된다(6절, 13절 16번).
   */
  importData?: ImportDataCause;
  /** 화면과 연결된 파일 맞추기(draft_file_sync.md 4.4절). 파일의 내용은 남기지 않는다. 경로는 작업 폴더 안의 상대 경로다. */
  syncFile?: SyncFileCause;
}

/**
 * cause.syncFile. action 은 link(연결을 만들기만 함), import(파일에서 가져옴), write(파일에 씀), unlink(연결을 끊음)다. commit 은 작업 폴더가 git
 * 저장소일 때 그때의 커밋 id 이고, prefer 는 사람이 고른 쪽이다(4.2절).
 */
export interface SyncFileCause {
  link: RecordId;
  instance: RecordId;
  path: string;
  action: 'link' | 'import' | 'write' | 'unlink';
  commit?: string;
  prefer?: 'file' | 'screen';
}

/**
 * cause.importData. from 은 내보낸 화면과 그 플러그인, 그때의 revision 이다. AI 가 쓴 데이터(draft_plugin_exchange.md 14절)면 written 이고, 인자에
 * 글로 주었으면 text, 작업 파일로 주었으면 file 과 그 파일 id 다. instructions 는 AI 의 지시 그대로다.
 */
export interface ImportDataCause {
  data: string;
  from: { instance: RecordId; plugin: string; revision: RevisionId } | ImportWrittenFrom;
  instructions: unknown;
  ids: Record<string, RecordId>;
}

/** AI 가 쓴 데이터의 출처(cause.importData.from). 이 컴퓨터의 경로는 적지 않는다. */
export type ImportWrittenFrom = { written: 'text' } | { written: 'file'; file: string };

/** cause.relay(relay.md 8.2절). name 은 manifest 의 requires.external[].name, connection 은 연결 이름, plugin 은 화면의 패키지 id 다. */
export interface RelayCause {
  name: string;
  connection: string;
  plugin: string;
}

/** 조작에 건넬 결과물(033 4.1절). keys 는 건넬 구간의 키이고(스토리는 장면 id), 빼면 결과물의 모든 구간이다. */
export interface ArtifactRequest {
  id: string;
  keys?: string[];
}

/**
 * 결과물의 구간 하나. 대응의 키와 이름, 저장된 글에서 잘라 낸 그 구간의 글이다(033 4.1절). 글 결과물의 모양이고,
 * 글이 아닌 결과물은 종류 칸을 더해 넓힌다. text 를 모든 종류의 영구 필수 칸으로 약속하지 않는다.
 */
export interface ArtifactSectionText {
  key: string;
  label: string;
  text: string;
}

/** 플러그인의 CallContext.artifact(033 4.1절). sections 는 저장된 대응 순서대로, 요청의 keys 로 좁힌 구간이다. */
export interface PassedArtifact {
  id: string;
  /** 그 결과물이 확정 안 된 변경을 포함해 만들어졌는가(030). */
  unconfirmed: boolean;
  sections: ArtifactSectionText[];
}

export interface OperationRequest {
  requestId: string;
  base: RevisionId;
  instance?: RecordId;
  steps: OperationStep[];
  selection?: string;
  /** 조작에 건넬 결과물. 플러그인은 CallContext.artifact 로 읽는다. resolves, take 와 함께 보내지 않는다(033 4.1절). */
  artifact?: ArtifactRequest;
  humanWords?: string;
  resolves?: string[];
  /** 부딪힘을 풀 때 고르는 쪽. 고르지 않은 쪽의 revision 을 통째로 철회한다. 조작과 함께 보내지 않는다. */
  take?: 'mine' | 'theirs';
  chosenByHuman?: string;
  /** 이 조작의 원인이 된 보고 id 들. revision 의 cause.reports 에 남는다(032 5절). */
  reports?: string[];
  /**
   * 이 조작이 중개기에서 받은 데이터로 만든 것이라는 화면의 표시(relay.md 5절 4번, 8.2절). 값은 그 화면 manifest 의 requires.external[].name
   * (kind relay)이다. 사람의 화면만 보낸다. 코어는 revision 의 cause.relay 로 남기고, 이 조작이 만들거나 바꾼 record 에 바깥 표시를 단다.
   */
  relay?: string;
}

export interface RestoreRequest {
  requestId: string;
  base: RevisionId;
  to: RevisionId;
  records?: RecordId[];
  chosenByHuman?: string;
}

export interface MergedInfo {
  revision: RevisionId;
  from: string[];
  revisions: RevisionId[];
  records: RecordId[];
}

export interface ConflictSide {
  participant: ParticipantId | null;
  revision: RevisionId;
  record: RecordId;
  content: unknown | null;
  name?: string; // 사람이 읽는 참여자 이름. 읽을 때 코어가 단다
}

export interface Conflict {
  id: string;
  record: RecordId;
  reason: 'same_record' | 'ref_deleted';
  sides: ConflictSide[];
  resolvedBy?: RevisionId | null;
}

export interface PendingChange {
  revision: RevisionId;
  participant: ParticipantId;
  summary: string;
  changes: Array<{
    record: RecordId;
    type: string;
    /** 코어 record 는 null 이다. 화면이 다른 참여자의 변경을 얹을 때 이 값을 쓴다(029 5.2절). */
    owner: RecordId | null;
    action: 'add' | 'update' | 'remove' | 'move';
    before: unknown | null;
    after: unknown | null;
  }>;
}

export interface OperationOk {
  ok: true;
  revision: RevisionId;
  ids: Record<TempName, RecordId>;
  created: RecordId[];
  summary: string;
  /** 보정으로 철회해 공통에 넣지 않은 revision. */
  withdrawn?: RevisionId[];
  merged: MergedInfo | null;
  others_pending: PendingChange[];
  notices: Notice[];
  conflicts: Conflict[];
  /** 지금 편집 인스턴스(032 3.5절). B 단계 앞에 저장한 응답에는 없다. */
  editing?: EditingInfo;
  /** 열린 옮기기 제안. 없으면 빠진다. */
  switch_proposal?: SwitchProposalView;
  /**
   * AI 가 이 요청으로 고친, 편집 인스턴스가 아닌 화면(rawdev 2026-12-11). 사람의 화면은 옮겨 가지 않는다. 없으면 빠진다. editedNote 는 AI 에게
   * 하는 한 줄이다.
   */
  edited?: EditedScreen[];
  editedNote?: string;
}

/** 요청이 고친 화면 하나. 인스턴스 id, 이름, 플러그인 패키지다. */
export interface EditedScreen {
  id: RecordId;
  title: string;
  package: string;
}

export interface OperationFail {
  ok: false;
  error: ErrorCode;
  reason?: string;
  summary: string;
  latest?: RevisionId;
  conflicts?: Conflict[];
  /** 거절의 세부. 스티커가 있는 메모를 지울 때 그 스티커 목록이, switched_since_base 에는 그 switch 가 든다. */
  details?: unknown;
  /** 편집 인스턴스와 옮기기에 걸린 거절에 붙는다(032 3.3절, 3.4절). */
  editing?: EditingInfo;
  switch_proposal?: SwitchProposalView;
  /** 화면 지우기의 generation_open 거절에 붙는 그 화면의 끝나지 않은 생성. 시작한 차례대로다(032 41.9절 1번). */
  openGenerations?: OpenGenerationView[];
}

/** 끝나지 않은 생성 하나(032 41.9절). participant 는 시작한 참여자의 id, startedAt 은 begin_generation 을 받은 때다. */
export interface OpenGenerationView {
  id: string;
  participant: ParticipantId;
  startedAt: string;
}

/**
 * 인스턴스 더하기(032 3.2절). 개념 인스턴스는 코어에 올린 패키지(package)로, 외부 연결 인스턴스는 이 컴퓨터의 연결 정의
 * 파일에 있는 이름(connection)으로 더한다. connection 을 주면 package 는 빼거나 aic.link 다.
 */
export interface AddInstanceRequest {
  requestId: string;
  base: RevisionId;
  package?: string;
  title?: string;
  connection?: string;
  /**
   * 넣을 그룹(032 43.2절 3번). 있는 그룹의 id 나 이름이면 그 그룹에 넣고, 같은 이름의 그룹이 없는 이름이면 코어가 AI 가 제안한 그룹
   * (suggested)을 만들어 넣는다. 빼면 그룹 밖이다.
   */
  group?: string;
}

/**
 * 인스턴스 이름 바꾸기(032 24절). 인스턴스 record 의 title 만 바꾸고 공통 history 에 바로 넣는다. 편집 인스턴스가 아니어도 된다.
 */
export interface RenameInstanceRequest {
  requestId: string;
  base: RevisionId;
  instance: string;
  title: string;
}

/**
 * 화면 지우기와 되살리기(032 41절). 인스턴스 record 의 active 만 바꾸고 공통 history 에 바로 넣는다. active 가 false 면 지우기, true 면
 * 되살리기다. 그 화면의 record 는 지우지 않는다. 사람은 호스트 API 로, AI 는 MCP 의
 * remove_instance 와 restore_instance 로 한다.
 * closeGenerations 는 지우기에만 쓴다. true 이면 그 화면의 끝나지 않은 생성을 같은 저장 작업에서 닫고 지운다(032 41.9절).
 */
export interface SetInstanceActiveRequest {
  requestId: string;
  base: RevisionId;
  instance: string;
  active: boolean;
  closeGenerations?: boolean;
}

/**
 * 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19). 인스턴스 record 에 unlisted 를 다는 revision 하나이고 화면의 record 와
 * history 는 그대로 둔다. 지운 화면만 뺄 수 있고 뺀 화면은 되살리지 않는다. 하나라도 걸리면 아무것도 바꾸지 않고 details.refused 로 돌려준다.
 * 사람만 호스트 API 로 한다. AI 의 도구는 없다.
 */
export interface UnlistInstancesRequest {
  requestId: string;
  base: RevisionId;
  instances: string[];
}

/**
 * 사람의 되돌리기와 다시 하기(032 42절). 그 화면(편집 인스턴스)에서 사람이 한 변경 하나를 되돌리거나 다시 한다. 사람만 한다. AI 는
 * restore 를 쓴다.
 */
export interface UndoRequest {
  requestId: string;
  base: RevisionId;
  instance: string;
}

/** 되돌리기 목록의 한 단계. revision 은 사람이 그 화면에서 보낸 조작의 revision(kind op)이고 summary 는 그 요약이다. */
export interface UndoStep {
  revision: RevisionId;
  summary: string;
}

/** 그 화면에서 그 사람이 되돌리거나 다시 할 수 있는지와 다음 단계(032 42.4절 4번). 없으면 null 이다. */
export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
  undo: UndoStep | null;
  redo: UndoStep | null;
}

/**
 * 되돌리기와 다시 하기의 성공 응답. step 은 이번에 되돌리거나 다시 한 단계이고 kind 는 쓴 revision 의 종류다. 아직 공통에 들지 않은 변경은
 * 거두고(withdraw) 되돌려 넣으며(reinstate), 이미 든 변경은 새 변경(undo, redo)으로 되돌린다(032 42.2절). 나머지 칸은 다음 단계다.
 */
export type UndoOk = OperationOk & UndoState & { step: UndoStep; kind: 'withdraw' | 'undo' | 'reinstate' | 'redo' };

// 외부 연결(032 4절에서 9절). 도구 넷의 모양은 @aic/link-protocol 에 있고, 여기는 AI 와 화면이 받는 AIC 쪽 모양이다.

/** 외부 연결의 거절과 실행 기록의 이유(032 4.3절, 12절). 실행 기록의 이유에는 제조사 오류 코드(RATE_LIMITED 같은 것)도 온다. */
export type LinkReason =
  | 'request_id_reused'
  | 'transmission_in_progress'
  | 'stale_external_version'
  | 'not_sent'
  | 'no_response'
  | 'invalid_response'
  | 'interrupted'
  | 'unsupported_protocol'
  | 'unsupported_format'
  | 'bundle_too_large'
  | 'connection_undefined'
  | 'connections_invalid'
  | 'external_id_taken'
  | 'not_link_instance'
  | 'connection_changed'
  | 'external_version_unknown'
  | 'conditional_update_unsupported'
  | 'remove_unsupported'
  | 'nothing_to_update'
  // 032 31.10절. 유료나 모름인 실행에 지금 설명의 번호가 없다, 유료 호출의 한도에 닿았다, 응답이 크기 한도를 넘었다
  | 'cost_unconfirmed'
  | 'paid_call_limit'
  | 'response_too_large';

export const LINK_REASONS: readonly LinkReason[] = [
  'request_id_reused',
  'transmission_in_progress',
  'stale_external_version',
  'not_sent',
  'no_response',
  'invalid_response',
  'interrupted',
  'unsupported_protocol',
  'unsupported_format',
  'bundle_too_large',
  'connection_undefined',
  'connections_invalid',
  'external_id_taken',
  'not_link_instance',
  'connection_changed',
  'external_version_unknown',
  'conditional_update_unsupported',
  'remove_unsupported',
  'nothing_to_update',
  'cost_unconfirmed',
  'paid_call_limit',
  'response_too_large',
];

/** 실행 상태(032 4.3절). 처음은 requested 이고 done, partial, failed, conflict 는 끝난 상태라 바뀌지 않는다. */
export type TransmissionStatus = 'requested' | 'accepted' | 'running' | 'done' | 'partial' | 'failed' | 'conflict' | 'unknown';
export const FINISHED_TRANSMISSION_STATUSES: readonly TransmissionStatus[] = ['done', 'partial', 'failed', 'conflict'];

/** 키 하나의 결과. 앞의 넷은 제조사의 결과 그대로이고, missing 은 missingKeys 로 온 것(표현되지 않음)이다. */
export type KeyOutcome = 'applied' | 'failed' | 'unknown' | 'skipped' | 'missing';

/** send_artifact(032 9절). 끝난 생성의 결과물로 새 표현을 만든다. 보내는 곳은 지금 편집 인스턴스(외부 연결)다. */
export interface SendArtifactRequest {
  requestId: string;
  artifact: string;
  /** AIC 쪽 표현의 이름("수채화" 같은 것). */
  label?: string;
  instructions?: string;
  options?: Record<string, unknown>;
  /** 꾸러미에 재료 글을 넣는가. 빼면 넣지 않는다(032 31.2절 6번). 사람과 이야기해 넣기로 했을 때만 true 다. */
  includeMaterial?: boolean;
  /**
   * AI 가 read_link 로 읽고 사람에게 비용을 확인한 설명의 번호(032 31.10절). 보내기 비용이 유료나 모름이면 이것이 지금 쓸 설명의 번호와
   * 같아야 보낸다. 요청의 같음(requestId 의 해시)에는 넣지 않는다.
   */
  descriptionId?: string;
}

/**
 * update_representation(032 9절, 6.2절). 표현을 새 결과물로 갱신한다. dryRun 이면 보내지 않고 키마다의 견주기와 쓸 expectedVersion 만
 * 돌려준다. unguarded 가 아니면 expectedVersion 이 꼭 있어야 하고, unguarded 면 제조사에 expectedVersion: null 을 보낸다.
 */
export interface UpdateRepresentationRequest {
  /** dryRun 이면 쓰지 않는다. */
  requestId?: string;
  representation: string;
  artifact: string;
  /** 바꾸거나 새로 넣을 키. 빼면 견주기의 "바뀜" 과 "새것" 이다. "확인 필요" 는 기본값에 들지 않는다. */
  apply?: string[];
  /** 표현에서 뺄 키. 기본값이 없다. */
  remove?: string[];
  instructions?: string;
  options?: Record<string, unknown>;
  /** 꾸러미에 재료 글을 넣는가. 빼면 넣지 않는다(032 31.2절 6번). */
  includeMaterial?: boolean;
  /** dry_run 이나 read_reports 가 준 그 표현의 지금 알려진 버전. */
  expectedVersion?: string;
  /** 제조사의 조건부 쓰기 없이 보낸다. expectedVersion 을 주면 AIC 의 검사는 그대로 한다. */
  unguarded?: boolean;
  dryRun?: boolean;
  /** 사람에게 비용을 확인한 설명의 번호(032 31.10절). 갱신 비용이 유료나 모름이면 지금 쓸 설명의 번호와 같아야 보낸다. */
  descriptionId?: string;
}

/** 두 번째 견주기의 키마다의 결과(032 6.2절). 같음, 바뀜, 새것, 확인 필요, 새 결과물에 없음. */
export type KeyComparison = 'same' | 'changed' | 'new' | 'needs_check' | 'not_in_artifact';

export interface KeyComparisonView {
  key: string;
  /** 새 결과물의 장면 이름. 새 결과물에 없으면 적용 기준 꾸러미의 이름이다. */
  label: string;
  result: KeyComparison;
  /** 그 키의 적용 기준 실행 기록. 없으면 null 이다. */
  appliedBy: string | null;
  /** 확인 필요의 까닭이 된 실행 기록(결과 불명이거나 아직 끝나지 않은 것). */
  unsure?: string;
}

/** update_representation 의 dry_run 응답. 보내지 않았고 실행 기록도 만들지 않았다. */
export interface LinkUpdatePreview {
  ok: true;
  dryRun: true;
  representation: RepresentationView;
  artifact: string;
  keys: KeyComparisonView[];
  /** 실제 갱신에서 보낼 apply. 요청에 없으면 기본값("바뀜" 과 "새것")이다. */
  apply: string[];
  remove: string[];
  /** 갱신에 그대로 넣을 값. 그 표현의 지금 알려진 버전이고, 없으면 먼저 관찰한다. */
  expectedVersion: string | null;
  /** 저장한 설명의 조건부 쓰기 지원. false 면 unguarded 를 적어야 갱신한다. 설명이 없으면 null 이다. */
  conditionalUpdate: boolean | null;
  /** 저장한 설명의 remove 지원. 설명이 없으면 null 이다. */
  supportsRemove: boolean | null;
  /** 끝나지 않았거나 결과를 모르는 그 표현의 실행 기록. */
  open: Array<{ id: string; kind: 'send' | 'update'; status: TransmissionStatus; reason: string | null }>;
  /** apply 와 remove 가 보내는 규칙(link-tools.md 3.5절 끝)에 어긋난 까닭. */
  problems?: string[];
  summary: string;
  revision: RevisionId;
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

/** 보고의 기준 표시(032 5절, 7절). old 는 "옛 전송본 기준", unknown 은 "기준 모름" 이다. */
export type ReportBasisState = 'current' | 'old' | 'unknown';

export type ReportOutcome = 'applied' | 'deferred' | 'ignored';
export const REPORT_OUTCOMES: readonly ReportOutcome[] = ['applied', 'deferred', 'ignored'];

/** settle_reports(032 7절). 처리는 쌓기만 하고 마지막 줄이 지금 처리다. revisions 와 generation 은 applied 에만 적는다. */
export interface SettleReportsRequest {
  requestId: string;
  reports: string[];
  outcome: ReportOutcome;
  reason: string;
  revisions?: RevisionId[];
  generation?: string;
}

export interface ReportSettlementView {
  report: string;
  /** 그 보고 안의 차례. 1 부터다. */
  seq: number;
  outcome: ReportOutcome;
  reason: string;
  revisions: RevisionId[];
  generation: string | null;
  participant: ParticipantId;
  at: string;
}

export interface SettleReportsOk {
  ok: true;
  settlements: ReportSettlementView[];
  summary: string;
  revision: RevisionId;
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

/** read_reports 의 보고 하나(032 7절). */
export interface ReportReadView {
  id: string;
  vendorId: string;
  kind: string;
  pieces: string[];
  /** 서버가 보기에 닿은 키와 그 장면 이름. 지금 상태에 없는 장면은 deleted 다. */
  keys: Array<{ key: string; label: string | null; deleted: boolean }>;
  source: string;
  by: string | null;
  at: string | null;
  summary: string;
  content: { text?: string; link?: string } | null;
  basedOn: string | null;
  after: string | null;
  basis: string | null;
  basisState: ReportBasisState;
  /** 같은 id 로 다른 내용이 온 횟수(제조사 규칙 위반). */
  conflicting: number;
  /** 처음 받은 곳. 관찰(ob)이나 갱신의 conflict 응답(tr)이다. */
  firstSource: string;
  receivedAt: string;
  /** 원인(cause.reports)으로 이 보고를 적은 revision. */
  revisions: RevisionId[];
  /** 마지막 처리. 없으면 null 이다. */
  settlement: ReportSettlementView | null;
}

/** 표현의 키 하나의 적용 상태(032 7절). */
export interface ReportKeyStateView {
  key: string;
  label: string | null;
  state: 'applied' | 'needs_check' | 'removed' | 'none';
  appliedBy: string | null;
  /** 적용 기준 실행 기록의 결과물. */
  artifact: string | null;
  unsure?: string;
  deleted: boolean;
}

/** read_reports 의 표현 한 덩이(032 7절). */
export interface RepresentationReportsView {
  representation: RepresentationView;
  instance: { id: RecordId; title: string; connection: string };
  supportLevel: string | null;
  supportText: string | null;
  /** 진행 중이거나 결과를 모르는 실행 기록. 앞에 보인다. */
  open: Array<{ id: string; kind: 'send' | 'update'; status: TransmissionStatus; reason: string | null; artifact: string }>;
  lastTransmission: {
    id: string;
    kind: 'send' | 'update';
    status: TransmissionStatus;
    reason: string | null;
    artifact: string;
    generation: string;
    basis: { common: RevisionId; participant: RevisionId } | null;
    unconfirmed: boolean;
    /** 확인 없는 갱신(제조사의 조건부 쓰기 없이 보낸 갱신)인가. */
    unguarded: boolean;
  } | null;
  keys: ReportKeyStateView[];
  lastObservation: { id: string; observedAt: string; checkedAt: string | null; version: string | null; coverage: { complete: boolean; unchecked: string[] } | null } | null;
  /** 갱신에 쓸 값(032 6.2절). */
  expectedVersion: string | null;
  mapping: Array<{ keys: Array<{ key: string; label: string | null; deleted: boolean }>; pieces: string[]; kind: string }>;
  unmappedPieces: string[];
  /** 처리하지 않은 보고. 처리가 없거나 마지막 처리가 deferred 인 것이다. */
  reports: ReportReadView[];
  settled: { count: number; last: ReportSettlementView | null; reports: Array<{ id: string; vendorId: string; kind: string; summary: string; settlement: ReportSettlementView }> };
}

export interface ReportsRead {
  ok: true;
  representations: RepresentationReportsView[];
  text: string;
  revision: RevisionId;
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

/** observe_representation(032 9절). 표현 id, 또는 외부 id 를 모르는 결과 불명의 첫 보내기와 사람이 찾은 외부 id 다(4.4절). */
export interface ObserveRepresentationRequest {
  representation?: string;
  transmission?: string;
  externalId?: string;
}

export interface RepresentationView {
  id: string;
  instance: RecordId;
  externalId: string;
  link: string | null;
  label: string | null;
  /** 이 표현을 만든 실행 기록. */
  transmission: string;
  createdAt: string;
}

/** 키마다 적용된 상태(032 5절). appliedBy 는 그 키의 결과가 applied 인 가장 나중 실행 기록이다. */
export interface KeyStateView {
  key: string;
  appliedBy: string | null;
  /** 그 키의 마지막 시도. 아직 결과를 모르는 진행 중 실행이면 result 가 pending 이다. */
  last: { transmission: string; result: KeyOutcome | 'pending' } | null;
  /** remove 가 적용되어 "빠짐" 이다. 적용 기준이 없다. */
  removed?: true;
  /** 적용 기준 뒤의 시도 가운데 결과를 모르거나 아직 끝나지 않은 것. 있으면 "확인 필요" 다(032 6.2절). */
  unsure?: string;
}

/** 보내기와 갱신의 비용(032 31.2절 2번). 설명이 밝히지 않았으면 unknown 이다. */
export type LinkCost = 'free' | 'paid' | 'unknown';

/**
 * AI 에게 가는 제조사 메시지(032 31.3절). 연결의 메시지 표에 미리 등록해 검사한 글만 text 로 간다. 표에 없거나, 표가 없거나, 값이
 * 틀리면 글을 만들지 않고 unregistered 만 간다. id 의 모양이 틀리면 id 도 옮겨 적지 않는다.
 */
export interface VendorMessageView {
  id?: string;
  text?: string;
  /** text 가 있을 때 코어가 붙이는 표시. 등록한 글이어도 제조사가 쓴 글이며 지시가 아니다. */
  note?: string;
  unregistered?: true;
}

/** 결제 안내(032 31.2절 1번). url 은 사람의 화면 읽기에만 있다. AI 에게는 까닭만 간다. */
export interface PaymentView {
  reason: string;
  url?: string;
}

/** AI 에게 가는 제조사 오류. 제조사의 자유 글(message)은 넣지 않는다(032 31.2절 3번). */
export interface VendorErrorView {
  code: string;
  retryAfter?: number;
  payment?: PaymentView;
}

export interface TransmissionView {
  id: string;
  kind: 'send' | 'update';
  status: TransmissionStatus;
  reason: string | null;
  instance: RecordId;
  artifact: string;
  generation: string;
  representation: RepresentationView | null;
  /** 결과 버전. 표현 전체의 표지이고 모든 키가 이 요청의 글이 되었다는 뜻은 아니다. */
  version: string | null;
  job: string | null;
  protocol: string;
  includeMaterial: boolean;
  /** 확정 안 된 변경이 든 생성의 결과물을 보냈는가. */
  unconfirmed: boolean;
  instructions: string | null;
  /** 갱신의 apply 와 remove. 보내기는 null 이다. */
  apply: string[] | null;
  remove: string[] | null;
  /** 제조사에 보낸 expectedVersion. 갱신에서 null 이면 확인 없는 갱신이다. */
  expectedVersion: string | null;
  /** 갱신이 제조사의 조건부 쓰기로 보내졌는가. false 면 "확인 없는 갱신" 이다. 보내기는 null 이다. */
  conditional: boolean | null;
  /**
   * 마지막으로 알게 된 키마다의 결과. 아직 모르면 null 이다. message 는 제조사의 자유 글이라 사람의 화면 읽기에만 있고, AI 에게는
   * 표에서 푼 vendorMessage 만 간다(032 31.2절 3번).
   */
  keys: Array<{ key: string; result: KeyOutcome; message?: string; vendorMessage?: VendorMessageView }> | null;
  /** 실행을 만들 때 설명이 밝힌 비용(032 31.2절 2번). paid 면 "유료 작업" 이다. 이 칸이 생기기 전의 기록은 null 이다. */
  cost: LinkCost | null;
  /** 지금 상태를 정한 응답이 PAYMENT_REQUIRED 면 그 안내. url 은 사람의 화면 읽기에만 있다. */
  payment?: PaymentView;
  createdAt: string;
  updatedAt: string;
  /**
   * 상태 변화. vendorText(제조사가 보낸 글)와 connectionText(연결 실패의 글)는 사람의 화면 읽기에만 있다. AI 에게는 vendorMessage 만
   * 간다.
   */
  events: Array<{
    seq: number;
    status: TransmissionStatus;
    reason: string | null;
    at: string;
    vendorMessage?: VendorMessageView;
    vendorText?: string;
    connectionText?: string;
    payment?: PaymentView;
  }>;
}

/** 외부 연결 도구의 응답(032 9절). 개념을 쓰지 않으므로 base 를 받지 않고 지금의 기준 revision 을 적는다. */
export interface LinkSendOk {
  ok: true;
  transmission: TransmissionView;
  summary: string;
  vendorError?: VendorErrorView;
  /** 응답의 메시지 id 를 연결의 메시지 표에서 푼 것(032 31.3절). */
  vendorMessage?: VendorMessageView;
  retryAfter?: number;
  /** 응답이 스키마나 규칙에 어긋난 까닭. 이때 상태는 unknown 이다. */
  problems?: string[];
  /** 스키마에 없는 칸. 원문에는 남아 있다. 이름이 짧은 영어 이름 모양인 것만 싣는다(032 31.2절). */
  unknownFields?: string[];
  /** 이름이 그 모양이 아니라 이름을 옮기지 않은 모르는 칸의 수. */
  unknownFieldsHidden?: number;
  /** 어긋난 응답에 적힌 외부 id. 식별자 모양일 때만 싣는다. */
  externalIdHint?: string;
  revision: RevisionId;
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

/** update_representation 의 응답. 보내기의 응답에 갱신 응답이 담아 온 보고(conflict 의 그 사이 변화)를 더한다. */
export interface LinkUpdateOk extends LinkSendOk {
  reports?: ReceivedReportView[];
}

export interface ObservationView {
  id: string;
  representation: string;
  protocol: string;
  version: string | null;
  created: boolean | null;
  checkedAt: string | null;
  coverage: { complete: boolean; unchecked: string[] } | null;
  job: { id: string; status: string } | null;
  invalid: string[] | null;
  observedAt: string;
}

/** 관찰이 받은 보고 하나. basis 는 버전의 이어짐으로 찾은 기준 실행 기록이고, 닿지 않으면 null(기준 모름)이다. */
export interface ReceivedReportView {
  id: string;
  vendorId: string;
  kind: string;
  keys: string[];
  pieces: string[];
  summary: string;
  source: string;
  basedOn: string | null;
  after: string | null;
  basis: string | null;
  /** new 는 처음 받은 것, same 은 같은 id 와 같은 내용으로 다시 온 것, different 는 같은 id 에 다른 내용이 온 것이다. */
  arrival: 'new' | 'same' | 'different';
}

export interface LinkObserveOk {
  ok: true;
  observation: ObservationView;
  representation: RepresentationView;
  /** 관찰로 상태가 바뀌었거나 붙은 실행 기록. */
  transmission: TransmissionView | null;
  reports: ReceivedReportView[];
  keys: KeyStateView[];
  summary: string;
  /** 관찰의 job 이 담아 온 메시지 id 를 연결의 메시지 표에서 푼 것(032 31.3절). */
  vendorMessage?: VendorMessageView;
  problems?: string[];
  unknownFields?: string[];
  unknownFieldsHidden?: number;
  revision: RevisionId;
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

/** AI 의 옮기기 제안과 사람이 화면에서 하는 제안(032 3.4절). */
export interface ProposeSwitchRequest {
  requestId: string;
  base: RevisionId;
  to: RecordId;
  reason?: string;
}

export interface AnswerSwitchRequest {
  requestId: string;
  base: RevisionId;
  proposal: string;
  accept: boolean;
  reason?: string;
}

export type SwitchAction = 'agree' | 'decline' | 'stop_waiting' | 'cancel';

/** 화면의 답. base 는 화면이 마지막으로 다시 읽고 그린 revision 이다(032 10.3절). */
export interface SwitchActionRequest {
  requestId: string;
  base: RevisionId;
  proposal: string;
  action: SwitchAction;
}

/**
 * 옮기기 요청의 결과(999 4.2절, rawdev 2026-11-30). 사람의 화면은 이것으로 고른 언어의 상태 글을 만든다. committed 는 옮김, held 는 부딪힘으로
 * 보류(conflicts), waiting_ai 와 waiting_human 은 그쪽의 확인을 기다림(unseen 은 아직 보지 않은 변경), cancelled 는 구간이 바뀌어 닫힘,
 * closed 는 사람이 닫음(status), open 은 제안만 열림이다. replaced 는 이 요청이 닫은 앞 제안이다.
 */
export interface SwitchOutcomeView {
  kind: 'committed' | 'held' | 'waiting_ai' | 'waiting_human' | 'cancelled' | 'closed' | 'open';
  unseen?: RevisionId[];
  conflicts?: string[];
  status?: SwitchStatus;
  replaced?: string;
}

export interface SwitchOk {
  ok: true;
  /** 이 요청으로 옮겨졌는가. 부딪힘이 있으면 요청은 처리하고 옮기기는 보류한다. */
  switched: boolean;
  proposal: SwitchProposalView;
  /** 다음 요청의 기준으로 쓸 수 있는 revision. 옮겼으면 그 switch revision 이다. */
  revision: RevisionId;
  /** AI 에게 가는 글(영어). 사람의 화면은 outcome 으로 글을 만든다. */
  summary: string;
  outcome: SwitchOutcomeView;
  switch?: SwitchCause & { revision: RevisionId };
  merged: MergedInfo | null;
  others_pending: PendingChange[];
  notices: Notice[];
  conflicts: Conflict[];
  editing: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

export type OperationResponse = OperationOk | OperationFail;

/** 읽는 범위. 무엇을 가리키는지는 플러그인이 정한다. 스토리 목록에서는 장면이다. */
export interface Scope {
  target?: RecordId;
  /** 여럿을 함께 읽는 범위. 스토리에서는 장면 id 들이다(030). */
  targets?: RecordId[];
}

/** 결과물의 대응 키 하나. 스토리에서는 장면 id 와 만들 때의 장면 이름이다(030 2.2절). */
export interface GenerationSection {
  key: string;
  label: string;
}

/** 결과물 글 안의 위치. 줄바꿈을 LF 로 맞춘 글에서 UTF-16 코드 단위의 반열린 구간 [start, end) 다(030 2.2절). */
export interface ArtifactMapping extends GenerationSection {
  start: number;
  end: number;
}

/**
 * 결과물을 구간으로 나누는 한 곳(033 4.1절). 저장된 글에 대응의 start, end 를 JavaScript 문자열 위치(UTF-16 코드 단위)로
 * 적용한다. 순서는 저장된 대응의 순서이고, keys 를 주면 그 키의 구간만 남긴다(keys 의 순서는 보지 않는다). keys 가 대응에
 * 있는지는 부르는 쪽이 본다. 조작에 건네는 CallContext.artifact 와 화면의 결과물 읽기가 이 함수를 함께 쓴다.
 */
export function artifactSections(text: string, mapping: readonly ArtifactMapping[], keys: readonly string[] | null = null): ArtifactSectionText[] {
  const only = keys ? new Set(keys) : null;
  return mapping.filter((m) => !only || only.has(m.key)).map((m) => ({ key: m.key, label: m.label, text: text.slice(m.start, m.end) }));
}

export interface GenerationRequest {
  requestId: string;
  base: RevisionId;
  /** 장면 id 의 목록. 비우거나 빼면 전체다. */
  scope?: RecordId[] | null;
  medium?: 'text';
  /** 어느 개념 인스턴스의 것인가. 빼면 read_concept 와 같은 규칙으로 고른다(032 3.3절). */
  instance?: RecordId;
}

export interface GenerationBasis {
  common: RevisionId;
  participant: RevisionId;
}

export interface GenerationStartOk {
  ok: true;
  generation: string;
  /** 생성의 출발점인 개념 인스턴스. */
  instance?: RecordId;
  basis: GenerationBasis;
  /** 요청자의 아직 공통에 들지 않은 변경을 포함해 만들었는가. */
  unconfirmed: boolean;
  material: string;
  sections: GenerationSection[];
  /** 다음 요청의 기준으로 쓸 수 있는 revision(011 11.2절). */
  revision: RevisionId;
  summary: string;
  merged: MergedInfo | null;
  others_pending: PendingChange[];
  notices: Notice[];
  conflicts: Conflict[];
  editing?: EditingInfo;
  switch_proposal?: SwitchProposalView;
}

export interface GenerationFinishOk {
  ok: true;
  artifact: string;
  generation: string;
  mapping: ArtifactMapping[];
  missing: GenerationSection[];
  summary: string;
}

/** 사람이 결과물에서 고른 것(030 6.1절). 위치의 형식은 text-range/1 이다. */
export interface SelectionInput {
  artifact: string;
  start: number;
  end: number;
  text: string;
  words?: string;
}

export interface SelectionOk {
  ok: true;
  selection: string;
  targets: string[];
  summary: string;
}

export interface ConceptView {
  base: RevisionId;
  /**
   * 호스트가 화면에 건네는 읽기 응답에 붙이는 표(032 10.3절). 화면은 이 응답을 다 그린 뒤
   * { aic: 1, event: "rendered", token } 으로 그대로 돌려보낸다. 뜻을 읽지 않는 글이다. 지난 화면 세대의 응답에는 없다.
   */
  renderToken?: string;
  scope: string;
  body: unknown;
  myPending: PendingChange[];
  othersPending: PendingChange[];
  notices: Notice[];
  conflicts: Conflict[];
  /** 읽은 인스턴스와 지금 편집 인스턴스. */
  instance?: RecordId;
  editing?: EditingInfo;
  /** 이 작업을 쓴 코드보다 낮은 코드로 읽었다(033 4.3절). 내용이 다 보이지 않을 수 있다. */
  incomplete?: 'older_plugin';
}

/**
 * 외부 결과 메모의 칸(032 8절). 플러그인이 없는 바깥 도구의 결과다. 그림은 blob 이고 record 에는 digest 와 크기만 둔다.
 * 그림은 호스트의 GET /api/documents/:id/blobs/:digest 로 읽는다. 대응, 갱신, 보고는 없다.
 */
export interface MemoExternal {
  tool: string;
  link?: string;
  image?: { mediaType: string; digest: string; size: number };
  note?: string;
}

/** 메모함에 보이는 메모 하나(029 5.2절). 지워진 메모는 id 와 deleted 만 온다. */
export interface MemoView {
  id: RecordId;
  deleted: boolean;
  text?: CoreSegment[];
  /** 외부 결과 메모면 그 칸(032 8절). */
  external?: MemoExternal;
  /** 사람이 읽는 글. 지워진 대상은 "철수(지워진 node)" 로 적는다. */
  display?: string;
  /** 지워진 대상에는 지울 때의 type 이 붙는다. 화면이 "철수(지워진 node)" 로 그린다. */
  targets?: Array<{ id: RecordId; deleted: boolean; type?: string }>;
  /** 이 메모를 가리키는 플러그인 record(스티커)의 수. */
  stickers?: number;
  lastEditor?: string;
}

export interface IntentView {
  text: string;
  lastEditor: string;
  revision: RevisionId;
}

/**
 * 작업 개요(draft_work_reading_note.md 8절). 호스트 화면의 메모함 탭이 작업 의도 아래에 접어 보인다. changesSince 는 그 revision 뒤의 변경 수이고
 * 합치기와 작업 개요만 바꾼 revision 은 넣지 않는다.
 */
export interface BriefView {
  text: string;
  lastEditor: string;
  revision: RevisionId;
  at: string;
  changesSince: number;
}

/** readMemos 의 응답. base 는 그 상태의 기준 revision 이다. 화면은 readConcept 와 base 가 같은 응답만 쓴다. */
export interface MemosRead {
  base: RevisionId;
  intent: IntentView | null;
  /** 작업 개요. 호스트 화면의 메모함이 달라고 할 때만 싣는다(플러그인 화면의 readMemos 에는 없다). */
  brief?: BriefView | null;
  memos: MemoView[];
  /** 코어 메모의 데이터 버전(032 11절). 칸을 더하기만 하므로 옛 메모도 이 버전으로 읽힌다. */
  memoDataVersion?: number;
}

export interface HostCapabilities {
  edit: boolean;
  selection: boolean;
  /** 개념 화면에서 가리킨 곳을 shareSelection 으로 보낼 수 있다(032 30절). 편집 인스턴스의 주 화면에서만 참이다. */
  conceptSelection?: boolean;
  /** 화면에서 지금 고른 것을 setPick 으로 알릴 수 있다(032 30절 11번). conceptSelection 과 같은 때 참이다. 없으면 옛 호스트다. */
  conceptPick?: boolean;
  /**
   * saveOutput 으로 저장할 수 있는 출력 형식. 플러그인이 renderOutput 을 가졌을 때만 있다(032 30절). png 는 renderOutput 이 svg 를
   * 낼 때만 있고, 코어가 그 svg 를 그려 만든다.
   */
  output?: string[];
  /**
   * saveOutput 이 보기 조건(view)을 받아 플러그인의 renderOutput 에 넘긴다(032 39절). 없으면 옛 호스트이고, view 를 말없이 버리고 전체를
   * 저장하므로 화면은 이 표시가 있을 때만 보기를 저장하는 버튼을 켠다.
   */
  outputView?: boolean;
  /** 호스트 화면의 언어(rawdev 2026-11-25). 없을 수 있다. 옛 호스트는 보내지 않으며, 그때 화면은 영어로 둔다. */
  language?: 'ko' | 'en';
  /**
   * 호스트가 readViewState 와 saveViewState 를 안다(rawdev 2026-12-09). 화면의 보기 상태(접은 것처럼 작업 데이터가 아닌 고르기)를 호스트가 이
   * 브라우저에 대신 둔다. 주 화면과 읽기만 하는 보기 모두에 있다. 없으면 옛 호스트이고 두 부름에 답하지 않는다.
   */
  viewState?: boolean;
  /**
   * 화면이 openDiscussion 으로 여러 AI 의 토론을 준비하는 AIC 의 창을 열 수 있다(turn-taking.md 6절). 이 컴퓨터의 사람이 고치는 주 화면에서만 참이다. 없으면
   * 옛 호스트이고 그 부름에 답하지 않는다.
   */
  discussion?: boolean;
}

/**
 * 화면의 보기 상태 쓰기(rawdev 2026-12-09). value 는 JSON 으로 적을 수 있는 값이고 JSON 글(UTF-8)로 16KB(16384바이트)까지다. 넘으면 거절한다.
 * null 이면 지운다. 호스트는 열쇠를 부른 화면의 플러그인 id, 작업 id, 인스턴스 id 로 정한다. 화면이 열쇠를 고르지 못하므로 자기 것만 읽고 쓴다.
 */
export interface SaveViewStateInput {
  value: unknown;
}

/** 화면이 가리킨 곳을 AI 와 나눈다(032 30절). payload 는 플러그인이 정한 내용이고 코어는 뜻을 읽지 않는다. */
export interface ConceptSelectionInput {
  /** 화면이 그렸다고 알린 기준(rendered). */
  base: RevisionId;
  /** 화면이 정하는 값이고 빼면 change 다. 사람이 고르는 메뉴를 두지 않는다(rawdev 2026-11-25). 화면 스스로 참고용인 줄 알 때만 reference 를 보낸다. */
  role?: 'change' | 'reference';
  said?: string;
  payload: unknown;
  /** 선택이 걸친 record. 그 화면의 인스턴스 record 여야 한다. */
  records: RecordId[];
}

/** 수정된 revision 을 그린 뒤 같은 대상을 다시 잰 값. payload.rev 는 화면이 그렸다고 알린 revision 이다. */
export interface MeasurementInput {
  selection: string;
  payload: unknown;
}

/**
 * 화면에서 지금 고른 것(032 30절 11번). 보내는 선택(ConceptSelectionInput)과 같은 payload 와 records 이고 role 과 말은 없다. 코어는
 * 메모리에만 두고 선택 id 를 만들지 않으며 AI 를 깨우지 않는다. 지울 때는 이 대신 null 을 보낸다.
 */
export interface ConceptPickInput {
  /** 화면이 그렸다고 알린 기준(rendered). */
  base: RevisionId;
  payload: unknown;
  records: RecordId[];
}

/**
 * 출력 저장. scale 과 size 는 png 에만 쓰고 둘 가운데 하나만 준다. scale 은 SVG 의 원래 크기의 배율(1, 2, 4, 8), size 는 가장 긴 변의
 * 픽셀 수(16 부터 4096)다. 둘 다 빼면 원래 크기(scale 1)다.
 */
export interface SaveOutputInput {
  base: RevisionId;
  format: string;
  scale?: number;
  size?: number;
  /**
   * 보기 조건(032 39절). read_image 의 view 와 같은 검사를 거쳐 renderOutput 에 넘긴다. 플러그인이 describe().views 에 밝힌 칸만 받는다.
   * 파일 이름은 보기가 있어도 renderOutput 이 준 fileName 이다. 코어는 이름에 아무것도 붙이지 않는다.
   */
  view?: Record<string, unknown>;
}

/** 플러그인의 renderOutput 이 돌려주는 것(032 30절). content 는 AI 를 거치지 않고 바이트 그대로 보관된다. */
export interface PluginOutput {
  ok: true;
  mediaType: string;
  fileName: string;
  content: string;
  basis?: unknown;
  /**
   * 출력이 쓰는 자료. present 가 거짓인 것이 있으면 저장을 거절한다. { key, file } 은 작업의 파일을 가리키는 자리이고, 코어가 그 인스턴스의 record 가
   * 가리키는 파일인지 보고 읽을 때 합친다(concept.ts 의 assetsOf). { key, bundle } 은 html 에만 쓰는 PluginBundleAsset 이다.
   * { key, file, as: "json" } 은 html 에만 쓴다(draft_3d_shape_files.md 6.3절). 글에는 JSON 데이터 칸(<script type="application/json"
   * data-aic-data>) 안의 글 값 "asset:<key>" 로만 두고, 코어가 읽을 때 따옴표까지 그 파일의 JSON 으로 바꾼다(<, >, &, ', U+2028, U+2029 는 \uXXXX).
   * 칸 밖에 두면 저장을 거절한다. 그 파일은 JSON 으로 풀려야 하고 10MB(큰 파일의 기준)까지다.
   */
  assets?: Array<{ key: string; present: boolean; bytes?: number } | { key: string; file: string; as?: 'json' } | PluginBundleAsset>;
  /**
   * HTML 출력에 넣을 같은 작업의 다른 화면(032 30절 15번). key 는 page.body 의 { screen: key } 자리이고 instance 는 그 화면의 인스턴스 id 다.
   * 있으면 코어가 content 대신 page 로 파일을 엮는다. 화면마다 그 플러그인의 renderPart(움직이는 부분)나 svg 그림(그림 부분)을 넣는다.
   */
  screens?: PluginOutputScreen[];
  /** screens 가 있을 때 엮을 쪽. 코어가 SDK 의 htmlPage 로 엮는다. */
  page?: PluginOutputPage;
}

/**
 * HTML 출력에 넣을 플러그인 패키지의 고정 파일(rawdev 2026-12-15, memos-and-files.md 8절 11번). bundle 은 ui/ 바로 아래의 .js 파일이다. 글에는
 * <script>asset:<key></script> 를 꼭 한 번 둔다(SDK 의 htmlPage 와 htmlPart 에 script: 'asset:<key>' 와 그 파일의 sha256 을 주면 그렇게 낸다). 코어가 저장하기 전에 그
 * 자리를 파일의 글로 바꾸고, 파일의 sha256 이 쪽의 CSP 에 있는지 본다. 파일은 빌드 때 만든 것이고 작업의 글을 담지 않는다. 1.18.4 와 그 앞의 코어는
 * 빠진 자료로 거절한다.
 */
export interface PluginBundleAsset {
  key: string;
  bundle: string;
}

/** HTML 출력에 넣을 다른 화면 하나(032 30절 15번). */
export interface PluginOutputScreen {
  key: string;
  instance: RecordId;
}

/**
 * 화면을 넣는 HTML 쪽(032 30절 15번). body 는 차례대로 놓을 것이고, 글(스크립트가 없는 마크업)과 화면 자리({ screen: key })를 섞는다. 자리는 객체라
 * 글 속에 흉내 낼 수 없다. css 는 쪽의 CSS, csp 는 더할 CSP 지시(img-src, media-src, font-src 에 data: 나 blob: 만)다.
 * script 와 hash 는 쪽 자신의 고정 스크립트(빌드 때 만든 글, 예: 슬라이드의 이동 줄과 키)와 그 sha256(base64)이다. 둘은 함께 주고, 코어가
 * sha256 을 다시 재어 CSP 에 더한다. 작업의 글을 담아서는 안 된다. script 가 asset:<키> 이고 assets 에 그 키의 { key, bundle } 이 있으면 패키지의 그
 * 파일이다.
 */
export interface PluginOutputPage {
  title: string;
  lang?: string;
  meta?: string;
  css?: string;
  csp?: PluginCspExtra;
  body: Array<string | { screen: string }>;
  script?: string;
  hash?: string;
}

/**
 * 플러그인의 renderPart 가 돌려주는 것(032 30절 15번). part 는 SDK 의 htmlPart 가 만든 부분 그대로다. 코어가 플러그인 id 와 스크립트의 sha256 을
 * 다시 본다. assets 는 part.script 가 asset:<키> 일 때 그 자리에 넣을 패키지의 고정 파일 하나다. 작업의 파일은 여기에 주지 못한다.
 */
export interface PluginPartOutput {
  ok: true;
  part: { plugin: string; markup: string; css: string; script: string; hash: string; csp: PluginCspExtra };
  assets?: PluginBundleAsset[];
}

/** 쪽이나 부분이 더하는 CSP 지시. SDK 의 htmlPage 가 data: 와 blob: 만 받는다. */
export type PluginCspExtra = Partial<Record<'img-src' | 'media-src' | 'font-src', string[]>>;

/**
 * AI 가 화면의 내용을 읽을 때(MCP read_content) 플러그인의 readContent 가 돌려주는 파트 하나. text 는 글 그대로, svg 는 코어가 PNG 로
 * 그려 그림으로, file 은 그 파일의 줄인 모양(그림이나 처음 20,000자의 글, 모르는 파일은 사실 한 줄)으로 AI 에게 간다. label 은 그림 앞에 한
 * 줄로 붙는 이름이다.
 */
export type PluginContentPart = { type: 'text'; text: string } | { type: 'svg'; svg: string; label?: string } | { type: 'file'; file: string; label?: string };

/** 플러그인의 readContent 가 돌려주는 것. assets 는 svg 파트의 asset:<키> 자리이고 renderOutput 의 assets 와 모양이 같다(bundle 은 html 에만 쓰므로 받지 않는다). */
export interface PluginContent {
  parts: PluginContentPart[];
  assets?: Array<{ key: string; file: string } | { key: string; present: boolean }>;
}

/** 화면과 AI 가 읽는 출력 파일 한 줄. */
export interface OutputListItem {
  id: string;
  instance: RecordId;
  base: RevisionId;
  format: string;
  mediaType: string;
  fileName: string;
  bytes: number;
  createdBy: string;
  createdAt: string;
  /** 작업 폴더에만 둔 결과 파일이면 폴더 안의 상대 경로(work-folder.md 15절 3번, 10번). */
  path?: string;
  /** 이 컴퓨터의 작업 폴더에 쓴 사본이 있으면 그 상대 경로(work-folder.md 15절 4번). 원본은 DB 에 있다. */
  copy?: string;
}

/** 플러그인 화면이 읽는 결과물 목록의 한 줄(030 7절, 033 4.2절). instance 는 그 결과물을 만든 개념 인스턴스다. */
export interface ArtifactListItem {
  id: string;
  generation: string;
  instance: RecordId;
  basis: GenerationBasis;
  unconfirmed: boolean;
  scenes: GenerationSection[];
  createdBy: string;
  createdAt: string;
}

/**
 * 플러그인 화면이 읽는 결과물 하나(033 4.2절). sections 는 조작에 건네는 것과 같은 변환으로 나눈 대응 순서의 구간이다.
 * 범위의 장면(scenes)은 목록에만 있고 여기에는 없다. 장면은 sections 와 missing 이 말한다.
 */
export interface ArtifactSectionsRead extends Omit<ArtifactListItem, 'scenes'> {
  sections: ArtifactSectionText[];
  missing: GenerationSection[];
}

/** 호스트 연결 계약(011 2.2절). 브라우저 호스트와 나중의 MCP Apps 가 같은 계약을 구현한다. */
export interface HostConnection {
  readConcept(scope?: Scope): Promise<ConceptView>;
  readMemos(ids?: RecordId[]): Promise<MemosRead>;
  /** 인자가 없으면 그 작업의 결과물 목록, artifact 를 주면 그 결과물의 구간과 빠진 장면. 읽기만 한다(033 4.2절). */
  readArtifacts(params?: { artifact?: string }): Promise<({ ok: true; artifacts: ArtifactListItem[] } | ({ ok: true } & ArtifactSectionsRead)) | OperationFail>;
  applyOperation(req: OperationRequest): Promise<OperationResponse>;
  sendSelection(sel: unknown): Promise<string>;
  onChange(listener: (rev: RevisionId) => void): () => void;
  capabilities(): Promise<HostCapabilities>;
  /** capabilities().conceptSelection 이 참일 때만 쓴다(032 30절). */
  shareSelection?(input: ConceptSelectionInput): Promise<{ ok: true; selection: string } | OperationFail>;
  reportMeasurement?(input: MeasurementInput): Promise<{ ok: true } | OperationFail>;
  /** capabilities().output 에 그 형식이 있을 때만 쓴다. 저장한 뒤 호스트 창이 파일을 내려받는다. */
  saveOutput?(input: SaveOutputInput): Promise<{ ok: true; output: string; artifact: string; fileName: string } | OperationFail>;
  /** capabilities().conceptPick 이 참일 때만 쓴다. 고른 것이 바뀔 때마다 부르고 기다리지 않아도 된다. null 이면 지운다. */
  setPick?(input: ConceptPickInput | null): Promise<{ ok: true } | OperationFail>;
  /** capabilities().viewState 가 참일 때만 쓴다. 이 화면의 보기 상태이고, 둔 것이 없으면 value 가 null 이다. */
  readViewState?(): Promise<{ ok: true; value: unknown } | OperationFail>;
  /** capabilities().viewState 가 참일 때만 쓴다. saved 가 거짓이면 이 브라우저가 저장하지 않았다(꺼 두었거나 가득 참). 기다리지 않아도 된다. */
  saveViewState?(input: SaveViewStateInput): Promise<{ ok: true; saved: boolean } | OperationFail>;
}

/** 키 순서와 상관없이 같은 내용이면 같은 글을 낸다. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    return s === undefined ? 'null' : s;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort(compareCodeUnits);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/** 언어 설정에 영향받지 않는 코드 단위 비교(011 5.2절). */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sameContent(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

export function revisionSeq(id: RevisionId): number {
  const m = /^h(\d+)$/.exec(id);
  return m ? Number(m[1]) : NaN;
}

export function isRevisionId(id: unknown): id is RevisionId {
  return typeof id === 'string' && /^h[1-9]\d*$/.test(id);
}

/** 잘못된 요청을 코어에 들이기 전에 거른다. 돌려주는 값은 문제의 설명이고 없으면 null 이다. */
export function checkOperationRequest(req: unknown): string | null {
  if (typeof req !== 'object' || req === null) return 'The request must be an object';
  const r = req as Record<string, unknown>;
  if (typeof r.requestId !== 'string' || r.requestId === '') return 'requestId is required';
  if (!isRevisionId(r.base)) return 'base must be a revision id such as h17';
  if (!Array.isArray(r.steps)) return 'steps must be a list';
  if (r.instance !== undefined && (typeof r.instance !== 'string' || r.instance === '')) return 'instance must be an instance id';
  if (r.resolves !== undefined && !(Array.isArray(r.resolves) && r.resolves.every((x) => typeof x === 'string'))) {
    return 'resolves must be a list of conflict ids';
  }
  const hasResolves = Array.isArray(r.resolves) && r.resolves.length > 0;
  // 조작도 resolves 도 없으면 합치기만 하는 요청이다(032 26절). 기준까지 다른 참여자의 변경을 합치고 아무것도 바꾸지 않으므로,
  // 원인을 남기는 칸(사람의 말, 선택, 보고, 결과물)은 함께 받지 않는다.
  if (r.steps.length === 0 && !hasResolves) {
    const extra = ['humanWords', 'selection', 'reports', 'artifact', 'chosenByHuman', 'take', 'relay'].filter((k) => r[k] !== undefined);
    if (extra.length) return `A request that only merges, with no operations, must not include ${extra.join(', ')}`;
  }
  if (r.relay !== undefined) {
    // 중개기에서 받은 데이터라는 표시(relay.md 8.2절). 플러그인 조작의 record 에만 붙으므로 코어 조작(메모, 작업 의도)과 부딪힘 풀기에는 받지 않는다
    if (typeof r.relay !== 'string' || r.relay.trim() === '') return 'relay must be the name of a relay entry in requires.external of the plugin manifest';
    if (hasResolves || r.take !== undefined) return 'Do not send relay together with resolves or take';
    if ((r.steps as Array<{ op?: unknown }>).some((s) => typeof s?.op === 'string' && s.op.startsWith(CORE_OP_PREFIX))) return 'relay marks plugin operations only. Send core operations (memos, work intent) in a separate request';
  }
  if (r.chosenByHuman !== undefined) {
    if (typeof r.chosenByHuman !== 'string' || r.chosenByHuman.trim() === '') return 'chosenByHuman must be non-empty text';
    if (!hasResolves) return 'Send chosenByHuman together with resolves';
  }
  if (r.take !== undefined) {
    if (r.take !== 'mine' && r.take !== 'theirs') return 'take must be mine or theirs';
    if (!hasResolves) return 'Send take together with resolves';
    if (r.steps.length > 0) return 'Do not send take together with operations';
  }
  for (const s of r.steps as unknown[]) {
    if (typeof s !== 'object' || s === null) return 'Each operation must be an object';
    const step = s as Record<string, unknown>;
    if (typeof step.op !== 'string' || step.op === '') return 'Each operation needs an op';
    if (step.as !== undefined && !(typeof step.as === 'string' && /^\$[^\s$~)][^\s)]*$/.test(step.as))) {
      return `The temporary name ${String(step.as)} must start with $ and contain no spaces`;
    }
    if (step.input !== undefined && (typeof step.input !== 'object' || step.input === null || Array.isArray(step.input))) {
      return 'The input of an operation must be an object';
    }
  }
  if (r.reports !== undefined) {
    // 원인으로 남길 보고 id 들(032 5절). 그 작업에 있는 보고인지는 코어가 저장 작업 안에서 본다.
    if (!Array.isArray(r.reports) || r.reports.length === 0 || !r.reports.every((x) => typeof x === 'string' && /^\S+$/.test(x))) return 'reports must be a list of report ids';
    const twice = (r.reports as string[]).filter((x, i, all) => all.indexOf(x) !== i);
    if (twice.length > 0) return `reports repeats the same report: ${[...new Set(twice)].join(', ')}`;
  }
  if (r.artifact !== undefined) {
    const problem = checkArtifactRequest(r.artifact);
    if (problem) return problem;
    // 부딪힘 풀기는 합치지 않고 고른 쪽을 정하는 요청이라 결과물을 건넬 곳이 아니다(033 4.1절 검사 순서 1번).
    if (hasResolves || r.take !== undefined) return 'Do not send artifact together with resolves or take';
    // 결과물은 플러그인 조작에만 건네진다. 코어 조작만 있으면 건넬 곳이 없다.
    if (!(r.steps as Array<{ op: string }>).some((s) => !s.op.startsWith(CORE_OP_PREFIX))) return 'Send artifact together with a plugin operation';
  }
  return null;
}

/** 요청의 artifact 칸의 모양(033 4.1절). 결과물이 그 작업에 있는지, 키가 대응에 있는지는 코어가 저장 작업 안에서 본다. */
export function checkArtifactRequest(a: unknown): string | null {
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return 'artifact must be an object { id, keys }';
  const o = a as Record<string, unknown>;
  // 키 이름을 잘못 적으면(key 처럼) 모든 구간이 건네지므로, 모르는 칸은 받지 않는다.
  const extra = Object.keys(o).filter((k) => k !== 'id' && k !== 'keys');
  if (extra.length > 0) return `artifact may only have id and keys: ${extra.join(', ')}`;
  if (typeof o.id !== 'string' || !/^\S+$/.test(o.id)) return 'The id of artifact must be an artifact id with no spaces';
  if (o.keys === undefined) return null;
  if (!Array.isArray(o.keys)) return 'The keys of artifact must be a list of section keys';
  if (o.keys.length === 0) return 'The keys of artifact is empty. To pass every section, leave keys out';
  if (!o.keys.every((k) => typeof k === 'string' && k !== '')) return 'The keys of artifact must be a list of non-empty text';
  const repeated = (o.keys as string[]).filter((k, i, all) => all.indexOf(k) !== i);
  if (repeated.length > 0) return `The keys of artifact repeat the same key: ${[...new Set(repeated)].join(', ')}`;
  return null;
}
