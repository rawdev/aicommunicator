// 이 컴퓨터에서만 하는 일(draft_participant_cursor.md 2.3절, rawdev 2026-12-06). 코어를 켠 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 일은 이
// 컴퓨터의 참여자만 한다. 이 컴퓨터의 참여자는 기본 참여자(human-1, ai-1)이고 이 컴퓨터에서 연결한 것이다. 원격 참여자의 키나 이 컴퓨터가 아닌
// 주소에서 온 요청은 코어가 local_only 로 거절하고(HTTP 는 403), 답에서 이 컴퓨터의 경로(full_path, 작업 폴더, 저장소의 폴더, watch 명령)를 뺀다. 새
// 작업, 플러그인 화면과 그 일, 고르기, 메모, 읽기는 원격에게도 된다. 화면(host.js)은 원격이면 그 버튼과 칸을 숨긴다(vm 으로 그린다).
// 이 컴퓨터의 다른 주소(192.168)로 붙는 시험은 그 주소가 없는 컴퓨터에서 건너뛴다(lan.test.ts 와 같다).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, makePlugin, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { LOCAL_ONLY_TEXT, onThisComputer, REMOTE_FOLDER_MISSING_TEXT } from '../../packages/core/src/auth/participants.ts';
import { AI_SAVED_FOLDER_LINE, AI_SAVED_LINE } from '../../packages/core/src/concept/concept.ts';
import { WorkFolders } from '../../packages/core/src/files/folder.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import type { PluginAdvisories } from '../../packages/core/src/registry/advisories.ts';
import type { PluginManager } from '../../packages/core/src/registry/manager.ts';
import type { UpdateNotice } from '../../packages/core/src/registry/updates.ts';
import { stopPngRenderer } from '../../packages/core/src/render/png.ts';
import { runner } from '../conformance/helpers.ts';
import { fileFixture } from '../fixtures/file-fixture.ts';
import { encodePng } from '../fixtures/image-encode.ts';
import { hostLang, koreanHost } from './host-lang.ts';

const COMPUTER = 'abcd0123'.repeat(4);
/** 시험의 watch 명령. 이 컴퓨터의 경로가 든 모양이다(packages/cli/src/watch.ts 의 watchCommand). */
const WATCH = '"C:/Program Files/nodejs/node.exe" "C:/aic-local-only/cli.js" "watch"';
/** 작업 폴더가 꼭 있어야 하는 시험용 패키지(work-folder-required.test.ts 와 같다). 코어가 이 컴퓨터에 기본 폴더를 둔다. */
const folderFixture = makePlugin({ ...fileFixture.manifest, id: 'aic.fixture-folder', title: '폴더 쪽지', workFolder: 'required' }, fileFixture.code, fileFixture.dir);
const plugins = new Map([fileFixture, folderFixture].map((p) => [p.manifest.id, p]));
let storage: Storage;
let server: CoreServer;
let engine: Engine;
let dataDir: string;
/** 데이터 폴더 밖의 시험 폴더(사람의 프로젝트 폴더 흉내). */
let outside: string;
let humanKey: string;
let aiKey: string;
let remoteHumanKey: string;
let remoteAiKey: string;
let remoteHumanId: string;
let remoteAiId: string;
let localAi: Client;
let remoteAi: Client;
/** 가짜 openFolder 가 받은 경로. */
const opened: string[] = [];
let n = 0;
const rid = () => `lo-${(n += 1)}`;

/** 이 컴퓨터의 IPv4 주소 가운데 192.168 의 것(lan.test.ts 와 같다). */
const own192 = Object.values(os.networkInterfaces())
  .flatMap((list) => list ?? [])
  .find((a) => a.family === 'IPv4' && !a.internal && a.address.startsWith('192.168.'))?.address;

/** 플러그인 창의 가짜 관리자. 설치와 지우기는 아무것도 하지 않고 답만 한다. */
const manager = {
  overview: async () => ({ registry: 'https://registry.test', protocol: 1, stateId: 'state-1', plugins: [], unopenable: [], canRestart: false }),
  search: async () => ({ plugins: [] }),
  publisher: async () => null,
  plan: async () => ({ items: [], problems: [], warnings: [], notes: [] }),
  install: async () => ({ installed: [], restart: false }),
  planSync: async () => ({ plan: { items: [], problems: [], warnings: [], notes: [] } }),
  sync: async () => ({ installed: [], restart: false }),
  remove: () => ({ ok: true }),
  sawAiClient: () => undefined,
} as unknown as PluginManager;

/** 사람의 답을 기다리는 등록 사이트의 알림 하나(advisories.ts 의 AdvisoryStatus 모양). */
const ADVISORY = {
  id: fileFixture.manifest.id,
  version: fileFixture.manifest.version,
  advisory: { serial: 3, severity: 'recall', reason: '시험의 회수 알림' },
  pending: { serial: 3, severity: 'recall', reason: '시험의 회수 알림' },
  scope: 'version',
  askSerial: 3,
  askSerials: [3],
  question: true,
  blocked: false,
  kept: null,
};
/** 사람의 화면이 GET /api/updates 로 받는 사이트 소식(updates.ts 의 SiteNews 모양). */
const SITE_NEWS = {
  checkedAt: '2026-12-16T00:00:00.000Z',
  home: 'https://registry.test/',
  items: [{ id: 'maker.map', title: 'Map', url: 'https://registry.test/plugins/maker.map', publishedAt: '2026-12-15T00:00:00.000Z' }],
  newsPage: 'https://registry.test/news',
  posts: [{ id: 3, kind: 'notice', title: 'Planned downtime', url: 'https://registry.test/news/3', pinned: true, publishedAt: '2026-12-15T00:00:00.000Z' }],
};
/**
 * 새 버전 알림의 가짜. 화면(screen)에는 새 버전, 등록 사이트 밖에서 받은 플러그인의 내림, 사이트 소식을 모두 주고, AI 의 start_work(view)에는 확인을
 * 끈 결과를 준다(start_work 의 다른 칸을 보는 시험에 닿지 않게).
 */
const updates = {
  view: async () => ({ off: true, checkedAt: null, package: null, plugins: [], errors: [] }),
  screen: async () => ({
    off: false,
    checkedAt: '2026-12-16T00:00:00.000Z',
    package: { current: '1.0.0', latest: '1.1.0' },
    plugins: [{ id: 'rawdev.tree', current: '1.0.0', latest: '1.2.0', page: 'https://registry.test/plugins/rawdev.tree' }],
    removed: [{ id: 'acme.tool', version: '1.0.0', reason: '시험의 내림', place: 'C:/aic-local-only/index.json', kind: 'index' }],
    errors: ['시험의 실패 까닭'],
    site: SITE_NEWS,
  }),
} as unknown as UpdateNotice;

/** 등록 사이트의 알림의 가짜. 늘 위의 알림 하나를 주고, [계속 쓰기] 는 받은 것을 그대로 돌려준다. */
const advisories = {
  registry: 'https://registry.test',
  fetchedAt: null,
  onChange: () => {},
  reload: () => false,
  list: () => [ADVISORY],
  forPlugin: () => null,
  keep: () => ({ ...ADVISORY, question: false, pending: null, askSerial: null }),
} as unknown as PluginAdvisories;

async function mcp(key: string, at = server.url): Promise<Client> {
  const c = new Client({ name: 'local-only-ai', version: '1.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${at}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return c;
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-local-only-data-'));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-local-only-out-')));
  storage = await openStorage(`sqlite:${path.join(dataDir, 'aic.sqlite')}`);
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  humanKey = await auth.issue(HUMAN_ID);
  aiKey = await auth.issue(AI_ID);
  engine = new Engine(storage, runner, plugins);
  // 결과물을 작업 폴더에 쓰는 크기의 기준을 낮춘다. 그냥 저장한 svg 도 작업 폴더에 가서 full_path 가 생긴다
  engine.fileLimits = { ...engine.fileLimits, largeBytes: 64 };
  engine.workFolders = new WorkFolders(engine, { data: dataDir, computer: COMPUTER, settleMs: 150, settleMaxMs: 1200 });
  server = await startCoreServer({
    engine,
    auth,
    plugins,
    port: 0,
    lan: true,
    watchCommand: WATCH,
    pluginManager: manager,
    advisories,
    updates,
    version: '1.24.0',
    openFolder: (folder) => (opened.push(folder), true),
    pickFolder: async () => outside,
  });
  const human = await api('/api/participants', { kind: 'human', name: 'Pia' });
  assert.equal(human.status, 200, JSON.stringify(human.body));
  remoteHumanKey = human.body.key;
  remoteHumanId = human.body.participant.id;
  const ai = await api('/api/participants', { kind: 'ai', name: 'Helper' });
  remoteAiKey = ai.body.key;
  remoteAiId = ai.body.participant.id;
  localAi = await mcp(aiKey);
  remoteAi = await mcp(remoteAiKey);
});

after(async () => {
  await localAi.close();
  await remoteAi.close();
  await server.close();
  await storage.close();
  stopPngRenderer();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

/** 화면의 API. 몸이 JSON 이 아니면(내보낸 파일) body 는 null 이다. */
async function api(p: string, body?: unknown, key = humanKey, at = server.url, method?: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${at}${p}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 내보낸 SQLite 파일 같은 것이다
  }
  return { status: res.status, body: parsed };
}

/** MCP 도구를 부르고 첫 글을 JSON 으로 읽는다. JSON 이 아니면 { text } 다. 글 전체도 함께 준다. */
async function call(c: Client, tool: string, args: Record<string, unknown>): Promise<Record<string, any> & { _text: string }> {
  const r = (await c.callTool({ name: tool, arguments: args })) as { content: Array<{ type: string; text?: string }> };
  const text = r.content.map((x) => x.text ?? '').join('\n');
  const first = r.content.find((x) => x.type === 'text')?.text ?? '';
  try {
    return { ...(JSON.parse(first) as Record<string, unknown>), _text: text };
  } catch {
    return { text: first, _text: text };
  }
}

async function work(title: string, key = humanKey): Promise<string> {
  const made = await api('/api/documents', { title, plugin: fileFixture.manifest.id }, key);
  assert.ok(made.body?.documentId, JSON.stringify(made.body));
  const doc = made.body.documentId as string;
  // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번). 이 시험의 원격 사람과 AI 를 모두 켠다
  for (const id of [remoteHumanId, remoteAiId]) assert.equal((await api(`/api/documents/${doc}/participants`, { participant: id, allowed: true })).body?.ok, true);
  return doc;
}
const latestOf = async (doc: string, key = humanKey) => (await api(`/api/documents/${doc}/waiting`, undefined, key)).body.latest as string;
const isLocalOnly = (r: { status: number; body: any }) => r.status === 403 && r.body?.reason === 'local_only';
/** 글에 그 경로가 있는가. JSON 글이면 역슬래시가 두 겹이므로 그 모양도 본다. */
const mentions = (text: string, p: string) => text.includes(p) || text.includes(JSON.stringify(p).slice(1, -1));

test('이 컴퓨터의 참여자: 기본 참여자(human-1, ai-1)이고 이 컴퓨터에서 연결한 것만이다. 원격 참여자와 다른 주소, 주소를 모르는 연결은 원격이다', () => {
  assert.equal(onThisComputer(HUMAN_ID, '127.0.0.1'), true);
  assert.equal(onThisComputer(AI_ID, '::1'), true);
  assert.equal(onThisComputer(AI_ID, '::ffff:127.0.0.1'), true);
  assert.equal(onThisComputer(HUMAN_ID, '192.168.0.5'), false, '내부망 연결로 다른 컴퓨터에서 연 사람의 화면');
  assert.equal(onThisComputer(HUMAN_ID, '::ffff:192.168.0.5'), false);
  assert.equal(onThisComputer('remote-1', '127.0.0.1'), false, '원격 참여자의 키는 이 컴퓨터에서 연결해도 원격이다');
  assert.equal(onThisComputer(HUMAN_ID, undefined), false, '주소를 모르면 원격이다');
});

test('AI 대화의 번갈아 쓰기: 원격 사람은 줄인 상태를 읽고 멈추기만 할 수 있다. 시작, 안 하기, 빼기는 이 컴퓨터의 사람만 한다', async () => {
  const doc = await work('원격의 멈추기');
  assert.deepEqual((await api(`/api/documents/${doc}/turns`, undefined, remoteHumanKey)).body, { ok: true, turns: null, limited: true });
  const stop = await api(`/api/documents/${doc}/turns`, { action: 'stop', id: 'turn-1' }, remoteHumanKey);
  assert.equal(isLocalOnly(stop), false);
  // 토론이 없으므로 그 까닭으로 거절된다
  assert.equal(stop.body.reason, 'turn_changed', JSON.stringify(stop.body));
});

test('HTTP: 이 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 주소는 원격 사람의 키에 403 local_only 이고, 이 컴퓨터의 사람에게는 그 거절이 없다', async () => {
  const doc = await work('막는 주소');
  const main = (await api('/api/storages')).body.storages[0].name as string;
  const project = path.join(outside, 'proj-table');
  fs.mkdirSync(project, { recursive: true });
  const routes: Array<[string, string, unknown?]> = [

    ...['start', 'decline', 'drop', 'back'].map((action): [string, string, unknown] => ['POST', `/api/documents/${doc}/turns`, { action, id: 'turn-1', seen: '', member: '검토' }]),
    ['GET', '/api/participants'],
    ['POST', '/api/plugins/install', { id: 'other.window' }],
    ['POST', '/api/plugins/sync', { state: 'state-1' }],
    ['POST', '/api/plugins/remove', { id: 'other.window' }],
    ['POST', '/api/plugins/advisories/keep', { id: 'other.window', serial: 1 }],
    ['GET', '/api/folders'],
    ['GET', `/api/storages/${main}/export`],
    ['POST', `/api/storages/${main}/import?check=1`, {}],
    ['POST', '/api/storages', { kind: 'sqlite', folder: project }],
    ['POST', '/api/storages/test', { name: main }],
    ['POST', '/api/storages/databases', {}],
    ['POST', `/api/storages/${main}/open-folder`, {}],
    ['POST', `/api/storages/${main}/dsn`, { dsn: 'postgres://x' }],
    ['POST', `/api/storages/${main}/login`, {}],
    ['POST', `/api/storages/${main}/reopen`, {}],
    ['POST', `/api/storages/${main}/remove`, {}],
    ['GET', '/api/start-guide'],
    ['POST', '/api/codex-server', {}],
    ['POST', '/api/stop', {}],
    ['GET', '/api/usage-stats'],
    ['GET', '/api/process'],
    ['GET', '/api/network'],
    ['GET', '/api/phone'],
    ['POST', '/api/phone', { on: false }],
    ['GET', `/api/documents/${doc}/folder`],
    ['POST', `/api/documents/${doc}/folder`, { path: project }],
    ['POST', `/api/documents/${doc}/folder/resolve`, { kind: 'file', id: 'file-1', action: 'accept' }],
    ['POST', `/api/documents/${doc}/folder/export-files`, {}],
    ['POST', `/api/documents/${doc}/folder/open`, {}],
    ['POST', `/api/documents/${doc}/folder/save`, { output: 'out1' }],
    ['POST', `/api/documents/${doc}/folder/pick`, {}],
    ['POST', `/api/documents/${doc}/folder/default`, {}],
    ['GET', `/api/documents/${doc}/relay?instance=p1&name=viewer`],
    ['POST', `/api/documents/${doc}/relay`, { action: 'approve', instance: 'p1', name: 'viewer', digest: 'x' }],
  ];
  for (const [method, p, body] of routes) {
    const remote = await api(p, body, remoteHumanKey, server.url, method);
    assert.ok(isLocalOnly(remote), `${method} ${p}: ${remote.status} ${JSON.stringify(remote.body)}`);
    assert.equal(remote.body.summary, LOCAL_ONLY_TEXT);
    const local = await api(p, body, humanKey, server.url, method);
    assert.ok(!isLocalOnly(local) && local.status !== 401, `${method} ${p} 는 이 컴퓨터의 사람에게 거절되지 않는다: ${local.status} ${JSON.stringify(local.body)}`);
  }
  // 참여자 더하기도 원격에게는 local_only 다(이 컴퓨터의 사람이 더하는 것은 before 에서 했다)
  assert.ok(isLocalOnly(await api('/api/participants', { kind: 'human', name: 'X' }, remoteHumanKey)));
  // 원격 AI 의 키도 같다
  assert.ok(isLocalOnly(await api('/api/process', undefined, remoteAiKey)));
  assert.ok(isLocalOnly(await api(`/api/documents/${doc}/folder`, undefined, remoteAiKey)));
  // 실제로 막았다: 원격의 요청으로 열린 폴더와 정한 폴더가 없다
  assert.equal((await api(`/api/documents/${doc}/folder`)).body.folder, project, '정한 폴더는 이 컴퓨터의 사람이 정한 그것이다');
});

test('HTTP: GET /api/updates 는 원격 사람의 화면에 사이트의 소식과 글만 주고 새 버전과 내림은 주지 않는다. AI 키는 어디서든 403 이다(rawdev 2026-12-16)', async () => {
  const local = await api('/api/updates');
  assert.equal(local.status, 200);
  assert.deepEqual(local.body.package, { current: '1.0.0', latest: '1.1.0' }, '이 컴퓨터의 사람은 새 버전을 받는다');
  assert.deepEqual(local.body.plugins.map((p: { id: string }) => p.id), ['rawdev.tree']);
  assert.equal(local.body.removed.length, 1);
  assert.deepEqual(local.body.site, SITE_NEWS);
  assert.equal('errors' in local.body, false, '실패 까닭은 화면에 주지 않는다');

  const remote = await api('/api/updates', undefined, remoteHumanKey);
  assert.equal(remote.status, 200, JSON.stringify(remote.body));
  assert.deepEqual(remote.body, { ok: true, off: false, checkedAt: '2026-12-16T00:00:00.000Z', package: null, plugins: [], site: SITE_NEWS }, '원격 화면에는 사이트 소식만 싣는다');
  for (const bad of ['rawdev.tree', 'acme.tool', 'aic-local-only', '시험의 실패 까닭']) assert.ok(!JSON.stringify(remote.body).includes(bad), `원격 화면에 ${bad} 가 없다`);
  for (const key of [aiKey, remoteAiKey]) {
    const ai = await api('/api/updates', undefined, key);
    assert.equal(ai.status, 403, `AI 키는 읽지 못한다: ${JSON.stringify(ai.body)}`);
  }
  if (own192) {
    // 내부망 주소로 붙은 human-1 도 원격이다
    const lan = await api('/api/updates', undefined, humanKey, `http://${own192}:${server.port}`);
    assert.deepEqual([lan.status, lan.body.package, lan.body.plugins], [200, null, []]);
  }
});

test('MCP: 원격 AI 의 add_file, set_work_folder, save_output 의 폴더 쓰기(to_folder, output)는 local_only 다. 그냥 save_output 은 되고 full_path 가 없다. 이 컴퓨터의 AI 는 모두 된다', async () => {
  const doc = await work('MCP 의 막는 도구');
  const pic = path.join(outside, 'pic.png');
  fs.writeFileSync(pic, encodePng(4, 4, { color: [200, 40, 40, 255] }));
  const folder = path.join(outside, 'proj-mcp');
  fs.mkdirSync(folder, { recursive: true });
  for (const [tool, args] of [
    ['add_file', { document: doc, path: pic }],
    ['set_work_folder', { document: doc, path: folder }],
    // 화면과 연결된 파일 맞추기(draft_file_sync.md 2절 3번)도 이 컴퓨터의 파일이다
    ['sync_file', { document: doc, path: 'notes.md' }],
    ['save_output', { document: doc, format: 'svg', to_folder: true }],
    ['save_output', { document: doc, output: 'out1' }],
  ] as Array<[string, Record<string, unknown>]>) {
    const r = await call(remoteAi, tool, args);
    assert.deepEqual([r.ok, r.error, r.reason, r.summary], [false, 'PERMISSION_DENIED', 'local_only', LOCAL_ONLY_TEXT], `${tool} ${JSON.stringify(args)}`);
  }
  // 휴대폰 앱의 요청(phone-link.md)도 이 컴퓨터의 대화만 받는다
  assert.equal((await call(remoteAi, 'phone_request', { action: 'register' })).reason, 'phone_remote');
  assert.equal((await call(remoteAi, 'phone_request', { action: 'read' })).reason, 'phone_not_registered');
  // 막은 요청은 아무것도 하지 않았다
  assert.equal((await api(`/api/documents/${doc}/folder`)).body.folder, null);
  assert.equal((await api(`/api/documents/${doc}/files`)).body.files.length, 0);
  // 이 컴퓨터의 AI 는 된다
  const added = await call(localAi, 'add_file', { document: doc, path: pic });
  assert.equal(added.ok, true, added._text);
  const set = await call(localAi, 'set_work_folder', { document: doc, path: folder });
  assert.equal(set.ok, true, set._text);
  const copied = await call(localAi, 'save_output', { document: doc, format: 'svg', to_folder: true });
  assert.equal(copied.ok, true, copied._text);
  assert.ok(String(copied.full_path).startsWith(folder), copied._text);
  // 원격 AI 의 그냥 저장은 된다. 큰 결과물이라 작업 폴더에 썼지만 이 컴퓨터의 경로는 싣지 않고, 결과물 탭에서 받으라고 한다
  const saved = await call(remoteAi, 'save_output', { document: doc, format: 'svg' });
  assert.equal(saved.ok, true, saved._text);
  assert.ok(saved.path, '작업 폴더 안의 상대 경로는 있다');
  assert.equal(saved.full_path, undefined);
  assert.ok(saved.summary.endsWith(AI_SAVED_LINE), saved.summary);
  assert.equal(mentions(saved._text, outside), false, '이 컴퓨터의 경로가 답 어디에도 없다');
  assert.equal(mentions(saved._text, dataDir), false);
  // 같은 저장을 이 컴퓨터의 AI 가 하면 full_path 가 있다
  const mine = await call(localAi, 'save_output', { document: doc, format: 'svg' });
  assert.ok(String(mine.full_path).startsWith(folder), mine._text);
  assert.ok(mine.summary.endsWith(AI_SAVED_FOLDER_LINE), mine.summary);
});

test('MCP: 원격 AI 에게는 작업 폴더와 화면의 폴더, 작업 폴더를 바꾼 알림, watch 명령과 코어의 기록 파일을 싣지 않는다. 이 컴퓨터의 AI 에게는 그대로다', async () => {
  const doc = await work('원격 AI 의 읽기');
  const folder = path.join(outside, 'proj-read');
  fs.mkdirSync(folder, { recursive: true });
  const set = await api(`/api/documents/${doc}/folder`, { path: folder });
  assert.equal(set.body.ok, true, JSON.stringify(set.body));
  // describe_document
  const remoteDesc = await call(remoteAi, 'describe_document', { document: doc });
  assert.equal(remoteDesc.work_folder, undefined);
  assert.equal(remoteDesc.instances.some((i: Record<string, unknown>) => 'screen_folder' in i), false);
  assert.equal(mentions(remoteDesc._text, folder), false);
  const localDesc = await call(localAi, 'describe_document', { document: doc });
  assert.equal(localDesc.work_folder.path, folder);
  assert.ok(String(localDesc.instances[0].screen_folder.full_path).startsWith(folder));
  // read_changes 의 작업 폴더 알림(글로 답한다)
  const remoteChanges = await call(remoteAi, 'read_changes', { document: doc });
  assert.equal(mentions(remoteChanges._text, folder), false, remoteChanges._text);
  assert.equal(remoteChanges._text.includes('set the work folder'), false, remoteChanges._text);
  const localChanges = await call(localAi, 'read_changes', { document: doc });
  assert.ok(localChanges._text.includes(`set the work folder of this work on this computer: ${folder}`), localChanges._text);
  // 원격 사람의 화면이 읽는 변경에도 없다
  const screenChanges = await api(`/api/documents/${doc}/changes`, undefined, remoteHumanKey);
  assert.equal(screenChanges.status, 200);
  assert.equal(screenChanges.body.work_folder, undefined);
  assert.equal(mentions(JSON.stringify(screenChanges.body), folder), false);
  // start_work: 원격 AI 에게는 화면을 열지 않고 watch 명령과 기록 파일이 없다
  const remoteStart = await call(remoteAi, 'start_work', { client: 'claude-code' });
  assert.deepEqual([remoteStart.ok, remoteStart.screen, remoteStart.wake.how, remoteStart.wake.command, remoteStart.core_log], [true, 'not_opened', 'none', undefined, undefined]);
  assert.equal(remoteStart._text.includes('aic-local-only'), false);
  assert.equal(remoteStart.updates, undefined);
  const localStart = await call(localAi, 'start_work', { client: 'claude-code' });
  assert.equal(localStart.wake.command, WATCH);
  // MCP 의 지침(instructions)에도 원격 AI 에게는 watch 명령이 없다
  assert.equal((remoteAi.getInstructions() ?? '').includes('aic-local-only'), false);
  assert.ok((localAi.getInstructions() ?? '').includes(WATCH));
});

test('작업 폴더가 없다는 거절: 원격 AI 에게는 이 컴퓨터의 폴더 경로를 빼고 보낸다. 이 컴퓨터의 AI 에게는 그대로다', async () => {
  const doc = await work('없어진 폴더');
  const folder = path.join(outside, 'proj-gone');
  fs.mkdirSync(folder, { recursive: true });
  assert.equal((await api(`/api/documents/${doc}/folder`, { path: folder })).body.ok, true);
  fs.rmSync(folder, { recursive: true, force: true });
  const remote = await call(remoteAi, 'save_output', { document: doc, format: 'svg' });
  assert.deepEqual([remote.ok, remote.reason], [false, 'folder_missing'], remote._text);
  assert.equal(remote.summary, REMOTE_FOLDER_MISSING_TEXT);
  assert.equal(mentions(remote._text, folder), false, remote._text);
  assert.equal(remote.details, undefined);
  const local = await call(localAi, 'save_output', { document: doc, format: 'svg' });
  assert.deepEqual([local.ok, local.reason], [false, 'folder_missing'], local._text);
  assert.ok(mentions(local._text, folder), '이 컴퓨터의 AI 에게는 폴더 경로를 그대로 알린다');
  assert.equal(local.details.folder, folder);
  // 화면의 저장(POST .../outputs)도 같다
  const base = await latestOf(doc);
  const screen = await api(`/api/documents/${doc}/outputs`, { format: 'svg', base }, remoteHumanKey);
  assert.deepEqual([screen.body.ok, screen.body.reason], [false, 'folder_missing'], JSON.stringify(screen.body));
  assert.equal(mentions(JSON.stringify(screen.body), folder), false);
});

test('원격에게 두는 것: 처음 화면과 저장소 목록(폴더 없이), 플러그인 목록과 찾기, 새 작업, 조작, 메모, 고르기, 화면의 저장이 된다. 처음 화면은 local 과 끈 기능을 알린다', async () => {
  // 처음 화면
  const home = await api('/api/home', undefined, remoteHumanKey);
  assert.equal(home.status, 200);
  assert.equal(home.body.local, false);
  assert.deepEqual([home.body.features.workFolder, home.body.features.openFolder, home.body.features.pickFolder, home.body.features.stop], [false, false, false, false]);
  assert.equal(home.body.storages.some((s: Record<string, unknown>) => 'folder' in s), false);
  assert.equal(mentions(JSON.stringify(home.body), dataDir), false);
  assert.equal(home.body.version, '1.24.0', '코어의 버전은 원격 화면에도 싣는다(전체 설정의 버전 줄, rawdev 2026-12-16)');
  const mine = await api('/api/home');
  assert.equal(mine.body.local, true);
  assert.deepEqual([mine.body.features.workFolder, mine.body.features.openFolder, mine.body.features.pickFolder], [true, true, true]);
  // 이 컴퓨터의 사람에게는 저장소의 폴더 칸이 있다(이 시험의 코어는 저장소 목록을 쓰지 않아 값은 null 이다)
  assert.ok('folder' in mine.body.storages[0]);
  // 누구인지
  const who = await api('/api/whoami', undefined, remoteHumanKey);
  assert.deepEqual([who.body.id, who.body.local], [remoteHumanId, false]);
  assert.equal((await api('/api/whoami')).body.local, true);
  // 저장소 목록과 그 작업
  const storages = await api('/api/storages', undefined, remoteHumanKey);
  assert.equal(storages.status, 200);
  assert.equal(storages.body.canAdd, false);
  assert.equal(storages.body.storages.some((s: Record<string, unknown>) => 'folder' in s || 'login' in s), false);
  const main = storages.body.storages[0].name as string;
  assert.equal((await api(`/api/storages/${main}/documents`, undefined, remoteHumanKey)).body.ok, true);
  // 플러그인 창: 읽기와 찾기는 되고, 설치할 수 없다고 알린다
  const overview = await api('/api/plugins', undefined, remoteHumanKey);
  assert.deepEqual([overview.status, overview.body.canInstall], [200, false]);
  assert.equal((await api('/api/plugins')).body.canInstall, true);
  assert.equal((await api('/api/plugins/search?q=tree', undefined, remoteHumanKey)).status, 200);
  // 새 작업: 원격 사람이 시작하고 골라 만든다
  const opened = await api('/api/starts', { title: '원격의 새 작업' }, remoteHumanKey);
  assert.equal(opened.body.ok, true, JSON.stringify(opened.body));
  const chosen = await api(`/api/starts/${opened.body.start.id}/choose`, { plugin: fileFixture.manifest.id, title: '원격의 새 작업' }, remoteHumanKey);
  assert.equal(chosen.body.ok, true, JSON.stringify(chosen.body));
  const doc = chosen.body.start.document as string;
  assert.ok(doc);
  // 조작과 메모
  const made = await api(`/api/documents/${doc}/operations`, { requestId: rid(), base: await latestOf(doc, remoteHumanKey), steps: [{ op: 'note.add', input: { text: '원격의 쪽지' } }, { op: 'core.memo.add', input: { text: '원격의 메모' } }] }, remoteHumanKey);
  assert.equal(made.body.ok, true, JSON.stringify(made.body));
  const memos = await api(`/api/documents/${doc}/memos`, undefined, remoteHumanKey);
  assert.ok(JSON.stringify(memos.body).includes('원격의 메모'));
  const concept = await api(`/api/documents/${doc}/concept`, undefined, remoteHumanKey);
  assert.equal(concept.body.ok, true);
  // 고르기만 한 것(032 30절 11번). 지우기(null)로 본다
  const base = await latestOf(doc, remoteHumanKey);
  const pick = await api(`/api/documents/${doc}/picks`, { pick: null }, remoteHumanKey);
  assert.equal(pick.body?.ok, true, JSON.stringify(pick.body));
  // 화면의 저장(플러그인 화면의 일). 이 작업에는 폴더가 없어 기본 폴더에 쓰지만 답에 이 컴퓨터의 경로는 없다
  const saved = await api(`/api/documents/${doc}/outputs`, { format: 'svg', base }, remoteHumanKey);
  assert.equal(saved.body.ok, true, JSON.stringify(saved.body));
  assert.equal(mentions(JSON.stringify(saved.body), dataDir), false);
  // 원격 AI 의 읽기와 쓰기
  const listed = await call(remoteAi, 'list_documents', {});
  assert.ok(Array.isArray(listed.documents));
  // 원격 사람이 만든 작업에는 그 사람만 들어온다. 원격 AI 는 이 컴퓨터의 사람이 켠 뒤에 들어온다(cursor.md 13절 10번)
  assert.ok(!listed.documents.some((d: { id: string }) => d.id === doc), JSON.stringify(listed.documents));
  assert.match((await call(remoteAi, 'read_concept', { document: doc }))._text, /cannot enter work/);
  assert.equal((await api(`/api/documents/${doc}/participants`, { participant: remoteAiId, allowed: true })).body.ok, true);
  const read = await call(remoteAi, 'read_concept', { document: doc });
  assert.ok(read._text.includes('원격의 쪽지'), read._text);
  const ai = await call(remoteAi, 'apply_operation', { document: doc, request_id: rid(), base_revision: read.base ?? (await latestOf(doc)), steps: [{ op: 'core.memo.add', input: { text: '원격 AI 의 메모' } }] });
  assert.equal(ai.ok, true, ai._text);
});

test('등록 사이트의 알림: 원격 화면에는 묻는 것(question, pending, askSerial)을 빼고 상태와 까닭만 싣는다. [계속 쓰기] 는 이 컴퓨터의 사람만 한다', async () => {
  const id = fileFixture.manifest.id;
  const asked = (list: Array<Record<string, any>>) => list.map((a) => [a.id, a.question, a.pending, a.askSerial, a.advisory.reason]);
  // 알림 창의 목록
  const remote = await api('/api/plugins/advisories', undefined, remoteHumanKey);
  assert.equal(remote.status, 200, JSON.stringify(remote.body));
  assert.deepEqual(asked(remote.body.advisories), [[id, false, null, null, '시험의 회수 알림']]);
  const local = await api('/api/plugins/advisories');
  assert.deepEqual(asked(local.body.advisories), [[id, true, ADVISORY.pending, 3, '시험의 회수 알림']]);
  // 플러그인 창의 목록도 같다
  assert.deepEqual(asked((await api('/api/plugins', undefined, remoteHumanKey)).body.advisories), [[id, false, null, null, '시험의 회수 알림']]);
  assert.deepEqual(asked((await api('/api/plugins')).body.advisories), [[id, true, ADVISORY.pending, 3, '시험의 회수 알림']]);
  // [계속 쓰기]
  assert.ok(isLocalOnly(await api('/api/plugins/advisories/keep', { id, serial: 3 }, remoteHumanKey)));
  const kept = await api('/api/plugins/advisories/keep', { id, serial: 3 });
  assert.deepEqual([kept.status, kept.body.ok], [200, true], JSON.stringify(kept.body));
});

test('작업 폴더가 꼭 있어야 하는 작업: 원격에게 가는 시작의 결과, list_documents, add_instance 에는 코어가 둔 이 컴퓨터의 폴더가 없다. 이 컴퓨터의 참여자에게는 있다', async () => {
  const pkg = folderFixture.manifest.id;
  // 원격 AI 가 열고 원격 사람이 골라 만든다. 코어는 이 컴퓨터에 기본 폴더를 두지만 원격에게는 싣지 않는다
  const opened = await call(remoteAi, 'create_document', { title: '원격의 폴더 작업', plugin: pkg });
  assert.ok(opened.start, opened._text);
  const current = await api('/api/starts/current', undefined, remoteHumanKey);
  assert.equal(current.body.start.id, opened.start);
  const chosen = await api(`/api/starts/${opened.start}/choose`, { title: '원격의 폴더 작업' }, remoteHumanKey);
  assert.deepEqual([chosen.body.ok, chosen.body.start?.status], [true, 'created'], JSON.stringify(chosen.body));
  assert.equal('workFolder' in chosen.body.start, false, JSON.stringify(chosen.body.start));
  const doc = chosen.body.start.document as string;
  const placed = (await api(`/api/documents/${doc}/folder`)).body.folder as string;
  assert.ok(placed, '코어가 이 컴퓨터에 기본 폴더를 두었다');
  const watched = await api('/api/watch-waiting', undefined, remoteAiKey);
  assert.equal(watched.body.start.document, doc);
  assert.equal('workFolder' in watched.body.start, false);
  const listed = await call(remoteAi, 'list_documents', {});
  assert.equal(listed.start.document, doc);
  assert.equal(listed.start.work_folder, undefined);
  assert.equal(mentions(listed._text, placed), false, listed._text);
  // 이 컴퓨터의 AI 가 연 시작은 고른 결과와 list_documents 에 폴더가 있다
  const mine = await call(localAi, 'create_document', { title: '이 컴퓨터의 폴더 작업', plugin: pkg });
  const mineChosen = await api(`/api/starts/${mine.start}/choose`, { title: '이 컴퓨터의 폴더 작업' });
  assert.ok(mineChosen.body.start.workFolder, JSON.stringify(mineChosen.body));
  assert.deepEqual((await call(localAi, 'list_documents', {})).start.work_folder, { path: mineChosen.body.start.workFolder, required: true });
  // 폴더가 꼭 있어야 하는 화면을 더하면 이 컴퓨터의 AI 에게만 폴더를 알린다
  const plain = await work('화면 더하기');
  const added = await call(remoteAi, 'add_instance', { document: plain, request_id: rid(), base_revision: await latestOf(plain), package: pkg });
  assert.equal(added.ok, true, added._text);
  assert.equal(added.work_folder, undefined);
  assert.equal(mentions(added._text, dataDir), false, added._text);
  const other = await work('화면 더하기 2');
  const addedHere = await call(localAi, 'add_instance', { document: other, request_id: rid(), base_revision: await latestOf(other), package: pkg });
  assert.equal(addedHere.ok, true, addedHere._text);
  assert.equal(addedHere.work_folder?.required, true, addedHere._text);
  assert.ok(addedHere.work_folder.path);
});

test('내부망 연결: 이 컴퓨터의 다른 주소로 붙은 human-1 과 ai-1 도 원격이다', { skip: own192 ? false : 'no 192.168 address on this computer' }, async () => {
  const at = `http://${own192}:${server.port}`;
  const home = await api('/api/home', undefined, humanKey, at);
  assert.deepEqual([home.status, home.body.local, home.body.features.workFolder], [200, false, false]);
  assert.ok(isLocalOnly(await api('/api/process', undefined, humanKey, at)));
  assert.ok(isLocalOnly(await api('/api/participants', undefined, humanKey, at)));
  const doc = await work('내부망');
  assert.ok(isLocalOnly(await api(`/api/documents/${doc}/folder`, undefined, humanKey, at)));
  // 같은 키로 이 컴퓨터에서 붙으면 된다
  assert.equal((await api('/api/process')).status, 200);
  const lanAi = await mcp(aiKey, at);
  try {
    const r = await call(lanAi, 'set_work_folder', { document: doc, path: outside });
    assert.equal(r.reason, 'local_only', r._text);
    assert.equal((lanAi.getInstructions() ?? '').includes('aic-local-only'), false);
  } finally {
    await lanAi.close();
  }
});

// ---- 화면(host.js) ----
const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function slice(from: string, to: string): string {
  const a = host.indexOf(from);
  const b = host.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `host.js 에서 ${from} 을 찾지 못했다`);
  return host.slice(a, b);
}
interface FakeNode {
  tag: string;
  props: Record<string, any>;
  children: Array<FakeNode | string>;
}
const fakeH = (tag: string, props: Record<string, unknown> | null, ...children: unknown[]): FakeNode => ({
  tag,
  props: props ?? {},
  children: (children.flat(Infinity) as unknown[]).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (typeof c === 'object' ? (c as FakeNode) : String(c))),
});
const fakeButton = (label: unknown, onClick: () => void, cls = 'btn', extra: Record<string, unknown> = {}) => fakeH('button', { type: 'button', class: cls, on: { click: onClick }, ...extra }, label);
function walk(n: unknown, out: FakeNode[] = []): FakeNode[] {
  if (Array.isArray(n)) n.forEach((x) => walk(x, out));
  else if (n && typeof n === 'object') {
    out.push(n as FakeNode);
    (n as FakeNode).children.forEach((x) => walk(x, out));
  }
  return out;
}
const textOf = (n: unknown): string => walk(n).map((x) => x.children.filter((c) => typeof c === 'string').join('')).join('\n');
const buttons = (n: unknown) => walk(n).filter((x) => x.tag === 'button').map((x) => x.children.filter((c) => typeof c === 'string').join(''));
const LOCAL_SCREEN = slice('function localScreen() {', '\nlet homeDataKey = null;');

test('화면: 코어가 local_only 로 거절하면 고른 언어의 까닭을 보인다', async () => {
  for (const [language, expected] of [
    ['ko', '코어를 켠 컴퓨터의 사람과 AI 만 할 수 있습니다. 그 컴퓨터의 경로, 폴더, 저장소, 설치한 코드에 닿는 일이기 때문입니다'],
    ['en', 'Only the people and AI on the computer that runs the core can do this, because it touches the paths, folders, storages or installed code of that computer'],
  ] as const) {
    const base = language === 'ko' ? koreanHost() : (({ t, tIn, fillText }) => ({ t, tIn, fillText }))(hostLang('en'));
    const env = vm.createContext({
      // api 의 다른 작업을 기다리는 표시(host-busy-note.test.ts 에서 본다)
      busyStart: () => null,
      busyEnd: () => undefined,
      ...base,
      key: 'k',
      STORAGE_REFUSALS: () => ({}),
      TRANSFER_REFUSALS: () => ({}),
      fetch: async () => new Response(JSON.stringify({ ok: false, error: 'PERMISSION_DENIED', reason: 'local_only', summary: LOCAL_ONLY_TEXT }), { status: 403 }),
    });
    vm.runInContext(`${slice('async function api(path, init = {}) {', '\nfunction post(msg)')}\n${slice('function refusalText(res) {', '\n/** 저장소의 알림(StorageView')}`, env);
    await assert.rejects(vm.runInContext("api('/api/process')", env) as Promise<unknown>, (e: Error) => e.message === expected);
  }
});

test('화면: 원격 화면이면 위쪽 줄의 AI 연결, 휴대폰에서 접속하기, 사용 통계 버튼을 숨기고 묻지 않는다. 위쪽 알림 줄은 원격 화면도 읽는다. 이 컴퓨터의 화면이나 아직 모르면 그대로다', () => {
  const drawn: string[] = [];
  const env = vm.createContext({
    homeData: null as unknown,
    guideOpenEl: { hidden: false },
    guidePanel: { hidden: false },
    closeGuide: () => {
      (env as unknown as { guidePanel: { hidden: boolean } }).guidePanel.hidden = true;
    },
    phoneBtn: { hidden: true },
    phoneDialog: { hidden: false },
    closePhone: () => {
      (env as unknown as { phoneDialog: { hidden: boolean } }).phoneDialog.hidden = true;
    },
    statsState: { on: false },
    updateState: { package: null, plugins: [], site: { home: 'https://registry.test/' } },
    renderStatsButton: () => drawn.push(`stats:${(env as unknown as { statsState: unknown }).statsState === null ? 'none' : 'shown'}`),
    renderStatsPrompt: () => {},
    renderUpdates: () => drawn.push('updates'),
  });
  vm.runInContext(LOCAL_SCREEN, env);
  const e = env as unknown as {
    homeData: unknown;
    guideOpenEl: { hidden: boolean };
    guidePanel: { hidden: boolean };
    phoneBtn: { hidden: boolean };
    phoneDialog: { hidden: boolean };
    statsState: unknown;
    updateState: unknown;
  };
  // 아직 처음 화면을 읽지 않았으면 이 컴퓨터의 화면으로 본다(옛 코어도 local 이 없다)
  assert.equal(vm.runInContext('localScreen()', env), true);
  e.homeData = { local: true };
  vm.runInContext('applyLocalScreen()', env);
  assert.deepEqual([e.guideOpenEl.hidden, e.guidePanel.hidden, e.phoneBtn.hidden, e.phoneDialog.hidden, drawn], [false, false, false, false, []]);
  e.homeData = { local: false };
  assert.equal(vm.runInContext('localScreen()', env), false);
  vm.runInContext('applyLocalScreen()', env);
  assert.deepEqual([e.guideOpenEl.hidden, e.guidePanel.hidden, e.phoneBtn.hidden, e.phoneDialog.hidden, e.statsState], [true, true, true, true, null]);
  assert.notEqual(e.updateState, null, '알림 줄의 소식은 지우지 않는다(코어가 원격 화면에는 사이트 소식만 준다)');
  assert.deepEqual(drawn, ['stats:none']);
  // AI 연결과 사용 통계의 읽기 함수는 원격 화면이면 코어에 묻지 않는다. 알림 줄은 묻는다
  for (const name of ['refreshGuide', 'refreshStats']) {
    const body = slice(`async function ${name}() {`, '\n}\n');
    assert.match(body, /^async function \w+\(\) \{\n  if \(!localScreen\(\)\) return;/, name);
  }
  assert.doesNotMatch(slice('async function refreshUpdates() {', '\n}\n'), /localScreen\(\)/, 'refreshUpdates');
});

test('화면: 원격 화면의 전체 설정에는 저장소와 참여자 칸이 없고 언어와 안내만 있다. 처음 화면의 저장 위치와 사본 저장, 가져오기도 없다', () => {
  const settingsBody = { children: [] as unknown[], replaceChildren(...c: unknown[]) { this.children = c; } };
  const env = vm.createContext({
    ...koreanHost(),
    h: fakeH,
    button: fakeButton,
    iconButton: (_icon: string, label: string, _on: () => void, extra: Record<string, unknown> = {}) => fakeH('button', extra, label),
    lineIcon: () => null,
    homeData: null as unknown,
    updateState: null,
    settings: { mode: null, row: {} },
    settingsBody,
    languageView: () => fakeH('section', { 'data-language': '' }, '언어'),
    cursorSettingView: () => fakeH('section', { 'data-cursor-setting': '' }, '커서'),
    participantsView: () => fakeH('section', { 'data-participants': '' }, '참여자'),
    storageList: [{ name: 'local', kind: 'sqlite', isDefault: true, open: true }],
    storageRowView: (s: { name: string }) => fakeH('div', { 'data-storage-row': s.name }, s.name),
    storageCanAdd: true,
    homeState: { copying: null },
    storageLabel: (s: { name: string }) => s.name,
    openStorageFolder: () => {},
    saveStorageCopy: () => {},
  });
  vm.runInContext(
    [LOCAL_SCREEN, slice('function renderSettings() {', '\n// ---- 처음 화면(032 35.2절'), slice('function storageFilePath(folder) {', '\n/** 저장소 하나를 파일 하나로 저장한다.')].join('\n'),
    env,
  );
  const e = env as unknown as { homeData: unknown };
  // 이 컴퓨터의 화면
  e.homeData = { local: true, features: { openFolder: true }, storages: [{ name: 'local', kind: 'sqlite', isDefault: true, open: true, folder: 'C:\\aic\\data' }] };
  vm.runInContext('renderSettings()', env);
  const local = settingsBody.children;
  assert.ok(walk(local).some((x) => x.props['data-participants'] !== undefined));
  assert.ok(walk(local).some((x) => x.props['data-cursor-setting'] !== undefined));
  assert.ok(walk(local).some((x) => x.props['data-storage-row'] === 'local'));
  assert.ok(walk(local).some((x) => x.props['data-add-folder'] !== undefined));
  const place = vm.runInContext('storagePlaceView()', env);
  assert.ok(buttons(place).includes('사본 저장'));
  assert.ok(textOf(place).includes('C:\\aic\\data'));
  // 원격 화면
  e.homeData = { local: false, features: {}, storages: [{ name: 'local', kind: 'sqlite', isDefault: true, open: true }] };
  vm.runInContext('renderSettings()', env);
  const remote = settingsBody.children;
  assert.ok(walk(remote).some((x) => x.props['data-language'] !== undefined), '언어는 바꿀 수 있다');
  assert.equal(walk(remote).some((x) => x.props['data-participants'] !== undefined || x.props['data-cursor-setting'] !== undefined || x.props['data-storage-row'] !== undefined || x.props['data-add-folder'] !== undefined), false);
  assert.ok(textOf(remote).includes('저장소, 참여자, 플러그인 설치는 코어를 켠 컴퓨터에서 다룹니다.'));
  assert.equal(vm.runInContext('storagePlaceView()', env), null);
  // 처음 화면의 가져오기 버튼과 끌어다 놓기
  assert.match(slice('function workListView() {', '\n/** 원래 작업의 보관 작업을'), /localScreen\(\)\n\s+\? iconButton\('import'/);
  assert.match(slice('function dropImport(file) {', '\n}\n'), /!localScreen\(\)\) return;/);
});

test('화면: 전체 설정의 제목 바로 아래에 코어의 버전 한 줄이 있다. 새 버전이 있으면 함께 적고, 소스로 켠 코어면 그렇다고 적는다. 원격 화면에도 있다(rawdev 2026-12-16)', () => {
  for (const language of ['ko', 'en'] as const) {
    const settingsBody = { children: [] as unknown[], replaceChildren(...c: unknown[]) { this.children = c; } };
    const base = language === 'ko' ? koreanHost() : { ...hostLang('en'), lang: 'en' };
    const env = vm.createContext({
      ...base,
      h: fakeH,
      button: fakeButton,
      iconButton: (_icon: string, label: string, _on: () => void, extra: Record<string, unknown> = {}) => fakeH('button', extra, label),
      lineIcon: () => null,
      homeData: null as unknown,
      updateState: null as unknown,
      settings: { mode: null, row: {} },
      settingsBody,
      languageView: () => fakeH('section', { 'data-language': '' }, '언어'),
      cursorSettingView: () => fakeH('section', { 'data-cursor-setting': '' }, '커서'),
      participantsView: () => null,
      storageList: [],
      storageRowView: () => null,
      storageCanAdd: false,
    });
    vm.runInContext([LOCAL_SCREEN, slice('function renderSettings() {', '\n// ---- 처음 화면(032 35.2절')].join('\n'), env);
    const e = env as unknown as { homeData: unknown; updateState: unknown };
    /** 그린 전체 설정의 첫 줄(버전 줄이면 그 글). */
    const first = () => {
      vm.runInContext('renderSettings()', env);
      const top = (settingsBody.children[0] as FakeNode).children[0] as FakeNode;
      return top.props['data-settings-version'] !== undefined ? textOf(top) : null;
    };
    const ko = language === 'ko';
    e.homeData = { local: true, version: '1.24.0' };
    assert.equal(first(), 'AIC 1.24.0', '설치 패키지의 버전');
    e.updateState = { package: { current: '1.24.0', latest: '1.25.0' }, plugins: [], site: null };
    assert.equal(first(), ko ? 'AIC 1.24.0, 새 버전 1.25.0 있음' : 'AIC 1.24.0, new version 1.25.0 available', '새 버전이 있으면 함께 적는다');
    e.updateState = { package: null, plugins: [], site: null };
    e.homeData = { local: true, version: null };
    assert.equal(first(), ko ? '소스에서 실행 중' : 'Running from source', '소스로 켠 코어');
    e.homeData = { local: false, version: '1.24.0' };
    assert.equal(first(), 'AIC 1.24.0', '원격 화면에도 있다');
    e.homeData = { local: true, legacy: true };
    assert.equal(first(), null, 'version 을 주지 않는 옛 코어면 줄이 없다');
  }
});

test('화면: 원격 화면의 플러그인 창은 목록과 찾기만 보이고 [설치] 와 상태 id 안내가 없다', () => {
  const pluginBody = { children: [] as unknown[], replaceChildren(...c: unknown[]) { this.children = c; } };
  const env = vm.createContext({
    ...koreanHost(),
    h: fakeH,
    button: fakeButton,
    pluginBody,
    pluginState: null,
    advisoryState: { busy: '' },
    advisoryRowView: () => null,
    answerAdvisory: () => {},
    openIntro: () => {},
    openManual: () => {},
    searchPlugins: () => {},
    confirmPlugin: () => {},
    askPlugin: () => {},
    kindIcon: () => null,
    advisoryStateText: () => '',
  });
  vm.runInContext(`${slice('const ORIGIN_TEXT = ()', '// ---- 플러그인 소개: 그리는 함수 끝 ----')}\n${slice('function planView(plan)', "document.getElementById('pluginsOpen')")}\nthis.render = (s) => { pluginState = s; renderPlugins(); return pluginBody.children; };`, env);
  const render = (env as unknown as { render: (s: unknown) => FakeNode[] }).render;
  const state = (canInstall: boolean) => ({
    overview: { registry: 'https://registry.test', stateId: 'state-1', unopenable: [], canInstall, plugins: [{ package: 'aic.tree', title: '나무', version: '1.0.0', origin: 'bundled', maker: { kind: 'official' } }] },
    results: { plugins: [{ package: 'other.window', title: '창', version: '1.0.0', owner: 'other', requires: { os: 'any' }, compatible: true, installed: null, runsHere: true }] },
    query: 'window',
    busy: '',
    error: '',
    pending: null,
    manual: null,
    intro: null,
  });
  const local = render(state(true));
  assert.ok(buttons(local).includes('설치'));
  assert.ok(textOf(local).includes('이 컴퓨터의 플러그인'));
  assert.ok(textOf(local).includes('aic plugin sync state-1'));
  const remote = render(state(false));
  assert.equal(buttons(remote).includes('설치'), false);
  assert.ok(textOf(remote).includes('코어를 켠 컴퓨터의 플러그인'));
  assert.ok(textOf(remote).includes('플러그인 설치, 업데이트, 지우기는 코어를 켠 컴퓨터에서 합니다.'));
  assert.equal(textOf(remote).includes('aic plugin'), false);
  assert.ok(buttons(remote).includes('소개') && buttons(remote).includes('찾기'), '소개와 찾기는 그대로다');
});
