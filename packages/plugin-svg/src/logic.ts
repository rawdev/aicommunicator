// SVG 그림의 논리(docs/ko/plugins/image-editing.md 10절, 11절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 그림 한 장(canvas)을 부품(part)으로 나누어 두고, 사람과 AI 가 이야기하려고 이름을 붙여 남긴 곳을 node 로 둔다.
// quad tree 의 조각은 저장하지 않고 그림의 크기에서 계산한다(packages/image-quad). AI 는 조각을 읽기만 한다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.svg/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 그림을 SVG 파일로 만든다. 화면이 그리는 SVG 와 같은 함수에서 나온다.
// - exportData(state, { scope }): 부품을 다른 화면에 넘기는 목록으로 낸다. 애니메이션 화면(aic.animation)이 그대로 들인다.
import {
  boundAfterOrder,
  orderBetween,
  type CallContext,
  type DataDeclaration,
  type Description,
  type ExchangeData,
  type ExchangeNote,
  type ExportRequest,
  type PlanResult,
  type PluginLogic,
  type ProjectResult,
  type StateSnapshot,
  type Violation,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { deepestPieceAt, overlaps, pieceProblem, pieceRect, smallestPieceContaining, type Grid, type Rect } from '../../image-quad/src/index.ts';
import {
  boxOf,
  center,
  colorInput,
  fmt,
  GEO_FIELDS,
  geoProblem,
  IDENTITY,
  invert,
  isIdentityTurn,
  MAX_COORD,
  MAX_D,
  MAX_PARTS,
  MAX_POINTS,
  MAX_SIDE,
  MIN_PIECE_SIDE,
  mul,
  normalizePath,
  numInput,
  outline,
  partProblem,
  placeFromMatrix,
  placeMatrix,
  r3,
  r4,
  Reject,
  SHAPE_WORD,
  SHAPES,
  union,
  UNIT,
  vecInput,
  type CanvasContent,
  type Geo,
  type GroupContent,
  type Mat,
  type NodeAt,
  type NodeContent,
  type PartContent,
  type Place,
  type ShapeContent,
  type ShapeKind,
  type Vec,
} from './geometry.ts';
import { all, buildModel, byIdNumber, byKey, canvasRecord, chainMatrix, childrenIndex, defaultPivot, gridOf, keyOf, pieceOfBox, type Model, type PartNode } from './model.ts';
import { atText, boxText, count, DETAIL_LIMIT, MAP_SIZE, partLabel, partLine, readScope, shapesAt } from './read.ts';
import { markLines, marksProblem, type Mark } from './marks.ts';
import { SAMPLES, sampleById, type Sample } from './samples.ts';
import { svgText } from './svg.ts';
import { VIEWS, viewTarget, type ViewTarget } from './view.ts';

export const PACKAGE_ID = 'aic.svg';
export const VERSION = '0.2.1';
export const SELECTION_FORMAT = 'aic.svg/selection-1';
export const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';

type S = StateSnapshot;
const partC = (r: RecordValue) => r.content as PartContent;
const MAX_NAME = 100;
const MAX_NOTE = 1000;
const MAX_REASON = 1000;

// --- 입력 ---

function need(s: S, id: unknown, type: string, what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `The id of the ${what} is needed`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${what} ${id}`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is not a ${what} (it is a ${r.type})`);
  return r;
}

function needCanvas(s: S): { r: RecordValue; c: CanvasContent; grid: Grid } {
  const r = canvasRecord(s);
  if (!r) throw new Reject('INVALID_STATE', 'There is no picture yet. Start one with canvas.start first');
  const c = r.content as CanvasContent;
  return { r, c, grid: gridOf(c) };
}

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], op: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `${op} has unknown fields: ${extra.join(', ')}. Accepted fields: ${allowed.join(', ')}`);
}

function textInput(v: unknown, what: string, ctx: CallContext, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text`);
  const t = v.replace(/\r\n?/g, '\n').trim();
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters (${t.length})`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다(트리와 같다)
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

const PLACE_KEYS = ['move', 'rotate', 'scale', 'pivot'] as const;
const PAINT_KEYS = ['fill', 'stroke', 'strokeWidth', 'opacity'] as const;

function pointsInput(v: unknown): Vec[] {
  let pairs: unknown[];
  if (typeof v === 'string') {
    const nums = v.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.length % 2 !== 0 || nums.some((x) => !Number.isFinite(x))) throw new Reject('INVALID_INPUT', 'points must look like [[x, y], ...] or "x,y x,y ..."');
    pairs = [];
    for (let i = 0; i < nums.length; i += 2) pairs.push([nums[i], nums[i + 1]]);
  } else if (Array.isArray(v)) pairs = v;
  else throw new Reject('INVALID_INPUT', 'points must be a list of corner points like [[x, y], ...]');
  if (pairs.length < 3 || pairs.length > MAX_POINTS) throw new Reject('INVALID_INPUT', `A polygon needs 3 to ${MAX_POINTS} corner points (got ${pairs.length})`);
  return pairs.map((p, i) => vecInput(p, `points[${i}]`));
}

/** 도형 값. base 가 있으면(part.set) 주지 않은 칸은 그대로 둔다. 칸의 순서는 GEO_FIELDS 를 따른다. */
function geoInput(shape: ShapeKind, input: Record<string, unknown>, base?: Geo): Geo {
  const g: Geo = {};
  for (const k of GEO_FIELDS[shape]) {
    if (input[k] === undefined) {
      if (base) g[k] = base[k];
      else if (shape === 'rect' && k === 'rx') g[k] = 0;
      else throw new Reject('INVALID_INPUT', `The ${shape} shape needs ${k}. Its shape values: ${GEO_FIELDS[shape].join(', ')}`);
      continue;
    }
    if (k === 'points') g.points = pointsInput(input.points);
    else if (k === 'd') {
      const norm = normalizePath(input.d);
      if ('problem' in norm) throw new Reject('INVALID_INPUT', norm.problem);
      g.d = norm.d;
    } else g[k] = numInput(input[k], `${k} of ${shape}`);
  }
  const problem = geoProblem(shape, g);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  return g;
}

function scaleInput(v: unknown): Vec {
  const one = (x: unknown, what: string) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 100 || Math.abs(x) < 0.01) {
      throw new Reject('INVALID_INPUT', `${what} must be a number whose size is between 0.01 and 100. A negative number flips. Got: ${JSON.stringify(x) ?? 'nothing'}`);
    }
    return r4(x);
  };
  if (typeof v === 'number') return [one(v, 'scale'), one(v, 'scale')];
  if (Array.isArray(v) && v.length === 2) return [one(v[0], 'horizontal scale'), one(v[1], 'vertical scale')];
  if (v && typeof v === 'object' && Object.keys(v).sort().join() === 'x,y') return [one((v as { x: unknown }).x, 'horizontal scale'), one((v as { y: unknown }).y, 'vertical scale')];
  throw new Reject('INVALID_INPUT', 'scale is one number (the same across and down) or [horizontal, vertical]');
}

/**
 * 배치. 준 칸만 바꾸고 값은 정하는 값이다(같은 요청이 두 번 들어가도 결과가 같다). 기준점을 주지 않았고 아직 없는데 돌리거나
 * 키우면, 그때 부품 영역의 가운데를 기준점으로 정해 적는다. 그 뒤 도형을 고쳐도 기준점은 움직이지 않는다.
 */
function placeInput(input: Record<string, unknown>, base: Place, pivotFor: () => Vec): Place {
  const move = input.move !== undefined ? vecInput(input.move, 'move') : base.move;
  const rotate = input.rotate !== undefined ? numInput(input.rotate, 'rotate (degrees)', { min: -360, max: 360 }) : base.rotate;
  const scale = input.scale !== undefined ? scaleInput(input.scale) : base.scale;
  let pivot = input.pivot === undefined ? base.pivot : input.pivot === null ? null : vecInput(input.pivot, 'pivot');
  const next: Place = { move, rotate, scale, pivot };
  if (pivot === null && !isIdentityTurn(next)) pivot = pivotFor();
  return { move, rotate, scale, pivot };
}

interface Paint {
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  opacity: number;
}
function paintInput(shape: ShapeKind, input: Record<string, unknown>, base?: Paint): Paint {
  let fill = input.fill !== undefined ? colorInput(input.fill, 'fill') : base?.fill;
  let stroke = input.stroke !== undefined ? colorInput(input.stroke, 'stroke') : base?.stroke;
  if (shape === 'line') {
    if (input.fill !== undefined && fill !== null) throw new Reject('INVALID_INPUT', 'A line has no fill. Give its color in stroke');
    fill = null;
    if (!stroke) throw new Reject('INVALID_INPUT', 'A line needs a stroke color');
  } else {
    if (fill === undefined && stroke === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of fill (fill color) and stroke (stroke color). For no color, write "none"');
    fill ??= null;
    stroke ??= null;
    if (fill === null && stroke === null) throw new Reject('INVALID_INPUT', 'With no fill and no stroke color the shape cannot be seen. Give a color in fill or stroke');
  }
  const strokeWidth = input.strokeWidth !== undefined ? numInput(input.strokeWidth, 'strokeWidth (stroke width)', { min: 0, max: 1000, positive: true }) : (base?.strokeWidth ?? 1);
  const opacity = input.opacity !== undefined ? numInput(input.opacity, 'opacity', { min: 0, max: 1 }) : (base?.opacity ?? 1);
  return { fill, stroke: stroke ?? null, strokeWidth, opacity };
}

// --- 그리는 순서(트리 플러그인과 같은 방법) ---

/** 묶음 하나(null 이면 맨 위)의 자식 record. 아래에 깔린 것부터다. */
function kidsOf(s: S, parent: string | null, except: ReadonlySet<string> = new Set()): RecordValue[] {
  return all(s, 'part').filter((r) => partC(r).parent === parent && !except.has(r.id)).sort(byKey);
}
const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder(partC(r).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? partC(r).order : keyOf(r)) : undefined);

function parentInput(s: S, v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const r = need(s, v, 'part', 'group (parent)');
  if (partC(r).kind !== 'group') throw new Reject('INVALID_INPUT', `${r.id} is a shape, not a group. Give a group id in parent`);
  return r.id;
}

const placeWord = (s: S, parent: string | null) => (parent === null ? 'the top level' : `group ${parent}${partC(s.records[parent]).name ? `(${partC(s.records[parent]).name})` : ''}`);

/** 부품을 놓을 곳. above 나 below 를 주면 그 부품과 같은 묶음에서 바로 위나 아래, 아니면 parent 의 맨 위다. */
function positionInput(s: S, input: Record<string, unknown>, self: string | null): { parent: string | null; order: string; where: string } {
  if (input.above !== undefined && input.below !== undefined) throw new Reject('INVALID_INPUT', 'Give only one of above and below');
  const anchorId = input.above ?? input.below;
  if (anchorId !== undefined) {
    const a = need(s, anchorId, 'part', input.above !== undefined ? 'part for above' : 'part for below');
    if (a.id === self) throw new Reject('INVALID_INPUT', `${a.id} cannot move above or below itself`);
    const parent = partC(a).parent;
    if ('parent' in input && parentInput(s, input.parent) !== parent) {
      throw new Reject('INVALID_INPUT', `${a.id} is in ${placeWord(s, parent)}. When you give above or below, leave out parent or give the same group`);
    }
    const sibs = kidsOf(s, parent, new Set(self ? [self] : []));
    const at = sibs.findIndex((r) => r.id === a.id);
    const [left, right] = input.above !== undefined ? [sibs[at], sibs[at + 1]] : [sibs[at - 1], sibs[at]];
    return { parent, order: orderBetween(leftKey(left), rightKey(right)), where: `in ${placeWord(s, parent)}, just ${input.above !== undefined ? 'above' : 'below'} ${a.id}` };
  }
  const parent = parentInput(s, input.parent);
  const sibs = kidsOf(s, parent, new Set(self ? [self] : []));
  return { parent, order: orderBetween(leftKey(sibs[sibs.length - 1]), undefined), where: `on top in ${placeWord(s, parent)}` };
}

/** 이 부품과 그 안의 부품 전부. */
function subtree(s: S, id: string): string[] {
  const out: string[] = [];
  const kids = childrenIndex(s);
  const walk = (x: string) => {
    if (out.includes(x)) return;
    out.push(x);
    for (const k of kids.get(x) ?? []) walk(k.id);
  };
  walk(id);
  return out;
}

const near = (a: Mat, b: Mat) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

/** 부품의 자기 배치 행렬. */
function ownOf(s: S, id: string): Mat {
  const c = partC(s.records[id]);
  return placeMatrix(c.place, c.place.pivot ?? defaultPivot(s, id));
}

/**
 * 다른 묶음으로 옮겨도 그림에서 보이는 자리가 그대로이게 배치를 다시 계산한다. 감싼 묶음들의 배치가 같으면 배치를 그대로 둔다.
 * 돌림과 가로세로 다른 크기가 섞여 배치로 나타낼 수 없으면 null 이다.
 */
function placeUnder(s: S, id: string, from: Mat, to: Mat): Place | null {
  const c = partC(s.records[id]);
  if (near(from, to)) return c.place;
  const inv = invert(to);
  if (!inv) return null;
  const total = mul(inv, mul(from, ownOf(s, id)));
  return placeFromMatrix(total, c.place.pivot ?? defaultPivot(s, id), c.place.pivot);
}

// --- 조작 ---

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;
const label = (s: S, id: string) => {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'node') return `node ${id}(${(r.content as NodeContent).name})`;
  const c = partC(r);
  return `${id}(${c.name ? `${c.name}, ` : ''}${c.kind === 'group' ? 'group' : SHAPE_WORD[c.shape]})`;
};

function shapeFrom(input: Record<string, unknown>, ctx: CallContext, parent: string | null, order: string): ShapeContent {
  const shape = input.shape as ShapeKind;
  const geo = geoInput(shape, input);
  const paint = paintInput(shape, input);
  const name = textInput(input.name, 'name', ctx, MAX_NAME);
  const place = placeInput(input, IDENTITY, () => center(boxOf(outline(shape, geo).flatMap((x) => x.pts))!));
  return { kind: 'shape', name, parent, order, shape, geo, fill: paint.fill, stroke: paint.stroke, strokeWidth: paint.strokeWidth, opacity: paint.opacity, place };
}

function shapeInput(v: unknown): ShapeKind {
  if (typeof v !== 'string' || !(SHAPES as readonly string[]).includes(v)) {
    throw new Reject('INVALID_INPUT', `shape must be one of ${SHAPES.join(', ')}. Text (text) and arcs are not used yet`);
  }
  return v as ShapeKind;
}

/** 샘플을 record 로 복사한다. 부품은 part.add 와 같은 검사를 거친다. */
function sampleChanges(sample: Sample, canvasId: string, reason: string, ctx: CallContext, id: (k: number) => string): Change[] {
  const changes: Change[] = [
    {
      id: canvasId,
      type: 'canvas',
      prefix: 'cv',
      after: { width: sample.width, height: sample.height, source: { sample: sample.id, version: sample.version, digest: sample.digest, title: sample.title }, reason } satisfies CanvasContent,
    },
  ];
  const tempOf = new Map(sample.parts.map((x, i) => [x.key, id(i + 1)]));
  const lastOrder = new Map<string | null, string>();
  sample.parts.forEach((x, i) => {
    const parent = x.parent ? tempOf.get(x.parent)! : null;
    const prev = lastOrder.get(parent);
    // 새 record 의 id 는 아직 임시 이름이라, 앞 형제의 순서 값 뒤에 어떤 id 가 붙어도 그 뒤에 드는 값을 쓴다
    const order = orderBetween(prev === undefined ? undefined : boundAfterOrder(prev), undefined);
    lastOrder.set(parent, order);
    const content: PartContent = x.group
      ? { kind: 'group', name: x.name ?? '', parent, order, opacity: 1, place: IDENTITY }
      : shapeFrom({ shape: x.shape, ...x.geo, fill: x.fill, stroke: x.stroke, strokeWidth: x.strokeWidth, name: x.name }, ctx, parent, order);
    changes.push({ id: id(i + 1), type: 'part', prefix: 'pt', after: content });
  });
  return changes;
}

const OPERATIONS: Record<string, Handler> = {
  'canvas.start': (s, input, id, ctx) => {
    onlyKeys(input, ['sample', 'width', 'height', 'reason'], 'canvas.start');
    const existing = canvasRecord(s);
    if (existing) {
      const c = existing.content as CanvasContent;
      throw new Reject('INVALID_STATE', `There is only one picture. ${existing.id} has already started ${c.source ? `from sample ${c.source.sample}` : 'as an empty picture'} (${fmt(c.width)}×${fmt(c.height)})`);
    }
    const reason = textInput(input.reason, 'reason', ctx, MAX_REASON);
    if (reason === '') throw new Reject('INVALID_INPUT', 'Write a reason (reason). It shows why the picture started this way when it is opened again');
    const catalog = SAMPLES.map((x) => x.id).join(', ');
    if (input.sample !== undefined) {
      if (input.width !== undefined || input.height !== undefined) throw new Reject('INVALID_INPUT', 'When you start from a sample, leave out width and height. The size comes from the sample');
      const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
      if (!sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${JSON.stringify(input.sample)}. Available samples: ${catalog}`);
      return {
        changes: sampleChanges(sample, id(0), reason, ctx, id),
        summary: `Picture started (${id(0)}): sample ${sample.id} (${sample.title}) version ${sample.version}, ${sample.width}×${sample.height}, ${count(sample.parts.length, 'part')} (${id(1)} to ${id(sample.parts.length)}). Reason: ${reason}`,
      };
    }
    const side = (v: unknown, what: string) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_SIDE) throw new Reject('INVALID_INPUT', `For an empty picture, give ${what} as a whole number from 1 to ${MAX_SIDE}. To start from a sample, give one of ${catalog} in sample`);
      return v;
    };
    const width = side(input.width, 'width');
    const height = side(input.height, 'height');
    const grid = gridOf({ width, height, source: null, reason });
    return {
      changes: [{ id: id(0), type: 'canvas', prefix: 'cv', after: { width, height, source: null, reason } satisfies CanvasContent }],
      summary: `Picture started (${id(0)}): empty picture ${width}×${height}, pieces go down to level ${grid.depth}. Reason: ${reason}`,
    };
  },

  'part.add': (s, input, id, ctx) => {
    needCanvas(s);
    const shape = shapeInput(input.shape);
    onlyKeys(input, ['shape', ...GEO_FIELDS[shape], ...PAINT_KEYS, 'name', 'parent', 'above', 'below', ...PLACE_KEYS], `part.add(${shape})`);
    const pos = positionInput(s, input, null);
    const content = shapeFrom(input, ctx, pos.parent, pos.order);
    return {
      changes: [{ id: id(0), type: 'part', prefix: 'pt', after: content }],
      summary: `Part added (${id(0)}): ${SHAPE_WORD[shape]}${content.name ? ` "${content.name}"` : ''}, ${pos.where}`,
    };
  },

  'part.set': (s, input, _id, ctx) => {
    const r = need(s, input.part, 'part', 'part');
    const c = partC(r);
    const changed: string[] = [];
    let next: PartContent;
    if (c.kind === 'group') {
      onlyKeys(input, ['part', 'name', 'opacity'], 'part.set(group)');
      const name = input.name !== undefined ? textInput(input.name, 'name', ctx, MAX_NAME) : c.name;
      const opacity = input.opacity !== undefined ? numInput(input.opacity, 'opacity', { min: 0, max: 1 }) : c.opacity;
      next = { ...c, name, opacity } satisfies GroupContent;
    } else {
      if (input.shape !== undefined && input.shape !== c.shape) throw new Reject('INVALID_INPUT', `The shape kind cannot change (${c.shape}). Add the new kind with part.add and remove this one with part.remove`);
      onlyKeys(input, ['part', 'shape', 'name', ...GEO_FIELDS[c.shape], ...PAINT_KEYS], `part.set(${c.shape})`);
      const geo = geoInput(c.shape, input, c.geo);
      const paint = paintInput(c.shape, input, c);
      const name = input.name !== undefined ? textInput(input.name, 'name', ctx, MAX_NAME) : c.name;
      next = { ...c, name, geo, fill: paint.fill, stroke: paint.stroke, strokeWidth: paint.strokeWidth, opacity: paint.opacity } satisfies ShapeContent;
      for (const k of GEO_FIELDS[c.shape]) if (JSON.stringify(geo[k]) !== JSON.stringify(c.geo[k])) changed.push(`${k} ${JSON.stringify(c.geo[k])} to ${JSON.stringify(geo[k])}`);
      if (next.fill !== c.fill) changed.push(`fill ${c.fill ?? 'none'} to ${next.fill ?? 'none'}`);
      if (next.stroke !== c.stroke) changed.push(`stroke color ${c.stroke ?? 'none'} to ${next.stroke ?? 'none'}`);
      if (next.strokeWidth !== c.strokeWidth) changed.push(`stroke width ${fmt(c.strokeWidth)} to ${fmt(next.strokeWidth)}`);
    }
    if (next.name !== c.name) changed.unshift(`name "${c.name}" to "${next.name}"`);
    if (next.opacity !== c.opacity) changed.push(`opacity ${fmt(c.opacity)} to ${fmt(next.opacity)}`);
    return { changes: [{ id: r.id, type: 'part', after: next }], summary: `${label(s, r.id)} changed: ${changed.length ? changed.join(', ') : 'nothing changed'}` };
  },

  'part.place': (s, input) => {
    const r = need(s, input.part, 'part', 'part');
    onlyKeys(input, ['part', ...PLACE_KEYS], 'part.place');
    if (!PLACE_KEYS.some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', 'Give at least one of move, rotate, scale and pivot');
    const c = partC(r);
    const place = placeInput(input, c.place, () => defaultPivot(s, r.id));
    const next = { ...c, place } as PartContent;
    const words: string[] = [];
    if (input.move !== undefined) words.push(`move (${fmt(place.move[0])}, ${fmt(place.move[1])})`);
    if (input.rotate !== undefined) words.push(`rotate ${fmt(place.rotate)} degrees`);
    if (input.scale !== undefined) words.push(place.scale[0] === place.scale[1] ? `scale ${fmt(place.scale[0])}` : `scale horizontal ${fmt(place.scale[0])} vertical ${fmt(place.scale[1])}`);
    if (place.pivot && (input.pivot !== undefined || c.place.pivot === null) && !isIdentityTurn(place)) words.push(`anchor point (${fmt(place.pivot[0])}, ${fmt(place.pivot[1])})`);
    return { changes: [{ id: r.id, type: 'part', after: next }], summary: `${label(s, r.id)} placement: ${words.join(', ') || 'nothing changed'}` };
  },

  'part.group': (s, input, id, ctx) => {
    onlyKeys(input, ['parts', 'name'], 'part.group');
    if (!Array.isArray(input.parts) || input.parts.length === 0) throw new Reject('INVALID_INPUT', 'Give the ids of the parts to group as a list in parts');
    const ids = [...new Set(input.parts as unknown[])];
    const members = ids.map((x) => need(s, x, 'part', 'part to group'));
    const parent = partC(members[0]).parent;
    const stray = members.filter((r) => partC(r).parent !== parent);
    if (stray.length) throw new Reject('INVALID_INPUT', `Parts to group must be in the same place (the same group or the top level). ${members[0].id} is in ${placeWord(s, parent)}, ${stray.map((r) => `${r.id} is in ${placeWord(s, partC(r).parent)}`).join(', ')}. First move them to the same place with part.order`);
    const name = textInput(input.name, 'name', ctx, MAX_NAME);
    // 새 묶음은 묶은 부품 가운데 맨 위의 것이 있던 자리에 둔다
    const set = new Set(members.map((r) => r.id));
    const sibs = kidsOf(s, parent);
    const top = Math.max(...members.map((r) => sibs.findIndex((x) => x.id === r.id)));
    const left = sibs.slice(0, top).filter((r) => !set.has(r.id)).pop();
    const right = sibs.slice(top + 1).find((r) => !set.has(r.id));
    const group: GroupContent = { kind: 'group', name, parent, order: orderBetween(leftKey(left), rightKey(right)), opacity: 1, place: IDENTITY };
    const inside = sibs.filter((r) => set.has(r.id));
    return {
      changes: [{ id: id(0), type: 'part', prefix: 'pt', after: group }, ...inside.map((r) => ({ id: r.id, type: 'part', after: { ...partC(r), parent: id(0) } as PartContent, moved: true }))],
      summary: `Group made (${id(0)})${name ? ` "${name}"` : ''}: ${inside.map((r) => r.id).join(', ')}, in ${placeWord(s, parent)}`,
    };
  },

  'part.ungroup': (s, input) => {
    onlyKeys(input, ['part'], 'part.ungroup');
    const g = need(s, input.part, 'part', 'group');
    const gc = partC(g);
    if (gc.kind !== 'group') throw new Reject('INVALID_INPUT', `${g.id} is not a group`);
    const inside = kidsOf(s, g.id);
    const gm = ownOf(s, g.id);
    const sibs = kidsOf(s, gc.parent);
    const at = sibs.findIndex((r) => r.id === g.id);
    const right = sibs[at + 1];
    let left = sibs[at - 1];
    const changes: Change[] = [];
    for (const r of inside) {
      const c = partC(r);
      const place = placeFromMatrix(mul(gm, ownOf(s, r.id)), c.place.pivot ?? defaultPivot(s, r.id), c.place.pivot);
      if (!place) throw new Reject('INVALID_STATE', `Combining the placement of group ${g.id} with the placement of ${r.id} mixes rotation with different horizontal and vertical scales, so the shape would be skewed. First give one of the two the same scale across and down, or set its rotation to 0`);
      const order = orderBetween(leftKey(left), rightKey(right));
      const next = { ...c, parent: gc.parent, order, place, opacity: r3(c.opacity * gc.opacity) } as PartContent;
      changes.push({ id: r.id, type: 'part', after: next, moved: true });
      left = { ...r, content: next };
    }
    changes.push({ id: g.id, type: 'part', after: null });
    const kids = inside.map((r) => r.id).join(', ');
    return { changes, summary: `Group ungrouped and removed (${label(s, g.id)}): ${kids ? `the parts inside, ${kids}, now sit in ${placeWord(s, gc.parent)} and look the same as before` : 'it had no parts inside'}` };
  },

  'part.order': (s, input) => {
    onlyKeys(input, ['part', 'parent', 'above', 'below'], 'part.order');
    const r = need(s, input.part, 'part', 'part');
    if (!('parent' in input) && input.above === undefined && input.below === undefined) throw new Reject('INVALID_INPUT', 'Give one of parent (the group to move into, null for the top level), above and below');
    const c = partC(r);
    const pos = positionInput(s, input, r.id);
    if (pos.parent !== null && subtree(s, r.id).includes(pos.parent)) throw new Reject('INVALID_INPUT', `${pos.parent} is ${r.id} itself or a group inside it, so ${r.id} cannot move into it`);
    const place = pos.parent === c.parent ? c.place : placeUnder(s, r.id, chainMatrix(s, c.parent), chainMatrix(s, pos.parent));
    if (!place) throw new Reject('INVALID_STATE', `Moving ${r.id} into ${placeWord(s, pos.parent)} would mix the placements of the two places (rotation with different horizontal and vertical scales) and skew the shape. First give the group the same scale across and down, or set its rotation to 0`);
    const next = { ...c, parent: pos.parent, order: pos.order, place } as PartContent;
    const kept = pos.parent !== c.parent && place !== c.place ? '. The placement was rewritten so it looks the same in the picture' : '';
    return { changes: [{ id: r.id, type: 'part', after: next, moved: true }], summary: `${label(s, r.id)} moved: ${pos.where}${kept}` };
  },

  'part.remove': (s, input) => {
    onlyKeys(input, ['part'], 'part.remove');
    const r = need(s, input.part, 'part', 'part');
    const ids = subtree(s, r.id);
    return { changes: ids.map((x) => ({ id: x, type: 'part', after: null })), summary: `Part removed (${label(s, r.id)})${ids.length > 1 ? `, together with the ${count(ids.length - 1, 'part')} inside` : ''}` };
  },

  'node.add': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'use', 'region', 'point', 'piece', 'note'], 'node.add');
    const cv = needCanvas(s);
    const name = textInput(input.name, 'name', ctx, MAX_NAME);
    if (name === '') throw new Reject('INVALID_INPUT', 'A node needs a name (name). The person and the AI point to this place by that name');
    const use = useInput(input.use, 'label');
    const at = atInput(cv.c, cv.grid, input);
    if (!at) throw new Reject('INVALID_INPUT', 'Give the place to point to with one of region ({ x, y, w, h }), point ({ x, y }) and piece (piece id)');
    const note = textInput(input.note, 'note', ctx, MAX_NOTE);
    const content: NodeContent = { name, use, at, note };
    return { changes: [{ id: id(0), type: 'node', prefix: 'nd', after: content }], summary: `Node added (${id(0)}) "${name}" as a ${use === 'goal' ? 'target shape' : 'label'}, ${atText(content)}` };
  },

  'node.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['node', 'name', 'use', 'region', 'point', 'piece', 'note'], 'node.set');
    const r = need(s, input.node, 'node', 'node');
    const cv = needCanvas(s);
    const c = r.content as NodeContent;
    const name = input.name !== undefined ? textInput(input.name, 'name', ctx, MAX_NAME) : c.name;
    if (name === '') throw new Reject('INVALID_INPUT', 'The name of a node cannot be empty');
    const next: NodeContent = {
      name,
      use: input.use !== undefined ? useInput(input.use, c.use) : c.use,
      at: atInput(cv.c, cv.grid, input) ?? c.at,
      note: input.note !== undefined ? textInput(input.note, 'note', ctx, MAX_NOTE) : c.note,
    };
    const words: string[] = [];
    if (next.name !== c.name) words.push(`name "${c.name}" to "${next.name}"`);
    if (next.use !== c.use) words.push(`use ${c.use} to ${next.use}`);
    if (JSON.stringify(next.at) !== JSON.stringify(c.at)) words.push(`location ${atText(c)} to ${atText(next)}`);
    if (next.note !== c.note) words.push('note');
    return { changes: [{ id: r.id, type: 'node', after: next }], summary: `Node ${r.id} changed: ${words.join(', ') || 'nothing changed'}` };
  },

  'node.remove': (s, input) => {
    onlyKeys(input, ['node'], 'node.remove');
    const r = need(s, input.node, 'node', 'node');
    return { changes: [{ id: r.id, type: 'node', after: null }], summary: `Node removed (${r.id} "${(r.content as NodeContent).name}")` };
  },
};

function useInput(v: unknown, fallback: NodeContent['use']): NodeContent['use'] {
  if (v === undefined || v === null || v === '') return fallback;
  if (v !== 'label' && v !== 'goal') throw new Reject('INVALID_INPUT', 'use is label (a label for something you recognized) or goal (a target shape to work toward)');
  return v;
}

function rectInput(v: unknown): Rect {
  let r: unknown[] | null = null;
  if (Array.isArray(v) && v.length === 4) r = v;
  else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === 'h,w,x,y') {
    const o = v as Record<string, unknown>;
    r = [o.x, o.y, o.w, o.h];
  }
  if (!r) throw new Reject('INVALID_INPUT', `region must look like { x, y, w, h }. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return { x: numInput(r[0], 'x of region'), y: numInput(r[1], 'y of region'), w: numInput(r[2], 'w of region', { positive: true }), h: numInput(r[3], 'h of region', { positive: true }) };
}

function atInput(c: CanvasContent, grid: Grid, input: Record<string, unknown>): NodeAt | undefined {
  const given = (['region', 'point', 'piece'] as const).filter((k) => input[k] !== undefined);
  if (given.length > 1) throw new Reject('INVALID_INPUT', `Give only one of region, point and piece (got ${given.join(', ')})`);
  if (given.length === 0) return undefined;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x <= c.width && y <= c.height;
  if (given[0] === 'region') {
    const r = rectInput(input.region);
    if (!inside(r.x, r.y) || !inside(r.x + r.w, r.y + r.h)) throw new Reject('INVALID_INPUT', `region goes outside the picture (0~${fmt(c.width)}, 0~${fmt(c.height)}). Give an area inside the picture`);
    return { kind: 'region', x: r.x, y: r.y, w: r.w, h: r.h };
  }
  if (given[0] === 'point') {
    const [x, y] = vecInput(input.point, 'point');
    if (!inside(x, y)) throw new Reject('INVALID_INPUT', `point is outside the picture (0~${fmt(c.width)}, 0~${fmt(c.height)})`);
    return { kind: 'point', x, y };
  }
  const problem = pieceProblem(grid, input.piece);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  return { kind: 'piece', piece: input.piece as string };
}

// --- 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'part' && partC(r).parent) return [{ from: r.id, to: partC(r).parent!, kind: 'parent' }];
  return [];
}

function nodeProblem(c: NodeContent, cv: CanvasContent | null, grid: Grid): string | null {
  if (!c || typeof c.name !== 'string' || c.name === '' || (c.use !== 'label' && c.use !== 'goal') || typeof c.note !== 'string') return 'The name or the use of the node is wrong';
  const at = c.at;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
  if (at?.kind === 'region') return num(at.x) && num(at.y) && num(at.w) && num(at.h) && at.w > 0 && at.h > 0 ? null : 'The area of the node is wrong';
  if (at?.kind === 'point') return num(at.x) && num(at.y) ? null : 'The point of the node is wrong';
  if (at?.kind === 'piece') return cv ? pieceProblem(grid, at.piece) : null;
  return 'The node does not point to any place';
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  const canvases = all(candidate, 'canvas').sort(byIdNumber);
  if (canvases.length > 1) err(canvases.map((x) => x.id).find((x) => changedSet.has(x)) ?? canvases[1].id, 'second_canvas', `There is only one picture: ${canvases.map((x) => x.id).join(', ')}`);
  const cv = (canvases[0]?.content as CanvasContent | undefined) ?? null;
  const grid = gridOf(cv);
  const parts = all(candidate, 'part');
  const nodes = all(candidate, 'node');
  if (!cv && parts.length + nodes.length > 0) err([...parts, ...nodes].map((x) => x.id).find((x) => changedSet.has(x)) ?? parts[0]?.id ?? nodes[0].id, 'no_canvas', 'There are parts or nodes but no picture (canvas). Start one with canvas.start first');
  if (parts.length > MAX_PARTS) err(parts.map((x) => x.id).find((x) => changedSet.has(x)) ?? parts[0].id, 'too_many_parts', `A picture can have up to ${MAX_PARTS} parts (it has ${parts.length}). Merge or remove small parts`);
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'canvas') {
      const c = r.content as CanvasContent;
      if (!Number.isInteger(c.width) || !Number.isInteger(c.height) || c.width < 1 || c.height < 1 || c.width > MAX_SIDE || c.height > MAX_SIDE) err(id, 'bad_canvas', `The picture size must be whole numbers from 1 to ${MAX_SIDE}`);
    } else if (r.type === 'part') {
      const problem = partProblem(r.content);
      if (problem) err(id, 'bad_part', `${id}: ${problem}`);
      const p = partC(r).parent;
      if (p !== null && p !== undefined) {
        const to = candidate.records[p];
        if (!to) err(id, 'dangling_ref', `${id} is in group ${p}, which does not exist`);
        else if (to.type !== 'part' || partC(to).kind !== 'group') err(id, 'wrong_ref_type', `The parent ${p} of ${id} must be a group`);
        else {
          const seen = new Set([id]);
          for (let q: string | null = p; q !== null && candidate.records[q]?.type === 'part'; q = partC(candidate.records[q]).parent) {
            if (seen.has(q)) {
              err(id, 'group_cycle', `The groups of ${id} go around in a loop`);
              break;
            }
            seen.add(q);
          }
        }
      }
    } else if (r.type === 'node') {
      const problem = nodeProblem(r.content as NodeContent, cv, grid);
      if (problem) err(id, 'bad_node', `${id}: ${problem}`);
    }
  }
  // 지운 묶음을 남은 부품이 가리키면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) for (const r of parts) if (!changedSet.has(r.id) && partC(r).parent && gone.has(partC(r).parent!)) err(r.id, 'dangling_ref', `${r.id} is inside group ${partC(r).parent}, which was removed`);
  return out;
}

// --- 읽기 ---

const noCanvasText = () =>
  [
    'Your state has no picture yet. If this response lists changes from other participants that are not yet in the shared history, the person has already started a picture on the screen. In that case do not start a new one. Merge those changes with a request that has no operations, then read again. If there are no such changes, start with canvas.start, either from a built-in sample or from an empty picture of a size you choose. Ask the person first which one to use.',
    ...SAMPLES.map((x) => `- ${x.id} (${x.title}) version ${x.version}: ${x.about}`),
    `- Empty picture: give width and height (whole numbers from 1 to ${MAX_SIDE}). Icons are usually 24, 32 or 64.`,
  ].join('\n');

/** 화면이 그리는 데이터. 범위와 상관없이 그림 전체다. 화면은 svg 를 그대로 넣고, 누른 요소의 id 로 부품을 안다. */
export function screenData(m: Model) {
  const box = (r: Rect | null) => (r ? { x: r3(r.x), y: r3(r.y), w: r3(r.w), h: r3(r.h) } : null);
  return {
    package: { id: PACKAGE_ID, version: VERSION },
    selectionFormat: SELECTION_FORMAT,
    canvas: m.canvas ? { id: m.canvas.id, width: m.canvas.c.width, height: m.canvas.c.height, source: m.canvas.c.source, reason: m.canvas.c.reason, depth: m.grid.depth, minPieceSide: MIN_PIECE_SIDE } : null,
    svg: svgText(m),
    parts: m.order.map((n) => {
      const c = n.c;
      const shape = c.kind === 'shape' ? { shape: c.shape, geo: c.geo, fill: c.fill, stroke: c.stroke, strokeWidth: c.strokeWidth } : {};
      return {
        id: n.id,
        kind: c.kind,
        name: c.name,
        parent: n.parent?.id ?? null,
        order: c.order,
        z: n.z,
        depth: n.depth,
        ...shape,
        opacity: c.opacity,
        place: c.place,
        box: box(n.box),
        piece: pieceOfBox(m, n.box),
        ...(c.kind === 'group' ? { children: n.children.map((k) => k.id) } : {}),
      };
    }),
    nodes: m.nodes.map((x) => ({ id: x.id, name: x.c.name, use: x.c.use, at: x.c.at, note: x.c.note })),
    samples: SAMPLES.map((x) => ({ id: x.id, version: x.version, title: x.title, about: x.about, width: x.width, height: x.height, parts: x.parts.length })),
    limits: { parts: MAX_PARTS, d: MAX_D, points: MAX_POINTS, side: MAX_SIDE, detail: DETAIL_LIMIT, map: MAP_SIZE },
  };
}
export type ScreenData = ReturnType<typeof screenData>;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const m = buildModel(s);
  const read = readScope(m, scope, { star: (id) => (starred.has(id) ? ' *' : '') });
  const scoped = !!(scope && (scope.target !== undefined || (scope.targets && scope.targets.length)));
  return {
    text: m.canvas ? read.text : noCanvasText(),
    scopeLabel: read.scopeLabel,
    json: screenData(m),
    ...(scoped ? { records: read.records } : {}),
  };
}

// --- 선택 설명(11.7절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. 위치는 모두 그림 단위다.
 * - part: 사람이 누른 부품. part 는 가장 안쪽까지 들어간 부품이고 groups 는 그것을 감싼 묶음(가까운 것부터)이다.
 * - area: 끌어 고른 사각형. parts 는 화면이 그때 본 걸친 부품이다(없어도 된다. 논리가 지금 상태로 다시 구한다).
 * - point: 점 도구로 누른 곳. parts 는 그때 그 점에 맨 위로 그려진 부품부터 아래로다(없어도 된다).
 * - parts: 사람이 하나씩 더해 함께 고른 부품 여럿. parts 는 고른 차례대로의 부품 id 다(도형과 묶음이 섞여도 된다).
 * labels 는 그때의 부품 이름이나 모양 글이다. 지워진 부품이 무엇이었는지 적는 데 쓴다.
 * shareSelection 의 records 에는 part 와 groups, 또는 걸친 부품 id, 또는 함께 고른 부품 id(200개까지)를 넣는다.
 * Any kind can carry marks, the marks the person drew with the mark pen (marks.ts). kind 'marks' is marks alone, with
 * nothing else selected; then records holds the parts and nodes under the marks.
 */
export interface SvgSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  kind: 'part' | 'area' | 'point' | 'parts' | 'marks';
  marks?: Mark[];
  part?: string;
  groups?: string[];
  area?: { x: number; y: number; w: number; h: number };
  point?: { x: number; y: number };
  parts?: string[];
  labels?: Record<string, string>;
}

const finiteNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const idList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string'));

export function selectionProblem(v: unknown): string | null {
  const x = v as SvgSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The selection format is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision (rev) it was drawn from';
  if (!idList(x.groups) || !idList(x.parts)) return 'groups and parts in a selection must be lists of part ids';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels in a selection must be an object from id to text';
  if (x.marks !== undefined) {
    const bad = marksProblem(x.marks);
    if (bad) return bad;
  }
  if (x.kind === 'marks') return x.marks === undefined ? 'A marks selection needs marks' : null;
  if (x.kind === 'part') return typeof x.part === 'string' && x.part !== '' ? null : 'A part selection needs part';
  if (x.kind === 'area') {
    const a = x.area;
    return a && finiteNum(a.x) && finiteNum(a.y) && finiteNum(a.w) && finiteNum(a.h) && a.w >= 0 && a.h >= 0 ? null : 'An area selection needs area { x, y, w, h }';
  }
  if (x.kind === 'point') return x.point && finiteNum(x.point.x) && finiteNum(x.point.y) ? null : 'A point selection needs point { x, y }';
  if (x.kind === 'parts') return Array.isArray(x.parts) && x.parts.length > 0 && x.parts.every((id) => id !== '') ? null : 'A selection of several parts needs parts (a list of part ids)';
  return 'The kind of a selection is one of part, area, point, parts and marks';
}

const MAX_SELECTION_LINES = 60;

/** 부품 여럿을 모두 담는 영역. 영역이 있는 부품이 하나도 없으면 null 이다. */
const partsBox = (m: Model, ids: string[]): Rect | null => ids.reduce<Rect | null>((u, id) => union(u, m.byId.get(id)?.box ?? null), null);

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT' | 'INVALID_STATE'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as SvgSelection;
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE', summary: 'There is no picture, so the parts pointed at cannot be described' };
  // the marks the person drew come after what was selected. Marks alone have nothing else to describe
  const marked = sel.marks ? markLines(m, sel.marks) : null;
  if (sel.kind === 'marks') {
    const now = typeof input.current === 'string' && input.current !== sel.rev ? ` It has changed since then (now ${input.current}).` : '';
    const head = `Selected at revision ${sel.rev}.${now} The person selected nothing in the picture and only drew marks (picture ${fmt(m.canvas.c.width)}×${fmt(m.canvas.c.height)}).`;
    return { text: [head, ...marked!.lines].join('\n'), targets: marked!.targets, gone: marked!.gone };
  }
  const done = (r: { text: string; targets: string[]; gone: string[] }) =>
    marked ? { text: [r.text, ...marked.lines].join('\n'), targets: [...new Set([...r.targets, ...marked.targets])], gone: [...new Set([...r.gone, ...marked.gone])] } : r;
  const gone = new Set<string>();
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const name = (id: string) => {
    const n = m.byId.get(id);
    if (n) return partLabel(n);
    gone.add(id);
    return `(${id}) ${was(id)} (now removed)`;
  };
  const lines: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` It has changed since then (now ${input.current}). The values below are the current state.` : '';
  lines.push(`Selected at revision ${sel.rev}.${now} Positions are in picture units (picture ${fmt(m.canvas.c.width)}×${fmt(m.canvas.c.height)}).`);
  const targets: string[] = [];
  const add = (id: string) => {
    if (m.byId.has(id) && !targets.includes(id)) targets.push(id);
  };
  if (sel.kind === 'part') {
    const n = m.byId.get(sel.part!);
    if (!n) lines.push(`Part pointed at: ${name(sel.part!)}`);
    else {
      add(n.id);
      lines.push(`Part pointed at: ${partLine(n)}`);
      const p = pieceOfBox(m, n.box);
      lines.push(p ? `Smallest piece that holds this whole part: ${p}` : 'This part goes outside the picture, so no piece holds it whole');
      const ups: string[] = [];
      for (let g = n.parent; g; g = g.parent) ups.push(partLabel(g));
      if (ups.length) lines.push(`Groups around it (nearest first): ${ups.join(', ')}`);
      lines.push(`To change only this part, send operations to ${n.id} only.${n.parent ? ` To change the whole group, send them to the group id.` : ''}`);
    }
    for (const g of sel.groups ?? []) {
      if (!m.byId.has(g)) lines.push(`Group around it at the time of selection: ${name(g)}`);
      add(g);
    }
  } else if (sel.kind === 'area') {
    const a = sel.area!;
    const r: Rect = { x: a.x, y: a.y, w: a.w, h: a.h };
    lines.push(`Area pointed at: ${boxText(r)}, ${fmt(r.w)}×${fmt(r.h)}. Smallest piece that holds this whole area: ${smallestPieceContaining(m.grid, r)}`);
    const over = m.order.filter((n) => n.c.kind === 'shape' && n.box && overlaps(n.box, r));
    const whole = over.filter((n) => n.box!.x >= r.x && n.box!.y >= r.y && n.box!.x + n.box!.w <= r.x + r.w && n.box!.y + n.box!.h <= r.y + r.h);
    lines.push(over.length ? `${count(over.length, 'shape')} now overlapping this area (${whole.length} fully inside), listed from the bottom up:` : 'No part overlaps this area now (empty space).');
    for (const n of over.slice(0, MAX_SELECTION_LINES)) {
      add(n.id);
      lines.push(`- ${partLine(n)}${whole.includes(n) ? ', fully inside' : ', partly inside'}${n.parent ? ` (in group ${n.parent.id})` : ''}`);
    }
    if (over.length > MAX_SELECTION_LINES) lines.push(`- and ${over.length - MAX_SELECTION_LINES} more. Narrow it down by piece or part id`);
    const missing = (sel.parts ?? []).filter((x) => !m.byId.has(x));
    if (missing.length) lines.push(`Parts that overlapped at the time of selection but are gone now: ${missing.map(name).join(', ')}`);
    if (over.length > 1) lines.push('Several parts overlap. Decide which one to change from what the person said, or ask the person.');
  } else if (sel.kind === 'parts') {
    // 사람이 하나씩 더해 함께 고른 부품들. 영역 선택과 달리 걸친 것이 아니라 사람이 짚은 것이라 모두가 대상이다
    const ids = [...new Set(sel.parts!)];
    lines.push(`${count(ids.length, 'part')} pointed at together (the person picked them one by one, in the order picked):`);
    for (const id of ids.slice(0, MAX_SELECTION_LINES)) {
      const n = m.byId.get(id);
      lines.push(n ? `- ${partLine(n)}${n.parent ? ` (in group ${n.parent.id})` : ''}` : `- ${name(id)}`);
    }
    if (ids.length > MAX_SELECTION_LINES) lines.push(`- and ${ids.length - MAX_SELECTION_LINES} more. Read them by part id: ${ids.slice(MAX_SELECTION_LINES).join(', ')}`);
    for (const id of ids) {
      if (m.byId.has(id)) add(id);
      else gone.add(id);
    }
    if (targets.length) {
      const box = partsBox(m, targets);
      if (box) {
        const p = pieceOfBox(m, box);
        lines.push(`Area that holds all these parts: ${boxText(box)}, ${fmt(box.w)}×${fmt(box.h)}. ${p ? `Smallest piece that holds this whole area: ${p}` : 'It goes outside the picture, so no piece holds it whole'}`);
      }
      lines.push(`When the person says "these", send operations to these ${targets.length} only. If a group was pointed at, send them to that group id, not to the parts inside it.`);
    } else lines.push('None of the parts pointed at exist now.');
  } else {
    const { x, y } = sel.point!;
    lines.push(`Point pointed at: (${fmt(x)}, ${fmt(y)}). Deepest piece that holds the point: ${deepestPieceAt(m.grid, x, y) ?? 'none (outside the picture)'}`);
    const stack = shapesAt(m, x, y);
    if (stack.length) {
      add(stack[0].id);
      lines.push(`Part drawn on top at that point now: ${partLine(stack[0])}${stack[0].parent ? ` (in group ${stack[0].parent.id})` : ''}`);
      if (stack.length > 1) lines.push(`Parts below it: ${stack.slice(1, 6).map((k) => partLabel(k)).join(', ')}${stack.length > 6 ? ` and ${stack.length - 6} more` : ''}`);
    } else lines.push('No part is drawn at that point now (empty space).');
    const top = sel.parts?.[0];
    if (top && top !== stack[0]?.id) lines.push(`At the time of selection, the top part at that point was ${name(top)}.`);
  }
  const nodes = m.nodes.filter((x) => {
    const at = x.c.at;
    const focus: Rect | null = sel.kind === 'area' ? sel.area! : sel.kind === 'point' ? { x: sel.point!.x, y: sel.point!.y, w: 0, h: 0 } : sel.kind === 'parts' ? partsBox(m, targets) : (m.byId.get(sel.part!)?.box ?? null);
    if (!focus) return false;
    if (at.kind === 'region') return overlaps({ x: at.x, y: at.y, w: at.w, h: at.h }, focus) || (focus.w === 0 && focus.x >= at.x && focus.x <= at.x + at.w && focus.y >= at.y && focus.y <= at.y + at.h);
    if (at.kind === 'point') return at.x >= focus.x && at.x <= focus.x + focus.w && at.y >= focus.y && at.y <= focus.y + focus.h;
    const pr = pieceRect(m.grid, at.piece);
    return !!pr && (overlaps(pr, focus) || (focus.w === 0 && focus.x >= pr.x && focus.x <= pr.x + pr.w && focus.y >= pr.y && focus.y <= pr.y + pr.h));
  });
  if (nodes.length) lines.push(`Overlapping nodes: ${nodes.map((x) => `(${x.id}) "${x.c.name}" ${atText(x.c)}`).join(', ')}`);
  return done({ text: lines.join('\n'), targets, gone: [...gone] });
}

// --- 출력(11.8절) ---

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `This plugin outputs only svg (it does not make ${String(req?.format)})` };
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE' as const, summary: 'There is no picture. Start one with canvas.start first' };
  const src = m.canvas.c.source;
  const meta = `${PACKAGE_ID} ${VERSION}; canvas ${m.canvas.id}${src ? `; sample ${src.sample}@${src.version}` : ''}${req?.revision ? `; revision ${req.revision}` : ''}`;
  const base = { canvas: m.canvas.id, source: src, revision: req?.revision ?? null, parts: m.order.length };
  // 보기 조건(12.11절): 그림의 한 부분만 낸다. 틀린 조건은 전체를 내지 않고 거절한다
  if (req?.view !== undefined && req.view !== null) {
    let target: ViewTarget;
    try {
      target = viewTarget(m, req.view);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
    return {
      ok: true as const,
      mediaType: OUTPUT_MEDIA_TYPE,
      fileName: `${src ? src.sample : 'drawing'}-view.svg`,
      content: svgText(m, `${meta}; view ${target.label}`, target)!,
      basis: { ...base, view: { label: target.label, area: target.area } },
    };
  }
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${src ? src.sample : 'drawing'}.svg`,
    content: svgText(m, meta)!,
    basis: base,
  };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 내보내기만 한다. 바깥 SVG 를 들이지 않으므로(svg.md 1절) 들이기는 밝히지 않는다. 부품 하나가 목록의 항목 하나이고 그리는 차례(묶음이 안의
// 부품보다 앞)다. 칸의 이름과 값은 record 와 같아서 애니메이션 화면(aic.animation)이 같은 이름으로 받는다(animation.md 3절).

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. 옆 칸 canvas 의 뜻도 적는다. */
const EXPORT_FIELDS: Record<string, string> = {
  kind: 'shape or group',
  name: 'Part name. Left out when the part has no name',
  parent: 'Item id of the group that holds the part. Left out at the top level, and when that group is not exported',
  shape: `Shape kind, one of ${SHAPES.join(', ')}. Shapes only`,
  x: 'rect: left edge',
  y: 'rect: top edge',
  w: 'rect: width',
  h: 'rect: height',
  rx: 'rect: corner radius. ellipse: horizontal radius',
  cx: 'circle and ellipse: center x',
  cy: 'circle and ellipse: center y',
  r: 'circle: radius',
  ry: 'ellipse: vertical radius',
  x1: 'line: start x',
  y1: 'line: start y',
  x2: 'line: end x',
  y2: 'line: end y',
  points: 'polygon: corner points [[x, y], ...]',
  d: 'path: path data with only M L H V C S Q T Z',
  fill: 'Fill color (#rgb, #rrggbb, #rrggbbaa or none). Shapes except line',
  stroke: 'Stroke color (#rgb, #rrggbb, #rrggbbaa or none). Shapes only',
  strokeWidth: 'Stroke width. Shapes only',
  opacity: 'Opacity from 0 to 1',
  place: 'Placement inside its group: { move: [x, y], rotate: degrees clockwise, scale: [horizontal, vertical], pivot: [x, y] or null }',
  canvas: 'The picture size beside the items: { width, height }',
};

/** 목록의 항목 하나. 칸은 EXPORT_FIELDS 를 따른다. */
type PartItem = { id: string; kind: 'shape' | 'group'; name?: string; parent?: string; [field: string]: unknown };

/**
 * 범위가 고른 부품. 범위가 없으면 null(모든 부품)이다. 사람이 보낸 선택은 화면이 적은 내용(aic.svg/selection-1)을 읽는다. 누른 부품, 함께 고른 부품,
 * 끌어 고른 영역에 걸친 부품, 점에 맨 위로 그려진 부품이다. 영역과 점은 화면이 부품을 적지 않았으면 지금 그림에서 다시 구한다. 선택의 내용을 읽지
 * 못하면 선택의 records 를 쓴다. 그 뒤 지워진 부품과 부품이 아닌 것은 건너뛴다.
 */
function exportPicks(s: S, m: Model, scope: ExportRequest['scope']): string[] | null {
  if (!scope) return null;
  const sel = scope.selection;
  let ids: string[];
  if (sel && selectionProblem(sel.payload) === null) {
    const p = sel.payload as SvgSelection;
    if (p.kind === 'part') ids = [p.part!];
    else if (p.kind === 'parts') ids = p.parts!;
    else if (p.kind === 'area') ids = p.parts?.length ? p.parts : m.order.filter((n) => n.c.kind === 'shape' && n.box && overlaps(n.box, p.area!)).map((n) => n.id);
    else if (p.kind === 'marks') ids = sel.records ?? [];
    else ids = p.parts?.length ? [p.parts[0]] : shapesAt(m, p.point!.x, p.point!.y).slice(0, 1).map((n) => n.id);
  } else ids = (sel ? sel.records : scope.records) ?? [];
  const picked: string[] = [];
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'part') picked.push(id);
    else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not a part. Give part ids in records; a group goes with everything inside it`);
  }
  if (picked.length === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected parts were removed since: ${gone.join(', ')}. Export the whole picture, or give part ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no part. Select parts on the screen, give part ids in records, or leave scope out for the whole picture');
  }
  return picked;
}

/**
 * 부품을 목록으로 낸다. 고른 부품은 그 안의 부품을 모두 함께 낸다. 감싼 묶음을 내보내지 않는 부품에는 그 묶음들의 배치와 투명도를 적어
 * 그림에서 같아 보이게 한다(part.ungroup 과 같은 계산). 돌림과 가로세로 다른 크기가 섞여 배치 하나로 적지 못하면 자기 배치를 두고 notIncluded 에 적는다.
 */
function exportData(s: S, req: ExportRequest): ExchangeData {
  const m = buildModel(s);
  if (!m.canvas) throw new Reject('INVALID_STATE', 'There is no picture yet. There is nothing to export');
  const picks = exportPicks(s, m, req?.scope ?? null);
  const inside = new Set<string>();
  const take = (n: PartNode) => {
    inside.add(n.id);
    n.children.forEach(take);
  };
  for (const id of picks ?? []) take(m.byId.get(id)!);
  const around = new Set<string>();
  let unwritten = 0;
  const items = (picks ? m.order.filter((n) => inside.has(n.id)) : m.order).map((n): PartItem => {
    const c = n.c;
    const parent = n.parent && (!picks || inside.has(n.parent.id)) ? n.parent.id : null;
    let place = c.place;
    let opacity = c.opacity;
    if (n.parent && parent === null) {
      for (let g: PartNode | null = n.parent; g; g = g.parent) {
        around.add(g.id);
        opacity = r3(opacity * g.c.opacity);
      }
      const written = placeUnder(s, n.id, n.parent.world, UNIT);
      if (written) place = written;
      else unwritten += 1;
    }
    const item: PartItem = { id: n.id, kind: c.kind, ...(c.name ? { name: c.name } : {}), ...(parent ? { parent } : {}) };
    if (c.kind === 'shape') {
      item.shape = c.shape;
      for (const k of GEO_FIELDS[c.shape]) item[k] = c.geo[k];
      if (c.shape !== 'line') item.fill = c.fill ?? 'none';
      item.stroke = c.stroke ?? 'none';
      item.strokeWidth = c.strokeWidth;
    }
    item.opacity = opacity;
    item.place = place;
    return item;
  });
  const missing: ExchangeNote[] = [];
  if (m.nodes.length) missing.push({ what: 'nodes (named places)', count: m.nodes.length });
  if (around.size) missing.push({ what: 'groups around the exported parts', count: around.size, note: 'Their placement and opacity are written into the exported parts, so the parts look the same' });
  if (unwritten) missing.push({ what: 'group placements', count: unwritten, note: 'Not written into these parts: rotation mixed with unequal horizontal and vertical scales cannot be one placement. Export the group too' });
  return { shape: 'list', fields: EXPORT_FIELDS, items, canvas: { width: m.canvas.c.width, height: m.canvas.c.height }, notIncluded: missing };
}

const DATA: DataDeclaration = {
  exports: {
    shape: 'list',
    summary: 'The parts in drawing order, a group before the parts inside it: all parts, or the picked parts each with everything inside it. The Animation screen (aic.animation) takes this list as it is',
    fields: EXPORT_FIELDS,
  },
};

// --- 안내 ---

const AI_GUIDE = [
  'This screen is for editing one small SVG picture, such as an icon or a 2D sprite, together with the person. The picture is split into parts (pt and a number). A part is a shape (rect for a rectangle, circle, ellipse, line, polygon, path) or a group that holds several parts. Places that the person and the AI named and kept are nodes (nd and a number).',
  'If there is no picture, ask the person whether to start from a built-in sample (icon, scene) or from an empty picture of a size you agree on, then start it with canvas.start.',
  `When you first see the picture, call read_concept with no scope to read the overview and the root piece q. Pieces split the picture into four, again and again. Their ids are written with dots: q.1 (top left), q.2 (top right), q.3 (bottom left), q.4 (bottom right), and q.2.3 under q.2. In one piece, up to ${DETAIL_LIMIT} parts are shown in detail, largest first. The rest are collected by shape and color, with the pieces they are in. Go down and read only the pieces your work needs, by giving a piece id in scope. You do not need to read everything. The letter map shows, in each cell, the letter of the part on top there, and a part keeps the same letter in lower pieces. Give a part id or a node id in scope to read only that.`,
  'Give names to what you recognize. Group the parts that make up one object with part.group and give the group a name. Give a name to a single unnamed part with part.set. Keep a place that is not a part (empty space, or a place across several objects) with node.add and use: label. Write the names of parts, groups and nodes in the language the person uses. Do not switch them to English because this guide is written in English. If it is unclear which object a part belongs to, do not guess. Ask the person.',
  'Read the content as text and check the look as a picture. Part ids, exact positions and colors are only in the text, so read it with read_concept before you edit, and do not edit from the picture alone. Overlaps, proportions and whether the picture can be recognized are hard to judge from text, so get the picture with read_image after you add, remove, move, resize or reshape parts, and when the person asks how it looks. You do not need the picture after changing only names or nodes, or only a color, unless you worry about contrast. For an icon, also get it at a small size such as 32 to see if it can still be recognized when it is small. If the person asks first about how the picture looks, get the picture first, then read the text of the place to change.',
  'See the whole picture at the default size. For small parts, do not raise the size. Give view to read_image instead to see one part of the picture enlarged to the same size. While you edit in several rounds, do not get the whole picture after every edit. Look only at the piece you changed with view, and look at the whole picture once at the end. See the overall shape without view. For details, go down with the same piece ids you read in text, like { "piece": "q.2.3" }. A rectangle is { "region": { "x": 0, "y": 0, "w": 32, "h": 32 } }, the place of a part or group is { "part": "pt3" }, and the place a node points to is { "node": "nd1" }. If a part is covered by other parts and its shape cannot be seen, use { "part": "pt3", "alone": true } to see that part only. Use these when the picture is large and small parts are blurred in the whole picture.',
  'When changing the overall shape, first decide what shape it should have at the level where that shape fits in one piece. If the change needs several rounds of editing and reading again, keep that shape as a node with node.add and use: goal (a target shape). The person sees it on the screen, and you compare against it each time you edit. If the change takes only one or two operations, you do not need to keep it. What you edit is always parts. Pieces are computed from parts, so when you edit parts, the text you read for pieces changes to match. After editing parts, read the same piece again to see if the overall shape is what you meant, go down to lower pieces to fix details, then read the upper piece again. Go up and down like this until it fits. When you are done, remove the target shape node with node.remove.',
  'To move, scale or rotate a whole group, do not edit the parts inside one by one. Send part.place to the group. The values of part.place set the placement. They are not added to it. If you do not give an anchor point (pivot), the center of the part\'s area is set as the anchor point the first time you rotate or scale it.',
  'Read what the person pointed at on the screen with read_selection. What the person only selected and did not send comes with it too, as "화면에서 지금 고른 것(보내지 않음)" (picked on screen now, not sent). So when the person says "this" or "the selected one" in the conversation, call read_selection first. That description is the picture the person sees now, so it includes what the person just moved or made. If the person says "only this", edit only the part pointed at. If the person pointed at several parts together, all of them are the target.',
  'Marks: the person can draw marks over the screen with the mark pen (a color, a freehand line or straight lines, open or closed) and send them with a selection or alone. read_selection shows them as Mark 1, Mark 2 and so on, with their color, points, bounding rectangle and the parts and nodes under them. A mark is the person\'s explanation, not part of the picture. It is not in the work, not in read_image and not in the saved SVG or PNG, and no operation makes or removes it. Mark positions are picture units (the viewBox), like every other position here. When the person says "mark 1" or "the red line", find that mark and do what they ask with the existing operations on the parts under it, using its points when a new shape should follow it.',
  'Use only #rgb, #rrggbb, #rrggbbaa and none for colors. The d of a path uses only M L H V C S Q T Z and their lowercase forms. Write arcs (A) with C or Q. Positions are in picture units, y grows downward, and rotation is in degrees clockwise.',
  'Moving data to other screens: export_data gives a list of the parts in drawing order (a group before the parts inside it) with the fields of the records: kind, name, parent, shape, the shape values, fill, stroke, strokeWidth, opacity and place, and the picture size in canvas. Give part ids in scope, or a selection, to export only those parts, each with everything inside it. A part whose group is not exported gets that group\'s placement and opacity written in, so it looks the same. The Animation screen (aic.animation) takes this list with import_data as it is, so to animate this picture, export it and import it there instead of reading it and drawing it again. This screen does not import data.',
].join(' ');

const GEO_HELP = 'rect: x, y, w, h, rx (0 if left out). circle: cx, cy, r. ellipse: cx, cy, rx, ry. line: x1, y1, x2, y2. polygon: points ([[x, y], ...]). path: d';

const DESCRIPTION: Description & { views: typeof VIEWS } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'SVG Image',
  aiGuide: AI_GUIDE,
  views: VIEWS,
  data: DATA,
  markGuide: 'Names and notes are plain text. Do not use marks inside them. For a part made in the same request, give a $name in "as" and point to it from the input of other operations (part, parts, parent, above, below).',
  operations: [
    {
      op: 'canvas.start',
      input: { sample: `Built-in sample id (${SAMPLES.map((x) => x.id).join(', ')}). For an empty picture, leave it out and give width and height`, width: `Width of an empty picture (a whole number from 1 to ${MAX_SIDE})`, height: `Height of an empty picture (a whole number from 1 to ${MAX_SIDE})`, reason: 'Why you start with this picture. Always write it' },
      summary: 'Starts the picture from a built-in sample or as an empty picture. There is one picture, and its size does not change',
      example: [{ op: 'canvas.start', input: { sample: 'icon', reason: 'To try fixing the flame of the rocket icon' } }],
    },
    {
      op: 'part.add',
      input: {
        shape: 'One of rect, circle, ellipse, line, polygon, path',
        '(shape values)': GEO_HELP,
        fill: 'Fill color (#rrggbb or none). Do not give it for line',
        stroke: 'Stroke color (#rrggbb or none). Always give it for line',
        strokeWidth: 'Stroke width. 1 if left out',
        opacity: 'Opacity from 0 to 1. 1 if left out',
        name: 'Name. Can be left out',
        parent: 'Id or $name of the group to put it in. The top level if left out',
        above: 'Draws it just above this part. Drawn on top of everything if left out',
        below: 'Draws it just below this part',
        'move, rotate, scale, pivot': 'Starting placement, the same as part.place. Can be left out',
      },
      summary: 'Adds one shape part',
      example: [
        { op: 'part.add', as: '$head', input: { shape: 'circle', cx: 32, cy: 20, r: 10, fill: '#ffcc80', name: 'head' } },
        { op: 'part.add', input: { shape: 'path', d: 'M 27 23 Q 32 27 37 23', stroke: '#5d4037', strokeWidth: 1.5, name: 'mouth', above: '$head' } },
      ],
    },
    {
      op: 'part.set',
      input: { part: 'Part id', name: 'New name', '(shape values)': `Only the shape values to change. ${GEO_HELP}`, fill: 'Fill color', stroke: 'Stroke color', strokeWidth: 'Stroke width', opacity: 'Opacity. For a group, only name and opacity can change' },
      summary: 'Changes only the fields you give. The shape kind cannot change',
      example: [{ op: 'part.set', input: { part: 'pt5', fill: '#e53935' } }],
    },
    {
      op: 'part.place',
      input: { part: 'Part or group id', move: 'Move [x, y]', rotate: 'Rotation (degrees, clockwise, -360 to 360)', scale: 'Scale. One number or [horizontal, vertical]. A negative number flips', pivot: 'Anchor point [x, y]. If left out, the one already set, or the center of the part\'s area the first time. null sets it to the center again' },
      summary: 'Sets the placement. Only the fields you give change, and the values are set, not added',
      example: [{ op: 'part.place', input: { part: 'pt3', scale: 1.2 } }],
    },
    {
      op: 'part.group',
      input: { parts: 'List of ids of parts in the same place (the same group or the top level)', name: 'Name of the group' },
      summary: 'Puts several parts into a new group. The group goes where the topmost of those parts was',
      example: [
        { op: 'part.group', as: '$flame', input: { parts: ['pt4', 'pt5'], name: 'flame' } },
        { op: 'part.place', input: { part: '$flame', scale: 1.3, pivot: [32, 47] } },
      ],
    },
    { op: 'part.ungroup', input: { part: 'Group id' }, summary: 'Removes the group and puts the parts inside where the group was, looking the same as before. The placement of the group is written into the parts inside' },
    {
      op: 'part.order',
      input: { part: 'Part id', parent: 'Id of the group to move it into. null for the top level', above: 'Just above this part', below: 'Just below this part' },
      summary: 'Changes the drawing order or the group a part belongs to. It stays in the same place in the picture',
      example: [{ op: 'part.order', input: { part: 'pt7', above: 'pt2' } }],
    },
    { op: 'part.remove', input: { part: 'Part id' }, summary: 'Removes a part. For a group, the parts inside are removed too' },
    {
      op: 'node.add',
      input: { name: 'Name', use: 'label (a label for something you recognized, the default) or goal (a target shape to work toward)', region: 'Area { x, y, w, h }', point: 'Point { x, y }', piece: 'Piece id (q.2.3)', note: 'Note. Can be left out' },
      summary: 'Names and keeps an area, a point or a piece. Do not make a node for a part. Give the part a name instead',
      example: [{ op: 'node.add', input: { name: 'where the head should grow', use: 'goal', region: { x: 200, y: 180, w: 112, h: 110 } } }],
    },
    { op: 'node.set', input: { node: 'Node id', name: 'New name', use: 'label or goal', region: 'New area', point: 'New point', piece: 'New piece', note: 'Note' }, summary: 'Changes a node. Only the fields you give change' },
    { op: 'node.remove', input: { node: 'Node id' }, summary: 'Removes a node. Remove a target shape node once the editing is done' },
  ],
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

export interface SvgLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

const logic: SvgLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 이어 붙인다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const input = op.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new Reject('INVALID_INPUT', 'input must be an object');
      const out = handler(state, input, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'This plugin does not make output for the AI to rewrite. The picture becomes an SVG file through renderOutput' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'part') return { found: true, label: `part ${label(state, r.id)}` };
    if (r.type === 'node') return { found: true, label: label(state, r.id) };
    if (r.type === 'canvas') return { found: true, label: `picture ${r.id}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  exportData: (state, req) => run(() => exportData(state, req)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;

export type { Model, PartNode };
