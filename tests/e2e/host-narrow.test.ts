// 좁은 창(휴대폰, 세로 태블릿)의 호스트 화면(host-screen.md 2.1절의 "좁은 창", rawdev 2026-12-21). 창 너비가 800px 이하이면 플러그인 화면이
// 창 너비를 다 쓰고, 왼쪽 화면 목록과 오른쪽 칸은 플러그인 화면 위에 겹쳐 연다. host.js 의 칸 여닫기를 vm 으로 돌려, 좁은 창에서는 두 칸이 접힌 채
// 시작하는지, 하나를 열면 다른 하나가 접히는지, 좁은 창에서 열고 닫은 것은 넓은 창의 기억(localStorage)을 바꾸지 않는지, 창이 넓어지면 기억한
// 대로 돌아오는지, AI 가 연결하기 전에도 좁은 창에서는 AI 연결 칸을 스스로 열지 않는지 본다. index.html 의 CSS 와 host.js 의 너비가 같은지도
// 본다. 실제 브라우저의 배치(터치를 켠 375x812, 768x1024, 넓은 창)는 tests/browser/narrow-layout.check.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8');
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8');

function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

const PANEL = slice("const PANEL_KEY = 'aic.instancePanel.collapsed';", "instanceToggle.addEventListener('click', togglePanel);");
const SIDE = slice('function sideClosed() {', "sideMemoBtn.addEventListener('click', () => toggleSide('memo'));");
const GUIDE = slice('async function refreshGuide() {', '\n/** byProblem 이면');

function classList() {
  const set = new Set<string>();
  return {
    set,
    contains: (c: string) => set.has(c),
    add: (c: string) => set.add(c),
    remove: (c: string) => set.delete(c),
    toggle: (c: string, on?: boolean) => {
      const want = on ?? !set.has(c);
      if (want) set.add(c);
      else set.delete(c);
      return want;
    },
  };
}
function el() {
  const attrs = new Map<string, string>();
  return { hidden: false, title: '', classList: classList(), setAttribute: (k: string, v: string) => attrs.set(k, v), getAttribute: (k: string) => attrs.get(k) ?? null };
}

/** 칸 여닫기 코드를 돌린다. narrow 는 처음 창이 좁은지, stored 는 이 브라우저에 기억한 값이다. */
function panels(narrow: boolean, stored: Record<string, string> = {}) {
  const store = new Map(Object.entries(stored));
  const listeners: Array<() => void> = [];
  const media = { matches: narrow, addEventListener: (type: string, fn: () => void) => type === 'change' && listeners.push(fn) };
  const queries: string[] = [];
  const env = vm.createContext({
    matchMedia: (q: string) => {
      queries.push(q);
      return media;
    },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)) },
    t: (s: string) => s,
    switchWrap: el(),
    instanceToggle: el(),
    side: el(),
    sideMemoBtn: el(),
    sideQuestionBtn: el(),
    sideArtifactBtn: el(),
    sideBadge: el(),
    sideGrip: el(),
    artifactBadge: el(),
    sideTab: 'memo',
    showTab(tab: string) {
      (env as { sideTab: string }).sideTab = tab;
    },
  });
  vm.runInContext(`${PANEL}\n${SIDE}\nthis.out = { togglePanel, toggleSide, setSideClosed, sideClosed, narrowScreen };`, env);
  const e = env as unknown as {
    out: { togglePanel(): void; toggleSide(tab: string): void; setSideClosed(c: boolean): void; sideClosed(): boolean; narrowScreen(): boolean };
    switchWrap: ReturnType<typeof el>;
    instanceToggle: ReturnType<typeof el>;
  };
  return {
    ...e.out,
    queries,
    store,
    listOpen: () => !e.switchWrap.classList.contains('collapsed'),
    toggleLabel: () => [e.instanceToggle.title, e.instanceToggle.getAttribute('aria-expanded')],
    /** 창 너비가 바뀐 것처럼 matchMedia 의 change 를 보낸다. */
    resize(nextNarrow: boolean) {
      media.matches = nextNarrow;
      for (const fn of listeners) fn();
    },
  };
}

test('index.html 의 좁은 창 CSS 와 host.js 의 너비는 같은 800px 이고, 좁은 창에서는 두 칸을 플러그인 화면 위에 겹친다', () => {
  const p = panels(false);
  assert.deepEqual(p.queries, ['(max-width: 800px)']);
  const at = HTML.indexOf('@media (max-width: 800px) {');
  assert.ok(at > 0, '좁은 창 CSS');
  const block = HTML.slice(at, HTML.indexOf('\n  }\n', at));
  assert.match(block, /#switchMenuWrap, #side, #side\.wide \{ position: absolute; top: 0; bottom: 0;[^}]*width: min\(100%, 420px\)/);
  assert.match(block, /#switchMenuWrap \{ left: 0;/);
  assert.match(block, /#side, #side\.wide \{ right: 0;/);
  assert.match(block, /#switchMenuGrip, #sideGrip \{ display: none; \}/);
  // 예전처럼 칸을 세로로 쌓지 않는다(쌓으면 플러그인 화면의 높이를 칸이 나눠 가진다)
  assert.doesNotMatch(block, /flex-direction: column/);
  // 겹쳐 놓는 기준이 되는 #main 은 position: relative 다
  assert.match(HTML, /#main \{ flex: 1; min-height: 0; display: flex; position: relative; \}/);
});

test('넓은 창: 목록은 기억한 대로, 오른쪽 칸은 옛 기억이 있어도 늘 접힌 채 시작하고 여닫은 것을 기억하지 않는다', () => {
  const p = panels(false, { 'aic.instancePanel.collapsed': '0', 'aic.sidePanel.closed': '0' });
  assert.equal(p.sideClosed(), true, '옛 버전이 연 채로 기억했어도 접힌 채다');
  p.toggleSide('memo');
  assert.equal(p.narrowScreen(), false);
  assert.equal(p.listOpen(), true);
  assert.equal(p.sideClosed(), false);
  p.togglePanel();
  assert.equal(p.listOpen(), false);
  assert.equal(p.store.get('aic.instancePanel.collapsed'), '1');
  // 넓은 창에서는 두 칸이 함께 열릴 수 있다
  p.togglePanel();
  assert.equal(p.listOpen(), true);
  assert.equal(p.sideClosed(), false);
  p.toggleSide('memo');
  assert.equal(p.sideClosed(), true);
  assert.equal(p.store.get('aic.sidePanel.closed'), '0', '쓰지 않는다');
  assert.equal(p.listOpen(), true);
  // 처음 쓰는 브라우저는 목록이 보이고 오른쪽 칸은 접혀 있다
  const fresh = panels(false);
  assert.equal(fresh.listOpen(), true);
  assert.equal(fresh.sideClosed(), true);
});

test('좁은 창: 기억과 상관없이 두 칸이 접힌 채 시작하고, 하나를 열면 다른 하나가 접히며, 넓은 창의 기억은 바꾸지 않는다', () => {
  const stored = { 'aic.instancePanel.collapsed': '0', 'aic.sidePanel.closed': '0' };
  const p = panels(true, stored);
  assert.equal(p.narrowScreen(), true);
  assert.equal(p.listOpen(), false, '왼쪽 목록');
  assert.equal(p.sideClosed(), true, '오른쪽 칸');
  assert.deepEqual(p.toggleLabel(), ['이 작업의 화면 목록 보이기', 'false']);
  p.togglePanel();
  assert.equal(p.listOpen(), true);
  assert.deepEqual(p.toggleLabel(), ['이 작업의 화면 목록 숨기기', 'true']);
  p.toggleSide('memo');
  assert.equal(p.sideClosed(), false, '오른쪽 칸이 열림');
  assert.equal(p.listOpen(), false, '오른쪽 칸을 열면 목록은 접힌다');
  p.togglePanel();
  assert.equal(p.listOpen(), true);
  assert.equal(p.sideClosed(), true, '목록을 열면 오른쪽 칸은 접힌다');
  // [보기] 처럼 칸을 코드로 열어도 목록이 접힌다
  p.setSideClosed(false);
  assert.equal(p.listOpen(), false);
  p.setSideClosed(true);
  assert.deepEqual(Object.fromEntries(p.store), stored, '좁은 창에서 열고 닫은 것은 기억하지 않는다');
});

test('창 너비가 바뀌면: 좁아지면 두 칸을 접고, 넓어지면 넓은 창에서의 상태로 돌아온다', () => {
  const p = panels(false, { 'aic.instancePanel.collapsed': '0' });
  p.toggleSide('memo');
  assert.deepEqual([p.listOpen(), p.sideClosed()], [true, false]);
  p.resize(true);
  assert.deepEqual([p.listOpen(), p.sideClosed()], [false, true], '좁아짐');
  p.toggleSide('artifact');
  assert.deepEqual([p.listOpen(), p.sideClosed()], [false, false]);
  p.resize(false);
  assert.deepEqual([p.listOpen(), p.sideClosed()], [true, false], '넓어짐');
  assert.deepEqual(p.toggleLabel(), ['이 작업의 화면 목록 숨기기', 'true']);
  // 넓은 창에서 목록을 숨겨 두었으면 넓어져도 숨긴 채다
  const q = panels(true, { 'aic.instancePanel.collapsed': '1' });
  q.togglePanel();
  q.resize(false);
  assert.deepEqual([q.listOpen(), q.sideClosed()], [false, true]);
});

/** refreshGuide 를 돌린다. AI 가 아직 연결하지 않은 코어의 응답이다. */
async function guide(narrow: boolean, extra: Record<string, unknown> = {}) {
  const opened: boolean[] = [];
  const env = vm.createContext({
    localScreen: () => true,
    guideSeq: 0,
    guideState: null,
    guideByProblem: false,
    guidePanel: { hidden: true },
    GUIDE_CLOSED: 'aic-guide-closed',
    api: async () => ({ ok: true, since: 's1', aiConnectedAt: null, codexWatches: [], ...extra }),
    syncAiButton() {},
    watchProblemKeys: (g: { codexWatches?: Array<{ thread: string; status: string }> } | null) => (g?.codexWatches ?? []).filter((w) => w.status === 'failed').map((w) => `s1|${w.thread}`),
    seenWatchProblems: () => [],
    storageGet: () => null,
    narrowScreen: () => narrow,
    openGuide(byProblem = false) {
      opened.push(byProblem);
    },
    closeGuide() {},
    renderGuide() {},
  });
  vm.runInContext(`${GUIDE}\nthis.refreshGuide = refreshGuide;`, env);
  await (env as unknown as { refreshGuide(): Promise<void> }).refreshGuide();
  return opened;
}

test('AI 가 연결하기 전: 넓은 창에서는 AI 연결 칸을 스스로 열고, 좁은 창에서는 열지 않는다. Codex 전달 문제는 좁은 창에서도 연다', async () => {
  assert.deepEqual(await guide(false), [false]);
  assert.deepEqual(await guide(true), []);
  const problem = { codexWatches: [{ thread: 'c1', status: 'failed' }] };
  assert.deepEqual(await guide(true, problem), [true]);
});
