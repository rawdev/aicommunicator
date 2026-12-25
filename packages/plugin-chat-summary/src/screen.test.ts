// AI 토론 화면(ui/index.html)의 스크립트를 통째로 돌리고 DOM 과 호스트만 바꿔 끼운다(작업 과정 기록의 screen.test.ts 와 같은 방식).
// 개념 읽기와 조작, 선택은 코어의 실제 Reads, Engine, ConceptScreens 가 답한다. 버튼의 누름은 화면이 단 click 처리기를 그대로 부른다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { world } from '../../../tests/conformance/helpers.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
// @ts-expect-error 형이 없는 확인용 파일이다
import { discuss, joint, long } from '../check/discussion.mjs';
import { chatSummary } from './load.ts';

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

/** 지어낸 토론(check/discussion.mjs)이 있는 작업의 화면. extra 이면 요약 뒤에 글 둘이 더 있다. */
async function setup(t: TestContext, opts: { build?: (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>; edit?: boolean; caps?: Record<string, unknown>; view?: { value: unknown }; refuse?: Record<string, unknown>; empty?: boolean; extra?: boolean; discussion?: Record<string, unknown> } = {}) {
  const edit = opts.edit ?? true;
  const w = await world('sqlite::memory:', [chatSummary]);
  t.after(() => w.storage.close());
  if (opts.build) await opts.build(w);
  else if (!opts.empty) await discuss({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant, human: w.human.participant, extra: opts.extra });
  const screens = new ConceptScreens(w.engine, w.reads);
  // 호스트가 이 브라우저에 두는 보기 상태. 화면을 다시 올려도 남는다
  const view = opts.view ?? { value: null };
  const calls: Array<{ method: string; params: any; result: any }> = [];
  const posted: Array<Record<string, any>> = [];
  const parent: Record<string, unknown> = {};
  let listener: ((e: unknown) => void) | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let n = 0;
  const answers: Record<string, (p: any) => Promise<unknown>> = {
    readConcept: async () => ({ ok: true, ...(await w.reads.readConcept(w.human, null, null, { forScreen: true })), renderToken: `t${(n += 1)}` }),
    capabilities: async () => ({ edit, conceptSelection: edit, conceptPick: edit, ...(opts.caps ?? {}) }),
    shareSelection: (p) => screens.shareSelection(w.human, null, p),
    setPick: (p) => screens.setPick(w.human, null, p),
    readViewState: async () => ({ ok: true, value: JSON.parse(JSON.stringify(view.value)) }),
    saveViewState: async (p) => { view.value = JSON.parse(JSON.stringify(p.value)); return { ok: true, saved: true }; },
    openDiscussion: async () => opts.discussion ?? { ok: true, opened: true },
    applyOperation: async (req) => opts.refuse ?? w.engine.apply({ ...w.human, writer: { kind: 'human', name: 'Person' } }, { requestId: `ui-${(n += 1)}`, ...req }),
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
  const timers: Array<() => void> = [];
  const root = { lang: '', style: {} as Record<string, string> };
  const body = new FakeEl('body');
  const env = vm.createContext({
    parent, Node: FakeNode, CSS: { escape: (x: string) => x }, setTimeout: (fn: () => void, ms?: number) => { if (!ms) timers.push(fn); return 0; }, clearTimeout: () => {}, console, TextEncoder,
    document: {
      documentElement: root, body, activeElement: null, addEventListener: (type: string, fn: (e: unknown) => void) => { onDocument.set(type, fn); },
      getElementById: (id: string) => {
        if (!els.has(id)) els.set(id, new FakeEl('div'));
        return els.get(id);
      },
      createElement: (tag: string) => new FakeEl(tag),
    },
    window: { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listener = fn; }, removeEventListener: () => {} },
  });
  vm.runInContext(SCRIPT, env);
  const stage = els.get('stage')!;
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) {
      await last;
      await new Promise((r) => setImmediate(r));
    }
  };
  const button = (label: string, within: FakeEl = stage) => findAll(within, (e) => e.tag === 'button' && text(e) === label)[0];
  const press = async (label: string, within?: FakeEl) => {
    const b = button(label, within);
    assert.ok(b, `[${label}] 이 없다`);
    await b.handlers.get('click')!({});
    await settle();
  };
  const box = (id: string) => findAll(stage, (e) => e.dataset.target === id)[0];
  /** 화면의 칸을 누른다. 실제 브라우저의 closest 처럼 그 칸이 답한다. */
  const click = async (id: string, keys: Record<string, boolean> = {}) => {
    stage.handlers.get('click')!({ target: { closest: (sel: string) => (sel === '[data-target]' ? box(id) : null) }, ...keys });
    await settle();
  };
  const send = (data: Record<string, unknown>) => listener!({ source: parent, data: { aic: 1, ...data } });
  await vm.runInContext('refresh()', env);
  await settle();
  /** 문서에 일어난 일(pointerdown 따위). 바로 뒤로 미룬 일은 flush 로 돌린다. */
  const happen = (type: string) => onDocument.get(type)!({});
  const flush = () => { for (const fn of timers.splice(0)) fn(); };
  /** 주제의 의견 칸. */
  const field = (id = 'tp1') => findAll(stage, (e) => e.tag === 'textarea' && e.dataset.field === id)[0];
  const type = (value: string, id = 'tp1') => field(id).handlers.get('input')!({ target: Object.assign(field(id), { value }) });
  /** 글쇠 하나. */
  const key = (name: string) => onDocument.get('keydown')!({ key: name, preventDefault() {}, target: null });
  return { w, body, key, view, field, type, happen, flush, calls, posted, stage, els, root, press, button, box, click, send, settle, of: (m: string) => calls.filter((c) => c.method === m), toast: () => els.get('toast')!.textContent };
}

test('위에는 요약과 의견 칸이 보이고 원문은 접혀 있다. 다 그리면 표를 돌려준다', async (t) => {
  const s = await setup(t);
  assert.deepEqual(JSON.parse(JSON.stringify(s.posted)), [{ aic: 1, event: 'ready', rendered: true, supports: ['show'] }, { aic: 1, event: 'rendered', token: 't1' }].map((x) => (x.token ? { ...x, token: s.posted[1].token } : x)));
  const all = text(s.stage);
  const order = ['Should we build', 'No app this year. Make the mobile', 'Decided', 'Still open', 'What each one thinks', 'Review', 'Summary by Claude Code (AI)', 'Send', 'Original texts (9)'].map((x) => all.indexOf(x));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `${order.join(' ')}\n${all}`);
  assert.equal(s.field().getAttribute('placeholder'), 'Add your opinion');
  assert.equal(s.field().getAttribute('rows'), 1);
  assert.doesNotMatch(all, /I do not agree yet|There is no budget for|after the summary|not in the summary/);
  await s.press('Original texts (9)');
  assert.match(text(s.stage), /Newest first[^]*Closed\. Everyone who answered agreed to the text this AI wrote before this one[^]*Agrees with the AI that leads the discussion[^]*Person, [^(]*There is no budget for[^]*Review \(AI, Codex\)[^]*I do not agree yet/);
  await s.press('Original texts (9)');
  assert.doesNotMatch(text(s.stage), /I do not agree yet/);
});

test('요약 뒤에 글이 더 있으면 그 수를 말하고, 빈 화면은 할 말을 알려 준다', async (t) => {
  const s = await setup(t, { extra: true });
  assert.match(text(s.stage), /2 texts after the summary/);
  const none = await setup(t, { empty: true });
  assert.match(text(none.stage), /Nothing here yet\. Ask the AI to summarize a conversation/);
  assert.equal(none.button('Save'), undefined);
});

test('의견 남기기: topic.say 하나가 가고 사람의 글로 보인다. 닫힌 토론 뒤의 글이면 그렇게 적는다. 빈 글과 긴 글은 보내지 않는다', async (t) => {
  const s = await setup(t);
  await s.press('Send');
  assert.equal(s.toast(), 'Write your opinion first');
  s.type('가'.repeat(4001));
  await s.press('Send');
  assert.match(s.toast(), /too long\. Up to 4000/);
  assert.equal(s.of('applyOperation').length, 0);
  s.type('  Try it in one shop\nfirst  ');
  assert.equal(s.field().style.height, '42px', '쓴 만큼 늘어난다');
  await s.press('Send');
  assert.deepEqual(JSON.parse(JSON.stringify(s.of('applyOperation')[0].params.steps)), [{ op: 'topic.say', input: { topic: 'tp1', text: 'Try it in one shop\nfirst' } }]);
  assert.equal(s.toast(), 'Opinion saved. If a discussion is running, the AIs read it at their next turn. If not, tell the AI in its chat to read it');
  assert.match(text(s.stage), /Opinions not in the summary yetPerson, [^(]*\. Written after the discussion was closedTry it in one shop/);
  assert.equal(s.field().value, '');
  // 원문을 펴도 같은 글이 두 번 나오지 않는다
  await s.press('Original texts (10)');
  assert.equal(text(s.stage).split('Try it in one shop').length, 2);
  // Ctrl+Enter 로도 보낸다. Enter 는 줄바꿈이다
  s.type('Second');
  s.field().handlers.get('keydown')!({ key: 'Enter', preventDefault() {} });
  await s.settle();
  assert.equal(s.of('applyOperation').length, 1);
  s.field().handlers.get('keydown')!({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  await s.settle();
  assert.equal(s.of('applyOperation').length, 2);
});

test('고르기: 누르면 고르고 Ctrl+클릭으로 더하며, 고른 것과 말이 AI 에게 간다. 고르기만 해도 알린다', async (t) => {
  const s = await setup(t);
  await s.press('Original texts (9)');
  assert.equal(s.els.get('quickTalk')!.hidden, true);
  await s.click('tp1');
  await s.click('sy2', { ctrlKey: true });
  assert.equal(s.els.get('quickTalk')!.hidden, false);
  assert.equal(s.els.get('quickCount')!.textContent, '2 selected');
  assert.deepEqual(JSON.parse(JSON.stringify(s.of('setPick').at(-1)!.params.records)), ['tp1', 'sy2']);
  s.els.get('quickSaid')!.value = 'Explain this';
  s.els.get('quickSend')!.handlers.get('click')!({});
  await s.settle();
  const sent = s.of('shareSelection')[0];
  assert.equal(sent.result.ok, true, JSON.stringify(sent.result));
  assert.equal(sent.params.said, 'Explain this');
  assert.match(sent.params.payload.labels.sy2, /^Review \(AI, Codex\): I do not agree yet/);
  await s.click('sy2');
  assert.equal(s.els.get('quickCount')!.textContent, '1 selected');
  await s.click('sy2');
  assert.equal(s.els.get('quickTalk')!.hidden, true);
});

test('[저장]: 두 가지 모두 AI 에게 부탁하는 말이 된다. Process Log 는 고른 주제만', async (t) => {
  const s = await setup(t);
  assert.equal(s.button('Save as an HTML file'), undefined);
  await s.press('Save');
  await s.press('Save as an HTML file');
  assert.equal(s.button('Save as an HTML file'), undefined, '보내면 닫힌다');
  await s.click('tp1');
  await s.press('Save');
  await s.press('Save to a Process Log');
  assert.deepEqual(s.of('shareSelection').map((c) => [c.result.ok, c.params.said, [...c.params.records]]), [
    [true, 'Save this AI Discussion screen as an HTML file.', ['tp1']],
    [true, 'Save these topics to a Process Log in this work.', ['tp1']],
  ]);
  assert.equal(s.of('applyOperation').length, 0);
});

test('읽기만 하는 보기와 선택을 받지 않는 호스트에서는 저장과 고르기가 없고, 보기에는 의견 칸도 없다', async (t) => {
  for (const opts of [{ edit: false }, { caps: { conceptSelection: false } }]) {
    const s = await setup(t, opts);
    assert.equal(s.button('Save'), undefined);
    await s.click('tp1');
    assert.equal(s.els.get('quickTalk')!.hidden, true);
    assert.equal(s.field() === undefined, opts.edit === false);
    assert.match(text(s.stage), /No app this year/);
  }
});

test('AI 가 보인 곳(show): 접힌 글이면 펴고 칠하며 한 번 스크롤한다. show-clear 가 오면 지운다', async (t) => {
  const s = await setup(t);
  assert.equal(s.box('sy4'), undefined);
  s.send({ event: 'show', id: 's1', targets: ['sy4'] });
  assert.match(s.box('sy4').className, /ai-show/);
  assert.equal(s.box('sy4').scrolled, 1);
  // 사람이 다시 접을 수 있다
  await s.press('Original texts (9)');
  assert.equal(s.box('sy4'), undefined);
  await s.press('Original texts (9)');
  s.send({ event: 'show-clear', id: 's1' });
  assert.doesNotMatch(s.box('sy4').className, /ai-show/);
  s.send({ event: 'focus', targets: ['sm1'] });
  assert.match(s.box('tp1').className, /focus/, '요약은 주제로 본다');
});

test('글이 많은 토론: 새 글 30개부터 보이고 버튼으로 더 펴며, 새 글이 와도 펴 둔 글은 남는다. AI 가 앞의 글을 보이면 거기까지 편다', async (t) => {
  const s = await setup(t, { build: (w) => long({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant, texts: 100 }) });
  const ids = () => findAll(s.stage, (e) => /^sy/.test(e.dataset.target ?? '')).map((e) => e.dataset.target);
  await s.press('Original texts (100)');
  assert.deepEqual([ids().length, ids()[0], ids().at(-1)], [30, 'sy100', 'sy71']);
  await s.press('Show 50 earlier texts');
  assert.deepEqual([ids().length, ids().at(-1)], [80, 'sy21']);
  await long({ engine: s.w.engine, storage: s.w.storage, documentId: s.w.documentId, ai: s.w.ai.participant, texts: 5, topic: 'tp1', from: 101 });
  s.send({ event: 'change', rev: null });
  await s.settle();
  assert.deepEqual([ids().length, ids()[0], ids().at(-1)], [85, 'sy105', 'sy21']);
  await s.press('Show 20 earlier texts');
  assert.deepEqual([ids().length, s.button('Show 20 earlier texts')], [105, undefined]);
  // 접으면 처음으로 돌아가고, AI 가 보인 앞의 글까지 편다
  await s.press('Original texts (105)');
  await s.press('Original texts (105)');
  assert.equal(ids().length, 30);
  s.send({ event: 'show', id: 's1', targets: ['sy10'] });
  assert.equal(ids().at(-1), 'sy10');
  assert.match(s.box('sy10').className, /ai-show/);
});

test('language 가 ko 이면 화면 글이 한국어이고 AI 의 글은 그대로다. 글은 글자로만 넣는다', async (t) => {
  const s = await setup(t, { caps: { language: 'ko' } });
  assert.equal(s.root.lang, 'ko');
  assert.match(text(s.stage), /정한 것[^]*보내기[^]*원문 9개/);
  assert.equal(s.field().getAttribute('placeholder'), '의견 남기기');
  const code = SCRIPT.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|srcdoc/);
});

test('함께 작업: AIC 가 적은 사실이 글 아래에 따로 작게 보이고, 확인한 뒤에 바뀌었으면 그렇다고 적는다. 토론에는 없다', async (t) => {
  const lines = (s: Awaited<ReturnType<typeof setup>>) => findAll(s.stage, (e) => e.className === 'made').map(text);
  const open = async (caps?: Record<string, unknown>) => {
    const s = await setup(t, { caps, build: (w) => joint({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant }) });
    await s.press(caps ? '원문 7개' : 'Original texts (7)');
    return s;
  };
  const s = await open();
  const long = `src/${'아주-긴-폴더-이름/'.repeat(12)}index.ts`;
  assert.deepEqual(lines(s), [
    'Checked change 3: no problems', 'npm test: exit code 0, as the AI reported it',
    'Change 3: src/signup/form.ts', 'npm test: exit code 0, as the AI reported it',
    'Change 2, made by the person: screen "화면 그림"',
    'Checked change 1: problems found. It changed again after this', 'npm test: exit code 1, as the AI reported it',
    `Change 1: src/signup/form.ts, src/signup/form.test.ts, ${long}, screen "화면 그림" and 4 more`, 'npm test: exit code 1, as the AI reported it',
  ]);
  // AI 의 글에 적은 같은 줄은 글 안에 남고 사실의 칸이 되지 않는다
  assert.match(text(findAll(s.box('sy2'), (e) => e.className === 'text')[0]), /Recorded by AIC: check of change 1: ok$/);
  const ko = lines(await open({ language: 'ko' }));
  assert.deepEqual([ko[0], ko[1], ko[2], ko[4], ko[5]], ['변경 3 확인: 문제 없음', 'npm test: 종료 코드 0. AI 가 적은 값입니다', '변경 3: src/signup/form.ts', '변경 2(사람이 고침): 화면 "화면 그림"', '변경 1 확인: 문제 있음. 그 뒤에 다시 바뀌었습니다']);
  assert.match(ko[7], /외 4개$/);
  // 같은 주제의 다음 작업은 1부터 다시 고친다. 빠진 AI 의 변경은 글이 없고 뒤의 확인이 더 큰 번호를 본다
  const passed = 'Checked change 3: no problems';
  for (const [next, says] of [
    [[{ change: 1 }], [`${passed}. It changed again after this`]],
    [[{ check: 'problems', of: 4 }], [`${passed}. It changed again after this`]],
    [[{ check: 'ok', of: 3 }], [passed, passed]],
    [[{ change: 4, check: 'ok', of: 3 }, { check: 'ok', of: 3 }], Array(3).fill(`${passed}. It changed again after this`)],
  ] as Array<[Array<Record<string, unknown>>, string[]]>) {
    const more = await setup(t, { build: (w) => joint({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant, next }) });
    await more.press(`Original texts (${7 + next.length})`);
    assert.deepEqual(lines(more).filter((x) => x.startsWith(passed)), says);
  }
  // 앞 작업이 끝맺는 글 없이 멈췄으면 다음 작업의 첫 글(사실 없음) 앞의 변경은 견주지 않고, 함께 확인하는 사이에 바뀐 것은 견준다
  const present = 'Checked the present state: no problems';
  for (const [next, says] of [
    [[{ change: 4 }, {}, { check: 'ok', of: 0 }], [present]],
    [[{ change: 1, check: 'ok', of: 0 }, { check: 'ok', of: 0 }], Array(2).fill(`${present}. It changed again after this`)],
  ] as Array<[Array<Record<string, unknown>>, string[]]>) {
    const more = await setup(t, { build: (w) => joint({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant, next }) });
    await more.press(`Original texts (${7 + next.length})`);
    assert.deepEqual(lines(more).filter((x) => x.startsWith(present)), says);
  }
  // 바뀐 것이 없을 때의 확인. 끝맺은 앞 작업의 변경 3 은 견주지 않는다
  for (const [language, says] of [['en', ['The present state could not be checked', 'Checked the present state: problems found', 'Checked the present state: no problems']], ['ko', ['지금 상태: 확인하지 못함', '지금 상태 확인: 문제 있음', '지금 상태 확인: 문제 없음']]] as const) {
    const now = await setup(t, { caps: { language }, build: (w) => joint({ engine: w.engine, storage: w.storage, documentId: w.documentId, ai: w.ai.participant, next: [{ check: 'ok', of: 0 }, { check: 'problems', of: 0 }, { check: 'not_checked', of: 0 }] }) });
    await now.press(language === 'en' ? 'Original texts (10)' : '원문 10개');
    assert.deepEqual(lines(now).slice(0, 3), says);
  }
  const plainOne = await setup(t);
  await plainOne.press('Original texts (9)');
  assert.deepEqual(lines(plainOne), []);
});

// ---- 토론 준비하기 ----

const DISCUSS = { discussion: true, viewState: true };
const topicBox = (s: Awaited<ReturnType<typeof setup>>) => findAll(s.stage, (e) => e.dataset.field === 'discuss')[0];
const typeTopic = (s: Awaited<ReturnType<typeof setup>>, value: string) => topicBox(s).handlers.get('input')!({ target: Object.assign(topicBox(s), { value }) });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

test('토론 준비하기: 빈 화면의 첫 칸이고, 적은 주제만 호스트에 넘기며 작업은 바꾸지 않는다. 할 수 없는 호스트에서는 없다', async (t) => {
  const s = await setup(t, { empty: true, caps: DISCUSS });
  assert.match(text(s.stage), /^Discuss with several AI chatsSet up the discussionAIC shows the AI chats[^]*Nothing here yet\. Ask the AI to summarize/);
  assert.equal(s.button('Cancel'), undefined);
  typeTopic(s, '  Mobile app?  ');
  await s.press('Set up the discussion');
  assert.deepEqual(plain(s.of('openDiscussion').map((c) => c.params)), [{ topic: 'Mobile app?' }]);
  assert.equal(topicBox(s).value, '  Mobile app?  ', '창을 닫고 돌아와도 적은 글이 있다');
  assert.equal(s.of('applyOperation').length, 0);
  // 주제를 비워 두면 AIC 의 창에서 적는다
  typeTopic(s, ' ');
  topicBox(s).handlers.get('keydown')!({ key: 'Enter', preventDefault() {} });
  await s.settle();
  assert.deepEqual(plain(s.of('openDiscussion').at(-1)!.params), {});
  for (const opts of [{}, { caps: { discussion: false } }, { caps: DISCUSS, edit: false }]) {
    const none = await setup(t, { empty: true, ...opts });
    assert.equal(topicBox(none), undefined);
    assert.match(text(none.stage), /^Nothing here yet/);
    assert.equal((await setup(t, opts)).button('New discussion'), undefined);
  }
});

test('새 토론: 주제가 있으면 위쪽 버튼으로 펴고 취소와 Esc 로 닫으며, 거절은 까닭을 보이고 글을 남긴다', async (t) => {
  const s = await setup(t, { caps: DISCUSS, discussion: { ok: false, reason: 'turn_running', summary: 'A discussion of this work is running' } });
  assert.equal(topicBox(s), undefined);
  await s.press('New discussion');
  typeTopic(s, 'Next');
  await s.press('Set up the discussion');
  assert.equal(s.toast(), 'A discussion of this work is running');
  assert.equal(topicBox(s).value, 'Next');
  await s.press('Cancel');
  assert.equal(topicBox(s), undefined);
  await s.press('New discussion');
  assert.equal(topicBox(s).value, 'Next');
  const panel = findAll(s.stage, (e) => e.className === 'discuss')[0];
  const esc = (more = {}) => panel.handlers.get('keydown')!({ key: 'Escape', stopPropagation() {}, ...more });
  esc({ isComposing: true });
  assert.ok(topicBox(s), '한글 조합을 푸는 Esc 로는 닫지 않는다');
  esc();
  assert.equal(topicBox(s), undefined);
});

test('적은 주제는 다시 그리거나 화면을 다시 올려도 남고, 토론이 시작된 뒤에 새 주제가 생기면 지운다', async (t) => {
  const view = { value: null as unknown };
  const s = await setup(t, { view, caps: DISCUSS });
  await s.press('New discussion');
  typeTopic(s, 'Next');
  const add = async (title: string) => {
    await write(s.w, 'ai', await s.w.latest(), [step('topic.add', { title })]);
    s.send({ event: 'change' });
    await s.settle();
  };
  // 토론 창을 열기 전에 생긴 주제는 이 토론의 것이 아니다
  await add('Unrelated');
  assert.equal(topicBox(s).value, 'Next');
  // 창을 열기만 하고 닫았으면 시작한 것이 아니다. 그 뒤에 생긴 주제로 지우지 않는다
  await s.press('Set up the discussion');
  await add('A summary');
  assert.equal(topicBox(s).value, 'Next');
  s.send({ event: 'discussion-started' });
  s.send({ event: 'change' });
  await s.settle();
  assert.equal(topicBox(s).value, 'Next');
  // 진행하는 AI 가 쓰는 동안 호스트가 화면을 다시 올린다. 새로 올라온 화면도 언제 시작한 것인지 안다
  const again = await setup(t, { view: { value: plain(view.value) }, caps: DISCUSS });
  await again.press('New discussion');
  assert.equal(topicBox(again).value, 'Next');
  await add('Next');
  assert.equal(topicBox(s), undefined);
  assert.equal(view.value, null);
  await s.press('New discussion');
  assert.equal(topicBox(s).value, '');
});

// ---- 부딪힘. 실제 코어로 만든다. 사람이 의견을 쓰는 사이에, 그것을 보지 못한 AI 가 그 주제를 지운다 ----

type World = Awaited<ReturnType<typeof world>>;
const step = (op: string, input: Record<string, unknown>, as?: string) => ({ op, ...(as ? { as } : {}), input });
const write = async (w: World, who: 'ai' | 'human', base: string, steps: unknown[], turn?: unknown) => {
  const writer = who === 'ai' ? { kind: 'ai', name: 'Claude Code', app: 'Claude Code' } : { kind: 'human', name: 'Person' };
  const r = await w.apply({ ...w[who], writer, ...(turn ? { turn } : {}) } as unknown as typeof w.ai, base, steps as never);
  assert.equal(r.ok, true, JSON.stringify(r));
};

test('부딪힘: AI 가 지운 주제에 의견을 둘 썼으면 칸 하나로 함께 풀린다. 내 것으로 하면 주제와 의견이 돌아온다', async (t) => {
  for (const [label, left] of [['Keep mine', ['Opening', 'One', 'Two']], ['Keep the other', null]] as const) {
    const s = await setup(t, {
      build: async (w) => {
        await write(w, 'ai', await w.latest(), [step('topic.add', { title: 'Mobile app' }, '$t'), step('topic.say', { topic: '$t', text: 'Opening' })], { do: 'ask' });
        const base = await w.latest();
        for (const x of ['One', 'Two']) await write(w, 'human', await w.latest(), [step('topic.say', { topic: 'tp1', text: x })]);
        await write(w, 'ai', base, [step('topic.remove', { topic: 'tp1' })]);
        await write(w, 'human', await w.latest(), [step('topic.add', { title: 'Another' })]);
      },
    });
    const now = async () => (await s.w.reads.readConcept(s.w.human, null, null, { forScreen: true })) as any;
    assert.ok((await now()).conflicts.length >= 2, '이 시험은 함께 풀 부딪힘 둘을 본다');
    assert.equal(findAll(s.stage, (e) => e.className === 'conflict').length, 1);
    await s.press(label);
    const c = await now();
    assert.equal(c.conflicts.length, 0, s.toast());
    const topic = (c.withOthers ?? c.body).topics.find((x: any) => x.id === 'tp1');
    assert.deepEqual(topic?.says.map((x: any) => x.text) ?? null, left);
  }
});

// ---- 쓰는 중인 의견 ----

test('누르는 동안에는 다시 그리지 않는다. 한글 조합이 끝나며 그리면 누르던 버튼이 바뀌어 의견이 가지 않는다', async (t) => {
  const s = await setup(t);
  const input = s.field();
  const sendButton = s.button('Send');
  input.handlers.get('compositionstart')!({});
  s.send({ event: 'change' });
  await s.settle();
  assert.equal(s.button('Send'), sendButton, '조합 중에는 그리지 않는다');
  s.happen('pointerdown');
  input.handlers.get('compositionend')!({ target: { value: '찬성' } });
  assert.equal(s.button('Send'), sendButton, '누르는 동안에도 같은 버튼이다');
  s.happen('pointerup');
  const sent = sendButton.handlers.get('click')!({});
  s.flush();
  await sent;
  await s.settle();
  assert.equal(s.of('applyOperation')[0].params.steps[0].input.text, '찬성');
  assert.notEqual(s.button('Send'), sendButton, '뗀 뒤에는 미룬 것을 그린다');
});

test('쓰던 의견은 AI 가 글을 더해도, 커서가 AI 에게 넘어가 화면을 다시 올려도 남는다. 그때 보내면 저장하지 않았다고 알리고 글은 그대로다', async (t) => {
  const view = { value: null as unknown };
  const s = await setup(t, { view, caps: { viewState: true } });
  s.type('My draft');
  await write(s.w, 'ai', await s.w.latest(), [step('topic.say', { topic: 'tp1', text: 'New text' })], { do: 'answer' });
  s.send({ event: 'change' });
  await s.settle();
  assert.match(text(s.stage), /Original texts \(10\)/);
  assert.equal(s.field().value, 'My draft');
  // 커서가 AI 에게 있는 주 화면이다(relay 는 주 화면에만 참이다). 화면은 새로 올라왔고 다른 버튼은 없다
  for (const [reason, says] of [['cursor_with_ai', /An AI is writing now, so your opinion is not saved yet\. It stays here/], ['cursor_with_other_person', /Another person is editing now/]] as const) {
    const busy = await setup(t, { view, edit: false, caps: { viewState: true, relay: true }, refuse: { ok: false, error: 'INVALID_STATE', reason, summary: 'core text' } });
    assert.equal(busy.button('Save'), undefined);
    assert.equal(busy.field().value, 'My draft');
    await busy.press('Send');
    assert.match(busy.toast(), says);
    assert.equal(busy.field().value, 'My draft');
  }
  // 저장하면 둔 것도 지운다
  const free = await setup(t, { view, caps: { viewState: true } });
  assert.equal(free.field().value, 'My draft');
  await free.press('Send');
  assert.equal(free.field().value, '');
  assert.equal(view.value, null);
});

test('보기 상태의 한도를 넘는 초안은 먼저 쓴 것부터 뺀다', async (t) => {
  const s = await setup(t, { caps: { viewState: true }, build: async (w) => write(w, 'ai', await w.latest(), [1, 2].map((i) => step('topic.add', { title: `T${i}` }))) });
  s.type('가'.repeat(3000), 'tp1');
  s.type('나'.repeat(3000), 'tp2');
  await s.settle();
  assert.deepEqual((s.view.value as any).drafts.map((d: string[]) => d[0]), ['tp2']);
});

test('글의 그림: 글 아래에 img 로만 보이고, 누르면 크게 열리며, Escape 로 닫으면 누른 곳으로 돌아온다', async (t) => {
  const svg = '<svg viewBox="0 0 800 400"><text x="9">"가입" &amp; #1</text></svg>';
  const s = await setup(t, { build: async (w) => {
    await write(w, 'ai', await w.latest(), [step('topic.add', { title: 'Form' }, '$t'), step('topic.say', { topic: '$t', text: 'Two ideas', pictures: [{ title: 'A <b>', svg }, { title: 'Long', svg: '<svg viewBox="0 0 200 10000"><rect/></svg>' }] })], { do: 'ask' });
  } });
  await s.press('Original texts (1)');
  const imgs = findAll(s.stage, (e) => e.tag === 'img');
  assert.deepEqual(imgs.map((e) => e.getAttribute('alt')), ['A <b>', 'Long']);
  assert.equal(decodeURIComponent(imgs[0].getAttribute('src')!.replace('data:image/svg+xml;charset=utf-8,', '')), svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.equal(findAll(s.stage, (e) => ['svg', 'script', 'object', 'iframe', 'embed'].includes(e.tag)).length, 0);
  // 다시 그려도 같은 img 를 쓴다. 새로 만들면 그림이 깜박이고 글이 밀린다
  await write(s.w, 'ai', await s.w.latest(), [step('topic.say', { topic: 'tp1', text: 'More' })], { do: 'answer' });
  s.send({ event: 'change' });
  await s.settle();
  assert.ok(findAll(s.stage, (e) => e.tag === 'img').includes(imgs[0]));

  const open = findAll(s.stage, (e) => e.dataset.field === 'pc1')[0];
  assert.equal(open.getAttribute('aria-label'), 'Open the picture larger: A <b>');
  open.handlers.get('click')!({});
  const big = s.body.children.at(-1) as FakeEl;
  assert.deepEqual([big.getAttribute('role'), big.getAttribute('aria-label')], ['dialog', 'A <b>']);
  assert.equal((focused as FakeEl).className || (focused as FakeEl).getAttribute('class'), 'sheet', '화살표가 바로 그림을 움직인다');
  assert.equal(s.root.style.overflow, 'hidden');
  const shown = findAll(big, (e) => e.tag === 'img')[0].style;
  assert.deepEqual([shown.width, shown.height], ['976px', '488px'], '창에 맞춘다');
  s.key('Escape');
  assert.equal(big.removed, true);
  assert.equal(s.root.style.overflow, '');
  assert.equal((focused as FakeEl).dataset.field, 'pc1');
  // 아주 긴 그림은 긴 변 8000 픽셀까지다
  findAll(s.stage, (e) => e.dataset.field === 'pc2')[0].handlers.get('click')!({});
  assert.equal(findAll(s.body.children.at(-1), (e) => e.tag === 'img')[0].style.height, '8000px');
});

test('AI 가 그림을 가리키면(show) 그 그림을 붙인 글을 펴고 보인다', async (t) => {
  const s = await setup(t, { build: async (w) => write(w, 'ai', await w.latest(), [step('topic.add', { title: 'Form' }, '$t'), step('topic.say', { topic: '$t', text: 'One idea', pictures: [{ title: 'A', svg: '<svg viewBox="0 0 8 4"><rect/></svg>' }] })], { do: 'ask' }) });
  assert.equal(findAll(s.stage, (e) => e.tag === 'img').length, 0);
  s.send({ event: 'show', id: 's1', targets: ['pc1'] });
  await s.settle();
  assert.equal(findAll(s.stage, (e) => e.tag === 'img').length, 1);
  assert.equal(s.box('sy1').scrolled, 1);
});
