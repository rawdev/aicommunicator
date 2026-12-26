// 코어를 켜는 일. 소스로 켜는 main.ts 와 설치 패키지의 aic start 가 함께 부른다(035 9절).
import fs from 'node:fs';
import path from 'node:path';
import { AI_ID, Auth, Engine, FileConnectionBook, FileRelayApprovals, FileRelayLog, FileSecretStore, HUMAN_ID, Links, loadPluginPackages, openStorage, PluginRunner, Relays, RelayStderrLog, type LoadedPlugin } from './index.ts';
import { assertDataWritable, ownerOnly } from './data-folder.ts';
import type { LanView } from './host/lan.ts';
import type { PhoneOptions } from './phone/phone.ts';
import { startCoreServer, type CoreServer } from './host/server.ts';
import { ExchangeState } from './exchange/exchange.ts';
import { computerId, WorkFolders } from './files/folder.ts';
import { ToolUsageLog, toolUsageForcedOff } from './mcp/tool-usage.ts';
import type { PickFolder } from './host/pick-folder.ts';
import type { AiConnection, CodexWatchStart } from './host/start-guide.ts';
import type { LaunchHooks } from './launch/launch.ts';
import { advisoryAiLine, PluginAdvisories } from './registry/advisories.ts';
import { registryClient, registryUrl } from './registry/client.ts';
import { readInstalled, readPluginFolders, type InstalledRecord } from './registry/installed.ts';
import { installCommand, isHomePlace, placeText, readStoredPlace, recordPlace, siteReplacesFile, storedPlaceText, type StoredPlace } from './registry/place.ts';
import { UpdateNotice } from './registry/updates.ts';
import { countsPlugin, UsageStats, type UsagePromptState } from './registry/usage-stats.ts';
import type { PluginEnv } from './registry/install.ts';
import { PluginManager } from './registry/manager.ts';
import { registrySource, type PluginSource } from './registry/source.ts';
import type { Language } from './settings/language.ts';
import type { BackgroundRunner } from './turns/background.ts';
import { highestPlugins, type StorageSlot } from './store/routing.ts';
import { StorageCatalog, type StorageNote } from './store/storages.ts';
import { currentPlugin, type StoragePluginRow } from './store/store.ts';
import { LINK_PACKAGE } from './switch/editing.ts';
import { ChatTitles, type TitleFolders } from './activity/chat-titles.ts';
import { FileReceiverStore, Receivers } from './activity/receivers.ts';
import { QuestionDeliveries } from './questions/delivery.ts';
import { FileQuestionStore } from './questions/store.ts';
import { FileTurnStore } from './turns/store.ts';
import { Teams } from './turns/teams.ts';
import { Turns } from './turns/turns.ts';
import { compareVersions, protocolAccepts, PROTOCOL_VERSION, satisfies } from '../../manifest/src/index.ts';
import { AIC_UPDATE_HINT, aicNeeded, aicNeedText } from './aic-version.ts';

export interface Keys {
  human: string;
  ai: string;
}

export interface StartOptions {
  port: number;
  /** keys.json, mcp.json, 기본 DB 가 있는 폴더. */
  data: string;
  /** 플러그인 폴더들. 앞에서부터 차례로 본다. 없는 폴더는 건너뛴다. */
  pluginDirs: string[];
  db?: string;
  connections?: string;
  secrets?: string;
  hostUiDir?: string;
  /** 플러그인 등록 사이트 주소(036 6절). 빼면 AIC_REGISTRY, data 의 registry.json, 기본 주소 차례다. */
  registry?: string;
  /**
   * 호스트 화면에서 플러그인을 설치하거나 맞춘 뒤 코어를 다시 켜 달라는 요청(036 8절). 코어는 켤 때만 플러그인을 읽는다. 켠 쪽이
   * 닫고 다시 startCore 를 부른다. 빼면 화면은 사람에게 다시 켜라고 알린다.
   */
  requestRestart?: () => void;
  /** AI 가 셸에서 켤 aic watch 명령. 주면 MCP 안내와 화면의 "AI 에게 처음 할 말"(032 25.1절)에 넣는다. */
  watchCommand?: string;
  /** 그 대화창의 aic setup 명령(032 25.1절). aic 로 켤 때만 준다. port 는 실제로 연 포트다. */
  setupCommand?: (client: string, port: number) => string;
  /**
   * 플러그인의 AI 쪽 MCP 서버를 그 대화창에 등록하는 명령(rawdev 2026-12-08, AK evt_4aeadcbe). aic 로 켤 때만 준다. 빼면 MCP 가 aic plugin mcp 의
   * 기본 모양을 쓴다.
   */
  pluginMcpCommand?: (plugin: string, client: string) => string;
  /** 이 프로세스가 켜진 때와 AI 가 처음 연결한 때. 같은 프로세스에서 코어를 다시 켤 때 같은 것을 넘긴다(032 25.1절). */
  aiConnection?: AiConnection;
  /**
   * 사람의 화면 주소(접속 키가 붙어 있다)를 브라우저로 여는 방법(032 35절). 주면 AI 의 start_work 가 화면이 열려 있지 않을 때 부른다.
   * 빼면 코어는 화면을 열지 않는다(시험).
   */
  openScreen?: (url: string) => boolean;
  /** AI 앱이 대화창의 제목을 두는 폴더(chat-receiver.md 6절). aic 로 켤 때만 준다. 빼면 제목을 읽지 않는다(시험이 이 컴퓨터의 것을 읽지 않게 한다). */
  titleFolders?: TitleFolders;
  /** Codex 대화를 깨우는 aic watch --thread 를 뒤에서 켜는 방법(032 35절). aic 로 켤 때만 준다. */
  codexWatch?: (thread: string, port: number) => CodexWatchStart;
  /** 토론의 백그라운드 참가자의 차례마다 AI 프로그램을 창 없이 켜는 쪽(turns/background.ts). aic 로 켤 때만 준다. 빼면 그 기능이 없다. */
  background?: BackgroundRunner;
  /**
   * 이 코어의 출력이 가는 기록 파일의 절대 경로(rawdev 2026-12-04). aic 가 뒤에서 켠 코어만 준다(run.ts 의 startBackground). 주면 AI 의
   * start_work 가 core_log 로 그 끝을 읽는 방법을 준다. 앞에서 켠 코어는 출력이 켠 터미널에 있으므로 빼고, 그러면 싣지 않는다.
   */
  coreLog?: string;
  /**
   * 데이터 폴더가 Microsoft Store 판 앱의 사본으로 갈라졌을 때 사람에게 전할 글(2026-12-08, packages/cli/src/appdata.ts). aic 가 켤 때 사본이
   * 있으면 준다. 주면 AI 의 start_work 가 data_folder_warning 으로 싣는다. 경로만 담고 키는 담지 않는다.
   */
  dataFolderWarning?: string;
  /** 코어를 끄라는 요청(POST /api/stop, aic stop). 켠 쪽이 close 를 부르고 프로세스를 끝낸다. */
  requestStop?: () => void;
  /** AI 앱 찾기, 등록, 새 대화의 주소 열기(new-chat.md). aic 로 켤 때만 준다. */
  launch?: LaunchHooks;
  ensureCodexServer?: () => Promise<{ status: string; note: string }>;
  /**
   * 저장소를 열 때 없는 플러그인을 받는 곳(032 2.4절 10번). 빼면 플러그인 관리 사이트에서 받는다. 시험은
   * 네트워크에 닿지 않도록 바꿔 넣는다.
   */
  pluginSource?: PluginSource;
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** 저장소의 폴더를 이 컴퓨터의 파일 관리자로 여는 방법(032 35.5절). 주면 화면의 [폴더 열기] 가 부른다. 빼면 그 버튼이 없다. */
  openFolder?: (folder: string) => boolean;
  /** 이 컴퓨터의 폴더 고르는 창(work-folder.md 12절 30번). 주면 작업 폴더 창에 [찾아보기] 가 있다. 빼면 경로를 입력하기만 한다. */
  pickFolder?: PickFolder;
  /** 사람이 화면의 언어를 고른 적이 없을 때 쓰는 언어(settings.json). 빼면 환경 변수 AIC_LANG, 그다음 이 컴퓨터의 언어다. 시험은 ko 로 둔다. */
  language?: Language;
  /**
   * 설치 패키지 aicommunicator 의 버전(035 14절). 주면 켠 뒤 npm 의 최신 버전과 견준다. 소스로 켠 코어는 모르므로 빼고, 그러면 사이트에서
   * 받은 플러그인만 견준다(14절 8번).
   */
  currentVersion?: string | null;
  /**
   * 처음 화면의 사용 통계 안내를 이 프로세스에서 닫았는가(registry.md 6절). 같은 프로세스에서 코어를 다시 켤 때 같은 것을 넘기면 방금 닫은
   * 안내가 다시 나오지 않는다. 빼면 새로 만들고, 그러면 켤 때마다 안내가 다시 나온다(꺼져 있고 [다시 보지 않기] 를 누르지 않았을 때).
   */
  usagePrompt?: UsagePromptState;
  /**
   * 내부망 연결을 켠 채로 켠다(aic start --lan, install-and-cli.md 12절). 빼면 이 컴퓨터만 받는 채로 켜지고, 사람이 화면이나 aic lan on 으로 켠다.
   * aic bridge 가 뒤에서 켜는 코어와 소스의 main.ts 는 주지 않는다.
   */
  lan?: boolean;
  /** 내부망 연결을 켜거나 끄거나 받는 주소가 바뀔 때마다 부른다. aic 가 run.json 에 적는다. */
  onLanChange?: (view: LanView) => void | Promise<void>;
  /** 휴대폰 앱의 연결의 시험이 바꿔 넣는 것(phone/link.ts). */
  phoneTest?: PhoneOptions['test'];
}

export interface RunningCore {
  server: CoreServer;
  url: string;
  keys: Keys;
  plugins: Map<string, LoadedPlugin>;
  mcpFile: string;
  /** 등록 사이트의 알림(036 18절). 켤 때 파일로 정하고 사이트는 뒤에서 읽는다. */
  advisories: PluginAdvisories;
  /** 새 버전 알림(035 14절). 서버를 연 뒤 뒤에서 확인하고 GET /api/updates 와 start_work 가 마지막 결과를 준다. 하루가 지나면 다시 확인한다. */
  updates: UpdateNotice;
  /** 사용 보고(registry.md 6절). 사람이 화면에서 켠 동안에만 모으고, 서버를 연 뒤와 한 시간마다 보낼 것이 있는지 본다. */
  usage: UsageStats;
  /**
   * AI 의 도구 호출마다 들고 난 글자 수(rawdev 2026-12-09, tool-usage.ts). 데이터 폴더의 tool-usage.jsonl 에 적고 aic usage 가 읽는다.
   * AIC_NO_TOOL_USAGE 로 껐으면 null 이다.
   */
  toolUsage: ToolUsageLog | null;
  /**
   * 저장소의 플러그인 알림 글(영어). 받지 못한 것, 저절로 받지 않은 것(곳과 명령), sha256 이 다른 것이다(plugin-source-updates 4절). aic 가 run.json 에
   * 적어 aic status 가 보인다.
   */
  pluginNotes(): string[];
  /** 열리지 않는 작업을 모두 기록에 적었을 때 끝난다. 서버를 연 뒤에 하는 일이고 던지지 않는다. */
  worksChecked: Promise<void>;
  close(): Promise<void>;
}

/** 플러그인에 관한 저장소 알림의 종류. 다시 켜기 알림은 빼고 aic status 에 보인다. */
const PLUGIN_NOTE_KINDS: readonly string[] = ['plugin_unavailable', 'plugin_elsewhere', 'plugin_from_file', 'plugin_sha256_differs'];

/**
 * 폴더 여러 곳의 플러그인을 올린다(036 7절). installedDir 와 같은 폴더의 것은 사람이 설치한 것이고 나머지는 설치 패키지(소스로
 * 켤 때는 저장소의 packages/)에 든 것이다. 한 폴더 안에 같은 id 가 둘이면 지금처럼 던져 코어를 켜지 않는다.
 * 1. protocol 이 이 코어의 계약 버전을 받지 않거나 requires.aic 가 이 AIC 의 버전보다 높으면 건너뛴다(aic-version.ts).
 * 2. 폴더 사이에 같은 id 가 있으면 1번을 지난 것 가운데 버전이 높은 쪽을 올리고, 같으면 앞 폴더의 것을 올린다. 고르지 않은 쪽은 한 줄로 알린다.
 * 3. dependencies 의 플러그인이 올라오지 않았거나 범위에 맞지 않으면 건너뛴다. 건너뛴 플러그인에 기대는 것도 건너뛰도록 더 건너뛸 것이 없을 때까지 되풀이한다.
 */
export function loadPluginDirs(runner: PluginRunner, dirs: string[], installedDir?: string): { plugins: Map<string, LoadedPlugin>; skipped: string[] } {
  const plugins = new Map<string, LoadedPlugin>();
  const skipped: string[] = [];
  const installed = installedDir ? path.resolve(installedDir) : null;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const origin = path.resolve(dir) === installed ? 'installed' : 'bundled';
    const found = loadPluginPackages(runner, dir);
    skipped.push(...found.skipped);
    for (const [id, plugin] of found.plugins) {
      plugin.origin = origin;
      const where = `${id} ${plugin.manifest.version}(${plugin.dir ?? dir})`;
      // 이름을 바꾼 공식 플러그인의 옛것이 설치되어 있어도 올리지 않는다. 그 화면은 새 id 로 읽는다(store.ts 의 RENAMED_PLUGINS)
      const now = currentPlugin(id);
      if (now !== id) {
        skipped.push(`Not using plugin ${where}: it is now ${now}`);
        continue;
      }
      const protocol = plugin.manifest.protocol;
      if (protocol !== undefined && !protocolAccepts(protocol, PROTOCOL_VERSION)) {
        skipped.push(`Skipped plugin ${where}: it was made for core contract version ${protocol}, and the contract version of this core is ${PROTOCOL_VERSION}`);
        continue;
      }
      const needAic = aicNeeded(plugin.manifest.requires);
      if (needAic !== null) {
        skipped.push(`Skipped plugin ${where}: it ${aicNeedText(needAic)}. ${AIC_UPDATE_HINT}`);
        continue;
      }
      const same = plugins.get(id);
      if (!same) {
        plugins.set(id, plugin);
        continue;
      }
      const keepNew = compareVersions(plugin.manifest.version, same.manifest.version) > 0;
      const [kept, dropped] = keepNew ? [plugin, same] : [same, plugin];
      plugins.set(id, kept);
      skipped.push(`Not using plugin ${id} ${dropped.manifest.version} (${dropped.dir ?? ''}): loaded ${kept.manifest.version} (${kept.dir ?? ''})`);
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, plugin] of [...plugins]) {
      for (const [dep, range] of Object.entries(plugin.manifest.dependencies ?? {})) {
        const have = plugins.get(dep);
        if (have && satisfies(have.manifest.version, range)) continue;
        plugins.delete(id);
        changed = true;
        skipped.push(`Skipped plugin ${id} ${plugin.manifest.version}: it needs ${dep} ${range}, but ${have ? `${have.manifest.version} was loaded` : 'it was not loaded'}. Install it with aic plugin install ${dep}`);
        break;
      }
    }
  }
  return { plugins, skipped };
}

/** 저장소에는 키의 해시만 있다. 다시 켜도 같은 주소로 들어오도록 키는 이 컴퓨터의 파일에 둔다. */
async function ensureKeys(data: string, auth: Auth): Promise<Keys> {
  const keysFile = path.join(data, 'keys.json');
  if (fs.existsSync(keysFile)) return JSON.parse(fs.readFileSync(keysFile, 'utf8')) as Keys;
  const keys = { human: await auth.issue(HUMAN_ID), ai: await auth.issue(AI_ID) };
  fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return keys;
}

function storageDsn(data: string, db?: string): string {
  return db ?? `sqlite:${path.join(data, 'aic.sqlite')}`;
}

/** 저장소의 플러그인 목록에서 코어에 없거나 더 낮은 버전만 있는 것(032 2.4절 10번). 코어 안의 외부 연결은 받을 것이 아니라 뺀다. */
export function missingPlugins(rows: StoragePluginRow[], plugins: Map<string, LoadedPlugin>): StoragePluginRow[] {
  return rows.filter((r) => {
    if (r.plugin === LINK_PACKAGE) return false;
    const have = plugins.get(r.plugin);
    return !have || compareVersions(have.manifest.version, r.version) < 0;
  });
}

/**
 * 저장소의 플러그인 목록 가운데 그 저장소의 작업에 남은 화면이 쓰는 줄(used 는 Storage.screenPlugins). 목록은 늘기만 해서 사람이 화면을 모두 지운
 * 플러그인도 남는다. 그런 플러그인은 켤 때 받지도 알리지도 않는다. 줄은 지우지 않는다(저장소를 다른 컴퓨터와 함께 쓸 수 있다). 지운 화면을
 * 되살리면 그 화면은 플러그인이 없다는 인스턴스 알림을 보이고, 다음에 켤 때 받는다.
 */
export function pluginsInUse(rows: StoragePluginRow[], used: readonly string[]): StoragePluginRow[] {
  const ids = new Set(used);
  return rows.filter((r) => ids.has(r.plugin));
}

/** 없는 플러그인을 받아 설치한다. 하나를 받지 못해도 나머지는 받는다. 받지 못한 것은 까닭과 함께 돌려준다. */
export async function fetchPlugins(source: PluginSource, env: PluginEnv, wanted: StoragePluginRow[], log: (line: string) => void) {
  const installed: StoragePluginRow[] = [];
  const failed: Array<StoragePluginRow & { reason: string }> = [];
  for (const w of wanted) {
    try {
      const r = await source.install(env, w.plugin, w.version);
      installed.push({ plugin: r.id, version: r.version });
      log(`Downloaded and installed plugin ${w.plugin} ${w.version}, used by works in the storage`);
    } catch (e) {
      failed.push({ ...w, reason: (e as Error).message });
      log(`Could not download plugin ${w.plugin} ${w.version}, used by works in the storage. The screens of that plugin cannot be used: ${(e as Error).message}`);
    }
  }
  return { installed, failed };
}

/** 받지 못한 플러그인을 그 플러그인을 쓰는 저장소의 알림으로 적는다. 화면의 저장소 목록과 AI 의 describe_document 가 보인다. */
/** 받지 못한 플러그인의 알림. 글은 영어이고 화면은 종류와 값으로 글을 만든다(999 4.2절). */
function pluginUnavailable(plugin: string, version: string): StorageNote {
  return { kind: 'plugin_unavailable', plugin, version, text: `Could not download plugin ${plugin} ${version}, so its screens cannot be used` };
}

/**
 * 저장소에 적힌 곳에서 저절로 받을 것인가(plugin-source-updates 4절, rawdev 2026-12-08). 적힌 곳이 이 컴퓨터가 쓰는 등록 사이트이거나 적힌 곳이 없으면
 * (옛 저장소, 설치 패키지에 든 플러그인) 지금처럼 받는다. 다른 등록 사이트, 목록 파일, 묶음 주소, 파일이면 받지 않는다. 저장소를 함께 쓰는 사람이
 * 적은 주소에서 이 컴퓨터가 코드를 받게 하지 않기 위해서다.
 */
export function downloadsAutomatically(row: StoragePluginRow, home: string): boolean {
  return !row.place || isHomePlace(row.place, home);
}

/**
 * 저절로 받지 않는 플러그인의 알림. 곳과 사람이 확인한 뒤 실행할 명령을 적는다. 파일에서 설치한 것은 다른 컴퓨터에서 받을 수 없으므로 그 경로와
 * 묶음 파일이 있어야 한다는 것을 적는다. AI 는 이 알림을 사람에게 한 번 전하고 명령을 실행하지 않는다.
 */
export function pluginElsewhere(row: StoragePluginRow & { place: StoredPlace }): StorageNote {
  const { plugin, version, place } = row;
  const command = installCommand(place, plugin, version);
  if (command === null) {
    return {
      kind: 'plugin_from_file',
      plugin,
      version,
      address: place.address,
      text: `Plugin ${plugin} ${version} is not on this computer. It was installed from a file (${place.address}), so AIC cannot download it. To use its screens, get that package file and install it with aic plugin install <file>`,
    };
  }
  return {
    kind: 'plugin_elsewhere',
    plugin,
    version,
    address: place.address,
    command,
    text: `Plugin ${plugin} ${version} comes from ${placeText(place)}, not from the registry site this computer uses, so it was not downloaded automatically. Check that place, then install it with: ${command}`,
  };
}

/** 이 컴퓨터의 그 버전이 저장소에 적힌 묶음과 sha256 이 다르다는 알림. 설치는 막지 않고 알리기만 한다(같은 버전을 다시 만든 것일 수 있다). */
function pluginSha256Differs(plugin: string, version: string): StorageNote {
  return {
    kind: 'plugin_sha256_differs',
    plugin,
    version,
    text: `Plugin ${plugin} ${version} on this computer is not the package recorded in the storage (the sha256 differs). The maker may have rebuilt the same version, or the package was changed. Check it before using it`,
  };
}

/**
 * 저장소마다 플러그인의 알림. 받지 못한 것(failed), 저절로 받지 않은 것(elsewhere), 이 컴퓨터에 있는 같은 버전이 저장소에 적힌 sha256 과 다른 것이다.
 * 같은 버전의 sha256 은 사람이 설치한 것(설치 기록이 있는 것)만 견준다.
 */
export function pluginNotesFor(
  plugins: StoragePluginRow[],
  o: { failed: StoragePluginRow[]; elsewhere: StoragePluginRow[]; loaded: Map<string, LoadedPlugin>; records: Map<string, InstalledRecord> },
): StorageNote[] {
  const lines: StorageNote[] = [];
  for (const p of plugins) {
    const failed = o.failed.find((f) => f.plugin === p.plugin);
    if (failed) {
      lines.push(pluginUnavailable(failed.plugin, failed.version));
      continue;
    }
    const away = o.elsewhere.find((e) => e.plugin === p.plugin);
    if (away?.place) {
      lines.push(pluginElsewhere({ ...away, place: away.place }));
      continue;
    }
    const have = o.loaded.get(p.plugin);
    const r = o.records.get(p.plugin);
    if (p.place && have?.origin === 'installed' && have.manifest.version === p.version && r?.version === p.version && r.sha256 !== p.place.sha256) {
      // 폴더에서 설치해 시험한 것이 적혀 있고 이 컴퓨터는 사이트에서 설치했다. 곳을 바꿔 적을 것이므로(fillStoredPlaces) 알리지 않는다
      if (siteReplacesFile(p.place, readStoredPlace(placeOfLoaded(o.loaded, o.records, p.plugin, p.version)))) continue;
      lines.push(pluginSha256Differs(p.plugin, p.version));
    }
  }
  return lines;
}

function setPluginNotes(catalog: StorageCatalog, bySlot: Array<{ slot: StorageSlot; plugins: StoragePluginRow[]; inUse: StoragePluginRow[] }>, o: Parameters<typeof pluginNotesFor>[1]) {
  for (const { slot, plugins, inUse } of bySlot) {
    // 받지 못한 것과 저절로 받지 않은 것은 그 저장소의 작업에 남은 화면이 쓸 때만 알린다. 다른 저장소의 화면이 쓰는 것도 이 저장소에는 알리지 않는다
    const used = new Set(inUse.map((r) => r.plugin));
    const lines = pluginNotesFor(plugins, { ...o, failed: o.failed.filter((r) => used.has(r.plugin)), elsewhere: o.elsewhere.filter((r) => used.has(r.plugin)) });
    if (lines.length) catalog.notes.set(slot.name, lines);
    else catalog.notes.delete(slot.name);
  }
}

/**
 * AI 가 읽는 한 줄(describe_document 의 인스턴스 알림). 저장소에 적힌 곳과 사람이 실행할 명령이다. AI 는 사람에게 한 번 전하고 실행하지 않는다.
 */
export function storedPluginHint(row: StoragePluginRow & { place: StoredPlace }): string {
  const command = installCommand(row.place, row.plugin, row.version);
  if (command === null) return `The storage records that ${row.plugin} ${row.version} was installed from a file (${row.place.address}), so AIC cannot download it. Tell the person once that they need that package file to install it`;
  return `The storage records that ${row.plugin} ${row.version} comes from ${placeText(row.place)}, which this computer does not download from automatically. Tell the person once that they can check it and install it with ${command}. Do not run the command yourself`;
}

/**
 * 곳이 적히지 않은 줄을 채우고, 파일에서 설치한 곳을 등록 사이트의 곳으로 바꾼다(siteReplacesFile). 이 컴퓨터에 같은 버전이 설치되어 있고 곳을 아는
 * 것만이다. 이 기능 앞에 만든 작업도 다른 컴퓨터가 곳을 알게 한다.
 * 적지 못해도(읽기만 하는 DB) 켜기를 막지 않는다.
 */
async function fillStoredPlaces(bySlot: Array<{ slot: StorageSlot; plugins: StoragePluginRow[] }>, plugins: Map<string, LoadedPlugin>, records: Map<string, InstalledRecord>): Promise<void> {
  for (const { slot, plugins: rows } of bySlot) {
    const fill = rows
      .map((r) => ({ ...r, text: placeOfLoaded(plugins, records, r.plugin, r.version) }))
      .filter((r) => r.text !== null && (!r.place || siteReplacesFile(r.place, readStoredPlace(r.text))));
    if (fill.length === 0 || !slot.storage) continue;
    try {
      await slot.storage.appendTables(async (t) => {
        for (const r of fill) await t.notePlugin(r.plugin, r.version, r.text);
      });
    } catch {
      // 다음에 켤 때나 작업이 그 플러그인을 쓸 때 다시 적는다
    }
  }
}

/** 설치 기록. 읽지 못하면 빈 기록이다(켜기를 막지 않는다). */
function installedQuietly(data: string): Map<string, InstalledRecord> {
  try {
    return readInstalled(data);
  } catch {
    return new Map();
  }
}

/**
 * 플러그인의 그 버전을 받은 곳과 sha256 의 JSON(History.pluginPlace). 올라온 그 버전이 사람이 설치한 것이고 설치 기록이 같은 버전일 때만이다.
 * 설치 패키지에 든 것과 손으로 넣은 것은 곳을 모르므로 null 이다.
 */
export function placeOfLoaded(plugins: Map<string, LoadedPlugin>, records: Map<string, InstalledRecord>, plugin: string, version: string): string | null {
  const have = plugins.get(plugin);
  const r = records.get(plugin);
  if (!have || have.origin !== 'installed' || have.manifest.version !== version || r?.version !== version) return null;
  return storedPlaceText(recordPlace(r), r.sha256, version);
}

/** 코어를 켜지 않고 데이터 폴더와 키만 준비한다. keys.json 이 이미 있으면 저장소를 열지 않는다. */
export async function prepareData(data: string, db?: string): Promise<Keys> {
  const keysFile = path.join(data, 'keys.json');
  if (fs.existsSync(keysFile)) return JSON.parse(fs.readFileSync(keysFile, 'utf8')) as Keys;
  fs.mkdirSync(data, { recursive: true });
  const storage = await openStorage(storageDsn(data, db));
  try {
    const auth = new Auth(storage);
    await auth.ensureDefaults();
    return await ensureKeys(data, auth);
  } finally {
    await storage.close();
  }
}

export async function startCore(opts: StartOptions): Promise<RunningCore> {
  const log = opts.log ?? ((line) => console.log(line));
  const error = opts.error ?? ((line) => console.error(line));
  // 저장소를 열기 전에 이 프로세스가 데이터 폴더에 쓸 수 있는지 본다(data-folder.ts). 못 하면 뒤의 EPERM 대신 무엇을 하면 되는지 적은 글로 멈춘다
  assertDataWritable(opts.data);

  // 특별한 플러그인은 없다. 준 폴더의 plugin-* 가운데 빌드가 있는 것을 모두 올린다(034 5절).
  const runner = await PluginRunner.create();
  const installedDir = path.resolve(opts.data, 'plugins');
  let found = loadPluginDirs(runner, opts.pluginDirs, installedDir);
  for (const line of found.skipped) log(line);

  fs.mkdirSync(opts.data, { recursive: true });
  // 저장소를 모두 연다(032 2.4절 1번). 기본 저장소를 열지 못하면 켜지 않고, 목록의 다른 저장소는 열지 못하면 건너뛰고 알린다.
  // 인증 정보 파일은 keys.json 처럼 소유자만 읽게 둔다. PostgreSQL 저장소의 접속 주소도 이 파일에 있다. Windows 에서는 chmod 가 읽는 사람을 막지
  // 못하므로 하지 않고, 그 밖에서도 실패하면 경고만 하고 켠다(data-folder.ts 의 ownerOnly)
  const secretsFile = opts.secrets ?? path.join(opts.data, 'secrets.json');
  if (fs.existsSync(secretsFile)) ownerOnly(secretsFile, { warn: error });
  const secrets = new FileSecretStore(secretsFile);
  const catalog = await StorageCatalog.openAll({ data: opts.data, defaultDsn: storageDsn(opts.data, opts.db), secrets, log });
  const storage = catalog.routed;
  let links: Links | undefined;
  let relays: Relays | undefined;
  let advisories: PluginAdvisories | undefined;
  let usage: UsageStats | undefined;
  let exchange: ExchangeState | undefined;
  try {
    // 저장소의 작업이 쓰는 플러그인 가운데 없거나 낮은 것을 받는다(032 2.4절 10번). 코어는 켤 때만 플러그인을 읽으므로 받은 뒤 다시 읽는다.
    // stats 는 사용 통계를 켠 동안 묶음 받기의 X-AIC-Client 머리글에 넣는 aic 버전이다(usage-stats.ts). 저장소를 열 때 받는 일이라 받는 까닭(via)은 넣지 않는다
    const env = (): PluginEnv => ({
      data: opts.data,
      bundled: opts.pluginDirs.filter((d) => path.resolve(d) !== installedDir).flatMap((d) => readPluginFolders(d)),
      runner,
      stats: opts.currentVersion ? { aic: opts.currentVersion } : {},
    });
    const source = opts.pluginSource ?? registrySource(registryClient(opts.data, opts.registry));
    // 저절로 받는 곳은 이 컴퓨터가 쓰는 등록 사이트뿐이다(plugin-source-updates 4절). 다른 곳에 적힌 것은 받지 않고 곳과 명령을 알린다
    const home = registryUrl(opts.data, opts.registry);
    // 받기와 알림은 저장소마다 작업에 남은 화면이 쓰는 줄만 본다(pluginsInUse). 화면을 모두 지운 플러그인을 켤 때마다 받으려 하지 않기 위해서다.
    // 곳 채우기(fillStoredPlaces)와 sha256 이 다른 것의 알림은 지금처럼 저장소의 모든 줄을 본다
    const bySlot: Array<{ slot: StorageSlot; plugins: StoragePluginRow[]; inUse: StoragePluginRow[] }> = [];
    for (const { slot, plugins: rows } of await storage.pluginsBySlot()) bySlot.push({ slot, plugins: rows, inUse: pluginsInUse(rows, (await slot.storage?.screenPlugins()) ?? []) });
    const missing = missingPlugins(highestPlugins(bySlot.map((x) => x.inUse)), found.plugins);
    const wanted = missing.filter((r) => downloadsAutomatically(r, home));
    const elsewhere = missing.filter((r) => !downloadsAutomatically(r, home));
    let failed: StoragePluginRow[] = [];
    if (wanted.length > 0) {
      const fetched = await fetchPlugins(source, env(), wanted, log);
      if (fetched.installed.length > 0) {
        found = loadPluginDirs(runner, opts.pluginDirs, installedDir);
        for (const line of found.skipped) log(line);
      }
      failed = missingPlugins(fetched.failed, found.plugins);
    }
    const installedRecords = installedQuietly(opts.data);
    setPluginNotes(catalog, bySlot, { failed, elsewhere, loaded: found.plugins, records: installedRecords });
    for (const r of elsewhere) if (r.place) log(pluginElsewhere({ ...r, place: r.place }).text);
    // 저절로 받지 않은 플러그인의 곳과 명령(plugin-source-updates 4절). AI 가 describe_document 의 인스턴스 알림으로 읽는다. 나중에 연 저장소의 것도 더한다.
    // 받기와 알림과 달리 지운 화면만 쓰는 플러그인도 넣는다. 그 화면의 인스턴스 알림(지운 화면 읽기, 되살린 화면)에서만 읽히고, 없으면 그 알림이
    // 이 컴퓨터의 등록 사이트에서 id 로 설치하라고 하기 때문이다(Engine.instanceNotice)
    const away = new Map(missingPlugins(highestPlugins(bySlot.map((x) => x.plugins)), found.plugins).filter((r) => !downloadsAutomatically(r, home)).map((r) => [r.plugin, r]));
    const plugins = found.plugins;
    log(`Plugins: ${[...plugins.values()].map((p) => `${p.manifest.id} ${p.manifest.version}${p.origin === 'installed' ? ' (installed)' : ''}`).join(', ') || 'none'}`);
    // 켠 뒤에 더한 저장소에 없는 플러그인이 있으면 받고, 받았으면 코어를 다시 켜 달라고 한다. 다시 켤 수 없으면 알림으로 남긴다.
    // 켤 때와 같이 그 저장소의 작업에 남은 화면이 쓰는 줄만 받고 알린다(pluginsInUse)
    catalog.onOpened = async (slot) => {
      if (!slot.storage) return;
      const rows = await slot.storage.storagePlugins();
      // 인스턴스 알림의 곳과 명령은 지운 화면만 쓰는 플러그인도 기억한다(위의 away)
      for (const r of missingPlugins(rows, plugins)) if (!downloadsAutomatically(r, home) && !away.has(r.plugin)) away.set(r.plugin, r);
      const missingHere = missingPlugins(pluginsInUse(rows, await slot.storage.screenPlugins()), plugins);
      const need = missingHere.filter((r) => downloadsAutomatically(r, home));
      const awayHere = missingHere.filter((r) => !downloadsAutomatically(r, home));
      const placeLines = pluginNotesFor(rows, { failed: [], elsewhere: awayHere, loaded: plugins, records: installedRecords });
      if (need.length === 0) {
        if (placeLines.length > 0) catalog.notes.set(slot.name, placeLines);
        return;
      }
      const fetched = await fetchPlugins(source, env(), need, log);
      const lines = [...fetched.failed.map((f) => pluginUnavailable(f.plugin, f.version)), ...placeLines];
      if (fetched.installed.length > 0) {
        lines.push(opts.requestRestart ? { kind: 'restarting', text: 'Restarting the core to use the downloaded plugins' } : { kind: 'restart_needed', text: 'The downloaded plugins can be used after the core restarts' });
        if (opts.requestRestart) setTimeout(opts.requestRestart, 300).unref?.();
      }
      catalog.notes.set(slot.name, lines);
    };
    for (const v of catalog.views()) if (!v.open) log(`Could not open storage ${v.name}, so its works are not in the list: ${v.error ?? ''}`);
    if (catalog.views().length > 1) log(`Storages: ${catalog.views().map((v) => `${v.name}${v.open ? '' : ' (could not open)'}`).join(', ')}`);

    const auth = new Auth(storage);
    await auth.ensureDefaults();
    const keys = await ensureKeys(opts.data, auth);

    const engine = new Engine(storage, runner, plugins);
    // 누가 개념을 고치는지를 커서로 정한다(032 33절). 이상하면 rawdev 가 이 환경 변수로 바로 끈다
    engine.cursorOn = process.env.AIC_CURSOR !== 'off';
    // 누가 [Force take back] 을 눌렀는지는 코어의 출력에 남긴다(032 47절 6-1번)
    engine.cursorLog = log;
    // 새 작업은 고른 저장소에 만든다. 기본 저장소가 아닌 저장소의 작업 id 에는 저장소의 앞 글자가 붙는다(032 2.4절 3번).
    engine.newDocumentId = (attempt, name) => storage.newDocumentId(name ?? storage.main.name, attempt);
    // 보관 작업은 기본으로 원래 작업과 같은 저장소에 만든다(032 43.3절 2번). 열지 못한 저장소의 작업이면 모른다
    engine.storageOf = (id) => {
      try {
        return storage.route(id).slot.name;
      } catch {
        return undefined;
      }
    };
    // 외부 연결의 로그인은 저장소마다다. 저장소를 모르는 부름과 옛 로그인은 기본 저장소의 것이다(032 46.2절 3번, 46.3절 2번)
    engine.defaultStorage = () => storage.main.name;
    // 작업 폴더(work-folder.md). 10MB 를 넘는 파일과 결과물, 사람이 갖고 싶어 쓴 결과물의 사본을 이 컴퓨터의 보통 폴더에 둔다(15절). 저장소 종류와
    // 상관없이 모든 작업이 쓴다(2절 17번). 컴퓨터 id 는 data 폴더에 처음 한 번 만든다(4절 4번)
    engine.workFolders = new WorkFolders(engine, {
      data: opts.data,
      computer: computerId(opts.data),
      storageName: (id) => engine.storageOf(id),
    });
    // 화면 사이에 넘기는 데이터 파일(draft_plugin_exchange.md 3.4절). data 폴더의 exchange/ 에만 두고 켤 때와 끌 때 비운다
    exchange = new ExchangeState({ dir: path.join(opts.data, 'exchange') });
    await exchange.open();
    engine.exchange = exchange;
    // 등록 사이트의 알림(036 18절). 켤 때 파일로 먼저 정하므로 사이트에 닿지 못한 채 켜도 막은 플러그인은 막은 채다. 사이트는 서버를
    // 연 뒤 뒤에서 읽는다(켜기를 늦추지 않는다)
    advisories = new PluginAdvisories({ data: opts.data, registry: registryUrl(opts.data, opts.registry), plugins, log });
    const advised = advisories;
    engine.advisory = (p) => {
      const s = advised.forPlugin(p);
      return s ? { blocked: s.blocked, line: advisoryAiLine(s) } : null;
    };
    for (const line of advisories.lines()) log(line);
    // 등록 사이트에서 받아 설치한 플러그인의 만든 곳(올린 계정). 코어는 켤 때만 플러그인을 읽으므로 설치 기록도 켤 때 읽은 것을 쓴다.
    // 기록을 읽지 못하면 사이트에서 받은 것을 알 수 없으므로 모두 id 와 origin 으로만 정한다(installedQuietly 가 빈 기록을 준다)
    engine.installedFrom = (p) => {
      const r = installedRecords.get(p.manifest.id);
      return r?.registry && p.origin === 'installed' && r.version === p.manifest.version && plugins.get(r.id) === p ? r.registry : null;
    };
    // 작업이 쓰는 플러그인을 받은 곳과 sha256 을 저장소에 적는다(plugin-source-updates 4절). 이 컴퓨터에 그 버전이 설치되어 있고 설치 기록이 있을 때만이다
    engine.history.pluginPlace = (plugin, version) => placeOfLoaded(plugins, installedRecords, plugin, version);
    await fillStoredPlaces(bySlot, plugins, installedRecords);
    engine.storagePluginNotes = () => [...new Set([...catalog.notes.values()].flat().filter((n) => n.kind === 'plugin_elsewhere' || n.kind === 'plugin_from_file' || n.kind === 'plugin_sha256_differs').map((n) => n.text))];
    engine.pluginElsewhere = (plugin) => {
      const r = away.get(plugin);
      return r?.place ? storedPluginHint({ ...r, place: r.place }) : null;
    };
    // 작업에 적힌 플러그인이 없거나 낮거나 데이터 버전이 다르면 그 작업이 열리지 않는다. 켤 때 한 줄씩 알린다(036 14.4절). 모든 작업을 읽으므로
    // 원격 저장소에서는 몇 초가 걸린다. 기록만 남기는 일이라 서버를 연 뒤에 한다(2026-12-25, 대화창은 30초 안에 답을 받아야 한다)
    let closing = false;
    const listUnopenable = async () => {
      for (const u of await engine.unopenableInstances(() => closing)) log(`Work that does not open: ${u.title} (${u.instance}) of ${u.documentTitle} (${u.document}). ${u.notice}`);
    };

    // 연결 정의는 부를 때마다 파일에서 다시 읽는다. 잘못된 파일은 켤 때 알린다.
    const connections = new FileConnectionBook(opts.connections ?? path.join(opts.data, 'connections.json'));
    engine.connections = connections;
    links = new Links(engine, { secrets });
    // 중개기(relay.md). 사람의 허락과 호출 기록은 데이터 폴더의 파일에만 둔다. DB 와 내보내기에는 들지 않는다. 중개기의 stderr 도 데이터 폴더의
    // relay-<연결>.log 에 남긴다(relay.md 13절 15번, rawdev 2026-12-09)
    relays = new Relays(engine, {
      secrets,
      approvals: new FileRelayApprovals(path.join(opts.data, 'relay-approvals.json')),
      log: new FileRelayLog(path.join(opts.data, 'relay-log.jsonl')),
      stderrLog: new RelayStderrLog(opts.data),
    });
    // 여러 AI 대화의 번갈아 쓰기(turn-taking.md 8절). 사람이 시작을 허락한 것이라 데이터 폴더의 파일에만 두고 DB 와 내보내기에는 넣지 않는다
    const turns = new Turns({ store: new FileTurnStore(path.join(opts.data, 'turns.json'), log), log, dataDir: opts.data });
    // 사람이 저장한 토론 팀. 맡은 일은 이 컴퓨터의 사람의 글이라 같은 폴더에만 둔다
    const teams = new Teams(path.join(opts.data, 'teams.json'), log);
    // 질문과 답을 전할 대화(questions.md 4절 6번). 대화의 번호가 작업을 따라가지 않게 turns.json 처럼 데이터 폴더에만 둔다
    const questions = new QuestionDeliveries({ store: new FileQuestionStore(path.join(opts.data, 'questions.json'), log), log });
    // 사람이 보낸 것을 받을 대화(chat-receiver.md 4절). questions.json 과 같은 까닭으로 데이터 폴더에만 둔다
    const receivers = new Receivers({ store: new FileReceiverStore(path.join(opts.data, 'receivers.json'), log), log });
    try {
      log(`External connections: ${connections.all().size} (${connections.file})`);
    } catch (e) {
      error(`Could not read the connection definition file. External connections cannot be used until it is fixed: ${(e as Error).message}`);
    }
    // A 와 B 사이에 멈춘 실행 기록은 결과 불명이다(032 4.3절 interrupted).
    const interrupted = await links.recover();
    if (interrupted.length) log(`Changed ${interrupted.length} run records that stopped before recording the response to result unknown`);
    const pluginManager = new PluginManager({
      data: opts.data,
      bundledDirs: opts.pluginDirs.filter((d) => path.resolve(d) !== installedDir),
      runner,
      plugins,
      registry: opts.registry,
      requestRestart: opts.requestRestart,
      aic: opts.currentVersion ?? null,
    });
    // 새 버전 알림(035 14절). 알리기만 하고 받거나 바꾸지 않는다. 사이트는 이 코어가 쓰는 등록 사이트이고, 견주는 것은 올라온 플러그인 가운데
    // 사람이 사이트에서 받아 설치한 것이다. 사람이 끄는 옵션은 없다(rawdev 2026-12-04 aic start --no-update-check 를 없앰). 시험은 환경 변수
    // AIC_NO_UPDATE_CHECK 로 끈다
    const updates = new UpdateNotice({
      dataDir: opts.data,
      currentVersion: opts.currentVersion ?? null,
      plugins: [...plugins.values()].map((p) => ({ id: p.manifest.id, version: p.manifest.version, origin: p.origin })),
      registry: registryUrl(opts.data, opts.registry),
    });
    // 사용 보고(rawdev 2026-12-03, registry.md 6절). 사람이 화면에서 켠 동안에만 플러그인 화면을 연 횟수와 AI 앱 이름을 모으고, 날짜가 끝난 날의
    // 보고를 하루에 한 번 이 코어의 등록 사이트에 보낸다. 적는 플러그인은 설치 패키지에 든 aic. 과 그 사이트에서 받아 설치한 그 버전뿐이다
    const usageRegistry = registryUrl(opts.data, opts.registry);
    usage = new UsageStats({
      data: opts.data,
      registry: usageRegistry,
      aic: opts.currentVersion ?? null,
      countable: (p) => countsPlugin(p, engine.installedFrom(p), usageRegistry),
      ...(opts.usagePrompt ? { prompt: opts.usagePrompt } : {}),
    });
    // AI 의 도구 호출마다 들고 난 글자 수(rawdev 2026-12-09). 이 컴퓨터의 데이터 폴더에만 적고 어디에도 보내지 않는다. 이름, id, 글자 수만 적는다.
    // 사람이 켜고 끄는 것이 아니고 늘 적는다. 환경 변수 AIC_NO_TOOL_USAGE 가 끈다
    const toolUsage = toolUsageForcedOff() ? null : new ToolUsageLog(opts.data);
    const server = await startCoreServer({
      engine,
      auth,
      plugins,
      port: opts.port,
      links,
      relays,
      turns,
      questions,
      receivers,
      teams,
      ...(opts.titleFolders ? { chatTitles: new ChatTitles(opts.titleFolders) } : {}),
      hostUiDir: opts.hostUiDir,
      watchCommand: opts.watchCommand,
      setupCommand: opts.setupCommand,
      ...(opts.pluginMcpCommand ? { pluginMcpCommand: opts.pluginMcpCommand } : {}),
      aiConnection: opts.aiConnection,
      pluginManager,
      advisories,
      updates,
      version: opts.currentVersion ?? null,
      usage,
      ...(toolUsage ? { toolUsage } : {}),
      storages: catalog,
      session: {
        ...(opts.openScreen ? { openScreen: (port: number) => opts.openScreen!(`http://127.0.0.1:${port}/#key=${keys.human}`) } : {}),
        ...(opts.codexWatch ? { codexWatch: opts.codexWatch } : {}),
        ...(opts.background ? { background: opts.background } : {}),
        ...(opts.coreLog ? { coreLog: opts.coreLog } : {}),
        ...(opts.dataFolderWarning ? { dataFolderWarning: opts.dataFolderWarning } : {}),
      },
      requestStop: opts.requestStop,
      launch: opts.launch,
      ensureCodexServer: opts.ensureCodexServer,
      openFolder: opts.openFolder,
      pickFolder: opts.pickFolder,
      data: opts.data,
      language: opts.language,
      lan: opts.lan === true,
      ...(opts.onLanChange ? { onLanChange: opts.onLanChange } : {}),
      ...(opts.phoneTest ? { phoneTest: opts.phoneTest } : {}),
      log,
    });

    const mcpFile = path.join(opts.data, 'mcp.json');
    fs.writeFileSync(
      mcpFile,
      JSON.stringify({ mcpServers: { aic: { type: 'http', url: `${server.url}/mcp`, headers: { Authorization: `Bearer ${keys.ai}` } } } }, null, 2),
      { mode: 0o600 },
    );

    advisories.start();
    // 서버를 연 뒤 뒤에서 한 번 확인한다. 요청마다 2초를 넘지 않고, 실패해도 켜기에 닿지 않는다
    updates.start();
    const worksChecked = listUnopenable().catch((e: Error) => {
      if (!closing) error(`Could not check which works do not open: ${e.message}`);
    });
    // 사용 보고도 뒤에서 보낸다. 꺼져 있으면 아무것도 보내지 않는다
    const usageStats = usage;
    usageStats.start();

    const openLinks = links;
    const openRelays = relays;
    const openExchange = exchange;
    return {
      server,
      url: server.url,
      keys,
      plugins,
      mcpFile,
      advisories,
      updates,
      usage: usageStats,
      toolUsage,
      worksChecked,
      pluginNotes: () => [...new Set([...catalog.notes.values()].flat().filter((n) => PLUGIN_NOTE_KINDS.includes(n.kind)).map((n) => n.text))],
      // 저장소를 닫으며 WAL 이 본 파일에 합쳐진다. 그 뒤의 aic.sqlite 는 혼자 열리는 파일이라 그대로 복사해도 된다
      close: () => {
        closing = true;
        advised.close();
        usageStats.close();
        return server
          .close()
          // 서버를 닫은 뒤에는 새 호출이 없다. 아직 쓰지 않은 도구 호출의 줄을 마저 쓴다(쓰지 못해도 던지지 않는다)
          .then(() => toolUsage?.flushed())
          .then(() => openRelays.close())
          .then(() => openLinks.close())
          .then(() => openExchange.close().catch(() => undefined))
          .then(() => worksChecked)
          .then(() => storage.close());
      },
    };
  } catch (e) {
    advisories?.close();
    usage?.close();
    await relays?.close().catch(() => undefined);
    await links?.close().catch(() => undefined);
    await exchange?.close().catch(() => undefined);
    await storage.close().catch(() => undefined);
    throw e;
  }
}
