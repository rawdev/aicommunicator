// restore 로 공통 revision 에 돌아갈 때의 내용(2026-12-06). 돌아갈 내용은 요청자가 그때 보던 상태, 곧 그때의 공통 상태 위에 요청자의 그때까지
// 공통에 들지 않은 revision 을 얹은 것이다. 공통 상태만 쓰면 사람의 화면이 열리지 않아 공통에 들지 않은 AI 의 변경이 다른 화면에서까지 지워졌다
// (packages/core/check/exchange.check.mjs 6단계).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OperationOk, RecordId } from '@aic/protocol';
import { AI_ID, HUMAN_ID } from '../../packages/core/src/index.ts';
import { COMMON } from '../../packages/core/src/store/store.ts';
import { ok, world, type World } from './helpers.ts';

let counter = 0;
const rid = () => `rs-${(counter += 1)}`;

/** 그 참여자가 지금 보는 인물(node)의 이름. 화면(owner)마다 나눈다. */
async function names(w: World, who: string) {
  const view = await w.tx((t) => w.engine.history.view(t, who));
  const out: Record<string, string[]> = {};
  for (const r of view.values()) {
    if (r.type !== 'node' || !r.owner) continue;
    (out[r.owner] ??= []).push((r.content as { name: string }).name);
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}

const changesOf = (w: World, rev: string) => w.tx((t) => t.changesOf(rev));

const addInstance = async (w: World) =>
  ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: RecordId };

test('공통 revision 으로 restore 하면 AI 가 그때까지 쓴, 아직 공통에 들지 않은 변경은 남고 그 뒤의 변경만 돌아간다', async () => {
  const w = await world();
  // h2: AI 가 p1 에 둘을 더한다(AI 의 갈래, 공통에 들지 않는다)
  ok(await w.apply(w.ai, w.first, [
    { op: 'node.add', input: { name: '철수', kind: '인물' } },
    { op: 'node.add', input: { name: '영희', kind: '인물' } },
  ]));
  // 공통 revision: 화면 하나를 더한다. AI 의 앞 변경은 여전히 공통에 들지 않았다
  const common = await addInstance(w);
  assert.equal((await w.tx((t) => t.revisionInfo(common.revision)))?.branch, COMMON);
  assert.equal(await w.tx(async (t) => (await w.engine.history.pendingRevisions(t, AI_ID)).length), 1);
  // 그 뒤 AI 가 하나 더 더한다
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '민수', kind: '인물' } }]));
  assert.deepEqual(await names(w, AI_ID), { p1: ['민수', '영희', '철수'] });

  const r = ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: common.revision }));
  assert.deepEqual(await names(w, AI_ID), { p1: ['영희', '철수'] }, '공통 revision 때 AI 가 보던 상태로 돌아가야 한다');
  const changes = await changesOf(w, r.revision);
  assert.equal(changes.length, 1, JSON.stringify(changes));
  assert.equal(changes[0].after, null);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('공통 revision 뒤에 공통에 든 AI 의 변경도 그때 AI 가 보던 것이므로 restore 가 지우지 않는다', async () => {
  const w = await world();
  ok(await w.apply(w.ai, w.first, [{ op: 'node.add', input: { name: '철수', kind: '인물' } }]));
  const common = await addInstance(w);
  // 사람의 요청이 AI 의 앞 변경을 공통에 넣는다(공통 revision 보다 뒤)
  ok(await w.apply(w.human, await w.latest(), [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  assert.equal(await w.tx(async (t) => (await w.engine.history.pendingRevisions(t, AI_ID)).length), 0);
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '영희', kind: '인물' } }]));

  // 사람의 메모도 공통 revision 뒤의 것이라 돌아가므로 사람의 답이 있어야 한다
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: common.revision, chosenByHuman: '되돌려' }));
  assert.deepEqual(await names(w, AI_ID), { p1: ['철수'] });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('사람의 restore 도 같다. 공통 revision 때 사람이 보던, 아직 공통에 들지 않은 사람의 변경은 남는다', async () => {
  const w = await world();
  ok(await w.apply(w.human, w.first, [{ op: 'node.add', input: { name: '사람의 인물', kind: '인물' } }]));
  const common = ok(await w.engine.addInstance(w.human, { requestId: rid(), base: await w.latest(), package: 'aic.story', title: '둘째' }));
  assert.equal(await w.tx(async (t) => (await w.engine.history.pendingRevisions(t, HUMAN_ID)).length), 1);
  ok(await w.apply(w.human, await w.latest(), [{ op: 'node.add', input: { name: '나중의 인물', kind: '인물' } }]));

  ok(await w.engine.restore(w.human, { requestId: rid(), base: await w.latest(), to: common.revision }));
  assert.deepEqual(await names(w, HUMAN_ID), { p1: ['사람의 인물'] });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});
