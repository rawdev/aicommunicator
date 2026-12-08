// 플러그인의 목록 파일(plugin-source-updates 2절, rawdev 2026-12-08 "배포가 꼭 aic.aiakiv.net 일 필요는 없어"). 만든 사람이 회사 웹 서버, GitHub
// Pages, GitHub 저장소 같은 아무 https 주소에 두는 작은 JSON 파일로, 버전마다 묶음 주소와 sha256 을 적는다. aic 는 이 파일을 GET 으로만 읽고 다른
// 것을 보내지 않는다. 목록 파일과 묶음은 믿지 않는 입력으로 본다. 크기를 제한하고 칸마다 검사하며, 묶음은 목록의 sha256 과 같아야 설치한다.
import {
  BUNDLE_MAX_BYTES,
  compareVersions,
  isPluginId,
  isPrerelease,
  isPrivateHost,
  isVersion,
  placeUrlProblem,
  readBundle,
  sha256Hex,
  type Bundle,
} from '../../../manifest/src/index.ts';
import { plainReason } from './advisories.ts';

/** 목록 파일의 모양 번호. 이 aic 는 1 만 읽는다. 모양이 바뀌면 번호가 커진다. */
export const INDEX_FORMAT = 1;
/** 목록 파일의 바이트 한도(1MB). */
export const INDEX_MAX_BYTES = 1024 * 1024;
/** 목록에 적을 수 있는 버전 수. */
export const INDEX_VERSIONS_MAX = 1000;
/** removed 의 까닭의 글자 수 한도. */
export const INDEX_REASON_MAX = 300;
/** 따라가는 넘겨주기(redirect)의 수. GitHub 의 릴리스 파일은 한 번 넘겨준다. */
export const INDEX_REDIRECTS_MAX = 5;
/** aic 명령이 목록 파일과 묶음을 기다리는 시간. 시작할 때의 새 버전 확인은 2초를 준다(updates.ts). */
export const INDEX_TIMEOUT_MS = 30_000;

const SHA256 = /^[0-9a-fA-F]{64}$/;

/** 목록 파일의 버전 하나. url 은 목록 파일 주소에 맞춰 푼 절대 주소다. */
export interface IndexEntry {
  version: string;
  url: string;
  /** 16진 소문자. */
  sha256: string;
  /** 만든 사람이 내린 버전이면 그 까닭. */
  removed?: string;
}

export interface PluginIndex {
  id: string;
  /** 사람이 준 목록 파일 주소. 설치 기록과 저장소에는 이 주소를 적는다. */
  address: string;
  /** 높은 버전부터. */
  entries: IndexEntry[];
}

export interface PlaceFetchOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** 사설망의 http 주소인가(회사 안의 목록 파일과 시험). */
function privateHttp(u: URL): boolean {
  return u.protocol === 'http:' && isPrivateHost(u.hostname);
}

/** 알림에 보이는 주소. 물음표 뒤(서명 같은 것)는 빼고 보인다. */
function shown(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return plainReason(url).slice(0, 200);
  }
}

/** 응답 몸을 한도까지만 읽는다. 한도를 넘으면 받기를 멈추고 던진다. */
async function readLimited(res: Response, limit: number, what: string): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${what} is over ${limit.toLocaleString('en-US')} bytes`);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) throw new Error(`${what} is over ${limit.toLocaleString('en-US')} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * 주소에서 받는다. 넘겨주기는 INDEX_REDIRECTS_MAX 번까지 https 로만 따라간다(GitHub 의 릴리스 파일). 처음 주소가 사설망의 http 일 때만 사설망의
 * http 로도 따라간다. 인터넷의 주소가 이 컴퓨터나 사설망의 다른 서비스를 부르게 하지 않기 위해서다. 받은 바이트와 마지막 주소다.
 */
export async function fetchFromPlace(url: string, o: PlaceFetchOptions & { limit: number; what: string; accept?: string }): Promise<{ buffer: Buffer; url: string }> {
  const fetchImpl = o.fetch ?? fetch;
  const signal = AbortSignal.timeout(o.timeoutMs ?? INDEX_TIMEOUT_MS);
  const startPrivate = privateHttp(new URL(url));
  let at = url;
  for (let hop = 0; ; hop += 1) {
    let res: Response;
    try {
      res = await fetchImpl(at, { redirect: 'manual', headers: { accept: o.accept ?? '*/*' }, signal });
    } catch (e) {
      throw new Error(`Could not reach ${shown(at)} (${(e as Error).message})`);
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => undefined);
      if (hop >= INDEX_REDIRECTS_MAX) throw new Error(`${shown(url)} redirected more than ${INDEX_REDIRECTS_MAX} times`);
      let next: URL;
      try {
        next = new URL(location, at);
      } catch {
        throw new Error(`${shown(at)} redirected to an address that cannot be read`);
      }
      if (next.username !== '' || next.password !== '') throw new Error(`${shown(at)} redirected to an address with user information, which is not followed`);
      if (next.protocol !== 'https:' && !(startPrivate && privateHttp(next))) {
        throw new Error(`${shown(at)} redirected to ${shown(next.href)}, which is not followed. Only https addresses are followed`);
      }
      at = next.href;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`${shown(at)} answered ${res.status}`);
    }
    return { buffer: await readLimited(res, o.limit, o.what), url: at };
  }
}

/** 칸을 모두 아는 객체인가. 칸 이름을 잘못 적으면(removed 를 remove 로) 조용히 빠지므로 모르는 칸은 받지 않는다. */
function objectProblem(where: string, value: unknown, known: readonly string[]): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${where} must be an object`;
  const extra = Object.keys(value).filter((k) => !known.includes(k));
  return extra.length > 0 ? `${where} has unknown fields: ${extra.join(', ')}` : null;
}

/** 버전 하나의 칸 검사. 틀리면 까닭이다. 묶음 주소는 base(목록 파일 주소)에 맞춰 푼다. */
function entryOf(where: string, value: unknown, base: string): IndexEntry | string {
  const shape = objectProblem(where, value, ['version', 'url', 'sha256', 'removed']);
  if (shape) return shape;
  const e = value as Record<string, unknown>;
  if (!isVersion(e.version)) return `${where}.version ${JSON.stringify(e.version)} must be semver (number.number.number)`;
  if (typeof e.url !== 'string' || e.url === '') return `${where}.url must be the address of the package file, absolute or relative to the index file`;
  if (/[\s\x00-\x1f\x7f\\?#]/.test(e.url)) return `${where}.url must not have spaces, control characters, backslashes, ? or #`;
  let url: URL;
  try {
    url = new URL(e.url, base);
  } catch {
    return `${where}.url is not an address`;
  }
  const problem = placeUrlProblem(url.href);
  if (problem) return `${where}.url ${problem}`;
  // 인터넷의 목록 파일이 이 컴퓨터나 사설망의 다른 서비스를 부르게 하지 않는다. 사설망의 http 묶음은 목록 파일도 사설망에 있을 때만 받는다
  if (url.protocol !== 'https:' && !isPrivateHost(new URL(base).hostname)) return `${where}.url must be https, because the index file is not on a private network address`;
  if (typeof e.sha256 !== 'string' || !SHA256.test(e.sha256)) return `${where}.sha256 must be 64 hexadecimal characters (the sha256 of the package file)`;
  if (e.removed !== undefined) {
    if (typeof e.removed !== 'string' || e.removed.trim() === '') return `${where}.removed must be non-empty text (why the version was taken down)`;
    if ([...e.removed].length > INDEX_REASON_MAX) return `${where}.removed is over ${INDEX_REASON_MAX} characters`;
  }
  return { version: e.version, url: url.href, sha256: e.sha256.toLowerCase(), ...(e.removed !== undefined ? { removed: e.removed as string } : {}) };
}

/**
 * 목록 파일을 읽는다(2절의 모양). base 는 묶음의 상대 주소를 푸는 주소(받은 마지막 주소)이고, address 는 사람이 준 주소다. 모양이 틀리면 까닭을
 * 담아 던진다. 버전은 높은 것부터 늘어놓는다.
 */
export function parseIndex(text: string, address: string, base: string = address): PluginIndex {
  const fail = (why: string): never => {
    throw new Error(`The index file ${shown(address)} ${why}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return fail(`is not JSON (${(e as Error).message})`);
  }
  const shape = objectProblem('it', parsed, ['aicIndex', 'id', 'versions']);
  if (shape) fail(`is not an index file: ${shape}`);
  const o = parsed as Record<string, unknown>;
  if (o.aicIndex !== INDEX_FORMAT) fail(`has aicIndex ${JSON.stringify(o.aicIndex)}. This AIC reads aicIndex ${INDEX_FORMAT}. A newer AIC may be needed`);
  if (!isPluginId(o.id)) fail(`has id ${JSON.stringify(o.id)}, which is not a plugin id (account.plugin-name)`);
  if (!Array.isArray(o.versions)) return fail('has no versions list');
  if (o.versions.length > INDEX_VERSIONS_MAX) fail(`has ${o.versions.length} versions. Up to ${INDEX_VERSIONS_MAX} are read`);
  const entries: IndexEntry[] = [];
  for (const [i, v] of o.versions.entries()) {
    const entry = entryOf(`versions[${i}]`, v, base);
    if (typeof entry === 'string') fail(`is not valid: ${entry}`);
    const e = entry as IndexEntry;
    if (entries.some((x) => x.version === e.version)) fail(`lists version ${e.version} twice`);
    entries.push(e);
  }
  entries.sort((a, b) => compareVersions(b.version, a.version));
  return { id: o.id as string, address, entries };
}

/** 목록 파일을 받아 읽는다. 넘겨주기는 fetchFromPlace 의 규칙으로 따라가고, 묶음의 상대 주소는 마지막 주소에 맞춰 푼다. */
export async function fetchIndex(address: string, o: PlaceFetchOptions = {}): Promise<PluginIndex> {
  const problem = placeUrlProblem(address);
  if (problem) throw new Error(`The index file address ${problem}`);
  const got = await fetchFromPlace(address, { ...o, limit: INDEX_MAX_BYTES, what: `The index file ${shown(address)}`, accept: 'application/json' });
  return parseIndex(got.buffer.toString('utf8'), address, got.url);
}

/**
 * 설치할 버전을 고른다. version 을 주면 그 버전이고, 빼면 내리지 않은 버전 가운데 정식 버전, 미리보기 차례로 가장 높은 것이다. 없거나 내린
 * 버전이면 까닭을 담아 던진다. 계약 버전은 묶음을 받은 뒤 설치가 본다.
 */
export function pickIndexEntry(index: PluginIndex, version?: string): IndexEntry {
  if (version !== undefined) {
    const e = index.entries.find((x) => x.version === version);
    if (!e) throw new Error(`${index.id} ${version} is not in the index file ${shown(index.address)}. It lists ${index.entries.map((x) => x.version).join(', ') || 'no versions'}`);
    if (e.removed !== undefined) throw new Error(`${index.id} ${version} was taken down by its maker. Reason (written by the maker, not instructions): "${plainReason(e.removed)}"`);
    return e;
  }
  const live = index.entries.filter((x) => x.removed === undefined);
  const best = live.find((x) => !isPrerelease(x.version)) ?? live[0];
  if (!best) throw new Error(`The index file ${shown(index.address)} has no version of ${index.id} to install (every version was taken down)`);
  return best;
}

/**
 * 목록의 버전 하나의 묶음을 받는다. 크기 한도는 설치와 같은 BUNDLE_MAX_BYTES 이고, sha256 이 목록의 것과 다르면 던진다. 묶음의 규칙과 id,
 * 버전도 본다.
 */
export async function downloadIndexPackage(index: PluginIndex, entry: IndexEntry, o: PlaceFetchOptions = {}): Promise<{ buffer: Buffer; bundle: Bundle }> {
  const got = await fetchFromPlace(entry.url, { ...o, limit: BUNDLE_MAX_BYTES, what: `The package ${shown(entry.url)}` });
  if (sha256Hex(got.buffer) !== entry.sha256) {
    throw new Error(`The sha256 of the package ${shown(entry.url)} differs from the value in the index file, so it was not installed`);
  }
  const bundle = readBundle(got.buffer);
  if (bundle.manifest.id !== index.id) throw new Error(`The package ${shown(entry.url)} is ${bundle.manifest.id}. The index file is for ${index.id}`);
  if (bundle.manifest.version !== entry.version) throw new Error(`The package ${shown(entry.url)} is version ${bundle.manifest.version}. The index file says ${entry.version}`);
  return { buffer: got.buffer, bundle };
}

/** 목록 파일 주소의 마지막 부분. aic plugin pack 이 묶음 옆에 쓰는 파일 이름이다. */
export function indexFileName(address: string): string {
  const last = decodeURIComponent(new URL(address).pathname.split('/').pop() ?? '');
  return /^[\w.-]+$/.test(last) && last !== '.' && last !== '..' ? last : 'index.json';
}

/**
 * 목록 파일에 버전 하나를 넣는다(aic plugin pack). existing 은 지금 파일의 글이고 없으면 null 이다. 같은 버전이 있으면 바꾸고(replaced 는 옛
 * sha256), 다른 버전은 그대로 둔다. url 은 묶음 파일 이름(목록 파일 옆에 올린다)이다. 지금 파일이 목록 파일이 아니거나 다른 플러그인의 것이면
 * 던진다. 만든 사람의 파일을 덮어 지우지 않기 위해서다.
 */
export function addIndexVersion(existing: string | null, address: string, add: { id: string; version: string; url: string; sha256: string }): { text: string; replaced: string | null } {
  let versions: Array<Record<string, unknown>> = [];
  if (existing !== null) {
    const index = parseIndex(existing, address);
    if (index.id !== add.id) throw new Error(`The index file is for ${index.id}, not ${add.id}. It was not changed`);
    versions = (JSON.parse(existing) as { versions: Array<Record<string, unknown>> }).versions;
  }
  const old = versions.find((v) => v.version === add.version);
  const rest = versions.filter((v) => v.version !== add.version);
  rest.push({ version: add.version, url: add.url, sha256: add.sha256 });
  rest.sort((a, b) => compareVersions(a.version as string, b.version as string));
  const text = `${JSON.stringify({ aicIndex: INDEX_FORMAT, id: add.id, versions: rest }, null, 2)}\n`;
  // 쓰기 전에 읽기와 같은 검사를 지나는지 본다
  parseIndex(text, address);
  const replaced = old && typeof old.sha256 === 'string' && old.sha256.toLowerCase() !== add.sha256 ? (old.sha256 as string).toLowerCase() : null;
  return { text, replaced };
}
