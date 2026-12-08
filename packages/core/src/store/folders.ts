// SQLite 저장소의 폴더 고르기(032 2.4절 2번, 11번). 브라우저는 폴더의 전체 경로를 주지 않으므로 코어가 이 컴퓨터의 폴더 목록을 돌려주고
// 화면이 그것으로 찾아 들어간다. 이 목록은 사람 키로만 읽는다(server.ts). 고른 폴더가 파일을 자동으로 올리고 내리는 폴더(구글 드라이브,
// OneDrive, Dropbox) 안이면 막지 않고 경고한다. 알아보는 것은 경로가 알려진 동기화 폴더뿐이고 못 알아본 경우까지 막는 약속은 아니다.
// 목록은 비동기로 읽고 늦게 답하는 것에 시간 한도를 둔다. 동기로 읽던 때 끊긴 네트워크 드라이브 하나를 확인하느라 첫 목록이 21초 걸리고
// 그동안 코어가 다른 요청에 답하지 못했다(2026-11-30 rawdev 의 컴퓨터. 다시 재 보니 V: 하나가 63초, 잠든 D: 의 폴더 읽기가 8초).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 저장소 파일의 이름. 폴더 하나가 저장소 하나다. */
export const STORE_FILE = 'aic.sqlite';

/** 동기화 폴더를 알아볼 때와 폴더 목록을 만들 때 읽는 것. 시험은 환경 변수와 파일, 늦게 답하는 드라이브와 파일을 바꿔 넣는다. */
export interface SyncProbe {
  env: Record<string, string | undefined>;
  home: string;
  platform: NodeJS.Platform;
  readFile: (file: string) => string | null;
  /** 폴더 목록이 디스크를 읽는 것. 빼면 systemIo(fs.promises) 다. */
  io?: Partial<FolderIo>;
  /** 폴더 목록의 시간 한도. 빼면 FOLDER_LIMITS 다. */
  limits?: Partial<FolderLimits>;
  /** 늦게 답한 드라이브와 끝나지 않은 읽기를 기억하는 것. 빼면 이 프로세스가 함께 쓰는 것이다. */
  state?: ProbeState;
}

export function systemProbe(): SyncProbe {
  return {
    env: process.env,
    home: os.homedir(),
    platform: process.platform,
    readFile: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
  };
}

/** 구글 드라이브 데스크톱이 보이는 폴더 이름. 드라이브 글자나 놓인 곳은 사람마다 다르므로 이름으로 본다. */
const GOOGLE_DRIVE_NAMES = ['내 드라이브', 'my drive'];

/** 경로 비교에 쓰는 모양. Windows 는 대소문자와 구분자를 가리지 않는다. */
function norm(p: string, platform: NodeJS.Platform): string {
  const win = platform === 'win32';
  const resolved = (win ? path.win32 : path.posix).resolve(p);
  return win ? resolved.replace(/\//g, '\\').toLowerCase() : resolved;
}

function inside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const c = norm(child, platform);
  const p = norm(parent, platform).replace(/[\\/]+$/, '');
  const sep = platform === 'win32' ? '\\' : '/';
  return c === p || c.startsWith(p + sep);
}

/** Dropbox 의 info.json(개인과 회사 계정의 폴더 경로). 읽지 못하면 빈 목록이다. */
function dropboxFolders(probe: SyncProbe): string[] {
  const files = probe.platform === 'win32'
    ? [probe.env.APPDATA, probe.env.LOCALAPPDATA].filter((d): d is string => !!d).map((d) => path.win32.join(d, 'Dropbox', 'info.json'))
    : [path.posix.join(probe.home, '.dropbox', 'info.json')];
  const out: string[] = [];
  for (const file of files) {
    const text = probe.readFile(file);
    if (!text) continue;
    try {
      const info = JSON.parse(text) as Record<string, { path?: unknown } | undefined>;
      for (const account of Object.values(info)) if (typeof account?.path === 'string' && account.path) out.push(account.path);
    } catch {
      // 모양이 다른 info.json 은 알아보지 못한 것으로 둔다
    }
  }
  return out;
}

/**
 * 그 폴더가 들어 있는 파일 동기화 폴더의 이름(구글 드라이브, OneDrive, Dropbox). 아니거나 알아보지 못하면 null 이다(032 2.4절 11번).
 * 구글 드라이브는 경로의 한 칸이 "내 드라이브" 나 "My Drive" 인지, OneDrive 는 환경 변수 OneDrive, OneDriveConsumer, OneDriveCommercial 의
 * 폴더 안인지, Dropbox 는 info.json 이 가리키는 폴더 안인지 본다.
 */
export function syncServiceOf(folder: string, probe: SyncProbe = systemProbe()): string | null {
  const parts = norm(folder, probe.platform).split(/[\\/]+/).map((s) => s.toLowerCase());
  if (parts.some((s) => GOOGLE_DRIVE_NAMES.includes(s))) return 'Google Drive';
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const dir = probe.env[name];
    if (dir && inside(folder, dir, probe.platform)) return 'OneDrive';
  }
  if (dropboxFolders(probe).some((dir) => inside(folder, dir, probe.platform))) return 'Dropbox';
  return null;
}

/**
 * 그 폴더가 %USERPROFILE%\AppData 아래인가(Windows, rawdev 2026-12-08). Microsoft Store 에서 설치한 앱(MSIX, Claude 데스크톱 같은 것)과 그 앱이 띄운
 * 프로세스는 이 아래에 쓰는 파일을 앱 전용 사본에 써서, 이 아래의 SQLite 저장소는 실제 폴더와 사본 두 벌로 갈라진다(packages/cli/src/appdata.ts).
 * %LOCALAPPDATA%, %APPDATA%, 그 밖의 AppData 아래(LocalLow 같은 것) 모두다. %LOCALAPPDATA% 나 %APPDATA% 를 다른 곳으로 옮겨 두었으면 그 아래도
 * 본다. 대소문자와 구분자를 가리지 않는다. Windows 가 아니면 false 다.
 */
export function underAppData(folder: string, probe: SyncProbe = systemProbe()): boolean {
  if (probe.platform !== 'win32') return false;
  const roots = [path.win32.join(probe.home, 'AppData'), probe.env.LOCALAPPDATA, probe.env.APPDATA].filter((d): d is string => !!d);
  return roots.some((root) => inside(folder, root, probe.platform));
}

export interface FolderEntry {
  name: string;
  path: string;
  /** 맨 위 자리의 홈 폴더. 화면은 name 대신 고른 언어의 이름을 보인다(999 4.2절). */
  kind?: 'home';
}

/** 폴더를 읽지 못한 거절. 글은 영어이고, 화면은 reason 과 details 로 고른 언어의 글을 만든다(999 4.2절, rawdev 2026-11-30). */
export class FolderListError extends Error {
  constructor(
    message: string,
    readonly reason: 'folder_unreadable' | 'folder_slow',
    readonly details: { folder: string; seconds?: number },
  ) {
    super(message);
  }
}

export interface FolderListing {
  /** 지금 폴더의 전체 경로. 이 목록은 사람의 화면에만 간다. */
  path: string;
  /** 위 폴더. 맨 위면 null 이다. */
  parent: string | null;
  folders: FolderEntry[];
  /** 이 폴더에 이미 저장소 파일이 있다. 고르면 그 안의 작업이 목록에 더해진다. */
  hasStore: boolean;
  /**
   * aic.sqlite 가 아닌 SQLite 파일(.sqlite, .db). [전체 내보내기] 로 받은 파일일 수 있다. 폴더를 고르면 이 파일들은 열지 않고 빈
   * aic.sqlite 를 만들므로, 화면이 고르기 전에 알리고 [전체 가져오기] 로 잇는다(rawdev 2026-11-18). 이름 차례로 열 개까지다. 머리를
   * 읽어 보는 후보는 서른 개까지이고 한도 안에 읽지 못한 파일은 빠진다.
   */
  sqliteFiles: FolderEntry[];
  /** 파일 동기화 폴더 안이면 그 이름. */
  syncService: string | null;
  /** 맨 위 자리(Windows 는 드라이브, 그 밖은 / 와 홈 폴더). 한도 안에 답하지 않고 앞서 답한 적도 없는 드라이브는 빠진다. */
  roots: FolderEntry[];
}

/** 폴더 목록이 디스크를 읽는 것. 모두 비동기라 코어의 이벤트 루프를 막지 않는다. 시험은 늦게 답하는 드라이브와 파일을 흉내 낸다. */
export interface FolderIo {
  /** 경로가 있는지(드라이브의 맨 위, 저장소 파일). 읽지 못하면 false 다. */
  exists: (p: string) => Promise<boolean>;
  /** 폴더 안의 항목. 폴더가 아니거나 읽지 못하면 던진다. */
  readDir: (dir: string) => Promise<fs.Dirent[]>;
  /** 파일 머리 n 바이트. 읽지 못하면 null 이다. */
  readHead: (file: string, n: number) => Promise<Buffer | null>;
}

export const systemIo: FolderIo = {
  exists: (p) => fs.promises.access(p).then(
    () => true,
    () => false,
  ),
  readDir: async (dir) => {
    if (!(await fs.promises.stat(dir)).isDirectory()) throw new Error('Not a folder');
    return fs.promises.readdir(dir, { withFileTypes: true });
  },
  readHead: async (file, n) => {
    let handle: fs.promises.FileHandle | undefined;
    try {
      handle = await fs.promises.open(file, 'r');
      const head = Buffer.alloc(n);
      const { bytesRead } = await handle.read(head, 0, n, 0);
      return head.subarray(0, bytesRead);
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  },
};

/** 폴더 목록의 시간 한도(밀리초). 늦게 답하는 드라이브나 파일이 답을 오래 붙잡지 않게 한다. 넘긴 확인은 멈추지 않고 뒤에서 끝난다. */
export interface FolderLimits {
  /** 보려는 폴더를 읽는 한도. 잠든 하드 디스크는 깨는 데 몇 초 걸린다. 넘으면 열지 못했다고 답한다. */
  folder: number;
  /** 드라이브의 맨 위 하나를 확인하는 한도. 끊긴 네트워크 드라이브는 수십 초 걸린다. 넘으면 그 드라이브는 맨 위 자리에서 빠진다. */
  drive: number;
  /** SQLite 파일을 알아보는 한도(파일 머리 읽기를 모두 합해서). 넘으면 그때까지 알아본 파일만 알린다. */
  sqlite: number;
}

export const FOLDER_LIMITS: FolderLimits = { folder: 10_000, drive: 1_000, sqlite: 1_000 };

/** 늦게 답한 드라이브를 다시 묻지 않는 동안. 그동안은 마지막 답을 쓴다. */
export const DRIVE_REST_MS = 2 * 60_000;
/**
 * 한꺼번에 도는 드라이브 확인과 파일 머리 읽기의 수. 답하지 않는 확인 하나는 OS 가 포기할 때까지 Node 스레드 풀(기본 네 개)의 스레드 하나를
 * 잡는다. 모두 잡히면 코어의 다른 비동기 파일 읽기도 기다리므로 적게 둔다. 프로세스가 끝날 때도 그 확인이 끝나기를 기다린다(2026-11-30
 * 끊긴 네트워크 드라이브에서 목록은 1초에 답했지만 프로세스는 63초 뒤에 끝났다).
 */
export const DRIVE_SLOTS = 2;
const HEAD_SLOTS = 1;
/** 머리를 읽어 보는 SQLite 후보 파일의 수와 알리는 파일의 수. 이름 차례다. */
export const SQLITE_CHECKS = 30;
const SQLITE_SHOWN = 10;
const SQLITE_HEAD = 'SQLite format 3\0';

/** 한꺼번에 도는 일의 수를 막는다. 자리가 없으면 줄을 서고, 끝난 일이 줄의 다음 일에 자리를 바로 넘긴다. */
class Gate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly size: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running < this.size) this.running += 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}

interface DriveAnswer {
  exists: boolean;
  /** 한도보다 늦게 답했다. 다음에 물을 때 자리를 기다린다. */
  slow: boolean;
  /** 이때까지는 다시 묻지 않고 이 답을 쓴다. */
  restUntil: number;
}

interface FolderRead {
  entries: fs.Dirent[];
  hasStore: boolean;
}

/**
 * 폴더 목록이 기억하는 것: 드라이브마다 마지막 답, 끝나지 않은 드라이브 확인과 폴더 읽기, 한꺼번에 도는 수. 끝나지 않은 확인과 읽기는 다시
 * 시작하지 않고 기다리므로, 답하지 않는 드라이브를 여러 번 열어도 스레드를 하나씩 더 잡지 않는다. 코어는 하나를 함께 쓰고 시험은 새로 만든다.
 */
export class ProbeState {
  private readonly drives = new Map<string, DriveAnswer>();
  private readonly asking = new Map<string, { since: number; answer: Promise<boolean> }>();
  private readonly reading = new Map<string, Promise<FolderRead>>();
  private readonly driveGate = new Gate(DRIVE_SLOTS);
  private readonly headGate = new Gate(HEAD_SLOTS);

  constructor(readonly now: () => number = Date.now) {}

  /** 드라이브의 마지막 답. 물은 적이 없으면 undefined 다. */
  lastAnswer(root: string): boolean | undefined {
    return this.drives.get(root)?.exists;
  }

  /**
   * 드라이브 하나를 묻는다. 쉬는 드라이브면 null 이다. wait 가 false 면 한도를 이미 넘긴 확인이라 이번 목록은 기다리지 않는다. 빨리 답한
   * 적이 있는 드라이브는 자리를 기다리지 않고, 처음 묻거나 늦었던 드라이브만 자리를 기다린다.
   */
  askDrive(root: string, io: FolderIo, limitMs: number): { answer: Promise<boolean>; wait: boolean } | null {
    const now = this.now();
    const asking = this.asking.get(root);
    if (asking) return { answer: asking.answer, wait: now - asking.since < limitMs };
    const known = this.drives.get(root);
    if (known && known.restUntil > now) return null;
    const ask = async () => {
      const start = this.now();
      let exists = false;
      try {
        exists = await io.exists(root);
      } catch {
        // 확인하지 못한 드라이브는 없는 것으로 둔다
      }
      return { exists, took: this.now() - start };
    };
    const answer = (known && !known.slow ? ask() : this.driveGate.run(ask)).then(({ exists, took }) => {
      const slow = took > limitMs;
      this.drives.set(root, { exists, slow, restUntil: slow ? this.now() + DRIVE_REST_MS : 0 });
      this.asking.delete(root);
      return exists;
    });
    this.asking.set(root, { since: now, answer });
    return { answer, wait: true };
  }

  /** 폴더 하나를 읽는다. 같은 폴더의 읽기가 끝나지 않았으면 새로 읽지 않고 그것을 기다린다. */
  readFolder(at: string, io: FolderIo): Promise<FolderRead> {
    const pending = this.reading.get(at);
    if (pending) return pending;
    const read = (async () => {
      const entries = await io.readDir(at);
      return { entries, hasStore: await io.exists(path.join(at, STORE_FILE)) };
    })().finally(() => this.reading.delete(at));
    this.reading.set(at, read);
    return read;
  }

  /** 파일 머리가 SQLite 인지. 읽지 못하면 아니다. 자리를 기다리는 동안 목록이 한도를 넘겼으면 읽지 않는다. */
  isSqlite(file: string, io: FolderIo, late: () => boolean): Promise<boolean> {
    return this.headGate.run(async () => {
      if (late()) return false;
      const head = await io.readHead(file, 16).catch(() => null);
      return head !== null && head.length === 16 && head.toString('latin1') === SQLITE_HEAD;
    });
  }
}

/** 이 프로세스가 함께 쓰는 것. */
const machine = new ProbeState();

const LATE = Symbol('late');

/** 일이 ms 안에 끝나면 그 값, 아니면 LATE 다. 일은 멈추지 않고 뒤에서 끝난다. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<typeof LATE>((resolve) => (timer = setTimeout(() => resolve(LATE), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const byName = (a: FolderEntry, b: FolderEntry) => a.name.localeCompare(b.name, 'ko');

/**
 * 맨 위 자리. Windows 는 있는 드라이브만 보인다. 드라이브는 함께 묻고 한도까지만 기다린다. 한도 안에 답하지 않은 드라이브는 마지막 답을
 * 쓰고, 물은 적이 없으면 뺀다.
 */
async function roots(probe: SyncProbe, io: FolderIo, state: ProbeState, limitMs: number): Promise<FolderEntry[]> {
  const home: FolderEntry = { name: 'Home folder', path: probe.home, kind: 'home' };
  if (probe.platform !== 'win32') return [home, { name: '/', path: '/' }];
  const letters = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
  const fresh = new Map<string, boolean>();
  const waits: Promise<void>[] = [];
  for (const d of letters) {
    const asked = state.askDrive(d, io, limitMs);
    if (!asked) continue;
    const got = asked.answer.then((exists) => {
      fresh.set(d, exists);
    });
    if (asked.wait) waits.push(got);
  }
  await within(Promise.all(waits), limitMs);
  const drives = letters.filter((d) => fresh.get(d) ?? state.lastAnswer(d) ?? false);
  return [home, ...drives.map((d) => ({ name: d, path: d }))];
}

/**
 * aic.sqlite 가 아닌 .sqlite 와 .db 가운데 SQLite 머리를 가진 파일을 이름 차례로 열 개까지 찾는다. 머리를 읽는 후보는 SQLITE_CHECKS 개까지이고,
 * 한도를 넘으면 그때까지 찾은 것만 돌려준다. 클라우드에만 있는 파일은 머리를 읽을 때 내려받느라 늦을 수 있다.
 */
async function sqliteFilesIn(at: string, entries: fs.Dirent[], io: FolderIo, state: ProbeState, limitMs: number): Promise<FolderEntry[]> {
  const candidates = entries
    .filter((e) => e.isFile() && /\.(sqlite|db)$/i.test(e.name) && e.name.toLowerCase() !== STORE_FILE)
    .map((e) => ({ name: e.name, path: path.join(at, e.name) }))
    .sort(byName)
    .slice(0, SQLITE_CHECKS);
  const found: FolderEntry[] = [];
  let late = false;
  const check = async () => {
    for (const c of candidates) {
      if (late || found.length >= SQLITE_SHOWN) return;
      if ((await state.isSqlite(c.path, io, () => late)) && !late) found.push(c);
    }
  };
  if ((await within(check(), limitMs)) === LATE) late = true;
  return [...found];
}

/**
 * 폴더 하나의 아래 폴더 목록(032 2.4절 2번). 숨긴 폴더(점으로 시작)는 뺀다. 경로를 빼면 홈 폴더다. 읽지 못하거나 한도 안에 답하지 않는
 * 폴더는 던진다. 이름 차례다. 맨 위 자리와 보려는 폴더는 함께 읽고, 늦게 답하는 드라이브와 파일은 한도까지만 기다린다(FolderLimits).
 */
export async function listFolders(dir: string | null, probe: SyncProbe = systemProbe()): Promise<FolderListing> {
  const at = path.resolve(dir && dir.trim() ? dir.trim() : probe.home);
  const io: FolderIo = { ...systemIo, ...probe.io };
  const limits: FolderLimits = { ...FOLDER_LIMITS, ...probe.limits };
  const state = probe.state ?? machine;
  const top = roots(probe, io, state, limits.drive);
  let read: FolderRead | typeof LATE;
  try {
    read = await within(state.readFolder(at, io), limits.folder);
  } catch {
    throw new FolderListError(`Could not open folder ${at}. Check the path`, 'folder_unreadable', { folder: at });
  }
  if (read === LATE) {
    const seconds = limits.folder / 1000;
    throw new FolderListError(`Folder ${at} did not answer within ${seconds} seconds. It may be a sleeping disk or a disconnected network drive, so open it again shortly`, 'folder_slow', { folder: at, seconds });
  }
  const { entries, hasStore } = read;
  const folders = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
    .map((e) => ({ name: e.name, path: path.join(at, e.name) }))
    .sort(byName);
  const sqliteFiles = await sqliteFilesIn(at, entries, io, state, limits.sqlite);
  const parent = path.dirname(at);
  return {
    path: at,
    parent: parent === at ? null : parent,
    folders,
    hasStore,
    sqliteFiles,
    syncService: syncServiceOf(at, probe),
    roots: await top,
  };
}
