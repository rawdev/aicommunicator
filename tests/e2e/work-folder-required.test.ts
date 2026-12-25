// 작업 폴더를 꼭 써야 하는 플러그인(work-folder.md 12절 32번, rawdev 2026-12-03 "필요한 플러그인만", "기본 폴더로 정하기"). manifest 에
// "workFolder": "required" 가 있는 시험용 쪽지 패키지(aic.fixture-folder)로 본다. AI 가 create_document 로 연 시작이 작업을 만들면 코어가 기본 폴더를 정하고
// describe_document 와 시작의 결과가 그 경로를 주는 것, 사람이 연 시작과 바로 만든 작업은 화면이 묻기 전까지 폴더가 없는 것, 사람이 창을 닫으면
// (POST .../folder/default) 기본 폴더로 정하는 것, AI 가 그런 화면을 더하면 폴더를 두는 것, 보관 작업은 원래 작업의 폴더를 쓰는 것, 그런 화면이 없는
// 작업은 그대로인 것을 본다. 화면 쪽(작업 폴더 창이 플러그인 화면보다 먼저 열리는 것, 닫으면 기본 폴더, 경로를 정하면 그 폴더)은 host.js 의 그 칸을
// vm 으로 따로 돌린다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { MARKER_FILE, WorkFolders } from '../../packages/core/src/files/folder.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { NOTES } from '../../packages/core/src/mcp/notes.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';

const COMPUTER = 'cdef0123'.repeat(4);
/** 작업 폴더를 꼭 써야 하는 시험용 패키지. 조작과 읽기는 파일 쪽지 패키지와 같다. */
const folderFixture = makePlugin({ ...fileFixture.manifest, id: 'aic.fixture-folder', title: '폴더 쪽지', workFolder: 'required' }, fileFixture.code, fileFixture.dir);
const plugins = new Map([fileFixture, folderFixture].map((p) => [p.manifest.id, p]));
let storage: Storage;
let auth: Auth;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
let outside: string;
let ai: Client;
let n = 0;
const rid = () => `wfreq-${(n += 1)}`;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-required-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-required-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'work-folder-required-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, ...(await res.json()) };
};
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
const folderView = (doc: string) => api(`/api/documents/${doc}/folder`);
const defaultDir = (doc: string) => path.join(dataDir, 'works', doc);
/** AI 의 MCP 도구를 부르고 답의 JSON 을 돌려준다. */
async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = (await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((c) => c.text ?? '').join('\n');
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return { raw: text };
  }
}
/** AI 가 create_document 로 시작을 열고 사람이 선택창에서 고른다. 시작의 결과다. */
async function startByAi(title: string, plugin: string): Promise<Record<string, any>> {
  const opened = await call('create_document', { title, plugin });
  assert.ok(opened.start, JSON.stringify(opened));
  const chosen = await api(`/api/starts/${opened.start}/choose`, { title });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  return chosen.start as Record<string, any>;
}

test('manifest 의 workFolder 는 list_plugins 와 화면의 플러그인 목록에 나온다', async () => {
  const listed = (await call('list_plugins', {})).plugins as Array<{ package: string; workFolder?: string }>;
  assert.equal(listed.find((p) => p.package === 'aic.fixture-folder')?.workFolder, 'required');
  assert.equal(listed.find((p) => p.package === 'aic.fixture-files')?.workFolder, undefined, '없는 플러그인에는 칸이 없다');
  assert.ok(engine.availablePlugins().some((p) => p.package === 'aic.fixture-folder' && p.workFolder === 'required'));
});

test('AI 가 연 시작: 작업이 시작될 때 코어가 기본 폴더를 정하고, 시작의 결과와 describe_document 가 실제 경로를 준다. 사람이 창을 닫으면 그 기본 폴더를 그대로 쓴다', async () => {
  const start = await startByAi('동영상 작업', 'aic.fixture-folder');
  assert.equal(start.status, 'created');
  const doc = start.document as string;
  const dir = defaultDir(doc);
  assert.equal(start.workFolder, dir, '시작의 결과에 코어가 정한 폴더가 있다');
  // 처음 파일을 쓸 때처럼 폴더와 표시 파일을 만든다
  assert.equal(fs.statSync(dir).isDirectory(), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, MARKER_FILE), 'utf8')).work, doc);
  // list_documents 의 start 와 describe_document 가 그 경로를 준다
  const listed = await call('list_documents', {});
  assert.deepEqual(listed.start.work_folder, { path: dir, required: true });
  const described = await call('describe_document', { document: doc });
  assert.deepEqual(described.work_folder, { path: dir, required: true });
  // 화면은 플러그인 화면을 올리기 전에 작업 폴더 창을 한 번 연다(코어가 AI 를 위해 정했고 사람은 아직 고르지 않았다)
  let view = await folderView(doc);
  assert.deepEqual([view.folder, view.required, view.unchosen], [fs.realpathSync(dir), ['aic.fixture-folder'], true], JSON.stringify(view));
  // 사람이 창을 닫으면(기본 폴더로 정하기) 같은 폴더를 쓰고 다시 묻지 않는다
  const kept = await api(`/api/documents/${doc}/folder/default`, {});
  assert.deepEqual([kept.ok, kept.folder, kept.created], [true, dir, false], JSON.stringify(kept));
  view = await folderView(doc);
  assert.deepEqual([view.folder, view.unchosen], [fs.realpathSync(dir), false]);
  // 다시 describe_document 해도 같은 폴더다
  assert.deepEqual((await call('describe_document', { document: doc })).work_folder, { path: dir, required: true });
});

test('AI 가 연 시작: 사람이 창에서 다른 경로를 정하면 그 폴더를 쓰고, AI 도 그 경로를 받는다', async () => {
  const start = await startByAi('녹음 작업', 'aic.fixture-folder');
  const doc = start.document as string;
  assert.equal((await folderView(doc)).unchosen, true);
  const chosen = path.join(outside, '녹음');
  const set = await api(`/api/documents/${doc}/folder`, { path: chosen });
  assert.equal(set.ok, true, JSON.stringify(set));
  const view = await folderView(doc);
  assert.deepEqual([view.folder, view.unchosen], [chosen, false]);
  assert.deepEqual((await call('describe_document', { document: doc })).work_folder, { path: chosen, required: true });
});

test('사람이 연 시작과 바로 만든 작업: 화면이 묻기 전에는 폴더를 만들지 않는다. 창을 닫으면(POST .../folder/default) 기본 폴더를 만들어 정한다', async () => {
  // 화면의 [새 작업] 이 연 시작
  const opened = await api('/api/starts', {});
  const chosen = await api(`/api/starts/${opened.start.id}/choose`, { title: '사람의 동영상', plugin: 'aic.fixture-folder' });
  assert.equal(chosen.start.status, 'created', JSON.stringify(chosen));
  const doc = chosen.start.document as string;
  assert.equal(chosen.start.workFolder, undefined, '사람이 연 시작은 화면이 먼저 묻는다');
  assert.equal(fs.existsSync(defaultDir(doc)), false);
  let view = await folderView(doc);
  assert.deepEqual([view.folder, view.defaultFolder, view.required, view.unchosen], [null, defaultDir(doc), ['aic.fixture-folder'], false]);
  // 창을 닫으면 기본 폴더를 만들어 정한다
  const out = await api(`/api/documents/${doc}/folder/default`, {});
  assert.deepEqual([out.ok, out.folder, out.created, out.owner], [true, defaultDir(doc), true, doc], JSON.stringify(out));
  assert.match(out.summary, /the default folder was created/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(defaultDir(doc), MARKER_FILE), 'utf8')).work, doc);
  view = await folderView(doc);
  assert.deepEqual([view.folder, view.unchosen], [fs.realpathSync(defaultDir(doc)), false]);

  // 처음 화면의 종류 버튼(POST /api/documents)으로 바로 만든 작업도 같다
  const made = await api('/api/documents', { title: '바로 만든 동영상', plugin: 'aic.fixture-folder' });
  assert.ok(made.documentId, JSON.stringify(made));
  assert.equal(fs.existsSync(defaultDir(made.documentId)), false);
  assert.deepEqual((await folderView(made.documentId)).required, ['aic.fixture-folder']);
});

test('그런 화면이 없는 작업은 그대로다: 폴더를 만들지 않고 describe_document 는 지금처럼 기본 폴더만 알린다', async () => {
  const start = await startByAi('쪽지 작업', 'aic.fixture-files');
  const doc = start.document as string;
  assert.equal(start.workFolder, undefined);
  assert.equal((await call('list_documents', {})).start.work_folder, undefined);
  assert.deepEqual((await call('describe_document', { document: doc })).work_folder, { path: null, default: defaultDir(doc) });
  assert.equal(fs.existsSync(defaultDir(doc)), false, '폴더를 만들지 않는다');
  const view = await folderView(doc);
  assert.deepEqual([view.folder, view.required, view.unchosen], [null, [], false]);
});

test('AI 가 기존 작업에 그런 화면을 더하면(add_instance) 폴더를 두고 답에 그 경로를 싣는다. 다른 화면을 더하면 싣지 않는다', async () => {
  const made = await api('/api/documents', { title: '나중에 더하기', plugin: 'aic.fixture-files' });
  const doc = made.documentId as string;
  const other = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.fixture-files', title: '쪽지 둘' });
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.equal(other.work_folder, undefined);
  assert.equal(fs.existsSync(defaultDir(doc)), false);
  const added = await call('add_instance', { document: doc, request_id: rid(), base_revision: await latestOf(doc), package: 'aic.fixture-folder' });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.work_folder, { path: defaultDir(doc), required: true });
  assert.equal(fs.statSync(defaultDir(doc)).isDirectory(), true);
  const view = await folderView(doc);
  assert.deepEqual([view.folder, view.required, view.unchosen], [fs.realpathSync(defaultDir(doc)), ['aic.fixture-folder'], true]);
});

test('보관 작업: 그런 화면을 보관 작업으로 옮기면 보관 작업이 폴더를 쓰고, 폴더는 원래 작업의 것이다', async () => {
  const made = await api('/api/documents', { title: '보관할 동영상', plugin: 'aic.fixture-folder' });
  const doc = made.documentId as string;
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: added.instance });
  assert.equal(sw.switched, true, JSON.stringify(sw));
  const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: ['p1'], moveId: 'mv-required-1' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const archive = moved.archive.document as string;
  // 옮긴 화면은 원래 작업에서 빠지므로 원래 작업은 폴더가 꼭 있어야 하지 않다
  assert.deepEqual((await folderView(doc)).required, []);
  assert.deepEqual((await folderView(archive)).required, ['aic.fixture-folder']);
  // AI 가 보관 작업을 읽으면 원래 작업의 기본 폴더를 정한다. 보관 작업의 기본 폴더는 만들지 않는다
  assert.deepEqual((await call('describe_document', { document: archive })).work_folder, { path: defaultDir(doc), required: true });
  assert.equal(fs.existsSync(defaultDir(archive)), false);
  const view = await folderView(archive);
  assert.deepEqual([view.folder, view.archiveOf, view.unchosen], [fs.realpathSync(defaultDir(doc)), doc, true]);
  // 사람이 보관 작업의 창을 닫아도 원래 작업의 폴더다
  const kept = await api(`/api/documents/${archive}/folder/default`, {});
  assert.deepEqual([kept.folder, kept.owner, kept.created], [defaultDir(doc), doc, false], JSON.stringify(kept));
  assert.equal((await folderView(archive)).unchosen, false);
});

test('POST .../folder/default: AI 키는 403, GET 은 405, 폴더 기능이 없는 코어는 folder_unavailable 이다', async () => {
  const made = await api('/api/documents', { title: '거절', plugin: 'aic.fixture-folder' });
  const doc = made.documentId as string;
  assert.equal((await api(`/api/documents/${doc}/folder/default`, {}, aiKey)).status, 403);
  assert.equal((await api(`/api/documents/${doc}/folder/default`)).status, 405);
  const here = engine.workFolders;
  engine.workFolders = null;
  try {
    const off = await api(`/api/documents/${doc}/folder/default`, {});
    assert.deepEqual([off.ok, off.reason], [false, 'folder_unavailable'], JSON.stringify(off));
    // 폴더 기능이 없는 코어의 describe_document 는 지금과 같다
    assert.equal((await call('describe_document', { document: doc })).work_folder, undefined);
  } finally {
    engine.workFolders = here;
  }
  assert.equal(fs.existsSync(defaultDir(doc)), false);
});

test('AI 의 안내: 화면을 위해 스스로 만든 파일은 그 화면의 폴더(screen_folder.full_path)에 먼저 쓰고 add_file 로 넣으며, 임시 폴더를 쓰지 않는다. 폴더가 꼭 있어야 하는 작업은 늘 폴더가 있다', () => {
  // 12절 33번에서 work_folder.path 대신 화면의 폴더에 쓰게 바꾸었다. 안내문에서 describe_document 의 작업 폴더 안내(notes.ts)로 옮겼다(draft_guide_split.md 2.3절 Work folder)
  // 규칙은 그대로 두고 짧게 줄였다(2026-12-10). 꼭 있어야 하는 작업에 늘 폴더가 있다는 것은 할 일이 아니라 뺐다
  assert.ok(NOTES.workFolder.includes('Write a file for a screen in its screen_folder.full_path (create it if needed; never a temp folder), then add it with add_file'));
  assert.ok(!GUIDE.includes('screen_folder'), GUIDE);
});

// ---- 화면(host.js) ----

/** host.js 에서 from 부터 to 앞까지. */
function hostSlice(host: string, from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a > 0 && b > a, `${from} .. ${to}`);
  return host.slice(a, b);
}

test('호스트 화면: 그런 화면이 있는 작업은 플러그인 화면을 올리기 전에 작업 폴더 창을 연다. 닫으면 기본 폴더로 정하고 상태 줄이 경로를 알리며, 경로를 정하면 그 폴더다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const folderPart = hostSlice(host, 'async function chooseWorkFolder(doc, opts = {}) {', '\nasync function saveTarget(doc) {');
  const screenPart = hostSlice(host, 'async function showScreen() {', '\n// 위쪽 줄의 "지금: 이름(id)"');
  const notePart = hostSlice(host, 'function noteAfterOpen(text) {', '\nfunction lineIcon(name) {');
  /** 일어난 차례. 창, 코어 부름, 화면 올리기. */
  const events: string[] = [];
  const statuses: Array<[string, boolean]> = [];
  const dialogs: Array<{ extra: unknown; cancel?: string }> = [];
  /** 코어의 GET .../folder 답. */
  let view: Record<string, unknown> = {};
  /** 창에서 무엇을 할지. 답이 [정하기] 를 눌렀는지다. */
  let inDialog: (input: { value: string }) => boolean = () => false;
  /** POST .../folder 의 답. */
  let setAnswer: (p: string) => Record<string, unknown> = (p) => ({ ok: true, folder: p, matched: 0, missing: 0, changed: 0 });
  const frameAttrs: Record<string, string> = {};
  const env = vm.createContext({
    refreshSyncBand: () => {}, // 연결된 파일의 띠(파일 동기화)는 이 시험이 보는 것이 아니다
    syncLinkSection: async () => null, // 작업 폴더 창 안의 연결 칸도 이 시험이 보는 것이 아니다
    t: (s: string, v: Record<string, unknown> = {}) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    documentId: 'd1',
    homeData: { features: { workFolder: true, pickFolder: false } },
    fileReads: new Map(),
    statusNote: null,
    statusNoteOnce: null,
    api: async (url: string, init?: { method?: string; body?: string }) => {
      events.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/screen')) return { ok: true, instance: 'p1', kind: 'concept', title: '폴더 쪽지', ui: '/plugin/aic.fixture-folder/ui/index.html' };
      if (url.endsWith('/folder/default')) return { ok: true, folder: 'C:\\data\\works\\d1', created: true, owner: 'd1' };
      if (url.endsWith('/folder') && init?.body) return setAnswer((JSON.parse(init.body) as { path: string }).path);
      if (url.endsWith('/folder')) return view;
      throw new Error(`모르는 주소 ${url}`);
    },
    h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => (tag === 'input' ? { tag, attrs, value: attrs.value } : { tag, attrs, children }),
    button: (label: string, run: () => unknown, _cls?: string, attrs: Record<string, unknown> = {}) => ({ button: label, attrs, run }),
    confirmDialog: async (_title: string, _list: unknown, opts: { extra: unknown; focus: { value: string }; cancel?: string }) => {
      events.push('dialog');
      dialogs.push({ extra: opts.extra, cancel: opts.cancel });
      return inDialog(opts.focus);
    },
    renderQuestions: () => {},
    setStatus: (text: string, bad = false) => statuses.push([text, bad]),
    refusalText: (r: { summary?: string }) => r.summary,
    workTitleOf: (id: string) => id,
    openWorkFolder: () => {},
    forgetFiles: () => {},
    refreshFolderBand: async () => {
      events.push('band');
    },
    // showScreen 의 나머지. 화면 올리기만 적는다
    shownInstance: null,
    blockedShown: false,
    screenKind: 'concept',
    frameReady: true,
    newScreenGeneration: () => {},
    refreshUndo: () => {},
    renderLinkLights: () => {},
    // AI 가 보인 곳의 띠는 DOM 을 쓴다. tests/e2e/host-show.test.ts 가 본다
    renderAiShowBand: () => {},
    resendShow: () => {},
    leaveLinkScreen: () => {},
    post: () => events.push('post change'),
    setTimeout: () => 0,
    frame: {
      getAttribute: (k: string) => frameAttrs[k] ?? null,
      setAttribute: (k: string, v: string) => {
        frameAttrs[k] = v;
        if (k === 'src') events.push(`frame ${v}`);
      },
      cloneNode() {
        return this;
      },
      replaceWith() {},
    },
  });
  vm.runInContext(`${folderPart}\n${hostSlice(host, 'function loadFrame(src, shownFor) {', '\nfunction isSteps')}\n${screenPart}\n${notePart}`, env);
  const show = () => vm.runInContext('showScreen()', env) as Promise<void>;
  const reset = () => {
    events.length = 0;
    statuses.length = 0;
    dialogs.length = 0;
    for (const k of Object.keys(frameAttrs)) delete frameAttrs[k];
    env.statusNote = null;
    env.statusNoteOnce = null;
  };

  // 1. 폴더가 없고 그런 화면이 있다: 창이 먼저 열리고, 닫으면 기본 폴더로 정한 뒤 화면을 올린다
  view = { ok: true, uses: true, folder: null, defaultFolder: 'C:\\data\\works\\d1', required: ['aic.fixture-folder'], unchosen: false, mismatches: [] };
  inDialog = () => false;
  await show();
  assert.deepEqual(events, [
    'GET /api/documents/d1/folder',
    'GET /api/documents/d1/folder',
    'dialog',
    'POST /api/documents/d1/folder/default',
    'band',
    'GET /api/documents/d1/screen',
    'frame /plugin/aic.fixture-folder/ui/index.html',
  ]);
  assert.equal(dialogs[0].cancel, '기본 폴더로 정하기', '[취소] 대신 [기본 폴더로 정하기] 다');
  const said = JSON.stringify(dialogs[0].extra);
  assert.match(said, /이 화면은 작업 폴더가 있어야 합니다\. 폴더를 정하지 않으면 기본 폴더를 씁니다\./);
  assert.match(said, /\[기본 폴더로 정하기\] 를 누르면 C:\\\\data\\\\works\\\\d1 를 만들어 정합니다\./);
  assert.deepEqual(statuses.at(-1), ['작업 폴더를 고르지 않아 기본 폴더 C:\\data\\works\\d1 로 정했습니다. 위쪽 줄의 폴더 버튼에서 바꿀 수 있습니다', false]);
  // 작업을 연 뒤의 알림이 그 경로를 덮지 않는다
  vm.runInContext("noteAfterOpen('새로 만들었습니다: 동영상')", env);
  assert.deepEqual(statuses.at(-1), ['새로 만들었습니다: 동영상. 작업 폴더를 고르지 않아 기본 폴더 C:\\data\\works\\d1 로 정했습니다. 위쪽 줄의 폴더 버튼에서 바꿀 수 있습니다', false]);
  assert.equal(env.statusNote, statuses.at(-1)![0], '개념을 읽은 뒤의 상태 줄에도 앞에 붙는다');

  // 2. 경로를 정하면 그 폴더이고 기본 폴더를 정하지 않는다
  reset();
  inDialog = (input) => {
    input.value = 'D:\\영상\\작업';
    return true;
  };
  await show();
  assert.deepEqual(events, [
    'GET /api/documents/d1/folder',
    'GET /api/documents/d1/folder',
    'dialog',
    'POST /api/documents/d1/folder',
    'band',
    'GET /api/documents/d1/screen',
    'frame /plugin/aic.fixture-folder/ui/index.html',
  ]);
  assert.match(statuses.at(-1)![0], /작업 폴더를 D:\\영상\\작업 로 정했습니다/);

  // 3. 코어가 경로를 거절하면 까닭을 알리고 창을 다시 연다. 입력한 경로는 그대로 둔다
  reset();
  let tries = 0;
  setAnswer = (p) => (tries === 1 ? { ok: false, error: 'INVALID_INPUT', reason: 'folder_too_broad', summary: '너무 넓은 폴더' } : { ok: true, folder: p, matched: 0, missing: 0, changed: 0 });
  const typed: string[] = [];
  inDialog = (input) => {
    typed.push(input.value);
    tries += 1;
    input.value = tries === 1 ? 'C:\\' : 'C:\\작업';
    return true;
  };
  await show();
  assert.deepEqual(events.filter((e) => e === 'dialog' || e.startsWith('POST') || e.startsWith('frame')), ['dialog', 'POST /api/documents/d1/folder', 'dialog', 'POST /api/documents/d1/folder', 'frame /plugin/aic.fixture-folder/ui/index.html']);
  assert.deepEqual(typed, ['', 'C:\\'], '두 번째 창에는 거절된 경로가 들어 있다');
  assert.ok(statuses.some(([s, bad]) => s === '너무 넓은 폴더' && bad));
  setAnswer = (p) => ({ ok: true, folder: p, matched: 0, missing: 0, changed: 0 });

  // 4. 코어가 AI 를 위해 기본 폴더로 정해 두었으면(unchosen) 한 번 연다. 그 폴더가 입력 칸에 있고 그렇다고 알린다
  reset();
  view = { ...view, folder: 'C:\\data\\works\\d1', unchosen: true };
  inDialog = () => false;
  await show();
  assert.ok(events.includes('dialog') && events.includes('POST /api/documents/d1/folder/default'));
  assert.match(JSON.stringify(dialogs[0].extra), /AI 가 쓸 수 있게 기본 폴더로 정해 두었습니다/);
  assert.ok(events.indexOf('dialog') < events.indexOf('frame /plugin/aic.fixture-folder/ui/index.html'));

  // 5. 그런 화면이 없거나, 사람이 이미 폴더를 정했거나, 폴더 기능이 없는 코어면 묻지 않고 바로 올린다
  for (const [what, v, home] of [
    ['그런 화면이 없음', { ...view, folder: null, required: [], unchosen: false }, { features: { workFolder: true } }],
    ['폴더를 정함', { ...view, folder: 'D:\\영상', unchosen: false }, { features: { workFolder: true } }],
    ['폴더 기능이 없는 코어', { ...view, folder: null, unchosen: false }, { features: { workFolder: false } }],
    ['폴더의 상태를 읽지 못함', { ok: false, error: 'TARGET_NOT_FOUND', summary: '없음' }, { features: { workFolder: true } }],
  ] as const) {
    reset();
    view = v as Record<string, unknown>;
    env.homeData = home;
    await show();
    assert.ok(!events.includes('dialog'), what);
    assert.ok(!events.some((e) => e.includes('/folder/default')), what);
    assert.ok(events.includes('frame /plugin/aic.fixture-folder/ui/index.html'), what);
  }
  env.homeData = { features: { workFolder: true } };

  // 6. 같은 작업에 두 번 불러도 창은 하나다
  reset();
  view = { ok: true, uses: true, folder: null, defaultFolder: 'C:\\data\\works\\d1', required: ['aic.fixture-folder'], unchosen: false, mismatches: [] };
  let release!: (v: boolean) => void;
  const waiting = new Promise<boolean>((r) => (release = r));
  env.confirmDialog = async (_title: string, _list: unknown, opts: { extra: unknown }) => {
    events.push('dialog');
    dialogs.push({ extra: opts.extra });
    return waiting;
  };
  const both = Promise.all([vm.runInContext("askRequiredFolder('d1')", env), vm.runInContext("askRequiredFolder('d1')", env)]);
  for (let i = 0; i < 50 && !events.includes('dialog'); i += 1) await new Promise((r) => setTimeout(r, 5));
  release(false);
  await both;
  assert.equal(events.filter((e) => e === 'dialog').length, 1);
  assert.equal(events.filter((e) => e.endsWith('/folder/default')).length, 1);
});

test('호스트 화면: 화면들의 플러그인이 바뀌면(화면을 더함) 작업 폴더를 꼭 써야 하는지 다시 묻는다. 작업을 연 뒤 처음 읽을 때와 바뀌지 않았을 때는 묻지 않는다', async () => {
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const part = hostSlice(host, 'async function readInstances() {', '\nfunction renderInstances() {');
  const asked: string[] = [];
  let instances: Array<{ id: string; package: string; kind: string }> = [{ id: 'p1', package: 'aic.fixture-files', kind: 'concept' }];
  const env = vm.createContext({
    refreshSyncBand: () => {}, // 연결된 파일의 띠(파일 동기화)는 이 시험이 보는 것이 아니다
    documentId: 'd1',
    instancesSeq: 0,
    instancesState: null,
    instanceKinds: null,
    artifactLinkIds: '',
    // 위쪽 줄의 외부 연결 표시(external-links.md 11절 6번)는 이 시험과 상관없다
    linkLightsKey: '',
    refreshLinkLights: () => {},
    frameEdit: null,
    screenLoading: null,
    shownInstance: 'p1',
    screenKind: 'concept',
    api: async () => ({ ok: true, instances, editing: { id: 'p1' } }),
    setStatus: () => {},
    renderInstances: () => {},
    renderQuestions: () => {},
    // AI 가 보인 곳의 띠(화면 제목을 쓴다)는 보이는 것이 없다. tests/e2e/host-show.test.ts 가 본다
    aiShowing: null,
    renderAiShowBand: () => {},
    loadArtifactLinks: () => {},
    askRequiredFolder: async (doc: string) => {
      asked.push(doc);
    },
  });
  vm.runInContext(part, env);
  const read = () => vm.runInContext('readInstances()', env) as Promise<void>;
  await read();
  assert.deepEqual(asked, [], '작업을 연 뒤 처음 읽을 때는 showScreen 이 물었다');
  await read();
  assert.deepEqual(asked, [], '바뀌지 않았으면 묻지 않는다');
  instances = [...instances, { id: 'p2', package: 'aic.fixture-folder', kind: 'concept' }];
  await read();
  assert.deepEqual(asked, ['d1'], '화면을 더하면 묻는다');
  await read();
  assert.deepEqual(asked, ['d1']);
  // 다른 작업으로 바뀐 뒤 처음 읽을 때는 묻지 않는다
  env.documentId = 'd2';
  await read();
  assert.deepEqual(asked, ['d1']);
});
