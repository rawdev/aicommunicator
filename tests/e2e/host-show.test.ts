// AI 가 보인 곳의 띠(draft_ai_show_on_screen.md 5절과 11절, rawdev 2026-12-07). 실제 host.js 의 "AI 가 보인 곳" 칸을 vm 으로 돌려, 띠의 글과
// [보기], supports 를 밝힌 화면에만 넘기는 것, 닫을 때와 바뀔 때의 show-clear, 화면이 스스로 지웠을 때 띠를 닫는 것, 작업을 열거나 다시 이을 때
// GET .../show 의 가장 나중 것을 보이는 것을 본다. 실제 브라우저에서 보이는 모양과 좁은 창은 tests/browser/show.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hostLang, koreanHost } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** h 와 button 이 쓰는 만큼의 가짜 요소. */
class FakeEl {
  tagName: string;
  className = '';
  hidden = false;
  attrs = new Map<string, string>();
  children: Array<FakeEl | string> = [];
  listeners = new Map<string, () => void>();
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  addEventListener(ev: string, fn: () => void) {
    this.listeners.set(ev, fn);
  }
  append(...nodes: Array<FakeEl | string>) {
    this.children.push(...nodes);
  }
  // 브라우저처럼 요소가 아닌 것은 글로 바꿔 넣는다. null 을 걸러 주면 띠에 "null" 이 보이던 것을 보지 못한다
  replaceChildren(...nodes: Array<FakeEl | string | null | undefined>) {
    this.children = nodes.map((n) => (n instanceof FakeEl ? n : String(n)));
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  find(attr: string, value: string): FakeEl | undefined {
    for (const c of this.children) {
      if (typeof c === 'string') continue;
      if (c.attrs.get(attr) === value) return c;
      const inner = c.find(attr, value);
      if (inner) return inner;
    }
    return undefined;
  }
}

type Showing = { id: string; participant?: string; name: string; instance: string; records: string[]; said: string; zoom?: boolean; at?: string };

function band(language: 'ko' | 'en' = 'ko') {
  const bandEl = new FakeEl('div');
  bandEl.hidden = true;
  const toMain: Array<Record<string, unknown>> = [];
  const toView: Array<Record<string, unknown>> = [];
  const opened: string[] = [];
  const asked: string[] = [];
  let answer: () => Promise<unknown> = async () => ({ ok: true, showings: [] });
  const lang = language === 'en' ? (() => { const { t, tIn, fillText } = hostLang('en'); return { t, tIn, fillText, lang: 'en' }; })() : koreanHost();
  const env = vm.createContext({
    ...lang,
    Node: FakeEl,
    document: { getElementById: (id: string) => (id === 'aiShowBand' ? bandEl : null), createElement: (tag: string) => new FakeEl(tag) },
    post: (msg: Record<string, unknown>) => toMain.push(JSON.parse(JSON.stringify(msg))),
    postView: (msg: Record<string, unknown>) => toView.push(JSON.parse(JSON.stringify(msg))),
    openView: (id: string) => opened.push(id),
    api: (path: string) => {
      asked.push(path);
      return answer();
    },
    documentId: 'doc-1',
    shownInstance: 'i-main',
    screenKind: 'plugin',
    viewInstance: null,
    homeEl: { hidden: true },
    instancesState: { instances: [{ id: 'i-main', title: '지도' }, { id: 'i-other', title: '계획' }] },
  });
  vm.runInContext(slice('function h(tag, props', '\n/** 늦게 온 응답이'), env);
  vm.runInContext(slice('// ---- AI 가 보인 곳(draft', '// ---- AI 가 보인 곳 끝 ----'), env);
  const run = (code: string) => vm.runInContext(code, env);
  const set = (name: string, value: unknown) => {
    (env as Record<string, unknown>)[name] = value;
  };
  return {
    bandEl,
    toMain,
    toView,
    opened,
    asked,
    run,
    set,
    answer: (fn: () => Promise<unknown>) => {
      answer = fn;
    },
    receive: (s: unknown) => run('receiveShow')(s),
    close: (id: string, from?: string) => run('closeAiShow')(id, from),
    refresh: () => run('refreshShowings')() as Promise<void>,
    viewBtn: () => bandEl.find('data-ai-show', 'view'),
    closeBtn: () => bandEl.find('data-ai-show', 'close'),
  };
}

const showing = (over: Partial<Showing> = {}): Showing => ({
  id: 'show-a',
  participant: 'p-ai',
  name: 'AI',
  instance: 'i-main',
  records: ['n1', 'n2'],
  said: '여기 두 노드를 보세요',
  zoom: false,
  at: '2026-12-07T10:00:00.000Z',
  ...over,
});

test('띠: "<AI 이름>: <말>" 한 줄과 닫기 버튼을 보인다. 주 화면의 것이면 [보기] 가 없다', () => {
  const b = band();
  assert.equal(b.bandEl.hidden, true);
  b.receive(showing());
  assert.equal(b.bandEl.hidden, false);
  // 글 한 칸과 × 뿐이다. 빈 [보기] 자리에 "null" 같은 글이 들어가지 않는다
  assert.equal(b.bandEl.textContent, 'AI: 여기 두 노드를 보세요×');
  assert.equal(b.bandEl.children.length, 2);
  const who = (b.bandEl.children[0] as FakeEl).children[0] as FakeEl;
  assert.equal(who.className, 'who');
  assert.equal(who.textContent, 'AI');
  assert.equal(b.viewBtn(), undefined, '주 화면의 것에는 [보기] 가 없다');
  assert.equal(b.closeBtn()?.getAttribute('aria-label'), 'AI 가 보인 곳 닫기');
});

test('띠의 글은 글자로만 넣는다. 모양이 다른 알림은 받지 않는다', () => {
  const b = band();
  b.receive(showing({ said: '<b>굵게</b>' }));
  assert.equal((b.bandEl.children[0] as FakeEl).children[1], ': <b>굵게</b>', '말은 글자 그대로다');
  for (const bad of [null, 'x', { ...showing({ id: 'z1' }), records: 'n1' }, { ...showing({ id: 'z2' }), said: 3 }, { ...showing({ id: '' }) }, { ...showing({ id: 'z3' }), records: [1] }]) {
    b.receive(bad);
    assert.equal(b.run('aiShowing.id'), 'show-a', `받지 않는다: ${JSON.stringify(bad)}`);
  }
});

test('supports 를 밝히지 않은 화면에는 넘기지 않고 띠만 보인다. 밝힌 화면에는 { event: "show", id, targets, zoom } 를 넘긴다', () => {
  const b = band();
  b.receive(showing());
  assert.deepEqual(b.toMain, [], 'ready 에 supports: ["show"] 가 없었다');
  assert.equal(b.bandEl.hidden, false);
  // 화면이 다시 올라와 ready 에 supports 를 밝히면 지금 띠의 것을 넘긴다
  assert.equal(b.run('readySupportsShow')({ aic: 1, event: 'ready' }), false);
  assert.equal(b.run('readySupportsShow')({ aic: 1, event: 'ready', supports: 'show' }), false);
  assert.equal(b.run('readySupportsShow')({ aic: 1, event: 'ready', supports: ['show'] }), true);
  b.run('mainShowOk = true');
  b.run('resendShow')('main');
  assert.deepEqual(b.toMain, [{ event: 'show', id: 'show-a', targets: ['n1', 'n2'], zoom: false }]);
  b.receive(showing({ id: 'show-b', zoom: true, records: ['n3'] }));
  assert.deepEqual(b.toMain.slice(1), [
    { event: 'show-clear', id: 'show-a' },
    { event: 'show', id: 'show-b', targets: ['n3'], zoom: true },
  ], '다음 것이 오면 앞의 것을 그 화면에서 먼저 지운다');
  // 같은 id 가 다시 와도(알림과 GET 이 겹침) 다시 넘기지 않는다
  b.receive(showing({ id: 'show-b', records: ['n3'] }));
  assert.equal(b.toMain.length, 3);
  assert.deepEqual(b.toView, [], '보기 탭에는 열린 화면이 없다');
});

test('같은 작업의 다른 화면이면 [보기] 를 붙인다. 누르면 보기 탭으로 열 뿐 주 화면에는 넘기지 않는다', () => {
  const b = band();
  b.run('mainShowOk = true');
  b.receive(showing({ instance: 'i-other' }));
  assert.deepEqual(b.toMain, [], '주 화면의 것이 아니다');
  const view = b.viewBtn();
  assert.ok(view, '[보기] 가 있다');
  assert.equal(view.textContent, '보기');
  assert.equal(view.getAttribute('aria-label'), '계획 화면 보기');
  assert.match(view.getAttribute('title')!, /^계획 화면을 오른쪽 칸의 보기 탭으로 엽니다\. 화면을 옮기지 않고 커서도 쥐지 않습니다$/);
  view.listeners.get('click')!();
  assert.deepEqual(b.opened, ['i-other'], 'openView 로 연다. 화면을 옮기는 함수는 부르지 않는다');
  // 보기 탭의 화면이 ready 에 supports 를 밝히면 그쪽에 넘긴다
  b.set('viewInstance', { id: 'i-other', kind: 'concept', title: '계획' });
  b.run('viewShowOk = true');
  b.run('resendShow')('view');
  assert.deepEqual(b.toView, [{ event: 'show', id: 'show-a', targets: ['n1', 'n2'], zoom: false }]);
  assert.deepEqual(b.toMain, []);
  // 사람이 주 화면을 그 화면으로 옮기면 [보기] 는 사라진다
  b.set('shownInstance', 'i-other');
  b.run('renderAiShowBand()');
  assert.equal(b.viewBtn(), undefined);
  // 외부 연결의 기본 화면이 주 화면이면 숨은 플러그인 화면의 것이 아니다
  b.set('screenKind', 'link');
  b.run('renderAiShowBand()');
  assert.ok(b.viewBtn());
});

test('코어가 방금 보낸 알림이 사람이 보지 않는 화면의 것이면 그 화면을 보기 탭으로 바로 연다. 다시 이을 때 읽은 것과 주 화면의 것, 이미 보기 탭에 연 것은 열지 않는다(rawdev 2026-12-11)', async () => {
  const b = band();
  // 주 화면의 것은 열지 않는다
  b.run('receiveShow')(showing({ id: 'show-main' }), true);
  assert.deepEqual(b.opened, []);
  // 다른 화면의 것은 보기 탭으로 연다. 편집 인스턴스를 바꾸는 함수는 부르지 않는다(openView 만 있다)
  b.run('receiveShow')(showing({ id: 'show-other', instance: 'i-other' }), true);
  assert.deepEqual(b.opened, ['i-other']);
  assert.ok(b.viewBtn(), '띠의 [보기] 는 그대로 있다');
  // 이미 그 화면을 보기 탭으로 보고 있으면 다시 열지 않는다
  b.set('viewInstance', { id: 'i-other', kind: 'concept', title: '계획' });
  b.run('receiveShow')(showing({ id: 'show-other-2', instance: 'i-other' }), true);
  assert.deepEqual(b.opened, ['i-other']);
  // 다시 이을 때 GET .../show 로 읽은 지난 것은 열지 않고 띠만 보인다
  b.set('viewInstance', null);
  b.answer(async () => ({ ok: true, showings: [showing({ id: 'show-old', instance: 'i-other', at: '2026-12-07T11:00:00.000Z' })] }));
  await b.refresh();
  assert.equal(b.run('aiShowing.id'), 'show-old');
  assert.deepEqual(b.opened, ['i-other']);
});

test('host.js: 알림 연결의 show 는 열라고 하며 받는다', () => {
  assert.match(HOST, /else if \(kind === 'show'\) \{\s*try \{\s*receiveShow\(JSON\.parse\([^;]*\), true\);/);
});

test('영어 화면: 띠의 버튼 글도 영어다', () => {
  const b = band('en');
  b.receive(showing({ instance: 'i-other', said: 'Look at these two' }));
  assert.equal(b.bandEl.textContent.replace('×', '').replace('View', ''), 'AI: Look at these two');
  assert.equal(b.viewBtn()?.textContent, 'View');
  assert.equal(b.viewBtn()?.getAttribute('aria-label'), 'View the 계획 screen');
  assert.equal(b.closeBtn()?.getAttribute('title'), 'Close what the AI showed');
});

test('닫기(×): 띠를 내리고 넘긴 화면들에 show-clear 를 보낸다. 닫은 것은 다시 이어도 다시 보이지 않는다', async () => {
  const b = band();
  b.run('mainShowOk = true');
  b.set('viewInstance', { id: 'i-main', kind: 'concept', title: '지도' });
  b.run('viewShowOk = true');
  b.receive(showing());
  b.closeBtn()!.listeners.get('click')!();
  assert.equal(b.bandEl.hidden, true);
  assert.equal(b.run('aiShowing'), null);
  assert.deepEqual(b.toMain.at(-1), { event: 'show-clear', id: 'show-a' });
  assert.deepEqual(b.toView.at(-1), { event: 'show-clear', id: 'show-a' });
  b.receive(showing());
  assert.equal(b.bandEl.hidden, true, '같은 id 가 다시 와도 보이지 않는다');
  b.answer(async () => ({ ok: true, showings: [showing(), showing({ id: 'show-old', at: '2026-12-07T09:59:00.000Z' })] }));
  await b.refresh();
  assert.equal(b.bandEl.hidden, true, '가장 나중의 것을 닫았으면 그 앞의 것을 꺼내지 않는다');
});

test('화면이 스스로 지웠다고 알리면(show-clear) 그 id 일 때만 띠를 닫고, 알려 온 화면에는 되돌려 보내지 않는다', () => {
  const b = band();
  b.run('mainShowOk = true');
  b.set('viewInstance', { id: 'i-main', kind: 'concept', title: '지도' });
  b.run('viewShowOk = true');
  b.receive(showing());
  const sentMain = b.toMain.length;
  const sentView = b.toView.length;
  b.close('show-other', 'main');
  assert.equal(b.bandEl.hidden, false, '다른 id 는 지우지 않는다');
  b.close('show-a', 'main');
  assert.equal(b.bandEl.hidden, true);
  assert.equal(b.toMain.length, sentMain, '주 화면은 이미 지웠다');
  assert.deepEqual(b.toView.slice(sentView), [{ event: 'show-clear', id: 'show-a' }], '보기 탭의 화면에서도 지운다');
  // 보기 탭에서 지운 것도 같다
  b.receive(showing({ id: 'show-b' }));
  const m = b.toMain.length;
  const v = b.toView.length;
  b.close('show-b', 'view');
  assert.equal(b.bandEl.hidden, true);
  assert.equal(b.toView.length, v);
  assert.deepEqual(b.toMain.slice(m), [{ event: 'show-clear', id: 'show-b' }]);
});

test('작업을 열 때와 다시 이을 때: GET .../show 의 가장 나중 것을 보인다. 읽는 사이 더 나중 것이 왔거나 작업이 바뀌었으면 그대로 둔다', async () => {
  const b = band();
  b.answer(async () => ({ ok: true, showings: [showing({ id: 'show-new', at: '2026-12-07T10:01:00.000Z' }), showing({ id: 'show-old' })] }));
  await b.refresh();
  assert.deepEqual(b.asked, ['/api/documents/doc-1/show']);
  assert.equal(b.run('aiShowing.id'), 'show-new');
  // 알림으로 더 나중 것이 이미 왔으면 늦게 온 응답이 덮지 않는다
  b.receive(showing({ id: 'show-newer', at: '2026-12-07T10:02:00.000Z' }));
  await b.refresh();
  assert.equal(b.run('aiShowing.id'), 'show-newer');
  // 읽는 사이 작업이 바뀌면 받지 않는다
  b.run('forgetAiShow()');
  assert.equal(b.bandEl.hidden, true);
  let release: (v: unknown) => void = () => {};
  b.answer(() => new Promise((r) => { release = r; }));
  const pending = b.refresh();
  b.set('documentId', 'doc-2');
  release({ ok: true, showings: [showing({ id: 'show-late' })] });
  await pending;
  assert.equal(b.run('aiShowing'), null);
  // 옛 코어(읽지 못함)와 모양이 다른 답은 띠를 그대로 둔다
  b.answer(async () => { throw new Error('404'); });
  await b.refresh();
  b.answer(async () => ({ ok: true }));
  await b.refresh();
  assert.equal(b.run('aiShowing'), null);
});

test('처음 화면이 보이거나 작업이 없으면 띠를 숨긴다', () => {
  const b = band();
  b.receive(showing());
  b.set('homeEl', { hidden: false });
  b.run('renderAiShowBand()');
  assert.equal(b.bandEl.hidden, true);
  assert.deepEqual(b.bandEl.children, []);
  b.set('homeEl', { hidden: true });
  b.run('renderAiShowBand()');
  assert.equal(b.bandEl.hidden, false, '작업으로 돌아오면 다시 보인다');
  b.set('documentId', null);
  b.run('renderAiShowBand()');
  assert.equal(b.bandEl.hidden, true);
});

test('화면 메시지: show-clear 는 id 가 글자일 때만 받는다', () => {
  const env = vm.createContext({ METHODS: {} });
  vm.runInContext(slice('function validMessage(d)', '\nwindow.addEventListener('), env);
  const valid = vm.runInContext('validMessage', env) as (d: unknown) => boolean;
  assert.equal(valid({ aic: 1, event: 'show-clear', id: 'show-a' }), true);
  assert.equal(valid({ aic: 1, event: 'show-clear', id: 3 }), false);
  assert.equal(valid({ aic: 1, event: 'show-clear' }), false);
  assert.equal(valid({ event: 'show-clear', id: 'show-a' }), false);
});

test('index.html: 띠는 팁 줄 바로 아래, 커서 알림 줄 위에 숨긴 채 있고 글이 길면 줄을 바꾼다', () => {
  const tip = HTML.indexOf('id="tipLine"');
  const bandAt = HTML.indexOf('<div id="aiShowBand"');
  const cursor = HTML.indexOf('<div id="cursorNote"');
  assert.ok(tip >= 0 && bandAt > tip && cursor > bandAt, '팁 줄, 띠, 커서 알림 줄 차례다');
  assert.match(HTML, /<div id="aiShowBand" role="status" aria-live="polite" aria-label="AI 가 보인 곳" hidden><\/div>/);
  assert.match(HTML, /#aiShowBand \{[^}]*flex-wrap: wrap;/);
  assert.match(HTML, /#aiShowBand \.text \{[^}]*overflow-wrap: anywhere;/);
  assert.match(HTML, /\[hidden\] \{ display: none !important; \}/, '숨긴 띠는 display: flex 보다 앞서 숨는다');
});

test('host.js 전체가 한 스크립트로 읽힌다. 이 칸의 이름이 앞의 이름과 겹치지 않는다(showMessage 가 겹쳐 화면 전체가 멈춘 적이 있다)', () => {
  // 위의 시험들은 칸만 잘라 돌리므로 겹친 이름을 보지 못한다. 브라우저처럼 파일 전체를 한 번에 읽어 본다
  assert.doesNotThrow(() => new vm.Script(HOST, { filename: 'host.js' }));
});
