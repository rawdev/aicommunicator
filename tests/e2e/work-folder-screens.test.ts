// 화면마다의 폴더(work-folder.md 12절 33번, 34번, 15절 14번, rawdev 2026-12-03 "플러그인 별도 파일이 필요한 경우가 많아, 이 경우 작업 폴더 밑에
// 서브폴더를 만들고 작업하게 해", "화면마다", "그 화면의 모든 파일", "aic.video 처럼 id를 따라가게해", "폴더에 대한 설정이 ai에게 잘 전달되게 해줘").
// 화면 하나에 묶인 파일(그 화면이 더한 10MB 를 넘는 파일, 그 화면의 저장, 그 화면의 결과물의 사본과 큰 결과물, AI 가 그 화면을 위해 만든 파일)은
// 작업 폴더의 aic-screens/<플러그인 id>/<인스턴스 id>/ 에 든다. 사람은 실제 호스트 API 로, AI 는 MCP 로 쓴다. 큰 파일의 기준은 낮춰(64KB) 본다.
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
import { screenFolderPath, WorkFolders } from '../../packages/core/src/files/folder.ts';
import { GUIDE } from '../../packages/core/src/mcp/mcp.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { checkManifest } from '../../packages/manifest/src/index.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { koreanHost } from './host-lang.ts';

const COMPUTER = '5a5a5a5a'.repeat(4);
const LARGE = 64 * 1024;
/** 플러그인 id 가 Windows 의 장치 이름(con)으로 시작하는 쪽지 패키지. manifest 의 id 규칙은 지나지만 폴더 이름으로는 쓸 수 없다. */
const deviceFixture = makePlugin({ ...fileFixture.manifest, id: 'con.files', title: '장치 이름 쪽지' }, fileFixture.code, fileFixture.dir);
/** 작업 폴더가 꼭 있어야 하는 쪽지 패키지(12절 32번). */
const folderFixture = makePlugin({ ...fileFixture.manifest, id: 'aic.fixture-folder', title: '폴더 쪽지', workFolder: 'required' }, fileFixture.code, fileFixture.dir);
const plugins = new Map([fileFixture, deviceFixture, folderFixture].map((p) => [p.manifest.id, p]));
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let aiKey: string;
let humanKey: string;
let dataDir: string;
/** 데이터 폴더 밖의 시험 폴더(사람의 프로젝트 폴더 흉내). */
let outside: string;
let ai: Client;
let n = 0;
const rid = () => `wfscr-${(n += 1)}`;
/** 가짜 openFolder 가 받은 폴더. */
const opened: string[] = [];

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-screens-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-screens-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({
    engine,
    auth,
    plugins,
    port: 0,
    openFolder: (folder: string) => {
      opened.push(folder);
      return true;
    },
  });
  ai = new Client({ name: 'work-folder-screens-ai', version: '1.0' });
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

const auth = (key = humanKey) => ({ authorization: `Bearer ${key}` });
const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, ...(await res.json()) };
};
/** 화면의 pickFile, addFile 과 같은 올리기. instance 는 파일을 더한 화면이다(호스트가 붙인다). */
const upload = async (doc: string, name: string, bytes: Buffer | string, instance?: string) => {
  const q = new URLSearchParams({ name, ...(instance ? { instance } : {}) });
  const res = await fetch(`${server.url}/api/documents/${doc}/files?${q}`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) });
  return res.json() as Promise<{ ok: boolean; file: { id: string; location: string; path?: string }; reason?: string; summary?: string }>;
};
const fileRes = (doc: string, id: string) => fetch(`${server.url}/api/documents/${doc}/files/${id}`, { headers: auth() });
const latestOf = async (doc: string) => (await api(`/api/documents/${doc}/waiting`)).latest as string;
async function op(doc: string, steps: unknown[]) {
  const out = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc), steps });
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
async function work(title: string, plugin = 'aic.fixture-files'): Promise<string> {
  const made = await api('/api/documents', { title, plugin });
  assert.ok(made.documentId, JSON.stringify(made));
  return made.documentId as string;
}
/** 같은 플러그인의 화면 하나를 더한다(AI 의 add_instance 와 같다). */
async function addScreen(doc: string): Promise<string> {
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  return added.instance;
}
async function switchTo(doc: string, to: string) {
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to });
  assert.equal(sw.switched, true, JSON.stringify(sw));
}
const setFolder = (doc: string, p: string, key = humanKey) => api(`/api/documents/${doc}/folder`, { path: p }, key);
const folderView = (doc: string) => api(`/api/documents/${doc}/folder`);
const resolve = (doc: string, body: unknown) => api(`/api/documents/${doc}/folder/resolve`, body);
/** AI 의 MCP 도구를 부르고 답의 JSON 을 돌려준다. JSON 이 아니면 { raw } 다. */
async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = (await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((c) => c.text ?? '').join('\n');
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { raw: text };
  }
}
/** 파일을 쓴 뒤 수정 시각을 settleMs 보다 앞으로 돌린다. 기다리지 않고 바로 견주게 한다. */
function writeOld(file: string, bytes: Buffer | string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
}
/** 큰 파일의 기준(64KB)을 넘는 바이트. */
const big = (seed: number) => Buffer.alloc(LARGE + 4096, seed);
/** 작은 파일(DB 에 든다). */
const small = (seed: number) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(200, seed)]);
const at = (folder: string, rel: string) => path.join(folder, ...rel.split('/'));
type Described = { instances: Array<{ id: string; kind: string; screen_folder?: { path: string; full_path?: string } }>; work_folder?: Record<string, unknown> };

test('screenFolderPath: 플러그인 id 와 인스턴스 id 로만 짓고, 다른 컴퓨터에서 경로의 한 마디로 쓸 수 없는 id 는 folder_path_unsafe 로 거절한다', () => {
  assert.equal(screenFolderPath('aic.video', 'p4'), 'aic-screens/aic.video/p4');
  assert.equal(screenFolderPath('rawdev.novel', 'archive-p2'), 'aic-screens/rawdev.novel/archive-p2');
  for (const [pkg, inst] of [
    ['..', 'p1'],
    ['a/b', 'p1'],
    ['.git', 'p1'],
    ['aic.video', '..'],
    ['aic.video', 'p1/x'],
    ['aic.video', 'p1.'],
    ['aic.video', 'nul'],
    ['con.files', 'p1'],
    ['aic.video', ''],
    ['aic.video', 'a:b'],
    [3, 'p1'],
  ] as const) {
    assert.throws(() => screenFolderPath(pkg, inst), (e: { reason?: string }) => e.reason === 'folder_path_unsafe', `${String(pkg)} ${inst}`);
  }
  // manifest 의 id 규칙은 장치 이름으로 시작하는 id(con.files)를 막지 않는다. 그래서 코어가 쓸 때 본다
  assert.equal(checkManifest(deviceFixture.manifest), null);
});

test('화면이 더한 큰 파일은 그 화면의 폴더에 쓰고 작은 파일은 DB 에 둔다. 화면을 밝히지 않은 큰 파일(옛 호스트, AI 가 복사하는 그림)은 지금처럼 aic-files/ 다. 화면마다 폴더가 따로다', async () => {
  const doc = await work('화면의 큰 파일');
  const dir = path.join(outside, 'screen-big');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  const p2 = await addScreen(doc);
  assert.equal(p2, 'p2');
  // 폴더는 처음 쓸 때 만든다(2절 11번)
  assert.equal(fs.existsSync(path.join(real, 'aic-screens')), false);
  const clip = await upload(doc, 'clip.mp4', big(1), 'p1');
  assert.equal(clip.ok, true, JSON.stringify(clip));
  assert.deepEqual([clip.file.location, clip.file.path], ['folder', 'aic-screens/aic.fixture-files/p1/clip.mp4']);
  assert.ok(fs.readFileSync(at(real, 'aic-screens/aic.fixture-files/p1/clip.mp4')).equals(big(1)));
  // 작은 파일은 화면을 밝혀도 DB 다
  const wav = await upload(doc, 'jump.wav', small(1), 'p1');
  assert.deepEqual([wav.file.location, wav.file.path], ['db', undefined]);
  // 다른 화면의 파일은 그 화면의 폴더다
  const other = await upload(doc, 'other.mp4', big(2), 'p2');
  assert.equal(other.file.path, 'aic-screens/aic.fixture-files/p2/other.mp4');
  // 화면을 밝히지 않으면 aic-files/ 다
  const plain = await upload(doc, 'plain.bin', big(3));
  assert.equal(plain.file.path, 'aic-files/plain.bin');
  assert.deepEqual(fs.readdirSync(path.join(real, 'aic-screens', 'aic.fixture-files')).sort(), ['p1', 'p2']);
  // 화면의 폴더의 파일도 지금처럼 원본을 읽는다
  await op(doc, [{ op: 'note.add', input: { text: clip.file.id } }]);
  const read = await fileRes(doc, clip.file.id);
  assert.equal(read.status, 200);
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(big(1)));
  // 없는 인스턴스는 화면에 묶지 않고 aic-files/ 에 쓴다
  const unknown = await upload(doc, 'unknown.bin', big(4), 'p99');
  assert.equal(unknown.file.path, 'aic-files/unknown.bin');
});

test('사람의 저장(downloadFile, saveOutput, [폴더에 저장])과 AI 의 save_output to_folder 는 그 화면의 폴더에 쓴다. 큰 결과물도 그 화면의 폴더다', async () => {
  const doc = await work('화면의 저장');
  const dir = path.join(outside, 'screen-save');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  const p2 = await addScreen(doc);
  await switchTo(doc, p2);
  const f = await upload(doc, 'jump.wav', small(5), p2);
  await op(doc, [{ op: 'note.add', input: { text: f.file.id } }]);
  // downloadFile(그 화면의 파일)
  const saved = await api(`/api/documents/${doc}/folder/save`, { file: f.file.id, instance: p2 });
  assert.deepEqual([saved.ok, saved.path, saved.full_path], [true, 'aic-screens/aic.fixture-files/p2/jump.wav', at(real, 'aic-screens/aic.fixture-files/p2/jump.wav')], JSON.stringify(saved));
  assert.ok(fs.readFileSync(saved.full_path).equals(small(5)));
  // 화면의 saveOutput 과 결과물 탭의 [폴더에 저장](결과물의 instance 가 그 화면)
  const out = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg', instance: p2 });
  assert.equal(out.ok, true, JSON.stringify(out));
  const copied = await api(`/api/documents/${doc}/folder/save`, { output: out.output, requireFolder: true });
  assert.equal(copied.path, 'aic-screens/aic.fixture-files/p2/files.svg', JSON.stringify(copied));
  // 저장한 파일 목록(결과물 탭)에는 그 상대 경로가 보인다
  const listed = (await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ id: string; instance: string; copy?: string }>;
  assert.deepEqual(listed.map((o) => [o.id, o.instance, o.copy]), [[out.output, p2, 'aic-screens/aic.fixture-files/p2/files.svg']]);
  // AI 의 save_output to_folder 는 그 결과물의 화면의 폴더에 쓴다
  const byAi = await call('save_output', { document: doc, instance: 'p1', format: 'svg', to_folder: true });
  assert.equal(byAi.ok, true, JSON.stringify(byAi));
  assert.deepEqual([byAi.path, byAi.full_path], ['aic-screens/aic.fixture-files/p1/files.svg', at(real, 'aic-screens/aic.fixture-files/p1/files.svg')]);
  // 10MB 를 넘어 폴더에만 두는 큰 결과물도 그 화면의 폴더다
  const before = engine.fileLimits;
  engine.fileLimits = { ...before, largeBytes: 10 };
  let bigOut: Record<string, unknown>;
  try {
    bigOut = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html', instance: p2 });
  } finally {
    engine.fileLimits = before;
  }
  assert.equal(bigOut.path, 'aic-screens/aic.fixture-files/p2/page.html', JSON.stringify(bigOut));
  assert.equal(fs.existsSync(path.join(real, 'aic-outputs')), false, '화면에 묶인 저장은 aic-outputs/ 에 쓰지 않는다');
  // [폴더 열기] 에 instance 를 주면 그 화면의 폴더를 연다. 없는 화면의 폴더면 작업 폴더다
  opened.length = 0;
  const open = await api(`/api/documents/${doc}/folder/open`, { instance: p2 });
  assert.deepEqual([open.ok, open.folder, open.screen, open.sub], [true, at(real, 'aic-screens/aic.fixture-files/p2'), 'aic-screens/aic.fixture-files/p2', null], JSON.stringify(open));
  const p3 = await addScreen(doc);
  const none = await api(`/api/documents/${doc}/folder/open`, { instance: p3 });
  assert.deepEqual([none.folder, none.screen], [real, undefined]);
  assert.deepEqual(opened, [at(real, 'aic-screens/aic.fixture-files/p2'), real]);
  assert.equal((await api(`/api/documents/${doc}/folder/open`, { instance: p2, sub: 'aic-outputs' })).error, 'INVALID_INPUT');
});

test('describe_document: 화면마다 screen_folder 가 있다. 폴더가 없으면 폴더 안의 경로만, 있으면 이 컴퓨터의 전체 경로도 준다. work_folder 도 늘 있다', async () => {
  const doc = await work('AI 가 보는 화면의 폴더');
  await addScreen(doc);
  let d = (await call('describe_document', { document: doc })) as unknown as Described;
  assert.deepEqual(d.work_folder, { path: null, default: path.join(dataDir, 'works', doc) });
  assert.deepEqual(
    d.instances.map((i) => [i.id, i.screen_folder]),
    [
      ['p1', { path: 'aic-screens/aic.fixture-files/p1' }],
      ['p2', { path: 'aic-screens/aic.fixture-files/p2' }],
    ],
  );
  assert.equal(fs.existsSync(path.join(dataDir, 'works', doc)), false, 'describe_document 는 폴더를 만들지 않는다');
  const dir = path.join(outside, 'describe');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  d = (await call('describe_document', { document: doc })) as unknown as Described;
  assert.deepEqual(d.work_folder, { path: real });
  assert.deepEqual(d.instances.map((i) => i.screen_folder), [
    { path: 'aic-screens/aic.fixture-files/p1', full_path: at(real, 'aic-screens/aic.fixture-files/p1') },
    { path: 'aic-screens/aic.fixture-files/p2', full_path: at(real, 'aic-screens/aic.fixture-files/p2') },
  ]);
  assert.equal(fs.existsSync(path.join(real, 'aic-screens')), false, '화면의 폴더는 처음 쓸 때 만든다');
});

test('AI 의 add_file: 화면의 폴더 안에 만든 파일을 넣는다. 큰 파일은 그 자리에서, 작은 파일은 DB 로 가져온다', async () => {
  const doc = await work('AI 가 만든 파일');
  const dir = path.join(outside, 'ai-made');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const d = (await call('describe_document', { document: doc })) as unknown as Described;
  const screen = d.instances[0].screen_folder!;
  // AI 가 그 화면을 위해 만든 파일을 screen_folder.full_path 에 쓴다(폴더가 없으면 AI 가 만든다)
  writeOld(path.join(screen.full_path!, 'made.mp4'), big(7));
  const bigAdd = await call('add_file', { document: doc, path: path.join(screen.full_path!, 'made.mp4') });
  assert.equal(bigAdd.ok, true, JSON.stringify(bigAdd));
  const bf = bigAdd.file as Record<string, unknown>;
  assert.deepEqual([bf.location, bf.path, bf.full_path], ['folder', `${screen.path}/made.mp4`, path.join(screen.full_path!, 'made.mp4')]);
  writeOld(path.join(screen.full_path!, 'beep.wav'), small(7));
  const smallAdd = await call('add_file', { document: doc, path: path.join(screen.full_path!, 'beep.wav') });
  assert.equal(smallAdd.ok, true, JSON.stringify(smallAdd));
  assert.deepEqual([(smallAdd.file as Record<string, unknown>).location, (smallAdd.file as Record<string, unknown>).path], ['db', undefined]);
});

test('지금 있는 파일: aic-files/ 와 aic-outputs/ 에 적힌 옛 파일은 옮기지 않고 적힌 경로로 읽고 지켜본다. 화면의 폴더의 파일도 같은 방법으로 어긋남을 알리고 되돌린다', async () => {
  const doc = await work('옛 파일');
  const dir = path.join(outside, 'old-files');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  // 1.2.0 이 쓰던 곳: 화면을 밝히지 않은 큰 파일(aic-files/)과 aic-outputs/ 의 결과물의 사본
  const old = await upload(doc, 'old.bin', big(8));
  assert.equal(old.file.path, 'aic-files/old.bin');
  const out = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  const svg = Buffer.from(await (await fetch(`${server.url}/api/documents/${doc}/outputs/${out.output}/file`, { headers: auth() })).arrayBuffer());
  writeOld(at(real, 'aic-outputs/files.svg'), svg);
  const sha = (await import('node:crypto')).createHash('sha256').update(svg).digest('hex');
  await storage.transaction(doc, (tx) => tx.setOutputCopies(out.output, [{ computer: COMPUTER, path: 'aic-outputs/files.svg', digest: sha, bytes: svg.length, at: new Date().toISOString() }]));
  // 새 파일은 화면의 폴더에 쓴다
  const fresh = await upload(doc, 'fresh.bin', big(9), 'p1');
  assert.equal(fresh.file.path, 'aic-screens/aic.fixture-files/p1/fresh.bin');
  await op(doc, [{ op: 'note.add', input: { text: old.file.id } }]);
  await op(doc, [{ op: 'note.add', input: { text: fresh.file.id } }]);
  // 옛 파일은 그 자리에 있고 그대로 읽힌다
  assert.ok(fs.readFileSync(at(real, 'aic-files/old.bin')).equals(big(8)));
  const read = await fileRes(doc, old.file.id);
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(big(8)));
  assert.deepEqual((await folderView(doc)).mismatches, []);
  assert.deepEqual(((await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ copy?: string }>).map((o) => o.copy), ['aic-outputs/files.svg']);
  // 옛 사본이 없어지면 띠가 알리고 [DB 에서 다시 쓰기] 가 그 경로에 다시 쓴다
  fs.rmSync(at(real, 'aic-outputs/files.svg'));
  let view = await folderView(doc);
  assert.deepEqual(view.mismatches.map((m: Record<string, unknown>) => [m.kind, m.path, m.state]), [['copy', 'aic-outputs/files.svg', 'missing']]);
  assert.equal((await resolve(doc, { kind: 'copy', id: out.output, action: 'rewrite' })).ok, true);
  assert.ok(fs.readFileSync(at(real, 'aic-outputs/files.svg')).equals(svg));
  // 옛 aic-files/ 의 파일과 화면의 폴더의 파일이 없어지면 알린다. AIC 안에 같은 바이트가 있으면 그 자리로 되돌린다(5절 4번)
  fs.rmSync(at(real, 'aic-files/old.bin'));
  fs.rmSync(at(real, 'aic-screens/aic.fixture-files/p1/fresh.bin'));
  view = await folderView(doc);
  await fileRes(doc, old.file.id);
  await fileRes(doc, fresh.file.id);
  view = await folderView(doc);
  assert.deepEqual(
    view.mismatches.map((m: Record<string, unknown>) => [m.id, m.path, m.state, m.canRestore]).sort(),
    [
      [fresh.file.id, 'aic-screens/aic.fixture-files/p1/fresh.bin', 'missing', false],
      [old.file.id, 'aic-files/old.bin', 'missing', false],
    ].sort(),
  );
  await storage.transaction(doc, async (tx) => {
    await tx.putBlobBytes(big(8));
    await tx.putBlobBytes(big(9));
  });
  view = await folderView(doc);
  assert.deepEqual(view.mismatches.map((m: Record<string, unknown>) => m.canRestore), [true, true]);
  for (const id of [old.file.id, fresh.file.id]) assert.equal((await resolve(doc, { kind: 'file', id, action: 'restore' })).ok, true);
  assert.ok(fs.readFileSync(at(real, 'aic-files/old.bin')).equals(big(8)));
  assert.ok(fs.readFileSync(at(real, 'aic-screens/aic.fixture-files/p1/fresh.bin')).equals(big(9)));
  assert.deepEqual((await folderView(doc)).mismatches, []);
});

test('id 를 경로로 쓸 수 없는 화면(플러그인 id con.files)은 큰 파일을 쓰지 않고 folder_path_unsafe 로 거절한다. 폴더를 만들지 않고 describe_document 에 screen_folder 가 없다', async () => {
  const doc = await work('장치 이름', 'con.files');
  const refused = await upload(doc, 'clip.mp4', big(11), 'p1');
  assert.deepEqual([refused.ok, refused.reason], [false, 'folder_path_unsafe'], JSON.stringify(refused));
  assert.equal(fs.existsSync(path.join(dataDir, 'works', doc)), false, '거절하기 전에 기본 폴더를 만들지 않는다');
  // 작은 파일은 DB 라 된다
  assert.equal((await upload(doc, 'beep.wav', small(11), 'p1')).file.location, 'db');
  const d = (await call('describe_document', { document: doc })) as unknown as Described;
  assert.equal(d.instances[0].screen_folder, undefined);
  // 화면의 저장도 거절한다
  const dir = path.join(outside, 'device');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const out = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  const saved = await api(`/api/documents/${doc}/folder/save`, { output: out.output, requireFolder: true });
  assert.deepEqual([saved.ok, saved.reason], [false, 'folder_path_unsafe'], JSON.stringify(saved));
  assert.deepEqual(fs.readdirSync(fs.realpathSync(dir)), ['.aic-work.json']);
});

test('보관 작업: 원래 작업의 폴더를 쓴다. 옮겨 온 화면은 원래 작업의 인스턴스 id 의 폴더(옮기기 전과 같은 폴더)이고, 보관 작업에서 더한 화면은 archive-<인스턴스 id> 다', async () => {
  const doc = await work('보관과 화면의 폴더');
  const dir = path.join(outside, 'archive-screens');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  const p2 = await addScreen(doc);
  // 옮기기 전에 p2 가 쓴 큰 파일
  const before = await upload(doc, 'before.mp4', big(12), p2);
  assert.equal(before.file.path, 'aic-screens/aic.fixture-files/p2/before.mp4');
  await switchTo(doc, p2);
  await op(doc, [{ op: 'note.add', input: { text: before.file.id } }]);
  await switchTo(doc, 'p1');
  // 사람의 변경이 공통에 들어야 옮길 수 있다. AI 의 빈 요청이 합친다
  const merged = await call('apply_operation', { document: doc, request_id: rid(), base_revision: await latestOf(doc), steps: [], done: true });
  assert.equal(merged.ok, true, JSON.stringify(merged));
  const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: [p2], moveId: 'mv-screens-1' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const archive = moved.archive.document as string;
  const inArchive = moved.moved[0].to as string;
  assert.equal(inArchive, 'p1', '보관 작업에서는 새 id 다');
  // 보관 작업의 p1 의 폴더는 원래 작업의 p2 의 폴더다
  let d = (await call('describe_document', { document: archive })) as unknown as Described;
  assert.deepEqual(d.instances.map((i) => [i.id, i.screen_folder]), [[inArchive, { path: 'aic-screens/aic.fixture-files/p2', full_path: at(real, 'aic-screens/aic.fixture-files/p2') }]]);
  const after = await upload(archive, 'after.mp4', big(13), inArchive);
  assert.equal(after.file.path, 'aic-screens/aic.fixture-files/p2/after.mp4');
  assert.deepEqual(fs.readdirSync(at(real, 'aic-screens/aic.fixture-files/p2')).sort(), ['after.mp4', 'before.mp4']);
  // 옮긴 파일 줄은 경로 그대로 읽힌다
  const af = ((await api(`/api/documents/${archive}/files`)).files as Array<{ id: string; fileName: string; path?: string }>).find((f) => f.fileName === 'before.mp4')!;
  assert.equal(af.path, 'aic-screens/aic.fixture-files/p2/before.mp4');
  assert.equal((await fileRes(archive, af.id)).status, 200);
  // 보관 작업에서 새로 더한 화면은 원래 작업의 id 와 겹치지 않는 archive-<id> 다
  const added = (await engine.addInstance({ documentId: archive, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(archive), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const own = await upload(archive, 'own.mp4', big(14), added.instance);
  assert.equal(own.file.path, `aic-screens/aic.fixture-files/archive-${added.instance}/own.mp4`);
  d = (await call('describe_document', { document: archive })) as unknown as Described;
  assert.deepEqual(d.instances.map((i) => i.screen_folder?.path), ['aic-screens/aic.fixture-files/p2', `aic-screens/aic.fixture-files/archive-${added.instance}`]);
  // 원래 작업의 p1 은 그대로 p1 의 폴더다. 보관 작업의 기본 폴더는 만들지 않는다
  const orig = (await call('describe_document', { document: doc })) as unknown as Described;
  assert.deepEqual(orig.instances.map((i) => [i.id, i.screen_folder?.path]), [['p1', 'aic-screens/aic.fixture-files/p1']]);
  assert.equal(fs.existsSync(path.join(dataDir, 'works', archive)), false);
});

test('폴더가 바뀌면 AI 가 read_changes 에서 한 번 읽는다(12절 34번). 새 경로와 화면의 폴더가 함께 바뀐다는 것을 적고, 자기가 정한 것과 이미 읽은 것은 다시 싣지 않는다', async () => {
  const doc = await work('폴더 알림');
  const changes = async () => String((await call('read_changes', { document: doc })).raw);
  assert.doesNotMatch(await changes(), /work folder/);
  const dir = path.join(outside, 'notice-a');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const real = fs.realpathSync(dir);
  const first = await changes();
  assert.match(first, /\nNotices\n/);
  assert.ok(first.includes(`set the work folder of this work on this computer: ${real}. The screen folders (screen_folder in describe_document) are now inside it, under aic-screens/. AIC did not move any file`), first);
  assert.doesNotMatch(await changes(), /work folder/, '한 번 읽으면 다시 싣지 않는다');
  // 같은 폴더를 다시 정하면 바뀐 것이 없어 알리지 않는다
  assert.equal((await setFolder(doc, dir)).ok, true);
  assert.doesNotMatch(await changes(), /work folder/);
  // AI 가 사람의 말로 정한 폴더는 AI 에게 다시 알리지 않는다
  const byAi = await call('set_work_folder', { document: doc, path: path.join(outside, 'notice-b') });
  assert.equal(byAi.ok, true, JSON.stringify(byAi));
  assert.doesNotMatch(await changes(), /work folder/);
  // 사람이 다시 바꾸면 새 경로를 알린다
  const third = path.join(outside, 'notice-c');
  assert.equal((await setFolder(doc, third)).ok, true);
  assert.ok((await changes()).includes(`set the work folder of this work on this computer: ${fs.realpathSync(third)}.`));
  // 작업 폴더가 꼭 있어야 하는 화면의 창을 사람이 닫아 기본 폴더로 정해도 알린다
  const req = await work('꼭 있어야 하는 폴더 알림', 'aic.fixture-folder');
  const kept = await api(`/api/documents/${req}/folder/default`, {});
  assert.equal(kept.created, true, JSON.stringify(kept));
  const note = String((await call('read_changes', { document: req })).raw);
  assert.ok(note.includes(`kept the default work folder of this work on this computer: ${kept.folder}.`), note);
});

test('호스트 화면: addFile 은 지금 보이는 화면(shownInstance)을 올리기에 붙이고, 큰 파일은 그 화면의 폴더에 든다', async () => {
  const HOST = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const slice = (from: string, to: string) => {
    const a = HOST.indexOf(from);
    const b = HOST.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
    return HOST.slice(a, b);
  };
  const doc = await work('화면의 addFile');
  const dir = path.join(outside, 'host-add');
  assert.equal((await setFolder(doc, dir)).ok, true);
  const p2 = await addScreen(doc);
  const code = [
    slice('async function api(path, init = {}) {', '\nfunction post(msg)'),
    slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView'),
    slice('function sizeText(bytes) {', '\n/** pickFile 의 accept'),
    slice('async function addableFileLimits(doc) {', '\n/**\n * 바이트 하나를 작업의 파일로 올린다'),
    slice('async function uploadWorkFile(', '\n/** 받은 바이트를 data: 주소로'),
    `const METHODS = {\n${slice('  async addFile(params) {', '  /**\n   * 작업의 파일 하나를 화면에 보일 모양으로 읽는다')}};`,
  ].join('\n');
  const asked: string[] = [];
  const env = vm.createContext({
    ...koreanHost(),
    URLSearchParams,
    Blob,
    File,
    ArrayBuffer,
    fetch: (p: string, init: RequestInit) => fetch(`${server.url}${p}`, init),
    key: humanKey,
    documentId: doc,
    shownInstance: p2,
    folderState: { doc, view: { uses: true } },
    aiHoldsCursor: () => false,
    // addFile 은 AI 나 다른 사람이 커서를 쥐었는지 본다(032 47절). 예전에는 aiHoldsCursor 만 봤다
    othersHoldCursor: () => false,
    confirmDialog: async (text: string) => {
      asked.push(text);
      return true;
    },
    setStatus: () => {},
    startWait: () => {},
    endWait: () => {},
    forgetFiles: () => {},
  });
  vm.runInContext(code, env);
  (env as Record<string, unknown>).blob = new Blob([new Uint8Array(big(21))]);
  const out = JSON.parse(JSON.stringify(await (vm.runInContext(`METHODS.addFile({ name: 'made.mp4', data: blob })`, env) as Promise<unknown>))) as { ok: boolean; file: { location: string; path: string } };
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual([out.file.location, out.file.path], ['folder', `aic-screens/aic.fixture-files/${p2}/made.mp4`]);
  assert.deepEqual(asked, [], '작업 폴더를 쓰는 코어는 큰 파일을 묻지 않는다');
  assert.ok(fs.readFileSync(at(fs.realpathSync(dir), `aic-screens/aic.fixture-files/${p2}/made.mp4`)).equals(big(21)));
});

test('AI 의 안내(GUIDE): 작업 폴더의 안내는 Work folder 한 단락에 모았고, 다른 곳의 같은 줄은 없앴다', () => {
  const start = GUIDE.indexOf('\n\nWork folder\n');
  assert.ok(start > 0, GUIDE);
  const end = GUIDE.indexOf('\n\n', start + 2);
  const block = GUIDE.slice(start, end);
  for (const s of [
    'AIC keeps a work\'s files and outputs, and the AIC record is the reference.',
    'Only files larger than 10MB, copies the person asks to save, and files made for a screen live there.',
    'Where it is: work_folder.path in describe_document. If it is null, no folder is set yet, and work_folder.default is where AIC makes it',
    'Each screen in instances of describe_document has screen_folder',
    'Write anything you make for a screen (an mp4, a wav, a picture) inside its screen_folder.full_path first',
    'Never use a temp folder.',
    'After save_output or add_file, when the response has full_path, tell the person that full path',
    'When the person asks where the work\'s files are',
    'The person sets or changes the folder on the AIC screen (the folder button in the top bar). read_changes tells you when they do.',
    'If add_file refuses a file you wrote in the folder, read describe_document again',
    'Use set_work_folder only when the person asks',
  ]) {
    assert.ok(block.includes(s), s);
  }
  // 같은 뜻의 줄이 다른 단락에 다시 없다
  const outside = GUIDE.slice(0, start) + GUIDE.slice(end);
  for (const s of ['work_folder', 'screen_folder', 'set_work_folder', 'full_path', 'to_folder', 'add_file']) assert.ok(!outside.includes(s), `${s} 가 Work folder 단락 밖에 있다`);
  assert.ok(!GUIDE.includes('When work_folder.path is set'), '옛 줄');
  assert.ok(!GUIDE.includes('With add_file you can add a file'), '옛 줄');
});
