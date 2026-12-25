// 저장 인터페이스(032 2.2절). 다른 모듈은 SQL 을 쓰지 않고 이 인터페이스만 쓴다. DSN 하나로 연다.
import type { Readable } from 'node:stream';
import type { ContentRef, RecordId, RevisionId, ParticipantId, Notice, Conflict, SwitchMode, SwitchStatus, KeyOutcome, LinkCost, TransmissionStatus, VendorMessageView } from '@aic/protocol';
import type { CacheOptions } from './cache.ts';
import type { StoredPlace } from '../registry/place.ts';

export const COMMON = '';

export interface ChangeRow {
  record: RecordId;
  type: string;
  owner: RecordId | null;
  before: unknown | null;
  after: unknown | null;
  position?: { refs?: Record<string, RecordId>; moved?: boolean } | null;
  sourceRevision?: RevisionId | null;
}

export interface RevisionRow {
  id: RevisionId;
  seq: number;
  branch: string; // COMMON 이면 공통 history
  // switch 는 바뀐 record 가 없는 제어 기록이다. 합치기와 restore 가 다시 실행하지 않는다(032 3.3절).
  // undo, redo 는 사람이 이미 공통에 든 자기 변경을 되돌리고 다시 한 것이다. withdraw, reinstate 는 바뀐 record 가 없는 사람의 표시로,
  // 아직 공통에 들지 않은 그 사람의 revision 하나를 거두거나 되돌려 넣는다(032 42.2절, history.ts 의 liveRevisions).
  // file 은 바뀐 record 가 없는 공통 revision 으로, 사람이 작업 폴더에서 바뀐 파일을 [AIC 에 반영] 으로 받아들인 것이다(work-folder.md 5절 3번).
  // question 은 질문함의 질문과 답을 공통에 바로 넣은 것이다(questions.md 2절 6번). talk 는 끝난 토론의 기록이다(turn-taking.md).
  kind: 'init' | 'op' | 'merge' | 'correction' | 'restore' | 'instance' | 'switch' | 'undo' | 'redo' | 'withdraw' | 'reinstate' | 'file' | 'question' | 'talk';
  parents: RevisionId[];
  participant: ParticipantId | null;
  tool: unknown;
  requestId: string | null;
  cause: unknown;
  summary: string;
  createdAt: string;
}

/**
 * revision 의 차례, 갈래, 종류, 참여자만. 원인(cause)과 요약은 클 수 있어(AI 의 조작 전체가 원인에 든다) 이것만 필요할 때는
 * revisionInfo 로 읽는다. 서버 DB 에서는 받는 바이트가 그대로 비용이다(032 2.2절).
 */
export type RevisionInfo = Pick<RevisionRow, 'id' | 'seq' | 'branch' | 'kind' | 'participant'>;

/** 변경이 붙은 revision. 여러 revision 을 한 번에 읽는 revisionsWithChanges 가 돌려준다. */
export type RevisionWithChanges = RevisionRow & { changes: ChangeRow[] };

/**
 * revision 의 짧은 모양(branchOutline). cause 는 되돌리기의 종류(undo, redo, withdraw, reinstate)일 때만 있고 나머지는 null 이다. owners 는
 * 그 revision 의 변경이 가진 owner 를 처음 나온 차례로 겹치지 않게 적은 것이다(코어 record 는 null).
 */
export interface RevisionOutline {
  id: RevisionId;
  seq: number;
  kind: RevisionRow['kind'];
  cause: unknown;
  owners: Array<RecordId | null>;
}

/** (revision, record) 쌍을 맵의 키로. changeSources, refsFromRecordsAt 의 결과를 이 키로 찾는다. */
export function pairKey(revision: RevisionId, record: RecordId): string {
  return `${revision}\u0000${record}`;
}

export interface StoredRecord {
  id: RecordId;
  type: string;
  owner: RecordId | null;
  content: unknown;
  rev: RevisionId;
}

export interface BranchRow {
  participant: string;
  forkedFrom: RevisionId;
  end: RevisionId;
  lastApplied: RevisionId;
}

export interface OverlayRow {
  id: RecordId;
  type: string;
  owner: RecordId | null;
  content: unknown | null;
  rev: RevisionId;
}

export interface GenerationRow {
  id: string;
  commonRev: RevisionId;
  participantRev: RevisionId;
  unconfirmed: boolean;
  scope: string[] | null;
  /** closed 는 화면을 지우면서 닫은 끝나지 않은 생성이다. 다시 열지 않고 finish_generation 을 거절한다(032 41.9절). */
  status: 'open' | 'done' | 'closed';
  participant: ParticipantId;
  requestId: string;
  medium: string;
  /** 재료 글의 digest. 글은 blobs 에 있다. */
  material: string;
  /** 재료 글에서 출처 표시(마지막으로 쓴 참여자, revision)를 뺀 글의 digest. 만든 뒤 재료가 바뀌었는지 이것으로 견준다(030 6.5절). */
  materialKey: string | null;
  /** begin 때 받은 키, 이름, 순서와 그 키 자신의 내용(030 2.1절, 6.5절). */
  sections: Array<{ key: string; label: string; content: string }>;
  /** 들어온 본문(줄바꿈만 LF 로 맞춘 원문)의 digest. 재전송을 가린다. */
  bodyDigest: string | null;
  artifact: string | null;
  createdAt: string;
  /** 생성의 출발점인 개념 인스턴스. B 단계 앞의 생성은 비어 있고, 그때는 작업을 만들 때의 인스턴스다. */
  instance: RecordId | null;
}

/** 옮기기 제안(032 5절). 개념이 아니라 진행 기록이므로 revision 을 만들지 않는다. commit 만 switch revision 으로 남는다. */
export interface SwitchProposalRow {
  id: string;
  from: RecordId;
  to: RecordId;
  proposedBy: ParticipantId;
  reason: string | null;
  base: RevisionId;
  /** 만들 때의 마지막 switch revision. 없으면 null 이다. */
  switchRevision: RevisionId | null;
  status: SwitchStatus;
  aiAnswer: { participant: ParticipantId; accept: boolean; reason: string | null; base: RevisionId; at: string } | null;
  /** 사람이 마지막으로 확인한 화면의 기준. 사람의 제안이나 [옮기기], [그만 기다리기] 가 적는다. */
  humanAnswer: { participant: ParticipantId; base: RevisionId; at: string } | null;
  /** 부딪힘으로 보류한 commit 의 방식. 다시 누를 때 같은 방식으로 한다. */
  heldMode: SwitchMode | null;
  commitRevision: RevisionId | null;
  createdAt: string;
  closedAt: string | null;
}

/** 그 요청에서 참여자가 한 일. 결과(닫힘, 다시 기다림, 보류, commit)는 줄의 상태로 드러난다. */
export type SwitchProposalAction = 'propose' | 'replace' | 'answer' | 'agree' | 'stop_waiting' | 'decline' | 'cancel';

/** 제안의 줄을 고친 까닭. 누가 무엇을 했는지와, 기다리게 한 revision 들이다. */
export interface SwitchProposalEvent {
  action: SwitchProposalAction;
  participant: ParticipantId;
  at: string;
  unseen?: RevisionId[];
}

/** 제안의 과정 한 줄(032 5절). 쌓기만 하고 고치지 않는다. 그때의 상태와 답을 그대로 담는다. */
export interface SwitchProposalEventRow extends SwitchProposalEvent {
  proposal: string;
  seq: number;
  status: SwitchStatus;
  aiAnswer: SwitchProposalRow['aiAnswer'];
  humanAnswer: SwitchProposalRow['humanAnswer'];
  heldMode: SwitchMode | null;
  commitRevision: RevisionId | null;
  unseen: RevisionId[];
}

export type { KeyOutcome, TransmissionStatus };

/** 키 하나의 결과(032 5절 "키마다 적용된 상태"). */
export interface KeyOutcomeRow {
  key: string;
  result: KeyOutcome;
  /** 제조사의 자유 글. 기록과 사람의 화면에만 둔다(032 31.2절 3번). */
  message?: string;
  /** 제조사가 보낸 메시지 id 를 그때의 메시지 표로 푼 것. AI 에게는 이것만 간다(032 31.3절). */
  vendorMessage?: VendorMessageView;
}

/** 외부 설명(032 5절 link_descriptions). 다시 읽으면 줄이 더해지고, 마지막 줄이 지금 설명이다. */
export interface LinkDescriptionRow {
  id: string;
  instance: RecordId;
  /** 고른 프로토콜 버전. 겹치는 버전이 없어 UNSUPPORTED_PROTOCOL 을 받았으면 null 이다(032 11절). */
  protocol: string | null;
  toolName: string | null;
  toolVersion: string | null;
  /** 받은 원문(알려진 비밀값을 지운 것)의 blob digest. */
  raw: string;
  receivedAt: string;
  /** 이 설명을 읽은 호출의 연결 지문(connectionBinding). 마이그레이션 5 전의 줄은 null 이다. */
  binding: string | null;
}

/** 외부 표현(032 5절 representations). */
export interface RepresentationRow {
  id: string;
  instance: RecordId;
  externalId: string;
  link: string | null;
  /** AI 가 붙인 이름("수채화" 같은 것). */
  label: string | null;
  /** 이 표현을 만든 실행 기록. */
  transmission: string;
  createdAt: string;
  /** 이 표현을 만든 호출의 연결 지문. 관찰은 지문이 같은 연결로만 한다. 마이그레이션 5 전의 줄은 null 이다. */
  binding: string | null;
}

/**
 * 실행 기록(032 4.3절, 5절 transmissions). 줄은 지금 상태이고 고칠 때마다 transmission_events 에 한 줄을 더한다.
 * 저장 작업 A 가 requested 로 만들고, 제조사에 보낼 요청은 그때 고정한다.
 */
export interface TransmissionRow {
  id: string;
  instance: RecordId;
  /** 첫 보내기에서는 응답 뒤에 채운다. */
  representation: string | null;
  kind: 'send' | 'update';
  artifact: string;
  generation: string;
  /** 꾸러미의 blob digest. */
  bundle: string;
  format: string;
  includeMaterial: boolean;
  instructions: string | null;
  /** AI 가 붙인 표현의 이름. 첫 보내기가 표현을 만들 때 쓴다. */
  label: string | null;
  unconfirmed: boolean;
  participant: ParticipantId;
  aiRequestId: string;
  aiRequestHash: string;
  vendorRequestId: string;
  /** 제조사에 보낼 요청 전체의 blob digest. 다시 보낼 때 이것을 그대로 보낸다. */
  vendorRequest: string;
  protocol: string;
  /** 보내기는 null 이다. 보내기의 키는 꾸러미의 모든 키다. */
  apply: string[] | null;
  remove: string[] | null;
  /** null 은 확인 없는 갱신이거나 보내기다. */
  expectedVersion: string | null;
  /** 조건부 적용이 지원됐는가. 갱신에만 있다. */
  conditional: boolean | null;
  status: TransmissionStatus;
  reason: string | null;
  resultVersion: string | null;
  job: string | null;
  /** 마지막으로 받은 응답 원문(알려진 비밀값을 지운 것)의 blob digest. */
  response: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * 저장 작업 A 앞에서 읽은 연결 정의와 인증 정보의 지문(connectionBinding). 그 호출은 이 연결로 간다. 다시 보내기와 표현 없는 첫 관찰은
   * 지금 연결의 지문이 이것과 같을 때만 한다(같은 요청을 가려 주는 약속은 계정 하나 안에서만 통한다). 마이그레이션 5 전의 줄은 null 이다.
   */
  binding: string | null;
}

/** 사건의 세부. 같은 요청 id 로 다시 왔을 때 저장한 응답을 그대로 돌려주기 위해 남긴다. */
export interface TransmissionDetail {
  /** 응답이 스키마나 규칙에 어긋난 까닭. */
  problems?: string[];
  /** 제조사의 오류 모양. message 와 payment.url 은 기록과 사람의 화면에만 둔다(032 31.2절). */
  vendorError?: {
    code: string;
    message: string;
    retryAfter?: number;
    messageId?: string;
    messageValues?: Record<string, unknown>;
    payment?: { reason: string; url?: string };
  };
  /** 제조사 성공 모양과 관찰 job 의 message. AI 에게 가지 않는다. 알려진 비밀값은 지운 뒤 남긴다. */
  message?: string;
  /** 연결이나 시간 한도의 글. HTTP 응답 몸이 섞일 수 있어 AI 에게 가지 않는다. 알려진 비밀값은 지운 뒤 남긴다. */
  transport?: string;
  /** 코어가 쓴 글(연결 정의 없음, 코어가 멈춤, 관찰의 대조 같은 것). AI 에게 보여도 된다. */
  note?: string;
  /** 이 응답의 메시지 id(오류, 성공, job)를 그때의 메시지 표로 푼 것(032 31.3절). */
  vendorMessage?: VendorMessageView;
  /** 메시지 id 를 풀 때 쓴 표의 버전과 지문(파일 바이트의 sha256). 표가 없었으면 null 이고, 검사를 통과하지 못한 표는 version 이 null 이다. */
  messageTable?: { version: string | null; sha256: string | null } | null;
  /** 실행을 만들 때 설명이 밝힌 비용(032 31.2절 2번). requested 사건에 남긴다. */
  cost?: LinkCost;
  /** 스키마에 없는 칸의 자리. 이름이 짧은 영어 이름 모양인 것만 둔다(032 31.2절). */
  unknownFields?: string[];
  /** 이름이 그 모양이 아니라 자리를 옮기지 않은 모르는 칸의 수. 원문에는 모두 있다. */
  unknownFieldsHidden?: number;
  /** 어긋난 응답에서 읽은 외부 id. 믿지 않으므로 표현을 만들지 않고 알리기만 한다. */
  externalIdHint?: string;
  /** 끝난 상태라 받아들이지 않은 늦은 소식의 상태. */
  ignored?: string;
  /** 이 사건을 일으킨 응답 원문의 blob digest. 받아들이지 않은 늦은 소식도 원문은 남긴다. */
  response?: string;
  /**
   * 표현 없는 첫 관찰에 붙이려던 외부 id. 응답이 어긋나 표현을 만들지 않았지만 원문과 까닭은 이 사건에 남긴다(Sol C 리뷰 F3).
   * 상태는 바꾸지 않으므로 보내기의 응답 세부로 쓰지 않는다.
   */
  observeAttempt?: string;
  /** 갱신 응답(conflict 의 그 사이 변화 같은 것)이 담아 온 보고와 그 도착 모양. 같은 요청 id 로 다시 오면 이것으로 응답을 다시 만든다. */
  reports?: Array<{ id: string; arrival: 'new' | 'same' | 'different' }>;
  /** 이 응답이 표현의 형태(pieces 와 mapping, 빈 것 포함)를 알려 주었다. read_reports 가 가장 나중 형태의 출처를 고를 때 쓴다(Sol D 리뷰 F4). */
  shape?: boolean;
}

/** 실행 기록의 과정 한 줄. 쌓기만 한다. 지금 상태는 마지막 줄이다. */
export interface TransmissionEvent {
  reason: string | null;
  /** 키마다의 결과. 아직 모르면 null 이다. */
  results: KeyOutcomeRow[] | null;
  /** 이 사건에서 알게 된 결과 버전. */
  version: string | null;
  /** 작업 안의 외부 연결 기록의 차례. 같은 버전 글자를 언제 알았는지 견줄 때 쓴다. */
  ord: number;
  at: string;
  detail?: TransmissionDetail | null;
}

export interface TransmissionEventRow extends TransmissionEvent {
  transmission: string;
  seq: number;
  status: TransmissionStatus;
}

/** 관찰(032 5절 observations). 관찰은 외부를 바꾸지 않으므로 앞의 기록 없이 응답을 저장 작업 하나로 남긴다. */
export interface ObservationRow {
  id: string;
  representation: string;
  protocol: string;
  /** 확인된 버전. 아직 만들지 않은 표현(created: false)이나 어긋난 응답이면 null 이다. */
  version: string | null;
  created: boolean | null;
  /** 서버가 적은 확인한 때. */
  checkedAt: string | null;
  coverage: { complete: boolean; unchecked: string[] } | null;
  job: string | null;
  jobStatus: string | null;
  /** 어긋난 응답이면 그 까닭. 이때 버전, 대응, 보고를 믿지 않고 원문만 남긴다. */
  invalid: string[] | null;
  /** 받은 원문(알려진 비밀값을 지운 것)의 blob digest. */
  response: string;
  ord: number;
  observedAt: string;
}

/** 외부 표현의 대응(032 5절 link_mappings). 출처는 실행 기록(tr)이나 관찰(ob)이다. */
export interface LinkMappingRow {
  source: string;
  seq: number;
  keys: string[];
  pieces: string[];
  kind: string;
}

/** 조각(032 5절 link_pieces). 대응이 없는 조각(unmapped)과 표현되지 않은 키(missing_key)도 여기에 표시한다. */
export interface LinkPieceRow {
  source: string;
  seq: number;
  kind: 'piece' | 'unmapped' | 'missing_key';
  piece: string | null;
  key: string | null;
  label: string | null;
  link: string | null;
}

/** 제조사의 보고(032 5절 reports). 표현과 제조사 보고 id 로 한 번만 들어온다. */
export interface ReportRow {
  id: string;
  representation: string;
  vendorId: string;
  /** 처음 받은 곳. 관찰(ob)이나 갱신의 conflict 응답(tr)이다. */
  firstSource: string;
  kind: string;
  pieces: string[];
  keys: string[];
  basedOn: string | null;
  after: string | null;
  /** 버전의 이어짐으로 찾은 기준 실행 기록. 닿지 않으면 null 이고 "기준 모름" 이다. */
  basis: string | null;
  source: string;
  by: string | null;
  at: string | null;
  summary: string;
  /** 보고의 content(글과 링크)의 blob digest. */
  content: string | null;
  /** 처음 받은 보고 전체(canonical JSON)의 blob digest. 같은 내용인지 이것으로 견준다. */
  raw: string;
  /** 같은 id 로 다른 내용이 온 원문의 digest. 처음 것은 덮지 않는다. */
  conflicting: string[];
  ord: number;
  receivedAt: string;
}

/**
 * 보고의 처리(032 5절 report_settlements, 7절). 쌓기만 하고 그 보고의 마지막 줄이 지금 처리다. 같은 참여자의 같은 요청 id 는
 * 한 번만 들어오고, 다시 오면 그 줄들로 응답을 다시 만든다.
 */
export interface ReportSettlementRow {
  report: string;
  /** 그 보고 안의 차례. 1 부터다. */
  seq: number;
  outcome: 'applied' | 'deferred' | 'ignored';
  reason: string;
  /** 이어진 revision 들. applied 에만 있다. */
  revisions: RevisionId[];
  /** 이어진 생성. applied 에만 있다. */
  generation: string | null;
  participant: ParticipantId;
  requestId: string;
  requestHash: string;
  /** 작업 안의 외부 연결 기록의 차례. 보고를 넘어 마지막 처리를 고를 때 쓴다. */
  ord: number;
  at: string;
}

export interface ArtifactRow {
  id: string;
  medium: string;
  digest: string;
  generation: string;
  scope: string[] | null;
  mapping: Array<{ key: string; label: string; start: number; end: number }>;
  missing: Array<{ key: string; label: string }>;
  createdBy: ParticipantId;
  createdAt: string;
}

export interface SelectionRow {
  id: string;
  participant: ParticipantId;
  artifact: string;
  position: { format: 'text-range/1'; start: number; end: number };
  targets: string[];
  words: string | null;
  text: string;
  createdAt: string;
  current: boolean;
}

/**
 * 개념 화면에서 가리킨 곳(032 30절, html-design.md 3절). 글 결과물의 선택(SelectionRow)과 같은 id 계열(sel)이고, 참여자의 지금
 * 선택은 두 표를 합쳐 하나다. payload 는 플러그인이 정한 내용이라 코어는 뜻을 읽지 않고 보관하고 넘긴다. redrawn 은 수정된
 * revision 을 그린 뒤 화면이 다시 잰 값으로, 가장 최근 것 하나만 둔다.
 */
export interface ConceptSelectionRow {
  id: string;
  participant: ParticipantId;
  instance: RecordId;
  base: RevisionId;
  role: 'change' | 'reference';
  said: string | null;
  records: RecordId[];
  payload: unknown;
  redrawn: unknown | null;
  redrawnAt: string | null;
  createdAt: string;
  current: boolean;
}

/**
 * 플러그인이 직접 만든 출력 파일(032 30절, html-design.md 5절). AI 가 다시 쓰지 않고 플러그인의 renderOutput 이 낸 글을 바이트
 * 그대로 보관한다. 생성(generation)으로 만든 글 결과물과는 다른 표다. 글 결과물의 대응, 선택, 외부 보내기는 생성을 전제로 한다.
 */
export interface OutputRow {
  id: string;
  instance: RecordId;
  base: RevisionId;
  format: string;
  mediaType: string;
  fileName: string;
  digest: string;
  bytes: number;
  basis: unknown;
  createdBy: ParticipantId;
  createdAt: string;
  /**
   * 출력 글의 asset:<키> 가 가리키는 작업의 파일(마이그레이션 9). 글에는 파일 바이트가 없고, 출력 파일을 읽을 때(내려받기, 묶음의 outputs/)
   * 코어가 그 자리에 원본의 data: 주소를 넣는다. 파일을 가리키지 않는 출력과 옛 출력은 칸이 없다.
   */
  assets?: OutputFileAsset[];
  /**
   * 작업 폴더에 쓴 결과 파일이면 폴더 안의 상대 경로(aic-outputs/ 아래, / 로 나눔, 마이그레이션 12, work-folder.md 4절 3번). 이때 digest 와 bytes 는
   * 폴더에 쓴 파일의 것이고 그 바이트는 DB 에 없다. 없으면 지금처럼 digest 가 가리키는 blob 이 파일이다.
   */
  path?: string;
  /** 폴더에 쓴 결과 파일을 기록으로 다시 만들 것. text 는 플러그인이 낸 글(svg, html)의 blob digest 이고 png 는 그린 크기다. */
  remake?: OutputRemake;
  /** 결과 파일을 쓸 때 작업 폴더가 git 저장소였으면 그때의 커밋 id(work-folder.md 8절 2번). */
  vcsCommit?: string;
  /**
   * DB 의 결과물을 작업 폴더의 aic-outputs/ 에 쓴 사본(마이그레이션 13, work-folder.md 15절 4번, 5번). 컴퓨터마다 하나다. 원본은 digest 의 blob 이고
   * 사본은 사람이 파일로 갖고 싶어서 쓴 것이다. 사본이 없어지거나 바뀌면 그 컴퓨터의 코어가 띠로 알리고 DB 에서 다시 쓸 수 있다. 없으면 칸이 없다.
   */
  copies?: OutputCopy[];
}

/**
 * 결과물의 사본 하나(OutputRow.copies). computer 는 쓴 컴퓨터의 id(folder.ts 의 computerId)이고 그 컴퓨터의 코어만 이 사본을 지켜본다(작업 폴더는
 * 컴퓨터마다다). path 는 작업 폴더 안의 상대 경로, digest 와 bytes 는 쓴 파일의 것, at 은 쓴 때, commit 은 그때의 git 커밋 id 다.
 */
export interface OutputCopy {
  computer: string;
  path: string;
  digest: string;
  bytes: number;
  at: string;
  commit?: string;
}

/**
 * 폴더에 쓴 결과 파일을 다시 만들 것(OutputRow.remake). text 는 저장한 글(플러그인의 renderOutput 이 낸 글에 패키지의 고정 파일을 넣은 것이나 화면을 넣어 엮은 쪽,
 * png 는 그 SVG)의 blob 이다. 글은 합친 파일의 한도(100MB)까지이고, 작업의 파일을 가리키지 않는 글이면 결과 파일과 같은 바이트다. 결과 파일의
 * 바이트(파일을 합친 HTML, PNG)는 DB 에 두지 않고, 이 글과 assets 로 같은 파일을 다시 만든다(work-folder.md 4절 3번). png 는 그때 청한 크기다.
 */
export interface OutputRemake {
  text: string;
  png?: { scale: number } | { side: number };
}

/**
 * 출력이 가리키는 파일 하나. digest 는 저장할 때의 원본 digest 다. as 가 json 이면 HTML 쪽의 JSON 데이터 칸 안의 "asset:<키>" 를 그 파일의 JSON 으로
 * 바꾸는 자리다(draft_3d_shape_files.md 6.3절, merge.ts). 빼면 지금처럼 data: 주소를 넣는 자리다.
 */
export interface OutputFileAsset {
  key: string;
  file: string;
  digest: string;
  as?: 'json';
}

/** 작업 파일의 종류. image 는 PNG, JPEG, GIF, WebP, SVG 이고 text 는 글로 읽히는 파일, other 는 그 밖이다. */
export type WorkFileKind = 'image' | 'text' | 'other';

/**
 * 작업의 파일 하나(마이그레이션 9). 사람이 화면에서 올린 파일이다. 원본이 작으면 바이트가 blobs 에 들고(작업의 history 와 함께 다닌다),
 * 크면(large) history 밖의 큰 원본 보관소(Storage 의 putLargeFile)에 둔다. reduced 는 줄인 모양의 blob digest 이고 reducedKind 는 그
 * 종류(image 는 축소한 PNG, text 는 글)다. 줄인 모양이 없으면 둘 다 null 이다. originalRemovedAt 은 사람이 큰 원본을 완전히 지운 때다. 줄과
 * 줄인 모양은 남는다.
 */
export interface WorkFileRow {
  id: string;
  digest: string;
  mediaType: string;
  kind: WorkFileKind;
  /** 글 파일을 읽은 문자 인코딩(utf-8, utf-16le, utf-16be, euc-kr). 글이 아니면 null 이다. */
  encoding: string | null;
  bytes: number;
  /** 보이기만 하는 이름. 경로로 쓰지 않는다. */
  fileName: string;
  /** 그림의 가로와 세로(px). 그림이 아니면 null 이다. */
  width: number | null;
  height: number | null;
  reducedKind: 'image' | 'text' | null;
  reduced: string | null;
  large: boolean;
  /** 이 저장소에 원본이 없게 된 때(사람이 지웠거나, 가져오기에 원본이 실려 오지 않았다). null 이면 원본이 있다. */
  originalRemovedAt: string | null;
  /** 쓰이지 않게 된 큰 파일을 사람이 남기기로 한 때. 다시 쓰이면 지운다. */
  keptUnusedAt: string | null;
  createdBy: ParticipantId;
  createdAt: string;
  /**
   * 원본이 있는 곳(마이그레이션 12, work-folder.md 4절 2번). db 는 지금처럼 blobs 나 큰 원본 보관소이고, folder 는 작업 폴더의 path 다. 옛 줄은
   * db 다. folder 의 원본은 DB 에 없고 digest, 크기, 형식, 줄인 모양만 있다. large 는 그 크기가 largeBytes 를 넘는지만 뜻한다. 저장 구현이
   * 읽은 줄에는 늘 있고, 넣을 때 빼면 db 다.
   */
  location?: WorkFileLocation;
  /** 작업 폴더 안의 상대 경로(/ 로 나눔). location 이 folder 일 때만 있다. */
  path?: string | null;
  /** 파일을 넣거나 받아들일 때 작업 폴더가 git 저장소였으면 그때의 커밋 id(work-folder.md 8절 2번). */
  vcsCommit?: string | null;
  /**
   * 플러그인이 plan 의 답(PlanOk.files)으로 만든 파일이면 그 플러그인의 패키지 id(마이그레이션 16, draft_3d_shape_files.md 4.2절). 사람과 AI 가
   * 넣은 파일과 옛 줄은 null 이다. 이 파일은 늘 DB(blobs)에 있고, 플러그인에 건네는 사실(state.files)에 글을 싣지 않는다(6.4절). 넣을 때 빼면 null 이다.
   */
  plugin?: string | null;
}

/** 작업 파일의 원본이 있는 곳. */
export type WorkFileLocation = 'db' | 'folder';

export interface ParticipantRow {
  id: string;
  kind: 'human' | 'ai';
  name: string;
}

export interface DocumentRow {
  id: string;
  title: string;
  createdAt: string;
  /** 그 작업이 있는 저장소의 이름(032 2.4절). 여러 저장소를 함께 여는 층(routing.ts)만 붙인다. */
  storage?: string;
  /**
   * 파일에서 가져온 작업이면 이 저장소로 가져온 때(마이그레이션 10, documents.imported_at). 가져오는 쪽이 적고 한 번 적으면 바뀌지 않는다. 여기서
   * 만든 작업에는 없다. 가져온 작업의 내용은 다른 사람이 썼으므로 AI 가 읽을 때마다 그렇다고 알린다(mcp.ts 의 broughtInLine).
   */
  importedAt?: string;
  /**
   * 보관 작업이면 원래 작업의 id(마이그레이션 11, documents.archive_of, 032 43.3절). 보관 작업을 처음 만들 때 적고 바꾸지 않는다. 보통의 작업에는
   * 없다. 저장소 하나는 그 안의 id 를 그대로 돌려주고, 여러 저장소를 여는 층(routing.ts)은 코어 밖의 id 로 바꿔 돌려준다.
   */
  archiveOf?: string;
  /**
   * 휴지통으로 옮긴 때(마이그레이션 15, documents.deleted_at). 휴지통의 작업에만 있다. listDocuments 는 휴지통의 작업을 주지 않고,
   * trashedDocuments 가 준다(trash/trash.ts).
   */
  deletedAt?: string;
  /**
   * 영구 삭제한 때(마이그레이션 15, documents.purged_at). 영구 삭제한 작업에만 있고, 그 줄은 제목이 비어 있으며 다른 표에 줄이 없다. 줄은 id 를
   * 쥐려고 남는다. listDocuments 와 trashedDocuments 는 주지 않고 removedDocuments 가 준다(trash/trash.ts).
   */
  purgedAt?: string;
}

/** 저장소의 작업이 쓰는 플러그인 하나(032 2.4절 10번, storage_plugins). 버전은 그 저장소에서 쓴 가장 높은 것이다. */
export interface StoragePluginRow {
  plugin: string;
  version: string;
  /** 그 버전을 받은 곳과 묶음의 sha256(plugin-source-updates 4절). 적힌 것이 없거나 읽지 못하면 없다. */
  place?: StoredPlace;
}

/**
 * id 를 바꾼 공식 플러그인. 옛 id 와 처음 제목이다. 저장된 작업과 옛 작업 파일의 옛 id 는 저장소에서 꺼낼 때 새 id 로 읽는다(currentInstance). 저장된 줄은
 * 고치지 않고, 그 화면을 다음에 바꿀 때 새 id 로 적힌다. 다른 사람의 플러그인이 남의 id 를 이어받지 못하도록 manifest 가 아니라 여기에만 적는다.
 */
export const RENAMED_PLUGINS: ReadonlyMap<string, { id: string; title: string }> = new Map([['aic.chat-summary', { id: 'aic.discussion', title: 'Chat Summary' }]]);

/** 지금의 플러그인 id. 바꾼 적이 없으면 그대로다. */
export const currentPlugin = (id: string): string => RENAMED_PLUGINS.get(id)?.id ?? id;

/** 저장된 줄에 적혀 있을 수 있는 그 플러그인의 id 모두(지금 id 와 옛 id). */
export const storedPluginIds = (id: string): string[] => [id, ...[...RENAMED_PLUGINS].filter(([, to]) => to.id === id).map(([old]) => old)];

/**
 * 저장된 record 의 content 를 지금의 모양으로. 인스턴스 record 의 옛 플러그인 id 만 바꾼다. 코드의 지문은 옛 패키지의 것이라 빼고(없으면 견주지 않는다),
 * 화면을 더할 때 그대로 적힌 처음 제목도 빼서 지금 제목이 보이게 한다. 사람이나 AI 가 지은 이름은 그대로다.
 */
export function currentContent(type: string, content: unknown): unknown {
  if (type !== 'instance' || !content || typeof content !== 'object') return content;
  const c = content as { package?: unknown; digest?: unknown; title?: unknown };
  const renamed = typeof c.package === 'string' ? RENAMED_PLUGINS.get(c.package) : undefined;
  if (!renamed) return content;
  const { digest: _digest, title, ...rest } = c;
  return { ...rest, package: renamed.id, ...(title === undefined || title === renamed.title ? {} : { title }) };
}

/** 인스턴스 record(type instance)의 content 에서 플러그인과 버전을 읽는다. 옛 id 는 지금의 id 로 준다. 모양이 다르면 null 이다. */
export function instancePlugin(content: unknown): StoragePluginRow | null {
  const c = content as { package?: unknown; version?: unknown } | null;
  return c && typeof c.package === 'string' && typeof c.version === 'string' ? { plugin: currentPlugin(c.package), version: c.version } : null;
}

/** 다른 프로세스가 같은 DB 에 쓰고 있어 기다리다 시간을 넘었다. 데이터는 깨지지 않는다(032 2.2절). */
export class StoreBusyError extends Error {
  readonly code = 'STORE_BUSY' as const;
}

/**
 * 작업 하나의 저장 작업. 지금까지의 Tx 메서드를 비동기로 바꾼 것이고, blob 도 이 안에서 함께 저장한다.
 * 저장 작업을 버리면 그 안에서 넣은 blob 도 남지 않는다.
 * 서버 DB 에서는 문장마다 한 번 왕복하고 그동안 작업의 잠금을 쥐므로, 여러 revision 이나 record 를 볼 때는 하나씩 묻지 않고
 * 여러 개를 한 번에 읽는 메서드(revisionsWithChanges, changesOfRevisions, revisionInfos, revisionRows, changeSources, refsToTargets,
 * refsFromRecordsAt)를 쓴다(032 2.2절).
 */
export interface DocTx {
  readonly documentId: string;
  /** 작업 안에서 차례로 준다. 지운 id 를 다시 쓰지 않는다. */
  nextId(prefix: string): Promise<RecordId>;
  /** 이름마다 작업 안에서 1 부터 차례로 주는 번호. nextId 와 같은 카운터를 쓴다. */
  nextSeq(name: string): Promise<number>;
  /** 작업 안에서 history 와 상관없이 차례로 붙는다. */
  nextRevisionId(): Promise<RevisionId>;
  latestRevision(): Promise<RevisionId | null>;
  /** opts.archiveOf 를 주면 그 작업의 보관 작업으로 만든다(032 43.3절 1번). 여러 저장소를 여는 층에서는 코어 밖의 id 로 준다. */
  insertDocument(title: string, createdAt: string, opts?: { archiveOf?: string }): Promise<void>;
  /**
   * 작업이 있는가. 휴지통의 작업은 있다(휴지통인지는 document() 의 deletedAt 으로 본다). 영구 삭제한 작업은 documents 의 줄이 남아 있어도 없다. 새 작업에
   * 줄 id 가 비었는지는 이것이 아니라 document() 가 null 인지로 본다.
   */
  documentExists(): Promise<boolean>;
  /**
   * 이 작업의 documents 줄. 꾸러미의 title 이 작업 이름이다(032 6.1절). 휴지통의 작업이면 deletedAt 이, 영구 삭제한 작업이면 purgedAt 이 있다(제목은
   * 비어 있다).
   */
  document(): Promise<DocumentRow | null>;
  /**
   * 휴지통으로 옮긴 때를 적는다. null 이면 되살린다(지운 때를 비운다). 작업의 줄이 없거나 영구 삭제한 작업이면 false 다. 다른 표는 건드리지 않는다.
   */
  setDocumentDeleted(at: string | null): Promise<boolean>;
  /**
   * 작업을 영구 삭제한다. 작업에 매인 표(sql.ts 의 WORK_TABLES)에서 이 작업의 줄을 모두 지운다. documents 의 줄은 제목을 비우고 영구 삭제한 때(at)를
   * 적어 남긴다. 그 줄이 id 를 쥐어 새 작업이 같은 id 를 받지 않는다. 저장소 전체의 표(참여자, 접속 키, blobs, 저장소의 플러그인)는 건드리지 않는다.
   * 지운 줄 수와, 지운 줄 가운데 DB 쪽에 원본이 있던 큰 파일의 digest 를 돌려준다. 그 원본은 다른 작업이 쓸 수 있으므로 부르는 쪽이 저장 작업 뒤에
   * Storage.deleteLargeFile 로 지운다.
   */
  purgeDocument(at: string): Promise<{ rows: number; largeDigests: string[] }>;
  /** 참여자는 작업 밖의 표지만, 작업 안에서도 읽는다. 저장 작업 안에서 Storage 를 다시 부르지 않기 위해서다. */
  participants(): Promise<ParticipantRow[]>;
  participant(id: string): Promise<ParticipantRow | null>;
  insertBranch(participant: string, forkedFrom: RevisionId): Promise<void>;
  branch(participant: string): Promise<BranchRow | null>;
  branches(): Promise<BranchRow[]>;
  setBranchEnd(participant: string, end: RevisionId): Promise<void>;
  setLastApplied(participant: string, rev: RevisionId): Promise<void>;
  insertRevision(r: RevisionRow, changes: ChangeRow[]): Promise<void>;
  revision(id: RevisionId): Promise<RevisionRow | null>;
  /** 원인과 요약 없이 차례, 갈래, 종류, 참여자만. 있는지만 볼 때도 이것을 쓴다. 저장 작업 안에서 한 번 읽은 것은 다시 묻지 않는다. */
  revisionInfo(id: RevisionId): Promise<RevisionInfo | null>;
  /** 여러 revision 의 revisionInfo. 없는 id 는 결과에 없다. */
  revisionInfos(ids: RevisionId[]): Promise<Map<RevisionId, RevisionInfo>>;
  /** 여러 revision 의 revision(원인과 요약 포함). 없는 id 는 결과에 없다. 하나씩 묻지 않고 한 번에 읽는다(032 2.2절). 저장 작업 안에서 이미 읽은 revision 은 다시 묻지 않는다. */
  revisionRows(ids: RevisionId[]): Promise<Map<RevisionId, RevisionRow>>;
  revisionsOf(branch: string, afterSeq?: number, upToSeq?: number): Promise<RevisionRow[]>;
  allRevisions(afterSeq?: number, upToSeq?: number): Promise<RevisionRow[]>;
  /**
   * branch 의 afterSeq 뒤 upToSeq 까지의 revision(seq 차례)과 각 revision 의 변경(idx 차례). branch 가 null 이면 모든 branch 다.
   * revisionsOf 와 revision 마다의 changesOf 를 합친 것과 같고 문장 두 개로 읽는다.
   */
  revisionsWithChanges(branch: string | null, afterSeq?: number, upToSeq?: number): Promise<RevisionWithChanges[]>;
  /**
   * 그 갈래의 모든 revision 의 짧은 모양(seq 차례). 사람의 되돌리기 목록(032 42.3절 2번)을 화면이 바뀔 때마다 정하므로, 변경의 내용(before,
   * after)과 조작의 원인을 받지 않고 문장 하나로 읽는다(032 2.2절).
   */
  branchOutline(branch: string): Promise<RevisionOutline[]>;
  /** 공통 history 에서 그 종류의 마지막 revision. 편집 인스턴스는 마지막 switch 로 정한다(032 3.3절). */
  lastCommonRevision(kind: RevisionRow['kind']): Promise<RevisionRow | null>;
  changesOf(revision: RevisionId): Promise<ChangeRow[]>;
  /** 여러 revision 의 changesOf. 변경이 없거나 없는 revision 은 빈 목록이다. */
  changesOfRevisions(ids: RevisionId[]): Promise<Map<RevisionId, ChangeRow[]>>;
  /** 그 revision 에서 그 record 의 변경 하나(idx 가 가장 앞선 것). 큰 합침 revision 에서 changesOf 전체를 읽지 않으려고 둔다. */
  changeOfRecord(revision: RevisionId, record: RecordId): Promise<ChangeRow | null>;
  /**
   * 여러 (revision, record) 의 changeOfRecord 에서 원래 revision(sourceRevision)만. 키는 pairKey 이고, 변경이 없는 쌍은 결과에 없다.
   * 합침 revision 이 누구의 변경을 넣었는지 볼 때 변경의 내용(before, after)까지 받지 않으려고 둔다.
   */
  changeSources(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, RevisionId | null>>;
  /** seq 뒤에 공통 history 에 든 변경과, 그것을 만든 참여자. records 를 주면 그 record 의 변경만이다. 차례는 seq, idx 다. */
  commonChangesAfter(seq: number, records?: RecordId[]): Promise<Array<ChangeRow & { revision: RevisionId; seq: number; author: string | null }>>;
  commonRecords(): Promise<StoredRecord[]>;
  /**
   * 공통 record 가운데 그 종류의 것. 차례는 commonRecords 와 같다. 인스턴스처럼 몇 개 안 되는 것만 필요할 때 records 전체(큰 작업은 1MB 가
   * 넘는다)를 받지 않으려고 둔다. 이 저장 작업이 이미 전체를 읽었으면 그것에서 거른다.
   */
  commonRecordsOfType(type: string): Promise<StoredRecord[]>;
  /**
   * 공통 record 가운데 그 id 의 것. 없는 id 는 결과에 없고 차례는 commonRecords 와 같다. overlay 를 다시 만들 때처럼 몇 record 의 공통 값만
   * 필요할 때 records 전체를 받지 않으려고 둔다. 이 저장 작업이 이미 전체를 읽었으면 그것에서 거른다.
   */
  commonRecordsByIds(ids: RecordId[]): Promise<StoredRecord[]>;
  /** 이 저장 작업이 records 전체를 읽어 두었으면 다시 읽지 않도록 그 기억도 쓴 줄로 고친다. deleteCommonRecord 도 같다. */
  putCommonRecord(rec: StoredRecord): Promise<void>;
  deleteCommonRecord(id: RecordId): Promise<void>;
  /** 여러 공통 record 를 차례대로 넣거나(record) 지운다(null). putCommonRecord, deleteCommonRecord 를 차례대로 부른 것과 끝 상태가 같다. */
  applyCommonRecords(items: Array<{ id: RecordId; record: StoredRecord | null }>): Promise<void>;
  overlay(participant: string): Promise<OverlayRow[]>;
  replaceOverlay(participant: string, rows: OverlayRow[]): Promise<void>;
  insertRefs(revision: RevisionId, refs: ContentRef[], extractorVersion: string): Promise<void>;
  /** 여러 revision 의 insertRefs 를 차례대로 부른 것과 같다. 줄마다 왕복하지 않게 한 번에 넣는다. */
  insertRefsMany(items: Array<{ revision: RevisionId; refs: ContentRef[]; extractorVersion: string }>): Promise<void>;
  refsOfRevision(revision: RevisionId): Promise<Array<ContentRef & { extractorVersion: string }>>;
  refsFromRecordAt(revision: RevisionId, record: RecordId): Promise<ContentRef[]>;
  refsToTarget(target: RecordId): Promise<Array<ContentRef & { revision: RevisionId }>>;
  /** 여러 대상의 refsToTarget. 대상마다 넣은 차례이고, 가리키는 것이 없는 대상은 빈 목록이다. */
  refsToTargets(targets: RecordId[]): Promise<Map<RecordId, Array<ContentRef & { revision: RevisionId }>>>;
  /** 여러 (revision, record) 의 refsFromRecordAt. 키는 pairKey 이고 줄은 target, kind 차례다. 참조가 없는 쌍은 빈 목록이다. */
  refsFromRecordsAt(pairs: Array<{ revision: RevisionId; record: RecordId }>): Promise<Map<string, ContentRef[]>>;
  /** 그 record 가 마지막으로 가졌던 type. 지워진 대상을 "지워진 node" 로 적을 때 쓴다. */
  lastTypeOf(record: RecordId): Promise<string | null>;
  /** 여러 record 의 lastTypeOf. 변경이 없는 record 는 결과에 없다. */
  lastTypesOf(records: RecordId[]): Promise<Map<RecordId, string>>;
  deleteRefsOfRevision(revision: RevisionId): Promise<void>;
  insertMerge(mergeRevision: RevisionId, participantRevision: RevisionId, mode: 'original' | 'correction'): Promise<void>;
  /** insertMerge 를 차례대로 부른 것과 같다. 한 번에 넣는다. */
  insertMerges(mergeRevision: RevisionId, entries: Array<{ participantRevision: RevisionId; mode: 'original' | 'correction' }>): Promise<void>;
  mergesUpTo(seq: number): Promise<Array<{ mergeRevision: RevisionId; participantRevision: RevisionId; mode: string }>>;
  insertConflict(c: Conflict): Promise<void>;
  openConflicts(): Promise<Conflict[]>;
  conflict(id: string): Promise<Conflict | null>;
  resolveConflict(id: string, by: RevisionId): Promise<void>;
  updateConflictSides(id: string, sides: Conflict['sides']): Promise<void>;
  findRequest(participant: string, requestId: string): Promise<{ hash: string; response: unknown } | null>;
  saveRequest(participant: string, requestId: string, hash: string, response: unknown, mergeBase: RevisionId): Promise<void>;
  /** 그 참여자가 앞선 성공 요청에서 합치기에 쓴 기준 가운데 가장 뒤의 것(011 9.2절 2번). */
  lastMergeBaseSeq(participant: string): Promise<number>;
  insertNotice(seq: number, idx: number, participant: string, notice: Notice): Promise<void>;
  noticesFor(participant: string, afterSeq: number): Promise<Notice[]>;
  /** 같은 글은 한 번만 저장한다. digest 는 글의 UTF-8 바이트로 낸다. */
  putBlob(content: string): Promise<string>;
  blob(digest: string): Promise<string | null>;
  /**
   * 바이트 그대로의 blob(메모의 그림, 032 8절). digest 는 그 바이트로 내므로 같은 바이트의 글을 putBlob 으로 넣은 것과 같은
   * digest 다. 글 blob 과 같은 표에 있고, 이 저장 작업과 함께 저장되고 함께 버려진다.
   */
  putBlobBytes(bytes: Uint8Array): Promise<string>;
  blobBytes(digest: string): Promise<Buffer | null>;
  /** 그 type 의 record 를 바꾼 이 작업의 모든 변경(지금과 과거). 메모의 그림을 내줄 때 그 digest 를 가리킨 메모가 있었는지 본다. */
  changesOfType(type: string): Promise<ChangeRow[]>;
  insertGeneration(g: GenerationRow): Promise<void>;
  generation(id: string): Promise<GenerationRow | null>;
  /** 아직 끝나지 않은(status open) 생성. 시작한 차례대로다. 화면을 지울 때 그 화면에서 시작한 생성이 있는지 본다(032 41.2절). */
  openGenerations(): Promise<GenerationRow[]>;
  finishGeneration(id: string, bodyDigest: string, artifact: string): Promise<void>;
  /** 끝나지 않은 생성을 닫는다(status closed). 화면을 지우면서 그 화면의 생성을 닫는다(032 41.9절 3번). open 이 아닌 생성은 그대로 둔다. */
  closeGenerations(ids: string[]): Promise<void>;
  insertArtifact(a: ArtifactRow): Promise<void>;
  artifact(id: string): Promise<ArtifactRow | null>;
  /** 새로 만든 것이 앞에 온다. */
  artifacts(): Promise<ArtifactRow[]>;
  /** 새 선택이 그 참여자의 지금 선택이 된다. 앞 선택은 그대로 남고 지금 선택이 아니게 된다. */
  insertSelection(sel: Omit<SelectionRow, 'current'>): Promise<void>;
  /** 글 결과물의 선택과 개념 화면 선택 모두에서 그 참여자의 지금 선택을 지운다. */
  clearCurrentSelection(participant: string): Promise<boolean>;
  selection(id: string): Promise<SelectionRow | null>;
  currentSelection(participant: string): Promise<SelectionRow | null>;
  /** 새 개념 화면 선택이 그 참여자의 지금 선택이 된다. 글 결과물의 지금 선택도 지운다. */
  insertConceptSelection(sel: Omit<ConceptSelectionRow, 'current' | 'redrawn' | 'redrawnAt'>): Promise<void>;
  conceptSelection(id: string): Promise<ConceptSelectionRow | null>;
  currentConceptSelection(participant: string): Promise<ConceptSelectionRow | null>;
  /** 다시 잰 값을 바꾼다. 가장 최근 것 하나만 둔다. */
  setConceptMeasurement(id: string, redrawn: unknown, at: string): Promise<void>;
  insertOutput(o: OutputRow): Promise<void>;
  output(id: string): Promise<OutputRow | null>;
  /** 새로 만든 것이 앞에 온다. */
  outputs(): Promise<OutputRow[]>;
  insertWorkFile(f: WorkFileRow): Promise<void>;
  workFile(id: string): Promise<WorkFileRow | null>;
  /** 이 작업에서 그 원본 digest 의 파일. 같은 바이트를 다시 올리면 이 줄을 돌려준다. */
  workFileByDigest(digest: string): Promise<WorkFileRow | null>;
  /** 넣은 차례대로다. */
  workFiles(): Promise<WorkFileRow[]>;
  /** 큰 원본을 지운 때를 적는다. null 이면 원본이 다시 있다(같은 바이트를 다시 올렸을 때). */
  setWorkFileOriginalRemoved(id: string, at: string | null): Promise<void>;
  /** 쓰이지 않게 된 큰 파일을 남기기로 한 때를 적는다. null 이면 지운다(다시 쓰였을 때). */
  setWorkFileKeptUnused(id: string, at: string | null): Promise<void>;
  /**
   * 작업 폴더의 파일을 사람이 [AIC 에 반영] 으로 받아들였을 때 그 줄의 내용 칸(digest, 형식, 종류, 인코딩, 크기, 그림 크기, 줄인 모양, large,
   * 커밋 id)을 바꾼다. id, 이름, 경로, 만든 이와 때는 그대로다.
   */
  updateWorkFileContent(f: WorkFileRow): Promise<void>;
  /** 폴더에 쓴 결과 파일의 digest 와 크기를 바꾼다([AIC 에 반영], [다시 만들기] 로 다른 바이트가 났을 때). */
  setOutputFile(id: string, digest: string, bytes: number): Promise<void>;
  /** 결과물의 사본 목록을 바꾼다(work-folder.md 15절 4번). 빈 목록이면 칸을 비운다. */
  setOutputCopies(id: string, copies: OutputCopy[]): Promise<void>;
  /** 이 작업의 그 컴퓨터의 작업 폴더(work_folders, 마이그레이션 12). 없으면 null 이다. */
  workFolder(computer: string): Promise<{ path: string; setAt: string } | null>;
  /** 이 작업의 그 컴퓨터의 작업 폴더를 적는다. 있으면 바꾼다. */
  setWorkFolder(computer: string, path: string, at: string): Promise<void>;
  /**
   * 이 작업에 들어올 수 있는 원격 참여자(work_access, 마이그레이션 17, cursor.md 13절 10번). id 차례다. 보관 작업은 줄이 없고 원래 작업의 것을
   * 따른다(auth/work-access.ts 가 원래 작업을 찾는다).
   */
  workAccess(): Promise<string[]>;
  /** 그 참여자를 이 작업의 목록에 넣거나(allowed) 뺀다. 바뀌었으면 true 다. */
  setWorkAccess(participant: string, allowed: boolean, at: string): Promise<boolean>;
  /** 제안을 만들고 과정 표에 첫 줄을 더한다. */
  insertSwitchProposal(p: SwitchProposalRow, ev: SwitchProposalEvent): Promise<void>;
  /**
   * 상태, 답, commit revision, 닫은 때를 바꾼다. 출발, 목적지, 시작한 참여자, 기준은 바뀌지 않는다. 바꾼 뒤의 상태를
   * 과정 표(switch_proposal_events)에 한 줄 더한다. 같은 저장 작업이라 작업이 버려지면 둘 다 남지 않는다(032 3.6절).
   */
  updateSwitchProposal(p: SwitchProposalRow, ev: SwitchProposalEvent): Promise<void>;
  switchProposal(id: string): Promise<SwitchProposalRow | null>;
  /** 제안의 과정. 차례대로다. */
  switchProposalEvents(id: string): Promise<SwitchProposalEventRow[]>;
  /** 열린 제안. 작업마다 하나다. */
  openSwitchProposal(): Promise<SwitchProposalRow | null>;
  // 외부 연결의 기록(032 5절). 모두 이 작업 안에서만 찾는다.
  insertLinkDescription(d: LinkDescriptionRow): Promise<void>;
  /** 그 인스턴스의 설명. 받은 차례대로다. */
  linkDescriptions(instance: RecordId): Promise<LinkDescriptionRow[]>;
  insertRepresentation(r: RepresentationRow): Promise<void>;
  representation(id: string): Promise<RepresentationRow | null>;
  /** 인스턴스를 주면 그 인스턴스의 것만. 만든 차례대로다. */
  representations(instance?: RecordId): Promise<RepresentationRow[]>;
  /** 실행 기록을 만들고 과정 표에 첫 줄을 더한다. 같은 참여자의 같은 AI 요청 id 는 하나뿐이다. */
  insertTransmission(t: TransmissionRow, ev: TransmissionEvent): Promise<void>;
  /** 표현, 상태, 이유, 결과 버전, job, 응답, 고친 때를 바꾸고 바꾼 뒤의 상태를 과정 표에 한 줄 더한다. */
  updateTransmission(t: TransmissionRow, ev: TransmissionEvent): Promise<void>;
  transmission(id: string): Promise<TransmissionRow | null>;
  transmissionByRequest(participant: ParticipantId, aiRequestId: string): Promise<TransmissionRow | null>;
  /** 만든 차례대로다. 표현이나 상태로 좁힐 수 있다. */
  transmissions(filter?: { representation?: string; status?: TransmissionStatus }): Promise<TransmissionRow[]>;
  transmissionEvents(id: string): Promise<TransmissionEventRow[]>;
  insertObservation(o: ObservationRow): Promise<void>;
  /** 그 표현의 관찰. 차례대로다. */
  observations(representation: string): Promise<ObservationRow[]>;
  insertLinkMappings(source: string, mappings: Array<Omit<LinkMappingRow, 'source' | 'seq'>>): Promise<void>;
  linkMappings(source: string): Promise<LinkMappingRow[]>;
  insertLinkPieces(source: string, rows: Array<Omit<LinkPieceRow, 'source' | 'seq'>>): Promise<void>;
  linkPieces(source: string): Promise<LinkPieceRow[]>;
  insertReport(r: ReportRow): Promise<void>;
  reportByVendorId(representation: string, vendorId: string): Promise<ReportRow | null>;
  /** 같은 id 로 다른 내용이 온 원문을 그 보고의 목록에 더한다. 이미 있으면 그대로다. */
  addReportConflict(id: string, digest: string): Promise<void>;
  /** 그 표현의 보고. 받은 차례대로다. */
  reports(representation: string): Promise<ReportRow[]>;
  /** 이 작업의 보고 하나. */
  report(id: string): Promise<ReportRow | null>;
  /** 처리 한 줄을 더한다. seq 는 그 보고 안의 다음 차례로 정한다. 줄은 고치지 않는다. */
  insertReportSettlement(s: Omit<ReportSettlementRow, 'seq'>): Promise<ReportSettlementRow>;
  /** 그 보고의 처리. 차례대로다. 마지막 줄이 지금 처리다. */
  reportSettlements(report: string): Promise<ReportSettlementRow[]>;
  /** 같은 참여자의 같은 요청 id 로 남긴 처리. 보고의 차례가 아니라 넣은 차례대로다. */
  settlementsByRequest(participant: ParticipantId, requestId: string): Promise<ReportSettlementRow[]>;
  /**
   * 이 저장소의 작업이 그 플러그인의 그 버전을 쓴다고 적는다(032 2.4절 10번). 없으면 넣고, 적힌 버전보다 높을 때만 바꾼다. 작업 하나에 매인
   * 표가 아니지만 인스턴스를 쓰는 저장 작업과 함께 저장되고 함께 버려지도록 이 저장 작업 안에서 적는다. place 는 그 버전을 받은 곳과 sha256 의
   * JSON 이다(sql.ts 의 notePlugin, registry/place.ts). 모르면 null 이다.
   */
  notePlugin(plugin: string, version: string, place?: string | null): Promise<void>;
}

/** 표 하나의 줄 묶음(저장소 옮기기). 칸은 이름 차례이고 값은 글, 수, null, 바이트(Buffer)다. */
export interface TableBatch {
  table: string;
  columns: string[];
  rows: unknown[][];
}

/** 옮길 곳의 transaction 안에서 쓰는 것. 넣고, 같은 transaction 안에서 다시 읽는다. */
export interface TableSet {
  put(batch: TableBatch): Promise<void>;
  read(each: (batch: TableBatch) => Promise<void>): Promise<void>;
}

/** 작업을 더하는 transaction 안에서 쓰는 것(전체 가져오기, transfer.ts). 표에 줄이 있어도 된다. */
export interface TableAppend {
  /**
   * 표의 줄을 columns 의 차례로. where 를 주면 그 칸의 값이 values 가운데 하나인 줄만이다. 넣은 차례로 읽는 표는 그 차례다. 값은 글, 수,
   * null, 바이트다.
   */
  select(table: string, columns: string[], where?: { column: string; values: unknown[] }): Promise<unknown[][]>;
  /** 줄을 넣는다. 칸은 그 표의 모든 칸(이름 차례)이어야 한다. 키가 겹치면 던진다. */
  put(batch: TableBatch): Promise<void>;
  /** 저장소의 플러그인 목록에 적는다. 없으면 넣고, 적힌 버전보다 높을 때만 바꾼다(DocTx.notePlugin 과 같다). */
  notePlugin(plugin: string, version: string, place?: string | null): Promise<void>;
}

/** 저장 작업의 설정. */
export interface TransactionOptions {
  /**
   * 읽기만 하는 저장 작업(032 2.2절). tx 로 쓰면 거절한다. PostgreSQL 은 작업의 잠금과 프로세스 안의 차례를 기다리지 않고, 시작한 때에
   * commit 된 상태 하나(snapshot)를 읽는다. 쓰기는 작업의 잠금 안에서 하나씩 commit 되므로 반쯤 쓴 상태는 보이지 않는다. SQLite 는 지금처럼
   * 차례 안에서 읽는다(로컬이라 기다림이 짧다).
   */
  readOnly?: boolean;
}

export interface Storage {
  /**
   * 작업 하나의 읽기와 쓰기는 하나씩 처리한다(011 2절). 거절되면 저장 작업을 버려 아무것도 남기지 않는다.
   * work 안에서는 tx 말고 다른 입출력을 기다리지 않는다. 이 Storage 의 다른 메서드도 부르지 않는다.
   */
  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options?: TransactionOptions): Promise<T>;
  // 작업에 매이지 않는 것: 작업 목록, 참여자, 접속 키의 해시
  /** 휴지통에 없고 영구 삭제하지 않은 작업(만든 차례). */
  listDocuments(): Promise<DocumentRow[]>;
  /** 휴지통의 작업(옮긴 때의 차례). 영구 삭제한 작업은 들지 않는다. 줄마다 deletedAt 이 있다. */
  trashedDocuments(): Promise<DocumentRow[]>;
  /** 휴지통의 작업과 영구 삭제한 작업(옮긴 때의 차례). 영구 삭제한 줄에는 purgedAt 이 있다. */
  removedDocuments(): Promise<DocumentRow[]>;
  /** 작업의 줄 수. 휴지통의 작업과 영구 삭제한 작업도 든다. 새 작업의 id 를 이 수로 골라 지운 작업의 id 를 다시 쓰지 않는다. */
  documentCount(): Promise<number>;
  /** 없는 참여자만 한 transaction 으로 넣고, 새로 넣은 것을 돌려준다. 이미 있는 참여자는 그대로 둔다. */
  ensureParticipants(rows: ParticipantRow[]): Promise<ParticipantRow[]>;
  participants(): Promise<ParticipantRow[]>;
  participant(id: string): Promise<ParticipantRow | null>;
  insertKey(hash: string, participant: string, createdAt: string): Promise<void>;
  findKey(hash: string): Promise<{ participant: string; revokedAt: string | null } | null>;
  revokeKey(hash: string, at: string): Promise<void>;
  /** 그 참여자의 거두지 않은 접속 키를 모두 거두고 거둔 수를 돌려준다(032 47절의 [새 키] 와 [빼기]). */
  revokeKeysOf(participant: string, at: string): Promise<number>;
  /** 거두지 않은 접속 키가 하나라도 있는 참여자 id(032 47절). id 차례다. */
  keyedParticipants(): Promise<string[]>;
  /**
   * 작업마다 들어올 수 있는 원격 참여자의 줄 전체(cursor.md 13절 10번). 휴지통의 작업 줄도 든다. 여러 저장소를 여는 층은 코어 밖의 id 로 준다.
   * 설정의 참여자 줄이 들어올 수 있는 작업 수를 셀 때 쓴다.
   */
  workAccessRows(): Promise<Array<{ document: string; participant: string }>>;
  /** 이 저장소의 작업이 쓰는 플러그인과 버전(032 2.4절 10번). 플러그인 id 차례다. */
  storagePlugins(): Promise<StoragePluginRow[]>;
  /**
   * 이 저장소의 작업에 남은 화면이 쓰는 플러그인 id(id 차례). 작업 목록에 있는 작업의 공통 상태의 인스턴스 record 가운데 지운 화면과 보관 작업으로
   * 옮긴 화면을 뺀 것이다. storagePlugins 는 지운 화면의 플러그인도 남기므로 켤 때 받기와 알림은 이것으로 거른다.
   */
  screenPlugins(): Promise<string[]>;
  /** 작업마다 마지막 revision 의 시각. revision 이 없는 작업은 없다. 선택창이 같은 이름의 작업을 고르게 할 때 쓴다(032 2.4절 5번). */
  lastChangedAt(): Promise<Record<string, string>>;
  close(): Promise<void>;
  // 저장소를 통째로 옮기는 일(copy.ts, aic copy-db). 코어의 요청은 쓰지 않는다.
  /** 적용한 마이그레이션의 마지막 번호. */
  schemaVersion(): Promise<number>;
  /** 마이그레이션이 만든 표(schema_migrations 는 빼고)와 그 칸(이름 차례). */
  tables(): Promise<Array<{ name: string; columns: string[] }>>;
  /**
   * 마이그레이션이 만든 표마다 줄 수(tables 의 차례). 저장소 옮기기가 큰 파일의 원본을 옮기기 전에 옮길 곳이 비어 있는지 볼 때 쓴다. 옮기는
   * transaction 안의 검사(importTables)는 따로 그대로다.
   */
  tableRowCounts(): Promise<Array<{ table: string; rows: number }>>;
  /** 모든 표를 한 시점의 상태로 묶음마다 내준다. 넣은 차례로 읽는 표(sql.ts 의 ROW_ORDER_TABLES)는 넣은 차례대로 준다. */
  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void>;
  /** 빈 저장소에 한 transaction 으로 넣는다. 표에 줄이 하나라도 있으면 아무것도 하지 않고 거절한다. fill 이 던지면 넣은 것이 남지 않는다. */
  importTables(fill: (target: TableSet) => Promise<void>): Promise<void>;
  /**
   * 다른 저장소의 작업을 이 저장소에 더한다(전체 가져오기, transfer.ts). 표에 줄이 있어도 된다. 전역 잠금(SQLite 는 쓰기 잠금)을 쥔
   * transaction 하나로 하고, work 가 던지면 넣은 것이 남지 않는다. 같은 transaction 안에서 넣기 전의 것을 읽고 넣은 뒤 다시 읽는다.
   */
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T>;
  // 큰 파일의 원본 보관소(마이그레이션 9). 작업의 history 밖이고 지울 수 있다. digest 하나에 원본 하나이고, 같은 저장소의 작업들이 함께 쓴다.
  // SQLite 는 SQLite 파일마다 옆에 두는 폴더(aic.sqlite 면 large-files, 아니면 <파일 이름>.large-files, 파일 하나에 원본 하나), PostgreSQL 은
  // large_files 표(원본 하나를 몇 MB 의 줄로 나눔)다. work 는 그 파일의
  // 작업 id 이고, 여러 저장소를 여는 층(routing.ts)이 저장소를 고를 때만 쓴다. 넣기와 읽기는 흘려서 하므로 원본이 메모리에 통째로 들지 않는다.
  // 저장 작업 안에서 부르지 않는다.
  /** file 의 바이트를 digest 로 넣는다. 이미 있으면 그대로 둔다. 읽은 바이트의 sha256 이 digest 와 다르면 넣지 않고 던진다. */
  putLargeFile(work: string, digest: string, mediaType: string, file: string): Promise<void>;
  /** 원본을 흘려 읽는다. 없으면 null 이다. */
  readLargeFile(work: string, digest: string): Promise<{ bytes: number; stream: Readable } | null>;
  hasLargeFile(work: string, digest: string): Promise<boolean>;
  /**
   * 원본을 지운다. 이 저장소의 어느 작업에 원본을 지우지 않은 큰 파일 줄이 아직 있으면 지우지 않고 false 다. 지웠거나 처음부터 없으면 true 다.
   * 지우는 쪽이 먼저 그 줄에 지운 때를 적은 뒤 부른다.
   */
  deleteLargeFile(work: string, digest: string): Promise<boolean>;
  /** 보관소에 있는 원본의 수와 바이트 합. 저장소 전체 내보내기가 "넣지 않은 큰 원본" 을 알릴 때 쓴다. */
  largeFileStats(): Promise<{ files: number; bytes: number }>;
  /**
   * 이 저장소의 모든 작업에서, 원본을 지우지 않은(original_removed_at 이 빈 값) 큰 파일 줄의 digest 마다 바이트 수와 media type 하나(digest
   * 차례). 줄이 적은 것이므로 보관소에 원본이 실제로 있는지는 보지 않고(hasLargeFile 로 본다), 줄이 없는 원본은 들지 않는다. 저장소 옮기기가
   * 옮길 원본을 고를 때 쓴다(copy.ts).
   */
  largeFileRows(): Promise<Array<{ digest: string; mediaType: string; bytes: number }>>;
}

export interface StorageOptions {
  /**
   * 다른 프로세스가 쓰기(서버 DB 는 그 작업의 잠금)를 쥐고 있을 때 기다리는 시간. 넘으면 STORE_BUSY 다. 주지 않으면 SQLite 는 5초,
   * PostgreSQL 은 30초다(원격 DB 는 정상인 저장 작업도 몇 초 걸린다, 032 2.2절).
   */
  busyTimeoutMs?: number;
  /** 코어 캐시(032 2.5절, cache.ts). false 면 끄고 객체면 그 설정으로 켠다. 주지 않으면 환경 변수 AIC_CACHE=off 일 때만 끈다. */
  cache?: false | CacheOptions;
}

/**
 * DSN 하나로 연다. "sqlite:data/aic.sqlite", 시험에는 "sqlite::memory:", 서버 DB 는 "postgres://사용자@호스트:5432/aic"
 * (032 2.3절), "mysql://사용자:비밀번호@호스트:3306/DB", "sqlserver://사용자:비밀번호@호스트:1433/DB"(032 45절). 구현은 그 DSN 을 쓸 때만
 * 불러온다. SQLite 만 쓰면 서버 DB 의 드라이버(pg, mysql2, mssql)를 읽지 않는다.
 */
export async function openStorage(dsn: string, options: StorageOptions = {}): Promise<Storage> {
  if (dsn.startsWith('sqlite:')) {
    const file = dsn.slice('sqlite:'.length);
    if (file === '') throw new Error('The DSN has no SQLite file. Write it like sqlite:data/aic.sqlite');
    const { openSqlite } = await import('./sqlite.ts');
    return openSqlite(file, options);
  }
  const scheme = dsnScheme(dsn);
  if (scheme === 'postgres' || scheme === 'postgresql') {
    const { openPostgres } = await import('./postgres.ts');
    return openPostgres(dsn, options);
  }
  // MySQL 과 SQL Server 는 사람이 화면에서 로그인하면 코어가 만든 접속 주소다(032 45.2절 5번). 드라이버는 그 DSN 을 쓸 때만 불러온다
  if (scheme === 'mysql') {
    const { openMysql } = await import('./mysql.ts');
    return openMysql(dsn, options);
  }
  if (scheme === 'sqlserver' || scheme === 'mssql') {
    const { openMssql } = await import('./mssql.ts');
    return openMssql(dsn, options);
  }
  // DSN 에는 비밀번호가 들 수 있으므로 오류에는 앞부분만 적는다.
  throw new Error(`Unknown DSN (${scheme ?? 'no scheme'}). Write sqlite:<file>, postgres://<host>/<DB>, mysql://<host>/<DB> or sqlserver://<host>/<DB>`);
}

function dsnScheme(dsn: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):/i.exec(dsn)?.[1]?.toLowerCase();
}

/**
 * DSN 을 글(오류, 화면, 명령의 출력)에 적을 때 쓴다. 사용자 이름, 비밀번호, 뒤의 설정은 빼고 형식, 호스트, 포트, DB 이름만 남긴다.
 * SQLite 는 파일 경로라 그대로다.
 */
export function describeDsn(dsn: string): string {
  if (dsn.startsWith('sqlite:')) return dsn;
  const scheme = dsnScheme(dsn) ?? 'no scheme';
  try {
    const u = new URL(dsn);
    return `${scheme}://${u.host}${u.pathname}`;
  } catch {
    return `${scheme}:// (a DSN that could not be read)`;
  }
}
