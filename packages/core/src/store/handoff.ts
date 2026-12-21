// 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md, rawdev 2026-12-21 "작업 동기화 기능 추가하자"). 같은 서버 DB 를 쓰는 두 컴퓨터는 작업 내용을 DB
// 로 함께 쓰지만, 작업 폴더의 파일(동영상 같은 것)은 DB 로 오가지 않는다. 이 묶음은 같은 사람이 다른 컴퓨터에서 같은 작업을 이어 하려고 작업 폴더
// 전체와 비밀번호를 뺀 저장소 정보를 zip 하나에 담는다. 남에게 사본을 건네는 작업 묶음(bundle.ts, transfer.ts 의 exportWorkBundle)과 따로 둔다.
//
// 묶음: handoff.json(형식 버전, 저장소 안의 작업 id, 작업 이름, 저장소 정보, 파일마다 경로와 크기와 sha256), folder/<폴더 안의 경로>(작업 폴더 전체에서
// 비밀 파일, . 으로 시작하는 폴더, 링크와 정션, aic-replaced/ 를 뺀 것), work.sqlite 와 originals/(작업이 SQLite 저장소에 있을 때만), README.txt.
// handoff.json 은 마지막 항목이다. 파일의 sha256 은 묶음에 쓰면서 구하므로 큰 파일을 두 번 읽지 않는다.
//
// 가져오기는 묶음을 믿지 않는 입력으로 본다(7절). handoff.json 의 목록에 있는 항목만 받고, 목록에 없는 항목이 있거나 목록의 항목이 없으면 묶음 전체를
// 거절한다. 경로의 모양은 작업 묶음의 folder/ 규칙(transfer.ts 의 folderPlan)과 같고, 받는 컴퓨터의 비밀 파일 규칙에 걸리는 이름도 거절한다. 풀 때는
// data 폴더 안의 빈 임시 폴더에 풀어 크기와 sha256 을 모두 본 뒤 받는 폴더로 옮긴다. 내용이 다른 파일은 묶음의 것으로 바꾸고 원래 파일은
// aic-replaced/<YYYYMMDD-HHmmss>/<같은 경로> 로 옮긴다. 이 컴퓨터에만 있는 파일은 지우지 않는다(8절 A). 비밀번호와 접속 주소 전체는 어디에도 넣지 않는다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BUNDLE_FOLDER,
  BUNDLE_GUIDE,
  BUNDLE_HANDOFF,
  BUNDLE_LIMITS,
  BUNDLE_MAX_BYTES,
  BUNDLE_MAX_ENTRIES,
  BUNDLE_ORIGINALS,
  BUNDLE_SQLITE,
  BundleError,
  extractListed,
  fileKind,
  indexZip,
  ORIGINAL_ENTRY,
  readZipEntry,
  writeZip,
  type BundleLimits,
  type ZipInput,
  type ZipStreamInput,
  type ZipWriteOptions,
} from './bundle.ts';
import { largeFileExtension } from './large-files.ts';
import { loginDsn, targetOfDsn, type LoginKind } from './server-db.ts';
import type { Storage } from './store.ts';
import { exportWork, TransferError } from './transfer.ts';
import { MARKER_FILE, portablePathProblem, readMarker, secretPathProblem, type WorkMarker } from '../files/folder.ts';

/** 묶음 안의 목록 파일. */
export const HANDOFF_JSON = BUNDLE_HANDOFF;
/** 목록의 형식 버전. 더 높은 버전은 거절한다. */
export const HANDOFF_FORMAT = 1;
/** 목록 파일의 표시. 작업 묶음과 가린다. */
export const HANDOFF_KIND = 'aic-handoff';
/** 받는 폴더에서 바꾼 원래 파일을 옮겨 두는 폴더(6절 3번). 내보내기는 이 폴더를 넣지 않는다. */
export const REPLACED_DIR = 'aic-replaced';
/** 목록 파일의 한도. 항목 100,000개의 경로와 sha256 에 넉넉하다. */
const HANDOFF_JSON_MAX = 64 * 1024 * 1024;
/** 쓰는 동안 남는 공간. 끝 기록과 임시 파일, 다른 프로그램이 쓰는 몫이다. */
const SPACE_MARGIN = 64 * 1024 * 1024;

/**
 * PostgreSQL 접속 주소의 칸 가운데 묶음에 넣는 것(4절). 비밀이 아닌 것으로 정한 연결 설정만이다. 모르는 칸은 넣지 않는다. password= 같은 칸에
 * 비밀번호가 들 수 있고, sslkey 같은 칸은 이 컴퓨터의 경로다.
 */
export const POSTGRES_PARAMS: readonly string[] = ['sslmode', 'ssl', 'uselibpqcompat', 'connect_timeout', 'target_session_attrs'];

/**
 * 묶음에 넣는 저장소 정보(4절). 비밀번호, 접속 주소 전체, secrets.json 의 어떤 값도 없다. name 과 prefix 는 참고로만 넣고, 받는 컴퓨터는 같은 곳인지를
 * 저장소를 등록할 때의 키(storages.ts 의 serverStorageKey)로 본다.
 */
export type HandoffStorage =
  | { kind: 'sqlite'; name: string; prefix: string }
  | { kind: 'postgres'; name: string; prefix: string; host: string; port: number; database: string; user: string; schema: string | null; params: Record<string, string> }
  | { kind: LoginKind; name: string; prefix: string; host: string; port: number; database: string; user: string; encrypt: boolean; trustServerCertificate: boolean };

export type ServerHandoffStorage = Exclude<HandoffStorage, { kind: 'sqlite' }>;

/** 목록의 파일 하나. path 는 작업 폴더 안의 / 로 나눈 상대 경로다. */
export interface HandoffFile {
  path: string;
  size: number;
  sha256: string;
}

/** handoff.json. work.id 는 저장소 안의 작업 id 다(앞 글자가 없다). */
export interface HandoffManifest {
  format: number;
  kind: typeof HANDOFF_KIND;
  work: { id: string; title: string };
  exportedOn: string;
  storage: HandoffStorage;
  /** work.sqlite. 작업이 SQLite 저장소에 있을 때만 있다. */
  sqlite: { size: number; sha256: string } | null;
  /** 큰 파일의 원본(originals/<sha256>.<확장자>). work.sqlite 가 있을 때만 있다. */
  originals: Array<{ name: string; size: number; sha256: string }>;
  files: HandoffFile[];
}

// ---- 저장소 정보 ----

/** IPv6 주소는 [ ] 를 벗긴다. */
const bareHost = (host: string) => host.replace(/^\[(.*)\]$/, '$1');

/** 서버 DB 의 접속 주소에서 묶음에 넣을 저장소 정보를 만든다. 비밀번호와 모르는 칸은 넣지 않는다. 읽지 못하면 던진다(글에 주소를 넣지 않는다). */
export function serverDescriptor(kind: ServerHandoffStorage['kind'], dsn: string, name: string, prefix: string): ServerHandoffStorage {
  if (kind === 'postgres') {
    let u: URL;
    try {
      u = new URL(dsn.trim());
    } catch {
      throw new Error('Could not read the connection address of the storage');
    }
    const params: Record<string, string> = {};
    for (const key of POSTGRES_PARAMS) {
      const v = u.searchParams.get(key);
      if (v !== null && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v)) params[key] = v;
    }
    return {
      kind,
      name,
      prefix,
      host: bareHost(decodeURIComponent(u.hostname)),
      port: Number(u.port) || 5432,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')),
      user: decodeURIComponent(u.username),
      schema: u.searchParams.get('schema'),
      params,
    };
  }
  const t = targetOfDsn(dsn);
  return { kind, name, prefix, host: t.host, port: t.port, database: t.database, user: t.user, encrypt: t.encrypt, trustServerCertificate: t.trustCertificate };
}

/** 저장소 정보와 사람이 넣은 비밀번호로 접속 주소를 만든다. 비밀번호를 비우면 같은 곳인지 볼 때 쓰는 비밀번호 없는 주소다. */
export function descriptorDsn(d: ServerHandoffStorage, password: string): string {
  if (d.kind === 'postgres') {
    const enc = encodeURIComponent;
    const host = d.host.includes(':') ? `[${d.host}]` : d.host;
    const auth = d.user || password ? `${enc(d.user)}${password ? `:${enc(password)}` : ''}@` : '';
    const query = new URLSearchParams();
    if (d.schema) query.set('schema', d.schema);
    for (const [k, v] of Object.entries(d.params)) query.set(k, v);
    const q = query.toString();
    return `postgresql://${auth}${host}:${d.port}/${enc(d.database)}${q ? `?${q}` : ''}`;
  }
  return loginDsn(d.kind, { host: d.host, port: d.port, user: d.user, password, database: d.database, encrypt: d.encrypt, trustCertificate: d.trustServerCertificate });
}

// ---- 목록 확인 ----

const damaged = (why: string) => new TransferError('INVALID_INPUT', `This bundle for continuing on another computer is not accepted because ${why}. The file is damaged or forged`, 'handoff_damaged', { why });

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const SHA256 = /^[0-9a-f]{64}$/;

/** 저장소 정보의 모양을 본다. 모르는 종류, 칸의 형식, 길이가 틀리면 거절한다. */
function checkStorage(raw: unknown): HandoffStorage {
  const s = raw as Record<string, unknown>;
  if (!s || typeof s !== 'object') throw damaged('it has no storage');
  if (!isText(s.name, 200) || !isText(s.prefix, 16) || (s.prefix !== '' && !/^[a-z][a-z0-9]{0,15}$/.test(s.prefix))) throw damaged('the name or prefix of its storage has the wrong shape');
  if (s.kind === 'sqlite') return { kind: 'sqlite', name: s.name, prefix: s.prefix };
  if (s.kind !== 'postgres' && s.kind !== 'mysql' && s.kind !== 'mssql') throw damaged('the kind of its storage is not known');
  // 주소 칸에는 서버 주소만 든다. 포트, 사용자, 경로를 섞어 다른 곳을 가리키지 못하게 한다(storages.ts 의 checkLogin 과 같다)
  if (!isText(s.host, 253) || s.host === '' || /[\s/@?#\\]/.test(s.host) || (s.host.includes(':') && !/^[0-9a-fA-F:.]+$/.test(s.host))) throw damaged('the server address of its storage has the wrong shape');
  if (!Number.isInteger(s.port) || (s.port as number) < 1 || (s.port as number) > 65535) throw damaged('the port of its storage has the wrong shape');
  if (!isText(s.database, 128) || !isText(s.user, 200)) throw damaged('the database or user of its storage has the wrong shape');
  const base = { name: s.name, prefix: s.prefix, host: s.host, port: s.port as number, database: s.database, user: s.user };
  if (s.kind === 'postgres') {
    if (s.schema !== null && !(typeof s.schema === 'string' && /^[a-z_][a-z0-9_]*$/.test(s.schema))) throw damaged('the schema of its storage has the wrong shape');
    const params: Record<string, string> = {};
    const given = (s.params ?? {}) as Record<string, unknown>;
    if (typeof given !== 'object' || Array.isArray(given)) throw damaged('the connection settings of its storage have the wrong shape');
    for (const [k, v] of Object.entries(given)) {
      if (!POSTGRES_PARAMS.includes(k) || !isText(v, 200)) throw damaged(`its storage has a connection setting that is not accepted (${k.slice(0, 40)})`);
      params[k] = v;
    }
    return { kind: 'postgres', ...base, schema: (s.schema as string | null) ?? null, params };
  }
  if (typeof s.encrypt !== 'boolean' || typeof s.trustServerCertificate !== 'boolean') throw damaged('the connection settings of its storage have the wrong shape');
  return { kind: s.kind, ...base, encrypt: s.encrypt, trustServerCertificate: s.trustServerCertificate };
}

/**
 * 묶음의 폴더 안 경로 하나를 받을 수 있는지 본다(7절). 다른 컴퓨터에서 쓸 수 없는 경로, 비밀 파일과 . 으로 시작하는 폴더 안의 것, aic-replaced/ 안의
 * 것은 거절한다. 표시 파일은 받되 풀지 않는다(받는 코어가 새로 쓴다).
 */
export function handoffPathProblem(rel: string): string | null {
  const portable = portablePathProblem(rel);
  if (portable) return portable;
  if (rel.toLowerCase() === MARKER_FILE) return null;
  const secret = secretPathProblem(rel);
  if (secret) return secret;
  if (rel.split('/')[0].toLowerCase() === REPLACED_DIR) return `${REPLACED_DIR}/ holds files that AIC replaced on another computer`;
  return null;
}

/** handoff.json 의 모양을 본다. 형식, 칸, 경로, 크기, sha256 이 하나라도 틀리면 묶음 전체를 거절한다. */
export function checkManifest(raw: unknown, limits: Pick<BundleLimits, 'entries' | 'totalBytes'>): HandoffManifest {
  const m = raw as Record<string, unknown>;
  if (!m || typeof m !== 'object' || m.kind !== HANDOFF_KIND) throw damaged(`${HANDOFF_JSON} is not the list of a bundle for continuing on another computer`);
  if (typeof m.format !== 'number' || !Number.isInteger(m.format)) throw damaged(`${HANDOFF_JSON} has no format version`);
  if (m.format > HANDOFF_FORMAT) {
    throw new TransferError('INVALID_INPUT', `This bundle was made by a newer version of aic (format ${m.format}). Update aic on this computer, then import it`, 'handoff_newer', { version: m.format, want: HANDOFF_FORMAT });
  }
  if (m.format !== HANDOFF_FORMAT) throw damaged(`its format version (${m.format}) is not known`);
  const work = m.work as Record<string, unknown>;
  if (!work || !isText(work.id, 200) || work.id === '' || work.id.includes('~') || !isText(work.title, 2000)) throw damaged('the work in it has the wrong shape');
  if (!isText(m.exportedOn, 10) || !/^\d{4}-\d{2}-\d{2}$/.test(m.exportedOn)) throw damaged('the export date has the wrong shape');
  const storage = checkStorage(m.storage);
  const sqliteRaw = m.sqlite as Record<string, unknown> | null;
  let sqlite: HandoffManifest['sqlite'] = null;
  if (sqliteRaw !== null && sqliteRaw !== undefined) {
    if (!isCount(sqliteRaw.size) || !SHA256.test(String(sqliteRaw.sha256))) throw damaged(`the entry of ${BUNDLE_SQLITE} has the wrong shape`);
    sqlite = { size: sqliteRaw.size, sha256: String(sqliteRaw.sha256) };
  }
  // 작업 파일은 SQLite 저장소의 작업에만 든다. 서버 DB 의 작업은 받는 컴퓨터가 같은 DB 를 연다
  if ((sqlite !== null) !== (storage.kind === 'sqlite')) throw damaged(`${BUNDLE_SQLITE} must be there exactly when the work is in a SQLite storage`);
  const originals: HandoffManifest['originals'] = [];
  if (!Array.isArray(m.originals ?? [])) throw damaged('its list of originals has the wrong shape');
  for (const o of (m.originals ?? []) as Array<Record<string, unknown>>) {
    const name = String(o?.name ?? '');
    const found = ORIGINAL_ENTRY.exec(name);
    if (!found || !isCount(o.size) || o.sha256 !== found[1]) throw damaged('an original in it has the wrong shape');
    if (!sqlite) throw damaged('it has originals of large files without the work file');
    originals.push({ name, size: o.size, sha256: found[1] });
  }
  if (!Array.isArray(m.files)) throw damaged('its file list has the wrong shape');
  if (m.files.length + originals.length + 3 > limits.entries) throw new TransferError('RESOURCE_LIMIT', `The bundle lists ${m.files.length} files, over the limit (${limits.entries} entries)`, 'zip_too_large');
  const files: HandoffFile[] = [];
  const seen = new Set<string>();
  let total = (sqlite?.size ?? 0) + originals.reduce((n, o) => n + o.size, 0);
  for (const f of m.files as Array<Record<string, unknown>>) {
    const rel = f?.path;
    if (typeof rel !== 'string') throw damaged('a path in its file list is not text');
    const why = handoffPathProblem(rel);
    if (why) throw damaged(`the path ${JSON.stringify(rel.slice(0, 200))} is not accepted (${why})`);
    if (seen.has(rel.toLowerCase())) throw damaged(`its file list has the same path twice, letter case aside (${rel.slice(0, 200)})`);
    seen.add(rel.toLowerCase());
    if (!isCount(f.size) || !SHA256.test(String(f.sha256))) throw damaged(`the size or sha256 of ${rel.slice(0, 200)} has the wrong shape`);
    total += f.size;
    files.push({ path: rel, size: f.size, sha256: String(f.sha256) });
  }
  // 폴더와 같은 이름의 파일이 있으면(a 와 a/b) 받는 폴더에 둘 다 만들 수 없다
  for (const rel of seen) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) if (seen.has(parts.slice(0, i).join('/'))) throw damaged(`its file list has a file and a folder with the same name (${parts.slice(0, i).join('/').slice(0, 200)})`);
  }
  if (total > limits.totalBytes) throw new TransferError('RESOURCE_LIMIT', `The files in the bundle are over the limit of one bundle (${limits.totalBytes} bytes)`, 'zip_too_large');
  return { format: m.format, kind: HANDOFF_KIND, work: { id: work.id, title: work.title }, exportedOn: m.exportedOn, storage, sqlite, originals, files };
}

/** 묶음의 거절을 가져오기의 거절 모양으로 바꾼다(transfer.ts 의 rethrowBundle 과 같다). */
function rethrowBundle(e: unknown): never {
  if (e instanceof BundleError) throw new TransferError(e.code, e.message, e.code === 'RESOURCE_LIMIT' ? 'zip_too_large' : 'zip_damaged');
  throw e;
}

/** zip 파일이 다른 컴퓨터에서 이어 하기 묶음인가. 맨 위에 handoff.json 이 있는 zip 이다. 읽지 못하는 zip 은 아니라고 본다. */
export async function isHandoffBundle(file: string, limits: Partial<BundleLimits> = {}): Promise<boolean> {
  if (fileKind(file) !== 'zip') return false;
  try {
    return (await indexZip(file, limits)).some((e) => e.utf8 && e.name === HANDOFF_JSON);
  } catch {
    return false;
  }
}

/**
 * 묶음을 읽고 확인한다(7절). handoff.json 을 읽어 모양을 보고, zip 의 항목이 목록과 정확히 같은지 본다: README.txt, handoff.json, 목록에 있는
 * work.sqlite 와 originals/ 와 folder/<경로>. 목록에 없는 항목, 목록에 있는데 없는 항목, 같은 이름이 둘인 항목, UTF-8 이 아닌 이름, 적힌 크기가
 * 목록과 다른 항목이 있으면 묶음 전체를 거절한다. 내용의 sha256 은 풀 때 본다.
 */
export async function readHandoff(file: string, limits: Partial<BundleLimits> = {}): Promise<HandoffManifest> {
  const all = { ...BUNDLE_LIMITS, ...limits };
  if (fileKind(file) !== 'zip') throw new TransferError('INVALID_INPUT', 'It is not a zip file, so it is not a bundle for continuing on another computer', 'not_handoff');
  const entries = await indexZip(file, all).catch(rethrowBundle);
  const list = entries.filter((e) => e.utf8 && e.name === HANDOFF_JSON);
  if (list.length === 0) throw new TransferError('INVALID_INPUT', `The zip has no ${HANDOFF_JSON}, so it is not a bundle for continuing on another computer`, 'not_handoff');
  if (list.length > 1) throw damaged(`it has ${HANDOFF_JSON} twice`);
  if (list[0].size > HANDOFF_JSON_MAX) throw damaged(`${HANDOFF_JSON} is too large`);
  let raw: unknown;
  try {
    raw = JSON.parse((await readZipEntry(file, HANDOFF_JSON, HANDOFF_JSON_MAX, all).catch(rethrowBundle)).toString('utf8'));
  } catch (e) {
    if (e instanceof TransferError) throw e;
    throw damaged(`${HANDOFF_JSON} is not JSON`);
  }
  const manifest = checkManifest(raw, all);
  const want = new Map<string, number>([[HANDOFF_JSON, list[0].size]]);
  if (manifest.sqlite) want.set(BUNDLE_SQLITE, manifest.sqlite.size);
  for (const o of manifest.originals) want.set(o.name, o.size);
  for (const f of manifest.files) want.set(`${BUNDLE_FOLDER}${f.path}`, f.size);
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.utf8) throw damaged('an entry name in the zip is not UTF-8');
    if (seen.has(e.name)) throw damaged(`the zip has the entry ${e.name.slice(0, 200)} twice`);
    seen.add(e.name);
    // 안내 파일은 사람이 읽는 것이라 목록에 없어도 받고 읽지 않는다
    if (e.name === BUNDLE_GUIDE) continue;
    const size = want.get(e.name);
    if (size === undefined) throw damaged(`the zip has the entry ${e.name.slice(0, 200)}, which its list does not have`);
    if (size !== e.size) throw damaged(`the size of ${e.name.slice(0, 200)} in the zip differs from its list`);
  }
  for (const name of want.keys()) if (!seen.has(name)) throw damaged(`its list has ${name.slice(0, 200)}, which is not in the zip`);
  return manifest;
}

// ---- 내보내기 ----

/** 작업 폴더를 훑은 결과. files 는 넣을 파일, skipped 는 뺀 수다(5절). */
export interface FolderWalk {
  files: Array<{ rel: string; abs: string; size: number }>;
  bytes: number;
  skipped: {
    /** 비밀 파일의 이름이라 뺀 파일. */
    secret: number;
    /** . 으로 시작하는 폴더(.git 같은 것). 안을 훑지 않으므로 폴더의 수다. */
    hiddenFolders: number;
    /** 링크와 정션. 폴더 밖을 가리킬 수 있어 모두 뺀다. */
    links: number;
    /** 다른 컴퓨터에서 쓸 수 없는 이름과 대소문자만 다른 같은 이름. */
    names: number;
  };
}

/** 이미 압축된 파일의 확장자. deflate 하지 않고 그대로 넣는다(시간만 들고 줄지 않는다). */
const STORED_EXTENSIONS = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|mp3|m4a|aac|ogg|oga|opus|flac|wav|jpg|jpeg|png|gif|webp|avif|heic|zip|gz|tgz|bz2|xz|7z|rar|zst|glb|pdf|docx|xlsx|pptx|hwpx|woff2?)$/i;
/** 코어가 폴더에 쓰는 도중의 임시 파일(folder.ts 의 writeAtomic). */
const PART_FILE = /^\..+\.[0-9a-f]{12}\.part$/;

/**
 * 작업 폴더 전체를 훑는다(3절 2번). 링크와 정션은 따라가지 않고 빼고, . 으로 시작하는 폴더와 맨 위의 aic-replaced/ 는 안을 보지 않으며, 비밀 파일과
 * 다른 컴퓨터에서 쓸 수 없는 이름과 대소문자만 다른 같은 이름은 뺀다. 표시 파일은 넣는다. root 는 폴더의 실제 경로다.
 */
export async function walkWorkFolder(root: string): Promise<FolderWalk> {
  const out: FolderWalk = { files: [], bytes: 0, skipped: { secret: 0, hiddenFolders: 0, links: 0, names: 0 } };
  const taken = new Set<string>();
  const stack: string[] = [''];
  while (stack.length) {
    const dir = stack.pop()!;
    const names = (await fs.promises.readdir(path.join(root, ...dir.split('/').filter(Boolean)))).sort();
    for (const name of names) {
      const rel = dir ? `${dir}/${name}` : name;
      const abs = path.join(root, ...rel.split('/'));
      let st: fs.Stats;
      try {
        st = await fs.promises.lstat(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        out.skipped.links += 1;
        continue;
      }
      if (st.isDirectory()) {
        if (name.startsWith('.')) out.skipped.hiddenFolders += 1;
        else if (!(dir === '' && name.toLowerCase() === REPLACED_DIR)) stack.push(rel);
        continue;
      }
      if (!st.isFile() || PART_FILE.test(name)) continue;
      if (secretPathProblem(rel) && rel.toLowerCase() !== MARKER_FILE) {
        out.skipped.secret += 1;
        continue;
      }
      if (portablePathProblem(rel) || taken.has(rel.toLowerCase())) {
        out.skipped.names += 1;
        continue;
      }
      taken.add(rel.toLowerCase());
      out.files.push({ rel, abs, size: st.size });
      out.bytes += st.size;
    }
  }
  out.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

/** 가장 가까운 있는 위 폴더의 빈 공간(바이트). 알 수 없으면 null 이다. */
export async function freeSpace(dir: string): Promise<number | null> {
  let at = path.resolve(dir);
  for (;;) {
    try {
      const s = await fs.promises.statfs(at);
      return Number(s.bavail) * Number(s.bsize);
    } catch {
      const up = path.dirname(at);
      if (up === at) return null;
      at = up;
    }
  }
}

/** 사람이 읽는 크기(안내 파일과 거절 글). */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** 쓸 곳에 공간이 모자라면 거절한다. 알 수 없으면 그대로 둔다. */
export async function needSpace(dir: string, bytes: number, what: string): Promise<void> {
  const free = await freeSpace(dir);
  if (free !== null && free < bytes + SPACE_MARGIN) {
    throw new TransferError('RESOURCE_LIMIT', `${what} needs about ${sizeText(bytes)}, but the drive has ${sizeText(free)} free. Free some space, then try again`, 'no_space', { needed: bytes, free });
  }
}

/** 안내 파일에 적는 사실. 컴퓨터 이름, 경로, 키, 계정 이름은 받지 않는다. */
export interface HandoffFacts {
  title: string;
  exportedOn: string;
  kind: HandoffStorage['kind'];
  files: number;
  bytes: number;
  sqlite: boolean;
}

/** 안내 파일에 적을 작업 이름. 줄바꿈과 제어 글자를 빼고 200자로 줄인다. */
function guideTitle(title: string): string {
  const s = [...title.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 200).join('');
  return s || '(no name)';
}

/**
 * 묶음의 안내 파일(README.txt, 3절 4번). 영어를 먼저, 같은 내용의 한국어를 뒤에 쓴다. 저장소의 호스트와 사용자 이름은 handoff.json 에 들어 있다고
 * 적는다(8절 C). 컴퓨터 이름, 경로, 키, 계정 이름은 적지 않는다.
 */
export function handoffGuide(f: HandoffFacts): string {
  const title = guideTitle(f.title);
  const server = f.kind !== 'sqlite';
  const english = [
    `AIC work to continue on another computer: "${title}"`,
    '',
    'This zip file lets the same person continue an AIC (AiCommunicator) work on another computer. It holds the whole work folder, except files that may hold keys or passwords, folders whose name starts with a dot (such as .git), links, and aic-replaced/.',
    '',
    'What is in this zip file',
    `- ${BUNDLE_GUIDE}: this guide.`,
    `- ${HANDOFF_JSON}: the list of the bundle. It names the work and the storage, and lists every file with its size and sha256.`,
    `- ${BUNDLE_FOLDER}: ${f.files} files of the work folder (${sizeText(f.bytes)}).`,
    ...(f.sqlite ? [`- ${BUNDLE_SQLITE}: the work itself. The work was in a SQLite storage, which another computer cannot open, so a copy of the work comes along.`] : []),
    '',
    server
      ? `The work is in a database server. ${HANDOFF_JSON} has the host, port, database name and user name of that database, but no password. Do not give this file to other people if they should not see them.`
      : 'The work file is imported as a new copy on the other computer.',
    '',
    'How to continue on the other computer',
    '1. Install AIC there (npm i -g aicommunicator) and open the screen with: aic open',
    '2. Press the import button next to the work list and choose this zip file, or run: aic import <this zip file> --folder <folder>',
    `3. AIC shows the storage, the folder where the files go, and how many files are new, the same, or different. ${server ? 'If the database is not registered on that computer, it asks for the password. ' : ''}Then press Import.`,
    '4. Files that differ are replaced by the ones in this zip, and the old ones are moved to aic-replaced/ in that folder. Files that are only on that computer are kept.',
    '',
    `Exported on: ${f.exportedOn}`,
  ];
  const korean = [
    `다른 컴퓨터에서 이어 할 AIC 작업: "${title}"`,
    '',
    '이 zip 파일은 같은 사람이 AIC(AiCommunicator) 작업을 다른 컴퓨터에서 이어 하도록 담은 것입니다. 작업 폴더 전체가 들어 있고, 키나 비밀번호가 들 수 있는 파일, 점으로 시작하는 폴더(.git 같은 것), 링크, aic-replaced/ 는 넣지 않았습니다.',
    '',
    '이 zip 파일에 든 것',
    `- ${BUNDLE_GUIDE}: 이 안내 파일입니다.`,
    `- ${HANDOFF_JSON}: 묶음의 목록입니다. 작업과 저장소를 적고, 파일마다 크기와 sha256 을 적었습니다.`,
    `- ${BUNDLE_FOLDER}: 작업 폴더의 파일 ${f.files}개입니다(${sizeText(f.bytes)}).`,
    ...(f.sqlite ? [`- ${BUNDLE_SQLITE}: 작업 자체입니다. 작업이 SQLite 저장소에 있어 다른 컴퓨터가 열 수 없으므로 작업의 사본을 함께 담았습니다.`] : []),
    '',
    server
      ? `작업은 데이터베이스 서버에 있습니다. ${HANDOFF_JSON} 에 그 데이터베이스의 호스트, 포트, 데이터베이스 이름, 사용자 이름이 들어 있고 비밀번호는 없습니다. 이 값을 보면 안 되는 사람에게는 이 파일을 주지 않습니다.`
      : '작업 파일은 다른 컴퓨터에 새 사본으로 들어갑니다.',
    '',
    '다른 컴퓨터에서 이어 하는 방법',
    '1. 그 컴퓨터에 AIC 를 설치하고(npm i -g aicommunicator) 이 명령으로 화면을 엽니다: aic open',
    '2. 작업 목록 옆의 가져오기 버튼을 누르고 이 zip 파일을 고릅니다. 명령으로도 할 수 있습니다: aic import <이 zip 파일> --folder <폴더>',
    `3. AIC 가 저장소, 파일을 풀 폴더, 새 파일과 같은 파일과 내용이 다른 파일의 수를 먼저 보여 줍니다. ${server ? '그 컴퓨터에 데이터베이스가 등록되어 있지 않으면 비밀번호를 묻습니다. ' : ''}그다음 가져오기를 누릅니다.`,
    '4. 내용이 다른 파일은 이 zip 의 것으로 바꾸고, 원래 파일은 그 폴더의 aic-replaced/ 로 옮깁니다. 그 컴퓨터에만 있는 파일은 그대로 둡니다.',
    '',
    `내보낸 날: ${f.exportedOn}`,
  ];
  return [...english, '', '----------------------------------------', '', ...korean, ''].join('\n');
}

/** 묶음으로 내보낸 결과(5절). 사람에게 알리는 수와 저장소의 호스트와 사용자 이름이다. */
export interface HandoffExportResult {
  file: string;
  id: string;
  title: string;
  bytes: number;
  files: number;
  fileBytes: number;
  skipped: FolderWalk['skipped'];
  sqlite: boolean;
  originals: number;
  /** 작업 폴더가 이 컴퓨터에 정해져 있었는가. 없으면 folder/ 가 비어 있다. */
  folder: boolean;
  storage: HandoffStorage;
}

/** 내보내기의 설정. zip 은 시험이 zip64 를 작은 값으로 볼 때 준다. */
export interface HandoffExportOptions {
  storage: HandoffStorage;
  /** 이 컴퓨터의 작업 폴더의 실제 경로. 정해지지 않았으면 null 이다. */
  folder: string | null;
  now?: Date;
  tmpDir?: string;
  zip?: ZipWriteOptions;
}

/** 흘려 넣으며 크기와 sha256 을 구하는 흐름. done 은 다 읽었을 때 부른다. */
function hashing(source: NodeJS.ReadableStream, done: (size: number, sha256: string) => void): Readable {
  const hash = createHash('sha256');
  let size = 0;
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      size += chunk.length;
      cb(null, chunk);
    },
    flush(cb) {
      done(size, hash.digest('hex'));
      cb();
    },
  });
  pipeline(source, t).catch((e: Error) => t.destroy(e));
  return t;
}

/**
 * 저장소 from 의 작업 documentId(저장소 안의 id)를 다른 컴퓨터에서 이어 하기 묶음 file 로 내보낸다(3절). 파일이 있으면 덮어쓰지 않는다. 작업 폴더의
 * 파일은 묶음에 쓰면서 크기와 sha256 을 구하고, 목록(handoff.json)은 마지막에 쓴다. 저장소가 SQLite 면 작업 파일(work.sqlite)과 큰 파일의 원본을 함께
 * 넣는다. 휴지통의 작업과 영구 삭제한 작업은 거절한다. 쓸 곳에 공간이 모자라면 먼저 거절한다. 실패하면 만들던 묶음을 지운다.
 */
export async function exportHandoff(from: Storage, documentId: string, file: string, opts: HandoffExportOptions): Promise<HandoffExportResult> {
  if (fs.existsSync(file)) throw new TransferError('INVALID_INPUT', `${file} already exists. It is not overwritten`);
  const removed = (await from.removedDocuments()).find((d) => d.id === documentId);
  if (removed) {
    throw new TransferError('INVALID_INPUT', `Work ${documentId} is ${removed.purgedAt ? 'deleted permanently' : 'in the trash'}, so it is not exported to continue on another computer`, removed.purgedAt ? 'purged' : 'handoff_trashed', { document: documentId });
  }
  const now = opts.now ?? new Date();
  const sqlite = opts.storage.kind === 'sqlite';
  const walk = opts.folder ? await walkWorkFolder(opts.folder) : { files: [], bytes: 0, skipped: { secret: 0, hiddenFolders: 0, links: 0, names: 0 } };
  const dir = fs.mkdtempSync(path.join(opts.tmpDir ?? os.tmpdir(), 'aic-handoff-'));
  try {
    let title: string;
    const entries: Array<ZipInput | ZipStreamInput> = [];
    let sqliteFact: HandoffManifest['sqlite'] = null;
    const originals: HandoffManifest['originals'] = [];
    if (sqlite) {
      // 작업 파일의 모양은 작업 하나 내보내기와 같다(3절 3번). 큰 파일의 원본은 작업 파일에 들지 않으므로 originals/ 로 함께 넣는다
      const inner = path.join(dir, BUNDLE_SQLITE);
      const r = await exportWork(from, documentId, inner);
      title = r.title;
      const sha = createHash('sha256');
      for await (const chunk of fs.createReadStream(inner)) sha.update(chunk as Buffer);
      sqliteFact = { size: fs.statSync(inner).size, sha256: sha.digest('hex') };
      entries.push({ name: BUNDLE_SQLITE, file: inner });
      const { sqliteLargeFiles } = await import('./sqlite.ts');
      for (const l of sqliteLargeFiles(inner)) {
        if (!(await from.hasLargeFile(documentId, l.digest))) continue;
        const name = `${BUNDLE_ORIGINALS}${l.digest}${largeFileExtension(l.mediaType)}`;
        if (originals.some((o) => o.name === name)) continue;
        originals.push({ name, size: l.bytes, sha256: l.digest });
        entries.push({
          name,
          size: l.bytes,
          open: async () => {
            const opened = await from.readLargeFile(documentId, l.digest);
            if (!opened) throw new TransferError('INVALID_STATE', `The original of a large file (${l.digest.slice(0, 12)}) disappeared while reading it. The bundle was not made`);
            return opened.stream;
          },
        });
      }
    } else {
      const doc = await from.transaction(documentId, (tx) => tx.document(), { readOnly: true });
      if (!doc) throw new TransferError('INVALID_INPUT', `Work ${documentId} is not in this storage`);
      title = doc.title;
    }
    const total = walk.bytes + (sqliteFact?.size ?? 0) + originals.reduce((n, o) => n + o.size, 0);
    await needSpace(path.dirname(path.resolve(file)), total, 'Making the bundle');
    const listed = new Map<string, HandoffFile>();
    for (const f of walk.files) {
      entries.push({
        name: `${BUNDLE_FOLDER}${f.rel}`,
        size: f.size,
        store: STORED_EXTENSIONS.test(f.rel),
        open: async () => hashing(fs.createReadStream(f.abs), (size, sha256) => listed.set(f.rel, { path: f.rel, size, sha256 })),
      });
    }
    const exportedOn = now.toISOString().slice(0, 10);
    const guide = handoffGuide({ title, exportedOn, kind: opts.storage.kind, files: walk.files.length, bytes: walk.bytes, sqlite });
    // 목록은 마지막에 쓴다. 그때는 모든 파일의 크기와 sha256 을 안다
    const manifest = (): HandoffManifest => ({
      format: HANDOFF_FORMAT,
      kind: HANDOFF_KIND,
      work: { id: documentId, title },
      exportedOn,
      storage: opts.storage,
      sqlite: sqliteFact,
      originals,
      files: walk.files.map((f) => {
        const got = listed.get(f.rel);
        if (!got) throw new Error(`${f.rel} was not written`);
        return got;
      }),
    });
    const bytes = await writeZip(
      file,
      [{ name: BUNDLE_GUIDE, data: Buffer.from(guide, 'utf8') }, ...entries, { name: HANDOFF_JSON, open: async () => Readable.from([Buffer.from(JSON.stringify(manifest()), 'utf8')]) }],
      now,
      { maxEntries: BUNDLE_MAX_ENTRIES, limit: BUNDLE_MAX_BYTES, ...opts.zip },
    ).catch(rethrowBundle);
    return {
      file,
      id: documentId,
      title,
      bytes,
      files: walk.files.length,
      fileBytes: [...listed.values()].reduce((n, f) => n + f.size, 0),
      skipped: walk.skipped,
      sqlite,
      originals: originals.length,
      folder: opts.folder !== null,
      storage: opts.storage,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 받는 폴더 ----

/** 받는 폴더와 묶음의 파일 하나를 견준 것. */
export type FileState = 'new' | 'same' | 'different';

/** 받는 폴더와 묶음을 견준 결과(6절 3번, 8절 A). 표시 파일은 견주지 않는다(받는 코어가 새로 쓴다). */
export interface FolderCompare {
  /** 받는 폴더가 있는가. */
  exists: boolean;
  /** 받는 폴더가 비었는가(없으면 참). */
  empty: boolean;
  marker: WorkMarker | null | 'unreadable';
  items: Array<HandoffFile & { state: FileState }>;
  counts: Record<FileState, number>;
  /** 새로 쓰거나 바꿀 파일의 바이트 합. */
  bytes: number;
}

/** 받는 폴더를 쓸 수 없는 까닭. reason 은 화면이 고른 언어의 글을 만들 때 쓴다. */
export class HandoffFolderError extends TransferError {}

const folderRefused = (reason: string, message: string, details: Record<string, unknown> = {}) => new HandoffFolderError('INVALID_INPUT', message, reason, details);

/** 파일의 sha256. */
async function fileSha(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * 받는 폴더 target(이 컴퓨터의 절대 경로)과 묶음의 파일을 견준다. 받는 폴더 안에서 경로가 링크나 정션을 지나거나, 파일 자리에 폴더가 있거나 폴더
 * 자리에 파일이 있으면 거절한다. 크기가 같은 파일만 sha256 을 구한다.
 */
export async function compareFolder(target: string, files: HandoffFile[]): Promise<FolderCompare> {
  const out: FolderCompare = { exists: false, empty: true, marker: null, items: [], counts: { new: 0, same: 0, different: 0 }, bytes: 0 };
  let root: string | null = null;
  try {
    const st = await fs.promises.lstat(target);
    if (st.isSymbolicLink()) root = await fs.promises.realpath(target);
    else root = target;
    if (!(await fs.promises.stat(root)).isDirectory()) throw folderRefused('folder_not_directory', `${target} is a file, not a folder`, { folder: target });
    out.exists = true;
    out.empty = (await fs.promises.readdir(root)).length === 0;
    out.marker = readMarker(root);
  } catch (e) {
    if (e instanceof TransferError) throw e;
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    root = null;
  }
  for (const f of files) {
    if (f.path.toLowerCase() === MARKER_FILE) continue;
    let state: FileState = 'new';
    if (root) {
      const parts = f.path.split('/');
      let at = root;
      for (const [i, part] of parts.entries()) {
        at = path.join(at, part);
        let st: fs.Stats;
        try {
          st = await fs.promises.lstat(at);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') break;
          throw e;
        }
        const last = i === parts.length - 1;
        if (st.isSymbolicLink()) throw folderRefused('folder_path_unsafe', `${parts.slice(0, i + 1).join('/')} in the folder is a link or a junction, so files are not put through it`, { path: parts.slice(0, i + 1).join('/') });
        if (!last && !st.isDirectory()) throw folderRefused('handoff_path_conflict', `${parts.slice(0, i + 1).join('/')} in the folder is a file, but the bundle has a folder there`, { path: parts.slice(0, i + 1).join('/') });
        if (last) {
          if (!st.isFile()) throw folderRefused('handoff_path_conflict', `${f.path} in the folder is a folder, but the bundle has a file there`, { path: f.path });
          state = st.size === f.size && (await fileSha(at)) === f.sha256 ? 'same' : 'different';
        }
      }
    }
    out.items.push({ ...f, state });
    out.counts[state] += 1;
    if (state !== 'same') out.bytes += f.size;
  }
  return out;
}

/** 바꾼 원래 파일을 옮겨 둘 폴더의 이름(aic-replaced/<YYYYMMDD-HHmmss>). 이 컴퓨터의 시각으로 짓는다(사람이 폴더에서 찾는 이름이다). */
export function replacedStamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/**
 * 묶음에서 새 파일과 내용이 다른 파일을 빈 임시 폴더 stage 에 푼다(7절). 크기와 sha256 이 목록과 같아야 한다. 풀기 전에 stage 의 빈 공간을 본다.
 * 실패하면 푼 파일을 지운다(stage 는 부르는 쪽이 지운다).
 */
export async function stageFiles(file: string, stage: string, items: FolderCompare['items'], limits: Partial<BundleLimits> = {}): Promise<void> {
  const picks = items.filter((i) => i.state !== 'same');
  await needSpace(stage, picks.reduce((n, i) => n + i.size, 0), 'Unpacking the bundle');
  await extractListed(
    file,
    picks.map((i) => ({ name: `${BUNDLE_FOLDER}${i.path}`, size: i.size, sha256: i.sha256, target: path.join(stage, ...i.path.split('/')) })),
    { ...limits, totalBytes: limits.totalBytes ?? BUNDLE_MAX_BYTES },
  ).catch(rethrowBundle);
}

/** 파일을 옮긴다. 다른 드라이브면 복사한 뒤 지운다. */
async function move(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    await fs.promises.rm(from, { force: true });
  }
}

/** child 의 실제 경로가 root 안이거나 root 인가. */
async function staysInside(root: string, child: string): Promise<boolean> {
  const real = await fs.promises.realpath(child);
  const r = path.relative(root, real);
  return r === '' || (r.split(path.sep)[0] !== '..' && !path.isAbsolute(r));
}

/**
 * 임시 폴더 stage 에 푼 파일을 받는 폴더 target 에 둔다(6절 3번, 8절 A). 새 파일은 그 자리에 옮기고, 내용이 다른 파일은 원래 파일을
 * aic-replaced/<stamp>/<같은 경로> 로 옮긴 뒤 묶음의 것을 그 자리에 옮긴다. 이 컴퓨터에만 있는 파일은 건드리지 않는다. 위 폴더를 만들 때마다 그
 * 실제 경로가 받는 폴더 안인지 다시 본다(견준 뒤 생긴 링크를 따라가지 않는다).
 */
export async function placeFiles(stage: string, target: string, items: FolderCompare['items'], stamp: string): Promise<{ placed: number; replaced: number; replacedTo: string | null }> {
  await fs.promises.mkdir(target, { recursive: true });
  const root = await fs.promises.realpath(target);
  let placed = 0;
  let replaced = 0;
  const ensureDir = async (dir: string) => {
    await fs.promises.mkdir(dir, { recursive: true });
    if (!(await staysInside(root, dir))) throw folderRefused('folder_path_unsafe', `${path.relative(root, dir)} leads outside the folder (a link or a junction), so nothing more was put there`, { path: path.relative(root, dir) });
  };
  for (const item of items) {
    if (item.state === 'same') continue;
    const parts = item.path.split('/');
    const to = path.join(root, ...parts);
    await ensureDir(path.dirname(to));
    if (item.state === 'different') {
      const backup = path.join(root, REPLACED_DIR, stamp, ...parts);
      await ensureDir(path.dirname(backup));
      const st = await fs.promises.lstat(to).catch(() => null);
      if (st?.isSymbolicLink()) throw folderRefused('folder_path_unsafe', `${item.path} in the folder became a link, so it was not replaced`, { path: item.path });
      if (st) {
        await move(to, backup);
        replaced += 1;
      }
    } else if (await fs.promises.lstat(to).catch(() => null)) {
      // 견준 뒤 같은 이름의 파일이 생겼다. 지우지 않고 옮겨 둔다
      const backup = path.join(root, REPLACED_DIR, stamp, ...parts);
      await ensureDir(path.dirname(backup));
      await move(to, backup);
      replaced += 1;
    }
    await move(path.join(stage, ...parts), to);
    placed += 1;
  }
  return { placed, replaced, replacedTo: replaced ? `${REPLACED_DIR}/${stamp}` : null };
}

/** 묶음의 저장소 정보에서 사람에게 보이는 값. 비밀번호와 접속 주소 전체는 처음부터 없다. */
export function storageFacts(s: HandoffStorage): { kind: HandoffStorage['kind']; name: string; host?: string; port?: number; database?: string; user?: string; schema?: string | null } {
  if (s.kind === 'sqlite') return { kind: s.kind, name: s.name };
  return { kind: s.kind, name: s.name, host: s.host, port: s.port, database: s.database, user: s.user, ...(s.kind === 'postgres' ? { schema: s.schema } : {}) };
}
