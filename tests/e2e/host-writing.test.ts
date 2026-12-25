// 사람이 플러그인 화면에 쓰는 동안 커서가 다른 쪽으로 갈 때 주 화면을 다시 올리는가(cursor.md 14절 3번). 다시 올리면 저장하지 않은 글이 없어진다.
// host.js 의 조각을 vm 으로 돌린다. 실제 코어와 세 플러그인으로 보는 것은 tests/browser/cursor-writing.check.mjs 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { hostLang } from './host-lang.ts';

const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** host.js 의 함수 하나. */
function fn(head: string): string {
  const a = HOST.indexOf(head);
  const b = HOST.indexOf('\n}\n', a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${head} 을 찾지 못했다`);
  return HOST.slice(a, b + 3);
}

const AI = { holder: 'ai', participant: 'ai-1', label: 'claude-code (conversation 1)' };
const FREE = { holder: null, participant: null };
const MINE = { holder: 'human', participant: 'human-1', requests: [] };
const MINA = { holder: 'human', participant: 'remote-1', name: 'Mina' };

function host(language: 'ko' | 'en' = 'ko') {
  const lang = hostLang(language);
  const loads: string[] = [];
  const frame = { getAttribute: () => '/ui/p1', setAttribute: (k: string, v: string) => void (k === 'src' && loads.push(v)), removeAttribute: () => {}, cloneNode() { return this; }, replaceWith() {} };
  const band = { hidden: true, text: '', replaceChildren(...kids: string[]) { this.text = kids.join(' '); } };
  const elsewhere = {};
  const listeners = new Map<string, () => void>();
  const s = { cursor: FREE as Record<string, unknown>, refuse: false };
  const quiet = () => undefined;
  const env = vm.createContext({
    ...lang,
    frame,
    band,
    document: { activeElement: elsewhere, addEventListener: (k: string, f: () => void) => listeners.set(`document ${k}`, f) },
    window: { addEventListener: (k: string, f: () => void) => listeners.set(`window ${k}`, f) },
    documentId: 'd1', instancesSeq: 0, instancesState: null, instanceKinds: null, artifactLinkIds: '', linkLightsKey: '', screenLoading: null, shownInstance: 'p1', screenKind: 'plugin', aiShowing: null,
    // 화면을 올린 뒤 플러그인이 capabilities() 를 불렀다. 그때 커서가 비어 있었다
    frameEdit: true, frameUsed: false, frameReady: true, bandKey: null, conceptConflicts: 0, cursorBusy: false,
    api: async (_p: string, init?: { body: string }) => (init ? (s.refuse ? { ok: false, reason: 'x' } : { ok: true, changed: true }) : { ok: true, instances: [], editing: { id: 'p1' }, cursor: s.cursor }),
    h: (_tag: string, _props: unknown, ...kids: string[]) => kids.join(' '),
    button: (label: string) => `[${label}]`,
    refusalText: () => '거절',
    renderCursorTop: quiet, renderScreenAdd: quiet, openWaitBox: quiet, closeWaitBox: quiet, setStatus: quiet, askRequiredFolder: async () => undefined, refreshLinkLights: quiet, loadArtifactLinks: quiet, newScreenGeneration: quiet, takeCursor: quiet,
  });
  const code = ['function loadFrame(src, shownFor) {', 'async function readInstances() {', 'function renderBand() {', 'function aiHoldsCursor() {', 'function cursorLabel(cursor) {', 'function aiWorkingText(cursor) {', 'function cursorPersonName(cursor) {', 'function iHoldCursor() {', 'function othersHoldCursor() {', 'const CURSOR_ACTION_TEXT = () => ({', 'async function sendCursorAction(action, request) {', 'function personBandParts(cursor) {'].map((head) => (head.startsWith('const') ? HOST.slice(HOST.indexOf(head), HOST.indexOf('\n});\n', HOST.indexOf(head)) + 5) : fn(head)));
  const a = HOST.indexOf('function noteFrameUse() {');
  code.push(HOST.slice(a, HOST.indexOf('\n}\n', HOST.indexOf('function keepsWriting() {', a)) + 3));
  code.push('const renderInstances = () => renderBand(); const renderQuestions = () => {}; const refreshInstances = () => readInstances();');
  vm.runInContext(code.join('\n'), env);
  const run = (js: string) => vm.runInContext(js, env);
  return {
    s, env, loads, band, run, warnings: lang.warnings,
    /** 커서를 쥔 쪽이 바뀌고 화면이 알림을 받는다. */
    cursor: async (c: Record<string, unknown>) => {
      s.cursor = c;
      await run('readInstances()');
    },
    /** 사람이 플러그인 화면을 누른다. 이 창은 blur 를 받는다. */
    enter: () => {
      env.document.activeElement = frame;
      listeners.get('window blur')!();
    },
    /** 사람이 호스트의 다른 곳을 누른다. */
    leave: () => {
      listeners.get('document pointerdown')!();
      env.document.activeElement = elsewhere;
    },
    /** 다시 올린 화면의 플러그인이 capabilities() 를 불렀다. */
    asked: () => run('frameEdit = !othersHoldCursor()'),
  };
}

test('쓰는 중에 AI 가 빈 커서를 쥐면 화면을 다시 올리지 않고, 띠가 글이 남아 있다고 알린다. AI 가 돌려줘도 다시 올리지 않는다', async () => {
  const a = host();
  a.enter();
  await a.cursor(AI);
  assert.deepEqual(a.loads, []);
  assert.equal(a.band.text, 'claude-code (conversation 1) 작업 중 AI 가 고치고 있습니다. 쓰던 글은 이 화면에 남아 있습니다. [강제로 가져오기]');
  // 저장을 눌러 요청으로 접수된 뒤에도 같다
  await a.cursor({ ...AI, requested: { id: 'r1', at: '' } });
  assert.deepEqual(a.loads, []);
  assert.match(a.band.text, /커서를 요청했습니다.* 쓰던 글은 이 화면에 남아 있습니다\. \[강제로 가져오기\]$/);
  await a.cursor(FREE);
  assert.deepEqual([a.loads, a.band.hidden], [[], true]);
  await a.cursor(AI);
  assert.deepEqual(a.loads, [], '다음에 또 쥐어도 같다');
});

test('사람이 쥐고 쓰는 중에 설정으로 커서가 AI 에게 넘어가도, [강제로 가져오기] 로 되가져와도 다시 올리지 않는다', async () => {
  const a = host();
  await a.cursor(MINE);
  a.enter();
  a.leave(); // 화면 밖을 한 번 눌러도 쓰던 글은 있다
  await a.cursor(AI);
  await a.cursor(MINE);
  assert.deepEqual(a.loads, []);
});

test('들어간 뒤 초점이 저절로 창으로 옮겨 가도(누름 없이) 들어간 것으로 본다', async () => {
  const a = host();
  a.enter();
  a.env.document.activeElement = {};
  await a.cursor(AI);
  assert.deepEqual(a.loads, []);
});

test('다른 사람이 빈 커서를 쥐어도 쓰던 글은 남는다', async () => {
  const a = host();
  a.enter();
  await a.cursor(MINA);
  assert.deepEqual(a.loads, []);
  assert.match(a.band.text, /^Mina 님이 고치는 중 .* 쓰던 글은 이 화면에 남아 있습니다\.$/);
});

test('플러그인 화면에 들어간 적이 없으면 전처럼 다시 올리고, 돌려주면 다시 고칠 수 있게 또 올린다', async () => {
  const a = host();
  a.leave();
  await a.cursor(AI);
  assert.deepEqual(a.loads, ['/ui/p1']);
  assert.doesNotMatch(a.band.text, /쓰던 글/);
  a.asked();
  // 읽기만 하는 화면을 눌러도 쓸 것이 없다. 돌아오면 고칠 수 있게 다시 올린다
  a.enter();
  a.leave();
  await a.cursor(FREE);
  assert.equal(a.loads.length, 2);
  a.asked();
  await a.cursor(AI);
  assert.equal(a.loads.length, 3, '들어간 적은 다시 올리기 전의 화면의 것이다');
});

test('[완료] 나 [허락] 을 누르면 다 쓴 것으로 보고 전처럼 다시 올린다. 그 뒤 다시 들어가 쓰면 남긴다. 거절된 버튼은 그대로다', async () => {
  for (const action of ['done', 'allow']) {
    const a = host();
    await a.cursor(MINE);
    a.enter();
    a.leave();
    a.s.cursor = action === 'allow' ? AI : FREE;
    await a.run(`sendCursorAction('${action}', 'r1')`);
    if (action === 'done') await a.cursor(AI);
    assert.equal(a.loads.length, 1, action);
    a.asked();
    await a.cursor(FREE);
    a.asked();
    a.enter();
    await a.cursor(AI);
    assert.equal(a.loads.length, 2, '돌아올 때 한 번 올린 뒤에는 그대로다');

    const b = host();
    await b.cursor(MINE);
    b.enter();
    b.leave();
    b.s.refuse = true;
    await b.run(`sendCursorAction('${action}', 'r1')`);
    await b.cursor(AI);
    assert.deepEqual(b.loads, [], `거절된 ${action}`);
  }
});

test('다른 화면이나 작업을 올릴 때는 들어간 적을 지운다. 영어 글이 있다', async () => {
  assert.match(fn('async function showScreen() {'), /loadFrame\(screen\.ui, shownFor\);/);
  assert.match(fn('function loadFrame(src, shownFor) {'), /frameEdit = null;\n\s+frameUsed = false;/);
  const a = host('en');
  a.enter();
  await a.cursor(AI);
  assert.match(a.band.text, /An AI is editing\. The text you were writing is still on this screen\./);
  await a.cursor(MINA);
  assert.match(a.band.text, /The text you were writing is still on this screen\.$/);
  assert.deepEqual(a.warnings, []);
});

test('AI 나 다른 사람이 쥔 동안 플러그인 화면에서 저장하면, 플러그인이 받는 거절 글이 화면의 언어다. 다른 거절은 코어의 글 그대로다', async () => {
  const a = HOST.indexOf('  async applyOperation(req) {');
  const method = HOST.slice(a, HOST.indexOf('\n  },\n', a) + 5);
  for (const language of ['ko', 'en'] as const) {
    let answer: Record<string, unknown> = {};
    const env = vm.createContext({
      ...hostLang(language), documentId: 'd1', shownInstance: 'p1', isSteps: Array.isArray, newRequestId: () => 'r1', startWait: () => undefined, endWait: () => undefined, api: async () => answer,
      linkedFromText: () => 'links', STORAGE_REFUSALS: () => ({}), TRANSFER_REFUSALS: () => ({}),
    });
    vm.runInContext(`${fn('function refusalText(res) {')}${fn('function cursorLabel(cursor) {')}${fn('function cursorPersonName(cursor) {')}const M = { ${method} };`, env);
    const save = async (reason: string, cursor: unknown) => {
      answer = { ok: false, error: 'INVALID_STATE', reason, summary: 'CORE TEXT', cursor };
      return (await vm.runInContext("M.applyOperation({ base: 'h1', steps: [] })", env)) as { ok: boolean; reason: string; summary: string };
    };
    const words = language === 'ko' ? /커서/ : /cursor/i;
    for (const [reason, cursor] of [['cursor_with_ai', AI], ['cursor_with_other_person', MINA], ['cursor_request_declined', MINA]] as const) {
      const out = await save(reason, cursor);
      assert.equal(out.reason, reason);
      assert.notEqual(out.summary, 'CORE TEXT');
      assert.match(out.summary, words);
      assert.match(out.summary, reason === 'cursor_with_ai' ? /claude-code/i : /Mina/);
    }
    assert.equal((await save('other', null)).summary, 'CORE TEXT');
  }
});
