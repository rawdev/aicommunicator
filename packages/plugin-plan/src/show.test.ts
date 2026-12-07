// 작업 트리 화면이 AI 가 보인 곳(호스트의 show 메시지, draft_ai_show_on_screen.md 6절)을 받는 일. 화면의 스크립트를 통째로 돌리고 DOM 과 호스트만
// 바꿔 끼우는 것은 screen.test.ts 와 같다. 그 파일과 따로 두는 것은 같은 때 다른 작업이 그 파일을 고치고 있어서이고, 틀은 그 파일의 것을 줄여 옮겼다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, world, type World } from '../../../tests/conformance/helpers.ts';
import { plan } from './load.ts';

const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
const SCRIPT = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeNode {}
class FakeEl extends FakeNode {
  children: unknown[] = [];
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  handlers = new Map<string, (e: unknown) => unknown>();
  hidden = false;
  textContent = '';
  innerHTML = '';
  value = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  scrolled = 0;
  constructor(public tag: string) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_m, x: string) => x.toUpperCase())] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => unknown) { this.handlers.set(type, fn); }
  removeEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  focus() {}
  scrollIntoView() { this.scrolled += 1; }
  setSelectionRange() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

async function setup() {
  const w = await world('sqlite::memory:', [plan]);
  const seeded = ok(await w.apply(w.ai, w.first, [
    { op: 'task.add', as: '$목표', input: { title: '첫 화면을 공개한다' } },
    { op: 'task.add', as: '$만들기', input: { parent: '$목표', title: '만든다' } },
    { op: 'task.add', as: '$안', input: { parent: '$만들기', title: '안쪽 일' } },
    { op: 'task.add', as: '$알리기', input: { parent: '$목표', title: '알린다' } },
    { op: 'question.add', as: '$질문', input: { task: '$알리기', text: '어디에 알릴까?', why: '알릴 곳은 사람이 고른다', options: [{ title: '블로그' }, { title: '메일' }] } },
  ]));
  const posted: Array<Record<string, unknown>> = [];
  const ops: unknown[] = [];
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  let last: Promise<unknown> = Promise.resolve();
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human)), renderToken: 't' }),
    readChanges: async () => w.reads.readChanges(w.human),
    applyOperation: async (req) => {
      ops.push(req.steps);
      return w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req });
    },
    capabilities: async () => ({ edit: true, selection: true, conceptSelection: true, conceptPick: true }),
    setPick: async () => ({ ok: true }),
  };
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') { posted.push(JSON.parse(JSON.stringify(msg))); return; }
    const id = msg.id;
    last = answers[msg.method as string](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    CSS: { escape: (x: string) => x },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      body: new FakeEl('body'),
      documentElement: { lang: 'en' },
      title: 'Task Tree',
      activeElement: null,
      addEventListener() {},
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div'));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const get = (code: string) => JSON.parse(String(vm.runInContext(`JSON.stringify(${code}) ?? 'null'`, env)));
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  const stage = () => els.get('stage')!;
  const emit = async (d: Record<string, unknown>) => {
    listener!({ source: parent, data: { aic: 1, ...d } });
    await settle();
  };
  await (run('refresh()') as Promise<void>);
  await settle();
  return { w, ids: seeded.ids as Record<string, string>, posted, ops, run, get, settle, stage, emit };
}

const closeAll = async (w: World) => w.storage.close();
type T = Awaited<ReturnType<typeof setup>>;
const taskEl = (t: T, id: string) => findAll(t.stage(), (e) => e.dataset.task === id)[0];
const questionEl = (t: T, id: string) => findAll(t.stage(), (e) => e.dataset.question === id)[0];
const isAi = (e: FakeEl | undefined) => (e?.className ?? '').split(' ').includes('ai-show');

test('ready 의 supports 에 show 가 있다', async () => {
  const t = await setup();
  try {
    assert.deepEqual(t.posted[0], { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 보인 곳(show): 접힌 가지를 펴고 AI 색으로 칠하며 맨 위의 것으로 스크롤한다. 확대는 없고, 사람의 고른 것과 작업은 그대로다', async () => {
  const t = await setup();
  try {
    // 만든다(만들기)를 접어 안쪽 일(안)을 숨기고, 사람은 알린다(알리기)를 골라 둔다
    t.run(`expanded.delete(${JSON.stringify(t.ids.$만들기)}); render()`);
    assert.equal(taskEl(t, t.ids.$안), undefined);
    taskEl(t, t.ids.$알리기).handlers.get('click')!({ target: { closest: () => null }, stopPropagation() {} });
    await t.settle();
    assert.deepEqual(t.get('[...picked]'), [t.ids.$알리기]);

    await t.emit({ event: 'show', id: 'p1', targets: [t.ids.$안, 'zz'], zoom: true });
    assert.ok(taskEl(t, t.ids.$안), '접힌 가지를 폈다');
    assert.ok(isAi(taskEl(t, t.ids.$안)) && !isAi(taskEl(t, t.ids.$알리기)));
    assert.equal(taskEl(t, t.ids.$안).scrolled, 1, '그 가지로 스크롤한다');
    assert.deepEqual(t.get('[...picked]'), [t.ids.$알리기], '사람의 고른 것은 그대로다');
    assert.ok(taskEl(t, t.ids.$알리기).className.split(' ').includes('picked'));
    assert.deepEqual(t.ops, [], '조작을 보내지 않는다');
    // 다시 그려도 다시 스크롤하지 않는다. 같은 id 는 무시한다
    t.run('render()');
    assert.equal(taskEl(t, t.ids.$안).scrolled, 0);
    await t.emit({ event: 'show', id: 'p1', targets: [t.ids.$목표] });
    assert.ok(isAi(taskEl(t, t.ids.$안)) && !isAi(taskEl(t, t.ids.$목표)));
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 보인 곳(show): 답한 질문은 펼쳐 칠하고, 대안은 그 질문을 칠한다. 다른 곳을 누르거나 그 id 의 show-clear 가 오면 지운다', async () => {
  const t = await setup();
  try {
    const options = t.get(`[...model().options.get(${JSON.stringify(t.ids.$질문)})].map((o) => o.id)`) as string[];
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'question.answer', input: { question: t.ids.$질문, choice: options[0] } }]));
    await (t.run('refresh()') as Promise<void>);
    await t.settle();
    assert.ok(questionEl(t, t.ids.$질문).className.split(' ').includes('compact'), '답한 질문은 한 줄로 접힌다');

    await t.emit({ event: 'show', id: 'q1', targets: [options[1]] });
    const q = questionEl(t, t.ids.$질문);
    assert.ok(!q.className.split(' ').includes('compact'), '펼쳤다');
    assert.ok(isAi(q));
    assert.equal(q.scrolled, 1);

    // 보인 질문 안을 누르면 그대로, 다른 가지를 누르면 지운다
    const stageClick = (el: FakeEl | null) => t.stage().handlers.get('click')!({ target: { closest: (sel: string) => (sel === '[data-target]' ? el : null) } });
    const clears = () => t.posted.filter((p) => p.event === 'show-clear');
    stageClick(questionEl(t, t.ids.$질문));
    assert.equal(t.get('aiShow?.id'), 'q1');
    assert.deepEqual(clears(), [], '보인 질문을 누를 때는 호스트에 알리지 않는다');
    stageClick(taskEl(t, t.ids.$목표));
    assert.equal(t.get('aiShow'), null);
    assert.ok(!isAi(questionEl(t, t.ids.$질문)));
    assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 'q1' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
    // 빈 곳을 눌러도 지운다
    await t.emit({ event: 'show', id: 'q2', targets: [t.ids.$알리기] });
    stageClick(null);
    assert.equal(t.get('aiShow'), null);
    assert.deepEqual(clears().map((p) => p.id), ['q1', 'q2']);
    // show-clear 는 그 id 일 때만 지운다
    await t.emit({ event: 'show', id: 'q3', targets: [t.ids.$알리기] });
    await t.emit({ event: 'show-clear', id: 'q2' });
    assert.equal(t.get('aiShow?.id'), 'q3');
    await t.emit({ event: 'show-clear', id: 'q3' });
    assert.equal(t.get('aiShow'), null);
    assert.ok(!isAi(taskEl(t, t.ids.$알리기)));
    assert.equal(clears().length, 2, '호스트가 보낸 show-clear 는 되돌려 보내지 않는다');
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 보인 곳(show): 아직 읽지 않은 가지는 변경을 읽은 뒤에 펴고 칠한다', async () => {
  const t = await setup();
  try {
    t.run(`expanded.delete(${JSON.stringify(t.ids.$만들기)}); render()`);
    const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'task.add', as: '$새', input: { parent: t.ids.$안, title: '새 일' } }])).ids.$새 as string;
    await t.emit({ event: 'show', id: 'n1', targets: [made] });
    assert.equal(t.get('aiShow.placed'), false);
    await (t.run('refresh()') as Promise<void>);
    await t.settle();
    assert.equal(t.get('aiShow.placed'), true);
    assert.ok(isAi(taskEl(t, made)));
    assert.equal(taskEl(t, made).scrolled, 1);
  } finally {
    await closeAll(t.w);
  }
});
