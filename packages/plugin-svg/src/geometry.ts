// SVG 그림의 부품: 내용의 모양, 숫자와 색 검사, path 읽기, 배치 행렬, 차지하는 영역(image-editing.md 11.2절, 11.3절, 11.6절).
// 플러그인 논리 안(QuickJS)에서 돈다. 시각, 난수, 전역 상태를 쓰지 않는다.
//
// 숫자는 저장할 때 자릿수를 정해 반올림한다(위치와 길이는 소수 셋째 자리, 크기는 넷째 자리). 그래서 같은 값은 언제나 같은 글이다.
// 영역은 도형을 점의 줄로 바꾸어 구한다. 원과 타원은 둘레의 점 32개, 곡선은 구간마다 점 12개다. 곡선의 영역은 어림값이다.
import type { Rect } from '../../image-quad/src/index.ts';

export type ShapeKind = 'rect' | 'circle' | 'ellipse' | 'line' | 'polygon' | 'path';
export const SHAPES: readonly ShapeKind[] = ['rect', 'circle', 'ellipse', 'line', 'polygon', 'path'];
export const SHAPE_WORD: Record<ShapeKind, string> = { rect: 'rectangle', circle: 'circle', ellipse: 'ellipse', line: 'line', polygon: 'polygon', path: 'path' };
/** 도형마다 받는 도형 값의 칸. rect 의 rx 만 빼도 된다(0). */
export const GEO_FIELDS: Record<ShapeKind, readonly string[]> = {
  rect: ['x', 'y', 'w', 'h', 'rx'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polygon: ['points'],
  path: ['d'],
};

export type Vec = [number, number];
/** 배치. move 는 옮김, rotate 는 도(시계 방향), scale 은 가로와 세로의 크기, pivot 은 돌리고 키울 때의 기준점이다. */
export interface Place {
  move: Vec;
  rotate: number;
  scale: Vec;
  pivot: Vec | null;
}
export const IDENTITY: Place = { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null };

export type Geo = Record<string, unknown>;
export interface ShapeContent {
  kind: 'shape';
  name: string;
  parent: string | null;
  order: string;
  shape: ShapeKind;
  geo: Geo;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  opacity: number;
  place: Place;
}
export interface GroupContent {
  kind: 'group';
  name: string;
  parent: string | null;
  order: string;
  opacity: number;
  place: Place;
}
export type PartContent = ShapeContent | GroupContent;

export interface CanvasContent {
  width: number;
  height: number;
  /** 샘플에서 시작했으면 그 샘플. 빈 그림이면 null 이다. */
  source: { sample: string; version: string; digest: string; title: string } | null;
  reason: string;
}

export type NodeAt = { kind: 'region'; x: number; y: number; w: number; h: number } | { kind: 'point'; x: number; y: number } | { kind: 'piece'; piece: string };
export interface NodeContent {
  name: string;
  use: 'label' | 'goal';
  at: NodeAt;
  note: string;
}

/** 부품 수, path 의 d 글자 수, 다각형의 꼭짓점 수의 한도(11.3절). */
export const MAX_PARTS = 2000;
export const MAX_D = 4000;
export const MAX_POINTS = 200;
/** 위치와 길이의 크기 한도. 그림 밖 먼 곳의 값은 실수로 본다. */
export const MAX_COORD = 100000;
/** 그림의 너비와 높이. 1 에서 이 값까지의 정수다. */
export const MAX_SIDE = 4096;
/** 가장 작은 조각 한 변의 하한(그림 단위). */
export const MIN_PIECE_SIDE = 8;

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
/** 저장한 숫자를 글로 적는다. */
export const fmt = (v: number) => String(r4(v));
/** 계산한 영역을 글로 적는다(소수 첫째 자리). */
export const fmt1 = (v: number) => String(roundTo(v, 10));

export function numInput(v: unknown, what: string, opts: { min?: number; max?: number; positive?: boolean; nonNegative?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${what} must be a number (write it without quotes). Got: ${JSON.stringify(v) ?? 'nothing'}`);
  const min = opts.min ?? -MAX_COORD;
  const max = opts.max ?? MAX_COORD;
  if (v < min || v > max) throw new Reject('INVALID_INPUT', `${what} must be between ${min} and ${max}. Got: ${v}`);
  if (opts.positive && !(v > 0)) throw new Reject('INVALID_INPUT', `${what} must be greater than 0. Got: ${v}`);
  if (opts.nonNegative && v < 0) throw new Reject('INVALID_INPUT', `${what} must be 0 or more. Got: ${v}`);
  return r3(v);
}

/** [x, y] 나 { x, y } 를 받는다. */
export function vecInput(v: unknown, what: string): Vec {
  let pair: unknown[] | null = null;
  if (Array.isArray(v) && v.length === 2) pair = v;
  else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === 'x,y') pair = [(v as { x: unknown }).x, (v as { y: unknown }).y];
  if (!pair) throw new Reject('INVALID_INPUT', `${what} must be two numbers like [x, y]. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return [numInput(pair[0], `x of ${what}`), numInput(pair[1], `y of ${what}`)];
}

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/;
/** 색은 #rgb, #rrggbb, #rrggbbaa 와 없음(null 이나 "none")만 받는다. 소문자로 저장한다. */
export function colorInput(v: unknown, what: string): string | null {
  if (v === null || v === 'none') return null;
  if (typeof v === 'string' && COLOR.test(v.trim().toLowerCase())) return v.trim().toLowerCase();
  throw new Reject('INVALID_INPUT', `${what} must be a color like #rgb, #rrggbb or #rrggbbaa, or no color ("none" or null). Color names (like red) are not accepted. Got: ${JSON.stringify(v) ?? 'nothing'}`);
}
export const isColor = (v: unknown): boolean => v === null || (typeof v === 'string' && COLOR.test(v));

// --- path 의 d(11.3절) ---

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };
const TOKEN = /([MmLlHhVvCcSsQqTtZzAa])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)|(.)/g;

/**
 * d 를 읽어 절대 위치의 정해진 모양으로 다시 적는다. 명령은 대문자이고, 명령마다 글자를 다시 적고, 숫자는 소수 셋째 자리까지다.
 * 받는 명령은 M L H V C S Q T Z 와 그 소문자다. 원호(A)는 영역 계산이 복잡해 받지 않는다.
 */
export function normalizePath(d: unknown): { d: string } | { problem: string } {
  if (typeof d !== 'string' || d.trim() === '') return { problem: 'The d of a path must be text that is not empty. Example: "M 10 10 L 30 10 Q 40 20 30 30 Z"' };
  if (d.length > MAX_D) return { problem: `The d of a path is longer than ${MAX_D} characters (${d.length}). Split the path into several parts` };
  const tokens: Array<string | number> = [];
  for (const m of d.matchAll(TOKEN)) {
    if (m[1]) tokens.push(m[1]);
    else if (m[2]) tokens.push(Number(m[2]));
    else if (m[4]) return { problem: `The d of a path has a character that cannot be read: "${m[4]}". Use only command letters (M L H V C S Q T Z), numbers, spaces and commas` };
  }
  const out: string[] = [];
  let i = 0;
  let cur: Vec = [0, 0];
  let start: Vec = [0, 0];
  let first = true;
  while (i < tokens.length) {
    const t = tokens[i];
    if (typeof t !== 'string') return { problem: `The d of a path goes on with the number ${t} and no command letter. Write a command letter (such as M, L or C) before the numbers` };
    i += 1;
    const up = t.toUpperCase();
    if (up === 'A') return { problem: 'Arcs (A, a) are not accepted yet. Write the same shape with C (cubic curve) or Q (quadratic curve). A half circle can be written with two C commands' };
    if (first && up !== 'M') return { problem: 'The d of a path starts with M (start point)' };
    const rel = t !== up;
    if (up === 'Z') {
      out.push('Z');
      cur = start;
      continue;
    }
    let cmd = up;
    let groups = 0;
    while (i < tokens.length && typeof tokens[i] === 'number') {
      const n = ARGS[cmd];
      const args = tokens.slice(i, i + n);
      if (args.length < n || args.some((a) => typeof a !== 'number')) return { problem: `The ${t} command of a path needs numbers in groups of ${ARGS[up]}` };
      i += n;
      const nums = (args as number[]).map((v) => {
        if (!Number.isFinite(v) || Math.abs(v) > MAX_COORD) return NaN;
        return v;
      });
      if (nums.some((v) => Number.isNaN(v))) return { problem: `Numbers in a path must be between -${MAX_COORD} and ${MAX_COORD}` };
      let abs: number[];
      if (cmd === 'H') abs = [r3(rel ? cur[0] + nums[0] : nums[0])];
      else if (cmd === 'V') abs = [r3(rel ? cur[1] + nums[0] : nums[0])];
      else abs = nums.map((v, k) => r3(rel ? v + cur[k % 2] : v));
      out.push(`${cmd} ${abs.map(fmt).join(' ')}`);
      if (cmd === 'H') cur = [abs[0], cur[1]];
      else if (cmd === 'V') cur = [cur[0], abs[0]];
      else cur = [abs[abs.length - 2], abs[abs.length - 1]];
      if (cmd === 'M') {
        start = cur;
        cmd = 'L'; // M 뒤에 이어진 숫자 쌍은 L 이다
      }
      groups += 1;
      first = false;
    }
    if (groups === 0) return { problem: `The ${t} command of a path has no numbers after it` };
  }
  if (out.length === 0) return { problem: 'The d of a path has no commands' };
  const norm = out.join(' ');
  if (norm.length > MAX_D) return { problem: `Written in absolute positions, the d of the path is longer than ${MAX_D} characters (${norm.length}). Split the path into several parts` };
  return { d: norm };
}

// --- 점의 줄(outline) ---

/** 점의 줄 하나. closed 는 처음과 끝을 잇는지다. */
export interface Subpath {
  pts: Vec[];
  closed: boolean;
}

const CURVE_STEPS = 12;
const ROUND_STEPS = 32;

/** 정해진 모양으로 다시 적은 d 를 점의 줄로 바꾼다. */
function pathOutline(d: string): Subpath[] {
  const t = d.split(' ');
  const subs: Subpath[] = [];
  let curSub: Subpath | null = null;
  let cur: Vec = [0, 0];
  let start: Vec = [0, 0];
  let lastC: Vec | null = null; // S 가 되비출 앞 C 의 둘째 조절점
  let lastQ: Vec | null = null; // T 가 되비출 앞 Q 의 조절점
  let i = 0;
  const num = () => Number(t[i++]);
  const push = (p: Vec) => {
    if (!curSub) {
      curSub = { pts: [cur], closed: false };
      subs.push(curSub);
    }
    curSub.pts.push(p);
  };
  const cubic = (a: Vec, b: Vec, e: Vec) => {
    for (let k = 1; k <= CURVE_STEPS; k += 1) {
      const u = k / CURVE_STEPS;
      const v = 1 - u;
      push([v * v * v * cur[0] + 3 * v * v * u * a[0] + 3 * v * u * u * b[0] + u * u * u * e[0], v * v * v * cur[1] + 3 * v * v * u * a[1] + 3 * v * u * u * b[1] + u * u * u * e[1]]);
    }
  };
  const quad = (a: Vec, e: Vec) => {
    for (let k = 1; k <= CURVE_STEPS; k += 1) {
      const u = k / CURVE_STEPS;
      const v = 1 - u;
      push([v * v * cur[0] + 2 * v * u * a[0] + u * u * e[0], v * v * cur[1] + 2 * v * u * a[1] + u * u * e[1]]);
    }
  };
  while (i < t.length) {
    const c = t[i++];
    let nextC: Vec | null = null;
    let nextQ: Vec | null = null;
    if (c === 'M') {
      cur = [num(), num()];
      start = cur;
      curSub = { pts: [cur], closed: false };
      subs.push(curSub);
    } else if (c === 'L') {
      const p: Vec = [num(), num()];
      push(p);
      cur = p;
    } else if (c === 'H') {
      const p: Vec = [num(), cur[1]];
      push(p);
      cur = p;
    } else if (c === 'V') {
      const p: Vec = [cur[0], num()];
      push(p);
      cur = p;
    } else if (c === 'C' || c === 'S') {
      const a: Vec = c === 'C' ? [num(), num()] : lastC ? [2 * cur[0] - lastC[0], 2 * cur[1] - lastC[1]] : cur;
      const b: Vec = [num(), num()];
      const e: Vec = [num(), num()];
      cubic(a, b, e);
      cur = e;
      nextC = b;
    } else if (c === 'Q' || c === 'T') {
      const a: Vec = c === 'Q' ? [num(), num()] : lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur;
      const e: Vec = [num(), num()];
      quad(a, e);
      cur = e;
      nextQ = a;
    } else if (c === 'Z') {
      if (curSub) curSub.closed = true;
      cur = start;
      curSub = null;
    }
    lastC = nextC;
    lastQ = nextQ;
  }
  return subs;
}

const n = (v: unknown) => v as number;

/** 도형을 점의 줄로 바꾼다. 배치는 적용하지 않은 값이다. */
export function outline(shape: ShapeKind, geo: Geo): Subpath[] {
  if (shape === 'rect') {
    const [x, y, w, h] = [n(geo.x), n(geo.y), n(geo.w), n(geo.h)];
    return [{ closed: true, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] }];
  }
  if (shape === 'circle' || shape === 'ellipse') {
    const rx = shape === 'circle' ? n(geo.r) : n(geo.rx);
    const ry = shape === 'circle' ? n(geo.r) : n(geo.ry);
    const pts: Vec[] = [];
    for (let k = 0; k < ROUND_STEPS; k += 1) {
      const a = (Math.PI * 2 * k) / ROUND_STEPS;
      pts.push([n(geo.cx) + rx * Math.cos(a), n(geo.cy) + ry * Math.sin(a)]);
    }
    return [{ closed: true, pts }];
  }
  if (shape === 'line') return [{ closed: false, pts: [[n(geo.x1), n(geo.y1)], [n(geo.x2), n(geo.y2)]] }];
  if (shape === 'polygon') return [{ closed: true, pts: (geo.points as Vec[]).map((p) => [p[0], p[1]] as Vec) }];
  return pathOutline(String(geo.d));
}

// --- 배치 행렬 ---

/** 2차원 어파인 행렬 [a, b, c, d, e, f]. 점 (x, y) 는 (a x + c y + e, b x + d y + f) 로 간다(SVG 의 matrix 와 같다). */
export type Mat = [number, number, number, number, number, number];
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

export const isIdentityTurn = (p: Place) => p.rotate === 0 && p.scale[0] === 1 && p.scale[1] === 1;
export const isIdentity = (p: Place) => isIdentityTurn(p) && p.move[0] === 0 && p.move[1] === 0;

/** 배치를 행렬로. 옮김(기준점으로 옮김(돌림(크기(기준점을 원점으로 옮김(점))))) 이다. SVG 의 transform 글과 같은 순서다. */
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

/**
 * 행렬을 배치로 되돌린다. 돌림과 크기만으로 나타낼 수 없는 행렬(가로세로 크기가 다르고 돌림이 섞여 비뚤어진 것)이면 null 이다.
 * pivot 은 돌리거나 키울 때 쓸 기준점이다. 돌림도 크기도 없으면 기준점은 keepPivot 을 그대로 둔다.
 */
export function placeFromMatrix(m: Mat, pivot: Vec, keepPivot: Vec | null): Place | null {
  const [a, b, c, d, e, f] = m;
  const sx = Math.hypot(a, b);
  if (sx < 1e-9) return null;
  const t = Math.atan2(b, a);
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const sy = -c * sin + d * cos;
  const size = Math.max(sx, Math.abs(sy), 1);
  if (Math.abs(c + sin * sy) > 1e-6 * size || Math.abs(d - cos * sy) > 1e-6 * size || Math.abs(sy) < 1e-9) return null;
  let rotate = r3((t * 180) / Math.PI);
  if (rotate === -180) rotate = 180;
  const scale: Vec = [r4(sx), r4(sy)];
  if (rotate === 0 && scale[0] === 1 && scale[1] === 1) return { move: [r3(e), r3(f)], rotate: 0, scale: [1, 1], pivot: keepPivot };
  const q: Place = { move: [0, 0], rotate, scale, pivot };
  const base = placeMatrix(q, pivot);
  return { move: [r3(e - base[4]), r3(f - base[5])], rotate, scale, pivot };
}

// --- 영역 ---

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

export function union(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
export const center = (r: Rect): Vec => [r3(r.x + r.w / 2), r3(r.y + r.h / 2)];
/** 행렬이 길이를 늘이는 가장 큰 비율. 선 굵기를 영역에 더할 때 쓴다. */
export const stretch = (m: Mat) => Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));

/** 점이 점의 줄로 둘러싼 곳 안에 드는지(홀짝 규칙). 칠한 도형을 지도에 그릴 때 쓴다. */
export function insideFill(subs: Subpath[], x: number, y: number): boolean {
  let inside = false;
  for (const s of subs) {
    const pts = s.pts;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** 점에서 점의 줄의 변까지 거리가 lim 이하인지. 선과 작은 면을 지도에 그릴 때 쓴다. */
export function nearEdge(subs: Subpath[], x: number, y: number, lim: number): boolean {
  for (const s of subs) {
    const pts = s.pts;
    const m = s.closed ? pts.length : pts.length - 1;
    if (pts.length === 1 && Math.hypot(x - pts[0][0], y - pts[0][1]) <= lim) return true;
    for (let i = 0; i < m; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
      if (Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)) <= lim) return true;
    }
  }
  return false;
}

// --- 내용 검사(validate 가 쓴다) ---

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
const vec = (v: unknown) => Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]);

export function placeProblem(p: unknown): string | null {
  const x = p as Place;
  if (!x || typeof x !== 'object') return 'The placement (place) is missing';
  if (!vec(x.move) || !finite(x.rotate) || !vec(x.scale) || !(x.pivot === null || vec(x.pivot))) return 'The numbers in the placement (place) are wrong';
  if (x.scale[0] === 0 || x.scale[1] === 0) return 'The scale of a placement must not be 0';
  if (x.pivot === null && !isIdentityTurn(x)) return 'A rotated or scaled placement needs an anchor point (pivot)';
  return null;
}

/** 도형 값이 맞는지. 맞으면 null. */
export function geoProblem(shape: ShapeKind, geo: Geo): string | null {
  if (!geo || typeof geo !== 'object') return 'The shape values (geo) are missing';
  const keys = Object.keys(geo).sort().join();
  if (keys !== [...GEO_FIELDS[shape]].sort().join()) return `The shape value fields of the ${SHAPE_WORD[shape]} do not match (${keys})`;
  if (shape === 'polygon') {
    const pts = geo.points;
    if (!Array.isArray(pts) || pts.length < 3 || pts.length > MAX_POINTS || !pts.every(vec)) return `A polygon needs 3 to ${MAX_POINTS} corner points, each one [x, y]`;
    return null;
  }
  if (shape === 'path') {
    const norm = normalizePath(geo.d);
    if ('problem' in norm) return norm.problem;
    if (norm.d !== geo.d) return 'The d of the path is not in the normalized form';
    return null;
  }
  for (const k of GEO_FIELDS[shape]) if (!finite(geo[k])) return `${k} of the ${SHAPE_WORD[shape]} is not a number`;
  if (shape === 'rect' && !(n(geo.w) > 0 && n(geo.h) > 0 && n(geo.rx) >= 0)) return 'The width and height of a rectangle must be greater than 0, and the corner radius must be 0 or more';
  if (shape === 'circle' && !(n(geo.r) > 0)) return 'The radius of a circle must be greater than 0';
  if (shape === 'ellipse' && !(n(geo.rx) > 0 && n(geo.ry) > 0)) return 'The radii of an ellipse must be greater than 0';
  return null;
}

export function partProblem(c: unknown): string | null {
  const p = c as PartContent;
  if (!p || typeof p !== 'object') return 'The part has no content';
  if (typeof p.name !== 'string' || typeof p.order !== 'string' || p.order === '') return 'The name or the order value of the part is wrong';
  if (!(p.parent === null || typeof p.parent === 'string')) return 'The parent of the part is wrong';
  if (typeof p.opacity !== 'number' || !(p.opacity >= 0 && p.opacity <= 1)) return 'Opacity must be between 0 and 1';
  const pp = placeProblem(p.place);
  if (pp) return pp;
  if (p.kind === 'group') return null;
  if (p.kind !== 'shape' || !SHAPES.includes(p.shape)) return 'The kind of the part is wrong';
  const gp = geoProblem(p.shape, p.geo);
  if (gp) return gp;
  if (!isColor(p.fill) || !isColor(p.stroke)) return 'A color is wrong';
  if (p.shape === 'line' && (p.fill !== null || p.stroke === null)) return 'A line has no fill and needs a stroke color';
  if (p.fill === null && p.stroke === null) return 'Both the fill and the stroke color are missing';
  if (typeof p.strokeWidth !== 'number' || !(p.strokeWidth > 0 && p.strokeWidth <= 1000)) return 'Stroke width must be greater than 0 and at most 1000';
  return null;
}
