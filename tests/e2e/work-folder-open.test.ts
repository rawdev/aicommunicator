// 작업 폴더(work-folder.md 12절 26번에서 28번, 15절 9번): 사람이 작업 폴더를 파일 관리자로 여는 POST .../folder/open 과, AI 의 save_output 과 add_file
// 답의 full_path, 결과물 탭의 작업 폴더 줄과 [폴더에 저장]. 여는 방법(opts.openFolder)은 연 경로를 적어 두는 가짜다. 사람은 실제 호스트 API 로, AI 는
// MCP 로 쓴다. 시험의 엔진은 켠 코어(start.ts)처럼 작업 폴더를 쓰고(engine.workFolders), data 폴더와 기다림은 시험의 것이다. 파일을 쓰는 플러그인은
// 시험용 패키지(tests/fixtures/file-fixture.ts)다. 작업 폴더에는 큰 파일만 들므로(15절 2번) 큰 파일의 기준을 낮춰(64KB) 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_GUIDE } from '../../packages/core/src/mcp/tool-guide.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { AI_SAVED_FOLDER_LINE, AI_SAVED_LINE } from '../../packages/core/src/concept/concept.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { NOTES } from '../../packages/core/src/mcp/notes.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';

const COMPUTER = 'abcd0123'.repeat(4);
const LARGE = 64 * 1024;
/** 큰 파일의 기준을 넘는 PNG(압축하지 않음). */
const bigPng = (color: number[]) => encodePng(200, 200, { color, level: 0 });
let storage: Storage;
let auth: Auth;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
/** 데이터 폴더 밖의 시험 폴더(사람의 프로젝트 폴더 흉내). */
let outside: string;
let ai: Client;
/** 가짜 openFolder 가 받은 경로. */
const opened: string[] = [];
/** 가짜 openFolder 가 돌려줄 값(파일 관리자를 켰는지). */
let openResult = true;
let n = 0;
const rid = () => `wfopen-${(n += 1)}`;
const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));
/** 작업의 첫 화면(p1)의 폴더. 그 화면의 결과물과 사본이 든다(work-folder.md 12절 33번). */
const SCREEN = 'aic-screens/aic.fixture-files/p1';
const newFolders = (e: Engine) => new WorkFolders(e, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-open-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-open-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  engine.workFolders = newFolders(engine);
  server = await startCoreServer({ engine, auth, plugins, port: 0, openFolder: (folder) => (opened.push(folder), openResult) });
  ai = new Client({ name: 'work-folder-open-ai', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
});

after(async () => {
  await ai.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const headers = (key = humanKey) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });
const api = async (p: string, body?: unknown, key = humanKey, at = server.url) => {
  const res = await fetch(`${at}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: headers(key), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, ...(await res.json()) };
};
const openFolder = (doc: string, body: unknown = {}, key = humanKey, at = server.url) => api(`/api/documents/${doc}/folder/open`, body, key, at);
const upload = async (doc: string, name: string, bytes: Buffer | string) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { authorization: `Bearer ${humanKey}`, 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) });
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as { file: { id: string; path?: string; location: string } };
};
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
async function op(doc: string, steps: unknown[]) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
async function work(title: string): Promise<string> {
  const made = await api('/api/documents', { title, plugin: 'aic.fixture-files' });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
/** AI 의 MCP 도구를 부르고 답의 JSON 을 돌려준다. */
async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = (await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((c) => c.text ?? '').join('\n');
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}
/** 파일을 쓴 뒤 수정 시각을 settleMs 보다 앞으로 돌린다. 기다리지 않고 바로 넣게 한다. */
function writeOld(file: string, bytes: Buffer | string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
}

test('폴더 열기: 사람의 키로 작업 폴더를 연다. sub 가 aic-files 나 aic-outputs 면 그 폴더가 있을 때 그것을, 없으면 작업 폴더를 연다. 폴더를 만들지 않는다', async () => {
  const doc = await work('폴더 열기');
  const defaultDir = path.join(dataDir, 'works', doc);
  // 아직 폴더가 없으면 열지 않고, 만들지도 않는다
  opened.length = 0;
  const unset = await openFolder(doc);
  assert.deepEqual([unset.status, unset.ok, unset.reason], [200, false, 'folder_not_set'], JSON.stringify(unset));
  assert.match(unset.summary, /made the first time a file is written/);
  assert.equal(fs.existsSync(defaultDir), false, '열려고 폴더를 만들지 않는다');
  assert.deepEqual(opened, []);
  // 작은 파일은 DB 에 두므로 폴더를 만들지 않는다(15절 1번)
  await upload(doc, 'small.png', encodePng(8, 8));
  assert.equal((await openFolder(doc)).reason, 'folder_not_set');
  assert.equal(fs.existsSync(defaultDir), false);
  // 처음 폴더에 파일을 쓰면(큰 파일) 기본 폴더가 생기고 그 폴더를 연다
  await upload(doc, 'a.png', bigPng([255, 0, 0, 255]));
  const folder = fs.realpathSync(defaultDir);
  const whole = await openFolder(doc);
  assert.deepEqual([whole.ok, whole.folder, whole.sub], [true, folder, null], JSON.stringify(whole));
  assert.deepEqual(opened, [folder]);
  const files = await openFolder(doc, { sub: 'aic-files' });
  assert.deepEqual([files.ok, files.folder, files.sub], [true, path.join(folder, 'aic-files'), 'aic-files']);
  // aic-outputs 가 아직 없으면 작업 폴더를 열고 aic-outputs 를 만들지 않는다
  const outputs = await openFolder(doc, { sub: 'aic-outputs' });
  assert.deepEqual([outputs.ok, outputs.folder, outputs.sub], [true, folder, null]);
  assert.equal(fs.existsSync(path.join(folder, 'aic-outputs')), false);
  assert.deepEqual(opened, [folder, path.join(folder, 'aic-files'), folder]);
  // sub 는 두 이름만 받는다. 요청의 경로는 받지 않는다
  for (const sub of ['..', '../..', outside, 'aic-files/..', 'AIC-FILES', '', 1]) {
    const bad = await openFolder(doc, { sub });
    assert.deepEqual([bad.ok, bad.error], [false, 'INVALID_INPUT'], `${JSON.stringify(sub)}: ${JSON.stringify(bad)}`);
  }
  assert.equal(opened.length, 3, '거절한 요청은 아무것도 열지 않는다');
  // AI 키는 열지 못한다. GET 은 받지 않는다
  assert.equal((await openFolder(doc, {}, aiKey)).status, 403);
  assert.equal((await api(`/api/documents/${doc}/folder/open`)).status, 405);
  assert.equal(opened.length, 3);
  // 파일 관리자를 켜지 못하면 ok 가 false 이고 연 곳을 알린다(저장소의 [폴더 열기] 와 같다)
  openResult = false;
  try {
    const failed = await openFolder(doc);
    assert.deepEqual([failed.status, failed.ok, failed.folder], [200, false, folder]);
  } finally {
    openResult = true;
  }
});

test('폴더 열기: aic-outputs 가 폴더 밖을 가리키는 링크(접합점)면 그곳을 열지 않고 작업 폴더를 연다', async () => {
  const doc = await work('링크 열기');
  const dir = path.join(outside, 'link-open');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  const target = path.join(outside, 'link-open-target');
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(dir, 'aic-outputs'), process.platform === 'win32' ? 'junction' : 'dir');
  opened.length = 0;
  const out = await openFolder(doc, { sub: 'aic-outputs' });
  assert.deepEqual([out.ok, out.folder, out.sub], [true, fs.realpathSync(dir), null], JSON.stringify(out));
  assert.deepEqual(opened, [fs.realpathSync(dir)]);
});

test('폴더 열기: 정한 폴더가 이 컴퓨터에 없으면 folder_missing 이고 폴더를 다시 만들지 않는다', async () => {
  const doc = await work('없는 폴더');
  const dir = path.join(outside, 'gone');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  fs.rmSync(dir, { recursive: true, force: true });
  opened.length = 0;
  const out = await openFolder(doc);
  assert.deepEqual([out.ok, out.reason, out.details?.folder], [false, 'folder_missing', dir], JSON.stringify(out));
  assert.equal(fs.existsSync(dir), false, '없는 폴더를 만들지 않는다');
  assert.deepEqual(opened, []);
});

test('폴더 열기: 폴더 기능이 없는 코어만 folder_unavailable 이다(15절 8번, 저장소 종류는 보지 않는다)', async () => {
  const doc = await work('폴더 없는 코어');
  const here = engine.workFolders;
  engine.workFolders = null;
  try {
    opened.length = 0;
    const out = await openFolder(doc);
    assert.deepEqual([out.ok, out.reason], [false, 'folder_unavailable'], JSON.stringify(out));
    assert.deepEqual(opened, []);
  } finally {
    engine.workFolders = here;
  }
});

test('폴더 열기: 보관 작업은 원래 작업의 폴더를 연다. AI 의 add_file 이 보관 작업에 넣은 파일의 full_path 도 원래 작업의 폴더다', async () => {
  const doc = await work('보관 열기');
  const f1 = await upload(doc, 'moved.png', bigPng([200, 100, 0, 255]));
  await op(doc, [{ op: 'note.add', input: { text: f1.file.id } }]);
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: added.instance });
  assert.equal(sw.switched, true, JSON.stringify(sw));
  const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: ['p1'], moveId: 'mv-open-1' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const archive = moved.archive.document as string;
  const docFolder = fs.realpathSync(path.join(dataDir, 'works', doc));
  opened.length = 0;
  const out = await openFolder(archive, { sub: 'aic-files' });
  assert.deepEqual([out.ok, out.folder, out.sub], [true, path.join(docFolder, 'aic-files'), 'aic-files'], JSON.stringify(out));
  assert.deepEqual(opened, [path.join(docFolder, 'aic-files')]);
  assert.equal(fs.existsSync(path.join(dataDir, 'works', archive)), false, '보관 작업의 폴더를 만들지 않는다');
  // 보관 작업에 AI 가 넣은 큰 그림은 원래 작업의 폴더에 복사되고 full_path 가 그곳이다
  const pic = bigPng([5, 5, 200, 255]);
  writeOld(path.join(outside, 'archive-pic.png'), pic);
  const viaAi = await call('add_file', { document: archive, path: path.join(outside, 'archive-pic.png') });
  assert.equal(viaAi.ok, true, JSON.stringify(viaAi));
  const af = viaAi.file as Record<string, unknown>;
  assert.deepEqual([af.path, af.full_path], ['aic-files/archive-pic.png', path.join(docFolder, 'aic-files', 'archive-pic.png')]);
  assert.ok(fs.readFileSync(af.full_path as string).equals(pic));
});

test('폴더 열기: 여는 방법이 없는 코어(AIC_NO_BROWSER)는 저장소의 [폴더 열기] 처럼 404 로 답하고 /api/home 의 features.openFolder 가 false 다', async () => {
  const doc = await work('여는 방법 없음');
  // 같은 저장소를 쓰는 두 번째 코어. 여는 방법(openFolder)을 주지 않는다
  const bareEngine = new Engine(storage, runner, plugins);
  bareEngine.workFolders = newFolders(bareEngine);
  const bare = await startCoreServer({ engine: bareEngine, auth, plugins, port: 0 });
  try {
    assert.equal((await api('/api/home', undefined, humanKey, bare.url)).features.openFolder, false);
    assert.equal((await api('/api/home')).features.openFolder, true);
    // 폴더가 없다는 거절은 여는 방법과 상관없이 같다
    assert.equal((await openFolder(doc, {}, humanKey, bare.url)).reason, 'folder_not_set');
    await upload(doc, 'b.png', bigPng([6, 6, 6, 255]));
    const out = await openFolder(doc, {}, humanKey, bare.url);
    assert.deepEqual([out.status, out.error], [404, 'This core does not open folders'], JSON.stringify(out));
    assert.equal((await openFolder(doc, {}, aiKey, bare.url)).status, 403);
  } finally {
    await bare.close();
  }
});

test('full_path: save_output 과 add_file 은 작업 폴더의 파일에만 이 컴퓨터의 절대 경로를 주고, 저장한 파일 목록에는 상대 경로가 있다. 사람의 화면이 부른 저장의 답에는 없다', async () => {
  const doc = await work('전체 경로');
  // to_folder 로 쓴 사본의 경로와 전체 경로
  const saved = await call('save_output', { document: doc, format: 'svg', to_folder: true });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const folder = fs.realpathSync(path.join(dataDir, 'works', doc));
  assert.equal(saved.path, `${SCREEN}/files.svg`);
  assert.equal(saved.full_path, path.join(folder, ...SCREEN.split('/'), 'files.svg'));
  assert.ok(fs.existsSync(saved.full_path as string), 'full_path 에 파일이 있다');
  assert.ok(String(saved.summary).endsWith(`. ${AI_SAVED_FOLDER_LINE}`), String(saved.summary));
  // 저장한 파일 목록(결과물 탭)의 줄에는 사본의 상대 경로가 있다
  const listed = (await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ id: string; path?: string; copy?: string }>;
  assert.deepEqual([listed.find((o) => o.id === saved.output)?.path, listed.find((o) => o.id === saved.output)?.copy], [undefined, `${SCREEN}/files.svg`]);
  // 사람의 화면이 부른 저장은 플러그인 화면으로 가므로 절대 경로를 싣지 않는다(폴더에만 둔 큰 결과물이어도)
  const before = engine.fileLimits;
  engine.fileLimits = { ...before, largeBytes: 100 };
  let byScreen: Record<string, unknown>;
  try {
    byScreen = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  } finally {
    engine.fileLimits = before;
  }
  assert.equal(byScreen.ok, true, JSON.stringify(byScreen));
  assert.equal(byScreen.path, `${SCREEN}/files.svg`);
  assert.equal(byScreen.full_path, undefined);
  assert.ok(!JSON.stringify(byScreen).includes(folder), '답에 폴더의 절대 경로가 없다');
  // add_file: 폴더 안의 큰 파일은 그 자리, 폴더 밖의 큰 그림은 aic-files/ 로 복사한 곳이 full_path 다
  const clip = Buffer.alloc(LARGE + 4096, 9);
  writeOld(path.join(folder, 'media', 'clip.mp4'), clip);
  const inPlace = await call('add_file', { document: doc, path: path.join(folder, 'media', 'clip.mp4') });
  assert.equal(inPlace.ok, true, JSON.stringify(inPlace));
  const f1 = inPlace.file as Record<string, unknown>;
  assert.deepEqual([f1.location, f1.path, f1.full_path], ['folder', 'media/clip.mp4', path.join(folder, 'media', 'clip.mp4')]);
  const pic = bigPng([0, 120, 0, 255]);
  writeOld(path.join(outside, 'full-pic.png'), pic);
  const copied = await call('add_file', { document: doc, path: path.join(outside, 'full-pic.png') });
  const f2 = copied.file as Record<string, unknown>;
  assert.deepEqual([f2.location, f2.path, f2.full_path], ['folder', 'aic-files/full-pic.png', path.join(folder, 'aic-files', 'full-pic.png')]);
  assert.ok(fs.readFileSync(f2.full_path as string).equals(pic));
  // 같은 바이트를 다시 넣으면 있던 파일이고 그 full_path 다
  const again = await call('add_file', { document: doc, path: path.join(outside, 'full-pic.png') });
  assert.deepEqual([again.existed, (again.file as Record<string, unknown>).full_path], [true, f2.full_path]);
});

test('full_path: DB 에 둔 파일과 결과물(15절 1번, 3번)에는 없다', async () => {
  const doc = await work('DB 의 파일');
  const saved = await call('save_output', { document: doc, format: 'svg' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual([saved.path, saved.full_path], [undefined, undefined]);
  assert.ok(String(saved.summary).endsWith(`. ${AI_SAVED_LINE}`), String(saved.summary));
  const pic = encodePng(7, 7, { color: [90, 0, 0, 255] });
  writeOld(path.join(outside, 'db-pic.png'), pic);
  const added = await call('add_file', { document: doc, path: path.join(outside, 'db-pic.png') });
  assert.equal(added.ok, true, JSON.stringify(added));
  const f = added.file as Record<string, unknown>;
  assert.deepEqual([f.location, f.path, f.full_path], ['db', undefined, undefined]);
});

test('호스트 화면의 결과물 탭: 작업 폴더를 쓰는 코어면 모든 작업에 폴더 줄과 [폴더 정하기] 나 [폴더 바꾸기] 가 있고, [폴더 열기] 는 폴더가 정해져 있고 features.openFolder 일 때만 aic-outputs 를 연다. DB 의 결과물 줄마다 [폴더에 저장] 만 있고 [내려받기] 는 없다(12절 31번). 작업 폴더를 쓰지 않는 코어는 [내려받기] 다', async () => {
  // host.js 의 결과물 목록 칸을 따로 돌린다(save-output.test.ts 의 같은 시험과 같은 방법). h 와 button 은 모양만 남기는 가짜다
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf('let outputList = [];');
  const to = host.indexOf('\n/**\n * 키를 머리글로 보내 받은 바이트를', from);
  assert.ok(from > 0 && to > from);
  // 저장할 곳(saveTarget)과 저장한 뒤의 상태 줄(folderSavedStatus)은 작업 폴더 칸의 것을 그대로 쓴다
  const from2 = host.indexOf('async function saveTarget(doc) {');
  const to2 = host.indexOf('\n/**\n * 작업 폴더를 이 컴퓨터의 파일 관리자로 연다', from2);
  assert.ok(from2 > 0 && to2 > from2);
  type Node = { tag?: string; attrs?: Record<string, unknown>; children?: unknown[]; button?: string };
  const el = { hidden: true, children: [] as Node[], replaceChildren(...c: Node[]) { this.children = c; } };
  const clicks: Array<{ label: string; run: () => unknown }> = [];
  const opens: unknown[][] = [];
  const chooses: unknown[] = [];
  const posts: Array<{ url: string; body: unknown }> = [];
  const statuses: string[] = [];
  const refreshed: string[] = [];
  const outputs: Array<Record<string, unknown>> = [
    { id: 'out1', fileName: 'map.svg', base: 'h3', bytes: 2048, path: 'aic-outputs/map.svg' },
    { id: 'out2', fileName: 'old.svg', base: 'h2', bytes: 10 },
    { id: 'out3', fileName: 'kept.svg', base: 'h2', bytes: 10, copy: 'aic-outputs/kept.svg' },
  ];
  const env = vm.createContext({
    t: (s: string, v: Record<string, unknown> = {}) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    documentId: 'd1',
    outputListEl: el,
    api: async (url: string, init?: { body?: string }) => {
      if (init?.body) {
        posts.push({ url, body: JSON.parse(init.body) });
        return { ok: true, output: 'out2', path: 'aic-outputs/old.svg', full_path: 'C:\\w\\d1\\aic-outputs\\old.svg', renamed: false };
      }
      // 저장하기 전에 폴더가 정해져 있는지 본다(saveTarget)
      if (url === '/api/documents/d1/folder') return { ok: true, ...(env.folderState as { view: object }).view };
      return { ok: true, outputs };
    },
    h: (tag: string, attrs: Record<string, unknown>, ...children: unknown[]) => ({ tag, attrs, children }),
    button: (label: string, onClick: () => unknown, _cls?: string, extra: Record<string, unknown> = {}) => {
      clicks.push({ label, run: onClick });
      return { button: label, attrs: extra };
    },
    downloadOutput: async () => 0,
    setStatus: (m: string) => statuses.push(m),
    reducedNote: () => '',
    refusalText: (r: { summary?: string }) => r.summary,
    openWorkFolder: (...a: unknown[]) => opens.push(a),
    chooseWorkFolder: (doc: unknown) => chooses.push(doc),
    refreshFolderBand: () => refreshed.push('folder'),
    folderState: null as unknown,
    homeData: null as unknown,
  });
  vm.runInContext(host.slice(from, to), env);
  vm.runInContext(host.slice(from2, to2), env);
  const render = async (folderState: unknown, openFolder: boolean, workFolder = true) => {
    env.folderState = folderState;
    env.homeData = { features: { openFolder, workFolder } };
    clicks.length = 0;
    await vm.runInContext('refreshOutputs()', env);
    return el.children;
  };
  const text = (n: unknown): string => (typeof n === 'string' ? n : n && typeof n === 'object' ? ((n as Node).button ?? ((n as Node).children ?? []).map(text).join('')) : '');
  const click = async (label: string, nth = 0) => clicks.filter((c) => c.label === label)[nth].run();
  // 폴더 기능이 없는 코어는 폴더 줄도 [폴더에 저장] 도 없다. 빈 칸(null)이 글로 들어가지 않는다
  let kids = await render({ doc: 'd1', view: { uses: false, folder: null, defaultFolder: null } }, true, false);
  assert.deepEqual(kids.map((k) => k.tag), ['h3', 'div', 'div', 'div']);
  assert.ok(kids.every((k) => k !== null && typeof k === 'object'), '빈 칸이 없다');
  assert.deepEqual(clicks.map((c) => c.label), ['내려받기', '내려받기', '내려받기']);
  // 정한 폴더가 있으면 경로 줄과 [폴더 바꾸기], [폴더 열기](aic-outputs)
  kids = await render({ doc: 'd1', view: { uses: true, folder: 'C:\\w\\d1', defaultFolder: null } }, true);
  assert.deepEqual(kids.map((k) => k.tag), ['div', 'h3', 'div', 'div', 'div']);
  assert.equal(kids[0].attrs!['data-output-folder'], 'C:\\w\\d1');
  assert.equal(text(kids[0]), '작업 폴더: C:\\w\\d1폴더 바꾸기폴더 열기');
  const openBtn = kids[0].children!.find((c) => (c as Node)?.button === '폴더 열기') as Node;
  assert.equal(openBtn.attrs!['data-folder-open'], 'aic-outputs');
  await click('폴더 열기');
  assert.deepEqual(opens, [['d1', 'aic-outputs']]);
  // [폴더 바꾸기] 는 작업 목록 줄의 [작업 폴더] 와 같은 경로 입력 창을 연다
  await click('폴더 바꾸기');
  assert.deepEqual(chooses, ['d1']);
  // 저장한 파일의 줄: 폴더에만 둔 것은 경로가 있고 [폴더에 저장] 이 없다. DB 에 둔 것은 [폴더에 저장] 이 있고, 사본이 있으면 그 경로를 보인다
  assert.equal(kids[2].attrs!['data-output-path'], 'aic-outputs/map.svg');
  assert.match(text(kids[2]), /out1, aic-outputs\/map\.svg, 기준 h3, 2KB/);
  assert.ok(!text(kids[2]).includes('폴더에 저장'));
  // 진짜 h 는 null 속성을 넣지 않는다
  assert.equal(kids[3].attrs!['data-output-path'], null);
  assert.match(text(kids[3]), /^old\.svgout2, 기준 h2, 1KB폴더에 저장$/);
  // 작업 폴더를 쓰는 코어에는 브라우저로 내려받는 버튼이 없다(rawdev 2026-12-03 "결과 저장에서 내려받는 형식도 필요없어")
  assert.ok(!clicks.some((c) => c.label === '내려받기'), clicks.map((c) => c.label).join(','));
  assert.equal(((kids[3].children ?? []).find((c) => (c as Node)?.button === '폴더에 저장') as Node).attrs!['data-output-to-folder'], 'out2');
  assert.equal(kids[4].attrs!['data-output-copy'], 'aic-outputs/kept.svg');
  assert.match(text(kids[4]), /out3, 기준 h2, 1KB, 폴더의 사본 aic-outputs\/kept\.svg/);
  // [폴더에 저장] 은 사람의 경로로 그 결과물을 보내고, 목록과 폴더의 상태를 다시 읽는다
  refreshed.length = 0;
  await click('폴더에 저장');
  // 폴더가 없을 때 기본 폴더를 만들지 않도록 requireFolder 로 부른다(12절 31번)
  assert.deepEqual(posts, [{ url: '/api/documents/d1/folder/save', body: { output: 'out2', requireFolder: true } }]);
  assert.match(statuses.at(-1)!, /old\.svg 을 작업 폴더에 저장했습니다: C:\\w\\d1\\aic-outputs\\old\.svg/);
  assert.deepEqual(refreshed, ['folder']);
  // 여는 방법이 없는 코어는 경로와 [폴더 바꾸기] 만 있다
  kids = await render({ doc: 'd1', view: { uses: true, folder: 'C:\\w\\d1', defaultFolder: null } }, false);
  assert.equal(text(kids[0]), '작업 폴더: C:\\w\\d1폴더 바꾸기');
  // 아직 폴더가 없으면 기본 폴더를 알리고 [폴더 정하기] 가 있다. 폴더에 쓴 결과 파일이 있으면 폴더의 상태를 다시 읽는다
  refreshed.length = 0;
  kids = await render({ doc: 'd1', view: { uses: true, folder: null, defaultFolder: 'C:\\data\\works\\d1' } }, true);
  assert.equal(text(kids[0]), '작업 폴더: 아직 없습니다. 처음 파일을 쓸 때 C:\\data\\works\\d1 를 만듭니다.폴더 정하기');
  assert.deepEqual(refreshed, ['folder']);
  await click('폴더 정하기');
  assert.deepEqual(chooses, ['d1', 'd1']);
  // 저장한 파일이 없어도 폴더 줄은 보인다
  outputs.length = 0;
  kids = await render({ doc: 'd1', view: { uses: true, folder: 'C:\\w\\d1', defaultFolder: null } }, true);
  assert.equal(el.hidden, false);
  assert.deepEqual(kids.map((k) => k.tag), ['div']);
  // 다른 작업의 폴더 상태는 쓰지 않는다
  kids = await render({ doc: 'd2', view: { uses: true, folder: 'C:\\w\\d2', defaultFolder: null } }, true);
  assert.equal(el.hidden, true);
});

test('호스트 화면의 위쪽 줄: 작업을 열었고 features.workFolder 면 작업 폴더 버튼이 보이고, 누르면 같은 경로 입력 창(chooseWorkFolder)이 열리며, 폴더를 정하면 title 이 그 경로로 바뀐다(12절 29번)', async () => {
  // index.html 의 버튼. 처음에는 숨겨 두고 폴더 아이콘 하나다
  const html = fs.readFileSync(new URL('../../packages/host-ui/src/index.html', import.meta.url), 'utf8');
  const tag = html.match(/<button[^>]*id="workFolderOpen"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(tag, '위쪽 줄에 작업 폴더 버튼이 있다');
  assert.match(tag[0], /\bhidden\b/);
  assert.match(tag[0], /class="icon-btn"/);
  assert.match(tag[1], /<svg[^>]*aria-hidden="true"><path d="M2 4h4l1\.5 1\.5H14v7H2z"\/><\/svg>/);
  assert.ok(html.indexOf('id="workFolderOpen"') > html.indexOf('id="sideArtifact"') && html.indexOf('id="workFolderOpen"') < html.indexOf('id="watchState"'), '결과물 버튼 다음에 있다');
  // host.js 의 작업 폴더 칸(띠, 버튼, 경로 입력 창)을 따로 돌린다. h 와 button 은 모양만 남기는 가짜다
  const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const from = host.indexOf("const folderBand = document.getElementById('folderBand');");
  const to = host.indexOf('\n/**\n * 작업 폴더를 이 컴퓨터의 파일 관리자로 연다', from);
  assert.ok(from > 0 && to > from);
  type Attrs = Record<string, unknown>;
  const makeEl = () => {
    const attrs: Record<string, string> = {};
    const on: Record<string, () => unknown> = {};
    return { hidden: true, attrs, on, children: [] as unknown[], setAttribute(k: string, v: string) { attrs[k] = v; }, addEventListener(k: string, f: () => unknown) { on[k] = f; }, replaceChildren(...c: unknown[]) { this.children = c; } };
  };
  const els: Record<string, ReturnType<typeof makeEl>> = { folderBand: makeEl(), workFolderOpen: makeEl(), syncRun: makeEl() };
  const btn = els.workFolderOpen;
  let folder: string | null = null;
  const gets: string[] = [];
  const posts: Array<{ url: string; body: unknown }> = [];
  const dialogs: Array<{ title: string; extra: { children: unknown[] } }> = [];
  let typed = '';
  const env = vm.createContext({
    document: { getElementById: (id: string) => els[id] },
    window: { addEventListener: () => {} },
    t: (s: string, v: Record<string, unknown> = {}) => s.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k])),
    documentId: null as string | null,
    homeData: null as unknown,
    outputList: [],
    fileReads: new Map(),
    api: async (url: string, init?: { body?: string }) => {
      if (init?.body) {
        const body = JSON.parse(init.body) as { path: string };
        posts.push({ url, body });
        folder = body.path;
        return { ok: true, folder, matched: 0, missing: 0, changed: 0 };
      }
      gets.push(url);
      return { ok: true, uses: true, folder, defaultFolder: 'C:\\data\\works\\d1', mismatches: [] };
    },
    h: (tag: string, attrs: Attrs, ...children: unknown[]) => (tag === 'input' ? { tag, attrs, value: attrs.value } : { tag, attrs, children }),
    button: (label: string, _onClick: () => unknown, _cls?: string, extra: Attrs = {}) => ({ button: label, attrs: extra }),
    confirmDialog: async (title: string, _list: unknown, opts: { extra: { children: unknown[] }; focus: { value: string } }) => {
      dialogs.push({ title, extra: opts.extra });
      opts.focus.value = typed;
      return true;
    },
    setStatus: () => {},
    refusalText: (r: { summary?: string }) => r.summary,
    renderOutputs: () => {},
    refreshOutputs: async () => {},
    dropFileReads: () => {},
    forgetFiles: () => {},
    workTitleOf: (id: string) => id,
    openWorkFolder: () => {},
  });
  vm.runInContext(host.slice(from, to), env);
  const refresh = () => vm.runInContext('refreshFolderBand()', env) as Promise<void>;
  // 작업이 없으면 숨긴다
  await refresh();
  assert.equal(btn.hidden, true);
  // 작업을 열었어도 폴더 기능이 없는 코어면 숨긴다
  env.documentId = 'd1';
  env.homeData = { features: { workFolder: false } };
  await refresh();
  assert.equal(btn.hidden, true);
  // 폴더 기능이 있는 코어면 보이고, 아직 폴더가 없으면 그렇다고 title 과 aria-label 에 적는다
  env.homeData = { features: { workFolder: true, openFolder: false } };
  await refresh();
  assert.equal(btn.hidden, false);
  assert.deepEqual([btn.attrs.title, btn.attrs['aria-label']], ['작업 폴더: 아직 없음', '작업 폴더: 아직 없음']);
  // 누르면 작업 목록 줄의 [작업 폴더] 와 같은 경로 입력 창을 연다
  typed = 'C:\\proj\\d1';
  gets.length = 0;
  await btn.on.click();
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].title, '작업 폴더');
  assert.match(JSON.stringify(dialogs[0].extra), /아직 정하지 않았습니다\. 처음 파일을 쓸 때 C:\\\\data\\\\works\\\\d1 를 만듭니다\./);
  assert.deepEqual(posts, [{ url: '/api/documents/d1/folder', body: { path: 'C:\\proj\\d1' } }]);
  // 폴더를 정한 뒤 상태를 다시 읽어 title 이 그 경로로 바뀐다
  assert.deepEqual(gets, ['/api/documents/d1/folder', '/api/documents/d1/folder']);
  assert.deepEqual([btn.attrs.title, btn.attrs['aria-label']], ['작업 폴더: C:\\proj\\d1', '작업 폴더: C:\\proj\\d1']);
  // 작업을 닫으면 다시 숨긴다
  env.documentId = null;
  await refresh();
  assert.equal(btn.hidden, true);
});

test('AI 의 안내: save_output, add_file 의 설명이 full_path 를 사람에게 알리라고 하고, 작업의 파일이 어디 있는지 물으면 work_folder.path 를 주라고 한다. AI 가 폴더를 여는 도구는 없다', async () => {
  // 작업 폴더의 안내는 안내문에서 describe_document 의 work_folder 에 붙는 안내(notes.ts)로 옮겼다(draft_guide_split.md 2.3절 Work folder)
  assert.ok(!GUIDE.includes('work_folder') && !GUIDE.includes('full_path'), GUIDE);
  assert.ok(NOTES.workFolder.includes('AIC keeps the rest (outputs: Saved files in the Outputs tab); when asked where files are, say so and give the folder path'));
  const tools = (await ai.listTools()).tools;
  // 도구 설명은 짧고 온전한 규칙은 read_tool_guide 의 도구 절에 있다(rawdev 2026-12-19)
  const desc = (name: string) => (tools.some((t) => t.name === name) ? TOOL_GUIDE[name] : '');
  assert.match(desc('save_output'), /full_path is where it is on this computer; tell the person that full path/);
  assert.match(desc('add_file'), /full_path, where it is on this computer; tell the person that full path/);
  assert.deepEqual(tools.filter((t) => /open/i.test(t.name) && /folder/i.test(t.name)).map((t) => t.name), [], 'AI 에게 폴더를 여는 도구가 없다');
});
