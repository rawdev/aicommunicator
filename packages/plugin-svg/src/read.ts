// AI 가 read_concept 로 읽는 글(image-editing.md 11.4절, 11.5절). 범위 없이 읽으면 개요와 루트 조각, 조각 id 면 그 조각,
// 부품 id 면 그 부품, node id 면 그 node 다.
//
// 조각 하나에서 자세히 보이는 부품의 수에는 한도(DETAIL_LIMIT)가 있다. 조각에 걸친 부품을 큰 것부터 한도만큼 자세히 보이고
// 나머지는 도형과 색이 같은 것끼리 모아 요약한다. 묶음은 하나로 보고, 묶음을 자세히 보인 뒤 한도가 남으면 안의 부품도 같은
// 줄에서 큰 것부터 고른다. 위 조각에서 이미 자세히 보인 부품은 한도에 넣지 않고 짧게 적는다. 그래서 조각을 내려갈수록 새 부품이
// 보이고, AI 가 한 번에 받는 양은 일정하다.
import type { Scope } from '@aic/protocol';
import {
  assignGlyphs,
  childPieces,
  contains,
  GLYPH_OVERFLOW,
  GLYPH_SMALL,
  glyphMap,
  overlaps,
  parentPiece,
  pieceChain,
  pieceDepth,
  pieceProblem,
  pieceRect,
  quadrantOf,
  smallestPieceContaining,
  spanInParent,
  deepestPieceAt,
  type Rect,
} from '../../image-quad/src/index.ts';
import { fmt, fmt1, grow, insideFill, isIdentity, isIdentityTurn, nearEdge, Reject, SHAPE_WORD, union, type NodeContent, type Place, type ShapeContent, type Vec } from './geometry.ts';
import { groupsOf, pieceOfBox, type Model, type PartNode } from './model.ts';

/** 조각 하나에서 새로 자세히 보이는 부품 수의 한도(11.4절, Fable 제안, rawdev 확인 전). */
export const DETAIL_LIMIT = 80;
/** 글자 지도의 칸 수(가로, 세로). */
export const MAP_SIZE = 16;
/** 한 번에 읽는 범위의 수. */
export const MAX_TARGETS = 20;
/** 개요의 맨 위 묶음과 node 목록, 조각의 node 목록에 적는 줄 수. 넘으면 수만 적는다. */
const LIST_CAP = 40;

export interface ReadOptions {
  limit?: number;
  /** 아직 공통에 들지 않은 내 변경이 있는 record 에 붙이는 표시. */
  star?: (id: string) => string;
}

const noStar = () => '';
const q = (t: string) => JSON.stringify(t);
const pt = (p: Vec) => `(${fmt(p[0])}, ${fmt(p[1])})`;
export const boxText = (r: Rect) => `x ${fmt1(r.x)}~${fmt1(r.x + r.w)} y ${fmt1(r.y)}~${fmt1(r.y + r.h)}`;
const sizeText = (r: Rect) => `${fmt1(r.w)}×${fmt1(r.h)}`;
const USE_WORD: Record<NodeContent['use'], string> = { label: 'label', goal: 'target shape' };
// image-quad 의 QUADRANT_WORD 는 한국어라, 읽는 글에는 여기의 영어 이름을 쓴다
const QUADRANT_NAME: Record<1 | 2 | 3 | 4, string> = { 1: 'top left', 2: 'top right', 3: 'bottom left', 4: 'bottom right' };
/** 수와 낱말. 1 이 아니면 낱말 끝에 s 를 붙인다(part, shape, group, node 처럼 규칙대로 늘어나는 낱말에만 쓴다). */
export const count = (k: number, word: string) => `${k} ${k === 1 ? word : `${word}s`}`;

export function geometryText(c: ShapeContent): string {
  const g = c.geo as Record<string, number> & { points?: Vec[]; d?: string };
  if (c.shape === 'rect') return `x ${fmt(g.x)} y ${fmt(g.y)} width ${fmt(g.w)} height ${fmt(g.h)}${g.rx > 0 ? ` corner radius ${fmt(g.rx)}` : ''}`;
  if (c.shape === 'circle') return `center ${pt([g.cx, g.cy])} radius ${fmt(g.r)}`;
  if (c.shape === 'ellipse') return `center ${pt([g.cx, g.cy])} horizontal radius ${fmt(g.rx)} vertical radius ${fmt(g.ry)}`;
  if (c.shape === 'line') return `${pt([g.x1, g.y1])} to ${pt([g.x2, g.y2])}`;
  if (c.shape === 'polygon') return `corners ${(g.points ?? []).map(pt).join(' ')}`;
  return `d="${g.d}"`;
}

export function paintText(c: ShapeContent): string {
  const fill = c.shape === 'line' ? null : c.fill ? `fill ${c.fill}` : 'no fill';
  const stroke = c.stroke ? `stroke ${c.stroke} width ${fmt(c.strokeWidth)}` : null;
  return [fill, stroke].filter(Boolean).join(', ');
}

export function placeText(p: Place): string {
  if (isIdentity(p)) return 'none';
  const out: string[] = [];
  if (p.move[0] !== 0 || p.move[1] !== 0) out.push(`move ${pt(p.move)}`);
  if (p.rotate !== 0) out.push(`rotate ${fmt(p.rotate)} degrees`);
  if (p.scale[0] !== 1 || p.scale[1] !== 1) out.push(p.scale[0] === p.scale[1] ? `scale ${fmt(p.scale[0])}` : `scale horizontal ${fmt(p.scale[0])} vertical ${fmt(p.scale[1])}`);
  if (!isIdentityTurn(p) && p.pivot) out.push(`anchor point ${pt(p.pivot)}`);
  return out.join(', ');
}

const kindWord = (n: PartNode) => (n.c.kind === 'group' ? 'group' : SHAPE_WORD[(n.c as ShapeContent).shape]);
const nameText = (n: PartNode) => (n.c.name ? ` ${q(n.c.name)}` : '');
export const partLabel = (n: PartNode) => `(${n.id})${nameText(n)} ${kindWord(n)}`;

/** 부품 한 줄. 조각 안에서 읽을 때는 area 를 주어 조각 밖으로 이어지는지 적는다. */
export function partLine(n: PartNode, opts: { glyph?: string; star?: string; area?: Rect } = {}): string {
  const c = n.c;
  const head = `(${n.id})${opts.star ?? ''}${opts.glyph ? ` [${opts.glyph}]` : ''}${nameText(n)}`;
  const place = isIdentity(c.place) ? '' : `, placement ${placeText(c.place)}`;
  const opacity = c.opacity !== 1 ? `, opacity ${fmt(c.opacity)}` : '';
  const body =
    c.kind === 'group'
      ? `group, ${count(n.children.length, 'part')} inside (${count(n.shapes, 'shape')})${opacity}${place}`
      : `${SHAPE_WORD[c.shape]} ${geometryText(c)}, ${paintText(c)}${opacity}${place}`;
  const where = n.box ? `Area ${boxText(n.box)}${opts.area && !contains(opts.area, n.box) ? ', continues outside the piece' : ''}` : 'No area (empty group)';
  return `${head} ${body}. ${where}`;
}

const shortLine = (n: PartNode, glyph: string | undefined, star: string) => `(${n.id})${star}${glyph ? ` [${glyph}]` : ''}${nameText(n)} ${kindWord(n)}`;

// --- 조각마다 자세히 보일 부품 고르기 ---

interface Selection {
  /** 영역에 걸친 모든 부품(묶음 포함). */
  over: PartNode[];
  /** 이 조각에서 새로 자세히 보이는 것. 그리는 차례다. */
  fresh: PartNode[];
  /** 위 조각에서 이미 자세히 본 것. */
  short: PartNode[];
  /** 자세히 보이지 않는 덩어리(도형이나 묶음 하나). 그 안의 부품은 따로 세지 않는다. */
  hidden: PartNode[];
}

export function selectDetail(m: Model, area: Rect, seen: ReadonlySet<string>, limit: number): Selection {
  const over = m.order.filter((n) => n.box && overlaps(n.box, area));
  // 묶음의 영역은 안의 부품을 모두 담으므로 묶음이 언제나 안의 부품보다 먼저 온다(크기가 같으면 그리는 차례로)
  const sorted = [...over].sort((a, b) => b.size - a.size || a.z - b.z);
  const open = new Set<string>();
  const fresh: PartNode[] = [];
  const short: PartNode[] = [];
  const hidden: PartNode[] = [];
  for (const n of sorted) {
    if (n.parent && !open.has(n.parent.id)) continue;
    if (seen.has(n.id)) {
      short.push(n);
      open.add(n.id);
    } else if (fresh.length < limit) {
      fresh.push(n);
      open.add(n.id);
    } else hidden.push(n);
  }
  const byZ = (a: PartNode, b: PartNode) => a.z - b.z;
  return { over, fresh: fresh.sort(byZ), short: short.sort(byZ), hidden: hidden.sort(byZ) };
}

interface Level extends Selection {
  piece: string;
  area: Rect;
  /** 이 조각까지 자세히 보인 것. */
  shown: Set<string>;
  glyphs: Map<string, string>;
}

/** 루트부터 이 조각까지 내려가며 고른다. 글자는 부품이 처음 자세히 보인 조각에서 받은 것을 아래에서도 그대로 쓴다(11.5절). */
export function levelsTo(m: Model, piece: string, limit: number): Level[] {
  const out: Level[] = [];
  let seen = new Set<string>();
  let glyphs = new Map<string, string>();
  for (const id of pieceChain(piece)) {
    const area = pieceRect(m.grid, id)!;
    const sel = selectDetail(m, area, seen, limit);
    const here = new Set(sel.over.map((n) => n.id));
    glyphs = assignGlyphs(glyphs, sel.fresh.map((n) => n.id), (k) => here.has(k));
    seen = new Set([...seen, ...sel.fresh.map((n) => n.id)]);
    out.push({ ...sel, piece: id, area, shown: seen, glyphs });
  }
  return out;
}

// --- 글자 지도 ---

function covers(n: PartNode, x: number, y: number, slack: number): boolean {
  const b = n.box!;
  const lim = Math.max(n.half, slack);
  if (x < b.x - lim || x > b.x + b.w + lim || y < b.y - lim || y > b.y + b.h + lim) return false;
  const c = n.c as ShapeContent;
  if (c.fill && c.shape !== 'line' && insideFill(n.outline, x, y)) return true;
  // 선은 굵기의 반과 칸의 일부 가운데 큰 쪽 안에 들면 덮은 것으로 본다. 작은 면이 칸 가운데를 비껴가도 같은 방법으로 잡는다
  return nearEdge(n.outline, x, y, lim);
}

/** 칸마다 그곳 맨 위에 그려진 도형을 찾아 글자로 적는다. 도형에 글자가 없으면 글자가 있는 가장 가까운 묶음의 글자, 그것도 없으면 "+" 다. */
export function mapRows(m: Model, area: Rect, glyphs: ReadonlyMap<string, string>, size = MAP_SIZE): string[] {
  const cw = area.w / size;
  const ch = area.h / size;
  const slack = 0.35 * Math.min(cw, ch);
  const buckets: PartNode[][] = Array.from({ length: size * size }, () => []);
  for (const n of m.order) {
    if (n.c.kind !== 'shape' || !n.box) continue;
    const lim = Math.max(n.half, slack);
    const b = grow(n.box, lim);
    if (!overlaps(b, area) && !contains(area, b)) continue;
    const c0 = Math.max(0, Math.floor((b.x - area.x) / cw));
    const c1 = Math.min(size - 1, Math.floor((b.x + b.w - area.x) / cw));
    const r0 = Math.max(0, Math.floor((b.y - area.y) / ch));
    const r1 = Math.min(size - 1, Math.floor((b.y + b.h - area.y) / ch));
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) buckets[r * size + c].push(n);
  }
  const glyphOf = (id: string) => {
    for (let p: PartNode | null = m.byId.get(id) ?? null; p; p = p.parent) {
      const g = glyphs.get(p.id);
      if (g) return g;
    }
    return GLYPH_SMALL;
  };
  return glyphMap(
    area,
    size,
    size,
    (cell) => {
      const list = buckets[cell.row * size + cell.col];
      for (let k = list.length - 1; k >= 0; k -= 1) if (covers(list[k], cell.cx, cell.cy, slack)) return list[k].id;
      return null;
    },
    glyphOf,
  );
}

// --- 조각과 영역 읽기 ---

function nodeOverlaps(m: Model, c: NodeContent, area: Rect): boolean {
  if (c.at.kind === 'region') return overlaps({ x: c.at.x, y: c.at.y, w: c.at.w, h: c.at.h }, area);
  if (c.at.kind === 'point') return c.at.x >= area.x && c.at.x <= area.x + area.w && c.at.y >= area.y && c.at.y <= area.y + area.h;
  const r = pieceRect(m.grid, c.at.piece);
  return r ? overlaps(r, area) : false;
}

export function atText(c: NodeContent): string {
  if (c.at.kind === 'region') return `area ${boxText(c.at)}, ${sizeText(c.at)}`;
  if (c.at.kind === 'point') return `point ${pt([c.at.x, c.at.y])}`;
  return `piece ${c.at.piece}`;
}

export const nodeLine = (id: string, c: NodeContent, star = '') => `(${id})${star} ${q(c.name)} ${USE_WORD[c.use]}, ${atText(c)}${c.note ? `. Note: ${c.note}` : ''}`;

/** 같은 묶음 안에서 함께 적히는 부품은 묶음 아래로 들여 쓴다. 묶음이 이 목록에 없으면 어느 묶음 안인지 적는다. */
function freshLines(list: PartNode[], glyphs: ReadonlyMap<string, string>, star: (id: string) => string, area: Rect): string[] {
  const printed = new Set(list.map((n) => n.id));
  return list.map((n) => {
    const ups = groupsOf(n);
    const indent = ups.filter((g) => printed.has(g.id)).length;
    const note = n.parent && !printed.has(n.parent.id) ? ` (in group ${n.parent.id})` : '';
    return `${'  '.repeat(indent)}- ${partLine(n, { glyph: glyphs.get(n.id), star: star(n.id), area })}${note}`;
  });
}

function hiddenLines(m: Model, hidden: PartNode[], areaPiece: string | null, area: Rect): string[] {
  const groups = new Map<string, PartNode[]>();
  const paintOf = (c: ShapeContent) => (c.shape === 'line' || !c.fill ? `stroke ${c.stroke}` : `fill ${c.fill}`);
  for (const n of hidden) {
    const c = n.c as ShapeContent;
    const key = n.c.kind === 'group' ? 'group' : `${c.shape}(${paintOf(c)})`;
    const list = groups.get(key) ?? [];
    list.push(n);
    groups.set(key, list);
  }
  const lines: string[] = [];
  for (const [key, list] of groups) {
    const inner = list.reduce((acc, n) => acc + n.shapes, 0);
    const first = list[0].c as ShapeContent;
    const what = key === 'group' ? `${count(list.length, 'group')} (${count(inner, 'shape')} inside)` : `${count(list.length, SHAPE_WORD[first.shape])} (${paintOf(first)})`;
    lines.push(`- ${what}: ${whereText(m, list, areaPiece, area)}`);
  }
  return lines;
}

/** 요약한 부품이 있는 곳. 모두 한 조각 안이면 그 조각(두 단계 아래까지), 아니면 걸친 자식 조각들이다. */
function whereText(m: Model, list: PartNode[], areaPiece: string | null, area: Rect): string {
  if (areaPiece === null) return `inside this area`;
  const u = list.reduce<Rect | null>((acc, n) => union(acc, n.box), null)!;
  const base = pieceDepth(areaPiece);
  let p = smallestPieceContaining(m.grid, u);
  while (pieceDepth(p) > base + 2) p = parentPiece(p)!;
  if (pieceDepth(p) > base && p.startsWith(areaPiece)) return `around ${p}`;
  const kids = childPieces(m.grid, areaPiece).filter((k) => list.some((n) => overlaps(n.box!, pieceRect(m.grid, k)!)));
  return kids.length ? `across ${kids.join(', ')}` : `inside this piece (${boxText(u)})`;
}

function mapHeading(area: Rect, glyphs: ReadonlyMap<string, string>): string {
  const cw = area.w / MAP_SIZE;
  const ch = area.h / MAP_SIZE;
  const overflow = [...glyphs.values()].includes(GLYPH_OVERFLOW) ? ', "#" is a part that got no letter because the letters ran out' : '';
  return `Letter map (${MAP_SIZE} cells across and ${MAP_SIZE} cells down, one cell is ${fmt1(cw)}×${fmt1(ch)}, the top left cell is at x ${fmt1(area.x)} y ${fmt1(area.y)}). Each cell shows the letter of the part drawn on top there. If a group has a letter, the parts inside it show that letter too. "+" is a part not shown in detail, "." is empty space${overflow}:`;
}

interface Read {
  text: string;
  records: string[];
}

function detailSections(m: Model, sel: Selection, glyphs: ReadonlyMap<string, string>, area: Rect, areaPiece: string | null, limit: number, star: (id: string) => string, withShort: boolean): string[] {
  const lines: string[] = [];
  lines.push(`${count(sel.fresh.length, 'part')} newly shown in detail (up to ${limit} at a time, largest first. Listed from the bottom up. The letter in [ ] is the letter on the letter map):`);
  lines.push(...(sel.fresh.length ? freshLines(sel.fresh, glyphs, star, area) : ['- none']));
  if (withShort) {
    const cap = limit * 2;
    lines.push('', `${count(sel.short.length, 'part')} already shown in detail in upper pieces (listed briefly. Read their values by part id${sel.short.length > cap ? `. The first ${cap}` : ''}):`);
    lines.push(...(sel.short.length ? sel.short.slice(0, cap).map((n) => `- ${shortLine(n, glyphs.get(n.id), star(n.id))}`) : ['- none']));
    if (sel.short.length > cap) lines.push(`- and ${sel.short.length - cap} more`);
  }
  lines.push('');
  if (sel.hidden.length) {
    lines.push(`${count(sel.hidden.length, 'part')} not shown in detail, collected by shape and color. Go down to lower pieces to see them:`);
    lines.push(...hiddenLines(m, sel.hidden, areaPiece, area));
  } else lines.push('Parts not shown in detail: none. All parts here were shown.');
  const nodes = m.nodes.filter((x) => nodeOverlaps(m, x.c, area));
  lines.push('', nodes.length ? `${count(nodes.length, 'node')} overlapping here${nodes.length > LIST_CAP ? ` (the first ${LIST_CAP})` : ''}:` : 'Nodes overlapping here: none');
  for (const x of nodes.slice(0, LIST_CAP)) lines.push(`- ${nodeLine(x.id, x.c, star(x.id))}`);
  if (nodes.length > LIST_CAP) lines.push(`- and ${nodes.length - LIST_CAP} more. Go down to smaller pieces to read them`);
  lines.push('', mapHeading(area, glyphs), ...mapRows(m, area, glyphs));
  return lines;
}

export function pieceRead(m: Model, piece: string, opts: ReadOptions = {}): Read {
  const limit = opts.limit ?? DETAIL_LIMIT;
  const star = opts.star ?? noStar;
  const levels = levelsTo(m, piece, limit);
  const lv = levels[levels.length - 1];
  const area = lv.area;
  const d = pieceDepth(piece);
  const head =
    d === 0
      ? `Piece q (root, the whole picture). Level 0, deepest level ${m.grid.depth}. Area ${boxText(area)}, ${sizeText(area)}.`
      : (() => {
          const span = spanInParent(piece, MAP_SIZE, MAP_SIZE)!;
          return `Piece ${piece} (level ${d}, deepest level ${m.grid.depth}). Area ${boxText(area)}, ${sizeText(area)}. It is the ${QUADRANT_NAME[quadrantOf(piece)!]} quarter of parent piece ${parentPiece(piece)}, and on the parent's letter map it covers cells ${span.cols[0]}~${span.cols[1]} across and ${span.rows[0]}~${span.rows[1]} down.`;
        })();
  const lines = [head, '', ...detailSections(m, lv, lv.glyphs, area, piece, limit, star, d > 0), ''];
  const kids = childPieces(m.grid, piece);
  if (kids.length === 0) lines.push('This is the deepest level, so there are no lower pieces.');
  else {
    const half = MAP_SIZE / 2;
    lines.push(`Lower pieces (on this map, the top left ${half}×${half} cells are ${piece}.1, the top right ${piece}.2, the bottom left ${piece}.3 and the bottom right ${piece}.4):`);
    for (const k of kids) {
      const r = pieceRect(m.grid, k)!;
      const shapes = m.order.filter((n) => n.c.kind === 'shape' && n.box && overlaps(n.box, r));
      const unseen = shapes.filter((n) => !lv.shown.has(n.id)).length;
      const what = shapes.length === 0 ? 'empty' : unseen ? `${count(shapes.length, 'shape')}, ${unseen} of them not shown in detail yet` : `${count(shapes.length, 'shape')}, all shown in detail`;
      lines.push(`- ${k} (${QUADRANT_NAME[quadrantOf(k)!]}, ${boxText(r)}): ${what}`);
    }
  }
  const records = [...lv.over.map((n) => n.id), ...m.nodes.filter((x) => nodeOverlaps(m, x.c, area)).map((x) => x.id)];
  return { text: lines.join('\n'), records };
}

/** 영역 node 를 조각처럼 읽는다. 위 조각이 없으므로 모두 새로 자세히 보인다. */
export function regionRead(m: Model, area: Rect, opts: ReadOptions = {}): Read {
  const limit = opts.limit ?? DETAIL_LIMIT;
  const sel = selectDetail(m, area, new Set(), limit);
  const glyphs = assignGlyphs(new Map(), sel.fresh.map((n) => n.id), () => true);
  const piece = smallestPieceContaining(m.grid, area);
  const lines = [`Area ${boxText(area)}, ${sizeText(area)}, read like a piece. The smallest piece that holds this whole area is ${piece}.`, '', ...detailSections(m, sel, glyphs, area, null, limit, opts.star ?? noStar, false)];
  return { text: lines.join('\n'), records: sel.over.map((n) => n.id) };
}

/** 점에 맨 위로 그려진 도형부터 아래로. */
export function shapesAt(m: Model, x: number, y: number): PartNode[] {
  const out: PartNode[] = [];
  for (let k = m.order.length - 1; k >= 0; k -= 1) {
    const n = m.order[k];
    if (n.c.kind !== 'shape' || !n.box) continue;
    const c = n.c as ShapeContent;
    const lim = Math.max(n.half, 0.5);
    if (x < n.box.x - lim || x > n.box.x + n.box.w + lim || y < n.box.y - lim || y > n.box.y + n.box.h + lim) continue;
    if ((c.fill && c.shape !== 'line' && insideFill(n.outline, x, y)) || (c.stroke && nearEdge(n.outline, x, y, n.half))) out.push(n);
  }
  return out;
}

// --- 부품과 node 읽기 ---

export function partRead(m: Model, id: string, opts: ReadOptions = {}): Read {
  const star = opts.star ?? noStar;
  const limit = opts.limit ?? DETAIL_LIMIT;
  const n = m.byId.get(id)!;
  const c = n.c;
  const lines: string[] = [];
  lines.push(`Part (${id})${star(id)}${nameText(n)}: ${c.kind === 'group' ? `group, ${count(n.children.length, 'part')} inside (${count(n.shapes, 'shape')})` : `${SHAPE_WORD[c.shape]} ${geometryText(c)}, ${paintText(c)}`}${c.opacity !== 1 ? `, opacity ${fmt(c.opacity)}` : ''}.`);
  lines.push(`Placement: ${placeText(c.place)}`);
  const ups = groupsOf(n);
  lines.push(ups.length ? `Groups it is inside: ${ups.map(partLabel).join(', ')} (nearest first)` : 'Groups it is inside: none (top level)');
  const sibs = n.parent ? n.parent.children : m.roots;
  lines.push(`Drawing order: number ${sibs.indexOf(n) + 1} from the bottom among the ${count(sibs.length, 'part')} in the same place, and number ${n.z + 1} among the ${count(m.order.length, 'part')} in the whole picture. Higher numbers are drawn on top.`);
  if (n.box) {
    const p = pieceOfBox(m, n.box);
    lines.push(`Area it covers: ${boxText(n.box)}, ${sizeText(n.box)} (in the whole picture, with placement and stroke width). ${p ? `Smallest piece that holds it whole: ${p}` : 'It goes outside the picture, so no piece holds it whole'}`);
  } else lines.push('Area it covers: none (empty group)');
  const nodes = n.box ? m.nodes.filter((x) => nodeOverlaps(m, x.c, n.box!)) : [];
  if (nodes.length) lines.push(`Overlapping nodes: ${nodes.map((x) => `(${x.id}) ${q(x.c.name)}`).join(', ')}`);
  const records = [id, ...ups.map((g) => g.id)];
  if (c.kind === 'group') {
    const inside: PartNode[] = [];
    const walk = (g: PartNode) => {
      for (const k of g.children) {
        inside.push(k);
        walk(k);
      }
    };
    walk(n);
    lines.push('', `${count(inside.length, 'part')} inside (listed from the bottom up${inside.length > limit ? `, the first ${limit}` : ''}):`);
    for (const k of inside.slice(0, limit)) lines.push(`${'  '.repeat(k.depth - n.depth - 1)}- ${partLine(k, { star: star(k.id) })}`);
    if (inside.length > limit) lines.push(`- and ${inside.length - limit} more. Narrow it down by the id of an inner group or by piece`);
    records.push(...inside.slice(0, limit).map((k) => k.id));
  }
  return { text: lines.join('\n'), records };
}

export function nodeRead(m: Model, id: string, opts: ReadOptions = {}): Read {
  const star = opts.star ?? noStar;
  const x = m.nodes.find((y) => y.id === id)!;
  const c = x.c;
  const lines = [`Node ${nodeLine(id, c, star(id))}`];
  const records = [id];
  if (c.at.kind === 'region') {
    const r = regionRead(m, { x: c.at.x, y: c.at.y, w: c.at.w, h: c.at.h }, opts);
    lines.push('', r.text);
    records.push(...r.records);
  } else if (c.at.kind === 'point') {
    const stack = shapesAt(m, c.at.x, c.at.y);
    lines.push(`Deepest piece that holds the point: ${deepestPieceAt(m.grid, c.at.x, c.at.y) ?? 'none (outside the picture)'}`);
    lines.push(stack.length ? `Top part there: ${partLine(stack[0], { star: star(stack[0].id) })}` : 'Top part there: none (empty space)');
    if (stack.length > 1) lines.push(`Parts below it: ${stack.slice(1, 6).map(partLabel).join(', ')}${stack.length > 6 ? ` and ${stack.length - 6} more` : ''}`);
    records.push(...stack.slice(0, 6).map((k) => k.id));
  } else {
    const r = pieceRead(m, c.at.piece, opts);
    lines.push('', r.text);
    records.push(...r.records);
  }
  return { text: lines.join('\n'), records };
}

export function overviewRead(m: Model, opts: ReadOptions = {}): Read {
  const star = opts.star ?? noStar;
  const cv = m.canvas!;
  const shapes = m.order.filter((n) => n.c.kind === 'shape').length;
  const src = cv.c.source ? `Started from sample ${cv.c.source.sample} (${cv.c.source.title}) version ${cv.c.source.version}` : 'Started from an empty picture';
  const lines = [
    `Picture (${cv.id})${star(cv.id)}: ${fmt(cv.c.width)}×${fmt(cv.c.height)}. ${src}. Reason: ${cv.c.reason}`,
    'Positions are in picture units. x grows to the right and y grows downward. Rotation is in degrees clockwise.',
    `${count(m.order.length, 'part')} (${count(shapes, 'shape')}, ${count(m.order.length - shapes, 'group')}), ${count(m.nodes.length, 'node')}. Pieces go from q down to level ${m.grid.depth}, the deepest level.`,
  ];
  const tops = m.roots.filter((n) => n.c.kind === 'group');
  lines.push('', tops.length ? `${count(tops.length, 'top level group')} (listed from the bottom up${tops.length > LIST_CAP ? `, the first ${LIST_CAP}` : ''}):` : 'Top level groups: none');
  for (const g of tops.slice(0, LIST_CAP)) lines.push(`- (${g.id})${star(g.id)}${nameText(g)} ${count(g.shapes, 'shape')}${g.box ? `, area ${boxText(g.box)}` : ', empty'}`);
  if (tops.length > LIST_CAP) lines.push(`- and ${tops.length - LIST_CAP} more. Reading a piece shows them, largest first`);
  lines.push('', m.nodes.length ? `${count(m.nodes.length, 'node')}${m.nodes.length > LIST_CAP ? ` (the first ${LIST_CAP})` : ''}:` : 'Nodes: none');
  for (const x of m.nodes.slice(0, LIST_CAP)) lines.push(`- ${nodeLine(x.id, x.c, star(x.id))}`);
  if (m.nodes.length > LIST_CAP) lines.push(`- and ${m.nodes.length - LIST_CAP} more. Reading a piece shows the nodes that overlap it`);
  if (m.order.length === 0) lines.push('', 'There are no parts yet. Draw with part.add.');
  const root = pieceRead(m, 'q', opts);
  lines.push('', root.text);
  return { text: lines.join('\n'), records: root.records };
}

/** 범위를 읽는다. 범위 없음은 개요와 루트 조각이다. */
export function readScope(m: Model, scope: Scope | null, opts: ReadOptions = {}): Read & { scopeLabel: string } {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (!m.canvas) {
    if (ids && ids.length) throw new Reject('TARGET_NOT_FOUND', `There is no picture yet, so ${ids.join(', ')} cannot be read. Start one with canvas.start first`);
    return { text: '', records: [], scopeLabel: 'read the whole picture' };
  }
  if (ids === null || ids.length === 0) return { ...overviewRead(m, opts), scopeLabel: 'read the whole picture (overview and root piece q)' };
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `Up to ${MAX_TARGETS} scopes can be read at a time (got ${ids.length})`);
  const parts: string[] = [];
  const records = new Set<string>();
  for (const id of ids) {
    let r: Read;
    if (typeof id === 'string' && /^q(\.|$)/.test(id)) {
      const problem = pieceProblem(m.grid, id);
      if (problem) throw new Reject('TARGET_NOT_FOUND', problem);
      r = pieceRead(m, id, opts);
    } else if (m.byId.has(id)) r = partRead(m, id, opts);
    else if (m.nodes.some((x) => x.id === id)) r = nodeRead(m, id, opts);
    else if (id === m.canvas.id) r = overviewRead(m, opts);
    else throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${id}. Use piece ids (q, q.2.3), part ids (pt3) or node ids (nd2) in scope`);
    parts.push(r.text);
    for (const x of r.records) records.add(x);
  }
  return { text: parts.join('\n\n---\n\n'), records: [...records], scopeLabel: `read ${ids.join(', ')}` };
}
