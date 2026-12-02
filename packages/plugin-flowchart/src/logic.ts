// 순서도의 논리(docs/ko/plugins/flowchart.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 노드(종류와 글)를 화살표로 잇는 흐름을 AI 가 쓰고, 화면은 그것을 층으로 나눠 자동으로 배치해 그린다. 노드의 위치는 저장하지 않는다.
// 종류는 정해진 목록으로 막지 않는다(코드 보기의 언어와 같은 생각). 흔한 다른 이름은 저장할 때 바꾸고, 모르는 이름은 그대로 둔다.
// AI 는 Mermaid flowchart 글 한 덩어리로 넣을 수 있고(flow.mermaid), 범위 "mermaid" 로 읽어 고쳐 다시 넣는다. key 가 같은 노드는 id 가 이어진다.
// SDK 의 PluginLogic 밖에서 코어가 있으면 부르는 함수 둘(032 30절):
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.flowchart/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision }): 지금 순서도 전체를 SVG 파일로 만든다.
import type { CallContext, Description, PlanResult, PluginLogic, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { FC_KINDS, fcKindName, fcLabelRows, fcLayout, fcShapePaths, fcTagRow, fcTextRows, type FlowLayout } from './layout.js';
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
const VERSION = '0.1.1';
export const SELECTION_FORMAT = 'aic.flowchart/selection-1';
const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';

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
/** 화면이 그리는 데이터. 배치는 화면이 layout.js 와 같은 글로 계산한다. */
export interface ScreenData {
  title: string;
  direction: Direction;
  nodes: Array<{ id: string } & NodeContent>;
  edges: Array<{ id: string } & EdgeContent>;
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

/** 노드를 id 나 key 로 찾는다. id 를 먼저 본다. */
function nodeRef(s: S, v: unknown, what: string): RecordValue {
  if (typeof v !== 'string' || v === '') throw new Reject('INVALID_INPUT', `Give ${what} as a node id (n3) or a key`);
  const r = s.records[v];
  if (r) {
    if (r.type === 'node') return r;
    throw new Reject('INVALID_INPUT', `${v} is a ${r.type}, not a node (${what})`);
  }
  const hit = nodesOf(s).find((x) => nodeOf(x).key === v);
  if (hit) return hit;
  throw new Reject('TARGET_NOT_FOUND', `Cannot find node ${v} (${what}). Give a node id or a key from read_concept`);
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
    if (nodesOf(s).length >= MAX_NODES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_NODES} nodes`);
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
  // 화살표는 굳은 참조다. 노드를 지우면 거기 닿은 화살표도 같은 요청에서 지운다
  'node.remove': (s, input) => {
    const r = nodeRef(s, input.node, 'the node to delete');
    const cut = edgesOf(s).filter((x) => edgeOf(x).from === r.id || edgeOf(x).to === r.id);
    return {
      changes: [{ id: r.id, type: 'node', after: null }, ...cut.map((x) => ({ id: x.id, type: 'edge', after: null }))],
      summary: `Deleted node (${nameOf(s, r.id)}) ${nodeText(nodeOf(r))}${cut.length ? `, with ${count(cut.length, 'edge')} that touched it` : ''}`,
    };
  },
  'edge.add': (s, input, id, ctx) => {
    const from = nodeRef(s, input.from, 'the node the edge starts from (from)').id;
    const to = nodeRef(s, input.to, 'the node the edge goes to (to)').id;
    if (edgesOf(s).length >= MAX_EDGES) throw new Reject('INVALID_INPUT', `A flowchart can hold up to ${MAX_EDGES} edges`);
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
  if (mode === 'replace') {
    for (const r of nodes) {
      if (f.nodes.has(nodeOf(r).key)) continue;
      changes.push({ id: r.id, type: 'node', after: null });
      tally.nRemove += 1;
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
  if (r.type !== 'edge') return [];
  const out: ContentRef[] = [];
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
    } else if (r.type === 'chart') {
      charted = true;
      const c = r.content as ChartContent;
      if (directionName(c?.direction) !== c?.direction) err(id, 'bad_direction', `The direction of the chart must be TB, BT, LR or RL`);
      if (typeof c?.title !== 'string' || [...c.title].length > MAX_TITLE) err(id, 'bad_title', `The title of the chart must be text of up to ${MAX_TITLE} characters`);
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
  // 지운 노드를 남은 화살표가 가리키면 막는다
  const gone = changed.filter((id) => !candidate.records[id]);
  if (gone.length > 0) {
    const goneSet = new Set(gone);
    for (const r of Object.values(candidate.records)) {
      if (changedSet.has(r.id)) continue;
      for (const ref of refsOf(r)) if (goneSet.has(ref.to)) err(r.id, 'dangling_ref', `${r.id} points to ${ref.to}, which was deleted`);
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
  };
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
    else throw new Reject('INVALID_INPUT', `${id} is a ${r.type}. Give a node id, an edge id, or "mermaid"`);
  }
  return [...new Set(out)];
}

function conceptText(s: S, focus: string[] | null, mine: PendingChange[]): { text: string; records: string[] } {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const c = chartContent(s);
  const nodes = nodesOf(s);
  const edges = edgesOf(s);
  const head = `Flowchart${c.title ? ` "${c.title}"` : ''} (${DIRECTION_WORD[c.direction]}), ${count(nodes.length, 'node')}, ${count(edges.length, 'edge')}`;
  if (nodes.length === 0) {
    return { text: `${head}\nThe flowchart is empty. Draw the flow the person describes with one flow.mermaid (Mermaid flowchart text), or add nodes with node.add and join them with edge.add.`, records: [] };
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
    for (const e of shownEdges) if (edgeOf(e).to === r.id && edgeOf(e).from !== r.id) lines.push(`  <- (${e.id}) ${nameOf(s, edgeOf(e).from)}${tail(edgeOf(e))}`);
    for (const e of shownEdges) if (edgeOf(e).from === r.id) lines.push(`  -> (${e.id}) ${nameOf(s, edgeOf(e).to)}${tail(edgeOf(e))}`);
  }
  if (shownEdges.length) {
    lines.push('', 'Edges');
    for (const e of shownEdges) lines.push(`- (${e.id})${star(e.id)} ${edgeText(s, edgeOf(e))}`);
  }
  // 검사는 전체를 읽을 때만 적는다
  if (!focus) {
    const notes = checkFlow(nodes.map((r) => ({ id: r.id, ...nodeOf(r) })), edges.map(edgeOf));
    if (notes.length) lines.push('', 'Check (notices only; nothing is blocked)', ...notes.map((t) => `- ${t}`));
  }
  return { text: lines.join('\n'), records: [...shownNodes.map((r) => r.id), ...shownEdges.map((e) => e.id)] };
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const focus = readScope(s, scope);
  // 화면은 한 번에 받아 그림을 그린다. 좁혀 읽어도 JSON 은 전체다
  const json = screenData(s);
  if (focus === 'mermaid') {
    const text = formatMermaid(json, json.nodes, json.edges);
    return {
      text: `The flowchart as Mermaid text. Node names are keys. Change it and send it back with flow.mermaid; nodes that keep their key keep their id.\n\`\`\`mermaid\n${text}\`\`\``,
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
  if (r.type === 'chart') return `Chart ${id}: ${chartContent(s).title || 'no title'}`;
  return id;
}

// --- 선택 설명(설계 8절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다.
 * nodes 와 edges 는 사람이 고른 것, rev 는 그때 그린 revision, labels 는 그때의 이름이다(그 뒤 지워진 것이 무엇이었는지 적는 데 쓴다).
 * 고른 것이 없으면 순서도 전체에 대한 말이다.
 */
export interface FlowchartSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  nodes: string[];
  edges: string[];
  labels?: Record<string, string>;
}

const idList = (v: unknown) => Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string');

export function selectionProblem(v: unknown): string | null {
  const x = v as FlowchartSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!idList(x.nodes) || !idList(x.edges)) return 'nodes and edges of the selection must be lists of ids';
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
  if (sel.nodes.length === 0 && sel.edges.length === 0) {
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
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(설계 8절) ---

/** 파일에 그리는 색. 밝은 바탕 하나로 그린다. [채움, 테두리] */
const FILE_COLORS: Record<string, [string, string]> = {
  start: ['#e3f4e6', '#3a9a4a'], end: ['#e3f4e6', '#3a9a4a'], process: ['#ffffff', '#4b5563'], decision: ['#fdf3d6', '#b98c00'],
  io: ['#e1edfb', '#2f7fd6'], subprocess: ['#ffffff', '#4b5563'], database: ['#eee6fb', '#8a55d6'], document: ['#dcf3f1', '#1f9c95'],
  manual: ['#fdeedd', '#e07b1f'], connector: ['#ffffff', '#4b5563'], note: ['#fff6c9', '#b9932a'],
};
const UNKNOWN_COLORS: [string, string] = ['#f3f4f6', '#6b7280'];
const xml = (v: string) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 배치 결과를 독립 SVG 파일의 글로 옮긴다. 선, 상자, 화살표 이름의 차례로 그린다. */
export function svgText(m: FlowLayout, title: string, meta: string): string {
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${m.width}" height="${m.height}" viewBox="0 0 ${m.width} ${m.height}" font-family="system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif">`);
  if (title) out.push(`<title>${xml(title)}</title>`);
  out.push(`<!-- ${xml(meta).replace(/--/g, '- -')} -->`);
  out.push(`<rect width="${m.width}" height="${m.height}" fill="#ffffff"/>`);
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

function renderOutput(s: S, req: { format?: string; revision?: string }) {
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `The flowchart has one output format, svg (it does not make ${String(req?.format)})` };
  const data = screenData(s);
  if (data.nodes.length === 0) return { error: 'INVALID_STATE' as const, summary: 'The flowchart is empty. Draw it first' };
  const m = fcLayout(data.nodes, data.edges, data.direction);
  const name = [...(data.title || 'flowchart').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')].slice(0, 60).join('');
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${name}.svg`,
    content: svgText(m, data.title, `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`),
    basis: { revision: req?.revision ?? null, nodes: data.nodes.length, edges: data.edges.length, direction: data.direction },
  };
}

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
  'The person cannot add boxes, join them or change text on this screen; that is your job. The person selects boxes or edges and sends them with words. Read them with read_selection; the description is the chart the person sees now.',
  'How to read this screen: read it as text with read_concept. The text has every node with its kind, text and the edges in and out, and every edge, so it holds all the content. Give a node id or an edge id in scope to read that place with the nodes right before and after it, and scope "mermaid" to get the whole chart as Mermaid text to edit. A picture costs as much input as its size and adds no content, so use read_image only to check how it looks: once after you first draw the chart or change it a lot, and when the person asks how it looks. Do not read the picture after a small change. There is no read_content for this screen.',
].join(' ');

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
  aiGuide: AI_GUIDE,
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
    { op: 'node.remove', input: { node: 'Node id or key' }, summary: 'Deletes a node and the edges that touch it' },
    {
      op: 'edge.add',
      input: { from: 'Node id, key or $name where the edge starts', to: 'Node id, key or $name the arrow points to', label: `Short name, up to ${MAX_EDGE_LABEL} characters. No name if left out`, line: 'solid (the default), dotted or thick' },
      summary: 'Draws an arrow from one node to another. The arrow head is at the to end',
      example: [{ op: 'edge.add', input: { from: 'n3', to: 'n5', label: 'no', line: 'dotted' } }],
    },
    { op: 'edge.update', input: { edge: 'Edge id', label: 'New name. Empty text removes it', line: 'solid, dotted or thick', from: 'New start node', to: 'New end node' }, summary: 'Changes an edge. Fields left out stay as they are. The id stays the same' },
    { op: 'edge.remove', input: { edge: 'Edge id' }, summary: 'Deletes an edge. The two nodes stay' },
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
  describeSelection,
  renderOutput,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
