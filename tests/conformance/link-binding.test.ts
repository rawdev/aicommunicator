// Sol 의 032 C 구현 리뷰(records/reviews/review032_c_sol.md) F1, F2, F3 의 회귀 시험. 호출에 실은 인증 값은 그 호출의 응답에서 지우고,
// 결과 불명의 다시 보내기와 관찰은 첫 호출과 지문이 같은 연결로만 하며, 표현 없는 첫 관찰의 어긋난 응답은 원문과 까닭을 남긴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson, type LinkSendOk, type OperationFail } from '@aic/protocol';
import {
  fixedConnections,
  Generations,
  Links,
  MemorySecretStore,
  Switches,
  type ConnectionDef,
  type ConnectionSecrets,
  type LinksOptions,
  type SecretStore,
} from '../../packages/core/src/index.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { fail, ok, world } from './helpers.ts';

const OLD = 'Bearer TEST_ONLY_OLD_CREDENTIAL_123456';
const NEW = 'Bearer TEST_ONLY_NEW_CREDENTIAL_789012';

function sent(r: LinkSendOk | OperationFail): LinkSendOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as LinkSendOk;
}

/** values() 를 읽지 못하는 인증 정보 저장소. get 은 된다. 호출 뒤 파일을 읽지 못하는 것을 흉내 낸다. */
class UnreadableValues implements SecretStore {
  constructor(private readonly inner: MemorySecretStore) {}
  get(name: string): ConnectionSecrets | null {
    return this.inner.get(name);
  }
  set(name: string, s: ConnectionSecrets): void {
    this.inner.set(name, s);
  }
  values(): string[] {
    throw new Error('인증 정보 파일을 읽지 못했다');
  }
}

/**
 * 결과물 하나와 연결 vendor 의 외부 연결 인스턴스를 만들고 옮긴다. 서버 a 와 b 는 각자 중복 방지 상태를 가진다. URL 이 b.test 이거나
 * 인증 값에 ACCOUNT_B 가 있으면 b 로 간다(같은 URL 이어도 계정마다 중복 방지 영역이 다르다는 공개 계약을 흉내 낸다).
 */
async function setup(options: Omit<LinksOptions, 'transports'> = {}) {
  const w = await world('sqlite::memory:', [fixture]);
  const a = new LinkTestServer({ support: { idempotentRequests: true, observe: true } });
  const b = new LinkTestServer({ support: { idempotentRequests: true, observe: true } });
  const defs: Record<string, ConnectionDef> = { vendor: { transport: 'http', url: 'http://a.test/mcp' } };
  w.engine.connections = fixedConnections(defs);
  const auths: string[] = [];
  const transports: LinksOptions['transports'] = async (_name, def, auth) => {
    auths.push(auth?.headers?.Authorization ?? '');
    const accountB = auth?.headers?.Authorization?.includes('ACCOUNT_B') ?? false;
    return (accountB || (def.transport === 'http' && def.url.includes('b.test')) ? b : a).connect();
  };
  const links = new Links(w.engine, { timeoutMs: 1000, ...options, transports });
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
  /** 코어를 다시 켠 것. 지문은 DB 에 있으므로 새 Links 도 같은 판단을 한다. */
  const restart = (more: Omit<LinksOptions, 'transports'> = {}) => new Links(w.engine, { timeoutMs: 1000, ...options, ...more, transports });
  const close = async () => {
    await links.close();
    await w.storage.close();
  };
  return { ...w, a, b, links, request, artifact: f.artifact, auths, restart, close };
}

test('F1: 호출에 실은 인증 값은 응답을 저장하기 전에 사람이 바꿔도, 인증 정보 파일을 읽지 못해도 응답, 원문, DB 에서 지운다', async () => {
  const secrets = new MemorySecretStore({ vendor: { headers: { Authorization: OLD } } });
  const w = await setup({ secrets });
  try {
    // 1) 저장 작업 B 직전에 인증 값을 바꾼다. 제조사가 되돌린 오류 글에 옛 값이 들어 있다.
    w.a.nextSend({ kind: 'raw', result: () => ({ content: [], isError: true, structuredContent: { error: 'RATE_LIMITED', message: `되돌린 값: ${OLD}`, retryAfter: 1 } }) });
    w.links.hooks.beforeRecord = () => secrets.set('vendor', { headers: { Authorization: NEW } });
    const r = sent(await w.links.send(w.ai, w.request));
    assert.deepEqual(w.auths, [OLD], '설명과 보내기의 연결에 옛 값을 실었다');
    assert.doesNotMatch(JSON.stringify(r), /TEST_ONLY_OLD/);
    // 제조사의 자유 글은 AI 의 응답에 없고(032 31.2절 3번), 기록에는 인증 값을 지운 채 남는다.
    assert.deepEqual(r.vendorError, { code: 'RATE_LIMITED', retryAfter: 1 });
    assert.doesNotMatch(JSON.stringify(r), /되돌린 값/);
    const stored = await w.tx(async (t) => {
      const row = (await t.transmission(r.transmission.id))!;
      return { raw: (await t.blob(row.response!))!, events: JSON.stringify(await t.transmissionEvents(row.id)) };
    });
    assert.doesNotMatch(stored.raw + stored.events, /TEST_ONLY_OLD/);
    assert.match(stored.events, /되돌린 값: \[secret\]/);
    w.links.hooks = {};
  } finally {
    await w.close();
  }
});

test('F1: 인증 정보 파일을 읽지 못해도 보내기와 관찰의 응답에서 호출에 실은 값을 지운다', async () => {
  const inner = new MemorySecretStore({ vendor: { headers: { Authorization: OLD } } });
  const w = await setup({ secrets: new UnreadableValues(inner) });
  try {
    w.a.nextSend({ kind: 'raw', result: () => ({ content: [], isError: true, structuredContent: { error: 'RATE_LIMITED', message: `되돌린 값: ${OLD}`, retryAfter: 1 } }) });
    const r = sent(await w.links.send(w.ai, w.request));
    assert.doesNotMatch(JSON.stringify(r), /TEST_ONLY_OLD/);
    const raw = await w.tx(async (t) => t.blob((await t.transmission(r.transmission.id))!.response!));
    assert.doesNotMatch(raw!, /TEST_ONLY_OLD/);

    // 표현을 만든 뒤 관찰의 오류 글에 실은 값이 되돌아와도 지운다.
    const done = sent(await w.links.send(w.ai, { requestId: 'send-2', artifact: w.artifact }));
    w.a.nextObserve({ kind: 'raw', result: { content: [], isError: true, structuredContent: { error: 'RATE_LIMITED', message: `관찰에서 되돌린 값: ${OLD}`, retryAfter: 1 } } });
    const observed = await w.links.observe(w.ai, { representation: done.transmission.representation!.id });
    assert.equal(observed.ok, false);
    assert.doesNotMatch(JSON.stringify(observed), /TEST_ONLY_OLD/);
  } finally {
    await w.close();
  }
});

test('F2: 결과 불명 뒤 연결의 서버를 바꾸면 다시 보내지 않고 결과 불명으로 둔다. 코어를 다시 켜도 같다. 되돌리면 같은 요청을 같은 바이트로 다시 보낸다', async () => {
  const w = await setup();
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = sent(await w.links.send(w.ai, w.request));
    assert.equal(first.transmission.status, 'unknown');
    assert.equal(w.a.applied.length, 1);

    w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://b.test/mcp' } });
    const again = sent(await w.links.send(w.ai, w.request));
    assert.equal(again.transmission.status, 'unknown');
    assert.match(again.summary, /The connection definition or credentials changed after the first try, so it is not sent again/);
    assert.equal(w.b.callsOf('aic_send').length, 0, '다른 서버로 보내지 않았다');

    const restarted = w.restart();
    try {
      const afterRestart = sent(await restarted.send(w.ai, w.request));
      assert.equal(afterRestart.transmission.status, 'unknown');
      assert.equal(w.b.callsOf('aic_send').length, 0, '다시 켠 코어도 다른 서버로 보내지 않았다');
      // 같은 실행 기록의 관찰도 다른 서버로 하지 않는다.
      fail(await restarted.observe(w.ai, { transmission: first.transmission.id, externalId: w.a.applied[0].externalId }), 'INVALID_STATE', 'connection_changed');
    } finally {
      await restarted.close();
    }

    // 연결을 첫 시도 때로 되돌리면 같은 서버이므로 예전처럼 같은 제조사 requestId 와 바이트로 다시 보낸다.
    w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://a.test/mcp' } });
    const back = sent(await w.links.send(w.ai, w.request));
    assert.equal(back.transmission.status, 'done');
    const calls = w.a.callsOf('aic_send');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].raw, calls[1].raw);
    assert.equal(w.a.applied.length, 1, '서버가 같은 요청을 가려 한 번만 적용했다');
  } finally {
    await w.close();
  }
});

test('F2: URL 이 같아도 인증 계정을 바꾸면 다시 보내지 않고, 옛 계정에서 만든 표현을 새 계정으로 관찰하지 않는다', async () => {
  const secrets = new MemorySecretStore({ vendor: { headers: { Authorization: 'Bearer TEST_ONLY_ACCOUNT_A_123456' } } });
  const w = await setup({ secrets });
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = sent(await w.links.send(w.ai, w.request));
    assert.equal(first.transmission.status, 'unknown');
    const made = sent(await w.links.send(w.ai, { requestId: 'send-2', artifact: w.artifact }));
    assert.equal(made.transmission.status, 'done');

    secrets.set('vendor', { headers: { Authorization: 'Bearer TEST_ONLY_ACCOUNT_B_789012' } });
    const again = sent(await w.links.send(w.ai, w.request));
    assert.equal(again.transmission.status, 'unknown');
    assert.equal(w.b.callsOf('aic_send').length, 0);
    assert.equal(w.a.applied.length + w.b.applied.length, 2, '첫 시도와 두 번째 보내기만 적용됐다');
    // 새 계정에 우연히 같은 외부 id 가 있어도 옛 표현으로 관찰하지 않는다.
    fail(await w.links.observe(w.ai, { representation: made.transmission.representation!.id }), 'INVALID_STATE', 'connection_changed');
    assert.equal(w.b.callsOf('aic_observe').length, 0);
    // 새 계정으로 새로 보내는 것은 된다. 설명은 새 계정에서 다시 읽는다.
    const fresh = sent(await w.links.send(w.ai, { requestId: 'send-3', artifact: w.artifact }));
    assert.equal(fresh.transmission.status, 'done');
    assert.equal(w.b.callsOf('aic_describe').length, 1);
    assert.equal(w.b.applied.length, 1);
  } finally {
    await w.close();
  }
});

test('같은 결과 불명 실행을 동시에 여러 번 다시 보내도 제조사 호출은 한 번이다', async () => {
  const w = await setup();
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = sent(await w.links.send(w.ai, w.request));
    assert.equal(first.transmission.status, 'unknown');
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    w.a.nextSend({ kind: 'done', gate });
    const tries = [w.links.send(w.ai, w.request), w.links.send(w.ai, w.request), w.links.send(w.ai, w.request)];
    await new Promise((r) => setTimeout(r, 100));
    open();
    const results = (await Promise.all(tries)).map(sent);
    assert.equal(w.a.callsOf('aic_send').length, 2, '첫 시도와 다시 보내기 한 번');
    assert.ok(results.some((r) => r.transmission.status === 'done'));
    assert.equal(w.a.applied.length, 1);
  } finally {
    await w.close();
  }
});

test('F3: 표현 없는 첫 관찰의 응답이 어긋나면 표현을 만들지 않고 결과 불명으로 두되, 가린 원문과 까닭을 그 실행 기록의 사건으로 남긴다', async () => {
  const secrets = new MemorySecretStore({ vendor: { headers: { Authorization: OLD } } });
  const w = await setup({ secrets });
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const first = sent(await w.links.send(w.ai, w.request));
    assert.equal(first.transmission.status, 'unknown');
    const raw = { content: [{ type: 'text', text: `INVALID_FIRST_OBSERVE_SENTINEL ${OLD}` }] };
    w.a.nextObserve({ kind: 'raw', result: raw });
    const before = await w.tx((t) => t.transmissionEvents(first.transmission.id));
    fail(await w.links.observe(w.ai, { transmission: first.transmission.id, externalId: w.a.applied[0].externalId }), 'PLUGIN_FAILURE', 'invalid_response');

    const after = await w.tx((t) => t.transmissionEvents(first.transmission.id));
    assert.equal(after.length, before.length + 1);
    const last = after[after.length - 1];
    assert.equal(last.status, 'unknown');
    assert.equal(last.detail?.observeAttempt, w.a.applied[0].externalId);
    assert.ok(last.detail?.problems?.length, '어긋난 까닭');
    const kept = await w.tx((t) => t.blob(last.detail!.response!));
    assert.match(kept!, /INVALID_FIRST_OBSERVE_SENTINEL \[secret\]/, '인증 값을 지운 원문');
    const unredacted = createHash('sha256').update(canonicalJson(raw)).digest('hex');
    assert.equal(await w.tx((t) => t.blob(unredacted)), null, '가리지 않은 원문은 남기지 않는다');
    assert.equal((await w.tx((t) => t.representations())).length, 0, '믿지 않는 표현은 만들지 않는다');
    const row = await w.tx(async (t) => (await t.transmission(first.transmission.id))!);
    assert.deepEqual([row.status, row.reason, row.representation], ['unknown', first.transmission.reason, null]);

    // 같은 요청 id 로 다시 오면 저장한 보내기의 세부를 돌려준다. 관찰 시도의 세부를 보내기의 것으로 섞지 않는다.
    w.engine.connections = fixedConnections({ vendor: { transport: 'http', url: 'http://b.test/mcp' } });
    const stored = sent(await w.links.send(w.ai, w.request));
    assert.equal(stored.problems, undefined);
  } finally {
    await w.close();
  }
});
