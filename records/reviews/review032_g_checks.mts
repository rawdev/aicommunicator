// 02cb2d4에서 관찰한 계약 차이를 기록한다. 아래 검사는 모의 서버와 메모리 DB만 쓴다.
// node --import tsx --test records/reviews/review032_g_checks.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolSchemas } from '@aic/link-protocol';
import { fixedConnections, Generations, Links, mcpCaller, schemaDifference, Switches, vendorCheck } from '../../packages/core/src/index.ts';
import { fixture } from '../../tests/fixtures/fixture-plugin.ts';
import { LinkTestServer } from '../../tests/fixtures/link-server.ts';
import { world } from '../../tests/conformance/helpers.ts';

test('연결을 교체하면 AI가 마지막으로 읽은 비용과 직후 전송 비용이 다를 수 있다', async () => {
  const w = await world('sqlite::memory:', [fixture]);
  const free = new LinkTestServer({ costs: { send: 'free' } });
  const paid = new LinkTestServer({ costs: { send: 'paid' } });
  const connection = (name: string) => fixedConnections({ vendor: { transport: 'http', url: 'https://' + name + '.example/mcp' } });
  w.engine.connections = connection('free');
  const links = new Links(w.engine, { transports: async (_, def) =>
    (def.transport === 'http' && def.url === 'https://free.example/mcp' ? free : paid).connect() });
  try {
    const gens = new Generations(w.engine, w.reads);
    const start = await gens.begin(w.ai, { requestId: 'gen', base: w.first, medium: 'text' });
    assert.ok(start.ok);
    const artifact = await gens.finish(w.ai, { generation: start.generation, body: '<<k1>>\n작업' });
    assert.ok(artifact.ok);
    const added = await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), connection: 'vendor' });
    assert.ok(added.ok);
    const sw = new Switches(w.engine);
    const proposal = await sw.propose(w.ai, { requestId: 'propose', base: await w.latest(), to: 'p2' });
    assert.ok(proposal.ok);
    const move = await sw.act(w.human, { requestId: 'agree', base: await w.latest(), proposal: proposal.proposal.id, action: 'agree' });
    assert.ok(move.ok && move.switched);
    const before = await links.readLink(w.ai, { refresh: true });
    assert.ok(before.ok);
    assert.equal(before.costs?.send, 'free');
    w.engine.connections = connection('paid');
    const read = await links.readLink(w.ai);
    assert.ok(read.ok);
    assert.equal(read.costs?.send, 'free');
    const send = await links.send(w.ai, { requestId: 'send', artifact: artifact.artifact });
    assert.ok(send.ok);
    assert.equal(send.transmission.cost, 'paid');
    assert.equal(paid.callsOf('aic_send').length, 1);
  } finally {
    await links.close();
    await w.storage.close();
  }
});

test('필수 칸 목록의 순서만 달라도 점검기가 차이를 보고한다', () => {
  const original = toolSchemas('aic_send').inputSchema;
  const reordered = { ...original, required: [...original.required as string[]].reverse() };
  assert.match(schemaDifference(original, reordered) ?? '', /required/);
});

test('제조사가 밝힌 바이트 한도를 지키면 고정 시험 꾸러미 때문에 보내기 점검이 실패한다', async () => {
  const maxBundleBytes = 350;
  const server = new LinkTestServer({ limits: { maxBundleBytes } });
  const caller = mcpCaller(() => server.connect());
  const sizes: number[] = [];
  try {
    const steps = await vendorCheck({
      ...caller,
      async call(tool, args) {
        if (tool === 'aic_send') {
          const size = Buffer.byteLength(JSON.stringify(args.bundle));
          sizes.push(size);
          if (size > maxBundleBytes) return { kind: 'response', result: { content: [], isError: true, structuredContent: { error: 'TOO_LARGE', message: 'Bundle exceeds the declared byte limit.' } } };
        }
        return caller.call(tool, args);
      },
    }, { write: true });
    assert.ok(sizes[0] > maxBundleBytes);
    assert.ok(steps.some(s => s.name.startsWith('보내기(aic_send)') && s.result === 'fail' && s.reason.includes('TOO_LARGE')));
  } finally {
    await caller.close();
  }
});
