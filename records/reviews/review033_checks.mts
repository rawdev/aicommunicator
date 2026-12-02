// sol(Codex): 033 설계의 반례를 현재 history/merge/구버전 플러그인으로 확인한다.
// 033은 미구현이다. 아래는 구현 회귀 시험이 아니라 제안한 계약의 반례다.
// 실행: node --import tsx --test records/reviews/review033_checks.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AI_ID, HUMAN_ID, pluginSnapshot } from '../../packages/core/src/index.ts';
import { ok, runner, story, world } from '../../tests/conformance/helpers.ts';

test('F1a: 참여자 revision에 넣은 서로 다른 버전 갱신은 instance 부딪힘을 만든다', async () => {
  const w = await world();
  try {
    await w.tx(async (tx) => {
      const before = (await w.engine.history.commonState(tx)).get('p1')!.content as Record<string, unknown>;
      await w.engine.history.appendParticipantRevision(tx, AI_ID, {
        kind: 'op', participant: AI_ID, summary: '0.2.0 첫 쓰기에 버전 변경을 함께 넣음',
        changes: [{ record: 'p1', type: 'instance', owner: null, before, after: { ...before, version: '0.2.0', digest: 'code-02' } }],
      });
      const human = await w.engine.history.appendParticipantRevision(tx, HUMAN_ID, {
        kind: 'op', participant: HUMAN_ID, summary: '0.3.0 첫 쓰기에 버전 변경을 함께 넣음',
        changes: [{ record: 'p1', type: 'instance', owner: null, before, after: { ...before, version: '0.3.0', digest: 'code-03' } }],
      });
      const result = await w.engine.merge.mergeUpTo(tx, AI_ID, human);
      assert.ok(result.conflicts.some((c) => c.record === 'p1' && c.reason === 'same_record'));
    });
  } finally { await w.storage.close(); }
});

test('F1b: private revision의 버전 갱신은 common을 검사하는 구버전 writer를 막지 않는다', async () => {
  const w = await world();
  try {
    await w.tx(async (tx) => {
      const before = (await w.engine.history.commonState(tx)).get('p1')!.content as Record<string, unknown>;
      await w.engine.history.appendParticipantRevision(tx, AI_ID, {
        kind: 'op', participant: AI_ID, summary: '0.2.0으로 먼저 씀',
        changes: [{ record: 'p1', type: 'instance', owner: null, before, after: { ...before, version: '0.2.0', digest: 'code-02' } }],
      });
      assert.equal(((await w.engine.history.view(tx, AI_ID)).get('p1')!.content as { version: string }).version, '0.2.0');
      assert.equal((await w.engine.pluginOf(tx)).manifest.version, '0.1.0');
    });
    // 기준 h1이므로 위 AI revision을 합치지 않고 구버전 코드가 새 쓰기에 성공한다.
    ok(await w.apply(w.human, w.first, [{ op: 'row.add', input: { list: 'scene', lines: ['구버전의 쓰기'] } }]));
  } finally { await w.storage.close(); }
});

test('F2: 같은 dataVersion 1이어도 0.1.0 project는 새 para 내용을 읽어 주지 못한다', () => {
  assert.equal(story.manifest.version, '0.1.0');
  assert.equal(story.manifest.dataVersion, 1);
  const body = '사람이 정한 본문은 이 문장이다';
  const records = new Map([
    ['s1', { id: 's1', type: 'row', owner: 'p1', content: { list: 'scene', order: 'V' }, rev: 'h1' }],
    ['l1', { id: 'l1', type: 'line', owner: 'p1', content: { row: 's1', order: 'V', text: ['장면의 뼈대'] }, rev: 'h1' }],
    // novel.md가 dataVersion 1을 유지하며 더하려는 record 모양이다.
    ['b1', { id: 'b1', type: 'para', owner: 'p1', content: { scene: 's1', order: 'V', text: [body] }, rev: 'h2' }],
  ]);
  const snapshot = pluginSnapshot(records);
  assert.ok(JSON.stringify(snapshot).includes(body));
  const projected = runner.call(story, 'project', [snapshot, null, []]);
  assert.ok(!('error' in projected));
  assert.ok(!JSON.stringify(projected).includes(body));
});
