// 화면의 보기 상태(호스트의 readViewState, saveViewState, rawdev 2026-12-09)의 끝에서 끝까지. 플러그인 화면은 allow-same-origin 이 없는 sandbox 라
// localStorage 를 쓰지 못하므로, 접은 것처럼 작업 데이터가 아닌 고르기를 호스트가 이 브라우저에 대신 둔다. 호스트의 부름은 host.js 의 조각을
// vm 으로 돌리고, capabilities 는 실제 코어에 묻는다. localStorage 는 가짜이고, 보기 상태를 읽고 쓰는 동안 코어에 요청이 가지 않는지 함께 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { runner, story } from '../conformance/helpers.ts';
import { koreanHost } from './host-lang.ts';

let storage: Storage;
let server: CoreServer;
let humanKey: string;

before(async () => {
  storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  server = await startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port: 0 });
});

after(async () => {
  await server.close();
  await storage.close();
});

async function work(title: string): Promise<string> {
  const res = await fetch(`${server.url}/api/documents`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ title, plugin: 'aic.story' }) });
  const made = await res.json();
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}

/** host.js 에서 from 부터 to 앞까지. */
const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function slice(from: string, to: string): string {
  const a = HOST.indexOf(from);
  const b = HOST.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return HOST.slice(a, b);
}

/** 브라우저의 localStorage 대신 쓴다. quota 는 열쇠와 값의 글자 수 합의 한도이고, 넘으면 setItem 이 던진다(가득 찬 브라우저). */
class FakeLocalStorage {
  items = new Map<string, string>();
  quota = Infinity;
  get length() { return this.items.size; }
  key(i: number) { return [...this.items.keys()][i] ?? null; }
  getItem(k: string) { return this.items.has(k) ? this.items.get(k)! : null; }
  setItem(k: string, v: string) {
    let size = k.length + String(v).length;
    for (const [kk, vv] of this.items) if (kk !== k) size += kk.length + vv.length;
    if (size > this.quota) throw new Error('QuotaExceededError: the quota has been exceeded');
    this.items.set(k, String(v));
  }
  removeItem(k: string) { this.items.delete(k); }
}
/** 이 브라우저가 저장소를 꺼 두었을 때처럼 무엇을 하든 던진다. */
const refusing = {
  get length(): number { throw new Error('SecurityError: access is denied'); },
  key() { throw new Error('SecurityError: access is denied'); },
  getItem() { throw new Error('SecurityError: access is denied'); },
  setItem() { throw new Error('SecurityError: access is denied'); },
  removeItem() { throw new Error('SecurityError: access is denied'); },
};

const PREFIX = 'aic.viewState/';
const ORDER = 'aic.viewStateOrder';
const keyOf = (plugin: string, doc: string, instance: string) => `${PREFIX}${encodeURIComponent(plugin)}/${encodeURIComponent(doc)}/${encodeURIComponent(instance)}`;

/** 주 화면과 보기 화면의 부름을 vm 에 올린다. core 는 화면이 코어에 보낸 요청의 주소다. */
function host(doc: string, ls: unknown) {
  const code = [
    slice('// ---- 화면의 보기 상태(view state) ----', '\nconst METHODS = {'),
    slice('const METHODS = {', '\nfunction validMessage(d)'),
    slice('function validMessage(d) {', "\n\nwindow.addEventListener('message', async (e) => {\n  if (e.source !== frame.contentWindow"),
    slice('const VIEW_METHODS = {', "\n\nwindow.addEventListener('message', async (e) => {\n  if (!viewFrameEl"),
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    // capabilities 는 커서를 쥔 쪽을 묻는다(032 33절 7번)
    slice('function aiHoldsCursor() {', '\n\nlet cursorBusy'),
  ].join('\n');
  const core: string[] = [];
  const env = vm.createContext({
    // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
    busyStart: () => null,
    busyEnd: () => undefined,
    ...koreanHost(),
    URLSearchParams,
    TextEncoder,
    fetch: (p: string, init: RequestInit) => {
      core.push(p);
      return fetch(`${server.url}${p}`, init);
    },
    key: humanKey,
    localStorage: ls,
    documentId: doc,
    shownInstance: 'p1',
    instancesState: null,
    frameEdit: null,
    frameRenders: true,
    frameReady: true,
    frameScreen: { plugin: 'aic.story', doc, instance: 'p1' },
    localScreen: () => true,
    viewInstance: null,
  });
  vm.runInContext(code, env);
  const run = (expr: string) => vm.runInContext(expr, env) as unknown;
  /** 답은 vm 의 객체라 JSON 으로 옮겨 견준다. */
  const call = async (expr: string) => JSON.parse(JSON.stringify(await (run(expr) as Promise<unknown>)));
  return { env, run, call, core };
}

test('호스트 화면: capabilities 는 주 화면과 보기 모두 viewState: true 를 밝히고, 두 부름은 화면이 보내는 메시지로 받는다', async () => {
  const doc = await work('보기 상태 밝힘');
  const h = host(doc, new FakeLocalStorage());
  const regular = await h.call('METHODS.capabilities()');
  assert.equal(regular.viewState, true);
  assert.deepEqual([regular.routineRoles, regular.routineRuns], [false, false]);
  h.run("frameScreen.plugin = 'aic.agent'");
  const agent = await h.call('METHODS.capabilities()');
  assert.deepEqual([agent.routineRoles, agent.routineRuns], [true, true]);
  h.run("frameScreen.instance = 'p2'");
  const other = await h.call('METHODS.capabilities()');
  assert.deepEqual([other.routineRoles, other.routineRuns], [false, false]);
  h.run("frameScreen.instance = 'p1'");
  // 커서가 AI 에게 있어도 싣는다(작업을 바꾸지 않는다)
  h.run("instancesState = { cursor: { holder: 'ai' } }");
  const held = await h.call('METHODS.capabilities()');
  assert.deepEqual([held.edit, held.viewState], [false, true]);
  assert.deepEqual([held.routineRoles, held.routineRuns], [false, true], 'AI가 편집하는 중에도 실행을 멈출 수 있다');
  h.run('localScreen = () => false');
  assert.equal((await h.call('METHODS.capabilities()')).routineRuns, false, '원격 화면은 실행 기록을 읽을 수 없다');
  h.run(`viewInstance = { id: 'p1', kind: 'concept', title: '첫째', package: 'aic.story', doc: ${JSON.stringify(doc)} }`);
  assert.equal((await h.call('VIEW_METHODS.capabilities()')).viewState, true);
  for (const method of ['readViewState', 'saveViewState']) assert.equal(h.run(`validMessage({ aic: 1, id: 1, method: '${method}' })`), true, method);
});

test('호스트 화면: 같은 플러그인, 작업, 인스턴스의 화면만 쓴 값을 읽고, 열쇠는 호스트가 정하며, null 이나 undefined 는 지운다. 코어에는 아무것도 보내지 않는다', async () => {
  const doc = await work('보기 상태 읽기 쓰기');
  const other = await work('다른 작업');
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  const value = { m: 'hidden', s: ['n3', 'n4'], h: [], note: '한글 값', n: 2, on: true };
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null }, '처음에는 없다');
  assert.deepEqual(await h.call(`METHODS.saveViewState({ value: ${JSON.stringify(value)} })`), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value });
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'p1')), JSON.stringify(value), '플러그인 id, 작업 id, 인스턴스 id 의 열쇠에 JSON 글로 둔다');
  assert.deepEqual(JSON.parse(ls.getItem(ORDER)!), [keyOf('aic.story', doc, 'p1')]);
  // 다른 인스턴스, 다른 작업, 다른 플러그인의 화면은 보지 못한다
  for (const screen of [{ plugin: 'aic.story', doc, instance: 'p2' }, { plugin: 'aic.story', doc: other, instance: 'p1' }, { plugin: 'aic.tree', doc, instance: 'p1' }]) {
    h.run(`frameScreen = ${JSON.stringify(screen)}`);
    assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null }, JSON.stringify(screen));
  }
  // 화면이 열쇠를 고르지 못한다. 다른 칸은 버리고 부른 화면의 열쇠에만 쓴다
  h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(other)}, instance: 'p1' }`);
  assert.deepEqual(await h.call(`METHODS.saveViewState({ value: 7, key: '${PREFIX}x', plugin: 'aic.tree', doc: ${JSON.stringify(doc)}, instance: 'p1' })`), { ok: true, saved: true });
  assert.deepEqual([...ls.items.keys()].filter((k) => k.startsWith(PREFIX)).sort(), [keyOf('aic.story', doc, 'p1'), keyOf('aic.story', other, 'p1')].sort());
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: 7 });
  h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: 'p1' }`);
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value }, '앞의 화면의 값은 그대로다');
  // null 과 undefined 는 지우고 차례에서도 뺀다
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: null })'), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null });
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'p1')), null);
  assert.deepEqual(JSON.parse(ls.getItem(ORDER)!), [keyOf('aic.story', other, 'p1')]);
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: false })'), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: false }, 'false 와 0 은 값이다');
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: undefined })'), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null });
  // 커서가 AI 에게 있어도 된다
  h.run("instancesState = { cursor: { holder: 'ai' } }");
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: [1, 2] })'), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: [1, 2] });
  assert.deepEqual(h.core, [], '보기 상태는 코어에 보내지 않는다');
});

test('호스트 화면: 이름을 바꾼 플러그인은 옛 id 의 열쇠에 남은 값을 읽고, 새로 쓰거나 지우면 옛 열쇠를 없앤다', async () => {
  const doc = await work('이름을 바꾼 플러그인');
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  const old = keyOf('aic.chat-summary', doc, 'p1');
  ls.setItem(old, '{"draft":"보내지 않은 의견"}');
  h.run(`frameScreen = { plugin: 'aic.discussion', doc: ${JSON.stringify(doc)}, instance: 'p1' }`);
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: { draft: '보내지 않은 의견' } });
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: 1 })'), { ok: true, saved: true });
  assert.deepEqual([ls.getItem(old), ls.getItem(keyOf('aic.discussion', doc, 'p1'))], [null, '1']);
  ls.setItem(old, '2');
  assert.deepEqual(await h.call('METHODS.saveViewState({ value: null })'), { ok: true, saved: true });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null });
});

test('호스트 화면: 모양이 틀린 부름과 16KB 를 넘는 값은 던지고 저장한 값을 바꾸지 않는다. 화면을 여는 중이면 읽고 쓰지 않는다', async () => {
  const doc = await work('보기 상태 거절');
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  assert.deepEqual(await h.call("METHODS.saveViewState({ value: 'keep' })"), { ok: true, saved: true });
  const shape = /saveViewState 는 \{ value \} 를 받습니다/;
  for (const bad of ['null', 'undefined', '{}', '[1]', "'text'", '{ mode: 1 }']) assert.throws(() => h.run(`METHODS.saveViewState(${bad})`), shape, bad);
  for (const bad of ['() => 1', '1n', '(() => { const o = {}; o.self = o; return o; })()']) assert.throws(() => h.run(`METHODS.saveViewState({ value: ${bad} })`), /value 는 JSON 으로 적을 수 있는 값이어야 합니다/, bad);
  // 한도는 JSON 글의 UTF-8 바이트다. 따옴표 둘을 더해 16384 바이트까지는 되고, 한 바이트라도 넘으면 거절한다
  assert.deepEqual(await h.call(`METHODS.saveViewState({ value: 'x'.repeat(16382) })`), { ok: true, saved: true });
  assert.throws(() => h.run(`METHODS.saveViewState({ value: 'x'.repeat(16383) })`), /^Error: 보기 상태가 너무 큽니다\(JSON 으로 16385바이트\)\. 16384바이트까지 저장합니다$/);
  // 한글은 한 글자가 3바이트다. 글자 수(5463)가 아니라 바이트(16385)로 본다
  assert.throws(() => h.run(`METHODS.saveViewState({ value: '가'.repeat(5461) })`), /16385바이트/);
  assert.equal((await h.call('METHODS.readViewState()')).value, 'x'.repeat(16382), '거절한 값은 쓰지 않는다');
  // 새 화면이 ready 를 보내기 전(앞 화면이 늦게 부른 것일 수 있다)이나 막은 화면에서는 읽지도 쓰지도 않고, 던지지 않고 거절한다
  const notReady = { ok: false, error: 'INVALID_STATE', summary: '화면을 여는 중이라 보기 상태를 읽거나 쓰지 않습니다' };
  h.run('frameReady = false');
  assert.deepEqual(await h.call('METHODS.readViewState()'), notReady);
  assert.deepEqual(await h.call("METHODS.saveViewState({ value: 'late' })"), notReady);
  h.run('frameReady = true; frameScreen = null');
  assert.deepEqual(await h.call("METHODS.saveViewState({ value: 'late' })"), notReady);
  h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: 'p1' }`);
  assert.equal((await h.call('METHODS.readViewState()')).value, 'x'.repeat(16382));
});

test('호스트 화면: 이 브라우저의 저장소가 던져도 부름은 깨지지 않는다. 읽기는 null, 쓰기는 saved: false 이고, 가득 차면 오래된 화면의 것부터 버린다', async () => {
  const doc = await work('보기 상태 저장소');
  // 저장소를 꺼 두었다
  const off = host(doc, refusing);
  assert.deepEqual(await off.call('METHODS.readViewState()'), { ok: true, value: null });
  assert.deepEqual(await off.call('METHODS.saveViewState({ value: { s: ["n1"] } })'), { ok: true, saved: false });
  assert.deepEqual(await off.call('METHODS.saveViewState({ value: null })'), { ok: true, saved: false });
  // localStorage 를 읽기만 해도 던지는 창
  const sandboxed = host(doc, null);
  Object.defineProperty(sandboxed.env, 'localStorage', { get() { throw new Error('SecurityError: The document is sandboxed'); } });
  assert.deepEqual(await sandboxed.call('METHODS.readViewState()'), { ok: true, value: null });
  assert.deepEqual(await sandboxed.call('METHODS.saveViewState({ value: 1 })'), { ok: true, saved: false });

  // 가득 찬 저장소. 가장 오래전에 쓴 다른 화면의 것을 버리고 다시 쓴다
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  for (const inst of ['p1', 'p2', 'p3']) {
    h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: '${inst}' }`);
    assert.deepEqual(await h.call(`METHODS.saveViewState({ value: '${inst}'.repeat(100) })`), { ok: true, saved: true });
  }
  ls.quota = [...ls.items].reduce((n, [k, v]) => n + k.length + v.length, 0) + 50;
  h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: 'p4' }`);
  assert.deepEqual(await h.call(`METHODS.saveViewState({ value: 'p4'.repeat(100) })`), { ok: true, saved: true });
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'p1')), null, '가장 오래된 p1 을 버렸다');
  assert.ok(ls.getItem(keyOf('aic.story', doc, 'p2')) !== null && ls.getItem(keyOf('aic.story', doc, 'p3')) !== null, 'p2 와 p3 은 남는다');
  assert.deepEqual(JSON.parse(ls.getItem(ORDER)!), ['p2', 'p3', 'p4'].map((i) => keyOf('aic.story', doc, i)));
  // 다른 것을 다 버려도 들어가지 않으면 saved: false 이고, 그 화면의 옛 값으로 돌아가지 않게 지운다
  ls.quota = 400;
  assert.deepEqual(await h.call(`METHODS.saveViewState({ value: 'big'.repeat(200) })`), { ok: true, saved: false });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null });
  assert.deepEqual([...ls.items.keys()].filter((k) => k.startsWith(PREFIX)), []);
});

test('호스트 화면: 보기 상태는 가장 최근에 쓴 화면 200개만 두고, 차례에 없는 열쇠(다른 창이 쓴 것)는 가장 오래된 것으로 본다', async () => {
  const doc = await work('보기 상태 개수');
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  const at = (i: number) => h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: 'p${i}' }`);
  const kept = () => [...ls.items.keys()].filter((k) => k.startsWith(PREFIX));
  for (let i = 1; i <= 205; i += 1) {
    at(i);
    assert.equal((await h.call(`METHODS.saveViewState({ value: ${i} })`)).saved, true);
  }
  assert.equal(kept().length, 200);
  for (let i = 1; i <= 5; i += 1) assert.equal(ls.getItem(keyOf('aic.story', doc, `p${i}`)), null, `p${i} 는 버렸다`);
  // 다시 쓴 화면은 가장 최근의 것이 된다
  at(6);
  await h.call('METHODS.saveViewState({ value: 6 })');
  at(206);
  await h.call('METHODS.saveViewState({ value: 206 })');
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'p6')), '6');
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'p7')), null);
  // 다른 창이 같은 때 쓰면 차례가 그 열쇠를 모를 수 있다. 그런 열쇠는 먼저 버려 늘 200개를 넘지 않는다
  ls.setItem(keyOf('aic.story', doc, 'stray'), '0');
  at(207);
  await h.call('METHODS.saveViewState({ value: 207 })');
  assert.equal(ls.getItem(keyOf('aic.story', doc, 'stray')), null);
  assert.equal(kept().length, 200);
  assert.equal(JSON.parse(ls.getItem(ORDER)!).length, 200);
  // 다른 이름의 열쇠는 건드리지 않는다
  ls.setItem('aic.sidePanel.closed', '1');
  at(208);
  await h.call('METHODS.saveViewState({ value: 208 })');
  assert.equal(ls.getItem('aic.sidePanel.closed'), '1');
});

test('호스트 화면: 읽기만 하는 보기도 보는 인스턴스의 보기 상태를 읽고 쓰고, 주 화면이 그 인스턴스를 열면 같은 값을 읽는다. 보기가 닫혔으면 던진다', async () => {
  const doc = await work('보기 상태 보기');
  const ls = new FakeLocalStorage();
  const h = host(doc, ls);
  h.run(`viewInstance = { id: 'p2', kind: 'concept', title: '둘째', package: 'aic.story', doc: ${JSON.stringify(doc)} }`);
  assert.deepEqual(await h.call("VIEW_METHODS.saveViewState({ value: { m: 'shown' } })"), { ok: true, saved: true });
  assert.deepEqual(await h.call('VIEW_METHODS.readViewState()'), { ok: true, value: { m: 'shown' } });
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: null }, '주 화면(p1)의 것과 다르다');
  h.run(`frameScreen = { plugin: 'aic.story', doc: ${JSON.stringify(doc)}, instance: 'p2' }`);
  assert.deepEqual(await h.call('METHODS.readViewState()'), { ok: true, value: { m: 'shown' } }, '그 인스턴스의 주 화면은 같은 값을 읽는다');
  assert.throws(() => h.run('VIEW_METHODS.saveViewState({})'), /saveViewState 는 \{ value \} 를 받습니다/);
  h.run("viewInstance = { id: 'p3', kind: 'link', title: '연결' }");
  assert.throws(() => h.run('VIEW_METHODS.readViewState()'), /보기가 닫혔습니다/);
  h.run('viewInstance = null');
  assert.throws(() => h.run('VIEW_METHODS.readViewState()'), /보기가 닫혔습니다/);
  assert.throws(() => h.run('VIEW_METHODS.saveViewState({ value: 1 })'), /보기가 닫혔습니다/);
  assert.deepEqual(h.core, []);
});

test('호스트 화면: 열쇠의 플러그인과 작업과 인스턴스는 화면을 올릴 때 코어가 준 화면 읽기에서 정한다', () => {
  // 주 화면은 주소를 바꿀 때 함께 정하고, 막은 화면으로 내리면 지운다. 보기는 열 때의 화면 읽기에서 정한다
  assert.match(slice('async function showScreen() {', '\n}\n'), /frameScreen = \{ plugin: screen\.package, doc, instance: screen\.instance \};\n {4}loadFrame\(screen\.ui, shownFor\);/);
  assert.match(slice('function showBlockedScreen(screen) {', '\n}\n'), /frameScreen = null;/);
  assert.match(slice('async function openView(id) {', '\n}\n'), /viewInstance = \{ id: screen\.instance, kind: screen\.kind, title: screen\.title, package: screen\.package, doc \};/);
});
