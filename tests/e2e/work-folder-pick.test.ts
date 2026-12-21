// 작업 폴더 고르는 창(work-folder.md 6절 2번, 12절 30번, rawdev 2026-12-03 "운영체제 창"): POST .../folder/pick 과 작업 폴더 창의 [찾아보기].
// 진짜 운영체제 창은 띄우지 않는다. 코어에 넣는 고르는 방법(opts.pickFolder)은 받은 것을 적어 두고 시험이 정한 답을 주는 가짜다. 사람은 실제 호스트
// API 로 부른다. 화면 쪽은 host.js 의 작업 폴더 칸을 vm 으로 따로 돌린다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import type { PickFolderOptions } from '../../packages/core/src/host/pick-folder.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';

const COMPUTER = 'bcde0123'.repeat(4);
let storage: Storage;
let auth: Auth;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let outside: string;
const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));
/** 가짜 고르는 방법이 받은 것. */
const asked: PickFolderOptions[] = [];
/** 가짜 고르는 방법이 돌려줄 것. 함수면 그 약속을 기다린다. */
let answer: string | null | (() => Promise<string | null>) = null;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-pick-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-pick-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({
    engine,
    auth,
    plugins,
    port: 0,
    pickFolder: async (opts) => {
      asked.push(opts);
      return typeof answer === 'function' ? answer() : answer;
    },
  });
});

after(async () => {
  await server.close();
  await storage.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown, key = humanKey, at = server.url, method?: string) => {
  const res = await fetch(`${at}${p}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, ...(await res.json()) };
};
const pick = (doc: string, key = humanKey, at = server.url) => api(`/api/documents/${doc}/folder/pick`, {}, key, at);
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.fixture-files' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}

test('고르기: 사람의 키로 고른 경로를 받고, 취소하면 null 이다. 폴더를 정하지 않고 만들지도 않는다', async () => {
  const doc = await work('고르기');
  const chosen = path.join(outside, '고른 폴더');
  answer = chosen;
  asked.length = 0;
  const got = await pick(doc);
  assert.deepEqual([got.status, got.ok, got.path], [200, true, chosen], JSON.stringify(got));
  // 아직 폴더가 없으면 기본 폴더의 위 폴더(<data>/works)에서 연다. 그 폴더도 아직 없으면 있는 가장 가까운 위 폴더(data 폴더)다
  assert.equal(asked.length, 1);
  assert.equal(asked[0].start, dataDir);
  assert.equal(asked[0].title, '작업 폴더 고르기', '화면의 언어(한국어)로 제목을 준다');
  // 고르기는 폴더를 정하지 않는다. [정하기] 를 눌러야 정해진다
  const view = await api(`/api/documents/${doc}/folder`);
  assert.deepEqual([view.folder, view.defaultFolder], [null, path.join(dataDir, 'works', doc)]);
  assert.equal(fs.existsSync(chosen), false, '고른 경로를 만들지 않는다');
  assert.equal(fs.existsSync(path.join(dataDir, 'works', doc)), false, '기본 폴더를 만들지 않는다');
  // 취소
  answer = null;
  const cancelled = await pick(doc);
  assert.deepEqual([cancelled.status, cancelled.ok, cancelled.path], [200, true, null]);
  // works 폴더가 생기면 그곳에서 연다
  fs.mkdirSync(path.join(dataDir, 'works'), { recursive: true });
  asked.length = 0;
  await pick(doc);
  assert.equal(asked[0].start, path.join(dataDir, 'works'));
});

test('고르기: 폴더가 정해져 있으면 그 폴더에서 연다. 그 폴더가 없으면 있는 가장 가까운 위 폴더다', async () => {
  const doc = await work('정한 폴더');
  const dir = path.join(outside, 'set-here');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  answer = null;
  asked.length = 0;
  await pick(doc);
  assert.equal(asked[0].start, dir);
  fs.rmSync(dir, { recursive: true, force: true });
  await pick(doc);
  assert.equal(asked[1].start, outside);
  // 고르기는 정한 폴더를 바꾸지 않는다
  answer = path.join(outside, 'elsewhere');
  assert.equal((await pick(doc)).path, path.join(outside, 'elsewhere'));
  assert.equal((await api(`/api/documents/${doc}/folder`)).folder, dir);
});

test('고르기: AI 키는 403, GET 은 405, 없는 작업과 폴더 기능이 없는 코어는 거절이고 고르는 창을 띄우지 않는다', async () => {
  const doc = await work('거절');
  asked.length = 0;
  assert.equal((await pick(doc, aiKey)).status, 403);
  assert.equal((await api(`/api/documents/${doc}/folder/pick`)).status, 405);
  const missing = await pick('no-such-work');
  assert.equal(missing.ok, false);
  const here = engine.workFolders;
  engine.workFolders = null;
  try {
    const off = await pick(doc);
    assert.deepEqual([off.ok, off.reason], [false, 'folder_unavailable'], JSON.stringify(off));
  } finally {
    engine.workFolders = here;
  }
  assert.equal(asked.length, 0, '거절한 요청은 창을 띄우지 않는다');
});

test('고르기: 창이 열려 있는 동안 다른 요청은 picker_busy 로 거절한다. 창이 닫히면 다시 된다', async () => {
  const doc = await work('하나씩');
  let release!: (v: string | null) => void;
  answer = () => new Promise((resolve) => (release = resolve));
  asked.length = 0;
  const first = pick(doc);
  // 첫 요청이 창을 띄울 때까지 기다린다
  for (let i = 0; i < 100 && asked.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(asked.length, 1);
  const second = await pick(doc);
  assert.deepEqual([second.status, second.ok, second.error, second.reason], [200, false, 'INVALID_STATE', 'picker_busy'], JSON.stringify(second));
  assert.equal(asked.length, 1, '두 번째 창을 띄우지 않는다');
  release(path.join(outside, 'first'));
  assert.equal((await first).path, path.join(outside, 'first'));
  answer = null;
  assert.deepEqual([(await pick(doc)).ok, asked.length], [true, 2]);
  // 고르는 방법이 실패해도 다음 요청은 받는다
  answer = () => Promise.reject(new Error('dialog failed'));
  assert.equal((await pick(doc)).status, 500);
  answer = null;
  assert.equal((await pick(doc)).ok, true);
});

test('고르기: 고르는 방법이 없는 코어(AIC_NO_BROWSER, 창을 띄울 도구가 없는 Linux)는 [폴더 열기] 처럼 404 이고 /api/home 의 features.pickFolder 가 false 다', async () => {
  const doc = await work('방법 없음');
  const bareEngine = new Engine(storage, runner, plugins);
  bareEngine.workFolders = new WorkFolders(bareEngine, { data: dataDir, computer: COMPUTER });
  const bare = await startCoreServer({ engine: bareEngine, auth, plugins, port: 0 });
  try {
    assert.equal((await api('/api/home', undefined, humanKey, bare.url)).features.pickFolder, false);
    assert.equal((await api('/api/home')).features.pickFolder, true);
    const out = await pick(doc, humanKey, bare.url);
    assert.deepEqual([out.status, out.error], [404, 'This core does not show a folder picker'], JSON.stringify(out));
    assert.equal((await pick(doc, aiKey, bare.url)).status, 403);
  } finally {
    await bare.close();
  }
});

test('AI 에게는 폴더 고르는 도구가 없다', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const ai = new Client({ name: 'work-folder-pick-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  try {
    const names = (await ai.listTools()).tools.map((t) => t.name);
    assert.deepEqual(names.filter((n) => /pick|browse|choose/i.test(n) && /folder/i.test(n)), []);
  } finally {
    await ai.close();
  }
});

test('호스트 화면의 작업 폴더 창: [찾아보기] 는 features.pickFolder 일 때만 있고, 누르면 기다리는 동안 눌리지 않으며 고른 경로를 입력 칸에 넣는다. 취소하면 그대로이고 거절은 상태 줄에 알린다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf('async function chooseWorkFolder(doc, opts = {}) {');
  const to = host.indexOf('\nasync function saveTarget(doc) {', from);
  assert.ok(from > 0 && to > from);
  type Btn = { button: string; attrs: Record<string, unknown>; run: () => unknown; disabled?: boolean; textContent: string; busy?: string; setAttribute(k: string, v: string): void; removeAttribute(k: string): void };
  const buttons: Btn[] = [];
  const dialogs: Array<{ extra: unknown; input: { value: string } }> = [];
  const statuses: Array<[string, boolean]> = [];
  const posts: Array<{ url: string; body: unknown }> = [];
  let pickAnswer: () => Promise<unknown> = async () => ({ ok: true, path: null });
  /** 창에서 무엇을 할지. 창이 열리면 부르고, 답이 [정하기] 를 눌렀는지다. */
  let inDialog: (d: { input: { value: string } }) => Promise<boolean> = async () => false;
  const env = vm.createContext({
    t: (s: string, v: Record<string, unknown> = {}) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    documentId: 'd1',
    homeData: null as unknown,
    fileReads: new Map(),
    api: async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/folder/pick')) {
        posts.push({ url, body: JSON.parse(init!.body!) });
        return pickAnswer();
      }
      if (init?.body) {
        posts.push({ url, body: JSON.parse(init.body) });
        return { ok: true, folder: (JSON.parse(init.body) as { path: string }).path, matched: 0, missing: 0, changed: 0 };
      }
      return { ok: true, uses: true, folder: null, defaultFolder: 'C:\\data\\works\\d1', mismatches: [] };
    },
    h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => (tag === 'input' ? { tag, attrs, value: attrs.value } : { tag, attrs, children }),
    button: (label: string, run: () => unknown, _cls?: string, attrs: Record<string, unknown> = {}) => {
      const b: Btn = {
        button: label,
        attrs,
        run,
        textContent: label,
        setAttribute(k: string, v: string) {
          if (k === 'aria-busy') this.busy = v;
        },
        removeAttribute(k: string) {
          if (k === 'aria-busy') delete this.busy;
        },
      };
      buttons.push(b);
      return b;
    },
    confirmDialog: async (_title: string, _list: unknown, opts: { extra: unknown; focus: { value: string } }) => {
      const d = { extra: opts.extra, input: opts.focus };
      dialogs.push(d);
      return inDialog(d);
    },
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    refusalText: (r: { reason?: string; summary?: string }) => (r.reason === 'picker_busy' ? '폴더 고르는 창이 이미 열려 있습니다' : r.summary),
    workTitleOf: (id: string) => id,
    openWorkFolder: () => {},
    forgetFiles: () => {},
    refreshFolderBand: async () => {},
  });
  vm.runInContext(host.slice(from, to), env);
  const choose = () => vm.runInContext("chooseWorkFolder('d1')", env) as Promise<string>;
  const browseOf = () => buttons.filter((b) => b.button === '찾아보기').at(-1);

  // 고르는 방법이 없는 코어: [찾아보기] 가 없고 안내 글은 입력만 말한다
  env.homeData = { features: { workFolder: true, pickFolder: false } };
  assert.equal(await choose(), 'cancelled');
  assert.equal(browseOf(), undefined);
  assert.match(JSON.stringify(dialogs[0].extra), /이 컴퓨터의 폴더 경로를 입력합니다\./);
  assert.ok(!JSON.stringify(dialogs[0].extra).includes('찾아보기'));

  // 고르는 방법이 있는 코어: 입력 칸 옆에 [찾아보기] 가 있다
  env.homeData = { features: { workFolder: true, pickFolder: true } };
  let release!: (v: unknown) => void;
  pickAnswer = () => new Promise((resolve) => (release = resolve));
  inDialog = async (d) => {
    const b = browseOf()!;
    assert.equal(b.attrs['data-folder-pick'], '');
    // 누르면 창이 열려 있는 동안 기다린다고 보이고 다시 눌러도 요청을 더 보내지 않는다
    const pending = b.run() as Promise<void>;
    assert.deepEqual([b.disabled, b.textContent, b.busy], [true, '고르는 중', 'true']);
    await b.run();
    assert.equal(posts.filter((p) => p.url.endsWith('/folder/pick')).length, 1);
    release({ ok: true, path: 'C:\\고른\\폴더' });
    await pending;
    assert.deepEqual([b.disabled, b.textContent, b.busy], [false, '찾아보기', undefined]);
    assert.equal(d.input.value, 'C:\\고른\\폴더', '고른 경로가 입력 칸에 들어간다');
    // 취소하면 입력 칸은 그대로다
    pickAnswer = async () => ({ ok: true, path: null });
    await b.run();
    assert.equal(d.input.value, 'C:\\고른\\폴더');
    // 거절은 상태 줄에 알리고 입력 칸은 그대로다
    pickAnswer = async () => ({ ok: false, error: 'INVALID_STATE', reason: 'picker_busy', summary: 'busy' });
    await b.run();
    assert.deepEqual(statuses.at(-1), ['폴더 고르는 창을 쓰지 못했습니다: 폴더 고르는 창이 이미 열려 있습니다', true]);
    assert.equal(d.input.value, 'C:\\고른\\폴더');
    // 코어가 404 로 답해도(api 가 던짐) 버튼은 다시 눌린다
    pickAnswer = async () => {
      throw new Error('코어가 404 로 답했습니다');
    };
    await b.run();
    assert.deepEqual([b.disabled, statuses.at(-1)], [false, ['폴더 고르는 창을 쓰지 못했습니다: 코어가 404 로 답했습니다', true]]);
    return true;
  };
  assert.equal(await choose(), 'set');
  assert.match(JSON.stringify(dialogs[1].extra), /\[찾아보기\] 로 고릅니다/);
  // 고르기는 경로를 채울 뿐이고, [정하기] 를 눌러야 POST .../folder 로 정한다
  assert.deepEqual(posts.at(-1), { url: '/api/documents/d1/folder', body: { path: 'C:\\고른\\폴더' } });
  assert.deepEqual(posts.filter((p) => p.url.endsWith('/folder/pick')).map((p) => p.body), [{}, {}, {}, {}]);
});

test('호스트 화면의 작업 폴더 창: 칸을 비운 채 [정하기] 를 누르면 흐린 글자로 보인 기본 폴더로 정한다(rawdev 2026-12-21)', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf('async function chooseWorkFolder(doc, opts = {}) {');
  const to = host.indexOf('\nasync function saveTarget(doc) {', from);
  assert.ok(from > 0 && to > from);
  const DEFAULT = 'C:\\data\\works\\d1';
  let view: Record<string, unknown> = {};
  let defaultAnswer: Record<string, unknown> = { ok: true, folder: DEFAULT, created: true, owner: 'd1' };
  const posts: Array<{ url: string; body: unknown }> = [];
  const statuses: Array<[string, boolean]> = [];
  let bands = 0;
  const env = vm.createContext({
    t: (s: string, v: Record<string, unknown> = {}) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    documentId: 'd1',
    homeData: { features: { workFolder: true, pickFolder: false } },
    fileReads: new Map(),
    api: async (url: string, init?: { body?: string }) => {
      if (!init?.body) return view;
      posts.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/folder/default')) return defaultAnswer;
      return { ok: true, folder: (JSON.parse(init.body) as { path: string }).path, matched: 0, missing: 0, changed: 0 };
    },
    h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => (tag === 'input' ? { tag, attrs, value: attrs.value } : { tag, attrs, children }),
    button: (label: string) => ({ button: label }),
    // 사람이 칸을 비우고 [정하기] 를 누른다
    confirmDialog: async (_title: string, _list: unknown, opts: { focus: { value: string } }) => {
      opts.focus.value = '  ';
      return true;
    },
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    refusalText: (r: { summary?: string }) => r.summary,
    workTitleOf: (id: string) => id,
    openWorkFolder: () => {},
    forgetFiles: () => {},
    refreshFolderBand: async () => {
      bands++;
    },
    syncLinkSection: async () => null,
  });
  vm.runInContext(host.slice(from, to), env);
  const choose = (opts = '{}') => vm.runInContext(`chooseWorkFolder('d1', ${opts})`, env) as Promise<string>;

  // 아직 폴더가 없으면 창을 닫았을 때처럼 POST .../folder/default 로 기본 폴더를 만든다
  view = { ok: true, uses: true, folder: null, defaultFolder: DEFAULT };
  assert.equal(await choose(), 'set');
  assert.deepEqual(posts, [{ url: '/api/documents/d1/folder/default', body: {} }]);
  assert.deepEqual(statuses.at(-1), [`작업 폴더를 기본 폴더 ${DEFAULT} 로 정했습니다.`, false]);
  assert.equal(bands, 1);

  // 코어가 AI 를 위해 기본 폴더로 정해 둔 작업(unchosen)도 같다
  posts.length = 0;
  view = { ok: true, uses: true, folder: DEFAULT, unchosen: true, defaultFolder: DEFAULT };
  assert.equal(await choose('{ required: true }'), 'set');
  assert.deepEqual(posts.map((p) => p.url), ['/api/documents/d1/folder/default']);

  // 사람이 고른 다른 폴더를 쓰고 있었으면 기본 폴더의 경로로 바꾼다
  posts.length = 0;
  view = { ok: true, uses: true, folder: 'D:\\elsewhere', defaultFolder: DEFAULT };
  assert.equal(await choose(), 'set');
  assert.deepEqual(posts, [{ url: '/api/documents/d1/folder', body: { path: DEFAULT } }]);

  // 기본 폴더를 정하지 못하면 까닭을 알리고 정하지 않는다
  posts.length = 0;
  view = { ok: true, uses: true, folder: null, defaultFolder: DEFAULT };
  defaultAnswer = { ok: false, summary: '쓸 수 없는 폴더' };
  assert.equal(await choose(), 'refused');
  assert.deepEqual(statuses.at(-1), ['기본 작업 폴더를 정하지 못했습니다: 쓸 수 없는 폴더', true]);

  // 코어가 기본 폴더를 알려 주지 않으면 예전처럼 경로를 입력하라고 한다
  view = { ok: true, uses: true, folder: null };
  assert.equal(await choose(), 'refused');
  assert.deepEqual(statuses.at(-1), ['작업 폴더의 경로를 입력하세요', true]);
});
