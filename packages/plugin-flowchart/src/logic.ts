// 순서도의 논리(docs/ko/plugins/flowchart.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 노드(종류와 글)를 화살표로 잇는 흐름을 AI 가 쓰고, 화면은 그것을 층으로 나눠 자동으로 배치해 그린다. 노드의 위치는 저장하지 않는다.
// 종류는 정해진 목록으로 막지 않는다(코드 보기의 언어와 같은 생각). 흔한 다른 이름은 저장할 때 바꾸고, 모르는 이름은 그대로 둔다.
// AI 는 Mermaid flowchart 글 한 덩어리로 넣을 수 있고(flow.mermaid), 범위 "mermaid" 로 읽어 고쳐 다시 넣는다. key 가 같은 노드는 id 가 이어진다.
// 상자에는 메모함의 메모를 스티커로 붙인다(sticker, 마인드맵과 같다). 화살표에는 붙이지 않고, 저장하는 그림에는 그리지 않는다(rawdev 2026-12-17).
// 사람이 화면에서 접고 펴고 확대한 것을 녹화하면(recording), AI 가 다듬은 재생 순서(sequence)를 써서 저절로 움직이는 SVG 로 저장한다(설계 12절).
// SDK 의 PluginLogic 밖에서 코어가 있으면 부르는 함수 둘(032 30절):
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.flowchart/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision, view }): 지금 순서도 전체를 SVG 파일로 만든다. view 의 sequence 를 주면 그 재생 순서의 움직이는 SVG 다.
import type {
  CallContext,
  DataDeclaration,
  Description,
  ExchangeData,
  ExchangeNote,
  ExportRequest,
  ImportContext,
  ImportFieldSpec,
  ImportOk,
  PlanResult,
  PluginLogic,
  ProjectResult,
  StateSnapshot,
  Violation,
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
} from '@aic/plugin-sdk/sequence';
import {
  FC_FILE_COLORS,
  FC_KINDS,
  FC_SEQ_PREFIX,
  FC_SEQ_SIZE,
  FC_UNKNOWN_COLORS,
  fcFold,
  fcKindName,
  fcLabelRows,
  fcLayout,
  fcSequenceParts,
  fcShapePaths,
  fcTagRow,
  fcTextRows,
  type FlowFold,
  type FlowLayout,
} from './layout.js';
import { formatMermaid, parseMermaid } from './mermaid.ts';
import {
  DIRECTION_WORD,
  LINES,
  MAX_EDGE_LABEL,
  MAX_EDGES,
  MAX_LABEL,
  MAX_MERMAID,
  MAX_NODES,
  MAX_TITLE,
  NODE_ID,
  directionName,
  keyProblem,
  nodeLabel,
  oneLine,
  type Direction,
  type Line,
} from './rules.ts';

const PACKAGE_ID = 'aic.flowchart';
const VERSION = '0.5.0';
export const SELECTION_FORMAT = 'aic.flowchart/selection-1';
const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';
// 재생 순서와 녹화의 한도는 마인드맵과 같다
const MAX_NAME = 80;
const MAX_SEQUENCES = 30;
const MAX_RECORDINGS = 20;
/** 녹화 하나에 담는 사건의 수. 화면은 끌기와 휠을 한 번의 보는 곳 바꾸기로 줄여 적는다. */
const MAX_RECORDING_EVENTS = 2000;
const MIN_SIDE = 160;
const MAX_SIDE = 3840;

export interface ChartContent {
  title: string;
  direction: Direction;
}
export interface NodeContent {
  /** 작업 안에서 겹치지 않는 짧은 이름. Mermaid 글의 노드 이름이다. */
  key: string;
  /** 종류 이름. 정해진 목록으로 막지 않는다. */
  kind: string;
  /** 상자에 보이는 글. 줄 바꿈을 지킨다. */
  label: string;
}
export interface EdgeContent {
  from: string;
  to: string;
  label: string;
  line: Line;
}
/** 스티커에는 글이 없다. 메모 id 로 코어에 물어 가져온다. node 는 붙은 상자다(마인드맵과 같다). 화살표에는 붙이지 않는다(rawdev 2026-12-17). */
export interface StickerContent {
  memo: string;
  node: string;
}
/**
 * 재생 순서(@aic/plugin-sdk/sequence). 접기, 펴기, 보는 곳 옮기기를 정해 둔 차례대로 저절로 움직이는 그림 하나다(마인드맵과 같다).
 * play 는 검사를 거쳐 빠진 칸을 채운 모양이고, 노드 자리는 모두 노드 id 다(key 는 저장할 때 id 로 바꾼다). width 와 height 는 그림의 크기(픽셀)다.
 * 방향은 담지 않는다. 그릴 때의 순서도 방향으로 그린다.
 */
export interface SequenceContent {
  name: string;
  width: number;
  height: number;
  play: CheckedSequence;
}
/** 사람이 화면에서 녹화한 것. AI 가 읽고 다듬어 재생 순서로 쓴다. direction 은 녹화를 저장할 때의 순서도 방향이다(네모 좌표가 그 방향의 배치다). */
export interface RecordingContent {
  name: string;
  direction: Direction;
  recording: { start: { folded: string[]; view: CheckedViewTarget }; events: Recording['events'] };
}
/** 화면이 그리는 데이터. 배치는 화면이 layout.js 와 같은 글로 계산한다(접어 둔 곳은 화면만 안다). */
export interface ScreenData {
  title: string;
  direction: Direction;
  nodes: Array<{ id: string } & NodeContent>;
  edges: Array<{ id: string } & EdgeContent>;
  stickers: Array<{ id: string } & StickerContent>;
  sequences: Array<{ id: string } & SequenceContent>;
  recordings: Array<{ id: string } & RecordingContent>;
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
const all = (s: S, type: string) => Object.values(s.records).filter((r) => r.type === type);
/** 만든 차례. 진짜 id(n3)는 번호로, 같은 요청에서 만든 임시 이름은 그 뒤에 놓는다. */
const idKey = (id: string): [number, number, number] => {
  if (id.startsWith('$')) {
    const m = /^\$~(\d+)\.(\d+)$/.exec(id);
    return m ? [1, Number(m[1]), Number(m[2])] : [1, -1, 0];
  }
  return [0, Number(id.replace(/\D/g, '')) || 0, 0];
};
const byId = (a: RecordValue, b: RecordValue) => {
  const x = idKey(a.id);
  const y = idKey(b.id);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const nodeOf = (r: RecordValue) => r.content as NodeContent;
const edgeOf = (r: RecordValue) => r.content as EdgeContent;
const nodesOf = (s: S) => all(s, 'node').sort(byId);
const edgesOf = (s: S) => all(s, 'edge').sort(byId);
const chartOf = (s: S) => all(s, 'chart').sort(byId)[0];
const chartContent = (s: S): ChartContent => {
  const c = chartOf(s)?.content as Partial<ChartContent> | undefined;
  return { title: typeof c?.title === 'string' ? c.title : '', direction: directionName(c?.direction) ?? 'TB' };
};
/** "1 node", "2 nodes" 처럼 수와 낱말을 적는다. */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** 글의 줄 바꿈은 Mermaid 처럼 <br> 로 적는다. */
const shown = (label: string) => label.replace(/\n/g, '<br>');
/** 화살표의 끝 노드를 적는 이름: id 와, id 와 다르면 key. */
const nameOf = (s: S, id: string) => {
  const r = s.records[id];
  if (r?.type !== 'node') return id;
  const k = nodeOf(r).key;
  return k === id ? id : `${id} ${k}`;
};

function need(s: S, id: unknown, type: string, what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `An id is required for ${what}`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id} (${what})`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not ${what}`);
  return r;
}

/**
 * 노드를 id 나 key 로 찾는다. 노드 id 를 먼저 보고, 그다음 key 다. 재생 순서와 녹화의 id(sq1, rec1)는 key 로 쓸 수 있으므로,
 * 노드가 아닌 record 의 id 와 같은 글은 key 로 찾은 뒤에야 거절한다(화살표와 chart 의 id 꼴은 key 가 되지 못한다).
 */
function nodeRef(s: S, v: unknown, what: string): RecordValue {
  if (typeof v !== 'string' || v === '') throw new Reject('INVALID_INPUT', `Give ${what} as a node id (n3) or a key`);
  const r = s.records[v];
  if (r?.type === 'node') return r;
  const hit = nodesOf(s).find((x) => nodeOf(x).key === v);
  if (hit) return hit;
  if (r) throw new Reject('INVALID_INPUT', `${v} is a ${r.type}, not a node (${what})`);
  throw new Reject('TARGET_NOT_FOUND', `Cannot find node ${v} (${what}). Give a node id or a key from read_concept`);
}

// --- 스티커(마인드맵과 같다). 메모함의 메모를 상자에 붙인다. 화살표에는 붙이지 않는다 ---

const MEMO_ID = /^memo\d+$/;
const stickerOf = (r: RecordValue) => r.content as StickerContent;
const stickersOn = (s: S, nodeId: string) => all(s, 'sticker').filter((r) => stickerOf(r).node === nodeId).sort(byId);
/** 지워진 상자에 붙어 남은 스티커. */
const orphanStickers = (s: S) => all(s, 'sticker').sort(byId).filter((x) => s.records[stickerOf(x).node]?.type !== 'node');
/** 붙은 상자가 지워진 스티커의 수. 지우는 요약에 적어 AI 가 sticker.attach 로 옮기게 한다. */
const orphanNote = (n: number) => (n ? `${count(n, 'sticker')} ${n === 1 ? 'remains' : 'remain'} on deleted boxes; move ${n === 1 ? 'it' : 'them'} with sticker.attach or ask the person` : '');

/**
 * 스티커의 메모. 메모함에 있는 메모의 id(memo3)나, 같은 요청에서 core.memo.add 로 만드는 메모의 임시 이름($이름)을 받는다(마인드맵과 같다).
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
  if (s.records[m]) throw new Reject('INVALID_INPUT', `${m} is a ${s.records[m].type} of this flowchart. Give the temporary name of a memo`);
  return m;
}

/** 스티커를 붙일 상자. id 나 key 로 찾는다. 화살표는 따로 거절한다. */
function stickerNode(s: S, v: unknown): RecordValue {
  if (typeof v === 'string' && s.records[v]?.type === 'edge') throw new Reject('INVALID_INPUT', `${v} is an edge. Stickers attach to boxes (nodes) only. Attach it to a box at one end, or point to the edge with core.link.add`);
  return nodeRef(s, v, 'the box to attach to');
}

/** 같은 메모를 같은 상자에 두 번 붙이지 않는다. 다른 상자에는 붙여도 된다. */
function noTwin(s: S, memo: string, target: string, self?: string): void {
  const twin = all(s, 'sticker').find((x) => x.id !== self && stickerOf(x).memo === memo && stickerOf(x).node === target);
  if (twin) throw new Reject('INVALID_INPUT', `Memo ${memo} is already attached to node ${nameOf(s, target)} as sticker ${twin.id}`);
}

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다.
function notTemp(t: string, ctx: CallContext): string {
  if (t !== '' && ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

function labelInput(v: unknown, ctx: CallContext): string {
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'Give label, the text in the box. Empty text is allowed');
  const t = nodeLabel(v);
  if ([...t].length > MAX_LABEL) throw new Reject('INVALID_INPUT', `The text in a box can be up to ${MAX_LABEL} characters. Split the step into several nodes`);
  return notTemp(t, ctx);
}

function edgeLabelInput(v: unknown, ctx: CallContext): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'The name of an edge (label) must be text. Leave it out if there is no name');
  const t = oneLine(v);
  if ([...t].length > MAX_EDGE_LABEL) throw new Reject('INVALID_INPUT', `The name of an edge can be up to ${MAX_EDGE_LABEL} characters`);
  return notTemp(t, ctx);
}

/** 종류. 돌려주는 것은 [저장할 이름, 바꾸기 전 이름이 달랐으면 그 이름]. */
function kindInput(v: unknown): [string, string | null] {
  const kind = fcKindName(v);
  if (kind === null) throw new Reject('INVALID_INPUT', `The kind must be a short name: lowercase letters, digits and -, up to 30 characters. The screen knows ${FC_KINDS.join(', ')}; other names are kept and drawn as a process box`);
  const said = typeof v === 'string' ? v.trim() : '';
  return [kind, said !== kind ? said : null];
}

function lineInput(v: unknown): Line {
  if (typeof v !== 'string' || !LINES.includes(v as Line)) throw new Reject('INVALID_INPUT', `line must be one of ${LINES.join(', ')}`);
  return v as Line;
}

/** 새 key 나 바꾸는 key. 겹치지 않는지 보고, 노드 id 꼴(n12)은 그 노드 자기의 id 일 때만 받는다. */
function keyInput(s: S, v: unknown, self: string | null): string {
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'key must be text: English letters, digits, _ and -');
  const key = v.trim();
  const problem = keyProblem(key);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  if (NODE_ID.test(key) && key !== self) throw new Reject('INVALID_INPUT', `A key shaped like a node id (${key}) is always that node's own id. Leave key out, or use another name`);
  const twin = nodesOf(s).find((r) => r.id !== self && nodeOf(r).key === key);
  if (twin) throw new Reject('INVALID_INPUT', `Node ${twin.id} already has the key "${key}". Keys are unique in the chart`);
  return key;
}

const kindNote = (said: string | null, kind: string) => (said ? ` (kind "${said}" is saved as ${kind})` : '');
const nodeText = (c: NodeContent) => `[${c.kind}]${c.label ? ` ${shown(c.label)}` : ''}`;
const edgeText = (s: S, c: EdgeContent) => `${nameOf(s, c.from)} -> ${nameOf(s, c.to)}${c.label ? `: ${c.label}` : ''}${c.line !== 'solid' ? ` [${c.line}]` : ''}`;

// --- 재생 순서와 녹화(설계 12절). 조작, 한도, 읽는 글은 마인드맵과 같고, 노드 자리에 key 를 받는 것과 접기의 뜻이 순서도의 것이다 ---

const seqOf = (r: RecordValue) => r.content as SequenceContent;
const recOf = (r: RecordValue) => r.content as RecordingContent;
const sequencesOf = (s: S) => all(s, 'sequence').sort(byId);
const recordingsOf = (s: S) => all(s, 'recording').sort(byId);
const flowInput = (s: S) => ({
  nodes: nodesOf(s).map((r) => ({ id: r.id, ...nodeOf(r) })),
  edges: edgesOf(s).map((r) => ({ id: r.id, ...edgeOf(r) })),
});

/** 지금 순서도의 다 편 배치와 접기. 큰 순서도는 배치에 시간이 걸리므로 한 번의 부름에서 한 번만 계산해 여러 재생 순서가 같이 쓴다. */
interface Picture {
  m: FlowLayout;
  fold: FlowFold;
}
function pictureOf(s: S): Picture {
  const f = flowInput(s);
  const m = fcLayout(f.nodes, f.edges, chartContent(s).direction);
  return { m, fold: fcFold(m) };
}
/** 재생 순서 모듈의 world 와 draw. transparent 면 흰 배경 네모를 그리지 않는다. */
const partsOf = (p: Picture, size?: { width: number; height: number }, transparent = false) => fcSequenceParts(p.m, size, transparent, p.fold);

const secs = (v: number) => `${Math.round(v * 100) / 100} s`;
/** 읽는 글에 적는 노드의 글. 길면 자른다. */
const brief = (label: string) => {
  const t = label.replace(/\s+/g, ' ').trim();
  return [...t].length > 60 ? `${[...t].slice(0, 60).join('')}…` : t;
};
const nameOfNode = (s: S, id: string) => {
  const r = s.records[id];
  if (r?.type !== 'node') return `${id} (no such node)`;
  const n = nodeOf(r);
  return `${nameOf(s, id)} (${n.label ? brief(n.label) : `[${n.kind}]`})`;
};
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
  const t = notTemp(oneLine(v), ctx);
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

/**
 * 재생 순서와 녹화의 노드 자리 하나. 노드 id 는 그대로, key 는 그 노드의 id 로 바꾼다(다른 조작의 from, to, node 와 같다).
 * 화살표처럼 노드가 아닌 record 의 id 와 화살표 이름의 가짜 노드 id 는 접거나 볼 수 없으므로 거절한다. 모르는 글은 그대로 두어
 * 공통 모듈이 건너뛴다고 알린다(노드가 지워질 수 있다). 글이 아니면 그대로 두어 공통 모듈이 거절한다.
 */
function nodeIdOf(s: S, v: unknown, where: string): unknown {
  if (typeof v !== 'string' || v === '') return v;
  const r = s.records[v];
  if (r?.type === 'node') return v;
  const hit = nodesOf(s).find((x) => nodeOf(x).key === v);
  if (hit) return hit.id;
  if (r) throw new Reject('INVALID_INPUT', `${where}: ${v} is a ${r.type}, not a node. Give a node id or a key`);
  if (v.startsWith(FC_SEQ_PREFIX)) throw new Reject('INVALID_INPUT', `${where}: ${v} is not a node. Give a node id or a key`);
  return v;
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 시작 상태 { folded, view } 의 노드 자리를 nodeIdOf 로. 모양이 틀린 것은 그대로 두어 공통 모듈이 거절한다. */
function startIds(s: S, start: unknown): unknown {
  if (!isObj(start)) return start;
  const out: Record<string, unknown> = { ...start };
  if (Array.isArray(start.folded)) out.folded = start.folded.map((x, i) => nodeIdOf(s, x, `start.folded[${i}]`));
  if (isObj(start.view) && 'node' in start.view) out.view = { ...start.view, node: nodeIdOf(s, start.view.node, 'start.view.node') };
  return out;
}
function stepIds(s: S, steps: unknown): unknown {
  if (!Array.isArray(steps)) return steps;
  return steps.map((st, i) => {
    if (!isObj(st)) return st;
    if (st.do === 'view' && isObj(st.target) && 'node' in st.target) return { ...st, target: { ...st.target, node: nodeIdOf(s, st.target.node, `steps[${i}].target.node`) } };
    if ((st.do === 'unfold' || st.do === 'fold') && 'node' in st) return { ...st, node: nodeIdOf(s, st.node, `steps[${i}].node`) };
    return st;
  });
}
/** 검사한 재생 순서. 틀리면 공통 모듈의 영어 문장을 그대로 돌려준다. */
function checked(s: S, value: { start: unknown; steps: unknown; loop?: unknown; hold?: unknown }): CheckedSequence {
  const r = checkSequence({ ...value, start: startIds(s, value.start), steps: stepIds(s, value.steps) });
  if (!r.ok) throw new Reject('INVALID_INPUT', r.error);
  return r.sequence;
}
/** 길이와 건너뛰는 단계를 요약에 붙일 글. */
function playNote(p: Picture, c: SequenceContent): string {
  const tl = sequenceTimeline(c.play, partsOf(p, { width: c.width, height: c.height }).world);
  if (!tl.ok) throw new Reject('INVALID_INPUT', tl.error);
  const skipped = tl.skipped.map((k) => `${k.step === 'start' ? 'start' : `step ${k.step + 1}`} (${k.node})`);
  return `${count(c.play.steps.length, 'step')}, ${secs(tl.seconds)}${c.play.loop ? `, repeats after ${secs(c.play.hold)}` : ', plays once'}${skipped.length ? `. Skipped because the node does not exist: ${skipped.join(', ')}` : ''}`;
}
function recordingInput(s: S, input: Record<string, unknown>): RecordingContent['recording'] {
  if (!Array.isArray(input.events)) throw new Reject('INVALID_INPUT', 'A recording needs events, the list the screen wrote');
  if (input.events.length === 0) throw new Reject('INVALID_INPUT', 'The recording is empty. Nothing was unfolded, folded or moved');
  if (input.events.length > MAX_RECORDING_EVENTS) throw new Reject('INVALID_INPUT', `The recording has ${input.events.length} events; the limit is ${MAX_RECORDING_EVENTS}`);
  const events = input.events.map((e, i) => (isObj(e) && (e.do === 'unfold' || e.do === 'fold') && 'node' in e ? { ...e, node: nodeIdOf(s, e.node, `events[${i}].node`) } : e));
  const raw = { start: startIds(s, input.start ?? {}), events };
  const made = sequenceFromRecording(raw);
  if (!made.ok) throw new Reject('INVALID_INPUT', made.error);
  const kept = (events as Recording['events']).map((e) => (e.do === 'view' ? { at: e.at, do: e.do, box: { x: e.box.x, y: e.box.y, w: e.box.w, h: e.box.h } } : { at: e.at, do: e.do, node: e.node }));
  return { start: made.sequence.start, events: kept };
}

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

const OPERATIONS: Record<string, Handler> = {
  'chart.update': (s, input, id, ctx) => {
    if (input.title === undefined && input.direction === undefined) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give title or direction');
    const c = chartContent(s);
    let title = c.title;
    if (input.title !== undefined) {
      if (typeof input.title !== 'string') throw new Reject('INVALID_INPUT', 'title must be text. Empty text removes the title');
      title = notTemp(oneLine(input.title), ctx);
      if ([...title].length > MAX_TITLE) throw new Reject('INVALID_INPUT', `The title can be up to ${MAX_TITLE} characters`);
    }
    let direction = c.direction;
    if (input.direction !== undefined) {
      const d = directionName(input.direction);
      if (!d) throw new Reject('INVALID_INPUT', 'direction must be TB (top to bottom), BT, LR (left to right) or RL. TD is the same as TB');
      direction = d;
    }
    const next: ChartContent = { title, direction };
    const parts: string[] = [];
    if (title !== c.title) parts.push(title ? `title "${c.title}" to "${title}"` : 'title removed');
    if (direction !== c.direction) parts.push(`direction ${DIRECTION_WORD[c.direction]} to ${DIRECTION_WORD[direction]}`);
    const r = chartOf(s);
    const change: Change = r ? { id: r.id, type: 'chart', after: next } : { id: id(0), type: 'chart', prefix: 'chart', after: next };
    return { changes: [change], summary: parts.length ? `Chart: ${parts.join(', ')}` : 'Chart: nothing changed' };
  },
  'node.add': (s, input, id, ctx) => {
    const [kind, said] = input.kind === undefined || input.kind === null ? ['process', null] : kindInput(input.kind);
    const label = labelInput(input.label, ctx);
    // 수만 보므로 차례로 늘어놓지 않는다(들이기처럼 한 번에 많이 더할 때 정렬이 시간의 대부분이다)
    if (all(s, 'node').length >= MAX_NODES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_NODES} nodes`);
    let key = id(0);
    let keyNote = '';
    if (input.key !== undefined && input.key !== null) {
      const want = typeof input.key === 'string' ? input.key.trim() : input.key;
      // 노드 id 꼴의 key 는 그 노드 자기의 id 다. 새 노드의 id 는 아직 모르므로 key 를 빼고 준 것과 같게 한다
      if (typeof want === 'string' && NODE_ID.test(want)) keyNote = `; key ${want} looks like a node id, so the key is the new node's own id`;
      else key = keyInput(s, want, null);
    }
    const content: NodeContent = { key, kind, label };
    // 요약의 임시 이름은 코어가 진짜 id 로 바꾼다. read_changes 만 읽어도 새 노드를 가리킬 수 있게 넣는다
    return {
      changes: [{ id: id(0), type: 'node', prefix: 'n', after: content }],
      summary: `Added node (${id(0)}${key !== id(0) ? `, key ${key}` : ''}) ${nodeText(content)}${kindNote(said, kind)}${keyNote}`,
    };
  },
  'node.update': (s, input, _id, ctx) => {
    const r = nodeRef(s, input.node, 'the node to change');
    const c = nodeOf(r);
    if (input.kind === undefined && input.label === undefined && input.key === undefined) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give kind, label or key');
    const [kind, said] = input.kind === undefined ? [c.kind, null] : kindInput(input.kind);
    const label = input.label === undefined ? c.label : labelInput(input.label, ctx);
    const key = input.key === undefined ? c.key : keyInput(s, input.key, r.id);
    const next: NodeContent = { key, kind, label };
    const parts: string[] = [];
    if (kind !== c.kind) parts.push(`kind ${c.kind} to ${kind}${kindNote(said, kind)}`);
    if (label !== c.label) parts.push(`text "${shown(c.label)}" to "${shown(label)}"`);
    if (key !== c.key) parts.push(`key ${c.key} to ${key}`);
    return { changes: [{ id: r.id, type: 'node', after: next }], summary: parts.length ? `Node ${r.id}: ${parts.join(', ')}` : `Node ${r.id}: nothing changed` };
  },
  // 화살표는 굳은 참조다. 노드를 지우면 거기 닿은 화살표도 같은 요청에서 지운다.
  // 스티커는 자동으로 떨어지지 않는다(999 2.1절, 마인드맵과 같다). 지운 노드에 붙은 스티커는 남아 지워진 노드를 가리킨다
  'node.remove': (s, input) => {
    const r = nodeRef(s, input.node, 'the node to delete');
    const cut = edgesOf(s).filter((x) => edgeOf(x).from === r.id || edgeOf(x).to === r.id);
    const stuck = stickersOn(s, r.id).length;
    return {
      changes: [{ id: r.id, type: 'node', after: null }, ...cut.map((x) => ({ id: x.id, type: 'edge', after: null }))],
      summary: `Deleted node (${nameOf(s, r.id)}) ${nodeText(nodeOf(r))}${cut.length ? `, with ${count(cut.length, 'edge')} that touched it` : ''}${stuck ? `. ${count(stuck, 'sticker')} attached to it ${stuck === 1 ? 'remains' : 'remain'}; move ${stuck === 1 ? 'it' : 'them'} with sticker.attach or ask the person` : ''}`,
    };
  },
  'edge.add': (s, input, id, ctx) => {
    const from = nodeRef(s, input.from, 'the node the edge starts from (from)').id;
    const to = nodeRef(s, input.to, 'the node the edge goes to (to)').id;
    if (all(s, 'edge').length >= MAX_EDGES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_EDGES} edges`);
    const label = edgeLabelInput(input.label, ctx);
    const line = input.line === undefined || input.line === null ? 'solid' : lineInput(input.line);
    const content: EdgeContent = { from, to, label, line };
    return { changes: [{ id: id(0), type: 'edge', prefix: 'e', after: content }], summary: `Drew edge (${id(0)}) ${edgeText(s, content)}` };
  },
  'edge.update': (s, input, _id, ctx) => {
    const r = need(s, input.edge, 'edge', 'an edge');
    const c = edgeOf(r);
    if (input.label === undefined && input.line === undefined && input.from === undefined && input.to === undefined) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give label, line, from or to');
    const next: EdgeContent = {
      from: input.from === undefined ? c.from : nodeRef(s, input.from, 'the node the edge starts from (from)').id,
      to: input.to === undefined ? c.to : nodeRef(s, input.to, 'the node the edge goes to (to)').id,
      label: input.label === undefined ? c.label : edgeLabelInput(input.label, ctx),
      line: input.line === undefined ? c.line : lineInput(input.line),
    };
    const same = next.from === c.from && next.to === c.to && next.label === c.label && next.line === c.line;
    return { changes: [{ id: r.id, type: 'edge', after: next }], summary: same ? `Edge ${r.id}: nothing changed` : `Edge ${r.id}: ${edgeText(s, c)} became ${edgeText(s, next)}` };
  },
  'edge.remove': (s, input) => {
    const r = need(s, input.edge, 'edge', 'an edge');
    return { changes: [{ id: r.id, type: 'edge', after: null }], summary: `Deleted edge (${r.id}) ${edgeText(s, edgeOf(r))}` };
  },
  'flow.mermaid': (s, input, id, ctx) => flowMermaid(s, input, id, ctx),
  'sticker.add': (s, input, id, ctx) => {
    const memo = memoInput(s, input, ctx);
    const target = stickerNode(s, input.node).id;
    noTwin(s, memo, target);
    return {
      changes: [{ id: id(0), type: 'sticker', prefix: 'st', after: { memo, node: target } satisfies StickerContent }],
      summary: `Attached sticker (${id(0)}): memo ${memo} to node ${nameOf(s, target)}`,
    };
  },
  'sticker.attach': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'a sticker');
    const target = stickerNode(s, input.node).id;
    noTwin(s, stickerOf(r).memo, target, r.id);
    return { changes: [{ id: r.id, type: 'sticker', after: { ...stickerOf(r), node: target } satisfies StickerContent }], summary: `Moved sticker (${r.id}): to node ${nameOf(s, target)}` };
  },
  'sticker.remove': (s, input) => {
    const r = need(s, input.sticker, 'sticker', 'a sticker');
    return { changes: [{ id: r.id, type: 'sticker', after: null }], summary: `Removed sticker (${r.id}). Memo ${stickerOf(r).memo} stays in the memo box` };
  },
  // 재생 순서의 모양은 공통 모듈이 검사한다. 없는 노드를 가리키는 단계는 거절하지 않고 건너뛴다고 알린다(작업이 바뀌면 노드가 없어질 수 있다)
  'sequence.add': (s, input, id, ctx) => {
    if (sequencesOf(s).length >= MAX_SEQUENCES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_SEQUENCES} playback sequences. Remove one with sequence.remove first`);
    const loopHold = { ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) };
    let play: CheckedSequence;
    let from = '';
    if (input.recording !== undefined && input.recording !== null) {
      if (input.steps !== undefined || input.start !== undefined) throw new Reject('INVALID_INPUT', 'Give either recording (to turn it into steps as it is) or start and steps, not both');
      const rec = need(s, input.recording, 'recording', 'a recording');
      const made = sequenceFromRecording(recOf(rec).recording);
      if (!made.ok) throw new Reject('INVALID_STATE', made.error);
      play = checked(s, { ...made.sequence, ...loopHold });
      from = `, from recording ${rec.id} as it is`;
    } else {
      play = checked(s, { start: input.start ?? {}, steps: input.steps, ...loopHold });
    }
    const content: SequenceContent = {
      name: nameInput(input, ctx, nextName(s, 'sequence', 'Sequence')),
      width: sideInputPx(input, 'width', FC_SEQ_SIZE.width),
      height: sideInputPx(input, 'height', FC_SEQ_SIZE.height),
      play,
    };
    return { changes: [{ id: id(0), type: 'sequence', prefix: 'sq', after: content }], summary: `Wrote playback sequence (${id(0)}) "${content.name}"${from}: ${playNote(pictureOf(s), content)}` };
  },
  'sequence.update': (s, input, _id, ctx) => {
    const r = need(s, input.sequence, 'sequence', 'a playback sequence');
    const c = seqOf(r);
    const keys = ['name', 'start', 'steps', 'loop', 'hold', 'width', 'height'].filter((k) => input[k] !== undefined);
    if (keys.length === 0) throw new Reject('INVALID_INPUT', 'There is nothing to change. Give at least one of name, start, steps, loop, hold, width and height');
    const loop = input.loop === undefined ? c.play.loop : input.loop;
    // 되풀이를 켜면서 쉬는 시간을 주지 않으면 공통 모듈의 기본 값을 쓴다
    const hold = input.hold === undefined ? (c.play.loop ? c.play.hold : undefined) : input.hold;
    const play = checked(s, { start: input.start ?? c.play.start, steps: input.steps ?? c.play.steps, loop, ...(hold === undefined ? {} : { hold }) });
    const next: SequenceContent = { name: nameInput(input, ctx, c.name), width: sideInputPx(input, 'width', c.width), height: sideInputPx(input, 'height', c.height), play };
    return { changes: [{ id: r.id, type: 'sequence', after: next }], summary: `Changed playback sequence (${r.id}) "${next.name}" (${keys.join(', ')}): ${playNote(pictureOf(s), next)}` };
  },
  'sequence.remove': (s, input) => {
    const r = need(s, input.sequence, 'sequence', 'a playback sequence');
    return { changes: [{ id: r.id, type: 'sequence', after: null }], summary: `Removed playback sequence (${r.id}) "${seqOf(r).name}"` };
  },
  'recording.add': (s, input, id, ctx) => {
    if (recordingsOf(s).length >= MAX_RECORDINGS) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_RECORDINGS} recordings. Remove one with recording.remove first`);
    const recording = recordingInput(s, input);
    const content: RecordingContent = { name: nameInput(input, ctx, nextName(s, 'recording', 'Recording')), direction: chartContent(s).direction, recording };
    const last = recording.events[recording.events.length - 1].at;
    return { changes: [{ id: id(0), type: 'recording', prefix: 'rec', after: content }], summary: `Saved recording (${id(0)}) "${content.name}": ${count(recording.events.length, 'action')} over ${secs(last / 1000)}` };
  },
  'recording.remove': (s, input) => {
    const r = need(s, input.recording, 'recording', 'a recording');
    return { changes: [{ id: r.id, type: 'recording', after: null }], summary: `Removed recording (${r.id}) "${recOf(r).name}"` };
  },
};

/**
 * Mermaid 글을 record 로(설계 5절). replace 는 글이 작업 전체가 되고, key 가 같은 노드는 record id 를 그대로 두고 내용만 바꾼다.
 * 화살표는 같은 두 노드 사이의 차례로 맞춰 id 를 잇는다. merge 는 지우지 않고 더하고 바꾸기만 하며, 두 끝과 이름이 같은 화살표를 같은 것으로 본다.
 */
function flowMermaid(s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext): Out {
  if (typeof input.text !== 'string' || input.text.trim() === '') throw new Reject('INVALID_INPUT', 'Give text: Mermaid flowchart text that starts with "flowchart TB"');
  if (input.text.length > MAX_MERMAID) throw new Reject('INVALID_INPUT', `The Mermaid text can be up to ${MAX_MERMAID} characters`);
  const mode = input.mode === undefined || input.mode === null ? 'replace' : input.mode;
  if (mode !== 'replace' && mode !== 'merge') throw new Reject('INVALID_INPUT', 'mode must be replace (the text becomes the whole chart, the default) or merge (adds and changes only)');
  const parsed = parseMermaid(input.text);
  if (!parsed.ok) throw new Reject('INVALID_INPUT', `Line ${parsed.line}: ${parsed.reason}. Nothing was changed.`);
  const f = parsed.flow;
  for (const n of f.nodes.values()) if (n.label !== null) notTemp(n.label, ctx);
  for (const e of f.edges) notTemp(e.label, ctx);

  const changes: Change[] = [];
  let next = 1;
  // id(0) 은 as 이름이다. 노드와 화살표가 여럿 생기므로 1 부터 쓴다
  const fresh = () => id(next++);
  const nodes = nodesOf(s);
  const byKey = new Map(nodes.map((r) => [nodeOf(r).key, r]));
  const keyId = new Map<string, string>();
  const finalNodes: Array<{ id: string } & NodeContent> = [];
  const tally = { nAdd: 0, nChange: 0, nKeep: 0, nRemove: 0, eAdd: 0, eChange: 0, eKeep: 0, eRemove: 0 };
  const made: string[] = [];
  for (const key of f.order) {
    const pn = f.nodes.get(key)!;
    const r = byKey.get(key);
    if (r) {
      const c = nodeOf(r);
      const after: NodeContent = { key: c.key, kind: pn.kind ?? c.kind, label: pn.label ?? c.label };
      keyId.set(key, r.id);
      if (after.kind !== c.kind || after.label !== c.label) {
        changes.push({ id: r.id, type: 'node', after });
        tally.nChange += 1;
      } else tally.nKeep += 1;
      finalNodes.push({ id: r.id, ...after });
    } else {
      const nid = fresh();
      // 노드 id 꼴의 key(n12)는 그 노드 자기의 id 가 된다. 임시 이름을 넣으면 코어가 진짜 id 로 바꾼다
      const after: NodeContent = { key: NODE_ID.test(key) ? nid : key, kind: pn.kind ?? 'process', label: pn.label ?? key };
      changes.push({ id: nid, type: 'node', prefix: 'n', after });
      keyId.set(key, nid);
      tally.nAdd += 1;
      made.push(NODE_ID.test(key) ? nid : `${key} ${nid}`);
      finalNodes.push({ id: nid, ...after });
    }
  }
  // 지우는 노드에 붙은 스티커는 남는다(node.remove 와 같다). key 가 같은 노드는 id 가 이어지므로 그 스티커도 그대로다
  let stuck = 0;
  if (mode === 'replace') {
    for (const r of nodes) {
      if (f.nodes.has(nodeOf(r).key)) continue;
      changes.push({ id: r.id, type: 'node', after: null });
      tally.nRemove += 1;
      stuck += stickersOn(s, r.id).length;
    }
  } else for (const r of nodes) if (!f.nodes.has(nodeOf(r).key)) finalNodes.push({ id: r.id, ...nodeOf(r) });

  const edges = edgesOf(s);
  const group = (from: string, to: string, label: string) => (mode === 'replace' ? `${from}>${to}` : `${from}>${to}>${label}`);
  const pools = new Map<string, RecordValue[]>();
  for (const r of edges) {
    const g = group(edgeOf(r).from, edgeOf(r).to, edgeOf(r).label);
    if (!pools.has(g)) pools.set(g, []);
    pools.get(g)!.push(r);
  }
  const used = new Set<string>();
  const finalEdges: Array<{ id: string } & EdgeContent> = [];
  for (const pe of f.edges) {
    const after: EdgeContent = { from: keyId.get(pe.from)!, to: keyId.get(pe.to)!, label: pe.label, line: pe.line };
    const hit = pools.get(group(after.from, after.to, after.label))?.shift();
    if (hit) {
      used.add(hit.id);
      const c = edgeOf(hit);
      if (c.label !== after.label || c.line !== after.line) {
        changes.push({ id: hit.id, type: 'edge', after });
        tally.eChange += 1;
      } else tally.eKeep += 1;
      finalEdges.push({ id: hit.id, ...after });
    } else {
      const eid = fresh();
      changes.push({ id: eid, type: 'edge', prefix: 'e', after });
      tally.eAdd += 1;
      finalEdges.push({ id: eid, ...after });
    }
  }
  for (const r of edges) {
    if (used.has(r.id)) continue;
    if (mode === 'replace') {
      changes.push({ id: r.id, type: 'edge', after: null });
      tally.eRemove += 1;
    } else finalEdges.push({ id: r.id, ...edgeOf(r) });
  }
  if (finalNodes.length > MAX_NODES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_NODES} nodes; this would make ${finalNodes.length}. Nothing was changed.`);
  if (finalEdges.length > MAX_EDGES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_EDGES} edges; this would make ${finalEdges.length}. Nothing was changed.`);

  // 첫 줄의 방향과 앞머리의 제목은 적었을 때만 바꾼다
  const c = chartContent(s);
  const chart: ChartContent = { title: f.title ?? c.title, direction: f.direction ?? c.direction };
  const parts = [`Read the Mermaid text (${mode})`];
  const tell = (what: string, list: Array<[number, string]>) => {
    const said = list.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
    parts.push(`${what}: ${said.length ? said.join(', ') : 'none'}`);
  };
  tell('Nodes', [[tally.nAdd, 'added'], [tally.nChange, 'changed'], [tally.nKeep, 'unchanged'], [tally.nRemove, 'deleted']]);
  tell('Edges', [[tally.eAdd, 'added'], [tally.eChange, 'changed'], [tally.eKeep, 'unchanged'], [tally.eRemove, 'deleted']]);
  if (made.length) parts.push(`New nodes (key id): ${made.slice(0, 30).join(', ')}${made.length > 30 ? ` and ${made.length - 30} more` : ''}`);
  if (stuck) parts.push(orphanNote(stuck));
  if (chart.title !== c.title || chart.direction !== c.direction) {
    const r = chartOf(s);
    changes.push(r ? { id: r.id, type: 'chart', after: chart } : { id: fresh(), type: 'chart', prefix: 'chart', after: chart });
    if (chart.direction !== c.direction) parts.push(`Direction ${DIRECTION_WORD[c.direction]} to ${DIRECTION_WORD[chart.direction]}`);
    if (chart.title !== c.title) parts.push(`Title "${chart.title}"`);
  }
  if (f.skipped.length) parts.push(`Skipped what it does not read: ${f.skipped.map(([w, n]) => `${w} ${n}`).join(', ')}`);
  if (f.plainEnds) parts.push(`${count(f.plainEnds, 'edge')} without an arrow head or with another end ${f.plainEnds === 1 ? 'is' : 'are'} drawn as an arrow to the second node`);
  const notes = checkFlow(finalNodes, finalEdges);
  if (notes.length) parts.push(`Check: ${notes.join(' ')}`);
  return { changes, summary: parts.join('. ') };
}

// --- 검사(막지 않고 알리기만, 설계 6절) ---

const MAX_LISTED = 12;
const listed = (ids: string[]) => `${ids.slice(0, MAX_LISTED).join(', ')}${ids.length > MAX_LISTED ? ` and ${ids.length - MAX_LISTED} more` : ''}`;

/** 시작이 없음, 시작에서 닿지 않음, 끝에 닿지 않음, 나가는 화살표가 없거나 이름 없이 둘 이상 나가는 판단. 노트는 흐름에서 뺀다. */
export function checkFlow(nodes: Array<{ id: string; key: string; kind: string }>, edges: Array<{ from: string; to: string; label: string }>): string[] {
  const flow = nodes.filter((n) => n.kind !== 'note');
  if (flow.length === 0) return [];
  const name = (n: { id: string; key: string }) => (n.key === n.id ? n.id : `${n.id} ${n.key}`);
  const inFlow = new Set(flow.map((n) => n.id));
  const outs = new Map<string, Array<{ to: string; label: string }>>(flow.map((n) => [n.id, []]));
  const ins = new Map<string, string[]>(flow.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!inFlow.has(e.from) || !inFlow.has(e.to)) continue;
    outs.get(e.from)!.push({ to: e.to, label: e.label });
    ins.get(e.to)!.push(e.from);
  }
  const reach = (startIds: string[], next: (id: string) => string[]) => {
    const seen = new Set(startIds);
    const stack = [...startIds];
    while (stack.length) for (const t of next(stack.pop()!)) if (!seen.has(t)) { seen.add(t); stack.push(t); }
    return seen;
  };
  const out: string[] = [];
  const starts = flow.filter((n) => n.kind === 'start').map((n) => n.id);
  const ends = flow.filter((n) => n.kind === 'end').map((n) => n.id);
  if (!starts.length) out.push('There is no start node; give the first step the kind start.');
  else {
    const seen = reach(starts, (id) => outs.get(id)!.map((x) => x.to));
    const lost = flow.filter((n) => !seen.has(n.id));
    if (lost.length) out.push(`A start node cannot reach ${listed(lost.map(name))}.`);
  }
  if (!ends.length) out.push('There is no end node; give the last step the kind end.');
  else {
    const seen = reach(ends, (id) => ins.get(id)!);
    const stuck = flow.filter((n) => !seen.has(n.id));
    if (stuck.length) out.push(`These never reach an end node: ${listed(stuck.map(name))}.`);
  }
  for (const n of flow) {
    if (n.kind !== 'decision') continue;
    const o = outs.get(n.id)!;
    if (o.length === 0) out.push(`Decision ${name(n)} has no edge going out.`);
    else {
      const unnamed = o.filter((x) => x.label === '').length;
      if (unnamed >= 2) out.push(`Decision ${name(n)} has ${unnamed} edges going out without a name; name them, for example yes and no.`);
    }
  }
  return out;
}

function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  if (r.type === 'sticker') {
    // 스티커는 대상이 지워져도 자동으로 떨어지지 않는다. 무른 참조다(029 6절, 마인드맵과 같다)
    const c = stickerOf(r);
    if (typeof c?.memo === 'string' && c.memo) out.push({ from: r.id, to: c.memo, kind: 'sticker_memo', soft: true });
    if (typeof c?.node === 'string' && c.node) out.push({ from: r.id, to: c.node, kind: 'sticker_node', soft: true });
    return out;
  }
  if (r.type !== 'edge') return [];
  const c = edgeOf(r);
  if (typeof c?.from === 'string') out.push({ from: r.id, to: c.from, kind: 'edge_from' });
  if (typeof c?.to === 'string') out.push({ from: r.id, to: c.to, kind: 'edge_to' });
  return out;
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  let keyed = false;
  let charted = false;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'node') {
      keyed = true;
      const c = nodeOf(r);
      const problem = typeof c?.key === 'string' ? keyProblem(c.key) : 'it has no key';
      if (problem) err(id, 'bad_key', `Node ${id}: ${problem}`);
      else if (NODE_ID.test(c.key) && c.key !== id) err(id, 'key_like_id', `Node ${id} has the key ${c.key}, which is another node's id shape. Give it another key`);
      if (typeof c?.kind !== 'string' || fcKindName(c.kind) !== c.kind) err(id, 'bad_kind', `Node ${id} has a kind that is not a short name: ${String(c?.kind)}`);
      if (typeof c?.label !== 'string' || [...c.label].length > MAX_LABEL) err(id, 'bad_label', `Node ${id} must have text of up to ${MAX_LABEL} characters`);
    } else if (r.type === 'edge') {
      const c = edgeOf(r);
      for (const ref of refsOf(r)) {
        const to = candidate.records[ref.to];
        if (!to) err(id, 'dangling_ref', `${ref.to}, which edge ${id} points to, does not exist`);
        else if (to.type !== 'node') err(id, 'wrong_ref_type', `Both ends of edge ${id} must be nodes, but ${ref.to} is a ${to.type}`);
      }
      if (typeof c?.from !== 'string' || typeof c?.to !== 'string') err(id, 'no_ends', `Edge ${id} must have from and to`);
      if (!LINES.includes(c?.line as Line)) err(id, 'bad_line', `The line of edge ${id} must be one of ${LINES.join(', ')}`);
      if (typeof c?.label !== 'string' || [...c.label].length > MAX_EDGE_LABEL || /\n/.test(c.label)) err(id, 'bad_label', `The name of edge ${id} must be one line of up to ${MAX_EDGE_LABEL} characters`);
    } else if (r.type === 'sticker') {
      const c = stickerOf(r);
      // 스티커의 메모는 코어 record 라 여기서는 보이지 않는다. 코어가 본다
      if (typeof c?.memo !== 'string' || !MEMO_ID.test(c.memo)) err(id, 'sticker_not_memo', `Sticker ${id} must point to a memo in the memo box`);
      const to = typeof c?.node === 'string' ? candidate.records[c.node] : undefined;
      if (!to) err(id, 'dangling_ref', `${String(c?.node)}, which sticker ${id} is attached to, does not exist`);
      else if (to.type !== 'node') err(id, 'wrong_ref_type', `Sticker ${id} must be attached to a box (node), but ${c.node} is a ${to.type}`);
    } else if (r.type === 'chart') {
      charted = true;
      const c = r.content as ChartContent;
      if (directionName(c?.direction) !== c?.direction) err(id, 'bad_direction', `The direction of the chart must be TB, BT, LR or RL`);
      if (typeof c?.title !== 'string' || [...c.title].length > MAX_TITLE) err(id, 'bad_title', `The title of the chart must be text of up to ${MAX_TITLE} characters`);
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
      if (directionName(c?.direction) !== c?.direction) err(id, 'bad_direction', `The direction of recording ${id} must be TB, BT, LR or RL`);
    }
  }
  if (keyed) {
    const seen = new Map<string, string>();
    for (const r of nodesOf(candidate)) {
      const key = nodeOf(r).key;
      const twin = seen.get(key);
      if (twin) err(changedSet.has(r.id) ? r.id : twin, 'duplicate_key', `Nodes ${twin} and ${r.id} have the same key "${key}"`);
      else seen.set(key, r.id);
    }
  }
  if (charted) {
    const charts = all(candidate, 'chart').sort(byId);
    if (charts.length > 1) err(charts.map((x) => x.id).find((x) => changedSet.has(x)) ?? charts[1].id, 'second_chart', `There is only one chart record: ${charts.map((x) => x.id).join(', ')}`);
  }
  // 지운 노드를 남은 화살표가 가리키면 막는다. 스티커의 무른 참조만 예외다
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

// --- AI 가 읽는 글(설계 6절) ---

/** 화면과 파일이 쓰는 노드와 화살표. 만든 차례다. */
function screenData(s: S): ScreenData {
  const c = chartContent(s);
  return {
    title: c.title,
    direction: c.direction,
    nodes: nodesOf(s).map((r) => ({ id: r.id, ...nodeOf(r) })),
    edges: edgesOf(s).map((r) => ({ id: r.id, ...edgeOf(r) })),
    stickers: all(s, 'sticker').sort(byId).map((r) => ({ id: r.id, ...stickerOf(r) })),
    sequences: sequencesOf(s).map((r) => ({ id: r.id, ...seqOf(r) })),
    recordings: recordingsOf(s).map((r) => ({ id: r.id, ...recOf(r) })),
  };
}

/** 재생 순서 하나를 AI 가 읽을 줄들로. 단계마다 시작과 끝 시각, 건너뛰는 단계를 적는다(마인드맵과 같다). */
function sequenceLines(s: S, p: Picture, id: string, c: SequenceContent, mark = ''): string[] {
  const tl = sequenceTimeline(c.play, partsOf(p, { width: c.width, height: c.height }).world);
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
/** 녹화의 보는 곳(배치 좌표의 네모)에 그때 통째로 들어 있던 상자를 적는다. AI 가 네모를 노드 대상으로 바꿀 때 쓴다. 화살표 이름은 넣지 않는다. */
function shownIn(s: S, p: Picture, folded: Set<string>, box: SequenceBox): string {
  const vis = p.fold.shown(folded);
  const boxes = p.m.nodes.filter((n) => vis.boxes.has(n.id));
  const inside = boxes.filter((b) => b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h).map((b) => b.id);
  if (boxes.length > 0 && inside.length === boxes.length) return 'everything shown at that moment is inside';
  if (inside.length === 0) return 'no whole node is inside';
  return `whole nodes inside: ${inside.slice(0, MAX_SHOWN_NAMES).map((x) => nameOfNode(s, x)).join(', ')}${inside.length > MAX_SHOWN_NAMES ? ` and ${inside.length - MAX_SHOWN_NAMES} more` : ''}`;
}
/** 녹화 하나를 AI 가 읽을 줄들로. 사건마다 시각과 한 일을 적는다. 녹화한 뒤 방향이 바뀌었으면 네모가 지금 그림과 맞지 않는다고 적는다. */
function recordingLines(s: S, p: Picture, id: string, c: RecordingContent, mark = ''): string[] {
  const rec = c.recording;
  const last = rec.events.length ? rec.events[rec.events.length - 1].at : 0;
  const now = chartContent(s).direction;
  const same = c.direction === undefined || c.direction === now;
  const lines = [`- (${id})${mark} ${c.name}: ${count(rec.events.length, 'action')} over ${secs(last / 1000)}${same ? '' : `. It was recorded ${DIRECTION_WORD[c.direction]} and the chart is now ${DIRECTION_WORD[now]}, so its boxes are in the old layout and do not match the picture`}`];
  const inBox = (folded: Set<string>, box: SequenceBox) => (same ? ` (${shownIn(s, p, folded, box)})` : '');
  const folded = new Set(rec.start.folded.filter((x) => s.records[x]?.type === 'node'));
  const startView = rec.start.view !== 'all' && 'box' in rec.start.view ? `${targetText(s, rec.start.view)}${inBox(folded, rec.start.view.box)}` : targetText(s, rec.start.view);
  lines.push(`  start: folded ${foldedText(s, rec.start.folded)}; view ${startView}`);
  rec.events.slice(0, MAX_RECORDING_LINES).forEach((e) => {
    const at = `at ${Math.round(e.at / 100) / 10}s`;
    if (e.do === 'view') lines.push(`  ${at} view box x ${e.box.x}, y ${e.box.y}, w ${e.box.w}, h ${e.box.h}${inBox(folded, e.box)}`);
    else {
      if (e.do === 'unfold') folded.delete(e.node);
      else if (s.records[e.node]?.type === 'node') folded.add(e.node);
      lines.push(`  ${at} ${e.do} ${nameOfNode(s, e.node)}`);
    }
  });
  if (rec.events.length > MAX_RECORDING_LINES) lines.push(`  and ${rec.events.length - MAX_RECORDING_LINES} more actions`);
  return lines;
}

/** 범위. null 이면 전체, 'mermaid' 면 Mermaid 글, 아니면 범위의 노드 id. 화살표 id 를 주면 그 두 끝을 본다. */
function readScope(s: S, scope: Scope | null): string[] | 'mermaid' | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null || ids.length === 0) return null;
  if (ids.includes('mermaid')) {
    if (ids.length > 1) throw new Reject('INVALID_INPUT', 'Read "mermaid" alone. It gives the whole chart as Mermaid text');
    return 'mermaid';
  }
  const out: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id}. Give a node id, an edge id, or "mermaid"`);
    if (r.type === 'node') out.push(id);
    else if (r.type === 'edge') out.push(edgeOf(r).from, edgeOf(r).to);
    else throw new Reject('INVALID_INPUT', `${id} is a ${r.type}. Give a node id, an edge id, or "mermaid"${r.type === 'sticker' ? `. A sticker is read with its node (${stickerOf(r).node})` : ''}`);
  }
  return [...new Set(out)];
}

function conceptText(s: S, focus: string[] | null, mine: PendingChange[]): { text: string; records: string[] } {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const c = chartContent(s);
  const nodes = nodesOf(s);
  const edges = edgesOf(s);
  const stickers = all(s, 'sticker').length;
  const head = `Flowchart${c.title ? ` "${c.title}"` : ''} (${DIRECTION_WORD[c.direction]}), ${count(nodes.length, 'node')}, ${count(edges.length, 'edge')}${stickers ? `, ${count(stickers, 'sticker')}` : ''}`;
  // 스티커에는 메모의 글이 없다. 메모의 글은 코어가 메모함 칸에 적는다(029 5.1절). 지워진 상자에 남은 스티커는 따로 적는다
  const orphans = orphanStickers(s);
  const orphanLines = orphans.length
    ? ['', 'Stickers left on deleted boxes (move them with sticker.attach, or ask the person and remove them)', ...orphans.map((x) => `- Sticker (${x.id})${star(x.id)}: memo ${stickerOf(x).memo}, deleted node ${stickerOf(x).node}`)]
    : [];
  if (nodes.length === 0) {
    return { text: [`${head}\nThe flowchart is empty. Draw the flow the person describes with one flow.mermaid (Mermaid flowchart text), or add nodes with node.add and join them with edge.add.`, ...orphanLines].join('\n'), records: [] };
  }
  const focusSet = focus ? new Set(focus) : null;
  const touches = (e: RecordValue) => !focusSet || focusSet.has(edgeOf(e).from) || focusSet.has(edgeOf(e).to);
  const shownEdges = edges.filter(touches);
  const shownNodes = focusSet ? nodes.filter((r) => focusSet.has(r.id) || shownEdges.some((e) => edgeOf(e).from === r.id || edgeOf(e).to === r.id)) : nodes;
  const lines = [focus ? `${head}. Read ${focus.join(', ')} with the nodes right before and after ${focus.length === 1 ? 'it' : 'them'}` : head, 'Nodes'];
  const tail = (e: EdgeContent) => `${e.label ? `: ${e.label}` : ''}${e.line !== 'solid' ? ` [${e.line}]` : ''}`;
  for (const r of shownNodes) {
    const n = nodeOf(r);
    lines.push(`- (${r.id})${star(r.id)} ${n.key !== r.id ? `${n.key} ` : ''}${nodeText(n)}`);
    for (const x of stickersOn(s, r.id)) lines.push(`  Sticker (${x.id})${star(x.id)}: memo ${stickerOf(x).memo}`);
    for (const e of shownEdges) if (edgeOf(e).to === r.id && edgeOf(e).from !== r.id) lines.push(`  <- (${e.id}) ${nameOf(s, edgeOf(e).from)}${tail(edgeOf(e))}`);
    for (const e of shownEdges) if (edgeOf(e).from === r.id) lines.push(`  -> (${e.id}) ${nameOf(s, edgeOf(e).to)}${tail(edgeOf(e))}`);
  }
  if (shownEdges.length) {
    lines.push('', 'Edges');
    for (const e of shownEdges) lines.push(`- (${e.id})${star(e.id)} ${edgeText(s, edgeOf(e))}`);
  }
  lines.push(...orphanLines);
  // 재생 순서와 녹화도 전체를 읽을 때만 적는다. 검사가 읽는 글의 끝에 오도록 그 앞에 둔다
  const sequences = focus ? [] : sequencesOf(s);
  const recordings = focus ? [] : recordingsOf(s);
  if (sequences.length || recordings.length) {
    const p = pictureOf(s);
    if (sequences.length) {
      lines.push('', 'Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)');
      for (const x of sequences) lines.push(...sequenceLines(s, p, x.id, seqOf(x), star(x.id)));
    }
    if (recordings.length) {
      lines.push('', 'Recordings (what the person did on the screen; boxes are in layout units with the top left of the whole chart at 0, 0)');
      for (const x of recordings) lines.push(...recordingLines(s, p, x.id, recOf(x), star(x.id)));
    }
  }
  // 검사는 전체를 읽을 때만 적는다
  if (!focus) {
    const notes = checkFlow(nodes.map((r) => ({ id: r.id, ...nodeOf(r) })), edges.map(edgeOf));
    if (notes.length) lines.push('', 'Check (notices only; nothing is blocked)', ...notes.map((t) => `- ${t}`));
  }
  // 좁혀 읽으면 보인 상자의 스티커도 그 범위의 record 다
  const shownStickers = shownNodes.flatMap((r) => stickersOn(s, r.id).map((x) => x.id));
  return { text: lines.join('\n'), records: [...shownNodes.map((r) => r.id), ...shownEdges.map((e) => e.id), ...shownStickers] };
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const focus = readScope(s, scope);
  // 화면은 한 번에 받아 그림을 그린다. 좁혀 읽어도 JSON 은 전체다
  const json = screenData(s);
  if (focus === 'mermaid') {
    const text = formatMermaid(json, json.nodes, json.edges);
    // Mermaid 글에는 스티커를 적을 곳이 없다. 수만 적는다. key 를 지키면 스티커도 그 상자에 남는다
    const left = orphanStickers(s).length;
    const stickers = json.stickers.length
      ? `\n${count(json.stickers.length, 'sticker')} (memos attached to boxes) ${json.stickers.length === 1 ? 'is' : 'are'} not in Mermaid text${left ? `, ${left} of them on deleted boxes` : ''}. Boxes that keep their key keep their stickers; a full read lists them.`
      : '';
    return {
      text: `The flowchart as Mermaid text. Node names are keys. Change it and send it back with flow.mermaid; nodes that keep their key keep their id.\n\`\`\`mermaid\n${text}\`\`\`${stickers}`,
      scopeLabel: 'Read the flowchart as Mermaid text',
      json,
      records: [...json.nodes.map((n) => n.id), ...json.edges.map((e) => e.id)],
    };
  }
  const read = conceptText(s, focus, mine);
  return {
    text: read.text,
    scopeLabel: focus ? `Read ${focus.join(', ')} with the nodes right before and after and the edges that touch ${focus.length === 1 ? 'it' : 'them'}` : 'Read everything',
    json,
    ...(focus ? { records: read.records } : {}),
  };
}

function resolveLabel(s: S, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'node') return `Node ${nameOf(s, id)}: ${shown(nodeOf(r).label) || `[${nodeOf(r).kind}]`}`;
  if (r.type === 'edge') return `Edge ${id}: ${edgeText(s, edgeOf(r))}`;
  if (r.type === 'sticker') return `Sticker ${id}: memo ${stickerOf(r).memo} on node ${nameOf(s, stickerOf(r).node)}${s.records[stickerOf(r).node]?.type === 'node' ? '' : ' (deleted)'}`;
  if (r.type === 'chart') return `Chart ${id}: ${chartContent(s).title || 'no title'}`;
  if (r.type === 'sequence') return `Playback sequence ${id}: ${seqOf(r).name}`;
  if (r.type === 'recording') return `Recording ${id}: ${recOf(r).name}`;
  return id;
}

// --- 선택 설명(설계 8절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다.
 * nodes 와 edges 는 사람이 고른 것, rev 는 그때 그린 revision, labels 는 그때의 이름이다(그 뒤 지워진 것이 무엇이었는지 적는 데 쓴다).
 * folded 는 고른 상자 가운데 그때 사람 화면에서 접혀 있던 것이다(있을 때만 적는다).
 * sequences 와 recordings 는 사람이 고른 재생 순서와 녹화다. 녹화를 끝내면 화면이 그 녹화를 고른 것으로 둔다.
 * 고른 것이 없으면 순서도 전체에 대한 말이다.
 */
export interface FlowchartSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  nodes: string[];
  edges: string[];
  folded?: string[];
  labels?: Record<string, string>;
  sequences?: string[];
  recordings?: string[];
}

const idList = (v: unknown) => Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string');

export function selectionProblem(v: unknown): string | null {
  const x = v as FlowchartSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!idList(x.nodes) || !idList(x.edges)) return 'nodes and edges of the selection must be lists of ids';
  if (x.folded !== undefined && !idList(x.folded)) return 'folded of the selection must be a list of node ids';
  if ((x.sequences !== undefined && !idList(x.sequences)) || (x.recordings !== undefined && !idList(x.recordings))) return 'sequences and recordings of the selection must be lists of ids';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels of the selection must be an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 60;

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as FlowchartSelection;
  const targets: string[] = [];
  const gone: string[] = [];
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  const lines = [`Revision when selected: ${sel.rev}.${now}`];
  const c = chartContent(s);
  const folded = new Set(sel.folded ?? []);
  const selSequences = sel.sequences ?? [];
  const selRecordings = sel.recordings ?? [];
  if (sel.nodes.length === 0 && sel.edges.length === 0 && selSequences.length === 0 && selRecordings.length === 0) {
    const n = nodesOf(s).length;
    lines.push(n ? `No node or edge is selected. The words are about the whole flowchart${c.title ? ` "${c.title}"` : ''} (${count(n, 'node')}, ${count(edgesOf(s).length, 'edge')}, ${DIRECTION_WORD[c.direction]}).` : 'No node or edge is selected. The flowchart is empty.');
  }
  const edges = edgesOf(s);
  if (sel.nodes.length) lines.push(`Selected nodes (${sel.nodes.length}):`);
  for (const id of sel.nodes.slice(0, MAX_SELECTION_LINES)) {
    const r = s.records[id];
    if (r?.type !== 'node') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    const n = nodeOf(r);
    const ins = edges.filter((e) => edgeOf(e).to === id);
    const outs = edges.filter((e) => edgeOf(e).from === id);
    const one = (e: RecordValue, end: 'from' | 'to') => `(${e.id}) ${nameOf(s, edgeOf(e)[end])} ${nodeText(nodeOf(s.records[edgeOf(e)[end]]))}${edgeOf(e).label ? `: ${edgeOf(e).label}` : ''}`;
    const head = `- (${id}) ${n.key !== id ? `${n.key} ` : ''}${nodeText(n)}`;
    const parts = [/[.?!]$/.test(head) ? head : `${head}.`];
    parts.push(ins.length ? `Comes from ${ins.map((e) => one(e, 'from')).join('; ')}.` : 'Nothing comes into it.');
    parts.push(outs.length ? `Goes to ${outs.map((e) => one(e, 'to')).join('; ')}.` : 'Nothing goes out of it.');
    if (folded.has(id)) parts.push('It was folded on the person\'s screen, so the flow after it was not visible.');
    const sts = stickersOn(s, id);
    if (sts.length) parts.push(`Stickers on it: ${sts.map((x) => `(${x.id}) memo ${stickerOf(x).memo}`).join(', ')}. Read the memo text in the memo box.`);
    lines.push(parts.join(' '));
  }
  if (sel.nodes.length > MAX_SELECTION_LINES) lines.push(`- and ${sel.nodes.length - MAX_SELECTION_LINES} more. Read them with node ids in scope`);
  if (sel.edges.length) lines.push(`Selected edges (${sel.edges.length}):`);
  for (const id of sel.edges.slice(0, MAX_SELECTION_LINES)) {
    const r = s.records[id];
    if (r?.type !== 'edge') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    const e = edgeOf(r);
    const end = (x: string) => (s.records[x]?.type === 'node' ? `${nameOf(s, x)} ${nodeText(nodeOf(s.records[x]))}` : x);
    lines.push(`- (${id}) ${end(e.from)} -> ${end(e.to)}${e.label ? `: ${e.label}` : ' (no name)'}${e.line !== 'solid' ? ` [${e.line}]` : ''}`);
  }
  if (sel.nodes.length + sel.edges.length > 1) lines.push('More than one thing is selected. If it is not clear which one the person means, ask the person.');
  const p = selRecordings.length || selSequences.length ? pictureOf(s) : null;
  if (selRecordings.length) lines.push(`Selected recordings (${selRecordings.length}). The person recorded these on the screen. Boxes are in layout units with the top left of the whole chart at 0, 0. To make one play smoothly, write a playback sequence with sequence.add as the guide for playback sequences says:`);
  for (const id of selRecordings.slice(0, 5)) {
    const r = s.records[id];
    if (r?.type !== 'recording') {
      gone.push(id);
      lines.push(`- (${id}) ${was(id)} (deleted since)`);
      continue;
    }
    targets.push(id);
    lines.push(...recordingLines(s, p!, id, recOf(r)));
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
    lines.push(...sequenceLines(s, p!, id, seqOf(r)));
  }
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(설계 8절) ---

/** 파일에 그리는 색(src/layout.js 에 두어 움직이는 SVG 와 같이 쓴다). 밝은 바탕 하나로 그린다. [채움, 테두리] */
const FILE_COLORS = FC_FILE_COLORS;
const UNKNOWN_COLORS = FC_UNKNOWN_COLORS;
const xml = (v: string) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * 배치 결과를 독립 SVG 파일의 글로 옮긴다. 선, 상자, 화살표 이름의 차례로 그린다.
 * transparent 면 흰 배경 네모를 빼서 놓인 곳의 바탕이 비치게 한다(마인드맵과 같다).
 */
export function svgText(m: FlowLayout, title: string, meta: string, transparent = false): string {
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}" viewBox="0 0 ${m.width} ${m.height}" font-family="system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif">`);
  if (title) out.push(`<title>${xml(title)}</title>`);
  out.push(`<!-- ${xml(meta).replace(/--/g, '- -')} -->`);
  if (!transparent) out.push(`<rect width="${m.width}" height="${m.height}" fill="#ffffff"/>`);
  for (const e of m.edges) {
    const dash = e.style === 'dotted' ? ' stroke-dasharray="5 4"' : '';
    out.push(`<path d="${e.d}" fill="none" stroke="#4b5563" stroke-width="${e.style === 'thick' ? 3 : 1.5}"${dash} stroke-linecap="round" stroke-linejoin="round"/>`);
    out.push(`<polygon points="${e.arrow}" fill="#4b5563"/>`);
  }
  for (const n of m.nodes) {
    const [fill, stroke] = n.tag ? UNKNOWN_COLORS : (FILE_COLORS[n.shape] ?? UNKNOWN_COLORS);
    const p = fcShapePaths(n);
    out.push(`<path d="${p.d}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`);
    if (p.detail) out.push(`<path d="${p.detail}" fill="none" stroke="${stroke}" stroke-width="1.2"/>`);
    const tag = fcTagRow(n);
    if (tag) out.push(`<text x="${tag.x}" y="${tag.y}" font-size="10" fill="#6b7280">${xml(tag.text)}</text>`);
    const rows = fcTextRows(n);
    if (rows.length) out.push(`<text text-anchor="middle" font-size="14" fill="#111827">${rows.map((t) => `<tspan x="${t.x}" y="${t.y}">${xml(t.text)}</tspan>`).join('')}</text>`);
  }
  for (const e of m.edges) {
    const rows = fcLabelRows(e);
    if (rows.length) out.push(`<text text-anchor="middle" font-size="12" fill="#374151" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round">${rows.map((t) => `<tspan x="${t.x}" y="${t.y}">${xml(t.text)}</tspan>`).join('')}</text>`);
  }
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

/** 파일 이름에 쓸 수 없는 글자를 바꾼다. */
const fileSafe = (v: string) => v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-');

/**
 * 재생 순서 하나의 움직이는 SVG. 공통 모듈이 스크립트 없는 SVG 하나로 만든다. 지금 순서도의 방향으로 그린다.
 * transparent 면 흰 배경 네모를 그리지 않는다. 파일 이름은 "제목-재생 순서 이름" 이다(제목이 없으면 flowchart).
 */
function renderSequence(s: S, view: Record<string, unknown>, revision: string | undefined, transparent: boolean) {
  if (typeof view.sequence !== 'string' || view.sequence === '') return { error: 'INVALID_INPUT' as const, summary: 'view.sequence must be the id of a playback sequence (for example sq1). Leave view out for the still picture' };
  const r = s.records[view.sequence];
  if (r?.type !== 'sequence') return { error: 'TARGET_NOT_FOUND' as const, summary: `Cannot find playback sequence ${view.sequence}. The playback sequences are: ${sequencesOf(s).map((x) => x.id).join(', ') || 'none'}` };
  const c = seqOf(r);
  const { world, draw } = partsOf(pictureOf(s), { width: c.width, height: c.height }, transparent);
  const made = animatedSvg(c.play, world, draw);
  if (!made.ok) return { error: 'INVALID_STATE' as const, summary: `Playback sequence ${r.id} cannot be played: ${made.error}` };
  const meta = `${PACKAGE_ID} ${VERSION}${revision ? `; revision ${revision}` : ''}; sequence ${r.id}`;
  const at = made.svg.indexOf('>') + 1;
  const direction = chartContent(s).direction;
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${[...fileSafe(`${chartContent(s).title || 'flowchart'}-${c.name}`)].slice(0, 60).join('')}.svg`,
    content: `${made.svg.slice(0, at)}\n<!-- ${xml(meta).replace(/--/g, '- -')} -->${made.svg.slice(at)}`,
    // 투명은 켰을 때만 적는다. 끈 파일과 그 근거는 투명을 모르던 때와 같다
    basis: { revision: revision ?? null, sequence: r.id, seconds: made.seconds, skipped: made.skipped, direction, ...(transparent ? { transparent: true } : {}) },
  };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `The flowchart has one output format, svg (it does not make ${String(req?.format)})` };
  const data = screenData(s);
  if (data.nodes.length === 0) return { error: 'INVALID_STATE' as const, summary: 'The flowchart is empty. Draw it first' };
  let transparent = false;
  if (req.view !== undefined && req.view !== null) {
    if (typeof req.view !== 'object' || Array.isArray(req.view)) return { error: 'INVALID_INPUT' as const, summary: 'view must be an object such as { "sequence": "sq1" }' };
    const view = req.view as Record<string, unknown>;
    if (view.transparent !== undefined && typeof view.transparent !== 'boolean') return { error: 'INVALID_INPUT' as const, summary: 'view.transparent must be true or false' };
    transparent = view.transparent === true;
    // transparent 하나만 주면 멈춘 그림이다. 그 밖의 칸이 있으면 재생 순서를 고른 것으로 본다(마인드맵과 같다)
    if (!('transparent' in view) || Object.keys(view).some((k) => k !== 'transparent')) return renderSequence(s, view, req.revision, transparent);
  }
  // 접어 둔 곳은 화면만 안다. 멈춘 파일에는 모두 펼쳐 그린다
  const m = fcLayout(data.nodes, data.edges, data.direction);
  const name = [...fileSafe(data.title || 'flowchart')].slice(0, 60).join('');
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${name}.svg`,
    content: svgText(m, data.title, `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`, transparent),
    basis: { revision: req?.revision ?? null, nodes: data.nodes.length, edges: data.edges.length, direction: data.direction, ...(transparent ? { transparent: true } : {}) },
  };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 내보내기는 노드와 화살표의 그래프이고, 방향은 그 옆의 direction 이다. key(Mermaid 글의 이름)는 넘기지 않고 들일 때 새 노드의 id 로 정한다.
// 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로 불러 변경을 만든다. 그래서 들인 상자와 화살표도 글, 종류, 선의 검사와 한도(노드 300, 화살표 600)가
// 조작으로 만든 것과 같다.

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<string, string> = {
  label: 'Nodes: the text in the box, with its line breaks. Edges: the name of the arrow. Left out when empty',
  kind: `Node kind: ${FC_KINDS.join(', ')}, or another short name (drawn as a process box)`,
  line: `Edge line: ${LINES.join(', ')}`,
  stickers: 'Nodes: memo ids of the stickers on the box (memos in the memo box of this work). Left out when there are none',
  direction: 'Beside the nodes and edges: the direction of the chart, TB (top to bottom), BT, LR (left to right) or RL',
};

/** 그래프의 노드, 목록과 나무의 항목. 들일 때는 코어가 규정에 맞춘 칸만 있다. */
interface FlowItem {
  id: string;
  label?: string;
  kind?: string;
  stickers?: string[];
  children?: FlowItem[];
}
/** 그래프의 선. 목록과 나무를 잇는 화살표는 데이터에 없으므로 id 가 빈 글이다. */
interface FlowEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  line?: string;
}

/**
 * 내보낼 노드. 범위가 없으면 전부다. records 와 선택의 화살표 id 는 그 두 끝 노드다(읽기의 범위와 같다). 사람이 보낸 선택은 화면이 적은 nodes 와
 * edges 를 읽고, 그 뒤 지워진 것과 노드나 화살표가 아닌 것은 건너뛴다.
 */
function exportNodes(s: S, scope: ExportRequest['scope']): Set<string> {
  if (!scope) return new Set(nodesOf(s).map((r) => r.id));
  const sel = scope.selection;
  const payload = sel && selectionProblem(sel.payload) === null ? (sel.payload as FlowchartSelection) : null;
  const ids = sel ? (payload ? [...payload.nodes, ...payload.edges] : sel.records ?? []) : scope.records ?? [];
  const picked = new Set<string>();
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'node') picked.add(id);
    else if (r.type === 'edge') {
      picked.add(edgeOf(r).from);
      picked.add(edgeOf(r).to);
    } else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}. Give node ids or edge ids in records; an edge id means its two nodes`);
  }
  if (picked.size === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected boxes and arrows were deleted since: ${gone.join(', ')}. Export the whole chart, or give ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no box or arrow. Select boxes on the screen, give node ids in records, or leave scope out for the whole chart');
  }
  return picked;
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  if (all(s, 'node').length === 0) throw new Reject('INVALID_STATE', 'The flowchart is empty. There is nothing to export');
  const inside = exportNodes(s, req?.scope ?? null);
  const nodes = nodesOf(s)
    .filter((r) => inside.has(r.id))
    .map((r) => {
      const memos = stickersOn(s, r.id).map((x) => stickerOf(x).memo);
      return { id: r.id, ...(nodeOf(r).label ? { label: nodeOf(r).label } : {}), kind: nodeOf(r).kind, ...(memos.length ? { stickers: memos } : {}) };
    });
  const edges = edgesOf(s)
    .filter((r) => inside.has(edgeOf(r).from) && inside.has(edgeOf(r).to))
    .map((r) => ({ id: r.id, from: edgeOf(r).from, to: edgeOf(r).to, ...(edgeOf(r).label ? { label: edgeOf(r).label } : {}), line: edgeOf(r).line }));
  const halfway = edgesOf(s).filter((r) => inside.has(edgeOf(r).from) !== inside.has(edgeOf(r).to)).length;
  const c = chartContent(s);
  const missing: Array<[number, string]> = [
    [sequencesOf(s).length, 'playback sequences'],
    [recordingsOf(s).length, 'recordings'],
    [orphanStickers(s).length, 'stickers left on deleted boxes'],
    [halfway, 'edges with one end outside the exported nodes'],
  ];
  const notIncluded: ExchangeNote[] = [...(c.title ? [{ what: 'chart title' }] : []), ...missing.filter(([n]) => n > 0).map(([n, what]) => ({ what, count: n }))];
  return { shape: 'graph', fields: EXPORT_FIELDS, nodes, edges, direction: c.direction, notIncluded };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀. plan 이 한 요청의 조작을 차례로 보듯 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시 이름은 plan 과
 * 같은 꼴($~단계.번호)이다. 처리기의 거절에는 어느 데이터 항목인지 붙인다. run 은 처리기가 만든 첫 record(새 노드면 그 임시 이름)를 돌려준다.
 */
function stepper(s: S) {
  const state: S = { records: { ...s.records } };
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
      if (c.after === null) delete state.records[c.id];
      else state.records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
    }
    changes.push(...out.changes);
    return out.changes[0]?.id ?? '';
  };
  return { state, changes, run };
}

/** 나무를 위에서 아래로 읽는 차례(앞 차례)로 편 항목들. */
function flatItems(roots: FlowItem[]): FlowItem[] {
  const out: FlowItem[] = [];
  const walk = (list: FlowItem[]) => {
    for (const x of list) {
      out.push(x);
      walk(x.children ?? []);
    }
  };
  walk(roots);
  return out;
}

/**
 * 데이터로 상자와 화살표를 만든다(plugin-guide 3.12절).
 * - graph: 노드는 상자, 선은 화살표다. list: 항목을 차례로 상자로 만들고 앞 상자에서 다음 상자로 잇는다. tree: 부모 상자에서 아이 상자로 잇는다.
 * - append: 순서도에 더한다. replace: 데이터가 순서도 전체가 된다. 데이터에 없는 상자와 화살표를 지우고, 제목과 재생 순서와 녹화는 둔다.
 *   그래프 옆의 direction 은 replace 일 때만 쓴다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 상자나 화살표를 고친다. 데이터에 종류나 선이 없으면 그것은 그대로 둔다.
 * - 화살표의 두 끝은 이번에 들인 노드나 앞서 들인 노드다. list 와 tree 를 잇는 화살표는 두 상자 사이에 같은 쪽으로 이미 있으면 다시 긋지 않는다.
 * - graph 와 tree 항목의 stickers(메모 id)는 options.keepStickers 일 때만 그 상자에 붙이고, 아니면 dropped 에 적는다(마인드맵과 같다).
 */
function importData(s: S, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string }; options?: Record<string, unknown> } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'graph' && d.shape !== 'list' && d.shape !== 'tree') throw new Reject('INVALID_INPUT', `The flowchart takes graph, list or tree data, not ${d.shape}`);
  const mode = input.instructions?.place?.mode ?? 'append';
  const keepStickers = input.instructions?.options?.keepStickers === true;
  const imported = ctx?.imported ?? {};
  const st = stepper(s);
  let items: FlowItem[];
  let joins: FlowEdge[];
  if (d.shape === 'graph') {
    items = d.nodes as FlowItem[];
    joins = d.edges as FlowEdge[];
  } else if (d.shape === 'list') {
    items = d.items as FlowItem[];
    joins = items.slice(1).map((x, i) => ({ id: '', from: items[i].id, to: x.id }));
  } else {
    items = flatItems(d.roots as FlowItem[]);
    joins = items.flatMap((x) => (x.children ?? []).map((k) => ({ id: '', from: x.id, to: k.id })));
  }

  // 앞서 들인 항목이 만든 상자와 화살표. 같은 record 를 두 항목이 쓰지 않는다
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  for (const x of [...items, ...joins.filter((e) => e.id !== '')]) {
    const rec = imported[x.id];
    const type = 'from' in x ? 'edge' : 'node';
    if (rec && !taken.has(rec) && s.records[rec]?.type === type) {
      kept.set(x.id, rec);
      taken.add(rec);
    }
  }
  const nodesBefore = new Set(nodesOf(s).map((r) => r.id));
  const edgesBefore = new Set(edgesOf(s).map((r) => r.id));
  // replace: 남길 화살표(앞서 들인 것과, 목록과 나무에서 앞서 들인 두 상자를 다시 잇는 것)가 아닌 화살표를 먼저 지우고, 남길 상자가 아닌 상자를 지운다
  if (mode === 'replace') {
    const wanted = new Map<string, number>();
    for (const e of joins) {
      if (e.id !== '' || !kept.has(e.from) || !kept.has(e.to)) continue;
      const pair = `${kept.get(e.from)}>${kept.get(e.to)}`;
      wanted.set(pair, (wanted.get(pair) ?? 0) + 1);
    }
    for (const r of edgesOf(s)) {
      const pair = `${edgeOf(r).from}>${edgeOf(r).to}`;
      if (taken.has(r.id)) continue;
      if ((wanted.get(pair) ?? 0) > 0) {
        wanted.set(pair, wanted.get(pair)! - 1);
        continue;
      }
      st.run('edge.remove', { edge: r.id });
    }
    for (const r of nodesOf(s)) if (!taken.has(r.id)) st.run('node.remove', { node: r.id });
  }

  const ids: Record<string, string> = {};
  let added = 0;
  let keptNodes = 0;
  let keptEdges = 0;
  for (const x of items) {
    const rec = kept.get(x.id);
    const text = x.label ?? '';
    const kind = x.kind !== undefined ? { kind: x.kind } : {};
    if (rec) {
      const c = nodeOf(st.state.records[rec]);
      if (nodeLabel(text) !== c.label || (x.kind !== undefined && fcKindName(x.kind) !== c.kind)) st.run('node.update', { node: rec, label: text, ...kind }, x.id);
      ids[x.id] = rec;
      keptNodes += 1;
    } else {
      ids[x.id] = st.run('node.add', { label: text, ...kind }, x.id);
      added += 1;
    }
  }

  const nodeFor = (item: string): string | null => {
    if (ids[item] !== undefined) return ids[item];
    const rec = imported[item];
    return rec && st.state.records[rec]?.type === 'node' ? rec : null;
  };
  let away = 0;
  let drawn = 0;
  let joined = 0;
  for (const e of joins) {
    const a = nodeFor(e.from);
    const b = nodeFor(e.to);
    if (!a || !b) {
      away += 1;
      continue;
    }
    const item = e.id === '' ? undefined : e.id;
    const rec = item === undefined ? undefined : kept.get(item);
    // 앞서 들인 화살표가 지운 상자와 함께 지워졌으면 다시 긋는다
    if (rec && st.state.records[rec]?.type === 'edge') {
      const c = edgeOf(st.state.records[rec]);
      const text = e.label ?? '';
      if (c.from !== a || c.to !== b || oneLine(text) !== c.label || (e.line !== undefined && e.line !== c.line)) {
        st.run('edge.update', { edge: rec, from: a, to: b, label: text, ...(e.line !== undefined ? { line: e.line } : {}) }, item);
      }
      ids[item!] = rec;
      keptEdges += 1;
      continue;
    }
    if (item === undefined && all(st.state, 'edge').some((r) => edgeOf(r).from === a && edgeOf(r).to === b)) {
      joined += 1;
      continue;
    }
    const made = st.run('edge.add', { from: a, to: b, ...(e.label !== undefined ? { label: e.label } : {}), ...(e.line !== undefined ? { line: e.line } : {}) }, item);
    if (item !== undefined) ids[item] = made;
    drawn += 1;
  }

  const dropped: ExchangeNote[] = [];
  if (away) dropped.push({ what: 'edges', count: away, note: 'An end is not in this import or an earlier import from the same screen' });
  if (d.shape === 'graph' && d.direction !== undefined) {
    const want = directionName(d.direction);
    const now = chartContent(st.state).direction;
    if (!want) dropped.push({ what: 'direction', note: `Not TB, BT, LR or RL; the chart keeps ${now}` });
    else if (want !== now && mode === 'replace') st.run('chart.update', { direction: want });
    else if (want !== now) dropped.push({ what: 'direction', note: `${want} is applied only with place replace; the chart keeps ${now}` });
  }
  // 스티커. options.keepStickers 일 때만 메모 id 를 붙이고, 그 상자에 이미 붙은 메모는 다시 붙이지 않는다(마인드맵과 같다)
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
        if (all(st.state, 'sticker').some((r) => stickerOf(r).memo === memo && stickerOf(r).node === ids[x.id])) continue;
        st.run('sticker.add', { memo, node: ids[x.id] }, x.id);
        attached += 1;
      }
    }
    if (notMemo) dropped.push({ what: 'stickers', count: notMemo, note: 'Not memo ids of this work (such as memo3)' });
  }

  const removedNodes = [...nodesBefore].filter((id) => !st.state.records[id]).length;
  const removedEdges = [...edgesBefore].filter((id) => !st.state.records[id]).length;
  const what = d.shape === 'graph' ? `${count(items.length, 'node')} and ${count(joins.length, 'edge')}` : count(items.length, 'item');
  const parts = [`Imported ${what} into the flowchart (${mode}): ${count(added, 'new node')}, ${count(drawn, 'new edge')}`];
  if (keptNodes || keptEdges) parts.push(`${count(keptNodes, 'node')} and ${count(keptEdges, 'edge')} imported before kept and updated`);
  if (joined) parts.push(`${count(joined, 'joining edge')} already there`);
  if (attached) parts.push(`${count(attached, 'sticker')} attached`);
  const left = orphanStickers(st.state).length - orphanStickers(s).length;
  if (left > 0) parts.push(orphanNote(left));
  if (removedNodes || removedEdges) parts.push(`${count(removedNodes, 'node')} and ${count(removedEdges, 'edge')} deleted`);
  if (d.shape === 'graph' && mode === 'replace' && chartContent(st.state).direction !== chartContent(s).direction) parts.push(`direction ${DIRECTION_WORD[chartContent(s).direction]} to ${DIRECTION_WORD[chartContent(st.state).direction]}`);
  const notes = checkFlow(
    nodesOf(st.state).map((r) => ({ id: r.id, ...nodeOf(r) })),
    edgesOf(st.state).map((r) => edgeOf(r)),
  );
  return { changes: st.changes, summary: `${parts.join(', ')}.${notes.length ? ` Check: ${notes.join(' ')}` : ''}`, dropped, ids };
}

const LIST_FIELDS: Record<string, ImportFieldSpec> = {
  label: { type: 'text', required: true, about: `Text in the box, up to ${MAX_LABEL} characters; line breaks are kept` },
  kind: { type: 'text', about: `Box kind: ${FC_KINDS.join(', ')}; another short name is kept and drawn as a process box. Left out: process` },
};
// 스티커는 메모 id 만 받고 options.keepStickers 일 때만 붙인다(마인드맵과 같다). 메모는 작업에 하나인 메모함의 것이라 같은 작업의 화면 사이에서만 뜻이 있다
const STICKERS_LEFT = 'Not attached. Give options.keepStickers to attach the memos again as stickers; ask the person first';
const STICKERS_FIELD: ImportFieldSpec = { type: 'ids', about: 'Memo ids of this work (memo3). Attached to the box as stickers only with options.keepStickers' };
const STICKER_OPTIONS = { keepStickers: { type: 'boolean' as const, about: 'Attach the memos in stickers to the boxes as stickers. Ask the person first' } };
const PLACE = {
  append: { about: 'Adds the boxes and arrows to the chart' },
  replace: { about: 'The data becomes the whole chart: boxes and arrows that are not in it are deleted. The title, playback sequences and recordings stay' },
};

const DATA: DataDeclaration = {
  exports: { shape: 'graph', summary: 'The chart as boxes (nodes) and arrows (edges): all of them, or the picked boxes with the arrows between them', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'graph',
      summary: 'Each node becomes a box and each edge an arrow. Nodes and edges imported before from the same screen are updated instead of added again',
      fields: {
        label: { type: 'text', about: `Text in the box, up to ${MAX_LABEL} characters; line breaks are kept. Left out: a box without text` },
        kind: LIST_FIELDS.kind,
        stickers: STICKERS_FIELD,
      },
      edgeFields: {
        label: { type: 'text', about: `Name of the arrow, one line of up to ${MAX_EDGE_LABEL} characters` },
        line: { type: 'text', values: [...LINES], about: 'Line of the arrow. Left out: solid' },
      },
      extras: { direction: 'Direction of the chart: TB, BT, LR or RL. Applied only with place replace' },
      place: PLACE,
      options: STICKER_OPTIONS,
      example: { place: { mode: 'append' } },
    },
    {
      shape: 'list',
      summary: 'Each item becomes a box, in order, and each box is joined to the next one by an arrow',
      fields: LIST_FIELDS,
      place: PLACE,
      example: { place: { mode: 'append' } },
    },
    {
      shape: 'tree',
      summary: 'Each item becomes a box, and each box is joined to the boxes of its children by arrows (a flow that splits)',
      fields: { ...LIST_FIELDS, stickers: STICKERS_FIELD },
      place: PLACE,
      options: STICKER_OPTIONS,
      example: { place: { mode: 'append' } },
    },
  ],
};

// --- 안내 ---

const AI_GUIDE = [
  'This screen is a flowchart: boxes (nodes) joined by arrows (edges) that show the flow of a task or a program. The screen places every box by itself in layers; you never give positions.',
  'Write node text and edge names in the language the person uses.',
  'To draw a whole flowchart, or to change many places at once, send one flow.mermaid with Mermaid flowchart text. Use the small operations (node.add, node.update, node.remove, edge.add, edge.update, edge.remove, chart.update) for small changes.',
  'flow.mermaid reads the first line flowchart TB (or graph TD, LR, RL, BT); node shapes A[text] and A(text) for process, A([text]) for start or end (start when nothing in the text comes into it, end otherwise), A{text} for decision, A[/text/] for input or output, A[[text]] for subprocess, A[(text)] for database, A((text)) for connector and A>text] for note, and A@{ shape: doc, label: "text" } with any shape name; arrows -->, -.-> (dotted) and ==> (thick); edge names as -->|yes| or -- yes -->; chains A --> B --> C and A & B --> C; quoted text A["text (with brackets)"]; <br> for a line break; %% comments; and a title in front matter (--- title: Name ---). It skips classDef, class, style, click, linkStyle, subgraph and end lines and says how many it skipped. If one line is wrong, it rejects the whole text with the line number and changes nothing.',
  'Node names in Mermaid text are keys. mode replace (the default) makes the text the whole chart: a node whose key is already in the chart keeps its id and only its kind and text change, so places the person pointed at stay; nodes and edges missing from the text are deleted; edges between the same two nodes keep their ids in order. mode merge only adds and changes: it deletes nothing, and an edge with the same two ends and the same name as an existing one is that edge. A node written without a shape keeps its kind and text; a new one gets its name as text and the kind process. The direction in the first line and the title in front matter change the chart only when you write them.',
  'To change a chart that is already there, read it with read_concept and scope "mermaid", change that text, and send it back with flow.mermaid. Do not retype a chart from memory.',
  `Node kinds: start, end, process, decision, io (input or output), subprocess, database, document, manual (manual input), connector (a small circle) and note (a comment; edges that touch it are drawn dotted). Kinds are not limited to this list: any short name (lowercase letters, digits and -, up to 30 characters) is kept and drawn as a process box with the name in small letters. Common other names are changed when saved: begin to start, stop to end, if to decision, input and output to io, db to database, doc to document, circle to connector, comment to note, and Mermaid shape names such as diamond, cyl, lean-r and stadium.`,
  'Each node has a key: a short name of English letters, digits, _ and - that is unique in the chart. node.add without key uses the node id as its key, and a key shaped like n12 is always that node\'s own id. In from, to and node, give a node id (n3) or a key; an id is tried first. Node text can be up to 500 characters and keeps line breaks.',
  'Every edge has its arrow head at the to end. line is solid (the default), dotted or thick. Give the edges that leave a decision short names such as yes and no. Two nodes can have several edges between them, and an edge can go back to an earlier step to make a loop. Deleting a node also deletes the edges that touch it.',
  'The direction is TB (top to bottom, the default), BT, LR or RL. The person can switch between top to bottom and left to right on the screen; keep the direction the person chose.',
  'A full read ends with Check: notices about a missing start or end node, nodes a start cannot reach, steps that never reach an end, and decisions with no exit or with unnamed exits. They block nothing. Fix them when they are mistakes, and leave them when the flow is meant that way.',
  'A sticker attaches a memo from the core memo box to a box (node). Stickers attach to boxes only, not to edges; to point at an edge, use core.link.add. The sticker itself has no text. To attach a memo that is already in the memo box, give its memo id (memo3) in memo of sticker.add. Do not copy it by creating a new memo with the same text. To write a new thought and attach it, create the memo with core.memo.add in the same request (give a $name with "as") and give that $name in memo of sticker.add. The same memo can be attached to other boxes too, but not twice to the same box.',
  'Ask the person before you attach or remove a sticker. Stickers are never attached or removed automatically. When a sticker is removed, the memo stays in the memo box. To change part of a memo, use core.memo.edit with the exact text. Use core.memo.update only to rewrite the whole memo. The picture shows only the number of memos on a box that has stickers, and the person selects the box and reads the text in the side panel. Stickers are not drawn in saved SVG or PNG files or in moving SVG files.',
  'Deleting a box (node.remove, or flow.mermaid replace without its key) does not delete its stickers: they remain and point to the deleted box, a full read lists them under Stickers left on deleted boxes, and the summary says how many remain. If a sticker is still useful, move it to another box with sticker.attach. If not, ask the person and remove it. A box whose key stays in the Mermaid text keeps its id and its stickers, so keep the keys when you rewrite the text. Mermaid text has no place for stickers; the "mermaid" read gives only their number.',
  'The person cannot add boxes, join them or change text on this screen; that is your job. The person can attach, edit, move and remove stickers on the screen. The person selects boxes or edges and sends them with words. Read them with read_selection; the description is the chart the person sees now. If a selected box was folded on the person\'s screen, the person spoke without seeing the flow after it.',
  'How to read this screen: read it as text with read_concept. The text has every node with its kind, text, stickers and the edges in and out, and every edge, so it holds all the content. Give a node id or an edge id in scope to read that place with the nodes right before and after it, and scope "mermaid" to get the whole chart as Mermaid text to edit. A picture costs as much input as its size and adds no content, so use read_image only to check how it looks: once after you first draw the chart or change it a lot, when the person asks how it looks, and to see the last picture of a playback sequence you wrote. Do not read the picture after a small change. There is no read_content for this screen.',
  'The flowchart can also play by itself. A playback sequence is a list of steps (unfold, fold, move the view, wait), and it is saved as a moving SVG file to put in a slide. The person records on the screen what to fold, unfold and zoom, and sends you the recording; you read it with read_selection and write a playback sequence with sequence.add so that it plays smoothly. You can also write one from the words of the person alone. Change a sequence with sequence.update, giving only the fields that change. Keep the recording unless the person asks you to remove it. A full read lists the playback sequences and the recordings.',
  'Folding follows the flow. A box with an arrow going forward (not one that goes back to an earlier step) has a fold mark. Folding it hides the arrows that leave it and the boxes that can be reached only through it; a box that another open path still reaches stays, and an arrow between two boxes that are still shown stays unless it leaves a folded box. Unfolding shows them again along the arrows. Folding a box without forward arrows does nothing. Boxes never move: every box keeps its place in the whole chart, and a box that appears comes out of the box above it in the flow. To show a flow step by step, fold every box at the start (list them all in "folded") and unfold them in order; if only the first box is folded, unfolding it shows everything at once. The target "branch" of a node is that box and the boxes that can be reached only through it.',
  'In a sequence, the ids in "folded", the node of unfold and fold, and the node of a view target are node ids; a key is changed to its node id when saved. Edges cannot be folded or targeted. Edge names are drawn in the moving picture and appear and hide with their arrows. The moving picture uses the direction of the chart when it is saved or read, so after the direction changes every sequence plays in the new direction. Box targets and recordings are in layout units of the direction they were made in, so after a direction change replace box targets with node targets.',
  'A saved picture has a white background. When it goes on a colored slide or page and the person wants no background, give "transparent": true in view, as { "sequence": "sq1", "transparent": true } for a moving SVG or { "transparent": true } alone for the still picture. The person makes the same choice with the Transparent background check box next to the save button of a playback sequence.',
  'When the person wants a moving picture, tell them how to record it: the red dot record button on the screen records what they fold, unfold and zoom (the round fold marks on the boxes, Fold all and Unfold all, dragging, the wheel and the zoom buttons), and clicking it again stops and sends the recording to you. They can also tell you the order in words. When the person wants the file, save it yourself with save_output and the view { "sequence": id } (add "transparent": true for no background). Then tell the person that it is in the Saved files list of the Outputs tab, where they can download it or put it in a slide. The person can also save it with the save button of the playback sequence in the side panel.',
  'Moving data to and from other screens: export_data gives a graph of nodes (label, kind, and stickers as memo ids) and edges (label, line), with direction beside it; keys are not exported and imported boxes get new keys. import_data takes a graph, a list (each box joined to the next) or a tree (each box joined to its children) whose items have this chart\'s fields: label (required in a list or tree) and kind, stickers on graph nodes and tree items, and label and line on graph edges. Stickers are attached only with options.keepStickers, after asking the person. Give map for a field with another name (such as title or name to label) and values or else for kinds or lines this chart does not have. Place: append adds to the chart, replace makes the data the whole chart (the title, sequences and recordings stay); direction is applied only with replace. Importing again from the same screen updates the boxes and arrows made before instead of adding new ones.',
].join(' ');
const FULL_GUIDE = `${AI_GUIDE}\n\n${SEQUENCE_GUIDE}`;

const EXAMPLE_TEXT = [
  'flowchart TB',
  '    start([Start]) --> ask[/Enter email/]',
  '    ask --> found{Account exists?}',
  '    found -->|yes| send[Send reset link]',
  '    found -->|no| fail[Show an error]',
  '    fail -.->|try again| ask',
  '    send --> done([Done])',
].join('\n');

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Flowchart',
  aiGuide: FULL_GUIDE,
  data: DATA,
  views: [
    {
      summary: 'The moving SVG of one playback sequence, drawn in the current direction of the chart. A still image cannot play, so read_image shows the last picture of the sequence.',
      input: { sequence: 'Playback sequence id', transparent: 'true leaves out the white background so the slide or page shows through. Left out or false keeps the white background' },
      example: { sequence: 'sq1' },
    },
    {
      summary: 'The still SVG of the whole chart without the white background.',
      input: { transparent: 'true leaves out the white background. Left out or false keeps it' },
      example: { transparent: true },
    },
  ],
  markGuide: 'Node text and edge names are plain text. Do not use marks inside the text. A line break in node text is written as <br> in read_concept and in Mermaid text, and node.add and node.update accept <br> or a real line break. For something created in the same request, give a $name with "as" and point to it in from, to or node.',
  operations: [
    {
      op: 'flow.mermaid',
      input: {
        text: 'Mermaid flowchart text that starts with "flowchart TB" (or graph TD, LR, RL, BT). Node names are keys',
        mode: 'replace (the default): the text becomes the whole chart; nodes with the same key keep their ids, and what is missing is deleted. merge: adds and changes only',
      },
      summary: 'Writes the flowchart from Mermaid text in one go. A wrong line rejects the whole text with its line number',
      example: [{ op: 'flow.mermaid', input: { text: EXAMPLE_TEXT } }],
    },
    {
      op: 'chart.update',
      input: { title: 'Title of the chart. Empty text removes it. Unchanged if left out', direction: 'TB (top to bottom), BT, LR (left to right) or RL. Unchanged if left out' },
      summary: 'Changes the title or the direction',
      example: [{ op: 'chart.update', input: { title: 'Password reset', direction: 'LR' } }],
    },
    {
      op: 'node.add',
      input: {
        kind: `Kind. ${FC_KINDS.join(', ')}, or any other short name. process if left out`,
        label: `Text in the box, up to ${MAX_LABEL} characters. Empty text is allowed. Required`,
        key: 'Short unique name (English letters, digits, _ and -). The node id if left out',
      },
      summary: 'Creates a node. Join it to others with edge.add',
      example: [
        { op: 'node.add', as: '$known', input: { kind: 'decision', label: 'Known device?', key: 'known' } },
        { op: 'node.add', as: '$code', input: { label: 'Send a code' } },
        { op: 'edge.add', input: { from: '$known', to: '$code', label: 'no' } },
      ],
    },
    { op: 'node.update', input: { node: 'Node id or key', kind: 'New kind. Unchanged if left out', label: 'New text. Unchanged if left out', key: 'New key. Unchanged if left out' }, summary: 'Changes the kind, the text or the key. The id stays the same' },
    { op: 'node.remove', input: { node: 'Node id or key' }, summary: 'Deletes a node and the edges that touch it. Stickers that were attached remain' },
    {
      op: 'edge.add',
      input: { from: 'Node id, key or $name where the edge starts', to: 'Node id, key or $name the arrow points to', label: `Short name, up to ${MAX_EDGE_LABEL} characters. No name if left out`, line: 'solid (the default), dotted or thick' },
      summary: 'Draws an arrow from one node to another. The arrow head is at the to end',
      example: [{ op: 'edge.add', input: { from: 'n3', to: 'n5', label: 'no', line: 'dotted' } }],
    },
    { op: 'edge.update', input: { edge: 'Edge id', label: 'New name. Empty text removes it', line: 'solid, dotted or thick', from: 'New start node', to: 'New end node' }, summary: 'Changes an edge. Fields left out stay as they are. The id stays the same' },
    { op: 'edge.remove', input: { edge: 'Edge id' }, summary: 'Deletes an edge. The two nodes stay' },
    {
      op: 'sticker.add',
      input: { memo: 'Memo id from the memo box (memo3), or the $name of a memo created with core.memo.add in the same request', node: 'Node id, key or $name of the box to attach to. Not an edge' },
      summary: 'Attaches a sticker to a box. Attach an existing memo, or create a new memo in the same request and attach it. Ask the person first',
      example: [
        { op: 'core.memo.add', as: '$m', input: { text: 'Ask the support team how long a reset link stays valid' } },
        { op: 'sticker.add', input: { memo: '$m', node: 'found' } },
      ],
    },
    { op: 'sticker.attach', input: { sticker: 'Sticker id', node: 'Node id or key of the box to move it to' }, summary: 'Moves a sticker to another box' },
    { op: 'sticker.remove', input: { sticker: 'Sticker id' }, summary: 'Removes a sticker. The memo stays in the memo box' },
    {
      op: 'sequence.add',
      input: {
        name: `Short name. Up to ${MAX_NAME} characters. A numbered name if left out`,
        start: 'The picture at the start: { "folded": [node ids or keys], "view": target }. Nothing folded and "all" if left out',
        steps: 'List of steps, as the guide for playback sequences says. Nodes are node ids or keys',
        loop: 'true to play again from the start. false if left out',
        hold: 'With loop, seconds to rest on the last picture. 2 if left out',
        recording: 'Recording id. Turns that recording into steps as it is, without refining. Do not give start and steps with it',
        width: `Width of the moving picture in pixels. ${FC_SEQ_SIZE.width} if left out`,
        height: `Height of the moving picture in pixels. ${FC_SEQ_SIZE.height} if left out`,
      },
      summary: 'Writes a playback sequence: the chart unfolds, folds and moves the view by itself in this order. A step whose node does not exist is skipped and reported',
      example: [
        {
          op: 'sequence.add',
          input: {
            name: 'Step by step',
            start: { folded: ['start', 'ask', 'found', 'send'], view: 'all' },
            steps: [
              { do: 'wait', seconds: 1 },
              { do: 'unfold', node: 'start' },
              { do: 'wait', seconds: 1 },
              { do: 'unfold', node: 'ask' },
              { do: 'wait', seconds: 1 },
              { do: 'view', target: { node: 'found', with: 'branch' } },
              { do: 'unfold', node: 'found', together: true },
              { do: 'wait', seconds: 2 },
              { do: 'view', target: 'all', seconds: 1.2 },
              { do: 'unfold', node: 'send', together: true },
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

export interface FlowchartLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
}

const logic: FlowchartLogic = {
  describe: () => DESCRIPTION,
  // 작업에 하나 있는 chart 는 처음부터 만든다. 방향은 위에서 아래다
  initialize: () => [{ id: '$chart', type: 'chart', prefix: 'chart', after: { title: '', direction: 'TB' } satisfies ChartContent }],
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
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'The flowchart does not make an output rewritten by the AI. The chart becomes an SVG file through renderOutput' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    const candidates = text === ''
      ? []
      : nodesOf(state)
        .filter((r) => {
          const label = nodeOf(r).label;
          return label !== '' && (text.includes(label) || label.includes(text));
        })
        .map((r) => ({ id: r.id, label: resolveLabel(state, r.id), why: 'The selected text overlaps the node text' }));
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
