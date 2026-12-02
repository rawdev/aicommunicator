// OAuth 의 규칙 함수(032 31.6절). 승인 서버 주소로 받는 것, 승인 서버 식별자 견주기, 청할 scope 고르기, 그리고 승인 서버 찾기의 검사
// (resource metadata 의 https 와 origin, 승인 서버와 끝점의 호스트와 origin, issuer, PKCE S256, 돌려보내는 응답). 실제 흐름은
// tests/e2e/link-oauth.test.ts 가 가짜 승인 서버와 MCP 서버로 본다. 여기서는 바깥을 부르지 않고 fetch 와 호스트 풀이를 바꿔 끼운다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseScope, closedAddress, LinkOAuth, loopbackAddress, oauthUrlAllowed, sameIssuer, type HostResolver } from './oauth.ts';
import { MemorySecretStore, type HttpConnectionDef } from './connections.ts';

test('oauth: 승인 서버와 끝점은 https 만 받고, 시험을 위해 127.0.0.1 과 localhost 만 http 를 받는다', () => {
  for (const u of ['https://as.example.test', 'https://as.example.test:8443/tenant', 'http://127.0.0.1:9000/token', 'http://localhost:3000']) assert.equal(oauthUrlAllowed(u), true, u);
  for (const u of ['http://as.example.test', 'http://127.0.0.2:9000', 'http://localhost.example.test', 'http://[::ffff:127.0.0.1]', 'ftp://as.example.test', 'javascript:alert(1)', 'not a url', undefined]) {
    assert.equal(oauthUrlAllowed(u), false, String(u));
  }
});

test('oauth: 승인 서버 식별자는 글자가 정확히 같아야 한다. 주소로 고쳐 읽지 않고 끝의 / 차이도 다르다(RFC 8414 3.3절, RFC 9207 2.4절)', () => {
  assert.ok(sameIssuer('https://as.test', 'https://as.test'));
  assert.ok(sameIssuer('https://as.test/tenant/', 'https://as.test/tenant/'));
  assert.ok(!sameIssuer('https://as.test', 'https://as.test/'), '끝의 /');
  assert.ok(!sameIssuer('https://as.test/tenant/', 'https://as.test/tenant'), '끝의 /');
  assert.ok(!sameIssuer('https://AS.test/tenant', 'https://as.test/tenant'), '호스트의 대소문자');
  assert.ok(!sameIssuer('https://as.test:443', 'https://as.test'), '기본 포트');
  assert.ok(!sameIssuer('https://as.test', 'https://as.test.evil'));
  assert.ok(!sameIssuer('https://as.test/a', 'https://as.test/b'));
  assert.ok(!sameIssuer('http://as.test', 'https://as.test'));
});

test('oauth: scope 는 연결 정의, 401 의 scope, resource metadata 의 scopes_supported 차례이고 승인 서버가 밝힌 offline_access 를 더한다', () => {
  assert.equal(chooseScope('read write', 'admin', ['a'], ['offline_access']), 'read write', '정의의 scope 는 그대로 쓴다');
  assert.equal(chooseScope(undefined, 'admin', ['a'], ['offline_access']), 'admin offline_access');
  assert.equal(chooseScope(undefined, undefined, ['a', 'b'], ['offline_access', 'a']), 'a b offline_access');
  assert.equal(chooseScope(undefined, undefined, ['a', 'offline_access'], ['offline_access']), 'a offline_access', '두 번 넣지 않는다');
  assert.equal(chooseScope(undefined, undefined, undefined, ['offline_access']), 'offline_access');
  assert.equal(chooseScope(undefined, undefined, ['a'], ['read']), 'a');
  assert.equal(chooseScope(undefined, undefined, undefined, undefined), undefined, '아무것도 없으면 scope 를 보내지 않는다');
});

test('oauth: 바깥이 아닌 주소는 loopback, 사설, 링크 로컬, 고유 로컬, 0.0.0.0, IPv4 로 적은 IPv6 다', () => {
  for (const ip of ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::7f00:1']) {
    assert.equal(closedAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '192.169.0.1', '2001:4860:4860::8888', 'not-an-ip']) assert.equal(closedAddress(ip), false, ip);
  assert.ok(loopbackAddress('127.0.0.1') && loopbackAddress('::1') && !loopbackAddress('10.0.0.1'));
});

/** 바깥을 부르지 않는 OAuth 준비. routes 의 주소(물음표 앞)에 답하고, 받은 요청과 redirect 설정, 몸을 남긴다. */
function fakeOAuth(routes: Record<string, (init?: RequestInit) => Response>, hosts: Record<string, string[]> = {}, secrets = new MemorySecretStore()) {
  const calls: Array<{ url: string; redirect: RequestRedirect | undefined; method?: string; body?: string }> = [];
  const fetchFn = async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    calls.push({ url: `${u.origin}${u.pathname}`, redirect: init?.redirect, ...(init?.method === 'POST' && typeof init.body === 'string' ? { method: 'POST', body: init.body } : {}) });
    const route = routes[`${u.origin}${u.pathname}`];
    return route ? route(init) : new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const resolved: string[] = [];
  const resolve: HostResolver = async (host) => {
    resolved.push(host);
    const a = hosts[host];
    if (!a) throw new Error('ENOTFOUND');
    return a;
  };
  const oauth = new LinkOAuth(secrets, Date.now, fetchFn, resolve);
  oauth.setCallbackBase('http://127.0.0.1:5555');
  return { oauth, calls, resolved, secrets };
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const MCP = 'https://mcp.vendor.test';
const AS = 'https://as.vendor.test';
const DEF: HttpConnectionDef = { transport: 'http', url: `${MCP}/mcp` };
/** 로그인의 저장소(032 46절). 이 시험들은 저장소 하나다. */
const S = 'Default';
const PRM = `${MCP}/.well-known/oauth-protected-resource/mcp`;

/** 바른 승인 서버의 metadata. over 로 칸을 바꾼다. */
function asMeta(base: string, over: Record<string, unknown> = {}) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    ...over,
  };
}

/** resource metadata 와 승인 서버 metadata, 등록 끝점을 갖춘 길. */
function routesFor(as: string, meta: Record<string, unknown> = asMeta(as), mcp = MCP) {
  return {
    [`${mcp}/.well-known/oauth-protected-resource/mcp`]: json({ resource: `${mcp}/mcp`, authorization_servers: [as] }),
    [`${as}/.well-known/oauth-authorization-server`]: json(meta),
    [`${as}/register`]: json({ client_id: 'client-1', redirect_uris: ['http://127.0.0.1:5555/oauth/callback'], token_endpoint_auth_method: 'none' }, 201),
  };
}

test('oauth 찾기: 바깥의 승인 서버면 승인 칸을 만들고, 승인 화면의 호스트를 함께 싣는다. SDK 는 fetch 를 redirect manual 로 부른다', async () => {
  const { oauth, calls, resolved } = fakeOAuth(routesFor(AS), { 'as.vendor.test': ['93.184.216.34'] });
  const step = await oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false);
  assert.deepEqual(step, { kind: 'approval' });
  const view = oauth.approval(S, 'v', true)!;
  assert.ok(view.url?.startsWith(`${AS}/authorize?`), view.url);
  assert.equal(view.host, 'as.vendor.test');
  assert.deepEqual(Object.keys(oauth.approval(S, 'v', false)!).sort(), ['connection', 'since', 'storage'], 'AI 의 읽기에는 주소도 호스트도 없다');
  assert.equal(oauth.approval('Other', 'v', true), null, '다른 저장소의 승인 칸은 따로다');
  assert.deepEqual(resolved, ['as.vendor.test'], '연결 주소와 다른 origin 의 호스트만 풀어 본다');
  // 다른 origin 으로 돌려보내는 응답을 따라가지 않는 것은 SDK 가 한다(redirect manual 로 받고 같은 origin 만 따라간다). SDK 가 바뀌면 여기서 안다
  assert.ok(calls.length >= 3 && calls.every((c) => c.redirect === 'manual'), JSON.stringify(calls));
});

test('oauth 찾기: resource metadata 주소는 https 이고 연결 주소와 같은 origin 이어야 한다. 아니면 아무것도 부르지 않는다', async () => {
  for (const [url, why] of [
    [`http://mcp.vendor.test/.well-known/oauth-protected-resource/mcp`, /The resource metadata address is not https/],
    [`https://other.vendor.test/.well-known/oauth-protected-resource/mcp`, /The resource metadata address has a different origin from the connection address/],
    [`https://mcp.vendor.test:8443/.well-known/oauth-protected-resource/mcp`, /different origin/],
  ] as const) {
    const { oauth, calls } = fakeOAuth(routesFor(AS), { 'as.vendor.test': ['93.184.216.34'] });
    const step = await oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: url }, null, false);
    assert.equal(step.kind, 'failed', url);
    assert.match((step as { message: string }).message, why, url);
    assert.deepEqual(calls, [], `${url}: 아무것도 부르지 않았다`);
  }
});

test('oauth 찾기: 연결 주소가 이 컴퓨터가 아니면 승인 서버가 이 컴퓨터나 사설망을 가리키지 못한다(글자로 적은 IP, 풀어 나온 주소, IPv4 로 적은 IPv6)', async () => {
  const cases: Array<[string, Record<string, string[]>, RegExp]> = [
    ['https://as.vendor.test', { 'as.vendor.test': ['10.0.0.7'] }, /resolves to an address of this computer or a private network/],
    ['https://as.vendor.test', { 'as.vendor.test': ['93.184.216.34', 'fd00::5'] }, /resolves to an address of this computer or a private network/],
    ['https://as.vendor.test', {}, /Could not resolve the host of .* to an address/],
    ['https://169.254.169.254', {}, /points to an address of this computer or a private network/],
    ['https://192.168.0.10:8443', {}, /points to an address of this computer or a private network/],
    ['https://127.0.0.1:9443', {}, /points to this computer \(loopback\)/],
    ['https://localhost:9443', {}, /points to this computer \(loopback\)/],
    ['https://[::1]:9443', {}, /points to this computer \(loopback\)/],
    ['https://[::ffff:7f00:1]', {}, /this computer|private network/],
    ['https://[::ffff:10.0.0.1]', {}, /points to an address of this computer or a private network/],
  ];
  for (const [as, hosts, why] of cases) {
    const { oauth, calls } = fakeOAuth(routesFor(as), hosts);
    const step = await oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false);
    assert.equal(step.kind, 'failed', as);
    assert.match((step as { message: string }).message, why, as);
    assert.deepEqual(calls.map((c) => c.url), [PRM], `${as}: resource metadata 만 읽고 승인 서버를 부르지 않았다`);
  }
});

test('oauth 찾기: 연결 주소가 이 컴퓨터면 이 컴퓨터의 승인 서버를 받고, 사내망의 연결 주소와 같은 origin 의 승인 서버도 받는다. 다른 사설 호스트는 받지 않는다', async () => {
  const local = 'http://127.0.0.1:7001';
  const localAs = 'http://127.0.0.1:7002';
  const a = fakeOAuth(routesFor(localAs, asMeta(localAs), local));
  assert.deepEqual(await a.oauth.unauthorized(S, 'v', { transport: 'http', url: `${local}/mcp` }, {}, null, false), { kind: 'approval' });
  assert.deepEqual(a.resolved, [], 'loopback 연결은 풀어 보지 않는다');

  const intranet = 'https://10.1.2.3';
  const b = fakeOAuth(routesFor(intranet, asMeta(intranet), intranet));
  assert.deepEqual(await b.oauth.unauthorized(S, 'v', { transport: 'http', url: `${intranet}/mcp` }, {}, null, false), { kind: 'approval' }, '연결 주소와 같은 origin 은 사람이 정한 곳이다');
  const c = fakeOAuth(routesFor('https://10.1.2.4', asMeta('https://10.1.2.4'), intranet));
  const refused = await c.oauth.unauthorized(S, 'v', { transport: 'http', url: `${intranet}/mcp` }, {}, null, false);
  assert.match((refused as { message: string }).message, /points to an address of this computer or a private network/);
});

test('oauth 찾기: 승인 서버 metadata 의 issuer 는 그 주소와 같고, PKCE S256 을 밝히고, 모든 끝점은 https 이며 승인 서버와 같은 origin 이어야 한다. 아니면 등록하지 않는다', async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ issuer: `${AS}/other` }, /issuer in the authorization server metadata differs from its address/],
    // issuer 는 resource metadata 가 적은 승인 서버의 글자와 정확히 같아야 한다. 주소로는 같아도 받지 않는다
    [{ issuer: `${AS}/` }, /issuer in the authorization server metadata differs from its address/],
    [{ issuer: AS.toUpperCase() }, /issuer in the authorization server metadata differs from its address/],
    [{ issuer: `${AS}:443` }, /issuer in the authorization server metadata differs from its address/],
    [{ code_challenge_methods_supported: ['plain'] }, /did not state PKCE S256/],
    [{ code_challenge_methods_supported: undefined }, /did not state PKCE S256/],
    [{ authorization_endpoint: 'https://login.other-service.test/authorize' }, /authorization_endpoint of the authorization server has a different origin from the authorization server/],
    [{ token_endpoint: 'https://as.vendor.test:8443/token' }, /token_endpoint of the authorization server has a different origin from the authorization server/],
    [{ registration_endpoint: 'http://127.0.0.1:7271/api/users' }, /registration_endpoint of the authorization server has a different origin from the authorization server/],
    [{ revocation_endpoint: 'https://other.test/revoke' }, /revocation_endpoint of the authorization server has a different origin from the authorization server/],
    [{ token_endpoint: 'http://as.vendor.test/token' }, /token_endpoint of the authorization server is not https/],
  ];
  for (const [over, why] of cases) {
    const { oauth, calls } = fakeOAuth(routesFor(AS, asMeta(AS, over)), { 'as.vendor.test': ['93.184.216.34'] });
    const step = await oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false);
    assert.equal(step.kind, 'failed', JSON.stringify(over));
    assert.match((step as { message: string }).message, why, JSON.stringify(over));
    assert.ok(!calls.some((c) => c.url.endsWith('/register')), `${JSON.stringify(over)}: 등록하지 않았다`);
    assert.equal(oauth.approval(S, 'v', true), null, '승인 칸을 만들지 않았다');
  }
});

test('oauth 찾기: resource metadata 와 승인 서버 metadata 의 응답은 4MB 까지만 읽는다. 넘으면 승인 칸을 만들지 않고 사람에게 가는 글에 크기 한도를 적는다(032 31.10절)', async () => {
  const huge = () => new Response(JSON.stringify({ resource: `${MCP}/mcp`, authorization_servers: [AS], pad: 'x'.repeat(4 * 1024 * 1024) }), { headers: { 'content-type': 'application/json' } });
  const a = fakeOAuth({ ...routesFor(AS), [PRM]: huge }, { 'as.vendor.test': ['93.184.216.34'] });
  const step = await a.oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false);
  assert.equal(step.kind, 'failed');
  assert.match((step as { message: string }).message, /Stopped reading because the response went over the size limit of 4MB/);
  assert.equal(a.oauth.approval(S, 'v', true), null);
  const b = fakeOAuth({ ...routesFor(AS), [`${AS}/.well-known/oauth-authorization-server`]: () => new Response(JSON.stringify({ ...asMeta(AS), pad: 'y'.repeat(4 * 1024 * 1024) })) }, { 'as.vendor.test': ['93.184.216.34'] });
  const second = await b.oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false);
  assert.equal(second.kind, 'failed', JSON.stringify(second));
  assert.match((second as { message: string }).message, /size limit of 4MB/);
  assert.ok(!b.calls.some((c) => c.url.endsWith('/register')), '등록하지 않았다');
});

test('oauth 찾기: resource metadata 와 승인 서버 metadata 가 끝의 / 까지 같은 식별자를 쓰면 받는다', async () => {
  const id = `${AS}/`;
  const { oauth } = fakeOAuth(
    {
      [PRM]: json({ resource: `${MCP}/mcp`, authorization_servers: [id] }),
      [`${AS}/.well-known/oauth-authorization-server`]: json(asMeta(AS, { issuer: id })),
      [`${AS}/register`]: json({ client_id: 'client-1', redirect_uris: ['http://127.0.0.1:5555/oauth/callback'], token_endpoint_auth_method: 'none' }, 201),
    },
    { 'as.vendor.test': ['93.184.216.34'] },
  );
  assert.deepEqual(await oauth.unauthorized(S, 'v', DEF, { resourceMetadataUrl: PRM }, null, false), { kind: 'approval' });
});

// 로그인을 저장소마다(032 46절)

/** 저장소 s 의 로그인 하나. 토큰은 시험용 글자다. */
const login = (s: string, server = DEF.url) => ({ server, client: { client_id: `client-${s}` }, tokens: { access_token: `TEST_ONLY_AT_${s}_0123456789`, token_type: 'Bearer', refresh_token: `TEST_ONLY_RT_${s}_0123456789` } });

test('oauth 저장소: 옛 oauth 칸은 처음 읽을 때 기본 저장소의 것으로 옮기고 지운다. 기본 저장소의 이름은 코어가 정한 것이고, 이미 그 저장소의 로그인이 있으면 그것을 둔다', () => {
  const secrets = new MemorySecretStore({
    vendor: { headers: { 'X-Mine': 'mine-value-123456' }, oauth: login('old'), oauthByStorage: { Team: login('team') } },
    both: { oauth: login('old'), oauthByStorage: { 기본: login('kept') } },
    other: { headers: { 'X-Other': 'other-value-123456' } },
  });
  const oauth = new LinkOAuth(secrets);
  // 옛 목록에 사람이 붙인 "Default" 가 있으면 기본 저장소는 옛 이름 "기본" 이다(store/routing.ts 의 defaultStorageName)
  oauth.defaultStorage = () => '기본';
  assert.equal(oauth.stored('Default', 'vendor'), undefined, '다른 이름의 저장소로 옮기지 않는다');
  assert.deepEqual(secrets.get('vendor'), { headers: { 'X-Mine': 'mine-value-123456' }, oauthByStorage: { Team: login('team'), 기본: login('old') } }, '옛 칸을 지우고 기본 저장소의 칸에 옮겼다');
  assert.deepEqual(oauth.stored('기본', 'vendor'), login('old'));
  assert.deepEqual(oauth.stored('Team', 'vendor'), login('team'));
  assert.deepEqual(oauth.stored('기본', 'both'), login('kept'), '이미 있는 기본 저장소의 로그인을 덮지 않는다');
  assert.deepEqual(secrets.get('both'), { oauthByStorage: { 기본: login('kept') } });
  assert.deepEqual(secrets.get('other'), { headers: { 'X-Other': 'other-value-123456' } }, '로그인이 없는 연결은 그대로다');
  // 비밀값 지우기는 옮기기 전과 뒤 모두 모든 저장소의 토큰을 모은다
  for (const v of ['TEST_ONLY_AT_old_0123456789', 'TEST_ONLY_AT_team_0123456789', 'TEST_ONLY_RT_kept_0123456789']) assert.ok(secrets.values().includes(v), v);
});

test('oauth 저장소: 토큰은 (저장소, 연결)마다다. 다른 저장소의 로그인으로 넘어가지 않고, 한 저장소의 토큰을 다시 받거나 버려도 다른 저장소는 그대로다', async () => {
  const secrets = new MemorySecretStore({ v: { oauthByStorage: { A: login('A') } } });
  const oauth = new LinkOAuth(secrets);
  assert.deepEqual(await oauth.before('A', 'v', DEF), { kind: 'token', token: 'TEST_ONLY_AT_A_0123456789' });
  assert.deepEqual(await oauth.before('B', 'v', DEF), { kind: 'token', token: null }, 'B 는 토큰 없이 부른다');
  assert.equal(oauth.signedIn('A', 'v', DEF), true);
  assert.equal(oauth.signedIn('B', 'v', DEF), false);
  assert.equal(oauth.signedIn('A', 'v', { transport: 'http', url: 'https://moved.vendor.test/mcp' }), false, '주소가 바뀌면 그 토큰은 로그인이 아니다');
  oauth.update('B', 'v', () => login('B'));
  oauth.dropTokens('A', 'v');
  assert.deepEqual(secrets.get('v')!.oauthByStorage, { A: { server: DEF.url, client: { client_id: 'client-A' } }, B: login('B') });
});

test('oauth 저장소: 저장소를 잊으면 모든 연결에서 그 저장소의 로그인과 승인 대기를 지우고 다른 저장소는 그대로다(032 46.3절 3번)', async () => {
  const secrets = new MemorySecretStore({ v: { oauthByStorage: { A: login('A'), B: login('B') } }, w: { headers: { 'X-W': 'w-value-123456' }, oauthByStorage: { B: login('wB') } }, 'storage:B': { env: { DSN: 'postgresql://u@h/db' } } });
  const { oauth } = fakeOAuth(routesFor(AS), { 'as.vendor.test': ['93.184.216.34'] }, secrets);
  const changed: string[] = [];
  oauth.onChange = (storage, connection) => changed.push(`${storage}/${connection}`);
  // B 에서 연결 x 가 승인을 기다린다
  assert.deepEqual(await oauth.unauthorized('B', 'x', DEF, { resourceMetadataUrl: PRM }, null, false), { kind: 'approval' });
  assert.equal(oauth.required('B', 'x'), true);
  changed.length = 0;
  assert.deepEqual(oauth.forgetStorage('B').sort(), ['v', 'w', 'x']);
  assert.deepEqual(secrets.get('v'), { oauthByStorage: { A: login('A') } });
  assert.deepEqual(secrets.get('w'), { headers: { 'X-W': 'w-value-123456' } }, '남은 로그인이 없으면 칸이 없다. 사람이 적은 headers 는 그대로다');
  assert.deepEqual(secrets.get('storage:B'), { env: { DSN: 'postgresql://u@h/db' } }, '저장소의 접속 주소는 건드리지 않는다');
  assert.equal(oauth.required('B', 'x'), false);
  assert.deepEqual(changed.sort(), ['B/v', 'B/w', 'B/x']);
  assert.deepEqual(oauth.forgetStorage('B'), [], '다시 불러도 지울 것이 없다');
});

test('oauth 로그아웃: 그 (저장소, 연결)의 client 정보, 토큰, 승인 대기를 지우고, 승인 서버가 철회 끝점을 밝혔으면 다시 받는 토큰으로 한 번 부른다. 철회하지 못해도 이 컴퓨터의 로그인은 지운다', async () => {
  const revoke = `${AS}/revoke`;
  const ok = () => new Response('', { status: 200 });
  const secrets = new MemorySecretStore({ v: { headers: { 'X-Mine': 'mine-value-123456' }, oauthByStorage: { A: login('A'), B: login('B') } } });
  const a = fakeOAuth({ ...routesFor(AS, asMeta(AS, { revocation_endpoint: revoke })), [revoke]: ok }, { 'as.vendor.test': ['93.184.216.34'] }, secrets);
  assert.equal(await a.oauth.disconnect('A', 'v', DEF), true);
  assert.deepEqual(secrets.get('v'), { headers: { 'X-Mine': 'mine-value-123456' }, oauthByStorage: { B: login('B') } }, '다른 저장소와 사람이 적은 값은 그대로다');
  const sent = a.calls.filter((c) => c.url === revoke);
  assert.equal(sent.length, 1, '철회는 한 번이다');
  assert.equal(sent[0].redirect, 'manual', '토큰을 실은 요청은 돌려보내는 응답을 따라가지 않는다');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[0].body)), { token: 'TEST_ONLY_RT_A_0123456789', token_type_hint: 'refresh_token', client_id: 'client-A' });
  // 로그인이 없으면 철회하지 않고 같은 모양으로 끝난다
  const before = a.calls.length;
  assert.equal(await a.oauth.disconnect('A', 'v', DEF), false);
  assert.equal(a.calls.length, before, '로그인이 없으면 바깥을 부르지 않는다');

  // 철회 끝점이 실패하거나 다른 origin 이면 철회하지 못했다고 답하지만 로그인은 지운다
  for (const meta of [asMeta(AS, { revocation_endpoint: revoke }), asMeta(AS, { revocation_endpoint: 'https://other.vendor.test/revoke' }), asMeta(AS)]) {
    const s = new MemorySecretStore({ v: { oauthByStorage: { A: login('A') } } });
    const f = fakeOAuth({ ...routesFor(AS, meta), [revoke]: () => new Response('', { status: 503 }) }, { 'as.vendor.test': ['93.184.216.34'] }, s);
    assert.equal(await f.oauth.disconnect('A', 'v', DEF), false, JSON.stringify(meta));
    assert.equal(s.get('v')!.oauthByStorage, undefined, JSON.stringify(meta));
  }
  // 이 컴퓨터에 정의가 없거나 토큰을 받은 주소가 지금 주소와 다르면 철회하지 않는다(다른 서버에 토큰을 보내지 않는다)
  for (const def of [null, { ...DEF, url: 'https://moved.vendor.test/mcp' }]) {
    const s = new MemorySecretStore({ v: { oauthByStorage: { A: login('A') } } });
    const f = fakeOAuth({ ...routesFor(AS, asMeta(AS, { revocation_endpoint: revoke })), [revoke]: ok }, { 'as.vendor.test': ['93.184.216.34'] }, s);
    assert.equal(await f.oauth.disconnect('A', 'v', def), false);
    assert.deepEqual(f.calls, [], JSON.stringify(def));
    assert.equal(s.get('v')!.oauthByStorage, undefined);
  }
});
