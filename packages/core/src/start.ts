// 코어를 켜는 일. 소스로 켜는 main.ts 와 설치 패키지의 aic start 가 함께 부른다(035 9절).
import fs from 'node:fs';
import path from 'node:path';
import { AI_ID, Auth, Engine, FileConnectionBook, FileRelayApprovals, FileRelayLog, FileSecretStore, HUMAN_ID, Links, loadPluginPackages, openStorage, PluginRunner, Relays, type LoadedPlugin } from './index.ts';
import { startCoreServer, type CoreServer } from './host/server.ts';
import { ExchangeState } from './exchange/exchange.ts';
import { computerId, WorkFolders } from './files/folder.ts';
import type { PickFolder } from './host/pick-folder.ts';
import type { AiConnection, CodexWatchStart } from './host/start-guide.ts';
import { advisoryAiLine, PluginAdvisories } from './registry/advisories.ts';
import { registryClient, registryUrl } from './registry/client.ts';
import { readInstalled, readPluginFolders, type InstalledRecord } from './registry/installed.ts';
import { UpdateNotice } from './registry/updates.ts';
import { countsPlugin, UsageStats, type UsagePromptState } from './registry/usage-stats.ts';
import type { PluginEnv } from './registry/install.ts';
import { PluginManager } from './registry/manager.ts';
import { registrySource, type PluginSource } from './registry/source.ts';
import type { Language } from './settings/language.ts';
import type { StorageSlot } from './store/routing.ts';
import { StorageCatalog, type StorageNote } from './store/storages.ts';
import type { StoragePluginRow } from './store/store.ts';
import { LINK_PACKAGE } from './switch/editing.ts';
import { compareVersions, protocolAccepts, PROTOCOL_VERSION, satisfies } from '../../manifest/src/index.ts';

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
  /** Codex 대화를 깨우는 aic watch --thread 를 뒤에서 켜는 방법(032 35절). aic 로 켤 때만 준다. */
  codexWatch?: (thread: string, port: number) => CodexWatchStart;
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
   * 내부망 연결(aic start --lan, install-and-cli.md 12절). true 면 이 컴퓨터와 192.168.0.0/16 의 연결을 받는다. 빼면 이 컴퓨터만이다.
   * aic bridge 가 뒤에서 켜는 코어와 소스의 main.ts 는 주지 않는다.
   */
  lan?: boolean;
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
  close(): Promise<void>;
}

/**
 * 폴더 여러 곳의 플러그인을 올린다(036 7절). installedDir 와 같은 폴더의 것은 사람이 설치한 것이고 나머지는 설치 패키지(소스로
 * 켤 때는 저장소의 packages/)에 든 것이다. 한 폴더 안에 같은 id 가 둘이면 지금처럼 던져 코어를 켜지 않는다.
 * 1. protocol 이 이 코어의 계약 버전을 받지 않으면 건너뛴다.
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
      const protocol = plugin.manifest.protocol;
      if (protocol !== undefined && !protocolAccepts(protocol, PROTOCOL_VERSION)) {
        skipped.push(`Skipped plugin ${where}: it was made for core contract version ${protocol}, and the contract version of this core is ${PROTOCOL_VERSION}`);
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

function notePluginFailures(catalog: StorageCatalog, bySlot: Array<{ slot: StorageSlot; plugins: StoragePluginRow[] }>, failed: Array<StoragePluginRow & { reason: string }>) {
  for (const { slot, plugins } of bySlot) {
    const lines = failed.filter((f) => plugins.some((p) => p.plugin === f.plugin)).map((f) => pluginUnavailable(f.plugin, f.version));
    if (lines.length) catalog.notes.set(slot.name, lines);
    else catalog.notes.delete(slot.name);
  }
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

  // 특별한 플러그인은 없다. 준 폴더의 plugin-* 가운데 빌드가 있는 것을 모두 올린다(034 5절).
  const runner = await PluginRunner.create();
  const installedDir = path.resolve(opts.data, 'plugins');
  let found = loadPluginDirs(runner, opts.pluginDirs, installedDir);
  for (const line of found.skipped) log(line);

  fs.mkdirSync(opts.data, { recursive: true });
  // 저장소를 모두 연다(032 2.4절 1번). 기본 저장소를 열지 못하면 켜지 않고, 목록의 다른 저장소는 열지 못하면 건너뛰고 알린다.
  // 인증 정보 파일은 keys.json 처럼 소유자만 읽게 둔다. PostgreSQL 저장소의 접속 주소도 이 파일에 있다.
  const secretsFile = opts.secrets ?? path.join(opts.data, 'secrets.json');
  if (fs.existsSync(secretsFile)) fs.chmodSync(secretsFile, 0o600);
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
    const bySlot = await storage.pluginsBySlot();
    const wanted = missingPlugins(await storage.storagePlugins(), found.plugins);
    if (wanted.length > 0) {
      const fetched = await fetchPlugins(source, env(), wanted, log);
      if (fetched.installed.length > 0) {
        found = loadPluginDirs(runner, opts.pluginDirs, installedDir);
        for (const line of found.skipped) log(line);
      }
      notePluginFailures(catalog, bySlot, missingPlugins(fetched.failed, found.plugins).map((w) => ({ ...w, reason: fetched.failed.find((f) => f.plugin === w.plugin)?.reason ?? '' })));
    }
    const plugins = found.plugins;
    log(`Plugins: ${[...plugins.values()].map((p) => `${p.manifest.id} ${p.manifest.version}${p.origin === 'installed' ? ' (installed)' : ''}`).join(', ') || 'none'}`);
    // 켠 뒤에 더한 저장소에 없는 플러그인이 있으면 받고, 받았으면 코어를 다시 켜 달라고 한다. 다시 켤 수 없으면 알림으로 남긴다.
    catalog.onOpened = async (slot) => {
      if (!slot.storage) return;
      const rows = await slot.storage.storagePlugins();
      const need = missingPlugins(rows, plugins);
      if (need.length === 0) return;
      const fetched = await fetchPlugins(source, env(), need, log);
      const lines = fetched.failed.map((f) => pluginUnavailable(f.plugin, f.version));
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
    // 기록을 읽지 못하면 사이트에서 받은 것을 알 수 없으므로 모두 id 와 origin 으로만 정한다
    let installedRecords = new Map<string, InstalledRecord>();
    try {
      installedRecords = readInstalled(opts.data);
    } catch {
      // 위의 알림과 같이 맞추지 않는다
    }
    engine.installedFrom = (p) => {
      const r = installedRecords.get(p.manifest.id);
      return r?.registry && p.origin === 'installed' && r.version === p.manifest.version && plugins.get(r.id) === p ? r.registry : null;
    };
    // 작업에 적힌 플러그인이 없거나 낮거나 데이터 버전이 다르면 그 작업이 열리지 않는다. 켤 때 한 줄씩 알린다(036 14.4절)
    for (const u of await engine.unopenableInstances()) log(`Work that does not open: ${u.title} (${u.instance}) of ${u.documentTitle} (${u.document}). ${u.notice}`);

    // 연결 정의는 부를 때마다 파일에서 다시 읽는다. 잘못된 파일은 켤 때 알린다.
    const connections = new FileConnectionBook(opts.connections ?? path.join(opts.data, 'connections.json'));
    engine.connections = connections;
    links = new Links(engine, { secrets });
    // 중개기(relay.md). 사람의 허락과 호출 기록은 데이터 폴더의 파일에만 둔다. DB 와 내보내기에는 들지 않는다
    relays = new Relays(engine, { secrets, approvals: new FileRelayApprovals(path.join(opts.data, 'relay-approvals.json')), log: new FileRelayLog(path.join(opts.data, 'relay-log.jsonl')) });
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
    const server = await startCoreServer({
      engine,
      auth,
      plugins,
      port: opts.port,
      links,
      relays,
      hostUiDir: opts.hostUiDir,
      watchCommand: opts.watchCommand,
      setupCommand: opts.setupCommand,
      ...(opts.pluginMcpCommand ? { pluginMcpCommand: opts.pluginMcpCommand } : {}),
      aiConnection: opts.aiConnection,
      pluginManager,
      advisories,
      updates,
      usage,
      storages: catalog,
      session: {
        ...(opts.openScreen ? { openScreen: (port: number) => opts.openScreen!(`http://127.0.0.1:${port}/#key=${keys.human}`) } : {}),
        ...(opts.codexWatch ? { codexWatch: opts.codexWatch } : {}),
        ...(opts.coreLog ? { coreLog: opts.coreLog } : {}),
        ...(opts.dataFolderWarning ? { dataFolderWarning: opts.dataFolderWarning } : {}),
      },
      requestStop: opts.requestStop,
      ensureCodexServer: opts.ensureCodexServer,
      openFolder: opts.openFolder,
      pickFolder: opts.pickFolder,
      data: opts.data,
      language: opts.language,
      lan: opts.lan === true,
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
      // 저장소를 닫으며 WAL 이 본 파일에 합쳐진다. 그 뒤의 aic.sqlite 는 혼자 열리는 파일이라 그대로 복사해도 된다
      close: () => {
        advised.close();
        usageStats.close();
        return server
          .close()
          .then(() => openRelays.close())
          .then(() => openLinks.close())
          .then(() => openExchange.close().catch(() => undefined))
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
