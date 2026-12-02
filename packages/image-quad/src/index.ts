// quad tree 의 조각 계산과 글자 지도(docs/ko/plugins/image-editing.md 4절, 11.1절, 11.5절). 그림의 종류를 모르는 코드다.
// 플러그인은 실행 중에 다른 패키지의 코드를 불러 쓰지 못하므로, SVG 플러그인과 도트 플러그인이 빌드할 때 이 코드를 묶어 넣는다.
// 플러그인 논리 안(QuickJS)에서 돌므로 시각, 난수, 전역 상태를 쓰지 않는다.
//
// 조각 id 는 경로다. 루트가 q 이고 자식은 왼쪽 위 1, 오른쪽 위 2, 왼쪽 아래 3, 오른쪽 아래 4 다. q.2.3 은 "오른쪽 위 조각의
// 왼쪽 아래" 다. 조각은 저장하지 않고 그림의 크기에서 계산한다. 가로와 세로를 각각 반씩 나누므로 정사각형이 아니어도 된다.

/** 그림 단위의 사각형. x, y 는 왼쪽 위이고 y 는 아래로 갈수록 커진다. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 조각을 계산하는 데 필요한 것. depth 는 가장 깊은 단계(루트가 0)다. */
export interface Grid {
  width: number;
  height: number;
  depth: number;
}

export type Quadrant = 1 | 2 | 3 | 4;

export const ROOT = 'q';
export const QUADRANT_WORD: Record<Quadrant, string> = { 1: 'top left', 2: 'top right', 3: 'bottom left', 4: 'bottom right' };
const QUADRANTS: readonly Quadrant[] = [1, 2, 3, 4];
const PIECE = /^q(\.[1-4])*$/;
/** 단계에는 한도를 둔다. 아주 작은 조각 한 변의 하한을 주어도 계산이 끝나게 하려는 것이다. */
const DEPTH_CAP = 30;

/** 가장 작은 조각의 짧은 변이 minSide 보다 작아지지 않는 가장 깊은 단계. 그림이 minSide 보다 작으면 0(루트만)이다. */
export function maxDepth(width: number, height: number, minSide: number): number {
  if (!(width > 0 && height > 0 && minSide > 0)) return 0;
  let d = 0;
  while (d < DEPTH_CAP && Math.min(width, height) / 2 ** (d + 1) >= minSide) d += 1;
  return d;
}

export function makeGrid(width: number, height: number, minSide: number): Grid {
  return { width, height, depth: maxDepth(width, height, minSide) };
}

/** 조각 id 를 경로로 읽는다. 모양이 틀리면 null 이다. 단계가 그림에 맞는지는 보지 않는다(pieceProblem 이 본다). */
export function piecePath(id: unknown): Quadrant[] | null {
  if (typeof id !== 'string' || !PIECE.test(id)) return null;
  return id === ROOT ? [] : (id.slice(2).split('.').map(Number) as Quadrant[]);
}

export function pieceId(path: readonly Quadrant[]): string {
  return path.length === 0 ? ROOT : `${ROOT}.${path.join('.')}`;
}

/** 조각 id 를 이 그림에서 쓸 수 없으면 까닭과 고치는 방법을 적은 문장, 쓸 수 있으면 null. */
export function pieceProblem(grid: Grid, id: unknown): string | null {
  const path = piecePath(id);
  if (!path) {
    return `The piece id ${JSON.stringify(id)} has the wrong shape. The root is q, and children are joined with dots, such as q.1 (top left), q.2 (top right), q.3 (bottom left), q.4 (bottom right)`;
  }
  if (path.length > grid.depth) return `The piece ${id} is at level ${path.length}, but the deepest level in this picture is ${grid.depth}`;
  return null;
}

export const pieceDepth = (id: string): number => (piecePath(id) ?? []).length;

function rectOfPath(grid: Grid, path: readonly Quadrant[]): Rect {
  let x = 0;
  let y = 0;
  let w = grid.width;
  let h = grid.height;
  for (const k of path) {
    w /= 2;
    h /= 2;
    if (k === 2 || k === 4) x += w;
    if (k === 3 || k === 4) y += h;
  }
  return { x, y, w, h };
}

/** 조각의 영역. 이 그림에 없는 조각이면 null 이다. */
export function pieceRect(grid: Grid, id: string): Rect | null {
  const path = piecePath(id);
  if (!path || path.length > grid.depth) return null;
  return rectOfPath(grid, path);
}

export function parentPiece(id: string): string | null {
  const path = piecePath(id);
  if (!path || path.length === 0) return null;
  return pieceId(path.slice(0, -1));
}

/** 부모 안에서의 위치. 루트나 틀린 id 면 null 이다. */
export function quadrantOf(id: string): Quadrant | null {
  const path = piecePath(id);
  return path && path.length > 0 ? path[path.length - 1] : null;
}

/** 자식 조각 넷. 가장 깊은 단계면 빈 목록이다. */
export function childPieces(grid: Grid, id: string): string[] {
  const path = piecePath(id);
  if (!path || path.length >= grid.depth) return [];
  return QUADRANTS.map((k) => pieceId([...path, k]));
}

/** 루트부터 이 조각까지의 조각 id. */
export function pieceChain(id: string): string[] {
  const path = piecePath(id) ?? [];
  return Array.from({ length: path.length + 1 }, (_, i) => pieceId(path.slice(0, i)));
}

/** 넓이가 있는 겹침. 변만 닿은 것은 겹치지 않은 것으로 본다. */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/** 영역을 통째로 담는 가장 작은 조각. 그림 밖으로 나가는 영역이면 루트다. */
export function smallestPieceContaining(grid: Grid, r: Rect): string {
  const path: Quadrant[] = [];
  while (path.length < grid.depth) {
    const next = QUADRANTS.find((k) => contains(rectOfPath(grid, [...path, k]), r));
    if (next === undefined) break;
    path.push(next);
  }
  return pieceId(path);
}

/** 점이 든 가장 깊은 조각. 경계 위의 점은 오른쪽과 아래쪽 조각에 든다. 그림 밖이면 null 이다. */
export function deepestPieceAt(grid: Grid, x: number, y: number): string | null {
  if (!(x >= 0 && y >= 0 && x <= grid.width && y <= grid.height)) return null;
  const path: Quadrant[] = [];
  let r = rectOfPath(grid, path);
  while (path.length < grid.depth) {
    const right = x >= r.x + r.w / 2;
    const down = y >= r.y + r.h / 2;
    path.push(((down ? 2 : 0) + (right ? 1 : 0) + 1) as Quadrant);
    r = rectOfPath(grid, path);
  }
  return pieceId(path);
}

/**
 * 부모 조각의 글자 지도에서 이 조각이 차지하는 칸. 칸 번호는 1부터다. 루트나 틀린 id 면 null 이다.
 * 위아래 단계의 위치를 맞추는 데 쓴다(image-editing.md 4.5절).
 */
export function spanInParent(id: string, cols: number, rows: number): { cols: [number, number]; rows: [number, number] } | null {
  const k = quadrantOf(id);
  if (k === null) return null;
  const half = (n: number, second: boolean): [number, number] => (second ? [Math.floor(n / 2) + 1, n] : [1, Math.floor(n / 2)]);
  return { cols: half(cols, k === 2 || k === 4), rows: half(rows, k === 3 || k === 4) };
}

// --- 글자 지도(11.5절) ---

/** 지도의 한 칸. col, row 는 0부터다. cx, cy 는 칸의 가운데다. */
export interface MapCell {
  col: number;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

/** 자세히 보이는 부품에 붙이는 글자. 지도에서 따로 뜻을 가진 글자(빈 곳, 작은 부품, 글자가 모자람)와 따옴표, 공백은 뺐다. */
export const GLYPHS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789*=%&@$?!~^<>/|(){}[];:,-_';
export const GLYPH_EMPTY = '.';
export const GLYPH_SMALL = '+';
export const GLYPH_OVERFLOW = '#';

/**
 * 영역을 cols × rows 칸으로 나누고 칸마다 글자 하나를 적은 줄 목록을 만든다. topAt 은 그 칸을 덮는 맨 위의 것(키)을 돌려주고
 * 없으면 null 이다. 키마다 무슨 글자를 쓸지는 부르는 쪽이 glyphOf 로 준다.
 */
export function glyphMap(area: Rect, cols: number, rows: number, topAt: (cell: MapCell) => string | null, glyphOf: (key: string) => string, empty = GLYPH_EMPTY): string[] {
  const w = area.w / cols;
  const h = area.h / rows;
  const out: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    let line = '';
    for (let col = 0; col < cols; col += 1) {
      const x = area.x + (col * area.w) / cols;
      const y = area.y + (row * area.h) / rows;
      const key = topAt({ col, row, x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
      line += key === null ? empty : glyphOf(key);
    }
    out.push(line);
  }
  return out;
}

/**
 * 새로 자세히 보이는 것(fresh)에 글자를 붙인다. held 는 위 조각에서 이미 붙인 글자이고 그대로 둔다. 그래서 같은 것은 아래
 * 조각으로 내려가도 같은 글자다. 글자가 모자라면 keep 이 거짓인 것(이 조각과 그 아래에 나오지 않는 것)의 글자를 돌려받아 쓰고,
 * 그래도 모자라면 GLYPH_OVERFLOW 다. 돌려준 지도는 held 를 바꾸지 않은 새 것이다.
 */
export function assignGlyphs(held: ReadonlyMap<string, string>, fresh: readonly string[], keep: (key: string) => boolean, alphabet: string = GLYPHS): Map<string, string> {
  const out = new Map(held);
  const used = new Set(out.values());
  const free = [...alphabet].filter((g) => !used.has(g));
  let reclaimed = false;
  for (const key of fresh) {
    if (out.has(key)) continue;
    if (free.length === 0 && !reclaimed) {
      reclaimed = true;
      for (const [k, g] of [...out]) {
        if (keep(k) || g === GLYPH_OVERFLOW) continue;
        out.delete(k);
        free.push(g);
      }
      free.sort((a, b) => alphabet.indexOf(a) - alphabet.indexOf(b));
    }
    out.set(key, free.shift() ?? GLYPH_OVERFLOW);
  }
  return out;
}
