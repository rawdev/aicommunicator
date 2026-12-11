// 트리 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(tests/e2e/story-rendered.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 버튼의 누름은 화면이 단 click 처리기를 그대로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { animatedSvg, sequenceFromRecording } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot, Switches } from '../../core/src/index.ts';
import { ok, runner, story, world, type World } from '../../../tests/conformance/helpers.ts';
import { treeLayout, treeSequenceParts } from './layout.js';
import { tree } from './load.ts';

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
  value = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(public tag: string, private log: string[] = []) { super(); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; this.log.push('draw'); }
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
  scrolled = 0;
  scrollIntoView() { this.scrolled += 1; }
  setSelectionRange() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
}

const text = (n: unknown): string => (typeof n === 'string' ? n : n instanceof FakeEl ? n.children.map(text).join('') : '');
function findAll(n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) findAll(c, pred, out);
  return out;
}

/** 브라우저의 localStorage 대신 쓴다. 같은 것을 두 화면에 주면 같은 브라우저다. */
class FakeStorage {
  items = new Map<string, string>();
  getItem(k: string) { return this.items.has(k) ? this.items.get(k)! : null; }
  setItem(k: string, v: string) { this.items.set(k, String(v)); }
  removeItem(k: string) { this.items.delete(k); }
}

/**
 * 호스트가 이 화면 하나의 것으로 두는 보기 상태(readViewState, saveViewState) 대신 쓴다. 같은 것을 두 화면에 주면 같은 화면을 다시 연 것이다.
 * gate 를 두면 readViewState 의 답이 그것이 풀릴 때까지 오지 않는다.
 */
type FakeViewState = { value: unknown; saves: unknown[]; gate?: Promise<void> };

/**
 * edit 가 거짓이면 오른쪽 칸의 보기 탭처럼 읽기만 하는 호스트 연결이다. storage 를 빼면 localStorage 가 없는 화면이고, 'throws' 면
 * 실제 호스트처럼(allow-same-origin 없는 sandbox iframe) localStorage 를 읽기만 해도 예외가 난다. viewState 를 주면 호스트가 보기 상태의
 * 두 부름에 답한다(capabilities 의 viewState 는 caps 로 따로 준다).
 */
async function setup(opts: { edit?: boolean; caps?: Record<string, unknown>; storage?: FakeStorage | 'throws'; viewState?: FakeViewState; story?: boolean } = {}) {
  const edit = opts.edit ?? true;
  const sent: string[] = []; // 화면이 보낸 조작(steps)을 JSON 으로 남긴다
  const shared: any[] = []; // 화면이 보낸 선택(shareSelection)
  const picks: any[] = []; // 고르기만 한 것(setPick)
  const saved: any[] = []; // 파일 저장(saveOutput)
  // story 면 스토리 플러그인도 실어 둔다. 링크의 대상이 있는 다른 화면을 만들 때 쓴다
  const w = await world('sqlite::memory:', opts.story ? [tree, story] : [tree]);
  const seeded = ok(await w.apply(w.ai, w.first, [
    { op: 'node.add', as: '$뿌리', input: { title: '첫 공개 준비' } },
    { op: 'node.add', as: '$설치', input: { parent: '$뿌리', title: '설치 파일' } },
    { op: 'node.add', as: '$서명', input: { parent: '$설치', title: '서명' } },
    { op: 'node.add', as: '$알림', input: { parent: '$뿌리', title: '알리기' } },
    { op: 'core.memo.add', as: '$m', input: { text: '서명이 필요한지 아직 모른다' } },
    { op: 'sticker.add', as: '$st', input: { memo: '$m', node: '$서명' } },
  ]));
  const log: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  const tokens = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human);
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    readChanges: async () => w.reads.readChanges(w.human),
    readMemos: async (p) => w.reads.readMemos(w.human, Array.isArray(p?.ids) ? p.ids : null),
    // 호스트의 readLinks 와 같다. 주 화면은 p1(트리)이다
    readLinks: async (p) => ({ ok: true, ...(await w.reads.readScreenLinks(w.human, 'p1', typeof p?.record === 'string' ? p.record : null)) }),
    capabilities: async () => ({ edit, selection: edit, ...(opts.caps ?? {}) }),
    shareSelection: async (p) => (shared.push(p), { ok: true, selection: `sel${shared.length}` }),
    setPick: async (p) => (picks.push(p), { ok: true }),
    saveOutput: async (p) => (saved.push(p), { ok: true, fileName: '첫 공개 준비.svg' }),
    applyOperation: async (req) => (sent.push(JSON.stringify(req.steps)), w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req })),
  };
  const vs = opts.viewState;
  if (vs) {
    // 화면(vm)의 값은 JSON 으로 옮겨 둔다
    answers.readViewState = async () => {
      await vs.gate;
      return { ok: true, value: vs.value === null ? null : JSON.parse(JSON.stringify(vs.value)) };
    };
    answers.saveViewState = async (p) => {
      const copy = JSON.parse(JSON.stringify(p ?? null));
      vs.saves.push(copy);
      vs.value = copy?.value ?? null;
      return { ok: true, saved: true };
    };
  }
  const calls: string[] = []; // 화면이 호스트에 한 부름의 이름. 차례대로 남긴다
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(msg);
      if (msg.event === 'rendered') log.push(typeof msg.token === 'string' && tokens.has(msg.token) ? `rendered ${tokens.get(msg.token)}` : `rendered 모양이 틀림 ${JSON.stringify(msg)}`);
      return;
    }
    calls.push(msg.method as string);
    const id = msg.id;
    last = answers[msg.method as string](msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  // document 에 건 것(이름 두 번 누르기의 mousedown, click, dblclick 같은 것). doc() 으로 건 차례대로 부른다
  const docListeners = new Map<string, Array<(e: unknown) => unknown>>();
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    CSS: { escape: (x: string) => x },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      documentElement: { lang: 'en' },
      title: 'Tree',
      activeElement: null,
      addEventListener: (type: string, fn: (e: unknown) => unknown) => { docListeners.set(type, [...(docListeners.get(type) ?? []), fn]); },
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div', id === 'stage' ? log : []));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
    ...(opts.storage instanceof FakeStorage ? { localStorage: opts.storage } : {}),
  });
  if (opts.storage === 'throws') {
    Object.defineProperty(env, 'localStorage', { get() { throw new Error("Failed to read the 'localStorage' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag."); } });
  }
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const stage = () => els.get('stage')!;
  /** 버튼을 누르고 그 뒤의 저장과 다시 읽기가 끝날 때까지 기다린다. */
  const press = async (pred: (e: FakeEl) => boolean, what: string) => {
    const hit = findAll(stage(), pred);
    assert.ok(hit.length > 0, `${what} 을 찾지 못함`);
    await hit[0].handlers.get('click')!({ stopPropagation() {} });
    for (let i = 0; i < 20; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  // 글자 버튼은 글로, 아이콘 버튼은 aria-label 로 찾는다
  const button = (label: string) => (e: FakeEl) => e.tag === 'button' && (text(e) === label || e.getAttribute('aria-label') === label);
  /** 호스트가 보내는 알림(focus, show 같은 것)을 받은 것처럼 한다. */
  const emit = (d: Record<string, unknown>) => listener!({ source: parent, data: { aic: 1, ...d } });
  /** document 에 건 type 의 것을 모두 부른다. */
  const doc = (type: string, ev: unknown) => { for (const fn of docListeners.get(type) ?? []) fn(ev); };
  return { w, ids: seeded.ids, log, posted, answers, calls, sent, shared, picks, saved, els, env, run, stage, press, button, emit, doc, refresh: () => run('refresh()') as Promise<void> };
}

const closeAll = async (w: World) => w.storage.close();

const view = (t: Awaited<ReturnType<typeof setup>>) => t.w.tx((x) => t.w.engine.history.view(x, t.w.human.participant));

test('트리 화면은 ready 에 rendered 를 밝히고, 메모까지 같은 기준으로 다 그린 뒤에만 표를 돌려준다', async () => {
  const t = await setup();
  try {
    // 화면 쪽(vm)의 배열이라 JSON 으로 옮겨 견준다
    assert.deepEqual(JSON.parse(JSON.stringify(t.posted[0])), { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
    await t.refresh();
    const base = await t.w.latest();
    assert.deepEqual(t.log, ['draw', `rendered ${base}`]);
    t.run('render()');
    assert.deepEqual(t.log, ['draw', `rendered ${base}`, 'draw'], '그리기만 다시 하면 알리지 않는다');
  } finally {
    await closeAll(t.w);
  }
});

test('처음 그림: 뿌리 아래 첫 단계만 펼치고, 접힌 곳의 스티커 수를 보이며, 펼치면 메모의 글이 보인다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    let all = text(t.stage());
    assert.match(all, /첫 공개 준비/);
    assert.match(all, /설치 파일/);
    assert.match(all, /알리기/);
    assert.equal(findAll(t.stage(), (e) => e.dataset.node === t.ids.$서명).length, 0, '둘째 단계는 접혀 있다');
    assert.match(all, /1 sticker collapsed/);
    // 작업 트리의 자세히, 할 일, 질문은 없다
    assert.doesNotMatch(all, /자세히|할 일|하는 중|\+ 질문|답 기다림/);
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    all = text(t.stage());
    assert.match(all, /서명이 필요한지 아직 모른다/);
    assert.doesNotMatch(all, /stickers? collapsed/);
  } finally {
    await closeAll(t.w);
  }
});

test('+ 스티커: 적은 글이 메모함에 새 메모로 생기고 그 노드에 스티커로 붙는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const before = (await t.w.reads.readMemos(t.w.human)).memos.length;
    const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$알림)[0];
    const add = findAll(row, t.button('+ Sticker'))[0];
    await add.handlers.get('click')!({});
    // 먼저 새 메모인지 메모함의 메모인지 묻는다(rawdev 2026-11-22)
    assert.match(text(t.stage()), /Which memo do you want to add as a sticker/);
    assert.doesNotMatch(text(t.stage()), /The text is kept as a new memo in the memo box/);
    await t.press(t.button('Write a new memo'), 'Write a new memo');
    assert.doesNotMatch(text(t.stage()), /Which memo do you want to add as a sticker/);
    assert.match(text(t.stage()), /The text is kept as a new memo in the memo box/);
    assert.equal(findAll(t.stage(), (e) => e.tag === 'select' && e.getAttribute('aria-label') === 'Add a memo from the memo box').length, 0, '새 메모 칸에는 메모함 목록이 없다');
    t.run(`editor.values.text = '알림은 블로그에 먼저'`);
    await t.press(t.button('Add'), 'Add');
    const memos = (await t.w.reads.readMemos(t.w.human)).memos;
    assert.equal(memos.length, before + 1);
    const made = memos.find((m) => JSON.stringify(m.text).includes('알림은 블로그에 먼저'))!;
    assert.equal(made.stickers, 1);
    const st = [...(await view(t)).values()].find((r) => r.type === 'sticker' && (r.content as { memo: string }).memo === made.id)!;
    assert.deepEqual(st.content, { memo: made.id, node: t.ids.$알림 });
    assert.match(text(t.stage()), /알림은 블로그에 먼저/);
  } finally {
    await closeAll(t.w);
  }
});

test('빈 글로는 스티커를 붙이지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const before = (await t.w.reads.readMemos(t.w.human)).memos.length;
    const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$알림)[0];
    await findAll(row, t.button('+ Sticker'))[0].handlers.get('click')!({});
    await t.press(t.button('Write a new memo'), 'Write a new memo');
    t.run(`editor.values.text = '   '`);
    await t.press(t.button('Add'), 'Add');
    assert.equal((await t.w.reads.readMemos(t.w.human)).memos.length, before);
  } finally {
    await closeAll(t.w);
  }
});

test('+ 스티커의 고르기 창은 [취소] 와 Esc 로 닫히고 아무것도 만들지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const before = (await t.w.reads.readMemos(t.w.human)).memos.length;
    const open = async () => {
      const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$알림)[0];
      await findAll(row, t.button('+ Sticker'))[0].handlers.get('click')!({});
      assert.match(text(t.stage()), /Which memo do you want to add as a sticker/);
    };
    await open();
    await t.press(t.button('Cancel'), 'Cancel');
    assert.doesNotMatch(text(t.stage()), /Which memo do you want to add as a sticker/);
    await open();
    const dialog = findAll(t.stage(), (e) => e.getAttribute('role') === 'dialog')[0];
    let prevented = false;
    await dialog.handlers.get('keydown')!({ key: 'Escape', preventDefault: () => { prevented = true; } });
    assert.ok(prevented);
    assert.doesNotMatch(text(t.stage()), /Which memo do you want to add as a sticker/);
    assert.doesNotMatch(text(t.stage()), /Add as a new memo/, '칸도 열리지 않는다');
    assert.equal((await t.w.reads.readMemos(t.w.human)).memos.length, before);
  } finally {
    await closeAll(t.w);
  }
});

test('떼기: 스티커만 떨어지고 메모는 메모함에 남는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    await t.press(t.button('Remove'), 'Remove');
    assert.equal((await view(t)).get(t.ids.$st), undefined);
    const memo = (await t.w.reads.readMemos(t.w.human, [t.ids.$m])).memos[0];
    assert.equal(memo.deleted, false);
    assert.doesNotMatch(text(t.stage()), /서명이 필요한지 아직 모른다/);
  } finally {
    await closeAll(t.w);
  }
});

test('노드를 지워도 스티커는 남아 "지워진 노드의 스티커" 에 보이고, 다른 노드로 옮길 수 있다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$설치)[0];
    const del = (e: FakeEl) => e.tag === 'button' && e.getAttribute('aria-label') === 'Remove node';
    await findAll(row, del)[0].handlers.get('click')!({});
    await t.press((e) => del(e) && text(e) === 'Remove?', 'Remove?');
    assert.equal((await view(t)).get(t.ids.$서명), undefined);
    assert.ok((await view(t)).get(t.ids.$st));
    const side = () => findAll(t.stage(), (e) => e.getAttribute('id') === 'side')[0];
    const sideBtn = () => findAll(t.stage(), t.button('Changes and notices'))[0];
    // 손볼 것이 새로 생기면 숨겨 둔 오른쪽 칸이 저절로 열린다. 닫아도 수는 아이콘에 남는다(rawdev 2026-11-24)
    assert.equal(side().getAttribute('hidden'), null, '지워진 노드의 스티커가 생기면 칸이 열린다');
    sideBtn().handlers.get('click')!({});
    assert.equal(side().getAttribute('hidden'), '', '아이콘을 누르면 닫힌다');
    assert.equal(text(sideBtn()), '1', '닫아도 손볼 것의 수가 아이콘에 붙는다');
    await t.refresh();
    assert.equal(side().getAttribute('hidden'), '', '수가 늘지 않으면 닫힌 채다');
    sideBtn().handlers.get('click')!({});
    assert.equal(side().getAttribute('hidden'), null, '아이콘을 누르면 다시 열린다');
    let all = text(t.stage());
    assert.match(all, /Stickers on removed nodes/);
    assert.match(all, /서명이 필요한지 아직 모른다/);
    assert.match(all, new RegExp(`removed node ${t.ids.$서명}`));
    t.run(`startEdit({ key: 'attach-${t.ids.$st}', values: {}, build: () => [] })`);
    const select = findAll(t.stage(), (e) => e.tag === 'select' && e.getAttribute('aria-label') === 'Node to move it to')[0];
    await select.handlers.get('change')!({ target: { value: t.ids.$알림 } });
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    assert.equal(((await view(t)).get(t.ids.$st)!.content as { node: string }).node, t.ids.$알림);
    all = text(t.stage());
    assert.doesNotMatch(all, /Stickers on removed nodes/);
    assert.equal(text(sideBtn()), '', '손볼 것이 없으면 수가 없다');
  } finally {
    await closeAll(t.w);
  }
});

test('지워진 메모의 스티커는 그리지 않는다', async () => {
  const t = await setup();
  try {
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'core.memo.remove', input: { memo: t.ids.$m, confirm: [t.ids.$st] } }]));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const all = text(t.stage());
    assert.doesNotMatch(all, /서명이 필요한지/);
    assert.doesNotMatch(all, /stickers? collapsed/);
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker === t.ids.$st).length, 0);
  } finally {
    await closeAll(t.w);
  }
});

test('메모함의 메모 붙이기: 고른 메모가 새 메모 없이 그 노드에 붙고, 이미 붙은 메모는 고를 목록에 없다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const before = (await t.w.reads.readMemos(t.w.human)).memos.length;
    const picker = () => findAll(t.stage(), (e) => e.tag === 'select' && e.getAttribute('aria-label') === 'Add a memo from the memo box')[0];
    // 서명에는 이미 붙어 있으니 고를 메모가 없다
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const signRow = findAll(t.stage(), (e) => e.dataset.node === t.ids.$서명)[0];
    await findAll(signRow, t.button('+ Sticker'))[0].handlers.get('click')!({});
    await t.press(t.button('Pick from the memo box'), 'Pick from the memo box');
    assert.doesNotMatch(text(t.stage()), /The text is kept as a new memo in the memo box/, '메모함 칸에는 새 글 칸이 없다');
    for (let i = 0; i < 10; i += 1) { await t.refresh(); await new Promise((r) => setImmediate(r)); }
    assert.equal(picker(), undefined);
    assert.match(text(t.stage()), /There are no other memos in the memo box to add/);
    // 알리기에는 고를 수 있다
    const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$알림)[0];
    await findAll(row, t.button('+ Sticker'))[0].handlers.get('click')!({});
    await t.press(t.button('Pick from the memo box'), 'Pick from the memo box');
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
    const sel = picker();
    assert.ok(sel, '메모함의 메모를 고르는 목록이 있다');
    assert.match(text(sel), new RegExp(`${t.ids.$m}: 서명이 필요한지 아직 모른다`));
    await sel.handlers.get('change')!({ target: { value: t.ids.$m } });
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    const memos = (await t.w.reads.readMemos(t.w.human)).memos;
    assert.equal(memos.length, before, '메모를 새로 만들지 않는다');
    assert.equal(memos.find((m) => m.id === t.ids.$m)!.stickers, 2);
    const onNotice = [...(await view(t)).values()].filter((r) => r.type === 'sticker' && (r.content as { node: string }).node === t.ids.$알림);
    assert.deepEqual(onNotice.map((r) => r.content), [{ memo: t.ids.$m, node: t.ids.$알림 }]);
  } finally {
    await closeAll(t.w);
  }
});

test('스티커는 접힌 채 보이고, 누르거나 Enter 로 펼치며, 화면 전체에서 하나만 펼쳐진다', async () => {
  const t = await setup();
  try {
    // 다른 노드에 스티커를 하나 더 붙인다
    const more = ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'core.memo.add', as: '$n', input: { text: '알림 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄' } },
      { op: 'sticker.add', as: '$st2', input: { memo: '$n', node: t.ids.$알림 } },
    ]));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const card = (id: string) => findAll(t.stage(), (e) => e.dataset.sticker === id)[0];
    const state = (id: string) => ({ cls: card(id).className.includes(' closed') ? 'closed' : card(id).className.includes(' open') ? 'open' : '?', expanded: card(id).getAttribute('aria-expanded'), label: card(id).getAttribute('aria-label') });
    const first = t.ids.$st;
    const second = more.ids.$st2;
    assert.deepEqual(state(first), { cls: 'closed', expanded: 'false', label: 'Expand memo' });
    assert.deepEqual(state(second), { cls: 'closed', expanded: 'false', label: 'Expand memo' });
    assert.equal(card(first).getAttribute('role'), 'button');
    assert.equal(card(first).getAttribute('tabindex'), '0');
    const target = { closest: () => null };
    // 누르면 펼친다
    card(first).handlers.get('click')!({ target });
    assert.deepEqual(state(first), { cls: 'open', expanded: 'true', label: 'Collapse memo' });
    // 다른 노드의 스티커를 Enter 로 펴면 앞의 것은 접힌다
    const c2 = card(second);
    c2.handlers.get('keydown')!({ key: 'Enter', target: c2, currentTarget: c2, preventDefault() {} });
    assert.deepEqual(state(second), { cls: 'open', expanded: 'true', label: 'Collapse memo' });
    assert.equal(state(first).cls, 'closed');
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker !== undefined && e.className.includes(' open')).length, 1);
    // 다시 그려도 펼친 것을 기억한다
    await t.refresh();
    assert.equal(state(second).cls, 'open');
    // 안의 버튼을 누른 것은 접고 펴지 않는다
    card(second).handlers.get('click')!({ target: { closest: () => ({}) } });
    assert.equal(state(second).cls, 'open');
    // 한 번 더 누르면 접힌다
    card(second).handlers.get('click')!({ target });
    assert.equal(state(second).cls, 'closed');
    // 펼친 스티커의 [접기] 버튼
    const c3 = card(second);
    c3.handlers.get('keydown')!({ key: ' ', target: c3, currentTarget: c3, preventDefault() {} });
    assert.equal(state(second).cls, 'open');
    findAll(card(second), t.button('Collapse'))[0].handlers.get('click')!({});
    assert.equal(state(second).cls, 'closed');
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker !== undefined && e.className.includes(' open')).length, 0);
  } finally {
    await closeAll(t.w);
  }
});

test('노드를 접으면 그 노드와 아래 노드에 펼친 스티커도 접히고, 다른 가지의 것은 그대로 둔다(rawdev 2026-12-09)', async () => {
  const t = await setup();
  try {
    const more = ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'core.memo.add', as: '$p', input: { text: '설치 파일 메모' } },
      { op: 'sticker.add', as: '$stP', input: { memo: '$p', node: t.ids.$설치 } },
      { op: 'core.memo.add', as: '$q', input: { text: '알림 메모' } },
      { op: 'sticker.add', as: '$stQ', input: { memo: '$q', node: t.ids.$알림 } },
      { op: 'core.memo.add', as: '$r', input: { text: '뿌리 메모' } },
      { op: 'sticker.add', as: '$stR', input: { memo: '$r', node: t.ids.$뿌리 } },
    ]));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const card = (id: string) => findAll(t.stage(), (e) => e.dataset.sticker === id)[0];
    const state = (id: string) => ({ cls: card(id).className.includes(' closed') ? 'closed' : card(id).className.includes(' open') ? 'open' : '?', expanded: card(id).getAttribute('aria-expanded') });
    const row = (id: string) => findAll(t.stage(), (e) => e.dataset.node === id)[0];
    const toggle = (id: string) => findAll(row(id), (e) => e.className === 'toggle')[0].handlers.get('click')!({});
    const target = { closest: () => null };
    const onParent = more.ids.$stP;
    const onChild = t.ids.$st;
    // 아래 노드가 있는 노드 자신의 스티커
    card(onParent).handlers.get('click')!({ target });
    assert.deepEqual(state(onParent), { cls: 'open', expanded: 'true' });
    toggle(t.ids.$설치);
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker === onChild).length, 0, '접히면 아래 노드는 감춰진다');
    assert.equal(state(onParent).cls, 'closed', '접은 노드 자신의 스티커도 바로 접힌다');
    toggle(t.ids.$설치);
    assert.deepEqual(state(onParent), { cls: 'closed', expanded: 'false' });
    // 아래 노드의 스티커
    card(onChild).handlers.get('click')!({ target });
    assert.deepEqual(state(onChild), { cls: 'open', expanded: 'true' });
    toggle(t.ids.$설치);
    toggle(t.ids.$설치);
    assert.deepEqual(state(onChild), { cls: 'closed', expanded: 'false' }, '다시 펴도 접힌 채다');
    // 다른 가지에 펼친 스티커는 그대로 둔다
    card(more.ids.$stQ).handlers.get('click')!({ target });
    toggle(t.ids.$설치);
    assert.deepEqual(state(more.ids.$stQ), { cls: 'open', expanded: 'true' });
    toggle(t.ids.$설치);
    // [모든 노드 접기]: 뿌리 아래 노드의 펼친 스티커는 접힌다
    await t.press(t.button('Collapse all nodes'), 'Collapse all nodes');
    await t.press(t.button('Expand all nodes'), 'Expand all nodes');
    assert.deepEqual(state(more.ids.$stQ), { cls: 'closed', expanded: 'false' });
    // 뿌리의 스티커는 접은 뒤에도 보이므로 펼친 채 둔다
    card(more.ids.$stR).handlers.get('click')!({ target });
    await t.press(t.button('Collapse all nodes'), 'Collapse all nodes');
    assert.deepEqual(state(more.ids.$stR), { cls: 'open', expanded: 'true' });
  } finally {
    await closeAll(t.w);
  }
});

test('메모 모두 접기: 스티커를 감추고 노드마다 메모 수만 남기며, 노드별로 보이거나 모두 다시 펼친다', async () => {
  const t = await setup();
  try {
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'core.memo.add', as: '$a', input: { text: '알림 첫 메모' } },
      { op: 'sticker.add', input: { memo: '$a', node: t.ids.$알림 } },
      { op: 'core.memo.add', as: '$b', input: { text: '알림 둘째 메모' } },
      { op: 'sticker.add', input: { memo: '$b', node: t.ids.$알림 } },
    ]));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const cards = () => findAll(t.stage(), (e) => e.dataset.sticker !== undefined).length;
    assert.equal(cards(), 3);
    const row = (id: string) => findAll(t.stage(), (e) => e.dataset.node === id)[0];
    const countBtn = (id: string, n: number) => findAll(row(id), (e) => e.tag === 'button' && text(e) === `${n} memo${n === 1 ? '' : 's'}`)[0];
    // 접기 전에도 노드 옆에 메모 수가 늘 나온다(rawdev 2026-11-14)
    assert.ok(countBtn(t.ids.$알림, 2), '접기 전에도 메모 수가 나온다');
    assert.ok(countBtn(t.ids.$서명, 1));
    // 보이는 동안 누르면 그 노드의 스티커만 감추고, 다시 누르면 돌아온다
    countBtn(t.ids.$알림, 2).handlers.get('click')!({});
    assert.equal(cards(), 1, '알림의 스티커 둘만 감춰진다');
    countBtn(t.ids.$알림, 2).handlers.get('click')!({});
    assert.equal(cards(), 3);
    // 펼쳐 둔 스티커가 있어도 모두 접힌다
    t.run(`stickerOpen = ${JSON.stringify(t.ids.$st)}; render()`);
    await t.press(t.button('Collapse all memos'), 'Collapse all memos');
    assert.equal(cards(), 0, '스티커 목록이 감춰진다');
    let all = text(t.stage());
    assert.equal(findAll(t.stage(), t.button('Expand all memos')).length, 1);
    assert.equal(findAll(t.stage(), t.button('Collapse all memos')).length, 0);
    assert.match(text(row(t.ids.$알림)), /2 memos/);
    assert.match(text(row(t.ids.$서명)), /1 memo(?!s)/);
    assert.doesNotMatch(text(row(t.ids.$설치)), /\d+ memos?(?![a-z])/, '스티커가 없는 노드에는 없다');
    // 다시 그려도 유지된다
    await t.refresh();
    assert.equal(cards(), 0);
    // 한 노드의 "메모 N개" 를 누르면 그 노드의 스티커만 보인다
    findAll(row(t.ids.$알림), (e) => e.tag === 'button' && text(e) === '2 memos')[0].handlers.get('click')!({});
    assert.equal(cards(), 2);
    assert.equal(findAll(row(t.ids.$서명), () => false).length, 0);
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker === t.ids.$st).length, 0, '다른 노드는 그대로 감춰진다');
    findAll(row(t.ids.$알림), (e) => e.tag === 'button' && text(e) === '2 memos')[0].handlers.get('click')!({});
    assert.equal(cards(), 0);
    // 모두 펼치면 다시 보이고, 스티커는 접힌 채다
    await t.press(t.button('Expand all memos'), 'Expand all memos');
    assert.equal(cards(), 3);
    assert.equal(findAll(t.stage(), (e) => e.dataset.sticker !== undefined && e.className.includes(' open')).length, 0);
    assert.equal(findAll(t.stage(), t.button('Collapse all memos')).length, 1);
    // 펼친 뒤에도 메모 수는 노드 옆에 남는다
    assert.ok(countBtn(t.ids.$알림, 2));
  } finally {
    await closeAll(t.w);
  }
});

test('스티커가 10개보다 많은 노드는 감춘 채 시작하고 "메모 N개" 로 보인다. 고른 것과 모두 접기는 이 브라우저에 기억해 화면을 다시 열어도 남는다(rawdev 2026-12-09)', async () => {
  const KEY = 'aic.tree.stickerFold';
  /** 알리기에 스티커 11개를 붙인 화면을 연다. 같은 storage 를 주면 같은 브라우저에서 화면을 다시 연 것이다 */
  const open = async (storage: FakeStorage | 'throws') => {
    const t = await setup({ storage });
    const steps: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 11; i += 1) steps.push({ op: 'core.memo.add', as: `$k${i}`, input: { text: `알림 메모 ${i + 1}` } }, { op: 'sticker.add', input: { memo: `$k${i}`, node: t.ids.$알림 } });
    ok(await t.w.apply(t.w.ai, await t.w.latest(), steps as never));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    return t;
  };
  type T = Awaited<ReturnType<typeof open>>;
  // 알리기와 서명은 아래 노드가 없어 그 li 안의 스티커가 그 노드의 것이다
  const cards = (t: T, id: string) => findAll(findAll(t.stage(), (e) => e.dataset.li === id)[0], (e) => e.dataset.sticker !== undefined).length;
  const badge = (t: T, id: string) => findAll(rowOf(t, id), (e) => e.tag === 'button' && e.className.includes('memo-count'))[0];
  const stored = (s: FakeStorage) => (s.getItem(KEY) === null ? null : JSON.parse(s.getItem(KEY)!));
  const store = new FakeStorage();
  const first = await open(store);
  const { $알림: notice, $서명: sign } = first.ids as Record<string, string>;
  const key = first.run('foldKey(model())') as string;
  try {
    assert.match(key, /\|n1\|첫 공개 준비$/);
    assert.equal(cards(first, notice), 0, '스티커가 11개인 노드는 감춘 채 시작하고, 감춘 스티커는 만들지도 않는다');
    assert.equal(cards(first, sign), 1, '10개 이하인 노드는 보인다');
    assert.equal(text(badge(first, notice)), '11 memos');
    assert.equal(badge(first, notice).getAttribute('aria-expanded'), 'false');
    assert.equal(badge(first, notice).getAttribute('title'), 'Show the stickers on this node');
    assert.equal(findAll(first.stage(), first.button('Collapse all memos')).length, 1, '모두 접은 것은 아니다');
    assert.equal(store.getItem(KEY), null, '고르기 전에는 아무것도 쓰지 않는다');
    badge(first, notice).handlers.get('click')!({});
    assert.equal(cards(first, notice), 11);
    assert.deepEqual(stored(store), [{ k: key, s: [notice] }]);
  } finally {
    await closeAll(first.w);
  }
  const again = await open(store);
  try {
    assert.equal(cards(again, notice), 11, '다시 열어도 보인 채다');
    badge(again, notice).handlers.get('click')!({});
    assert.equal(cards(again, notice), 0);
    assert.equal(store.getItem(KEY), null, '기본과 같아지면 기억을 지운다');
    // 작은 노드를 감추면 그 노드를 기억하고, 그 노드가 지워지면 다음에 쓸 때 버린다
    badge(again, sign).handlers.get('click')!({});
    assert.equal(cards(again, sign), 0);
    assert.deepEqual(stored(store), [{ k: key, h: [sign] }]);
    ok(await again.w.apply(again.w.ai, await again.w.latest(), [{ op: 'node.remove', input: { node: sign } }]));
    await again.refresh();
    badge(again, notice).handlers.get('click')!({});
    assert.deepEqual(stored(store), [{ k: key, s: [notice] }]);
    // [메모 모두 접기] 는 모두 감추고 노드별로 바꾼 것을 지운다. [메모 모두 펼치기] 는 많은 노드까지 모두 보인다
    await again.press(again.button('Collapse all memos'), 'Collapse all memos');
    assert.equal(cards(again, notice), 0);
    assert.deepEqual(stored(store), [{ k: key, m: 'hidden' }]);
    badge(again, notice).handlers.get('click')!({});
    assert.equal(cards(again, notice), 11, '모두 접은 동안에도 노드 하나는 보인다');
    await again.press(again.button('Expand all memos'), 'Expand all memos');
    assert.equal(cards(again, notice), 11);
    assert.deepEqual(stored(store), [{ k: key, m: 'shown' }]);
  } finally {
    await closeAll(again.w);
  }
  const third = await open(store);
  try {
    assert.equal(cards(third, notice), 11, '모두 펼친 것도 기억한다');
    assert.equal(cards(third, sign), 1);
    assert.equal(findAll(third.stage(), third.button('Collapse all memos')).length, 1);
    // 다른 화면의 기억은 이 화면에 오지 않고, 이 화면을 쓰면 그 화면의 것은 남는다
    store.setItem(KEY, JSON.stringify([{ k: 'p9|n1|다른 트리', m: 'hidden' }, ...stored(store)]));
    await third.press(third.button('Collapse all memos'), 'Collapse all memos');
    assert.deepEqual(stored(store), [{ k: key, m: 'hidden' }, { k: 'p9|n1|다른 트리', m: 'hidden' }]);
  } finally {
    await closeAll(third.w);
  }
  // 호스트의 sandbox iframe 처럼 localStorage 를 읽기만 해도 예외가 나도 그린다. 기본대로 감추고, 누르면 보이며, 기억만 하지 못한다
  const sandboxed = await open('throws');
  try {
    assert.equal(cards(sandboxed, notice), 0);
    badge(sandboxed, notice).handlers.get('click')!({});
    assert.equal(cards(sandboxed, notice), 11);
    await sandboxed.press(sandboxed.button('Collapse all memos'), 'Collapse all memos');
    assert.equal(cards(sandboxed, notice), 0);
  } finally {
    await closeAll(sandboxed.w);
  }
});

test('호스트가 보기 상태를 알면(capabilities().viewState) 스티커 접기를 호스트에 이 화면의 것으로 맡기고 localStorage 는 쓰지 않는다. 다시 열면 처음 그림부터 그대로이고, 읽는 동안은 그리지 않는다(rawdev 2026-12-09)', async () => {
  const KEY = 'aic.tree.stickerFold';
  const host: FakeViewState = { value: null, saves: [] };
  const store = new FakeStorage();
  /** 알리기에 스티커 11개를 붙인 화면을 연다. 같은 host 를 주면 호스트가 같은 화면을 다시 연 것이다 */
  const open = async (opts: { edit?: boolean; caps?: Record<string, unknown> } = {}) => {
    const t = await setup({ caps: opts.caps ?? { viewState: true }, viewState: host, storage: store, ...(opts.edit === undefined ? {} : { edit: opts.edit }) });
    const steps: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 11; i += 1) steps.push({ op: 'core.memo.add', as: `$k${i}`, input: { text: `알림 메모 ${i + 1}` } }, { op: 'sticker.add', input: { memo: `$k${i}`, node: t.ids.$알림 } });
    ok(await t.w.apply(t.w.ai, await t.w.latest(), steps as never));
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    return t;
  };
  type T = Awaited<ReturnType<typeof open>>;
  const cards = (t: T, id: string) => findAll(findAll(t.stage(), (e) => e.dataset.li === id)[0], (e) => e.dataset.sticker !== undefined).length;
  const badge = (t: T, id: string) => findAll(rowOf(t, id), (e) => e.tag === 'button' && e.className.includes('memo-count'))[0];
  const ticks = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };

  const first = await open();
  const { $알림: notice, $서명: sign } = first.ids as Record<string, string>;
  try {
    assert.ok(first.calls.includes('readViewState'), '시작할 때 호스트에서 읽는다');
    assert.equal(cards(first, notice), 0, '기억이 없으면 스티커가 11개인 노드는 감춘 채 시작한다');
    assert.equal(cards(first, sign), 1);
    assert.deepEqual(host.saves, [], '고르기 전에는 쓰지 않는다');
    badge(first, notice).handlers.get('click')!({});
    assert.equal(cards(first, notice), 11);
    // 화면을 가리는 키나 화면 목록 없이 이 화면의 것만 쓴다
    assert.deepEqual(host.saves, [{ value: { s: [notice] } }]);
    assert.equal(store.getItem(KEY), null, 'localStorage 에는 쓰지 않는다');
  } finally {
    await closeAll(first.w);
  }

  // 다시 연다. 호스트의 답이 늦어도 그 전에는 그리지 않아, 스티커 11개가 감춘 채 그려졌다가 펼쳐지지 않는다
  let release!: () => void;
  host.gate = new Promise<void>((r) => { release = r; });
  const again = await open();
  try {
    assert.deepEqual(again.log, [], '읽는 동안은 그리지 않고 그렸다고 알리지도 않는다');
    release();
    await ticks();
    assert.deepEqual(again.log, ['draw', `rendered ${await again.w.latest()}`], '읽은 뒤 한 번 그리고 알린다');
    assert.equal(cards(again, notice), 11, '처음 그림부터 보인 채다');
    badge(again, notice).handlers.get('click')!({});
    assert.equal(cards(again, notice), 0);
    assert.deepEqual(host.saves.at(-1), { value: null }, '기본과 같아지면 지운다');
    // 작은 노드를 감추면 그 노드를 쓰고, 그 노드가 지워지면 다음에 쓸 때 뺀다
    badge(again, sign).handlers.get('click')!({});
    assert.deepEqual(host.value, { h: [sign] });
    ok(await again.w.apply(again.w.ai, await again.w.latest(), [{ op: 'node.remove', input: { node: sign } }]));
    await again.refresh();
    badge(again, notice).handlers.get('click')!({});
    assert.deepEqual(host.value, { s: [notice] });
    await again.press(again.button('Collapse all memos'), 'Collapse all memos');
    assert.deepEqual(host.value, { m: 'hidden' });
    await again.press(again.button('Expand all memos'), 'Expand all memos');
    assert.deepEqual(host.value, { m: 'shown' });
    assert.equal(store.getItem(KEY), null);
  } finally {
    await closeAll(again.w);
  }
  host.gate = undefined;

  // 읽기만 하는 보기도 같은 기억을 읽고, 고르면 쓴다(보기 상태는 작업을 바꾸지 않는다)
  const view = await open({ edit: false });
  try {
    assert.equal(cards(view, notice), 11, '모두 펼친 것을 읽는다');
    assert.equal(cards(view, sign), 1);
    badge(view, notice).handlers.get('click')!({});
    assert.equal(cards(view, notice), 0);
    assert.deepEqual(host.value, { m: 'shown', h: [notice] });
  } finally {
    await closeAll(view.w);
  }

  // 호스트가 viewState 를 밝히지 않으면(옛 호스트, 플러그인 시험 화면) 두 부름을 하지 않고 전처럼 localStorage 에 둔다
  const saves = host.saves.length;
  const old = await open({ caps: { viewState: false } });
  try {
    assert.equal(cards(old, notice), 0, '호스트의 기억을 읽지 않는다');
    badge(old, notice).handlers.get('click')!({});
    assert.equal(cards(old, notice), 11);
    assert.deepEqual(old.calls.filter((x) => x.endsWith('ViewState')), []);
    assert.equal(host.saves.length, saves);
    assert.deepEqual(JSON.parse(store.getItem(KEY)!), [{ k: old.run('foldKey(model())'), s: [notice] }]);
  } finally {
    await closeAll(old.w);
  }
});

test('[고치기]: 스티커 안에서 글을 고쳐 저장하면 core.memo.update 를 보내고, 표시와 대괄호는 메모함 고치기와 같은 글 모양이다', async () => {
  const t = await setup();
  try {
    const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'core.memo.add', as: '$k', input: { text: String.raw`[서명](n3) 은 \[중요\] 하다` } },
      { op: 'sticker.add', as: '$sk', input: { memo: '$k', node: t.ids.$알림 } },
    ]));
    const memo = made.ids.$k;
    await t.refresh();
    const card = () => findAll(t.stage(), (e) => e.dataset.sticker === made.ids.$sk)[0];
    assert.match(card().className, / closed/);
    const edit = findAll(card(), t.button('Edit'))[0];
    assert.ok(edit, '접힌 스티커에도 [고치기] 가 있다');
    assert.equal(findAll(card(), (e) => e.className === 'mini' && findAll(e, t.button('Edit')).length > 0).length, 0, '접힌 스티커에서 감추는 묶음 안에 있지 않다');
    edit.handlers.get('click')!({});
    assert.match(card().className, / open/, '고치는 동안 펼친다');
    assert.equal(t.run('editor.values.text'), String.raw`[서명](n3) 은 \[중요\] 하다`, '메모함 고치기와 같은 글 모양');
    assert.ok(findAll(card(), (e) => e.tag === 'textarea').length === 1);
    const changed = String.raw`[서명](n3) 은 \[중요\] 하다. 회사 인증서를 쓴다`;
    t.run(`editor.values.text = ${JSON.stringify(changed)}`);
    const before = t.sent.length;
    await t.press(t.button('Save'), 'Save');
    assert.equal(t.sent.length, before + 1);
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'core.memo.update', input: { memo, text: changed } }]);
    const saved = (await t.w.reads.readMemos(t.w.human, [memo])).memos[0];
    assert.equal(JSON.stringify(saved.text), JSON.stringify([{ ref: 'n3', text: '서명' }, ' 은 [중요] 하다. 회사 인증서를 쓴다']));
    assert.equal(t.run('editor'), null, '저장하면 칸이 닫힌다');
    assert.match(text(card()), /회사 인증서를 쓴다/);
    // 바꾼 것이 없으면 보내지 않는다
    findAll(card(), t.button('Edit'))[0].handlers.get('click')!({});
    const n = t.sent.length;
    await t.press(t.button('Save'), 'Save');
    assert.equal(t.sent.length, n);
  } finally {
    await closeAll(t.w);
  }
});

test('[고치기]: 취소하면 보내지 않고, 고치는 동안 접기와 [메모 모두 접기] 가 칸을 닫지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const card = () => findAll(t.stage(), (e) => e.dataset.sticker === t.ids.$st)[0];
    findAll(card(), t.button('Edit'))[0].handlers.get('click')!({});
    t.run(`editor.values.text = '고치던 글'`);
    assert.equal(findAll(card(), t.button('Collapse')).length, 0, '고치는 동안은 [접기] 가 없다');
    card().handlers.get('click')!({ target: { closest: () => null } });
    assert.match(card().className, / open/);
    await t.press(t.button('Collapse all memos'), 'Collapse all memos');
    assert.ok(card(), '고치는 스티커는 감추지 않는다');
    assert.equal(t.run('editor.values.text'), '고치던 글');
    const n = t.sent.length;
    await t.press(t.button('Cancel'), 'Cancel');
    assert.equal(t.sent.length, n, '취소는 보내지 않는다');
    assert.equal(t.run('editor'), null);
    assert.equal(card(), undefined, '칸을 닫으면 [메모 모두 접기] 대로 감춘다');
    assert.equal((await t.w.reads.readMemos(t.w.human, [t.ids.$m])).memos[0].text?.join(''), '서명이 필요한지 아직 모른다');
  } finally {
    await closeAll(t.w);
  }
});

test('[고치기]: 거절되면 고치던 글을 그대로 두고 까닭을 보인다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const card = () => findAll(t.stage(), (e) => e.dataset.sticker === t.ids.$st)[0];
    findAll(card(), t.button('Edit'))[0].handlers.get('click')!({});
    // 없는 노드를 가리키는 표시는 코어가 거절한다
    t.run(`editor.values.text = '사람이 고치던 글, [없는 것](n99)'`);
    await t.press(t.button('Save'), 'Save');
    assert.equal(JSON.parse(t.sent.at(-1)!)[0].op, 'core.memo.update');
    assert.notEqual(t.run('editor'), null, '칸이 열린 채다');
    assert.equal(t.run('editor.values.text'), '사람이 고치던 글, [없는 것](n99)');
    assert.equal(t.run('toastEl.hidden'), false);
    assert.match(String(t.run('toastEl.textContent')), /n99/);
    assert.equal((await t.w.reads.readMemos(t.w.human, [t.ids.$m])).memos[0].text?.join(''), '서명이 필요한지 아직 모른다');
  } finally {
    await closeAll(t.w);
  }
});

test('읽기만 하는 보기에서는 [고치기] 와 고치는 도구가 없다', async () => {
  const t = await setup({ edit: false });
  try {
    await t.refresh();
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const all = text(t.stage());
    assert.match(all, /서명이 필요한지 아직 모른다/, '스티커는 보인다');
    assert.equal(findAll(t.stage(), t.button('Edit')).length, 0);
    for (const label of ['+ Sticker', '+ Node', 'Move', 'Remove']) assert.equal(findAll(t.stage(), t.button(label)).length, 0, label);
  } finally {
    await closeAll(t.w);
  }
});

test('메모 글 칸에서 Enter 는 줄 바꿈이고 Ctrl+Enter 로 저장한다. 노드 이름 칸은 Enter 로 저장한다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.run(`expanded.add(${JSON.stringify(t.ids.$설치)}); render()`);
    const card = () => findAll(t.stage(), (e) => e.dataset.sticker === t.ids.$st)[0];
    findAll(card(), t.button('Edit'))[0].handlers.get('click')!({});
    const box = () => findAll(card(), (e) => e.tag === 'textarea')[0];
    const key = async (el: FakeEl, k: Record<string, unknown>) => {
      let prevented = false;
      el.handlers.get('keydown')!({ key: 'Enter', isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, target: el, preventDefault() { prevented = true; }, ...k });
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
      return prevented;
    };
    const n = t.sent.length;
    box().value = '첫 줄';
    assert.equal(await key(box(), {}), false, 'Enter 는 막지 않아 줄이 바뀐다');
    assert.equal(t.sent.length, n, 'Enter 로는 보내지 않는다');
    assert.notEqual(t.run('editor'), null);
    box().value = '첫 줄\n둘째 줄';
    assert.equal(await key(box(), { ctrlKey: true }), true);
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'core.memo.update', input: { memo: t.ids.$m, text: '첫 줄\n둘째 줄' } }]);
    assert.equal(t.run('editor'), null);
    // 한 줄 칸(노드 이름)은 Enter 로 저장한다. 이름 칸은 줄의 [Rename] 으로 연다
    const row = findAll(t.stage(), (e) => e.dataset.node === t.ids.$알림)[0];
    findAll(row, t.button('Rename'))[0].handlers.get('click')!({});
    const name = findAll(t.stage(), (e) => e.tag === 'input' && e.dataset.field === 'title')[0];
    name.value = '알리기 계획';
    assert.equal(await key(name, {}), true);
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'node.update', input: { node: t.ids.$알림, title: '알리기 계획' } }]);
  } finally {
    await closeAll(t.w);
  }
});

test('오른쪽 칸은 숨긴 채 시작하고, 숨긴 동안 AI 의 새 변경이 오면 아이콘에 점을 찍으며, 열면 지운다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const side = () => findAll(t.stage(), (e) => e.getAttribute('id') === 'side')[0];
    const sideBtn = () => findAll(t.stage(), t.button('Changes and notices'))[0];
    const dot = () => findAll(sideBtn(), (e) => e.className.startsWith('dot')).length;
    assert.equal(side().getAttribute('hidden'), '', '숨긴 채 시작한다');
    assert.equal(dot(), 0, '처음 있던 기록은 새로 온 것이 아니다');
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'node.add', input: { parent: t.ids.$뿌리, title: '새 갈래' } }]));
    await t.refresh();
    assert.equal(dot(), 1, 'AI 의 새 변경이 오면 점이 찍힌다');
    assert.match(sideBtn().getAttribute('title')!, /New changes from the AI/);
    sideBtn().handlers.get('click')!({});
    sideBtn().handlers.get('click')!({});
    assert.equal(dot(), 0, '한 번 열어 보면 점이 지워진다');
  } finally {
    await closeAll(t.w);
  }
});

// 노드 줄의 빈 곳을 누르면 고른다. 고른 것이 있을 때만 아래쪽에 AI 에게 말할 칸이 뜬다(rawdev 2026-11-25)
const rowOf = (t: Awaited<ReturnType<typeof setup>>, id: string) => findAll(t.stage(), (e) => e.dataset.node === id)[0];
const clickRow = async (t: Awaited<ReturnType<typeof setup>>, id: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}) => {
  await rowOf(t, id).handlers.get('click')!({ target: { closest: () => null }, ...mods });
};
const quick = (t: Awaited<ReturnType<typeof setup>>) => t.els.get('quickTalk')!;
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };

test('노드를 고르면 말할 칸이 바로 뜨고, Enter 로 고른 노드와 말을 shareSelection 으로 보낸다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await settle();
    assert.equal(quick(t).hidden, true, '고른 것이 없으면 칸이 없다');
    await clickRow(t, t.ids.$설치);
    assert.equal(quick(t).hidden, false, '고르자마자 뜬다');
    assert.equal(t.els.get('quickCount')!.textContent, '설치 파일');
    await clickRow(t, t.ids.$알림, { ctrlKey: true });
    assert.equal(t.els.get('quickCount')!.textContent, '2 nodes');
    await settle();
    assert.deepEqual([...t.picks.at(-1).records], [t.ids.$설치, t.ids.$알림], '고르기만 한 것도 setPick 으로 알린다');
    const said = t.els.get('quickSaid')!;
    said.value = '이 둘을 합쳐 줘';
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: true, preventDefault() {} });
    assert.equal(t.shared.length, 0, '한글 조합 중에는 보내지 않는다');
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
    await settle();
    assert.equal(t.shared.length, 1);
    const p = t.shared[0];
    assert.equal(p.said, '이 둘을 합쳐 줘');
    assert.equal(p.role, 'change');
    assert.deepEqual([...p.records], [t.ids.$설치, t.ids.$알림]);
    assert.equal(p.payload.format, 'aic.tree/selection-1');
    assert.deepEqual([...p.payload.collapsed], [t.ids.$설치], '접혀 있던 노드를 알린다');
    assert.equal(p.payload.labels[t.ids.$설치], '설치 파일');
    assert.equal(said.value, '', '보내면 칸을 비운다');
    // 빈 말은 보내지 않는다
    await t.els.get('quickSend')!.handlers.get('click')!({});
    await settle();
    assert.equal(t.shared.length, 1);
    // 같은 노드 하나만 고른 채 다시 누르면 고르기를 푼다
    await clickRow(t, t.ids.$설치);
    await clickRow(t, t.ids.$설치);
    assert.equal(quick(t).hidden, true, '고른 것이 없으면 사라진다');
    // 이름이나 버튼을 누른 것은 고르기가 아니다
    await rowOf(t, t.ids.$설치).handlers.get('click')!({ target: { closest: () => ({}) } });
    assert.equal(quick(t).hidden, true);
  } finally {
    await closeAll(t.w);
  }
});

test('Shift 를 누른 채 누르면 Ctrl 처럼 더하거나 빼고, 그냥 누르면 고른 것을 바꾼다(rawdev 2026-11-26)', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await settle();
    await clickRow(t, t.ids.$설치);
    await clickRow(t, t.ids.$알림, { shiftKey: true });
    assert.equal(t.els.get('quickCount')!.textContent, '2 nodes', 'Shift 로 둘째 노드를 더한다');
    await settle();
    assert.deepEqual([...t.picks.at(-1).records], [t.ids.$설치, t.ids.$알림]);
    await clickRow(t, t.ids.$알림, { shiftKey: true });
    assert.equal(t.els.get('quickCount')!.textContent, '설치 파일', 'Shift 로 다시 누르면 뺀다');
    await clickRow(t, t.ids.$알림, { shiftKey: true });
    await clickRow(t, t.ids.$설치);
    assert.equal(t.els.get('quickCount')!.textContent, '설치 파일', '그냥 누르면 그 노드 하나로 바꾼다');
    await settle();
    assert.deepEqual([...t.picks.at(-1).records], [t.ids.$설치]);
  } finally {
    await closeAll(t.w);
  }
});

test('이름을 누르면 줄의 빈 곳처럼 고르고 이름 바꾸기를 열지 않는다. [Rename], 이름 두 번 누르기, F2 가 이름 바꾸기를 연다(rawdev 2026-12-09)', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await settle();
    const ids = t.ids as Record<string, string>;
    const title = (id: string) => findAll(rowOf(t, id), (e) => e.className === 'title')[0];
    const editorKey = () => t.run('editor?.key ?? null');
    const pickedNow = () => JSON.parse(t.run('JSON.stringify(picked)'));
    assert.equal(title(ids.$알림).getAttribute('role'), 'button');
    assert.equal(title(ids.$알림).getAttribute('tabindex'), '0', '이름은 키보드로 갈 수 있다');
    assert.equal(title(ids.$알림).getAttribute('aria-label'), 'Select 알리기');
    assert.equal(title(ids.$알림).getAttribute('aria-pressed'), 'false');
    assert.match(rowOf(t, ids.$알림).getAttribute('title')!, /^Click the row or the name to select the node and tell the AI about it\. .*Double-click the name or press F2 to rename$/);
    // 이름의 click 이 고르고, 줄로 올라온 같은 click 은 다시 고르지 않는다(이름은 role="button" 이라 줄은 건너뛴다)
    const clickTitle = async (id: string, more: Record<string, unknown> = {}) => {
      const ev = { target: { closest: () => ({}) }, detail: 1, ...more };
      const row = rowOf(t, id);
      await title(id).handlers.get('click')!(ev);
      await row.handlers.get('click')!(ev);
    };
    await clickTitle(ids.$알림);
    assert.deepEqual(pickedNow(), [ids.$알림]);
    assert.equal(editorKey(), null, '이름을 눌러도 이름 바꾸기가 열리지 않는다');
    assert.equal(quick(t).hidden, false);
    assert.equal(t.els.get('quickCount')!.textContent, '알리기');
    assert.equal(title(ids.$알림).getAttribute('aria-pressed'), 'true');
    assert.ok(rowOf(t, ids.$알림).className.split(' ').includes('picked'));
    // Ctrl 을 누른 채면 더하고, 그냥 누르면 그 하나로 바꾸며, 하나만 고른 채 다시 누르면 푼다
    await clickTitle(ids.$설치, { ctrlKey: true });
    assert.deepEqual(pickedNow(), [ids.$알림, ids.$설치]);
    await clickTitle(ids.$설치);
    assert.deepEqual(pickedNow(), [ids.$설치]);
    await clickTitle(ids.$설치);
    assert.deepEqual(pickedNow(), []);
    // 이름에서 Enter 도 고른다(이름 바꾸기가 아니다)
    title(ids.$알림).handlers.get('keydown')!({ key: 'Enter', target: title(ids.$알림), preventDefault() {} });
    assert.deepEqual(pickedNow(), [ids.$알림]);
    assert.equal(editorKey(), null);
    // 두 번 누르기: 둘째 click(detail 2)은 고르기를 바꾸지 않고, dblclick 이 첫 click 전의 고른 것으로 되돌린 뒤 이름 칸을 연다
    await clickTitle(ids.$설치);
    assert.deepEqual(pickedNow(), [ids.$설치]);
    await clickTitle(ids.$설치, { detail: 2 });
    assert.deepEqual(pickedNow(), [ids.$설치], '둘째 click 은 고르기를 바꾸지 않는다');
    title(ids.$설치).handlers.get('dblclick')!({});
    assert.deepEqual(pickedNow(), [ids.$알림], '두 번 누르기 전의 고른 것으로 돌아간다');
    assert.equal(editorKey(), `rename-${ids.$설치}`);
    assert.equal(quick(t).hidden, true, '이름을 쓰는 동안 말할 칸은 숨는다');
    t.run('closeEditor()');
    assert.equal(quick(t).hidden, false);
    assert.equal(t.els.get('quickCount')!.textContent, '알리기');
    // 하나만 고른 이름을 두 번 눌러도 고른 채로 남는다
    await clickTitle(ids.$알림);
    assert.deepEqual(pickedNow(), []);
    await clickTitle(ids.$알림, { detail: 2 });
    title(ids.$알림).handlers.get('dblclick')!({});
    assert.deepEqual(pickedNow(), [ids.$알림]);
    assert.equal(editorKey(), `rename-${ids.$알림}`);
    t.run('closeEditor()');
    // 다른 곳을 고른 뒤의 두 번 누르기는 예전 click 으로 되돌리지 않는다
    await clickRow(t, ids.$설치);
    title(ids.$알림).handlers.get('dblclick')!({});
    assert.deepEqual(pickedNow(), [ids.$설치]);
    t.run('closeEditor()');
    // 실제 브라우저의 차례(mousedown, click, mousedown, click, dblclick)로 누른다. document 에 건 것이 먼저 받는다.
    // 첫 click 이 고르면 말할 칸이 떠 줄이 내려가므로(check/core.check.mjs 에서 44px) 둘째 누르기와 dblclick 은 다른 줄(여기서는 뿌리의 이름)에 떨어진다
    const ev = (detail: number) => ({
      detail, target: { closest: () => ({}) }, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
    });
    const mousePress = async (detail: number, id: string) => {
      const down = ev(detail);
      t.doc('mousedown', down);
      const click = ev(detail);
      t.doc('click', click);
      if (!click.stopped) {
        await title(id).handlers.get('click')!(click);
        await rowOf(t, id).handlers.get('click')!(click);
      }
      return { down, click };
    };
    const dblOn = (id: string) => {
      const e = ev(2);
      t.doc('dblclick', e);
      if (!e.stopped) title(id).handlers.get('dblclick')!(e);
      return e;
    };
    await clickRow(t, ids.$설치);
    assert.deepEqual(pickedNow(), []);
    assert.equal((await mousePress(1, ids.$알림)).click.stopped, false);
    assert.deepEqual(pickedNow(), [ids.$알림]);
    const second = await mousePress(2, ids.$뿌리);
    assert.equal(second.down.prevented, true, '내려간 줄의 낱말을 칠하거나 초점을 옮기지 않는다');
    assert.equal(second.click.stopped, true, '둘째 click 은 어디에 떨어지든 버린다');
    assert.deepEqual(pickedNow(), [ids.$알림]);
    assert.equal(dblOn(ids.$뿌리).stopped, true);
    assert.equal(editorKey(), `rename-${ids.$알림}`, '처음 누른 이름의 노드를 바꾼다');
    assert.deepEqual(pickedNow(), [], '누르기 전의 고른 것(없음)으로 돌아간다');
    t.run('closeEditor()');
    // 줄의 빈 곳에 떨어진 둘째 click 도 고르기를 바꾸지 않는다
    await clickRow(t, ids.$설치);
    await rowOf(t, ids.$알림).handlers.get('click')!({ target: { closest: () => null }, detail: 2 });
    assert.deepEqual(pickedNow(), [ids.$설치]);
    // 이름을 누른 뒤 새로 누르기 시작하면(말할 칸의 낱말을 두 번 눌러 고르기 같은 것) 지난 이름 누르기는 잊는다
    await mousePress(1, ids.$알림);
    assert.deepEqual(pickedNow(), [ids.$알림]);
    for (const detail of [1, 2]) {
      const down = ev(detail);
      t.doc('mousedown', down);
      assert.equal(down.prevented, false);
      const click = ev(detail);
      t.doc('click', click);
      assert.equal(click.stopped, false);
    }
    const later = ev(2);
    t.doc('dblclick', later);
    assert.equal(later.stopped, false);
    assert.equal(editorKey(), null);
    assert.deepEqual(pickedNow(), [ids.$알림]);
    // 줄의 [Rename]. 뿌리에도 있다
    findAll(rowOf(t, ids.$뿌리), t.button('Rename'))[0].handlers.get('click')!({});
    assert.equal(editorKey(), `rename-${ids.$뿌리}`);
    assert.equal(t.run('editor.values.title'), '첫 공개 준비');
    t.run('closeEditor()');
    assert.equal(findAll(rowOf(t, ids.$알림), t.button('Rename'))[0].getAttribute('title'), 'Rename this node. You can also double-click the name or press F2');
    // F2: 줄 안(이름이나 줄의 버튼)에 초점이 있으면 이름 칸을 연다. 글 칸 안의 F2 는 그 칸의 것이다
    const f2 = (id: string, inField: boolean) => {
      let prevented = false;
      rowOf(t, id).handlers.get('keydown')!({ key: 'F2', target: { closest: () => (inField ? {} : null) }, preventDefault() { prevented = true; } });
      return prevented;
    };
    assert.equal(f2(ids.$알림, true), false);
    assert.equal(editorKey(), null);
    assert.equal(f2(ids.$알림, false), true);
    assert.equal(editorKey(), `rename-${ids.$알림}`);
    t.run('closeEditor()');
  } finally {
    await closeAll(t.w);
  }
  // 선택을 보내지 못하는 화면에서는 이름이 고르는 버튼이 아니다. 한 번 누르면 아무 일도 없고 두 번 누르면 이름 칸을 연다
  const u = await setup();
  try {
    await u.refresh();
    await settle();
    const title = findAll(rowOf(u, u.ids.$알림), (e) => e.className === 'title')[0];
    assert.deepEqual([title.getAttribute('role'), title.getAttribute('tabindex'), title.getAttribute('aria-label')], [null, null, null]);
    title.handlers.get('click')!({ target: { closest: () => null }, detail: 1 });
    assert.equal(u.run('editor'), null);
    title.handlers.get('dblclick')!({});
    assert.equal(u.run('editor.key'), `rename-${u.ids.$알림}`);
  } finally {
    await closeAll(u.w);
  }
  // 읽기만 하는 화면에는 [Rename], 두 번 누르기, F2 가 없다
  const r = await setup({ edit: false, caps: { conceptSelection: true } });
  try {
    await r.refresh();
    await settle();
    assert.equal(findAll(r.stage(), r.button('Rename')).length, 0);
    assert.equal(findAll(rowOf(r, r.ids.$알림), (e) => e.className === 'title')[0].handlers.size, 0);
    assert.equal(rowOf(r, r.ids.$알림).handlers.size, 0);
  } finally {
    await closeAll(r.w);
  }
});

test('스티커를 누르면 고르고 펼치며, 하나만 고른 채 다시 누르면 풀고 접는다. Ctrl 로 노드와 섞어 고르고, 선택에 stickers 와 이름표가 실린다(rawdev 2026-12-09)', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    const ids = t.ids as Record<string, string>;
    const long = '알림은 블로그에 먼저 올리고 메일은 그다음 주에 보낸다. 이 글은 이름표에 다 들어가지 않을 만큼 길다';
    const more = ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'core.memo.add', as: '$n', input: { text: long } },
      { op: 'sticker.add', as: '$st2', input: { memo: '$n', node: ids.$알림 } },
    ]));
    const st2 = more.ids.$st2 as string;
    await t.refresh();
    await settle();
    t.run(`expanded.add(${JSON.stringify(ids.$설치)}); render()`);
    const card = (id: string) => findAll(t.stage(), (e) => e.dataset.sticker === id)[0];
    const cls = (id: string) => card(id).className.split(' ');
    const pickedNow = () => JSON.parse(t.run('JSON.stringify(picked)'));
    const clickCard = (id: string, mods: Record<string, unknown> = {}) => card(id).handlers.get('click')!({ target: { closest: () => null }, ...mods });
    assert.ok(cls(ids.$st).includes('closed'));
    assert.equal(card(ids.$st).getAttribute('aria-pressed'), 'false');
    assert.equal(card(ids.$st).getAttribute('aria-label'), 'Select and expand the memo');
    // 그냥 누르면 고르고 펼친다. 고른 줄과 같은 모양(picked)이다
    clickCard(ids.$st);
    assert.deepEqual(pickedNow(), [ids.$st]);
    assert.ok(cls(ids.$st).includes('open') && cls(ids.$st).includes('picked'), card(ids.$st).className);
    assert.equal(card(ids.$st).getAttribute('aria-pressed'), 'true');
    assert.equal(card(ids.$st).getAttribute('aria-label'), 'Clear the selection and collapse the memo');
    assert.equal(quick(t).hidden, false);
    assert.equal(t.els.get('quickCount')!.textContent, '서명이 필요한지 아직 모른다', '스티커 하나면 메모 글의 앞부분');
    // 두 번 누르기의 둘째 click 은 고르기를 바꾸지 않는다(첫 click 으로 말할 칸이 뜨면 줄이 내려가 다른 것에 떨어진다)
    clickCard(ids.$st, { detail: 2 });
    assert.deepEqual(pickedNow(), [ids.$st]);
    assert.ok(cls(ids.$st).includes('open'));
    // 하나만 고른 채 다시 누르면 풀고 접는다
    clickCard(ids.$st);
    assert.deepEqual(pickedNow(), []);
    assert.ok(cls(ids.$st).includes('closed') && !cls(ids.$st).includes('picked'));
    assert.equal(quick(t).hidden, true);
    // 안의 버튼을 누른 것은 그 버튼의 일이다
    card(ids.$st).handlers.get('click')!({ target: { closest: () => ({}) } });
    assert.deepEqual(pickedNow(), []);
    // 펼친 글을 끌어 고른 채 누르면 풀지 않는다
    clickCard(ids.$st);
    t.run(`window.getSelection = () => '서명이'`);
    clickCard(ids.$st);
    assert.deepEqual(pickedNow(), [ids.$st]);
    assert.ok(cls(ids.$st).includes('open'));
    t.run('delete window.getSelection');
    // 메모 글을 고치는 동안은 눌러도 고르기가 바뀌지 않는다
    findAll(card(ids.$st), t.button('Edit'))[0].handlers.get('click')!({});
    clickCard(ids.$st);
    assert.deepEqual(pickedNow(), [ids.$st]);
    t.run('closeEditor()');
    // Ctrl, Cmd, Shift 를 누른 채면 노드와 섞어 더하고 뺀다. 이때는 펼친 것을 바꾸지 않는다
    await clickRow(t, ids.$설치);
    assert.deepEqual(pickedNow(), [ids.$설치]);
    clickCard(st2, { ctrlKey: true });
    assert.deepEqual(pickedNow(), [ids.$설치, st2]);
    assert.ok(cls(st2).includes('closed') && cls(st2).includes('picked'), 'Ctrl 로 더할 때는 펼치지 않는다');
    clickCard(ids.$st, { metaKey: true });
    assert.equal(t.els.get('quickCount')!.textContent, '3 items');
    clickCard(ids.$st, { shiftKey: true });
    assert.deepEqual(pickedNow(), [ids.$설치, st2]);
    assert.equal(t.els.get('quickCount')!.textContent, '2 items');
    await settle();
    const label = `${[...long].slice(0, 40).join('')}...`;
    const pick = t.picks.at(-1);
    assert.deepEqual([...pick.records], [ids.$설치, st2], '고르기만 한 것도 setPick 으로 알린다');
    assert.deepEqual([...pick.payload.nodes], [ids.$설치]);
    assert.deepEqual([...pick.payload.stickers], [st2]);
    assert.equal(pick.payload.labels[st2], label, '스티커의 이름표는 메모 글의 앞 40글자');
    assert.equal(pick.payload.labels[ids.$설치], '설치 파일');
    assert.deepEqual([...pick.payload.collapsed], [], '펼친 노드');
    // 보내기
    const said = t.els.get('quickSaid')!;
    said.value = '이 둘을 묶어 줘';
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
    await settle();
    const p = t.shared.at(-1);
    assert.equal(p.said, '이 둘을 묶어 줘');
    assert.deepEqual([...p.records], [ids.$설치, st2]);
    assert.deepEqual([...p.payload.stickers], [st2]);
    // Esc 는 스티커도 비운다
    await said.handlers.get('keydown')!({ key: 'Escape', preventDefault() {} });
    assert.deepEqual(pickedNow(), []);
    assert.equal(quick(t).hidden, true);
    // 노드만 고르면 stickers 칸이 없어 전과 같은 모양이다
    await clickRow(t, ids.$알림);
    await settle();
    assert.equal('stickers' in t.picks.at(-1).payload, false);
    // 없어진 스티커는 다음에 그릴 때 고른 것에서 빠진다
    clickCard(st2);
    assert.deepEqual(pickedNow(), [st2]);
    assert.equal(t.els.get('quickCount')!.textContent, label);
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'sticker.remove', input: { sticker: st2 } }]));
    await t.refresh();
    assert.deepEqual(pickedNow(), []);
    // 지워진 노드에 남은 스티커도 고른다
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'node.remove', input: { node: ids.$서명 } }]));
    await t.refresh();
    assert.ok(findAll(t.stage(), (e) => e.getAttribute('aria-label') === 'Stickers on removed nodes' && findAll(e, (x) => x.dataset.sticker === ids.$st).length > 0).length, '지워진 노드의 스티커 칸에 있다');
    clickCard(ids.$st);
    assert.deepEqual(pickedNow(), [ids.$st]);
    await settle();
    assert.deepEqual([...t.picks.at(-1).payload.nodes], []);
    assert.deepEqual([...t.picks.at(-1).payload.stickers], [ids.$st]);
    // 메모가 지워져 그리지 않는 스티커도 빠진다
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'core.memo.remove', input: { memo: ids.$m, confirm: [ids.$st] } }]));
    await t.refresh();
    assert.deepEqual(pickedNow(), []);
  } finally {
    await closeAll(t.w);
  }
});

test('말할 칸은 이름을 고치는 중이나 보기 전용 화면, conceptSelection 이 없을 때는 뜨지 않는다', async () => {
  const t = await setup({ caps: { conceptSelection: true } });
  try {
    await t.refresh();
    await settle();
    await clickRow(t, t.ids.$알림);
    assert.equal(quick(t).hidden, false);
    t.run(`startRename(model().node.get(${JSON.stringify(t.ids.$알림)}))`);
    assert.equal(quick(t).hidden, true, '이름을 쓰는 중에는 감춘다');
    t.run('closeEditor()');
    assert.equal(quick(t).hidden, false);
  } finally {
    await closeAll(t.w);
  }
  for (const opts of [{ edit: false, caps: { conceptSelection: true } }, { caps: {} }]) {
    const u = await setup(opts);
    try {
      await u.refresh();
      await settle();
      const row = rowOf(u, u.ids.$알림);
      await row.handlers.get('click')?.({ target: { closest: () => null } });
      assert.equal(u.els.get('quickTalk')?.hidden ?? true, true, JSON.stringify(opts));
    } finally {
      await closeAll(u.w);
    }
  }
});

test('호스트가 language "ko" 를 주면 화면 글이 한국어로 보이고, 없거나 다른 값이면 영어다(plugin-guide 4.4절)', async () => {
  for (const [language, want] of [['ko', 'ko'], ['en', 'en'], ['fr', 'en'], [undefined, 'en']] as const) {
    const t = await setup({ caps: { conceptSelection: true, ...(language ? { language } : {}) } });
    try {
      await t.refresh();
      await new Promise((r) => setImmediate(r));
      t.run('render()');
      const doc = (t.env as any).document;
      assert.equal(doc.documentElement.lang, want, `${language} 의 lang`);
      const all = text(t.stage());
      const send = t.els.get('quickSend')!;
      const said = t.els.get('quickSaid')!;
      if (want === 'ko') {
        for (const label of ['+ 노드', '+ 스티커', '노드 지우기', '바뀐 기록과 알림', '메모 모두 접기']) assert.ok(findAll(t.stage(), t.button(label)).length > 0, `${label} 버튼이 없음`);
        assert.match(all, /메모 1개|접힌 곳에 스티커 1/);
        assert.match(all, /바뀐 기록/);
        assert.equal(doc.title, '트리');
        assert.equal(send.textContent, '보내기');
        assert.equal(said.getAttribute('placeholder'), '고른 것에 대해 AI 에게 말하기');
        assert.ok(findAll(t.stage(), t.button('이름 바꾸기')).length > 0, '[Rename] 도 한국어다');
        // 노드 이름과 메모 글은 사람이 쓴 그대로다
        assert.match(all, /첫 공개 준비/);
      } else {
        for (const label of ['+ Node', '+ Sticker', 'Changes and notices', 'Collapse all memos']) assert.ok(findAll(t.stage(), t.button(label)).length > 0, `${label} 버튼이 없음`);
        assert.doesNotMatch(all, /바뀐 기록|노드 지우기/);
        assert.equal(doc.title, 'Tree');
        assert.equal(send.textContent, '');
      }
    } finally {
      await closeAll(t.w);
    }
  }
});

test('파일로 저장: 호스트가 svg 출력을 알릴 때만 아이콘이 있고, 메뉴에서 고른 형식으로 saveOutput 을 부른다', async () => {
  const none = await setup();
  try {
    await none.refresh();
    assert.equal(findAll(none.stage(), none.button('Save as a file')).length, 0, '출력이 없는 호스트에는 아이콘이 없다');
  } finally {
    await closeAll(none.w);
  }
  const t = await setup({ caps: { output: ['html', 'svg', 'png'], language: 'ko' } });
  try {
    await t.refresh();
    assert.equal(findAll(t.stage(), t.button('SVG로 저장')).length, 0, '메뉴는 처음에 닫혀 있다');
    await t.press(t.button('파일로 저장'), '파일로 저장 아이콘');
    await t.press(t.button('SVG로 저장'), 'SVG로 저장');
    const base = await t.w.latest();
    assert.deepEqual({ ...t.saved[0] }, { base, format: 'svg' });
    assert.equal(findAll(t.stage(), t.button('SVG로 저장')).length, 0, '저장하면 메뉴가 닫힌다');
    assert.match(t.els.get('toast')!.textContent, /첫 공개 준비\.svg 을 저장했습니다/);
    await t.press(t.button('파일로 저장'), '파일로 저장 아이콘');
    await t.press(t.button('PNG로 저장'), 'PNG로 저장');
    assert.deepEqual({ ...t.saved[1] }, { base, format: 'png', size: 2048 });
  } finally {
    await closeAll(t.w);
  }
});

// ---- 녹화와 재생 순서(032 39절, 마인드맵 0.2.0 과 같은 방식) ----

type T = Awaited<ReturnType<typeof setup>>;
const playback = (t: T) => findAll(t.stage(), (e) => e.attrs.has('data-playback'))[0];
const labels = (n: unknown) => findAll(n, (e) => e.tag === 'button').map((e) => e.getAttribute('aria-label') ?? text(e));
const stepEls = (t: T) => findAll(playback(t), (e) => e.attrs.has('data-step'));
const stepTexts = (t: T) => stepEls(t).map((e) => text(findAll(e, (x) => x.className === 'step-text')[0]));
const lastOps = (t: T) => JSON.parse(t.sent.at(-1)!);
/** 화면(vm) 쪽에서 만든 값을 이 쪽의 보통 값으로 옮긴다. deepEqual 은 다른 realm 의 객체를 같다고 보지 않는다 */
const plain = (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const humanSnap = (t: T) => t.w.tx(async (x) => pluginSnapshot(await t.w.engine.history.view(x, t.w.human.participant)));
/** 처리기를 바로 부른 뒤 저장과 다시 읽기가 끝날 때까지 기다린다. */
const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 300; i += 1) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(what);
};
const union = (rows: Array<{ x: number; y: number; w: number; h: number }>) => {
  const x = Math.min(...rows.map((r) => r.x));
  const y = Math.min(...rows.map((r) => r.y));
  return { x, y, w: Math.round((Math.max(...rows.map((r) => r.x + r.w)) - x) * 10) / 10, h: Math.round((Math.max(...rows.map((r) => r.y + r.h)) - y) * 10) / 10 };
};

test('녹화: 펴고 접고 [Focus here] 와 [Show all] 을 시각과 함께 적어 recording.add 로 보내고, 끝낸 녹화가 고른 것이 되어 말과 함께 간다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await settle();
    t.run('var __now = 1000; clock = () => __now');
    const { $설치: n2, $서명: n3, $알림: n4 } = t.ids;
    assert.equal(findAll(t.stage(), t.button('Focus here')).length, 0, '녹화하지 않을 때는 [Focus here] 가 없다');
    await t.press(t.button('Record what you unfold and fold'), '녹화 아이콘');
    const recBtn = findAll(t.stage(), t.button('Stop recording'))[0];
    assert.equal(recBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(recBtn.className, 'icon-btn rec on');
    assert.equal(findAll(t.stage(), (e) => e.className === 'rec-note').length, 1, '녹화 중이라고 보인다');
    const toggle = (id: string) => findAll(rowOf(t, id), (e) => e.className === 'toggle')[0].handlers.get('click')!({});
    t.run('__now = 1800');
    toggle(n2);
    t.run('__now = 3000');
    findAll(rowOf(t, n2), t.button('Focus here'))[0].handlers.get('click')!({});
    assert.match(t.els.get('toast')!.textContent, /Recorded: focus on 설치 파일/);
    t.run('__now = 4000');
    findAll(t.stage(), t.button('Show all'))[0].handlers.get('click')!({});
    t.run('__now = 6000');
    toggle(n2);
    await t.press(t.button('Stop recording'), '녹화 끝내기');
    assert.equal(t.run('rec'), null);
    const sent = lastOps(t);
    assert.deepEqual([sent.length, sent[0].op, sent[0].as], [1, 'recording.add', '$rec']);
    // 처음에는 뿌리만 펼쳐 있어 아래 노드가 있는 n2 만 접혀 있다. 트리 화면에는 확대가 없어 처음 보는 곳은 전체다
    assert.deepEqual(sent[0].input.start, { folded: [n2], view: 'all' });
    assert.deepEqual(sent[0].input.events.map((e: any) => [e.at, e.do, e.node ?? null]), [[800, 'unfold', n2], [2000, 'view', null], [3000, 'view', null], [5000, 'fold', n2]]);
    // [Focus here] 는 그 노드와 그 아래 보이는 노드의 네모, [Show all] 은 그때 보이는 줄 전체의 네모다(멈춘 SVG 와 같은 좌표)
    const b = (await t.w.reads.readConcept(t.w.human)).body as any;
    const rows = treeLayout(b.nodes, b.root, []).rows;
    assert.deepEqual(sent[0].input.events[1].box, union(rows.filter((r) => r.id === n2 || r.id === n3)));
    assert.deepEqual(sent[0].input.events[1].box, { x: 52, y: 74, w: 80.2, h: 72 });
    assert.deepEqual(sent[0].input.events[2].box, union(rows));
    // 끝낸 녹화가 고른 것이 되고, 위쪽의 말할 칸이 뜨며 옆 칸의 "Playback" 에 도구가 보인다
    assert.deepEqual(plain(t.run('selPlay')), { kind: 'recording', id: 'rec1' });
    assert.equal(quick(t).hidden, false);
    assert.equal(t.els.get('quickCount')!.textContent, 'Recording (rec1) Recording 1');
    assert.match(t.els.get('quickSaid')!.getAttribute('placeholder')!, /how it should play/);
    assert.match(t.els.get('toast')!.textContent, /Saved recording rec1/);
    assert.equal(findAll(t.stage(), (e) => e.getAttribute('id') === 'side')[0].getAttribute('hidden'), null, '옆 칸이 열린다');
    assert.deepEqual(labels(playback(t)), ['Recording (rec1) Recording 1', 'Play', 'Remove the recording', 'Make a playback sequence as it is']);
    assert.match(text(playback(t)), /4 actions, 5 s/);
    await settle();
    const pick = plain(t.picks.at(-1));
    assert.deepEqual([pick.records, pick.payload.recordings, pick.payload.nodes, pick.payload.labels], [['rec1'], ['rec1'], [], { rec1: 'Recording 1' }]);
    // 말을 적어 보낸다
    const said = t.els.get('quickSaid')!;
    said.value = '부드럽게 이어지게 다듬어 줘';
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
    await settle();
    const share = plain(t.shared.at(-1));
    assert.deepEqual([share.records, share.payload.nodes, share.payload.recordings, share.said], [['rec1'], [], ['rec1'], '부드럽게 이어지게 다듬어 줘']);
    // 논리가 그 선택을 AI 가 읽을 글로 옮긴다
    const described = runner.call(tree, 'describeSelection' as 'describe', [await humanSnap(t), { selection: share.payload, redrawn: null, current: share.base }] as never) as any;
    assert.match(described.text, /Selected recordings \(1\)/);
    assert.match(described.text, / {2}at 0\.8s unfold n2 \(설치 파일\)\n {2}at 2s view box x 52, y 74, w 80\.2, h 72 \(whole nodes inside: n2 \(설치 파일\), n3 \(서명\)\)\n {2}at 3s view box [^\n]*\(everything shown at that moment is inside\)\n {2}at 5s fold n2 \(설치 파일\)/);
    assert.deepEqual(described.targets, ['rec1']);
    // 노드를 고르면 녹화는 고른 것에서 빠진다
    await clickRow(t, n4);
    assert.equal(t.run('selPlay'), null);
    assert.equal(t.els.get('quickCount')!.textContent, '알리기');
  } finally {
    await closeAll(t.w);
  }
});

test('녹화: 아무것도 하지 않고 끝내면 보내지 않고, 읽기만 하는 화면에는 녹화 버튼이 없다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('Record what you unfold and fold'), '녹화 아이콘');
    const n = t.sent.length;
    await t.press(t.button('Stop recording'), '녹화 끝내기');
    assert.equal(t.sent.length, n);
    assert.match(t.els.get('toast')!.textContent, /Nothing was recorded/);
    assert.equal(t.run('rec'), null);
  } finally {
    await closeAll(t.w);
  }
  const view = await setup({ edit: false });
  try {
    await view.refresh();
    await settle();
    view.run('render()');
    assert.equal(findAll(view.stage(), view.button('Record what you unfold and fold')).length, 0);
    assert.equal(findAll(view.stage(), view.button('Playback')).length, 1, '보기만 하는 화면에서도 재생 목록은 연다');
  } finally {
    await closeAll(view.w);
  }
});

const REC_INPUT = (n2: string) => ({
  start: { folded: [n2], view: 'all' },
  events: [{ at: 500, do: 'unfold', node: n2 }, { at: 3000, do: 'view', box: { x: 52, y: 74, w: 80.2, h: 72 } }, { at: 5000, do: 'fold', node: n2 }],
});

test('미리보기와 단계 목록: 저장할 파일과 같은 글을 그림으로 보이고, 차례 바꾸기와 지우기와 길이와 되풀이를 sequence.update 로 보내며, 움직이는 SVG 를 view 로 저장한다', async () => {
  const t = await setup({ caps: { conceptSelection: true, outputView: true, output: ['svg', 'png'] } });
  try {
    const n2 = t.ids.$설치;
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'recording.add', input: REC_INPUT(n2) }]));
    await t.refresh();
    assert.equal(playback(t), undefined, '"Playback" 은 접힌 채 시작한다');
    await t.press(t.button('Playback'), '재생 아이콘');
    assert.match(text(playback(t)), /Recording \(rec1\) Recording 13 actions, 5 s/);
    await t.press(t.button('Recording (rec1) Recording 1'), '녹화 이름');
    assert.deepEqual(plain(t.run('selPlay')), { kind: 'recording', id: 'rec1' });
    // 녹화의 미리보기는 기계적으로 바꾼 재생 순서다
    const b = (await t.w.reads.readConcept(t.w.human)).body as any;
    const parts = treeSequenceParts(b.nodes, b.root);
    const picture = () => {
      const img = findAll(t.els.get('playerPic'), (e) => e.tag === 'img')[0];
      const m = /^data:image\/svg\+xml;run=(\d+);charset=utf-8,(.*)$/.exec(img.attrs.get('src')!)!;
      return { run: Number(m[1]), svg: decodeURIComponent(m[2]) };
    };
    await t.press(t.button('Play'), '재생');
    assert.equal(t.els.get('player')!.hidden, false);
    const fromRec = sequenceFromRecording(REC_INPUT(n2)) as any;
    assert.equal(picture().svg, (animatedSvg(fromRec.sequence, parts.world, parts.draw) as any).svg);
    assert.match(t.els.get('playerNote')!.textContent, /^[\d.]+ s This is the recording as it is\. The AI can make it smoother\.$/);
    // 다시 재생하면 주소의 번호가 바뀌어 브라우저가 처음부터 돌린다
    const first = picture().run;
    t.els.get('playerAgain')!.handlers.get('click')!({});
    assert.equal(picture().run, first + 1);
    t.els.get('playerClose')!.handlers.get('click')!({});
    assert.equal(t.els.get('player')!.hidden, true);
    // 그대로 재생 순서로 만든다
    await t.press(t.button('Make a playback sequence as it is'), '그대로 만들기');
    assert.deepEqual(lastOps(t), [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]);
    assert.deepEqual(plain(t.run('selPlay')), { kind: 'sequence', id: 'sq1' });
    assert.deepEqual(stepTexts(t), ['1. Unfold 설치 파일', '2. Wait', '3. Show a fixed area', '4. Wait', '5. Fold 설치 파일']);
    assert.match(text(playback(t)), /Starts with 1 node folded/);
    assert.match(text(playback(t)), /Playback sequence \(sq1\) Sequence 15 steps, [\d.]+ s, plays once/);
    // 미리보기의 글은 논리가 저장할 파일의 글과 같다(파일에는 버전을 적은 주석 한 줄이 더 있다)
    await t.press(t.button('Play'), '재생');
    const file = runner.call(tree, 'renderOutput' as 'describe', [await humanSnap(t), { format: 'svg', view: { sequence: 'sq1' } }] as never) as any;
    assert.equal(picture().svg, file.content.replace(/\n<!--[^\n]*-->/, ''));
    t.run('closePlayer()');
    // 길이 고치기
    const seconds = (i: number) => findAll(stepEls(t)[i], (e) => e.tag === 'input')[0];
    assert.equal(seconds(0).value, '0.6');
    const before = t.sent.length;
    void seconds(0).handlers.get('change')!({ target: { value: '1.5' } });
    await until(() => t.sent.length > before && stepEls(t).length === 5 && seconds(0).value === '1.5', '길이를 고쳐 보낸다');
    const sentUpdate = lastOps(t)[0];
    assert.deepEqual([sentUpdate.op, sentUpdate.input.sequence, sentUpdate.input.steps.length, sentUpdate.input.steps[0]], ['sequence.update', 'sq1', 5, { do: 'unfold', node: n2, seconds: 1.5, ease: 'ease-in-out', together: false }]);
    // 차례 바꾸기와 지우기
    await t.press(t.button('Move step 2 up'), '2번 단계를 위로');
    assert.deepEqual(stepTexts(t).slice(0, 2), ['1. Wait', '2. Unfold 설치 파일']);
    await t.press(t.button('Remove step 1'), '1번 단계 지우기');
    assert.deepEqual(stepTexts(t), ['1. Unfold 설치 파일', '2. Show a fixed area', '3. Wait', '4. Fold 설치 파일']);
    assert.ok(findAll(stepEls(t)[0], t.button('Move step 1 up'))[0].attrs.has('disabled'));
    assert.ok(findAll(stepEls(t)[3], t.button('Move step 4 down'))[0].attrs.has('disabled'));
    // 한 번 재생과 되풀이
    await t.press(t.button('Plays once. Click to repeat'), '되풀이');
    assert.deepEqual(lastOps(t), [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]);
    assert.ok(labels(playback(t)).includes('Repeats. Click to play once'));
    assert.match(text(playback(t)), /repeats/);
    // 움직이는 SVG 저장: 재생 순서의 id 를 view 로 보낸다
    await t.press(t.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(t.saved.at(-1)), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
    assert.match(t.els.get('toast')!.textContent, /^Saved 첫 공개 준비\.svg\. It plays by itself/);
    // 지워진 노드를 가리키는 단계는 건너뛴다고 보인다
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'node.remove', input: { node: n2 } }]));
    await t.refresh();
    assert.deepEqual(stepTexts(t), [`1. Unfold ${n2} (skipped: the node is gone)`, '2. Show a fixed area', '3. Wait', `4. Fold ${n2} (skipped: the node is gone)`]);
    await t.press(t.button('Play'), '재생');
    assert.match(t.els.get('playerNote')!.textContent, /2 steps are skipped because their nodes are gone\./);
    t.run('closePlayer()');
    // 지우기는 두 번 눌러 확인한다
    const sentBefore = t.sent.length;
    await t.press(t.button('Remove the playback sequence'), '재생 순서 지우기');
    assert.equal(t.sent.length, sentBefore, '한 번 누르면 묻기만 한다');
    await t.press(t.button('Remove the playback sequence'), '재생 순서 지우기 확인');
    assert.deepEqual(lastOps(t), [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]);
    assert.equal(t.run('selPlay'), null);
  } finally {
    await closeAll(t.w);
  }
});

test('움직이는 SVG 저장 버튼은 호스트가 저장 요청에 view 를 받는다고 밝힐 때만 있고, 보기만 하는 화면에서는 재생만 한다', async () => {
  for (const caps of [{ output: ['svg'] }, { outputView: true }, {}]) {
    const t = await setup({ caps });
    try {
      ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: t.ids.$설치 }] } }]));
      await t.refresh();
      t.run("playOpen = true; selectPlay('sequence', 'sq1')");
      assert.deepEqual(labels(playback(t)).slice(0, 3), ['Playback sequence (sq1) Sequence 1', 'Play', 'Remove the playback sequence'], JSON.stringify(caps));
      assert.equal(findAll(t.stage(), t.button('Save the moving SVG')).length, 0, JSON.stringify(caps));
      t.run("saveSequence('sq1')");
      await settle();
      assert.equal(t.saved.length, 0, '옛 호스트에는 view 를 보내지 않는다');
    } finally {
      await closeAll(t.w);
    }
  }
  const view = await setup({ edit: false, caps: { outputView: true, output: ['svg'] } });
  try {
    ok(await view.w.apply(view.w.human, await view.w.latest(), [{ op: 'sequence.add', input: { steps: [{ do: 'fold', node: view.ids.$설치 }] } }]));
    await view.refresh();
    await settle();
    view.run("playOpen = true; selectPlay('sequence', 'sq1')");
    assert.deepEqual(labels(playback(view)), ['Playback sequence (sq1) Sequence 1', 'Play', 'Save the moving SVG']);
    // 고치는 칸(단계의 길이)은 없다. 저장할 수 있으니 투명 배경 고르기만 있다
    assert.equal(findAll(playback(view), (e) => e.tag === 'input' && e.getAttribute('type') !== 'checkbox').length, 0);
    assert.equal(findAll(playback(view), (e) => e.tag === 'input' && e.getAttribute('type') === 'checkbox').length, 1);
  } finally {
    await closeAll(view.w);
  }
});

const checkboxes = (t: T) => (playback(t) ? findAll(playback(t), (e) => e.tag === 'input' && e.getAttribute('type') === 'checkbox') : []);
/** 화면의 고르기를 사람이 누른 것처럼 바꾼다. 실제 브라우저는 누르면 checked 를 바꾸고 change 를 보낸다 */
const tick = (t: T, on: boolean) => checkboxes(t)[0].handlers.get('change')!({ target: { checked: on } });
const KEY = 'aic.tree.transparentSvg';

test('투명 배경: [Save the moving SVG] 옆에 하나만 있고, 켰을 때만 view 에 transparent: true 를 더하며, 고른 것은 localStorage 에만 남는다(rawdev 2026-11-26)', async () => {
  const caps = { outputView: true, output: ['svg', 'png'] };
  const two = async (t: T) => {
    ok(await t.w.apply(t.w.human, await t.w.latest(), [
      { op: 'sequence.add', input: { steps: [{ do: 'fold', node: t.ids.$설치 }] } },
      { op: 'sequence.add', input: { steps: [{ do: 'fold', node: t.ids.$알림 }] } },
    ]));
    await t.refresh();
    t.run('playOpen = true; render()');
  };
  const store = new FakeStorage();
  const t = await setup({ caps, storage: store });
  try {
    await two(t);
    assert.equal(checkboxes(t).length, 0, '고른 재생 순서가 없으면 없다');
    t.run("selectPlay('sequence', 'sq1')");
    assert.equal(checkboxes(t).length, 1, '고른 재생 순서의 도구에 하나');
    // 저장 버튼 바로 뒤에 있는 작은 글 하나다. 버튼은 늘지 않는다
    const tools = findAll(playback(t), (e) => e.className === 'actions play-tools')[0];
    assert.equal(text(tools.children.at(-2)), 'Save the moving SVG');
    const label = tools.children.at(-1) as FakeEl;
    assert.deepEqual([label.tag, label.className, text(label)], ['label', 'check', 'Transparent background']);
    assert.deepEqual(labels(tools), ['Play', 'Remove the playback sequence', 'Save the moving SVG']);
    assert.equal(checkboxes(t)[0].attrs.has('checked'), false, '처음에는 꺼져 있다(흰 바탕)');
    // 끄면 지금과 똑같은 view 다
    await t.press(t.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(t.saved.at(-1)), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
    // 켜면 transparent: true 를 더하고 이 브라우저에 남긴다. 작업 데이터와 기록에는 보내지 않는다
    const sentBefore = t.sent.length;
    tick(t, true);
    assert.equal(store.getItem(KEY), '1');
    assert.equal(t.sent.length, sentBefore, '조작을 보내지 않는다');
    t.run('render()');
    assert.equal(checkboxes(t)[0].attrs.has('checked'), true, '다시 그려도 켜져 있다');
    await t.press(t.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(t.saved.at(-1)), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1', transparent: true } });
    // 다른 재생 순서를 골라도 같은 고르기다
    t.run("selectPlay('sequence', 'sq2')");
    assert.equal(checkboxes(t).length, 1);
    assert.equal(checkboxes(t)[0].attrs.has('checked'), true);
    await t.press(t.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(t.saved.at(-1)).view, { sequence: 'sq2', transparent: true });
    // 멈춘 그림의 저장은 그대로다
    t.run('saveOpen = true; render()');
    await t.press(t.button('Save as SVG'), 'SVG로 저장');
    assert.deepEqual(plain(t.saved.at(-1)), { base: await t.w.latest(), format: 'svg' });
    assert.equal(t.sent.length, sentBefore);
  } finally {
    await closeAll(t.w);
  }
  // 같은 브라우저에서 다시 열면 켜진 채 시작하고, 끄면 그것도 남는다
  const again = await setup({ caps, storage: store });
  try {
    await two(again);
    again.run("selectPlay('sequence', 'sq1')");
    assert.equal(checkboxes(again)[0].attrs.has('checked'), true, '지난번 고른 것');
    await again.press(again.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(again.saved.at(-1)).view, { sequence: 'sq1', transparent: true });
    tick(again, false);
    assert.equal(store.getItem(KEY), '0');
    await again.press(again.button('Save the moving SVG'), '움직이는 SVG 저장');
    assert.deepEqual(plain(again.saved.at(-1)).view, { sequence: 'sq1' });
  } finally {
    await closeAll(again.w);
  }
  // 실제 호스트처럼 localStorage 를 읽기만 해도 예외가 나면 꺼진 채 시작한다. 켜면 화면이 열려 있는 동안만 고른 대로 저장한다
  for (const storage of ['throws', undefined] as const) {
    const sandboxed = await setup({ caps, storage });
    try {
      await two(sandboxed);
      sandboxed.run("selectPlay('sequence', 'sq1')");
      assert.equal(checkboxes(sandboxed)[0].attrs.has('checked'), false, String(storage));
      tick(sandboxed, true);
      sandboxed.run('render()');
      assert.equal(checkboxes(sandboxed)[0].attrs.has('checked'), true, String(storage));
      await sandboxed.press(sandboxed.button('Save the moving SVG'), '움직이는 SVG 저장');
      assert.deepEqual(plain(sandboxed.saved.at(-1)).view, { sequence: 'sq1', transparent: true }, String(storage));
    } finally {
      await closeAll(sandboxed.w);
    }
  }
  const reopened = await setup({ caps, storage: 'throws' });
  try {
    await two(reopened);
    reopened.run("selectPlay('sequence', 'sq1')");
    assert.equal(checkboxes(reopened)[0].attrs.has('checked'), false, '기억하지 못했으니 다시 꺼진 채다');
  } finally {
    await closeAll(reopened.w);
  }
  // 움직이는 SVG 를 저장하지 못하는 호스트에는 없고, 한국어 화면에서는 한국어다
  const old = await setup({ caps: { output: ['svg'] }, storage: new FakeStorage() });
  try {
    await two(old);
    old.run("selectPlay('sequence', 'sq1')");
    assert.equal(checkboxes(old).length, 0);
  } finally {
    await closeAll(old.w);
  }
  const ko = await setup({ caps: { ...caps, language: 'ko' } });
  try {
    await two(ko);
    ko.run("selectPlay('sequence', 'sq1')");
    assert.equal(text(findAll(playback(ko), (e) => e.className === 'check')[0]), '투명 배경');
  } finally {
    await closeAll(ko.w);
  }
});

test('AI 가 보인 곳(show): 접힌 줄을 펴고 AI 색으로 칠하며 그 줄로 스크롤한다. 확대는 없다. 사람의 고른 것은 그대로이고 다른 곳을 누르면 지운다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    const ids = t.ids as Record<string, string>;
    const isAi = (id: string) => (rowOf(t, id)?.className ?? '').split(' ').includes('ai-show');
    assert.equal(rowOf(t, ids.$서명), undefined, '둘째 단계는 접혀 있다');
    await clickRow(t, ids.$알림);
    await settle();
    t.emit({ event: 'show', id: 't1', targets: [ids.$서명, 'zz'], zoom: true });
    await settle();
    assert.ok(rowOf(t, ids.$서명), '접힌 줄을 폈다');
    assert.ok(isAi(ids.$서명) && !isAi(ids.$알림));
    assert.equal(rowOf(t, ids.$서명).scrolled, 1, '그 줄로 스크롤한다');
    assert.deepEqual(JSON.parse(t.run('JSON.stringify(picked)')), [ids.$알림], '사람의 고른 것은 그대로다');
    assert.ok(rowOf(t, ids.$알림).className.split(' ').includes('picked'));
    assert.deepEqual(t.sent, [], '조작을 보내지 않는다');
    // 다시 그려도 다시 스크롤하지 않는다. 같은 id 는 무시한다
    t.run('render()');
    assert.equal(rowOf(t, ids.$서명).scrolled, 0, '새로 그린 줄이다');
    t.emit({ event: 'show', id: 't1', targets: [ids.$알림] });
    await settle();
    assert.ok(isAi(ids.$서명) && !isAi(ids.$알림));
    // 스티커는 붙은 노드의 줄을 칠한다
    t.emit({ event: 'show', id: 't2', targets: [ids.$st] });
    await settle();
    assert.ok(isAi(ids.$서명));
    assert.equal(rowOf(t, ids.$서명).scrolled, 1);
    // 보인 줄 안을 누르면 그대로, 다른 곳을 누르면 지운다
    const stageClick = (row: unknown) => t.stage().handlers.get('click')!({ target: { closest: () => row } });
    const clears = () => JSON.parse(JSON.stringify(t.posted.filter((p) => p.event === 'show-clear')));
    stageClick(rowOf(t, ids.$서명));
    assert.equal(t.run('aiShow?.id'), 't2');
    assert.deepEqual(clears(), [], '보인 줄을 누를 때는 호스트에 알리지 않는다');
    stageClick(rowOf(t, ids.$알림));
    assert.equal(t.run('aiShow'), null);
    assert.ok(!isAi(ids.$서명));
    assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 't2' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
    // show-clear 는 그 id 일 때만 지운다
    t.emit({ event: 'show', id: 't3', targets: [ids.$설치] });
    t.emit({ event: 'show-clear', id: 't2' });
    assert.equal(t.run('aiShow?.id'), 't3');
    t.emit({ event: 'show-clear', id: 't3' });
    assert.equal(t.run('aiShow'), null);
    assert.equal(clears().length, 1, '호스트가 보낸 show-clear 는 되돌려 보내지 않는다');
    // 아직 읽지 않은 노드는 변경을 읽은 뒤에 칠하고 스크롤한다
    const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'node.add', as: '$새', input: { parent: ids.$서명, title: '인증서' } }])).ids.$새 as string;
    t.emit({ event: 'show', id: 't4', targets: [made] });
    await settle();
    assert.equal(t.run('aiShow.placed'), false);
    await t.refresh();
    assert.equal(t.run('aiShow.placed'), true);
    assert.ok(isAi(made));
    assert.equal(rowOf(t, made).scrolled, 1);
  } finally {
    await closeAll(t.w);
  }
});

test('링크(rawdev 2026-12-11): 링크가 있는 노드에만 표시가 있고, 누르면 다른 화면의 글을 노드 아래에 펴며, 바뀌면 다시 읽고, 링크를 지우면 표시가 없어진다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  try {
    const w = t.w;
    let n = 0;
    const rid = () => `tree-link-${(n += 1)}`;
    const to = async (instance: string) => assert.equal((await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to: instance })).ok, true);
    const added = (await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: story.manifest.id, title: 'Novel' })) as unknown as { ok: boolean; instance: string };
    assert.equal(added.ok, true, JSON.stringify(added));
    const p2 = added.instance;
    await to(p2);
    const s = ok(await w.apply(w.ai, await w.latest(), [
      { op: 'row.add', as: '$a', input: { list: 'scene', lines: ['Younghee arrives at the river'] } },
      { op: 'row.add', as: '$b', input: { list: 'scene', lines: ['Chulsoo leaves'] } },
    ], { instance: p2 })).ids as Record<string, string>;
    await to('p1');
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.add', input: { from: t.ids.$설치, targets: [s.$a, s.$b], label: 'Scenes' } }]));
    await t.refresh();
    const marks = () => findAll(t.stage(), (e) => e.getAttribute('data-link-mark') !== null);
    assert.deepEqual(marks().map((e) => e.getAttribute('data-link-mark')), [t.ids.$설치], '링크가 있는 노드에만 표시');
    assert.match(marks()[0].getAttribute('aria-label')!, /Show the linked records: Scenes: Novel: 2 records/);
    assert.doesNotMatch(text(t.stage()), /Younghee arrives/, '누르기 전에는 글이 없다');
    assert.deepEqual(t.calls.filter((c) => c === 'readLinks').length, 1, '표시를 달려고 한 번 읽는다');

    // 누르면 노드 아래에 링크 칸이 펴지고 화면마다 머리와 글이 보인다
    await t.press((e) => e.getAttribute('data-link-mark') === t.ids.$설치, '링크 표시');
    let all = text(t.stage());
    assert.match(all, /Scenes/);
    assert.match(all, new RegExp(`Novel \\(${story.manifest.id.replace('.', '\\.')}\\): 2 records`));
    assert.match(all, /Younghee arrives at the river/);
    assert.match(all, /Chulsoo leaves/);
    assert.equal(marks()[0].getAttribute('aria-expanded'), 'true');

    // 대상이 바뀌면(revision) 다시 읽을 때 새 글을 보인다
    await to(p2);
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.update', input: { row: s.$a, title: 'River arrival' } }], { instance: p2 }));
    await to('p1');
    await t.refresh();
    assert.match(text(t.stage()), /River arrival/);

    // 칸의 머리를 누르면 그 링크만 접힌다. 표시를 다시 누르면 칸이 모두 닫힌다
    await t.press((e) => e.className === 'aic-links-head', '링크 칸 머리');
    all = text(t.stage());
    assert.match(all, /Scenes/);
    assert.doesNotMatch(all, /Younghee arrives/);
    await t.press((e) => e.getAttribute('data-link-mark') === t.ids.$설치, '링크 표시');
    assert.doesNotMatch(text(t.stage()), /Scenes/);

    // 링크를 지우면 표시가 없어진다
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }]));
    await t.refresh();
    assert.equal(marks().length, 0);
  } finally {
    await closeAll(t.w);
  }
});

test('링크: capabilities 에 links 가 없는 호스트(옛 호스트는 모르는 부름에 답하지 않는다)에는 readLinks 를 묻지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    assert.equal(t.calls.includes('readLinks'), false);
    assert.equal(findAll(t.stage(), (e) => e.getAttribute('data-link-mark') !== null).length, 0);
  } finally {
    await closeAll(t.w);
  }
});
