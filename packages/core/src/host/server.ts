// 코어 프로그램의 HTTP 입구. MCP 와 호스트 화면이 같은 auth 와 engine 경로를 지난다(017 5.2절).
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  AiActivityView,
  ChatWatchView,
  ArchiveMoveRequest,
  ConceptPickInput,
  ConceptSelectionInput,
  GroupsRequest,
  HostCapabilities,
  MeasurementInput,
  OperationRequest,
  SaveOutputInput,
  ParticipantId,
  ReceiverChat,
  ReceiverView,
  SelectionInput,
  SettleReportsRequest,
  SwitchAction,
  SwitchProposalView,
  TurnChatView,
  TurnFill,
  TurnPart,
  WaitingQuestions,
  WaitingSelection,
} from '@aic/protocol';
import { Activity } from '../activity/activity.ts';
import { BRIDGE_GAP_MS, BRIDGE_RETURN_MS, BridgeWatches, type NoticeKind } from '../activity/bridges.ts';
import { ChatWindows } from '../activity/windows.ts';
import { ChatTitles } from '../activity/chat-titles.ts';
import { receiverApp, Receivers, sameName, type AutoReceiver } from '../activity/receivers.ts';
import { Tips } from '../activity/tips.ts';
import { Archives } from '../archive/archive.ts';
import { WorkTrash } from '../trash/trash.ts';
import { ScreenGroups } from '../groups/groups.ts';
import { AI_ID, Auth, checkLocalRequest, HUMAN_ID, lanAddresses, lanPeerAllowed } from '../auth/auth.ts';
import { lanSwitchRefusal, LOCAL_ONLY, LOCAL_ONLY_TEXT, onThisComputer, ParticipantError, Participants, participantsRefusal, REMOTE_FOLDER_MISSING_TEXT, withoutFolderPath } from '../auth/participants.ts';
import { listedParticipant } from '../auth/work-access.ts';
import { ConceptScreens } from '../concept/concept.ts';
import { appKind, appName, appTitle, type AppKind } from '../cursor/cursor.ts';
import { AicError, Engine, PERSON_ADDS_SCREEN, type RequestContext } from '../engine/engine.ts';
import { Generations } from '../generation/generation.ts';
import { ExternalConnections, type ExternalConnectRequest, type ExternalDisconnectRequest } from '../link/external.ts';
import { Links } from '../link/links.ts';
import { Relays } from '../link/relay.ts';
import { WorkFiles } from '../files/files.ts';
import { FileSync } from '../files/sync.ts';
import { verifiedStream } from '../files/folder.ts';
import { dataMediaType } from '../files/merge.ts';
import { exportSample, Manuals } from '../manual/manual.ts';
import { buildMcpServer, type JoinedWork } from '../mcp/mcp.ts';
import { measureMcpServer, toolCallWires, toolWireStore, type ToolUsageLog } from '../mcp/tool-usage.ts';
import { Reads } from '../reads/reads.ts';
import { Showings } from '../show/show.ts';
import type { AdvisoryStatus, PluginAdvisories } from '../registry/advisories.ts';
import type { PluginManager } from '../registry/manager.ts';
import type { UpdateNotice } from '../registry/updates.ts';
import type { UsageStats } from '../registry/usage-stats.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import { CursorSetting } from '../settings/cursor.ts';
import { isLanguage, LANGUAGES, LanguageSetting, type Language } from '../settings/language.ts';
import { FolderListError, listFolders } from '../store/folders.ts';
import type { PickFolder } from './pick-folder.ts';
import { Door, LanSwitch, type LanView } from './lan.ts';
import { blockedPort } from './ports.ts';
import { acceptEventSockets } from './socket-events.ts';
import { CHAT_HEADER, chatOf, CODEX_THREAD, CODEX_THREAD_HEADER, codexThreadOf, newAiConnection, PHONE_HEADER, PID_HEADER, startGuideView, WAKE_AGAIN_HEADER, WAKE_ENDED, WAKE_HEADER, WAKE_INBOX, WINDOW_HEADER, windowOf, type AiConnection, type CodexWatchChat, type InboxState, type SessionHooks } from './start-guide.ts';
import { StorageUnavailableError } from '../store/routing.ts';
import { checkHandoff, exportHandoffWork, importHandoff, type HandoffDeps } from './handoff.ts';
import { BUNDLE_MAX_BYTES } from '../store/bundle.ts';
import { needSpace, type HandoffStorage } from '../store/handoff.ts';
import { StorageRequestError, type LoginInput, type StorageCatalog } from '../store/storages.ts';
import { StoreBusyError, type ParticipantRow } from '../store/store.ts';
import {
  exportStorage,
  exportWork,
  exportWorkBundle,
  importStorage,
  TransferError,
  type ExportBundleResult,
  type ExportWorkResult,
  type FolderFileOpener,
  type FolderOutputOpener,
  type ImportFolder,
} from '../store/transfer.ts';
import { Switches } from '../switch/switch.ts';
import { QuestionDeliveries } from '../questions/delivery.ts';
import { Launch, type LaunchHooks } from '../launch/launch.ts';
import { RoutineRoles } from '../routines/roles.ts';
import { RoutineRuns } from '../routines/runs.ts';
import { isQuestionOp } from '../questions/operations.ts';
import { screenAnswerLog } from '../questions/questions.ts';
import { talkChoice, writeTalk } from '../talks/talks.ts';
import { talkRows, talkViews } from '../talks/view.ts';
import { BACKGROUND_ENGINES, BackgroundRuns, isRunChat, type RunTicket } from '../turns/background.ts';
import { turnSetup } from '../turns/setup.ts';
import { Teams } from '../turns/teams.ts';
import { JOINT_NOTE_MS, personRounds, TURN_REMIND_MS, Turns, type PickedChat } from '../turns/turns.ts';
import { Phone, type PhoneOptions } from '../phone/phone.ts';
import { Undos } from '../undo/undo.ts';
import { WorkStarts, type StartMine, type StartView } from '../workstart/workstart.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST_UI_DIR = path.resolve(here, '../../../host-ui/src');

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// 플러그인 화면은 sandbox iframe 안에서 돈다. sandbox 만으로 통신이 모두 막히지 않으므로 통신 제한을 함께 건다(011 2.1절).
// media-src blob: 은 화면이 호스트에게 받은 작업 폴더의 파일(Blob)을 스스로 만든 blob: 주소로 <video>, <audio> 에 거는 것만 연다(work-folder.md
// 9절 1번). 바깥 주소는 여전히 막힌다.
const PLUGIN_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
// CSP 가 다루지 않는 통로를 막는다. 미리 연결하기(preconnect, prerender), 이름 찾기(dns-prefetch), WebRTC 는 위의 CSP 와 sandbox 를 지나 바깥에 닿았다
// (2026-12-25, Chrome 과 Edge 159, tests/browser/plugin-isolation.check.mts). 빈 목록은 이 문서와 그 안의 srcdoc 틀이 여는 연결을 모두 막고
// data: 와 blob: 은 그대로 둔다. Chrome 은 152 부터 지키고(Edge 는 159 에서 확인) 이것을 모르는 브라우저는 그냥 넘긴다.
const PLUGIN_CONNECTIONS = '()';
// 메모의 그림은 키를 머리글로 보내 fetch 로 받고 URL.createObjectURL 로 보인다(032 10.3절). 그래서 img-src 에 blob: 이 있다.
const HOST_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// 그림 응답 자체도 문서로 열려 무엇을 실행하지 않게 한다.
const IMAGE_CSP = "default-src 'none'";
// 내려받는 출력 파일(032 30절). 내려받기만 하고 이 주소에서 열려도 아무것도 실행하지 않는다.
const DOWNLOAD_CSP = "default-src 'none'; sandbox";
/** 가져오기로 받는 파일(SQLite 파일이나 작업 묶음 zip)의 한도(바이트). 묶음 안의 work.sqlite 를 푼 크기의 한도(bundle.ts 의 BUNDLE_LIMITS)도 같다. */
const IMPORT_MAX = 1024 * 1024 * 1024;

/** 내보내기와 가져오기의 거절과 확인 실패는 다른 오류처럼 응답에 코드와 글로 적는다. 까닭과 값도 실어 화면이 고른 언어의 글을 만든다. */
function rethrowTransfer(e: unknown): never {
  if (e instanceof TransferError) throw new AicError(e.code, e.message, e.reason, undefined, e.details);
  throw e;
}

/**
 * 원격 참여자에게 가는 거절에서 이 컴퓨터의 폴더 경로를 뺀다(draft_participant_cursor.md 2.3절). 작업 폴더가 이 컴퓨터에 없다는 거절(folder_missing)만
 * 글과 details 에 경로를 싣는다. 플러그인 화면이 작업 폴더의 파일을 읽다가 원격 참여자에게도 갈 수 있다.
 */
function forRemote(e: unknown): unknown {
  if (!(e instanceof AicError) || e.reason !== 'folder_missing') return e;
  return new AicError(e.code, REMOTE_FOLDER_MISSING_TEXT, e.reason);
}
/**
 * 화면의 요청 표(rawdev 2026-12-15). 호스트 화면은 코어에 보내는 요청마다 이 머리글에 표를 붙인다. 그 요청이 플러그인을 부르면 코어가 그 사람의
 * 화면에 plugin-call 로 알린다(startCoreServer 의 pluginCalls). 표는 알림에 그대로 실리므로 모양을 좁게 본다. 맞지 않으면 표가 없는 요청이다.
 */
const SCREEN_REQUEST_HEADER = 'x-aic-request';
/** 쉬는 연결을 닫기까지의 시간. 플러그인 호출이 주 스레드를 막는 가장 긴 시간보다 길다(아래 http.createServer 뒤의 주석). */
export const KEEP_ALIVE_MS = 65_000;
const SCREEN_REQUEST = /^[A-Za-z0-9-]{8,64}$/;
// OAuth 의 돌아오는 주소가 보이는 한 줄(032 31.6절). 아무것도 불러오거나 실행하지 않는다.
const CALLBACK_CSP = "default-src 'none'";
/**
 * 돌아오는 주소의 한 줄. 사람이 브라우저에서 보는 쪽이라 호스트 화면과 같은 언어 설정(settings/language.ts)을 따른다(999 4.2절, rawdev
 * 2026-11-30). 이 쪽은 호스트 화면의 사전을 읽지 않는 코어의 글이라 두 언어를 여기 둔다.
 */
const CALLBACK_TEXT: Record<Language, { done: string; failed: string }> = {
  en: { done: 'Approval is done. Close this window and go back to AIC.', failed: 'Approval failed. Open it again on the external connection screen of AIC.' },
  ko: { done: '승인이 끝났습니다. 이 창을 닫고 AIC 로 돌아가세요.', failed: '승인하지 못했습니다. AIC 의 외부 연결 화면에서 다시 여세요.' },
};

/**
 * 사람 키로 /mcp 에 붙으면 주는 거절의 글(rawdev 2026-12-09). MCP 를 부르는 쪽(AI 앱이나 스크립트)이 읽으므로 영어다. Codex 가 스크립트로 사람 키를
 * 써서 MCP 로 고치자 그 변경이 사람의 것으로 남고, 커서가 사람에게 갔으며, 선택을 AI 대화가 맡지 않아 다른 대화가 같은 선택을 다시 다뤘다.
 */
export const PERSON_KEY_MCP =
  "This is a person's connection ID. AIC's MCP server is for AI chat apps, which connect with the AI's connection ID through aic bridge. Register the chat app with aic setup <app> (claude-code, claude-desktop, codex or gemini-cli). Do not use the person's connection ID from keys.json or the screen address.";

/** 이어 하기 묶음에 든 저장소 정보 가운데 사람에게 알리는 것(draft_work_handoff.md 5절, 8절 C). 비밀번호와 접속 주소는 처음부터 없다. */
function handoffStorageView(s: HandoffStorage): { kind: HandoffStorage['kind']; name: string; host?: string; port?: number; database?: string; user?: string } {
  return s.kind === 'sqlite' ? { kind: s.kind, name: s.name } : { kind: s.kind, name: s.name, host: s.host, port: s.port, database: s.database, user: s.user };
}

/** 내려받는 파일 이름에 넣을 작업 이름. 파일 이름에 쓰지 못하는 글자를 바꾸고 길이를 줄인다. */
function fileNamePart(title: string): string {
  const s = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || 'work';
}

/**
 * 내려받는 응답의 Content-Disposition(작업의 파일 내려받기). filename 칸은 ASCII 밖의 글자와 따옴표, 역빗금을 _ 로 바꾸고, filename* 칸은
 * UTF-8 을 % 로 적되 encodeURIComponent 가 그대로 두는 ' ( ) * 도 % 로 적는다(RFC 5987 의 값에 들지 않는 글자). 줄바꿈과 제어 글자는 어느 칸에도
 * 그대로 들지 않는다.
 */
function attachmentHeader(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 호스트 화면은 2단계부터 고칠 수 있고, 3단계부터 결과물에서 고를 수 있다(030 6.3절). */
const CAPABILITIES: HostCapabilities = { edit: true, selection: true };

/**
 * MCP 대화마다 코어가 메모리에 두는 것. client 는 start_work 가 받은 대화창, codexThread 는 그 Codex 대화 번호, work 는 마지막으로 작업 도구를 부른 작업이다.
 * kind 와 id 는 연결할 때 정한다(turn-taking.md 4절). id 는 Claude Code 의 bridge 가 보낸 번호이고, 같은 대화를 다른 창이 나중에 열었을 때만 바뀐다.
 */
interface Chat {
  client: string | null;
  codexThread: string | null;
  work: string | null;
  kind: AppKind;
  id: string | null;
  /** 이 창만의 번호(WINDOW_HEADER). 같은 대화를 더 나중에 연 창이 있으면 id 가 이것이 된다. */
  own: string | null;
  /** 마지막 요청에 aic bridge 가 스스로 깨운다는 머리글(WAKE_HEADER)이 있었는가. AI 에게 하는 말을 고르는 데만 쓴다. */
  wake: boolean;
  /** 이 세션에서 그 머리글이나 그만두었다는 머리글(WAKE_ENDED)을 한 번이라도 보았는가. */
  waked: boolean;
  /** 그 머리글이 있는 대화가 도구를 처음 부른 때(ms). 이때부터 지켜보기 연결을 기다린다. */
  wakeSince: number | null;
  /** 그 bridge 가 그만두었다가 다시 시작한 때의 머리글(WAKE_AGAIN_HEADER). */
  wakeAgain: unknown;
  /** 그 bridge 가 휴대폰의 요청을 아는가(PHONE_HEADER). */
  phone: boolean;
  /** 토론의 백그라운드 참가자가 표로 연 세션이면 그 실행. 대화창이 아니므로 대화의 목록과 수, 받을 대화, 커서의 주인에 넣지 않는다. */
  run: RunTicket | null;
}

/** 머리글이 있는데 지켜보기 연결이 이만큼 오지 않으면 깨우지 못하는 대화로 보고 AI 에게 aic watch 를 알린다. */
const INBOX_MISSING_MS = 10_000;
/** 휴대폰의 요청을 받으려는 Codex 대화의 watcher 가 붙기를 기다리는 시간. */
const PHONE_WATCH_MS = 20_000;
/** aic watch 가 끝난 대화가 마지막 요청 뒤 이만큼은 일하는 중이고 곧 다시 켠다고 본다. 화면의 눈 아이콘이 "잠시 꺼짐" 으로 보는 시간과 같다. */
const WATCH_AWAY_MS = 2 * 60_000;
/** 받을 대화가 바뀌었는지 보기까지(잇달아 바뀐 것을 한 번에 본다)와, 시간이 지나 바뀐 것을 이따금 보는 간격(chat-receiver.md 5절). */
const RECEIVER_WAIT_MS = 100;
const RECEIVER_LOOK_MS = 5_000;
/** 토론에 넣을 대화의 목록에 싣는 작업의 이름을 다시 읽기까지. */
const TITLES_KEEP_MS = 60_000;
/** 사람이 보낸 것을 받을 작업을 찾다가 이만큼 읽지 못하면 그만둔다. */
const SENT_FAILS_MAX = 5;
/** aic bridge 의 물음에 답할 때 휴지통 표시를 기다리는 시간. 답하지 않는 저장소 하나가 다른 저장소의 작업을 붙잡지 않게 한다. */
const MARKS_WAIT_MS = 1000;
/** aic bridge 에 알리는, 그 대화가 도구를 부른 작업의 수. bridge 는 앞의 몇 개만 지켜본다. */
const CHAT_WORKS_MAX = 20;
/** 그 작업을 기억하는 대화의 수. */
const CHATS_KEPT = 200;

/** 번갈아 쓰기가 쓰는 그 대화의 번호(turn-taking.md 4절). 모르면 null 이다. start_work 가 받은 대화창은 보지 않는다. */
const turnChatOf = (chat: Chat): string | null =>
  chat.run ? chat.run.chat : chat.kind === 'codex' ? (chat.codexThread ? `codex:${chat.codexThread}` : null) : chat.id ? `claude:${chat.id}` : null;

/** 그 MCP 대화가 Codex 인가. start_work 가 받은 대화창을 먼저 보고, 없으면 initialize 의 앱 이름에 codex 가 드는지 본다(Codex 는 codex-mcp-client). */
const isCodexChat = (s: { ai?: unknown; chat?: Chat }) => (s.chat?.client ? s.chat.client === 'codex' : /codex/i.test(typeof s.ai === 'string' ? s.ai : ''));

export interface CoreServer {
  port: number;
  /** 이 컴퓨터의 도구가 쓰는 주소. 내부망 연결을 켜도 http://127.0.0.1:<port> 다. */
  url: string;
  /** 이 컴퓨터의 연결을 받는 주소. 늘 127.0.0.1 이다. 내부망의 연결을 받는 주소는 lan 이 준다. */
  address: string;
  /** 내부망 연결의 지금 상태(install-and-cli.md 12절). */
  lan(): LanView;
  notifyAiConnection(): void;
  close(): Promise<void>;
}

/** links 를 주지 않으면 연결 정의와 인증 정보 없이 만든다. 준 links 는 부른 쪽이 닫는다.
 *  hostUiDir 는 호스트 화면 파일이 있는 폴더다. 빼면 저장소의 packages/host-ui/src 다(설치 패키지는 다른 곳에 둔다, 035 8절).
 *  watchCommand 를 주면 MCP 안내에 옮기기와 선택 지켜보기 명령으로 넣는다. */
export function startCoreServer(opts: {
  engine: Engine;
  auth: Auth;
  plugins: Map<string, LoadedPlugin>;
  port?: number;
  links?: Links;
  /** 중개기(relay.md). 주지 않으면 links 의 인증 정보로 만들고 허락과 기록은 메모리에 둔다. 준 relays 는 부른 쪽이 닫는다. */
  relays?: Relays;
  /** 여러 AI 대화의 번갈아 쓰기(turn-taking.md). 빼면 메모리에만 둔다. 서버를 닫으면 함께 닫는다. */
  turns?: Turns;
  /** 질문함의 답을 전할 대화(questions.md 4절). turns 와 같다. */
  questions?: QuestionDeliveries;
  /** 사람이 보낸 것을 받을 대화(chat-receiver.md). turns 와 같다. */
  receivers?: Receivers;
  /** 사람이 저장한 토론 팀(teams.json). 빼면 메모리에만 둔다. */
  teams?: Teams;
  /** AI 앱이 둔 대화창의 제목(chat-receiver.md 6절). 빼면 제목을 모른다. */
  chatTitles?: ChatTitles;
  hostUiDir?: string;
  watchCommand?: string;
  /** 플러그인 창과 search_registry(036 8절). 없으면 둘 다 "사이트를 쓰지 않는다" 로 답한다. */
  pluginManager?: PluginManager;
  /**
   * 등록 사이트의 알림(036 18절). 화면이 읽는 알림 목록과 사람의 [계속 쓰기] 를 받고, 알림이 바뀌면 화면에 advisories 알림을 보낸다.
   * 막는 일 자체는 engine.advisory 가 한다. 빼면 알림 목록이 비어 있다.
   */
  advisories?: PluginAdvisories;
  /**
   * 새 버전 알림(035 14절). 사람의 화면은 GET /api/updates 로 읽고, AI 는 start_work 의 응답(updates)으로만 받는다. 빼면 확인을 끈 것처럼
   * 답한다.
   */
  updates?: UpdateNotice;
  /**
   * 설치 패키지 aicommunicator 의 버전(035 14절의 currentVersion 과 같다). GET /api/home 의 version 으로 싣고 화면이 전체 설정의 제목 아래에 보인다
   * (rawdev 2026-12-16). 소스로 켠 코어는 모르므로 빼고, 그러면 null 이다.
   */
  version?: string | null;
  /**
   * 사용 보고(registry.md 6절). 사람의 화면만 GET, POST /api/usage-stats 로 읽고 켜고 끈다. 사람의 화면이 플러그인 화면을 올릴 때와 AI 앱이
   * MCP 로 부를 때 알린다. 빼면 그 주소가 없고 아무것도 모으지 않는다.
   */
  usage?: UsageStats;
  /**
   * AI 의 도구 호출마다 들고 난 글자 수(rawdev 2026-12-09, tool-usage.ts). 주면 MCP 서버마다 넘기고, 연 뒤에 서버 안내와 도구 목록의 크기를 한 번
   * 재어 데이터 폴더에 둔다. 이 컴퓨터에만 둔다. 켠 쪽(start.ts)이 데이터 폴더로 만들고 닫는다. 빼면 적지 않는다.
   */
  toolUsage?: ToolUsageLog;
  /**
   * 저장소 목록(032 2.4절). 주면 전체 설정의 저장소 화면에서 더하고 빼고, 선택창이 그 저장소들을 보인다. 없으면 엔진의 저장소 하나를
   * 기본 저장소로 보이고 더하지 못한다.
   */
  storages?: StorageCatalog;
  /**
   * 이 코어가 켜진 때와 AI 가 처음 연결한 때(032 25.1절). 같은 프로세스에서 코어를 다시 켤 때 같은 것을 넘기면 다시 켠 뒤에도 "AI 에게
   * 처음 할 말" 칸이 다시 열리지 않는다. 빼면 새로 만든다.
   */
  aiConnection?: AiConnection;
  /** 그 대화창의 aic setup 명령(032 25.1절). aic 로 켠 코어만 준다. port 는 실제로 연 포트다. */
  setupCommand?: (client: string, port: number) => string;
  /** 플러그인의 AI 쪽 MCP 서버를 그 대화창에 등록하는 명령(rawdev 2026-12-08). MCP 의 list_plugins, describe_document, start_work 가 싣는다. */
  pluginMcpCommand?: (plugin: string, client: string) => string;
  /**
   * 작업 시작(032 35절). AI 의 start_work 가 쓴다. openScreen 은 사람의 화면을 브라우저로 열고 열었는지를 돌려준다. codexWatch 는 그 Codex
   * 대화를 깨우는 aic watch --thread 를 뒤에서 켠다. 켠 쪽(aic start, main.ts)이 준다. 빼면 그 일을 하지 않고 AI 에게 그렇다고 알린다.
   * coreLog 는 이 코어의 출력이 가는 기록 파일이다. 주면 start_work 가 core_log 로 그 끝을 읽는 방법을 준다(aic 가 뒤에서 켠 코어만).
   * dataFolderWarning 은 데이터 폴더가 Store 판 앱의 사본으로 갈라졌을 때 사람에게 전할 글이다. 주면 start_work 가 data_folder_warning 으로 싣는다.
   */
  session?: SessionHooks;
  /** 코어를 끄라는 요청(POST /api/stop, aic stop). 켠 쪽이 저장소를 닫은 뒤 끝낸다. 빼면 그 주소가 없다. */
  requestStop?: () => void;
  /** AI 앱 찾기, 등록, 새 대화의 주소 열기(new-chat.md). aic 로 켠 코어만 준다. 빼면 앱을 찾거나 열지 못한다. */
  launch?: LaunchHooks;
  /** aic start를 다시 불렀을 때 공유 서버 연결을 복구한다. */
  ensureCodexServer?: () => Promise<{ status: string; note: string }>;
  /** 저장소의 폴더와 작업 폴더를 이 컴퓨터의 파일 관리자로 여는 방법(032 35.5절, work-folder.md 12절 27번). 빼면 화면에 [폴더 열기] 가 없다. */
  openFolder?: (folder: string) => boolean;
  /**
   * 이 컴퓨터의 폴더 고르는 창(work-folder.md 6절 2번, 12절 30번). 사람이 고른 폴더의 경로를 돌려주고, 취소했으면 null 이다. openFolder 처럼 코어가
   * 이 컴퓨터에 창을 띄워도 될 때만 준다. 빼면 화면에 [찾아보기] 가 없다.
   */
  pickFolder?: PickFolder;
  /** 화면의 언어를 적는 데이터 폴더(settings.json). 빼면 고른 언어를 메모리에만 둔다. */
  data?: string;
  /**
   * 고른 언어가 없을 때 쓰는 언어. 주면 환경 변수 AIC_LANG 과 이 컴퓨터의 언어를 보지 않는다. data 도 이것도 빼면 한국어다(시험이 이
   * 컴퓨터의 언어를 따르지 않게 한다).
   */
  language?: Language;
  /**
   * 내부망 연결을 켠 채로 연다(aic start --lan, install-and-cli.md 12절). 빼면 꺼진 채이고, 사람이 POST /api/network 로 켜고 끈다. 켜면 이 컴퓨터의
   * 192.168 주소에서도 받고, 192.168.a.b:<port> 의 Host 와 Origin 도 받는다(lan.ts).
   */
  lan?: boolean;
  /** 휴대폰 앱의 연결의 시험이 바꿔 넣는 것(phone/link.ts). */
  phoneTest?: PhoneOptions['test'];
  /** 내부망 연결을 켜거나 끄거나 받는 주소가 바뀔 때마다 부른다. aic 가 run.json 에 적는다. */
  onLanChange?: (view: LanView) => void | Promise<void>;
  /** 이 컴퓨터의 192.168 주소. 빼면 이 컴퓨터의 망 장치에서 읽는다. 시험이 바꿔 넣는다. */
  lanAddresses?: () => string[];
  /** 192.168 주소가 없는 컴퓨터의 시험이 바꿔 넣는 것. host 는 그 주소 대신 실제로 여는 주소, checkMs 는 주소를 다시 보는 간격이다. */
  lanTest?: { host?: (address: string) => string; checkMs?: number };
  /**
   * 코어의 출력에 남기는 한 줄(사람 키의 MCP 거절). 빼면 표준 출력이다. aic 가 뒤에서 켠 코어는 표준 출력이 core.log 로 가고 키와 접속 주소의
   * 비밀번호를 가린다(core-log.ts).
   */
  log?: (line: string) => void;
}): Promise<CoreServer> {
  const { engine, auth, plugins } = opts;
  const log = opts.log ?? ((line: string) => console.log(line));
  const hostUiDir = opts.hostUiDir ?? HOST_UI_DIR;
  const reads = new Reads(engine);
  const generations = new Generations(engine, reads);
  const switches = new Switches(engine);
  const undos = new Undos(engine);
  const groups = new ScreenGroups(engine);
  const archives = new Archives(engine);
  // 작업의 휴지통(trash/trash.ts). 휴지통으로 옮기기, 되살리기, 영구 삭제를 코어의 출력에 작업 id 로 남긴다
  const trash = new WorkTrash(engine, reads, log);
  const concepts = new ConceptScreens(engine, reads);
  const workFiles = new WorkFiles(engine, reads);
  // 화면과 작업 폴더의 파일 맞추기(draft_file_sync.md). 화면의 [맞추기] 와 작업 폴더 창의 연결 칸이 부른다
  const fileSync = new FileSync(engine, reads);
  // 폴더 고르는 창이 열려 있는가(POST .../folder/pick). 한 번에 하나만 띄운다
  let picking = false;
  const links = opts.links ?? new Links(engine);
  // 플러그인 화면에서 외부 연결 시작(032 44절). 사람 키로만 되고 주소는 화면 인스턴스의 manifest 에서 코어가 정한다
  const external = new ExternalConnections(engine, links);
  // 중개기(relay.md). 플러그인 화면만 사람 키로 부르고 AI 에게는 도구가 없다
  const relays = opts.relays ?? new Relays(engine, { secrets: links.secrets });
  const turns = opts.turns ?? new Turns({ log });
  const questions = opts.questions ?? new QuestionDeliveries({ log });
  const receivers = opts.receivers ?? new Receivers({ log });
  const teams = opts.teams ?? new Teams();
  const chatTitles = opts.chatTitles ?? new ChatTitles();
  // 저장소를 목록에서 빼거나 그 데이터베이스가 바뀌면 그 저장소의 외부 연결 로그인을 모든 연결에서 지운다(032 46.3절 3번, 5번). 그 저장소의 중개기
  // 허락도 지운다. 같은 이름으로 다시 더한 저장소가 옛 허락을 이어받지 않게 하기 위해서다
  if (opts.storages) {
    opts.storages.forgetLogins = (name) => {
      const gone = links.forgetStorage(name);
      relays.forgetStorage(name);
      turns.forgetStorage(name);
      questions.forgetStorage(name);
      receivers.forgetStorage(name);
      return gone;
    };
  }
  const manuals = new Manuals(engine);
  const listeners = new Map<string, Set<http.ServerResponse>>();
  // 그 가운데 사람 키의 알림 연결. 작업마다다. 중개기는 그 작업의 사람 화면이 열려 있는 동안에만 부른다(relay.md 5절 2번)
  const personScreens = new Map<string, Set<http.ServerResponse>>();
  relays.screenOpen = (documentId) => [...(personScreens.get(documentId) ?? [])].some((r) => !r.writableEnded);
  // 참여자마다 열린 알림 연결(작업의 것과 작업에 매이지 않는 것). 원격 참여자의 키를 거두면 곧바로 끊는다(032 47절 4번). 알림 연결은 요청을
  // 다시 보내지 않으므로 끊지 않으면 거둔 키로 연 연결이 알림을 계속 받는다
  const streams = new Map<ParticipantId, Set<http.ServerResponse>>();
  const keepStream = (participant: ParticipantId, res: http.ServerResponse) => {
    const set = streams.get(participant) ?? new Set();
    streams.set(participant, set);
    set.add(res);
    res.on('close', () => set.delete(res));
  };
  // 원격 참여자(032 47절). 화면의 설정에서 더하고 키를 내고 뺀다
  const participants = new Participants(engine.storage, auth);
  const participantsReady = participants.load();
  // 작업에 매이지 않는 알림(시작할 작업, 저장소 목록)을 듣는 연결. 작업이 하나도 없어도 화면과 aic watch 가 듣는다(032 2.4절 5번).
  const globalListeners = new Set<http.ServerResponse>();
  // 그 가운데 사람 키의 연결. 사람의 화면이 지금 열려 있는지를 이것으로 본다(032 35절). aic watch 는 AI 키라 들지 않는다.
  const screens = new Set<http.ServerResponse>();
  const starts = new WorkStarts(engine, opts.storages?.routed);
  const aiConnection = opts.aiConnection ?? newAiConnection();
  /**
   * 작업에 매이지 않는 알림. 시작할 작업은 작업의 알림 연결에도 보낸다. aic watch 는 작업 하나를 들으며 시작할 작업의 결과도 기다린다.
   * ai 는 이 코어가 켜진 뒤 AI 가 처음 연결했다는 것이다(032 25.1절). 화면이 "AI 에게 처음 할 말" 칸을 닫는다.
   */
  // 화면의 언어(settings.json). 화면이 처음 그리기 전에 읽고, 사람이 바꾸면 열린 화면들이 settings 알림을 받고 다시 연다
  const languages = new LanguageSetting({ data: opts.data, fallback: opts.language });
  // 사람이 쥔 커서를 AI 가 쓰려 할 때 바로 넘기는가(cursor.md 6절 8번)
  const cursorSetting = new CursorSetting({ data: opts.data });
  engine.cursorToAi = () => cursorSetting.toAi;
  // 사람이 화면에서 마지막으로 연 작업이 바뀐 것을 알리는 focus 알림의 data. 대화 번호(UUID)와 겹치지 않는다
  const SCREEN_FOCUS = 'screen';
  /**
   * start 는 작업의 알림 연결에도 보낸다. aic watch 는 작업 하나를 들으며 시작할 작업의 결과도 기다린다. 사람의 화면이 바뀐 focus 는 작업의
   * 알림 연결에 보내지 않는다(rawdev 2026-12-09). 작업을 가진 watch 는 화면을 따라 옮기지 않으므로 들을 것이 없고, 옛 aic watch 가 그것을 듣고
   * 다른 AI 대화가 연 작업으로 옮기지 않게 한다.
   */
  const broadcast = (kind: 'start' | 'storages' | 'ai' | 'advisories' | 'settings' | 'tips' | 'focus' | 'network' | 'phone', id: string) => {
    const line = `event: ${kind}\ndata: ${id || '-'}\n\n`;
    for (const res of globalListeners) if (!res.writableEnded) res.write(line);
    if (kind === 'start') for (const set of listeners.values()) for (const res of set) if (!res.writableEnded) res.write(line);
  };
  starts.onChange = (v) => broadcast('start', v.id);
  // Codex 대화마다 AI 가 지금 일하는 작업(rawdev 2026-11-29). 메모리에만 둔다. 바뀌면 focus 알림(data 는 대화 번호)을 보내고, 그 대화의
  // aic watch --thread 가 /api/watch-focus 로 읽어 지켜볼 작업을 바꾼다. 코어를 다시 켜면 비고, 그때 watch 는 마지막에 지켜본 작업을 쓴다. 지켜본
  // 작업이 없을 때만 사람이 화면에서 연 작업을 고른다(rawdev 2026-12-09).
  const focus = new Map<string, string>();
  const setFocus = (thread: string, document: string) => {
    if (focus.get(thread) === document) return;
    focus.set(thread, document);
    broadcast('focus', thread);
  };
  /**
   * 이 컴퓨터의 사람(human-1)이 화면에서 연 작업(rawdev 2026-12-07). 작업마다 그 사람 키의 열린 알림 연결과 마지막으로 연 차례를 메모리에만 둔다.
   * 아직 지켜볼 작업이 없는 watch(작업 도구를 부르지 않은 Codex 대화의 watch, --document 없이 켠 aic watch)가 처음 작업을 고를 때 쓰고, start_work 가
   * AI 에게 알린다. 작업을 고른 watch 는 그 뒤 화면을 따라 옮기지 않는다(rawdev 2026-12-09). 원격 참여자의 화면은 넣지 않는다. 이 컴퓨터의 AI
   * 대화는 이 컴퓨터의 사람과 일하기 때문이다.
   */
  const ownScreens = new Map<string, { open: Set<http.ServerResponse>; order: number }>();
  let screenOrder = 0;
  let lastScreenWork: string | undefined;
  /** 사람이 화면에서 연 작업들. 마지막으로 연 것이 앞이다. */
  const screenWorks = () => [...ownScreens.entries()].sort((a, b) => b[1].order - a[1].order).map(([doc]) => doc);
  /**
   * 마지막으로 연 작업이 바뀌면 focus 알림을 작업에 매이지 않는 연결에 보낸다. 아직 작업이 없는 Codex 의 watch 가 다시 읽고 고른다. 닫혀서 연 작업이
   * 없어진 것은 알리지 않는다. 고를 것이 없고 watch 는 지켜보던 작업을 둔다.
   */
  const screenChanged = () => {
    const head = screenWorks()[0];
    if (head === lastScreenWork) return;
    lastScreenWork = head;
    if (head) broadcast('focus', SCREEN_FOCUS);
  };
  const openOwnScreen = (documentId: string, res: http.ServerResponse) => {
    const s = ownScreens.get(documentId) ?? { open: new Set<http.ServerResponse>(), order: 0 };
    ownScreens.set(documentId, s);
    s.open.add(res);
    s.order = ++screenOrder;
    screenChanged();
    res.on('close', () => {
      s.open.delete(res);
      if (s.open.size === 0 && ownScreens.get(documentId) === s) ownScreens.delete(documentId);
      screenChanged();
    });
  };
  // 저장소가 바뀌면 메모리의 휴지통도 잊는다. 다시 연 저장소의 휴지통은 다음 요청에서 읽는다(trash/marks.ts)
  if (opts.storages)
    opts.storages.onChange = () => {
      engine.trashMarks.forget();
      broadcast('storages', '');
    };
  // 등록 사이트의 알림이 바뀌면(뒤에서 다시 읽었거나 사람이 답함) 화면이 알림 목록을 다시 읽는다(036 18절)
  if (opts.advisories) opts.advisories.onChange = () => broadcast('advisories', '');
  // AI 가 MCP 도구의 tip 칸에 적은 팁(rawdev 2026-11-26). 메모리에만 두고, 바뀌면 화면이 GET /api/tips 로 다시 읽는다
  const tips = new Tips(() => broadcast('tips', ''));
  /** 화면(사람 키)이 보는 알림 하나. 까닭은 원문이고 화면은 글자로만 그린다. */
  const advisoryView = (s: AdvisoryStatus) => ({ ...s, title: plugins.get(s.id)?.manifest.title ?? s.id });
  /**
   * 원격 참여자에게 보이는 알림(draft_participant_cursor.md 2.3절). [지우기] 와 [계속 쓰기] 는 이 컴퓨터의 참여자만 답하므로 묻는 것(question, pending,
   * askSerial)을 빼고 상태와 까닭만 둔다. 화면은 묻지 않고 상태만 보인다.
   */
  const remoteAdvisory = <T extends object>(v: T): T => ('question' in v ? { ...v, question: false, pending: null, askSerial: null } : v);
  /** 알림으로 막은 패키지면 화면이 보일 알림. 아니면 null 이다. */
  const blockedView = (pkg: string) => {
    const plugin = plugins.get(pkg);
    if (!plugin || !engine.advisory(plugin)?.blocked) return null;
    const s = opts.advisories?.forPlugin(plugin);
    return s ? advisoryView(s) : { id: pkg, title: plugin.manifest.title ?? pkg, blocked: true };
  };
  // ai 는 그 대화가 initialize 에서 알린 clientInfo.name 이다. 사용 보고를 켠 동안 그 대화가 부를 때마다 그날의 AI 앱 이름에 넣는다(usage-stats.ts)
  // local 은 이 컴퓨터에서 연결한 기본 참여자의 세션인가다. chat 의 codexThread 는 그 대화의 Codex 대화 번호(start_work 가 받았거나 코어가 이은 것)이고,
  // work 는 그 대화가 마지막으로 작업 도구를 부른 작업이다(rawdev 2026-12-09). lastAt 은 그 세션의 마지막 요청(ms)이다(rawdev 2026-12-11). 모두
  // 메모리에만 둔다. streams 는 그 세션의 열린 알림 흐름(GET /mcp)의 수이고 streamEndedAt 은 마지막으로 닫힌 때다
  type McpSession = {
    transport: StreamableHTTPServerTransport;
    server: McpServer;
    participant: ParticipantId;
    ai?: unknown;
    local?: boolean;
    chat?: Chat;
    lastAt: number;
    streams: number;
    streamEndedAt: number;
    pending: number;
    finishedAt: number;
    closing: boolean;
  };
  const sessions = new Map<string, McpSession>();
  // 커서를 쥔 AI 대화(MCP 세션)의 연결이 아직 열려 있는가(032 33절 12번). 닫힌 대화가 쥔 커서는 다른 대화가 가져간다
  engine.cursors.connectionOpen = (session) => sessions.has(session);
  /**
   * 그 세션이 열려 있고 같은 대화의 새 세션으로 이어지지 않았는가(rawdev 2026-12-11). 이어진 옛 세션은 닫지 않지만 그 대화는 새 세션이 잇는다.
   */
  const liveSession = (session: string) => sessions.has(session) && engine.cursors.sessionNow(session) === session;
  /** 그 세션에 오래 요청이 없는가. 붙어 있는 표시에서 빼는 시간(AIC_PRESENCE_IDLE_MS)과 같다. 0 이면 늘 아니다. */
  const idleSession = (s: { lastAt: number }) => engine.cursors.presenceMs > 0 && Date.now() - s.lastAt >= engine.cursors.presenceMs;
  /**
   * 그 MCP 세션의 Codex 대화 번호를 적는다(rawdev 2026-12-11). 같은 AI 키의 다른 세션이 같은 번호를 가졌으면 같은 Codex 대화가 새 세션으로 다시
   * 붙은 것이다. 깨운 Codex 는 새 MCP 프로세스로 붙고, 옛 프로세스는 세션을 닫지(DELETE) 않고 끝날 수 있다. 옛 세션의 대화 상태(커서, 사람에게 보낸
   * 요청, 붙어 있는 표시)를 이 세션으로 옮긴다(cursors.reconnected). 옛 세션의 연결은 닫지 않는다. 닫으면 옛 프로세스가 살아 있을 때 bridge 가
   * 다시 붙어 이 세션을 다시 옮기며 오갈 수 있기 때문이다. 옛 세션으로 다시 요청이 오면 같은 대화(이 세션)의 것으로 본다. from 은 어디서 알았는지이고
   * 코어의 기록 한 줄에 적는다. 연결 ID 와 세션 번호는 적지 않는다.
   */
  const noteThread = (id: string, thread: string, from: string) => {
    const s = sessions.get(id);
    if (!s?.chat) return;
    const known = s.chat.codexThread === thread;
    s.chat.codexThread = thread;
    const carried: string[] = [];
    for (const [other, o] of sessions) {
      if (other === id || o.participant !== s.participant || o.chat?.codexThread !== thread || engine.cursors.sessionNow(other) === id) continue;
      const label = engine.cursors.reconnected(s.participant, other, id);
      carried.push(label ?? 'a connection that had not used a work yet');
    }
    // 같은 번호를 다시 알렸고 옮긴 것이 없으면(start_work 를 다시 부름) 적지 않는다
    if (known && carried.length === 0) return;
    // 번호를 알기 전에 가장 나중에 부른 작업이면 이제 이 번호의 것이다. 받을 차례와 받는 대화 목록에 든다(chat-receiver.md 2절)
    const chat = s.local ? turnChatOf(s.chat) : null;
    for (const [documentId, session] of [...unknownCaller]) {
      if (!chat || session !== id) continue;
      questions.called(documentId, chat);
      noteCaller(s.chat, id, s.participant, documentId);
    }
    const more = carried.length > 0 ? `; it continues the earlier connection of the same conversation (${carried.join(', ')})` : '';
    log(`MCP: Codex conversation ${thread} of a connection from app "${appName(s.ai)}" is known ${from}${more}`);
  };
  /** aic bridge 가 스스로 깨우는 대화의 지켜보기 연결과, 사람의 선택을 받을 대화(turn-taking.md 5절). */
  const bridges = new BridgeWatches();
  /** 이 컴퓨터의 AI 의 지켜보기 연결들(aic bridge, aic watch, Codex 의 watcher). 받을 대화가 바뀐 것은 이 연결에만 알린다. */
  const watchStreams = new Set<http.ServerResponse>();
  /** 그 대화의 작업에 매이지 않는 지켜보기 연결. */
  const bridgeGlobals = new Map<string, Set<http.ServerResponse>>();
  /**
   * 그 대화의 bridge 에만 볼 작업을 다시 읽게 한다. 대화의 번호를 아는 프로그램은 그 대화의 알림을 읽을 수 있으므로, Claude Code 대화의 번호는
   * broadcast 로 다른 참여자와 다른 대화의 연결에 보내지 않는다.
   */
  const tellBridge = (chat: string, kind: 'focus' | 'start' = 'focus') => {
    for (const res of bridgeGlobals.get(chat) ?? []) if (!res.writableEnded) res.write(`event: ${kind}\ndata: ${chat}\n\n`);
  };
  const coreStartedAt = Date.now();
  /** 이 코어에 세션이나 bridge 의 지켜보기로 붙은 대화. 붙은 적이 없으면 닫혔는지 알 수 없다. 끝나는 것이 보통인 aic watch 와 Codex 의 watcher 는 넣지 않는다. */
  const met = new Set<string>();
  /** 같은 대화를 연 창들(turn-taking.md 4절). 열려 있는 것 가운데 가장 나중에 켜진 창만 그 대화의 번호를 쓴다. */
  const windows = new ChatWindows();
  /** 창마다의 지켜보기 연결과 그 연결이 쓰는 번호. */
  const windowStreams = new Map<string, Map<http.ServerResponse, { chat: string | null; inbox: boolean }>>();
  const keepWindow = (w: { own: string | null; chat: string | null; inbox: boolean }, res: http.ServerResponse) => {
    const own = w.own;
    if (!own) return;
    const mine = windowStreams.get(own) ?? new Map<http.ServerResponse, { chat: string | null; inbox: boolean }>();
    windowStreams.set(own, mine.set(res, { chat: w.chat, inbox: w.inbox }));
    res.on('close', () => {
      mine.delete(res);
      if (mine.size === 0 && windowStreams.get(own) === mine) windowStreams.delete(own);
      if (w.inbox) windowClosed(own);
    });
  };
  /** 창의 연결 하나가 끊겼다. 다시 잇지 않으면 열려 있는 앞 창이 번호를 되찾는다. */
  const windowClosed = (own: string) => {
    windows.touch(own);
    lookLater(BRIDGE_GAP_MS);
  };
  /** 그 창의 다른 번호로 연 지켜보기를 끊는다. bridge 와 aic watch 가 지금의 번호로 다시 잇는다. */
  const reconnectWatches = (own: string, chat: string) => {
    for (const [res, w] of windowStreams.get(own) ?? []) if (w.chat !== chat) res.end();
  };
  const sessionOf = (own: string) => [...sessions.values()].some((s) => s.chat?.own === own && !gone(s));
  // aic watch 는 창이 닫힌 뒤에도 남을 수 있어 창이 열린 표시로 보지 않는다
  windows.connected = (own) => sessionOf(own) || [...(windowStreams.get(own)?.values() ?? [])].some((w) => w.inbox);
  windows.waits = (own) => {
    const chat = `claude:${own}`;
    return Date.now() - coreStartedAt <= BRIDGE_RETURN_MS && (turns.worksOf(chat).length > 0 || questions.holds(chat) || receivers.holds(chat) || phone.isMine(chat));
  };
  windows.onTaken = (chat, now, before, again) => {
    // 번호를 먼저 바꾼다. 앞 창의 세션과 연결이 닫히면서 새 창의 것을 지우지 않는다
    for (const [id, s] of sessions) {
      if (!s.chat?.own) continue;
      const next = s.chat.own === now.own ? chat : s.chat.id === chat ? s.chat.own : s.chat.id;
      if (next === s.chat.id) continue;
      Object.assign(s.chat, { id: next, wakeSince: Date.now() });
      turns.sessionMoved(id);
      // 강제로 꺼진 창의 세션은 커서를 쥔 채 남는다. 살아 있는 창이면 bridge 가 새 세션으로 다시 붙는다
      if (next !== chat && s.streams === 0) void s.transport.close().catch(() => undefined);
    }
    if (before) reconnectWatches(before, before);
    reconnectWatches(now.own, chat);
    turns.reopened(`claude:${chat}`, again ? Infinity : now.at);
    // 이 창이 밀린 동안 자기 번호로 시작한 것도 이제 이 번호의 것이다. 코어를 다시 켜도 주인을 잃지 않는다
    const own = `claude:${now.own}`;
    turns.adopt(own, `claude:${chat}`);
    questions.adopt(own, `claude:${chat}`);
    receivers.adopt(own, `claude:${chat}`);
    phone.adopt(own, `claude:${chat}`);
    const works = chatWorks.get(now.own);
    if (works) {
      chatWorks.set(chat, [...new Set([...works, ...(chatWorks.get(chat) ?? [])])].slice(0, CHAT_WORKS_MAX));
      chatWorks.delete(now.own);
    }
    bridges.forget(now.own);
    tellBridge(chat);
    receiverSoon();
  };
  /**
   * 휴대폰 앱의 연결(phone-link.md). 화면과 MCP 와 따로 연 포트에서 암호화한 메시지만 받고, 요청을 Claude Code 나 Codex 대화 하나에 전한다. Claude Code 의
   * bridge 는 start 알림을, Codex 의 watcher 는 자기 연결에만 가는 phone 알림을 받으면 작업에 매이지 않는 것(/api/watch-waiting)을 다시 읽는다. 다른
   * 연결에는 요청이 있다는 것도 알리지 않는다. 화면에 보내는 알림에는 비밀 값을 싣지 않는다.
   */
  const codexGlobals = new Map<string, Set<http.ServerResponse>>();
  const codexState = (thread: string) => aiConnection.codexWatches?.find((w) => w.thread === thread);
  const codexReady = (thread: string) => ['ready', 'waiting'].includes(codexState(thread)?.status ?? '');
  const idOf = (chat: string) => chat.slice(chat.indexOf(':') + 1);
  const phone = new Phone({
    engine,
    data: opts.data,
    version: opts.version ?? '',
    corePort: () => port,
    reachable: (chat) => (chat.startsWith('codex:') ? codexReady(idOf(chat)) : bridges.alive(idOf(chat))),
    tell: (chat) => {
      const id = idOf(chat);
      if (!chat.startsWith('codex:')) return tellBridge(id, 'start');
      for (const res of codexGlobals.get(id) ?? []) if (!res.writableEnded) res.write(`event: phone\ndata: ${id}\n\n`);
    },
    revive: () => startPhoneCodex(),
    onChange: () => broadcast('phone', ''),
    log,
    test: opts.phoneTest,
  });
  /** 휴대폰의 요청을 받으려는 Codex 대화의 watcher 를 켜고(이미 켜져 있으면 그대로다) 붙을 때까지 잠깐 기다린다. 붙었으면 null, 아니면 까닭이다. */
  const attachPhoneCodex = async (thread: string): Promise<string | null> => {
    if (!opts.session?.codexWatch) return 'This core cannot start the Codex watcher, because it was not started with the aic command (or AIC_NO_CODEX_WATCH is set).';
    try {
      opts.session.codexWatch(thread, port);
    } catch (e) {
      return (e as Error).message;
    }
    for (const until = Date.now() + (opts.phoneTest?.watchMs ?? PHONE_WATCH_MS); !codexReady(thread); await new Promise((r) => setTimeout(r, 50))) {
      const state = codexState(thread);
      if (state && state.status !== 'connecting') return state.note;
      if (shutting || Date.now() >= until) return 'AIC is still checking the Codex connection. Call this again in a minute.';
    }
    return null;
  };
  /** 휴대폰의 요청을 받는 대화가 Codex 이면 그 watcher 를 켠다. 코어를 켤 때와 사람이 휴대폰 연결을 켤 때, 닿지 않는 동안 휴대폰이 요청을 보냈을 때 부른다. 연결이 꺼져 있으면 켜지 않는다. */
  const startPhoneCodex = () => {
    const chat = phone.receiver;
    if (!chat?.startsWith('codex:') || !phone.view().on) return;
    try {
      opts.session?.codexWatch?.(idOf(chat), port);
    } catch (e) {
      log(`Could not start the Codex watcher for the phone app: ${(e as Error).message}`);
    }
  };
  /**
   * 그 번호의 Claude Code 대화가 아직 붙어 있는가. bridge 가 다시 이으면 세션은 바뀌어도 번호는 같다. 코어를 다시 켠 뒤 쉬는 대화는 세션이 없지만
   * bridge 의 지켜보기 연결이 있으면 붙어 있다.
   */
  const chatOpen = (chat: string) => bridges.alive(chat) || [...sessions.values()].some((s) => s.chat?.id === chat);
  /** Claude Code 대화마다 도구를 부른 작업. 가장 나중 것이 앞이다. 코어를 다시 켜면 questions 의 기록에서 잇는다. */
  const chatWorks = new Map<string, string[]>();
  /** 번호를 모르는 대화가 마지막으로 도구를 부른 작업과 그 세션. 그 대화가 가장 나중이면 bridge 의 대화를 깨우지 않는다. */
  const unknownCaller = new Map<string, string>();
  /** 머리글을 요청마다 새로 읽는다. bridge 가 그만두면 값이 바뀌므로 그때 지켜보기도 끝난 것으로 본다. */
  const noteWake = (chat: Chat, req: http.IncomingMessage) => {
    if (!chat.id) return;
    chatTitles.runBy(chat.id, req.headers[PID_HEADER]);
    const wake = req.headers[WAKE_HEADER] === WAKE_INBOX;
    if (chat.wake && !wake) bridges.forget(chat.id);
    if (wake || req.headers[WAKE_HEADER] === WAKE_ENDED) chat.waked = true;
    chat.wake = wake;
    const again = req.headers[WAKE_AGAIN_HEADER];
    if (again !== chat.wakeAgain) Object.assign(chat, { wakeAgain: again, wakeSince: null });
    chat.phone = wake && req.headers[PHONE_HEADER] === '1';
  };
  const noteMet = (chat: Chat) => {
    const known = turnChatOf(chat);
    if (known) met.add(known);
  };
  const inboxState = (chat: Chat): InboxState => {
    if (!chat.id || !chat.wake) return chat.waked ? 'lost' : 'off';
    chat.wakeSince ??= Date.now();
    if (bridges.connected(chat.id)) return 'on';
    // 연결이 끊긴 뒤 다시 잇기를 기다리는 동안에는 aic watch 가 필요 없다고 답하므로(bridges.alive), 그동안은 켜라고도 하지 않는다
    return bridges.alive(chat.id) || Date.now() - chat.wakeSince <= INBOX_MISSING_MS ? 'connecting' : 'lost';
  };
  /**
   * 시작할 작업을 연 대화가 이 watch 의 대화인가(rawdev 2026-12-09). 같은 AI 키로 Codex 와 Claude Code 가 함께 붙으면 한 대화의 create_document 결과가
   * 다른 대화의 watch 를 깨우고 그 작업으로 옮겼다. thread 는 Codex 대화의 watcher(aic watch --thread)의 대화 번호이고, null 이면 --document 없이 켠
   * aic watch 다. 연 대화의 Codex 대화 번호와 Codex 인지는 그 세션이 열려 있으면 지금 것을, 닫혔으면 열 때의 것을 쓴다.
   * - Codex 대화의 watcher: 연 대화의 대화 번호가 같으면 그 대화다. 번호가 다르거나 Codex 가 아닌 대화창(Claude Code 같은 것)이 열었으면 다른 대화다.
   *   번호를 모르는 Codex 대화가 연 것은, 이 watcher 의 대화 번호를 가진 세션이 따로 있으면 다른 대화이고, 없으면 어느 대화인지 알 수 없어 전처럼
   *   그 대화의 것으로 둔다.
   * - aic watch: Codex 대화가 연 것은 다른 대화다. 그 밖은 전처럼 그 참여자의 것이다. aic watch 는 대화 번호를 싣지 않아 Codex 가 아닌 대화들은 가르지 못한다.
   * 어느 대화가 열었는지 모르는 시작(세션 번호가 없는 연결)은 전처럼 그 참여자의 것이다. chat 은 aic watch --chat 의 번호이고, 연 대화의 번호도 알면
   * 같은 것이 이 대화의 것이다(turn-taking.md 4절). 번호가 다르면 연 대화가 아직 붙어 있을 때만 다른 대화다. 세션 번호를
   * 주지 않는 앱에서는 대화창을 닫고 다시 연 대화의 번호가 달라질 수 있다.
   */
  const startOwner = (thread: string | null, chat: string | null = null): StartMine => (opener) => {
    if (!opener) return true;
    if (chat && opener.chat === chat) return true;
    if (chat && opener.chat && chatOpen(opener.chat)) return false;
    const live = sessions.get(opener.session);
    const openerThread = (live ? live.chat?.codexThread : null) ?? opener.thread;
    const codex = live ? isCodexChat(live) : opener.codex;
    if (!thread) return !openerThread && !codex;
    if (openerThread) return openerThread === thread;
    if (!codex) return false;
    return ![...sessions.values()].some((s) => s.chat?.codexThread === thread);
  };
  /**
   * [Allow] 로 커서를 받은 AI 대화(MCP 세션)가 이 watch 의 대화인가(rawdev 2026-12-09). 그 대화만 깨우고 다른 대화는 깨우지 않는다.
   * - Codex 대화의 watcher(thread): 받은 세션의 Codex 대화 번호가 같을 때만이다. 번호를 모르는 Codex 대화(start_work 에 codex_thread 를 넘기지 않았고
   *   코어가 watcher 를 잇지도 못함)는 어느 watcher 의 것인지 몰라 깨우지 않는다.
   * - aic watch(thread 없음): 대화 번호를 싣지 않으므로, 받은 세션이 Codex 가 아니고 그 참여자의 열린 MCP 세션 가운데 Codex 가 아닌 것이 그 하나뿐일
   *   때만이다. Claude Code 대화가 둘 이상 붙어 있으면 어느 aic watch 가 그 대화의 것인지 몰라 아무도 깨우지 않는다.
   * - aic watch --chat: 받은 세션의 대화 번호가 같을 때다. Claude Code 대화가 여럿이어도 그 대화만 깨운다(turn-taking.md 4절).
   * 세션이 없는 요청(MCP 가 아닌 AI 키)과 닫힌 세션도 깨우지 않는다.
   */
  const cursorOwner =
    (participant: ParticipantId, thread: string | null, chat: string | null = null) =>
    (session: string | null): boolean => {
      const s = session ? sessions.get(session) : undefined;
      if (!s || s.participant !== participant || s.chat?.run) return false;
      if (thread) return s.chat?.codexThread === thread;
      if (chat && s.chat?.id) return s.chat.id === chat;
      if (isCodexChat(s)) return false;
      return [...sessions.values()].filter((x) => x.participant === participant && !x.chat?.run && !isCodexChat(x)).length === 1;
    };
  /**
   * 아직 작업이 없는 watch 가 사람의 화면에서 고를 작업(rawdev 2026-12-07, 2026-12-09). 마지막으로 연 것부터 보며, 다른 AI 대화가 create_document 로 열어
   * 사람이 고른 작업은 건너뛴다(skipped). 사람이 연 시작이나 시작 없이 만든 작업은 건너뛰지 않는다. 이 컴퓨터의 참여자가 아니면 화면을 주지 않는다.
   */
  const screenPick = (participant: ParticipantId, thread: string | null, chat: string | null, local: boolean): { document: string | null; skipped: string[] } => {
    const skipped: string[] = [];
    if (!local) return { document: null, skipped };
    const mine = startOwner(thread, chat);
    for (const doc of screenWorks()) {
      const from = starts.openerOf(doc);
      if (from && from.kind === 'ai' && (from.participant !== participant || !mine(from.opener))) {
        skipped.push(doc);
        continue;
      }
      return { document: doc, skipped };
    }
    return { document: null, skipped };
  };
  /**
   * Codex 의 셸에서 켠 watcher(POST /api/codex-watch)를 그 대화의 MCP 연결에 잇는다(rawdev 2026-12-09). start_work 에 codex_thread 를 넘기지 않은
   * Codex 대화는 코어가 대화 번호를 몰라, watcher 가 AI 의 작업을 따르지 못하고 화면만 보았다. 그 번호를 가진 연결이 이미 있으면 known 이다. 없으면
   * 이 키의 이 컴퓨터 연결 가운데 Codex 이고 번호가 없으며 오래 요청이 없지 않은 것이 꼭 하나일 때만 그 연결에 잇고(linked), 그 연결이 이미 작업 도구를 불렀으면 그 작업을
   * 바로 따르게 한다. 없거나(none) 여럿이면(several) 짐작하지 않는다. 메모리에만 둔다.
   */
  const linkCodexThread = (participant: ParticipantId, thread: string): 'known' | 'linked' | 'none' | 'several' => {
    const all = [...sessions.entries()];
    if (all.some(([, s]) => s.chat?.codexThread === thread)) return 'known';
    // 오래 요청이 없는 연결은 후보에서 뺀다(rawdev 2026-12-11). 세션을 닫지 않고 끝난 MCP 프로세스의 낡은 연결 때문에 several 이 되었다
    const free = all.filter(([, s]) => s.participant === participant && s.local && s.chat && !s.chat.run && !s.chat.codexThread && isCodexChat(s) && !idleSession(s));
    if (free.length !== 1) return free.length === 0 ? 'none' : 'several';
    const [id, s] = free[0];
    noteThread(id, thread, "from aic watch in Codex's shell");
    if (s.chat!.work) setFocus(thread, s.chat!.work);
    return 'linked';
  };
  let port = opts.port ?? 0;

  // 저장 작업이 끝난 뒤에만 알린다(017 6절). 화면은 알림을 받으면 전체를 다시 읽는다.
  // 파일이 있는 작업이면 쓰이지 않게 된 큰 파일이 있는지 보고, 있으면 화면이 지울지 묻도록 file 알림을 보낸다(rawdev 2026-11-25 "뺄때 삭제를 물어봐")
  engine.onCommit = (documentId, latest) => {
    routines.afterCommit(documentId);
    // 번호가 바뀐 창의 지켜보기를 막 끊었을 수 있다(reconnectWatches). 끝난 연결에 쓰면 코어가 꺼진다
    for (const res of listeners.get(documentId) ?? []) if (!res.writableEnded) res.write(`data: ${latest}\n\n`);
    void workFiles.afterCommit(documentId).then(
      (ask) => {
        // 원본이 있는 큰 파일이 있으면 물을 것이 없어도 알린다. 다시 쓰이게 된 파일의 띠를 화면이 닫는다
        if (ask) engine.onNotice(documentId, 'file', ask.join(','));
      },
      () => undefined,
    );
  };
  // 결과물, 선택, 옮기기 제안은 revision 이 아니므로 종류를 단 알림으로 보낸다(030 7.3절, 032 10.3절). 종류가 없는 알림은 revision 이다.
  // AI 의 활동 알림은 연결이 닫히는 때에도 나가므로, 서버를 닫으며 끝낸 응답에는 쓰지 않는다.
  engine.onNotice = (documentId, kind, id) => {
    // 알림을 받은 aic watch 가 곧바로 /waiting 을 읽으므로 먼저 적는다
    if (kind === 'selection' && id) activity.sentSelection(documentId, id);
    // 받을 대화는 알림이 생길 때 정한다. bridge 의 지켜보기가 곧바로 읽는다
    if ((kind === 'selection' || kind === 'switch') && id) {
      codexHanded.delete(`${kind} ${documentId}`);
      bridges.arise(documentId, kind);
    }
    if (kind === 'switch') switchSeen.set(documentId, (switchSeen.get(documentId) ?? 0) + 1);
    if (kind === 'selection') lastSelection.set(documentId, id);
    for (const res of listeners.get(documentId) ?? []) if (!res.writableEnded) res.write(`event: ${kind}\ndata: ${id || '-'}\n\n`);
    if ((kind === 'selection' || kind === 'switch') && id) routeSent(documentId);
    if (kind === 'cursor') turnCursor(documentId);
  };
  /**
   * 커서가 풀렸거나 AI 대화에 넘어갔다(turn-taking.md 5절 2번). 커서 때문에 거절된 차례의 대화를 다시 깨운다. 사람이 [Allow] 로 넘긴 것이면 받은
   * 대화만이다. 사람이 쥐었으면 기다리는 쪽이 사람으로 바뀐다.
   */
  const turnCursor = (documentId: string) => {
    const holder = engine.cursors.holderOf(documentId);
    if (!holder) return turns.cursorFree(documentId);
    if (holder.kind === 'human') return turns.cursorToPerson(documentId);
    const s = holder.kind === 'ai' && holder.session ? sessions.get(holder.session) : undefined;
    const chat = s?.chat ? turnChatOf(s.chat) : null;
    if (chat) turns.cursorFree(documentId, chat);
  };
  // 외부 연결이 바깥과 주고받는 호출의 시작과 끝(external-links.md 11절 6번). 사람 키의 알림 연결에만 보낸다. AI 에게는 새로 주는 것이 없다.
  // 작업에 묶인 호출은 그 작업을 연 화면들에, 묶이지 않은 호출(돌아온 승인의 토큰 바꾸기)은 열린 모든 화면에 보낸다. 몸은 한 줄의 JSON 이고
  // 연결 이름과 title, 플러그인 이름, 하는 일, 누가 시작했는지, 성공 여부, 때만 있다. 기존 종류(link)를 받는 쪽은 그대로다
  links.activity.onEvent = (documentId, e) => {
    const line = `event: link-activity\ndata: ${JSON.stringify(e)}\n\n`;
    for (const res of documentId === null ? screens : (personScreens.get(documentId) ?? [])) if (!res.writableEnded) res.write(line);
  };
  // 화면의 요청이 부른 플러그인 호출(rawdev 2026-12-15). 플러그인 호출은 코어의 주 스레드에서 돌아(runner.ts) 그동안 코어는 다른 요청에 답하지
  // 못한다. 화면은 답이 늦으면 "다른 작업이 끝나기를 기다리는 중" 을 보이고, 늦은 까닭이 그 화면의 요청이 부른 호출이면 "작업 중" 을 보인다. 그래서
  // 표(x-aic-request)를 단 요청이 플러그인을 부르기 바로 전에 그 사람의 작업에 매이지 않는 화면 알림 연결에 plugin-call start 를 보내고, 호출이 끝나
  // 주 스레드가 한 번 돌면(setImmediate) end 를 보낸다. 같은 요청이 쉬지 않고 잇달아 부르는 호출은 start 와 end 한 번으로 묶는다. 몸은 한 줄의 JSON
  // 이고 phase, request(그 표), plugin(start 에만, 처음 부른 플러그인 id)만 있다. 표가 없는 요청(AI 의 MCP 호출 같은 것)은 알리지 않는다.
  // http 의 응답 쓰기는 다음 차례(nextTick)까지 소켓에 묶여 있어, 그대로 두면 호출이 주 스레드를 막는 동안 나가지 않는다(2026-12-15 실측). 그래서
  // start 는 쓴 뒤 소켓을 바로 푼다(uncork)
  const screenRequests = new AsyncLocalStorage<{ tag: string; participant: ParticipantId }>();
  const pluginCalls = new Map<string, { end: NodeJS.Immediate | null }>();
  const sendPluginCall = (participant: ParticipantId, body: { phase: 'start' | 'end'; request: string; plugin?: string }) => {
    const line = `event: plugin-call\ndata: ${JSON.stringify(body)}\n\n`;
    for (const res of streams.get(participant) ?? []) {
      if (!screens.has(res) || res.writableEnded) continue;
      res.write(line);
      if (body.phase === 'start') while (res.socket?.writableCorked) res.socket.uncork();
    }
  };
  engine.runner.onCall = (phase, plugin) => {
    const scope = screenRequests.getStore();
    if (!scope) return;
    try {
      const busy = pluginCalls.get(scope.tag);
      if (phase === 'start') {
        if (busy) {
          // 앞 호출의 end 를 보내기 전에 같은 요청이 다시 불렀다
          if (busy.end) clearImmediate(busy.end);
          busy.end = null;
          return;
        }
        pluginCalls.set(scope.tag, { end: null });
        sendPluginCall(scope.participant, { phase: 'start', request: scope.tag, plugin: plugin.manifest.id });
        return;
      }
      if (!busy || busy.end) return;
      busy.end = setImmediate(() => {
        pluginCalls.delete(scope.tag);
        sendPluginCall(scope.participant, { phase: 'end', request: scope.tag });
      });
    } catch {
      // 알리지 못해도 플러그인 호출은 그대로 한다
    }
  };
  // AI 의 활동은 메모리에만 둔다(032 22절 2번). MCP 도구 호출과 AI 키의 알림 연결이 바꾼다.
  const activity = new Activity((documentId, participant) => engine.onNotice(documentId, 'activity', participant));
  // AI 가 어느 작업을 지켜보기 시작하거나 그만두면 사람 화면이 열린 다른 작업에도 알린다. 그 작업의 눈 아이콘이 "다른 작업을 지켜보는 중" 을
  // 고친다(rawdev 2026-12-07)
  activity.onWatch = (documentId, participant) => {
    for (const doc of personScreens.keys()) if (doc !== documentId) engine.onNotice(doc, 'activity', participant);
  };
  // 선택을 맡은 대화의 연결이 닫혔으면 다음에 읽는 대화가 맡는다(rawdev 2026-12-07). 같은 대화의 새 세션으로 이어진 옛 세션도 닫힌 것으로 본다.
  // 그 대화는 새 세션이 잇는다(rawdev 2026-12-11)
  activity.connectionOpen = liveSession;
  /**
   * 그 AI 의 지켜보기가 대화창을 깨울 수 있는지 가르는 재료(AiActivityView 의 wakes, 2026-12-08). 이 작업에 열린 연결의 종류, Codex watcher 마다 코어가
   * 아는 상태(aiConnection.codexWatches, packages/cli/src/app.ts 가 적는다), 그 AI 의 열린 MCP 대화가 Codex 인지다. 대화창은 start_work 가 받은 client 를
   * 먼저 보고, 없으면 initialize 의 앱 이름에 codex 가 드는지 본다(Codex 는 codex-mcp-client).
   */
  const wakesOf = (documentId: string, participant: ParticipantId): NonNullable<AiActivityView['wakes']> => {
    const kinds = activity.watchKinds(documentId, participant);
    const states = aiConnection.codexWatches ?? [];
    const chats = { codex: 0, other: 0 };
    for (const [id, s] of sessions) {
      // 같은 대화의 새 세션으로 이어진 옛 세션은 그 대화로 한 번만 센다(rawdev 2026-12-11)
      if (s.participant !== participant || s.chat?.run || !liveSession(id)) continue;
      if (isCodexChat(s)) chats.codex += 1;
      else chats.other += 1;
    }
    return {
      plain: kinds.plain,
      codex: kinds.codex.map((thread) => {
        const state = states.find((w) => w.thread === thread);
        return { thread, status: state?.status ?? null, note: state?.note ?? null };
      }),
      inbox: kinds.inbox.length,
      chats,
    };
  };
  // AI 가 사람의 화면에서 가리켜 보이는 곳(draft_ai_show_on_screen.md). 메모리에만 두고, 그 작업의 사람 알림 연결(이 컴퓨터의 사람과 원격 사람)에만
  // 보낸다. engine.onNotice 로 보내지 않는 것은 AI 키의 연결(aic watch)을 깨우지 않기 위해서다(4절 5번). 몸은 한 줄의 JSON 이다
  const showings = new Showings(engine, reads);
  const showTo = (documentId: string) => [...(personScreens.get(documentId) ?? [])].filter((r) => !r.writableEnded);
  showings.screens = {
    send: (documentId, showing) => {
      const open = showTo(documentId);
      const line = `event: show\ndata: ${JSON.stringify(showing)}\n\n`;
      for (const res of open) res.write(line);
      return open.length;
    },
    count: (documentId) => showTo(documentId).length,
  };
  // 번갈아 쓰기(turn-taking.md 5절). Claude Code 대화는 aic bridge 의 지켜보기가 살아 있거나 이 작업을 지켜보는 aic watch --chat 이 있어야, Codex 대화는
  // 코어가 켠 watcher 가 붙어 있어야 깨울 수 있다. bridge 와 Codex 의 watcher 는 다른 작업을 보고 있어도 된다. 차례가 오면 이 작업으로 온다(/api/watch-focus)
  turns.unreachable = (documentId, chat) => {
    if (isRunChat(chat)) return runs.unreachable(turns.runEngine(chat));
    if (chat.startsWith('claude:')) {
      const id = chat.slice('claude:'.length);
      return bridges.alive(id) || activity.chatWatch(documentId, id).watching ? null : 'watch_missing';
    }
    const thread = chat.slice('codex:'.length);
    const status = aiConnection.codexWatches?.find((w) => w.thread === thread)?.status;
    return status === 'ready' || status === 'waiting' ? null : `codex_${status ?? 'missing'}`;
  };
  // 코어는 시작한 뒤 Codex 대화의 watcher 를 켜고, 실패했거나 멈춘 것도 그때 다시 켠다(turnCodex). 켤 방법이 있으면 고를 수 있다
  turns.unpickable = (documentId, chat) => (chat.startsWith('codex:') && opts.session?.codexWatch ? null : turns.unreachable(documentId, chat));
  turns.watching = (documentId, chat) => {
    if (!chat.startsWith('claude:')) return turns.unreachable(documentId, chat) === null;
    const id = chat.slice('claude:'.length);
    return bridges.watches(documentId, id) || activity.chatWatch(documentId, id).watching;
  };
  // 사람이 쥔 채 두고 간 커서가 토론을 막지 않게 한다(cursor.md 6절 9번). 언제 거두는지는 turns 가, 거두는 일은 엔진이 한다
  turns.editedAt = (documentId) => engine.cursors.editedAt(documentId);
  turns.onQuietPerson = (documentId) => engine.returnQuietCursor(documentId);
  engine.discussionTurn = (documentId, session) => {
    const s = session ? sessions.get(engine.cursors.sessionNow(session)) : undefined;
    const chat = s?.local && s.chat ? turnChatOf(s.chat) : null;
    return chat ? turns.cursorWaits(documentId, chat) : null;
  };
  engine.jointGate = (documentId, session, want) => {
    const s = session ? sessions.get(engine.cursors.sessionNow(session)) : undefined;
    const chat = s?.local && s.chat ? turnChatOf(s.chat) : null;
    return chat ? turns.gate(documentId, chat, want) : null;
  };
  turns.connected = (chat) => chat.startsWith('claude:') && chatOpen(chat.slice('claude:'.length));
  /** 그 토론에 든 Codex 대화의 watcher 를 켜고(이미 켜져 있으면 그대로다) 볼 작업을 다시 읽게 한다. 끝난 토론이면 다시 읽게만 한다. aic bridge 도 다시 읽는다. */
  const turnCodex = (exchange: string) => {
    const open = new Set(turns.chats().map((c) => c.chat));
    for (const chat of turns.chatsOf(exchange)) {
      if (isRunChat(chat)) continue;
      if (!chat.startsWith('codex:')) {
        tellBridge(chat.slice('claude:'.length));
        continue;
      }
      const thread = chat.slice('codex:'.length);
      try {
        if (open.has(chat)) opts.session?.codexWatch?.(thread, port);
      } catch (e) {
        log(`Could not start the Codex watcher for the AI discussion: ${(e as Error).message}`);
      }
      broadcast('focus', thread);
    }
  };
  /** 백그라운드 참가자의 실행(turns/background.ts). 토론이 바뀔 때마다 지금 상태에 맞게 켜고 끈다. */
  const runs = new BackgroundRuns({
    runner: opts.session?.background ?? null,
    turns,
    url: () => `http://127.0.0.1:${port}/mcp`,
    ended: (id) => {
      for (const s of [...sessions.values()]) if (s.chat?.run?.id === id) void s.transport.close().catch(() => undefined);
    },
    changed: (documentId, exchange) => engine.onNotice(documentId, 'turn', exchange),
    reached: () => turnReachChanged((c) => isRunChat(c.chat)),
    log,
  });
  turns.background = (engines) => runs.status(engines);
  turns.backgroundPays = (engine) => runs.pays(engine);
  turns.backgroundAccount = (engine) => runs.account(engine);
  turns.backgroundDefault = (engine) => runs.defaultModel(engine);
  turns.modelName = (engine, id) => runs.modelName(engine, id);
  turns.runSince = (chat, at) => runs.since(chat, at);
  turns.onChange = (documentId, exchange) => {
    engine.onNotice(documentId, 'turn', exchange);
    turnCodex(exchange);
    runs.sync();
    questions.turnsChanged();
    receiverSoon();
  };
  // 질문함(questions.md 4절). 전할 때가 되면 그 작업의 aic watch 가 다시 묻게 하고, Codex 대화면 watcher 를 켜고 볼 작업을 다시 읽게 한다
  questions.turns = turns;
  questions.reachable = (documentId, chat) => turns.unreachable(documentId, chat) === null;
  // bridge 는 알림 흐름을 늘 열어 두고 끊기면 곧 다시 연다. 강제로 꺼진 bridge 는 세션을 닫지(DELETE) 못하지만 흐름은 끊긴다. 흐름 없이 오래 요청이 없으면
  // 없어진 대화다. 요청이 없는 것만으로는 가리지 않는다. 그냥 쉬는 대화창이다
  const attached = (s: { lastAt: number; streams: number; streamEndedAt: number }) => s.streams > 0 || !idleSession({ lastAt: Math.max(s.lastAt, s.streamEndedAt) });
  const present = (chat: string) => [...sessions.values()].some((s) => s.chat && turnChatOf(s.chat) === chat && attached(s));
  // aic bridge 의 지켜보기 연결이 있으면 세션이 없어도 있는 대화다(코어를 다시 켠 뒤 쉬는 대화)
  questions.present = (chat) => present(chat) || (chat.startsWith('claude:') && bridges.alive(chat.slice('claude:'.length)));
  questions.startable = (chat) => {
    if (!chat.startsWith('codex:') || !opts.session?.codexWatch) return false;
    const status = aiConnection.codexWatches?.find((w) => w.thread === chat.slice('codex:'.length))?.status;
    return status === undefined || status === 'connecting';
  };
  questions.onWork = (chat) => {
    const id = chat.slice(chat.indexOf(':') + 1);
    if (chat.startsWith('codex:')) broadcast('focus', id);
    else tellBridge(id);
  };
  questions.onDue = (documentId, question, chat) => {
    engine.onNotice(documentId, 'question', question);
    if (!chat.startsWith('codex:')) return tellBridge(chat.slice('claude:'.length));
    const thread = chat.slice('codex:'.length);
    try {
      opts.session?.codexWatch?.(thread, port);
    } catch (e) {
      log(`Could not start the Codex watcher for an answer in the question box: ${(e as Error).message}`);
    }
    broadcast('focus', thread);
  };
  /** 깨울 수 있는지가 바뀌었을 수 있다. 토론이 있는 작업의 화면이 다시 읽게 한다. */
  const turnReachChanged = (mine: (c: { documentId: string; chat: string }) => boolean) => {
    for (const documentId of new Set(turns.chats().filter(mine).map((c) => c.documentId))) engine.onNotice(documentId, 'turn', turns.view(documentId)!.id);
  };
  bridges.onReach = (chat) => {
    turnReachChanged((c) => c.chat === `claude:${chat}`);
    receiverSoon();
    phone.reachChanged(`claude:${chat}`);
  };
  // 사람의 선택과 옮기기 제안을 자동으로 받을 차례(chat-receiver.md 2절). 받겠다고 등록한 대화가 먼저고, 그다음이 그 작업의 도구를 가장 나중에 부른 대화다.
  // Codex 와 aic watch 의 대화도 함께 고른다. 등록하고 닫힌 대화는 뺀다. 두면 화면이 늘 그 대화를 지나쳤다고 말하고, 코어가 watcher 를 켤 수 있는 닫힌
  // Codex 대화가 사람의 질문을 가져간다
  const askedOpen = (documentId: string) => receivers.asked(documentId).filter((c) => reachOf(documentId, c) !== 'closed');
  bridges.callers = (documentId) => {
    const unknown = unknownCaller.get(documentId);
    return [...new Set([...askedOpen(documentId), ...(unknown ? [`session:${unknown}`] : []), ...questions.callersOf(documentId)])];
  };
  // 붙어 있어도 받을 방법이 없는 대화(aic watch 를 켜지 않은 대화, Claude Desktop, watcher 가 없는 Codex)는 지나간다. 아무도 받지 못하는데 화면에는
  // 알림이 켜진 것으로 보이지 않게 한다. aic watch 는 알리고 끝나므로, 끝난 뒤 일하는 동안은 곧 다시 켜는 것으로 본다
  const watchBack = (endedAt: string | null, lastAt: number) => endedAt !== null && Date.now() - Math.max(Date.parse(endedAt), lastAt) <= WATCH_AWAY_MS;
  // 코어가 켜지 않은 watcher(사람이 터미널에서 켠 것)는 상태를 모르므로 이 작업에 연결이 있는지로 본다
  const codexGets = (thread: string, kinds: { codex: string[] } | null) => {
    const status = aiConnection.codexWatches?.find((w) => w.thread === thread)?.status;
    return status === undefined ? !!kinds?.codex.includes(thread) : status === 'ready' || status === 'waiting' || status === 'connecting';
  };
  /**
   * Codex 의 watcher 에 건넨 선택과 제안. 넣은 뒤 대화가 이어지는지 확인하지 못하면 상태가 uncertain 이 되지만 알림은 이미 대기열에 있다. 새 알림은 다른
   * 대화가 받아도, 건넨 것은 aic watch 가 끝난 때처럼 2분 동안 그 대화의 것으로 둔다. 바로 넘기면 하나로 둘이 깨어난다. 열쇠는 "<종류> <작업>" 이다.
   */
  const codexHanded = new Map<string, { chat: string; at: number }>();
  const handedTo = (documentId: string, chat: string) =>
    aiConnection.codexWatches?.find((w) => w.thread === chat.slice('codex:'.length))?.status === 'uncertain' &&
    (['selection', 'switch'] as const).some((kind) => {
      const h = codexHanded.get(`${kind} ${documentId}`);
      return h?.chat === chat && Date.now() - h.at <= WATCH_AWAY_MS;
    });
  /** 그 watcher 가 이 Codex 대화의 것일 수 있는가. 번호를 모르는 대화면, 어느 MCP 연결도 자기 것이라고 하지 않은 번호의 watcher 다. */
  const maybeOwn = (s: { chat?: Chat }, thread: string) =>
    s.chat?.codexThread ? s.chat.codexThread === thread : ![...sessions.values()].some((x) => x.chat?.codexThread === thread);
  /** 세션이 없는 Claude Code 대화의 aic watch 가 막 끝났는가. 코어를 다시 켠 뒤 쉬던 대화는 watch 만 다시 붙고, 세션은 다음 도구 호출에 생긴다. 닫힌 대화창은 아니다. */
  const watchRested = (documentId: string, chat: string) => {
    const id = chat.slice('claude:'.length);
    return !bridges.hasLeft(chat) && !bridges.alive(id) && watchBack(activity.chatWatch(documentId, id).watchEndedAt, 0);
  };
  bridges.others = (documentId, chat) => {
    if (chat.startsWith('session:')) {
      const id = chat.slice('session:'.length);
      const s = liveSession(id) ? sessions.get(id)! : null;
      if (!s || !attached(s)) return false;
      const kinds = activity.watchKinds(documentId, s.participant);
      if (isCodexChat(s)) return kinds.codex.some((thread) => codexGets(thread, kinds) && maybeOwn(s, thread));
      const watch = activity.bareWatch(documentId, s.participant);
      return watch.watching || watchBack(watch.watchEndedAt, s.lastAt);
    }
    if (chat.startsWith('codex:')) {
      const s = [...sessions.values()].find((x) => x.chat && turnChatOf(x.chat) === chat);
      return codexGets(chat.slice('codex:'.length), s ? activity.watchKinds(documentId, s.participant) : null) || handedTo(documentId, chat);
    }
    const id = chat.slice('claude:'.length);
    const watch = activity.chatWatch(documentId, id);
    if (watch.watching) return true;
    const mine = [...sessions.values()].filter((s) => s.chat?.id === id && attached(s));
    if (mine.length === 0) return watchRested(documentId, chat) ? true : null;
    if (mine.some((s) => s.chat!.wake)) return null;
    return watchBack(watch.watchEndedAt, Math.max(...mine.map((s) => s.lastAt)));
  };
  /** 그 작업을 지켜보는 이 컴퓨터의 AI 모두에게 다시 읽게 한다. 받을 대화만 받는다. */
  const tellWatches = (documentId: string, kind: NoticeKind) => {
    for (const res of listeners.get(documentId) ?? []) if (watchStreams.has(res) && !res.writableEnded) res.write(`event: ${kind}\ndata: -\n\n`);
  };
  bridges.onMoved = (documentId, kind) => {
    tellWatches(documentId, kind);
    routeSent(documentId);
  };

  // ---- 받는 대화(chat-receiver.md) ----

  /** 이 코어로 온 마지막 선택. 지웠으면 빈 글이다. */
  const lastSelection = new Map<string, string>();
  /** 작업마다 옮기기 제안의 알림이 온 수와, 열린 제안이 없다고 읽은 때의 그 수. 둘이 같으면 다시 읽지 않아도 제안이 없다. */
  const switchSeen = new Map<string, number>();
  const switchNone = new Map<string, number>();
  /** 선택과 제안을 읽는다. 열린 제안이 없으면 적어 둔다. 읽는 사이에 새 제안이 왔으면 적지 않는다. */
  const readSent = async (ctx: RequestContext) => {
    const seen = switchSeen.get(ctx.documentId) ?? 0;
    const read = await generations.readWatch(ctx);
    if (!read.proposal && (switchSeen.get(ctx.documentId) ?? 0) === seen) switchNone.set(ctx.documentId, seen);
    return read;
  };
  /** 이 컴퓨터의 AI 가 아직 읽지 않은 선택이나, 열려 있을 수 있는 제안이 있는 작업인가. 이미 끝난 것만 있는 작업은 지켜볼 까닭이 없다. */
  const mayHaveSent = (documentId: string) =>
    activity.wakesFor(documentId, AI_ID, lastSelection.get(documentId) ?? '') || switchNone.get(documentId) !== (switchSeen.get(documentId) ?? 0);
  /** 지켜보기 하나. turn 은 그 대화의 번호이고 모르면 null 이다. local 은 이 컴퓨터의 AI 인가다. */
  interface Watcher {
    local: boolean;
    turn: string | null;
    thread: string | null;
    inbox: boolean;
  }
  /**
   * 이 지켜보기에 사람의 선택이나 옮기기 제안을 줄 것인가(chat-receiver.md 2절). aic bridge, aic watch, Codex 의 watcher 가 모두 이 하나를 쓴다. notice 는
   * 그 선택이나 제안의 열쇠이고, remote 는 다른 컴퓨터의 사람이 보냈는가다.
   */
  const receives = (documentId: string, w: Watcher, kind: NoticeKind, notice: string, remote: boolean): boolean => {
    const chosen = receivers.chosen(documentId);
    // 다른 컴퓨터의 AI 는 목록에 없다. 사람이 고른 동안 이 컴퓨터의 사람이 보낸 것만 주지 않는다
    if (!w.local) return chosen === null || remote;
    if (chosen) return w.turn === chosen;
    // 토론의 진행 대화가 이 작업을 지켜보면 그 대화만 받는다(turn-taking.md 5절 8번)
    const held = w.turn !== null && turns.heldBack(documentId, w.turn, notice);
    const leader = turns.leaderOf(documentId);
    if (leader && turns.watching(documentId, leader)) return w.turn === leader;
    if (held) return false;
    const to = bridges.recipient(documentId, kind);
    // 받을 대화를 정하지 못했으면 aic watch 와 Codex 의 watcher 에 준다. 아무도 받지 못하는 일을 막는다
    if (to === null) return !w.inbox;
    if (!to.startsWith('session:')) return w.turn === to;
    // 번호를 모르는 대화가 받을 차례면 그 대화의 것일 수 있는 지켜보기에 준다
    const s = sessions.get(to.slice('session:'.length));
    return s && isCodexChat(s) ? w.thread !== null && maybeOwn(s, w.thread) : w.turn === null;
  };
  /** 그 대화가 보낸 것을 받을 수 있는가. 고르지 않은 대화도 화면의 목록에 이것을 보인다. */
  const reachOf = (documentId: string, chat: string): ReceiverChat['reach'] => {
    const id = chat.slice(chat.indexOf(':') + 1);
    if (chat.startsWith('codex:')) {
      const status = aiConnection.codexWatches?.find((w) => w.thread === id)?.status;
      if (status === 'ready' || status === 'waiting') return 'ready';
      if (status === 'connecting' || handedTo(documentId, chat)) return 'connecting';
      const s = [...sessions.values()].find((x) => x.chat && turnChatOf(x.chat) === chat);
      if (status === undefined && activity.watchKinds(documentId, s?.participant ?? AI_ID).codex.includes(id)) return 'ready';
      if (present(chat)) return questions.startable(chat) ? 'connecting' : 'unreachable';
      return bridges.returning(chat) ? 'connecting' : 'closed';
    }
    const watch = activity.chatWatch(documentId, id);
    if (bridges.connected(id) || watch.watching) return 'ready';
    if (bridges.alive(id)) return 'connecting';
    const mine = [...sessions.values()].filter((s) => s.chat?.id === id && attached(s));
    if (mine.length === 0) return bridges.returning(chat) || watchRested(documentId, chat) ? 'connecting' : 'closed';
    if (mine.some((s) => inboxState(s.chat!) === 'connecting') || watchBack(watch.watchEndedAt, Math.max(...mine.map((s) => s.lastAt)))) return 'connecting';
    return 'unreachable';
  };
  // 참여자 표시(기본 5분)와 별도의 MCP 세션 수명이다. DELETE 없이 끊긴 연결과
  // POST만 보내고 쉬는 연결은 구별할 수 없으므로 후자는 만료 뒤 404를 받으면 다시 초기화한다.
  const configuredIdle = process.env.AIC_MCP_SESSION_IDLE_MS?.trim();
  const idleMs = configuredIdle && Number.isSafeInteger(Number(configuredIdle)) && Number(configuredIdle) >= 0
    ? Number(configuredIdle) : 30 * 60_000;

  function hasLiveWatcher(s: McpSession): boolean {
    const chat = s.chat;
    if (!chat) return false;
    if (chat.id && bridges.alive(chat.id)) return true;
    const thread = chat.codexThread;
    if (thread && (codexGlobals.has(thread) || codexReady(thread) || codexState(thread)?.status === 'connecting')) return true;
    return activity.watchingConversation(s.participant, chat.id, thread);
  }

  function expireIdleSessions(): void {
    if (shutting || !sessions.size) return;
    const cutoff = Date.now() - idleMs;
    const busy = engine.cursors.busySessions();
    // 같은 Codex 대화의 옛 연결이 계속 요청을 보내면 그 상태를 이어받은 세션도 살린다.
    for (const [id, s] of sessions) {
      if (s.streams || s.pending || s.chat?.run || Math.max(s.lastAt, s.streamEndedAt, s.finishedAt) > cutoff) {
        busy.add(id);
        busy.add(engine.cursors.sessionNow(id));
      }
    }
    // 판정과 close 사이에 다른 요청을 받지 않는다. 정리는 DELETE와 같은 onclose에서 한 번만 한다.
    for (const [id, s] of sessions) {
      if (s.closing || busy.has(id)) continue;
      if (engine.cursors.sessionNow(id) === id && hasLiveWatcher(s)) continue;
      s.closing = true;
      void s.transport.close().catch(() => {
        s.closing = false;
        log('MCP: failed to close an idle session');
      });
    }
  }

  receivers.reach = reachOf;
  // 강제로 꺼진 창은 세션을 닫지 못하므로 알림 흐름으로 본다. 끊긴 지 얼마 되지 않았으면 다시 잇는 중이다
  const gone = (s: { lastAt: number; streams: number; streamEndedAt: number }) => s.streams === 0 && Date.now() - Math.max(s.lastAt, s.streamEndedAt) > BRIDGE_GAP_MS;
  turns.shut = (documentId, chat) => {
    if (isRunChat(chat)) return false;
    const shut = unreached(documentId, chat);
    if (!shut || met.has(chat)) return shut;
    // 때가 지나면 닫힌 것으로 본다. 그때 화면이 다시 읽게 한다
    unknownLook ??= lookLater(TURN_REMIND_MS, () => (unknownLook = null));
    return 'unknown';
  };
  let unknownLook: NodeJS.Timeout | null = null;
  const unreached = (documentId: string, chat: string) => {
    if (chat.startsWith('codex:')) return reachOf(documentId, chat) === 'closed';
    const id = chat.slice('claude:'.length);
    if (bridges.alive(id) || activity.chatWatch(documentId, id).watching || bridges.returning(chat) || watchRested(documentId, chat)) return false;
    return ![...sessions.values()].some((s) => s.chat?.id === id && !gone(s));
  };
  turns.standsFor = (chat) => {
    const from = chat.startsWith('claude:') ? windows.displacedFrom(chat.slice('claude:'.length)) : null;
    return from && `claude:${from}`;
  };
  /** 시간이 지나 닫힌 것으로 보게 된 대화에는 알림이 없다. 그때 창들을 다시 보고 토론의 화면이 다시 읽게 한다. */
  const lookLater = (ms: number, then?: () => void): NodeJS.Timeout =>
    setTimeout(() => {
      then?.();
      if (shutting) return;
      windows.settle();
      turnReachChanged(() => true);
    }, ms + 200).unref();
  // 할 일의 명령에 대화의 번호가 들어 있다. 없어도 도는 명령이라 뺀다
  receivers.note = (chat) => {
    const thread = chat.startsWith('codex:') ? chat.slice('codex:'.length) : null;
    const note = thread && aiConnection.codexWatches?.find((w) => w.thread === thread)?.note;
    return note ? note.replaceAll(` --thread ${thread}`, '').replaceAll(thread, 'this chat') : null;
  };
  receivers.discussion = (documentId, chat) => turns.partOf(documentId, chat);
  receivers.holder = (documentId, role) => turns.holderOf(documentId, role);
  receivers.title = (chat) => chatTitles.of(chat);
  turns.onStart = (talk) => receivers.started(talk);
  turns.writeTalk = (talk) => writeTalk(engine, talk);
  turns.talkedBefore = (documentId) => receivers.lastTalk(documentId).length > 0;
  turns.before = (documentId, role) => {
    const chat = receivers.withRole(documentId, role);
    return chat !== null && openChats().has(chat) ? { chat, app: receiverApp(chat) } : null;
  };
  turns.elsewhere = (documentId, role) => {
    const open = openChats();
    return receivers.withRoleElsewhere(documentId, role).filter((chat) => open.has(chat)).map((chat) => ({ chat, app: receiverApp(chat), here: open.get(chat)!.work === documentId }));
  };
  turns.lastParts = (documentId) => receivers.lastTalk(documentId);
  turns.teams = () => teams.list();
  questions.chosen = (documentId) => receivers.chosen(documentId);
  questions.before = (documentId) => {
    const leader = turns.leaderOf(documentId);
    return [...(leader && turns.watching(documentId, leader) ? [leader] : []), ...askedOpen(documentId)];
  };
  /** 고르지 않았을 때 지금 받을 대화. 아직 읽지 않은 선택이 있으면 그것을 받을 대화이고, 없으면 지금 보내면 받을 대화다. */
  const autoReceiver = (documentId: string): AutoReceiver => {
    const leader = turns.leaderOf(documentId);
    if (leader && turns.watching(documentId, leader)) return { chat: leader, why: 'leads_discussion', first: null };
    const id = lastSelection.get(documentId);
    const unread = id ? activity.wakesFor(documentId, AI_ID, id) : false;
    const chat = unread ? bridges.recipient(documentId, 'selection') : bridges.next(documentId);
    // 진행 대화가 받고 aic watch 가 끝난 것은 참가자의 것이 아니다
    if (unread && leader && chat && chat !== leader && turns.heldBack(documentId, chat, `selection ${id}`)) return { chat: leader, why: 'leads_discussion', first: null };
    const first = leader ?? (unread ? bridges.firstOf(documentId, 'selection') : (bridges.callers(documentId)[0] ?? null));
    return { chat, why: chat === null ? null : receivers.asked(documentId).includes(chat) ? 'asked' : 'latest', first };
  };
  const storageOf = (documentId: string): string | null => {
    try {
      return starts.places.route(documentId).slot.name;
    } catch {
      return null;
    }
  };
  /** 사람의 화면과 join_work 의 답이 보는 모양. */
  const receiverView = (documentId: string): ReceiverView => {
    const callers = questions.callersOf(documentId);
    const storage = storageOf(documentId);
    if (storage !== null) receivers.know(documentId, storage, callers.filter((c) => reachOf(documentId, c) !== 'closed').reverse());
    const unknown = [...sessions.entries()].flatMap(([id, s]) => {
      if (!s.local || !s.chat || s.chat.work !== documentId || turnChatOf(s.chat) || !liveSession(id) || !attached(s)) return [];
      return [{ app: isCodexChat(s) ? 'Codex' : appTitle(appName(s.ai)), reach: bridges.others(documentId, `session:${id}`) ? ('ready' as const) : ('unreachable' as const), lastAt: s.lastAt }];
    });
    return receivers.view(documentId, { callers, unknown, auto: autoReceiver(documentId) });
  };
  // AI 앱의 새 대화 열기(new-chat.md)
  const launch = new Launch({
    ...(opts.launch ? { hooks: opts.launch } : {}),
    version: opts.version ?? null,
    hasWork: async (document) => (await engine.storage.listDocuments()).some((d) => d.id === document),
  });

  // ---- 토론에 넣을 대화(turn-taking.md 6절) ----

  /** 작업의 이름. 화면이 2초마다 묻고 저장소는 원격 DB 일 수 있어, 모르는 작업이 있거나 오래되었을 때만 다시 읽는다. 읽어도 없는 작업은 null 로 적는다. */
  let workTitles: { at: number; of: Map<string, string | null> } = { at: 0, of: new Map() };
  const titlesOf = async (documents: string[]): Promise<Map<string, string | null>> => {
    if (documents.every((d) => workTitles.of.has(d)) && Date.now() - workTitles.at < TITLES_KEEP_MS) return workTitles.of;
    try {
      const of = new Map<string, string | null>((await engine.storage.listDocuments()).map((d) => [d.id, d.title]));
      for (const d of documents) if (!of.has(d)) of.set(d, null);
      workTitles = { at: Date.now(), of };
    } catch {
      // 읽지 못하면 아는 이름만 준다
    }
    return workTitles.of;
  };
  /**
   * 지금 이 컴퓨터에 열려 있고 AIC 를 쓴 Claude Code 와 Codex 대화와 마지막으로 쓴 작업. 어느 작업을 쓰든 싣는다. 코어를 다시 켠 뒤 쉬는 대화는 세션이
   * 없다. 그 대화의 지켜보기(aic bridge, aic watch --chat, Codex 의 watcher)가 스스로 다시 붙었으면 싣는다. 사람이 그 대화창에 아무 말도 하지 않아도 열린
   * 것이다. 고르는 목록과 앞 토론의 대화를 미리 넣는 일이 함께 쓴다.
   */
  const openChats = (uses = receivers.uses()): Map<string, { work: string | null; at: number }> => {
    const open = new Map<string, { work: string | null; at: number }>();
    const add = (chat: string, work: string | null, at: number) => {
      const last = uses.find((u) => u.chat === chat);
      const before = open.get(chat);
      if (!before || before.at < at) open.set(chat, { work: work ?? last?.document ?? before?.work ?? null, at });
    };
    for (const [id, s] of sessions) {
      const chat = s.local && s.chat && !s.chat.run ? turnChatOf(s.chat) : null;
      if (!chat || !liveSession(id) || !attached(s)) continue;
      if (s.chat!.client === null && s.chat!.work === null && !uses.some((u) => u.chat === chat)) continue;
      add(chat, s.chat!.work, s.lastAt);
    }
    const watched = (u: { chat: string; document: string }) => {
      const id = u.chat.slice(u.chat.indexOf(':') + 1);
      return u.chat.startsWith('codex:') ? activity.watchKinds(u.document, AI_ID).codex.includes(id) : bridges.alive(id) || activity.chatWatch(u.document, id).watching;
    };
    for (const u of uses) if (!open.has(u.chat) && watched(u)) add(u.chat, u.document, u.lastAt);
    // 작업을 쓴 적 없이 start_work 만 부른 대화는 적어 둔 것이 없다. bridge 의 연결만으로 싣는다
    for (const id of bridges.living()) if (!open.has(`claude:${id}`)) add(`claude:${id}`, null, 0);
    return open;
  };
  /** 앞 토론의 몫에서 대화의 번호를 뺀 것. */
  const partView = ({ chat: _chat, ...part }: TurnPart & { chat: string }): TurnPart => part;
  /** 토론에 넣을 수 있는 열린 대화의 목록. 나중에 쓴 것이 앞이다. */
  const turnChats = async (documentId: string): Promise<Array<{ chat: string; view: TurnChatView }>> => {
    const uses = receivers.uses();
    const storage = starts.places.route(documentId).slot.name;
    const open = openChats(uses);
    const before = receivers.lastTalk(documentId);
    const titles = await titlesOf([...new Set([...open.values()].flatMap((o) => (o.work === null ? [] : [o.work])))]);
    const views = new Map<string, ReceiverView>();
    const labelOf = (work: string | null, chat: string) => {
      if (work === null) return undefined;
      const v = views.get(work) ?? receiverView(work);
      views.set(work, v);
      return v.chats.find((c) => c.id !== null && receivers.chatOf(work, c.id) === chat);
    };
    return [...open]
      .map(([chat, o]) => {
        const label = labelOf(o.work, chat);
        const at = uses.find((u) => u.chat === chat)?.lastAt || o.at;
        const busy = turns.busyElsewhere(documentId, chat);
        const note = busy ? null : turns.unpickable(documentId, chat);
        const part = before.find((p) => p.chat === chat);
        const view: TurnChatView = {
          title: chatTitles.of(chat),
          last: part ? partView(part) : null,
          ref: receivers.refOf(documentId, storage, chat),
          app: receiverApp(chat),
          name: label?.name ?? null,
          number: label?.number ?? null,
          work: o.work === null ? null : (titles.get(o.work) ?? null),
          here: o.work === documentId,
          lastAt: at ? new Date(at).toISOString() : null,
          state: busy ? 'busy' : note === null ? 'ready' : 'stuck',
          note,
          discussion: turns.partOf(documentId, chat),
        };
        return { chat, view };
      })
      .sort((a, b) => (b.view.lastAt ?? '').localeCompare(a.view.lastAt ?? ''));
  };
  /**
   * 알림 칸의 Codex 대화가 어느 창인가(rawdev 2026-12-26). 토론이 아닐 때도 쓴다. 닫힌 대화도 적는다. 알림을 받아 가지 않은 까닭이 그것일 수 있다.
   */
  const codexWatchChats = async (): Promise<Map<string, CodexWatchChat>> => {
    const uses = receivers.uses();
    const rows = (aiConnection.codexWatches ?? []).map(({ thread }) => {
      const chat = `codex:${thread}`;
      const used = uses.find((u) => u.chat === chat);
      return { thread, chat, lastAt: used?.lastAt || null, work: turns.worksOf(chat)[0] ?? used?.document ?? null };
    });
    const works = [...new Set(rows.flatMap((r) => (r.work === null ? [] : [r.work])))];
    const titles = works.length ? await titlesOf(works) : new Map<string, string | null>();
    return new Map(rows.map(({ thread, chat, lastAt, work }) => {
      const title = work === null ? null : (titles.get(work) ?? null);
      const label = work === null ? { name: null, app: receiverApp(chat), number: null } : receivers.nameOf(work, chat);
      return [thread, {
        title: chatTitles.of(chat),
        ...label,
        work: work !== null && title !== null ? { id: work, title } : null,
        discussion: work === null ? null : turns.partOf(work, chat),
        lastAt: lastAt === null ? null : new Date(lastAt).toISOString(),
      }];
    }));
  };
  const routineRoles = new RoutineRoles({
    data: opts.data, storage: storageOf, chats: turnChats, known: () => receivers.uses().map((u) => u.chat),
    alias: (document, chat) => receivers.named(document, chat) ? receivers.nameOf(document, chat).name : null,
    runs, launch, log,
    read: ({document, instance, record}) => reads.routineRecord({documentId: document, participant: HUMAN_ID, tool: {name: 'host'}}, instance, record),
  });
  const routines = new RoutineRuns({
    data: opts.data, roles: routineRoles, runner: opts.session?.background ?? null, log,
    present: ({ document, instance, record }) =>
      reads.hasRoutine({ documentId: document, participant: HUMAN_ID, tool: { name: 'host' } }, instance, record),
    // 브라우저에 갱신만 알린다. 사용자 화면의 상태 알림이 대화창을 깨우면 안 된다.
    changed: document => {
      for (const r of showTo(document)) r.write('event: routine-run\ndata: -\n\n');
    },
    url: () => 'http://127.0.0.1:' + port + '/mcp',
    ended: (id) => {
      for (const s of [...sessions.values()]) if (s.chat?.run?.id === id) void s.transport.close().catch(() => undefined);
    },
    notify: (document, chat) => {
      engine.onNotice(document, 'routine', '');
      if (chat.startsWith('codex:')) {
        if (routines.dispatch.waiting(chat)) startChosen(chat);
        broadcast('focus', chat.slice('codex:'.length));
      } else tellBridge(chat.slice('claude:'.length));
    },
  });
  // 사용자가 부른 대화를 찾는 데만 쓴다. 제목과 작업의 이름은 turns 밖으로 나가지 않는다
  turns.openChats = async (documentId) =>
    (await turnChats(documentId)).map(({ chat, view: v }) => ({
      chat,
      app: v.app,
      names: [v.name, v.number === null ? null : `${v.app} ${v.number}`, v.last?.role ?? null].filter((n) => n !== null),
      title: v.title,
      work: v.here ? null : v.work,
      here: v.here,
      lastAt: v.lastAt === null ? 0 : Date.parse(v.lastAt),
    }));
  /** 저장한 팀의 역할마다 미리 넣을 대화. 요청의 창을 채우는 규칙과 같다. 진행은 이 작업의 앞 토론을 이끈 대화가 지금 고를 수 있을 때만 준다. */
  const teamFill = (documentId: string, name: string, chats: Array<{ chat: string; view: TurnChatView }>): TurnFill => {
    const team = teams.list().find((t) => sameName(t.name, name));
    if (!team) throw new AicError('TARGET_NOT_FOUND', 'There is no saved team with this name any more', 'team_gone');
    const lead = chats.find((c) => c.view.last?.leads && c.view.state === 'ready') ?? null;
    const refOf = (chat: string | undefined) => chats.find((c) => c.chat === chat)?.view.ref ?? null;
    return { team, lead: lead?.view.ref ?? null, roles: turns.proposed(documentId, team.roles.map((r) => r.name), lead?.chat ?? null, true).map(({ role, to, pick }) => ({ role, ref: refOf(to?.chat), ...(to && pick === 'elsewhere' ? { elsewhere: true as const } : {}) })) };
  };
  /** 화면이 고른 대화. 목록에 없으면(닫혔으면) 거절한다. */
  const pickedChat = (chats: Array<{ chat: string; view: TurnChatView }>, ref: unknown): PickedChat => {
    const row = chats.find((c) => c.view.ref === ref);
    if (!row) throw new AicError('TARGET_NOT_FOUND', 'A chosen chat is not in the list of open chats any more. Nothing changed', 'turn_chat_gone');
    return { chat: row.chat, app: row.view.app };
  };
  /**
   * 받을 대화, 닿는지, 이름, 목록이 바뀌었으면 이 컴퓨터의 사람 화면에 알린다. 도구를 부를 때마다 바뀌는 때와 차례는 견주지 않는다. AI 의 연결에는 보내지
   * 않는다. 연결이 닿지 않게 되는 것은 시간이 지나서 바뀌므로 화면이 열려 있는 동안 이따금 본다.
   */
  const receiverSeen = new Map<string, string>();
  const receiverKey = (documentId: string) => {
    const { chats, ...rest } = receiverView(documentId);
    return JSON.stringify([rest, chats.map(({ lastAt: _at, ...c }) => JSON.stringify(c)).sort()]);
  };
  const checkReceivers = () => {
    for (const documentId of receiverSeen.keys()) if (!ownScreens.has(documentId)) receiverSeen.delete(documentId);
    for (const [documentId, screen] of ownScreens) {
      const key = receiverKey(documentId);
      const before = receiverSeen.get(documentId);
      receiverSeen.set(documentId, key);
      if (before === undefined || before === key) continue;
      for (const res of screen.open) if (!res.writableEnded) res.write('event: receiver\ndata: -\n\n');
    }
  };
  let receiverTimer: ReturnType<typeof setTimeout> | null = null;
  /** 여러 일이 잇달아 바뀌면 한 번만 본다. */
  function receiverSoon(): void {
    if (receiverTimer || shutting) return;
    receiverTimer = setTimeout(() => {
      receiverTimer = null;
      checkReceivers();
    }, RECEIVER_WAIT_MS);
    receiverTimer.unref();
  }
  let shutting = false;
  const receiverLook = setInterval(checkReceivers, RECEIVER_LOOK_MS);
  receiverLook.unref();
  /** 받을 대화의 지켜보기를 이 작업으로 부른다. bridge 와 Codex 의 watcher 는 다른 작업을 보고 있을 수 있다. */
  function routeSent(documentId: string): void {
    startChosenAgain(documentId);
    const to = receivers.chosen(documentId) ?? autoReceiver(documentId).chat;
    if (to?.startsWith('codex:')) broadcast('focus', to.slice('codex:'.length));
    else if (to?.startsWith('claude:')) tellBridge(to.slice('claude:'.length));
    receiverSoon();
  }
  /** 사람이 고른 Codex 대화의 watcher 가 없으면 켠다. */
  const startChosen = (chat: string) => {
    if (!chat.startsWith('codex:')) return;
    try {
      opts.session?.codexWatch?.(chat.slice('codex:'.length), port);
    } catch (e) {
      log(`Could not start the Codex watcher for the chat the person chose: ${(e as Error).message}`);
    }
  };
  /**
   * 고른 Codex 대화의 watcher 가 없거나 실패했으면 켠다. 코어를 켤 때 고른 대화 모두의 것을 켜지 않고, 사람이 그 작업의 화면을 열거나 무엇을 보낼 때 켠다.
   * 고른 것은 오래 남으므로 모두 켜면 닫힌 지 오래된 대화마다 프로세스가 하나씩 돈다.
   */
  function startChosenAgain(documentId: string): void {
    const chat = receivers.chosen(documentId);
    if (!chat?.startsWith('codex:')) return;
    const status = aiConnection.codexWatches?.find((w) => w.thread === chat.slice('codex:'.length))?.status;
    if (status === undefined || status === 'failed' || status === 'stopped') startChosen(chat);
  }
  /** 사람이 받을 대화를 고르거나 바꿨다. 읽지 않은 선택, 열린 제안, 전하지 않은 질문이 그 대화로 간다. */
  const chooseReceiver = (documentId: string, chat: string | null) => {
    receivers.choose(documentId, chat);
    bridges.again(documentId);
    if (chat) startChosen(chat);
    questions.receiverChanged(documentId);
    routeSent(documentId);
    for (const kind of ['selection', 'switch'] as const) tellWatches(documentId, kind);
  };
  const readingCreated = new Set<string>();
  /** 없는 작업이나 휴지통으로 간 작업의 것을 모두 잊는다. */
  const forgetWork = (documentId: string) => {
    routines.workGone(documentId);
    routineRoles.workGone(documentId);
    questions.workGone(documentId);
    receivers.workGone(documentId);
    bridges.again(documentId);
    for (const map of [lastSelection, unknownCaller, switchSeen, switchNone]) map.delete(documentId);
    for (const kind of ['selection', 'switch'] as const) codexHanded.delete(`${kind} ${documentId}`);
    for (const [chat, works] of chatWorks) chatWorks.set(chat, works.filter((d) => d !== documentId));
  };
  /**
   * 작업을 만든 때를 한 번 읽어 적는다. 같은 id 의 다른 작업에 고른 것이 붙지 않게 한다. 없는 작업이면 적은 것을 지운다. 작업의 id 는 차례로 만들어지므로,
   * 두면 나중에 그 id 로 생긴 작업의 대화가 된다.
   */
  const readCreated = async (documentId: string) => {
    if (readingCreated.has(documentId)) return;
    readingCreated.add(documentId);
    try {
      const row = await engine.storage.transaction(documentId, (tx) => tx.document(), { readOnly: true });
      if (row) receivers.created(documentId, row.createdAt);
      else forgetWork(documentId);
    } catch {
      // 다음 도구 호출에서 다시 읽는다
    } finally {
      readingCreated.delete(documentId);
    }
  };
  /** 화면에 보이는 이름. 이름이 없으면 앱의 이름이고, 같은 앱이 여럿이면 번호를 붙인다. */
  const receiverLabel = (c: { name: string | null; app: string; number: number | null }) => c.name ?? (c.number === null ? c.app : `${c.app} ${c.number}`);
  /** join_work(chat-receiver.md 3절). 등록하고 지금 누가 받는지 답한다. */
  const joinWork = async (documentId: string, chat: string, name: string, receive: boolean | undefined, routineLink?: string): Promise<JoinedWork> => {
    const row = await engine.storage.transaction(documentId, (tx) => tx.document(), { readOnly: true });
    if (!row) {
      forgetWork(documentId);
      throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${documentId}. Nothing changed. Look at the ids in list_documents`);
    }
    receivers.created(documentId, row.createdAt);
    const join = () => receivers.join(documentId, storageOf(documentId) ?? '', chat, name, receive);
    const joined = routineLink ? await routineRoles.connect(documentId, chat, routineLink, join) : join();
    receivers.created(documentId, row.createdAt);
    receiverSoon();
    const v = receiverView(documentId);
    const to = v.chats.find((c) => c.id !== null && c.id === v.receiver);
    const mine = v.receiver !== null && receivers.chatOf(documentId, v.receiver) === chat;
    // 받을 대화로 골라졌어도 지금 깨울 수 있는지는 따로 본다. 읽지 않은 선택이 다른 대화에 가 있으면 깨울 수 있는 대화도 다음 것부터 받는다
    const wakes = ['ready', 'connecting'].includes(reachOf(documentId, chat));
    const why = mine ? (wakes ? 'receives' : 'receives_unwoken') : v.chosen ? 'person_chose' : v.why === 'leads_discussion' ? 'discussion' : receivers.asked(documentId)[0] !== chat ? 'other' : wakes ? 'next' : 'unreachable';
    return {
      name: joined,
      receives: mine,
      why,
      receiver: to ? { name: receiverLabel(to), chosen_by: v.chosen ? 'person' : 'auto' } : null,
      chats: v.chats.map((c) => ({ name: receiverLabel(c), app: c.app })),
    };
  };
  /**
   * 사람이 보낸 것을 이 대화가 받을, 아직 읽지 않은 작업(from: sent). 지켜보기가 다른 작업에 있어도 이 작업으로 온다. 나중에 온 것이 앞이다. 끝난 것만 있는
   * 작업은 읽지 않고, 작업의 수로 자르지 않는다. 자르면 뒤의 작업에 보낸 것을 아무도 받지 못한다.
   */
  const sentWork = async (chat: string, participant: ParticipantId): Promise<string | null> => {
    const works = [...new Set([...bridges.worksOf(chat), ...receivers.worksOf(chat).chosen, ...turns.worksOf(chat).filter((d) => turns.leaderOf(d) === chat)])].filter(mayHaveSent);
    const watcher: Watcher = { local: true, turn: chat, thread: chat.startsWith('codex:') ? chat.slice('codex:'.length) : null, inbox: false };
    let failed = 0;
    for (const documentId of works) {
      try {
        const { selection: s, proposal: p } = await readSent({ documentId, participant, tool: { name: 'host' } });
        if (s && activity.wakesFor(documentId, participant, s.id) && receives(documentId, watcher, 'selection', `selection ${s.id}`, s.remote === true)) return documentId;
        if (p && p.status === 'waiting_ai' && p.aiAnswer?.accept !== false && receives(documentId, watcher, 'switch', switchKey(p), fromElsewhere(p))) return documentId;
      } catch {
        // 읽지 못하는 작업은 건너뛴다
        if ((failed += 1) >= SENT_FAILS_MAX) return null;
      }
    }
    return null;
  };
  const switchKey = (p: SwitchProposalView) => `switch ${p.id} ${p.humanBase}`;
  /** 다른 컴퓨터의 사람이 한 제안인가. */
  const fromElsewhere = (p: SwitchProposalView) => p.proposedByKind === 'human' && p.proposedBy !== HUMAN_ID;
  /**
   * aic bridge 가 지켜볼 작업(ChatWatchView). 도구를 부른 작업에서 휴지통의 것을 뺀다. 표시를 제때 읽지 못한 작업은 둔다. 휴지통이면 bridge 가 그 작업을
   * 읽을 때 안다. 토론과 받을 답이 있는 작업은 휴지통으로 가면 그쪽에서 잊으므로 묻지 않는다.
   */
  const chatWatchView = async (chat: string): Promise<ChatWatchView> => {
    const id = `claude:${chat}`;
    const used = [...new Set([...(chatWorks.get(chat) ?? []), ...questions.worksOf(id)])];
    const trashed = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(used.map(async (d) => void ((await engine.trashMarks.mark(d).catch(() => null)) && trashed.add(d)))),
      new Promise((r) => (timer = setTimeout(r, MARKS_WAIT_MS))),
    ]);
    clearTimeout(timer);
    return {
      works: used.filter((d) => !trashed.has(d)).slice(0, CHAT_WORKS_MAX),
      // 사람이 이 대화를 고른 작업 모두와, 이 대화가 받을 차례인 알림이 남은 작업도 지켜본다(chat-receiver.md 2절). 고른 작업은 다른 대화가 받지 않으므로 빼지 않는다
      due: [...new Set([...turns.worksOf(id), ...questions.dueWorks(id), ...receivers.worksOf(id).chosen, ...bridges.worksOf(id).filter(mayHaveSent), ...(routines.dispatch.waiting(id) ? [routines.dispatch.waiting(id)!.document] : [])])],
      inbox: bridges.alive(chat),
      ...(starts.pending(chat) || questions.asking(id) ? { open: true as const } : {}),
    };
  };
  /** 이 대화가 그 작업의 도구를 불렀다. bridge 가 지켜볼 작업과, 사람의 선택을 받을 대화를 정한다. */
  const noteCaller = (chat: Chat, session: string | undefined, participant: ParticipantId, documentId: string) => {
    const known = turnChatOf(chat);
    if (known) {
      unknownCaller.delete(documentId);
      bridges.back(known);
      const storage = storageOf(documentId);
      if (storage !== null && receivers.called(documentId, storage, known)) void readCreated(documentId);
    } else if (session) unknownCaller.set(documentId, session);
    receiverSoon();
    if (!chat.id) return;
    // 스스로 깨우는 대화만이다. aic watch 는 결과를 가져가며 적는다
    if (chat.wake) starts.reached(participant, chat.id, documentId);
    const works = chatWorks.get(chat.id) ?? [];
    if (works[0] === documentId) return;
    chatWorks.set(chat.id, [documentId, ...works.filter((d) => d !== documentId)].slice(0, CHAT_WORKS_MAX));
    // 닫힌 대화의 것이 쌓이지 않게 오래된 것부터 버린다
    if (chatWorks.size > CHATS_KEPT) chatWorks.delete(chatWorks.keys().next().value!);
    tellBridge(chat.id);
  };
  /**
   * aic watch 와 Codex 의 watcher 가 붙인 대화 번호(turn-taking.md 4절). thread 는 Codex 의 대화 번호, chat 은 Claude Code 의 bridge 번호이고, turn 은
   * 번갈아 쓰기가 쓰는 번호다. chat 과 turn 은 이 컴퓨터에서 온 요청일 때만 있다. own 은 요청한 창의 번호다. inbox 는 스스로 깨우는 aic bridge(wake=inbox)인가다.
   */
  const watcherOf = (req: http.IncomingMessage, url: URL, participant: ParticipantId): { own: string | null; thread: string | null; chat: string | null; turn: string | null; inbox: boolean } => {
    const thread = (url.searchParams.get('thread') ?? '').toLowerCase() || null;
    const local = localCaller(req, participant);
    const sent = local && !thread ? chatOf(url.searchParams.get('chat')) : null;
    const window = sent ? windowOf(req.headers[WINDOW_HEADER]) : null;
    const inbox = sent !== null && url.searchParams.get('wake') === WAKE_INBOX;
    // 닫힌 창의 aic watch 명령을 다시 연 대화가 옛 글에서 보고 켰을 수 있다. 그 창이 없으면 창을 가리지 않고 그 대화의 것으로 본다
    const old = sent && window && !inbox && !windows.connected(window.own);
    const chat = old ? sent : sent && windows.resolve(sent, window);
    if (chat && !old) chatTitles.runBy(chat, req.headers[PID_HEADER]);
    if (chat && inbox) met.add(`claude:${chat}`);
    return { own: window?.own ?? null, thread, chat, turn: !local ? null : thread ? `codex:${thread}` : chat ? `claude:${chat}` : null, inbox };
  };
  const isAi = async (participant: ParticipantId) => (await engine.storage.participant(participant))?.kind === 'ai';
  /**
   * 이 요청이 이 컴퓨터의 참여자의 것인가(draft_participant_cursor.md 2.3절). 기본 참여자(human-1, ai-1)이고 이 컴퓨터에서 연결한 것이다. 아니면
   * 원격이고, 이 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 요청은 localOnly 로 거절한다.
   */
  const localCaller = (req: http.IncomingMessage, participant: ParticipantId) => onThisComputer(participant, req.socket.remoteAddress);
  /** 원격 참여자에게 막은 일의 거절(draft_participant_cursor.md 2.3절 4번). 화면은 reason 으로 고른 언어의 글을 보이고 그 버튼은 숨긴다. */
  const localOnly = (res: http.ServerResponse) => json(res, 403, { ok: false, error: 'PERMISSION_DENIED', reason: LOCAL_ONLY, summary: LOCAL_ONLY_TEXT });
  /** 작업 목록에서 그 참여자가 들어올 수 있는 작업만 남긴다(cursor.md 13절 10번). 기본 참여자는 그대로다(DB 를 읽지 않는다). */
  const enterable = async <T extends { id: string }>(participant: ParticipantId, docs: T[]): Promise<T[]> => {
    if (!listedParticipant(participant)) return docs;
    const out: T[] = [];
    for (const d of docs) if (await engine.mayEnter(d.id, participant)) out.push(d);
    return out;
  };
  /** 원격 참여자에게 보이는 시작할 작업. 작업 폴더는 이 컴퓨터의 경로라 뺀다. */
  const startFor = (v: StartView | null, local: boolean): StartView | null => {
    if (!v || local) return v;
    const { workFolder: _workFolder, ...rest } = v;
    return rest;
  };
  /** AI 참여자가 MCP 세션을 열었다. 이 코어가 켜진 뒤 처음이면 그때를 적고 화면에 알린다. 사람 키의 세션은 넣지 않는다. */
  const noteMcpSession = async (participant: ParticipantId) => {
    if (aiConnection.at || !(await isAi(participant).catch(() => false)) || aiConnection.at) return;
    aiConnection.at = new Date().toISOString();
    broadcast('ai', '');
  };

  const json = (res: http.ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  /** 요청 본문의 글과 그 JSON. 글은 MCP 도구 호출의 날 글 크기를 잴 때만 쓴다(toolCallWires). */
  const rawBody = (req: http.IncomingMessage): Promise<{ text: string; value: unknown }> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > 8 * 1024 * 1024) {
          reject(new AicError('RESOURCE_LIMIT', 'The request is too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ text, value: text ? JSON.parse(text) : {} });
        } catch {
          reject(new AicError('INVALID_INPUT', 'The request is not JSON'));
        }
      });
      req.on('error', reject);
    });

  const body = (req: http.IncomingMessage): Promise<unknown> => rawBody(req).then((b) => b.value);

  const sendFile = (res: http.ServerResponse, file: string, csp: string, extra: Record<string, string> = {}) => {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
      ...extra,
    });
    res.end(fs.readFileSync(file));
    return undefined;
  };

  /**
   * 화면 파일의 짧은 해시. index.html 에 적어 보내고 알림 연결의 답에도 실어, AIC 가 바뀐 뒤에도 옛 화면이 열린 탭이 그것을 안다(host-screen.md 2절).
   * 이 컴퓨터에서 설치한 것은 버전 번호가 같을 수 있어 내용으로 견준다. 파일은 코어가 도는 동안에도 바뀔 수 있어 그때그때 읽는다.
   */
  const SCREEN_FILES = ['index.html', 'lang-en.js', 'qr.js', 'host.js'];
  const screenHash = () => {
    const hash = createHash('sha256');
    for (const name of SCREEN_FILES) {
      const file = path.join(hostUiDir, name);
      hash.update(`${name}\n`);
      if (fs.existsSync(file)) hash.update(fs.readFileSync(file));
    }
    return hash.digest('hex').slice(0, 16);
  };
  const sendIndex = (res: http.ServerResponse) => {
    const file = path.join(hostUiDir, 'index.html');
    if (!fs.existsSync(file)) return json(res, 404, { error: 'not found' });
    const html = fs.readFileSync(file, 'utf8').replace('<meta name="aic-screen" content="">', `<meta name="aic-screen" content="${screenHash()}">`);
    res.writeHead(200, { 'content-type': CONTENT_TYPES['.html'], 'content-security-policy': HOST_CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
    res.end(html);
    return undefined;
  };

  const handleMcp = async (req: http.IncomingMessage, res: http.ServerResponse, participant: ParticipantId, run: RunTicket | null = null) => {
    const sessionId = req.headers['mcp-session-id'];
    const existing = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
    if (typeof sessionId === 'string' && (!existing || existing.closing)) return json(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'There is no session. Connect again' }, id: null });
    if (existing && existing.participant !== participant) return json(res, 403, { error: 'This is another participant\'s session' });
    // 표의 세션은 그 표로만, 다른 세션은 표가 아닌 것으로만 쓴다
    if (existing && existing.chat?.run?.id !== run?.id) return json(res, 403, { error: 'This is another session' });
    if (existing) {
      // 그 세션의 마지막 요청. 대화 번호를 모르는 Codex 연결을 짐작할 때 낡은 연결을 뺀다(rawdev 2026-12-11)
      existing.lastAt = Date.now();
      if (existing.chat) {
        // 나중 창이 닫힌 것을 아직 모를 수 있다. 번호는 onTaken 이 바꾼다
        const sent = existing.chat.own && chatOf(req.headers[CHAT_HEADER]);
        if (sent) windows.resolve(sent, windowOf(req.headers[WINDOW_HEADER]));
        if (!run) noteMet(existing.chat);
        noteWake(existing.chat, req);
      }
      // 어제 연결해 오늘도 쓰는 대화도 오늘의 AI 앱 이름에 든다. 꺼져 있으면 아무것도 적지 않는다
      if (!run) opts.usage?.sawAi(existing.ai);
      if (req.method === 'GET') {
        existing.streams += 1;
        res.once('close', () => {
          existing.streams -= 1;
          existing.streamEndedAt = Date.now();
          if (existing.streams > 0) return;
          if (existing.chat?.own) windowClosed(existing.chat.own);
          else if (existing.chat?.id) lookLater(BRIDGE_GAP_MS);
        });
      }
      if (req.method !== 'POST') return existing.transport.handleRequest(req, res, undefined);
      // 본문을 받는 동안부터 응답을 마칠 때까지 보호한다. 오래 실행된 도구는 끝난 뒤부터 시간을 잰다.
      existing.pending += 1;
      try {
        const { text, value } = await rawBody(req);
        // 도구 호출의 인자가 도착한 날 글 크기(rawdev 2026-12-09, tool-usage.ts). 적는 코어만 잰다. 날 글은 두지 않고 요청 id 마다의 두 수만
        // 이 요청을 넘기는 동안 둔다. 도구의 기록이 그 요청 안에서 읽는다
        const wires = opts.toolUsage ? toolCallWires(text) : null;
        if (!wires?.size) return await existing.transport.handleRequest(req, res, value);
        return await toolWireStore.run(wires, () => existing.transport.handleRequest(req, res, value));
      } finally {
        existing.pending -= 1;
        existing.finishedAt = Date.now();
      }
    }
    // 사람 키(이 컴퓨터의 사람과 설정에서 더한 원격 사람)로는 MCP 세션을 만들지 않는다(rawdev 2026-12-09). MCP 는 AI 대화창이 aic bridge 와 AI 키로
    // 붙는 곳이다. 사람 키로 고친 것은 사람의 것으로 남고, 커서가 사람에게 가며, 보낸 선택을 AI 대화가 맡지 않는다. 세션을 만들기 전에 거절하므로
    // revision, 커서, 활동, 팁에 아무것도 남지 않는다. 사람은 호스트 API(/api/...)를 그대로 쓴다. 세션이 있는 요청은 위에서 그 세션의 참여자와 같은지
    // 보았고, 그 세션은 여기를 지나 만든 것이라 사람 키의 것이 없다
    if ((await engine.storage.participant(participant))?.kind === 'human') {
      // 코어의 기록에는 한 줄만 남긴다. 키와 주소는 적지 않고, 어느 앱인지는 initialize 의 clientInfo.name 으로 적는다(appName 이 제어 문자를 지운다)
      const parsed = req.method === 'POST' ? await body(req).catch(() => undefined) : undefined;
      const app = isInitializeRequest(parsed) ? ` from app "${appName(parsed.params.clientInfo.name)}"` : '';
      log(`MCP: refused a connection with the person's connection ID of ${participant}${app}. AIC's MCP server is for AI chat apps, which use the AI's connection ID`);
      return json(res, 403, { jsonrpc: '2.0', error: { code: -32000, message: PERSON_KEY_MCP }, id: null });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Connect with POST first' });
    const parsed = await body(req);
    if (!isInitializeRequest(parsed)) return json(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Send initialize first' }, id: null });
    // 마지막으로 연결한 AI 앱 이름. 사용 통계를 켠 동안 화면에서 플러그인을 받을 때 X-AIC-Client 머리글에 넣는다(usage-stats.ts)
    const clientName: unknown = parsed.params.clientInfo?.name;
    if (!run) {
      opts.pluginManager?.sawAiClient(clientName);
      opts.usage?.sawAi(clientName);
    }
    // 이 대화가 start_work 에 알린 대화창(2026-12-08). 화면의 눈 아이콘이 그 AI 의 대화가 모두 Codex 인지 본다. Codex 대화 번호와 마지막 작업은
    // Codex 의 셸에서 켠 watcher 를 이 대화에 잇는 데 쓴다(rawdev 2026-12-09)
    const local = localCaller(req, participant);
    // aic bridge 가 알린 이 대화의 Codex 대화 번호(rawdev 2026-12-11). bridge 는 자기 환경의 CODEX_THREAD_ID 를 머리글로 싣는다. 이 컴퓨터의 연결일
    // 때만 믿는다. 다른 컴퓨터의 연결이 같은 번호를 보내 이 컴퓨터의 대화 상태를 가져가지 않게 하려는 것이다
    const bridgeThread = local && !run ? codexThreadOf(req.headers[CODEX_THREAD_HEADER]) : null;
    const kind = bridgeThread ? 'codex' : appKind(appName(clientName));
    const sent = local && !run && kind === 'claude' ? chatOf(req.headers[CHAT_HEADER]) : null;
    const window = sent ? windowOf(req.headers[WINDOW_HEADER]) : null;
    const chat: Chat = { client: null, codexThread: null, work: null, kind, id: sent && windows.resolve(sent, window), own: window?.own ?? null, wake: false, waked: false, wakeSince: null, wakeAgain: undefined, phone: false, run };
    noteWake(chat, req);
    // 밀린 창에 세션이 없는 동안 원래 번호로 이은 aic watch 가 있으면 이 창의 번호로 다시 잇게 한다
    if (chat.own && chat.id) reconnectWatches(chat.own, chat.id);
    const server = run && run.policy.kind !== 'discussion' ? routines.dispatch.server(run) : buildMcpServer(engine, reads, generations, switches, links, participant, {
      // 대화의 번호를 알면 그 대화만 깨우는 명령을 준다(turn-taking.md 4절). 안내문, start_work, watch 꺼짐 알림이 모두 이 명령을 쓴다
      ...(run ? { run: {
        document: run.document, policy: run.policy, active: () => runs.active(run),
        ...(run.folder && run.policy.files ? { files: turns.filesForRun(run.folder) } : {}),
      } } : {}),
      watchCommand: run ? undefined : opts.watchCommand && sent ? `${opts.watchCommand} --chat ${sent}${window ? ` --window ${window.own}.${window.at}` : ''}` : opts.watchCommand,
      turns,
      questions,
      ...(opts.pluginMcpCommand ? { pluginMcpCommand: opts.pluginMcpCommand } : {}),
      activity,
      tips,
      workFiles,
      showings,
      phone,
      pluginManager: opts.pluginManager,
      starts,
      language: () => languages.language,
      ...(opts.updates ? { updates: opts.updates } : {}),
      ...(opts.toolUsage ? { toolUsage: opts.toolUsage } : {}),
      ...(req.socket.remoteAddress ? { ip: req.socket.remoteAddress } : {}),
      session: {
        screens: () => screens.size,
        ...(opts.session?.openScreen ? { openScreen: () => opts.session!.openScreen!(port) } : {}),
        ...(opts.session?.codexWatch ? { codexWatch: (thread: string) => opts.session!.codexWatch!(thread, port) } : {}),
        ...(opts.session?.coreLog ? { coreLog: opts.session.coreLog } : {}),
        ...(opts.session?.dataFolderWarning ? { dataFolderWarning: opts.session.dataFolderWarning } : {}),
        focus: setFocus,
        screenWorks,
        noteClient: (client: string) => {
          chat.client = client;
        },
        codexThread: () => chat.codexThread,
        turnChat: () => turnChatOf(chat),
        chat: () => chat.id,
        // start_work 나 Codex 의 도구 호출이 알린 대화 번호. 같은 번호의 옛 세션이 있으면 그 대화 상태를 이 세션으로 옮긴다(rawdev 2026-12-11)
        noteCodexThread: (thread: string, from: string) => {
          if (transport.sessionId && sessions.has(transport.sessionId)) noteThread(transport.sessionId, thread, from);
          else chat.codexThread = thread;
        },
        noteWork: (document: string) => {
          chat.work = document;
          if (local && !run) noteCaller(chat, transport.sessionId, participant, document);
        },
        inbox: () => inboxState(chat),
        inboxAtStart: chat.wake,
        phoneBridge: () => chat.phone,
        phoneWatch: attachPhoneCodex,
        sessionOpen: (id: string) => sessions.has(id),
        chatOpen,
        joinWork,
        routineTask: (document, who, request, payload) => routines.dispatch.handle(document, who, request, payload),
        named: (document: string, id: string) => receivers.named(document, id),
      },
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, server, participant, ai: clientName, local, chat, lastAt: Date.now(), streams: 0, streamEndedAt: 0, pending: 0, finishedAt: 0, closing: false });
        if (run) {
          // 여는 사이에 실행이 끝났다
          if (!runs.uses(run.id) && !routines.dispatch.uses(run.id)) setImmediate(() => void transport.close().catch(() => undefined));
          return;
        }
        noteMet(chat);
        void noteMcpSession(participant);
        // Codex 의 연결이 열릴 때마다 코어의 기록에 한 줄 남긴다. 깨울 때 새 세션이 생기는지, 대화 번호를 알았는지를 rawdev 가 기록으로 본다
        if (bridgeThread) noteThread(id, bridgeThread, 'from the bridge (CODEX_THREAD_ID)');
        else if (local && /codex/i.test(appName(clientName))) log(`MCP: a new connection from app "${appName(clientName)}"; its Codex conversation is not known yet (the bridge did not send CODEX_THREAD_ID)`);
      },
    });
    // 세션은 DELETE, 유휴 만료, 서버 종료 때 닫힌다. 그 대화가 쥔 커서는 사람에게 돌아가고 cursor 알림이 간다(032 33절 12번). 다시 붙은 같은
    // 대화가 "다른 대화가 고치는 중" 으로 막히지 않게 하려는 것이다. 연결이 끊긴 것을 코어가 모르면 5분과 [가져오기] 가 남는다
    transport.onclose = () => {
      if (!transport.sessionId) return;
      sessions.delete(transport.sessionId);
      engine.cursors.closed(transport.sessionId);
      if (run) return;
      if (chat.own) windowClosed(chat.own);
      // 대화창이 닫혔다. 사람의 선택을 다음 대화가 받고, 코어는 다시 잇기를 기다리지 않는다
      const known = turnChatOf(chat);
      if (known && ![...sessions.values()].some((s) => s.chat && turnChatOf(s.chat) === known)) {
        bridges.left(known);
        if (chat.id) bridges.forget(chat.id);
        if (!shutting) turnReachChanged((c) => c.chat === known);
        // 코어를 끄는 것이면 대화는 그대로이고 다시 붙는다. Codex 는 깨울 때마다 새로 붙으므로 세션이 닫힌 것으로 대화가 끝났다고 보지 않는다
        if (known.startsWith('claude:') && !shutting) phone.ended(known);
      }
      receiverSoon();
    };
    await server.connect(transport);
    return transport.handleRequest(req, res, parsed);
  };

  /**
   * 호스트 화면의 플러그인 창(036 8절, 14.4절). 읽기는 키가 있으면 되고, 설치와 맞추기와 지우기는 사람 키로만 받는다. AI 는 설치하는
   * 도구를 갖지 않는다. 다른 사람이 만든 코드를 이 컴퓨터에 들이는 일이기 때문이다.
   */
  const handlePlugins = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    const manager = opts.pluginManager;
    if (!manager) return json(res, 404, { error: 'This core does not use the plugin window' });
    if (url.pathname === '/api/plugins' && req.method === 'GET') {
      // 사람의 화면에는 등록 사이트의 알림(원문의 까닭)을 함께 싣는다(036 18절). AI 키에는 싣지 않는다.
      // canInstall 은 이 컴퓨터의 참여자인가다. 원격 화면은 [설치] 와 알림의 답을 숨기고 목록, 소개, 설명서, 찾기만 쓴다(draft_participant_cursor.md 2.3절)
      const human = !(await isAi(participant));
      const local = localCaller(req, participant);
      const advisories = (opts.advisories?.list() ?? []).map(advisoryView).map((a) => (local ? a : remoteAdvisory(a)));
      return json(res, 200, { ...(await manager.overview(engine)), canInstall: local, ...(human ? { advisories } : {}) });
    }
    if (url.pathname === '/api/plugins/search' && req.method === 'GET') return json(res, 200, await manager.search(url.searchParams.get('q') ?? ''));
    // 올린 계정이 사이트에 쓴 소개와 링크(publisher.ts). 사람이 [소개] 를 열 때만 읽는다. AI 에게는 건네지 않는다
    if (url.pathname === '/api/plugins/publisher' && req.method === 'GET') {
      if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads the maker\'s introduction' });
      const id = url.searchParams.get('id');
      if (!id) throw new AicError('INVALID_INPUT', 'id is required');
      return json(res, 200, { ok: true, publisher: await manager.publisher(engine, id) });
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    // 설치, 맞추기, 지우기는 이 컴퓨터의 참여자만 한다(draft_participant_cursor.md 2.3절). 플러그인 코드는 코어 안과 모두의 브라우저에서 돈다
    if (!localCaller(req, participant)) return localOnly(res);
    if (await isAi(participant)) return json(res, 403, { error: 'The person installs and removes plugins on the screen' });
    const b = (await body(req)) as { id?: unknown; version?: unknown; state?: unknown; confirm?: unknown };
    const wanted = () => {
      if (typeof b.id !== 'string') throw new AicError('INVALID_INPUT', 'id is required');
      if (b.version !== undefined && typeof b.version !== 'string') throw new AicError('INVALID_INPUT', 'version is text');
      return [{ id: b.id, ...(b.version ? { version: b.version as string } : {}) }];
    };
    const state = () => {
      if (typeof b.state !== 'string') throw new AicError('INVALID_INPUT', 'state is required');
      return b.state;
    };
    // 먼저 할 일을 보이고(confirm 이 없음), 사람이 확인하면(confirm: true) 한다
    if (url.pathname === '/api/plugins/install') return json(res, 200, b.confirm === true ? await manager.install(wanted()) : await manager.plan(wanted()));
    if (url.pathname === '/api/plugins/sync') return json(res, 200, b.confirm === true ? await manager.sync(state()) : (await manager.planSync(state())).plan);
    if (url.pathname === '/api/plugins/remove') {
      if (typeof b.id !== 'string') throw new AicError('INVALID_INPUT', 'id is required');
      return json(res, 200, manager.remove(b.id));
    }
    return json(res, 404, { error: 'not found' });
  };

  /**
   * 등록 사이트의 알림(036 18절). 읽기와 답 모두 사람 키로만 받는다. 답은 [계속 쓰기] 뿐이고({ id, serial }, serial 은 화면이 보인
   * askSerial), [지우기] 는 /api/plugins/remove 다. AI 에게는 답하는 도구가 없고 이 주소도 거절한다. 알림 목록의 까닭은 원문이다.
   */
  const handleAdvisories = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    if (await isAi(participant)) return json(res, 403, { error: 'The person answers notices from the registry site on the screen' });
    const advisories = opts.advisories;
    if (url.pathname === '/api/plugins/advisories' && req.method === 'GET') {
      advisories?.reload();
      // 원격 화면에는 묻는 것을 빼고 싣는다. 답은 이 컴퓨터의 참여자만 한다(draft_participant_cursor.md 2.3절)
      const local = localCaller(req, participant);
      const list = (advisories?.list() ?? []).map(advisoryView).map((a) => (local ? a : remoteAdvisory(a)));
      return json(res, 200, { ok: true, registry: advisories?.registry ?? null, fetchedAt: advisories?.fetchedAt ?? null, advisories: list });
    }
    if (url.pathname === '/api/plugins/advisories/keep') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      // [계속 쓰기] 는 막은 플러그인 코드를 다시 돌게 하므로 설치와 같이 이 컴퓨터의 참여자만 한다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (!advisories) return json(res, 404, { error: 'This core does not use notices from the registry site' });
      const b = (await body(req)) as { id?: unknown; serial?: unknown };
      return json(res, 200, { ok: true, advisory: advisoryView(advisories.keep(b.id, b.serial)) });
    }
    return json(res, 404, { error: 'not found' });
  };

  /**
   * 저장소마다 화면에 보이는 모양. 사람의 화면에는 SQLite 폴더의 전체 경로, MySQL 과 SQL Server 의 로그인(호스트, 포트, DB 이름, 사용자)과 작업
   * 수를 더한다. 접속 주소와 비밀번호는 어디에도 없다. 작업 수는 휴지통의 작업과 영구 삭제한 작업(id 를 쥐려고 남은 줄)을 뺀 것이다
   * (trash/trash.ts). trashed 는 이미 읽은 저장소마다의 그 수이고, 없는 저장소는 여기서 읽는다. 저장소를 목록에서 뺄 때의 확인(has_documents)은
   * 휴지통의 작업도 든 수로 한다.
   */
  const storageViews = async (trashed?: ReadonlyMap<string, number>) => {
    const catalog = opts.storages;
    const views = catalog
      ? catalog.views()
      : [{ name: starts.places.main.name, kind: starts.places.main.kind, isDefault: true, place: '', prefix: '', open: true, error: null, notes: [] as string[], noteItems: [] }];
    const out = [];
    for (const v of views) {
      const slot = starts.places.slot(v.name);
      const storage = slot?.storage ?? null;
      const all = storage ? await storage.documentCount().catch(() => null) : null;
      const inTrash = storage && all !== null ? (trashed?.get(v.name) ?? (await storage.removedDocuments().then((rows) => rows.length, () => 0))) : 0;
      out.push({ ...v, folder: catalog?.folderOf(v.name) ?? null, login: catalog?.loginOf(v.name) ?? null, documents: all === null ? null : all - inTrash });
    }
    return out;
  };

  /**
   * 요청 몸을 그대로 파일에 쓴다(가져올 SQLite 파일이나 zip 묶음, 작업의 파일). 한도를 넘으면 더 쓰지 않고 다 받은 뒤 거절한다. what 은 거절 글의
   * 이름이다.
   */
  const saveBody = (req: http.IncomingMessage, file: string, max = IMPORT_MAX, what = 'The file to import') =>
    new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(file);
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > max) return;
        if (!out.write(c)) {
          req.pause();
          out.once('drain', () => req.resume());
        }
      });
      // 화면은 reason 과 한도(MB)로 고른 언어의 글을 만든다(999 4.2절)
      const limitMb = Math.round((max / 1024 / 1024) * 10) / 10;
      req.on('end', () => out.end(() => (size > max ? reject(new AicError('RESOURCE_LIMIT', `${what} is over ${limitMb}MB`, 'upload_too_large', undefined, { limitMb })) : resolve())));
      req.on('error', (e) => {
        out.destroy();
        reject(e);
      });
      out.on('error', reject);
    });

  /**
   * 저장소 전체 내보내기와 가져오기(032 2.3절 6번). 사람 키로만 받는다(handleStorages 가 먼저 본다). 내보내기는 임시 폴더의 새 SQLite 파일에
   * 옮기고 확인한 뒤 그 파일을 보내고 지운다. 가져오기는 받은 파일을 임시 폴더에 두고 check=1 이면 무엇을 할지만, 아니면 실제로 더한다.
   */
  const handleTransfer = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, name: string, action: 'export' | 'import') => {
    if (req.method !== (action === 'export' ? 'GET' : 'POST')) return json(res, 405, { error: action === 'export' ? 'GET' : 'POST' });
    const slot = starts.places.slot(name);
    if (!slot) throw new AicError('TARGET_NOT_FOUND', `Storage ${name} does not exist`, 'not_listed', undefined, { name });
    if (!slot.storage) throw new AicError('INVALID_STATE', `Could not open storage ${name}: ${slot.error ?? 'reason unknown'}. Open it again in the overall settings, then try again`, 'storage_closed', undefined, { name: slot.name });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-transfer-'));
    const file = path.join(dir, 'storage.sqlite');
    try {
      if (action === 'export') {
        const r = await exportStorage(slot.storage, file).catch(rethrowTransfer);
        const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
        const fileName = `aic-${name}-${day}.sqlite`;
        const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
        res.writeHead(200, {
          'content-type': 'application/vnd.sqlite3',
          'content-length': String(fs.statSync(file).size),
          'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          'x-aic-works': String(r.works),
          // 큰 파일의 원본은 저장소 파일에 들지 않는다(SQLite 의 large-files 폴더, PostgreSQL 의 large_files 표). 그 수를 알린다
          'x-aic-large-originals': String(r.largeOriginals.files),
          'x-aic-large-originals-bytes': String(r.largeOriginals.bytes),
          // 작업 폴더의 파일은 저장소 파일에 들지 않는다(work-folder.md 10절 3번). 그 수를 알린다
          'x-aic-folder-left': String(r.folderFiles),
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'content-security-policy': DOWNLOAD_CSP,
        });
        await pipeline(fs.createReadStream(file), res);
        return undefined;
      }
      await saveBody(req, file);
      // 묶음의 작업 폴더 파일(folder/)은 새 작업의 기본 폴더에 푼다(work-folder.md 10절 2번). 임시 폴더는 data 폴더 안에 두고, 가져온 뒤 그 작업의
      // 폴더 자리로 옮겨 정한다. 저장소 종류와 상관없다(2절 17번, 15절 8번). 폴더 기능이 없는 코어면 읽지 않는다
      const folders = engine.workFolders;
      const folder: ImportFolder | undefined =
        folders
          ? {
              stage: () => folders.stageImport(),
              place: async (staged, work) => (await folders.placeImported(starts.places.outerId(slot, work), staged)).folder,
              discard: (staged) => folders.discardStaged(staged),
            }
          : undefined;
      // 받은 파일이 작업 묶음(zip)이면 그 안의 work.sqlite 를 이 임시 폴더 안에 풀어 가져온다(transfer.ts)
      const result = await importStorage(slot.storage, file, { check: url.searchParams.get('check') === '1', tmpDir: dir, ...(folder ? { folder } : {}) }).catch(rethrowTransfer);
      if (!result.checked) {
        // 새 참여자는 모든 저장소에 넣는다(032 2.4절 4번). 이 컴퓨터에 없는 플러그인은 저장소를 더할 때와 같이 받는다(032 2.4절 10번)
        if (result.participants.added.length) await starts.places.ensureParticipants(result.participants.added as ParticipantRow[]);
        if (opts.storages) void opts.storages.onOpened(slot).then(() => broadcast('storages', ''), () => undefined);
        // 전체 가져오기는 휴지통의 작업을 휴지통 밖의 작업으로 넣고 영구 삭제한 줄은 넣지 않는다(transfer.ts 의 importStorage). 메모리의 휴지통은 다음 요청에서 다시 읽는다(trash/marks.ts)
        engine.trashMarks.forget();
        broadcast('storages', '');
      }
      const placed = result.folder?.folders ? { folder: { ...result.folder, folders: result.folder.folders.map((f) => ({ ...f, work: starts.places.outerId(slot, f.work) })) } } : {};
      return json(res, 200, { ok: true, result: { ...result, works: result.works.map((w) => ({ ...w, id: starts.places.outerId(slot, w.id) })), ...placed } });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  /** 이어 하기 묶음을 다루는 데 필요한 코어의 것(host/handoff.ts). 작업 폴더가 없는 코어는 묶음을 다루지 않는다. */
  const handoffDeps = (): HandoffDeps => {
    const folders = engine.workFolders;
    if (!folders) throw new AicError('INVALID_STATE', 'This core does not use work folders, so it does not handle bundles for continuing on another computer', 'handoff_no_folders');
    return {
      places: starts.places,
      folders,
      ...(opts.storages ? { catalog: opts.storages } : {}),
      afterImport: async (slot, result) => {
        // 새 참여자는 모든 저장소에 넣고, 이 컴퓨터에 없는 플러그인은 받는다(전체 가져오기와 같다)
        if (result.participants.added.length) await starts.places.ensureParticipants(result.participants.added as ParticipantRow[]);
        if (opts.storages) void opts.storages.onOpened(slot).then(() => broadcast('storages', ''), () => undefined);
      },
    };
  };
  /** 화면이 올린 묶음을 두는 곳(data 폴더 안). 이름은 코어가 정한 표다. */
  const HANDOFF_UPLOAD = /^[0-9a-f]{32}$/;
  const uploadDir = () => path.join(handoffDeps().folders.data, 'handoff-uploads');
  /** 올린 지 6시간이 지난 묶음은 지운다(사람이 확인 단계에서 창을 닫은 것). */
  const sweepUploads = () => {
    const dir = uploadDir();
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const file = path.join(dir, name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 6 * 60 * 60 * 1000) fs.rmSync(file, { force: true });
      } catch {
        // 다음에 다시 본다
      }
    }
  };
  /** 요청이 가리키는 묶음 파일. 화면은 올린 표(token)를, aic import 는 이 컴퓨터의 경로(file)를 준다. */
  const handoffFile = (b: { token?: unknown; file?: unknown }): string => {
    if (typeof b.token === 'string') {
      if (!HANDOFF_UPLOAD.test(b.token)) throw new AicError('INVALID_INPUT', 'The upload token has the wrong shape');
      const file = path.join(uploadDir(), `${b.token}.zip`);
      if (!fs.existsSync(file)) throw new AicError('INVALID_STATE', 'The uploaded bundle is gone. Choose the file again', 'handoff_upload_gone');
      return file;
    }
    if (typeof b.file !== 'string' || !path.isAbsolute(b.file)) throw new AicError('INVALID_INPUT', 'Give the bundle as token or as the absolute path of a file on this computer');
    if (!fs.existsSync(b.file) || !fs.statSync(b.file).isFile()) throw new AicError('INVALID_INPUT', `The file to import does not exist: ${b.file}`, 'file_missing');
    return b.file;
  };

  /**
   * 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md). 사람 키와 이 컴퓨터의 연결로만 받는다(AI 키는 403). 비밀번호는 이 요청에만 쓰고 등록할 때 비밀
   * 파일에 둔다. 어느 응답에도 비밀번호와 접속 주소를 싣지 않는다.
   * - POST /api/handoff/upload: 화면이 묶음을 올린다(몸은 파일 그대로). data 폴더 안에 흘려 쓰고 표를 돌려준다. 빈 공간을 먼저 본다.
   * - POST /api/handoff/check {token|file, folder?, password?}: 확인 단계. 아무것도 바꾸지 않는다.
   * - POST /api/handoff/import {token|file, folder, password?}: 가져온다. 성공하면 올린 묶음을 지운다(실패하면 다시 할 수 있게 둔다).
   * - POST /api/handoff/cancel {token}: 올린 묶음을 지운다.
   */
  const handleHandoff = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    if (!localCaller(req, participant)) return localOnly(res);
    if (await isAi(participant)) return json(res, 403, { error: 'The person continues a work from another computer on the screen or with aic import' });
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    const deps = handoffDeps();
    if (url.pathname === '/api/handoff/upload') {
      sweepUploads();
      const dir = uploadDir();
      fs.mkdirSync(dir, { recursive: true });
      const length = Number(req.headers['content-length'] ?? 0);
      if (length > BUNDLE_MAX_BYTES) throw new AicError('RESOURCE_LIMIT', 'The bundle is over the limit of one bundle (256GB)', 'upload_too_large', undefined, { limitMb: BUNDLE_MAX_BYTES / 1024 / 1024 });
      if (length > 0) await needSpace(dir, length, 'Receiving the bundle').catch(rethrowTransfer);
      const token = randomBytes(16).toString('hex');
      const file = path.join(dir, `${token}.zip`);
      try {
        await saveBody(req, file, BUNDLE_MAX_BYTES, 'The bundle');
      } catch (e) {
        fs.rmSync(file, { force: true });
        throw e;
      }
      return json(res, 200, { ok: true, token, bytes: fs.statSync(file).size });
    }
    const b = (await body(req)) as { token?: unknown; file?: unknown; folder?: unknown; password?: unknown };
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    if (url.pathname === '/api/handoff/cancel') {
      if (typeof b.token === 'string' && HANDOFF_UPLOAD.test(b.token)) fs.rmSync(path.join(uploadDir(), `${b.token}.zip`), { force: true });
      return json(res, 200, { ok: true });
    }
    const file = handoffFile(b);
    const folder = text(b.folder);
    const password = text(b.password);
    if (url.pathname === '/api/handoff/check') {
      return json(res, 200, { ok: true, plan: await checkHandoff(deps, file, { ...(folder ? { folder } : {}), ...(password ? { password } : {}) }).catch(rethrowTransfer) });
    }
    if (url.pathname === '/api/handoff/import') {
      const result = await importHandoff(deps, file, { folder: folder ?? '', ...(password ? { password } : {}) }).catch(rethrowTransfer);
      if (typeof b.token === 'string') fs.rmSync(file, { force: true });
      broadcast('storages', '');
      return json(res, 200, { ok: true, result });
    }
    return json(res, 404, { error: 'not found' });
  };

  /**
   * 작업을 이어 하기 묶음으로 내보낸다(draft_work_handoff.md 3절). 사람 키와 이 컴퓨터의 연결로만 받는다. out 을 주면(aic export --handoff) 코어가 그 파일에
   * 바로 쓰고 결과를 JSON 으로 돌려주고, 빼면(화면) data 폴더 안의 임시 파일에 쓴 뒤 그 파일을 보내고 지운다. 넣은 파일 수와 뺀 수, 묶음에 든 DB 의
   * 호스트와 사용자 이름을 알린다(5절, 8절 C).
   */
  const handleHandoffExport = async (req: http.IncomingMessage, res: http.ServerResponse, documentId: string, participant: ParticipantId, out: string | null) => {
    if (!localCaller(req, participant)) return localOnly(res);
    if (await isAi(participant)) return json(res, 403, { error: 'The person exports a work on the screen or with aic export' });
    const deps = handoffDeps();
    if (out !== null) {
      if (!path.isAbsolute(out)) throw new AicError('INVALID_INPUT', 'Give the file to write as an absolute path');
      const r = await exportHandoffWork(deps, documentId, out).catch(rethrowTransfer);
      return json(res, 200, { ok: true, result: { ...r, storage: handoffStorageView(r.storage) } });
    }
    fs.mkdirSync(path.join(deps.folders.data, 'handoff-tmp'), { recursive: true });
    const dir = fs.mkdtempSync(path.join(deps.folders.data, 'handoff-tmp', 'out-'));
    const file = path.join(dir, 'handoff.zip');
    try {
      const r = await exportHandoffWork(deps, documentId, file).catch(rethrowTransfer);
      const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const view = handoffStorageView(r.storage);
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': String(fs.statSync(file).size),
        'content-disposition': attachmentHeader(`aic-${fileNamePart(r.title)}-handoff-${day}.zip`),
        'x-aic-title': encodeURIComponent(r.title),
        'x-aic-handoff-files': String(r.files),
        'x-aic-handoff-bytes': String(r.fileBytes),
        'x-aic-handoff-secret': String(r.skipped.secret),
        'x-aic-handoff-links': String(r.skipped.links),
        'x-aic-handoff-hidden-folders': String(r.skipped.hiddenFolders),
        'x-aic-handoff-names': String(r.skipped.names),
        'x-aic-handoff-folder': r.folder ? '1' : '0',
        'x-aic-handoff-storage': encodeURIComponent(JSON.stringify(view)),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'content-security-policy': DOWNLOAD_CSP,
      });
      await pipeline(fs.createReadStream(file), res);
      return undefined;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  /**
   * 전체 설정의 저장소 화면과 선택창(032 2.4절 6번, 7번). 목록 읽기는 키가 있으면 되고, 더하기와 빼기와 폴더 목록, 데이터베이스 목록은 사람
   * 키로만 받는다. 이 컴퓨터의 폴더와 데이터베이스를 고르는 일이기 때문이다. 접속 주소와 비밀번호는 받기만 하고 어느 응답에도 싣지 않는다.
   */
  const handleStorages = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    const human = !(await isAi(participant));
    const local = localCaller(req, participant);
    if (url.pathname === '/api/storages' && req.method === 'GET') {
      let views = await storageViews();
      // 원격 참여자에게는 작업 수도 들어올 수 있는 작업만 센다(cursor.md 13절 10번)
      if (listedParticipant(participant)) {
        const counted = [];
        for (const v of views) counted.push(v.documents === null ? v : { ...v, documents: (await enterable(participant, await starts.documentsIn(v.name).catch(() => []))).length });
        views = counted;
      }
      // AI 키에는 폴더의 전체 경로와 서버 DB 의 로그인을 싣지 않는다(032 2.4절 8번, 45.2절 5번). 원격 참여자에게도 싣지 않는다(draft_participant_cursor.md 2.3절)
      return json(res, 200, { ok: true, storages: human && local ? views : views.map(({ folder: _folder, login: _login, ...v }) => v), canAdd: opts.storages !== undefined && local });
    }
    const docs = /^\/api\/storages\/([^/]+)\/documents$/.exec(url.pathname);
    // 원격 참여자에게는 들어올 수 있는 작업만 싣는다(cursor.md 13절 10번)
    if (docs && req.method === 'GET') return json(res, 200, { ok: true, documents: await enterable(participant, await starts.documentsIn(decodeURIComponent(docs[1]))) });
    // 나머지(저장소 더하기, 바꾸기, 빼기, 시험, 폴더 열기, 저장소 사이 옮기기인 내보내기와 가져오기, 이 컴퓨터의 폴더 목록)는 이 컴퓨터의 참여자만 한다
    if (!local) return localOnly(res);
    if (!human) return json(res, 403, { error: 'The person chooses storages and folders on the screen' });
    const transfer = /^\/api\/storages\/([^/]+)\/(export|import)$/.exec(url.pathname);
    if (transfer) return handleTransfer(req, res, url, decodeURIComponent(transfer[1]), transfer[2] as 'export' | 'import');
    if (url.pathname === '/api/folders' && req.method === 'GET') {
      try {
        return json(res, 200, { ok: true, ...(await listFolders(url.searchParams.get('path'))) });
      } catch (e) {
        const why = e instanceof FolderListError ? { reason: e.reason, details: e.details } : {};
        return json(res, 200, { ok: false, error: 'INVALID_INPUT', ...why, summary: (e as Error).message });
      }
    }
    const catalog = opts.storages;
    if (!catalog) return json(res, 404, { error: 'This core does not add storages' });
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    const b = (await body(req)) as LoginInput & { folder?: unknown; dsn?: unknown; confirm?: unknown; confirmSync?: unknown };
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    // MySQL 과 SQL Server 의 로그인으로 데이터베이스 목록을 읽는다(032 45.2절 2번). 비밀번호는 이 요청에만 쓰고 남기지 않는다
    if (url.pathname === '/api/storages/databases') return json(res, 200, { ok: true, ...(await catalog.listDatabases(b)) });
    if (url.pathname === '/api/storages') {
      if (b.kind === 'sqlite') {
        const name = typeof b.name === 'string' && b.name.trim() ? { name: b.name } : {};
        return json(res, 200, { ok: true, storage: await catalog.addSqlite(text(b.folder), { ...name, confirmSync: b.confirmSync === true }) });
      }
      if (b.kind === 'postgres') return json(res, 200, { ok: true, storage: await catalog.addPostgres(text(b.name), text(b.dsn)) });
      if (b.kind === 'mysql' || b.kind === 'mssql') return json(res, 200, { ok: true, storage: await catalog.addLogin(b) });
      throw new AicError('INVALID_INPUT', 'kind is sqlite, postgres, mysql or mssql');
    }
    if (url.pathname === '/api/storages/test') return json(res, 200, await catalog.test(typeof b.dsn === 'string' && b.dsn ? { dsn: b.dsn } : { name: text(b.name) }));
    // 저장소의 폴더를 파일 관리자로 연다(032 35.5절). SQLite 저장소만이고, 연 것은 이 컴퓨터의 사람에게만 보인다
    const reveal = /^\/api\/storages\/([^/]+)\/open-folder$/.exec(url.pathname);
    if (reveal) {
      const folder = catalog.folderOf(decodeURIComponent(reveal[1]));
      if (!folder) throw new AicError('INVALID_INPUT', 'This storage is not a folder on this computer');
      if (!opts.openFolder) return json(res, 404, { error: 'This core does not open folders' });
      return json(res, 200, { ok: opts.openFolder(folder), folder });
    }
    const one = /^\/api\/storages\/([^/]+)\/(dsn|login|reopen|remove)$/.exec(url.pathname);
    if (!one) return json(res, 404, { error: 'not found' });
    const name = decodeURIComponent(one[1]);
    if (one[2] === 'dsn') return json(res, 200, { ok: true, storage: await catalog.changeDsn(name, text(b.dsn)) });
    if (one[2] === 'login') return json(res, 200, { ok: true, storage: await catalog.changeLogin(name, b) });
    if (one[2] === 'reopen') return json(res, 200, { ok: true, storage: await catalog.reopen(name) });
    return json(res, 200, { ok: true, ...(await catalog.remove(name, b.confirm === true)) });
  };

  /**
   * 시작할 작업(032 2.4절 5번). 화면은 열린 것을 읽고, 사람은 [새 작업] 으로 열고 선택창에서 고르거나 취소한다. 열기와 고르기와 취소는 사람
   * 키로만 받는다. AI 는 MCP 의 create_document 로 열기만 한다.
   */
  const handleStarts = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    if (url.pathname === '/api/starts/current' && req.method === 'GET') {
      return json(res, 200, { ok: true, start: startFor(starts.current(), localCaller(req, participant)), plugins: engine.availablePlugins().map((p) => ({ package: p.package, title: p.title, version: p.version })) });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    if (await isAi(participant)) return json(res, 403, { error: 'The person chooses the storage and the work name in the dialog on the screen' });
    const b = (await body(req)) as { title?: unknown; plugin?: unknown; storage?: unknown; document?: unknown };
    const opt = (v: unknown, what: string) => {
      if (v !== undefined && typeof v !== 'string') throw new AicError('INVALID_INPUT', `${what} is text`);
      return v as string | undefined;
    };
    // 새 작업은 원격 참여자도 연다(draft_participant_cursor.md 2.3절 3번). 작업 폴더가 꼭 있어야 하는 작업이면 코어가 정한 이 컴퓨터의 폴더는 원격에게 싣지 않는다
    const local = localCaller(req, participant);
    if (url.pathname === '/api/starts') return json(res, 200, { ok: true, start: startFor(await starts.open({ participant, tool: { name: 'host' } }, { title: opt(b.title, 'title') ?? '', fromScreen: true }), local) });
    const m = /^\/api\/starts\/([^/]+)\/(choose|cancel)$/.exec(url.pathname);
    if (!m) return json(res, 404, { error: 'not found' });
    const id = decodeURIComponent(m[1]);
    if (m[2] === 'cancel') return json(res, 200, { ok: true, start: startFor(starts.cancel(id), local) });
    const plugin = opt(b.plugin, 'plugin');
    const document = opt(b.document, 'document');
    return json(res, 200, {
      ok: true,
      // 고른 참여자도 건넨다. 원격 참여자가 들어오지 못하는 작업은 이어서 하지 않는다(cursor.md 13절 10번)
      start: startFor(await starts.choose(id, { storage: opt(b.storage, 'storage'), title: opt(b.title, 'title'), ...(document !== undefined ? { document } : {}), ...(plugin ? { plugin } : {}) }, participant), local),
    });
  };

  /** 작업에 매이지 않는 알림 연결. 시작할 작업이 열리거나 닫히면(start), 저장소 목록이 바뀌면(storages), AI 의 팁이 바뀌면(tips) 알린다. */
  const handleGlobalEvents = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    const human = !(await isAi(participant).catch(() => true));
    if (req.socket.destroyed) return undefined;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...(human ? { 'x-aic-screen': screenHash() } : {}) });
    res.write(': connected\n\n');
    globalListeners.add(res);
    keepStream(participant, res);
    if (human) screens.add(res);
    // aic bridge 의 지켜보기 연결. 이것이 살아 있는 동안 그 대화를 깨울 수 있다
    const watcher = watcherOf(req, url, participant);
    const { chat, inbox } = watcher;
    keepWindow(watcher, res);
    if (!human && inbox) {
      const mine = bridgeGlobals.get(chat!) ?? new Set<http.ServerResponse>();
      bridgeGlobals.set(chat!, mine.add(res));
      const ended = bridges.open(chat!, null);
      res.on('close', () => {
        mine.delete(res);
        if (mine.size === 0 && bridgeGlobals.get(chat!) === mine) bridgeGlobals.delete(chat!);
        ended();
      });
    }
    // Codex 의 watcher 가 휴대폰의 요청을 기다리는 연결
    if (!human && watcher.thread && watcher.turn) {
      const { thread } = watcher;
      const mine = codexGlobals.get(thread) ?? new Set<http.ServerResponse>();
      codexGlobals.set(thread, mine.add(res));
      res.on('close', () => {
        mine.delete(res);
        if (mine.size === 0 && codexGlobals.get(thread) === mine) codexGlobals.delete(thread);
      });
    }
    req.on('close', () => {
      globalListeners.delete(res);
      screens.delete(res);
    });
    return undefined;
  };

  /**
   * 처음 화면이 읽는 것(032 35절): 작업 목록(종류와 마지막으로 고친 때), 새 작업의 종류(자주 쓰는 차례), AI 가 연결했는지. 작업의 종류는 편집
   * 인스턴스의 플러그인이고, 마지막으로 고친 때가 같으면 다시 읽지 않는다. 폴더 경로와 키는 싣지 않는다.
   */
  const kindCache = new Map<string, { changedAt: string | null; plugin: string | null }>();
  const readHome = async (participant: ParticipantId, local: boolean) => {
    // 사람의 화면에는 SQLite 저장소의 폴더 경로를 싣는다. 작업물이 이 컴퓨터의 어디에 있는지 사람이 알아야 하기 때문이다(032 35.5절).
    // AI 키와 원격 참여자에게는 싣지 않는다(032 2.4절 8번, draft_participant_cursor.md 2.3절)
    const human = !(await isAi(participant).catch(() => true));
    // 휴지통(trash/trash.ts). 작업 목록 아래의 접힌 칸이고 이 컴퓨터의 사람 화면에만 싣는다. 읽은 김에 메모리의 휴지통도 DB 에 맞춘다(같은 DB 를
    // 쓰는 다른 컴퓨터가 옮기거나 영구 삭제한 것을 알게 된다). 저장소의 작업 수에서 뺄 수(휴지통의 작업과 영구 삭제한 작업)도 이것으로 정한다.
    // 영구 삭제한 작업은 칸에 싣지 않는다
    const trash: Array<{ id: string; title: string; storage: string; createdAt: string; deletedAt: string; plugin: string | null; archiveOf?: string }> = [];
    const trashed = new Map<string, number>();
    for (const slot of starts.places.list()) {
      if (!slot.storage) continue;
      const version = engine.trashMarks.version();
      const rows = await starts.places.removedIn(slot.name).catch(() => null);
      if (!rows) continue;
      engine.trashMarks.note(slot.name, rows, version);
      trashed.set(slot.name, rows.length);
      if (!(human && local)) continue;
      for (const d of rows) {
        if (d.purgedAt) continue;
        trash.push({ id: d.id, title: d.title, storage: slot.name, createdAt: d.createdAt, deletedAt: d.deletedAt ?? '', plugin: kindCache.get(d.id)?.plugin ?? null, ...(d.archiveOf ? { archiveOf: d.archiveOf } : {}) });
      }
    }
    const storages = (await storageViews(trashed)).map((v) => ({ name: v.name, kind: v.kind, isDefault: v.isDefault, open: v.open, ...(human && local ? { folder: v.folder } : {}) }));
    const documents: Array<{ id: string; title: string; storage: string; createdAt: string; changedAt: string | null; plugin: string | null; importedAt?: string; archiveOf?: string }> = [];
    for (const s of storages) {
      if (!s.open) continue;
      for (const d of await starts.places.documentsIn(s.name).catch(() => [])) {
        // 원격 참여자에게는 들어올 수 있는 작업만 보인다(cursor.md 13절 10번). 보관 작업은 원래 작업의 목록을 따른다
        if (!(await engine.mayEnter(d.id, participant))) continue;
        let kind = kindCache.get(d.id);
        if (!kind || kind.changedAt !== d.changedAt) {
          // 원격 참여자는 처음 보는 작업에 갈래가 없다(032 47절 8번 가). 읽지 못한 종류는 기억하지 않고 다음에 다시 읽는다
          await engine.joinWork(d.id, participant).catch(() => undefined);
          const r = await reads.readInstances({ documentId: d.id, participant, tool: { name: 'host' } }).catch(() => null);
          const editing = r?.editing as { package?: string } | null | undefined;
          const first = r?.instances[0] as { package?: string } | undefined;
          kind = { changedAt: d.changedAt, plugin: editing?.package ?? first?.package ?? null };
          if (r) kindCache.set(d.id, kind);
        }
        // 파일에서 가져온 작업은 줄에 작은 표시를 단다(가져온 때)
        // 보관 작업은 원래 작업 아래에 접혀 나온다(032 43.3절 3번). 화면이 archiveOf 로 묶는다
        documents.push({ id: d.id, title: d.title, storage: s.name, createdAt: d.createdAt, changedAt: d.changedAt, plugin: kind.plugin, ...(d.importedAt ? { importedAt: d.importedAt } : {}), ...(d.archiveOf ? { archiveOf: d.archiveOf } : {}) });
      }
    }
    // 자주 쓰는 종류가 앞에 온다. 그 종류의 작업 수, 그다음 가장 최근에 고친 때, 그다음 이름 차례다
    const used = new Map<string, { count: number; last: string }>();
    for (const d of documents) {
      if (!d.plugin) continue;
      const u = used.get(d.plugin) ?? { count: 0, last: '' };
      u.count += 1;
      const at = d.changedAt ?? d.createdAt;
      if (at > u.last) u.last = at;
      used.set(d.plugin, u);
    }
    const kinds = engine
      .availablePlugins()
      // icon 은 대표 아이콘의 경로(036 16절, ui/<파일>.svg)다. 화면이 /plugin/<package>/<icon> 을 img 로 보인다. 없으면 이름의 첫 글자를 보인다
      .map((p) => ({ package: p.package, title: p.title, version: p.version, icon: (p as { icon?: string }).icon ?? null, used: used.get(p.package)?.count ?? 0, lastUsedAt: used.get(p.package)?.last || null }))
      .sort((a, b) => b.used - a.used || (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.title.localeCompare(b.title, 'ko'));
    return {
      ok: true,
      documents,
      // 휴지통의 작업(옮긴 때가 앞선 것이 앞). 이 컴퓨터의 사람 화면에만 있다. 원격 화면과 AI 키에는 칸이 없다
      ...(human && local ? { trash } : {}),
      plugins: kinds,
      storages,
      ai: { since: aiConnection.since, connectedAt: aiConnection.at },
      // 이 컴퓨터의 참여자인가(draft_participant_cursor.md 2.3절). false 면 화면이 이 컴퓨터의 경로, 폴더, 저장소, 플러그인 설치에 닿는 버튼과 칸을
      // 숨긴다. 숨기는 것은 보호가 아니고, 같은 요청은 코어가 local_only 로 거절한다. 작업 폴더와 폴더 열기, 코어 끄기도 원격에게는 없다고 알린다
      local,
      // 이 코어의 aicommunicator 버전(전체 설정의 제목 아래 한 줄). 소스로 켠 코어는 null 이다. 원격 화면에도 싣는다
      version: opts.version ?? null,
      features: {
        workExport: true,
        stop: opts.requestStop !== undefined && local,
        openFolder: opts.openFolder !== undefined && local,
        workFolder: engine.workFolders !== null && local,
        pickFolder: opts.pickFolder !== undefined && local,
      },
    };
  };

  /**
   * 작업 하나 내보내기(032 35절, aic export <작업 id>, 화면의 작업 내보내기). 사람 키로만 받는다. 임시 폴더의 새 SQLite 파일에 그 작업과
   * 결과물을 옮기고 확인한 뒤 그 파일을 보내고 지운다. 가져오기는 전체 가져오기(/api/storages/<이름>/import)와 같다.
   * bundle 이면(?bundle=1, 화면과 aic export --out <이름>.zip) 그 파일과 안내 파일과 결과물 파일을 담은 zip 묶음을 보낸다(rawdev
   * 2026-11-25). 묻지 않으면 지금처럼 SQLite 파일이다. 옛 aic 명령이 그대로 받는다. 묶음에 ?folder=1 이면(화면에서 고름, aic export --folder-files)
   * 작업 폴더의 파일을 folder/ 에 넣는다(work-folder.md 10절 1번). SQLite 파일 하나에는 폴더의 파일이 들지 않고 그 수를 x-aic-folder-left 로 알린다.
   */
  const handleWorkExport = async (res: http.ServerResponse, documentId: string, bundle: boolean, originals: boolean, withArchive = false, participant?: ParticipantId, withFolder = false) => {
    const { slot, inner } = starts.places.route(documentId);
    // 원래 작업과 함께 그 보관 작업을 담는다(032 43.3절 4번, 묶음만). 같은 저장소의 보관 작업만 한 파일에 담고, 다른 저장소면 담지 않고 알린다
    let archive: 'none' | 'included' | 'other_storage' = 'none';
    const also: string[] = [];
    if (bundle && withArchive) {
      const found = await archives.archiveOf(documentId);
      if (found) {
        const at = starts.places.route(found.id);
        if (at.slot === slot) {
          also.push(at.inner);
          archive = 'included';
        } else archive = 'other_storage';
      }
    }
    // 묶음 안의 작업 id(저장소 안의 id)를 코어 밖 id 로. 이 작업과 함께 담는 보관 작업만이다
    const outerOf = (doc: string) => (doc === inner || also.includes(doc) ? starts.places.outerId(slot, doc) : null);
    // 작업 폴더에 쓴 결과 파일(work-folder.md 9절 3번)은 내려받기와 같이 폴더의 파일이나 기록으로 다시 만든 파일을 묶음의 outputs/ 에 넣는다. 함께 담는
    // 보관 작업의 것도 넣는다(보관 작업은 원래 작업의 폴더를 쓴다, work-folder.md 12절)
    const folderOutput: FolderOutputOpener = (doc, id) => {
      const outer = outerOf(doc);
      if (!outer || !participant) return null;
      return async () => {
        const f = await concepts.outputFile({ documentId: outer, participant, tool: { name: 'host' } }, id);
        if (!f) throw new AicError('TARGET_NOT_FOUND', `Output ${id} could not be read, so the bundle was not made`);
        return Buffer.isBuffer(f.body) ? Readable.from([f.body]) : f.body;
      };
    };
    // 작업 폴더의 파일(?folder=1, work-folder.md 10절 1번). 그 작업의 이 컴퓨터의 폴더에서 기록과 견주어 같은 파일만 넣는다. 읽는 사이 바뀌면 묶음을
    // 만들지 않는다. 견주기는 띠의 어긋남을 바꾸지 않는다(내보내기는 지켜보는 일이 아니다)
    const folders = engine.workFolders;
    const folderFiles: FolderFileOpener | undefined =
      withFolder && folders
        ? async (rec) => {
            const outer = outerOf(rec.document);
            if (!outer) return null;
            try {
              const set = await folders.folderOf(outer);
              if (!set) return null;
              const real = await folders.realFolder(set);
              const w = { kind: rec.kind, id: rec.id, fileName: path.posix.basename(rec.path), path: rec.path, digest: rec.digest, bytes: rec.bytes, commit: null };
              const found = await folders.check(outer, real, w, false);
              if (found.state !== 'ok') return null;
              return async () => verifiedStream(found.file, rec.digest, rec.path);
            } catch (e) {
              if (e instanceof AicError) return null;
              throw e;
            }
          }
        : undefined;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-transfer-'));
    const file = path.join(dir, bundle ? 'work.zip' : 'work.sqlite');
    try {
      const r: ExportWorkResult & Partial<Pick<ExportBundleResult, 'outputs' | 'skipped' | 'tooLarge' | 'reduced' | 'originals' | 'folder'>> = bundle
        ? await exportWorkBundle(slot.storage!, inner, file, { tmpDir: dir, originals, also, folderOutput, ...(folderFiles ? { folderFiles } : {}) }).catch(rethrowTransfer)
        : await exportWork(slot.storage!, inner, file).catch(rethrowTransfer);
      const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const fileName = `aic-${fileNamePart(r.title)}-${day}.${bundle ? 'zip' : 'sqlite'}`;
      const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
      res.writeHead(200, {
        'content-type': bundle ? 'application/zip' : 'application/vnd.sqlite3',
        'content-length': String(fs.statSync(file).size),
        'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'x-aic-works': String(1 + also.length),
        'x-aic-archive': archive,
        'x-aic-title': encodeURIComponent(r.title),
        'x-aic-blobs': String(r.blobs),
        'x-aic-missing': String(r.missing.length),
        // 묶음의 outputs/ 에 넣은 결과물 파일과 내용이 없어 넣지 못한 결과물의 수
        ...(r.outputs ? { 'x-aic-outputs': String(r.outputs.length), 'x-aic-skipped': String(r.skipped ?? 0) } : {}),
        // 큰 파일의 원본(rawdev 2026-11-25). 넣은 수와 원본이 있는데 넣지 않은 수(SQLite 파일 하나로 내보내면 늘 넣지 않는다), 줄인 그림을 합친
        // 결과물 파일 수, 합친 크기가 한도를 넘어 넣지 못한 결과물 수
        'x-aic-originals': String(r.originals?.included ?? 0),
        'x-aic-originals-left': String(r.originals ? r.originals.left : r.largeOriginals.files),
        // 줄은 원본이 있다고 하는데 이 저장소에 원본이 없어 담지 못한 큰 파일의 수(원본 없이 옮긴 저장소). 담기를 골랐든 아니든 싣는다
        'x-aic-originals-missing': String(r.largeOriginalsMissing),
        ...(r.outputs ? { 'x-aic-reduced': String(r.reduced ?? 0), 'x-aic-too-large': String(r.tooLarge ?? 0) } : {}),
        // 작업 폴더의 파일(work-folder.md 10절). 묶음의 folder/ 에 넣은 수와 넣기로 했지만 폴더에 없거나 달라 넣지 못한 수, 넣지 않은 수(SQLite 파일
        // 하나로 내보내면 늘 넣지 않는다)
        ...(r.folder ? { 'x-aic-folder': String(r.folder.included), 'x-aic-folder-skipped': String(r.folder.skipped) } : {}),
        'x-aic-folder-left': String(r.folderFiles),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'content-security-policy': DOWNLOAD_CSP,
      });
      await pipeline(fs.createReadStream(file), res);
      return undefined;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  /**
   * 작업의 파일(rawdev 2026-11-25 "2번으로 하자", "그림뿐만 아니라 모든 파일에 대해서 가능해야해", "뺄때 삭제를 물어봐"). 모두 사람 키로만
   * 받고 AI 키는 403 이다. AI 는 파일을 직접 읽지 않고 플러그인이 보이는 것으로 읽는다.
   * - POST .../files?name=<이름>&instance=<인스턴스>: 몸(바이트)을 임시 파일에 흘려 쓰고(한도 fileLimits.maxBytes) 받는다. 같은 바이트면 있던
   *   파일이다. instance 는 파일을 더한 화면이고, 10MB 를 넘는 파일은 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>/)에 쓴다. 빼면
   *   aic-files/ 다(work-folder.md 12절 33번).
   * - GET .../files: 목록. 파일마다 쓰이는지(inUse)와 화면이 지울지 물을지(ask)를 싣는다.
   * - GET .../files/<파일>: 원본(없으면 그림의 줄인 그림). ?reduced=1 이면 줄인 모양(없으면 작은 원본, 글은 UTF-8)이다.
   * - GET .../files/<파일>/card: 그림이 아닌 파일을 화면에 보일 카드(SVG). 저장하지 않는다.
   * - GET .../files/<파일>/download?instance=<인스턴스>&name=<이름>: 화면의 downloadFile(rawdev 2026-12-01). 그 화면의 record 가 가리키는
   *   파일의 원본을 그대로 흘려 준다. 거절은 JSON(ok: false)이다. 출력 기록에는 남기지 않는다.
   * - POST .../files/<파일>/remove: 쓰이지 않는 큰 파일의 원본을 완전히 지운다. keep 은 남기기로 한다.
   */
  const handleFiles = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId, documentId: string, id: string | null, action: 'card' | 'remove' | 'keep' | 'download' | null) => {
    if (await isAi(participant)) return json(res, 403, { error: 'The person handles the work\'s files on the screen. The AI reads them through what the plugin shows' });
    const fctx: RequestContext = { documentId, participant, tool: { name: 'host' } };
    if (!id) {
      if (req.method === 'GET') return json(res, 200, { ok: true, files: await workFiles.list(fctx) });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET, POST' });
      // 올린 파일은 코어가 정한 임시 파일에만 쓴다. 이름은 보이기만 하고 경로로 쓰지 않는다
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-file-'));
      try {
        const file = path.join(dir, 'upload.bin');
        await saveBody(req, file, engine.fileLimits.maxBytes, 'The uploaded file');
        const r = await workFiles.add(fctx, file, url.searchParams.get('name'), url.searchParams.get('instance') || null);
        // 같은 바이트를 다시 올려 원본을 되살렸을 수도 있으므로 있던 파일이어도 알린다
        engine.onNotice(documentId, 'file', r.file.id);
        return json(res, 200, { ok: true, ...r });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (action === 'remove' || action === 'keep') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      const r = action === 'remove' ? await workFiles.remove(fctx, id) : await workFiles.keep(fctx, id);
      engine.onNotice(documentId, 'file', id);
      return json(res, 200, { ok: true, ...r });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'GET' });
    if (action === 'download') {
      // 그 화면의 record 가 가리키는지는 코어가 본다(WorkFiles.download). 거절(AicError)은 위에서 ok: false 의 JSON 으로 답한다
      const d = await workFiles.download(fctx, id, url.searchParams.get('instance') || null, url.searchParams.get('name'));
      res.writeHead(200, {
        // 무엇이든 내려받기만 하고 브라우저가 열지 않는다. 파일의 형식은 x-aic-media-type 으로 따로 알린다
        'content-type': 'application/octet-stream',
        'content-length': String(d.bytes),
        'content-disposition': attachmentHeader(d.fileName),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'content-security-policy': DOWNLOAD_CSP,
        'x-aic-file-name': encodeURIComponent(d.fileName),
        'x-aic-media-type': dataMediaType(d.row.mediaType),
      });
      if (Buffer.isBuffer(d.body)) res.end(d.body);
      else await pipeline(d.body, res);
      return undefined;
    }
    const notFound = (e: unknown) => {
      if (e instanceof AicError) return null;
      throw e;
    };
    if (action === 'card') {
      const svg = await workFiles.card(fctx, id).catch(notFound);
      if (!svg) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-security-policy': IMAGE_CSP });
      res.end(svg);
      return undefined;
    }
    // 작업 폴더의 파일이 어긋났거나(folder_*) 비밀 파일이면(secret_file) 까닭을 JSON 으로 답한다. 화면이 그 글을 보이고 위쪽 띠를 다시 읽는다
    const content = await workFiles.content(fctx, id, url.searchParams.get('reduced') === '1').catch((e: unknown) => {
      if (e instanceof AicError && (e.reason === 'secret_file' || e.reason?.startsWith('folder_'))) return e;
      return notFound(e);
    });
    if (content instanceof AicError) {
      const e = localCaller(req, participant) ? content : (forRemote(content) as AicError);
      return json(res, e.reason === 'secret_file' ? 403 : 409, { ok: false, error: e.code, reason: e.reason, summary: e.message, ...(e.details !== undefined ? { details: e.details } : {}) });
    }
    if (!content) return json(res, 404, { error: 'not found' });
    const r = content.row;
    const ascii = r.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
    res.writeHead(200, {
      // 가져온 파일의 줄은 무엇이든 들 수 있으므로 data: 주소와 같은 검사를 지난 형식만 머리에 쓴다
      'content-type': dataMediaType(content.mediaType),
      'content-length': String(content.bytes),
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(r.fileName)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-security-policy': DOWNLOAD_CSP,
      'x-aic-kind': r.kind,
      'x-aic-large': r.large ? '1' : '0',
      'x-aic-reduced': content.reduced ?? '',
      'x-aic-original-removed': content.originalAbsent ? '1' : '0',
      ...(r.width !== null && r.height !== null ? { 'x-aic-width': String(r.width), 'x-aic-height': String(r.height) } : {}),
    });
    if (Buffer.isBuffer(content.body)) res.end(content.body);
    else await pipeline(content.body, res);
    return undefined;
  };

  /**
   * 키를 거둔 참여자의 연결을 끊는다(032 47절 4번). 알림 연결을 닫고 MCP 세션을 닫는다. 닫힌 세션의 대화가 쥔 커서는 빈 상태가 된다.
   * 거둔 키의 다음 요청은 키 확인에서 거절되므로(Auth.identify 는 요청마다 읽는다) 이것은 열려 있던 연결만 다룬다.
   */
  const cutConnections = async (id: ParticipantId) => {
    for (const r of streams.get(id) ?? []) r.end();
    streams.delete(id);
    for (const s of [...sessions.values()]) if (s.participant === id) await s.transport.close().catch(() => undefined);
  };
  /**
   * 참여자 화면(032 47절 4번). 목록, 더하기({ kind, name }), 새 키(/<id>/key), 빼기(/<id>/remove)다. 이 컴퓨터의 사람(human-1)이 이 컴퓨터에서
   * 보낸 요청만 받는다(participantsRefusal). 키는 더하기와 새 키의 응답에 한 번만 싣고 파일과 기록에 쓰지 않는다. 저장하는 것은 해시뿐이다.
   */
  const handleParticipants = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    // 원격 참여자(원격 키, 다른 컴퓨터의 연결)는 local_only 다(draft_participant_cursor.md 2.3절). 이 컴퓨터의 AI 키와 다른 Host 는 아래에서 거절한다
    if (!localCaller(req, participant)) return localOnly(res);
    const refused = participantsRefusal(participant, req.socket.remoteAddress, { origin: req.headers.origin, host: req.headers.host }, port);
    if (refused) return json(res, 403, { error: refused });
    if (url.pathname === '/api/participants' && req.method === 'GET') {
      // 원격 참여자의 줄에 들어올 수 있는 작업 수(works)를 싣는다(cursor.md 13절 10번). 설정의 참여자 줄이 "작업 2개" 로 보인다
      const counts = await engine.workAccess.counts().catch(() => new Map<ParticipantId, number>());
      return json(res, 200, { ok: true, participants: participants.list().map((p) => (listedParticipant(p.id) ? { ...p, works: counts.get(p.id) ?? 0 } : p)) });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    const viewOf = (id: ParticipantId) => participants.list().find((p) => p.id === id) ?? null;
    try {
      if (url.pathname === '/api/participants') {
        const b = (await body(req)) as { kind?: unknown; name?: unknown };
        const added = await participants.add(b.kind, b.name);
        return json(res, 200, { ok: true, participant: added.participant, key: added.key });
      }
      const one = /^\/api\/participants\/([^/]+)\/(key|remove)$/.exec(url.pathname);
      if (!one) return json(res, 404, { error: 'not found' });
      const id = decodeURIComponent(one[1]);
      if (one[2] === 'key') {
        const key = await participants.newKey(id);
        // 옛 키로 연 연결은 끊는다. 같은 참여자라 쥔 커서는 그대로이고, 새 키로 15초 안에 화면을 다시 열면 놓이지 않는다
        await cutConnections(id);
        return json(res, 200, { ok: true, participant: viewOf(id), key });
      }
      await participants.remove(id);
      // 화면(알림 연결)을 닫으면 붙어 있는 표시가 지워지고, 그 사람이 쥔 커서는 15초 뒤 빈 상태가 된다(draft_participant_cursor.md 3.5절).
      // 그 참여자의 요청과 대화 기록은 곧바로 지우고, AI 가 쥔 커서는 세션이 닫힌 것처럼 곧바로 빈 상태가 된다
      await cutConnections(id);
      engine.presence.dropParticipant(id);
      engine.cursors.dropParticipant(id);
      return json(res, 200, { ok: true, participant: viewOf(id) });
    } catch (e) {
      if (e instanceof ParticipantError) return json(res, 200, { ok: false, error: e.code, summary: e.message });
      throw e;
    }
  };

  /**
   * 원격 참여자를 작업의 목록에서 뺐다(cursor.md 13절 10번). 그 참여자가 이 작업에 연 알림 연결과 이 작업에 요청한 MCP 대화를 곧바로 닫고, 이 작업의
   * 붙어 있는 표시와 커서의 대화를 지운다. 다른 작업의 연결은 그대로 둔다. 같은 DB 를 쓰는 다른 코어의 연결은 그 코어의 다음 요청이 거절한다.
   */
  const cutWork = async (documentId: string, id: ParticipantId) => {
    const open = listeners.get(documentId);
    for (const r of streams.get(id) ?? []) if (open?.has(r)) r.end();
    const touched = new Set(engine.cursors.sessionsOf(documentId, id));
    for (const [sid, s] of [...sessions.entries()]) {
      if (s.participant === id && (touched.has(sid) || s.chat?.work === documentId)) await s.transport.close().catch(() => undefined);
    }
    engine.presence.dropParticipant(id, documentId);
    engine.cursors.dropParticipant(id, documentId);
  };
  /** 작업의 목록(GET, POST /api/documents/<id>/participants). 위의 handleApi 의 설명을 본다. */
  const handleWorkAccess = async (req: http.IncomingMessage, res: http.ServerResponse, documentId: string, participant: ParticipantId) => {
    if (!localCaller(req, participant)) return localOnly(res);
    const refused = participantsRefusal(participant, req.socket.remoteAddress, { origin: req.headers.origin, host: req.headers.host }, port);
    if (refused) return json(res, 403, { error: refused });
    const remote = () => participants.list().filter((p) => listedParticipant(p.id) && p.active);
    if (req.method === 'GET') {
      const found = await engine.workAccess.read(documentId);
      if (!found) throw new AicError('TARGET_NOT_FOUND', `Work ${documentId} does not exist`);
      const on = new Set(found.participants);
      return json(res, 200, { ok: true, document: documentId, owner: found.owner, participants: remote().map((p) => ({ id: p.id, kind: p.kind, name: p.name, allowed: on.has(p.id) })) });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
    const b = (await body(req)) as { participant?: unknown; allowed?: unknown };
    if (typeof b.participant !== 'string' || typeof b.allowed !== 'boolean') throw new AicError('INVALID_INPUT', 'participant is a remote participant id and allowed is true or false');
    const target = remote().find((p) => p.id === b.participant);
    // 기본 참여자(human-1, ai-1)는 늘 들어오므로 목록에 넣지 않는다. 뺀 원격 참여자는 켜지 않는다(새로 더하면 다른 번호다)
    if (!target) throw new AicError('INVALID_INPUT', `${b.participant} is not a remote participant of this core. human-1 and ai-1 always enter every work`);
    const set = await engine.workAccess.set(documentId, target.id, b.allowed);
    if (!set) throw new AicError('TARGET_NOT_FOUND', `Work ${documentId} does not exist`);
    // 끄면 그 작업과 그 작업의 보관 작업에 연 연결을 닫는다(보관 작업은 원래 작업의 목록을 따른다)
    if (!b.allowed) {
      await cutWork(set.owner, target.id);
      const archive = await archives.archiveOf(set.owner).catch(() => null);
      if (archive) await cutWork(archive.id, target.id);
      if (documentId !== set.owner && documentId !== archive?.id) await cutWork(documentId, target.id);
    }
    return json(res, 200, { ok: true, document: documentId, owner: set.owner, changed: set.changed, participant: { id: target.id, kind: target.kind, name: target.name, allowed: b.allowed } });
  };

  const handleApi = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, participant: ParticipantId) => {
    if (url.pathname === '/api/participants' || url.pathname.startsWith('/api/participants/')) return handleParticipants(req, res, url, participant);
    if (url.pathname === '/api/capabilities') {
      // 작업과 인스턴스를 주면 그 화면이 쓸 수 있는 개념 화면 선택과 출력 형식을 더한다(032 30절)
      // 플러그인 화면이 따를 수 있게 호스트 화면의 언어를 함께 싣는다(rawdev 2026-11-25 "넣기")
      const doc = url.searchParams.get('document');
      const language = languages.language;
      if (!doc) return json(res, 200, { ...CAPABILITIES, language });
      // 목록에 없는 원격 참여자와 휴지통의 작업이면 /api/documents/<id>/ 와 같이 거절한다(cursor.md 13절 10번, trash/trash.ts)
      await engine.enterWork(doc, participant);
      const cctx: RequestContext = { documentId: doc, participant, tool: { name: 'host' } };
      return json(res, 200, { ...CAPABILITIES, ...(await concepts.capabilities(cctx, url.searchParams.get('instance'))), language });
    }
    // local 은 이 컴퓨터의 참여자인가다(draft_participant_cursor.md 2.3절). 화면은 /api/home 의 같은 값으로 버튼을 숨긴다
    if (url.pathname === '/api/whoami') {
      const row = await engine.storage.participant(participant);
      return json(res, 200, row ? { ...row, local: localCaller(req, participant) } : row);
    }
    // 화면의 언어와 커서를 바로 넘기는 설정(settings.json). 읽기는 키가 있으면 되고, 바꾸기는 사람 키로만 받는다. 바꾸면 열린 화면들에 settings 알림을 보낸다
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      const { language, chosen } = languages.current();
      return json(res, 200, { ok: true, language, chosen, languages: [...LANGUAGES], cursorToAi: cursorSetting.toAi });
    }
    // 커서를 바로 넘기는 설정(cursor.md 6절 8번). 이 컴퓨터의 사람만 바꾼다. 화면은 settings 알림을 받고 설정을 다시 읽는다. 언어가 그대로면 화면을
    // 다시 열지 않는다
    if (url.pathname === '/api/settings/cursor') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person chooses whether the cursor passes to the AI, in the settings on the AIC screen', 'person_only');
      if (!localCaller(req, participant)) return localOnly(res);
      const b = (await body(req)) as { toAi?: unknown };
      if (typeof b.toAi !== 'boolean') return json(res, 400, { ok: false, error: 'INVALID_INPUT', summary: 'toAi is true or false' });
      cursorSetting.set(b.toAi);
      if (b.toAi) engine.passWaitingCursors();
      broadcast('settings', 'cursor');
      return json(res, 200, { ok: true, cursorToAi: b.toAi });
    }
    // AI 앱의 새 대화 열기(new-chat.md). 이 컴퓨터의 앱을 찾고 여는 일이라 이 컴퓨터의 사람만 부른다
    if (url.pathname === '/api/launch' || url.pathname.startsWith('/api/launch/')) {
      if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person opens AI apps from AIC', 'person_only');
      if (!localCaller(req, participant)) return localOnly(res);
      const r = await launch.handle(req.method ?? 'GET', url.pathname.slice('/api/launch'.length), () => body(req));
      return r ? json(res, r.status, r.body) : json(res, 404, { error: 'not found' });
    }
    // 사람이 저장한 토론 팀(protocol 의 TalkTeamsRead). 이 컴퓨터의 사람의 글이라 이 컴퓨터의 사람만 읽고 바꾼다
    if (url.pathname === '/api/talk-teams') {
      if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person reads and changes the saved discussion teams, on the AIC screen', 'person_only');
      if (!localCaller(req, participant)) return localOnly(res);
      if (req.method === 'POST') {
        const b = (await body(req)) as { action?: unknown; team?: unknown; name?: unknown } | null;
        if (b?.action === 'save') teams.save(b.team);
        else if (b?.action === 'remove' && typeof b.name === 'string') teams.remove(b.name);
        else throw new AicError('INVALID_INPUT', 'The request is { action: "save", team } or { action: "remove", name }');
      } else if (req.method !== 'GET') return json(res, 405, { error: 'GET or POST' });
      return json(res, 200, { ok: true, ...teams.view() });
    }
    if (url.pathname === '/api/settings/language') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      if (await isAi(participant)) return json(res, 403, { error: 'The person chooses the screen language on the screen' });
      const b = (await body(req)) as { language?: unknown };
      if (!isLanguage(b.language)) return json(res, 400, { ok: false, error: 'INVALID_INPUT', summary: `language is one of ${LANGUAGES.join(', ')}` });
      languages.set(b.language);
      broadcast('settings', b.language);
      return json(res, 200, { ok: true, language: b.language });
    }
    // "AI 에게 처음 할 말" 칸(032 25.1절). 사람의 화면만 읽는다. 키는 싣지 않는다(watch 와 setup 명령은 키를 데이터 폴더에서 읽는다)
    if (url.pathname === '/api/start-guide' && req.method === 'GET') {
      // 이 컴퓨터에서 AI 를 붙이는 명령(이 컴퓨터의 경로가 든다)이라 원격 참여자에게는 주지 않는다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads the first words to the AI' });
      return json(res, 200, { ok: true, ...startGuideView({ connection: aiConnection, chats: await codexWatchChats(), port, watchCommand: opts.watchCommand, setupCommand: opts.setupCommand }) });
    }
    // 플러그인의 설명서와 예제(037 5.3절). 플러그인 창의 [설명서] 가 읽는다. 등록 사이트를 쓰지 않는 코어에서도 된다. 예제는 AI 의
    // read_plugin_manual 과 같은 읽기 좋은 글로 준다.
    const manual = /^\/api\/plugins\/([^/]+)\/manual$/.exec(url.pathname);
    if (manual && req.method === 'GET') {
      const pkg = decodeURIComponent(manual[1]);
      const sample = url.searchParams.get('sample');
      if (sample === null) return json(res, 200, { ok: true, ...manuals.manual(pkg) });
      const { data: _data, ...read } = manuals.sample(pkg, sample);
      return json(res, 200, { ok: true, ...read });
    }
    if (url.pathname === '/api/plugins/advisories' || url.pathname.startsWith('/api/plugins/advisories/')) return handleAdvisories(req, res, url, participant);
    if (url.pathname.startsWith('/api/plugins')) {
      // 설치가 안 되는 까닭(의존이 부딪힘, 사이트에 닿지 않음 같은 것)은 화면이 사람에게 그대로 보인다
      return handlePlugins(req, res, url, participant).catch((e: unknown) => {
        if (e instanceof AicError) throw e;
        return json(res, 200, { ok: false, error: 'PLUGIN_REGISTRY', summary: (e as Error).message, ...((e as { code?: string }).code ? { code: (e as { code?: string }).code } : {}) });
      });
    }
    if (url.pathname === '/api/storages' || url.pathname.startsWith('/api/storages/') || url.pathname === '/api/folders') return handleStorages(req, res, url, participant);
    if (url.pathname.startsWith('/api/handoff/')) return handleHandoff(req, res, url, participant);
    // aic export <작업 id> --handoff --out <파일>. 코어가 그 파일에 바로 쓴다
    const ho = /^\/api\/documents\/([^/]+)\/handoff$/.exec(url.pathname);
    if (ho) {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      const hb = (await body(req)) as { out?: unknown };
      return handleHandoffExport(req, res, decodeURIComponent(ho[1]), participant, typeof hb.out === 'string' ? hb.out : '');
    }
    if (url.pathname === '/api/starts' || url.pathname.startsWith('/api/starts/')) return handleStarts(req, res, url, participant);
    if (url.pathname === '/api/events' && req.method === 'GET') return handleGlobalEvents(req, res, url, participant);
    if (url.pathname === '/api/home' && req.method === 'GET') return json(res, 200, await readHome(participant, localCaller(req, participant)));
    // AI 의 팁(rawdev 2026-11-26). 화면의 팁 줄이 읽는다. 최근 것이 앞이다. AI 가 적은 것이라 AI 키로 읽어도 된다
    if (url.pathname === '/api/tips' && req.method === 'GET') return json(res, 200, { ok: true, tips: tips.view() });
    if (url.pathname === '/api/codex-server') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      // 이 컴퓨터에 프로세스를 켜는 일이다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: "The person's connection ID is required" });
      if (!opts.ensureCodexServer) return json(res, 404, { error: 'This core does not manage a Codex shared server' });
      return json(res, 200, { ok: true, ...await opts.ensureCodexServer() });
    }
    // Codex 의 셸에서 돌린 aic watch 가 그 대화를 깨우는 watcher 를 켜 달라고 한다(2026-12-08). start_work 의 codex_thread 와 같은 일이고 같은
    // codexWatch 를 부른다. 셸의 명령은 Codex 를 깨우지 못하고, Codex 의 샌드박스 계정은 사람 계정의 Codex 공유 서버를 찾지 못하므로 코어(사람의
    // 계정)가 켠다. 이 컴퓨터에 프로세스를 켜는 일이라 이 컴퓨터의 참여자만 받는다. 키는 다른 요청처럼 먼저 확인했다(aic watch 는 AI 키로 부른다)
    if (url.pathname === '/api/codex-watch') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      if (!localCaller(req, participant)) return localOnly(res);
      const b = (await body(req)) as { thread?: unknown };
      if (typeof b.thread !== 'string' || !CODEX_THREAD.test(b.thread)) throw new AicError('INVALID_INPUT', 'thread is the UUID of the Codex conversation (CODEX_THREAD_ID)');
      const start = opts.session?.codexWatch;
      if (!start) {
        return json(res, 200, { ok: false, reason: 'unavailable', summary: 'This core cannot start the Codex watcher, because it was not started with the aic command (or AIC_NO_CODEX_WATCH is set).' });
      }
      const thread = b.thread.toLowerCase();
      const started = start(thread, port);
      return json(res, 200, { ok: true, ...started, ...(started.started || started.already ? { link: linkCodexThread(participant, thread) } : {}) });
    }
    // 코어 끄기(aic stop). 사람 키로만 받는다. 답한 뒤 켠 쪽이 저장소를 닫고 끝낸다
    if (url.pathname === '/api/stop') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      // 이 컴퓨터의 코어를 끄는 일이다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'The person stops the core' });
      if (!opts.requestStop) return json(res, 404, { error: 'This core does not stop on request' });
      json(res, 200, { ok: true });
      setImmediate(opts.requestStop);
      return undefined;
    }
    // 새 버전 알림(035 14절). 사람의 화면만 읽는다. 마지막 확인이 하루가 지났으면 다시 확인하고(UpdateNotice.view), 도는 확인이 있으면 끝날
    // 때까지(요청마다 2초 안팎) 기다린다. 알리기만 하고
    // 설치하는 주소는 두지 않는다. 플러그인 이름은 화면이 보이도록 붙인다. 이 컴퓨터의 등록 사이트에서 받은 플러그인에는 사이트의 그 플러그인 쪽
    // 주소(page)를, 사이트 소식(site, rawdev 2026-12-15)도 함께 준다. 소식의 이름은 다른 사람이 쓴 글이라 AI 의 start_work 에는 싣지 않는다(view 만 쓴다)
    if (url.pathname === '/api/updates' && req.method === 'GET') {
      if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads update notices' });
      if (!opts.updates) return json(res, 200, { ok: true, off: true, checkedAt: null, package: null, plugins: [], site: null });
      const { errors: _errors, ...r } = await opts.updates.screen();
      // 새 버전과 설치 명령은 이 컴퓨터에 설치한 코어와 플러그인의 것이고 업데이트는 이 컴퓨터의 사람이 하므로 원격 화면에는 싣지 않는다
      // (draft_participant_cursor.md 2.3절). 사이트의 소식과 글은 원격 화면도 같은 줄에 보인다(rawdev 2026-12-16)
      if (!localCaller(req, participant)) return json(res, 200, { ok: true, off: r.off, checkedAt: r.checkedAt, package: null, plugins: [], site: r.site });
      return json(res, 200, { ok: true, ...r, plugins: r.plugins.map((p) => ({ ...p, title: plugins.get(p.id)?.manifest.title ?? p.id })) });
    }
    // 사용 보고(rawdev 2026-12-03, registry.md 6절). 읽기와 켜고 끄기 모두 사람 키로만 받는다. AI 키는 403 이고, AI 에게는 켜는 도구가 없다.
    // GET 은 켜졌는지, 파일의 경로, 마지막으로 보낸 보고, 다음에 보낼 보고의 JSON, 처음 화면의 안내를 보일지(ask)다. POST { on: true | false } 로
    // 켜고 끈다. 사람은 화면에서 다음 보고의 JSON 을 본 뒤 [보내기] 를 눌러 켠다. AIC_NO_STATS 로 꺼 두었으면 켜지 않는다.
    // POST { prompt: "later" | "never" } 는 처음 화면의 안내를 닫는다. 켜지는 않는다
    if (url.pathname === '/api/usage-stats') {
      // 이 컴퓨터의 설정 파일과 그 경로를 다룬다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'Only the person turns usage stats on or off, on the screen' });
      if (!opts.usage) return json(res, 404, { error: 'This core does not keep usage stats' });
      if (req.method === 'GET') return json(res, 200, { ok: true, ...opts.usage.view() });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET, POST' });
      const b = (await body(req)) as { on?: unknown; prompt?: unknown };
      if (b.prompt !== undefined) {
        if ((b.prompt !== 'later' && b.prompt !== 'never') || b.on !== undefined) throw new AicError('INVALID_INPUT', 'prompt is later or never, and is sent without on');
        try {
          opts.usage.closePrompt(b.prompt);
        } catch (e) {
          throw new AicError('INVALID_STATE', (e as Error).message, 'stats_not_saved');
        }
        return json(res, 200, { ok: true, ...opts.usage.view() });
      }
      if (typeof b.on !== 'boolean') throw new AicError('INVALID_INPUT', 'on is true or false');
      if (b.on && opts.usage.forcedOff()) throw new AicError('INVALID_STATE', 'Usage stats are turned off by the environment variable AIC_NO_STATS, so they cannot be turned on', 'stats_forced_off');
      try {
        opts.usage.setOn(b.on);
      } catch (e) {
        // 파일을 쓰지 못했다. 화면이 까닭을 그대로 보인다
        throw new AicError('INVALID_STATE', (e as Error).message, 'stats_not_saved');
      }
      return json(res, 200, { ok: true, ...opts.usage.view() });
    }
    // 이 코어의 프로세스 번호(aic stop, aic status). 사람 키로만 읽는다. run.json 이 낡아 다른 프로세스의 번호를 적고 있으면 aic stop 이
    // 그 번호로 신호를 보내지 않도록 견준다(2026-11-30, 며칠 지난 run.json 의 번호로 신호를 보낸 일)
    if (url.pathname === '/api/process' && req.method === 'GET') {
      // 이 컴퓨터의 aic 명령이 읽는다(draft_participant_cursor.md 2.3절)
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'The person reads the core\'s process number with the aic command' });
      return json(res, 200, { ok: true, pid: process.pid });
    }
    // 휴대폰에서 접속하기(install-and-cli.md 12절 8번). 브라우저는 이 컴퓨터의 내부망 주소를 알 수 없어 코어가 알린다. 이 컴퓨터의 사람 화면만
    // 읽는다. 켜져 있을 때만 연 192.168 주소와 열지 못한 까닭을 싣고, 키는 싣지 않는다. 화면이 가진 사람의 접속 구분자로 화면 주소와 QR 코드를 만든다.
    // POST { on: true | false } 로 켜고 끈다(rawdev 2026-12-25). 참여자 화면처럼 이 컴퓨터의 사람만 하고, AI 에게는 켜는 도구가 없다
    if (url.pathname === '/api/network') {
      if (!localCaller(req, participant)) return localOnly(res);
      const answer = (more: { changed?: boolean } = {}) => {
        const { on, addresses, problems } = lan.view();
        return json(res, 200, { ok: true, lan: on, port, addresses, problems, ...more });
      };
      if (req.method === 'GET') {
        if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads the network addresses' });
        return answer();
      }
      const refused = lanSwitchRefusal(participant, req.socket.remoteAddress, { origin: req.headers.origin, host: req.headers.host }, port);
      if (refused) return json(res, 403, { error: refused });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET, POST' });
      const b = (await body(req)) as { on?: unknown } | null;
      if (typeof b?.on !== 'boolean') throw new AicError('INVALID_INPUT', 'on is true or false');
      const changed = lan.on !== b.on;
      await lan.set(b.on);
      return answer({ changed });
    }
    // 휴대폰 앱의 연결(phone-link.md). 답에 QR 코드의 비밀 값이 들어 있어 읽기도 내부망 연결을 켜고 끄는 것과 같은 조건으로만 받는다. POST { on } 으로 켜고
    // 끄고, { renew: true } 로 새 QR 코드를 만든다. AI 에게는 도구가 없다
    if (url.pathname === '/api/phone') {
      if (!localCaller(req, participant)) return localOnly(res);
      const refused = lanSwitchRefusal(participant, req.socket.remoteAddress, { origin: req.headers.origin, host: req.headers.host }, port);
      if (refused) return json(res, 403, { error: refused });
      if (req.method === 'POST') {
        const b = (await body(req)) as { on?: unknown; renew?: unknown } | null;
        if (b?.renew === true) await phone.renew();
        else if (typeof b?.on === 'boolean') {
          await phone.set(b.on);
          startPhoneCodex();
        } else throw new AicError('INVALID_INPUT', 'on is true or false, or renew is true');
      } else if (req.method !== 'GET') return json(res, 405, { error: 'GET, POST' });
      return json(res, 200, { ok: true, ...phone.view() });
    }
    if (url.pathname === '/api/watch-focus' && req.method === 'GET') {
      // 그 Codex 대화의 AI 가 지금 일하는 작업(from: ai). 아직 작업 도구를 부르지 않았거나 대화 번호가 없으면(--document 없이 켠 aic watch) 사람이
      // 화면에서 마지막으로 연 작업이고(from: screen, rawdev 2026-12-07), 그것도 없으면 null 이다. 사람의 화면은 이 컴퓨터의 참여자에게만 알린다.
      // 화면의 작업 가운데 다른 AI 대화가 create_document 로 연 것은 건너뛰고 skipped 에 싣는다(rawdev 2026-12-09). 그 대화가 아직 받지 않은 차례가 있으면
      // 그 작업이 먼저다(from: turn, turn-taking.md 5절). 그다음은 질문함에서 그 대화를 깨울 것이 있는 작업이다(from: question, questions.md 4절 7번). 그
      // 작업의 도구를 부르면 앞의 규칙으로 돌아온다
      const { thread, chat, turn, inbox } = watcherOf(req, url, participant);
      // chat 에는 aic bridge 가 지켜볼 작업과, bridge 가 스스로 깨우고 있어 aic watch 가 필요 없는지를 더한다
      const more = chat ? await chatWatchView(chat) : {};
      const turnWork = turn ? turns.workFor(turn) : null;
      if (turnWork) return json(res, 200, { ok: true, document: turnWork, from: 'turn', ...more });
      const task = turn && routines.dispatch.waiting(turn);
      if (task) return json(res, 200, { ok: true, document: task.document, from: 'routine', ...more });
      const questionWork = turn ? questions.workFor(turn) : null;
      if (questionWork) return json(res, 200, { ok: true, document: questionWork, from: 'question', ...more });
      // 그다음은 사람이 화면에서 보낸 것을 이 대화가 받을, 아직 읽지 않은 작업이다(from: sent, chat-receiver.md 2절). aic bridge 는 더한 칸으로 안다
      const sent = turn && !inbox ? await sentWork(turn, participant) : null;
      const mine = thread ? focus.get(thread) : undefined;
      if (sent && sent !== mine) return json(res, 200, { ok: true, document: sent, from: 'sent', ...more });
      const pick = mine ? null : screenPick(participant, thread, chat, localCaller(req, participant));
      const screen = pick?.document ?? null;
      return json(res, 200, { ok: true, document: mine ?? screen, from: mine ? 'ai' : screen ? 'screen' : null, ...(pick && pick.skipped.length > 0 ? { skipped: pick.skipped } : {}), ...more });
    }
    if ((url.pathname === '/api/waiting' || url.pathname === '/api/watch-waiting') && req.method === 'GET') {
      // aic watch 가 작업을 고르지 못했을 때 읽는다(032 2.4절 5번). 요청한 참여자가 연 시작할 작업의 결과는 한 번만 싣는다.
      // 작업 폴더(이 컴퓨터의 경로)는 원격 참여자에게 싣지 않는다(draft_participant_cursor.md 2.3절). 그 watch 의 대화가 연 것만 싣는다(rawdev 2026-12-09).
      // thread 는 Codex 대화의 watcher 가, chat 은 aic watch --chat 이 붙이는 대화 번호다
      const local = localCaller(req, participant);
      const { thread, chat, turn, inbox } = watcherOf(req, url, participant);
      // bridge 가 스스로 깨우는 대화의 aic watch 에는 아무것도 주지 않는다. 그 명령은 끝난다
      if (chat && !inbox && bridges.alive(chat)) return json(res, 200, { ok: true, start: null, waiting: null, inbox: true });
      // bridge 에는 그 대화가 연 것만 준다. 연 대화가 닫혔어도 다른 대화에 주지 않는다
      const mine: StartMine = inbox ? (opener) => opener?.chat === chat : startOwner(thread, chat);
      // 휴대폰의 요청은 받는 대화의 bridge 와 watcher 에만 준다. busy=1 은 대화가 바빠 watcher 가 아직 넣지 못했다는 말이다
      const phoneMine = (inbox || thread !== null) && phone.isMine(turn);
      if (phoneMine && url.searchParams.get('busy') === '1') phone.requests.busy();
      return json(res, 200, { ok: true, start: startFor(starts.outcomeFor(participant, url.pathname === '/api/waiting', mine), local), waiting: startFor(starts.waitingFor(participant, mine), local), ...(phoneMine ? { phone: phone.requests.waiting() } : {}) });
    }
    // 원격 참여자에게는 들어올 수 있는 작업만 싣는다(cursor.md 13절 10번)
    if (url.pathname === '/api/documents' && req.method === 'GET') return json(res, 200, await enterable(participant, await engine.storage.listDocuments()));
    if (url.pathname === '/api/documents' && req.method === 'POST') {
      // 사람 키로 바로 만드는 길이다. 화면은 선택창(/api/starts)을 쓴다. AI 는 create_document 로 시작할 작업을 열고 사람이 고른다(032 2.4절 5번).
      if (await isAi(participant)) return json(res, 403, { error: 'The person starts a new work in the dialog on the screen. Use create_document' });
      // 플러그인을 주지 않으면 올린 패키지가 하나일 때만 그것이다. 둘 이상이면 거절의 details 에 고를 목록이 온다(034 5절).
      const b = (await body(req)) as { title?: string; plugin?: unknown; storage?: unknown };
      if (!b.title) throw new AicError('INVALID_INPUT', 'title is required');
      if (b.plugin !== undefined && typeof b.plugin !== 'string') throw new AicError('INVALID_INPUT', 'plugin must be a package id');
      if (b.storage !== undefined && typeof b.storage !== 'string') throw new AicError('INVALID_INPUT', 'storage is a storage name');
      // 작업물 이름은 한 저장소 안에서 겹치지 않는다(032 2.4절 5번)
      const storage = (b.storage as string | undefined) ?? starts.places.main.name;
      const title = b.title.trim();
      const same = (await starts.documentsIn(storage)).filter((d) => d.title.trim() === title);
      // 거절은 그대로 하고, 같은 이름의 작업 목록에는 들어올 수 있는 작업만 싣는다(cursor.md 13절 10번)
      if (same.length > 0) throw new AicError('INVALID_INPUT', `Storage ${storage} already has a work named "${title}"`, 'duplicate_title', undefined, { documents: await enterable(participant, same) });
      return json(res, 200, await engine.createDocument({ participant, tool: { name: 'host' } }, { title: b.title, ...(b.plugin !== undefined ? { plugin: b.plugin } : {}), storage }));
    }
    // 작업의 휴지통(trash/trash.ts, rawdev 2026-12-11). 이 컴퓨터의 사람만 한다. 저장소를 목록에서 빼기(/api/storages/<이름>/remove)와 같은 검사다.
    // AI 에게는 도구가 없다. 휴지통의 작업에 오는 요청이므로 아래의 휴지통 거절보다 먼저 받는다
    // - POST .../trash { confirm?, withArchives? }: confirm 이 없으면 확인 창에 보일 것(이름, 저장소, 화면 수, 메모 수, 보관 작업, 막는 까닭)만 답한다.
    //   confirm 이면 휴지통으로 옮긴다. withArchives 를 빼면 휴지통 밖의 보관 작업도 함께 옮긴다
    // - POST .../trash/restore: 되살린다. 함께 옮긴 보관 작업도 되살린다
    // - POST .../trash/purge { confirm? }: confirm 이 없으면 함께 지울 보관 작업을 답하고, confirm 이면 영구 삭제한다
    const tr = /^\/api\/documents\/([^/]+)\/trash(?:\/(restore|purge))?$/.exec(url.pathname);
    if (tr) {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'Only the person moves a work to the trash, restores it or deletes it, on the screen' });
      const id = decodeURIComponent(tr[1]);
      const b = (await body(req)) as { confirm?: unknown; withArchives?: unknown };
      if (tr[2] === 'restore') return json(res, 200, { ok: true, ...(await trash.restore(id, participant)) });
      if (tr[2] === 'purge') return json(res, 200, b.confirm === true ? { ok: true, ...(await trash.purge(id, participant)) } : { ok: true, plan: await trash.purgePlan(id, participant) });
      if (b.confirm !== true) return json(res, 200, { ok: true, plan: await trash.plan(id, participant) });
      const moved = await trash.trash(id, { withArchives: b.withArchives !== false, by: participant });
      // 되살려도 앞의 허락은 돌아오지 않는다(turn-taking.md 8절)
      for (const gone of moved.trashed) {
        turns.workGone(gone);
        forgetWork(gone);
      }
      return json(res, 200, { ok: true, ...moved });
    }
    // 작업마다 들어올 수 있는 원격 참여자(cursor.md 13절 10번). 이 컴퓨터의 사람(human-1)이 이 컴퓨터에서 보낸 요청만 받는다(participantsRefusal,
    // 참여자 화면과 같은 검사). 휴지통의 작업에도 받는다(되살리면 같은 목록이다). 보관 작업이면 원래 작업의 목록을 읽고 바꾼다
    // - GET .../participants: { document, owner, participants: [{ id, kind, name, allowed }] }. 빼지 않은 원격 참여자만이다
    // - POST .../participants { participant, allowed }: 켜거나 끈다. 끄면 그 참여자의 이 작업의 알림 연결과 MCP 대화를 곧바로 닫는다
    const access = /^\/api\/documents\/([^/]+)\/participants$/.exec(url.pathname);
    if (access) return handleWorkAccess(req, res, decodeURIComponent(access[1]), participant);
    const work = /^\/api\/documents\/([^/]+)\//.exec(url.pathname);
    if (work) {
      // 작업의 문(engine.enterWork). 목록에 없는 원격 참여자는 갈래가 있어도 거절하고(cursor.md 13절 10번), 휴지통의 작업이면 열기, 읽기, 쓰기를
      // 모두 거절하고(trash/trash.ts), 원격 참여자가 이 작업에 처음 요청하면 공통의 끝에서 갈래를 만든다(032 47절 8번 가). 기본 참여자는 목록을 읽지 않는다
      await engine.enterWork(decodeURIComponent(work[1]), participant);
    }
    // 외부 연결 기본 화면과 메모의 그림(032 10.3절). 읽기는 옮기기가 아니므로 편집 인스턴스가 아니어도 된다.
    const r = /^\/api\/documents\/([^/]+)\/(link|blobs)\/([^/]+)$/.exec(url.pathname);
    if (r && req.method === 'GET') {
      const rctx: RequestContext = { documentId: decodeURIComponent(r[1]), participant, tool: { name: 'host' } };
      if (r[2] === 'link') return json(res, 200, await links.readLinkScreen(rctx, decodeURIComponent(r[3])));
      // 그 작업의 메모가 가리킨 digest 만 내준다. 아니면 다른 작업의 것이든 없는 것이든 404 다.
      let image: { mediaType: string; bytes: Buffer } | null;
      try {
        image = await reads.memoImage(rctx, decodeURIComponent(r[3]));
      } catch (e) {
        if (e instanceof AicError) return json(res, e.code === 'PERMISSION_DENIED' ? 403 : 404, { error: e.code === 'PERMISSION_DENIED' ? 'forbidden' : 'not found' });
        throw e;
      }
      if (!image) return json(res, 404, { error: 'not found' });
      res.writeHead(200, {
        'content-type': image.mediaType,
        'content-length': String(image.bytes.length),
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'content-security-policy': IMAGE_CSP,
      });
      res.end(image.bytes);
      return undefined;
    }
    const we = /^\/api\/documents\/([^/]+)\/export$/.exec(url.pathname);
    if (we) {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET' });
      if (await isAi(participant)) return json(res, 403, { error: 'The person exports a work on the screen or with aic export' });
      // 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md 3절, 화면의 작업 내보내기 창에서 고름)
      if (url.searchParams.get('handoff') === '1') return handleHandoffExport(req, res, decodeURIComponent(we[1]), participant, null);
      return handleWorkExport(
        res,
        decodeURIComponent(we[1]),
        url.searchParams.get('bundle') === '1',
        url.searchParams.get('originals') === '1',
        url.searchParams.get('archive') === '1',
        participant,
        url.searchParams.get('folder') === '1',
      );
    }
    // 예제 내보내기(037 5.2절, aic export-sample). 사람 키로만 받는다. 참여자 이름과 연결 정의, 비밀값은 내보내기가 뺀다.
    const ex = /^\/api\/documents\/([^/]+)\/sample$/.exec(url.pathname);
    if (ex) {
      if (req.method !== 'GET') return json(res, 405, { error: 'GET' });
      if (await isAi(participant)) return json(res, 403, { error: 'The person exports a sample with aic export-sample' });
      const ectx: RequestContext = { documentId: decodeURIComponent(ex[1]), participant, tool: { name: 'host' } };
      return json(res, 200, { ok: true, sample: await exportSample(engine, ectx) });
    }
    // 사람의 보고 처리(032 21절). 몸은 MCP settle_reports 와 같은 모양이고 같은 Links.settleReports 와 같은 표로 간다.
    const s = /^\/api\/documents\/([^/]+)\/reports\/settle$/.exec(url.pathname);
    if (s) {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      const sctx: RequestContext = { documentId: decodeURIComponent(s[1]), participant, tool: { name: 'host' } };
      return json(res, 200, await links.settleReports(sctx, (await body(req)) as SettleReportsRequest));
    }
    // 화면에서 고르기만 한 것(032 30절 11번). { kind, instance?, pick } 이고 pick 이 null 이면 지운다. kind 는 concept(플러그인 화면,
    // 빼면 이것)나 artifact(결과물 탭의 글)다. 메모리에만 두고 알림을 보내지 않는다. 사람 키로만 받는다(코어가 본다).
    const pk = /^\/api\/documents\/([^/]+)\/picks$/.exec(url.pathname);
    if (pk) {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      const pctx: RequestContext = { documentId: decodeURIComponent(pk[1]), participant, tool: { name: 'host' } };
      const b = (await body(req)) as { kind?: unknown; instance?: unknown; pick?: unknown };
      if (b.pick === undefined) throw new AicError('INVALID_INPUT', 'pick is required. Send null to clear it');
      if (b.kind === 'artifact') return json(res, 200, await generations.setTextPick(pctx, b.pick as Parameters<Generations['setTextPick']>[1]));
      if (b.kind !== undefined && b.kind !== 'concept') throw new AicError('INVALID_INPUT', 'kind is concept or artifact');
      return json(res, 200, await concepts.setPick(pctx, typeof b.instance === 'string' ? b.instance : null, b.pick as ConceptPickInput | null));
    }
    // 작업 폴더(work-folder.md 5절, 6절). 사람 키로만 받는다. AI 는 describe_document 의 work_folder 를 읽고, 사람이 시키면 set_work_folder 로
    // 정한다. 어긋났을 때 고르는 것(받아들이기, 되돌리기, 다시 만들기)은 사람만 한다(5절 3번)
    // - GET .../folder: 이 컴퓨터의 폴더, 기본 폴더, 폴더가 필요한지, 지금 알고 있는 어긋남과 고를 수 있는 것(FolderView)
    // - POST .../folder { path }: 폴더를 정한다. 파일은 옮기지 않고 기록된 파일을 견준 수를 답한다
    // - POST .../folder/resolve { kind: file | output | copy, id, action: accept | restore | remake | rewrite | leave }. copy 는 결과물의 사본이고
    //   rewrite([DB 에서 다시 쓰기])와 leave([그대로 두기])만 받는다(15절 5번)
    // - POST .../folder/export-files: DB 의 원본의 사본을 폴더의 aic-files/ 에 쓴다. 줄은 DB 의 파일 그대로다(11절 2번, 15절 11번, aic folder --export-files)
    // - POST .../folder/open { sub?: aic-files | aic-outputs, instance? }: 작업 폴더를 이 컴퓨터의 파일 관리자로 연다(12절 27번). instance 를 주면 그
    //   화면의 폴더가 있을 때 그것을 연다(12절 33번). 저장소의 [폴더 열기] 와 같은 opts.openFolder 를 쓰고, 없으면 그 경로처럼 404 다. 폴더를 만들지
    //   않고, AI 에게는 여는 방법이 없다
    // - POST .../folder/save { output, requireFolder? }: 결과물 탭의 [폴더에 저장]. DB 의 결과물을 그 결과물을 낸 화면의 폴더(aic-screens/<플러그인
    //   id>/<인스턴스 id>/)에 사본으로 쓴다(15절 4번, 12절 33번). AI 는 save_output 의 to_folder 와 output 으로 쓴다. 화면의 saveOutput 은 requireFolder 로
    //   부르고, 폴더가 없으면 기본 폴더를 만들지 않고 거절한다(12절 31번)
    // - POST .../folder/save { file, instance?, name? }: 화면의 downloadFile. 그 화면의 record 가 가리키는 작업의 파일을 그 화면의 폴더에 쓴다. 이미
    //   폴더에 있는 파일은 다시 쓰지 않고 그 경로를 준다. 폴더가 없으면 만들지 않고 거절한다(12절 31번)
    // - POST .../folder/pick: 이 컴퓨터의 폴더 고르는 창을 띄우고 고른 경로를 답한다(6절 2번, 12절 30번). 폴더를 정하지 않는다. 사람이 경로 입력 창의
    //   [정하기] 를 눌러야 POST .../folder 의 확인을 거쳐 정해진다. opts.pickFolder 가 없으면 [폴더 열기] 처럼 404 이고, AI 에게는 도구가 없다
    // - POST .../folder/default: 작업 폴더를 꼭 써야 하는 화면의 작업 폴더 창을 사람이 닫았을 때 기본 폴더로 정한다(12절 32번). 폴더가 없으면
    //   처음 파일을 쓸 때처럼 만들고, 코어가 AI 를 위해 이미 정한 기본 폴더면 그대로 쓴다
    const fo = /^\/api\/documents\/([^/]+)\/folder(?:\/(resolve|export-files|open|save|pick|default))?$/.exec(url.pathname);
    if (fo) {
      // 작업 폴더는 이 컴퓨터의 폴더라 이 컴퓨터의 참여자만 보고 다룬다(draft_participant_cursor.md 2.3절). 원격 화면의 downloadFile 은 브라우저로 내려받는다
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'The person handles the work folder on the screen or with aic folder. The AI sets it with set_work_folder only when the person asks' });
      const fctx: RequestContext = { documentId: decodeURIComponent(fo[1]), participant, tool: { name: 'host' } };
      if (!fo[2]) {
        if (req.method === 'GET') return json(res, 200, { ok: true, ...(await workFiles.folderView(fctx)) });
        if (req.method !== 'POST') return json(res, 405, { error: 'GET, POST' });
        const b = (await body(req)) as { path?: unknown };
        return json(res, 200, { ok: true, ...(await workFiles.setFolder(fctx, b.path)) });
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
      if (fo[2] === 'export-files') return json(res, 200, { ok: true, ...(await workFiles.exportFiles(fctx)) });
      if (fo[2] === 'default') return json(res, 200, { ok: true, ...(await workFiles.chooseDefaultFolder(fctx)) });
      if (fo[2] === 'open') {
        const b = (await body(req)) as { sub?: unknown; instance?: unknown };
        const opened = await workFiles.folderToOpen(fctx, b.sub, b.instance);
        if (!opts.openFolder) return json(res, 404, { error: 'This core does not open folders' });
        return json(res, 200, { ok: opts.openFolder(opened.folder), ...opened });
      }
      if (fo[2] === 'pick') {
        // 작업과 폴더 기능의 거절은 여는 방법이 없는 코어에서도 404 보다 먼저 한다([폴더 열기] 와 같다)
        const start = await workFiles.folderToPickFrom(fctx);
        if (!opts.pickFolder) return json(res, 404, { error: 'This core does not show a folder picker' });
        if (picking) throw new AicError('INVALID_STATE', 'A folder picker is already open on this computer. Choose a folder there or close it first', 'picker_busy');
        picking = true;
        try {
          const picked = await opts.pickFolder({ ...(start ? { start } : {}), title: languages.language === 'ko' ? '작업 폴더 고르기' : 'Choose the work folder' });
          return json(res, 200, { ok: true, path: picked });
        } finally {
          picking = false;
        }
      }
      if (fo[2] === 'save') {
        const b = (await body(req)) as { output?: unknown; file?: unknown; instance?: unknown; name?: unknown; requireFolder?: unknown };
        // 화면의 downloadFile 이 작업의 파일을 작업 폴더에 쓴다(12절 31번). 폴더가 없으면 만들지 않고 거절한다
        if (b.file !== undefined) {
          if (typeof b.file !== 'string') throw new AicError('INVALID_INPUT', 'file is the id of a work file (such as file-3)');
          if (b.instance !== undefined && b.instance !== null && typeof b.instance !== 'string') throw new AicError('INVALID_INPUT', 'instance is the id of a screen instance');
          return json(res, 200, { ok: true, ...(await workFiles.saveToFolder(fctx, b.file, (b.instance as string | null | undefined) || null, b.name)) });
        }
        return json(res, 200, { ok: true, ...(await concepts.copyToFolder(fctx, b.output, { requireFolder: b.requireFolder === true })) });
      }
      const b = (await body(req)) as { kind?: unknown; id?: unknown; action?: unknown };
      const id = typeof b.id === 'string' ? b.id : '';
      if (b.kind === 'file' && b.action === 'accept') return json(res, 200, { ok: true, ...(await workFiles.acceptFile(fctx, id)) });
      if (b.kind === 'file' && b.action === 'restore') return json(res, 200, { ok: true, ...(await workFiles.restoreFile(fctx, id)) });
      if (b.kind === 'output' && b.action === 'accept') return json(res, 200, { ok: true, ...(await concepts.acceptOutput(fctx, id)) });
      if (b.kind === 'output' && b.action === 'remake') return json(res, 200, { ok: true, ...(await concepts.remakeOutput(fctx, id)) });
      if (b.kind === 'copy' && b.action === 'rewrite') return json(res, 200, { ok: true, ...(await concepts.rewriteCopy(fctx, id)) });
      if (b.kind === 'copy' && b.action === 'leave') return json(res, 200, { ok: true, ...(await concepts.leaveCopy(fctx, id)) });
      throw new AicError('INVALID_INPUT', 'kind is file, output or copy, and action is accept or restore for a file, accept or remake for an output, rewrite or leave for a copy');
    }
    /**
     * 토론이 기다리거나 도는 동안에는 사람이 화면에서 한 번 쓴 것으로 커서를 쥐고 있지 않는다(turn-taking.md 5절 2번). 질문에 답할 때마다 [Done] 을
     * 누를 때까지 AI 들이 멈추면 토론이 끊긴다. [Edit] 으로 쥔 커서는 그대로다.
     */
    const wrote = async <T>(ctx: RequestContext, write: (c: RequestContext) => Promise<T>): Promise<T> => {
      let taken = false;
      try {
        return await write({ ...ctx, onCursorTaken: () => { taken = true; } });
      } finally {
        if (taken && turns.isLive(ctx.documentId)) engine.cursors.giveBack(ctx.documentId, ctx.participant);
      }
    };
    // 화면과 연결된 파일 맞추기(draft_file_sync.md 2절 3번). 이 컴퓨터의 파일이라 이 컴퓨터의 사람만 다룬다. AI 는 sync_file 을 쓴다
    // - GET .../sync: 이 작업의 연결과 파일 쪽 상태(same, changed, missing, unknown), 파일과 맞출 수 있는 화면(screens). 작업을 열 때와 창으로 돌아올 때
    //   화면이 읽는다(6절 2번)
    // - POST .../sync { instance?, path?, prefer?, unlink? }: 연결을 만들거나 끊고, 맞춘다. 사람이 버튼으로 고른 쪽이 prefer 다
    const sy = /^\/api\/documents\/([^/]+)\/sync$/.exec(url.pathname);
    if (sy) {
      if (!localCaller(req, participant)) return localOnly(res);
      if (await isAi(participant)) return json(res, 403, { error: 'The AI syncs a screen with its file with the sync_file tool' });
      const sctx: RequestContext = { documentId: decodeURIComponent(sy[1]), participant, tool: { name: 'host' } };
      if (req.method === 'GET') return json(res, 200, { ok: true, uses: Boolean(engine.workFolders), links: await fileSync.links(sctx), screens: await fileSync.screens(sctx) });
      if (req.method !== 'POST') return json(res, 405, { error: 'GET, POST' });
      const b = (await body(req)) as { instance?: unknown; path?: unknown; prefer?: unknown; unlink?: unknown };
      for (const [k, v] of [['instance', b.instance], ['path', b.path]] as const) {
        if (v !== undefined && v !== null && typeof v !== 'string') throw new AicError('INVALID_INPUT', `${k} is text`);
      }
      if (b.prefer !== undefined && b.prefer !== null && b.prefer !== 'file' && b.prefer !== 'screen') throw new AicError('INVALID_INPUT', 'prefer is "file" or "screen"');
      return json(
        res,
        200,
        await wrote(sctx, (c) => fileSync.sync(c, {
          ...(typeof b.instance === 'string' && b.instance ? { instance: b.instance } : {}),
          ...(typeof b.path === 'string' ? { path: b.path } : {}),
          ...(b.prefer === 'file' || b.prefer === 'screen' ? { prefer: b.prefer } : {}),
          ...(b.unlink === true ? { unlink: true } : {}),
        })),
      );
    }
    // 작업의 파일(rawdev 2026-11-25). 사람 키로만 받는다. AI 는 파일을 직접 읽지 않고 플러그인을 거친다
    const wf = /^\/api\/documents\/([^/]+)\/files(?:\/([^/]+)(?:\/(card|remove|keep|download))?)?$/.exec(url.pathname);
    if (wf) return handleFiles(req, res, url, participant, decodeURIComponent(wf[1]), wf[2] ? decodeURIComponent(wf[2]) : null, (wf[3] as 'card' | 'remove' | 'keep' | 'download' | undefined) ?? null);
    // 개념 화면에서 가리킨 곳과 다시 잰 값, 플러그인 출력 파일(032 30절)
    const cs =/^\/api\/documents\/([^/]+)\/(concept-selections|outputs)(?:\/([^/]+)(?:\/(measurement|file))?)?$/.exec(url.pathname);
    if (cs) {
      const cctx: RequestContext = { documentId: decodeURIComponent(cs[1]), participant, tool: { name: 'host' } };
      const id = cs[3] ? decodeURIComponent(cs[3]) : null;
      if (cs[2] === 'concept-selections' && req.method === 'POST' && !id) {
        const b = (await body(req)) as ConceptSelectionInput & { instance?: string };
        const sent = await concepts.shareSelection(cctx, typeof b.instance === 'string' ? b.instance : null, b);
        // 이 컴퓨터의 사람에게 누가 받는지 바로 알린다(chat-receiver.md 5절)
        return json(res, 200, sent.ok && participant === HUMAN_ID && localCaller(req, participant) ? { ...sent, receiver: receiverView(cctx.documentId) } : sent);
      }
      if (cs[2] === 'concept-selections' && req.method === 'POST' && id && cs[4] === 'measurement') {
        const b = (await body(req)) as { payload?: unknown };
        return json(res, 200, await concepts.reportMeasurement(cctx, { selection: id, payload: b.payload } as MeasurementInput));
      }
      if (cs[2] === 'outputs' && req.method === 'POST' && !id) {
        const b = (await body(req)) as SaveOutputInput & { instance?: string };
        const saved = await concepts.saveOutput(cctx, typeof b.instance === 'string' ? b.instance : null, b);
        // 10MB 를 넘어 작업 폴더에 쓰려다 폴더가 없으면 그 거절에 이 컴퓨터의 경로가 든다. 원격 참여자에게는 뺀다(draft_participant_cursor.md 2.3절)
        return json(res, 200, localCaller(req, participant) ? saved : withoutFolderPath(saved));
      }
      if (cs[2] === 'outputs' && req.method === 'GET' && !id) return json(res, 200, { ok: true, outputs: await concepts.listOutputs(cctx) });
      if (cs[2] === 'outputs' && req.method === 'GET' && id && cs[4] === 'file') {
        // 그 작업의 출력이 아니면 다른 작업의 것이든 없는 것이든 404 다. 파일을 가리키지 않는 출력은 저장한 바이트를 그대로 내주고, 가리키는
        // 출력은 원본을 합쳐 흘려 준다. 원본을 지워 줄인 그림을 넣은 파일 수는 x-aic-reduced 로 알린다. 합친 크기가 한도를 넘으면 413 이다
        let file: Awaited<ReturnType<ConceptScreens['outputFile']>>;
        try {
          file = await concepts.outputFile(cctx, id);
        } catch (e) {
          if (e instanceof AicError && e.code === 'RESOURCE_LIMIT') return json(res, 413, { ok: false, error: e.code, reason: e.reason, summary: e.message, details: e.details });
          if (e instanceof AicError) return json(res, e.code === 'PERMISSION_DENIED' ? 403 : 404, { error: e.code === 'PERMISSION_DENIED' ? 'forbidden' : 'not found' });
          throw e;
        }
        if (!file) return json(res, 404, { error: 'not found' });
        const ascii = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
        res.writeHead(200, {
          'content-type': file.mediaType,
          'content-length': String(file.length),
          'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'content-security-policy': DOWNLOAD_CSP,
          'x-aic-reduced': String(file.reduced),
          'x-aic-missing-files': String(file.missing),
        });
        if (Buffer.isBuffer(file.body)) res.end(file.body);
        else await pipeline(file.body, res);
        return undefined;
      }
      return json(res, 404, { error: 'not found' });
    }
    const g = /^\/api\/documents\/([^/]+)\/(artifacts|selections)(?:\/([^/]+))?$/.exec(url.pathname);
    if (g) {
      const gctx: RequestContext = { documentId: decodeURIComponent(g[1]), participant, tool: { name: 'host' } };
      if (g[2] === 'artifacts' && req.method === 'GET') {
        if (!g[3]) return json(res, 200, { ok: true, artifacts: await generations.listArtifacts(gctx) });
        return json(res, 200, { ok: true, ...(await generations.readArtifact(gctx, decodeURIComponent(g[3]))) });
      }
      if (g[2] === 'selections' && req.method === 'POST' && !g[3]) return json(res, 200, await generations.select(gctx, (await body(req)) as SelectionInput));
      if (g[2] === 'selections' && req.method === 'DELETE' && g[3] === 'current') return json(res, 200, await generations.clearSelection(gctx));
      return json(res, 404, { error: 'not found' });
    }
    const m = /^\/api\/documents\/([^/]+)\/(screen|concept|memos|questions|record-links|screen-links|changes|operations|restore|undo|redo|undo-state|history|events|instances|instance-add|instance-title|instance-active|instance-unlist|groups|archive|link-option|external|relay|relays|relay-log|link-lights|switch|cursor|turns|turn-chats|routine-roles|routine-run|receiver|waiting|watch-waiting|activity|show)$/.exec(url.pathname);
    if (!m) return json(res, 404, { error: 'not found' });
    // 원격 참여자의 요청이면 local 을 false 로 둔다. 읽기의 답에 이 컴퓨터의 경로를 싣지 않는다(read_changes 의 작업 폴더 알림, draft_participant_cursor.md 2.3절)
    const ctx: RequestContext = { documentId: decodeURIComponent(m[1]), participant, tool: { name: 'host' }, ...(localCaller(req, participant) ? {} : { local: false }) };
    switch (m[2]) {
      case 'screen': {
        // 주 화면은 편집 인스턴스의 화면이다(032 10.1절). instance 를 주면 그 인스턴스의 화면 주소를 돌려준다.
        const s = await reads.screenOf(ctx, url.searchParams.get('instance'));
        // 알림으로 막은 플러그인(036 18절)의 화면은 올리지 않는다. ui 대신 blocked 를 주고, 화면은 그 자리에 경고를 보인다. 원문의 까닭은
        // 사람 키에만 싣는다
        const blocked = s.kind === 'link' ? null : blockedView(s.package);
        // 원격 화면에는 답할 것을 빼고 싣는다(draft_participant_cursor.md 2.3절). 막았다는 것만 보인다
        if (blocked) {
          const shown = (await isAi(participant)) ? { id: blocked.id, title: blocked.title, blocked: true } : ctx.local === false ? remoteAdvisory(blocked) : blocked;
          return json(res, 200, { ok: true, ...s, blocked: shown });
        }
        // 사용 보고(registry.md 6절). 사람의 화면이 플러그인 화면을 올리는 때가 이 읽기다(작업을 열 때, 편집 인스턴스를 옮길 때, [보기]). 켜져 있으면
        // 그 플러그인 버전의 그날 연 횟수를 하나 더한다. 외부 연결 화면과 막은 화면은 플러그인 화면을 올리지 않으므로 넣지 않는다
        if (s.kind !== 'link' && opts.usage?.isOn() && !(await isAi(participant))) opts.usage.opened(plugins.get(s.package));
        return json(res, 200, { ok: true, ui: `/plugin/${encodeURIComponent(s.package)}/ui/index.html`, ...s });
      }
      case 'concept': {
        // scope 는 대상 하나({ target }), targets 는 쉼표로 이은 대상 목록({ targets })이다(032 18절 2번).
        const scope = url.searchParams.get('scope');
        const targets = url.searchParams.get('targets')?.split(',').filter(Boolean);
        const picked = targets?.length ? { targets } : scope ? { target: scope } : null;
        // 화면은 메모를 메모함 읽기(/memos)로 따로 읽으므로 개념 읽기에는 메모를 넣지 않는다
        return json(res, 200, { ok: true, ...(await reads.readConcept(ctx, picked, url.searchParams.get('instance'), { forScreen: true })) });
      }
      case 'instances':
        return json(res, 200, { ok: true, ...(await reads.readInstances(ctx)) });
      case 'instance-add': {
        // 사람의 화면 더하기(rawdev 2026-12-19). GET 은 화면 목록의 [화면 추가] 가 보일 플러그인, POST { requestId, base, package, title?, group? } 는
        // 그 플러그인의 빈 화면을 더한다. 화면은 title 에 플러그인 이름을 싣는다. AI 의 add_instance 와 같은 엔진 길이고 사람의 변경으로 적힌다. 사람 키만 받고 AI 키는 403 이다
        if (await isAi(participant)) return json(res, 403, { error: PERSON_ADDS_SCREEN });
        if (req.method === 'GET') return json(res, 200, { ok: true, plugins: engine.addablePlugins() });
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { requestId?: string; base?: string; package?: unknown; title?: unknown; group?: unknown };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        // 모양 검사(package, title, group, 기준)는 엔진이 한다. group 은 있는 그룹의 id 이고 빼거나 null 이면 그룹 밖이다
        const title = b.title === undefined || b.title === null ? {} : { title: b.title as string };
        const group = b.group === undefined || b.group === null ? {} : { group: b.group as string };
        return json(res, 200, await engine.addInstance(ctx, { requestId, base: b.base as string, package: b.package as string, ...title, ...group }, { byPerson: true }));
      }
      case 'instance-title': {
        // 인스턴스 이름 바꾸기(032 24절). { instance, title, base } 이고 base 는 화면이 마지막으로 다시 읽고 그린 revision 이다.
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const b = (await body(req)) as { requestId?: string; base?: string; instance?: string; title?: string };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        return json(res, 200, await engine.renameInstance(ctx, { requestId, base: b.base as string, instance: b.instance as string, title: b.title as string }));
      }
      case 'instance-active': {
        // 화면 지우기와 되살리기(032 41.4절). { instance, active, base } 이고 active 가 false 면 지우기, true 면 되살리기다. 사람 키만 받고 AI 키는
        // 작업 파일 지우기처럼 403 이다. AI 는 MCP 의 remove_instance 와 restore_instance 로 한다. 지우기의 closeGenerations 가 true 이면
        // 그 화면의 끝나지 않은 생성을 함께 닫는다(032 41.9절)
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        if (await isAi(participant)) return json(res, 403, { error: 'The person removes and restores screens here. The AI uses the remove_instance and restore_instance tools' });
        const b = (await body(req)) as { requestId?: string; base?: string; instance?: string; instances?: unknown; active?: boolean; closeGenerations?: boolean };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        const close = b.closeGenerations !== undefined ? { closeGenerations: b.closeGenerations } : {};
        // 여러 화면 지우기는 instances 로 보낸다(032 43.2절 6번). revision 하나이고 하나라도 걸리면 아무것도 지우지 않는다. 되살리기는 하나씩이다
        if (b.instances !== undefined) {
          if (b.active !== false) throw new AicError('INVALID_INPUT', 'instances is used only for removing (active false)');
          return json(res, 200, await engine.deactivateInstances(ctx, { requestId, base: b.base as string, instances: b.instances as string[], ...close }));
        }
        return json(res, 200, await engine.setInstanceActive(ctx, { requestId, base: b.base as string, instance: b.instance as string, active: b.active as boolean, ...close }));
      }
      case 'instance-unlist': {
        // 지운 화면을 목록에서 빼기(instances-and-switching.md 9절, rawdev 2026-12-19). { requestId, base, instances } 이고 revision 하나다. 하나라도 걸리면
        // 아무것도 빼지 않는다. 사람 키만 받고 AI 키는 403 이다. AI 의 도구는 없다. 엔진도 참여자가 사람인지 다시 본다
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        if (await isAi(participant)) return json(res, 403, { error: 'The person takes removed screens out of the list on the screen. The AI cannot do it' });
        const b = (await body(req)) as { requestId?: string; base?: string; instances?: unknown };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        return json(res, 200, await engine.unlistInstances(ctx, { requestId, base: b.base as string, instances: b.instances as string[] }));
      }
      case 'groups': {
        // 화면 그룹 바꾸기(032 43.2절 2번). { requestId, base, action, ... } 이고 사람 키만 받는다. AI 는 add_instance 의 group 으로 제안만 한다.
        // 엔진도 참여자가 사람인지 다시 본다
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        if (await isAi(participant)) return json(res, 403, { error: 'The person makes and changes screen groups on the screen. The AI suggests a group with group in add_instance' });
        const b = (await body(req)) as Partial<GroupsRequest>;
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        return json(res, 200, await groups.change(ctx, { ...b, requestId } as GroupsRequest));
      }
      case 'archive': {
        // 보관 작업(032 43.3절, 43.4절). GET 은 그 작업의 보관 작업과 고를 수 있는 저장소, POST 는 고른 화면을 보관 작업으로 옮기기다. 사람 키만 받는다.
        // 엔진도 참여자가 사람인지 다시 본다
        if (await isAi(participant)) return json(res, 403, { error: 'The person moves screens to the archive work on the screen. The AI cannot move them' });
        if (req.method === 'GET') {
          const archive = await archives.archiveOf(ctx.documentId);
          const storages = (await storageViews()).filter((v) => v.open).map((v) => ({ name: v.name, kind: v.kind, isDefault: v.isDefault }));
          return json(res, 200, { ok: true, archive, storage: engine.storageOf(ctx.documentId) ?? null, storages });
        }
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as Partial<ArchiveMoveRequest>;
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        return json(res, 200, await archives.move(ctx, { ...b, requestId } as ArchiveMoveRequest));
      }
      case 'link-option': {
        // 사람이 고르는 연결 설정(032 32절). { instance, field, value, base } 이고 value 가 null 이면 "고르지 않음" 이다. AI 키는 코어가 거절한다.
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const b = (await body(req)) as { requestId?: string; base?: string; instance?: string; field?: string; value?: string | null };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        // value 를 빼면 코어가 모양 검사로 거절한다. "고르지 않음" 은 null 로 보낸다.
        return json(res, 200, await links.chooseOption(ctx, { requestId, base: b.base as string, instance: b.instance as string, field: b.field as string, value: b.value as string | null }));
      }
      case 'external': {
        // 플러그인 화면에서 외부 연결 시작(032 44절). GET ?instance=&name= 은 상태와 호스트의 확인 창에 보일 것, POST { requestId, base, instance,
        // name, confirmed? } 는 연결 만들기다. 주소는 받지 않는다(몸에 있어도 읽지 않는다). AI 키는 코어가 person_only 로 거절한다.
        // POST { action: 'disconnect', instance, name? } 는 이 작업의 저장소에서 그 연결의 로그아웃이다(032 46.5절). 사람 키만 된다
        if (req.method === 'GET') return json(res, 200, await external.state(ctx, { instance: url.searchParams.get('instance'), name: url.searchParams.get('name') }));
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { action?: unknown; requestId?: unknown; base?: unknown; instance?: unknown; name?: unknown; confirmed?: unknown };
        if (b.action === 'disconnect') return json(res, 200, await external.disconnect(ctx, { instance: b.instance, name: b.name } as ExternalDisconnectRequest));
        if (b.action !== undefined && b.action !== 'connect') throw new AicError('INVALID_INPUT', 'action is connect or disconnect');
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        return json(res, 200, await external.connect(ctx, { requestId, base: b.base, instance: b.instance, name: b.name, confirmed: b.confirmed } as ExternalConnectRequest));
      }
      case 'relay': {
        // 중개기(relay.md). 모두 사람 키로만 되고 AI 키는 코어가 person_only 로 거절한다. MCP 에는 이 길이 없다.
        // GET ?instance=&name= 은 호스트의 확인 창에 보일 것(프로세스를 띄워 describe 나 tools/list 를 읽는다).
        // POST { action: 'call', instance, name, call, input } 는 화면의 relayCall 이다. 호스트가 요청을 끊으면(화면이 닫힘) 코어가 호출을 취소한다.
        // POST { action: 'approve', instance, name, digest, tools? } 는 사람이 확인 창에서 [연결] 을 누른 것이다.
        // POST { action: 'disconnect', connection } 는 화면 표시의 [끊기] 다.
        // 확인 창(이 컴퓨터에서 실행할 명령을 보인다)과 [연결] 은 이 컴퓨터의 참여자만 한다. 이 컴퓨터에서 프로그램을 돌리게 허락하는 일이기 때문이다
        // (draft_participant_cursor.md 2.3절). 이미 허락한 중개기의 호출과 [끊기] 는 플러그인 화면의 일이라 원격에게도 둔다
        if (req.method === 'GET') {
          if (ctx.local === false) return localOnly(res);
          return json(res, 200, await relays.view(ctx, { instance: url.searchParams.get('instance'), name: url.searchParams.get('name') }));
        }
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { action?: unknown; instance?: unknown; name?: unknown; call?: unknown; input?: unknown; digest?: unknown; tools?: unknown; connection?: unknown };
        if (b.action === 'approve' && ctx.local === false) return localOnly(res);
        if (b.action === 'call') {
          const gone = new AbortController();
          res.on('close', () => {
            if (!res.writableFinished) gone.abort();
          });
          return json(res, 200, await relays.call(ctx, { instance: b.instance, name: b.name, action: b.call, input: b.input }, gone.signal));
        }
        if (b.action === 'approve') return json(res, 200, await relays.approve(ctx, { instance: b.instance, name: b.name, digest: b.digest, tools: b.tools }));
        if (b.action === 'disconnect') return json(res, 200, await relays.disconnect(ctx, { connection: b.connection }));
        throw new AicError('INVALID_INPUT', 'action is call, approve or disconnect');
      }
      case 'relays':
        // 화면 표시(relay.md 6절). 이 작업의 화면이 지금 프로세스에서 부른 중개기들이다. 사람 키로만 된다
        return json(res, 200, await relays.bar(ctx));
      case 'relay-log':
        // 이 작업의 중개기 호출 기록(relay.md 7절). 크기와 해시만 있고 내용은 없다. 사람 키로만 되고 AI 에게는 보이지 않는다
        return json(res, 200, await relays.logLines(ctx));
      case 'link-lights':
        // 위쪽 줄의 외부 연결 표시(external-links.md 11절 6번). 이 작업의 화면이 manifest 로 밝힌 연결과 지금 주고받는 연결이다. 사람 키로만 된다
        return json(res, 200, await links.lights(ctx));
      case 'switch': {
        // { to, base } 는 사람의 제안이고, { proposal, action, base } 는 띠의 답이다. base 는 화면이 마지막으로 다시 읽고 그린 revision 이다.
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const b = (await body(req)) as { requestId?: string; base?: string; to?: string; reason?: string; proposal?: string; action?: SwitchAction };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        const to = b.to;
        if (to !== undefined) return json(res, 200, await wrote(ctx, (c) => switches.propose(c, { requestId, base: b.base as string, to, ...(b.reason ? { reason: b.reason } : {}) })));
        return json(res, 200, await wrote(ctx, (c) => switches.act(c, { requestId, base: b.base as string, proposal: b.proposal as string, action: b.action as SwitchAction })));
      }
      case 'cursor': {
        // 화면의 커서 버튼(032 33절, 47절). take 는 [Force take back], edit 는 [Edit], done 은 [Done], allow 와 decline 은 쥔 사람의 답이고
        // { request } 로 요청을 고른다. cancel 은 자기 요청을 거둔다. editing 은 쥔 사람의 화면이 고치는 기미를 알린다. 사람 키로만 받는다(코어가 본다). 저장하지 않는 상태라 기준이 없다.
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const b = (await body(req)) as { action?: unknown; request?: unknown };
        if (b.action === 'take') return json(res, 200, await engine.takeCursorBack(ctx));
        if (b.action === 'edit' || b.action === 'done' || b.action === 'allow' || b.action === 'decline' || b.action === 'cancel' || b.action === 'editing') {
          return json(res, 200, await engine.cursorAction(ctx, { action: b.action, ...(typeof b.request === 'string' ? { request: b.request } : {}) }));
        }
        throw new AicError('INVALID_INPUT', 'action is take, edit, done, allow, decline, cancel or editing');
      }
      case 'turns': {
        // 여러 AI 대화의 번갈아 쓰기(turn-taking.md 6절, 9절). GET 은 { turns } 이고 토론이 없으면 null 이다.
        // POST { action: start | decline | stop | drop | skip | back | more | assign | retry, id, rounds?, member?, chat?, background?, model?, effort?, seen? }. id 와 seen 은 GET 이 준 것이다. 모두 바뀐 뒤의 turns 를
        // 답한다. POST { action: open, instance, topic, lead, members: [{ ref, name }], rounds? } 는 사람이 고른 대화들로 바로 시작한다. lead, ref, chat 은
        // turn-chats 가 준 ref 다. start 의 make: true 는 함께 작업의 폴더와 명령을 보여 준 창이라는 표시다. start 와 open 의 talk 는 사람이 창에서 정한 맥락이고(protocol 의 TalkChoice), setup 은 창에 보인 맡은 일과 규칙이다(TurnSetup).
        // drop 은 시작 전과 도는 토론에서 참가자를 빼고, skip 은 도는 토론에서 기다리던 참가자의 이번 차례를 건너뛰고, back 은 도는 토론에서 빠진 참가자를 다시 넣는다. 셋 다 { id, member } 다.
        // more 는 도는 동안 AI 마다 답하는 횟수를 rounds 만큼 늘린다. { id, rounds, from } 이고 from 은 화면이 보인 지금의 횟수다.
        // assign 은 chat 대신 background: 'claude' | 'codex' 로 백그라운드 AI 를 넣는다. model 과 effort 는 고른 것만 준다. retry 는 실행이 실패해 멈춘 백그라운드 참가자를 다시 켠다.
        // start와 retry는 화면에 보인 요금 방식(pays), 배정별 허락(permissions), 설정 확인 값(seen)을 받는다.
        // check-folder는 실제 경로를 확인하고 revoke는 한 역할의 허락을 취소한다. 모두 이 컴퓨터의 사람만 할 수 있다.
        // GET ?talks=1 은 끝난 토론의 기록까지 준다(TalksRead). 이 컴퓨터의 사람만이다
        // 사람만 읽고 누른다. AI 의 요청은 apply_operation 의 turn 이고, AI 가 스스로 시작하지 못하게 한다. 원격 사람은 줄인 모양(limited: true)을
        // 읽고 멈추기만 한다
        if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person reads and starts, declines or stops an AI discussion, on the AIC screen', 'person_only');
        const view = () => json(res, 200, ctx.local === false ? { ok: true, turns: turns.limitedView(ctx.documentId), limited: true } : { ok: true, turns: turns.view(ctx.documentId) });
        if (req.method === 'GET' && url.searchParams.get('talks') === '1') {
          if (ctx.local === false) return localOnly(res);
          const { talks } = await reads.readTalks(ctx);
          return json(res, 200, { ok: true, turns: turns.view(ctx.documentId), talks: talkRows(talks), unrecorded: !talks.some((t) => !t.imported) && turns.talkedBefore(ctx.documentId) });
        }
        if (req.method === 'GET') return view();
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { action?: unknown; talk?: unknown; setup?: unknown; id?: unknown; rounds?: unknown; member?: unknown; seen?: unknown; chat?: unknown; instance?: unknown; topic?: unknown; lead?: unknown; members?: unknown; make?: unknown; background?: unknown; model?: unknown; effort?: unknown; pays?: unknown; from?: unknown; permissions?: unknown; folder?: unknown };
        if (ctx.local === false && b.action !== 'stop') return localOnly(res);
        if (b.action === 'check-folder') {
          if (typeof b.folder !== 'string') throw new AicError('INVALID_INPUT', 'Enter a folder to check.');
          return json(res, 200, { ok: true, folder: turns.checkBackgroundFolder(b.folder) });
        }
        const pays = typeof b.pays === 'object' && b.pays !== null ? { pays: b.pays as Record<string, unknown> } : {};
        const goodRounds = () => {
          const rounds = personRounds(b.rounds);
          return rounds === undefined ? {} : { rounds };
        };
        /** 이 토론이 쓰는 팀을 목록의 맨 앞으로 옮긴다. */
        const usedTeam = () => {
          const { team } = turns.view(ctx.documentId) ?? {};
          if (team !== undefined) teams.used(team);
        };
        if (b.action === 'open') {
          const { instance, topic, lead, members } = b;
          if (typeof instance !== 'string' || !instance) throw new AicError('INVALID_INPUT', 'instance is the id of the screen for the discussion');
          if (typeof topic !== 'string') throw new AicError('INVALID_INPUT', 'topic is text');
          const isMember = (m: unknown): m is { ref: string; name: string } => typeof (m as { ref?: unknown } | null)?.ref === 'string' && typeof (m as { name?: unknown }).name === 'string';
          if (typeof lead !== 'string' || !Array.isArray(members) || !members.every(isMember)) throw new AicError('INVALID_INPUT', 'lead is a ref and members is a list of { ref, name }');
          const rounds = goodRounds();
          const choice = talkChoice(b.talk);
          const setup = turnSetup(b.setup);
          const chats = await turnChats(ctx.documentId);
          await turns.open(ctx.documentId, {
            topic,
            instance,
            ...rounds,
            ...(choice ? { choice } : {}),
            ...(setup ? { setup } : {}),
            lead: pickedChat(chats, lead),
            members: members.map((m) => ({ ...pickedChat(chats, m.ref), name: m.name })),
            work: () =>
              engine.storage.transaction(
                ctx.documentId,
                async (tx) => {
                  const row = await tx.document();
                  if (!row) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
                  // 이 작업의, 글을 쓸 수 있는 화면인지 본다
                  await engine.writeTarget(tx, instance);
                  return {
                    latest: (await tx.latestRevision())!,
                    storage: starts.places.route(ctx.documentId).slot.name,
                    createdAt: row.createdAt,
                    people: (await tx.participants()).filter((p) => p.kind === 'human').map((p) => p.name),
                    talks: await talkViews(tx),
                  };
                },
                { readOnly: true },
              ),
          });
          // AI 들에게 쓰라고 한 것이므로 이 사람이 쥐고 있던 커서를 돌려준다. 두면 여는 글부터 막힌다
          engine.cursors.giveBack(ctx.documentId, ctx.participant);
          usedTeam();
          return view();
        }
        if (typeof b.id !== 'string' || !b.id) throw new AicError('INVALID_INPUT', 'id is the discussion id the screen shows');
        if (b.action === 'start') {
          const rounds = goodRounds();
          if (typeof b.seen !== 'string') throw new AicError('INVALID_INPUT', 'seen is what GET turns gave');
          const choice = talkChoice(b.talk);
          const setup = turnSetup(b.setup);
          const now = await engine.storage.transaction(ctx.documentId, async (tx) => ({ latest: (await tx.latestRevision())!, talks: choice ? await talkViews(tx) : [] }), { readOnly: true });
          const background = await runs.status(turns.runEngines(ctx.documentId), true);
          turns.start(ctx.documentId, { id: b.id, seen: b.seen, background, permissions: b.permissions, ...pays, ...now, ...rounds, ...(choice ? { choice } : {}), ...(setup ? { setup } : {}), make: b.make === true });
          usedTeam();
        } else if (b.action === 'decline') turns.decline(ctx.documentId, b.id);
        else if (b.action === 'stop') turns.stop(ctx.documentId, b.id);
        else if (b.action === 'drop') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'member is the name of the member to take out');
          turns.drop(ctx.documentId, b.id, b.member);
        } else if (b.action === 'skip') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'member is the name of the member to skip this time');
          turns.skip(ctx.documentId, b.id, b.member);
        } else if (b.action === 'back') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'member is the name of the member to put back');
          turns.back(ctx.documentId, b.id, b.member);
        } else if (b.action === 'more') turns.more(ctx.documentId, { id: b.id, rounds: b.rounds, from: b.from });
        else if (b.action === 'assign') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'member is the name of the role');
          if (typeof b.seen !== 'string') throw new AicError('INVALID_INPUT', 'seen is what GET turns gave');
          if (b.background === undefined) turns.assign(ctx.documentId, { id: b.id, member: b.member, seen: b.seen, to: pickedChat(await turnChats(ctx.documentId), b.chat) });
          else {
            const engine = BACKGROUND_ENGINES.find((x) => x === b.background);
            const { model, effort } = b;
            const optional = (v: unknown): v is string | undefined => v === undefined || (typeof v === 'string' && v !== '');
            if (!engine || b.chat !== undefined || !optional(model) || !optional(effort)) throw new AicError('INVALID_INPUT', 'background is "claude" or "codex", and is given instead of chat. model and effort are text, or left out for the default');
            const to = { engine, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
            turns.assign(ctx.documentId, { id: b.id, member: b.member, seen: b.seen, to, background: await runs.status([engine], true) });
          }
        } else if (b.action === 'revoke') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'Choose a role to revoke.');
          turns.revokeRun(ctx.documentId, b.id, b.member, b.seen);
        } else if (b.action === 'retry') {
          if (typeof b.member !== 'string') throw new AicError('INVALID_INPUT', 'member is the name of the background member to run again');
          turns.retryRun(ctx.documentId, { id: b.id, member: b.member, background: await runs.status(turns.runEngines(ctx.documentId, b.member), true), ...pays, permissions: b.permissions, seen: b.seen });
        } else throw new AicError('INVALID_INPUT', 'action is open, start, decline, stop, drop, skip, back, more, assign, check-folder, revoke or retry');
        return view();
      }
      case 'routine-run':
      case 'routine-roles': {
        if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person on this computer chooses routine roles.', 'person_only');
        if (ctx.local === false || participant !== HUMAN_ID) return localOnly(res);
        const instance = url.searchParams.get('instance'), record = url.searchParams.get('record'), role = url.searchParams.get('role');
        if (!instance || !record) throw new AicError('INVALID_INPUT', 'Select a saved routine on this screen.');
        const target = {document: ctx.documentId, instance, record};
        if (m[2] === 'routine-run') {
          if (req.method === 'GET') {
            const q = url.searchParams;
            return json(res, 200, { ok: true, ...(await routines.status(target, q.get('since'), q.get('past'), q.get('step'), q.get('lap'))) });
          }
          if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
          return json(res, 200, { ok: true, ...(await routines.act(target, await body(req))) });
        }
        if (req.method === 'GET') return json(res, 200, {ok: true, ...(await routineRoles.view(target, role, url.searchParams.has('fresh')))});
        if (req.method !== 'POST') return json(res, 405, {error: 'GET or POST'});
        if (!role) throw new AicError('INVALID_INPUT', 'Choose a role.');
        const b = (await body(req)) as {action?: unknown; seen?: unknown; chat?: unknown; allow?: unknown; folder?: unknown} | null;
        if (!b) throw new AicError('INVALID_INPUT', 'Choose an action.');
        if (b.action === 'check-folder' && typeof b.folder === 'string') return json(res, 200, {ok: true, folder: turns.checkBackgroundFolder(b.folder)});
        const result = await routineRoles.act({...target, role}, b);
        return json(res, 200, {ok: true, ...result});
      }
      case 'turn-chats': {
        // 토론에 넣을 수 있는, 지금 열려 있는 대화(turn-taking.md 6절). 다른 작업의 이름도 있어 이 컴퓨터의 사람에게만 준다
        if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person picks the chats of a discussion, on the AIC screen', 'person_only');
        if (ctx.local === false) return localOnly(res);
        if (req.method !== 'GET') return json(res, 405, { error: 'GET' });
        const chats = await turnChats(ctx.documentId);
        // 앞 토론의 대화 가운데 닫힌 것. 화면이 채우지 못한 역할을 말하는 데 쓴다
        const closed = receivers.lastTalk(ctx.documentId).filter((p) => !chats.some((c) => c.chat === p.chat)).map(partView);
        const team = url.searchParams.get('team');
        return json(res, 200, { ok: true, chats: chats.map((c) => c.view), closed, background: runs.choices(), ...(team === null ? {} : { fill: teamFill(ctx.documentId, team, chats) }) });
      }
      case 'receiver': {
        // 사람이 화면에서 보낸 것을 받을 대화(chat-receiver.md 5절). GET 은 ReceiverView, POST { chat } 은 목록의 열쇠를 고르거나 null 로 자동에 맡기고 같은 모양을
        // 답한다. 이 컴퓨터의 사람만이다. AI 는 join_work 로 등록만 한다
        if (await isAi(participant)) throw new AicError('PERMISSION_DENIED', 'Only the person chooses which chat receives what they send, on the AIC screen. A chat registers itself with join_work', 'person_only');
        if (ctx.local === false) return localOnly(res);
        const known = await engine.storage.transaction(ctx.documentId, (tx) => tx.documentExists(), { readOnly: true });
        if (!known) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (req.method === 'GET') return json(res, 200, { ok: true, ...receiverView(ctx.documentId) });
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { chat?: unknown } | null;
        if (b?.chat !== null && (typeof b?.chat !== 'string' || b.chat === '')) throw new AicError('INVALID_INPUT', 'chat is an id of the list, or null for automatic');
        // 목록에 보이는 것만 받는다. 그사이 닫혀 목록에서 빠졌으면 화면이 목록을 다시 읽는다
        const chat = b.chat === null || !receiverView(ctx.documentId).chats.some((c) => c.id === b.chat) ? null : receivers.chatOf(ctx.documentId, b.chat as string);
        if (b.chat !== null && chat === null) throw new AicError('INVALID_STATE', 'This chat is not in the list of this work any more. Nothing changed. Read the list again', 'receiver_gone');
        if (chat !== null) await readCreated(ctx.documentId);
        chooseReceiver(ctx.documentId, chat);
        return json(res, 200, { ok: true, ...receiverView(ctx.documentId) });
      }
      case 'memos': {
        // 메모함은 플러그인 없이 읽는다(029 4.1절). ids 를 주면 그 메모들을, 주지 않으면 메모함 전체를 돌려준다. brief=1 이면 작업 개요도
        // 싣는다. 호스트 화면의 메모함만 준다. 플러그인 화면의 readMemos 는 주지 않는다(draft_work_reading_note.md 8절)
        const ids = url.searchParams.get('ids');
        const brief = url.searchParams.get('brief') === '1';
        return json(res, 200, { ok: true, ...(await reads.readMemos(ctx, ids ? ids.split(',').filter(Boolean) : null, brief ? { brief } : {})) });
      }
      case 'questions': {
        // 질문함(questions.md 3절). 사람의 화면만 쓴다. GET 은 질문과 답 모두, POST { requestId, base, steps } 는 core.question.* 조작이다. POST 의 답은 조작의
        // 답에 delivery(will_wake, next_turn, saved)와 읽을 대화의 앱(reader)을 더한 것이다
        if (await isAi(participant)) return json(res, 403, { error: 'The question box of the screen is for people. The AI uses core.question. operations with apply_operation' });
        if (req.method === 'GET') return json(res, 200, { ok: true, ...(await reads.readQuestions(ctx)) });
        if (req.method !== 'POST') return json(res, 405, { error: 'GET or POST' });
        const b = (await body(req)) as { requestId?: unknown; base?: unknown; steps?: unknown };
        if (!Array.isArray(b.steps) || b.steps.length === 0 || !b.steps.every((s) => isQuestionOp((s as { op?: unknown } | null)?.op))) throw new AicError('INVALID_INPUT', 'steps is a list of core.question. operations', 'question_only');
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        const out = await engine.apply(
          {
            ...ctx,
            onQuestions: (effects, createdAt) => {
              questions.saved(ctx.documentId, { storage: starts.places.route(ctx.documentId).slot.name, createdAt, chat: null }, effects);
              for (const line of screenAnswerLog(ctx.documentId, participant, effects)) log(line);
            },
          },
          { requestId, base: b.base as string, steps: b.steps as OperationRequest['steps'] },
        );
        return json(res, 200, out.ok ? { ...out, ...questions.deliveryOf(ctx.documentId, out.created) } : out);
      }
      case 'record-links': {
        // 사람 화면의 링크 칸(rawdev 2026-12-11). 고른 record 에서 나가는 링크와 들어오는 링크다. 읽기만 하고 만들고 지우는 것은 AI 가 한다.
        // 외부 연결의 링크(link-*)와 헷갈리지 않게 record-links 로 둔다
        const record = url.searchParams.get('record');
        if (!record) throw new AicError('INVALID_INPUT', 'record is required');
        return json(res, 200, { ok: true, ...(await reads.readRecordLinks(ctx, record)) });
      }
      case 'screen-links': {
        // 플러그인 화면이 자기 record 안에 보이는 링크(rawdev 2026-12-11). instance 는 그 화면이고, record 를 주면 그 record 의 링크를 대상의 글과 함께 준다
        const instance = url.searchParams.get('instance');
        if (!instance) throw new AicError('INVALID_INPUT', 'instance is required');
        return json(res, 200, { ok: true, ...(await reads.readScreenLinks(ctx, instance, url.searchParams.get('record') || null)) });
      }
      case 'changes':
        return json(res, 200, { ok: true, ...(await reads.readChanges(ctx, url.searchParams.get('since'))) });
      case 'watch-waiting':
      case 'waiting':
        // aic watch 가 깨울 때 싣는 답의 재료(032 22절 1번). 요청한 참여자 기준이다.
        // 사람의 지금 선택은 요청한 참여자가 read_selection 으로 아직 읽지 않았고 이 코어로 보낸 것일 때만 싣는다.
        // 열린 옮기기 제안(proposal)도 함께 싣고, 모두 잠금을 기다리지 않는 읽기 전용 저장 작업 하나로 읽는다. aic watch 가 /instances 를 따로 읽지 않는다.
        {
          const { selection: sel, ...waiting } = await readSent(ctx);
          const fresh = sel && activity.wakesFor(ctx.documentId, ctx.participant, sel.id) ? sel : null;
          // 요청한 참여자가 연 시작할 작업의 결과(032 2.4절 5번). 한 번만 싣는다. 그 watch 의 대화가 연 것만이다(rawdev 2026-12-09). 같은 AI 키의 다른
          // 대화가 연 시작의 결과로 이 대화를 깨우거나 그 작업으로 옮기지 않는다. thread 는 Codex 대화의 watcher 가 붙인다
          const { thread, chat, turn: turnChat, inbox } = watcherOf(req, url, participant);
          const p = waiting.proposal;
          // 사람의 선택과 옮기기 제안은 받을 대화에만 준다(chat-receiver.md 2절)
          const watcher: Watcher = { local: ctx.local !== false, turn: turnChat, thread, inbox };
          /**
           * 깨우는 글에 실을 사람의 말을 붙인다(questions.md 4절). 읽지 못하면 id 만 준다. words=1 을 붙이지 않은 읽기에도 id 만 준다. 옛 Codex watcher 는 받은
           * 칸을 모두 codex-watch.sqlite 에 적어 말이 파일에 남는다.
           */
          const withWords = async (q: WaitingQuestions | null): Promise<WaitingQuestions | null> => {
            if (!q || url.searchParams.get('words') !== '1') return q;
            const read = await reads.readQuestions(ctx, true).catch(() => null);
            return read ? { ...q, words: questions.wordsFor(ctx.documentId, q.ids, read.questions) } : q;
          };
          const got = (kind: NoticeKind) =>
            kind === 'switch' ? !!p && receives(ctx.documentId, watcher, kind, switchKey(p), fromElsewhere(p)) : !!fresh && receives(ctx.documentId, watcher, kind, `selection ${fresh.id}`, fresh.remote === true);
          // bridge 가 스스로 깨우는 대화의 aic watch 에는 아무것도 주지 않는다. 그 명령은 끝난다
          if (chat && !inbox && bridges.alive(chat)) return json(res, 200, { ok: true, ...waiting, proposal: null, selection: null, turn: null, questions: null, start: null, cursor: null, inbox: true });
          if (inbox && turnChat && m[2] === 'watch-waiting') {
            // aic bridge 는 넣은 알림을 기억하고 처리될 때까지 본다. 처리하지 않은 알림 하나가 다른 알림을 막지 않게 모두 함께 싣는다
            return json(res, 200, {
              ok: true,
              ...waiting,
              proposal: got('switch') ? p : null,
              selection: got('selection') ? fresh : null,
              turn: turns.waitingFor(ctx.documentId, turnChat),
              routine: routines.dispatch.waiting(turnChat, ctx.documentId)?.request ?? null,
              questions: await withWords(questions.waitingFor(ctx.documentId, turnChat, false)),
              cursor: engine.cursors.allowedWake(ctx.documentId, ctx.participant, cursorOwner(ctx.participant, null, chat), false),
              start: startFor(starts.outcomeFor(ctx.participant, false, (opener) => opener?.chat === chat), ctx.local !== false),
            });
          }
          const mine = startOwner(thread, chat);
          // 이 대화의 차례(turn-taking.md 5절). 한 번에 하나만 깨우므로, 차례가 있으면 한 번만 주는 것(시작의 결과, 넘어온 커서)은 가져가지 않고 다음에 준다.
          const turn = turnChat ? turns.waitingFor(ctx.documentId, turnChat) : null;
          const sent = { switch: got('switch'), selection: got('selection') };
          if (thread && turnChat) for (const kind of ['switch', 'selection'] as const) if (sent[kind] && codexHanded.get(`${kind} ${ctx.documentId}`)?.chat !== turnChat) codexHanded.set(`${kind} ${ctx.documentId}`, { chat: turnChat, at: Date.now() });
          // remote 는 이 컴퓨터의 AI 에게만 맞는 표시다. 다른 컴퓨터의 AI 에게는 누구의 사용자인지 모른다고 적고 말을 싣는 칸을 뺀다
          const { records: _records, recordCount: _recordCount, remote: _remote, ...unsure } = fresh ?? ({} as WaitingSelection);
          const shown = fresh && !watcher.local ? { ...unsure, elsewhere: true as const } : fresh;
          const given = { ...waiting, proposal: sent.switch ? p : null, selection: sent.selection ? shown : null, ...(turnChat ? { turn, questions: null } : {}) };
          if (turn) return json(res, 200, { ok: true, ...given, start: null, cursor: null });
          const routine = turnChat && routines.dispatch.waiting(turnChat, ctx.documentId);
          if (routine) return json(res, 200, { ok: true, ...given, routine: routine.request, start: null, cursor: null });
          // 질문함의 답과 사람의 질문(questions.md 4절). 차례처럼 한 번에 하나만 깨우므로 있으면 시작의 결과와 커서는 다음에 준다
          const asked = turnChat ? await withWords(questions.waitingFor(ctx.documentId, turnChat, m[2] === 'waiting')) : null;
          if (asked) return json(res, 200, { ok: true, ...given, start: null, cursor: null, questions: asked });
          // [Allow] 로 이 watch 의 대화에 넘어온 커서(rawdev 2026-12-09). aic watch(/waiting)는 한 번만 가져가고, Codex 의 watcher(/watch-waiting)는
          // 그 대화가 이 작업에 요청을 보내 사라질 때까지 본다
          const cursor = engine.cursors.allowedWake(ctx.documentId, ctx.participant, cursorOwner(ctx.participant, thread, chat), m[2] === 'waiting');
          const start = startFor(starts.outcomeFor(ctx.participant, m[2] === 'waiting', mine), ctx.local !== false);
          return json(res, 200, { ok: true, ...given, start, cursor });
        }
      case 'activity': {
        // 화면의 기다림 상자(032 22절 4번). 이 작업의 AI 참여자마다 메모리의 활동을 붙인다.
        // 그 AI 의 watch 가 다른 작업을 지켜보고 있으면 그 작업의 id 와 이름도 붙인다(rawdev 2026-12-07). 이름은 그때만 작업 목록에서 읽는다.
        // 다른 작업의 이름이므로 이 컴퓨터의 참여자에게만 싣는다. 원격 참여자는 그 작업에 들지 않았을 수 있다(draft_participant_cursor.md 2.3절)
        // 지켜보기가 대화창을 깨울 수 있는지 가르는 재료(wakes, 2026-12-08)도 이 컴퓨터의 참여자에게만 싣는다. Codex 대화 번호와 watcher 의 글은 이
        // 컴퓨터의 것이다
        let titles: Map<string, string> | null = null;
        const ai: AiActivityView[] = [];
        for (const a of await reads.aiParticipants(ctx)) {
          const other = ctx.local !== false ? activity.watchingElsewhere(ctx.documentId, a.participant) : null;
          if (other) titles ??= new Map((await engine.storage.listDocuments()).map((d) => [d.id, d.title]));
          ai.push({
            ...a,
            ...activity.view(ctx.documentId, a.participant),
            watchingOther: other ? { id: other, title: titles?.get(other) ?? other } : null,
            ...(ctx.local !== false ? { wakes: wakesOf(ctx.documentId, a.participant) } : {}),
          });
        }
        return json(res, 200, { ok: true, ai });
      }
      case 'history':
        return json(res, 200, { ok: true, ...(await reads.readHistory(ctx, url.searchParams.get('at') ?? '')) });
      case 'operations': {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const input = (await body(req)) as OperationRequest;
        // 플러그인 화면이 이 주소로 조작을 보낸다. 화면의 코드가 사람의 이름으로 질문에 답하지 못하게 누가 보내든 막는다(questions.md 3절)
        if (Array.isArray(input.steps) && input.steps.some((s) => isQuestionOp(s?.op))) {
          return json(res, 200, await engine.failure(ctx, new AicError('PERMISSION_DENIED', 'core.question. operations are not accepted here. People use the question tab of the AIC screen and an AI uses apply_operation. Nothing was saved', 'question_route')));
        }
        return json(res, 200, await wrote(ctx, (c) => engine.apply(c, input)));
      }
      case 'restore': {
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        const input = (await body(req)) as { requestId: string; base: string; to: string };
        return json(res, 200, await wrote(ctx, (c) => engine.restore(c, input)));
      }
      case 'undo':
      case 'redo': {
        // 사람의 되돌리기와 다시 하기(032 42.4절). { requestId, base, instance } 이고 사람 키만 받는다. AI 키는 화면 지우기처럼 403 이고 AI 는
        // restore 를 쓴다. 엔진도 참여자가 사람인지 다시 본다
        if (req.method !== 'POST') return json(res, 405, { error: 'POST' });
        if (await isAi(participant)) return json(res, 403, { error: 'The person does undo and redo on the screen. The AI uses restore' });
        const b = (await body(req)) as { requestId?: string; base?: string; instance?: string };
        const requestId = typeof b.requestId === 'string' && b.requestId !== '' ? b.requestId : randomUUID();
        const input = { requestId, base: b.base as string, instance: b.instance as string };
        return json(res, 200, await wrote(ctx, (c) => (m[2] === 'undo' ? undos.undo(c, input) : undos.redo(c, input))));
      }
      case 'undo-state': {
        // 그 화면에서 되돌리거나 다시 할 수 있는지와 다음 단계의 요약(032 42.4절 4번). instance 를 빼면 편집 인스턴스다. 사람 키만 받는다
        if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads the undo state' });
        return json(res, 200, await undos.state(ctx, url.searchParams.get('instance')));
      }
      case 'show': {
        // AI 가 보인 것 가운데 2분이 지나지 않은 것(draft_ai_show_on_screen.md 4절 3번). 나중에 연 화면과 다시 붙은 화면이 띠로 보인다.
        // 나중의 것이 앞이다. 사람 키만 받는다. 작업이 없으면 다른 읽기처럼 TARGET_NOT_FOUND 로 거절한다
        if (req.method !== 'GET') return json(res, 405, { error: 'GET' });
        if (await isAi(participant)) return json(res, 403, { error: 'Only the person\'s screen reads what the AI showed' });
        const known = await engine.storage.transaction(ctx.documentId, (tx) => tx.documentExists(), { readOnly: true });
        if (!known) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        return json(res, 200, { ok: true, showings: showings.recent(ctx.documentId) });
      }
      case 'events': {
        // AI 키의 연결이 열려 있는 동안 그 AI 가 지켜보는 것으로 본다(032 22절 2번). 사람 키의 연결은 넣지 않는다.
        const ai = await isAi(participant);
        if (req.socket.destroyed) return undefined;
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(': connected\n\n');
        const set = listeners.get(ctx.documentId) ?? new Set();
        listeners.set(ctx.documentId, set);
        set.add(res);
        req.on('close', () => set.delete(res));
        keepStream(participant, res);
        // 사람 키의 연결은 그 작업의 사람 화면이 열려 있다는 표시다. 중개기는 이 동안에만 부른다(relay.md 5절 2번).
        // 그 사람이 작업에 붙어 있다는 표시이기도 하다(032 47절). 한 사람의 화면이 여럿이어도 하나이고, 처음 열고 마지막을 닫을 때 presence 알림이 간다
        if (!ai) {
          const open = personScreens.get(ctx.documentId) ?? new Set();
          personScreens.set(ctx.documentId, open);
          open.add(res);
          const detach = engine.presence.attach(ctx.documentId, participant);
          res.on('close', () => {
            open.delete(res);
            detach();
          });
          // 이 컴퓨터의 사람이 그 작업을 화면에서 열었다. 아직 따라갈 작업이 없는 watch 가 마지막으로 연 작업을 지켜본다(rawdev 2026-12-07)
          if (participant === HUMAN_ID) {
            openOwnScreen(ctx.documentId, res);
            startChosenAgain(ctx.documentId);
            if (!receiverSeen.has(ctx.documentId)) receiverSeen.set(ctx.documentId, receiverKey(ctx.documentId));
          }
        }
        if (ai) {
          // Codex 대화의 watcher(aic watch --thread)는 ?watch=codex&thread=<대화 번호> 를 붙여 연다(2026-12-08). 붙이지 않은 것은 aic watch 다.
          // 화면의 눈 아이콘이 둘을 가른다. 옛 watcher 는 붙이지 않으므로 aic watch 로 보인다
          const thread = (url.searchParams.get('thread') ?? '').toLowerCase();
          const codex = url.searchParams.get('watch') === 'codex' && CODEX_THREAD.test(thread) ? thread : undefined;
          // aic watch --chat 은 ?chat=<대화 번호> 를 붙인다. 그 대화를 이 작업에서 깨울 수 있다는 표시다(turn-taking.md 4절)
          const watcher = watcherOf(req, url, participant);
          keepWindow(watcher, res);
          // aic bridge 의 지켜보기(wake=inbox)는 aic watch 와 따로 적는다
          const inbox = watcher.inbox ? watcher.chat! : undefined;
          const chat = inbox ? undefined : (watcher.chat ?? undefined);
          if (ctx.local !== false) {
            watchStreams.add(res);
            res.on('close', () => watchStreams.delete(res));
          }
          if (inbox) res.on('close', bridges.open(inbox, ctx.documentId));
          const reachChanged = () => {
            receiverSoon();
            if (chat) turnReachChanged((c) => c.documentId === ctx.documentId && c.chat === `claude:${chat}`);
          };
          activity.open(ctx.documentId, participant, codex, chat, inbox);
          reachChanged();
          res.on('close', () => {
            set.delete(res);
            activity.close(ctx.documentId, participant, codex, chat, inbox);
            reachChanged();
          });
        }
        return undefined;
      }
    }
    return undefined;
  };

  /**
   * 승인 서버에서 돌아오는 주소(032 31.6절, 10.3절). 키 없이 열린다. 기다리는 승인 요청의 state 가 맞을 때만 토큰을 적고, 응답은 한
   * 줄이며 비밀값과 바깥 글(승인 서버의 error_description 같은 것)을 싣지 않는다.
   */
  const handleCallback = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
    const done = req.method === 'GET' ? await links.oauthCallback(url.searchParams) : false;
    res.writeHead(done ? 200 : 400, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CALLBACK_CSP,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    const language = languages.language;
    const line = CALLBACK_TEXT[language] ?? CALLBACK_TEXT.en;
    res.end(`<!doctype html><html lang="${language}"><meta charset="utf-8"><title>AIC</title><p>${done ? line.done : line.failed}</p>`);
  };

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://local');
    // 돌아오는 주소는 승인 서버의 화면에서 브라우저가 이끌려 오므로 Origin 은 보지 않는다. Host 는 다른 주소를 막으려고 본다. state 가
    // 맞지 않으면 아무것도 쓰지 않으므로 다른 사이트가 이 주소를 열게 해도 쓸 것이 없다.
    // 내부망 연결을 켰어도 이 컴퓨터의 Host 만 받는다. 외부 연결 로그인은 코어가 도는 컴퓨터의 브라우저에서 한다(install-and-cli.md 12절 3번)
    if (url.pathname === '/oauth/callback') {
      const wrongHost = checkLocalRequest({ host: req.headers.host }, port);
      if (wrongHost) return json(res, 403, { error: wrongHost });
      return handleCallback(req, res, url);
    }
    const refused = checkLocalRequest({ origin: req.headers.origin, host: req.headers.host }, port, lan.on);
    if (refused) return json(res, 403, { error: refused });

    // 화면 파일에는 작업의 내용이 없다. 내용은 키를 단 API 로만 나간다.
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return sendIndex(res);
    if (req.method === 'GET' && url.pathname === '/host.js') return sendFile(res, path.join(hostUiDir, 'host.js'), HOST_CSP);
    // 영어 화면의 사전. 한국어 원문을 열쇠로 한 글 묶음이고 host.js 앞에 읽는다
    if (req.method === 'GET' && url.pathname === '/lang-en.js') return sendFile(res, path.join(hostUiDir, 'lang-en.js'), HOST_CSP);
    // 휴대폰에서 접속하기 창의 QR 코드를 이 브라우저 안에서 만든다. 바깥 서비스에 주소(사람의 접속 구분자가 든다)를 보내지 않는다
    if (req.method === 'GET' && url.pathname === '/qr.js') return sendFile(res, path.join(hostUiDir, 'qr.js'), HOST_CSP);
    const pluginFile = /^\/plugin\/([^/]+)\/ui\/([\w.-]+)$/.exec(url.pathname);
    if (req.method === 'GET' && pluginFile) {
      const plugin = plugins.get(decodeURIComponent(pluginFile[1]));
      if (!plugin?.dir) return json(res, 404, { error: 'not found' });
      // 알림으로 막은 플러그인(036 18절)의 화면 파일은 내주지 않는다. 대표 아이콘은 그림(img)으로만 보이고 검사를 지난 파일이라 내준다
      if (engine.advisory(plugin)?.blocked && `ui/${pluginFile[2]}` !== plugin.manifest.icon) return json(res, 403, { error: 'This plugin was blocked by a notice from the registry site' });
      return sendFile(res, path.join(plugin.dir, 'ui', pluginFile[2]), PLUGIN_CSP, { 'connection-allowlist': PLUGIN_CONNECTIONS });
    }

    const needsKey = url.pathname === '/mcp' || url.pathname.startsWith('/api/');
    if (!needsKey) return json(res, 404, { error: 'not found' });
    // 백그라운드 참가자의 표(turns/background.ts). MCP 에서, 이 컴퓨터의 연결로만 받는다
    const ticket = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const run = runs.byTicket(ticket) ?? routines.dispatch.byTicket(ticket);
    if (run && url.pathname === '/mcp' && localCaller(req, AI_ID)) return handleMcp(req, res, AI_ID, run);
    const participant = run ? null : await auth.identifyHeader(req.headers.authorization);
    if (!participant) return json(res, 401, { error: 'A connection ID is required' });
    if (url.pathname === '/mcp') return handleMcp(req, res, participant);
    // 원격 참여자에게 가는 거절에는 이 컴퓨터의 폴더 경로를 싣지 않는다(draft_participant_cursor.md 2.3절)
    const answer = () =>
      localCaller(req, participant)
        ? handleApi(req, res, url, participant)
        : handleApi(req, res, url, participant).catch((e: unknown) => {
            throw forRemote(e);
          });
    // 화면이 표를 붙인 요청은 그 안에서 부르는 플러그인 호출을 그 사람의 화면에 알린다(pluginCalls)
    const tag = req.headers[SCREEN_REQUEST_HEADER];
    return typeof tag === 'string' && SCREEN_REQUEST.test(tag) ? screenRequests.run({ tag, participant }, answer) : answer();
  };

  const serve = (req: http.IncomingMessage, res: http.ServerResponse) => {
    handler(req, res).catch((thrown) => {
      // 읽기에서 DB 를 기다리다 넘은 것과 열지 못한 저장소의 작업도 다른 오류처럼 응답에 코드로 적는다. 저장소 화면의 거절은 글 그대로다.
      const e =
        thrown instanceof StoreBusyError || thrown instanceof StorageUnavailableError
          ? // 저장소를 열지 못한 작업은 없어진 작업이 아니다. aic bridge 가 지켜볼 작업에서 빼지 않게 까닭을 단다
            new AicError(thrown.code, thrown.message, thrown instanceof StorageUnavailableError ? 'storage_unavailable' : undefined)
          : thrown instanceof StorageRequestError
            ? new AicError('INVALID_INPUT', thrown.message, thrown.reason, undefined, thrown.details)
            : thrown;
      if (e instanceof AicError) {
        if (!res.headersSent) {
          json(res, 200, { ok: false, error: e.code, ...(e.reason ? { reason: e.reason } : {}), summary: e.message, ...(e.details !== undefined ? { details: e.details } : {}) });
        }
        return;
      }
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'Internal core error' });
      else res.end();
    });
  };
  /** 이 코어의 요청을 처리하는 http 서버. 127.0.0.1 의 것과 내부망의 것이 같다. */
  const newServer = () => {
    const made = http.createServer(serve);
    acceptEventSockets(made, (req) => checkLocalRequest({ origin: req.headers.origin, host: req.headers.host }, port, lan.on), serve);
    // 플러그인 호출은 주 스레드를 막는다(한 호출 10초, 요청 하나는 20초 가까이). Node 의 기본값대로 쉬는 연결을 5초 뒤에 닫으면, 막힘이 풀리는
    // 순간 그 사이 쉬던 연결이 닫히면서 그 위에 이미 보낸 AI 의 요청이 ECONNRESET 으로 끊긴다(2026-12-16 실제로 재현). 막히는 시간보다 길게 둔다.
    // 헤더 시간 한도는 이 값보다 길어야 한다.
    made.keepAliveTimeout = KEEP_ALIVE_MS;
    made.headersTimeout = KEEP_ALIVE_MS + 1000;
    return made;
  };
  const server = newServer();
  const door = new Door(server);
  // 내부망 연결(lan.ts). 이 컴퓨터와 192.168.0.0/16 밖에서 온 연결은 요청을 읽기 전에 끊는다(install-and-cli.md 12절 2번). 바뀌면 열린 화면들이 다시 읽는다
  const lan = new LanSwitch({
    port: () => port,
    server: newServer,
    addresses: opts.lanAddresses ?? lanAddresses,
    peerAllowed: lanPeerAllowed,
    onChange: (view) => {
      broadcast('network', '');
      return opts.onLanChange?.(view);
    },
    log,
    ...opts.lanTest,
  });

  /**
   * 서버 안내와 도구 목록의 크기(고정 크기, rawdev 2026-12-09)를 연 뒤에 한 번 재어 데이터 폴더에 둔다(tool-usage.ts). 이 컴퓨터의 AI(AI 키, 이
   * 컴퓨터에서 연결)가 받는 것이다. 다른 컴퓨터의 AI 는 watch 지침이 빠져 조금 작다. 재는 서버는 메모리 연결로만 열고 도구를 부르지 않으며 잰 뒤 닫는다.
   */
  const measureFixed = (usage: ToolUsageLog) =>
    usage.later(async () => {
      const probe = buildMcpServer(engine, reads, generations, switches, links, AI_ID, {
        watchCommand: opts.watchCommand,
        ...(opts.pluginMcpCommand ? { pluginMcpCommand: opts.pluginMcpCommand } : {}),
        tips,
        workFiles,
        showings,
        starts,
        language: () => languages.language,
        ip: '127.0.0.1',
      });
      await usage.writeFixed(await measureMcpServer(probe));
    });

  // 원격 참여자 목록을 읽은 뒤에 받는다. 참여자 화면의 목록과 뺀 참여자의 표시가 첫 요청부터 맞아야 한다
  /**
   * 코어를 켠 뒤 토론을 이어 간다(turn-taking.md 8절). 작업이 그대로인지 보고, 토론에 든 Codex 대화의 watcher 를 다시 켠다. 작업을 읽지 못하면 그대로
   * 둔다. 포트를 안 뒤에 부른다. 아직 전하지 않은 질문함의 답도 같은 방법으로 다시 예약한다(questions.md 4절 6번).
   */
  const resumeTurns = async () => {
    const find = (file: string, left: string) => async (documentId: string) => {
      try {
        const storage = starts.places.route(documentId).slot.name;
        const row = await engine.storage.transaction(documentId, (tx) => tx.document(), { readOnly: true });
        return row ? { storage, createdAt: row.createdAt, imported: row.importedAt ?? null, trashed: !!row.deletedAt || !!row.purgedAt } : null;
      } catch (e) {
        log(`${file}: could not read ${documentId} yet, so ${left} as it is: ${(e as Error).message}`);
        return 'unknown';
      }
    };
    await turns.resume(find('turns.json', 'its AI discussion stays'));
    await questions.resume(find('questions.json', 'its question box stays'));
    const received = find('receivers.json', 'its receiving chat stays');
    await receivers.resume(received);
    // 휴지통에 있는 작업의 것은 방금 지웠다. turns.json 에는 끝난 토론이 남아 있어도 다시 옮기지 않는다
    for (const talk of turns.startedTalks()) {
      const work = await received(talk.document);
      if (work === 'unknown' || (work && !work.trashed)) receivers.seed(talk);
    }
    for (const documentId of new Set(turns.chats().map((c) => c.documentId))) turnCodex(turns.view(documentId)!.id);
    runs.begin();
    await routines.resume(find('routine-runs', 'the execution stays paused'));
  };

  return participantsReady.then(() => new Promise<CoreServer>((resolve, reject) => {
    server.once('error', reject);
    const open = () => server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : port;
      // 운영체제가 고른 번호가 브라우저와 fetch 가 열지 않는 것이면 다른 번호를 받는다. 사람이 고른 번호는 그대로 쓴다
      if (!opts.port && blockedPort(port)) return void server.close(open);
      // OAuth 의 돌아오는 주소는 이 포트의 /oauth/callback 이다(032 31.6절). 포트가 바뀌면 등록한 client 를 다시 등록한다.
      links.setCallbackBase(`http://127.0.0.1:${port}`);
      if (opts.toolUsage) measureFixed(opts.toolUsage);
      lookLater(BRIDGE_RETURN_MS);
      const idleTimer = idleMs > 0 ? setInterval(expireIdleSessions, Math.max(50, Math.min(idleMs, 60_000))) : null;
      idleTimer?.unref();
      const opened: CoreServer = {
        port,
        url: `http://127.0.0.1:${port}`,
        address: typeof addr === 'object' && addr ? addr.address : '127.0.0.1',
        lan: () => lan.view(),
        notifyAiConnection: () => {
          broadcast('ai', '');
          turnReachChanged((c) => c.chat.startsWith('codex:'));
          receiverSoon();
          if (phone.receiver?.startsWith('codex:')) phone.reachChanged(phone.receiver);
        },
        close: async () => {
          turns.close();
          questions.close();
          bridges.close();
          shutting = true;
          clearInterval(receiverLook);
          if (idleTimer) clearInterval(idleTimer);
          if (receiverTimer) clearTimeout(receiverTimer);
          for (const set of listeners.values()) for (const r of set) r.end();
          for (const r of globalListeners) r.end();
          routines.close();
          await runs.close();
          for (const s of sessions.values()) await s.transport.close();
          receivers.close();
          showings.close();
          if (!opts.relays) await relays.close();
          if (!opts.links) await links.close();
          await Promise.all([lan.close(), phone.close(), door.close()]);
        },
      };
      // 내부망 쪽을 열지 못해도 코어는 켜진다. 까닭은 lan() 과 GET /api/network 가 준다
      const lanReady = opts.lan ? lan.set(true) : null;
      const phoneReady = phone.start();
      startPhoneCodex();
      resumeTurns().then(() => Promise.all([lanReady, phoneReady])).then(() => resolve(opened), reject);
    });
    open();
  }));
}
