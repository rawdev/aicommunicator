// 작업 폴더(work-folder.md, rawdev 2026-12-03 "aic db는 작업내용이 주고 작업 자체는 아냐", "코어에 작업 환경 폴더를 관리하게 하는게 어떨까?").
// 작업의 재료 파일과 결과 파일은 이 컴퓨터의 보통 폴더에 두고, AIC DB 는 그 파일의 사실(digest, 크기, 형식, 줄인 모양)과 폴더의 경로만 지닌다.
// 폴더는 AIC 가 제대로 관리할 수 없는 곳이다. 그래서 코어는 기록된 파일(지금 record 가 가리키는 파일과 코어가 쓴 결과 파일)만 지켜보고, 그 파일을
// 읽거나 쓸 때와 폴더를 다시 정할 때 크기와 수정 시각을 보아 다르면 digest 를 다시 구한다. 없거나 digest 가 다르면 어긋난 것이고, 그 파일이 필요한
// 일만 멈추며 사람에게 알린다. 되돌릴 책임은 사람에게 있고 AIC 는 할 수 있는 만큼 돕는다(2절 5번). 폴더 전체를 훑거나 파일 시스템의 변경 알림을
// 걸지 않는다(2절 10번).
//
// 코어가 폴더에 쓰는 곳은 aic-files/, aic-outputs/, aic-screens/ 와 맨 위의 표시 파일(.aic-work.json)뿐이다(3절 1번, 3번). 화면 하나에 묶인 파일은
// 그 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>/)에 쓴다(12절 33번). 쓸 때는 같은 폴더의 임시 이름에 다 쓴 뒤 이름을 바꾼다(3절 5번). 폴더
// 안의 경로는 / 로 나눈 상대 경로만 받고, 실제 경로(realpath)가 폴더 밖이면(.., 링크, 접합점) 거절한다.
// 작업 폴더는 처음 파일을 써야 할 때 기본 폴더(<data 폴더>/works/<작업 id>/)를 만든다. 파일이 없는 작업도 있기 때문이다(2절 11번).
// 2절 12번부터 18번(rawdev 2026-12-03 "다시 정리하자")으로, 파일과 결과물의 원래 자리는 DB 이고 폴더에는 10MB 를 넘는 파일과 결과물, 사람이 갖고
// 싶어 쓴 결과물의 사본을 둔다(15절). 작업 폴더는 코어가 정하고 관리하며 저장소 종류와 상관이 없다(2절 17번). 보관 작업은 제 폴더가 없고 원래 작업의
// 폴더를 그 작업의 일부로 쓴다(12절, ownerOf).
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { WORK_FOLDER_REQUIRED } from '../../../manifest/src/index.ts';
import type { RecordId } from '@aic/protocol';
import { AicError, type Engine } from '../engine/engine.ts';
import { COMMON, type DocTx } from '../store/store.ts';
import { LINK_PACKAGE, type InstanceContent } from '../switch/editing.ts';
import { localPathProblem } from './local.ts';

/** 코어가 넣은 재료 파일의 폴더. */
export const FILES_DIR = 'aic-files';
/** 코어가 쓴 결과 파일의 폴더. */
export const OUTPUTS_DIR = 'aic-outputs';
/**
 * 화면마다의 폴더가 놓이는 폴더(work-folder.md 12절 33번, rawdev 2026-12-03 "플러그인 별도 파일이 필요한 경우가 많아, 이 경우 작업 폴더 밑에
 * 서브폴더를 만들고 작업하게 해"). 그 안에 aic-screens/<플러그인 id>/<인스턴스 id>/ 를 둔다.
 */
export const SCREENS_DIR = 'aic-screens';
/** 폴더 맨 위의 표시 파일. 어느 작업의 폴더인지 알아보는 데 쓰고 git 에 커밋해도 된다(3절 3번). */
export const MARKER_FILE = '.aic-work.json';
/** 표시 파일의 형식 버전. */
export const MARKER_FORMAT = 1;
/** 기본 폴더가 놓이는 data 폴더 안의 폴더. */
export const WORKS_DIR = 'works';
/** 이 컴퓨터의 id 를 둔 data 폴더의 파일. */
export const COMPUTER_ID_FILE = 'computer-id';
/**
 * 수정 시각이 이만큼 그대로여야 다 쓴 파일로 본다(5절 7번, 12절 1번). 다른 프로그램이 쓰는 도중인 파일을 어긋났다고 알리지 않기 위해서다.
 * 2초로 시작한다(work-folder.md 12절 1번에 적음).
 */
export const SETTLE_MS = 2000;
/** 수정 시각이 바뀌는 파일을 기다리는 가장 긴 시간. 넘으면 folder_file_busy 로 거절한다. */
export const SETTLE_MAX_MS = 10_000;
/** 수정 시각이 시계보다 이만큼 앞서도 막 쓴 파일로 본다(어떤 시스템은 막 쓴 파일의 수정 시각이 시계보다 조금 앞선다). 더 앞서면 다 쓴 파일로 본다. */
export const FUTURE_MTIME_SLACK_MS = 500;

/** 원본을 흘려 읽을 때 한 번에 읽는 바이트. */
const READ_CHUNK = 1024 * 1024;

// ---- 이 컴퓨터의 id ----

/**
 * 이 컴퓨터와 data 폴더의 자리의 지문(work-folder.md 12절). 컴퓨터 이름과 data 폴더의 절대 경로(실제 경로, Windows 는 작은 글자)를 합친 sha256 이다.
 * 컴퓨터 이름을 그대로 적지 않으려고 해시로만 둔다.
 */
export function computerFingerprint(data: string, host: string = os.hostname()): string {
  let place = path.resolve(data);
  try {
    place = fs.realpathSync.native(place);
  } catch {
    // 없는 폴더는 적은 경로 그대로 쓴다
  }
  if (process.platform === 'win32') place = place.toLowerCase();
  return createHash('sha256').update(`aic-computer\u0000${host.trim().toLowerCase()}\u0000${place}`).digest('hex');
}

/**
 * 이 컴퓨터의 id(4절 4번). data 폴더에 처음 한 번 만드는 무작위 글이다. 컴퓨터 이름을 쓰지 않는 것은 저장소를 내보낼 때 이름이 함께 나가지 않게
 * 하려는 것이다. 한 DB 를 두 컴퓨터에서 쓰면 work_folders 의 줄이 둘이 되고, 코어는 자기 컴퓨터의 줄만 쓴다.
 * data 폴더를 통째로 다른 컴퓨터나 다른 곳으로 복사하면 id 도 함께 간다. 그래서 id 옆 줄에 지문(computerFingerprint)을 두고, 지문이 이 컴퓨터와
 * 이 자리의 것과 다르면 새 id 를 만든다(work-folder.md 12절). 옛 id 의 work_folders 줄은 이 컴퓨터에서 쓰지 않게 되고, 사람이 폴더를 다시
 * 정한다(6절 5번). 지문이 없는 파일(1단계가 쓴 것)은 그 id 를 이 컴퓨터의 것으로 보고 지문을 더한다. host 는 시험이 준다.
 */
export function computerId(data: string, host: string = os.hostname()): string {
  const file = path.join(data, COMPUTER_ID_FILE);
  const read = (): { id: string; fingerprint: string | null } | null => {
    try {
      const [id = '', fingerprint = ''] = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim());
      if (!/^[0-9a-f]{32}$/.test(id)) return null;
      return { id, fingerprint: /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : null };
    } catch {
      return null;
    }
  };
  fs.mkdirSync(data, { recursive: true });
  const here = computerFingerprint(data, host);
  const replace = (id: string) => {
    // 임시 이름에 다 쓴 뒤 이름을 바꾼다(3절 5번과 같다)
    const part = `${file}.${randomBytes(6).toString('hex')}.part`;
    fs.writeFileSync(part, `${id}\n${here}\n`);
    fs.renameSync(part, file);
    return id;
  };
  const have = read();
  if (have && have.fingerprint === here) return have.id;
  if (have && have.fingerprint === null) return replace(have.id);
  const id = randomBytes(16).toString('hex');
  if (have) return replace(id);
  try {
    // 두 코어가 같은 때에 만들면 먼저 쓴 것을 쓴다
    fs.writeFileSync(file, `${id}\n${here}\n`, { flag: 'wx' });
    return id;
  } catch {
    const again = read();
    if (again && again.fingerprint === here) return again.id;
    return replace(id);
  }
}

// ---- 비밀 파일(7절) ----

/** 비밀 파일의 이름(작은 글자로 견준다). 목록은 코어에 두고 버전마다 늘릴 수 있다. 사람이 줄이는 설정은 두지 않는다(7절). */
const SECRET_NAMES = new Set(['.env', '.npmrc', '.pypirc', '.netrc', 'credentials.json', 'secrets.json', 'keys.json', 'mcp.json', 'aic-test-dsn.txt']);
/** SSH 의 비밀 키. 공개 키(.pub)는 아니다. */
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/;
/** 키와 인증서 묶음의 확장자. */
const SECRET_EXTENSION = /\.(pem|key|pfx|p12)$/;

/** 파일 이름 하나가 비밀 파일의 이름인가(.env 와 .env.*, *.pem, *.key, *.pfx, *.p12, SSH 키, 설정과 키 파일). */
export function secretName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return SECRET_NAMES.has(n) || n.startsWith('.env.') || SSH_KEY.test(n) || SECRET_EXTENSION.test(n);
}

/**
 * 작업 폴더 안의 상대 경로(/ 나 \ 로 나눔)가 비밀 파일인 까닭. 아니면 null 이다. 이름의 규칙과, 이름이 . 으로 시작하는 폴더(.git, .svn, .ssh,
 * .aws 같은 것) 안의 파일이다. 폴더 규칙은 작업 폴더 안의 경로에만 쓴다. data 폴더가 ~/.aic 인 컴퓨터에서 기본 폴더의 절대 경로가 걸리지 않게
 * 하려는 것이다. 폴더 밖의 경로는 이름만 본다(secretName).
 */
export function secretPathProblem(rel: string): string | null {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  const name = parts.pop() ?? '';
  const dir = parts.find((p) => p.startsWith('.') && p !== '.' && p !== '..');
  if (dir) return `it is inside the folder ${dir}`;
  if (secretName(name)) return `its name (${name}) is the name of a file that may hold keys or passwords`;
  return null;
}

/** 비밀 파일의 거절(secret_file). what 은 무엇을 하려 했는지, why 는 secretPathProblem 의 까닭이다. 파일의 내용은 적지 않는다. */
export function secretFileError(what: string, why: string): AicError {
  return new AicError(
    'PERMISSION_DENIED',
    `${what} was refused because ${why}. Files that may hold keys or passwords (.env, *.pem, *.key, SSH keys, credentials.json and the like, and files in folders whose name starts with a dot such as .git or .ssh) are never added to a work, read by a screen or exported. If the file holds no secret, rename it and add it again`,
    'secret_file',
  );
}

// ---- 경로 ----

/** 폴더 안의 상대 경로로 받지 않는 까닭. 받을 수 있으면 null 이다. / 로 나눈 상대 경로만 받는다. */
export function relativePathProblem(rel: unknown): string | null {
  if (typeof rel !== 'string' || rel === '') return 'the path in the work folder is empty';
  if (rel.includes('\u0000')) return 'the path has a NUL character';
  if (rel.includes('\\')) return 'a path in the work folder is separated with /, not \\';
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return 'the path in the work folder must be relative, not absolute';
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'the path in the work folder has an empty part, . or ..';
  if (parts.some((p) => p.includes(':'))) return 'the path in the work folder has a colon';
  return null;
}

/**
 * 다른 컴퓨터에 그대로 쓸 수 있는 상대 경로가 아닌 까닭(work-folder.md 10절, 묶음의 folder/). relativePathProblem 에 더해, Windows 가 막는 글자와 제어
 * 글자, 점이나 빈칸으로 끝나는 마디, 장치 이름(CON, NUL 같은 것), 255 바이트를 넘는 마디를 거절한다. 받을 수 있으면 null 이다.
 */
export function portablePathProblem(rel: unknown): string | null {
  const basic = relativePathProblem(rel);
  if (basic) return basic;
  for (const p of (rel as string).split('/')) {
    if (/[\u0000-\u001f\u007f<>:"|?*]/.test(p)) return `a part of the path (${JSON.stringify(p)}) has a character that Windows does not allow`;
    if (/[ .]$/.test(p)) return `a part of the path (${JSON.stringify(p)}) ends with a dot or a space`;
    if (RESERVED_NAME.test(p)) return `a part of the path (${p}) is a device name on Windows`;
    if (Buffer.byteLength(p, 'utf8') > 255) return 'a part of the path is longer than 255 bytes';
  }
  return null;
}

/**
 * 화면 하나의 폴더(폴더 안의 상대 경로 aic-screens/<플러그인 id>/<인스턴스 id>, work-folder.md 12절 33번, rawdev 2026-12-03 "aic.video 처럼 id를
 * 따라가게해"). 이름은 플러그인 id 와 인스턴스 id 로만 짓고 화면의 이름은 쓰지 않는다. 이름은 바뀌고, git 이나 SVN 의 경로가 깨지면 안 되기
 * 때문이다. 두 id 가 다른 컴퓨터에서도 경로의 한 마디로 쓸 수 없으면(portablePathProblem, /, 점으로 시작함) folder_path_unsafe 로 던진다.
 */
export function screenFolderPath(pkg: unknown, instance: unknown): string {
  for (const [what, part] of [
    ['plugin id', pkg],
    ['instance id', instance],
  ] as const) {
    const problem = typeof part !== 'string' || part === '' ? 'it is empty' : part.includes('/') ? 'it has a /' : part.startsWith('.') ? 'it starts with a dot' : portablePathProblem(part);
    if (problem) {
      throw new AicError('INVALID_INPUT', `The ${what} ${JSON.stringify(part)} cannot be the name of a screen folder in the work folder (${problem}), so nothing was written there`, 'folder_path_unsafe', undefined, { [what === 'plugin id' ? 'package' : 'instance']: part });
    }
  }
  return `${SCREENS_DIR}/${pkg as string}/${instance as string}`;
}

/** 폴더 안의 상대 경로가 코어가 쓰는 곳(aic-files/, aic-outputs/, aic-screens/) 안인가(3절 1번). 코어는 그 밖의 파일을 다시 쓰지 않는다. */
export function writtenByCore(rel: string): boolean {
  return [FILES_DIR, OUTPUTS_DIR, SCREENS_DIR].some((d) => rel.startsWith(`${d}/`));
}

/** child 가 parent 안(같은 곳은 아님)인가. Windows 에서는 대소문자를 가리지 않는다(path.relative 가 그렇다). */
export function isInside(parent: string, child: string): boolean {
  const r = path.relative(parent, child);
  return r !== '' && r.split(path.sep)[0] !== '..' && !path.isAbsolute(r);
}

/** 두 경로가 같은 곳인가. */
export function samePlace(a: string, b: string): boolean {
  return path.relative(a, b) === '';
}

/** 절대 경로를 실제 경로로. 없는 부분은 있는 가장 가까운 위 폴더의 실제 경로에 그대로 잇는다. */
async function realOrPlanned(p: string): Promise<string> {
  const rest: string[] = [];
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(await fs.promises.realpath(at), ...rest.reverse());
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      rest.push(path.basename(at));
      at = up;
    }
  }
}

/** 폴더 안의 파일의 경로를 / 로 나눈 상대 경로로. */
export function relativeOf(folder: string, file: string): string {
  return path.relative(folder, file).split(path.sep).join('/');
}

// ---- git 과 SVN(8절) ----

/** 버전 관리 중인 폴더. commit 은 git 의 지금 커밋 id 이고 읽지 못하면 null 이다. SVN 은 알아보기만 한다(8절 2번). */
export interface VcsInfo {
  kind: 'git' | 'svn';
  root: string;
  commit: string | null;
}

const readText = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * 폴더나 그 위 폴더에 .git 이나 .svn 이 있으면 그것(8절 1번). git 명령을 실행하지 않고 파일만 읽는다. 이 컴퓨터에 git 이 없어도 되고 저장소를
 * 바꾸지 않는다. 코어는 커밋, 푸시, 되돌리기를 하지 않는다(8절 3번).
 */
export function vcsOf(folder: string): VcsInfo | null {
  let dir = path.resolve(folder);
  for (;;) {
    const git = path.join(dir, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(git);
    } catch {
      st = null;
    }
    if (st) return { kind: 'git', root: dir, commit: gitCommit(git) };
    if (fs.existsSync(path.join(dir, '.svn'))) return { kind: 'svn', root: dir, commit: null };
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * .git(폴더, 또는 gitdir: 을 적은 파일)의 지금 커밋 id. HEAD 가 커밋 id 면 그것이고, ref: 면 그 ref 파일을 읽고 없으면 packed-refs 에서 찾는다.
 * 작업 트리(git worktree)의 gitdir 은 commondir 이 가리키는 곳의 ref 도 본다. 읽지 못하면 null 이다.
 */
export function gitCommit(dotGit: string): string | null {
  let dir = dotGit;
  try {
    if (fs.statSync(dotGit).isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '');
      if (!m) return null;
      dir = path.resolve(path.dirname(dotGit), m[1]);
    }
  } catch {
    return null;
  }
  const head = (readText(path.join(dir, 'HEAD')) ?? '').trim();
  if (SHA.test(head)) return head;
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref || !/^refs\/[A-Za-z0-9._/-]+$/.test(ref) || ref.split('/').some((p) => p === '..' || p === '.' || p === '')) return null;
  const common = readText(path.join(dir, 'commondir'));
  const bases = [dir, ...(common ? [path.resolve(dir, common.trim())] : [])];
  for (const base of bases) {
    const loose = (readText(path.join(base, ...ref.split('/'))) ?? '').trim();
    if (SHA.test(loose)) return loose;
  }
  for (const base of bases) {
    for (const line of (readText(path.join(base, 'packed-refs')) ?? '').split(/\r?\n/)) {
      if (line.startsWith('#') || line.startsWith('^')) continue;
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref && SHA.test(sha ?? '')) return sha;
    }
  }
  return null;
}

/** 폴더가 git 저장소면 그때의 커밋 id(4절 5번). 아니거나 읽지 못하면 null 이다. */
export function commitOf(folder: string): string | null {
  const v = vcsOf(folder);
  return v?.kind === 'git' ? v.commit : null;
}

// ---- 표시 파일 ----

/** 표시 파일의 내용(3절 3번). 저장소 이름, 작업 id, 작업 이름, 형식 버전만 적는다. 키, 경로, 컴퓨터 이름은 적지 않는다. */
export interface WorkMarker {
  format: number;
  storage: string;
  work: string;
  name: string;
}

/** 폴더의 표시 파일. 없으면 null 이고, 읽지 못하는 모양이면 'unreadable' 이다. */
export function readMarker(folder: string): WorkMarker | null | 'unreadable' {
  const text = readText(path.join(folder, MARKER_FILE));
  if (text === null) return null;
  try {
    const m = JSON.parse(text) as Partial<WorkMarker>;
    if (typeof m.work !== 'string') return 'unreadable';
    return { format: Number(m.format) || 0, storage: typeof m.storage === 'string' ? m.storage : '', work: m.work, name: typeof m.name === 'string' ? m.name : '' };
  } catch {
    return 'unreadable';
  }
}

// ---- 쓰기 ----

/**
 * source(바이트, 흘려 읽는 것, 파일 경로)를 target 에 쓴다. 같은 폴더의 임시 이름에 다 쓴 뒤 이름을 바꾼다(3절 5번). 쓰다가 코어가 꺼져도 반쯤
 * 쓴 파일이 진짜 이름으로 남지 않게 하기 위해서다. 쓴 바이트의 digest 와 크기를 돌려준다.
 */
export async function writeAtomic(target: string, source: Buffer | Readable | { file: string }): Promise<{ digest: string; bytes: number }> {
  const part = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.part`);
  const hash = createHash('sha256');
  let bytes = 0;
  const input = Buffer.isBuffer(source) ? Readable.from([source]) : source instanceof Readable ? source : fs.createReadStream(source.file, { highWaterMark: READ_CHUNK });
  async function* counted(): AsyncGenerator<Buffer> {
    for await (const chunk of input as AsyncIterable<Buffer>) {
      hash.update(chunk);
      bytes += chunk.length;
      yield chunk;
    }
  }
  try {
    await pipeline(counted(), fs.createWriteStream(part, { flags: 'wx' }));
    await fs.promises.rename(part, target);
  } catch (e) {
    await fs.promises.rm(part, { force: true });
    throw e;
  }
  return { digest: hash.digest('hex'), bytes };
}

/** Windows 의 장치 이름(CON, NUL 같은 것). 확장자가 붙어도 장치를 가리킨다. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/**
 * 코어가 폴더에 짓는 이름(3절 4번). 경로 글자와 Windows 금지 글자, 제어 글자를 _ 로 바꾸고, 앞뒤의 점과 빈칸을 떼고, 장치 이름이면 _ 를 앞에
 * 붙인다. 부르는 쪽(files.ts, concept.ts 의 safeFileName)이 이미 고친 이름이어도 한 번 더 본다.
 */
export function folderSafeName(name: string): string {
  let n = name.normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  if (!n) n = 'file';
  return RESERVED_NAME.test(n) ? `_${n}` : n;
}

/**
 * dir 안에 쓸 이름(3절 4번, 5절 6번). 그 이름의 파일이 없으면 그 이름이다. 있으면 keep(그 파일의 실제 경로)이 참일 때 그 이름을 다시 쓰고
 * (exists: true), 아니면 " (2)", " (3)" 을 붙인 이름을 차례로 본다. 대소문자만 다른 이름은 같은 이름으로 본다. renamed 는 번호를 붙였는지다.
 */
export async function freeName(dir: string, wanted: string, keep: (file: string) => Promise<boolean>): Promise<{ name: string; exists: boolean; renamed: boolean }> {
  const taken = new Map((await fs.promises.readdir(dir)).map((n) => [n.toLowerCase(), n]));
  const name = folderSafeName(wanted);
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; n < 10_000; n += 1) {
    const candidate = n === 1 ? name : `${base} (${n})${ext}`;
    const have = taken.get(candidate.toLowerCase());
    if (!have) return { name: candidate, exists: false, renamed: n > 1 };
    if (await keep(path.join(dir, have))) return { name: have, exists: true, renamed: n > 1 };
  }
  throw new AicError('RESOURCE_LIMIT', `Could not find a free name for ${name} in the work folder`);
}

/** 파일을 한 번 흘려 읽어 sha256 을 낸다. */
async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: READ_CHUNK })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * 폴더의 파일을 흘려 읽으며 sha256 을 구하고, 다 읽었을 때 digest 와 다르면 오류로 끝나는 흐름(work-folder.md 10절 1번). 내보내기가 견준 뒤 읽는
 * 사이에 바뀐 파일을 묶음에 넣지 않게 한다. rel 은 알릴 때 쓰는 폴더 안의 경로다.
 */
export function verifiedStream(file: string, digest: string, rel: string): Readable {
  async function* read(): AsyncGenerator<Buffer> {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file, { highWaterMark: READ_CHUNK })) {
      hash.update(chunk as Buffer);
      yield chunk as Buffer;
    }
    if (hash.digest('hex') !== digest) {
      throw new AicError('INVALID_STATE', `${rel} in the work folder changed while it was being exported, so the bundle was not made. Export again`, 'folder_file_changed', undefined, { path: rel });
    }
  }
  return Readable.from(read());
}

// ---- 작업 폴더 ----

/** 기록된 파일과 폴더가 어긋난 모양(5절 1번). changed 는 digest 가 다르고 missing 은 없다. */
export type FolderFileState = 'changed' | 'missing';

/**
 * 지켜보는 파일의 종류. file 은 작업의 파일(file-3), output 은 폴더에만 둔 결과 파일(out2), copy 는 DB 의 결과물을 폴더에 쓴 사본(id 는 그 결과물의
 * id, work-folder.md 15절 4번, 5번)이다.
 */
export type WatchedKind = 'file' | 'output' | 'copy';

/** 지켜보는 파일 하나. */
export interface WatchedFile {
  kind: WatchedKind;
  id: string;
  fileName: string;
  path: string;
  digest: string;
  bytes: number;
  commit: string | null;
}

/** 어긋난 파일 하나. 화면 위쪽 띠와 AI 의 거절이 같은 사실을 쓴다(5절 2번). */
export interface FolderMismatch {
  kind: WatchedKind;
  id: string;
  fileName: string;
  path: string;
  state: FolderFileState;
  /** 그 파일을 기록할 때의 git 커밋 id. 사람이 git 으로 꺼낼 수 있게 알린다(5절 4번). */
  commit: string | null;
}

/** 견준 결과. ok 면 file 이 폴더 안의 실제 경로다. */
export type CheckResult = { state: 'ok'; file: string } | { state: FolderFileState };

export interface WorkFoldersOptions {
  /** 코어의 data 폴더. 기본 폴더가 그 안의 works/ 에 놓인다. */
  data: string;
  /** 이 컴퓨터의 id(computerId). */
  computer: string;
  /** 작업이 있는 저장소의 이름. 표시 파일에 적는다. 모르면 Default 다. */
  storageName?: (documentId: string) => string | undefined;
  /** 시험이 기다림을 줄인다. */
  settleMs?: number;
  settleMaxMs?: number;
}

/** 작업 폴더를 정하거나 바꾼 일 하나(WorkFolders.folderChanges). folder 는 이 컴퓨터의 경로, by 는 정한 참여자, seq 는 코어 안의 차례다. */
export interface FolderChange {
  seq: number;
  folder: string;
  by: string;
  /** 사람이 창을 닫아 기본 폴더로 정했다(12절 32번). */
  defaulted: boolean;
}

/** 폴더를 정한 결과(6절 3번). */
export interface PlacedFolder {
  folder: string;
  /** 없던 폴더를 만들었다. */
  created: boolean;
  /** 표시 파일을 새로 썼다. */
  marker: boolean;
  /** 폴더를 정한 작업. 보관 작업에 정하면 그 원래 작업이다(보관 작업은 원래 작업의 폴더를 쓴다, work-folder.md 12절). */
  owner: string;
}

/**
 * 작업 폴더를 다루는 것. 코어에 하나이고(engine.workFolders), 지켜본 파일의 크기, 수정 시각, digest 와 지금 알고 있는 어긋남을 메모리에 둔다.
 * 코어를 다시 켜면 처음 읽을 때 digest 를 다시 구한다.
 */
export class WorkFolders {
  readonly data: string;
  readonly computer: string;
  settleMs: number;
  settleMaxMs: number;
  private readonly storageName: (documentId: string) => string | undefined;
  /** 파일마다 마지막으로 본 크기, 수정 시각, digest. 열쇠는 실제 경로다. */
  private readonly seen = new Map<string, { size: number; mtimeMs: number; digest: string }>();
  /** 작업마다 지금 알고 있는 어긋남. 열쇠는 file:<id> 나 output:<id> 다. */
  private readonly known = new Map<string, Map<string, FolderMismatch>>();
  /** 작업마다 그 폴더의 주인인 작업(보관 작업이면 원래 작업). 작업의 archive_of 는 만들 때 적고 바꾸지 않으므로 한 번 읽으면 기억한다. */
  private readonly owners = new Map<string, string>();
  /**
   * 코어가 AI 를 위해 기본 폴더로 정했고 사람이 아직 고르지 않은 작업(폴더의 주인, work-folder.md 12절 32번). 화면은 이 작업을 열 때 작업 폴더 창을
   * 한 번 연다. 메모리에만 둔다. 코어를 다시 켜면 잊고, 사람은 그 뒤에도 폴더를 바꿀 수 있다.
   */
  private readonly unchosen = new Set<string>();
  /**
   * 보관 작업의 화면마다 그 화면의 폴더 이름에 쓸 인스턴스 id(screenFolders). 원래 작업에서 옮겨 온 화면은 원래 작업의 인스턴스 id 이고, 보관 작업에서
   * 새로 더한 화면은 archive-<인스턴스 id> 다. 인스턴스가 생길 때 정해지고 바뀌지 않으므로 기억한다. 열쇠는 작업이다.
   */
  private readonly archiveScreens = new Map<string, Map<RecordId, string>>();
  /**
   * 폴더의 주인마다 작업 폴더를 마지막으로 정하거나 바꾼 일(work-folder.md 12절 34번, rawdev 2026-12-03 "폴더에 대한 설정이 ai에게 잘 전달되게 해줘").
   * 다른 참여자(AI)는 read_changes 에서 한 번 읽는다. 경로는 사람의 폴더 이름이 들어 있어 history 나 notices 표에 남기지 않고(4절 4번) 메모리에만 둔다.
   * 코어를 다시 켜면 잊는다. 그때도 describe_document 의 work_folder 와 screen_folder 는 지금 경로다.
   */
  private readonly folderChanges = new Map<string, FolderChange>();
  /** 참여자가 마지막으로 읽은 폴더 바꾸기의 차례. 열쇠는 `<작업>\u0000<참여자>` 다. */
  private readonly folderChangeSeen = new Map<string, number>();
  private folderChangeSeq = 0;

  constructor(
    private readonly engine: Engine,
    opts: WorkFoldersOptions,
  ) {
    this.data = path.resolve(opts.data);
    this.computer = opts.computer;
    this.storageName = opts.storageName ?? (() => undefined);
    this.settleMs = opts.settleMs ?? SETTLE_MS;
    this.settleMaxMs = opts.settleMaxMs ?? SETTLE_MAX_MS;
  }

  /**
   * 그 작업의 폴더의 주인인 작업(work-folder.md 12절, rawdev 2026-12-03 2단계 지시). 보관 작업(documents.archive_of)은 제 폴더가 없고 원래 작업의
   * 폴더를 그 작업의 일부로 쓴다. 보통의 작업은 자기 자신이다. 없는 작업이면 그 id 그대로다. 저장 작업 밖에서 부른다.
   */
  async ownerOf(documentId: string): Promise<string> {
    const known = this.owners.get(documentId);
    if (known) return known;
    const doc = await this.engine.storage.transaction(documentId, (tx) => tx.document(), { readOnly: true }).catch(() => null);
    if (!doc) return documentId;
    const owner = doc.archiveOf ?? documentId;
    this.owners.set(documentId, owner);
    return owner;
  }

  /** 기본 폴더(6절 1번). 작업 id 의 경로 글자와 Windows 금지 글자를 바꾼 이름이다. 보관 작업에는 defaultFolderOf 를 쓴다. */
  defaultFolder(documentId: string): string {
    const name = documentId.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '') || 'work';
    return path.join(this.data, WORKS_DIR, name);
  }

  /**
   * 영구 삭제한 작업의 메모리(폴더의 주인, 기본 폴더로 정한 표시, 보관 작업의 화면 폴더 이름, 폴더 바꾸기와 어긋남)를 지운다(Engine.forgetWork).
   * 폴더와 그 파일은 지우지 않는다(rawdev 2026-12-11 "작업 폴더의 파일은 영구 삭제에서도 지우지 않는다").
   */
  forgetWork(documentId: string): void {
    this.owners.delete(documentId);
    this.unchosen.delete(documentId);
    this.archiveScreens.delete(documentId);
    this.folderChanges.delete(documentId);
    this.known.delete(documentId);
    for (const key of [...this.folderChangeSeen.keys()]) if (key.startsWith(`${documentId}\u0000`)) this.folderChangeSeen.delete(key);
  }

  /** 그 작업이 쓸 기본 폴더. 보관 작업이면 원래 작업의 기본 폴더다. */
  async defaultFolderOf(documentId: string): Promise<string> {
    return this.defaultFolder(await this.ownerOf(documentId));
  }

  /** 이 컴퓨터에 정한 그 작업 자신의 폴더(저장 작업 안). 없으면 null 이다. 보관 작업의 폴더는 folderOf 로 읽는다. */
  async folderIn(tx: DocTx): Promise<string | null> {
    return (await tx.workFolder(this.computer))?.path ?? null;
  }

  /**
   * 이 컴퓨터에 정한 그 작업의 폴더. 없으면 null 이다. 보관 작업이면 원래 작업의 폴더다(보관 작업 자신의 줄은 쓰지 않는다). 원래 작업의 저장소를
   * 열지 못했으면 null 이다.
   */
  async folderOf(documentId: string): Promise<string | null> {
    const owner = await this.ownerOf(documentId);
    const read = this.engine.storage.transaction(owner, (tx) => this.folderIn(tx), { readOnly: true });
    return owner === documentId ? read : read.catch(() => null);
  }

  /** 정한 폴더의 실제 경로. 폴더가 이 컴퓨터에 없으면(지웠거나, 빼 둔 드라이브) folder_missing 으로 던진다. */
  async realFolder(folder: string): Promise<string> {
    try {
      const real = await fs.promises.realpath(folder);
      if ((await fs.promises.stat(real)).isDirectory()) return real;
    } catch {
      // 아래에서 거절한다
    }
    throw new AicError('INVALID_STATE', `The work folder ${folder} is not on this computer (it was moved or deleted, or its drive is not connected). Set the work folder again, or put the folder back`, 'folder_missing', undefined, { folder });
  }

  /**
   * 폴더 안의 상대 경로를 이 컴퓨터의 절대 경로로(AI 의 save_output 과 add_file 답의 full_path, work-folder.md 12절 26번). 이 컴퓨터에 정한 폴더(보관
   * 작업이면 원래 작업의 폴더)의 실제 경로에 잇는다. 폴더가 정해지지 않았거나 이 컴퓨터에 없으면 null 이다. 코어가 방금 쓰거나 넣은 경로에만 쓴다.
   */
  async fullPath(documentId: string, rel: string): Promise<string | null> {
    const set = await this.folderOf(documentId).catch(() => null);
    if (!set) return null;
    const folder = await this.realFolder(set).catch(() => null);
    return folder ? path.join(folder, ...rel.split('/')) : null;
  }

  /**
   * 그 작업의 화면들의 폴더(폴더 안의 상대 경로 aic-screens/<플러그인 id>/<인스턴스 id>, work-folder.md 12절 33번, rawdev 2026-12-03 "화면마다", "그
   * 화면의 모든 파일"). 지운 화면과 옮긴 화면도 있다(그 화면의 결과물을 폴더에 저장할 수 있다). 외부 연결 화면은 파일을 쓰지 않으므로 없다. id 를
   * 경로로 쓸 수 없는 화면은 folders 에 없고 unsafe 에 그 거절이 있다. 폴더를 만들지 않는다(처음 쓸 때 만든다, 2절 11번).
   * 보관 작업은 원래 작업의 폴더를 쓴다(12절 24번). 원래 작업에서 옮겨 온 화면은 원래 작업에서의 인스턴스 id 로 짓는다. 옮기기 전과 같은 폴더라 옛
   * 파일과 새 파일이 한 폴더에 있고, 원래 작업의 인스턴스 id 는 다시 쓰이지 않으므로 다른 화면과 겹치지 않는다. 보관 작업에서 새로 더한 화면은
   * archive-<인스턴스 id> 로 짓는다. 원래 작업의 인스턴스 id(p 와 번호)와 겹치지 않게 하려는 것이다. 저장 작업 밖에서 부른다.
   */
  async screenFolders(documentId: string): Promise<{ folders: Map<RecordId, string>; unsafe: Map<RecordId, AicError> }> {
    const read = await this.engine.storage.transaction(
      documentId,
      async (tx) => {
        const instances = (await tx.commonRecordsOfType('instance')).filter((r) => r.owner === null);
        const archive = Boolean((await tx.document())?.archiveOf);
        let names = archive ? this.archiveScreens.get(documentId) : undefined;
        if (archive && (!names || instances.some((r) => !names!.has(r.id)))) {
          // 옮겨 온 화면은 보관 작업의 archiveIn revision 에 옛 id 와 새 id 의 짝이 있다(archive.ts 의 putArchive)
          const from = new Map<RecordId, string>();
          for (const r of await tx.revisionsOf(COMMON)) {
            const moved = (r.cause as { archiveIn?: { instances?: Record<string, unknown> } } | null)?.archiveIn?.instances;
            if (r.kind !== 'instance' || !moved || typeof moved !== 'object') continue;
            for (const [was, now] of Object.entries(moved)) if (typeof now === 'string') from.set(now, was);
          }
          names = new Map(instances.map((r) => [r.id, from.get(r.id) ?? `archive-${r.id}`]));
          this.archiveScreens.set(documentId, names);
        }
        return { instances, names: names ?? null };
      },
      { readOnly: true },
    );
    const folders = new Map<RecordId, string>();
    const unsafe = new Map<RecordId, AicError>();
    for (const r of read.instances) {
      const pkg = (r.content as InstanceContent).package;
      if (pkg === LINK_PACKAGE) continue;
      try {
        folders.set(r.id, screenFolderPath(pkg, read.names?.get(r.id) ?? r.id));
      } catch (e) {
        if (!(e instanceof AicError)) throw e;
        unsafe.set(r.id, e);
      }
    }
    return { folders, unsafe };
  }

  /**
   * 화면 하나의 폴더(screenFolders). 없는 인스턴스와 외부 연결 화면이면 null 이고, 부르는 쪽은 화면에 묶이지 않은 곳(aic-files/, aic-outputs/)에
   * 쓴다. id 를 경로로 쓸 수 없으면 folder_path_unsafe 로 던진다. 저장 작업 밖에서 부른다.
   */
  async screenFolder(documentId: string, instance: RecordId | null | undefined): Promise<string | null> {
    if (!instance) return null;
    const { folders, unsafe } = await this.screenFolders(documentId);
    const refused = unsafe.get(instance);
    if (refused) throw refused;
    return folders.get(instance) ?? null;
  }

  /** 그 작업의 표시 파일 내용. */
  private async markerFor(documentId: string): Promise<WorkMarker> {
    const doc = await this.engine.storage.transaction(documentId, (tx) => tx.document(), { readOnly: true });
    return { format: MARKER_FORMAT, storage: this.storageName(documentId) ?? 'Default', work: documentId, name: doc?.title ?? documentId };
  }

  /** 표시 파일을 쓴다(임시 이름에 쓴 뒤 이름을 바꾼다). */
  private async writeMarker(folder: string, documentId: string): Promise<void> {
    const marker = await this.markerFor(documentId);
    await writeAtomic(path.join(folder, MARKER_FILE), Buffer.from(`${JSON.stringify(marker, null, 2)}\n`, 'utf8'));
  }

  /**
   * 폴더에 파일을 써야 할 때 부른다(2절 11번, rawdev 2026-12-03 "작업 폴더가 꼭 필수 인것은 아니지? 결과 파일이 안나온 상태일 수도 있어"). 이
   * 컴퓨터에 정한 폴더가 있으면 그 실제 경로이고, 없으면 기본 폴더를 만들어 표시 파일을 쓰고 정한다. 정한 폴더가 이 컴퓨터에 없으면 만들지 않고
   * 거절한다(빼 둔 드라이브일 수 있다).
   */
  async ensure(documentId: string): Promise<string> {
    // 보관 작업은 원래 작업의 폴더에 쓴다. 원래 작업의 폴더가 없으면 원래 작업의 기본 폴더를 만든다(work-folder.md 12절)
    const owner = await this.ownerOf(documentId);
    const set = await this.folderOf(owner);
    if (set) return this.realFolder(set);
    const dir = this.defaultFolder(owner);
    await fs.promises.mkdir(dir, { recursive: true });
    if (readMarker(dir) === null) await this.writeMarker(dir, owner);
    const now = new Date().toISOString();
    // 그 사이 다른 요청이 폴더를 정했으면 그것을 쓴다
    const chosen = await this.engine.storage.transaction(owner, async (tx) => {
      const again = await this.folderIn(tx);
      if (again) return again;
      await tx.setWorkFolder(this.computer, dir, now);
      return dir;
    });
    return this.realFolder(chosen);
  }

  /**
   * 그 작업에서 작업 폴더가 꼭 있어야 하는 플러그인(work-folder.md 12절 32번, rawdev 2026-12-03 "필요한 플러그인만"). manifest 의 workFolder 가
   * "required" 인 플러그인 가운데 그 작업에 화면이 있는 것(지우지 않았고 보관 작업으로 옮기지 않은 인스턴스)의 패키지 id 이고, 없으면 빈 목록이다.
   * 저장 작업 안에서 부른다.
   */
  async requiredIn(tx: DocTx): Promise<string[]> {
    const found = new Set<string>();
    for (const r of await tx.commonRecordsOfType('instance')) {
      const c = r.content as InstanceContent;
      if (r.owner !== null || !c.active || c.movedTo) continue;
      if (this.engine.loadedPlugin(c.package)?.manifest.workFolder === WORK_FOLDER_REQUIRED) found.add(c.package);
    }
    return [...found].sort();
  }

  /** requiredIn 을 저장 작업 밖에서 읽는다. 없는 작업이면 빈 목록이다. */
  async requiredBy(documentId: string): Promise<string[]> {
    return this.engine.storage.transaction(documentId, (tx) => this.requiredIn(tx), { readOnly: true }).catch(() => []);
  }

  /**
   * 작업 폴더가 꼭 있어야 하는 작업이면 이 컴퓨터에 폴더를 둔다(work-folder.md 12절 32번). 정한 폴더가 있으면 그 경로다(이 컴퓨터에 없어도 만들지
   * 않는다). 없으면 처음 파일을 쓸 때처럼 기본 폴더를 만들어 정한다(ensure). forAi 는 AI 가 늘 실제 경로를 받게 하려고 정하는 것(작업 시작,
   * describe_document, add_instance)이다. 그때는 사람이 아직 고르지 않았다고 적어 두어, 화면이 그 작업을 열 때 작업 폴더 창을 한 번 연다.
   * 꼭 있어야 하는 작업이 아니면 아무것도 하지 않고 folder 가 null 이다. 보관 작업은 원래 작업의 폴더다. folder 는 work_folders 에 적힌 경로다.
   */
  async ensureRequired(documentId: string, forAi: boolean): Promise<{ required: string[]; folder: string | null; created: boolean }> {
    const required = await this.requiredBy(documentId);
    if (required.length === 0) return { required, folder: null, created: false };
    const set = await this.folderOf(documentId);
    if (set) return { required, folder: set, created: false };
    const owner = await this.ownerOf(documentId);
    const real = await this.ensure(documentId);
    const folder = (await this.folderOf(documentId)) ?? real;
    // 그 사이 사람이 다른 폴더를 정했으면 코어가 정한 것이 아니다
    const created = folder === this.defaultFolder(owner);
    if (created && forAi) this.unchosen.add(owner);
    this.engine.onNotice(documentId, 'file', 'folder');
    return { required, folder, created };
  }

  /**
   * 사람이 작업 폴더를 꼭 써야 하는 화면의 작업 폴더 창을 닫았다(work-folder.md 12절 32번, rawdev 2026-12-03 "기본 폴더로 정하기"). 이 컴퓨터에 정한
   * 폴더가 없으면 처음 파일을 쓸 때처럼 기본 폴더를 만들어 정하고, 있으면(AI 를 위해 코어가 정한 기본 폴더) 그대로 쓴다. 어느 쪽이든 사람이 고른
   * 것으로 적는다. 정한 폴더가 이 컴퓨터에 없으면 만들지 않는다. by 를 주면 새로 정했을 때 다른 참여자가 read_changes 에서 읽는다(12절 34번).
   */
  async chooseDefault(documentId: string, by?: string): Promise<{ folder: string; created: boolean; owner: string }> {
    const owner = await this.ownerOf(documentId);
    const set = await this.folderOf(documentId);
    if (!set) await this.ensure(documentId);
    const folder = (await this.folderOf(documentId)) ?? this.defaultFolder(owner);
    this.unchosen.delete(owner);
    if (!set) {
      if (by) this.noteFolderChange(owner, folder, by, true);
      this.engine.onNotice(documentId, 'file', 'folder');
    }
    return { folder, created: !set, owner };
  }

  /** 작업 폴더를 정하거나 바꾼 일을 적는다(folderChanges). owner 는 폴더의 주인인 작업이다. 다른 참여자가 read_changes 에서 읽는다. */
  private noteFolderChange(owner: string, folder: string, by: string, defaulted: boolean): void {
    this.folderChangeSeq += 1;
    this.folderChanges.set(owner, { seq: this.folderChangeSeq, folder, by, defaulted });
  }

  /**
   * 그 참여자가 아직 읽지 않은 작업 폴더 바꾸기(12절 34번). 자기가 한 것과 이미 읽은 것은 없다(null). 보관 작업은 원래 작업의 폴더의 것이다. 읽은
   * 것으로 적지는 않는다. 부르는 쪽이 답을 다 만든 뒤 folderChangeRead 로 적는다.
   */
  async folderChangeFor(documentId: string, participant: string): Promise<FolderChange | null> {
    const change = this.folderChanges.get(await this.ownerOf(documentId));
    if (!change || change.by === participant) return null;
    return (this.folderChangeSeen.get(`${documentId}\u0000${participant}`) ?? 0) >= change.seq ? null : change;
  }

  /** 그 참여자가 그 작업에서 폴더 바꾸기(seq 까지)를 읽었다. */
  folderChangeRead(documentId: string, participant: string, seq: number): void {
    const key = `${documentId}\u0000${participant}`;
    this.folderChangeSeen.set(key, Math.max(this.folderChangeSeen.get(key) ?? 0, seq));
  }

  /** 코어가 AI 를 위해 기본 폴더로 정했고 사람이 아직 고르지 않았는가(ensureRequired). 보관 작업은 원래 작업의 것이다. */
  async unchosenFor(documentId: string): Promise<boolean> {
    return this.unchosen.has(await this.ownerOf(documentId));
  }

  /**
   * 폴더 안의 상대 경로를 실제 경로로. 경로의 모양이 틀리거나 실제 경로가 폴더 밖이면(링크, 접합점) folder_path_unsafe 로 던진다. 파일이 없으면
   * null 이다. folder 는 폴더의 실제 경로다.
   */
  async resolve(folder: string, rel: string): Promise<string | null> {
    const problem = relativePathProblem(rel);
    if (problem) throw unsafePath(rel, problem);
    const abs = path.join(folder, ...rel.split('/'));
    let real: string;
    try {
      real = await fs.promises.realpath(abs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw e;
    }
    if (!isInside(folder, real)) throw unsafePath(rel, 'it leads outside the work folder (a link or a junction)');
    return real;
  }

  /**
   * 파일의 지금 digest 와 크기. 크기와 수정 시각이 지난번과 같으면 다시 구하지 않는다. 수정 시각이 settleMs 안이면 그만큼 그대로일 때까지
   * 기다린다(5절 7번). settleMaxMs 를 넘게 바뀌면 folder_file_busy 다. 없거나 보통 파일이 아니면 null 이다.
   */
  async digestOf(file: string): Promise<{ digest: string; bytes: number } | null> {
    const started = Date.now();
    for (;;) {
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(file);
      } catch {
        return null;
      }
      if (!st.isFile()) return null;
      const known = this.seen.get(file);
      if (known && known.size === st.size && known.mtimeMs === st.mtimeMs) return { digest: known.digest, bytes: known.size };
      const age = Date.now() - st.mtimeMs;
      if (age > -FUTURE_MTIME_SLACK_MS && age < this.settleMs) {
        if (Date.now() - started > this.settleMaxMs) throw busy(file);
        await sleep(Math.min(this.settleMs - age + 20, this.settleMs));
        continue;
      }
      const digest = await hashFile(file);
      const after = await fs.promises.stat(file).catch(() => null);
      // 구하는 사이 바뀌었으면 다시 기다린다
      if (!after || after.size !== st.size || after.mtimeMs !== st.mtimeMs) {
        if (Date.now() - started > this.settleMaxMs) throw busy(file);
        continue;
      }
      this.seen.set(file, { size: st.size, mtimeMs: st.mtimeMs, digest });
      return { digest, bytes: st.size };
    }
  }

  /**
   * 파일의 수정 시각이 settleMs 동안 그대로일 때까지 기다리고 그때의 stat 을 돌려준다(5절 7번). settleMaxMs 를 넘으면 folder_file_busy 다. 없으면
   * TARGET_NOT_FOUND 다.
   */
  async waitSettled(file: string): Promise<fs.Stats> {
    const started = Date.now();
    for (;;) {
      const st = await fs.promises.stat(file).catch(() => null);
      if (!st) throw new AicError('TARGET_NOT_FOUND', 'The file at the path does not exist', 'path_not_found');
      const age = Date.now() - st.mtimeMs;
      if (age <= -FUTURE_MTIME_SLACK_MS || age >= this.settleMs) return st;
      if (Date.now() - started > this.settleMaxMs) throw busy(file);
      await sleep(Math.min(this.settleMs - age + 20, this.settleMs));
    }
  }

  /** 코어가 쓴 파일의 크기, 수정 시각, digest 를 적어 둔다. 다음에 읽을 때 digest 를 다시 구하지 않는다. */
  async remember(file: string, digest: string): Promise<void> {
    const st = await fs.promises.stat(file).catch(() => null);
    if (st) this.seen.set(file, { size: st.size, mtimeMs: st.mtimeMs, digest });
  }

  /**
   * 기록된 파일 하나를 폴더에서 견준다(5절 1번). folder 는 폴더의 실제 경로다. 결과대로 지금 알고 있는 어긋남을 고치고, 바뀌었으면 화면에
   * 알린다(file 알림). 경로가 폴더 밖이면 던진다.
   */
  async check(documentId: string, folder: string, w: WatchedFile, watch = true): Promise<CheckResult> {
    const file = await this.resolve(folder, w.path);
    const now = file ? await this.digestOf(file) : null;
    const result: CheckResult = !file || !now ? { state: 'missing' } : now.digest === w.digest ? { state: 'ok', file } : { state: 'changed' };
    if (watch) this.note(documentId, w, result.state === 'ok' ? null : result.state);
    return result;
  }

  /**
   * 기록된 파일의 원본을 읽을 곳(5절 2번). 이 컴퓨터에 폴더가 없으면 folder_not_set, 폴더가 없으면 folder_missing, 어긋났으면 그 까닭으로 던지고
   * 화면에 알린다. 그 파일이 필요한 일만 멈춘다.
   */
  async original(documentId: string, w: WatchedFile): Promise<{ file: string; bytes: number }> {
    const set = await this.folderOf(documentId);
    if (!set) throw notSet(documentId, w);
    const folder = await this.realFolder(set);
    const r = await this.check(documentId, folder, w);
    if (r.state !== 'ok') throw mismatchError({ ...w, state: r.state });
    return { file: r.file, bytes: w.bytes };
  }

  /** 지금 알고 있는 어긋남을 고친다. state 가 null 이면 맞으므로 지운다. 바뀌었으면 화면에 알린다. */
  note(documentId: string, w: Pick<WatchedFile, 'kind' | 'id' | 'fileName' | 'path' | 'commit'>, state: FolderFileState | null): void {
    const key = `${w.kind}:${w.id}`;
    const list = this.known.get(documentId) ?? new Map<string, FolderMismatch>();
    const before = list.get(key);
    if (state === null) {
      if (!before) return;
      list.delete(key);
    } else {
      if (before && before.state === state && before.path === w.path) return;
      list.set(key, { kind: w.kind, id: w.id, fileName: w.fileName, path: w.path, state, commit: w.commit });
    }
    if (list.size) this.known.set(documentId, list);
    else this.known.delete(documentId);
    this.engine.onNotice(documentId, 'file', key);
  }

  /** 지금 알고 있는 그 작업의 어긋남(알아본 차례). */
  mismatches(documentId: string): FolderMismatch[] {
    return [...(this.known.get(documentId)?.values() ?? [])];
  }

  /** 그 작업의 어긋남을 모두 잊는다(폴더를 다시 정할 때). 알리지 않는다. */
  forgetAll(documentId: string): void {
    this.known.delete(documentId);
  }

  /**
   * 폴더의 sub(aic-files, aic-outputs, 화면의 폴더 aic-screens/<플러그인 id>/<인스턴스 id> 같은 / 로 나눈 상대 경로) 안에 쓸 곳을 만든다. 처음 쓸
   * 때 만든다(2절 11번). 폴더가 그 안에 실제로 있어야 한다(링크로 바깥을 가리키는 aic-files 는 거절한다). 그 폴더의 실제 경로다.
   */
  async place(folder: string, sub: string): Promise<string> {
    const problem = relativePathProblem(sub);
    if (problem) throw unsafePath(sub, problem);
    const dir = path.join(folder, ...sub.split('/'));
    await fs.promises.mkdir(dir, { recursive: true });
    const real = await fs.promises.realpath(dir);
    if (!samePlace(real, dir) && !isInside(folder, real)) throw unsafePath(sub, 'it leads outside the work folder (a link or a junction)');
    return real;
  }

  /**
   * 폴더를 정한다(6절 2번에서 4번). given 은 이 컴퓨터의 절대 경로다. 없으면 만든다. 거절하는 폴더: 이 컴퓨터의 경로가 아님(UNC), 폴더가 아닌
   * 파일, 드라이브 맨 위나 사용자 폴더와 그 위(너무 넓음), data 폴더를 품거나 data 폴더 안(기본 폴더가 놓이는 works/ 는 빼고), 다른 작업의 폴더와
   * 같거나 그 안이거나 그것을 품음, 표시 파일이 이 코어의 다른 작업을 가리킴. 파일은 옮기지 않는다. 표시 파일을 쓰고 work_folders 에 적는다.
   * by(정한 참여자)를 주면 폴더가 바뀌었을 때 다른 참여자가 read_changes 에서 읽는다(12절 34번).
   */
  async setFolder(documentId: string, given: unknown, by?: string): Promise<PlacedFolder> {
    // 보관 작업은 제 폴더가 없다. 보관 작업에 정하면 원래 작업의 폴더를 정한다(work-folder.md 12절)
    const owner = await this.ownerOf(documentId);
    const problem = localPathProblem(given);
    if (problem) throw new AicError('INVALID_INPUT', `The work folder must be the absolute path of a folder on this computer (${problem.message})`, problem.reason);
    const wanted = await realOrPlanned(given as string);
    const refuse = (reason: string, message: string) => new AicError('INVALID_INPUT', `The folder ${wanted} cannot be the work folder: ${message}`, reason, undefined, { folder: wanted });
    let exists = false;
    try {
      const st = await fs.promises.stat(wanted);
      if (!st.isDirectory()) throw refuse('folder_not_directory', 'it is a file, not a folder');
      exists = true;
    } catch (e) {
      if (e instanceof AicError) throw e;
    }
    // 너무 넓은 폴더: 드라이브 맨 위, 사용자 폴더, 그리고 사용자 폴더를 품은 폴더
    const home = await realOrPlanned(os.homedir());
    if (path.parse(wanted).root === wanted || samePlace(path.parse(wanted).root, wanted)) throw refuse('folder_too_broad', 'it is the top of a drive. Choose a folder for this work only');
    if (samePlace(wanted, home) || isInside(wanted, home)) throw refuse('folder_too_broad', 'it is your user folder or a folder above it. Choose a folder for this work only');
    // data 폴더(AIC DB 가 있다)를 품거나 그 안이면 거절한다. AIC DB 가 작업 폴더에 들어가 git 에 실리지 않게 하려는 것이다(6절 4번)
    const data = await realOrPlanned(this.data);
    if (samePlace(wanted, data) || isInside(wanted, data)) throw refuse('folder_has_data', 'it holds the AIC data folder, where the AIC database is. Keep the database out of the work folder');
    if (isInside(data, wanted) && !isInside(path.join(data, WORKS_DIR), wanted)) throw refuse('folder_in_data', 'it is inside the AIC data folder');
    // 다른 작업의 폴더와 겹치면 거절한다(2절 7번 "한폴더 여러작업도 막자"). 보관 작업은 원래 작업의 폴더를 쓰므로 보지 않는다. 작업과 그 보관 작업
    // 사이에는 이 거절이 없고, 다른 작업의 보관 작업은 그 원래 작업으로 견준다(work-folder.md 12절). 휴지통의 작업도 폴더를 쥐고 있으므로(되살리면
    // 그 폴더를 다시 쓴다) 함께 본다. 영구 삭제한 작업은 폴더의 줄이 없어 보지 않는다
    const docs = [...(await this.engine.storage.listDocuments()), ...(await this.engine.storage.trashedDocuments())];
    for (const d of docs) {
      if (d.id === owner || d.archiveOf) continue;
      const other = await this.engine.storage.transaction(d.id, (tx) => this.folderIn(tx), { readOnly: true }).catch(() => null);
      if (!other) continue;
      const real = await realOrPlanned(other);
      if (samePlace(real, wanted) || isInside(real, wanted) || isInside(wanted, real)) {
        throw refuse('folder_nested', `it is, holds or is inside the work folder of another work, "${d.title}" (${d.id}). One folder holds one work`);
      }
    }
    // 표시 파일이 이 코어의 다른 작업을 가리키면 거절한다. 모르는 작업(다른 컴퓨터, 지운 작업)의 것이면 새로 쓴다
    if (exists) {
      const marker = readMarker(wanted);
      if (marker && marker !== 'unreadable' && marker.work !== owner) {
        const other = docs.find((d) => d.id === marker.work);
        // 이 작업의 보관 작업이 적힌 표시 파일은 같은 작업의 것으로 본다
        if (other && (other.archiveOf ?? other.id) !== owner) {
          throw refuse(
            'folder_other_work',
            `its ${MARKER_FILE} says it is the folder of another work, "${other.title}" (${other.id}). One folder holds one work. If that is a mistake, delete ${MARKER_FILE} in the folder and set it again`,
          );
        }
      }
    }
    if (!exists) await fs.promises.mkdir(wanted, { recursive: true });
    const folder = await fs.promises.realpath(wanted);
    const before = readMarker(folder);
    const marker = before === null || before === 'unreadable' || before.work !== owner;
    if (marker) await this.writeMarker(folder, owner);
    const now = new Date().toISOString();
    const previous = await this.engine.storage.transaction(owner, async (tx) => {
      const was = await this.folderIn(tx);
      await tx.setWorkFolder(this.computer, folder, now);
      return was;
    });
    // 사람이나 AI(사람이 시킬 때)가 고른 폴더다. 코어가 정한 기본 폴더의 표시를 지운다(12절 32번)
    this.unchosen.delete(owner);
    // 바뀌었으면 다른 참여자에게 알린다. 화면의 폴더도 이 폴더 안으로 함께 바뀐다(12절 34번)
    if (by && !(previous && samePlace(previous, folder))) this.noteFolderChange(owner, folder, by, false);
    return { folder, created: !exists, marker, owner };
  }

  /**
   * 가져오는 묶음의 folder/ 를 풀 빈 임시 폴더(<data 폴더>/works/.aic-import-<무작위>/, work-folder.md 10절 2번). 기본 폴더와 같은 곳에 두어, 가져오기가
   * 끝나면 placeImported 가 이름 바꾸기 하나로 옮긴다. 가져오기가 실패하면 discardStaged 가 지운다.
   */
  async stageImport(): Promise<string> {
    const dir = path.join(this.data, WORKS_DIR, `.aic-import-${randomBytes(6).toString('hex')}`);
    await fs.promises.mkdir(dir, { recursive: true });
    return dir;
  }

  /** stageImport 의 임시 폴더를 지운다. */
  async discardStaged(staged: string): Promise<void> {
    await fs.promises.rm(staged, { recursive: true, force: true });
  }

  /**
   * 가져온 작업의 폴더 파일을 푼 임시 폴더를 그 작업의 기본 폴더(<data 폴더>/works/<작업 id>/)로 옮기고 그 작업의 폴더로 정한다(work-folder.md 10절
   * 2번). 기본 폴더가 이미 있고 비어 있지 않으면(지운 저장소에서 같은 id 의 작업이 쓰던 것 같은) 덮어쓰지 않고 " (2)", " (3)" 을 붙인 이름으로 옮긴다.
   * 폴더를 정하는 거절은 setFolder 와 같다.
   */
  async placeImported(documentId: string, staged: string): Promise<PlacedFolder> {
    const base = this.defaultFolder(documentId);
    let target = base;
    for (let n = 2; ; n += 1) {
      const inside = await fs.promises.readdir(target).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ['?']));
      if (inside === null) break;
      if (inside.length === 0) {
        // 빈 폴더는 지우고 그 자리로 옮긴다(Windows 는 있는 폴더 이름으로 바꾸지 못한다)
        await fs.promises.rmdir(target);
        break;
      }
      if (n > 1000) throw new AicError('RESOURCE_LIMIT', `Could not find a free folder next to ${base} for the imported work folder`);
      target = `${base} (${n})`;
    }
    await fs.promises.rename(staged, target);
    return this.setFolder(documentId, target);
  }
}

function unsafePath(rel: string, why: string): AicError {
  return new AicError('INVALID_INPUT', `The path ${rel} in the work folder is not used because ${why}`, 'folder_path_unsafe', undefined, { path: rel });
}

function busy(file: string): AicError {
  return new AicError('INVALID_STATE', `${path.basename(file)} in the work folder keeps changing (another program may be writing it). Try again when it is done`, 'folder_file_busy');
}

/** 이 컴퓨터에 폴더가 정해지지 않은 작업의 폴더 파일(6절 5번). */
function notSet(documentId: string, w: WatchedFile): AicError {
  return new AicError(
    'INVALID_STATE',
    `${w.id} (${w.path}) is a file in the work folder, but no work folder is set for work ${documentId} on this computer, so it was not read. The person sets the folder on the AIC screen or with aic folder. The record, memos and reduced forms still work`,
    'folder_not_set',
    undefined,
    { kind: w.kind, file: w.id, path: w.path },
  );
}

/**
 * 어긋난 파일의 거절(5절 2번). AI 의 답과 화면이 같은 글을 본다. 어떻게 할지는 사람이 화면에서 고른다(사람의 키로만 받는다). 그 파일이 필요한
 * 일만 멈추고 기록과 다른 일은 그대로다.
 */
export function mismatchError(m: FolderMismatch): AicError {
  const what = `${m.kind === 'file' ? 'File' : m.kind === 'copy' ? 'The copy of output' : 'Output'} ${m.id} (${m.path})`;
  const body =
    m.state === 'missing'
      ? `${what} is missing from the work folder, so this was not done`
      : `${what} in the work folder was changed outside AIC and no longer matches the record, so this was not done`;
  // 폴더에만 있는 큰 파일은 AIC 가 되살리지 못하므로 사람에게 되살려 달라고 한다(work-folder.md 15절 6번)
  const choose =
    m.kind === 'copy'
      ? 'The original is in AIC, so the person can write the copy again from AIC on the AIC screen, or leave it'
      : m.kind === 'file'
        ? "The person chooses on the AIC screen what to do (accept the folder's content, or put the file back; AIC cannot bring back a file that lives only in the work folder, so ask the person to restore it)"
        : "The person chooses on the AIC screen what to do (accept the folder's content, put the file back, or make it again)";
  return new AicError(
    'INVALID_STATE',
    `${body}. ${choose}${m.commit ? `. It was recorded at git commit ${m.commit}` : ''}. Other work is not affected`,
    m.state === 'missing' ? 'folder_file_missing' : 'folder_file_changed',
    undefined,
    { kind: m.kind, file: m.id, path: m.path, state: m.state, ...(m.commit ? { commit: m.commit } : {}) },
  );
}
