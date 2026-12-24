// 질문 탭(questions.md 7절). host.js 의 "질문" 칸을 vm 으로 돌리고, 코어의 답(QuestionsRead)을 하나씩 바꾸며 그린 것과 보낸 것을 본다. 실제 코어와
// 브라우저로 보는 것은 tests/browser/questions.check.mjs 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import type { AnswerView, QuestionView } from '@aic/protocol';
import { hostLang } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** 문서의 요소 흉내. 글과 속성과 누르기와 초점만 안다. innerHTML 은 없다. */
class FakeNode {
  static focused: FakeNode | null = null;
  children: Array<FakeNode | string> = [];
  hidden = false;
  disabled: boolean;
  value: string;
  title = '';
  style: Record<string, string> = {};
  scrollHeight = 0;
  heard: Record<string, Array<(ev: any) => void>> = {};
  constructor(readonly tag: string, readonly props: Record<string, any> = {}, children: unknown[] = []) {
    this.disabled = props.disabled === true;
    this.value = String(props.value ?? '');
    this.replaceChildren(...(children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false));
  }
  addEventListener(ev: string, fn: (e: any) => void) {
    (this.heard[ev] ??= []).push(fn);
  }
  fire(ev: string, e: any = {}) {
    for (const fn of this.heard[ev] ?? []) fn(e);
  }
  setAttribute(k: string, v: string) {
    this.props[k] = v;
  }
  toggleAttribute(k: string, on: boolean) {
    this.props[k] = on;
  }
  replaceChildren(...kids: unknown[]) {
    this.children = kids.map((c) => (c instanceof FakeNode ? c : String(c)));
  }
  focus() {
    FakeNode.focused = this;
  }
  set textContent(v: string) {
    this.children = [v];
  }
  get text(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(' ').trim();
  }
  all(pred: (n: FakeNode) => boolean): FakeNode[] {
    return this.children.flatMap((c) => (c instanceof FakeNode ? [...(pred(c) ? [c] : []), ...c.all(pred)] : []));
  }
  querySelectorAll(tag: string) {
    return this.all((n) => n.tag === tag);
  }
  querySelector(selector: string): FakeNode | undefined {
    const m = /^\[([\w-]+)="(.*)"\]$/.exec(selector)!;
    return this.all((n) => n.props[m[1]] === m[2])[0];
  }
}

const AT = '2026-12-23T10:00:00Z';
const codex = { kind: 'ai' as const, name: 'Codex', app: 'Codex' };
const me = { kind: 'human' as const, name: '하늘' };
const ask = (n: number, o: Partial<QuestionView> = {}): QuestionView => ({ id: `ask${n}`, text: `질문 글 ${n}`, to: 'person', from: codex, assumed: `가정 ${n}`, screen: 'p1', at: AT, by: 'ai', revision: 'h2', answers: [], answer: null, ...o });
const ans = (n: number, how: AnswerView['how'], o: Partial<AnswerView> = {}): AnswerView => ({ id: `ans${n}`, question: 'ask1', ...(how === 'assumed' ? {} : { text: `답 글 ${n}` }), from: how === 'screen' || how === 'assumed' ? me : codex, how, at: AT, by: how === 'screen' || how === 'assumed' ? 'person' : 'ai', revision: 'h3', ...o });
const answered = (n: number, a: AnswerView, o: Partial<QuestionView> = {}) => ask(n, { answers: [{ ...a, question: `ask${n}` }], answer: a.id, ...o });

function host(language: 'ko' | 'en' = 'ko', opts: { local?: boolean } = {}) {
  const lang = hostLang(language);
  const elements = new Map(['questions', 'questionCount', 'askText', 'askError', 'askSend', 'questionSaid'].map((id) => [id, new FakeNode(id)]));
  const list = elements.get('questions')!;
  const top = new FakeNode('button');
  const said = elements.get('questionSaid')!;
  Object.defineProperty(said, 'textContent', { set: (v: string) => void (v && statuses.push(v)) });
  const local = new Map<string, string>();
  const statuses: string[] = [];
  const posts: any[] = [];
  const later: Array<() => void> = [];
  const windowHeard = new FakeNode('window');
  const body = new FakeNode('body');
  const s = { questions: [] as QuestionView[], base: 'h2', latest: 'h2', replies: [] as any[], band: 0, reads: 0, lost: null as { text: string } | null };
  FakeNode.focused = null;
  const env = vm.createContext({
    ...lang,
    lang: language,
    documentId: 'doc-1',
    shownInstance: 'p1',
    instancesState: { instances: [{ id: 'p1', title: '대화 요약', active: true }, { id: 'p2', title: '대화 요약', active: true }, { id: 'p3', title: '옛 계획', active: false }] },
    sideQuestionBtn: top,
    renderTurnBand: () => void (s.band += 1),
    turnName: (p: { name: string; app?: string }) => (p.app && p.app !== p.name ? `${p.name}(${p.app})` : p.name),
    sideClosed: () => true,
    sideTab: 'memo',
    toggleSide: () => undefined,
    localScreen: () => opts.local !== false,
    lostMessage: () => s.lost,
    seqOf: (r: string) => Number(r.slice(1)),
    currentBase: () => s.latest,
    newRequestId: () => 'req-1',
    CSS: { escape: (x: string) => x },
    setTimeout: (fn: () => void) => later.push(fn),
    clearTimeout: () => void later.splice(0),
    localStorage: { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => void local.set(k, v) },
    keepFocus: (_c: FakeNode, draw: () => void) => draw(),
    STORAGE_REFUSALS: () => ({}),
    TRANSFER_REFUSALS: () => ({}),
    window: windowHeard,
    questionPane: new FakeNode('div'),
    TypeError,
    ResizeObserver: class { observe() {} },
    document: { getElementById: (id: string) => elements.get(id), body, get activeElement() { return FakeNode.focused ?? body; } },
    h: (tag: string, props: Record<string, unknown> | null, ...children: unknown[]) => new FakeNode(tag, props ?? {}, children),
    button: (label: string, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => new FakeNode('button', { class: cls, on: { click: onClick }, ...extra }, [label]),
    api: async (p: string, init: { method?: string; body?: string } = {}) => {
      assert.equal(p, '/api/documents/doc-1/questions'.replace('doc-1', String(vm.runInContext('documentId', env))));
      if (init.method === 'POST') {
        posts.push(JSON.parse(init.body!));
        const reply = s.replies.shift() ?? { ok: true, delivery: 'saved' };
        return typeof reply === 'function' ? reply() : reply;
      }
      s.reads += 1;
      return { ok: true, base: s.base, questions: structuredClone(s.questions) };
    },
  });
  vm.runInContext(`${slice('function screenPlace(', '// 마지막으로 읽은 화면들의 플러그인')}\n${slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView')}\n${slice('// ---- 질문 ----', '// ---- 질문 끝 ----')}`, env);
  const run = (code: string) => vm.runInContext(code, env);
  const show = async (questions: QuestionView[]) => {
    s.questions = questions;
    await run('refreshQuestions()');
  };
  const settle = () => new Promise((r) => setImmediate(r));
  const at = (name: string, id = 'ask1') => list.querySelector(`[data-question-${name}="${id}"]`);
  const press = async (n: FakeNode | undefined) => {
    assert.ok(n && !n.disabled, '누를 수 있는 버튼이 있다');
    n.props.on.click();
    await settle();
  };
  const write = (text: string, id = 'ask1') => {
    const n = at('text', id)!;
    n.value = text;
    n.props.on.input();
  };
  const folds = () => list.all((n) => n.tag === 'summary').map((n) => n.text);
  const open = () => list.children.filter((c): c is FakeNode => c instanceof FakeNode && c.props['data-question'] !== undefined).map((c) => c.props['data-question']);
  return { s, run, show, at, press, write, folds, open, settle, list, top, elements, statuses, posts, later, windowHeard, local, warnings: lang.warnings };
}

test('[질문] 버튼은 사람이 답하지 않은 것이 있을 때만 수를 보인다. AI 끼리의 질문과 사람이 물은 것은 들지 않는다', async () => {
  const a = host();
  await a.show([]);
  assert.deepEqual([a.top.props['data-waiting'], a.top.title, a.elements.get('questionCount')!.hidden], [false, '질문', true]);
  assert.equal(a.list.text, '답할 질문이 없습니다');
  await a.show([ask(1), ask(2), ask(3, { to: 'ai' }), ask(4, { to: 'ai', from: me, by: 'person', assumed: undefined }), answered(5, ans(1, 'screen'))]);
  assert.deepEqual([a.top.props['data-waiting'], a.top.title, a.elements.get('questionCount')!.text], [true, '질문, 답하지 않은 것 2개', '2']);
  assert.deepEqual(a.open(), ['ask1', 'ask2', 'ask4']);
  assert.deepEqual(a.folds(), ['답한 질문 1개', 'AI 끼리 남긴 질문 1개']);
  assert.match(a.list.text, /답이 없으면: 가정 1/);
  assert.equal(a.at('text', 'ask4'), undefined, '사람이 물은 것에는 답 칸이 없다');
});

test('상태 줄은 코어의 delivery 를 따른다. 원격 사람에게는 대화창에서 말하라고 하지 않는다', async () => {
  const cases: Array<[any, boolean, string]> = [
    [{ ok: true, delivery: 'will_wake', reader: 'Codex' }, true, '답을 보냈습니다. Codex 가 곧 읽습니다'],
    [{ ok: true, delivery: 'next_turn', reader: 'Codex' }, true, '답을 보냈습니다. 다음 차례에 읽습니다'],
    [{ ok: true, delivery: 'saved' }, true, '답을 저장했습니다. 대화창에서 AI 에게 읽어 달라고 말하세요'],
    [{ ok: true, delivery: 'saved' }, false, '답을 저장했습니다. AI 가 이 작업을 다음에 읽을 때 봅니다'],
  ];
  for (const [reply, local, said] of cases) {
    const a = host('ko', { local });
    await a.show([ask(1)]);
    assert.equal(a.at('send')!.disabled, true, '빈 답은 보내지 않는다');
    a.write('카드와 계좌');
    a.s.replies = [reply];
    a.s.questions = [answered(1, ans(1, 'screen'))];
    await a.press(a.at('send'));
    assert.deepEqual(a.posts, [{ requestId: 'req-1', base: 'h2', steps: [{ op: 'core.question.answer', input: { question: 'ask1', text: '카드와 계좌' } }] }]);
    assert.deepEqual(a.statuses, [said]);
    assert.deepEqual([a.open(), a.folds()], [[], ['답한 질문 1개']]);
  }
});

test('[가정대로] 는 글 없이 보내고 "저장했습니다" 라고만 한다. 쓰던 글은 지우지 않는다. 가정이 없으면 버튼이 없다', async () => {
  const a = host();
  await a.show([ask(1), ask(2, { assumed: undefined })]);
  assert.equal(a.at('accept', 'ask2'), undefined);
  a.write('쓰던 것');
  a.s.questions = [answered(1, ans(1, 'assumed')), ask(2)];
  await a.press(a.at('accept'));
  assert.deepEqual(a.posts[0].steps, [{ op: 'core.question.accept', input: { question: 'ask1' } }]);
  assert.deepEqual(a.statuses, ['저장했습니다']);
  assert.match(a.list.text, /나: 가정대로/);
  assert.deepEqual([a.open(), a.folds()], [['ask2'], ['답한 질문 1개']]);
  await a.press(a.at('again'));
  assert.equal(a.at('text')!.value, '쓰던 것');
});

test('고를 것을 누르면 답 칸에 들어간다. 다른 것을 누르면 바뀌고, 이미 쓴 글은 지우지 않는다', async () => {
  const a = host();
  await a.show([ask(1, { options: ['카드', '계좌'] })]);
  await a.press(a.at('option', 'ask1 0'));
  assert.equal(a.at('text')!.value, '카드');
  await a.press(a.at('option', 'ask1 1'));
  assert.equal(a.at('text')!.value, '계좌');
  assert.equal(a.at('send')!.disabled, false);
  a.write('해외는 빼고');
  await a.press(a.at('option', 'ask1 0'));
  assert.equal(a.at('text')!.value, '해외는 빼고\n카드');
});

test('보내지 못해도, 다시 그려도, 다른 작업에 다녀와도 쓰던 글이 남는다', async () => {
  const a = host();
  await a.show([ask(1)]);
  a.write('쓰던 답');
  a.s.replies = [{ ok: false, error: 'INVALID_INPUT', reason: 'question_input', summary: 'core text' }];
  await a.press(a.at('send'));
  assert.equal(a.at('text')!.value, '쓰던 답');
  assert.match(a.list.text, /답은 4000자, 질문은 2000자까지/);
  assert.deepEqual(a.statuses, []);
  // 연결이 끊겨도 같다
  a.s.replies = [() => { throw new Error('연결이 끊겼습니다'); }];
  await a.press(a.at('send'));
  assert.match(a.list.text, /연결이 끊겼습니다/);
  await a.show([ask(1), ask(2)]);
  assert.equal(a.at('text')!.value, '쓰던 답');
  a.run("documentId = 'doc-2'; forgetQuestions()");
  await a.show([ask(1)]);
  assert.equal(a.at('text')!.value, '', '작업마다 따로다');
  a.run("documentId = 'doc-1'; forgetQuestions()");
  await a.show([ask(1)]);
  assert.equal(a.at('text')!.value, '쓰던 답');
});

test('한도를 넘는 답은 자르지 않고 보내기 전에 알린다', async () => {
  const a = host();
  await a.show([ask(1)]);
  a.write('가'.repeat(4001));
  await a.press(a.at('send'));
  assert.deepEqual(a.posts, []);
  assert.match(a.list.text, /4000자까지 적을 수 있습니다\. 지금은 4001자입니다/);
  assert.equal(a.at('text')!.value.length, 4001);
});

test('쓰는 사이 AI 가 답을 적거나 질문을 지워도 쓰던 칸이 그대로 있다', async () => {
  const a = host();
  await a.show([ask(1), ask(2)]);
  a.write('내가 쓰던 답');
  a.write('지워질 답', 'ask2');
  await a.show([answered(1, ans(1, 'chat'))]);
  assert.deepEqual(a.open(), ['ask2', 'ask1']);
  assert.equal(a.at('text')!.value, '내가 쓰던 답');
  assert.match(a.list.text, /대화창에서 답함\(AI 가 적음\) 답 글 1/);
  assert.equal(a.at('text', 'ask2')!.value, '지워질 답');
  assert.match(a.list.text, /이 질문은 지워졌습니다/);
  assert.equal(a.at('send', 'ask2'), undefined);
  // 다 지웠다가 다시 써도 칸이 접히지 않는다
  a.write('');
  await a.show([answered(1, ans(1, 'chat')), ask(3)]);
  assert.ok(a.at('text'));
  await a.press(a.at('close', 'ask2'));
  assert.deepEqual(a.open(), ['ask1', 'ask3']);
  a.write('사람의 답');
  a.s.questions = [ask(1, { answers: [ans(1, 'chat'), ans(2, 'screen')], answer: 'ans2' }), ask(3)];
  await a.press(a.at('send'));
  assert.deepEqual([a.open(), a.folds()], [['ask3'], ['답한 질문 1개']], '사람이 답하면 접힌다');
});

test('AI 가 적은 대화창의 답과 내 질문에 온 AI 의 답은 접을 때까지 보인다. 가져온 답은 접혀 있다', async () => {
  const a = host();
  const mine = answered(2, ans(2, 'ai'), { to: 'ai', from: me, by: 'person', assumed: undefined });
  const imported = answered(3, ans(3, 'chat', { imported: true }));
  await a.show([answered(1, ans(1, 'chat')), mine, imported]);
  assert.deepEqual([a.open(), a.folds()], [['ask1', 'ask2'], ['답한 질문 1개']]);
  assert.equal(a.at('again', 'ask2'), undefined);
  await a.press(a.at('fold'));
  assert.deepEqual([a.open(), a.folds()], [['ask2'], ['답한 질문 2개']]);
  // 이 브라우저에 기억한다. AI 가 답을 새로 적으면 다시 보인다
  a.run('forgetQuestions()');
  await a.show([answered(1, ans(1, 'chat')), mine]);
  assert.deepEqual(a.open(), ['ask2']);
  await a.show([ask(1, { answers: [ans(1, 'chat'), ans(4, 'chat')], answer: 'ans4' }), mine]);
  assert.deepEqual(a.open(), ['ask1', 'ask2']);
});

test('[다시 답하기] 는 접힌 칸 안에서 열린다. 여러 답 가운데 쓰지 않는 것은 흐리다', async () => {
  const a = host();
  const two = ask(1, { answers: [ans(1, 'screen'), ans(2, 'screen', { from: { kind: 'human', name: '바다' }, by: 'remote' })], answer: 'ans1' });
  await a.show([two]);
  assert.deepEqual(a.list.all((n) => n.props['data-answer'] !== undefined).map((n) => [n.props.class, n.text]), [['answer', '나 답 글 1'], ['answer unused', '바다 답 글 2']]);
  await a.press(a.at('again'));
  assert.equal(FakeNode.focused, a.at('text'));
  assert.deepEqual([a.open(), a.folds()], [[], ['답한 질문 1개']]);
  a.write('바꾼 답');
  await a.show([two, ask(2)]);
  assert.deepEqual(a.open(), ['ask2'], '쓰는 동안 다른 곳으로 옮기지 않는다');
  assert.equal(a.at('text')!.value, '바꾼 답');
  await a.press(a.at('close'));
  assert.equal(a.at('text'), undefined);
});

test('조합하는 동안과 버튼을 누르는 동안에는 다시 그리지 않고, 끝나면 한 번 그린다. 위쪽 줄의 수는 바로 바뀐다', async () => {
  const a = host();
  await a.show([ask(1)]);
  const before = a.at('send');
  a.list.fire('compositionstart');
  await a.show([ask(1), ask(2)]);
  assert.equal(a.at('send'), before);
  assert.equal(a.elements.get('questionCount')!.text, '2');
  a.list.fire('compositionend');
  a.later.splice(0).forEach((f) => f());
  assert.notEqual(a.at('send'), before);
  assert.deepEqual(a.open(), ['ask1', 'ask2']);
  const pressed = a.at('accept');
  a.list.fire('pointerdown');
  await a.show([ask(1), ask(2), ask(3)]);
  assert.equal(a.at('accept'), pressed, '누르던 버튼이 그대로 있다');
  a.windowHeard.fire('pointerup');
  assert.equal(a.at('accept'), pressed, '손가락의 click 은 뗀 뒤에 온다');
  a.list.fire('click');
  assert.deepEqual(a.open(), ['ask1', 'ask2', 'ask3']);
});

test('같은 내용이면 다시 그리지 않는다', async () => {
  const a = host();
  await a.show([ask(1)]);
  const before = a.at('send');
  await a.show([ask(1)]);
  assert.equal(a.at('send'), before);
});

test('읽은 뒤 AI 가 화면을 옮겨 거절되면 새 기준으로 한 번 더 보낸다', async () => {
  const a = host();
  await a.show([ask(1)]);
  a.write('답');
  a.s.base = 'h9';
  a.s.replies = [{ ok: false, reason: 'switched_since_base', summary: 'x' }, { ok: true, delivery: 'saved' }];
  await a.press(a.at('send'));
  assert.deepEqual(a.posts.map((p) => p.base), ['h2', 'h9']);
  assert.equal(a.statuses.length, 1);
});

test('[AI 에게 묻기] 는 글을 쓰면 버튼이 나오고, 보낸 글만 지운다', async () => {
  const a = host();
  await a.show([]);
  const [text, send, error] = ['askText', 'askSend', 'askError'].map((id) => a.elements.get(id)!);
  const type = (v: string) => { text.value = v; text.fire('input'); };
  a.run('forgetQuestions()');
  assert.equal(send.hidden, true);
  type('언제 끝나?');
  assert.equal(send.hidden, false);
  a.s.replies = [{ ok: false, reason: 'busy', summary: '잠시 뒤에' }];
  send.fire('click');
  await a.settle();
  assert.deepEqual([text.value, error.text, error.hidden], ['언제 끝나?', '잠시 뒤에', false]);
  a.s.replies = [{ ok: true, delivery: 'will_wake', reader: 'Claude Code' }];
  text.fire('keydown', { key: 'Enter', ctrlKey: true, preventDefault: () => undefined });
  await a.settle();
  assert.deepEqual(a.posts[1].steps, [{ op: 'core.question.add', input: { text: '언제 끝나?', screen: 'p1' } }]);
  assert.deepEqual([text.value, send.hidden, error.hidden], ['', true, true]);
  assert.deepEqual(a.statuses, ['질문을 보냈습니다. Claude Code 가 곧 읽습니다']);
});

test('물은 것을 지금 받을 AI 가 없으면 그 글을 보인다. 받는 AI 가 있으면 보이지 않는다', async () => {
  const lost = '질문을 저장했습니다. 지금 받을 AI 대화가 없습니다. 대화창에서 AI 에게 이 작업을 열어 달라고 하세요';
  for (const [delivery, text] of [['saved', lost], ['will_wake', '질문을 보냈습니다. AI 가 곧 읽습니다']]) {
    const a = host('ko', {});
    await a.show([]);
    a.s.lost = { text: lost };
    a.s.replies = [{ ok: true, delivery }];
    a.run(`askText.value = '색은?'`);
    await a.run('askAi()');
    assert.deepEqual(a.statuses, [text]);
  }
});

test('영어 화면도 같은 것을 보인다', async () => {
  const a = host('en');
  await a.show([ask(1, { from: { kind: 'ai', name: '검토', app: 'Codex' } }), answered(2, ans(1, 'chat'))]);
  assert.match(a.list.text, /Without an answer: 가정 1/);
  assert.match(a.list.text, /Answered in the chat \(written down by an AI\)/);
  assert.equal(a.top.title, 'Questions, 1 without an answer');
  assert.deepEqual(a.warnings, []);
});

test('원격 사람의 화면에서는 이 컴퓨터의 사람을 이름으로 적는다', async () => {
  const a = host('ko', { local: false });
  await a.show([answered(1, ans(1, 'screen'))]);
  assert.match(a.list.text, /하늘 답 글 1/);
});

test('쓰던 질문이 지워져도, 지워지기 전이나 뒤에 다른 작업에 다녀와도 쓰던 글이 보인다', async () => {
  for (const when of ['먼저 옮김', '뒤에 옮김']) {
    const a = host();
    await a.show([ask(1), ask(2)]);
    a.write('쓰던 답');
    if (when === '뒤에 옮김') await a.show([ask(2)]);
    a.run("documentId = 'doc-2'; forgetQuestions()");
    await a.show([ask(1)]);
    assert.deepEqual([a.open(), a.at('text')!.value], [['ask1'], ''], '다른 작업의 것과 섞이지 않는다');
    a.run("documentId = 'doc-1'; forgetQuestions()");
    await a.show([ask(2)]);
    assert.deepEqual(a.open(), ['ask1', 'ask2'], when);
    assert.equal(a.at('text')!.value, '쓰던 답', when);
    assert.match(a.list.text, /이 질문은 지워졌습니다/);
    // 버린 글은 다시 나오지 않는다
    await a.press(a.at('close'));
    a.run('forgetQuestions()');
    await a.show([ask(2)]);
    assert.deepEqual(a.open(), ['ask2']);
  }
});

test('응답을 잃으면 같은 요청을 그대로 한 번 더 보낸다. 코어의 거절은 다시 보내지 않는다', async () => {
  const a = host();
  const lost = () => { throw new TypeError('Failed to fetch'); };
  await a.show([ask(1)]);
  a.write('답');
  a.s.replies = [() => { a.s.latest = 'h7'; return lost(); }, { ok: true, delivery: 'saved' }];
  a.s.questions = [answered(1, ans(1, 'screen'))];
  await a.press(a.at('send'));
  assert.equal(a.posts.length, 2);
  assert.deepEqual(a.posts[1], a.posts[0], '기준까지 같아야 코어가 같은 요청으로 본다');
  assert.deepEqual([a.open(), a.statuses.length], [[], 1]);
  await a.show([ask(2)]);
  a.write('답', 'ask2');
  a.s.replies = [lost, lost];
  await a.press(a.at('send', 'ask2'));
  assert.equal(a.posts.length, 4);
  assert.match(a.list.text, /Failed to fetch/);
  assert.equal(a.at('text', 'ask2')!.value, '답');
  a.s.replies = [{ ok: false, reason: 'question_unknown', summary: 'x' }];
  await a.press(a.at('send', 'ask2'));
  assert.equal(a.posts.length, 5);
});

test('[AI 에게 묻기] 의 답이 늦게 와도 그사이 옮긴 초점을 빼앗지 않는다', async () => {
  const a = host();
  await a.show([ask(1)]);
  const text = a.elements.get('askText')!;
  text.value = '언제 끝나?';
  text.fire('input');
  let arrive = (_: unknown) => {};
  a.s.replies = [() => new Promise((r) => { arrive = r; })];
  a.elements.get('askSend')!.fire('click');
  assert.equal(FakeNode.focused, text, '누른 때에는 묻는 칸으로 돌아온다');
  a.at('text')!.focus();
  arrive({ ok: true, delivery: 'saved' });
  await a.settle();
  assert.equal(FakeNode.focused, a.at('text'));
  assert.equal(text.value, '');
});

test('보이는 화면의 질문만 펼치고 센다. 다른 화면과 화면이 없는 옛 질문은 화면 이름과 함께 접힌 칸에 있고 거기서 답한다. 이름이 같은 화면은 id 로 가린다', async () => {
  const a = host();
  const all = [ask(1), ask(2, { screen: 'p2' }), ask(3, { screen: 'p3' }), ask(4, { screen: undefined }), answered(5, ans(1, 'screen'), { screen: 'p2' })];
  await a.show(all);
  assert.deepEqual(a.open(), ['ask1']);
  assert.deepEqual(a.folds(), ['이 작업의 다른 질문 4개']);
  assert.deepEqual([a.elements.get('questionCount')!.text, a.top.props['data-elsewhere'], a.top.title], ['1', false, '질문, 답하지 않은 것 1개. 이 작업의 다른 질문 3개에 아직 답하지 않았습니다']);
  const fold = a.list.querySelectorAll('details')[0];
  assert.equal(fold.props.open, false);
  assert.deepEqual(fold.all((n) => n.props['data-question'] !== undefined).map((n) => n.props['data-question']), ['ask4', 'ask3', 'ask2', 'ask5'], '답할 것이 위다');
  assert.deepEqual(['ask1', 'ask2', 'ask3', 'ask4'].map((id) => a.at('place', id)?.text), [undefined, '화면: 대화 요약(p2)', '지운 화면: 옛 계획(p3)', '화면이 적혀 있지 않은 질문']);
  a.write('다른 화면의 답', 'ask2');
  await a.press(a.at('send', 'ask2'));
  assert.deepEqual(a.posts[0].steps, [{ op: 'core.question.answer', input: { question: 'ask2', text: '다른 화면의 답' } }]);
  // 새 화면으로 옮기면 앞 화면의 질문은 펼치지 않고, 점과 설명이 남은 것을 알린다
  a.run("shownInstance = 'p9'; renderQuestions()");
  assert.deepEqual([a.open(), a.elements.get('questionCount')!.hidden, a.top.props['data-waiting'], a.top.props['data-elsewhere'], a.top.title], [[], true, false, true, '질문. 이 작업의 다른 질문 4개에 아직 답하지 않았습니다']);
  assert.match(a.list.text, /^답할 질문이 없습니다/);
  a.run("shownInstance = 'p2'; renderQuestions()");
  assert.deepEqual(a.open(), ['ask2']);
});

test('답을 쓰고 있는 질문은 다른 화면으로 옮겨도 있던 곳에 남고, 제 화면으로 오면 펼친 목록에 있다', async () => {
  const a = host();
  await a.show([ask(1), ask(2, { screen: 'p2' }), ask(3, { screen: 'p2' }), answered(4, ans(1, 'screen'))]);
  a.write('쓰던 답');
  a.write('접힌 칸에서 쓰던 답', 'ask2');
  a.run("shownInstance = 'p2'; renderQuestions()");
  assert.deepEqual(a.open(), ['ask1', 'ask2', 'ask3'], 'ask1 은 그대로 펼쳐져 있고 ask2 는 제 화면에 왔다');
  assert.deepEqual([a.top.title.includes('다른 질문 1개'), a.list.querySelectorAll('summary')[0].props['data-see']], [true, false], '접힌 칸에는 답할 것이 없다');
  assert.deepEqual([a.at('text')!.value, a.at('text', 'ask2')!.value, a.at('place')!.text], ['쓰던 답', '접힌 칸에서 쓰던 답', '화면: 대화 요약(p1)']);
  assert.equal(a.elements.get('questionCount')!.text, '2', '수는 화면의 것이다');
  a.write('');
  a.write('', 'ask2');
  a.run('questionDrawn = null; renderQuestions()');
  assert.deepEqual(a.open(), ['ask2', 'ask3']);
});

test('다른 화면에서 사람이 물은 것에 AI 가 답하면 점과 설명이 알리고, 접으면 없어진다', async () => {
  const a = host();
  const mine = { to: 'ai' as const, by: 'person' as const, from: { kind: 'human' as const, name: '홍길동' }, assumed: undefined, screen: 'p2' };
  await a.show([ask(1, mine)]);
  const mark = () => [a.top.props['data-elsewhere'], a.top.title, a.list.querySelectorAll('summary')[0].props['data-see']];
  assert.deepEqual(mark(), [false, '질문', false]);
  await a.show([answered(1, ans(1, 'ai', { by: 'ai' }), mine)]);
  assert.deepEqual(mark(), [true, '질문. 이 작업의 다른 질문에 온 답 1개를 확인하세요', true]);
  await a.press(a.at('fold'));
  assert.deepEqual(mark(), [false, '질문', false]);
});

test('화면을 지우거나 이름을 바꾸면 적힌 화면이 바뀐다. 영어 화면에도 빠진 글이 없다', async () => {
  const a = host('en');
  await a.show([ask(1, { screen: 'p2' }), ask(2, { screen: undefined }), ask(3, { screen: 'p3' })]);
  assert.deepEqual(['ask1', 'ask2', 'ask3'].map((id) => a.at('place', id)!.text), ['Screen: 대화 요약(p2)', 'A question without a screen', 'Removed screen: 옛 계획(p3)']);
  assert.equal(a.top.title, 'Questions. Other questions in this work without an answer: 3');
  a.run("instancesState.instances[1].title = 'Meeting'; renderQuestions()");
  assert.equal(a.at('place')!.text, 'Screen: Meeting(p2)');
  assert.deepEqual(a.warnings, []);
});
