// 작업 폴더(work-folder.md)의 2단계: 작업 묶음의 folder/ 와 그 가져오기(10절 1번, 2번), SQLite 파일 하나로 내보낼 때의 알림(10절 3번),
// aic folder --export-files(11절 2번), 보관 작업이 원래 작업의 폴더를 쓰는 것(12절). 사람은 실제 호스트 API 로, AI 는 MCP 로 쓴다. 시험의 엔진은 켠
// 코어(start.ts)처럼 작업 폴더를 쓰고(engine.workFolders), data 폴더와 기다림은 시험의 것이다. 남이 준 zip 은 손으로 꾸민다(bundle.ts 의 쓰기와 따로).
// 큰 파일의 기준은 낮춰(64KB) 본다. 작업 폴더에는 그 기준을 넘는 파일과 결과물만 들므로(15절) 시험의 파일은 그보다 크게 만들고, 폴더에만 두는
// 결과물은 저장하는 동안만 기준을 더 낮춘다(withLarge).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, HUMAN_ID, importStorage, openStorage, TransferError, type ImportFolder, type ImportResult, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { MARKER_FILE, WorkFolders } from '../../packages/core/src/files/folder.ts';
import { listZip, readZipEntry } from '../../packages/core/src/store/bundle.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { exportWorkViaCore, importLines } from '../../packages/cli/src/transfer.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';

const LARGE = 64 * 1024;
const COMPUTER = '1234abcd'.repeat(4);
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
const rid = () => `wfm-${(n += 1)}`;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-move-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-work-folder-move-out-')));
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
  ai = new Client({ name: 'work-folder-move-ai', version: '1.0' });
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
  const out = await res.json();
  assert.equal(out.ok, true, JSON.stringify(out));
  return out as { file: { id: string; path?: string; location: string } };
};
const fileRes = (doc: string, id: string) => fetch(`${server.url}/api/documents/${doc}/files/${id}`, { headers: auth() });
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
/** 큰 파일의 기준(64KB)을 넘는 글. 첫 줄로 서로 다른 글을 만든다. */
const bigText = (head: string) => `${head}\n${'작업 폴더에 두는 큰 글 0123456789\n'.repeat(3000)}`;
/** 그 동안만 큰 파일의 기준을 낮춘다. 시험의 결과물(글)이 작업 폴더에만 두는 큰 결과물이 되게 한다. */
async function withLarge<T>(bytes: number, fn: () => Promise<T>): Promise<T> {
  const before = engine.fileLimits;
  engine.fileLimits = { ...before, largeBytes: bytes };
  try {
    return await fn();
  } finally {
    engine.fileLimits = before;
  }
}
const folderView = (doc: string) => api(`/api/documents/${doc}/folder`);
const setFolder = (doc: string, p: string) => api(`/api/documents/${doc}/folder`, { path: p });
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
/** 작업 하나를 묶음으로 내보내 시험 폴더에 쓴다. */
async function exportZip(doc: string, query: string): Promise<{ headers: Headers; zip: string }> {
  const res = await fetch(`${server.url}/api/documents/${doc}/export?bundle=1${query}`, { headers: auth() });
  assert.equal(res.status, 200, await res.clone().text());
  const zip = path.join(outside, `export-${(n += 1)}.zip`);
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  return { headers: res.headers, zip };
}
/** 화면의 가져오기(POST /api/storages/Default/import). */
async function importApi(file: string, check: boolean): Promise<{ ok: boolean; result: ImportResult; summary?: string; reason?: string }> {
  const res = await fetch(`${server.url}/api/storages/Default/import${check ? '?check=1' : ''}`, { method: 'POST', headers: { ...auth(), 'content-type': 'application/octet-stream' }, body: new Uint8Array(fs.readFileSync(file)) });
  return res.json();
}
const folderNames = async (zip: string) => (await listZip(zip)).map((e) => e.name).filter((x) => x.startsWith('folder/')).sort();
/** data 폴더의 works/ 에 남은 가져오기의 임시 폴더. */
const leftovers = () => (fs.existsSync(path.join(dataDir, 'works')) ? fs.readdirSync(path.join(dataDir, 'works')).filter((x) => x.startsWith('.aic-import-')) : []);
/** 시험이 코어 대신 주는 folder/ 를 풀 곳(server.ts 의 것과 같다). */
const importFolder = (): ImportFolder => ({ stage: () => folders.stageImport(), place: async (s, w) => (await folders.placeImported(w, s)).folder, discard: (s) => folders.discardStaged(s) });

// ---- 다른 사람이 준 zip 을 꾸미는 도우미(tests/storage/bundle.test.ts 의 craft 와 같은 모양). bundle.ts 의 쓰기와 따로 만든다 ----
function craft(entries: Array<{ name: string | Buffer; data: Buffer; flags?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let pos = 0;
  for (const e of entries) {
    const body = zlib.deflateRawSync(e.data);
    const name = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const crc = zlib.crc32(e.data);
    const flags = e.flags ?? 0x0800;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(20, 4);
    l.writeUInt16LE(flags, 6);
    l.writeUInt16LE(8, 8);
    l.writeUInt32LE(crc >>> 0, 14);
    l.writeUInt32LE(body.length, 18);
    l.writeUInt32LE(e.data.length, 22);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc >>> 0, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(pos, 42);
    const local = Buffer.concat([l, name, body]);
    locals.push(local);
    centrals.push(Buffer.concat([c, name]));
    pos += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(pos, 16);
  return Buffer.concat([...locals, central, end]);
}

// 첫 시험이 만든 작업과 묶음. 뒤의 시험이 가져온다. 작업 폴더에 들도록 큰 파일의 기준보다 크게 만든다
const PNG = encodePng(200, 200, { color: [10, 20, 30, 255], level: 0 });
const CLIP = Buffer.alloc(100 * 1024, 5);
/** 첫 화면(p1)의 폴더. 그 화면의 결과물과 사본이 든다(work-folder.md 12절 33번). */
const SCREEN = 'aic-screens/aic.fixture-files/p1';
let bundled: { doc: string; zip: string; clipId: string; noteId: string };

test('묶음: 작업 폴더의 파일도 넣기로 고르면 그 작업이 기록한 파일과 결과 파일만 folder/ 에 넣는다. 폴더의 다른 파일, 비밀 파일, 바뀐 파일은 넣지 않는다', async () => {
  const doc = await work('묶음 폴더');
  const dir = path.join(outside, 'bundle-work');
  assert.equal((await setFolder(doc, dir)).ok, true);
  await upload(doc, 'a.png', PNG);
  // 폴더 안의 큰 파일은 AI 가 그 자리에서 넣는다
  writeOld(path.join(dir, 'media', 'clip.bin'), CLIP);
  const clip = await call('add_file', { document: doc, path: path.join(dir, 'media', 'clip.bin') });
  assert.equal(clip.ok, true, JSON.stringify(clip));
  const note = await upload(doc, 'note.txt', bigText('first'));
  assert.equal(note.file.location, 'folder');
  // 폴더에만 두는 큰 결과물(15절 3번)
  const saved = await withLarge(100, async () => api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'svg' }));
  assert.equal(saved.path, `${SCREEN}/files.svg`, JSON.stringify(saved));
  // DB 의 결과물을 폴더에 쓴 사본(15절 4번)은 원본이 DB 에 있으므로 folder/ 에 넣지 않고 세지도 않는다
  const html = await api(`/api/documents/${doc}/outputs`, { base: await latestOf(doc), format: 'html' });
  assert.equal(html.path, undefined, JSON.stringify(html));
  assert.equal((await api(`/api/documents/${doc}/folder/save`, { output: html.output })).path, `${SCREEN}/page.html`);
  // 기록하지 않은 파일, 비밀 파일(넣을 때 거절하지만 옛 줄이나 가져온 줄이 있을 수 있다), 바뀐 파일
  writeOld(path.join(dir, 'unrecorded.txt'), 'not recorded');
  writeOld(path.join(dir, '.ssh', 'config'), 'secret-ish');
  await storage.transaction(doc, async (tx) => {
    const id = await tx.nextId('file-');
    await tx.insertWorkFile({
      id, digest: sha('secret-ish'), mediaType: 'text/plain', kind: 'text', encoding: 'utf-8', bytes: 10, fileName: 'config', width: null, height: null,
      reducedKind: null, reduced: null, large: false, originalRemovedAt: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: new Date().toISOString(), location: 'folder', path: '.ssh/config', vcsCommit: null,
    });
  });
  writeOld(path.join(dir, 'aic-files', 'note.txt'), bigText('changed outside'));
  const { headers, zip } = await exportZip(doc, '&folder=1');
  assert.deepEqual([headers.get('x-aic-folder'), headers.get('x-aic-folder-skipped'), headers.get('x-aic-folder-left')], ['3', '1', '0']);
  // 화면의 폴더(aic-screens/<플러그인 id>/<인스턴스 id>)에 든 결과 파일도 그 경로 그대로 넣는다
  assert.deepEqual(await folderNames(zip), ['folder/aic-files/a.png', `folder/${SCREEN}/files.svg`, 'folder/media/clip.bin']);
  assert.ok((await readZipEntry(zip, 'folder/aic-files/a.png')).equals(PNG));
  assert.ok((await readZipEntry(zip, 'folder/media/clip.bin')).equals(CLIP), '큰 파일도 흘려 넣는다');
  assert.ok((await readZipEntry(zip, `folder/${SCREEN}/files.svg`)).equals(fs.readFileSync(path.join(dir, ...SCREEN.split('/'), 'files.svg'))));
  const guide = (await readZipEntry(zip, 'README.txt')).toString('utf8');
  assert.match(guide, /- folder\/: 3 files of the work folder/);
  assert.match(guide, /Files of the work folder left out because they were missing, changed outside AIC, or named in a way other computers cannot use: 1/);
  assert.match(guide, /- folder\/: 작업 폴더의 파일 3개입니다/);
  // 내보내기는 지켜보는 일이 아니라 띠를 바꾸지 않는다(note.txt 는 record 가 쓰지 않아 지켜보지도 않는다)
  assert.deepEqual((await folderView(doc)).mismatches, []);
  bundled = { doc, zip, clipId: (clip.file as { id: string }).id, noteId: note.file.id };
});

test('묶음: 고르지 않으면 folder/ 가 없고 넣지 않은 수를 알린다. SQLite 파일 하나와 저장소 전체 내보내기도 그 수를 알린다. 그 묶음을 가져오면 폴더가 정해지지 않은 작업이다', async () => {
  const { headers, zip } = await exportZip(bundled.doc, '');
  // a.png, media/clip.bin, aic-files/note.txt, aic-screens/aic.fixture-files/p1/files.svg. 비밀 파일(.ssh/config)은 세지 않는다
  assert.deepEqual([headers.get('x-aic-folder'), headers.get('x-aic-folder-left')], ['0', '4']);
  assert.deepEqual(await folderNames(zip), []);
  assert.match((await readZipEntry(zip, 'README.txt')).toString('utf8'), /Files of the work folder not included: 4/);
  const one = await fetch(`${server.url}/api/documents/${bundled.doc}/export`, { headers: auth() });
  assert.equal(one.headers.get('x-aic-folder-left'), '4', 'SQLite 파일 하나에는 폴더의 파일이 들지 않는다');
  await one.arrayBuffer();
  const all = await fetch(`${server.url}/api/storages/Default/export`, { headers: auth() });
  assert.ok(Number(all.headers.get('x-aic-folder-left')) >= 4, String(all.headers.get('x-aic-folder-left')));
  await all.arrayBuffer();
  // folder/ 가 없는 묶음을 가져오면 폴더가 정해지지 않은 작업이다(6절 5번)
  const done = await importApi(zip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.result.folder, undefined);
  const id = done.result.works[0].id;
  const view = await folderView(id);
  assert.deepEqual([view.folder, view.needsFolder], [null, true]);
  assert.deepEqual(leftovers(), []);
});

test('가져오기: folder/ 를 새 작업의 기본 폴더에 풀고 그 폴더를 정한다. 내용은 digest 로 견주고, 기본 폴더가 이미 있고 비어 있지 않으면 " (2)" 이름에 푼다', async () => {
  const check = await importApi(bundled.zip, true);
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.deepEqual([check.result.folder?.files, check.result.folder?.bytes, check.result.folder?.skipped], [3, PNG.length + CLIP.length + fs.statSync(path.join(outside, 'bundle-work', ...SCREEN.split('/'), 'files.svg')).size, 0]);
  const id = check.result.works[0].id;
  assert.deepEqual(leftovers(), [], '살펴보기는 아무것도 풀지 않는다');
  // 같은 이름의 기본 폴더가 이미 있다(지운 저장소의 작업이 쓰던 것 같은). 덮어쓰지 않는다
  const taken = path.join(dataDir, 'works', id);
  writeOld(path.join(taken, 'keep.txt'), 'keep me');
  const done = await importApi(bundled.zip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.result.works[0].id, id);
  const placed = done.result.folder?.folders?.[0];
  assert.deepEqual(placed, { work: id, path: fs.realpathSync(`${taken} (2)`) });
  assert.equal(fs.readFileSync(path.join(taken, 'keep.txt'), 'utf8'), 'keep me');
  assert.ok(fs.readFileSync(path.join(placed!.path, 'aic-files', 'a.png')).equals(PNG));
  assert.ok(fs.readFileSync(path.join(placed!.path, 'media', 'clip.bin')).equals(CLIP));
  assert.ok(fs.existsSync(path.join(placed!.path, ...SCREEN.split('/'), 'files.svg')), '화면의 폴더의 결과 파일도 그 경로에 푼다');
  assert.ok(!fs.existsSync(path.join(placed!.path, 'unrecorded.txt')) && !fs.existsSync(path.join(placed!.path, '.ssh')), '기록하지 않은 파일과 비밀 파일은 오지 않는다');
  assert.equal(JSON.parse(fs.readFileSync(path.join(placed!.path, MARKER_FILE), 'utf8')).work, id, '표시 파일은 새 작업의 것이다');
  assert.deepEqual(leftovers(), []);
  const view = await folderView(id);
  assert.deepEqual([view.folder, view.needsFolder, view.mismatches], [placed!.path, false, []]);
  // 새 작업이 폴더의 원본을 읽는다. 묶음에 들지 않은 파일(바뀌었던 note.txt)은 없는 파일이다
  const clip = await fileRes(id, bundled.clipId);
  assert.equal(clip.status, 200);
  assert.ok(Buffer.from(await clip.arrayBuffer()).equals(CLIP));
  const note = await fileRes(id, bundled.noteId);
  assert.deepEqual([note.status, (await note.json()).reason], [409, 'folder_file_missing']);
});

test('가져오기: folder/ 는 믿지 않는 입력이다. .., 절대 경로, 드라이브 글자, \\, Windows 가 막는 이름, 비밀 파일, . 폴더, 표시 파일, 다른 내용, 다른 크기, 겹친 이름, UTF-8 이 아닌 이름, 한도를 넘는 것은 묶음 전체를 거절하고 아무것도 남기지 않는다', async () => {
  const inner = await readZipEntry(bundled.zip, 'work.sqlite');
  const sqlite = { name: 'work.sqlite', data: inner };
  const good = { name: 'folder/aic-files/a.png', data: PNG };
  let k = 0;
  const write = (entries: Array<{ name: string | Buffer; data: Buffer; flags?: number }>) => {
    const f = path.join(outside, `forged-${(k += 1)}.zip`);
    fs.writeFileSync(f, craft([sqlite, ...entries]));
    return f;
  };
  const refused = async (entries: Array<{ name: string | Buffer; data: Buffer; flags?: number }>, code: string, why: RegExp, limits = {}) => {
    const before = (await storage.listDocuments()).length;
    await assert.rejects(importStorage(storage, write(entries), { folder: importFolder(), limits }), (e: unknown) => {
      assert.ok(e instanceof TransferError, String(e));
      assert.equal(e.code, code, e.message);
      assert.match(e.message, why);
      return true;
    });
    assert.equal((await storage.listDocuments()).length, before, '작업이 들어오지 않았다');
    assert.deepEqual(leftovers(), [], '임시 폴더가 남지 않았다');
  };
  const x = Buffer.from('x');
  await refused([good, { name: 'folder/../evil.txt', data: x }], 'INVALID_INPUT', /empty part, \. or \.\./);
  await refused([{ name: 'folder//abs.txt', data: x }], 'INVALID_INPUT', /must be relative/);
  await refused([{ name: 'folder/C:/x.txt', data: x }], 'INVALID_INPUT', /must be relative/);
  await refused([{ name: 'folder/a\\b.txt', data: x }], 'INVALID_INPUT', /separated with \//);
  await refused([{ name: 'folder/CON.txt', data: x }], 'INVALID_INPUT', /device name/);
  await refused([{ name: 'folder/a?.txt', data: x }], 'INVALID_INPUT', /Windows does not allow/);
  await refused([{ name: 'folder/notes. ', data: x }], 'INVALID_INPUT', /ends with a dot or a space/);
  await refused([{ name: 'folder/.env', data: x }], 'INVALID_INPUT', /keys or passwords/);
  await refused([{ name: 'folder/keys.json', data: x }], 'INVALID_INPUT', /keys or passwords/);
  await refused([{ name: 'folder/.git/config', data: x }], 'INVALID_INPUT', /inside the folder \.git/);
  await refused([{ name: `folder/${MARKER_FILE}`, data: x }], 'INVALID_INPUT', /written by AIC itself/);
  // 기록한 경로지만 내용이나 크기가 다르다
  const forged = Buffer.from(PNG);
  forged[forged.length - 1] ^= 0xff;
  await refused([{ name: 'folder/aic-files/a.png', data: forged }], 'INVALID_INPUT', /differs from the file the work recorded/);
  await refused([{ name: 'folder/aic-files/a.png', data: Buffer.concat([PNG, x]) }], 'INVALID_INPUT', /size .* differs/);
  await refused([good, { name: 'folder/AIC-FILES/A.png', data: PNG }], 'INVALID_INPUT', /same name twice/);
  await refused([{ name: Buffer.from([...Buffer.from('folder/caf'), 0xe9, ...Buffer.from('.txt')]), data: x, flags: 0 }], 'INVALID_INPUT', /not written in UTF-8/);
  await refused([good], 'RESOURCE_LIMIT', /over the limit for one file/, { originalBytes: 10 });
  // 이름이 맞고 기록하지 않은 항목은 풀지 않고 센다. 나머지는 들어온다
  const ok = await importStorage(storage, write([good, { name: 'folder/extra.txt', data: x }]), { folder: importFolder() });
  assert.deepEqual([ok.folder?.files, ok.folder?.skipped], [1, 1]);
  const placed = ok.folder!.folders![0].path;
  assert.ok(fs.readFileSync(path.join(placed, 'aic-files', 'a.png')).equals(PNG));
  assert.equal(fs.existsSync(path.join(placed, 'extra.txt')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'works', '..', 'evil.txt')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'evil.txt')), false);
});

test('보관 작업: 원래 작업의 폴더를 쓴다. 옮긴 폴더 파일은 경로 그대로 읽히고, 새 파일은 원래 작업의 폴더에 쓰며, 둘 사이에는 한 폴더 한 작업의 거절이 없다', async () => {
  const doc = await work('보관 폴더');
  const pic = encodePng(200, 200, { color: [200, 100, 0, 255], level: 0 });
  const f1 = await upload(doc, 'moved.png', pic);
  assert.equal(f1.file.location, 'folder');
  await op(doc, [{ op: 'note.add', input: { text: f1.file.id } }]);
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  assert.equal(added.ok, true, JSON.stringify(added));
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: added.instance });
  assert.equal(sw.switched, true, JSON.stringify(sw));
  const moved = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: ['p1'], moveId: 'mv-folder-1' });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const archive = moved.archive.document as string;
  const docFolder = fs.realpathSync(path.join(dataDir, 'works', doc));
  // 옮긴 파일 줄은 경로 그대로이고 원래 작업의 폴더에서 읽힌다
  const af = ((await api(`/api/documents/${archive}/files`)).files as Array<{ id: string; fileName: string; location: string; path?: string }>).find((f) => f.fileName === 'moved.png')!;
  assert.deepEqual([af.location, af.path], ['folder', 'aic-files/moved.png']);
  const read = await fileRes(archive, af.id);
  assert.equal(read.status, 200);
  assert.ok(Buffer.from(await read.arrayBuffer()).equals(pic));
  let view = await folderView(archive);
  assert.deepEqual([view.folder, view.archiveOf, view.needsFolder, view.mismatches], [docFolder, doc, false, []]);
  // 보관 작업에 더한 파일은 원래 작업의 폴더에 쓴다. 보관 작업의 기본 폴더는 만들지 않는다
  const later = await upload(archive, 'later.txt', bigText('later'));
  assert.equal(later.file.path, 'aic-files/later.txt');
  assert.equal(fs.readFileSync(path.join(docFolder, 'aic-files', 'later.txt'), 'utf8'), bigText('later'));
  assert.equal(fs.existsSync(path.join(dataDir, 'works', archive)), false);
  // AI 도 같은 폴더를 본다
  assert.deepEqual((await call('describe_document', { document: archive })).work_folder, { path: docFolder });
  // 보관 작업에 원래 작업의 폴더를 정해도 거절하지 않고, 원래 작업의 폴더가 정해진다
  const same = await setFolder(archive, docFolder);
  assert.deepEqual([same.ok, same.owner], [true, doc], JSON.stringify(same));
  assert.match(same.summary, /archive work of/);
  // 원래 작업의 폴더를 바꾸면 보관 작업도 따라간다. 견주기는 두 작업의 기록을 모두 본다
  const family = path.join(outside, 'archive-family');
  fs.cpSync(docFolder, family, { recursive: true });
  const moveTo = await setFolder(doc, family);
  assert.equal(moveTo.ok, true, JSON.stringify(moveTo));
  assert.deepEqual([moveTo.matched >= 2, moveTo.missing, moveTo.changed], [true, 0, 0], JSON.stringify(moveTo));
  view = await folderView(archive);
  assert.equal(view.folder, fs.realpathSync(family));
  // 다른 작업은 그 폴더를 쓰지 못한다(2절 7번)
  const other = await work('다른 작업');
  assert.deepEqual([(await setFolder(other, family)).reason], ['folder_nested']);
  // 표시 파일이 보관 작업의 것이어도(1단계에서 보관 작업에 따로 정한 폴더) 같은 작업의 것으로 본다
  const marked = path.join(outside, 'archive-marked');
  writeOld(path.join(marked, MARKER_FILE), JSON.stringify({ format: 1, storage: 'Default', work: archive, name: '보관' }));
  assert.equal((await setFolder(doc, marked)).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(marked, MARKER_FILE), 'utf8')).work, doc);
  assert.equal((await setFolder(doc, family)).ok, true);
  // archive=1 묶음의 folder/ 에는 보관 작업의 폴더 파일도 같은 folder/ 로 들고, 가져오면 새 원래 작업의 폴더에 풀려 두 작업이 함께 쓴다
  const { headers, zip } = await exportZip(doc, '&archive=1&folder=1');
  assert.equal(headers.get('x-aic-archive'), 'included');
  assert.deepEqual(await folderNames(zip), ['folder/aic-files/later.txt', 'folder/aic-files/moved.png']);
  const done = await importApi(zip, false);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.result.works.length, 2);
  const docs = await storage.listDocuments();
  const newArchive = docs.find((d) => done.result.works.some((w) => w.id === d.id) && d.archiveOf)!;
  const newOriginal = newArchive.archiveOf!;
  assert.deepEqual(done.result.folder?.folders?.map((f) => f.work), [newOriginal], '폴더는 원래 작업에만 정한다');
  const newFile = ((await api(`/api/documents/${newArchive.id}/files`)).files as Array<{ id: string; fileName: string }>).find((f) => f.fileName === 'moved.png')!;
  const again = await fileRes(newArchive.id, newFile.id);
  assert.equal(again.status, 200);
  assert.ok(Buffer.from(await again.arrayBuffer()).equals(pic));
  assert.equal((await folderView(newArchive.id)).folder, done.result.folder!.folders![0].path);
});

test('보관 작업: 다른 저장소(서버 DB 흉내)의 보관 작업으로도 작업 폴더의 파일을 쓰는 화면을 옮긴다. 작업 폴더는 저장소 종류와 상관이 없다(15절 8번)', async () => {
  const doc = await work('서버 DB 보관');
  const kept = Buffer.alloc(LARGE + 100, 6);
  const f1 = await upload(doc, 'kept.bin', kept);
  assert.equal(f1.file.location, 'folder');
  await op(doc, [{ op: 'note.add', input: { text: f1.file.id } }]);
  const added = (await engine.addInstance({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), package: 'aic.fixture-files' })) as OperationOk & { instance: string };
  const sw = await api(`/api/documents/${doc}/switch`, { requestId: rid(), base: await latestOf(doc), to: added.instance });
  assert.equal(sw.switched, true, JSON.stringify(sw));
  // 저장소가 둘인 코어를 흉내 낸다: 이 작업은 Default 에, 고른 Server 는 다른 저장소다(1.1.0 까지는 서버 DB 저장소면 folder_files 로 거절했다)
  const here = { storageOf: engine.storageOf, newDocumentId: engine.newDocumentId };
  engine.storageOf = () => 'Default';
  engine.newDocumentId = async (attempt, st) => (st === 'Server' ? `srv~doc-${90 + attempt}` : here.newDocumentId(attempt, st));
  try {
    const out = await api(`/api/documents/${doc}/archive`, { requestId: rid(), base: await latestOf(doc), instances: ['p1'], moveId: 'mv-folder-2', storage: 'Server' });
    assert.equal(out.ok, true, JSON.stringify(out));
    const archive = out.archive.document as string;
    const af = ((await api(`/api/documents/${archive}/files`)).files as Array<{ id: string; fileName: string; location: string; path?: string }>).find((f) => f.fileName === 'kept.bin')!;
    assert.deepEqual([af.location, af.path], ['folder', 'aic-files/kept.bin']);
    // 보관 작업은 원래 작업의 폴더에서 읽는다
    const read = await fileRes(archive, af.id);
    assert.equal(read.status, 200);
    assert.ok(Buffer.from(await read.arrayBuffer()).equals(kept));
    assert.equal((await folderView(archive)).archiveOf, doc);
  } finally {
    engine.storageOf = here.storageOf;
    engine.newDocumentId = here.newDocumentId;
  }
});

test('aic folder --export-files: DB 의 작은 원본과 큰 원본의 사본을 aic-files/ 에 쓰고 줄은 DB 의 파일 그대로 둔다. 다시 불러도 사본을 또 쓰지 않고, 원본을 지운 파일, 비밀 파일, 메모의 그림은 쓰지 않는다', async () => {
  // 작업 폴더를 쓰지 않던 때(예전 방식)에 넣은 파일을 흉내 낸다
  engine.workFolders = null;
  let doc: string;
  let small: { file: { id: string; location: string } };
  let big: { file: { id: string; location: string } };
  let text: { file: { id: string; location: string } };
  const smallPng = encodePng(8, 8, { color: [1, 200, 3, 255] });
  const bigBytes = Buffer.alloc(90 * 1024, 9);
  const memoPng = encodePng(5, 5, { color: [9, 9, 9, 255] });
  try {
    doc = await work('꺼내기');
    small = await upload(doc, 'small.png', smallPng);
    big = await upload(doc, 'big.bin', bigBytes);
    text = await upload(doc, 'plan.txt', '짧은 계획\n');
    assert.deepEqual([small.file.location, big.file.location, text.file.location], ['db', 'db', 'db']);
    // 원본을 지운 큰 파일과 비밀 파일의 이름(옛 줄이나 가져온 줄)
    await storage.transaction(doc, async (tx) => {
      const base = { width: null, height: null, reducedKind: null, reduced: null, keptUnusedAt: null, createdBy: HUMAN_ID, createdAt: new Date().toISOString(), location: 'db' as const, path: null, vcsCommit: null };
      await tx.insertWorkFile({ ...base, id: await tx.nextId('file-'), digest: sha('gone'), mediaType: 'application/octet-stream', kind: 'other', encoding: null, bytes: 70 * 1024, fileName: 'gone.bin', large: true, originalRemovedAt: new Date().toISOString() });
      const blob = await tx.putBlobBytes(Buffer.from('{"token":"test-db-secret"}'));
      await tx.insertWorkFile({ ...base, id: await tx.nextId('file-'), digest: blob, mediaType: 'application/json', kind: 'text', encoding: 'utf-8', bytes: 26, fileName: 'credentials.json', large: false, originalRemovedAt: null });
    });
    const memo = await engine.apply({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, { requestId: rid(), base: await latestOf(doc), steps: [{ op: 'core.memo.add', input: { external: { tool: '시험 그림', image: { mediaType: 'image/png', data: memoPng.toString('base64') } } } }] });
    assert.equal(memo.ok, true, JSON.stringify(memo));
  } finally {
    engine.workFolders = folders;
  }
  // 같은 이름의 다른 파일이 폴더에 이미 있으면 " (2)" 이름에 쓴다
  const dir = path.join(outside, 'export-files');
  assert.equal((await setFolder(doc!, dir)).ok, true);
  writeOld(path.join(dir, 'aic-files', 'small.png'), 'someone else');
  // AI 키는 쓰지 못한다
  assert.equal((await api(`/api/documents/${doc!}/folder/export-files`, {}, aiKey)).status, 403);
  const before = await storage.transaction(doc!, (tx) => tx.workFiles());
  const out = await api(`/api/documents/${doc!}/folder/export-files`, {});
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual([out.exported, out.already, out.removed, out.missing, out.secret], [3, 0, 1, 0, 1], JSON.stringify(out));
  assert.match(out.summary, /Wrote copies of 3 files/);
  assert.match(out.summary, /The files stay in the database/);
  const realDir = fs.realpathSync(dir);
  assert.equal(out.folder, realDir);
  // 답에는 쓴 사본의 폴더 안 경로가 든다
  assert.deepEqual(
    (out.files as Array<{ id: string; path: string; already?: boolean }>).map((f) => [f.id, f.path, f.already ?? false]).sort(),
    [
      [small.file.id, 'aic-files/small (2).png', false],
      [big.file.id, 'aic-files/big.bin', false],
      [text.file.id, 'aic-files/plan.txt', false],
    ].sort(),
  );
  assert.equal(fs.readFileSync(path.join(realDir, 'aic-files', 'small.png'), 'utf8'), 'someone else', '있던 파일은 그대로다');
  assert.ok(fs.readFileSync(path.join(realDir, 'aic-files', 'small (2).png')).equals(smallPng));
  assert.ok(fs.readFileSync(path.join(realDir, 'aic-files', 'big.bin')).equals(bigBytes));
  assert.equal(fs.readFileSync(path.join(realDir, 'aic-files', 'plan.txt'), 'utf8'), '짧은 계획\n');
  // 줄은 하나도 바뀌지 않는다(location 은 db, path 와 커밋 id 도 없다). DB 의 원본도 남는다
  const rows = await storage.transaction(doc!, (tx) => tx.workFiles());
  assert.deepEqual(rows, before);
  assert.deepEqual(rows.map((r) => [r.location ?? 'db', r.path ?? null, r.vcsCommit ?? null]), rows.map(() => ['db', null, null]));
  const s = (await rowOf(doc!, small.file.id))!;
  assert.ok(await storage.transaction(doc!, (tx) => tx.blobBytes(s.digest)), '작은 원본은 blobs 에 남는다');
  const b = (await rowOf(doc!, big.file.id))!;
  assert.equal(await storage.hasLargeFile(doc!, b.digest), true, '큰 원본은 보관소에 남는다');
  // 원본을 지운 파일과 비밀 파일은 쓰지 않는다
  assert.equal(fs.existsSync(path.join(realDir, 'aic-files', 'credentials.json')), false);
  assert.equal(fs.existsSync(path.join(realDir, 'aic-files', 'gone.bin')), false);
  // 메모의 그림은 DB 에 그대로 있고 폴더에 쓰지 않는다
  const memoImage = await fetch(`${server.url}/api/documents/${doc!}/blobs/${sha(memoPng)}`, { headers: auth() });
  assert.equal(memoImage.status, 200);
  assert.ok(Buffer.from(await memoImage.arrayBuffer()).equals(memoPng));
  assert.deepEqual(fs.readdirSync(path.join(realDir, 'aic-files')).sort(), ['big.bin', 'plan.txt', 'small (2).png', 'small.png']);
  // 원본은 여전히 DB 에서 읽고 사본은 지켜보지 않는다. 사본을 바꿔도 읽기와 띠에는 아무 일이 없다
  writeOld(path.join(realDir, 'aic-files', 'plan.txt'), '사람이 고친 사본\n');
  await op(doc!, [{ op: 'note.add', input: { text: big.file.id } }]);
  const res = await fileRes(doc!, big.file.id);
  assert.equal(res.status, 200);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(bigBytes));
  const textRes = await fileRes(doc!, text.file.id);
  assert.equal(await textRes.text(), '짧은 계획\n');
  const band = await folderView(doc!);
  assert.deepEqual(band.mismatches, [], JSON.stringify(band.mismatches));
  // 다시 부르면 같은 바이트의 사본은 다시 쓰지 않는다. 바뀐 사본(plan.txt)은 덮어쓰지 않고 " (2)" 에 쓴다. 위의 note.add 로 big.bin 이
  // 다시 쓰여 그 줄의 keptUnusedAt 이 바뀌었으므로 줄은 여기서 다시 읽어 견준다
  const mid = await storage.transaction(doc!, (tx) => tx.workFiles());
  const again = await api(`/api/documents/${doc!}/folder/export-files`, {});
  assert.deepEqual([again.ok, again.exported, again.already, again.removed, again.missing, again.secret], [true, 1, 2, 1, 0, 1], JSON.stringify(again));
  assert.deepEqual(
    (again.files as Array<{ id: string; path: string; already?: boolean }>).map((f) => [f.id, f.path, f.already ?? false]).sort(),
    [
      [small.file.id, 'aic-files/small (2).png', true],
      [big.file.id, 'aic-files/big.bin', true],
      [text.file.id, 'aic-files/plan (2).txt', false],
    ].sort(),
  );
  assert.deepEqual(fs.readdirSync(path.join(realDir, 'aic-files')).sort(), ['big.bin', 'plan (2).txt', 'plan.txt', 'small (2).png', 'small.png']);
  assert.equal(fs.readFileSync(path.join(realDir, 'aic-files', 'plan.txt'), 'utf8'), '사람이 고친 사본\n');
  assert.equal(fs.readFileSync(path.join(realDir, 'aic-files', 'plan (2).txt'), 'utf8'), '짧은 계획\n');
  // 세 번째에는 쓸 것이 없다
  const third = await api(`/api/documents/${doc!}/folder/export-files`, {});
  assert.deepEqual([third.exported, third.already], [0, 3], JSON.stringify(third));
  assert.deepEqual(await storage.transaction(doc!, (tx) => tx.workFiles()), mid);
});

test('aic folder --export-files: 폴더가 정해지지 않았으면 기본 폴더를 만들어 사본을 쓴다', async () => {
  const doc = await work('기본 폴더에 꺼내기');
  // 작은 파일이라 DB 에 들고, 폴더는 아직 없다
  const small = await upload(doc, 'note.txt', '기본 폴더로\n');
  assert.equal(small.file.location, 'db');
  assert.equal((await folderView(doc)).folder, null);
  const out = await api(`/api/documents/${doc}/folder/export-files`, {});
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.exported, 1);
  assert.ok(out.folder);
  assert.equal((await folderView(doc)).folder !== null, true);
  assert.equal(fs.readFileSync(path.join(out.folder, 'aic-files', 'note.txt'), 'utf8'), '기본 폴더로\n');
  assert.equal((await rowOf(doc, small.file.id))!.location ?? 'db', 'db');
});

test('aic export --folder-files 와 aic import 의 줄: 명령도 화면과 같은 고르기를 쓴다', async () => {
  const out = path.join(outside, 'cli-export.zip');
  const r = await exportWorkViaCore(server.url, humanKey, bundled.doc, out, { folderFiles: true });
  assert.deepEqual([r.bundle, r.folderIncluded, r.folderSkipped, r.folderLeft], [true, 3, 1, 0]);
  await assert.rejects(exportWorkViaCore(server.url, humanKey, bundled.doc, path.join(outside, 'cli-export.sqlite'), { folderFiles: true }), /only into a zip bundle/);
  const plan = await importApi(out, true);
  const lines = importLines(plan.result, 'Default').join('\n');
  assert.match(lines, /Will put 3 file\(s\) of the work folder/);
});
