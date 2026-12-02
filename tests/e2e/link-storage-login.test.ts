// 외부 연결 로그인을 저장소마다, 그리고 로그아웃(032 46절, rawdev 2026-12-01). 저장소 둘(기본 SQLite 폴더와 둘째 SQLite 폴더 "Second")을 연 코어를
// start.ts 와 같이 엮고, 가짜 승인 서버와 Bearer 를 요구하는 가짜 MCP 서버(tests/fixtures/oauth-servers.ts)를 서로 다른 포트에 띄운다. MCP 서버가
// 받은 Authorization 으로 각 저장소의 작업이 자기 저장소의 토큰만 싣는지 본다. 사람의 승인은 승인 주소를 따라가 코어의 /oauth/callback 을 부르는
// 것으로 흉내 낸다. PostgreSQL 과 MySQL 저장소(로그인 바꾸기의 시험)는 서버 없이 이 컴퓨터의 메모리 SQLite 로 연다(storage-login.test.ts 와 같다).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OperationOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, exportWork, FileConnectionBook, FileSecretStore, HUMAN_ID, importStorage, LinkClient, Links, openStorage, Reads, type ConnectionDef, type LoadedPlugin, type Storage } from '../../packages/core/src/index.ts';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { StorageCatalog } from '../../packages/core/src/store/storages.ts';
import { runner, story } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { FakeAuthServer, OAuthMcpServer, type FakeAuthOptions } from '../fixtures/oauth-servers.ts';

let n = 0;
const rid = () => `sl-${(n += 1)}`;
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** 서버 DB 저장소는 서버 없이 메모리 SQLite 로 연다. SQLite 폴더는 그대로 연다. */
const open = (dsn: string): Promise<Storage> => openStorage(dsn.startsWith('sqlite:') ? dsn : 'sqlite::memory:');

type Login = { server?: string; client?: { client_id: string }; tokens?: { access_token: string; refresh_token?: string; token_type?: string } };
type Secrets = Record<string, { headers?: Record<string, string>; env?: Record<string, string>; oauth?: Login; oauthByStorage?: Record<string, Login> }>;

/** 조건이 맞을 때까지 기다린다. 승인 뒤의 다시 읽기는 돌아오는 주소의 응답을 기다리게 하지 않는다. */
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`기다리다 끝남: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface Work {
  doc: string;
  ai: { documentId: string; participant: string; tool: { name: string } };
  human: { documentId: string; participant: string; tool: { name: string } };
  /** 외부 연결 인스턴스. */
  link: string;
}

/**
 * 저장소 둘을 연 코어. 연결 vendor 는 연결 정의 파일에 있고, 플러그인(스토리에 requires.external[].connect 를 더한 것)의 Recorder 가 같은 연결을
 * 가리킨다. 작업은 work(저장소 이름) 로 만들고, 그 작업에 연결 vendor 의 외부 연결 인스턴스를 더한다. 플러그인 화면은 작업의 p1 이다.
 */
async function storageWorld(o: { as?: FakeAuthOptions } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-storage-login-'));
  dirs.push(root);
  const data = path.join(root, 'data');
  const second = path.join(root, 'second');
  fs.mkdirSync(data);
  fs.mkdirSync(second);
  const as = new FakeAuthServer({ revocation: 'ok', ...o.as });
  await as.listen();
  const tool = new LinkTestServer();
  const mcp = new OAuthMcpServer(tool, as);
  await mcp.listen();
  const url = `${mcp.base}/mcp`;
  const connectionsFile = path.join(data, 'connections.json');
  fs.writeFileSync(connectionsFile, `${JSON.stringify({ vendor: { transport: 'http', url, title: 'Recorder' } }, null, 2)}\n`);
  const secretsFile = path.join(data, 'secrets.json');
  const secrets = new FileSecretStore(secretsFile);
  const logs: string[] = [];
  const catalog = await StorageCatalog.openAll({ data, defaultDsn: `sqlite:${path.join(data, 'aic.sqlite')}`, secrets, open, log: (l) => logs.push(l), probe: { env: {}, home: root, platform: process.platform, readFile: () => null } });
  const storage = catalog.routed;
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const plugin: LoadedPlugin = {
    ...story,
    manifest: { ...story.manifest, requires: { os: 'any', external: [{ name: 'Recorder', kind: 'mcp', account: 'free', install: false, connect: { connection: 'vendor', url, title: 'Recorder' } }] } },
  };
  const plugins = new Map([[plugin.manifest.id, plugin]]);
  const engine = new Engine(storage, runner, plugins);
  // start.ts 와 같이 엮는다
  engine.newDocumentId = (attempt, name) => storage.newDocumentId(name ?? storage.main.name, attempt);
  engine.storageOf = (id) => {
    try {
      return storage.route(id).slot.name;
    } catch {
      return undefined;
    }
  };
  engine.defaultStorage = () => storage.main.name;
  engine.connections = new FileConnectionBook(connectionsFile);
  const links = new Links(engine, { secrets, timeoutMs: 5000 });
  const core: CoreServer = await startCoreServer({ engine, auth, plugins, port: 0, links, storages: catalog });
  await catalog.addSqlite(second, { name: 'Second' });
  const notices: Array<{ doc: string; kind: string; id: string }> = [];
  const shown = engine.onNotice;
  engine.onNotice = (doc, kind, id) => {
    notices.push({ doc, kind, id });
    shown(doc, kind, id);
  };

  const latest = (doc: string) => storage.transaction(doc, async (tx) => (await tx.latestRevision())!);
  const contexts = (doc: string) => ({ ai: { documentId: doc, participant: AI_ID, tool: { name: 'test-ai' } }, human: { documentId: doc, participant: HUMAN_ID, tool: { name: 'host' } } });
  const work = async (storageName?: string): Promise<Work> => {
    const made = await engine.createDocument({ participant: AI_ID }, { title: `작업 ${rid()}`, plugin: plugin.manifest.id, ...(storageName ? { storage: storageName } : {}) });
    const doc = made.documentId;
    const { ai, human } = contexts(doc);
    const added = (await engine.addInstance(ai, { requestId: rid(), base: await latest(doc), connection: 'vendor' })) as OperationOk & { instance: string };
    assert.equal(added.ok, true, JSON.stringify(added));
    return { doc, ai, human, link: added.instance };
  };
  /** 사람의 설명 읽기(032 44.3절 1번). 결과('ok' 나 거절의 까닭)와 그 사이 MCP 서버가 받은 Authorization 을 준다. */
  const describe = async (w: Work) => {
    const before = mcp.requests.length;
    let result = 'ok';
    try {
      await links.describeByPerson(w.human, w.link);
    } catch (e) {
      result = (e as { reason?: string }).reason ?? String(e);
    }
    return { result, auth: mcp.requests.slice(before).map((r) => r.authorization) };
  };
  /** 승인 칸의 주소로 사람이 승인한다. 승인 뒤 코어가 그 작업의 설명을 다시 읽고 보내는 link 알림까지 기다린다. */
  const approve = async (w: Work, storageName: string) => {
    const a = links.oauth.approval(storageName, 'vendor', true);
    assert.ok(a?.url, `승인 칸이 없다: ${storageName}`);
    const before = notices.length;
    const back = await fetch(await as.approve(a.url), { redirect: 'manual' });
    assert.equal(back.status, 200);
    await until(() => notices.slice(before).some((x) => x.doc === w.doc && x.kind === 'link' && x.id === w.link), `${storageName} 승인 뒤 다시 읽기`);
  };
  const raw = (): Secrets => (fs.existsSync(secretsFile) ? (JSON.parse(fs.readFileSync(secretsFile, 'utf8')) as Secrets) : {});
  const loginOf = (storageName: string, connection = 'vendor') => raw()[connection]?.oauthByStorage?.[storageName];
  const api = async (p: string, body?: unknown, key = humanKey) => {
    const res = await fetch(`${core.url}${p}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(res.status, 200, p);
    return res.json();
  };
  const disconnect = (w: Work, body: Record<string, unknown>, key = humanKey) => api(`/api/documents/${encodeURIComponent(w.doc)}/external`, { action: 'disconnect', ...body }, key);
  const state = (w: Work) => api(`/api/documents/${encodeURIComponent(w.doc)}/external?${new URLSearchParams({ instance: 'p1', name: 'Recorder' })}`);
  const linkScreen = (w: Work) => api(`/api/documents/${encodeURIComponent(w.doc)}/link/${w.link}`);
  const close = async () => {
    await core.close();
    await links.close();
    await mcp.close();
    await as.close();
    await storage.close();
  };
  return { root, data, second, as, tool, mcp, url, connectionsFile, secretsFile, secrets, logs, catalog, storage, engine, links, core, aiKey, humanKey, notices, latest, contexts, work, describe, approve, raw, loginOf, api, disconnect, state, linkScreen, close };
}

test('붙여 둔 HTTP 세션은 (저장소, 연결)마다다. 로그아웃은 그 저장소의 세션만 닫고, 표준 입출력 연결은 저장소와 상관없이 하나다(032 46.4절 3번)', async () => {
  const tool = new LinkTestServer();
  const made: string[] = [];
  const client = new LinkClient(
    (name, def) => {
      made.push(`${def.transport} ${name}`);
      return tool.connect();
    },
    2000,
  );
  const http: ConnectionDef = { transport: 'http', url: 'https://vendor.example.test/mcp' };
  const stdio: ConnectionDef = { transport: 'stdio', command: 'node', args: [] };
  const args = { protocols: ['aic-link/0.1'] };
  const call = async (name: string, def: ConnectionDef, storage?: string) => assert.equal((await client.call(name, def, null, 'aic_describe', args, storage ? { storage } : {})).kind, 'response');
  try {
    for (const storage of ['A', 'B', 'A', 'B']) await call('v', http, storage);
    assert.deepEqual(made, ['http v', 'http v'], '저장소마다 하나씩 붙이고 다시 쓴다');
    await call('v', http);
    assert.equal(made.length, 3, '저장소를 주지 않으면 기본 저장소의 세션이다');
    await call('v', http, 'Default');
    assert.equal(made.length, 3);
    client.closeLogin('A', 'v');
    await call('v', http, 'A');
    await call('v', http, 'B');
    assert.equal(made.length, 4, 'A 만 다시 붙였다');
    client.closeLogin('B');
    await call('v', http, 'B');
    assert.equal(made.length, 5);
    for (const storage of ['A', 'B']) await call('s', stdio, storage);
    assert.deepEqual(made.filter((m) => m.startsWith('stdio')), ['stdio s'], '표준 입출력은 하나다');
  } finally {
    await client.close();
  }
});

test('저장소 둘: 각 저장소의 작업은 자기 저장소의 토큰으로 부른다. 한쪽만 로그인했으면 다른 쪽은 approval_required 이고 그 토큰을 싣지 않는다(032 46.7절 1번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    const b = await t.work('Second');
    assert.ok(b.doc.startsWith('s1~'), b.doc);

    // 저장소 A(기본)만 로그인한다
    assert.equal((await t.describe(a)).result, 'approval_required');
    assert.deepEqual([t.links.oauth.required('Default', 'vendor'), t.links.oauth.required('Second', 'vendor')], [true, false], '승인 대기는 그 저장소의 것이다');
    await t.approve(a, 'Default');
    const tokenA = t.loginOf('Default')!.tokens!.access_token;
    const ra = await t.describe(a);
    assert.equal(ra.result, 'ok');
    assert.ok(ra.auth.length > 0 && ra.auth.every((x) => x === `Bearer ${tokenA}`), JSON.stringify(ra.auth));

    // B 의 작업은 A 의 로그인으로 넘어가지 않는다
    const rb = await t.describe(b);
    assert.equal(rb.result, 'approval_required');
    assert.ok(rb.auth.length > 0 && rb.auth.every((x) => x === null), `B 의 작업이 토큰을 실었다: ${JSON.stringify(rb.auth)}`);
    assert.equal(t.loginOf('Second')?.tokens, undefined, 'B 에는 승인을 받으려고 등록한 client 정보만 있다');
    assert.notEqual(t.loginOf('Second')?.client?.client_id, t.loginOf('Default')!.client!.client_id, 'client 등록도 저장소마다다');

    // 상태 읽기, describe_document, 외부 연결 화면도 그 작업의 저장소 기준이다(032 46.6절)
    const sa = (await t.state(a)).state;
    const sb = (await t.state(b)).state;
    assert.deepEqual([sa.storage, sa.approval, sa.signedIn], ['Default', 'none', true]);
    assert.deepEqual([sb.storage, sb.approval, sb.signedIn], ['Second', 'needed', false]);
    const reads = new Reads(t.engine);
    const linksOf = async (w: Work) => ((await reads.describeDocument(w.ai)) as { links: Array<{ approvalRequired: boolean }> }).links;
    assert.deepEqual([(await linksOf(a))[0].approvalRequired, (await linksOf(b))[0].approvalRequired], [false, true]);
    assert.deepEqual((await t.linkScreen(a)).login, { storage: 'Default', signedIn: true });
    const screenB = await t.linkScreen(b);
    assert.deepEqual(screenB.login, { storage: 'Second', signedIn: false });
    assert.equal(screenB.approval.storage, 'Second');

    // B 도 로그인한다. 서로 다른 계정(client 등록과 토큰)이다
    await t.approve(b, 'Second');
    const tokenB = t.loginOf('Second')!.tokens!.access_token;
    assert.notEqual(tokenA, tokenB);
    assert.notEqual(t.loginOf('Default')!.client!.client_id, t.loginOf('Second')!.client!.client_id, 'client 등록도 저장소마다다');
    const rb2 = await t.describe(b);
    assert.equal(rb2.result, 'ok');
    assert.ok(rb2.auth.length > 0 && rb2.auth.every((x) => x === `Bearer ${tokenB}`), JSON.stringify(rb2.auth));
    const ra2 = await t.describe(a);
    assert.ok(ra2.auth.length > 0 && ra2.auth.every((x) => x === `Bearer ${tokenA}`), JSON.stringify(ra2.auth));

    // 비밀값 지우기는 모든 저장소의 토큰을 모은다(032 46.3절 4번). 토큰은 어느 응답에도 없다
    const values = t.secrets.values();
    for (const s of ['Default', 'Second']) for (const v of [t.loginOf(s)!.tokens!.access_token, t.loginOf(s)!.tokens!.refresh_token!]) assert.ok(values.includes(v), `${s} 의 토큰이 지울 값에 없다`);
    const all = JSON.stringify([sa, sb, await t.linkScreen(a), await t.linkScreen(b), await t.state(b)]);
    for (const v of [tokenA, tokenB]) assert.ok(!all.includes(v), '응답에 토큰이 있다');
  } finally {
    await t.close();
  }
});

test('두 저장소에서 같은 연결을 동시에 승인해도 서로의 대기를 덮지 않고 둘 다 맞게 끝난다(032 46.7절 5번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    const b = await t.work('Second');
    const [ra, rb] = await Promise.all([t.describe(a), t.describe(b)]);
    assert.deepEqual([ra.result, rb.result], ['approval_required', 'approval_required']);
    const pa = t.links.oauth.approval('Default', 'vendor', true)!;
    const pb = t.links.oauth.approval('Second', 'vendor', true)!;
    assert.notEqual(new URL(pa.url!).searchParams.get('state'), new URL(pb.url!).searchParams.get('state'));
    // 두 승인 화면을 함께 열고 함께 돌아온다
    const before = t.notices.length;
    const [backA, backB] = await Promise.all([t.as.approve(pa.url!), t.as.approve(pb.url!)]);
    const answers = await Promise.all([backB, backA].map((u) => fetch(u, { redirect: 'manual' })));
    assert.deepEqual(answers.map((r) => r.status), [200, 200]);
    await until(() => [a, b].every((w) => t.notices.slice(before).some((x) => x.doc === w.doc && x.id === w.link)), '두 작업의 다시 읽기');
    const tokenA = t.loginOf('Default')!.tokens!.access_token;
    const tokenB = t.loginOf('Second')!.tokens!.access_token;
    assert.notEqual(tokenA, tokenB);
    assert.deepEqual([t.links.oauth.required('Default', 'vendor'), t.links.oauth.required('Second', 'vendor')], [false, false]);
    const [da, db] = [await t.describe(a), await t.describe(b)];
    assert.ok(da.auth.every((x) => x === `Bearer ${tokenA}`) && db.auth.every((x) => x === `Bearer ${tokenB}`), JSON.stringify([da.auth, db.auth]));
  } finally {
    await t.close();
  }
});

test('로그아웃: 사람만 하고, 그 저장소의 로그인만 지우며 철회를 한 번 부른다. 다른 저장소는 그대로 보내고, 연결 정의와 인스턴스는 그대로다. 다시 불러도 같은 답이다(032 46.5절, 46.7절 2번, 7번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    const b = await t.work('Second');
    await t.describe(a);
    await t.approve(a, 'Default');
    await t.describe(b);
    await t.approve(b, 'Second');
    const loginB = t.loginOf('Second')!;
    const tokenA = t.loginOf('Default')!.tokens!.access_token;
    const connections = fs.readFileSync(t.connectionsFile, 'utf8');

    // AI 키는 외부 연결 화면 경로도 플러그인 화면 경로도 person_only 다
    for (const body of [{ instance: b.link }, { instance: 'p1', name: 'Recorder' }]) {
      const refused = await t.disconnect(b, body, t.aiKey);
      assert.deepEqual([refused.ok, refused.error, refused.reason], [false, 'PERMISSION_DENIED', 'person_only'], JSON.stringify(body));
    }
    assert.ok(t.loginOf('Second'), 'AI 키로는 지우지 않았다');
    assert.equal(t.as.revocationRequests.length, 0);

    // 사람이 외부 연결 화면의 [로그아웃] 을 누른 것
    const before = t.notices.length;
    const out = await t.disconnect(b, { instance: b.link });
    assert.deepEqual(out, { ok: true, connection: 'vendor', storage: 'Second', revoked: true });
    assert.equal(t.loginOf('Second'), undefined, 'B 의 client 정보와 토큰을 지웠다');
    assert.ok(t.loginOf('Default'), 'A 의 로그인은 그대로다');
    assert.ok(t.notices.slice(before).some((x) => x.doc === b.doc && x.kind === 'link'), 'link 알림을 보낸다');
    assert.deepEqual(t.as.revocationRequests, [{ token: loginB.tokens!.refresh_token!, token_type_hint: 'refresh_token', client_id: loginB.client!.client_id }], '철회는 B 의 다시 받는 토큰으로 한 번이다');
    assert.equal(t.as.valid(loginB.tokens!.access_token), false, '승인 서버가 B 의 토큰을 물렀다');
    assert.equal(fs.readFileSync(t.connectionsFile, 'utf8'), connections, '연결 정의는 그대로다');
    const instance = await t.storage.transaction(b.doc, async (tx) => (await t.engine.history.commonState(tx)).get(b.link)!.content as { active: boolean; connection: string });
    assert.deepEqual([instance.active, instance.connection], [true, 'vendor'], '인스턴스는 그대로다');

    // A 는 그대로 보내고, B 는 다시 승인이 필요하다
    const ra = await t.describe(a);
    assert.equal(ra.result, 'ok');
    assert.ok(ra.auth.every((x) => x === `Bearer ${tokenA}`));
    const rb = await t.describe(b);
    assert.equal(rb.result, 'approval_required');
    assert.ok(rb.auth.every((x) => x === null), JSON.stringify(rb.auth));
    assert.deepEqual((await t.linkScreen(b)).login, { storage: 'Second', signedIn: false });

    // 로그인이 없으면 같은 모양이고 철회하지 않는다. 승인 대기도 지운다
    assert.equal(t.links.oauth.required('Second', 'vendor'), true);
    for (let i = 0; i < 2; i += 1) assert.deepEqual(await t.disconnect(b, { instance: b.link }), { ok: true, connection: 'vendor', storage: 'Second', revoked: false });
    assert.equal(t.links.oauth.required('Second', 'vendor'), false);
    assert.equal(t.as.revocationRequests.length, 1);

    // 플러그인 화면의 disconnectExternal 경로(manifest 의 name)
    assert.deepEqual(await t.disconnect(a, { instance: 'p1', name: 'Recorder' }), { ok: true, connection: 'vendor', storage: 'Default', revoked: true });
    assert.equal(t.raw().vendor?.oauthByStorage, undefined, '남은 로그인이 없으면 칸이 없다');

    // 틀린 요청
    assert.equal((await t.disconnect(a, { instance: 'p1' })).reason, 'not_link_instance', '외부 연결 인스턴스가 아니면 name 이 있어야 한다');
    assert.equal((await t.disconnect(a, { instance: 'p1', name: 'Nope' })).reason, 'no_connect');
    assert.equal((await t.api(`/api/documents/${a.doc}/external`, { action: 'nope' })).error, 'INVALID_INPUT');
  } finally {
    await t.close();
  }
});

test('로그아웃: 철회 끝점이 실패하거나 없으면 revoked 가 false 이고 이 컴퓨터의 로그인은 지운다(032 46.5절 4번)', async () => {
  for (const revocation of ['fail', undefined] as const) {
    const t = await storageWorld({ as: { revocation } });
    try {
      const a = await t.work();
      await t.describe(a);
      await t.approve(a, 'Default');
      assert.deepEqual(await t.disconnect(a, { instance: a.link }), { ok: true, connection: 'vendor', storage: 'Default', revoked: false });
      assert.equal(t.loginOf('Default'), undefined);
      assert.equal(t.as.revocationRequests.length, revocation === 'fail' ? 1 : 0);
    } finally {
      await t.close();
    }
  }
});

test('옛 oauth 칸은 처음 읽을 때 기본 저장소의 것으로 옮긴다. 옮긴 로그인은 기본 저장소의 작업만 쓴다(032 46.3절 2번, 46.7절 3번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    const b = await t.work('Second');
    await t.describe(a);
    await t.approve(a, 'Default');
    const login = t.loginOf('Default')!;
    // 저장소마다 나누기 전의 코어가 쓴 모양으로 되돌린다
    const old = t.raw();
    fs.writeFileSync(t.secretsFile, JSON.stringify({ ...old, vendor: { oauth: login } }, null, 2));
    const ra = await t.describe(a);
    assert.equal(ra.result, 'ok');
    assert.ok(ra.auth.length > 0 && ra.auth.every((x) => x === `Bearer ${login.tokens!.access_token}`), JSON.stringify(ra.auth));
    assert.deepEqual(t.raw().vendor, { oauthByStorage: { Default: login } }, '옛 칸을 지우고 기본 저장소의 칸에 옮겼다');
    const rb = await t.describe(b);
    assert.equal(rb.result, 'approval_required');
    assert.ok(rb.auth.every((x) => x === null), '옮긴 로그인을 다른 저장소의 작업이 쓰지 않는다');
  } finally {
    await t.close();
  }
});

test('작업을 다른 저장소로 옮기면(내보내 가져오기) 그 저장소의 로그인을 쓴다. 없으면 approval_required 다(032 46.2절 1번, 46.7절 4번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    await t.describe(a);
    await t.approve(a, 'Default');
    const tokenA = t.loginOf('Default')!.tokens!.access_token;
    const file = path.join(t.root, 'work.sqlite');
    await exportWork(t.storage.main.storage, a.doc, file);
    const imported = await importStorage(t.storage.slot('Second')!.storage!, file);
    const doc = `s1~${imported.works[0].id}`;
    assert.equal(t.engine.storageOf(doc), 'Second');
    const moved: Work = { doc, ...t.contexts(doc), link: a.link };
    const rm = await t.describe(moved);
    assert.equal(rm.result, 'approval_required');
    assert.ok(rm.auth.every((x) => x === null), `옮긴 작업이 A 의 토큰을 실었다: ${JSON.stringify(rm.auth)}`);
    await t.approve(moved, 'Second');
    const tokenB = t.loginOf('Second')!.tokens!.access_token;
    const again = await t.describe(moved);
    assert.equal(again.result, 'ok');
    assert.ok(again.auth.every((x) => x === `Bearer ${tokenB}`) && tokenB !== tokenA, JSON.stringify(again.auth));
  } finally {
    await t.close();
  }
});

test('저장소를 목록에서 빼면 모든 연결에서 그 저장소의 로그인을 지운다. 같은 이름으로 다시 더해도 옛 계정을 이어받지 않는다(032 46.3절 3번, 46.7절 6번)', async () => {
  const t = await storageWorld();
  try {
    const a = await t.work();
    const b = await t.work('Second');
    await t.describe(a);
    await t.approve(a, 'Default');
    await t.describe(b);
    await t.approve(b, 'Second');
    // 다른 연결에도 두 저장소의 로그인이 있다
    const other = (s: string) => ({ server: 'https://other.example.test/mcp', tokens: { access_token: `TEST_ONLY_AT_other_${s}_0123456789`, token_type: 'Bearer' } });
    t.secrets.set('other', { headers: { 'X-Other': 'other-value-123456' }, oauthByStorage: { Default: other('a'), Second: other('b') } });

    const removed = await t.api('/api/storages/Second/remove', { confirm: true });
    assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.equal(t.loginOf('Second'), undefined);
    assert.ok(t.loginOf('Default'));
    assert.deepEqual(t.raw().other, { headers: { 'X-Other': 'other-value-123456' }, oauthByStorage: { Default: other('a') } }, '모든 연결에서 그 저장소의 것만 지운다');
    const line = t.logs.find((l) => l.startsWith('Removed the external connection logins of storage Second (it was removed from the list): '));
    assert.ok(line && line.includes('vendor') && line.includes('other'), t.logs.join('\n'));
    assert.equal(t.as.revocationRequests.length, 0, '저장소를 뺄 때는 철회하지 않는다');

    // 같은 폴더를 같은 이름으로 다시 더한다. 작업은 다시 나오지만 로그인은 없다
    const again = await t.api('/api/storages', { kind: 'sqlite', folder: t.second, name: 'Second' });
    assert.equal(again.ok, true, JSON.stringify(again));
    const rb = await t.describe(b);
    assert.equal(rb.result, 'approval_required');
    assert.ok(rb.auth.every((x) => x === null), JSON.stringify(rb.auth));
  } finally {
    await t.close();
  }
});

test('저장소의 데이터베이스가 바뀌면(호스트, 포트, DB 이름, 사용자) 그 저장소의 로그인을 지우고, 비밀번호만 바뀌면 그대로 둔다(032 46.3절 5번)', async () => {
  const t = await storageWorld();
  try {
    const pg = (password: string, db = 'aic') => `postgresql://writer:${password}@db.example.test:5432/${db}`;
    assert.equal((await t.api('/api/storages', { kind: 'postgres', name: 'Pg', dsn: pg('pw-one') })).ok, true);
    const my = (password: string, database = 'aic', extra: Record<string, unknown> = {}) => ({ host: 'db.example.test', port: '', user: 'writer', password, database, ...extra });
    assert.equal((await t.api('/api/storages', { kind: 'mysql', name: 'My', ...my('pw-one') })).ok, true);
    const login = (s: string) => ({ server: t.url, tokens: { access_token: `TEST_ONLY_AT_${s}_0123456789`, token_type: 'Bearer' } });
    t.secrets.set('vendor', { oauthByStorage: { Default: login('d'), Pg: login('pg'), My: login('my') } });
    const has = () => Object.keys(t.raw().vendor?.oauthByStorage ?? {}).sort();

    // 비밀번호만 바꾸면 같은 데이터베이스라 로그인을 둔다
    assert.equal((await t.api('/api/storages/Pg/dsn', { dsn: pg('pw-two') })).ok, true);
    assert.equal((await t.api('/api/storages/My/login', my('pw-two'))).ok, true);
    assert.deepEqual(has(), ['Default', 'My', 'Pg']);

    // 다른 데이터베이스면 그 저장소의 로그인만 지운다
    assert.equal((await t.api('/api/storages/Pg/dsn', { dsn: pg('pw-two', 'other') })).ok, true);
    assert.deepEqual(has(), ['Default', 'My']);
    assert.equal((await t.api('/api/storages/My/login', my('', 'other'))).ok, true, '비밀번호를 비우면 저장한 것을 쓴다');
    assert.deepEqual(has(), ['Default']);

    // 사용자나 호스트가 바뀌어도 다른 곳이다
    t.secrets.set('vendor', { oauthByStorage: { Default: login('d'), Pg: login('pg'), My: login('my') } });
    assert.equal((await t.api('/api/storages/Pg/dsn', { dsn: 'postgresql://reader:pw-two@db.example.test:5432/other' })).ok, true);
    assert.equal((await t.api('/api/storages/My/login', my('pw-two', 'other', { host: 'db2.example.test' }))).ok, true);
    assert.deepEqual(has(), ['Default']);
    for (const name of ['Pg', 'My']) assert.ok(t.logs.some((l) => l.startsWith(`Removed the external connection logins of storage ${name} (its database changed)`)), name);
  } finally {
    await t.close();
  }
});

// 로그아웃이 도는 토큰 바꾸기보다 이긴다(032 46.8절 15번). 가짜 승인 서버가 토큰 요청을 붙잡아 둔 사이에 로그아웃하고 놓아 준다. 토큰 철회 끝점이
// 없는 승인 서버를 써서, 놓아 준 토큰 요청이 승인 서버에서는 성공하게 한다(그래도 코어는 적지 않아야 한다). expiresIn 1 이면 토큰이 곧 끝나는
// 것으로 보여 부를 때마다 다시 받는다.

/** 그 작업의 다음 호출이 붙잡힌 토큰 요청을 보내기까지 기다린다. */
async function inFlight(t: Awaited<ReturnType<typeof storageWorld>>, w: Work, grant: string) {
  const release = t.as.holdTokens();
  const held = t.as.heldTokens;
  const call = t.describe(w);
  await until(() => t.as.heldTokens > held, `붙잡힌 토큰 요청(${grant})`);
  assert.equal(t.as.tokenRequests.at(-1)?.grant_type, grant);
  return { release, call };
}

test('로그아웃이 이긴다: 토큰을 다시 받는 사이 로그아웃하면 받은 토큰을 적지 않고, 다음 호출은 approval_required 이며, 다시 로그인하면 그대로 된다', async () => {
  const t = await storageWorld({ as: { revocation: undefined, expiresIn: 1 } });
  try {
    const a = await t.work();
    await t.describe(a);
    await t.approve(a, 'Default');
    assert.ok(t.loginOf('Default')?.tokens);
    const { release, call } = await inFlight(t, a, 'refresh_token');
    assert.deepEqual(await t.disconnect(a, { instance: a.link }), { ok: true, connection: 'vendor', storage: 'Default', revoked: false });
    release();
    const r = await call;
    assert.equal(r.result, 'not_sent', '로그아웃한 사이의 호출은 보내지 않고 끝난다');
    assert.equal(t.loginOf('Default'), undefined, '로그아웃 뒤에 끝난 다시 받기가 토큰이나 client 정보를 적었다');
    assert.equal(t.links.oauth.required('Default', 'vendor'), false);
    assert.equal((await t.state(a)).state.signedIn, false);

    // 다음 호출은 새로 승인을 받아야 한다
    const next = await t.describe(a);
    assert.equal(next.result, 'approval_required');
    assert.ok(next.auth.length > 0 && next.auth.every((x) => x === null), JSON.stringify(next.auth));
    // 다시 로그인하면 그대로 된다
    await t.approve(a, 'Default');
    const again = await t.describe(a);
    assert.equal(again.result, 'ok');
    const now = t.loginOf('Default')!.tokens!.access_token;
    assert.ok(again.auth.length > 0 && again.auth.every((x) => x === `Bearer ${now}`), JSON.stringify(again.auth));
  } finally {
    await t.close();
  }
});

test('로그아웃이 이긴다: 돌아온 code 를 토큰으로 바꾸는 사이 로그아웃하면 로그인이 되지 않고 새 승인 요청도 생기지 않는다. 앞 승인 주소로 다시 돌아와도 안 되고, 다시 로그인하면 그대로 된다', async () => {
  const t = await storageWorld({ as: { revocation: undefined } });
  try {
    const a = await t.work();
    assert.equal((await t.describe(a)).result, 'approval_required');
    const back = await t.as.approve(t.links.oauth.approval('Default', 'vendor', true)!.url!);
    const release = t.as.holdTokens();
    const answer = fetch(back, { redirect: 'manual' });
    await until(() => t.as.heldTokens > 0, '붙잡힌 code 바꾸기');
    assert.equal(t.as.tokenRequests.at(-1)?.grant_type, 'authorization_code');
    assert.deepEqual(await t.disconnect(a, { instance: a.link }), { ok: true, connection: 'vendor', storage: 'Default', revoked: false });
    release();
    const res = await answer;
    assert.equal(res.status, 400, '돌아오는 주소는 승인하지 못했다고 답한다');
    assert.match(await res.text(), /승인하지 못했습니다/);
    assert.equal(t.loginOf('Default'), undefined, '로그아웃 뒤에 끝난 code 바꾸기가 토큰을 적었다');
    assert.equal(t.links.oauth.required('Default', 'vendor'), false, '로그아웃 뒤에 새 승인 요청을 만들지 않는다');
    // 앞 승인 주소로 다시 돌아와도 모르는 요청이다
    const replay = await fetch(back, { redirect: 'manual' });
    assert.match(await replay.text(), /승인하지 못했습니다/);
    assert.equal(t.loginOf('Default'), undefined);

    const next = await t.describe(a);
    assert.equal(next.result, 'approval_required');
    assert.ok(next.auth.every((x) => x === null), JSON.stringify(next.auth));
    await t.approve(a, 'Default');
    const token = t.loginOf('Default')!.tokens!.access_token;
    const again = await t.describe(a);
    assert.equal(again.result, 'ok');
    assert.ok(again.auth.length > 0 && again.auth.every((x) => x === `Bearer ${token}`), JSON.stringify(again.auth));
  } finally {
    await t.close();
  }
});

test('로그아웃이 이긴다: 저장소 A 의 로그아웃은 저장소 B 가 토큰을 다시 받는 것에 상관하지 않는다. 저장소 B 를 목록에서 빼면 B 의 다시 받기는 적지 않는다', async () => {
  const t = await storageWorld({ as: { revocation: undefined, expiresIn: 1 } });
  try {
    const a = await t.work();
    const b = await t.work('Second');
    await t.describe(a);
    await t.approve(a, 'Default');
    await t.describe(b);
    await t.approve(b, 'Second');

    // B 가 다시 받는 사이 A 를 로그아웃한다
    const first = await inFlight(t, b, 'refresh_token');
    assert.equal((await t.disconnect(a, { instance: a.link })).storage, 'Default');
    first.release();
    const rb = await first.call;
    assert.equal(rb.result, 'ok');
    const tokenB = t.loginOf('Second')!.tokens!.access_token;
    assert.ok(rb.auth.length > 0 && rb.auth.every((x) => x === `Bearer ${tokenB}`), JSON.stringify(rb.auth));
    assert.equal(t.loginOf('Default'), undefined);

    // B 가 다시 받는 사이 저장소 B 를 목록에서 뺀다
    const second = await inFlight(t, b, 'refresh_token');
    assert.equal((await t.api('/api/storages/Second/remove', { confirm: true })).ok, true);
    second.release();
    assert.equal((await second.call).result, 'not_sent');
    assert.equal(t.loginOf('Second'), undefined, '저장소를 뺀 뒤에 끝난 다시 받기가 토큰을 적었다');
  } finally {
    await t.close();
  }
});
