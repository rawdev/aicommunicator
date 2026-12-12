// 작업 트리 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(tests/e2e/story-rendered.test.ts 와 같은 방식).
// 개념 읽기와 조작은 코어의 실제 Reads 와 Engine 이 답한다. 버튼의 누름은 화면이 단 click 처리기를 그대로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { animatedSvg, sequenceFromRecording } from '@aic/plugin-sdk/sequence';
import { pluginSnapshot, Switches } from '../../core/src/index.ts';
import { ok, runner, story, world, type World } from '../../../tests/conformance/helpers.ts';
import { taskPictureParts } from './picture.js';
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
  /** 화면이 선으로 그린 아이콘을 넣는 곳(ui/index.html 의 iconBtn). 넣은 글을 그대로 쥐어 시험이 읽는다. */
  innerHTML = '';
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
  scrollIntoView() {}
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

/** 화면의 localStorage. Map 이면 그 안에 적고 읽으며, 'throws' 면 출처가 없는 sandbox iframe 처럼 읽기와 쓰기가 모두 던진다. */
function fakeStorage(storage: Map<string, string> | 'throws') {
  if (storage === 'throws') {
    const no = () => { throw new Error('SecurityError: the document is sandboxed and lacks the allow-same-origin flag'); };
    return { getItem: no, setItem: no, removeItem: no };
  }
  return { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, String(v)); }, removeItem: (k: string) => { storage.delete(k); } };
}

/** storage 를 빼면 localStorage 가 아예 없는 환경이다(이름을 읽으면 ReferenceError). story 면 스토리 플러그인도 실어 링크의 대상이 있는 다른 화면을 만든다. */
async function setup(opts: { caps?: Record<string, unknown>; storage?: Map<string, string> | 'throws'; story?: boolean } = {}) {
  const w = await world('sqlite::memory:', opts.story ? [plan, story] : [plan]);
  const seeded = ok(await w.apply(w.ai, w.first, [
    { op: 'task.add', as: '$목표', input: { title: '첫 화면을 공개한다', conditions: '한 주 안에' } },
    { op: 'task.add', as: '$만들기', input: { parent: '$목표', title: '만든다', status: 'doing' } },
    { op: 'task.add', as: '$안', input: { parent: '$만들기', title: '안쪽 일' } },
    { op: 'task.add', as: '$알리기', input: { parent: '$목표', title: '알린다' } },
    { op: 'question.add', as: '$질문', input: { task: '$알리기', text: '어디에 알릴까?', why: '알릴 곳은 사람이 고른다', options: [{ title: '블로그' }, { title: '메일' }], recommend: 0 } },
  ]));
  const log: string[] = [];
  const posted: Array<Record<string, unknown>> = [];
  // 화면이 보낸 조작(steps)과 호스트 호출. 녹화와 재생 순서의 시험이 본다
  const ops: any[][] = [];
  const calls: Array<{ method: string; params: any }> = [];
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
    applyOperation: async (req) => {
      ops.push(JSON.parse(JSON.stringify(req.steps)));
      return w.engine.apply(w.human, { requestId: `ui-${Math.random()}`, ...req });
    },
    // 호스트의 readLinks 와 같다. 주 화면은 p1(작업 트리)이다
    readLinks: async (p) => ({ ok: true, ...(await w.reads.readScreenLinks(w.human, 'p1', typeof p?.record === 'string' ? p.record : null)) }),
    capabilities: async () => ({ edit: true, selection: true, ...(opts.caps ?? {}) }),
  };
  parent.postMessage = (msg: Record<string, unknown>) => {
    if (typeof msg.method !== 'string') {
      posted.push(msg);
      if (msg.event === 'rendered') log.push(typeof msg.token === 'string' && tokens.has(msg.token) ? `rendered ${tokens.get(msg.token)}` : `rendered 모양이 틀림 ${JSON.stringify(msg)}`);
      return;
    }
    calls.push({ method: msg.method as string, params: JSON.parse(JSON.stringify(msg.params ?? null)) });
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
        if (!els.has(id)) els.set(id, new FakeEl('div', id === 'stage' ? log : []));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; } },
    ...(opts.storage === undefined ? {} : { localStorage: fakeStorage(opts.storage) }),
  });
  vm.runInContext(SCRIPT, env);
  const run = (code: string) => vm.runInContext(code, env);
  const stage = () => els.get('stage')!;
  /** 버튼을 누르고 그 뒤의 저장과 다시 읽기가 끝날 때까지 기다린다. */
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  /** root 안에서(빼면 stage) 버튼을 누르고 그 뒤의 저장과 다시 읽기가 끝날 때까지 기다린다. */
  const pressIn = async (root: unknown, pred: (e: FakeEl) => boolean, what: string) => {
    const hit = findAll(root, pred);
    assert.ok(hit.length > 0, `${what} 을 찾지 못함`);
    await hit[0].handlers.get('click')!({ stopPropagation() {} });
    await settle();
  };
  const press = (pred: (e: FakeEl) => boolean, what: string) => pressIn(stage(), pred, what);
  const button = (label: string) => (e: FakeEl) => e.tag === 'button' && text(e) === label;
  /** 시험 쪽 realm 의 값으로 꺼낸다(배열과 객체를 deepEqual 로 견줄 수 있게). */
  const get = (code: string) => JSON.parse(String(vm.runInContext(`JSON.stringify(${code}) ?? 'null'`, env)));
  return { w, ids: seeded.ids, log, posted, answers, ops, calls, run, get, stage, press, pressIn, settle, button, refresh: () => run('refresh()') as Promise<void> };
}

const closeAll = async (w: World) => w.storage.close();

test('작업 트리 화면은 ready 에 rendered 를 밝히고, 다 그린 뒤에만 그 읽기의 표를 돌려준다', async () => {
  const t = await setup();
  try {
    assert.deepEqual(JSON.parse(JSON.stringify(t.posted[0])), { aic: 1, event: 'ready', rendered: true, supports: ['show'] });
    await t.refresh();
    const base = await t.w.latest();
    assert.deepEqual(t.log, ['draw', `rendered ${base}`]);
    t.run('render()');
    assert.deepEqual(t.log, ['draw', `rendered ${base}`, 'draw'], '그리기만 다시 하면 알리지 않는다');
    t.run('composing = true');
    const a = ok(await t.w.apply(t.w.ai, base, [{ op: 'task.add', input: { parent: t.ids.$목표, title: '조합 중에 온 가지' } }]));
    await t.refresh();
    assert.equal(t.log.at(-1), 'draw', '받았지만 그리지 않은 기준은 알리지 않는다');
    t.run('composing = false; render()');
    assert.deepEqual(t.log.slice(-2), ['draw', `rendered ${a.revision}`]);
  } finally {
    await closeAll(t.w);
  }
});

test('처음 그림: 목표, 답을 기다리는 질문, 하는 중인 가지, 질문까지의 경로가 펼쳐지고 조건과 바뀐 기록 칸은 숨어 있다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const all = text(t.stage());
    assert.match(all, /첫 화면을 공개한다/);
    assert.doesNotMatch(all, /Conditions한 주 안에/, '목표의 조건은 접혀 있다');
    assert.doesNotMatch(all, /Change history/, '바뀐 기록 칸은 숨어 있다');
    assert.match(all, /Waiting for answer: 어디에 알릴까\?/);
    assert.match(all, /In progress: 만든다/);
    assert.match(all, /어디에 알릴까\?/);
    assert.match(all, /Why: 알릴 곳은 사람이 고른다/);
    assert.match(all, /AI recommends/);
    // "만든다" 아래의 "안쪽 일" 은 첫 단계가 아니라 접혀 있다
    assert.equal(findAll(t.stage(), (e) => e.dataset.task === t.ids.$안).length, 0);
    const made = findAll(t.stage(), (e) => e.dataset.task === t.ids.$만들기)[0];
    assert.equal(findAll(made, (e) => e.getAttribute('aria-label') === 'Folded part changed').length, 1, '접힌 가지에 다른 참여자의 변경이 있다는 점이 남는다');
    assert.ok(findAll(t.stage(), (e) => e.className.includes('m-add')).length >= 4, 'AI 가 만든 것에 표시가 붙는다');
    // 목표 옆 버튼을 누르면 조건이 보이고, 기록 아이콘을 누르면 바뀐 기록 칸이 열린다
    await t.press((e) => e.getAttribute('aria-label') === 'Show aim and conditions', '조건 보기');
    assert.match(text(t.stage()), /Conditions한 주 안에/);
    await t.press((e) => (e.getAttribute('aria-label') ?? '').includes('change history'), '바뀐 기록 보기');
    assert.match(text(t.stage()), /Change history/);
  } finally {
    await closeAll(t.w);
  }
});

test('화면에서 답하기: 추천 대안을 고르면 트리에 답이 남고 기다림 표시가 사라진다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('Choose this'), '이걸로');
    const q = (await t.w.tx(async (x) => (await t.w.engine.history.view(x, t.w.human.participant)).get(t.ids.$질문)))!.content as { answer: { choice: string } };
    assert.match(q.answer.choice, /^o\d+$/);
    let all = text(t.stage());
    assert.match(all, /어디에 알릴까\?Answer: 블로그/, '답한 질문은 질문과 답 한 줄로 접힌다');
    assert.doesNotMatch(all, /Why: 알릴 곳은/);
    assert.doesNotMatch(all, /Waiting for answer/);
    assert.doesNotMatch(all, /Ask again/);
    await t.press((e) => e.className === 'q-line', '접힌 질문');
    all = text(t.stage());
    assert.doesNotMatch(all, /Waiting branches: 알린다/, '답한 질문의 카드에는 기다리는 가지 줄이 없다');
    assert.match(all, /Why: 알릴 곳은/);
    assert.match(all, /Ask again/);
  } finally {
    await closeAll(t.w);
  }
});

test('AI 가 정해도 됨: 맡긴 질문은 AI 가 정할 차례로 보인다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    await t.press(t.button('AI may decide'), 'AI 가 정해도 됨');
    const all = text(t.stage());
    assert.match(all, /AI to decide: 어디에 알릴까\?/);
    assert.match(all, /Left to AI/);
  } finally {
    await closeAll(t.w);
  }
});

test('접은 가지에도 답을 기다리는 질문의 수가 남고, 펼치면 다시 보인다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    // 알리기 가지의 접기 버튼을 누른다
    const toggles = findAll(t.stage(), (e) => e.className === 'toggle' && e.getAttribute('aria-label') === 'Collapse');
    const node = findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기)[0];
    const mine = toggles.find((b) => node.children.includes(b))!;
    await mine.handlers.get('click')!({});
    let all = text(t.stage());
    assert.match(all, /1 question folded/);
    assert.doesNotMatch(all, /Why: 알릴 곳은/);
    t.run(`expanded.add(${JSON.stringify(t.ids.$알리기)}); render()`);
    all = text(t.stage());
    assert.match(all, /Why: 알릴 곳은/);
  } finally {
    await closeAll(t.w);
  }
});

test('가지 지우기는 두 번 눌러야 하고, 지우면 아래 가지까지 사라진다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const del = (e: FakeEl) => e.tag === 'button' && e.getAttribute('aria-label') === 'Remove branch';
    assert.equal(findAll(t.stage(), del).length, 0, '지우기는 ⋯ 메뉴 안에 있다');
    await t.press((e) => e.getAttribute('aria-label') === '만든다 menu' && e.tag === 'button', '만든다 메뉴');
    await t.press(del, '가지 지우기');
    assert.match(text(t.stage()), /Remove\?/);
    await t.press((e) => del(e) && text(e) === 'Remove?', '지울까요');
    const view = await t.w.tx((x) => t.w.engine.history.view(x, t.w.human.participant));
    assert.equal(view.get(t.ids.$만들기), undefined);
    assert.equal(view.get(t.ids.$안), undefined);
  } finally {
    await closeAll(t.w);
  }
});

test('가지 자신의 결과만 바뀌면 "접힌 곳이 바뀜" 이 아니라 "자세히 보기에 바뀐 것 있음" 점을 단다', async () => {
  const t = await setup();
  try {
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'result.add', input: { task: t.ids.$알리기, text: '공지 초안', check: 'partial' } }]));
    await t.refresh();
    const row = findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기)[0];
    const dot = (n: unknown, label: string) => findAll(n, (e) => e.getAttribute('aria-label') === label).length;
    assert.equal(dot(row, 'Details changed'), 1);
    assert.equal(dot(row, 'Folded part changed'), 0);
    // 자세히를 펼치면 결과가 보이고 표시는 사라진다
    t.run(`details.add(${JSON.stringify(t.ids.$알리기)}); render()`);
    assert.match(text(t.stage()), /Partly/);
    assert.equal(dot(findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기)[0], 'Details changed'), 0);
  } finally {
    await closeAll(t.w);
  }
});

test('바뀐 기록 칸이 닫혀 있어도 AI 의 새 기록이 오면 아이콘에 점이 찍히고, 칸을 열면 사라진다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const history = () => findAll(t.stage(), (e) => e.tag === 'button' && (e.getAttribute('aria-label') ?? '').includes('change history'))[0];
    const dots = () => findAll(history(), (e) => e.className === 'dot').length;
    assert.equal(dots(), 0, '처음 그릴 때 있던 기록은 새것이 아니다');
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'task.add', input: { parent: t.ids.$목표, title: '새로 온 가지' } }]));
    await t.refresh();
    assert.equal(dots(), 1);
    assert.match(history().getAttribute('aria-label') ?? '', /new entries/);
    await t.press((e) => e === history(), '바뀐 기록 보기');
    await t.press((e) => e === history(), '바뀐 기록 숨기기');
    assert.equal(dots(), 0, '칸을 열어 본 기록은 새것이 아니다');
  } finally {
    await closeAll(t.w);
  }
});

test('알림은 숨긴 칸이 아니라 트리 위에 보인 채 시작하고, 숨기면 바뀐 기록 아이콘에 수가 남는다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    t.run(`concept.notices = [{ kind: 'test', message: '점검용 알림' }]; render()`);
    const main = () => findAll(t.stage(), (e) => e.getAttribute('id') === 'main')[0];
    assert.match(text(main()), /NoticesHide점검용 알림/);
    await t.press((e) => e.tag === 'button' && text(e) === 'Hide', '알림 숨기기');
    t.run(`concept.notices = [{ kind: 'test', message: '점검용 알림' }]; render()`);
    assert.doesNotMatch(text(main()), /점검용 알림/);
    const history = findAll(t.stage(), (e) => e.tag === 'button' && (e.getAttribute('aria-label') ?? '').includes('change history'))[0];
    assert.match(history.getAttribute('aria-label') ?? '', /1 hidden notice/);
    assert.equal(text(findAll(history, (e) => e.className === 'count')[0]), '1');
  } finally {
    await closeAll(t.w);
  }
});

test('capabilities 의 edit 가 false 면(커서가 AI 에게 있거나 보조 보기) 쓰는 버튼을 숨기고 읽기만 한다고 적는다', async () => {
  const t = await setup({ caps: { edit: false } });
  try {
    await t.refresh();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    t.run('render()');
    const all = text(t.stage());
    assert.match(all, /Read-only for now/);
    assert.doesNotMatch(all, /Choose this/);
    assert.doesNotMatch(all, /AI may decide/);
    assert.equal(findAll(t.stage(), (e) => e.className === 'grip').length, 0, '끌기 손잡이가 없다');
    assert.equal(findAll(t.stage(), (e) => e.tag === 'select' && e.className === 'status').length, 0, '상태 고르기 칸이 없다');
    assert.match(all, /어디에 알릴까\?/, '내용은 그대로 보인다');
  } finally {
    await closeAll(t.w);
  }
});

test('가지 줄이나 질문 카드의 빈 곳을 누르면 고른 것이 되고 아래 말 칸이 뜨며, 보내면 고른 것과 말이 함께 가고 칸이 비워진다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    const sent: any[] = [];
    const picks: any[] = [];
    t.answers.shareSelection = async (p) => { sent.push(JSON.parse(JSON.stringify(p))); return { ok: true, selection: 'sel1', summary: '' }; };
    t.answers.setPick = async (p) => { picks.push(JSON.parse(JSON.stringify(p))); return { ok: true }; };
    await t.refresh();
    const quick = () => t.run(`document.getElementById('quickTalk').hidden`) as boolean;
    const what = () => t.run(`document.getElementById('quickWhat').textContent`) as string;
    const row = (id: string) => findAll(t.stage(), (e) => e.dataset.task === id && e.className.startsWith('task'))[0];
    const ev = (extra: Record<string, unknown> = {}) => ({ target: { closest: () => null }, stopPropagation() {}, ...extra });
    assert.equal(quick(), true, '고른 것이 없으면 말 칸이 없다');
    row(t.ids.$알리기).handlers.get('click')!(ev());
    assert.equal(quick(), false, '고르면 말 칸이 뜬다');
    assert.match(row(t.ids.$알리기).className, /picked/);
    assert.equal(what(), '알린다');
    // 이름, 버튼, 고르는 칸을 누른 것은 고르지 않는다
    row(t.ids.$만들기).handlers.get('click')!(ev({ target: { closest: () => ({}) } }));
    assert.doesNotMatch(row(t.ids.$만들기).className, /picked/);
    // Ctrl 을 누른 채 질문 카드를 누르면 더해진다
    findAll(t.stage(), (e) => e.dataset.question === t.ids.$질문)[0].handlers.get('click')!(ev({ ctrlKey: true }));
    assert.equal(what(), '2 selected');
    t.run(`document.getElementById('quickSaid').value = '여기 둘을 고쳐 줘'`);
    await t.run('shareSelection()');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].said, '여기 둘을 고쳐 줘');
    assert.equal(sent[0].role, 'change');
    assert.deepEqual(sent[0].records, [t.ids.$알리기, t.ids.$질문]);
    assert.deepEqual([sent[0].payload.format, sent[0].payload.tasks, sent[0].payload.questions], ['aic.plan/selection-1', [t.ids.$알리기], [t.ids.$질문]]);
    assert.equal(sent[0].payload.labels[t.ids.$질문], '어디에 알릴까?');
    assert.equal(t.run(`document.getElementById('quickSaid').value`), '', '보내면 칸이 비워진다');
    assert.deepEqual(picks.at(-1).records, [t.ids.$알리기, t.ids.$질문], '고르기만 한 것도 호스트에 알린다');
    // 그냥 누르면 그것 하나만 고르고, 하나 고른 것을 다시 누르면 풀린다
    row(t.ids.$알리기).handlers.get('click')!(ev());
    assert.equal(what(), '알린다');
    row(t.ids.$알리기).handlers.get('click')!(ev());
    assert.equal(quick(), true, '풀면 말 칸이 사라진다');
    assert.equal(picks.at(-1), null, '푼 것도 알린다');
  } finally {
    await closeAll(t.w);
  }
});

test('고르는 기능이 없는 코어나 읽기만 하는 화면에서는 눌러도 고르지 않고 말 칸이 뜨지 않는다', async () => {
  for (const caps of [{}, { conceptSelection: true, edit: false }]) {
    const t = await setup({ caps });
    try {
      await t.refresh();
      const row = findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기 && e.className.startsWith('task'))[0];
      row.handlers.get('click')?.({ target: { closest: () => null }, stopPropagation() {} });
      assert.equal(t.run(`picked.size`), 0, JSON.stringify(caps));
      assert.equal(t.run(`document.getElementById('quickTalk').hidden`), true, JSON.stringify(caps));
    } finally {
      await closeAll(t.w);
    }
  }
});

test('고른 것이 남은 채 다른 쪽의 변경이 들어오면 그렸다고 알린 뒤에 새 기준으로 고른 것을 알린다(호스트는 그렸다고 들은 기준의 것만 받는다)', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    t.answers.setPick = async (p) => { t.log.push(`pick ${p?.base ?? null}`); return { ok: true }; };
    await t.refresh();
    const row = findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기 && e.className.startsWith('task'))[0];
    row.handlers.get('click')!({ target: { closest: () => null }, stopPropagation() {} });
    const first = t.log.filter((x) => x.startsWith('pick ')).at(-1);
    const before = t.log.length;
    for (const who of [t.w.ai, t.w.human]) {
      ok(await t.w.apply(who, await t.w.latest(), [{ op: 'task.add', input: { parent: t.ids.$목표, title: '새 가지' } }]));
      await t.refresh();
    }
    const tail = t.log.slice(before).filter((x) => x !== 'draw');
    assert.ok(tail.length >= 2, JSON.stringify(t.log));
    // 새 기준마다 rendered 가 먼저이고, 그다음의 고른 것은 바로 앞에서 그렸다고 알린 기준이다
    for (let i = 0; i < tail.length; i += 1) {
      if (!tail[i].startsWith('pick ')) continue;
      assert.ok(i > 0 && tail[i - 1].startsWith('rendered '), JSON.stringify(tail));
      assert.equal(tail[i].slice(5), tail[i - 1].slice(9), JSON.stringify(tail));
    }
    assert.notEqual(tail.filter((x) => x.startsWith('pick ')).at(-1), first, '새 기준으로 다시 알린다');
  } finally {
    await closeAll(t.w);
  }
});

// ---- 녹화와 재생 순서(032 39절) ----

/** 화면이 그리는 데이터(다른 참여자의 아직 합쳐지지 않은 변경까지 얹은 것). 화면의 model() 과 같다. */
const screenBody = async (w: World) => { const r = (await w.reads.readConcept(w.human)) as any; return r.withOthers ?? r.body; };
const humanSnap = (w: World) => w.tx(async (x) => pluginSnapshot(await w.engine.history.view(x, w.human.participant)));
/** 화면이 받은 JSON 으로 그림을 만든다. 화면의 pictureTasksOf 와 같은 방법이다. */
const partsFor = (body: any, size?: { width: number; height: number }) => taskPictureParts(body.tasks.map((x: any) => ({
  id: x.id, parent: x.parent, title: x.title, status: x.status, asks: body.questions.filter((q: any) => q.task === x.id && q.answer === null).length,
})), size);
const union = (boxes: Array<{ x: number; y: number; w: number; h: number }>) => {
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  return { x: x1, y: y1, w: Math.max(...boxes.map((b) => b.x + b.w)) - x1, h: Math.max(...boxes.map((b) => b.y + b.h)) - y1 };
};
const imgSvg = (img: FakeEl) => decodeURIComponent(img.attrs.get('src')!.replace(/^data:image\/svg\+xml;(?:run=\d+;)?charset=utf-8,/, ''));

test('녹화: 켜고 펴고 접고 초점을 맞춘 것을 시각과 함께 적어 recording.add 로 보내고, 끝낸 녹화가 고른 것이 되어 말과 함께 간다', async () => {
  const t = await setup({ caps: { conceptSelection: true, conceptPick: true } });
  try {
    const sent: any[] = [];
    const picks: any[] = [];
    t.answers.shareSelection = async (p) => { sent.push(JSON.parse(JSON.stringify(p))); return { ok: true, selection: 'sel1', summary: '' }; };
    t.answers.setPick = async (p) => { picks.push(JSON.parse(JSON.stringify(p))); return { ok: true }; };
    await t.refresh();
    t.run('var __now = 1000; clock = () => __now');
    const { $목표: goal, $만들기: make, $안: inner, $알리기: tell } = t.ids;
    const recBtn = () => findAll(t.stage(), (e) => e.tag === 'button' && /^(Record what you expand, collapse and focus|Stop recording)$/.test(e.getAttribute('aria-label') ?? ''))[0];
    const focusBtns = () => findAll(t.stage(), (e) => e.className.includes('rec-focus-btn'));
    assert.equal(focusBtns().length, 0, '녹화 전에는 초점 아이콘이 없다');
    assert.equal(recBtn().getAttribute('aria-pressed'), 'false');
    // 흔히 쓰는 녹화 모양: 흰 원 안의 빨간 점, 녹화 중에는 빨간 네모(rawdev 2026-11-26)
    assert.equal(recBtn().getAttribute('data-icon'), 'record');
    assert.match(recBtn().innerHTML, /class="rec-ring"[^>]*\/><circle class="rec-mark"/);
    await t.press((e) => e === recBtn(), '녹화 버튼');
    assert.deepEqual([recBtn().getAttribute('aria-label'), recBtn().getAttribute('aria-pressed'), recBtn().className], ['Stop recording', 'true', 'icon-btn rec-on']);
    assert.match(recBtn().innerHTML, /class="rec-ring"[^>]*\/><rect class="rec-mark"/);
    assert.match(text(t.stage()), /Recording\. Expand and collapse branches/);
    assert.equal(focusBtns().length, 3, '보이는 가지 줄마다 초점 아이콘(목표, 만든다, 알린다. 안쪽 일은 접혀 있다)');
    // 처음에는 "만든다" 만 접혀 있다(아래 가지가 있고 펼치지 않음). 목표는 펼쳐져 있고 "알린다" 는 아래 가지가 없다
    assert.deepEqual(t.get('rec.folded'), [make]);
    const row = (id: string) => findAll(t.stage(), (e) => e.dataset.task === id && e.className.startsWith('task'))[0];
    const toggle = (id: string) => findAll(row(id), (e) => e.className === 'toggle')[0].handlers.get('click')!({});
    t.run('__now = 1800');
    toggle(make);
    t.run('__now = 2500');
    await t.press((e) => e.className.includes('rec-focus-btn') && (e.getAttribute('aria-label') ?? '').includes('만든다'), '만든다의 초점');
    assert.equal(findAll(t.stage(), (e) => e.dataset.node === make)[0].className, 'node rec-focus', '초점을 맞춘 가지의 자리가 보인다');
    t.run('__now = 4000');
    await t.press((e) => e.getAttribute('aria-label') === 'Collapse all', '모두 접기');
    t.run('__now = 4500');
    await t.press((e) => e.getAttribute('aria-label') === 'Expand all', '모두 펼치기');
    // 오른쪽 아래의 작은 그림은 지금 접힌 상태와 마지막으로 적은 보는 곳의 멈춘 그림이다
    const body = await screenBody(t.w);
    const parts = partsFor(body);
    const L = parts.world.layout([]);
    const makeBox = union([L.boxes[make], L.boxes[inner]]);
    const frame = findAll(t.stage(), (e) => e.tag === 'img' && e.attrs.get('alt') === 'Frame being recorded')[0];
    assert.equal(imgSvg(frame), (animatedSvg({ start: { folded: [], view: { box: makeBox } }, steps: [] }, parts.world, parts.draw) as any).svg);
    await t.press((e) => e.className === 'rec-preview-head', '작은 그림 접기');
    assert.equal(findAll(t.stage(), (e) => e.tag === 'img' && e.attrs.get('alt') === 'Frame being recorded').length, 0);
    t.run('__now = 5000');
    await t.press((e) => e.getAttribute('aria-label') === 'Show the whole outline', '전체 보기');
    t.run('__now = 6000');
    await t.press((e) => e === recBtn(), '녹화 끝내기');
    assert.equal(recBtn().getAttribute('aria-label'), 'Record what you expand, collapse and focus');
    assert.equal(focusBtns().length, 0);
    const whole = union([L.boxes[goal], L.boxes[make], L.boxes[inner], L.boxes[tell]]);
    assert.deepEqual(t.ops.at(-1), [{
      op: 'recording.add', as: '$rec',
      input: {
        start: { folded: [make], view: 'all' },
        events: [
          { at: 800, do: 'unfold', node: make },
          { at: 1500, do: 'view', box: makeBox },
          { at: 3000, do: 'fold', node: make },
          { at: 3500, do: 'unfold', node: make },
          { at: 4000, do: 'view', box: whole },
        ],
      },
    }]);
    // 끝낸 녹화가 고른 것이 되고, 위쪽의 말 칸이 그 녹화를 가리킨다
    assert.deepEqual(t.get('pickedPlay'), { kind: 'recording', id: 'rec1' });
    assert.equal(t.run(`document.getElementById('quickTalk').hidden`), false);
    assert.equal(t.run(`document.getElementById('quickWhat').textContent`), 'Recording (rec1) Recording 1');
    assert.match(t.run(`document.getElementById('toast').textContent`), /Saved recording rec1/);
    assert.deepEqual([picks.at(-1).records, picks.at(-1).payload.recordings, picks.at(-1).payload.labels], [['rec1'], ['rec1'], { rec1: 'Recording 1' }]);
    t.run(`document.getElementById('quickSaid').value = '부드럽게 이어지게 다듬어 줘'`);
    await t.run('shareSelection()');
    const share = sent.at(-1);
    assert.deepEqual([share.records, share.payload.tasks, share.payload.questions, share.payload.recordings, share.said], [['rec1'], [], [], ['rec1'], '부드럽게 이어지게 다듬어 줘']);
    // 논리가 그 선택을 AI 가 읽을 글로 옮긴다
    const described = runner.call(plan, 'describeSelection' as 'describe', [await humanSnap(t.w), { selection: share.payload, redrawn: null, current: share.base }] as never) as any;
    assert.match(described.text, /Selected recordings \(1\)/);
    assert.match(described.text, / {2}at 0\.8s unfold \(t2\) 만든다\n {2}at 1\.5s view box [^\n]* \(whole branches inside: \(t2\) 만든다, \(t3\) 안쪽 일\)\n {2}at 3s fold \(t2\) 만든다/);
    assert.deepEqual(described.targets, ['rec1']);
    // 가지를 고르면 녹화는 고른 것에서 빠진다
    row(tell).handlers.get('click')!({ target: { closest: () => null }, stopPropagation() {} });
    assert.equal(t.get('pickedPlay'), null);
    assert.deepEqual(picks.at(-1).records, [tell]);
  } finally {
    await closeAll(t.w);
  }
});

test('녹화: 아무것도 하지 않고 끝내면 보내지 않고, 고칠 수 없는 화면에서는 녹화 버튼이 꺼진다', async () => {
  const t = await setup();
  try {
    await t.refresh();
    const recBtn = () => findAll(t.stage(), (e) => e.tag === 'button' && /^(Record what you expand, collapse and focus|Stop recording)$/.test(e.getAttribute('aria-label') ?? ''))[0];
    await t.press((e) => e === recBtn(), '녹화 버튼');
    const n = t.ops.length;
    await t.press((e) => e === recBtn(), '녹화 끝내기');
    assert.equal(t.ops.length, n);
    assert.match(t.run(`document.getElementById('toast').textContent`), /Nothing was recorded/);
    assert.equal(t.get('rec'), null);
  } finally {
    await closeAll(t.w);
  }
  const view = await setup({ caps: { edit: false } });
  try {
    await view.refresh();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    view.run('render()');
    const b = findAll(view.stage(), (e) => e.tag === 'button' && e.getAttribute('aria-label') === 'Record what you expand, collapse and focus')[0];
    assert.equal(b.getAttribute('disabled'), '');
    view.run('startRecording()');
    assert.equal(view.get('rec'), null);
  } finally {
    await closeAll(view.w);
  }
});

const REC_INPUT = {
  start: { folded: ['t2'], view: 'all' },
  events: [{ at: 500, do: 'unfold', node: 't2' }, { at: 3000, do: 'view', box: { x: 32, y: 50, w: 200, h: 120 } }, { at: 5000, do: 'fold', node: 't2' }],
};

test('재생 칸: 녹화와 재생 순서의 목록, 저장할 파일과 같은 미리보기, 그대로 재생 순서로 만들기, 단계 고치기, 이름 바꾸기, 움직이는 SVG 저장, 지우기', async () => {
  const t = await setup({ caps: { outputView: true, output: ['svg', 'png'], conceptSelection: true, conceptPick: true } });
  try {
    const saves: any[] = [];
    t.answers.setPick = async () => ({ ok: true });
    t.answers.saveOutput = async (p) => {
      saves.push(JSON.parse(JSON.stringify(p)));
      const out = runner.call(plan, 'renderOutput' as 'describe', [await humanSnap(t.w), { format: p.format, revision: p.base, ...(p.view ? { view: p.view } : {}) }] as never) as any;
      return out.ok ? { ok: true, artifact: 'out1', output: 'out1', fileName: out.fileName, content: out.content } : { ok: false, ...out };
    };
    assert.equal(t.ids.$만들기, 't2');
    // 답한 질문은 그림의 "? n" 에 들지 않는다(논리와 화면이 같은 수를 내야 미리보기가 파일과 같다)
    ok(await t.w.apply(t.w.human, await t.w.latest(), [
      { op: 'recording.add', input: REC_INPUT },
      { op: 'question.add', as: '$답함', input: { task: 't2', text: '이미 답한 질문' } },
      { op: 'question.answer', input: { question: '$답함', text: '정했다' } },
    ]));
    await t.refresh();
    const play = () => findAll(t.stage(), (e) => e.getAttribute('id') === 'play')[0];
    assert.equal(play(), undefined, '재생 칸은 닫힌 채 시작한다');
    await t.press((e) => e.getAttribute('aria-label') === 'Playback: recordings and playback sequences', '재생 아이콘');
    assert.match(text(play()), /Recording \(rec1\) Recording 13 actions, 5 s/);
    await t.pressIn(play(), (e) => e.className === 'play-name', '녹화 고르기');
    assert.deepEqual(t.get('pickedPlay'), { kind: 'recording', id: 'rec1' });
    const row = (id: string) => findAll(play(), (e) => e.dataset.play === id)[0];
    const buttons = (n: unknown) => findAll(n, (e) => e.tag === 'button').map((b) => b.getAttribute('aria-label') ?? text(b));
    assert.deepEqual(buttons(row('rec1')), ['Recording (rec1) Recording 1', 'Play', 'Turn into a sequence as is', 'Ask AI to refine', 'Remove recording']);
    // 녹화의 미리보기는 기계적으로 바꾼 재생 순서다
    const body = await screenBody(t.w);
    const player = () => t.run('playerEl') as FakeEl;
    const playerImg = () => findAll(player(), (e) => e.tag === 'img')[0];
    await t.pressIn(row('rec1'), t.button('Play'), '녹화 재생');
    assert.equal(player().hidden, false);
    const fromRec = sequenceFromRecording(REC_INPUT) as any;
    assert.equal(imgSvg(playerImg()), (animatedSvg(fromRec.sequence, partsFor(body).world, partsFor(body).draw) as any).svg);
    assert.match(text(player()), /This is the recording as it is\. The AI can make it smoother\./);
    // 다시 재생하면 주소의 번호가 바뀌어 브라우저가 처음부터 돌린다
    const run = () => Number(/;run=(\d+);/.exec(playerImg().attrs.get('src')!)![1]);
    const first = run();
    await t.pressIn(player(), t.button('Play again'), '다시 재생');
    assert.equal(run(), first + 1);
    await t.pressIn(player(), t.button('Close'), '닫기');
    assert.equal(player().hidden, true);
    // AI 에게 다듬어 달라고 하기: 녹화를 고르고 위쪽 말 칸을 연다
    await t.pressIn(row('rec1'), t.button('Ask AI to refine'), 'AI 에게 다듬어 달라고 하기');
    assert.equal(t.run(`document.getElementById('quickTalk').hidden`), false);
    assert.equal(t.run(`document.getElementById('quickWhat').textContent`), 'Recording (rec1) Recording 1');
    // 그대로 재생 순서로 만든다
    await t.pressIn(row('rec1'), t.button('Turn into a sequence as is'), '그대로 재생 순서로');
    assert.deepEqual(t.ops.at(-1), [{ op: 'sequence.add', as: '$sq', input: { recording: 'rec1' } }]);
    assert.deepEqual(t.get('pickedPlay'), { kind: 'sequence', id: 'sq1' });
    const stepEls = () => findAll(row('sq1'), (e) => e.attrs.has('data-step'));
    const stepTexts = () => stepEls().map((e) => text(findAll(e, (x) => x.className === 'step-text')[0]));
    assert.deepEqual(stepTexts(), ['1. Expand 만든다', '2. Wait', '3. Show a fixed area', '4. Wait', '5. Collapse 만든다']);
    assert.match(text(row('sq1')), /Starts with 1 branch collapsed/);
    assert.deepEqual(buttons(row('sq1')).slice(0, 5), ['Playback sequence (sq1) Sequence 1', 'Play', 'Save animated SVG', 'Rename', 'Remove playback sequence']);
    // 재생 순서의 미리보기는 논리가 저장할 파일과 바이트까지 같다
    await t.pressIn(row('sq1'), t.button('Play'), '재생 순서 재생');
    const file = runner.call(plan, 'renderOutput' as 'describe', [await humanSnap(t.w), { format: 'svg', view: { sequence: 'sq1' } }] as never) as any;
    assert.equal(imgSvg(playerImg()), file.content);
    await t.pressIn(player(), t.button('Close'), '닫기');
    // 길이 고치기
    const seconds = (i: number) => findAll(stepEls()[i], (e) => e.tag === 'input')[0];
    assert.equal(seconds(0).value, '0.6');
    void seconds(0).handlers.get('change')!({ target: { value: '1.5' } });
    await t.settle();
    const last = t.ops.at(-1)![0];
    assert.deepEqual([last.op, last.input.sequence, last.input.steps.length, last.input.steps[0]], ['sequence.update', 'sq1', 5, { do: 'unfold', node: 't2', seconds: 1.5, ease: 'ease-in-out', together: false }]);
    assert.equal(seconds(0).value, '1.5');
    // 차례 바꾸기와 지우기
    await t.pressIn(row('sq1'), (e) => e.getAttribute('aria-label') === 'Move step 2 up', '2번을 위로');
    assert.deepEqual(stepTexts().slice(0, 2), ['1. Wait', '2. Expand 만든다']);
    await t.pressIn(row('sq1'), (e) => e.getAttribute('aria-label') === 'Remove step 1', '1번 지우기');
    assert.deepEqual(stepTexts(), ['1. Expand 만든다', '2. Show a fixed area', '3. Wait', '4. Collapse 만든다']);
    assert.ok(findAll(stepEls()[0], (e) => e.getAttribute('aria-label') === 'Move step 1 up')[0].attrs.has('disabled'));
    // 한 번 재생과 되풀이
    await t.pressIn(row('sq1'), t.button('Plays once. Click to repeat'), '되풀이로');
    assert.deepEqual(t.ops.at(-1), [{ op: 'sequence.update', input: { sequence: 'sq1', loop: true } }]);
    assert.ok(buttons(row('sq1')).includes('Repeats. Click to play once'));
    assert.match(text(row('sq1')), /repeats/);
    // 이름 바꾸기
    await t.pressIn(row('sq1'), t.button('Rename'), '이름 바꾸기');
    const nameBox = findAll(row('sq1'), (e) => e.dataset.field === 'name')[0];
    assert.equal(nameBox.value, 'Sequence 1');
    nameBox.handlers.get('input')!({ target: { value: '만들기를 펼친다' } });
    await t.run('saveEditor()');
    await t.settle();
    assert.deepEqual(t.ops.at(-1), [{ op: 'sequence.update', input: { sequence: 'sq1', name: '만들기를 펼친다' } }]);
    // 움직이는 SVG 저장: 재생 순서의 id 를 view 로 보내고, 파일 이름은 목표의 이름과 재생 순서의 이름이다
    await t.pressIn(row('sq1'), t.button('Save animated SVG'), '움직이는 SVG 저장');
    assert.deepEqual(saves.at(-1), { base: await t.w.latest(), format: 'svg', view: { sequence: 'sq1' } });
    assert.match(t.run(`document.getElementById('toast').textContent`), /^Saved 첫 화면을 공개한다-만들기를 펼친다\.svg\. It plays by itself/);
    // 지워진 가지를 가리키는 단계는 건너뛴다고 보인다
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'task.remove', input: { task: 't2' } }]));
    await t.refresh();
    assert.match(stepTexts()[0], /^1\. Expand t2 \(skipped: the branch is gone\)$/);
    await t.pressIn(row('sq1'), t.button('Play'), '건너뛰는 단계가 있는 재생');
    assert.match(text(player()), /2 steps are skipped because their branches are gone\./);
    await t.pressIn(player(), t.button('Close'), '닫기');
    // 지우기는 두 번 누른다
    await t.pressIn(row('sq1'), (e) => e.getAttribute('aria-label') === 'Remove playback sequence', '지우기');
    await t.pressIn(row('sq1'), (e) => e.getAttribute('aria-label') === 'Remove playback sequence', '지울까요');
    assert.deepEqual(t.ops.at(-1), [{ op: 'sequence.remove', input: { sequence: 'sq1' } }]);
    assert.equal(t.get('pickedPlay'), null);
    assert.equal(row('sq1'), undefined);
  } finally {
    await closeAll(t.w);
  }
});

test('움직이는 SVG 저장은 호스트가 저장 요청에 view 를 받는다고 밝힐 때만 보이고, 읽기만 하는 화면에서는 재생만 한다', async () => {
  const t = await setup({ caps: { output: ['svg', 'png'] } });
  try {
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { name: '처음', steps: [{ do: 'fold', node: 't2' }] } }]));
    await t.refresh();
    t.run("playOpen = true; selectPlay('sequence', 'sq1')");
    const row = findAll(t.stage(), (e) => e.dataset.play === 'sq1')[0];
    assert.equal(findAll(row, t.button('Save animated SVG')).length, 0, 'outputView 가 없으면 숨긴다');
    assert.equal(findAll(row, (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox').length, 0, '투명 배경 칸도 저장 버튼과 함께 숨는다');
    assert.ok(findAll(row, t.button('Play')).length === 1);
  } finally {
    await closeAll(t.w);
  }
  const view = await setup({ caps: { edit: false, outputView: true, output: ['svg'] } });
  try {
    ok(await view.w.apply(view.w.human, await view.w.latest(), [{ op: 'sequence.add', input: { name: '처음', steps: [{ do: 'fold', node: 't2' }] } }]));
    await view.refresh();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    view.run("playOpen = true; selectPlay('sequence', 'sq1')");
    const row = findAll(view.stage(), (e) => e.dataset.play === 'sq1')[0];
    assert.deepEqual(findAll(row, (e) => e.tag === 'button').map((b) => text(b)), ['Playback sequence (sq1) 처음', 'Play', 'Save animated SVG']);
    // 읽기만 하는 화면에도 저장 버튼 옆의 투명 배경 칸은 있다(작업을 바꾸지 않는다). 단계의 길이 칸은 없다
    assert.deepEqual(findAll(row, (e) => e.tag === 'input').map((e) => e.attrs.get('type')), ['checkbox']);
  } finally {
    await closeAll(view.w);
  }
});

test('투명 배경: 저장 버튼 옆의 칸을 켜면 view 에 transparent: true 를 보내고, 꺼 두면 지금처럼 sequence 만 보낸다. 고른 것은 다시 그려도 남고 이 브라우저에만 기억한다', async () => {
  const BG = /<rect class="aicsq-background" [^>]*fill="#ffffff"\/>/;
  /** 재생 순서 하나를 고른 화면을 열고, 저장 요청과 그때 논리가 만든 파일을 모은다. */
  const open = async (storage?: Map<string, string> | 'throws') => {
    const t = await setup({ caps: { outputView: true, output: ['svg'] }, storage });
    const saves: any[] = [];
    const files: string[] = [];
    t.answers.saveOutput = async (p) => {
      saves.push(JSON.parse(JSON.stringify(p)));
      const out = runner.call(plan, 'renderOutput' as 'describe', [await humanSnap(t.w), { format: p.format, revision: p.base, view: p.view }] as never) as any;
      files.push(out.content);
      return out.ok ? { ok: true, artifact: 'out1', output: 'out1', fileName: out.fileName } : { ok: false, ...out };
    };
    ok(await t.w.apply(t.w.human, await t.w.latest(), [{ op: 'sequence.add', input: { name: '처음', steps: [{ do: 'fold', node: 't2' }] } }]));
    await t.refresh();
    t.run("playOpen = true; selectPlay('sequence', 'sq1')");
    const row = () => findAll(t.stage(), (e) => e.dataset.play === 'sq1')[0];
    const box = () => {
      const hit = findAll(row(), (e) => e.tag === 'input' && e.attrs.get('type') === 'checkbox');
      assert.equal(hit.length, 1, '저장 버튼 옆에 칸이 하나 있다');
      return hit[0];
    };
    const tick = async (on: boolean) => { await box().handlers.get('change')!({ target: { checked: on } }); await t.settle(); };
    const save = () => t.pressIn(row(), t.button('Save animated SVG'), '움직이는 SVG 저장');
    return { t, saves, files, row, box, tick, save };
  };

  const mem = new Map<string, string>();
  const a = await open(mem);
  try {
    // 칸은 저장 버튼 바로 뒤에 있고, 처음에는 꺼져 있다
    const actions = findAll(a.row(), (e) => e.className === 'actions')[0];
    const order = actions.children.flat(Infinity).filter((c) => c instanceof FakeEl).map((c: any) => (c.tag === 'label' ? `[${text(c)}]` : text(c)));
    assert.deepEqual(order.slice(1, 3), ['Save animated SVG', '[Transparent background]']);
    assert.equal(a.box().attrs.has('checked'), false);
    await a.save();
    assert.deepEqual(a.saves.at(-1).view, { sequence: 'sq1' }, '꺼 두면 지금과 같은 view 다');
    assert.match(a.files.at(-1)!, BG);
    // 켜면 transparent: true 를 보내고 파일에 바탕이 없다. 작업에는 아무 조작도 보내지 않는다
    const opsBefore = a.t.ops.length;
    await a.tick(true);
    assert.equal(a.t.ops.length, opsBefore, '고르기는 작업 데이터와 기록에 들지 않는다');
    assert.equal(mem.get('aic.plan.transparentBg'), '1');
    await a.save();
    assert.deepEqual(a.saves.at(-1).view, { sequence: 'sq1', transparent: true });
    assert.doesNotMatch(a.files.at(-1)!, BG);
    // 다시 그려도(다시 읽어도) 켠 채다
    await a.t.refresh();
    a.t.run('render()');
    assert.equal(a.box().attrs.has('checked'), true);
    // 끄면 다시 sequence 만 보낸다
    await a.tick(false);
    assert.equal(mem.get('aic.plan.transparentBg'), '0');
    a.t.run('render()');
    assert.equal(a.box().attrs.has('checked'), false);
    await a.save();
    assert.deepEqual(a.saves.at(-1).view, { sequence: 'sq1' });
    await a.tick(true);
  } finally {
    await closeAll(a.t.w);
  }
  // 같은 브라우저에서 화면을 새로 열면 마지막 고르기로 시작한다
  const b = await open(mem);
  try {
    assert.equal(b.box().attrs.has('checked'), true);
    await b.save();
    assert.deepEqual(b.saves.at(-1).view, { sequence: 'sq1', transparent: true });
  } finally {
    await closeAll(b.t.w);
  }
  // localStorage 가 없거나 던지면(출처 없는 sandbox iframe) 꺼진 채 시작하고, 화면을 연 동안은 고른 것이 남는다
  for (const storage of [undefined, 'throws'] as const) {
    const c = await open(storage);
    try {
      assert.equal(c.box().attrs.has('checked'), false, String(storage));
      await c.tick(true);
      c.t.run('render()');
      assert.equal(c.box().attrs.has('checked'), true, String(storage));
      await c.save();
      assert.deepEqual(c.saves.at(-1).view, { sequence: 'sq1', transparent: true }, String(storage));
    } finally {
      await closeAll(c.t.w);
    }
  }
});

/** 그린 화면의 글(글자 마디와 title, aria-label, placeholder)을 모두 모은다. */
function shownTexts(n: unknown, out: string[] = []): string[] {
  if (typeof n === 'string') { if (n.trim()) out.push(n.trim()); return out; }
  if (!(n instanceof FakeEl)) return out;
  for (const k of ['title', 'aria-label', 'placeholder']) { const v = n.attrs.get(k); if (v) out.push(v); }
  for (const c of n.children) shownTexts(c, out);
  return out;
}

test('capabilities 의 language 가 ko 면 화면 글이 한국어로 보이고, 영어로 남은 글이 없다. 다른 값이거나 없으면 영어다', async () => {
  const t = await setup({ caps: { language: 'ko', conceptSelection: true, conceptPick: true } });
  try {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
    await t.refresh();
    assert.equal(t.run('document.documentElement.lang'), 'ko');
    assert.equal(t.run('document.title'), '작업 트리');
    assert.equal(t.run(`document.getElementById('quickSaid').getAttribute('placeholder')`), '고른 것에 대해 AI 에게 말하기');
    assert.equal(t.run(`document.getElementById('quickSend').textContent`), '보내기');
    // 숨긴 칸을 모두 연다: 모든 가지를 펼치고 자세히를 열고, 목표의 조건, 표시 설명, 바뀐 기록 칸, ⋯ 메뉴를 연다
    t.run(`for (const x of model().task.values()) { expanded.add(x.id); details.add(x.id); } goalOpen = true; helpOpen = true; sideOpen = true; menuFor = ${JSON.stringify(t.ids.$알리기)}; render()`);
    const all = text(t.stage());
    for (const word of ['할 일', '답 기다림', '이걸로', 'AI 가 정해도 됨', '먼저 있어야 할 것', '바뀐 기록', '+ 아래에 가지', '× 가지 지우기', '모두 펼치기']) {
      assert.ok(all.includes(word) || shownTexts(t.stage()).includes(word), `한국어 글: ${word}`);
    }
    // 영어 글자만 있고 한국어가 없는 글은 가지 번호(t1)나 기록 번호(h3) 밖에 없어야 한다. 시험 데이터는 한국어다
    const englishIn = (n: unknown) => shownTexts(n).filter((x) => /[A-Za-z]/.test(x) && !/[가-힣]/.test(x) && !/^[a-z]+\d+$/.test(x));
    assert.deepEqual(englishIn(t.stage()), []);
    // 녹화와 재생 칸(032 39절): 재생 순서를 고르고 녹화를 켠 화면, 녹화를 고른 화면, 미리보기
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [
      { op: 'sequence.add', input: { name: '만들기 먼저', start: { folded: [t.ids.$만들기] }, steps: [{ do: 'wait', seconds: 1 }, { do: 'view', target: { node: t.ids.$만들기 } }, { do: 'unfold', node: t.ids.$만들기, together: true }, { do: 'view', target: 'all' }, { do: 'fold', node: 'gone9' }], loop: true } },
      { op: 'recording.add', input: { name: '처음 녹화', start: { folded: [t.ids.$만들기], view: 'all' }, events: [{ at: 500, do: 'unfold', node: t.ids.$만들기 }] } },
    ]));
    await t.refresh();
    t.run(`playOpen = true; pickedPlay = { kind: 'sequence', id: 'sq1' }; startRecording()`);
    const all2 = text(t.stage());
    for (const word of ['재생', '녹화 중입니다', '단계 5개', '되풀이', '펼치기: 만든다', '앞 단계와 함께', '건너뜀', '가지 1개를 접은 채 시작', '녹화하는 화면']) {
      assert.ok(all2.includes(word) || shownTexts(t.stage()).some((x) => x.includes(word)), `한국어 글: ${word}`);
    }
    assert.deepEqual(englishIn(t.stage()), []);
    t.run(`rec = null; pickedPlay = { kind: 'recording', id: 'rec1' }; render(); openPlayer('recording', 'rec1')`);
    assert.match(text(t.stage()), /그대로 재생 순서로 만들기/);
    assert.deepEqual(englishIn(t.stage()), []);
    assert.match(text(t.run('playerEl')), /녹화한 그대로입니다/);
    assert.deepEqual(englishIn(t.run('playerEl')), []);
    t.run(`closePlayer(); pickedPlay = null; render()`);
    // 고르면 말 칸의 이름도 한국어다
    const row = findAll(t.stage(), (e) => e.dataset.task === t.ids.$알리기 && e.className.startsWith('task'))[0];
    row.handlers.get('click')!({ target: { closest: () => null }, stopPropagation() {}, ctrlKey: true });
    findAll(t.stage(), (e) => e.dataset.question === t.ids.$질문)[0].handlers.get('click')!({ target: { closest: () => null }, stopPropagation() {}, ctrlKey: true });
    assert.equal(t.run(`document.getElementById('quickWhat').textContent`), '2개 고름');
  } finally {
    await closeAll(t.w);
  }
  for (const caps of [{ language: 'en' }, { language: 'fr' }, {}]) {
    const e = await setup({ caps });
    try {
      for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
      await e.refresh();
      assert.equal(e.run('LANG'), 'en', JSON.stringify(caps));
      assert.equal(e.run('document.documentElement.lang'), 'en', JSON.stringify(caps));
      assert.match(text(e.stage()), /Waiting for answer/, JSON.stringify(caps));
      assert.doesNotMatch(text(e.stage()), /답 기다림/, JSON.stringify(caps));
    } finally {
      await closeAll(e.w);
    }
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

const linkMarks = (n: unknown) => findAll(n, (e) => e.getAttribute('data-link-mark') !== null);

test('링크(트리와 같다): 링크가 있는 가지에만 표시가 있고, 누르면 다른 화면의 글을 가지 아래에 펴며, 바뀌면 다시 읽고, 링크를 지우면 표시가 없어진다', async () => {
  const t = await setup({ story: true, caps: { links: true } });
  try {
    const { retitle } = await linkScenes(t.w, t.ids.$알리기);
    await t.refresh();
    const marks = () => linkMarks(t.stage());
    assert.deepEqual(marks().map((e) => e.getAttribute('data-link-mark')), [t.ids.$알리기], '링크가 있는 가지에만 표시');
    assert.match(marks()[0].getAttribute('aria-label')!, /Show the linked records: Scenes: Novel: 2 records/);
    assert.match(marks()[0].innerHTML, /^<svg/);
    assert.doesNotMatch(text(t.stage()), /Younghee arrives/, '누르기 전에는 글이 없다');
    const mark = (e: FakeEl) => e.getAttribute('data-link-mark') === t.ids.$알리기;
    await t.press(mark, '링크 표시');
    const li = () => findAll(t.stage(), (e) => e.getAttribute('data-node') === t.ids.$알리기)[0];
    assert.match(text(li()), /Scenes/, '그 가지 아래에 펴진다');
    assert.match(text(li()), /Younghee arrives at the river/);
    assert.match(text(li()), /<b>Chulsoo<\/b> leaves/, '글은 HTML 로 읽지 않고 글 그대로 넣는다');
    assert.equal(findAll(li(), (e) => e.tag === 'b').length, 0);
    assert.equal(marks()[0].getAttribute('aria-expanded'), 'true');

    await retitle('River arrival');
    await t.refresh();
    assert.match(text(li()), /River arrival/, '대상이 바뀌면 새 글을 보인다');

    // 칸의 머리를 누르면 그 링크만 접힌다. 표시를 다시 누르면 칸이 모두 닫힌다
    await t.press((e) => e.className === 'aic-links-head', '링크 칸 머리');
    assert.match(text(li()), /Scenes/);
    assert.doesNotMatch(text(li()), /River arrival/);
    await t.press(mark, '링크 표시');
    assert.doesNotMatch(text(li()), /Scenes/);
    // 읽기만 하는 일이다. 작업을 바꾸거나 가지를 고르지 않는다
    assert.deepEqual(t.ops, []);
    assert.equal(t.run('picked.size'), 0);

    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'core.link.remove', input: { link: 'lnk1' } }]));
    await t.refresh();
    assert.equal(marks().length, 0);
  } finally {
    await closeAll(t.w);
  }
});

test('링크: 읽기만 하는 보기에서도 보이고, 저장하는 그림과 녹화의 그림에는 표시와 글이 들어가지 않는다', async () => {
  const t = await setup({ story: true, caps: { links: true, edit: false, selection: false, language: 'ko' } });
  try {
    await linkScenes(t.w, t.ids.$알리기);
    ok(await t.w.apply(t.w.ai, await t.w.latest(), [{ op: 'recording.add', input: { name: 'r', start: { folded: [] }, events: [{ at: 500, do: 'fold', node: t.ids.$만들기 }] } }]));
    await t.refresh();
    await t.press((e) => e.getAttribute('data-link-mark') === t.ids.$알리기, '링크 표시');
    assert.match(text(t.stage()), /Younghee arrives/);
    assert.match(linkMarks(t.stage())[0].getAttribute('aria-label')!, /링크한 record 감추기: Scenes: Novel: record 2개/);
    t.run(`openPlayer('recording', 'rec1')`);
    const moving = String(t.run('playing.svg'));
    const file = runner.call(plan, 'renderOutput' as 'describe', [await humanSnap(t.w), { format: 'svg' }] as never) as any;
    for (const svg of [moving, String(file.content ?? file.text ?? file.body)]) {
      assert.match(svg, /알린다/);
      assert.doesNotMatch(svg, /link-mark|Scenes|Younghee/);
    }
  } finally {
    await closeAll(t.w);
  }
});

test('링크: capabilities 에 links 가 없는 호스트에는 readLinks 를 묻지 않고 아무것도 보이지 않는다', async () => {
  const t = await setup({ story: true });
  try {
    await linkScenes(t.w, t.ids.$알리기);
    await t.refresh();
    assert.equal(t.calls.filter((c) => c.method === 'readLinks').length, 0);
    assert.equal(linkMarks(t.stage()).length, 0);
  } finally {
    await closeAll(t.w);
  }
});
