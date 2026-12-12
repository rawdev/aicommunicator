// 마인드맵 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(트리와 SVG 그림의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 선택 보내기와 저장은 호스트 계약(plugin-guide 4.4절)대로 가짜 호스트가 받는다.
// 실제 브라우저에서만 되는 것(그린 모양, 글자 넣기, 휠)은 check/core.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, runner, story, world, type World } from '../../../tests/conformance/helpers.ts';
import { pluginSnapshot, Switches } from '../../core/src/index.ts';
import { animatedSvg, sequenceFromRecording } from '@aic/plugin-sdk/sequence';
import { mmSequenceParts, type MapLayout } from './layout.js';
import { mindmap } from './load.ts';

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

// storage 는 화면이 보는 localStorage 다. 빼면 없는 것이고, 'throw' 면 읽기만 해도 던진다(막힌 iframe 처럼)
// story 면 스토리 플러그인도 실어 둔다. 링크의 대상이 있는 다른 화면을 만들 때 쓴다
interface Opts { caps?: Record<string, unknown>; empty?: boolean; story?: boolean; storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void } | 'throw' }

async function setup(opts: Opts = {}) {
  const w = await world('sqlite::memory:', opts.story ? [mindmap, story] : [mindmap]);
  let ids: Record<string, string> = {};
  if (!opts.empty) {
    ids = ok(await w.apply(w.human, w.first, [
      { op: 'node.add', as: '$가운데', input: { title: '새 소설의 세계' } },
      { op: 'node.add', as: '$인물', input: { parent: '$가운데', title: '인물' } },
      { op: 'node.add', as: '$장소', input: { parent: '$가운데', title: '장소' } },
      { op: 'node.add', as: '$주인공', input: { parent: '$인물', title: '주인공' } },
      { op: 'node.add', as: '$적대자', input: { parent: '$인물', title: '적대자' } },
      { op: 'node.add', as: '$항구', input: { parent: '$장소', title: '항구 도시' } },
      { op: 'link.add', as: '$선', input: { from: '$적대자', to: '$항구', label: '지배한다' } },
    ])).ids;
  }
  const calls: Array<{ method: string; params: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const tokens = new Map<string, string>();
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  const parent: Record<string, unknown> = {};
  let selSeq = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    readMemos: async (p) => w.reads.readMemos(w.human, Array.isArray(p?.ids) ? p.ids : null),
    // 호스트의 readLinks 와 같다. 주 화면은 p1(마인드맵)이다
    readLinks: async (p) => ({ ok: true, ...(await w.reads.readScreenLinks(w.human, 'p1', typeof p?.record === 'string' ? p.record : null)) }),
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, output: ['html', 'svg'], ...(opts.caps ?? {}) }),
    applyOperation: async (req) => w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req }),
    shareSelection: async () => ({ ok: true, selection: `sel${(selSeq += 1)}` }),
    setPick: async () => ({ ok: true }),
    saveOutput: async (p) => {
      const snap = await w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.human.participant)));
      const out = runner.call(mindmap, 'renderOutput' as 'describe', [snap, { format: p.format, revision: p.base, ...(p.view ? { view: p.view } : {}) }] as never) as any;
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
        if (!els.has(id)) els.set(id, new FakeEl('div'));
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
  /** 그 안의 버튼을 이름으로 찾아 누른다. */
  const press = async (root: FakeEl, label: string) => {
    const hit = findAll(root, (e) => e.tag === 'button' && (text(e) === label || e.attrs.get('aria-label') === label));
    assert.ok(hit.length > 0, `${label} 버튼을 찾지 못함`);
    assert.ok(!hit[0].attrs.has('disabled'), `${label} 버튼이 꺼져 있다`);
    void hit[0].handlers.get('click')!({});
    await settle();
  };
  const buttons = (root: FakeEl) => findAll(root, (e) => e.tag === 'button').map((e) => text(e) || e.attrs.get('aria-label'));
  /** html 에 미리 있는 버튼(id 로 찾는다)을 누른다. */
  const click = async (id: string) => {
    assert.equal(el(id).disabled, false, `${id} 가 꺼져 있다`);
    void el(id).handlers.get('click')!({});
    await settle();
  };
  /** 이름 칸에 글을 적고 Enter 를 누른 것처럼 저장한다. */
  const typeName = async (value: string) => {
    assert.equal(el('nameInput').hidden, false, '이름 칸이 열려 있지 않다');
    el('nameInput').value = value;
    void run('commitEntry()');
    await settle();
  };
  const ops = () => calls.filter((c) => c.method === 'applyOperation').map((c) => c.params.steps);
  const lay = () => get('lay') as MapLayout;
  const box = (id: string) => lay().nodes.find((n) => n.id === id)!;
  const nodeEl = (id: string) => findAll(el('world'), (e) => e.attrs.get('data-node') === id)[0];
  const select = async (id: string, additive = false) => { run(`selectNode(${JSON.stringify(id)}, ${additive})`); await settle(); };
  /** 그림 단위의 점을 화면의 포인터 위치로 옮긴다. */
  const client = (x: number, y: number) => {
    const v = get('view') as { k: number; tx: number; ty: number };
    return { clientX: x * v.k + v.tx, clientY: y * v.k + v.ty };
  };
  const emit = async (d: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...d } });
    await settle();
  };
  await emit({ event: 'change', rev: null });
  return { w, ids, calls, posted, tokens, run, get, settle, el, press, buttons, click, typeName, ops, lay, box, nodeEl, select, client, emit, docHandlers };
}

test('ready 에 rendered 를 밝히고, 그린 뒤 표를 돌려주며, 노드와 가지 선과 연결선을 그린다', async () => {
  const t = await setup();
  assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
  const rendered = t.posted.filter((p) => p.event === 'rendered');
  assert.equal(rendered.length, 1);
  assert.equal(t.tokens.get(rendered[0].token), await t.w.latest());
  const world = t.el('world');
  assert.deepEqual(findAll(world, (e) => e.attrs.has('data-node')).map((e) => e.attrs.get('data-node')).sort(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
  assert.equal(findAll(world, (e) => (e.attrs.get('class') ?? '').startsWith('edge')).length, 5);
  assert.equal(findAll(world, (e) => e.attrs.get('data-link') === 'ln1').length, 1);
  assert.match(text(t.nodeEl('n2')), /인물/);
  // 첫 단계 가지는 색을 주지 않아도 서로 다른 색으로 그린다
  assert.match(t.nodeEl('n2').attrs.get('class')!, /node d1 c-red/);
  assert.match(t.nodeEl('n3').attrs.get('class')!, /node d1 c-orange/);
  assert.equal(t.el('empty').hidden, true);
  // 그림 전체가 보이게 맞춘다
  const v = t.get('view');
  assert.ok(v.k > 0 && v.k <= 1);
  assert.match(t.el('world').attrs.get('transform')!, /^translate\(/);
});

test('빈 그림: 가운데 주제를 적으면 node.add 가 가고 새 노드가 골라진다', async () => {
  const t = await setup({ empty: true });
  assert.equal(t.el('empty').hidden, false);
  assert.equal(t.el('saveBtn').disabled, true);
  await t.press(t.el('empty'), 'Write the center topic');
  await t.typeName('  새   소설  ');
  assert.deepEqual(t.ops(), [[{ op: 'node.add', as: '$new', input: { title: '새 소설' } }]]);
  assert.deepEqual(t.get('selNodes'), ['n1']);
  assert.equal(t.el('empty').hidden, true);
  assert.equal(t.el('nameInput').hidden, true);
  // 가운데 주제에서는 형제를 만들지 않는다
  assert.ok(!t.buttons(t.el('picked')).includes('+ Sibling node'));
  assert.ok(!t.buttons(t.el('picked')).includes('Delete'));
});

test('아래 노드와 형제 노드 더하기, 이름 바꾸기: 화면이 보내는 조작', async () => {
  const t = await setup();
  await t.select('n2');
  await t.press(t.el('picked'), '+ Node below');
  await t.typeName('조력자');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.add', as: '$new', input: { parent: 'n2', title: '조력자' } }]);
  assert.deepEqual(t.get('selNodes'), ['n7'], '새 노드를 골라 이어서 더할 수 있다');
  await t.press(t.el('picked'), '+ Sibling node');
  await t.typeName('방해자');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.add', as: '$new', input: { parent: 'n2', after: 'n7', title: '방해자' } }]);
  // 첫 단계 가지의 형제는 같은 쪽에 놓는다
  await t.select('n3');
  await t.press(t.el('picked'), '+ Sibling node');
  await t.typeName('시간');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.add', as: '$new', input: { parent: 'n1', after: 'n3', title: '시간', side: 'left' } }]);
  const before = t.ops().length;
  await t.select('n2');
  await t.press(t.el('picked'), 'Rename');
  assert.equal(t.el('nameInput').value, '인물');
  await t.typeName('인물');
  assert.equal(t.ops().length, before, '바뀐 것이 없으면 보내지 않는다');
  await t.press(t.el('picked'), 'Rename');
  await t.typeName('등장인물');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.update', input: { node: 'n2', title: '등장인물' } }]);
  assert.match(text(t.nodeEl('n2')), /등장인물/);
  // 빈 이름은 보내지 않고 닫는다
  await t.press(t.el('picked'), '+ Node below');
  await t.typeName('   ');
  assert.equal(t.ops().length, before + 1);
  // 키보드: Tab 은 아래 노드, Enter 는 형제 노드, F2 는 이름 바꾸기
  const key = (k: string) => t.docHandlers.get('keydown')!({ key: k, target: { tagName: 'DIV' }, preventDefault() {} });
  key('Tab');
  assert.deepEqual(t.get('entry'), { kind: 'child', parent: 'n2' });
  t.run('closeEntry()');
  key('Enter');
  assert.deepEqual(t.get('entry'), { kind: 'sibling', after: 'n2' });
  t.run('closeEntry()');
  key('F2');
  assert.deepEqual(t.get('entry'), { kind: 'rename', node: 'n2' });
});

test('끌어 옮기기: 노드 위에 놓으면 그 아래로, 형제 사이에 놓으면 그 차례로, 가운데 반대편에 놓으면 반대쪽으로', async () => {
  const t = await setup();
  const mid = (id: string) => ({ x: t.box(id).x + t.box(id).w / 2, y: t.box(id).y + t.box(id).h / 2 });
  const target = (pt: { x: number; y: number }, id: string) => t.get(`dropTarget(${JSON.stringify(pt)}, ${JSON.stringify(id)})`);
  const steps = (d: unknown, id: string) => t.get(`dropSteps(${JSON.stringify(d)}, ${JSON.stringify(id)})`);
  assert.deepEqual(target(mid('n3'), 'n4'), { kind: 'into', id: 'n3' });
  assert.deepEqual(steps({ kind: 'into', id: 'n3' }, 'n4'), [{ op: 'node.move', input: { node: 'n4', parent: 'n3' } }]);
  // 자기 아래 노드에는 놓지 못한다
  assert.equal(target(mid('n4'), 'n2'), null);
  const above = { x: mid('n4').x, y: t.box('n4').y - 6 };
  assert.deepEqual(target(above, 'n5'), { kind: 'before', id: 'n4' });
  assert.deepEqual(steps({ kind: 'before', id: 'n4' }, 'n5'), [{ op: 'node.move', input: { node: 'n5', parent: 'n2', after: null } }]);
  assert.deepEqual(steps({ kind: 'after', id: 'n5' }, 'n4'), [{ op: 'node.move', input: { node: 'n4', parent: 'n2', after: 'n5' } }]);
  // 첫 단계 가지 옆에 놓으면 그 가지의 쪽을 따른다
  assert.deepEqual(steps({ kind: 'after', id: 'n3' }, 'n2'), [{ op: 'node.move', input: { node: 'n2', parent: 'n1', after: 'n3', side: 'left' } }]);
  const far = { x: 4, y: t.lay().height - 4 };
  assert.deepEqual(target(far, 'n2'), { kind: 'side', side: 'left' });
  assert.deepEqual(steps({ kind: 'side', side: 'left' }, 'n2'), [{ op: 'node.move', input: { node: 'n2', side: 'left' } }]);
  assert.equal(target({ x: t.lay().width - 4, y: 4 }, 'n2'), null, '이미 그쪽이면 옮길 것이 없다');

  // 포인터로 끝까지: 주인공(n4)을 장소(n3) 위에 놓는다
  const canvas = t.el('canvas');
  const from = t.client(mid('n4').x, mid('n4').y);
  const to = t.client(mid('n3').x, mid('n3').y);
  t.nodeEl('n4').handlers.get('pointerdown')!({ button: 0, pointerId: 1, ...from, stopPropagation() {} });
  canvas.handlers.get('pointermove')!({ ...to });
  assert.equal(t.get('dragging'), 'n4');
  assert.deepEqual(t.get('drop'), { kind: 'into', id: 'n3' });
  assert.equal(t.el('hint').textContent, 'Drop to move it under (n3) 장소');
  // 끄는 중에 온 변경 알림은 그리기를 미룬다
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.get('renderWanted'), true);
  canvas.handlers.get('pointerup')!({ ...to });
  await t.settle();
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.move', input: { node: 'n4', parent: 'n3' } }]);
  assert.equal(t.get('dragging'), null);
  assert.equal(t.box('n4').parent, 'n3');
  assert.equal(t.el('hint').hidden, true);
  // 움직이지 않고 떼면 고르기다. 가운데 주제는 끌리지 않는다
  const c = t.client(mid('n1').x, mid('n1').y);
  t.nodeEl('n1').handlers.get('pointerdown')!({ button: 0, pointerId: 1, ...c, stopPropagation() {} });
  canvas.handlers.get('pointermove')!({ clientX: c.clientX + 80, clientY: c.clientY });
  assert.equal(t.get('dragging'), null);
  t.nodeEl('n2').handlers.get('pointerdown')!({ button: 0, pointerId: 1, ...t.client(mid('n2').x, mid('n2').y), stopPropagation() {} });
  canvas.handlers.get('pointerup')!({ ...t.client(mid('n2').x, mid('n2').y) });
  await t.settle();
  assert.deepEqual(t.get('selNodes'), ['n2']);
  // 같은 노드를 0.4초 안에 다시 누르면 이름 칸이 열린다. 늦게 누르면 고르기만 한다
  const tap = async (id: string, timeStamp: number) => {
    const at = t.client(mid(id).x, mid(id).y);
    t.nodeEl(id).handlers.get('pointerdown')!({ button: 0, pointerId: 1, ...at, stopPropagation() {} });
    canvas.handlers.get('pointerup')!({ ...at, timeStamp });
    await t.settle();
  };
  await tap('n5', 1000);
  await tap('n5', 2000);
  assert.equal(t.get('entry'), null);
  await tap('n5', 2200);
  assert.deepEqual(t.get('entry'), { kind: 'rename', node: 'n5' });
  assert.equal(t.el('nameInput').value, '적대자');
});

test('AI 가 보인 곳(show): 접힌 곳을 펴고 AI 색으로 칠하며 zoom 이면 3배까지 맞춘다. 사람의 고른 것과 작업은 그대로다. 같은 id 는 무시한다', async () => {
  const t = await setup();
  const fitK = (t.get('view') as { k: number }).k;
  // 인물(n2)을 접어 주인공(n4)을 숨기고, 사람은 항구 도시(n6)를 골라 둔다
  t.run("toggleCollapse('n2')");
  await t.settle();
  assert.equal(t.box('n4'), undefined);
  await t.select('n6');
  const before = t.calls.length;
  const opsBefore = t.ops().length;
  const isAi = (e: FakeEl) => (e.attrs.get('class') ?? '').split(' ').includes('ai');
  const rings = () => findAll(t.el('world'), (e) => e.attrs.get('class') === 'ai-ring').length;

  await t.emit({ event: 'show', id: 's1', targets: ['n4', 'ln1', 'nope'], zoom: true });
  assert.ok(t.box('n4'), '접힌 곳을 폈다');
  assert.ok(isAi(t.nodeEl('n4')));
  assert.equal(rings(), 1, '노드 하나에 띠를 두른다. 연결선의 두 끝은 칠하지 않는다');
  assert.ok(isAi(findAll(t.el('world'), (e) => e.attrs.get('data-link') === 'ln1')[0]));
  assert.ok(!isAi(t.nodeEl('n5')));
  assert.deepEqual(t.get('selNodes'), ['n6'], '사람의 고른 것은 그대로다');
  assert.ok(t.nodeEl('n6').attrs.get('class')!.split(' ').includes('sel'));
  assert.equal(t.ops().length, opsBefore, '조작을 보내지 않는다');
  assert.ok(!t.calls.slice(before).some((c) => c.method === 'applyOperation'));
  // 주인공과 연결선의 두 끝(적대자, 항구 도시)이 다 보이게 맞춘다
  const v = t.get('view') as { k: number; tx: number; ty: number };
  assert.ok(v.k > fitK && v.k <= 3, String(v.k));
  for (const id of ['n4', 'n5', 'n6']) {
    const b = t.box(id);
    assert.ok(b.x * v.k + v.tx >= 0 && (b.x + b.w) * v.k + v.tx <= 1000 && b.y * v.k + v.ty >= 0 && (b.y + b.h) * v.k + v.ty <= 700, id);
  }
  assert.equal(t.get('viewTouched'), true);
  // 같은 id 가 다시 오면 무시한다
  await t.emit({ event: 'show', id: 's1', targets: ['n1'], zoom: false });
  assert.deepEqual(t.get('aiShow.targets'), ['n4', 'ln1', 'nope']);
  // 작은 노드 하나는 이 화면의 가장 큰 확대(3배)에서 멈춘다
  await t.emit({ event: 'show', id: 's2', targets: ['n5'], zoom: true });
  assert.equal((t.get('view') as { k: number }).k, 3);
  assert.ok(isAi(t.nodeEl('n5')) && !isAi(t.nodeEl('n4')), '다음 것이 앞의 것을 바꾼다');
  // zoom 이 아니면 배율은 그대로 두고 보이게 옮기기만 한다
  await t.emit({ event: 'show', id: 's3', targets: ['n1'] });
  const v3 = t.get('view') as { k: number; tx: number; ty: number };
  assert.equal(v3.k, 3);
  const r = t.box('n1');
  assert.ok(r.x * v3.k + v3.tx >= 40 && (r.x + r.w) * v3.k + v3.tx <= 960, '가운데 주제가 보인다');
  // 다른 id 의 show-clear 는 지우지 않는다. 그 id 면 지운다
  await t.emit({ event: 'show-clear', id: 's2' });
  assert.equal(t.get('aiShow.id'), 's3');
  await t.emit({ event: 'show-clear', id: 's3' });
  assert.equal(t.get('aiShow'), null);
  assert.equal(rings(), 0);
});

test('AI 가 보인 곳(show): 사람이 다른 곳을 누르면 지우고, 보인 노드를 누르거나 끌어 옮기기만 하면 그대로다. 아직 모르는 노드는 변경을 읽은 뒤 편다', async () => {
  const t = await setup();
  const canvas = t.el('canvas');
  const mid = (id: string) => { const b = t.box(id); return t.client(b.x + b.w / 2, b.y + b.h / 2); };
  const tapNode = async (id: string) => {
    t.nodeEl(id).handlers.get('pointerdown')!({ button: 0, pointerId: 1, ...mid(id), stopPropagation() {} });
    canvas.handlers.get('pointerup')!({ ...mid(id), target: {} });
    await t.settle();
  };
  await t.emit({ event: 'show', id: 'a1', targets: ['n2'] });
  await tapNode('n2');
  assert.equal(t.get('aiShow.id'), 'a1', '보인 노드를 누르면 그대로다');
  assert.deepEqual(t.get('selNodes'), ['n2']);
  assert.ok(!t.posted.some((p) => p.event === 'show-clear'), '보인 노드를 눌렀을 때는 호스트에 알리지 않는다');
  await tapNode('n3');
  assert.equal(t.get('aiShow'), null, '다른 노드를 누르면 지운다');
  assert.deepEqual(t.posted.filter((p) => p.event === 'show-clear'), [{ aic: 1, event: 'show-clear', id: 'a1' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
  // 끌어 옮기기만 하면 그대로다
  await t.emit({ event: 'show', id: 'a2', targets: ['n2'] });
  canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 5, clientY: 5, target: {} });
  canvas.handlers.get('pointermove')!({ clientX: 60, clientY: 40 });
  canvas.handlers.get('pointerup')!({ clientX: 60, clientY: 40, target: {} });
  await t.settle();
  assert.equal(t.get('aiShow.id'), 'a2');
  // 빈 곳을 누르면 고른 것과 함께 지운다
  canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 5, clientY: 5, target: {} });
  canvas.handlers.get('pointerup')!({ clientX: 5, clientY: 5, target: {} });
  await t.settle();
  assert.equal(t.get('aiShow'), null);
  assert.deepEqual(t.get('selNodes'), []);
  assert.deepEqual(t.posted.filter((p) => p.event === 'show-clear').map((p) => p.id), ['a1', 'a2'], '끌어 옮길 때는 알리지 않고, 빈 곳을 누를 때 알린다');

  // AI 가 방금 더한 노드를 보이면 화면은 변경 알림을 받은 뒤에 그 노드를 안다. 그때 펴고 옮긴다
  t.run("toggleCollapse('n3')");
  await t.settle();
  const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'node.add', as: '$새', input: { parent: 'n6', title: '등대' } }])).ids.$새 as string;
  await t.emit({ event: 'show', id: 'a3', targets: [made], zoom: true });
  assert.equal(t.get('aiShow.placed'), false, '아직 모르는 노드다');
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.get('aiShow.placed'), true);
  assert.ok(t.box(made), '접힌 장소(n3) 아래를 폈다');
  assert.ok(t.nodeEl(made).attrs.get('class')!.split(' ').includes('ai'));
});

test('화면 파일: 숨긴 요소는 display 를 준 스타일보다 앞서 숨고, 바깥 파일을 부르지 않는다', () => {
  assert.match(html, /\[hidden\] \{ display: none !important; \}/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|https?:\/\/(?!www\.w3\.org)/);
});

test('연결선: 긋고, 이름을 바꾸고, 지운다', async () => {
  const t = await setup();
  await t.select('n4');
  await t.press(t.el('picked'), 'Connect');
  assert.equal(t.get('linkFrom'), 'n4');
  assert.match(text(t.el('picked')), /Click the node to connect from \(n4\) 주인공/);
  await t.select('n6');
  assert.deepEqual(t.get('entry'), { kind: 'link-new', from: 'n4', to: 'n6' });
  await t.typeName('떠나온 곳');
  assert.deepEqual(t.ops().at(-1), [{ op: 'link.add', as: '$new', input: { from: 'n4', to: 'n6', label: '떠나온 곳' } }]);
  assert.deepEqual([t.get('selLink'), t.get('selNodes'), t.get('linkFrom')], ['ln2', [], null]);
  assert.match(text(t.el('picked')), /Connecting line \(ln2\)주인공 -> 항구 도시: 떠나온 곳/);
  await t.press(t.el('picked'), 'Rename');
  assert.equal(t.el('nameInput').value, '떠나온 곳');
  await t.typeName('');
  assert.deepEqual(t.ops().at(-1), [{ op: 'link.update', input: { link: 'ln2', label: '' } }]);
  await t.press(t.el('picked'), 'Delete');
  assert.deepEqual(t.ops().at(-1), [{ op: 'link.remove', input: { link: 'ln2' } }]);
  assert.equal(t.get('selLink'), null);
  // 이름 없이 그을 수 있다. 같은 두 노드를 다시 이으면 거절 문장이 보인다
  await t.select('n5');
  await t.press(t.el('picked'), 'Connect');
  await t.select('n6');
  await t.typeName('');
  assert.deepEqual(t.ops().at(-1), [{ op: 'link.add', as: '$new', input: { from: 'n5', to: 'n6' } }]);
  assert.match(t.el('toast').textContent, /already joined by connecting line ln1/);
});

test('지우기: 잎 노드는 바로, 아래 노드나 연결선이 있으면 한 번 더 눌러야 지운다', async () => {
  const t = await setup();
  await t.select('n4');
  await t.press(t.el('picked'), 'Delete');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.remove', input: { node: 'n4' } }]);
  const before = t.ops().length;
  await t.select('n3');
  await t.press(t.el('picked'), 'Delete');
  assert.equal(t.ops().length, before);
  assert.equal(t.el('toast').textContent, 'Deleting (n3) 장소 also deletes 1 node under it and 1 connecting line. Press again to delete');
  await t.press(t.el('picked'), 'Delete?');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.remove', input: { node: 'n3' } }]);
  assert.deepEqual(t.lay().nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n5']);
  assert.equal(t.lay().links.length, 0);
  assert.deepEqual(t.get('selNodes'), []);
});

test('색과 쪽: 고른 노드 모두에 색을 주고, 첫 단계 가지를 반대쪽으로 옮긴다', async () => {
  const t = await setup();
  await t.select('n4');
  await t.select('n6', true);
  assert.match(text(t.el('picked')), /2 nodes/);
  await t.press(t.el('picked'), 'Color green');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.update', input: { node: 'n4', color: 'green' } }, { op: 'node.update', input: { node: 'n6', color: 'green' } }]);
  assert.match(t.nodeEl('n4').attrs.get('class')!, /c-green/);
  await t.select('n4');
  await t.press(t.el('picked'), 'No color');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.update', input: { node: 'n4', color: null } }]);
  assert.match(t.nodeEl('n4').attrs.get('class')!, /c-red/, '색을 지우면 위 가지의 색을 따른다');
  await t.select('n2');
  await t.press(t.el('picked'), 'Move to the left');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.move', input: { node: 'n2', side: 'left' } }]);
  assert.equal(t.box('n2').side, 'left');
  assert.ok(t.box('n2').x < t.box('n1').x);
});

test('접기와 선택 보내기: 접은 채 고른 것이 선택 내용에 들어가고, 보낸 기준은 화면이 그렸다고 알린 revision 이다', async () => {
  const t = await setup();
  t.run("toggleCollapse('n2')");
  assert.deepEqual(t.lay().nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3', 'n6']);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-toggle') === 'n2')[0].attrs.get('aria-label'), 'Unfold 인물');
  assert.equal(t.lay().links[0].rerouted, true);
  await t.select('n2');
  await t.select('n6', true);
  t.run("selectLink('ln1', true)");
  t.el('said').value = '  여기를 더 나눠 줘  ';
  assert.equal(findAll(t.el('talkBox'), (e) => e.tag === 'select').length, 0, '역할 메뉴를 두지 않는다');
  await t.click('shareBtn');
  const share = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  const base = await t.w.latest();
  assert.deepEqual(share, {
    base,
    role: 'change',
    said: '여기를 더 나눠 줘',
    payload: { format: 'aic.mindmap/selection-1', rev: base, nodes: ['n2', 'n6'], links: ['ln1'], collapsed: ['n2'], labels: { n2: '인물', n6: '항구 도시', ln1: '적대자 -> 항구 도시: 지배한다' } },
    records: ['n2', 'n6', 'ln1'],
  });
  assert.ok(t.posted.some((p) => p.event === 'rendered' && t.tokens.get(p.token) === base), '보낸 기준을 그렸다고 알렸다');
  assert.equal(t.el('said').value, '');
  assert.match(t.el('sharedNote').textContent, /Last selection sent: sel1 \(3 selected, "여기를 더 나눠 줘"\)/);
  // 논리가 그 선택 내용을 그대로 읽는다
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(mindmap, 'describeSelection' as 'describe', [snap, { selection: share.payload, redrawn: null, current: base }] as never) as any;
  assert.match(described.text, /It was folded on the person's screen/);
  assert.deepEqual(described.targets, ['n2', 'n6', 'ln1']);
  // 고른 것이 없으면 그림 전체에 대한 말로 보낸다. 말도 없으면 보내지 않는다
  t.run('clearSelection()');
  const n = t.calls.filter((c) => c.method === 'shareSelection').length;
  await t.click('shareBtn');
  assert.equal(t.calls.filter((c) => c.method === 'shareSelection').length, n);
  t.el('said').value = '전체가 너무 인물 쪽으로 쏠렸어';
  await t.click('shareBtn');
  const whole = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  assert.deepEqual([whole.role, whole.records, whole.payload.nodes], ['change', [], []]);
  // 모두 펴기
  await t.click('unfoldBtn');
  assert.equal(t.lay().nodes.length, 6);
});

test('모두 접기: 가운데 주제 하나만 보이고, 가운데의 아래쪽 동그라미로 펴면 1차 가지가 접힌 채 나오며, 녹화에는 깊은 노드부터 적고 가운데가 마지막이다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  // 주인공 아래로 두 단계를 더해 깊이가 다른 노드를 만든다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [
    { op: 'node.add', as: '$과거', input: { parent: 'n4', title: '주인공의 과거' } },
    { op: 'node.add', input: { parent: '$과거', title: '어린 시절' } },
  ]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.deepEqual(t.lay().nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8']);
  assert.equal(t.el('foldBtn').disabled, false);
  assert.equal(t.el('unfoldBtn').disabled, true);
  const toggle = (id: string) => findAll(t.el('world'), (e) => e.attrs.get('data-toggle') === id)[0];
  // 편 가운데 주제에도 접기 동그라미가 있고, 양쪽에 가지가 있으므로 아래쪽 가운데에 있다
  const open = toggle('n1');
  assert.equal(open.attrs.get('aria-label'), 'Fold 새 소설의 세계');
  const ring = findAll(open, (e) => e.tag === 'circle')[0];
  assert.deepEqual([Number(ring.attrs.get('cx')), Number(ring.attrs.get('cy')), Number(ring.attrs.get('r'))], [t.box('n1').x + t.box('n1').w / 2, t.box('n1').y + t.box('n1').h + 10, 6]);
  await t.select('n4');
  await t.click('foldBtn');
  assert.deepEqual(t.lay().nodes.map((n) => n.id), ['n1']);
  assert.deepEqual((t.get('[...collapsed]') as string[]).sort(), ['n1', 'n2', 'n3', 'n4', 'n7']);
  // 접힌 곳 아래로 들어간 것은 고른 것에서 빠진다
  assert.deepEqual(t.get('selNodes'), []);
  assert.equal(t.el('foldBtn').disabled, true);
  assert.equal(t.el('unfoldBtn').disabled, false);
  // 접힌 가운데의 동그라미는 아래 노드 수 7 을 적는다
  const shut = toggle('n1');
  assert.equal(shut.attrs.get('aria-label'), 'Unfold 새 소설의 세계');
  assert.equal(Number(findAll(shut, (e) => e.tag === 'circle')[0].attrs.get('r')), 10);
  assert.equal(text(findAll(shut, (e) => e.tag === 'text')[0]), '7');
  // 가운데의 동그라미를 누르면 1차 가지가 접힌 채 나온다
  void shut.handlers.get('click')!({});
  await t.settle();
  assert.deepEqual(t.lay().nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3']);
  assert.deepEqual([t.box('n2').collapsed, t.box('n3').collapsed], [true, true]);
  // 가지 하나를 펴면 그 아래의 자식 있는 노드는 접혀 있다
  t.run("toggleCollapse('n2')");
  assert.deepEqual(t.lay().nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3', 'n4', 'n5']);
  assert.equal(t.box('n4').collapsed, true);
  assert.equal(t.el('foldBtn').disabled, false);
  await t.click('unfoldBtn');
  assert.equal(t.lay().nodes.length, 8);
  assert.equal(t.el('unfoldBtn').disabled, true);
  // 가운데를 고르고 Space 를 눌러도 접고 편다
  const key = (k: string) => t.docHandlers.get('keydown')!({ key: k, target: { tagName: 'DIV' }, preventDefault() {} });
  await t.select('n1');
  key(' ');
  assert.deepEqual(t.lay().nodes.map((n) => n.id), ['n1']);
  key(' ');
  assert.equal(t.lay().nodes.length, 8);
  // 가운데가 접힌 동안 Tab 으로 아래 노드를 더하면 가운데를 편다
  key(' ');
  key('Tab');
  assert.deepEqual(t.get('entry'), { kind: 'child', parent: 'n1' });
  await t.typeName('사건');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.add', as: '$new', input: { parent: 'n1', title: '사건' } }]);
  assert.equal((t.get('[...collapsed]') as string[]).includes('n1'), false);
  assert.equal(t.lay().nodes.length, 9);
  // 녹화: 이미 접힌 것은 다시 적지 않고, 잎 쪽부터 가운데 쪽으로 적어 가운데 주제가 마지막이다. 보는 곳이 바뀐 것도 적는다
  t.run("toggleCollapse('n3')");
  t.run('var __now = 1000; clock = () => __now');
  await t.click('recBtn');
  t.run('__now = 1500');
  await t.click('foldBtn');
  await t.click('recBtn');
  const sent = t.ops().at(-1)!;
  assert.equal(sent[0].op, 'recording.add');
  assert.deepEqual(sent[0].input.start.folded, ['n3']);
  assert.deepEqual(sent[0].input.events.map((e: any) => [e.at, e.do, e.node ?? null]), [[500, 'fold', 'n7'], [500, 'fold', 'n4'], [500, 'fold', 'n2'], [500, 'fold', 'n1'], [500, 'view', null]]);
});

test('SVG 저장: 출력 형식에 svg 가 있을 때만 켜고, 지금 기준으로 saveOutput 을 부른다', async () => {
  const t = await setup();
  await t.click('saveBtn');
  assert.deepEqual(t.calls.find((c) => c.method === 'saveOutput')!.params, { base: await t.w.latest(), format: 'svg' });
  assert.match(t.el('toast').textContent, /Saved 새 소설의 세계\.svg/);
  const off = await setup({ caps: { output: ['html'] } });
  assert.equal(off.el('saveBtn').disabled, true);
  assert.match(off.el('saveNote').textContent, /only from the screen being edited now/);
});

test('고르기만 한 것: 고른 것이 바뀔 때마다 setPick 으로 알리고, 풀면 null 을 보내며, 호스트가 받지 않으면 부르지 않는다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  const picks = () => t.calls.filter((c) => c.method === 'setPick').map((c) => c.params);
  assert.deepEqual(picks(), [], '고른 것이 없으면 부르지 않는다');
  await t.select('n2');
  const base = await t.w.latest();
  assert.deepEqual(picks(), [{ base, payload: { format: 'aic.mindmap/selection-1', rev: base, nodes: ['n2'], links: [], collapsed: [], labels: { n2: '인물' } }, records: ['n2'] }]);
  await t.select('n6', true);
  assert.deepEqual(picks().at(-1).records, ['n2', 'n6']);
  // 같은 것을 다시 그려도 또 부르지 않는다
  const n = picks().length;
  await t.click('fitBtn');
  assert.equal(picks().length, n);
  // 보낸 뒤에는 코어가 지우므로 null 을 보내지 않는다
  await t.click('shareBtn');
  assert.equal(picks().length, n);
  t.run('clearSelection()');
  assert.equal(picks().at(-1), null);
  assert.equal(picks().length, n + 1);
  // 논리가 고르기만 한 것도 같은 함수로 설명한다
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(mindmap, 'describeSelection' as 'describe', [snap, { selection: picks()[1].payload, redrawn: null, current: base }] as never) as any;
  assert.deepEqual(described.targets, ['n2', 'n6']);
  const off = await setup();
  await off.select('n2');
  assert.equal(off.calls.filter((c) => c.method === 'setPick').length, 0);
});

test('PNG 저장: 출력 형식에 png 가 있을 때만 버튼이 보이고, 가장 긴 변의 크기를 주어 saveOutput 을 부른다', async () => {
  const t = await setup({ caps: { output: ['html', 'svg', 'png'] } });
  assert.equal(t.el('savePngBtn').hidden, false);
  await t.click('savePngBtn');
  assert.deepEqual(t.calls.find((c) => c.method === 'saveOutput')!.params, { base: await t.w.latest(), format: 'png', size: 2048 });
  const off = await setup();
  assert.equal(off.el('savePngBtn').hidden, true);
});

test('HTML 저장: 출력 형식에 html 이 있을 때만 버튼이 보이고, 지금 기준으로 html 형식을 주어 saveOutput 을 부른다', async () => {
  const t = await setup();
  assert.equal(t.el('saveHtmlBtn').hidden, false);
  assert.equal(t.el('saveHtmlBtn').disabled, false);
  assert.match(html, /<button type="button" class="btn" id="saveHtmlBtn" title="One HTML file that opens by itself in a browser[^"]*fold branches" hidden>Save as HTML<\/button>/);
  await t.click('saveMenuBtn');
  await t.click('saveHtmlBtn');
  assert.deepEqual(t.calls.find((c) => c.method === 'saveOutput')!.params, { base: await t.w.latest(), format: 'html' });
  assert.match(t.el('toast').textContent, /Saved 새 소설의 세계\.html/);
  assert.equal(t.el('saveMenu').hidden, true, '저장하면 닫힌다');
  const off = await setup({ caps: { output: ['svg'] } });
  assert.equal(off.el('saveHtmlBtn').hidden, true);
  const view = await setup({ caps: { edit: false, conceptSelection: false, output: undefined } });
  assert.equal(view.el('saveHtmlBtn').hidden, true);
  const empty = await setup({ empty: true });
  assert.equal(empty.el('saveHtmlBtn').disabled, true);
});

test('간단한 화면: 옆 칸은 숨긴 채 시작해 버튼으로 열고, 고른 것이 없으면 도구가 없으며, 도구는 아이콘 버튼이고, 쓰는 법과 저장은 접힌 칸에 있다', async () => {
  assert.match(html, /<aside id="panel" hidden>/);
  assert.match(html, /<div class="pop" id="helpBox" hidden>/);
  assert.match(html, /<div class="pop" id="saveMenu" hidden>/);
  const t = await setup();
  assert.equal(t.el('picked').children.length, 0, '고른 것이 없으면 아무것도 그리지 않는다');
  await t.select('n2');
  const tools = findAll(t.el('picked'), (e) => e.tag === 'button' && !(e.className ?? '').includes('swatch'));
  assert.deepEqual(tools.map((e) => e.attrs.get('aria-label')), ['Rename', '+ Node below', '+ Sibling node', 'Connect', 'Move to the left', 'Delete', 'Show stickers', 'Tell the AI']);
  assert.ok(tools.every((e) => text(e) === '' && e.attrs.get('title') === e.attrs.get('aria-label')), '글자 없이 아이콘만 그리고 이름은 title 에 둔다');
  assert.doesNotMatch(text(t.el('picked')), /Tab adds a node below/);
  await t.click('panelBtn');
  assert.equal(t.el('panel').hidden, false);
  assert.equal(t.el('panelBtn').attrs.get('aria-expanded'), 'true');
  await t.click('panelBtn');
  assert.equal(t.el('panel').hidden, true);
  await t.press(t.el('picked'), 'Tell the AI');
  assert.equal(t.el('panel').hidden, false);
  await t.click('helpBtn');
  assert.equal(t.el('helpBox').hidden, false);
  await t.click('saveMenuBtn');
  assert.deepEqual([t.el('helpBox').hidden, t.el('saveMenu').hidden], [true, false], '접힌 칸은 하나만 열린다');
  await t.click('saveBtn');
  assert.equal(t.el('saveMenu').hidden, true, '저장하면 닫힌다');
});

test('읽기만 하는 보기: 고치는 도구가 없고 선택을 보내지 못하며, 접기와 고르기는 된다', async () => {
  const t = await setup({ caps: { edit: false, conceptSelection: false, output: undefined } });
  await t.select('n2');
  assert.deepEqual(t.buttons(t.el('picked')), []);
  assert.deepEqual(t.buttons(t.el('stickers')), []);
  assert.match(text(t.el('picked')), /\(n2\) 인물/);
  assert.equal(t.el('shareBtn').disabled, true);
  assert.equal(t.el('saveBtn').disabled, true);
  t.run("startEntry({ kind: 'rename', node: 'n2' })");
  assert.equal(t.get('entry'), null);
  assert.equal(t.run('removeSelected()'), null);
  t.run("toggleCollapse('n2')");
  assert.equal(t.lay().nodes.length, 4);
  assert.equal(t.ops().length, 0);
  // 보기 탭에서는 호스트가 안내를 적으므로 화면 안에 겹쳐 적지 않는다
  assert.equal(t.el('readOnlyNote').hidden, true);
});

test('AI 의 아직 합쳐지지 않은 변경도 그리고 표시하며, 지워진 것은 고른 것에서 빠진다', async () => {
  const t = await setup();
  await t.select('n6');
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [
    { op: 'node.add', input: { parent: 'n2', title: '조력자' } },
    { op: 'node.remove', input: { node: 'n6' } },
  ]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.match(t.nodeEl('n7').attrs.get('class')!, /others/);
  assert.equal(t.nodeEl('n6'), undefined);
  assert.deepEqual(t.get('selNodes'), []);
  assert.equal(t.lay().links.length, 0);
  // 다시 그린 것도 알린다
  const rendered = t.posted.filter((p) => p.event === 'rendered');
  assert.equal(t.tokens.get(rendered.at(-1)!.token), await t.w.latest());
});

test('스티커: 글을 적어 붙이면 메모와 스티커가 한 요청으로 생기고, 노드에 메모 수가 보인다', async () => {
  const t = await setup();
  assert.match(text(t.el('stickers')), /Select one node to attach a sticker to it/);
  await t.select('n5');
  assert.match(text(t.el('stickers')), /No stickers on \(n5\) 적대자/);
  await t.press(t.el('stickers'), '+ Sticker');
  assert.equal(t.el('stickerForm').hidden, false);
  // 빈 글은 보내지 않는다
  const before = t.ops().length;
  await t.click('stickerSave');
  assert.equal(t.ops().length, before);
  assert.match(t.el('toast').textContent, /Write the text for the sticker/);
  t.el('stickerText').value = '  항구를 지배하게 된 까닭은 아직 정하지 않았다  ';
  await t.click('stickerSave');
  assert.deepEqual(t.ops().at(-1), [
    { op: 'core.memo.add', as: '$memo', input: { text: '항구를 지배하게 된 까닭은 아직 정하지 않았다' } },
    { op: 'sticker.add', input: { memo: '$memo', node: 'n5' } },
  ]);
  assert.equal(t.el('stickerForm').hidden, true);
  const memos = (await t.w.reads.readMemos(t.w.human)).memos;
  assert.deepEqual(memos.map((m) => m.stickers), [1], '메모함에 새 메모가 스티커 1개로 생겼다');
  assert.match(text(t.el('stickers')), /1 sticker on \(n5\) 적대자항구를 지배하게 된 까닭은 아직 정하지 않았다\(st1\) memo memo\d+/);
  const badge = findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n5');
  assert.equal(badge.length, 1);
  assert.match(text(badge[0]), /^1/);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-notes')).length, 1);
  // 스티커까지 같은 기준으로 그린 뒤에 그렸다고 알린다
  const rendered = t.posted.filter((x) => x.event === 'rendered');
  assert.equal(t.tokens.get(rendered.at(-1)!.token), await t.w.latest());
});

test('스티커: 메모함의 메모를 골라 붙이고, 글을 고치고, 다른 노드로 옮기고, 뗀다', async () => {
  const t = await setup();
  const made = ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'core.memo.add', as: '$m', input: { text: '등대는 3장에서 무너진다' } }]));
  const memo = made.ids.$m;
  await t.emit({ event: 'change', rev: made.revision });
  await t.select('n6');
  await t.press(t.el('stickers'), '+ Sticker');
  const pick = findAll(t.el('memoPick'), (e) => e.tag === 'select')[0];
  assert.ok(pick, '메모함의 메모를 고르는 칸');
  assert.match(text(pick), new RegExp(`${memo}: 등대는 3장에서 무너진다`));
  void pick.handlers.get('change')!({ target: { value: memo } });
  await t.settle();
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.add', input: { memo, node: 'n6' } }]);
  assert.equal((await t.w.reads.readMemos(t.w.human)).memos.filter((m) => !m.deleted).length, 1, '메모를 복제하지 않는다');
  // 이미 붙은 메모는 고르는 목록에 나오지 않는다
  await t.press(t.el('stickers'), '+ Sticker');
  assert.match(text(t.el('memoPick')), /There are no other memos in the memo box to attach/);
  await t.click('stickerCancel');
  // 고치기: 바꾼 것이 없으면 보내지 않는다
  const before = t.ops().length;
  await t.press(t.el('stickers'), 'Edit');
  assert.equal(t.el('stickerText').value, '등대는 3장에서 무너진다');
  await t.click('stickerSave');
  assert.equal(t.ops().length, before);
  await t.press(t.el('stickers'), 'Edit');
  t.el('stickerText').value = '등대는 4장에서 무너진다';
  await t.click('stickerSave');
  assert.deepEqual(t.ops().at(-1), [{ op: 'core.memo.update', input: { memo, text: '등대는 4장에서 무너진다' } }]);
  assert.match(text(t.el('stickers')), /등대는 4장에서 무너진다/);
  // 옮기기: 누른 노드에 옮겨 붙는다
  await t.press(t.el('stickers'), 'Move');
  assert.equal(t.get('stickerMove'), 'st1');
  assert.match(text(t.el('picked')), /Click the node to attach sticker \(st1\) to/);
  await t.select('n4');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n4' } }]);
  assert.deepEqual([t.get('stickerMove'), t.get('selNodes')], [null, ['n4']]);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n4').length, 1);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n6').length, 0);
  // 떼기: 메모는 메모함에 남는다
  await t.press(t.el('stickers'), 'Remove');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.remove', input: { sticker: 'st1' } }]);
  assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-notes')).length, 0);
  assert.equal((await t.w.reads.readMemos(t.w.human)).memos.find((m) => m.id === memo)!.deleted, false);
});

test('스티커: 노드를 지워도 남아 옆 칸에 보이고 다른 노드로 옮길 수 있으며, 지워진 메모의 스티커는 그리지 않는다', async () => {
  const t = await setup();
  const made = ok(await t.w.apply(t.w.human, await t.w.latest(), [
    { op: 'core.memo.add', as: '$m', input: { text: '주인공의 이름을 정해야 한다' } },
    { op: 'sticker.add', input: { memo: '$m', node: 'n4' } },
    { op: 'core.memo.add', as: '$k', input: { text: '지울 메모' } },
    { op: 'sticker.add', input: { memo: '$k', node: 'n2' } },
  ]));
  await t.emit({ event: 'change', rev: made.revision });
  assert.equal(t.el('orphanBox').hidden, true);
  await t.select('n4');
  await t.press(t.el('picked'), 'Delete');
  assert.deepEqual(t.ops().at(-1), [{ op: 'node.remove', input: { node: 'n4' } }]);
  assert.equal(t.el('orphanBox').hidden, false);
  assert.match(text(t.el('orphans')), /주인공의 이름을 정해야 한다\(st1\) memo memo\d+, deleted node n4/);
  // 옆 칸이 닫혀 있어도 위쪽 줄에 수가 보이고, 그것을 누르면 옆 칸이 열리며 표시는 사라진다
  assert.deepEqual([t.el('panelNote').hidden, t.el('panelNote').textContent], [false, '1 sticker on deleted nodes']);
  await t.click('panelNote');
  assert.deepEqual([t.el('panel').hidden, t.el('panelNote').hidden], [false, true]);
  await t.click('panelBtn');
  assert.equal(t.el('panelNote').hidden, false);
  await t.press(t.el('orphans'), 'Move');
  await t.select('n5');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sticker.attach', input: { sticker: 'st1', node: 'n5' } }]);
  assert.equal(t.el('orphanBox').hidden, true);
  // 스티커가 있는 메모를 지우면(경고를 넘겨) 그 스티커는 그리지 않는다
  const rev = await t.w.latest();
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n2').length, 1);
  const warned = await t.w.apply(t.w.human, rev, [{ op: 'core.memo.remove', input: { memo: made.ids.$k } }]);
  assert.equal(warned.ok, false, '스티커가 있는 메모는 먼저 경고한다');
  ok(await t.w.apply(t.w.human, rev, [{ op: 'core.memo.remove', input: { memo: made.ids.$k, confirm: ['st2'] } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.equal(findAll(t.el('world'), (e) => e.attrs.get('data-notes') === 'n2').length, 0);
  await t.select('n2');
  assert.match(text(t.el('stickers')), /No stickers on \(n2\) 인물/);
});

// ---- 녹화와 재생 순서(032 39절) ----

test('녹화: 켜고 접고 확대한 것을 시각과 함께 적어 recording.add 로 보내고, 끝낸 녹화가 고른 것이 되어 말과 함께 간다', async () => {
  const t = await setup({ caps: { conceptPick: true } });
  t.run('var __now = 1000; clock = () => __now');
  assert.equal(t.el('recBtn').disabled, false);
  await t.click('recBtn');
  assert.equal(t.el('recBtn').className, 'btn icon rec on');
  assert.equal(t.el('recBtn').attrs.get('aria-label'), 'Stop recording');
  assert.equal(t.el('recNote').hidden, false);
  const startBox = t.get('viewBoxNow()');
  // 사람이 보는 곳을 정하지 않았으면 접을 때 그림 전체에 다시 맞춘다. 그 보는 곳도 적는다
  t.run("__now = 1800; toggleCollapse('n2')");
  // 잇달아 온 확대는 마지막 모습 하나로 적는다
  t.run('__now = 3000; zoomCenter(1.25)');
  t.run('__now = 3100; zoomCenter(1.25)');
  const zoomed = t.get('viewBoxNow()');
  // 보는 곳을 정한 뒤에는 펴도 가운데 주제가 움직이지 않아 보는 곳이 그대로다
  t.run("__now = 6000; toggleCollapse('n2')");
  assert.deepEqual(t.get('viewBoxNow()'), zoomed);
  await t.click('recBtn');
  assert.equal(t.el('recBtn').className, 'btn icon rec');
  const sent = t.ops().at(-1)!;
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].op, sent[0].as], ['recording.add', '$rec']);
  assert.deepEqual(sent[0].input.start, { folded: [], view: { box: startBox } });
  assert.deepEqual(sent[0].input.events.map((e: any) => [e.at, e.do, e.node ?? null]), [[800, 'fold', 'n2'], [800, 'view', null], [2100, 'view', null], [5000, 'unfold', 'n2']]);
  assert.deepEqual(sent[0].input.events[2].box, zoomed);
  // 좌표는 가운데 주제의 가운데가 (0, 0) 이다. 처음에는 그림 전체가 가운데에 맞춰 보인다
  assert.ok(startBox.x < 0 && startBox.y < 0 && startBox.w > 0 && startBox.h > 0);
  // 끝낸 녹화가 고른 것이 되고, 위쪽의 말할 칸과 도구가 뜬다
  assert.deepEqual(t.get('selPlay'), { kind: 'recording', id: 'rec1' });
  assert.equal(t.el('quickTalk').hidden, false);
  assert.match(text(t.el('picked')), /Recording \(rec1\) Recording 14 actions, 5 sTell the AI in the box above/);
  assert.deepEqual(t.buttons(t.el('picked')), ['Play', 'Make a playback sequence as it is', 'Delete']);
  assert.match(t.el('toast').textContent, /Saved recording rec1/);
  const pick = t.calls.filter((c) => c.method === 'setPick').at(-1)!.params;
  assert.deepEqual([pick.records, pick.payload.recordings, pick.payload.labels], [['rec1'], ['rec1'], { rec1: 'Recording 1' }]);
  t.el('said').value = '부드럽게 이어지게 다듬어 줘';
  await t.click('quickSend');
  const share = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!.params;
  assert.deepEqual([share.records, share.payload.nodes, share.payload.recordings, share.said], [['rec1'], [], ['rec1'], '부드럽게 이어지게 다듬어 줘']);
  // 논리가 그 선택을 AI 가 읽을 글로 옮긴다
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const described = runner.call(mindmap, 'describeSelection' as 'describe', [snap, { selection: share.payload, redrawn: null, current: share.base }] as never) as any;
  assert.match(described.text, /Selected recordings \(1\)/);
  assert.match(described.text, / {2}at 0\.8s fold n2 \(인물\)\n {2}at 0\.8s view box /);
  assert.deepEqual(described.targets, ['rec1']);
  // 노드를 고르면 녹화는 고른 것에서 빠진다
  await t.select('n3');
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
  const t = await setup({});
  assert.equal(t.el('recBtn').attrs.get('aria-pressed'), 'false');
  await t.click('recBtn');
  assert.equal(t.el('recBtn').attrs.get('aria-pressed'), 'true');
  assert.equal(t.el('recBtn').attrs.get('title'), 'Stop recording');
  assert.match(text(t.el('recNote')), /click the red square to stop/);
});

test('녹화: 아무것도 하지 않고 끝내면 보내지 않고, 편집하지 못하는 화면에서는 녹화 버튼이 꺼진다', async () => {
  const t = await setup();
  await t.click('recBtn');
  const n = t.ops().length;
  await t.click('recBtn');
  assert.equal(t.ops().length, n);
  assert.match(t.el('toast').textContent, /Nothing was recorded/);
  assert.equal(t.get('rec'), null);
  const view = await setup({ caps: { edit: false } });
  assert.equal(view.el('recBtn').disabled, true);
  const empty = await setup({ empty: true });
  assert.equal(empty.el('recBtn').disabled, true);
});

const REC_INPUT = {
  start: { folded: ['n2', 'n3'], view: 'all' },
  events: [{ at: 500, do: 'unfold', node: 'n2' }, { at: 3000, do: 'view', box: { x: 0, y: -150, w: 500, h: 300 } }, { at: 5000, do: 'unfold', node: 'n3' }],
};

test('미리보기와 단계 목록: 저장할 파일과 같은 글을 그림으로 보이고, 차례 바꾸기와 지우기와 길이와 되풀이를 sequence.update 로 보낸다', async () => {
  const t = await setup({ caps: { outputView: true } });
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'recording.add', input: REC_INPUT }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  // 옆 칸의 목록에서 고른다
  assert.match(text(t.el('playList')), /Recording \(rec1\) Recording 13 actions, 5 s/);
  await t.press(t.el('playList'), 'Recording (rec1) Recording 1');
  assert.deepEqual(t.get('selPlay'), { kind: 'recording', id: 'rec1' });
  // 녹화의 미리보기는 기계적으로 바꾼 재생 순서다
  const body = (await t.w.reads.readConcept(t.w.human)).body as any;
  const parts = () => mmSequenceParts(body.nodes, body.links);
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
  // 다시 재생하면 주소의 번호가 바뀌어 브라우저가 처음부터 돌린다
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
  assert.deepEqual(stepTexts(), ['1. Unfold 인물', '2. Wait', '3. Show a fixed area', '4. Wait', '5. Unfold 장소']);
  assert.match(text(t.el('playList')), /Starts with 2 nodes folded/);
  assert.match(text(t.el('picked')), /Playback sequence \(sq1\) Sequence 15 steps, [\d.]+ s, plays once/);
  // 미리보기의 글은 논리가 저장할 파일의 글과 같다(파일에는 버전을 적은 주석 한 줄이 더 있다)
  await t.press(t.el('picked'), 'Play');
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const file = runner.call(mindmap, 'renderOutput' as 'describe', [snap, { format: 'svg', view: { sequence: 'sq1' } }] as never) as any;
  assert.equal(picture().svg, file.content.replace(/\n<!--[^\n]*-->/, ''));
  await t.click('playerClose');
  // 길이 고치기
  const seconds = (i: number) => findAll(stepEls()[i], (e) => e.tag === 'input')[0];
  assert.equal(seconds(0).attrs.get('value'), '0.6');
  void seconds(0).handlers.get('change')!({ target: { value: '1.5' } });
  await t.settle();
  let last = t.ops().at(-1)![0];
  assert.deepEqual([last.op, last.input.sequence, last.input.steps.length, last.input.steps[0]], ['sequence.update', 'sq1', 5, { do: 'unfold', node: 'n2', seconds: 1.5, ease: 'ease-in-out', together: false }]);
  assert.equal(seconds(0).attrs.get('value'), '1.5');
  // 차례 바꾸기와 지우기
  await t.press(t.el('playList'), 'Move step 2 up');
  assert.deepEqual(stepTexts().slice(0, 2), ['1. Wait', '2. Unfold 인물']);
  await t.press(t.el('playList'), 'Remove step 1');
  assert.deepEqual(stepTexts(), ['1. Unfold 인물', '2. Show a fixed area', '3. Wait', '4. Unfold 장소']);
  assert.ok(findAll(stepEls()[0], (e) => e.attrs.get('aria-label') === 'Move step 1 up')[0].attrs.has('disabled'));
  // 한 번 재생과 되풀이
  await t.press(t.el('playList'), 'Plays once. Click to repeat');
  assert.deepEqual(t.ops().at(-1), [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]);
  assert.ok(t.buttons(t.el('playList')).includes('Repeats. Click to play once'));
  assert.match(text(t.el('picked')), /repeats/);
  // 움직이는 SVG 저장: 재생 순서의 id 를 view 로 보낸다
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(t.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params, { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
  assert.match(t.el('toast').textContent, /^Saved 새 소설의 세계-Sequence 1\.svg\. It plays by itself/);
  // 지워진 노드를 가리키는 단계는 건너뛴다고 보인다
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'node.remove', input: { node: 'n3' } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  assert.match(stepTexts().at(-1)!, /^4\. Unfold n3 \(skipped: the node is gone\)$/);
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
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]));
  await t.emit({ event: 'change', rev: await t.w.latest() });
  t.run("selectPlay('sequence', 'sq1')");
  const save = findAll(t.el('picked'), (e) => e.tag === 'button' && e.attrs.get('aria-label') === 'Save the moving SVG')[0];
  assert.ok(save.attrs.has('disabled'));
  assert.equal(save.attrs.get('title'), 'This AIC version cannot save a moving SVG yet');
  // 보기만 하는 화면에서는 재생만 한다
  const view = await setup({ caps: { edit: false } });
  ok(await view.w.apply(view.w.human, await view.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]));
  await view.emit({ event: 'change', rev: await view.w.latest() });
  view.run("selectPlay('sequence', 'sq1')");
  assert.deepEqual(view.buttons(view.el('picked')), ['Play', 'Save the moving SVG', 'Show steps']);
  assert.equal(findAll(view.el('playList'), (e) => e.tag === 'input').length, 0);
  // 저장하지 못하는 화면에서는 투명 배경 체크 상자도 꺼져 있다
  const box = findAll(t.el('picked'), (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox')[0];
  assert.ok(box.attrs.has('disabled'));
});

test('투명 배경: 체크를 켜면 저장 요청의 view 에 transparent: true 가 가고 미리보기도 배경 없이 그리며, 끄면 가지 않고, 그 브라우저에만 기억한다', async () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } };
  const t = await setup({ caps: { outputView: true }, storage });
  ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { start: { folded: ['n2'] }, steps: [{ do: 'unfold', node: 'n2' }] } }]));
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
    return (runner.call(mindmap, 'renderOutput' as 'describe', [snap, { format: 'svg', view }] as never) as any).content.replace(/\n<!--[^\n]*-->/, '');
  };
  // 저장 버튼 바로 옆에 있고 처음에는 꺼져 있다
  const tools = t.el('picked').children.flatMap((c) => (c instanceof FakeEl && c.className === 'actions' ? c.children : [])).filter((c) => c instanceof FakeEl) as FakeEl[];
  const at = tools.findIndex((e) => e.attrs.get('aria-label') === 'Save the moving SVG');
  assert.equal(tools[at + 1].tag, 'label');
  assert.equal(text(tools[at + 1]), 'Transparent background');
  assert.equal(checkbox().attrs.has('checked'), false);
  assert.equal(checkbox().attrs.has('disabled'), false);
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(saved(), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
  await t.press(t.el('picked'), 'Play');
  assert.equal(picture().clear, false);
  assert.equal(picture().svg, await fileOf({ sequence: 'sq1' }));
  await t.click('playerClose');
  // 켜면 view 에 transparent: true 가 가고, 미리보기도 저장할 파일과 같은 글이다
  void checkbox().handlers.get('change')!({ target: { checked: true } });
  await t.settle();
  assert.equal(kept.get('aic.mindmap.transparent'), '1');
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
  assert.equal(kept.get('aic.mindmap.transparent'), '0');
  await t.press(t.el('picked'), 'Save the moving SVG');
  assert.deepEqual(saved(), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
  // 작업 데이터에는 넣지 않는다(조작이 가지 않는다)
  assert.equal(t.ops().length, 0);
  // 새로 연 화면은 기억한 선택으로 시작한다
  kept.set('aic.mindmap.transparent', '1');
  const again = await setup({ caps: { outputView: true }, storage });
  ok(await again.w.apply(again.w.human, await again.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]));
  await again.emit({ event: 'change', rev: await again.w.latest() });
  again.run("selectPlay('sequence', 'sq1')");
  await again.press(again.el('picked'), 'Save the moving SVG');
  assert.deepEqual(again.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params.view, { sequence: 'sq1', transparent: true });
});

test('투명 배경: localStorage 가 던져도 화면이 그려지고 꺼짐으로 시작하며, 켜고 끄기는 그 화면 안에서 된다', async () => {
  for (const storage of ['throw', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } }] as const) {
    const t = await setup({ caps: { outputView: true }, storage });
    assert.equal(findAll(t.el('world'), (e) => e.attrs.has('data-node')).length, 6, '그림이 그려진다');
    assert.equal(t.get('clearBg'), false);
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: 'n2' }] } }]));
    await t.emit({ event: 'change', rev: await t.w.latest() });
    t.run("selectPlay('sequence', 'sq1')");
    const checkbox = findAll(t.el('picked'), (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox')[0];
    void checkbox.handlers.get('change')!({ target: { checked: true } });
    await t.settle();
    await t.press(t.el('picked'), 'Save the moving SVG');
    assert.deepEqual(t.calls.filter((c) => c.method === 'saveOutput').at(-1)!.params.view, { sequence: 'sq1', transparent: true });
  }
});

test('보는 곳을 정한 뒤에는 접거나 노드를 더해도 가운데 주제가 화면의 같은 곳에 있다', async () => {
  const t = await setup();
  t.run('zoomCenter(1.25)');
  const at = () => {
    const v = t.get('view') as { k: number; tx: number; ty: number };
    const b = t.box('n1');
    return [Math.round((b.x * v.k + v.tx) * 100) / 100, Math.round((b.y * v.k + v.ty) * 100) / 100];
  };
  const before = at();
  t.run("toggleCollapse('n2')");
  assert.deepEqual(at(), before);
  await t.select('n3');
  void t.run('addChild()');
  await t.typeName('아주 긴 이름을 가진 새 노드가 왼쪽 끝을 더 멀리 민다');
  assert.deepEqual(at(), before);
});

// ---- 화면의 언어(plugin-guide 3.7절, 4.4절). 영어가 기본이고 호스트가 language 로 "ko" 를 줄 때만 한국어를 보인다 ----

/** 화면 파일에서 사전, t() 와 tn() 에 준 영어 원문, index.html 에 적힌 고정 글을 꺼낸다. */
function screenTexts() {
  const dictSrc = SCRIPT.slice(SCRIPT.indexOf('// i18n:begin'), SCRIPT.indexOf('// i18n:end'));
  const KO = vm.runInNewContext(`${dictSrc}; KO`) as Record<string, string>;
  const code = SCRIPT.replace(dictSrc, '');
  // 원문에는 작은따옴표와 역빗금을 쓰지 않는다
  const used = new Set<string>();
  for (const m of code.matchAll(/\bt\(\s*'([^']*)'/g)) used.add(m[1]);
  for (const m of code.matchAll(/\btn\([^,]+,\s*'([^']*)',\s*'([^']*)'/g)) { used.add(m[1]); used.add(m[2]); }
  const body = html.slice(html.indexOf('<body>'), html.lastIndexOf('<script>'));
  const fixed = new Set<string>();
  for (const m of body.matchAll(/\s(?:title|aria-label|placeholder)="([^"]*)"/g)) fixed.add(m[1]);
  for (const m of body.matchAll(/>([^<>]+)</g)) if (m[1].trim()) fixed.add(m[1].trim());
  return { KO, code, used, fixed };
}
const slots = (x: string) => [...x.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('한국어 사전: t() 에 준 영어 원문과 index.html 의 고정 글마다 한국어가 있고, 쓰이지 않는 항목이 없으며, {name} 자리가 두 언어에서 같다', () => {
  const { KO, code, used, fixed } = screenTexts();
  assert.ok(used.size > 100 && fixed.size > 25, `찾은 글이 너무 적다: ${used.size}, ${fixed.size}`);
  assert.deepEqual([...used, ...fixed].filter((k) => !Object.hasOwn(KO, k)), [], '사전에 없는 글');
  assert.deepEqual(Object.keys(KO).filter((k) => !used.has(k) && !fixed.has(k)), [], '쓰이지 않는 사전 항목');
  for (const [en, ko] of Object.entries(KO)) {
    assert.deepEqual(slots(ko), slots(en), `{name} 자리가 다르다: ${en}`);
    assert.match(ko, /[가-힣]/, `한국어가 아니다: ${en}`);
    assert.doesNotMatch(ko, /[—·]|단추/, `쓰지 않는 글자나 말: ${ko}`);
    assert.doesNotMatch(en, /[가-힣]/, `영어 원문에 한글: ${en}`);
  }
  // t() 와 tn() 은 글자 그대로 적은 원문만 받는다. 변수나 템플릿 문자열을 주면 사전 검사에서 빠진다
  assert.deepEqual([...code.matchAll(/\bt\(\s*([^'\s)])/g)].map((m) => m[0]).filter((x) => x !== 't(n' && x !== 't(t'), [],'글자 그대로가 아닌 t() 호출');
  // 사전 밖의 스크립트에는 한글 글이 없다(주석 제외)
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
  assert.deepEqual(noComments.match(/[가-힣]+/g) ?? [], [], '사전 밖에 적힌 한글');
});

test('language 가 "ko" 면 화면이 만드는 글이 한국어로 보이고, 없거나 다른 값이면 영어다', async () => {
  const ko = await setup({ caps: { language: 'ko' } });
  assert.equal(ko.get('lang'), 'ko');
  await ko.select('n2');
  assert.ok(ko.buttons(ko.el('picked')).includes('이름 바꾸기'), JSON.stringify(ko.buttons(ko.el('picked'))));
  assert.match(text(ko.el('picked')), /\(n1\) 새 소설의 세계 아래, 오른쪽 가지, 아래 노드 2개/);
  assert.match(text(ko.el('stickers')), /\(n2\) 인물 에 붙은 스티커가 없습니다/);
  assert.equal(ko.el('talkNote').textContent, '고른 1개와 아래에 적은 말을 AI 에 보냅니다.');
  // 아래 노드가 있는 노드는 한 번 더 물어 지운다. 그 안내도 한국어다
  await ko.press(ko.el('picked'), '지우기');
  assert.equal(ko.el('toast').textContent, '(n2) 인물 을 지우면 아래 노드 2개와 연결선 1개도 함께 지워집니다. 한 번 더 누르면 지웁니다');
  assert.ok(ko.buttons(ko.el('picked')).includes('지울까요?'));
  // 보낸 조작은 언어와 상관없이 같다
  await ko.press(ko.el('picked'), '지울까요?');
  assert.deepEqual(ko.ops().at(-1), [{ op: 'node.remove', input: { node: 'n2' } }]);

  for (const caps of [{}, { language: 'en' }, { language: 'ja' }]) {
    const en = await setup({ caps });
    assert.equal(en.get('lang'), 'en');
    await en.select('n2');
    assert.ok(en.buttons(en.el('picked')).includes('Rename'));
    await en.press(en.el('picked'), 'Delete');
    assert.equal(en.el('toast').textContent, 'Deleting (n2) 인물 also deletes 2 nodes under it and 1 connecting line. Press again to delete');
  }
});

/** 스토리 화면(p2)을 더해 장면 둘을 두고, p1 의 from 에서 그 장면들로 링크(lnk1)를 건다. to 는 편집 화면을 옮긴다. */
async function linkScenes(w: World, from: string) {
  let n = 0;
  const rid = () => `link-${(n += 1)}`;
  const to = async (instance: string) => assert.equal((await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to: instance })).ok, true);
  const added = (await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: story.manifest.id, title: 'Novel' })) as unknown as { ok: boolean; instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const p2 = added.instance;
  await to(p2);
  const scenes = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['Younghee arrives at the river'] } },
    { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['<b>Chulsoo</b> leaves'] } },
  ], { instance: p2 })).ids as Record<string, string>;
  await to('p1');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from, targets: [scenes.$a, scenes.$b], label: 'Scenes' } }]));
  /** 첫 장면의 제목을 바꾼다. */
  const retitle = async (title: string) => {
    await to(p2);
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.update', input: { row: scenes.$a, title } }], { instance: p2 }));
    await to('p1');
  };
  return { retitle };
}

const linkMarks = (n: unknown) => findAll(n, (e) => e.attrs.has('data-link-mark'));

test('링크: 링크가 있는 노드에만 작은 표시가 있고, 누르면 노드 옆에 다른 화면의 글이 뜨며, 바뀌면 다시 읽고, 링크를 지우면 칸과 표시가 없어진다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  const { retitle } = await linkScenes(t.w, 'n4');
  const before = t.get('lay');
  await t.emit({ event: 'change', rev: null });
  assert.deepEqual(t.get('lay'), before, '배치는 링크와 상관없이 같다');
  const marks = () => linkMarks(t.el('world'));
  const pop = t.el('linkPop');
  assert.deepEqual(marks().map((e) => e.attrs.get('data-link-mark')), ['n4'], '링크가 있는 노드에만 표시');
  assert.equal(marks()[0].attrs.get('aria-label'), 'Show the linked records: Scenes: Novel: 2 records');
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
  assert.match(text(pop), /Scenes/);
  assert.match(text(pop), /Younghee arrives at the river/);
  assert.match(text(pop), /<b>Chulsoo<\/b> leaves/, '글은 HTML 로 읽지 않고 글 그대로 넣는다');
  assert.equal(findAll(pop, (e) => e.tag === 'b').length, 0);
  assert.equal(marks()[0].attrs.get('aria-expanded'), 'true');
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

  await clickMark();
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }]));
  await t.emit({ event: 'change', rev: null });
  assert.equal(marks().length, 0);
  assert.equal(pop.hidden, true);
});

test('링크 칸: 그림을 옮기고 확대하면 노드를 따라가되 그림 칸 안에 있고, 바깥을 누르거나 Esc 를 누르거나 노드가 접히면 닫힌다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  await linkScenes(t.w, 'n4');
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
  // 노드 상자를 가리지 않고 옆에 있다
  const b = t.box('n4');
  const c = t.client(b.x, b.y);
  const r = t.client(b.x + b.w, b.y + b.h);
  assert.ok(at().x >= r.clientX || at().x + 380 <= c.clientX, '노드 옆');

  // 빈 곳을 끌어 그림을 옮기면 칸이 따라오고 닫히지 않는다
  const p0 = at();
  const none = { tagName: 'svg' };
  canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 500, clientY: 300, target: canvas });
  canvas.handlers.get('pointermove')!({ clientX: 480, clientY: 330 });
  canvas.handlers.get('pointerup')!({ clientX: 480, clientY: 330, target: none });
  t.docHandlers.get('click')!({ target: canvas });
  assert.deepEqual([Math.round(at().x - p0.x), Math.round(at().y - p0.y)], [-20, 30]);
  assert.equal(pop.hidden, false);
  // 확대해도, 노드가 끝에 가도 그림 칸 안이다. 노드가 보이는 곳을 벗어나면 감추고 돌아오면 다시 보인다
  t.run('zoomCenter(1.25)');
  inside();
  t.run("view = { k: 1, tx: 980 - boxById.get('n4').x, ty: 690 - boxById.get('n4').y }; applyView()");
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
  canvas.handlers.get('pointerdown')!({ button: 0, pointerId: 1, clientX: 5, clientY: 5, target: canvas });
  canvas.handlers.get('pointerup')!({ clientX: 5, clientY: 5, target: canvas });
  assert.equal(pop.hidden, true, '빈 곳 누르기');
  // 노드를 누르면 닫히고 고르기는 그대로 된다
  await open();
  const tap = { button: 0, pointerId: 1, clientX: 5, clientY: 5, stopPropagation() {} };
  t.nodeEl('n2').handlers.get('pointerdown')!(tap);
  canvas.handlers.get('pointerup')!({ ...tap, timeStamp: 10 });
  assert.equal(pop.hidden, true, '노드 누르기');
  assert.deepEqual(t.get('selNodes'), ['n2']);
  // Esc 는 칸을 먼저 닫고 고른 것은 남긴다
  await open();
  t.docHandlers.get('keydown')!({ key: 'Escape', target: { tagName: 'DIV' }, preventDefault() {} });
  assert.equal(pop.hidden, true);
  assert.deepEqual(t.get('selNodes'), ['n2']);
  // 노드가 접힌 곳 아래로 들어가면 닫는다
  await open();
  t.run("toggleCollapse('n2')");
  assert.equal(pop.hidden, true);
  assert.equal(t.get('linkPop'), null);
});

test('링크: 읽기만 하는 보기에서도 보이고, 저장하는 SVG 와 HTML 과 녹화의 그림에는 표시와 글이 들어가지 않는다', async () => {
  const t = await setup({ story: true, caps: { links: true, edit: false, conceptSelection: false, language: 'ko' } });
  await linkScenes(t.w, 'n4');
  ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'recording.add', input: { name: 'r', start: { folded: [] }, events: [{ at: 500, do: 'fold', node: 'n2' }] } }]));
  await t.emit({ event: 'change', rev: null });
  linkMarks(t.el('world'))[0].handlers.get('click')!({ stopPropagation() {} });
  await t.settle();
  assert.match(text(t.el('linkPop')), /Younghee arrives/);
  assert.equal(linkMarks(t.el('world'))[0].attrs.get('aria-label'), '링크한 record 감추기: Scenes: Novel: record 2개');
  t.run(`openPlayer('recording', 'rec1')`);
  const snap = await t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
  const file = (format: string) => {
    const out = runner.call(mindmap, 'renderOutput' as 'describe', [snap, { format }] as never) as any;
    return String(out.content ?? out.text ?? out.body);
  };
  for (const out of [String(t.run('playing.svg')), file('svg'), file('html')]) {
    assert.match(out, /주인공/);
    assert.doesNotMatch(out, /link-mark|linkPop|Scenes|Younghee/);
  }
});

test('링크: capabilities 에 links 가 없는 호스트에는 readLinks 를 묻지 않고 아무것도 보이지 않는다', async () => {
  const t = await setup({ story: true });
  await linkScenes(t.w, 'n4');
  await t.emit({ event: 'change', rev: null });
  assert.equal(t.calls.filter((c) => c.method === 'readLinks').length, 0);
  assert.equal(linkMarks(t.el('world')).length, 0);
  assert.equal(t.el('linkPop').hidden, true);
});
