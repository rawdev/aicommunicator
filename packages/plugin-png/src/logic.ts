// PNG 그림의 논리(docs/ko/plugins/png-editing.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 원본 그림 파일은 image record 하나에 한 번만 담고 바꾸지 않는다. 0.2.0 부터는 코어의 작업의 파일 id 만 두고(바이트는 코어가 지닌다),
// 옛 작업과 내장 샘플은 base64 로 담는다(13절). 고친 것은 조각(piece)마다 보이는 곳(clip), 지운 곳(holes),
// 배치(place), 색 바꾸기(adjust)로 적고, 그리기는 화면과 같은 코드(draw.js 의 pdSvg)가 SVG 로 한다. 논리는 픽셀을 모른다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 둘도 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.png/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 그림을 SVG 파일로 만든다. 코어가 이것을 그려 PNG 로 저장하고 read_image 로 AI 에게 보인다.
import { boundAfterOrder, orderBetween, type CallContext, type Description, type PlanResult, type PluginLogic, type ProjectResult, type StateSnapshot, type Violation, type WorkFileFacts } from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { deepestPieceAt, overlaps, type Rect } from '../../image-quad/src/index.ts';
import { pdSvg, type Scene } from './draw.js';
import { VIEWS, viewSvg, type ViewItem } from './view.ts';
import {
  boolInput,
  bytesOf,
  colorInput,
  FILE_ID,
  fmt,
  IMAGE_MIMES,
  invert,
  isColor,
  isIdentityTurn,
  isImageMime,
  isUnit,
  MAX_AUTO_REGIONS,
  MAX_CLIP,
  MAX_DATA_CHARS,
  MAX_HOLES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_MASK_CHARS,
  MAX_PIECES,
  MAX_POINTS,
  MAX_REGIONS,
  MAX_SIDE,
  maskKey,
  matProblem,
  MIME_EXT,
  MIME_WORD,
  mimeOf,
  numInput,
  placedBox,
  placeProblem,
  pngHead,
  r3,
  r4,
  Reject,
  roundMat,
  roundRect,
  shapeBox,
  shapeProblem,
  vecInput,
  type Adjust,
  type ImageMime,
  type Mat,
  type Place,
  type PlacedShape,
  type Shape,
  type Vec,
} from './shapes.ts';
import {
  all,
  buildModel,
  byIdNumber,
  byKey,
  canvasRecord,
  defaultPivot,
  isFileImage,
  keyOf,
  NO_ADJUST,
  quadOfBox,
  type CanvasContent,
  type ImageContent,
  type Model,
  type PieceContent,
  type PieceNode,
  type RegionContent,
} from './model.ts';
import { adjustText, boxText, DATA_SCOPE, many, pieceLabel, pieceLine, readScope, regionLabel, shapeText, visibleOver } from './read.ts';
import { markLines, marksProblem, type Mark } from './marks.ts';
import { SAMPLES, sampleById } from './samples.ts';

export const PACKAGE_ID = 'aic.png';
export const VERSION = '0.3.3';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'PNG Image';
export const SELECTION_FORMAT = 'aic.png/selection-1';
export const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';

type S = StateSnapshot;
const pc = (r: RecordValue) => r.content as PieceContent;
const MAX_NAME = 80;
const MAX_FILE_NAME = 120;
const MAX_NOTE = 1000;
const MAX_REASON = 1000;
/** 그림 파일 하나의 base64 글자 수 한도. 바이트 한도에서 나온다. */
const MAX_IMAGE_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

// --- 입력 ---

/** record 종류의 영어 낱말(관사를 붙임). */
const TYPE_WORD: Record<string, string> = { canvas: 'a canvas', image: 'an image file', piece: 'a piece', region: 'a region' };

/** field 는 id 를 받은 입력 칸의 이름이다(piece, from, above 같은 것). type 은 piece 나 region 이고 영어 낱말과 같다. */
function need(s: S, id: unknown, type: string, field: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `${field} needs the id of ${TYPE_WORD[type] ?? type}`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${type} ${id} given in ${field}. Check the id with read_concept`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} given in ${field} is ${TYPE_WORD[r.type] ?? r.type}, not ${TYPE_WORD[type] ?? type}`);
  return r;
}

function needCanvas(s: S): { r: RecordValue; c: CanvasContent } {
  const r = canvasRecord(s);
  if (!r) throw new Reject('INVALID_STATE', 'There is no canvas yet. Start one with canvas.start: a picture file (image), a sample, or an empty canvas');
  return { r, c: r.content as CanvasContent };
}

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
function onlyKeys(input: object, allowed: readonly string[], op: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Unknown fields for ${op}: ${extra.join(', ')}. Accepted fields: ${allowed.join(', ')}`);
}

function textInput(v: unknown, what: string, ctx: CallContext, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text`);
  const t = v.replace(/\r\n?/g, '\n').trim();
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters (${t.length} characters)`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

/** 이름은 한 줄이다. */
function nameInput(v: unknown, what: string, ctx: CallContext, max: number): string {
  const t = textInput(v, what, ctx, max);
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new Reject('INVALID_INPUT', `${what} must not contain line breaks or control characters`);
  return t;
}

/** 파일 이름에서 확장자를 뺀 것. 첫 조각의 이름과 출력 파일 이름에 쓴다. */
const baseName = (name: string) => name.replace(/\.[A-Za-z0-9]{1,5}$/, '').slice(0, MAX_NAME);

const IMAGE_HELP = 'image is { "file": a work file id such as file-3, "width", "height", "mime" } for a picture file added with add_file or on the screen';

/**
 * 그림 파일 입력. 새 그림은 파일 모양({ file, ... })만 받는다(15절, rawdev 2026-11-30). 옛 base64 모양({ name, data })은 거절하고 add_file 로
 * 넣으라고 알린다. 옛 작업의 base64 record 는 그대로 읽는다.
 */
function imageInput(s: S, v: unknown, ctx: CallContext): ImageContent {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', IMAGE_HELP);
  if ('file' in v) return fileImageInput(s, v as Record<string, unknown>, ctx);
  if ('data' in v) {
    throw new Reject(
      'INVALID_INPUT',
      'Pictures are no longer accepted as base64 text (image { name, data }). Save the picture as a file, add it with the add_file tool (an absolute path) and give image { "file": its id }. If there is no add_file tool, ask the person to drop the picture onto the screen. The screen needs AIC 0.3.11 or later to add pictures',
    );
  }
  throw new Reject('INVALID_INPUT', IMAGE_HELP);
}

/** 내장 샘플의 그림 파일. 플러그인 안의 작은 PNG 라 base64 record 로 담는다(15절). */
function sampleImage(name: string, data: string): ImageContent {
  const head = pngHead(data, 'sample', MAX_IMAGE_CHARS);
  return { name, mime: 'image/png', width: head.width, height: head.height, bytes: head.bytes, data };
}

/** 내장 샘플이 아닌 base64 그림 파일. 화면이 작업의 파일로 바꾸자고 알린다(image.toFile). */
const isOldImage = (c: ImageContent) => typeof c.data === 'string' && !SAMPLES.some((x) => x.data === c.data);

const webpReject = (file: string) =>
  new Reject('INVALID_INPUT', `${file} is a WebP picture, which the core cannot draw. Ask the person to drop the picture onto the screen. The screen turns it into PNG`);

function mimeInput(v: unknown, file: string): ImageMime {
  const t = mimeOf(v);
  if (t === 'image/webp') throw webpReject(file);
  if (!isImageMime(t)) throw new Reject('INVALID_INPUT', `image.mime is one of ${IMAGE_MIMES.join(', ')}. Received: ${JSON.stringify(v) ?? 'nothing'}`);
  return t;
}

/** 코어의 사실에서 온 파일 이름을 이름 칸에 맞춘다. 사람이 적은 글이 아니라 거절하지 않고, 제어 글자를 빈칸으로 바꾸고 줄인다. */
const cleanName = (t: unknown) => (typeof t === 'string' ? t.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_FILE_NAME) : '');

/**
 * 파일 모양의 image 입력. 바이트는 코어가 지니고 record 에는 파일 id 만 둔다. 코어가 plan 에 그 파일의 사실(state.files)을 건네면 크기,
 * 형식, 이름을 사실에서 얻고, 입력에 준 값이 다르면 거절한다. 사실이 없으면(옛 코어) width 와 height 를 입력에서 받는다. 없는 파일인지는
 * 여기서 알 수 없고, 코어가 그릴 때 빠진 자료로 거절한다.
 */
function fileImageInput(s: S, o: Record<string, unknown>, ctx: CallContext): ImageContent {
  onlyKeys(o, ['file', 'name', 'width', 'height', 'mime', 'bytes'], 'image');
  const file = o.file;
  if (typeof file !== 'string' || !FILE_ID.test(file)) throw new Reject('INVALID_INPUT', `image.file is a work file id such as file-3 (from add_file or the screen). Received: ${JSON.stringify(file) ?? 'nothing'}`);
  const side = (v: unknown, what: string) => {
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Reject('INVALID_INPUT', `image.${what} is the ${what} of the picture in pixels, a whole number. Received: ${JSON.stringify(v)}`);
    return v;
  };
  if (o.bytes !== undefined && !(typeof o.bytes === 'number' && Number.isInteger(o.bytes) && o.bytes >= 0 && o.bytes <= 2 ** 40)) {
    throw new Reject('INVALID_INPUT', `image.bytes is the file size, a whole number of bytes. Received: ${JSON.stringify(o.bytes)}`);
  }
  const given = {
    width: side(o.width, 'width'),
    height: side(o.height, 'height'),
    mime: o.mime === undefined ? undefined : mimeInput(o.mime, file),
    bytes: o.bytes as number | undefined,
  };
  const f: WorkFileFacts | undefined = s.files?.[file];
  let width = given.width;
  let height = given.height;
  let mime: ImageMime = given.mime ?? 'image/png';
  let bytes = given.bytes ?? 0;
  let known = '';
  if (f) {
    if (f.kind !== 'image') throw new Reject('INVALID_INPUT', `${file} ("${cleanName(f.fileName)}") is not a picture file (${f.mediaType}). Add a PNG, JPEG or GIF picture`);
    const type = mimeOf(f.mediaType);
    if (type === 'image/webp') throw webpReject(file);
    if (!isImageMime(type)) throw new Reject('INVALID_INPUT', `${file} is ${MIME_WORD[type] ?? f.mediaType}, which the core cannot draw. Only PNG, JPEG and GIF picture files are accepted`);
    if (f.width && f.height) {
      if ((width !== undefined && width !== f.width) || (height !== undefined && height !== f.height)) {
        throw new Reject('INVALID_INPUT', `image says ${width ?? '?'}×${height ?? '?'}, but ${file} is ${f.width}×${f.height}. Leave width and height out, or give the size from add_file or the screen`);
      }
      width = f.width;
      height = f.height;
    }
    if (given.mime !== undefined && given.mime !== type) throw new Reject('INVALID_INPUT', `image.mime is ${given.mime}, but ${file} is ${type}. Leave mime out`);
    if (given.bytes !== undefined && given.bytes !== f.bytes) throw new Reject('INVALID_INPUT', `image.bytes is ${given.bytes}, but ${file} is ${f.bytes} bytes. Leave bytes out`);
    mime = type;
    bytes = f.bytes;
    known = cleanName(f.fileName);
  }
  if (width === undefined || height === undefined) {
    throw new Reject('INVALID_INPUT', `Give image.width and image.height, the size of the picture in pixels from add_file or the screen (the logic did not receive the facts of ${file})`);
  }
  if (width > MAX_SIDE || height > MAX_SIDE) throw new Reject('INVALID_INPUT', `The width and height of a picture must be 1 to ${MAX_SIDE} pixels (${file} is ${width}×${height})`);
  const name = nameInput(o.name, 'image.name (file name)', ctx, MAX_FILE_NAME) || known || `picture.${MIME_EXT[mime]}`;
  return { name, mime, width, height, bytes, file };
}

/** 요약에 적는 그림 파일의 크기와 형식. base64 모양은 0.1.x 의 글 그대로다. */
const imageWords = (c: ImageContent) =>
  isFileImage(c) ? `${MIME_WORD[c.mime] ?? c.mime} ${c.width}×${c.height}${c.bytes ? `, ${c.bytes} bytes` : ''}, work file ${c.file}` : `${c.width}×${c.height}, ${c.bytes} bytes`;

const WHERE_HELP =
  'The area (where) is one of: a region id ("rg3"), { "rect": [x, y, w, h] }, { "ellipse": [cx, cy, rx, ry] }, { "polygon": [[x, y], ...] }, { "mask": { "x", "y", "w", "h", "data" } } (a shape the screen selected by pixels). All are canvas positions';

/** 숫자 넷을 [a, b, c, d] 나 { 이름: 값 } 으로 받는다. */
function fourInput(v: unknown, names: readonly [string, string, string, string], what: string, positive: readonly string[]): number[] {
  let list: unknown[] | null = null;
  if (Array.isArray(v) && v.length === 4) list = v;
  else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join() === [...names].sort().join()) list = names.map((k) => (v as Record<string, unknown>)[k]);
  if (!list) throw new Reject('INVALID_INPUT', `${what} is four numbers in the form [${names.join(', ')}]. Received: ${JSON.stringify(v) ?? 'nothing'}`);
  return list.map((x, i) => numInput(x, `${names[i]} of ${what}`, { positive: positive.includes(names[i]) }));
}

/** 다른 곳에 옮겨 적을 모양. 꼭짓점은 새 배열로 복사하고 글(data)은 그대로 쓴다. */
const copyShape = (s: Shape): Shape => (s.kind === 'polygon' ? { kind: 'polygon', points: s.points.map((p) => [p[0], p[1]] as [number, number]) } : { ...s });

interface Where {
  shape: Shape;
  /** 영역 id 로 주었으면 그 id. */
  region: string | null;
}

function whereInput(s: S, v: unknown): Where {
  if (v === undefined || v === null) throw new Reject('INVALID_INPUT', `where is required. ${WHERE_HELP}`);
  if (typeof v === 'string') {
    if (/^q(\.[1-4])*$/.test(v)) throw new Reject('INVALID_INPUT', `A section (${v}) cannot be used as where. Give the rectangle of the section as { "rect": [x, y, w, h] } (read_concept shows the rectangle when you give the section id as the scope)`);
    const r = s.records[v];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find region ${v}. ${WHERE_HELP}`);
    if (r.type !== 'region') throw new Reject('INVALID_INPUT', `${v} is ${TYPE_WORD[r.type] ?? r.type}, not a region. Text in where is a region id`);
    return { shape: copyShape((r.content as RegionContent).shape), region: v };
  }
  if (typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== 1) throw new Reject('INVALID_INPUT', `where has the wrong form. An object has exactly one key. ${WHERE_HELP}`);
  const kind = Object.keys(v)[0];
  const val = (v as Record<string, unknown>)[kind];
  if (kind === 'rect') {
    const [x, y, w, h] = fourInput(val, ['x', 'y', 'w', 'h'], 'rect', ['w', 'h']);
    return { shape: { kind: 'rect', x, y, w, h }, region: null };
  }
  if (kind === 'ellipse') {
    const [cx, cy, rx, ry] = fourInput(val, ['cx', 'cy', 'rx', 'ry'], 'ellipse', ['rx', 'ry']);
    return { shape: { kind: 'ellipse', cx, cy, rx, ry }, region: null };
  }
  if (kind === 'polygon') {
    if (!Array.isArray(val)) throw new Reject('INVALID_INPUT', 'polygon is a list of points in the form [[x, y], ...]');
    if (val.length < 3 || val.length > MAX_POINTS) throw new Reject('INVALID_INPUT', `A polygon has 3 to ${MAX_POINTS} points (got ${val.length})`);
    const points = val.map((p, i) => vecInput(p, `polygon[${i}]`));
    // 신발끈 공식으로 넓이를 본다. 꼭짓점이 모두 한 줄에 있으면 고른 곳이 없다
    let area = 0;
    for (let i = 0; i < points.length; i += 1) {
      const [x0, y0] = points[i];
      const [x1, y1] = points[(i + 1) % points.length];
      area += x0 * y1 - x1 * y0;
    }
    if (Math.abs(area) < 1e-6) throw new Reject('INVALID_INPUT', 'The polygon points are all on one line, so it has no area');
    return { shape: { kind: 'polygon', points }, region: null };
  }
  if (kind === 'mask') {
    if (!val || typeof val !== 'object' || Array.isArray(val)) throw new Reject('INVALID_INPUT', 'mask is { "x", "y", "w", "h", "data" }. The screen uses it to send a shape selected by pixels');
    onlyKeys(val, ['x', 'y', 'w', 'h', 'data'], 'mask');
    const o = val as Record<string, unknown>;
    const side = (n: unknown, what: string) => {
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_SIDE) throw new Reject('INVALID_INPUT', `${what} of mask must be a whole number from 1 to ${MAX_SIDE}. Received: ${JSON.stringify(n) ?? 'nothing'}`);
      return n;
    };
    const x = numInput(o.x, 'x of mask');
    const y = numInput(o.y, 'y of mask');
    const w = side(o.w, 'w');
    const h = side(o.h, 'h');
    const head = pngHead(o.data, 'mask.data', MAX_MASK_CHARS);
    if (head.width !== w || head.height !== h) throw new Reject('INVALID_INPUT', `The mask PNG is ${head.width}×${head.height}, but w, h is ${w}×${h}. Make the selection shape PNG the same size as the area (w, h)`);
    const data = o.data as string;
    return { shape: { kind: 'mask', x, y, w, h, key: maskKey(data), data }, region: null };
  }
  throw new Reject('INVALID_INPUT', `${kind} in where is an unknown shape. ${WHERE_HELP}`);
}

const whereWords = (w: Where) => (w.region ? `region ${w.region} (${shapeText(w.shape)})` : shapeText(w.shape));

/** 모양을 조각에 놓는다. 그림판 위치의 모양을 조각 안쪽 위치로 옮기는 행렬은 배치 행렬의 역행렬이고, 제 위치면 null 이다. */
function placeOn(shape: Shape, matrix: Mat): PlacedShape {
  return { ...shape, m: isUnit(matrix) ? null : roundMat(invert(matrix)!) } as PlacedShape;
}

function scaleInput(v: unknown): Vec {
  const one = (x: unknown, what: string) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 100 || Math.abs(x) < 0.01) {
      throw new Reject('INVALID_INPUT', `${what} must be a number whose size is from 0.01 to 100. A negative number flips. Received: ${JSON.stringify(x) ?? 'nothing'}`);
    }
    return r4(x);
  };
  if (typeof v === 'number') return [one(v, 'scale'), one(v, 'scale')];
  if (Array.isArray(v) && v.length === 2) return [one(v[0], 'horizontal scale'), one(v[1], 'vertical scale')];
  if (v && typeof v === 'object' && Object.keys(v).sort().join() === 'x,y') return [one((v as { x: unknown }).x, 'horizontal scale'), one((v as { y: unknown }).y, 'vertical scale')];
  throw new Reject('INVALID_INPUT', 'scale is one number (the same for width and height) or [horizontal, vertical]');
}

const PLACE_KEYS = ['move', 'rotate', 'scale', 'pivot'] as const;
const ADJUST_KEYS = ['hue', 'saturate', 'brightness', 'tint', 'opacity'] as const;

/**
 * 배치. 준 칸만 바꾸고 값은 정하는 값이다(같은 요청이 두 번 들어가도 결과가 같다). 기준점을 주지 않았고 아직 없는데 돌리거나
 * 키우면, 그때 조각이 차지하는 안쪽 영역의 가운데를 기준점으로 정해 적는다(aic.svg 의 part.place 와 같다).
 */
function placeInput(input: Record<string, unknown>, base: Place, pivotFor: () => Vec): Place {
  const move = input.move !== undefined ? vecInput(input.move, 'move') : base.move;
  const rotate = input.rotate !== undefined ? numInput(input.rotate, 'rotate (degrees)', { min: -360, max: 360 }) : base.rotate;
  const scale = input.scale !== undefined ? scaleInput(input.scale) : base.scale;
  let pivot = input.pivot === undefined ? base.pivot : input.pivot === null ? null : vecInput(input.pivot, 'pivot');
  if (pivot === null && !isIdentityTurn({ move, rotate, scale, pivot })) pivot = pivotFor();
  return { move, rotate, scale, pivot };
}

function tintInput(v: unknown): Adjust['tint'] {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', 'tint is { "color": "#rrggbb", "amount": 0~1 } or null (no tint)');
  onlyKeys(v, ['color', 'amount'], 'tint');
  const o = v as { color?: unknown; amount?: unknown };
  return { color: colorInput(o.color, 'tint.color'), amount: numInput(o.amount, 'tint.amount (how much tint)', { min: 0, max: 1 }) };
}

// --- 그리는 차례(SVG 그림과 같은 방법) ---

const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder(pc(r).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? pc(r).order : keyOf(r)) : undefined);
const inOrder = (s: S, except?: string) => all(s, 'piece').filter((r) => r.id !== except).sort(byKey);

/** 맨 위. */
const topOrder = (s: S, except?: string) => {
  const list = inOrder(s, except);
  return orderBetween(leftKey(list[list.length - 1]), undefined);
};
/** anchor 바로 위(above 가 참)나 바로 아래. */
function nextTo(s: S, anchor: string, above: boolean, except?: string): string {
  const list = inOrder(s, except);
  const at = list.findIndex((r) => r.id === anchor);
  const [left, right] = above ? [list[at], list[at + 1]] : [list[at - 1], list[at]];
  return orderBetween(leftKey(left), rightKey(right));
}

// --- 조각 ---

const imageOf = (s: S, id: string): ImageContent | undefined => (s.records[id]?.type === 'image' ? (s.records[id].content as ImageContent) : undefined);

function newPiece(name: string, image: string, order: string, extra: Partial<PieceContent> = {}): PieceContent {
  return { name, image, order, hidden: false, place: { move: [0, 0], rotate: 0, scale: [1, 1], pivot: null }, clip: [], holes: [], adjust: { ...NO_ADJUST }, from: null, ...extra };
}

const label = (s: S, id: string) => {
  const r = s.records[id];
  const name = r ? (r.content as { name?: string }).name : '';
  return name ? `${id}("${name}")` : id;
};

/** 그 곳에 걸친 보이는 조각(위에서 아래로). 조각이 그림판에서 차지하는 사각형과 그 곳을 감싸는 사각형이 겹치는 것이다(5.2절). */
function overPieces(m: Model, box: Rect): PieceNode[] {
  return visibleOver(m, box);
}

function nodeOf(m: Model, id: string): PieceNode {
  return m.byId.get(id)!;
}

/** 조각이 그 곳과 겹치는지 본다. 차지하는 곳은 어림이라 겹치지 않으면 확실히 겹치지 않는다. */
function mustOverlap(n: PieceNode, box: Rect, op: string): void {
  if (!n.box || !overlaps(n.box, box)) {
    throw new Reject('INVALID_INPUT', `${op}: the area (${boxText(box)}) does not overlap the area piece ${n.id} covers (${n.box ? boxText(n.box) : 'none'}). Check the covered area of the piece with read_concept and give the area again`);
  }
}

// --- 조작 ---

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

const OPERATIONS: Record<string, Handler> = {
  'canvas.start': (s, input, id, ctx) => {
    onlyKeys(input, ['image', 'sample', 'width', 'height', 'reason'], 'canvas.start');
    const existing = canvasRecord(s);
    if (existing) {
      const c = existing.content as CanvasContent;
      throw new Reject('INVALID_STATE', `There is only one canvas. ${existing.id} already exists at ${c.width}×${c.height}. Add other picture files as pieces with piece.add`);
    }
    const catalog = SAMPLES.map((x) => x.id).join(', ');
    const ways = [input.image !== undefined, input.sample !== undefined, input.width !== undefined || input.height !== undefined].filter(Boolean).length;
    if (ways !== 1) throw new Reject('INVALID_INPUT', `Give only one of image (an image file), sample (built-in sample: ${catalog}), or width and height (an empty canvas)`);
    const reason = textInput(input.reason, 'reason', ctx, MAX_REASON);
    const tail = reason ? `. Reason: ${reason}` : '';
    if (input.image === undefined && input.sample === undefined) {
      const side = (v: unknown, what: string) => {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_SIDE) throw new Reject('INVALID_INPUT', `For an empty canvas, give ${what} as a whole number from 1 to ${MAX_SIDE}`);
        return v;
      };
      const width = side(input.width, 'width');
      const height = side(input.height, 'height');
      return {
        changes: [{ id: id(0), type: 'canvas', prefix: 'cv', after: { width, height, source: null, reason } satisfies CanvasContent }],
        summary: `Started canvas (${id(0)}): empty canvas ${width}×${height}${tail}`,
      };
    }
    let image: ImageContent;
    let source: CanvasContent['source'] = null;
    let what: string;
    let first: string;
    if (input.sample !== undefined) {
      const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
      if (!sample) throw new Reject('TARGET_NOT_FOUND', `There is no built-in sample ${JSON.stringify(input.sample)}. Available samples: ${catalog}`);
      image = sampleImage(`${sample.id}.png`, sample.data);
      source = { sample: sample.id, title: sample.title };
      what = `sample ${sample.id} (${sample.title})`;
      first = sample.title;
    } else {
      image = imageInput(s, input.image, ctx);
      what = `image file "${image.name}"`;
      first = baseName(image.name);
    }
    return {
      changes: [
        { id: id(0), type: 'canvas', prefix: 'cv', after: { width: image.width, height: image.height, source, reason } satisfies CanvasContent },
        { id: id(1), type: 'image', prefix: 'im', after: image },
        { id: id(2), type: 'piece', prefix: 'pc', after: newPiece(first, id(1), orderBetween(undefined, undefined)) },
      ],
      summary: `Started canvas (${id(0)}): ${what}, ${imageWords(image)}. Made image file ${id(1)} and the first piece ${id(2)}, which shows the whole picture${tail}`,
    };
  },

  // 처음부터 다시 한다(rawdev 2026-11-29). 그림판과 모든 그림 파일, 조각, 영역을 지운다. 작업의 파일은 코어에 남는다
  'canvas.clear': (s, input, _id, ctx) => {
    onlyKeys(input, ['reason'], 'canvas.clear');
    const cv = needCanvas(s);
    const reason = textInput(input.reason, 'reason', ctx, MAX_REASON);
    const lists = (['piece', 'region', 'image', 'canvas'] as const).map((type) => all(s, type).sort(byIdNumber));
    const changes: Change[] = lists.flat().map((r) => ({ id: r.id, type: r.type, after: null }));
    const [pieces, regions, images] = lists.map((x) => x.length);
    return {
      changes,
      summary: `Cleared canvas (${cv.r.id}, ${cv.c.width}×${cv.c.height}): removed ${many(images, 'image file')}, ${many(pieces, 'piece')} and ${many(regions, 'region')}. Start a new picture with canvas.start${reason ? `. Reason: ${reason}` : ''}`,
    };
  },

  'canvas.crop': (s, input) => {
    onlyKeys(input, ['where', 'x', 'y', 'width', 'height'], 'canvas.crop');
    const cv = needCanvas(s);
    const plain = ['x', 'y', 'width', 'height'].filter((k) => input[k] !== undefined);
    let box: Rect;
    let words: string;
    if (input.where !== undefined) {
      if (plain.length) throw new Reject('INVALID_INPUT', `Do not give where together with ${plain.join(', ')}. Give the area to crop in one way`);
      const w = whereInput(s, input.where);
      box = shapeBox(w.shape);
      words = whereWords(w);
    } else {
      if (plain.length !== 4) throw new Reject('INVALID_INPUT', `Give the area to crop with where, or with all four of x, y, width, height. ${WHERE_HELP}`);
      box = { x: numInput(input.x, 'x'), y: numInput(input.y, 'y'), w: numInput(input.width, 'width', { positive: true }), h: numInput(input.height, 'height', { positive: true }) };
      words = `rectangle ${boxText(box)}`;
    }
    // 그 곳을 감싸는 정수 사각형으로 맞춘다. 반올림한 값으로 보아 계산의 작은 오차로 한 픽셀 넓어지지 않게 한다
    const x0 = Math.floor(r3(box.x));
    const y0 = Math.floor(r3(box.y));
    const width = Math.ceil(r3(box.x + box.w)) - x0;
    const height = Math.ceil(r3(box.y + box.h)) - y0;
    if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new Reject('INVALID_INPUT', `The cropped canvas must be 1 to ${MAX_SIDE} pixels wide and high (${width}×${height})`);
    const shift = (x: number, y: number): Vec => [r3(x - x0), r3(y - y0)];
    const changes: Change[] = [{ id: cv.r.id, type: 'canvas', after: { ...cv.c, width, height } satisfies CanvasContent }];
    const pieces = all(s, 'piece').sort(byKey);
    for (const r of pieces) {
      const c = pc(r);
      changes.push({ id: r.id, type: 'piece', after: { ...c, place: { ...c.place, move: shift(c.place.move[0], c.place.move[1]) } } satisfies PieceContent });
    }
    const regions = all(s, 'region').sort(byIdNumber);
    for (const r of regions) {
      const c = r.content as RegionContent;
      const sh = c.shape;
      const moved: Shape =
        sh.kind === 'ellipse'
          ? { ...sh, cx: shift(sh.cx, sh.cy)[0], cy: shift(sh.cx, sh.cy)[1] }
          : sh.kind === 'polygon'
            ? { kind: 'polygon', points: sh.points.map((p) => shift(p[0], p[1])) }
            : { ...sh, x: shift(sh.x, sh.y)[0], y: shift(sh.x, sh.y)[1] };
      changes.push({ id: r.id, type: 'region', after: { ...c, shape: moved } satisfies RegionContent });
    }
    return {
      changes,
      summary: `Cropped canvas (${cv.r.id}) from ${cv.c.width}×${cv.c.height} to ${width}×${height}. It was cut to the whole-pixel rectangle around ${words}. The new top left is (${x0}, ${y0}) on the old canvas. Shifted the positions of ${many(pieces.length, 'piece')} and ${many(regions.length, 'region')} by the same amount, so the picture looks the same except for the cropped part`,
    };
  },

  'piece.add': (s, input, id, ctx) => {
    onlyKeys(input, ['image', 'name', 'move'], 'piece.add');
    const cv = needCanvas(s);
    const image = imageInput(s, input.image, ctx);
    const name = input.name !== undefined ? nameInput(input.name, 'name', ctx, MAX_NAME) : baseName(image.name);
    // 빼면 그림 파일의 가운데를 그림판의 가운데에 둔다. 반 픽셀에 놓이면 흐려지므로 정수로 맞춘다
    const move: Vec = input.move !== undefined ? vecInput(input.move, 'move') : [Math.round((cv.c.width - image.width) / 2), Math.round((cv.c.height - image.height) / 2)];
    const piece = newPiece(name, id(1), topOrder(s), { place: { move, rotate: 0, scale: [1, 1], pivot: null } });
    return {
      changes: [
        { id: id(1), type: 'image', prefix: 'im', after: image },
        { id: id(0), type: 'piece', prefix: 'pc', after: piece },
      ],
      summary: `Added piece (${id(0)}${name ? ` "${name}"` : ''}): put image file "${image.name}" (${imageWords(image)}) in as image file ${id(1)} and placed it on top. Move (${fmt(move[0])}, ${fmt(move[1])})`,
    };
  },

  // 옛 base64 그림 파일을 작업의 파일로 바꾼다(15절, rawdev 2026-11-30). 화면이 base64 를 addFile 로 올리고 받은 id 로 보낸다.
  // 논리는 바이트를 볼 수 없으므로 코어의 사실(PNG, 크기, 바이트 수)이 record 와 같을 때만 바꾼다. 조각과 그림은 그대로다
  'image.toFile': (s, input) => {
    onlyKeys(input, ['image', 'file'], 'image.toFile');
    const r = need(s, input.image, 'image', 'image');
    const c = r.content as ImageContent;
    if (isFileImage(c)) throw new Reject('INVALID_STATE', `${r.id} is already the work file ${c.file}`);
    const file = input.file;
    if (typeof file !== 'string' || !FILE_ID.test(file)) throw new Reject('INVALID_INPUT', `file is a work file id such as file-3. Received: ${JSON.stringify(file) ?? 'nothing'}`);
    const f: WorkFileFacts | undefined = s.files?.[file];
    if (!f) throw new Reject('INVALID_STATE', `The logic did not receive the facts of ${file}, so it cannot check that the file is the same picture. This needs AIC 0.3.11 or later`);
    const type = mimeOf(f.mediaType);
    if (f.kind !== 'image' || type !== 'image/png' || f.width !== c.width || f.height !== c.height || f.bytes !== c.bytes) {
      throw new Reject('INVALID_INPUT', `${file} (${f.mediaType}, ${f.width ?? '?'}×${f.height ?? '?'}, ${f.bytes} bytes) is not the same picture as ${r.id} (PNG, ${c.width}×${c.height}, ${c.bytes} bytes). Upload the bytes of ${r.id} as they are`);
    }
    const after: ImageContent = { name: c.name, mime: 'image/png', width: c.width, height: c.height, bytes: c.bytes, file };
    return {
      changes: [{ id: r.id, type: 'image', after }],
      summary: `Stored image file ${r.id} "${c.name}" as the work file ${file} instead of base64 text. The picture does not change`,
    };
  },

  'piece.lift': (s, input, id, ctx) => {
    onlyKeys(input, ['where', 'from', 'cut', 'name'], 'piece.lift');
    needCanvas(s);
    const w = whereInput(s, input.where);
    const box = shapeBox(w.shape);
    const m = buildModel(s);
    let from: PieceNode;
    if (input.from !== undefined) {
      from = nodeOf(m, need(s, input.from, 'piece', 'from').id);
      mustOverlap(from, box, 'piece.lift');
    } else {
      const over = overPieces(m, box);
      if (over.length === 0) throw new Reject('INVALID_INPUT', `No visible piece overlaps the area (${boxText(box)}). Check the areas the pieces cover with read_concept`);
      if (over.length > 1) throw new Reject('INVALID_INPUT', `Several visible pieces overlap the area (top to bottom: ${over.map((n) => label(s, n.id)).join(', ')}). Give the id of the piece to lift from in from`);
      from = over[0];
    }
    const cut = input.cut === undefined ? true : boolInput(input.cut, 'cut');
    const name = nameInput(input.name, 'name', ctx, MAX_NAME);
    const fc = from.c;
    if (fc.clip.length >= MAX_CLIP) throw new Reject('INVALID_STATE', `Cannot lift from this piece any more. ${from.id} is already the result of ${MAX_CLIP} lifts (${many(fc.clip.length, 'visible area')}). Lift from a larger piece`);
    if (cut && fc.holes.length >= MAX_HOLES) throw new Reject('INVALID_STATE', `${from.id} already has ${MAX_HOLES} erased areas, so nothing more can be cut out of it. Lift a copy with cut: false, or restore the erased areas with piece.unerase`);
    const placed = placeOn(w.shape, from.matrix);
    const inner = placedBox(placed);
    const holes = fc.holes.filter((h) => overlaps(placedBox(h), inner));
    const piece: PieceContent = { ...fc, name, order: nextTo(s, from.id, true), clip: [...fc.clip, placed], holes, from: from.id };
    const changes: Change[] = [{ id: id(0), type: 'piece', prefix: 'pc', after: piece }];
    if (cut) changes.push({ id: from.id, type: 'piece', after: { ...fc, holes: [...fc.holes, placed] } satisfies PieceContent });
    return {
      changes,
      summary: `Lifted piece (${id(0)}${name ? ` "${name}"` : ''}): ${cut ? 'cut out' : 'copied'} ${whereWords(w)} from ${label(s, from.id)} (${cut ? `erased that area of ${from.id}` : `${from.id} is unchanged`}). The new piece sits right above ${from.id} with the same placement and color adjustment`,
    };
  },

  'piece.erase': (s, input) => {
    onlyKeys(input, ['where', 'piece'], 'piece.erase');
    needCanvas(s);
    const w = whereInput(s, input.where);
    const box = shapeBox(w.shape);
    const m = buildModel(s);
    let targets: PieceNode[];
    if (input.piece !== undefined) {
      const n = nodeOf(m, need(s, input.piece, 'piece', 'piece').id);
      mustOverlap(n, box, 'piece.erase');
      targets = [n];
    } else {
      targets = overPieces(m, box);
      if (targets.length === 0) throw new Reject('INVALID_INPUT', `No visible piece overlaps the area (${boxText(box)}). Check the areas the pieces cover with read_concept`);
    }
    const full = targets.filter((n) => n.c.holes.length >= MAX_HOLES);
    if (full.length) throw new Reject('INVALID_STATE', `${full.map((n) => n.id).join(', ')}: the limit of ${MAX_HOLES} erased areas is reached, so nothing more can be erased. Restore the erased areas with piece.unerase, or lift the piece again`);
    return {
      changes: targets.map((n) => ({ id: n.id, type: 'piece', after: { ...n.c, holes: [...n.c.holes, placeOn(w.shape, n.matrix)] } satisfies PieceContent })),
      summary: `Erased: made ${whereWords(w)} transparent in ${targets.map((n) => label(s, n.id)).join(', ')}`,
    };
  },

  'piece.unerase': (s, input) => {
    onlyKeys(input, ['piece'], 'piece.unerase');
    const r = need(s, input.piece, 'piece', 'piece');
    const c = pc(r);
    return { changes: [{ id: r.id, type: 'piece', after: { ...c, holes: [] } satisfies PieceContent }], summary: `Restored ${many(c.holes.length, 'erased area')} of ${label(s, r.id)}` };
  },

  'piece.place': (s, input) => {
    onlyKeys(input, ['piece', ...PLACE_KEYS], 'piece.place');
    const r = need(s, input.piece, 'piece', 'piece');
    if (!PLACE_KEYS.some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', 'Give at least one of move, rotate, scale, pivot');
    const c = pc(r);
    const place = placeInput(input, c.place, () => defaultPivot(c, imageOf(s, c.image)));
    const words: string[] = [];
    if (input.move !== undefined) words.push(`move (${fmt(place.move[0])}, ${fmt(place.move[1])})`);
    if (input.rotate !== undefined) words.push(`rotate ${fmt(place.rotate)}°`);
    if (input.scale !== undefined) words.push(place.scale[0] === place.scale[1] ? `scale ${fmt(place.scale[0])}` : `scale horizontal ${fmt(place.scale[0])} vertical ${fmt(place.scale[1])}`);
    if (place.pivot && (input.pivot !== undefined || c.place.pivot === null) && !isIdentityTurn(place)) words.push(`pivot (${fmt(place.pivot[0])}, ${fmt(place.pivot[1])})`);
    return { changes: [{ id: r.id, type: 'piece', after: { ...c, place } satisfies PieceContent }], summary: `${label(s, r.id)} placement: ${words.join(', ') || 'nothing changed'}` };
  },

  'piece.adjust': (s, input) => {
    onlyKeys(input, ['piece', ...ADJUST_KEYS], 'piece.adjust');
    const r = need(s, input.piece, 'piece', 'piece');
    if (!ADJUST_KEYS.some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', 'Give at least one of hue, saturate, brightness, tint, opacity');
    const c = pc(r);
    const a = c.adjust;
    const adjust: Adjust = {
      hue: input.hue !== undefined ? numInput(input.hue, 'hue (degrees)', { min: -180, max: 180 }) : a.hue,
      saturate: input.saturate !== undefined ? numInput(input.saturate, 'saturate (saturation)', { min: 0, max: 2 }) : a.saturate,
      brightness: input.brightness !== undefined ? numInput(input.brightness, 'brightness', { min: 0, max: 2 }) : a.brightness,
      tint: input.tint !== undefined ? tintInput(input.tint) : a.tint,
      opacity: input.opacity !== undefined ? numInput(input.opacity, 'opacity', { min: 0, max: 1 }) : a.opacity,
    };
    return { changes: [{ id: r.id, type: 'piece', after: { ...c, adjust } satisfies PieceContent }], summary: `${label(s, r.id)} color adjustment: ${adjustText(adjust)}` };
  },

  'piece.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['piece', 'name', 'hidden'], 'piece.set');
    const r = need(s, input.piece, 'piece', 'piece');
    if (input.name === undefined && input.hidden === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name or hidden');
    const c = pc(r);
    const name = input.name !== undefined ? nameInput(input.name, 'name', ctx, MAX_NAME) : c.name;
    const hidden = input.hidden !== undefined ? boolInput(input.hidden, 'hidden') : c.hidden;
    const words: string[] = [];
    if (name !== c.name) words.push(`name "${c.name}" to "${name}"`);
    if (hidden !== c.hidden) words.push(hidden ? 'hidden' : 'shown');
    return { changes: [{ id: r.id, type: 'piece', after: { ...c, name, hidden } satisfies PieceContent }], summary: `Changed piece ${r.id}: ${words.join(', ') || 'nothing changed'}` };
  },

  'piece.order': (s, input) => {
    onlyKeys(input, ['piece', 'above', 'below', 'to'], 'piece.order');
    const r = need(s, input.piece, 'piece', 'piece');
    const given = (['above', 'below', 'to'] as const).filter((k) => input[k] !== undefined);
    if (given.length !== 1) throw new Reject('INVALID_INPUT', 'Give only one of above (right above this piece), below (right below this piece), to ("top" for the top, "bottom" for the bottom)');
    let order: string;
    let words: string;
    if (given[0] === 'to') {
      if (input.to !== 'top' && input.to !== 'bottom') throw new Reject('INVALID_INPUT', `to is "top" (the top) or "bottom" (the bottom). Received: ${JSON.stringify(input.to)}`);
      const list = inOrder(s, r.id);
      order = input.to === 'top' ? orderBetween(leftKey(list[list.length - 1]), undefined) : orderBetween(undefined, rightKey(list[0]));
      words = input.to === 'top' ? 'to the top' : 'to the bottom';
    } else {
      const a = need(s, input[given[0]], 'piece', given[0]);
      if (a.id === r.id) throw new Reject('INVALID_INPUT', `Cannot move ${a.id} above or below itself`);
      order = nextTo(s, a.id, given[0] === 'above', r.id);
      words = `right ${given[0] === 'above' ? 'above' : 'below'} ${a.id}`;
    }
    return { changes: [{ id: r.id, type: 'piece', after: { ...pc(r), order } satisfies PieceContent, moved: true }], summary: `Changed the stacking order of ${label(s, r.id)}: ${words}` };
  },

  'piece.remove': (s, input) => {
    onlyKeys(input, ['piece'], 'piece.remove');
    const r = need(s, input.piece, 'piece', 'piece');
    const image = pc(r).image;
    const used = all(s, 'piece').some((x) => x.id !== r.id && pc(x).image === image);
    const changes: Change[] = [{ id: r.id, type: 'piece', after: null }];
    if (!used && s.records[image]?.type === 'image') changes.push({ id: image, type: 'image', after: null });
    return { changes, summary: `Removed piece (${label(s, r.id)})${changes.length > 1 ? `. Also removed image file ${image}, which no piece uses any more` : ''}` };
  },

  'region.add': (s, input, id, ctx) => {
    onlyKeys(input, ['where', 'name', 'note', 'auto'], 'region.add');
    needCanvas(s);
    const w = whereInput(s, input.where);
    const auto = input.auto === undefined ? false : boolInput(input.auto, 'auto');
    const name = nameInput(input.name, 'name', ctx, MAX_NAME);
    if (name === '' && !auto) throw new Reject('INVALID_INPUT', 'Give the region a name (name). The person and the AI refer to this area by that name');
    const note = textInput(input.note, 'note', ctx, MAX_NOTE);
    const changes: Change[] = [{ id: id(0), type: 'region', prefix: 'rg', after: { name, shape: w.shape, note, auto } satisfies RegionContent }];
    let dropped: string[] = [];
    if (auto) {
      // 자동 영역은 새것을 넣어 다섯 개까지만 남긴다. 오래된 것(id 번호가 작은 것)부터 같은 요청에서 지운다
      const autos = all(s, 'region')
        .filter((r) => (r.content as RegionContent).auto)
        .sort(byIdNumber);
      dropped = autos.slice(0, Math.max(0, autos.length + 1 - MAX_AUTO_REGIONS)).map((r) => r.id);
      for (const x of dropped) changes.push({ id: x, type: 'region', after: null });
    }
    return {
      changes,
      summary: `Saved region (${id(0)}${name ? ` "${name}"` : ''}${auto ? ', automatic' : ''}): ${whereWords(w)}${dropped.length ? `. Removed old automatic ${dropped.length === 1 ? 'region' : 'regions'} ${dropped.join(', ')}` : ''}`,
    };
  },

  'region.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['region', 'name', 'note'], 'region.set');
    const r = need(s, input.region, 'region', 'region');
    if (input.name === undefined && input.note === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name or note');
    const c = r.content as RegionContent;
    const name = input.name !== undefined ? nameInput(input.name, 'name', ctx, MAX_NAME) : c.name;
    if (name === '' && !c.auto) throw new Reject('INVALID_INPUT', 'The name of a region cannot be empty');
    const note = input.note !== undefined ? textInput(input.note, 'note', ctx, MAX_NOTE) : c.note;
    // 이름을 붙이면 사람이나 AI 가 남기기로 한 것이라 자동 영역에서 빠진다(오래되어도 지워지지 않는다)
    const auto = c.auto && !(input.name !== undefined && name !== '');
    const words: string[] = [];
    if (name !== c.name) words.push(`name "${c.name}" to "${name}"`);
    if (note !== c.note) words.push('note changed');
    if (auto !== c.auto) words.push('no longer an automatic region');
    return { changes: [{ id: r.id, type: 'region', after: { ...c, name, note, auto } satisfies RegionContent }], summary: `Changed region ${r.id}: ${words.join(', ') || 'nothing changed'}` };
  },

  'region.remove': (s, input) => {
    onlyKeys(input, ['region'], 'region.remove');
    const r = need(s, input.region, 'region', 'region');
    return { changes: [{ id: r.id, type: 'region', after: null }], summary: `Removed region (${label(s, r.id)})` };
  },
};

// --- 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type !== 'piece') return [];
  const c = pc(r);
  const out: ContentRef[] = [{ from: r.id, to: c.image, kind: 'image' }];
  // 어느 조각에서 뗐는지는 읽기에만 쓴다. 그 조각이 지워져도 이 조각은 그대로 그린다
  if (c.from) out.push({ from: r.id, to: c.from, kind: 'from', soft: true });
  return out;
}

const num = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

function adjustProblem(a: unknown): string | null {
  const x = a as Adjust;
  if (!x || typeof x !== 'object') return 'The color adjustment (adjust) is missing';
  if (!num(x.hue, -180, 180) || !num(x.saturate, 0, 2) || !num(x.brightness, 0, 2) || !num(x.opacity, 0, 1)) return 'A number in the color adjustment is wrong';
  if (x.tint !== null && !(x.tint && isColor(x.tint.color) && num(x.tint.amount, 0, 1))) return 'The tint (tint) is null or { color: #rrggbb, amount: 0~1 }';
  return null;
}

function pieceProblem(c: unknown): string | null {
  const p = c as PieceContent;
  if (!p || typeof p !== 'object') return 'The piece has no content';
  if (typeof p.name !== 'string' || p.name.length > MAX_NAME || typeof p.image !== 'string' || typeof p.order !== 'string' || p.order === '' || typeof p.hidden !== 'boolean') return 'The name, image file, order value or hidden value of the piece is wrong';
  if (!(p.from === null || typeof p.from === 'string')) return 'The from of the piece is wrong';
  const pp = placeProblem(p.place);
  if (pp) return pp;
  if (!Array.isArray(p.clip) || p.clip.length > MAX_CLIP) return `A piece can have up to ${MAX_CLIP} visible areas (clip)`;
  if (!Array.isArray(p.holes) || p.holes.length > MAX_HOLES) return `A piece can have up to ${MAX_HOLES} erased areas (holes)`;
  for (const s of [...p.clip, ...p.holes]) {
    const problem = shapeProblem(s) ?? matProblem((s as PlacedShape)?.m);
    if (problem) return problem;
  }
  return adjustProblem(p.adjust);
}

/** 그림 파일 record. 파일 모양(file)과 base64 모양(data) 가운데 하나다(13.2절). 파일 모양은 4MB 한도에 들지 않는다. */
function imageProblem(c: unknown): string | null {
  const x = c as ImageContent;
  if (!x || typeof x !== 'object') return 'The image file has no content';
  const file = x.file !== undefined;
  if (typeof x.name !== 'string' || x.name === '' || x.name.length > MAX_FILE_NAME || !(file ? isImageMime(x.mime) : x.mime === 'image/png')) return 'The name or type of the image file is wrong';
  if (!Number.isInteger(x.width) || !Number.isInteger(x.height) || x.width < 1 || x.height < 1 || x.width > MAX_SIDE || x.height > MAX_SIDE) return `The width and height of an image file are whole numbers from 1 to ${MAX_SIDE}`;
  if (file) {
    if (typeof x.file !== 'string' || !FILE_ID.test(x.file) || x.data !== undefined) return 'An image file has either file (a work file id such as file-3) or data (base64), not both';
    if (!Number.isInteger(x.bytes) || x.bytes < 0) return 'The size of the image file is wrong';
    return null;
  }
  if (typeof x.data !== 'string' || x.data.length % 4 !== 0 || x.bytes !== bytesOf(x.data) || x.bytes > MAX_IMAGE_BYTES) return `The data or size of the image file is wrong (up to 4MB)`;
  return null;
}

function regionProblem(c: unknown): string | null {
  const x = c as RegionContent;
  if (!x || typeof x !== 'object') return 'The region has no content';
  if (typeof x.name !== 'string' || x.name.length > MAX_NAME || typeof x.note !== 'string' || x.note.length > MAX_NOTE || typeof x.auto !== 'boolean') return 'The name, note or auto of the region is wrong';
  return shapeProblem(x.shape);
}

/** 조각과 영역에 든 고른 모양. */
function masksOf(r: RecordValue): Array<Extract<Shape, { kind: 'mask' }>> {
  const list = (v: unknown) => (Array.isArray(v) ? (v as Shape[]) : []);
  const shapes: Shape[] = r.type === 'piece' ? [...list(pc(r)?.clip), ...list(pc(r)?.holes)] : r.type === 'region' ? [(r.content as RegionContent)?.shape] : [];
  return shapes.filter((x): x is Extract<Shape, { kind: 'mask' }> => !!x && x.kind === 'mask');
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  // 수의 한도는 바뀌어 남은 record 가 있을 때만 본다. 지우는 변경은 언제나 받는다
  const live = (list: RecordValue[]) => list.map((x) => x.id).find((x) => changedSet.has(x));
  const canvases = all(candidate, 'canvas').sort(byIdNumber);
  if (canvases.length > 1) err(live(canvases.slice(1)) ?? canvases[1].id, 'second_canvas', `There is only one canvas: ${canvases.map((x) => x.id).join(', ')}`);
  const images = all(candidate, 'image');
  const pieces = all(candidate, 'piece');
  const regions = all(candidate, 'region');
  const rest = [...images, ...pieces, ...regions];
  if (!canvases.length && rest.length && live(rest)) err(live(rest)!, 'no_canvas', 'There are image files, pieces or regions but no canvas (canvas). Start with canvas.start first');
  const limit = (list: RecordValue[], max: number, code: string, message: string) => {
    if (list.length > max && live(list)) err(live(list)!, code, message);
  };
  limit(images, MAX_IMAGES, 'too_many_images', `Up to ${MAX_IMAGES} image files are allowed (there are ${images.length}). Removing unused pieces also removes their image files`);
  limit(pieces, MAX_PIECES, 'too_many_pieces', `Up to ${MAX_PIECES} pieces are allowed (there are ${pieces.length}). Remove unused pieces`);
  limit(regions, MAX_REGIONS, 'too_many_regions', `Up to ${MAX_REGIONS} regions are allowed (there are ${regions.length}). Remove unused regions`);

  // data 글자 합과 고른 모양의 이름. 같은 이름에 다른 data 가 있으면 화면이 한 번만 받아 두는 것이 틀어진다
  let total = 0;
  const dataOf = new Map<string, string>();
  for (const r of images) {
    const data = (r.content as ImageContent)?.data;
    if (typeof data === 'string') total += data.length;
  }
  for (const r of [...pieces, ...regions]) {
    for (const k of masksOf(r)) {
      if (typeof k.data !== 'string') continue;
      total += k.data.length;
      const seen = dataOf.get(k.key);
      if (seen === undefined) dataOf.set(k.key, k.data);
      else if (seen !== k.data && changedSet.has(r.id)) err(r.id, 'mask_key_clash', `The selection shape name ${k.key} clashes with a different shape. Change the selection slightly and send it again`);
    }
  }
  // 파일 모양의 그림 파일은 글자 합에 들지 않는다(바이트는 코어가 지닌다)
  const heavy = rest.filter((r) => changedSet.has(r.id) && ((r.type === 'image' && typeof (r.content as ImageContent)?.data === 'string') || masksOf(r).length > 0));
  if (total > MAX_DATA_CHARS && heavy.length) err(heavy[0].id, 'too_much_data', `The data of image files and selection shapes totals ${total} characters, over the limit of ${MAX_DATA_CHARS}. Remove unused pieces, image files and automatic regions`);

  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'canvas') {
      const c = r.content as CanvasContent;
      if (!Number.isInteger(c.width) || !Number.isInteger(c.height) || c.width < 1 || c.height < 1 || c.width > MAX_SIDE || c.height > MAX_SIDE) err(id, 'bad_canvas', `The canvas width and height are whole numbers from 1 to ${MAX_SIDE}`);
    } else if (r.type === 'image') {
      const problem = imageProblem(r.content);
      if (problem) err(id, 'bad_image', `${id}: ${problem}`);
    } else if (r.type === 'piece') {
      const problem = pieceProblem(r.content);
      if (problem) err(id, 'bad_piece', `${id}: ${problem}`);
      else if (candidate.records[pc(r).image]?.type !== 'image') err(id, 'dangling_image', `Image file ${pc(r).image}, which ${id} draws, does not exist`);
    } else if (r.type === 'region') {
      const problem = regionProblem(r.content);
      if (problem) err(id, 'bad_region', `${id}: ${problem}`);
    }
  }
  // 지운 그림 파일을 남은 조각이 쓰면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) for (const r of pieces) if (!changedSet.has(r.id) && gone.has(pc(r).image)) err(r.id, 'dangling_image', `Image file ${pc(r).image}, which ${r.id} draws, was removed`);
  return out;
}

// --- 읽기 ---

const noCanvasText = () =>
  [
    'There is no picture yet. The person adds picture files on the screen. If you have a picture file on this computer, add it with add_file and start with canvas.start and image { "file": its id }. You can also start a sample or an empty canvas with canvas.start.',
    'If this response lists changes by another participant that are not yet in the shared history, the person has already added a picture on the screen. In that case do not start a new one. Merge those changes with a request that has no operations, then read again.',
    'If there are no such changes, ask the person to add an image file, or, if the person wants, start with one of these.',
    ...SAMPLES.map((x) => `- sample ${x.id} (${x.title}): ${x.about}`),
    `- empty canvas: give width and height (whole numbers from 1 to ${MAX_SIDE}).`,
  ].join('\n');

/** 고른 모양에서 data 를 뺀다. 화면은 data 를 data: 범위로 따로 받는다(6.3절). */
function bare<T extends Shape>(s: T): T {
  if (s.kind !== 'mask') return s;
  const { data: _data, ...rest } = s as Extract<Shape, { kind: 'mask' }>;
  return rest as T;
}

/**
 * 화면이 받는 데이터(6.3절의 ScreenJson). 범위와 상관없이 그림 전체이고, 그림 파일과 고른 모양의 data 는 넣지 않는다. 그림 파일의 file 은
 * 작업의 파일 id 이고 화면은 readFile 로 픽셀을 받는다. base64 모양이면 null 이고 data: 범위로 받는다(13.4절).
 */
export function screenData(m: Model) {
  return {
    version: VERSION,
    canvas: m.canvas ? { id: m.canvas.id, width: m.canvas.c.width, height: m.canvas.c.height, source: m.canvas.c.source } : null,
    images: m.images.map((x) => ({ id: x.id, name: x.c.name, width: x.c.width, height: x.c.height, bytes: x.c.bytes, mime: x.c.mime, file: x.c.file ?? null, ...(isOldImage(x.c) ? { old: true } : {}) })),
    pieces: m.pieces.map((n) => ({
      id: n.id,
      name: n.c.name,
      image: n.c.image,
      hidden: n.c.hidden,
      place: n.c.place,
      matrix: roundMat(n.matrix),
      clip: n.c.clip.map(bare),
      holes: n.c.holes.map(bare),
      adjust: n.c.adjust,
      from: n.c.from,
      inner: n.inner ? roundRect(n.inner) : null,
      box: n.box ? roundRect(n.box) : null,
    })),
    regions: m.regions.map((r) => ({ id: r.id, name: r.c.name, note: r.c.note, auto: r.c.auto, shape: bare(r.c.shape), box: roundRect(r.box) })),
    samples: SAMPLES.map((x) => ({ id: x.id, title: x.title })),
    limits: { imageBytes: MAX_IMAGE_BYTES, side: MAX_SIDE, maskChars: MAX_MASK_CHARS, pieces: MAX_PIECES, regions: MAX_REGIONS, clip: MAX_CLIP, holes: MAX_HOLES, points: MAX_POINTS },
  };
}
export type ScreenData = ReturnType<typeof screenData>;

/** 그림 파일 id 와 고른 모양의 이름마다 base64 글. 파일 모양의 그림 파일은 들지 않는다(바이트는 코어가 지닌다). */
function dataIndex(s: S): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of all(s, 'image')) {
    const c = r.content as ImageContent;
    if (typeof c.data === 'string') out.set(r.id, c.data);
  }
  for (const r of [...all(s, 'piece'), ...all(s, 'region')]) for (const k of masksOf(r)) if (!out.has(k.key)) out.set(k.key, k.data as string);
  return out;
}

/** 파일 모양의 그림 파일 id 에서 작업의 파일 id 로. */
function fileIndex(s: S): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of all(s, 'image')) {
    const c = r.content as ImageContent;
    if (isFileImage(c)) out.set(r.id, c.file);
  }
  return out;
}

/** data: 범위. 화면이 base64 모양의 그림 파일과 고른 모양의 data 를 이름으로 받는다(6.3절). 파일 모양의 그림 파일은 readFile 로 받는다. */
function dataRead(s: S, ids: string[]): ProjectResult {
  const bad = ids.filter((x) => typeof x !== 'string' || !x.startsWith(DATA_SCOPE));
  if (bad.length) throw new Reject('INVALID_INPUT', `A data: scope cannot be read together with other scopes (${bad.join(', ')})`);
  const index = dataIndex(s);
  const files = fileIndex(s);
  const names = ids.map((x) => x.slice(DATA_SCOPE.length));
  const onFile = names.filter((x) => files.has(x));
  if (onFile.length) throw new Reject('INVALID_INPUT', `${onFile.map((x) => `${x} is the work file ${files.get(x)}`).join(', ')}. The data: scope gives only base64 pictures and selection shapes. Read a work file with readFile`);
  const missing = names.filter((x) => !index.has(x));
  if (missing.length) throw new Reject('TARGET_NOT_FOUND', `There is no picture data for ${missing.join(', ')}. A name is an image file id or a selection shape name (starting with mk)`);
  const data: Record<string, string> = {};
  for (const x of names) data[x] = index.get(x)!;
  return {
    text: `Gave the screen the picture data of ${many(names.length, 'item')} (${names.join(', ')}). This scope is for the screen. The AI sees the picture with read_image.`,
    json: { data },
    scopeLabel: `Read ${ids.join(', ')}`,
    records: [],
  };
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids && ids.some((x) => typeof x === 'string' && x.startsWith(DATA_SCOPE))) return dataRead(s, ids);
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const m = buildModel(s);
  const read = readScope(m, ids, (id) => (starred.has(id) ? ' *' : ''));
  return {
    text: m.canvas ? read.text : noCanvasText(),
    scopeLabel: read.scopeLabel,
    json: screenData(m),
    ...(ids && ids.length ? { records: read.records } : {}),
  };
}

// --- 선택 설명(7.2절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. 위치는 모두 그림판 픽셀이다.
 * - pieces: [조각 고르기] 로 누른 조각들. labels 는 그때의 이름이고 지워진 조각이 무엇이었는지 적는 데 쓴다.
 * - area: 고른 곳. 모양 그대로면 where 에 모양이, 픽셀로 고른 것을 보냈으면 region 에 자동 영역 id 가 있다.
 *   고르기만 하고 보내지 않은 픽셀 모양은 unsaved 가 참이고 where 와 region 이 null 이다.
 *   box, pixels, colors, under 는 화면이 픽셀에서 잰 값이다.
 * - point: 한 번 누른 점과 그곳의 색, 그곳에 보이는 맨 위 조각.
 * rev 는 화면이 그린 기준 revision 이다(없어도 된다).
 * Any kind can carry marks, the marks the person drew with the mark pen (marks.ts). kind 'marks' is marks alone, with
 * nothing else selected.
 */
export type PngSelection = (
  | { format: typeof SELECTION_FORMAT; rev?: string; kind: 'pieces'; pieces: string[]; labels?: string[] }
  | {
      format: typeof SELECTION_FORMAT;
      rev?: string;
      kind: 'area';
      where?: unknown;
      region?: string | null;
      unsaved?: boolean;
      how?: 'rect' | 'ellipse' | 'lasso' | 'wand' | 'mixed';
      wand?: { x: number; y: number; tolerance: number; contiguous: boolean };
      box: [number, number, number, number];
      pixels?: number;
      colors?: Array<{ color: string; share: number }>;
      under?: string[];
    }
  | { format: typeof SELECTION_FORMAT; rev?: string; kind: 'point'; x: number; y: number; color?: string | null; piece?: string | null }
  | { format: typeof SELECTION_FORMAT; rev?: string; kind: 'marks' }
) & { marks?: Mark[] };

const HOW_WORD: Record<string, string> = { rect: 'with a rectangle', ellipse: 'with an ellipse', lasso: 'with a freehand outline', wand: 'by similar colors', mixed: 'by adding and subtracting with several tools' };
const finiteNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const idList = (v: unknown, max = 2000) => v === undefined || (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string'));

export function selectionProblem(v: unknown): string | null {
  const x = v as Record<string, unknown>;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The selection format is not ${SELECTION_FORMAT}`;
  if (x.rev !== undefined && typeof x.rev !== 'string') return 'rev of a selection must be text';
  if (x.marks !== undefined) {
    const bad = marksProblem(x.marks);
    if (bad) return bad;
  }
  if (x.kind === 'marks') return x.marks === undefined ? 'A marks selection needs marks' : null;
  if (x.kind === 'pieces') {
    if (!Array.isArray(x.pieces) || x.pieces.length === 0 || !idList(x.pieces) || x.pieces.some((id) => id === '')) return 'A pieces selection needs pieces (a list of piece ids)';
    return idList(x.labels) ? null : 'labels of a pieces selection must be a list of text';
  }
  if (x.kind === 'area') {
    const b = x.box;
    if (!Array.isArray(b) || b.length !== 4 || !b.every(finiteNum) || (b[2] as number) < 0 || (b[3] as number) < 0) return 'An area selection needs box [x, y, w, h]';
    if (x.region !== undefined && x.region !== null && typeof x.region !== 'string') return 'region of an area selection is a region id or null';
    if (x.pixels !== undefined && !finiteNum(x.pixels)) return 'pixels of an area selection must be a number';
    if (x.colors !== undefined && !(Array.isArray(x.colors) && x.colors.length <= 20 && x.colors.every((c) => c && typeof c === 'object' && typeof c.color === 'string' && finiteNum(c.share)))) return 'colors of an area selection is a list of { color, share }';
    if (!idList(x.under)) return 'under of an area selection is a list of piece ids';
    if (x.how !== undefined && !(typeof x.how === 'string' && x.how in HOW_WORD)) return `how of an area selection is one of ${Object.keys(HOW_WORD).join(', ')}`;
    return null;
  }
  if (x.kind === 'point') {
    if (!finiteNum(x.x) || !finiteNum(x.y)) return 'A point selection needs x, y';
    if (x.piece !== undefined && x.piece !== null && typeof x.piece !== 'string') return 'piece of a point selection is a piece id or null';
    return null;
  }
  return 'kind of a selection is one of pieces, area, point, marks';
}

const MAX_SELECTION_LINES = 60;
const percent = (v: number) => `${fmt(r3(v * 100))}%`;

type Described = { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT' | 'INVALID_STATE'; summary: string };

/** The selection as text, with the marks the person drew (if any) written after what was selected. */
function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): Described {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as PngSelection;
  if (sel.kind !== 'marks') {
    const r = describePicked(s, input);
    if ('error' in r || !sel.marks) return r;
    const k = markLines(buildModel(s), sel.marks);
    return { text: [r.text, ...k.lines].join('\n'), targets: [...new Set([...r.targets, ...k.targets])], gone: [...new Set([...r.gone, ...k.gone])] };
  }
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE', summary: 'There is no canvas, so the selection cannot be described' };
  const cv = m.canvas.c;
  const now = sel.rev && typeof input.current === 'string' && input.current !== sel.rev ? ` Things have changed since then (now ${input.current}).` : '';
  const k = markLines(m, sel.marks!);
  const head = `${sel.rev ? `Selected at ${sel.rev}.${now} ` : ''}The person selected nothing in the picture and only drew marks (canvas ${cv.width}×${cv.height}).`;
  return { text: [head, ...k.lines].join('\n'), targets: k.targets, gone: k.gone };
}

function describePicked(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): Described {
  const sel = input.selection as Exclude<PngSelection, { kind: 'marks' }>;
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE', summary: 'There is no canvas, so the selection cannot be described' };
  const cv = m.canvas.c;
  const targets: string[] = [];
  const gone: string[] = [];
  const add = (id: string) => {
    if (!targets.includes(id)) targets.push(id);
  };
  const lost = (id: string) => {
    if (!gone.includes(id)) gone.push(id);
  };
  const lines: string[] = [];
  const now = sel.rev && typeof input.current === 'string' && input.current !== sel.rev ? ` Things have changed since then (now ${input.current}). The values of pieces and regions are the current ones.` : '';
  lines.push(`${sel.rev ? `Selected at ${sel.rev}.${now} ` : ''}Positions are canvas pixels (canvas ${cv.width}×${cv.height}).`);

  if (sel.kind === 'pieces') {
    const ids = [...new Set(sel.pieces)];
    lines.push(`The person clicked ${many(ids.length, 'piece')} (in the order selected):`);
    ids.forEach((id, i) => {
      const n = m.byId.get(id);
      if (n) {
        add(id);
        if (i < MAX_SELECTION_LINES) lines.push(`- ${pieceLine(n)}`);
      } else {
        lost(id);
        if (i < MAX_SELECTION_LINES) lines.push(`- (${id}) ${sel.labels?.[sel.pieces.indexOf(id)] ? `"${sel.labels[sel.pieces.indexOf(id)]}"` : 'name unknown'} (now removed)`);
      }
    });
    if (ids.length > MAX_SELECTION_LINES) lines.push(`- and ${ids.length - MAX_SELECTION_LINES} more. Read them by piece id`);
    lines.push(targets.length ? `When the person says "this" or "these", send operations only to ${targets.length === 1 ? 'this piece' : `these ${targets.length} pieces`} (give the id in piece).` : 'None of the pieces selected exist now.');
    return { text: lines.join('\n'), targets, gone };
  }

  if (sel.kind === 'point') {
    lines.push(`Selected point: (${fmt(sel.x)}, ${fmt(sel.y)}). Color there: ${sel.color ?? 'transparent (no visible pixel)'}. Deepest section containing the point: ${deepestPieceAt(m.grid, sel.x, sel.y) ?? 'none (outside the canvas)'}`);
    if (sel.piece) {
      const n = m.byId.get(sel.piece);
      if (n) {
        add(n.id);
        lines.push(`Top visible piece there: ${pieceLine(n)}`);
      } else {
        lost(sel.piece);
        lines.push(`The top piece that was visible there, ${sel.piece}, has been removed.`);
      }
    } else lines.push('No piece is visible there (empty area).');
    const inside = m.regions.filter((r) => sel.x >= r.box.x && sel.x <= r.box.x + r.box.w && sel.y >= r.box.y && sel.y <= r.box.y + r.box.h);
    if (inside.length) lines.push(`Regions containing the point (by bounding rectangle): ${inside.map(regionLabel).join(', ')}`);
    return { text: lines.join('\n'), targets, gone };
  }

  // 곳
  const [bx, by, bw, bh] = sel.box;
  const box: Rect = { x: bx, y: by, w: bw, h: bh };
  const how = sel.how ? HOW_WORD[sel.how] : null;
  const pixels = sel.pixels !== undefined ? `, ${many(Math.round(sel.pixels), 'selected pixel')}` : '';
  lines.push(`Selected area${how ? ` (selected ${how})` : ''}: bounding rectangle ${boxText(box)}, ${percent((bw * bh) / (cv.width * cv.height))} of the canvas${pixels}.`);
  if (sel.how === 'wand' && sel.wand && typeof sel.wand === 'object') {
    const wd = sel.wand;
    lines.push(`Similar colors: clicked at (${fmt(Number(wd.x))}, ${fmt(Number(wd.y))}), tolerance ${fmt(Number(wd.tolerance))}, ${wd.contiguous ? 'connected area only' : 'across the whole picture'}.`);
  }
  if (sel.colors?.length) lines.push(`Main colors (most first): ${sel.colors.slice(0, 5).map((c) => `${c.color} ${percent(c.share)}`).join(', ')}`);
  const under = [...new Set(sel.under ?? [])];
  if (under.length) {
    const words = under.map((id) => {
      const n = m.byId.get(id);
      if (n) {
        add(id);
        return pieceLabel(n);
      }
      lost(id);
      return `(${id}) (now removed)`;
    });
    lines.push(`Pieces actually visible in the selected area (checked by pixels on the screen, top to bottom): ${words.join(', ')}`);
  } else {
    const over = visibleOver(m, box);
    lines.push(over.length ? `Visible pieces overlapping it (by estimated covered area, top to bottom): ${over.map(pieceLabel).join(', ')}` : 'No visible piece overlaps it (empty area).');
    for (const n of over) add(n.id);
  }
  const named = m.regions.filter((r) => r.id !== sel.region && r.c.name && overlaps(r.box, box));
  if (named.length) lines.push(`Named regions overlapping it: ${named.map(regionLabel).join(', ')}`);
  const quad = quadOfBox(m, box);
  lines.push(quad ? `Smallest section that holds all of this area: ${quad}` : 'This area goes outside the canvas, so no section holds all of it.');
  const rect = `{ "rect": [${[bx, by, bw, bh].map((v) => fmt(v)).join(', ')}] }`;
  if (sel.region) {
    if (m.regions.some((r) => r.id === sel.region)) {
      targets.unshift(sel.region);
      lines.push(`This shape is saved in region ${sel.region}. Give "${sel.region}" as where to lift (piece.lift) or erase (piece.erase) exactly this shape.`);
    } else {
      lost(sel.region);
      lines.push(`Region ${sel.region}, which saved this shape, has been removed. To edit exactly this shape, ask the person to select it and send it again. You can also edit an estimate using the bounding rectangle (where: ${rect}).`);
    }
  } else if (sel.where !== undefined && sel.where !== null && !sel.unsaved) {
    lines.push(`Write ${JSON.stringify(sel.where)} as where, as it is, to lift or erase this area.`);
  } else {
    lines.push(`This shape is not saved yet. To edit exactly this shape, the person has to send the selection to you from the screen. You can also edit an estimate using the bounding rectangle (where: ${rect}).`);
  }
  if (targets.length > 1) lines.push('If several pieces overlap, give the id of the piece to lift from in the from field of piece.lift.');
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(6.4절) ---

function sceneOf(m: Model): Scene {
  return {
    width: m.canvas!.c.width,
    height: m.canvas!.c.height,
    images: m.images.map((x) => ({ id: x.id, width: x.c.width, height: x.c.height })),
    pieces: m.pieces.map((n) => ({ id: n.id, image: n.c.image, hidden: n.c.hidden, matrix: roundMat(n.matrix), clip: n.c.clip, holes: n.c.holes, adjust: n.c.adjust })),
  };
}

/** 코어가 그릴 수 없는 파일을 가리키는 그림의 자리. 같은 그림 안에 없는 #id 라 그리는 프로그램이 건너뛴다(코어의 것과 같은 이름이다). */
const MISSING_HREF = '#aic-missing-file';

/** 코어가 건넨 사실로 보아 그릴 수 있는 파일인가. 사실이 없으면 코어가 정한다(없는 파일이면 코어가 빠진 자료로 거절한다). */
const drawable = (f: WorkFileFacts | undefined) => !f || (f.kind === 'image' && isImageMime(mimeOf(f.mediaType)));

/**
 * 그리기 코드에 줄 href(13.4절). base64 그림 파일과 고른 모양은 data: 주소, 파일 모양의 그림 파일은 asset:<그림 파일 id> 다. 코어가 그릴 때
 * asset: 자리에 그 작업의 파일을 넣는다. 그리기 코드가 묻는 이름이 그리는 조각이 쓰는 것이므로, 물은 파일 그림만 assets 로 낸다.
 * 사실이 그림이 아니거나 그리지 못하는 형식이면 그 조각을 빈 곳으로 둔다.
 */
function hrefsOf(s: S) {
  const index = dataIndex(s);
  const files = fileIndex(s);
  const used = new Set<string>();
  const dataOf = (name: string) => {
    const file = files.get(name);
    if (file !== undefined) {
      if (!drawable(s.files?.[file])) return MISSING_HREF;
      used.add(name);
      return `asset:${name}`;
    }
    const b = index.get(name);
    return b === undefined ? '' : `data:image/png;base64,${b}`;
  };
  const assets = () => [...used].sort((a, b) => byIdNumber({ id: a }, { id: b })).map((key) => ({ key, file: files.get(key)! }));
  return { dataOf, assets };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `The only output of ${TITLE} is svg (it does not make ${String(req?.format)}). The core draws this svg to make the PNG file` };
  const m = buildModel(s);
  if (!m.canvas) return { error: 'INVALID_STATE' as const, summary: 'There is no canvas. Start with canvas.start first' };
  const first = m.images[0];
  const name = (first && baseName(first.c.name)) || 'picture';
  const basis = { canvas: m.canvas.id, revision: req?.revision ?? null, pieces: m.pieces.length, shown: m.pieces.filter((n) => !n.c.hidden).length };
  const { dataOf, assets } = hrefsOf(s);
  const withAssets = () => {
    const list = assets();
    return list.length ? { assets: list } : {};
  };
  // 보기 조건(view)이 있으면 그 부분만 낸다(AI 의 read_image). 틀린 조건은 거절하고 전체 그림으로 대신하지 않는다
  if (req?.view !== undefined && req.view !== null) {
    return run(() => {
      const part = viewSvg(m, sceneOf(m), dataOf, req.view);
      return { ok: true as const, mediaType: OUTPUT_MEDIA_TYPE, fileName: `${name}-part.svg`, content: part.svg, basis: { ...basis, view: part.label, rect: part.rect }, ...withAssets() };
    });
  }
  const content = pdSvg(sceneOf(m), dataOf);
  return { ok: true as const, mediaType: OUTPUT_MEDIA_TYPE, fileName: `${name}.svg`, content, basis, ...withAssets() };
}

// --- 안내 ---

const AI_GUIDE = [
  'On this screen you and the person edit one picture together and save it as PNG. There is one canvas (cv and a number) with image files (im and a number), and pieces (pc and a number) that each show an image file are drawn stacked from bottom to top. The original pixels never change. Each piece only records its visible areas, erased areas, placement and color adjustment. An area saved with a name is a region (rg and a number).',
  'How to read this screen. For what is on it, read read_concept. It is short text and costs little: the canvas size, the ids and names of pieces and regions, and the area each piece covers (an estimate that includes transparent pixels). Pictures do not show ids, so take ids only from read_concept. For how it looks, read read_image. You cannot read pixels as text, so the picture is the only way to see them. A picture costs input in proportion to its size, so get only what you need. There is no read_content for this screen.',
  'When to read what. When you first open the work, read read_concept once and the whole picture once with read_image at the default size. To look closely at one place, do not get the whole picture larger: give view for that section or piece. After an operation that changes pixels (piece.lift, piece.erase, piece.unerase, piece.place, piece.adjust, piece.order, piece.add, canvas.crop), look at only the changed part with view, and when you finish the request, look at the whole picture once at the default size. After an operation whose result you know in advance (piece.set to rename or hide, region.add, region.set, region.remove, notes), do not get the picture again. Check it with the summary of the response or with read_concept. When the person sends a selection, read read_selection, then see it with { "region": "rg1", "mark": true }.',
  'Views of read_image. See the overall shape without view (section q), and go down to lower sections for detail, as in { "piece": "q.2.3" }. A section always comes as one picture of the same size, so even a large picture shows detail once you go down enough levels. See one piece with { "piece": "pc2", "alone": true }, and a region with { "region": "rg1" }.',
  'Picture files are PNG, JPEG, GIF or WebP. The person adds them on the screen by choosing, dropping or pasting. If you made or have a picture file on this computer, add it with the add_file tool (an absolute path), then call piece.add with image { "file": its id }, or canvas.start when there is no canvas. The screen sends image as { file, width, height, mime } in the same way. Never put a picture in as base64 text: it is rejected. The core cannot draw WebP, so for a WebP file ask the person to drop it onto the screen, which turns it into PNG. If there is no add_file tool, save the file and ask the person to drop it onto the screen. If there is no picture, ask the person to add one, or start the built-in sample or an empty canvas with canvas.start.',
  'Use canvas.clear only when the person asks to start over. It removes the whole picture.',
  'Read what the person selected on the screen with read_selection. When the person says "this" or "the selected area", call read_selection first. When the person sends an area selected by pixels, it arrives saved as an automatic region, so give that region id as where to lift or erase exactly that shape. A selected area that was not sent can be estimated with its bounding rectangle, but if it must be exact, ask the person to send it to you from the screen.',
  'Marks: the person can draw marks over the screen with the mark pen (a color, a freehand line or straight lines, open or closed) and send them with a selection or alone. read_selection shows them as Mark 1, Mark 2 and so on, with their color, points, bounding rectangle and the pieces and regions under them. A mark is the person\'s explanation, not part of the picture. It is not in the work, not in read_image and not in the saved PNG, and no operation makes or removes it. Mark positions are canvas pixels, like every other position here. When the person says "mark 1" or "the red line", find that mark and do what they ask with the existing operations: for example where { "rect": [x, y, w, h] } from its bounding rectangle, { "polygon": points } from a closed mark, or the pieces under it.',
  'To move, rotate or recolor one object on its own, first lift it into a piece with piece.lift. For areas that must be selected precisely by color (fur, hair, objects with complex edges), ask the person to select them by similar colors on the screen and send them to you. The areas you give are estimates made with rectangles, ellipses and polygons, so check with read_image after lifting.',
  'To change the color of only one area, lift a copy of that area with cut: false and send piece.adjust to the new piece. If you cut it out (cut: true), a gap may show at the edges. The empty area left by lifting stays transparent and cannot be painted in.',
  'Give areas (where) in canvas positions: a region id ("rg3"), { "rect": [x, y, w, h] }, { "ellipse": [cx, cy, rx, ry] }, { "polygon": [[x, y], ...] }. Even if a piece is moved or rotated, give the position where it is seen on the canvas now. { "mask": ... } is only for the screen, to send a shape selected by pixels. x grows to the right and y grows downward, and rotation is in degrees clockwise.',
  'The values of piece.place and piece.adjust are set as given, not added. If you do not give a pivot (pivot), the first rotation or scaling sets it to the center of the area the piece covers.',
  'Give a piece id or region id as the scope of read_concept to read it in detail, including its shape. Give a section id (q, q.2.3) to read only the pieces and regions that overlap that section. Sections are rectangles made by splitting the canvas into four, again and again (q.1 top left, q.2 top right, q.3 bottom left, q.4 bottom right). The scope data:<name> is for the screen to receive picture data, so do not use it.',
].join(' ');

const WHERE_INPUT = 'The area. One of a region id ("rg3"), { "rect": [x, y, w, h] }, { "ellipse": [cx, cy, rx, ry] }, { "polygon": [[x, y], ...] }. In canvas positions';
const IMAGE_INPUT =
  '{ "file": work file id, "width", "height", "mime" } for a PNG, JPEG or GIF picture file added with add_file or on the screen. width, height and mime come from add_file or the screen, and can be left out when the core gives the file facts. Base64 text is not accepted';

const DESCRIPTION: Description & { views: ViewItem[] } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  aiGuide: AI_GUIDE,
  views: VIEWS,
  markGuide: "Names and notes are plain text in the person's language. Do not put marks inside the text. For pieces and regions made earlier in the same request, give a $name with \"as\" and point to it from the input of other operations (piece, from, where, above, below, region).",
  operations: [
    {
      op: 'canvas.start',
      input: {
        sample: `Built-in sample id (${SAMPLES.map((x) => x.id).join(', ')})`,
        width: `Width of an empty canvas (whole number 1~${MAX_SIDE}). Give it together with height`,
        height: `Height of an empty canvas (whole number 1~${MAX_SIDE})`,
        image: IMAGE_INPUT,
        reason: 'Why you start with this picture. Can be left out',
      },
      summary: 'Creates the canvas. Do this only once. Give one of sample, image, or width and height. Starting from an image file makes a canvas of that size and a first piece that shows the whole picture',
      example: [{ op: 'canvas.start', input: { sample: 'apple', reason: 'to try lifting and color adjustment' } }],
    },
    {
      op: 'canvas.clear',
      input: { reason: 'Why you start over. Can be left out' },
      summary: 'Removes the canvas and every image file, piece and region, so a new picture can be started with canvas.start. Use it only when the person asks to start over',
    },
    {
      op: 'canvas.crop',
      input: { where: `${WHERE_INPUT}. Crops to the whole-pixel rectangle around that area`, 'x, y, width, height': 'Give the rectangle to crop as numbers, instead of where' },
      summary: 'Crops the canvas. The positions of pieces and regions shift by the same amount, so the picture looks the same except for the cropped part. The canvas can also be made larger than before',
      example: [{ op: 'canvas.crop', input: { where: { rect: [6, 4, 52, 56] } } }],
    },
    {
      op: 'piece.add',
      input: { image: IMAGE_INPUT, name: 'Piece name. If left out, the file name', move: 'Where to put it [x, y] (top left of the image file). If left out, the center of the canvas' },
      summary: 'Adds another picture file as a new piece on top. The screen sends this when the person adds a picture, and you send it after add_file',
      example: [{ op: 'piece.add', input: { image: { file: 'file-3', width: 1254, height: 1254, mime: 'image/png' }, name: 'otter' } }],
    },
    {
      op: 'piece.lift',
      input: {
        where: WHERE_INPUT,
        from: 'Id of the piece to lift from. If left out, used only when exactly one visible piece overlaps the area',
        cut: 'If true (the default), erases that area from the original piece (cut out). If false, leaves the original piece as it is (copy)',
        name: 'Name of the new piece. Can be left out',
      },
      summary: 'Lifts the area out of a piece into a new piece. The new piece sits right above the original piece with the same image file, placement and color adjustment',
      example: [
        { op: 'piece.lift', as: '$leaf', input: { where: { ellipse: [41, 15, 11, 7] }, name: 'leaf' } },
        { op: 'piece.place', input: { piece: '$leaf', rotate: -20 } },
      ],
    },
    {
      op: 'piece.erase',
      input: { where: WHERE_INPUT, piece: 'Id of the piece to erase from. If left out, erases from every visible piece that overlaps the area' },
      summary: 'Erases the area to transparent',
      example: [{ op: 'piece.erase', input: { where: { rect: [28, 6, 8, 6] } } }],
    },
    { op: 'piece.unerase', input: { piece: 'Piece id' }, summary: 'Restores all erased areas of the piece' },
    {
      op: 'piece.place',
      input: { piece: 'Piece id', move: 'Move [x, y]', rotate: 'Rotation (degrees, clockwise, -360~360)', scale: 'Scale. One number or [horizontal, vertical]. A negative number flips', pivot: 'Pivot [x, y] (a position inside the piece). If left out, the one already set, or the first time, the center of the area the piece covers. null sets it to the center again' },
      summary: 'Sets the placement. Only the given fields change, and the values are set as given, not added',
      example: [{ op: 'piece.place', input: { piece: 'pc2', move: [6, -4], rotate: 15 } }],
    },
    {
      op: 'piece.adjust',
      input: {
        piece: 'Piece id',
        hue: 'Degrees to turn the hue (-180~180, 0 keeps it)',
        saturate: 'Saturation (0~2, 1 keeps it, 0 is gray)',
        brightness: 'Brightness (0~2, 1 keeps it)',
        tint: 'Tints with one color, as { color: "#rrggbb", amount: 0~1 }. null removes the tint',
        opacity: 'Opacity (0~1)',
      },
      summary: 'Sets the color adjustment of the whole piece. Only the given fields change, and the values are set as given. To change only one area, lift it with cut: false and change that piece',
      example: [
        { op: 'piece.lift', as: '$body', input: { where: { ellipse: [32, 39, 24, 18] }, cut: false, name: 'body' } },
        { op: 'piece.adjust', input: { piece: '$body', hue: 100 } },
      ],
    },
    { op: 'piece.set', input: { piece: 'Piece id', name: 'New name', hidden: 'true hides it and false shows it' }, summary: 'Names or hides a piece', example: [{ op: 'piece.set', input: { piece: 'pc2', name: 'leaf' } }] },
    {
      op: 'piece.order',
      input: { piece: 'Piece id', above: 'Right above this piece', below: 'Right below this piece', to: '"top" (the top) or "bottom" (the bottom)' },
      summary: 'Changes the stacking order. Give one of above, below, to',
      example: [{ op: 'piece.order', input: { piece: 'pc2', to: 'top' } }],
    },
    { op: 'piece.remove', input: { piece: 'Piece id' }, summary: 'Removes the piece. If no other piece uses its image file, the image file is removed too' },
    {
      op: 'image.toFile',
      input: { image: 'Image file id (im and a number) kept as base64 text in an older work', file: 'Work file id holding the same PNG bytes' },
      summary: 'Stores an old base64 image file as a work file. The picture does not change. The screen sends this when the person presses [Store as files]',
    },
    {
      op: 'region.add',
      input: { where: WHERE_INPUT, name: 'Name. Required', note: 'Note. Can be left out', auto: 'true only when the screen saves a selected area to send it. Up to five automatic regions are kept' },
      summary: 'Saves an area with a name. The picture does not change. In later conversations too, give the region id as where to point to the same area',
      example: [{ op: 'region.add', input: { where: { rect: [26, 4, 26, 20] }, name: 'stem and leaf' } }],
    },
    { op: 'region.set', input: { region: 'Region id', name: 'New name. Giving one makes it no longer an automatic region', note: 'Note' }, summary: 'Changes the name or note of a region' },
    { op: 'region.remove', input: { region: 'Region id' }, summary: 'Removes the region' },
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

export interface PngLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

const logic: PngLogic = {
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
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: `${TITLE} does not make an output for the AI to rewrite. The picture becomes SVG through renderOutput, and the core saves it as PNG` }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    const name = (r.content as { name?: string }).name;
    if (r.type === 'piece') return { found: true, label: `piece ${r.id}${name ? ` "${name}"` : ''}` };
    if (r.type === 'region') return { found: true, label: `region ${r.id}${name ? ` "${name}"` : ''}` };
    if (r.type === 'image') return { found: true, label: `image file ${r.id}${name ? ` "${name}"` : ''}` };
    if (r.type === 'canvas') return { found: true, label: `canvas ${r.id}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;

export type { Model, PieceNode };
