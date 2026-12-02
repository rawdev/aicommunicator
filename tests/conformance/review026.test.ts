// records/experiments/026_fable_review_stage1.md 의 재현(P 번호)과, 시험이 지키지 않던 규칙(M 번호)을 지키는 시험.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOperationRequest } from '@aic/protocol';
import { snapshotOf } from '../../packages/core/src/index.ts';
import { fail, ok, runner, sample, story, world, type World } from './helpers.ts';

type W = World;
const common = async (w: W, id: string) => (await w.tx(async (t) => (await w.engine.history.commonState(t)).get(id)?.content)) as any;
const viewOf = async (w: W, who: { participant: string }, id: string) => (await w.tx(async (t) => (await w.engine.history.view(t, who.participant)).get(id)?.content)) as any;
const validateOf = (w: W, who: { participant: string }) =>
  w.tx(async (t) => {
    const snap = snapshotOf(await w.engine.history.view(t, who.participant)) as any;
    return runner.call(story, 'validate', [snap, Object.keys(snap.records)]).filter((v) => v.level === 'error');
  });

async function start() {
  const w = await world();
  const s = await sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  return { w, s, line };
}

/** 사람이 견본을 공통에 넣은 뒤, AI 와 사람이 같은 글 줄을 다르게 고쳐 부딪힌 상태. */
async function conflicted(extraAi: Array<{ op: string; input: Record<string, unknown> }> = []) {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람 것' } }]));
  const a1 = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }, ...extraAi]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1, JSON.stringify(h2.conflicts));
  return { w, s, line, h0, a1, h1, h2, c: h2.conflicts[0] };
}

// 2.1절. 부딪힌 record 를 한 번 더 고쳐도 풀 수 있다
test('P6 부딪힌 record 를 요청자가 또 고쳐도, 다시 읽으면 바로 풀 수 있다', async () => {
  const { w, line, c } = await conflicted();
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: 'AI 의 둘째 글' } }]));
  const read = await w.concept(w.human);
  const side = read.conflicts[0].sides.find((x) => x.name === 'AI')!;
  assert.equal(side.revision, a2.revision, '읽을 때 쪽이 지금 값으로 맞춰진다');
  assert.match(JSON.stringify(side.content), /AI 의 둘째 글/);
  ok(await w.apply(w.human, read.base, [{ op: 'line.update', input: { line, text: '고른 글' } }], { resolves: [c.id] }));
  assert.match(JSON.stringify(await common(w, line)), /고른 글/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('P9b AI 가 같은 줄을 고쳐 사람의 값에 맞추면 부딪힘이 저절로 풀린다', async () => {
  const { w, line, a1 } = await conflicted();
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h3 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '또' } }]));
  assert.deepEqual(h3.conflicts, []);
  assert.deepEqual(h3.merged?.revisions, [a1.revision, a2.revision]);
  assert.match(JSON.stringify(await common(w, line)), /사람의 글/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('P9 사람이 같은 줄을 두 번 고쳐 끝내 AI 와 같아지면 부딪히지 않는다', async () => {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: '같아질 글' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '첫 고침' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'line.update', input: { line, text: '같아질 글' } }]));
  const h3 = ok(await w.apply(w.human, h2.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.deepEqual(h3.conflicts, []);
  const a = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.deepEqual(a.conflicts, []);
  assert.match(JSON.stringify(await common(w, line)), /같아질 글/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('고르는 동안 생긴 변경을 담지 않은 기준의 보정은 거절한다', async () => {
  const { w, line, c } = await conflicted();
  const seen = (await w.concept(w.human)).base;
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: 'AI 가 또 고침' } }]));
  fail(await w.apply(w.human, seen, [{ op: 'line.update', input: { line, text: '이걸로' } }], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '이걸로' } }], { resolves: [c.id] }));
});

test('M12 부딪힘을 담지 않은 옛 기준의 보정은 거절한다', async () => {
  const { w, a1, c } = await conflicted();
  fail(await w.apply(w.ai, a1.revision, [], { resolves: [c.id], take: 'theirs' }), 'STALE_BASE', 'conflict_not_seen');
});

// 2.2절. AI 가 자기 변경을 철회할 수 있다
test('P1 AI 가 자기 삭제를 take: theirs 로 철회한다', async () => {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.remove', input: { line } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts[0];
  const base = (await w.concept(w.ai)).base;
  fail(await w.apply(w.ai, base, [], { resolves: [c.id] }), 'CONFLICT', 'human_change_discarded');
  const r = ok(await w.apply(w.ai, base, [], { resolves: [c.id], take: 'theirs' }));
  assert.deepEqual(r.withdrawn, [a.revision]);
  assert.match(r.summary, new RegExp(`Withdrawn revisions: ${a.revision}`));
  assert.match(JSON.stringify(await common(w, line)), /사람의 글/);
  assert.match(JSON.stringify(await viewOf(w, w.ai, line)), /사람의 글/);
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  await w.tx(async (t) => assert.deepEqual(await w.engine.refs.rebuild(t, runner, story), { ok: true, differences: [] }));
});

test('P1b AI 가 자기 삭제를 철회하면 플러그인이 함께 고친 것까지 돌아온다', async () => {
  const { w, s } = await start();
  const seen = (await w.concept(w.human)).base;
  const h0 = ok(await w.apply(w.human, seen, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  assert.equal(a2.conflicts.length, 1);
  const c = a2.conflicts[0];
  assert.equal(c.reason, 'ref_deleted');
  const r = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [], { resolves: [c.id], take: 'theirs' }));
  assert.deepEqual(r.withdrawn, [a.revision]);
  assert.ok(await common(w, s.$철수));
  assert.ok(await common(w, h1.created[0]));
  const relation = await w.tx(async (t) => [...(await w.engine.history.commonState(t)).values()].filter((x) => x.type === 'relation'));
  assert.equal(relation.length, 1, 'relation 이 그대로다');
  assert.match(JSON.stringify(await common(w, s.result.created.find((id) => id.startsWith('l'))!)), /"node":"n1"/, '표시가 그대로다');
  assert.deepEqual(await validateOf(w, w.ai), []);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('take 의 형식을 검사한다', async () => {
  const r = { requestId: 'x', base: 'h1' };
  assert.equal(checkOperationRequest({ ...r, steps: [], resolves: ['c1'], take: 'mine' }), null);
  assert.ok(checkOperationRequest({ ...r, steps: [], resolves: ['c1'], take: 'other' }));
  assert.ok(checkOperationRequest({ ...r, steps: [{ op: 'x' }], take: 'mine' }), 'resolves 없음');
  assert.ok(checkOperationRequest({ ...r, steps: [{ op: 'x' }], resolves: ['c1'], take: 'mine' }), '조작과 함께 보내지 않는다');
});

// 2.3절. 보정이 넣는 변경을 남은 revision 과 바로 견준다
test('P15 보정이 넣은 삭제를 상대의 남은 revision 이 가리키면 그 응답에 부딪힘이 나온다', async () => {
  const { w, s, line } = await start();
  const seen = (await w.concept(w.human)).base;
  const a1 = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'C' } }]));
  const a2 = ok(await w.apply(w.ai, a1.revision, [{ op: 'line.add', input: { parent: s.$장면1, text: '[영희](n3)가 웃는다' } }]));
  const h1 = ok(
    await w.apply(w.human, seen, [
      { op: 'node.remove', input: { node: s.$영희 } },
      { op: 'line.update', input: { line, text: 'B' } },
    ]),
  );
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  assert.equal(await common(w, a2.created[0]), undefined, '부딪힌 곳에서 멈추어 뒤 revision 은 합치지 않는다');
  const r = ok(await w.apply(w.human, (await w.concept(w.human)).base, [], { resolves: [h2.conflicts[0].id] }));
  assert.equal(await common(w, s.$영희), undefined);
  assert.equal(r.conflicts.length, 1, '남은 revision 과 어긋난 것을 바로 알린다');
  assert.equal(r.conflicts[0].record, a2.created[0]);
  assert.equal(r.conflicts[0].reason, 'ref_deleted');
  assert.equal((await w.concept(w.ai)).conflicts.length, 1);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  assert.ok(h1);
});

test('P16 반대 방향도 보정 응답에 부딪힘이 나온다', async () => {
  const { w, s, line } = await start();
  const seen = (await w.concept(w.human)).base;
  const h1 = ok(await w.apply(w.human, seen, [{ op: 'line.update', input: { line, text: '사람 B' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'line.add', input: { parent: s.$장면1, text: '[영희](n3)를 본다' } }]));
  ok(
    await w.apply(w.ai, s.rev, [
      { op: 'node.remove', input: { node: s.$영희 } },
      { op: 'line.update', input: { line, text: 'AI C' } },
    ]),
  );
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  assert.ok(a2.conflicts.length >= 1);
  const same = a2.conflicts.filter((c) => c.record === line);
  assert.equal(same.length, 1);
  const r = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: '사람 B' } }], { resolves: [...a2.conflicts.map((c) => c.id)] }));
  assert.ok(r.conflicts.some((c) => c.record === h2.created[0] && c.reason === 'ref_deleted'), JSON.stringify(r.conflicts));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// 2.4절
test('P14 같은 record 의 두 종류 부딪힘은 따로 적고 함께 푼다', async () => {
  const w = await world();
  const s = await sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: '[철수](n1)가 다시 온다' } }]));
  // 사람이 철수를 지우면 그 줄의 표시도 보통 글로 바뀐다. AI 는 같은 줄을 고치며 철수를 가리킨다.
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const onLine = h2.conflicts.filter((c) => c.record === line);
  assert.deepEqual(onLine.map((c) => c.reason).sort(), ['ref_deleted', 'same_record']);
  const same = onLine.find((c) => c.reason === 'same_record')!;
  assert.deepEqual(same.sides.map((x) => x.record), [line, line]);
  const ref = onLine.find((c) => c.reason === 'ref_deleted')!;
  assert.deepEqual(ref.sides.map((x) => x.record), [line, s.$철수]);
  // M10 하나만 풀면 거절한다
  fail(await w.apply(w.ai, (await w.concept(w.ai)).base, [], { resolves: [same.id], take: 'theirs' }), 'CONFLICT', 'partial_resolution');
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [], { resolves: onLine.map((c) => c.id), take: 'theirs' }));
  assert.equal(await common(w, s.$철수), undefined);
  assert.doesNotMatch(JSON.stringify(await common(w, line)), /다시 온다/);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// 2.5절. 통째로 고르면 함께 고친 것까지 돌아온다
test('P4 사람의 말과 함께 AI 쪽을 고르면 사람의 삭제가 통째로 철회된다', async () => {
  const { w, s } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts[0];
  assert.equal(c.reason, 'ref_deleted');
  const base = (await w.concept(w.ai)).base;
  fail(await w.apply(w.ai, base, [], { resolves: [c.id], take: 'mine' }), 'CONFLICT', 'human_change_discarded');
  // 고르지 않고 자기 줄을 그대로 두면 가리키는 대상이 없어 거절된다. 코어가 대상을 되살리지 않는다.
  fail(await w.apply(w.ai, base, [], { resolves: [c.id] }), 'INVALID_STATE', 'dangling_ref');
  const r = ok(await w.apply(w.ai, base, [], { resolves: [c.id], take: 'mine', chosenByHuman: '철수는 살려 둬' }));
  assert.deepEqual(r.withdrawn, [h1.revision]);
  assert.ok(await common(w, s.$철수));
  assert.ok(await common(w, a.created[0]));
  assert.equal(await w.tx(async (t) => [...(await w.engine.history.commonState(t)).values()].filter((x) => x.type === 'relation').length), 1);
  assert.match(JSON.stringify(await common(w, s.result.created.find((id) => id.startsWith('l'))!)), /"node":"n1"/);
  assert.deepEqual(await validateOf(w, w.human), []);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('P4b M39 사람이 AI 의 삭제를 고르지 않으면 그 삭제가 통째로 철회된다', async () => {
  const { w, s } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  assert.equal(h2.conflicts[0].reason, 'ref_deleted');
  assert.equal(h2.conflicts[0].record, h1.created[0], '이 revision 이 지운 것을 상대가 가리킨다');
  const r = ok(await w.apply(w.human, (await w.concept(w.human)).base, [], { resolves: [h2.conflicts[0].id], take: 'mine' }));
  assert.deepEqual(r.withdrawn, [a.revision]);
  assert.equal(await w.tx(async (t) => [...(await w.engine.history.commonState(t)).values()].filter((x) => x.type === 'relation').length), 1);
  assert.ok(await common(w, s.$철수));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

// 2.6절. 결과가 같으면 과정은 묻지 않는다(011 9.3절)
test('P2 사람이 바꿨다 되돌린 줄은 부딪히지 않는다', async () => {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const original = (await common(w, line)).text;
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '잠깐' } }]));
  const back = '열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다';
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'line.update', input: { line, text: back } }]));
  assert.deepEqual((await viewOf(w, w.human, line)).text, original);
  const h3 = ok(await w.apply(w.human, h2.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.deepEqual(h3.conflicts, []);
  assert.deepEqual(h3.merged?.revisions, [a.revision]);
  assert.match(JSON.stringify(await common(w, line)), /AI 의 글/);
  assert.match(JSON.stringify(await viewOf(w, w.human, line)), /AI 의 글/, '되돌린 쪽의 화면에도 공통의 값이 보인다');
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.deepEqual(a2.conflicts, []);
  const h4 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '또' } }]));
  assert.deepEqual(h4.conflicts, []);
  assert.match(JSON.stringify(await common(w, line)), /AI 의 글/, '되돌린 revision 이 합쳐져도 공통을 덮어쓰지 않는다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('무작위 시험 씨앗 8 스티커를 붙였다 떼어 원래대로 둔 사이 상대가 스티커와 메모를 지우면, 지운 쪽을 따른다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '메모' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m' } },
    ]),
  );
  const sticker = m.ids.$st;
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a1 = ok(await w.apply(w.ai, m.revision, [{ op: 'sticker.attach', input: { sticker, target: s.$장면1 } }]));
  const a2 = ok(await w.apply(w.ai, a1.revision, [{ op: 'sticker.attach', input: { sticker, target: null } }]));
  // 같은 요청에서 스티커를 먼저 떼었으므로 경고 없이 지워진다(029 3.3절)
  ok(
    await w.apply(w.human, h0.revision, [
      { op: 'sticker.remove', input: { sticker } },
      { op: 'core.memo.remove', input: { memo: m.ids.$m } },
    ]),
  );
  const a3 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.deepEqual(a3.conflicts, []);
  assert.equal(await viewOf(w, w.ai, sticker), undefined, 'AI 의 상태에 스티커만 남지 않는다');
  assert.deepEqual(await validateOf(w, w.ai), []);
  const h1 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '또' } }]));
  assert.deepEqual(h1.conflicts, []);
  assert.equal(await common(w, sticker), undefined);
  assert.equal(await common(w, m.ids.$m), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  assert.ok(a2);
});

test('P2b 바꿨다 되돌린 것을 합치면 변경 줄이 남지 않는다', async () => {
  const { w, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a0 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  const a1 = ok(await w.apply(w.ai, a0.revision, [{ op: 'line.update', input: { line, text: '잠깐' } }]));
  const a2 = ok(await w.apply(w.ai, a1.revision, [{ op: 'line.update', input: { line, text: '열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다' } }]));
  const h1 = ok(await w.apply(w.human, a2.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.ok(h1.merged);
  assert.deepEqual(h1.merged?.records.includes(line), false);
  const rows = await w.tx(async (t) => await t.changesOf(h1.merged!.revision));
  assert.ok(rows.every((c) => JSON.stringify(c.before) !== JSON.stringify(c.after)));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  assert.ok(h0);
});

// 2.7절
test('P12 M37 가리키는 대상이나 위치 기준이 기준 뒤에 바뀌면 알린다', async () => {
  const { w, s, line, c } = await conflicted();
  const old = (await w.concept(w.ai)).base;
  ok(
    await w.apply(
      w.human,
      (await w.concept(w.human)).base,
      [
        { op: 'line.update', input: { line, text: '보정' } },
        { op: 'node.update', input: { node: s.$철수, name: '철호' } },
        { op: 'row.move', input: { row: s.$장면1, after: s.$장면2 } },
      ],
      { resolves: [c.id] },
    ),
  );
  const r = ok(
    await w.apply(w.ai, old, [
      { op: 'line.add', input: { parent: s.$사실, text: '[철호](n1)가 온다' } },
      { op: 'row.add', input: { list: 'scene', after: s.$장면1, lines: ['끼어듦'] } },
    ]),
  );
  assert.ok(r.notices.some((n) => n.kind === 'ref_changed' && (n.detail as any).target === s.$철수), JSON.stringify(r.notices));
  assert.ok(r.notices.some((n) => n.kind === 'position_moved' && n.record === s.$장면1), JSON.stringify(r.notices));
});

// 6절의 살아남은 규칙들
test('M02 M05 처음 부딪힌 곳에서 멈추고, 뒤에 그 revision 이 그대로 합쳐지면 부딪힘이 풀린다', async () => {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a1 = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const a2 = ok(await w.apply(w.ai, a1.revision, [{ op: 'node.add', as: '$뒤', input: { name: '뒤' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.merged, null);
  assert.equal(await common(w, a2.ids.$뒤), undefined);
  // 사람이 AI 와 같게 고치면 다음 합치기에서 그대로 들어가고 부딪힘은 풀린다
  const h3 = ok(await w.apply(w.human, h2.revision, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const h4 = ok(await w.apply(w.human, h3.revision, [{ op: 'node.add', input: { name: '또' } }]));
  assert.deepEqual(h4.conflicts, []);
  assert.deepEqual(h4.merged?.revisions, [a1.revision, a2.revision]);
  await w.tx(async (t) => {
    assert.deepEqual(await w.engine.refs.rebuild(t, runner, story), { ok: true, differences: [] });
    assert.ok((await t.refsOfRevision(h4.merged!.revision)).length > 0, 'M07 합치기 revision 에 색인을 옮겨 적는다');
  });
});

test('M06 보정 조작이 상대의 부딪히지 않은 record 를 고치면 거절한다', async () => {
  const { w, s, line, c } = await conflicted([{ op: 'node.update', input: { node: 'n1', note: 'AI 의 설명' } }]);
  fail(
    await w.apply(
      w.human,
      (await w.concept(w.human)).base,
      [
        { op: 'line.update', input: { line, text: '고름' } },
        { op: 'node.update', input: { node: s.$철수, note: '사람의 설명' } },
      ],
      { resolves: [c.id] },
    ),
    'CONFLICT',
    'touches_unresolved',
  );
});

test('M20 M48 pastView 는 보정으로 처리된 revision 을 다시 얹지 않고, 보정 뒤 색인이 맞는다', async () => {
  const { w, line, c } = await conflicted();
  const r = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '보정한 글' } }], { resolves: [c.id] }));
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  const past = await w.tx(async (t) => (await w.engine.history.pastView(t, r.revision, a2.revision)).get(line)?.content) as any;
  assert.match(JSON.stringify(past), /보정한 글/);
  await w.tx(async (t) => assert.deepEqual(await w.engine.refs.rebuild(t, runner, story), { ok: true, differences: [] }));
});

test('M32 같은 값으로 고치면 변경 줄을 남기지 않는다', async () => {
  const { w, s, line } = await start();
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: '열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다' } }]));
  assert.deepEqual(await w.tx(async (t) => await t.changesOf(r.revision)), []);
});

test('M33 validate 의 오류: 메모가 아닌 것을 가리키는 스티커, 가리키는 대상 없음, relation 의 두 node 가 같음', async () => {
  const rec = (id: string, type: string, content: unknown) => ({ id, type, owner: 'p1', content });
  const codes = (records: Array<ReturnType<typeof rec>>, changed: string[]) =>
    runner.call(story, 'validate', [{ records: Object.fromEntries(records.map((r) => [r.id, r])) }, changed]).filter((v) => v.level === 'error').map((v) => v.code);
  const sticker = (memo: string, target: string | null) => rec('st1', 'sticker', { memo, target, basis: target ? 'target' : 'canvas', pos: [0, 0] });
  assert.deepEqual(codes([sticker('n1', null)], ['st1']), ['sticker_not_memo']);
  // 스티커의 메모는 코어 record 라 플러그인이 보지 않는다. 바뀐 스티커의 대상은 있어야 한다.
  assert.deepEqual(codes([sticker('memo1', null)], ['st1']), []);
  assert.deepEqual(codes([sticker('memo1', 'l9')], ['st1']), ['dangling_ref']);
  // 바뀌지 않은 스티커가 지운 줄을 가리켜도 거절하지 않는다. 무른 참조다(029 4절 5).
  assert.deepEqual(codes([sticker('memo1', 'l9')], ['l9']), []);
  assert.deepEqual(codes([rec('r1', 'relation', { a: 'n1', b: 'n1', name: 'x' }), rec('n1', 'node', { name: '가', kind: '', note: '' })], ['r1']), ['relation_same_node']);
  assert.deepEqual(codes([rec('l1', 'line', { parent: 'f9', order: 'V', text: ['글'] })], ['l1']), ['dangling_ref']);
  assert.deepEqual(codes([rec('l1', 'line', { parent: 'f1', order: 'V', text: ['글'] })], ['l1', 'f1']), ['dangling_ref']);
});

test('M38 M42 M53 되돌리기: 잘못된 상태는 거절하고, 기준 뒤에 바뀐 것과 없는 id 도 거절한다', async () => {
  const { w, s, line, c } = await conflicted();
  const old = (await w.concept(w.ai)).base;
  fail(await w.engine.restore(w.ai, { requestId: 'r-none', base: old, to: s.rev, records: ['n999'] }), 'TARGET_NOT_FOUND');
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '보정' } }], { resolves: [c.id] }));
  fail(await w.engine.restore(w.ai, { requestId: 'r-stale', base: old, to: s.rev, records: [line] }), 'STALE_BASE', 'record_changed_after_base');

  const w2 = await world();
  const s2 = await sample(w2);
  const removed = ok(await w2.apply(w2.ai, s2.rev, [{ op: 'node.remove', input: { node: s2.$철수 } }]));
  const l1 = s2.result.created.find((id) => id.startsWith('l'))!;
  fail(await w2.engine.restore(w2.ai, { requestId: 'r-bad', base: removed.revision, to: s2.rev, records: [l1] }), 'INVALID_STATE', 'dangling_ref');
});

test('M43 checkInstanceChange 는 남은 변경이 없어도 풀리지 않은 부딪힘이 있으면 막는다', async () => {
  const w = await world();
  await w.tx(async (t) => {
    await assert.doesNotReject(() => w.engine.checkInstanceChange(t, 'p1'));
    await t.insertConflict({ id: 'c9', record: 'n1', reason: 'same_record', sides: [] });
    await assert.rejects(() => w.engine.checkInstanceChange(t, 'p1'), /There are unresolved conflicts/);
  });
});

test('M44 양쪽이 번갈아 조작해 같은 부딪힘을 다시 찾아도 하나만 적는다', async () => {
  const { w, c } = await conflicted();
  for (let i = 0; i < 3; i += 1) {
    ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: `AI ${i}` } }]));
    ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: `사람 ${i}` } }]));
  }
  const all = await w.tx(async (t) => await t.openConflicts());
  assert.deepEqual(all.map((x) => x.id), [c.id]);
});

test('M49 rebuild 가 overlay 의 어긋남을 알아챈다', async () => {
  const { w, s } = await start();
  await w.tx(async (t) => {
    await t.replaceOverlay(w.ai.participant, [{ id: s.$철수, type: 'node', owner: 'p1', content: { name: '끼어듦', kind: '', note: '' }, rev: s.rev }]);
    const report = await w.engine.history.rebuild(t);
    assert.equal(report.ok, false);
    assert.match(report.differences.join(), /overlays/);
  });
});

test('M51 합치기 revision 을 지나도 위치 알림이 나온다', async () => {
  const { w, s } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'row.add', input: { list: 'scene', after: s.$장면1, lines: ['끼어듦'] } }]));
  ok(await w.apply(w.human, h0.revision, [{ op: 'row.move', input: { row: s.$장면1, after: s.$장면2 } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.ok((await w.concept(w.ai)).notices.some((n) => n.kind === 'position_moved' && n.record === s.$장면1));
});

test('M49 rebuild 가 overlay 에 끼어든 줄도 알아챈다', async () => {
  const { w, s } = await start();
  await w.tx(async (t) => {
    const rows = await t.overlay(w.ai.participant);
    await t.replaceOverlay(w.ai.participant, [...rows, { id: 'z99', type: 'node', owner: 'p1', content: { name: '끼어듦', kind: '', note: '' }, rev: s.rev }]);
    assert.equal((await w.engine.history.rebuild(t)).ok, false);
  });
});

test('N03 사람이 두 번에 나눠 바꾼 칸도 모두 지켜야 한다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.update', input: { node: s.$철수, note: 'AI 의 설명' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.update', input: { node: s.$철수, kind: '주인공' } }]));
  const h3 = ok(await w.apply(w.human, h2.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h3.conflicts[0];
  const base = (await w.concept(w.ai)).base;
  // 뒤의 고침(갈래)만 지키고 앞의 고침(이름)을 버리면 거절한다
  fail(await w.apply(w.ai, base, [{ op: 'node.update', input: { node: s.$철수, kind: '주인공', note: 'AI 의 설명' } }], { resolves: [c.id] }), 'CONFLICT', 'human_change_discarded');
  ok(await w.apply(w.ai, base, [{ op: 'node.update', input: { node: s.$철수, name: '철호', kind: '주인공', note: 'AI 의 설명' } }], { resolves: [c.id] }));
  assert.deepEqual(await common(w, s.$철수), { name: '철호', kind: '주인공', note: 'AI 의 설명' });
});

test('3.4 변경을 일으킨 말은 사람의 선택이 아니다', async () => {
  const { w, line, c } = await conflicted();
  const base = (await w.concept(w.ai)).base;
  const steps = [{ op: 'line.update', input: { line, text: 'AI 고집' } }];
  fail(await w.apply(w.ai, base, steps, { resolves: [c.id], humanWords: '철수는 부끄러움이 많아' }), 'CONFLICT', 'human_change_discarded');
  assert.ok(checkOperationRequest({ requestId: 'x', base: 'h1', steps: [{ op: 'a' }], chosenByHuman: '말' }), 'resolves 없이는 받지 않는다');
  assert.ok(checkOperationRequest({ requestId: 'x', base: 'h1', steps: [], resolves: ['c1'], chosenByHuman: ' ' }), '빈 말은 받지 않는다');
  const r = ok(await w.apply(w.ai, base, steps, { resolves: [c.id], chosenByHuman: 'AI 것으로 해' }));
  const rev = (await w.tx(async (t) => await t.revision(r.revision)))!;
  assert.equal((rev.cause as any).choice.text, 'AI 것으로 해');
  assert.equal((rev.cause as any).choice.source, 'relayed_by_ai');
});

test('P13 3.5 AI 의 되돌리기는 사람이 마지막으로 바꾼 칸을 사람의 선택 없이 바꾸지 못한다', async () => {
  const { w, s, line } = await start();
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const a = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', as: '$새', input: { name: 'AI 의 인물' } }]));
  assert.match(JSON.stringify(await common(w, line)), /사람의 글/);
  const f = fail(await w.engine.restore(w.ai, { requestId: 'p13-1', base: a.revision, to: s.rev }), 'CONFLICT', 'human_change_discarded');
  assert.match(f.summary, /chosen_by_human/);
  assert.match(JSON.stringify(await viewOf(w, w.ai, line)), /사람의 글/);
  // 사람의 말을 옮겨 적은 칸은 소용없고, 사람의 선택이 있으면 통과한다. 사람 자신의 되돌리기도 통과한다
  ok(await w.engine.restore(w.ai, { requestId: 'p13-2', base: a.revision, to: s.rev, chosenByHuman: '그래 되돌려' }));
  assert.match(JSON.stringify(await viewOf(w, w.ai, line)), /열 살/);
  assert.ok(h);
});

test('3.5 AI 는 자기 변경을 되돌릴 수 있고, 칸 단위로 본다', async () => {
  const { w, s } = await start();
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  const a1 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.update', input: { node: s.$철수, note: 'AI 의 설명' } }]));
  // AI 의 변경을 공통에 넣는다
  ok(await w.apply(w.human, a1.revision, [{ op: 'node.add', input: { name: '사람 다음' } }]));
  assert.deepEqual(await common(w, s.$철수), { name: '철호', kind: '인물', note: 'AI 의 설명' });
  const base = (await w.concept(w.ai)).base;
  // 사람의 이름 고침 뒤, AI 의 설명 전으로. 사람의 칸은 그대로다.
  ok(await w.engine.restore(w.ai, { requestId: 'f-1', base, to: h.revision, records: [s.$철수] }));
  assert.deepEqual(await viewOf(w, w.ai, s.$철수), { name: '철호', kind: '인물', note: '' });
  // 사람의 이름 고침 앞으로는 안 된다
  fail(await w.engine.restore(w.ai, { requestId: 'f-2', base: (await w.concept(w.ai)).base, to: s.rev, records: [s.$철수] }), 'CONFLICT', 'human_change_discarded');
});

test('3.5 사람이 지운 것을 되살리는 것도, 사람이 만든 것을 지우는 것도 선택이 있어야 한다', async () => {
  const { w, s } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', as: '$사람', input: { name: '사람이 만듦' } }]));
  const seen = h0.revision;
  const h1 = ok(await w.apply(w.human, seen, [{ op: 'core.memo.add', as: '$m', input: { text: '메모' } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  const base = (await w.concept(w.ai)).base;
  fail(await w.engine.restore(w.ai, { requestId: 'e-1', base, to: s.rev, records: [h0.ids.$사람] }), 'CONFLICT', 'human_change_discarded');
  const h2 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'core.memo.remove', input: { memo: h1.ids.$m } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI 둘' } }]));
  fail(await w.engine.restore(w.ai, { requestId: 'e-2', base: (await w.concept(w.ai)).base, to: h1.revision, records: [h1.ids.$m] }), 'CONFLICT', 'human_change_discarded');
  assert.ok(h2);
});

test('3.5 AI 가 만든 record 라도 사람이 고친 뒤에는 지우지 못하고, 사람 자신의 되돌리기는 그대로 된다', async () => {
  const { w, s } = await start();
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  fail(await w.engine.restore(w.ai, { requestId: 'o-1', base: (await w.concept(w.ai)).base, to: 'h1', records: [s.$철수] }), 'CONFLICT', 'human_change_discarded');
  ok(await w.engine.restore(w.human, { requestId: 'o-2', base: (await w.concept(w.human)).base, to: s.rev, records: [s.$철수] }));
  assert.deepEqual((await viewOf(w, w.human, s.$철수)).name, '철수');
  assert.ok(h);
});

test('3.5 AI 의 보정에 담긴 사람의 변경도 사람의 것으로 친다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.update', input: { node: s.$철수, note: 'AI 의 설명' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const r = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.update', input: { node: s.$철수, name: '철호', note: 'AI 의 설명' } }], { resolves: [h2.conflicts[0].id] }));
  fail(await w.engine.restore(w.ai, { requestId: 'c-1', base: r.revision, to: h0.revision, records: [s.$철수] }), 'CONFLICT', 'human_change_discarded');
});

test('없는 선택 id 는 거절한다. 선택 칸이 검사를 피해 가는 길이 되지 않는다(030 6.3절)', async () => {
  const { w, c, line } = await conflicted();
  fail(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: 'AI 고집' } }], { resolves: [c.id], selection: 'sel1' }), 'TARGET_NOT_FOUND');
});
