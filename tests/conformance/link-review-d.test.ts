// Sol 의 032 D 구현 리뷰(records/reviews/review032_d_sol.md) F1 에서 F5 의 회귀 시험. 반례 records/reviews/review032_d_checks.mts 의 차례를 그대로 따르고
// 고친 뒤의 바른 동작을 확인한다. 정상 경계(같은 버전 글자의 재등장)도 함께 남긴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fixedConnections, Generations, Links, Switches } from '../../packages/core/src/index.ts';
import { buildMcpServer } from '../../packages/core/src/mcp/mcp.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { LinkTestServer } from '../fixtures/link-server.ts';
import { fail, ok, world } from './helpers.ts';

function success<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  assert.equal(value.ok, true, JSON.stringify(value));
  return value as Extract<T, { ok: true }>;
}
/** dry_run 이 아닌 갱신의 응답. 미리 보기 모양이 아님을 확인하고 실행 기록을 읽는다. */
function upd(value: Awaited<ReturnType<Links['update']>>) {
  const v = success(value);
  assert.ok('transmission' in v, JSON.stringify(v));
  return v;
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

/** 연결 vendor 는 서버 A, second 는 서버 B 다. 결과물 하나와 vendor 의 외부 연결 인스턴스를 만들고 옮긴다. */
async function setup(idempotent = true) {
  const w = await world('sqlite::memory:', [fixture]);
  const a = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true, remove: true, idempotentRequests: idempotent } });
  const b = new LinkTestServer({ support: { update: true, observe: true, conditionalUpdate: true, idempotentRequests: true } });
  const defA = { transport: 'http' as const, url: 'http://a.test/mcp' };
  const defB = { transport: 'http' as const, url: 'http://b.test/mcp' };
  w.engine.connections = fixedConnections({ vendor: defA, second: defB });
  const transports: Array<{ name: string; url: string }> = [];
  const links = new Links(w.engine, {
    timeoutMs: 1000,
    transports: (name, def) => {
      const url = (def as typeof defA).url;
      transports.push({ name, url });
      return (url.includes('b.test') ? b : a).connect();
    },
  });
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
  const close = async () => {
    await links.close();
    await w.storage.close();
  };
  return { ...w, a, b, links, gens, sw, make, add, move, artifact, link, id, defA, defB, transports, close };
}

test('F1: 설명을 기다리는 사이 편집 인스턴스가 바뀌면 실행 기록과 외부 호출 없이 거절한다', async () => {
  const w = await setup();
  const delivered = deferred();
  const release = deferred();
  try {
    const second = await w.add('second');
    await w.move(second);
    success(await w.links.readLink(w.ai, { refresh: true }));
    await w.move(w.link);
    const original = w.links.client.call.bind(w.links.client);
    w.links.client.call = async (...args) => {
      const result = await original(...args);
      if (args[0] === 'vendor' && args[3] === 'aic_describe') {
        delivered.resolve();
        await release.promise;
      }
      return result;
    };
    const pending = w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact });
    await delivered.promise;
    await w.move(second);
    release.resolve();
    fail(await pending, 'INVALID_STATE', 'switched_since_base');
    assert.equal(w.a.callsOf('aic_send').length, 0, '옛 서버로 보내지 않았다');
    assert.equal(w.b.callsOf('aic_send').length, 0);
    assert.equal((await w.tx((t) => t.transmissions())).length, 0, '실행 기록을 만들지 않았다');
  } finally {
    release.resolve();
    await w.close();
  }
});

test('F2: 다른 연결에서 읽은 설명의 중복 방지 약속을 원래 연결의 다시 보내기 근거로 쓰지 않는다', async () => {
  const w = await setup(false);
  try {
    w.a.nextSend({ kind: 'hang', apply: true });
    const request = { requestId: w.id(), artifact: w.artifact };
    assert.equal(success(await w.links.send(w.ai, request)).transmission.status, 'unknown');
    w.engine.connections = fixedConnections({ vendor: w.defB, second: w.defB });
    success(await w.links.readLink(w.ai, { refresh: true }));
    w.engine.connections = fixedConnections({ vendor: w.defA, second: w.defB });
    const retried = success(await w.links.send(w.ai, request));
    assert.equal(retried.transmission.status, 'unknown');
    assert.match(retried.summary, /did not state that it recognizes repeated requests, so it is not sent again/);
    assert.equal(w.a.callsOf('aic_send').length, 1, 'A 에 다시 보내지 않았다');
    assert.equal(w.a.applied.length, 1);
  } finally {
    await w.close();
  }
});

test('F3: 결과 불명 갱신을 다시 보내는 중에는 같은 표현의 새 갱신을 transmission_in_progress 로 거절한다', async () => {
  const w = await setup();
  const release = deferred();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const oldArtifact = await w.make('OLD_RETRY_BODY');
    const newArtifact = await w.make('NEW_UPDATE_BODY');
    const old = { requestId: w.id(), representation: rep.id, artifact: oldArtifact, unguarded: true, apply: ['k1'] };
    w.a.nextUpdate({ kind: 'hang' });
    assert.equal(upd(await w.links.update(w.ai, old)).transmission.status, 'unknown');
    w.a.nextUpdate({ kind: 'apply', gate: release.promise });
    const pending = w.links.update(w.ai, old);
    await until(() => w.a.callsOf('aic_update').length === 2);
    fail(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact: newArtifact, unguarded: true, apply: ['k1'] }), 'INVALID_STATE', 'transmission_in_progress');
    release.resolve();
    assert.equal(upd(await pending).transmission.status, 'done');
    assert.equal(w.a.reps.get(rep.externalId)!.texts.k1, 'OLD_RETRY_BODY');
    // 다시 보내기가 끝나면 새 갱신이 된다. 견주기는 실제로 적용된 옛 글을 기준으로 "바뀜" 이다.
    const preview = success(await w.links.update(w.ai, { representation: rep.id, artifact: newArtifact, dryRun: true }));
    assert.ok('dryRun' in preview);
    assert.equal(preview.keys[0].result, 'changed');
    const newer = upd(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact: newArtifact, unguarded: true, apply: ['k1'] }));
    assert.equal(newer.transmission.status, 'done');
    assert.equal(w.a.reps.get(rep.externalId)!.texts.k1, 'NEW_UPDATE_BODY');
  } finally {
    release.resolve();
    await w.close();
  }
});

test('F4: conflict 응답이 알려 준 최신 대응을 read_reports 가 쓰고, 그 장면으로 좁혀도 보고가 나온다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const artifact = await w.make('CHANGED_BODY');
    w.a.nextUpdate({
      kind: 'raw',
      result: () => ({
        content: [],
        structuredContent: {
          status: 'conflict',
          version: 'v-human',
          pieces: [{ id: 'human-new-piece' }],
          mapping: [{ keys: ['k1'], pieces: ['human-new-piece'], kind: 'whole' }],
          reports: [{ id: 'new-piece-report', kind: 'comment', keys: [], pieces: ['human-new-piece'], source: 'human', summary: '새 조각에 대한 의견', basedOn: first.transmission.version }],
        },
      }),
    });
    const r = upd(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, expectedVersion: first.transmission.version! }));
    assert.equal(r.transmission.status, 'conflict');
    const all = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.deepEqual(all.representations[0].mapping[0].pieces, ['human-new-piece']);
    const scoped = success(await w.links.readReports(w.ai, { scene: 'k1' }));
    assert.equal(scoped.representations[0].reports.length, 1, '새 대응으로 이어지는 보고가 장면 범위에 나온다');
  } finally {
    await w.close();
  }
});

test('F4b: 마지막 키를 뺀 빈 대응표가 최신 출처다. 이미 뺀 조각을 보이지 않는다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const removed = upd(
      await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact: w.artifact, apply: [], remove: ['k1'], expectedVersion: first.transmission.version! }),
    );
    assert.equal(removed.transmission.status, 'done');
    const read = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.equal(read.representations[0].keys[0].state, 'removed');
    assert.equal(read.representations[0].mapping.length, 0);
  } finally {
    await w.close();
  }
});

test('F5: MCP read_artifact 는 본문을 한 번만 싣는다. JSON 의 구간에는 글이 없다', async () => {
  const w = await setup();
  const client = new Client({ name: 'review-d', version: '1' });
  const server = buildMcpServer(w.engine, w.reads, w.gens, w.sw, w.links, w.ai.participant);
  const [c, s] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(s);
    await client.connect(c);
    const r = await client.callTool({ name: 'read_artifact', arguments: { document: w.documentId, artifact: w.artifact } });
    const text = (r.content as Array<{ text: string }>)[0].text;
    assert.equal(text.split('ORIGINAL_REVIEW_BODY').length - 1, 1);
    const head = JSON.parse(text.slice(0, text.indexOf('\n\nMaterial text\n')));
    assert.equal(head.sections[0].key, 'k1');
    assert.equal(head.sections[0].text, undefined);
  } finally {
    await client.close();
    await server.close();
    await w.close();
  }
});

test('정상 경계: conflict 가 옛 버전 글자를 다시 알려도 그 뒤 보고의 기준은 앞의 실제 적용이다', async () => {
  const w = await setup();
  try {
    const first = success(await w.links.send(w.ai, { requestId: w.id(), artifact: w.artifact }));
    const rep = first.transmission.representation!;
    const artifact = await w.make('SECOND_APPLIED_BODY');
    const second = upd(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, expectedVersion: first.transmission.version! }));
    w.a.edit(rep.externalId, { kind: 'edited', key: 'k1', text: 'HUMAN_BODY', version: first.transmission.version! });
    const conflict = upd(await w.links.update(w.ai, { requestId: w.id(), representation: rep.id, artifact, apply: ['k1'], expectedVersion: second.transmission.version! }));
    assert.equal(conflict.transmission.status, 'conflict');
    const r = w.a.reps.get(rep.externalId)!;
    w.a.nextObserve({
      kind: 'raw',
      result: {
        content: [],
        structuredContent: {
          version: r.version,
          checkedAt: new Date().toISOString(),
          coverage: { complete: true },
          pieces: r.pieces,
          mapping: r.mapping,
          reports: [{ id: 'after-repeated-version', kind: 'comment', keys: ['k1'], pieces: [], source: 'human', summary: '지금 버전에 단 의견', basedOn: r.version }],
        },
      },
    });
    const observed = success(await w.links.observe(w.ai, { representation: rep.id }));
    assert.equal(observed.reports[0].basis, second.transmission.id);
    const read = success(await w.links.readReports(w.ai, { representation: rep.id }));
    assert.equal(read.representations[0].reports.find((x) => x.vendorId === 'after-repeated-version')!.basisState, 'current');
  } finally {
    await w.close();
  }
});
