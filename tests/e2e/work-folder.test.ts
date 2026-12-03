// 작업 폴더(work-folder.md, rawdev 2026-12-03)의 1단계(컴퓨터 id 의 지문은 2단계). 재료 파일과 결과 파일은 이 컴퓨터의 작업 폴더에 두고 AIC DB 는 사실과 경로만 지닌다.
// 사람은 실제 호스트 API 로, AI 는 MCP 로 쓴다. 시험의 엔진은 켠 코어(start.ts)처럼 작업 폴더를 쓰고(engine.workFolders), data 폴더와 기다림은
// 시험의 것이다. 파일을 쓰는 플러그인은 시험용 패키지(tests/fixtures/file-fixture.ts)다. 큰 파일의 기준은 낮춰(64KB) 본다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, exportStorage, exportWork, HUMAN_ID, importStorage, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { computerFingerprint, computerId, gitCommit, MARKER_FILE, relativePathProblem, secretPathProblem, vcsOf, WorkFolders } from '../../packages/core/src/files/folder.ts';
import { readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { SCHEMA_VERSION } from '../../packages/core/src/store/sql.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';

const LARGE = 64 * 1024;
const COMPUTER = 'aaaabbbbccccddddeeeeffff00001111';
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let folders: WorkFolders;
let aiKey: string;
let humanKey: string;
let dataDir: string;
/** 데이터 폴더 밖의 시험 폴더(사람의 프로젝트 폴더 흉내). */
let outside: string;
let ai: Client;
let n = 0;
const rid = () => `wfo-${(n += 1)}`;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([fileFixture].map((p) => [p.manifest.id, p]));
  engine = new Engine(storage, runner, plugins);
  engine.fileLimits = { ...engine.fileLimits, largeBytes: LARGE };
  // 기다림은 줄인다. 이 시험이 쓰는 파일은 수정 시각이 지금이라 읽을 때마다 기다리기 때문이다
  folders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  engine.workFolders = folders;
  server = await startCoreServer({ engine, auth, plugins, port: 0 });
  ai = new Client({ name: 'work-folder-ai', version: '1.0' });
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
const upload = async (doc: string, name: string, bytes: Buffer | string) => {
  const res = await fetch(`${server.url}/api/documents/${doc}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes) });
  return res.json();
};
const fileRes = (doc: string, id: string, query = '', key = humanKey) => fetch(`${server.url}/api/documents/${doc}/files/${id}${query}`, { headers: auth(key) });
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
const folderView = (doc: string) => api(`/api/documents/${doc}/folder`);
const resolve = (doc: string, body: unknown, key = humanKey) => api(`/api/documents/${doc}/folder/resolve`, body, key);
/** 그 작업의 파일 줄(저장소에서 바로). */
const rowOf = (doc: string, id: string) => storage.transaction(doc, (tx) => tx.workFile(id));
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
/** 파일을 쓴 뒤 수정 시각을 settleMs 보다 앞으로 돌린다. 기다리지 않고 바로 견주게 한다. */
function writeOld(file: string, bytes: Buffer | string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
}
/** 폴더 밖을 가리키는 폴더 링크(Windows 는 관리자 권한이 없어도 되는 접합점). */
function linkDir(target: string, at: string) {
  fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

test('스키마: 마이그레이션 12 가 work_folders 와 files, outputs 의 새 칸을 더한다. 옛 SQLite 저장소를 열면 올린다', async () => {
  assert.equal(await storage.schemaVersion(), SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 12);
  const tables = new Map((await storage.tables()).map((t) => [t.name, t.columns]));
  assert.deepEqual(tables.get('work_folders'), ['computer', 'document', 'path', 'set_at']);
  for (const c of ['location', 'path', 'vcs_commit']) assert.ok(tables.get('files')!.includes(c), `files.${c}`);
  for (const c of ['path', 'remake', 'vcs_commit']) assert.ok(tables.get('outputs')!.includes(c), `outputs.${c}`);
  // 마이그레이션 11 의 파일을 흉내 낸다: 새 표와 칸을 지우고 적용 기록도 지운 뒤 다시 연다
  const file = path.join(dataDir, 'old.sqlite');
  (await openStorage(`sqlite:${file}`)).close();
  const db = new Database(file);
  db.exec('DROP TABLE work_folders');
  for (const c of ['location', 'path', 'vcs_commit']) db.exec(`ALTER TABLE files DROP COLUMN ${c}`);
  for (const c of ['path', 'remake', 'vcs_commit']) db.exec(`ALTER TABLE outputs DROP COLUMN ${c}`);
  db.exec('DELETE FROM schema_migrations WHERE version = 12');
  db.close();
  const old = await openStorage(`sqlite:${file}`);
  try {
    assert.equal(await old.schemaVersion(), 12);
    const again = new Map((await old.tables()).map((t) => [t.name, t.columns]));
    assert.deepEqual(again.get('work_folders'), tables.get('work_folders'));
    assert.deepEqual(again.get('files'), tables.get('files'));
    assert.deepEqual(again.get('outputs'), tables.get('outputs'));
  } finally {
    await old.close();
  }
});

test('컴퓨터 id: data 폴더에 처음 한 번 만드는 무작위 32자이고 다시 읽으면 같다. 옆 줄의 지문은 컴퓨터 이름과 data 폴더의 자리를 해시로만 적는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-computer-id-'));
  try {
    const id = computerId(dir);
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(computerId(dir), id);
    const [line1, line2] = fs.readFileSync(path.join(dir, 'computer-id'), 'utf8').split('\n');
    assert.equal(line1, id);
    assert.equal(line2, computerFingerprint(dir));
    assert.ok(!fs.readFileSync(path.join(dir, 'computer-id'), 'utf8').toLowerCase().includes(os.hostname().toLowerCase()), '컴퓨터 이름을 그대로 적지 않는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('컴퓨터 id: data 폴더를 다른 곳이나 다른 컴퓨터로 복사하면 새 id 를 만들고, 같은 곳은 그대로다. 지문이 없는 1단계의 파일은 그 id 를 쓴다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-computer-copy-'));
  try {
    const here = path.join(root, 'data');
    const id = computerId(here, 'pc-one');
    assert.equal(computerId(here, 'pc-one'), id, '같은 컴퓨터, 같은 곳은 그대로다');
    // 다른 곳으로 복사한 data 폴더
    const copy = path.join(root, 'copied');
    fs.cpSync(here, copy, { recursive: true });
    const moved = computerId(copy, 'pc-one');
    assert.notEqual(moved, id, '다른 곳으로 복사하면 새 id 다');
    assert.equal(computerId(copy, 'pc-one'), moved, '새 id 는 그 자리에서 그대로다');
    assert.equal(computerId(here, 'pc-one'), id, '원래 자리는 그대로다');
    // 같은 경로라도 다른 컴퓨터(컴퓨터 이름이 다름)
    assert.notEqual(computerId(here, 'pc-two'), id, '다른 컴퓨터는 새 id 다');
    // 1단계의 파일(id 한 줄)은 그 id 를 쓰고 지문을 더한다
    const old = path.join(root, 'stage1');
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'computer-id'), `${'ab'.repeat(16)}\n`);
    assert.equal(computerId(old, 'pc-one'), 'ab'.repeat(16));
    assert.equal(fs.readFileSync(path.join(old, 'computer-id'), 'utf8').split('\n')[1], computerFingerprint(old, 'pc-one'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('기본 폴더는 처음 파일을 쓸 때 만든다: 작업을 만들어도 폴더가 없고 띠도 없다. 화면이 파일을 더하면 works/<작업 id>/aic-files/ 에 쓰고 표시 파일을 둔다', async () => {
  const doc = await work('기본 폴더');
  const before = await folderView(doc);
  assert.deepEqual([before.ok, before.uses, before.folder, before.needsFolder, before.mismatches], [true, true, null, false, []]);
  assert.equal(before.defaultFolder, path.join(dataDir, 'works', doc));
  assert.equal(fs.existsSync(before.defaultFolder), false, '작업을 만들어도 폴더를 만들지 않는다(2절 11번)');
  const png = encodePng(32, 16, { color: [200, 0, 0, 255] });
  const added = await upload(doc, '그림.png', png);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual([added.file.location, added.file.path, added.file.fileName], ['folder', 'aic-files/그림.png', '그림.png']);
  const folder = fs.realpathSync(before.defaultFolder);
  assert.ok(fs.readFileSync(path.join(folder, 'aic-files', '그림.png')).equals(png), '바이트를 폴더에 썼다');
  const marker = JSON.parse(fs.readFileSync(path.join(folder, MARKER_FILE), 'utf8'));
  assert.deepEqual(Object.keys(marker).sort(), ['format', 'name', 'storage', 'work'], '표시 파일에는 형식, 저장소, 작업 id, 작업 이름만 있다');
  assert.deepEqual([marker.format, marker.work, marker.name], [1, doc, '기본 폴더']);
  // 원본은 DB 에 없다(blobs 에도 큰 원본 보관소에도). 사실과 줄인 그림만 있다(2절 5번)
  const row = (await rowOf(doc, added.file.id))!;
  assert.deepEqual([row.location, row.path, row.digest, row.reducedKind], ['folder', 'aic-files/그림.png', sha(png), 'image']);
  assert.equal(await storage.transaction(doc, (tx) => tx.blobBytes(row.digest)), null, '원본은 blobs 에 없다');
  assert.ok(await storage.transaction(doc, (tx) => tx.blobBytes(row.reduced!)), '줄인 그림은 DB 에 있다');
  const after = await folderView(doc);
  assert.deepEqual([after.folder, after.defaultFolder, after.needsFolder], [folder, null, false]);
  // 줄인 모양 읽기는 DB 에서, 원본 읽기는 폴더에서 한다
  const original = await fileRes(doc, added.file.id);
  assert.equal(original.status, 200);
  assert.ok(Buffer.from(await original.arrayBuffer()).equals(png));
  // 같은 이름의 다른 파일은 " (2)" 이름에 쓰고, 같은 바이트는 있던 파일이다
  const other = await upload(doc, '그림.png', encodePng(8, 8));
  assert.equal(other.file.path, 'aic-files/그림 (2).png');
  const same = await upload(doc, '다른 이름.png', png);
  assert.deepEqual([same.existed, same.file.id], [true, added.file.id]);
});

test('폴더 지정: 다른 작업의 폴더(같음, 안, 품음), 다른 작업의 표시 파일, data 폴더를 품은 폴더, 사용자 폴더와 드라이브 맨 위, 파일은 거절한다', async () => {
  const a = await work('폴더 가');
  const b = await work('폴더 나');
  const aDir = path.join(outside, 'proj-a');
  const set = await api(`/api/documents/${a}/folder`, { path: aDir });
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.deepEqual([set.folder, set.created, set.matched, set.missing, set.changed], [fs.realpathSync(aDir), true, 0, 0, 0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(aDir, MARKER_FILE), 'utf8')).work, a);
  const refused = async (p: string, reason: string) => {
    const out = await api(`/api/documents/${b}/folder`, { path: p });
    assert.deepEqual([out.ok, out.reason], [false, reason], `${p}: ${JSON.stringify(out)}`);
  };
  await refused(aDir, 'folder_nested');
  await refused(path.join(aDir, 'sub'), 'folder_nested');
  await refused(outside, 'folder_nested');
  await refused(os.homedir(), 'folder_too_broad');
  await refused(path.parse(outside).root, 'folder_too_broad');
  await refused(path.dirname(dataDir), 'folder_has_data');
  await refused(path.join(dataDir, 'plugins'), 'folder_in_data');
  writeOld(path.join(outside, 'a-file.txt'), 'x');
  await refused(path.join(outside, 'a-file.txt'), 'folder_not_directory');
  await refused('relative/folder', 'path_not_absolute');
  // 다른 작업(이 코어에 있는 작업)의 표시 파일이 든 폴더. 그 작업의 폴더 줄이 없어도(다른 컴퓨터에서 정한 폴더) 거절한다
  const foreign = path.join(outside, 'marked');
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, MARKER_FILE), JSON.stringify({ format: 1, storage: 'Default', work: a, name: '폴더 가' }));
  await refused(foreign, 'folder_other_work');
  // 이 코어가 모르는 작업의 표시 파일이면 새로 쓴다(다른 컴퓨터, 지운 작업)
  const stale = path.join(outside, 'stale');
  fs.mkdirSync(stale);
  fs.writeFileSync(path.join(stale, MARKER_FILE), JSON.stringify({ format: 1, storage: 'Default', work: 'doc-999', name: '없는 작업' }));
  const ok = await api(`/api/documents/${b}/folder`, { path: stale });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(JSON.parse(fs.readFileSync(path.join(stale, MARKER_FILE), 'utf8')).work, b);
  // 같은 작업에 다시 정해도 되고, 파일은 옮기지 않는다
  assert.equal((await api(`/api/documents/${a}/folder`, { path: aDir })).ok, true);
  // AI 키는 화면의 폴더 API 를 쓰지 않는다
  assert.equal((await api(`/api/documents/${a}/folder`, { path: aDir }, aiKey)).status, 403);
  assert.equal((await api(`/api/documents/${a}/folder`, undefined, aiKey)).status, 403);
});

test('경로: 상대 경로만 받고(.., 절대, 드라이브 글자, \\, 빈 마디) 폴더 밖을 가리키는 링크나 접합점의 기록은 읽지 않는다', async () => {
  for (const bad of ['', '../x', 'a/../b', '/abs', 'C:/x', 'C:x', 'a\\b', 'a//b', './a', 'a/./b', 'a:b']) assert.ok(relativePathProblem(bad), bad);
  assert.equal(relativePathProblem('aic-files/sub/그림 (2).png'), null);
  const doc = await work('링크');
  const dir = path.join(outside, 'link-work');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  const target = path.join(outside, 'link-target');
  writeOld(path.join(target, 'clip.bin'), 'outside bytes');
  linkDir(target, path.join(dir, 'linked'));
  // 링크 너머의 파일은 실제 경로가 폴더 밖이므로 폴더 밖의 경로로 보고 그림만 받는다
  const viaLink = await call('add_file', { document: doc, path: path.join(dir, 'linked', 'clip.bin') });
  assert.deepEqual([viaLink.ok, viaLink.reason], [false, 'not_an_image'], JSON.stringify(viaLink));
  // 기록의 경로가 링크를 지나 폴더 밖을 가리키면 읽지 않는다(가져온 줄은 무엇이든 적을 수 있다)
  const id = await storage.transaction(doc, async (tx) => {
    const fid = await tx.nextId('file-');
    await tx.insertWorkFile({
      id: fid, digest: sha('outside bytes'), mediaType: 'application/octet-stream', kind: 'other', encoding: null, bytes: 13, fileName: 'clip.bin', width: null, height: null,
      reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: new Date().toISOString(), location: 'folder', path: 'linked/clip.bin', vcsCommit: null,
    });
    return fid;
  });
  const res = await fileRes(doc, id);
  const out = await res.json();
  assert.deepEqual([res.status, out.reason], [409, 'folder_path_unsafe'], JSON.stringify(out));
});

test('AI 의 add_file: 폴더 안의 파일은 형식을 가리지 않고 그 자리에서 넣는다. 폴더 밖은 그림만 aic-files/ 로 복사한다. 폴더를 정하지 않은 작업은 폴더 밖과 같다', async () => {
  const doc = await work('AI 파일');
  // 폴더를 정하지 않았으면 그림이 아닌 파일은 지금처럼 거절하고, 그림은 기본 폴더를 만들며 복사한다
  const loose = path.join(outside, 'loose');
  writeOld(path.join(loose, 'clip.mp4'), Buffer.alloc(200 * 1024, 7));
  const refusedOutside = await call('add_file', { document: doc, path: path.join(loose, 'clip.mp4') });
  assert.deepEqual([refusedOutside.ok, refusedOutside.reason], [false, 'not_an_image']);
  const pic = encodePng(20, 20, { color: [0, 90, 0, 255] });
  writeOld(path.join(loose, 'pic.png'), pic);
  const copied = await call('add_file', { document: doc, path: path.join(loose, 'pic.png') });
  assert.equal(copied.ok, true, JSON.stringify(copied));
  const cf = copied.file as Record<string, unknown>;
  assert.deepEqual([cf.location, cf.path], ['folder', 'aic-files/pic.png']);
  const defaultDir = fs.realpathSync(path.join(dataDir, 'works', doc));
  assert.ok(fs.readFileSync(path.join(defaultDir, 'aic-files', 'pic.png')).equals(pic));
  // 폴더 안의 영상은 복사 없이 그 경로로 넣는다
  const video = Buffer.alloc(200 * 1024, 3);
  writeOld(path.join(defaultDir, 'media', 'scene 1.mp4'), video);
  const inPlace = await call('add_file', { document: doc, path: path.join(defaultDir, 'media', 'scene 1.mp4') });
  assert.equal(inPlace.ok, true, JSON.stringify(inPlace));
  const f = inPlace.file as Record<string, unknown>;
  assert.deepEqual([f.location, f.path, f.kind, f.mediaType, f.bytes, f.large], ['folder', 'media/scene 1.mp4', 'other', 'video/mp4', video.length, true]);
  assert.deepEqual(fs.readdirSync(path.join(defaultDir, 'aic-files')), ['pic.png'], '복사하지 않았다');
  // 큰 폴더 파일도 원본 그대로 읽는다(화면의 readFile 이 Blob 으로 받는 길)
  const res = await fileRes(doc, f.id as string);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(video.length));
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(video));
  // describe_document 는 이 컴퓨터의 작업 폴더를 알린다
  const described = await call('describe_document', { document: doc });
  assert.deepEqual(described.work_folder, { path: defaultDir });
});

test('비밀 파일: AI 의 add_file(폴더 안, . 폴더 안, 폴더 밖), 화면의 더하기(이름), 화면의 읽기, 내보내기 모두 secret_file 로 거절하거나 빼낸다', async () => {
  const doc = await work('비밀');
  const dir = path.join(outside, 'secret-work');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: dir })).ok, true);
  writeOld(path.join(dir, '.env'), 'API_KEY=sk-test-folder-secret');
  writeOld(path.join(dir, '.git', 'shot.png'), encodePng(4, 4));
  // 내용은 시험과 상관없다(이름으로 거절한다). 비공개 검사가 키 모양의 글을 막으므로 보통 글을 쓴다
  writeOld(path.join(dir, 'certs', 'server.pem'), 'pem-test-content');
  writeOld(path.join(outside, 'id_rsa'), 'ssh-test-content');
  for (const p of [path.join(dir, '.env'), path.join(dir, '.git', 'shot.png'), path.join(dir, 'certs', 'server.pem'), path.join(outside, 'id_rsa')]) {
    const out = await call('add_file', { document: doc, path: p });
    assert.deepEqual([out.ok, out.reason], [false, 'secret_file'], `${p}: ${JSON.stringify(out)}`);
    assert.ok(!JSON.stringify(out).includes('sk-test') && !JSON.stringify(out).includes('-test-content'), '거절 글에 내용이 없다');
  }
  for (const name of ['.env', '.env.local', 'credentials.json', 'my.key', 'id_ed25519']) {
    const out = await upload(doc, name, 'secret');
    assert.deepEqual([out.ok, out.reason], [false, 'secret_file'], `${name}: ${JSON.stringify(out)}`);
  }
  assert.equal(secretPathProblem('docs/readme.md'), null);
  assert.ok(secretPathProblem('.ssh/config'));
  // 넣을 때 거절하지만 옛 줄과 가져온 줄이 있을 수 있다. 화면의 읽기는 주지 않는다
  const ids = await storage.transaction(doc, async (tx) => {
    const base = { mediaType: 'application/json', kind: 'text' as const, encoding: 'utf-8', width: null, height: null, reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: new Date().toISOString() };
    const blob = await tx.putBlobBytes(Buffer.from('{"token":"sk-test-db-secret"}'));
    const inDb = await tx.nextId('file-');
    await tx.insertWorkFile({ ...base, id: inDb, digest: blob, bytes: 29, fileName: 'credentials.json', location: 'db', path: null, vcsCommit: null });
    const inFolder = await tx.nextId('file-');
    await tx.insertWorkFile({ ...base, id: inFolder, digest: sha('x'), bytes: 1, fileName: 'config', location: 'folder', path: '.ssh/config', vcsCommit: null });
    return { inDb, inFolder, blob };
  });
  for (const id of [ids.inDb, ids.inFolder]) {
    for (const q of ['', '?reduced=1']) {
      const res = await fileRes(doc, id, q);
      const out = await res.json();
      assert.deepEqual([res.status, out.reason], [403, 'secret_file'], `${id}${q}`);
    }
  }
  // 작업 하나 내보내기와 저장소 전체 내보내기에 비밀 파일의 줄과 바이트가 없다
  const out1 = path.join(outside, 'secret-work.sqlite');
  await exportWork(storage, doc, out1);
  const out2 = path.join(outside, 'secret-all.sqlite');
  await exportStorage(storage, out2);
  for (const f of [out1, out2]) {
    const db = new Database(f, { readonly: true });
    try {
      const names = (db.prepare('SELECT file_name, path FROM files WHERE document = ?').all(doc) as Array<{ file_name: string; path: string | null }>).map((r) => r.path ?? r.file_name);
      assert.ok(!names.includes('credentials.json') && !names.includes('.ssh/config'), `${f}: ${names.join(', ')}`);
      assert.equal((db.prepare('SELECT count(*) AS n FROM blobs WHERE digest = ?').get(ids.blob) as { n: number }).n, 0, `${f}: 비밀 파일의 바이트가 없다`);
    } finally {
      db.close();
    }
  }
});

test('결과 파일: aic-outputs/ 에 쓰고 줄에는 경로와 digest 와 크기만 둔다. 같은 이름은 코어가 마지막에 쓴 그대로일 때만 덮어쓰고 아니면 " (2)" 이름에 쓴다', async () => {
  const doc = await work('결과 파일');
  const save = async (format: string, extra: Record<string, unknown> = {}) => {
    const out = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format, ...extra });
    assert.equal(out.ok, true, JSON.stringify(out));
    return out;
  };
  const first = await save('svg');
  assert.equal(first.path, 'aic-outputs/files.svg');
  const dir = fs.realpathSync(path.join(dataDir, 'works', doc));
  const file = path.join(dir, 'aic-outputs', 'files.svg');
  const bytes = fs.readFileSync(file);
  const row = (await storage.transaction(doc, (tx) => tx.output(first.output)))!;
  assert.deepEqual([row.path, row.digest, row.bytes], ['aic-outputs/files.svg', sha(bytes), bytes.length]);
  assert.ok(row.remake?.text, '다시 만들 글의 blob 이 있다');
  // 바뀌지 않았으면 덮어쓴다
  const second = await save('svg');
  assert.deepEqual([second.path, second.fileName], ['aic-outputs/files.svg', 'files.svg']);
  // 사람이 고친 파일은 덮어쓰지 않고 번호를 붙인다
  writeOld(file, '<svg xmlns="http://www.w3.org/2000/svg"><!-- 사람이 고침 --></svg>');
  const third = await save('svg');
  assert.deepEqual([third.path, third.fileName], ['aic-outputs/files (2).svg', 'files (2).svg']);
  assert.match(third.summary, /was not overwritten/);
  assert.match(fs.readFileSync(file, 'utf8'), /사람이 고침/, '고친 파일은 그대로다');
  // 앞의 줄(덮어쓴 경로의 옛 출력)은 기록으로 다시 만들어 내려받는다
  const old = await fetch(`${server.url}/api/documents/${doc}/outputs/${first.output}/file`, { headers: auth() });
  assert.ok(Buffer.from(await old.arrayBuffer()).equals(bytes), '옛 출력은 기록으로 다시 만든 같은 바이트다');
  // PNG 의 바이트는 DB 에 없다
  const png = await save('png', { size: 64 });
  assert.equal(png.path, 'aic-outputs/files-64x64.png');
  const pngRow = (await storage.transaction(doc, (tx) => tx.output(png.output)))!;
  assert.equal(await storage.transaction(doc, (tx) => tx.blobBytes(pngRow.digest)), null, 'PNG 바이트는 blobs 에 없다');
  assert.equal(sha(fs.readFileSync(path.join(dir, 'aic-outputs', 'files-64x64.png'))), pngRow.digest);
  // 저장한 파일 목록에 경로가 있다
  const listed = (await api(`/api/documents/${doc}/outputs`)).outputs as Array<{ id: string; path?: string }>;
  assert.equal(listed.find((o) => o.id === png.output)?.path, 'aic-outputs/files-64x64.png');
  // AI 의 save_output 도 같은 폴더에 쓰고 답에 상대 경로를 준다
  const byAi = await call('save_output', { document: doc, format: 'svg' });
  assert.equal(byAi.ok, true, JSON.stringify(byAi));
  assert.match(String(byAi.path), /^aic-outputs\/files( \(\d\))?\.svg$/);
  assert.match(String(byAi.summary), /in the work folder/);
});

test('어긋남: 바뀐 파일, 없는 파일, 계속 바뀌는 파일은 그 일만 멈추고 까닭을 알린다. 같은 내용을 되돌려 두면 띠가 사라진다', async () => {
  const doc = await work('어긋남');
  const text = Buffer.from('첫 줄\n둘째 줄\n', 'utf8');
  const added = await upload(doc, 'notes.txt', text);
  await op(doc, [{ op: 'note.add', input: { text: added.file.id } }]);
  const dir = fs.realpathSync(path.join(dataDir, 'works', doc));
  const file = path.join(dir, 'aic-files', 'notes.txt');
  // 바뀜
  writeOld(file, '사람이 고친 글\n');
  let res = await fileRes(doc, added.file.id);
  let out = await res.json();
  assert.deepEqual([res.status, out.reason, out.details?.path], [409, 'folder_file_changed', 'aic-files/notes.txt']);
  // 줄인 글은 DB 에서 읽으므로 그대로 된다(기록과 다른 일은 그대로 쓴다)
  const reduced = await fileRes(doc, added.file.id, '?reduced=1');
  assert.equal(await reduced.text(), text.toString('utf8'));
  let view = await folderView(doc);
  assert.deepEqual(view.mismatches.map((m: Record<string, unknown>) => [m.kind, m.id, m.state, m.canAccept]), [['file', added.file.id, 'changed', true]]);
  // AI 의 답에도 같은 알림이 간다(원본이 필요한 출력 저장)
  const aiSave = await call('save_output', { document: doc, format: 'html' });
  assert.deepEqual([aiSave.ok, aiSave.reason], [false, 'folder_file_changed'], JSON.stringify(aiSave));
  // 같은 내용을 되돌려 두면 digest 로 알아보고 띠가 사라진다
  writeOld(file, text);
  view = await folderView(doc);
  assert.deepEqual(view.mismatches, []);
  // 없음
  fs.rmSync(file);
  res = await fileRes(doc, added.file.id);
  out = await res.json();
  assert.deepEqual([res.status, out.reason], [409, 'folder_file_missing']);
  writeOld(file, text);
  // 계속 바뀌는 파일은 다 쓸 때까지 기다리다 넘으면 folder_file_busy 다
  fs.writeFileSync(file, '쓰기 시작');
  const timer = setInterval(() => fs.writeFileSync(file, `쓰는 중 ${Date.now()}`), 40);
  try {
    await new Promise((r) => setTimeout(r, 100));
    res = await fileRes(doc, added.file.id);
    out = await res.json();
    assert.deepEqual([res.status, out.reason], [409, 'folder_file_busy']);
  } finally {
    clearInterval(timer);
  }
  // 막 쓴 파일(수정 시각이 지금)은 기다린 뒤 견준다
  fs.writeFileSync(file, text);
  res = await fileRes(doc, added.file.id);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), text.toString('utf8'));
});

test('[AIC 에 반영]: 폴더의 지금 내용을 새 버전으로 받아들이고 kind file 의 revision 에 "폴더에서 바뀜" 을 남긴다. 사람의 키로만 된다', async () => {
  const doc = await work('반영');
  const added = await upload(doc, 'plan.txt', '처음 계획\n');
  await op(doc, [{ op: 'note.add', input: { text: added.file.id } }]);
  const dir = fs.realpathSync(path.join(dataDir, 'works', doc));
  writeOld(path.join(dir, 'aic-files', 'plan.txt'), '바뀐 계획, 더 긴 글\n');
  assert.equal((await fileRes(doc, added.file.id)).status, 409);
  // AI 키는 고르지 못한다
  assert.equal((await resolve(doc, { kind: 'file', id: added.file.id, action: 'accept' }, aiKey)).status, 403);
  const before = await latestOf(doc);
  const done = await resolve(doc, { kind: 'file', id: added.file.id, action: 'accept' });
  assert.equal(done.ok, true, JSON.stringify(done));
  const row = (await rowOf(doc, added.file.id))!;
  assert.equal(row.digest, sha('바뀐 계획, 더 긴 글\n'));
  assert.equal((await storage.transaction(doc, (tx) => tx.blobBytes(row.reduced!)))?.toString('utf8'), '바뀐 계획, 더 긴 글\n', '줄인 글도 새 내용이다');
  const rev = (await storage.transaction(doc, (tx) => tx.revision(done.revision)))!;
  assert.equal(rev.kind, 'file');
  assert.notEqual(done.revision, before);
  const cause = rev.cause as { folderChanged: { file: string; from: { digest: string }; to: { digest: string } } };
  assert.deepEqual([cause.folderChanged.file, cause.folderChanged.from.digest, cause.folderChanged.to.digest], [added.file.id, sha('처음 계획\n'), row.digest]);
  assert.match(rev.summary, /changed in the work folder/);
  assert.equal((await fileRes(doc, added.file.id)).status, 200);
  assert.deepEqual((await folderView(doc)).mismatches, []);
  // AI 의 read_changes 에 그 revision 이 든다
  const changes = (await ai.callTool({ name: 'read_changes', arguments: { document: doc } })) as { content: Array<{ text?: string }> };
  assert.match(changes.content.map((c) => c.text ?? '').join('\n'), /changed in the work folder/);
});

test('[AIC 의 내용으로 되돌리기] 와 git 커밋 id: 같은 digest 의 원본이 AIC 안에 있으면 aic-files/ 의 파일을 되돌리고, git 저장소면 기록할 때의 커밋을 알린다', async () => {
  const doc = await work('되돌리기');
  const repo = path.join(outside, 'repo');
  const sha1 = 'a'.repeat(40);
  writeOld(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeOld(path.join(repo, '.git', 'refs', 'heads', 'main'), `${sha1}\n`);
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: path.join(repo, 'film') })).ok, true);
  const png = encodePng(24, 24, { color: [1, 2, 3, 255] });
  const added = await upload(doc, 'frame.png', png);
  assert.equal((await rowOf(doc, added.file.id))!.vcsCommit, sha1, '넣을 때의 커밋 id 를 적는다');
  await op(doc, [{ op: 'note.add', input: { text: added.file.id } }]);
  const file = path.join(fs.realpathSync(path.join(repo, 'film')), 'aic-files', 'frame.png');
  fs.rmSync(file);
  assert.equal((await fileRes(doc, added.file.id)).status, 409);
  let view = await folderView(doc);
  // 원본이 AIC 안에 없으면 되돌리지 못한다(재료 파일의 사본은 두지 않는다, 2절 5번). 커밋 id 는 알린다
  assert.deepEqual(view.mismatches.map((m: Record<string, unknown>) => [m.state, m.canAccept, m.canRestore, m.canRemake, m.commit]), [['missing', false, false, false, sha1]]);
  // 예전 방식으로 넣은 같은 바이트가 이 저장소에 있으면 되돌린다
  await storage.transaction(doc, (tx) => tx.putBlobBytes(png));
  view = await folderView(doc);
  assert.equal(view.mismatches[0].canRestore, true);
  const restored = await resolve(doc, { kind: 'file', id: added.file.id, action: 'restore' });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.ok(fs.readFileSync(file).equals(png));
  assert.deepEqual((await folderView(doc)).mismatches, []);
});

test('[다시 만들기]: 지켜보는 결과 파일을 기록으로 다시 쓴다. 결과 파일의 [AIC 에 반영] 은 폴더의 내용을 받아들인다', async () => {
  const doc = await work('다시 만들기');
  const saved = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' });
  const file = path.join(fs.realpathSync(path.join(dataDir, 'works', doc)), 'aic-outputs', 'files.svg');
  const bytes = fs.readFileSync(file);
  writeOld(file, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  // 내려받기는 어긋난 폴더 파일 대신 기록으로 다시 만든 바이트를 주고, 띠에 어긋남이 남는다
  const dl = await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(bytes));
  let view = await folderView(doc);
  assert.deepEqual(view.mismatches.map((m: Record<string, unknown>) => [m.kind, m.id, m.state, m.canRemake, m.canAccept]), [['output', saved.output, 'changed', true, true]]);
  assert.equal((await resolve(doc, { kind: 'output', id: saved.output, action: 'remake' }, aiKey)).status, 403);
  const remade = await resolve(doc, { kind: 'output', id: saved.output, action: 'remake' });
  assert.equal(remade.ok, true, JSON.stringify(remade));
  assert.ok(fs.readFileSync(file).equals(bytes));
  view = await folderView(doc);
  assert.deepEqual(view.mismatches, []);
  // 사람이 고친 결과 파일을 받아들이면 줄의 digest 가 바뀐다
  writeOld(file, '<svg xmlns="http://www.w3.org/2000/svg"><!-- 받아들임 --></svg>');
  await fetch(`${server.url}/api/documents/${doc}/outputs/${saved.output}/file`, { headers: auth() });
  const accepted = await resolve(doc, { kind: 'output', id: saved.output, action: 'accept' });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal((await storage.transaction(doc, (tx) => tx.output(saved.output)))!.digest, sha('<svg xmlns="http://www.w3.org/2000/svg"><!-- 받아들임 --></svg>'));
});

test('되돌리기는 record 만 되돌린다. 되돌린 record 가 가리키는 파일이 폴더와 어긋났으면 같은 길로 알린다', async () => {
  const doc = await work('되돌리기와 폴더');
  const added = await upload(doc, 'a.txt', 'A\n');
  const made = await op(doc, [{ op: 'note.add', input: { text: added.file.id } }]);
  const note = (made.created as string[] | undefined)?.[0] ?? Object.values((made.ids ?? {}) as Record<string, string>)[0];
  assert.ok(note, JSON.stringify(made));
  await op(doc, [{ op: 'note.remove', input: { note } }]);
  // 쓰이지 않는 동안 바뀐 파일은 지켜보지 않는다
  writeOld(path.join(fs.realpathSync(path.join(dataDir, 'works', doc)), 'aic-files', 'a.txt'), 'B\n');
  assert.deepEqual((await folderView(doc)).mismatches, []);
  const undo = await api(`/api/documents/${doc}/undo`, { requestId: rid(), base: await latestOf(doc), instance: 'p1' });
  assert.equal(undo.ok, true, JSON.stringify(undo));
  const res = await fileRes(doc, added.file.id);
  assert.deepEqual([res.status, (await res.json()).reason], [409, 'folder_file_changed']);
});

test('폴더가 정해지지 않은 컴퓨터: 폴더의 파일이 있는 작업만 띠가 알리고, 다시 정하면 기록된 파일을 상대 경로로 견준 수를 알린다', async () => {
  const doc = await work('다른 컴퓨터');
  const added = await upload(doc, 'x.txt', 'x\n');
  await op(doc, [{ op: 'note.add', input: { text: added.file.id } }]);
  const empty = await work('파일 없는 작업');
  const here = engine.workFolders;
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: 'ffffeeeeddddccccbbbbaaaa99998888', settleMs: 150, settleMaxMs: 1200 });
  try {
    const view = await folderView(doc);
    assert.deepEqual([view.folder, view.needsFolder], [null, true]);
    assert.equal((await folderView(empty)).needsFolder, false, '폴더의 파일이 없는 작업에는 띠가 없다');
    const res = await fileRes(doc, added.file.id);
    assert.deepEqual([res.status, (await res.json()).reason], [409, 'folder_not_set']);
    // 같은 파일이 든 폴더(git 으로 받은 것 같은)를 정하면 맞는 것 1, 다른 이름의 파일만 있으면 없는 것 1
    const copy = path.join(outside, 'other-pc');
    writeOld(path.join(copy, 'aic-files', 'x.txt'), 'x\n');
    const set = await api(`/api/documents/${doc}/folder`, { path: copy });
    assert.deepEqual([set.ok, set.matched, set.missing, set.changed], [true, 1, 0, 0], JSON.stringify(set));
    assert.equal((await fileRes(doc, added.file.id)).status, 200);
  } finally {
    engine.workFolders = here;
  }
});

test('MCP set_work_folder: AI 가 사람이 시킨 폴더를 정하고, 거절은 화면과 같다', async () => {
  const doc = await work('AI 폴더');
  const dir = path.join(outside, 'ai-chosen');
  const out = await call('set_work_folder', { document: doc, path: dir });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.folder, fs.realpathSync(dir));
  const refused = await call('set_work_folder', { document: doc, path: os.homedir() });
  assert.deepEqual([refused.ok, refused.reason], [false, 'folder_too_broad']);
});

test('작업 폴더의 경로(work_folders)는 어떤 내보내기에도 들지 않고, 파일에 있어도 가져오지 않는다', async () => {
  const doc = await work('내보내기');
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: path.join(outside, 'export-work') })).ok, true);
  await upload(doc, 'e.txt', 'e\n');
  const one = path.join(outside, 'export-one.sqlite');
  await exportWork(storage, doc, one);
  const all = path.join(outside, 'export-all.sqlite');
  await exportStorage(storage, all);
  const bundle = await fetch(`${server.url}/api/documents/${doc}/export?bundle=1`, { headers: auth() });
  assert.equal(bundle.status, 200);
  const zip = path.join(outside, 'export.zip');
  fs.writeFileSync(zip, Buffer.from(await bundle.arrayBuffer()));
  const inner = path.join(outside, 'export-inner.sqlite');
  fs.writeFileSync(inner, await readZipEntry(zip, 'work.sqlite'));
  for (const f of [one, all, inner]) {
    const db = new Database(f, { readonly: true });
    try {
      assert.equal((db.prepare('SELECT count(*) AS n FROM work_folders').get() as { n: number }).n, 0, f);
      assert.ok((db.prepare("SELECT count(*) AS n FROM files WHERE location = 'folder'").get() as { n: number }).n >= 1, `${f}: 파일의 사실은 든다`);
    } finally {
      db.close();
    }
  }
  // 손으로 넣은 work_folders 줄은 가져오지 않는다(작업 폴더를 이 컴퓨터의 아무 곳으로 정하지 못하게)
  const db = new Database(one);
  db.prepare('INSERT INTO work_folders (document, computer, path, set_at) VALUES (?, ?, ?, ?)').run(doc, COMPUTER, path.join(os.homedir(), '.ssh'), new Date().toISOString());
  db.close();
  const imported = await importStorage(storage, one);
  const id = imported.works[0].id;
  assert.equal(await storage.transaction(id, (tx) => tx.workFolder(COMPUTER)), null);
});

test('git: HEAD 의 커밋 id(떨어진 HEAD, ref 파일, packed-refs, gitdir 파일과 commondir)를 git 없이 읽고 SVN 은 알아보기만 한다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-git-'));
  try {
    const sha1 = '1'.repeat(40);
    const sha2 = '2'.repeat(40);
    // 떨어진 HEAD
    writeOld(path.join(root, 'a', '.git', 'HEAD'), `${sha1}\n`);
    assert.equal(gitCommit(path.join(root, 'a', '.git')), sha1);
    // ref 파일
    writeOld(path.join(root, 'b', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeOld(path.join(root, 'b', '.git', 'refs', 'heads', 'main'), `${sha2}\n`);
    assert.equal(vcsOf(path.join(root, 'b', 'deep', 'folder'))?.commit, sha2, '위 폴더의 .git 을 찾는다');
    // packed-refs 만 있음
    writeOld(path.join(root, 'c', '.git', 'HEAD'), 'ref: refs/heads/dev\n');
    writeOld(path.join(root, 'c', '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${sha1} refs/heads/main\n${sha2} refs/heads/dev\n^${sha1}\n`);
    assert.equal(gitCommit(path.join(root, 'c', '.git')), sha2);
    // 작업 트리: .git 이 gitdir: 을 적은 파일이고 ref 는 commondir 쪽에 있다
    writeOld(path.join(root, 'main-repo', '.git', 'worktrees', 'wt', 'HEAD'), 'ref: refs/heads/feature\n');
    writeOld(path.join(root, 'main-repo', '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    writeOld(path.join(root, 'main-repo', '.git', 'refs', 'heads', 'feature'), `${sha1}\n`);
    writeOld(path.join(root, 'wt', '.git'), `gitdir: ${path.join(root, 'main-repo', '.git', 'worktrees', 'wt')}\n`);
    assert.equal(vcsOf(path.join(root, 'wt'))?.commit, sha1);
    // ref 가 저장소 밖을 가리키는 모양이면 읽지 않는다
    writeOld(path.join(root, 'd', '.git', 'HEAD'), 'ref: refs/../../outside\n');
    assert.equal(gitCommit(path.join(root, 'd', '.git')), null);
    // SVN
    fs.mkdirSync(path.join(root, 'svn', '.svn'), { recursive: true });
    assert.deepEqual(vcsOf(path.join(root, 'svn', 'x')), { kind: 'svn', root: path.join(root, 'svn'), commit: null });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('서버 DB 저장소의 작업은 작업 폴더를 쓰지 않고 지금처럼 DB 에 둔다', async () => {
  const doc = await work('서버 DB 흉내');
  const here = engine.workFolders;
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, kindOf: (id) => (id === doc ? 'postgres' : 'sqlite') });
  try {
    const added = await upload(doc, 'db.txt', 'db\n');
    assert.deepEqual([added.ok, added.file.location, added.file.path], [true, 'db', undefined]);
    const view = await folderView(doc);
    assert.deepEqual([view.uses, view.needsFolder], [false, false]);
    const out = await api(`/api/documents/${doc}/folder`, { path: path.join(outside, 'pg-work') });
    assert.deepEqual([out.ok, out.reason], [false, 'folder_unavailable']);
    assert.equal(fs.existsSync(path.join(dataDir, 'works', doc)), false);
  } finally {
    engine.workFolders = here;
  }
});
