// 저장소 목록(032 2.4절 1번, 2번, 7번). 기본 저장소는 --data 폴더의 aic.sqlite(--db 를 주면 그것)이고, 사람이 고른 SQLite 폴더와 등록한
// PostgreSQL, MySQL, SQL Server 의 이름은 data 폴더의 storages.json 에 둔다. 이 파일에는 비밀이 없다. 서버 DB 의 접속 주소는 외부 연결의 인증
// 정보와 같은 비밀 파일(secrets.json)에 storage:<이름> 으로 둔다. MySQL 과 SQL Server 는 사람이 로그인하고 데이터베이스를 고르면 코어가 접속
// 주소를 만든다(032 45.2절). 접속 주소와 비밀번호는 어느 응답과 기록에도 싣지 않는다. 오류 글에는 describeDsn 의 모양만 쓴다.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describeDsn, openStorage, type Storage } from './store.ts';
import { DEFAULT_STORAGE, defaultStorageName, isDefaultStorageName, PREFIX_PATTERN, RoutedStorage, type StorageKind, type StorageSlot } from './routing.ts';
import { DEFAULT_PORT, ServerOpenError, loginDsn, loginKindOfDsn, targetOfDsn, type DatabaseList, type LoginKind, type ServerLogin } from './server-db.ts';
import { STORE_FILE, syncServiceOf, systemProbe, underAppData, type SyncProbe } from './folders.ts';
import { counted } from '../plural.ts';

/** storages.json 의 저장소 하나. folder 는 SQLite 만 있다. */
interface StorageConfigEntry {
  name: string;
  kind: StorageKind;
  folder?: string;
  prefix: string;
}

interface StorageConfig {
  storages: StorageConfigEntry[];
  /** 한 번이라도 등록한 곳의 키마다 준 앞 글자. 같은 곳을 다시 등록하면 같은 앞 글자를 쓴다(032 2.4절 3번, 7번). */
  prefixes: Record<string, string>;
}

/** 비밀 파일을 읽고 쓰는 것(link/connections.ts 의 FileSecretStore 와 MemorySecretStore). */
export interface StorageSecrets {
  get(name: string): { env?: Record<string, string> } | null;
  set(name: string, secrets: { env: Record<string, string> }): void;
  remove(name: string): void;
}

/** 화면과 AI 에게 보이는 저장소 하나. 접속 주소와 폴더의 전체 경로는 없다. folder 는 사람의 화면(사람 키)에만 싣는다. */
export interface StorageView {
  name: string;
  kind: StorageKind;
  isDefault: boolean;
  /** SQLite 폴더의 마지막 이름. */
  place: string;
  prefix: string;
  open: boolean;
  /** 열지 못한 까닭. 접속 주소는 들어 있지 않다. */
  error: string | null;
  /** 열지 못한 까닭의 이름(folder_gone, dsn_not_saved, login_not_saved). 화면이 고른 언어로 글을 만든다. 드라이버의 오류면 없다. */
  errorReason?: string;
  /** 저장소를 열 때 받지 못한 플러그인 같은 알림(032 2.4절 10번). 글은 영어다. */
  notes: string[];
  /** notes 와 같은 차례의 종류와 값. 사람의 화면은 이것으로 고른 언어의 글을 만든다(999 4.2절). */
  noteItems: StorageNoteItem[];
}

/**
 * 저장소의 알림 하나의 종류와 값. plugin_unavailable 은 받지 못한 플러그인, restarting 과 restart_needed 는 받은 플러그인을 쓰려고 다시 켜는 것이다.
 * plugin_elsewhere 는 저장소에 적힌 곳이 이 컴퓨터가 쓰는 등록 사이트가 아니라 저절로 받지 않은 플러그인(곳의 주소와 설치 명령), plugin_from_file 은
 * 다른 컴퓨터에서 파일로 설치해 받을 수 없는 플러그인(그 경로), plugin_sha256_differs 는 이 컴퓨터의 같은 버전이 저장소에 적힌 묶음과 sha256 이 다른
 * 것이다(plugin-source-updates 4절).
 */
export type StorageNoteItem =
  | { kind: 'plugin_unavailable'; plugin: string; version: string }
  | { kind: 'plugin_elsewhere'; plugin: string; version: string; address: string; command: string }
  | { kind: 'plugin_from_file'; plugin: string; version: string; address: string }
  | { kind: 'plugin_sha256_differs'; plugin: string; version: string }
  | { kind: 'restarting' }
  | { kind: 'restart_needed' };

/** 저장소의 알림. text 는 영어 글(로그와 AI), 나머지는 화면이 쓰는 값이다. */
export type StorageNote = StorageNoteItem & { text: string };

export const secretName = (name: string) => `storage:${name}`;

/**
 * data 폴더의 기본 저장소 이름. 저장소 목록(storages.json)의 이름으로 정한다(defaultStorageName). 코어를 켜지 않고 외부 연결의 로그인을 읽는
 * 도구(aic check-link)가 쓴다(032 46.2절 3번). 목록을 읽지 못하면 DEFAULT_STORAGE 다.
 */
export function defaultStorageIn(data: string): string {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(data, 'storages.json'), 'utf8')) as Partial<StorageConfig>;
    const names = Array.isArray(c.storages) ? c.storages.map((e) => e?.name).filter((n): n is string => typeof n === 'string') : [];
    return defaultStorageName(names);
  } catch {
    return DEFAULT_STORAGE;
  }
}

/** 저장소 이름의 길이 한도. */
export const STORAGE_NAME_MAX = 40;

/** PostgreSQL 접속 주소의 형식. */
export function isPostgresDsn(dsn: string): boolean {
  return /^postgres(ql)?:\/\//i.test(dsn.trim());
}

/** 접속 주소의 저장소 종류. --db 로 준 기본 저장소의 종류를 정할 때 쓴다. */
export function kindOfDsn(dsn: string): StorageKind {
  if (dsn.startsWith('sqlite:')) return 'sqlite';
  return loginKindOfDsn(dsn) ?? 'postgres';
}

/** 저장소 종류마다 앞 글자의 머리(032 2.4절, 45.2절 7번). */
const PREFIX_HEAD: Record<StorageKind, string> = { sqlite: 's', postgres: 'p', mysql: 'my', mssql: 'ms' };

/** 로그나 글에 적는 종류의 이름. */
const KIND_NAME: Record<StorageKind, string> = { sqlite: 'SQLite', postgres: 'PostgreSQL', mysql: 'MySQL', mssql: 'SQL Server' };

/** 사람이 화면에 넣은 로그인(POST /api/storages/databases, POST /api/storages, POST /api/storages/<이름>/login 의 몸). 값은 아직 확인 전이다. */
export interface LoginInput {
  kind?: unknown;
  host?: unknown;
  port?: unknown;
  user?: unknown;
  password?: unknown;
  encrypt?: unknown;
  trustCertificate?: unknown;
  database?: unknown;
  /** 더할 때의 저장소 이름. */
  name?: unknown;
  /** 목록 읽기에서 비밀번호를 비워 두면, 같은 서버와 사용자로 등록한 이 저장소의 비밀번호를 쓴다(로그인 바꾸기). */
  storage?: unknown;
}

/** 저장소 화면에 보이는 로그인(사람 키만, 032 45.2절 5번). 비밀번호는 없다. */
export interface LoginView {
  host: string;
  port: number;
  database: string;
  user: string;
  encrypt: boolean;
  trustCertificate: boolean;
}

/**
 * 같은 MySQL, SQL Server 데이터베이스인지 보는 키(032 45.2절 7번). 종류, 호스트(소문자), 포트, DB 이름, 사용자다. 비밀번호는 넣지 않는다.
 * storages.json 에 sha256 으로만 남긴다.
 */
function loginKey(kind: LoginKind, dsn: string): string {
  try {
    const t = targetOfDsn(dsn);
    return `${kind}:${createHash('sha256').update(`${kind}\u0000${t.host.toLowerCase()}:${t.port}/${t.database}\u0000${t.user}`, 'utf8').digest('hex').slice(0, 32)}`;
  } catch {
    return `${kind}:${createHash('sha256').update(dsn, 'utf8').digest('hex').slice(0, 32)}`;
  }
}

/**
 * 같은 PostgreSQL 인지 보는 키. 형식, 호스트, 포트, DB 이름, 사용자, schema 칸이다. 비밀번호는 넣지 않는다. 키는 storages.json 에
 * sha256 으로만 남긴다.
 */
function postgresKey(dsn: string): string {
  try {
    const u = new URL(dsn.trim());
    return `pg:${createHash('sha256').update(`${u.hostname.toLowerCase()}:${u.port || '5432'}${u.pathname}\u0000${decodeURIComponent(u.username)}\u0000${u.searchParams.get('schema') ?? ''}`, 'utf8').digest('hex').slice(0, 32)}`;
  } catch {
    return `pg:${createHash('sha256').update(dsn, 'utf8').digest('hex').slice(0, 32)}`;
  }
}

/**
 * 같은 서버 DB 인지 보는 키(다른 컴퓨터에서 이어 하기 묶음, draft_work_handoff.md 4절). 저장소를 등록할 때 쓰는 키(postgresKey, loginKey)와 같다.
 * 비밀번호는 들지 않으므로 비밀번호 없이 만든 접속 주소로도 같은 키가 나온다.
 */
export function serverStorageKey(kind: 'postgres' | LoginKind, dsn: string): string {
  return kind === 'postgres' ? postgresKey(dsn) : loginKey(kind, dsn);
}

function folderKey(folder: string): string {
  const p = path.resolve(folder);
  return `sqlite:${process.platform === 'win32' ? p.toLowerCase() : p}`;
}

/** 글에서 접속 주소와 그 비밀번호를 지운다. 드라이버의 오류 글에 들 일은 없지만 한 번 더 막는다. */
export function hideDsn(text: string, dsn: string): string {
  const secrets = [dsn, dsn.trim()];
  try {
    const u = new URL(dsn.trim());
    if (u.password) secrets.push(u.password, decodeURIComponent(u.password));
    const q = u.searchParams.get('password');
    if (q) secrets.push(q);
  } catch {
    // 읽지 못한 주소는 통째로만 지운다
  }
  return secrets.filter((s) => s.length >= 4).sort((a, b) => b.length - a.length).reduce((t, s) => t.split(s).join('***'), text);
}

/**
 * 저장소 목록의 일에서 사람에게 보이는 거절. 글은 영어이고(999 4.2절, rawdev 2026-11-30), 화면은 reason 과 details 의 값으로 고른 언어의
 * 글을 만든다. 모르는 reason 이면 글을 그대로 보인다.
 */
export class StorageRequestError extends Error {
  constructor(
    message: string,
    readonly reason?: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface StorageCatalogOptions {
  /** storages.json 이 있는 data 폴더. */
  data: string;
  /** 기본 저장소의 DSN. */
  defaultDsn: string;
  secrets: StorageSecrets;
  /** 저장소를 연다. 시험은 바꿔 넣는다. */
  open?: (dsn: string) => Promise<Storage>;
  /** MySQL, SQL Server 로그인이 볼 수 있는 데이터베이스 목록을 읽는다. 시험은 바꿔 넣는다. */
  listDatabases?: (kind: LoginKind, login: ServerLogin) => Promise<DatabaseList>;
  probe?: SyncProbe;
  log?: (line: string) => void;
}

/** 드라이버로 데이터베이스 목록을 읽는다. 드라이버는 그때 불러온다. */
async function driverDatabases(kind: LoginKind, login: ServerLogin): Promise<DatabaseList> {
  if (kind === 'mysql') return (await import('./mysql.ts')).listMysqlDatabases(login);
  return (await import('./mssql.ts')).listMssqlDatabases(login);
}

/**
 * 저장소 목록과 그것을 함께 연 층(RoutedStorage). 등록, 시험, 지우기, 접속 주소 바꾸기를 한다. 바꾼 뒤에는 onChange 를 부른다(화면 알림).
 * 새로 연 저장소는 onOpened 로 알린다(플러그인 목록을 보고 없는 플러그인을 받는다, 032 2.4절 10번).
 */
export class StorageCatalog {
  readonly routed: RoutedStorage;
  onChange: () => void = () => {};
  onOpened: (slot: StorageSlot) => Promise<void> = async () => {};
  /**
   * 그 저장소의 외부 연결 로그인을 모든 연결에서 지우고 지운 연결 이름을 돌려준다(032 46.3절 3번, 5번). 저장소를 목록에서 빼거나 그 저장소가 다른
   * 데이터베이스를 가리키게 바뀌면 부른다. 코어의 HTTP 서버가 Links 로 정한다. 저장소 목록은 외부 연결을 모른다.
   */
  forgetLogins: (name: string) => string[] = () => [];
  /** 저장소 이름마다의 알림. 열 때 받지 못한 플러그인을 start.ts 가 적는다. */
  readonly notes = new Map<string, StorageNote[]>();
  private readonly open: (dsn: string) => Promise<Storage>;
  private readonly databases: (kind: LoginKind, login: ServerLogin) => Promise<DatabaseList>;
  private readonly probe: SyncProbe;

  private constructor(
    private readonly o: StorageCatalogOptions,
    routed: RoutedStorage,
  ) {
    this.routed = routed;
    this.open = o.open ?? ((dsn) => openStorage(dsn));
    this.databases = o.listDatabases ?? driverDatabases;
    this.probe = o.probe ?? systemProbe();
  }

  get file(): string {
    return path.join(this.o.data, 'storages.json');
  }

  /**
   * 기본 저장소와 목록의 저장소를 모두 연다(032 2.4절 1번). 기본 저장소를 열지 못하면 던진다. 나머지는 열지 못하면 건너뛰고 까닭을 지닌다.
   * 열린 저장소에는 기본 저장소의 참여자를 넣는다.
   */
  static async openAll(o: StorageCatalogOptions): Promise<StorageCatalog> {
    const open = o.open ?? ((dsn: string) => openStorage(dsn));
    const main = await open(o.defaultDsn);
    const kind = kindOfDsn(o.defaultDsn);
    const place = kind === 'sqlite' ? path.basename(path.dirname(o.defaultDsn.slice('sqlite:'.length))) : '';
    const catalog = new StorageCatalog(o, new RoutedStorage({ name: DEFAULT_STORAGE, kind, prefix: '', place, storage: main, error: null }));
    try {
      const config = catalog.readConfig();
      // 옛 코어에서 사람이 "Default" 라는 저장소를 등록했으면 기본 저장소는 옛 이름("기본")을 그대로 쓴다(999 4.2절)
      catalog.routed.main.name = defaultStorageName(config.storages.map((e) => e.name));
      for (const e of config.storages) await catalog.routed.add(await catalog.openEntry(e));
    } catch (e) {
      await catalog.routed.close().catch(() => undefined);
      throw e;
    }
    return catalog;
  }

  /** 목록의 저장소 하나를 연다. 열지 못하면 storage 가 null 이고 까닭이 있다. */
  private async openEntry(e: StorageConfigEntry): Promise<StorageSlot> {
    const slot: StorageSlot = { name: e.name, kind: e.kind, prefix: e.prefix, place: e.kind === 'sqlite' ? path.basename(e.folder ?? '') : '', storage: null, error: null };
    let dsn: string | null = null;
    try {
      if (e.kind === 'sqlite') {
        if (!e.folder || !fs.existsSync(e.folder) || !fs.statSync(e.folder).isDirectory()) throw new StorageRequestError('The folder does not exist. It was deleted or moved', 'folder_gone');
        dsn = `sqlite:${path.join(e.folder, STORE_FILE)}`;
      } else {
        dsn = this.o.secrets.get(secretName(e.name))?.env?.DSN ?? null;
        if (!dsn && e.kind !== 'postgres') throw new StorageRequestError('The login is not in the secrets file. Log in again on the storage screen of the overall settings', 'login_not_saved');
        if (!dsn) throw new StorageRequestError('The connection address is not in the secrets file. Enter it again on the storage screen of the overall settings', 'dsn_not_saved');
      }
      slot.storage = await this.open(dsn);
    } catch (err) {
      slot.error = dsn ? hideDsn((err as Error).message, dsn) : (err as Error).message;
      // 까닭을 아는 것은 화면이 고른 언어로 보인다(999 4.2절). 드라이버의 글은 그대로다
      slot.errorReason = err instanceof StorageRequestError ? (err.reason ?? null) : null;
      this.o.log?.(`Could not open storage ${e.name}: ${slot.error}`);
    }
    return slot;
  }

  readConfig(): StorageConfig {
    if (!fs.existsSync(this.file)) return { storages: [], prefixes: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      throw new Error(`Could not read the storage list ${this.file}: ${(e as Error).message}`);
    }
    const c = parsed as Partial<StorageConfig>;
    const storages = Array.isArray(c.storages) ? c.storages : [];
    for (const e of storages) {
      if (typeof e?.name !== 'string' || typeof e.kind !== 'string' || !Object.hasOwn(PREFIX_HEAD, e.kind) || typeof e.prefix !== 'string' || !PREFIX_PATTERN.test(e.prefix) || (e.kind === 'sqlite' && typeof e.folder !== 'string')) {
        throw new Error(`The storage list ${this.file} has the wrong shape`);
      }
    }
    return { storages, prefixes: typeof c.prefixes === 'object' && c.prefixes !== null ? c.prefixes : {} };
  }

  private writeConfig(c: StorageConfig): void {
    fs.mkdirSync(this.o.data, { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(c, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }

  /**
   * 그 곳의 앞 글자. 등록한 적이 있으면 그때의 것, 아니면 겹치지 않는 새것(SQLite 는 s1, s2, PostgreSQL 은 p1, p2, MySQL 은 my1, my2,
   * SQL Server 는 ms1, ms2 차례)이다.
   */
  private prefixFor(c: StorageConfig, key: string, kind: StorageKind): string {
    const used = new Set([...Object.values(c.prefixes), ...c.storages.map((s) => s.prefix)]);
    const again = c.prefixes[key];
    if (again && !c.storages.some((s) => s.prefix === again)) return again;
    for (let n = 1; ; n++) {
      const p = `${PREFIX_HEAD[kind]}${n}`;
      if (!used.has(p)) return p;
    }
  }

  /** 화면과 AI 에게 보이는 목록. 기본 저장소가 먼저다. */
  views(): StorageView[] {
    return this.routed.list().map((s) => ({
      name: s.name,
      kind: s.kind,
      isDefault: s === this.routed.main,
      place: s.place,
      prefix: s.prefix,
      open: s.storage !== null,
      error: s.error,
      ...(s.errorReason ? { errorReason: s.errorReason } : {}),
      notes: (this.notes.get(s.name) ?? []).map((n) => n.text),
      noteItems: (this.notes.get(s.name) ?? []).map(({ text: _text, ...item }) => item),
    }));
  }

  /**
   * MySQL, SQL Server 저장소의 로그인(호스트, 포트, DB 이름, 사용자, 암호화 설정). 사람의 화면에만 보인다(032 45.2절 5번). 비밀번호는 없다.
   * 다른 종류의 저장소거나 비밀 파일에 접속 주소가 없으면 null 이다.
   */
  loginOf(name: string): LoginView | null {
    let dsn: string | null = null;
    if (this.routed.slot(name) === this.routed.main) dsn = this.o.defaultDsn;
    else {
      const entry = this.readConfig().storages.find((s) => s.name === name);
      if (entry && (entry.kind === 'mysql' || entry.kind === 'mssql')) dsn = this.o.secrets.get(secretName(entry.name))?.env?.DSN ?? null;
    }
    if (!dsn || !loginKindOfDsn(dsn)) return null;
    try {
      const t = targetOfDsn(dsn);
      return { host: t.host, port: t.port, database: t.database, user: t.user, encrypt: t.encrypt, trustCertificate: t.trustCertificate };
    } catch {
      return null;
    }
  }

  /** SQLite 폴더의 전체 경로. 사람의 화면에만 보인다. */
  folderOf(name: string): string | null {
    if (this.routed.slot(name) === this.routed.main) return this.o.defaultDsn.startsWith('sqlite:') ? path.dirname(this.o.defaultDsn.slice('sqlite:'.length)) : null;
    return this.readConfig().storages.find((s) => s.name === name)?.folder ?? null;
  }

  private checkName(name: string): string {
    const n = name.trim();
    if (!n) throw new StorageRequestError('Please enter a storage name', 'name_required');
    if (n.length > STORAGE_NAME_MAX) throw new StorageRequestError(`A storage name is up to ${STORAGE_NAME_MAX} characters`, 'name_too_long', { max: STORAGE_NAME_MAX });
    if (/[\u0000-\u001f\u007f]/.test(n)) throw new StorageRequestError('A storage name cannot contain characters such as line breaks', 'name_bad_characters');
    if (isDefaultStorageName(n) || this.routed.slot(n)) throw new StorageRequestError(`Storage name "${n}" already exists. Please enter another name`, 'name_taken', { name: n });
    return n;
  }

  /** 폴더 이름에서 겹치지 않는 저장소 이름을 만든다. */
  private nameFromFolder(folder: string): string {
    const base = (path.basename(folder) || folder).slice(0, STORAGE_NAME_MAX - 3) || 'folder';
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base} ${n}`;
      if (!isDefaultStorageName(name) && !this.routed.slot(name)) return name;
    }
  }

  /**
   * SQLite 폴더를 더한다(032 2.4절 2번). 폴더에 aic.sqlite 가 없으면 만들고 있으면 연다. 기본 폴더나 이미 목록에 있는 폴더는 거절한다.
   * %USERPROFILE%\AppData 아래 폴더는 reason appdata_folder 로 거절한다(rawdev 2026-12-08). Store 에서 설치한 앱이 그 아래를 앱 전용 사본으로 갈라 저장소가 둘로
   * 나뉘기 때문이다. 사람이 감수할 위험이 아니라 데이터가 나뉘는 일이라 [그래도 쓰기] 는 없고, 동기화 폴더 검사보다 먼저 본다. confirmSync 를 주어도 거절한다.
   * 파일 동기화 폴더 안이면 confirmSync 가 없을 때 reason sync_folder 로 거절하고 사람이 [그래도 이 폴더 쓰기] 를 누르면 다시 부른다(11번).
   */
  async addSqlite(folderInput: string, opts: { name?: string; confirmSync?: boolean } = {}): Promise<StorageView> {
    const folder = path.resolve(folderInput.trim());
    if (!folderInput.trim()) throw new StorageRequestError('Please choose a folder', 'folder_required');
    if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new StorageRequestError(`Folder ${folder} does not exist. Please choose an existing folder`, 'folder_missing', { folder });
    const key = folderKey(folder);
    const main = this.folderOf(this.routed.main.name);
    if (main && folderKey(main) === key) throw new StorageRequestError('This folder is the default storage. Choose the default storage in the list', 'default_folder');
    const c = this.readConfig();
    const same = c.storages.find((s) => s.kind === 'sqlite' && s.folder && folderKey(s.folder) === key);
    if (same) throw new StorageRequestError(`This folder is already storage "${same.name}"`, 'folder_taken', { name: same.name });
    if (underAppData(folder, this.probe)) throw new StorageRequestError(`Folder ${folder} is under AppData, so it cannot be used. Apps installed from the Microsoft Store (such as Claude Desktop) can keep a separate copy of it. Choose a folder outside AppData`, 'appdata_folder', { folder });
    const service = syncServiceOf(folder, this.probe);
    if (service && !opts.confirmSync) throw new StorageRequestError(`It is inside a ${service} folder`, 'sync_folder', { service });
    const name = opts.name ? this.checkName(opts.name) : this.nameFromFolder(folder);
    const entry: StorageConfigEntry = { name, kind: 'sqlite', folder, prefix: this.prefixFor(c, key, 'sqlite') };
    let storage: Storage;
    try {
      storage = await this.open(`sqlite:${path.join(folder, STORE_FILE)}`);
    } catch (e) {
      throw new StorageRequestError(`Could not open a storage in folder ${folder}: ${(e as Error).message}`, 'folder_open_failed', { folder, message: (e as Error).message });
    }
    return this.register(c, key, entry, storage);
  }

  /**
   * PostgreSQL 을 이름과 접속 주소로 더한다(032 2.4절 6번, 7번). 접속해 본 뒤에만 등록하고, 접속 주소는 비밀 파일에만 둔다. 같은 DB 를 이미
   * 등록했거나 기본 저장소면 거절한다.
   */
  async addPostgres(nameInput: string, dsnInput: string): Promise<StorageView> {
    const name = this.checkName(nameInput);
    const dsn = this.checkDsn(dsnInput);
    const key = postgresKey(dsn);
    const c = this.readConfig();
    if ((isPostgresDsn(this.o.defaultDsn) && postgresKey(this.o.defaultDsn) === key) || c.storages.some((s) => s.kind === 'postgres' && postgresKey(this.o.secrets.get(secretName(s.name))?.env?.DSN ?? '') === key)) {
      throw new StorageRequestError('The database of this connection address is already in the list', 'dsn_taken');
    }
    const storage = await this.tryOpen(dsn);
    this.o.secrets.set(secretName(name), { env: { DSN: dsn } });
    try {
      return await this.register(c, key, { name, kind: 'postgres', prefix: this.prefixFor(c, key, 'postgres') }, storage);
    } catch (e) {
      this.o.secrets.remove(secretName(name));
      throw e;
    }
  }

  private checkDsn(dsnInput: string): string {
    const dsn = dsnInput.trim();
    if (!dsn) throw new StorageRequestError('Please enter a connection address', 'dsn_required');
    if (!isPostgresDsn(dsn)) throw new StorageRequestError('A connection address starts with postgresql:// or postgres://', 'dsn_format');
    return dsn;
  }

  /**
   * 접속해 열어 본다. 실패하면 접속 주소를 지운 까닭으로 거절한다. 로그인이 거절되면 login_failed, 버전이 낮은 서버면 server_too_old 이고
   * 나머지는 connect_failed 다(032 45.1절 4번, 45.2절 3번).
   */
  private async tryOpen(dsn: string): Promise<Storage> {
    try {
      return await this.open(dsn);
    } catch (e) {
      const place = describeDsn(dsn);
      const message = hideDsn((e as Error).message, dsn);
      const reason = e instanceof ServerOpenError ? e.reason : 'connect_failed';
      throw new StorageRequestError(`Could not connect (${place}): ${message}`, reason, { place, message });
    }
  }

  /** 로그인 칸을 확인한다. 종류, 서버 주소, 포트(빼면 기본 포트), 사용자는 있어야 하고 비밀번호는 비어도 된다. 암호화 연결은 기본 켬이다. */
  private checkLogin(input: LoginInput): { kind: LoginKind; login: ServerLogin } {
    if (input.kind !== 'mysql' && input.kind !== 'mssql') throw new StorageRequestError('Choose MySQL or SQL Server', 'kind_unknown');
    const kind = input.kind;
    const host = typeof input.host === 'string' ? input.host.trim() : '';
    if (!host) throw new StorageRequestError('Please enter the server address', 'host_required');
    // 주소 칸에 포트나 사용자, 경로를 함께 적으면 접속 주소가 달라진다. IPv6 주소만 : 를 받는다
    if (host.length > 253 || /[\s/@?#\\]/.test(host) || (host.includes(':') && !/^\[?[0-9a-fA-F:.]+\]?$/.test(host))) {
      throw new StorageRequestError('Write only the server address in the address field (the port goes in the port field)', 'host_bad');
    }
    const rawPort = typeof input.port === 'string' ? input.port.trim() : input.port;
    const port = rawPort === undefined || rawPort === null || rawPort === '' ? DEFAULT_PORT[kind] : Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new StorageRequestError('The port is a number from 1 to 65535', 'port_bad');
    const user = typeof input.user === 'string' ? input.user.trim() : '';
    if (!user) throw new StorageRequestError('Please enter the user', 'user_required');
    const password = typeof input.password === 'string' ? input.password : '';
    return { kind, login: { host: host.replace(/^\[(.*)\]$/, '$1'), port, user, password, encrypt: input.encrypt !== false, trustCertificate: input.trustCertificate === true } };
  }

  private checkDatabase(value: unknown): string {
    const database = typeof value === 'string' ? value.trim() : '';
    if (!database) throw new StorageRequestError('Please choose or enter a database', 'database_required');
    if (database.length > 128 || /[\u0000-\u001f\u007f]/.test(database)) throw new StorageRequestError('The database name is too long or has a character such as a line break', 'database_bad');
    return database;
  }

  /** 같은 서버와 사용자로 등록한 그 저장소의 비밀번호. 사람이 비밀번호 칸을 비워 두면 쓴다(로그인 바꾸기). 아니면 null 이다. */
  private savedPassword(name: unknown, kind: LoginKind, login: ServerLogin): string | null {
    if (typeof name !== 'string' || !name) return null;
    const entry = this.readConfig().storages.find((s) => s.name === name);
    const dsn = entry?.kind === kind ? this.o.secrets.get(secretName(entry.name))?.env?.DSN : undefined;
    if (!dsn) return null;
    const t = targetOfDsn(dsn);
    return t.host.toLowerCase() === login.host.toLowerCase() && t.port === login.port && t.user === login.user ? t.password : null;
  }

  /**
   * 로그인이 볼 수 있는 데이터베이스 목록(032 45.2절 2번, 3번). 데이터베이스를 정하지 않고 접속해 읽고 바로 닫는다. 비밀번호는 어디에도 남기지
   * 않는다. 목록을 읽지 못하면 listed 가 false 이고 화면은 이름을 직접 적는 칸을 보인다. 비밀번호가 틀리면 login_failed, 서버에 닿지 못하면
   * connect_failed 로 거절한다.
   */
  async listDatabases(input: LoginInput): Promise<DatabaseList> {
    const { kind, login } = this.checkLogin(input);
    if (!login.password) login.password = this.savedPassword(input.storage, kind, login) ?? '';
    const dsn = loginDsn(kind, { ...login, database: '' });
    const place = describeDsn(dsn);
    try {
      return await this.databases(kind, login);
    } catch (e) {
      const message = hideDsn((e as Error)?.message ?? String(e), dsn);
      if (e instanceof ServerOpenError && e.reason === 'login_failed') throw new StorageRequestError(`Could not log in (${place}): ${message}`, 'login_failed', { place, message });
      throw new StorageRequestError(`Could not connect (${place}): ${message}`, 'connect_failed', { place, message });
    }
  }

  /**
   * MySQL, SQL Server 의 데이터베이스를 로그인과 데이터베이스 이름으로 더한다(032 45.2절 4번, 5번). 코어가 접속 주소를 만들어 그 데이터베이스로
   * 열어 본(표를 만들거나 마이그레이션한) 뒤에만 등록하고, 접속 주소는 비밀 파일에만 둔다. 같은 데이터베이스를 이미 등록했으면 거절한다.
   */
  async addLogin(input: LoginInput): Promise<StorageView> {
    const name = this.checkName(typeof input.name === 'string' ? input.name : '');
    const { kind, login } = this.checkLogin(input);
    const database = this.checkDatabase(input.database);
    const dsn = loginDsn(kind, { ...login, database });
    const key = loginKey(kind, dsn);
    const c = this.readConfig();
    if (this.sameLogin(c, kind, key, null)) throw new StorageRequestError('This database is already in the list', 'database_taken');
    const storage = await this.tryOpen(dsn);
    this.o.secrets.set(secretName(name), { env: { DSN: dsn } });
    try {
      return await this.register(c, key, { name, kind, prefix: this.prefixFor(c, key, kind) }, storage);
    } catch (e) {
      this.o.secrets.remove(secretName(name));
      throw e;
    }
  }

  /** 그 저장소의 외부 연결 로그인을 지운다(forgetLogins). 지우지 못해도 저장소의 일은 그대로 끝내고 로그로 알린다. */
  private dropLogins(name: string, why: string): void {
    try {
      const gone = this.forgetLogins(name);
      if (gone.length) this.o.log?.(`Removed the external connection logins of storage ${name} (${why}): ${gone.join(', ')}`);
    } catch (e) {
      this.o.log?.(`Could not remove the external connection logins of storage ${name} (${why}): ${(e as Error).message}`);
    }
  }

  /** 기본 저장소나 목록의 다른 저장소(except 는 빼고)가 같은 데이터베이스인가. */
  private sameLogin(c: StorageConfig, kind: LoginKind, key: string, except: string | null): boolean {
    if (loginKindOfDsn(this.o.defaultDsn) === kind && loginKey(kind, this.o.defaultDsn) === key) return true;
    return c.storages.some((s) => s.name !== except && s.kind === kind && loginKey(kind, this.o.secrets.get(secretName(s.name))?.env?.DSN ?? '') === key);
  }

  /**
   * MySQL, SQL Server 저장소의 로그인을 바꾼다(032 45.2절 6번). 같은 칸을 받고 데이터베이스도 다시 고를 수 있다. 비밀번호나 데이터베이스를 비워
   * 두면 지금 것을 쓴다. 새 로그인으로 열어 본 뒤에만 바꾸고 앞 저장소는 닫는다. 같은 곳의 키(종류, 호스트, 포트, DB 이름, 사용자)가 바뀌면 다른
   * 데이터베이스이므로 그 저장소의 외부 연결 로그인을 지운다. 비밀번호만 바꾸면 그대로 둔다(032 46.3절 5번).
   */
  async changeLogin(name: string, input: LoginInput): Promise<StorageView> {
    const c = this.readConfig();
    const entry = c.storages.find((s) => s.name === name);
    if (!entry || (entry.kind !== 'mysql' && entry.kind !== 'mssql')) throw new StorageRequestError(`MySQL or SQL Server storage ${name} is not in the list`, 'not_listed', { name });
    const { kind, login } = this.checkLogin({ ...input, kind: entry.kind });
    const saved = this.o.secrets.get(secretName(name))?.env?.DSN;
    if (!login.password) login.password = this.savedPassword(name, kind, login) ?? '';
    const database = this.checkDatabase(typeof input.database === 'string' && input.database.trim() ? input.database : saved ? targetOfDsn(saved).database : '');
    const dsn = loginDsn(kind, { ...login, database });
    if (this.sameLogin(c, kind, loginKey(kind, dsn), name)) throw new StorageRequestError('This database is already in the list', 'database_taken');
    const storage = await this.tryOpen(dsn);
    let before: Storage | null;
    try {
      before = await this.routed.replace(name, storage);
    } catch (e) {
      await storage.close().catch(() => undefined);
      throw new StorageRequestError(`Could not change the login: ${(e as Error).message}`, 'login_change_failed', { message: (e as Error).message });
    }
    this.o.secrets.set(secretName(name), { env: { DSN: dsn } });
    // 앞 접속 주소가 비밀 파일에 없었으면 앞 데이터베이스를 모르므로 다른 곳으로 본다
    if (!saved || loginKey(kind, saved) !== loginKey(kind, dsn)) this.dropLogins(name, 'its database changed');
    await before?.close().catch(() => undefined);
    await this.onOpened(this.routed.slot(name)!).catch((e) => this.o.log?.(`Could not match the plugins of storage ${name}: ${(e as Error).message}`));
    this.onChange();
    return this.views().find((v) => v.name === name)!;
  }

  /**
   * 같은 서버 DB 의 저장소(다른 컴퓨터에서 이어 하기 묶음, draft_work_handoff.md 6절 1번). dsn 은 비밀번호 없이 만든 접속 주소여도 된다(키에 비밀번호가
   * 들지 않는다). 기본 저장소도 본다. 없으면 null 이다.
   */
  findServer(kind: 'postgres' | LoginKind, dsn: string): StorageSlot | null {
    const key = serverStorageKey(kind, dsn);
    const defaultKind = kindOfDsn(this.o.defaultDsn);
    if (defaultKind === kind && serverStorageKey(kind, this.o.defaultDsn) === key) return this.routed.main;
    const entry = this.readConfig().storages.find((s) => s.kind === kind && serverStorageKey(kind, this.o.secrets.get(secretName(s.name))?.env?.DSN ?? '') === key);
    return entry ? (this.routed.slot(entry.name) ?? null) : null;
  }

  /**
   * 서버 DB 저장소의 접속 주소(기본 저장소 포함). 코어 안에서 이어 하기 묶음의 저장소 정보를 만들 때만 쓰고(handoff.ts 의 serverDescriptor 가 비밀번호와
   * 모르는 칸을 뺀다) 어느 응답에도 싣지 않는다. SQLite 저장소거나 비밀 파일에 없으면 null 이다.
   */
  serverDsnOf(name: string): { kind: 'postgres' | LoginKind; dsn: string } | null {
    const slot = this.routed.slot(name);
    if (!slot || slot.kind === 'sqlite') return null;
    const dsn = slot === this.routed.main ? this.o.defaultDsn : (this.o.secrets.get(secretName(slot.name))?.env?.DSN ?? null);
    return dsn ? { kind: slot.kind, dsn } : null;
  }

  /** 그 서버 DB 를 지금 등록하면 받을 앞 글자(이어 하기 묶음의 확인 단계가 기본 폴더를 보일 때). */
  nextPrefix(kind: 'postgres' | LoginKind, dsn: string): string {
    return this.prefixFor(this.readConfig(), serverStorageKey(kind, dsn), kind);
  }

  /** 겹치지 않는 저장소 이름. base 를 쓸 수 있으면 그대로, 아니면 " 2", " 3" 을 붙인다. */
  private freeName(base: string): string {
    const head = (base.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'storage').slice(0, STORAGE_NAME_MAX - 4);
    for (let n = 1; ; n++) {
      const name = n === 1 ? head : `${head} ${n}`;
      if (!isDefaultStorageName(name) && !this.routed.slot(name)) return name;
    }
  }

  /**
   * 서버 DB 를 열어 use 에 준 뒤 닫는다(다른 컴퓨터에서 이어 하기 묶음의 확인 단계). 등록하지 않는다. 열지 못하면 addPostgres 와 같은 까닭으로 거절한다.
   */
  async withServer<T>(dsn: string, use: (storage: Storage) => Promise<T>): Promise<T> {
    const storage = await this.tryOpen(dsn);
    try {
      return await use(storage);
    } finally {
      await storage.close().catch(() => undefined);
    }
  }

  /**
   * 다른 컴퓨터에서 이어 하기 묶음의 서버 DB 를 등록한다(draft_work_handoff.md 6절 1번). 사람이 넣은 비밀번호로 만든 dsn 으로 열어 보고, accept(그 작업이
   * 있는지 보기)가 지나야 등록한다. 접속 주소는 addPostgres 처럼 비밀 파일의 storage:<이름> 에만 둔다. 이름은 묶음이 적은 이름을 쓰되 겹치면 " 2" 를
   * 붙인다(사람이 이름을 넣는 칸이 없다). 같은 DB 가 이미 목록에 있으면 거절한다.
   */
  async addServerFromHandoff(kind: 'postgres' | LoginKind, dsn: string, nameHint: string, accept: (storage: Storage) => Promise<void>): Promise<StorageView> {
    if (this.findServer(kind, dsn)) throw new StorageRequestError('This database is already in the list', kind === 'postgres' ? 'dsn_taken' : 'database_taken');
    const key = serverStorageKey(kind, dsn);
    const storage = await this.tryOpen(dsn);
    try {
      await accept(storage);
    } catch (e) {
      await storage.close().catch(() => undefined);
      throw e;
    }
    const c = this.readConfig();
    const name = this.freeName(nameHint);
    this.o.secrets.set(secretName(name), { env: { DSN: dsn } });
    try {
      return await this.register(c, key, { name, kind, prefix: this.prefixFor(c, key, kind) }, storage);
    } catch (e) {
      this.o.secrets.remove(secretName(name));
      throw e;
    }
  }

  private async register(c: StorageConfig, key: string, entry: StorageConfigEntry, storage: Storage): Promise<StorageView> {
    const slot: StorageSlot = { name: entry.name, kind: entry.kind, prefix: entry.prefix, place: entry.kind === 'sqlite' ? path.basename(entry.folder ?? '') : '', storage, error: null };
    try {
      await this.routed.add(slot);
    } catch (e) {
      await storage.close().catch(() => undefined);
      throw new StorageRequestError(`Could not add the storage: ${(e as Error).message}`, 'add_failed', { message: (e as Error).message });
    }
    this.writeConfig({ storages: [...c.storages, entry], prefixes: { ...c.prefixes, [key]: entry.prefix } });
    this.o.log?.(`Added a storage: ${entry.name} (${entry.kind === 'sqlite' ? entry.folder : KIND_NAME[entry.kind]}, prefix ${entry.prefix})`);
    await this.onOpened(slot).catch((e) => this.o.log?.(`Could not match the plugins of storage ${entry.name}: ${(e as Error).message}`));
    this.onChange();
    return this.views().find((v) => v.name === entry.name)!;
  }

  /**
   * 접속을 시험한다(032 2.4절 7번). 등록한 이름이나 새 접속 주소를 받는다. 열어 본 뒤 닫는다. 화면은 result 와 place 로 고른 언어의 글을
   * 만든다(999 4.2절).
   */
  async test(input: { name?: string; dsn?: string }): Promise<{ ok: true; summary: string; result: 'folder_exists' | 'connected'; place?: string }> {
    let dsn: string;
    if (input.dsn) dsn = this.checkDsn(input.dsn);
    else {
      const entry = this.readConfig().storages.find((s) => s.name === input.name);
      if (!entry) throw new StorageRequestError(`Storage ${input.name ?? ''} is not in the list`, 'not_listed', { name: input.name ?? '' });
      if (entry.kind === 'sqlite') {
        const ok = !!entry.folder && fs.existsSync(entry.folder);
        if (!ok) throw new StorageRequestError('The folder does not exist. It was deleted or moved', 'folder_gone');
        return { ok: true, summary: 'The folder exists', result: 'folder_exists' };
      }
      const saved = this.o.secrets.get(secretName(entry.name))?.env?.DSN;
      if (!saved && entry.kind !== 'postgres') throw new StorageRequestError('The login is not in the secrets file. Please log in again', 'login_not_saved');
      if (!saved) throw new StorageRequestError('The connection address is not in the secrets file. Please enter it again', 'dsn_not_saved');
      dsn = saved;
    }
    const s = await this.tryOpen(dsn);
    await s.close().catch(() => undefined);
    const place = describeDsn(dsn);
    return { ok: true, summary: `Connected (${place})`, result: 'connected', place };
  }

  /**
   * PostgreSQL 의 접속 주소를 바꾼다. 새 주소로 접속해 본 뒤에만 바꾼다. 앞 저장소는 닫는다. 접속 주소는 바꾸기만 하고 다시 보이지 않는다. 같은
   * PostgreSQL 인지 보는 키(호스트, 포트, DB 이름, 사용자, schema)가 바뀌면 그 저장소의 외부 연결 로그인을 지운다. 비밀번호만 바꾸면 그대로
   * 둔다(032 46.3절 5번).
   */
  async changeDsn(name: string, dsnInput: string): Promise<StorageView> {
    const entry = this.readConfig().storages.find((s) => s.name === name);
    if (!entry || entry.kind !== 'postgres') throw new StorageRequestError(`PostgreSQL storage ${name} is not in the list`, 'not_listed', { name });
    const dsn = this.checkDsn(dsnInput);
    const saved = this.o.secrets.get(secretName(name))?.env?.DSN;
    const storage = await this.tryOpen(dsn);
    let before: Storage | null;
    try {
      before = await this.routed.replace(name, storage);
    } catch (e) {
      await storage.close().catch(() => undefined);
      throw new StorageRequestError(`Could not change the connection address: ${(e as Error).message}`, 'dsn_change_failed', { message: (e as Error).message });
    }
    this.o.secrets.set(secretName(name), { env: { DSN: dsn } });
    // 앞 접속 주소가 비밀 파일에 없었으면 앞 데이터베이스를 모르므로 다른 곳으로 본다
    if (!saved || postgresKey(saved) !== postgresKey(dsn)) this.dropLogins(name, 'its database changed');
    await before?.close().catch(() => undefined);
    await this.onOpened(this.routed.slot(name)!).catch((e) => this.o.log?.(`Could not match the plugins of storage ${name}: ${(e as Error).message}`));
    this.onChange();
    return this.views().find((v) => v.name === name)!;
  }

  /** 열지 못한 저장소를 다시 열어 본다. */
  async reopen(name: string): Promise<StorageView> {
    const entry = this.readConfig().storages.find((s) => s.name === name);
    if (!entry) throw new StorageRequestError(`Storage ${name} is not in the list`, 'not_listed', { name });
    const slot = this.routed.slot(name);
    if (slot?.storage) return this.views().find((v) => v.name === name)!;
    const opened = await this.openEntry(entry);
    if (!opened.storage) {
      if (slot) {
        slot.error = opened.error;
        slot.errorReason = opened.errorReason;
      }
      throw new StorageRequestError(`Could not open it again: ${opened.error ?? ''}`, 'reopen_failed', { message: opened.error ?? '', ...(opened.errorReason ? { why: opened.errorReason } : {}) });
    }
    await this.routed.replace(name, opened.storage);
    await this.onOpened(this.routed.slot(name)!).catch((e) => this.o.log?.(`Could not match the plugins of storage ${name}: ${(e as Error).message}`));
    this.onChange();
    return this.views().find((v) => v.name === name)!;
  }

  /**
   * 목록에서 뺀다(032 2.4절 7번). 파일과 DB 의 작업은 지우지 않는다. 작업이 남아 있으면 confirm 이 없을 때 reason has_documents 로 거절하고
   * details 에 작업 수를 싣는다. 서버 DB 의 접속 주소는 비밀 파일에서 지운다. 같은 곳을 다시 등록하면 같은 앞 글자로 작업이 다시 나온다.
   */
  async remove(name: string, confirm = false): Promise<{ removed: string; documents: number }> {
    const c = this.readConfig();
    const entry = c.storages.find((s) => s.name === name);
    if (!entry) {
      throw this.routed.slot(name) === this.routed.main
        ? new StorageRequestError('The default storage is not removed from the list', 'default_not_removable')
        : new StorageRequestError(`Storage ${name} is not in the list`, 'not_listed', { name });
    }
    const slot = this.routed.slot(name);
    // 영구 삭제한 작업의 줄은 id 를 쥐려고 남은 것이라 데이터가 없으므로 세지 않는다(trash/trash.ts). 휴지통의 작업은 데이터가 있어 센다
    const documents = slot?.storage ? (await slot.storage.documentCount()) - (await slot.storage.removedDocuments()).filter((d) => d.purgedAt).length : 0;
    if (documents > 0 && !confirm) throw new StorageRequestError(`Storage "${name}" has ${counted(documents, 'work')}`, 'has_documents', { documents });
    if (slot) {
      this.routed.remove(name);
      await slot.storage?.close().catch(() => undefined);
    }
    this.writeConfig({ storages: c.storages.filter((s) => s.name !== name), prefixes: c.prefixes });
    if (entry.kind !== 'sqlite') this.o.secrets.remove(secretName(name));
    // 같은 이름으로 다시 더한 저장소가 옛 계정을 이어받지 않게 한다(032 46.3절 3번)
    this.dropLogins(name, 'it was removed from the list');
    this.o.log?.(`Removed a storage from the list: ${name} (its ${counted(documents, 'work')} ${documents === 1 ? 'stays as it is' : 'stay as they are'})`);
    this.onChange();
    return { removed: name, documents };
  }
}
