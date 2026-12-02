// sol(Codex), b07634d의 경계 재현. 각 통과는 현재 결함이 재현됐다는 뜻이다.
// node --import tsx --test records/reviews/review032_c_checks.mts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '@aic/protocol';
import { fixedConnections, Generations, Links, MemorySecretStore, Switches, type LinksOptions, type ConnectionDef } from '../../packages/core/src/index.ts';
import { fixture } from '../../tests/fixtures/fixture-plugin.ts';
import { ok, world } from '../../tests/conformance/helpers.ts';
import { LinkTestServer } from '../../tests/fixtures/link-server.ts';

async function setup(options: Omit<LinksOptions, 'transports'> = {}) {
  const w = await world('sqlite::memory:', [fixture]);
  const a = new LinkTestServer({ support: { idempotentRequests: true, observe: true } });
  const b = new LinkTestServer({ support: { idempotentRequests: true, observe: true } });
  const defs: Record<string, ConnectionDef> = { vendor: { transport: 'http', url: 'http://a.test/mcp' } };
  w.engine.connections = fixedConnections(defs);
  const credentials: string[] = [];
  const links = new Links(w.engine, {
    timeoutMs: 1000,
    ...options,
    transports: async (_name, def, auth) => {
      credentials.push(auth?.headers?.Authorization ?? '');
      // 같은 URL이어도 인증된 계정마다 중복 방지 영역이 다르다는 공개 계약을 두 서버 상태로 흉내 낸다.
      const accountB = auth?.headers?.Authorization?.includes('ACCOUNT_B') ?? false;
      return (accountB || (def.transport === 'http' && def.url.includes('b.test')) ? b : a).connect();
    },
  });
  const gens = new Generations(w.engine, w.reads);
  const g = await gens.begin(w.ai, { requestId: 'gen', base: w.first, medium: 'text' });
  assert.ok(g.ok);
  const f = await gens.finish(w.ai, { generation: g.generation, body: '<<k1>>\n시험용 글' });
  assert.ok(f.ok);
  ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), connection: 'vendor' }));
  const sw = new Switches(w.engine);
  const p = await sw.propose(w.ai, { requestId: 'propose', base: await w.latest(), to: 'p2' });
  assert.ok(p.ok);
  const moved = await sw.act(w.human, { requestId: 'agree', base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
  assert.ok(moved.ok && moved.switched);
  const request = { requestId: 'send', artifact: f.artifact };
  const close = async () => { await links.close(); await w.storage.close(); };
  return { ...w, a, b, defs, links, request, credentials, close };
}

test('F1: 호출 뒤 저장 전에 인증 값을 바꾸면 그 호출에 사용한 옛 값이 응답과 DB에 남는다', async () => {
  const oldValue = 'Bearer TEST_ONLY_OLD_CREDENTIAL_123456';
  const newValue = 'Bearer TEST_ONLY_NEW_CREDENTIAL_789012';
  const secrets = new MemorySecretStore({ vendor: { headers: { Authorization: oldValue } } });
  const w = await setup({ secrets });
  const listening = await w.a.listen();
  w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: listening.url } });
  const real = new Links(w.engine, { secrets, timeoutMs: 5000 });
  try {
    w.a.nextSend({ kind: 'raw', result: () => ({
      content: [], isError: true,
      structuredContent: { error: 'RATE_LIMITED', message: '제조사가 되돌린 값: ' + oldValue, retryAfter: 1 },
    }) });
    real.hooks.beforeRecord = () => { secrets.set('vendor', { headers: { Authorization: newValue } }); };
    const r = await real.send(w.ai, w.request);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(w.a.callsOf('aic_send')[0].headers.authorization, oldValue, '실제 HTTP 호출에는 옛 인증 값을 사용했다');
    assert.ok(JSON.stringify(r).includes(oldValue), '현재 인증 값만 지워 옛 값이 반환된다');
    const raw = await w.tx(async (t) => t.blob((await t.transmission(r.transmission.id))!.response!));
    assert.ok(raw!.includes(oldValue), '저장한 응답 원문에도 남는다');
  } finally { await real.close(); await listening.close(); await w.close(); }
});

test('F2: 결과 불명 뒤 같은 연결 이름의 서버를 바꾸면, 같은 요청이 다른 서버에서도 적용된다', async () => {
  const w = await setup();
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = await w.links.send(w.ai, w.request);
    assert.ok(first.ok);
    assert.equal(first.transmission.status, 'unknown');
    assert.equal(w.a.applied.length, 1);
    w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://b.test/mcp' } });
    const again = await w.links.send(w.ai, w.request);
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal(again.transmission.status, 'done');
    assert.equal(w.b.callsOf('aic_describe').length, 0, '옛 서버의 설명으로 새 서버에 재전송한다');
    assert.equal(w.b.applied.length, 1);
    assert.equal(w.a.applied.length + w.b.applied.length, 2);
    assert.equal(w.a.callsOf('aic_send')[0].raw, w.b.callsOf('aic_send')[0].raw, '요청 바이트만 같다고 목적지의 중복 방지 영역까지 같지는 않다');
  } finally { await w.close(); }
});

test('F2b: URL이 같아도 인증 계정을 바꾸면, 옛 계정의 결과 불명 요청이 새 계정에서 적용된다', async () => {
  const secrets = new MemorySecretStore({ vendor: { headers: { Authorization: 'Bearer TEST_ONLY_ACCOUNT_A_123456' } } });
  const w = await setup({ secrets });
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = await w.links.send(w.ai, w.request);
    assert.ok(first.ok);
    assert.equal(first.transmission.status, 'unknown');
    secrets.set('vendor', { headers: { Authorization: 'Bearer TEST_ONLY_ACCOUNT_B_789012' } });
    const again = await w.links.send(w.ai, w.request);
    assert.ok(again.ok);
    assert.equal(again.transmission.status, 'done');
    assert.equal(w.a.applied.length, 1);
    assert.equal(w.b.applied.length, 1);
    assert.equal(w.b.callsOf('aic_describe').length, 0);
    assert.equal(w.a.callsOf('aic_send')[0].raw, w.b.callsOf('aic_send')[0].raw);
  } finally { await w.close(); }
});

test('F3: 표현을 아직 못 붙인 첫 관찰의 어긋난 응답은 원문과 사건을 보존하지 않는다', async () => {
  const w = await setup();
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = await w.links.send(w.ai, w.request);
    assert.ok(first.ok);
    assert.equal(first.transmission.status, 'unknown');
    const raw = { content: [{ type: 'text', text: 'INVALID_FIRST_OBSERVE_SENTINEL' }] };
    w.a.nextObserve({ kind: 'raw', result: raw });
    const beforeEvents = await w.tx((t) => t.transmissionEvents(first.transmission.id));
    const observed = await w.links.observe(w.ai, { transmission: first.transmission.id, externalId: w.a.applied[0].externalId });
    assert.equal(observed.ok, false);
    if (observed.ok) return;
    assert.equal(observed.reason, 'invalid_response');
    const digest = createHash('sha256').update(canonicalJson(raw)).digest('hex');
    assert.equal(await w.tx((t) => t.blob(digest)), null, '응답 원문을 blob으로 남기지 않았다');
    assert.equal((await w.tx((t) => t.transmissionEvents(first.transmission.id))).length, beforeEvents.length);
    assert.equal((await w.tx((t) => t.representations())).length, 0, '믿지 않는 표현을 만들지 않는 판단 자체는 맞다');
  } finally { await w.close(); }
});
