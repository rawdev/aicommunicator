// HTML 발표 화면(ui/index.html)의 여러 요소 고르기(0.5.0, html-slides.md 20절, rawdev 2026-11-26). 화면의 스크립트를 통째로 돌리고
// DOM 과 호스트만 바꿔 끼운다(HTML 디자인의 screen.test.ts 와 같은 방식). 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답하고,
// 선택 보내기와 고른 것 알리기는 가짜 호스트가 받는다. 안쪽 srcdoc 문서의 스크립트(agentMain)가 보낼 메시지는 시험이 대신 보낸다.
// 그 밖의 화면 동작은 check/core.check.mjs 가 실제 코어와 브라우저로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { htmlSlides } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  focused = 0;
  textContent = '';
  value = '';
  className = '';
  srcdoc = '';
  contentWindow: { postMessage: (m: any) => void } | undefined;
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  hasAttribute(k: string) { return this.attrs.has(k); }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  focus() { this.focused += 1; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.children.map(text).join('') : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

async function setup() {
  const w = await world('sqlite::memory:', [htmlSlides]);
  ok(await w.apply(w.human, w.first, [{ op: 'deck.start', input: { sample: 'light-lecture' } }]));
  const calls: Array<{ method: string; params: any }> = [];
  const toAgent: Array<Record<string, any>> = [];
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  const frameWindow = { postMessage: (m: Record<string, any>) => { toAgent.push(clone(m)); } };
  let frame: FakeEl | null = null;
  let selSeq = 0;
  let tokenSeq = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human, null, null, { forScreen: true })), renderToken: `t${(tokenSeq += 1)}` }),
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, conceptPick: true, output: ['html'] }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    reportMeasurement: async () => ({ ok: true }),
  };
  // 호스트에 보낸 알림(ready, rendered, show-clear 같은)
  const posted: Array<Record<string, unknown>> = [];
  parent.postMessage = (msg: Record<string, any>) => {
    if (typeof msg.method !== 'string') { posted.push(clone(msg)); return; }
    calls.push({ method: msg.method, params: clone(msg.params) });
    const id = msg.id;
    last = answers[msg.method](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const byId = (id: string) => {
    if (!els.has(id)) els.set(id, new FakeEl('div'));
    return els.get(id)!;
  };
  const body = Object.assign(new FakeEl('body'), { querySelectorAll: () => [] });
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      body,
      documentElement: { lang: 'en', style: { setProperty() {} } },
      getElementById: byId,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: (tag: string) => {
        const e = new FakeEl(tag);
        if (tag === 'iframe') { e.contentWindow = frameWindow; frame = e; }
        return e;
      },
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const get = (code: string) => clone(vm.runInContext(code, env));
  const settle = async () => {
    for (let i = 0; i < 30; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  const nonce = () => /"nonce":"([^"]+)"/.exec(frame!.srcdoc)?.[1] ?? '';
  const agent = async (msg: Record<string, unknown>) => {
    listener!({ source: frameWindow, data: { aicAgent: 1, nonce: nonce(), ...msg } });
    await settle();
  };
  const answerMeasure = async (boxes: Record<string, unknown>, slide: string) => {
    const req = toAgent.filter((m) => m.type === 'measure').at(-1);
    assert.ok(req, '측정 요청이 없다');
    const measured: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const k of req.keys) (boxes[k] ? (measured[k] = boxes[k]) : missing.push(k));
    await agent({ type: 'measured', req: req.req, m: { measured, missing, texts: {}, viewport: VP, slide } });
  };
  const press = async (root: FakeEl, label: string) => {
    const hit = findAll(root, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].handlers.get('click')!({});
    await settle();
  };
  /** 호스트가 보내는 알림(show, show-clear 같은)을 흉내 낸다. */
  const host = async (msg: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...msg } });
    await settle();
  };
  await settle();
  return { w, calls, posted, toAgent, run, get, settle, agent, answerMeasure, press, host, side: () => els.get('side')!, talk: () => els.get('talkBar')! };
}

const VP = { width: 1920, height: 1080, scale: 0.5 };
const box = (x: number, y: number, width = 400, height = 60) => ({ x, y, width, height });
const m = (slide: string, measured: Record<string, unknown>, texts: Record<string, string> = {}) => ({ measured, missing: [], texts, viewport: VP, slide });
const lastMarks = (t: Awaited<ReturnType<typeof setup>>) => t.toAgent.filter((x) => x.type === 'marks').at(-1)!.marks;

test('여러 요소: Shift 로 누르면 같은 페이지 안에서 더하고 빼며, 페이지와 번호를 지키고 하나가 남으면 element 다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  const hint = 'To pick several elements together, hold Shift or Ctrl (Cmd on a Mac) while you click or drag; clicking a picked element that way takes it out.';
  assert.ok(text(t.side()).includes(`With the keyboard, pick from the element list below. ${hint}`));
  assert.ok(text(findAll(t.talk(), (e) => e.tag === 'details')[0]).includes(hint));
  await t.agent({ type: 'pick', path: ['title', 'page'], m: m('sl1', { title: box(160, 380), page: box(0, 0, 1920, 1080) }, { title: 'Painting Landscapes with Light' }) });
  assert.deepEqual(lastMarks(t).picked, ['title']);
  await t.agent({ type: 'pick', add: true, path: ['subtitle', 'page'], m: m('sl1', { subtitle: box(160, 540), page: box(0, 0, 1920, 1080), title: box(160, 380) }, { subtitle: 'The basics of color and distance' }) });
  const p = t.get('selection.payload');
  assert.equal(p.format, 'aic.html-slides/selection-1');
  assert.equal(p.kind, 'elements');
  assert.equal(p.slide, 'sl1');
  assert.equal(p.number, 1);
  assert.deepEqual(p.elements, ['title', 'subtitle']);
  assert.deepEqual(p.paths, { title: ['title', 'page'], subtitle: ['subtitle', 'page'] });
  assert.deepEqual(Object.keys(p.measured), ['title', 'subtitle'], '감싼 구역의 값은 두지 않는다');
  assert.deepEqual(lastMarks(t), { slide: 'sl1', keys: ['title', 'subtitle'], labels: { title: 'h1 "Painting Landscapes with Light" title', subtitle: 'p "The basics of color and distance" subtitle' }, picked: ['title', 'subtitle'] });
  assert.match(text(t.talk()), /Picked: 2 elements on page 1 \(h1 "Painting Landscapes with Light", p "The basics of color and distance"\)\. Not sent to the AI yet\./);
  const s = text(t.side());
  assert.match(s, /Picked elements \(2, page 1\)h1 "Painting Landscapes with Light"p "The basics of color and distance"Edits below change only the last one picked\./);
  assert.ok(s.includes('Edit: p "The basics of color and distance" (subtitle)'), '직접 고치기는 마지막에 고른 요소');
  await t.press(t.talk(), 'Send to AI');
  const share = t.calls.find((c) => c.method === 'shareSelection')!;
  assert.deepEqual(share.params.records, ['sl1']);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(htmlSlides, 'describeSelection' as 'describe', [snap, { selection: share.params.payload }] as never) as any;
  assert.deepEqual(described.targets, ['title', 'subtitle']);
  assert.match(described.text, /Picked elements \(2, in the order picked\):\n {2}\[title\] h1 "Painting Landscapes with Light", text at that time "Painting Landscapes with Light"\. x 160, y 380, 400×60\n {2}\[subtitle\] p "The basics of color and distance", text at that time "The basics of color and distance"\. x 160, y 540, 400×60\nThe person picked these together\./);
  // 제목을 다시 더하며 누르면 빼서 부제 하나가 element 로 남는다. 모두 빼면 고른 것이 없다
  await t.agent({ type: 'pick', add: true, path: ['title', 'page'], m: m('sl1', { title: box(160, 380), page: box(0, 0, 1920, 1080), subtitle: box(160, 540) }) });
  const one = t.get('selection.payload');
  assert.equal(one.kind, 'element');
  assert.equal(one.element, 'subtitle');
  assert.deepEqual(one.path, ['subtitle', 'page']);
  assert.equal(t.get('selection.shared'), null);
  await t.agent({ type: 'pick', add: true, path: ['subtitle', 'page'], m: m('sl1', { subtitle: box(160, 540) }) });
  assert.equal(t.get('selection'), null);
  assert.equal(t.calls.filter((c) => c.method === 'setPick').at(-1)!.params, null);
  assert.equal(lastMarks(t), null);
});

test('여러 요소: 다른 페이지의 요소를 더하며 고르면 그 페이지에서 새로 고른다(슬라이드에서 누를 때와 목록에서 고를 때)', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  await t.agent({ type: 'pick', path: ['title', 'page'], m: m('sl1', { title: box(160, 380), page: box(0, 0, 1920, 1080) }) });
  await t.agent({ type: 'pick', add: true, path: ['subtitle', 'page'], m: m('sl1', { subtitle: box(160, 540), title: box(160, 380) }) });
  assert.equal(t.get('selection.payload.kind'), 'elements');
  // 2쪽으로 넘겨 그 페이지의 요소를 더하며 누른다. 안쪽 문서는 보이는 페이지의 요소만 재므로 앞 페이지의 요소는 missing 이다
  await t.agent({ type: 'slide', id: 'sl2' });
  await t.agent({ type: 'pick', add: true, path: ['heading', 'e1'], m: { ...m('sl2', { heading: box(120, 100), e1: box(0, 0, 1920, 1080) }), missing: ['title', 'subtitle'] } });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'element');
  assert.equal(p.slide, 'sl2');
  assert.equal(p.number, 2);
  assert.equal(p.element, 'heading');
  assert.deepEqual(p.path, ['heading', 'e1']);
  assert.deepEqual(lastMarks(t).slide, 'sl2');
  // 다시 1쪽의 요소를 요소 목록처럼 더하며 고르면 1쪽으로 가서 새로 고른다. 다른 페이지의 지금 고른 요소는 함께 재지 않는다
  void t.run("selectElement('start', true)");
  await t.settle();
  assert.deepEqual(t.toAgent.filter((x) => x.type === 'go').at(-1)!.id, 'sl1');
  assert.deepEqual(t.toAgent.filter((x) => x.type === 'measure').at(-1)!.keys, ['start', 'page']);
  await t.answerMeasure({ start: box(160, 700), page: box(0, 0, 1920, 1080) }, 'sl1');
  const q = t.get('selection.payload');
  assert.equal(q.kind, 'element');
  assert.equal(q.slide, 'sl1');
  assert.equal(q.element, 'start');
  // 같은 페이지에서는 요소 목록의 Shift 로 더하고, 지금 고른 요소도 함께 잰다
  const button = findAll(t.side(), (e) => e.tag === 'button' && e.attrs.has('style') && findAll(e, (c) => c.className === 'id' && text(c) === 'kicker').length > 0)[0];
  void button.handlers.get('click')!({ shiftKey: true });
  await t.settle();
  assert.deepEqual(t.toAgent.filter((x) => x.type === 'measure').at(-1)!.keys, ['kicker', 'page', 'start']);
  await t.answerMeasure({ kicker: box(160, 200), page: box(0, 0, 1920, 1080), start: box(160, 700) }, 'sl1');
  assert.deepEqual(t.get('selection.payload.elements'), ['start', 'kicker']);
  const current = findAll(t.side(), (e) => e.tag === 'button' && e.attrs.has('style') && e.attrs.get('aria-current') === 'true').map((e) => findAll(e, (c) => c.className === 'id').map(text).join());
  assert.deepEqual(current.sort(), ['kicker', 'start']);
});

test('여러 요소: 영역 뒤 Shift 로 누르면 목록으로 바꾸고, Shift 로 끌면 더하며, 발표 자료가 바뀐 뒤에는 새로 고른다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  const gap = { a: 'title', b: 'subtitle', direction: 'vertical', px: 28 };
  await t.agent({ type: 'area', rect: { x: 160, y: 500, width: 600, height: 40 }, candidates: [], gap, m: m('sl1', { title: box(160, 380), subtitle: box(160, 540) }) });
  await t.agent({ type: 'pick', add: true, path: ['start', 'page'], m: m('sl1', { start: box(160, 700), page: box(0, 0), title: box(160, 380), subtitle: box(160, 540) }) });
  const p = t.get('selection.payload');
  assert.equal(p.kind, 'elements');
  assert.deepEqual(p.elements, ['title', 'subtitle', 'start']);
  assert.equal(p.gap, undefined);
  assert.equal(p.area, undefined);
  assert.deepEqual(p.paths.title, ['title', 'page']);
  // Shift 로 끌면 걸친 요소를 더한다. 이미 고른 것은 빼지 않는다
  await t.agent({ type: 'area', add: true, rect: { x: 100, y: 150, width: 800, height: 300 }, candidates: ['kicker', 'title'], gap: null, m: m('sl1', { kicker: box(160, 200), title: box(160, 380), subtitle: box(160, 540), start: box(160, 700) }) });
  assert.deepEqual(t.get('selection.payload.elements'), ['title', 'subtitle', 'start', 'kicker']);
  // 발표 자료가 바뀌어 다시 그리면 더하며 눌러도 새로 고른다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'style.set', input: { element: 'title', property: 'font-size', value: '96px' } }]));
  await t.run('refresh()');
  await t.settle();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  await t.answerMeasure({ title: box(160, 380), subtitle: box(160, 560), start: box(160, 720), kicker: box(160, 200) }, 'sl1');
  await t.agent({ type: 'pick', add: true, path: ['start', 'page'], m: m('sl1', { start: box(160, 720), page: box(0, 0), title: box(160, 380), subtitle: box(160, 560), kicker: box(160, 200) }) });
  const q = t.get('selection.payload');
  assert.equal(q.kind, 'element');
  assert.equal(q.element, 'start');
  assert.equal(q.rev, await t.w.latest());
  assert.deepEqual(Object.keys(q.measured).sort(), ['page', 'start']);
});

test('AI 가 보인 곳(show): ready 에 supports 를 밝히고, 그 페이지로 넘겨 AI 색 둘레로 칠한다. 사람의 고른 것은 그대로이고 확대는 없다', async () => {
  const t = await setup();
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  await t.agent({ type: 'pick', path: ['title', 'page'], m: m('sl1', { title: box(160, 380), page: box(0, 0, 1920, 1080) }, { title: 'Painting Landscapes with Light' }) });
  const slides = t.get('concept.body.slides.map((s) => s.id)') as string[];
  assert.ok(slides.length >= 2);
  const deck = t.get('concept.body.deck.id') as string;
  const n = t.toAgent.length;
  await t.host({ event: 'show', id: 'p1', targets: [deck, slides[1], 'zz'], zoom: true });
  const after = t.toAgent.slice(n);
  assert.deepEqual(after.filter((x) => x.type === 'go').map((x) => x.id), [slides[1]], '보인 첫 페이지로 넘긴다');
  assert.equal(t.get('slideId'), slides[1]);
  assert.deepEqual(lastMarks(t).ai, [slides[1]], '페이지만 칠한다. 발표 자료 자체와 모르는 id 는 칠하지 않는다');
  assert.deepEqual(lastMarks(t).keys, ['title'], '사람의 고른 것은 그대로다');
  assert.equal(t.get('aiShow.placed'), true);
  assert.equal(t.calls.filter((c) => c.method === 'applyOperation').length, 0, '조작을 보내지 않는다');
  // 페이지 목록에도 따로 표시한다
  t.run('sideOpen = true; render()');
  const rows = findAll(t.side(), (e) => e.tag === 'li' && e.attrs.get('data-ai-show') === slides[1]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].className, 'ai-show');
  // 같은 id 는 무시하고, 사람이 다른 페이지로 넘긴 뒤 다시 그려도 다시 넘기지 않는다
  await t.agent({ type: 'slide', id: slides[0] });
  const k = t.toAgent.length;
  await t.host({ event: 'show', id: 'p1', targets: [slides[1]] });
  await t.agent({ type: 'ready', slide: slides[0], m: m(slides[0], {}) });
  assert.deepEqual(t.toAgent.slice(k).filter((x) => x.type === 'go'), []);
  assert.deepEqual(lastMarks(t).ai, [slides[1]], '다시 올린 안쪽 문서에도 알린다. 그 페이지를 볼 때 칠한다');
});

test('AI 가 보인 곳(show): 보인 페이지를 누르면 그대로, 다른 페이지를 누르면 지우고 호스트에 알린다. 호스트의 show-clear 는 그 id 일 때만 지운다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  const slides = t.get('concept.body.slides.map((s) => s.id)') as string[];
  const clears = () => t.posted.filter((x) => x.event === 'show-clear');
  await t.host({ event: 'show', id: 'p2', targets: [slides[0]] });
  await t.agent({ type: 'touch', slide: slides[0] });
  assert.equal(t.get('aiShow.id'), 'p2');
  assert.deepEqual(clears(), []);
  await t.agent({ type: 'touch', slide: slides[1] });
  assert.equal(t.get('aiShow'), null);
  assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 'p2' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
  assert.equal(lastMarks(t), null, '칠한 것을 지운다');
  await t.host({ event: 'show', id: 'p3', targets: [slides[0]] });
  await t.host({ event: 'show-clear', id: 'p2' });
  assert.equal(t.get('aiShow.id'), 'p3');
  await t.host({ event: 'show-clear', id: 'p3' });
  assert.equal(t.get('aiShow'), null);
  assert.equal(clears().length, 1, '호스트가 보낸 show-clear 는 되돌려 보내지 않는다');
});

test('AI 가 보인 곳(show): 발표 미리보기 중에는 넘기지도 칠하지도 않고 고르기로 돌아올 때 한다. 아직 모르는 페이지는 다시 읽은 뒤에 넘긴다', async () => {
  const t = await setup();
  await t.agent({ type: 'ready', slide: 'sl1', m: m('sl1', {}) });
  const slides = t.get('concept.body.slides.map((s) => s.id)') as string[];
  t.run("setMode('present')");
  const n = t.toAgent.length;
  await t.host({ event: 'show', id: 'p4', targets: [slides[1]] });
  assert.deepEqual(t.toAgent.slice(n).filter((x) => x.type === 'go'), [], '발표를 흔들지 않는다');
  assert.equal(lastMarks(t), null);
  assert.equal(t.get('aiShow.placed'), false);
  t.run("setMode('select')");
  assert.deepEqual(t.toAgent.slice(n).filter((x) => x.type === 'go').map((x) => x.id), [slides[1]]);
  assert.deepEqual(lastMarks(t).ai, [slides[1]]);
  // AI 가 방금 더한 페이지
  const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'slide.add', as: '$새', input: { layout: 'list' } }])).ids.$새 as string;
  const k = t.toAgent.length;
  await t.host({ event: 'show', id: 'p5', targets: [made] });
  assert.equal(t.get('aiShow.placed'), false, '아직 모르는 페이지다');
  await t.host({ event: 'change', rev: null });
  await t.agent({ type: 'ready', slide: slides[1], m: m(slides[1], {}) });
  assert.equal(t.get('aiShow.placed'), true);
  assert.deepEqual(t.toAgent.slice(k).filter((x) => x.type === 'go').map((x) => x.id).at(-1), made);
});
