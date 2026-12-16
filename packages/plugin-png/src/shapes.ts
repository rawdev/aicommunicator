// PNG 그림의 모양과 숫자: 한도, 숫자와 색 검사, 배치 행렬, 모양의 사각형, PNG 머리 읽기, 고른 모양의 이름
// (docs/ko/plugins/png-editing.md 3절, 4절, 5.1절). 플러그인 논리 안(QuickJS)에서 돈다. 시각, 난수, 전역 상태를 쓰지 않는다.
//
// 논리는 픽셀을 풀지 않는다(QuickJS 안에서 PNG 를 푸는 데 5.6초가 걸렸고 그동안 코어가 멈춘다, 2절). 그림 파일과 고른 모양은 base64 글로 지니고
// 앞의 33 바이트만 풀어 PNG 표지와 너비와 높이를 읽는다.
// 숫자는 저장할 때 자릿수를 정해 반올림한다(위치는 소수 셋째 자리, 크기는 넷째 자리, 행렬은 여섯째 자리). 그래서 같은 값은 언제나 같은 글이다.
import type { Rect } from '../../image-quad/src/index.ts';
import type { Mat, Shape } from './draw.js';

export type { Adjust, Mat, PlacedShape, Shape } from './draw.js';
export type Vec = [number, number];

/** 배치. move 는 옮김, rotate 는 도(시계 방향), scale 은 가로와 세로의 크기, pivot 은 돌리고 키울 때의 기준점(조각 안쪽 위치)이다. */
export interface Place {
  move: Vec;
  rotate: number;
  scale: Vec;
  pivot: Vec | null;
}
export const IDENTITY: Place = { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null };

// --- 한도(3.3절) ---

/** 그림 파일 하나의 바이트. */
export const MAX_IMAGE_BYTES = 4194304;
/** 그림판과 그림 파일의 긴 변. 너비와 높이는 1 에서 이 값까지의 정수다. */
export const MAX_SIDE = 4096;
export const MAX_IMAGES = 20;
export const MAX_PIECES = 200;
export const MAX_REGIONS = 200;
/** 조각 하나의 보이는 곳(clip)과 지운 곳(holes). */
export const MAX_CLIP = 8;
export const MAX_HOLES = 40;
/** 다각형의 꼭짓점. */
export const MAX_POINTS = 400;
/** 고른 모양(mask) 하나의 data 글자 수. */
export const MAX_MASK_CHARS = 800000;
/** 상태 전체의 data 글자 합. 그림 파일과, 조각과 영역에 든 고른 모양을 든 곳마다 더한다. */
export const MAX_DATA_CHARS = 7000000;
/** 위치의 크기 한도. 그림판 밖 먼 곳의 값은 실수로 본다. */
export const MAX_COORD = 100000;
/** 구역 한 변의 하한(8절). */
export const QUAD_MIN_SIDE = 64;
/** 자동 영역은 이만큼만 남긴다(5.2절). */
export const MAX_AUTO_REGIONS = 5;

// --- 그림 파일의 형식과 작업의 파일(13절) ---

/** 작업의 파일 id(코어 파일 계약). record 에는 이 글 값 그대로 둔다. */
export const FILE_ID = /^file-[1-9][0-9]*$/;
/** 그림 파일의 형식. 코어의 resvg 가 그리는 것만 받는다. WebP 는 그리지 못해 받지 않고 화면이 PNG 로 바꿔 넣는다(13.2절). */
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif'] as const;
export type ImageMime = (typeof IMAGE_MIMES)[number];
export const isImageMime = (v: unknown): v is ImageMime => typeof v === 'string' && (IMAGE_MIMES as readonly string[]).includes(v);
/** media type 에서 매개변수(; charset=...)를 빼고 소문자로 적는다. image/jpg 는 image/jpeg 로 본다. */
export function mimeOf(v: unknown): string {
  const t = typeof v === 'string' ? v.split(';')[0].trim().toLowerCase() : '';
  return t === 'image/jpg' ? 'image/jpeg' : t;
}
/** 형식의 이름(읽는 글에 쓴다). */
export const MIME_WORD: Record<string, string> = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP' };
/** 형식의 확장자(이름을 주지 않았을 때의 파일 이름). */
export const MIME_EXT: Record<ImageMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' };

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

// --- 숫자와 글 ---

const roundTo = (v: number, k: number) => {
  const r = Math.round(v * k) / k;
  return r === 0 ? 0 : r;
};
/** 위치와 길이를 저장할 때의 자릿수. */
export const r3 = (v: number) => roundTo(v, 1000);
/** 크기(scale)를 저장할 때의 자릿수. */
export const r4 = (v: number) => roundTo(v, 10000);
/** 행렬을 저장할 때의 자릿수. */
export const r6 = (v: number) => roundTo(v, 1000000);
/** 저장한 숫자를 글로 적는다. */
export const fmt = (v: number) => String(r4(v));
/** 계산한 사각형을 글로 적는다(소수 첫째 자리). */
export const fmt1 = (v: number) => String(roundTo(v, 10));

export function numInput(v: unknown, what: string, opts: { min?: number; max?: number; positive?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${what} must be a number (write it without quotes). Received: ${JSON.stringify(v) ?? 'nothing'}`);
  const min = opts.min ?? -MAX_COORD;
  const max = opts.max ?? MAX_COORD;
  if (v < min || v > max) throw new Reject('INVALID_INPUT', `${what} must be from ${min} to ${max}. Received: ${v}`);
  if (opts.positive && !(v > 0)) throw new Reject('INVALID_INPUT', `${what} must be greater than 0. Received: ${v}`);
  return r3(v);
}

/** [x, y] 나 { x, y } 를 받는다. */
export function vecInput(v: unknown, what: string): Vec {
  let pair: unknown[] | null = null;
  if (Array.isArray(v) && v.length === 2) pair = v;
  else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === 'x,y') pair = [(v as { x: unknown }).x, (v as { y: unknown }).y];
  if (!pair) throw new Reject('INVALID_INPUT', `${what} is two numbers in the form [x, y]. Received: ${JSON.stringify(v) ?? 'nothing'}`);
  return [numInput(pair[0], `x of ${what}`), numInput(pair[1], `y of ${what}`)];
}

export function boolInput(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new Reject('INVALID_INPUT', `${what} must be true or false (write it without quotes). Received: ${JSON.stringify(v) ?? 'nothing'}`);
  return v;
}

/** 색은 #rgb 나 #rrggbb 를 받아 소문자 #rrggbb 로 저장한다. 그리는 코드(draw.js)가 이 모양만 받는다. */
export function colorInput(v: unknown, what: string): string {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (/^#[0-9a-f]{6}$/.test(t)) return t;
  if (/^#[0-9a-f]{3}$/.test(t)) return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`;
  throw new Reject('INVALID_INPUT', `${what} is a color in the form #rrggbb or #rgb. Color names (such as red) and colors with transparency are not accepted. Received: ${JSON.stringify(v) ?? 'nothing'}`);
}
export const isColor = (v: unknown): boolean => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v);

// --- 배치 행렬 ---

/** 점 (x, y) 는 (a x + c y + e, b x + d y + f) 로 간다(SVG 의 matrix 와 같다). */
export const UNIT: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, k: Mat): Mat {
  return [m[0] * k[0] + m[2] * k[1], m[1] * k[0] + m[3] * k[1], m[0] * k[2] + m[2] * k[3], m[1] * k[2] + m[3] * k[3], m[0] * k[4] + m[2] * k[5] + m[4], m[1] * k[4] + m[3] * k[5] + m[5]];
}
export const apply = (m: Mat, p: Vec): Vec => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
export function invert(m: Mat): Mat | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const [a, b, c, d, e, f] = m;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}
export const roundMat = (m: Mat): Mat => m.map(r6) as Mat;
export const isUnit = (m: Mat | null | undefined) => !m || (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0);

export const isIdentityTurn = (p: Place) => p.rotate === 0 && p.scale[0] === 1 && p.scale[1] === 1;
export const isIdentity = (p: Place) => isIdentityTurn(p) && p.move[0] === 0 && p.move[1] === 0;

/** 배치를 행렬로. 옮김(move) · 옮김(pivot) · 돌림 · 크기 · 옮김(-pivot) 이다. aic.svg 의 part.place 와 같은 순서다. */
export function placeMatrix(p: Place, pivot: Vec): Mat {
  const t = (p.rotate * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const [sx, sy] = p.scale;
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  return [a, b, c, d, pivot[0] + p.move[0] - (a * pivot[0] + c * pivot[1]), pivot[1] + p.move[1] - (b * pivot[0] + d * pivot[1])];
}

// --- 사각형 ---

export function boxOf(points: Vec[]): Rect | null {
  if (points.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const corners = (r: Rect): Vec[] => [
  [r.x, r.y],
  [r.x + r.w, r.y],
  [r.x + r.w, r.y + r.h],
  [r.x, r.y + r.h],
];

/** 행렬로 옮긴 사각형을 감싸는 사각형. */
export const mapRect = (m: Mat, r: Rect): Rect => boxOf(corners(r).map((p) => apply(m, p)))!;

/** 겹친 곳. 넓이가 없으면 null 이다. */
export function intersect(a: Rect, b: Rect): Rect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

export const center = (r: Rect): Vec => [r3(r.x + r.w / 2), r3(r.y + r.h / 2)];
export const roundRect = (r: Rect): Rect => ({ x: r3(r.x), y: r3(r.y), w: r3(r.w), h: r3(r.h) });

/** 모양을 감싸는 사각형(모양이 놓인 곳의 위치). */
export function shapeBox(s: Shape): Rect {
  if (s.kind === 'rect' || s.kind === 'mask') return { x: s.x, y: s.y, w: s.w, h: s.h };
  if (s.kind === 'ellipse') return { x: s.cx - s.rx, y: s.cy - s.ry, w: 2 * s.rx, h: 2 * s.ry };
  return boxOf(s.points)!;
}

/** 조각에 놓인 모양을 조각 안쪽 위치에서 감싸는 사각형. 다각형은 꼭짓점을 옮겨 감싸고, 나머지는 사각형의 네 꼭짓점을 옮긴다. */
export function placedBox(s: Shape & { m: Mat | null }): Rect {
  if (isUnit(s.m)) return shapeBox(s);
  if (s.kind === 'polygon') return boxOf(s.points.map((p) => apply(s.m!, p)))!;
  return mapRect(s.m!, shapeBox(s));
}

// --- PNG 머리(4절) ---

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** base64 글 앞의 n 바이트를 푼다. 글이 모자라면 있는 만큼이다. */
function headBytes(data: string, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 3 < data.length && out.length < n; i += 4) {
    const v = (B64.indexOf(data[i]) << 18) | (B64.indexOf(data[i + 1]) << 12) | (Math.max(0, B64.indexOf(data[i + 2])) << 6) | Math.max(0, B64.indexOf(data[i + 3]));
    out.push((v >> 16) & 255);
    if (data[i + 2] !== '=') out.push((v >> 8) & 255);
    if (data[i + 3] !== '=') out.push(v & 255);
  }
  return out.slice(0, n);
}

/** PNG 의 CRC(IHDR 조각이 깨졌는지 본다). 17 바이트만 계산하므로 표 없이 비트마다 계산한다. */
function crc32(bytes: number[]): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

const u32 = (b: number[], at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

/** 파일의 앞 바이트로 짐작한 종류(관사를 붙인 영어). PNG 가 아닌 파일을 거절할 때 무엇인지 알린다. */
function kindOf(b: number[]): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'a JPEG file';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'a GIF file';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'a WebP file';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'a BMP file';
  if (b[0] === 0x3c) return 'an SVG or text file';
  return null;
}

export interface PngHead {
  width: number;
  height: number;
  /** 파일의 바이트 수(base64 길이에서 계산). */
  bytes: number;
}

/**
 * base64 글을 PNG 로 보고 머리를 읽는다. 글자는 base64 의 것만 받고, 앞의 33 바이트(표지 8, IHDR 25)를 풀어 너비와 높이를 얻는다.
 * maxChars 를 넘는 글과 MAX_IMAGE_BYTES 를 넘는 파일, 너비나 높이가 1 에서 MAX_SIDE 밖인 그림은 거절한다.
 */
export function pngHead(data: unknown, what: string, maxChars: number): PngHead {
  if (typeof data !== 'string' || data === '') throw new Reject('INVALID_INPUT', `${what} must be the base64 text of a PNG file`);
  if (/^data:/i.test(data)) throw new Reject('INVALID_INPUT', `Remove the data: prefix at the start of ${what} and send only the base64 text`);
  if (data.length > maxChars) throw new Reject('INVALID_INPUT', `${what} is longer than ${maxChars} characters (${data.length} characters)`);
  // 글 전체를 한 번 훑는다. 틀린 글자 하나를 찾는 식이라 되짚기가 없다
  if (data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(data)) {
    throw new Reject('INVALID_INPUT', `${what} must contain only base64 characters (A-Z, a-z, 0-9, +, / and = at the end), and its length must be a multiple of 4. Do not put in line breaks or spaces`);
  }
  const eq = data.indexOf('=');
  if (eq !== -1 && (eq < data.length - 2 || (eq === data.length - 2 && data[data.length - 1] !== '='))) throw new Reject('INVALID_INPUT', `= in ${what} may appear only at the end`);
  const bytes = (data.length / 4) * 3 - (eq === -1 ? 0 : data.length - eq);
  if (bytes > MAX_IMAGE_BYTES) throw new Reject('INVALID_INPUT', `An image file can be up to 4MB, ${MAX_IMAGE_BYTES} bytes. The file received is ${bytes} bytes`);
  const b = headBytes(data, 33);
  if (!SIGNATURE.every((v, i) => b[i] === v)) {
    const kind = kindOf(b);
    throw new Reject('INVALID_INPUT', `Only PNG files are accepted (${what}${kind ? ` is ${kind}` : ' does not start with the PNG signature'})`);
  }
  if (b.length < 33) throw new Reject('INVALID_INPUT', `The PNG file in ${what} is too short (${bytes} bytes)`);
  const type = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (u32(b, 8) !== 13 || type !== 'IHDR' || crc32(b.slice(12, 29)) !== u32(b, 29)) throw new Reject('INVALID_INPUT', `Could not read the PNG header (IHDR) of ${what}. Check whether the file is damaged`);
  const width = u32(b, 16);
  const height = u32(b, 20);
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new Reject('INVALID_INPUT', `The width and height of a picture must be 1 to ${MAX_SIDE} pixels (${what} is ${width}×${height})`);
  return { width, height, bytes };
}

/** base64 글의 바이트 수. */
export function bytesOf(data: string): number {
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - pad;
}

/** 고른 모양의 이름. mk 뒤에 FNV-1a 32비트 값의 16진수 8자, -, 글자 수의 36진수다(3.2절). 같은 data 면 같은 이름이다. */
export function maskKey(data: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `mk${(h >>> 0).toString(16).padStart(8, '0')}-${data.length.toString(36)}`;
}
export const MASK_KEY = /^mk[0-9a-f]{8}-[0-9a-z]+$/;

// --- 모양 검사(validate 가 쓴다) ---

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
const vec = (v: unknown) => Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]);

/** 저장된 모양이 맞는지. 맞으면 null. 고른 모양의 data 는 이름의 글자 수와 같은지만 본다(PNG 검사는 받을 때 했다). */
export function shapeProblem(s: unknown, withData = true): string | null {
  const x = s as Record<string, unknown>;
  if (!x || typeof x !== 'object') return 'The shape is missing';
  if (x.kind === 'rect') return finite(x.x) && finite(x.y) && finite(x.w) && finite(x.h) && (x.w as number) > 0 && (x.h as number) > 0 ? null : 'The values of the rectangle are wrong';
  if (x.kind === 'ellipse') return finite(x.cx) && finite(x.cy) && finite(x.rx) && finite(x.ry) && (x.rx as number) > 0 && (x.ry as number) > 0 ? null : 'The values of the ellipse are wrong';
  if (x.kind === 'polygon') return Array.isArray(x.points) && x.points.length >= 3 && x.points.length <= MAX_POINTS && x.points.every(vec) ? null : `A polygon has 3 to ${MAX_POINTS} points, each [x, y]`;
  if (x.kind === 'mask') {
    if (!finite(x.x) || !finite(x.y) || !Number.isInteger(x.w) || !Number.isInteger(x.h) || (x.w as number) < 1 || (x.h as number) < 1 || (x.w as number) > MAX_SIDE || (x.h as number) > MAX_SIDE) return 'The position or size of the selection shape is wrong';
    if (typeof x.key !== 'string' || !MASK_KEY.test(x.key)) return 'The name (key) of the selection shape is wrong';
    if (!withData) return null;
    if (typeof x.data !== 'string' || x.data.length.toString(36) !== x.key.split('-')[1]) return 'The data of the selection shape does not match its name (key)';
    return null;
  }
  return 'The kind of a shape is one of rect, ellipse, polygon, mask';
}

export function matProblem(m: unknown): string | null {
  if (m === null) return null;
  return Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number' && Number.isFinite(v)) ? null : 'The matrix (m) of a shape is null or six numbers';
}

export function placeProblem(p: unknown): string | null {
  const x = p as Place;
  if (!x || typeof x !== 'object') return 'The placement (place) is missing';
  if (!vec(x.move) || !finite(x.rotate) || !vec(x.scale) || !(x.pivot === null || vec(x.pivot))) return 'A number in the placement (place) is wrong';
  if (x.scale[0] === 0 || x.scale[1] === 0) return 'The scale of a placement must not be 0';
  if (x.pivot === null && !isIdentityTurn(x)) return 'A placement that rotates or scales needs a pivot (pivot)';
  return null;
}
