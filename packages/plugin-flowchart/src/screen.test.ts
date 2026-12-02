// 순서도 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(마인드맵의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 가짜 호스트가 받는다.
// 실제 브라우저에서만 되는 것(그린 모양, 글자 너비, 휠)은 check/core.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import type { FlowLayout } from './layout.js';
import { flowchart } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  disabled = false;
  private ownText = '';
  // 실제 DOM 처럼 textContent 를 정하면 자식이 사라진다
  get textContent(): string { return this.children.length ? this.children.map(text).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  value = '';
  className = '';
  clientWidth = 1000;
  clientHeight = 700;
  classes = new Set<string>();
  classList = {
    add: (c: string) => { this.classes.add(c); },
    remove: (c: string) => { this.classes.delete(c); },
    toggle: (c: string, on?: boolean) => { if (on ?? !this.classes.has(c)) this.classes.add(c); else this.classes.delete(c); },
    contains: (c: string) => this.classes.has(c),
  };
  constructor(public tag: string) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  focus() {}
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.textContent : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

const RESET = [
  'flowchart TB',
  '  start([Start]) --> ask[/Enter email/]',
  '  ask --> found{Account exists?}',
  '  found -->|yes| send[Send reset link]',
  '  found -->|no| fail[Show an error]',
  '  fail -.->|try again| ask',
  '  send --> done([Done])',
].join('\n');

interface Opts { caps?: Record<string, unknown>; empty?: boolean }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', [flowchart]);
  if (!opts.empty) ok(await w.apply(w.human, await w.latest(), [{ op: 'flow.mermaid', input: { text: RESET } }]));
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  let selSeq = 0;
  let reqSeq = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, output: ['html', 'svg'], ...(opts.caps ?? {}) }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${(reqSeq += 1)}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    undo: async () => ({ ok: true }),
    redo: async () => ({ ok: true }),
    saveOutput: async (p) => {
      const snap = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
      const out = runner.call(flowchart, 'renderOutput' as 'describe', [snap, { format: p.format, revision: p.base }] as never) as any;
      return out.ok ? { ok: true, artifact: 'out1', output: 'out1', fileName: out.fileName } : { ok: false, ...out };
    },
  };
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
  const docHandlers = new Map<string, (e: unknown) => unknown>();
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      addEventListener: (type: string, fn: (e: unknown) => unknown) => { docHandlers.set(type, fn); },
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl(id === 'said' ? 'textarea' : 'div'));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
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
  const el = (id: string) => els.get(id)!;
  /** html 에 미리 있는 버튼(id 로 찾는다)을 누른다. */
  const click = async (id: string) => {
    assert.equal(el(id).disabled, false, `${id} 가 꺼져 있다`);
    void el(id).handlers.get('click')!({});
    await settle();
  };
  const ops = () => calls.filter((c) => c.method === 'applyOperation').map((c) => c.params.steps);
  const lay = () => get('lay') as FlowLayout;
  const nodeEl = (id: string) => findAll(el('world'), (e) => e.attrs.get('data-node') === id)[0];
  const edgeEl = (id: string) => findAll(el('world'), (e) => e.attrs.get('data-edge') === id)[0];
  const select = async (id: string, additive = false) => { run(`selectNode(${JSON.stringify(id)}, ${additive})`); await settle(); };
  const emit = async (d: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...d } });
    await settle();
  };
  /** 그림의 한 곳을 누르고 뗀다. on 은 누른 요소(data-node 나 data-edge 를 가진 것), 없으면 빈 곳이다. */
  const tap = async (on: FakeEl | null, opts2: { move?: number; ctrl?: boolean } = {}) => {
    const target = { closest: (sel: string) => (on && sel.includes('data-') ? on : null), tagName: 'path' };
    const canvas = el('canvas');
    canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 100, clientY: 100, target, ctrlKey: !!opts2.ctrl });
    if (opts2.move) canvas.handlers.get('pointermove')!({ clientX: 100 + opts2.move, clientY: 100 });
    canvas.handlers.get('pointerup')!({});
    await settle();
  };
  await emit({ event: 'change', rev: null });
  return { w, calls, posted, tokens, run, get, settle, el, click, ops, lay, nodeEl, edgeEl, select, emit, tap, docHandlers };
}

test('ready 에 rendered 를 밝히고, 그린 뒤 표를 돌려주며, 상자와 화살표와 화살표 이름을 그린다', async () => {
  const t = await setup();
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true });
  const rendered = t.posted.filter((p) => p.event === 'rendered');
  assert.equal(rendered.length, 1);
  assert.equal(t.tokens.get(rendered[0].token), await t.w.latest());
  const world = t.el('world');
  assert.deepEqual(findAll(world, (e) => e.attrs.has('data-node')).map((e) => e.attrs.get('data-node')), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  assert.deepEqual(findAll(world, (e) => e.attrs.has('data-edge')).map((e) => e.attrs.get('data-edge')), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6']);
  assert.deepEqual(findAll(world, (e) => e.attrs.has('data-label')).map((e) => text(e)), ['yes', 'no', 'try again']);
  // 종류가 모양과 색을 정한다. 되돌아가는 점선 화살표는 점선 꼴이다
  assert.match(t.nodeEl('n3').attrs.get('class')!, /^node k-decision$/);
  assert.match(t.nodeEl('n2').attrs.get('class')!, /^node k-io$/);
  assert.match(t.edgeEl('e5').attrs.get('class')!, /s-dotted/);
  assert.match(text(t.nodeEl('n3')), /Account exists\?/);
  // 상자 모양은 배치 계산의 path 다
  const box = findAll(t.nodeEl('n3'), (e) => e.attrs.get('class') === 'box')[0];
  assert.match(box.attrs.get('d')!, /^M[\d.]+ [\d.]+L/);
  assert.equal(t.el('empty').hidden, true);
  // 그림 전체가 보이게 맞춘다
  const v = t.get('view');
  assert.ok(v.k > 0 && v.k <= 1);
  assert.match(t.el('world').attrs.get('transform')!, /^translate\(/);
});

test('빈 순서도: 가운데에 한 줄 안내가 보이고, 저장과 방향 바꾸기는 꺼진다', async () => {
  const t = await setup({ empty: true });
  assert.equal(t.el('empty').hidden, false);
  assert.equal(text(t.el('empty')), 'Ask the AI to draw a flowchart');
  assert.equal(t.el('saveMenuBtn').disabled, true);
  assert.equal(t.el('saveBtn').disabled, true);
  assert.equal(t.el('dirBtn').disabled, true);
  assert.equal(t.el('world').children.length, 0);
});

test('고르기: 누르면 고르고 Ctrl 로 더하며 빈 곳을 누르면 풀리고, 끌면 그림만 옮겨지며, 고른 것의 이름과 들어오고 나가는 곳이 보인다', async () => {
  const t = await setup();
  await t.tap(t.nodeEl('n3'));
  assert.deepEqual([t.get('selNodes'), t.get('selEdges')], [['n3'], []]);
  assert.match(t.nodeEl('n3').attrs.get('class')!, / sel$/);
  const picked = text(t.el('picked'));
  assert.match(picked, /\(n3 found\) Account exists\?Kind: decision/);
  assert.match(picked, /From: \(n2 ask\) Enter email/);
  assert.match(picked, /To: \(n4 send\) Send reset link \(yes\), \(n5 fail\) Show an error \(no\)/);
  await t.tap(t.edgeEl('e5'), { ctrl: true });
  assert.deepEqual([t.get('selNodes'), t.get('selEdges')], [['n3'], ['e5']]);
  assert.match(text(t.el('picked')), /2 selected/);
  assert.match(findAll(t.el('world'), (e) => e.attrs.get('data-label') === 'e5')[0].attrs.get('class')!, /sel/);
  // 화살표만 누르면 노드는 풀린다
  await t.tap(t.edgeEl('e3'));
  assert.deepEqual([t.get('selNodes'), t.get('selEdges')], [[], ['e3']]);
  assert.match(text(t.el('picked')), /Arrow \(e3\) yes\(n3 found\) Account exists\? -> \(n4 send\) Send reset link/);
  // 끌면 그림이 옮겨지고 고른 것은 그대로다
  const before = t.get('view');
  await t.tap(t.nodeEl('n1'), { move: 40 });
  assert.equal(t.get('view').tx, before.tx + 40);
  assert.deepEqual(t.get('selEdges'), ['e3']);
  await t.tap(null);
  assert.deepEqual([t.get('selNodes'), t.get('selEdges')], [[], []]);
  assert.equal(t.el('picked').children.length, 0, '고른 것이 없으면 아무것도 그리지 않는다');
  // Esc 도 고른 것을 푼다
  await t.select('n2');
  t.docHandlers.get('keydown')!({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {} });
  assert.deepEqual(t.get('selNodes'), []);
});

test('고르기만 한 것: 고른 것이 바뀔 때마다 setPick 으로 알리고, 풀면 null 을 보내며, 호스트가 받지 않으면 부르지 않는다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  const picks = () => t.calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  assert.deepEqual(picks(), [], '고른 것이 없으면 부르지 않는다');
  await t.select('n3');
  const base = await t.w.latest();
  assert.deepEqual(picks(), [{ base, payload: { format: 'aic.flowchart/selection-1', rev: base, nodes: ['n3'], edges: [], labels: { n3: '(n3 found) Account exists?' } }, records: ['n3'] }]);
  t.run("selectEdge('e4', true)");
  await t.settle();
  assert.deepEqual(picks().at(-1).records, ['n3', 'e4']);
  assert.equal(picks().at(-1).payload.labels.e4, '(n3 found) Account exists? -> (n5 fail) Show an error: no');
  // 같은 것을 다시 그려도 또 부르지 않는다
  const n = picks().length;
  await t.click('fitBtn');
  assert.equal(picks().length, n);
  t.run('clearSelection()');
  assert.equal(picks().at(-1), null);
  // 논리가 고르기만 한 것도 같은 함수로 설명한다
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(flowchart, 'describeSelection' as 'describe', [snap, { selection: picks()[1].payload, redrawn: null, current: base }] as never) as any;
  assert.deepEqual(described.targets, ['n3', 'e4']);
  const off = await setup();
  await off.select('n3');
  assert.equal(off.calls.filter((c) => c.method === 'setPick').length, 0);
});

test('가리켜 말하기: 고르면 위쪽 칸이 뜨고, 보낸 내용은 그린 기준과 고른 것과 말이며, 고른 것이 없으면 순서도 전체에 대한 말이다', async () => {
  const t = await setup();
  assert.equal(t.el('quickTalk').hidden, true, '고른 것이 없으면 뜨지 않는다');
  await t.select('n5');
  assert.equal(t.el('quickTalk').hidden, false);
  // 위쪽 칸과 접힌 칸의 글은 하나다
  t.el('quickSaid').value = '  What if the email is wrong?  ';
  t.el('quickSaid').handlers.get('input')!({});
  assert.equal(t.el('said').value, '  What if the email is wrong?  ');
  t.el('quickSaid').handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
  await t.settle();
  const share = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  const base = await t.w.latest();
  assert.deepEqual(share, {
    base,
    role: 'change',
    said: 'What if the email is wrong?',
    payload: { format: 'aic.flowchart/selection-1', rev: base, nodes: ['n5'], edges: [], labels: { n5: '(n5 fail) Show an error' } },
    records: ['n5'],
  });
  assert.ok(t.posted.some((p) => p.event === 'rendered' && t.tokens.get(p.token) === base), '보낸 기준을 그렸다고 알렸다');
  assert.deepEqual([t.el('said').value, t.el('quickSaid').value], ['', '']);
  assert.match(t.el('sharedNote').textContent, /Last selection sent: sel1 \(1 selected, "What if the email is wrong\?"\)/);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(flowchart, 'describeSelection' as 'describe', [snap, { selection: share.payload, redrawn: null, current: base }] as never) as any;
  assert.match(described.text, /- \(n5\) fail \[process\] Show an error\. Comes from \(e4\) n3 found/);
  // 고른 것도 말도 없으면 보내지 않고, 말만 있으면 전체에 대한 말로 보낸다
  t.run('clearSelection()');
  const n = t.calls.filter((c) => c.method === 'shareSelection').length;
  await t.click('shareBtn');
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, n);
  await t.click('talkBtn');
  assert.equal(t.el('talkBox').hidden, false);
  assert.match(t.el('talkNote').textContent, /about the whole chart/);
  t.el('said').value = 'Make it shorter';
  await t.click('shareBtn');
  const whole = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  assert.deepEqual([whole.records, whole.payload.nodes, whole.payload.edges, whole.said], [[], [], [], 'Make it shorter']);
});

test('방향 바꾸기: 아이콘 하나로 위에서 아래와 왼쪽에서 오른쪽을 오가고 chart.update 로 보내며, 다시 맞춰 그린다', async () => {
  const t = await setup();
  assert.equal(t.el('dirBtn').attrs.get('aria-label'), 'Switch to left to right');
  assert.equal(t.el('dirBtn').attrs.get('title'), 'Switch to left to right');
  assert.equal(t.lay().direction, 'TB');
  await t.click('dirBtn');
  assert.deepEqual(t.ops().at(-1), [{ op: 'chart.update', input: { direction: 'LR' } }]);
  assert.equal(t.lay().direction, 'LR');
  assert.equal(t.el('dirBtn').attrs.get('aria-label'), 'Switch to top to bottom');
  const xs = ['n1', 'n2', 'n3'].map((id) => t.lay().nodes.find((n) => n.id === id)!.x);
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], '왼쪽에서 오른쪽으로 놓인다');
  assert.equal(t.get('viewTouched'), false, '방향을 바꾸면 전체를 다시 맞춘다');
  await t.click('dirBtn');
  assert.deepEqual(t.ops().at(-1), [{ op: 'chart.update', input: { direction: 'TB' } }]);
  // AI 가 BT 로 바꾸어도 다음 누름은 왼쪽에서 오른쪽이다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'chart.update', input: { direction: 'BT' } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.equal(t.el('dirBtn').attrs.get('aria-label'), 'Switch to left to right');
});

test('저장: 출력 형식에 svg 가 있을 때만 켜고 지금 기준으로 saveOutput 을 부르며, PNG 는 png 가 있을 때만 보인다', async () => {
  const t = await setup();
  assert.equal(t.el('savePngBtn').hidden, true);
  await t.click('saveMenuBtn');
  assert.equal(t.el('saveMenu').hidden, false);
  await t.click('saveBtn');
  assert.equal(t.el('saveMenu').hidden, true, '저장하면 닫힌다');
  assert.deepEqual(t.calls.find((c) => c.method === 'saveOutput')!.params, { base: await t.w.latest(), format: 'svg' });
  assert.match(t.el('toast').textContent, /Saved flowchart\.svg/);
  const png = await setup({ caps: { output: ['html', 'svg', 'png'] } });
  assert.equal(png.el('savePngBtn').hidden, false);
  await png.click('savePngBtn');
  assert.deepEqual(png.calls.find((c) => c.method === 'saveOutput')!.params, { base: await png.w.latest(), format: 'png', size: 2048 });
  const off = await setup({ caps: { output: ['html'] } });
  assert.equal(off.el('saveBtn').disabled, true);
  assert.match(off.el('saveNote').textContent, /only from the screen being edited now/);
});

test('간단한 화면: 도구는 위쪽 줄의 아이콘이고 이름은 title 과 aria-label 에 있으며, 접힌 칸은 하나만 열린다', () => {
  for (const id of ['fitBtn', 'zoomInBtn', 'zoomOutBtn', 'dirBtn', 'helpBtn', 'talkBtn', 'saveMenuBtn']) {
    const m = new RegExp(`<button type="button" class="btn icon" id="${id}" title="([^"]+)" aria-label="([^"]+)"`).exec(html);
    assert.ok(m && m[1] === m[2], `${id} 는 같은 title 과 aria-label 을 가진 아이콘 버튼`);
  }
  for (const id of ['helpBox', 'talkBox', 'saveMenu']) assert.match(html, new RegExp(`<div class="pop" id="${id}" hidden>`));
  assert.match(html, /\[hidden\] \{ display: none !important; \}/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3\.org)/);
});

test('접힌 칸: 하나를 열면 다른 것은 닫히고, 그림을 누르면 닫힌다', async () => {
  const t = await setup();
  await t.click('helpBtn');
  assert.equal(t.el('helpBox').hidden, false);
  assert.equal(t.el('helpBtn').attrs.get('aria-expanded'), 'true');
  await t.click('talkBtn');
  assert.deepEqual([t.el('helpBox').hidden, t.el('talkBox').hidden], [true, false]);
  await t.tap(null);
  assert.equal(t.el('talkBox').hidden, true);
});

test('읽기만 하는 보기: 방향 바꾸기와 말하기가 없고 선택을 보내지 못하며, 고르기와 이름 보기는 된다', async () => {
  const t = await setup({ caps: { edit: false, conceptSelection: false, conceptPick: true, output: undefined } });
  assert.equal(t.el('dirBtn').hidden, true);
  assert.equal(t.el('talkBtn').hidden, true);
  assert.equal(t.el('shareBtn').disabled, true);
  await t.select('n3');
  assert.match(text(t.el('picked')), /\(n3 found\) Account exists\?/);
  assert.equal(t.el('quickTalk').hidden, true);
  assert.equal(await t.run('toggleDirection()'), null);
  t.docHandlers.get('keydown')!({ key: 'z', ctrlKey: true, target: { tagName: 'DIV' }, preventDefault() {} });
  await t.settle();
  assert.equal(t.ops().length, 0);
  assert.equal(t.calls.filter((c) => ['setPick', 'undo', 'shareSelection'].includes(c.method)).length, 0);
  // 보기 탭에서는 호스트가 안내를 적으므로 화면 안에 겹쳐 적지 않는다
  assert.equal(t.el('readOnlyNote').hidden, true);
});

test('AI 의 아직 합쳐지지 않은 변경도 그리고 새 상자에 표시를 붙이며, 지워진 것은 고른 것에서 빠진다', async () => {
  const t = await setup();
  await t.select('n5');
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [
    { op: 'node.add', as: '$log', input: { kind: 'database', label: 'Audit log', key: 'log' } },
    { op: 'edge.add', input: { from: 'send', to: '$log' } },
    { op: 'node.remove', input: { node: 'fail' } },
  ]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.match(t.nodeEl('n7').attrs.get('class')!, /others/);
  assert.equal(findAll(t.nodeEl('n7'), (e) => e.attrs.get('class') === 'new-dot').length, 1);
  assert.equal(t.nodeEl('n5'), undefined);
  assert.deepEqual(t.get('selNodes'), []);
  assert.match(t.edgeEl('e7').attrs.get('class')!, /others/);
  const rendered = t.posted.filter((p) => p.event === 'rendered');
  assert.equal(t.tokens.get(rendered.at(-1)!.token), await t.w.latest());
});

test('호스트가 출력 글의 대상을 알리면 그 상자와 화살표를 고르고, 되돌리기 키는 글 칸 밖에서만 호스트에 넘긴다', async () => {
  const t = await setup();
  await t.emit({ event: 'focus', targets: ['n4', 'e6', 'zz'] });
  assert.deepEqual([t.get('selNodes'), t.get('selEdges')], [['n4'], ['e6']]);
  const key = (k: string, extra: Record<string, unknown>) => t.docHandlers.get('keydown')!({ key: k, target: { tagName: 'DIV' }, preventDefault() {}, ...extra });
  key('z', { ctrlKey: true });
  key('Z', { ctrlKey: true, shiftKey: true });
  key('y', { metaKey: true });
  t.docHandlers.get('keydown')!({ key: 'z', ctrlKey: true, target: { tagName: 'INPUT' }, preventDefault() {} });
  await t.settle();
  assert.deepEqual(t.calls.filter((c) => c.method === 'undo' || c.method === 'redo').map((c) => c.method), ['undo', 'redo', 'redo']);
});

test('부딪힘: 사람과 AI 가 같은 chart 를 다르게 바꾸면 칸이 뜨고, 고르면 resolves 와 take 로 보낸다', async () => {
  const t = await setup();
  assert.equal(t.el('conflicts').hidden, true);
  // AI 와 사람이 같은 기준에서 방향을 다르게 바꾸고, AI 의 다음 요청이 사람의 변경을 합칠 때 부딪힌다(코어의 memo.test 와 같은 순서)
  const base = await t.w.latest();
  ok(await t.w.apply(t.w.ai, base, [{ op: 'chart.update', input: { direction: 'RL' } }]));
  ok(await t.w.apply(t.w.human, base, [{ op: 'chart.update', input: { direction: 'LR' } }]));
  const a = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'node.add', input: { label: 'Extra' } }]));
  assert.deepEqual(a.conflicts.map((c) => [c.record, c.reason]), [['chart1', 'same_record']]);
  await t.emit({ event: 'change', rev: await t.w.latest() });
  const conflicts = (t.get('concept') as any).conflicts as Array<{ id: string }>;
  assert.equal(t.el('conflicts').hidden, false);
  assert.match(text(t.el('conflicts')), /The same place was changed in two ways/);
  assert.match(text(t.el('conflicts')), /Mine: left to right/);
  assert.match(text(t.el('conflicts')), /AI: right to left/);
  const use = findAll(t.el('conflicts'), (e) => e.tag === 'button' && text(e) === 'Use mine')[0];
  void use.handlers.get('click')!({});
  await t.settle();
  const sent = t.calls.filter((c) => c.method === 'applyOperation').at(-1)!.params;
  assert.deepEqual([sent.steps, sent.take, sent.resolves], [[], 'mine', conflicts.map((c) => c.id)]);
});
