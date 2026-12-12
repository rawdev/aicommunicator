// 스토리 목록의 논리(011 5절과 6절, 017 5.3절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 0.2.0 은 장면마다 본문 문단(para)을 더했다(docs/ko/plugins/novel.md).
// 0.3.0 은 시각, 세계선, 달력, 메타데이터를, 0.3.1 은 장면의 세계선(meta.worlds)을 더했다(novel.md 16절, 16.13절).
// 0.4.0 은 장면을 폴더처럼 여러 단계로 묶는 묶음(group)을 더했다(novel.md 18절).
// 화면 사이에 넘기는 데이터(exportData, importData)는 draft_plugin_exchange.md 11절 3번의 둘째 묶음이다(story.md 9절).
import {
  applyTextEdits,
  boundAfterOrder,
  orderBetween,
  parseMarks,
  plainText,
  formatMarks,
  readTextEdits,
  sortKey,
  textEditFailText,
  TEXT_EDITS_MAX,
  type CallContext,
  type DataDeclaration,
  type Description,
  type ExchangeData,
  type ExchangeNote,
  type ExportRequest,
  type ImportContext,
  type ImportOk,
  type MarkNames,
  type PlanResult,
  type PluginLogic,
  type ProjectResult,
  type Segment,
  type StateSnapshot,
  type TextEdit,
  type TextEditChange,
  type TextEditsFail,
  type Violation,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { EARTH, EARTH_ID, checkCalendar, exampleText, formatAt, formatGap, formatSpan, parseTime, withBase, type CalendarData } from './calendar.ts';

const PACKAGE_ID = 'aic.story';
const VERSION = '0.8.0';
/** 화면이 보내는 선택의 모양(032 30절). 화면 ui/index.html 의 SELECTION_FORMAT 과 같다. */
const SELECTION_FORMAT = 'aic.story/selection-1';
/** 선택 설명에 옮겨 적는 줄 수의 한도. 넘으면 나머지 수만 적는다. */
const SELECTION_LINES = 12;
/** 선택 설명에 옮겨 적는 문단 글의 글자 수 한도(novel.md 24절). 넘으면 앞부분만 적고 장면을 범위에 넣어 읽으라고 적는다. */
const SELECTION_PARA_CHARS = 800;

interface NodeContent {
  name: string;
  kind: string;
  note: string;
}
interface RelationContent {
  a: string;
  b: string;
  name: string;
}
interface RowContent {
  list: 'fact' | 'scene';
  order: string;
  title?: string;
  /** 사실의 작중 시각(novel.md 16.2.2절). 장면의 시각은 meta.time 이다. */
  time?: TimeValue;
  meta?: RowMeta;
  /** 장면이 든 묶음(novel.md 18절). 없으면 맨 위 단계다. 사실은 묶지 않는다. */
  group?: string;
}
/** 장면의 묶음(novel.md 18절). 폴더처럼 묶음 안에 묶음이 든다. parent 가 null 이면 맨 위 단계다. order 는 같은 곳에 든 장면, 묶음과 함께 견준다. */
interface GroupContent {
  title: string;
  parent: string | null;
  order: string;
}
/** 절대시간의 구간 [lo, hi). 나노초 수를 10진 글자로 둔다(16.2.1절). written 은 적은 그대로다. */
interface TimeValue {
  lo: string;
  hi: string;
  written: { world: string | null; text: string };
}
/** 줄의 메타데이터(16.4절). 사실에는 worlds, 장면에는 facts, pov, time, worlds 가 있다. 모두 무른 참조다. */
interface RowMeta {
  facts?: string[];
  pov?: string;
  time?: TimeValue;
  worlds?: string[];
}
/** 세계선(16.3.1절). calendar 는 달력 record 의 id 나 내장 달력 earth 다. */
interface WorldContent {
  name: string;
  calendar: string;
  note: string;
}
/** 달력(16.3.2절). 자료만 있고 코드는 없다. */
interface CalendarContent {
  data: CalendarData;
}
/** 플러그인 설정(16.3.4절). 작품에 하나다. */
interface SettingsContent {
  defaultCalendar: string;
}
interface LineContent {
  parent: string;
  order: string;
  text: Segment[];
}
/** 본문 문단 하나(novel.md 3절). 장면 안에서만 순서가 있다. */
interface ParaContent {
  scene: string;
  order: string;
  text: Segment[];
}
/** 스티커는 메모함의 메모를 화면에 붙인 것이다. 메모의 글은 없고 메모 id 로 코어에 물어 가져온다(029 2.2절). */
interface StickerContent {
  memo: string;
  target: string | null;
  basis: 'target' | 'canvas';
  pos: [number, number];
}

/** 코어 메모의 id 모양. 코어가 앞 글자를 예약했다. */
const MEMO_ID = /^memo\d+$/;

class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

/**
 * 들이기(importData)가 상태에 붙이는 표(트리와 같은 방법, plugin-guide 3.12절). 들이기는 조작 처리기를 문단마다 부르므로, 처리기마다 모든 record 를
 * 훑으면 장면 300개에 문단 6000개를 들이는 데 실행기의 한도를 넘는다. stepper 가 변경을 얹을 때마다 표를 함께 고친다. 코어가 넘긴 상태에는 표가
 * 없어 전처럼 훑는다.
 * - TYPED: all 이 낸 종류별 목록. Object.values 의 차례를 지킨다(있던 키는 제자리, 새 키는 맨 뒤, 지운 키는 빠진다).
 * - KIDS: 글 줄은 든 줄(parent)마다, 문단은 든 장면(scene)마다 linesOf, parasOf 의 차례(keyOf)로 든 목록과 그 키.
 * - NEST: 묶음(맨 위 단계는 null)마다 그 안에 든 장면과 묶음을 keyOf 차례로. sceneTree 의 children 과 같다. 장면을 더할 때마다 나무를 다시 지어
 *   정렬하지 않게 한다. 고리에 든 묶음이 있는 상태에는 붙이지 않는다(그때는 나무를 지어야 차례가 나온다).
 */
interface Kids {
  list: RecordValue[];
  keys: string[];
}
const TYPED = new WeakMap<StateSnapshot, Map<string, RecordValue[]>>();
const KIDS = new WeakMap<StateSnapshot, Map<string, Kids>>();
const NEST = new WeakMap<StateSnapshot, Map<string | null, Kids>>();
const all = (s: StateSnapshot, type: string): RecordValue[] => {
  const typed = TYPED.get(s);
  if (!typed) return Object.values(s.records).filter((r) => r.type === type);
  let list = typed.get(type);
  if (!list) typed.set(type, (list = Object.values(s.records).filter((r) => r.type === type)));
  // 부르는 쪽이 정렬해 바꾸므로 사본을 준다
  return list.slice();
};
const byIdNumber = (a: RecordValue, b: RecordValue) => {
  const na = Number(a.id.replace(/\D/g, ''));
  const nb = Number(b.id.replace(/\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const keyOf = (r: RecordValue) => sortKey((r.content as { order: string }).order, r.id);

/** KIDS 의 칸 이름. 글 줄과 문단이 아니면 null 이다. */
function kidsKey(r: RecordValue): string | null {
  if (r.type === 'line') return `line ${(r.content as LineContent).parent}`;
  if (r.type === 'para') return `para ${(r.content as ParaContent).scene}`;
  return null;
}

/** KIDS 에 글 줄이나 문단을 넣거나(1) 뺀다(-1). */
function kidsPut(kids: Map<string, Kids>, r: RecordValue, sign: 1 | -1): void {
  const k = kidsKey(r);
  if (k !== null) sortedPut(slot(kids, k), r, sign);
}

/** 표의 한 칸. 없으면 빈 칸을 만든다. */
function slot<K>(table: Map<K, Kids>, k: K): Kids {
  let e = table.get(k);
  if (!e) table.set(k, (e = { list: [], keys: [] }));
  return e;
}

/** 표의 한 칸에 record 를 keyOf 차례로 넣거나(1) 뺀다(-1). 키에 id 가 들어 있어 같은 키는 없으므로 정렬한 차례와 같다. */
function sortedPut(e: Kids, r: RecordValue, sign: 1 | -1): void {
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

/** 들이기의 표에 든 글 줄이나 문단(차례대로). 표가 없으면 null 이다. */
function kidsOf(s: StateSnapshot, type: 'line' | 'para', parent: string): RecordValue[] | null {
  const kids = KIDS.get(s);
  return kids ? (kids.get(`${type} ${parent}`)?.list ?? []).slice() : null;
}

/** 들이기의 표: 사실 목록(keyOf 차례). 사실을 더할 때마다 모든 줄을 정렬하지 않게 한다. */
const FACTS = new WeakMap<StateSnapshot, Kids>();

function rowsOf(s: StateSnapshot, list: 'fact' | 'scene'): RecordValue[] {
  const facts = list === 'fact' ? FACTS.get(s) : undefined;
  if (facts) return facts.list.slice();
  return all(s, 'row')
    .filter((r) => (r.content as RowContent).list === list)
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}

/** 장면이나 묶음이 든 묶음. 적지 않았거나 가리키는 묶음이 없으면 맨 위 단계(null)다. */
function containerOf(s: StateSnapshot, r: RecordValue): string | null {
  const g = r.type === 'group' ? (r.content as GroupContent).parent : r.type === 'row' ? ((r.content as RowContent).group ?? null) : null;
  return g && s.records[g]?.type === 'group' ? g : null;
}

const isSceneOrGroup = (r: RecordValue) => r.type === 'group' || (r.type === 'row' && (r.content as RowContent).list === 'scene');

interface SceneTree {
  /** 묶음 id(맨 위 단계는 null)마다 그 안에 든 장면과 묶음, 차례대로. 저장된 그대로라 조작이 순서를 정할 때 쓴다. */
  children: Map<string | null, RecordValue[]>;
  /** 펼친 나무. children 과 같되, 고리에 든 묶음은 맨 위 단계에 놓아 늘 나무가 된다. 화면과 글은 이것을 그린다. */
  placed: Map<string | null, RecordValue[]>;
  /** 읽는 차례의 장면. 묶음을 위에서부터 펼쳐 읽은 순서다. */
  scenes: RecordValue[];
  /** 같은 방법으로 펼친 묶음의 차례. */
  groups: RecordValue[];
  depth: Map<string, number>;
  /** 묶음과 장면을 펼친 차례 그대로. 화면과 AI 의 글이 이 차례로 그린다. */
  flat: { r: RecordValue; depth: number }[];
}

/** 장면 목록의 나무(novel.md 18절). 묶음이 없으면 scenes 는 order 차례 그대로다. */
function sceneTree(s: StateSnapshot): SceneTree {
  const children = new Map<string | null, RecordValue[]>();
  const nest = NEST.get(s);
  // 들이기의 표가 있으면 이미 차례대로 든 목록을 베낀다
  if (nest) for (const [c, e] of nest) children.set(c, e.list.slice());
  else {
    for (const r of Object.values(s.records)) {
      if (!isSceneOrGroup(r)) continue;
      const c = containerOf(s, r);
      const xs = children.get(c);
      if (xs) xs.push(r);
      else children.set(c, [r]);
    }
    for (const xs of children.values()) xs.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  }
  const scenes: RecordValue[] = [];
  const groups: RecordValue[] = [];
  const depth = new Map<string, number>();
  const flat: { r: RecordValue; depth: number }[] = [];
  const placed = new Map<string | null, RecordValue[]>();
  const seen = new Set<string>();
  const place = (container: string | null, r: RecordValue) => {
    const xs = placed.get(container);
    if (xs) xs.push(r);
    else placed.set(container, [r]);
  };
  const walk = (container: string | null, d: number) => {
    for (const r of children.get(container) ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      depth.set(r.id, d);
      flat.push({ r, depth: d });
      place(container, r);
      if (r.type === 'group') {
        groups.push(r);
        walk(r.id, d + 1);
      } else scenes.push(r);
    }
  };
  walk(null, 0);
  // 두 사람이 두 묶음을 동시에 서로의 안으로 옮기면 합친 상태에 고리가 남을 수 있다. 코어의 합치기는 같은 record 와 지운 대상만
  // 부딪힘으로 보기 때문이다. 고리에 든 묶음은 id 차례로 맨 위 단계의 맨 뒤에 펼쳐 잃지 않게 한다. 그 묶음을 한 번 옮기면 풀린다
  const stray = all(s, 'group')
    .filter((r) => !seen.has(r.id))
    .sort(byIdNumber);
  for (const r of stray) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    depth.set(r.id, 0);
    flat.push({ r, depth: 0 });
    place(null, r);
    groups.push(r);
    walk(r.id, 1);
  }
  return { children, placed, scenes, groups, depth, flat };
}

/** 읽는 차례의 장면. */
const scenesOf = (s: StateSnapshot) => sceneTree(s).scenes;

/** 묶음(맨 위 단계는 null) 안에 든 장면과 묶음, 차례대로. 들이기의 표가 있으면 나무를 짓지 않는다. */
function childrenOf(s: StateSnapshot, container: string | null): RecordValue[] {
  const nest = NEST.get(s);
  return nest ? (nest.get(container)?.list ?? []).slice() : (sceneTree(s).children.get(container) ?? []);
}

/** 읽는 차례의 마지막 장면. 들이기의 표가 있으면 나무를 짓지 않고 맨 위 단계의 끝에서 묶음 안으로 내려가며 찾는다(고리가 없어 같은 장면이다). */
function lastScene(s: StateSnapshot): RecordValue | undefined {
  const nest = NEST.get(s);
  if (!nest) return scenesOf(s).at(-1);
  const down = (container: string | null): RecordValue | undefined => {
    const xs = nest.get(container)?.list ?? [];
    for (let i = xs.length - 1; i >= 0; i -= 1) {
      const found = xs[i].type === 'group' ? down(xs[i].id) : xs[i];
      if (found) return found;
    }
    return undefined;
  };
  return down(null);
}

/** container 가 group 자신이거나 그 안에 든 묶음인가. 묶음을 자기 안으로 옮기지 못하게 한다. */
function within(s: StateSnapshot, container: string | null, group: string): boolean {
  const seen = new Set<string>();
  for (let g = container; g && !seen.has(g); g = (s.records[g]?.content as GroupContent | undefined)?.parent ?? null) {
    if (g === group) return true;
    seen.add(g);
  }
  return false;
}

/** 묶음의 이름. "group "1부"" 처럼 요약에 쓴다. 맨 위 단계는 null 이다. */
function groupName(s: StateSnapshot, id: string | null): string {
  if (id === null) return 'the top level';
  const c = s.records[id]?.content as GroupContent | undefined;
  return c ? `group "${c.title}"` : `group ${id}`;
}

/** 묶음 안의 장면 수(하위 묶음 것까지). */
function sceneCount(t: SceneTree, group: string): number {
  let n = 0;
  for (const r of t.placed.get(group) ?? []) n += r.type === 'group' ? sceneCount(t, r.id) : 1;
  return n;
}

function withGroup(c: RowContent, container: string | null): RowContent {
  const { group: _g, ...rest } = c;
  return container ? { ...rest, group: container } : rest;
}

/**
 * 장면이나 묶음을 놓을 곳(novel.md 18.2절). key 칸(장면은 group, 묶음은 parent)을 주면 그 안이고, 주지 않으면 after 가 든 곳이다.
 * 둘 다 없으면 none 을 따른다. after 가 undefined 면 그곳의 맨 뒤다.
 */
function placeInput(
  s: StateSnapshot,
  input: Record<string, unknown>,
  key: 'group' | 'parent',
  self: RecordValue | null,
  none: () => { container: string | null; after: string | null | undefined },
): { container: string | null; after: string | null | undefined } {
  const after = afterInput(input);
  let a: RecordValue | undefined;
  if (typeof after === 'string') {
    a = need(s, after, ['row', 'group'], 'previous scene or group');
    if (a.type === 'row' && (a.content as RowContent).list !== 'scene') throw new Reject('INVALID_INPUT', `${after} is a fact row. Give a scene or a group in the scene list`);
    if (self && a.id === self.id) throw new Reject('INVALID_INPUT', 'Cannot move it after itself');
  }
  let container: string | null;
  if (key in input && input[key] !== undefined) {
    const v = input[key];
    container = v === null ? null : need(s, v, ['group'], 'group').id;
  } else if (a) container = containerOf(s, a);
  else if (after === null) container = self ? containerOf(s, self) : null;
  else return none();
  if (a && containerOf(s, a) !== container) throw new Reject('INVALID_INPUT', `${a.id} is not in ${groupName(s, container)}`);
  if (self?.type === 'group' && within(s, container, self.id)) throw new Reject('INVALID_INPUT', `Cannot move ${groupName(s, self.id)} into itself`);
  return { container, after };
}

function linesOf(s: StateSnapshot, parent: string): RecordValue[] {
  return (
    kidsOf(s, 'line', parent) ??
    all(s, 'line')
      .filter((r) => (r.content as LineContent).parent === parent)
      .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1))
  );
}

function parasOf(s: StateSnapshot, scene: string): RecordValue[] {
  return (
    kidsOf(s, 'para', scene) ??
    all(s, 'para')
      .filter((r) => (r.content as ParaContent).scene === scene)
      .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1))
  );
}

/** 장면 id 인가. 본문은 장면에만 있다. */
function isScene(s: StateSnapshot, id: string): boolean {
  const r = s.records[id];
  return r?.type === 'row' && (r.content as RowContent).list === 'scene';
}

/** "paragraph b3 of scene 2"(novel.md 6절). */
function paraLabel(s: StateSnapshot, id: string): string {
  const scene = (s.records[id]?.content as ParaContent | undefined)?.scene;
  const k = scene ? scenesOf(s).findIndex((x) => x.id === scene) : -1;
  return k >= 0 ? `paragraph ${id} of scene ${k + 1}` : `paragraph ${id}`;
}

function rowLabel(s: StateSnapshot, id: string): string | undefined {
  const r = s.records[id];
  if (!r || r.type !== 'row') return undefined;
  const c = r.content as RowContent;
  if (c.list === 'fact') return c.title ? `Fact: ${c.title}` : 'Fact';
  const k = scenesOf(s).findIndex((x) => x.id === id);
  return c.title ? `Scene ${k + 1}: ${c.title}` : `Scene ${k + 1}`;
}

function names(s: StateSnapshot): MarkNames {
  return {
    node: (id) => (s.records[id]?.content as NodeContent | undefined)?.name,
    row: (id) => rowLabel(s, id),
  };
}

function need(s: StateSnapshot, id: unknown, types: string[], what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `The ${what} id is required`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find the ${what} ${id}`);
  if (!types.includes(r.type)) throw new Reject('INVALID_INPUT', `${id} is not a ${what}`);
  return r;
}

function textInput(input: Record<string, unknown>, key: string, ctx: CallContext, what: string): string {
  const v = input[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Reject('INVALID_INPUT', `The ${what} is empty`);
  guardTemp(v, ctx);
  return v;
}

function optText(input: Record<string, unknown>, key: string, ctx: CallContext): string | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${key} must be text`);
  guardTemp(v, ctx);
  return v;
}

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다.
function guardTemp(text: string, ctx: CallContext) {
  if (ctx.tempNames.includes(text)) throw new Reject('INVALID_INPUT', `"${text}" is the same as a temporary name in this request, so it cannot be used as text`);
}

/**
 * 들이기가 조작 처리기에 넘기는 문맥. 이 문맥으로 부른 처리기는 글을 표시로 읽지 않고 보통 글 한 조각으로 둔다. 다른 화면의 글에 [Mina](n1) 같은
 * 모양이 있어도 이 화면의 node 를 가리키는 것이 아니기 때문이다. 코어가 plan 에 넘기는 문맥은 여기에 들지 않는다.
 */
const PLAIN = new WeakSet<CallContext>();

function toSegments(s: StateSnapshot, text: string, ctx: CallContext): Segment[] {
  if (PLAIN.has(ctx)) {
    guardTemp(text, ctx);
    return [text];
  }
  const out: Segment[] = [];
  for (const part of parseMarks(text)) {
    if (typeof part === 'string') {
      guardTemp(part, ctx);
      out.push(part);
      continue;
    }
    const { id, text: shown } = part.mark;
    const rec = s.records[id];
    if (!rec) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id} that a mark in the text points to: [${shown}](${id})`);
    if (rec.type === 'node') {
      const name = (rec.content as NodeContent).name;
      out.push(shown === '' || shown === name ? { node: id } : { node: id, text: shown });
    } else if (rec.type === 'row') {
      out.push({ row: id });
    } else {
      throw new Reject('INVALID_INPUT', `A mark in the text can point only to a node, a fact or a scene: ${id}`);
    }
  }
  return out;
}

function positionInput(input: Record<string, unknown>): [number, number] | undefined {
  const p = input.position;
  if (p === undefined || p === null) return undefined;
  if (!Array.isArray(p) || p.length !== 2 || !p.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new Reject('INVALID_INPUT', 'position must be a list of two numbers');
  }
  return [p[0], p[1]];
}

// 5.6절의 기본 배치 규칙
const ATTACHED_POS: [number, number] = [1, 0];
const DETACHED_POS: [number, number] = [0.95, 0.05];

function newOrder(sibs: RecordValue[], afterId: string | null | undefined, self?: string): string {
  // 새로 놓는 것(self 없음)은 거를 것이 없다. 들이기가 문단을 수천 번 더하므로 그때는 목록을 다시 만들지 않는다
  const list = self === undefined ? sibs : sibs.filter((r) => r.id !== self);
  let leftIdx: number;
  if (afterId === undefined) leftIdx = list.length - 1;
  else if (afterId === null) leftIdx = -1;
  else leftIdx = list.findIndex((r) => r.id === afterId);
  const left = leftIdx >= 0 ? list[leftIdx] : undefined;
  const right = list[leftIdx + 1];
  const leftKey = left
    ? left.id.startsWith('$')
      ? boundAfterOrder((left.content as { order: string }).order)
      : keyOf(left)
    : undefined;
  const rightKey = right ? (right.id.startsWith('$') ? (right.content as { order: string }).order : keyOf(right)) : undefined;
  return orderBetween(leftKey, rightKey);
}

/** 순서 키. 같은 요청에서 만든 것(임시 이름)은 id 가 아직 없어 order 로 경계를 만든다(newOrder 와 같다). */
const leftKey = (r: RecordValue) => (r.id.startsWith('$') ? boundAfterOrder((r.content as { order: string }).order) : keyOf(r));
const rightKey = (r: RecordValue) => (r.id.startsWith('$') ? (r.content as { order: string }).order : keyOf(r));

/** 묶음에 넣을 장면과 묶음의 목록. 같은 것을 두 번 주면 한 번만 넣는다. */
function itemsInput(s: StateSnapshot, v: unknown): RecordValue[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Reject('INVALID_INPUT', 'items must be a list of scene and group ids');
  const out: RecordValue[] = [];
  for (const x of v) {
    const r = need(s, x, ['row', 'group'], 'scene or group to put in');
    if (r.type === 'row' && (r.content as RowContent).list !== 'scene') throw new Reject('INVALID_INPUT', `${r.id} is a fact row. A group holds only scenes and groups`);
    if (!out.some((y) => y.id === r.id)) out.push(r);
  }
  return out;
}

/** "3 scenes", "1 group". */
const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "3 scenes and 1 group". */
function countText(items: RecordValue[]): string {
  const scenes = items.filter((x) => x.type === 'row').length;
  return [scenes ? countOf(scenes, 'scene') : '', items.length - scenes ? countOf(items.length - scenes, 'group') : ''].filter(Boolean).join(' and ');
}

/** 장면과 묶음을 container 안의 두 키 사이에 주어진 차례로 놓는 변경. */
function intoGroup(items: RecordValue[], container: string | null, lo: string | undefined, hi: string | undefined): Change[] {
  let prev = lo;
  return items.map((r): Change => {
    const order = orderBetween(prev, hi);
    prev = boundAfterOrder(order);
    return r.type === 'group'
      ? { id: r.id, type: 'group', after: { ...(r.content as GroupContent), parent: container, order } satisfies GroupContent, moved: true }
      : { id: r.id, type: 'row', after: withGroup({ ...(r.content as RowContent), order }, container), moved: true };
  });
}

function afterInput(input: Record<string, unknown>): string | null | undefined {
  const v = input.after;
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'after must be the id of the item before');
  return v;
}

function posRefs(after: string | null | undefined): Record<string, string> | undefined {
  return typeof after === 'string' ? { after } : undefined;
}

/** 본문의 장면. 장면 id 나 같은 요청의 $이름이고, 사실 줄이면 거절한다. */
function sceneInput(s: StateSnapshot, v: unknown): RecordValue {
  const r = need(s, v, ['row'], 'scene');
  if ((r.content as RowContent).list !== 'scene') throw new Reject('INVALID_INPUT', `${r.id} is not a scene. Only scenes have body text`);
  return r;
}

/** 요약에 넣는 글은 앞부분만. 문단은 길 수 있다. */
const CLIP = 40;
const clip = (t: string) => (t.length > CLIP ? `${t.slice(0, CLIP)}...` : t);

/**
 * 문단을 고친 요약에 넣을 두 글. 앞뒤의 같은 글을 줄이고 바뀐 곳과 그 둘레만 남긴다. 앞부분만 자르면 바뀐 곳이 뒤에 있을 때
 * read_changes 와 바뀐 기록에 무엇이 바뀌었는지가 보이지 않는다(손 실험 2026-11-09). 글자는 코드 포인트로 센다.
 */
const AROUND = 12;
const SPAN = 80;
function changedParts(before: string, after: string): [string, string] {
  const a = Array.from(before);
  const b = Array.from(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q += 1;
  const part = (x: string[]) => {
    const from = Math.max(0, p - AROUND);
    const to = Math.min(x.length, x.length - q + AROUND);
    const mid = x.slice(from, to);
    const cut = mid.length > SPAN;
    return `${from > 0 ? '...' : ''}${(cut ? mid.slice(0, SPAN) : mid).join('')}${cut || to < x.length ? '...' : ''}`;
  };
  return [part(a), part(b)];
}

/**
 * 글을 통째로 바꾼 요약(para.update, line.update). 앞뒤의 같은 글을 줄여 바뀐 곳과 그 둘레만 적는다. 글 줄도 길 수 있어 문단과 같게 한다
 * (rawdev 2026-12-09, 줄 전체를 바꾸기 앞뒤로 두 번 적으면 요약이 보낸 글보다 길었다).
 */
function rewriteSummary(s: StateSnapshot, id: string, before: Segment[], after: Segment[]): string {
  const n = names(s);
  const was = plainText(before, n);
  const now = plainText(after, n);
  // 같은 글을 보내도 받는다. 보이는 글이 같으면 바뀐 곳이 없으니 그렇다고 적는다
  if (JSON.stringify(before) === JSON.stringify(after)) return `${id}: nothing changed`;
  if (was === now) return `${id}: only the marks in the text changed "${clip(now)}"`;
  const [x, y] = changedParts(was, now);
  return `${id}: from "${x}" to "${y}"`;
}

// ── 찾아 바꾸기(rawdev 2026-12-09) ──────────────────────────────────────────
// 문단과 글 줄의 일부를 코어의 core.memo.edit 처럼 정확한 글을 찾아 바꾼다. 낱말 하나를 고치려고 문단 전체를 다시 보내지 않게 하고, 그사이 사람이
// 고친 곳은 찾기가 실패해 덮어쓰지 않는다. 찾기는 read_concept 가 보이는 글(표시 [Mina](n1) 포함)에서 하고, 결과는 para.update, line.update 와
// 같은 길(textInput, toSegments)로 다시 읽는다. 하나라도 실패하면 아무것도 바꾸지 않는다.

/** 고치기의 요약에 넣는 바뀐 곳의 수. 나머지는 수만 적는다(코어의 core.memo.edit 와 같다). */
const EDIT_SNIPPETS_SHOWN = 10;
/** body.edit 에서 고칠 곳 하나마다 바뀐 곳을 보이는 문단의 수. 나머지 문단은 수만 적는다. */
const BODY_EDIT_PARAS_SHOWN = 3;
/** body.edit 가 여러 곳에 맞아 거절할 때 적는 문단 id 의 수. */
const BODY_EDIT_MATCHES_SHOWN = 10;

/** 고치기의 edits 입력. 모양이 틀리면 거절한다. */
function editsInput(value: unknown): TextEdit[] {
  const read = readTextEdits(value);
  if (!read.ok) throw new Reject('INVALID_INPUT', read.message);
  return read.edits;
}

/** "b3: 2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". 코어의 고치기 요약과 같은 모양이다. 글 전체는 넣지 않는다. */
function editSummary(what: string, changes: TextEditChange[]): string {
  const shown = changes.slice(0, EDIT_SNIPPETS_SHOWN).map((c) => `"${c.snippet}"${c.count > 1 ? ` (${c.count} places)` : ''}`);
  const more = changes.length > shown.length ? `; ${changes.length - shown.length} more not shown` : '';
  return `${what}: ${countOf(changes.length, 'edit')}: ${shown.join('; ')}${more}`;
}

/** 찾아 바꾼 글을 고치기와 같은 길로 다시 읽는다. 빈 글이 되면 지우는 조작을 알려 거절한다. 거절 글 앞에는 그 record 를 적는다. */
function editedText(s: StateSnapshot, text: string, ctx: CallContext, id: string, remove: string): Segment[] {
  if (text.trim() === '') throw new Reject('INVALID_INPUT', `${id} would be empty after the edits. To remove it, use ${remove}. Nothing was changed`);
  try {
    return toSegments(s, textInput({ text }, 'text', ctx, 'text'), ctx);
  } catch (e) {
    if (e instanceof Reject) throw new Reject(e.code, `${id}: ${e.message}. Nothing was changed`);
    throw e;
  }
}

/** 문단이나 글 줄 하나의 찾아 바꾸기(para.edit, line.edit). reread 는 그 글을 다시 읽는 방법이다. */
function editOne(s: StateSnapshot, r: RecordValue, input: Record<string, unknown>, ctx: CallContext, reread: string, remove: string): { changes: Change[]; summary: string } {
  const c = r.content as LineContent | ParaContent;
  const edits = editsInput(input.edits);
  const res = applyTextEdits(formatMarks(c.text, names(s)), edits);
  if (!res.ok) throw new Reject('INVALID_INPUT', `${r.id}: ${textEditFailText(res, reread)}`);
  return { changes: [{ id: r.id, type: r.type, after: { ...c, text: editedText(s, res.text, ctx, r.id, remove) } }], summary: editSummary(r.id, res.changes) };
}

/** 같은 이름을 여러 번 묻는 글 옮기기에 쓴다. 장면 이름은 물을 때마다 장면 나무를 지으므로 id 마다 한 번만 묻는다. */
function namesOnce(s: StateSnapshot): MarkNames {
  const n = names(s);
  const rows = new Map<string, string | undefined>();
  return {
    node: n.node,
    row: (id) => {
      if (!rows.has(id)) rows.set(id, n.row(id));
      return rows.get(id);
    },
  };
}

/** body.edit 의 범위. scenes 를 빼면 모든 장면이고, 주면 그 장면들이다. 읽는 차례로 둔다. */
function bodyScope(s: StateSnapshot, v: unknown): { scenes: string[]; label: string } {
  const order = scenesOf(s).map((r) => r.id);
  if (v === undefined || v === null) return { scenes: order, label: 'all scenes' };
  if (!Array.isArray(v) || v.length === 0) throw new Reject('INVALID_INPUT', 'scenes must be a non-empty list of scene ids. Leave it out to edit the body text of every scene');
  const want = new Set(v.map((x) => sceneInput(s, x).id));
  const scenes = order.filter((id) => want.has(id));
  return { scenes, label: scenes.length === 1 ? `${(rowLabel(s, scenes[0]) ?? scenes[0]).split(':')[0]} (${scenes[0]})` : countOf(scenes.length, 'scene') };
}

/** 장면들의 본문 문단, 읽는 차례로. 모든 record 를 한 번만 훑는다. 장면마다 parasOf 로 훑으면 큰 작품에서 실행기의 한도에 가까워진다. */
function parasIn(s: StateSnapshot, scenes: string[]): RecordValue[] {
  const by = new Map<string, RecordValue[]>(scenes.map((id) => [id, []]));
  for (const r of all(s, 'para')) by.get((r.content as ParaContent).scene)?.push(r);
  return scenes.flatMap((id) => by.get(id)!.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1)));
}

/**
 * 여러 장면의 본문에서 같은 글을 한 조작으로 찾아 바꾼다(rawdev 2026-12-09, 지명 하나를 바꾸려고 문단을 하나씩 통째로 다시 보낸 일). 고칠 곳마다
 * 범위의 모든 문단을 차례로 보고, 앞의 고칠 곳을 적용한 글에서 찾는다. all 이 없으면 범위 전체에서 한 곳에만 맞아야 하고(문단 하나의 고치기와 같은
 * 뜻이다), all 이면 모든 문단의 맞는 곳을 모두 바꾼다. 한 곳도 맞지 않으면 skipMissing 이 아닌 한 거절한다. 하나라도 실패하면 아무것도 바꾸지 않는다.
 * 요약에는 고칠 곳마다 바꾼 곳과 문단의 수, 그리고 문단 몇 개의 바뀐 곳만 적는다.
 */
function bodyEdit(s: StateSnapshot, input: Record<string, unknown>, ctx: CallContext): { changes: Change[]; summary: string } {
  const edits = editsInput(input.edits);
  if (input.skipMissing !== undefined && typeof input.skipMissing !== 'boolean') throw new Reject('INVALID_INPUT', 'skipMissing must be true or false');
  const scope = bodyScope(s, input.scenes);
  const paras = parasIn(s, scope.scenes);
  if (paras.length === 0) throw new Reject('INVALID_INPUT', `There is no body text in ${scope.label}. Nothing was changed`);
  const n = namesOnce(s);
  const was = paras.map((b) => formatMarks((b.content as ParaContent).text, n));
  const texts = was.slice();
  const fail = (f: TextEditsFail, extra = '') =>
    new Reject('INVALID_INPUT', `body.edit in ${scope.label}: ${textEditFailText(f, 'Read the body text again with read_concept and the scene ids in scope')}${extra}`);
  const parts: string[] = [];
  let snippets = 0;
  edits.forEach((e, i) => {
    if (e.find === '') throw fail({ ok: false, edit: i, reason: 'empty_find', count: 0 });
    const hits: { k: number; text: string; snippet: string }[] = [];
    const matched: string[] = [];
    let places = 0;
    texts.forEach((t, k) => {
      if (!t.includes(e.find)) return;
      // all 이 없으면 한 문단 안에서도 여러 곳에 맞을 수 있다(not_unique). 그 수를 범위 전체의 수에 더해 아래에서 거절한다
      const res = applyTextEdits(t, [e]);
      const count = res.ok ? res.changes[0].count : res.count;
      places += count;
      matched.push(`${paras[k].id}${count > 1 ? ` (${count})` : ''}`);
      if (res.ok) hits.push({ k, text: res.text, snippet: res.changes[0].snippet });
    });
    if (places === 0) {
      if (input.skipMissing === true) {
        parts.push(`edits[${i}]: no place, skipped`);
        return;
      }
      throw fail({ ok: false, edit: i, reason: 'not_found', count: 0 }, '. If an edit may match no place in this scope, send skipMissing: true');
    }
    if (!e.all && places > 1) {
      const more = matched.length > BODY_EDIT_MATCHES_SHOWN ? ` and ${countOf(matched.length - BODY_EDIT_MATCHES_SHOWN, 'more paragraph')}` : '';
      throw fail({ ok: false, edit: i, reason: 'not_unique', count: places }, `. The places are in ${matched.slice(0, BODY_EDIT_MATCHES_SHOWN).join(', ')}${more}`);
    }
    for (const h of hits) texts[h.k] = h.text;
    const shown = hits.slice(0, Math.max(0, Math.min(BODY_EDIT_PARAS_SHOWN, EDIT_SNIPPETS_SHOWN - snippets)));
    snippets += shown.length;
    const rest = hits.length - shown.length;
    const list = shown.map((h) => `${paras[h.k].id} "${h.snippet}"`).join('; ');
    parts.push(`edits[${i}]: ${countOf(places, 'place')} in ${countOf(hits.length, 'paragraph')}${list ? `: ${list}${rest ? `; ${rest} more not shown` : ''}` : ''}`);
  });
  const changes: Change[] = [];
  paras.forEach((b, k) => {
    if (texts[k] === was[k]) return;
    changes.push({ id: b.id, type: 'para', after: { ...(b.content as ParaContent), text: editedText(s, texts[k], ctx, b.id, 'para.remove') } });
  });
  return { changes, summary: `Body text of ${scope.label}: ${countOf(changes.length, 'paragraph')} changed. ${parts.join('. ')}` };
}

function replaceMark(segments: Segment[], match: (seg: Exclude<Segment, string>) => string | null): Segment[] {
  const out: Segment[] = [];
  for (const seg of segments) {
    const replaced = typeof seg === 'string' ? seg : (match(seg) ?? seg);
    const last = out[out.length - 1];
    if (typeof replaced === 'string' && typeof last === 'string') out[out.length - 1] = last + replaced;
    else out.push(replaced);
  }
  return out;
}

/** 지우는 대상을 가리키는 글 줄과 문단의 표시를 보통 글로 바꾸는 변경들(5.5절). 스티커와 메모는 고치지 않는다(029 3.2절). */
function unmarkChanges(s: StateSnapshot, removed: Set<string>, match: (seg: Exclude<Segment, string>) => string | null): Change[] {
  const out: Change[] = [];
  for (const r of [...all(s, 'line'), ...all(s, 'para')]) {
    if (removed.has(r.id)) continue;
    const c = r.content as LineContent | ParaContent;
    const next = replaceMark(c.text, match);
    if (JSON.stringify(next) !== JSON.stringify(c.text)) out.push({ id: r.id, type: r.type, after: { ...c, text: next } });
  }
  return out;
}

/**
 * 결과물의 장면 글을 문단으로 나눈다. 줄마다 문단이고, 빈 줄과 공백만 있는 줄은 버리며, 문단의 글은 앞뒤 공백을 지운 것이다.
 * 들여쓰기는 화면이 그리는 모양이지 글이 아니다(novel.md 4절).
 */
function splitParagraphs(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '');
}

/**
 * 요청에 건네진 결과물의 장면별 글을 그 장면의 문단으로 들인다(novel.md 4절, 033 4.1절). 결과물은 조작 입력이 아니라
 * CallContext.artifact 로 온다. 대응에 없는 장면과 빠진 장면은 코어가 거절하므로 여기 오는 열쇠는 결과물의 장면이다.
 */
function adopt(s: StateSnapshot, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) {
  const art = ctx.artifact;
  if (!art) throw new Reject('INVALID_INPUT', 'artifact_required: send body.adopt with an artifact attached to the apply_operation request');
  const mode = input.mode === undefined || input.mode === null ? 'replace' : input.mode;
  if (mode !== 'replace' && mode !== 'append') throw new Reject('INVALID_INPUT', 'mode must be replace or append');
  const changes: Change[] = [];
  const done: string[] = [];
  const skipped: string[] = [];
  let k = 0;
  for (const sec of art.sections) {
    if (!isScene(s, sec.key)) {
      skipped.push(`Skipped ${sec.label} because it was removed`);
      continue;
    }
    const texts = splitParagraphs(sec.text);
    // 빈 글로 바꿔 지금 문단을 지우지 않는다. 본문을 비우는 것은 para.remove 의 일이다
    if (texts.length === 0) {
      skipped.push(`Skipped ${sec.label} because its text in the output is empty`);
      continue;
    }
    for (const t of texts) guardTemp(t, ctx);
    const old = parasOf(s, sec.key);
    if (mode === 'replace') for (const b of old) changes.push({ id: b.id, type: 'para', after: null });
    const last = mode === 'append' ? old[old.length - 1] : undefined;
    let prev: string | undefined;
    texts.forEach((t, i) => {
      const order = i === 0 ? orderBetween(last ? keyOf(last) : undefined, undefined) : orderBetween(boundAfterOrder(prev!), undefined);
      prev = order;
      changes.push({ id: id(k), type: 'para', prefix: 'b', after: { scene: sec.key, order, text: [t] } satisfies ParaContent });
      k += 1;
    });
    done.push(`${rowLabel(s, sec.key) ?? sec.key} (${countOf(texts.length, 'paragraph')}, ${mode === 'replace' ? 'replaced' : 'appended'})`);
  }
  if (done.length === 0) throw new Reject('INVALID_INPUT', `No scene to adopt. Every scene given was removed or has empty text: ${skipped.join(', ')}`);
  // 확정 안 된 변경이 든 결과물인지는 코어가 read_changes 의 "건네 조작함" 줄에 적으므로 여기서는 적지 않는다(032 18절)
  return { changes, summary: `Adopted from output ${art.id}: ${done.join(', ')}${skipped.length ? `. ${skipped.join('. ')}` : ''}` };
}

// ── 시각, 세계선, 달력(novel.md 16절) ──────────────────────────────────────────

/** 달력 id 의 자료. 내장 지구 달력이거나 달력 record 다. 없으면 undefined. */
function calendarData(s: StateSnapshot, id: string | null | undefined): CalendarData | undefined {
  if (!id) return undefined;
  if (id === EARTH_ID) return EARTH;
  const r = s.records[id];
  return r?.type === 'calendar' ? (r.content as CalendarContent).data : undefined;
}

function settingsOf(s: StateSnapshot): RecordValue | undefined {
  return all(s, 'settings').sort(byIdNumber)[0];
}

/** 작품의 기본 달력(16.3.4절). 설정이 없거나 가리키는 달력이 없으면 지구 달력이다. */
function defaultCalendarId(s: StateSnapshot): string {
  const id = (settingsOf(s)?.content as SettingsContent | undefined)?.defaultCalendar;
  return calendarData(s, id) ? id! : EARTH_ID;
}

/** 세계선이 쓰는 달력. 세계선이 없거나 지워졌으면 기본 달력이다. */
function worldCalendarId(s: StateSnapshot, world: string | null | undefined): string {
  const r = world ? s.records[world] : undefined;
  if (r?.type === 'world') {
    const c = (r.content as WorldContent).calendar;
    if (calendarData(s, c)) return c;
  }
  return defaultCalendarId(s);
}
const calendarOf = (s: StateSnapshot, world: string | null | undefined) => calendarData(s, worldCalendarId(s, world))!;

const worldName = (s: StateSnapshot, id: string) => (s.records[id]?.content as WorldContent | undefined)?.name ?? id;
const byName = (s: StateSnapshot) => (a: string, b: string) => {
  const x = worldName(s, a);
  const y = worldName(s, b);
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** 지금 있는 세계선만 이름 차례로. meta 의 순서는 뜻이 없다(16.4.1절). */
function liveWorlds(s: StateSnapshot, ids: string[] | undefined): string[] {
  return (ids ?? []).filter((id) => s.records[id]?.type === 'world').sort(byName(s));
}

/** 사실의 첫 세계선. 보일 때 이 세계선의 달력을 쓴다(16.2.3절). */
const primaryWorld = (s: StateSnapshot, r: RecordValue) => liveWorlds(s, (r.content as RowContent).meta?.worlds)[0] ?? null;

const timeKey = (t: TimeValue) => [BigInt(t.lo), BigInt(t.hi)] as const;
function cmpTime(a: TimeValue, b: TimeValue): number {
  const [al, ah] = timeKey(a);
  const [bl, bh] = timeKey(b);
  return al < bl ? -1 : al > bl ? 1 : ah < bh ? -1 : ah > bh ? 1 : 0;
}

/** 절대시간을 그 세계선의 달력 글로. 같은 값이라도 보는 세계선에 따라 글이 다르다(16.2.3절). */
const shownTime = (s: StateSnapshot, t: TimeValue, world: string | null) => formatSpan(BigInt(t.lo), BigInt(t.hi), calendarOf(s, world));

/** 일어난 차례(16.2.4절). 시각이 있는 사실이 lo, hi 차례로 먼저, 시각이 없는 사실은 그 뒤에 목록 순서로 온다. */
function factsInTimeOrder(s: StateSnapshot): RecordValue[] {
  const facts = rowsOf(s, 'fact');
  const timed = facts.filter((r) => (r.content as RowContent).time).sort((a, b) => cmpTime((a.content as RowContent).time!, (b.content as RowContent).time!));
  return [...timed, ...facts.filter((r) => !(r.content as RowContent).time)];
}

interface SceneTime {
  lo: string;
  hi: string;
  shown: string;
  from: 'own' | 'facts';
  /** 여러 사실을 다루면 가장 늦은 사실(16.5.2절 "~ f5 까지"). */
  to: string | null;
}

/** 장면의 시각은 자기 시각이 있으면 그것이고, 없으면 다루는 사실들의 구간이다(16.5.1절). */
function sceneTime(s: StateSnapshot, r: RecordValue): SceneTime | null {
  const meta = (r.content as RowContent).meta;
  if (meta?.time) return { lo: meta.time.lo, hi: meta.time.hi, shown: shownTime(s, meta.time, meta.time.written.world), from: 'own', to: null };
  const facts = (meta?.facts ?? [])
    .map((id) => s.records[id])
    .filter((f): f is RecordValue => f?.type === 'row' && (f.content as RowContent).list === 'fact' && !!(f.content as RowContent).time)
    .sort((a, b) => cmpTime((a.content as RowContent).time!, (b.content as RowContent).time!));
  if (facts.length === 0) return null;
  const first = facts[0];
  const last = facts[facts.length - 1];
  const ft = (first.content as RowContent).time!;
  let hi = BigInt(ft.hi);
  for (const f of facts) hi = BigInt((f.content as RowContent).time!.hi) > hi ? BigInt((f.content as RowContent).time!.hi) : hi;
  return { lo: ft.lo, hi: hi.toString(), shown: shownTime(s, ft, primaryWorld(s, first)), from: 'facts', to: facts.length > 1 ? last.id : null };
}

/**
 * 장면이 속한 세계선(16.13절). 장면에 적은 세계선이 있으면 그것이고, 없으면 다루는 사실들의 세계선을 모은 것이다.
 * 세계선으로 거를 때 이 값을 쓴다. 이야기의 판(버전)처럼 장면마다 속한 줄이 다를 때 장면에 적는다.
 */
function sceneWorlds(s: StateSnapshot, r: RecordValue): { worlds: string[]; from: 'own' | 'facts' | null } {
  const meta = (r.content as RowContent).meta;
  const own = liveWorlds(s, meta?.worlds);
  if (own.length) return { worlds: own, from: 'own' };
  const set = new Set<string>();
  for (const id of meta?.facts ?? []) {
    const f = s.records[id];
    if (f?.type === 'row') for (const w of liveWorlds(s, (f.content as RowContent).meta?.worlds)) set.add(w);
  }
  return set.size ? { worlds: liveWorlds(s, [...set]), from: 'facts' } : { worlds: [], from: null };
}

/** 사실을 부르는 짧은 이름. 사실에는 제목이 드물어 첫 글 줄을 쓴다. */
function factName(s: StateSnapshot, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  const c = r.content as RowContent;
  if (c.title) return c.title;
  const first = linesOf(s, id)[0];
  return first ? clip(plainText((first.content as LineContent).text, names(s))) : id;
}

/**
 * 시각 입력 { text, world? } 을 절대시간으로(16.2.3절). world 를 빼면 fallback 세계선이고, null 이면 기본 달력이다.
 * 읽지 못하면 그 달력의 모양 보기를 적어 거절한다(rawdev 2026-11-09).
 */
function timeInput(s: StateSnapshot, v: unknown, fallbackWorld: string | null, ctx: CallContext): TimeValue | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', 'time is { text, world? }. To clear it, send null');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'text' && k !== 'world') throw new Reject('INVALID_INPUT', `The fields of time are text and world: ${k}`);
  const text = textInput(o, 'text', ctx, 'time text').trim();
  let world: string | null;
  if (o.world === undefined) world = fallbackWorld;
  else if (o.world === null) world = null;
  else world = need(s, o.world, ['world'], 'world line').id;
  const cal = calendarOf(s, world);
  const span = parseTime(text, cal);
  if (!span) {
    throw new Reject(
      'INVALID_INPUT',
      `time_unreadable: could not read "${text}" with the calendar ${cal.name}. Write it from the largest unit, like "${exampleText(cal)}". Text such as "the morning of the second day" is not a time. Write it in a line instead`,
    );
  }
  return { lo: span.lo.toString(), hi: span.hi.toString(), written: { world, text } };
}

const META_KEYS: Record<RowContent['list'], string[]> = { fact: ['worlds'], scene: ['facts', 'pov', 'time', 'worlds'] };

/** 지워진 대상을 가리키는 메타데이터를 덜어 낸다. 줄을 쓸 때마다 하므로 쓴 줄에는 지워진 참조가 남지 않는다(16.4.1절). */
function pruneMeta(s: StateSnapshot, meta: RowMeta | undefined): RowMeta | undefined {
  if (!meta) return undefined;
  const out: RowMeta = {};
  const facts = meta.facts?.filter((id) => s.records[id]?.type === 'row');
  if (facts?.length) out.facts = facts;
  if (meta.pov && s.records[meta.pov]?.type === 'node') out.pov = meta.pov;
  if (meta.time) out.time = meta.time;
  const worlds = meta.worlds?.filter((id) => s.records[id]?.type === 'world');
  if (worlds?.length) out.worlds = worlds;
  return Object.keys(out).length ? out : undefined;
}

const idList = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x !== '')) throw new Reject('INVALID_INPUT', `${what} must be a list of ids. To clear it, send null`);
  return [...new Set(v as string[])];
};

/**
 * 메타데이터 입력(16.4.3절). 칸마다 값을 주면 바꾸고 null 이면 지운다. 주지 않은 칸은 그대로다.
 * label 은 요약에 쓰는 "scene 2" 나 "fact f3" 이다.
 */
function metaInput(s: StateSnapshot, list: RowContent['list'], v: unknown, current: RowMeta | undefined, label: string, ctx: CallContext) {
  const parts: string[] = [];
  if (v === undefined) return { meta: current, parts };
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Reject('INVALID_INPUT', `meta is a set of field names and values (${META_KEYS[list].join(', ')})`);
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!META_KEYS[list].includes(k)) {
      throw new Reject('INVALID_INPUT', `The metadata fields of a ${list} are ${META_KEYS[list].join(', ')}: ${k}${list === 'fact' && k === 'time' ? '. Write the time of a fact with time, not meta' : ''}`);
    }
  }
  const meta: RowMeta = { ...(current ?? {}) };
  if ('facts' in o) {
    if (o.facts === null) {
      delete meta.facts;
      parts.push(`Cleared the facts of ${label}`);
    } else {
      const ids = idList(o.facts, 'facts');
      for (const id of ids) {
        const f = need(s, id, ['row'], 'fact');
        if ((f.content as RowContent).list !== 'fact') throw new Reject('INVALID_INPUT', `${id} is not a fact. A scene covers fact rows`);
      }
      if (ids.length) meta.facts = ids;
      else delete meta.facts;
      parts.push(ids.length ? `Facts of ${label}: ${ids.map((id) => `${factName(s, id)}(${id})`).join(', ')}` : `Cleared the facts of ${label}`);
    }
  }
  if ('pov' in o) {
    if (o.pov === null) {
      delete meta.pov;
      parts.push(`Cleared the point of view of ${label}`);
    } else {
      const n = need(s, o.pov, ['node'], 'point of view character');
      meta.pov = n.id;
      parts.push(`Point of view of ${label}: ${(n.content as NodeContent).name}`);
    }
  }
  if ('worlds' in o) {
    if (o.worlds === null) {
      delete meta.worlds;
      parts.push(`Cleared the world lines of ${label}`);
    } else {
      const ids = idList(o.worlds, 'worlds').map((id) => need(s, id, ['world'], 'world line').id);
      if (ids.length) meta.worlds = ids;
      else delete meta.worlds;
      parts.push(ids.length ? `World lines of ${label}: ${[...ids].sort(byName(s)).map((id) => worldName(s, id)).join(', ')}` : `Cleared the world lines of ${label}`);
    }
  }
  if ('time' in o) {
    const t = timeInput(s, o.time, null, ctx);
    if (t) meta.time = t;
    else delete meta.time;
    parts.push(t ? `Time of ${label}: ${shownTime(s, t, t.written.world)}` : `Cleared the time of ${label}`);
  }
  return { meta: pruneMeta(s, meta), parts };
}

/** 메타데이터와 시각을 한 줄 내용에 얹는다. 빈 메타데이터는 칸을 두지 않아 옛 record 와 같은 모양이다. */
function withMeta(c: RowContent, meta: RowMeta | undefined, time: TimeValue | null | undefined): RowContent {
  const { meta: _m, time: _t, ...rest } = c;
  const out: RowContent = { ...rest };
  const t = time === undefined ? c.time : time;
  if (t) out.time = t;
  if (meta) out.meta = meta;
  return out;
}

/** 달력 id 입력. 지구 달력이거나 달력 record 다. */
function calendarIdInput(s: StateSnapshot, v: unknown): string {
  if (v === EARTH_ID) return EARTH_ID;
  return need(s, v, ['calendar'], 'calendar').id;
}

const calendarName = (s: StateSnapshot, id: string) => calendarData(s, id)?.name ?? id;

/**
 * 읽기 글에 적는 달력 자료. 달의 날 수, 윤년, 원년, 연호를 모두 적는다. 손 실험(2026-11-09)에서 AI 가 달 수만 보고는
 * 자기가 만든 달력이 맞게 들어갔는지(28일, 윤년 없음, 원년) 알 수 없었다.
 */
function calendarText(d: CalendarData): string {
  const days = new Set(d.months.map((m) => m.days));
  const months =
    days.size === 1
      ? `${countOf(d.months.length, 'month')} a year, ${countOf(d.months[0].days, 'day')} each`
      : `${countOf(d.months.length, 'month')} a year (${d.months.map((m) => `${m.name} ${countOf(m.days, 'day')}`).join(', ')})`;
  const leap = d.leap?.length
    ? `leap years: ${d.leap.map((l) => `in years that match "${l.rule}", add ${countOf(l.days, 'day')} to ${d.months[l.month - 1]?.name ?? l.month}`).join(', ')}`
    : 'no leap years';
  const eraText = (e: NonNullable<CalendarData['eras']>[number]) =>
    `${e.name} (${e.direction === 1 ? `counted from ${e.start === undefined ? 'year 1' : formatAt(BigInt(e.start), EARTH, 2)}` : 'counted backward'})`;
  const eras = d.eras?.length ? `Eras: ${d.eras.map(eraText).join(', ')}` : 'No eras';
  return `${months}, a day is ${d.day.map((u) => `${u.count}${u.name}`).join(' ')}, ${leap}. Year 1 (its first day) is ${formatAt(BigInt(d.epoch), EARTH, 2)} on the Earth calendar. ${eras}. Written like "${exampleText(d)}"`;
}

/** 세계선과 달력, 설정의 조작(16.3절). */
const TIME_OPERATIONS: Record<string, Handler> = {
  'world.add': (s, input, id, ctx) => {
    const name = textInput(input, 'name', ctx, 'name');
    const calendar = input.calendar === undefined || input.calendar === null ? defaultCalendarId(s) : calendarIdInput(s, input.calendar);
    const note = optText(input, 'note', ctx) ?? '';
    return {
      changes: [{ id: id(0), type: 'world', prefix: 'w', after: { name, calendar, note } satisfies WorldContent }],
      summary: `Created world line: ${name}, calendar ${calendarName(s, calendar)}`,
    };
  },
  'world.update': (s, input, _id, ctx) => {
    const r = need(s, input.world, ['world'], 'world line');
    const c = r.content as WorldContent;
    const next: WorldContent = {
      name: input.name === undefined ? c.name : textInput(input, 'name', ctx, 'name'),
      calendar: input.calendar === undefined ? c.calendar : calendarIdInput(s, input.calendar),
      note: optText(input, 'note', ctx) ?? c.note,
    };
    const parts: string[] = [];
    if (next.name !== c.name) parts.push(`name from "${c.name}" to "${next.name}"`);
    if (next.calendar !== c.calendar) parts.push(`calendar ${calendarName(s, next.calendar)}. Saved times stay the same, and only the shown text changes`);
    if (next.note !== c.note) parts.push('note changed');
    return { changes: [{ id: r.id, type: 'world', after: next }], summary: `Changed world line (${r.id}): ${parts.join(', ') || 'nothing changed'}` };
  },
  'world.remove': (s, input) => {
    const r = need(s, input.world, ['world'], 'world line');
    return {
      changes: [{ id: r.id, type: 'world', after: null }],
      summary: `Removed world line: ${(r.content as WorldContent).name}(${r.id}). It is taken out of the world lines of facts. Times written in that world line stay and are shown with the default calendar`,
    };
  },
  'calendar.set': (s, input, id, ctx) => {
    const raw = input.data;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Reject('INVALID_INPUT', 'data is the calendar data. To start from the Earth calendar, set data.base to "earth" and write only the fields to change');
    const d = raw as Record<string, unknown>;
    let merged: Record<string, unknown> = d;
    if (d.base !== undefined) {
      const base = calendarData(s, typeof d.base === 'string' ? d.base : undefined);
      if (!base) throw new Reject('INVALID_INPUT', `Cannot find the base calendar ${String(d.base)}. Use "earth" or a calendar id`);
      merged = withBase(base, d);
    }
    // 원년과 연호의 시작은 절대시간이지만 사람과 AI 는 글로 적는다. { text, calendar? } 면 그 달력(빼면 지구 달력)으로 읽는다
    const absolute = (v: unknown, what: string): unknown => {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
      const o = v as Record<string, unknown>;
      const cal = calendarData(s, typeof o.calendar === 'string' ? o.calendar : EARTH_ID);
      if (!cal) throw new Reject('INVALID_INPUT', `Cannot find the calendar ${String(o.calendar)} to read ${what}`);
      const span = typeof o.text === 'string' ? parseTime(o.text, cal) : null;
      if (!span) throw new Reject('INVALID_INPUT', `time_unreadable: could not read ${what} "${String(o.text)}" with the calendar ${cal.name}. Write it like "${exampleText(cal)}"`);
      return span.lo.toString();
    };
    merged = { ...merged, epoch: absolute(merged.epoch, 'the epoch') };
    if (Array.isArray(merged.eras)) {
      merged.eras = merged.eras.map((e) => (e && typeof e === 'object' && 'start' in e ? { ...(e as object), start: absolute((e as { start: unknown }).start, 'the start of the era') } : e));
    }
    const checked = checkCalendar(merged);
    if (!checked.ok) throw new Reject('INVALID_INPUT', `calendar_invalid: ${checked.reason}`);
    guardTemp(checked.data.name, ctx);
    if (input.calendar === EARTH_ID) throw new Reject('INVALID_INPUT', 'The Earth calendar cannot be changed. Set data.base to "earth" to make a new calendar copied from it');
    if (input.calendar === undefined || input.calendar === null) {
      return {
        changes: [{ id: id(0), type: 'calendar', prefix: 'cal', after: { data: checked.data } satisfies CalendarContent }],
        summary: `Created calendar: ${checked.data.name}`,
      };
    }
    const r = need(s, input.calendar, ['calendar'], 'calendar');
    return {
      changes: [{ id: r.id, type: 'calendar', after: { data: checked.data } satisfies CalendarContent }],
      summary: `Changed calendar (${r.id}): ${checked.data.name}. Saved times stay the same, and only the shown text changes`,
    };
  },
  'calendar.remove': (s, input) => {
    const r = need(s, input.calendar, ['calendar'], 'calendar');
    const users = all(s, 'world').filter((w) => (w.content as WorldContent).calendar === r.id);
    if (users.length) throw new Reject('INVALID_STATE', `World lines use the calendar ${r.id}: ${users.map((w) => `${(w.content as WorldContent).name}(${w.id})`).join(', ')}. Change the calendar of those world lines first`);
    if (defaultCalendarId(s) === r.id) throw new Reject('INVALID_STATE', `The calendar ${r.id} is the default calendar of the work. Change it first with calendar.setDefault`);
    return { changes: [{ id: r.id, type: 'calendar', after: null }], summary: `Removed calendar: ${(r.content as CalendarContent).data.name}(${r.id})` };
  },
  'calendar.setDefault': (s, input, id) => {
    const calendar = calendarIdInput(s, input.calendar);
    const cfg = settingsOf(s);
    const after: SettingsContent = { ...((cfg?.content as SettingsContent | undefined) ?? {}), defaultCalendar: calendar };
    return {
      changes: [cfg ? { id: cfg.id, type: 'settings', after } : { id: id(0), type: 'settings', prefix: 'cfg', after }],
      summary: `Default calendar: ${calendarName(s, calendar)}. The shown time of facts without a world line changes`,
    };
  },
};

type Handler = (s: StateSnapshot, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => { changes: Change[]; summary: string };

const OPERATIONS: Record<string, Handler> = {
  'node.add': (s, input, id, ctx) => {
    const name = textInput(input, 'name', ctx, 'name');
    // 기본 갈래는 화면과 같은 영어 값이다. 이미 저장된 한국어 값은 그대로 둔다(영어 번역 작업, 2026-11-25)
    const kind = optText(input, 'kind', ctx) ?? 'character';
    const note = optText(input, 'note', ctx) ?? '';
    return {
      changes: [{ id: id(0), type: 'node', prefix: 'n', after: { name, kind, note } satisfies NodeContent }],
      summary: `Created ${kind}: ${name}`,
    };
  },
  'node.update': (s, input, _id, ctx) => {
    const r = need(s, input.node, ['node'], 'node');
    const c = r.content as NodeContent;
    const name = input.name === undefined ? c.name : textInput(input, 'name', ctx, 'name');
    const next: NodeContent = { name, kind: optText(input, 'kind', ctx) ?? c.kind, note: optText(input, 'note', ctx) ?? c.note };
    return {
      changes: [{ id: r.id, type: 'node', after: next }],
      summary: name !== c.name ? `Renamed (${r.id}): from "${c.name}" to "${name}"` : `Changed: ${c.name}(${r.id})`,
    };
  },
  'node.remove': (s, input) => {
    const r = need(s, input.node, ['node'], 'node');
    const c = r.content as NodeContent;
    const rels = all(s, 'relation').filter((x) => {
      const rc = x.content as RelationContent;
      return rc.a === r.id || rc.b === r.id;
    });
    const removed = new Set([r.id, ...rels.map((x) => x.id)]);
    return {
      changes: [
        { id: r.id, type: 'node', after: null },
        ...rels.map((x) => ({ id: x.id, type: 'relation', after: null })),
        ...unmarkChanges(s, removed, (seg) => ('node' in seg && seg.node === r.id ? (seg.text ?? c.name) : null)),
      ],
      summary: `Removed: ${c.name}(${r.id})`,
    };
  },
  'relation.add': (s, input, id, ctx) => {
    const a = need(s, input.a, ['node'], 'node');
    const b = need(s, input.b, ['node'], 'node');
    if (a.id === b.id) throw new Reject('INVALID_INPUT', 'The two nodes of a relation must be different');
    // 기본 이름은 화면과 같은 영어 값이다(영어 번역 작업, 2026-11-25)
    const name = optText(input, 'name', ctx) ?? 'related';
    return {
      changes: [{ id: id(0), type: 'relation', prefix: 'r', after: { a: a.id, b: b.id, name } satisfies RelationContent }],
      summary: `${(a.content as NodeContent).name}, ${(b.content as NodeContent).name}: ${name}`,
    };
  },
  'relation.update': (s, input, _id, ctx) => {
    const r = need(s, input.relation, ['relation'], 'relation');
    const name = textInput(input, 'name', ctx, 'name');
    return {
      changes: [{ id: r.id, type: 'relation', after: { ...(r.content as RelationContent), name } }],
      summary: `Renamed relation (${r.id}): ${name}`,
    };
  },
  'relation.remove': (s, input) => {
    const r = need(s, input.relation, ['relation'], 'relation');
    return { changes: [{ id: r.id, type: 'relation', after: null }], summary: `Removed relation: ${r.id}` };
  },
  'row.add': (s, input, id, ctx) => {
    const list = input.list;
    if (list !== 'fact' && list !== 'scene') throw new Reject('INVALID_INPUT', 'list must be fact or scene');
    if (list === 'fact' && input.group !== undefined) throw new Reject('INVALID_INPUT', 'Facts are not grouped. Only scenes go into groups');
    const after = afterInput(input);
    if (list === 'fact' && typeof after === 'string') {
      const a = need(s, after, ['row'], 'previous row');
      if ((a.content as RowContent).list !== list) throw new Reject('INVALID_INPUT', `${after} is a row in the other list`);
    }
    // 장면은 group 이나 after 가 든 곳에 놓는다. 둘 다 없으면 읽는 차례의 마지막 장면 바로 뒤다(novel.md 18.2절)
    const place =
      list === 'scene'
        ? placeInput(s, input, 'group', null, () => {
            const last = lastScene(s);
            return last ? { container: containerOf(s, last), after: last.id } : { container: null, after: undefined };
          })
        : null;
    const rowId = id(0);
    const title = optText(input, 'title', ctx);
    if (list === 'scene' && input.time !== undefined) throw new Reject('INVALID_INPUT', 'Write the time of a scene with meta.time, not time');
    const label = list === 'fact' ? `fact ${rowId}` : 'the new scene';
    const m = metaInput(s, list, input.meta, undefined, label, ctx);
    const time = list === 'fact' ? timeInput(s, input.time, liveWorlds(s, m.meta?.worlds)[0] ?? null, ctx) : undefined;
    const order = place ? newOrder(childrenOf(s, place.container), place.after) : newOrder(rowsOf(s, list), after);
    const content: RowContent = withGroup(withMeta({ list, order, ...(title ? { title } : {}) }, m.meta, time), place?.container ?? null);
    const changes: Change[] = [{ id: rowId, type: 'row', prefix: list === 'fact' ? 'f' : 's', after: content, refs: posRefs(after) }]; // 위치 기준은 준 after 뿐이다. 빼서 마지막 장면 뒤에 둔 것은 그 장면에 기대지 않는다
    const texts = input.lines === undefined ? [] : input.lines;
    if (!Array.isArray(texts)) throw new Reject('INVALID_INPUT', 'lines must be a list of text');
    let prevOrder: string | undefined;
    // 들이기(PLAIN)의 글은 표시로 읽지 않아 상태를 보지 않으므로 모든 record 의 사본을 만들지 않는다. 장면마다 만들면 큰 들이기가 느려진다
    const planning: StateSnapshot = PLAIN.has(ctx) ? s : { records: { ...s.records, [rowId]: { id: rowId, type: 'row', owner: null, content } } };
    texts.forEach((t, i) => {
      if (typeof t !== 'string' || t.trim() === '') throw new Reject('INVALID_INPUT', 'A line is empty');
      const order = orderBetween(prevOrder === undefined ? undefined : boundAfterOrder(prevOrder), undefined);
      prevOrder = order;
      changes.push({ id: id(i + 1), type: 'line', prefix: 'l', after: { parent: rowId, order, text: toSegments(planning, t, ctx) } satisfies LineContent });
    });
    const shown = texts.length ? `: ${texts.map((t) => plainText(toSegments(planning, t as string, ctx), names(planning))).join(' / ')}` : '';
    const extra = [...(time ? [`Time ${shownTime(s, time, time.written.world)}`] : []), ...(place?.container ? [`In ${groupName(s, place.container)}`] : []), ...m.parts];
    return { changes, summary: `Added ${list} (${rowId})${shown}${extra.length ? `. ${extra.join('. ')}` : ''}` };
  },
  'row.move': (s, input) => {
    const r = need(s, input.row, ['row'], 'row');
    const c = r.content as RowContent;
    if (c.list === 'scene') {
      const from = containerOf(s, r);
      const { container, after } = placeInput(s, input, 'group', r, () => {
        throw new Reject('INVALID_INPUT', 'after or group is required. To move it to the front, send after as null');
      });
      const order = newOrder(sceneTree(s).children.get(container) ?? [], after, r.id);
      const where = container !== from ? ` into ${groupName(s, container)}` : '';
      return {
        changes: [{ id: r.id, type: 'row', after: withGroup(withMeta({ ...c, order }, pruneMeta(s, c.meta), undefined), container), refs: posRefs(after), moved: true }],
        summary: `Moved (${r.id})${where}: ${after ? `after ${after}` : after === null ? 'to the front' : 'to the end'}`,
      };
    }
    if (input.group !== undefined) throw new Reject('INVALID_INPUT', 'Facts are not grouped. Only scenes go into groups');
    const after = afterInput(input);
    if (after === undefined) throw new Reject('INVALID_INPUT', 'after is required. To move it to the front, send null');
    if (typeof after === 'string') {
      const a = need(s, after, ['row'], 'previous row');
      if (a.id === r.id) throw new Reject('INVALID_INPUT', 'Cannot move it after itself');
      if ((a.content as RowContent).list !== c.list) throw new Reject('INVALID_INPUT', `${after} is a row in the other list`);
    }
    // 시각이 있는 사실은 일어난 차례로 보이므로 order 만 바뀌고 보이는 위치는 그대로다(16.2.4절)
    const fixed = c.list === 'fact' && c.time ? '. It has a time, so its shown position does not change' : '';
    return {
      changes: [{ id: r.id, type: 'row', after: withMeta({ ...c, order: newOrder(rowsOf(s, c.list), after, r.id) }, pruneMeta(s, c.meta), undefined), refs: posRefs(after), moved: true }],
      summary: `Moved (${r.id}): ${after ? `after ${after}` : 'to the front'}${fixed}`,
    };
  },
  'row.update': (s, input, _id, ctx) => {
    const r = need(s, input.row, ['row'], 'row');
    const c = r.content as RowContent;
    if (!('title' in input) && !('time' in input) && !('meta' in input)) throw new Reject('INVALID_INPUT', 'One of title, time or meta is required. To clear the title, send title as empty text');
    if (c.list === 'scene' && 'time' in input) throw new Reject('INVALID_INPUT', 'Write the time of a scene with meta.time, not time. Write it only for a scene that covers no facts');
    const parts: string[] = [];
    let base: RowContent = c;
    if ('title' in input) {
      const title = optText(input, 'title', ctx);
      const { title: _old, ...rest } = c;
      base = title ? { ...rest, title } : rest;
      parts.push(title ? `Changed title (${r.id}): ${title}` : `Cleared title (${r.id})`);
    }
    const label = c.list === 'fact' ? `fact ${r.id}` : (rowLabel(s, r.id) ?? r.id).split(':')[0].toLowerCase();
    const m = metaInput(s, c.list, input.meta, pruneMeta(s, c.meta), label, ctx);
    parts.push(...m.parts);
    let time: TimeValue | null | undefined;
    if (c.list === 'fact' && 'time' in input) {
      time = timeInput(s, input.time, liveWorlds(s, m.meta?.worlds)[0] ?? null, ctx);
      parts.push(time ? `Changed time (${r.id}): ${shownTime(s, time, time.written.world)}` : `Removed time (${r.id})`);
    }
    return { changes: [{ id: r.id, type: 'row', after: withMeta(base, m.meta, time) }], summary: parts.join('. ') };
  },
  'row.remove': (s, input) => {
    const r = need(s, input.row, ['row'], 'row');
    const lines = linesOf(s, r.id);
    // 장면을 지우면 그 본문 문단도 함께 지운다(novel.md 4절)
    const paras = parasOf(s, r.id);
    const label = rowLabel(s, r.id) ?? r.id;
    const removed = new Set([r.id, ...lines.map((l) => l.id), ...paras.map((b) => b.id)]);
    const gone = lines.map((l) => plainText((l.content as LineContent).text, names(s))).join(' / ');
    return {
      changes: [
        { id: r.id, type: 'row', after: null },
        ...lines.map((l) => ({ id: l.id, type: 'line', after: null })),
        ...paras.map((b) => ({ id: b.id, type: 'para', after: null })),
        ...unmarkChanges(s, removed, (seg) => ('row' in seg && seg.row === r.id ? label : null)),
      ],
      summary: `Removed: ${label}(${r.id})${gone ? `, ${gone}` : ''}${paras.length ? `, ${countOf(paras.length, 'body paragraph')}` : ''}`,
    };
  },
  'group.add': (s, input, id, ctx) => {
    const title = textInput(input, 'title', ctx, 'name');
    const items = itemsInput(s, input.items);
    const moving = new Set(items.map((x) => x.id));
    const t = sceneTree(s);
    const place = placeInput(s, input, 'parent', null, () => {
      if (items.length === 0) return { container: null, after: undefined };
      // 넣을 것 가운데 펼친 차례로 가장 앞의 것이 있던 곳에 둔다. 장면 몇 개를 그 자리에서 묶는 일이 흔하다
      const flat = new Map(t.flat.map((x, i) => [x.r.id, i]));
      const first = [...items].sort((a, b) => (flat.get(a.id) ?? 0) - (flat.get(b.id) ?? 0))[0];
      const container = containerOf(s, first);
      const sibs = t.children.get(container) ?? [];
      const at = sibs.findIndex((x) => x.id === first.id);
      const prev = sibs.slice(0, at).filter((x) => !moving.has(x.id)).at(-1);
      return { container, after: prev ? prev.id : null };
    });
    if (typeof place.after === 'string' && moving.has(place.after)) throw new Reject('INVALID_INPUT', `${place.after} goes into the new group, so the new group cannot be placed after it`);
    for (const it of items) {
      if (it.type === 'group' && (place.container === it.id || within(s, place.container, it.id))) {
        throw new Reject('INVALID_INPUT', `Cannot put ${groupName(s, it.id)} into a new group made inside it`);
      }
    }
    const gid = id(0);
    const sibs = (t.children.get(place.container) ?? []).filter((x) => !moving.has(x.id));
    const changes: Change[] = [
      { id: gid, type: 'group', prefix: 'g', after: { title, parent: place.container, order: newOrder(sibs, place.after) } satisfies GroupContent, refs: posRefs(afterInput(input)) },
      ...intoGroup(items, gid, undefined, undefined),
    ];
    return {
      changes,
      summary: `Created group (${gid}): "${title}"${place.container ? `, in ${groupName(s, place.container)}` : ''}${items.length ? `. Put ${countText(items)} into it` : ''}`,
    };
  },
  'group.update': (s, input, _id, ctx) => {
    const g = need(s, input.group, ['group'], 'group');
    const c = g.content as GroupContent;
    const title = textInput(input, 'title', ctx, 'name');
    return { changes: [{ id: g.id, type: 'group', after: { ...c, title } }], summary: `Renamed group (${g.id}): from "${c.title}" to "${title}"` };
  },
  'group.move': (s, input) => {
    const g = need(s, input.group, ['group'], 'group');
    const c = g.content as GroupContent;
    const from = containerOf(s, g);
    const { container, after } = placeInput(s, input, 'parent', g, () => {
      throw new Reject('INVALID_INPUT', 'after or parent is required. To move it to the front, send after as null');
    });
    const order = newOrder(sceneTree(s).children.get(container) ?? [], after, g.id);
    const where = container !== from ? ` into ${groupName(s, container)}` : '';
    return {
      changes: [{ id: g.id, type: 'group', after: { ...c, parent: container, order } satisfies GroupContent, refs: posRefs(after), moved: true }],
      summary: `Moved group (${g.id})${where}: ${after ? `after ${after}` : after === null ? 'to the front' : 'to the end'}`,
    };
  },
  'group.remove': (s, input) => {
    // 묶음만 지운다. 안의 장면과 묶음은 묶음이 있던 자리로 한 단계 올린다(novel.md 18.2절)
    const g = need(s, input.group, ['group'], 'group');
    const c = g.content as GroupContent;
    const t = sceneTree(s);
    const container = containerOf(s, g);
    const sibs = t.children.get(container) ?? [];
    const at = sibs.findIndex((x) => x.id === g.id);
    const left = at > 0 ? sibs[at - 1] : undefined;
    const right = sibs[at + 1];
    const kids = t.children.get(g.id) ?? [];
    return {
      changes: [{ id: g.id, type: 'group', after: null }, ...intoGroup(kids, container, left && leftKey(left), right && rightKey(right))],
      summary: `Removed group (${g.id}): "${c.title}"${kids.length ? `. Moved the ${countText(kids)} inside it up to ${groupName(s, container)}` : ''}`,
    };
  },
  'line.add': (s, input, id, ctx) => {
    const p = need(s, input.parent, ['row'], 'row');
    const after = afterInput(input);
    if (typeof after === 'string') {
      const a = need(s, after, ['line'], 'previous line');
      if ((a.content as LineContent).parent !== p.id) throw new Reject('INVALID_INPUT', `${after} is not a line of ${p.id}`);
    }
    const text = toSegments(s, textInput(input, 'text', ctx, 'text'), ctx);
    return {
      changes: [
        {
          id: id(0),
          type: 'line',
          prefix: 'l',
          after: { parent: p.id, order: newOrder(linesOf(s, p.id), after), text } satisfies LineContent,
          refs: posRefs(after),
        },
      ],
      summary: `Added line (${p.id}): ${plainText(text, names(s))}`,
    };
  },
  'line.update': (s, input, _id, ctx) => {
    const r = need(s, input.line, ['line'], 'line');
    const c = r.content as LineContent;
    const text = toSegments(s, textInput(input, 'text', ctx, 'text'), ctx);
    return { changes: [{ id: r.id, type: 'line', after: { ...c, text } }], summary: rewriteSummary(s, r.id, c.text, text) };
  },
  'line.edit': (s, input, _id, ctx) => editOne(s, need(s, input.line, ['line'], 'line'), input, ctx, 'Read it again with read_concept', 'line.remove'),
  'line.remove': (s, input) => {
    const r = need(s, input.line, ['line'], 'line');
    const c = r.content as LineContent;
    return {
      changes: [{ id: r.id, type: 'line', after: null }],
      summary: `Removed line (${r.id}): ${plainText(c.text, names(s))}`,
    };
  },
  'para.add': (s, input, id, ctx) => {
    const scene = sceneInput(s, input.scene);
    const after = afterInput(input);
    if (typeof after === 'string') {
      const a = need(s, after, ['para'], 'previous paragraph');
      if ((a.content as ParaContent).scene !== scene.id) throw new Reject('INVALID_INPUT', `${after} is not a paragraph of ${scene.id}`);
    }
    const text = toSegments(s, textInput(input, 'text', ctx, 'text'), ctx);
    return {
      changes: [
        {
          id: id(0),
          type: 'para',
          prefix: 'b',
          after: { scene: scene.id, order: newOrder(parasOf(s, scene.id), after), text } satisfies ParaContent,
          refs: posRefs(after),
        },
      ],
      summary: `Added paragraph (${scene.id}): ${clip(plainText(text, names(s)))}`,
    };
  },
  'para.update': (s, input, _id, ctx) => {
    const r = need(s, input.para, ['para'], 'paragraph');
    const c = r.content as ParaContent;
    const text = toSegments(s, textInput(input, 'text', ctx, 'text'), ctx);
    // 들이기(PLAIN)는 단계마다의 요약을 쓰지 않으므로 바뀐 곳을 찾지 않는다. 문단 수천 개를 고치면 그것만으로 실행기의 한도에 가까워진다
    if (PLAIN.has(ctx)) return { changes: [{ id: r.id, type: 'para', after: { ...c, text } }], summary: `${r.id}: rewritten` };
    return { changes: [{ id: r.id, type: 'para', after: { ...c, text } }], summary: rewriteSummary(s, r.id, c.text, text) };
  },
  'para.edit': (s, input, _id, ctx) => {
    const r = need(s, input.para, ['para'], 'paragraph');
    return editOne(s, r, input, ctx, `Read it again with read_concept and scene ${(r.content as ParaContent).scene} in scope`, 'para.remove');
  },
  'body.edit': (s, input, _id, ctx) => bodyEdit(s, input, ctx),
  'para.remove': (s, input) => {
    const r = need(s, input.para, ['para'], 'paragraph');
    const c = r.content as ParaContent;
    return {
      changes: [{ id: r.id, type: 'para', after: null }],
      summary: `Removed paragraph (${r.id}): ${clip(plainText(c.text, names(s)))}`,
    };
  },
  'para.move': (s, input) => {
    const r = need(s, input.para, ['para'], 'paragraph');
    const c = r.content as ParaContent;
    const after = afterInput(input);
    if (after === undefined) throw new Reject('INVALID_INPUT', 'after is required. To move it to the front, send null');
    if (typeof after === 'string') {
      const a = need(s, after, ['para'], 'previous paragraph');
      if (a.id === r.id) throw new Reject('INVALID_INPUT', 'Cannot move it after itself');
      if ((a.content as ParaContent).scene !== c.scene) throw new Reject('INVALID_INPUT', `${after} is a paragraph of another scene. To move a paragraph to another scene, remove it and add it there`);
    }
    return {
      changes: [{ id: r.id, type: 'para', after: { ...c, order: newOrder(parasOf(s, c.scene), after, r.id) }, refs: posRefs(after), moved: true }],
      summary: `Moved paragraph (${r.id}): ${after ? `after ${after}` : 'to the front'}`,
    };
  },
  'body.adopt': (s, input, id, ctx) => adopt(s, input, id, ctx),
  'sticker.add': (s, input, id) => {
    const memo = memoInput(s, input);
    const target = targetInput(s, input);
    const sticker: StickerContent = { memo, target, basis: target ? 'target' : 'canvas', pos: positionInput(input) ?? (target ? ATTACHED_POS : DETACHED_POS) };
    return {
      changes: [{ id: id(0), type: 'sticker', prefix: 'st', after: sticker }],
      summary: `Attached sticker (${memo}${target ? `, to ${target}` : ', on the work area'})`,
    };
  },
  'sticker.attach': (s, input) => {
    const r = need(s, input.sticker, ['sticker'], 'sticker');
    const target = targetInput(s, input);
    const c = r.content as StickerContent;
    return {
      changes: [
        {
          id: r.id,
          type: 'sticker',
          after: { memo: c.memo, target, basis: target ? 'target' : 'canvas', pos: positionInput(input) ?? (target ? ATTACHED_POS : DETACHED_POS) } satisfies StickerContent,
        },
      ],
      summary: target ? `Moved sticker (${r.id}) to ${target}` : `Put sticker (${r.id}) on the work area`,
    };
  },
  'sticker.move': (s, input) => {
    const r = need(s, input.sticker, ['sticker'], 'sticker');
    const pos = positionInput(input);
    if (!pos) throw new Reject('INVALID_INPUT', 'position is required');
    return { changes: [{ id: r.id, type: 'sticker', after: { ...(r.content as StickerContent), pos } }], summary: `Moved sticker (${r.id})` };
  },
  'sticker.remove': (s, input) => {
    const r = need(s, input.sticker, ['sticker'], 'sticker');
    return {
      changes: [{ id: r.id, type: 'sticker', after: null }],
      summary: `Removed sticker (${r.id}). Memo ${(r.content as StickerContent).memo} stays in the memo box`,
    };
  },
  ...TIME_OPERATIONS,
};

/** 스티커의 메모. 플러그인은 코어 record 를 받지 않으므로 메모가 있는지는 코어가 본다(029 4절 5). */
function memoInput(s: StateSnapshot, input: Record<string, unknown>): string {
  const m = input.memo;
  if (typeof m !== 'string' || m === '') throw new Reject('INVALID_INPUT', 'The memo id is required');
  if (s.records[m] || !(MEMO_ID.test(m) || m.startsWith('$'))) throw new Reject('INVALID_INPUT', `${m} is not a memo in the memo box`);
  return m;
}

function targetInput(s: StateSnapshot, input: Record<string, unknown>): string | null {
  return input.target === undefined || input.target === null ? null : need(s, input.target, ['row', 'line', 'node', 'para'], 'target to attach to').id;
}

function segmentsOf(r: RecordValue): Segment[] {
  return (r.content as LineContent).text ?? [];
}

function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  const add = (to: string | null | undefined, kind: string, soft = false) => {
    if (to) out.push({ from: r.id, to, kind, ...(soft ? { soft: true } : {}) });
  };
  if (r.type === 'relation') {
    const c = r.content as RelationContent;
    add(c.a, 'relation_end');
    add(c.b, 'relation_end');
  } else if (r.type === 'sticker') {
    // 스티커는 대상이 지워져도 자동으로 떨어지지 않는다. 무른 참조다(029 6절).
    const c = r.content as StickerContent;
    add(c.memo, 'sticker_memo', true);
    add(c.target, 'sticker_target', true);
  } else if (r.type === 'row') {
    // 메타데이터와 시각의 세계선은 무른 참조다. 대상이 지워지면 코어가 알림을 내고 줄은 남는다(novel.md 16.4.1절).
    const c = r.content as RowContent;
    for (const f of c.meta?.facts ?? []) add(f, 'meta_fact', true);
    add(c.meta?.pov, 'meta_pov', true);
    for (const w of c.meta?.worlds ?? []) add(w, 'meta_world', true);
    add(c.time?.written.world, 'time_world', true);
    add(c.meta?.time?.written.world, 'time_world', true);
    // 장면이 든 묶음은 단단한 참조다. 다른 쪽이 그 묶음을 지웠으면 부딪힘으로 사람이 고른다(novel.md 18.3절)
    add(c.group, 'in_group');
  } else if (r.type === 'group') {
    add((r.content as GroupContent).parent, 'in_group');
  } else if (r.type === 'world') {
    const cal = (r.content as WorldContent).calendar;
    if (cal !== EARTH_ID) add(cal, 'world_calendar');
  } else if (r.type === 'settings') {
    const cal = (r.content as SettingsContent).defaultCalendar;
    if (cal !== EARTH_ID) add(cal, 'default_calendar');
  } else if (r.type === 'line' || r.type === 'para') {
    add(r.type === 'line' ? (r.content as LineContent).parent : (r.content as ParaContent).scene, 'parent');
    for (const seg of segmentsOf(r)) {
      if (typeof seg === 'string') continue;
      if ('node' in seg) add(seg.node, 'node_mark');
      else add(seg.row, 'row_mark');
    }
  }
  return out;
}

function validate(candidate: StateSnapshot, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    for (const ref of refsOf(r)) {
      // 스티커의 메모는 코어 record 라 여기서는 보이지 않는다. 코어가 본다.
      if (ref.kind === 'sticker_memo') continue;
      // 시각을 적을 때 고른 세계선은 지워져도 남는다. 적은 그대로를 보이려는 것이다(16.2.3절)
      if (ref.kind === 'time_world') continue;
      if (!candidate.records[ref.to]) err(id, 'dangling_ref', `${ref.to}, which ${id} points to, does not exist`);
    }
    if (r.type === 'sticker' && !MEMO_ID.test((r.content as StickerContent).memo)) {
      err(id, 'sticker_not_memo', `Sticker ${id} must point to a memo in the memo box`);
    }
    if (r.type === 'relation') {
      const c = r.content as RelationContent;
      if (c.a === c.b) err(id, 'relation_same_node', 'The two nodes of a relation must be different');
    }
    // 묶음은 장면과 묶음만 품고, 자기를 품을 수 없다. 합치기는 이 검사를 거치지 않으므로 sceneTree 가 남은 고리를 받아 낸다
    const into = r.type === 'group' ? (r.content as GroupContent).parent : r.type === 'row' ? (r.content as RowContent).group : undefined;
    if (into) {
      const g = candidate.records[into];
      if (r.type === 'row' && (r.content as RowContent).list !== 'scene') err(id, 'group_not_scene', `Fact ${id} cannot be in a group`);
      else if (g && g.type !== 'group') err(id, 'group_not_group', `${into}, which holds ${id}, is not a group`);
      else if (r.type === 'group' && within(candidate, into, id)) err(id, 'group_cycle', `Group ${id} is inside itself`);
    }
    if (r.type === 'para') {
      const scene = (r.content as ParaContent).scene;
      if (candidate.records[scene] && !isScene(candidate, scene)) err(id, 'para_not_in_scene', `Paragraph ${id} can be only in a scene`);
    }
    if (r.type === 'line' || r.type === 'para') {
      for (const seg of segmentsOf(r)) {
        if (typeof seg === 'string' || !('node' in seg) || seg.text === undefined) continue;
        const node = candidate.records[seg.node];
        const name = (node?.content as NodeContent | undefined)?.name;
        if (name !== undefined && name !== seg.text) {
          out.push({
            level: 'notice',
            code: 'display_text_differs',
            record: id,
            message: `The text of [${seg.text}](${seg.node}) differs from the name ${name}`,
            notice: { kind: 'display_text_differs', record: id, detail: { node: seg.node, text: seg.text, name } },
          });
        }
      }
    }
  }
  // 지운 대상을 단단한 참조로 가리키는 것이 남아 있으면 막는다. 무른 참조는 남는다(029 4절 5, 6절).
  const gone = changed.filter((id) => !candidate.records[id]);
  if (gone.length > 0) {
    const goneSet = new Set(gone);
    for (const r of Object.values(candidate.records)) {
      if (changedSet.has(r.id)) continue;
      for (const ref of refsOf(r)) {
        if (!ref.soft && goneSet.has(ref.to)) err(r.id, 'dangling_ref', `${r.id} points to ${ref.to}, which was removed`);
      }
    }
  }
  return out;
}

/** 생성 범위의 장면 id. 없으면 null(전체). 모르는 장면이면 거절한다. 순서는 장면 목록의 순서다. */
function sceneScope(s: StateSnapshot, scope: { target?: string; targets?: string[] } | null): string[] | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  const scenes = scenesOf(s);
  for (const id of ids) {
    if (!scenes.some((r) => r.id === id)) throw new Reject('TARGET_NOT_FOUND', `Cannot find the scene ${id}`);
  }
  const set = new Set(ids);
  return scenes.filter((r) => set.has(r.id)).map((r) => r.id);
}

/** 범위의 장면에 나오는 node, 그 node 들 사이의 relation, 범위에 붙은 스티커. */
function scopeParts(s: StateSnapshot, sceneIds: string[] | null) {
  let nodes = all(s, 'node').sort(byIdNumber);
  let relations = all(s, 'relation').sort(byIdNumber);
  let stickers = all(s, 'sticker').sort(byIdNumber);
  if (sceneIds) {
    const lineIds = new Set(sceneIds.flatMap((id) => [...linesOf(s, id), ...parasOf(s, id)].map((l) => l.id)));
    const sceneSet = new Set(sceneIds);
    const mentioned = new Set<string>();
    for (const id of sceneIds) {
      for (const l of [...linesOf(s, id), ...parasOf(s, id)]) {
        for (const seg of (l.content as LineContent | ParaContent).text) {
          if (typeof seg !== 'string' && 'node' in seg) mentioned.add(seg.node);
        }
      }
    }
    nodes = nodes.filter((x) => mentioned.has(x.id));
    relations = relations.filter((x) => {
      const c = x.content as RelationContent;
      return mentioned.has(c.a) && mentioned.has(c.b);
    });
    stickers = stickers.filter((x) => {
      const t = (x.content as StickerContent).target;
      return t !== null && (sceneSet.has(t) || lineIds.has(t));
    });
  }
  return { nodes, relations, stickers };
}

/**
 * 읽기가 보이는 것. 전체 읽기와 생성 재료는 wideView 가, 좁혀 읽기는 narrowView 가 만들고 conceptText 가 글로 옮긴다.
 * lines, paras, mentions, outline, otherFacts 는 좁혀 읽기에만 있다.
 */
interface View {
  narrow: boolean;
  nodes: RecordValue[];
  relations: RecordValue[];
  stickers: RecordValue[];
  /** 범위에 준 node 마다 줄이나 본문에 그 node 가 나오는 장면, 읽는 차례로. */
  mentions: Map<string, RecordValue[]>;
  worlds: string[];
  calendars: RecordValue[];
  /** 기본 달력 줄을 적는가. */
  defaultCalendar: boolean;
  /** 일어난 차례의 사실. */
  facts: RecordValue[];
  /** 장면을 읽을 때 보이지 않은 사실의 수. */
  otherFacts: number;
  /** 줄과 본문을 보이는 장면, 읽는 차례로. */
  scenes: RecordValue[];
  groups: Set<string>;
  /** 범위에 준 묶음 안의 장면. 한 줄로만 적는다. */
  outline: Set<string>;
  /** 범위에 준 글 줄과 문단 가운데 그 줄이나 장면을 통째로 보이지 않는 것. */
  lines: RecordValue[];
  paras: RecordValue[];
}

/** 장면이나 묶음을 담은 묶음, 안쪽부터 맨 위 단계까지. */
function groupsAbove(s: StateSnapshot, r: RecordValue): string[] {
  const out: string[] = [];
  for (let g = containerOf(s, r); g && !out.includes(g); g = containerOf(s, s.records[g])) out.push(g);
  return out;
}

/** 작품이 세계선이나 달력을 쓰는가. 현실 배경의 작품은 아무것도 정하지 않아도 된다(16.3.1절). */
const usesCalendars = (s: StateSnapshot) => all(s, 'world').length > 0 || all(s, 'calendar').length > 0 || defaultCalendarId(s) !== EARTH_ID;

/** 전체 읽기(sceneIds 가 null)와 생성 재료가 보이는 것. 사실, 세계선, 달력은 늘 전부다. */
function wideView(s: StateSnapshot, sceneIds: string[] | null): View {
  const tree = sceneTree(s);
  const set = sceneIds && new Set(sceneIds);
  const scenes = set ? tree.scenes.filter((r) => set.has(r.id)) : tree.scenes;
  return {
    narrow: false,
    ...scopeParts(s, sceneIds),
    mentions: new Map(),
    worlds: all(s, 'world').map((w) => w.id).sort(byName(s)),
    calendars: all(s, 'calendar').sort(byIdNumber),
    defaultCalendar: usesCalendars(s),
    facts: factsInTimeOrder(s),
    otherFacts: 0,
    scenes,
    // 장면을 골랐을 때는 그 장면이 든 묶음만 적는다
    groups: new Set(set ? scenes.flatMap((r) => groupsAbove(s, r)) : tree.groups.map((g) => g.id)),
    outline: new Set(),
    lines: [],
    paras: [],
  };
}

/** 장면이 다루는 사실 가운데 지금 있는 것(meta.facts). */
const sceneFacts = (s: StateSnapshot, r: RecordValue) =>
  ((r.content as RowContent).meta?.facts ?? []).filter((id) => s.records[id]?.type === 'row' && (s.records[id].content as RowContent).list === 'fact');

/**
 * 좁혀 읽기가 보이는 것(rawdev 2026-12-12). ids 는 종류를 섞어 쓴다. 없는 id 와 따로 읽지 못하는 종류(세계선, 달력, 설정)는 거절한다.
 * 장면은 이어진 사실(meta.facts)만 함께 보인다. 이어진 사실이 없는 장면이 하나라도 있으면 AI 가 사실을 모르고 쓰지 않게 사실을 모두 보인다.
 * 세계선과 달력은 보이는 사실과 장면이 쓰는 것만이다.
 */
function narrowView(s: StateSnapshot, ids: string[]): View {
  const want = new Set(ids);
  const gone = [...want].filter((id) => !Object.hasOwn(s.records, id));
  if (gone.length) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${gone.join(', ')} on this screen`);
  for (const id of want) {
    const type = s.records[id].type;
    if (type === 'world' || type === 'calendar' || type === 'settings') {
      throw new Reject('INVALID_INPUT', `${id} is a ${type === 'world' ? 'world line' : type === 'settings' ? 'settings record' : type}, which cannot be read on its own. Read a fact or a scene that uses it, or read everything`);
    }
  }
  const tree = sceneTree(s);
  const scenes = tree.scenes.filter((r) => want.has(r.id));
  const parts = scopeParts(s, scenes.map((r) => r.id));
  const inParts = new Set([...parts.nodes, ...parts.relations, ...parts.stickers].map((r) => r.id));

  const order = factsInTimeOrder(s);
  const connected = new Set(scenes.flatMap((r) => sceneFacts(s, r)));
  const bare = scenes.some((r) => sceneFacts(s, r).length === 0);
  const facts = order.filter((f) => bare || connected.has(f.id) || want.has(f.id));

  const nodes = all(s, 'node').sort(byIdNumber).filter((r) => inParts.has(r.id) || want.has(r.id));
  const relations = all(s, 'relation')
    .sort(byIdNumber)
    .filter((r) => inParts.has(r.id) || want.has(r.id) || want.has((r.content as RelationContent).a) || want.has((r.content as RelationContent).b));
  // 범위에 준 것과, 범위에 준 사실의 줄에 붙은 스티커. 장면의 줄과 본문에 붙은 것은 parts 에 있다
  const holders = new Set([...want, ...facts.filter((f) => want.has(f.id)).flatMap((f) => linesOf(s, f.id).map((l) => l.id))]);
  const stickers = all(s, 'sticker')
    .sort(byIdNumber)
    .filter((r) => inParts.has(r.id) || want.has(r.id) || holders.has((r.content as StickerContent).target ?? ''));

  const mentionedIn = new Map<string, Set<string>>(nodes.filter((r) => want.has(r.id)).map((r) => [r.id, new Set<string>()]));
  if (mentionedIn.size) {
    for (const r of [...all(s, 'line'), ...all(s, 'para')]) {
      const scene = r.type === 'line' ? (r.content as LineContent).parent : (r.content as ParaContent).scene;
      for (const seg of segmentsOf(r)) if (typeof seg !== 'string' && 'node' in seg) mentionedIn.get(seg.node)?.add(scene);
    }
  }

  const shownRows = new Set([...scenes, ...facts].map((r) => r.id));
  const rank = new Map([...order, ...tree.scenes].map((r, i) => [r.id, i]));
  const picked = (type: 'line' | 'para', parent: (r: RecordValue) => string) =>
    [...want]
      .map((id) => s.records[id])
      .filter((r) => r.type === type && !shownRows.has(parent(r)))
      .sort((a, b) => rank.get(parent(a))! - rank.get(parent(b))! || (keyOf(a) < keyOf(b) ? -1 : 1));

  const groups = new Set(scenes.flatMap((r) => groupsAbove(s, r)));
  const outline = new Set<string>();
  for (const { r } of tree.flat) {
    const above = groupsAbove(s, r);
    if (!want.has(r.id) && !above.some((g) => want.has(g))) continue;
    if (r.type === 'group') for (const g of [r.id, ...above]) groups.add(g);
    else if (!want.has(r.id)) outline.add(r.id);
  }

  const worldIds = new Set<string>();
  for (const r of [...facts, ...scenes]) {
    const meta = (r.content as RowContent).meta;
    for (const w of liveWorlds(s, [...(meta?.worlds ?? []), meta?.time?.written.world ?? ''])) worldIds.add(w);
  }
  const worlds = [...worldIds].sort(byName(s));
  const defaultCalendar = usesCalendars(s) && (facts.some((f) => (f.content as RowContent).time) || scenes.some((r) => sceneTime(s, r)));
  const calendarIds = new Set([...worlds.map((w) => worldCalendarId(s, w)), ...(defaultCalendar ? [defaultCalendarId(s)] : [])]);

  return {
    narrow: true,
    nodes,
    relations,
    stickers,
    mentions: new Map([...mentionedIn].map(([id, set]) => [id, tree.scenes.filter((r) => set.has(r.id))])),
    worlds,
    calendars: all(s, 'calendar').sort(byIdNumber).filter((r) => calendarIds.has(r.id)),
    defaultCalendar,
    facts,
    otherFacts: scenes.length ? order.length - facts.length : 0,
    scenes,
    groups,
    outline,
    lines: picked('line', (r) => (r.content as LineContent).parent),
    paras: picked('para', (r) => (r.content as ParaContent).scene),
  };
}

/** 장면을 한 줄로 부르는 글. 제목이 있으면 제목이고, 없으면 첫 글 줄의 앞부분이다. 첫 글 줄은 처음 물을 때 한 번만 모은다. */
function sceneHints(s: StateSnapshot): (r: RecordValue) => string {
  const n = namesOnce(s);
  let first: Map<string, RecordValue> | null = null;
  return (r) => {
    const c = r.content as RowContent;
    if (c.title) return `"${c.title}"`;
    if (!first) {
      first = new Map();
      for (const l of all(s, 'line')) {
        const parent = (l.content as LineContent).parent;
        const old = first.get(parent);
        if (!old || keyOf(l) < keyOf(old)) first.set(parent, l);
      }
    }
    const l = first.get(r.id);
    return l ? clip(plainText((l.content as LineContent).text, n)) : '(no lines)';
  };
}

/** 글 줄이나 문단이 어디의 몇 번째인가. */
function placeOf(s: StateSnapshot, r: RecordValue): { parent: string; at: number; of: number } {
  const parent = r.type === 'line' ? (r.content as LineContent).parent : (r.content as ParaContent).scene;
  const xs = r.type === 'line' ? linesOf(s, parent) : parasOf(s, parent);
  return { parent, at: xs.findIndex((x) => x.id === r.id) + 1, of: xs.length };
}

/** 첫 문장. 마침표, 물음표, 느낌표 뒤가 공백이거나 글 끝이면 거기까지다. 없으면 문단 전체다. */
function firstSentence(t: string): string {
  const m = /^.*?[.!?。？！](?=\s|$)/.exec(t);
  return (m ? m[0] : t).trim();
}

/**
 * AI 가 읽는 글. withStickers 가 거짓이면 스티커 절을 빼고, mine 이 없으면 * 표시가 없다.
 * body 는 장면의 본문을 적는 방법이다. 'head' 는 문단 수와 첫 문장만(전체 읽기), 'all' 은 문단 전부(좁혀 읽기),
 * 좁혀 읽기(v.narrow)는 빈 절의 머리를 적지 않는다. 'settled' 는 생성 재료라 본문이 있는 장면만 "정한 본문" 머리를 달고 문단 전부를 적는다(novel.md 5.1절, 6절).
 */
function conceptText(s: StateSnapshot, v: View, mine: PendingChange[], withStickers: boolean, body: 'head' | 'all' | 'settled'): string {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const n = names(s);
  const fmt = (text: Segment[]) => formatMarks(text, n);
  const tree = sceneTree(s);
  const num = new Map(tree.scenes.map((r, i) => [r.id, i + 1]));

  const hint = sceneHints(s);
  const lines: string[] = [];
  // 절의 머리. 좁혀 읽기에서 적을 것이 없는 절은 머리도 적지 않는다
  const section = (title: string, filled: boolean) => {
    if (v.narrow && !filled) return;
    if (lines.length) lines.push('');
    lines.push(title);
  };
  section('Characters and places', v.nodes.length + v.relations.length > 0);
  for (const r of v.nodes) {
    const c = r.content as NodeContent;
    lines.push(`- [${c.name}](${r.id})${star(r.id)} ${c.kind}${c.note ? `: ${c.note}` : ''}`);
    const inScenes = v.mentions.get(r.id);
    if (!inScenes) continue;
    lines.push(inScenes.length ? `  Mentioned in ${countOf(inScenes.length, 'scene')}` : '  No scene mentions it');
    for (const x of inScenes) lines.push(`  ${num.get(x.id)}. (${x.id}) ${hint(x)}`);
  }
  for (const r of v.relations) {
    const c = r.content as RelationContent;
    lines.push(`- (${r.id})${star(r.id)} [${n.node(c.a)}](${c.a}), [${n.node(c.b)}](${c.b}): ${c.name}`);
  }

  // 메타데이터 한 줄(16.4.3절): "[facts f3, f2. point of view 철수(n1). time 제국력 65300년]". 비면 적지 않아 옛 작업의 글과 같다.
  const metaText = (r: RecordValue) => {
    const c = r.content as RowContent;
    const parts: string[] = [];
    if (c.list === 'fact') {
      if (c.time) parts.push(`time ${shownTime(s, c.time, primaryWorld(s, r))}`);
      const ws = liveWorlds(s, c.meta?.worlds);
      if (ws.length) parts.push(`world lines ${ws.map((w) => `${worldName(s, w)}(${w})`).join(', ')}`);
    } else {
      const order = new Map(factsInTimeOrder(s).map((f, i) => [f.id, i]));
      const fs = (c.meta?.facts ?? []).filter((f) => order.has(f)).sort((a, b) => order.get(a)! - order.get(b)!);
      if (fs.length) parts.push(`facts ${fs.join(', ')}`);
      if (c.meta?.pov && s.records[c.meta.pov]) parts.push(`point of view ${n.node(c.meta.pov)}(${c.meta.pov})`);
      const own = liveWorlds(s, c.meta?.worlds);
      if (own.length) parts.push(`world lines ${own.map((w) => `${worldName(s, w)}(${w})`).join(', ')}`);
      const t = sceneTime(s, r);
      if (t) parts.push(`time ${t.shown}${t.to ? ` ~ until ${t.to}` : ''}${t.from === 'facts' ? ' (from facts)' : ''}`);
    }
    return parts.length ? ` [${parts.join('. ')}]` : '';
  };

  const rowText = (r: RecordValue, head: string) => {
    const c = r.content as RowContent;
    const ls = linesOf(s, r.id);
    const title = `${c.title ? ` title "${c.title}"` : ''}${metaText(r)}`;
    if (ls.length === 0) {
      lines.push(`${head} (${r.id})${star(r.id)}${title}: (no lines)`);
      return;
    }
    ls.forEach((l, i) => {
      const body = `${l.id}${star(l.id)}: ${fmt((l.content as LineContent).text)}`;
      if (i === 0) lines.push(`${head} (${r.id})${star(r.id)}${title} ${body}`);
      else lines.push(`${' '.repeat(head.length + r.id.length + 3)} ${body}`);
    });
  };

  const bodyText = (r: RecordValue, head: string) => {
    const ps = parasOf(s, r.id);
    const pad = ' '.repeat(head.length + 1);
    if (ps.length === 0) {
      // 좁혀 읽을 때만 적는다. 본문을 쓰지 않은 작업의 전체 읽기는 0.1.0 과 같다(novel.md 6절)
      if (body === 'all') lines.push(`${pad}Body (none)`);
      return;
    }
    if (body === 'head') {
      const first = firstSentence(plainText((ps[0].content as ParaContent).text, n));
      lines.push(`${pad}Body: ${countOf(ps.length, 'paragraph')}. First paragraph: ${first}`);
      return;
    }
    const label = body === 'settled' ? 'Settled body' : 'Body';
    ps.forEach((b, i) => {
      const text = `${b.id}${star(b.id)}: ${fmt((b.content as ParaContent).text)}`;
      lines.push(i === 0 ? `${pad}${label} ${text}` : `${pad}${' '.repeat(label.length + 1)}${text}`);
    });
  };

  // 세계선과 달력은 있을 때만 적는다
  if (v.defaultCalendar || v.worlds.length) {
    section('World lines and calendars', true);
    const defaultCal = defaultCalendarId(s);
    if (v.defaultCalendar) lines.push(`- Default calendar: ${calendarName(s, defaultCal)}(${defaultCal})`);
    for (const w of v.worlds) {
      const c = s.records[w].content as WorldContent;
      lines.push(`- (${w})${star(w)} world line ${c.name}: calendar ${calendarName(s, worldCalendarId(s, w))}(${worldCalendarId(s, w)})${c.note ? `. ${c.note}` : ''}`);
    }
    for (const r of v.calendars) {
      const d = (r.content as CalendarContent).data;
      lines.push(`- (${r.id})${star(r.id)} calendar ${d.name}: ${calendarText(d)}`);
    }
  }

  // 사실은 일어난 차례로 적는다(16.2.4절)
  section('Facts', v.facts.length + v.otherFacts > 0);
  for (const r of v.facts) rowText(r, '-');
  if (v.otherFacts) lines.push(v.otherFacts === 1 ? '- 1 other fact is not shown; read it with its id or read everything' : `- ${v.otherFacts} other facts are not shown; read them with their ids or read everything`);
  section('Scenes', v.scenes.length + v.groups.size > 0);
  // 묶음은 제목 줄로 적고 그 안의 것은 두 칸씩 들여 쓴다(novel.md 18.4절). 묶음이 없으면 0.3.1 과 같은 글이다.
  // 좁혀 읽을 때는 읽는 장면이 든 묶음만 적고, 범위에 준 묶음 안의 장면은 한 줄씩만 적는다
  const shown = new Set(v.scenes.map((r) => r.id));
  for (const { r, depth } of tree.flat) {
    const indent = '  '.repeat(depth);
    if (r.type === 'group') {
      if (!v.groups.has(r.id)) continue;
      const k = sceneCount(tree, r.id);
      lines.push(`${indent}Group (${r.id})${star(r.id)} "${(r.content as GroupContent).title}": ${k ? countOf(k, 'scene') : 'no scenes'}`);
      continue;
    }
    const head = `${indent}${num.get(r.id)}.`;
    if (v.outline.has(r.id)) lines.push(`${head} (${r.id})${star(r.id)} ${hint(r)}`);
    if (!shown.has(r.id)) continue;
    rowText(r, head);
    if (body === 'settled') {
      // 생성 재료에는 장면이 다루는 사실과 시점을 풀어 적는다(16.4.3절)
      const meta = (r.content as RowContent).meta;
      const pad = ' '.repeat(head.length + 1);
      const fs = factsInTimeOrder(s).filter((f) => meta?.facts?.includes(f.id));
      if (fs.length) {
        lines.push(`${pad}Facts this scene covers: ${fs.map((f) => {
          const t = (f.content as RowContent).time;
          return `${factName(s, f.id)}(${f.id}${t ? `, ${shownTime(s, t, primaryWorld(s, f))}` : ''})`;
        }).join(', ')}`);
      }
      if (meta?.pov && s.records[meta.pov]) lines.push(`${pad}Point of view: ${n.node(meta.pov)}`);
    }
    bodyText(r, head);
  }

  // 따로 읽은 글 줄과 문단은 어디의 몇 번째인지를 앞에 적는다
  const pieces = (title: string, xs: RecordValue[], what: string) => {
    if (xs.length) section(title, true);
    for (const x of xs) {
      const p = placeOf(s, x);
      lines.push(`- (${x.id})${star(x.id)} [${rowLabel(s, p.parent) ?? p.parent}](${p.parent}), ${what} ${p.at} of ${p.of}: ${fmt((x.content as LineContent | ParaContent).text)}`);
    }
  };
  pieces('Lines', v.lines, 'line');
  pieces('Body paragraphs', v.paras, 'paragraph');

  if (withStickers) {
    // 스티커에는 메모의 글이 없다. 메모의 글과 지워진 메모의 스티커는 코어가 메모 칸에 적는다(029 5.1절).
    section('Stickers', v.stickers.length > 0);
    if (!v.narrow && v.stickers.length === 0) lines.push('(none)');
    for (const x of v.stickers) {
      const c = x.content as StickerContent;
      const t = c.target;
      const where = t ? (s.records[t] ? `attached to ${targetText(s, t)}` : `attached to ${t}, but the target was removed so it is not shown`) : 'on the work area';
      lines.push(`- (${x.id})${star(x.id)} memo ${c.memo}, ${where}`);
    }
  }
  return lines.join('\n');
}

/** 띠를 두는 기준. 보통 간격의 몇 배를 넘으면 띠를 두는가(16.7절). 화면 상수라 쓰면서 바꾼다. */
const GAP_FACTOR = 10n;

/**
 * 사실의 세로 배열(16.7절). world 가 있으면 그 세계선의 사실만이다. 이웃한 시각 있는 두 사실의 lo 차이가 보통 간격의 열 배를 넘으면
 * 뒤 사실에 gap 글을 단다. 보통 간격은 0 보다 큰 차이들의 중앙값이다. 같은 시각의 사실이 많아도 띠가 생기지 않게 0 은 뺀다.
 */
function timeline(s: StateSnapshot, world: string | null): { fact: string; gap?: string }[] {
  const facts = factsInTimeOrder(s).filter((f) => world === null || liveWorlds(s, (f.content as RowContent).meta?.worlds).includes(world));
  const lo = (f: RecordValue) => {
    const t = (f.content as RowContent).time;
    return t ? BigInt(t.lo) : null;
  };
  const diffs: bigint[] = [];
  for (let i = 1; i < facts.length; i++) {
    const a = lo(facts[i - 1]);
    const b = lo(facts[i]);
    if (a !== null && b !== null && b > a) diffs.push(b - a);
  }
  diffs.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const typical = diffs.length ? diffs[(diffs.length - 1) >> 1] : 0n;
  return facts.map((f, i) => {
    const a = i > 0 ? lo(facts[i - 1]) : null;
    const b = lo(f);
    if (a === null || b === null || typical === 0n || b - a <= typical * GAP_FACTOR) return { fact: f.id };
    // 띠의 글은 보는 쪽 달력의 단위다. 모두 볼 때는 띠 뒤 사실이 보이는 달력(첫 세계선의 달력)이다(16.7절)
    const cal = calendarOf(s, world ?? primaryWorld(s, f));
    return { fact: f.id, gap: `gap of ${formatGap(b - a, cal)}` };
  });
}

/** 생성 재료가 보여 준 record. 코어가 범위에 맞는 메모를 고를 때 쓴다(029 5.1절). */
function scopeRecords(s: StateSnapshot, sceneIds: string[]): string[] {
  const { nodes, relations, stickers } = scopeParts(s, sceneIds);
  return [
    ...sceneIds.flatMap((id) => [id, ...linesOf(s, id).map((l) => l.id), ...parasOf(s, id).map((b) => b.id)]),
    ...nodes.map((x) => x.id),
    ...relations.map((x) => x.id),
    ...rowsOf(s, 'fact').flatMap((f) => [f.id, ...linesOf(s, f.id).map((l) => l.id)]),
    ...stickers.map((x) => x.id),
  ];
}

/**
 * 좁혀 읽기가 보여 준 record. 이름만 적은 것(관계의 다른 쪽, node 가 나오는 장면, 문단이 든 장면, 묶음 안의 장면)은 넣지 않는다. 넣으면 읽지 않은
 * 장면의 메모까지 범위에 닿은 것이 된다.
 */
function viewRecords(s: StateSnapshot, v: View): string[] {
  return [
    ...v.scenes.flatMap((r) => [r.id, ...linesOf(s, r.id).map((l) => l.id), ...parasOf(s, r.id).map((b) => b.id)]),
    ...[...v.nodes, ...v.relations].map((r) => r.id),
    ...v.facts.flatMap((f) => [f.id, ...linesOf(s, f.id).map((l) => l.id)]),
    ...[...v.lines, ...v.paras].map((r) => r.id),
    ...v.groups,
    ...v.worlds,
    ...v.calendars.map((r) => r.id),
    ...v.stickers.map((r) => r.id),
  ];
}

/** 좁혀 읽기가 무엇을 읽었는지. 종류마다 준 id 와 함께 보인 것을 적는다. */
function viewLabel(s: StateSnapshot, v: View, ids: string[]): string {
  const want = [...new Set(ids)];
  const of = (type: string, list?: 'fact') => want.filter((id) => s.records[id].type === type && (!list || (s.records[id].content as RowContent).list === list));
  const named = (word: string, xs: string[], rest = '') => (xs.length ? [`${word}${xs.length === 1 ? '' : 's'} ${xs.join(', ')}${rest}`] : []);
  const parts: string[] = [];
  if (v.scenes.length) {
    const bare = v.scenes.filter((r) => sceneFacts(s, r).length === 0).map((r) => r.id);
    const facts = !bare.length ? ', the facts connected to them' : v.facts.length ? `, all facts (${bare.join(', ')} ${bare.length === 1 ? 'has' : 'have'} no connected facts)` : '';
    parts.push(`scenes ${v.scenes.map((r) => r.id).join(', ')} with their body text, the nodes and relations in them${facts}`);
  }
  const nodes = of('node');
  parts.push(
    ...named('fact', of('row', 'fact')),
    ...named('line', of('line')),
    ...named('paragraph', of('para')),
    ...named('node', nodes, ` with ${nodes.length === 1 ? 'its' : 'their'} relations and the list of scenes that mention ${nodes.length === 1 ? 'it' : 'them'}`),
    ...named('relation', of('relation')),
    ...named('group', of('group'), ' with only the list of scenes inside'),
    ...named('sticker', of('sticker')),
  );
  if (v.worlds.length || v.defaultCalendar) parts.push('the world lines and calendars they use');
  if (v.stickers.length > of('sticker').length) parts.push('the stickers attached to them');
  return `Read ${parts.join('; ')}`;
}

function project(s: StateSnapshot, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const n = names(s);
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : []);
  const v = ids.length ? narrowView(s, ids) : wideView(s, null);
  const tree = sceneTree(s);

  const lineJson = (l: RecordValue) => ({
    id: l.id,
    text: (l.content as LineContent).text,
    display: plainText((l.content as LineContent).text, n),
  });
  const rowJson = (r: RecordValue, label?: string) => ({
    id: r.id,
    label: label ?? rowLabel(s, r.id),
    title: (r.content as RowContent).title ?? null,
    lines: linesOf(s, r.id).map(lineJson),
  });
  const timeJson = (t: TimeValue | undefined, world: string | null, worlds: string[]) =>
    t ? { lo: t.lo, hi: t.hi, shown: shownTime(s, t, world), written: t.written, shownIn: Object.fromEntries(worlds.map((w) => [w, shownTime(s, t, w)])) } : null;
  const timeOrder = new Map(factsInTimeOrder(s).map((f, i) => [f.id, i]));
  const factJson = (r: RecordValue) => {
    const c = r.content as RowContent;
    const worlds = liveWorlds(s, c.meta?.worlds);
    return { ...rowJson(r), time: timeJson(c.time, primaryWorld(s, r), worlds), meta: { worlds } };
  };
  // 화면은 한 번에 받아야 하므로 JSON 에는 전체 읽기에서도 본문을 다 넣는다(novel.md 6절)
  const sceneJson = (r: RecordValue) => {
    const c = r.content as RowContent;
    const t = sceneTime(s, r);
    const facts = (c.meta?.facts ?? []).filter((f) => timeOrder.has(f)).sort((a, b) => timeOrder.get(a)! - timeOrder.get(b)!);
    const ws = sceneWorlds(s, r);
    return {
      ...rowJson(r),
      group: containerOf(s, r),
      body: parasOf(s, r.id).map(lineJson),
      meta: { facts, pov: c.meta?.pov && s.records[c.meta.pov] ? c.meta.pov : null, time: c.meta?.time ? timeJson(c.meta.time, c.meta.time.written.world, []) : null, worlds: liveWorlds(s, c.meta?.worlds) },
      worlds: ws.worlds,
      worldsFrom: ws.from,
      time: t ? { lo: t.lo, hi: t.hi, shown: t.shown } : null,
      timeFrom: t?.from ?? null,
      timeTo: t?.to ?? null,
    };
  };
  const num = new Map(tree.scenes.map((r, i) => [r.id, i + 1]));
  const shownFacts = new Set(v.facts.map((f) => f.id));
  const timelineJson = (w: string | null) => timeline(s, w).filter((x) => shownFacts.has(x.fact));
  const hint = sceneHints(s);
  const pieceJson = (r: RecordValue) => ({ ...lineJson(r), ...placeOf(s, r) });

  return {
    text: conceptText(s, v, mine, true, v.narrow ? 'all' : 'head'),
    scopeLabel: v.narrow ? viewLabel(s, v, ids) : 'Read everything',
    json: {
      nodes: v.nodes.map((r) => ({ id: r.id, ...(r.content as NodeContent) })),
      relations: v.relations.map((r) => ({ id: r.id, ...(r.content as RelationContent) })),
      // 사실은 일어난 차례다(16.2.4절). 시각이 있는 사실이 먼저다
      facts: v.facts.map(factJson),
      scenes: v.scenes.map(sceneJson),
      // 장면의 묶음(novel.md 18절). 좁혀 읽어도 차례를 알 수 있게 전부 적는다. 펼친 차례이고, items 는 그 안에 든 장면과 묶음의 id 를 차례대로 적는다. 맨 위 단계는 sceneRoot 다
      groups: tree.groups.map((g) => ({
        id: g.id,
        title: (g.content as GroupContent).title,
        parent: [...tree.placed].find(([, xs]) => xs.includes(g))?.[0] ?? null,
        depth: tree.depth.get(g.id) ?? 0,
        items: (tree.placed.get(g.id) ?? []).map((x) => x.id),
        scenes: sceneCount(tree, g.id),
      })),
      sceneRoot: (tree.placed.get(null) ?? []).map((x) => x.id),
      worlds: v.worlds.map((w) => {
        const c = s.records[w].content as WorldContent;
        return { id: w, name: c.name, note: c.note, calendar: worldCalendarId(s, w) };
      }),
      // 기본 달력은 defaultCalendar 가 가리키므로 좁혀 읽어도 늘 적는다. epochText 는 원년을 지구 달력의 날로 적은 것이다. 화면의 달력 편집이 글로 보이고 글로 보낸다
      calendars: [
        { id: EARTH_ID, name: EARTH.name, builtin: true, data: EARTH, example: exampleText(EARTH), epochText: formatAt(BigInt(EARTH.epoch), EARTH, 2) },
        ...all(s, 'calendar').sort(byIdNumber).filter((r) => v.calendars.includes(r) || r.id === defaultCalendarId(s)).map((r) => {
          const d = (r.content as CalendarContent).data;
          return { id: r.id, name: d.name, builtin: false, data: d, example: exampleText(d), epochText: formatAt(BigInt(d.epoch), EARTH, 2) };
        }),
      ],
      defaultCalendar: defaultCalendarId(s),
      // 세로 배열과 비어 있는 시간의 띠(16.7절). 모두 볼 때와 세계선마다
      timeline: Object.fromEntries([['', timelineJson(null)], ...v.worlds.map((w) => [w, timelineJson(w)])]),
      stickers: v.stickers.map((x) => {
        const c = x.content as StickerContent;
        return { id: x.id, memo: c.memo, target: c.target, targetGone: c.target !== null && !s.records[c.target], basis: c.basis, pos: c.pos };
      }),
      // 좁혀 읽기에만 있는 칸. 따로 읽은 글 줄과 문단, 준 node 가 나오는 장면, 보이지 않은 사실의 수
      ...(v.narrow
        ? {
            lines: v.lines.map(pieceJson),
            paras: v.paras.map(pieceJson),
            mentions: Object.fromEntries([...v.mentions].map(([id, xs]) => [id, xs.map((r) => ({ id: r.id, number: num.get(r.id), text: hint(r) }))])),
            otherFacts: v.otherFacts,
          }
        : {}),
    },
    ...(v.narrow ? { records: viewRecords(s, v) } : {}),
  };
}

/**
 * 결과물을 만들 재료(030 5절). 열쇠는 장면 id 이고 이름은 지금 장면 이름이다. content 는 그 장면 자신의 내용(제목과 글 줄)이라
 * 만든 뒤 장면이 바뀌었는지 볼 때 코어가 견준다. 메모와 스티커는 코어가 넣으므로 여기에 넣지 않는다.
 */
function prepareGeneration(s: StateSnapshot, scope: { targets: string[] | null }, medium: string) {
  if (medium !== 'text') throw new Reject('UNSUPPORTED_CAPABILITY', `The medium ${medium} cannot be generated yet`);
  const sceneIds = sceneScope(s, { targets: scope.targets ?? undefined }) ?? scenesOf(s).map((r) => r.id);
  if (sceneIds.length === 0) throw new Reject('INVALID_STATE', 'There is no scene to generate');
  return {
    material: `${LANGUAGE_NOTE}\n\n${conceptText(s, wideView(s, sceneIds), [], false, 'settled')}`,
    // content 는 장면 자신의 내용이다. 글 줄의 저장 형식(표시는 id)을 그대로 쓰므로 인물 이름이 바뀌어도 장면은 그대로다.
    // 이름이 바뀐 것은 재료 글에서 잡힌다(030 6.5절).
    sections: sceneIds.map((id) => {
      const c = s.records[id].content as RowContent;
      const lines = linesOf(s, id).map((l) => ({ id: l.id, text: (l.content as LineContent).text }));
      // 본문도 장면 자신의 내용이라 바뀌면 "장면이 바뀜" 으로 잡힌다(novel.md 5.2절). 본문이 없는 장면은 0.1.0 과 같은 글이라
      // 버전을 올려도 옛 결과물이 바뀐 것으로 보이지 않는다.
      const body = parasOf(s, id).map((b) => ({ id: b.id, text: (b.content as ParaContent).text }));
      return { key: id, label: rowLabel(s, id) ?? id, content: JSON.stringify({ title: c.title ?? null, lines, ...(body.length ? { body } : {}) }) };
    }),
    records: scopeRecords(s, sceneIds),
  };
}

/**
 * 고른 글에 이름이 나오는 node 를 후보로 낸다(030 5절). 같은 이름이 둘 이상이면 모두 낸다.
 * 고른 범위의 장면 문단 가운데 표시를 뺀 글에 고른 글이 그대로 들어 있는 것도 후보다(novel.md 5.4절).
 */
function interpretSelection(s: StateSnapshot, sel: { text: string; targets: string[] }) {
  const n = names(s);
  const nodes = all(s, 'node')
    .sort(byIdNumber)
    .filter((r) => {
      const name = (r.content as NodeContent).name;
      return name !== '' && sel.text.includes(name);
    })
    .map((r) => ({ id: r.id, label: (r.content as NodeContent).name, why: 'The name appears in the selected text' }));
  const picked = sel.text.trim();
  const paras = picked === ''
    ? []
    : sel.targets
      .filter((id) => isScene(s, id))
      .flatMap((id) => parasOf(s, id))
      .filter((b) => plainText((b.content as ParaContent).text, n).includes(picked))
      .map((b) => ({ id: b.id, label: paraLabel(s, b.id), why: 'The selected text is in this paragraph' }));
  return { candidates: [...nodes, ...paras] };
}

/**
 * 화면에서 고른 줄(사실이나 장면), 인물이나 장소, 본문 문단을 AI 가 읽을 글로 옮긴다(032 30절, novel.md 24절). 선택은 화면이 보낸 그대로이고,
 * 지금 상태로 다시 읽는다. 그 뒤에 지워진 것은 gone 에 넣는다.
 */
function describeSelection(s: StateSnapshot, input: { selection: unknown; redrawn?: unknown; current?: unknown }) {
  const sel = input?.selection as { format?: unknown; rev?: unknown; records?: unknown; labels?: unknown } | null;
  if (!sel || typeof sel !== 'object' || sel.format !== SELECTION_FORMAT) return { error: 'INVALID_INPUT' as const, summary: `The selection is not in the ${SELECTION_FORMAT} shape` };
  if (typeof sel.rev !== 'string' || !Array.isArray(sel.records) || !sel.records.every((x) => typeof x === 'string')) {
    return { error: 'INVALID_INPUT' as const, summary: 'The selection needs rev and a records list of ids' };
  }
  const labels = (sel.labels && typeof sel.labels === 'object' ? sel.labels : {}) as Record<string, unknown>;
  const n = names(s);
  const targets: string[] = [];
  const gone: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  const out: string[] = [`Revision when selected: ${sel.rev}.${now}`];
  for (const id of sel.records as string[]) {
    const r = s.records[id];
    if (r?.type === 'row') {
      targets.push(id);
      const c = r.content as RowContent;
      const lines = linesOf(s, id);
      const time = c.list === 'fact' ? c.time : c.meta?.time;
      out.push(`Selected row: [${rowLabel(s, id)}](${id})${time ? `, time ${time.written.text}` : ''}${c.list === 'scene' && c.group ? `, in group ${groupName(s, c.group)}` : ''}.`);
      if (!lines.length) out.push('  It has no lines yet.');
      for (const l of lines.slice(0, SELECTION_LINES)) out.push(`  - (${l.id}) ${plainText((l.content as LineContent).text, n)}`);
      if (lines.length > SELECTION_LINES) out.push(`  ... and ${countOf(lines.length - SELECTION_LINES, 'more line')}`);
      if (c.list === 'scene') {
        const paras = parasOf(s, id);
        out.push(paras.length ? `  The scene has body text in ${countOf(paras.length, 'paragraph')}. Read it with this scene id in scope.` : '  The scene has no body text yet.');
      }
    } else if (r?.type === 'node') {
      targets.push(id);
      const c = r.content as NodeContent;
      out.push(`Selected ${c.kind || 'node'}: [${c.name}](${id})${c.note ? `. Note: ${c.note}` : ''}`);
    } else if (r?.type === 'para') {
      // 고른 본문 문단(novel.md 24절). 든 장면(번호와 제목), 장면 안의 차례, 지금 글을 적고 para.edit 나 para.update 로 고치라고 적는다.
      // 글은 줄처럼 표시를 뺀 글이다. 표시가 있거나 길어 잘랐으면 고치기 전에 장면을 범위에 넣어 읽으라고 적는다
      targets.push(id);
      const c = r.content as ParaContent;
      const paras = parasOf(s, c.scene);
      const chars = Array.from(plainText(c.text, n));
      const cut = chars.length > SELECTION_PARA_CHARS;
      const marked = c.text.some((x) => typeof x !== 'string');
      out.push(`Selected body paragraph (${id}): paragraph ${paras.findIndex((b) => b.id === id) + 1} of ${paras.length} in [${rowLabel(s, c.scene) ?? c.scene}](${c.scene}).`);
      out.push(`  Text: ${cut ? `${chars.slice(0, SELECTION_PARA_CHARS).join('')} ... (${chars.length - SELECTION_PARA_CHARS} more characters)` : chars.join('')}`);
      const notes = [cut ? 'is cut short' : '', marked ? 'leaves out its marks' : ''].filter(Boolean).join(' and ');
      if (notes) out.push(`  The text above ${notes}. Read it with scene ${c.scene} in scope before you change it.`);
      out.push(`  To change part of it, use para.edit with para ${id} and the exact text. Use para.update only to rewrite it whole.`);
    } else {
      gone.push(id);
      out.push(`${typeof labels[id] === 'string' ? labels[id] : id} (${id}) was selected but has been removed since.`);
    }
  }
  if (!(sel.records as string[]).length) out.push('Nothing is selected. The words are about the whole story.');
  return { text: out.join('\n'), targets, gone };
}

function targetText(s: StateSnapshot, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'row') return `[${rowLabel(s, id)}](${id})`;
  if (r.type === 'node') return `[${(r.content as NodeContent).name}](${id})`;
  if (r.type === 'para') return paraLabel(s, id);
  return `line ${id}`;
}

// ── 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md 11절 3번, story.md 9절) ──────────────────────
// 내보내기는 줄(사실과 장면)의 목록이다. 사실을 보이는 차례(일어난 차례)로 먼저, 장면을 읽는 차례로 그 뒤에 둔다. 글 줄과 본문은 표시를 보이는 이름으로
// 바꾼 보통 글이다. 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로 불러 변경을 만든다. 그래서 놓는 곳과 차례, 빈 글의 거절이 조작과 같다.
// 다만 글은 표시로 읽지 않고 보통 글 한 조각으로 둔다(PLAIN). 시각과 묶음은 받지 않는다. 시각은 이 작품의 달력이 있어야 읽히고, 묶음은 이 이야기의
// 구조이기 때문이다.

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<string, string> = {
  kind: 'fact or scene. Facts come first in the order shown (order of events, then facts without a time), then scenes in reading order',
  title: 'Title of the row, when it has one',
  time: 'Time in the story as the person wrote it, for a fact and for a scene with its own time. A scene whose time comes from its facts has none',
  group: 'Title of the group that holds the scene, when it is in one',
  lines: 'Lines of the row in order, as plain text: marks are written as the names they show, without ids',
  body: 'Body paragraphs of a scene in order, as plain text like lines. Facts have no body',
};

/** 목록의 항목 하나. 들일 때는 코어가 규정에 맞춘 칸만 있다(time 과 group 은 받지 않는다). */
interface StoryItem {
  id: string;
  kind?: string;
  title?: string;
  time?: string;
  group?: string;
  lines?: string[];
  body?: string[];
}

/** 내보낼 줄 하나에서 담을 것. whole 이면 글 줄과 본문 전부이고, 아니면 고른 글 줄과 문단만이다. */
interface ExportPick {
  whole: boolean;
  lines: Set<string>;
  paras: Set<string>;
}

/**
 * 범위에서 내보낼 줄. 범위가 없으면 null(전체)이다. 줄 id 는 그 줄 전부, 글 줄 id 는 그 줄의 그 글 줄만, 문단 id 는 그 장면의 그 문단만이다. 같은 줄을
 * 통째로도 고르면 통째다. 사람이 보낸 선택은 화면이 적은 records(줄, 인물과 장소, 문단)를 읽고, 그 뒤 지워진 것과 인물과 장소는 건너뛴다.
 */
function exportPicks(s: StateSnapshot, scope: ExportRequest['scope']): Map<string, ExportPick> | null {
  if (!scope) return null;
  const sel = scope.selection;
  const payload = sel?.payload as { format?: unknown; records?: unknown } | null | undefined;
  const ids = sel
    ? payload?.format === SELECTION_FORMAT && Array.isArray(payload.records)
      ? payload.records.filter((x): x is string => typeof x === 'string')
      : (sel.records ?? [])
    : (scope.records ?? []);
  const picks = new Map<string, ExportPick>();
  const pick = (row: string) => {
    let p = picks.get(row);
    if (!p) picks.set(row, (p = { whole: false, lines: new Set(), paras: new Set() }));
    return p;
  };
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'row') pick(id).whole = true;
    else if (r.type === 'line' && s.records[(r.content as LineContent).parent]?.type === 'row') pick((r.content as LineContent).parent).lines.add(id);
    else if (r.type === 'para' && isScene(s, (r.content as ParaContent).scene)) pick((r.content as ParaContent).scene).paras.add(id);
    else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not a row, line or paragraph. Give fact and scene row ids, line ids or paragraph ids in records; characters, places and groups are not exported`);
  }
  if (picks.size === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The picked rows and paragraphs were removed since: ${gone.join(', ')}. Export the whole story, or give ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no fact, scene or paragraph. Select rows or paragraphs on the screen, give row, line or paragraph ids in records, or leave scope out for the whole story');
  }
  return picks;
}

function exportData(s: StateSnapshot, req: ExportRequest): ExchangeData {
  const rows = [...factsInTimeOrder(s), ...scenesOf(s)];
  if (rows.length === 0) throw new Reject('INVALID_STATE', 'The story has no facts or scenes. There is nothing to export');
  const picks = exportPicks(s, req?.scope ?? null);
  // 줄을 가리키는 표시의 이름("Scene 3: ...")은 장면의 차례를 다시 읽어 만든다. 같은 줄은 한 번만 만든다
  const base = names(s);
  const labels = new Map<string, string | undefined>();
  const n: MarkNames = {
    node: base.node,
    row: (id) => {
      if (!labels.has(id)) labels.set(id, base.row(id));
      return labels.get(id);
    },
  };
  // 담은 줄, 글 줄, 문단. 범위가 있으면 그것에 붙은 스티커만 센다
  const shown = new Set<string>();
  let marks = 0;
  let meta = 0;
  const texts = (rs: RecordValue[]) =>
    rs.map((r) => {
      const t = (r.content as LineContent | ParaContent).text;
      shown.add(r.id);
      marks += t.filter((x) => typeof x !== 'string').length;
      return plainText(t, n);
    });
  const items: StoryItem[] = [];
  for (const r of rows) {
    const p = picks?.get(r.id);
    if (picks && !p) continue;
    const whole = !p || p.whole;
    const c = r.content as RowContent;
    const item: StoryItem = { id: r.id, kind: c.list };
    if (c.title) item.title = c.title;
    const time = c.list === 'fact' ? c.time : c.meta?.time;
    if (time) item.time = time.written.text;
    const g = c.list === 'scene' ? containerOf(s, r) : null;
    if (g) item.group = (s.records[g].content as GroupContent).title;
    if (whole || p!.lines.size) item.lines = texts(linesOf(s, r.id).filter((l) => whole || p!.lines.has(l.id)));
    if (c.list === 'scene' && (whole || p!.paras.size)) item.body = texts(parasOf(s, r.id).filter((b) => whole || p!.paras.has(b.id)));
    shown.add(r.id);
    const m = c.meta;
    if ((m?.facts ?? []).some((f) => s.records[f]) || (m?.pov !== undefined && s.records[m.pov] !== undefined) || liveWorlds(s, m?.worlds).length) meta += 1;
    items.push(item);
  }
  const stickers = all(s, 'sticker').filter((x) => !picks || shown.has((x.content as StickerContent).target ?? '')).length;
  const missing: ExchangeNote[] = [
    { what: 'characters and places', count: all(s, 'node').length },
    { what: 'relations', count: all(s, 'relation').length },
    { what: 'stickers', count: stickers },
    { what: 'world lines', count: all(s, 'world').length },
    { what: 'calendars', count: all(s, 'calendar').length },
    { what: 'row metadata', count: meta, note: 'The facts a scene covers, its point of view, and the world lines of rows' },
    { what: 'marks turned into plain text', count: marks, note: 'Marks that pointed to characters, places, facts and scenes are written as the names they showed' },
  ];
  return { shape: 'list', fields: EXPORT_FIELDS, items, notIncluded: missing.filter((x) => (x.count ?? 0) > 0) };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀(트리와 같다). plan 이 한 요청의 조작을 차례로 보듯 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시 이름은
 * plan 과 같은 꼴($~단계.번호)이다. 처리기의 거절에는 어느 데이터 항목인지 붙인다. run 은 처리기가 만든 첫 record(새 줄이면 그 임시 이름)를 돌려준다.
 * 처리기에 넘기는 문맥은 PLAIN 에 넣어 글을 보통 글로 둔다. 상태에는 TYPED 와 KIDS 를 붙이고, 변경을 얹을 때 함께 고친다.
 */
function stepper(s: StateSnapshot) {
  const state: StateSnapshot = { records: { ...s.records } };
  const typed = new Map<string, RecordValue[]>();
  const kids = new Map<string, Kids>();
  const facts: Kids = { list: [], keys: [] };
  let nest: Map<string | null, Kids> | undefined = new Map();
  for (const r of Object.values(state.records)) {
    kidsPut(kids, r, 1);
    if (r.type === 'row' && (r.content as RowContent).list === 'fact') sortedPut(facts, r, 1);
    else if (isSceneOrGroup(r)) sortedPut(slot(nest, containerOf(state, r)), r, 1);
  }
  // 맨 위 단계에서 닿지 않는 묶음(고리)이 있으면 NEST 를 쓰지 않는다. 그런 묶음의 차례는 sceneTree 가 정한다
  let reached = 0;
  const reach = (container: string | null) => {
    for (const r of nest!.get(container)?.list ?? []) {
      if (r.type !== 'group') continue;
      reached += 1;
      reach(r.id);
    }
  };
  reach(null);
  if (reached !== all(s, 'group').length) nest = undefined;
  TYPED.set(state, typed);
  KIDS.set(state, kids);
  FACTS.set(state, facts);
  if (nest) NEST.set(state, nest);
  const changes: Change[] = [];
  let step = 0;
  const run = (op: string, input: Record<string, unknown>, item?: string): string => {
    const i = step;
    step += 1;
    const ctx: CallContext = { tempNames: [], stepIndex: i };
    PLAIN.add(ctx);
    let out: { changes: Change[]; summary: string };
    try {
      out = OPERATIONS[op](state, input, (k) => `$~${i}.${k}`, ctx);
    } catch (e) {
      if (e instanceof Reject && item !== undefined) throw new Reject(e.code, `Item ${item}: ${e.message}`);
      throw e;
    }
    for (const c of out.changes) {
      const old = state.records[c.id];
      const r: RecordValue | undefined = c.after === null ? undefined : { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
      if (r) state.records[c.id] = r;
      else delete state.records[c.id];
      if (old) kidsPut(kids, old, -1);
      if (r) kidsPut(kids, r, 1);
      // 사실 목록과 묶음의 목록. 묶음 record 가 바뀌면 그 안의 장면이 든 곳이 바뀌므로 NEST 를 버린다(들이기는 묶음을 바꾸지 않는다)
      for (const [x, sign] of [[old, -1], [r, 1]] as const) {
        if (x?.type === 'row' && (x.content as RowContent).list === 'fact') sortedPut(facts, x, sign);
      }
      if (nest && (old?.type === 'group' || r?.type === 'group')) {
        NEST.delete(state);
        nest = undefined;
      }
      if (nest) {
        if (old && isSceneOrGroup(old)) sortedPut(slot(nest, containerOf(state, old)), old, -1);
        if (r && isSceneOrGroup(r)) sortedPut(slot(nest, containerOf(state, r)), r, 1);
      }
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

/**
 * 데이터로 사실과 장면을 만든다(plugin-guide 3.12절). 항목마다 row.add(제목과 글 줄)와 para.add(본문)를 데이터의 차례로 부른다.
 * - append: 사실은 사실 목록의 끝, 장면은 읽는 차례의 마지막 장면 바로 뒤(row.add 의 기본). after: at 의 줄이나 묶음 뒤에 차례로. at 이 사실이면 사실이,
 *   장면이나 묶음이면 장면이 그 뒤에 들고, 다른 목록의 항목은 append 처럼 둔다. group: 장면은 at 의 묶음 끝에, 사실은 사실 목록의 끝에 둔다. 사실은
 *   묶지 않으므로 거절하지 않고 사실 목록에 둔다. 데이터 하나를 사실과 장면으로 나눠 두 번 들이지 않아도 되게 하려는 것이다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 줄을 고친다. 데이터에 있는 제목, 글 줄, 본문만 바꾸고 없는 것은 그대로 둔다.
 *   글 줄과 문단은 자리마다 견주어 보이는 글이 같으면 표시까지 그대로 두고, 다르면 고치고, 남으면 지우고, 모자라면 뒤에 더한다. 그래서 바뀌지 않은
 *   글 줄과 문단의 id 와 거기 붙은 스티커가 남는다. 지운 글 줄과 문단의 스티커는 지우는 조작처럼 그대로 남고, 요약에 그 수를 적는다. 줄은 제자리에 둔다.
 * - 빈 글 줄과 문단, 사실의 본문, 제목도 글 줄도 본문도 없는 새 항목은 만들지 않고 dropped 에 적는다.
 */
function importData(s: StateSnapshot, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string } } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'list') throw new Reject('INVALID_INPUT', `The story takes list data, not ${d.shape}`);
  const mode = input.instructions?.place?.mode ?? 'append';
  const at = input.instructions?.place?.at;
  const imported = ctx?.imported ?? {};
  let afterFact: string | null = null;
  let afterScene: string | null = null;
  let inGroup: string | null = null;
  if (mode === 'after') {
    const r = typeof at === 'string' ? s.records[at] : undefined;
    if (r?.type === 'row' && (r.content as RowContent).list === 'fact') afterFact = r.id;
    else if (r?.type === 'row' || r?.type === 'group') afterScene = r.id;
    else throw new Reject('INVALID_INPUT', `place.at must be a fact, scene or group id of this story${typeof at === 'string' ? `; ${at} is not` : ''}`);
  } else if (mode === 'group') {
    if (typeof at !== 'string' || s.records[at]?.type !== 'group') throw new Reject('INVALID_INPUT', `place.at must be a group id of this story${typeof at === 'string' ? `; ${at} is not` : ''}`);
    inGroup = at;
  } else if (mode !== 'append') throw new Reject('INVALID_INPUT', `place.mode must be append, after or group, not ${mode}`);
  const firstFact = afterFact;
  const firstScene = afterScene;

  // 빈 글 줄과 문단은 만들지 않는다(조작이 거절한다). 사실의 본문은 버린다. 글은 적은 그대로 두고 앞뒤 공백도 지우지 않는다
  let blank = 0;
  let factBody = 0;
  const filled = (list: string[] | undefined) => {
    if (list === undefined) return undefined;
    const out = list.filter((t) => t.trim() !== '');
    blank += list.length - out.length;
    return out;
  };
  // 이 들이기가 쓴 임시 이름과 똑같은 글은 코어가 거절한다(draft_plugin_exchange.md 5.2절). 그런 꼴이라도 쓰지 않은 이름이면 글 그대로 둔다
  const items = (d.items as StoryItem[]).map((x) => {
    const kind: 'fact' | 'scene' = x.kind === 'fact' ? 'fact' : 'scene';
    if (kind === 'fact') factBody += x.body?.length ?? 0;
    return { id: x.id, kind, title: x.title, lines: filled(x.lines), body: kind === 'scene' ? filled(x.body) : undefined };
  });

  // 앞서 들인 항목이 만든 줄. 같은 줄을 두 항목이 쓰지 않는다. 사실과 장면은 서로 바뀌지 않는다
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  for (const x of items) {
    const rec = imported[x.id];
    const r = rec ? s.records[rec] : undefined;
    if (r?.type !== 'row' || taken.has(r.id)) continue;
    const list = (r.content as RowContent).list;
    if (list !== x.kind) throw new Reject('INVALID_INPUT', `Item ${x.id} was imported before as the ${list} ${r.id}, and a row cannot change between fact and scene. Map kind to ${list}, or remove ${r.id} first`);
    kept.set(x.id, r.id);
    taken.add(r.id);
  }

  const st = stepper(s);
  const hadScenes = scenesOf(s).length > 0;
  const ids: Record<string, string> = {};
  const made = { facts: 0, scenes: 0, lines: 0, paras: 0 };
  // 앞서 들인 줄에서 바꾼 것. 글 줄과 문단은 고친 것, 더한 것, 지운 것
  const redo = { titles: 0, line: { update: 0, add: 0, remove: 0 }, para: { update: 0, add: 0, remove: 0 } };
  const removed = new Set<string>();
  let empty = 0;
  const replace = (type: 'line' | 'para', row: string, next: string[], item: string) => {
    const cur = type === 'line' ? linesOf(st.state, row) : parasOf(st.state, row);
    const n = names(st.state);
    for (let i = 0; i < Math.max(cur.length, next.length); i += 1) {
      const r = cur[i];
      if (r && i < next.length) {
        if (plainText((r.content as LineContent | ParaContent).text, n) === next[i]) continue;
        st.run(type === 'line' ? 'line.update' : 'para.update', type === 'line' ? { line: r.id, text: next[i] } : { para: r.id, text: next[i] }, item);
        redo[type].update += 1;
      } else if (r) {
        st.run(type === 'line' ? 'line.remove' : 'para.remove', type === 'line' ? { line: r.id } : { para: r.id }, item);
        removed.add(r.id);
        redo[type].remove += 1;
      } else {
        st.run(type === 'line' ? 'line.add' : 'para.add', type === 'line' ? { parent: row, text: next[i] } : { scene: row, text: next[i] }, item);
        redo[type].add += 1;
      }
    }
  };
  for (const x of items) {
    const rec = kept.get(x.id);
    if (rec) {
      const title = (st.state.records[rec].content as RowContent).title ?? '';
      if (x.title !== undefined && x.title !== title) {
        st.run('row.update', { row: rec, title: x.title }, x.id);
        redo.titles += 1;
      }
      if (x.lines) replace('line', rec, x.lines, x.id);
      if (x.body) replace('para', rec, x.body, x.id);
      ids[x.id] = rec;
      continue;
    }
    if (!x.title && !x.lines?.length && !x.body?.length) {
      empty += 1;
      continue;
    }
    const add: Record<string, unknown> = { list: x.kind, ...(x.title ? { title: x.title } : {}), ...(x.lines?.length ? { lines: x.lines } : {}) };
    if (x.kind === 'fact' && afterFact) add.after = afterFact;
    if (x.kind === 'scene' && afterScene) add.after = afterScene;
    if (x.kind === 'scene' && inGroup) add.group = inGroup;
    const id = st.run('row.add', add, x.id);
    if (x.kind === 'fact') {
      made.facts += 1;
      if (afterFact) afterFact = id;
    } else {
      made.scenes += 1;
      if (afterScene) afterScene = id;
    }
    made.lines += x.lines?.length ?? 0;
    for (const t of x.body ?? []) st.run('para.add', { scene: id, text: t }, x.id);
    made.paras += x.body?.length ?? 0;
    ids[x.id] = id;
  }
  if (Object.keys(ids).length === 0) {
    throw new Reject('INVALID_INPUT', `Nothing to import: ${items.length ? 'no item has a title, lines or body' : 'the data has no items'}. Map a field of the data to title, lines or body`);
  }

  const dropped: ExchangeNote[] = [];
  if (empty) dropped.push({ what: 'empty items', count: empty, note: 'No title, lines or body, so no row was made. Map a field of the data to title, lines or body' });
  if (blank) dropped.push({ what: 'blank lines and paragraphs', count: blank, note: 'A line or a paragraph needs text, so none was made' });
  if (factBody) dropped.push({ what: 'body paragraphs of facts', count: factBody, note: 'A fact has no body text. Put what matters in its lines' });

  const parts: string[] = [];
  if (made.facts) parts.push(`${countOf(made.facts, 'new fact')} ${firstFact ? `after ${firstFact}` : 'at the end of the facts'}`);
  if (made.scenes) parts.push(`${countOf(made.scenes, 'new scene')} ${inGroup ? `at the end of ${groupName(s, inGroup)}` : firstScene ? `after ${firstScene}` : hadScenes ? 'after the last scene in reading order' : 'in the scene list'}`);
  const texts = [...(made.lines ? [countOf(made.lines, 'line')] : []), ...(made.paras ? [countOf(made.paras, 'body paragraph')] : [])];
  if (texts.length) parts.push(`with ${texts.join(' and ')}`);
  if (kept.size) {
    const what = (type: 'line' | 'para', word: string) =>
      (['update', 'add', 'remove'] as const).filter((k) => redo[type][k]).map((k) => `${countOf(redo[type][k], word)} ${k === 'update' ? 'rewritten' : k === 'add' ? 'added' : 'removed'}`);
    const done = [...(redo.titles ? [countOf(redo.titles, 'title')] : []), ...what('line', 'line'), ...what('para', 'body paragraph')];
    parts.push(`${countOf(kept.size, 'row')} imported before updated (${done.join(', ') || 'nothing changed'})`);
  }
  const left = removed.size ? all(s, 'sticker').filter((x) => removed.has((x.content as StickerContent).target ?? '')).length : 0;
  if (left) parts.push(`${countOf(left, 'sticker')} left on the removed lines and paragraphs, as removing them does (the memos stay in the memo box)`);
  return { changes: st.changes, summary: `Imported ${countOf(items.length, 'item')} into the story: ${parts.join(', ')}.`, dropped, ids };
}

const DATA: DataDeclaration = {
  exports: {
    shape: 'list',
    summary: 'Facts, then scenes in reading order, with their lines and body as plain text. Record ids or a selection of rows, lines or paragraphs export only those',
    fields: EXPORT_FIELDS,
  },
  imports: [
    {
      shape: 'list',
      summary: 'Each item becomes a fact row or a scene row with its lines, and a scene gets its body paragraphs, all as plain text. Items imported before from the same screen update those rows instead of adding new ones',
      fields: {
        title: { type: 'text', about: 'Title of the row' },
        kind: { type: 'text', values: ['fact', 'scene'], about: 'fact or scene. A scene if left out' },
        lines: { type: 'texts', about: 'Lines of the row in order, each as plain text' },
        body: { type: 'texts', about: 'Body paragraphs of a scene in order, each as plain text. A fact has no body, so it is dropped there' },
      },
      place: {
        append: { about: 'Facts at the end of the facts, scenes right after the last scene in reading order (in its group), as row.add does' },
        after: { about: 'After the row or group given in at, in order: facts after a fact, scenes after a scene or group (like after of row.add). Items of the other list go to the end of their list', at: 'required' },
        group: { about: 'Scenes at the end of the group given in at. Facts are not grouped, so they go to the end of the facts', at: 'required' },
      },
      example: { place: { mode: 'append' } },
    },
  ],
};

/** 화면 사이에 데이터를 넘기는 AI 지침(story.md 9절). */
const EXCHANGE_GUIDE =
  ' Moving data to and from other screens: export_data gives a list of rows, the facts in the order shown and then the scenes in reading order, with kind, title, time (as written), group (its title), lines and body (scenes), where marks become the names they show. Record ids or a selection of rows, lines or paragraphs export only those. import_data takes a list whose items have title, kind (fact or scene, a scene if left out), lines and body; give map for fields with other names. Place the items at the end (append), after the row or group given in at (after), or at the end of the group given in at (group); facts always go into the fact list. Time and group are not imported and the text stays plain, so add marks, times and metadata with operations afterwards if the person wants them. Importing again from the same screen updates those rows instead of adding new ones: a title, lines or body in the data replace theirs, and what the data leaves out stays.';

/** 본문의 AI 지침(novel.md 8절). 들이기 문장은 결과물을 건네는 코어 계약(033 4.1절)을 쓴다. */
const BODY_GUIDE =
  ' The lines of a scene settle what happens in that scene, and the body text is the prose of that scene. Both are settled. When you write the body text for the first time or rewrite a whole scene, make an output with begin_generation so the person can look at it. When you change one or two sentences in a scene that already has body text, change them with para.edit and the exact text you read, marks included. To change the same words across the body text, such as a renamed place, use body.edit once. Use para.update or line.update only to rewrite a whole paragraph or line. After an edit you do not need to read again, because the response shows the changed places. Keep the "Settled body" in the material as it is, unless the person asked you to rewrite that part. A full read shows only the start of the body text. If you need the body text, read again with the scene ids in scope. If you change the lines of a scene and the body text no longer matches them, ask the person whether to change the body text too. Sentences in the body text are not fact rows. To make something written in the body text a fact of the world, copy it to a fact row. Write the body text in the language the person writes in, which is the language of the facts and lines. Do not switch it to English.';
const ADOPT_GUIDE =
  ' When the person looks at an output and says to use it, adopt it with body.adopt. Do not adopt an output unless the person told you to put it in. An output is not settled until it is adopted. Changes the person has not confirmed yet appear as text under "다른 참여자의 변경" (Changes by other participants). Treat them as text the person settled, and continue from them. When you call body.adopt, attach the artifact to the apply_operation request, and put only the scenes to adopt in keys.';

/** 본문 결과물의 재료 글 맨 앞에 두는 문장. 재료의 머리말은 영어지만 본문은 사람의 언어로 쓴다(영어 번역 작업, 2026-11-25). */
const LANGUAGE_NOTE =
  'Write the body text in the language the person writes in, which is the language of the facts and lines below. Do not switch it to English because these notes are in English.';

/** 시각과 메타데이터의 AI 지침(novel.md 16.6절). */
const TIME_GUIDE =
  ' A fact can have a time in the story. Write the time with the calendar of its world line, from the largest unit. On the Earth calendar write "1999년 12월 31일". In another world use the era and units of its calendar, like "Imperial 65300년 3월". The markers 년 (year) and 일 (day) and the month names of the calendar are part of how a time is written, so keep them even when the person writes in another language. Times are saved as absolute time, so a fact stays the same when the calendar changes. Facts that have a time are listed in the order of events. Write which world a fact belongs to in the fact metadata worlds. Write which facts a scene covers, and through whose eyes it is seen, in the scene metadata facts and pov. Put in facts only the facts that actually happen in that scene. Do not put in background facts that a character only remembers or mentions. If you do, the time of the scene widens to cover that background. The time of a scene comes from those facts, so do not write it separately. Write a scene time only for a scene that covers no facts. When the person says "that happened after the war", change the time of the fact, not the order of the scenes. The world of the story decides the calendar. Unless the person says otherwise, write times with the default Earth calendar (the Gregorian calendar), and tell the person you used it. If the person wants a special calendar, make it with calendar.set (you may start from the Earth calendar and write only the fields to change), and tell the person what the calendar looks like. If there is only one world, do not make a world line. Make that calendar the default calendar of the work with calendar.setDefault. Make world lines when there are two or more worlds with different calendars or flows of time. When there are two or more versions of the same story, give each version a world line, and put facts used in both versions into both world lines. Write which version a scene belongs to in the scene meta.worlds. A scene without it follows the world lines of the facts it covers. Filtering by a world line leaves only the facts and scenes of that world line, which gives the reading order of each version.';

/** 장면 묶음의 AI 지침(novel.md 18.4절). */
const GROUP_GUIDE =
  ' Scenes are put into groups. Like folders, a group can hold other groups (chapters inside a part), and one scene is in only one group. The reading order is the order you get by opening the groups from the top, and scene numbers follow it. In the text you read, a group appears as a "Group (g1)" line, and what is inside it is indented. To group a few scenes, put them in the items of group.add. If you give no position, the group appears where the first of those scenes was. To move a scene to another group, give group to row.move. To move a group, give parent to group.move. Removing a group does not remove the scenes inside it. They move up one level. If the person did not ask for groups, show how you would group the scenes and ask before you make any group.';

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Story List',
  aiGuide:
    'Read this screen with read_concept only. It is all text, so there is no picture to read. A full read shows the lists and the start of each body. To read less, put ids in scope, one or a list that mixes kinds. A scene gives its lines, its full body text, the characters, places and relations in it, and only the facts connected to it in meta.facts (all facts if any scene read has none). A fact, line or paragraph gives itself and where it is. A character or place gives its relations and the list of scenes that mention it. A group gives the list of its scenes. ' +
    'The same ids can be link targets (core.link.add). Point a link that should last at a scene, because body.adopt with mode replace gives the paragraphs new ids and a link to an old paragraph then shows it as deleted. para.edit keeps the id. ' +
    "What the person says or corrects is settled. Write it in a fact or a scene. Even when the scope is unclear, do not put it off as a memo. Write it in the narrower place, then ask. A fact row applies to the whole story, and the lines of a scene apply only to that scene. Memos are in the memo box of the core (core.memo.add), and a sticker attaches a memo to a row on this screen. Ask the person before you attach a memo as a sticker or remove one. To move the text of a memo into a fact or a scene, send line.add and core.memo.remove in one request. Do not copy the person's words letter by letter. Write the meaning you understood. Make it clear which winter \"that winter\" is, and who \"he\" is. Then the person can look at the screen and check your understanding." + BODY_GUIDE + ADOPT_GUIDE + TIME_GUIDE + GROUP_GUIDE + EXCHANGE_GUIDE,
  markGuide:
    'In text, write characters and places like [Mina](n1). If the text in the brackets is the same as the name, it changes when the name changes. If it is different, like [she](n1), that text stays. Do not write the numbers of scenes and facts as text. Point to them by id, like [Scene 1](s1). The screen always shows the current number. For something made in the same request, give it a $name with "as" and point to it like [Uptown]($village). In memos and messages, point to a body paragraph like [paragraph](b3). Marks in lines and paragraphs point only to characters, places, facts and scenes.',
  operations: [
    { op: 'node.add', input: { name: 'name', kind: 'kind (a character or a place, any word)', note: 'short note' }, summary: 'Makes a node' },
    { op: 'node.update', input: { node: 'node id', name: 'name', kind: 'kind', note: 'note' }, summary: 'Changes the name, kind and note' },
    { op: 'node.remove', input: { node: 'node id' }, summary: 'Removes a node. Its marks in lines become plain text, and its relations are removed with it. Memos and stickers stay' },
    { op: 'relation.add', input: { a: 'node id', b: 'node id', name: 'name (any words)' }, summary: 'Makes a relation' },
    { op: 'relation.update', input: { relation: 'relation id', name: 'name' }, summary: 'Changes the name' },
    { op: 'relation.remove', input: { relation: 'relation id' }, summary: 'Removes it' },
    {
      op: 'row.add',
      input: {
        list: 'fact or scene',
        after: 'id of the row before it (for a scene, a scene or group id in the same group). null for the front, leave it out for the end. For a scene, leaving out both group and after puts it right after the last scene in reading order',
        group: 'Scenes only. The id of the group to put it in. null for the top level. Leave it out to use the place of after',
        title: 'title (optional)',
        lines: 'lines',
        time: 'Facts only. { text: the time in the story, world: world line id (leave it out for the first world line of the fact, null for the default calendar) }',
        meta: 'Metadata. For a fact { worlds: list of world line ids }. For a scene { facts: list of ids of the facts it covers, pov: node id of the point of view character, time: the time of a scene that covers no facts { text, world? }, worlds: list of ids of the world lines the scene belongs to (leave it out to follow the world lines of the facts it covers) }',
      },
      summary: 'Makes a fact row or a scene row',
      example: [
        { op: 'row.add', as: '$fact', input: { list: 'fact', after: 'f2', lines: ['In the winter [Mina](n1) was twelve, she lived in the upper village'], time: { text: '1999년 12월' } } },
        { op: 'row.add', input: { list: 'scene', lines: ['[Mina](n1) walks along a snowy road'], meta: { facts: ['$fact'], pov: 'n1' } } },
      ],
    },
    {
      op: 'row.move',
      input: {
        row: 'row id',
        after: 'id of the row before it (for a scene, a scene or group id in the group it moves to). null for the front',
        group: 'Scenes only. The id of the group to move it to, null for the top level. Leave it out to use the place of after. If after is also left out, it goes to the end of that group',
      },
      summary: 'Changes the order, or moves a scene to another group. A fact with a time is shown in the order of events, so its position does not change',
      example: { op: 'row.move', input: { row: 's7', group: 'g2', after: null } },
    },
    {
      op: 'row.update',
      input: { row: 'row id', title: 'title (empty text clears it)', time: 'Facts only. The time { text, world? }, null to remove it', meta: 'Metadata. Only the fields given change, and null removes that field' },
      summary: 'Changes the title, the time of a fact, and the metadata. Only what is given changes',
      example: [
        { op: 'row.update', input: { row: 'f3', time: { text: 'Imperial 65300년 3월', world: 'w1' }, meta: { worlds: ['w1', 'w2'] } } },
        { op: 'row.update', input: { row: 's2', meta: { facts: ['f3', 'f2'], pov: 'n1' } } },
      ],
    },
    { op: 'row.remove', input: { row: 'row id' }, summary: 'Removes a row and its lines. For a scene, its body paragraphs are removed too. Marks that point to it elsewhere become plain text' },
    {
      op: 'group.add',
      input: {
        title: 'group name',
        items: 'list of scene and group ids to put in (they go in this order, optional)',
        parent: 'id of the group this group goes into. null for the top level. Leave it out to use the place of after',
        after: 'id of the scene or group before it in the same place. null for the front. If both parent and after are left out, it goes where the first scene of items was, and with no items, to the end of the top level',
      },
      summary: 'Makes a group of scenes. If items are given, they are put into this group',
      example: [
        { op: 'group.add', as: '$part', input: { title: 'Part 1 Earth', items: [] } },
        { op: 'group.add', input: { title: 'Chapter 1 Awakening', parent: '$part', items: ['s1', 's2', 's3'] } },
      ],
    },
    { op: 'group.update', input: { group: 'group id', title: 'name' }, summary: 'Changes the name of a group' },
    {
      op: 'group.move',
      input: { group: 'group id', parent: 'id of the group to move it to, null for the top level. Leave it out to use the place of after', after: 'id of the scene or group before it in the same place. null for the front' },
      summary: 'Moves a group with everything inside it. A group cannot move into itself',
    },
    { op: 'group.remove', input: { group: 'group id' }, summary: 'Removes only the group. The scenes and groups inside are not removed and move up one level, to where the group was' },
    { op: 'line.add', input: { parent: 'row id or $name', after: 'id of the line before it. null for the front, leave it out for the end', text: 'text' }, summary: 'Adds a line' },
    { op: 'line.update', input: { line: 'line id', text: 'text' }, summary: 'Replaces the whole text of a line. To change part of it, use line.edit' },
    {
      op: 'line.edit',
      input: { line: 'line id', edits: 'List of { find, replace, all? }, as in para.edit. find is exact text of the line as read_concept shows it, marks included' },
      summary: 'Changes part of a line without sending the whole text. If a find does not match, nothing changes',
    },
    { op: 'line.remove', input: { line: 'line id' }, summary: 'Removes a line' },
    {
      op: 'para.add',
      input: { scene: 'scene id or $name', after: 'id of the paragraph before it. null for the front, leave it out for the end', text: 'text' },
      summary: 'Adds a paragraph to the body text of a scene',
      example: { op: 'para.add', input: { scene: 's2', after: 'b4', text: '[Jisu](n3) stood at the door for a long time.' } },
    },
    { op: 'para.update', input: { para: 'paragraph id', text: 'text' }, summary: 'Replaces the whole text of a paragraph. To change part of it, use para.edit' },
    {
      op: 'para.edit',
      input: {
        para: 'paragraph id',
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of the paragraph as read_concept shows it, marks like [Mina](n1) included. Without all, find must match one place; all: true changes every place. Edits apply in order`,
      },
      summary: 'Changes part of a paragraph without sending the whole text. If a find does not match, nothing changes. The response shows only the changed places, so you do not need to read again',
      example: { op: 'para.edit', input: { para: 'b4', edits: [{ find: 'for a long time', replace: 'for a moment' }] } },
    },
    {
      op: 'body.edit',
      input: {
        scenes: 'list of scene ids whose body text to change. Leave it out for every scene',
        edits: 'List of { find, replace, all? }, as in para.edit, searched in every paragraph of those scenes. Without all, find must match one place in all of them; all: true changes every place in every paragraph',
        skipMissing: 'true to skip an edit that matches no place. Without it, such an edit rejects the whole operation',
      },
      summary:
        'Changes the same text across the body text of many scenes in one operation, such as a renamed place. If any edit fails, nothing changes. The response shows the number of places and paragraphs and a few of them. For a character or place that has a node, rename the node with node.update first: its marks follow, and body.edit changes the rest',
      example: { op: 'body.edit', input: { edits: [{ find: 'Osaka', replace: 'Okinawa', all: true }] } },
    },
    { op: 'para.remove', input: { para: 'paragraph id' }, summary: 'Removes a paragraph' },
    { op: 'para.move', input: { para: 'paragraph id', after: 'id of the paragraph before it in the same scene. null for the front' }, summary: 'Changes the order inside the same scene. To move a paragraph to another scene, remove it and add it there' },
    {
      op: 'body.adopt',
      input: { mode: 'replace (replaces all current paragraphs with new ones that have new ids, the default) or append (adds after them)' },
      summary: 'Adopts the text of each scene in the output given with the request as the body paragraphs of that scene. Each line becomes a paragraph. Use it only when the person says to use that output',
      usesArtifact: true,
      example: { op: 'body.adopt', input: { mode: 'replace' } },
    },
    {
      op: 'sticker.add',
      input: { memo: 'id of a memo in the memo box, or $name', target: 'the row, line, paragraph or node to attach to (none for the work area)', position: '[x, y] (optional)' },
      summary: 'Attaches a memo from the memo box to the screen as a sticker. Ask the person first',
      example: [
        { op: 'core.memo.add', as: '$m', input: { text: 'We do not know yet why Jisu is late' } },
        { op: 'sticker.add', input: { memo: '$m', target: 's1' } },
      ],
    },
    { op: 'sticker.attach', input: { sticker: 'sticker id', target: 'target to attach to. None puts it on the work area', position: '[x, y] (optional)' }, summary: 'Attaches it to another target, or takes it off and puts it on the work area' },
    { op: 'sticker.move', input: { sticker: 'sticker id', position: '[x, y]' }, summary: 'Moves it within the same base' },
    { op: 'sticker.remove', input: { sticker: 'sticker id' }, summary: 'Removes a sticker. The memo stays in the memo box' },
    { op: 'world.add', input: { name: 'name', calendar: 'calendar id (earth or an id that starts with cal, leave it out for the default calendar)', note: 'note' }, summary: 'Makes a world line. Use it when there are two or more worlds with different calendars or flows of time, or two or more versions of the story. Facts and scenes belong to world lines through meta.worlds' },
    { op: 'world.update', input: { world: 'world line id', name: 'name', calendar: 'calendar id', note: 'note' }, summary: 'Changes a world line. Changing the calendar changes only the shown text' },
    { op: 'world.remove', input: { world: 'world line id' }, summary: 'Removes a world line. It is taken out of the world lines of facts, and the times written in it are shown with the default calendar' },
    {
      op: 'calendar.set',
      input: {
        calendar: 'id of the calendar to change (leave it out to make a new one)',
        data:
          'Calendar data. name: name, epoch: 0 o\'clock on the first day of year 1 of this calendar (absolute time as decimal text in nanoseconds, or text like { text: "2026년", calendar?: "earth" }), secondNs: nanoseconds in one second ("1000000000"), ' +
          'day: the units inside a day from the largest [{ name: "시", count: 24 }, { name: "분", count: 60 }, { name: "초", count: 60 }], months: [{ name: "1월", days: 30 }, ...], ' +
          'leap: [{ rule: "4,!100,400", month: 2, days: 1 }] or null (no leap years), eras: [{ name: "Imperial", start: same shape as epoch, direction: 1 }, { name: "Pre-Imperial", direction: -1 }] or null (no eras). ' +
          'With base: "earth", write only the fields to change from the Earth calendar. Fields you leave out then (leap years, eras, epoch) keep the Earth calendar values, so send null to remove them',
      },
      summary: 'Makes or changes a calendar. Wrong data is rejected. After making it, tell the person what the calendar looks like',
      example: {
        op: 'calendar.set',
        input: { data: { base: 'earth', name: 'Imperial', epoch: { text: '2026년' }, eras: [{ name: 'Imperial', start: { text: '2026년' }, direction: 1 }, { name: 'Pre-Imperial', direction: -1 }] } },
      },
    },
    { op: 'calendar.remove', input: { calendar: 'calendar id' }, summary: 'Removes a calendar. It is rejected if a world line uses it or it is the default calendar' },
    { op: 'calendar.setDefault', input: { calendar: 'calendar id (earth or a calendar id)' }, summary: 'Sets the default calendar of the work, which facts without a world line use' },
  ],
  data: DATA,
};

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
    try {
      const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
      return handler(state, op.input ?? {}, id, ctx);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
  },
  validate,
  project(state, scope, mine) {
    try {
      return project(state, scope, mine);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
  },
  extractRefs: refsOf,
  prepareGeneration(state, scope, medium) {
    try {
      return prepareGeneration(state, scope, medium);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
  },
  interpretSelection,
  describeSelection,
  exportData(state, req) {
    try {
      return exportData(state, req);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
  },
  importData(state, input, ctx) {
    try {
      return importData(state, input, ctx);
    } catch (e) {
      if (e instanceof Reject) return { error: e.code, summary: e.message };
      throw e;
    }
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'node') return { found: true, label: (r.content as NodeContent).name };
    if (r.type === 'row') return { found: true, label: rowLabel(state, r.id) ?? r.id };
    if (r.type === 'para') return { found: true, label: paraLabel(state, r.id) };
    if (r.type === 'world') return { found: true, label: `world line ${(r.content as WorldContent).name}` };
    if (r.type === 'calendar') return { found: true, label: `calendar ${(r.content as CalendarContent).data.name}` };
    if (r.type === 'settings') return { found: true, label: 'plugin settings' };
    if (r.type === 'group') return { found: true, label: groupName(state, r.id) };
    return { found: true, label: `line ${r.id}` };
  },
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
