// HTTP 연결의 OAuth(032 31.6절). 가짜 승인 서버와 Bearer 를 요구하는 가짜 MCP 서버를 서로 다른 포트에 띄우고, 코어는 실제 HTTP 로 붙는다.
// 사람의 승인은 승인 주소를 따라가 돌아오는 주소를 받아 코어의 /oauth/callback 을 부르는 것으로 흉내 낸다. 인증 정보 파일은 임시 폴더에
// 쓴다. 볼 것: 바른 흐름, 승인 칸(사람과 AI 의 읽기), state 와 iss 와 10분, 다시 받기와 그 실패, 물음표 뒤, 포트가 바뀐 뒤의 재등록,
// clientId, 연결 사이의 토큰, https 가 아닌 승인 서버, 토큰이 남지 않는 곳, 지문.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { LinkObserveOk, LinkSendOk, LinkUpdateOk, LinkUpdatePreview, OperationFail } from '@aic/protocol';
import {
  AI_ID,
  APPROVAL_TTL_MS,
  Auth,
  defaultTransport,
  FileSecretStore,
  fixedConnections,
  Generations,
  HUMAN_ID,
  LinkClient,
  LinkOAuth,
  Links,
  MemorySecretStore,
  Switches,
  type ConnectionDef,
  type LinkActivityEvent,
  type LinkAuth,
  type LinkScreenRead,
  type LinksOptions,
} from '../../packages/core/src/index.ts';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { startCoreServer, type CoreServer } from '../../packages/core/src/host/server.ts';
import { fail, ok, story, world } from '../conformance/helpers.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { FakeAuthServer, OAuthMcpServer, type FakeAuthOptions, type OAuthMcpOptions } from '../fixtures/oauth-servers.ts';

let n = 0;
const rid = () => `oauth-${(n += 1)}`;
const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const OTHER = 'TEST_ONLY_OTHER_VALUE_777';

function okOf<T extends { ok: true }>(r: T | OperationFail): T {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as T;
}

interface Setup {
  as?: FakeAuthOptions;
  mcp?: OAuthMcpOptions;
  def?: Partial<Extract<ConnectionDef, { transport: 'http' }>>;
  /** 연결 주소의 물음표 뒤. 빼면 ?project=p1 이다. */
  query?: string;
  /** 같은 MCP 서버에 붙는 두 번째 연결(vendor-b, ?project=p2). */
  second?: boolean;
  links?: Omit<LinksOptions, 'secrets' | 'clock'>;
}

/**
 * 스토리 p1 에 장면 둘과 결과물 하나를 두고, 연결 vendor 의 외부 연결 인스턴스를 더해 옮긴다. 인증 정보 파일에는 다른 연결(other)의
 * 헤더가 먼저 있다. 코어의 HTTP 서버를 켜고, 코어가 보내는 link 알림을 남긴다.
 */
async function oauthWorld(o: Setup = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-oauth-'));
  dirs.push(dir);
  const dbFile = path.join(dir, 'aic.sqlite');
  const w = await world(`sqlite:${dbFile}`);
  const as = new FakeAuthServer(o.as);
  await as.listen();
  const tool = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true } });
  const mcp = new OAuthMcpServer(tool, as, o.mcp);
  await mcp.listen();
  const secretsFile = path.join(dir, 'secrets.json');
  fs.writeFileSync(secretsFile, JSON.stringify({ other: { headers: { 'X-Other': OTHER } } }, null, 2), { mode: 0o600 });
  const secrets = new FileSecretStore(secretsFile);
  const url = `${mcp.base}/mcp${o.query ?? '?project=p1'}`;
  w.engine.connections = fixedConnections({
    vendor: { transport: 'http', url, title: '그림 도구', ...o.def },
    ...(o.second ? { 'vendor-b': { transport: 'http', url: `${mcp.base}/mcp?project=p2`, title: '그림 도구 B' } } : {}),
  } as Record<string, ConnectionDef>);
  const clock = { now: Date.now() };
  const links = new Links(w.engine, { secrets, timeoutMs: 5000, clock: () => clock.now, ...o.links });
  const auth = new Auth(w.storage);
  const aiKey = await auth.issue(AI_ID);
  const humanKey = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  let core: CoreServer = await startCoreServer({ engine: w.engine, auth, plugins, port: 0, links });
  const notices: Array<{ doc: string; kind: string; id: string }> = [];
  const wrap = () => {
    const shown = w.engine.onNotice;
    w.engine.onNotice = (doc, kind, id) => {
      notices.push({ doc, kind, id });
      shown(doc, kind, id);
    };
  };
  wrap();
  const restartCore = async () => {
    await core.close();
    core = await startCoreServer({ engine: w.engine, auth, plugins, port: 0, links });
    wrap();
    return core;
  };

  const r = ok(await w.apply(w.ai, w.first, [1, 2].map((i) => ({ op: 'row.add', as: `$s${i}`, input: { list: 'scene', lines: [`장면 ${i}`] } }))));
  const scenes = [r.ids.$s1, r.ids.$s2];
  const gens = new Generations(w.engine, w.reads);
  const generate = async (body: string) => {
    const g = await gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text' });
    assert.ok(g.ok, JSON.stringify(g));
    const f = await gens.finish(w.ai, { generation: g.generation, body });
    assert.ok(f.ok, JSON.stringify(f));
    return f.artifact;
  };
  const artifact = await generate(`<<${scenes[0]}>>\n영희가 온다\n\n<<${scenes[1]}>>\n철수가 간다`);
  const sw = new Switches(w.engine);
  const move = async (to: string) => {
    const p = await sw.propose(w.ai, { requestId: rid(), base: await w.latest(), to });
    assert.ok(p.ok, JSON.stringify(p));
    const c = await sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
    assert.ok(c.ok && c.switched, JSON.stringify(c));
  };
  const addLink = async (connection: string) => (ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), connection })) as ReturnType<typeof ok> & { instance: string }).instance;
  const instance = await addLink('vendor');
  const instanceB = o.second ? await addLink('vendor-b') : null;
  await move(instance);

  const screen = async (key: string, inst = instance): Promise<LinkScreenRead> =>
    (await fetch(`${core.url}/api/documents/${w.documentId}/link/${inst}`, { headers: { authorization: `Bearer ${key}` } })).json() as Promise<LinkScreenRead>;
  const callback = async (href: string) => {
    const res = await fetch(href, { redirect: 'manual' });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  /** 사람이 화면의 [열기] 로 승인한 것. 돌아오는 주소를 코어에 부른 결과를 돌려준다. */
  const approve = async (inst = instance) => {
    const s = await screen(humanKey, inst);
    assert.ok(s.approval?.url, `승인 주소가 없다: ${JSON.stringify(s.approval)}`);
    return callback(await as.approve(s.approval.url));
  };
  const send = (art = artifact) => links.send(w.ai, { requestId: rid(), artifact: art });
  type Login = { server?: string; redirectUri?: string; client?: { client_id: string }; tokens?: { access_token: string; refresh_token?: string }; expiresAt?: number };
  /** 인증 정보 파일 그대로. 로그인은 저장소 이름 아래에 있다(032 46.3절). */
  const raw = () => JSON.parse(fs.readFileSync(secretsFile, 'utf8')) as Record<string, { headers?: Record<string, string>; oauth?: Login; oauthByStorage?: Record<string, Login> }>;
  /** 인증 정보 파일. oauth 는 이 시험의 저장소(기본 저장소 Default)의 로그인을 옮겨 보인 것이다. 옛 oauth 칸에 적으면 보이지 않는다. */
  const stored = () =>
    Object.fromEntries(
      Object.entries(raw()).map(([name, v]) => {
        const { oauth: _legacy, oauthByStorage, ...rest } = v;
        const login = oauthByStorage?.Default;
        return [name, { ...rest, ...(login ? { oauth: login } : {}) } as { headers?: Record<string, string>; oauth?: Login }];
      }),
    );
  const close = async () => {
    await core.close();
    await links.close();
    await mcp.close();
    await as.close();
  };
  return { ...w, dir, dbFile, as, tool, mcp, url, secrets, secretsFile, clock, links, aiKey, humanKey, get core() { return core; }, restartCore, notices, scenes, generate, artifact, move, instance, instanceB, screen, callback, approve, send, raw, stored, close };
}

/** 승인 주소의 쿼리. */
const query = (href: string) => new URL(href).searchParams;

test('바른 흐름: 401 이면 승인 칸이 사람의 읽기에만 주소와 함께 나오고, 돌아온 뒤 토큰으로 부른다. 물음표 뒤와 resource, 등록, 승인 알림, 인증 정보 파일', async () => {
  const t = await oauthWorld();
  try {
    const refused = fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.match(refused.summary, /Connection approval is needed\. The person must approve it on the external connection screen/);
    for (const s of [t.as.base, t.mcp.base, 'authorize', 'code_challenge']) assert.ok(!JSON.stringify(refused).includes(s), `AI 의 응답에 ${s} 가 있다`);
    assert.equal((await t.tx((x) => x.transmissions())).length, 0, '설명을 읽기 전에 막혀 실행 기록이 없다');
    assert.ok(t.notices.some((x) => x.kind === 'link' && x.id === 'vendor' && x.doc === t.documentId), '승인이 필요해지면 link 알림을 보낸다');

    // 동적 등록: 공개 클라이언트, 돌아오는 주소는 코어의 /oauth/callback
    const callbackUrl = `${t.core.url}/oauth/callback`;
    assert.equal(t.as.registrations.length, 1);
    const reg = t.as.registrations[0];
    assert.deepEqual([reg.redirect_uris, reg.token_endpoint_auth_method, reg.grant_types], [[callbackUrl], 'none', ['authorization_code', 'refresh_token']]);

    // 사람의 화면 읽기에는 승인 주소가 있다
    const human = await t.screen(t.humanKey);
    assert.equal(human.ok, true, JSON.stringify(human));
    assert.equal(human.approval?.connection, 'vendor');
    const url = human.approval!.url!;
    assert.ok(url.startsWith(`${t.as.base}/authorize?`), url);
    const q = query(url);
    assert.deepEqual(
      [q.get('client_id'), q.get('redirect_uri'), q.get('code_challenge_method'), q.get('resource'), q.get('scope'), q.get('response_type')],
      ['client-1', callbackUrl, 'S256', t.mcp.resource, 'offline_access', 'code'],
      'resource 는 resource metadata 의 값 그대로이고, scope 는 승인 서버가 밝힌 offline_access 다',
    );
    assert.ok((q.get('state') ?? '').length >= 40);

    // AI 의 읽기에는 승인이 필요하다는 사실만 있다
    const forAi = await t.screen(t.aiKey);
    assert.deepEqual(Object.keys(forAi.approval ?? {}).sort(), ['connection', 'since', 'storage']);
    assert.equal(forAi.approval?.storage, 'Default', '승인은 이 작업의 저장소(032 46.4절)의 것이다');
    assert.ok(!JSON.stringify(forAi).includes(t.as.base), 'AI 키의 화면 읽기에 승인 서버 주소가 있다');
    const link = okOf(await t.links.readLink(t.ai, { instance: t.instance }));
    assert.equal(link.approvalRequired, true);
    assert.match(link.text, /Connection approval is needed/);
    const described = await t.reads.describeDocument(t.ai);
    assert.equal((described as { links: Array<{ approvalRequired: boolean }> }).links[0].approvalRequired, true);
    for (const x of [link, described]) assert.ok(!JSON.stringify(x).includes(t.as.base), 'AI 의 읽기에 승인 서버 주소가 있다');

    // 돌아오는 주소: 한 줄의 화면, 머리글
    const before = t.notices.length;
    const back = await t.approve();
    assert.equal(back.status, 200, back.text);
    // 사람이 보는 한 줄이라 화면의 언어 설정을 따른다. 데이터 폴더 없이 켠 시험 코어는 한국어다(999 4.2절)
    assert.match(back.text, /<html lang="ko"><meta charset="utf-8"><title>AIC<\/title><p>승인이 끝났습니다\. 이 창을 닫고 AIC 로 돌아가세요\.<\/p>/);
    assert.equal(back.headers.get('content-security-policy'), "default-src 'none'");
    assert.equal(back.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(back.headers.get('cache-control'), 'no-store');
    assert.ok(t.notices.slice(before).some((x) => x.kind === 'link' && x.id === 'vendor'), '승인이 끝나면 link 알림을 보낸다');
    const exchange = t.as.tokenRequests.find((r) => r.grant_type === 'authorization_code')!;
    assert.deepEqual([exchange.redirect_uri, exchange.resource, exchange.client_id], [callbackUrl, t.mcp.resource, 'client-1']);
    assert.ok(exchange.code_verifier && exchange.code_verifier.length >= 43, 'PKCE verifier 로 바꾼다');

    // 인증 정보 파일: 그 연결 아래 이 작업의 저장소 이름 칸에 client 와 토큰, 다른 연결의 값은 그대로, 소유자만(032 46.3절)
    const file = t.stored();
    assert.deepEqual(Object.keys(t.raw().vendor).sort(), ['oauthByStorage'], '옛 oauth 칸에 적지 않는다');
    assert.deepEqual(Object.keys(t.raw().vendor.oauthByStorage!), ['Default']);
    assert.deepEqual(file.other, { headers: { 'X-Other': OTHER } });
    const at = file.vendor.oauth!.tokens!.access_token;
    const rt = file.vendor.oauth!.tokens!.refresh_token!;
    assert.ok(at.startsWith('TEST_ONLY_AT') && rt.startsWith('TEST_ONLY_RT'));
    assert.deepEqual([file.vendor.oauth!.server, file.vendor.oauth!.redirectUri, file.vendor.oauth!.client!.client_id], [t.url, callbackUrl, 'client-1']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(t.secretsFile).mode & 0o777, 0o600);
    assert.equal((await t.screen(t.humanKey)).approval, null, '승인이 끝나면 칸이 사라진다');

    // 그 뒤의 호출은 토큰으로 간다. 물음표 뒤는 지우지 않는다
    const sent = okOf(await t.send()) as LinkSendOk;
    assert.equal(sent.transmission.status, 'done', JSON.stringify(sent));
    assert.ok(t.mcp.requests.length > 0);
    for (const r of t.mcp.requests) assert.ok(r.url.endsWith('/mcp?project=p1'), `물음표 뒤가 지워졌다: ${r.url}`);
    assert.ok(t.mcp.requests.filter((r) => r.status === 200).every((r) => r.authorization === `Bearer ${at}`));
    assert.ok(t.tool.calls.length > 0 && t.tool.calls.every((c) => c.headers.authorization === `Bearer ${at}`));

    // 토큰은 MCP 응답, 읽기, 화면 읽기, describe_document, read_changes 에 없다
    const all = JSON.stringify([refused, sent, link, described, human, forAi, await t.screen(t.humanKey), await t.screen(t.aiKey), await t.reads.readChanges(t.ai), okOf(await t.links.readLink(t.ai, {}))]);
    for (const s of [at, rt]) assert.ok(!all.includes(s), '응답과 읽기에 토큰이 있다');
  } finally {
    await t.close();
    await t.storage.close();
  }
  // DB 와 history: 저장소를 닫은 뒤 파일의 모든 표를 본다
  const file = t.stored();
  const secretsOf = [file.vendor.oauth!.tokens!.access_token, file.vendor.oauth!.tokens!.refresh_token!];
  const db = new Database(t.dbFile, { readonly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((x) => x.name);
    for (const name of tables) {
      for (const row of db.prepare(`SELECT * FROM ${name}`).all() as Array<Record<string, unknown>>) {
        for (const v of Object.values(row)) {
          const text = Buffer.isBuffer(v) ? v.toString('utf8') : String(v);
          for (const s of secretsOf) assert.ok(!text.includes(s), `${name} 에 토큰이 있다`);
          assert.ok(!text.includes('TEST_ONLY_AT') && !text.includes('TEST_ONLY_RT'), `${name} 에 토큰이 있다`);
        }
      }
    }
  } finally {
    db.close();
  }
});

test('로그: 승인과 호출, 다시 받기 동안 콘솔에 토큰이 나가지 않는다', async () => {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of ['log', 'warn', 'error', 'info'] as const) console[k] = (...a: unknown[]) => lines.push(a.map(String).join(' '));
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    okOf(await t.send());
    t.as.revokeAll();
    okOf(await t.send());
  } finally {
    Object.assign(console, saved);
    await t.close();
    await t.storage.close();
  }
  const text = lines.join('\n');
  for (const s of [...t.as.accessTokens, ...t.as.refreshTokens]) assert.ok(!text.includes(s), '콘솔에 토큰이 나갔다');
  assert.ok(!text.includes('TEST_ONLY_AT') && !text.includes('TEST_ONLY_RT'));
});

test('돌아오는 주소: 모르는 state, 빈 요청, 승인 서버의 거절은 아무것도 쓰지 않는다. 화면에 error_description 이 실리지 않는다. 맞은 state 는 한 번만 쓴다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    const first = (await t.screen(t.humanKey)).approval!.url!;
    const fileBefore = fs.readFileSync(t.secretsFile, 'utf8');
    const base = `${t.core.url}/oauth/callback`;
    const state = query(first).get('state')!;

    // 모르는 state(한 글자만 다른 것 포함)와 빈 요청
    const near = `${state.slice(0, -1)}${state.endsWith('x') ? 'y' : 'x'}`;
    for (const q of [`?state=${near}&code=abc&iss=${encodeURIComponent(t.as.issuer)}`, '?code=abc', '', `?state=${'a'.repeat(600)}`]) {
      const r = await t.callback(`${base}${q}`);
      assert.equal(r.status, 400, q);
      assert.match(r.text, /<p>승인하지 못했습니다\. AIC 의 외부 연결 화면에서 다시 여세요\.<\/p>/);
    }
    // 사람이 화면의 언어를 영어로 고르면 돌아오는 주소의 한 줄도 영어다
    const english = await fetch(`${t.core.url}/api/settings/language`, { method: 'POST', headers: { authorization: `Bearer ${t.humanKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ language: 'en' }) });
    assert.equal(english.status, 200);
    const inEnglish = await t.callback(`${base}?code=abc`);
    assert.equal(inEnglish.status, 400);
    assert.match(inEnglish.text, /<html lang="en">.*<p>Approval failed\. Open it again on the external connection screen of AIC\.<\/p>/);
    assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), fileBefore, '모르는 state 는 인증 정보 파일을 바꾸지 않는다');
    assert.equal((await t.screen(t.humanKey)).approval!.url, first, '모르는 state 는 기다리는 요청도 바꾸지 않는다');
    assert.equal(t.as.tokenRequests.length, 0);

    // 승인 서버가 거절했다. 그 글은 화면에 싣지 않는다. 맞은 state 는 다 썼으므로 새 요청이 나온다
    const denied = await t.callback(`${base}?state=${state}&error=access_denied&error_description=${encodeURIComponent('<b>EVIL-DESCRIPTION-TEXT</b>')}&iss=${encodeURIComponent(t.as.issuer)}`);
    assert.equal(denied.status, 400);
    assert.ok(!denied.text.includes('EVIL-DESCRIPTION-TEXT') && !denied.text.includes('access_denied'), denied.text);
    assert.equal(denied.headers.get('content-security-policy'), "default-src 'none'");
    assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), fileBefore);
    const second = (await t.screen(t.humanKey)).approval!.url!;
    assert.notEqual(query(second).get('state'), state, '거절 뒤에는 새 state 의 요청이다');
    assert.notEqual(query(second).get('code_challenge'), query(first).get('code_challenge'));
    // 앞의 state 로 승인해 와도 받지 않는다
    const stale = await t.callback(await t.as.approve(first));
    assert.equal(stale.status, 400);
    assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), fileBefore);

    // 새 요청으로 승인한다. 같은 돌아옴을 두 번 부르면 두 번째는 받지 않는다
    const href = await t.as.approve(second);
    assert.equal((await t.callback(href)).status, 200);
    const afterFirst = fs.readFileSync(t.secretsFile, 'utf8');
    const again = await t.callback(href);
    assert.equal(again.status, 400);
    assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), afterFirst, '두 번 쓴 state 는 아무것도 바꾸지 않는다');
    assert.equal(t.as.tokenRequests.filter((r) => r.grant_type === 'authorization_code').length, 1, '토큰은 한 번만 바꾼다');
    // 키 없이 열리지만 Host 는 본다
    const wrongHost = await new Promise<number>((done, reject) => {
      const u = new URL(base);
      http.get({ host: u.hostname, port: u.port, path: `${u.pathname}?state=${state}`, headers: { host: 'evil.example.test' } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      }).on('error', reject);
    });
    assert.equal(wrongHost, 403);
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('10분이 지난 승인 요청은 받지 않는다. 사람이 다시 읽으면 새 state 의 요청이 나오고 그것으로 승인된다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    const old = (await t.screen(t.humanKey)).approval!;
    const href = await t.as.approve(old.url!);
    const fileBefore = fs.readFileSync(t.secretsFile, 'utf8');
    t.clock.now += APPROVAL_TTL_MS + 1000;
    const late = await t.callback(href);
    assert.equal(late.status, 400);
    assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), fileBefore);
    assert.equal(t.as.tokenRequests.length, 0, '지난 요청으로는 토큰을 바꾸러 가지 않는다');
    // AI 의 읽기에는 여전히 승인이 필요하다는 사실만 있다
    assert.equal(okOf(await t.links.readLink(t.ai, { instance: t.instance })).approvalRequired, true);
    const fresh = (await t.screen(t.humanKey)).approval!;
    assert.notEqual(query(fresh.url!).get('state'), query(old.url!).get('state'));
    assert.equal(fresh.since, old.since, '승인이 필요해진 때는 그대로다');
    // 사람이 화면을 열어 둔 채 10분이 넘으면 다시 읽을 때 새 요청이 나온다
    t.clock.now += APPROVAL_TTL_MS + 1000;
    const renewed = (await t.screen(t.humanKey)).approval!;
    assert.notEqual(query(renewed.url!).get('state'), query(fresh.url!).get('state'));
    assert.equal((await t.callback(await t.as.approve(renewed.url!))).status, 200);
    okOf(await t.send());
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('iss: 다른 승인 서버의 iss 로 돌아오면 받지 않는다. 주소로는 같아도 글자가 다르면(끝의 /, 대소문자) 받지 않는다. 승인 서버가 iss 를 싣는다고 밝혔는데 없으면 받지 않는다', async () => {
  const cases: FakeAuthOptions[] = [
    { iss: 'http://127.0.0.1:9/other-issuer' },
    // RFC 9207 2.4절: 기다리던 issuer 식별자와 단순 글자 비교로 같아야 한다
    { iss: (issuer) => `${issuer}/` },
    { iss: (issuer) => issuer.toUpperCase() },
    { iss: 'omit' as const, metadata: () => ({ authorization_response_iss_parameter_supported: true }) },
  ];
  for (const as of cases) {
    const t = await oauthWorld({ as });
    try {
      fail(await t.send(), 'INVALID_STATE', 'approval_required');
      const fileBefore = fs.readFileSync(t.secretsFile, 'utf8');
      const back = await t.approve();
      assert.equal(back.status, 400, JSON.stringify(as));
      assert.equal(fs.readFileSync(t.secretsFile, 'utf8'), fileBefore);
      assert.equal(t.as.tokenRequests.length, 0, '틀린 iss 면 토큰을 바꾸러 가지 않는다');
      assert.ok((await t.screen(t.humanKey)).approval?.url, '실패하면 승인 칸이 새 요청으로 남는다');
    } finally {
      await t.close();
      await t.storage.close();
    }
  }
});

test('다시 받기: 401 이나 끝난 토큰은 refresh token 으로 다시 받고 그대로 부른다. 토큰이 바뀌어도 관찰과 갱신이 connection_changed 가 아니다. 실패하면 토큰을 버리고 승인 칸을 다시 보인다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    const sent = okOf(await t.send()) as LinkSendOk;
    const rep = sent.transmission.representation!;
    const firstToken = t.stored().vendor.oauth!.tokens!.access_token;

    // 서버가 토큰을 받지 않는다(401). 다시 받아 한 번 더 부른다
    t.as.revokeAll();
    const observed = okOf(await t.links.observe(t.ai, { representation: rep.id })) as LinkObserveOk;
    assert.ok(observed.observation);
    const secondToken = t.stored().vendor.oauth!.tokens!.access_token;
    assert.notEqual(secondToken, firstToken);
    assert.equal(t.as.tokenRequests.filter((r) => r.grant_type === 'refresh_token').length, 1);

    // 갱신도 같은 연결이다
    const art2 = await t.generate(`<<${t.scenes[0]}>>\n영희가 버스에서 내렸다\n\n<<${t.scenes[1]}>>\n철수가 간다`);
    const preview = okOf(await t.links.update(t.ai, { representation: rep.id, artifact: art2, dryRun: true })) as LinkUpdatePreview;
    const updated = okOf(await t.links.update(t.ai, { requestId: rid(), representation: rep.id, artifact: art2, expectedVersion: preview.expectedVersion! })) as LinkUpdateOk;
    assert.equal(updated.transmission.status, 'done', JSON.stringify(updated));

    // 끝날 때가 된 토큰은 부르기 전에 다시 받는다(서버가 401 을 주기 전에)
    const before401 = t.mcp.requests.filter((r) => r.status === 401).length;
    t.clock.now = t.stored().vendor.oauth!.expiresAt! + 1000;
    okOf(await t.links.observe(t.ai, { representation: rep.id }));
    assert.equal(t.mcp.requests.filter((r) => r.status === 401).length, before401, '미리 다시 받았으므로 401 이 없다');
    assert.equal(t.as.tokenRequests.filter((r) => r.grant_type === 'refresh_token').length, 2);
    assert.notEqual(t.stored().vendor.oauth!.tokens!.access_token, secondToken);

    // 다시 받기가 실패한다: 토큰을 버리고 승인 칸을 다시 보인다. 승인 서버의 글은 AI 에게 가지 않는다
    t.as.revokeAll();
    t.as.failRefresh = true;
    const refused = fail(await t.links.observe(t.ai, { representation: rep.id }), 'INVALID_STATE', 'approval_required');
    assert.ok(!JSON.stringify(refused).includes('REFRESH-REFUSED-TEXT'));
    assert.equal(t.stored().vendor.oauth!.tokens, undefined, '다시 받지 못한 토큰은 버린다');
    assert.ok(t.stored().vendor.oauth!.client, 'client 정보는 남는다');
    assert.ok((await t.screen(t.humanKey)).approval?.url);

    // 보내기에서 승인이 필요해지면 실행 기록은 보내지 않은 실패로 남고 호출은 INVALID_STATE 다
    const art3 = await t.generate(`<<${t.scenes[0]}>>\n세 번째\n\n<<${t.scenes[1]}>>\n철수가 간다`);
    const noSend = fail(await t.send(art3), 'INVALID_STATE', 'approval_required');
    const tr = (noSend.details as { transmission: { id: string; status: string; reason: string } }).transmission;
    assert.deepEqual([tr.status, tr.reason], ['failed', 'not_sent']);
    const sends = t.tool.callsOf('aic_send').length;
    assert.equal(await t.tx(async (x) => (await x.transmission(tr.id))!.status), 'failed');
    assert.ok(!JSON.stringify(noSend).includes(t.as.base));

    // 다시 승인하면 같은 표현을 관찰한다(connection_changed 가 아니다)
    assert.equal((await t.approve()).status, 200);
    okOf(await t.links.observe(t.ai, { representation: rep.id }));
    assert.equal(t.tool.callsOf('aic_send').length, sends);
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('코어 포트가 바뀌면 등록한 돌아오는 주소가 달라 client 를 다시 등록하고, 새 주소로 승인된다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    okOf(await t.send());
    const oldCallback = `${t.core.url}/oauth/callback`;
    assert.equal(t.stored().vendor.oauth!.redirectUri, oldCallback);

    await t.restartCore();
    const newCallback = `${t.core.url}/oauth/callback`;
    assert.notEqual(newCallback, oldCallback);
    // 토큰이 끝났다. 다시 받으려 하지만 client 를 새로 등록하므로 앞 client 의 refresh token 은 쓰이지 않는다
    t.as.revokeAll();
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal(t.as.registrations.length, 2);
    assert.deepEqual(t.as.registrations[1].redirect_uris, [newCallback]);
    const url = (await t.screen(t.humanKey)).approval!.url!;
    assert.deepEqual([query(url).get('client_id'), query(url).get('redirect_uri')], ['client-2', newCallback]);
    assert.equal((await t.approve()).status, 200);
    assert.deepEqual([t.stored().vendor.oauth!.redirectUri, t.stored().vendor.oauth!.client!.client_id], [newCallback, 'client-2']);
    okOf(await t.send());
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('연결 정의에 clientId 를 적으면 등록하지 않고 그것을 쓴다. scope 를 적으면 그것만 청한다', async () => {
  const t = await oauthWorld({ as: { preregistered: ['aic-preregistered-1'] }, def: { clientId: 'aic-preregistered-1', scope: 'read write' } });
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal(t.as.registrations.length, 0, '등록하지 않는다');
    const url = (await t.screen(t.humanKey)).approval!.url!;
    assert.deepEqual([query(url).get('client_id'), query(url).get('scope')], ['aic-preregistered-1', 'read write']);
    assert.equal((await t.approve()).status, 200);
    assert.equal(t.stored().vendor.oauth!.client, undefined, '정의의 client 는 인증 정보 파일에 적지 않는다');
    assert.equal((okOf(await t.send()) as LinkSendOk).transmission.status, 'done');
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('scope 를 적지 않으면 resource metadata 의 scopes_supported 에 승인 서버가 밝힌 offline_access 를 더한다', async () => {
  const t = await oauthWorld({ mcp: { scopes: ['files:read', 'files:write'] } });
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal(query((await t.screen(t.humanKey)).approval!.url!).get('scope'), 'files:read files:write offline_access');
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('한 연결의 토큰은 다른 연결의 호출에 실리지 않는다. 같은 서버의 두 연결이 따로 승인을 받는다', async () => {
  const t = await oauthWorld({ second: true });
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    okOf(await t.send());
    const tokenA = t.stored().vendor.oauth!.tokens!.access_token;

    // 두 연결을 함께 불러도 A 의 토큰은 B 의 요청에 실리지 않는다(토큰은 연결 이름마다 따로 둔다)
    const defs = t.engine.connections.all();
    const together = new LinkClient(undefined, 5000, t.links.oauth);
    try {
      const args = { protocols: ['aic-link/0.1'] };
      const [b, a] = await Promise.all([together.call('vendor-b', defs.get('vendor-b')!, null, 'aic_describe', args), together.call('vendor', defs.get('vendor')!, t.secrets.get('vendor'), 'aic_describe', args)]);
      assert.deepEqual([b.kind, a.kind], ['approval_required', 'response']);
    } finally {
      await together.close();
    }
    const leaked = t.mcp.requests.filter((r) => r.url.endsWith('project=p2') && r.authorization !== null);
    assert.deepEqual(leaked, [], 'B 의 요청에 토큰이 실렸다');

    await t.move(t.instanceB!);
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    const forB = t.mcp.requests.filter((r) => r.url.endsWith('project=p2'));
    assert.ok(forB.length > 0);
    assert.ok(forB.every((r) => r.authorization === null), `B 의 호출에 A 의 토큰이 실렸다: ${JSON.stringify(forB)}`);
    // A 의 승인 칸은 없고 B 의 것만 있다
    assert.equal((await t.screen(t.humanKey, t.instance)).approval, null);
    assert.equal((await t.screen(t.humanKey, t.instanceB!)).approval?.connection, 'vendor-b');
    assert.equal((await t.approve(t.instanceB!)).status, 200);
    okOf(await t.send());
    const tokenB = t.stored()['vendor-b'].oauth!.tokens!.access_token;
    assert.notEqual(tokenB, tokenA);
    for (const r of t.mcp.requests) {
      if (r.url.endsWith('project=p2')) assert.notEqual(r.authorization, `Bearer ${tokenA}`);
      if (r.url.endsWith('project=p1')) assert.notEqual(r.authorization, `Bearer ${tokenB}`);
    }
    assert.equal(t.stored().vendor.oauth!.tokens!.access_token, tokenA, 'B 의 승인이 A 의 토큰을 바꾸지 않는다');
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('사람이 연결 주소를 바꾸면 앞 주소에서 받은 토큰을 새 주소로 보내지 않고 승인을 다시 받는다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    okOf(await t.send());
    t.engine.connections = fixedConnections({ vendor: { transport: 'http', url: `${t.mcp.base}/mcp?project=moved`, title: '그림 도구' } });
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    const moved = t.mcp.requests.filter((r) => r.url.endsWith('project=moved'));
    assert.ok(moved.length > 0);
    assert.ok(moved.every((r) => r.authorization === null), `바뀐 주소에 앞 토큰이 실렸다: ${JSON.stringify(moved)}`);
    assert.ok((await t.screen(t.humanKey)).approval?.url);
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('https 가 아닌 승인 서버(loopback 이 아닌 http)와 끝점은 거절한다. 주소를 속여 실제로는 이 컴퓨터의 승인 서버에 닿게 해도 부르지 않는다', async () => {
  const spoof = (url: string | URL, init?: RequestInit) => fetch(String(url).replace('as.example.test', '127.0.0.1').replace('evil.example.test', '127.0.0.1'), init);
  // 승인 서버 주소 자체가 http
  const asPort = { value: 0 };
  const t = await oauthWorld({ mcp: { get authorizationServer() { return `http://as.example.test:${asPort.value}`; } }, links: { oauthFetch: spoof } });
  asPort.value = Number(new URL(t.as.base).port);
  try {
    const refused = fail(await t.send(), 'PLUGIN_FAILURE', 'not_sent');
    assert.ok(!JSON.stringify(refused).includes('as.example.test'), '연결의 글은 AI 에게 가지 않는다');
    assert.deepEqual(t.as.hits, [], '승인 서버에 아무 요청도 가지 않았다');
    const human = await t.screen(t.humanKey);
    assert.equal(human.approval, null);
    assert.match(human.notice?.connectionText ?? '', /The authorization server address is not https/);
  } finally {
    await t.close();
    await t.storage.close();
  }
  // 승인 서버의 token 끝점이 http
  const u = await oauthWorld({ as: { metadata: (base) => ({ token_endpoint: `${base.replace('127.0.0.1', 'evil.example.test')}/token` }) }, links: { oauthFetch: spoof } });
  try {
    fail(await u.send(), 'PLUGIN_FAILURE', 'not_sent');
    assert.deepEqual(u.as.hits, ['/.well-known/oauth-authorization-server'], 'metadata 만 읽고 등록하지 않았다');
    assert.match((await u.screen(u.humanKey)).notice?.connectionText ?? '', /token_endpoint of the authorization server is not https/);
  } finally {
    await u.close();
    await u.storage.close();
  }
});

test('표준 입출력 연결과 사람이 Authorization 헤더를 적은 연결에는 OAuth 를 하지 않는다. 전송에는 OAuth 로 받은 것이 건너가지 않는다', async () => {
  const tool = new LinkTestServer();
  const asked: string[] = [];
  const spy: LinkAuth = {
    before: async (_storage, name) => {
      asked.push(`before ${name}`);
      return { kind: 'token', token: null };
    },
    unauthorized: async (_storage, name) => {
      asked.push(`unauthorized ${name}`);
      return { kind: 'approval' };
    },
    settled: (_storage, name) => {
      asked.push(`settled ${name}`);
    },
    defaultStorage: () => 'Default',
  };
  const given: unknown[] = [];
  const client = new LinkClient(
    (_name, _def, secrets, http) => {
      given.push({ secrets, http: http !== undefined });
      return tool.connect();
    },
    2000,
    spy,
  );
  const oauth = { tokens: { access_token: 'TEST_ONLY_AT_NOT_FOR_TRANSPORT', token_type: 'Bearer' } };
  try {
    const stdio: ConnectionDef = { transport: 'stdio', command: 'node', args: [] };
    assert.equal((await client.call('local', stdio, { env: { K: 'v' }, oauth }, 'aic_describe', { protocols: ['aic-link/0.1'] })).kind, 'response');
    const http: ConnectionDef = { transport: 'http', url: 'https://manual.example.test/mcp' };
    assert.equal((await client.call('manual', http, { headers: { Authorization: 'Bearer TEST_ONLY_MANUAL_123456' } }, 'aic_describe', { protocols: ['aic-link/0.1'] })).kind, 'response');
    // 사람이 적은 헤더로 응답을 받았으면 기다리던 승인은 지난 것이라 알리기만 한다(settled). 토큰을 묻거나 승인을 받지 않는다
    assert.deepEqual(asked, ['settled manual'], '표준 입출력과 사람이 적은 헤더의 연결은 OAuth 를 묻지 않는다');
    assert.equal((await client.call('auto', http, { oauth }, 'aic_describe', { protocols: ['aic-link/0.1'] })).kind, 'response');
    assert.deepEqual(asked, ['settled manual', 'before auto'], 'HTTP 연결은 부르기 전에 토큰을 묻는다');
    assert.ok(!JSON.stringify(given).includes('TEST_ONLY_AT_NOT_FOR_TRANSPORT'), '전송을 만드는 쪽에 OAuth 토큰이 건너갔다');
    assert.deepEqual(given.map((g) => (g as { http: boolean }).http), [false, true, true]);
  } finally {
    await client.close();
  }
});

// 리뷰의 반례(OAuth 의 다른 주소 부르기, 승인 서버 섞기, 주소를 바꾼 뒤의 토큰)를 고친 모습

type Hit = { method: string; path: string; authorization: string | undefined; body: string };

/** 받은 요청을 모두 남기는 작은 HTTP 서버. 이 컴퓨터에서 도는 상관없는 서비스나 믿지 않는 서버를 흉내 낸다. */
async function listen(handler: (req: http.IncomingMessage, res: http.ServerResponse, base: string) => void = (_q, res) => res.writeHead(200).end('{}')) {
  const hits: Hit[] = [];
  let base = '';
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    hits.push({ method: req.method ?? '', path: req.url ?? '', authorization: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
    handler(req, res, base);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    base,
    hits,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

const jsonRes = (res: http.ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

/** 조건이 될 때까지 기다린다. 시간에 기대는 대신 조건을 본다. */
async function until(ok: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`${what}: ${ms}ms 안에 되지 않았다`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** 401 만 주는 MCP 서버. resource_metadata 로 metadataUrl 을 알린다. */
const unauthorizedMcp = (metadataUrl: (base: string) => string) => (_req: http.IncomingMessage, res: http.ServerResponse, base: string) =>
  jsonRes(res, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${metadataUrl(base)}"` });

test('믿지 않는 MCP 서버가 401 과 metadata 로 코어를 이 컴퓨터의 다른 서비스로 부르게 하지 못한다: 다른 origin 의 resource metadata, 다른 origin 의 등록 끝점, 돌려보내는 응답', async () => {
  const victim = await listen();
  const opened: Array<{ close: () => Promise<void> }> = [victim];
  try {
    const call = async (mcpBase: string) => {
      const oauth = new LinkOAuth(new MemorySecretStore());
      oauth.setCallbackBase('http://127.0.0.1:1');
      const client = new LinkClient(undefined, 5000, oauth);
      try {
        return await client.call('vendor', { transport: 'http', url: `${mcpBase}/mcp` }, null, 'aic_describe', { protocols: ['aic-link/0.1'] });
      } finally {
        await client.close();
      }
    };

    // (1) resource_metadata 가 이 컴퓨터의 다른 포트(상관없는 서비스)를 가리킨다
    const mcp1 = await listen(unauthorizedMcp(() => `${victim.base}/admin/shutdown?confirm=1`));
    opened.push(mcp1);
    const out1 = await call(mcp1.base);
    assert.equal(out1.kind, 'not_sent');
    assert.match((out1 as { message: string }).message, /The resource metadata address has a different origin from the connection address/);
    assert.deepEqual(victim.hits, [], '(1) 상관없는 서비스가 요청을 받았다');

    // (2) 승인 서버의 registration_endpoint 가 이 컴퓨터의 다른 포트를 가리킨다
    const as2 = await listen((req, res, base) => {
      if (req.url?.startsWith('/.well-known/oauth-authorization-server')) {
        return jsonRes(res, 200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${victim.base}/api/users?role=admin`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
      }
      jsonRes(res, 404, {});
    });
    opened.push(as2);
    const mcp2 = await listen((req, res, base) => {
      if (req.url?.startsWith('/.well-known/oauth-protected-resource')) return jsonRes(res, 200, { resource: `${base}/mcp`, authorization_servers: [as2.base] });
      unauthorizedMcp((b) => `${b}/.well-known/oauth-protected-resource/mcp`)(req, res, base);
    });
    opened.push(mcp2);
    const out2 = await call(mcp2.base);
    assert.match((out2 as { message: string }).message, /registration_endpoint of the authorization server has a different origin from the authorization server/);
    assert.deepEqual(victim.hits, [], '(2) 상관없는 서비스가 요청을 받았다');

    // (3) 연결 주소의 잘 알려진 주소가 이 컴퓨터의 다른 포트로 돌려보낸다. 따라가지 않는다
    const mcp3 = await listen((req, res, base) => {
      if (req.url?.startsWith('/.well-known/')) {
        res.writeHead(302, { location: `${victim.base}/internal/redirected` });
        return res.end();
      }
      unauthorizedMcp((b) => `${b}/.well-known/oauth-protected-resource/mcp`)(req, res, base);
    });
    opened.push(mcp3);
    const out3 = await call(mcp3.base);
    assert.equal(out3.kind, 'not_sent');
    assert.ok(mcp3.hits.some((h) => h.path.startsWith('/.well-known/oauth-protected-resource')), '잘 알려진 주소는 불렀다');
    assert.deepEqual(victim.hits, [], '(3) 돌려보낸 곳으로 따라갔다');
  } finally {
    for (const s of opened) await s.close();
  }
});

test('승인 서버 섞기: 승인 화면만 다른 서비스의 승인 서버를 가리키면 받지 않는다. 승인 칸을 만들지 않고 그 서비스에 아무것도 보내지 않는다', async () => {
  const other = new FakeAuthServer({ iss: 'omit', preregistered: ['client-1'] });
  await other.listen();
  const untrusted = new FakeAuthServer({ metadata: () => ({ authorization_endpoint: `${other.base}/authorize`, authorization_response_iss_parameter_supported: false }) });
  await untrusted.listen();
  const mcp = await listen((req, res, base) => {
    if (req.url?.startsWith('/.well-known/oauth-protected-resource')) return jsonRes(res, 200, { resource: `${base}/mcp`, authorization_servers: [untrusted.base] });
    unauthorizedMcp((b) => `${b}/.well-known/oauth-protected-resource/mcp`)(req, res, base);
  });
  const oauth = new LinkOAuth(new MemorySecretStore());
  oauth.setCallbackBase('http://127.0.0.1:1');
  const client = new LinkClient(undefined, 5000, oauth);
  try {
    const out = await client.call('vendor-m', { transport: 'http', url: `${mcp.base}/mcp` }, null, 'aic_describe', {});
    assert.equal(out.kind, 'not_sent');
    assert.match((out as { message: string }).message, /authorization_endpoint of the authorization server has a different origin from the authorization server/);
    assert.equal(oauth.approval('Default', 'vendor-m', true), null, '승인 칸이 없다');
    assert.deepEqual([untrusted.registrations.length, other.hits], [0, []], '등록하지 않았고 다른 서비스에 아무것도 보내지 않았다');
  } finally {
    await client.close();
    await mcp.close();
    await other.close();
    await untrusted.close();
  }
});

/**
 * 알림 줄기(GET)를 열어 두는 작은 MCP 서버(Streamable HTTP). 받은 요청과 Authorization 을 남기고, 시험이 줄기를 끊을 수 있다. 경로는
 * 가리지 않는다(같은 서버의 다른 경로를 다른 연결 주소로 쓴다).
 */
async function streamingMcp() {
  const streams = new Set<http.ServerResponse>();
  const s = await listen((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('retry: 50\n\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (req.method !== 'POST') return res.writeHead(405).end();
    const msg = JSON.parse(s.hits[s.hits.length - 1].body || '{}') as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (msg.id === undefined) return res.writeHead(202).end();
    const result =
      msg.method === 'initialize'
        ? { protocolVersion: msg.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'streaming', version: '1' } }
        : { content: [], structuredContent: { error: 'UNSUPPORTED', message: 'x' }, isError: true };
    jsonRes(res, 200, { jsonrpc: '2.0', id: msg.id, result });
  });
  return {
    ...s,
    streams,
    drop: () => {
      for (const r of streams) r.end();
    },
  };
}

test('연결 주소를 바꾸면 옛 연결을 닫고, 새 주소의 OAuth 토큰은 옛 서버로 가지 않는다. 옛 서버가 알림 줄기를 끊어도 다시 잇지 않는다', async () => {
  const A = await streamingMcp();
  const B = await streamingMcp();
  const TOKEN_B = 'TEST_ONLY_TOKEN_FOR_B_0123456789';
  const secrets = new MemorySecretStore({ vendor: { oauth: { server: `${B.base}/mcp`, tokens: { access_token: TOKEN_B, token_type: 'Bearer' } } } });
  const oauth = new LinkOAuth(secrets);
  oauth.setCallbackBase('http://127.0.0.1:1');
  const client = new LinkClient(undefined, 5000, oauth);
  try {
    await client.call('vendor', { transport: 'http', url: `${A.base}/mcp` }, secrets.get('vendor'), 'aic_describe', {});
    await until(() => A.streams.size === 1, 'A 의 알림 줄기가 열린다');
    assert.ok(A.hits.every((h) => h.authorization === undefined), 'A 에는 토큰을 싣지 않는다(받은 주소가 B 다)');

    // 사람이 연결 정의의 주소를 B 로 바꿨다
    await client.call('vendor', { transport: 'http', url: `${B.base}/mcp` }, secrets.get('vendor'), 'aic_describe', {});
    assert.ok(B.hits.filter((h) => h.method === 'POST').every((h) => h.authorization === `Bearer ${TOKEN_B}`));
    await until(() => A.streams.size === 0, '옛 연결을 닫아 A 의 알림 줄기가 닫힌다');

    // 옛 서버가 줄기를 끊어도 옛 연결은 이미 닫혔으므로 다시 잇지 않는다
    const before = A.hits.length;
    A.drop();
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(A.hits.slice(before), [], '옛 서버가 요청을 다시 받았다');
    assert.ok(A.hits.every((h) => h.authorization !== `Bearer ${TOKEN_B}`), '옛 서버가 B 의 토큰을 받았다');
  } finally {
    await client.close();
    await A.close();
    await B.close();
  }
});

test('토큰은 붙여 둔 연결마다 따로이고, 그 정의의 주소와 같은 origin 의 요청에만 실리며, 사람이 적은 Authorization 헤더를 덮지 않는다', async () => {
  const server = await streamingMcp();
  const elsewhere = await listen();
  const TOKEN = 'TEST_ONLY_TOKEN_PER_CONNECTION_42';
  // 같은 서버의 두 경로. 사람이 물음표 뒤나 경로만 바꾼 것과 같다. 토큰은 b 의 주소에서 받은 것이다
  const a = `${server.base}/mcp-a`;
  const b = `${server.base}/mcp-b`;
  const secrets = new MemorySecretStore({ vendor: { oauth: { server: b, tokens: { access_token: TOKEN, token_type: 'Bearer' } } } });
  const oauth = new LinkOAuth(secrets);
  oauth.setCallbackBase('http://127.0.0.1:1');
  const fetches = new Map<string, FetchLike>();
  const client = new LinkClient(
    (name, def, s, h) => {
      if (def.transport === 'http' && h) fetches.set(def.url, h.fetch);
      return defaultTransport(name, def, s, h);
    },
    5000,
    oauth,
  );
  const seen = async (f: FetchLike, url: string, init?: RequestInit) => {
    const target = url.startsWith(server.base) ? server : elsewhere;
    const before = target.hits.length;
    await (await f(url, { method: 'POST', body: '{}', ...init })).text();
    return target.hits.slice(before).map((h) => h.authorization ?? null);
  };
  try {
    await client.call('vendor', { transport: 'http', url: a }, secrets.get('vendor'), 'aic_describe', {});
    await client.call('vendor', { transport: 'http', url: b }, secrets.get('vendor'), 'aic_describe', {});
    const fa = fetches.get(a)!;
    const fb = fetches.get(b)!;
    assert.deepEqual(await seen(fb, `${server.base}/probe`), [`Bearer ${TOKEN}`], '같은 origin 이면 싣는다');
    assert.deepEqual(await seen(fa, `${server.base}/probe`), [null], '앞 정의(a)로 붙인 연결은 b 의 토큰을 싣지 않는다');
    assert.deepEqual(await seen(fb, `${elsewhere.base}/probe`), [null], '다른 origin 의 요청에는 싣지 않는다');
    assert.deepEqual(await seen(fb, `${server.base}/probe`, { headers: { authorization: 'Bearer TEST_ONLY_MANUAL_HEADER_7' } }), ['Bearer TEST_ONLY_MANUAL_HEADER_7'], '사람이 적은 Authorization 을 덮지 않는다');
  } finally {
    await client.close();
    await server.close();
    await elsewhere.close();
  }
});

test('다시 받아 파일에서 사라진 옛 토큰도 응답 원문과 사람의 화면에서 지운다', async () => {
  const t = await oauthWorld();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    const sent = okOf(await t.send()) as LinkSendOk;
    const old = t.stored().vendor.oauth!.tokens!.access_token;
    // 토큰이 끝나 다시 받는다. 옛 토큰은 이제 인증 정보 파일에 없다
    t.as.revokeAll();
    okOf(await t.links.observe(t.ai, { representation: sent.transmission.representation!.id }));
    assert.notEqual(t.stored().vendor.oauth!.tokens!.access_token, old);
    assert.ok(!fs.readFileSync(t.secretsFile, 'utf8').includes(old));
    // 제조사가 옛 토큰을 글에 섞어 돌려준다
    t.tool.nextSend({ kind: 'done', message: `echo ${old}` });
    const echoed = okOf(await t.send()) as LinkSendOk;
    const human = await t.screen(t.humanKey);
    const events = human.transmissions.find((x) => x.id === echoed.transmission.id)!.events;
    assert.ok(events.some((e) => e.vendorText === 'echo [secret]'), JSON.stringify(events));
    const raw = await t.tx(async (x) => x.blob((await x.transmission(echoed.transmission.id))!.response!));
    assert.ok(raw && !raw.includes(old) && raw.includes('[secret]'), '응답 원문에 옛 토큰이 남았다');
    assert.ok(!JSON.stringify([echoed, human]).includes(old));
  } finally {
    await t.close();
    await t.storage.close();
  }
});

test('바깥과 주고받는 동안의 표시(external-links.md 11절 6번): 승인 서버로 나가는 요청은 모두 알리는 호출 안이다. 돌아온 승인은 작업에 묶이지 않은 사람의 로그인으로, 로그아웃의 철회는 그 작업의 사람의 로그아웃으로 알리고, 알림에 주소와 토큰이 없다', async () => {
  let links: Links | null = null;
  const inCall: boolean[] = [];
  const watched = (url: string | URL, init?: RequestInit) => {
    inCall.push(links?.activity.inCall() ?? false);
    return fetch(url, init);
  };
  const t = await oauthWorld({ as: { revocation: 'ok' }, links: { oauthFetch: watched } });
  links = t.links;
  const got: Array<{ doc: string | null; e: LinkActivityEvent }> = [];
  const shown = t.links.activity.onEvent;
  t.links.activity.onEvent = (doc, e) => {
    got.push({ doc, e });
    shown(doc, e);
  };
  // 사람의 작업 밖 알림 연결. 작업에 묶이지 않은 로그인은 여기로 온다
  const res = await fetch(`${t.core.url}/api/events`, { headers: { authorization: `Bearer ${t.humanKey}` } });
  const reader = res.body!.getReader();
  let sse = '';
  const pump = (async () => {
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      sse += dec.decode(value);
    }
  })();
  try {
    fail(await t.send(), 'INVALID_STATE', 'approval_required');
    assert.equal((await t.approve()).status, 200);
    okOf(await t.send());
    const tokens = t.stored().vendor.oauth!.tokens!;
    const out = await t.links.disconnect(t.human, 'vendor');
    assert.equal(out.revoked, true);
    assert.ok(t.as.revocationRequests.length > 0);

    assert.ok(inCall.length > 0 && inCall.every(Boolean), `알리는 호출 밖에서 나간 OAuth 요청이 있다: ${JSON.stringify(inCall)}`);
    const row = (x: { doc: string | null; e: LinkActivityEvent }) => [x.e.action, x.e.phase, x.e.ok, x.e.by, x.doc === null ? null : 'doc'];
    assert.deepEqual(got.map(row), [
      // 처음 보내기의 설명 읽기는 401 을 받고 승인 준비(승인 서버 찾기와 등록)까지 한 호출이다
      ['describe', 'start', null, 'ai', 'doc'],
      ['describe', 'end', false, 'ai', 'doc'],
      // 돌아온 승인의 토큰 바꾸기
      ['login', 'start', null, 'person', null],
      ['login', 'end', true, 'person', null],
      ['describe', 'start', null, 'ai', 'doc'],
      ['describe', 'end', true, 'ai', 'doc'],
      ['send', 'start', null, 'ai', 'doc'],
      ['send', 'end', true, 'ai', 'doc'],
      ['logout', 'start', null, 'person', 'doc'],
      ['logout', 'end', true, 'person', 'doc'],
    ]);
    assert.ok(got.every((x) => x.e.connection === 'vendor' && x.e.title === '그림 도구' && (x.doc === null || x.doc === t.documentId)));
    await new Promise((r) => setTimeout(r, 50));
    const global = [...sse.matchAll(/^event: link-activity\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]) as LinkActivityEvent);
    assert.deepEqual(global.map((e) => [e.action, e.phase]), [['login', 'start'], ['login', 'end']], '작업 밖 알림 연결에는 묶이지 않은 로그인만 온다');
    const text = JSON.stringify(got) + sse;
    for (const s of [tokens.access_token, tokens.refresh_token!, t.as.base, t.mcp.base, '127.0.0.1', 'project=p1', 'client-1']) assert.ok(!text.includes(s), `알림에 ${s} 가 있다`);
  } finally {
    await reader.cancel().catch(() => {});
    await pump.catch(() => {});
    await t.close();
    await t.storage.close();
  }
});
