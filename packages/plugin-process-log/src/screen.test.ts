// 작업 과정 기록 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(트리의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 버튼의 누름은 화면이 단 click 처리기를 그대로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ok, world, type World } from '../../../tests/conformance/helpers.ts';
import { ConceptScreens, describeConceptSelection } from '../../core/src/concept/concept.ts';
import { processLog } from './load.ts';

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
  title = '';
  textContent = '';
  value = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  scrolled = 0;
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

const CODE = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n');

/** edit 가 거짓이면 오른쪽 칸의 보기 탭처럼 읽기만 하는 호스트 연결이다. 메모는 사람이 적어 두어 다른 참여자의 변경 표시가 없다. */
async function setup(opts: { edit?: boolean; caps?: Record<string, unknown>; answers?: Record<string, (p: any) => Promise<unknown>> } = {}) {
  const edit = opts.edit ?? true;
  const sent: string[] = []; // 화면이 보낸 조작(steps)을 JSON 으로 남긴다
  const w = await world('sqlite::memory:', [processLog]);
  const seeded = ok(await w.apply(w.human, w.first, [
    { op: 'log.add', as: '$저장', input: { title: '저장은 SQLite 한 파일로', decided: '작업 데이터는 SQLite 파일 하나에 둔다.', why: '설치할 서버가 없어야 한다.' } },
    { op: 'log.add', as: '$백업', input: { title: '백업 명령', decided: '백업은 파일을 복사해서 한다.', code: CODE } },
    { op: 'log.add', as: '$이름', input: { title: '작업 이름 규칙', decided: '작업 이름은 사람이 정한다.' } },
  ]));
  const log: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  let listener: ((e: unknown) => void) | null = null;
  const parent: Record<string, unknown> = {};
  const tokens = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();
  let requests = 0;
  // 선택 보내기와 고르기는 코어의 실제 ConceptScreens 가 받는다. 부른 것과 답을 남긴다
  const screens = new ConceptScreens(w.engine, w.reads);
  const calls: Array<{ method: string; params: any; result: any }> = [];
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => {
      const read = await w.reads.readConcept(w.human, null, null, { forScreen: true });
      const token = `t${tokens.size + 1}`;
      tokens.set(token, read.base);
      return { ok: true, ...read, renderToken: token };
    },
    capabilities: async () => ({ edit, selection: edit, ...(opts.caps ?? {}) }),
    shareSelection: async (p) => {
      const result = await screens.shareSelection(w.human, null, p);
      calls.push({ method: 'shareSelection', params: p, result });
      return result;
    },
    setPick: async (p) => {
      const result = await screens.setPick(w.human, null, p);
      calls.push({ method: 'setPick', params: p, result });
      return result;
    },
    applyOperation: async (req) => (sent.push(JSON.stringify(req.steps)), w.engine.apply(w.human, { requestId: `ui-${(requests += 1)}`, ...req })),
    ...(opts.answers ?? {}),
  };
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(msg);
      if (msg.event === 'rendered') log.push(typeof msg.token === 'string' && tokens.has(msg.token) ? `rendered ${tokens.get(msg.token)}` : `rendered 모양이 틀림 ${JSON.stringify(msg)}`);
      return;
    }
    const id = msg.id;
    const answer = answers[msg.method as string];
    assert.ok(answer, `화면이 모르는 부름 ${String(msg.method)} 을 보냈다`);
    last = answer(msg.params).then(
      (result) => listener!({ source: parent, data: { aic: 1, id, result } }),
      (err: Error) => listener!({ source: parent, data: { aic: 1, id, error: err.message } }),
    );
  };
  const els = new Map<string, FakeEl>();
  const root = { lang: 'en' };
  const env = vm.createContext({
    parent,
    Node: FakeNode,
    CSS: { escape: (x: string) => x },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    document: {
      documentElement: root,
      activeElement: null,
      addEventListener() {},
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div', id === 'stage' ? log : []));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const stage = () => els.get('stage')!;
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  /** 버튼을 누르고 그 뒤의 저장과 다시 읽기가 끝날 때까지 기다린다. */
  const press = async (pred: (e: FakeEl) => boolean, what: string, within: FakeEl = stage()) => {
    const hit = findAll(within, pred);
    assert.ok(hit.length > 0, `${what} 을 찾지 못함`);
    await hit[0].handlers.get('click')!({ stopPropagation() {} });
    await settle();
  };
  // 글자로 찾고, 아이콘 버튼은 aria-label 로 찾는다
  const button = (label: string) => (e: FakeEl) => e.tag === 'button' && (text(e) === label || e.getAttribute('aria-label') === label);
  const card = (id: string) => findAll(stage(), (e) => e.dataset.log === id)[0];
  const send = (data: Record<string, unknown>) => listener!({ source: parent, data: { aic: 1, ...data } });
  return { w, ids: seeded.ids, root, log, posted, sent, calls, run, stage, press, button, card, settle, send, els, refresh: () => run('refresh()') as Promise<void> };
}
type T = Awaited<ReturnType<typeof setup>>;

const closeAll = async (w: World) => w.storage.close();
const view = (t: T) => t.w.tx((x) => t.w.engine.history.view(x, t.w.human.participant));
const contentOf = async (t: T, id: string) => (await view(t)).get(id)?.content as Record<string, unknown> | undefined;
const listed = (t: T) => findAll(t.stage(), (e) => e.dataset.log !== undefined).map((e) => e.dataset.log);

test('화면은 ready 에 rendered 를 밝히고, 다 그린 뒤에만 표를 돌려준다', async () => {
  const t = await setup();
  try {
    // supports 의 배열은 화면 쪽 것이라 JSON 으로 옮겨 견준다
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

test('메모 목록: 차례, 제목, 정한 것, 까닭, 코드가 보이고 id 는 차례에 마우스를 올려 보며 긴 코드는 6줄까지만 보이다가 펼친다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    assert.deepEqual(listed(t), [t.ids.$저장, t.ids.$백업, t.ids.$이름]);
    const first = text(t.card(t.ids.$저장));
    assert.match(first, /^1\.저장은 SQLite 한 파일로/);
    assert.match(first, /×작업 데이터는 SQLite 파일 하나에 둔다\.Reason설치할 서버가 없어야 한다\./, '정한 것에는 이름을 붙이지 않는다');
    assert.equal(findAll(t.card(t.ids.$저장), (e) => e.getAttribute('title') === `Memo id ${t.ids.$저장}`).length, 1, 'id 는 차례의 title');
    assert.doesNotMatch(text(t.card(t.ids.$이름)), /Reason|Code/, '없는 칸은 그리지 않는다');
    let code = text(t.card(t.ids.$백업));
    assert.match(code, /Code, 15 linesline 1\n/);
    assert.doesNotMatch(code, /line 7/);
    await t.press(t.button('Show all 15 lines of code'), 'Show all lines of code');
    code = text(t.card(t.ids.$백업));
    assert.match(code, /line 15/);
    assert.match(text(t.stage()), /Process memos \(3\)/);
    assert.doesNotMatch(text(t.stage()), /AiAkiv/, '늘 보이는 설명 줄은 두지 않는다(설명서에 있다)');
  } finally {
    await closeAll(t.w);
  }
});

test('+ 메모: 적은 칸으로 log.add 를 보내고, 빈 까닭과 코드는 보내지 않으며, 제목이나 정한 것이 비면 보내지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('+ Memo'), '+ Memo');
    assert.match(text(t.stage()), /New memo/);
    assert.equal(findAll(t.stage(), t.button('+ Memo')).length, 0, '쓰는 동안 [+ Memo] 는 감춘다');
    t.run(`editor.values.title = '  '; editor.values.decided = '정함'`);
    await t.press(t.button('Add'), 'Add');
    assert.equal(t.sent.length, 0, '제목이 비면 보내지 않는다');
    assert.match(String(t.run('toastEl.textContent')), /Write a title and a decision/);
    t.run(`editor.values.title = '배포는 사람이 한다'; editor.values.decided = 'AI 는 배포 명령을 알려 주기만 한다.'; editor.values.why = '   '`);
    await t.press(t.button('Add'), 'Add');
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.add', input: { title: '배포는 사람이 한다', decided: 'AI 는 배포 명령을 알려 주기만 한다.' } }]);
    assert.equal(t.run('editor'), null, '저장하면 칸이 닫힌다');
    const added = listed(t).at(-1)!;
    assert.deepEqual(await contentOf(t, added), { title: '배포는 사람이 한다', decided: 'AI 는 배포 명령을 알려 주기만 한다.', order: 4096 });
    assert.match(text(t.card(added)), /^4\.배포는 사람이 한다/);
  } finally {
    await closeAll(t.w);
  }
});

test('고치기: 바뀐 칸만 log.update 로 보내고 비운 까닭은 null 로 지운다. 바뀐 것이 없으면 보내지 않는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$저장));
    assert.equal(t.run('editor.values.decided'), '작업 데이터는 SQLite 파일 하나에 둔다.');
    assert.equal(t.run('editor.values.code'), '');
    assert.equal(findAll(t.card(t.ids.$저장), (e) => e.tag === 'textarea').length, 3, '정한 것, 까닭, 코드 칸');
    assert.equal(findAll(t.card(t.ids.$저장), (e) => e.tag === 'input' && e.dataset.field === 'title').length, 1);
    t.run(`editor.values.decided = '데이터는 SQLite 파일 하나에 둔다.'; editor.values.why = ''; editor.values.code = 'aic start'`);
    await t.press(t.button('Save'), 'Save');
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.update', input: { log: t.ids.$저장, decided: '데이터는 SQLite 파일 하나에 둔다.', why: null, code: 'aic start' } }]);
    assert.deepEqual(await contentOf(t, t.ids.$저장), { title: '저장은 SQLite 한 파일로', decided: '데이터는 SQLite 파일 하나에 둔다.', code: 'aic start', order: 1024 });
    assert.equal(t.run('editor'), null);
    // 바꾼 것이 없으면 보내지 않고 칸만 닫는다
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$저장));
    const n = t.sent.length;
    await t.press(t.button('Save'), 'Save');
    assert.equal(t.sent.length, n);
    assert.equal(t.run('editor'), null);
    // 취소도 보내지 않는다
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$이름));
    t.run(`editor.values.title = '바꾸다 만 제목'`);
    await t.press(t.button('Cancel'), 'Cancel');
    assert.equal(t.sent.length, n);
    assert.equal((await contentOf(t, t.ids.$이름))!.title, '작업 이름 규칙');
  } finally {
    await closeAll(t.w);
  }
});

test('고치기: 논리가 거절하면 쓰던 글을 그대로 두고 까닭을 보인다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$이름));
    const long = '가'.repeat(201);
    t.run(`editor.values.title = ${JSON.stringify(long)}`);
    await t.press(t.button('Save'), 'Save');
    assert.equal(JSON.parse(t.sent.at(-1)!)[0].op, 'log.update');
    assert.notEqual(t.run('editor'), null, '칸이 열린 채다');
    assert.equal(t.run('editor.values.title'), long);
    assert.equal(t.run('toastEl.hidden'), false);
    assert.match(String(t.run('toastEl.textContent')), /201 characters, over the limit of 200/);
    assert.equal((await contentOf(t, t.ids.$이름))!.title, '작업 이름 규칙');
    // 글자 수가 한도를 넘었다고 칸 옆에 보인다
    const count = findAll(t.card(t.ids.$이름), (e) => e.dataset.count === 'title')[0];
    assert.equal(text(count), '201/200');
    assert.match(count.className, /over/);
  } finally {
    await closeAll(t.w);
  }
});

test('순서 바꾸기와 지우기: ↑ ↓ 는 log.move 를, × 를 두 번 누르면 log.remove 를 보낸다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    assert.equal(findAll(t.card(t.ids.$저장), t.button('↑')).length, 0, '맨 위에는 ↑ 가 없다');
    assert.equal(findAll(t.card(t.ids.$이름), t.button('↓')).length, 0, '맨 아래에는 ↓ 가 없다');
    await t.press(t.button('↓'), '↓', t.card(t.ids.$저장));
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.move', input: { log: t.ids.$저장, after: t.ids.$백업 } }]);
    assert.deepEqual(listed(t), [t.ids.$백업, t.ids.$저장, t.ids.$이름]);
    await t.press(t.button('↑'), '↑', t.card(t.ids.$이름));
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.move', input: { log: t.ids.$이름, after: t.ids.$백업 } }]);
    await t.press(t.button('↑'), '↑', t.card(t.ids.$이름));
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.move', input: { log: t.ids.$이름, after: null } }]);
    assert.deepEqual(listed(t), [t.ids.$이름, t.ids.$백업, t.ids.$저장]);
    // 지우기는 두 번 누른다
    const del = (e: FakeEl) => e.tag === 'button' && e.getAttribute('aria-label') === 'Remove memo';
    const n = t.sent.length;
    await t.press(del, '지우기', t.card(t.ids.$백업));
    assert.equal(t.sent.length, n, '한 번 누르면 묻기만 한다');
    await t.press((e) => del(e) && text(e) === 'Remove?', 'Remove?', t.card(t.ids.$백업));
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.remove', input: { log: t.ids.$백업 } }]);
    assert.equal(await contentOf(t, t.ids.$백업), undefined);
    assert.deepEqual(listed(t), [t.ids.$이름, t.ids.$저장]);
  } finally {
    await closeAll(t.w);
  }
});

test('글 칸의 키: 제목은 Enter 로, 여러 줄 칸은 Ctrl+Enter 로 저장하고 Enter 는 줄 바꿈이다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const key = async (el: FakeEl, k: Record<string, unknown>) => {
      let prevented = false;
      el.handlers.get('keydown')!({ key: 'Enter', isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, target: el, preventDefault() { prevented = true; }, ...k });
      await t.settle();
      return prevented;
    };
    const box = (name: string) => findAll(t.card(t.ids.$이름), (e) => e.dataset.field === name)[0];
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$이름));
    const n = t.sent.length;
    box('decided').value = '첫 줄';
    assert.equal(await key(box('decided'), {}), false, 'Enter 는 막지 않아 줄이 바뀐다');
    assert.equal(t.sent.length, n);
    box('decided').value = '첫 줄\n둘째 줄';
    assert.equal(await key(box('decided'), { ctrlKey: true }), true);
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.update', input: { log: t.ids.$이름, decided: '첫 줄\n둘째 줄' } }]);
    assert.equal(t.run('editor'), null);
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$이름));
    box('title').value = '작업 이름은 사람이';
    assert.equal(await key(box('title'), {}), true);
    assert.deepEqual(JSON.parse(t.sent.at(-1)!), [{ op: 'log.update', input: { log: t.ids.$이름, title: '작업 이름은 사람이' } }]);
    // Esc 는 칸을 닫고 보내지 않는다
    await t.press(t.button('Edit memo'), '고치기', t.card(t.ids.$이름));
    const m = t.sent.length;
    box('why').handlers.get('keydown')!({ key: 'Escape', isComposing: false, preventDefault() {} });
    assert.equal(t.run('editor'), null);
    assert.equal(t.sent.length, m);
  } finally {
    await closeAll(t.w);
  }
});

test('읽기만 하는 보기에서는 메모는 보이고 고치는 도구가 없다', async () => {
  const t = await setup({ edit: false });
  try {
    await t.refresh();
    await t.settle();
    t.run('render()');
    assert.match(text(t.stage()), /저장은 SQLite 한 파일로/);
    for (const label of ['+ Memo', 'Edit memo', '↑', '↓', '×']) assert.equal(findAll(t.stage(), t.button(label)).length, 0, label);
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 바꾸고 아직 확정되지 않은 메모에 표시가 붙고, 결과물 글에서 누른 구간의 메모를 눈에 띄게 한다', async () => {
  const t = await setup();
  try {
    const r = ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'log.add', as: '$새', input: { title: 'AI 가 적은 메모', decided: '정함' } },
      { op: 'log.update', input: { log: t.ids.$이름, decided: 'AI 가 고친 글' } },
    ]));
    await t.refresh();
    assert.match(text(t.card(r.ids.$새)), /New/);
    assert.match(t.card(r.ids.$새).className, /m-add/);
    assert.match(text(t.card(t.ids.$이름)), /Edited/);
    assert.match(text(t.card(t.ids.$이름)), /AI 가 고친 글/);
    const mark = findAll(t.card(r.ids.$새), (e) => text(e) === 'New')[0];
    assert.match(String(mark.getAttribute('title')), /the change is not final yet/, '설명은 표시의 title 에 있다');
    // 고침 표시를 누르면 바뀌기 전 글이 보인다
    await t.press((e) => e.tag === 'button' && text(e) === 'Edited', 'Edited mark', t.card(t.ids.$이름));
    assert.match(text(t.card(t.ids.$이름)), /Before: 작업 이름 규칙: 작업 이름은 사람이 정한다\./);
    // 결과물 글에서 구간을 누르면 호스트가 focus 로 알린다
    t.send({ event: 'focus', targets: [t.ids.$백업] });
    assert.match(t.card(t.ids.$백업).className, /\bfocus\b/);
    assert.doesNotMatch(t.card(t.ids.$저장).className, /\bfocus\b/);
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 보인 곳(show): 그 메모를 AI 색으로 칠하고 맨 위의 것으로 한 번 스크롤한다. 사람의 고른 것과 작업은 그대로이고, 다른 곳을 누르거나 그 id 의 show-clear 가 오면 지운다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await t.settle();
    const ai = (id: string) => /\bai-show\b/.test(t.card(id).className);
    // 사람은 저장 메모를 골라 둔다
    await t.card(t.ids.$저장).handlers.get('click')!({ target: null });
    await t.settle();
    const picks = t.calls.length;

    // 이름, 백업 차례로 보여도 목록 차례로 위에 있는 백업으로 스크롤한다. 모르는 id 는 뺀다
    t.send({ event: 'show', id: 's1', targets: [t.ids.$이름, t.ids.$백업, 'zz'], zoom: true });
    assert.ok(ai(t.ids.$이름) && ai(t.ids.$백업) && !ai(t.ids.$저장));
    assert.equal(t.card(t.ids.$백업).scrolled, 1);
    assert.equal(t.card(t.ids.$이름).scrolled, 0);
    assert.match(t.card(t.ids.$저장).className, /\bpicked\b/, '사람의 고른 것은 그대로다');
    assert.equal(t.calls.length, picks, '고르기를 다시 알리지 않는다');
    assert.deepEqual(t.sent, [], '조작을 보내지 않는다');
    // 다시 그려도 다시 스크롤하지 않는다. 같은 id 는 무시한다
    t.run('render()');
    assert.equal(t.card(t.ids.$백업).scrolled, 0);
    t.send({ event: 'show', id: 's1', targets: [t.ids.$저장] });
    assert.ok(!ai(t.ids.$저장));

    // 보인 메모 안을 누르면 그대로, 다른 메모나 빈 곳을 누르면 지운다
    const stageClick = (el: FakeEl | null) => t.stage().handlers.get('click')!({ target: { closest: (sel: string) => (sel === '[data-log]' ? el : null) } });
    const clears = () => JSON.parse(JSON.stringify(t.posted.filter((p) => p.event === 'show-clear')));
    stageClick(t.card(t.ids.$백업));
    assert.ok(ai(t.ids.$백업));
    assert.deepEqual(clears(), [], '보인 메모를 누를 때는 호스트에 알리지 않는다');
    stageClick(t.card(t.ids.$저장));
    assert.ok(!ai(t.ids.$백업) && !ai(t.ids.$이름));
    assert.deepEqual(clears(), [{ aic: 1, event: 'show-clear', id: 's1' }], '지운 id 를 호스트에 알려 띠도 닫게 한다');
    t.send({ event: 'show', id: 's2', targets: [t.ids.$이름] });
    stageClick(null);
    assert.ok(!ai(t.ids.$이름));
    assert.deepEqual(clears().map((p: { id: string }) => p.id), ['s1', 's2']);
    // show-clear 는 그 id 일 때만 지운다
    t.send({ event: 'show', id: 's3', targets: [t.ids.$이름] });
    t.send({ event: 'show-clear', id: 's2' });
    assert.ok(ai(t.ids.$이름));
    t.send({ event: 'show-clear', id: 's3' });
    assert.ok(!ai(t.ids.$이름));
    assert.equal(clears().length, 2, '호스트가 보낸 show-clear 는 되돌려 보내지 않는다');

    // 아직 읽지 않은 메모는 변경을 읽은 뒤에 칠하고 스크롤한다
    const made = ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'log.add', as: '$새', input: { title: 'AI 가 적은 메모', decided: '정함' } }])).ids.$새 as string;
    t.send({ event: 'show', id: 's4', targets: [made] });
    assert.equal(t.card(made), undefined);
    await t.refresh();
    await t.settle();
    assert.ok(ai(made));
    assert.equal(t.card(made).scrolled, 1);
  } finally {
    await closeAll(t.w);
  }
});

test('메모 고르기: 메모를 누르면 고르고 위쪽 칸이 바로 뜨며, Enter 나 Send 로 고른 메모와 말이 shareSelection 으로 가고 AI 가 읽는다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    await t.refresh();
    await t.settle();
    const quick = t.els.get('quickTalk')!;
    const said = t.els.get('quickSaid')!;
    const count = () => t.els.get('quickCount')!.textContent;
    const click = async (id: string, mods: Record<string, unknown> = {}) => {
      await t.card(id).handlers.get('click')!({ target: null, ...mods });
      await t.settle();
    };
    const of = (method: string) => t.calls.filter((c) => c.method === method);
    assert.equal(quick.hidden, true, '고른 것이 없으면 칸이 없다');

    // 누르면 그 메모 하나를 고르고, Ctrl 을 누른 채면 더한다. 고를 때마다 setPick 으로 알린다
    await click(t.ids.$백업);
    assert.match(t.card(t.ids.$백업).className, /\bpicked\b/);
    assert.equal(t.card(t.ids.$백업).getAttribute('aria-selected'), 'true');
    assert.equal(quick.hidden, false, '고르자마자 칸이 뜬다');
    assert.equal(count(), '1 memo');
    assert.match(String(said.getAttribute('placeholder')), /this memo/);
    await click(t.ids.$저장, { ctrlKey: true });
    assert.equal(count(), '2 memos');
    assert.deepEqual([...of('setPick').at(-1)!.params.records], [t.ids.$백업, t.ids.$저장]);
    assert.equal(of('setPick').at(-1)!.result.ok, true);

    // 한글 조합 중의 Enter 는 보내지 않고, 조합이 끝난 Enter 는 보낸다
    said.value = '이 둘을 하나로 합쳐 줘';
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: true, preventDefault() {} });
    await t.settle();
    assert.equal(of('shareSelection').length, 0);
    await said.handlers.get('keydown')!({ key: 'Enter', isComposing: false, preventDefault() {} });
    await t.settle();
    const [share] = of('shareSelection');
    assert.equal(share.result.ok, true, JSON.stringify(share.result));
    assert.equal(share.params.role, 'change');
    assert.equal(share.params.said, '이 둘을 하나로 합쳐 줘');
    assert.deepEqual([...share.params.records], [t.ids.$백업, t.ids.$저장]);
    assert.deepEqual({ ...share.params.payload.labels }, { [t.ids.$백업]: '백업 명령', [t.ids.$저장]: '저장은 SQLite 한 파일로' });
    assert.equal(said.value, '', '보내면 칸을 비운다');
    assert.equal(quick.hidden, false, '고른 것은 그대로 남는다');

    // AI 가 읽는 글: 코어의 외피와 플러그인의 설명
    const row = await t.w.tx((x) => x.conceptSelection(share.result.selection));
    const d = await t.w.tx((x) => describeConceptSelection(t.w.engine, t.w.reads, x, t.w.ai.participant, row!));
    const read = [...d.lines, d.body ?? ''].join('\n');
    assert.match(read, /이 둘을 하나로 합쳐 줘/);
    assert.match(read, /Selected memos \(2\):/);
    assert.match(read, /number 2 in the list: 백업 명령/);
    assert.deepEqual(d.selection.targets, [t.ids.$백업, t.ids.$저장]);

    // Send 버튼도 같다. 말이 없어도 고른 메모는 간다
    await t.els.get('quickSend')!.handlers.get('click')!({});
    await t.settle();
    assert.equal(of('shareSelection').length, 2);
    assert.equal(of('shareSelection')[1].result.ok, true);

    // 그냥 누르면 하나만 남고, 같은 메모를 다시 누르면 풀린다. 풀면 setPick 에 null 을 보낸다
    await click(t.ids.$백업);
    assert.equal(count(), '1 memo');
    await click(t.ids.$백업);
    assert.equal(quick.hidden, true);
    assert.equal(of('setPick').at(-1)!.params, null);

    // 메모를 고치는 중에는 뜨지 않고, 메모를 눌러도 고르지 않는다
    await click(t.ids.$이름);
    assert.equal(quick.hidden, false);
    await t.press(t.button('Edit memo'), 'Edit memo', t.card(t.ids.$이름));
    assert.equal(quick.hidden, true);
    await click(t.ids.$백업);
    assert.doesNotMatch(t.card(t.ids.$백업).className, /\bpicked\b/);

    // 고른 메모가 지워지면 고른 것에서 빠진다
    t.run('closeEditor()');
    await click(t.ids.$백업, { ctrlKey: true });
    assert.equal(count(), '2 memos');
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'log.remove', input: { log: t.ids.$이름 } }]));
    await t.refresh();
    await t.settle();
    assert.equal(count(), '1 memo');
  } finally {
    await closeAll(t.w);
  }
});

test('선택을 받지 않는 호스트나 읽기만 하는 보기에서는 메모를 눌러도 고르지 않고 칸도 뜨지 않는다', async () => {
  for (const opts of [{ caps: {} }, { edit: false, caps: { conceptSelection: true, conceptPick: true } }]) {
    const t = await setup(opts);
    try {
      await t.refresh();
      await t.settle();
      await t.card(t.ids.$백업).handlers.get('click')!({ target: null });
      await t.settle();
      assert.doesNotMatch(t.card(t.ids.$백업).className, /\bpicked\b/, JSON.stringify(opts));
      assert.equal(t.els.get('quickTalk')!.hidden, true, JSON.stringify(opts));
      assert.equal(t.calls.length, 0, JSON.stringify(opts));
    } finally {
      await closeAll(t.w);
    }
  }
});

test('호스트가 language "ko" 를 주면 화면 글이 한국어로 보이고, 논리가 낸 글은 그대로 둔다. 다른 값이나 없으면 영어다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true, language: 'ko' } });
  try {
    await t.settle();
    await t.refresh();
    await t.settle();
    assert.equal(t.root.lang, 'ko');
    const all = text(t.stage());
    assert.match(all, /과정 메모 3개/);
    assert.match(all, /까닭설치할 서버가 없어야 한다\./);
    assert.match(all, /코드 15줄/);
    assert.equal(findAll(t.stage(), t.button('+ 메모')).length, 1);
    assert.equal(findAll(t.card(t.ids.$저장), (e) => e.getAttribute('title') === `메모 id ${t.ids.$저장}`).length, 1);
    assert.equal(findAll(t.stage(), t.button('메모 고치기')).length, 3, 'aria-label 도 한국어');
    const send = t.els.get('quickSend')!;
    assert.equal(send.textContent, '보내기');
    assert.equal(send.title, '고른 메모와 적은 말을 AI 에게 보냅니다');
    assert.equal(t.els.get('quickSaid')!.getAttribute('aria-label'), '고른 메모에 대해 AI 에게 할 말');

    await t.card(t.ids.$백업).handlers.get('click')!({ target: null });
    await t.settle();
    assert.equal(t.els.get('quickCount')!.textContent, '메모 1개');
    assert.equal(t.els.get('quickSaid')!.getAttribute('placeholder'), '이 메모에 대해 AI 에게 말하기');
    await t.press(t.button('+ 메모'), '+ 메모');
    assert.match(text(t.stage()), /새 메모/);
    assert.equal(findAll(t.stage(), t.button('더하기')).length, 1);
    // AI 가 읽는 선택 설명은 논리가 쓰므로 영어 그대로다
    t.run('closeEditor()');
    assert.equal(t.els.get('quickTalk')!.hidden, false, '고른 메모는 그대로다');
    await send.handlers.get('click')!({});
    await t.settle();
    const share = t.calls.find((c) => c.method === 'shareSelection')!;
    assert.equal(share.result.ok, true, JSON.stringify(share.result));
    const row = await t.w.tx((x) => x.conceptSelection(share.result.selection));
    const d = await t.w.tx((x) => describeConceptSelection(t.w.engine, t.w.reads, x, t.w.ai.participant, row!));
    assert.match([...d.lines, d.body ?? ''].join('\n'), /Selected memos \(1\):/);
  } finally {
    await closeAll(t.w);
  }
  for (const language of ['en', 'ja', undefined]) {
    const e = await setup({ caps: { conceptSelection: true, ...(language ? { language } : {}) } });
    try {
      await e.settle();
      await e.refresh();
      await e.settle();
      assert.equal(e.root.lang, 'en', String(language));
      assert.match(text(e.stage()), /Process memos \(3\)/, String(language));
      assert.equal(e.els.get('quickSend')!.textContent, 'Send', String(language));
    } finally {
      await closeAll(e.w);
    }
  }
});

// ---- AiAkiv 연결 막대(032 44절). 호스트의 세 부름은 가짜 호스트가 답한다. 창은 호스트가 그리므로 여기서는 부른 것과 막대만 본다 ----

/** 가짜 호스트. state 를 바꾸면 다음 externalState 가 그것을 준다. 부른 것을 차례대로 남긴다 */
type FakeHost = {
  state: Record<string, unknown>;
  log: Array<{ method: string; params: unknown }>;
  next: Record<string, unknown>;
  hold: Promise<void> | null; // 있으면 connectExternal 의 답을 이것이 풀릴 때까지 늦춘다
  answers: Record<string, (p: any) => Promise<unknown>>;
};
function fakeExternal(first: Record<string, unknown>): FakeHost {
  const log: FakeHost['log'] = [];
  // 화면의 값은 다른 realm(vm) 의 객체라 JSON 으로 옮겨 남긴다
  const note = (method: string, p: unknown) => log.push({ method, params: JSON.parse(JSON.stringify(p)) });
  const host: FakeHost = {
    state: first,
    log,
    next: {},
    hold: null,
    answers: {
      externalState: async (p: unknown) => (note('externalState', p), { ok: true, ...host.state }),
      connectExternal: async (p: unknown) => {
        note('connectExternal', p);
        if (host.hold) await host.hold;
        return host.next.connectExternal ?? { ok: true, state: host.state };
      },
      chooseExternalOption: async (p: unknown) => (note('chooseExternalOption', p), host.next.chooseExternalOption ?? { ok: true }),
      disconnectExternal: async (p: unknown) => (note('disconnectExternal', p), host.next.disconnectExternal ?? { ok: true, connection: 'aiakiv', storage: 'Default', revoked: true }),
    },
  };
  return host;
}
const NONE = { connection: 'aiakiv', defined: false, instance: null, approval: 'none', described: false, choices: [] };
const extText = (t: T) => text(t.els.get('ext'));
const methods = (h: { log: Array<{ method: string }> }) => h.log.map((x) => x.method);

test('AiAkiv 막대: 연결 전에는 [Connect AiAkiv], 로그인이 필요하면 [Log in], 연결되면 프로젝트와 [Change] 를 보이고, 부름은 클릭에서만 간다', async () => {
  const host = fakeExternal(NONE);
  const t = await setup({ caps: { external: { connect: true } }, answers: host.answers });
  try {
    await t.settle();
    await t.refresh();
    await t.settle();
    assert.deepEqual(methods(host), ['externalState'], '시작할 때는 상태만 읽는다');
    assert.deepEqual(host.log[0].params, { name: 'AiAkiv' });
    assert.equal(t.els.get('ext')!.hidden, false);
    assert.equal(extText(t), 'AiAkivNot connectedConnect AiAkiv');
    assert.doesNotMatch(text(t.stage()), /AiAkiv/, '막대는 메모 목록 밖에 있다');

    // [Connect AiAkiv]: 호스트가 확인 창과 로그인 창을 띄우고, 이 화면은 답을 받은 뒤 상태를 다시 읽는다
    host.state = { ...NONE, defined: true, instance: 'p2', approval: 'needed' };
    await t.press(t.button('Connect AiAkiv'), 'Connect AiAkiv', t.els.get('ext'));
    assert.deepEqual(methods(host), ['externalState', 'connectExternal', 'externalState']);
    assert.deepEqual(host.log[1].params, { name: 'AiAkiv' }, '화면은 이름만 넘기고 주소를 넘기지 않는다');
    assert.equal(extText(t), 'AiAkivLogin neededLog in');

    // 로그인이 끝나면 호스트가 external 알림을 보내고 화면은 상태를 다시 읽는다
    host.state = { ...NONE, defined: true, instance: 'p2', described: true, choices: [{ field: 'project', note: 'Where saves go.', chosen: null, chosenLabel: null }] };
    t.send({ event: 'external' });
    await t.settle();
    assert.equal(methods(host).at(-1), 'externalState');
    assert.equal(extText(t), 'AiAkivMain projectChange3 not sent');

    // [Change]: 호스트의 목록 창에서 사람이 고른다
    host.state = { ...host.state, choices: [{ field: 'project', note: 'Where saves go.', chosen: 'p-3f9a1c', chosenLabel: '<img src=x>AiCommunicator' }] };
    await t.press(t.button('Change'), 'Change', t.els.get('ext'));
    const choose = host.log.find((x) => x.method === 'chooseExternalOption')!;
    assert.deepEqual(choose.params, { name: 'AiAkiv', field: 'project' });
    assert.equal(extText(t), 'AiAkiv<img src=x>AiCommunicatorChange3 not sent', '제조사의 이름은 글자로 넣는다');
    assert.equal(findAll(t.els.get('ext'), (e) => e.tag === 'img').length, 0);

    // 이름 없이 고른 값만 있으면 값을 보인다. 프로젝트 칸이 없는 연결(주소나 키로 고정)은 [Change] 가 없다
    host.state = { ...host.state, choices: [{ field: 'project', note: null, chosen: 'p-77b02e', chosenLabel: null }] };
    t.send({ event: 'external' });
    await t.settle();
    assert.equal(extText(t), 'AiAkivp-77b02eChange3 not sent');
    host.state = { ...host.state, choices: [] };
    t.send({ event: 'external' });
    await t.settle();
    assert.equal(extText(t), 'AiAkivConnected3 not sent');
    assert.equal(host.log.filter((x) => x.method !== 'externalState').length, 2, '클릭 둘에 부름 둘');
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 막대: 사람이 [취소] 하면 알리지 않고, 다른 거절은 호스트의 글을 알리며, 답을 기다리는 동안 버튼을 막는다', async () => {
  const host = fakeExternal(NONE);
  const t = await setup({ caps: { external: { connect: true } }, answers: host.answers });
  try {
    await t.settle();
    host.next.connectExternal = { ok: false, error: 'INVALID_STATE', reason: 'cancelled', summary: 'Cancelled' };
    await t.press(t.button('Connect AiAkiv'), 'Connect AiAkiv', t.els.get('ext'));
    assert.equal(t.els.get('toast')!.textContent, '', '취소는 알리지 않는다');
    host.next.connectExternal = { ok: false, error: 'INVALID_STATE', reason: 'connection_name_taken', summary: 'This computer already has another connection named aiakiv.' };
    await t.press(t.button('Connect AiAkiv'), 'Connect AiAkiv', t.els.get('ext'));
    assert.equal(t.els.get('toast')!.textContent, 'This computer already has another connection named aiakiv.');
    // 답을 기다리는 동안: 버튼은 disabled 이고 다시 눌러도 부르지 않는다
    let release!: () => void;
    host.hold = new Promise<void>((r) => { release = r; });
    host.next.connectExternal = undefined;
    const before = host.log.length;
    void findAll(t.els.get('ext'), t.button('Connect AiAkiv'))[0].handlers.get('click')!({});
    await new Promise((r) => setImmediate(r));
    const busy = findAll(t.els.get('ext'), t.button('Connect AiAkiv'))[0];
    assert.equal(busy.getAttribute('disabled'), '');
    void busy.handlers.get('click')!({});
    await new Promise((r) => setImmediate(r));
    assert.equal(host.log.length - before, 1, '기다리는 동안 다시 부르지 않는다');
    release();
    await t.settle();
    assert.equal(findAll(t.els.get('ext'), t.button('Connect AiAkiv'))[0].getAttribute('disabled'), null);
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 막대: 옛 호스트와 읽기만 하는 보기에서는 짧은 안내만 보이고 아무것도 부르지 않는다. 한국어 글도 있다', async () => {
  const cases: Array<[Parameters<typeof setup>[0], string]> = [
    [{ caps: {} }, 'To save write-ups to AiAkiv, this AIC needs an AiAkiv connection. The manual tells you how.'],
    [{ edit: false, caps: { external: { connect: false, disconnect: false } } }, 'Connect AiAkiv and choose the project on the main Process Log screen.'],
    [{ caps: { language: 'ko' } }, 'AiAkiv 에 기록 글을 저장하려면 이 AIC 에 AiAkiv 연결이 있어야 합니다. 방법은 설명서에 있습니다.'],
  ];
  for (const [opts, want] of cases) {
    // answers 에 없는 부름(externalState 등)을 보내면 가짜 호스트가 시험을 실패시킨다
    const t = await setup(opts);
    try {
      await t.settle();
      assert.equal(t.els.get('ext')!.hidden, false);
      assert.equal(extText(t), want);
      assert.equal(findAll(t.els.get('ext'), (e) => e.tag === 'button').length, 0);
    } finally {
      await closeAll(t.w);
    }
  }
  const host = fakeExternal({ ...NONE, defined: true, instance: 'p2', approval: 'needed' });
  const t = await setup({ caps: { external: { connect: true }, language: 'ko' }, answers: host.answers });
  try {
    await t.settle();
    assert.equal(extText(t), 'AiAkiv로그인이 필요합니다로그인');
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 막대: 이 저장소에 로그인이 있으면 [Log out] 을 보이고, 누르면 이름만 넘기며, 로그아웃 뒤에는 [Log in] 을 보인다(032 46절)', async () => {
  const PROJECT = [{ field: 'project', note: 'Where saves go.', chosen: null, chosenLabel: null }];
  const IN = { ...NONE, defined: true, instance: 'p2', described: true, storage: 'Default', signedIn: true, choices: PROJECT };
  const host = fakeExternal(IN);
  const t = await setup({ caps: { external: { connect: true, disconnect: true } }, answers: host.answers });
  try {
    await t.settle();
    assert.equal(extText(t), 'AiAkivMain projectChangeLog out');
    assert.deepEqual(methods(host), ['externalState'], '시작할 때는 상태만 읽는다');

    // 사람이 호스트의 확인 창에서 [취소] 하면 알리지 않고 그대로다
    host.next.disconnectExternal = { ok: false, error: 'INVALID_STATE', reason: 'cancelled', summary: 'Cancelled' };
    await t.press(t.button('Log out'), 'Log out', t.els.get('ext'));
    assert.equal(t.els.get('toast')!.textContent, '');
    assert.equal(extText(t), 'AiAkivMain projectChangeLog out');

    // [로그아웃]: 코어는 로그인을 지우고 approval 을 none 으로 둔다. 화면은 로그아웃했음을 기억하고 [Log in] 을 보인다
    host.next.disconnectExternal = undefined;
    host.state = { ...IN, signedIn: false };
    await t.press(t.button('Log out'), 'Log out', t.els.get('ext'));
    const out = host.log.filter((x) => x.method === 'disconnectExternal');
    assert.equal(out.length, 2);
    assert.deepEqual(out[1].params, { name: 'AiAkiv' }, '화면은 이름만 넘긴다(instance 는 호스트가 붙인다)');
    assert.equal(extText(t), 'AiAkivLogged outLog in');
    t.send({ event: 'external' });
    await t.settle();
    assert.equal(extText(t), 'AiAkivLogged outLog in', '알림 뒤에도 로그아웃했음을 보인다');

    // [Log in] 은 connectExternal 이고, 다시 로그인하면 [Log out] 이 돌아온다
    host.state = { ...IN, approval: 'needed', signedIn: false };
    await t.press(t.button('Log in'), 'Log in', t.els.get('ext'));
    assert.equal(methods(host).filter((m) => m === 'connectExternal').length, 1);
    assert.equal(extText(t), 'AiAkivLogin neededLog in');
    host.state = IN;
    t.send({ event: 'external' });
    await t.settle();
    assert.equal(extText(t), 'AiAkivMain projectChangeLog out');
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 막대: 로그인이 없거나 로그아웃을 모르는 호스트에서는 [Log out] 이 없다. 한국어 글도 있다', async () => {
  const IN = { ...NONE, defined: true, instance: 'p2', described: true, choices: [] };
  const cases: Array<[Record<string, unknown>, Record<string, unknown>, string]> = [
    [{ connect: true }, { ...IN, signedIn: true }, 'AiAkivConnected'], // 로그아웃 전의 호스트
    [{ connect: true, disconnect: true }, { ...IN, storage: 'Default', signedIn: false }, 'AiAkivConnected'], // API 키 연결이나 아직 로그인 전
    [{ connect: true, disconnect: true }, { ...IN, storage: 'Default', approval: 'needed', signedIn: false }, 'AiAkivLogin neededLog in'],
  ];
  for (const [external, state, want] of cases) {
    const host = fakeExternal(state);
    const t = await setup({ caps: { external }, answers: host.answers });
    try {
      await t.settle();
      assert.equal(extText(t), want);
    } finally {
      await closeAll(t.w);
    }
  }
  const host = fakeExternal({ ...IN, storage: 'Default', signedIn: true });
  const t = await setup({ caps: { external: { connect: true, disconnect: true }, language: 'ko' }, answers: host.answers });
  try {
    await t.settle();
    assert.equal(extText(t), 'AiAkiv연결됨로그아웃');
    const b = findAll(t.els.get('ext'), (e) => e.tag === 'button')[0];
    assert.equal(b.getAttribute('title'), '이 작업이 있는 저장소에서 AiAkiv 로그아웃합니다. 연결과 고른 프로젝트는 그대로 둡니다');
    host.state = { ...host.state, signedIn: false };
    await t.press(t.button('로그아웃'), '로그아웃', t.els.get('ext'));
    assert.equal(extText(t), 'AiAkiv로그아웃됨로그인');
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 표시: 메모마다 저장됨, 안 보냄, 저장 뒤 고침을 보이고 막대에 수를 적으며, [Save unsent memos to AiAkiv] 는 남길 메모를 AI 에게 보낸다(0.1.9)', async () => {
  const IN = { ...NONE, defined: true, instance: 'p2', described: true, storage: 'Default', signedIn: false, choices: [] };
  const host = fakeExternal(IN);
  const t = await setup({ caps: { external: { connect: true, disconnect: true }, conceptSelection: true, conceptPick: true }, answers: host.answers });
  const badges = () => findAll(t.stage(), (e) => /^sent\b/.test(e.className || '')).map((e) => text(e));
  try {
    await t.refresh();
    await t.settle();
    assert.deepEqual(badges(), ['Not sent to AiAkiv', 'Not sent to AiAkiv', 'Not sent to AiAkiv']);
    assert.equal(extText(t), 'AiAkivConnected3 not sentSave unsent memos to AiAkiv');

    // AI 가 보낸 뒤 둘을 적고, 하나를 고친다
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'log.markSent', input: { logs: [t.ids.$저장, t.ids.$백업], representation: 'r-1a2b', at: '20:58' } }]));
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'log.update', input: { log: t.ids.$백업, decided: '백업은 파일을 복사한다.' } }]));
    await t.refresh();
    await t.settle();
    assert.deepEqual(badges(), ['Saved to AiAkiv', 'Edited after saving', 'Not sent to AiAkiv']);
    const saved = findAll(t.card(t.ids.$저장), (e) => e.className === 'sent saved')[0];
    assert.equal(saved.title || saved.getAttribute('title'), 'Saved to AiAkiv (r-1a2b, 20:58). The AI marks this after a send succeeds. The AiAkiv screen of this work has the record');
    assert.equal(extText(t), 'AiAkivConnected1 saved, 1 not sent, 1 edited after savingSave unsent memos to AiAkiv');

    // 버튼은 안 보낸 메모와 저장 뒤 고친 메모를 목록 차례로 AI 에게 보낸다. 보내기는 AI 가 한다
    await t.press(t.button('Save unsent memos to AiAkiv'), 'Save unsent memos to AiAkiv', t.els.get('ext'));
    const share = t.calls.filter((c) => c.method === 'shareSelection').at(-1)!;
    assert.equal(share.result.ok, true, JSON.stringify(share.result));
    assert.equal(share.params.role, 'change');
    assert.equal(share.params.said, 'Save these memos to AiAkiv.');
    assert.deepEqual([...share.params.records], [t.ids.$백업, t.ids.$이름]);
    assert.equal(t.els.get('toast')!.textContent, 'Asked the AI to save 2 memos to AiAkiv');
    assert.equal(host.log.filter((x) => x.method !== 'externalState').length, 0, '버튼은 호스트의 연결 부름을 하지 않는다');

    // 이 작업에 AiAkiv 화면이 없으면 "안 보냄" 은 보이지 않고 저장 표시는 그대로다
    host.state = NONE;
    t.send({ event: 'external' });
    await t.settle();
    assert.deepEqual(badges(), ['Saved to AiAkiv', 'Edited after saving']);
  } finally {
    await closeAll(t.w);
  }
});

test('AiAkiv 표시: 모두 저장했으면 버튼이 없고, 고르기를 보낼 수 없는 호스트에도 없다. 한국어 글도 있다', async () => {
  const IN = { ...NONE, defined: true, instance: 'p2', described: true, storage: 'Default', signedIn: false, choices: [] };
  const host = fakeExternal(IN);
  const t = await setup({ caps: { external: { connect: true, disconnect: true }, conceptSelection: true, language: 'ko' }, answers: host.answers });
  try {
    await t.refresh();
    await t.settle();
    assert.equal(extText(t), 'AiAkiv연결됨안 보냄 3안 보낸 메모 AiAkiv 에 남기기');
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'log.markSent', input: { logs: [t.ids.$저장, t.ids.$백업, t.ids.$이름], representation: 'r-9' } }]));
    await t.refresh();
    await t.settle();
    assert.equal(extText(t), 'AiAkiv연결됨저장 3');
    assert.equal(findAll(t.stage(), (e) => e.className === 'sent saved').map((e) => text(e)).join('|'), 'AiAkiv 저장됨|AiAkiv 저장됨|AiAkiv 저장됨');
  } finally {
    await closeAll(t.w);
  }
  const h2 = fakeExternal(IN);
  const t2 = await setup({ caps: { external: { connect: true, disconnect: true } }, answers: h2.answers });
  try {
    await t2.refresh();
    await t2.settle();
    assert.equal(extText(t2), 'AiAkivConnected3 not sent', '고르기를 보낼 수 없으면 버튼이 없다');
  } finally {
    await closeAll(t2.w);
  }
});
