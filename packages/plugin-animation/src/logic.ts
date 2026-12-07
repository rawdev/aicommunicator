// 애니메이션의 논리(docs/ko/plugins/animation.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 그림 한 장(canvas)을 부품(part)으로 나누어 두고, 부품의 속성이 어느 순간 얼마인지를 키프레임(key)으로 적는다.
// 시간에 붙인 이름은 이름표(mark)다. 부품의 모양과 부품 조작의 입력은 SVG 그림 플러그인(aic.svg)과 같다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 둘도 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.animation/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision, view }): 스스로 움직이는 SVG 파일이나 HTML 파일을 만든다. view 에 time(초)이 있으면 그 순간의 SVG 를 낸다.
// 다른 화면과 데이터를 넘기는 함수 둘(exportData, importData)도 둔다. SVG 그림 화면의 부품을 그대로 들인다.
import {
  boundAfterOrder,
  orderBetween,
  type CallContext,
  type DataDeclaration,
  type Description,
  type ExchangeData,
  type ExchangeNote,
  type ExportRequest,
  type ImportContext,
  type ImportFieldSpec,
  type ImportOk,
  type PlanResult,
  type PluginLogic,
  type ProjectResult,
  type StateSnapshot,
  type Violation,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { glyphMap, GLYPH_OVERFLOW, GLYPHS, overlaps, type Rect } from '../../image-quad/src/index.ts';
import {
  boxOf,
  center,
  colorInput,
  fmt,
  fmt1,
  GEO_FIELDS,
  geoProblem,
  IDENTITY,
  insideFill,
  invert,
  isIdentity,
  isIdentityTurn,
  MAX_D,
  MAX_PARTS,
  MAX_POINTS,
  MAX_SIDE,
  mul,
  nearEdge,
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
  UNIT,
  vecInput,
  type CanvasContent,
  type Geo,
  type GroupContent,
  type Mat,
  type PartContent,
  type Place,
  type ShapeContent,
  type ShapeKind,
  type Vec,
} from './geometry.ts';
import {
  all,
  anchorOf,
  buildModel,
  byIdNumber,
  byKey,
  canvasRecord,
  defaultPivot,
  frameAt,
  groupsOf,
  keyOf,
  propIndex,
  rootOf,
  shapesAt,
  stateAt,
  subtreeOf,
  TYPED,
  type Frame,
  type KeyContent,
  type KeyNode,
  type MarkContent,
  type Model,
  type PartNode,
} from './model.ts';
import { MO_EASES, MO_PROPS, moValueAt, type Ease, type KeyValue, type Prop, type TrackKey } from './motion.js';
import { SAMPLES, sampleById, type Sample } from './samples.ts';
import { movingHtml, movingPart, movingSvg, stillSvg } from './svg.ts';

export const PACKAGE_ID = 'aic.animation';
export const VERSION = '0.2.1';
export const SELECTION_FORMAT = 'aic.animation/selection-1';
const SVG_MEDIA = 'image/svg+xml; charset=utf-8';
const HTML_MEDIA = 'text/html; charset=utf-8';

type S = StateSnapshot;
const partC = (r: RecordValue) => r.content as PartContent;
const MAX_NAME = 100;
const MAX_NOTE = 1000;
const MAX_REASON = 1000;
export const MAX_KEYS = 5000;
export const MAX_MARKS = 200;
export const MIN_DURATION = 0.1;
export const MAX_DURATION = 600;
export const DEFAULT_DURATION = 2;
const MAX_TURN = 3600;

export const PROP_WORD: Record<Prop, string> = { move: 'position', rotate: 'rotation', scale: 'size', opacity: 'opacity', fill: 'fill color', stroke: 'stroke color' };
export const EASE_WORD: Record<Ease, string> = { linear: 'steady', 'ease-in': 'slow start', 'ease-out': 'slow stop', 'ease-in-out': 'slow start and slow stop', hold: 'stays, then jumps' };
const EASE_HELP = MO_EASES.map((e) => `${e}(${EASE_WORD[e]})`).join(', ');
const PROP_HELP = MO_PROPS.map((p) => `${p}(${PROP_WORD[p]})`).join(', ');

// --- 글 ---

const sec = (t: number) => `${fmt(t)}s`;
const q = (t: string) => `"${t}"`;
const propName = (p: Prop) => p;

export function valueText(prop: Prop, v: KeyValue): string {
  if (prop === 'move') return `(${fmt((v as Vec)[0])}, ${fmt((v as Vec)[1])})`;
  if (prop === 'rotate') return `${fmt(v as number)}°`;
  if (prop === 'scale') {
    const s = v as Vec;
    return s[0] === s[1] ? fmt(s[0]) : `width ${fmt(s[0])} height ${fmt(s[1])}`;
  }
  if (prop === 'opacity') return fmt(v as number);
  return String(v);
}
/** 계산한 값은 저장할 때의 자릿수로 맞춰 적는다. */
function roundValue(prop: Prop, v: KeyValue): KeyValue {
  if (prop === 'move') return [r3((v as Vec)[0]), r3((v as Vec)[1])];
  if (prop === 'scale') return [r4((v as Vec)[0]), r4((v as Vec)[1])];
  if (prop === 'rotate' || prop === 'opacity') return r3(v as number);
  return v;
}
const boxText = (r: Rect) => `x ${fmt1(r.x)}~${fmt1(r.x + r.w)} y ${fmt1(r.y)}~${fmt1(r.y + r.h)}`;
const kindWord = (n: PartNode) => (n.c.kind === 'group' ? 'group' : SHAPE_WORD[n.c.shape]);
const partLabel = (n: PartNode) => `(${n.id})${n.c.name ? ` ${q(n.c.name)}` : ''} ${kindWord(n)}`;
const keyText = (prop: Prop, k: TrackKey, withEase = true) => `(${k.id}) ${sec(k.t)} ${valueText(prop, k.value)}${withEase ? ` [${k.ease}]` : ''}`;
const markText = (id: string, c: MarkContent) => `(${id}) ${q(c.name)} ${c.from === c.to ? sec(c.from) : `${sec(c.from)}~${sec(c.to)}`}`;

function geometryText(c: ShapeContent): string {
  const g = c.geo;
  if (c.shape === 'polygon') return `points ${(g.points as Vec[]).map((p) => `${fmt(p[0])},${fmt(p[1])}`).join(' ')}`;
  if (c.shape === 'path') return `d ${q(String(g.d))}`;
  return GEO_FIELDS[c.shape].filter((k) => !(k === 'rx' && c.shape === 'rect' && g.rx === 0)).map((k) => `${k} ${fmt(g[k] as number)}`).join(' ');
}
function paintText(c: ShapeContent): string {
  const out: string[] = [];
  if (c.shape !== 'line') out.push(`fill ${c.fill ?? 'none'}`);
  if (c.stroke) out.push(`stroke ${c.stroke} width ${fmt(c.strokeWidth)}`);
  return out.join(', ');
}
function placeText(p: Place): string {
  const out: string[] = [];
  if (p.move[0] !== 0 || p.move[1] !== 0) out.push(`move (${fmt(p.move[0])}, ${fmt(p.move[1])})`);
  if (p.rotate !== 0) out.push(`rotate ${fmt(p.rotate)}°`);
  if (p.scale[0] !== 1 || p.scale[1] !== 1) out.push(`scale ${valueText('scale', p.scale)}`);
  if (p.pivot) out.push(`pivot (${fmt(p.pivot[0])}, ${fmt(p.pivot[1])})`);
  return out.join(', ');
}
/** 부품 한 줄. 여기 적는 배치와 색은 부품에 적힌 값(키프레임이 없는 속성의 값)이다. */
function partLine(n: PartNode, star = ''): string {
  const c = n.c;
  const bits: string[] = [];
  if (c.kind === 'group') bits.push(`group, ${n.children.length} parts`);
  else bits.push(`${c.shape} ${geometryText(c)}`, paintText(c));
  if (c.opacity !== 1) bits.push(`opacity ${fmt(c.opacity)}`);
  const place = placeText(c.place);
  if (place) bits.push(place);
  const moving = MO_PROPS.filter((p) => n.tracks[p]);
  if (moving.length) bits.push(`${n.keyCount} keyframes (${moving.join(', ')})`);
  return `(${n.id})${star}${c.name ? ` ${q(c.name)}` : ''} ${bits.filter(Boolean).join(', ')}`;
}
/** 한 속성의 키프레임을 시간 차례로 한 줄에. 대괄호는 그 키프레임에서 다음 키프레임까지 변하는 방식이다. */
function trackLine(prop: Prop, keys: readonly TrackKey[], star: (id: string) => string = () => ''): string {
  return `${propName(prop)}: ${keys.map((k, i) => `(${k.id})${star(k.id)} ${sec(k.t)} ${valueText(prop, k.value)}${i + 1 < keys.length ? ` [${k.ease}]` : ''}`).join(' ')}`;
}

// --- 입력 ---

function need(s: S, id: unknown, type: string, what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `The id of the ${what} is required`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${what} ${id}`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is not a ${what} (it is a ${r.type})`);
  return r;
}

function needCanvas(s: S): { r: RecordValue; c: CanvasContent } {
  const r = canvasRecord(s);
  if (!r) throw new Reject('INVALID_STATE', 'There is no picture yet. Start one with canvas.start first');
  return { r, c: r.content as CanvasContent };
}

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], op: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Fields ${op} does not know: ${extra.join(', ')}. Fields it takes: ${allowed.join(', ')}`);
}

function textInput(v: unknown, what: string, ctx: CallContext, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text`);
  const t = v.replace(/\r\n?/g, '\n').trim();
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters (${t.length})`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

const PLACE_KEYS = ['move', 'rotate', 'scale', 'pivot'] as const;
const PAINT_KEYS = ['fill', 'stroke', 'strokeWidth', 'opacity'] as const;

function pointsInput(v: unknown): Vec[] {
  let pairs: unknown[];
  if (typeof v === 'string') {
    const nums = v.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.length % 2 !== 0 || nums.some((x) => !Number.isFinite(x))) throw new Reject('INVALID_INPUT', 'points looks like [[x, y], ...] or "x,y x,y ..."');
    pairs = [];
    for (let i = 0; i < nums.length; i += 2) pairs.push([nums[i], nums[i + 1]]);
  } else if (Array.isArray(v)) pairs = v;
  else throw new Reject('INVALID_INPUT', 'points is a list of corners like [[x, y], ...]');
  if (pairs.length < 3 || pairs.length > MAX_POINTS) throw new Reject('INVALID_INPUT', `A polygon has 3 to ${MAX_POINTS} points (got ${pairs.length})`);
  return pairs.map((p, i) => vecInput(p, `points[${i}]`));
}

/** 도형 값. base 가 있으면(part.set) 주지 않은 칸은 그대로 둔다. 칸의 순서는 GEO_FIELDS 를 따른다. */
function geoInput(shape: ShapeKind, input: Record<string, unknown>, base?: Geo): Geo {
  const g: Geo = {};
  for (const k of GEO_FIELDS[shape]) {
    if (input[k] === undefined) {
      if (base) g[k] = base[k];
      else if (shape === 'rect' && k === 'rx') g[k] = 0;
      else throw new Reject('INVALID_INPUT', `A ${shape} needs ${k}. Shape values: ${GEO_FIELDS[shape].join(', ')}`);
      continue;
    }
    if (k === 'points') g.points = pointsInput(input.points);
    else if (k === 'd') {
      const norm = normalizePath(input.d);
      if ('problem' in norm) throw new Reject('INVALID_INPUT', norm.problem);
      g.d = norm.d;
    } else g[k] = numInput(input[k], `${k} of the ${shape}`);
  }
  const problem = geoProblem(shape, g);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  return g;
}

function scaleInput(v: unknown): Vec {
  const one = (x: unknown, what: string) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 100 || Math.abs(x) < 0.01) {
      throw new Reject('INVALID_INPUT', `${what} is a number whose size is between 0.01 and 100. A negative number flips. Got: ${JSON.stringify(x) ?? 'nothing'}`);
    }
    return r4(x);
  };
  if (typeof v === 'number') return [one(v, 'scale'), one(v, 'scale')];
  if (Array.isArray(v) && v.length === 2) return [one(v[0], 'scale width'), one(v[1], 'scale height')];
  if (v && typeof v === 'object' && Object.keys(v).sort().join() === 'x,y') return [one((v as { x: unknown }).x, 'scale width'), one((v as { y: unknown }).y, 'scale height')];
  throw new Reject('INVALID_INPUT', 'scale is one number (same width and height) or [width, height]');
}

/**
 * 배치. 준 칸만 바꾸고 값은 정하는 값이다(같은 요청이 두 번 들어가도 결과가 같다). 기준점을 주지 않았고 아직 없는데 돌리거나
 * 키우면, 그때 부품 영역의 가운데를 기준점으로 정해 적는다. 그 뒤 도형을 고쳐도 기준점은 움직이지 않는다.
 */
function placeInput(input: Record<string, unknown>, base: Place, pivotFor: () => Vec, keepPivot = false): Place {
  const move = input.move !== undefined ? vecInput(input.move, 'move') : base.move;
  const rotate = input.rotate !== undefined ? numInput(input.rotate, 'rotate (degrees)', { min: -360, max: 360 }) : base.rotate;
  const scale = input.scale !== undefined ? scaleInput(input.scale) : base.scale;
  let pivot = input.pivot === undefined ? base.pivot : input.pivot === null ? null : vecInput(input.pivot, 'pivot');
  const next: Place = { move, rotate, scale, pivot };
  if (pivot === null && (keepPivot || !isIdentityTurn(next))) pivot = pivotFor();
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
    if (input.fill !== undefined && fill !== null) throw new Reject('INVALID_INPUT', 'A line has no fill. Give its color with stroke');
    fill = null;
    if (!stroke) throw new Reject('INVALID_INPUT', 'A line needs a stroke color');
  } else {
    if (fill === undefined && stroke === undefined) throw new Reject('INVALID_INPUT', 'Give fill (fill color) or stroke (stroke color). For no color use "none"');
    fill ??= null;
    stroke ??= null;
    if (fill === null && stroke === null) throw new Reject('INVALID_INPUT', 'With no fill and no stroke color the shape is invisible. Give a color to fill or stroke');
  }
  const strokeWidth = input.strokeWidth !== undefined ? numInput(input.strokeWidth, 'strokeWidth (stroke width)', { min: 0, max: 1000, positive: true }) : (base?.strokeWidth ?? 1);
  const opacity = input.opacity !== undefined ? numInput(input.opacity, 'opacity', { min: 0, max: 1 }) : (base?.opacity ?? 1);
  return { fill, stroke: stroke ?? null, strokeWidth, opacity };
}

function durationInput(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < MIN_DURATION || v > MAX_DURATION) throw new Reject('INVALID_INPUT', `duration (length) is a number of seconds from ${MIN_DURATION} to ${MAX_DURATION}. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return r3(v);
}

/** 시각(초). 0 과 그림의 길이 사이다. 천분의 일 초까지 둔다. */
function timeInput(v: unknown, what: string, duration: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${what} is a number of seconds (write it without quotes). Got: ${JSON.stringify(v) ?? 'nothing'}`);
  const t = r3(v);
  if (t < 0 || t > duration) throw new Reject('INVALID_INPUT', `${what} is between 0 and the picture length ${fmt(duration)}s. Got: ${v}. For a longer motion, first make duration longer with canvas.set`);
  return t;
}

function easeInput(v: unknown): Ease {
  if (typeof v !== 'string' || !(MO_EASES as readonly string[]).includes(v)) throw new Reject('INVALID_INPUT', `ease is one of ${EASE_HELP}. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return v as Ease;
}

function propInput(v: unknown): Prop {
  if (typeof v !== 'string' || propIndex(v) < 0) throw new Reject('INVALID_INPUT', `prop is one of ${PROP_HELP}. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return v as Prop;
}

const KEY_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/;
/** 키프레임의 값. 속성마다 모양이 다르다. 색은 사이의 색을 계산해야 하므로 없음과 투명도가 붙은 색은 받지 않는다. */
function keyValueInput(prop: Prop, v: unknown): KeyValue {
  if (prop === 'move') return vecInput(v, 'move');
  if (prop === 'rotate') return numInput(v, 'rotate (degrees)', { min: -MAX_TURN, max: MAX_TURN });
  if (prop === 'scale') return scaleInput(v);
  if (prop === 'opacity') return numInput(v, 'opacity', { min: 0, max: 1 });
  const c = typeof v === 'string' ? v.trim().toLowerCase() : v;
  if (typeof c !== 'string' || !KEY_COLOR.test(c)) throw new Reject('INVALID_INPUT', `A keyframe's ${prop} is a color like #rgb or #rrggbb. It does not take none or a color with transparency (#rrggbbaa). To make something disappear, use opacity. Got: ${JSON.stringify(v) ?? 'nothing'}`);
  return c.length === 4 ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c;
}

/** 그 속성을 그 부품에 쓸 수 있는지. 못 쓰면 까닭을 돌려준다. */
function propProblem(c: PartContent, id: string, prop: Prop): string | null {
  if (prop !== 'fill' && prop !== 'stroke') return null;
  if (c.kind === 'group') return `${id} is a group, so it has no color. Give ${PROP_WORD[prop]} keyframes to the shapes inside it`;
  if (prop === 'fill' && (c.shape === 'line' || c.fill === null)) return `${id} has no fill, so its fill color cannot move.${c.shape === 'line' ? ' A line uses stroke' : ' First give fill a color with part.set'}`;
  if (prop === 'stroke' && c.stroke === null) return `${id} has no stroke color, so its stroke color cannot move. First give stroke a color with part.set`;
  return null;
}

// --- 그리는 순서(SVG 그림과 같은 방법) ---

/**
 * 들이기의 상태(stepper)에 붙이는 표. 모델의 TYPED 와 같은 까닭이다(부품을 더할 때마다 모든 부품을 훑어 정렬하고, key.set 이 모델 전체를 다시 만들었다).
 * - KIDS: 묶음(null 이면 맨 위)마다 자식 부품을 kidsOf 의 차례(keyOf)로 든 목록.
 * - KEYS: 부품마다 그 부품을 가리키는 키프레임 record.
 * 상태를 바꾸는 곳은 stepper 하나다. 표가 없는 상태(코어가 plan 에 넘긴 것)에서는 이전처럼 훑는다.
 */
interface Kids {
  list: RecordValue[];
  keys: string[];
}
const KIDS = new WeakMap<S, Map<string | null, Kids>>();
const KEYS = new WeakMap<S, Map<string, RecordValue[]>>();
/** KIDS 에 부품을 넣거나(1) 뺀다(-1). 키에 id 가 들어 있어 같은 키는 없으므로 정렬한 차례와 같다(트리와 같다). */
function kidsPut(kids: Map<string | null, Kids>, r: RecordValue, sign: 1 | -1): void {
  const parent = partC(r).parent;
  let e = kids.get(parent);
  if (!e) kids.set(parent, (e = { list: [], keys: [] }));
  const key = keyOf(r);
  let lo = 0;
  let hi = e.keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (e.keys[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  if (sign > 0) {
    e.list.splice(lo, 0, r);
    e.keys.splice(lo, 0, key);
  } else if (e.keys[lo] === key) {
    e.list.splice(lo, 1);
    e.keys.splice(lo, 1);
  }
}
/** KEYS 에 키프레임을 넣거나(1) 뺀다(-1). 부품 안의 차례는 쓰는 곳(nodeOf)이 정한다. */
function keysPut(keys: Map<string, RecordValue[]>, r: RecordValue, sign: 1 | -1): void {
  const part = (r.content as KeyContent).part;
  const list = keys.get(part);
  if (sign > 0) {
    if (list) list.push(r);
    else keys.set(part, [r]);
  } else if (list) {
    const at = list.findIndex((x) => x.id === r.id);
    if (at >= 0) list.splice(at, 1);
  }
}
/** 부품 하나를 가리키는 키프레임 record. */
function partKeys(s: S, part: string): RecordValue[] {
  const keys = KEYS.get(s);
  if (keys) return keys.get(part)?.slice() ?? [];
  return all(s, 'key').filter((r) => (r.content as KeyContent).part === part);
}

/** 묶음 하나(null 이면 맨 위)의 자식 record. 아래에 깔린 것부터다. */
function kidsOf(s: S, parent: string | null, except: ReadonlySet<string> = new Set()): RecordValue[] {
  const kids = KIDS.get(s);
  if (kids) return (kids.get(parent)?.list ?? []).filter((r) => !except.has(r.id));
  return all(s, 'part').filter((r) => partC(r).parent === parent && !except.has(r.id)).sort(byKey);
}

/**
 * 부품 하나의 PartNode(키프레임과 안의 부품까지). 표(KIDS, KEYS)가 없으면 buildModel 이 만든 것이고, 있으면 그 부품의 것만 같은 차례로 만든다.
 * 표로 만든 것은 parent 가 없고 z 와 depth 가 그 부품에서 센 값이다. 그래서 키프레임과 안의 부품만 쓰는 곳(part.set, part.place, key.set)에만 쓴다.
 */
function nodeOf(s: S, id: string): PartNode {
  const kids = KIDS.get(s);
  const keys = KEYS.get(s);
  if (!kids || !keys) return buildModel(s).byId.get(id)!;
  const seen = new Set<string>();
  const make = (r: RecordValue, parent: PartNode | null, depth: number): PartNode => {
    seen.add(r.id);
    const node: PartNode = { id: r.id, c: partC(r), parent, children: [], z: 0, depth, tracks: {}, keyCount: 0 };
    // buildModel 과 같은 차례: 속성의 차례, 시각, id 의 번호
    const own: KeyNode[] = (keys.get(r.id) ?? []).map((k) => ({ id: k.id, c: k.content as KeyContent })).filter((k) => propIndex(k.c.prop) >= 0);
    own.sort((a, b) => propIndex(a.c.prop) - propIndex(b.c.prop) || a.c.t - b.c.t || byIdNumber(a, b));
    for (const k of own) {
      (node.tracks[k.c.prop] ??= []).push({ id: k.id, t: k.c.t, value: k.c.value, ease: k.c.ease });
      node.keyCount += 1;
    }
    if (node.c.kind === 'group') for (const k of kids.get(r.id)?.list ?? []) if (!seen.has(k.id)) node.children.push(make(k, node, depth + 1));
    return node;
  };
  return make(s.records[id], null, 0);
}
const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder(partC(r).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? partC(r).order : keyOf(r)) : undefined);

function parentInput(s: S, v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const r = need(s, v, 'part', 'group (parent)');
  if (partC(r).kind !== 'group') throw new Reject('INVALID_INPUT', `${r.id} is a shape, not a group. Give parent the id of a group`);
  return r.id;
}

const placeWord = (s: S, parent: string | null) => (parent === null ? 'the top level' : `group ${parent}${partC(s.records[parent]).name ? ` (${partC(s.records[parent]).name})` : ''}`);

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
    return { parent, order: orderBetween(leftKey(left), rightKey(right)), where: `${placeWord(s, parent)}, right ${input.above !== undefined ? 'above' : 'below'} ${a.id}` };
  }
  const parent = parentInput(s, input.parent);
  const sibs = kidsOf(s, parent, new Set(self ? [self] : []));
  return { parent, order: orderBetween(leftKey(sibs[sibs.length - 1]), undefined), where: `the top of ${placeWord(s, parent)}` };
}

const near = (a: Mat, b: Mat) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
/** 부품에 적힌 배치의 행렬(키프레임을 보지 않은 것). */
const baseOwn = (n: PartNode): Mat => placeMatrix(n.c.place, n.c.place.pivot ?? defaultPivot(n));
const TURN_PROPS: readonly Prop[] = ['move', 'rotate', 'scale'];
const turnKeys = (n: PartNode) => TURN_PROPS.filter((p) => n.tracks[p]);
const keyIds = (n: PartNode, props: readonly Prop[] = MO_PROPS) => props.flatMap((p) => (n.tracks[p] ?? []).map((k) => k.id));

// --- 조작 ---

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;
const label = (s: S, id: string) => {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'mark') return `mark ${id} (${(r.content as MarkContent).name})`;
  if (r.type === 'key') {
    const k = r.content as KeyContent;
    return `keyframe ${id} (${k.part} ${k.prop} ${sec(k.t)})`;
  }
  if (r.type !== 'part') return id;
  const c = partC(r);
  return `${id} (${c.name ? `${c.name}, ` : ''}${c.kind === 'group' ? 'group' : SHAPE_WORD[c.shape]})`;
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
    throw new Reject('INVALID_INPUT', `shape is one of ${SHAPES.join(', ')}. Text and arcs are not used`);
  }
  return v as ShapeKind;
}

/** 샘플을 record 로 복사한다. 부품은 part.add 와, 키프레임은 key.set 과 같은 검사를 거친다. */
function sampleChanges(sample: Sample, canvasId: string, reason: string, ctx: CallContext, id: (k: number) => string): Change[] {
  const changes: Change[] = [
    {
      id: canvasId,
      type: 'canvas',
      prefix: 'cv',
      after: { width: sample.width, height: sample.height, duration: sample.duration, loop: sample.loop, source: { sample: sample.id, version: sample.version, title: sample.title }, reason } satisfies CanvasContent,
    },
  ];
  const tempOf = new Map(sample.parts.map((x, i) => [x.key, id(i + 1)]));
  const contentOf = new Map<string, PartContent>();
  const lastOrder = new Map<string | null, string>();
  sample.parts.forEach((x, i) => {
    const parent = x.parent ? tempOf.get(x.parent)! : null;
    const prev = lastOrder.get(parent);
    // 새 record 의 id 는 아직 임시 이름이라, 앞 형제의 순서 값 뒤에 어떤 id 가 붙어도 그 뒤에 드는 값을 쓴다
    const order = orderBetween(prev === undefined ? undefined : boundAfterOrder(prev), undefined);
    lastOrder.set(parent, order);
    const place: Place = { ...IDENTITY, pivot: x.pivot ?? null };
    const content: PartContent = x.group
      ? { kind: 'group', name: x.name ?? '', parent, order, opacity: 1, place }
      : { ...shapeFrom({ shape: x.shape, ...x.geo, fill: x.fill, stroke: x.stroke, strokeWidth: x.strokeWidth, name: x.name }, ctx, parent, order), place };
    contentOf.set(x.key, content);
    changes.push({ id: id(i + 1), type: 'part', prefix: 'pt', after: content });
  });
  let k = sample.parts.length + 1;
  for (const key of sample.keys) {
    const c = contentOf.get(key.part)!;
    const problem = propProblem(c, key.part, key.prop);
    if (problem) throw new Reject('INVALID_STATE', problem);
    changes.push({ id: id(k), type: 'key', prefix: 'kf', after: { part: tempOf.get(key.part)!, prop: key.prop, t: timeInput(key.t, 'at', sample.duration), value: keyValueInput(key.prop, key.value), ease: key.ease ?? 'linear' } satisfies KeyContent });
    k += 1;
  }
  for (const mark of sample.marks) {
    changes.push({ id: id(k), type: 'mark', prefix: 'mk', after: { name: mark.name, from: mark.from, to: mark.to, note: '' } satisfies MarkContent });
    k += 1;
  }
  return changes;
}

/**
 * key.shift 와 key.remove 가 받는 키프레임 고르기: key 하나, keys 목록, 또는 part 와 prop 과 from, to. 모델은 part 로 고를 때만 만든다
 * (id 로 고른 키프레임은 record 그대로이고 모델의 keyById 와 같다). 들이기가 다시 들인 부품의 키프레임을 지울 때 모델 전체를 만들지 않으려는 것이다.
 */
function keysInput(s: S, model: () => Model, input: Record<string, unknown>, op: string): KeyNode[] {
  const ways = [input.key !== undefined, input.keys !== undefined, input.part !== undefined].filter(Boolean).length;
  if (ways !== 1) throw new Reject('INVALID_INPUT', `Give ${op} one of: key (one keyframe id), keys (a list of ids), or part (that part's keyframes, narrowed with prop, from and to)`);
  if (input.part === undefined && (input.prop !== undefined || input.from !== undefined || input.to !== undefined)) throw new Reject('INVALID_INPUT', 'Give prop, from and to together with part');
  const keyNode = (r: RecordValue): KeyNode => ({ id: r.id, c: r.content as KeyContent });
  if (input.key !== undefined) return [keyNode(need(s, input.key, 'key', 'keyframe'))];
  if (input.keys !== undefined) {
    if (!Array.isArray(input.keys) || input.keys.length === 0) throw new Reject('INVALID_INPUT', 'keys is a list of keyframe ids');
    return [...new Set(input.keys as unknown[])].map((x) => keyNode(need(s, x, 'key', 'keyframe')));
  }
  const m = model();
  const part = need(s, input.part, 'part', 'part');
  const node = m.byId.get(part.id)!;
  const duration = needCanvas(s).c.duration;
  const props = input.prop === undefined ? MO_PROPS : (Array.isArray(input.prop) ? input.prop : [input.prop]).map(propInput);
  const from = input.from === undefined ? 0 : timeInput(input.from, 'from', duration);
  const to = input.to === undefined ? duration : timeInput(input.to, 'to', duration);
  if (from > to) throw new Reject('INVALID_INPUT', `from (${fmt(from)}) is later than to (${fmt(to)})`);
  const ids = props.flatMap((p) => (node.tracks[p] ?? []).filter((k) => k.t >= from && k.t <= to).map((k) => k.id));
  if (ids.length === 0) throw new Reject('TARGET_NOT_FOUND', `${part.id} has no keyframes in that range (${props.join(', ')}, ${sec(from)}~${sec(to)})`);
  return ids.map((x) => m.keyById.get(x)!);
}

function spanInput(input: Record<string, unknown>, duration: number, base?: { from: number; to: number }): { from: number; to: number } | undefined {
  if (input.at !== undefined && (input.from !== undefined || input.to !== undefined)) throw new Reject('INVALID_INPUT', 'Do not give at (one moment) together with from and to (a time range)');
  if (input.at !== undefined) {
    const t = timeInput(input.at, 'at', duration);
    return { from: t, to: t };
  }
  if (input.from === undefined && input.to === undefined) return undefined;
  const from = input.from !== undefined ? timeInput(input.from, 'from', duration) : base?.from;
  const to = input.to !== undefined ? timeInput(input.to, 'to', duration) : base?.to;
  if (from === undefined || to === undefined) throw new Reject('INVALID_INPUT', 'For a time range give from and to together. For one moment give at');
  if (from > to) throw new Reject('INVALID_INPUT', `from (${fmt(from)}) is later than to (${fmt(to)})`);
  return { from, to };
}

const OPERATIONS: Record<string, Handler> = {
  'canvas.start': (s, input, id, ctx) => {
    onlyKeys(input, ['sample', 'width', 'height', 'duration', 'loop', 'reason'], 'canvas.start');
    const existing = canvasRecord(s);
    if (existing) {
      const c = existing.content as CanvasContent;
      throw new Reject('INVALID_STATE', `There is only one picture. ${existing.id} already started ${c.source ? `from sample ${c.source.sample}` : 'as an empty picture'} (${fmt(c.width)}×${fmt(c.height)}, ${sec(c.duration)}). Change the length with canvas.set`);
    }
    const reason = textInput(input.reason, 'reason', ctx, MAX_REASON);
    if (reason === '') throw new Reject('INVALID_INPUT', 'Write a reason. It shows later why the picture started this way');
    const catalog = SAMPLES.map((x) => x.id).join(', ');
    if (input.sample !== undefined) {
      if (input.width !== undefined || input.height !== undefined || input.duration !== undefined || input.loop !== undefined) throw new Reject('INVALID_INPUT', 'When you start from a sample, leave out width, height, duration and loop. The sample has its own. Change the length with canvas.set after starting');
      const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
      if (!sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${JSON.stringify(input.sample)}. Samples: ${catalog}`);
      const n = sample.parts.length;
      return {
        changes: sampleChanges(sample, id(0), reason, ctx, id),
        summary: `Started the picture (${id(0)}): sample ${sample.id} (${sample.title}) version ${sample.version}, ${sample.width}×${sample.height}, length ${sec(sample.duration)}, ${n} parts (${id(1)} to ${id(n)}), ${sample.keys.length} keyframes, ${sample.marks.length} marks. Reason: ${reason}`,
      };
    }
    const side = (v: unknown, what: string) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_SIDE) throw new Reject('INVALID_INPUT', `For an empty picture give ${what} as a whole number from 1 to ${MAX_SIDE}. To start from a sample, give sample one of ${catalog}`);
      return v;
    };
    const width = side(input.width, 'width');
    const height = side(input.height, 'height');
    const duration = input.duration === undefined ? DEFAULT_DURATION : durationInput(input.duration);
    if (input.loop !== undefined && typeof input.loop !== 'boolean') throw new Reject('INVALID_INPUT', 'loop is true or false');
    const loop = input.loop !== false;
    return {
      changes: [{ id: id(0), type: 'canvas', prefix: 'cv', after: { width, height, duration, loop, source: null, reason } satisfies CanvasContent }],
      summary: `Started the picture (${id(0)}): empty picture ${width}×${height}, length ${sec(duration)}, ${loop ? 'loops' : 'plays once'}. Reason: ${reason}`,
    };
  },

  'canvas.set': (s, input) => {
    onlyKeys(input, ['duration', 'loop'], 'canvas.set');
    const { r, c } = needCanvas(s);
    if (input.duration === undefined && input.loop === undefined) throw new Reject('INVALID_INPUT', 'Give duration (length in seconds), loop (true or false), or both');
    const duration = input.duration === undefined ? c.duration : durationInput(input.duration);
    if (input.loop !== undefined && typeof input.loop !== 'boolean') throw new Reject('INVALID_INPUT', 'loop is true or false');
    const loop = input.loop === undefined ? c.loop : input.loop;
    if (duration < c.duration) {
      const late = all(s, 'key').filter((k) => (k.content as KeyContent).t > duration).sort(byIdNumber);
      const lateMarks = all(s, 'mark').filter((k) => (k.content as MarkContent).to > duration).sort(byIdNumber);
      if (late.length || lateMarks.length) {
        const ids = [...late, ...lateMarks].map((x) => x.id);
        throw new Reject('INVALID_STATE', `Making the length ${sec(duration)} would leave ${ids.length} keyframes or marks after it outside (${ids.slice(0, 12).join(', ')}${ids.length > 12 ? ' and more' : ''}). First pull them earlier with key.shift, or tidy them with key.remove, mark.set or mark.remove`);
      }
    }
    const words: string[] = [];
    if (duration !== c.duration) words.push(`length ${sec(c.duration)} to ${sec(duration)}`);
    if (loop !== c.loop) words.push(loop ? 'loops' : 'plays once');
    return { changes: [{ id: r.id, type: 'canvas', after: { ...c, duration, loop } satisfies CanvasContent }], summary: `Changed picture ${r.id}: ${words.join(', ') || 'nothing changed'}` };
  },

  'part.add': (s, input, id, ctx) => {
    needCanvas(s);
    const shape = shapeInput(input.shape);
    onlyKeys(input, ['shape', ...GEO_FIELDS[shape], ...PAINT_KEYS, 'name', 'parent', 'above', 'below', ...PLACE_KEYS], `part.add(${shape})`);
    const pos = positionInput(s, input, null);
    const content = shapeFrom(input, ctx, pos.parent, pos.order);
    return {
      changes: [{ id: id(0), type: 'part', prefix: 'pt', after: content }],
      summary: `Added a part (${id(0)}): ${SHAPE_WORD[shape]}${content.name ? ` "${content.name}"` : ''}, at ${pos.where}`,
    };
  },

  'part.set': (s, input, _id, ctx) => {
    const r = need(s, input.part, 'part', 'part');
    const c = partC(r);
    const node = nodeOf(s, r.id);
    // 키프레임이 있는 속성은 부품에 적힌 값이 그림에 보이지 않는다. 조용히 받으면 바뀌지 않는 그림을 두고 헤맨다
    for (const p of ['opacity', 'fill', 'stroke'] as Prop[]) {
      if (input[p] !== undefined && node.tracks[p]) throw new Reject('INVALID_STATE', `${r.id} has keyframes for ${propName(p)} (${keyIds(node, [p]).join(', ')}), so the value written on the part does not show in the picture. To change the value at a moment use key.set or key.update. To remove the motion use key.remove`);
    }
    const changed: string[] = [];
    let next: PartContent;
    if (c.kind === 'group') {
      onlyKeys(input, ['part', 'name', 'opacity'], 'part.set (group)');
      const name = input.name !== undefined ? textInput(input.name, 'name', ctx, MAX_NAME) : c.name;
      const opacity = input.opacity !== undefined ? numInput(input.opacity, 'opacity', { min: 0, max: 1 }) : c.opacity;
      next = { ...c, name, opacity } satisfies GroupContent;
    } else {
      if (input.shape !== undefined && input.shape !== c.shape) throw new Reject('INVALID_INPUT', `The shape kind cannot change (${c.shape}). Add a new kind with part.add and remove this one with part.remove`);
      onlyKeys(input, ['part', 'shape', 'name', ...GEO_FIELDS[c.shape], ...PAINT_KEYS], `part.set (${c.shape})`);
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
    return { changes: [{ id: r.id, type: 'part', after: next }], summary: `Changed ${label(s, r.id)}: ${changed.length ? changed.join(', ') : 'nothing changed'}` };
  },

  'part.place': (s, input) => {
    const r = need(s, input.part, 'part', 'part');
    onlyKeys(input, ['part', ...PLACE_KEYS], 'part.place');
    if (!PLACE_KEYS.some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', 'Give at least one of move, rotate, scale and pivot');
    const c = partC(r);
    const node = nodeOf(s, r.id);
    for (const p of TURN_PROPS) {
      if (input[p] !== undefined && node.tracks[p]) throw new Reject('INVALID_STATE', `${r.id} has keyframes for ${propName(p)} (${keyIds(node, [p]).join(', ')}), so the placement written on the part does not show in the picture. To change the value at a moment use key.set or key.update. To remove the motion use key.remove`);
    }
    // 돌림이나 크기의 키프레임이 있는 부품은 기준점을 비울 수 없다. null 을 주면 가운데로 다시 정한다
    const place = placeInput(input, c.place, () => defaultPivot(node), Boolean(node.tracks.rotate || node.tracks.scale));
    const next = { ...c, place } as PartContent;
    const words: string[] = [];
    if (input.move !== undefined) words.push(`move (${fmt(place.move[0])}, ${fmt(place.move[1])})`);
    if (input.rotate !== undefined) words.push(`rotate ${fmt(place.rotate)}°`);
    if (input.scale !== undefined) words.push(place.scale[0] === place.scale[1] ? `scale ${fmt(place.scale[0])}` : `scale width ${fmt(place.scale[0])} height ${fmt(place.scale[1])}`);
    if (place.pivot && (input.pivot !== undefined || c.place.pivot === null)) words.push(`pivot (${fmt(place.pivot[0])}, ${fmt(place.pivot[1])})`);
    return { changes: [{ id: r.id, type: 'part', after: next }], summary: `Placed ${label(s, r.id)}: ${words.join(', ') || 'nothing changed'}` };
  },

  'part.group': (s, input, id, ctx) => {
    onlyKeys(input, ['parts', 'name'], 'part.group');
    if (!Array.isArray(input.parts) || input.parts.length === 0) throw new Reject('INVALID_INPUT', 'Give parts a list of the part ids to group');
    const ids = [...new Set(input.parts as unknown[])];
    const members = ids.map((x) => need(s, x, 'part', 'part to group'));
    const parent = partC(members[0]).parent;
    const stray = members.filter((r) => partC(r).parent !== parent);
    if (stray.length) throw new Reject('INVALID_INPUT', `Parts to group must be in the same place (the same group or the top level). ${members[0].id} is in ${placeWord(s, parent)}, ${stray.map((r) => `${r.id} is in ${placeWord(s, partC(r).parent)}`).join(', ')}. First move them to the same place with part.order`);
    const name = textInput(input.name, 'name', ctx, MAX_NAME);
    // 새 묶음은 묶은 부품 가운데 맨 위의 것이 있던 곳에 둔다
    const set = new Set(members.map((r) => r.id));
    const sibs = kidsOf(s, parent);
    const top = Math.max(...members.map((r) => sibs.findIndex((x) => x.id === r.id)));
    const left = sibs.slice(0, top).filter((r) => !set.has(r.id)).pop();
    const right = sibs.slice(top + 1).find((r) => !set.has(r.id));
    const group: GroupContent = { kind: 'group', name, parent, order: orderBetween(leftKey(left), rightKey(right)), opacity: 1, place: IDENTITY };
    const inside = sibs.filter((r) => set.has(r.id));
    return {
      changes: [{ id: id(0), type: 'part', prefix: 'pt', after: group }, ...inside.map((r) => ({ id: r.id, type: 'part', after: { ...partC(r), parent: id(0) } as PartContent, moved: true }))],
      summary: `Made a group (${id(0)})${name ? ` "${name}"` : ''}: ${inside.map((r) => r.id).join(', ')}, in ${placeWord(s, parent)}. The keyframes of the parts inside stay as they are`,
    };
  },

  'part.ungroup': (s, input) => {
    onlyKeys(input, ['part'], 'part.ungroup');
    const g = need(s, input.part, 'part', 'group');
    const gc = partC(g);
    if (gc.kind !== 'group') throw new Reject('INVALID_INPUT', `${g.id} is not a group`);
    const m = buildModel(s);
    const gn = m.byId.get(g.id)!;
    if (gn.keyCount > 0) throw new Reject('INVALID_STATE', `Group ${g.id} has keyframes (${keyIds(gn).slice(0, 8).join(', ')}${gn.keyCount > 8 ? ' and more' : ''}), so it cannot be ungrouped. Ungrouping would lose that motion. First remove the group's keyframes with key.remove`);
    const inside = kidsOf(s, g.id);
    const gm = baseOwn(gn);
    const turned = !isIdentity(gc.place);
    const sibs = kidsOf(s, gc.parent);
    const at = sibs.findIndex((r) => r.id === g.id);
    const right = sibs[at + 1];
    let left = sibs[at - 1];
    const changes: Change[] = [];
    for (const r of inside) {
      const c = partC(r);
      const kn = m.byId.get(r.id)!;
      if (turned && turnKeys(kn).length) throw new Reject('INVALID_STATE', `Group ${g.id} has a placement (move, rotate, scale) and ${r.id} inside it has ${turnKeys(kn).join(', ')} keyframes. Ungrouping would mean rewriting all those keyframe values, and this plugin does not do that. Reset the group's placement with part.place (move [0, 0], rotate 0, scale 1) and then ungroup`);
      const place = turned ? placeFromMatrix(mul(gm, baseOwn(kn)), c.place.pivot ?? defaultPivot(kn), c.place.pivot) : c.place;
      if (!place) throw new Reject('INVALID_STATE', `Joining the placement of group ${g.id} with that of ${r.id} mixes rotation with unequal width and height scale, which skews the shape. First make one of them scale width and height equally, or set its rotation to 0`);
      const order = orderBetween(leftKey(left), rightKey(right));
      const next = { ...c, parent: gc.parent, order, place, opacity: kn.tracks.opacity ? c.opacity : r3(c.opacity * gc.opacity) } as PartContent;
      changes.push({ id: r.id, type: 'part', after: next, moved: true });
      left = { ...r, content: next };
    }
    changes.push({ id: g.id, type: 'part', after: null });
    return { changes, summary: `Ungrouped and removed ${label(s, g.id)}: the parts inside (${inside.map((r) => r.id).join(', ') || 'none'}) still show in the same spot in ${placeWord(s, gc.parent)}` };
  },

  'part.order': (s, input) => {
    onlyKeys(input, ['part', 'parent', 'above', 'below'], 'part.order');
    const r = need(s, input.part, 'part', 'part');
    if (!('parent' in input) && input.above === undefined && input.below === undefined) throw new Reject('INVALID_INPUT', 'Give one of parent (the group to move into, null for the top level), above and below');
    const c = partC(r);
    const pos = positionInput(s, input, r.id);
    const m = buildModel(s);
    const node = m.byId.get(r.id)!;
    if (pos.parent !== null && subtreeOf(node).some((x) => x.id === pos.parent)) throw new Reject('INVALID_INPUT', `${pos.parent} is ${r.id} itself or a group inside it, so ${r.id} cannot move into it`);
    let place: Place | null = c.place;
    let kept = '';
    if (pos.parent !== c.parent) {
      // 감싼 묶음들의 첫 순간의 배치가 다르면, 첫 순간에 보이는 곳이 그대로이게 배치를 다시 적는다
      const frame = frameAt(m, 0);
      const from = c.parent ? (frame.get(c.parent)?.world ?? UNIT) : UNIT;
      const to = pos.parent ? (frame.get(pos.parent)?.world ?? UNIT) : UNIT;
      if (!near(from, to)) {
        if (turnKeys(node).length) throw new Reject('INVALID_STATE', `${r.id} has ${turnKeys(node).join(', ')} keyframes and the target group has a different placement. Moving it would mean rewriting all those keyframe values, and this plugin does not do that. Move it into a group with the same placement, or remove the keyframes first`);
        const inv = invert(to);
        place = inv ? placeFromMatrix(mul(inv, mul(from, baseOwn(node))), c.place.pivot ?? defaultPivot(node), c.place.pivot) : null;
        if (!place) throw new Reject('INVALID_STATE', `Moving ${r.id} into ${placeWord(s, pos.parent)} mixes the two placements (rotation and unequal width and height scale), which skews the shape. First make the group scale width and height equally, or set its rotation to 0`);
        kept = '. The placement was rewritten so it shows in the same spot at the first moment';
      }
    }
    const next = { ...c, parent: pos.parent, order: pos.order, place } as PartContent;
    return { changes: [{ id: r.id, type: 'part', after: next, moved: true }], summary: `Moved ${label(s, r.id)}: to ${pos.where}${kept}` };
  },

  'part.remove': (s, input) => {
    onlyKeys(input, ['part'], 'part.remove');
    const r = need(s, input.part, 'part', 'part');
    const m = buildModel(s);
    const parts = subtreeOf(m.byId.get(r.id)!);
    // 키프레임은 부품 없이는 뜻이 없어 함께 지운다
    const keys = parts.flatMap((n) => keyIds(n));
    return {
      changes: [...keys.map((x) => ({ id: x, type: 'key', after: null })), ...parts.map((n) => ({ id: n.id, type: 'part', after: null }))],
      summary: `Removed a part (${label(s, r.id)})${parts.length > 1 ? `, with the ${parts.length - 1} parts inside it` : ''}${keys.length ? `, with its ${keys.length} keyframes` : ''}`,
    };
  },

  'key.set': (s, input, id) => {
    onlyKeys(input, ['part', 'at', ...MO_PROPS, 'ease'], 'key.set');
    const { c: cv } = needCanvas(s);
    const r = need(s, input.part, 'part', 'part');
    const c = partC(r);
    const t = timeInput(input.at, 'at (time)', cv.duration);
    const props = MO_PROPS.filter((p) => input[p] !== undefined);
    if (props.length === 0) throw new Reject('INVALID_INPUT', `Give at least one value for that moment: ${PROP_HELP}. Example: { part: "${r.id}", at: ${fmt(t)}, rotate: 30 }`);
    const ease = input.ease === undefined ? undefined : easeInput(input.ease);
    const node = nodeOf(s, r.id);
    const changes: Change[] = [];
    const words: string[] = [];
    let fresh = 0;
    for (const prop of props) {
      const problem = propProblem(c, r.id, prop);
      if (problem) throw new Reject('INVALID_INPUT', problem);
      const value = keyValueInput(prop, input[prop]);
      const old = (node.tracks[prop] ?? []).find((k) => k.t === t);
      if (old) {
        changes.push({ id: old.id, type: 'key', after: { part: r.id, prop, t, value, ease: ease ?? old.ease } satisfies KeyContent });
        words.push(`${prop} ${valueText(prop, value)} (changed ${old.id})`);
      } else {
        const kid = id(fresh);
        fresh += 1;
        changes.push({ id: kid, type: 'key', prefix: 'kf', after: { part: r.id, prop, t, value, ease: ease ?? 'linear' } satisfies KeyContent });
        words.push(`${prop} ${valueText(prop, value)} (${kid})`);
      }
    }
    // 돌림과 크기는 기준점이 있어야 한다. 처음이면 부품 영역의 가운데로 정해 부품에 적는다
    let pivotNote = '';
    if (c.place.pivot === null && (props.includes('rotate') || props.includes('scale'))) {
      const pivot = defaultPivot(node);
      changes.push({ id: r.id, type: 'part', after: { ...c, place: { ...c.place, pivot } } as PartContent });
      pivotNote = `. Set the pivot to the center of the part's area (${fmt(pivot[0])}, ${fmt(pivot[1])})`;
    }
    return { changes, summary: `Keyframe of ${label(s, r.id)} at ${sec(t)}: ${words.join(', ')}${ease ? `, ${ease} until the next keyframe` : ''}${pivotNote}` };
  },

  'key.update': (s, input) => {
    onlyKeys(input, ['key', 'at', 'value', 'ease'], 'key.update');
    const { c: cv } = needCanvas(s);
    const r = need(s, input.key, 'key', 'keyframe');
    const k = r.content as KeyContent;
    if (input.at === undefined && input.value === undefined && input.ease === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of at (time), value and ease (how it changes)');
    const t = input.at === undefined ? k.t : timeInput(input.at, 'at (time)', cv.duration);
    const value = input.value === undefined ? k.value : keyValueInput(k.prop, input.value);
    const ease = input.ease === undefined ? k.ease : easeInput(input.ease);
    if (t !== k.t) {
      const clash = all(s, 'key').find((x) => x.id !== r.id && (x.content as KeyContent).part === k.part && (x.content as KeyContent).prop === k.prop && (x.content as KeyContent).t === t);
      if (clash) throw new Reject('INVALID_STATE', `${k.part} already has keyframe ${clash.id} for ${propName(k.prop)} at ${sec(t)}. Change it with key.update or remove it with key.remove, then move this one`);
    }
    const words: string[] = [];
    if (t !== k.t) words.push(`time ${sec(k.t)} to ${sec(t)}`);
    if (JSON.stringify(value) !== JSON.stringify(k.value)) words.push(`value ${valueText(k.prop, k.value)} to ${valueText(k.prop, value)}`);
    if (ease !== k.ease) words.push(`ease ${k.ease} to ${ease}`);
    return { changes: [{ id: r.id, type: 'key', after: { ...k, t, value, ease } satisfies KeyContent }], summary: `Changed keyframe ${r.id} (${k.part} ${k.prop}): ${words.join(', ') || 'nothing changed'}` };
  },

  'key.shift': (s, input) => {
    onlyKeys(input, ['key', 'keys', 'part', 'prop', 'from', 'to', 'by'], 'key.shift');
    const { c: cv } = needCanvas(s);
    const m = buildModel(s);
    const picked = keysInput(s, () => m, input, 'key.shift');
    if (typeof input.by !== 'number' || !Number.isFinite(input.by) || r3(input.by) === 0) throw new Reject('INVALID_INPUT', 'by is the time to move, in seconds. Positive moves later, negative moves earlier. 0 is not accepted');
    const by = r3(input.by);
    const set = new Set(picked.map((k) => k.id));
    const out = picked.filter((k) => r3(k.c.t + by) < 0 || r3(k.c.t + by) > cv.duration);
    if (out.length) throw new Reject('INVALID_INPUT', `Moving by ${fmt(by)}s puts ${out.map((k) => `${k.id} (${sec(k.c.t)})`).slice(0, 8).join(', ')}${out.length > 8 ? ' and more' : ''} outside 0 to the length ${sec(cv.duration)}. Make by smaller, or make the length longer with canvas.set`);
    for (const k of picked) {
      const t = r3(k.c.t + by);
      const clash = (m.byId.get(k.c.part)?.tracks[k.c.prop] ?? []).find((x) => x.t === t && !set.has(x.id));
      if (clash) throw new Reject('INVALID_STATE', `Moving ${k.id} to ${sec(t)} lands on keyframe ${clash.id} of the same part and property. Move that one too, or remove it first`);
    }
    return {
      changes: picked.map((k) => ({ id: k.id, type: 'key', after: { ...k.c, t: r3(k.c.t + by) } satisfies KeyContent })),
      summary: `Moved ${picked.length} keyframes ${fmt(Math.abs(by))}s ${by > 0 ? 'later' : 'earlier'}: ${picked.map((k) => k.id).slice(0, 12).join(', ')}${picked.length > 12 ? ' and more' : ''}`,
    };
  },

  'key.remove': (s, input) => {
    onlyKeys(input, ['key', 'keys', 'part', 'prop', 'from', 'to'], 'key.remove');
    const picked = keysInput(s, () => buildModel(s), input, 'key.remove');
    return {
      changes: picked.map((k) => ({ id: k.id, type: 'key', after: null })),
      summary: `Removed ${picked.length} keyframes: ${picked.map((k) => `${k.id} (${k.c.part} ${k.c.prop} ${sec(k.c.t)})`).slice(0, 12).join(', ')}${picked.length > 12 ? ' and more' : ''}`,
    };
  },

  'mark.add': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'at', 'from', 'to', 'note'], 'mark.add');
    const { c: cv } = needCanvas(s);
    const name = textInput(input.name, 'name', ctx, MAX_NAME);
    if (name === '') throw new Reject('INVALID_INPUT', 'A mark needs a name. The person and the AI point to this moment or time range by that name');
    const span = spanInput(input, cv.duration);
    if (!span) throw new Reject('INVALID_INPUT', 'Give at (one moment, in seconds) or from and to (a time range, in seconds)');
    const content: MarkContent = { name, from: span.from, to: span.to, note: textInput(input.note, 'note', ctx, MAX_NOTE) };
    return { changes: [{ id: id(0), type: 'mark', prefix: 'mk', after: content }], summary: `Added mark ${markText(id(0), content)}` };
  },

  'mark.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['mark', 'name', 'at', 'from', 'to', 'note'], 'mark.set');
    const { c: cv } = needCanvas(s);
    const r = need(s, input.mark, 'mark', 'mark');
    const c = r.content as MarkContent;
    const name = input.name !== undefined ? textInput(input.name, 'name', ctx, MAX_NAME) : c.name;
    if (name === '') throw new Reject('INVALID_INPUT', 'The name of a mark cannot be empty');
    const span = spanInput(input, cv.duration, c) ?? { from: c.from, to: c.to };
    const next: MarkContent = { name, from: span.from, to: span.to, note: input.note !== undefined ? textInput(input.note, 'note', ctx, MAX_NOTE) : c.note };
    return { changes: [{ id: r.id, type: 'mark', after: next }], summary: `Changed mark ${markText(r.id, c)} to ${markText(r.id, next)}` };
  },

  'mark.remove': (s, input) => {
    onlyKeys(input, ['mark'], 'mark.remove');
    const r = need(s, input.mark, 'mark', 'mark');
    return { changes: [{ id: r.id, type: 'mark', after: null }], summary: `Removed mark ${markText(r.id, r.content as MarkContent)}` };
  },
};

// --- 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'part' && partC(r).parent) return [{ from: r.id, to: partC(r).parent!, kind: 'parent' }];
  if (r.type === 'key') return [{ from: r.id, to: (r.content as KeyContent).part, kind: 'part' }];
  return [];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function keyValueProblem(prop: Prop, v: unknown): string | null {
  const pair = (x: unknown): x is Vec => Array.isArray(x) && x.length === 2 && finite(x[0]) && finite(x[1]);
  if (prop === 'move') return pair(v) ? null : 'A move value is [x, y]';
  if (prop === 'scale') return pair(v) && v[0] !== 0 && v[1] !== 0 ? null : 'A scale value is [width, height] with no 0';
  if (prop === 'rotate') return finite(v) && Math.abs(v) <= MAX_TURN ? null : `A rotate value is degrees from -${MAX_TURN} to ${MAX_TURN}`;
  if (prop === 'opacity') return finite(v) && v >= 0 && v <= 1 ? null : 'An opacity value is from 0 to 1';
  return typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v) ? null : 'A color value is #rrggbb';
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  const firstChanged = (list: RecordValue[]) => list.map((x) => x.id).find((x) => changedSet.has(x)) ?? list[0]?.id;
  const canvases = all(candidate, 'canvas').sort(byIdNumber);
  if (canvases.length > 1) err(canvases.map((x) => x.id).find((x) => changedSet.has(x)) ?? canvases[1].id, 'second_canvas', `There is only one picture: ${canvases.map((x) => x.id).join(', ')}`);
  const cv = (canvases[0]?.content as CanvasContent | undefined) ?? null;
  const parts = all(candidate, 'part');
  const keys = all(candidate, 'key');
  const marks = all(candidate, 'mark');
  if (!cv && parts.length + keys.length + marks.length > 0) err(firstChanged([...parts, ...keys, ...marks])!, 'no_canvas', 'There are parts, keyframes or marks but no picture (canvas). Start with canvas.start first');
  if (parts.length > MAX_PARTS) err(firstChanged(parts)!, 'too_many_parts', `There can be at most ${MAX_PARTS} parts (there are ${parts.length}). Join or remove small parts`);
  if (keys.length > MAX_KEYS) err(firstChanged(keys)!, 'too_many_keys', `There can be at most ${MAX_KEYS} keyframes (there are ${keys.length})`);
  if (marks.length > MAX_MARKS) err(firstChanged(marks)!, 'too_many_marks', `There can be at most ${MAX_MARKS} marks (there are ${marks.length})`);
  const duration = cv?.duration ?? 0;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'canvas') {
      const c = r.content as CanvasContent;
      if (!Number.isInteger(c.width) || !Number.isInteger(c.height) || c.width < 1 || c.height < 1 || c.width > MAX_SIDE || c.height > MAX_SIDE) err(id, 'bad_canvas', `The picture size is a whole number from 1 to ${MAX_SIDE}`);
      if (!finite(c.duration) || c.duration < MIN_DURATION || c.duration > MAX_DURATION || typeof c.loop !== 'boolean') err(id, 'bad_canvas', `The picture length is ${MIN_DURATION} to ${MAX_DURATION} seconds, and loop is true or false`);
    } else if (r.type === 'part') {
      const problem = partProblem(r.content);
      if (problem) err(id, 'bad_part', `${id}: ${problem}`);
      const p = partC(r).parent;
      if (p !== null && p !== undefined) {
        const to = candidate.records[p];
        if (!to) err(id, 'dangling_ref', `Group ${p}, which holds ${id}, does not exist`);
        else if (to.type !== 'part' || partC(to).kind !== 'group') err(id, 'wrong_ref_type', `The parent ${p} of ${id} must be a group`);
        else {
          const seen = new Set([id]);
          for (let x: string | null = p; x !== null && candidate.records[x]?.type === 'part'; x = partC(candidate.records[x]).parent) {
            if (seen.has(x)) {
              err(id, 'group_cycle', `The groups of ${id} form a loop`);
              break;
            }
            seen.add(x);
          }
        }
      }
    } else if (r.type === 'mark') {
      const c = r.content as MarkContent;
      if (!c || typeof c.name !== 'string' || c.name === '' || typeof c.note !== 'string') err(id, 'bad_mark', `${id}: the mark's name is wrong`);
      else if (!finite(c.from) || !finite(c.to) || c.from < 0 || c.to < c.from) err(id, 'bad_mark', `${id}: the mark's time is wrong`);
    }
  }
  // 지운 묶음을 남은 부품이 가리키면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) for (const r of parts) if (!changedSet.has(r.id) && partC(r).parent && gone.has(partC(r).parent!)) err(r.id, 'dangling_ref', `${r.id} is inside removed group ${partC(r).parent}`);
  // 키프레임은 가리키는 부품, 속성, 시각이 서로 맞아야 한다. 부품이나 길이가 바뀌어도 어긋날 수 있어 모두 본다
  const seenAt = new Map<string, string>();
  for (const r of keys.sort(byIdNumber)) {
    const k = r.content as KeyContent;
    const mine = changedSet.has(r.id);
    if (!k || typeof k.part !== 'string' || propIndex(k.prop) < 0 || !(MO_EASES as readonly string[]).includes(k.ease) || !finite(k.t)) {
      err(r.id, 'bad_key', `${r.id}: the keyframe's part, property, time or ease is wrong`);
      continue;
    }
    const part = candidate.records[k.part];
    if (!part || part.type !== 'part') {
      err(mine ? r.id : k.part, 'dangling_ref', `Part ${k.part}, which keyframe ${r.id} points to, does not exist. To remove a part use part.remove (it removes its keyframes too)`);
      continue;
    }
    const where = mine || !changedSet.has(k.part) ? r.id : k.part;
    const vp = keyValueProblem(k.prop, k.value);
    if (vp) err(r.id, 'bad_key', `${r.id}: ${vp}`);
    const pp = propProblem(partC(part), k.part, k.prop);
    if (pp) err(where, 'key_prop_mismatch', `Keyframe ${r.id}: ${pp}`);
    if (k.t < 0 || k.t > duration) err(mine ? r.id : (canvases[0]?.id ?? r.id), 'key_out_of_time', `The time ${sec(k.t)} of keyframe ${r.id} is outside 0 to the length ${sec(duration)}`);
    if ((k.prop === 'rotate' || k.prop === 'scale') && partC(part).place.pivot === null) err(where, 'no_pivot', `${k.part} has a rotate or scale keyframe (${r.id}) but no pivot. Give a pivot with part.place`);
    const slot = `${k.part} ${k.prop} ${k.t}`;
    const other = seenAt.get(slot);
    if (other) err(mine ? r.id : other, 'same_time_key', `${k.part} has two ${propName(k.prop)} keyframes at ${sec(k.t)} (${other}, ${r.id}). Remove one`);
    else seenAt.set(slot, r.id);
  }
  for (const r of marks) {
    const c = r.content as MarkContent;
    if (c && finite(c.to) && c.to > duration) err(changedSet.has(r.id) ? r.id : (canvases[0]?.id ?? r.id), 'mark_out_of_time', `The time of mark ${r.id} is outside the length ${sec(duration)}`);
  }
  return out;
}

// --- 읽기 ---

const noCanvasText = () =>
  [
    'Your state has no picture yet. If this response lists changes by other participants that are not yet in the shared history, the person already started one on the screen. Then do not start a new one: merge those changes with a request that has no operations, and read again. If there are no such changes, start with canvas.start, either from a built-in sample or as an empty picture with a size and length. Ask the person first which one they want.',
    ...SAMPLES.map((x) => `- ${x.id} (${x.title}) version ${x.version}: ${x.about}`),
    `- Empty picture: give width and height (whole numbers from 1 to ${MAX_SIDE}), duration (length in seconds, ${DEFAULT_DURATION} if left out) and loop (true if left out).`,
  ].join('\n');

type Star = (id: string) => string;
interface Read {
  text: string;
  records: string[];
  label: string;
}

/** 키프레임이 t 초에 어디에 놓이는지: 바로 그 시각, 두 키프레임 사이, 첫 키프레임 앞, 마지막 뒤. */
function whereText(keys: readonly TrackKey[], t: number): string {
  const exact = keys.find((k) => k.t === t);
  if (exact) return `keyframe ${exact.id}`;
  if (t < keys[0].t) return `before the first keyframe ${keys[0].id} (${sec(keys[0].t)}), so it stays at that value`;
  const last = keys[keys.length - 1];
  if (t > last.t) return `after the last keyframe ${last.id} (${sec(last.t)}), so it stays at that value`;
  const i = keys.findIndex((k) => k.t > t);
  return `between ${keys[i - 1].id} (${sec(keys[i - 1].t)}) and ${keys[i].id} (${sec(keys[i].t)}), ${keys[i - 1].ease}`;
}

function overviewRead(m: Model, star: Star): Read {
  const c = m.canvas!.c;
  const shapes = m.order.filter((n) => n.c.kind === 'shape').length;
  const lines = [
    `Animation picture (${m.canvas!.id})${star(m.canvas!.id)}: ${fmt(c.width)}×${fmt(c.height)}, length ${sec(c.duration)}, ${c.loop ? 'starts over when it ends' : 'plays once'}. ${m.order.length} parts (shapes ${shapes}, groups ${m.order.length - shapes}), ${m.keys.length} keyframes, ${m.marks.length} marks.`,
    `Start: ${c.source ? `sample ${c.source.sample} (${c.source.title}) version ${c.source.version}` : 'empty picture'}. Reason: ${c.reason}`,
    'Positions are in picture units and y grows downward. Rotation is in degrees clockwise and time is in seconds. To read the picture at one moment, give scope a value like t=0.6.',
  ];
  if (m.marks.length) lines.push('', 'Marks (names given to times)', ...m.marks.map((x) => `- ${markText(x.id, x.c).replace(`(${x.id})`, `(${x.id})${star(x.id)}`)}${x.c.note ? `. Note: ${x.c.note}` : ''}`));
  lines.push('', m.order.length ? 'Parts (from the bottom layer up. The placement and colors here are the values of properties without keyframes)' : 'There are no parts yet. Draw with part.add.');
  const walk = (n: PartNode) => {
    lines.push(`${'  '.repeat(n.depth)}- ${partLine(n, star(n.id))}`);
    n.children.forEach(walk);
  };
  m.roots.forEach(walk);
  const moving = m.order.filter((n) => n.keyCount > 0);
  if (moving.length) {
    lines.push('', 'Motion (parts with keyframes. Square brackets show how the value changes from that keyframe to the next. Before the first keyframe and after the last, the value stays the same)');
    for (const n of moving) {
      lines.push(`- ${partLabel(n)}`);
      for (const p of MO_PROPS) if (n.tracks[p]) lines.push(`  - ${trackLine(p, n.tracks[p]!, star)}`);
    }
  } else if (m.order.length) lines.push('', 'There is no motion yet. Use key.set to write the value of a part at a moment.');
  return { text: lines.join('\n'), records: [], label: 'Read everything' };
}

function partRead(m: Model, n: PartNode, star: Star): Read {
  const lines = [`Part ${partLine(n, star(n.id))}`];
  const ups = groupsOf(n);
  if (ups.length) lines.push(`Groups around it (nearest first): ${ups.map(partLabel).join(', ')}`);
  const box = frameAt(m, 0).get(n.id)?.box;
  lines.push(box ? `Area it covers at the first moment (0s): ${boxText(box)}` : 'It covers no area (an empty group).');
  const records = [n.id];
  if (n.keyCount) {
    lines.push('Keyframes (square brackets show how the value changes until the next keyframe)');
    for (const p of MO_PROPS) {
      if (!n.tracks[p]) continue;
      lines.push(`- ${trackLine(p, n.tracks[p]!, star)}`);
      records.push(...n.tracks[p]!.map((k) => k.id));
    }
    const still = MO_PROPS.filter((p) => !n.tracks[p] && !propProblem(n.c, n.id, p));
    if (still.length) lines.push(`Properties without keyframes (${still.join(', ')}) always have the value written on the part.`);
  } else lines.push('It has no keyframes. It moves when a group around it moves.');
  if (n.c.kind === 'group') {
    lines.push(n.children.length ? 'Parts inside (from the bottom layer up)' : 'There are no parts inside.');
    const walk = (k: PartNode) => {
      lines.push(`${'  '.repeat(k.depth - n.depth - 1)}- ${partLine(k, star(k.id))}`);
      records.push(k.id);
      k.children.forEach(walk);
    };
    n.children.forEach(walk);
  }
  return { text: lines.join('\n'), records, label: `Part ${n.id}` };
}

function keyRead(m: Model, k: KeyNode): Read {
  const n = m.byId.get(k.c.part);
  const track = n?.tracks[k.c.prop] ?? [];
  const i = track.findIndex((x) => x.id === k.id);
  const lines = [`Keyframe (${k.id}): ${propName(k.c.prop)} of ${n ? partLabel(n) : `(${k.c.part}) a missing part`}, ${sec(k.c.t)}, value ${valueText(k.c.prop, k.c.value)}, ${k.c.ease} (${EASE_WORD[k.c.ease]}) until the next keyframe.`];
  lines.push(i > 0 ? `Just before: ${keyText(k.c.prop, track[i - 1])}` : 'There is no keyframe just before. Before this time the value stays the same.');
  lines.push(i >= 0 && i + 1 < track.length ? `Just after: ${keyText(k.c.prop, track[i + 1])}` : 'There is no keyframe just after. After this time the value stays the same.');
  return { text: lines.join('\n'), records: [k.id, ...(n ? [n.id] : [])], label: `Keyframe ${k.id}` };
}

/** 구간 [from, to] 안에 있는 키프레임을 부품마다 속성마다 적는다. */
function keysBetween(m: Model, from: number, to: number): { lines: string[]; ids: string[] } {
  const lines: string[] = [];
  const ids: string[] = [];
  for (const n of m.order) {
    for (const p of MO_PROPS) {
      const inside = (n.tracks[p] ?? []).filter((k) => k.t >= from && k.t <= to);
      if (!inside.length) continue;
      lines.push(`- ${propName(p)} of ${partLabel(n)}: ${inside.map((k) => keyText(p, k)).join(' ')}`);
      ids.push(...inside.map((k) => k.id));
    }
  }
  return { lines, ids };
}

function markRead(m: Model, x: { id: string; c: MarkContent }, star: Star): Read {
  const lines = [`Mark ${markText(x.id, x.c).replace(`(${x.id})`, `(${x.id})${star(x.id)}`)}${x.c.note ? `. Note: ${x.c.note}` : ''}`];
  const inside = keysBetween(m, x.c.from, x.c.to);
  lines.push(inside.lines.length ? (x.c.from === x.c.to ? 'Keyframes at this moment' : 'Keyframes in this time range') : x.c.from === x.c.to ? 'There are no keyframes at this moment.' : 'There are no keyframes in this time range.', ...inside.lines);
  lines.push(`To read the picture at that moment, give scope t=${fmt(x.c.from)}${x.c.from === x.c.to ? '' : ` or t=${fmt(x.c.to)}`}.`);
  return { text: lines.join('\n'), records: [x.id, ...inside.ids], label: `Mark ${x.id}` };
}

export const MAP_COLS = 16;
const MAX_MOMENT_LINES = 200;

/** t 초의 글자 지도. 맨 위 층의 부품(묶음이면 그 묶음)마다 글자 하나다. 칸마다 그곳 맨 위에 그려진 것의 글자를 적는다. */
function momentMap(m: Model, frame: Frame): { rows: string[]; legend: string[] } {
  const { width, height } = m.canvas!.c;
  const rowsN = Math.max(4, Math.min(24, Math.round((MAP_COLS * height) / width)));
  const glyphOf = new Map(m.roots.map((r, i) => [r.id, i < GLYPHS.length ? GLYPHS[i] : GLYPH_OVERFLOW]));
  const shapes = m.order.filter((n) => n.c.kind === 'shape' && frame.get(n.id)?.box).reverse();
  const rows = glyphMap({ x: 0, y: 0, w: width, h: height }, MAP_COLS, rowsN, (cell) => {
    const lim = Math.min(cell.w, cell.h) * 0.35;
    const cellRect = { x: cell.x, y: cell.y, w: cell.w, h: cell.h };
    for (const n of shapes) {
      const pose = frame.get(n.id)!;
      const b = pose.box!;
      if (!overlaps(b, cellRect) && !(b.x >= cell.x && b.x <= cell.x + cell.w && b.y >= cell.y && b.y <= cell.y + cell.h)) continue;
      // 칸의 가운데를 본다. 칸보다 가는 도형(납작한 그림자 같은 것)은 가운데가 닿지 않아 빠지므로, 가는 쪽은 도형의 가운데 선으로 본다
      const px = b.w < cell.w ? b.x + b.w / 2 : Math.max(b.x, Math.min(b.x + b.w, cell.cx));
      const py = b.h < cell.h ? b.y + b.h / 2 : Math.max(b.y, Math.min(b.y + b.h, cell.cy));
      const thin = (b.w < cell.w || b.h < cell.h) && px >= cell.x && px < cell.x + cell.w && py >= cell.y && py < cell.y + cell.h;
      const canFill = pose.st.fill !== null && (n.c as ShapeContent).shape !== 'line';
      const filled = canFill && (insideFill(pose.outline, cell.cx, cell.cy) || (thin && insideFill(pose.outline, px, py)));
      if (filled || (pose.st.stroke !== null && nearEdge(pose.outline, cell.cx, cell.cy, Math.max(pose.half, lim)))) return rootOf(n).id;
    }
    return null;
  }, (key) => glyphOf.get(key) ?? GLYPH_OVERFLOW);
  const legend = m.roots.filter((r) => rows.some((line) => line.includes(glyphOf.get(r.id)!))).map((r) => `${glyphOf.get(r.id)} ${partLabel(r)}`);
  return { rows, legend };
}

function momentRead(m: Model, t: number): Read {
  const c = m.canvas!.c;
  const frame = frameAt(m, t);
  const lines = [`The picture at ${sec(t)} (length ${sec(c.duration)}, picture ${fmt(c.width)}×${fmt(c.height)}).`];
  const marks = m.marks.filter((x) => x.c.from <= t && t <= x.c.to);
  if (marks.length) lines.push(`Marks over this moment: ${marks.map((x) => markText(x.id, x.c)).join(', ')}`);
  const moving = m.order.filter((n) => n.keyCount > 0);
  const records: string[] = [];
  if (moving.length) {
    lines.push('', 'Values at this moment for parts with keyframes');
    for (const n of moving) {
      const st = frame.get(n.id)!.st;
      const bits = MO_PROPS.filter((p) => n.tracks[p]).map((p) => `${p} ${valueText(p, roundValue(p, st[p] as KeyValue))} (${whereText(n.tracks[p]!, t)})`);
      lines.push(`- ${partLabel(n)}: ${bits.join(', ')}`);
      records.push(n.id);
    }
  } else lines.push('', 'There are no keyframes, so the picture is the same at every moment.');
  lines.push('', 'Area each part covers at this moment (from the bottom layer up)');
  for (const n of m.order.slice(0, MAX_MOMENT_LINES)) {
    const b = frame.get(n.id)?.box;
    lines.push(`${'  '.repeat(n.depth)}- ${partLabel(n)}: ${b ? boxText(b) : 'no area'}`);
  }
  if (m.order.length > MAX_MOMENT_LINES) lines.push(`- and ${m.order.length - MAX_MOMENT_LINES} more. Read them by part id`);
  if (m.order.length) {
    const map = momentMap(m, frame);
    lines.push('', `Letter map (${MAP_COLS} columns by ${map.rows.length} rows. Each cell shows the letter of the top-level part drawn on top there. Empty cells are dots)`, ...map.rows, ...map.legend);
  }
  return { text: lines.join('\n'), records, label: `The picture at ${sec(t)}` };
}

const MOMENT = /^t=(-?\d+(?:\.\d+)?)$/;
export const MAX_TARGETS = 20;

function readScope(m: Model, scope: Scope | null, star: Star): Read {
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (ids.length === 0) return overviewRead(m, star);
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `You can read at most ${MAX_TARGETS} scope targets at once (got ${ids.length})`);
  const reads = ids.map((id): Read => {
    const at = typeof id === 'string' ? MOMENT.exec(id) : null;
    if (at) {
      const t = r3(Number(at[1]));
      const duration = m.canvas!.c.duration;
      if (t < 0 || t > duration) throw new Reject('INVALID_INPUT', `t=${fmt(t)} is not between 0 and the length ${sec(duration)}`);
      return momentRead(m, t);
    }
    const part = m.byId.get(id);
    if (part) return partRead(m, part, star);
    const key = m.keyById.get(id);
    if (key) return keyRead(m, key);
    const mark = m.marks.find((x) => x.id === id);
    if (mark) return markRead(m, mark, star);
    if (m.canvas!.id === id) return overviewRead(m, star);
    throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${JSON.stringify(id)}. A scope is a part id (pt3), a keyframe id (kf5), a mark id (mk2) or a moment (t=0.6)`);
  });
  return { text: reads.map((x) => x.text).join('\n\n'), records: [...new Set(reads.flatMap((x) => x.records))], label: reads.map((x) => x.label).join(', ') };
}

function localBox(c: ShapeContent): Rect | null {
  const b = boxOf(outline(c.shape, c.geo).flatMap((x) => x.pts));
  const half = c.stroke ? c.strokeWidth / 2 : 0;
  return b ? { x: b.x - half, y: b.y - half, w: b.w + 2 * half, h: b.h + 2 * half } : null;
}

/** 화면이 그리는 데이터. 범위와 상관없이 그림 전체, 키프레임 전부, 이름표 전부다. svg 는 첫 순간의 그림이고 화면이 재생 위치에 맞춰 고친다. */
export function screenData(m: Model) {
  const frame = m.canvas ? frameAt(m, 0) : new Map();
  const box = (r: Rect | null | undefined) => (r ? { x: r3(r.x), y: r3(r.y), w: r3(r.w), h: r3(r.h) } : null);
  return {
    package: { id: PACKAGE_ID, version: VERSION },
    selectionFormat: SELECTION_FORMAT,
    canvas: m.canvas ? { id: m.canvas.id, width: m.canvas.c.width, height: m.canvas.c.height, duration: m.canvas.c.duration, loop: m.canvas.c.loop, source: m.canvas.c.source, reason: m.canvas.c.reason } : null,
    svg: stillSvg(m, 0),
    parts: m.order.map((n) => {
      const c = n.c;
      const shape = c.kind === 'shape' ? { shape: c.shape, fill: c.fill, stroke: c.stroke, strokeWidth: c.strokeWidth } : {};
      return {
        id: n.id,
        kind: c.kind,
        name: c.name,
        parent: n.parent?.id ?? null,
        z: n.z,
        depth: n.depth,
        ...shape,
        opacity: c.opacity,
        place: c.place,
        /** 움직임이 지나는 곳을 그릴 때의 점(자기 배치를 적용하기 전의 위치). */
        anchor: anchorOf(n).map(r3) as Vec,
        /** 도형이 자기 배치를 적용하기 전에 차지하는 영역(선 굵기 포함). 화면이 어느 순간의 테두리를 계산할 때 쓴다. 묶음은 null 이다. */
        local: c.kind === 'shape' ? box(localBox(c)) : null,
        /** 첫 순간에 차지하는 영역. */
        box: box(frame.get(n.id)?.box),
        keys: n.keyCount,
        ...(c.kind === 'group' ? { children: n.children.map((k) => k.id) } : {}),
      };
    }),
    keys: m.keys.filter((k) => m.byId.has(k.c.part)).map((k) => ({ id: k.id, part: k.c.part, prop: k.c.prop, t: k.c.t, value: k.c.value, ease: k.c.ease })),
    marks: m.marks.map((x) => ({ id: x.id, name: x.c.name, from: x.c.from, to: x.c.to, note: x.c.note })),
    samples: SAMPLES.map((x) => ({ id: x.id, version: x.version, title: x.title, about: x.about, width: x.width, height: x.height, duration: x.duration, parts: x.parts.length, keys: x.keys.length })),
    props: MO_PROPS.map((p) => ({ id: p, word: PROP_WORD[p] })),
    eases: MO_EASES.map((e) => ({ id: e, word: EASE_WORD[e] })),
    limits: { parts: MAX_PARTS, keys: MAX_KEYS, marks: MAX_MARKS, side: MAX_SIDE, minDuration: MIN_DURATION, maxDuration: MAX_DURATION, d: MAX_D, points: MAX_POINTS },
  };
}
export type ScreenData = ReturnType<typeof screenData>;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const m = buildModel(s);
  const scoped = !!(scope && (scope.target !== undefined || (scope.targets && scope.targets.length)));
  if (!m.canvas) return { text: noCanvasText(), scopeLabel: 'No picture', json: screenData(m) };
  const read = readScope(m, scope, (id) => (starred.has(id) ? ' *' : ''));
  return { text: read.text, scopeLabel: read.label, json: screenData(m), ...(scoped ? { records: read.records } : {}) };
}

// --- 선택 설명(animation.md 6절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. 위치는 그림 단위이고 시각은 초다.
 * - at, playing: 사람이 보고 있던 순간과 재생 중이었는지. 언제나 있다.
 * - targets: 고른 대상. props 가 있으면 그 부품의 그 속성만, 없으면 부품 전체다.
 * - time: 고른 순간(from 과 to 가 같다)이나 구간. mark 는 이름표를 눌러 골랐을 때 그 이름표다.
 * - keys: 하나씩 고른 키프레임. seen 은 대상과 시간으로 골랐을 때 그 안에 있던 키프레임이다.
 * - point, area: 그림 위의 위치.
 * labels 는 그때의 이름이다. 지워진 것이 무엇이었는지 적는 데 쓴다.
 */
export interface AnimationSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  at: number;
  playing?: boolean;
  targets?: Array<{ part: string; props?: Prop[] }>;
  time?: { from: number; to: number } | null;
  mark?: string | null;
  keys?: string[];
  seen?: string[];
  point?: { x: number; y: number } | null;
  area?: { x: number; y: number; w: number; h: number } | null;
  labels?: Record<string, string>;
}

const idList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string' && x !== ''));

export function selectionProblem(v: unknown): string | null {
  const x = v as AnimationSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The selection format is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no drawing basis (rev)';
  if (!finite(x.at) || x.at < 0) return 'The selection has no moment the person was looking at (at, in seconds)';
  if (x.targets !== undefined) {
    if (!Array.isArray(x.targets) || x.targets.length > 2000) return 'The selection targets is a list';
    for (const t of x.targets) {
      if (!t || typeof t.part !== 'string' || t.part === '') return 'Each item in targets needs part (a part id)';
      if (t.props !== undefined && (!Array.isArray(t.props) || t.props.some((p) => propIndex(p) < 0))) return `props in targets is a list of ${MO_PROPS.join(', ')}`;
    }
  }
  if (x.time !== undefined && x.time !== null && !(finite(x.time.from) && finite(x.time.to) && x.time.from >= 0 && x.time.from <= x.time.to)) return 'The selection time is { from, to } and from is not later than to';
  if (!idList(x.keys) || !idList(x.seen)) return 'The selection keys and seen are lists of keyframe ids';
  if (x.mark !== undefined && x.mark !== null && typeof x.mark !== 'string') return 'The selection mark is a mark id';
  if (x.point !== undefined && x.point !== null && !(finite(x.point.x) && finite(x.point.y))) return 'The selection point is { x, y }';
  if (x.area !== undefined && x.area !== null && !(finite(x.area.x) && finite(x.area.y) && finite(x.area.w) && finite(x.area.h) && x.area.w >= 0 && x.area.h >= 0)) return 'The selection area is { x, y, w, h }';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'The selection labels is an object from id to text';
  return null;
}

const MAX_SELECTION_TARGETS = 30;
const MAX_SELECTION_KEYS = 60;

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT' | 'INVALID_STATE'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as AnimationSelection;
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE', summary: 'There is no picture, so the selection cannot be described' };
  const cv = m.canvas.c;
  const clamp = (t: number) => Math.min(r3(t), cv.duration);
  const at = clamp(sel.at);
  const gone = new Set<string>();
  const targets: string[] = [];
  const add = (id: string) => {
    if (!targets.includes(id)) targets.push(id);
  };
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const lines: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Things changed after that (now ${input.current}). The values below are computed again from the current state.` : '';
  lines.push(`Basis when selected: ${sel.rev}.${now} Picture ${fmt(cv.width)}×${fmt(cv.height)}, length ${sec(cv.duration)}, ${cv.loop ? 'loops' : 'plays once'}. Positions are in picture units and time is in seconds.`);
  lines.push(sel.playing ? `The person sent this while it was playing. The play position when sent was ${sec(at)} (they were not looking at one paused moment).` : `The paused moment the person was looking at: ${sec(at)}.`);

  // 고른 시간
  const time = sel.time ? { from: clamp(sel.time.from), to: clamp(sel.time.to) } : null;
  const moment = time !== null && time.from === time.to;
  if (sel.mark) {
    const mk = m.marks.find((x) => x.id === sel.mark);
    if (mk) {
      add(mk.id);
      lines.push(`Selected mark: ${markText(mk.id, mk.c)}${mk.c.note ? `. Note: ${mk.c.note}` : ''}${time && (mk.c.from !== time.from || mk.c.to !== time.to) ? `. When selected its time was ${moment ? sec(time.from) : `${sec(time.from)}~${sec(time.to)}`} (the mark changed after that)` : ''}`);
    } else {
      gone.add(sel.mark);
      lines.push(`The selected mark (${sel.mark}) ${was(sel.mark)} has since been removed.`);
    }
  }
  if (time) {
    const over = m.marks.filter((x) => x.id !== sel.mark && x.c.from <= time.to && time.from <= x.c.to);
    lines.push(`Selected time: ${moment ? `the moment ${sec(time.from)}` : `from ${sec(time.from)} to ${sec(time.to)} (${sec(r3(time.to - time.from))} long)`}.${over.length ? ` Overlapping marks: ${over.map((x) => markText(x.id, x.c)).join(', ')}.` : ''}`);
  } else if (!sel.keys?.length) lines.push('No time was selected. The values below are for the moment the person was looking at.');
  // 값을 읽는 순간: 고른 시간이 있으면 그 처음, 없으면 보고 있던 순간
  const t0 = time ? time.from : at;
  const t1 = time ? time.to : at;
  const frame0 = frameAt(m, t0);
  const frame1 = t1 === t0 ? frame0 : frameAt(m, t1);
  const valueAt = (n: PartNode, p: Prop, t: number) => valueText(p, roundValue(p, (moValueAt(p, n.tracks[p], t) ?? stateAt(n, t)[p]) as KeyValue));

  // 대상
  const picked = sel.targets ?? [];
  if (picked.length) {
    lines.push(`${picked.length} selected targets${picked.length > 1 ? ' (the person picked them one by one. All of them are targets)' : ''}:`);
    for (const target of picked.slice(0, MAX_SELECTION_TARGETS)) {
      const n = m.byId.get(target.part);
      if (!n) {
        gone.add(target.part);
        lines.push(`- (${target.part}) ${was(target.part)} (since removed)`);
        continue;
      }
      add(n.id);
      const ups = groupsOf(n);
      const chosen = target.props?.length ? MO_PROPS.filter((p) => target.props!.includes(p)) : null;
      lines.push(`- ${partLabel(n)}${ups.length ? `, groups around it (nearest first) ${ups.map(partLabel).join(', ')}` : ''}${chosen ? `. Selected properties: ${chosen.map(propName).join(', ')}` : '. No property was selected (the whole part)'}`);
      const props = chosen ?? MO_PROPS.filter((p) => n.tracks[p]);
      for (const p of props) {
        const keys = n.tracks[p];
        if (!keys) {
          const bad = propProblem(n.c, n.id, p);
          lines.push(`  - ${propName(p)}: ${bad ? `cannot be used on this part (${bad})` : `no keyframes. Always ${valueAt(n, p, t0)} (the value written on the part). To make it move, write ${p} for this part with key.set`}`);
          continue;
        }
        if (!time) {
          lines.push(`  - ${propName(p)}: ${valueAt(n, p, at)} at the moment being looked at (${whereText(keys, at)}). All keyframes: ${keys.slice(0, MAX_SELECTION_KEYS).map((k) => keyText(p, k)).join(' ')}${keys.length > MAX_SELECTION_KEYS ? ` and ${keys.length - MAX_SELECTION_KEYS} more` : ''}`);
        } else if (moment) {
          lines.push(`  - ${propName(p)}: ${valueAt(n, p, t0)} at this moment (${whereText(keys, t0)})`);
        } else {
          const inside = keys.filter((k) => k.t >= t0 && k.t <= t1);
          const before = keys.filter((k) => k.t < t0).pop();
          const after = keys.find((k) => k.t > t1);
          lines.push(
            `  - ${propName(p)}: ${valueAt(n, p, t0)} at ${sec(t0)}, ${valueAt(n, p, t1)} at ${sec(t1)}. Keyframes in the range: ${inside.length ? inside.slice(0, MAX_SELECTION_KEYS).map((k) => keyText(p, k)).join(' ') : 'none'}. Just before: ${before ? keyText(p, before) : 'none'}. Just after: ${after ? keyText(p, after) : 'none'}`,
          );
          inside.forEach((k) => add(k.id));
        }
      }
      if (!chosen && props.length === 0) lines.push(`  - No keyframes. Values written on the part: ${placeText(n.c.place) || 'no placement'}, opacity ${fmt(n.c.opacity)}${ups.some((g) => g.keyCount > 0) ? '. It moves with the keyframes of the groups around it' : ''}`);
      else if (!chosen) {
        const still = MO_PROPS.filter((p) => !n.tracks[p] && !propProblem(n.c, n.id, p));
        if (still.length) lines.push(`  - Properties without keyframes: ${still.map((p) => `${p} ${valueAt(n, p, t0)}`).join(', ')}`);
      }
      const b0 = frame0.get(n.id)?.box;
      const b1 = frame1.get(n.id)?.box;
      if (b0) lines.push(`  - Area it covers in the picture: ${boxText(b0)} at ${sec(t0)}${t1 !== t0 && b1 ? `, ${boxText(b1)} at ${sec(t1)}` : ''}`);
    }
    if (picked.length > MAX_SELECTION_TARGETS) lines.push(`- and ${picked.length - MAX_SELECTION_TARGETS} more: ${picked.slice(MAX_SELECTION_TARGETS).map((x) => x.part).join(', ')}`);
    const lost = (sel.seen ?? []).filter((id) => !m.keyById.has(id));
    if (lost.length) {
      lost.forEach((id) => gone.add(id));
      lines.push(`Keyframes that were inside when selected but have since been removed: ${lost.map((id) => `(${id}) ${was(id)}`).join(', ')}`);
    }
  }

  // 키프레임
  const keyIdsPicked = [...new Set(sel.keys ?? [])];
  if (keyIdsPicked.length) {
    lines.push(`${keyIdsPicked.length} selected keyframes (the person picked them one by one):`);
    for (const id of keyIdsPicked.slice(0, MAX_SELECTION_KEYS)) {
      const k = m.keyById.get(id);
      const n = k ? m.byId.get(k.c.part) : undefined;
      if (!k || !n) {
        gone.add(id);
        lines.push(`- (${id}) ${was(id)} (since removed)`);
        continue;
      }
      add(id);
      const track = n.tracks[k.c.prop] ?? [];
      const i = track.findIndex((x) => x.id === id);
      lines.push(`- (${id}) ${propName(k.c.prop)} of ${partLabel(n)}, ${sec(k.c.t)}, value ${valueText(k.c.prop, k.c.value)}, ${k.c.ease} until the next keyframe. Just before: ${i > 0 ? keyText(k.c.prop, track[i - 1]) : 'none'}. Just after: ${i + 1 < track.length ? keyText(k.c.prop, track[i + 1]) : 'none'}`);
    }
    if (keyIdsPicked.length > MAX_SELECTION_KEYS) lines.push(`- and ${keyIdsPicked.length - MAX_SELECTION_KEYS} more: ${keyIdsPicked.slice(MAX_SELECTION_KEYS).join(', ')}`);
  }

  // 그림 위의 위치
  if (sel.point) {
    const { x, y } = sel.point;
    const stack = shapesAt(m, frame0, x, y);
    lines.push(`Pointed spot: (${fmt(x)}, ${fmt(y)}), in the picture at ${sec(t0)}.`);
    if (stack.length) {
      add(stack[0].id);
      lines.push(`Part drawn on top at that spot at that moment: ${partLabel(stack[0])}${stack[0].parent ? ` (inside group ${stack[0].parent.id})` : ''}${stack.length > 1 ? `. Below it: ${stack.slice(1, 6).map(partLabel).join(', ')}` : ''}`);
    } else lines.push('Nothing is drawn at that spot at that moment (empty space). If the person says "move it here" or "up to here", this spot is where it should go.');
  }
  if (sel.area) {
    const r: Rect = { x: sel.area.x, y: sel.area.y, w: sel.area.w, h: sel.area.h };
    const over = m.order.filter((n) => n.c.kind === 'shape' && frame0.get(n.id)?.box && overlaps(frame0.get(n.id)!.box!, r));
    lines.push(`Pointed area: ${boxText(r)}, ${fmt(r.w)}×${fmt(r.h)}, in the picture at ${sec(t0)}.`);
    lines.push(over.length ? `${over.length} shapes overlap this area at that moment (from the bottom layer up):` : 'No part overlaps this area at that moment (empty space).');
    for (const n of over.slice(0, MAX_SELECTION_TARGETS)) {
      add(n.id);
      lines.push(`- ${partLabel(n)}, ${boxText(frame0.get(n.id)!.box!)}${n.parent ? ` (inside group ${n.parent.id})` : ''}`);
    }
    if (over.length > 1) lines.push('Several parts overlap. Decide which one to change from what the person said, or ask the person.');
  }

  if (!picked.length && !keyIdsPicked.length && !sel.point && !sel.area) lines.push(time || sel.mark ? 'No part or keyframe was selected. The person is talking about the whole picture at that time. Read that moment by giving scope t=seconds.' : 'Nothing was selected. The person is talking about the whole picture at the moment they were looking at.');
  // 무엇에 조작을 보내면 되는지
  if (keyIdsPicked.some((id) => m.keyById.has(id))) lines.push('Change the value, time or ease of these keyframes with key.update. If the person says "only this", send it to these keyframes only.');
  else if (picked.some((x) => m.byId.has(x.part))) {
    const some = picked.find((x) => m.byId.has(x.part))!;
    const prop = some.props?.[0] ?? 'move';
    lines.push(time && !moment ? `To change only the motion in this range, change the keyframes inside it with key.update, or add values at moments in between with key.set (for example { part: "${some.part}", at: ${fmt(r3((t0 + t1) / 2))}, ${prop}: ... }). Do not touch keyframes outside the range.` : `To change the value at this moment, send key.set with at ${fmt(t0)} (it changes the keyframe at that time if there is one, or makes one). If properties were selected, change only those.`);
  }
  return { text: lines.join('\n'), targets, gone: [...gone] };
}

// --- 출력(animation.md 9절) ---

/**
 * AI 가 그림을 읽을 때 받는 보기 조건(032 30절 13번). 한 순간(time)을 보고, 그 순간의 한 영역(region)이나 부품 하나(part)만 크게 본다.
 * 코어가 여기 밝힌 칸 이름만 넘기고, 값은 renderOutput 이 본다. 보기 조건이 없으면 움직이는 SVG 를 내고, 코어가 그것을 그린 그림은 0초의 것이다.
 * 영역과 부품은 SVG 의 viewBox 만 좁힌다. 코어는 읽은 그림의 긴 변을 size 로 맞추므로 좁힌 만큼 크게 보인다.
 */
/** read_content 가 한 번에 보이는 순간의 수(코어의 그림 한도 8), mark 범위를 나누는 순간의 수. */
export const MAX_FRAMES = 8;
const RANGE_FRAMES = 5;
const TIME_HELP = 'The time to see, in seconds. A number from 0 to the picture length. 0 if left out';
const VIEWS = [
  { summary: 'See the picture at one moment. Without it you see the picture at 0s', input: { time: TIME_HELP }, example: { time: 0.6 } },
  { summary: 'See only one area of the picture at a moment, larger', input: { time: TIME_HELP, region: 'The area in picture units, { x, y, w, h }. It must be inside the picture' }, example: { time: 0.6, region: { x: 60, y: 10, w: 40, h: 40 } } },
  { summary: 'See one part at a moment, larger. The view fits the area the part covers at that moment, with a small margin', input: { time: TIME_HELP, part: 'A part or group id, such as pt3. Do not give it together with region' }, example: { time: 0.6, part: 'pt3' } },
  { summary: `read_content only: see several moments at once, one small picture each. Without a view read_content shows the start, every quarter of the length, the end and the marked times. Add region or part to see only that area at each moment (part fits one area that holds the part at all these moments)`, input: { times: `A list of 1 to ${MAX_FRAMES} times in seconds` }, example: { times: [0, 0.3, 0.6, 0.9] } },
  { summary: `read_content only: see the moments of one mark. A time range mark gives ${RANGE_FRAMES} even moments over it, a moment mark gives that moment`, input: { mark: 'A mark id, such as mk1' }, example: { mark: 'mk1', part: 'pt3' } },
];
const VIEW_KEYS = ['time', 'region', 'part'];

type ViewPick = { t: number; box?: { x: number; y: number; w: number; h: number }; region?: Rect; part?: string };

/** 보기 조건의 값을 본다. 틀리면 거절 글, 맞으면 시각과 보이는 범위다. */
function viewInput(m: Model, view: Record<string, unknown>): ViewPick | { error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND'; summary: string } {
  const { width, height, duration } = m.canvas!.c;
  const extra = Object.keys(view).filter((k) => !VIEW_KEYS.includes(k));
  if (extra.some((k) => k === 'times' || k === 'mark')) return { error: 'INVALID_INPUT', summary: 'times and mark are for read_content, which gives several moments at once. read_image shows one moment and takes time, region and part' };
  if (extra.length) return { error: 'INVALID_INPUT', summary: `The view does not know: ${extra.join(', ')}. It takes: ${VIEW_KEYS.join(', ')}` };
  let t = 0;
  if (view.time !== undefined) {
    const time = view.time;
    if (typeof time !== 'number' || !Number.isFinite(time)) return { error: 'INVALID_INPUT', summary: `time is a number of seconds (for example 0.6). Got: ${JSON.stringify(time) ?? 'nothing'}` };
    if (time < 0 || time > duration) return { error: 'INVALID_INPUT', summary: `time is seconds from 0 to ${fmt(duration)} (the length of this picture). Got: ${fmt(time)}` };
    t = r3(time);
  }
  if (view.region !== undefined && view.part !== undefined) return { error: 'INVALID_INPUT', summary: 'Give region or part, not both. region is an area you choose. part fits the view to one part' };
  if (view.region !== undefined) {
    const r = view.region as Record<string, unknown>;
    const ok = r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).sort().join() === 'h,w,x,y' && [r.x, r.y, r.w, r.h].every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!ok) return { error: 'INVALID_INPUT', summary: `region is { x, y, w, h } in picture units, four numbers. Got: ${JSON.stringify(view.region)}` };
    const b = { x: r3(r.x as number), y: r3(r.y as number), w: r3(r.w as number), h: r3(r.h as number) };
    if (!(b.w > 0 && b.h > 0)) return { error: 'INVALID_INPUT', summary: `The w and h of region must be greater than 0. Got: w ${fmt(b.w)}, h ${fmt(b.h)}` };
    if (b.x < 0 || b.y < 0 || b.x + b.w > width || b.y + b.h > height) {
      return { error: 'INVALID_INPUT', summary: `region must be inside the picture (x 0~${fmt(width)}, y 0~${fmt(height)}). Got: x ${fmt(b.x)}~${fmt(b.x + b.w)}, y ${fmt(b.y)}~${fmt(b.y + b.h)}. To see a part that moves outside the picture, give part instead` };
    }
    return { t, box: b, region: b };
  }
  if (view.part !== undefined) {
    const id = view.part;
    if (typeof id !== 'string' || id === '') return { error: 'INVALID_INPUT', summary: `part is a part or group id, such as pt3. Got: ${JSON.stringify(id)}` };
    const node = m.byId.get(id);
    if (!node) return { error: 'TARGET_NOT_FOUND', summary: `There is no part ${id}. Parts: ${m.order.slice(0, 30).map((n) => n.id).join(', ')}${m.order.length > 30 ? ' and more' : ''}` };
    const b = frameAt(m, t).get(id)?.box;
    if (!b || !(b.w > 0 || b.h > 0)) return { error: 'INVALID_INPUT', summary: `${id} covers no area at ${sec(t)} (an empty group or a shape with no size), so there is nothing to see` };
    // 여백은 긴 변의 1할(그림이 작아도 1 단위 이상). 납작한 부품(선 같은 것)은 짧은 쪽도 긴 변만큼의 여백을 둔다
    const pad = Math.max(1, Math.max(b.w, b.h) * 0.1);
    const box = { x: r3(b.x - pad), y: r3(b.y - pad), w: r3(b.w + pad * 2), h: r3(b.h + pad * 2) };
    return { t, box, part: id };
  }
  return { t };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  const format = req?.format ?? 'svg';
  if (format !== 'svg' && format !== 'html') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `Animation output is svg (a moving SVG) or html (it does not make ${String(req?.format)})` };
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE' as const, summary: 'There is no picture. Start one with canvas.start first' };
  const src = m.canvas.c.source;
  const meta = `${PACKAGE_ID} ${VERSION}; canvas ${m.canvas.id}${src ? `; sample ${src.sample}@${src.version}` : ''}${req?.revision ? `; revision ${req.revision}` : ''}`;
  const name = src ? src.sample : 'animation';
  const basis = { canvas: m.canvas.id, source: src, revision: req?.revision ?? null, parts: m.order.length, keys: m.keys.length, duration: m.canvas.c.duration, loop: m.canvas.c.loop };
  // 보기 조건: 한 순간의 그림, 그 순간의 한 영역이나 부품 하나. 모르는 값을 무시하고 전체를 내지 않는다(AI 가 그 부분을 본 줄 알게 된다)
  const view = req?.view;
  if (view !== undefined && view !== null) {
    if (typeof view !== 'object' || Array.isArray(view)) return { error: 'INVALID_INPUT' as const, summary: `The view is an object like { "time": seconds } or { "time": seconds, "part": "pt3" }. Got: ${JSON.stringify(view)}` };
    if (Object.keys(view).length > 0) {
      if (format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: 'A view comes only as svg (html is a file that moves by itself)' };
      const v = viewInput(m, view as Record<string, unknown>);
      if ('error' in v) return v;
      const tag = v.part ? `-${v.part}` : v.region ? `-x${fmt(v.region.x)}y${fmt(v.region.y)}w${fmt(v.region.w)}h${fmt(v.region.h)}` : '';
      const extra = { time: v.t, ...(v.region ? { region: v.region } : {}), ...(v.part ? { part: v.part, box: v.box } : {}) };
      return { ok: true as const, mediaType: SVG_MEDIA, fileName: `${name}-${fmt(v.t)}s${tag}.svg`, content: stillSvg(m, v.t, v.box)!, basis: { ...basis, ...extra } };
    }
  }
  if (format === 'html') return { ok: true as const, mediaType: HTML_MEDIA, fileName: `${name}.html`, content: movingHtml(m, src ? src.title : 'Animation', meta)!, basis };
  return { ok: true as const, mediaType: SVG_MEDIA, fileName: `${name}.svg`, content: movingSvg(m, meta)!, basis };
}

/**
 * 다른 화면이 낸 HTML 쪽(html 디자인의 쪽)에 넣는 부분 하나(코어 032 30절 15번). html 파일과 같은 움직이는 그림 부분(svg.ts 의 movingPart)이고
 * 누르면 멈춘다. 그림의 id 와 @keyframes 이름은 문서 전체에 걸리므로 인스턴스 id 를 앞에 붙여 한 쪽의 다른 그림과 겹치지 않게 한다.
 */
function renderPart(s: S, req: { revision?: string; instance?: string }) {
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE' as const, summary: 'There is no picture. Start one with canvas.start first' };
  const src = m.canvas.c.source;
  const prefix = typeof req?.instance === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(req.instance) ? `${req.instance}-` : 'part-';
  return { ok: true as const, part: movingPart(m, src ? src.title : 'Animation', prefix)! };
}

// --- 여러 순간 한 번에 보기(read_content, 코어 032 38절, rawdev 2026-11-26 "글과 여러 순간 그림") ---

/**
 * 움직임은 그림 한 장으로 보이지 않는다. read_content 는 여러 순간의 그림을 차례대로 한 번에 준다. 앞에 글 한 조각(그림의 크기와 길이,
 * 순간마다 무엇이 움직이는 중인지), 뒤에 순간마다 SVG 한 장이고 이름표는 시각과 그 시각의 mark 이름이다.
 * 보기 조건 times(시각 목록)나 mark(그 범위를 고르게, 한 순간 mark 면 그 순간)로 순간을 고르고, part 나 region 을 더하면 그 곳만 크게 본다.
 * part 는 순간마다 보이는 곳을 바꾸지 않고, 고른 순간들에서 그 부품이 차지한 곳을 모두 담는 하나의 곳으로 맞춘다. 그래야 움직임이 보인다.
 */
const CONTENT_KEYS = ['times', 'mark', 'time', 'region', 'part'];

/** 아무 조건이 없을 때의 순간: 0초, 길이의 4분의 1마다, 끝과 mark 의 시각. mark 에 아주 가까운 고른 시각은 뺀다. 많으면 mark 를 고르게 줄인다. */
export function defaultTimes(m: Model): number[] {
  const d = m.canvas!.c.duration;
  const marks = [...new Set(m.marks.flatMap((x) => [x.c.from, x.c.to]).map(r3))].filter((t) => t >= 0 && t <= d).sort((a, b) => a - b);
  const near = d / 20;
  const even = [0, 0.25, 0.5, 0.75, 1].map((f) => r3(d * f)).filter((t, i, all) => i === 0 || i === all.length - 1 || !marks.some((x) => Math.abs(x - t) < near));
  let times = [...new Set([...even, ...marks])].sort((a, b) => a - b);
  if (times.length > MAX_FRAMES) {
    const inner = marks.filter((t) => t > 0 && t < d);
    const keep = Array.from({ length: Math.min(MAX_FRAMES - 2, inner.length) }, (_, i) => inner[Math.round((i * (inner.length - 1)) / Math.max(1, MAX_FRAMES - 3))]);
    times = [...new Set([0, ...keep, r3(d)])].sort((a, b) => a - b);
  }
  return times;
}

function contentView(m: Model, view: Record<string, unknown>): { times: number[]; box?: Rect; part?: string; why: string } | { error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND'; summary: string } {
  const d = m.canvas!.c.duration;
  const extra = Object.keys(view).filter((k) => !CONTENT_KEYS.includes(k));
  if (extra.length) return { error: 'INVALID_INPUT', summary: `read_content does not know: ${extra.join(', ')}. It takes: ${CONTENT_KEYS.join(', ')}` };
  const given = ['times', 'mark', 'time'].filter((k) => view[k] !== undefined);
  if (given.length > 1) return { error: 'INVALID_INPUT', summary: `Give only one of times, mark and time. Got: ${given.join(', ')}` };
  let times: number[];
  let why: string;
  if (view.times !== undefined) {
    const list = view.times;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_FRAMES || !list.every((t) => typeof t === 'number' && Number.isFinite(t))) {
      return { error: 'INVALID_INPUT', summary: `times is a list of 1 to ${MAX_FRAMES} numbers of seconds, like [0, 0.3, 0.6]. Got: ${JSON.stringify(list)}` };
    }
    const out = list.filter((t) => t < 0 || t > d);
    if (out.length) return { error: 'INVALID_INPUT', summary: `times are seconds from 0 to ${fmt(d)} (the length of this picture). Outside: ${out.map(fmt).join(', ')}` };
    times = [...new Set(list.map(r3))].sort((a, b) => a - b);
    why = 'the moments you asked for';
  } else if (view.mark !== undefined) {
    const id = view.mark;
    if (typeof id !== 'string' || id === '') return { error: 'INVALID_INPUT', summary: `mark is a mark id, such as mk1. Got: ${JSON.stringify(id)}` };
    const mk = m.marks.find((x) => x.id === id);
    if (!mk) return { error: 'TARGET_NOT_FOUND', summary: `There is no mark ${id}. Marks: ${m.marks.length ? m.marks.slice(0, 30).map((x) => `${x.id} "${x.c.name}"`).join(', ') : 'none'}` };
    const { from, to } = mk.c;
    times = from === to ? [r3(from)] : [...new Set(Array.from({ length: RANGE_FRAMES }, (_, i) => r3(from + ((to - from) * i) / (RANGE_FRAMES - 1))))];
    why = from === to ? `the moment of mark ${id} "${mk.c.name}"` : `${RANGE_FRAMES} even moments over mark ${id} "${mk.c.name}" (${sec(from)}~${sec(to)})`;
  } else if (view.time !== undefined) {
    const time = view.time;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > d) return { error: 'INVALID_INPUT', summary: `time is seconds from 0 to ${fmt(d)}. Got: ${JSON.stringify(time)}` };
    times = [r3(time)];
    why = 'the moment you asked for';
  } else {
    times = defaultTimes(m);
    why = 'the start, every quarter of the length, the end and the marked times';
  }
  if (view.region !== undefined && view.part !== undefined) return { error: 'INVALID_INPUT', summary: 'Give region or part, not both. region is an area you choose. part fits the view to one part' };
  if (view.region !== undefined) {
    // 영역의 검사는 read_image 와 같다
    const v = viewInput(m, { region: view.region });
    if ('error' in v) return v;
    return { times, box: v.box, why };
  }
  if (view.part !== undefined) {
    const id = view.part;
    if (typeof id !== 'string' || id === '') return { error: 'INVALID_INPUT', summary: `part is a part or group id, such as pt3. Got: ${JSON.stringify(id)}` };
    if (!m.byId.get(id)) return { error: 'TARGET_NOT_FOUND', summary: `There is no part ${id}. Parts: ${m.order.slice(0, 30).map((n) => n.id).join(', ')}${m.order.length > 30 ? ' and more' : ''}` };
    const boxes = times.map((t) => frameAt(m, t).get(id)?.box).filter((b): b is Rect => Boolean(b && (b.w > 0 || b.h > 0)));
    if (!boxes.length) return { error: 'INVALID_INPUT', summary: `${id} covers no area at these moments (an empty group or a shape with no size), so there is nothing to see` };
    const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
    const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
    const pad = Math.max(1, Math.max(x1 - x0, y1 - y0) * 0.1);
    return { times, box: { x: r3(x0 - pad), y: r3(y0 - pad), w: r3(x1 - x0 + pad * 2), h: r3(y1 - y0 + pad * 2) }, part: id, why };
  }
  return { times, why };
}

/** 한 순간에 걸친 mark 의 이름(한 순간 mark 는 그 이름, 범위 mark 는 시작과 끝에서만). */
function marksAt(m: Model, t: number): string[] {
  return m.marks.filter((x) => (x.c.from === x.c.to ? r3(x.c.from) === t : r3(x.c.from) === t || r3(x.c.to) === t))
    .map((x) => (x.c.from === x.c.to ? `"${x.c.name}"` : r3(x.c.from) === t ? `start of "${x.c.name}"` : `end of "${x.c.name}"`));
}

/** 그 순간 값이 바뀌는 중인 부품(키프레임 사이에 있고 앞뒤 값이 다른 것). */
function movingAt(m: Model, t: number): string[] {
  const out: string[] = [];
  for (const node of m.order) {
    const props = MO_PROPS.filter((p) => {
      const tr = node.tracks[p];
      if (!tr || tr.length < 2) return false;
      const i = tr.findIndex((k) => k.t > t);
      return i > 0 && JSON.stringify(tr[i - 1].value) !== JSON.stringify(tr[i].value) && tr[i - 1].ease !== 'hold';
    });
    if (props.length) out.push(`${label0(node)} ${props.map(propName).join(', ')}`);
  }
  return out;
}

const label0 = (node: PartNode) => (node.c.name ? `${node.c.name} (${node.id})` : node.id);

function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }) {
  const m = buildModel(s);
  if (!m.canvas) return { parts: [{ type: 'text' as const, text: 'There is no picture yet. Start one with canvas.start.' }] };
  const v = contentView(m, req?.view ?? {});
  if ('error' in v) return v;
  const c = m.canvas.c;
  const where = v.part ? `, each fitted to the area ${v.part} covers over these moments` : v.box ? `, each showing only the area x ${fmt(v.box.x)}, y ${fmt(v.box.y)}, w ${fmt(v.box.w)}, h ${fmt(v.box.h)}` : '';
  const lines = [
    `Animation picture ${m.canvas.id}: ${fmt(c.width)}×${fmt(c.height)}, length ${sec(c.duration)}, ${c.loop ? 'starts over when it ends' : 'plays once'}. ${v.times.length} picture${v.times.length === 1 ? '' : 's'} below, in time order: ${v.why}${where}.`,
    'What is changing at each moment (parts between two keyframes with different values):',
    ...v.times.map((t) => {
      const moving = movingAt(m, t);
      const mk = marksAt(m, t);
      return `- ${sec(t)}${mk.length ? ` ${mk.join(', ')}` : ''}: ${moving.length ? moving.join('; ') : 'nothing is changing'}`;
    }),
    'For exact values at a moment, read read_concept with scope t=<seconds>.',
  ];
  const parts: Array<{ type: 'text'; text: string } | { type: 'svg'; svg: string; label: string }> = [{ type: 'text', text: lines.join('\n') }];
  for (const t of v.times) {
    const mk = marksAt(m, t);
    parts.push({ type: 'svg', svg: stillSvg(m, t, v.box)!, label: `${sec(t)}${mk.length ? ` ${mk.join(', ')}` : ''}` });
  }
  return { parts };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 부품 하나가 목록의 항목 하나이고 그리는 차례(묶음이 안의 부품보다 앞)다. 칸의 이름과 값은 record 와 SVG 그림(aic.svg)의 내보내기와 같아서, AI 는
// SVG 그림의 부품을 읽고 다시 그리지 않고 그대로 들인다(animation.md 3절). 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로 불러 변경을 만든다.
// 그래서 들인 부품과 키프레임의 검사가 조작으로 만든 것과 같다.

const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** 도형 값의 칸과 그 뜻. 칸 이름은 record 의 geo 와 같고 rx 는 rect 와 ellipse 가 함께 쓴다. */
const GEO_ABOUT: Record<string, string> = {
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
};
const GEO_KEYS = [...new Set(SHAPES.flatMap((k) => GEO_FIELDS[k]))];
const KEYS_ABOUT = `Keyframes per property as stored: { prop: [{ t: seconds, value, ease }] }. prop is one of ${MO_PROPS.join(', ')} and ease one of ${MO_EASES.join(', ')}`;

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. 옆 칸 canvas 의 뜻도 적는다. 부품의 칸은 SVG 그림의 내보내기와 같다. */
const EXPORT_FIELDS: Record<string, string> = {
  kind: 'shape or group',
  name: 'Part name. Left out when the part has no name',
  parent: 'Item id of the group that holds the part. Left out at the top level, and when that group is not exported',
  shape: `Shape kind, one of ${SHAPES.join(', ')}. Shapes only`,
  ...GEO_ABOUT,
  fill: 'Fill color (#rgb, #rrggbb, #rrggbbaa or none). Shapes except line',
  stroke: 'Stroke color (#rgb, #rrggbb, #rrggbbaa or none). Shapes only',
  strokeWidth: 'Stroke width. Shapes only',
  opacity: 'Opacity from 0 to 1',
  place: 'Placement inside its group: { move: [x, y], rotate: degrees clockwise, scale: [horizontal, vertical], pivot: [x, y] or null }',
  keys: `${KEYS_ABOUT}. {} when the part does not move`,
  canvas: 'The picture beside the items: { width, height, duration: length in seconds, loop }',
};

/** 목록의 항목 하나. 들일 때는 코어가 규정에 맞춘 칸만 있다. */
type PartItem = { id: string; kind: 'shape' | 'group'; name?: string; parent?: string; shape?: string; opacity?: number; place?: unknown; keys?: unknown; [field: string]: unknown };

/**
 * 범위가 고른 부품. 범위가 없으면 null(모든 부품)이다. 사람이 보낸 선택은 read_selection 의 설명이 가리키는 부품이고(고른 대상, 점과 영역에 걸친
 * 부품), 키프레임은 그 부품으로 읽는다. 선택의 내용을 읽지 못하면 선택의 records 를 쓴다. 그 뒤 지워진 부품과 부품이 아닌 것은 건너뛴다.
 */
function exportPicks(s: S, scope: ExportRequest['scope']): string[] | null {
  if (!scope) return null;
  const sel = scope.selection;
  let ids = (sel ? sel.records : scope.records) ?? [];
  if (sel) {
    const d = describeSelection(s, { selection: sel.payload });
    if (!('error' in d)) ids = [...d.targets.map((id) => (s.records[id]?.type === 'key' ? (s.records[id].content as KeyContent).part : id)), ...d.gone];
  }
  const picked: string[] = [];
  const gone: string[] = [];
  for (const id of new Set(ids)) {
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
 * 부품을 목록으로 낸다. 고른 부품은 그 안의 부품을 모두 함께 낸다. 키프레임은 부품마다 속성별로 적힌 그대로(시각, 값, ease)이고 움직이지 않는 부품은
 * {} 다. 감싼 묶음의 움직임은 부품 하나의 배치로 옮겨 적을 수 없어서, 감싼 묶음을 내보내지 않는 부품은 그대로 두고 notIncluded 에 적는다.
 */
function exportData(s: S, req: ExportRequest): ExchangeData {
  const m = buildModel(s);
  if (!m.canvas) throw new Reject('INVALID_STATE', 'There is no picture yet. There is nothing to export');
  const picks = exportPicks(s, req?.scope ?? null);
  const inside = new Set<string>();
  const take = (n: PartNode) => {
    inside.add(n.id);
    n.children.forEach(take);
  };
  for (const id of picks ?? []) take(m.byId.get(id)!);
  const around = new Set<string>();
  const items = (picks ? m.order.filter((n) => inside.has(n.id)) : m.order).map((n): PartItem => {
    const c = n.c;
    const parent = n.parent && (!picks || inside.has(n.parent.id)) ? n.parent.id : null;
    for (let g = parent === null ? n.parent : null; g; g = g.parent) around.add(g.id);
    const item: PartItem = { id: n.id, kind: c.kind, ...(c.name ? { name: c.name } : {}), ...(parent ? { parent } : {}) };
    if (c.kind === 'shape') {
      item.shape = c.shape;
      for (const k of GEO_FIELDS[c.shape]) item[k] = c.geo[k];
      if (c.shape !== 'line') item.fill = c.fill ?? 'none';
      item.stroke = c.stroke ?? 'none';
      item.strokeWidth = c.strokeWidth;
    }
    item.opacity = c.opacity;
    item.place = c.place;
    item.keys = Object.fromEntries(MO_PROPS.filter((p) => n.tracks[p]).map((p) => [p, n.tracks[p]!.map((k) => ({ t: k.t, value: k.value, ease: k.ease }))]));
    return item;
  });
  const missing: ExchangeNote[] = [];
  if (m.marks.length) missing.push({ what: 'marks (named moments)', count: m.marks.length });
  if (around.size) missing.push({ what: 'groups around the exported parts', count: around.size, note: 'Not exported, with their placement, opacity and keyframes, so the parts may look and move differently. Export the groups too' });
  const cv = m.canvas.c;
  return { shape: 'list', fields: EXPORT_FIELDS, items, canvas: { width: cv.width, height: cv.height, duration: cv.duration, loop: cv.loop }, notIncluded: missing };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀(트리와 같다). plan 이 한 요청의 조작을 차례로 보듯 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시 이름은
 * plan 과 같은 꼴($~단계.번호)이다. 처리기의 거절에는 where(어느 데이터 항목인지)를 붙인다. run 은 처리기가 만든 첫 record 의 id 를 돌려준다.
 * add 는 조작이 없는 변경 하나(빈 묶음)를 같은 차례로 얹는다. 상태에는 TYPED, KIDS, KEYS 를 붙이고, 변경을 얹을 때 함께 고친다.
 */
function stepper(s: S) {
  const state: S = { records: { ...s.records } };
  const typed = new Map<string, RecordValue[]>();
  const kids = new Map<string | null, Kids>();
  const keys = new Map<string, RecordValue[]>();
  for (const r of Object.values(state.records)) {
    if (r.type === 'part') kidsPut(kids, r, 1);
    else if (r.type === 'key') keysPut(keys, r, 1);
  }
  TYPED.set(state, typed);
  KIDS.set(state, kids);
  KEYS.set(state, keys);
  const changes: Change[] = [];
  let step = 0;
  const take = (list: Change[]) => {
    for (const c of list) {
      const old = state.records[c.id];
      const r: RecordValue | undefined = c.after === null ? undefined : { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
      if (r) state.records[c.id] = r;
      else delete state.records[c.id];
      if (old?.type === 'part') kidsPut(kids, old, -1);
      if (r?.type === 'part') kidsPut(kids, r, 1);
      if (old?.type === 'key') keysPut(keys, old, -1);
      if (r?.type === 'key') keysPut(keys, r, 1);
      // 종류별 목록은 Object 의 차례를 따른다. 있던 키는 제자리에서 바뀌고, 새 키는 맨 뒤에 붙고, 지운 키는 빠진다
      if (old && r && old.type !== r.type) {
        typed.delete(old.type);
        typed.delete(r.type);
        continue;
      }
      const same = typed.get((old ?? r)?.type ?? '');
      if (!same) continue;
      const at = old ? same.indexOf(old) : -1;
      if (!r) {
        if (at >= 0) same.splice(at, 1);
      } else if (at >= 0) same[at] = r;
      else same.push(r);
    }
    changes.push(...list);
  };
  const run = (op: string, input: Record<string, unknown>, where?: string): string => {
    const i = step;
    step += 1;
    let out: Out;
    try {
      out = OPERATIONS[op](state, input, (k) => `$~${i}.${k}`, { tempNames: [], stepIndex: i });
    } catch (e) {
      if (e instanceof Reject && where !== undefined) throw new Reject(e.code, `${where}: ${e.message}`);
      throw e;
    }
    take(out.changes);
    return out.changes[0]?.id ?? '';
  };
  const add = (type: string, prefix: string, content: PartContent): string => {
    const id = `$~${step}.0`;
    step += 1;
    take([{ id, type, prefix, after: content }]);
    return id;
  };
  return { state, changes, run, add };
}

/**
 * 안에 든 것이 없는 묶음의 내용. 묶음을 만드는 조작(part.group)은 묶을 부품이 있어야 하므로, 데이터의 빈 묶음(나눠 들일 때 부분의 끝에 온 묶음도)만
 * part.group 이 만드는 것과 같은 내용으로 level 의 맨 위에 둔다. 이름, 투명도, 배치는 뒤에 조작으로 정한다.
 */
function emptyGroup(s: S, level: string | null): GroupContent {
  const sibs = kidsOf(s, level);
  return { kind: 'group', name: '', parent: level, order: orderBetween(leftKey(sibs[sibs.length - 1]), undefined), opacity: 1, place: IDENTITY };
}

type KeyIn = { prop: Prop; t: number; value: unknown; ease?: unknown };
const KEYS_FORM = 'keys must be an object like { "rotate": [{ "t": 0, "value": 0, "ease": "linear" }] }';
const SHAPE_ONLY = ['shape', ...GEO_KEYS, 'fill', 'stroke', 'strokeWidth'];
const CANVAS_REASON = 'Started for the parts imported from another screen';

/** 항목의 place. 넷 가운데 준 칸만 돌려주고, 모르는 칸이 있으면 거절한다. 값은 part.add 와 part.place 가 본다. */
function itemPlace(x: PartItem): Record<string, unknown> | undefined {
  if (x.place === undefined) return undefined;
  const p = x.place as Record<string, unknown>;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Reject('INVALID_INPUT', `Item ${x.id}: place must be an object { move, rotate, scale, pivot }`);
  const extra = Object.keys(p).filter((k) => !(PLACE_KEYS as readonly string[]).includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Item ${x.id}: place has fields it does not know: ${extra.join(', ')}. Its fields: ${PLACE_KEYS.join(', ')}`);
  return Object.fromEntries(PLACE_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
}

/** 항목의 keys 를 키프레임 하나씩으로 편다. 시각은 key.set 처럼 천분의 일 초로 맞춰 같은 속성의 같은 시각 둘을 막는다. 값과 ease 는 key.set 이 본다. */
function itemKeys(x: PartItem): KeyIn[] | undefined {
  if (x.keys === undefined) return undefined;
  const v = x.keys;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', `Item ${x.id}: ${KEYS_FORM}`);
  const out: KeyIn[] = [];
  const seen = new Set<string>();
  for (const [prop, list] of Object.entries(v)) {
    if (propIndex(prop) < 0) throw new Reject('INVALID_INPUT', `Item ${x.id}: keys has ${JSON.stringify(prop)}, which is not a property. Properties: ${PROP_HELP}`);
    if (!Array.isArray(list)) throw new Reject('INVALID_INPUT', `Item ${x.id}: ${KEYS_FORM}`);
    for (const k of list as unknown[]) {
      if (!k || typeof k !== 'object' || Array.isArray(k)) throw new Reject('INVALID_INPUT', `Item ${x.id}: ${KEYS_FORM}`);
      const key = k as Record<string, unknown>;
      const extra = Object.keys(key).filter((f) => f !== 't' && f !== 'value' && f !== 'ease');
      if (extra.length) throw new Reject('INVALID_INPUT', `Item ${x.id}: a keyframe in keys has only t, value and ease (it has ${extra.join(', ')})`);
      if (typeof key.t !== 'number' || !Number.isFinite(key.t)) throw new Reject('INVALID_INPUT', `Item ${x.id}: each keyframe in keys needs t, the time in seconds`);
      const t = r3(key.t);
      if (seen.has(`${prop} ${t}`)) throw new Reject('INVALID_INPUT', `Item ${x.id}: keys has two ${prop} keyframes at ${sec(t)}`);
      seen.add(`${prop} ${t}`);
      out.push({ prop: prop as Prop, t, value: key.value, ...(key.ease !== undefined ? { ease: key.ease } : {}) });
    }
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const colorOf = (v: unknown) => (v === null || v === 'none' ? null : typeof v === 'string' ? v.trim().toLowerCase() : v);

/**
 * 데이터로 부품을 만든다(plugin-guide 3.12절). 항목마다 그 조작으로 만든다. 도형은 part.add, 묶음은 안의 부품을 묶음이 놓일 곳에 먼저 만든 뒤
 * part.group 으로 묶고 투명도와 배치를 part.set 과 part.place 로 정한다. 키프레임은 key.set 이다. 데이터의 차례대로 만들어 그리는 차례가 같다.
 * - append: 맨 위 층의 맨 위. group: at 의 묶음 안의 맨 위. parent 가 데이터 밖의 항목이면 같은 원본 화면에서 앞서 들인 묶음 안의 맨 위다.
 * - 빈 애니메이션은 데이터의 canvas 크기(와 길이, 되풀이)로 시작한다. 그림이 있으면 크기를 바꾸지 않고, 크기가 다르면 요약에 적는다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 부품을 고친다. 준 칸 가운데 다른 것만 part.set 과 part.place 로 고치고
 *   자리(묶음과 그리는 차례)는 그대로 둔다. keys 가 있으면 그 부품의 키프레임이 데이터의 것이 된다. keys 가 없으면 이 화면의 키프레임은 그대로이고,
 *   키프레임이 있는 속성의 값은 고치지 않고 dropped 에 적는다.
 * - 부품 한도(MAX_PARTS)와 키프레임 한도(MAX_KEYS)는 아무것도 만들기 전에 본다.
 */
function importData(s: S, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string }; options?: Record<string, unknown> } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'list') throw new Reject('INVALID_INPUT', `The animation takes list data, not ${d.shape}`);
  const items = d.items as PartItem[];
  const imported = ctx?.imported ?? {};
  const isGroup = (id: unknown): id is string => typeof id === 'string' && s.records[id]?.type === 'part' && partC(s.records[id]).kind === 'group';
  let top: string | null = null;
  if ((input.instructions?.place?.mode ?? 'append') === 'group') {
    const at = input.instructions?.place?.at;
    if (!isGroup(at)) throw new Reject('INVALID_INPUT', `place.at must be the id of a group part of this animation${typeof at === 'string' ? `; ${at} is not` : ''}`);
    top = at;
  }

  // 앞서 들인 항목이 만든 부품. 같은 부품을 두 항목이 쓰지 않는다
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  for (const x of items) {
    const rec = imported[x.id];
    if (!rec || taken.has(rec) || s.records[rec]?.type !== 'part') continue;
    if (partC(s.records[rec]).kind !== x.kind) throw new Reject('INVALID_INPUT', `Item ${x.id} was imported before as ${label(s, rec)}, but the data now says ${x.kind}. Remove ${rec} with part.remove first to import it again as a new part`);
    kept.set(x.id, rec);
    taken.add(rec);
  }

  // 항목을 먼저 모두 읽는다. 틀린 항목이 있으면 아무것도 만들기 전에 거절한다
  const places = new Map<string, Record<string, unknown> | undefined>();
  const keyLists = new Map<string, KeyIn[] | undefined>();
  for (const x of items) {
    if (x.kind === 'group') {
      const extra = SHAPE_ONLY.filter((k) => x[k] !== undefined);
      if (extra.length) throw new Reject('INVALID_INPUT', `Item ${x.id}: a group has no ${extra.join(', ')}. A group takes name, parent, opacity, place and keys`);
    }
    places.set(x.id, itemPlace(x));
    keyLists.set(x.id, itemKeys(x));
  }

  // 묶음의 나무. 데이터 안에 없는 parent 는 같은 원본 화면에서 앞서 들인 묶음이어야 한다
  const byId = new Map(items.map((x) => [x.id, x]));
  const kids = new Map<string, PartItem[]>();
  const roots: Array<{ x: PartItem; level: string | null }> = [];
  for (const x of items) {
    if (x.parent === undefined) {
      roots.push({ x, level: top });
      continue;
    }
    const p = byId.get(x.parent);
    const outside = imported[x.parent];
    if (p) {
      if (p.kind !== 'group') throw new Reject('INVALID_INPUT', `Item ${x.id}: its parent ${x.parent} is a shape, not a group`);
      const list = kids.get(p.id);
      if (list) list.push(x);
      else kids.set(p.id, [x]);
    } else if (isGroup(outside)) roots.push({ x, level: outside });
    else throw new Reject('INVALID_INPUT', `Item ${x.id}: its parent ${x.parent} is not a group in the data or one imported before from the same screen. Select that group too, or drop parent to put the items at the place of the import`);
  }
  const reached = new Set<string>();
  const reach = (x: PartItem) => {
    reached.add(x.id);
    for (const k of kids.get(x.id) ?? []) reach(k);
  };
  for (const r of roots) reach(r.x);
  const loop = items.find((x) => !reached.has(x.id));
  if (loop) throw new Reject('INVALID_INPUT', `Item ${loop.id}: its groups hold each other in a loop (parent ${loop.parent})`);

  // 한도
  const parts = all(s, 'part').length;
  const fresh = items.length - kept.size;
  if (parts + fresh > MAX_PARTS) throw new Reject('INVALID_STATE', `This import would add ${many(fresh, 'part')} to the ${parts} in the picture, over the limit of ${MAX_PARTS} parts. Import fewer items with select, or remove parts first`);
  const replaced = new Set([...kept].filter(([id]) => keyLists.get(id)).map(([, rec]) => rec));
  const keysAfter = all(s, 'key').filter((r) => !replaced.has((r.content as KeyContent).part)).length + items.reduce((n, x) => n + (keyLists.get(x.id)?.length ?? 0), 0);
  if (keysAfter > MAX_KEYS) throw new Reject('INVALID_STATE', `This import would leave ${keysAfter} keyframes in the picture, over the limit of ${MAX_KEYS}. Import fewer items with select, or remove keyframes first`);

  // 그림. 빈 애니메이션은 데이터의 canvas 로 시작하고, 그림이 있으면 크기를 그대로 둔다
  const st = stepper(s);
  const notes: string[] = [];
  const dropped: ExchangeNote[] = [];
  const cv = canvasRecord(s)?.content as CanvasContent | undefined;
  const dc = d.canvas as Record<string, unknown> | undefined;
  const sized = !!dc && typeof dc === 'object' && !Array.isArray(dc) && typeof dc.width === 'number' && typeof dc.height === 'number';
  if (!cv) {
    if (!sized) throw new Reject('INVALID_STATE', 'The animation has no picture yet, and the data has no canvas { width, height } to start one. Start the picture with canvas.start first, then import');
    const length = typeof dc.duration === 'number' ? { duration: dc.duration } : {};
    st.run('canvas.start', { width: dc.width, height: dc.height, ...length, ...(typeof dc.loop === 'boolean' ? { loop: dc.loop } : {}), reason: CANVAS_REASON }, 'The canvas of the data');
    notes.push(`Started the picture at the size of the data, ${fmt(dc.width as number)}×${fmt(dc.height as number)}.`);
  } else if (sized && (dc.width !== cv.width || dc.height !== cv.height)) {
    notes.push(`The canvas of the data is ${fmt(dc.width as number)}×${fmt(dc.height as number)} and this picture is ${cv.width}×${cv.height}. The size stays and the parts keep their positions, so some may sit outside the picture or leave space.`);
  } else if (dc !== undefined && !sized) dropped.push({ what: 'canvas', note: 'Not { width, height } with numbers, so it was not used' });

  const ids: Record<string, string> = {};
  let added = 0;
  let updated = 0;
  let keysSet = 0;
  let hidden = 0;
  const at = (x: PartItem) => `Item ${x.id}`;

  // key.set 은 한 시각의 여러 속성을 한 ease 로 받는다. 시각과 ease 가 같은 것끼리 한 번에 보낸다
  const setKeys = (x: PartItem, part: string) => {
    const list = keyLists.get(x.id);
    if (!list?.length) return;
    const calls = new Map<string, Record<string, unknown>>();
    for (const k of list) {
      const slot = `${k.t} ${JSON.stringify(k.ease ?? null)}`;
      const call = calls.get(slot) ?? { part, at: k.t, ...(k.ease !== undefined ? { ease: k.ease } : {}) };
      call[k.prop] = k.value;
      calls.set(slot, call);
    }
    for (const call of calls.values()) st.run('key.set', call, at(x));
    keysSet += list.length;
  };

  const update = (x: PartItem, rec: string) => {
    const from = st.changes.length;
    const list = keyLists.get(x.id);
    const own = () => partKeys(st.state, rec);
    if (list) {
      const want = new Set(list.map((k) => `${k.prop} ${k.t}`));
      const stale = own().filter((r) => !want.has(`${(r.content as KeyContent).prop} ${(r.content as KeyContent).t}`)).map((r) => r.id);
      if (stale.length) st.run('key.remove', { keys: stale }, at(x));
    }
    // 키프레임이 있는 속성의 값은 부품에 적어도 그림에 보이지 않고 part.set 과 part.place 가 받지 않는다. 데이터의 keys 가 정하는 속성은 건너뛰고,
    // keys 가 없는 항목인데 이 화면에서 움직이는 속성은 고치지 않고 센 수를 dropped 에 적는다
    const moving = new Set(own().map((r) => (r.content as KeyContent).prop));
    const coming = new Set(list?.map((k) => k.prop) ?? []);
    const base = (p: Prop, put: () => void) => {
      if (coming.has(p)) return;
      if (moving.has(p)) hidden += 1;
      else put();
    };
    const c = partC(st.state.records[rec]);
    const set: Record<string, unknown> = {};
    if (x.name !== undefined && x.name !== c.name) set.name = x.name;
    if (c.kind === 'shape') {
      if (x.shape !== undefined && x.shape !== c.shape) set.shape = x.shape;
      for (const k of GEO_KEYS) if (x[k] !== undefined && !same(x[k], c.geo[k])) set[k] = x[k];
      for (const p of ['fill', 'stroke'] as const) if (x[p] !== undefined && colorOf(x[p]) !== c[p]) base(p, () => (set[p] = x[p]));
      if (x.strokeWidth !== undefined && x.strokeWidth !== c.strokeWidth) set.strokeWidth = x.strokeWidth;
    }
    if (x.opacity !== undefined && x.opacity !== c.opacity) base('opacity', () => (set.opacity = x.opacity));
    if (Object.keys(set).length) st.run('part.set', { part: rec, ...set }, at(x));
    const pl = places.get(x.id);
    const place: Record<string, unknown> = {};
    for (const k of PLACE_KEYS) {
      if (pl?.[k] === undefined || same(pl[k], c.place[k])) continue;
      if (k === 'pivot') place.pivot = pl.pivot;
      else base(k, () => (place[k] = pl[k]));
    }
    if (Object.keys(place).length) st.run('part.place', { part: rec, ...place }, at(x));
    setKeys(x, rec);
    // 들이기 앞의 내용과 다른 record 가 하나라도 생겼을 때만 고친 부품으로 센다(같은 값을 다시 적은 것은 고친 것이 아니다)
    if (st.changes.slice(from).some((c) => !same(c.after ?? null, s.records[c.id]?.content ?? null))) updated += 1;
  };

  // 항목 하나를 level(null 이면 맨 위 층) 안에 만든다. 새로 만든 부품의 id 를 돌려주고, 앞서 들인 부품이면 null 이다(제자리에 둔다)
  const build = (x: PartItem, level: string | null): string | null => {
    const rec = kept.get(x.id);
    if (rec) {
      update(x, rec);
      ids[x.id] = rec;
      for (const k of kids.get(x.id) ?? []) build(k, rec);
      return null;
    }
    let made: string;
    if (x.kind === 'shape') {
      const fields: Record<string, unknown> = { shape: x.shape };
      for (const k of [...GEO_KEYS, ...PAINT_KEYS, 'name']) if (x[k] !== undefined) fields[k] = x[k];
      made = st.run('part.add', { ...fields, ...(level !== null ? { parent: level } : {}), ...places.get(x.id) }, at(x));
    } else {
      const members = (kids.get(x.id) ?? []).map((k) => build(k, level)).filter((v): v is string => v !== null);
      if (members.length) made = st.run('part.group', { parts: members, ...(x.name !== undefined ? { name: x.name } : {}) }, at(x));
      else {
        made = st.add('part', 'pt', emptyGroup(st.state, level));
        if (x.name !== undefined) st.run('part.set', { part: made, name: x.name }, at(x));
      }
      if (x.opacity !== undefined && x.opacity !== 1) st.run('part.set', { part: made, opacity: x.opacity }, at(x));
      const pl = places.get(x.id);
      if (pl && PLACE_KEYS.some((k) => pl[k] !== undefined && !same(pl[k], IDENTITY[k]))) st.run('part.place', { part: made, ...pl }, at(x));
    }
    ids[x.id] = made;
    added += 1;
    setKeys(x, made);
    return made;
  };
  for (const r of roots) build(r.x, r.level);

  if (hidden) dropped.push({ what: 'values of properties that move with keyframes', count: hidden, note: 'These items have no keys, so the keyframes in this animation stay and the values written on those parts were not changed' });
  const where = top === null ? 'at the top level' : `inside ${label(s, top)}`;
  const bits = [`Imported ${many(items.length, 'item')} into the animation ${where}: ${many(added, 'new part')}`];
  if (kept.size) bits.push(`${many(kept.size, 'part')} imported before kept (${updated} updated)`);
  if (keysSet) bits.push(`${many(keysSet, 'keyframe')} set`);
  return { changes: st.changes, summary: `${bits.join(', ')}.${notes.map((n) => ` ${n}`).join('')}`, dropped, ids };
}

const num = (about: string): ImportFieldSpec => ({ type: 'number', about });

const DATA: DataDeclaration = {
  exports: {
    shape: 'list',
    summary: 'The parts in drawing order, a group before the parts inside it, each with its keyframes: all parts, or the picked parts each with everything inside it',
    fields: EXPORT_FIELDS,
  },
  imports: [
    {
      shape: 'list',
      summary:
        'Each item becomes a part, in order: a shape with part.add, a group with part.group around its parts, keyframes with key.set. The SVG Image screen (aic.svg) exports this list. Items imported before from the same screen are updated instead of added again',
      fields: {
        kind: { type: 'text', required: true, values: ['shape', 'group'], about: 'shape or group' },
        name: { type: 'text', about: 'Part name' },
        parent: { type: 'text', about: 'Item id of the group that holds the part: a group in the same data, or one imported before from the same screen. The place of the import if left out' },
        shape: { type: 'text', values: [...SHAPES], about: 'Shape kind. Required for a shape' },
        ...Object.fromEntries(Object.entries(GEO_ABOUT).map(([k, about]): [string, ImportFieldSpec] => [k, k === 'points' ? { type: 'json', about } : k === 'd' ? { type: 'text', about: `${about}. Write arcs with C or Q` } : num(about)])),
        fill: { type: 'text', about: 'Fill color (#rgb, #rrggbb, #rrggbbaa or none). Not for line' },
        stroke: { type: 'text', about: 'Stroke color (#rgb, #rrggbb, #rrggbbaa or none). Required for line' },
        strokeWidth: num('Stroke width. 1 if left out'),
        opacity: num('Opacity from 0 to 1. 1 if left out'),
        place: { type: 'json', about: 'Placement inside its group: { move: [x, y], rotate, scale, pivot }, as in part.place. Each can be left out' },
        keys: { type: 'json', about: `${KEYS_ABOUT}. Set with key.set. On a part imported before, keys replace its keyframes; without keys its keyframes stay` },
      },
      extras: { canvas: 'The picture { width, height }, and duration and loop if given. An empty animation starts with it; otherwise the size stays and a different size is written in the summary' },
      place: {
        append: { about: 'At the top level, drawn on top of what is there' },
        group: { about: 'Inside the group given in at, drawn on top of the parts in it', at: 'required' },
      },
      example: { place: { mode: 'append' } },
    },
  ],
};

// --- 안내 ---

const AI_GUIDE = [
  'This screen adds motion to small SVG pictures such as icons and 2D sprites. A picture is split into parts (pt plus a number). A part is a shape (rect, circle, ellipse, line, polygon, path) or a group that holds other parts. The part shapes and the input of the part operations (part.add, part.set, part.place, part.group, part.ungroup, part.order, part.remove) are the same as in the SVG Image screen (aic.svg).',
  `If there is no picture, ask the person whether to start from a built-in sample (${SAMPLES.map((x) => x.id).join(', ')}) or from an empty picture with a size and length they choose, then start with canvas.start.`,
  `Motion is written as keyframes (kf plus a number). One keyframe says "this property of this part has this value at this second". There are six properties: ${PROP_HELP}. Their values mean the same as in part.place and part.set (a value to set, not a value to add). Give key.set a part, at (seconds) and the values at that moment, and it makes or changes one keyframe for each property you give. Between two keyframes the value changes by the ease of the earlier keyframe: ${EASE_HELP}. A property without keyframes always has the value written on the part. Before the first keyframe and after the last, the value stays the same.`,
  'When several parts should move together, group them with part.group and give the keyframes to the group. To swing an arm, give the arm group rotate keyframes and put its pivot (pivot in part.place) at the shoulder. Each part has one pivot for rotation and size, and the pivot does not move. If a part has no pivot when it is first rotated or resized, the pivot is set to the center of its area.',
  'A property that has keyframes cannot be changed with part.place or part.set, because the value written on the part does not show in the picture. Change the value at a moment with key.set or key.update, move times with key.shift, and remove keyframes with key.remove. For a picture that starts over when it ends, give 0s and the last time the same value so the loop has no jump.',
  'Give names to times. Leave marks (mk plus a number) with mark.add at key points of the motion (the moment it lands, the highest point) and on time ranges (walking, running). Then you and the person can talk with those names instead of numbers.',
  'How to read this screen. Text is cheap and exact. A picture costs input in proportion to its size, and one picture shows only one moment. (1) To learn what is on the screen, or to find what to change, use read_concept with no scope: the part tree and one line of motion per part. Give scope a part id, keyframe id or mark id to read only that. (2) After changing keyframes (times, values, eases), read two or three key moments with read_concept scope t=<seconds>, like t=0.6: each part\'s values at that moment, the area it covers and a letter map of the layout. That is enough to check that the motion came out as meant, so do not read pictures for it. (3) After changing how something looks (a new part, a shape, a color), look at one moment with read_image and a view, like { "time": 0.6 }. If one part changed, give { "time": 0.6, "part": "pt3" } to see only that part, larger. Without a view you get the picture at 0s, and a region in picture units, like { "time": 0.6, "region": { "x": 60, "y": 10, "w": 40, "h": 40 } }, shows only that area. (4) To judge whether the motion looks right, when you finish a new motion or when the person asks how it moves, use read_content: one call gives a short text of what is changing and a small picture of each of several moments (the start, every quarter of the length, the end and the marked times). Give view { "times": [0, 0.3, 0.6] } for your own moments, { "mark": "mk2" } for the moments of one mark, and add part or region to see only that area. Give read_content a small size, like 192, since these pictures are small icons and there are several. (5) Do not read a picture after every operation.',
  'Read what the person pointed at on the screen with read_selection. The person can select parts, properties, a moment, a time range, keyframes and spots on the picture, alone or together. The description always includes the moment the person was looking at, and its values are computed from the screen state the person sees now. Things the person selected but did not send also appear, as the current selection on the screen (not sent). So when the person says "this", "here" or "this moment" in the conversation, call read_selection first. If the person selected a time range or properties, change only those properties in that range and do not touch keyframes outside it.',
  'Use only #rgb, #rrggbb, #rrggbbaa and none for colors. Keyframe colors use only #rgb or #rrggbb. The d of a path uses only M L H V C S Q T Z and their lowercase forms. Write arcs (A) as C or Q. Positions are in picture units, y grows downward, and rotation is in degrees clockwise.',
  'Write names, notes and reasons in the language the person uses.',
  'Moving data to and from other screens: export_data gives a list of the parts in drawing order (a group before the parts inside it) with kind, name, parent, shape, the shape values, fill, stroke, strokeWidth, opacity, place and keys (the keyframes per property), and the picture in canvas. import_data takes a list with the same fields, such as the parts exported from the SVG Image screen (aic.svg): to animate an SVG picture, export it there and import it here instead of reading it and drawing it again. kind is required, and parent is the item id of a group in the same data. Shapes are made with part.add, groups with part.group and keyframes with key.set, so the same checks hold. Place the items at the top level (append) or inside a group id given in at (group). An empty animation starts with the size in canvas; otherwise the size stays and the parts keep their positions. Importing again from the same screen updates the parts made before instead of adding new ones; an item with keys replaces that part\'s keyframes.',
].join(' ');

const GEO_HELP = 'rect: x, y, w, h, rx (0 if left out). circle: cx, cy, r. ellipse: cx, cy, rx, ry. line: x1, y1, x2, y2. polygon: points ([[x, y], ...]). path: d';
const KEY_PICK = { key: 'one keyframe id', keys: 'a list of keyframe ids', part: 'a part id. Picks that part\'s keyframes. Narrow them with prop, from and to', prop: `one property or a list (${MO_PROPS.join(', ')}). All properties if left out`, from: 'from this time (seconds). 0 if left out', to: 'up to this time (seconds). The end if left out' };

const DESCRIPTION: Description & { views: typeof VIEWS } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Animation',
  aiGuide: AI_GUIDE,
  views: VIEWS,
  data: DATA,
  markGuide: 'Names and notes are plain text. Do not use marks inside text. For a part made in the same request, give "as" a $name and point to it from the input of other operations (part, parts, parent, above, below). When key.set makes several keyframes, "as" names the first keyframe.',
  operations: [
    {
      op: 'canvas.start',
      input: { sample: `built-in sample id (${SAMPLES.map((x) => x.id).join(', ')}). For an empty picture leave it out and give width and height`, width: `width of an empty picture (whole number, 1~${MAX_SIDE})`, height: `height of an empty picture (whole number, 1~${MAX_SIDE})`, duration: `length of the motion (seconds, ${MIN_DURATION}~${MAX_DURATION}). ${DEFAULT_DURATION} if left out`, loop: 'whether it starts over when it ends. true if left out', reason: 'why the picture starts this way. Required' },
      summary: 'Starts from a built-in sample or an empty picture. There is one picture and its size does not change',
      example: [{ op: 'canvas.start', input: { width: 64, height: 64, duration: 1.5, reason: 'to make a waving hand icon' } }],
    },
    { op: 'canvas.set', input: { duration: 'new length (seconds)', loop: 'whether it loops (true or false)' }, summary: 'Changes the length or whether it loops. Rejects a shorter length if keyframes or marks fall outside it', example: [{ op: 'canvas.set', input: { duration: 3 } }] },
    {
      op: 'part.add',
      input: {
        shape: 'one of rect, circle, ellipse, line, polygon, path',
        '(shape values)': GEO_HELP,
        fill: 'fill color (#rrggbb or none). Not for line',
        stroke: 'stroke color (#rrggbb or none). Required for line',
        strokeWidth: 'stroke width. 1 if left out',
        opacity: 'opacity 0~1. 1 if left out',
        name: 'name. Optional',
        parent: 'id or $name of the group to put it in. The top level if left out',
        above: 'draw it right above this part. Drawn on top if left out',
        below: 'draw it right below this part',
        'move, rotate, scale, pivot': 'starting placement, the same as part.place. Optional',
      },
      summary: 'Adds one shape part',
      example: [
        { op: 'part.add', as: '$arm', input: { shape: 'rect', x: 40, y: 20, w: 6, h: 20, rx: 3, fill: '#ffcc80', name: 'arm', pivot: [43, 38] } },
        { op: 'key.set', input: { part: '$arm', at: 0, rotate: -20, ease: 'ease-in-out' } },
        { op: 'key.set', input: { part: '$arm', at: 0.5, rotate: 20, ease: 'ease-in-out' } },
        { op: 'key.set', input: { part: '$arm', at: 1, rotate: -20 } },
      ],
    },
    {
      op: 'part.set',
      input: { part: 'part id', name: 'new name', '(shape values)': `only the shape values to change. ${GEO_HELP}`, fill: 'fill color', stroke: 'stroke color', strokeWidth: 'stroke width', opacity: 'opacity. For a group only name and opacity change' },
      summary: 'Changes only the fields you give. The shape kind cannot change. Change properties that have keyframes (opacity, fill, stroke) with key.set',
      example: [{ op: 'part.set', input: { part: 'pt5', name: 'right arm' } }],
    },
    {
      op: 'part.place',
      input: { part: 'part or group id', move: 'move [x, y]', rotate: 'rotation (degrees, clockwise, -360~360)', scale: 'size. One number or [width, height]. A negative number flips', pivot: 'pivot [x, y]. If left out, the one already set, or the center of the part area the first time. null sets it to the center again' },
      summary: 'Sets the placement written on the part (the value of properties without keyframes) and the pivot. Change properties that have keyframes (move, rotate, scale) with key.set',
      example: [{ op: 'part.place', input: { part: 'pt3', pivot: [32, 40] } }],
    },
    {
      op: 'part.group',
      input: { parts: 'list of part ids in the same place (the same group or the top level)', name: 'name of the group' },
      summary: 'Puts several parts in a new group. Group parts that move together and give the keyframes to the group',
      example: [
        { op: 'part.group', as: '$head', input: { parts: ['pt4', 'pt5'], name: 'head' } },
        { op: 'key.set', input: { part: '$head', at: 0.5, move: [0, -3] } },
      ],
    },
    { op: 'part.ungroup', input: { part: 'group id' }, summary: 'Removes a group and leaves the parts inside where they show. If the group has keyframes, remove them first' },
    {
      op: 'part.order',
      input: { part: 'part id', parent: 'id of the group to move it into. null for the top level', above: 'right above this part', below: 'right below this part' },
      summary: 'Changes the drawing order or the group a part belongs to. Where it shows at the first moment stays the same',
      example: [{ op: 'part.order', input: { part: 'pt7', above: 'pt2' } }],
    },
    { op: 'part.remove', input: { part: 'part id' }, summary: 'Removes a part. For a group it also removes the parts inside, and it removes their keyframes too' },
    {
      op: 'key.set',
      input: {
        part: 'part or group id',
        at: 'time (seconds), from 0 to the picture length',
        move: 'move at that moment [x, y]',
        rotate: `rotation at that moment (degrees, clockwise). -${MAX_TURN}~${MAX_TURN}, so you can write several turns like 720`,
        scale: 'size at that moment. One number or [width, height]',
        opacity: 'opacity at that moment, 0~1',
        fill: 'fill color at that moment (#rrggbb). Only for shapes with a fill',
        stroke: 'stroke color at that moment (#rrggbb). Only for shapes with a stroke color',
        ease: `how the value changes from this keyframe to the next. ${EASE_HELP}. If left out, linear for a new keyframe and unchanged for an existing one`,
      },
      summary: 'Sets the values at one moment. For each property you give, it changes the keyframe at that time if there is one, or makes one. Values are set, not added',
      example: [
        { op: 'key.set', input: { part: 'pt3', at: 0, move: [0, 0], ease: 'ease-out' } },
        { op: 'key.set', input: { part: 'pt3', at: 0.6, move: [0, -40], rotate: 180, ease: 'ease-in' } },
        { op: 'key.set', input: { part: 'pt3', at: 1.2, move: [0, 0], rotate: 360 } },
      ],
    },
    { op: 'key.update', input: { key: 'keyframe id', at: 'new time (seconds)', value: 'new value, in the shape that fits the keyframe\'s property', ease: 'new ease' }, summary: 'Changes the time, value or ease of one keyframe. Only the fields you give change', example: [{ op: 'key.update', input: { key: 'kf2', at: 0.7, ease: 'ease-in-out' } }] },
    { op: 'key.shift', input: { ...KEY_PICK, by: 'time to move (seconds). Positive is later, negative is earlier' }, summary: 'Moves several keyframes earlier or later by the same time', example: [{ op: 'key.shift', input: { part: 'pt3', from: 0.6, by: 0.2 } }] },
    { op: 'key.remove', input: KEY_PICK, summary: 'Removes keyframes. When all keyframes of a property are removed, the property goes back to the value written on the part', example: [{ op: 'key.remove', input: { part: 'pt3', prop: 'rotate' } }] },
    { op: 'mark.add', input: { name: 'name', at: 'time of one moment (seconds)', from: 'start of a time range (seconds). Give it with to', to: 'end of a time range (seconds)', note: 'note. Optional' }, summary: 'Gives a name to one moment or a time range', example: [{ op: 'mark.add', input: { name: 'top', at: 0.6 } }, { op: 'mark.add', input: { name: 'falling', from: 0.6, to: 1.2 } }] },
    { op: 'mark.set', input: { mark: 'mark id', name: 'new name', at: 'new moment', from: 'new start', to: 'new end', note: 'note' }, summary: 'Changes a mark. Only the fields you give change' },
    { op: 'mark.remove', input: { mark: 'mark id' }, summary: 'Removes a mark' },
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

export interface AnimationLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
  renderPart: typeof renderPart;
  readContent: typeof readContent;
}

const logic: AnimationLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 이어 붙인다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const input = op.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new Reject('INVALID_INPUT', 'input is an object');
      const out = handler(state, input, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Animation does not make output for the AI to rewrite. The motion becomes an SVG or HTML file through renderOutput' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'part') return { found: true, label: `part ${label(state, r.id)}` };
    if (r.type === 'key' || r.type === 'mark') return { found: true, label: label(state, r.id) };
    if (r.type === 'canvas') return { found: true, label: `picture ${r.id}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  renderPart,
  readContent,
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;

export type { Model, PartNode };
