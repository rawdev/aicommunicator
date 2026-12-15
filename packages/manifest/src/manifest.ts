// manifest 의 칸 검사(034 2절, 2.1절, 036 4절). 코어, aic 명령, 등록 사이트가 같은 검사를 쓴다(036 7절 5번).
import { isProtocolRange, isRange, isVersion } from './version.ts';

export interface Manifest {
  id: string;
  version: string;
  dataVersion: number;
  title?: string;
  license?: string;
  logic: string;
  ui?: string;
  /** 이 화면에서 무엇을 할 수 있는지(034 2절). 1,000자까지. */
  about?: string;
  /** 사람이 하려는 일과 그 일을 이 화면에서 하는 방법. 다섯 개까지, 각 글 300자까지. */
  examples?: PluginExample[];
  /** 실행 환경(034 2.1절)과 가장 낮은 AIC 버전(requires.aic). 없으면 { os: "any", external: [] } 로 본다. */
  requires?: PluginRequires;
  /** 이 플러그인이 맞춘 코어 계약의 버전 범위(036 4절). 지금은 `0.<숫자>` 한 가지다. 없으면 검사하지 않는다. */
  protocol?: string;
  /** 함께 설치되어 있어야 하는 다른 플러그인과 버전 범위(036 4절). 스무 개까지. */
  dependencies?: Record<string, string>;
  /** 상세 사용 설명서(037 5.1절). 패키지 안의 Markdown 파일 경로. 예: docs/manual.md */
  manual?: string;
  /** 사용 예제(037 5.1절). 다섯 개까지. file 은 패키지 안의 aic-sample/1 파일이다. */
  samples?: PluginSample[];
  /** 대표 아이콘(036 16절). ui/ 바로 아래의 SVG 파일 경로. 예: ui/icon.svg. 없어도 된다. 파일의 검사는 icon.ts 의 iconProblem 이다. */
  icon?: string;
  /**
   * 이 화면이 작업 폴더를 꼭 써야 하는가(work-folder.md 12절 32번). 받는 값은 "required" 하나다. 그러면 코어는 이 플러그인의 화면이 있는 작업에
   * 이 컴퓨터의 작업 폴더를 반드시 둔다. 없으면 작업 폴더는 처음 파일을 쓸 때 만든다(2절 11번).
   */
  workFolder?: typeof WORK_FOLDER_REQUIRED;
  /**
   * 등록 사이트 밖에서 나누는 플러그인의 새 버전을 찾는 곳(plugin-source-updates 1절). index(목록 파일 주소)와 registry(같은 API 의 다른 등록
   * 사이트) 중 하나만 적는다. 파일, 주소, 폴더로 설치할 때만 쓴다. 등록 사이트에서 받아 설치하면 그 사이트가 곳이다.
   */
  updates?: PluginUpdates;
}

/** manifest 의 updates(plugin-source-updates 1절). 칸은 둘 중 하나만 있다. */
export interface PluginUpdates {
  index?: string;
  registry?: string;
}

/** manifest 의 workFolder 가 받는 값(work-folder.md 12절 32번). */
export const WORK_FOLDER_REQUIRED = 'required';

/** manifest 의 samples 항목(037 5.1절). */
export interface PluginSample {
  /** 예제 id. 영어 소문자, 숫자, - 로 1자에서 40자. */
  id: string;
  title: string;
  about: string;
  file: string;
}

export interface PluginExample {
  ask: string;
  does: string;
}

export type OsName = 'windows' | 'macos' | 'linux';

/** 바깥 도구 하나(034 2.1절). */
export interface ExternalTool {
  name: string;
  kind: 'program' | 'web' | 'mcp' | 'relay';
  account: 'none' | 'free' | 'paid';
  install: boolean;
  note?: string;
  /** 플러그인 화면에서 사람이 만들 수 있는 HTTP 연결(032 44.2절). kind 가 mcp 인 항목에만 있다. */
  connect?: ExternalConnect;
  /** 플러그인 화면이 코어를 거쳐 부르는 중개기(relay.md 5절 1번). kind 가 relay 인 항목에만 있고, 그 항목에는 꼭 있다. */
  relay?: ExternalRelay;
  /** AI 가 자기 대화창에서 부르는 MCP 서버(rawdev 2026-12-08, AK evt_4aeadcbe). kind 가 mcp 인 항목에만 있다. 코어는 이 서버를 부르지 않는다. */
  ai?: ExternalAi;
}

/**
 * AI 쪽 MCP 서버 하나(rawdev 2026-12-08, AK evt_4aeadcbe). 대화창마다 MCP 목록이 따로라서, AIC 는 이 선언으로 대화창마다 등록 명령을 만들어
 * 사람에게 보이고 사람이 돌린다. AI 도 AIC 도 스스로 등록하지 않는다. command 와 args 로 대화창이 켜는 프로그램이거나 url 의 HTTP 서버이고
 * 둘 다는 아니다. tools 는 AI 가 그 서버가 붙었는지 자기 도구 목록에서 확인할 때만 쓴다. manifest 는 공개되므로 키는 넣지 않는다.
 */
export interface ExternalAi {
  server: string;
  command?: string;
  args?: string[];
  url?: string;
  tools: string[];
}

/**
 * 중개기 하나(relay.md 5절 1번). connection 은 사람이 connections.json 에 중개기 연결로 적은 이름이고, actions 는 화면이 부를 action 이름이다.
 * AIC 용 중개기면 aic_relay_describe 의 actions 가운데 이름이고, 일반 MCP 서버(4.1절)면 그 서버의 도구 이름이다. 코어는 이 목록에 있고
 * describe 에도 있는 action 만, 일반 MCP 서버면 이 목록에 있고 사람이 확인 창에서 고른 도구만 부른다.
 */
export interface ExternalRelay {
  connection: string;
  actions: string[];
}

/**
 * 플러그인 화면에서 사람이 [연결] 을 눌러 만드는 HTTP 연결(032 44.2절). 코어는 이 manifest 의 주소만 쓰고 화면 코드가 주소를 넘기지 못한다.
 * messages 는 플러그인 폴더 안의 메시지 표이고, 연결을 만들 때 코어가 연결 정의 파일의 폴더로 복사한다.
 */
export interface ExternalConnect {
  connection: string;
  url: string;
  title?: string;
  messages?: string;
}

/**
 * 실행 환경(034 2.1절). aic 는 이 플러그인이 쓰는 가장 낮은 AIC 버전 하나다(rawdev 2026-12-15). 위 한도와 범위는 없다. 이 칸을 아는 AIC 는 그보다
 * 낮으면 설치하지도 올리지도 않는다. 이 칸을 모르는 옛 AIC(1.19.0 까지)는 requires 의 모르는 칸이라 이 플러그인을 거절하므로, 설치한 뒤에 실패하지
 * 않고 처음부터 받지 않는다. 그래서 맨 위 층이 아니라 requires 안에 둔다.
 */
export interface PluginRequires {
  os: 'any' | OsName[];
  external: ExternalTool[];
  aic?: string;
}

/** 코어 안에 든 외부 연결의 패키지 이름(core 의 switch/editing.ts LINK_PACKAGE). 플러그인 id 로 받지 않는다. */
export const RESERVED_IDS: readonly string[] = ['aic.link'];

/** dependencies 의 항목 수 한도. */
export const MAX_DEPENDENCIES = 20;
/** samples 의 항목 수 한도(037 7절 4번). */
export const MAX_SAMPLES = 5;

const ID_PART = /^[a-z0-9-]{2,40}$/;
/** 예제 id. 읽기 도구와 화면 주소에 그대로 쓰므로 좁게 받는다. */
const SAMPLE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** 폴더 없는 파일 이름. 코어가 `/plugin/<id>/ui/<파일>` 로 내보내는 모양과 같다. */
const FILE_NAME = /^[\w.-]+$/;

const OS_NAMES: readonly string[] = ['windows', 'macos', 'linux'];
const TOOL_KINDS: readonly string[] = ['program', 'web', 'mcp', 'relay'];
const ACCOUNTS: readonly string[] = ['none', 'free', 'paid'];

/** 연결 이름. 코어의 link/connections.ts 의 CONNECTION_NAME 과 같은 모양이다(이 패키지는 코어를 불러오지 않는다). */
const CONNECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * Windows 가 장치로 읽는 이름. 코어가 메시지 표를 messages/<연결 이름>.json 으로 복사하는데, 첫 점 앞이 이 이름이면 Windows 가 파일이 아니라
 * 장치로 열기 때문이다.
 */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
/** connect.url 의 길이 한도(032 44.2절). */
export const CONNECT_URL_MAX = 500;

/**
 * connect.url 의 모양(032 44.2절). https 이고, 이 컴퓨터에서 도는 도구를 붙이는 http://127.0.0.1 과 http://localhost 도 받는다. 이 컴퓨터의 주소로
 * 붙이는 http 연결은 시험용이 아니라 정식 방법이다(external-links.md 10절 1번, rawdev 2026-12-05). 인터넷 주소는 https 만 받는다. 사용자 정보(user@)와
 * # 뒤는 받지 않는다. 물음표 뒤는 공개 manifest 에 있으니 비밀이 아니라 받는다. 빈칸, 제어 글자, 역빗금은 URL 이 조용히 고쳐 읽으므로 받지
 * 않는다. 문제가 있으면 "<칸> <까닭>" 의 까닭이고 없으면 null 이다. 코어도 연결을 쓰기 전에 이것으로 다시 본다.
 */
export function connectUrlProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return 'must be an https address';
  if (chars(value) > CONNECT_URL_MAX) return `is over ${CONNECT_URL_MAX} characters (${chars(value)} characters)`;
  if (/[\s\x00-\x1f\x7f\\]/.test(value)) return 'must not have spaces, control characters or backslashes';
  if (value.includes('#')) return 'must not have # (the part after # is not sent to the server)';
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'is not an address';
  }
  if (u.username !== '' || u.password !== '' || /^[^:/?]+:\/\/[^/?]*@/.test(value)) return 'must not have user information (user@)';
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return null;
  return 'must be https (http is accepted only for 127.0.0.1 and localhost, for tests)';
}

/**
 * 플러그인을 받는 곳의 주소에 쓰는 글자. 다른 컴퓨터의 알림에 이 주소를 넣은 설치 명령이 보인다. 사람이 그 명령을 붙여 넣었을 때 셸이 다른 뜻으로
 * 읽는 글자($, 따옴표, ;, & 같은 것)를 받지 않는다. [ 와 ] 는 IPv6 주소 때문에 받고, 명령에 넣을 때는 따옴표로 감싼다.
 */
export const PLACE_URL_CHARS = /^(?:[A-Za-z0-9._~:/@+=[\]-]|%[0-9A-Fa-f]{2})+$/;

/**
 * 사설망의 주소인가(rawdev 2026-12-08, 회사 안의 등록 사이트와 목록 파일). IP 로 적은 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.0/8, ::1,
 * fc00::/7 와 이름 localhost 만이다. 다른 이름(build.corp 같은 것)은 어디를 가리키는지 주소만으로 알 수 없으므로 사설망으로 보지 않는다. hostname 은
 * URL 이 고친 모양(IPv4 는 점 넷의 십진수, IPv6 는 [ ] 안의 줄인 모양)이다.
 */
export function isPrivateHost(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const v6 = /^\[([0-9a-f:.]+)\]$/i.exec(hostname);
  if (!v6) return false;
  if (v6[1] === '::1') return true;
  const first = v6[1].startsWith('::') ? 0 : parseInt(v6[1].split(':')[0], 16);
  return (first & 0xfe00) === 0xfc00;
}

/**
 * 플러그인을 받는 곳의 주소 모양(plugin-source-updates 1절, 2절). manifest 의 updates, 목록 파일의 주소와 그 안의 묶음 주소에 쓴다. connect.url 과 따로
 * 둔다(connectUrlProblem 은 바꾸지 않는다). https 이고, http 는 사설망의 주소(isPrivateHost)만 받는다(rawdev 2026-12-08). 물음표 뒤를 받지 않는다. 이
 * 주소는 설치 기록과 저장소에 남아 저장소를 함께 쓰는 사람에게 보이는데, 물음표 뒤에는 토큰 같은 비밀이 들기 쉽기 때문이다. 글자는 PLACE_URL_CHARS 만이다.
 */
export function placeUrlProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return 'must be an https address';
  if (chars(value) > CONNECT_URL_MAX) return `is over ${CONNECT_URL_MAX} characters (${chars(value)} characters)`;
  if (/[\s\x00-\x1f\x7f\\]/.test(value)) return 'must not have spaces, control characters or backslashes';
  if (value.includes('#')) return 'must not have # (the part after # is not sent to the server)';
  if (value.includes('?')) return 'must not have ? (the part after ? often holds a key, and this address is shown to everyone who shares the storage)';
  if (!PLACE_URL_CHARS.test(value)) {
    return 'may use only letters, digits, . _ ~ : / @ + = - [ ] and %XX (the install command with this address is shown to others, and other characters can change what a command line does)';
  }
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'is not an address';
  }
  if (u.username !== '' || u.password !== '' || /^[^:/?]+:\/\/[^/?]*@/.test(value)) return 'must not have user information (user@)';
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && isPrivateHost(u.hostname)) return null;
  return 'must be https. http is accepted only for a private network address written as an IP (10.x.x.x, 172.16.x.x to 172.31.x.x, 192.168.x.x, 127.x.x.x, ::1, fc00::/7) or localhost. A host name cannot be checked as private, so it needs https';
}

/** manifest 의 updates 의 모양. index 와 registry 중 하나만 받는다. */
function updatesProblem(value: unknown): string | null {
  const shape = objectProblem('updates', value, ['index', 'registry']);
  if (shape) return shape;
  const u = value as Record<string, unknown>;
  const given = (['index', 'registry'] as const).filter((k) => u[k] !== undefined);
  if (given.length !== 1) return 'updates must have exactly one of index (the address of an index file) or registry (the address of a registry site)';
  const key = given[0];
  const problem = placeUrlProblem(u[key]);
  return problem ? `updates.${key} ${problem}` : null;
}

/** requires.external[].connect 의 모양(032 44.2절). */
function connectProblem(where: string, value: unknown): string | null {
  const shape = objectProblem(where, value, ['connection', 'url', 'title', 'messages']);
  if (shape) return shape;
  const c = value as Record<string, unknown>;
  if (typeof c.connection !== 'string' || !CONNECTION_NAME.test(c.connection)) {
    return `${where}.connection must be up to 64 characters of English letters, digits, ., _ and -, starting with a letter or digit`;
  }
  if (WINDOWS_DEVICE.test(c.connection)) return `${where}.connection ${c.connection} is a name Windows keeps for a device, so it cannot be used`;
  const url = connectUrlProblem(c.url);
  if (url) return `${where}.url ${url}`;
  if (c.title !== undefined) {
    const title = textProblem(`${where}.title`, c.title, 100);
    if (title) return title;
  }
  if (c.messages !== undefined && (!isPluginPath(c.messages) || !c.messages.endsWith('.json'))) {
    return `${where}.messages ${JSON.stringify(c.messages)} must be a relative path to a message table file (.json) inside the plugin folder (for example link/messages.json)`;
  }
  return null;
}

/** 중개기 항목의 action 수 한도(relay.md 5절 1번). */
export const RELAY_ACTIONS_MAX = 50;
/**
 * action 이름(relay.md 4절 1번). MCP 도구 이름과 같은 모양(영어 글자, 숫자, _, -, . 로 128자까지)이다. 일반 MCP 서버면 도구 이름 그대로 쓰기
 * 때문이다.
 */
export const RELAY_ACTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
/** 중개기 계약의 도구 이름(relay.md 4절). 화면이 부를 action 이 아니므로 actions 에 받지 않는다. */
export const RELAY_PROTOCOL_TOOLS: readonly string[] = ['aic_relay_describe', 'aic_relay_call'];

/** requires.external[].relay 의 모양(relay.md 5절 1번). */
function relayProblem(where: string, value: unknown): string | null {
  const shape = objectProblem(where, value, ['connection', 'actions']);
  if (shape) return shape;
  const r = value as Record<string, unknown>;
  if (typeof r.connection !== 'string' || !CONNECTION_NAME.test(r.connection)) {
    return `${where}.connection must be up to 64 characters of English letters, digits, ., _ and -, starting with a letter or digit. It is the name of the relay connection the person writes in connections.json`;
  }
  if (!Array.isArray(r.actions) || r.actions.length === 0) return `${where}.actions must be a non-empty list of the action names the screen calls (tool names for a general MCP server)`;
  if (r.actions.length > RELAY_ACTIONS_MAX) return `${where}.actions can have up to ${RELAY_ACTIONS_MAX} entries (${r.actions.length} given)`;
  for (const a of r.actions) {
    if (typeof a !== 'string' || !RELAY_ACTION_NAME.test(a)) return `${where}.actions has ${JSON.stringify(a)}, but an action name is up to 128 characters of English letters, digits, _, - and .`;
    if (RELAY_PROTOCOL_TOOLS.includes(a)) return `${where}.actions must not have ${a}. It is a tool of the relay contract, not an action the screen calls`;
  }
  const twice = (r.actions as string[]).filter((a, i, all) => all.indexOf(a) !== i);
  if (twice.length > 0) return `${where}.actions repeats the same action: ${[...new Set(twice)].join(', ')}`;
  return null;
}

/**
 * AI 쪽 MCP 서버의 이름(requires.external[].ai.server). 대화창에 이 이름으로 등록한다. connect.connection 과 같되 `.` 은 받지 않는다. Claude Code 가
 * 서버 이름에 영어 글자, 숫자, - 와 _ 만 받기 때문이다(2026-12-08 이 PC 의 claude 에서 확인).
 */
export const AI_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** AI 쪽 MCP 서버의 command 로 받는 프로그램. 경로 없는 이름 하나만 받고, 사람이 무엇이 도는지 한눈에 알 수 있게 짧은 목록으로 둔다. */
export const AI_SERVER_COMMANDS: readonly string[] = ['npx', 'uvx', 'node', 'python', 'python3', 'docker'];
/** AI 쪽 MCP 서버의 args 의 수와 하나의 글자 수 한도. */
export const AI_SERVER_ARGS_MAX = 30;
export const AI_SERVER_ARG_CHARS = 300;
/** AI 쪽 MCP 서버의 tools 의 수 한도. */
export const AI_SERVER_TOOLS_MAX = 50;
/**
 * args 와 url 에 받지 않는 글자. 사람이 등록 명령을 셸(bash, PowerShell, cmd)에 붙여 넣고, Windows 에서는 대화창이 npx 를 cmd /c 로 부른다.
 * 큰따옴표 안에서도 셸이 바꿔 읽거나 cmd 가 명령을 나누는 글자라 받지 않는다. 받으면 보이는 명령과 실제로 도는 것이 달라질 수 있다.
 */
export const AI_SERVER_SHELL_CHARS = /["`$%!^&|<>\\]/;
const AI_SERVER_SHELL_TEXT = '" ` $ % ! ^ & | < > \\';

/** requires.external[].ai 의 모양(rawdev 2026-12-08, AK evt_4aeadcbe). */
function aiProblem(where: string, value: unknown): string | null {
  const shape = objectProblem(where, value, ['server', 'command', 'args', 'url', 'tools']);
  if (shape) return shape;
  const a = value as Record<string, unknown>;
  if (typeof a.server !== 'string' || !AI_SERVER_NAME.test(a.server)) {
    return `${where}.server must be up to 64 characters of English letters, digits, _ and -, starting with a letter or digit. It is the name the person registers in the chat app`;
  }
  if (a.server.toLowerCase() === 'aic') return `${where}.server must not be aic. That is the name of AIC's own MCP server`;
  if (WINDOWS_DEVICE.test(a.server)) return `${where}.server ${a.server} is a name Windows keeps for a device, so it cannot be used`;
  // null 은 빠진 것으로 보지 않는다. 받으면 읽는 곳마다 null 과 빠진 것을 같이 다뤄야 한다
  if (a.url !== undefined && typeof a.url !== 'string') return `${where}.url must be the address as text. Leave url out when the chat app runs a program (command)`;
  if (a.command !== undefined && typeof a.command !== 'string') return `${where}.command must be the program name as text. Leave command out when the server has a url`;
  if (a.command !== undefined && a.url !== undefined) return `${where} has both command and url. Give command (with args) for a program the chat app runs, or url for an HTTP server, not both`;
  if (a.command === undefined && a.url === undefined) return `${where} needs command (with args) for a program the chat app runs, or url for an HTTP server`;
  if (a.command !== undefined) {
    if (typeof a.command !== 'string' || !AI_SERVER_COMMANDS.includes(a.command)) {
      return `${where}.command must be one of ${AI_SERVER_COMMANDS.join(', ')}. Write the program name only, without a path`;
    }
    if (a.args !== undefined) {
      if (!Array.isArray(a.args)) return `${where}.args must be a list of text`;
      if (a.args.length > AI_SERVER_ARGS_MAX) return `${where}.args can have up to ${AI_SERVER_ARGS_MAX} entries (${a.args.length} given)`;
      for (const [i, arg] of a.args.entries()) {
        if (typeof arg !== 'string' || arg === '') return `${where}.args[${i}] must be non-empty text`;
        if (chars(arg) > AI_SERVER_ARG_CHARS) return `${where}.args[${i}] is over ${AI_SERVER_ARG_CHARS} characters (${chars(arg)} characters)`;
        if (/[\x00-\x1f\x7f]/.test(arg)) return `${where}.args[${i}] must not have control characters`;
        if (AI_SERVER_SHELL_CHARS.test(arg)) return `${where}.args[${i}] must not have any of ${AI_SERVER_SHELL_TEXT}. The person pastes the command into a shell, which reads these characters`;
      }
    }
  } else {
    if (a.args !== undefined) return `${where}.args goes with command. An HTTP server (url) has no args`;
    const url = connectUrlProblem(a.url);
    if (url) return `${where}.url ${url}`;
    if (AI_SERVER_SHELL_CHARS.test(a.url as string)) return `${where}.url must not have any of ${AI_SERVER_SHELL_TEXT}. The person pastes the command into a shell, which reads these characters`;
  }
  if (!Array.isArray(a.tools) || a.tools.length === 0) return `${where}.tools must be a non-empty list of the tool names the AI sees from this server`;
  if (a.tools.length > AI_SERVER_TOOLS_MAX) return `${where}.tools can have up to ${AI_SERVER_TOOLS_MAX} entries (${a.tools.length} given)`;
  for (const t of a.tools) {
    if (typeof t !== 'string' || !RELAY_ACTION_NAME.test(t)) return `${where}.tools has ${JSON.stringify(t)}, but a tool name is up to 128 characters of English letters, digits, _, - and .`;
  }
  const twice = (a.tools as string[]).filter((t, i, all) => all.indexOf(t) !== i);
  if (twice.length > 0) return `${where}.tools repeats the same tool: ${[...new Set(twice)].join(', ')}`;
  return null;
}

/** `계정이름.플러그인이름` 모양인가. 각 부분은 영어 소문자, 숫자, `-` 이고 2자에서 40자다(036 4절). */
export function isPluginId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  const parts = id.split('.');
  return parts.length === 2 && parts.every((p) => ID_PART.test(p));
}

/** id 의 앞부분(계정 이름). */
export function idOwner(id: string): string {
  return id.split('.')[0];
}

/** 파일 이름 한 조각으로 쓸 수 있는가. `.` 과 `..` 은 폴더를 가리키므로 받지 않는다. */
export function isFileName(name: string): boolean {
  return FILE_NAME.test(name) && name !== '.' && name !== '..';
}

/** 플러그인 폴더 안의 상대 경로인가. `/` 로 나눈 조각마다 파일 이름 모양이어야 한다. 절대 경로, `..`, `\` 는 받지 않는다. */
export function isPluginPath(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && p.length <= 200 && p.split('/').every(isFileName);
}

/** 화면 파일 경로인가. `ui/` 바로 아래의 파일 하나다. */
export function isUiPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p.startsWith('ui/')) return false;
  return isFileName(p.slice(3));
}

/** 글자 수. 길이 한도는 UTF-16 코드 단위가 아니라 글자(코드 포인트)로 잰다. */
function chars(s: string): number {
  return [...s].length;
}

/** 비어 있지 않은 글이고 한도 안인가. 문제가 있으면 그 설명이다. */
function textProblem(where: string, value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.trim() === '') return `${where} must be non-empty text`;
  if (chars(value) > max) return `${where} is over ${max.toLocaleString('en-US')} characters (${chars(value)} characters)`;
  return null;
}

/** 칸을 모두 아는 객체인가. 칸 이름을 잘못 적으면 조용히 빠지므로 모르는 칸은 받지 않는다. */
function objectProblem(where: string, value: unknown, known: readonly string[]): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${where} must be an object`;
  const extra = Object.keys(value).filter((k) => !known.includes(k));
  return extra.length > 0 ? `${where} has unknown fields: ${extra.join(', ')}` : null;
}

function requiresProblem(value: unknown): string | null {
  const problem = objectProblem('requires', value, ['os', 'external', 'aic']);
  if (problem) return problem;
  const r = value as Record<string, unknown>;
  // 가장 낮은 AIC 버전 하나만 받는다. 범위(>=, ^)를 받으면 위 한도를 적을 수 있게 되는데, 플러그인이 더 새로운 AIC 를 거절해서는 안 된다
  if (r.aic !== undefined && !isVersion(r.aic)) {
    return `requires.aic ${JSON.stringify(r.aic)} must be one AIC version in semver, for example "1.20.0". It is the lowest AIC version the plugin needs, so ranges such as ">=1.20.0" are not accepted`;
  }
  if (r.os !== undefined && r.os !== 'any') {
    if (!Array.isArray(r.os) || r.os.length === 0) return 'requires.os must be "any" or a list of windows, macos, linux';
    const bad = r.os.filter((o) => typeof o !== 'string' || !OS_NAMES.includes(o));
    if (bad.length > 0) return `requires.os has an unknown operating system: ${bad.map((o) => JSON.stringify(o)).join(', ')}`;
    if (new Set(r.os).size !== r.os.length) return 'requires.os repeats the same operating system';
  }
  if (r.external !== undefined) {
    if (!Array.isArray(r.external)) return 'requires.external must be a list of external tools';
    if (r.external.length > 10) return `requires.external can have up to 10 entries (${r.external.length} given)`;
    // 화면은 connectExternal 에 name 을 주고 코어는 connect.connection 으로 연결을 만든다. 둘 다 겹치면 어느 것인지 모른다(032 44.3절)
    const connectNames = new Set<string>();
    const connections = new Set<string>();
    // 화면은 relayCall 에 name 을 주고 코어는 relay.connection 의 중개기를 부른다. 같은 이유로 둘 다 겹치지 않게 한다(relay.md 5절 2번)
    const relayNames = new Set<string>();
    const relayConnections = new Set<string>();
    // AI 쪽 MCP 서버는 대화창에 이 이름으로 등록한다. 같은 이름이 둘이면 뒤의 것이 앞의 것을 덮는다. 대화창에 따라 대소문자를 가리지 않을 수 있어 소문자로 견준다
    const aiServers = new Set<string>();
    for (const [i, t] of r.external.entries()) {
      const where = `requires.external[${i}]`;
      const shape = objectProblem(where, t, ['name', 'kind', 'account', 'install', 'note', 'connect', 'relay', 'ai']);
      if (shape) return shape;
      const tool = t as Record<string, unknown>;
      const name = textProblem(`${where}.name`, tool.name, 100);
      if (name) return name;
      if (typeof tool.kind !== 'string' || !TOOL_KINDS.includes(tool.kind)) return `${where}.kind must be one of program, web, mcp, relay`;
      if (typeof tool.account !== 'string' || !ACCOUNTS.includes(tool.account)) return `${where}.account must be one of none, free, paid`;
      if (typeof tool.install !== 'boolean') return `${where}.install must be true or false`;
      if (tool.note !== undefined) {
        const note = textProblem(`${where}.note`, tool.note, 200);
        if (note) return note;
      }
      if (tool.connect !== undefined) {
        if (tool.kind !== 'mcp') return `${where}.connect is only for kind "mcp" (an MCP server the core connects to)`;
        const connect = connectProblem(`${where}.connect`, tool.connect);
        if (connect) return connect;
        const c = tool.connect as ExternalConnect;
        if (connectNames.has(tool.name as string)) return `requires.external has two entries with connect named ${tool.name as string}`;
        if (connections.has(c.connection)) return `requires.external has two entries that make the connection ${c.connection}`;
        connectNames.add(tool.name as string);
        connections.add(c.connection);
      }
      if (tool.kind === 'relay' && tool.relay === undefined) return `${where} of kind "relay" needs relay: { connection, actions }`;
      if (tool.relay !== undefined) {
        if (tool.kind !== 'relay') return `${where}.relay is only for kind "relay" (a relay the screen calls through the core)`;
        const relay = relayProblem(`${where}.relay`, tool.relay);
        if (relay) return relay;
        const rl = tool.relay as ExternalRelay;
        if (relayNames.has(tool.name as string)) return `requires.external has two relay entries named ${tool.name as string}`;
        if (relayConnections.has(rl.connection)) return `requires.external has two relay entries for the connection ${rl.connection}`;
        relayNames.add(tool.name as string);
        relayConnections.add(rl.connection);
      }
      if (tool.ai !== undefined) {
        if (tool.kind !== 'mcp') return `${where}.ai is only for kind "mcp" (an MCP server the AI calls in its chat app)`;
        const ai = aiProblem(`${where}.ai`, tool.ai);
        if (ai) return ai;
        const server = (tool.ai as ExternalAi).server.toLowerCase();
        if (aiServers.has(server)) return `requires.external has two entries with the AI server ${(tool.ai as ExternalAi).server}`;
        aiServers.add(server);
      }
    }
  }
  return null;
}

/**
 * 설명서와 예제의 칸(037 5.1절). 파일이 묶음에 있는지와 글의 한도는 묶음 검사(readBundle)가 본다. 여기는 경로와 글의 모양만 본다.
 * 설명서는 Markdown(.md), 예제는 JSON(.json) 파일이고 둘 다 플러그인 폴더 안의 상대 경로다. 같은 예제 id 나 같은 파일이 둘이면 거절한다.
 */
function manualProblem(m: Record<string, unknown>): string | null {
  if (m.manual !== undefined && (!isPluginPath(m.manual) || !m.manual.endsWith('.md'))) {
    return `manual ${JSON.stringify(m.manual)} must be a relative path to a Markdown file (.md) inside the plugin folder (for example docs/manual.md)`;
  }
  if (m.samples === undefined) return null;
  if (!Array.isArray(m.samples)) return 'samples must be a list of { id, title, about, file }';
  if (m.samples.length > MAX_SAMPLES) return `samples can have up to 5 entries (${m.samples.length} given)`;
  const ids = new Set<string>();
  const files = new Set<string>();
  for (const [i, s] of m.samples.entries()) {
    const where = `samples[${i}]`;
    const shape = objectProblem(where, s, ['id', 'title', 'about', 'file']);
    if (shape) return shape;
    const sample = s as Record<string, unknown>;
    if (typeof sample.id !== 'string' || !SAMPLE_ID.test(sample.id)) return `${where}.id must be 1 to 40 characters of lowercase English letters, digits, and -`;
    const text = textProblem(`${where}.title`, sample.title, 100) ?? textProblem(`${where}.about`, sample.about, 300);
    if (text) return text;
    if (!isPluginPath(sample.file) || !sample.file.endsWith('.json')) return `${where}.file ${JSON.stringify(sample.file)} must be a relative path to a sample file (.json) inside the plugin folder (for example samples/first.json)`;
    if (ids.has(sample.id)) return `samples has the id ${sample.id} twice`;
    if (files.has(sample.file)) return `samples has the file ${sample.file} twice`;
    ids.add(sample.id);
    files.add(sample.file);
  }
  return null;
}

function dependenciesProblem(id: string, value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'dependencies must be an object { "<id>": "<version range>" }';
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_DEPENDENCIES) return `dependencies can have up to ${MAX_DEPENDENCIES} entries (${entries.length} given)`;
  for (const [dep, range] of entries) {
    if (!isPluginId(dep)) return `${JSON.stringify(dep)} in dependencies is not shaped like a plugin id`;
    if (RESERVED_IDS.includes(dep)) return `Do not list ${dep} in dependencies. It is a name built into the core`;
    if (dep === id) return 'Do not list the plugin itself in dependencies';
    if (!isRange(range)) return `${JSON.stringify(range)} in dependencies.${dep} must have one of the shapes 1.2.3, ^1.2.3, ~1.2.3, >=1.2.3`;
  }
  return null;
}

/**
 * manifest 의 칸 검사. 문제의 설명이고 없으면 null 이다. 소개, 예, 실행 환경, 계약 버전, 의존은 없어도 되지만 있으면 모양이
 * 맞아야 한다. 조용히 자르면 등록 사이트와 코어가 다른 글을 보이게 되기 때문이다. 맨 위 층의 모르는 칸은 거절하지 않는다.
 */
export function checkManifest(manifest: unknown): string | null {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return 'manifest must be an object';
  const m = manifest as Record<string, unknown>;
  for (const key of ['id', 'version', 'logic'] as const) {
    if (typeof m[key] !== 'string') return `manifest has no ${key}`;
  }
  const id = m.id as string;
  if (!isPluginId(id)) return `id ${JSON.stringify(id)} must look like account.plugin-name. Each part is 2 to 40 characters of lowercase English letters, digits, and -`;
  if (RESERVED_IDS.includes(id)) return `id ${id} is a name built into the core, so it cannot be used as a plugin id`;
  if (!isVersion(m.version)) return `version ${JSON.stringify(m.version)} must be semver (number.number.number, optionally followed by -prerelease-name)`;
  if (typeof m.dataVersion !== 'number' || !Number.isInteger(m.dataVersion) || m.dataVersion < 1) return 'dataVersion must be an integer of 1 or more';
  if (!isPluginPath(m.logic)) return `logic ${JSON.stringify(m.logic)} must be a relative path inside the plugin folder (.. and absolute paths are not accepted)`;
  if (m.ui !== undefined && !isUiPath(m.ui)) return `ui ${JSON.stringify(m.ui)} must be a file directly under ui/ (for example ui/index.html)`;
  // 아이콘은 코어가 내보내는 ui/ 의 파일이어야 화면이 읽는다. icon.ts 의 isIconPath 와 같은 모양이다(서로 불러오지 않게 여기에 적는다)
  if (m.icon !== undefined && (!isUiPath(m.icon) || !m.icon.toLowerCase().endsWith('.svg'))) {
    return `icon ${JSON.stringify(m.icon)} must be an SVG file (.svg) directly under ui/ (for example ui/icon.svg)`;
  }
  // 작업 폴더가 꼭 있어야 하는 화면(work-folder.md 12절 32번). 지금은 "required" 하나만 받는다. 다른 값을 조용히 버리면 코어마다 다르게 읽기 때문이다
  if (m.workFolder !== undefined && m.workFolder !== WORK_FOLDER_REQUIRED) {
    return `workFolder ${JSON.stringify(m.workFolder)} must be "${WORK_FOLDER_REQUIRED}". Leave it out if the screen does not need a work folder`;
  }
  if (m.title !== undefined) {
    const problem = textProblem('title', m.title, 100);
    if (problem) return problem;
  }
  if (m.license !== undefined) {
    const problem = textProblem('license', m.license, 100);
    if (problem) return problem;
  }
  if (m.about !== undefined) {
    const problem = textProblem('about', m.about, 1000);
    if (problem) return problem;
  }
  if (m.examples !== undefined) {
    if (!Array.isArray(m.examples)) return 'examples must be a list of { ask, does }';
    if (m.examples.length > 5) return `examples can have up to 5 entries (${m.examples.length} given)`;
    for (const [i, e] of m.examples.entries()) {
      const where = `examples[${i}]`;
      const problem =
        objectProblem(where, e, ['ask', 'does']) ??
        textProblem(`${where}.ask`, (e as Record<string, unknown>).ask, 300) ??
        textProblem(`${where}.does`, (e as Record<string, unknown>).does, 300);
      if (problem) return problem;
    }
  }
  if (m.requires !== undefined) {
    const problem = requiresProblem(m.requires);
    if (problem) return problem;
  }
  if (m.protocol !== undefined && !isProtocolRange(m.protocol)) {
    return `protocol ${JSON.stringify(m.protocol)} must look like 0.<number> (for example "0.1")`;
  }
  if (m.dependencies !== undefined) {
    const problem = dependenciesProblem(id, m.dependencies);
    if (problem) return problem;
  }
  if (m.updates !== undefined) {
    const problem = updatesProblem(m.updates);
    if (problem) return problem;
  }
  return manualProblem(m);
}

/**
 * 등록 사이트에 올릴 때의 검사. checkManifest 를 지나고, 사이트의 목록과 AI 의 추천을 만드는 칸(protocol, license, title, about)이
 * 있어야 한다(036 4절). 묶음에 LICENSE 파일이 있는지는 checkBundleForRegistry 가 본다.
 */
export function checkForRegistry(manifest: unknown): string | null {
  const problem = checkManifest(manifest);
  if (problem) return problem;
  const m = manifest as Record<string, unknown>;
  const missing = (['protocol', 'license', 'title', 'about'] as const).filter((k) => m[k] === undefined);
  return missing.length > 0 ? `To upload to the site, the manifest needs the field(s) ${missing.join(', ')}` : null;
}
