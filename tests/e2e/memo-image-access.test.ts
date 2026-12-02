// Sol E 리뷰에서 옮긴 시험: 유효한 키여도 이 작업의 참여자가 아니면 그림을 내주지 않는 정상 경계.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Auth } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { fixture } from '../fixtures/fixture-plugin.ts';
import { ok, world } from '../conformance/helpers.ts';

test('유효한 키의 참여자가 이 작업의 branch가 없으면 그림 경로는 403이다', async () => {
  const w = await world('sqlite::memory:', [fixture]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const digest = createHash('sha256').update(png).digest('hex');
  ok(await w.apply(w.ai, w.first, [{ op: 'core.memo.add', input: { external: { tool: '시험 그림', image: { mediaType: 'image/png', data: png.toString('base64') } } } }]));
  // 작업을 만든 뒤 등록해 이 작업의 branch를 주지 않는다. 기본 참여자는 새 작업 모두에 들어가므로 따로 등록해야 한다.
  await w.storage.ensureParticipants([{ id: 'sol-review-outsider', kind: 'human', name: '이 작업 밖의 시험 참여자' }]);
  const auth = new Auth(w.storage);
  const outsider = await auth.issue('sol-review-outsider');
  const member = await auth.issue(w.human.participant);
  const server = await startCoreServer({ engine: w.engine, auth, plugins: new Map([[fixture.manifest.id, fixture]]), port: 0 });
  try {
    const url = `${server.url}/api/documents/${w.documentId}/blobs/${digest}`;
    const allowed = await fetch(url, { headers: { authorization: `Bearer ${member}` } });
    assert.equal(allowed.status, 200);
    assert.ok(Buffer.from(await allowed.arrayBuffer()).equals(png));
    const denied = await fetch(url, { headers: { authorization: `Bearer ${outsider}` } });
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: 'forbidden' });
    assert.equal((await fetch(url)).status, 401);
  } finally { await server.close(); await w.storage.close(); }
});
