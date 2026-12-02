// 스토리 화면에서 고른 줄과 인물을 말과 함께 AI 에게 보낸다(032 30절, rawdev 2026-11-25 "선택하면 AI 에게 보내는 창이 나타나게").
// 코어의 shareSelection 으로 보내고, AI 가 read_selection 으로 읽는 글은 스토리 논리의 describeSelection 이 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_ID } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { Generations } from '../../packages/core/src/generation/generation.ts';
import { ok, sample, world } from '../conformance/helpers.ts';

const payload = (rev: string, records: string[], labels: Record<string, string> = {}) => ({ format: 'aic.story/selection-1', rev, records, labels });

test('고른 사실 줄과 인물을 보내면 read_selection 이 지금 줄과 인물 설명, 사람의 말을 돌려준다', async () => {
  const w = await world();
  try {
    const s = await sample(w);
    const concepts = new ConceptScreens(w.engine, w.reads);
    const gens = new Generations(w.engine, w.reads);
    const base = await w.latest();
    const shared = await concepts.shareSelection({ ...w.human, tool: { name: 'host' } }, null, {
      base, role: 'change', said: '이 사실을 더 자세히', payload: payload(base, [s.$사실, s.$철수]), records: [s.$사실, s.$철수],
    });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    const read = await gens.readAnySelection({ ...w.ai, participant: AI_ID });
    assert.match(read.text, new RegExp(`Selected row: \\[Fact\\]\\(${s.$사실}\\)`));
    assert.match(read.text, /열 살 여름, 철수는 냇가에서 혼자 놀았다/);
    assert.match(read.text, new RegExp(`Selected 인물: \\[철수\\]\\(${s.$철수}\\)`));
    assert.match(read.text, /"이 사실을 더 자세히"/);

    // 장면을 고르면 본문이 있는지도 적고, 그 뒤에 지운 줄은 지워졌다고 적는다
    const scene = await concepts.shareSelection({ ...w.human, tool: { name: 'host' } }, null, {
      base, role: 'change', said: '여기', payload: payload(base, [s.$장면1], { [s.$장면1]: 'Scene 1' }), records: [s.$장면1],
    });
    assert.equal(scene.ok, true, JSON.stringify(scene));
    assert.match((await gens.readAnySelection({ ...w.ai, participant: AI_ID })).text, /Selected row: \[Scene 1\][\s\S]*The scene has no body text yet/);
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'row.remove', input: { row: s.$장면1 } }]));
    const after = await gens.readAnySelection({ ...w.ai, participant: AI_ID }, (scene as { selection: string }).selection);
    assert.match(after.text, new RegExp(`Scene 1 \\(${s.$장면1}\\) was selected but has been removed since`));
  } finally {
    await w.storage.close();
  }
});

test('모양이 틀린 선택은 스토리 논리가 설명하지 않고 거절한다', async () => {
  const w = await world();
  try {
    await sample(w);
    const base = await w.latest();
    const concepts = new ConceptScreens(w.engine, w.reads);
    const gens = new Generations(w.engine, w.reads);
    const shared = await concepts.shareSelection({ ...w.human, tool: { name: 'host' } }, null, { base, role: 'reference', said: '?', payload: { format: 'other/1' }, records: [] });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    assert.match((await gens.readAnySelection({ ...w.ai, participant: AI_ID })).text, /aic\.story\/selection-1/);
  } finally {
    await w.storage.close();
  }
});
