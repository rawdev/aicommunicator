// 마인드맵의 논리(docs/ko/plugins/mindmap.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 가운데 주제 하나에서 가지를 양쪽으로 펼친다. 노드의 모양(parent, order, title)과 노드 조작의 입력은 트리(aic.tree)와 같고,
// 마인드맵에만 있는 것은 첫 단계 가지의 쪽(side), 가지 색(color), 아무 두 노드를 잇는 이름 붙은 연결선(link)이다.
// 스티커도 트리와 같다. 본체는 코어의 메모이고(999 2.1절), 스티커를 붙이는 요청은 있는 메모를 가리키거나 새 메모를 같은 요청에서 만든다.
// 노드의 위치는 저장하지 않는다. 배치는 layout.js 가 parent, 차례, side 만으로 계산하고 화면과 SVG 파일이 같은 계산을 쓴다.
// SDK 의 PluginLogic 밖에서 코어가 있으면 부르는 함수 둘(032 30절):
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.mindmap/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 지금 그림 전체를 SVG 파일이나 혼자 열리는 HTML 파일로 만든다.
import {
  boundAfterOrder,
  orderBetween,
  sortKey,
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
import {
  SEQUENCE_GUIDE,
  animatedSvg,
  checkSequence,
  sequenceFromRecording,
  sequenceTimeline,
  type CheckedSequence,
  type CheckedViewTarget,
  type Recording,
  type SequenceBox,
  type SequenceWorld,
} from '@aic/plugin-sdk/sequence';
import { MM_COLORS, MM_SEQ_SIZE, layoutMap, mmSequenceParts, type MapLayout } from './layout.js';
import { mmSvgFile, mmViewerHtml, mmViewerPart } from './viewer.js';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './viewer-source.js';

const PACKAGE_ID = 'aic.mindmap';
const VERSION = '0.7.0';
export const SELECTION_FORMAT = 'aic.mindmap/selection-1';
const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';
const HTML_MEDIA_TYPE = 'text/html; charset=utf-8';
const MAX_TITLE = 200;
const MAX_LABEL = 100;
const MEMO_ID = /^memo\d+$/;
const MAX_NAME = 80;
const MAX_SEQUENCES = 30;
const MAX_RECORDINGS = 20;
/** 녹화 하나에 담는 사건의 수. 화면은 끌기와 휠을 한 번의 보는 곳 바꾸기로 줄여 적는다. */
const MAX_RECORDING_EVENTS = 2000;
const MIN_SIDE = 160;
const MAX_SIDE = 3840;

export type Side = 'left' | 'right';
export interface NodeContent {
  parent: string | null;
  order: string;
  title: string;
  /** 가운데 바로 아래 가지만 가진다. 나머지는 null 이다. */
  side: Side | null;
  /** 정해 둔 색 이름. null 이면 위 가지의 색을 따른다. */
  color: string | null;
}
export interface LinkContent {
  from: string;
  to: string;
  label: string;
}
/** 스티커에는 글이 없다. 메모 id 로 코어에 물어 가져온다. node 는 붙은 노드다(트리와 같다). */
export interface StickerContent {
  memo: string;
  node: string;
}
/**
 * 재생 순서(@aic/plugin-sdk/sequence). 펴기, 접기, 보는 곳 옮기기를 정해 둔 차례대로 저절로 움직이는 그림 하나다.
 * play 는 검사를 거쳐 빠진 칸을 채운 모양이다. width 와 height 는 움직이는 SVG 의 크기(픽셀)다.
 */
export interface SequenceContent {
  name: string;
  width: number;
  height: number;
  play: CheckedSequence;
}
/** 사람이 화면에서 녹화한 것. AI 가 읽고 다듬어 재생 순서로 쓴다. */
export interface RecordingContent {
  name: string;
  recording: { start: { folded: string[]; view: CheckedViewTarget }; events: Recording['events'] };
}
/** 화면이 그리는 데이터. 배치는 화면이 layout.js 와 같은 글로 계산한다(접어 둔 곳은 화면만 안다). */
export interface ScreenData {
  root: string | null;
  nodes: Array<{ id: string } & NodeContent>;
  links: Array<{ id: string } & LinkContent>;
  stickers: Array<{ id: string } & StickerContent>;
  sequences: Array<{ id: string } & SequenceContent>;
  recordings: Array<{ id: string } & RecordingContent>;
  colors: string[];
}

class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

type S = StateSnapshot;
/**
 * 들이기의 상태(stepper)에 붙이는 표. 노드를 더할 때마다 모든 record 를 훑으면 1000 항목의 들이기가 실행기의 시간 한도(2초)에 닿았다.
 * - TYPED: all 이 낸 종류별 목록. stepper 가 record 를 바꿀 때 같은 차례(Object.values 의 차례)를 지키며 고친다.
 * - KIDS: 부모마다 아이 노드를 childrenOf 의 차례(keyOf)로 든 목록과 그중 왼쪽 가지의 수. stepper 가 노드를 바꿀 때마다 고친다.
 * 상태를 바꾸는 곳은 stepper 하나다. 표가 없는 상태(코어가 넘긴 것)에서는 이전처럼 훑는다.
 */
interface Kids {
  list: RecordValue[];
  keys: string[];
  left: number;
}
const TYPED = new WeakMap<S, Map<string, RecordValue[]>>();
const KIDS = new WeakMap<S, Map<string | null, Kids>>();
const all = (s: S, type: string): RecordValue[] => {
  const typed = TYPED.get(s);
  if (!typed) return Object.values(s.records).filter((r) => r.type === type);
  let list = typed.get(type);
  if (!list) typed.set(type, (list = Object.values(s.records).filter((r) => r.type === type)));
  // 부르는 쪽이 정렬해 바꾸므로 사본을 준다
  return list.slice();
};
const keyOf = (r: RecordValue) => sortKey((r.content as { order: string }).order, r.id);
/** KIDS 에 노드를 넣거나(1) 뺀다(-1). 키에 id 가 들어 있어 같은 키는 없으므로 정렬한 차례와 같다. */
function kidsPut(kids: Map<string | null, Kids>, r: RecordValue, sign: 1 | -1): void {
  const c = r.content as NodeContent;
  let e = kids.get(c.parent);
  if (!e) kids.set(c.parent, (e = { list: [], keys: [], left: 0 }));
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
  } else return;
  if (c.side === 'left') e.left += sign;
}
const byKey = (a: RecordValue, b: RecordValue): number => (keyOf(a) < keyOf(b) ? -1 : 1);
const byIdNumber = (a: RecordValue, b: RecordValue) => {
  const na = Number(a.id.replace(/\D/g, ''));
  const nb = Number(b.id.replace(/\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const node = (s: S, id: string) => s.records[id]?.content as NodeContent;
const link = (r: RecordValue) => r.content as LinkContent;
const sticker = (r: RecordValue) => r.content as StickerContent;
const SIDE_WORD: Record<Side, string> = { left: 'left', right: 'right' };
/** "1 node", "2 nodes" 처럼 수와 낱말을 적는다. */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function rootOf(s: S): RecordValue | undefined {
  return all(s, 'node').filter((r) => (r.content as NodeContent).parent === null).sort(byIdNumber)[0];
}
function childrenOf(s: S, parent: string): RecordValue[] {
  const kids = KIDS.get(s);
  if (kids) return kids.get(parent)?.list.slice() ?? [];
  // byKey 와 같은 차례다. 정렬 키는 노드마다 한 번만 만들고, 이미 차례대로면 정렬하지 않는다
  const keyed = all(s, 'node')
    .filter((r) => (r.content as NodeContent).parent === parent)
    .map((r) => [keyOf(r), r] as const);
  if (keyed.some((x, i) => i > 0 && keyed[i - 1][0] > x[0])) keyed.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return keyed.map((x) => x[1]);
}
const linksOf = (s: S) => all(s, 'link').sort(byIdNumber);
const stickersOf = (s: S, nodeId: string) => all(s, 'sticker').filter((r) => sticker(r).node === nodeId).sort(byIdNumber);
/** 지워진 노드에 붙어 남은 스티커. */
const orphanStickers = (s: S) => all(s, 'sticker').sort(byIdNumber).filter((x) => s.records[sticker(x).node]?.type !== 'node');

/** 자기와 그 아래 노드 전부. 순서는 위에서 아래로 읽는 차례다. */
function subtree(s: S, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (x: string) => {
    if (seen.has(x)) return;
    seen.add(x);
    out.push(x);
    for (const c of childrenOf(s, x)) walk(c.id);
  };
  walk(id);
  return out;
}

/** 가운데부터 바로 위 노드까지. 순환이 있으면 거기서 멈춘다. */
function ancestors(s: S, id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  let p = node(s, id)?.parent ?? null;
  while (p !== null && s.records[p]?.type === 'node' && !seen.has(p)) {
    out.unshift(p);
    seen.add(p);
    p = node(s, p).parent;
  }
  return out;
}

function need(s: S, id: unknown, type: string, what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `An id is required for ${what}`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id} (${what})`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not ${what}`);
  return r;
}

const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다.
function titleInput(input: Record<string, unknown>, ctx: CallContext): string {
  const v = input.title;
  if (typeof v !== 'string' || oneLine(v) === '') throw new Reject('INVALID_INPUT', 'The name (title) is empty');
  const t = oneLine(v);
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  if ([...t].length > MAX_TITLE) throw new Reject('INVALID_INPUT', `A name can be up to ${MAX_TITLE} characters. Attach a long explanation as a sticker`);
  return t;
}

function labelInput(input: Record<string, unknown>, ctx: CallContext): string {
  const v = input.label;
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'The name of a connecting line (label) must be text. Leave it out if there is no name');
  const t = oneLine(v);
  if (t !== '' && ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  if ([...t].length > MAX_LABEL) throw new Reject('INVALID_INPUT', `The name of a connecting line can be up to ${MAX_LABEL} characters`);
  return t;
}

/** 빼면 undefined(그대로), null 이면 색을 지운다(위 가지의 색을 따른다). */
function colorInput(input: Record<string, unknown>): string | null | undefined {
  const v = input.color;
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string' || !MM_COLORS.includes(v)) throw new Reject('INVALID_INPUT', `The color must be one of ${MM_COLORS.join(', ')}. Give null to remove the color`);
  return v;
}

function sideInput(input: Record<string, unknown>): Side | undefined {
  const v = input.side;
  if (v === undefined || v === null) return undefined;
  if (v !== 'left' && v !== 'right') throw new Reject('INVALID_INPUT', 'The side must be left or right');
  return v;
}

function afterInput(input: Record<string, unknown>): string | null | undefined {
  const v = input.after;
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'after must be the id of the sibling that comes before');
  return v;
}

/** 형제 사이에 들 순서 값. afterId 가 undefined 면 맨 뒤, null 이면 맨 앞이다(트리와 같다). */
function newOrder(sibs: RecordValue[], afterId: string | null | undefined, self?: string): string {
  const list = self === undefined ? sibs : sibs.filter((r) => r.id !== self);
  let leftIdx: number;
  if (afterId === undefined) leftIdx = list.length - 1;
  else if (afterId === null) leftIdx = -1;
  else {
    leftIdx = list.findIndex((r) => r.id === afterId);
    if (leftIdx < 0) throw new Reject('INVALID_INPUT', `${afterId} is not a sibling in the same place`);
  }
  const left = leftIdx >= 0 ? list[leftIdx] : undefined;
  const right = list[leftIdx + 1];
  const leftKey = left ? (left.id.startsWith('$') ? boundAfterOrder((left.content as { order: string }).order) : keyOf(left)) : undefined;
  const rightKey = right ? (right.id.startsWith('$') ? (right.content as { order: string }).order : keyOf(right)) : undefined;
  return orderBetween(leftKey, rightKey);
}

/** 쪽을 주지 않은 첫 단계 가지는 가지 수가 적은 쪽에 놓는다. 같으면 오른쪽이다. */
function autoSide(s: S, rootId: string, self?: string): Side {
  const table = KIDS.get(s);
  if (table) {
    // 표의 수에서 자기(옮기는 노드)를 뺀다
    const e = table.get(rootId);
    let total = e?.list.length ?? 0;
    let left = e?.left ?? 0;
    const me = self === undefined ? undefined : s.records[self];
    if (me?.type === 'node' && (me.content as NodeContent).parent === rootId) {
      total -= 1;
      if ((me.content as NodeContent).side === 'left') left -= 1;
    }
    return left < total - left ? 'left' : 'right';
  }
  // 수만 보므로 차례로 늘어놓지 않는다
  const kids = all(s, 'node').filter((r) => (r.content as NodeContent).parent === rootId && r.id !== self);
  const left = kids.filter((r) => (r.content as NodeContent).side === 'left').length;
  return left < kids.length - left ? 'left' : 'right';
}

const posRefs = (after: string | null | undefined) => (typeof after === 'string' ? { after } : undefined);
const label = (s: S, id: string) => (s.records[id]?.type === 'node' ? `(${id}) ${node(s, id).title}` : `(${id})`);

/** 부모 없이 가운데 주제를 만들 수 있는가. 가운데 주제는 인스턴스마다 하나다. */
function parentInput(s: S, v: unknown): string | null {
  if (v === undefined || v === null) {
    const root = rootOf(s);
    if (root) throw new Reject('INVALID_INPUT', `There is only one center topic. ${label(s, root.id)} already exists, so give a node id in parent`);
    return null;
  }
  return need(s, v, 'node', 'the parent node').id;
}

/**
 * 스티커의 메모. 메모함에 있는 메모의 id(memo3)나, 같은 요청에서 core.memo.add 로 만드는 메모의 임시 이름($이름)을 받는다(트리와 같다).
 * 플러그인은 코어 record 를 받지 않는다. 메모가 이 작업에 있고 지워지지 않았는지는 코어의 참조 검사가 보고,
 * 임시 이름이 메모를 가리켰는지는 validate 가 진짜 id 의 꼴로 본다.
 */
function memoInput(s: S, input: Record<string, unknown>, ctx: CallContext): string {
  const m = input.memo;
  if (typeof m !== 'string' || m === '') {
    throw new Reject('INVALID_INPUT', 'A sticker needs a memo. Give a memo id from the memo box (memo3) or the temporary name ($name) given with "as" to core.memo.add in the same request');
  }
  if (MEMO_ID.test(m)) return m;
  if (!m.startsWith('$') || !ctx.tempNames.includes(m)) {
    throw new Reject('INVALID_INPUT', `${m} is not a memo. Give a memo id from the memo box (memo3) or the temporary name given with "as" to core.memo.add in the same request`);
  }
  if (s.records[m]) throw new Reject('INVALID_INPUT', `${m} is a ${s.records[m].type} of this mind map. Give the temporary name of a memo`);
  return m;
}

/** 같은 메모를 같은 노드에 두 번 붙이지 않는다. 다른 노드에는 붙여도 된다. */
function noTwin(s: S, memo: string, target: string, self?: string): void {
  const twin = all(s, 'sticker').find((x) => x.id !== self && sticker(x).memo === memo && sticker(x).node === target);
  if (twin) throw new Reject('INVALID_INPUT', `Memo ${memo} is already attached to ${label(s, target)} as sticker ${twin.id}`);
}

// --- 재생 순서와 녹화 ---

const seqOf = (r: RecordValue) => r.content as SequenceContent;
const recOf = (r: RecordValue) => r.content as RecordingContent;
const mapInput = (s: S) => ({
  nodes: all(s, 'node').sort(byKey).map((r) => ({ id: r.id, ...(r.content as NodeContent) })),
  links: linksOf(s).map((r) => ({ id: r.id, ...link(r) })),
});
/** 지금 그림으로 만든 재생 순서의 world 와 draw. transparent 면 흰 배경 네모를 그리지 않는다. */
function partsOf(s: S, size?: { width: number; height: number }, transparent = false) {
  const m = mapInput(s);
  return mmSequenceParts(m.nodes, m.links, size, transparent);
}
const secs = (v: number) => `${Math.round(v * 100) / 100} s`;
const nameOfNode = (s: S, id: string) => (s.records[id]?.type === 'node' ? `${id} (${node(s, id).title})` : `${id} (no such node)`);
function targetText(s: S, t: CheckedViewTarget | undefined): string {
  if (t === undefined || t === 'all') return 'all';
  if ('box' in t) return `box x ${t.box.x}, y ${t.box.y}, w ${t.box.w}, h ${t.box.h}`;
  return `${t.with === 'node' ? 'node' : 'branch'} ${nameOfNode(s, t.node)}`;
}
const foldedText = (s: S, ids: string[]) => (ids.length ? ids.map((id) => nameOfNode(s, id)).join(', ') : 'nothing');

function nameInput(input: Record<string, unknown>, ctx: CallContext, fallback: string): string {
  const v = input.name;
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string' || oneLine(v) === '') throw new Reject('INVALID_INPUT', 'The name is empty. Give a short name or leave name out');
  const t = oneLine(v);
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  if ([...t].length > MAX_NAME) throw new Reject('INVALID_INPUT', `A name can be up to ${MAX_NAME} characters`);
  return t;
}
/** 다음 번호를 붙인 기본 이름. */
function nextName(s: S, type: string, word: string): string {
  const used = new Set(all(s, type).map((r) => (r.content as { name: string }).name));
  for (let i = all(s, type).length + 1; ; i += 1) if (!used.has(`${word} ${i}`)) return `${word} ${i}`;
}
function sideInputPx(input: Record<string, unknown>, key: 'width' | 'height', fallback: number): number {
  const v = input[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_SIDE || v > MAX_SIDE) throw new Reject('INVALID_INPUT', `${key} must be a whole number of pixels from ${MIN_SIDE} to ${MAX_SIDE}`);
  return v;
}
/** 검사한 재생 순서. 틀리면 공통 모듈의 영어 문장을 그대로 돌려준다. */
function checked(value: unknown): CheckedSequence {
  const r = checkSequence(value);
  if (!r.ok) throw new Reject('INVALID_INPUT', r.error);
  return r.sequence;
}
/** 길이와 건너뛰는 단계를 요약에 붙일 글. */
function playNote(s: S, c: SequenceContent): string {
  const { world } = partsOf(s, { width: c.width, height: c.height });
  const tl = sequenceTimeline(c.play, world);
  if (!tl.ok) throw new Reject('INVALID_INPUT', tl.error);
  const skipped = tl.skipped.map((k) => `${k.step === 'start' ? 'start' : `step ${k.step + 1}`} (${k.node})`);
  return `${count(c.play.steps.length, 'step')}, ${secs(tl.seconds)}${c.play.loop ? `, repeats after ${secs(c.play.hold)}` : ', plays once'}${skipped.length ? `. Skipped because the node does not exist: ${skipped.join(', ')}` : ''}`;
}
function recordingInput(input: Record<string, unknown>): RecordingContent['recording'] {
  if (!Array.isArray(input.events)) throw new Reject('INVALID_INPUT', 'A recording needs events, the list the screen wrote');
  if (input.events.length === 0) throw new Reject('INVALID_INPUT', 'The recording is empty. Nothing was unfolded, folded or moved');
  if (input.events.length > MAX_RECORDING_EVENTS) throw new Reject('INVALID_INPUT', `The recording has ${input.events.length} events; the limit is ${MAX_RECORDING_EVENTS}`);
  const raw = { start: input.start ?? {}, events: input.events };
  const made = sequenceFromRecording(raw);
  if (!made.ok) throw new Reject('INVALID_INPUT', made.error);
  const events = (input.events as Recording['events']).map((e) => (e.do === 'view' ? { at: e.at, do: e.do, box: { x: e.box.x, y: e.box.y, w: e.box.w, h: e.box.h } } : { at: e.at, do: e.do, node: e.node }));
  return { start: made.sequence.start, events };
}

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

const OPERATIONS: Record<string, Handler> = {
  'node.add': (s, input, id, ctx) => {
    const parent = parentInput(s, input.parent);
    const after = afterInput(input);
    const title = titleInput(input, ctx);
    const color = colorInput(input) ?? null;
    const wanted = sideInput(input);
    const first = parent !== null && node(s, parent).parent === null;
    if (wanted && !first) throw new Reject('INVALID_INPUT', 'Give side only to a branch directly under the center. Nodes below it follow the side of the branch above');
    const side = first ? (wanted ?? autoSide(s, parent)) : null;
    const content: NodeContent = { parent, order: parent === null ? orderBetween() : newOrder(childrenOf(s, parent), after), title, side, color };
    // 요약의 임시 이름은 코어가 진짜 id 로 바꾼다. read_changes 만 읽어도 새 노드를 가리킬 수 있게 넣는다
    return {
      changes: [{ id: id(0), type: 'node', prefix: 'n', after: content, refs: posRefs(after) }],
      summary: parent === null ? `Created the center topic (${id(0)}): ${title}` : `Added node (${id(0)}, under ${parent}${side ? `, ${SIDE_WORD[side]}` : ''}): ${title}`,
    };
  },
  'node.update': (s, input, _id, ctx) => {
    const r = need(s, input.node, 'node', 'a node');
    const c = r.content as NodeContent;
    const color = colorInput(input);
    if (input.title === undefined && color === undefined) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give title or color');
    const title = input.title === undefined ? c.title : titleInput(input, ctx);
    const next: NodeContent = { ...c, title, color: color === undefined ? c.color : color };
    const parts: string[] = [];
    if (title !== c.title) parts.push(`name "${c.title}" to "${title}"`);
    if (next.color !== c.color) parts.push(next.color === null ? 'color removed' : `color to ${next.color}`);
    return { changes: [{ id: r.id, type: 'node', after: next }], summary: parts.length ? `Node ${r.id}: ${parts.join(', ')}` : `Node ${r.id} (${c.title}): nothing changed` };
  },
  'node.move': (s, input) => {
    const r = need(s, input.node, 'node', 'a node');
    const c = r.content as NodeContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The center topic cannot be moved');
    const after = afterInput(input);
    const wanted = sideInput(input);
    if (input.parent === undefined && after === undefined && !wanted) throw new Reject('INVALID_INPUT', 'There is no place to move to. Give at least one of parent, after and side');
    const parent = input.parent === undefined || input.parent === null ? c.parent : need(s, input.parent, 'node', 'the new parent node').id;
    if (subtree(s, r.id).includes(parent)) throw new Reject('INVALID_INPUT', `${parent} is ${r.id} itself or a node under it, so the node cannot be moved under it`);
    const first = node(s, parent).parent === null;
    if (wanted && !first) throw new Reject('INVALID_INPUT', 'Give side only to a branch directly under the center. Nodes below it follow the side of the branch above');
    const side = first ? (wanted ?? (parent === c.parent && c.side ? c.side : autoSide(s, parent, r.id))) : null;
    // 같은 부모 안에서 쪽만 바꾸면 차례는 그대로 둔다
    const keepOrder = parent === c.parent && after === undefined && wanted !== undefined;
    const next: NodeContent = { ...c, parent, side, order: keepOrder ? c.order : newOrder(childrenOf(s, parent), after, r.id) };
    const where = parent === c.parent ? 'within the same parent' : `under ${label(s, parent)}`;
    const sideNote = side && side !== c.side ? `, to the ${SIDE_WORD[side]}` : '';
    return {
      changes: [{ id: r.id, type: 'node', after: next, refs: posRefs(after), moved: true }],
      summary: `Moved (${r.id} ${c.title}): ${where}${after ? `, after ${after}` : after === null ? ', to the front' : ''}${sideNote}`,
    };
  },
  // 연결선은 두 끝이 있어야 뜻이 있다. 지우는 노드와 그 아래 노드에 닿은 연결선은 함께 지운다.
  // 스티커는 자동으로 떨어지지 않는다(999 2.1절). 지운 노드에 붙은 스티커는 남아 지워진 노드를 가리킨다.
  'node.remove': (s, input) => {
    const r = need(s, input.node, 'node', 'a node');
    const c = r.content as NodeContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The center topic cannot be deleted. If the topic changed, change its name with node.update');
    const ids = subtree(s, r.id);
    const cut = linksOf(s).filter((x) => ids.includes(link(x).from) || ids.includes(link(x).to));
    const stuck = all(s, 'sticker').filter((x) => ids.includes(sticker(x).node)).length;
    return {
      changes: [...ids.map((x) => ({ id: x, type: 'node', after: null })), ...cut.map((x) => ({ id: x.id, type: 'link', after: null }))],
      summary: `Deleted node (${r.id}): ${c.title}${ids.length > 1 ? `, with ${count(ids.length - 1, 'node')} under it` : ''}${cut.length ? `, with ${count(cut.length, 'connecting line')} that touched it` : ''}${stuck ? `. ${count(stuck, 'sticker')} attached to it remain` : ''}`,
    };
  },
  'link.add': (s, input, id, ctx) => {
    const from = need(s, input.from, 'node', 'the node the connecting line starts from (from)').id;
    const to = need(s, input.to, 'node', 'the node the connecting line ends at (to)').id;
    if (from === to) throw new Reject('INVALID_INPUT', 'A connecting line joins two different nodes');
    const twin = linksOf(s).find((x) => (link(x).from === from && link(x).to === to) || (link(x).from === to && link(x).to === from));
    if (twin) throw new Reject('INVALID_INPUT', `${from} and ${to} are already joined by connecting line ${twin.id}. Use link.update to change its name`);
    const text = labelInput(input, ctx);
    return {
      changes: [{ id: id(0), type: 'link', prefix: 'ln', after: { from, to, label: text } satisfies LinkContent }],
      summary: `Drew connecting line (${id(0)}): from ${label(s, from)} to ${label(s, to)}${text ? `, "${text}"` : ''}`,
    };
  },
  'link.update': (s, input, _id, ctx) => {
    const r = need(s, input.link, 'link', 'a connecting line');
    const c = link(r);
    if (input.label === undefined) throw new Reject('INVALID_INPUT', 'Give the new name of the connecting line (label). Give empty text to remove the name');
    const text = labelInput(input, ctx);
    return {
      changes: [{ id: r.id, type: 'link', after: { ...c, label: text } satisfies LinkContent }],
      summary: text === c.label ? `Connecting line ${r.id}: nothing changed` : `Connecting line ${r.id}: name "${c.label}" to "${text}"`,
    };
  },
  'link.remove': (s, input) => {
    const r = need(s, input.link, 'link', 'a connecting line');
    const c = link(r);
    return { changes: [{ id: r.id, type: 'link', after: null }], summary: `Deleted connecting line (${r.id}): from ${label(s, c.from)} to ${label(s, c.to)}` };
  },
  'sticker.add': (s, input, id, ctx) => {
    const memo = memoInput(s, input, ctx);
    const target = need(s, input.node, 'node', 'the node to attach to').id;
    noTwin(s, memo, target);
    return {
      changes: [{ id: id(0), type: 'sticker', prefix: 'st', after: { memo, node: target } satisfies StickerContent }],
      summary: `Attached sticker (${id(0)}): memo ${memo} to ${label(s, target)}`,
    };
  },
  'sticker.attach': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'a sticker');
    const target = need(s, input.node, 'node', 'the node to attach to').id;
    noTwin(s, sticker(r).memo, target, r.id);
    return { changes: [{ id: r.id, type: 'sticker', after: { ...sticker(r), node: target } satisfies StickerContent }], summary: `Moved sticker (${r.id}): to ${label(s, target)}` };
  },
  'sticker.remove': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'a sticker');
    return { changes: [{ id: r.id, type: 'sticker', after: null }], summary: `Removed sticker (${r.id}). Memo ${sticker(r).memo} stays in the memo box` };
  },
  // 재생 순서의 모양은 공통 모듈이 검사한다. 없는 노드를 가리키는 단계는 거절하지 않고 건너뛴다고 알린다(작업이 바뀌면 노드가 없어질 수 있다)
  'sequence.add': (s, input, id, ctx) => {
    if (all(s, 'sequence').length >= MAX_SEQUENCES) throw new Reject('INVALID_INPUT', `A mind map can hold up to ${MAX_SEQUENCES} playback sequences. Remove one with sequence.remove first`);
    let play: CheckedSequence;
    let from = '';
    if (input.recording !== undefined && input.recording !== null) {
      if (input.steps !== undefined || input.start !== undefined) throw new Reject('INVALID_INPUT', 'Give either recording (to turn it into steps as it is) or start and steps, not both');
      const rec = need(s, input.recording, 'recording', 'a recording');
      const made = sequenceFromRecording(recOf(rec).recording);
      if (!made.ok) throw new Reject('INVALID_STATE', made.error);
      play = checked({ ...made.sequence, ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) });
      from = `, from recording ${rec.id} as it is`;
    } else {
      play = checked({ start: input.start ?? {}, steps: input.steps, ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) });
    }
    const content: SequenceContent = {
      name: nameInput(input, ctx, nextName(s, 'sequence', 'Sequence')),
      width: sideInputPx(input, 'width', MM_SEQ_SIZE.width),
      height: sideInputPx(input, 'height', MM_SEQ_SIZE.height),
      play,
    };
    return { changes: [{ id: id(0), type: 'sequence', prefix: 'sq', after: content }], summary: `Wrote playback sequence (${id(0)}) "${content.name}"${from}: ${playNote(s, content)}` };
  },
  'sequence.update': (s, input, _id, ctx) => {
    const r = need(s, input.sequence, 'sequence', 'a playback sequence');
    const c = seqOf(r);
    const keys = ['name', 'start', 'steps', 'loop', 'hold', 'width', 'height'].filter((k) => input[k] !== undefined);
    if (keys.length === 0) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give at least one of name, start, steps, loop, hold, width and height');
    const loop = input.loop === undefined ? c.play.loop : input.loop;
    // 되풀이를 켜면서 쉬는 시간을 주지 않으면 공통 모듈의 기본 값을 쓴다
    const hold = input.hold === undefined ? (c.play.loop ? c.play.hold : undefined) : input.hold;
    const play = checked({ start: input.start ?? c.play.start, steps: input.steps ?? c.play.steps, loop, ...(hold === undefined ? {} : { hold }) });
    const next: SequenceContent = { name: nameInput(input, ctx, c.name), width: sideInputPx(input, 'width', c.width), height: sideInputPx(input, 'height', c.height), play };
    return { changes: [{ id: r.id, type: 'sequence', after: next }], summary: `Changed playback sequence (${r.id}) "${next.name}" (${keys.join(', ')}): ${playNote(s, next)}` };
  },
  'sequence.remove': (s, input) => {
    const r = need(s, input.sequence, 'sequence', 'a playback sequence');
    return { changes: [{ id: r.id, type: 'sequence', after: null }], summary: `Removed playback sequence (${r.id}) "${seqOf(r).name}"` };
  },
  'recording.add': (s, input, id, ctx) => {
    if (all(s, 'recording').length >= MAX_RECORDINGS) throw new Reject('INVALID_INPUT', `A mind map can hold up to ${MAX_RECORDINGS} recordings. Remove one with recording.remove first`);
    const recording = recordingInput(input);
    const content: RecordingContent = { name: nameInput(input, ctx, nextName(s, 'recording', 'Recording')), recording };
    const last = recording.events[recording.events.length - 1].at;
    return { changes: [{ id: id(0), type: 'recording', prefix: 'rec', after: content }], summary: `Saved recording (${id(0)}) "${content.name}": ${count(recording.events.length, 'action')} over ${secs(last / 1000)}` };
  },
  'recording.remove': (s, input) => {
    const r = need(s, input.recording, 'recording', 'a recording');
    return { changes: [{ id: r.id, type: 'recording', after: null }], summary: `Removed recording (${r.id}) "${recOf(r).name}"` };
  },
};

function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  const add = (to: string | null | undefined, kind: string, soft = false) => {
    if (to) out.push({ from: r.id, to, kind, ...(soft ? { soft: true } : {}) });
  };
  if (r.type === 'node') add((r.content as NodeContent).parent, 'parent');
  else if (r.type === 'link') {
    add(link(r).from, 'link_from');
    add(link(r).to, 'link_to');
  } else if (r.type === 'sticker') {
    // 스티커는 대상이 지워져도 자동으로 떨어지지 않는다. 무른 참조다(029 6절, 트리와 같다)
    add(sticker(r).memo, 'sticker_memo', true);
    add(sticker(r).node, 'sticker_node', true);
  }
  return out;
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  let structural = false;
  let linked = false;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    for (const ref of refsOf(r)) {
      // 스티커의 메모는 코어 record 라 여기서는 보이지 않는다. 코어가 본다
      if (ref.kind === 'sticker_memo') continue;
      const to = candidate.records[ref.to];
      if (!to) err(id, 'dangling_ref', `${ref.to}, which ${id} points to, does not exist`);
      else if (to.type !== 'node') err(id, 'wrong_ref_type', `${ref.kind} of ${id} must point to a node, but ${ref.to} is a ${to.type}`);
    }
    if (r.type === 'node') {
      structural = true;
      const c = r.content as NodeContent;
      if (typeof c.title !== 'string' || c.title === '') err(id, 'no_title', `${id} has no name`);
      if (c.color !== null && !MM_COLORS.includes(c.color)) err(id, 'bad_color', `The color ${String(c.color)} of ${id} cannot be used`);
      const up = c.parent === null ? null : candidate.records[c.parent];
      const first = up?.type === 'node' && (up.content as NodeContent).parent === null;
      if (first && c.side !== 'left' && c.side !== 'right') err(id, 'side_missing', `Branch ${id} directly under the center must have a side (left or right)`);
      if (!first && c.side !== null) err(id, 'side_not_allowed', `${id} is not a branch directly under the center, so it cannot have a side`);
    } else if (r.type === 'link') {
      linked = true;
      if (link(r).from === link(r).to) err(id, 'self_link', `Both ends of connecting line ${id} are the same node`);
    } else if (r.type === 'sticker') {
      if (!MEMO_ID.test(sticker(r).memo)) err(id, 'sticker_not_memo', `Sticker ${id} must point to a memo in the memo box`);
    } else if (r.type === 'sequence') {
      const c = seqOf(r);
      const res = checkSequence(c?.play);
      if (!res.ok) err(id, 'bad_sequence', `Playback sequence ${id}: ${res.error}`);
      if (typeof c?.name !== 'string' || c.name === '') err(id, 'no_name', `Playback sequence ${id} has no name`);
      for (const k of ['width', 'height'] as const) if (!Number.isInteger(c?.[k]) || c[k] < MIN_SIDE || c[k] > MAX_SIDE) err(id, 'bad_size', `${k} of playback sequence ${id} must be from ${MIN_SIDE} to ${MAX_SIDE} pixels`);
    } else if (r.type === 'recording') {
      const c = recOf(r);
      const res = sequenceFromRecording(c?.recording);
      if (!res.ok) err(id, 'bad_recording', `Recording ${id}: ${res.error}`);
      if (typeof c?.name !== 'string' || c.name === '') err(id, 'no_name', `Recording ${id} has no name`);
    }
  }
  if (structural) {
    const nodes = all(candidate, 'node');
    const roots = nodes.filter((t) => (t.content as NodeContent).parent === null);
    if (roots.length > 1) err(roots.map((t) => t.id).find((x) => changedSet.has(x)) ?? roots[1].id, 'second_root', `There is only one center topic: ${roots.map((t) => t.id).join(', ')}`);
    for (const t of nodes) {
      if (!changedSet.has(t.id)) continue;
      const seen = new Set([t.id]);
      let p = (t.content as NodeContent).parent;
      while (p !== null && candidate.records[p]?.type === 'node') {
        if (seen.has(p)) {
          err(t.id, 'containment_cycle', `The parents of ${t.id} form a loop`);
          break;
        }
        seen.add(p);
        p = (candidate.records[p].content as NodeContent).parent;
      }
    }
  }
  if (linked) {
    const pairs = new Map<string, string>();
    for (const x of linksOf(candidate)) {
      const key = [link(x).from, link(x).to].sort().join(' ');
      const twin = pairs.get(key);
      if (twin) err(changedSet.has(x.id) ? x.id : twin, 'duplicate_link', `Connecting lines ${twin} and ${x.id} join the same two nodes`);
      else pairs.set(key, x.id);
    }
  }
  // 지운 노드를 남은 노드나 연결선이 가리키면 막는다. 스티커의 무른 참조만 예외다.
  const gone = changed.filter((id) => !candidate.records[id]);
  if (gone.length > 0) {
    const goneSet = new Set(gone);
    for (const r of Object.values(candidate.records)) {
      if (changedSet.has(r.id)) continue;
      for (const ref of refsOf(r)) if (!ref.soft && goneSet.has(ref.to)) err(r.id, 'dangling_ref', `${r.id} points to ${ref.to}, which was deleted`);
    }
  }
  return out;
}

/** 좁혀 읽을 것. links 는 노드의 글에 나오지 않아 따로 적는 연결선이다(rawdev 2026-12-12). */
interface Narrow {
  nodes: string[];
  links: string[];
}
/** 범위의 id 를 노드와 연결선으로 나눈다. 없으면 null(전체). */
function narrowOf(s: S, scope: Scope | null): Narrow | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  for (const id of ids) {
    const r = s.records[id];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id} in this mind map`);
    if (r.type !== 'node' && r.type !== 'link') {
      throw new Reject('INVALID_INPUT', `The scope of a narrowed read takes the ids of nodes (n1) and connecting lines (ln1). ${id} is a ${r.type}. ${r.type === 'sticker' ? 'Read its node' : 'A full read shows it'}`);
    }
  }
  if (ids.every((id) => s.records[id].type === 'node')) return { nodes: ids, links: [] };
  const once = [...new Set(ids)];
  const nodes = once.filter((id) => s.records[id].type === 'node');
  const shown = new Set(nodes.length ? scopeRecords(s, nodes) : []);
  return { nodes, links: once.filter((id) => s.records[id].type === 'link' && !shown.has(id)) };
}

interface View {
  full: Set<string>;  // 아래까지 적는 노드
  heads: Set<string>; // 이름만 적는 위 노드
}
function viewOf(s: S, ids: string[] | null): View {
  if (ids === null) return { full: new Set(all(s, 'node').map((t) => t.id)), heads: new Set() };
  const full = new Set(ids.flatMap((id) => subtree(s, id)));
  const heads = new Set(ids.flatMap((id) => ancestors(s, id)).filter((x) => !full.has(x)));
  return { full, heads };
}

const linkLine = (s: S, x: RecordValue) => `(${x.id}) ${label(s, link(x).from)} -> ${label(s, link(x).to)}${link(x).label ? `: ${link(x).label}` : ''}`;

/** 재생 순서 하나를 AI 가 읽을 줄들로. 단계마다 시작과 끝 시각, 건너뛰는 단계를 적는다. */
function sequenceLines(s: S, id: string, c: SequenceContent, mark = ''): string[] {
  const { world } = partsOf(s, { width: c.width, height: c.height });
  const tl = sequenceTimeline(c.play, world);
  const lines = [`- (${id})${mark} ${c.name}: ${count(c.play.steps.length, 'step')}${tl.ok ? `, ${secs(tl.seconds)}` : ''}, ${c.play.loop ? `repeats after resting ${secs(c.play.hold)}` : 'plays once'}, ${c.width}x${c.height} pixels`];
  lines.push(`  start: folded ${foldedText(s, c.play.start.folded)}; view ${targetText(s, c.play.start.view)}`);
  c.play.steps.forEach((st, i) => {
    const row = tl.ok ? tl.steps[i] : undefined;
    const when = row && !row.skipped ? `${row.from}-${row.to}s ` : '';
    const what = st.do === 'wait' ? `wait ${secs(st.seconds)}` : st.do === 'view' ? `view ${targetText(s, st.target)}` : `${st.do} ${nameOfNode(s, st.node)}`;
    const extra = st.do === 'wait' ? '' : `${st.ease === 'ease-in-out' ? '' : `, ${st.ease}`}${st.together ? ', together with the step before' : ''}`;
    lines.push(`  ${i + 1}. ${when}${what}${extra}${row?.skipped ? ' (skipped: the node does not exist)' : ''}`);
  });
  if (!tl.ok) lines.push(`  It cannot be played: ${tl.error}`);
  return lines;
}

const MAX_RECORDING_LINES = 120;
const MAX_SHOWN_NAMES = 8;
/** 녹화의 보는 곳(배치 좌표의 네모)에 그때 통째로 들어 있던 노드를 적는다. AI 가 네모를 노드 대상으로 바꿀 때 쓴다. */
function shownIn(s: S, world: SequenceWorld, folded: Set<string>, box: SequenceBox): string {
  const L = world.layout([...folded].sort());
  const ids = Object.keys(L.boxes);
  const inside = ids.filter((id) => {
    const b = L.boxes[id];
    return b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h;
  });
  if (ids.length > 0 && inside.length === ids.length) return 'everything shown at that moment is inside';
  if (inside.length === 0) return 'no whole node is inside';
  return `whole nodes inside: ${inside.slice(0, MAX_SHOWN_NAMES).map((id) => nameOfNode(s, id)).join(', ')}${inside.length > MAX_SHOWN_NAMES ? ` and ${inside.length - MAX_SHOWN_NAMES} more` : ''}`;
}
/** 녹화 하나를 AI 가 읽을 줄들로. 사건마다 시각과 한 일을 적는다. */
function recordingLines(s: S, id: string, c: RecordingContent, mark = ''): string[] {
  const { world } = partsOf(s);
  const rec = c.recording;
  const last = rec.events.length ? rec.events[rec.events.length - 1].at : 0;
  const lines = [`- (${id})${mark} ${c.name}: ${count(rec.events.length, 'action')} over ${secs(last / 1000)}`];
  const folded = new Set(rec.start.folded.filter((x) => s.records[x]?.type === 'node'));
  const startView = rec.start.view !== 'all' && 'box' in rec.start.view ? `${targetText(s, rec.start.view)} (${shownIn(s, world, folded, rec.start.view.box)})` : targetText(s, rec.start.view);
  lines.push(`  start: folded ${foldedText(s, rec.start.folded)}; view ${startView}`);
  rec.events.slice(0, MAX_RECORDING_LINES).forEach((e) => {
    const at = `at ${Math.round(e.at / 100) / 10}s`;
    if (e.do === 'view') lines.push(`  ${at} view box x ${e.box.x}, y ${e.box.y}, w ${e.box.w}, h ${e.box.h} (${shownIn(s, world, folded, e.box)})`);
    else {
      if (e.do === 'unfold') folded.delete(e.node);
      else if (s.records[e.node]?.type === 'node') folded.add(e.node);
      lines.push(`  ${at} ${e.do} ${nameOfNode(s, e.node)}`);
    }
  });
  if (rec.events.length > MAX_RECORDING_LINES) lines.push(`  and ${rec.events.length - MAX_RECORDING_LINES} more actions`);
  return lines;
}
const sequencesOf = (s: S) => all(s, 'sequence').sort(byIdNumber);
const recordingsOf = (s: S) => all(s, 'recording').sort(byIdNumber);

type Star = (id: string) => string;
/** 아직 합치지 않은 내 변경에 붙이는 표시. */
function starOf(mine: PendingChange[]): Star {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  return (id) => (starred.has(id) ? ' *' : '');
}

/** 따로 준 연결선. 두 끝은 이름과 위 노드의 이름만 적고 아래 노드는 적지 않는다. */
function linksText(s: S, ids: string[], star: Star): string {
  const end = (id: string) => {
    const up = ancestors(s, id).map((x) => node(s, x).title);
    return `${label(s, id)}${up.length ? `, under ${up.join(' > ')}` : ''}`;
  };
  const lines = ['Connecting lines read'];
  for (const id of ids) {
    const c = link(s.records[id]);
    lines.push(`- (${id})${star(id)} ${c.label || '(no name)'}`, `  From ${end(c.from)}`, `  To ${end(c.to)}`);
  }
  return lines.join('\n');
}

function conceptText(s: S, ids: string[] | null, star: Star): string {
  const root = rootOf(s);
  if (!root) return 'The mind map is empty. Write the topic the person gave in the center with node.add (without parent).';
  const v = viewOf(s, ids);
  const lines: string[] = [];
  const tag = (c: NodeContent) => {
    const parts = [c.side ? SIDE_WORD[c.side] : null, c.color].filter(Boolean);
    return parts.length ? ` [${parts.join(', ')}]` : '';
  };
  const nodeBlock = (id: string, depth: number) => {
    const c = node(s, id);
    const pad = '  '.repeat(Math.max(0, depth - 1));
    lines.push(depth === 0 ? `Center (${id})${star(id)} ${c.title}` : `${pad}- (${id})${star(id)}${tag(c)} ${c.title}`);
    // 스티커에는 메모의 글이 없다. 메모의 글은 코어가 메모함 칸에 적는다(029 5.1절)
    for (const x of stickersOf(s, id)) lines.push(`${depth === 0 ? '  ' : `${pad}  `}Sticker (${x.id})${star(x.id)}: memo ${sticker(x).memo}`);
    for (const k of childrenOf(s, id)) nodeBlock(k.id, depth + 1);
  };
  if (ids === null) nodeBlock(root.id, 0);
  else {
    lines.push('Nodes above');
    for (const h of [...v.heads].sort((a, b) => ancestors(s, a).length - ancestors(s, b).length)) lines.push(`- (${h})${star(h)} ${node(s, h).title}`);
    for (const id of ids) {
      lines.push('', `Node read (${id})`);
      nodeBlock(id, 1);
    }
  }
  const links = linksOf(s).filter((x) => v.full.has(link(x).from) || v.full.has(link(x).to));
  if (links.length) {
    lines.push('', ids === null ? 'Connecting lines' : 'Connecting lines that touch the nodes read');
    for (const x of links) lines.push(`- ${linkLine(s, x)}${star(x.id)}`);
  }
  const orphans = orphanStickers(s);
  if (orphans.length) {
    lines.push('', 'Stickers left on deleted nodes');
    for (const x of orphans) lines.push(`- Sticker (${x.id})${star(x.id)}: memo ${sticker(x).memo}, deleted node ${sticker(x).node}`);
  }
  // 재생 순서와 녹화는 전체를 읽을 때만 적는다
  if (ids === null) {
    const sequences = sequencesOf(s);
    if (sequences.length) {
      lines.push('', 'Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)');
      for (const x of sequences) lines.push(...sequenceLines(s, x.id, seqOf(x), star(x.id)));
    }
    const recordings = recordingsOf(s);
    if (recordings.length) {
      lines.push('', 'Recordings (what the person did on the screen; boxes are in layout units with the center of the center topic at 0, 0)');
      for (const x of recordings) lines.push(...recordingLines(s, x.id, recOf(x), star(x.id)));
    }
  }
  return lines.join('\n');
}

function scopeRecords(s: S, ids: string[]): string[] {
  const v = viewOf(s, ids);
  const out = new Set<string>([...v.full, ...v.heads]);
  for (const x of linksOf(s)) if (v.full.has(link(x).from) || v.full.has(link(x).to)) out.add(x.id);
  for (const id of v.full) for (const x of stickersOf(s, id)) out.add(x.id);
  return [...out];
}

/** 화면과 파일이 쓰는 노드 목록. 형제끼리 놓일 차례대로다. */
function screenData(s: S): ScreenData {
  return {
    root: rootOf(s)?.id ?? null,
    nodes: all(s, 'node').sort(byKey).map((r) => ({ id: r.id, ...(r.content as NodeContent) })),
    links: linksOf(s).map((r) => ({ id: r.id, ...link(r) })),
    stickers: all(s, 'sticker').sort(byIdNumber).map((r) => ({ id: r.id, ...sticker(r) })),
    sequences: sequencesOf(s).map((r) => ({ id: r.id, ...seqOf(r) })),
    recordings: recordingsOf(s).map((r) => ({ id: r.id, ...recOf(r) })),
    colors: MM_COLORS,
  };
}

/** 좁혀 읽은 글과 그 이름, 글에 나온 record. 노드만 준 읽기는 links 가 비어 노드의 글 그대로다. */
function narrowRead(s: S, n: Narrow, star: Star): { text: string; scopeLabel: string; records: string[] } {
  // 범위가 빈 목록이면 이전처럼 노드가 없는 글이다
  const nodes = n.nodes.length > 0 || n.links.length === 0;
  const names = [
    nodes ? `node ${n.nodes.join(', ')} and everything under it, the nodes above it up to the center, and the connecting lines and stickers on them` : '',
    n.links.length ? `connecting line${n.links.length === 1 ? '' : 's'} ${n.links.join(', ')} with the names of both end nodes` : '',
  ].filter(Boolean);
  return {
    text: [...(nodes ? [conceptText(s, n.nodes, star)] : []), ...(n.links.length ? [linksText(s, n.links, star)] : [])].join('\n\n'),
    scopeLabel: `Read ${names.join('; ')}`,
    records: [...(nodes ? scopeRecords(s, n.nodes) : []), ...n.links],
  };
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const n = narrowOf(s, scope);
  const star = starOf(mine);
  return {
    ...(n ? narrowRead(s, n, star) : { text: conceptText(s, null, star), scopeLabel: 'Read everything' }),
    // 화면은 한 번에 받아 그림을 그린다. 좁혀 읽어도 JSON 은 전체다
    json: screenData(s),
  };
}

function resolveLabel(s: S, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'node') return `Node ${id}: ${(r.content as NodeContent).title}`;
  if (r.type === 'link') return `Connecting line ${linkLine(s, r)}`;
  if (r.type === 'sticker') return `Sticker ${id}: memo ${sticker(r).memo}`;
  if (r.type === 'sequence') return `Playback sequence ${id}: ${seqOf(r).name}`;
  if (r.type === 'recording') return `Recording ${id}: ${recOf(r).name}`;
  return id;
}

// --- 선택 설명(mindmap.md 7절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다.
 * nodes 와 links 는 사람이 고른 것, collapsed 는 그때 사람 화면에서 접혀 있던 노드다.
 * labels 는 그때의 이름이다. 그 뒤 지워진 것이 무엇이었는지 적는 데 쓴다.
 * 고른 것이 없으면 그림 전체에 대한 말이다.
 * sequences 와 recordings 는 사람이 고른 재생 순서와 녹화다. 녹화를 끝내면 화면이 그 녹화를 고른 것으로 둔다.
 */
export interface MindmapSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  nodes: string[];
  links: string[];
  collapsed?: string[];
  labels?: Record<string, string>;
  sequences?: string[];
  recordings?: string[];
}

const idList = (v: unknown) => Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string');

export function selectionProblem(v: unknown): string | null {
  const x = v as MindmapSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!idList(x.nodes) || !idList(x.links)) return 'nodes and links of the selection must be lists of ids';
  if (x.collapsed !== undefined && !idList(x.collapsed)) return 'collapsed of the selection must be a list of node ids';
  if ((x.sequences !== undefined && !idList(x.sequences)) || (x.recordings !== undefined && !idList(x.recordings))) return 'sequences and recordings of the selection must be lists of ids';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels of the selection must be an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 60;
const MAX_NAMED_CHILDREN = 12;

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as MindmapSelection;
  const targets: string[] = [];
  const gone: string[] = [];
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const lines: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  lines.push(`Revision when selected: ${sel.rev}.${now}`);
  const folded = new Set(sel.collapsed ?? []);
  const selSequences = sel.sequences ?? [];
  const selRecordings = sel.recordings ?? [];
  if (sel.nodes.length === 0 && sel.links.length === 0 && selSequences.length === 0 && selRecordings.length === 0) {
    const root = rootOf(s);
    lines.push(root ? `No node or connecting line is selected. The words are about the whole picture (center ${label(s, root.id)}).` : 'No node or connecting line is selected. The picture is empty.');
  }
  const touching = (id: string) => linksOf(s).filter((x) => link(x).from === id || link(x).to === id);
  if (sel.nodes.length) lines.push(`Selected nodes (${sel.nodes.length}):`);
  for (const id of sel.nodes.slice(0, MAX_SELECTION_LINES)) {
    const r = s.records[id];
    if (r?.type !== 'node') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    const c = r.content as NodeContent;
    const path = [...ancestors(s, id), id].map((x) => node(s, x).title).join(' > ');
    const kids = childrenOf(s, id);
    const below = subtree(s, id).length - 1;
    const parts = [`- (${id}) ${c.title}: ${c.parent === null ? 'it is the center topic' : `path ${path}`}.`];
    if (c.side) parts.push(`It is a ${SIDE_WORD[c.side]} branch.`);
    if (below === 0) parts.push('It has no nodes under it.');
    else {
      const named = kids.slice(0, MAX_NAMED_CHILDREN).map((k) => label(s, k.id)).join(', ');
      parts.push(`${count(below, 'node')} under it (${kids.length} directly under: ${named}${kids.length > MAX_NAMED_CHILDREN ? ` and ${kids.length - MAX_NAMED_CHILDREN} more` : ''}).`);
      if (folded.has(id)) parts.push('It was folded on the person\'s screen, so the nodes under it were not visible.');
    }
    const ls = touching(id);
    if (ls.length) parts.push(`Connecting lines that touch it: ${ls.map((x) => linkLine(s, x)).join('; ')}.`);
    const sts = stickersOf(s, id);
    if (sts.length) parts.push(`Stickers on it: ${sts.map((x) => `(${x.id}) memo ${sticker(x).memo}`).join(', ')}. Read the memo text in the memo box.`);
    lines.push(parts.join(' '));
  }
  if (sel.nodes.length > MAX_SELECTION_LINES) lines.push(`- and ${sel.nodes.length - MAX_SELECTION_LINES} more. Read them with a node id in scope`);
  if (sel.links.length) lines.push(`Selected connecting lines (${sel.links.length}):`);
  for (const id of sel.links.slice(0, MAX_SELECTION_LINES)) {
    const r = s.records[id];
    if (r?.type !== 'link') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    lines.push(`- ${linkLine(s, r)}${link(r).label ? '' : ' (no name)'}`);
  }
  if (sel.nodes.length > 1) lines.push('More than one node is selected. If it is not clear which one the person means, ask the person.');
  if (selRecordings.length) lines.push(`Selected recordings (${selRecordings.length}). The person recorded these on the screen. Boxes are in layout units with the center of the center topic at 0, 0. To make one play smoothly, write a playback sequence with sequence.add as the guide for playback sequences says:`);
  for (const id of selRecordings.slice(0, 5)) {
    const r = s.records[id];
    if (r?.type !== 'recording') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    lines.push(...recordingLines(s, id, recOf(r)));
  }
  if (selSequences.length) lines.push(`Selected playback sequences (${selSequences.length}). Change one with sequence.update:`);
  for (const id of selSequences.slice(0, 5)) {
    const r = s.records[id];
    if (r?.type !== 'sequence') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    lines.push(...sequenceLines(s, id, seqOf(r)));
  }
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(mindmap.md 8절) ---

const xml = (v: string) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * 배치 결과를 독립 SVG 파일의 글로 옮긴다. 밝은 바탕 하나로 그린다. 스티커는 넣지 않는다(글이 코어의 메모에 있다).
 * transparent 면 흰 배경 네모를 빼서 놓인 곳의 바탕이 비치게 한다. 그리기는 HTML 파일과 같은 함수(viewer.js 의 mmMapSvg)다.
 */
export function svgText(m: MapLayout, meta: string, transparent = false): string {
  return mmSvgFile(m, meta, transparent);
}

/**
 * 혼자 열리는 HTML 파일 하나(mindmap.md 8절). 그림 데이터와 AIC 가 빌드 때 정한 고정 보기 스크립트(viewer-source.js)를 담아, 파일만
 * 브라우저로 열어도(디스크, 메일 첨부, 인터넷 없이) 확대하고 가지를 접고 편다. 처음 모습은 SVG 파일과 같은 모두 편 그림이다.
 * 작업의 글(노드 이름, 연결선 이름, 가운데 주제)은 스크립트에 들지 않는다. 데이터 칸의 JSON 과 바꿔 적은 글로만 들어간다.
 * 배치에 쓰지 않는 칸(order, 스티커, 재생 순서, 녹화)은 담지 않는다.
 */
function renderHtml(s: S, root: RecordValue, revision: string | undefined) {
  const { nodes, links, title } = htmlData(s, root);
  return {
    ok: true as const,
    mediaType: HTML_MEDIA_TYPE,
    fileName: `${[...title].slice(0, 40).join('')}.html`,
    content: mmViewerHtml({
      title,
      meta: `${PACKAGE_ID} ${VERSION}${revision ? `; revision ${revision}` : ''}`,
      map: layoutMap(nodes, links, {}),
      data: { nodes, links },
      script: HTML_SCRIPT,
      hash: HTML_SCRIPT_SHA256,
    }),
    basis: { root: root.id, revision: revision ?? null, nodes: nodes.length, links: links.length },
  };
}

/** HTML 파일과 HTML 부분이 담는 그림 데이터. 배치에 쓰지 않는 칸(order, 스티커, 재생 순서, 녹화)은 담지 않는다. */
function htmlData(s: S, root: RecordValue) {
  const data = screenData(s);
  const nodes = data.nodes.map((n) => ({ id: n.id, parent: n.parent, title: n.title, side: n.side, color: n.color }));
  const links = data.links.map((l) => ({ id: l.id, from: l.from, to: l.to, label: l.label }));
  return { nodes, links, title: (root.content as NodeContent).title };
}

/**
 * 다른 화면이 낸 HTML 쪽(html-design 의 쪽)에 넣는 부분 하나(코어 032 30절 15번). HTML 파일과 같은 부분(viewer.js 의 mmViewerPart)이고 처음
 * 모습도 모두 편 그림이다. 한 쪽에 마인드맵이 여럿이어도 고정 스크립트는 하나다. 그림은 문서 전체에 걸리는 이름(id)을 쓰지 않으므로
 * instance 를 붙일 것이 없다.
 */
function renderPart(s: S, req: { revision?: string; instance?: string }) {
  const root = rootOf(s);
  if (!root) return { error: 'INVALID_STATE' as const, summary: 'The mind map is empty. Write the center topic first' };
  const { nodes, links, title } = htmlData(s, root);
  return { ok: true as const, part: mmViewerPart({ title, map: layoutMap(nodes, links, {}), data: { nodes, links }, script: HTML_SCRIPT, hash: HTML_SCRIPT_SHA256 }) };
}

/** 재생 순서 하나의 움직이는 SVG. 공통 모듈이 스크립트 없는 SVG 하나로 만든다. transparent 면 흰 배경 네모를 그리지 않는다. */
function renderSequence(s: S, root: RecordValue, view: Record<string, unknown>, revision: string | undefined, transparent: boolean) {
  if (typeof view.sequence !== 'string' || view.sequence === '') return { error: 'INVALID_INPUT' as const, summary: 'view.sequence must be the id of a playback sequence (for example sq1). Leave view out for the still picture' };
  const r = s.records[view.sequence];
  if (r?.type !== 'sequence') return { error: 'TARGET_NOT_FOUND' as const, summary: `Cannot find playback sequence ${view.sequence}. The playback sequences are: ${sequencesOf(s).map((x) => x.id).join(', ') || 'none'}` };
  const c = seqOf(r);
  const { world, draw } = partsOf(s, { width: c.width, height: c.height }, transparent);
  const made = animatedSvg(c.play, world, draw);
  if (!made.ok) return { error: 'INVALID_STATE' as const, summary: `Playback sequence ${r.id} cannot be played: ${made.error}` };
  const meta = `${PACKAGE_ID} ${VERSION}${revision ? `; revision ${revision}` : ''}; sequence ${r.id}`;
  const at = made.svg.indexOf('>') + 1;
  const title = (root.content as NodeContent).title;
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${[...`${title}-${c.name}`].slice(0, 60).join('')}.svg`,
    content: `${made.svg.slice(0, at)}\n<!-- ${xml(meta).replace(/--/g, '- -')} -->${made.svg.slice(at)}`,
    // 투명은 켰을 때만 적는다. 끈 파일과 그 근거는 전과 글자 하나 다르지 않다
    basis: { root: root.id, revision: revision ?? null, sequence: r.id, seconds: made.seconds, skipped: made.skipped, ...(transparent ? { transparent: true } : {}) },
  };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  const format = req?.format ?? 'svg';
  if (format !== 'svg' && format !== 'html') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `The mind map has two output formats, svg and html (it does not make ${String(req?.format)})` };
  const root = rootOf(s);
  if (!root) return { error: 'INVALID_STATE' as const, summary: 'The mind map is empty. Write the center topic first' };
  if (format === 'html') {
    // HTML 파일은 그림 전체를 담고, 연 사람이 접고 확대한다. 보기 조건(재생 순서, 투명 배경)은 svg 에만 있다.
    // 형식이 보기를 받지 않는 것이므로 코어가 보기를 받지 않는 플러그인을 거절할 때(checkView 의 view_unsupported)와 같은 코드로 거절한다
    if (req.view !== undefined && req.view !== null) return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: 'The html file takes no view. It holds the whole picture, and the person who opens it zooms and folds it. A view (a playback sequence or a transparent background) is only for svg' };
    return renderHtml(s, root, req.revision);
  }
  let transparent = false;
  if (req.view !== undefined && req.view !== null) {
    if (typeof req.view !== 'object' || Array.isArray(req.view)) return { error: 'INVALID_INPUT' as const, summary: 'view must be an object such as { "sequence": "sq1" }' };
    const view = req.view as Record<string, unknown>;
    if (view.transparent !== undefined && typeof view.transparent !== 'boolean') return { error: 'INVALID_INPUT' as const, summary: 'view.transparent must be true or false' };
    transparent = view.transparent === true;
    // transparent 하나만 주면 멈춘 그림이다. 그 밖의 칸이 있으면 재생 순서를 고른 것으로 본다
    if (!('transparent' in view) || Object.keys(view).some((k) => k !== 'transparent')) return renderSequence(s, root, view, req.revision, transparent);
  }
  const data = screenData(s);
  // 접어 둔 곳은 화면만 안다. 파일에는 모두 펼쳐 그린다
  const m = layoutMap(data.nodes, data.links, {});
  const title = (root.content as NodeContent).title;
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${[...title].slice(0, 40).join('')}.svg`,
    content: svgText(m, `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`, transparent),
    basis: { root: root.id, revision: req?.revision ?? null, nodes: data.nodes.length, links: data.links.length, ...(transparent ? { transparent: true } : {}) },
  };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 내보내기는 가운데 주제나 고른 노드를 뿌리로 하는 나무이고, 연결선은 나무 옆의 links 다. 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로
// 불러 변경을 만든다. 그래서 들인 노드도 이름의 길이, 색, 쪽, 스티커, 연결선의 검사와 한도가 조작으로 만든 노드와 같다.

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<string, string> = {
  title: 'Node name',
  color: `Branch color, one of ${MM_COLORS.join(', ')}. Left out when the node follows the color of the branch above`,
  side: 'left or right. Only on branches directly under the center topic',
  stickers: 'Memo ids of the stickers on the node (memos in the memo box of this work)',
  links: 'Connecting lines beside the tree: from and to are node ids, label is the name of the line. Only lines whose two ends are exported',
};

/** 나무와 목록의 항목 하나. 들일 때는 코어가 규정에 맞춘 칸만 있다. */
interface MapItem {
  id: string;
  title: string;
  color?: string;
  side?: Side;
  stickers?: string[];
  children?: MapItem[];
}

/**
 * 내보낼 뿌리 노드. 범위가 없으면 가운데 주제이고, 있으면 고른 노드다. 고른 다른 노드 아래에 든 노드는 빼고(바깥 노드가 그 아래를 함께 담는다)
 * 그림을 읽는 차례로 둔다. 사람이 보낸 선택은 화면이 적은 nodes 를 읽고, 그 뒤 지워진 노드와 노드가 아닌 것은 건너뛴다.
 */
function exportRoots(s: S, root: RecordValue, scope: ExportRequest['scope']): string[] {
  if (!scope) return [root.id];
  const sel = scope.selection;
  const ids = sel ? (selectionProblem(sel.payload) === null ? (sel.payload as MindmapSelection).nodes : sel.records ?? []) : scope.records ?? [];
  const picked: string[] = [];
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'node') picked.push(id);
    else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not a node. Give node ids in records; each node goes with everything under it`);
  }
  if (picked.length === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected nodes were deleted since: ${gone.join(', ')}. Export the whole map, or give node ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no node. Select nodes on the screen, give node ids in records, or leave scope out for the whole map');
  }
  const set = new Set(picked);
  const order = new Map(subtree(s, root.id).map((id, i) => [id, i]));
  const at = (id: string) => order.get(id) ?? order.size;
  return [...set].filter((id) => !ancestors(s, id).some((a) => set.has(a))).sort((a, b) => at(a) - at(b) || (a < b ? -1 : 1));
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  const root = rootOf(s);
  if (!root) throw new Reject('INVALID_STATE', 'The mind map is empty. There is nothing to export');
  const inside = new Set<string>();
  const item = (id: string): MapItem => {
    inside.add(id);
    const c = node(s, id);
    const memos = stickersOf(s, id).map((x) => sticker(x).memo);
    return { id, title: c.title, ...(c.color ? { color: c.color } : {}), ...(c.side ? { side: c.side } : {}), ...(memos.length ? { stickers: memos } : {}), children: childrenOf(s, id).map((k) => item(k.id)) };
  };
  const roots = exportRoots(s, root, req?.scope ?? null).map(item);
  const links = linksOf(s).filter((x) => inside.has(link(x).from) && inside.has(link(x).to)).map((x) => ({ from: link(x).from, to: link(x).to, label: link(x).label }));
  const halfway = linksOf(s).filter((x) => inside.has(link(x).from) !== inside.has(link(x).to)).length;
  const missing: Array<[number, string]> = [
    [sequencesOf(s).length, 'playback sequences'],
    [recordingsOf(s).length, 'recordings'],
    [orphanStickers(s).length, 'stickers left on deleted nodes'],
    [halfway, 'connecting lines with one end outside the exported nodes'],
  ];
  return { shape: 'tree', fields: EXPORT_FIELDS, roots, links, notIncluded: missing.filter(([n]) => n > 0).map(([n, what]) => ({ what, count: n })) };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀. plan 이 한 요청의 조작을 차례로 보듯 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시 이름은 plan 과
 * 같은 꼴($~단계.번호)이다. 처리기의 거절에는 어느 데이터 항목인지 붙인다. run 은 처리기가 만든 첫 record(새 노드면 그 임시 이름)를 돌려준다.
 * 상태에는 TYPED 와 KIDS 를 붙이고, 변경을 얹을 때 함께 고친다.
 */
function stepper(s: S) {
  const state: S = { records: { ...s.records } };
  const typed = new Map<string, RecordValue[]>();
  const kids = new Map<string | null, Kids>();
  for (const r of Object.values(state.records)) if (r.type === 'node') kidsPut(kids, r, 1);
  TYPED.set(state, typed);
  KIDS.set(state, kids);
  const changes: Change[] = [];
  let step = 0;
  const run = (op: string, input: Record<string, unknown>, item?: string): string => {
    const i = step;
    step += 1;
    let out: Out;
    try {
      out = OPERATIONS[op](state, input, (k) => `$~${i}.${k}`, { tempNames: [], stepIndex: i });
    } catch (e) {
      if (e instanceof Reject && item !== undefined) throw new Reject(e.code, `Item ${item}: ${e.message}`);
      throw e;
    }
    for (const c of out.changes) {
      const old = state.records[c.id];
      const r: RecordValue | undefined = c.after === null ? undefined : { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
      if (r) state.records[c.id] = r;
      else delete state.records[c.id];
      if (old?.type === 'node') kidsPut(kids, old, -1);
      if (r?.type === 'node') kidsPut(kids, r, 1);
      // 종류별 목록은 Object 의 차례를 따른다. 있던 키는 제자리에서 바뀌고, 새 키는 맨 뒤에 붙고, 지운 키는 빠진다
      if (old && r && old.type !== r.type) {
        typed.delete(old.type);
        typed.delete(r.type);
        continue;
      }
      const list = typed.get((old ?? r)?.type ?? '');
      if (!list) continue;
      const at = old ? list.indexOf(old) : -1;
      if (!r) {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) list[at] = r;
      else list.push(r);
    }
    changes.push(...out.changes);
    return out.changes[0]?.id ?? '';
  };
  return { state, changes, run };
}

/** 나무를 위에서 아래로 읽는 차례(앞 차례)로 편 항목들. */
function flatItems(roots: MapItem[]): MapItem[] {
  const out: MapItem[] = [];
  const walk = (list: MapItem[]) => {
    for (const x of list) {
      out.push(x);
      walk(x.children ?? []);
    }
  };
  walk(roots);
  return out;
}

const STICKERS_LEFT = 'Not attached. Give options.keepStickers to attach the memos again as stickers; ask the person first';

/**
 * 데이터로 노드를 만든다(plugin-guide 3.12절). 데이터의 뿌리는 place 의 노드 아래에 들고, 그 아래는 데이터의 차례대로 붙는다.
 * - append: 가운데 주제 아래. under: at 의 노드 아래. replace: 가운데 주제와 그 이름은 두고 그 아래 가지를 모두 지운 뒤 가운데 주제 아래.
 *   그림이 비어 있으면(append 와 replace) 데이터의 뿌리 하나가 가운데 주제가 된다. 뿌리가 여럿이면 거절한다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 노드의 이름과 색을 고친다. append 와 under 에서는 그 자리에 두고,
 *   replace 에서는 데이터의 자리로 옮긴다. 데이터에 색이 없으면 노드의 색은 그대로 둔다.
 * - side 는 가운데 주제 바로 아래에 새로 놓는 노드에만 쓴다. 다른 곳에서는 말없이 버린다.
 * - 스티커는 options.keepStickers 일 때만 붙이고, 아니면 dropped 에 적는다. 연결선은 두 끝이 이번에 들였거나 앞서 들인 노드일 때만 긋는다.
 */
function importData(s: S, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string }; options?: Record<string, unknown> } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'tree' && d.shape !== 'list') throw new Reject('INVALID_INPUT', `The mind map takes tree or list data, not ${d.shape}`);
  const tree = d.shape === 'tree';
  const roots: MapItem[] = tree ? (d.roots as MapItem[]) : (d.items as MapItem[]).map((x) => ({ id: x.id, title: x.title }));
  const mode = input.instructions?.place?.mode ?? 'append';
  const keepStickers = input.instructions?.options?.keepStickers === true;
  const imported = ctx?.imported ?? {};
  const st = stepper(s);
  const center = rootOf(s);
  let anchor: string | null;
  if (mode === 'under') {
    const at = input.instructions?.place?.at;
    if (typeof at !== 'string' || s.records[at]?.type !== 'node') throw new Reject('INVALID_INPUT', `place.at must be a node id of this mind map${typeof at === 'string' ? `; ${at} is not` : ''}`);
    anchor = at;
  } else if (center) anchor = center.id;
  else if (!tree) throw new Reject('INVALID_INPUT', 'The mind map is empty. Write the center topic first (node.add without parent), then import the list under it');
  else if (roots.length !== 1) throw new Reject('INVALID_INPUT', `The mind map is empty, so the one root of the data becomes the center topic, but the data has ${count(roots.length, 'root')}. Select one subtree with select, or write the center topic first`);
  else anchor = null;

  // 앞서 들인 항목이 만든 노드. 같은 노드를 두 항목이 쓰지 않는다
  const items = flatItems(roots);
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  for (const x of items) {
    const rec = imported[x.id];
    if (rec && !taken.has(rec) && s.records[rec]?.type === 'node') {
      kept.set(x.id, rec);
      taken.add(rec);
    }
  }
  const before = new Set(all(s, 'node').map((r) => r.id));
  // replace: 남길 노드(가운데 주제와 앞서 들인 노드)를 품지 않은 가지는 먼저 지운다. 품은 가지는 남길 노드를 옮긴 뒤에 지운다
  const keep = new Set([...(center ? [center.id] : []), ...taken]);
  const holds = new Set<string>();
  if (mode === 'replace' && center) {
    for (const k of taken) for (const a of ancestors(s, k)) holds.add(a);
    const clear = (id: string) => {
      for (const k of childrenOf(st.state, id)) {
        if (keep.has(k.id) || holds.has(k.id)) clear(k.id);
        else st.run('node.remove', { node: k.id });
      }
    };
    clear(center.id);
  }

  const ids: Record<string, string> = {};
  let added = 0;
  const put = (x: MapItem, parent: string | null) => {
    const rec = kept.get(x.id);
    const first = parent !== null && node(st.state, parent)?.parent === null;
    const side = first && x.side ? { side: x.side } : {};
    let at: string;
    if (rec) {
      const c = node(st.state, rec);
      if (oneLine(x.title) !== c.title || (x.color !== undefined && x.color !== c.color)) st.run('node.update', { node: rec, title: x.title, ...(x.color ? { color: x.color } : {}) }, x.id);
      if (mode === 'replace' && parent !== null && c.parent !== null) st.run('node.move', { node: rec, parent, ...side }, x.id);
      at = rec;
    } else {
      at = st.run('node.add', { ...(parent !== null ? { parent } : {}), title: x.title, ...(x.color ? { color: x.color } : {}), ...side }, x.id);
      added += 1;
    }
    ids[x.id] = at;
    for (const k of x.children ?? []) put(k, at);
  };
  for (const r of roots) put(r, anchor);
  if (mode === 'replace' && center) for (const h of [...holds].sort()) if (!keep.has(h) && st.state.records[h]?.type === 'node') st.run('node.remove', { node: h });
  const removed = [...before].filter((id) => !st.state.records[id]).length;

  const dropped: ExchangeNote[] = [];
  const nodeOf = (item: string): string | null => {
    if (ids[item] !== undefined) return ids[item];
    const rec = imported[item];
    return rec && st.state.records[rec]?.type === 'node' ? rec : null;
  };
  // 연결선. 두 노드 사이에 이미 선이 있으면(앞서 들인 것) 이름만 맞춘다
  let drawn = 0;
  if (tree && Array.isArray(d.links)) {
    let away = 0;
    const refused: string[] = [];
    for (const l of d.links as Array<{ from?: unknown; to?: unknown; label?: unknown }>) {
      if (typeof l?.from !== 'string' || typeof l?.to !== 'string') {
        refused.push('from and to must be item ids');
        continue;
      }
      const a = nodeOf(l.from);
      const b = nodeOf(l.to);
      if (!a || !b) {
        away += 1;
        continue;
      }
      const name = typeof l.label === 'string' ? l.label : '';
      const twin = linksOf(st.state).find((x) => (link(x).from === a && link(x).to === b) || (link(x).from === b && link(x).to === a));
      try {
        if (!twin) st.run('link.add', { from: a, to: b, label: name });
        else if (oneLine(name) !== link(twin).label) st.run('link.update', { link: twin.id, label: name });
        else continue;
        drawn += 1;
      } catch (e) {
        if (!(e instanceof Reject)) throw e;
        refused.push(e.message);
      }
    }
    if (away) dropped.push({ what: 'connecting lines', count: away, note: 'An end is not in this import or an earlier import from the same screen' });
    if (refused.length) dropped.push({ what: 'connecting lines', count: refused.length, note: `Not drawn: ${refused[0]}` });
  }
  // 스티커. 메모 id 만 받고, 그 노드에 이미 붙은 메모는 다시 붙이지 않는다
  let attached = 0;
  const memos = items.reduce((n, x) => n + (x.stickers?.length ?? 0), 0);
  if (memos && !keepStickers) dropped.push({ what: 'stickers', count: memos, note: STICKERS_LEFT });
  else if (memos) {
    let notMemo = 0;
    for (const x of items) {
      for (const memo of x.stickers ?? []) {
        if (!MEMO_ID.test(memo)) {
          notMemo += 1;
          continue;
        }
        if (all(st.state, 'sticker').some((r) => sticker(r).memo === memo && sticker(r).node === ids[x.id])) continue;
        st.run('sticker.add', { memo, node: ids[x.id] }, x.id);
        attached += 1;
      }
    }
    if (notMemo) dropped.push({ what: 'stickers', count: notMemo, note: 'Not memo ids of this work (such as memo3)' });
  }

  const where = anchor === null ? 'with the one root as the center topic' : `under ${label(s, anchor)}`;
  const parts = [`Imported ${count(items.length, 'item')} into the mind map ${where}: ${count(added, 'new node')}`];
  if (kept.size) parts.push(`${count(kept.size, 'node')} imported before kept and updated`);
  if (removed) parts.push(`${count(removed, 'node')} removed`);
  if (drawn) parts.push(`${count(drawn, 'connecting line')} drawn or renamed`);
  if (attached) parts.push(`${count(attached, 'sticker')} attached`);
  return { changes: st.changes, summary: `${parts.join(', ')}.`, dropped, ids };
}

const TITLE_SPEC: ImportFieldSpec = { type: 'text', required: true, about: `Node name, one line of up to ${MAX_TITLE} characters` };
const UNDER_SPEC = { about: 'Under the node given in at', at: 'required' as const };
const EMPTY_NOTE = 'If the map is empty, the one root of the data becomes the center topic';

const DATA: DataDeclaration = {
  exports: { shape: 'tree', summary: 'The map as a tree: the center topic is the root, or the picked nodes are the roots, each with everything under it', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'tree',
      summary: 'Each item becomes a node under its parent; the roots of the data go under the place. Items imported before from the same screen are updated instead of added again',
      fields: {
        title: TITLE_SPEC,
        color: { type: 'text', values: MM_COLORS, about: 'Branch color. Left out: the node follows the color of the branch above' },
        side: { type: 'text', values: ['left', 'right'], about: 'left or right. Used only for nodes placed directly under the center topic and ignored elsewhere. Left out: the side with fewer branches' },
        stickers: { type: 'ids', about: 'Memo ids of this work (memo3). Attached as stickers only with options.keepStickers' },
      },
      extras: { links: 'Connecting lines: [{ from, to, label }] with item ids. A line is drawn when both ends are imported now or were imported before from the same screen' },
      place: {
        append: { about: `Under the center topic. ${EMPTY_NOTE}` },
        under: UNDER_SPEC,
        replace: { about: `Removes every branch under the center topic, keeps the center topic and its name, and puts the roots of the data under it. ${EMPTY_NOTE}` },
      },
      options: { keepStickers: { type: 'boolean', about: 'Attach the memos in stickers to the nodes as stickers. Ask the person first' } },
      example: { place: { mode: 'append' } },
    },
    {
      shape: 'list',
      summary: 'Each item becomes a node, in order. Items imported before from the same screen are updated instead of added again',
      fields: { title: TITLE_SPEC },
      place: { append: { about: 'Under the center topic. The map must have one' }, under: UNDER_SPEC },
      example: { place: { mode: 'append' } },
    },
  ],
};

// --- 안내 ---

const AI_GUIDE = [
  'This screen is a mind map. It spreads branches to both sides of a center topic so that a whole line of thinking shows as one picture.',
  'Write names, labels and memo text in the language the person uses.',
  'Write the topic the person gave as the name of the center topic, in the meaning you understood (node.add without parent), and split it into nodes below. The person can create, move and delete nodes at any time. Do not hold on to the shape you first made.',
  'A node holds only a short name. Write one idea per node as a word or a short phrase. Do not put a long explanation, a reason, a task or a question in a node. Attach it as a sticker.',
  'The content of a sticker is a memo in the core memo box, and the sticker itself has no text. To attach a memo that is already in the memo box, give its memo id (memo3) in memo of sticker.add. Do not copy it by creating a new memo with the same text. To write a new thought and attach it, create the memo with core.memo.add in the same request (give a $name with "as") and give that $name in memo of sticker.add. You can send several sticker.add operations in one request to place several memos at once. The same memo can be attached to other nodes too, but not twice to the same node.',
  'Ask the person before you attach or remove a sticker. Stickers are never attached or removed automatically. When a sticker is removed, the memo stays in the memo box. To change part of a memo, use core.memo.edit with the exact text. Use core.memo.update only to rewrite the whole memo. The picture shows only the number of memos on a node that has stickers, and the person selects the node and reads the text in the side panel.',
  'You do not set the position of a node. The screen places it. You decide only which node it is under (parent), its order among siblings (after), and whether a branch directly under the center sits on the left or the right (side). If you leave side out, the branch goes to the side with fewer branches. If the person has chosen a side, do not change it.',
  `The color is one of ${MM_COLORS.join(', ')}. A node without a color follows the color of the branch above it, and the screen draws the branches directly under the center in different colors even when they have none. So give a color only when the person wants one or when meanings must be told apart.`,
  'When two nodes on different branches are related, draw a connecting line with link.add and write the relation briefly in label. A parent and its child are already joined, so do not draw a connecting line between them. Two nodes can have only one connecting line between them.',
  'Deleting a node also deletes the nodes under it and the connecting lines that touch them. Ask the person before you delete a node the person made. Stickers that were on a deleted node remain and point to the deleted node. If a sticker is still useful, move it to another node with sticker.attach. If not, ask the person and remove it.',
  'When the person selects nodes or connecting lines in the picture and sends them with words, read them with read_selection. The description is the picture the person sees now, so it includes what the person has just created or moved. If a node was folded when the person selected it, the person spoke without seeing the nodes under it.',
  'For a narrowed read, use a node id in scope. You get that node and everything under it, the nodes above it up to the center, and the connecting lines and stickers on them. scope also takes the id of a connecting line (its name and both end nodes), mixed with node ids, and core.link.add can point to the same ids.',
  'The mind map can also play by itself. A playback sequence is a list of steps (unfold, fold, move the view, wait), and it is saved as a moving SVG file to put in a slide. The person records on the screen what to unfold, fold and zoom, and sends you the recording; you read it with read_selection and write a playback sequence with sequence.add so that it plays smoothly. You can also write one from the words of the person alone. In a sequence, "folded" and the node of unfold and fold are node ids. Folding the center topic leaves only the center topic, and folding a node without nodes under it does nothing. Change a sequence with sequence.update, giving only the fields that change. Keep the recording unless the person asks you to remove it. A full read lists the playback sequences and the recordings. Connecting lines show only while both ends are shown, and their names and the stickers are not drawn in the moving picture.',
  'How to read this screen: read it as text with read_concept. The screen places every node, so the text already holds all the content: names, parents and order, sides, colors, connecting lines, stickers and playback sequences. Read it before you change the map and again to check the result, and use a node id in scope when the map is large. A picture costs as much input as its size and adds no content, so use read_image only to see the shape: once after you first build the map or change it a lot, to check whether it leans to one side or looks crowded with long names; when the person asks how it looks; and to see the last picture of a playback sequence you wrote. Do not read the picture after a small change such as adding or renaming one node. There is no read_content for this screen.',
  'A saved picture has a white background. When it goes on a colored slide or page and the person wants no background, give "transparent": true in view, as { "sequence": "sq1", "transparent": true } for a moving SVG or { "transparent": true } alone for the still picture. The person makes the same choice with the Transparent background check box next to the save button of a playback sequence.',
  'save_output with format "html" saves one file that opens by itself in a browser, even without the internet, where anyone can zoom and fold branches; use it when the person wants to send or share the map for others to explore. svg is for slides and pictures.',
  'When the person wants a moving picture, tell them how to record it: the red dot record button on the screen records what they unfold, fold and zoom, and clicking it again stops and sends the recording to you. They can also tell you the order in words. When the person wants the file, save it yourself with save_output and the view { "sequence": id } (add "transparent": true for no background). Then tell the person that it is in the Saved files list of the Outputs tab, where they can download it or put it in a slide. The person can also save it with the save button of the playback sequence in the side panel.',
  'Moving data to and from other screens: export_data gives a tree of nodes with title, color, side (only on branches directly under the center) and stickers (memo ids), and links beside it (connecting lines whose two ends are exported). import_data takes a tree or a list whose items have this map\'s fields: title (required), color, side and stickers, and links beside a tree. Give map for a field with another name (such as name or label to title) and values or else for colors this map does not have. Place the items under the center (append), under a node id given in at (under), or replace every branch under the center (replace, tree only); an empty map takes one root as its center topic. Stickers are attached only with options.keepStickers, after asking the person. Importing again from the same screen updates the nodes made before instead of adding new ones.',
].join(' ');
const FULL_GUIDE = `${AI_GUIDE}\n\n${SEQUENCE_GUIDE}`;

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Mind Map',
  aiGuide: FULL_GUIDE,
  data: DATA,
  views: [
    {
      summary: 'The moving SVG of one playback sequence. A still image cannot play, so read_image shows the last picture of the sequence.',
      input: { sequence: 'Playback sequence id', transparent: 'true leaves out the white background so the slide or page shows through. Left out or false keeps the white background' },
      example: { sequence: 'sq1' },
    },
    {
      summary: 'The still SVG of the whole picture without the white background.',
      input: { transparent: 'true leaves out the white background. Left out or false keeps it' },
      example: { transparent: true },
    },
  ],
  markGuide: 'The names of nodes and connecting lines are plain text. Do not use marks inside the text. For something created in the same request, give a $name with "as" and point to it in the input of another operation.',
  operations: [
    {
      op: 'node.add',
      input: {
        parent: 'Parent node id or $name. Leave it out only when you create the center topic',
        after: 'Id of the sibling that comes before. null for the front, leave it out for the end',
        title: `Name. Up to ${MAX_TITLE} characters`,
        side: 'Only for a branch directly under the center. left or right. If left out, the side with fewer branches',
        color: `One of ${MM_COLORS.join(', ')}. If left out, the node follows the color of the branch above`,
      },
      summary: 'Creates a node. There is only one center topic',
      example: [
        { op: 'node.add', as: '$center', input: { title: 'World of the new novel' } },
        { op: 'node.add', as: '$people', input: { parent: '$center', title: 'Characters', side: 'right' } },
        { op: 'node.add', input: { parent: '$people', title: 'Hero' } },
      ],
    },
    { op: 'node.update', input: { node: 'Node id', title: 'New name. Unchanged if left out', color: 'New color. null removes the color. Unchanged if left out' }, summary: 'Changes the name or the color. The id stays the same' },
    {
      op: 'node.move',
      input: { node: 'Node id', parent: 'New parent node id. The current parent if left out', after: 'Id of the sibling that comes before. null for the front, leave it out for the end', side: 'Side when moving directly under the center. left or right' },
      summary: 'Moves a node under another node, within the same parent, or to the other side. The id stays the same. With side alone, the order stays and only the side changes',
      example: [{ op: 'node.move', input: { node: 'n2', side: 'left' } }],
    },
    { op: 'node.remove', input: { node: 'Node id' }, summary: 'Deletes a node, everything under it, and the connecting lines that touch them. Stickers that were attached remain. The center topic cannot be deleted' },
    {
      op: 'link.add',
      input: { from: 'Id or $name of the node the connecting line starts from', to: 'Id or $name of the node the connecting line ends at', label: `Short name that says what the relation is. Up to ${MAX_LABEL} characters. No name if left out` },
      summary: 'Joins two different nodes with a connecting line. The arrow is drawn at the to end',
      example: [{ op: 'link.add', input: { from: 'n6', to: 'n7', label: 'rules' } }],
    },
    { op: 'link.update', input: { link: 'Connecting line id', label: 'New name. Empty text removes the name' }, summary: 'Changes the name of a connecting line' },
    { op: 'link.remove', input: { link: 'Connecting line id' }, summary: 'Deletes a connecting line. The two nodes stay' },
    {
      op: 'sticker.add',
      input: { memo: 'Memo id from the memo box (memo3), or the $name of a memo created with core.memo.add in the same request', node: 'Id or $name of the node to attach to' },
      summary: 'Attaches a sticker to a node. Attach an existing memo, or create a new memo in the same request and attach it. Ask the person first',
      example: [
        { op: 'sticker.add', input: { memo: 'memo3', node: 'n2' } },
        { op: 'core.memo.add', as: '$m', input: { text: 'Why the villain came to rule the harbor is not decided yet' } },
        { op: 'sticker.add', input: { memo: '$m', node: 'n5' } },
      ],
    },
    { op: 'sticker.attach', input: { sticker: 'Sticker id', node: 'Id of the node to move it to' }, summary: 'Moves a sticker to another node' },
    { op: 'sticker.remove', input: { sticker: 'Sticker id' }, summary: 'Removes a sticker. The memo stays in the memo box' },
    {
      op: 'sequence.add',
      input: {
        name: `Short name. Up to ${MAX_NAME} characters. A numbered name if left out`,
        start: 'The picture at the start: { "folded": [node ids], "view": target }. Nothing folded and "all" if left out',
        steps: 'List of steps, as the guide for playback sequences says',
        loop: 'true to play again from the start. false if left out',
        hold: 'With loop, seconds to rest on the last picture. 2 if left out',
        recording: 'Recording id. Turns that recording into steps as it is, without refining. Do not give start and steps with it',
        width: `Width of the moving picture in pixels. ${MM_SEQ_SIZE.width} if left out`,
        height: `Height of the moving picture in pixels. ${MM_SEQ_SIZE.height} if left out`,
      },
      summary: 'Writes a playback sequence: the picture unfolds, folds and moves the view by itself in this order. A step whose node does not exist is skipped and reported',
      example: [
        {
          op: 'sequence.add',
          input: {
            name: 'Characters first',
            start: { folded: ['n2', 'n3'], view: 'all' },
            steps: [
              { do: 'wait', seconds: 1 },
              { do: 'view', target: { node: 'n2', with: 'branch' } },
              { do: 'unfold', node: 'n2', together: true },
              { do: 'wait', seconds: 2 },
              { do: 'view', target: 'all', seconds: 1.2 },
              { do: 'unfold', node: 'n3', together: true },
            ],
          },
        },
      ],
    },
    {
      op: 'sequence.update',
      input: { sequence: 'Playback sequence id', name: 'New name', start: 'New start', steps: 'New list of steps. It replaces the whole list', loop: 'true or false', hold: 'Seconds to rest with loop', width: 'Pixels', height: 'Pixels' },
      summary: 'Changes a playback sequence. Fields left out stay as they are. The id stays the same',
      example: [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true, hold: 3 } }],
    },
    { op: 'sequence.remove', input: { sequence: 'Playback sequence id' }, summary: 'Removes a playback sequence. Files saved from it stay' },
    {
      op: 'recording.add',
      input: { name: 'Short name. A numbered name if left out', start: 'The picture when recording started: { "folded": [node ids], "view": target }', events: 'What the screen wrote: [{ "at": milliseconds, "do": "unfold" | "fold", "node": id } | { "at": milliseconds, "do": "view", "box": { "x", "y", "w", "h" } }]' },
      summary: 'Saves what the person recorded on the screen. The screen sends this; you normally do not',
    },
    { op: 'recording.remove', input: { recording: 'Recording id' }, summary: 'Removes a recording. Ask the person first' },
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

export interface MindmapLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
  renderPart: typeof renderPart;
}

const logic: MindmapLogic = {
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
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'The mind map does not make an output rewritten by the AI. The picture becomes an SVG or HTML file through renderOutput' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    const candidates = text === ''
      ? []
      : all(state, 'node').sort(byIdNumber)
        .filter((t) => {
          const title = (t.content as NodeContent).title;
          return title !== '' && (text.includes(title) || title.includes(text));
        })
        .map((t) => ({ id: t.id, label: resolveLabel(state, t.id), why: 'The selected text overlaps the node name' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    return r ? { found: true, label: resolveLabel(state, r.id) } : { found: false };
  },
  describeSelection,
  renderOutput,
  renderPart,
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
