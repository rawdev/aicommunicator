// 순서도 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(마인드맵의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 가짜 호스트가 받는다.
// 실제 브라우저에서만 되는 것(그린 모양, 글자 너비, 휠)은 check/core.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { animatedSvg, sequenceFromRecording } from '@aic/plugin-sdk/sequence';
import { ok, runner, story, world, type World } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot } from '../../core/src/index.ts';
import { fcLayout, fcSequenceParts, type FlowLayout } from './layout.js';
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

// storage 는 화면이 보는 localStorage 다. 빼면 없는 것이고, 'throw' 면 읽기만 해도 던진다(막힌 iframe 처럼)
// story 면 스토리 플러그인도 실어 둔다. 링크의 대상이 있는 다른 화면을 만들 때 쓴다(마인드맵의 시험과 같다)
interface Opts { caps?: Record<string, unknown>; empty?: boolean; text?: string; story?: boolean; storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void } | 'throw' }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', opts.story ? [flowchart, story] : [flowchart]);
  if (!opts.empty) ok(await w.apply(w.human, await w.latest(), [{ op: 'flow.mermaid', input: { text: opts.text ?? RESET } }]));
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
    readMemos: async (p) => w.reads.readMemos(w.human, Array.isArray(p?.ids) ? p.ids : null),
    // 호스트의 readLinks 와 같다. 주 화면은 p1(순서도)이다
    readLinks: async (p) => ({ ok: true, ...(await w.reads.readScreenLinks(w.human, 'p1', typeof p?.record === 'string' ? p.record : null)) }),
    undo: async () => ({ ok: true }),
    redo: async () => ({ ok: true }),
    saveOutput: async (p) => {
      const snap = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
      const out = runner.call(flowchart, 'renderOutput' as 'describe', [snap, { format: p.format, revision: p.base, ...(p.view ? { view: p.view } : {}) }] as never) as any;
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
  const globals: Record<string, unknown> = {};
  if (opts.storage === 'throw') Object.defineProperty(globals, 'localStorage', { get: () => { throw new Error('SecurityError: storage is blocked'); } });
  else if (opts.storage) globals.localStorage = opts.storage;
  const env = vm.createContext(Object.assign(globals, {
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
  }));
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
  /** 그 안의 버튼을 이름으로 찾아 누른다. */
  const press = async (root: FakeEl, label: string) => {
    const hit = findAll(root, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].handlers.get('click')!({});
    await settle();
  };
  const buttons = (root: FakeEl) => findAll(root, (e) => e.tag === 'button').map((e) => text(e) || e.attrs.get('aria-label'));
  const toggleEl = (id: string) => findAll(el('world'), (e) => e.attrs.get('data-toggle') === id)[0];
  /** 상자의 접기 표시를 누른다. */
  const toggle = async (id: string) => {
    const g = toggleEl(id);
    assert.ok(g, `${id} 의 접기 표시가 없다`);
    void g.handlers.get('click')!({});
    await settle();
  };
  const drawnNodes = () => findAll(el('world'), (e) => e.attrs.has('data-node')).map((e) => e.attrs.get('data-node'));
  const drawnEdges = () => findAll(el('world'), (e) => e.attrs.has('data-edge')).map((e) => e.attrs.get('data-edge'));
  await emit({ event: 'change', rev: null });
  return { w, calls, posted, tokens, run, get, settle, el, click, ops, lay, nodeEl, edgeEl, select, emit, tap, docHandlers, press, buttons, toggleEl, toggle, drawnNodes, drawnEdges };
}

test('ready 에 rendered 를 밝히고, 그린 뒤 표를 돌려주며, 상자와 화살표와 화살표 이름을 그린다', async () => {
  const t = await setup();
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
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
  for (const id of ['fitBtn', 'zoomInBtn', 'zoomOutBtn', 'dirBtn', 'foldBtn', 'unfoldBtn', 'helpBtn', 'talkBtn', 'saveMenuBtn', 'panelBtn']) {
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

test('AI 가 보인 곳(show): 접힌 곳을 펴고 상자와 화살표를 AI 색으로 칠하며, zoom 은 3배에서 멈추고, 사람의 고른 것은 그대로다. 다른 곳을 누르면 지운다', async () => {
  const t = await setup();
  const isAi = (e: FakeEl) => (e.attrs.get('class') ?? '').split(' ').includes('ai');
  const rings = () => findAll(t.el('world'), (e) => e.attrs.get('class') === 'ai-ring').length;
  await t.click('foldBtn');
  assert.ok(!t.drawnNodes().includes('n6'));
  await t.tap(t.nodeEl('n1'));
  const opsBefore = t.ops().length;
  // 접힌 곳 뒤의 상자(done)와 화살표(send -> done)를 보인다
  await t.emit({ event: 'show', id: 'f1', targets: ['n6', 'e6', 'zz'], zoom: true });
  assert.ok(t.drawnNodes().includes('n6') && t.drawnEdges().includes('e6'), '접힌 곳을 폈다');
  assert.ok(isAi(t.nodeEl('n6')) && isAi(t.edgeEl('e6')));
  assert.ok(!isAi(t.nodeEl('n4')), '화살표의 다른 끝은 칠하지 않는다');
  assert.equal(rings(), 1);
  assert.deepEqual(t.get('selNodes'), ['n1'], '사람의 고른 것은 그대로다');
  assert.equal(t.ops().length, opsBefore);
  const v = t.get('view') as { k: number; tx: number; ty: number };
  assert.ok(v.k > 1 && v.k <= 3, String(v.k));
  for (const id of ['n4', 'n6']) {
    const b = t.lay().nodes.find((n) => n.id === id)!;
    assert.ok(b.x * v.k + v.tx >= 0 && (b.x + b.w) * v.k + v.tx <= 1000 && b.y * v.k + v.ty >= 0 && (b.y + b.h) * v.k + v.ty <= 700, id);
  }
  // 상자 하나는 3배에서 멈춘다. 같은 id 는 무시한다
  await t.emit({ event: 'show', id: 'f2', targets: ['n3'], zoom: true });
  assert.equal((t.get('view') as { k: number }).k, 3);
  await t.emit({ event: 'show', id: 'f2', targets: ['n1'], zoom: true });
  assert.deepEqual(t.get('aiShow.targets'), ['n3']);
  // 보인 상자를 누르면 그대로, 끌어 옮기기만 해도 그대로, 다른 상자를 누르면 지운다
  await t.tap(t.nodeEl('n3'));
  assert.equal(t.get('aiShow.id'), 'f2');
  await t.tap(null, { move: 40 });
  assert.equal(t.get('aiShow.id'), 'f2');
  const clears = () => t.posted.filter((p) => p.event === 'show-clear');
  assert.deepEqual(clears(), [], '보인 상자를 누르거나 끌어 옮길 때는 호스트에 알리지 않는다');
  await t.tap(t.nodeEl('n2'));
  assert.equal(t.get('aiShow'), null);
  assert.equal(rings(), 0);
  assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 'f2' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
  // 빈 곳을 눌러도 지운다. show-clear 는 그 id 일 때만 지운다
  await t.emit({ event: 'show', id: 'f3', targets: ['e1'] });
  await t.tap(null);
  assert.equal(t.get('aiShow'), null);
  await t.emit({ event: 'show', id: 'f4', targets: ['n2'] });
  await t.emit({ event: 'show-clear', id: 'f3' });
  assert.equal(t.get('aiShow.id'), 'f4');
  await t.emit({ event: 'show-clear', id: 'f4' });
  assert.equal(t.get('aiShow'), null);
  assert.deepEqual(clears().map((p) => p.id), ['f2', 'f3'], '빈 곳을 눌러 지울 때도 알리고, 호스트가 보낸 show-clear 는 되돌려 보내지 않는다');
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

// ---- 접기, 녹화와 재생 순서(설계 12절, 032 39절) ----

const circleOf = (g: FakeEl) => findAll(g, (e) => e.tag === 'circle')[0];
const countOf = (g: FakeEl) => text(findAll(g, (e) => e.tag === 'text')[0] ?? '');

test('접기: 흐름이 나가는 쪽의 동그라미로 접고 펴며, 숨은 상자와 화살표와 이름은 그리지 않고, 상자는 움직이지 않으며 보이는 것에 다시 맞춘다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  // 앞으로 가는 화살표가 나가는 상자에만 있다(fail 은 되돌아가는 화살표만 나가고, done 은 나가는 것이 없다)
  assert.deepEqual(findAll(t.el('world'), (e) => e.attrs.has('data-toggle')).map((e) => e.attrs.get('data-toggle')), ['n1', 'n2', 'n3', 'n4']);
  assert.equal(circleOf(t.toggleEl('n3')).attrs.get('r'), '6');
  assert.equal(t.toggleEl('n3').attrs.get('aria-label'), 'Fold (n3 found) Account exists?');
  // 위에서 아래면 아래 변의 가운데에서 12 아래다
  const b = t.lay().nodes.find((n) => n.id === 'n3')!;
  assert.deepEqual([Number(circleOf(t.toggleEl('n3')).attrs.get('cx')), Number(circleOf(t.toggleEl('n3')).attrs.get('cy'))], [Math.round((b.x + b.w / 2) * 10) / 10, Math.round((b.y + b.h + 12) * 10) / 10]);
  const places = () => t.lay().nodes.map((n) => [n.id, n.x, n.y]);
  const before = places();
  const viewBefore = t.get('view');
  await t.select('n5');
  await t.toggle('n3');
  assert.deepEqual(t.get('[...folded]'), ['n3']);
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2', 'n3']);
  assert.deepEqual(t.drawnEdges(), ['e1', 'e2']);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-label')).length, 0, '숨은 화살표의 이름도 그리지 않는다');
  assert.equal(circleOf(t.toggleEl('n3')).attrs.get('r'), '10');
  assert.equal(countOf(t.toggleEl('n3')), '3', '그 상자 하나만 접으면 숨는 상자의 수');
  assert.equal(t.toggleEl('n3').attrs.get('aria-label'), 'Unfold (n3 found) Account exists?');
  assert.deepEqual(places(), before, '상자는 움직이지 않는다');
  assert.notDeepEqual(t.get('view'), viewBefore, '사람이 보는 곳을 정하지 않았으면 보이는 것에 다시 맞춘다');
  assert.deepEqual(t.get('selNodes'), [], '숨은 상자는 고른 것에서 빠진다');
  // 다시 누르면 펴진다
  await t.toggle('n3');
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  assert.deepEqual(t.get('view'), viewBefore);
  // 모두 접기와 모두 펴기. 접을 것이 없거나 편 것이 없으면 꺼진다
  assert.equal(t.el('unfoldBtn').disabled, true);
  await t.click('foldBtn');
  assert.deepEqual(t.drawnNodes(), ['n1']);
  assert.equal(countOf(t.toggleEl('n1')), '5');
  assert.deepEqual([t.el('foldBtn').disabled, t.el('unfoldBtn').disabled], [true, false]);
  await t.click('unfoldBtn');
  assert.equal(t.drawnNodes().length, 6);
  // 고른 상자 하나를 Space 로 접는다. 접힌 채 고르면 선택 내용에 적는다
  await t.select('n4');
  t.docHandlers.get('keydown')!({ key: ' ', target: { tagName: 'DIV' }, preventDefault() {} });
  await t.settle();
  assert.deepEqual(t.get('[...folded]'), ['n4']);
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2', 'n3', 'n4', 'n5']);
  const pick = t.calls.filter((c) => c.method === 'setPick').at(-1)!.params;
  assert.deepEqual([pick.payload.nodes, pick.payload.folded], [['n4'], ['n4']]);
  assert.match(text(t.el('picked')), /Folded: the flow after it is hidden\./);
  // 사람이 보는 곳을 정했으면 접어도 보는 곳이 그대로다
  t.run('zoomCenter(1.25)');
  const zoomed = t.get('view');
  await t.toggle('n4');
  assert.deepEqual(t.get('view'), zoomed);
  // 호스트가 접힌 곳 뒤의 상자를 가리키면 그 앞을 펴고 고른다
  await t.click('foldBtn');
  await t.emit({ event: 'focus', targets: ['n5'] });
  assert.deepEqual(t.get('selNodes'), ['n5']);
  assert.ok(t.drawnNodes().includes('n5'));
  assert.deepEqual(t.get('[...folded]'), ['n4'], '닿는 길(start, ask, found)만 펴고 send 는 접힌 채다');
});

test('합치는 곳: 한 길을 접어도 다른 열린 길로 닿는 상자는 보이고, 그 길의 화살표만 숨는다', async () => {
  const t = await setup({ text: ['flowchart TB', '  s([Start]) --> d{Ok?}', '  d -->|yes| a[A]', '  d -->|no| b[B]', '  a --> m[Merge]', '  b --> m', '  m --> e([End])'].join('\n') });
  await t.toggle('n3');
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  assert.equal(t.drawnEdges().includes('e4'), false, 'a 에서 나가는 화살표는 숨는다');
  assert.equal(countOf(t.toggleEl('n3')), '+', '숨는 상자가 없으면 + 다');
  await t.toggle('n4');
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2', 'n3', 'n4']);
  await t.click('unfoldBtn');
  await t.toggle('n2');
  assert.deepEqual(t.drawnNodes(), ['n1', 'n2']);
  assert.equal(countOf(t.toggleEl('n2')), '4', '판단 하나만 접으면 그 뒤가 모두 숨는다');
});

test('녹화: 켜고 접고 펴고 확대한 것을 시각과 함께 적어 recording.add 로 보내고, 끝낸 녹화가 고른 것이 되어 말과 함께 가며, 녹화 중에는 방향을 바꾸지 않는다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  t.run('var __now = 1000; clock = () => __now');
  await t.click('foldBtn');
  assert.equal(t.el('recBtn').disabled, false);
  await t.click('recBtn');
  assert.equal(t.el('recBtn').className, 'btn icon rec on');
  assert.equal(t.el('recBtn').attrs.get('aria-label'), 'Stop recording');
  assert.equal(t.el('recNote').hidden, false);
  assert.equal(t.el('dirBtn').disabled, true, '녹화 중에는 방향을 바꾸지 않는다');
  assert.equal(await t.run('toggleDirection()'), null);
  const startBox = t.get('viewBoxNow()');
  // 사람이 보는 곳을 정하지 않았으면 펼 때 보이는 것에 다시 맞춘다. 그 보는 곳도 적는다
  t.run("__now = 1800; toggleFold('n1')");
  // 잇달아 온 확대는 마지막 모습 하나로 적는다
  t.run('__now = 3000; zoomCenter(1.25)');
  t.run('__now = 3100; zoomCenter(1.25)');
  const zoomed = t.get('viewBoxNow()');
  // 보는 곳을 정한 뒤에는 펴도 보는 곳이 그대로다(상자는 움직이지 않는다)
  t.run("__now = 6000; toggleFold('n2')");
  assert.deepEqual(t.get('viewBoxNow()'), zoomed);
  await t.click('recBtn');
  assert.equal(t.el('recBtn').className, 'btn icon rec');
  assert.equal(t.el('dirBtn').disabled, false);
  const sent = t.ops().at(-1)!;
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].op, sent[0].as], ['recording.add', '$rec']);
  assert.deepEqual([sent[0].input.start.folded.slice().sort(), sent[0].input.start.view], [['n1', 'n2', 'n3', 'n4'], { box: startBox }]);
  assert.deepEqual(sent[0].input.events.map((e: any) => [e.at, e.do, e.node ?? null]), [[800, 'unfold', 'n1'], [800, 'view', null], [2100, 'view', null], [5000, 'unfold', 'n2']]);
  assert.deepEqual(sent[0].input.events[2].box, zoomed);
  // 끝낸 녹화가 고른 것이 되고, 위쪽의 말할 칸과 도구가 뜬다. 옆 칸의 버튼도 보인다
  assert.deepEqual(t.get('selPlay'), { kind: 'recording', id: 'rec1' });
  assert.equal(t.el('quickTalk').hidden, false);
  assert.match(text(t.el('picked')), /Recording \(rec1\) Recording 14 actions, 5 sTell the AI in the box above/);
  assert.deepEqual(t.buttons(t.el('picked')), ['Play', 'Make a playback sequence as it is', 'Delete']);
  assert.match(t.el('toast').textContent, /Saved recording rec1/);
  assert.equal(t.el('panelBtn').hidden, false);
  const pick = t.calls.filter((c) => c.method === 'setPick').at(-1)!.params;
  assert.deepEqual([pick.records, pick.payload.recordings, pick.payload.labels], [['rec1'], ['rec1'], { rec1: 'Recording 1' }]);
  t.el('said').value = 'make this play smoothly';
  await t.click('quickSend');
  const share = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  assert.deepEqual([share.records, share.payload.nodes, share.payload.recordings, share.said], [['rec1'], [], ['rec1'], 'make this play smoothly']);
  // 논리가 그 선택을 AI 가 읽을 글로 옮긴다
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(flowchart, 'describeSelection' as 'describe', [snap, { selection: share.payload, redrawn: null, current: share.base }] as never) as any;
  assert.match(described.text, /Selected recordings \(1\)/);
  assert.match(described.text, / {2}at 0\.8s unfold n1 start \(Start\)\n {2}at 0\.8s view box /);
  assert.deepEqual(described.targets, ['rec1']);
  // 상자를 고르면 녹화는 고른 것에서 빠진다
  await t.select('n1');
  assert.equal(t.get('selPlay'), null);
});

test('녹화 버튼의 모양: 흰 원 안의 빨간 점이고, 녹화 중에는 점이 네모로 바뀌며 깜빡이되 움직임을 줄인 화면에서는 깜빡이지 않는다', async () => {
  const button = html.slice(html.indexOf('id="recBtn"'), html.indexOf('id="recNote"'));
  for (const part of ['class="rec-ring"', 'class="rec-dot"', 'class="rec-stop"']) assert.ok(button.includes(part), part);
  assert.ok(html.includes('.btn.rec .rec-ring { fill: #fff;'));
  assert.ok(html.includes('.btn.rec .rec-dot, .btn.rec .rec-stop { fill: var(--del);'));
  assert.ok(html.includes('.btn.rec.on .rec-dot { display: none; }'));
  assert.ok(html.includes('.btn.rec.on svg { animation: recBlink'));
  assert.ok(html.includes('@media (prefers-reduced-motion: reduce) { .btn.rec.on svg { animation: none; } }'));
  const t = await setup();
  assert.equal(t.el('recBtn').attrs.get('aria-pressed'), 'false');
  assert.equal(t.el('recBtn').attrs.get('title'), 'Record what you fold, unfold and zoom');
  await t.click('recBtn');
  assert.equal(t.el('recBtn').attrs.get('aria-pressed'), 'true');
  assert.equal(t.el('recBtn').attrs.get('title'), 'Stop recording');
  assert.match(text(t.el('recNote')), /click the red square to stop/);
});

test('녹화: 아무것도 하지 않고 끝내면 보내지 않고, 편집하지 못하는 화면과 빈 순서도에서는 녹화 버튼이 꺼지며, 녹화나 재생 순서가 없으면 옆 칸의 버튼이 없다', async () => {
  const t = await setup();
  assert.equal(t.el('panelBtn').hidden, true);
  await t.click('recBtn');
  const n = t.ops().length;
  await t.click('recBtn');
  assert.equal(t.ops().length, n);
  assert.match(t.el('toast').textContent, /Nothing was recorded/);
  assert.equal(t.get('rec'), null);
  const view = await setup({ caps: { edit: false } });
  assert.equal(view.el('recBtn').disabled, true);
  // 보기만 하는 화면에서도 접고 펼 수 있다
  await view.toggle('n3');
  assert.deepEqual(view.drawnNodes(), ['n1', 'n2', 'n3']);
  const empty = await setup({ empty: true });
  assert.equal(empty.el('recBtn').disabled, true);
  assert.equal(empty.el('foldBtn').disabled, true);
});

const REC_INPUT = {
  start: { folded: ['n1', 'n2', 'n3', 'n4'], view: 'all' },
  events: [{ at: 500, do: 'unfold', node: 'n1' }, { at: 3000, do: 'view', box: { x: 0, y: 50, w: 500, h: 300 } }, { at: 5000, do: 'unfold', node: 'n2' }],
};

test('미리보기와 단계 목록: 저장할 파일과 같은 글을 그림으로 보이고, 차례 바꾸기와 지우기와 길이와 되풀이를 sequence.update 로 보낸다', async () => {
  const t = await setup({ caps: { outputView: true } });
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'recording.add', input: REC_INPUT }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  // 옆 칸은 닫혀 있고, 버튼으로 연다
  assert.equal(t.get('panelOpen'), false);
  await t.click('panelBtn');
  assert.equal(t.el('panel').hidden, false);
  assert.match(text(t.el('playList')), /Recording \(rec1\) Recording 13 actions, 5 s/);
  await t.press(t.el('playList'), 'Recording (rec1) Recording 1');
  assert.deepEqual(t.get('selPlay'), { kind: 'recording', id: 'rec1' });
  // 녹화의 미리보기는 기계적으로 바꾼 재생 순서다
  const b = (await t.w.reads.readConcept(t.w.human)).body as any;
  const parts = () => fcSequenceParts(fcLayout(b.nodes, b.edges, b.direction));
  const picture = () => {
    const img = findAll(t.el('playerPic'), (e) => e.tag === 'img')[0];
    const m = /^data:image\/svg\+xml;run=(\d+);charset=utf-8,(.*)$/.exec(img.attrs.get('src')!)!;
    return { run: Number(m[1]), svg: decodeURIComponent(m[2]) };
  };
  await t.press(t.el('picked'), 'Play');
  assert.equal(t.el('player').hidden, false);
  const fromRec = sequenceFromRecording(REC_INPUT) as any;
  const expected = animatedSvg(fromRec.sequence, parts().world, parts().draw) as any;
  assert.equal(picture().svg, expected.svg);
  assert.match(t.el('playerNote').textContent, /^[\d.]+ s This is the recording as it is\. The AI can make it smoother\.$/);
  const first = picture().run;
  await t.click('playerAgain');
  assert.equal(picture().run, first + 1);
  await t.click('playerClose');
  assert.equal(t.el('player').hidden, true);
  // 그대로 재생 순서로 만든다
  await t.press(t.el('picked'), 'Make a playback sequence as it is');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]);
  assert.deepEqual(t.get('selPlay'), { kind: 'sequence', id: 'sq1' });
  assert.equal(t.el('panel').hidden, false);
  const stepEls = () => findAll(t.el('playList'), (e) => e.attrs.has('data-step'));
  const stepTexts = () => stepEls().map((e) => text(findAll(e, (x) => x.className === 'step-text')[0]));
  assert.deepEqual(stepTexts(), ['1. Unfold Start', '2. Wait', '3. Show a fixed area', '4. Wait', '5. Unfold Enter email']);
  assert.match(text(t.el('playList')), /Starts with 4 boxes folded/);
  assert.match(text(t.el('picked')), /Playback sequence \(sq1\) Sequence 15 steps, [\d.]+ s, plays once/);
  // 미리보기의 글은 논리가 저장할 파일의 글과 같다(파일에는 버전을 적은 주석 한 줄이 더 있다)
  await t.press(t.el('picked'), 'Play');
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const file = runner.call(flowchart, 'renderOutput' as 'describe', [snap, { format: 'svg', view: { sequence: 'sq1' } }] as never) as any;
  assert.equal(picture().svg, file.content.replace(/\n<!--[^\n]*-->/, ''));
  await t.click('playerClose');
  // 길이 고치기
  const seconds = (i: number) => findAll(stepEls()[i], (e) => e.tag === 'input')[0];
  assert.equal(seconds(0).attrs.get('value'), '0.6');
  void seconds(0).handlers.get('change')!({ target: { value: '1.5' } });
  await t.settle();
  const last = t.ops().at(-1)![0];
  assert.deepEqual([last.op, last.input.sequence, last.input.steps.length, last.input.steps[0]], ['sequence.update', 'sq1', 5, { do: 'unfold', node: 'n1', seconds: 1.5, ease: 'ease-in-out', together: false }]);
  assert.equal(seconds(0).attrs.get('value'), '1.5');
  // 차례 바꾸기와 지우기
  await t.press(t.el('playList'), 'Move step 2 up');
  assert.deepEqual(stepTexts().slice(0, 2), ['1. Wait', '2. Unfold Start']);
  await t.press(t.el('playList'), 'Remove step 1');
  assert.deepEqual(stepTexts(), ['1. Unfold Start', '2. Show a fixed area', '3. Wait', '4. Unfold Enter email']);
  assert.ok(findAll(stepEls()[0], (e) => e.attrs.get('aria-label') === 'Move step 1 up')[0].attrs.has('disabled'));
  // 한 번 재생과 되풀이
  await t.press(t.el('playList'), 'Plays once. Click to repeat');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]);
  assert.ok(t.buttons(t.el('playList')).includes('Repeats. Click to play once'));
  assert.match(text(t.el('picked')), /repeats/);
  // 움직이는 SVG 저장: 재생 순서의 id 를 view 로 보낸다
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(t.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params, { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
  assert.match(t.el('toast').textContent, /^Saved flowchart-Sequence 1\.svg\. It plays by itself/);
  // 지워진 노드를 가리키는 단계는 건너뛴다고 보인다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'node.remove', input: { node: 'n2' } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.match(stepTexts().at(-1)!, /^4\. Unfold n2 \(skipped: the node is gone\)$/);
  await t.press(t.el('picked'), 'Play');
  assert.match(t.el('playerNote').textContent, /1 step is skipped because its node is gone\./);
  // Esc 는 미리보기를 먼저 닫는다
  void t.docHandlers.get('keydown')!({ key: 'Escape', target: {} });
  assert.equal(t.el('player').hidden, true);
  assert.deepEqual(t.get('selPlay'), { kind: 'sequence', id: 'sq1' });
  // 지우기
  await t.press(t.el('picked'), 'Delete');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]);
  assert.equal(t.get('selPlay'), null);
});

test('움직이는 SVG 저장은 호스트가 저장 요청에 view 를 받는다고 밝힐 때만 켠다', async () => {
  const t = await setup();
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n3' }] } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  t.run("selectPlay('sequence', 'sq1')");
  const save = findAll(t.el('picked'), (e) => e.tag === 'button' && e.attrs.get('aria-label') === 'Save the moving SVG')[0];
  assert.ok(save.attrs.has('disabled'));
  assert.equal(save.attrs.get('title'), 'This AIC version cannot save a moving SVG yet');
  const box = findAll(t.el('picked'), (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox')[0];
  assert.ok(box.attrs.has('disabled'), '저장하지 못하는 화면에서는 투명 배경 체크 상자도 꺼져 있다');
  // 보기만 하는 화면에서는 재생만 한다
  const view = await setup({ caps: { edit: false } });
  ok(await view.w.apply(view.w.human, await view.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n3' }] } }]));
  await view.emit({ event: 'change', rev: await view.w.latest() });
  view.run("selectPlay('sequence', 'sq1')");
  assert.deepEqual(view.buttons(view.el('picked')), ['Play', 'Save the moving SVG', 'Show steps']);
  assert.equal(findAll(view.el('playList'), (e) => e.tag === 'input').length, 0);
});

test('투명 배경: 체크를 켜면 저장 요청의 view 에 transparent: true 가 가고 미리보기도 배경 없이 그리며, 끄면 가지 않고, 그 브라우저에만 기억한다', async () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
  const t = await setup({ caps: { outputView: true }, storage });
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { start: { folded: ['n3'] }, steps: [{ do: 'unfold', node: 'n3' }] } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  t.run("selectPlay('sequence', 'sq1')");
  const checkbox = () => findAll(t.el('picked'), (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox')[0];
  const saved = () => t.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params;
  const picture = () => {
    const img = findAll(t.el('playerPic'), (e) => e.tag === 'img')[0];
    return { svg: decodeURIComponent(/charset=utf-8,(.*)$/.exec(img.attrs.get('src')!)![1]), clear: img.className === 'clear' };
  };
  const fileOf = async (view: Record<string, unknown>) => {
    const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
    return (runner.call(flowchart, 'renderOutput' as 'describe', [snap, { format: 'svg', view }] as never) as any).content.replace(/\n<!--[^\n]*-->/, '');
  };
  // 저장 버튼 바로 옆에 있고 처음에는 꺼져 있다
  const tools = t.el('picked').children.flatMap((c) => (c instanceof FakeEl && c.className === 'actions' ? c.children : [])).filter((c) => c instanceof FakeEl) as FakeEl[];
  const at = tools.findIndex((e) => e.attrs.get('aria-label') === 'Save the moving SVG');
  assert.equal(tools[at + 1].tag, 'label');
  assert.equal(text(tools[at + 1]), 'Transparent background');
  assert.equal(checkbox().attrs.has('checked'), false);
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(saved(), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
  await t.press(t.el('picked'), 'Play');
  assert.equal(picture().clear, false);
  assert.equal(picture().svg, await fileOf({ sequence: 'sq1' }));
  await t.click('playerClose');
  // 켜면 view 에 transparent: true 가 가고, 미리보기도 저장할 파일과 같은 글이다
  void checkbox().handlers.get('change')!({ target: { checked: true } });
  await t.settle();
  assert.equal(kept.get('aic.flowchart.transparent'), '1');
  t.run('render()');
  assert.equal(checkbox().attrs.has('checked'), true);
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(saved(), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1', transparent: true } });
  await t.press(t.el('picked'), 'Play');
  assert.equal(picture().clear, true);
  assert.equal(picture().svg, await fileOf({ sequence: 'sq1', transparent: true }));
  assert.doesNotMatch(picture().svg, /aicsq-background/);
  // 미리보는 중에 끄면 흰 배경으로 다시 그린다
  t.run('setClearBg(false)');
  assert.equal(picture().clear, false);
  assert.match(picture().svg, /aicsq-background/);
  await t.click('playerClose');
  assert.equal(kept.get('aic.flowchart.transparent'), '0');
  // 작업 데이터에는 넣지 않는다(조작이 가지 않는다)
  assert.equal(t.ops().length, 0);
  // 새로 연 화면은 기억한 선택으로 시작하고, localStorage 가 던져도 그려지며 꺼짐으로 시작한다
  kept.set('aic.flowchart.transparent', '1');
  const again = await setup({ caps: { outputView: true }, storage });
  assert.equal(again.get('clearBg'), true);
  const blocked = await setup({ caps: { outputView: true }, storage: 'throw' });
  assert.equal(blocked.drawnNodes().length, 6);
  assert.equal(blocked.get('clearBg'), false);
});

// ---- 스티커(마인드맵과 같다) ----

test('스티커: 상자 하나를 고르면 스티커 버튼으로 옆 칸이 열리고, 글을 적어 붙이면 메모와 스티커가 한 요청으로 생기며, 상자에 메모 수가 보인다', async () => {
  const t = await setup();
  assert.deepEqual([t.el('panelBtn').hidden, t.get('panelOpen')], [true, false], '스티커도 재생도 없으면 옆 칸 버튼이 없다');
  // 화살표를 고르면 스티커 버튼이 없다(스티커는 상자에만 붙는다)
  await t.tap(t.edgeEl('e3'));
  assert.ok(!t.buttons(t.el('picked')).includes('Stickers'));
  await t.select('n3');
  await t.press(t.el('picked'), 'Stickers');
  assert.equal(t.el('panel').hidden, false);
  assert.equal(t.el('playBox').hidden, true, '재생 순서가 없으면 재생 칸은 숨는다');
  assert.match(text(t.el('stickers')), /No stickers on \(n3 found\) Account exists\?/);
  await t.press(t.el('stickers'), '+ Sticker');
  assert.equal(t.el('stickerForm').hidden, false);
  // 빈 글은 보내지 않는다
  const before = t.ops().length;
  await t.click('stickerSave');
  assert.equal(t.ops().length, before);
  assert.match(t.el('toast').textContent, /Write the text for the sticker/);
  t.el('stickerText').value = '  How long does a link stay valid?  ';
  await t.click('stickerSave');
  assert.deepEqual(t.ops().at(-1), [
    { op: 'core.memo.add', as: '$memo', input: { text: 'How long does a link stay valid?' } },
    { op: 'sticker.add', input: { memo: '$memo', node: 'n3' } },
  ]);
  assert.equal(t.el('stickerForm').hidden, true);
  assert.deepEqual((await t.w.reads.readMemos(t.w.human)).memos.map((m) => m.stickers), [1]);
  assert.match(text(t.el('stickers')), /1 sticker on \(n3 found\) Account exists\?How long does a link stay valid\?\(st1\) memo memo\d+/);
  const badge = findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n3');
  assert.equal(badge.length, 1);
  assert.match(text(badge[0]), /^1/);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-notes')).length, 1);
  assert.match(text(findAll(t.nodeEl('n3'), (e) => e.tag === 'title')[0]), /, 1 memo$/);
  assert.equal(t.el('panelBtn').hidden, false, '스티커가 있으면 옆 칸 버튼이 보인다');
  // 고른 것을 풀어도 스티커가 있으므로 옆 칸은 열린 채다
  await t.tap(null);
  assert.equal(t.el('panel').hidden, false);
  assert.match(text(t.el('stickers')), /1 sticker attached\. Select one box to see its stickers\./);
  // 스티커의 메모까지 같은 기준으로 그린 뒤에 그렸다고 알린다
  const rendered = t.posted.filter((x) => x.event === 'rendered');
  assert.equal(t.tokens.get(rendered.at(-1)!.token), await t.w.latest());
});

test('스티커: 메모함의 메모를 골라 붙이고, 글을 고치고, 다른 상자로 옮기고, 뗀다', async () => {
  const t = await setup();
  const made = ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'core.memo.add', as: '$m', input: { text: 'The link expires in 30 minutes' } }]));
  const memo = made.ids.$m;
  await t.emit({ event: 'change', rev: made.revision });
  await t.select('n4');
  await t.press(t.el('picked'), 'Stickers');
  await t.press(t.el('stickers'), '+ Sticker');
  const pick = findAll(t.el('memoPick'), (e) => e.tag === 'select')[0];
  assert.ok(pick, '메모함의 메모를 고르는 칸');
  assert.match(text(pick), new RegExp(`${memo}: The link expires in 30 minutes`));
  void pick.handlers.get('change')!({ target: { value: memo } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.add', input: { memo, node: 'n4' } }]);
  assert.equal((await t.w.reads.readMemos(t.w.human)).memos.filter((m) => !m.deleted).length, 1, '메모를 복제하지 않는다');
  // 이미 붙은 메모는 고르는 목록에 나오지 않는다
  await t.press(t.el('stickers'), '+ Sticker');
  assert.match(text(t.el('memoPick')), /There are no other memos in the memo box to attach/);
  await t.click('stickerCancel');
  // 고치기: 바꾼 것이 없으면 보내지 않는다
  const before = t.ops().length;
  await t.press(t.el('stickers'), 'Edit');
  assert.equal(t.el('stickerText').value, 'The link expires in 30 minutes');
  await t.click('stickerSave');
  assert.equal(t.ops().length, before);
  await t.press(t.el('stickers'), 'Edit');
  t.el('stickerText').value = 'The link expires in 15 minutes';
  await t.click('stickerSave');
  assert.deepEqual(t.ops().at(-1), [{ op: 'core.memo.update', input: { memo, text: 'The link expires in 15 minutes' } }]);
  assert.match(text(t.el('stickers')), /The link expires in 15 minutes/);
  // 옮기기: 누른 상자에 옮겨 붙는다. 옮기는 동안 위쪽에는 안내만 있고 말할 칸은 숨는다
  await t.press(t.el('stickers'), 'Move');
  assert.equal(t.get('stickerMove'), 'st1');
  assert.match(text(t.el('picked')), /Click the box to attach sticker \(st1\) to/);
  assert.equal(t.el('quickTalk').hidden, true);
  assert.ok(t.el('canvas').classes.has('moving'));
  await t.tap(t.nodeEl('n6'));
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n6' } }]);
  assert.deepEqual([t.get('stickerMove'), t.get('selNodes')], [null, ['n6']]);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n6').length, 1);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n4').length, 0);
  // 옮기기를 시작했다가 빈 곳을 누르면 그만둔다
  await t.press(t.el('stickers'), 'Move');
  await t.tap(null);
  assert.equal(t.get('stickerMove'), null);
  // 떼기: 메모는 메모함에 남는다
  await t.select('n6');
  await t.press(t.el('stickers'), 'Remove');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.remove', input: { sticker: 'st1' } }]);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-notes')).length, 0);
  assert.equal((await t.w.reads.readMemos(t.w.human)).memos.find((m) => m.id === memo)!.deleted, false);
});

test('스티커: 상자를 지워도 남아 옆 칸에 보이고 위쪽 줄에 수가 보이며 다른 상자로 옮길 수 있다. 지워진 메모의 스티커는 그리지 않는다', async () => {
  const t = await setup();
  const made = ok(await t.w.apply(t.w.human, await t.w.latest(), [
    { op: 'core.memo.add', as: '$m', input: { text: 'Say why the account was not found' } },
    { op: 'sticker.add', input: { memo: '$m', node: 'n5' } },
    { op: 'core.memo.add', as: '$k', input: { text: 'A memo to delete' } },
    { op: 'sticker.add', input: { memo: '$k', node: 'n2' } },
  ]));
  await t.emit({ event: 'change', rev: made.revision });
  assert.equal(t.el('orphanBox').hidden, true);
  // AI 가 상자를 지운다(사람은 이 화면에서 상자를 지우지 않는다)
  const gone = ok(await t.w.apply(t.w.human, made.revision, [{ op: 'node.remove', input: { node: 'n5' } }]));
  await t.emit({ event: 'change', rev: gone.revision });
  assert.equal(t.el('orphanBox').hidden, false);
  assert.match(text(t.el('orphans')), /Say why the account was not found\(st1\) memo memo\d+, deleted box n5/);
  // 옆 칸이 닫혀 있어도 위쪽 줄에 수가 보이고, 그것을 누르면 옆 칸이 열리며 표시는 사라진다
  assert.deepEqual([t.el('panelNote').hidden, t.el('panelNote').textContent], [false, '1 sticker on deleted boxes']);
  await t.click('panelNote');
  assert.deepEqual([t.el('panel').hidden, t.el('panelNote').hidden], [false, true]);
  await t.click('panelBtn');
  assert.equal(t.el('panelNote').hidden, false);
  await t.click('panelBtn');
  await t.press(t.el('orphans'), 'Move');
  await t.select('n4');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n4' } }]);
  assert.equal(t.el('orphanBox').hidden, true);
  assert.equal(t.el('panelNote').hidden, true);
  // 스티커가 있는 메모를 지우면(경고를 넘겨) 그 스티커는 그리지 않는다
  const rev = await t.w.latest();
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n2').length, 1);
  ok(await t.w.apply(t.w.human, rev, [{ op: 'core.memo.remove', input: { memo: made.ids.$k, confirm: ['st2'] } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n2').length, 0);
  await t.select('n2');
  assert.match(text(t.el('stickers')), /No stickers on \(n2 ask\) Enter email/);
});

test('스티커: 읽기만 하는 보기에서는 메모 수와 글이 보이지만 붙이기, 고치기, 옮기기, 떼기가 없다', async () => {
  const t = await setup({ caps: { edit: false } });
  const made = ok(await t.w.apply(t.w.human, await t.w.latest(), [
    { op: 'core.memo.add', as: '$m', input: { text: 'Read only memo' } },
    { op: 'sticker.add', input: { memo: '$m', node: 'n3' } },
  ]));
  await t.emit({ event: 'change', rev: made.revision });
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n3').length, 1);
  // 스티커가 없는 상자에는 스티커 버튼이 없다
  await t.select('n2');
  assert.deepEqual(t.buttons(t.el('picked')), []);
  await t.select('n3');
  await t.press(t.el('picked'), 'Stickers (1)');
  assert.match(text(t.el('stickers')), /1 sticker on \(n3 found\) Account exists\?Read only memo/);
  assert.deepEqual(t.buttons(t.el('stickers')), []);
  t.run('openStickerForm("n3")');
  await t.settle();
  assert.equal(t.el('stickerForm').hidden, true);
});

/**
 * 스토리 화면(p2)을 더해 장면 둘을 두고, p1 의 from 에서 그 장면들로 링크(lnk1)를 건다(마인드맵의 시험과 같다). AI 는 편집 화면이 아닌 p2 에도
 * instance 로 바로 쓴다(rawdev 2026-12-11).
 */
async function linkScenes(w: World, from: string) {
  let n = 0;
  const rid = () => `link-${(n += 1)}`;
  const added = (await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: story.manifest.id, title: 'Novel' })) as unknown as { ok: boolean; instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const p2 = added.instance;
  const scenes = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['Younghee arrives at the river'] } },
    { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['<b>Chulsoo</b> leaves'] } },
  ], { instance: p2 })).ids as Record<string, string>;
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from, targets: [scenes.$a, scenes.$b], label: 'Scenes' } }], { instance: 'p1' }));
  /** 첫 장면의 제목을 바꾼다. */
  const retitle = async (title: string) => {
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.update', input: { row: scenes.$a, title } }], { instance: p2 }));
  };
  return { retitle, scenes };
}

const linkMarks = (n: unknown) => findAll(n, (e) => e.attrs.has('data-link-mark'));

test('링크: 링크가 나가는 상자에만 왼쪽 위에 작은 표시가 있고, 누르면 상자 옆에 다른 화면의 글이 뜨며, 바뀌면 다시 읽고, 링크를 지우면 칸과 표시가 없어진다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  const { retitle, scenes } = await linkScenes(t.w, 'n3');
  const before = t.get('lay');
  await t.emit({ event: 'change', rev: null });
  assert.deepEqual(t.get('lay'), before, '배치는 링크와 상관없이 같다');
  const marks = () => linkMarks(t.el('world'));
  const pop = t.el('linkPop');
  assert.deepEqual(marks().map((e) => e.attrs.get('data-link-mark')), ['n3'], '링크가 있는 상자에만 표시');
  assert.equal(marks()[0].attrs.get('aria-label'), 'Show the linked records: Scenes: Novel: 2 records');
  assert.equal(marks()[0].attrs.get('role'), 'button');
  // 상자의 왼쪽 위에 있다(오른쪽 위는 메모 수). n3 은 판단(마름모)이라 둘레 네모의 빈 모서리가 아니라 왼쪽 위 테두리 위다
  const b = t.lay().nodes.find((x) => x.id === 'n3')!;
  assert.equal(b.shape, 'decision');
  const circle = findAll(marks()[0], (e) => e.tag === 'circle')[0];
  assert.deepEqual([Number(circle.attrs.get('cx')), Number(circle.attrs.get('cy'))], [b.x + b.w * 0.25, b.y + b.h * 0.25]);
  assert.equal(pop.children.length, 0);
  // 실제 브라우저처럼 누름(pointerdown)이 먼저 오고 click 이 온다. 둘 다 표시에서 멈춰 고르기와 끌기가 시작되지 않는다
  const clickMark = async () => {
    let stopped = 0;
    const ev = { button: 0, stopPropagation() { stopped += 1; } };
    marks()[0].handlers.get('pointerdown')!(ev);
    marks()[0].handlers.get('click')!(ev);
    assert.equal(stopped, 2);
    await t.settle();
  };
  await clickMark();
  assert.equal(pop.hidden, false);
  assert.equal(pop.attrs.get('aria-label'), '(n3 found) Account exists?');
  assert.match(text(pop), /Scenes/);
  assert.match(text(pop), /Younghee arrives at the river/);
  assert.match(text(pop), /<b>Chulsoo<\/b> leaves/, '글은 HTML 로 읽지 않고 글 그대로 넣는다');
  assert.equal(findAll(pop, (e) => e.tag === 'b').length, 0);
  assert.equal(marks()[0].attrs.get('aria-expanded'), 'true');
  assert.equal(marks()[0].attrs.get('aria-label'), 'Hide the linked records: Scenes: Novel: 2 records');
  assert.deepEqual(t.get('selNodes'), []);
  assert.equal(t.get('press'), null);

  // 대상이 바뀌면 열린 칸이 새 글을 보인다. 내용이 같으면 다시 만들지 않아 읽던 곳이 남는다
  await retitle('River arrival');
  await t.emit({ event: 'change', rev: null });
  assert.match(text(pop), /River arrival/);
  const same = pop.children[0];
  t.run('render()');
  assert.equal(pop.children[0], same);

  // 칸의 머리를 누르면 그 링크만 접힌다. 표시를 다시 누르면 닫힌다
  findAll(pop, (e) => e.className === 'aic-links-head')[0].handlers.get('click')!({ stopPropagation() {} });
  assert.match(text(pop), /Scenes/);
  assert.doesNotMatch(text(pop), /River arrival/);
  await clickMark();
  assert.equal(pop.hidden, true);
  assert.equal(marks()[0].attrs.get('aria-expanded'), 'false');
  assert.deepEqual(t.ops(), [], '읽기만 한다');

  // 화살표에서 나가는 링크는 표시하지 않는다
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'core.link.add', input: { from: 'e2', targets: [scenes.$b], label: 'From an arrow' } }], { instance: 'p1' }));
  await t.emit({ event: 'change', rev: null });
  assert.deepEqual(marks().map((e) => e.attrs.get('data-link-mark')), ['n3']);
  assert.equal(findAll(t.edgeEl('e2'), (e) => e.attrs.has('data-link-mark')).length, 0);

  await clickMark();
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }], { instance: 'p1' }));
  await t.emit({ event: 'change', rev: null });
  assert.equal(marks().length, 0);
  assert.equal(pop.hidden, true);
  assert.equal(t.get('linkPop'), null);
});

test('링크 칸: 그림을 옮기고 확대하면 상자를 따라가되 그림 칸 안에 있고, 바깥을 누르거나 Esc 를 누르거나 상자가 접히면 닫힌다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  await linkScenes(t.w, 'n3');
  await t.emit({ event: 'change', rev: null });
  const pop = t.el('linkPop');
  const canvas = t.el('canvas');
  Object.assign(pop, { offsetWidth: 380, offsetHeight: 200 });
  const open = async () => {
    linkMarks(t.el('world'))[0].handlers.get('click')!({ stopPropagation() {} });
    await t.settle();
    assert.equal(pop.hidden, false);
  };
  const at = () => ({ x: parseFloat(pop.style.left), y: parseFloat(pop.style.top) });
  const inside = () => { const p = at(); assert.ok(p.x >= 0 && p.x + 380 <= 1000 && p.y >= 0 && p.y + 200 <= 700, JSON.stringify(p)); };
  await open();
  inside();
  // 상자를 가리지 않고 옆에 있다
  const b = t.lay().nodes.find((x) => x.id === 'n3')!;
  const v = t.get('view') as { k: number; tx: number; ty: number };
  const left = b.x * v.k + v.tx;
  const right = (b.x + b.w) * v.k + v.tx;
  assert.ok(at().x >= right || at().x + 380 <= left, '상자 옆');

  // 빈 곳을 끌어 그림을 옮기면 칸이 따라오고 닫히지 않는다
  const p0 = at();
  const none = { closest: () => null, tagName: 'svg' };
  canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 500, clientY: 300, target: none });
  canvas.handlers.get('pointermove')!({ clientX: 480, clientY: 330 });
  canvas.handlers.get('pointerup')!({});
  t.docHandlers.get('click')!({ target: canvas });
  assert.deepEqual([Math.round(at().x - p0.x), Math.round(at().y - p0.y)], [-20, 30]);
  assert.equal(pop.hidden, false);
  // 확대해도, 상자가 끝에 가도 그림 칸 안이다. 상자가 보이는 곳을 벗어나면 감추고 돌아오면 다시 보인다
  t.run('zoomCenter(1.25)');
  inside();
  t.run("view = { k: 1, tx: 980 - lay.nodes.find((x) => x.id === 'n3').x, ty: 690 - lay.nodes.find((x) => x.id === 'n3').y }; applyView()");
  assert.equal(pop.hidden, false);
  inside();
  t.run('view = { k: 1, tx: 5000, ty: 0 }; applyView()');
  assert.equal(pop.hidden, true);
  t.run('viewTouched = false; render()');
  assert.equal(pop.hidden, false);

  // 확대 버튼을 누르는 것은 닫지 않고, 다른 버튼이나 칸 밖을 누르면 닫는다
  t.docHandlers.get('click')!({ target: { closest: () => ({}) } });
  assert.equal(pop.hidden, false);
  t.docHandlers.get('click')!({ target: { closest: () => null } });
  assert.equal(pop.hidden, true);
  await open();
  await t.tap(null);
  assert.equal(pop.hidden, true, '빈 곳 누르기');
  // 상자를 누르면 닫히고 고르기는 그대로 된다
  await open();
  await t.tap(t.nodeEl('n2'));
  assert.equal(pop.hidden, true, '상자 누르기');
  assert.deepEqual(t.get('selNodes'), ['n2']);
  // Esc 는 칸을 먼저 닫고 고른 것은 남긴다
  await open();
  t.docHandlers.get('keydown')!({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {} });
  assert.equal(pop.hidden, true);
  assert.deepEqual(t.get('selNodes'), ['n2']);
  // 칸 안에서 누른 키는 그림의 단축키로 가지 않고, Esc 만 지나간다
  await open();
  let stopped = 0;
  pop.handlers.get('keydown')!({ key: ' ', stopPropagation() { stopped += 1; } });
  pop.handlers.get('keydown')!({ key: 'Escape', stopPropagation() { stopped += 1; } });
  assert.equal(stopped, 1);
  // 상자가 접힌 곳 뒤로 들어가면 닫는다
  await t.toggle('n2');
  assert.equal(t.get('shownNow.boxes.has("n3")'), false);
  assert.equal(pop.hidden, true);
  assert.equal(t.get('linkPop'), null);
});

test('링크: 읽기만 하는 보기에서도 보이고, 저장하는 SVG 와 움직이는 SVG 에는 표시와 글이 들어가지 않는다', async () => {
  const t = await setup({ story: true, caps: { links: true, edit: false, conceptSelection: false } });
  await linkScenes(t.w, 'n3');
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'recording.add', input: REC_INPUT }]));
  await t.emit({ event: 'change', rev: null });
  linkMarks(t.el('world'))[0].handlers.get('click')!({ stopPropagation() {} });
  await t.settle();
  assert.match(text(t.el('linkPop')), /Younghee arrives/);
  assert.equal(linkMarks(t.el('world'))[0].attrs.get('aria-label'), 'Hide the linked records: Scenes: Novel: 2 records');
  t.run(`openPlayer('recording', 'rec1')`);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const file = (runner.call(flowchart, 'renderOutput' as 'describe', [snap, { format: 'svg' }] as never) as any).content as string;
  for (const out of [String(t.run('playing.svg')), file]) {
    assert.match(out, /Account exists\?/);
    assert.doesNotMatch(out, /link-mark|linkPop|Scenes|Younghee/);
  }
});

test('링크: capabilities 에 links 가 없는 호스트에는 readLinks 를 묻지 않고 아무것도 보이지 않는다', async () => {
  const t = await setup({ story: true });
  await linkScenes(t.w, 'n3');
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.calls.filter((c) => c.method === 'readLinks').length, 0);
  assert.equal(linkMarks(t.el('world')).length, 0);
  assert.equal(t.el('linkPop').hidden, true);
});
