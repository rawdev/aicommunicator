// sol의 23c4b72 / 6ed732d / ab2491c 리뷰 반례. 통과는 결함을 재현했다는 뜻이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fixedConnections, Generations, Links, Switches } from '../../packages/core/src/index.ts';
import { buildMcpServer } from '../../packages/core/src/mcp/mcp.ts';
import { fixture } from '../../tests/fixtures/fixture-plugin.ts';
import { LinkTestServer } from '../../tests/fixtures/link-server.ts';
import { ok, world } from '../../tests/conformance/helpers.ts';

function success<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  assert.equal(value.ok, true, JSON.stringify(value));
  return value as Extract<T, { ok: true }>;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
async function until(condition: () => boolean) {
  const deadline = Date.now() + 4000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, '시험의 대기 조건');
    await new Promise((r) => setTimeout(r, 5));
  }
}
async function setup(idempotent = true) {
  const w = await world('sqlite::memory:', [fixture]);
  const a = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true, remove: true, idempotentRequests: idempotent } });
  const b = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true, idempotentRequests: true } });
  const defA = { transport: 'http' as const, url: 'http://a.test/mcp' };
  const defB = { transport: 'http' as const, url: 'http://b.test/mcp' };
  w.engine.connections = fixedConnections({ vendor: defA, second: defB });
  const transports: Array<{ name: string; url: string }> = [];
  const links = new Links(w.engine, { timeoutMs: 1000, transports: (name, def) => {
    assert.equal(def.transport, 'http');
    const url = (def as typeof defA).url;
    transports.push({ name, url });
    return (url.includes('b.test') ? b : a).connect();
  } });
  const gens = new Generations(w.engine, w.reads);
  const sw = new Switches(w.engine);
  let n = 0;
  const id = () => `review-d-${++n}`;
  const make = async (body: string) => {
    const g = success(await gens.begin(w.ai, { requestId: id(), base: await w.latest(), medium: 'text' }));
    return success(await gens.finish(w.ai, { generation: g.generation, body: `<<k1>>\n${body}` })).artifact;
  };
  const artifact = await make('ORIGINAL_REVIEW_BODY');
  const add = async (connection: string) => {
    const r = ok(await w.engine.addInstance(w.ai, { requestId: id(), base: await w.latest(), connection }));
    return (r as typeof r & { instance: string }).instance;
  };
  const move = async (to: string) => {
    const p = success(await sw.propose(w.ai, { requestId: id(), base: await w.latest(), to }));
    success(await sw.act(w.human, { requestId: id(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' }));
  };
  const link = await add('vendor');
  await move(link);
  const close = async () => { await links.close(); await w.storage.close(); };
  return { ...w, a, b, links, gens, sw, make, add, move, artifact, link, id, defA, defB, transports, close };
}

test('F1: 설명을 기다리는 동안 편집 인스턴스를 바꾸면 새 인스턴스의 보내기를 옛 서버로 보낸다', async () => {
  const w = await setup();
  const delivered = deferred();
  const release = deferred();
  try {
    const second = await w.add('second');
    await w.move(second);
    success(await w.links.readLink(w.ai, { refresh: true }));
    await w.move(w.link);
    // 실제 MCP 설명 응답의 전달만 늦춘다. 이후의 판단/저장/전송은 원래 Links 코드다.
    const original = w.links.client.call.bind(w.links.client);
    w.links.client.call = async (...args) => {
      const result = await original(...args);
      if (args[0] === 'vendor' && args[3] === 'aic_describe') { delivered.resolve(); await release.promise; }
      return result;
    };
    const pending = w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact });
    await delivered.promise;
    await w.move(second);
    release.resolve();
    const r = success(await pending);
    assert.equal(r.transmission.instance, second, '저장은 새 편집 인스턴스의 실행이다');
    assert.equal(w.a.callsOf('aic_send').length, 1, '실제 보내기는 옛 서버 A에 갔다');
    assert.equal(w.b.callsOf('aic_send').length, 0);
    assert.ok(w.transports.some((t) => t.name === 'second' && t.url === w.defA.url));
  } finally { release.resolve(); await w.close(); }
});

test('F2: 다른 연결에서 읽은 중복 방지 설명으로 원래 서버의 결과 불명을 다시 보내 두 번 적용한다', async () => {
  const w = await setup(false);
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const request = { requestId: w.id(), artifact: w.artifact };
    assert.equal(success(await w.links.send(w.ai, request)).transmission.status, 'unknown');
    w.engine.connections = fixedConnections({ vendor: w.defB, second: w.defB });
    success(await w.links.readLink(w.ai, { refresh: true }));
    w.engine.connections = fixedConnections({ vendor: w.defA, second: w.defB });
    const retried = success(await w.links.send(w.ai, request));
    assert.equal(retried.transmission.status, 'done');
    assert.equal(w.a.applied.length, 2, '중복 방지를 약속하지 않은 서버 A에서 두 번 적용됐다');
    assert.equal(w.a.callsOf('aic_send')[0].raw, w.a.callsOf('aic_send')[1].raw);
    assert.equal(w.a.callsOf('aic_describe').length, 1, '설명을 원래 연결에서 다시 확인하지 않았다');
  } finally { await w.close(); }
});

test('F3: 결과 불명의 재전송 중 새 갱신을 허용해 옛 글이 새 글을 덮고 견주기는 같음이라고 한다', async () => {
  const w = await setup();
  const release = deferred();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const oldArtifact = await w.make('OLD_RETRY_BODY');
    const newArtifact = await w.make('NEW_UPDATE_BODY');
    const old = { requestId: w.id(), representation: rep.id, artifact: oldArtifact, unguarded: true, apply: ['k1'] };
    w.a.nextUpdate({ kind: 'hang' });
    assert.equal(success(await w.links.update(w.ai, old)).transmission.status, 'unknown');
    w.a.nextUpdate({ kind: 'apply', gate: release.promise });
    const pending = w.links.update(w.ai, old);
    await until(() => w.a.callsOf('aic_update').length === 2);
    const newer = success(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact: newArtifact, unguarded: true, apply: ['k1'] }));
    assert.equal(newer.transmission.status, 'done', '재전송 중인데도 새 갱신이 거절되지 않았다');
    assert.equal(w.a.reps.get(rep.externalId)!.texts.k1, 'NEW_UPDATE_BODY');
    release.resolve();
    assert.equal(success(await pending).transmission.status, 'done');
    assert.equal(w.a.reps.get(rep.externalId)!.texts.k1, 'OLD_RETRY_BODY', '옛 갱신이 새 글을 덮었다');
    const preview = success(await w.links.update(w.ai, { representation: rep.id, artifact: newArtifact, dryRun: true }));
    assert.ok('dryRun' in preview);
    assert.equal(preview.keys[0].result, 'same', '코어의 적용 기준은 새 글이라 같음으로 잘못 안내한다');
  } finally { release.resolve(); await w.close(); }
});

test('F4: conflict에 온 최신 대응을 저장해도 read_reports가 옛 대응을 사용해 장면의 보고를 빠뜨린다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const artifact = await w.make('CHANGED_BODY');
    w.a.nextUpdate({ kind: 'raw', result: () => ({ content: [], structuredContent: {
      status: 'conflict', version: 'v-human', pieces: [{ id: 'human-new-piece' }],
      mapping: [{ keys: ['k1'], pieces: ['human-new-piece'], kind: 'whole' }],
      reports: [{ id: 'new-piece-report', kind: 'comment', keys: [], pieces: ['human-new-piece'], source: 'human', summary: '새 조각에 대한 의견', basedOn: first.transmission.version }],
    } }) });
    const r = success(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, expectedVersion: first.transmission.version! }));
    assert.equal(r.transmission.status, 'conflict');
    assert.deepEqual((await w.tx((t) => t.linkMappings(r.transmission.id)))[0].pieces, ['human-new-piece']);
    const all = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.equal(all.representations[0].reports.length, 1);
    assert.notDeepEqual(all.representations[0].mapping[0].pieces, ['human-new-piece']);
    const scoped = success(await w.links.readReports(w.ai, { scene: 'k1' }));
    assert.equal(scoped.representations[0].reports.length, 0, '새 대응으로 이어지는 보고가 장면 범위에서 빠진다');
  } finally { await w.close(); }
});

test('F5: MCP read_artifact는 본문을 JSON의 sections.text와 본문 구역에 두 번 싣는다', async () => {
  const w = await setup();
  const client = new Client({ name: 'sol-review', version: '1' });
  const server = buildMcpServer(w.engine, w.reads, w.gens, w.sw, w.links, w.ai.participant);
  const [c, s] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(s);
    await client.connect(c);
    const r = await client.callTool({ name: 'read_artifact', arguments: { document: w.documentId, artifact: w.artifact } });
    const text = (r.content as Array<{ text: string }>)[0].text;
    assert.equal(text.split('ORIGINAL_REVIEW_BODY').length - 1, 2);
    const head = JSON.parse(text.slice(0, text.indexOf('\n\n재료 글\n')));
    assert.equal(head.sections[0].text, 'ORIGINAL_REVIEW_BODY');
  } finally { await client.close(); await server.close(); await w.close(); }
});

test('F4b: 마지막 열쇠를 정상적으로 뺀 빈 대응표도 최신 출처로 읽히지 않아 옛 조각이 남아 보인다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const removed = success(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact: w.artifact, apply: [], remove: ['k1'], expectedVersion: first.transmission.version! }));
    assert.equal(removed.transmission.status, 'done');
    assert.deepEqual(w.a.reps.get(rep.externalId)!.mapping, []);
    const read = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.equal(read.representations[0].keys[0].state, 'removed');
    assert.equal(read.representations[0].mapping.length, 1, '빈 최신 대응표 대신 이미 뺀 조각을 가리키는 옛 대응표를 읽는다');
  } finally { await w.close(); }
});

test('정상 경계: conflict가 옛 버전 글자를 다시 알려도 그 뒤 보고의 기준은 앞의 실제 적용이다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const artifact = await w.make('SECOND_APPLIED_BODY');
    const second = success(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, expectedVersion: first.transmission.version! }));
    w.a.edit(rep.externalId, { kind: 'edited', key: 'k1', text: 'HUMAN_BODY', version: first.transmission.version! });
    const conflict = success(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, apply: ['k1'], expectedVersion: second.transmission.version! }));
    assert.equal(conflict.transmission.status, 'conflict');
    assert.equal(conflict.transmission.version, first.transmission.version);
    const r = w.a.reps.get(rep.externalId)!;
    w.a.nextObserve({ kind: 'raw', result: { content: [], structuredContent: {
      version: r.version, checkedAt: new Date().toISOString(), coverage: { complete: true }, pieces: r.pieces, mapping: r.mapping,
      reports: [{ id: 'after-repeated-version', kind: 'comment', keys: ['k1'], pieces: [], source: 'human', summary: '지금 버전에 단 의견', basedOn: r.version }],
    } } });
    const observed = success(await w.links.observe(w.ai, { representation: rep.id }));
    assert.equal(observed.reports[0].basis, second.transmission.id, '처음 같은 버전 글자를 만든 send나 conflict가 아닌 실제 최근 적용');
    const read = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.equal(read.representations[0].reports.find((x) => x.vendorId === 'after-repeated-version')!.basisState, 'current');
  } finally { await w.close(); }
});
