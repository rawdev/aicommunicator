// 011 13.2절의 사례 가운데 1단계에 하는 것(017 8.2절). 사람 쪽은 시험용 참여자로 같은 경로를 지나 보낸다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok, sample, world, type World } from './helpers.ts';

type W = World;
const common = async (w: W, id: string) => (await w.tx(async (t) => (await w.engine.history.commonState(t)).get(id)?.content)) as any;
const viewOf = async (w: W, who: { participant: string }, id: string) => (await w.tx(async (t) => (await w.engine.history.view(t, who.participant)).get(id)?.content)) as any;

async function start() {
  const w = await world();
  const s = await sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  return { w, s, line };
}

test('사람이 다음 조작을 하면 그 화면이 그린 데까지의 AI 변경이 공통에 들어간다', async () => {
  const { w, s, line } = await start();
  const seen = await w.concept(w.human);
  assert.equal(seen.othersPending.length, 1);
  assert.equal(seen.base, s.rev);
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 가 나중에 고침' } }]));
  const h = ok(await w.apply(w.human, seen.base, [{ op: 'node.add', input: { name: '사람이 더함' } }]));
  assert.deepEqual(h.merged?.revisions, [s.rev]);
  assert.deepEqual(h.merged?.from, ['AI']);
  assert.ok(await common(w, s.$철수), '본 데까지 들어갔다');
  assert.match(JSON.stringify(await common(w, line)), /열 살/, '화면이 아직 그리지 못한 AI 변경은 남는다');
  assert.equal(h.others_pending.length, 1);
  assert.equal(h.others_pending[0].revision, a.revision);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('상대 변경을 받기 전에 자기 변경의 더 큰 revision 번호를 받아도, 보지 못한 상대 변경은 공통에 들어가지 않는다', async () => {
  const { w, s } = await start();
  const seen = (await w.concept(w.human)).base;
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: 'AI 나중' } }]));
  const h1 = ok(await w.apply(w.human, seen, [{ op: 'node.add', input: { name: '사람 첫째' } }]));
  assert.ok(Number(h1.revision.slice(1)) > Number(a.revision.slice(1)));
  assert.equal(await common(w, a.created[0]), undefined);
  // 응답은 남은 상대 변경을 전했고, 그 응답의 revision 을 기준으로 삼으면 그제야 들어간다
  assert.deepEqual(h1.others_pending.map((p) => p.revision), [a.revision]);
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '사람 둘째' } }]));
  assert.deepEqual(h2.merged?.revisions, [a.revision]);
  assert.ok(await common(w, a.created[0]));
});

test('사람이 개입하지 않는 동안 AI 는 자기 history 에서 계속 작업한다', async () => {
  const { w, s } = await start();
  let base = s.rev;
  for (let i = 0; i < 5; i += 1) {
    const r = ok(await w.apply(w.ai, base, [{ op: 'node.add', input: { name: `인물 ${i}` } }]));
    assert.equal(r.merged, null);
    base = r.revision;
  }
  assert.equal(await common(w, s.$철수), undefined);
  assert.ok(await viewOf(w, w.ai, s.$철수));
  assert.equal((await w.concept(w.ai)).myPending.length, 6);
});

test('합칠 후보를 만든 뒤 plan 이 실패하면 공통 끝이나 기준이 앞으로 가지 않는다', async () => {
  const { w, s } = await start();
  const base = (await w.concept(w.human)).base;
  const before = await w.tx(async (t) => await w.engine.history.commonEnd(t));
  const latest = await w.latest();
  fail(await w.apply(w.human, base, [{ op: 'line.update', input: { line: 'l999', text: '없음' } }]), 'TARGET_NOT_FOUND');
  assert.equal(await w.tx(async (t) => await w.engine.history.commonEnd(t)), before);
  assert.equal(await w.latest(), latest);
  assert.equal(await common(w, s.$철수), undefined);
  assert.equal(await w.tx(async (t) => await t.lastMergeBaseSeq(w.human.participant)), 0);
  ok(await w.apply(w.human, base, [{ op: 'node.add', input: { name: '다시' } }]));
});

test('같은 글 줄을 둘이 고치면 부딪히고, 사람이 고를 때까지 AI 변경은 표시를 달고 남는다', async () => {
  const { w, s, line } = await start();
  // 사람이 먼저 공통을 받는다
  const base = (await w.concept(w.human)).base;
  const h0 = ok(await w.apply(w.human, base, [{ op: 'node.add', input: { name: '사람 것' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  // 사람은 아직 AI 의 고침을 못 봤지만 같은 줄을 고친다. 기준 안에 들어오면 부딪힌다.
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  assert.equal(h1.merged, null, '기준 뒤의 것은 합치지 않는다');
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음 일' } }]));
  assert.equal(h2.merged, null, '처음 부딪히는 revision 에서 멈춘다');
  assert.equal(h2.conflicts.length, 1);
  const c = h2.conflicts[0];
  assert.equal(c.record, line);
  assert.deepEqual(c.sides.map((x) => x.revision).sort(), [a.revision, h1.revision].sort());
  assert.match(JSON.stringify(await viewOf(w, w.human, line)), /사람의 글/);
  assert.match(JSON.stringify(await viewOf(w, w.ai, line)), /AI 의 글/);
  assert.equal((await w.concept(w.ai)).conflicts.length, 1);
  // 화면은 부딪힌 줄에 내 내용을 그대로 두고, 상대 내용은 부딪힘 목록으로 보여 준다
  const screen = await w.concept(w.human);
  assert.match(JSON.stringify(screen.withOthers), /사람의 글/);
  assert.doesNotMatch(JSON.stringify(screen.withOthers), /AI 의 글/);
  assert.deepEqual(screen.conflicts[0].sides.map((x) => x.name).sort(), ['AI', 'Person']);
  // 반대쪽 이벤트에서도 같은 부딪힘을 새로 적지 않는다
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  assert.equal(a2.conflicts.length, 1);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('같은 내용으로 바꿨으면 부딪히지 않는다', async () => {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: '같은 글' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '같은 글' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 0);
  assert.deepEqual(h2.merged?.revisions, [a.revision]);
  assert.equal(await w.tx(async (t) => (await t.overlay(w.human.participant)).some((o) => o.id === line)), false, '공통과 같아져 overlay 에서 빠진다');
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.equal(a2.conflicts.length, 0);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

async function conflictWorld() {
  const { w, s, line } = await start();
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람 것' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [
    { op: 'line.update', input: { line, text: 'AI 의 글' } },
    { op: 'node.add', as: '$같이', input: { name: '같은 revision 의 다른 변경' } },
  ]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음 일' } }]));
  return { w, s, line, a, h1, h2, conflict: h2.conflicts[0], together: a.ids.$같이 };
}

test('한 revision 의 두 변경 가운데 하나만 부딪히면 revision 전체가 남고, 푼 뒤 다음 revision 부터 다시 합친다', async () => {
  const { w, line, a, h2, conflict, together } = await conflictWorld();
  assert.equal(await common(w, together), undefined, '부딪히지 않은 변경도 함께 남는다');
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', as: '$뒤', input: { name: 'AI 뒤의 변경' } }]));
  // 사람이 AI 의 글을 고른다
  const r = ok(
    await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }], { resolves: [conflict.id] }),
  );
  assert.deepEqual(r.conflicts, []);
  assert.match(JSON.stringify(await common(w, line)), /AI 의 글/);
  assert.ok(await common(w, together), '보정 결과에서 빠뜨리지 않는다');
  assert.equal((await w.concept(w.ai)).conflicts.length, 0);
  assert.equal((await w.tx(async (t) => (await t.mergesUpTo(9999)).filter((m) => m.mode === 'correction').map((m) => m.participantRevision))).includes(a.revision), true);
  assert.equal(await common(w, a2.ids.$뒤), undefined, '뒤의 것은 아직 안 들어왔다');
  const next = ok(await w.apply(w.human, r.revision, [{ op: 'node.add', input: { name: '사람 다음' } }]));
  assert.deepEqual(next.merged?.revisions, [a2.revision], '처리된 revision 의 다음부터 다시 본다');
  assert.ok(await common(w, a2.ids.$뒤));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  assert.ok(h2);
});

test('AI 가 사람의 변경을 버리는 보정은 사람의 말 없이는 거절되고, 자기 변경을 철회하면 통과한다', async () => {
  const { w, line, conflict } = await conflictWorld();
  const base = (await w.concept(w.ai)).base;
  fail(await w.apply(w.ai, base, [{ op: 'line.update', input: { line, text: 'AI 의 글 고집' } }], { resolves: [conflict.id] }), 'CONFLICT', 'human_change_discarded');
  assert.equal((await w.concept(w.ai)).conflicts.length, 1, '거절은 상태를 바꾸지 않는다');
  // 사람의 말이 있으면 통과한다
  const w2 = await conflictWorld();
  ok(
    await w2.w.apply(w2.w.ai, (await w2.w.concept(w2.w.ai)).base, [{ op: 'line.update', input: { line: w2.line, text: 'AI 의 글 고집' } }], {
      resolves: [w2.conflict.id],
      chosenByHuman: '그래, AI 것으로 해',
    }),
  );
  assert.match(JSON.stringify(await common(w2.w, w2.line)), /AI 의 글 고집/);
  // 자기 변경을 철회한다
  const r = ok(await w.apply(w.ai, base, [{ op: 'line.update', input: { line, text: '사람의 글' } }], { resolves: [conflict.id] }));
  assert.match(JSON.stringify(await common(w, line)), /사람의 글/);
  assert.equal(r.conflicts.length, 0);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('칸 단위로 본다. 사람은 이름을, AI 는 설명을 고치면 둘을 함께 남기는 보정이 통과한다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'node.update', input: { node: s.$철수, note: 'AI 의 설명' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  const base = (await w.concept(w.ai)).base;
  fail(await w.apply(w.ai, base, [{ op: 'node.update', input: { node: s.$철수, note: '설명만 남김' } }], { resolves: [h2.conflicts[0].id] }), 'CONFLICT', 'human_change_discarded');
  ok(await w.apply(w.ai, base, [{ op: 'node.update', input: { node: s.$철수, name: '철호', note: 'AI 의 설명' } }], { resolves: [h2.conflicts[0].id] }));
  assert.deepEqual(await common(w, s.$철수), { name: '철호', kind: '인물', note: 'AI 의 설명' });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('사람이 고르는 동안 새 변경이 생겼으면 거절하고 다시 보게 한다', async () => {
  const { w, line, conflict } = await conflictWorld();
  const seen = (await w.concept(w.human)).base;
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.update', input: { line, text: 'AI 가 또 고침' } }]));
  fail(await w.apply(w.human, seen, [{ op: 'line.update', input: { line, text: '이걸로' } }], { resolves: [conflict.id] }), 'CONFLICT', 'changed_since_conflict');
});

test('이미 푼 부딪힘과 없는 부딪힘은 거절한다', async () => {
  const { w, line, conflict } = await conflictWorld();
  fail(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '가' } }], { resolves: ['c999'] }), 'TARGET_NOT_FOUND');
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '가' } }], { resolves: [conflict.id] }));
  fail(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '나' } }], { resolves: [conflict.id] }), 'INVALID_STATE', 'already_resolved');
});

test('사람이 철수를 지웠는데 AI 가 철수가 나오는 줄을 더하면 참조 부딪힘이다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  const c = h2.conflicts[0];
  assert.equal(c.reason, 'ref_deleted');
  assert.equal(c.record, a.created[0]);
  // AI 가 자기 줄을 철회한다. 사람의 삭제는 그대로라 사람의 말 없이 통과한다.
  const r = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'line.remove', input: { line: a.created[0] } }], { resolves: [c.id] }));
  assert.equal(r.conflicts.length, 0);
  assert.equal(await common(w, s.$철수), undefined);
  assert.equal(await common(w, a.created[0]), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('참조 부딪힘: AI 가 자기 줄을 남기면 가리키는 대상이 없어 거절되고, 사람이 고르면 그 사람이 본 대로 남는다', async () => {
  const build = async () => {
    const w = await world();
    const s = await sample(w);
    const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
    const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
    const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
    const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
    return { w, s, a, c: h2.conflicts[0] };
  };
  const b1 = await build();
  fail(await b1.w.apply(b1.w.ai, (await b1.w.concept(b1.w.ai)).base, [{ op: 'node.add', input: { name: '딴 것' } }], { resolves: [b1.c.id] }), 'INVALID_STATE', 'dangling_ref');
  // 사람은 AI 의 줄을 보지 않은 자기 상태를 고른다. 삭제가 남고 AI 의 줄은 들어오지 않는다.
  const b2 = await build();
  ok(await b2.w.apply(b2.w.human, (await b2.w.concept(b2.w.human)).base, [], { resolves: [b2.c.id] }));
  assert.equal(await common(b2.w, b2.s.$철수), undefined);
  assert.equal(await common(b2.w, b2.a.created[0]), undefined);
  assert.deepEqual(await b2.w.rebuild(), { ok: true, differences: [] });
  // 사람의 말이 있으면 AI 쪽을 골라 삭제를 철회하고 자기 줄을 남길 수 있다
  const b3 = await build();
  ok(await b3.w.apply(b3.w.ai, (await b3.w.concept(b3.w.ai)).base, [], { resolves: [b3.c.id], take: 'mine', chosenByHuman: '철수는 살려 둬' }));
  assert.ok(await common(b3.w, b3.s.$철수));
  assert.ok(await common(b3.w, b3.a.created[0]));
  assert.deepEqual(await b3.w.rebuild(), { ok: true, differences: [] });
});

test('이름을 바꾼 것과 그 사람이 나오는 줄을 더한 것은 함께 산다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](n1)가 온다' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'node.update', input: { node: s.$철수, name: '철호' } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 0);
  assert.deepEqual(h2.merged?.revisions, [a.revision]);
});

test('앞 줄이 지워진 상태로 옛 삽입 요청이 오면 기준 안의 삭제면 거절하고, 기준 뒤의 삭제면 합칠 때 알린다', async () => {
  const w = await world();
  const s = await sample(w);
  // 기준 안의 삭제: AI 자신이 지운 뒤 그 줄 뒤에 넣는다
  const del = ok(await w.apply(w.ai, s.rev, [{ op: 'row.remove', input: { row: s.$장면1 } }]));
  fail(await w.apply(w.ai, del.revision, [{ op: 'row.add', input: { list: 'scene', after: s.$장면1 } }]), 'TARGET_NOT_FOUND');

  // 기준 뒤의 삭제: 사람이 지운 것을 모른 채 AI 가 그 줄 뒤에 넣는다
  const w2 = await world();
  const s2 = await sample(w2);
  const h0 = ok(await w2.apply(w2.human, (await w2.concept(w2.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w2.apply(w2.ai, s2.rev, [{ op: 'row.add', as: '$새', input: { list: 'scene', after: s2.$장면1, lines: ['새 장면'] } }]));
  const h1 = ok(await w2.apply(w2.human, h0.revision, [{ op: 'row.remove', input: { row: s2.$장면1 } }]));
  const h2 = ok(await w2.apply(w2.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 0, '부딪힘이 아니라 알림이다');
  assert.deepEqual(h2.merged?.revisions, [a.revision]);
  const read = await w2.concept(w2.ai);
  const notice = read.notices.find((n) => n.kind === 'position_removed' && n.record === s2.$장면1);
  assert.ok(notice, JSON.stringify(read.notices));
  assert.equal(notice?.by, 'Person');
  assert.match(read.text, /Line used as a reference was deleted: s\d+ \(Person\)/);
  const body = read.body as any;
  assert.ok(body.scenes.some((x: any) => x.id === a.ids.$새), '새 장면은 그대로 남는다');
  // 다음 요청의 기준이 그 알림을 담으면 다시 알리지 않는다
  const a2 = ok(await w2.apply(w2.ai, read.base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.equal(a2.notices.length, 0);
  assert.equal((await w2.concept(w2.ai)).notices.length, 0);
});

test('위치 기준이 옮겨졌으면 알림이다', async () => {
  const w = await world();
  const s = await sample(w);
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, s.rev, [{ op: 'row.add', input: { list: 'scene', after: s.$장면1, lines: ['끼어듦'] } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'row.move', input: { row: s.$장면1, after: s.$장면2 } }]));
  ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const read = await w.concept(w.ai);
  assert.ok(read.notices.some((n) => n.kind === 'position_moved' && n.record === s.$장면1), JSON.stringify(read.notices));
});

test('기준이 뒤로 가면 거절한다. 합치기만 일어난 뒤의 옛 기준도 막는다', async () => {
  const { w, s } = await start();
  const base = (await w.concept(w.human)).base;
  const h = ok(await w.apply(w.human, base, [{ op: 'node.add', input: { name: '사람' } }]));
  fail(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '옛 기준' } }]), 'STALE_BASE', 'base_behind_own_end');
  assert.ok(h);
  // 자기 revision 없이 합치기 기준만 앞으로 간 경우. begin_generation 이 하는 일을 가짜 이벤트로 만든다.
  const w2 = await world();
  const s2 = await sample(w2);
  const later = ok(await w2.apply(w2.ai, s2.rev, [{ op: 'node.add', input: { name: 'AI' } }]));
  await w2.tx(async (t) => {
    await w2.engine.merge.mergeUpTo(t, w2.human.participant, later.revision);
    await t.saveRequest(w2.human.participant, 'fake-begin-generation', 'x', {}, later.revision);
  });
  fail(await w2.apply(w2.human, s2.rev, [{ op: 'node.add', input: { name: '옛 기준' } }]), 'STALE_BASE', 'base_regressed');
  ok(await w2.apply(w2.human, later.revision, [{ op: 'node.add', input: { name: '새 기준' } }]));
});

test('기준 뒤에 공통에서 바뀐 record 를 쓰는 요청은 거절한다', async () => {
  const { w, line, conflict } = await conflictWorld();
  const oldBase = (await w.concept(w.ai)).base;
  // 사람이 보정을 넣어 공통이 기준 뒤로 앞서 간다
  const r = ok(await w.apply(w.human, oldBase, [{ op: 'line.update', input: { line, text: '보정' } }], { resolves: [conflict.id] }));
  const f = fail(await w.apply(w.ai, oldBase, [{ op: 'line.update', input: { line, text: '옛 기준에서 고침' } }]), 'STALE_BASE', 'record_changed_after_base');
  assert.equal(f.latest, r.revision);
});

test('메모의 글을 고치는 동안 스티커를 옮기면 다른 record 의 변경이라 함께 남는다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '처음' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(await w.apply(w.ai, m.revision, [{ op: 'core.memo.update', input: { memo: m.ids.$m, text: 'AI 가 고침' } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'sticker.move', input: { sticker: m.ids.$st, position: [3, 3] } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 0);
  assert.deepEqual(h2.merged?.revisions, [a.revision]);
  assert.deepEqual((await common(w, m.ids.$m)).text, ['AI 가 고침']);
  assert.deepEqual((await viewOf(w, w.human, m.ids.$st)).pos, [3, 3]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('스티커를 A 에서 B 로 다시 붙이는 동안 A 기준으로 옮기면 같은 스티커 record 의 부딪힘이다', async () => {
  const w = await world();
  const s = await sample(w);
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '메모' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const h0 = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, m.revision, [{ op: 'sticker.move', input: { sticker: m.ids.$st, position: [2, 2] } }]));
  const h1 = ok(await w.apply(w.human, h0.revision, [{ op: 'sticker.attach', input: { sticker: m.ids.$st, target: s.$장면2 } }]));
  const h2 = ok(await w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  assert.equal(h2.conflicts[0].record, m.ids.$st);
});

test('붙은 대상을 지워도 스티커와 메모는 고치지 않고, 부딪힘 없이 알린다', async () => {
  const w = await world();
  const s = await sample(w);
  ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '먼저' } }]));
  const m = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'core.memo.add', as: '$m', input: { text: '[장면 1](' + s.$장면1 + ') 이야기' } },
      { op: 'sticker.add', as: '$st', input: { memo: '$m', target: s.$장면1 } },
    ]),
  );
  const r = ok(await w.apply(w.ai, m.revision, [{ op: 'row.remove', input: { row: s.$장면1 } }]));
  const hist = (await w.tx(async (t) => await t.changesOf(r.revision))).map((c) => c.record);
  assert.ok(!hist.includes(m.ids.$st) && !hist.includes(m.ids.$m), hist.join(','));
  assert.deepEqual((await viewOf(w, w.ai, m.ids.$m)).text, [{ ref: s.$장면1, text: '장면 1' }, ' 이야기']);
  assert.equal((await viewOf(w, w.ai, m.ids.$st)).target, s.$장면1);
  const removed = r.notices.filter((n) => n.kind === 'ref_target_removed').map((n) => n.record).sort();
  assert.deepEqual(removed, [m.ids.$m, m.ids.$st].sort());
  // 사람이 다음 조작을 하면 합치기에서도 부딪힘 없이 들어간다
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  assert.equal(h.conflicts.length, 0);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('범위를 좁힌 읽기도 상대 변경 전체를 담고, 새 기준으로 쓸 수 있다', async () => {
  const { w, s } = await start();
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '장면 밖의 변경' } }]));
  const narrow = await w.concept(w.human, undefined);
  ok(await w.apply(w.human, narrow.base, [{ op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['사람의 장면'] } }]));
  const scene = (await w.tx(async (t) => [...(await w.engine.history.view(t, w.human.participant)).values()].find((x) => JSON.stringify(x.content).includes('영희가') || x.type === 'row')))!;
  assert.ok(scene);
  const a2 = ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: '또 장면 밖' } }]));
  const read = await w.concept(w.human, s.$장면1);
  assert.deepEqual(read.othersPending.map((p) => p.revision), [a2.revision], '범위와 상관없이 전체를 모은다');
  assert.equal(read.base, a2.revision);
  assert.equal((read.body as any).nodes.some((x: any) => x.name === '또 장면 밖'), false);
  const h = ok(await w.apply(w.human, read.base, [{ op: 'node.add', input: { name: '사람 다음' } }]));
  assert.deepEqual(h.merged?.revisions, [a2.revision]);
  assert.ok(a);
});

test('read_changes 는 새 변경과 그 전부터 남아 있는 내 변경을 나눠 돌려준다', async () => {
  const { w, s } = await start();
  const seen = (await w.concept(w.human)).base;
  const mid = ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '앞 세션' } }]));
  const h = ok(await w.apply(w.human, seen, [{ op: 'node.add', input: { name: '사람' } }]));
  const c = await w.reads.readChanges(w.ai, mid.revision);
  assert.deepEqual(c.newChanges.map((x) => x.revision), [h.revision]);
  assert.equal(c.newChanges[0].mine, false);
  assert.equal(c.newChanges[0].inCommon, false);
  assert.deepEqual(c.myEarlierPending.map((x) => x.revision), [mid.revision], '앞 세션이 남긴 변경을 새 요청으로 되풀이하지 않게 한다');
  assert.match(c.text, /사람/);
  await assert.rejects(() => w.reads.readChanges(w.ai, 'h999'), /h999 is not in this work/);
  await assert.rejects(() => w.reads.readChanges(w.ai, 'x'), /revision id/);
});

test('AI 의 overlay 로 만든 상태를 두 revision 으로 정확히 복원한다', async () => {
  const { w, s, line } = await start();
  const a = ok(await w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 판단' } }]));
  const [commonAt, end] = await w.tx(async (t) => [await w.engine.history.commonEnd(t), await w.engine.history.participantEnd(t, w.ai.participant)]);
  assert.equal(end, a.revision);
  const seen = JSON.stringify(await viewOf(w, w.ai, line));
  // 공통 상태가 바뀐 뒤
  ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'line.update', input: { line, text: '사람이 고침' } }], { humanWords: '바꿈' }));
  const past = await w.tx(async (t) => (await w.engine.history.pastView(t, commonAt, end)).get(line)?.content);
  assert.equal(JSON.stringify(past), seen);
});

test('checkInstanceChange: 남은 변경이나 풀리지 않은 부딪힘이 있으면 막는다', async () => {
  const { w, s } = await start();
  await w.tx(async (t) => await assert.rejects(() => w.engine.checkInstanceChange(t, 'p1'), /is not in the shared history yet/));
  const h = ok(await w.apply(w.human, (await w.concept(w.human)).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(await w.apply(w.ai, (await w.concept(w.ai)).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.ok(h && s);
});

test('같은 참여자가 만들고 지운 대상을 앞 revision 의 줄이 가리켜도, 끝 상태에서 가리키지 않으면 부딪히지 않는다', async () => {
  const w = await world();
  const s = await sample(w);
  // 철수를 만든 revision 과 지운 revision 이 모두 아직 공통에 들지 않았다. 앞 revision 의 사실 줄은 철수를 가리켰다.
  const r = ok(await w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h = ok(await w.apply(w.human, r.revision, [{ op: 'node.add', input: { name: '사람' } }]));
  assert.deepEqual(h.conflicts, []);
  assert.equal(await common(w, s.$철수), undefined);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('뒤 revision 이 부딪혀 앞 구간만 들어가면, 그 앞 구간의 끝 상태로 참조를 본다. 공통에 끊긴 단단한 참조가 남지 않는다', async () => {
  // Sol 리뷰(evt_8f65aead0a594e38b268b304ff937609) 1번의 재현
  const w = await world();
  const seed = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$guard', input: { name: 'guard' } }]));
  const guard = seed.ids.$guard;
  const a1 = ok(
    await w.apply(w.ai, seed.revision, [
      { op: 'node.add', as: '$temp', input: { name: 'temporary' } },
      { op: 'row.add', as: '$row', input: { list: 'fact', lines: ['[temporary]($temp)'] } },
    ]),
  );
  ok(
    await w.apply(w.ai, a1.revision, [
      { op: 'node.remove', input: { node: a1.ids.$temp } },
      { op: 'node.update', input: { node: guard, name: 'AI guard' } },
    ]),
  );
  const h = ok(await w.apply(w.human, seed.revision, [{ op: 'node.update', input: { node: guard, name: 'human guard' } }]));
  const r = ok(await w.apply(w.human, h.revision, [{ op: 'node.add', input: { name: '합치기' } }]));
  assert.ok(r.conflicts.some((c) => c.record === guard));
  assert.deepEqual(r.merged?.revisions, [a1.revision]);
  const dangling = await w.tx(async (t) => {
    const state = await w.engine.history.commonState(t);
    const out = [];
    for (const rec of state.values()) out.push(...(await w.engine.refs.refsFrom(t, state, rec.id)).filter((ref) => ref.kind !== 'owner' && !ref.soft && !state.has(ref.to)));
    return out;
  });
  assert.deepEqual(dangling, []);
  assert.ok(await common(w, a1.ids.$temp), '앞 구간에서는 아직 지워지지 않았다');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});
