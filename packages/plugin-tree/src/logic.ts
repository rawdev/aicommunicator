// 트리의 논리(docs/ko/plugins/tree.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 작업 트리(aic.plan)에서 자세히, 할 일(상태), 질문을 뺀 것이다. 노드는 이름만 가지고, 노드에 스티커를 붙인다.
// 스티커의 본체는 코어의 메모다(999 2.1절). 스티커를 붙이는 요청은 그 본체가 될 새 메모를 같은 요청에서 만든다.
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
import { TREE_EDGE_ATTRS, TREE_SEQ_SIZE, treeEdgeD, treeLayout, treeNodeSvg, treeSequenceParts, treeXml } from './layout.js';

const PACKAGE_ID = 'aic.tree';
const VERSION = '0.5.1';
export const SELECTION_FORMAT = 'aic.tree/selection-1';

export interface NodeContent {
  parent: string | null;
  order: string;
  title: string;
}
/** 스티커에는 글이 없다. 메모 id 로 코어에 물어 가져온다. node 는 붙은 노드다. */
export interface StickerContent {
  memo: string;
  node: string;
}
/**
 * 재생 순서(@aic/plugin-sdk/sequence). 펴기, 접기, 보는 곳 옮기기를 정해 둔 차례대로 저절로 움직이는 그림 하나다(마인드맵과 같다).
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

const MEMO_ID = /^memo\d+$/;
const MAX_NAME = 80;
const MAX_SEQUENCES = 30;
const MAX_RECORDINGS = 20;
/** 녹화 하나에 담는 사건의 수(마인드맵과 같다). */
const MAX_RECORDING_EVENTS = 2000;
const MIN_SIDE = 160;
const MAX_SIDE = 3840;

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
 * 들이기의 상태(stepper)에 붙이는 표. 노드를 더할 때마다 모든 record 를 훑으면 1000 항목의 들이기가 실행기의 시간 한도(2초)에 가까웠다.
 * - TYPED: all 이 낸 종류별 목록. stepper 가 record 를 바꿀 때 같은 차례(Object.values 의 차례)를 지키며 고친다.
 * - KIDS: 부모마다 아이 노드를 childrenOf 의 차례(keyOf)로 든 목록. stepper 가 노드를 바꿀 때마다 고친다.
 * 상태를 바꾸는 곳은 stepper 하나다. 표가 없는 상태(코어가 넘긴 것)에서는 이전처럼 훑는다(마인드맵과 같다).
 */
interface Kids {
  list: RecordValue[];
  keys: string[];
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
  if (!e) kids.set(c.parent, (e = { list: [], keys: [] }));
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
const byKey = (a: RecordValue, b: RecordValue): number => (keyOf(a) < keyOf(b) ? -1 : 1);
const byIdNumber = (a: RecordValue, b: RecordValue) => {
  const na = Number(a.id.replace(/\D/g, ''));
  const nb = Number(b.id.replace(/\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const node = (s: S, id: string) => s.records[id]?.content as NodeContent;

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
function stickersOf(s: S, nodeId: string): RecordValue[] {
  return all(s, 'sticker').filter((r) => (r.content as StickerContent).node === nodeId).sort(byIdNumber);
}

/** 자기와 그 아래 노드 전부. 순서는 트리를 위에서 아래로 읽는 차례다. */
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

/** 뿌리부터 바로 위 노드까지. 순환이 있으면 거기서 멈춘다. */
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
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `${what} id is required`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `${what} ${id} was not found`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is not a ${what}`);
  return r;
}

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다.
function titleInput(input: Record<string, unknown>, ctx: CallContext): string {
  const v = input.title;
  if (typeof v !== 'string' || v.trim() === '') throw new Reject('INVALID_INPUT', 'The title is empty');
  if (ctx.tempNames.includes(v.trim())) throw new Reject('INVALID_INPUT', `"${v.trim()}" is the same as a temporary name in this request, so it cannot be used as text`);
  return v.trim();
}

function afterInput(input: Record<string, unknown>): string | null | undefined {
  const v = input.after;
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'after must be the id of the previous sibling');
  return v;
}

/** 형제 사이에 들 순서 값. afterId 가 undefined 면 맨 뒤, null 이면 맨 앞이다(작업 트리와 같다). */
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

const posRefs = (after: string | null | undefined) => (typeof after === 'string' ? { after } : undefined);
const label = (s: S, id: string) => (s.records[id]?.type === 'node' ? `(${id}) ${node(s, id).title}` : `(${id})`);

/** 부모 없이 뿌리를 만들 수 있는가. 뿌리는 인스턴스마다 하나다. */
function parentInput(s: S, v: unknown): string | null {
  if (v === undefined || v === null) {
    const root = rootOf(s);
    if (root) throw new Reject('INVALID_INPUT', `There is only one root. Root ${label(s, root.id)} already exists, so give a node id in parent`);
    return null;
  }
  return need(s, v, 'node', 'parent node').id;
}

/**
 * 스티커의 메모. 메모함에 있는 메모의 id(memo3)나, 같은 요청에서 core.memo.add 로 만드는 메모의 임시 이름($이름)을 받는다.
 * 처음에는 새 메모만 받았으나, 있는 메모를 노드로 나누려면 복제 메모를 만들 수밖에 없어 있는 메모도 받게 했다(rawdev 2026-11-14).
 * 플러그인은 코어 record 를 받지 않는다. 메모가 이 작업에 있고 지워지지 않았는지는 코어의 참조 검사가 보고(029 4절 5),
 * 임시 이름이 메모를 가리켰는지는 validate 가 진짜 id 의 꼴로 본다.
 */
function memoInput(s: S, input: Record<string, unknown>, ctx: CallContext): string {
  const m = input.memo;
  if (typeof m !== 'string' || m === '') {
    throw new Reject('INVALID_INPUT', 'A memo is required for the sticker. Give a memo id from the memo box (memo3), or the temporary name ($name) given with as to core.memo.add in the same request');
  }
  if (MEMO_ID.test(m)) return m;
  if (!m.startsWith('$') || !ctx.tempNames.includes(m)) {
    throw new Reject('INVALID_INPUT', `${m} is not a memo. Give a memo id from the memo box (memo3), or the temporary name given with as to core.memo.add in the same request`);
  }
  if (s.records[m]) throw new Reject('INVALID_INPUT', `${m} is a ${s.records[m].type} in this tree. Give the temporary name of a memo`);
  return m;
}

// --- 재생 순서와 녹화(032 39절, 마인드맵 0.2.0 과 같은 모양) ---

const seqOf = (r: RecordValue) => r.content as SequenceContent;
const recOf = (r: RecordValue) => r.content as RecordingContent;
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();
/** 배치에 주는 노드. 형제의 차례대로 정렬한다(childrenOf 와 같은 차례). */
const layoutNodes = (s: S) => all(s, 'node').sort(byKey).map((r) => ({ id: r.id, ...(r.content as NodeContent) }));
/** 지금 트리로 만든 재생 순서의 world 와 draw. 뿌리가 없으면 빈 배치다. */
function partsOf(s: S, size?: { width: number; height: number }) {
  return treeSequenceParts(layoutNodes(s), rootOf(s)?.id ?? '', size);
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
  return `${many(c.play.steps.length, 'step')}, ${secs(tl.seconds)}${c.play.loop ? `, repeats after ${secs(c.play.hold)}` : ', plays once'}${skipped.length ? `. Skipped because the node does not exist: ${skipped.join(', ')}` : ''}`;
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
    const content: NodeContent = { parent, order: parent === null ? orderBetween() : newOrder(childrenOf(s, parent), after), title };
    // 요약의 임시 이름은 코어가 진짜 id 로 바꾼다. read_changes 만 읽어도 새 노드를 가리킬 수 있게 넣는다
    return {
      changes: [{ id: id(0), type: 'node', prefix: 'n', after: content, refs: posRefs(after) }],
      summary: parent === null ? `Root created (${id(0)}): ${title}` : `Node added (${id(0)}, under ${parent}): ${title}`,
    };
  },
  'node.update': (s, input, _id, ctx) => {
    const r = need(s, input.node, 'node', 'node');
    const c = r.content as NodeContent;
    const title = titleInput(input, ctx);
    const summary = title === c.title ? `Node ${r.id} (${c.title}): nothing changed` : `Node ${r.id} renamed from "${c.title}" to "${title}"`;
    return { changes: [{ id: r.id, type: 'node', after: { ...c, title } satisfies NodeContent }], summary };
  },
  'node.move': (s, input) => {
    const r = need(s, input.node, 'node', 'node');
    const c = r.content as NodeContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The root cannot be moved');
    const parent = need(s, input.parent, 'node', 'new parent node').id;
    if (subtree(s, r.id).includes(parent)) throw new Reject('INVALID_INPUT', `${parent} is ${r.id} itself or a node under it, so it cannot be moved there`);
    const after = afterInput(input);
    const next: NodeContent = { ...c, parent, order: newOrder(childrenOf(s, parent), after, r.id) };
    const where = parent === c.parent ? 'within the same parent' : `under ${label(s, parent)}`;
    return {
      changes: [{ id: r.id, type: 'node', after: next, refs: posRefs(after), moved: true }],
      summary: `Moved (${r.id} ${c.title}): ${where}${after ? `, after ${after}` : after === null ? ', to the front' : ''}`,
    };
  },
  // 스티커는 자동으로 떨어지지 않는다(999 2.1절). 지운 노드에 붙은 스티커는 남아 지워진 노드를 가리킨다.
  'node.remove': (s, input) => {
    const r = need(s, input.node, 'node', 'node');
    const c = r.content as NodeContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The root cannot be removed. If its name changed, fix it with node.update');
    const ids = subtree(s, r.id);
    const stuck = all(s, 'sticker').filter((x) => ids.includes((x.content as StickerContent).node)).length;
    return {
      changes: ids.map((x) => ({ id: x, type: 'node', after: null })),
      summary: `Node removed (${r.id}): ${c.title}${ids.length > 1 ? `, with ${ids.length - 1} node(s) under it` : ''}${stuck ? `. ${stuck} sticker(s) that were on it stay` : ''}`,
    };
  },
  'sticker.add': (s, input, id, ctx) => {
    const memo = memoInput(s, input, ctx);
    const target = need(s, input.node, 'node', 'target node').id;
    // 같은 메모를 같은 노드에 두 번 붙이지 않는다. 다른 노드에는 붙여도 된다
    const twin = all(s, 'sticker').find((x) => (x.content as StickerContent).memo === memo && (x.content as StickerContent).node === target);
    if (twin) throw new Reject('INVALID_INPUT', `Memo ${memo} is already on ${label(s, target)} as sticker ${twin.id}`);
    return {
      changes: [{ id: id(0), type: 'sticker', prefix: 'st', after: { memo, node: target } satisfies StickerContent }],
      summary: `Sticker added (${id(0)}): memo ${memo} on ${label(s, target)}`,
    };
  },
  'sticker.attach': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'sticker');
    const c = r.content as StickerContent;
    const target = need(s, input.node, 'node', 'target node').id;
    return { changes: [{ id: r.id, type: 'sticker', after: { ...c, node: target } satisfies StickerContent }], summary: `Sticker moved (${r.id}): to ${label(s, target)}` };
  },
  'sticker.remove': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'sticker');
    return { changes: [{ id: r.id, type: 'sticker', after: null }], summary: `Sticker removed (${r.id}). Memo ${(r.content as StickerContent).memo} stays in the memo box` };
  },
  // 재생 순서의 모양은 공통 모듈이 검사한다. 없는 노드를 가리키는 단계는 거절하지 않고 건너뛴다고 알린다(작업이 바뀌면 노드가 없어질 수 있다)
  'sequence.add': (s, input, id, ctx) => {
    if (all(s, 'sequence').length >= MAX_SEQUENCES) throw new Reject('INVALID_INPUT', `A tree can hold up to ${MAX_SEQUENCES} playback sequences. Remove one with sequence.remove first`);
    let play: CheckedSequence;
    let from = '';
    if (input.recording !== undefined && input.recording !== null) {
      if (input.steps !== undefined || input.start !== undefined) throw new Reject('INVALID_INPUT', 'Give either recording (to turn it into steps as it is) or start and steps, not both');
      const rec = need(s, input.recording, 'recording', 'recording');
      const made = sequenceFromRecording(recOf(rec).recording);
      if (!made.ok) throw new Reject('INVALID_STATE', made.error);
      play = checked({ ...made.sequence, ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) });
      from = `, from recording ${rec.id} as it is`;
    } else {
      play = checked({ start: input.start ?? {}, steps: input.steps, ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) });
    }
    const content: SequenceContent = {
      name: nameInput(input, ctx, nextName(s, 'sequence', 'Sequence')),
      width: sideInputPx(input, 'width', TREE_SEQ_SIZE.width),
      height: sideInputPx(input, 'height', TREE_SEQ_SIZE.height),
      play,
    };
    return { changes: [{ id: id(0), type: 'sequence', prefix: 'sq', after: content }], summary: `Wrote playback sequence (${id(0)}) "${content.name}"${from}: ${playNote(s, content)}` };
  },
  'sequence.update': (s, input, _id, ctx) => {
    const r = need(s, input.sequence, 'sequence', 'playback sequence');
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
    const r = need(s, input.sequence, 'sequence', 'playback sequence');
    return { changes: [{ id: r.id, type: 'sequence', after: null }], summary: `Removed playback sequence (${r.id}) "${seqOf(r).name}"` };
  },
  'recording.add': (s, input, id, ctx) => {
    if (all(s, 'recording').length >= MAX_RECORDINGS) throw new Reject('INVALID_INPUT', `A tree can hold up to ${MAX_RECORDINGS} recordings. Remove one with recording.remove first`);
    const recording = recordingInput(input);
    const content: RecordingContent = { name: nameInput(input, ctx, nextName(s, 'recording', 'Recording')), recording };
    const last = recording.events[recording.events.length - 1].at;
    return { changes: [{ id: id(0), type: 'recording', prefix: 'rec', after: content }], summary: `Saved recording (${id(0)}) "${content.name}": ${many(recording.events.length, 'action')} over ${secs(last / 1000)}` };
  },
  'recording.remove': (s, input) => {
    const r = need(s, input.recording, 'recording', 'recording');
    return { changes: [{ id: r.id, type: 'recording', after: null }], summary: `Removed recording (${r.id}) "${recOf(r).name}"` };
  },
};

function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  const add = (to: string | null | undefined, kind: string, soft = false) => {
    if (to) out.push({ from: r.id, to, kind, ...(soft ? { soft: true } : {}) });
  };
  if (r.type === 'node') add((r.content as NodeContent).parent, 'parent');
  else if (r.type === 'sticker') {
    // 스티커는 대상이 지워져도 자동으로 떨어지지 않는다. 무른 참조다(029 6절, 스토리와 같다)
    const c = r.content as StickerContent;
    add(c.memo, 'sticker_memo', true);
    add(c.node, 'sticker_node', true);
  }
  return out;
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  let structural = false;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'node') structural = true;
    for (const ref of refsOf(r)) {
      // 스티커의 메모는 코어 record 라 여기서는 보이지 않는다. 코어가 본다
      if (ref.kind === 'sticker_memo') continue;
      const to = candidate.records[ref.to];
      if (!to) err(id, 'dangling_ref', `${ref.to}, which ${id} points to, does not exist`);
      else if (to.type !== 'node') err(id, 'wrong_ref_type', `${ref.kind} of ${id} must point to a node, but ${ref.to} is a ${to.type}`);
    }
    if (r.type === 'sticker' && !MEMO_ID.test((r.content as StickerContent).memo)) {
      err(id, 'sticker_not_memo', `Sticker ${id} must point to a memo in the memo box`);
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
    if (roots.length > 1) err(roots.map((t) => t.id).find((x) => changedSet.has(x)) ?? roots[1].id, 'second_root', `There is only one root: ${roots.map((t) => t.id).join(', ')}`);
    for (const t of nodes) {
      if (!changedSet.has(t.id)) continue;
      const seen = new Set([t.id]);
      let p = (t.content as NodeContent).parent;
      while (p !== null && candidate.records[p]?.type === 'node') {
        if (seen.has(p)) {
          err(t.id, 'containment_cycle', `The parent chain of ${t.id} loops`);
          break;
        }
        seen.add(p);
        p = (candidate.records[p].content as NodeContent).parent;
      }
    }
  }
  // 지운 노드를 남은 노드가 부모로 가리키면 막는다. 스티커의 무른 참조만 예외다.
  const gone = changed.filter((id) => !candidate.records[id]);
  if (gone.length > 0) {
    const goneSet = new Set(gone);
    for (const r of Object.values(candidate.records)) {
      if (changedSet.has(r.id)) continue;
      for (const ref of refsOf(r)) if (!ref.soft && goneSet.has(ref.to)) err(r.id, 'dangling_ref', `${r.id} points to ${ref.to}, which was removed`);
    }
  }
  return out;
}

/** 범위의 노드 id. 없으면 null(전체). */
function nodeScope(s: S, scope: Scope | null): string[] | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  for (const id of ids) {
    const r = s.records[id];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `Node ${id} was not found`);
    if (r.type !== 'node') throw new Reject('INVALID_INPUT', `The scope for a narrowed read is a node id. ${id} is a ${r.type}`);
  }
  return ids;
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

/** 지워진 노드에 붙어 남은 스티커. */
const orphanStickers = (s: S) => all(s, 'sticker').sort(byIdNumber).filter((x) => s.records[(x.content as StickerContent).node]?.type !== 'node');

/** 재생 순서 하나를 AI 가 읽을 줄들로. 단계마다 시작과 끝 시각, 건너뛰는 단계를 적는다. */
function sequenceLines(s: S, id: string, c: SequenceContent, mark = ''): string[] {
  const { world } = partsOf(s, { width: c.width, height: c.height });
  const tl = sequenceTimeline(c.play, world);
  const lines = [`- (${id})${mark} ${c.name}: ${many(c.play.steps.length, 'step')}${tl.ok ? `, ${secs(tl.seconds)}` : ''}, ${c.play.loop ? `repeats after resting ${secs(c.play.hold)}` : 'plays once'}, ${c.width}x${c.height} pixels`];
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
  const lines = [`- (${id})${mark} ${c.name}: ${many(rec.events.length, 'action')} over ${secs(last / 1000)}`];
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
/** 녹화와 네모 대상의 좌표를 AI 에게 알리는 글. 멈춘 SVG 와 같은 좌표다. */
const BOX_UNITS = 'boxes are in layout units of the tree picture: the top-left corner of the root row is at 24, 24, x grows to the right and y downward, and each row is about 40 high';

function conceptText(s: S, ids: string[] | null, mine: PendingChange[]): string {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const root = rootOf(s);
  if (!root) return 'The tree is empty. Write the topic the person gave as the root with node.add (without parent).';
  const v = viewOf(s, ids);
  const lines: string[] = [];
  // 스티커에는 메모의 글이 없다. 메모의 글은 코어가 메모함 칸에 적는다(029 5.1절)
  const stickerLines = (id: string, pad: string) => {
    for (const x of stickersOf(s, id)) lines.push(`${pad}Sticker (${x.id})${star(x.id)}: memo ${(x.content as StickerContent).memo}`);
  };
  const nodeBlock = (id: string, depth: number) => {
    const c = node(s, id);
    const pad = '  '.repeat(Math.max(0, depth - 1));
    const inner = depth === 0 ? '  ' : `${pad}  `;
    lines.push(depth === 0 ? `Root (${id})${star(id)} ${c.title}` : `${pad}- (${id})${star(id)} ${c.title}`);
    stickerLines(id, inner);
    for (const k of childrenOf(s, id)) nodeBlock(k.id, depth + 1);
  };
  if (ids === null) nodeBlock(root.id, 0);
  else {
    lines.push('Nodes above');
    for (const h of [...v.heads].sort((a, b) => ancestors(s, a).length - ancestors(s, b).length)) lines.push(`- (${h})${star(h)} ${node(s, h).title}`);
    for (const id of ids) {
      lines.push('', `Node being read (${id})`);
      nodeBlock(id, 1);
    }
  }
  const orphans = orphanStickers(s);
  if (orphans.length) {
    lines.push('', 'Stickers left on removed nodes');
    for (const x of orphans) {
      const c = x.content as StickerContent;
      lines.push(`- Sticker (${x.id})${star(x.id)}: memo ${c.memo}, removed node ${c.node}`);
    }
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
      lines.push('', `Recordings (what the person did on the screen; ${BOX_UNITS})`);
      for (const x of recordings) lines.push(...recordingLines(s, x.id, recOf(x), star(x.id)));
    }
  }
  return lines.join('\n');
}

function scopeRecords(s: S, ids: string[]): string[] {
  const v = viewOf(s, ids);
  const out = new Set<string>([...v.full, ...v.heads]);
  for (const id of v.full) for (const x of stickersOf(s, id)) out.add(x.id);
  return [...out];
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const ids = nodeScope(s, scope);
  const root = rootOf(s);
  return {
    text: conceptText(s, ids, mine),
    scopeLabel: ids ? `Read nodes ${ids.join(', ')} and everything under them, the nodes above up to the root, and the stickers on them` : 'Read everything',
    // 화면은 한 번에 받아 트리를 그린다. 좁혀 읽어도 JSON 은 전체다
    json: {
      root: root?.id ?? null,
      nodes: all(s, 'node').sort(byKey).map((r) => ({ id: r.id, ...(r.content as NodeContent) })),
      stickers: all(s, 'sticker').sort(byIdNumber).map((r) => ({ id: r.id, ...(r.content as StickerContent) })),
      sequences: sequencesOf(s).map((r) => ({ id: r.id, ...seqOf(r) })),
      recordings: recordingsOf(s).map((r) => ({ id: r.id, ...recOf(r) })),
    },
    ...(ids ? { records: scopeRecords(s, ids) } : {}),
  };
}

function resolveLabel(s: S, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'node') return `Node ${id}: ${(r.content as NodeContent).title}`;
  if (r.type === 'sticker') return `Sticker ${id}: memo ${(r.content as StickerContent).memo}`;
  if (r.type === 'sequence') return `Playback sequence ${id}: ${seqOf(r).name}`;
  if (r.type === 'recording') return `Recording ${id}: ${recOf(r).name}`;
  return id;
}

// --- 화면이 보낸 선택(032 30절). 사람이 노드 줄이나 스티커를 골라 말과 함께 보낸 것을 AI 가 읽을 글로 옮긴다 ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다.
 * nodes 는 사람이 고른 노드, collapsed 는 그때 사람 화면에서 접혀 있던 노드, labels 는 그때의 이름(스티커는 메모 글의 앞부분)이다.
 * 고른 것이 없으면 트리 전체에 대한 말이다.
 * stickers 는 사람이 고른 스티커다(0.5.0). 없어도 되는 칸이라 옛 선택도 그대로 읽힌다. 노드와 섞어 고를 수 있다.
 * sequences 와 recordings 는 사람이 고른 재생 순서와 녹화다. 녹화를 끝내면 화면이 그 녹화를 고른 것으로 둔다(마인드맵과 같다).
 */
export interface TreeSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  nodes: string[];
  stickers?: string[];
  collapsed?: string[];
  labels?: Record<string, string>;
  sequences?: string[];
  recordings?: string[];
}

const idList = (v: unknown) => Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string');

export function selectionProblem(v: unknown): string | null {
  const x = v as TreeSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!idList(x.nodes)) return 'nodes of the selection must be a list of node ids';
  if (x.stickers !== undefined && !idList(x.stickers)) return 'stickers of the selection must be a list of sticker ids';
  if (x.collapsed !== undefined && !idList(x.collapsed)) return 'collapsed of the selection must be a list of node ids';
  if ((x.sequences !== undefined && !idList(x.sequences)) || (x.recordings !== undefined && !idList(x.recordings))) return 'sequences and recordings of the selection must be lists of ids';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels of the selection must be an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 60;
const MAX_NAMED_CHILDREN = 12;
const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as TreeSelection;
  const targets: string[] = [];
  const gone: string[] = [];
  const lines: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  lines.push(`Revision when selected: ${sel.rev}.${now}`);
  const folded = new Set(sel.collapsed ?? []);
  const selStickers = sel.stickers ?? [];
  const selSequences = sel.sequences ?? [];
  const selRecordings = sel.recordings ?? [];
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const pathOf = (id: string) => [...ancestors(s, id), id].map((x) => node(s, x).title).join(' > ');
  if (sel.nodes.length === 0 && selStickers.length === 0 && selSequences.length === 0 && selRecordings.length === 0) {
    const root = rootOf(s);
    lines.push(root ? `No node is selected. The words are about the whole tree (root ${label(s, root.id)}).` : 'No node is selected. The tree is empty.');
  } else if (sel.nodes.length > 0) lines.push(`Selected nodes (${sel.nodes.length}):`);
  for (const id of sel.nodes.slice(0, MAX_SELECTION_LINES)) {
    if (s.records[id]?.type !== 'node') {
      gone.push(id);
      lines.push(`- (${id}) ${sel.labels?.[id] ?? 'name unknown'} (removed since)`);
      continue;
    }
    targets.push(id);
    const c = node(s, id);
    const path = pathOf(id);
    const kids = childrenOf(s, id);
    const below = subtree(s, id).length - 1;
    const parts = [`- (${id}) ${c.title}: ${c.parent === null ? 'it is the root' : `path ${path}`}.`];
    if (below === 0) parts.push('It has no nodes under it.');
    else {
      const named = kids.slice(0, MAX_NAMED_CHILDREN).map((k) => label(s, k.id)).join(', ');
      parts.push(`${many(below, 'node')} under it (${kids.length} directly under: ${named}${kids.length > MAX_NAMED_CHILDREN ? ` and ${kids.length - MAX_NAMED_CHILDREN} more` : ''}).`);
      if (folded.has(id)) parts.push("It was collapsed on the person's screen, so the nodes under it were not visible.");
    }
    const sts = stickersOf(s, id);
    if (sts.length) parts.push(`Stickers on it: ${sts.map((x) => `(${x.id}) memo ${(x.content as StickerContent).memo}`).join(', ')}. Read the memo text in the memo box.`);
    lines.push(parts.join(' '));
  }
  if (sel.nodes.length > MAX_SELECTION_LINES) lines.push(`- and ${sel.nodes.length - MAX_SELECTION_LINES} more. Read them with a node id in scope`);
  // 고른 스티커. 스티커에는 글이 없으니 메모 id 와 붙은 노드를 적고, 메모의 글은 메모함에서 읽게 한다. 지워진 노드에 남은 스티커도 고를 수 있다
  if (selStickers.length) lines.push(`Selected stickers (${selStickers.length}):`);
  let readMemos = false;
  for (const id of selStickers.slice(0, MAX_SELECTION_LINES)) {
    const r = s.records[id];
    if (r?.type !== 'sticker') {
      gone.push(id);
      lines.push(`- (${id}) ${sel.labels?.[id] ?? 'memo text unknown'} (removed since)`);
      continue;
    }
    targets.push(id);
    readMemos = true;
    const c = r.content as StickerContent;
    const on = s.records[c.node]?.type === 'node' ? `on node ${label(s, c.node)}, path ${pathOf(c.node)}` : `not on a node (its node ${c.node} was removed)`;
    lines.push(`- (${id}) memo ${c.memo} ${on}.`);
  }
  if (selStickers.length > MAX_SELECTION_LINES) lines.push(`- and ${selStickers.length - MAX_SELECTION_LINES} more`);
  if (readMemos) lines.push('Read the memo text in the memo box with read_memos.');
  if (sel.nodes.length + selStickers.length > 1) {
    lines.push(selStickers.length ? 'More than one item is selected. If it is not clear which one the person means, ask the person.' : 'More than one node is selected. If it is not clear which one the person means, ask the person.');
  }
  if (selRecordings.length) lines.push(`Selected recordings (${selRecordings.length}). The person recorded these on the screen. Boxes are in layout units of the tree picture (the top-left corner of the root row is at 24, 24). To make one play smoothly, write a playback sequence with sequence.add as the guide for playback sequences says:`);
  for (const id of selRecordings.slice(0, 5)) {
    const r = s.records[id];
    if (r?.type !== 'recording') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (removed since)`);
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
      lines.push(`- (${id}) ${was(id)} (removed since)`);
      continue;
    }
    targets.push(id);
    lines.push(...sequenceLines(s, id, seqOf(r)));
  }
  return { text: lines.join('\n'), targets, gone };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 내보내기는 뿌리나 고른 노드를 뿌리로 하는 나무다. 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로 불러 변경을 만든다.
// 그래서 들인 노드와 스티커의 검사가 조작으로 만든 것과 같다(마인드맵과 같은 모양이고, 색과 쪽과 연결선이 없다).

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<string, string> = {
  title: 'Node name',
  stickers: 'Memo ids of the stickers on the node (memos in the memo box of this work)',
};

/** 나무와 목록의 항목 하나. 들일 때는 코어가 규정에 맞춘 칸만 있다. */
interface TreeItem {
  id: string;
  title: string;
  stickers?: string[];
  children?: TreeItem[];
}

/**
 * 내보낼 뿌리 노드. 범위가 없으면 트리의 뿌리이고, 있으면 고른 노드다. 고른 다른 노드 아래에 든 노드는 빼고(바깥 노드가 그 아래를 함께 담는다)
 * 트리를 읽는 차례로 둔다. 사람이 보낸 선택은 화면이 적은 nodes 와 stickers 를 읽고, 그 뒤 지워진 것과 노드나 스티커가 아닌 것은 건너뛴다.
 * 고른 스티커는 그것이 붙은 노드를 뜻한다. 스티커만 내보낼 수는 없고, 노드를 내보내면 그 노드의 스티커(메모 id)가 함께 간다.
 * 노드와 섞어 골랐으면 그 노드들에 더한다(이미 고른 노드나 그 아래에 붙은 것이면 더해지는 것이 없다). 지워진 노드에 남은 스티커는 그 노드가 지워진 것으로 본다.
 */
function exportRoots(s: S, root: RecordValue, scope: ExportRequest['scope']): string[] {
  if (!scope) return [root.id];
  const sel = scope.selection;
  const payload = sel && selectionProblem(sel.payload) === null ? (sel.payload as TreeSelection) : null;
  const ids = payload ? [...payload.nodes, ...(payload.stickers ?? [])] : sel ? sel.records ?? [] : scope.records ?? [];
  const picked: string[] = [];
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'node') picked.push(id);
    else if (sel && r.type === 'sticker') {
      const on = (r.content as StickerContent).node;
      if (s.records[on]?.type === 'node') picked.push(on);
      else gone.push(on);
    } else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not a node. Give node ids in records; each node goes with everything under it`);
  }
  if (picked.length === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected ${payload?.stickers?.length ? 'nodes or the nodes of the selected stickers' : 'nodes'} were removed since: ${gone.join(', ')}. Export the whole tree, or give node ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no node or sticker. Select nodes on the screen, give node ids in records, or leave scope out for the whole tree');
  }
  const set = new Set(picked);
  const order = new Map(subtree(s, root.id).map((id, i) => [id, i]));
  const at = (id: string) => order.get(id) ?? order.size;
  return [...set].filter((id) => !ancestors(s, id).some((a) => set.has(a))).sort((a, b) => at(a) - at(b) || (a < b ? -1 : 1));
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  const root = rootOf(s);
  if (!root) throw new Reject('INVALID_STATE', 'The tree is empty. There is nothing to export');
  const item = (id: string): TreeItem => {
    const memos = stickersOf(s, id).map((x) => (x.content as StickerContent).memo);
    return { id, title: node(s, id).title, ...(memos.length ? { stickers: memos } : {}), children: childrenOf(s, id).map((k) => item(k.id)) };
  };
  const roots = exportRoots(s, root, req?.scope ?? null).map(item);
  const missing: Array<[number, string]> = [
    [sequencesOf(s).length, 'playback sequences'],
    [recordingsOf(s).length, 'recordings'],
    [orphanStickers(s).length, 'stickers left on removed nodes'],
  ];
  return { shape: 'tree', fields: EXPORT_FIELDS, roots, notIncluded: missing.filter(([n]) => n > 0).map(([n, what]) => ({ what, count: n })) };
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
function flatItems(roots: TreeItem[]): TreeItem[] {
  const out: TreeItem[] = [];
  const walk = (list: TreeItem[]) => {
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
 * - append: 뿌리 아래. under: at 의 노드 아래. replace: 뿌리와 그 이름은 두고 그 아래 노드를 모두 지운 뒤 뿌리 아래.
 *   트리가 비어 있으면(append 와 replace) 데이터의 뿌리 하나가 트리의 뿌리가 된다. 뿌리가 여럿이면 거절한다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 노드의 이름을 고친다. append 와 under 에서는 그 자리에 두고,
 *   replace 에서는 데이터의 자리로 옮긴다.
 * - 스티커는 options.keepStickers 일 때만 붙이고, 아니면 dropped 에 적는다(마인드맵과 같다).
 */
function importData(s: S, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string }; options?: Record<string, unknown> } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'tree' && d.shape !== 'list') throw new Reject('INVALID_INPUT', `The tree takes tree or list data, not ${d.shape}`);
  const tree = d.shape === 'tree';
  const roots: TreeItem[] = tree ? (d.roots as TreeItem[]) : (d.items as TreeItem[]).map((x) => ({ id: x.id, title: x.title }));
  const mode = input.instructions?.place?.mode ?? 'append';
  const keepStickers = input.instructions?.options?.keepStickers === true;
  const imported = ctx?.imported ?? {};
  const st = stepper(s);
  const top = rootOf(s);
  let anchor: string | null;
  if (mode === 'under') {
    const at = input.instructions?.place?.at;
    if (typeof at !== 'string' || s.records[at]?.type !== 'node') throw new Reject('INVALID_INPUT', `place.at must be a node id of this tree${typeof at === 'string' ? `; ${at} is not` : ''}`);
    anchor = at;
  } else if (top) anchor = top.id;
  else if (!tree) throw new Reject('INVALID_INPUT', 'The tree is empty. Write the root first (node.add without parent), then import the list under it');
  else if (roots.length !== 1) throw new Reject('INVALID_INPUT', `The tree is empty, so the one root of the data becomes the root of the tree, but the data has ${many(roots.length, 'root')}. Select one subtree with select, or write the root first`);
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
  // replace: 남길 노드(뿌리와 앞서 들인 노드)를 품지 않은 가지는 먼저 지운다. 품은 가지는 남길 노드를 옮긴 뒤에 지운다
  const keep = new Set([...(top ? [top.id] : []), ...taken]);
  const holds = new Set<string>();
  if (mode === 'replace' && top) {
    for (const k of taken) for (const a of ancestors(s, k)) holds.add(a);
    const clear = (id: string) => {
      for (const k of childrenOf(st.state, id)) {
        if (keep.has(k.id) || holds.has(k.id)) clear(k.id);
        else st.run('node.remove', { node: k.id });
      }
    };
    clear(top.id);
  }

  const ids: Record<string, string> = {};
  let added = 0;
  const put = (x: TreeItem, parent: string | null) => {
    const rec = kept.get(x.id);
    let at: string;
    if (rec) {
      const c = node(st.state, rec);
      if (x.title.trim() !== c.title) st.run('node.update', { node: rec, title: x.title }, x.id);
      if (mode === 'replace' && parent !== null && c.parent !== null) st.run('node.move', { node: rec, parent }, x.id);
      at = rec;
    } else {
      at = st.run('node.add', { ...(parent !== null ? { parent } : {}), title: x.title }, x.id);
      added += 1;
    }
    ids[x.id] = at;
    for (const k of x.children ?? []) put(k, at);
  };
  for (const r of roots) put(r, anchor);
  if (mode === 'replace' && top) for (const h of [...holds].sort()) if (!keep.has(h) && st.state.records[h]?.type === 'node') st.run('node.remove', { node: h });
  const removed = [...before].filter((id) => !st.state.records[id]).length;

  // 스티커. 메모 id 만 받고, 그 노드에 이미 붙은 메모는 다시 붙이지 않는다
  const dropped: ExchangeNote[] = [];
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
        if (all(st.state, 'sticker').some((r) => (r.content as StickerContent).memo === memo && (r.content as StickerContent).node === ids[x.id])) continue;
        st.run('sticker.add', { memo, node: ids[x.id] }, x.id);
        attached += 1;
      }
    }
    if (notMemo) dropped.push({ what: 'stickers', count: notMemo, note: 'Not memo ids of this work (such as memo3)' });
  }

  const where = anchor === null ? 'with the one root as the root of the tree' : `under ${label(s, anchor)}`;
  const parts = [`Imported ${many(items.length, 'item')} into the tree ${where}: ${many(added, 'new node')}`];
  if (kept.size) parts.push(`${many(kept.size, 'node')} imported before kept and updated`);
  if (removed) parts.push(`${many(removed, 'node')} removed`);
  if (attached) parts.push(`${many(attached, 'sticker')} attached`);
  return { changes: st.changes, summary: `${parts.join(', ')}.`, dropped, ids };
}

const TITLE_SPEC: ImportFieldSpec = { type: 'text', required: true, about: 'Node name' };
const UNDER_SPEC = { about: 'Under the node given in at', at: 'required' as const };
const EMPTY_NOTE = 'If the tree is empty, the one root of the data becomes the root of the tree';

const DATA: DataDeclaration = {
  exports: { shape: 'tree', summary: 'The tree: the root, or the picked nodes as roots, each with everything under it. A picked sticker stands for the node it is on', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'tree',
      summary: 'Each item becomes a node under its parent; the roots of the data go under the place. Items imported before from the same screen are updated instead of added again',
      fields: {
        title: TITLE_SPEC,
        stickers: { type: 'ids', about: 'Memo ids of this work (memo3). Attached as stickers only with options.keepStickers' },
      },
      place: {
        append: { about: `Under the root of the tree. ${EMPTY_NOTE}` },
        under: UNDER_SPEC,
        replace: { about: `Removes every node under the root, keeps the root and its name, and puts the roots of the data under it. ${EMPTY_NOTE}` },
      },
      options: { keepStickers: { type: 'boolean', about: 'Attach the memos in stickers to the nodes as stickers. Ask the person first' } },
      example: { place: { mode: 'append' } },
    },
    {
      shape: 'list',
      summary: 'Each item becomes a node, in order. Items imported before from the same screen are updated instead of added again',
      fields: { title: TITLE_SPEC },
      place: { append: { about: 'Under the root of the tree. The tree must have one' }, under: UNDER_SPEC },
      example: { place: { mode: 'append' } },
    },
  ],
};

const AI_GUIDE = [
  'This screen splits nodes that have only a name into a tree. You add stickers to nodes to write down thoughts.',
  'Write the topic the person gave as the name of the root, in the meaning you understood, and split it into nodes under the root. The person can add, move and remove nodes at any time. Do not hold on to the shape you made first.',
  'A node has only a name. Do not write explanations, reasons, things to do or questions in a node. Add them as stickers.',
  'The body of a sticker is a memo in the core memo box, and the sticker itself has no text. To put a memo that is already in the memo box on a node, give its memo id (memo3) as memo in sticker.add. Do not make a new memo with the same text as a copy. To write a new thought and add it, make the memo with core.memo.add in the same request (give a $name with as), and give that $name as memo in sticker.add. You can send several sticker.add in one request to sort several memos at once. The same memo can go on other nodes too, but not twice on the same node.',
  'Ask the person before you add or remove a sticker. Stickers are never added or removed automatically. When a sticker is removed, its memo stays in the memo box. To change part of a memo, use core.memo.edit with the exact text. Use core.memo.update only to rewrite the whole memo.',
  'When a node is removed, the stickers on it stay and point to the removed node. If a sticker will be used again, move it to another node with sticker.attach. If not, ask the person and remove it.',
  'Write content in the language the person uses.',
  'How to read this screen: read it as text with read_concept. The picture is always one node per row, indented under its parent, so the text already shows the whole structure, and only the text gives the ids for your next operation, the stickers and the playback sequences and recordings. Use read_image only to check how a saved picture looks: before the person puts it in a slide, when node names are long and may wrap, or when the person asks how it looks. A picture costs input in proportion to its size, and read_image always draws the whole tree, so a large tree costs more as a picture. read_image with a playback sequence shows only its last picture; read the steps and timing as text. This screen has no read_content.',
  'For a narrowed read, use a node id as scope.',
  'When the person selects nodes or stickers on the screen and sends them with words, read them with read_selection. The description is the tree the person sees now. If a node was collapsed when the person selected it, the person spoke without seeing the nodes under it. A selected sticker gives its memo id and its node; read the memo text with read_memos.',
  'The tree can also play by itself. A playback sequence is a list of steps (unfold, fold, move the view, wait), and it is saved as a moving SVG file to put in a slide. The moving picture is the same picture as the saved still SVG: one node per row, indented under its parent, and the rows below move up when a branch is folded. The person records on the screen what to unfold and fold, and sends you the recording; you read it with read_selection and write a playback sequence with sequence.add so that it plays smoothly. You can also write one from the words of the person alone. The tree screen has no zoom. While recording, the person moves the view with "Focus here" on a row and "Show all", and the recording writes each as a box; replace a box with a node target ({ "node": id, "with": "branch" }) or "all" where the box covers the same rows. In a sequence, "folded" and the node of unfold and fold are node ids. Folding the root hides everything under it, and folding a node without nodes under it does nothing. Change a sequence with sequence.update, giving only the fields that change. Keep the recording unless the person asks you to remove it. A full read lists the playback sequences and the recordings. Stickers are not drawn in the moving picture.',
  'When the person wants a moving picture, tell them how to record it: the record button on the screen records what they unfold and fold and where they move the view with "Focus here" and "Show all", and clicking it again stops and sends the recording to you. They can also tell you the order in words. When the person wants the file, save it yourself with save_output and the view { "sequence": id } (add "transparent": true for no background). Then tell the person that it is in the Saved files list of the Outputs tab, where they can download it or put it in a slide. The person can also save it with the save button of the playback sequence in the side panel.',
  'Moving data to and from other screens: export_data gives a tree of nodes with title and stickers (memo ids). import_data takes a tree or a list whose items have this tree\'s fields: title (required) and stickers. Give map for a field with another name (such as name or label to title). Place the items under the root (append), under a node id given in at (under), or replace every node under the root (replace, tree only); an empty tree takes one root as its root. Stickers are attached only with options.keepStickers, after asking the person. Importing again from the same screen updates the nodes made before instead of adding new ones.',
].join(' ');
const FULL_GUIDE = `${AI_GUIDE}\n\n${SEQUENCE_GUIDE}`;
/** 보기의 transparent 칸(rawdev 2026-11-26). 움직이는 SVG 와 멈춘 그림에서 같은 뜻이다. */
const TRANSPARENT_INPUT = 'true for a transparent background; white if left out';

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Tree',
  aiGuide: FULL_GUIDE,
  data: DATA,
  views: [
    {
      summary: 'The moving SVG of one playback sequence. A still image cannot play, so read_image shows the last picture of the sequence.',
      input: { sequence: 'Playback sequence id', transparent: TRANSPARENT_INPUT },
      example: { sequence: 'sq1' },
    },
    {
      summary: 'The still picture of the whole tree on a transparent background. Leave view out for the white background.',
      input: { transparent: TRANSPARENT_INPUT },
      example: { transparent: true },
    },
  ],
  markGuide: 'A node name is plain text. Do not use marks in the text. For something new made in the same request, give a $name with "as" and point to it in the input of other operations.',
  operations: [
    {
      op: 'node.add',
      input: { parent: 'Parent node id or $name. Leave it out only when making the root', after: 'Id of the previous sibling. null for the front, leave it out for the end', title: 'Name' },
      summary: 'Makes a node. There is only one root',
      example: [
        { op: 'node.add', as: '$root', input: { title: 'First release' } },
        { op: 'node.add', input: { parent: '$root', title: 'Installer' } },
      ],
    },
    { op: 'node.update', input: { node: 'Node id', title: 'New name' }, summary: 'Changes the name. The id stays the same' },
    { op: 'node.move', input: { node: 'Node id', parent: 'New parent node id', after: 'Id of the previous sibling. null for the front, leave it out for the end' }, summary: 'Moves a node under another parent or within the same parent. The id stays the same' },
    { op: 'node.remove', input: { node: 'Node id' }, summary: 'Removes a node and everything under it. Stickers that were on it stay. The root cannot be removed' },
    {
      op: 'sticker.add',
      input: { memo: 'Memo id from the memo box (memo3), or the $name of a memo made with core.memo.add in the same request', node: 'Id or $name of the node to add it to' },
      summary: 'Adds a sticker to a node. Add a memo that already exists, or make a new memo in the same request and add it. Ask the person first',
      example: [
        { op: 'sticker.add', input: { memo: 'memo3', node: 'n2' } },
        { op: 'sticker.add', input: { memo: 'memo7', node: 'n4' } },
        { op: 'core.memo.add', as: '$m', input: { text: 'We do not know yet if the installer needs a signature' } },
        { op: 'sticker.add', input: { memo: '$m', node: 'n2' } },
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
        width: `Width of the moving picture in pixels. ${TREE_SEQ_SIZE.width} if left out`,
        height: `Height of the moving picture in pixels. ${TREE_SEQ_SIZE.height} if left out`,
      },
      summary: 'Writes a playback sequence: the tree unfolds, folds and moves the view by itself in this order. A step whose node does not exist is skipped and reported',
      example: [
        {
          op: 'sequence.add',
          input: {
            name: 'Installer first',
            start: { folded: ['n2', 'n4'], view: 'all' },
            steps: [
              { do: 'wait', seconds: 1 },
              { do: 'view', target: { node: 'n2', with: 'branch' } },
              { do: 'unfold', node: 'n2', together: true },
              { do: 'wait', seconds: 2 },
              { do: 'view', target: 'all', seconds: 1.2 },
              { do: 'unfold', node: 'n4', together: true },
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

// --- 출력: 트리 전체를 SVG 파일 하나로 ---
// 홈페이지나 발표 자료에 넣는 그림이다. 코어는 script, foreignObject, on* 속성, 바깥 주소가 든 SVG 를 받지 않으므로 쓰지 않는다.
// 스티커는 그리지 않는다. 글이 코어의 메모에 있어 논리는 모른다(마인드맵과 같다). 접어 둔 것은 화면만 알므로 모두 펼쳐 그린다.
// 배치와 상자, 이음선은 src/layout.js 에 있다. 재생 순서의 움직이는 그림(view 의 sequence)도 같은 배치로 그린다.
// 바탕은 흰색이다. view 의 transparent 가 true 면 바탕을 깔지 않아 투명하다(rawdev 2026-11-26 "저장할 때 고르게"). 마인드맵, 작업 트리와 같다.

const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';
const xml = treeXml;
/** 파일 이름에 쓰지 못하는 글자를 바꾼다. */
const fileSafe = (v: string, max: number) => [...v].slice(0, max).join('').replace(/[\/:*?"<>|]/g, '_');

/** 트리를 위에서 아래로 읽는 차례대로, 한 줄에 노드 하나씩 들여 쓴 그림으로 만든다. transparent 면 흰 바탕을 깔지 않는다. */
export function treeSvg(s: S, rootId: string, meta: string, transparent = false): { content: string; nodes: number } {
  const { rows, width, height } = treeLayout(layoutNodes(s), rootId, []);
  const at = new Map(rows.map((r) => [r.id, r]));
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif">`);
  out.push(`<!-- ${xml(meta).replace(/--/g, '- -')} -->`);
  if (!transparent) out.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);
  // 이음선: 부모 상자 아래에서 내려와 자식 상자의 가운데 높이로 꺾인다
  for (const r of rows) {
    if (r.parent === null) continue;
    out.push(`<path d="${treeEdgeD(at.get(r.parent)!, r)}" ${TREE_EDGE_ATTRS}/>`);
  }
  for (const r of rows) out.push(...treeNodeSvg(r, r.x, r.y));
  out.push('</svg>');
  return { content: `${out.join('\n')}\n`, nodes: rows.length };
}

/** 재생 순서 하나의 움직이는 SVG. 공통 모듈이 스크립트 없는 SVG 하나로 만든다(마인드맵과 같다). */
function renderSequence(s: S, root: RecordValue, view: Record<string, unknown>, revision: string | undefined) {
  if (typeof view.sequence !== 'string' || view.sequence === '') return { error: 'INVALID_INPUT' as const, summary: 'view.sequence must be the id of a playback sequence (for example sq1). Leave view out for the still picture' };
  const r = s.records[view.sequence];
  if (r?.type !== 'sequence') return { error: 'TARGET_NOT_FOUND' as const, summary: `Cannot find playback sequence ${view.sequence}. The playback sequences are: ${sequencesOf(s).map((x) => x.id).join(', ') || 'none'}` };
  const c = seqOf(r);
  const { world, draw } = partsOf(s, { width: c.width, height: c.height });
  // 공통 모듈은 background 가 없으면 바탕 네모를 그리지 않는다(투명)
  if (view.transparent === true) delete draw.background;
  const made = animatedSvg(c.play, world, draw);
  if (!made.ok) return { error: 'INVALID_STATE' as const, summary: `Playback sequence ${r.id} cannot be played: ${made.error}` };
  const meta = `${PACKAGE_ID} ${VERSION}${revision ? `; revision ${revision}` : ''}; sequence ${r.id}`;
  const at = made.svg.indexOf('>') + 1;
  const title = (root.content as NodeContent).title;
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${fileSafe(`${title}-${c.name}`, 60)}.svg`,
    content: `${made.svg.slice(0, at)}\n<!-- ${xml(meta).replace(/--/g, '- -')} -->${made.svg.slice(at)}`,
    basis: { root: root.id, revision: revision ?? null, sequence: r.id, seconds: made.seconds, skipped: made.skipped },
  };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `The tree has one output format, svg (it does not make ${String(req?.format)})` };
  const root = rootOf(s);
  if (!root) return { error: 'INVALID_STATE' as const, summary: 'The tree is empty. Write the root topic first' };
  let transparent = false;
  if (req?.view !== undefined && req?.view !== null) {
    if (typeof req.view !== 'object' || Array.isArray(req.view)) return { error: 'INVALID_INPUT' as const, summary: 'view must be an object such as { "sequence": "sq1" }' };
    const view = req.view as Record<string, unknown>;
    if (view.transparent !== undefined && typeof view.transparent !== 'boolean') return { error: 'INVALID_INPUT' as const, summary: `view.transparent must be true or false (got ${JSON.stringify(view.transparent)}). Leave it out for a white background` };
    // transparent 만 주면 멈춘 그림이다. 그 밖에는 재생 순서의 움직이는 그림이고, sequence 가 없거나 틀리면 거절한다
    if (view.sequence !== undefined || view.transparent === undefined) return renderSequence(s, root, view, req.revision);
    transparent = view.transparent === true;
  }
  const title = node(s, root.id).title;
  const svg = treeSvg(s, root.id, `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`, transparent);
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${[...title].slice(0, 40).join('').replace(/[\/:*?"<>|]/g, '_')}.svg`,
    content: svg.content,
    basis: { root: root.id, revision: req?.revision ?? null, nodes: svg.nodes },
  };
}

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

export interface TreeLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

const logic: TreeLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations with describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 빈칸으로 잇는다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const out = handler(state, op.input ?? {}, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'The tree does not make an output rewritten by the AI. The tree becomes an SVG file through renderOutput' }),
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
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
  describeSelection,
  renderOutput,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
