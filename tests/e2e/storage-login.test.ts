// MySQL 과 SQL Server 저장소의 로그인과 데이터베이스 고르기(032 45.2절, 45.4절 1번). 서버 없이 가짜 열기와 가짜 목록 읽기로 화면 API 와 저장소
// 목록(storages.ts)을 본다: 로그인, 목록, 목록을 읽지 못할 때 직접 적기, 더하기, 로그인 바꾸기, 같은 곳, 앞 글자 my1 과 ms1, 그리고 비밀번호와
// 접속 주소가 응답, 보기, 오류 글, 기록, 목록 파일, AI 에게 보이는 것에 없는지. 실제 서버로 하는 것은 tests/storage/routing.test.ts 다.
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
import { ServerOpenError, loginDsn, loginKindOfDsn, targetOfDsn, type DatabaseList, type LoginKind, type ServerLogin } from '../../packages/core/src/store/server-db.ts';
import { runner, story } from '../conformance/helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-login-'));
const data = path.join(root, 'data');
fs.mkdirSync(data);
const plugins = new Map([[story.manifest.id, story]]);

// 비밀번호에는 주소에 넣으면 인코딩되는 글자를 넣는다
const PASSWORD = 'pw:Z9@한/q?#';
const OTHER = 'second-Pass-42';
const HOST = 'db.example.test';

const secrets = new MemorySecretStore();
const opened: string[] = [];
const listed: Array<{ kind: LoginKind } & ServerLogin> = [];
const logs: string[] = [];

/** 가짜 열기. 드라이버가 하듯 주소와 비밀번호를 오류 글에 담아 던진다. 그 글이 화면과 AI 에게 그대로 가지 않는지 본다. */
async function open(dsn: string): Promise<Storage> {
  opened.push(dsn);
  if (!loginKindOfDsn(dsn)) return openStorage(dsn);
  const t = targetOfDsn(dsn);
  if (t.host === 'down.example.test') throw new Error(`connect ECONNREFUSED for ${dsn}`);
  if (t.host === 'old.example.test') throw new ServerOpenError(`The server is MySQL 5.7.44 (asked with ${t.password})`, 'server_too_old');
  if (t.password !== PASSWORD && t.password !== OTHER) throw new ServerOpenError(`Access denied for user '${t.user}' (using password ${t.password}) at ${dsn}`, 'login_failed');
  return openStorage('sqlite::memory:');
}

/** 가짜 목록 읽기. contained 사용자는 데이터베이스를 정하지 않은 로그인이 거절된다(Azure SQL 의 포함된 사용자). */
async function listDatabases(kind: LoginKind, login: ServerLogin): Promise<DatabaseList> {
  listed.push({ kind, ...login });
  if (login.host === 'down.example.test') throw new ServerOpenError(`connect ECONNREFUSED (${login.password})`, 'connect_failed');
  if (login.user === 'contained') return { databases: [], listed: false, reason: 'login_rejected' };
  if (login.user === 'nolist') return { databases: [], listed: false, reason: 'not_permitted' };
  if (login.password !== PASSWORD) throw new ServerOpenError(`Access denied for user '${login.user}' (using password ${login.password})`, 'login_failed');
  return { databases: ['aic', 'other'], listed: true };
}

let catalog: StorageCatalog;
let server: CoreServer;
let humanKey: string;
let aiKey: string;
let engine: Engine;

before(async () => {
  catalog = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets, open, listDatabases, log: (l) => logs.push(l), probe: { env: {}, home: root, platform: process.platform, readFile: () => null } });
  const storage = catalog.routed;
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  aiKey = await auth.issue(AI_ID);
  humanKey = await auth.issue(HUMAN_ID);
  engine = new Engine(storage, runner, plugins);
  engine.newDocumentId = (attempt, name) => storage.newDocumentId(name ?? DEFAULT_STORAGE, attempt);
  server = await startCoreServer({ engine, auth, plugins, port: 0, storages: catalog });
});

after(async () => {
  await server.close();
  await catalog.routed.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const api = async (p: string, body?: unknown, key = humanKey) => {
  const res = await fetch(`${server.url}${p}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const login = (kind: LoginKind, extra: Record<string, unknown> = {}) => ({ kind, host: HOST, port: '', user: 'writer', password: PASSWORD, encrypt: true, trustCertificate: false, ...extra });

test('로그인으로 데이터베이스 목록을 읽는다. 사람 키만 되고, 비밀번호가 틀리면 login_failed, 서버에 닿지 못하면 connect_failed, 목록을 읽지 못하면 이름을 직접 적는다', async () => {
  assert.equal((await api('/api/storages/databases', login('mysql'), aiKey)).status, 403, 'AI 키는 데이터베이스 목록을 읽지 못한다');
  assert.deepEqual((await api('/api/storages/databases', login('mysql'))).body, { ok: true, databases: ['aic', 'other'], listed: true });
  assert.deepEqual(listed.at(-1), { kind: 'mysql', host: HOST, port: 3306, user: 'writer', password: PASSWORD, encrypt: true, trustCertificate: false }, '포트를 비우면 기본 포트다');
  assert.equal((await api('/api/storages/databases', login('mssql'))).body.listed, true);
  assert.equal(listed.at(-1)?.port, 1433);

  const wrong = (await api('/api/storages/databases', login('mysql', { password: OTHER }))).body;
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, 'login_failed');
  assert.equal(wrong.details.place, `mysql://${HOST}:3306/`);
  assert.ok(!JSON.stringify(wrong).includes(OTHER), '틀린 비밀번호도 글에 없다');
  const down = (await api('/api/storages/databases', login('mysql', { host: 'down.example.test' }))).body;
  assert.equal(down.reason, 'connect_failed');
  assert.ok(!JSON.stringify(down).includes(PASSWORD));

  assert.deepEqual((await api('/api/storages/databases', login('mssql', { user: 'contained' }))).body, { ok: true, databases: [], listed: false, reason: 'login_rejected' });
  assert.deepEqual((await api('/api/storages/databases', login('mysql', { user: 'nolist' }))).body, { ok: true, databases: [], listed: false, reason: 'not_permitted' });

  // 칸의 거절
  const reason = async (body: Record<string, unknown>, p = '/api/storages/databases') => (await api(p, body)).body.reason;
  assert.equal(await reason({ ...login('mysql'), kind: 'oracle' }), 'kind_unknown');
  assert.equal(await reason(login('mysql', { host: ' ' })), 'host_required');
  assert.equal(await reason(login('mysql', { host: `${HOST}:3306` })), 'host_bad', '포트는 포트 칸에 적는다');
  assert.equal(await reason(login('mysql', { host: `writer@${HOST}` })), 'host_bad');
  assert.equal(await reason(login('mysql', { port: '70000' })), 'port_bad');
  assert.equal(await reason(login('mysql', { port: 'x' })), 'port_bad');
  assert.equal(await reason(login('mysql', { user: '' })), 'user_required');
  assert.equal(await reason({ ...login('mysql'), name: '이름' }, '/api/storages'), 'database_required');
  assert.equal(await reason({ ...login('mysql'), name: '이름', database: 'a\nb' }, '/api/storages'), 'database_bad');
});

test('고른 데이터베이스를 더하면 열어 본 뒤 등록한다. 앞 글자는 my1, ms1, my2 이고, 같은 곳은 비밀번호가 달라도 거절한다. 로그인 보기는 사람 키에만 있고 비밀번호가 없다', async () => {
  const my = await api('/api/storages', { ...login('mysql'), name: '회사 MySQL', database: 'aic' });
  assert.equal(my.body.ok, true, JSON.stringify(my.body));
  assert.equal(my.body.storage.prefix, 'my1');
  assert.equal(my.body.storage.kind, 'mysql');
  const dsn = loginDsn('mysql', { host: HOST, port: 3306, user: 'writer', password: PASSWORD, database: 'aic', encrypt: true, trustCertificate: false });
  assert.equal(opened.at(-1), dsn, '코어가 만든 접속 주소로 연다');
  assert.ok(dsn.includes(encodeURIComponent(PASSWORD)), '비밀번호는 퍼센트 인코딩한다');
  assert.equal(secrets.get('storage:회사 MySQL')?.env?.DSN, dsn, '접속 주소는 비밀 파일의 env.DSN 하나다');

  const ms = await api('/api/storages', { ...login('mssql', { user: 'contained' }), password: PASSWORD, name: '회사 SQL Server', database: 'aic' });
  assert.equal(ms.body.storage?.prefix, 'ms1', JSON.stringify(ms.body));
  const my2 = await api('/api/storages', { ...login('mysql'), name: '다른 DB', database: 'other' });
  assert.equal(my2.body.storage?.prefix, 'my2');

  const taken = await api('/api/storages', { ...login('mysql', { host: HOST.toUpperCase(), password: OTHER, port: 3306 }), name: '또', database: 'aic' });
  assert.equal(taken.body.reason, 'database_taken', '호스트의 대소문자와 비밀번호만 다른 같은 곳이다');
  const badLogin = await api('/api/storages', { ...login('mysql', { password: 'nope-nope' }), name: '틀림', database: 'aic2' });
  assert.equal(badLogin.body.reason, 'login_failed');
  assert.ok(!JSON.stringify(badLogin.body).includes('nope-nope'));
  const old = await api('/api/storages', { ...login('mysql', { host: 'old.example.test' }), name: '옛 서버', database: 'aic' });
  assert.equal(old.body.reason, 'server_too_old');
  assert.ok(!JSON.stringify(old.body).includes(PASSWORD));
  assert.equal((await api('/api/storages', { kind: 'oracle', name: 'x' })).body.error, 'INVALID_INPUT');

  const human = (await api('/api/storages')).body.storages.find((s: { name: string }) => s.name === '회사 MySQL');
  assert.deepEqual(human.login, { host: HOST, port: 3306, database: 'aic', user: 'writer', encrypt: true, trustCertificate: false });
  const forAi = (await api('/api/storages', undefined, aiKey)).body.storages.find((s: { name: string }) => s.name === '회사 MySQL');
  assert.equal('login' in forAi, false, 'AI 키에는 로그인을 싣지 않는다');
  assert.equal(forAi.kind, 'mysql');
  assert.deepEqual((await api('/api/storages/test', { name: '회사 MySQL' })).body, { ok: true, summary: `Connected (mysql://${HOST}:3306/aic)`, result: 'connected', place: `mysql://${HOST}:3306/aic` });
});

test('로그인 바꾸기: 비밀번호를 비워 두면 지금 것을 쓰고 데이터베이스도 다시 고른다. 새 로그인으로 열어 본 뒤에만 바꾼다', async () => {
  // 비밀번호를 비운 목록 읽기는 같은 서버와 사용자로 등록한 그 저장소의 비밀번호를 쓴다
  assert.equal((await api('/api/storages/databases', { ...login('mysql'), password: '', storage: '회사 MySQL' })).body.listed, true);
  assert.equal(listed.at(-1)?.password, PASSWORD);
  await api('/api/storages/databases', { ...login('mysql', { host: 'other.example.test' }), password: '', storage: '회사 MySQL' });
  assert.equal(listed.at(-1)?.password, '', '다른 서버에는 저장한 비밀번호를 보내지 않는다');

  const before = secrets.get('storage:회사 MySQL')?.env?.DSN;
  const refused = await api('/api/storages/%ED%9A%8C%EC%82%AC%20MySQL/login', { ...login('mysql'), password: 'nope-nope', database: 'other2' });
  assert.equal(refused.body.reason, 'login_failed');
  assert.equal(secrets.get('storage:회사 MySQL')?.env?.DSN, before, '열지 못하면 바꾸지 않는다');
  const changed = await api(`/api/storages/${encodeURIComponent('회사 MySQL')}/login`, { ...login('mysql'), password: '', database: 'aic3' });
  assert.equal(changed.body.ok, true, JSON.stringify(changed.body));
  assert.equal(targetOfDsn(opened.at(-1)!).password, PASSWORD, '비워 둔 비밀번호는 지금 것이다');
  assert.equal(targetOfDsn(secrets.get('storage:회사 MySQL')!.env!.DSN).database, 'aic3');
  const keep = await api(`/api/storages/${encodeURIComponent('회사 MySQL')}/login`, { ...login('mysql'), password: OTHER });
  assert.equal(keep.body.ok, true, JSON.stringify(keep.body));
  assert.deepEqual(targetOfDsn(secrets.get('storage:회사 MySQL')!.env!.DSN), { host: HOST, port: 3306, user: 'writer', password: OTHER, database: 'aic3', encrypt: true, trustCertificate: false }, '데이터베이스를 비우면 지금 것이다');
  assert.equal((await api(`/api/storages/${encodeURIComponent('다른 DB')}/login`, { ...login('mysql'), database: 'aic3' })).body.reason, 'database_taken');
  assert.equal((await api(`/api/storages/${encodeURIComponent(DEFAULT_STORAGE)}/login`, login('mysql'))).body.reason, 'not_listed');
});

test('작업을 만들고 읽어도 비밀번호와 접속 주소는 어느 응답, 보기, 기록, 목록 파일, AI 에게 보이는 것에도 없다. 빼면 비밀 파일에서 지우고, 다시 열 때 비밀이 없으면 까닭을 보인다', async () => {
  const made = await engine.createDocument({ participant: AI_ID }, { title: '서버 작업', plugin: 'aic.story', storage: '회사 MySQL' });
  assert.equal(made.documentId, 'my1~doc-1');
  const ai = new Client({ name: 'login-test', version: '1.0' });
  await ai.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${aiKey}` } } }));
  try {
    const text = async (tool: string, args: Record<string, unknown>) => ((await ai.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text;
    const outputs = [
      JSON.stringify((await api('/api/storages')).body),
      JSON.stringify((await api('/api/storages', undefined, aiKey)).body),
      JSON.stringify((await api('/api/documents')).body),
      JSON.stringify((await api('/api/home')).body),
      JSON.stringify(catalog.views()),
      await text('list_documents', {}),
      await text('describe_document', { document: 'my1~doc-1' }),
      fs.readFileSync(path.join(data, 'storages.json'), 'utf8'),
      logs.join('\n'),
    ];
    const secretsSeen = [PASSWORD, encodeURIComponent(PASSWORD), OTHER, ...opened.filter((d) => loginKindOfDsn(d))];
    for (const out of outputs) for (const s of secretsSeen) assert.ok(!out.includes(s), `${s.slice(0, 6)}... 가 보이면 안 된다`);
    assert.deepEqual(JSON.parse(outputs[6]).storage, { name: '회사 MySQL', kind: 'mysql' });
  } finally {
    await ai.close();
  }

  // 다시 켠 코어(같은 data 와 비밀 파일)는 목록의 저장소를 다시 연다. 비밀 파일에 없으면 까닭(login_not_saved)을 보인다
  const kept = secrets.get('storage:다른 DB');
  secrets.remove('storage:다른 DB');
  const again = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets, open, listDatabases, probe: { env: {}, home: root, platform: process.platform, readFile: () => null } });
  try {
    const views = again.views();
    assert.equal(views.find((v) => v.name === '회사 MySQL')?.open, true);
    assert.equal(views.find((v) => v.name === '회사 SQL Server')?.open, true);
    assert.equal(views.find((v) => v.name === '다른 DB')?.errorReason, 'login_not_saved');
  } finally {
    await again.routed.close();
  }
  secrets.set('storage:다른 DB', kept as { env: Record<string, string> });

  const removed = await api(`/api/storages/${encodeURIComponent('회사 SQL Server')}/remove`, { confirm: true });
  assert.equal(removed.body.ok, true, JSON.stringify(removed.body));
  assert.equal(secrets.get('storage:회사 SQL Server'), null, '빼면 비밀 파일의 접속 주소도 지운다');
  assert.equal(HUMAN_ID.length > 0, true);
});
