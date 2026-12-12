// 작업 트리의 논리(docs/ko/plugins/task-tree.md 9절). QuickJS 안에서 돌아가는 순수 함수들이다.
// 사람이 잡은 윤곽(뿌리)을 AI 가 가지로 펼치고, 사람의 판단이 필요한 곳에만 질문을 붙인다.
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
import { isCoreId, type Change, type ContentRef, type PendingChange, type RecordValue, type Scope } from '@aic/protocol';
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
  type SequenceDraw,
  type SequenceWorld,
} from '@aic/plugin-sdk/sequence';
import { TP_SIZE, taskPictureParts, type PictureTask } from './picture.js';

const PACKAGE_ID = 'aic.plan';
const VERSION = '0.4.0';
const OUTPUT_MEDIA_TYPE = 'image/svg+xml; charset=utf-8';
const MAX_NAME = 80;
const MAX_SEQUENCES = 30;
const MAX_RECORDINGS = 20;
/** 녹화 하나에 담는 사건의 수(마인드맵과 같다). */
const MAX_RECORDING_EVENTS = 2000;
const MIN_SIDE = 160;
const MAX_SIDE = 3840;

export type Status = 'todo' | 'doing' | 'done';
export type Check = 'unchecked' | 'meets' | 'partial' | 'differs';

export interface TaskContent {
  parent: string | null;
  order: string;
  title: string;
  aim: string;
  conditions: string;
  method: string;
  status: Status;
}
export interface Answer {
  choice: string | null;
  text: string;
  delegated: boolean;
}
export interface QuestionContent {
  task: string;
  order: string;
  text: string;
  why: string;
  impact: string;
  recommend: string | null;
  blocks: string[];
  answer: Answer | null;
  reopened: string;
}
export interface OptionContent {
  question: string;
  order: string;
  title: string;
  detail: string;
}
export interface DepContent {
  from: string;
  to: string;
  note: string;
}
export interface ResultContent {
  task: string;
  order: string;
  text: string;
  artifact: string | null;
  check: Check;
  note: string;
}
export interface LinkContent {
  task: string;
  record: string;
  label: string;
  note: string;
}
/**
 * 재생 순서(032 39절, @aic/plugin-sdk/sequence). 가지를 펴고 접고 보는 곳을 옮기는 일을 정해 둔 차례대로 하는 움직이는 그림 하나다.
 * play 는 검사를 거쳐 빠진 칸을 채운 모양이다. width 와 height 는 움직이는 SVG 의 크기(픽셀)다. 단계의 id 는 가지 id 다.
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

const STATUS: Record<Status, string> = { todo: 'to do', doing: 'in progress', done: 'done' };
const CHECK: Record<Check, string> = { unchecked: 'not checked', meets: 'meets', partial: 'partly', differs: 'differs' };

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
const keyOf = (r: RecordValue) => sortKey((r.content as { order: string }).order, r.id);
const byKey = (a: RecordValue, b: RecordValue): number => (keyOf(a) < keyOf(b) ? -1 : 1);
const byIdNumber = (a: RecordValue, b: RecordValue) => {
  const na = Number(a.id.replace(/\D/g, ''));
  const nb = Number(b.id.replace(/\D/g, ''));
  return na - nb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
const task = (s: S, id: string) => s.records[id]?.content as TaskContent;
const question = (s: S, id: string) => s.records[id]?.content as QuestionContent;

function rootOf(s: S): RecordValue | undefined {
  return all(s, 'task').filter((r) => (r.content as TaskContent).parent === null).sort(byIdNumber)[0];
}
/**
 * 들이기의 상태(stepper)에 붙이는 표(트리의 KIDS 와 같다). 부모마다 아이 가지를 childrenOf 의 차례(keyOf)로 든 목록이고, stepper 가 가지를 바꿀
 * 때마다 고친다. 가지를 더할 때마다 모든 record 를 훑으면, 가지가 1000 개인 계획의 목표 아래에 1000 항목을 들이는 데 실행기의 시간 한도(2초)를
 * 넘었다. 상태를 바꾸는 곳은 stepper 하나다. 표가 없는 상태(코어가 넘긴 것)에서는 이전처럼 훑는다.
 */
interface Kids {
  list: RecordValue[];
  keys: string[];
}
const KIDS = new WeakMap<S, Map<string | null, Kids>>();
/** KIDS 에 가지를 넣거나(1) 뺀다(-1). 키에 id 가 들어 있어 같은 키는 없으므로 정렬한 차례와 같다. */
function kidsPut(kids: Map<string | null, Kids>, r: RecordValue, sign: 1 | -1): void {
  const c = r.content as TaskContent;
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
function childrenOf(s: S, parent: string): RecordValue[] {
  const kids = KIDS.get(s);
  if (kids) return kids.get(parent)?.list.slice() ?? [];
  // byKey 와 같은 차례다. 정렬 키는 가지마다 한 번만 만들고, 이미 차례대로면 정렬하지 않는다(트리와 같다)
  const keyed = all(s, 'task')
    .filter((r) => (r.content as TaskContent).parent === parent)
    .map((r) => [keyOf(r), r] as const);
  if (keyed.some((x, i) => i > 0 && keyed[i - 1][0] > x[0])) keyed.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return keyed.map((x) => x[1]);
}
function questionsOf(s: S, taskId: string): RecordValue[] {
  return all(s, 'question').filter((r) => (r.content as QuestionContent).task === taskId).sort(byKey);
}
function optionsOf(s: S, q: string): RecordValue[] {
  return all(s, 'option').filter((r) => (r.content as OptionContent).question === q).sort(byKey);
}
function resultsOf(s: S, taskId: string): RecordValue[] {
  return all(s, 'result').filter((r) => (r.content as ResultContent).task === taskId).sort(byKey);
}
function linksOf(s: S, taskId: string): RecordValue[] {
  return all(s, 'link').filter((r) => (r.content as LinkContent).task === taskId).sort(byIdNumber);
}
function depsFrom(s: S, taskId: string): RecordValue[] {
  return all(s, 'dep').filter((r) => (r.content as DepContent).from === taskId).sort(byIdNumber);
}
function depsTo(s: S, taskId: string): RecordValue[] {
  return all(s, 'dep').filter((r) => (r.content as DepContent).to === taskId).sort(byIdNumber);
}

/** 자기와 그 아래 가지 전부. 순서는 트리를 위에서 아래로 읽는 차례다. */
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

/** 뿌리부터 바로 위 가지까지. 순환이 있으면 거기서 멈춘다. */
function ancestors(s: S, id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  let p = task(s, id)?.parent ?? null;
  while (p !== null && s.records[p]?.type === 'task' && !seen.has(p)) {
    out.unshift(p);
    seen.add(p);
    p = task(s, p).parent;
  }
  return out;
}

/** 답이 없는 질문인가. "AI 가 정해도 됨" 으로 맡겼는데 아직 고르지 않은 것은 따로 본다. */
const isOpen = (q: QuestionContent) => q.answer === null;
const isDelegatedPending = (q: QuestionContent) => q.answer !== null && q.answer.delegated && q.answer.choice === null && q.answer.text === '';

/** 가지가 무엇을 기다리는가. 열린 질문이 기다리게 하면 'person', 맡긴 질문만 있으면 'ai'. */
function waitingOf(s: S, taskId: string): { person: string[]; ai: string[] } {
  const person: string[] = [];
  const ai: string[] = [];
  for (const r of all(s, 'question').sort(byIdNumber)) {
    const q = r.content as QuestionContent;
    if (!q.blocks.includes(taskId)) continue;
    if (isOpen(q)) person.push(r.id);
    else if (isDelegatedPending(q)) ai.push(r.id);
  }
  return { person, ai };
}

function need(s: S, id: unknown, type: string, what: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `${what} id is required`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `${what} ${id} not found`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} is not a ${what}`);
  return r;
}

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다.
function guardTemp(text: string, ctx: CallContext) {
  if (ctx.tempNames.includes(text)) throw new Reject('INVALID_INPUT', `"${text}" is the same as a temporary name in this request, so it cannot be used as text`);
}

function textInput(input: Record<string, unknown>, key: string, ctx: CallContext, what: string): string {
  const v = input[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Reject('INVALID_INPUT', `${what} (${key}) is empty`);
  guardTemp(v.trim(), ctx);
  return v.trim();
}

/** 준 칸만. 빈 글은 그 칸을 비운다. */
function optText(input: Record<string, unknown>, key: string, ctx: CallContext): string | undefined {
  const v = input[key];
  if (v === undefined || v === null) return v === null ? '' : undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${key} must be text`);
  guardTemp(v.trim(), ctx);
  return v.trim();
}

function statusInput(v: unknown): Status | undefined {
  if (v === undefined || v === null) return undefined;
  if (v !== 'todo' && v !== 'doing' && v !== 'done') throw new Reject('INVALID_INPUT', 'status must be one of todo, doing, done');
  return v;
}

function checkInput(v: unknown): Check | undefined {
  if (v === undefined || v === null) return undefined;
  if (v !== 'unchecked' && v !== 'meets' && v !== 'partial' && v !== 'differs') throw new Reject('INVALID_INPUT', 'check must be one of unchecked, meets, partial, differs');
  return v;
}

function afterInput(input: Record<string, unknown>): string | null | undefined {
  const v = input.after;
  if (v === undefined || v === null) return v as null | undefined;
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', 'after must be the id of the sibling before');
  return v;
}

/** 형제 사이에 들 순서 값. afterId 가 undefined 면 맨 뒤, null 이면 맨 앞이다(스토리의 newOrder 와 같다). */
function newOrder(sibs: RecordValue[], afterId: string | null | undefined, self?: string): string {
  const list = sibs.filter((r) => r.id !== self);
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
const label = (s: S, id: string) => `(${id}) ${task(s, id)?.title ?? ''}`.trim();
const CLIP = 40;
/** "1 option", "2 options". */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const clip = (t: string) => (t.length > CLIP ? `${t.slice(0, CLIP)}...` : t);

/**
 * 고친 글의 요약에 넣을 바뀐 곳과 그 둘레(스토리의 문단 요약과 같은 방법). 앞부분만 자르면 끝에 덧붙인 조건이
 * 바뀐 기록과 read_changes 에 보이지 않는다(9.8절 시험 한 바퀴). 글자는 코드 포인트로 다룬다.
 */
const AROUND = 12;
const SPAN = 60;
function changedPart(before: string, after: string): string {
  const a = Array.from(before);
  const b = Array.from(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q += 1;
  const from = Math.max(0, p - AROUND);
  const to = Math.min(b.length, b.length - q + AROUND);
  const mid = b.slice(from, to);
  const cut = mid.length > SPAN;
  return `${from > 0 ? '...' : ''}${(cut ? mid.slice(0, SPAN) : mid).join('')}${cut || to < b.length ? '...' : ''}`;
}
const fieldChange = (name: string, before: string, after: string) => (after === '' ? `${name} cleared` : `${name} "${before === '' ? clip(after) : changedPart(before, after)}"`);

/** 부모 없이 뿌리를 만들 수 있는가. 뿌리는 인스턴스마다 하나다(9.1절 1번). */
function parentInput(s: S, v: unknown): string | null {
  if (v === undefined || v === null) {
    const root = rootOf(s);
    if (root) throw new Reject('INVALID_INPUT', `There is only one root. The root ${label(s, root.id)} already exists, so give a branch id as parent`);
    return null;
  }
  return need(s, v, 'task', 'parent branch').id;
}

/** 의존의 두 끝이 서로 조상과 자손인가. */
function related(s: S, a: string, b: string): boolean {
  return ancestors(s, a).includes(b) || ancestors(s, b).includes(a);
}

/** to 에서 의존을 따라가 from 에 닿는가(from 이 to 를 기다리게 하면 순환이 되는가). */
function depReaches(s: S, start: string, goal: string, extra?: DepContent): boolean {
  const edges = all(s, 'dep').map((r) => r.content as DepContent);
  if (extra) edges.push(extra);
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const x = stack.pop()!;
    if (x === goal) return true;
    if (seen.has(x)) continue;
    seen.add(x);
    for (const e of edges) if (e.from === x) stack.push(e.to);
  }
  return false;
}

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

/** 가지를 지울 때 함께 지우고 고치는 것(9.2절). */
function removeTasks(s: S, ids: string[]): { changes: Change[]; counts: string } {
  const gone = new Set(ids);
  const changes: Change[] = ids.map((id) => ({ id, type: 'task', after: null }));
  const qs = all(s, 'question').filter((r) => gone.has((r.content as QuestionContent).task));
  const qGone = new Set(qs.map((r) => r.id));
  const opts = all(s, 'option').filter((r) => qGone.has((r.content as OptionContent).question));
  const results = all(s, 'result').filter((r) => gone.has((r.content as ResultContent).task));
  const links = all(s, 'link').filter((r) => gone.has((r.content as LinkContent).task));
  const deps = all(s, 'dep').filter((r) => gone.has((r.content as DepContent).from) || gone.has((r.content as DepContent).to));
  for (const r of [...qs, ...opts, ...results, ...links, ...deps]) changes.push({ id: r.id, type: r.type, after: null });
  // 남는 질문이 지운 가지를 기다리게 했으면 그 가지만 뺀다
  for (const r of all(s, 'question')) {
    if (qGone.has(r.id)) continue;
    const q = r.content as QuestionContent;
    if (q.blocks.some((b) => gone.has(b))) changes.push({ id: r.id, type: 'question', after: { ...q, blocks: q.blocks.filter((b) => !gone.has(b)) } });
  }
  const parts = [
    ids.length > 1 ? `${count(ids.length - 1, 'branch', 'branches')} below` : '',
    qs.length ? count(qs.length, 'question', 'questions') : '',
    results.length ? count(results.length, 'result', 'results') : '',
    links.length ? count(links.length, 'link to another screen', 'links to other screens') : '',
    deps.length ? count(deps.length, 'dependency', 'dependencies') : '',
  ].filter(Boolean);
  return { changes, counts: parts.length ? `, also removed: ${parts.join(', ')}` : '' };
}

function answerText(s: S, q: QuestionContent): string {
  const a = q.answer;
  if (a === null) return 'no answer';
  const choice = a.choice ? `(${a.choice}) ${(s.records[a.choice]?.content as OptionContent | undefined)?.title ?? ''}`.trim() : '';
  // 플러그인이 문장 부호를 더해 글을 잇지 않는다. 대안 이름과 덧붙인 말은 따옴표로 나눈다(9.4절)
  const body = [choice, a.text ? `"${a.text}"` : ''].filter(Boolean).join(', ');
  if (a.delegated) return body ? `AI decided, the person left it to AI: ${body}` : 'left to AI, AI to decide';
  return `answer: ${body}`;
}

/** 의존을 사람이 읽는 꼴로. 조사를 붙이지 않고, 가지가 없으면 id 만 적는다(9.6절). */
function depText(s: S, d: DepContent): string {
  const name = (id: string) => (s.records[id]?.type === 'task' ? label(s, id) : `(${id})`);
  return `first ${name(d.to)}, then ${name(d.from)}`;
}

// --- 재생 순서와 녹화(032 39절). 그림은 화면과 같은 들여 쓴 윤곽이고, picture.js 가 공통 모듈에 줄 world 와 draw 를 만든다 ---

const seqOf = (r: RecordValue) => r.content as SequenceContent;
const recOf = (r: RecordValue) => r.content as RecordingContent;
/** 그림에 넣을 가지. 형제의 차례대로이고 asks 는 그 가지에 붙은 질문 중 답을 기다리는 것의 수다. 화면도 자기 데이터로 같은 목록을 만든다. */
function pictureTasks(s: S): PictureTask[] {
  return all(s, 'task').sort(byKey).map((r) => {
    const c = r.content as TaskContent;
    const asks = questionsOf(s, r.id).filter((q) => (q.content as QuestionContent).answer === null).length;
    return { id: r.id, parent: c.parent, title: c.title, status: c.status, asks };
  });
}
/** 지금 계획으로 만든 재생 순서의 world 와 draw. */
const partsOf = (s: S, size?: { width: number; height: number }) => taskPictureParts(pictureTasks(s), size);
const secs = (v: number) => `${Math.round(v * 100) / 100} s`;
const branchName = (s: S, id: string) => (s.records[id]?.type === 'task' ? label(s, id) : `(${id}) no such branch`);
function targetText(s: S, t: CheckedViewTarget | undefined): string {
  if (t === undefined || t === 'all') return 'all';
  if ('box' in t) return `box x ${t.box.x}, y ${t.box.y}, w ${t.box.w}, h ${t.box.h}`;
  return `${t.with === 'node' ? 'node' : 'branch'} ${branchName(s, t.node)}`;
}
const foldedText = (s: S, ids: string[]) => (ids.length ? ids.map((id) => branchName(s, id)).join(', ') : 'nothing');
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();

function nameInput(input: Record<string, unknown>, ctx: CallContext, fallback: string): string {
  const v = input.name;
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'string' || oneLine(v) === '') throw new Reject('INVALID_INPUT', 'The name is empty. Give a short name or leave name out');
  const t = oneLine(v);
  guardTemp(t, ctx);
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
  return `${count(c.play.steps.length, 'step', 'steps')}, ${secs(tl.seconds)}${c.play.loop ? `, repeats after ${secs(c.play.hold)}` : ', plays once'}${skipped.length ? `. Skipped because the branch does not exist: ${skipped.join(', ')}` : ''}`;
}
function recordingInput(input: Record<string, unknown>): RecordingContent['recording'] {
  if (!Array.isArray(input.events)) throw new Reject('INVALID_INPUT', 'A recording needs events, the list the screen wrote');
  if (input.events.length === 0) throw new Reject('INVALID_INPUT', 'The recording is empty. Nothing was expanded, collapsed or focused');
  if (input.events.length > MAX_RECORDING_EVENTS) throw new Reject('INVALID_INPUT', `The recording has ${input.events.length} events; the limit is ${MAX_RECORDING_EVENTS}`);
  const made = sequenceFromRecording({ start: input.start ?? {}, events: input.events });
  if (!made.ok) throw new Reject('INVALID_INPUT', made.error);
  const events = (input.events as Recording['events']).map((e) => (e.do === 'view' ? { at: e.at, do: e.do, box: { x: e.box.x, y: e.box.y, w: e.box.w, h: e.box.h } } : { at: e.at, do: e.do, node: e.node }));
  return { start: made.sequence.start, events };
}

const OPERATIONS: Record<string, Handler> = {
  'task.add': (s, input, id, ctx) => {
    const parent = parentInput(s, input.parent);
    const after = afterInput(input);
    const title = textInput(input, 'title', ctx, 'name');
    const content: TaskContent = {
      parent,
      order: parent === null ? orderBetween() : newOrder(childrenOf(s, parent), after),
      title,
      aim: optText(input, 'aim', ctx) ?? '',
      conditions: optText(input, 'conditions', ctx) ?? '',
      method: optText(input, 'method', ctx) ?? '',
      status: statusInput(input.status) ?? 'todo',
    };
    return {
      changes: [{ id: id(0), type: 'task', prefix: 't', after: content, refs: posRefs(after) }],
      summary: parent === null ? `Goal created: ${title}` : `Branch added (under ${parent}): ${title}`,
    };
  },
  'task.update': (s, input, _id, ctx) => {
    const r = need(s, input.task, 'task', 'branch');
    const c = r.content as TaskContent;
    const title = input.title === undefined ? c.title : textInput(input, 'title', ctx, 'name');
    const next: TaskContent = {
      ...c,
      title,
      aim: optText(input, 'aim', ctx) ?? c.aim,
      conditions: optText(input, 'conditions', ctx) ?? c.conditions,
      method: optText(input, 'method', ctx) ?? c.method,
      status: statusInput(input.status) ?? c.status,
    };
    const what: string[] = [];
    if (next.title !== c.title) what.push(`name from "${c.title}" to "${next.title}"`);
    if (next.status !== c.status) what.push(`status ${STATUS[next.status]} (was ${STATUS[c.status]})`);
    if (next.aim !== c.aim) what.push(fieldChange('aim', c.aim, next.aim));
    if (next.conditions !== c.conditions) what.push(fieldChange('conditions', c.conditions, next.conditions));
    if (next.method !== c.method) what.push(fieldChange('method', c.method, next.method));
    return { changes: [{ id: r.id, type: 'task', after: next }], summary: `Branch ${r.id} (${next.title}): ${what.length ? what.join(', ') : 'nothing changed'}` };
  },
  'task.move': (s, input) => {
    const r = need(s, input.task, 'task', 'branch');
    const c = r.content as TaskContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The root cannot be moved');
    const parent = need(s, input.parent, 'task', 'new parent branch').id;
    if (subtree(s, r.id).includes(parent)) throw new Reject('INVALID_INPUT', `${parent} is ${r.id} itself or a branch below it, so ${r.id} cannot move under it`);
    const after = afterInput(input);
    const next: TaskContent = { ...c, parent, order: newOrder(childrenOf(s, parent), after, r.id) };
    // 옮겨서 의존의 두 끝이 조상과 자손이 되면 validate 가 거절한다
    const where = parent === c.parent ? 'within the same parent' : `under ${label(s, parent)}`;
    return {
      changes: [{ id: r.id, type: 'task', after: next, refs: posRefs(after), moved: true }],
      summary: `Moved (${r.id} ${c.title}): ${where}${after ? `, after ${after}` : after === null ? ', to the front' : ''}`,
    };
  },
  'task.remove': (s, input) => {
    const r = need(s, input.task, 'task', 'branch');
    const c = r.content as TaskContent;
    if (c.parent === null) throw new Reject('INVALID_INPUT', 'The root cannot be removed. If the goal changed, edit it with task.update');
    const { changes, counts } = removeTasks(s, subtree(s, r.id));
    return { changes, summary: `Branch removed (${r.id}): ${c.title}${counts}` };
  },
  'dep.add': (s, input, id, ctx) => {
    const from = need(s, input.from, 'task', 'waiting branch').id;
    const to = need(s, input.to, 'task', 'branch needed first').id;
    if (from === to) throw new Reject('INVALID_INPUT', 'A branch cannot wait for itself');
    if (related(s, from, to)) throw new Reject('INVALID_INPUT', `${from} and ${to} are ancestor and descendant. They are already nested, so no dependency is added`);
    if (all(s, 'dep').some((r) => (r.content as DepContent).from === from && (r.content as DepContent).to === to)) {
      throw new Reject('INVALID_INPUT', `${from} already waits for ${to}`);
    }
    if (depReaches(s, to, from)) throw new Reject('INVALID_INPUT', `${to} already waits for ${from} through dependencies, so this would make a cycle`);
    const note = optText(input, 'note', ctx) ?? '';
    return {
      changes: [{ id: id(0), type: 'dep', prefix: 'dp', after: { from, to, note } satisfies DepContent }],
      summary: `Dependency added: ${depText(s, { from, to, note })}`,
    };
  },
  'dep.remove': (s, input) => {
    const r = need(s, input.dep, 'dep', 'dependency');
    const c = r.content as DepContent;
    return { changes: [{ id: r.id, type: 'dep', after: null }], summary: `Dependency removed (${r.id}): ${depText(s, c)}` };
  },
  // 설명만 고친다. 양 끝이 바뀌면 다른 의존이므로 dep.remove 와 dep.add 로 한다(9.3절)
  'dep.update': (s, input, _id, ctx) => {
    const r = need(s, input.dep, 'dep', 'dependency');
    const c = r.content as DepContent;
    if (input.from !== undefined || input.to !== undefined) throw new Reject('INVALID_INPUT', 'The two ends of a dependency cannot be changed. For a different dependency, use dep.remove and dep.add');
    const note = optText(input, 'note', ctx);
    if (note === undefined) throw new Reject('INVALID_INPUT', 'note is required. Give empty text to clear it');
    return { changes: [{ id: r.id, type: 'dep', after: { ...c, note } satisfies DepContent }], summary: `Dependency note edited (${r.id}): ${depText(s, c)}, note "${clip(note)}"` };
  },
  'question.add': (s, input, id, ctx) => {
    const t = need(s, input.task, 'task', 'branch').id;
    const text = textInput(input, 'text', ctx, 'question text');
    const raw = input.options === undefined || input.options === null ? [] : input.options;
    if (!Array.isArray(raw)) throw new Reject('INVALID_INPUT', 'options must be a list of [{ title, detail }]');
    const opts = raw.map((o, i) => {
      if (typeof o === 'string') return { title: textInput({ t: o }, 't', ctx, `option ${i + 1}`), detail: '' };
      if (typeof o !== 'object' || o === null) throw new Reject('INVALID_INPUT', `option ${i + 1} must be { title, detail }`);
      const oo = o as Record<string, unknown>;
      return { title: textInput(oo, 'title', ctx, `name of option ${i + 1}`), detail: optText(oo, 'detail', ctx) ?? '' };
    });
    let recommend: string | null = null;
    if (input.recommend !== undefined && input.recommend !== null) {
      const k = input.recommend;
      if (typeof k === 'string') throw new Reject('INVALID_INPUT', 'Options have no ids yet in question.add. Give recommend as a position in options (from 0)');
      if (opts.length === 0) throw new Reject('INVALID_INPUT', 'A question without options takes no recommend');
      if (typeof k !== 'number' || !Number.isInteger(k) || k < 0 || k >= opts.length) throw new Reject('INVALID_INPUT', `recommend is a position in options (0 to ${opts.length - 1})`);
      recommend = id(k + 1);
    }
    const blocks = blocksInput(s, input.blocks) ?? [t];
    const qid = id(0);
    const content: QuestionContent = {
      task: t,
      order: newOrder(questionsOf(s, t), undefined),
      text,
      why: optText(input, 'why', ctx) ?? '',
      impact: optText(input, 'impact', ctx) ?? '',
      recommend,
      blocks,
      answer: null,
      reopened: '',
    };
    const changes: Change[] = [{ id: qid, type: 'question', prefix: 'q', after: content }];
    let prev: string | undefined;
    opts.forEach((o, i) => {
      const order = orderBetween(prev === undefined ? undefined : boundAfterOrder(prev), undefined);
      prev = order;
      changes.push({ id: id(i + 1), type: 'option', prefix: 'o', after: { question: qid, order, title: o.title, detail: o.detail } satisfies OptionContent });
    });
    return { changes, summary: `Question added (${t}): ${text}${opts.length ? `, ${count(opts.length, 'option', 'options')}` : ''}` };
  },
  'question.update': (s, input, _id, ctx) => {
    const r = need(s, input.question, 'question', 'question');
    const c = r.content as QuestionContent;
    let recommend = c.recommend;
    if (input.recommend !== undefined) {
      recommend = input.recommend === null ? null : recommendOf(s, r.id, input.recommend);
    }
    const next: QuestionContent = {
      ...c,
      text: input.text === undefined ? c.text : textInput(input, 'text', ctx, 'question text'),
      why: optText(input, 'why', ctx) ?? c.why,
      impact: optText(input, 'impact', ctx) ?? c.impact,
      recommend,
      blocks: blocksInput(s, input.blocks) ?? c.blocks,
    };
    return { changes: [{ id: r.id, type: 'question', after: next }], summary: `Question edited (${r.id}): ${clip(next.text)}` };
  },
  'question.answer': (s, input, _id, ctx) => {
    const r = need(s, input.question, 'question', 'question');
    const c = r.content as QuestionContent;
    const choice = input.choice === undefined || input.choice === null ? null : optionOf(s, r.id, input.choice, 'chosen option').id;
    const text = optText(input, 'text', ctx) ?? '';
    if (input.delegated !== undefined && typeof input.delegated !== 'boolean') throw new Reject('INVALID_INPUT', 'delegated must be true or false');
    // 맡긴 질문에 AI 가 고른 것을 적을 때는 맡긴 표시를 그대로 둔다
    const delegated = input.delegated === undefined ? Boolean(c.answer?.delegated) : (input.delegated as boolean);
    if (choice === null && text === '' && !delegated) throw new Reject('INVALID_INPUT', 'At least one of choice, text, delegated is required');
    const answer: Answer = { choice, text, delegated };
    const next: QuestionContent = { ...c, answer };
    // 사람이 맡긴 질문에 AI 가 고르면 사람의 답을 바꾼 것이 아니다(9.10절 1번)
    const wasPending = c.answer !== null && isDelegatedPending(c);
    if (wasPending && (choice !== null || text !== '')) {
      const picked = [choice ? `chose (${choice}) ${(s.records[choice]?.content as OptionContent).title}` : '', text ? `"${text}"` : ''].filter(Boolean).join(', ');
      return { changes: [{ id: r.id, type: 'question', after: next }], summary: `AI decided a question left to it: (${r.id}) ${clip(c.text)} ${picked}` };
    }
    const verb = c.answer === null ? 'Answered' : 'Answer changed';
    return { changes: [{ id: r.id, type: 'question', after: next }], summary: `${verb} (${r.id} ${clip(c.text)}): ${answerText(s, next)}` };
  },
  'question.reopen': (s, input, _id, ctx) => {
    const r = need(s, input.question, 'question', 'question');
    const c = r.content as QuestionContent;
    if (c.answer === null) throw new Reject('INVALID_INPUT', `${r.id} has no answer yet`);
    const reason = textInput(input, 'reason', ctx, 'what changed');
    return {
      changes: [{ id: r.id, type: 'question', after: { ...c, answer: null, reopened: reason } satisfies QuestionContent }],
      summary: `Asked again (${r.id} ${clip(c.text)}): ${reason}. Old ${answerText(s, c)}`,
    };
  },
  'question.remove': (s, input) => {
    const r = need(s, input.question, 'question', 'question');
    const opts = optionsOf(s, r.id);
    return {
      changes: [{ id: r.id, type: 'question', after: null }, ...opts.map((o) => ({ id: o.id, type: 'option', after: null }))],
      summary: `Question removed (${r.id}): ${clip((r.content as QuestionContent).text)}${opts.length ? `, ${count(opts.length, 'option', 'options')}` : ''}`,
    };
  },
  'option.add': (s, input, id, ctx) => {
    const q = need(s, input.question, 'question', 'question');
    const after = afterInput(input);
    const title = textInput(input, 'title', ctx, 'option name');
    return {
      changes: [{
        id: id(0), type: 'option', prefix: 'o', refs: posRefs(after),
        after: { question: q.id, order: newOrder(optionsOf(s, q.id), after), title, detail: optText(input, 'detail', ctx) ?? '' } satisfies OptionContent,
      }],
      summary: `Option added (${q.id}): ${title}`,
    };
  },
  'option.update': (s, input, _id, ctx) => {
    const r = need(s, input.option, 'option', 'option');
    const c = r.content as OptionContent;
    const next: OptionContent = { ...c, title: input.title === undefined ? c.title : textInput(input, 'title', ctx, 'option name'), detail: optText(input, 'detail', ctx) ?? c.detail };
    return { changes: [{ id: r.id, type: 'option', after: next }], summary: `Option edited (${r.id}): ${next.title}` };
  },
  'option.remove': (s, input) => {
    const r = need(s, input.option, 'option', 'option');
    const c = r.content as OptionContent;
    const q = question(s, c.question);
    if (q.answer?.choice === r.id) throw new Reject('INVALID_STATE', `${r.id} is the chosen answer to ${c.question}. Ask again with question.reopen first`);
    const changes: Change[] = [{ id: r.id, type: 'option', after: null }];
    if (q.recommend === r.id) changes.push({ id: c.question, type: 'question', after: { ...q, recommend: null } });
    return { changes, summary: `Option removed (${r.id}): ${c.title}` };
  },
  'result.add': (s, input, id, ctx) => {
    const t = need(s, input.task, 'task', 'branch').id;
    const text = textInput(input, 'text', ctx, 'result');
    const artifact = optText(input, 'artifact', ctx) || null;
    const check = checkInput(input.check) ?? 'unchecked';
    return {
      changes: [{
        id: id(0), type: 'result', prefix: 'rs',
        after: { task: t, order: newOrder(resultsOf(s, t), undefined), text, artifact, check, note: optText(input, 'note', ctx) ?? '' } satisfies ResultContent,
      }],
      summary: `Result added (${t}) [${CHECK[check]}]: "${clip(text)}"`,
    };
  },
  'result.update': (s, input, _id, ctx) => {
    const r = need(s, input.result, 'result', 'result');
    const c = r.content as ResultContent;
    const artifact = input.artifact === undefined ? c.artifact : optText(input, 'artifact', ctx) || null;
    const next: ResultContent = {
      ...c,
      text: input.text === undefined ? c.text : textInput(input, 'text', ctx, 'result'),
      artifact,
      check: checkInput(input.check) ?? c.check,
      note: optText(input, 'note', ctx) ?? c.note,
    };
    return { changes: [{ id: r.id, type: 'result', after: next }], summary: `Result edited (${r.id}) [${CHECK[next.check]}]: "${clip(next.text)}"${next.note ? `, note "${clip(next.note)}"` : ''}` };
  },
  'result.remove': (s, input) => {
    const r = need(s, input.result, 'result', 'result');
    return { changes: [{ id: r.id, type: 'result', after: null }], summary: `Result removed (${r.id}): ${clip((r.content as ResultContent).text)}` };
  },
  'link.add': (s, input, id, ctx) => {
    const t = need(s, input.task, 'task', 'branch').id;
    const record = input.record;
    if (typeof record !== 'string' || !/^[A-Za-z]+\d+$/.test(record)) throw new Reject('INVALID_INPUT', 'record must be a record id in another screen (for example s3)');
    if (s.records[record]) throw new Reject('INVALID_INPUT', `${record} belongs to this plan. Connect branches with dep.add`);
    if (isCoreId(record)) throw new Reject('INVALID_INPUT', `${record} is a core memo. Make the memo point to the branch instead`);
    const lbl = optText(input, 'label', ctx) || record;
    return {
      changes: [{ id: id(0), type: 'link', prefix: 'lk', after: { task: t, record, label: lbl, note: optText(input, 'note', ctx) ?? '' } satisfies LinkContent }],
      summary: `Linked to another screen (${t}): ${record} ${lbl === record ? '' : `"${lbl}"`}`.trim(),
    };
  },
  'link.remove': (s, input) => {
    const r = need(s, input.link, 'link', 'link');
    const c = r.content as LinkContent;
    return { changes: [{ id: r.id, type: 'link', after: null }], summary: `Link removed (${r.id}): ${c.record}` };
  },
  // 재생 순서의 모양은 공통 모듈이 검사한다. 없는 가지를 가리키는 단계는 거절하지 않고 건너뛴다고 알린다(계획이 바뀌면 가지가 없어질 수 있다).
  // 재생 순서와 녹화는 가지를 참조로 잡지 않는다. 그래서 가지를 지워도 막지 않는다
  'sequence.add': (s, input, id, ctx) => {
    if (all(s, 'sequence').length >= MAX_SEQUENCES) throw new Reject('INVALID_INPUT', `A plan can hold up to ${MAX_SEQUENCES} playback sequences. Remove one with sequence.remove first`);
    const extra = { ...(input.loop === undefined ? {} : { loop: input.loop }), ...(input.hold === undefined ? {} : { hold: input.hold }) };
    let play: CheckedSequence;
    let from = '';
    if (input.recording !== undefined && input.recording !== null) {
      if (input.steps !== undefined || input.start !== undefined) throw new Reject('INVALID_INPUT', 'Give either recording (to turn it into steps as it is) or start and steps, not both');
      const rec = need(s, input.recording, 'recording', 'recording');
      const made = sequenceFromRecording(recOf(rec).recording);
      if (!made.ok) throw new Reject('INVALID_STATE', made.error);
      play = checked({ ...made.sequence, ...extra });
      from = `, from recording ${rec.id} as it is`;
    } else {
      play = checked({ start: input.start ?? {}, steps: input.steps, ...extra });
    }
    const content: SequenceContent = {
      name: nameInput(input, ctx, nextName(s, 'sequence', 'Sequence')),
      width: sideInputPx(input, 'width', TP_SIZE.width),
      height: sideInputPx(input, 'height', TP_SIZE.height),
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
    if (all(s, 'recording').length >= MAX_RECORDINGS) throw new Reject('INVALID_INPUT', `A plan can hold up to ${MAX_RECORDINGS} recordings. Remove one with recording.remove first`);
    const recording = recordingInput(input);
    const content: RecordingContent = { name: nameInput(input, ctx, nextName(s, 'recording', 'Recording')), recording };
    const last = recording.events[recording.events.length - 1].at;
    return { changes: [{ id: id(0), type: 'recording', prefix: 'rec', after: content }], summary: `Saved recording (${id(0)}) "${content.name}": ${count(recording.events.length, 'action', 'actions')} over ${secs(last / 1000)}` };
  },
  'recording.remove': (s, input) => {
    const r = need(s, input.recording, 'recording', 'recording');
    return { changes: [{ id: r.id, type: 'recording', after: null }], summary: `Removed recording (${r.id}) "${recOf(r).name}"` };
  },
};

function optionOf(s: S, q: string, v: unknown, what: string): RecordValue {
  const o = need(s, v, 'option', what);
  if ((o.content as OptionContent).question !== q) throw new Reject('INVALID_INPUT', `${o.id} is not an option of ${q}`);
  return o;
}

/** recommend 는 대안의 순서(0 부터)나 대안 id 다. 형식으로 가른다(9.3절). */
function recommendOf(s: S, q: string, v: unknown): string {
  if (typeof v === 'number') {
    const opts = optionsOf(s, q);
    if (!Number.isInteger(v) || v < 0 || v >= opts.length) throw new Reject('INVALID_INPUT', opts.length ? `recommend position must be 0 to ${opts.length - 1}` : `${q} has no options`);
    return opts[v].id;
  }
  return optionOf(s, q, v, 'recommended option').id;
}

function blocksInput(s: S, v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new Reject('INVALID_INPUT', 'blocks must be a list of branch ids');
  const out: string[] = [];
  for (const x of v) {
    const id = need(s, x, 'task', 'branch waiting for the answer').id;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  const add = (to: string | null | undefined, kind: string, soft = false) => {
    if (to) out.push({ from: r.id, to, kind, ...(soft ? { soft: true } : {}) });
  };
  if (r.type === 'task') add((r.content as TaskContent).parent, 'parent');
  else if (r.type === 'question') {
    const c = r.content as QuestionContent;
    add(c.task, 'question_task');
    for (const b of c.blocks) add(b, 'blocks');
    add(c.recommend, 'recommend');
    add(c.answer?.choice, 'answer_choice');
  } else if (r.type === 'option') add((r.content as OptionContent).question, 'option_question');
  else if (r.type === 'dep') {
    add((r.content as DepContent).from, 'dep_from');
    add((r.content as DepContent).to, 'dep_to');
  } else if (r.type === 'result') add((r.content as ResultContent).task, 'result_task');
  else if (r.type === 'link') {
    add((r.content as LinkContent).task, 'link_task');
    // 다른 인스턴스의 record 라 이 플러그인은 보지 못한다. 지워지면 코어가 알린다(9.1절 3번)
    add((r.content as LinkContent).record, 'outer', true);
  }
  return out;
}

const REF_TYPE: Record<string, string> = {
  parent: 'task', question_task: 'task', blocks: 'task', recommend: 'option', answer_choice: 'option', option_question: 'question',
  dep_from: 'task', dep_to: 'task', result_task: 'task', link_task: 'task',
};

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  let structural = false;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'task' || r.type === 'dep') structural = true;
    for (const ref of refsOf(r)) {
      if (ref.kind === 'outer') continue;
      const to = candidate.records[ref.to];
      if (!to) err(id, 'dangling_ref', `${ref.to}, which ${id} points to, does not exist`);
      else if (to.type !== REF_TYPE[ref.kind]) err(id, 'wrong_ref_type', `${ref.kind} of ${id} must point to a ${REF_TYPE[ref.kind]}, but ${ref.to} is a ${to.type}`);
    }
    if (r.type === 'question') {
      const q = r.content as QuestionContent;
      for (const o of [q.recommend, q.answer?.choice]) {
        if (o && candidate.records[o]?.type === 'option' && (candidate.records[o].content as OptionContent).question !== id) {
          err(id, 'option_of_other_question', `${o} is not an option of ${id}`);
        }
      }
    }
    if (r.type === 'option') {
      // 대안을 다른 질문으로 옮기는 조작은 없지만, 고른 대안이 질문과 어긋나지 않게 본다
      const qid = (r.content as OptionContent).question;
      const q = candidate.records[qid]?.content as QuestionContent | undefined;
      if (q?.answer?.choice && candidate.records[q.answer.choice]?.type === 'option' && (candidate.records[q.answer.choice].content as OptionContent).question !== qid) {
        err(qid, 'option_of_other_question', `${q.answer.choice} is not an option of ${qid}`);
      }
    }
    // 재생 순서와 녹화는 가지를 참조로 잡지 않는다(없는 가지의 단계는 건너뛴다). 모양만 본다
    if (r.type === 'sequence') {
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
    const tasks = all(candidate, 'task');
    const roots = tasks.filter((t) => (t.content as TaskContent).parent === null);
    if (roots.length > 1) err(roots.map((t) => t.id).find((x) => changedSet.has(x)) ?? roots[1].id, 'second_root', `There can be only one root: ${roots.map((t) => t.id).join(', ')}`);
    for (const t of tasks) {
      if (!changedSet.has(t.id)) continue;
      const seen = new Set([t.id]);
      let p = (t.content as TaskContent).parent;
      while (p !== null && candidate.records[p]?.type === 'task') {
        if (seen.has(p)) {
          err(t.id, 'containment_cycle', `The nesting of ${t.id} makes a cycle`);
          break;
        }
        seen.add(p);
        p = (candidate.records[p].content as TaskContent).parent;
      }
    }
    for (const d of all(candidate, 'dep')) {
      const c = d.content as DepContent;
      if (!candidate.records[c.from] || !candidate.records[c.to]) continue;
      if (c.from === c.to) err(d.id, 'dep_self', `Both ends of dependency ${d.id} are the same`);
      else if (related(candidate, c.from, c.to)) err(d.id, 'dep_on_ancestor', `The two ends of dependency ${d.id}, ${c.from} and ${c.to}, are ancestor and descendant`);
    }
    const deps = all(candidate, 'dep').map((d) => d.content as DepContent);
    const cyc = all(candidate, 'dep').find((d) => {
      const c = d.content as DepContent;
      return depReaches({ records: Object.fromEntries(Object.entries(candidate.records).filter(([k]) => k !== d.id)) }, c.to, c.from);
    });
    if (cyc && deps.length) err(cyc.id, 'dep_cycle', `Dependencies make a cycle (a loop through ${cyc.id})`);
  }
  // 지운 것을 남은 record 가 가리키면 막는다. 다른 화면의 대상을 가리키는 무른 참조만 예외다.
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

/** 좁혀 읽을 것. items 는 가지의 글에 나오지 않아 따로 적는 질문, 대안, 결과다(rawdev 2026-12-12). */
interface Narrow {
  tasks: string[];
  items: { question: string[]; option: string[]; result: string[] };
}
const ITEM_TYPES = ['question', 'option', 'result'] as const;

/** 범위의 id 를 종류마다 나눈다. 없으면 null(전체). 가지나 질문의 글에 이미 나오는 것은 items 에서 뺀다. */
function narrowOf(s: S, scope: Scope | null): Narrow | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  for (const id of ids) {
    const r = s.records[id];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `${id} not found in this plan`);
    if (r.type !== 'task' && !ITEM_TYPES.some((t) => t === r.type)) {
      throw new Reject('INVALID_INPUT', `The scope of a narrowed read takes the ids of branches (t1), questions (q1), options (o1) and results (rs1). ${id} is a ${r.type}. ${r.type === 'dep' || r.type === 'link' ? 'Read its branch' : 'A full read shows it'}`);
    }
  }
  const of = (type: string) => ids.filter((id) => s.records[id].type === type);
  let tasks = of('task');
  const items: Narrow['items'] = { question: [], option: [], result: [] };
  if (tasks.length < ids.length) {
    tasks = [...new Set(tasks)];
    const shown = new Set(tasks.length ? scopeRecords(s, tasks) : []);
    for (const type of ITEM_TYPES) {
      for (const id of of(type)) {
        // 질문을 적으면 그 대안도 모두 적는다
        if (shown.has(id) || (type === 'option' && shown.has((s.records[id].content as OptionContent).question))) continue;
        shown.add(id);
        items[type].push(id);
      }
    }
  }
  return { tasks, items };
}

interface View {
  full: Set<string>;     // 자세히 적는 가지
  heads: Set<string>;    // 이름과 이루려는 것, 조건만 적는 위 가지
  extraQuestions: Set<string>; // 범위 밖 가지에 붙었지만 범위의 가지를 기다리게 하는 질문
}

function viewOf(s: S, ids: string[] | null): View {
  if (ids === null) return { full: new Set(all(s, 'task').map((t) => t.id)), heads: new Set(), extraQuestions: new Set() };
  const full = new Set(ids.flatMap((id) => subtree(s, id)));
  const heads = new Set(ids.flatMap((id) => ancestors(s, id)).filter((x) => !full.has(x)));
  const extraQuestions = new Set(
    all(s, 'question')
      .filter((r) => {
        const q = r.content as QuestionContent;
        return !full.has(q.task) && (heads.has(q.task) || q.blocks.some((b) => full.has(b)));
      })
      .map((r) => r.id),
  );
  return { full, heads, extraQuestions };
}

function statusTags(s: S, id: string): string {
  const c = task(s, id);
  const w = waitingOf(s, id);
  const tags = [STATUS[c.status]];
  if (w.person.length) tags.push('waiting for answer');
  if (w.ai.length) tags.push('AI to decide');
  return `[${tags.join(', ')}]`;
}

/** 하위 가지가 있고 모두 끝났는데 자기는 끝나지 않은 가지(6절). */
function needsCheck(s: S, id: string): boolean {
  const kids = childrenOf(s, id);
  return kids.length > 0 && task(s, id).status !== 'done' && kids.every((k) => (k.content as TaskContent).status === 'done');
}

/** 재생 순서 하나를 AI 가 읽을 줄들로. 단계마다 시작과 끝 시각, 건너뛰는 단계를 적는다. */
function sequenceLines(s: S, id: string, c: SequenceContent, mark = ''): string[] {
  const { world } = partsOf(s, { width: c.width, height: c.height });
  const tl = sequenceTimeline(c.play, world);
  const lines = [`- (${id})${mark} ${c.name}: ${count(c.play.steps.length, 'step', 'steps')}${tl.ok ? `, ${secs(tl.seconds)}` : ''}, ${c.play.loop ? `repeats after resting ${secs(c.play.hold)}` : 'plays once'}, ${c.width}x${c.height} pixels`];
  lines.push(`  start: folded ${foldedText(s, c.play.start.folded)}; view ${targetText(s, c.play.start.view)}`);
  c.play.steps.forEach((st, i) => {
    const row = tl.ok ? tl.steps[i] : undefined;
    const when = row && !row.skipped ? `${row.from}-${row.to}s ` : '';
    const what = st.do === 'wait' ? `wait ${secs(st.seconds)}` : st.do === 'view' ? `view ${targetText(s, st.target)}` : `${st.do} ${branchName(s, st.node)}`;
    const extra = st.do === 'wait' ? '' : `${st.ease === 'ease-in-out' ? '' : `, ${st.ease}`}${st.together ? ', together with the step before' : ''}`;
    lines.push(`  ${i + 1}. ${when}${what}${extra}${row?.skipped ? ' (skipped: the branch does not exist)' : ''}`);
  });
  if (!tl.ok) lines.push(`  It cannot be played: ${tl.error}`);
  return lines;
}

const MAX_RECORDING_LINES = 120;
const MAX_SHOWN_NAMES = 8;
/** 녹화의 보는 곳(배치 좌표의 네모)에 그때 통째로 들어 있던 가지를 적는다. AI 가 네모를 가지 대상으로 바꿀 때 쓴다. */
function shownIn(s: S, world: SequenceWorld, folded: Set<string>, box: SequenceBox): string {
  const L = world.layout([...folded].sort());
  const ids = Object.keys(L.boxes);
  const inside = ids.filter((id) => {
    const b = L.boxes[id];
    return b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h;
  });
  if (ids.length > 0 && inside.length === ids.length) return 'everything shown at that moment is inside';
  if (inside.length === 0) return 'no whole branch is inside';
  return `whole branches inside: ${inside.slice(0, MAX_SHOWN_NAMES).map((id) => branchName(s, id)).join(', ')}${inside.length > MAX_SHOWN_NAMES ? ` and ${inside.length - MAX_SHOWN_NAMES} more` : ''}`;
}
/** 녹화 하나를 AI 가 읽을 줄들로. 사건마다 시각과 한 일을 적는다. */
function recordingLines(s: S, id: string, c: RecordingContent, mark = ''): string[] {
  const { world } = partsOf(s);
  const rec = c.recording;
  const last = rec.events.length ? rec.events[rec.events.length - 1].at : 0;
  const lines = [`- (${id})${mark} ${c.name}: ${count(rec.events.length, 'action', 'actions')} over ${secs(last / 1000)}`];
  const folded = new Set(rec.start.folded.filter((x) => s.records[x]?.type === 'task'));
  const startView = rec.start.view !== 'all' && 'box' in rec.start.view ? `${targetText(s, rec.start.view)} (${shownIn(s, world, folded, rec.start.view.box)})` : targetText(s, rec.start.view);
  lines.push(`  start: folded ${foldedText(s, rec.start.folded)}; view ${startView}`);
  rec.events.slice(0, MAX_RECORDING_LINES).forEach((e) => {
    const at = `at ${Math.round(e.at / 100) / 10}s`;
    if (e.do === 'view') lines.push(`  ${at} view box x ${e.box.x}, y ${e.box.y}, w ${e.box.w}, h ${e.box.h} (${shownIn(s, world, folded, e.box)})`);
    else {
      if (e.do === 'unfold') folded.delete(e.node);
      else if (s.records[e.node]?.type === 'task') folded.add(e.node);
      lines.push(`  ${at} ${e.do} ${branchName(s, e.node)}`);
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

function questionLines(s: S, r: RecordValue, star: Star, pad: string): string[] {
  const q = r.content as QuestionContent;
  const lines = [`${pad}Question (${r.id})${star(r.id)} ${q.text} [${answerText(s, q)}]`];
  if (q.why) lines.push(`${pad}  Why: ${q.why}`);
  if (q.impact) lines.push(`${pad}  Impact: ${q.impact}`);
  if (q.answer === null) lines.push(`${pad}  Waiting branches: ${q.blocks.length ? q.blocks.map((b) => label(s, b)).join('; ') : 'none'}`);
  if (q.reopened && q.answer === null) lines.push(`${pad}  Asked again because: ${q.reopened}`);
  for (const o of optionsOf(s, r.id)) {
    const oc = o.content as OptionContent;
    const tags = [q.recommend === o.id ? 'recommended' : '', q.answer?.choice === o.id ? 'chosen' : ''].filter(Boolean);
    lines.push(`${pad}  Option (${o.id})${star(o.id)} ${oc.title}${tags.length ? ` [${tags.join(', ')}]` : ''}${oc.detail ? `: ${oc.detail}` : ''}`);
  }
  return lines;
}

function resultLines(r: RecordValue, star: Star, pad: string): string[] {
  const rc = r.content as ResultContent;
  const lines = [`${pad}Result (${r.id})${star(r.id)} [${CHECK[rc.check]}] ${rc.text}${rc.artifact ? ` (output ${rc.artifact})` : ''}`];
  if (rc.note) lines.push(`${pad}  Note: ${rc.note}`);
  return lines;
}

/** 대안 하나만 적을 때의 상태. 다른 대안의 이름은 적지 않는다. */
function optionState(q: QuestionContent, id: string): string {
  if (q.answer?.choice === id) return 'chosen';
  if (isOpen(q)) return 'not chosen, the question has no answer yet';
  return isDelegatedPending(q) ? 'not chosen, AI to decide' : 'not chosen';
}

/** 따로 준 질문, 대안, 결과. 그것과 붙은 가지의 이름만 적고 가지의 내용은 적지 않는다. */
function itemsText(s: S, items: Narrow['items'], star: Star): string {
  const lines: string[] = [];
  const head = (title: string) => lines.push(...(lines.length ? [''] : []), title);
  if (items.question.length) head('Questions read');
  for (const id of items.question) {
    const at = question(s, id).task;
    const up = ancestors(s, at).map((x) => clip(task(s, x).title));
    lines.push(...questionLines(s, s.records[id], star, ''), `  Branch: ${label(s, at)}${up.length ? `, under ${up.join(' > ')}` : ''}`);
  }
  if (items.option.length) head('Options read');
  for (const id of items.option) {
    const o = s.records[id].content as OptionContent;
    const q = question(s, o.question);
    const tags = [...(q.recommend === id ? ['recommended'] : []), optionState(q, id)];
    lines.push(`Option (${id})${star(id)} ${o.title} [${tags.join(', ')}]${o.detail ? `: ${o.detail}` : ''}`, `  Question: (${o.question}) ${q.text}`, `  Branch: ${label(s, q.task)}`);
  }
  if (items.result.length) head('Results read');
  for (const id of items.result) lines.push(...resultLines(s.records[id], star, ''), `  Branch: ${label(s, (s.records[id].content as ResultContent).task)}`);
  return lines.join('\n');
}

function conceptText(s: S, ids: string[] | null, star: Star): string {
  const root = rootOf(s);
  if (!root) return 'The plan is empty. Write the goal the person gave as the root with task.add (no parent).';
  const v = viewOf(s, ids);
  const lines: string[] = [];
  const inView = (id: string) => v.full.has(id);

  // 맨 위의 모음(9.4절). 좁혀 읽을 때는 범위 안의 것만.
  const qs = all(s, 'question').sort(byIdNumber).filter((r) => inView((r.content as QuestionContent).task) || v.extraQuestions.has(r.id));
  const open = qs.filter((r) => isOpen(r.content as QuestionContent));
  const delegated = qs.filter((r) => isDelegatedPending(r.content as QuestionContent));
  const doing = all(s, 'task').sort(byIdNumber).filter((t) => inView(t.id) && (t.content as TaskContent).status === 'doing');
  const check = all(s, 'task').sort(byIdNumber).filter((t) => inView(t.id) && needsCheck(s, t.id));
  const qLine = (r: RecordValue) => {
    const q = r.content as QuestionContent;
    return `(${r.id}) ${q.text} (branch ${q.task}, waiting branches ${q.blocks.join(', ') || 'none'})`;
  };
  if (open.length) lines.push(`Questions waiting for an answer: ${open.map(qLine).join('; ')}`);
  if (delegated.length) lines.push(`AI to decide (the person left it to AI): ${delegated.map(qLine).join('; ')}`);
  if (doing.length) lines.push(`In progress: ${doing.map((t) => label(s, t.id)).join('; ')}`);
  if (check.length) lines.push(`All sub-branches are done. Check whether the aim is met: ${check.map((t) => label(s, t.id)).join('; ')}`);
  if (lines.length) lines.push('');

  const questionBlock = (r: RecordValue, pad: string) => lines.push(...questionLines(s, r, star, pad));

  const taskBlock = (id: string, depth: number) => {
    const c = task(s, id);
    const pad = '  '.repeat(Math.max(0, depth - 1));
    const inner = depth === 0 ? '  ' : `${pad}  `;
    lines.push(depth === 0 ? `Goal (${id})${star(id)} ${c.title} ${statusTags(s, id)}` : `${pad}- (${id})${star(id)} ${c.title} ${statusTags(s, id)}`);
    if (c.aim) lines.push(`${inner}Aim: ${c.aim}`);
    if (c.conditions) lines.push(`${inner}Conditions: ${c.conditions}`);
    if (c.method) lines.push(`${inner}Method: ${c.method}`);
    for (const d of depsFrom(s, id)) {
      const dc = d.content as DepContent;
      lines.push(`${inner}Needs first (${d.id})${star(d.id)}: ${label(s, dc.to)} ${statusTags(s, dc.to)}`);
      if (dc.note) lines.push(`${inner}  Note: ${dc.note}`);
    }
    for (const d of depsTo(s, id)) {
      if (inView((d.content as DepContent).from)) continue; // 그 가지에서 적는다
      lines.push(`${inner}Waited on by: ${label(s, (d.content as DepContent).from)}`);
    }
    for (const r of resultsOf(s, id)) lines.push(...resultLines(r, star, inner));
    for (const r of linksOf(s, id)) {
      const lc = r.content as LinkContent;
      lines.push(`${inner}Link to another screen (${r.id})${star(r.id)}: ${lc.record} "${lc.label}"`);
      if (lc.note) lines.push(`${inner}  Note: ${lc.note}`);
    }
    for (const q of questionsOf(s, id)) questionBlock(q, inner);
    for (const k of childrenOf(s, id)) taskBlock(k.id, depth + 1);
  };

  if (ids === null) {
    taskBlock(root.id, 0);
    // 재생 순서와 녹화는 전체를 읽을 때만 적는다
    const sequences = sequencesOf(s);
    if (sequences.length) {
      lines.push('', 'Playback sequences (each plays by itself as a moving SVG file; times are seconds from the start)');
      for (const x of sequences) lines.push(...sequenceLines(s, x.id, seqOf(x), star(x.id)));
    }
    const recordings = recordingsOf(s);
    if (recordings.length) {
      lines.push('', 'Recordings (what the person did on the screen; boxes are in layout units with the top left of the goal at 0, 0)');
      for (const x of recordings) lines.push(...recordingLines(s, x.id, recOf(x), star(x.id)));
    }
  } else {
    lines.push('Branches above');
    for (const h of [...v.heads].sort((a, b) => ancestors(s, a).length - ancestors(s, b).length)) {
      const c = task(s, h);
      lines.push(`- (${h})${star(h)} ${c.title} ${statusTags(s, h)}`);
      if (c.aim) lines.push(`  Aim: ${c.aim}`);
      if (c.conditions) lines.push(`  Conditions: ${c.conditions}`);
      for (const q of questionsOf(s, h)) if (v.extraQuestions.has(q.id)) questionBlock(q, '  ');
    }
    const elsewhere = [...v.extraQuestions].filter((q) => !v.heads.has(question(s, q).task));
    if (elsewhere.length) {
      lines.push('', 'Questions on branches outside the scope that make branches in the scope wait');
      for (const q of elsewhere) questionBlock(s.records[q], '');
    }
    for (const id of ids) {
      lines.push('', `Branch read (${id})`);
      taskBlock(id, 1);
    }
    const linked = new Set<string>();
    for (const id of v.full) for (const d of [...depsFrom(s, id), ...depsTo(s, id)]) {
      const c = d.content as DepContent;
      for (const x of [c.from, c.to]) if (!v.full.has(x)) linked.add(x);
    }
    if (linked.size) {
      lines.push('', 'Branches connected by dependencies');
      for (const x of linked) lines.push(`- ${label(s, x)} ${statusTags(s, x)}`);
    }
  }
  return lines.join('\n');
}

function scopeRecords(s: S, ids: string[]): string[] {
  const v = viewOf(s, ids);
  const out = new Set<string>([...v.full, ...v.heads, ...v.extraQuestions]);
  for (const id of v.full) {
    for (const q of questionsOf(s, id)) out.add(q.id);
    for (const r of [...resultsOf(s, id), ...linksOf(s, id), ...depsFrom(s, id), ...depsTo(s, id)]) out.add(r.id);
  }
  for (const q of [...out]) if (s.records[q]?.type === 'question') for (const o of optionsOf(s, q)) out.add(o.id);
  return [...out];
}

/** 좁혀 읽은 글과 그 이름, 글에 나온 record. 가지만 준 읽기는 items 가 비어 가지의 글 그대로다. */
function narrowRead(s: S, n: Narrow, star: Star): { text: string; scopeLabel: string; records: string[] } {
  const { question: qs, option: os, result: rs } = n.items;
  const own = [...qs, ...os, ...rs];
  // 범위가 빈 목록이면 이전처럼 가지가 없는 글이다
  const branches = n.tasks.length > 0 || own.length === 0;
  const ids = (one: string, list: string[]) => `${one}${list.length === 1 ? '' : 's'} ${list.join(', ')}`;
  const names = [
    branches ? `branches ${n.tasks.join(', ')} and everything below them, the branches above up to the root, the questions on them, and branches connected by dependencies` : '',
    qs.length ? `${ids('question', qs)} with ${qs.length === 1 ? 'its' : 'their'} options` : '',
    os.length ? ids('option', os) : '',
    rs.length ? ids('result', rs) : '',
  ].filter(Boolean);
  return {
    text: [...(branches ? [conceptText(s, n.tasks, star)] : []), ...(own.length ? [itemsText(s, n.items, star)] : [])].join('\n\n'),
    scopeLabel: `Read ${names.join('; ')}`,
    records: [...(branches ? scopeRecords(s, n.tasks) : []), ...own, ...qs.flatMap((q) => optionsOf(s, q).map((o) => o.id))],
  };
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const n = narrowOf(s, scope);
  const star = starOf(mine);
  const flat = (type: string, sort = byKey) => all(s, type).sort(sort).map((r) => ({ id: r.id, ...(r.content as object) }));
  const root = rootOf(s);
  return {
    ...(n ? narrowRead(s, n, star) : { text: conceptText(s, null, star), scopeLabel: 'Read everything' }),
    // 화면은 한 번에 받아 트리를 그린다. 좁혀 읽어도 JSON 은 전체다
    json: {
      root: root?.id ?? null,
      tasks: flat('task'),
      questions: flat('question'),
      options: flat('option'),
      deps: flat('dep', byIdNumber),
      results: flat('result'),
      links: flat('link', byIdNumber),
      // 재생 순서와 녹화(032 39절). 화면은 이것과 tasks, questions 로 저장할 파일과 같은 움직이는 그림을 만든다
      sequences: flat('sequence', byIdNumber),
      recordings: flat('recording', byIdNumber),
    },
  };
}

// --- 화면에서 고른 것(032 30절). 화면이 가지나 질문을 고르고 말과 함께 보내면 AI 가 read_selection 으로 읽는다 ---

export const SELECTION_FORMAT = 'aic.plan/selection-1';

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다.
 * tasks 와 questions 는 사람이 고른 가지와 질문이다. labels 는 그때의 이름이고, 그 뒤 지워진 것이 무엇이었는지 적는 데 쓴다.
 * 고른 것이 없으면 계획 전체에 대한 말이다.
 * sequences 와 recordings 는 사람이 고른 재생 순서와 녹화다(032 39절). 녹화를 끝내면 화면이 그 녹화를 고른 것으로 둔다.
 */
export interface PlanSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  tasks: string[];
  questions: string[];
  labels?: Record<string, string>;
  sequences?: string[];
  recordings?: string[];
}

const idList = (v: unknown) => Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string');

export function selectionProblem(v: unknown): string | null {
  const x = v as PlanSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!idList(x.tasks) || !idList(x.questions)) return 'tasks and questions of the selection must be lists of ids';
  if ((x.sequences !== undefined && !idList(x.sequences)) || (x.recordings !== undefined && !idList(x.recordings))) return 'sequences and recordings of the selection must be lists of ids';
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels of the selection must be an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 60;
const MAX_NAMED_CHILDREN = 12;

function taskSelectionLine(s: S, id: string): string {
  const c = task(s, id);
  const parts = [`- ${label(s, id)}: ${c.parent === null ? 'it is the goal at the root' : `path ${[...ancestors(s, id), id].map((x) => task(s, x).title).join(' > ')}`}. Status: ${STATUS[c.status]}.`];
  if (c.aim) parts.push(`Aim: ${c.aim}.`);
  if (c.conditions) parts.push(`Conditions: ${c.conditions}.`);
  if (c.method) parts.push(`Method: ${c.method}.`);
  const kids = childrenOf(s, id);
  const below = subtree(s, id).length - 1;
  if (below === 0) parts.push('It has no branches under it.');
  else {
    const named = kids.slice(0, MAX_NAMED_CHILDREN).map((k) => label(s, k.id)).join(', ');
    parts.push(`${count(below, 'branch', 'branches')} under it (${kids.length} directly under: ${named}${kids.length > MAX_NAMED_CHILDREN ? ` and ${kids.length - MAX_NAMED_CHILDREN} more` : ''}).`);
  }
  const qs = questionsOf(s, id);
  if (qs.length) parts.push(`Questions on it: ${qs.map((q) => `(${q.id}) ${clip((q.content as QuestionContent).text)} [${answerText(s, q.content as QuestionContent)}]`).join('; ')}.`);
  const w = waitingOf(s, id);
  if (w.person.length) parts.push(`Waiting for the person's answer to ${w.person.join(', ')}.`);
  if (w.ai.length) parts.push(`Waiting for AI to decide ${w.ai.join(', ')}.`);
  const first = depsFrom(s, id);
  if (first.length) parts.push(`Needs first: ${first.map((d) => label(s, (d.content as DepContent).to)).join(', ')}.`);
  const results = resultsOf(s, id);
  if (results.length) parts.push(`${count(results.length, 'result', 'results')}: ${results.map((r) => `(${r.id}) ${clip((r.content as ResultContent).text)} [${CHECK[(r.content as ResultContent).check]}]`).join('; ')}.`);
  return parts.join(' ');
}

function questionSelectionLine(s: S, id: string): string {
  const q = question(s, id);
  const opts = optionsOf(s, id);
  const parts = [`- (${id}) ${q.text}: on branch ${label(s, q.task)}. ${answerText(s, q)[0].toUpperCase()}${answerText(s, q).slice(1)}.`];
  if (q.why) parts.push(`Why it was asked: ${q.why}.`);
  if (q.impact) parts.push(`Impact: ${q.impact}.`);
  if (opts.length) parts.push(`Options: ${opts.map((o) => `(${o.id}) ${(o.content as OptionContent).title}${q.recommend === o.id ? ' (recommended)' : ''}`).join(', ')}.`);
  if (q.answer === null || isDelegatedPending(q)) parts.push(`Waiting branches: ${q.blocks.length ? q.blocks.map((b) => label(s, b)).join(', ') : 'none'}.`);
  if (q.reopened && q.answer === null) parts.push(`Asked again because: ${q.reopened}.`);
  return parts.join(' ');
}

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as PlanSelection;
  const targets: string[] = [];
  const gone: string[] = [];
  const was = (id: string) => sel.labels?.[id] ?? 'name unknown';
  const lines: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  lines.push(`Revision when selected: ${sel.rev}.${now}`);
  const selSequences = sel.sequences ?? [];
  const selRecordings = sel.recordings ?? [];
  if (sel.tasks.length === 0 && sel.questions.length === 0 && selSequences.length === 0 && selRecordings.length === 0) {
    const root = rootOf(s);
    lines.push(root ? `No branch or question is selected. The words are about the whole plan (goal ${label(s, root.id)}).` : 'No branch or question is selected. The plan is empty.');
  }
  const section = (ids: string[], type: string, head: string, line: (id: string) => string) => {
    if (!ids.length) return;
    lines.push(`${head} (${ids.length}):`);
    for (const id of ids.slice(0, MAX_SELECTION_LINES)) {
      if (s.records[id]?.type !== type) {
        gone.push(id);
        lines.push(`- (${id}) ${was(id)} (removed since)`);
        continue;
      }
      targets.push(id);
      lines.push(line(id));
    }
    if (ids.length > MAX_SELECTION_LINES) lines.push(`- and ${ids.length - MAX_SELECTION_LINES} more. Read them with a branch id as scope`);
  };
  section(sel.tasks, 'task', 'Selected branches', (id) => taskSelectionLine(s, id));
  section(sel.questions, 'question', 'Selected questions', (id) => questionSelectionLine(s, id));
  if (sel.tasks.length + sel.questions.length > 1) lines.push('More than one item is selected. If it is not clear which one the person means, ask the person.');
  if (targets.length) lines.push('To read the branches below a selected branch, use its id as scope.');
  // 녹화와 재생 순서(032 39절). 녹화를 끝내면 화면이 그 녹화를 고른 것으로 두므로, 사람의 말은 대개 "부드럽게 다듬어 줘" 다
  const playSection = (ids: string[], type: string, head: string, more: (id: string, r: RecordValue) => string[]) => {
    if (!ids.length) return;
    lines.push(head);
    for (const id of ids.slice(0, 5)) {
      const r = s.records[id];
      if (r?.type !== type) {
        gone.push(id);
        lines.push(`- (${id}) ${was(id)} (removed since)`);
        continue;
      }
      targets.push(id);
      lines.push(...more(id, r));
    }
    if (ids.length > 5) lines.push(`- and ${ids.length - 5} more. A full read lists them all`);
  };
  playSection(selRecordings, 'recording', `Selected recordings (${selRecordings.length}). The person recorded these on the screen by expanding, collapsing and focusing branches. Boxes are in layout units with the top left of the goal at 0, 0. To make one play smoothly, write a playback sequence with sequence.add as the guide for playback sequences says:`, (id, r) => recordingLines(s, id, recOf(r)));
  playSection(selSequences, 'sequence', `Selected playback sequences (${selSequences.length}). Change one with sequence.update:`, (id, r) => sequenceLines(s, id, seqOf(r)));
  return { text: lines.join('\n'), targets, gone };
}

function resolveLabel(s: S, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  switch (r.type) {
    case 'task': return `Branch ${id}: ${(r.content as TaskContent).title}`;
    case 'question': return `Question ${id}: ${clip((r.content as QuestionContent).text)}`;
    case 'option': return `Option ${id}: ${(r.content as OptionContent).title}`;
    case 'dep': return `Dependency ${id}`;
    case 'result': return `Result ${id}: ${clip((r.content as ResultContent).text)}`;
    case 'link': return `Link ${id}: ${(r.content as LinkContent).label}`;
    case 'sequence': return `Playback sequence ${id}: ${seqOf(r).name}`;
    case 'recording': return `Recording ${id}: ${recOf(r).name}`;
    default: return id;
  }
}

// --- 결과물(032 39절). 계획 전체의 멈춘 SVG 와 재생 순서 하나의 움직이는 SVG 를 낸다. 둘 다 공통 모듈의 animatedSvg 가 그린다 ---

const STILL_PADDING = 32;
/** 파일 이름에 쓸 이름 한 조각. 파일 이름에 쓰지 못하는 글자를 바꾸고 max 글자로 줄인다. 남는 것이 없으면 fallback 이다. */
function fileNamePart(name: string, fallback: string, max = 60): string {
  const t = [...name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();
  return t.replace(/^\.+/, '') || fallback;
}
/** 파일 이름의 앞쪽인 목표의 이름. 마인드맵과 트리처럼 맨 위의 이름을 써서 여러 계획의 그림을 한 폴더에 받아도 구분되게 한다. */
function goalFilePart(s: S): string {
  return fileNamePart(rootOf(s) ? task(s, rootOf(s)!.id).title : '', 'task-tree', 40);
}

/**
 * 바탕을 칠하지 않은 draw(view 의 transparent). 공통 모듈은 draw.background 가 없으면 바탕 사각형을 그리지 않아 SVG 뒤의 슬라이드나
 * 페이지가 비친다. picture.js 는 화면 파일에도 그대로 들어가므로 그쪽은 두고 여기서 뺀다.
 */
function clearDraw(draw: SequenceDraw, transparent: boolean): SequenceDraw {
  if (!transparent) return draw;
  const out = { ...draw };
  delete out.background;
  return out;
}

/** 재생 순서 하나의 움직이는 SVG. 화면의 미리보기와 같은 글이 되게 공통 모듈의 결과를 그대로 낸다(주석도 붙이지 않는다). */
function renderSequence(s: S, view: Record<string, unknown>, transparent: boolean, revision: string | undefined) {
  if (typeof view.sequence !== 'string' || view.sequence === '') return { error: 'INVALID_INPUT' as const, summary: 'view.sequence must be the id of a playback sequence (for example sq1). Leave sequence out for the still picture of the whole plan' };
  const r = s.records[view.sequence];
  if (r?.type !== 'sequence') return { error: 'TARGET_NOT_FOUND' as const, summary: `Cannot find playback sequence ${view.sequence}. The playback sequences are: ${sequencesOf(s).map((x) => x.id).join(', ') || 'none'}` };
  const c = seqOf(r);
  const { world, draw } = partsOf(s, { width: c.width, height: c.height });
  const made = animatedSvg(c.play, world, clearDraw(draw, transparent));
  if (!made.ok) return { error: 'INVALID_STATE' as const, summary: `Playback sequence ${r.id} cannot be played: ${made.error}` };
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${goalFilePart(s)}-${fileNamePart(c.name, r.id, 40)}.svg`,
    content: made.svg,
    basis: { revision: revision ?? null, sequence: r.id, seconds: made.seconds, skipped: made.skipped, ...(transparent ? { transparent: true } : {}) },
  };
}

/**
 * 결과물. svg 하나만 낸다. view 의 sequence 로 재생 순서 하나의 움직이는 SVG 를 고르고, sequence 가 없으면 모두 편 계획 전체의 멈춘 그림이다.
 * view 의 transparent 가 true 면 둘 다 바탕을 칠하지 않는다(사람이 저장할 때 고른다). 빼거나 false 면 지금처럼 흰 바탕이다.
 * 멈춘 그림은 윤곽 전체가 1배로 들어가는 크기다(긴 계획도 글이 작아지지 않는다). 가장 긴 변은 MAX_SIDE 를 넘지 않는다.
 */
function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  // 코어는 빈 상태로 svg 를 한 번 물어 svg 를 내는지 본다. 형식을 먼저 본다
  if ((req?.format ?? 'svg') !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `Task Tree has one output format, svg (it does not make ${String(req?.format)})` };
  if (!rootOf(s)) return { error: 'INVALID_STATE' as const, summary: 'The plan is empty. Write the goal first' };
  let view: Record<string, unknown> = {};
  if (req.view !== undefined && req.view !== null) {
    if (typeof req.view !== 'object' || Array.isArray(req.view)) return { error: 'INVALID_INPUT' as const, summary: 'view must be an object such as { "sequence": "sq1" } or { "transparent": true }' };
    view = req.view as Record<string, unknown>;
  }
  if (view.transparent !== undefined && typeof view.transparent !== 'boolean') return { error: 'INVALID_INPUT' as const, summary: 'view.transparent must be true or false. Leave it out for a white background' };
  const transparent = view.transparent === true;
  if (view.sequence !== undefined) return renderSequence(s, view, transparent, req.revision);
  const tasks = pictureTasks(s);
  const boxes = Object.values(taskPictureParts(tasks).world.layout([]).boxes);
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  const side = (v: number) => Math.min(MAX_SIDE, Math.max(MIN_SIDE, Math.ceil(v + STILL_PADDING * 2)));
  const size = { width: side(right), height: side(bottom) };
  const { world, draw } = taskPictureParts(tasks, size);
  const made = animatedSvg({ start: { folded: [], view: 'all' }, steps: [] }, world, clearDraw(draw, transparent));
  if (!made.ok) return { error: 'INVALID_STATE' as const, summary: `The plan cannot be drawn: ${made.error}` };
  return {
    ok: true as const,
    mediaType: OUTPUT_MEDIA_TYPE,
    fileName: `${goalFilePart(s)}.svg`,
    content: made.svg,
    basis: { revision: req.revision ?? null, branches: tasks.length, ...(transparent ? { transparent: true } : {}) },
  };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 내보내기는 목표나 고른 가지를 뿌리로 하는 나무이고, 의존은 나무 옆의 deps 에 둔다. 들이기는 조작 처리기(OPERATIONS)를 plan 처럼 차례로 불러
// 변경을 만든다. 그래서 들인 가지와 의존의 검사가 조작으로 만든 것과 같다(트리와 같은 모양이다). 질문과 답, 결과는 내보내기만 하고 받지 않는다.
// 답은 그 계획에서 사람이 정한 것이라 다른 계획에 옮겨 적으면 사람이 정하지 않은 답이 되기 때문이다.

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<string, string> = {
  title: 'Branch name',
  aim: 'What the branch should achieve',
  conditions: 'Conditions to keep',
  method: 'The chosen method and a short reason',
  status: 'Progress: todo, doing or done',
  questions:
    'Questions on the branch in order (json): [{ text, why?, impact?, options?: [{ title, detail? }], answer }]. answer is null while the question waits for the person, otherwise { choice, text, delegated }: choice is the title of the chosen option or null, text is the words given with the answer, delegated is true when the person left it to the AI. Empty parts are left out',
  results: 'Results connected to the branch in order (json): [{ text, check, note? }]. check is unchecked, meets, partial or differs',
  deps: 'Dependencies beside the tree: [{ from, to, note? }]. from waits for to (from needs the result of to first) and note says why. Only dependencies whose two ends are exported',
};

/** 나무와 목록의 항목 하나. 들일 때는 코어가 규정에 맞춘 칸만 있다. */
interface PlanItem {
  id: string;
  title: string;
  aim?: string;
  conditions?: string;
  method?: string;
  status?: Status;
  children?: PlanItem[];
}
const TEXT_FIELDS = ['title', 'aim', 'conditions', 'method'] as const;

/**
 * 내보낼 뿌리 가지. 범위가 없으면 목표이고, 있으면 고른 가지다. 고른 다른 가지 아래에 든 가지는 빼고(바깥 가지가 그 아래를 함께 담는다)
 * 계획을 읽는 차례로 둔다. 사람이 보낸 선택은 화면이 적은 tasks 를 읽고, 그 뒤 지워진 가지와 가지가 아닌 것은 건너뛴다(트리와 같다).
 */
function exportRoots(s: S, root: RecordValue, scope: ExportRequest['scope']): string[] {
  if (!scope) return [root.id];
  const sel = scope.selection;
  const ids = sel ? (selectionProblem(sel.payload) === null ? (sel.payload as PlanSelection).tasks : sel.records ?? []) : scope.records ?? [];
  const picked: string[] = [];
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) gone.push(id);
    else if (r.type === 'task') picked.push(id);
    else if (!sel) throw new Reject('INVALID_INPUT', `${id} is a ${r.type}, not a branch. Give branch ids in records; each branch goes with everything under it, its questions and its results`);
  }
  if (picked.length === 0) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected branches were removed since: ${gone.join(', ')}. Export the whole plan, or give branch ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no branch (a selected question goes with its branch, so select the branch). Select branches on the screen, give branch ids in records, or leave scope out for the whole plan');
  }
  const set = new Set(picked);
  const order = new Map(subtree(s, root.id).map((id, i) => [id, i]));
  const at = (id: string) => order.get(id) ?? order.size;
  return [...set].filter((id) => !ancestors(s, id).some((a) => set.has(a))).sort((a, b) => at(a) - at(b) || (a < b ? -1 : 1));
}

/** 질문 하나를 내보내는 모양으로. 답의 choice 는 고른 대안의 이름이다(대안 id 는 다른 화면에 뜻이 없다). */
function questionItem(s: S, r: RecordValue) {
  const q = r.content as QuestionContent;
  const options = optionsOf(s, r.id).map((o) => {
    const oc = o.content as OptionContent;
    return { title: oc.title, ...(oc.detail ? { detail: oc.detail } : {}) };
  });
  const a = q.answer;
  const choice = a?.choice ? ((s.records[a.choice]?.content as OptionContent | undefined)?.title ?? null) : null;
  return {
    text: q.text,
    ...(q.why ? { why: q.why } : {}),
    ...(q.impact ? { impact: q.impact } : {}),
    ...(options.length ? { options } : {}),
    answer: a === null ? null : { choice, text: a.text, delegated: a.delegated },
  };
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  const root = rootOf(s);
  if (!root) throw new Reject('INVALID_STATE', 'The plan is empty. There is nothing to export');
  const inside = new Set<string>();
  const item = (id: string): PlanItem & { questions?: unknown[]; results?: unknown[] } => {
    inside.add(id);
    const c = task(s, id);
    const questions = questionsOf(s, id).map((q) => questionItem(s, q));
    const results = resultsOf(s, id).map((r) => {
      const rc = r.content as ResultContent;
      return { text: rc.text, check: rc.check, ...(rc.note ? { note: rc.note } : {}) };
    });
    return {
      id,
      title: c.title,
      ...(c.aim ? { aim: c.aim } : {}),
      ...(c.conditions ? { conditions: c.conditions } : {}),
      ...(c.method ? { method: c.method } : {}),
      status: c.status,
      ...(questions.length ? { questions } : {}),
      ...(results.length ? { results } : {}),
      children: childrenOf(s, id).map((k) => item(k.id)),
    };
  };
  const roots = exportRoots(s, root, req?.scope ?? null).map(item);
  const depList = all(s, 'dep').sort(byIdNumber).map((r) => r.content as DepContent);
  const deps = depList.filter((d) => inside.has(d.from) && inside.has(d.to)).map((d) => ({ from: d.from, to: d.to, ...(d.note ? { note: d.note } : {}) }));
  const halfway = depList.filter((d) => inside.has(d.from) !== inside.has(d.to)).length;
  const links = all(s, 'link').filter((r) => inside.has((r.content as LinkContent).task)).length;
  const missing: Array<[number, string]> = [
    [links, 'links to other screens'],
    [sequencesOf(s).length, 'playback sequences'],
    [recordingsOf(s).length, 'recordings'],
    [halfway, 'dependencies with one end outside the exported branches'],
  ];
  return { shape: 'tree', fields: EXPORT_FIELDS, roots, deps, notIncluded: missing.filter(([n]) => n > 0).map(([n, what]) => ({ what, count: n })) };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀(트리와 같다). plan 이 한 요청의 조작을 차례로 보듯 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시
 * 이름은 plan 과 같은 꼴($~단계.번호)이다. 처리기의 거절에는 어느 데이터 항목인지 붙인다. run 은 처리기가 만든 첫 record(새 가지면 그 임시 이름)를
 * 돌려준다. 상태에는 KIDS 를 붙이고, 변경을 얹을 때 함께 고친다.
 */
function stepper(s: S) {
  const state: S = { records: { ...s.records } };
  const kids = new Map<string | null, Kids>();
  for (const r of Object.values(state.records)) if (r.type === 'task') kidsPut(kids, r, 1);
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
      if (old?.type === 'task') kidsPut(kids, old, -1);
      if (r?.type === 'task') kidsPut(kids, r, 1);
    }
    changes.push(...out.changes);
    return out.changes[0]?.id ?? '';
  };
  return { state, changes, run };
}

/** 나무를 위에서 아래로 읽는 차례(앞 차례)로 편 항목들. */
function flatItems(roots: PlanItem[]): PlanItem[] {
  const out: PlanItem[] = [];
  const walk = (list: PlanItem[]) => {
    for (const x of list) {
      out.push(x);
      walk(x.children ?? []);
    }
  };
  walk(roots);
  return out;
}

/** 항목의 가지 칸(task.add 와 task.update 의 입력). 데이터에 없는 칸은 넣지 않는다. */
function taskInput(x: PlanItem): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of TEXT_FIELDS) if (typeof x[f] === 'string') out[f] = x[f];
  if (x.status !== undefined) out.status = x.status;
  return out;
}

/**
 * 앞서 들인 가지에 데이터가 바꾸는 칸만. 글은 task.update 처럼 앞뒤 빈칸을 뺀 값으로 견준다. 데이터에 없는 칸은 그대로 둔다. 비운 칸과 AI 가
 * drop 으로 뺀 칸을 데이터로는 가를 수 없어서, 사람이 적은 글을 지우지 않는 쪽을 골랐다.
 */
function changedInput(c: TaskContent, x: PlanItem): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of TEXT_FIELDS) if (typeof x[f] === 'string' && x[f]!.trim() !== c[f]) out[f] = x[f];
  if (x.status !== undefined && x.status !== c.status) out.status = x.status;
  return out;
}

/**
 * 데이터로 가지를 만든다(plugin-guide 3.12절). 데이터의 뿌리는 place 의 가지 아래에 들고, 그 아래는 데이터의 차례대로 붙는다.
 * - append: 목표(뿌리) 아래. under: at 의 가지 아래. 바꾸기(replace)는 두지 않는다. 계획에 있던 질문과 답, 결과를 지우게 되기 때문이다.
 *   계획이 비어 있으면(append) 데이터의 뿌리 하나가 목표가 된다. 뿌리가 여럿이거나 목록이면 거절한다.
 * - 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은 새로 만들지 않고 그 가지에서 바뀐 칸만 task.update 로 고친다. 자리는 그대로 둔다.
 * - 나무 옆의 deps 는 양 끝이 이번에 들였거나 앞서 들인 가지일 때만 dep.add 로 더한다. 계획의 규칙(순환, 조상과 자손)으로 거절된 것은 들이기 전체를
 *   거절하지 않고 까닭과 함께 dropped 에 적는다. 같은 의존이 이미 있으면 데이터에 설명이 있고 다를 때만 dep.update 로 고친다.
 */
function importData(s: S, input: { data: ExchangeData; instructions?: { place?: { mode: string; at?: string }; options?: Record<string, unknown> } }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'tree' && d.shape !== 'list') throw new Reject('INVALID_INPUT', `The plan takes tree or list data, not ${d.shape}`);
  const tree = d.shape === 'tree';
  const roots: PlanItem[] = tree ? (d.roots as PlanItem[]) : (d.items as PlanItem[]).map((x) => ({ id: x.id, title: x.title, ...taskInput(x) }));
  const mode = input.instructions?.place?.mode ?? 'append';
  const imported = ctx?.imported ?? {};
  const st = stepper(s);
  const top = rootOf(s);
  let anchor: string | null;
  if (mode === 'under') {
    const at = input.instructions?.place?.at;
    if (typeof at !== 'string' || s.records[at]?.type !== 'task') throw new Reject('INVALID_INPUT', `place.at must be a branch id of this plan${typeof at === 'string' ? `; ${at} is not` : ''}`);
    anchor = at;
  } else if (top) anchor = top.id;
  else if (!tree) throw new Reject('INVALID_INPUT', 'The plan is empty. Write the goal first (task.add without parent), then import the list under it');
  else if (roots.length !== 1) throw new Reject('INVALID_INPUT', `The plan is empty, so the one root of the data becomes the goal of the plan, but the data has ${count(roots.length, 'root', 'roots')}. Select one subtree with select, or write the goal first`);
  else anchor = null;

  // 앞서 들인 항목이 만든 가지. 같은 가지를 두 항목이 쓰지 않는다
  const items = flatItems(roots);
  const kept = new Map<string, string>();
  const taken = new Set<string>();
  for (const x of items) {
    const rec = imported[x.id];
    if (rec && !taken.has(rec) && s.records[rec]?.type === 'task') {
      kept.set(x.id, rec);
      taken.add(rec);
    }
  }
  const ids: Record<string, string> = {};
  let added = 0;
  let updated = 0;
  const put = (x: PlanItem, parent: string | null) => {
    const rec = kept.get(x.id);
    let at: string;
    if (rec) {
      const change = changedInput(task(st.state, rec), x);
      if (Object.keys(change).length) {
        st.run('task.update', { task: rec, ...change }, x.id);
        updated += 1;
      }
      at = rec;
    } else {
      at = st.run('task.add', { ...(parent !== null ? { parent } : {}), ...taskInput(x) }, x.id);
      added += 1;
    }
    ids[x.id] = at;
    for (const k of x.children ?? []) put(k, at);
  };
  for (const r of roots) put(r, anchor);

  // 의존. 거절의 까닭에 든 임시 이름은 데이터 항목 id 로 바꿔 적는다(AI 는 데이터의 id 로 생각한다)
  const dropped: ExchangeNote[] = [];
  const taskOf = (item: string): string | null => {
    if (ids[item] !== undefined) return ids[item];
    const rec = imported[item];
    return rec && st.state.records[rec]?.type === 'task' ? rec : null;
  };
  const itemOf = new Map(Object.entries(ids).filter(([, rec]) => rec.startsWith('$')).map(([item, rec]) => [rec, item]));
  const named = (text: string) => text.replace(/\$~\d+\.\d+/g, (t) => (itemOf.has(t) ? `item ${itemOf.get(t)}` : t));
  let linked = 0;
  if (tree && Array.isArray(d.deps)) {
    let away = 0;
    const refused: string[] = [];
    for (const x of d.deps as Array<{ from?: unknown; to?: unknown; note?: unknown }>) {
      if (typeof x?.from !== 'string' || typeof x?.to !== 'string') {
        refused.push('from and to must be data item ids');
        continue;
      }
      const a = taskOf(x.from);
      const b = taskOf(x.to);
      if (!a || !b) {
        away += 1;
        continue;
      }
      const note = typeof x.note === 'string' ? x.note : '';
      const twin = all(st.state, 'dep').find((r) => (r.content as DepContent).from === a && (r.content as DepContent).to === b);
      try {
        if (!twin) st.run('dep.add', { from: a, to: b, note });
        else if (note.trim() !== '' && note.trim() !== (twin.content as DepContent).note) st.run('dep.update', { dep: twin.id, note });
        else continue;
        linked += 1;
      } catch (e) {
        if (!(e instanceof Reject)) throw e;
        refused.push(`${x.from} to ${x.to}: ${named(e.message)}`);
      }
    }
    if (away) dropped.push({ what: 'dependencies', count: away, note: 'An end is not in this import or an earlier import from the same screen' });
    if (refused.length) {
      const more = refused.length > 3 ? `; and ${refused.length - 3} more` : '';
      dropped.push({ what: 'dependencies', count: refused.length, note: `Not added by the dependency rules of the plan: ${refused.slice(0, 3).join('; ')}${more}` });
    }
  }

  const where = anchor === null ? 'with the one root as the goal of the plan' : `under ${label(s, anchor)}`;
  const parts = [`Imported ${count(items.length, 'item', 'items')} into the plan ${where}: ${count(added, 'new branch', 'new branches')}`];
  if (kept.size) parts.push(`${count(kept.size, 'branch', 'branches')} imported before kept in place (${updated} updated)`);
  if (linked) parts.push(`${count(linked, 'dependency', 'dependencies')} added or updated`);
  return { changes: st.changes, summary: `${parts.join(', ')}.`, dropped, ids };
}

const TASK_SPECS: Record<string, ImportFieldSpec> = {
  title: { type: 'text', required: true, about: 'Branch name' },
  aim: { type: 'text', about: 'What the branch should achieve' },
  conditions: { type: 'text', about: 'Conditions to keep' },
  method: { type: 'text', about: 'The chosen method and a short reason' },
  status: { type: 'text', values: ['todo', 'doing', 'done'], about: 'Progress. todo if left out' },
};
const UNDER_SPEC = { about: 'Under the branch given in at', at: 'required' as const };
const KEPT_NOTE = 'Items imported before from the same screen are updated in place instead of added again; fields the data does not carry stay as they are';
const NOT_IMPORTED = "Questions, answers and results are not imported (an answer is the person's decision in the plan where it was made), so they are listed in dropped";

const DATA: DataDeclaration = {
  exports: { shape: 'tree', summary: 'The plan: the goal, or the picked branches as roots, each with everything under it, its questions and results, and the dependencies between the exported branches', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'tree',
      summary: `Each item becomes a branch under its parent; the roots of the data go under the place. ${KEPT_NOTE}. ${NOT_IMPORTED}`,
      fields: TASK_SPECS,
      extras: {
        deps: 'Dependencies between items: [{ from, to, note? }]. from waits for to (from needs the result of to first); from and to are data item ids. One is added only when both ends are imported now or were imported before from the same screen. One the plan refuses (a cycle, or ends that are ancestor and descendant) is left out and listed in dropped with the reason',
      },
      place: {
        append: { about: 'Under the goal (the root). If the plan is empty, the one root of the data becomes the goal' },
        under: UNDER_SPEC,
      },
      example: { place: { mode: 'under', at: 't3' } },
    },
    {
      shape: 'list',
      summary: `Each item becomes a branch, in order. ${KEPT_NOTE}`,
      fields: TASK_SPECS,
      place: { append: { about: 'Under the goal (the root). The plan must have one' }, under: UNDER_SPEC },
      example: { place: { mode: 'append' } },
    },
  ],
};

const AI_GUIDE = [
  'This screen is Task Tree. The person sets the outline (the goal and conditions at the root), you break it down into branches of an action plan, and you attach questions only where the person needs to decide.',
  'Write what you write into the work (names, aims, conditions, methods, questions, options, results) in the language the person uses.',
  'Write the goal and conditions the person gave into the root title, aim and conditions, as you understood them. The person checks your understanding on the screen.',
  'Decide the details of how to reach a settled goal yourself. Write the method and a short reason in method, then go ahead. Do not ask about what you can learn by reading material or by testing; make a research or test branch for it instead.',
  'Ask with question.add only when the plan depends on the person\'s taste, goal or limits. With the question, give why (the reason you cannot decide it yourself), options, recommend, impact (what changes depending on the answer) and blocks (branches waiting for the answer). Do not write only "What should I do?". A question about a fact only the person knows takes no options, and then no recommend either.',
  'Do not go ahead on a waiting branch with a made-up answer. Meanwhile, work on other branches that do not depend on it.',
  'When the person answers in the conversation, put the answer into the tree with question.answer and fix the affected branches in the same request. Do not leave the answer only in the conversation. When the person says "you decide", set delegated to true and write the chosen option (choice) and your reason (text). A question the person left to you on the screen with "AI may decide" is yours to decide.',
  'Do not ask an answered question again. If the goal above or the grounds change and it needs a new decision, write what changed in the reason of question.reopen. Keep answered questions; do not remove them.',
  'Nesting is not the order of work. Being higher does not mean doing it first. When a branch needs the result of another branch, connect them with dep.add. Do not copy the same work into two branches.',
  'Options are not sub-tasks. Showing options side by side does not mean doing both. Make branches only for the work of the chosen option.',
  'status is todo, doing or done. It is progress information, not approval. Connect the result of the work to its branch with result.add and write in check whether it matches the intent: meets means it matches, partial means only part is done (write what is left in note), differs means it differs from the intent, and unchecked means not checked yet. Even when all sub-branches are done, check that the aim of the branch above is met before setting it to done.',
  'When a goal above changes, check the plan below again, and tell the person in your reply which branches you changed and which you kept. The core makes the change history from your operations. If the person edits a goal directly and it conflicts with an earlier answer, follow the new wording and write in method which answer changed and how. Do not ask again in this case. The person can add, move and remove branches at any time. Do not hold on to the breakdown you first made.',
  'You may also edit fields the person wrote (conditions, names, words added to an answer) to settle conflicts between them or to apply the person\'s answer. Do not change the meaning, and tell the person you edited them. Do not make edits that only change the person\'s words into your own style. The person can see the text before your change until it is settled, so they can undo it.',
  'Changes by the person are not merged into the tree until you send your next request; they are in the "changes by other participants" list of the read. If the person\'s answer (Answered) or a goal edit is there, that is the current answer and goal. Do not ask again even if the tree still shows "no answer".',
  'If the same work has an instance of another plugin, do not copy an item from that screen. Use link.add with its record id and its current name (label). To read that item, read that instance with read_concept.',
  'If the plan needs to change while you work in another plugin, leave a core memo that points to the branch, and edit it after the person switches to this screen.',
  'This tree is a plan and the grounds for decisions that you review together. Do not write every step of your thinking. For a narrowed read, use a branch id as scope. scope also takes the ids of questions, options and results, in one mixed list, and core.link.add can point to the same ids.',
  'Task Tree can also play by itself. A playback sequence is a list of steps (unfold, fold, move the view, wait) over a picture of the outline, and it is saved as a moving SVG file to put in a slide. The picture shows only the branches, indented as on the screen: one box per branch with its status mark and name, the goal as a dark box, an amber "? n" mark for questions waiting for an answer, and "+n" in a folded branch for the branches hidden under it. Questions, options, results, dependencies and links to other screens are not drawn.',
  'In a sequence, "node" and the ids in "folded" are branch ids. Folding a branch hides the branches under it, and folding a branch without branches under it does nothing. Layout units start at the top left of the goal (0, 0); the picture grows to the right and down.',
  'The person records on the screen: the record button, then expanding and collapsing branches and the focus icon on a branch, which moves the view to that branch and what is shown under it. You read the recording with read_selection and write a playback sequence with sequence.add so that it plays smoothly. Where a box of a recording covers a branch and what is shown under it, use the target { "node": id, "with": "branch" } instead. You can also write a sequence from the words of the person alone. Change a sequence with sequence.update, giving only the fields that change. Keep the recording unless the person asks you to remove it. A full read lists the playback sequences and the recordings.',
  'When the person wants a moving picture, tell them how to record it: the round record button on the screen records the branches they expand and collapse and the focus icon they press on a branch, and pressing it again stops and sends the recording to you. They can also tell you the order in words. When the person wants the file, save it yourself with save_output and the view { "sequence": id } (add "transparent": true for no background). Then tell the person that it is in the Saved files list of the Outputs tab, where they can download it or put it in a slide. The person can also save it with the save button of the playback sequence on the screen. Add "transparent": true to the view for an SVG with no background, so that it sits on the slide or page behind it; leave it out for a white background.',
  'How to read this screen: read the plan with read_concept. That text has everything: branches, status, questions and answers, dependencies, results, links, playback sequences and recordings. The picture shows only branch names and status marks, and its layout is automatic, so do not read the image after ordinary edits. Use read_image only to check a playback sequence after you write or change it (view { "sequence": id } shows its last picture), or when the person asks how the picture or a saved file looks; without sequence it shows the whole plan unfolded. For a large plan, read one branch with a branch id as scope. Read a recording with read_selection.',
  'Moving data to and from other screens: export_data gives a tree of branches with title, aim, conditions, method, status, questions (with options and answers) and results, and deps beside it (dependencies whose two ends are exported). import_data takes a tree or a list whose items have this plan\'s fields: title (required), aim, conditions, method and status (todo, doing or done), and deps beside a tree (from and to are data item ids). Give map for a field with another name (such as name or label to title) and values or else for other status words. Place the items under the goal (append) or under a branch id given in at (under); an empty plan takes one root as its goal. Questions, answers and results are not imported, because an answer is the person\'s decision in the plan where it was made; ask the person again in this plan when it needs a decision. Importing again from the same screen updates the branches made before in place instead of adding new ones.',
].join(' ');
// 재생 순서의 안내 글(공통 모듈)은 모든 화면이 같은 글을 그대로 넣는다
const FULL_GUIDE = `${AI_GUIDE}\n\n${SEQUENCE_GUIDE}`;
const TRANSPARENT_VIEW = 'true for an SVG with no background, so that it sits on the slide or page behind it. Leave it out for a white background';

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Task Tree',
  aiGuide: FULL_GUIDE,
  data: DATA,
  views: [
    {
      summary: 'The moving SVG of one playback sequence. A still image cannot play, so read_image shows the last picture of the sequence. Without view the output is the whole plan, every branch unfolded.',
      input: { sequence: 'Playback sequence id', transparent: TRANSPARENT_VIEW },
      example: { sequence: 'sq1' },
    },
    {
      summary: 'The still picture of the whole plan, every branch unfolded, with no background.',
      input: { transparent: TRANSPARENT_VIEW },
      example: { transparent: true },
    },
  ],
  markGuide: 'Text fields are plain text. Do not use marks inside text. To mention another branch, write its id in the text like (t3), or connect it with dep.add. For something created in the same request, give it a $name with "as" and point to it from the input of another operation.',
  operations: [
    {
      op: 'task.add',
      input: { parent: 'Parent branch id or $name. Leave out only when making the root (the goal)', after: 'Id of the sibling before. null for the front, leave out for the end', title: 'Name', aim: 'What it should achieve', conditions: 'Conditions to keep', method: 'Chosen method and a short reason', status: 'todo, doing, done (todo if left out)' },
      summary: 'Makes a branch. There is only one root',
      example: [
        { op: 'task.add', as: '$goal', input: { title: 'Let developers add and share concept screens', conditions: 'Publish only after the stage 4 test' } },
        { op: 'task.add', input: { parent: '$goal', title: 'Make it possible to build plugins', method: 'Follow the 032 contract, because it is already settled' } },
      ],
    },
    { op: 'task.update', input: { task: 'Branch id', title: 'Name', aim: 'What it should achieve', conditions: 'Conditions', method: 'Method and reason', status: 'todo, doing, done' }, summary: 'Edits only the given fields. Empty text clears the field. The id stays the same when the name changes' },
    { op: 'task.move', input: { task: 'Branch id', parent: 'New parent branch id', after: 'Id of the sibling before. null for the front, leave out for the end' }, summary: 'Moves under another parent or within the same parent. The id stays the same' },
    { op: 'task.remove', input: { task: 'Branch id' }, summary: 'Removes the branch and everything below it, with its questions, results, links to other screens and connected dependencies. The root cannot be removed' },
    { op: 'dep.add', input: { from: 'Id of the waiting branch', to: 'Id of the branch needed first', note: 'Why it is needed' }, summary: 'from needs the result of to. This is the only way to show the order of work' },
    { op: 'dep.update', input: { dep: 'Dependency id', note: 'Why it is needed' }, summary: 'Edits only the note of a dependency. If the ends change, use dep.remove and dep.add' },
    { op: 'dep.remove', input: { dep: 'Dependency id' }, summary: 'Removes a dependency' },
    {
      op: 'question.add',
      input: { task: 'Id of the branch to attach to', text: 'What to ask', why: 'Why you cannot decide it yourself', impact: 'What changes depending on the answer', options: '[{ title, detail }] options. Leave out for a question about a fact only the person knows', recommend: 'Position of the recommended option (from 0)', blocks: 'List of ids of branches waiting for the answer (the attached branch if left out)' },
      summary: 'Attaches a question and options where the person needs to decide',
      example: { op: 'question.add', input: { task: 't3', text: 'How far should sharing go?', why: 'Whether to run a hosting space is a business decision for rawdev', impact: 'The number of branches under t3 and the server work', options: [{ title: 'Share install files', detail: '2 tasks' }, { title: 'Also provide search and a hosting space', detail: 'Needs a server and a review process' }], recommend: 0 } },
    },
    { op: 'question.update', input: { question: 'Question id', text: 'What to ask', why: 'Reason', impact: 'What changes', recommend: 'Position of the option (from 0) or option id, null to remove', blocks: 'List of waiting branch ids' }, summary: 'Edits a question' },
    { op: 'question.answer', input: { question: 'Question id', choice: 'Chosen option id', text: 'A direction written by the person or words added to the answer; for a question left to you, your reason', delegated: 'true if the person left it to you with "you decide"' }, summary: 'Writes the answer into the tree. Also use it for answers the person gave in the conversation' },
    { op: 'question.reopen', input: { question: 'Question id', reason: 'What changed' }, summary: 'Clears the answer and asks again. The old answer stays in the history' },
    { op: 'question.remove', input: { question: 'Question id' }, summary: 'Removes the question and its options. As a rule, keep answered questions' },
    { op: 'option.add', input: { question: 'Question id', after: 'Id of the option before', title: 'Name', detail: 'Difference and amount of work' }, summary: 'Adds an option' },
    { op: 'option.update', input: { option: 'Option id', title: 'Name', detail: 'Difference and amount of work' }, summary: 'Edits an option' },
    { op: 'option.remove', input: { option: 'Option id' }, summary: 'Removes an option. The option chosen as the answer cannot be removed before asking again' },
    { op: 'result.add', input: { task: 'Branch id', text: 'What was done and where it is', artifact: 'Output id (optional)', check: 'unchecked, meets, partial, differs', note: 'If partial or different, what is left or what differs' }, summary: 'Connects the result of the work to the branch' },
    { op: 'result.update', input: { result: 'Result id', text: 'Result', artifact: 'Output id', check: 'unchecked, meets, partial, differs', note: 'Note' }, summary: 'Edits a result and its check' },
    { op: 'result.remove', input: { result: 'Result id' }, summary: 'Removes a result' },
    { op: 'link.add', input: { task: 'Branch id', record: 'Record id in another screen (for example s3)', label: 'Current name of that item', note: 'Why it points there' }, summary: 'Points to an item in another screen by id, without copying it' },
    { op: 'link.remove', input: { link: 'Link id' }, summary: 'Removes a link' },
    {
      op: 'sequence.add',
      input: {
        name: `Short name. Up to ${MAX_NAME} characters. A numbered name if left out`,
        start: 'The picture at the start: { "folded": [branch ids], "view": target }. Nothing folded and "all" if left out',
        steps: 'List of steps, as the guide for playback sequences says. "node" is a branch id',
        loop: 'true to play again from the start. false if left out',
        hold: 'With loop, seconds to rest on the last picture. 2 if left out',
        recording: 'Recording id. Turns that recording into steps as it is, without refining. Do not give start and steps with it',
        width: `Width of the moving picture in pixels. ${TP_SIZE.width} if left out`,
        height: `Height of the moving picture in pixels. ${TP_SIZE.height} if left out`,
      },
      summary: 'Writes a playback sequence: the outline unfolds, folds and moves the view by itself in this order. A step whose branch does not exist is skipped and reported',
      example: [
        {
          op: 'sequence.add',
          input: {
            name: 'Goal first',
            start: { folded: ['t1'], view: { node: 't1', with: 'node' } },
            steps: [
              { do: 'wait', seconds: 1 },
              { do: 'unfold', node: 't1' },
              { do: 'view', target: 'all', together: true },
              { do: 'wait', seconds: 2 },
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
      input: { name: 'Short name. A numbered name if left out', start: 'The picture when recording started: { "folded": [branch ids], "view": target }', events: 'What the screen wrote: [{ "at": milliseconds, "do": "unfold" | "fold", "node": branch id } | { "at": milliseconds, "do": "view", "box": { "x", "y", "w", "h" } }]' },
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

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations in describe_document` };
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
  describeSelection: (state, input) => describeSelection(state, input),
  renderOutput: (state, req) => renderOutput(state, req),
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Task Tree does not make outputs. Make the output in the screen that does that work, then connect it with result.add' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    const candidates = text === ''
      ? []
      : all(state, 'task').sort(byIdNumber)
        .filter((t) => {
          const title = (t.content as TaskContent).title;
          return title !== '' && (text.includes(title) || title.includes(text));
        })
        .map((t) => ({ id: t.id, label: resolveLabel(state, t.id), why: 'The selected text overlaps the branch name' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    return r ? { found: true, label: resolveLabel(state, r.id) } : { found: false };
  },
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
