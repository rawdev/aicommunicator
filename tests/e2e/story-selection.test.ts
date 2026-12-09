// 스토리 화면에서 고른 줄과 인물을 말과 함께 AI 에게 보낸다(032 30절, rawdev 2026-11-25 "선택하면 AI 에게 보내는 창이 나타나게").
// 코어의 shareSelection 으로 보내고, AI 가 read_selection 으로 읽는 글은 스토리 논리의 describeSelection 이 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_ID, snapshotOf } from '../../packages/core/src/index.ts';
import { ConceptScreens } from '../../packages/core/src/concept/concept.ts';
import { Generations } from '../../packages/core/src/generation/generation.ts';
import { ok, runner, sample, story, world } from '../conformance/helpers.ts';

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

test('고른 본문 문단은 든 장면, 장면 안의 차례, 지금 글, para.edit 나 para.update 로 고치라는 말로 나오고, 지운 문단은 gone 에 든다(novel.md 24절)', async () => {
  const w = await world();
  try {
    const s = await sample(w);
    const r = ok(await w.apply(w.ai, s.rev, [
      { op: 'row.update', input: { row: s.$장면1, title: '역' } },
      { op: 'para.add', as: '$b1', input: { scene: s.$장면1, text: '역 앞은 눈이었다. [영희](' + s.$영희 + ')는 늦었다.' } },
      { op: 'para.add', as: '$b2', input: { scene: s.$장면1, text: '기차가 들어왔다.' } },
      { op: 'para.add', as: '$b3', input: { scene: s.$장면2, text: '눈'.repeat(850) } },
    ]));
    const { $b1: b1, $b2: b2, $b3: b3 } = r.ids;
    const concepts = new ConceptScreens(w.engine, w.reads);
    const gens = new Generations(w.engine, w.reads);
    const base = await w.latest();
    // 코어의 shareSelection 은 그 화면의 record 면 받으므로 문단 id 도 그대로 받는다
    const shared = await concepts.shareSelection({ ...w.human, tool: { name: 'host' } }, null, {
      base, role: 'change', said: '이 문단들을 다듬어', payload: payload(base, [b2, s.$장면2, b1, b3], { [b2]: 'Scene 1, paragraph 2' }), records: [b2, s.$장면2, b1, b3],
    });
    assert.equal(shared.ok, true, JSON.stringify(shared));
    const text = (await gens.readAnySelection({ ...w.ai, participant: AI_ID })).text;
    // 표시가 없고 짧은 문단은 글 그대로이고 고치는 방법만 붙는다
    assert.ok(text.includes([
      `Selected body paragraph (${b2}): paragraph 2 of 2 in [Scene 1: 역](${s.$장면1}).`,
      '  Text: 기차가 들어왔다.',
      `  To change part of it, use para.edit with para ${b2} and the exact text. Use para.update only to rewrite it whole.`,
    ].join('\n')), text);
    // 표시는 다른 줄처럼 이름만 남기고, 고치기 전에 장면을 범위에 넣어 읽으라고 적는다
    assert.ok(text.includes([
      `Selected body paragraph (${b1}): paragraph 1 of 2 in [Scene 1: 역](${s.$장면1}).`,
      '  Text: 역 앞은 눈이었다. 영희는 늦었다.',
      `  The text above leaves out its marks. Read it with scene ${s.$장면1} in scope before you change it.`,
      `  To change part of it, use para.edit with para ${b1} and the exact text. Use para.update only to rewrite it whole.`,
    ].join('\n')), text);
    // 긴 문단은 800 글자에서 자르고 남은 수를 적는다
    assert.ok(text.includes([
      `Selected body paragraph (${b3}): paragraph 1 of 1 in [Scene 2](${s.$장면2}).`,
      `  Text: ${'눈'.repeat(800)} ... (50 more characters)`,
      `  The text above is cut short. Read it with scene ${s.$장면2} in scope before you change it.`,
      `  To change part of it, use para.edit with para ${b3} and the exact text. Use para.update only to rewrite it whole.`,
    ].join('\n')), text);
    assert.ok(!text.includes('눈'.repeat(801)), '자른 뒤의 글은 싣지 않는다');
    // 줄과 섞어 고른 차례대로 적는다
    const at = [`Selected body paragraph (${b2})`, `Selected row: [Scene 2](${s.$장면2})`, `Selected body paragraph (${b1})`, `Selected body paragraph (${b3})`].map((x) => text.indexOf(x));
    assert.ok(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])), `고른 차례로 적는다: ${at.join(', ')}`);

    // 그 뒤에 지운 문단은 화면이 보낸 이름표로 지워졌다고 적고, 남은 문단의 차례는 지금 상태로 적는다
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'para.remove', input: { para: b2 } }]));
    const after = (await gens.readAnySelection({ ...w.ai, participant: AI_ID }, (shared as { selection: string }).selection)).text;
    assert.ok(after.includes(`Scene 1, paragraph 2 (${b2}) was selected but has been removed since.`), after);
    assert.ok(after.includes(`Selected body paragraph (${b1}): paragraph 1 of 1 in [Scene 1: 역](${s.$장면1}).`), after);
    assert.ok(!after.includes(`Selected body paragraph (${b2})`), after);

    // 논리를 바로 불러 targets 와 gone 을 본다
    const snap = await w.tx(async (t) => snapshotOf(await w.engine.history.view(t, w.ai.participant)));
    const d = runner.call(story, 'describeSelection', [snap, { selection: payload(base, [b2, b1, b3], { [b2]: 'Scene 1, paragraph 2' }), redrawn: null }]) as { targets: string[]; gone: string[] };
    assert.deepEqual([...d.targets], [b1, b3]);
    assert.deepEqual([...d.gone], [b2]);
  } finally {
    await w.storage.close();
  }
});
