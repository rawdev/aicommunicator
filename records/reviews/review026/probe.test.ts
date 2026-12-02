// Fable 의 확인용 시험. 저장소의 시험이 아니다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok, sample, world } from '../../../tests/conformance/helpers.ts';

type W = ReturnType<typeof world>;
const common = (w: W, id: string) => w.tx((t) => w.engine.history.commonState(t).get(id)?.content) as any;
const viewOf = (w: W, who: { participant: string }, id: string) => w.tx((t) => w.engine.history.view(t, who.participant).get(id)?.content) as any;

function start() {
  const w = world();
  const s = sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  return { w, s, line };
}

test('P1 AI 가 자기 삭제(같은 record)를 철회할 방법이 없다', () => {
  const { w, s, line } = start();
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(w.apply(w.ai, s.rev, [{ op: 'line.remove', input: { line } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  const c = h2.conflicts[0];
  assert.equal(c.record, line);
  const base = w.concept(w.ai).base;
  // 1) 조작 없는 보정은 "내가 보는 그대로" 라 줄이 없어진다
  fail(w.apply(w.ai, base, [], { resolves: [c.id] }), 'CONFLICT', 'human_change_discarded');
  // 2) 줄을 고쳐 사람 쪽과 같게 만들려 해도 내 상태에 줄이 없다
  fail(w.apply(w.ai, base, [{ op: 'line.update', input: { line, text: '사람의 글' } }], { resolves: [c.id] }), 'TARGET_NOT_FOUND');
  // 3) 되돌리기로 줄을 살린 뒤 보정하면 "부딪힌 뒤 또 바뀌었다" 로 막힌다
  const rs = w.engine.restore(w.ai, { requestId: 'rs1', base, to: s.rev, records: [line] });
  assert.equal(rs.ok, true, JSON.stringify(rs));
  fail(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: '사람의 글' } }], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  assert.ok(a);
});

test('P1b AI 가 자기 삭제(참조 부딪힘)를 철회할 방법이 없다', () => {
  const w = world();
  const s = sample(w);
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](' + s.$철수 + ')가 온다' } }]));
  const a2 = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  assert.equal(a2.conflicts.length, 1, JSON.stringify(a2));
  const c = a2.conflicts[0];
  assert.equal(c.reason, 'ref_deleted');
  assert.equal(c.record, h1.created[0]);
  const base = w.concept(w.ai).base;
  fail(w.apply(w.ai, base, [], { resolves: [c.id] }), 'CONFLICT', 'human_change_discarded');
  const rs = w.engine.restore(w.ai, { requestId: 'rs2', base, to: s.rev, records: [s.$철수] });
  assert.equal(rs.ok, true, JSON.stringify(rs));
  fail(w.apply(w.ai, w.concept(w.ai).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
});

test('P2 overlay 쪽에서 바꿨다 되돌린 것은 부딪힘으로 잡힌다', () => {
  const w2 = start();
  const seen2 = w2.w.concept(w2.w.human).base;
  const b = ok(w2.w.apply(w2.w.ai, w2.s.rev, [{ op: 'line.update', input: { line: w2.line, text: 'B' } }]));
  const h1 = ok(w2.w.apply(w2.w.human, seen2, [{ op: 'line.update', input: { line: w2.line, text: 'C' } }]));
  const h2 = ok(w2.w.apply(w2.w.human, h1.revision, [{ op: 'line.update', input: { line: w2.line, text: '열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다' } }]));
  assert.equal(w2.w.tx((t) => t.overlay(w2.w.human.participant).some((o) => o.id === w2.line)), false, 'overlay 에는 그 줄이 없다');
  const h3 = ok(w2.w.apply(w2.w.human, w2.w.concept(w2.w.human).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h3.conflicts.length, 1, 'overlay 쪽: 되돌렸는데도 부딪힌다');
  assert.ok(b && h2);
});

test('P2b 바꿨다 되돌린 revision 들을 합치면 합치기 revision 에 전과 뒤가 같은 변경 줄이 남는다', () => {
  const { w, s, line } = start();
  ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a1 = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'B' } }]));
  const a2 = ok(w.apply(w.ai, a1.revision, [{ op: 'line.update', input: { line, text: '열 살 여름, [철수](n1)는 [냇가](n2)에서 혼자 놀았다' } }]));
  const h = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람 2' } }]));
  assert.deepEqual(h.merged?.revisions, [a1.revision, a2.revision]);
  const rows = w.tx((t) => t.changesOf(h.merged!.revision)).filter((c) => c.record === line);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].before, rows[0].after);
  assert.deepEqual(w.rebuild(), { ok: true, differences: [] });
});

test('P4 사람의 node.remove 가 함께 지운 relation 과 표시는 보정이 node 를 살려도 돌아오지 않는다', () => {
  const w = world();
  const s = sample(w);
  const rel = s.result.created.find((id) => id.startsWith('r'))!;
  const fact = s.result.created.find((id) => id.startsWith('l'))!;
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(w.apply(w.ai, s.rev, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](' + s.$철수 + ')가 온다' } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts[0];
  ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: '딴 것' } }], { resolves: [c.id], humanWords: '철수는 살려 둬' }));
  assert.ok(common(w, s.$철수), '철수는 돌아왔다');
  assert.ok(common(w, a.created[0]));
  assert.equal(common(w, rel), undefined, '철수와 영희의 relation 은 지워진 채다');
  assert.equal(common(w, fact).text[0], '열 살 여름, 철수는 ', '사실 줄의 [철수](n1) 표시는 보통 글이 된 채다');
  assert.deepEqual(w.rebuild(), { ok: true, differences: [] });
  // 공통 끝 상태를 플러그인 validate 에 넣어 본다
  const v = w.tx((t) => {
    const st = w.engine.history.commonState(t);
    const snap = { records: Object.fromEntries([...st.values()].map((r) => [r.id, { id: r.id, type: r.type, owner: r.owner, content: r.content }])) };
    return w.engine.runner.call(w.engine.pluginOf(t), 'validate', [snap as any, [...st.keys()]]);
  });
  assert.deepEqual(v, []);
});

test('P4b 반대 방향: 사람이 "내가 보는 그대로" 로 풀면 AI 의 node.remove 가 반만 들어간다', () => {
  const w = world();
  const s = sample(w);
  const rel = s.result.created.find((id) => id.startsWith('r'))!;
  const fact = s.result.created.find((id) => id.startsWith('l'))!;
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  ok(w.apply(w.ai, s.rev, [{ op: 'node.remove', input: { node: s.$철수 } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](' + s.$철수 + ')가 온다' } }]));
  const a2 = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  const c = a2.conflicts[0];
  const r = ok(w.apply(w.human, w.concept(w.human).base, [], { resolves: [c.id] }));
  assert.equal(r.conflicts.length, 0);
  assert.ok(common(w, s.$철수), '철수는 남았다');
  assert.ok(common(w, h1.created[0]), '사람의 줄도 남았다');
  assert.equal(common(w, rel), undefined, 'AI 의 삭제 가운데 relation 삭제만 들어갔다');
  assert.equal(common(w, fact).text[0], '열 살 여름, 철수는 ', '표시 풀기도 들어갔다');
  assert.deepEqual(w.rebuild(), { ok: true, differences: [] });
});

test('P6 부딪힌 record 를 요청자가 또 고치면 읽어도 보정이 풀리지 않는다', () => {
  const { w, s, line } = start();
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts[0];
  // AI 가 부딪힌 줄을 한 번 더 고친다(허용된다)
  ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: 'AI 의 글 2' } }]));
  // 이제 철회하려 한다
  for (let i = 0; i < 3; i += 1) {
    const base = w.concept(w.ai).base; // 다시 읽어도
    fail(w.apply(w.ai, base, [{ op: 'line.update', input: { line, text: '사람의 글' } }], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  }
  // 상관없는 조작을 한 번 하면 부딪힘의 쪽이 갱신되어 그제야 통과한다
  ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: '상관없음' } }]));
  ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: '사람의 글' } }], { resolves: [c.id] }));
  assert.ok(a);
});

test('P9 사람이 같은 줄을 두 번 고쳐 끝내 AI 와 같아진 경우, AI 는 풀 수 없고 사람만 풀 수 있다', () => {
  const { w, s, line } = start();
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'C' } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: 'B' } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'line.update', input: { line, text: 'C' } }]));
  const h3 = ok(w.apply(w.human, h2.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.deepEqual(h3.merged?.revisions, [a.revision], '사람의 끝이 AI 와 같아 AI 변경이 들어간다');
  assert.equal(h3.conflicts.length, 0);
  const a2 = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI 다음' } }]));
  assert.equal(a2.conflicts.length, 1, '사람의 첫 고침 B 가 공통의 C 와 부딪힌다');
  const c = a2.conflicts[0];
  fail(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: 'B' } }], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  fail(w.apply(w.ai, w.concept(w.ai).base, [], { resolves: [c.id] }), 'CONFLICT');
  // 사람도 못 푼다. 자기 뒤 revision h7 이 같은 줄을 바꿨기 때문이다
  fail(w.apply(w.human, w.concept(w.human).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  // 상관없는 조작을 해도 사람 쪽 revision 은 합치기에서 첫 pending 으로 다시 잡혀 쪽이 h6 그대로다
  ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '상관없음' } }]));
  ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI 상관없음' } }]));
  fail(w.apply(w.human, w.concept(w.human).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  fail(w.apply(w.ai, w.concept(w.ai).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  assert.equal(w.tx((t) => t.openConflicts()).length, 1, '영영 풀리지 않는다');
});

test('P9b 1단계에서도 닿는 막다른 길: AI 가 같은 줄을 두 번 고쳐 사람의 값에 맞춘 경우', () => {
  const { w, s, line } = start();
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a1 = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'C' } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: 'B' } }]));
  // 사람의 다음 조작에서 부딪힘이 적힌다
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1);
  // AI 가 resolves 없이 사람의 값으로 고쳐 맞춘다(철회하려는 뜻)
  const a2 = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: 'B' } }]));
  assert.deepEqual(a2.merged?.revisions, [h0.revision], '합치기는 조작 전에 일어나므로 사람의 B 는 아직 AI 의 C 와 부딪힌다');
  assert.equal(a2.conflicts.length, 1);
  const h3 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '또' } }]));
  assert.equal(h3.conflicts.length, 1, JSON.stringify(h3));
  const c = h3.conflicts[0];
  assert.deepEqual(c.sides.map((x) => x.revision).sort(), [a1.revision, h1.revision].sort());
  // 둘 다 못 푼다
  fail(w.apply(w.ai, w.concept(w.ai).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  fail(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: 'B' } }], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  fail(w.apply(w.human, w.concept(w.human).base, [], { resolves: [c.id] }), 'CONFLICT', 'changed_since_conflict');
  // 공통도 AI 의 상태도 B 인데 부딪힘과 AI 의 두 revision 이 남는다
  assert.equal(viewOf(w, w.human, line).text[0], 'B');
  assert.equal(viewOf(w, w.ai, line).text[0], 'B');
  assert.equal(w.concept(w.ai).myPending.length, 2);
  assert.equal(w.concept(w.human).myPending.length, 3);
  assert.deepEqual(w.rebuild(), { ok: true, differences: [] });
});

test('P12 내용 참조 대상이 기준 뒤에 바뀌어도 알림이 없다(ref_changed 는 어디서도 나지 않는다)', () => {
  const { w, s, line } = start();
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  const a = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음' } }]));
  const c = h2.conflicts[0];
  const aiBase = w.concept(w.ai).base;
  // 사람이 보정을 넣으면서 철수의 이름도 바꾼다(공통이 AI 기준 뒤로 간다)
  const r = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'line.update', input: { line, text: '보정' } }, { op: 'node.update', input: { node: s.$철수, name: '철호' } }], { resolves: [c.id] }));
  // AI 가 옛 기준으로 철수를 가리키는 줄을 더한다
  const a2 = ok(w.apply(w.ai, aiBase, [{ op: 'line.add', input: { parent: s.$사실, text: '[철수](' + s.$철수 + ')가 온다' } }]));
  assert.ok(a2.notices.some((n) => n.kind === 'display_text_differs'), '표시 글자가 다르다는 알림은 있다');
  assert.equal(a2.notices.some((n) => n.kind === 'ref_changed'), false, '011 9.2절 4번의 "참조 대상의 내용이 바뀜" 알림은 없다');
  assert.ok(a && r);
});

test('P13 AI 가 사람의 합쳐진 변경을 restore 로 통째로 되돌릴 수 있다(기준 안이라 거절되지 않는다)', () => {
  const { w, s, line } = start();
  const h = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'line.update', input: { line, text: '사람이 고침' } }]));
  const a = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI' } }]));
  assert.deepEqual(a.merged?.revisions, [h.revision]);
  const r = w.engine.restore(w.ai, { requestId: 'rs3', base: a.revision, to: s.rev });
  assert.equal(r.ok, true, JSON.stringify(r));
  const hn = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(hn.conflicts.length, 0);
  assert.match(JSON.stringify(common(w, line)), /열 살/);
});

test('P14 같은 record 에 두 갈래의 부딪힘이 함께 나면 뒤의 쪽이 앞의 쪽을 덮어쓰고 reason 은 그대로다', () => {
  const w = world();
  const s = sample(w);
  const m = ok(w.apply(w.ai, s.rev, [{ op: 'memo.add', as: '$m', input: { text: '메모', target: s.$장면1 } }]));
  const place = m.created.find((x) => x.startsWith('mp'))!;
  const h0 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '사람' } }]));
  assert.deepEqual(h0.merged?.revisions, [s.rev, m.revision]);
  // AI 는 배치를 옮기고(mp 를 씀), 사람은 메모를 지운다(m 과 mp 를 지움)
  const a = ok(w.apply(w.ai, m.revision, [{ op: 'memo.move', input: { memo: m.ids.$m, position: [3, 3] } }]));
  const h1 = ok(w.apply(w.human, h0.revision, [{ op: 'memo.remove', input: { memo: m.ids.$m } }]));
  const h2 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.conflicts.length, 1, JSON.stringify(h2.conflicts));
  const c = h2.conflicts[0];
  assert.equal(c.record, place);
  assert.equal(c.reason, 'same_record', 'reason 은 먼저 찾은 같은 record 부딪힘의 것인데');
  assert.deepEqual(c.sides.map((x) => x.record), [place, m.ids.$m], '쪽은 나중에 찾은 참조 부딪힘의 것이다');
  assert.ok(a && h1);
});

test('P15 보정이 처리하는 revision 의 부딪히지 않은 변경은 상대의 뒤 revision 과 견주지 않고 공통에 들어간다', () => {
  const w = world();
  const s = sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  const seen = w.concept(w.human).base;
  const a1 = ok(w.apply(w.ai, s.rev, [{ op: 'line.update', input: { line, text: 'C' } }]));
  const a2 = ok(w.apply(w.ai, a1.revision, [{ op: 'line.add', input: { parent: s.$장면1, text: '[영희](' + s.$영희 + ')가 웃는다' } }]));
  // 사람의 한 revision 이 영희를 지우고 같은 줄도 고친다
  const h1 = ok(w.apply(w.human, seen, [{ op: 'node.remove', input: { node: s.$영희 } }, { op: 'line.update', input: { line, text: 'B' } }]));
  const h2 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(h2.merged, null, 'a1 이 l1 에서 부딪혀 멈추고 a2 는 보지 않는다');
  assert.equal(h2.conflicts.length, 1);
  const c = h2.conflicts[0];
  assert.equal(c.record, line);
  // 사람이 "내가 보는 그대로" 로 푼다. h1 의 영희 삭제가 a2 와 견주어지지 않고 공통에 들어간다
  const r = ok(w.apply(w.human, w.concept(w.human).base, [], { resolves: [c.id] }));
  assert.equal(common(w, s.$영희), undefined);
  assert.equal(r.conflicts.length, 0, '지금은 부딪힘이 없다고 한다');
  const v = w.tx((t) => {
    const view = w.engine.history.view(t, w.ai.participant);
    const snap = { records: Object.fromEntries([...view.values()].map((x) => [x.id, { id: x.id, type: x.type, owner: x.owner, content: x.content }])) };
    return w.engine.runner.call(w.engine.pluginOf(t), 'validate', [snap as any, [...view.keys()]]);
  });
  assert.ok(v.some((x) => x.level === 'error' && x.code === 'dangling_ref' && x.record === a2.created[0]), 'AI 의 상태에 영희를 가리키는 줄이 남는데 영희가 없다: ' + JSON.stringify(v));
  // AI 가 읽으면 그 줄은 장면에서 사라져 보인다(부모는 있으나 표시 대상이 없다)
  const read = w.concept(w.ai);
  assert.equal(read.conflicts.length, 0);
  // 다음 이벤트에서야 참조 부딪힘으로 잡힌다
  const h3 = ok(w.apply(w.human, r.revision, [{ op: 'node.add', input: { name: '또' } }]));
  assert.equal(h3.conflicts.length, 1);
  assert.equal(h3.conflicts[0].reason, 'ref_deleted');
  assert.deepEqual(w.rebuild(), { ok: true, differences: [] });
});

test('P16 P15 의 반대 방향: AI 의 보정이 넣은 삭제를 사람의 뒤 revision 이 가리키면 사람의 상태가 잘못되고 AI 의 다음 요청에서야 잡힌다', () => {
  const w = world();
  const s = sample(w);
  const line = s.result.created.find((id) => id.startsWith('l'))!;
  const seenAi = w.concept(w.ai).base;
  const h1 = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'line.update', input: { line, text: 'B' } }]));
  const h2 = ok(w.apply(w.human, h1.revision, [{ op: 'line.add', input: { parent: s.$장면1, text: '[영희](' + s.$영희 + ')가 웃는다' } }]));
  ok(w.apply(w.ai, seenAi, [{ op: 'node.remove', input: { node: s.$영희 } }, { op: 'line.update', input: { line, text: 'C' } }]));
  const a2 = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: '다음' } }]));
  assert.equal(a2.conflicts.length, 1);
  const c = a2.conflicts[0];
  assert.equal(c.record, line);
  // AI 가 사람의 값으로 고쳐 푼다. 사람의 변경을 버리지 않으므로 통과한다
  const r = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'line.update', input: { line, text: 'B' } }], { resolves: [c.id] }));
  assert.equal(r.conflicts.length, 0);
  assert.equal(common(w, s.$영희), undefined, '영희는 공통에서 지워졌다');
  const v = w.tx((t) => {
    const view = w.engine.history.view(t, w.human.participant);
    const snap = { records: Object.fromEntries([...view.values()].map((x) => [x.id, { id: x.id, type: x.type, owner: x.owner, content: x.content }])) };
    return w.engine.runner.call(w.engine.pluginOf(t), 'validate', [snap as any, [...view.keys()]]);
  });
  assert.ok(v.some((x) => x.code === 'dangling_ref' && x.record === h2.created[0]), '사람의 상태에 영희를 가리키는 줄이 남는다');
  // 사람의 다음 조작은 부딪힘 없이 통과하고, 사람의 그 줄은 남은 채다
  const hn = ok(w.apply(w.human, w.concept(w.human).base, [{ op: 'node.add', input: { name: '또' } }]));
  assert.equal(hn.conflicts.length, 0);
  assert.ok(w.concept(w.human).myPending.some((p) => p.revision === h2.revision));
  // AI 의 다음 요청에서야 ref_deleted 로 잡힌다
  const an = ok(w.apply(w.ai, w.concept(w.ai).base, [{ op: 'node.add', input: { name: 'AI 또' } }]));
  assert.equal(an.conflicts.length, 1);
  assert.equal(an.conflicts[0].reason, 'ref_deleted');
  assert.equal(an.conflicts[0].record, h2.created[0]);
});
