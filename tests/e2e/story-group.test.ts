// 스토리 0.4.0 의 장면 묶음(docs/ko/plugins/novel.md 18절). 코어를 거쳐 조작하고 읽는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fail, ok, sample, world, type World } from '../conformance/helpers.ts';

const body = async (w: World) => (await w.concept(w.ai)).body as any;
const order = async (w: World) => (await body(w)).scenes.map((x: any) => x.id);

/** 장면 넷(s1 에서 s4)이 있는 작업. */
async function withScenes() {
  const w = await world();
  const s = await sample(w);
  const r = ok(
    await w.apply(w.ai, s.rev, [
      { op: 'row.add', as: '$장면3', input: { list: 'scene', title: '셋', lines: ['[철수](' + s.$철수 + ')가 떠난다'] } },
      { op: 'row.add', as: '$장면4', input: { list: 'scene', title: '넷', lines: ['겨울이 온다'] } },
    ]),
  );
  return { w, s, rev: r.revision, ids: [s.$장면1, s.$장면2, r.ids.$장면3, r.ids.$장면4] };
}

test('장면 몇 개를 묶으면 그 가운데 첫 장면이 있던 곳에 묶음이 생기고, 읽는 차례와 번호는 그대로다', async () => {
  const { w, rev, ids } = await withScenes();
  const [s1, s2, s3, s4] = ids;
  const g = ok(await w.apply(w.ai, rev, [{ op: 'group.add', as: '$장', input: { title: '1장 떠남', items: [s3, s2] } }]));
  const g1 = g.ids.$장;
  assert.match(g.summary ?? '', /Created group \(g\d+\): "1장 떠남". Put 2 scenes into it/);
  const b = await body(w);
  // items 의 차례대로 든다
  assert.deepEqual(b.scenes.map((x: any) => x.id), [s1, s3, s2, s4]);
  assert.deepEqual(b.sceneRoot, [s1, g1, s4]);
  assert.deepEqual(b.groups, [{ id: g1, title: '1장 떠남', parent: null, depth: 0, items: [s3, s2], scenes: 2 }]);
  assert.deepEqual(b.scenes.map((x: any) => x.group), [null, g1, g1, null]);
  assert.equal(b.scenes[1].label, 'Scene 2: 셋', '번호는 읽는 차례');
  const text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`\n1. (${s1})`), text);
  assert.ok(text.includes(`\nGroup (${g1}) * "1장 떠남": 2 scenes\n  2. (${s3}) * title "셋"`), text);
  assert.ok(text.includes(`\n4. (${s4})`), text);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('묶음 안에 묶음을 넣고, 장면과 묶음을 옮긴다. 자기 안으로는 옮기지 못한다', async () => {
  const { w, rev, ids } = await withScenes();
  const [s1, s2, s3, s4] = ids;
  const a = ok(
    await w.apply(w.ai, rev, [
      { op: 'group.add', as: '$부', input: { title: '1부' } },
      { op: 'group.add', as: '$장', input: { title: '1장', parent: '$부', items: [s1, s2] } },
    ]),
  );
  const part = a.ids.$부;
  const ch = a.ids.$장;
  let b = await body(w);
  assert.deepEqual(b.sceneRoot, [s3, s4, part], 'parent 를 준 묶음은 그 안에 생기고, 위치 없는 묶음은 맨 위 단계의 맨 뒤다');
  assert.deepEqual(b.groups.map((x: any) => [x.id, x.parent, x.depth, x.scenes]), [[part, null, 0, 2], [ch, part, 1, 2]]);
  assert.deepEqual(b.scenes.map((x: any) => x.id), [s3, s4, s1, s2]);
  let text = (await w.concept(w.ai)).text;
  assert.ok(text.includes(`Group (${part}) * "1부": 2 scenes\n  Group (${ch}) * "1장": 2 scenes\n    3. (${s1}) *`), text);

  // 묶음을 맨 앞으로, 장면을 다른 묶음의 맨 앞으로
  const m = ok(
    await w.apply(w.ai, a.revision, [
      { op: 'group.move', input: { group: part, after: null } },
      { op: 'row.move', input: { row: s4, group: ch, after: null } },
    ]),
  );
  assert.match(m.summary ?? '', /Moved \(s\d+\) into group "1장": to the front/);
  assert.deepEqual(await order(w), [s4, s1, s2, s3]);
  // after 만 주면 after 가 든 묶음으로 간다
  const m2 = ok(await w.apply(w.ai, m.revision, [{ op: 'row.move', input: { row: s3, after: s1 } }]));
  assert.deepEqual(await order(w), [s4, s1, s3, s2]);
  b = await body(w);
  assert.equal(b.scenes.find((x: any) => x.id === s3).group, ch);

  // 자기 안이나 자기 아래 묶음으로는 옮기지 못한다. 다른 묶음 안에 없는 것을 after 로 주어도 거절한다
  fail(await w.apply(w.ai, m2.revision, [{ op: 'group.move', input: { group: part, parent: ch } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m2.revision, [{ op: 'group.move', input: { group: part, parent: part } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m2.revision, [{ op: 'row.move', input: { row: s4, group: part, after: s1 } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m2.revision, [{ op: 'group.add', input: { title: '고리', parent: ch, items: [part] } }]), 'INVALID_INPUT');
  // 사실은 묶지 않는다
  const fact = (await body(w)).facts[0].id;
  fail(await w.apply(w.ai, m2.revision, [{ op: 'row.move', input: { row: fact, group: ch, after: null } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m2.revision, [{ op: 'group.add', input: { title: '사실 묶음', items: [fact] } }]), 'INVALID_INPUT');
  fail(await w.apply(w.ai, m2.revision, [{ op: 'row.add', input: { list: 'fact', group: ch, lines: ['x'] } }]), 'INVALID_INPUT');

  // 이름 바꾸기
  const u = ok(await w.apply(w.ai, m2.revision, [{ op: 'group.update', input: { group: ch, title: '1장 각성' } }]));
  assert.match(u.summary ?? '', /from "1장" to "1장 각성"/);
  text = (await w.concept(w.ai)).text;
  assert.ok(text.includes('"1장 각성"'), text);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('위치 없이 더한 장면은 읽는 차례의 마지막 장면 바로 뒤, 그 장면의 묶음 안에 든다', async () => {
  const { w, rev, ids } = await withScenes();
  const [s1, s2, s3, s4] = ids;
  const g = ok(await w.apply(w.ai, rev, [{ op: 'group.add', as: '$장', input: { title: '끝 장', items: [s3, s4] } }]));
  const r = ok(await w.apply(w.ai, g.revision, [{ op: 'row.add', as: '$새', input: { list: 'scene', lines: ['이어진다'] } }]));
  assert.match(r.summary ?? '', /Added scene \(s\d+\): 이어진다. In group "끝 장"/);
  const b = await body(w);
  assert.deepEqual(b.scenes.map((x: any) => x.id), [s1, s2, s3, s4, r.ids.$새]);
  assert.equal(b.scenes[4].group, g.ids.$장);
  // group 을 null 로 주면 맨 위 단계의 맨 뒤다
  const top = ok(await w.apply(w.ai, r.revision, [{ op: 'row.add', as: '$위', input: { list: 'scene', group: null, lines: ['밖'] } }]));
  const b2 = await body(w);
  assert.deepEqual(b2.sceneRoot, [s1, s2, g.ids.$장, top.ids.$위]);
});

test('묶음을 지우면 안의 장면과 묶음은 지워지지 않고 묶음이 있던 자리로 한 단계 올라간다', async () => {
  const { w, rev, ids } = await withScenes();
  const [s1, s2, s3, s4] = ids;
  const a = ok(
    await w.apply(w.ai, rev, [
      { op: 'group.add', as: '$부', input: { title: '1부', items: [s2, s3] } },
      { op: 'group.add', as: '$장', input: { title: '1장', parent: '$부', after: s2, items: [] } },
    ]),
  );
  const part = a.ids.$부;
  const ch = a.ids.$장;
  ok(await w.apply(w.ai, a.revision, [{ op: 'row.move', input: { row: s4, group: ch } }]));
  assert.deepEqual(await order(w), [s1, s2, s4, s3]);
  const base = (await w.concept(w.ai)).base;
  const d = ok(await w.apply(w.ai, base, [{ op: 'group.remove', input: { group: part } }]));
  assert.match(d.summary ?? '', /Removed group \(g\d+\): "1부". Moved the 2 scenes and 1 group inside it up to the top level/);
  const b = await body(w);
  assert.deepEqual(b.sceneRoot, [s1, s2, ch, s3], '안의 것은 그 차례대로 묶음이 있던 자리에 든다');
  assert.deepEqual(b.scenes.map((x: any) => x.id), [s1, s2, s4, s3]);
  assert.deepEqual(b.groups.map((x: any) => [x.id, x.parent, x.depth]), [[ch, null, 0]]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('좁혀 읽으면 그 장면이 든 묶음만 제목 줄로 나온다', async () => {
  const { w, rev, ids } = await withScenes();
  const [, s2, s3] = ids;
  const a = ok(
    await w.apply(w.ai, rev, [
      { op: 'group.add', as: '$가', input: { title: '가', items: [s2] } },
      { op: 'group.add', as: '$나', input: { title: '나', items: [s3] } },
    ]),
  );
  const text = (await w.concept(w.ai, s3)).text;
  assert.ok(text.includes(`Group (${a.ids.$나}) * "나": 1 scene\n  3. (${s3})`), text);
  assert.ok(!text.includes(`Group (${a.ids.$가})`), text);
});

test('한쪽이 지운 묶음에 다른 쪽이 장면을 넣으면 사람이 확정할 때 부딪힘이 된다', async () => {
  const { w, rev, ids } = await withScenes();
  const s4 = ids[3];
  const a = ok(await w.apply(w.ai, rev, [{ op: 'group.add', as: '$가', input: { title: '가' } }]));
  const ga = a.ids.$가;
  // 사람이 같은 기준을 보고 있다가 AI 의 변경과 동시에 조작한다. AI 가 지운 것은 사람이 다음 조작으로 확정할 때 합쳐진다
  ok(await w.apply(w.ai, a.revision, [{ op: 'group.remove', input: { group: ga } }]));
  const h = ok(await w.apply(w.human, a.revision, [{ op: 'row.move', input: { row: s4, group: ga } }]));
  const c = ok(await w.apply(w.human, h.revision, [{ op: 'node.add', input: { name: '확정' } }]));
  assert.deepEqual(c.conflicts.map((x) => [x.record, x.reason]), [[s4, 'ref_deleted']]);
  // AI 쪽에서는 지운 묶음을 가리키는 장면이 맨 위 단계에 보여 잃어버리지 않는다
  const ai = (await body(w)).scenes.find((x: any) => x.id === s4);
  assert.equal(ai.group, null);
});

test('두 쪽이 두 묶음을 동시에 서로의 안으로 옮겨도 화면은 나무로 그리고, 한 번 옮기면 풀린다', async () => {
  const { w, rev } = await withScenes();
  const b = ok(
    await w.apply(w.ai, rev, [
      { op: 'group.add', as: '$가', input: { title: '가' } },
      { op: 'group.add', as: '$나', input: { title: '나' } },
    ]),
  );
  const [ga, gb] = [b.ids.$가, b.ids.$나];
  ok(await w.apply(w.ai, b.revision, [{ op: 'group.move', input: { group: ga, parent: gb } }]));
  const h = ok(await w.apply(w.human, b.revision, [{ op: 'group.move', input: { group: gb, parent: ga } }]));
  const c = ok(await w.apply(w.human, h.revision, [{ op: 'node.add', input: { name: '확정' } }]));
  assert.deepEqual(c.conflicts, [], '서로 다른 record 라 코어는 부딪힘으로 보지 않는다');
  // 고리에 든 묶음은 id 차례로 맨 위 단계에 펼쳐 둘 다 보이고, 장면도 모두 남는다
  let v = (await w.concept(w.human)).body as any;
  assert.deepEqual(v.groups.map((x: any) => [x.id, x.parent, x.depth]), [[ga, null, 0], [gb, ga, 1]]);
  assert.equal(v.scenes.length, 4);
  // 맨 위에 보이는 묶음을 한 번 옮기면 고리가 풀린다
  ok(await w.apply(w.human, c.revision, [{ op: 'group.move', input: { group: ga, parent: null, after: null } }]));
  v = (await w.concept(w.human)).body as any;
  assert.deepEqual(v.sceneRoot[0], ga);
  assert.deepEqual(v.groups.map((x: any) => [x.id, x.parent, x.depth]), [[ga, null, 0], [gb, ga, 1]]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});
