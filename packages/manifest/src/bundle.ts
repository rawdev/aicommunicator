// 플러그인 묶음 파일(036 3절). `.tgz`(gzip 으로 줄인 ustar) 하나에 플러그인 한 버전이 든다. 파일은 경로 앞에 폴더를 붙이지 않고
// 플러그인 폴더의 상대 경로 그대로 넣는다. node 내장 모듈만 쓴다.
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { checkForRegistry, checkManifest, isFileName, isPluginPath, type Manifest } from './manifest.ts';
import { iconProblem } from './icon.ts';
import { checkMessageTable } from './messages.ts';
import { parseManual, parseSample } from './sample.ts';

/** 묶음 파일의 크기 한도와 풀린 파일 크기 합의 한도(036 12절 3번). 처음 5MB 였고 rawdev 가 2026-12-16 20MB 로 올렸다. AIC 1.24.0 부터 20MB 이고, 1.23.0 까지는 5MB 를 넘는 묶음을 받지 못한다. */
export const BUNDLE_MAX_BYTES = 20 * 1024 * 1024;
/** 묶음 안 파일 수의 한도. */
export const BUNDLE_MAX_FILES = 200;

export interface Bundle {
  manifest: Manifest;
  /** 경로마다 파일 내용. 경로는 `/` 로 나눈 상대 경로다. */
  files: Map<string, Buffer>;
  /** 묶음 파일 전체의 sha256(16진 소문자). */
  sha256: string;
  /** 묶음 파일의 바이트 수. */
  size: number;
}

export type BundleErrorCode = 'too_large' | 'bad_bundle' | 'bad_manifest';

/** 묶음이 규칙에 맞지 않을 때 던진다. code 는 등록 사이트의 오류 코드와 같다. */
export class BundleError extends Error {
  readonly code: BundleErrorCode;
  constructor(code: BundleErrorCode, message: string) {
    super(message);
    this.name = 'BundleError';
    this.code = code;
  }
}

/** 묶음 파일의 이름. 예: rawdev.novel-0.3.0.tgz */
export function bundleFileName(id: string, version: string): string {
  return `${id}-${version}.tgz`;
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** manifest 의 requires.external[].connect.messages 가 가리키는 메시지 표 파일들(032 44.2절). */
export function connectMessageFiles(manifest: Pick<Manifest, 'requires'>): string[] {
  return (manifest.requires?.external ?? []).map((t) => t.connect?.messages).filter((p): p is string => typeof p === 'string');
}

/**
 * 이 경로의 파일이 묶음에 들어갈 수 있는가(036 3절). manifest, 논리 파일, ui/ 의 파일, LICENSE, README.md, 그리고 manifest 가 가리키는
 * 설명서와 예제 파일(037 5.1절), 외부 연결의 메시지 표(032 44.2절)뿐이다.
 */
export function bundlePathAllowed(p: string, manifest: Pick<Manifest, 'logic' | 'manual' | 'samples' | 'requires'>): boolean {
  if (p === 'manifest.json' || p === 'LICENSE' || p === 'README.md' || p === manifest.logic) return true;
  if (p === manifest.manual || (manifest.samples ?? []).some((s) => s.file === p)) return true;
  if (connectMessageFiles(manifest).includes(p)) return true;
  return p.startsWith('ui/') && isFileName(p.slice(3));
}

/**
 * 외부 연결의 메시지 표 파일 검사(032 44.2절). connect.messages 가 가리키는 파일이 묶음에 있어야 하고 메시지 표의 검사(032 31.3절)를 지나야
 * 한다. 코어도 연결을 쓴 뒤 읽을 때 다시 검사한다. 틀리면 까닭이고 없으면 null 이다.
 */
export function connectFilesProblem(manifest: Pick<Manifest, 'requires'>, files: ReadonlyMap<string, Uint8Array>): string | null {
  for (const p of connectMessageFiles(manifest)) {
    const data = files.get(p);
    if (!data) return `The message table file ${p} is missing`;
    const checked = checkMessageTable(data);
    if (!checked.ok) return `${p}: ${checked.problems.join('. ')}`;
  }
  return null;
}

/**
 * 설명서와 예제 파일의 검사(037 5절, 7절 4번). manifest 가 가리키는 파일이 묶음에 있어야 하고, 설명서는 50,000자, 예제는 하나에
 * 200,000자까지다. 예제는 aic-sample/1 모양이어야 하고 쓴 플러그인에 이 플러그인이 있어야 한다. 틀리면 까닭이고 없으면 null 이다.
 */
export function docsProblem(manifest: Pick<Manifest, 'id' | 'manual' | 'samples'>, files: ReadonlyMap<string, Uint8Array>): string | null {
  if (manifest.manual !== undefined) {
    const data = files.get(manifest.manual);
    if (!data) return `The manual file ${manifest.manual} is missing`;
    const read = parseManual(data);
    if (!read.ok) return `${manifest.manual}: ${read.problem}`;
  }
  for (const s of manifest.samples ?? []) {
    const data = files.get(s.file);
    if (!data) return `The file ${s.file} of sample ${s.id} is missing`;
    const read = parseSample(data);
    if (!read.ok) return `Sample ${s.id} (${s.file}): ${read.problem}`;
    if (!read.sample.plugins.some((p) => p.package === manifest.id)) return `The plugins of sample ${s.id} (${s.file}) do not include this plugin ${manifest.id}. Export a work that uses this plugin`;
  }
  return null;
}

/** 아이콘 파일의 검사(036 16절). manifest 가 가리키는 파일이 묶음에 있어야 하고 iconProblem 을 지나야 한다. 틀리면 까닭이고 없으면 null 이다. */
export function iconFileProblem(manifest: Pick<Manifest, 'icon'>, files: ReadonlyMap<string, Uint8Array>): string | null {
  if (manifest.icon === undefined) return null;
  const data = files.get(manifest.icon);
  if (!data) return `The icon file ${manifest.icon} is missing`;
  const problem = iconProblem(data);
  return problem ? `${manifest.icon}: ${problem}` : null;
}

/**
 * 묶음에 대한 알림. 거절하지 않고 알리기만 한다. 설명서가 없을 때 한 줄(037 7절 3번: 등록 사이트는 설명서를 권하되 요구하지 않는다),
 * 대표 아이콘이 없을 때 한 줄(036 16절), updates 가 있을 때 한 줄(plugin-source-updates 1절)이다. updates 가 있어도 등록 사이트에 올릴 수 있다.
 * 사이트에서 받아 설치한 것은 그 사이트에서 새 버전을 찾으므로 updates 는 파일, 주소, 폴더로 설치한 것에만 쓰인다는 것을 알린다.
 */
export function bundleNotices(manifest: Pick<Manifest, 'manual' | 'icon'> & { updates?: Manifest['updates'] }): string[] {
  return [
    ...(manifest.manual === undefined ? ['There is no manual (manual in the manifest). The registry site recommends a manual. The plugin can be uploaded without one'] : []),
    ...(manifest.icon === undefined ? ['There is no icon (icon in the manifest). The screen for choosing plugins shows the first letter of the name instead. The plugin can be uploaded without one'] : []),
    ...(manifest.updates !== undefined ? ['The manifest has updates. Copies installed from a registry site get updates from that site, so updates is used only when the package is installed from a file, an address or a folder'] : []),
  ];
}

// ---- ustar ----

const BLOCK = 512;
/** gzip 머리말. 시각 0, 운영체제 "모름"(255)으로 두어 어느 컴퓨터에서 만들어도 머리말이 같게 한다. */
const GZIP_HEADER = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff]);

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

function writeString(buf: Buffer, offset: number, width: number, s: string): void {
  const bytes = Buffer.from(s, 'utf8');
  if (bytes.length > width) throw new BundleError('bad_bundle', `A name in the package is too long: ${s}`);
  bytes.copy(buf, offset);
}

/** 이름이 100바이트를 넘으면 ustar 의 prefix(155바이트)로 나눈다. */
function splitName(p: string): { name: string; prefix: string } {
  if (Buffer.byteLength(p) <= 100) return { name: p, prefix: '' };
  for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) {
    const prefix = p.slice(0, i);
    const name = p.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  throw new BundleError('bad_bundle', `A path in the package is too long: ${p}`);
}

function header(p: string, size: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  const { name, prefix } = splitName(p);
  writeString(h, 0, 100, name);
  writeString(h, 100, 8, octal(0o644, 8));
  writeString(h, 108, 8, octal(0, 8));
  writeString(h, 116, 8, octal(0, 8));
  writeString(h, 124, 12, octal(size, 12));
  writeString(h, 136, 12, octal(0, 12));
  h.fill(0x20, 148, 156);
  h[156] = 0x30; // '0' 보통 파일
  writeString(h, 257, 6, 'ustar\0');
  writeString(h, 263, 2, '00');
  writeString(h, 345, 155, prefix);
  let sum = 0;
  for (const b of h) sum += b;
  writeString(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

/**
 * 파일 목록으로 `.tgz` 를 만든다. 경로의 글자 순서(UTF-16 코드 단위)로 늘어놓고 시각, 권한, 소유자를 고정하므로 같은 node 에서
 * 같은 입력이면 같은 바이트가 나온다. 경로가 플러그인 폴더 안의 상대 경로가 아니면 던진다. manifest 의 검사는 하지 않는다.
 */
export function packBundle(files: Map<string, Uint8Array | string> | Record<string, Uint8Array | string>): Buffer {
  const entries = (files instanceof Map ? [...files.entries()] : Object.entries(files)).map(
    ([p, data]) => [p, typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)] as const,
  );
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: Buffer[] = [];
  const seen = new Set<string>();
  for (const [p, data] of entries) {
    if (!isPluginPath(p)) throw new BundleError('bad_bundle', `This path cannot go into a package: ${JSON.stringify(p)}`);
    if (seen.has(p)) throw new BundleError('bad_bundle', `The same path appears twice: ${p}`);
    seen.add(p);
    parts.push(header(p, data.length), data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  const tar = Buffer.concat(parts);
  const body = zlib.deflateRawSync(tar, { level: 9 });
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(zlib.crc32(tar) >>> 0, 0);
  trailer.writeUInt32LE(tar.length % 0x100000000, 4);
  return Buffer.concat([GZIP_HEADER, body, trailer]);
}

function readString(buf: Buffer, offset: number, width: number): string {
  const slice = buf.subarray(offset, offset + width);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? width : end).toString('utf8');
}

function readOctal(buf: Buffer, offset: number, width: number, what: string): number {
  if (buf[offset] & 0x80) throw new BundleError('bad_bundle', `Could not read the ${what} of the package (base-256 notation is not accepted)`);
  const s = readString(buf, offset, width).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) throw new BundleError('bad_bundle', `The ${what} of the package is not an octal number`);
  return parseInt(s, 8);
}

/** pax 머리말의 "길이 key=value\n" 기록에서 path 를 꺼낸다. */
function paxPath(data: Buffer): string | undefined {
  let found: string | undefined;
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const len = Number(data.subarray(i, space).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0 || i + len > data.length) throw new BundleError('bad_bundle', 'Could not read the pax header of the package');
    const record = data.subarray(space + 1, i + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') found = record.slice(eq + 1);
    i += len;
  }
  return found;
}

/** 묶음 안 경로를 고르게 한다. 앞의 `./` 를 떼고, 폴더 항목의 끝 `/` 를 뗀다. 묶음 밖을 가리키거나 모양이 틀리면 던진다. */
function cleanPath(raw: string, dir: boolean): string {
  let p = raw;
  while (p.startsWith('./')) p = p.slice(2);
  if (dir) p = p.replace(/\/+$/, '');
  if (dir && (p === '' || p === '.')) return '';
  if (!isPluginPath(p)) throw new BundleError('bad_bundle', `A path in the package is not a relative path inside the plugin folder: ${JSON.stringify(raw)}`);
  return p;
}

/**
 * `.tgz` 를 풀어 036 3절의 규칙을 확인한다. 묶음 크기, 풀린 크기, 파일 수, 묶음 밖 경로, 보통 파일이 아닌 항목(링크 같은 것),
 * 같은 경로 둘, 들어갈 수 없는 파일, manifest 검사, 논리 파일과 화면 파일이 있는지, 설명서와 예제 파일(docsProblem), 아이콘 파일
 * (iconFileProblem), 외부 연결의 메시지 표(connectFilesProblem)를 본다. 틀리면
 * 까닭이 든 BundleError 를 던진다.
 * 풀린 크기는 gzip 을 풀면서 한도로 막으므로 아주 크게 부풀리는 묶음도 메모리에 다 풀지 않는다.
 */
export function readBundle(buffer: Uint8Array): Bundle {
  const buf = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (buf.length > BUNDLE_MAX_BYTES) throw new BundleError('too_large', `The package is over ${BUNDLE_MAX_BYTES} bytes (${buf.length} bytes)`);
  // 파일 내용의 합은 BUNDLE_MAX_BYTES 까지이고, 머리말과 채움은 파일마다 1,024 바이트를 넘지 않는다
  const maxTar = BUNDLE_MAX_BYTES + (BUNDLE_MAX_FILES + 8) * BLOCK * 2;
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(buf, { maxOutputLength: maxTar });
  } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new BundleError('too_large', `The unpacked package is over the limit (${BUNDLE_MAX_BYTES} bytes)`);
    }
    throw new BundleError('bad_bundle', `The package is not a gzip file (${(e as Error).message})`);
  }

  const files = new Map<string, Buffer>();
  let total = 0;
  let offset = 0;
  let nextPath: string | undefined;
  let ended = false;
  while (offset + BLOCK <= tar.length) {
    const h = tar.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) {
      ended = true;
      break;
    }
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (readOctal(h, 148, 8, 'checksum') !== sum) throw new BundleError('bad_bundle', 'The header checksum of the package does not match');
    const size = readOctal(h, 124, 12, 'file size');
    const type = String.fromCharCode(h[156]);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new BundleError('bad_bundle', 'The package is cut off in the middle');
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {
      nextPath = paxPath(data) ?? nextPath;
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') {
      nextPath = readString(data, 0, data.length);
      continue;
    }
    const prefix = readString(h, 345, 155);
    const rawName = nextPath ?? (prefix ? `${prefix}/${readString(h, 0, 100)}` : readString(h, 0, 100));
    nextPath = undefined;
    if (type === '5') {
      cleanPath(rawName, true);
      continue;
    }
    if (type !== '0' && type !== '\0') throw new BundleError('bad_bundle', `The package has an entry that is not a regular file: ${rawName}`);
    const p = cleanPath(rawName, false);
    if (files.has(p)) throw new BundleError('bad_bundle', `The package has the same path twice: ${p}`);
    if (files.size + 1 > BUNDLE_MAX_FILES) throw new BundleError('too_large', `The package has more than ${BUNDLE_MAX_FILES} files`);
    total += size;
    if (total > BUNDLE_MAX_BYTES) throw new BundleError('too_large', `The total file size in the package is over ${BUNDLE_MAX_BYTES} bytes`);
    files.set(p, Buffer.from(data));
  }
  if (!ended) throw new BundleError('bad_bundle', 'The package has no end marker');

  const manifestFile = files.get('manifest.json');
  if (!manifestFile) throw new BundleError('bad_bundle', 'The package has no manifest.json');
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestFile.toString('utf8'));
  } catch (e) {
    throw new BundleError('bad_manifest', `manifest.json is not JSON (${(e as Error).message})`);
  }
  const problem = checkManifest(manifest);
  if (problem) throw new BundleError('bad_manifest', problem);
  const m = manifest as Manifest;
  if (!files.has(m.logic)) throw new BundleError('bad_bundle', `The package has no logic file ${m.logic}`);
  if (m.ui !== undefined && !files.has(m.ui)) throw new BundleError('bad_bundle', `The package has no screen file ${m.ui}`);
  const extra = [...files.keys()].filter((p) => !bundlePathAllowed(p, m));
  if (extra.length > 0) {
    throw new BundleError('bad_bundle', `The package has files that cannot go into it: ${extra.join(', ')}. Only include manifest.json, the logic file, files in ui/, LICENSE, README.md, and the files that manual, samples and connect.messages in the manifest point to`);
  }
  const docs = docsProblem(m, files) ?? iconFileProblem(m, files) ?? connectFilesProblem(m, files);
  if (docs) throw new BundleError('bad_bundle', docs);
  return { manifest: m, files, sha256: sha256Hex(buf), size: buf.length };
}

/**
 * 등록 사이트에 올릴 때 묶음에 더 요구하는 것. manifest 의 칸(checkForRegistry)과 LICENSE 파일이다. 문제가 없으면 null 이고, 있으면
 * 등록 사이트의 오류 코드(manifest 의 칸이면 bad_manifest, 파일이면 bad_bundle)와 까닭이다.
 */
export function checkBundleForRegistry(bundle: Bundle): { code: 'bad_manifest' | 'bad_bundle'; message: string } | null {
  const problem = checkForRegistry(bundle.manifest);
  if (problem) return { code: 'bad_manifest', message: problem };
  return bundle.files.has('LICENSE') ? null : { code: 'bad_bundle', message: 'To upload to the site, the package needs a LICENSE file' };
}
