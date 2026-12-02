// 작업 시작의 흐름(032 2.4절 5번에서 8번). AI 의 create_document 와 화면의 [새 작업] 이 시작할 작업을 열고, 사람이 선택창에서 저장소와
// 작업물 이름을 고르면 만들거나 이어서 한다. aic watch 가 결과로 깨운다. 저장소 화면 API 는 사람 키로만 바꾸고 접속 주소는 어디에도 싣지 않는다.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, MemorySecretStore, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { DEFAULT_STORAGE } from '../../packages/core/src/store/routing.ts';
import { StorageCatalog } from '../../packages/core/src/store/storages.ts';
import { runWatch } from '../../packages/cli/src/watch.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-workstart-'));
const data = path.join(root, 'data');
const folder = path.join(root, '작업 폴더');
fs.mkdirSync(data);
fs.mkdirSync(folder);
const PASSWORD = 'pw-Qq77-never-show';
const DSN = `postgresql://writer:${PASSWORD}@pg.example.test:6543/aicdb?sslmode=require`;
const plugins = new Map([
  [story.manifest.id, story],
  [fixture.manifest.id, fixture],
]);

let catalog: StorageCatalog;
let server: CoreServer;
let aiKey: string;
let humanKey: string;
let engine: Engine;

before(async () => {
  // PostgreSQL 은 열기를 바꿔 넣어 메모리 안의 SQLite 로 연다. 네트워크에 닿지 않고 접속 주소가 어디로 새는지만 본다
  const open = async (dsn: string): Promise<Storage> => {
    // 꺼진 서버는 드라이버가 하듯 주소를 오류 글에 담아 던진다. 그 글이 화면과 AI 에게 그대로 가지 않는지 본다
    if (dsn.includes('down.example.test')) throw new Error(`connect ECONNREFUSED for ${dsn}`);
    return openStorage(dsn.startsWith('postgres') ? 'sqlite::memory:' : dsn);
  };
  catalog = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets: new MemorySecretStore(), open, probe: { env: {}, home: root, platform: process.platform, readFile: () => null } });
  const storage = catalog.routed;
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.newDocumentId = (attempt, name) => storage.newDocumentId(name ?? DEFAULT_STORAGE, attempt);
  // 폴더 열기(032 35.5절)는 가짜로 바꿔 넣어 무엇을 열라고 했는지만 본다
  server = await startCoreServer({ engine, auth, plugins, port: 0, storages: catalog, openFolder: (f) => (openedFolders.push(f), true) });
});

const openedFolders: string[] = [];

after(async () => {
  await server.close();
  await catalog.routed.close();
  fs.rmSync(root, { recursive: true, force: true });
});

async function connect() {
  const client = new Client({ name: 'start-test', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  return client;
}
const callText = async (c: Client, tool: string, args: Record<string, unknown>) => ((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(await callText(c, tool, args));
const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

test('AI 의 create_document 는 시작할 작업만 연다. 사람이 고르면 그 저장소에 만들고, 같은 이름이면 이어서 하며, watch 가 결과로 깨운다', { timeout: 60_000 }, async () => {
  const ai = await connect();
  try {
    // 고를 수 없는 플러그인은 사람이 고르기 전에 거절한다
    const refused = await call(ai, 'create_document', { title: '고르지 않음' });
    assert.equal(refused.error, 'INVALID_INPUT');
    assert.equal(refused.details.availablePlugins.length, 2);
    assert.equal((await api('/api/starts/current')).body.start, null, '거절은 아무것도 열지 않는다');

    // 사람이 폴더 하나를 저장소로 더한다
    const added = await api('/api/storages', { kind: 'sqlite', folder });
    assert.equal(added.body.ok, true, JSON.stringify(added.body));
    const place = added.body.storage.name as string;
    assert.equal(place, '작업 폴더');

    // 작업이 하나도 없는 동안 watch 는 연 시작할 작업의 결과를 기다린다
    const opened = await call(ai, 'create_document', { title: '여름 계획', plugin: 'aic.story' });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.status, 'waiting');
    assert.match(opened.next, /Opened a dialog on the person's screen/);
    assert.equal(opened.documentId, undefined, '바로 만들지 않는다');
    assert.deepEqual((await engine.storage.listDocuments()).length, 0);
    const current = (await api('/api/starts/current')).body;
    assert.equal(current.start.id, opened.start);
    assert.equal(current.start.openedByKind, 'ai');
    assert.equal(current.start.title, '여름 계획');
    const watching = runWatch({ url: server.url, key: aiKey, timeoutMs: 20_000 });
    await new Promise((r) => setTimeout(r, 300));
    // 사람이 고른다: 저장소는 더한 폴더, 이름은 바꿔서
    const chosen = await api(`/api/starts/${opened.start}/choose`, { storage: place, title: '여름 여행 계획' });
    assert.equal(chosen.body.ok, true, JSON.stringify(chosen.body));
    assert.equal(chosen.body.start.status, 'created');
    assert.equal(chosen.body.start.document, 's1~doc-1');
    const woke = await watching;
    assert.equal(woke.code, 0, woke.line);
    assert.match(woke.line, /The person created a new work in the chooser \(work to start start-\d+, work s1~doc-1 "여름 여행 계획", storage 작업 폴더\)/);
    assert.match(woke.line, /describe_document/);
    assert.match(woke.line, /--document s1~doc-1/);
    // 한 번 알린 결과로는 다시 깨우지 않는다
    assert.equal((await api('/api/waiting', undefined, aiKey)).body.start, null);

    // AI 가 보는 목록과 설명에는 저장소 이름과 폴더의 마지막 이름만 있다
    const listed = await call(ai, 'list_documents', {});
    assert.deepEqual(listed.documents.map((d: { id: string; storage: string; title: string }) => [d.id, d.storage, d.title]), [['s1~doc-1', place, '여름 여행 계획']]);
    assert.equal(listed.start.status, 'created');
    assert.deepEqual(listed.storages.map((s: { name: string; folder?: string }) => [s.name, s.folder ?? null]), [[DEFAULT_STORAGE, 'data'], [place, '작업 폴더']]);
    const described = await call(ai, 'describe_document', { document: 's1~doc-1' });
    assert.deepEqual(described.storage, { name: place, kind: 'sqlite', folder: '작업 폴더' });
    assert.ok(!JSON.stringify(listed).includes(root) && !JSON.stringify(described).includes(root), '폴더의 전체 경로는 AI 에게 보이지 않는다');

    // 같은 이름을 고르면 새로 만들지 않고 이어서 한다. AI 가 준 플러그인은 더하지 않는다
    const again = await call(ai, 'create_document', { title: '여름 여행 계획', plugin: 'aic.fixture' });
    const resumed = await api(`/api/starts/${again.start}/choose`, { storage: place, title: '  여름 여행 계획 ' });
    assert.equal(resumed.body.start.status, 'resumed');
    assert.equal(resumed.body.start.document, 's1~doc-1');
    const instances = (await api('/api/documents/s1~doc-1/instances')).body.instances;
    assert.deepEqual(instances.map((i: { package: string }) => i.package), ['aic.story'], '이어서 하는 작업에는 플러그인을 더하지 않는다');
    const wokeAgain = await runWatch({ url: server.url, key: aiKey, document: 's1~doc-1', timeoutMs: 5_000 });
    assert.equal(wokeAgain.code, 0, wokeAgain.line);
    assert.match(wokeAgain.line, /picked an existing work in the chooser to continue/);
    assert.match(wokeAgain.line, /start with read_changes and read_concept/);
    assert.equal(resumed.body.start.revision, undefined);

    // 기본 저장소에도 같은 이름을 만들 수 있다(저장소마다 겹치지 않는다)
    const third = await call(ai, 'create_document', { title: '여름 여행 계획', plugin: 'aic.fixture' });
    const inDefault = await api(`/api/starts/${third.start}/choose`, { title: '여름 여행 계획' });
    assert.equal(inDefault.body.start.status, 'created');
    assert.equal(inDefault.body.start.document, 'doc-1');
    assert.equal(inDefault.body.start.storage, DEFAULT_STORAGE);
  } finally {
    await ai.close();
  }
});

test('같은 이름이 둘 이상인 옛 작업은 마지막 변경 시각과 함께 보이고 하나를 골라야 한다. 취소와 앞의 것 닫기도 알린다', { timeout: 60_000 }, async () => {
  const ai = await connect();
  try {
    // 이 규칙 앞에 만든 작업: 같은 이름이 기본 저장소에 둘
    const a = await engine.createDocument({ participant: AI_ID }, { title: '옛 이름', plugin: 'aic.story' });
    const b = await engine.createDocument({ participant: AI_ID }, { title: '옛 이름', plugin: 'aic.story' });
    const opened = await call(ai, 'create_document', { title: '옛 이름', plugin: 'aic.story' });
    const dup = await api(`/api/starts/${opened.start}/choose`, { title: '옛 이름' });
    assert.equal(dup.body.ok, false);
    assert.equal(dup.body.reason, 'duplicate_title');
    assert.deepEqual(dup.body.details.documents.map((d: { id: string }) => d.id), [a.documentId, b.documentId]);
    assert.ok(dup.body.details.documents.every((d: { changedAt: string | null }) => typeof d.changedAt === 'string'));
    const docs = (await api(`/api/storages/${encodeURIComponent(DEFAULT_STORAGE)}/documents`)).body.documents;
    assert.ok(docs.some((d: { id: string; changedAt: string }) => d.id === b.documentId && d.changedAt));
    const picked = await api(`/api/starts/${opened.start}/choose`, { title: '옛 이름', document: b.documentId });
    assert.equal(picked.body.start.status, 'resumed');
    assert.equal(picked.body.start.document, b.documentId);
    await api('/api/waiting', undefined, aiKey);

    // 열린 것은 하나다. 새 요청이 오면 앞의 것을 닫고(replaced) 연 쪽에 알린다
    const first = await call(ai, 'create_document', { title: '첫째', plugin: 'aic.story' });
    const fromScreen = await api('/api/starts', {});
    assert.equal(fromScreen.body.start.openedByKind, 'human');
    assert.equal(fromScreen.body.start.plugin, null, '화면의 [새 작업] 은 플러그인을 선택창에서 고른다');
    const replaced = await runWatch({ url: server.url, key: aiKey, timeoutMs: 5_000 });
    assert.match(replaced.line, new RegExp(`Work to start ${first.start} was closed because another start request came in`));
    // 화면에서 연 것은 사람이 플러그인을 고른다. 고르지 않으면 두 플러그인 가운데 고르라고 거절한다
    const noPlugin = await api(`/api/starts/${fromScreen.body.start.id}/choose`, { title: '화면에서 시작' });
    assert.equal(noPlugin.body.error, 'INVALID_INPUT');
    const viaScreen = await api(`/api/starts/${fromScreen.body.start.id}/choose`, { title: '화면에서 시작', plugin: 'aic.fixture' });
    assert.equal(viaScreen.body.start.status, 'created');

    // 취소도 알린다
    const toCancel = await call(ai, 'create_document', { title: '안 할 일', plugin: 'aic.story' });
    const watching = runWatch({ url: server.url, key: aiKey, document: b.documentId, timeoutMs: 10_000 });
    await new Promise((r) => setTimeout(r, 300));
    const cancelled = await api(`/api/starts/${toCancel.start}/cancel`, {});
    assert.equal(cancelled.body.start.status, 'cancelled');
    const woke = await watching;
    assert.equal(woke.code, 0, woke.line);
    assert.match(woke.line, /The person cancelled starting a work in the chooser/);
    const closed = await api(`/api/starts/${toCancel.start}/choose`, { title: 'x' });
    assert.equal(closed.body.error, 'INVALID_STATE');
  } finally {
    await ai.close();
  }
});

test('저장소와 시작할 작업을 바꾸는 API 는 사람 키로만 받는다. AI 는 바로 만들 수도 없다', async () => {
  const refuse = async (p: string, body?: unknown) => assert.equal((await api(p, body, aiKey)).status, 403, p);
  await refuse('/api/folders');
  await refuse('/api/storages', { kind: 'sqlite', folder });
  await refuse('/api/storages/test', { dsn: DSN });
  await refuse('/api/starts', {});
  await refuse('/api/starts/start-1/choose', { title: 'x' });
  await refuse('/api/starts/start-1/cancel', {});
  await refuse('/api/documents', { title: 'AI 가 바로', plugin: 'aic.story' });
  // 읽기는 된다. AI 키에는 폴더의 전체 경로가 없다
  const forAi = (await api('/api/storages', undefined, aiKey)).body;
  assert.equal(forAi.ok, true);
  assert.ok(!JSON.stringify(forAi).includes(root));
  const forHuman = (await api('/api/storages')).body;
  assert.ok(forHuman.storages.some((s: { folder: string | null }) => s.folder === folder), '사람의 화면에는 폴더 경로가 있다');
  // 처음 화면의 저장 위치(032 35.5절): 사람 키에만 SQLite 저장소의 폴더 경로가 있고, 자동 백업 칸(backup)은 이제 없다
  const homeHuman = (await api('/api/home')).body;
  assert.ok(homeHuman.storages.some((s: { folder: string | null; isDefault: boolean }) => s.isDefault && s.folder === data), JSON.stringify(homeHuman.storages));
  assert.equal(homeHuman.features.openFolder, true);
  assert.ok(!JSON.stringify(forHuman).includes('"backup"'));
  const homeAi = (await api('/api/home', undefined, aiKey)).body;
  assert.ok(!JSON.stringify(homeAi).includes(root), 'AI 키에는 폴더의 전체 경로가 없다');
  // 폴더 열기는 사람 키로만 되고 SQLite 저장소의 폴더를 연다
  await refuse(`/api/storages/${encodeURIComponent(DEFAULT_STORAGE)}/open-folder`, {});
  assert.deepEqual(openedFolders, []);
  const openedDefault = (await api(`/api/storages/${encodeURIComponent(DEFAULT_STORAGE)}/open-folder`, {})).body;
  assert.deepEqual([openedDefault.ok, openedDefault.folder], [true, data]);
  assert.deepEqual(openedFolders, [data]);
  // 사람 키의 바로 만들기도 같은 저장소에 같은 이름을 만들지 않는다
  const dup = (await api('/api/documents', { title: '화면에서 시작', plugin: 'aic.story' })).body;
  assert.equal(dup.reason, 'duplicate_title');
  // 폴더 목록: 아래 폴더와 저장소 파일이 있는지
  const listing = (await api(`/api/folders?path=${encodeURIComponent(root)}`)).body;
  assert.equal(listing.ok, true);
  assert.ok(listing.folders.some((f: { name: string }) => f.name === '작업 폴더'));
  const inside = (await api(`/api/folders?path=${encodeURIComponent(folder)}`)).body;
  assert.equal(inside.hasStore, true);
  assert.deepEqual(inside.sqliteFiles, []);
  assert.equal(inside.parent, root);
  // aic.sqlite 가 없고 내보낸 파일이 있는 폴더: SQLite 머리를 가진 .sqlite 와 .db 만 알린다
  const exportDir = fs.mkdtempSync(path.join(root, '내보낸 곳-'));
  fs.copyFileSync(path.join(folder, 'aic.sqlite'), path.join(exportDir, 'aic-기본-20261118.sqlite'));
  fs.writeFileSync(path.join(exportDir, '가짜.sqlite'), 'SQLite 가 아니다');
  fs.writeFileSync(path.join(exportDir, '메모.txt'), '글');
  const exported = (await api(`/api/folders?path=${encodeURIComponent(exportDir)}`)).body;
  assert.equal(exported.hasStore, false);
  assert.deepEqual(exported.sqliteFiles.map((f: { name: string }) => f.name), ['aic-기본-20261118.sqlite']);
  assert.equal((await api(`/api/folders?path=${encodeURIComponent(path.join(root, '없는 폴더'))}`)).body.ok, false);
});

test('PostgreSQL 접속 주소와 비밀번호는 어느 API 와 MCP 응답에도 없다', async () => {
  const ai = await connect();
  try {
    const added = await api('/api/storages', { kind: 'postgres', name: '클라우드', dsn: DSN });
    assert.equal(added.body.ok, true, JSON.stringify(added.body));
    const tested = await api('/api/storages/test', { name: '클라우드' });
    assert.equal(tested.body.summary, 'Connected (postgresql://pg.example.test:6543/aicdb)');
    const opened = await call(ai, 'create_document', { title: '클라우드 작업', plugin: 'aic.story' });
    const made = await api(`/api/starts/${opened.start}/choose`, { storage: '클라우드', title: '클라우드 작업' });
    assert.equal(made.body.start.document, 'p1~doc-1');
    const outputs = [
      JSON.stringify(added.body),
      JSON.stringify(tested.body),
      JSON.stringify(made.body),
      JSON.stringify((await api('/api/storages')).body),
      JSON.stringify((await api('/api/storages', undefined, aiKey)).body),
      JSON.stringify((await api('/api/documents')).body),
      JSON.stringify((await api('/api/starts/current')).body),
      JSON.stringify((await api('/api/storages/%ED%81%B4%EB%9D%BC%EC%9A%B0%EB%93%9C/documents')).body),
      await callText(ai, 'list_documents', {}),
      await callText(ai, 'describe_document', { document: 'p1~doc-1' }),
      await callText(ai, 'read_concept', { document: 'p1~doc-1' }),
      ai.getInstructions() ?? '',
      fs.readFileSync(path.join(data, 'storages.json'), 'utf8'),
    ];
    for (const text of outputs) {
      assert.ok(!text.includes(PASSWORD), '비밀번호가 보이면 안 된다');
      assert.ok(!text.includes('writer:'), '사용자 이름이 보이면 안 된다');
      assert.ok(!text.includes(DSN), '접속 주소가 보이면 안 된다');
    }
    const describedStorage = JSON.parse(outputs[9]).storage;
    assert.deepEqual(describedStorage, { name: '클라우드', kind: 'postgres' });
    // 접속하지 못한 주소의 거절에도 비밀번호가 없다
    const bad = await api('/api/storages', { kind: 'postgres', name: '꺼진 서버', dsn: `postgresql://writer:${PASSWORD}@down.example.test/aic` });
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.reason, 'connect_failed');
    assert.match(bad.body.summary, /Could not connect \(postgresql:\/\/down\.example\.test\/aic\)/);
    assert.ok(!JSON.stringify(bad.body).includes(PASSWORD) && !JSON.stringify(bad.body).includes('writer:'));
    const badTest = await api('/api/storages/test', { dsn: `postgresql://writer:${PASSWORD}@down.example.test/aic` });
    assert.ok(!JSON.stringify(badTest.body).includes(PASSWORD));
  } finally {
    await ai.close();
  }
});
