// AI Agents 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(AI Discussion 의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작, 선택은 코어의 실제 Reads, Engine, ConceptScreens 가 답한다. 버튼의 누름은 화면이 단 처리기를 그대로 부른다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { OperationStep } from '@aic/protocol';
import { ok, world } from '../../../tests/conformance/helpers.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { runner } from '../../../tests/conformance/helpers.ts';
// @ts-expect-error 형이 없는 확인용 파일이다
import { askOf, LEAD, member, textPlan } from '../check/plans.mjs';
import { agent } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
class FakeNode {}
/** 마지막에 커서를 받은 칸 */
let focused: unknown = null;
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  title = '';
  textContent = '';
  value = '';
  className = '';
  scrolled = 0;
  style: Record<string, string> = {};
  scrollHeight = 40;
  classList = { add() {}, remove() {}, toggle() {} };
  constructor(public tag: string) { super(); }
  get tagName() { return this.tag.toUpperCase(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k.startsWith('data-')) this.dataset[k.slice(5)] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  querySelector(sel: string): FakeEl | null {
    const m = /^\[data-(\w+)="(.*)"\]$/.exec(sel);
    return m ? (findAll(this, (e) => e.dataset[m[1]] === m[2])[0] ?? null) : null;
  }
  querySelectorAll(tag: string): FakeEl[] { return findAll(this, (e) => e.tag === tag); }
  focus() { focused = this; }
  /** 크게 연 그림처럼 문서에서 바로 떼는 칸 */
  remove() { this.removed = true; }
  removed = false;
  clientWidth = 1000;
  clientHeight = 700;
  scrollIntoView() { this.scrolled += 1; }
}
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.children.map(text).join('') : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

type Any = Record<string, any>;
const say = (text: string, more: Any = {}): OperationStep => ({ op: 'run.say', input: { plan: 'pl1', text, ...more } });

/** 계획 하나를 쓰고 요청하고, 첫 단계까지 답한 작업의 화면. */
async function setup(t: TestContext, opts: { caps?: Record<string, unknown>; view?: { value: unknown }; empty?: boolean } = {}) {
  const w = await world('sqlite::memory:', [agent]);
  t.after(() => w.storage.close());
  const act = async (writer: Any, turn: Any | null, steps: OperationStep[]) => ok(await w.apply({ ...w.ai, writer, ...(turn ? { turn } : {}) } as unknown as typeof w.ai, await w.latest(), steps));
  if (!opts.empty) {
    await act(LEAD, null, [{ op: 'plan.write', as: '$p', input: textPlan() }]);
    const snap = await w.tx(async (x) => pluginSnapshot(await w.engine.history.view(x, w.ai.participant)));
    const ask = askOf((runner.call(agent, 'project', [snap, null, []]) as Any).text);
    await act(LEAD, ask, [say('Opening')]);
    await act(member('Writer'), { do: 'answer' }, [say('Note v1', { outcome: 'done' })]);
    await act(LEAD, { do: 'give', to: ['Critic', 'Judge'], members: ['Writer', 'Critic', 'Judge'] }, [say('Check it')]);
  }
  const screens = new ConceptScreens(w.engine, w.reads);
  const view = opts.view ?? { value: null };
  const calls: Array<{ method: string; params: any; result: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const parent: Record<string, unknown> = {};
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let n = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human, null, null, { forScreen: true })), renderToken: `t${(n += 1)}` }),
    capabilities: async () => ({ edit: true, conceptSelection: true, conceptPick: true, viewState: true, ...(opts.caps ?? {}) }),
    shareSelection: (p) => screens.shareSelection(w.human, null, p),
    setPick: (p) => screens.setPick(w.human, null, p),
    readViewState: async () => ({ ok: true, value: JSON.parse(JSON.stringify(view.value)) }),
    saveViewState: async (p) => { view.value = JSON.parse(JSON.stringify(p.value)); return { ok: true, saved: true }; },
    applyOperation: async (req) => w.engine.apply({ ...w.human, writer: { kind: 'human', name: 'Person' } } as never, { requestId: `ui-${(n += 1)}`, ...req }),
  };
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') return void posted.push(msg);
    const answer = answers[msg.method];
    assert.ok(answer, `화면이 모르는 부름 ${msg.method} 을 보냈다`);
    last = answer(msg.params).then(
      (result) => { calls.push({ method: msg.method, params: msg.params, result }); listener!({ source: parent, data: { aic: 1, id: msg.id, result } }); },
      (err: Error) => listener!({ source: parent, data: { aic: 1, id: msg.id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const onDocument = new Map<string, (e: unknown) => void>();
  const root = { lang: '', style: {} as Record<string, string> };
  const body = new FakeEl('body');
  const env = vm.createContext({
    parent, Node: FakeNode, CSS: { escape: (x: string) => x }, setTimeout: () => 0, clearTimeout: () => {}, console, TextEncoder, Date,
    document: {
      documentElement: root, body, activeElement: null, addEventListener: (type: string, fn: (e: unknown) => void) => { onDocument.set(type, fn); },
      getElementById: (id: string) => { if (!els.has(id)) els.set(id, new FakeEl('div')); return els.get(id); },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; }, removeEventListener: () => {} },
  });
  vm.runInContext(SCRIPT, env);
  const stage = els.get('stage')!;
  const settle = async () => { for (let i = 0; i < 20; i += 1) { await last; await new Promise((r) => setImmediate(r)); } };
  const send = async (data: Record<string, unknown>) => { listener!({ source: parent, data: { aic: 1, ...data } }); await settle(); };
  await vm.runInContext('refresh()', env);
  await settle();
  const desk = (id: string) => findAll(stage, (e) => e.dataset.target === id)[0];
  const button = (label: string) => findAll(stage, (e) => e.tag === 'button' && text(e) === label)[0];
  const press = async (label: string) => { const b = button(label); assert.ok(b, `[${label}] 이 없다`); await b.handlers.get('click')!({}); await settle(); };
  const click = async (id: string, keys: Record<string, boolean> = {}) => { stage.handlers.get('click')!({ target: { closest: (sel: string) => (sel === '[data-target]' ? desk(id) : null) }, ...keys }); await settle(); };
  const field = () => findAll(stage, (e) => e.tag === 'textarea')[0];
  const type = (value: string) => field().handlers.get('input')!({ target: Object.assign(field(), { value }) });
  return { w, stage, env, send, settle, desk, press, button, click, field, type, calls, posted, view, of: (m: string) => calls.filter((c) => c.method === m), toast: () => els.get('toast')!.textContent, onDocument };
}
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000 - 5_000).toISOString();

test('책상 배치, 선, 고른 책상의 설명이 한 화면에 있다. 책상에는 역할, 단계의 번호와 제목, 상태가 있다', async (t) => {
  const s = await setup(t);
  assert.deepEqual(JSON.parse(JSON.stringify(s.posted.map((x) => x.event))), ['ready', 'rendered']);
  for (const id of ['rl1', 'rl2', 'rl3', 'rl4', 'me']) assert.ok(s.desk(id), id);
  assert.match(text(s.desk('rl2')), /^Writerworks1\. Write the note, done/);
  assert.match(text(s.desk('rl4')), /^Judgeevaluates[^]*2\. Check the numbers, working3\. Final evaluation, waiting/);
  assert.match(s.desk('rl3').className, /s-working/);
  assert.match(s.desk('rl4').className, /eval/);
  const lines = findAll(s.stage, (e) => e.tag === 'polyline');
  assert.ok(lines.length >= 4);
  assert.ok(lines.some((l) => /now/.test(l.getAttribute('class') ?? '')), '지금 넘어가는 선은 굵다');
  assert.ok(lines.some((l) => /back/.test(l.getAttribute('class') ?? '')));
  // 설명: 처음에는 일하는 책상이고, 누르면 그 책상이다
  assert.match(text(findAll(s.stage, (e) => e.className === 'detail')[0]), /^Critic/);
  await s.click('rl2');
  const detail = text(findAll(s.stage, (e) => e.className === 'detail')[0]);
  assert.match(detail, /^Writer[^]*1\. Write the note done[^]*GetsThe brief[^]*Done whenAbout 300 words/);
  assert.equal(s.of('setPick').at(-1)!.params.records[0], 'rl2', '고른 것을 알린다');
  assert.equal(s.of('applyOperation').length, 0, '고르기는 조작을 보내지 않는다');
  // 다시 그려도 같은 자리다
  const at = (id: string) => JSON.stringify(s.desk(id).style);
  const before = ['rl1', 'rl2', 'rl3', 'rl4', 'me'].map(at);
  await s.send({ event: 'change', rev: 'h99' });
  assert.deepEqual(['rl1', 'rl2', 'rl3', 'rl4', 'me'].map(at), before);
});

test('시간은 turns 알림의 since 에서 계산하고, 알림이 오기 전에는 적지 않는다. 빈 책상은 점선이다', async (t) => {
  const s = await setup(t);
  assert.doesNotMatch(text(s.stage), /min/);
  await s.send({ event: 'turns', state: 'running', waiting: ['Critic', 'Judge'], seats: [
    { name: 'Claude Code', lead: true, app: 'Claude Code', state: 'idle' },
    { name: 'Writer', app: 'Codex', state: 'idle' },
    { name: 'Critic', app: 'Claude Code', state: 'working', since: minutesAgo(12) },
    { name: 'Judge', app: null, background: true, state: 'quiet', since: minutesAgo(40) },
  ] });
  assert.match(text(s.desk('rl3')), /working, 12 minClaude Code$/);
  assert.match(text(s.desk('rl4')), /Pick an AI$/);
  assert.match(s.desk('rl4').className, /free/);
  assert.match(text(s.stage), /Running\. Judge: no news for 40 min\. Critic working, 12 min/);
  await s.send({ event: 'turns', state: 'running', waiting: [], seats: [{ name: 'Judge', app: 'Codex', background: true, state: 'quiet', since: minutesAgo(40) }, { name: 'Critic', app: 'Codex', state: 'stopped', since: minutesAgo(3) }] });
  assert.match(text(s.desk('rl4')), /no news for 40 minCodex, background$/);
  assert.match(text(s.desk('rl3')), /stopped, 3 minCodex$/);
  // 토론이 멈췄는데 끝나지 않은 단계는 멈춤이다
  await s.send({ event: 'turns', state: 'ended', waiting: [], seats: [] });
  assert.match(text(s.desk('rl3')), /Read as a new user, stopped/);
  assert.match(text(s.stage), /Stopped before the plan ended/);
});

test('말하는 칸: 도는 동안에는 의견이 되어 커서를 오래 쥐지 않고, 그 밖에는 고른 것과 함께 AI 에게 간다. 쓰던 글은 다시 그려도 남는다', async (t) => {
  const s = await setup(t);
  s.type('Mention the price');
  await s.send({ event: 'change', rev: 'h50' });
  assert.equal(s.field().value, 'Mention the price', '다시 그려도 남는다');
  assert.deepEqual(JSON.parse(JSON.stringify((s.view.value as Any).drafts)), [['pl1', 'Mention the price']], '보기 상태에도 둔다');
  await s.click('rl3');
  await s.send({ event: 'turns', state: 'running', waiting: ['Critic'], seats: [] });
  await s.press('Send');
  assert.deepEqual(JSON.parse(JSON.stringify(s.of('applyOperation')[0].params.steps)), [{ op: 'opinion.add', input: { plan: 'pl1', steps: ['review'], text: 'Mention the price' } }]);
  assert.equal(s.of('applyOperation')[0].result.ok, true, JSON.stringify(s.of('applyOperation')[0].result));
  assert.equal(s.field().value, '');
  // 한글을 조합하는 동안에는 다시 그리지 않는다
  s.field().handlers.get('compositionstart')!({});
  const node = s.field();
  await s.send({ event: 'change', rev: 'h51' });
  assert.equal(s.field(), node);
  s.field().handlers.get('compositionend')!({ target: Object.assign(s.field(), { value: '가' }) });
  await s.settle();
  // 도는 토론이 없으면 고른 책상과 함께 AI 에게 보낸다
  await s.send({ event: 'turns', state: 'none', waiting: [], seats: [] });
  s.type('Why two checks?');
  await s.press('Send');
  const shared = s.of('shareSelection')[0];
  assert.equal(shared.result.ok, true, JSON.stringify(shared.result));
  assert.deepEqual(JSON.parse(JSON.stringify([shared.params.said, shared.params.records])), ['Why two checks?', ['rl3']]);
});

test('한국어 화면과 빈 화면', async (t) => {
  const s = await setup(t, { caps: { language: 'ko' } });
  await s.send({ event: 'change', rev: 'h60' });
  assert.match(text(s.desk('rl2')), /^Writer작업1\. Write the note, 끝남/);
  assert.ok(s.button('목적과 규칙'));
  await s.press('목적과 규칙');
  assert.match(text(s.stage), /목적\(진행하는 AI 가 씀\)A launch note/);
  const none = await setup(t, { empty: true });
  assert.match(text(none.stage), /Nothing here yet\. Ask the AI to write a plan/);
});
