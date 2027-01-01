// 요청 하나의 처리 순서를 갖는 유일한 모듈(011 9.2절의 여섯 단계, 017 4.5절).
import { createHash } from 'node:crypto';
import {
  artifactSections,
  canonicalJson,
  checkOperationRequest,
  compareCodeUnits,
  CORE_ID_PREFIXES,
  CORE_OP_PREFIX,
  isCoreId,
  isRevisionId,
  revisionSeq,
  sameContent,
  type Change,
  type Cause,
  type RelayCause,
  type AddInstanceRequest,
  type RenameInstanceRequest,
  type SetInstanceActiveRequest,
  type DeactivateInstancesRequest,
  type UnlistInstancesRequest,
  type GroupInfo,
  type InstanceRefusal,
  type InboundLink,
  type ArtifactSectionText,
  type ContentRef,
  type Conflict,
  type CursorRequestView,
  type CursorView,
  type EditedScreen,
  type EditingInfo,
  type ErrorCode,
  type HumanWords,
  type InstanceInfo,
  type Notice,
  type OperationFail,
  type OperationOk,
  type OperationRequest,
  type OperationResponse,
  type OperationStep,
  type OpenGenerationView,
  type ParticipantId,
  type PassedArtifact,
  type PendingChange,
  type PresenceView,
  type RecordId,
  type RestoreRequest,
  type RevisionId,
  type SwitchCause,
  type SwitchProposalView,
} from '@aic/protocol';
import type { CallContext, PluginLogic, StateSnapshot, Violation } from '@aic/plugin-sdk';
import { appTitle, Cursors, type CursorParty, type RequestConnection } from '../cursor/cursor.ts';
import { Presence } from '../cursor/presence.ts';
import { REMOTE_PREFIX } from '../auth/participants.ts';
import { NOT_ON_WORK_LIST, WorkAccess } from '../auth/work-access.ts';
import { History, liveRevisions, snapshotOf, toPendingChange, withdrawnIn, type StateView } from '../history/history.ts';
import { causeOps, CORE_EXTRACTOR, CORE_OPERATION_DESCRIPTIONS, CoreReject, coreRefs, coreTargets, isCoreRecord, planCore, type CoreState, type LinkContent } from '../memo/memo.ts';
import { CorrectionError, Merge, type MergeResult } from '../merge/merge.ts';
import { applyQuestions, type QuestionEffect } from '../questions/questions.ts';
import { isQuestionOp, isQuestionRecord } from '../questions/operations.ts';
import { isTalkRecord } from '../talks/kinds.ts';
import { ownerRef, RefIndex } from '../refindex/refindex.ts';
import { PluginCallError, pluginRequires, runsOnThisOs, type LoadedPlugin, type PluginExample, type PluginRequires, type PluginRunner } from '../runner/runner.ts';
import { COMMON, StoreBusyError, type ChangeRow, type DocTx, type GenerationRow, type RevisionRow, type Storage, type StoredRecord, type SwitchProposalRow, type WorkFileRow } from '../store/store.ts';
import { DEFAULT_STORAGE, RoutedStorage } from '../store/routing.ts';
import { TrashMarks } from '../trash/marks.ts';
import { collectFileIds, planFileFacts } from '../files/facts.ts';
import { checkPlanFiles, collectNames, collectTempNames, findName, PLUGIN_FILE_MEDIA_TYPE, replaceFileNames, type CheckedPlanFile } from '../files/plugin-files.ts';
// 작업 폴더는 엔진의 AicError 를 쓰므로 형식만 가져온다(실행할 때 두 모듈이 서로 부르는 고리가 생기지 않는다)
import type { WorkFolders } from '../files/folder.ts';
import { syncDeclarationProblem } from '../files/sync-text.ts';
import type { ExchangeState } from '../exchange/exchange.ts';
import {
  compareVersions,
  creatingInstance,
  editingInstance,
  GROUP_DEPTH_MAX,
  GROUP_PREFIX,
  GROUP_TYPE,
  groupRecords,
  GroupTree,
  instanceKind,
  instanceRecords,
  isGroupRecord,
  lastSwitch,
  LINK_DATA_VERSION,
  LINK_PACKAGE,
  LINK_VERSION,
  nextGroupOrder,
  type GroupContent,
  type InstanceContent,
} from '../switch/editing.ts';
import { CONNECTION_NAME, fixedConnections, isRelayConnection, type ConnectionBook, type ConnectionDef } from '../link/connections.ts';
import { pluginDocs, pluginIcon } from '../manual/files.ts';
import { ScreenPicks } from '../concept/picks.ts';
import { noteRelayPackages, relayCauses } from '../link/relay-marks.ts';
import { counted } from '../plural.ts';
import type { JointWant } from '../turns/joint.ts';

export interface RequestContext {
  documentId: string;
  participant: ParticipantId;
  tool?: { name: string; version?: string; model?: string };
  /**
   * 요청이 온 MCP 연결(032 33절 12번). 커서는 이 연결 하나를 AI 대화 하나로 본다. MCP 가 아닌 요청(호스트 API, 엔진만 만들어 쓰는 곳)은
   * 없고, 그러면 참여자마다 대화 하나다.
   */
  connection?: RequestConnection;
  /**
   * false 면 원격 참여자의 요청이다(draft_participant_cursor.md 2.3절, onThisComputer). 답에 이 컴퓨터의 경로(작업 폴더, full_path)를 싣지 않는다.
   * 서버와 MCP 가 연결마다 정하고, 빼면 이 컴퓨터의 요청이다(코어 안의 요청과 시험).
   */
  local?: boolean;
  /** 플러그인의 plan 에 건넬 글쓴이(turn-taking.md 4절). 토론의 참가자일 때 MCP 가 준다. 빼면 참여자와 연결에서 정한다. */
  writer?: CallContext['writer'];
  /** 받아들인 turn 칸의 사실(turn-taking.md 4절). plan 에 그대로 건넨다. 요청의 같음 검사와 저장에는 들지 않는다. */
  turn?: CallContext['turn'];
  /**
   * 토론의 답을 쓰는 대화가 차례를 받은 때의 revision(turn-taking.md 3절 8번). 기준이 이것보다 앞서지 않으면 내 기록의 끝보다 앞이어도 받는다. AI
   * 들은 참여자 하나라서, 함께 차례를 받은 다른 대화가 먼저 답하면 그 뒤의 답이 모두 거절되기 때문이다. 대신 기준 뒤에 바뀐 record 를 쓰는지는 내
   * 것까지 본다.
   */
  turnBase?: RevisionId;
  /** 다시 온 요청이라 앞의 답을 돌려줄 때 그 답의 revision 으로 부른다. 저장 작업이 끝난 뒤 한 번이다. */
  onReplay?: (revision: RevisionId) => void;
  /**
   * 질문함의 질문과 답이 저장된 뒤 revision 알림보다 먼저 한 번 부른다(questions.md 4절). 다시 온 요청에는 부르지 않는다. documentCreatedAt 은 같은 id 로
   * 다시 만든 작업과 구별하는 값이다.
   */
  onQuestions?: (effects: QuestionEffect[], documentCreatedAt: string) => void;
  /** AI 가 남기는 질문의 화면(questions.md 2절 8번). discussion 은 이 대화가 든 토론의 화면, last 는 이 대화가 마지막에 일한 화면이다. MCP 가 준다. */
  questionScreen?: { discussion?: RecordId | null; last?: RecordId | null };
  /** 이 요청의 쓰기로 사람이 빈 커서를 쥐었을 때 부른다. 전부터 쥐고 있었으면 부르지 않는다. */
  onCursorTaken?: () => void;
  /** 이 AI 의 쓰기로 사람이 쥔 커서가 넘어왔을 때 부른다. name 은 쥐고 있던 사람이다. 그 쓰기가 뒤에 거절돼도 커서는 넘어와 있다. quiet 는 설정이 아니라 도는 토론에서 그 사람이 오래 고치지 않아 넘어왔다는 표시다. */
  onCursorPassed?: (name: string, quiet: boolean) => void;
}

/** 도는 토론에서 차례를 쥔 AI 가 커서에 막혔을 때 거절에 붙이는 글(cursorGate). 사용자를 부르지 않게 한다. */
const DISCUSSION_WAITS = 'Do not ask for the cursor in the chat and do not send this again now: end your reply with one short line. AIC wakes you when the cursor is free, also when the person left it without editing';

export class AicError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly reason?: string,
    readonly conflicts?: Conflict[],
    readonly details?: unknown,
    /**
     * 응답에 함께 싣는 칸. 편집 인스턴스에 걸린 거절의 editing 과 switch_proposal 이다(032 3.3절). 화면 지우기의 generation_open 거절에는
     * 그 화면의 끝나지 않은 생성 openGenerations 가 든다(032 41.9절 1번).
     */
    readonly extra?: { editing?: EditingInfo; switch_proposal?: SwitchProposalView; cursor?: CursorView; cursorRequest?: CursorRequestView; openGenerations?: OpenGenerationView[] },
  ) {
    super(message);
  }
}

/**
 * 플러그인을 어디에 쓰는가(033 4.3절). read 는 이 작업을 쓴 코드보다 낮은 코드로도 읽고, check 는 낮은 코드를 거절하며,
 * write 는 거기에 더해 높은 코드가 그 인스턴스에 처음 쓸 때 공통의 인스턴스 버전을 올린다.
 */
export type PluginMode = 'read' | 'check' | 'write';

/** 플러그인을 늦게 불러온다. 코어 조작만 있는 요청은 플러그인을 부르지 않는다(029 4.1절). 인스턴스마다 그 패키지의 플러그인이다. */
export type PluginGetter = (instance: RecordId, mode?: PluginMode) => Promise<LoadedPlugin>;

/**
 * 플러그인에 넘기는 상태. 코어 record 는 넣지 않는다(029 4절 3). owner 를 주면 그 인스턴스의 record 만 넣는다.
 * 같은 패키지의 두 인스턴스가 서로의 record 를 보지 않게 하기 위해서다(032 13.3절 인스턴스).
 */
export function pluginSnapshot(view: StateView | CoreState, owner?: RecordId, files?: Record<string, unknown> | null): StateSnapshot {
  const only: StateView = new Map();
  for (const [id, r] of view) {
    if (isCoreRecord(r) || (owner !== undefined && r.owner !== owner)) continue;
    only.set(id, { id: r.id, type: r.type, owner: r.owner, content: r.content, rev: '' });
  }
  // 그 record 가 가리키는 작업 파일의 사실(files/files.ts 의 pluginFileFacts). 가리키는 파일이 없으면 칸이 없어 지금까지와 같다
  return (files ? { ...snapshotOf(only), files } : snapshotOf(only)) as StateSnapshot;
}

/**
 * 플러그인에 넘기는 아직 공통에 들지 않은 내 변경. 그 인스턴스가 owner 인 변경만 남기고, 남는 것이 없는 revision 은 뺀다.
 * 다른 변경을 뺀 revision 은 요약을 비운다. 요약에 빠진 변경의 글이 들어 있을 수 있기 때문이다. AI 와 화면이 받는
 * 코어 응답의 목록은 그대로 전체다(032 3.6절).
 */
export function pluginPending(pending: PendingChange[], owner: RecordId): PendingChange[] {
  const out: PendingChange[] = [];
  for (const r of pending) {
    const changes = r.changes.filter((c) => c.owner === owner);
    if (changes.length === 0) continue;
    out.push({ ...r, summary: changes.length === r.changes.length ? r.summary : '', changes });
  }
  return out;
}

/**
 * 한 요청의 단계 요약을 잇는다. 앞 요약이 문장 부호로 끝나지 않으면 마침표를 넣고, 빈 요약은 뺀다. 요약 하나는 그대로다.
 * "달력 만듦: 제국력" 과 "세계선 만듦: 제국" 은 "달력 만듦: 제국력. 세계선 만듦: 제국" 이 된다.
 */
export function joinSummaries(summaries: readonly string[]): string {
  let out = '';
  for (const s of summaries) {
    const t = s.trim();
    if (!t) continue;
    if (out) out += /[.!?。]$/.test(out) ? ' ' : '. ';
    out += t;
  }
  return out;
}

/**
 * 플러그인의 describe 가 코어가 예약한 조작 이름을 내면 불러올 때 거절한다(029 3.1절). 파일 맞추기의 선언(sync)이 틀렸거나 선언했는데 syncText 와
 * syncFrom 이 없어도 거절한다(draft_file_sync.md 5.1절).
 */
export function checkPluginDescription(runner: PluginRunner, plugin: LoadedPlugin): void {
  const desc = runner.call(plugin, 'describe', []);
  const bad = desc.operations.filter((o) => o.op.startsWith(CORE_OP_PREFIX));
  if (bad.length > 0) {
    throw new AicError('PLUGIN_FAILURE', `Plugin ${plugin.manifest.id} declares operation names the core reserved: ${bad.map((o) => o.op).join(', ')}`);
  }
  if (desc.sync === undefined) return;
  const problem = syncDeclarationProblem(desc.sync, { syncText: runner.has(plugin, 'syncText'), syncFrom: runner.has(plugin, 'syncFrom') });
  if (problem) throw new AicError('PLUGIN_FAILURE', `Plugin ${plugin.manifest.id} declares file sync wrongly: ${problem}`);
}

/**
 * 코어에 올린 패키지 하나의 소개(034 3절). manifest 에 소개와 예가 없으면 그 칸이 빠지고 이름만 남는다. 운영체제가 맞지
 * 않으면 osNote 가 붙는다. 코어는 그것으로 막지 않는다.
 */
export interface AvailablePlugin {
  package: string;
  title: string;
  version: string;
  about?: string;
  examples?: PluginExample[];
  requires: PluginRequires;
  osNote?: string;
  /** 설치 패키지에 든 것(bundled)인지 사람이 설치한 것(installed)인지(036 7절 6번). */
  origin?: 'bundled' | 'installed';
  /** 대표 아이콘의 경로(036 16절, ui/<파일>.svg). 파일이 있고 검사를 지날 때만 있다. 화면이 `/plugin/<package>/<icon>` 으로 읽어 그림으로 보인다. */
  icon?: string;
  /** 상세 설명서가 있다(037 3절). 없으면 칸이 없다. read_plugin_manual 로 읽는다. */
  manual?: true;
  /** 예제의 id 와 제목(037 3절). 없으면 칸이 없다. */
  samples?: Array<{ id: string; title: string }>;
  /** manifest 의 license. 없으면 칸이 없다. */
  license?: string;
  /** manifest 의 workFolder. 이 화면이 있는 작업에는 작업 폴더가 꼭 있다(work-folder.md 12절 32번). 없으면 칸이 없다. */
  workFolder?: 'required';
  /** 누가 만들었다고 볼 수 있는지(pluginMaker). 코어가 정하고 화면은 그대로 보인다. */
  maker: PluginMaker;
}

/**
 * 플러그인을 만든 곳(rawdev 2026-11-25 "플러그인 제작자 정보와 소개 표시 기능도 추가해"). manifest 에는 만든 사람 칸이 없다.
 * - official: id 가 aic. 으로 시작하고 설치 패키지에 들었거나 등록 사이트에서 받아 설치한 그 버전이다. AIC 가 내는 것이다.
 * - account: 등록 사이트에서 받아 설치했고, 올라온 플러그인이 설치 기록의 그 버전이다. 사이트는 올린 계정의 이름으로 시작하는 id 만
 *   받으므로(036 5.2절) id 의 앞부분이 올린 계정이다. registry 는 설치 기록의 사이트 주소다.
 * - unverified: 그 밖의 것(손으로 넣은 폴더, 파일이나 폴더나 git 으로 설치한 것, 다른 앞부분의 함께 든 플러그인). account 는 id 의
 *   앞부분일 뿐이고 아무도 확인하지 않았다.
 */
export type PluginMaker = { kind: 'official' } | { kind: 'account'; account: string; registry: string } | { kind: 'unverified'; account: string };

/** id 의 첫 점 앞부분. 점이 없으면 id 전체다. */
export const idAccount = (id: string): string => id.split('.')[0];

/**
 * 플러그인 하나의 만든 곳. registry 는 등록 사이트에서 받아 설치한 그 버전이 올라왔을 때만 주는 사이트 주소다(Engine.installedFrom).
 * 사람이 설치한 것(installed)은 aic. 으로 시작해도 공식으로 보지 않는다. 파일로 설치한 플러그인은 그 id 를 스스로 적을 수 있기 때문이다.
 */
export function pluginMaker(plugin: Pick<LoadedPlugin, 'manifest' | 'origin'>, registry: string | null): PluginMaker {
  const id = plugin.manifest.id;
  // 사이트는 aic. 을 운영자 계정이 올린다. 사이트에서 받은 aic. 은 공식이고 그 계정의 소개는 묻지 않는다(코어 세션 2026-11-25)
  if (plugin.origin === 'installed' && registry) return id.startsWith('aic.') ? { kind: 'official' } : { kind: 'account', account: idAccount(id), registry };
  if (plugin.origin !== 'installed' && id.startsWith('aic.')) return { kind: 'official' };
  return { kind: 'unverified', account: idAccount(id) };
}

/** 실행 환경의 운영체제가 지금 컴퓨터를 빼면 목록에 붙는 글(034 2.1절). */
export const OS_NOTE = 'does not run on the operating system of this computer';

/** 사람의 화면 더하기(호스트의 POST instance-add)에 AI 키가 엔진까지 왔을 때의 거절 글. 서버는 AI 키를 403 으로 막는다. */
export const PERSON_ADDS_SCREEN = 'The person adds screens here. The AI uses the add_instance tool';

/**
 * 화면을 지우지 않는 까닭과 사람에게 보이는 글(032 41.2절). 화면은 이 글을 상태 줄에 보이고, 영어 화면은 reason 으로 같은 뜻의 글을
 * 고른다(packages/host-ui/src/lang-en.js). generation_open 의 {count} 에는 그 화면의 끝나지 않은 생성의 수가 들어간다(removeRefusal).
 */
export const REMOVE_REFUSALS = {
  editing_instance: 'The screen being edited now cannot be removed. Switch to another screen first, then remove it',
  last_instance: 'A work needs at least one screen',
  pending_changes: 'The AI or the person has changes on this screen that are not merged yet',
  open_conflicts: 'There are unresolved conflicts',
  switch_pending: 'A proposal to switch this screen is in progress',
  generation_open: 'The AI started {count} output generations on this screen and has not finished them',
  transmission_running: 'A request sent through this connection has not finished yet',
  linked_from: 'Links from other screens point to records of this screen. Ask the person, then change or delete those links first',
} as const;

/** 거절 글에 적는 링크의 수. details.links 에는 모두 싣는다. */
const LINKS_NAMED = 5;

/**
 * 다른 화면에서 시작한 링크가 지울 것을 가리키는 곳(rawdev 2026-12-13). 같은 화면에서 시작한 링크, 출발이 이미 지워진 링크, 지운 화면이나 보관
 * 작업으로 옮긴 화면에서 시작한 링크는 보지 않는다. state 는 요청을 마친 뒤의 상태라 같은 요청에서 지우거나 대상을 바꾼 링크는 걸리지 않는다.
 * ownerOf 는 지울 record 의 화면이고 지우지 않는 record 면 null 이다.
 */
function linksInto(state: StateView, ownerOf: (id: RecordId) => RecordId | null, leaving: ReadonlySet<RecordId> = new Set()): InboundLink[] {
  const out: InboundLink[] = [];
  for (const rec of state.values()) {
    if (rec.type !== 'link' || !isCoreRecord(rec)) continue;
    const c = rec.content as LinkContent;
    const screen = state.get(c.from)?.owner;
    if (!screen || leaving.has(screen) || !(state.get(screen)?.content as InstanceContent | undefined)?.active) continue;
    for (const target of new Set(c.targets)) {
      const owner = ownerOf(target);
      if (owner !== null && owner !== screen) out.push({ link: rec.id, ...(c.label ? { label: c.label } : {}), from: c.from, screen, target });
    }
  }
  return out;
}

/** 화면을 지우지 않는 까닭의 글. generation_open 은 끝나지 않은 생성의 수를 넣는다(032 41.2절, 41.9절). */
export function removeRefusal(reason: keyof typeof REMOVE_REFUSALS, count = 0): string {
  return REMOVE_REFUSALS[reason].replace('{count}', String(count));
}

/** 화면을 지우거나 옮길 때 함께 보는 작업의 상태(Engine.leaveContext). */
export interface LeaveContext {
  editing: RecordId;
  pending: Array<{ participant: ParticipantId; revision: RevisionId; changes: ChangeRow[] }>;
  conflicts: boolean;
  proposal: SwitchProposalRow | null;
  creating: RecordId | null;
  generations: GenerationRow[];
  /** 외부 연결 화면을 볼 때 처음 읽는다. */
  transmissions: Array<{ instance: RecordId; status: string }> | null;
}

/** 화면 하나가 지우기나 옮기기에 걸린 까닭(032 43.2절 6번). pending 은 pending_changes 의 그 revision 이다. */
export type LeaveRefusal = InstanceRefusal & { pending?: { participant: ParticipantId; revision: RevisionId } };

/** 화면 하나의 거절을 지금처럼 던질 모양으로(032 41.2절). generation_open 은 그 화면의 열린 생성을, pending_changes 는 그 revision 을 싣는다. */
export function leaveRefusalError(r: LeaveRefusal): AicError {
  if (r.reason === 'generation_open') {
    const openGenerations = r.openGenerations ?? [];
    return new AicError('INVALID_STATE', removeRefusal('generation_open', openGenerations.length), 'generation_open', undefined, undefined, { openGenerations });
  }
  if (r.reason === 'linked_from') return new AicError('INVALID_STATE', removeRefusal('linked_from'), 'linked_from', undefined, { links: r.links ?? [] });
  if (r.reason in REMOVE_REFUSALS) return new AicError('INVALID_STATE', removeRefusal(r.reason as keyof typeof REMOVE_REFUSALS), r.reason, undefined, r.pending);
  return new AicError('INVALID_STATE', r.reason, r.reason);
}

/**
 * 여러 화면 가운데 걸린 것이 있어 아무것도 하지 않은 거절(032 43.2절 6번). reason 은 instances_refused 이고 화면마다의 까닭은 details.refused 에
 * 있다. 화면은 그 까닭으로 자기 언어의 글을 만든다.
 */
export function instancesRefused(what: string, refused: LeaveRefusal[]): AicError {
  const list = refused.map((r) => `${r.instance} (${r.reason})`).join(', ');
  return new AicError('INVALID_STATE', `${what}. Nothing was changed. Screens that cannot go now: ${list}`, 'instances_refused', undefined, {
    refused: refused.map(({ pending: _pending, ...r }) => r),
  });
}

/** 화면 id 목록의 모양이 틀린 까닭. 맞으면 null 이다. 빈 목록과 겹친 id 는 받지 않는다. */
export function instanceListProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return 'instances must be a non-empty list of screen ids';
  if (value.some((v) => typeof v !== 'string' || v === '')) return 'instances must be a list of screen ids';
  if (new Set(value).size !== value.length) return 'instances has the same screen twice';
  if (value.length > 500) return 'instances can have up to 500 screens';
  return null;
}

/**
 * 화면을 지우면서 닫은 생성에 finish_generation 을 보낸 거절(032 41.9절 4번). 화면을 되살려도 닫힌 생성은 다시 열지 않으므로
 * 처음부터 다시 하라고 알린다.
 */
export function closedGeneration(generation: string, instance: RecordId): AicError {
  return new AicError(
    'INVALID_STATE',
    `Generation ${generation} was closed when screen ${instance} was removed. If the person wants the output, bring the screen back with restore_instance and start again from begin_generation`,
    'generation_closed',
  );
}

/** 끝나지 않은 외부 연결 실행의 상태(032 41.2절). 이 상태의 실행이 있는 외부 연결 화면은 지우지 않는다. */
const RUNNING_TRANSMISSIONS: ReadonlySet<string> = new Set(['requested', 'accepted', 'running', 'unknown']);

/**
 * 지운 화면에 쓰려 한 거절(032 41.3절). 조작, 생성, 외부 연결의 요청, 옮기기가 같은 글이다. 지운 화면은 읽기만 된다.
 * AI 가 거절을 지나려고 스스로 되살리지 않도록 사람이 원할 때라고 적는다(rawdev 2026-12-12).
 */
export function inactiveInstance(instance: RecordId, unlisted = false): AicError {
  // 목록에서 뺀 화면은 되살릴 수 없으므로 restore_instance 를 권하지 않는다
  if (unlisted) return new AicError('INVALID_STATE', `Screen ${instance} is a removed screen that the person took out of the list, so it cannot be edited or brought back. Use another screen`, 'instance_inactive');
  return new AicError('INVALID_STATE', `Screen ${instance} is a removed screen, so it cannot be edited. Bring it back with restore_instance only if the person wants it back`, 'instance_inactive');
}

/** 사람이 목록에서 뺀 지운 화면을 되살리려 한 거절(instances-and-switching.md 9절, rawdev 2026-12-19). 그때의 이력은 그대로 읽는다. */
export function unlistedInstance(instance: RecordId): AicError {
  return new AicError('INVALID_STATE', `Screen ${instance} is a removed screen the person took out of the list, so it cannot be restored. Its history can still be read with read_history`, 'unlisted');
}

/**
 * 보관 작업으로 옮긴 화면을 읽거나 쓰려 한 거절(032 43.5절 3번). 이 작업에는 인스턴스 record 만 표시로 남았으므로 그 화면은 보관 작업에서 읽는다.
 * 그때의 이력 읽기(read_history)는 거절하지 않는다(41.1절 1번).
 */
export function movedInstance(instance: RecordId, to: { document: string; instance: RecordId }): AicError {
  return new AicError('INVALID_STATE', `Screen ${instance} was moved to archive work ${to.document} as ${to.instance}. Read it there`, 'moved', undefined, { movedTo: to });
}

/**
 * 영구 삭제한 작업을 열거나 쓰려 한 거절(trash/trash.ts, rawdev 2026-12-11). 그 작업의 데이터는 없고 id 는 다시 쓰지 않으므로 같은 id 의 다른 작업도
 * 없다. 휴지통의 작업(in_trash)과 다르게 되살릴 수 없다.
 */
export function purgedWork(documentId: string, purgedAt: string): AicError {
  return new AicError(
    'TARGET_NOT_FOUND',
    `Work ${documentId} was deleted permanently, so it cannot be opened, changed or restored. Its id is not used for another work. Use another work from list_documents`,
    'purged',
    undefined,
    { document: documentId, purgedAt },
  );
}

/** 지운 화면을 읽을 때 응답에 넣는 한 줄(032 41.3절 2번). read_concept, read_history, read_image, read_content 가 같은 글을 쓴다. */
export function removedLine(instance: RecordId): string {
  return `Screen ${instance} is a removed screen and can only be read. Bring it back with restore_instance only if the person wants it back`;
}

type Touched = Change & { owner: RecordId | null };

/**
 * 데이터 들이기의 계획(draft_plugin_exchange.md 5.2절). 그 인스턴스의 상태(코어 record 와 다른 인스턴스의 record 는 빠진 것)와 쓰기 검사를 지난
 * 플러그인을 받아 importData 를 부르고 변경과 요약을 돌려준다. 거절은 던진다. sameAsTemp 는 id 를 정할 때 내용에서 진짜 id 로 바꾼 임시 이름을
 * 받아, 그 가운데 들인 데이터의 글과 똑같은 것이 있으면 그 거절을 돌려준다(5.2절). 코어는 내용의 그 글이 데이터의 글인지 새 record 를 가리키는
 * 임시 이름인지 가를 수 없기 때문이다.
 */
export type Importer = (state: StateSnapshot, plugin: LoadedPlugin) => { changes: Change[]; summary: string; sameAsTemp?: (replaced: ReadonlySet<string>) => AicError | null };

/** 한 요청의 조작 처리 전체의 상한(017 6절). 단계 사이에서만 확인한다. 호출 하나의 10초가 혼자 다 쓰지 않게 30초로 올렸다(rawdev 2026-12-16 "30초로 올려"). */
const REQUEST_BUDGET_MS = 30_000;
/** 인스턴스 이름의 최대 길이(032 24절). 화면의 탭과 띠에 보이는 이름이다. */
export const INSTANCE_TITLE_MAX = 80;

/** 화면 그룹 이름의 최대 길이(032 43.2절). 화면 이름과 같다. */
export const GROUP_NAME_MAX = INSTANCE_TITLE_MAX;

/** 그룹 이름(또는 add_instance 의 group)의 모양이 틀린 까닭. 맞으면 null 이다. field 는 글에 적을 칸 이름이다. */
export function groupNameProblem(value: unknown, field: string): string | null {
  if (typeof value !== 'string' || value.trim() === '') return `${field} must be non-empty text`;
  if (value.trim().length > GROUP_NAME_MAX) return `${field} is up to ${GROUP_NAME_MAX} characters`;
  return null;
}

/**
 * add_instance 의 group 의 모양이 틀린 거절(032 43.2절 3번, 폴더 나무는 instances-and-switching.md 8절 6번). 맞으면 null 이다. 그룹 id 이거나 / 로
 * 나눈 그룹 이름의 경로다. 경로의 칸은 앞뒤 빈칸을 떼고 보며, 빈 칸과 GROUP_DEPTH_MAX 를 넘는 칸 수는 받지 않는다.
 */
export function groupPathProblem(value: unknown): AicError | null {
  if (typeof value !== 'string' || value.trim() === '') return new AicError('INVALID_INPUT', 'group must be non-empty text');
  const parts = value.split('/').map((p) => p.trim());
  if (parts.some((p) => p === '')) return new AicError('INVALID_INPUT', 'group has an empty name in its path. Write a path like 3D/Episode 1/cuts');
  if (parts.length > GROUP_DEPTH_MAX) {
    return new AicError('INVALID_INPUT', `group has ${parts.length} levels. Groups nest up to ${GROUP_DEPTH_MAX} levels`, 'group_too_deep', undefined, { max: GROUP_DEPTH_MAX });
  }
  const long = parts.find((p) => p.length > GROUP_NAME_MAX);
  return long ? new AicError('INVALID_INPUT', `A group name in group is up to ${GROUP_NAME_MAX} characters`) : null;
}

/** add_instance 의 요약 끝에 붙이는 그룹(032 43.2절 3번). 그룹은 경로로 적는다. 맨 위 그룹은 경로가 이름이다. */
function groupText(g: { group: RecordId; path: string; created: ChangeRow[] }): string {
  if (!g.created.length) return ` in group ${g.group} "${g.path}"`;
  if (g.created.length === 1) return `. Suggested a new group ${g.group} "${g.path}" for it. The person confirms it`;
  return `. Suggested new groups ${g.created.map((c) => c.record).join(', ')} for "${g.path}". The person confirms each of them`;
}

/** add_instance 의 원인에 넣는 그룹. 제안한 그룹이 있으면 suggestedGroup, 안쪽 그룹이면 그때의 경로다. */
function groupCause(g: { group: RecordId; path: string; created: ChangeRow[] } | null): Record<string, unknown> {
  if (!g) return {};
  return { group: g.group, ...(g.created.length ? { suggestedGroup: true } : {}), ...(g.created.length > 1 ? { suggestedGroups: g.created.map((c) => c.record) } : {}), ...(g.path.includes('/') ? { path: g.path } : {}) };
}

/**
 * AI 가 쓴 결과물의 구간 글을 조작에 건넬 때(apply_operation 의 artifact, ctx.artifact) 그 UTF-8 바이트 합의 기본 한도(033 4.1절 "크기").
 * 그 글은 플러그인을 부르는 인자로 들어가는데 격리 실행기의 한도에는 입력 크기 검사가 없으므로 플러그인을 부르기 전에 코어가 본다.
 * 데이터가 움직이는 다른 두 방법은 이 한도를 쓰지 않는다(rawdev 2026-12-15). 화면 사이의 데이터(export_data, import_data)는 데이터 파일과 작업 파일의
 * id 로 움직이므로 크기 한도가 없고 부를 때마다의 실행기 한도만 있다(exchange/exchange.ts). 출력의 저장(renderOutput, save_output)은 플러그인이 낸
 * 글이라 인자로 들어가지 않으며, 돌려주는 값의 한도(8MB)와 합친 파일의 한도(MAX_MERGED_HTML_BYTES)만 있다(concept/concept.ts 의 writeOutput).
 */
export const MAX_HANDED_TEXT_BYTES = 1024 * 1024;

/**
 * 작업 파일의 한도(rawdev 2026-11-25 "권유대로 해", "지금처럼 나누는 것으로 해"). 파일 하나는 maxBytes(1GB, 가져오기로 올리는 파일의 한도와
 * 같다)까지 받는다. 받기, 큰 원본 보관소, 합치기가 모두 흘려서 하므로 메모리에 통째로 들지 않는다. largeBytes(10MB)를 넘으면 큰 파일이고 그
 * 원본은 history 밖에 두며 사람이 지울 수 있다. SVG 는 svgMaxBytes(10MB)까지이고 큰 파일이 되지 않는다. 줄인 그림은 가장 긴 변이
 * previewSide 이고 원본이 reduceImageMaxBytes(100MB) 이하일 때만 만든다. 줄인 글은 처음 reducedTextChars 글자다.
 */
export interface FileLimits {
  maxBytes: number;
  largeBytes: number;
  svgMaxBytes: number;
  previewSide: number;
  reduceImageMaxBytes: number;
  reducedTextChars: number;
}
export const FILE_LIMITS: Readonly<FileLimits> = {
  maxBytes: 1024 * 1024 * 1024,
  largeBytes: 10 * 1024 * 1024,
  svgMaxBytes: 10 * 1024 * 1024,
  previewSide: 1024,
  reduceImageMaxBytes: 100 * 1024 * 1024,
  reducedTextChars: 20_000,
};

interface Planned {
  changes: ChangeRow[];
  ids: Record<string, RecordId>;
  created: RecordId[];
  summary: string;
  notices: Notice[];
}

/** 한 요청의 plan 답이 낸 파일(PlanOk.files). owner 는 그 조작의 인스턴스이고 texts 는 파일 id 에서 글로. validate 가 받는다(checkState). */
interface NewPluginFiles {
  owner: RecordId;
  texts: ReadonlyMap<string, string>;
}

/** 요청의 조작을 계산하는 plan 에 함께 건네는 것(CallContext 의 writer, turn, at). */
type WriteFacts = Pick<CallContext, 'writer' | 'turn' | 'at'>;

export class Engine {
  readonly history: History;
  readonly refs: RefIndex;
  readonly merge: Merge;
  /** 새 revision 이 저장된 뒤에 부른다. 저장 작업이 끝나기 전에는 부르지 않는다. */
  onCommit: (documentId: string, latest: RevisionId) => void = () => {};
  /**
   * 결과물, 선택, 옮기기 제안, 외부 연결 기록처럼 revision 이 아닌 것이 저장된 뒤에 부른다(030 7.3절, 032 10.3절). activity 는
   * 저장하지 않는 AI 의 활동이 바뀐 것이고 id 는 그 참여자다(032 22절 2번). relay 는 그 작업의 화면이 쓰는 중개기의 프로세스, 호출, 허락이
   * 바뀐 것이고 id 는 연결 이름이다(relay.md 6절). turn 은 번갈아 쓰기의 요청, 차례, 끝이 바뀐 것이고 id 는 토론의 id 다(turn-taking.md 5절). 호스트
   * 화면이 띠를 다시 그린다. question 은 질문함의 답이나 사람의 질문을 대화에 전할 때가 된 것이고 id 는 질문의 id 다(questions.md 4절). aic watch 가
   * 이것으로 다시 묻는다.
   */
  onNotice: (documentId: string, kind: 'artifact' | 'selection' | 'switch' | 'link' | 'activity' | 'output' | 'cursor' | 'presence' | 'file' | 'relay' | 'turn' | 'question' | 'routine', id: string) => void = () => {};
  /**
   * AI 가 편집 인스턴스가 아닌 화면을 고친 마지막 revision(rawdev 2026-12-11). 작업마다, 화면마다 하나이고 메모리에만 둔다. 화면 목록의 "AI 가
   * 고침" 표시가 인스턴스 읽기(readInstances)로 읽는다. 사람이 그 화면을 보았는지는 화면이 기억한다.
   */
  private readonly aiEdits = new Map<string, Map<RecordId, RevisionId>>();
  /** 누가 개념을 고치는지(커서, 032 33절). 메모리에만 두고, 쥔 쪽이 바뀌면 종류 cursor 의 알림을 보낸다. */
  /**
   * 커서로 쓰기를 막는가. 켠 코어(start.ts)가 켜고, 환경 변수 AIC_CURSOR=off 로 끈다. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은
   * 꺼진 채라 사람과 AI 가 번갈아 고칠 수 있다. 꺼져 있으면 커서는 늘 사람에게 있는 것으로 보인다.
   */
  cursorOn = false;
  /**
   * 알림의 id 는 쥔 쪽의 종류(human, ai)이고 빈 상태는 empty 다(032 47절). 쥔 쪽이 바뀌면 cursor 를, 그와 함께 붙어 있는 참여자 표시의 쥔
   * 쪽도 바뀌므로 presence 도 보낸다.
   */
  readonly cursors: Cursors = new Cursors((documentId) => {
    this.onNotice(documentId, 'cursor', this.cursorNoticeId(documentId));
    this.onNotice(documentId, 'presence', '-');
  });
  /**
   * 작업에 붙어 있는 사람(032 47절). 서버가 사람 키의 알림 연결로 넣고 뺀다. 바뀌면 종류 presence 의 알림을 보낸다. 커서를 쥔 사람의 화면이
   * 모두 닫히면 커서가 15초 뒤에 풀리도록 커서에 알린다.
   */
  readonly presence = new Presence((documentId, participant, attached) => {
    if (attached) this.cursors.screenSeen(documentId, participant);
    else this.cursors.screensClosed(documentId, participant);
    this.onNotice(documentId, 'presence', '-');
  });
  /** 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는가(cursor.md 6절 8번). 서버가 설정(settings/cursor.ts)으로 정한다. */
  cursorToAi: () => boolean = () => false;
  /**
   * 그 MCP 세션의 대화가 도는 토론에서 차례를 쥐었는가(cursor.md 6절 9번). 쥐지 않았으면 null 이다. passes 는 사람이 쥔 커서를 넘겨받아도
   * 된다(쥔 사람이 오래 고치지 않았다), waits 는 기다린다. 서버가 정한다.
   */
  discussionTurn: (documentId: string, session: string | null) => 'passes' | 'waits' | null = () => null;
  /**
   * 그 MCP 세션의 대화가 함께 작업에 들었으면 이 쓰기를 해도 되는가(joint-work.md). 안 되면 거절을 준다. 커서를 끈 코어에서도 본다. 서버가 정한다.
   */
  jointGate: (documentId: string, session: string | null, want: JointWant) => AicError | null = () => null;
  /** 커서의 기록 한 줄(누가 [Force take back] 을 눌렀는지, 설정이나 도는 토론으로 사람의 커서가 AI 에게 넘어갔는지). 켠 코어(start.ts)가 코어의 출력으로 보낸다. 엔진만 쓰는 곳은 버린다. 키와 주소는 쓰지 않는다. */
  cursorLog: (line: string) => void = () => {};
  /** 원격 참여자가 처음 요청한 작업에 갈래를 만든 것(joinWork). 작업마다 참여자다. 코어의 메모리에만 둔다. */
  private readonly joined = new Map<string, Set<ParticipantId>>();
  /** 조작에 건네는 결과물 구간 글의 UTF-8 바이트 합의 한도(033 4.1절). 저장하는 출력과 화면 사이의 데이터에는 쓰지 않는다. */
  maxHandedTextBytes = MAX_HANDED_TEXT_BYTES;
  /** 작업 파일의 한도. 시험은 10MB 짜리 파일 없이 큰 파일을 보려고 largeBytes 와 maxBytes 를 낮춘다. */
  fileLimits: FileLimits = { ...FILE_LIMITS };
  /**
   * 작업 폴더(work-folder.md, files/folder.ts). 켠 코어(start.ts)가 data 폴더와 컴퓨터 id 로 만든다. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발
   * 서버)은 null 이고, 그러면 새 파일과 결과 파일도 지금처럼 DB 에 둔다.
   */
  workFolders: WorkFolders | null = null;
  /**
   * 화면 사이에 넘기는 데이터 파일과 앞서 들인 것의 표(draft_plugin_exchange.md 3.4절, 6절). 켠 코어(start.ts)가 data 폴더의 exchange/ 로 만든다.
   * 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은 처음 쓸 때(exchange/exchange.ts) 이 컴퓨터의 임시 폴더로 만든다.
   */
  exchange: ExchangeState | null = null;
  /** 사람이 화면에서 고르기만 하고 보내지 않은 것(032 30절 11번). 메모리에만 두고 알림을 보내지 않는다. */
  readonly picks = new ScreenPicks();
  /** 이 컴퓨터의 연결 정의(032 4.2절). 사람이 쓴 파일에서만 온다. 저장 작업 밖에서만 읽는다. */
  connections: ConnectionBook = fixedConnections();
  /**
   * 그 작업의 저장소에서 그 연결이 사람의 연결 승인(OAuth)을 기다리는가(032 31.6절, 46.4절). Links 가 정한다. describe_document 는 이 사실만
   * 싣는다.
   */
  linkApproval: (connection: string, documentId: string) => boolean = () => false;
  /**
   * 그 연결의 지금 지문(032 31.10절). Links 가 정한다. describe_document 는 저장한 설명이 다른 지문에서 읽은 것이면 비용을 "확인 전" 으로
   * 싣는다. 이 컴퓨터에 정의가 없거나 읽지 못하면 null 이다. 연결 정의와 인증 정보 파일을 읽으므로 저장 작업 밖에서만 부른다.
   */
  linkBinding: (connection: string) => string | null = () => null;
  /**
   * 그 작업의 그 화면 인스턴스가 최근(RELAY_SEEN_MS 안)에 그 중개기 연결을 불러 성공했는가(rawdev 2026-12-09). 그렇다면 relay 표시가 붙은 사람
   * 화면의 쓰기는 커서 없이 저장한다(relay.md 2절 12번). Relays 가 정한다. 중개기를 쓰지 않는 엔진(시험, 플러그인 개발 서버)은 늘 false 다.
   */
  relayCallSeen: (documentId: string, instance: string, connection: string) => boolean = () => false;
  /**
   * 등록 사이트의 알림(036 18절)이 이 플러그인에 걸렸으면 AI 와 화면에 보일 한 줄과 막았는지다. 켠 코어(start.ts)가 PluginAdvisories 로
   * 정한다. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은 알림이 없다.
   */
  advisory: (plugin: LoadedPlugin) => { blocked: boolean; line: string } | null = () => null;
  /**
   * 이 플러그인을 등록 사이트에서 받아 설치했고 올라온 것이 설치 기록의 그 버전이면 그 사이트 주소, 아니면 null 이다. 켠 코어(start.ts)가
   * 설치 기록(plugins/installed.json)으로 정한다. 엔진만 만들어 쓰는 곳(시험, 플러그인 개발 서버)은 설치 기록을 모르므로 늘 null 이고,
   * 만든 곳은 id 의 앞부분과 origin 으로만 정한다(pluginMaker).
   */
  installedFrom: (plugin: LoadedPlugin) => string | null = () => null;
  /**
   * 저장소에 적힌 곳이 이 컴퓨터가 쓰는 등록 사이트가 아니라 저절로 받지 않은 플러그인이면 AI 에게 줄 한 줄(곳과 사람이 실행할 명령), 아니면 null 이다
   * (plugin-source-updates 4절). 켠 코어(start.ts)가 정한다. 엔진만 만들어 쓰는 곳은 늘 null 이다.
   */
  pluginElsewhere: (plugin: string) => string | null = () => null;
  /**
   * 저장소의 플러그인 알림 가운데 사람이 할 일이 있는 것(저절로 받지 않은 곳과 명령, 파일에서 설치한 것, sha256 이 다른 것)의 영어 글. AI 의
   * start_work 가 싣는다(plugin-source-updates 4절). 켠 코어(start.ts)가 정한다.
   */
  storagePluginNotes: () => string[] = () => [];
  /** 코어에 든 aic.link 의 버전. 외부 연결 인스턴스를 더할 때 적고, 보내기와 관찰이 이것으로 버전을 검사한다(033 4.3절 끝). */
  linkPackage: { version: string; dataVersion: number } = { version: LINK_VERSION, dataVersion: LINK_DATA_VERSION };
  /**
   * 새 작업의 id 를 고른다(032 2.4절 3번). storage 는 만들 저장소의 이름이다. 기본은 doc-<번호> 이고, 여러 저장소를 여는 코어(start.ts)는
   * 저장소의 앞 글자를 붙인 id 를 고르도록 바꾼다. 고른 id 가 이미 있으면 attempt 를 하나 올려 다시 부른다.
   */
  newDocumentId: (attempt: number, storage?: string) => Promise<string> = async (attempt) => `doc-${(await this.storage.documentCount()) + 1 + attempt}`;
  /**
   * 그 작업이 있는 저장소의 이름(032 43.3절 2번). 보관 작업을 원래 작업과 같은 저장소에 만들고, 다른 저장소면 바이트를 먼저 옮기려고 쓴다. 여러
   * 저장소를 여는 코어(start.ts)가 정하고, 저장소 하나만 쓰는 곳(시험, 플러그인 개발 서버)은 undefined 다.
   */
  storageOf: (documentId: string) => string | undefined = () => undefined;
  /**
   * 기본 저장소의 이름(032 2.4절, 46.2절 3번). 외부 연결의 로그인을 저장소마다 둘 때 저장소를 모르는 부름과 옛 로그인을 옮길 곳이다. 여러 저장소를
   * 여는 코어(start.ts)가 정하고, 저장소 하나만 쓰는 곳(시험, 플러그인 개발 서버)은 DEFAULT_STORAGE 다.
   */
  defaultStorage: () => string = () => DEFAULT_STORAGE;
  /**
   * 휴지통의 작업과 영구 삭제한 작업(trash/marks.ts, rawdev 2026-12-11). 작업에 매인 요청을 거절하려고(refuseTrashed) 저장소마다 한 번 읽어 메모리에
   * 둔다. 서버와 MCP 가 함께 쓴다. 여러 저장소를 여는 코어는 저장소마다, 저장소 하나만 쓰는 곳은 그 저장소 하나를 읽는다.
   */
  readonly trashMarks = new TrashMarks(
    (storage) => (this.storage instanceof RoutedStorage ? this.storage.removedIn(storage) : this.storage.removedDocuments()),
    (documentId) => this.storageOf(documentId) ?? this.defaultStorage(),
  );
  /**
   * 작업마다 들어올 수 있는 원격 참여자(auth/work-access.ts, cursor.md 13절 10번). 작업에 매인 요청은 enterWork 가, 작업 목록은 mayEnter 가 이것으로
   * 본다. 목록을 읽고 바꾸는 것은 서버의 /api/documents/<id>/participants 가 한다.
   */
  readonly workAccess: WorkAccess;

  constructor(
    readonly storage: Storage,
    readonly runner: PluginRunner,
    private readonly plugins: Map<string, LoadedPlugin>,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.history = new History(now);
    this.workAccess = new WorkAccess(storage, now);
    this.refs = new RefIndex();
    this.merge = new Merge(this.history, this.refs);
    for (const p of plugins.values()) checkPluginDescription(runner, p);
    // 중개기를 쓰는 화면이 있는 작업만 데이터 들이기의 바깥 표시를 읽는다(relay-marks.ts 의 relayCauses)
    noteRelayPackages([...plugins.values()].map((p) => p.manifest));
    // 커서를 끈 엔진은 커서의 모양도 예전 그대로 보인다
    this.cursors.enabled = () => this.cursorOn;
    this.cursors.screenOpen = (documentId, participant) => this.presence.people(documentId).includes(participant);
    // 붙어 있는 AI 대화가 바뀌었다(처음 요청, 연결 닫힘). 화면의 표시가 다시 읽는다
    this.cursors.onPresence = (documentId) => this.onNotice(documentId, 'presence', '-');
    // 쥔 쪽에게 온 요청이 바뀌었다. 쥔 사람의 화면과 기다리는 사람의 화면이 다시 읽는다
    this.cursors.onRequests = (documentId) => this.onNotice(documentId, 'cursor', this.cursorNoticeId(documentId));
  }

  /** 코어에 올린 그 패키지의 플러그인. 없으면 undefined 다. */
  loadedPlugin(pkg: string): LoadedPlugin | undefined {
    return this.plugins.get(pkg);
  }

  /** 코어에 올린 플러그인 모두. id 차례다. 외부 연결의 표시가 그 연결을 manifest 에 밝힌 플러그인을 찾는다(external-links.md 11절 6번). */
  loadedPlugins(): LoadedPlugin[] {
    return [...this.plugins.values()].sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0));
  }

  /**
   * 등록 사이트의 알림으로 막은 플러그인이면 던진다(036 18절, 긴급 제거에 사람이 아직 답하지 않음). 그 플러그인의 코드를 부르기 전에
   * 본다. 읽기도 플러그인 코드(project, describe)를 부르므로 막는다. 작업 데이터는 건드리지 않는다. 거절의 글이 무엇이 왜 막혔는지와
   * 답은 사람만 화면에서 한다는 것이다.
   */
  checkNotBlocked(plugin: LoadedPlugin): void {
    const a = this.advisory(plugin);
    if (a?.blocked) throw new AicError('INVALID_STATE', a.line, 'plugin_blocked', undefined, { package: plugin.manifest.id, version: plugin.manifest.version });
  }

  /** 그 플러그인을 만든 곳(위의 pluginMaker). */
  pluginMaker(plugin: LoadedPlugin): PluginMaker {
    return pluginMaker(plugin, this.installedFrom(plugin));
  }

  /** 막은 패키지면 그 한 줄. 아니면 null 이다. */
  blockedLine(pkg: string): string | null {
    const p = this.plugins.get(pkg);
    const a = p ? this.advisory(p) : null;
    return a?.blocked ? a.line : null;
  }

  /**
   * 그 패키지의 화면 사용법(describe().aiGuide). 코어에 없으면 null 이다. MCP 안내문에는 싣지 않고, 작업에 그 패키지의 인스턴스가
   * 있을 때 describe_document 와 add_instance 의 응답에만 싣는다(037 4절).
   */
  pluginGuide(pkg: string): { package: string; title: string; aiGuide: string } | null {
    const p = this.plugins.get(pkg);
    // 알림으로 막은 플러그인은 describe 를 부르지 않는다(036 18절)
    if (!p || this.advisory(p)?.blocked) return null;
    // 이름은 list_plugins 와 같이 manifest 의 title 이고 없으면 패키지 id 다
    return { package: pkg, title: p.manifest.title ?? pkg, aiGuide: this.runner.call(p, 'describe', []).aiGuide };
  }

  /**
   * 코어에 올린 패키지(이 컴퓨터에 설치된 플러그인)의 소개를 패키지 id 차례로(034 3절). 플러그인을 부르지 않고 manifest 와 패키지
   * 폴더의 설명서, 예제 파일이 있는지만 본다(037 3절).
   */
  availablePlugins(): AvailablePlugin[] {
    return [...this.plugins.values()]
      .map((plugin) => {
        const { manifest: m, origin } = plugin;
        const requires = pluginRequires(m);
        const docs = pluginDocs(plugin);
        const icon = pluginIcon(plugin);
        return {
          package: m.id,
          title: m.title ?? m.id,
          version: m.version,
          ...(origin ? { origin } : {}),
          ...(m.about !== undefined ? { about: m.about } : {}),
          ...(m.examples !== undefined ? { examples: m.examples } : {}),
          requires,
          ...(runsOnThisOs(requires) ? {} : { osNote: OS_NOTE }),
          ...(icon ? { icon } : {}),
          ...(docs.manual ? { manual: true as const } : {}),
          ...(docs.samples.length ? { samples: docs.samples } : {}),
          ...(m.license !== undefined ? { license: m.license } : {}),
          ...(m.workFolder !== undefined ? { workFolder: m.workFolder } : {}),
          maker: this.pluginMaker(plugin),
        };
      })
      .sort((a, b) => compareCodeUnits(a.package, b.package));
  }

  /**
   * 사람이 화면 목록의 [화면 추가] 에서 고를 수 있는 플러그인(rawdev 2026-12-19). 코어에 올린 개념 플러그인 가운데 알림으로 막지 않았고 이
   * 컴퓨터의 운영체제에서 도는 것이다. 외부 연결은 넣지 않는다. 운영체제는 코어가 막지 않으므로(034 2.1절) 목록에서만 뺀다. 이름 차례다.
   */
  addablePlugins(): Array<{ package: string; title: string; about?: string; icon?: string }> {
    return this.availablePlugins()
      .filter((p) => p.package !== LINK_PACKAGE && !p.osNote && !this.blockedLine(p.package))
      .map((p) => ({ package: p.package, title: p.title, ...(p.about !== undefined ? { about: p.about } : {}), ...(p.icon ? { icon: p.icon } : {}) }))
      .sort((a, b) => a.title.localeCompare(b.title, 'ko') || compareCodeUnits(a.package, b.package));
  }

  /** 지금 편집 인스턴스. 작업이 없으면 오류다. */
  async editing(tx: DocTx): Promise<RecordId> {
    const id = await editingInstance(tx);
    if (!id) throw new AicError('TARGET_NOT_FOUND', `Cannot find the instances of work ${tx.documentId}`);
    return id;
  }

  /**
   * 공통의 인스턴스 record 와 그 패키지의 플러그인. 버전 검사는 공통의 값으로 한다(033 4.3절). dataVersion 이 다르면
   * 읽기도 쓰기도 거절한다. 패키지 버전은 견주어 돌려주고, 낮은지 높은지에 따른 처리는 부르는 쪽이 한다.
   * 지운 화면(active false)은 읽기(use read)만 된다. 그때의 이력과 [보기] 를 읽어야 하기 때문이다. 쓰기와 검사는 instance_inactive 로
   * 거절한다(032 41.3절).
   */
  async instanceOf(tx: DocTx, instance: RecordId, use: 'read' | 'write' = 'write'): Promise<{ record: StoredRecord; content: InstanceContent; plugin: LoadedPlugin; cmp: number }> {
    const rec = (await this.history.commonState(tx)).get(instance);
    if (!rec || rec.type !== 'instance') throw new AicError('TARGET_NOT_FOUND', `Cannot find instance ${instance}`);
    const c = rec.content as InstanceContent;
    // 보관 작업으로 옮긴 화면에는 쓰지 않는다. 읽기는 그때의 이력(read_history)과 restore 가 지나므로 여기서 막지 않고, 지금 내용을 읽는 곳이 막는다
    // (conceptInstance, 032 43.5절 3번)
    if (c.movedTo && use === 'write') throw movedInstance(instance, c.movedTo);
    const plugin = this.plugins.get(c.package);
    if (!plugin) throw new AicError('INCOMPATIBLE_VERSION', `Plugin ${c.package} is not in the core`);
    if (plugin.manifest.dataVersion !== c.dataVersion) {
      throw new AicError('INCOMPATIBLE_VERSION', `Instance ${instance} has ${c.package} data version ${c.dataVersion} and the core has data version ${plugin.manifest.dataVersion}`);
    }
    if (!c.active && use === 'write') throw inactiveInstance(instance, Boolean(c.unlisted));
    // 읽기, 검사, 쓰기 모두 여기를 지난다. 알림으로 막은 플러그인의 코드는 부르지 않는다(036 18절)
    this.checkNotBlocked(plugin);
    return { record: rec, content: c, plugin, cmp: compareVersions(plugin.manifest.version, c.version) };
  }

  /** 인스턴스를 빼면 편집 인스턴스다. read 는 낮은 코드로도 돌려주고, check 는 낮은 코드를 거절한다. 지운 화면은 read 로만 돌려준다. */
  async pluginOf(tx: DocTx, instance?: RecordId, mode: Exclude<PluginMode, 'write'> = 'check'): Promise<LoadedPlugin> {
    const id = instance ?? (await this.editing(tx));
    const { content, plugin, cmp } = await this.instanceOf(tx, id, mode === 'read' ? 'read' : 'write');
    if (cmp < 0 && mode !== 'read') throw olderPlugin(id, content, plugin);
    return plugin;
  }

  /**
   * 저장 작업 하나 동안 인스턴스마다 플러그인을 한 번만 찾는다. 찾지 못하면 부를 때마다 같은 오류다. writer 를 주면
   * write 로 부를 때 더 높은 코드가 공통의 인스턴스 버전을 먼저 올린다(033 4.3절). 주지 않으면 write 는 check 와 같다.
   */
  lazyPlugin(tx: DocTx, writer?: RequestContext): PluginGetter {
    const loaded = new Map<string, Promise<LoadedPlugin>>();
    return (instance, mode = writer ? 'write' : 'read') => {
      const key = `${instance}\n${mode}`;
      let p = loaded.get(key);
      if (!p) {
        p = mode === 'write' && writer ? this.pluginForWrite(tx, writer, instance) : this.pluginOf(tx, instance, mode === 'write' ? 'check' : mode);
        loaded.set(key, p);
      }
      return p;
    };
  }

  /**
   * 쓰기 버전 검사(033 4.3절). 낮은 코드는 거절한다. 높은 코드가 처음 쓰면 그 인스턴스 record 의 version 과 digest 만 바꾸는
   * revision 을 공통에 바로 넣는다. 같은 저장 작업이므로 조작이 실패하면 함께 사라진다. 참여자 history 에는 남지 않는다.
   */
  private async pluginForWrite(tx: DocTx, ctx: RequestContext, instance: RecordId): Promise<LoadedPlugin> {
    const { record, content, plugin, cmp } = await this.instanceOf(tx, instance);
    if (cmp < 0) throw olderPlugin(instance, content, plugin);
    if (cmp > 0) {
      const after: InstanceContent = { ...content, version: plugin.manifest.version, digest: plugin.digest };
      await this.history.appendCommonRevision(
        tx,
        {
          kind: 'instance',
          participant: ctx.participant,
          tool: ctx.tool,
          cause: { upgrade: { package: content.package, from: content.version, to: plugin.manifest.version } },
          summary: `${content.package} from ${content.version} to ${plugin.manifest.version} (${instance})`,
          changes: [{ record: instance, type: 'instance', owner: null, before: record.content, after }],
        },
        [],
      );
    }
    return plugin;
  }

  /** 인스턴스마다의 플러그인. 색인을 다시 만들 때(RefIndex.rebuild) 쓴다. 버전은 보지 않는다. */
  async pluginsByInstance(tx: DocTx): Promise<(owner: RecordId) => LoadedPlugin | undefined> {
    const map = new Map<RecordId, LoadedPlugin>();
    for (const r of instanceRecords(await this.history.commonState(tx))) {
      const p = this.plugins.get((r.content as InstanceContent).package);
      if (p && !this.advisory(p)?.blocked) map.set(r.id, p);
    }
    return (owner) => map.get(owner);
  }

  /** 인스턴스의 이름. 더할 때 준 이름, 플러그인의 이름, 패키지 이름 차례다. */
  instanceTitle(content: InstanceContent): string {
    return content.title ?? this.plugins.get(content.package)?.manifest.title ?? content.package;
  }

  /**
   * 공통의 인스턴스 record 만. 인스턴스 목록, 편집 인스턴스의 이름, 제안의 목적지 이름은 이것만 있으면 되므로 records 전체를 읽지 않는다.
   * 큰 작업은 전체가 1MB 를 넘어 원격 DB 에서 aic watch 와 화면의 위쪽 줄 읽기가 그만큼 느려진다(032 22절 7번).
   */
  private async instanceState(tx: DocTx): Promise<Map<RecordId, StoredRecord>> {
    return new Map((await tx.commonRecordsOfType('instance')).map((r) => [r.id, r]));
  }

  /** 공통의 인스턴스 record 하나. 없거나 인스턴스가 아니면 undefined 다. 인스턴스 record 만 읽는다(위의 instanceState). */
  async instanceRecord(tx: DocTx, id: RecordId): Promise<StoredRecord | undefined> {
    return (await this.instanceState(tx)).get(id);
  }

  /** 작업의 인스턴스 목록(032 9절 describe_document, 10.3절). */
  async instanceInfos(tx: DocTx): Promise<InstanceInfo[]> {
    return instanceRecords(await this.instanceState(tx)).map((r) => {
      const c = r.content as InstanceContent;
      return {
        id: r.id,
        kind: instanceKind(c.package),
        package: c.package,
        version: c.version,
        dataVersion: c.dataVersion,
        title: this.instanceTitle(c),
        active: c.active,
        // 지운 화면은 removed 를 함께 싣는다(032 41.4절 2번). 보관 작업으로 옮긴 화면은 removed 대신 간 곳을 싣는다(43.4절 2번)
        ...(c.movedTo ? { movedTo: c.movedTo } : c.active ? {} : { removed: true as const }),
        // 목록에서 뺀 지운 화면은 표시를 싣는다. id 로 찾는 곳은 그대로 찾고, 목록을 보이는 곳(화면, describe_document)이 뺀다(instances-and-switching.md 9절)
        ...(c.unlisted && !c.active && !c.movedTo ? { unlisted: true as const } : {}),
        group: c.group ?? null,
        ...(c.connection ? { connection: c.connection } : {}),
        // 옮긴 화면은 이 작업에서 열지 않으므로 열리는지 알리지 않는다
        ...(c.movedTo ? {} : this.instanceNotice(c)),
      };
    });
  }

  /** 공통의 화면 그룹 record(032 43.2절). 그룹 record 는 몇 개 안 되므로 records 전체를 읽지 않는다. 차례는 order 다. */
  async groupState(tx: DocTx): Promise<StoredRecord[]> {
    return groupRecords(await tx.commonRecordsOfType(GROUP_TYPE));
  }

  /**
   * 화면 그룹 목록(032 43.2절). 그룹마다 든 화면은 옮긴 화면을 뺀 것이고 인스턴스 id 차례다. 이미 읽은 인스턴스 목록(instanceInfos)을 주면 인스턴스
   * record 를 다시 읽지 않는다. 원격 DB 에서는 문장 하나가 왕복 하나다(032 2.2절).
   */
  async groupInfos(tx: DocTx, infos?: InstanceInfo[]): Promise<GroupInfo[]> {
    const groups = await this.groupState(tx);
    if (groups.length === 0) return [];
    const instances = infos ?? (await this.instanceInfos(tx));
    // 그룹은 폴더처럼 겹친다(instances-and-switching.md 8절 6번). 나무 차례로 싣고 부모와 경로를 붙인다
    const tree = new GroupTree(groups);
    return tree.ordered().map((g) => {
      const c = g.content as GroupContent;
      const members = instances.filter((i) => i.group === g.id && !i.movedTo).map((i) => i.id);
      return { id: g.id, name: c.name, order: c.order, suggested: c.suggested === true, instances: members, parent: tree.parent(g.id), path: tree.path(g.id) };
    });
  }

  /**
   * 저장소의 작업마다 이 컴퓨터의 플러그인으로 열리지 않는 인스턴스(036 14.4절 "열리지 않는 작업 알리기"). 켤 때와 호스트 화면의
   * 플러그인 창이 부른다. 사이트에 닿지 않고 플러그인이 어디서 왔든 잡는다.
   */
  async unopenableInstances(stop: () => boolean = () => false): Promise<Array<{ document: string; documentTitle: string; instance: RecordId; title: string; notice: string }>> {
    const out: Array<{ document: string; documentTitle: string; instance: RecordId; title: string; notice: string }> = [];
    for (const d of await this.storage.listDocuments()) {
      // SQLite 의 읽기는 기다림 없이 이어지므로, 작업마다 다른 요청에 차례를 준다
      await new Promise((r) => setImmediate(r));
      if (stop()) break;
      await this.storage.transaction(d.id, async (tx) => {
        for (const r of instanceRecords(await this.history.commonState(tx))) {
          const c = r.content as InstanceContent;
          const n = this.instanceNotice(c);
          // 지운 화면과 보관 작업으로 옮긴 화면(032 43.4절 2번)은 이 작업에서 열지 않는다. screenPlugins 와 같은 조건이다
          if (n.unopenable && n.notice && c.active !== false && !c.movedTo) out.push({ document: d.id, documentTitle: d.title, instance: r.id, title: this.instanceTitle(c), notice: n.notice });
        }
      });
    }
    return out;
  }

  /**
   * 인스턴스가 이 컴퓨터의 플러그인으로 열리는지(036 9절, 14.4절). 플러그인이 없거나, 적힌 버전보다 낮거나, 데이터 버전이 다르면
   * 열리지 않는다(unopenable). 같은 버전인데 지문이 다르면 거절하지 않고 알리기만 한다. 지문이 적히지 않은 옛 인스턴스는 견주지 않는다.
   * 등록 사이트의 알림(036 18절)이 그 플러그인에 걸렸으면 그 한 줄을 붙인다. 막은 것도 열리지 않는 것으로 적지 않는다(알림이 까닭을 말한다).
   */
  instanceNotice(c: InstanceContent): { notice?: string; unopenable?: boolean } {
    if (c.package === LINK_PACKAGE) return {};
    const plugin = this.plugins.get(c.package);
    // 저장소에 적힌 곳이 이 컴퓨터의 등록 사이트가 아니면 그 곳과 명령을 알린다(plugin-source-updates 4절). 등록 사이트의 id 로 설치하라고 하지 않는다
    const away = this.pluginElsewhere(c.package);
    if (!plugin) return { unopenable: true, notice: `Plugin ${c.package} is not on this computer, so it does not open. ${away ?? `Install it with aic plugin install ${c.package}`}` };
    const v = plugin.manifest.version;
    if (plugin.manifest.dataVersion !== c.dataVersion) {
      return { unopenable: true, notice: `The instance was written with ${c.package} data version ${c.dataVersion}, and ${c.package} ${v} on this computer has data version ${plugin.manifest.dataVersion}, so it does not open` };
    }
    const cmp = compareVersions(v, c.version);
    if (cmp < 0) return { unopenable: true, notice: `The instance was written with ${c.package} ${c.version}, and this computer has ${v}, so it cannot be edited. ${away ?? `Change it with aic plugin update ${c.package}`}` };
    const advised = this.advisory(plugin)?.line;
    const changed = cmp === 0 && c.digest && c.digest !== plugin.digest ? `${c.package} ${v} is the same version as when this instance was written, but its code changed` : null;
    const notice = [changed, advised].filter(Boolean).join('. ');
    return notice ? { notice } : {};
  }

  async editingInfo(tx: DocTx): Promise<EditingInfo> {
    const id = await this.editing(tx);
    const c = (await this.instanceState(tx)).get(id)?.content as InstanceContent | undefined;
    return { id, title: c ? this.instanceTitle(c) : id, kind: c ? instanceKind(c.package) : 'concept' };
  }

  /** 화면과 AI 가 읽는 제안의 모양. */
  async proposalView(tx: DocTx, p: SwitchProposalRow): Promise<SwitchProposalView> {
    const to = (await this.instanceState(tx)).get(p.to)?.content as InstanceContent | undefined;
    return {
      id: p.id,
      from: p.from,
      to: p.to,
      toTitle: to ? this.instanceTitle(to) : p.to,
      proposedBy: p.proposedBy,
      proposedByKind: (await tx.participant(p.proposedBy))?.kind ?? 'ai',
      reason: p.reason,
      base: p.base,
      status: p.status,
      aiAnswer: p.aiAnswer ? { accept: p.aiAnswer.accept, reason: p.aiAnswer.reason, base: p.aiAnswer.base } : null,
      humanBase: p.humanAnswer?.base ?? null,
      commitRevision: p.commitRevision,
      createdAt: p.createdAt,
      closedAt: p.closedAt,
    };
  }

  async openProposalView(tx: DocTx): Promise<SwitchProposalView | null> {
    const p = await tx.openSwitchProposal();
    return p ? this.proposalView(tx, p) : null;
  }

  /**
   * 개념 읽기의 기본 인스턴스(032 3.5절). 주면 그것이고, 빼면 편집 인스턴스다. 편집 인스턴스가 외부 연결이면 개념
   * 인스턴스가 하나일 때 그것을 읽고, 둘 이상이면 instance 가 필요하다.
   */
  async conceptInstance(tx: DocTx, given?: RecordId | null): Promise<RecordId> {
    if (given) {
      const rec = (await this.history.commonState(tx)).get(given);
      if (!rec || rec.type !== 'instance') throw new AicError('TARGET_NOT_FOUND', `Cannot find instance ${given}`);
      // 보관 작업으로 옮긴 화면은 이 작업에 내용이 없다. 보관 작업에서 읽으라고 알린다(032 43.5절 3번)
      const moved = (rec.content as InstanceContent).movedTo;
      if (moved) throw movedInstance(given, moved);
      if ((rec.content as InstanceContent).package === LINK_PACKAGE) throw new AicError('INVALID_INPUT', `${given} is an external connection instance, so it has no concept`);
      return given;
    }
    const editing = await this.editing(tx);
    const all = await this.instanceInfos(tx);
    if (all.find((i) => i.id === editing)?.kind !== 'link') return editing;
    // 지운 화면은 고르지 않는다. 지운 화면을 읽으려면 instance 로 준다(032 41.3절)
    const concepts = all.filter((i) => i.kind === 'concept' && i.active);
    if (concepts.length === 1) return concepts[0].id;
    throw new AicError('INVALID_INPUT', `The editing instance ${editing} is an external connection and there are ${concepts.length} concept instances. Write instance`);
  }

  /**
   * 작업을 만든다. 처음 플러그인을 고르지 않으면 올린 패키지가 하나일 때만 그것이고, 둘 이상이면 고르라고 거절한다. 특별한
   * 플러그인은 없다(034 5절). 거절의 details 에 쓸 수 있는 플러그인 목록이 있다. storage 를 주면 그 저장소에 만든다(032 2.4절 3번).
   */
  async createDocument(ctx: { participant: ParticipantId; tool?: unknown }, input: { title: string; plugin?: string; documentId?: string; storage?: string }) {
    const available = () => ({ availablePlugins: this.availablePlugins() });
    if (input.plugin === undefined && this.plugins.size !== 1) {
      if (this.plugins.size === 0) throw new AicError('TARGET_NOT_FOUND', 'No plugin is loaded in the core');
      throw new AicError('INVALID_INPUT', `${this.plugins.size} plugins are loaded in the core. Write a package id in plugin: ${[...this.plugins.keys()].sort(compareCodeUnits).join(', ')}`, undefined, undefined, available());
    }
    const pkg = input.plugin ?? [...this.plugins.keys()][0];
    const plugin = this.plugins.get(pkg);
    if (!plugin) throw new AicError('TARGET_NOT_FOUND', `Plugin ${pkg} does not exist`, undefined, undefined, available());
    // 처음 record 를 만들려면 플러그인의 initialize 를 부른다. 알림으로 막은 플러그인으로는 만들지 않는다(036 18절)
    this.checkNotBlocked(plugin);
    // id 를 주지 않으면 doc-<번호> 를 고른다(특정 플러그인의 이름을 쓰지 않는다). 고른 뒤 만들기 전에 다른 요청이 같은 번호를 쓸 수 있으므로, 그때는 다음 번호로 다시 한다.
    // 사용자가 준 id 가 이미 있을 때만 INVALID_INPUT 이다.
    for (let attempt = 0; attempt < 100; attempt++) {
      const documentId = input.documentId ?? (await this.newDocumentId(attempt, input.storage));
      const out = await this.insertNewDocument(ctx, input, pkg, plugin, documentId);
      if (out) {
        this.onCommit(documentId, out.revision);
        return out;
      }
    }
    throw new AicError('RESOURCE_LIMIT', 'Could not pick a work id');
  }

  /** 작업 하나를 만든다. 자동으로 고른 id 가 이미 있으면 아무것도 쓰지 않고 null 이다. */
  private async insertNewDocument(
    ctx: { participant: ParticipantId; tool?: unknown },
    input: { title: string; documentId?: string },
    pkg: string,
    plugin: LoadedPlugin,
    documentId: string,
  ) {
    return this.storage.transaction(documentId, async (tx) => {
      // 영구 삭제한 작업도 documents 의 줄이 남아 그 id 를 쥔다(trash/trash.ts). 그래서 documentExists 가 아니라 줄이 있는지를 본다
      const taken = await tx.document();
      if (taken) {
        if (input.documentId) throw taken.purgedAt ? purgedWork(documentId, taken.purgedAt) : new AicError('INVALID_INPUT', `Work ${documentId} already exists`);
        return null;
      }
      await tx.insertDocument(input.title, this.now());
      // 원격 참여자가 만든 작업에는 그 참여자가 들어온다(cursor.md 13절 10번). 다른 원격 참여자는 갈래가 생겨도 사람이 켜기 전에는 들어오지 못한다
      if (ctx.participant.startsWith(REMOTE_PREFIX)) await tx.setWorkAccess(ctx.participant, true, this.now());
      const rev = await tx.nextRevisionId();
      await tx.insertBranch(COMMON, rev);
      for (const p of await tx.participants()) await tx.insertBranch(p.id, rev);
      const instance = await tx.nextId('p');
      const initial = this.runner.call(plugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]);
      for (const c of initial) {
        if (typeof c.id !== 'string' || isCoreId(c.id) || !c.id.startsWith('$')) throw new AicError('PLUGIN_FAILURE', `The first record ${String(c.id)} of the plugin must have a temporary name`);
      }
      const { resolved } = await this.assignIds(tx, new Map(initial.map((c) => [c.id, { ...c, owner: instance }])));
      const changes: ChangeRow[] = [
        {
          record: instance,
          type: 'instance',
          owner: null,
          before: null,
          after: { package: pkg, version: plugin.manifest.version, digest: plugin.digest, dataVersion: plugin.manifest.dataVersion, active: true },
        },
        ...[...resolved.values()].map((c) => ({ record: c.id, type: c.type, owner: instance, before: null, after: c.after, position: null })),
      ];
      await this.history.appendCommonRevision(
        tx,
        { id: rev, kind: 'init', parents: [], participant: ctx.participant, tool: ctx.tool, summary: `Created the work: ${input.title}`, changes },
        [],
      );
      await this.indexRefs(tx, async () => plugin, rev, changes);
      return { documentId, revision: rev, instance };
    });
  }

  async apply(ctx: RequestContext, req: OperationRequest): Promise<OperationResponse> {
    // 요청의 모양(artifact 의 id 와 keys, resolves 나 take 와 함께인지 포함)은 저장 작업 밖에서 본다(033 4.1절 검사 순서 1번).
    const problem = checkOperationRequest(req);
    if (problem) return this.failure(ctx, new AicError('INVALID_INPUT', problem));
    // 질문과 답은 공통 history 에만 쓰므로 따로 보낸다. 다른 조작과 섞은 것도 그 안에서 거절한다(questions.md 3절)
    if (req.steps.some((s) => isQuestionOp(s.op))) return applyQuestions(this, ctx, req);
    // 플러그인이 plan 의 답으로 새로 넣은 파일(PlanOk.files). 저장이 끝난 뒤 revision 알림보다 먼저 file 알림을 보내, 사람의 화면이 그 파일을
    // 읽기 전에 파일 목록을 다시 읽게 한다(add_file 과 같다). 저장 작업을 다시 돌리면 비우고 다시 모은다
    let made: string[] = [];
    const notify = (out: OperationOk) => {
      for (const id of made) this.onNotice(ctx.documentId, 'file', id);
      this.onCommit(ctx.documentId, out.revision);
    };
    return this.event(ctx, req, async (tx, plugin, merged) => {
      made = [];
      // 조작도 resolves 도 없으면 합치기만 한다(032 26절). event 가 기준까지 합쳤으므로 남길 revision 이 없다. 편집 인스턴스와
      // 상관없이 된다. 응답의 revision 은 합친 revision 이거나, 합칠 것이 없었으면 지금 마지막 revision 이다.
      if (req.steps.length === 0 && !(req.resolves && req.resolves.length > 0)) {
        const rev = merged.mergeRevision ?? (await tx.latestRevision())!;
        const n = merged.applied.length;
        const summary = merged.mergeRevision ? `Merge only: put ${counted(n, 'change')} by other participants up to base ${req.base} into the shared history (${merged.mergeRevision})` : `No changes to merge (base ${req.base})`;
        return this.success(ctx, tx, req.base, rev, { changes: [], ids: {}, created: [], summary, notices: [] }, merged);
      }
      const instance = await this.targetInstance(tx, req);
      if (ctx.turn?.do === 'give' || ctx.turn?.do === 'finish') await this.checkPersonWrote(tx, req.base, instance);
      // 바깥 표시(relay)는 사람 화면만 달고 manifest 의 중개기 항목이어야 한다. 커서보다 먼저 본다(rawdev 2026-12-09)
      const relay = req.relay !== undefined ? await this.relayCauseOf(tx, ctx, req.relay, instance) : undefined;
      // 개념 record 를 쓰는 조작만 커서가 필요하다. 메모와 작업 의도는 커서와 상관없이 쓴다(032 33절). 사람 화면이 중개기에서 받은 결과를 적는
      // 쓰기도 커서 없이 쓰고 쥔 쪽을 바꾸지 않는다. 사람이 개념을 고친 것이 아니라 화면이 받은 바깥 데이터의 기록이기 때문이다. 표시만으로 커서를
      // 피하지 못하게, 그 화면이 최근에 그 연결을 불러 성공한 때만이다. 아니면 보통의 커서 규칙을 따른다(relay.md 2절 12번, rawdev 2026-12-09)
      const relayResult = relay !== undefined && this.relayCallSeen(ctx.documentId, instance, relay.connection);
      if (!relayResult && req.steps.some((s) => !s.op.startsWith(CORE_OP_PREFIX))) await this.requireCursor(tx, ctx, { screen: instance });
      // 부딪힘을 푸는 것은 조작이 없어도 고른 내용으로 화면을 바꾼다. 커서는 보지 않지만 함께 작업의 차례는 본다
      if (req.resolves?.length) await this.conflictGate(tx, ctx, req.resolves);
      // 선택은 그 작업의 것이어야 한다. 원인에 선택 id 가 남는다(030 6.3절). 개념 화면 선택도 같은 id 계열이다(032 30절).
      if (req.selection && !(await tx.selection(req.selection)) && !(await tx.conceptSelection(req.selection))) throw new AicError('TARGET_NOT_FOUND', `Selection ${req.selection} is not in this work`);
      // 원인으로 남길 보고도 그 작업의 것이어야 한다(032 5절 "보고를 원인으로 한 조작").
      for (const id of req.reports ?? []) if (!(await tx.report(id))) throw new AicError('TARGET_NOT_FOUND', `Report ${id} is not in this work. Use a report id given by read_reports`);
      const artifact = req.artifact ? await this.passedArtifact(tx, plugin, instance, req.artifact) : undefined;
      const cause = { ...(await this.causeOf(tx, ctx, req, artifact)), ...(relay ? { relay } : {}) };
      if (req.resolves && req.resolves.length > 0) return this.applyCorrection(ctx, tx, plugin, req, cause, instance, made);
      return this.applyOps(ctx, tx, plugin, req, cause, merged, instance, artifact, made);
    }, notify);
  }

  /** 푸는 부딪힘이 걸린 화면마다 함께 작업의 차례를 본다. 메모처럼 화면의 것이 아닌 record 만이면 보지 않는다. */
  private async conflictGate(tx: DocTx, ctx: RequestContext, ids: readonly string[]): Promise<void> {
    const view = await this.history.view(tx, ctx.participant);
    const screens = new Set<RecordId | null>();
    for (const id of ids) for (const { record } of (await tx.conflict(id))?.sides ?? []) {
      const r = view.get(record);
      // 지워진 record 가 어느 화면의 것이었는지는 모르고, 화면 자신의 이름과 상태는 어느 화면의 내용도 아니다. 다른 화면의 것으로 본다
      if (!r || r.type === 'instance') screens.add(null);
      else if (r.owner !== null) screens.add(r.owner);
    }
    for (const screen of screens) await this.requireJoint(tx, ctx, { screen });
  }

  /**
   * 토론의 진행 대화가 차례를 넘기거나 끝낼 때, 기준 뒤에 사람이 그 화면에 쓴 것이 있으면 거절한다(turn-taking.md 7절, rawdev 2026-12-23). 모른 채
   * 넘어가면 그 의견은 아무도 다루지 않은 채 토론이 끝난다. 원격 사람의 것도 본다. 새 기준이면 지나가므로 되풀이되지 않는다. 합치기는 사람의 요청에
   * 붙어 와도 다른 참여자의 변경이라 보지 않는다.
   */
  private async checkPersonWrote(tx: DocTx, base: RevisionId, instance: RecordId): Promise<void> {
    const people = new Set((await tx.participants()).filter((p) => p.kind === 'human').map((p) => p.id));
    const seq = revisionSeq(base);
    const all = await tx.allRevisions();
    // 사람이 되돌려 거둔 것은 읽을 것이 남지 않는다. 기준에서는 거둔 상태였다가 뒤에 다시 한 것은 AI 가 읽지 못했으므로 본다
    const unseen = withdrawnIn(all.filter((r) => r.seq <= seq));
    const later = liveRevisions(all).filter((r) => (r.seq > seq || unseen.has(r.id)) && r.kind !== 'merge' && r.participant !== null && people.has(r.participant));
    const changesOf = await tx.changesOfRevisions(later.map((r) => r.id));
    const written = later.filter((r) => changesOf.get(r.id)?.some((c) => c.owner === instance)).map((r) => r.id);
    // 화면이 중개기에서 받은 것은 사람의 의견이 아니다(relay.md). 화면이 때마다 받아 적으면 새 기준으로도 끝없이 거절된다
    const received = await relayCauses(tx, written);
    const wrote = written.filter((id) => !received.has(id));
    if (wrote.length === 0) return;
    throw new AicError(
      'INVALID_STATE',
      `A person wrote on screen ${instance} after your base ${base} (${wrote.join(', ')}). This request changed nothing and the turn did not move. Read it with read_changes and read_concept, take it into account, and send again with the new base`,
      'person_wrote_after_base',
    );
  }

  /**
   * 조작에 건넬 결과물(033 4.1절 검사 순서 3번에서 5번). 기준 검사와 편집 인스턴스 검사는 앞에서 지났고, 쓰기 버전 검사를
   * 지난 뒤 같은 저장 작업 안에서 결과물을 찾는다. 그 작업의 것이 아니면 TARGET_NOT_FOUND, 대응에 없는 키나 빠진 장면은
   * INVALID_INPUT, 구간 글이 한도를 넘으면 RESOURCE_LIMIT 다. 모두 플러그인을 부르기 전이라 저장 작업 전체가 버려진다.
   * 지금 record 에 그 장면이 있는지는 보지 않는다. 무엇을 건너뛸지는 플러그인이 정한다.
   */
  private async passedArtifact(tx: DocTx, plugin: PluginGetter, instance: RecordId, req: { id: string; keys?: string[] }): Promise<PassedArtifact> {
    await plugin(instance, 'write');
    const a = await tx.artifact(req.id);
    if (!a) throw new AicError('TARGET_NOT_FOUND', `Output ${req.id} is not in this work`);
    if (req.keys) {
      const known = new Set(a.mapping.map((m) => m.key));
      const missing = req.keys.filter((k) => a.missing.some((m) => m.key === k));
      if (missing.length > 0) {
        throw new AicError('INVALID_INPUT', `${missing.join(', ')} are scenes not in the body of output ${a.id}, so there is no section to hand over. The section keys of this output are ${[...known].join(', ')}`, 'artifact_key_missing');
      }
      const unknown = req.keys.filter((k) => !known.has(k));
      if (unknown.length > 0) {
        throw new AicError('INVALID_INPUT', `Keys not in the mapping of output ${a.id}: ${unknown.join(', ')}. The section keys of this output are ${[...known].join(', ')}`, 'artifact_key_unknown');
      }
    }
    const sections = artifactSections((await tx.blob(a.digest)) ?? '', a.mapping, req.keys ?? null);
    const sizes = sections.map((s) => ({ key: s.key, bytes: Buffer.byteLength(s.text, 'utf8') }));
    const total = sizes.reduce((sum, s) => sum + s.bytes, 0);
    if (total > this.maxHandedTextBytes) {
      const details = { limit: this.maxHandedTextBytes, total, sections: sizes };
      const alone = sizes.filter((s) => s.bytes > this.maxHandedTextBytes);
      // 한 구간만으로 넘으면 나눠 보내도 건넬 수 없으므로 나누라고 하지 않는다.
      if (alone.length > 0) {
        throw new AicError(
          'RESOURCE_LIMIT',
          `Sections ${alone.map((s) => `${s.key} (${s.bytes} bytes)`).join(', ')} of output ${a.id} are over the limit of ${this.maxHandedTextBytes} bytes (UTF-8) for handing over one section alone. These sections cannot be handed over even if split with keys`,
          'artifact_section_too_large',
          undefined,
          details,
        );
      }
      throw new AicError(
        'RESOURCE_LIMIT',
        `The section text to hand over from output ${a.id} is ${total} bytes (UTF-8), over the limit of ${this.maxHandedTextBytes} bytes. Narrow the scope with keys and send it in parts`,
        'artifact_too_large',
        undefined,
        details,
      );
    }
    const g = await tx.generation(a.generation);
    // 건넬 값은 여기서 한 번 만들어 고정한다. 요청의 플러그인 조작마다 같은 값이 간다.
    return Object.freeze({ id: a.id, unconfirmed: g?.unconfirmed ?? false, sections: Object.freeze(sections.map((s) => Object.freeze(s))) as ArtifactSectionText[] });
  }

  /**
   * 조작이 가는 인스턴스(032 3.3절). 빼면 편집 인스턴스다. 개념 record 를 쓰는 조작(플러그인 조작)은 활성 개념 인스턴스여야 하고, 편집
   * 인스턴스가 아니어도 된다(rawdev 2026-12-11). 코어 조작(core.memo.*, core.intent.set)과 조작 없이 고르기만 하는 보정은 어느 인스턴스에서나 된다.
   */
  private targetInstance(tx: DocTx, req: OperationRequest): Promise<RecordId> {
    return this.target(tx, req.instance, req.steps.some((s) => !s.op.startsWith(CORE_OP_PREFIX)));
  }

  /**
   * 개념 record 를 쓰는 요청이 가는 인스턴스(apply_operation 의 플러그인 조작과 같은 검사). 데이터 들이기(draft_plugin_exchange.md 5.4절 1번)가 쓴다.
   * 빼면 편집 인스턴스다. 지운 화면, 옮긴 화면, 외부 연결 화면은 거절하고, 편집 인스턴스가 아닌 활성 개념 인스턴스는 된다(rawdev 2026-12-11).
   */
  writeTarget(tx: DocTx, instance?: RecordId): Promise<RecordId> {
    return this.target(tx, instance, true);
  }

  private async target(tx: DocTx, instance: RecordId | undefined, writesConcept: boolean): Promise<RecordId> {
    const editing = await this.editing(tx);
    const common = await this.history.commonState(tx);
    if (instance !== undefined) {
      const rec = common.get(instance);
      if (!rec || rec.type !== 'instance') throw new AicError('TARGET_NOT_FOUND', `Cannot find instance ${instance}`);
    }
    const target = instance ?? editing;
    const content = common.get(target)?.content as InstanceContent | undefined;
    // 지운 화면의 개념은 고치지 않는다(032 41.3절). 지운 화면으로는 옮길 수도 없으므로 옮기라는 안내보다 먼저 알린다. 보관 작업으로 옮긴 화면은
    // 그 작업에서 고친다(43.5절 3번)
    if (writesConcept && content?.movedTo) throw movedInstance(target, content.movedTo);
    if (writesConcept && content && !content.active) throw inactiveInstance(target, Boolean(content.unlisted));
    // 외부 연결 인스턴스는 개념 record 가 없다(032 13.2절). 편집 인스턴스가 외부 연결이면 instance 로 개념 인스턴스를 준다.
    // 편집 인스턴스가 아닌 활성 개념 인스턴스는 옮기지 않고 instance 로 바로 고친다(rawdev 2026-12-11). 사람의 화면은 옮겨 가지 않는다
    if (writesConcept && content?.package === LINK_PACKAGE) {
      if (target !== editing) throw new AicError('INVALID_INPUT', `${target} is an external connection instance, so it has no concept to edit. Give the id of a concept instance in instance`);
      const info = await this.editingInfo(tx);
      throw new AicError(
        'INVALID_STATE',
        `The current editing instance ${info.id} ${info.title} is an external connection, so it has no concept to edit. To edit a concept screen, give its instance id in instance. Memos and work intent can be used from anywhere`,
        'not_editing_instance',
        undefined,
        undefined,
        { editing: info, ...(await this.proposalExtra(tx)) },
      );
    }
    return target;
  }

  /**
   * 화면을 바꾸거나 밖으로 보내는 AI 의 쓰기 앞에서 부른다(joint-work.md). 함께 작업에 든 대화가 자기 차례와 일에 맞지 않으면 거절한다. 사람은 보지 않는다. 커서가 필요한 쓰기는
   * requireCursor 가 부르고, 커서 없이 화면을 바꾸는 쓰기는 따로 부른다. screen 은 바꿀 화면이고, 새 화면이나 여러 화면이면 null 이다. path 는
   * 화면의 내용을 쓸 파일(kind 가 file 일 때)이다.
   */
  async requireJoint(tx: DocTx, ctx: RequestContext, want: { screen: RecordId | null; kind?: JointWant['kind']; path?: string }): Promise<void> {
    const no = this.jointGate(ctx.documentId, ctx.connection?.session ?? null, { screen: want.screen, kind: want.kind ?? 'screen', ...(want.path === undefined ? {} : { path: want.path }), turn: ctx.turn !== undefined });
    if (no && (await this.cursorParty(tx, ctx)).kind !== 'human') throw no;
  }

  /**
   * 커서가 필요한 쓰기 앞에서 부른다(032 33절, 47절). 개념 record 를 쓰는 조작, 되돌리기, 옮기기, 외부 연결의 보내기와 갱신과 관찰이다.
   * 커서가 비어 있거나 이미 그 쪽에 있으면 된다. 비어 있으면 그 쪽이 쥔다. AI 도 묻지 않는다. 다른 쪽이 쥐고 있으면 거절하고 쥔 쪽에게 요청을
   * 접수한다(cursorGate). 거절은 모두 아무것도 저장하지 않는다. 메모와 작업 의도, 읽기, 생성, 열린 제안에 대한 답은 부르지 않는다.
   */
  async requireCursor(tx: DocTx, ctx: RequestContext, want: { screen: RecordId | null; kind?: JointWant['kind'] }): Promise<void> {
    await this.requireJoint(tx, ctx, want);
    if (!this.cursorOn) return;
    const party = await this.cursorParty(tx, ctx);
    await this.cursorGate(ctx, party, async (more = {}) => ({ editing: await this.editingInfo(tx), cursor: this.cursors.view(ctx.documentId, ctx), ...more }));
    if (party.kind !== 'human') this.cursors.take(ctx.documentId, ctx.participant, ctx.connection);
    else if (this.cursors.takeByPerson(ctx.documentId, ctx.participant, party.name)) ctx.onCursorTaken?.();
  }

  /** 커서를 쥐거나 요청하는 쪽. 참여자의 종류와 이름은 그 작업의 저장 작업에서 읽는다. 모르는 참여자는 AI 로 본다(지금과 같다). */
  private async cursorParty(tx: DocTx, ctx: RequestContext): Promise<CursorParty> {
    const row = await tx.participant(ctx.participant);
    return { kind: row?.kind ?? 'ai', participant: ctx.participant, ...(ctx.connection ? { connection: ctx.connection } : {}), name: row?.name ?? ctx.participant };
  }

  /**
   * 그 쪽이 지금 커서를 쥐거나 이미 쥐고 있으면 돌아오고, 아니면 거절한다(032 47절).
   * - 사람: AI 가 쥐고 있으면 cursor_with_ai 로 거절하고 그 AI 대화에 요청을 접수한다. 요청은 그 대화의 다음 응답에 실린다.
   * - AI: 사람이 강제로 가져간 뒤 다시 읽지 않았으면 cursor_taken, 다른 AI 대화가 쥐고 그 연결이 열려 있으면 cursor_with_other_ai 다. 둘 다
   *   요청을 접수하지 않는다(지금과 같다).
   * - 다른 사람이 쥐고 있으면 AI 는 cursor_with_person, 사람은 cursor_with_other_person 으로 거절하고 쥔 사람에게 요청을 접수한다. 쥔 사람이 그
   *   쪽의 요청을 거절했으면 이번 한 번은 cursor_request_declined 이고 요청을 접수하지 않는다.
   * - 커서를 바로 넘기는 설정(cursorToAi)이 켜져 있으면, 사람이 쥔 커서는 AI 의 쓰기를 막지 않는다. 앞의 거절 표시는 넘어갈 때 지워진다. 도는
   *   토론에서 차례를 쥔 AI 면 쥔 사람이 오래 고치지 않았을 때도 같다(discussionTurn).
   * - 도는 토론에서 차례를 쥔 AI 에게 하는 거절은 대화창에서 사용자를 부르지 말고 기다리라고 한다. 커서가 풀리면 코어가 깨운다.
   * 거절에는 cursor(그 쪽에서 본 모양)와 접수한 요청(cursorRequest)을 싣는다.
   */
  private async cursorGate(ctx: RequestContext, party: CursorParty, extra: (more?: object) => Promise<object>): Promise<void> {
    const doc = ctx.documentId;
    const c = this.cursors;
    const turn = party.kind === 'ai' ? this.discussionTurn(doc, party.connection?.session ?? null) : null;
    const refuse = async (text: string, reason: string, request: CursorRequestView | null = null) =>
      new AicError('INVALID_STATE', text, reason, undefined, undefined, (await extra(request ? { cursorRequest: request } : {})) as AicError['extra']);
    if (party.kind === 'human') {
      if (c.heldByAi(doc)) {
        const request = c.request(doc, party);
        const label = c.view(doc).label;
        throw await refuse(
          `The AI is working.${label ? ` ${label} is editing.` : ''} The cursor comes back when it finishes. A request for the cursor was sent to the AI; it sees the request in its next response and gives the cursor back with done. To not wait, press [Force take back]. To stop the work, stop the AI in the AI chat. Memos can be used even now`,
          'cursor_with_ai',
          request,
        );
      }
    } else {
      if (c.mustReread(doc, party.participant, party.connection)) {
        const by = c.forcedBy(doc);
        // 도는 토론에서는 사람의 말을 기다리지 않는다. 커서가 아직 그 사람의 것이면 깨울 때까지 기다리고, 아니면 다시 읽고 바로 보낸다
        const waits = turn === 'waits' && c.heldByPerson(doc) !== null;
        throw await refuse(
          turn ? `The person took the cursor${by ? ` (${by.name} pressed Force take back)` : ''}. This request changed nothing. ${waits ? `${DISCUSSION_WAITS}. When it does, first read what the person changed with read_changes` : 'Read what the person changed with read_changes, then send your text again. Ask and report nothing in the chat'}` :
          `The person took the cursor${by ? ` (${by.name} pressed Force take back)` : ''}. This request changed nothing. Stop what you were doing, read what the person changed with read_changes, then tell the person how far you got. Send again only when the person tells you to continue`,
          'cursor_taken',
        );
      }
      // 모든 AI 가 참여자 하나라서 대화마다 가른다(33절 12번). 쥔 대화의 연결이 닫혔으면 이 대화가 쥔다
      const other = c.heldByOther(doc, party.participant, party.connection);
      // 대화창에 먼저 알리라는 말을 맨 앞에 둔다(rawdev 2026-12-10). 뒤의 말만 따르고 말없이 턴을 끝내는 AI 가 있었다
      if (other) {
        throw await refuse(
          turn ? `Another AI conversation${other.label ? `, ${other.label},` : ''} is editing this work and holds the cursor. This request changed nothing. ${DISCUSSION_WAITS}` :
          `Tell your user now, in the chat, that another AI conversation${other.label ? `, ${other.label},` : ''} is editing this work and holds the cursor, and that they can press [Force take back] on the screen if you should go on now. This request changed nothing. Wait until it finishes, or until the person has taken the cursor back, then send again. Memos can be used even now`,
          'cursor_with_other_ai',
        );
      }
    }
    const person = c.heldByOtherPerson(doc, party.participant);
    if (!person) return;
    if (party.kind === 'ai' && (this.cursorToAi() || turn === 'passes')) {
      const quiet = !this.cursorToAi();
      if (quiet) c.noteReturned(doc);
      this.logPassed(doc, person.name, party.connection ? c.label(party.connection) : party.participant, quiet);
      ctx.onCursorPassed?.(person.name, quiet);
      return;
    }
    if (c.takeDeclined(doc, party.participant, party.connection)) {
      throw await refuse(
        party.kind === 'ai'
          ? turn ? `${person.name} is editing this work and declined your request for the cursor. This request changed nothing. ${DISCUSSION_WAITS}` : `Tell your user now, in the chat, that ${person.name} declined your request for the cursor. This request changed nothing. Trying again sends a new request. Memos can be used even now`
          : `${person.name} declined the request for the cursor. This request changed nothing. Trying again sends a new request. Memos can be used even now`,
        'cursor_request_declined',
      );
    }
    // 같은 대화의 요청이 이미 사람에게 가 있다(rawdev 2026-12-11). 다시 보내도 요청은 하나라 사람에게 더 가는 것이 없는데, 허락을 기다리지 않고
    // 되풀이하는 AI 가 있었다. 처음 거절과 글을 달리해 다시 보내지 말고 차례를 끝내라고 적는다
    const again = party.kind === 'ai' && c.requestPending(doc, party.participant, party.connection);
    const request = c.request(doc, party);
    // 턴을 끝낸 AI 대화는 사람이 [Allow] 를 누르면 그 대화의 watch 가 깨운다(rawdev 2026-12-09). 받은 커서를 쓰지 않고 두지 않게 함께 적는다.
    // 대화창에 기다린다고 알리라는 말을 맨 앞에 둔다(rawdev 2026-12-10). 그 말이 watch 의 말 뒤에 있을 때 Codex 가 알리지 않았다(까닭은 기록으로 확인하지 않았다)
    if (party.kind === 'ai') {
      throw await refuse(
        turn
          ? `${person.name} is editing this work on the screen and holds the cursor. This request changed nothing. ${DISCUSSION_WAITS}`
          : again
          ? `Tell your user now, in the chat, that you are still waiting for ${person.name} to allow your edit, then end your turn. Your request for the cursor is already waiting on ${person.name}'s screen; this request changed nothing and sent nothing new. Do not send it again: sending again does not reach ${person.name} sooner. When it is allowed, the watch of your conversation wakes you; then continue, or call done right away if nothing is left. Memos can be used even now`
          : `Tell your user now, in the chat, that you are waiting for ${person.name} to allow your edit (a request for the cursor was sent to ${person.name}'s screen). ${person.name} is editing this work on the screen and holds the cursor; this request changed nothing. Send again when it is allowed. If you end your turn, the watch of your conversation wakes you when it is allowed; then continue, or call done right away if nothing is left. Memos can be used even now`,
        'cursor_with_person',
        request,
      );
    }
    throw await refuse(
      `${person.name} is editing this work and holds the cursor. This request changed nothing. A request for the cursor was sent to ${person.name}; the cursor comes to you when ${person.name} allows it. Memos can be used even now`,
      'cursor_with_other_person',
      request,
    );
  }

  private logPassed(documentId: string, from: string, to: string, quiet = false): void {
    this.cursorLog(`Cursor: work ${documentId} passed from ${from} to ${to} without [Done], because ${quiet ? 'an AI discussion was waiting for it and nothing was edited for a while' : 'the setting "Pass the cursor when an AI asks" is on'}`);
  }

  /** 도는 토론이 기다리는데 쥔 사람이 오래 고치지 않은 커서를 빈 상태로 돌린다(cursor.md 6절 9번). 기다리던 AI 는 커서 알림을 받은 서버가 깨운다. */
  returnQuietCursor(documentId: string): void {
    const name = this.cursorOn ? this.cursors.returnQuiet(documentId) : null;
    if (name) this.cursorLog(`Cursor: work ${documentId} was given back for ${name}, because an AI discussion was waiting for it and nothing was edited for a while`);
  }

  /** 커서를 바로 넘기는 설정을 켰다. 이미 허락을 기다리는 AI 의 요청을 작업마다 하나씩 수락한다. */
  passWaitingCursors(): void {
    if (!this.cursorOn) return;
    for (const p of this.cursors.allowWaitingAi()) this.logPassed(p.documentId, p.from, p.to);
  }

  /** 화면의 커서 버튼을 누른 사람. 그 작업의 사람 참여자만 된다. */
  private async screenPerson(ctx: RequestContext): Promise<CursorParty> {
    return this.storage.transaction(
      ctx.documentId,
      async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        const party = await this.cursorParty(tx, ctx);
        if (party.kind !== 'human') throw new AicError('PERMISSION_DENIED', 'The person takes the cursor on the screen. The AI gives it back by writing done on its last request');
        return party;
      },
      { readOnly: true },
    );
  }

  /**
   * [Force take back](032 47절 6-1번, 지금까지의 [Take back]). 화면이 확인 창을 거친 뒤 부른다. AI 가 쥐고 있을 때만 가져오고, 그 작업의 사람
   * 참여자 누구나 한다(원격 사람도). 가져온 사람이 쥐고, 그 작업에 요청을 보낸 AI 대화는 다시 읽어야 쓴다. 누가 가져갔는지 코어의 기록(cursorLog)
   * 에 한 줄 남기고, 그 AI 의 cursor_taken 거절 글에 적는다. 사람이 쥔 커서는 가져오지 않고 cursor_with_other_person 으로 거절한다(요청은
   * [Edit] 으로 한다). 빈 상태이거나 이미 자기가 쥐었으면 그대로다.
   */
  async takeCursorBack(ctx: RequestContext): Promise<{ ok: true; cursor: CursorView; taken: boolean } | OperationFail> {
    try {
      const party = await this.screenPerson(ctx);
      const person = this.cursors.heldByOtherPerson(ctx.documentId, ctx.participant);
      if (person) {
        throw new AicError(
          'INVALID_STATE',
          `${person.name} is editing this work and holds the cursor. A cursor held by a person is not taken back by force. Press [Edit] to send a request`,
          'cursor_with_other_person',
          undefined,
          undefined,
          { cursor: this.cursors.view(ctx.documentId, ctx) },
        );
      }
      const from = this.cursors.holderOf(ctx.documentId);
      const taken = this.cursors.takeBack(ctx.documentId, { participant: party.participant, name: party.name });
      if (taken && from) this.cursorLog(`Cursor: ${party.name} (${party.participant}) pressed Force take back on work ${ctx.documentId}; ${from.label ?? from.participant} had the cursor`);
      return { ok: true, cursor: this.cursors.view(ctx.documentId, ctx), taken };
    } catch (e) {
      return this.failure(ctx, e);
    }
  }

  /**
   * 화면의 다른 커서 버튼(032 47절). 그 작업의 사람 참여자만 한다. 저장하지 않는 상태라 기준이 없다. changed 는 무엇이 바뀌었는지다.
   * - edit([Edit]): 비어 있으면 쥔다. 다른 쪽이 쥐고 있으면 가져오지 않고, 쓰기와 같이 거절하며 요청을 접수한다.
   * - done([Done]): 자기가 쥐고 있으면 빈 상태로 돌린다.
   * - allow, decline([Allow], [Not now]): 쥔 사람이 request 의 요청에 답한다. 수락하면 요청한 쪽이 쥔다.
   * - cancel([Cancel]): 자기가 보낸 요청을 거둔다.
   * - editing: 화면이 고치는 기미를 알린다. 쥔 쪽은 바뀌지 않고, 도는 토론이 커서를 거두는 때만 미뤄진다.
   * 커서를 끈 코어에서는 아무것도 바꾸지 않는다.
   */
  async cursorAction(ctx: RequestContext, input: { action: 'edit' | 'done' | 'allow' | 'decline' | 'cancel' | 'editing'; request?: string }): Promise<{ ok: true; cursor: CursorView; changed: boolean } | OperationFail> {
    try {
      const party = await this.screenPerson(ctx);
      const doc = ctx.documentId;
      const answer = (changed: boolean) => ({ ok: true as const, cursor: this.cursors.view(doc, ctx), changed });
      if (!this.cursorOn) return answer(false);
      switch (input.action) {
        case 'edit':
          await this.cursorGate(ctx, party, async (more = {}) => ({ cursor: this.cursors.view(doc, ctx), ...more }));
          return answer(this.cursors.takeByPerson(doc, party.participant, party.name));
        case 'done':
          return answer(this.cursors.giveBack(doc, party.participant));
        case 'cancel':
          return answer(this.cursors.cancelRequest(doc, party.participant));
        case 'editing':
          this.cursors.editing(doc, party.participant);
          return answer(false);
        case 'allow':
        case 'decline': {
          const id = input.request ?? '';
          const done = input.action === 'allow' ? this.cursors.allow(doc, party.participant, id) : this.cursors.decline(doc, party.participant, id);
          if (!done) throw new AicError('INVALID_STATE', 'There is no such request for a cursor you hold. Read the cursor again', 'cursor_request_unknown', undefined, undefined, { cursor: this.cursors.view(doc, ctx) });
          return answer(true);
        }
      }
    } catch (e) {
      return this.failure(ctx, e);
    }
  }

  /** 커서 알림의 id. 쥔 쪽의 종류이고 빈 상태는 empty 다. */
  private cursorNoticeId(documentId: string): string {
    return this.cursors.view(documentId).holder ?? 'empty';
  }

  /**
   * 작업에 매인 요청의 문(cursor.md 13절 10번). 서버의 /api/documents/<id>/... 와 /api/capabilities, MCP 의 작업 도구가 요청마다 먼저 부른다. 원격
   * 참여자가 그 작업의 목록에 없으면 PERMISSION_DENIED(not_on_work_list)로 거절하고, 휴지통의 작업이면 거절하고(refuseTrashed), 원격 참여자의
   * 갈래가 없으면 만든다(joinWork). 목록을 휴지통보다 먼저 보아 목록에 없는 원격 참여자에게는 휴지통에 있는지도 알리지 않는다.
   */
  async enterWork(documentId: string, participant: ParticipantId): Promise<void> {
    await this.requireWorkAccess(documentId, participant);
    await this.refuseTrashed(documentId);
    await this.makeRemoteBranch(documentId, participant);
  }

  /**
   * 원격 참여자가 그 작업에 들어오는가(cursor.md 13절 10번). 작업 목록(/api/home, list_documents, 선택창의 작업물 목록)이 들어올 수 있는 작업만
   * 보이려고 쓴다. 기본 참여자는 늘 true 다. 읽지 못하면 false 다.
   */
  async mayEnter(documentId: string, participant: ParticipantId): Promise<boolean> {
    return this.workAccess.allows(documentId, participant).catch(() => false);
  }

  /** 원격 참여자가 그 작업의 목록에 없으면 거절한다. 갈래가 있어도 목록을 본다. 기본 참여자는 아무것도 하지 않는다. */
  async requireWorkAccess(documentId: string, participant: ParticipantId): Promise<void> {
    if (!participant.startsWith(REMOTE_PREFIX)) return;
    if (await this.workAccess.allows(documentId, participant)) return;
    throw new AicError(
      'PERMISSION_DENIED',
      `You cannot enter work ${documentId}. The person on the computer that runs the core turns works on for each participant with [Participants] at the top of the work. Ask that person, or use another work from list_documents`,
      NOT_ON_WORK_LIST,
      undefined,
      { document: documentId },
    );
  }

  /**
   * 원격 참여자를 작업에 들인다(cursor.md 13절 10번). 목록에 없으면 거절하고, 있으면 갈래가 없을 때 만든다(makeRemoteBranch). 작업 목록처럼 휴지통을
   * 따로 보는 곳이 쓴다. 기본 참여자는 아무것도 하지 않는다.
   */
  async joinWork(documentId: string, participant: ParticipantId): Promise<void> {
    await this.requireWorkAccess(documentId, participant);
    await this.makeRemoteBranch(documentId, participant);
  }

  /**
   * 원격 참여자가 이미 있는 작업에 처음 들어온다(032 47절 8번 가). 엔진은 작업을 만들 때 그때의 참여자에게만 갈래를 만드므로, 그 뒤에 더한
   * 참여자는 갈래가 없어 모든 요청이 PERMISSION_DENIED 로 거절된다. 갈래가 없으면 공통 history 의 끝에서 만든다. 다른 참여자의 합쳐지지 않은
   * revision 이 아니라 공통의 끝이어야 남의 작업 중인 변경을 자기 것으로 들이지 않는다. 설정의 참여자 화면에서 더한 원격 참여자(remote-<n>)만
   * 들이고, 그 작업의 목록에 있는지는 부르는 쪽(enterWork, joinWork)이 먼저 본다. 기본 참여자(human-1, ai-1)는 작업을 만들 때 늘 갈래가 있고, 그
   * 밖에 저장소에 따로 넣은 참여자는 지금처럼 작업의 참여자가 아니면 거절된다(유효한 키여도 갈래가 없는 작업은 읽지 못한다). 갈래를 만든 작업과
   * 참여자는 메모리에 두어 다시 읽지 않는다(목록은 요청마다 본다). 없는 작업이나 모르는 참여자는 아무것도 하지 않고, 이어지는 요청이 제 거절을 낸다.
   */
  private async makeRemoteBranch(documentId: string, participant: ParticipantId): Promise<void> {
    if (!participant.startsWith(REMOTE_PREFIX)) return;
    if (this.joined.get(documentId)?.has(participant)) return;
    const done = await this.storage.transaction(documentId, async (tx) => {
      if (!(await tx.documentExists()) || !(await tx.participant(participant))) return false;
      if (!(await tx.branch(participant))) await tx.insertBranch(participant, await this.history.commonEnd(tx));
      return true;
    });
    if (!done) return;
    const set = this.joined.get(documentId) ?? new Set<ParticipantId>();
    set.add(participant);
    this.joined.set(documentId, set);
  }

  /**
   * 휴지통의 작업(in_trash)이나 영구 삭제한 작업(purged)이면 거절한다(trash/trash.ts, rawdev 2026-12-11). 작업에 매인 요청이 먼저 부른다(서버의
   * /api/documents/<id>/... 와 MCP 의 작업 도구). 메모리에 둔 것(trashMarks)으로 보므로 요청마다 DB 에 묻지 않는다. 되살리기와 영구 삭제는 사람만
   * 화면에서 한다.
   */
  async refuseTrashed(documentId: string): Promise<void> {
    const mark = await this.trashMarks.mark(documentId);
    if (!mark) return;
    if (mark.purgedAt) throw purgedWork(documentId, mark.purgedAt);
    const at = mark.deletedAt!;
    throw new AicError(
      'INVALID_STATE',
      `Work ${documentId} is in the trash, so it cannot be opened or changed. Only the person can restore it, from the trash below the work list on the screen. Ask the person, or use another work from list_documents`,
      'in_trash',
      undefined,
      { document: documentId, deletedAt: at },
    );
  }

  /**
   * 영구 삭제한 작업의 메모리를 지운다(trash/trash.ts). 그 id 는 다시 쓰지 않지만, 없는 작업의 기억(원격 참여자의 갈래를 만든 것, 화면에서 고른 것,
   * 작업 폴더의 주인과 폴더 기록)을 들고 있지 않으려는 것이다. 커서는 그대로 둔다. 휴지통으로 옮길 때 AI 가 쥔 커서와 열린 화면이 없었고, 사람의
   * 커서는 화면이 닫히면 저절로 풀린다.
   */
  forgetWork(documentId: string): void {
    this.joined.delete(documentId);
    this.picks.forget(documentId);
    this.workFolders?.forgetWork(documentId);
  }

  /**
   * 작업에 붙어 있는 참여자(032 47절). 화면이 위쪽 줄의 표시로, AI 가 describe_document 로 읽는다. 사람은 그 사람의 키로 작업의 알림을 받는
   * 화면이 있는 참여자이고, AI 는 코어를 켠 뒤 이 작업에 요청을 보냈고 MCP 연결이 열려 있는 대화다. 오래 요청이 없는 AI 대화는 빠진다(커서의
   * conversations, rawdev 2026-12-11). 커서를 쥔 쪽은 붙어 있지 않아도 넣는다.
   * 사람이 먼저이고 id 차례, AI 대화는 처음 본 차례다. self 는 읽는 쪽 자신이다. 주소와 키는 싣지 않는다. 이름은 그 작업의 저장 작업에서 읽는다.
   */
  async presenceRows(tx: DocTx, viewer: { documentId: string; participant: ParticipantId; connection?: RequestConnection }): Promise<PresenceView[]> {
    const documentId = viewer.documentId;
    const holder = this.cursors.holderOf(documentId);
    const people = this.presence.people(documentId);
    if (holder?.kind === 'human' && !people.includes(holder.participant)) people.push(holder.participant);
    const ai = this.cursors.conversations(documentId);
    if (holder?.kind === 'ai' && !ai.some((c) => c.participant === holder.participant && c.session === holder.session)) {
      ai.push({ participant: holder.participant, session: holder.session, label: holder.label, doing: holder.doing });
    }
    if (people.length === 0 && ai.length === 0) return [];
    const names = new Map((await tx.participants()).map((p) => [p.id, p.name]));
    const nameOf = (id: ParticipantId) => names.get(id) ?? id;
    const rows: PresenceView[] = people.map((p) => ({
      participant: p,
      kind: 'human',
      name: nameOf(p),
      holding: holder?.kind === 'human' && holder.participant === p,
      self: viewer.participant === p,
    }));
    // 같은 대화가 새 세션으로 다시 붙었으면 옛 세션의 요청도 그 대화의 줄이 자기 줄이다(rawdev 2026-12-11)
    const viewerSession = viewer.connection ? this.cursors.sessionNow(viewer.connection.session) : null;
    for (const c of ai) {
      rows.push({
        participant: c.participant,
        kind: 'ai',
        name: nameOf(c.participant),
        ...(c.label !== null ? { label: c.label } : {}),
        holding: holder?.kind === 'ai' && holder.participant === c.participant && holder.session === c.session,
        self: viewer.participant === c.participant && viewerSession === c.session,
        ...(c.doing ? { doing: c.doing } : {}),
      });
    }
    return rows;
  }

  /** 열린 제안이 있으면 응답에 싣는 칸. */
  async proposalExtra(tx: DocTx): Promise<{ switch_proposal?: SwitchProposalView }> {
    const open = await this.openProposalView(tx);
    return open ? { switch_proposal: open } : {};
  }

  /**
   * 인스턴스 더하기(032 3.2절). 다른 요청과 같이 요청자의 기준까지 합친 뒤, 인스턴스 record 와 플러그인의 처음 record 를
   * 공통 history 에 바로 넣는다(kind instance). 옮기지 않는다. 개념 인스턴스는 코어에 올린 패키지로, 외부 연결 인스턴스는
   * 이 컴퓨터의 연결 정의에 있는 이름(connection)으로 더한다.
   */
  async addInstance(ctx: RequestContext, req: AddInstanceRequest, opts: { byPerson?: boolean } = {}): Promise<OperationResponse> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    if (req.title !== undefined && (typeof req.title !== 'string' || req.title.trim() === '')) return this.failure(ctx, new AicError('INVALID_INPUT', 'title must be non-empty text'));
    const badGroup = req.group !== undefined ? groupPathProblem(req.group) : null;
    if (badGroup) return this.failure(ctx, badGroup);
    if (opts.byPerson) {
      // 사람의 화면 더하기(rawdev 2026-12-19)는 설치한 플러그인의 개념 화면만 더하고, 넣을 그룹은 있는 그룹의 id 만 받는다. 그룹을 새로 만드는 것은 [새 그룹] 이다
      if (req.connection !== undefined || req.package === LINK_PACKAGE) return this.failure(ctx, new AicError('INVALID_INPUT', 'The person adds external connection screens from the connection on the screen'));
      if (req.group !== undefined && !/^g\d+$/.test(req.group.trim())) return this.failure(ctx, new AicError('INVALID_INPUT', 'group must be an existing group id'));
      if (req.title !== undefined && req.title.trim().length > INSTANCE_TITLE_MAX) return this.failure(ctx, new AicError('INVALID_INPUT', `title is up to ${INSTANCE_TITLE_MAX} characters`));
    }
    if (req.connection !== undefined) return this.addLinkInstance(ctx, req);
    if (req.package === LINK_PACKAGE) return this.failure(ctx, new AicError('INVALID_INPUT', 'An external connection instance is added with the connection name in connection'));
    if (typeof req.package !== 'string' || req.package === '') return this.failure(ctx, new AicError('INVALID_INPUT', 'package is required'));
    return this.event(ctx, req, async (tx, _plugin, merged) => {
      if (opts.byPerson) await this.requirePerson(tx, ctx, PERSON_ADDS_SCREEN);
      await this.requireJoint(tx, ctx, { screen: null });
      const plugin = this.plugins.get(req.package!);
      if (!plugin) throw new AicError('TARGET_NOT_FOUND', `Plugin ${req.package} is not in the core`);
      this.checkNotBlocked(plugin);
      // 사람의 화면 더하기는 다른 쪽(AI 대화나 다른 사람)이 커서를 쥐었으면 다른 사람의 쓰기처럼 거절하고 쥔 쪽에게 요청을 접수한다. 빈 커서는 쥐지
      // 않는다. AI 의 add_instance 처럼 화면을 더하는 것은 개념을 고치는 일이 아니고, 쥐면 사람이 [Done] 을 누를 때까지 AI 가 새 화면을 채우지 못한다
      if (opts.byPerson && this.cursorOn) {
        const party = await this.cursorParty(tx, ctx);
        await this.cursorGate(ctx, party, async (more = {}) => ({ editing: await this.editingInfo(tx), cursor: this.cursors.view(ctx.documentId, ctx), ...more }));
      }
      // 그룹을 먼저 정한다. 없는 그룹 id 는 아무것도 쓰기 전에 거절한다(032 43.2절 3번)
      const group = req.group !== undefined ? await this.groupForNew(tx, req.group) : null;
      const instance = await tx.nextId('p');
      const initial = this.runner.call(plugin, 'initialize', [{}, { tempNames: [], stepIndex: 0 }]);
      for (const c of initial) {
        if (typeof c.id !== 'string' || isCoreId(c.id) || !c.id.startsWith('$')) throw new AicError('PLUGIN_FAILURE', `The first record ${String(c.id)} of the plugin must have a temporary name`);
      }
      const { resolved } = await this.assignIds(tx, new Map(initial.map((c) => [c.id, { ...c, owner: instance }])));
      const content: InstanceContent = {
        package: req.package!,
        version: plugin.manifest.version,
        digest: plugin.digest,
        dataVersion: plugin.manifest.dataVersion,
        active: true,
        ...(req.title ? { title: req.title.trim() } : {}),
        ...(group ? { group: group.group } : {}),
      };
      const changes: ChangeRow[] = [
        ...(group?.created ?? []),
        { record: instance, type: 'instance', owner: null, before: null, after: content },
        ...[...resolved.values()].map((c) => ({ record: c.id, type: c.type, owner: instance, before: null, after: c.after, position: null })),
      ];
      const summary = `Instance added: ${instance} ${this.instanceTitle(content)} (${content.package} ${content.version})${group ? groupText(group) : ''}`;
      const cause = { addInstance: { instance, package: content.package, title: req.title ?? null, ...groupCause(group) } };
      const rev = await this.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
      await this.indexRefs(tx, async () => plugin, rev, changes);
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: changes.map((c) => c.record), summary, notices: [] }, merged);
      return { ...out, instance };
    });
  }

  /**
   * 인스턴스 이름 바꾸기(032 24절). 인스턴스 record 의 title 만 바꾸는 revision 을 더하기처럼 공통 history 에 바로 넣는다
   * (kind instance). 인스턴스 record 는 공통에만 있으므로 부딪힘이 없고, 편집 인스턴스가 아니어도 된다. 옮기지 않는다.
   */
  async renameInstance(ctx: RequestContext, req: RenameInstanceRequest): Promise<OperationResponse> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    if (typeof req.instance !== 'string' || req.instance === '') return this.failure(ctx, new AicError('INVALID_INPUT', 'instance is required'));
    if (typeof req.title !== 'string' || req.title.trim() === '') return this.failure(ctx, new AicError('INVALID_INPUT', 'title must be non-empty text'));
    if (req.title.trim().length > INSTANCE_TITLE_MAX) return this.failure(ctx, new AicError('INVALID_INPUT', `title is up to ${INSTANCE_TITLE_MAX} characters`));
    return this.event(ctx, req, async (tx, _plugin, merged) => {
      await this.requireJoint(tx, ctx, { screen: null });
      const record = (await this.history.commonState(tx)).get(req.instance);
      if (!record || record.type !== 'instance' || record.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${req.instance} is not in this work`);
      const before = record.content as InstanceContent;
      // 보관 작업으로 옮긴 화면의 이름은 보관 작업에서 바꾼다(032 43.4절 2번)
      if (before.movedTo) throw movedInstance(req.instance, before.movedTo);
      const title = req.title.trim();
      const from = this.instanceTitle(before);
      if (before.title === title) throw new AicError('INVALID_INPUT', `Instance ${req.instance} is already named "${title}"`);
      const after: InstanceContent = { ...before, title };
      const changes: ChangeRow[] = [{ record: req.instance, type: 'instance', owner: null, before, after }];
      const summary = `Instance renamed: ${req.instance} from "${from}" to "${title}"`;
      const rev = await this.history.appendCommonRevision(
        tx,
        { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause: { renameInstance: { instance: req.instance, from: before.title ?? null, title } }, summary, changes },
        [],
      );
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [] }, merged);
      return { ...out, instance: req.instance };
    });
  }

  /**
   * 화면 지우기와 되살리기(032 41절). 인스턴스 record 의 active 만 바꾸는 revision 을 이름 바꾸기처럼 공통 history 에 바로 넣는다
   * (kind instance). 그 화면의 record 는 지우지 않으므로 되살리면 지우기 전과 같은 화면이 돌아온다. 사람과 AI 가 한다(rawdev
   * 2026-12-12). 호스트 API 는 AI 키를 403 으로 막고, AI 는 MCP 의 remove_instance(deactivateInstances)와 restore_instance 로 한다. 지우지 않는
   * 경우는 41.2절의 표이고 그 글은 REMOVE_REFUSALS 에 있다.
   * closeGenerations 가 true 이면 그 화면의 끝나지 않은 생성을 같은 저장 작업에서 닫고 지운다(41.9절). 앞의 거절은 그대로 먼저 난다.
   */
  async setInstanceActive(ctx: RequestContext, req: SetInstanceActiveRequest): Promise<OperationResponse> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    if (typeof req.instance !== 'string' || req.instance === '') return this.failure(ctx, new AicError('INVALID_INPUT', 'instance is required'));
    if (typeof req.active !== 'boolean') return this.failure(ctx, new AicError('INVALID_INPUT', 'active must be false (remove) or true (restore)'));
    if (req.closeGenerations !== undefined && typeof req.closeGenerations !== 'boolean') return this.failure(ctx, new AicError('INVALID_INPUT', 'closeGenerations must be true or false'));
    if (req.closeGenerations && req.active) return this.failure(ctx, new AicError('INVALID_INPUT', 'closeGenerations is used only for removing (active false)'));
    return this.event(ctx, req, async (tx, _plugin, merged) => {
      // 지워진 토론의 화면은 확인하는 차례의 대화도 되살려 답할 수 있어야 한다
      await this.requireJoint(tx, ctx, { screen: req.active ? req.instance : null });
      const instances = await this.instanceState(tx);
      const record = instances.get(req.instance);
      if (!record || record.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${req.instance} is not in this work`);
      const before = record.content as InstanceContent;
      const title = this.instanceTitle(before);
      // 보관 작업으로 옮긴 화면은 표시만 남았으므로 지우거나 되살리지 않는다(032 43.4절 2번)
      if (before.movedTo) throw movedInstance(req.instance, before.movedTo);
      // 사람이 목록에서 뺀 지운 화면은 되살리지 않는다(instances-and-switching.md 9절, rawdev 2026-12-19)
      if (req.active && before.unlisted && !before.active) throw unlistedInstance(req.instance);
      if (before.active === req.active) {
        throw new AicError('INVALID_INPUT', req.active ? `Screen ${req.instance} is not a removed screen` : `Screen ${req.instance} is already a removed screen`);
      }
      let closing: string[] = [];
      if (req.active) this.checkRestorable(req.instance, before);
      else closing = await this.checkRemovable(tx, req.instance, instances, req.closeGenerations === true);
      // 생성은 revision 이 아니므로 닫아도 지우기 revision 하나만 생긴다. 닫은 것은 cause 와 요약에 적는다(032 41.9절 3번)
      if (closing.length) await tx.closeGenerations(closing);
      const after: InstanceContent = { ...before, active: req.active };
      const changes: ChangeRow[] = [{ record: req.instance, type: 'instance', owner: null, before, after }];
      const summary = `${req.active ? 'Screen restored' : 'Screen removed'}: ${req.instance} "${title}"${closing.length ? `. Closed ${closing.length} unfinished generations` : ''}`;
      const cause = req.active
        ? { activateInstance: { instance: req.instance } }
        : { deactivateInstance: { instance: req.instance, ...(closing.length ? { closedGenerations: closing } : {}) } };
      const rev = await this.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [] }, merged);
      return { ...out, instance: req.instance };
    }, undefined, { leaving: req.active ? [] : [req.instance] });
  }

  /**
   * 화면을 지워도 되는지(032 41.2절). 차례는 남은 화면, 지금 고치는 화면, 합치지 않은 변경과 부딪힘, 옮기기 제안, 생성, 외부 연결의 실행이다.
   * 화면이 하나뿐인 작업에서는 그것이 지금 고치는 화면이기도 하므로 남은 화면을 먼저 본다. 지금 고치는 화면을 지우면서 저절로 옮기지 않는다.
   * 옮기기는 AI 의 동의를 받는 절차가 있고 지우기가 그것을 건너뛰지 않게 한다.
   * 끝나지 않은 생성은 closeGenerations 이면 거절하지 않고 닫을 id 로 돌려준다(41.9절). 닫기는 뒤의 검사(외부 연결의 실행)까지 지난 뒤에 한다.
   */
  private async checkRemovable(tx: DocTx, instance: RecordId, instances: Map<RecordId, StoredRecord>, closeGenerations: boolean): Promise<string[]> {
    const { refusal, closing } = await this.leaveRefusal(tx, await this.leaveContext(tx), instance, instances, new Set([instance]), closeGenerations);
    if (refusal) throw leaveRefusalError(refusal);
    const links = await this.linksIntoScreens(tx, new Set([instance]));
    if (links.length) throw leaveRefusalError({ instance, reason: 'linked_from', links });
    return closing;
  }

  /** 함께 지우지 않는 화면에서 시작해 지울 화면의 record 를 가리키는 링크. 보관 작업으로 옮기기는 사본의 규칙이 따로 있어 보지 않는다. */
  private async linksIntoScreens(tx: DocTx, leaving: ReadonlySet<RecordId>): Promise<InboundLink[]> {
    const links = new Map<string, InboundLink>();
    // 아직 공통에 들지 않은 링크도 본다. 참여자마다 보는 상태에서 찾아 합친다
    const views = [await this.history.commonState(tx)];
    for (const b of await tx.branches()) if (b.participant !== COMMON) views.push(await this.history.view(tx, b.participant));
    for (const view of views) {
      const ownerOf = (id: RecordId) => {
        const owner = view.get(id)?.owner ?? null;
        return owner !== null && leaving.has(owner) ? owner : null;
      };
      for (const l of linksInto(view, ownerOf, leaving)) links.set(`${l.link} ${l.target}`, l);
    }
    return [...links.values()];
  }

  /**
   * 화면을 지우거나 보관 작업으로 옮길 때 화면마다 함께 보는 작업의 상태(032 41.2절, 43.2절 6번). 여러 화면을 볼 때 화면마다 다시 읽지 않으려고
   * 한 번 읽는다. 외부 연결의 실행 기록은 외부 연결 화면이 있을 때만 읽는다.
   */
  async leaveContext(tx: DocTx): Promise<LeaveContext> {
    const pending: LeaveContext['pending'] = [];
    for (const b of await tx.branches()) {
      if (b.participant === COMMON) continue;
      for (const r of await this.history.pendingRevisions(tx, b.participant)) pending.push({ participant: b.participant, revision: r.id, changes: r.changes });
    }
    return {
      editing: await this.editing(tx),
      pending,
      conflicts: (await tx.openConflicts()).length > 0,
      proposal: await tx.openSwitchProposal(),
      creating: await creatingInstance(tx),
      generations: await tx.openGenerations(),
      transmissions: null,
    };
  }

  /**
   * 화면 하나를 지우거나 옮기지 않는 까닭(032 41.2절 표의 차례). 없으면 refusal 이 null 이고 closing 에 닫을 생성이 든다. leaving 은 이번에 함께
   * 지우거나 옮기는 화면이다. 남는 활성 화면은 그것을 뺀 것이다.
   */
  async leaveRefusal(
    tx: DocTx,
    lc: LeaveContext,
    instance: RecordId,
    instances: Map<RecordId, StoredRecord>,
    leaving: ReadonlySet<RecordId>,
    closeGenerations: boolean,
  ): Promise<{ refusal: LeaveRefusal | null; closing: string[] }> {
    const refuse = (reason: keyof typeof REMOVE_REFUSALS, more: Partial<LeaveRefusal> = {}) => ({ refusal: { instance, reason, ...more }, closing: [] });
    const others = [...instances.values()].filter((r) => !leaving.has(r.id) && r.owner === null && (r.content as InstanceContent).active);
    if (others.length === 0) return refuse('last_instance');
    if (lc.editing === instance) return refuse('editing_instance');
    // 합치지 않은 변경이 있으면 그 변경이 나중에 지운 화면에 들어와 그 화면의 플러그인으로 검사해야 한다. 지운 화면은 쓰기를 거절하므로 막는다
    // (checkInstanceChange 와 같은 검사다)
    const pending = lc.pending.find((r) => r.changes.some((c) => c.owner === instance || c.record === instance));
    if (pending) return refuse('pending_changes', { pending: { participant: pending.participant, revision: pending.revision } });
    if (lc.conflicts) return refuse('open_conflicts');
    if (lc.proposal && (lc.proposal.from === instance || lc.proposal.to === instance)) return refuse('switch_pending');
    // 옛 생성은 인스턴스를 적지 않았다. 그것은 작업을 만들 때의 인스턴스에서 시작한 것이다(Generations.instanceOf 와 같다)
    const unfinished: GenerationRow[] = lc.generations.filter((g) => (g.instance ?? lc.creating) === instance);
    // 화면이 무엇을 닫는지 묻도록 그 생성의 목록을 함께 싣는다(032 41.9절 1번)
    if (unfinished.length && !closeGenerations) return refuse('generation_open', { openGenerations: unfinished.map((g) => ({ id: g.id, participant: g.participant, startedAt: g.createdAt })) });
    if ((instances.get(instance)!.content as InstanceContent).package === LINK_PACKAGE) {
      lc.transmissions ??= await tx.transmissions();
      if (lc.transmissions.some((t) => t.instance === instance && RUNNING_TRANSMISSIONS.has(t.status))) return refuse('transmission_running');
    }
    return { refusal: null, closing: unfinished.map((g) => g.id) };
  }

  /**
   * 여러 화면 지우기(032 43.2절 6번). 이름 바꾸기처럼 공통 history 에 바로 넣는 revision 하나다(kind instance). 화면마다 41.2절의 거절을 보고, 하나라도
   * 걸리면 아무것도 바꾸지 않고 걸린 화면과 까닭을 모두 details.refused 로 돌려준다. 지금 고치는 화면을 빼고 할지는 화면이 묻는다. 사람은
   * 호스트 API 로, AI 는 MCP 의 remove_instance 로 부른다(rawdev 2026-12-12). closeGenerations 는 41.9절과 같고 그 화면들의 끝나지 않은 생성을 모두 닫는다.
   */
  async deactivateInstances(ctx: RequestContext, req: DeactivateInstancesRequest): Promise<OperationResponse> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    const problem = instanceListProblem(req.instances);
    if (problem) return this.failure(ctx, new AicError('INVALID_INPUT', problem));
    if (req.closeGenerations !== undefined && typeof req.closeGenerations !== 'boolean') return this.failure(ctx, new AicError('INVALID_INPUT', 'closeGenerations must be true or false'));
    return this.event(ctx, req, async (tx, plugin, merged) => {
      await this.requireJoint(tx, ctx, { screen: null });
      await this.mergeOwnOf(tx, ctx.participant, new Set(req.instances), plugin);
      const instances = await this.instanceState(tx);
      for (const id of req.instances) {
        const r = instances.get(id);
        if (!r || r.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${id} is not in this work`);
        const c = r.content as InstanceContent;
        if (c.movedTo) throw movedInstance(id, c.movedTo);
        if (!c.active) throw new AicError('INVALID_INPUT', `Screen ${id} is already a removed screen`);
      }
      const lc = await this.leaveContext(tx);
      const leaving = new Set(req.instances);
      const refused: LeaveRefusal[] = [];
      const closing: string[] = [];
      for (const id of req.instances) {
        const r = await this.leaveRefusal(tx, lc, id, instances, leaving, req.closeGenerations === true);
        if (r.refusal) refused.push(r.refusal);
        else closing.push(...r.closing);
      }
      // 함께 지우는 화면끼리의 링크는 걸리지 않는다. 다른 까닭이 있는 화면은 그 까닭만 적는다
      const view = await this.history.view(tx, ctx.participant);
      const links = await this.linksIntoScreens(tx, leaving);
      for (const id of req.instances) {
        const into = links.filter((l) => view.get(l.target)?.owner === id);
        if (into.length && !refused.some((r) => r.instance === id)) refused.push({ instance: id, reason: 'linked_from', links: into });
      }
      if (refused.length) throw instancesRefused('Screens were not removed', refused);
      // 생성은 revision 이 아니므로 닫아도 지우기 revision 하나만 생긴다(032 41.9절 3번)
      if (closing.length) await tx.closeGenerations(closing);
      const changes: ChangeRow[] = req.instances.map((id) => {
        const before = instances.get(id)!.content as InstanceContent;
        return { record: id, type: 'instance', owner: null, before, after: { ...before, active: false } };
      });
      const names = req.instances.map((id) => `${id} "${this.instanceTitle(instances.get(id)!.content as InstanceContent)}"`).join(', ');
      const summary = `Screens removed: ${names}${closing.length ? `. Closed ${closing.length} unfinished generations` : ''}`;
      const cause = { deactivateInstances: { instances: req.instances, ...(closing.length ? { closedGenerations: closing } : {}) } };
      const rev = await this.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [] }, merged);
      return { ...out, instances: req.instances };
    }, undefined, { leaving: req.instances });
  }

  /**
   * 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19). 인스턴스 record 에 unlisted 를 다는 revision 하나를 공통 history 에
   * 바로 넣는다(kind instance). 화면의 record 와 history 는 지우지 않으므로 그때의 이력 읽기, 합치기 뒤의 검사, 참조 목록은 그대로다. 사람만 한다.
   * 화면마다 지운 화면인지(instance_active), 보관 작업으로 옮겼는지(moved), 이미 뺐는지(unlisted)를 보고, 하나라도 걸리면 아무것도 바꾸지 않고
   * 걸린 화면과 까닭을 모두 details.refused 로 돌려준다. 뺀 화면은 되살리지 않는다(setInstanceActive).
   */
  async unlistInstances(ctx: RequestContext, req: UnlistInstancesRequest): Promise<OperationResponse> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    const problem = instanceListProblem(req.instances);
    if (problem) return this.failure(ctx, new AicError('INVALID_INPUT', problem));
    return this.event(ctx, req, async (tx, _plugin, merged) => {
      await this.requirePerson(tx, ctx, 'The person takes removed screens out of the list on the screen. The AI cannot do it');
      const instances = await this.instanceState(tx);
      const refused: LeaveRefusal[] = [];
      for (const id of req.instances) {
        const r = instances.get(id);
        if (!r || r.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${id} is not in this work`);
        const c = r.content as InstanceContent;
        if (c.movedTo) refused.push({ instance: id, reason: 'moved' });
        else if (c.active) refused.push({ instance: id, reason: 'instance_active' });
        else if (c.unlisted) refused.push({ instance: id, reason: 'unlisted' });
      }
      if (refused.length) throw instancesRefused('Screens were not taken out of the list. Only removed screens that are still listed can be taken out', refused);
      const changes: ChangeRow[] = req.instances.map((id) => {
        const before = instances.get(id)!.content as InstanceContent;
        return { record: id, type: 'instance', owner: null, before, after: { ...before, unlisted: true } };
      });
      const names = req.instances.map((id) => `${id} "${this.instanceTitle(instances.get(id)!.content as InstanceContent)}"`).join(', ');
      const summary = `Removed screens taken out of the list: ${names}`;
      const cause = { unlistInstances: { instances: req.instances } };
      const rev = await this.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [] }, merged);
      return { ...out, instances: req.instances };
    });
  }

  /**
   * AI 가 지울 화면에 그 AI 의 아직 합치지 않은 변경이 있으면 먼저 공통에 넣는다(rawdev 2026-12-12). 사람이 화면에서 지울 때 그 요청이 AI 의
   * 변경을 합치는 것과 같다. 합치기는 요청자의 변경을 넣지 않으므로 사람의 몫으로 부른다. 부딪히면 뒤의 open_conflicts 검사가 거절하고 저장
   * 작업을 버리므로 합치기도 남지 않는다. 사람의 요청이거나 그런 변경이 없으면 하는 일이 없다.
   */
  private async mergeOwnOf(tx: DocTx, participant: ParticipantId, leaving: ReadonlySet<RecordId>, plugin: PluginGetter): Promise<void> {
    if ((await tx.participant(participant))?.kind !== 'ai') return;
    const pending = await this.history.pendingRevisions(tx, participant);
    if (!pending.some((r) => r.changes.some((c) => leaving.has(c.record) || (c.owner !== null && leaving.has(c.owner))))) return;
    for (const b of await tx.branches()) {
      if (b.participant === COMMON || (await tx.participant(b.participant))?.kind !== 'human') continue;
      const merged = await this.merge.mergeUpTo(tx, b.participant, (await tx.latestRevision())!);
      await this.checkMergedPlugins(tx, plugin, merged, leaving);
      return;
    }
  }

  /** 참여자가 사람인지 본다. 서버가 AI 키를 403 으로 막지만 엔진도 다시 본다(takeCursorBack 과 같다). */
  async requirePerson(tx: DocTx, ctx: RequestContext, words: string): Promise<void> {
    if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', words, 'person_only');
  }

  /** 되살릴 수 있는지(032 41.2절 끝). 그 화면의 플러그인이 코어에 있고 데이터 버전이 맞아야 한다. instanceOf 의 검사와 같다. */
  private checkRestorable(instance: RecordId, c: InstanceContent): void {
    if (c.package === LINK_PACKAGE) {
      if (c.dataVersion !== this.linkPackage.dataVersion) {
        throw new AicError('INCOMPATIBLE_VERSION', `Screen ${instance} has ${LINK_PACKAGE} data version ${c.dataVersion} and the core has data version ${this.linkPackage.dataVersion}, so it cannot be restored`);
      }
      return;
    }
    const plugin = this.plugins.get(c.package);
    if (!plugin) throw new AicError('INCOMPATIBLE_VERSION', `Plugin ${c.package} is not in the core, so screen ${instance} cannot be restored`);
    if (plugin.manifest.dataVersion !== c.dataVersion) {
      throw new AicError('INCOMPATIBLE_VERSION', `Screen ${instance} has ${c.package} data version ${c.dataVersion} and the core has data version ${plugin.manifest.dataVersion}, so it cannot be restored`);
    }
  }

  /**
   * 외부 연결 인스턴스 더하기(032 3.1절, 3.2절). record 는 { package: aic.link, version, dataVersion, active, connection, title } 이고
   * 주소, 명령, 인증 정보는 넣지 않는다. connection 은 이 컴퓨터의 연결 정의 파일에 있는 이름이어야 한다. AI 는 연결을 만들 수
   * 없고 있는 연결을 고를 뿐이다. 정의는 저장 작업 밖에서 읽고, 이미 저장한 요청의 재전송은 이 검사보다 먼저 원래 응답을 돌려준다.
   */
  private async addLinkInstance(ctx: RequestContext, req: AddInstanceRequest): Promise<OperationResponse> {
    if (typeof req.connection !== 'string' || !CONNECTION_NAME.test(req.connection)) return this.failure(ctx, new AicError('INVALID_INPUT', 'connection must be a connection name in the connection definition file'));
    if (req.package !== undefined && req.package !== LINK_PACKAGE) return this.failure(ctx, new AicError('INVALID_INPUT', `connection is used only for external connection (${LINK_PACKAGE}) instances`));
    let defs: Map<string, ConnectionDef> | null = null;
    let unreadable: string | null = null;
    try {
      defs = this.connections.all();
    } catch (e) {
      unreadable = (e as Error).message;
    }
    const connection = req.connection;
    return this.event(ctx, req, async (tx, _plugin, merged) => {
      await this.requireJoint(tx, ctx, { screen: null });
      if (!defs) throw new AicError('INVALID_STATE', `Could not read the connection definition file: ${unreadable}`, 'connections_invalid');
      const def = defs.get(connection);
      if (!def || isRelayConnection(def)) {
        // 중개기 연결은 외부 연결 인스턴스가 되지 못하고 AI 의 목록에도 없다(relay.md 2절 5번, 6번). 없는 연결과 같게 답한다
        const names = [...defs].filter(([, d]) => !isRelayConnection(d)).map(([n]) => n);
        throw new AicError('TARGET_NOT_FOUND', `This computer has no connection ${connection}. Existing connections: ${names.length ? names.join(', ') : 'none'}. The person writes connections in the connection definition file`, 'connection_undefined');
      }
      const group = req.group !== undefined ? await this.groupForNew(tx, req.group) : null;
      const instance = await tx.nextId('p');
      const content: InstanceContent = {
        package: LINK_PACKAGE,
        version: this.linkPackage.version,
        dataVersion: this.linkPackage.dataVersion,
        active: true,
        connection,
        title: req.title?.trim() || def.title || connection,
        ...(group ? { group: group.group } : {}),
      };
      const changes: ChangeRow[] = [...(group?.created ?? []), { record: instance, type: 'instance', owner: null, before: null, after: content }];
      const summary = `Instance added: ${instance} ${content.title} (${LINK_PACKAGE} ${content.version}, connection ${connection})${group ? groupText(group) : ''}`;
      const cause = { addInstance: { instance, package: LINK_PACKAGE, connection, title: req.title ?? null, ...groupCause(group) } };
      const rev = await this.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
      const out = await this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: changes.map((c) => c.record), summary, notices: [] }, merged);
      return { ...out, instance };
    });
  }

  /**
   * add_instance 의 group(032 43.2절 3번). 있는 그룹의 id 면 어느 단계든 그 그룹이다. 아니면 / 로 나눈 경로이고(폴더 나무, instances-and-switching.md
   * 8절 6번, rawdev 2026-12-17) 맨 위에서부터 칸마다 같은 부모 안의 같은 이름의 그룹을 쓴다. 없는 그룹은 AI 가 제안한 그룹(suggested)으로 만들고
   * 그 record 의 변경을 함께 돌려준다. / 가 없는 이름은 칸 하나의 경로라 맨 위 그룹만 찾는다. 안쪽 그룹을 이름 하나로 찾지 않는 것은, 같은 이름이
   * 여러 곳에 있을 수 있고 AI 가 describe_document 에서 경로와 id 를 읽기 때문이다. 경로의 칸 수가 단계이므로 모양 검사(groupPathProblem)를
   * 지나면 5단계를 넘지 않는다. 그룹 id 모양(g3)인데 그런 그룹이 없으면 잘못 적은 id 로 보고 거절한다. 새로 만들 칸이 그룹 id 처럼 보여도 같다.
   * 제안한 이름이 그룹 id 처럼 보이면 사람이 헷갈리기 때문이기도 하다.
   */
  private async groupForNew(tx: DocTx, given: string): Promise<{ group: RecordId; path: string; created: ChangeRow[] }> {
    const text = given.trim();
    const groups = await this.groupState(tx);
    const tree = new GroupTree(groups);
    if (tree.has(text)) return { group: text, path: tree.path(text), created: [] };
    const unknown = (id: string) => new AicError('TARGET_NOT_FOUND', `Group ${id} is not in this work. Give a group id from describe_document, or a short new name or path`, 'group_unknown');
    if (/^g\d+$/.test(text)) throw unknown(text);
    const created: ChangeRow[] = [];
    let parent: RecordId | null = null;
    let order = nextGroupOrder(groups);
    const parts = text.split('/').map((p) => p.trim());
    for (const part of parts) {
      // 새로 만든 그룹 안에는 아직 그룹이 없다
      const found: StoredRecord | undefined = created.length ? undefined : tree.children(parent).find((g) => (g.content as GroupContent).name.trim() === part);
      if (found) {
        parent = found.id;
        continue;
      }
      if (/^g\d+$/.test(part)) throw unknown(part);
      const id = await tx.nextId(GROUP_PREFIX);
      const content: GroupContent = { name: part, order: order++, suggested: true, ...(parent ? { parent } : {}) };
      created.push({ record: id, type: GROUP_TYPE, owner: null, before: null, after: content });
      parent = id;
    }
    // 쓴 그룹은 칸과 같은 이름(앞뒤 빈칸을 뗀 것)이므로 경로는 칸을 이은 것이다
    return { group: parent!, path: parts.join('/'), created };
  }

  async restore(ctx: RequestContext, req: RestoreRequest): Promise<OperationResponse> {
    if (!req.requestId || !isRevisionId(req.base) || !isRevisionId(req.to)) {
      return this.failure(ctx, new AicError('INVALID_INPUT', 'requestId, base and to are required'));
    }
    return this.event(ctx, req, async (tx, plugin, merged) => {
      if (!(await tx.revisionInfo(req.to))) throw new AicError('TARGET_NOT_FOUND', `Revision ${req.to} to go back to does not exist`);
      await this.requireCursor(tx, ctx, { screen: null });
      const view = await this.history.view(tx, ctx.participant);
      const target = await this.history.viewAtRevision(tx, req.to, ctx.participant);
      const only = req.records ? new Set(req.records) : null;
      // 지운 화면의 record 는 지금 그대로 둔다(032 41.3절 3번). 지운 화면은 쓰기를 거절하기 때문이다. 둔 것이 있으면 요약에 적는다. 보관 작업으로
      // 옮긴 화면(43.4절 2번)도 비활성이라 그 record 를 되살리지 않고, 요약에는 옮긴 화면으로 따로 적는다
      const screens = await this.instanceState(tx);
      const removedScreens = new Set([...screens.values()].filter((r) => !(r.content as InstanceContent).active).map((r) => r.id));
      const kept = new Set<RecordId>();
      const onRemoved = (owner: RecordId | null) => {
        if (!owner || !removedScreens.has(owner)) return false;
        kept.add(owner);
        return true;
      };
      const changes: ChangeRow[] = [];
      for (const [id, rec] of target) {
        // 인스턴스와 화면 그룹 record 는 공통에만 있으므로 되돌리지 않는다(032 43.2절 1번). 질문과 답, 토론의 기록도 같다(questions.md 8절)
        if (rec.type === 'instance' || isGroupRecord(rec) || isQuestionRecord(rec) || isTalkRecord(rec) || (only && !only.has(id))) continue;
        const cur = view.get(id);
        if (!cur || !sameContent(cur.content, rec.content)) {
          if (onRemoved(rec.owner)) continue;
          changes.push({ record: id, type: rec.type, owner: rec.owner, before: cur?.content ?? null, after: rec.content });
        }
      }
      for (const [id, rec] of view) {
        if (rec.type === 'instance' || isGroupRecord(rec) || isQuestionRecord(rec) || isTalkRecord(rec) || target.has(id) || (only && !only.has(id))) continue;
        if (onRemoved(rec.owner)) continue;
        changes.push({ record: id, type: rec.type, owner: rec.owner, before: rec.content, after: null });
      }
      if (only) {
        for (const id of only) {
          if (!target.has(id) && !view.has(id)) throw new AicError('TARGET_NOT_FOUND', `${id} is neither in ${req.to} nor now`);
        }
      }
      await this.rejectStale(tx, ctx.participant, req.base, new Set(changes.map((c) => c.record)));
      const cause = { restoreTo: req.to, records: req.records ?? null, ...(await this.choiceOf(tx, ctx, req.chosenByHuman)) };
      await this.checkRestore(tx, ctx.participant, changes, cause);
      const notices = await this.checkCandidate(plugin, view, changes);
      const movedOf = (id: RecordId) => (screens.get(id)?.content as InstanceContent | undefined)?.movedTo;
      const keptRemoved = [...kept].filter((id) => !movedOf(id)).sort(compareCodeUnits);
      const keptMoved = [...kept].filter((id) => movedOf(id)).sort(compareCodeUnits);
      const keptText =
        (keptRemoved.length ? `. The records of removed screens ${keptRemoved.join(', ')} were not restored` : '') +
        (keptMoved.length ? `. The records of screens moved to an archive work ${keptMoved.map((id) => `${id} (now ${movedOf(id)!.instance} in ${movedOf(id)!.document})`).join(', ')} were not restored` : '');
      const summary = `Restored the content of ${req.to}${only ? ` (${[...only].join(', ')})` : ''}: ${changes.map((c) => c.record).join(', ') || 'nothing changed'}${keptText}`;
      const rev = await this.history.appendParticipantRevision(tx, ctx.participant, {
        kind: 'restore',
        participant: ctx.participant,
        tool: ctx.tool,
        requestId: req.requestId,
        cause,
        summary,
        changes,
      });
      await this.indexRefs(tx, plugin, rev, changes);
      const removed = await this.removalNotices(tx, await this.history.view(tx, ctx.participant), changes);
      return this.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [...notices, ...removed] }, merged);
    });
  }

  /**
   * 인스턴스 버전 바꾸기의 조건(011 9.2절 마지막 단락). dataVersion 이 바뀌어 내용을 옮겨야 할 때만 쓴다.
   * 같은 dataVersion 의 버전 올리기와 옮기기에는 쓰지 않는다(032 3.4절, 033 4.3절). 화면 지우기도 같은 검사를 한다(032 41.2절).
   * words 를 주면 거절의 글을 그것으로 바꾼다(사람의 화면에 보이는 글). 어느 참여자의 어느 revision 인지는 details 에 남는다.
   */
  async checkInstanceChange(tx: DocTx, instance: RecordId, words: { pending?: string; conflicts?: string } = {}): Promise<void> {
    for (const b of await tx.branches()) {
      if (b.participant === COMMON) continue;
      for (const r of await this.history.pendingRevisions(tx, b.participant)) {
        if (r.changes.some((c) => c.owner === instance || c.record === instance)) {
          throw new AicError('INVALID_STATE', words.pending ?? `${r.id} of ${b.participant} is not in the shared history yet. Merge it or resolve it first`, 'pending_changes', undefined, { participant: b.participant, revision: r.id });
        }
      }
    }
    if ((await tx.openConflicts()).length > 0) throw new AicError('INVALID_STATE', words.conflicts ?? 'There are unresolved conflicts', 'open_conflicts');
  }

  /**
   * 1번부터 6번까지. 어디서든 거절되면 저장 작업을 버린다. 응답에 revision 이 없는 사건(begin_generation)도 같은 순서를
   * 지난다. notify 가 없으면 저장이 끝난 뒤 응답의 revision 을 알린다. merge 가 false 면 다른 참여자의 변경을 합치지 않고, 이 요청의 기준도 합치기에 쓴
   * 기준으로 적지 않는다(질문함). 적으면 같은 참여자의 다른 대화가 그보다 앞선 기준으로 쓴 글이 base_regressed 로 거절된다.
   * leaving 은 이 요청이 지울 화면이다. 그 화면의 플러그인은 없어도 된다(checkMergedPlugins).
   */
  async event<T extends { ok: true }>(
    ctx: RequestContext,
    req: { requestId: string; base: RevisionId } & object,
    work: (tx: DocTx, plugin: PluginGetter, merged: MergeResult) => Promise<T>,
    notify?: (out: T) => void,
    opts: { merge?: boolean; leaving?: readonly RecordId[] } = {},
  ): Promise<T | OperationFail> {
    const merging = opts.merge !== false;
    const hash = createHash('sha256').update(canonicalJson(req)).digest('hex');
    let replay = false;
    try {
      const response = await this.storage.transaction(ctx.documentId, async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        // 1. 재전송 확인. 기준 검사보다 먼저 한다.
        const seen = await tx.findRequest(ctx.participant, req.requestId);
        if (seen) {
          if (seen.hash !== hash) throw new AicError('REQUEST_ID_REUSED', `Request id ${req.requestId} was already used with different content`);
          replay = true;
          return seen.response as T;
        }
        // 2. 기준 검사. 기준이 마지막 switch 앞이면 옮긴 뒤 도착한 옛 요청이다(032 3.3절).
        await this.checkBase(tx, ctx.participant, req.base, ctx.turnBase);
        const plugin = this.lazyPlugin(tx, ctx);
        // 3. 합치기. 보정 요청은 부딪힌 곳을 스스로 처리하므로 합치지 않는다.
        const resolving = 'resolves' in req && Array.isArray(req.resolves) && req.resolves.length > 0;
        const merged: MergeResult = resolving || !merging
          ? { applied: [], conflicts: [], notices: [], records: [] }
          : await this.merge.mergeUpTo(tx, ctx.participant, req.base);
        // 합치기가 플러그인 record 를 들였으면 그 검증에는 그 인스턴스의 플러그인이 있어야 한다(029 4.1절).
        await this.checkMergedPlugins(tx, plugin, merged, new Set(opts.leaving));
        // 4, 5, 6.
        const out = await work(tx, plugin, merged);
        await tx.saveRequest(ctx.participant, req.requestId, hash, out, merging ? req.base : 'h0');
        return out;
      });
      if (!replay) {
        this.noteAiEdits(ctx.documentId, response);
        if (notify) notify(response);
        else this.onCommit(ctx.documentId, (response as unknown as OperationOk).revision);
      } else ctx.onReplay?.((response as unknown as OperationOk).revision);
      return response;
    } catch (e) {
      return this.failure(ctx, e);
    }
  }

  /**
   * 합치기가 들인 플러그인 record 의 인스턴스마다 그 플러그인을 불러올 수 있어야 한다. 낮은 코드는 들이지 않는다. leaving(이번에 지우는 화면)은
   * 보지 않는다. 플러그인을 이 컴퓨터에서 뺀 화면도 지울 수 있어야 하고, 되살릴 때 checkRestorable 이 플러그인을 본다(2026-12-25).
   */
  async checkMergedPlugins(tx: DocTx, plugin: PluginGetter, merged: MergeResult, leaving: ReadonlySet<RecordId> = new Set()): Promise<void> {
    if (!merged.mergeRevision) return;
    const owners = new Set<RecordId>();
    for (const c of await tx.changesOf(merged.mergeRevision)) if (!isCoreRecord(c) && c.type !== 'instance' && c.owner) owners.add(c.owner);
    for (const owner of owners) if (!leaving.has(owner)) await plugin(owner, 'check');
  }

  async failure(ctx: RequestContext, e: unknown): Promise<OperationFail> {
    let err: AicError;
    if (e instanceof AicError) err = e;
    else if (e instanceof PluginCallError) err = new AicError(e.code, e.message);
    else if (e instanceof CorrectionError) err = new AicError('CONFLICT', e.message, 'touches_unresolved');
    else if (e instanceof StoreBusyError) err = new AicError(e.code, e.message);
    else throw e;
    let latest: RevisionId | undefined;
    let conflicts: Conflict[] | undefined = err.conflicts;
    try {
      await this.storage.transaction(ctx.documentId, async (tx) => {
        latest = (await tx.latestRevision()) ?? undefined;
        if (err.code === 'CONFLICT' && !conflicts) conflicts = await tx.openConflicts();
      });
    } catch {
      latest = undefined;
    }
    return {
      ok: false,
      error: err.code,
      ...(err.reason ? { reason: err.reason } : {}),
      summary: err.message,
      ...(latest ? { latest } : {}),
      ...(conflicts ? { conflicts } : {}),
      ...(err.details !== undefined ? { details: err.details } : {}),
      ...(err.extra ?? {}),
    };
  }

  /**
   * 기준은 있어야 하고, 마지막 switch revision 앞일 수 없으며(032 3.3절), 그 참여자 history 의 끝보다, 앞선 성공 요청에서
   * 합치기에 쓴 기준보다 앞설 수 없다. 구간 검사를 편집 인스턴스가 아니라 switch revision 으로 하는 것은 p1 에서 p2 로
   * 갔다가 p1 로 돌아온 사이에 늦게 온 첫 p1 구간의 요청을 거절하기 위해서다. turnBase 는 토론의 답이면 차례를 받은 때의 revision 이다. 기준이 그것보다
   * 앞서지 않으면 history 의 끝과 앞선 기준은 보지 않는다(turn-taking.md 3절 8번).
   */
  async checkBase(tx: DocTx, participant: ParticipantId, base: RevisionId, turnBase?: RevisionId): Promise<void> {
    const seq = revisionSeq(base);
    if (!(await tx.revisionInfo(base))) throw new AicError('INVALID_INPUT', `Base ${base} is not in this work`, 'base_unknown');
    const last = await lastSwitch(tx);
    if (last && seq < last.seq) throw await this.switchedSinceBase(tx, base, last);
    if (turnBase !== undefined && seq >= revisionSeq(turnBase)) return;
    const end = await this.history.participantEnd(tx, participant);
    if (seq < revisionSeq(end)) {
      throw new AicError('STALE_BASE', `Base ${base} is before the end ${end} of my history. Read again and send again`, 'base_behind_own_end');
    }
    const lastBase = await tx.lastMergeBaseSeq(participant);
    if (seq < lastBase) {
      throw new AicError('STALE_BASE', `Base ${base} is before base h${lastBase} used for merging in an earlier request. Read again and send again`, 'base_regressed');
    }
  }

  /** 기준 뒤에 옮겼다. 응답에 그 switch(출발, 목적지, 방식)와 지금 편집 인스턴스를 담는다(032 3.3절). */
  private async switchedSinceBase(tx: DocTx, base: RevisionId, last: RevisionRow): Promise<AicError> {
    const cause = last.cause as SwitchCause;
    const editing = await this.editingInfo(tx);
    return new AicError(
      'INVALID_STATE',
      `Switched after base ${base}: ${last.summary}. The current editing instance is ${editing.id} ${editing.title}. Read the switch with read_changes, get the new base with read_concept, and send again`,
      'switched_since_base',
      undefined,
      { switch: { revision: last.id, from: cause.from, to: cause.to, mode: cause.mode, proposal: cause.proposal, pendingHuman: cause.pendingHuman } },
      { editing, ...(await this.proposalExtra(tx)) },
    );
  }

  private async causeOf(tx: DocTx, ctx: RequestContext, req: OperationRequest, artifact?: PassedArtifact): Promise<Cause> {
    const kind = (await tx.participant(ctx.participant))?.kind;
    const words: HumanWords[] | undefined = req.humanWords
      ? [{ text: req.humanWords, source: kind === 'human' ? 'screen' : 'relayed_by_ai', at: this.now() }]
      : undefined;
    // 건넨 결과물은 건넨 사실로 남긴다. 키는 건넨 구간의 것이라 대응 순서이고, keys 를 뺐으면 모든 키다(033 4.1절).
    const passed = artifact ? { artifact: { id: artifact.id, keys: artifact.sections.map((s) => s.key) } } : {};
    // 보고를 원인으로 남긴다. 처리 기록은 settle_reports 로 따로 남긴다(032 5절).
    const reports = req.reports?.length ? { reports: [...req.reports] } : {};
    return {
      // 외부 결과의 그림 바이트는 원인에 남기지 않는다. record 와 같이 digest 로 바꾼다(032 21절).
      ops: causeOps(req.steps),
      ...(words ? { humanWords: words } : {}),
      ...(req.selection ? { selection: req.selection } : {}),
      ...passed,
      ...reports,
      ...(await this.choiceOf(tx, ctx, req.chosenByHuman)),
    };
  }

  /**
   * 중개기에서 받은 데이터라는 화면의 표시(relay.md 5절 4번, 8.2절). 사람의 화면만 보낸다. AI 가 보내면 거절한다. 값은 조작이 가는 화면의 패키지
   * manifest 에 있는 kind relay 항목의 name 이어야 하고, 코어는 그 항목의 연결 이름과 패키지 id 를 원인에 남긴다.
   */
  private async relayCauseOf(tx: DocTx, ctx: RequestContext, name: string, instance: RecordId): Promise<RelayCause> {
    if ((await tx.participant(ctx.participant))?.kind !== 'human') {
      throw new AicError('PERMISSION_DENIED', 'Only the person\'s plugin screen marks an operation as data received through a relay. The AI cannot use relay', 'person_only');
    }
    const content = (await this.history.commonState(tx)).get(instance)?.content as InstanceContent | undefined;
    const plugin = content ? this.plugins.get(content.package) : undefined;
    const entry = (plugin?.manifest.requires?.external ?? []).find((t) => t.kind === 'relay' && t.name === name && t.relay);
    if (!plugin || !entry?.relay) throw new AicError('INVALID_INPUT', `The manifest of the screen ${instance} has no relay entry named ${name} in requires.external`, 'no_relay', undefined, { name });
    return { name, connection: entry.relay.connection, plugin: plugin.manifest.id };
  }

  private async choiceOf(tx: DocTx, ctx: RequestContext, chosen: string | undefined): Promise<Pick<Cause, 'choice'>> {
    if (!chosen) return {};
    const kind = (await tx.participant(ctx.participant))?.kind;
    return { choice: { text: chosen, source: kind === 'human' ? 'screen' : 'relayed_by_ai', at: this.now() } };
  }

  /**
   * 4번. 조작을 순서대로 하나의 후보 상태 위에서 계산한다(029 4절 2). `core.` 조작은 코어의 계산기가, 나머지는 그 인스턴스
   * 플러그인의 plan 이 계산한다. 앞 조작의 결과를 뒤 조작이 임시 이름으로 본다. 플러그인에는 코어 record 와 다른 인스턴스의
   * record 를 넘기지 않는다.
   */
  private async planSteps(tx: DocTx, plugin: PluginGetter, view: StateView, steps: OperationStep[], instance: RecordId, participant: ParticipantId, artifact?: PassedArtifact, importer?: Importer, facts: WriteFacts = {}) {
    const tempNames = steps.flatMap((s) => (s.as ? [s.as] : []));
    if (new Set(tempNames).size !== tempNames.length) throw new AicError('INVALID_INPUT', 'The same temporary name cannot be used twice');
    // 쓰기 버전 검사와 버전 올리기는 계획 앞에 한다(033 4.3절). 플러그인 조작이 쓰는 인스턴스는 instance 하나다. 버전 올리기는 참여자마다
    // overlay 를 다시 만드는 DB 일이라 원격 DB 에서는 몇 초가 걸리므로 아래 플러그인 실행 시간의 상한에 넣지 않는다. 아래 조작의 plugin 호출은
    // lazyPlugin 이 기억한 것을 그대로 쓴다. 코어 조작만 있는 요청은 플러그인을 불러오지 않는다(029 4.1절).
    if (importer || steps.some((s) => !s.op.startsWith(CORE_OP_PREFIX))) await plugin(instance, 'write');
    const started = Date.now();
    // 플러그인이 만든 파일을 넣는 DB 일(PlanOk.files)도 버전 올리기와 같은 까닭으로 상한에 넣지 않는다
    let paused = 0;
    const budget = () => {
      if (Date.now() - started - paused > REQUEST_BUDGET_MS) throw new AicError('RESOURCE_LIMIT', 'The plugin run time for one request was exceeded');
    };
    const cand: CoreState = new Map([...view].map(([id, r]) => [id, { id, type: r.type, owner: r.owner, content: r.content }]));
    let snap: StateSnapshot | null = null;
    const pluginState = () => (snap ??= pluginSnapshot(cand, instance));
    // plan 에 건네는 작업 파일의 사실(rawdev 2026-11-29, aic.png 가 그림을 작업의 파일로 받기로 함). piece.add { file } 같은 조작이 그림의 크기를
    // 알게 한다. 그 인스턴스의 후보 record 가 가리키는 파일과 그 조작 입력에 글 값 전체로 나오는 파일만이다. fileRefs 는 그 인스턴스의 record 마다
    // 가리키는 파일 id 이고 처음 plan 을 부를 때 만들어 put 이 고친다. 파일 표는 한 요청에 한 번만 읽고, 가리키는 파일이 없으면 읽지 않는다
    let fileRefs: Map<string, Set<string>> | null = null;
    let fileRows: Map<string, WorkFileRow> | null = null;
    const refsOf = (content: unknown) => {
      const ids = new Set<string>();
      collectFileIds(content, ids);
      return ids;
    };
    const planFiles = async (step: OperationStep) => {
      if (!fileRefs) {
        fileRefs = new Map();
        for (const r of cand.values()) if (r.owner === instance) fileRefs.set(r.id, refsOf(r.content));
      }
      const ids = refsOf(step.input);
      for (const s of fileRefs.values()) for (const id of s) ids.add(id);
      if (ids.size === 0) return null;
      fileRows ??= new Map((await tx.workFiles()).map((r) => [r.id, r]));
      return planFileFacts(fileRows, ids);
    };
    const touched = new Map<string, Touched>();
    const summaries: string[] = [];
    const put = (c: Touched) => {
      const prev = touched.get(c.id);
      touched.set(c.id, { ...prev, ...c, refs: { ...prev?.refs, ...c.refs }, moved: Boolean(prev?.moved || c.moved), prefix: c.prefix ?? prev?.prefix });
      if (c.after === null) cand.delete(c.id);
      else cand.set(c.id, { id: c.id, type: c.type, owner: c.owner, content: c.after });
      if (snap && c.owner === instance) {
        if (c.after === null) delete snap.records[c.id];
        else snap.records[c.id] = { id: c.id, type: c.type, owner: c.owner, content: c.after };
      }
      if (fileRefs && c.owner === instance) {
        if (c.after === null) fileRefs.delete(c.id);
        else fileRefs.set(c.id, refsOf(c.after));
      }
    };
    const where = (i: number, step: OperationStep, text: string) => (steps.length > 1 ? `Operation ${i + 1} (${step.op}): ${text}` : text);
    // 플러그인이 낸 변경을 후보 상태에 얹는다. plan 과 importData 가 같은 검사를 지난다
    const takeChanges = (changes: Change[]) => {
      for (const c of changes) {
        if (typeof c.id !== 'string' || typeof c.type !== 'string') throw new AicError('PLUGIN_FAILURE', `The plugin produced an invalid change: ${JSON.stringify(c)}`);
        const existing = cand.get(c.id);
        const earlier = touched.get(c.id);
        // owner 는 실행 경로가 정한다. 플러그인은 자기 인스턴스의 record 만 바꾼다(029 4절 4).
        if (c.type === 'instance' || existing?.type === 'instance') throw new AicError('PLUGIN_FAILURE', 'The plugin tried to change an instance record');
        if ((existing && existing.owner !== instance) || (earlier && earlier.owner !== instance) || isCoreId(c.id)) {
          throw new AicError('PLUGIN_FAILURE', `The plugin tried to change record ${c.id} that is not its own`);
        }
        if (!existing && !c.id.startsWith('$') && !earlier) throw new AicError('PLUGIN_FAILURE', `The plugin tried to change record ${c.id} that does not exist`);
        if (c.id.startsWith('$') && !existing && !earlier && !c.prefix) throw new AicError('PLUGIN_FAILURE', `New record ${c.id} has no id prefix`);
        if (c.prefix && CORE_ID_PREFIXES.includes(c.prefix)) throw new AicError('PLUGIN_FAILURE', `The id prefix ${c.prefix} is reserved by the core`);
        put({ ...c, owner: instance });
      }
    };
    // 플러그인이 plan 의 답으로 만든 파일(PlanOk.files, draft_3d_shape_files.md 4.2절). declared 는 이 요청의 답들이 밝힌 파일 이름이고, newFiles 는
    // 그 파일의 id 와 글(validate 의 셋째 인자, 5.2절), madeFiles 는 이 요청이 새로 넣은 파일의 id 다(저장이 끝난 뒤 화면에 알린다)
    const declared = new Set<string>();
    const newFiles = new Map<string, string>();
    const madeFiles: string[] = [];
    /**
     * 답의 files 를 검사하고 같은 저장 작업 안에서 넣은 뒤, 그 답의 changes[].after 안에서 이름과 똑같은 글 값을 파일 id 로 바꾼 changes 를 돌려준다.
     * 거절은 모두 PLUGIN_FAILURE 이고 저장 작업과 함께 넣은 파일도 버려진다.
     */
    const takeFiles = async (raw: unknown, changes: Change[], i: number, step: OperationStep, pluginId: string): Promise<Change[]> => {
      const fail = (text: string) => new AicError('PLUGIN_FAILURE', where(i, step, `The plan answer of ${pluginId} has files that the core does not take: ${text}. Nothing was saved`));
      const checked = checkPlanFiles(raw);
      if (typeof checked === 'string') throw fail(checked);
      if (!checked.length) return changes;
      if (!Array.isArray(changes)) throw fail('changes must be a list');
      // 이름이 조작의 as 나 record 의 임시 이름과 같으면 그 글 값이 어느 것을 가리키는지 알 수 없다
      const taken = new Set<string>([...tempNames, ...touched.keys()]);
      for (const c of changes) {
        if (typeof c?.id === 'string') taken.add(c.id);
        for (const r of Object.values(c?.refs ?? {})) if (typeof r === 'string') taken.add(r);
      }
      const names = new Set(checked.map((f) => f.name));
      for (const n of names) if (taken.has(n)) throw fail(`the file name ${n} is also a temporary name of a record or an operation. Give the file another name`);
      const used = new Set<string>();
      for (const c of changes) collectNames(c?.after, names, used);
      const unused = checked.filter((f) => !used.has(f.name)).map((f) => f.name);
      if (unused.length) throw fail(`no value in the changes is exactly ${unused.join(', ')}. Put the name of each file as a whole value in a record (it becomes the file id), or leave the file out`);
      // 파일을 밝힌 답에서 임시 이름 모양의 글 값이 밝힌 파일도, record 나 조작의 임시 이름도 아니면 밝히지 않은 파일을 쓴 것으로 본다(이름을 잘못
      // 적은 것). 그대로 두면 파일 id 가 아닌 글이 저장된다. 조작의 입력에 그대로 있던 글(사람이 쓴 "$5" 같은 것)은 플러그인이 지은 이름이 아니다
      const given = new Set<string>();
      collectTempNames(step.input, given);
      const odd = new Set<string>();
      for (const c of changes) collectTempNames(c?.after, odd);
      const unknown = [...odd].filter((s) => !names.has(s) && !taken.has(s) && !given.has(s));
      if (unknown.length) throw fail(`the changes have ${unknown.join(', ')}, which looks like a temporary name but is not one of the files (${[...names].join(', ')}) or of the records. Declare each file the changes use in files`);
      const startedAt = Date.now();
      const ids = new Map<string, string>();
      for (const f of checked) {
        const { row, made } = await this.insertPluginFile(tx, f, participant, pluginId);
        ids.set(f.name, row.id);
        newFiles.set(row.id, f.text);
        if (made) madeFiles.push(row.id);
        // 뒤의 조작의 plan 이 받는 파일의 사실(planFiles)에도 든다
        fileRows?.set(row.id, row);
      }
      paused += Date.now() - startedAt;
      for (const n of names) declared.add(n);
      return changes.map((c) => ({ ...c, after: replaceFileNames(c.after, ids, new Set()) as Change['after'] }));
    };

    const lastPluginStep = steps.findLastIndex((s) => !s.op.startsWith(CORE_OP_PREFIX));
    for (const [i, step] of steps.entries()) {
      budget();
      if (step.op.startsWith(CORE_OP_PREFIX)) {
        let res: Awaited<ReturnType<typeof planCore>>;
        try {
          res = await planCore(cand, step, i, {
            tempNames,
            // 표시가 가리키는 record 의 인스턴스 플러그인이 이름을 준다. 이름을 읽기만 하므로 낮은 코드로도 된다.
            label: async (id) => {
              const owner = cand.get(id)?.owner;
              if (!owner) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find ${id} that the mark in the memo points to`);
              const state = owner === instance ? pluginState() : pluginSnapshot(cand, owner);
              const found = this.runner.call(await plugin(owner, 'read'), 'resolveTarget', [state, { id }]);
              if (!found.found) throw new CoreReject('TARGET_NOT_FOUND', `Cannot find ${id} that the mark in the memo points to`);
              return found.label ?? id;
            },
            stickersOf: (memo) => this.liveReferrers(tx, plugin, view, cand, touched, memo),
            // 외부 결과의 그림은 이 저장 작업의 blob 이다. 요청이 거절되면 함께 버려진다(032 2.2절).
            putImage: (bytes) => tx.putBlobBytes(bytes),
            // read_memos 와 같은 모양으로 메모 글을 적으려고 지워진 대상의 마지막 type 을 읽는다(reads.ts 의 removedType 과 같다)
            removedType: async (ids) => {
              const gone = [...new Set(ids.filter((id) => !cand.has(id)))];
              const types = gone.length ? await tx.lastTypesOf(gone) : new Map<RecordId, string>();
              return (id) => (cand.has(id) ? null : (types.get(id) ?? 'target'));
            },
            // 링크의 대상은 그 화면이 좁혀 읽을 수 있어야 한다. read_concept 의 link 가 그 읽기로 싣기 때문이다. 읽기만 하므로 낮은 코드로도 된다
            narrowRead: async (id) => {
              const owner = cand.get(id)?.owner;
              if (!owner) return `${id} is not a record of a screen`;
              const state = owner === instance ? pluginState() : pluginSnapshot(cand, owner);
              const res = this.runner.call(await plugin(owner, 'read'), 'project', [state, { target: id }, []]);
              return 'error' in res ? res.summary : null;
            },
          });
        } catch (e) {
          // 입력의 모양이 틀린 거절(칸이 비었거나 모르는 조작)에는 온전한 모양을 읽는 방법을 붙인다. 찾아 바꾸기가 맞지 않은 것 같은 거절은 그대로다
          const shape = e instanceof CoreReject && e.code === 'INVALID_INPUT' && (e.reason === undefined || SHAPE_REASONS.includes(e.reason));
          if (e instanceof CoreReject) throw new AicError(e.code, where(i, step, shape ? formPointer(e.message, step.op, CORE_OPERATION_DESCRIPTIONS.some((o) => o.op === step.op)) : e.message), e.reason, undefined, e.details);
          throw e;
        }
        for (const c of res.changes) put({ ...c, owner: null });
        summaries.push(res.summary);
        continue;
      }
      // 건넨 결과물은 조작 입력이 아니라 CallContext.artifact 로만 간다(033 4.1절). 가리키는 파일이 없으면 files 칸이 없어 지금까지와 같다
      const files = await planFiles(step);
      const writer = await plugin(instance, 'write');
      const res = this.runner.call(writer, 'plan', [files ? { ...pluginState(), files } : pluginState(), step, { tempNames, stepIndex: i, ...(i === lastPluginStep ? { lastStep: true } : {}), ...(artifact ? { artifact } : {}), ...facts }]);
      if ('error' in res) {
        // 모르는 조작의 거절에는 조작의 온전한 모양을 읽는 방법을 붙인다(rawdev 2026-12-09). 플러그인의 거절에는 까닭이 없어 칸이 틀린 것과 찾아
        // 바꾸기가 맞지 않은 것, 한도를 넘은 것을 가리지 못한다. 그래서 아는 조작의 거절은 그대로 두고, 처음 쓰기 전에 읽으라는 것은 안내문에 있다
        const unknown = res.error === 'INVALID_INPUT' && !this.runner.call(writer, 'describe', []).operations.some((o) => o.op === step.op);
        throw new AicError(res.error, where(i, step, unknown ? formPointer(res.summary, step.op, false) : res.summary));
      }
      // 답이 함께 낸 파일(PlanOk.files)은 같은 저장 작업 안에서 넣고, 이름을 파일 id 로 바꾼 changes 를 얹는다. 빈 목록은 없는 것과 같다
      const made = (res as { files?: unknown }).files;
      takeChanges(made === undefined ? res.changes : await takeFiles(made, res.changes, i, step, writer.manifest.id));
      summaries.push(res.summary);
    }
    // 다른 답이 밝힌 파일 이름이 이름 그대로 남았으면 그 이름을 밝히지 않은 답이 쓴 것이다. 파일 id 로 바뀌지 않은 채 저장되지 않게 거절한다
    if (declared.size) {
      for (const c of touched.values()) {
        const left = c.owner === instance && c.after !== null ? findName(c.after, declared) : null;
        if (left) throw new AicError('PLUGIN_FAILURE', `The plan answer of ${(await plugin(instance, 'write')).manifest.id} put ${left} in ${c.id}, but that answer does not declare ${left} in its files (only another answer of this request does). Each answer declares the files it uses. Nothing was saved`);
      }
    }
    // 데이터 들이기는 조작 대신 플러그인의 importData 가 계획이다(draft_plugin_exchange.md 5.2절). 임시 이름, owner 검사, id 정하기, 검증이 조작과 같다
    let sameAsTemp: ReturnType<Importer>['sameAsTemp'];
    if (importer) {
      budget();
      const res = importer(pluginState(), await plugin(instance, 'write'));
      if (!Array.isArray(res.changes)) throw new AicError('PLUGIN_FAILURE', 'importData returned no list of changes');
      takeChanges(res.changes);
      summaries.push(res.summary);
      sameAsTemp = res.sameAsTemp;
    }
    budget();
    // 단계마다의 요약을 마침표로 나눈다. 빈칸만으로 이으면 어디서 끊기는지 알 수 없다(스토리 0.3.0 손 실험).
    return { touched, summary: joinSummaries(summaries), sameAsTemp, newFiles, madeFiles };
  }

  /**
   * 플러그인이 만든 파일 하나를 넣는다(PlanOk.files, draft_3d_shape_files.md 4.2절). 같은 바이트의 플러그인이 만든 파일이 DB 에 이미 있으면 그
   * 줄이고 made 가 거짓이다. 없으면 작업 폴더를 쓰는 작업이어도 늘 blobs 에 넣는다(2.3절 1번). 넣은 사람은 그 요청을 보낸 참여자이고, 줄의 plugin 에
   * 그 플러그인을 적는다. 줄인 글은 만들지 않는다(6.4절). 저장 작업 안에서 부르므로 요청이 거절되면 함께 버려진다.
   */
  private async insertPluginFile(tx: DocTx, f: CheckedPlanFile, participant: ParticipantId, plugin: string): Promise<{ row: WorkFileRow; made: boolean }> {
    // 사람이 넣은 같은 바이트의 파일은 쓰지 않고 새 줄을 둔다(blob 은 한 벌이다). 그 줄을 쓰면 플러그인이 만든 파일이라는 표시가 없어 그리는 부름에
    // 글 전체가 가지 않고 state.files 에 줄인 글이 실린다. 작업 폴더에 둔 줄(옛 코어가 폴더에 둔 작은 파일)은 DB 에 바이트가 없으므로 쓰지 않는다
    const same = (await tx.workFiles()).find((r) => r.digest === f.digest && r.plugin && r.location !== 'folder' && !r.large && r.originalRemovedAt === null);
    if (same) return { row: same, made: false };
    const id = await tx.nextId('file-');
    const digest = await tx.putBlobBytes(f.bytes);
    const now = this.now();
    const row: WorkFileRow = {
      id,
      digest,
      mediaType: PLUGIN_FILE_MEDIA_TYPE,
      kind: 'text',
      encoding: 'utf-8',
      bytes: f.bytes.length,
      fileName: f.fileName,
      width: null,
      height: null,
      reducedKind: null,
      reduced: null,
      large: false,
      originalRemovedAt: null,
      // 작은 파일이라 쓰이지 않게 되어도 지울지 묻지 않는다(files.ts 의 insertInDb 와 같이 둔다)
      keptUnusedAt: now,
      createdBy: participant,
      createdAt: now,
      location: 'db',
      path: null,
      vcsCommit: null,
      plugin,
    };
    await tx.insertWorkFile(row);
    return { row, made: true };
  }

  /**
   * 그 메모를 가리키는 살아 있는 플러그인 record(029 3.3절). 저장된 색인에서 이 요청이 바꾼 record 의 참조를 빼고,
   * 바꾼 record 의 마지막 내용에서 뽑은 참조를 더한다.
   */
  private async liveReferrers(tx: DocTx, plugin: PluginGetter, view: StateView, cand: CoreState, touched: Map<string, Touched>, memo: RecordId) {
    const refsBy = new Map<RecordId, ContentRef[]>();
    const kept = (await this.refs.refsTo(tx, view, memo)).filter((ref) => !touched.has(ref.from) && cand.has(ref.from));
    const from = await this.refs.refsFromMany(tx, view, kept.map((ref) => ref.from));
    for (const ref of kept) refsBy.set(ref.from, from.get(ref.from)!);
    // 바꾼 record 의 참조는 플러그인마다 한 실행 문맥에서 뽑는다(extractRefsMany)
    const mine = [...touched.values()].filter((t) => t.after !== null && t.owner !== null);
    const got = await this.extractRefsMany(plugin, mine.map((t) => ({ id: t.id, type: t.type, owner: t.owner!, content: t.after })));
    mine.forEach((t, i) => {
      if (got[i].refs.some((r) => r.to === memo)) refsBy.set(t.id, got[i].refs);
    });
    return [...refsBy]
      .filter(([id]) => cand.get(id)?.owner !== null)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, refs]) => ({
        id,
        owner: cand.get(id)!.owner,
        target: refs.find((r) => r.kind !== 'owner' && r.to !== memo)?.to ?? null,
      }));
  }

  /**
   * 임시 이름을 진짜 id 로 바꾼다. 거절되면 저장 작업과 함께 번호도 사라진다. replaced 는 내용에서 실제로 진짜 id 로 바꾼 임시 이름이다(들이기의
   * sameAsTemp 가 본다).
   */
  private async assignIds(tx: DocTx, touched: Map<string, Touched>): Promise<{ resolved: Map<string, Touched>; temp: Map<string, string>; replaced: Set<string> }> {
    const temp = new Map<string, string>();
    for (const [id, c] of touched) {
      if (c.owner !== null && c.prefix && CORE_ID_PREFIXES.includes(c.prefix)) throw new AicError('PLUGIN_FAILURE', `The id prefix ${c.prefix} is reserved by the core`);
      if (!(id.startsWith('$') && c.after !== null)) continue;
      const real = await tx.nextId(c.prefix ?? 'x');
      // 앞 글자만 보면 memo1 같은 앞 글자가 memo11 을 만든다. 할당된 실제 id 로 예약과 겹침을 본다.
      if (c.owner !== null && isCoreId(real)) throw new AicError('PLUGIN_FAILURE', `The plugin's new record ${real} overlaps an id reserved by the core (prefix ${c.prefix})`);
      if ((await tx.lastTypeOf(real)) !== null || [...temp.values()].includes(real)) {
        throw new AicError('PLUGIN_FAILURE', `The id ${real} of the new record overlaps an id already used (prefix ${c.prefix}). Choose prefixes so that one prefix followed by digits does not run into another prefix`);
      }
      temp.set(id, real);
    }
    const out = new Map<string, Touched>();
    const replaced = new Set<string>();
    for (const [id, c] of touched) {
      if (id.startsWith('$') && c.after === null) continue;
      const real = temp.get(id) ?? id;
      const refs = Object.fromEntries(Object.entries(c.refs ?? {}).map(([k, v]) => [k, temp.get(v) ?? v]));
      out.set(real, { ...c, id: real, after: replaceTemps(c.after, temp, replaced), refs });
    }
    return { resolved: out, temp, replaced };
  }

  /** record 의 참조. 코어 record 는 코어가, 플러그인 record 는 그 인스턴스의 플러그인이 뽑는다. */
  private async refsOfRecord(plugin: PluginGetter, rec: { id: RecordId; type: string; owner: RecordId | null; content: unknown }): Promise<ContentRef[]> {
    if (isCoreRecord(rec)) return coreRefs(rec);
    if (rec.type === 'instance' || rec.owner === null) return [];
    return this.runner.call(await plugin(rec.owner, 'write'), 'extractRefs', [rec]);
  }

  /**
   * 플러그인 record 여럿의 참조와 그것을 뽑은 플러그인. record 마다 extractRefs 를 부른 것과 결과가 같고 recs 의 차례다. 플러그인은 recs 의
   * 차례로 찾는다. 코드(digest)가 같은 record 는 인스턴스가 달라도 실행 문맥 하나에서 차례로 뽑는다(runner.callEach). 묶음을 record 마다
   * 다시 올리면 record 천 개를 들일 때 참조를 뽑는 데에만 수십 초가 걸렸다(2026-12-06).
   */
  private async extractRefsMany(plugin: PluginGetter, recs: Array<{ id: RecordId; type: string; owner: RecordId; content: unknown }>): Promise<Array<{ refs: ContentRef[]; plugin: LoadedPlugin }>> {
    const plugins: LoadedPlugin[] = [];
    for (const rec of recs) plugins.push(await plugin(rec.owner, 'write'));
    const byCode = new Map<string, number[]>();
    plugins.forEach((p, i) => {
      const at = byCode.get(p.digest);
      if (at) at.push(i);
      else byCode.set(p.digest, [i]);
    });
    const refs: ContentRef[][] = [];
    for (const at of byCode.values()) {
      const got = this.runner.callEach(plugins[at[0]], 'extractRefs', at.map((i): [(typeof recs)[number]] => [recs[i]]));
      at.forEach((i, k) => (refs[i] = got[k]));
    }
    return recs.map((_, i) => ({ refs: refs[i], plugin: plugins[i] }));
  }

  /** 변경을 얹은 상태를 검사한다(아래 checkState). 되돌리기(undo/undo.ts)도 이것으로 본다. newFiles 는 checkState 와 같다. */
  async checkCandidate(plugin: PluginGetter, view: StateView, changes: ChangeRow[], newFiles?: NewPluginFiles): Promise<Notice[]> {
    const cand: StateView = new Map(view);
    for (const c of changes) {
      if (c.after === null) cand.delete(c.record);
      else cand.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: '' });
    }
    return this.checkState(plugin, cand, changes, newFiles);
  }

  /** 다른 화면에서 시작한 링크가 가리키는 record 는 지우지 않는다(rawdev 2026-12-13). 노드와 함께 지워지는 아래 record 도 본다. */
  private checkLinkedRemovals(cand: StateView, changes: ChangeRow[]): void {
    const gone = new Map(changes.filter((c) => c.after === null && c.owner !== null).map((c) => [c.record, c.owner]));
    if (!gone.size) return;
    const links = linksInto(cand, (id) => gone.get(id) ?? null);
    if (!links.length) return;
    const named = links.slice(0, LINKS_NAMED).map((l) => `${l.link}${l.label ? ` "${l.label}"` : ''} from ${l.from} in ${l.screen} to ${l.target}`).join(', ');
    const more = links.length > LINKS_NAMED ? `, and ${links.length - LINKS_NAMED} more` : '';
    throw new AicError(
      'INVALID_STATE',
      `Not deleted, because links from other screens point to it: ${named}${more}. Tell the person. If they agree, take the target out with core.link.update or delete the link with core.link.remove, then delete`,
      'linked_from',
      undefined,
      { links },
    );
  }

  /**
   * 5번. 요청의 마지막 후보 상태에서 검증한다(029 4절 5). 코어 record 는 코어가, 플러그인 record 는 코어 record 를 뺀
   * 상태로 플러그인의 validate 가 본다. 바뀐 record 가 쓰는 참조는 무른 것도 대상이 있어야 한다(029 6절).
   * newFiles 는 이 요청의 plan 답이 낸 파일(PlanOk.files)이다. 그 인스턴스(owner)의 validate 에만 셋째 인자로 파일 id 와 글을 건넨다(draft_3d_shape_files.md
   * 5.2절). 없으면 지금까지처럼 둘만 건넨다.
   */
  private async checkState(plugin: PluginGetter, cand: StateView, changes: ChangeRow[], newFiles?: NewPluginFiles): Promise<Notice[]> {
    this.checkLinkedRemovals(cand, changes);
    // 플러그인 record 의 참조는 먼저 플러그인마다 한 실행 문맥에서 뽑는다(extractRefsMany). 뽑다가 실패하면 아래에서 record 마다 차례로 다시
    // 불러, 앞선 record 의 거절(메모의 표시, 없는 대상)이 플러그인의 실패보다 먼저 나오는 지금까지의 차례를 지킨다
    const own = changes.filter((c) => c.after !== null && !isCoreRecord(c) && c.type !== 'instance' && c.owner !== null);
    const early = await this.extractRefsMany(plugin, own.map((c) => ({ id: c.record, type: c.type, owner: c.owner!, content: c.after }))).then(
      (got) => new Map(own.map((c, i) => [c, got[i].refs])),
      () => null,
    );
    for (const c of changes) {
      if (c.after === null) continue;
      const rec = { id: c.record, type: c.type, owner: c.owner, content: c.after };
      if (isCoreRecord(rec)) {
        // 링크도 메모처럼 바꿀 때 가리키는 record 가 모두 있어야 한다. 지워진 대상은 대상 목록에서 빼거나 되살린 뒤 고친다
        const link = rec.type === 'link';
        for (const t of coreTargets(rec)) {
          const target = cand.get(t);
          if (!target) {
            throw new AicError(
              'TARGET_NOT_FOUND',
              link
                ? `${t} that link ${c.record} points to does not exist. Leave it out of targets or restore it, then change the link`
                : `${t} that the mark in memo ${c.record} points to does not exist. Change the mark to plain text or restore the target, then edit`,
            );
          }
          if (isCoreRecord(target) || target.type === 'instance' || isGroupRecord(target)) throw new AicError('INVALID_INPUT', link ? `A link cannot point to a core record: ${t}` : `A mark in a memo cannot point to a core record: ${t}`);
        }
        continue;
      }
      if (c.type === 'instance') continue;
      for (const ref of early?.get(c) ?? (await this.refsOfRecord(plugin, rec))) {
        if (ref.kind === 'owner' || cand.has(ref.to)) continue;
        if (isCoreId(ref.to) || ref.to.startsWith('$')) throw new AicError('TARGET_NOT_FOUND', `${ref.to} that ${c.record} points to does not exist`);
      }
    }
    // 인스턴스마다 그 플러그인의 validate 가 그 인스턴스의 record 만 본다.
    const byOwner = new Map<RecordId, RecordId[]>();
    for (const c of changes) {
      if (isCoreRecord(c) || c.type === 'instance' || c.owner === null) continue;
      byOwner.set(c.owner, [...(byOwner.get(c.owner) ?? []), c.record]);
    }
    const notices: Notice[] = [];
    for (const [owner, ids] of byOwner) {
      const snap = pluginSnapshot(cand, owner);
      const args: Parameters<PluginLogic['validate']> = newFiles && newFiles.owner === owner && newFiles.texts.size ? [snap, ids, Object.fromEntries(newFiles.texts)] : [snap, ids];
      notices.push(...this.reportViolations(this.runner.call(await plugin(owner, 'write'), 'validate', args)));
    }
    return notices;
  }

  private reportViolations(violations: Violation[]): Notice[] {
    const errors = violations.filter((v) => v.level === 'error');
    if (errors.length > 0) throw new AicError('INVALID_STATE', errors.map((e) => e.message).join('. '), errors[0].code);
    return violations.flatMap((v) => (v.notice ? [v.notice] : []));
  }

  /** 6번. 코어 record 의 참조는 코어가, 플러그인 record 의 참조는 그 인스턴스 플러그인의 extractRefs 가 뽑는다. */
  async indexRefs(tx: DocTx, plugin: PluginGetter, rev: RevisionId, changes: ChangeRow[]): Promise<void> {
    // 변경마다 넣던 것을 모아 차례 그대로 한 번에 넣는다. 원격 DB 는 문장마다 왕복한다. 플러그인 record 의 참조는 플러그인마다 한 실행 문맥에서
    // 먼저 뽑는다(extractRefsMany)
    const own = changes.filter((c) => c.after !== null && !isCoreRecord(c) && c.type !== 'instance' && c.owner !== null);
    const got = await this.extractRefsMany(plugin, own.map((c) => ({ id: c.record, type: c.type, owner: c.owner!, content: c.after })));
    const extracted = new Map(own.map((c, i) => [c, got[i]]));
    const items: Array<{ revision: RevisionId; refs: ContentRef[]; extractorVersion: string }> = [];
    for (const c of changes) {
      if (c.after === null) continue;
      const rec = { id: c.record, type: c.type, owner: c.owner, content: c.after };
      if (isCoreRecord(rec)) {
        items.push({ revision: rev, refs: coreRefs(rec), extractorVersion: CORE_EXTRACTOR });
        continue;
      }
      if (c.type === 'instance' || c.owner === null) continue;
      const { refs, plugin: p } = extracted.get(c)!;
      items.push({ revision: rev, refs: [...refs, ...ownerRef(c.record, c.owner)], extractorVersion: p.extractorVersion });
    }
    await this.refs.recordMany(tx, items);
  }

  /** 새 revision 에서 사라진 record 를 가리키는 살아 있는 무른 참조의 알림(029 6절). */
  removalNotices(tx: DocTx, state: StateView, changes: ChangeRow[]): Promise<Notice[]> {
    return this.refs.softNotices(
      tx,
      state,
      changes.filter((c) => c.after === null).map((c) => c.record),
      [],
    );
  }

  /** 기준 뒤에 공통에 든 다른 참여자의 변경. 합치기가 넣은 것이라도 원래 revision 이 기준 안이면 이미 본 것이다. own 이면 이 참여자의 것도 든다. */
  private async changedAfterBase(tx: DocTx, participant: ParticipantId, base: RevisionId, own = false) {
    const baseSeq = revisionSeq(base);
    return (await tx.commonChangesAfter(baseSeq)).filter((c) => (own || c.author !== participant) && revisionSeq(c.sourceRevision ?? c.revision) > baseSeq);
  }

  /**
   * 다섯 가지 처리의 첫째. 이번 요청이 쓰는 record 가 기준 뒤에 공통에서 바뀌었으면 거절한다. own 이면(토론의 답) 이 참여자가 바꾼 것도 본다. 기준이
   * 내 기록의 끝보다 앞일 수 있어, 같은 AI 키의 다른 대화가 고친 것을 모르고 덮어쓰지 않게 한다. 새 record 는 새 id 라 걸리지 않는다.
   */
  private async rejectStale(tx: DocTx, participant: ParticipantId, base: RevisionId, writes: Set<RecordId>, own = false): Promise<void> {
    const later: Array<{ record: RecordId; revision: RevisionId }> = await this.changedAfterBase(tx, participant, base, own);
    if (own) {
      for (const r of await this.history.pendingRevisions(tx, participant)) if (r.seq > revisionSeq(base)) for (const c of r.changes) later.push({ record: c.record, revision: r.id });
    }
    const hit = later.find((c) => writes.has(c.record));
    if (hit) throw new AicError('STALE_BASE', `${hit.record} changed after base ${base} (${hit.revision}). Read again and send again`, 'record_changed_after_base');
  }

  private async positionNoticesAfterBase(tx: DocTx, participant: ParticipantId, base: RevisionId, changes: ChangeRow[]): Promise<Notice[]> {
    const later = (await this.changedAfterBase(tx, participant, base)).filter((c) => c.position?.moved);
    const out: Notice[] = [];
    for (const c of changes) {
      for (const t of Object.values(c.position?.refs ?? {})) {
        const m = later.find((l) => l.record === t);
        if (m) out.push({ kind: 'position_moved', record: t, by: m.author ?? undefined });
      }
    }
    return out;
  }

  /** 참조 대상이 있고 내용만 기준 뒤에 바뀌었으면 통과시키고 알린다(011 9.2절 4번). */
  private async refNoticesAfterBase(tx: DocTx, participant: ParticipantId, base: RevisionId, rev: RevisionId): Promise<Notice[]> {
    const later = (await this.changedAfterBase(tx, participant, base)).filter((c) => c.after !== null);
    const out: Notice[] = [];
    for (const ref of await tx.refsOfRevision(rev)) {
      if (ref.kind === 'owner') continue;
      const hit = later.find((l) => l.record === ref.to);
      if (hit) out.push({ kind: 'ref_changed', record: ref.from, by: hit.author ?? undefined, detail: { target: ref.to, revision: hit.revision } });
    }
    return out;
  }

  private toChangeRows(view: StateView, resolved: Map<string, Touched>): ChangeRow[] {
    const rows: ChangeRow[] = [];
    for (const [id, c] of resolved) {
      const before = view.get(id)?.content ?? null;
      if (before === null && c.after === null) continue;
      if (sameContent(before, c.after)) continue;
      const refs = c.refs && Object.keys(c.refs).length > 0 ? c.refs : undefined;
      rows.push({
        record: id,
        type: c.type,
        owner: c.owner,
        before,
        after: c.after,
        position: refs || c.moved ? { ...(refs ? { refs } : {}), ...(c.moved ? { moved: true } : {}) } : null,
      });
    }
    return rows;
  }

  private async planned(
    tx: DocTx,
    plugin: PluginGetter,
    view: StateView,
    req: OperationRequest,
    participant: ParticipantId,
    instance: RecordId,
    artifact?: PassedArtifact,
    importer?: Importer,
    facts?: WriteFacts,
    inTurn = false,
  ): Promise<Planned & { temp: Map<string, string>; newFiles?: NewPluginFiles; madeFiles: string[] }> {
    const { touched, summary, sameAsTemp, newFiles: texts, madeFiles } = await this.planSteps(tx, plugin, view, req.steps, instance, participant, artifact, importer, facts);
    const { resolved, temp, replaced } = await this.assignIds(tx, touched);
    const clash = sameAsTemp?.(replaced);
    if (clash) throw clash;
    const changes = this.toChangeRows(view, resolved);
    const created = changes.filter((c) => c.before === null).map((c) => c.record);
    await this.rejectStale(tx, participant, req.base, new Set(changes.map((c) => c.record)), inTurn);
    const missing = changes.flatMap((c) => Object.values(c.position?.refs ?? {})).filter((t) => t.startsWith('$'));
    if (missing.length > 0) throw new AicError('INVALID_STATE', `Position references ${missing.join(', ')} disappeared within this request`);
    // 플러그인이 만든 파일의 글은 그 인스턴스의 validate 가 받는다(draft_3d_shape_files.md 5.2절)
    const newFiles = texts.size ? { owner: instance, texts } : undefined;
    const notices = [...(await this.checkCandidate(plugin, view, changes, newFiles)), ...(await this.positionNoticesAfterBase(tx, participant, req.base, changes))];
    const ids = Object.fromEntries([...temp].filter(([k]) => !k.startsWith('$~')));
    return { changes, ids, created, summary: replaceInText(summary, temp), notices, temp, ...(newFiles ? { newFiles } : {}), madeFiles };
  }

  private async applyOps(ctx: RequestContext, tx: DocTx, plugin: PluginGetter, req: OperationRequest, cause: Cause, merged: MergeResult, instance: RecordId, artifact?: PassedArtifact, made?: string[]): Promise<OperationOk> {
    const view = await this.history.view(tx, ctx.participant);
    const planned = await this.planned(tx, plugin, view, req, ctx.participant, instance, artifact, undefined, await this.writeFacts(tx, ctx), ctx.turnBase !== undefined);
    made?.push(...planned.madeFiles);
    return this.commitPlanned(ctx, tx, plugin, req, cause, merged, planned);
  }

  /**
   * apply_operation 의 plan 에 건네는 글쓴이, 차례, 때(turn-taking.md 4절). 데이터 들이기와 파일 맞추기에는 주지 않는다. 참여자의 이름은 그 작업의
   * 저장 작업에서 읽는다. 모르는 참여자는 AI 로 본다(cursorParty 와 같다).
   */
  async writeFacts(tx: DocTx, ctx: RequestContext): Promise<WriteFacts> {
    const row = await tx.participant(ctx.participant);
    const app = row?.kind === 'human' || !ctx.connection ? undefined : appTitle(ctx.connection.app);
    const writer = ctx.writer ?? { kind: row?.kind ?? ('ai' as const), name: app ?? row?.name ?? ctx.participant, ...(app ? { app } : {}) };
    return { writer, ...(ctx.turn ? { turn: ctx.turn } : {}), at: this.now() };
  }

  /**
   * 데이터 들이기의 실제 쓰기(draft_plugin_exchange.md 5.4절). event 안에서 부른다. apply_operation 의 조작과 같은 길이고 계획만 플러그인의 importData
   * 다. 임시 이름과 prefix, owner 검사, id 정하기, validate, 참조 색인, history 를 지나 revision 하나로 남고 restore 와 사람의 되돌리기가 그것을
   * 되돌린다. 원인은 사람의 말과 선택(apply_operation 과 같다)에 importData 를 더한 것이고, importCause 가 id 를 정한 뒤의 임시 이름 표로 만든다.
   */
  async applyImport(
    ctx: RequestContext,
    tx: DocTx,
    plugin: PluginGetter,
    merged: MergeResult,
    req: { requestId: string; base: RevisionId; humanWords?: string; selection?: string },
    instance: RecordId,
    importer: Importer,
    importCause: (temp: ReadonlyMap<string, string>) => Pick<Cause, 'importData' | 'relay'>,
  ): Promise<{ out: OperationOk; changes: ChangeRow[] }> {
    const op: OperationRequest = { requestId: req.requestId, base: req.base, steps: [], ...(req.humanWords ? { humanWords: req.humanWords } : {}), ...(req.selection ? { selection: req.selection } : {}) };
    const view = await this.history.view(tx, ctx.participant);
    const planned = await this.planned(tx, plugin, view, op, ctx.participant, instance, undefined, importer);
    // 조작이 없으므로 ops 는 남기지 않는다
    const { ops: _ops, ...rest } = await this.causeOf(tx, ctx, op);
    const out = await this.commitPlanned(ctx, tx, plugin, op, { ...rest, ...importCause(planned.temp) }, merged, planned);
    return { out, changes: planned.changes };
  }

  /**
   * 화면과 연결된 파일 맞추기의 실제 쓰기(draft_file_sync.md 4절). event 안에서 부른다. importer 가 있으면 파일에서 가져오기이고 applyImport 와 같은
   * 길(임시 이름, owner 검사, id 정하기, validate)을 지난다. 그 뒤 link 가 가져온 뒤의 상태와 플러그인의 요약을 받아 연결 record 의 변경과 이 revision 의
   * 요약을 낸다. 둘을 그 참여자의 revision 하나로 남기므로 restore 와 사람의 되돌리기가 함께 되돌린다. importer 가 없으면(파일에 쓰기, 연결 만들기와
   * 끊기) 연결 record 의 변경만 남는다. 원인은 사람의 말에 syncFile 을 더한 것이다(4.4절).
   */
  async applySync(
    ctx: RequestContext,
    tx: DocTx,
    plugin: PluginGetter,
    merged: MergeResult,
    req: { requestId: string; base: RevisionId; humanWords?: string },
    instance: RecordId,
    importer: Importer | null,
    syncFile: NonNullable<Cause['syncFile']>,
    link: (after: StateView, pluginSummary: string) => { change: ChangeRow | null; summary: string },
  ): Promise<OperationOk> {
    const op: OperationRequest = { requestId: req.requestId, base: req.base, steps: [], ...(req.humanWords ? { humanWords: req.humanWords } : {}) };
    const view = await this.history.view(tx, ctx.participant);
    const planned = importer
      ? await this.planned(tx, plugin, view, op, ctx.participant, instance, undefined, importer)
      : { changes: [] as ChangeRow[], ids: {}, created: [] as RecordId[], summary: '', notices: [] as Notice[] };
    const after: StateView = new Map(view);
    for (const c of planned.changes) {
      if (c.after === null) after.delete(c.record);
      else after.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: '' });
    }
    const { change, summary } = link(after, planned.summary);
    const changes = change ? [...planned.changes, change] : planned.changes;
    const created = change && change.before === null ? [...planned.created, change.record] : planned.created;
    // 조작이 없으므로 ops 는 남기지 않는다
    const { ops: _ops, ...rest } = await this.causeOf(tx, ctx, op);
    return this.commitPlanned(ctx, tx, plugin, op, { ...rest, syncFile }, merged, { changes, ids: planned.ids, created, summary, notices: planned.notices });
  }

  /**
   * 데이터 들이기의 미리보기(draft_plugin_exchange.md 5.3절). 실제 들이기와 같은 차례로 importData 를 부르고 id 를 정하고 validate 를 돌린다.
   * 저장 작업은 부르는 쪽이 버린다(그래서 id 의 번호도 남지 않는다). validate 의 오류는 던지지 않고 errors 에 담는다. candidate 는 바뀐 뒤의 상태다.
   */
  async previewImport(
    tx: DocTx,
    plugin: PluginGetter,
    view: StateView,
    participant: ParticipantId,
    base: RevisionId,
    instance: RecordId,
    importer: Importer,
  ): Promise<{ changes: ChangeRow[]; summary: string; notices: Notice[]; errors: Array<{ code: string; message: string }>; candidate: StateView }> {
    const { touched, summary, sameAsTemp } = await this.planSteps(tx, plugin, view, [], instance, participant, undefined, importer);
    const { resolved, temp, replaced } = await this.assignIds(tx, touched);
    // 데이터의 글이 임시 이름과 같은 거절은 실제 들이기(planned)와 같은 차례에 던진다
    const clash = sameAsTemp?.(replaced);
    if (clash) throw clash;
    const changes = this.toChangeRows(view, resolved);
    await this.rejectStale(tx, participant, base, new Set(changes.map((c) => c.record)));
    const candidate: StateView = new Map(view);
    for (const c of changes) {
      if (c.after === null) candidate.delete(c.record);
      else candidate.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: '' });
    }
    let notices: Notice[] = [];
    const errors: Array<{ code: string; message: string }> = [];
    try {
      notices = await this.checkState(plugin, candidate, changes);
    } catch (e) {
      // 검사의 거절(validate 의 오류, 없는 대상을 가리킴)은 미리보기의 답에 싣는다. 실행기의 한도와 플러그인 실패는 그대로 던진다
      if (!(e instanceof AicError) || e.code === 'RESOURCE_LIMIT' || e.code === 'PLUGIN_FAILURE') throw e;
      errors.push({ code: e.reason ?? e.code, message: e.message });
    }
    return { changes, summary: replaceInText(summary, temp), notices, errors, candidate };
  }

  /** 계획한 변경을 그 참여자의 revision 하나로 남기고 성공 응답을 만든다(applyOps, applyImport). */
  private async commitPlanned(ctx: RequestContext, tx: DocTx, plugin: PluginGetter, req: OperationRequest, cause: Cause, merged: MergeResult, planned: Planned): Promise<OperationOk> {
    const rev = await this.history.appendParticipantRevision(tx, ctx.participant, {
      kind: 'op',
      participant: ctx.participant,
      tool: ctx.tool,
      requestId: req.requestId,
      cause,
      summary: planned.summary,
      changes: planned.changes,
    });
    await this.indexRefs(tx, plugin, rev, planned.changes);
    const removed = await this.removalNotices(tx, await this.history.view(tx, ctx.participant), planned.changes);
    const refNotices = await this.refNoticesAfterBase(tx, ctx.participant, req.base, rev);
    return this.success(ctx, tx, req.base, rev, { ...planned, notices: [...planned.notices, ...refNotices, ...removed] }, merged);
  }

  private async applyCorrection(ctx: RequestContext, tx: DocTx, plugin: PluginGetter, req: OperationRequest, cause: Cause, instance: RecordId, made?: string[]): Promise<OperationOk> {
    const baseSeq = revisionSeq(req.base);
    const conflicts: Conflict[] = [];
    for (const id of req.resolves ?? []) {
      const c = await tx.conflict(id);
      if (!c) throw new AicError('TARGET_NOT_FOUND', `Cannot find conflict ${id}`);
      if (c.resolvedBy) throw new AicError('INVALID_STATE', `Conflict ${id} is already resolved (${c.resolvedBy})`, 'already_resolved');
      for (const s of c.sides) {
        if (revisionSeq(s.revision) > baseSeq) throw new AicError('STALE_BASE', `Base ${req.base} does not include the conflicting ${s.revision}. Read again and send again`, 'conflict_not_seen');
      }
      // 검토한 그대로일 때만 적용한다(011 9.4절). 읽을 때 준 쪽의 값이 기준 안에 있으면 요청자가 본 것이다.
      const sides = await this.merge.currentSides(tx, c);
      for (const s of sides) {
        if (revisionSeq(s.revision) > baseSeq) throw new AicError('CONFLICT', `${s.record} changed again in ${s.revision} after the conflict. Read again and choose again`, 'changed_since_conflict');
      }
      conflicts.push({ ...c, sides });
    }
    const view = await this.history.view(tx, ctx.participant);
    const planned = await this.planned(tx, plugin, view, req, ctx.participant, instance, undefined, undefined, await this.writeFacts(tx, ctx), ctx.turnBase !== undefined);
    made?.push(...planned.madeFiles);
    const afterOps: StateView = new Map(view);
    for (const c of planned.changes) {
      if (c.after === null) afterOps.delete(c.record);
      else afterOps.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: '' });
    }
    const prepared = await this.merge.prepareCorrection(tx, ctx.participant, conflicts, afterOps, planned.changes, req.take);
    // 처리되는 revision 에 걸린 부딪힘이 더 있으면 함께 풀어야 한다
    const coveredSet = new Set(prepared.covered.map((a) => a.revision));
    const chosen = new Set(conflicts.map((c) => c.id));
    const others: Conflict[] = [];
    for (const c of await tx.openConflicts()) {
      if (!chosen.has(c.id) && (await this.merge.currentSides(tx, c)).some((s) => coveredSet.has(s.revision))) others.push(c);
    }
    if (others.length > 0) throw new AicError('CONFLICT', `Conflicts ${others.map((c) => c.id).join(', ')} of the same revision must be resolved together`, 'partial_resolution', others);

    await this.checkResolution(tx, ctx.participant, conflicts, prepared.final, cause);
    // take 로 고른 내용도 그 record 를 바꾸는 것이므로 같은 검사를 받는다(029 4절 7). 조작이 만든 파일의 글도 같이 건넨다
    const notices = await this.checkState(plugin, prepared.final, prepared.changes, planned.newFiles);
    const withdrawn = prepared.withdrawn.length > 0 ? ` Withdrawn revisions: ${prepared.withdrawn.join(', ')}.` : '';
    const summary = `Resolved conflicts ${conflicts.map((c) => c.id).join(', ')}.${withdrawn} ${planned.summary}`.trim();
    const rev = await this.merge.resolve(tx, prepared, { participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause: { ...cause, resolves: req.resolves, ...(req.take ? { take: req.take } : {}) }, summary });
    await this.indexRefs(tx, plugin, rev, prepared.changes);
    await this.merge.recheckPending(tx);
    // 보정은 공통에 바로 들어가므로 다른 참여자에게도 알림을 남긴다.
    const removed = await this.removalNotices(tx, await this.history.commonState(tx), prepared.changes);
    let idx = 0;
    for (const n of removed) {
      for (const b of await tx.branches()) {
        if (b.participant !== COMMON && b.participant !== ctx.participant) await tx.insertNotice(revisionSeq(rev), idx++, b.participant, { ...n, by: ctx.participant });
      }
    }
    const out = await this.success(ctx, tx, req.base, rev, { ...planned, summary, notices: [...planned.notices, ...notices, ...removed] }, { applied: prepared.covered, conflicts: [], notices: [], records: prepared.changes.map((c) => c.record), mergeRevision: rev });
    return prepared.withdrawn.length > 0 ? { ...out, withdrawn: prepared.withdrawn } : out;
  }

  /**
   * 보정이 999 3절의 범위 안인지 칸 단위로 본다. 사람 쪽 revision 이 바꾼 칸의 바뀐 뒤 값이 보정 결과에
   * 그대로 있으면 통과하고, 그렇지 않으면 요청의 원인에 사람의 선택이 있어야 통과한다.
   */
  async checkResolution(tx: DocTx, requester: ParticipantId, conflicts: Conflict[], final: StateView, cause: Cause): Promise<void> {
    if ((await tx.participant(requester))?.kind === 'human') return;
    if (cause.choice) return;
    for (const c of conflicts) {
      for (const s of c.sides) {
        if (s.participant === null || (await tx.participant(s.participant))?.kind !== 'human') continue;
        const change = await this.netChange(tx, s.participant, s.revision, s.record);
        if (!change) continue;
        const now = final.get(s.record)?.content ?? null;
        if (change.after === null) {
          if (now !== null) throw this.discarded(c, s.record);
          continue;
        }
        if (now === null) throw this.discarded(c, s.record);
        for (const field of changedFields(change.before, change.after)) {
          if (!sameContent(fieldOf(change.after, field), fieldOf(now, field))) throw this.discarded(c, s.record, field);
        }
      }
    }
  }

  /**
   * AI 의 되돌리기가 사람이 마지막으로 바꾼 칸을 바꾸면 사람의 선택을 요구한다(999 3절). 견주는 값은 공통의 값이다.
   * 사람의 아직 남은 변경은 AI 의 상태에 없고, 합칠 때 부딪힘으로 잡힌다.
   */
  private async checkRestore(tx: DocTx, requester: ParticipantId, changes: ChangeRow[], cause: Cause): Promise<void> {
    if ((await tx.participant(requester))?.kind === 'human' || cause.choice) return;
    const common = await this.history.commonState(tx);
    const human = async (p: string | null | undefined) => Boolean(p) && (await tx.participant(p as string))?.kind === 'human';
    const refuse = (record: RecordId, field?: string) =>
      new AicError('CONFLICT', `This restore discards ${record}${field ? `'s ${field}` : ''} that the person changed. Ask the person and send again with their answer in chosen_by_human`, 'human_change_discarded');
    const checked = changes.filter((c) => !sameContent(common.get(c.record)?.content ?? null, c.after));
    const ownersOf = await this.fieldOwners(tx, checked.map((c) => c.record));
    for (const c of checked) {
      const now = common.get(c.record)?.content ?? null;
      const owners = ownersOf.get(c.record)!;
      if (now === null || c.after === null) {
        for (const [field, owner] of owners) if (await human(owner)) throw refuse(c.record, field);
        continue;
      }
      for (const field of changedFields(now, c.after)) {
        if (await human(owners.get(field))) throw refuse(c.record, field);
      }
    }
  }

  /**
   * 공통 history 를 따라가 record 마다 칸마다 마지막으로 바꾼 참여자를 찾는다. 공통 history 전체가 아니라 그 record 들의 변경만
   * 한 번에 읽는다(032 2.2절). 되돌리기가 바꾸는 record 가 많아도 문장 수는 늘지 않는다.
   */
  private async fieldOwners(tx: DocTx, records: RecordId[]): Promise<Map<RecordId, Map<string, string | null>>> {
    const out = new Map<RecordId, Map<string, string | null>>(records.map((r) => [r, new Map()]));
    if (records.length === 0) return out;
    const changes = await tx.commonChangesAfter(0, records);
    // correctionAuthor 가 revision 마다 종류를 묻는다. 한 번에 읽어 두면 저장 작업이 기억한다
    await tx.revisionInfos(changes.map((c) => c.revision));
    for (const c of changes) {
      const owners = out.get(c.record)!;
      for (const field of changedFields(c.before, c.after)) {
        // 보정은 한 revision 에 양쪽의 변경을 담는다. 그 값을 처음 쓴 사람의 것으로 친다.
        owners.set(field, (await this.correctionAuthor(tx, c.revision, c.record, field, c.after)) ?? c.author);
      }
    }
    return out;
  }

  private async correctionAuthor(tx: DocTx, revision: RevisionId, record: RecordId, field: string, after: unknown): Promise<string | null> {
    const seq = revisionSeq(revision);
    if ((await tx.revisionInfo(revision))?.kind !== 'correction') return null;
    for (const m of await tx.mergesUpTo(seq)) {
      if (m.mergeRevision !== revision) continue;
      const r = await tx.revisionInfo(m.participantRevision);
      const change = await tx.changeOfRecord(m.participantRevision, record);
      if (!r || !change || (await tx.participant(r.branch))?.kind !== 'human') continue;
      if (changedFields(change.before, change.after).includes(field) && sameContent(fieldOf(change.after, field), fieldOf(after, field))) return r.branch;
    }
    return null;
  }

  /** 그 참여자가 그 record 를 바꾼 처음과 끝. 두 번 고쳤으면 첫 고침에서 바꾼 칸도 봐야 한다. */
  private async netChange(tx: DocTx, participant: ParticipantId, revision: RevisionId, record: RecordId): Promise<{ before: unknown; after: unknown } | null> {
    const upTo = revisionSeq(revision);
    const touching = (await this.history.pendingRevisions(tx, participant))
      .filter((r) => r.seq <= upTo)
      .flatMap((r) => r.changes.filter((c) => c.record === record));
    if (touching.length > 0) return { before: touching[0].before, after: touching[touching.length - 1].after };
    return tx.changeOfRecord(revision, record);
  }

  private discarded(c: Conflict, record: RecordId, field?: string) {
    return new AicError('CONFLICT', `Conflict ${c.id}: this fix discards ${record}${field ? `'s ${field}` : ''} that the person changed. Ask the person and send again with their answer in chosen_by_human`, 'human_change_discarded', [c]);
  }

  private async nameOf(tx: DocTx, id: string | null): Promise<string> {
    return id ? ((await tx.participant(id))?.name ?? id) : 'shared';
  }

  /**
   * 기준으로 쓸 수 있는 응답이 함께 주는 것: 다른 참여자의 변경 전체, 알림, 풀리지 않은 부딪힘(011 11.2절), 지금 편집
   * 인스턴스와 열린 옮기기 제안(032 3.5절). AI 가 일하는 중에도 사람의 제안을 알게 하기 위해서다.
   */
  async responseContext(tx: DocTx, participant: ParticipantId, base: RevisionId, extra: Notice[] = []) {
    const others: PendingChange[] = [];
    for (const b of await tx.branches()) {
      if (b.participant === COMMON || b.participant === participant) continue;
      others.push(...(await this.history.pendingRevisions(tx, b.participant)).map(toPendingChange));
    }
    const stored = await tx.noticesFor(participant, revisionSeq(base));
    const notices: Notice[] = [];
    for (const n of [...extra, ...stored]) notices.push(n.by ? { ...n, by: await this.nameOf(tx, n.by) } : n);
    return { others_pending: others, notices, conflicts: await tx.openConflicts(), editing: await this.editingInfo(tx), ...(await this.proposalExtra(tx)) };
  }

  /** 한 요청에서 여러 번 합쳤으면(옮기기 commit) 하나로 모은다. 마지막 합치기 revision 이 대표다. */
  async mergedInfo(tx: DocTx, merged: MergeResult | MergeResult[]) {
    const all = Array.isArray(merged) ? merged : [merged];
    const done = all.filter((m) => m.mergeRevision);
    if (done.length === 0) return null;
    const from: string[] = [];
    for (const m of done) for (const a of m.applied) from.push(await this.nameOf(tx, a.participant));
    return {
      revision: done[done.length - 1].mergeRevision!,
      from: [...new Set(from)],
      revisions: done.flatMap((m) => m.applied.map((a) => a.revision)),
      records: [...new Set(done.flatMap((m) => m.records))],
    };
  }

  /** 성공 응답. 외부 연결의 사람이 고르는 설정(Links.chooseOption, 032 32절)도 이것으로 인스턴스 이름 바꾸기와 같은 응답을 만든다. */
  async success(ctx: RequestContext, tx: DocTx, base: RevisionId, rev: RevisionId, planned: Planned, merged: MergeResult): Promise<OperationOk> {
    const context = await this.responseContext(tx, ctx.participant, base, planned.notices);
    const conflictNote = context.conflicts.length > 0 ? ` There are ${context.conflicts.length} unresolved conflicts.` : '';
    const edited = await this.editedScreens(tx, ctx, planned.changes, context.editing.id);
    return {
      ok: true,
      revision: rev,
      ids: planned.ids,
      created: planned.created,
      summary: `${planned.summary}${conflictNote}`,
      merged: await this.mergedInfo(tx, merged),
      ...context,
      ...(edited.length ? { edited, editedNote: editedNote(edited) } : {}),
    };
  }

  /**
   * AI 가 이 요청으로 개념 record 를 고친 화면 가운데 편집 인스턴스가 아닌 것(rawdev 2026-12-11). 사람의 화면은 옮겨 가지 않으므로 응답에 그 화면을
   * 적고, 화면 목록이 그 화면에 "AI 가 고침" 표시를 단다(aiEditedScreens). 사람의 변경과 인스턴스, 그룹, 코어 record(메모, 링크) 는 넣지 않는다.
   */
  private async editedScreens(tx: DocTx, ctx: RequestContext, changes: readonly ChangeRow[], editing: RecordId): Promise<EditedScreen[]> {
    const owners = new Set<RecordId>();
    for (const c of changes) if (c.owner && c.owner !== editing && c.type !== 'instance' && !isGroupRecord(c) && !isCoreRecord(c)) owners.add(c.owner);
    if (owners.size === 0 || (await tx.participant(ctx.participant))?.kind !== 'ai') return [];
    const screens = await this.instanceState(tx);
    return [...owners].sort(compareCodeUnits).flatMap((id) => {
      const c = screens.get(id)?.content as InstanceContent | undefined;
      return c ? [{ id, title: this.instanceTitle(c), package: c.package }] : [];
    });
  }

  /** 그 작업에서 AI 가 편집 인스턴스가 아닌 채로 고친 화면과 그 마지막 revision. */
  aiEditedScreens(documentId: string): Record<RecordId, RevisionId> {
    return Object.fromEntries(this.aiEdits.get(documentId) ?? []);
  }

  /** 저장이 끝난 응답에 edited 가 있으면 화면마다 그 revision 을 적는다. event 가 onCommit 앞에 부른다. */
  private noteAiEdits(documentId: string, response: unknown): void {
    const r = response as { edited?: EditedScreen[]; revision?: RevisionId } | null;
    if (!r?.edited?.length || !r.revision) return;
    const map = this.aiEdits.get(documentId) ?? new Map<RecordId, RevisionId>();
    this.aiEdits.set(documentId, map);
    for (const s of r.edited) map.set(s.id, r.revision);
  }
}

/** 편집 인스턴스가 아닌 화면을 고친 응답의 한 줄(rawdev 2026-12-11). 사람의 화면은 옮겨 가지 않고 화면 목록에 표시만 생긴다. */
export function editedNote(edited: readonly EditedScreen[]): string {
  const names = edited.map((s) => `${s.id} ${s.title} (${s.package})`).join(', ');
  return `Edited screen ${names}, which is not the editing instance. The person's screen did not move; the screen list marks it as changed by the AI. To let the person see the change, use show_on_screen with that instance`;
}

/** 코어 조작의 거절 가운데 입력의 모양이 틀린 것(formPointer 를 붙인다). 까닭이 없는 거절(빈 칸, 모르는 조작)도 같다. */
const SHAPE_REASONS: readonly string[] = ['edits_invalid', 'external_invalid'];

/**
 * 입력이 틀려 거절된 조작의 글 끝에 붙이는 한 문장(rawdev 2026-12-09). describe_document 는 조작을 이름, 요약, 입력 칸 이름으로만 실으므로 칸의
 * 설명과 예를 읽는 방법을 알린다. known 은 그 이름의 조작이 편집 화면이나 코어에 있는지다.
 */
export function formPointer(text: string, op: string, known: boolean): string {
  const how = known
    ? `If you are not sure of the input fields of ${op}, read its full form with describe_document operations: ["${op}"]`
    : 'describe_document lists the operations of the editing screen and the core; read the full form of one with describe_document operations: ["its name"]';
  return `${text.replace(/\.\s*$/, '')}. ${how}`;
}

/** 이 작업을 쓴 코드보다 낮은 코드로는 쓰거나 만들지 않는다(033 4.3절). 새 버전으로 쓴 작업을 옛 코드가 고치지 않게 한다. */
function olderPlugin(instance: RecordId, content: InstanceContent, plugin: LoadedPlugin): AicError {
  return new AicError(
    'INCOMPATIBLE_VERSION',
    `${instance} in this work was written with ${content.package} ${content.version} and the core now has ${plugin.manifest.version}. A lower version does not write or generate`,
    'older_plugin',
  );
}

/**
 * switch revision 을 읽는 글(032 3.5절). AI 가 제안하고 사람이 동의하면 "옮김: p1 에서 p2 로(사람 동의, h40)",
 * 사람이 화면에서 바로 옮기면 "(사람이 옮김, h40)", 커서를 쥔 AI 가 바로 옮기면 "(AI 가 옮김, h40)" 과 적은 이유, 사람이 제안하고 AI 가 받아들인
 * 옛 옮김은 "(사람 제안, AI 동의, h40)" 이다. 실행한 쪽(revision 의 who)은 마지막에 답한 쪽이다.
 */
export function switchText(revision: RevisionId, c: SwitchCause, proposer: 'human' | 'ai'): string {
  const how =
    c.mode === 'direct' ? 'switched by the person' : c.mode === 'ai_direct' ? 'switched by the AI' : c.mode === 'without_ai' ? 'switched without AI confirmation' : proposer === 'human' ? 'proposed by the person, agreed by the AI' : 'agreed by the person';
  // 사람이 바로 옮기거나 AI 의 제안에 동의한 것은 보통의 옮김이라 남은 변경이 있을 때만 적는다
  const left =
    c.mode === 'without_ai' || c.pendingHuman.length > 0
      ? `. Changes by the person the AI has not seen yet: ${c.pendingHuman.length ? c.pendingHuman.join(', ') : 'none'}`
      : '';
  return `Switch: from ${c.from} to ${c.to} (${how}, ${revision})${c.reason ? `. Reason: ${c.reason}` : ''}${left}`;
}

function changedFields(before: unknown, after: unknown): string[] {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !sameContent(b[k], a[k]));
}

function fieldOf(content: unknown, field: string): unknown {
  return (content as Record<string, unknown> | null)?.[field] ?? null;
}

/**
 * 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 코어는 플러그인 내용의 뜻을 모르므로 글 값 전체가 임시 이름과 같으면 모두 바꾼다. 바꾼 임시
 * 이름은 replaced 에 모은다.
 */
function replaceTemps(value: unknown, temp: Map<string, string>, replaced: Set<string>): unknown {
  if (typeof value === 'string') {
    const real = temp.get(value);
    if (real === undefined) return value;
    replaced.add(value);
    return real;
  }
  if (Array.isArray(value)) return value.map((v) => replaceTemps(v, temp, replaced));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceTemps(v, temp, replaced)]));
  }
  return value;
}

function replaceInText(text: string, temp: Map<string, string>): string {
  let out = text;
  for (const k of [...temp.keys()].sort((a, b) => b.length - a.length)) out = out.split(k).join(temp.get(k)!);
  return out;
}
