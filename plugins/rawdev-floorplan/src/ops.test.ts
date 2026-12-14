// 조작: 층 그리기, 이웃한 방이 벽을 함께 쓰는 것, 벽 옮기기와 그 한계, 문과 가구가 따라가는 것, 거절, 한도(설계 3절, 4절, 6절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok } from '../../../tests/conformance/helpers.ts';
import { DESCRIBED, KNOWN } from './logic.ts';
import { reader, spot, type Plan } from './plan.ts';
import { HOUSE, office } from './samples.ts';
import { call, fresh, houseOf, idOf, no, one, planOf, read, send, start, type Any } from './tools.ts';
import { numberInput } from './values.ts';

/** 방의 안쪽 크기(cm) */
const inner = (m: Plan, name: string) => { const b = reader(m).netBox(idOf(m.rooms, name)); return [Math.round(b.x1 - b.x0), Math.round(b.y1 - b.y0)]; };
const item = (m: Plan, name: string) => m.items[idOf(m.items, name)];
const door = (m: Plan, a: string, b: string) => { const r = reader(m); const id = Object.keys(m.openings).find((d) => { const on = r.roomsOf(m.openings[d].wall).map((x) => m.rooms[x].name); return on.includes(a) && on.includes(b); }); assert.ok(id, `${a} ${b}`); return id; };
const two = { rooms: [{ name: 'A', x: 0, y: 0, w: 400, d: 300 }, { name: 'B', x: 400, y: 0, w: 400, d: 300 }], doors: [{ room: 'A', side: 'west', entry: true }, { between: ['A', 'B'] }] };

test('설명에 적은 조작과 있는 조작이 같고, 예시는 그대로 된다', async () => {
  assert.deepEqual([...DESCRIBED].sort(), [...KNOWN].sort());
  const ops = call('describe', []).operations as Any[];
  for (const o of ops) assert.equal(o.example.op, o.op);
  const draw = ops.find((o) => o.op === 'plan.draw')!.example;
  const w = await fresh();
  const r = ok(await send(w, [draw]));
  assert.equal(r.ids.$ground, 'f1');
  // 예시의 집에는 볼 것이 없다
  assert.doesNotMatch(r.summary, /New to look at|not checked/);
  assert.match(r.summary, /^Drew f1 Ground floor: 4 rooms, [\d.]+ m² inside the walls, 3 doors, 1 window, 2 items\./);
});

test('이웃한 방은 벽 하나를 함께 쓰고, id 는 만든 차례대로 남는다', async () => {
  const w = await start(HOUSE);
  const m = await planOf(w);
  assert.deepEqual(Object.values(m.rooms).map((r) => r.name), ['Living', 'Kitchen', 'Bedroom', 'Bathroom', 'Hall']);
  const r = reader(m);
  const [a, b] = [idOf(m.rooms, 'Bedroom'), idOf(m.rooms, 'Living')];
  const shared = m.rooms[a].walls.filter((x) => m.rooms[b].walls.includes(x));
  assert.equal(shared.length, 1);
  assert.deepEqual(r.roomsOf(shared[0]).sort(), [a, b].sort());
  assert.deepEqual([r.thick(shared[0]), r.thick(m.rooms[b].walls.find((x) => r.outer(x))!)], [12, 20]);
  assert.deepEqual(inner(m, 'Bedroom'), [344, 344]);
  // 벽 없는 경계는 두께가 없다
  assert.deepEqual(inner(m, 'Living'), [490, 404]);
  assert.equal(Object.keys((await houseOf(w)).floors.f2.rooms)[0], 'r6');
});

test('벽을 옮기면 양쪽 방과 문과 붙은 가구가 따라가고, 한 줄의 벽이 함께 움직인다', async () => {
  const w = await start(HOUSE);
  const before = await planOf(w);
  const r = await one(w, 'wall.move', { room: 'Living', side: 'north', by: 40, floor: 'f1' });
  assert.match(r.text, /^Moved w1, w8, w5 40 cm north\. r1 Living 19\.8 to 21\.8 m², r2 Kitchen 14\.1 to 15\.5 m², r3 Bedroom 11\.8 to 10\.5 m²/);
  const m = await planOf(w);
  assert.deepEqual([inner(m, 'Living'), inner(m, 'Bedroom')], [[490, 444], [344, 304]]);
  // 남쪽 벽에 붙은 옷장은 벽과 함께, 북쪽 벽에 붙은 침대는 그대로
  assert.equal(item(m, 'Wardrobe').y, item(before, 'Wardrobe').y - 40);
  assert.deepEqual(item(m, 'Double bed'), item(before, 'Double bed'));
  // 침실 문은 있던 위치 그대로다(가운데에 단 문이라 줄어든 벽의 가운데)
  assert.equal(m.openings[door(m, 'Hall', 'Bedroom')].at, null);
  assert.deepEqual(Object.keys(m.openings).length, Object.keys(before.openings).length);
  // 되돌리면 같은 집이다
  await one(w, 'wall.move', { room: 'Living', side: 'north', by: -40, floor: 'f1' });
  const back = await planOf(w);
  assert.deepEqual([back.rooms, back.walls, back.items, back.openings], [before.rooms, before.walls, before.items, before.openings]);
});

test('벽 하나만 옮기면 꺾인 벽이 생기고 옮긴 벽이 원래 id 를 갖는다', async () => {
  const w = await start([{ op: 'plan.draw', input: { rooms: [{ name: 'A', x: 0, y: 0, w: 400, d: 300 }, { name: 'B', x: 400, y: 0, w: 400, d: 300 }, { name: 'C', x: 0, y: 300, w: 800, d: 300 }] } }]);
  const m0 = await planOf(w);
  const wall = m0.rooms.r1.walls.find((x) => m0.rooms.r3.walls.includes(x))!;
  await one(w, 'wall.move', { wall, toward: 'south', by: 50, only: true });
  const m = await planOf(w);
  assert.deepEqual([m.walls[wall].a[1], m.walls[wall].b[1]], [350, 350]);
  assert.deepEqual([inner(m, 'A')[1], inner(m, 'B')[1]], [334, 284]);
  assert.equal(m.rooms.r3.walls.length, 6);
  assert.equal(reader(m).roomsOf(wall).length, 2);
});

test('이동의 한계: 0 에서 올라가며 처음 막히는 곳까지이고, 문이 사라지는 이동은 거절한다', async () => {
  const w = await start(HOUSE);
  const m = await planOf(w);
  // 침실과 거실 사이의 벽
  const wall = m.rooms.r3.walls.find((x) => m.rooms.r1.walls.includes(x))!;
  await one(w, 'wall.move', { wall, toward: 'north', by: 40 });
  // 이 집에서 침실 문(d2)이 달린 벽은 140cm 이고 문은 80cm 다. 60cm 를 넘으면 문이 들어가지 않는다
  const says = await no(w, 'wall.move', { wall, toward: 'north', by: 200 }, /cannot move 200 cm north\. It can move 20 cm before it is blocked\. Past that: door d2 is 80 cm wide and w12 would be only/);
  assert.match(says, /Move or remove it first/);
  // 꼭 100cm 면 벽이 욕실의 벽과 한 줄이 되어 문이 달린 벽이 없어진다
  await no(w, 'wall.move', { wall, toward: 'north', by: 100 }, /It can move 20 cm before it is blocked/);
  assert.ok((await planOf(w)).openings.d2);
  await one(w, 'wall.move', { wall, toward: 'north', by: 20 });
  await no(w, 'wall.move', { wall, toward: 'north', by: 5 }, /cannot move that way at all/);
  await no(w, 'wall.move', { wall, toward: 'east', by: 10 }, /runs west to east, so move it north or south/);
});

test('이동의 한계: 중간에 막히는 구간이 있으면 그 앞까지라고 적는다', async () => {
  const w = await start(HOUSE);
  // 욕실 아래의 벽은 60cm 까지, 그리고 침실 문을 지나친 75cm 부터 140cm 까지 옮길 수 있다. 200cm 를 반씩 나눠 찾으면 막힌 구간을 건너뛴다
  const m = await planOf(w);
  const wall = m.rooms.r4.walls.find((x) => m.rooms.r5.walls.includes(x) && m.walls[x].a[1] === m.walls[x].b[1])!;
  await no(w, 'wall.move', { wall, toward: 'south', by: 200 }, /It can move 60 cm before it is blocked/);
  await no(w, 'wall.move', { wall, toward: 'south', by: 70 }, /It can move 60 cm before it is blocked/);
  await one(w, 'wall.move', { wall, toward: 'south', by: 100 });
});

test('한계는 조금 모자라게 옮기면 되고 조금 넘게 옮기면 안 된다', async () => {
  const w = await start([{ op: 'plan.draw', input: two }]);
  const s = await no(w, 'wall.move', { room: 'A', side: 'east', by: 999 }, /It can move \d+ cm before it is blocked\. Past that: room r2 B would be too small/);
  const most = Number(/move (\d+) cm before it is blocked/.exec(s)![1]);
  await no(w, 'wall.move', { room: 'A', side: 'east', by: most + 10 }, /before it is blocked/);
  await one(w, 'wall.move', { room: 'A', side: 'east', by: most });
});

test('방을 합치면 사이의 문이 없어지고 답에 적는다', async () => {
  const w = await start([{ op: 'plan.draw', input: two }]);
  const r = await one(w, 'rooms.merge', { keep: 'A', join: 'B' });
  assert.match(r.text, /^Joined r2 B to r1 A, now 21\.\d m²\. door d2 was on a wall that is gone, so it was removed/);
  const m = await planOf(w);
  assert.deepEqual([Object.keys(m.rooms), Object.keys(m.openings), m.rooms.r1.walls.length], [['r1'], ['d1'], 4]);
  await no(w, 'rooms.merge', { keep: 'A', join: 'A' }, /same room/);
});

test('방을 떼어 내고, 지우고, 이름과 쓰임을 바꾼다', async () => {
  const w = await start([{ op: 'plan.draw', input: { ...two, items: [{ name: 'Desk', room: 'A', against: 'north', along: 'start', w: 100, d: 60 }] } }]);
  const r = await one(w, 'rooms.add', { rooms: [{ name: 'Closet', x: 250, y: 0, w: 150, d: 120 }] }, '$closet');
  assert.match(r.text, /Added r3 Closet \(cut out of r1 A\) 1\.\d m²\. r1 A 10\.\d to [\d.]+ m²/);
  assert.equal(r.id, 'r3');
  let m = await planOf(w);
  assert.equal(m.rooms.r1.walls.length, 6);
  // 벽의 가운데(y 150)에 있던 문은 벽이 y 120 에서 나뉘어도 남은 벽의 가운데(y 210)로 가지 않고, 들어갈 만큼만 비킨다
  assert.deepEqual(spot(m, m.openings.d2).map(Math.round), [400, 160]);
  assert.match(r.text, /door d2 moved 10 cm to stay on w\d+/);
  await one(w, 'room.set', { room: 'Closet', name: 'Pantry', use: 'storage', color: '#AABBCC' });
  m = await planOf(w);
  assert.deepEqual({ name: m.rooms.r3.name, use: m.rooms.r3.use, color: m.rooms.r3.color }, { name: 'Pantry', use: 'storage', color: '#aabbcc' });
  await one(w, 'room.set', { room: 'r3', use: null, color: null });
  assert.deepEqual(Object.keys((await planOf(w)).rooms.r3).sort(), ['name', 'walls']);
  const gone = await one(w, 'room.remove', { room: 'A' });
  assert.match(gone.text, /^Removed r1 A\..*Its items went with it: i1 Desk/);
  await no(w, 'rooms.add', { rooms: [{ name: 'X', x: 450, y: 50, w: 100, d: 100 }] }, /would stand in the middle of r2 B/);
});

test('문과 창: 두 방 사이, 방의 한쪽, 벽의 끝에서부터의 거리, 여는 쪽', async () => {
  const w = await start([{ op: 'plan.draw', input: two }]);
  const r = await one(w, 'openings.add', { openings: [{ kind: 'window', room: 'B', side: 'south', along: 120, width: 100, sill: 40 }, { between: ['B', 'A'], along: 'end', width: 70 }] }, '$win');
  assert.equal(r.id, 'd3');
  let m = await planOf(w);
  const at = (id: string) => spot(m, m.openings[id]).map(Math.round);
  assert.deepEqual(at('d3'), [520, 300]);
  assert.deepEqual(at('d4'), [400, 300 - 17 - 35]);
  // 뒤에 적은 방으로 열린다
  assert.match((await read(w, { target: 'd4' })).text, /opens into r1/);
  assert.match((await read(w, { target: 'd2' })).text, /opens into r2, hinge at its start/);
  await one(w, 'opening.set', { opening: 'd2', flip: true, hinge: 'end' });
  assert.match((await read(w, { target: 'd2' })).text, /opens into r1, hinge at its end/);
  await one(w, 'opening.set', { opening: 'd2', width: 90, along: 80 });
  m = await planOf(w);
  assert.deepEqual([at('d2'), m.openings.d2.width], [[400, 80], 90]);
  await no(w, 'openings.add', { openings: [{ room: 'A', side: 'north', width: 500 }] }, /is only 400 cm long, too short for 500 cm/);
  await no(w, 'openings.add', { openings: [{ room: 'A', side: 'north', along: 390 }] }, /does not fit at along 390.*can be 40 to 360/);
  await no(w, 'openings.add', { openings: [{ between: ['A', 'B'], entry: true }] }, /entry is for a door to the outside/);
  await no(w, 'openings.add', { openings: [{ kind: 'window', room: 'A', side: 'east' }] }, /has no outer wall on its east side/);
  await no(w, 'openings.add', { openings: [{ room: 'A' }] }, /Say where/);
  await no(w, 'openings.add', { openings: [{ kind: 'window', room: 'A', side: 'north', slide: true }] }, /slide is for doors/);
  await no(w, 'openings.add', { openings: [{ room: 'Z', side: 'north' }] }, /there is no room "Z"/, 'TARGET_NOT_FOUND');
});

test('가구: 벽에 붙이기, 옮기기, 돌리기, 빼기', async () => {
  const w = await start([{ op: 'plan.draw', input: two }]);
  await one(w, 'items.add', { items: [{ name: 'Desk', room: 'B', against: 'east', along: 'start', w: 140, d: 70 }, { name: 'Crate', x: 200, y: 200, w: 50, d: 40, turn: -90 }] }, '$desk');
  let m = await planOf(w);
  // 바깥벽의 안쪽 면(x 790)에 등을 대고 서쪽을 본다
  assert.deepEqual({ ...m.items.i1, wall: undefined }, { name: 'Desk', x: 755, y: 80, w: 140, d: 70, turn: 90, wall: undefined });
  assert.equal(m.items.i2.turn, 270);
  await one(w, 'item.set', { item: 'i1', d: 90 });
  m = await planOf(w);
  assert.deepEqual([m.items.i1.x, m.items.i1.y], [745, 80]);
  await one(w, 'item.set', { item: 'i1', x: 600, y: 150 });
  m = await planOf(w);
  assert.equal(m.items.i1.wall, undefined);
  const out = await one(w, 'item.set', { item: 'i2', x: 2000 });
  assert.match(out.text, /Outside the rooms: i2 Crate/);
  await one(w, 'remove', { ids: ['i1', 'i2', 'd2'] });
  m = await planOf(w);
  assert.deepEqual([Object.keys(m.items), Object.keys(m.openings)], [[], ['d1']]);
  await no(w, 'remove', { ids: ['r1'] }, /Use room\.remove/);
  await no(w, 'remove', { ids: [m.rooms.r1.walls[0]] }, /is part of a room/);
  await no(w, 'remove', { ids: ['i1'] }, /There is no door, window, item or short wall "i1"/, 'TARGET_NOT_FOUND');
  await no(w, 'items.add', { items: [{ name: 'Bed', room: 'A', w: 160, d: 200 }] }, /Say where Bed goes/);
  await no(w, 'items.add', { items: [{ name: 'Bed', room: 'A', against: 'north', x: 10, w: 160, d: 200 }] }, /not both/);
});

test('벽의 종류와 두께, 따로 더한 짧은 벽', async () => {
  const w = await start([{ op: 'plan.draw', input: { ...two, doors: [] } }]);
  const m0 = await planOf(w);
  const shared = m0.rooms.r1.walls.find((x) => m0.rooms.r2.walls.includes(x))!;
  await one(w, 'wall.set', { wall: shared, kind: 'open' });
  assert.deepEqual(inner(await planOf(w), 'A'), [390, 280]);
  await no(w, 'openings.add', { openings: [{ between: ['A', 'B'] }] }, /only an open line/);
  await one(w, 'wall.set', { wall: shared, kind: 'wall', thick: 30 });
  assert.deepEqual(inner(await planOf(w), 'A'), [375, 280]);
  await one(w, 'openings.add', { openings: [{ between: ['A', 'B'] }] });
  await no(w, 'wall.set', { wall: shared, kind: 'open' }, /holds d1 door\. Remove it first/, 'INVALID_STATE');
  const r = await one(w, 'wall.add', { from: [200, 0], to: [200, 120] }, '$half');
  const m = await planOf(w);
  assert.deepEqual([m.walls[r.id].free, Object.keys(m.rooms).length], [true, 2]);
  await no(w, 'wall.add', { from: [100, 200], to: [600, 200] }, /would cross/);
  await one(w, 'remove', { ids: [r.id] });
  assert.ok(!(await planOf(w)).walls[r.id]);
});

test('기울어진 벽: 넓이, 문, 벽 옮기기', async () => {
  const w = await start([{ op: 'plan.draw', input: { rooms: [{ name: 'Wedge', points: [[0, 0], [400, 0], [600, 300], [0, 300]] }, { name: 'Next', points: [[400, 0], [900, 0], [900, 300], [600, 300]] }] } }]);
  let m = await planOf(w);
  const slant = m.rooms.r1.walls.find((x) => m.rooms.r2.walls.includes(x))!;
  // 벽 중심선으로 (400 + 600) / 2 x 300 = 15 m² 이고 안쪽은 조금 작다
  assert.ok(reader(m).size('r1') > 133_000 && reader(m).size('r1') < 137_000, String(reader(m).size('r1')));
  const r = await one(w, 'openings.add', { openings: [{ between: ['Wedge', 'Next'], width: 90 }] }, '$d');
  m = await planOf(w);
  assert.equal(m.openings[r.id].wall, slant);
  const moved = await one(w, 'wall.move', { wall: slant, toward: 'east', by: 60 });
  m = await planOf(w);
  // 벽은 나란히 60cm 옮겨지고, 위아래 벽 위를 미끄러진다
  const xs = [m.walls[slant].a, m.walls[slant].b].sort((p, q) => p[1] - q[1]).map((p) => p[0]);
  assert.ok(Math.abs(xs[0] - 400 - (xs[1] - 600)) < 0.2 && xs[0] > 455, String(xs));
  assert.match(moved.text, /r1 Wedge [\d.]+ to [\d.]+ m², r2 Next/);
  assert.equal(reader(m).roomAt([500, 150]), 'r1');
  assert.ok(m.openings[r.id]);
});

test('맞지 않는 방은 거절한다: 겹침, 가로지름, 틈', async () => {
  const w = await fresh();
  const draw = (rooms: Any[], want: RegExp) => no(w, 'plan.draw', { rooms }, want);
  const A = { name: 'A', x: 0, y: 0, w: 400, d: 300 };
  await draw([A, { name: 'B', x: 200, y: 100, w: 400, d: 400 }], /would (cross|overlap)|cut out|into/);
  // 위와 아래가 한 줄이라 벽이 서로 가로지르지 않는 겹침
  await draw([A, { name: 'B', x: 300, y: 0, w: 400, d: 300 }], /overlap|cover|cross/);
  await draw([A, { name: 'B', x: 0, y: 0, w: 400, d: 300 }], /covers all|overlap/);
  await draw([{ name: 'Bow', points: [[0, 0], [300, 300], [300, 0], [0, 300]] }], /without crossing/);
  await draw([{ name: 'Thin', x: 0, y: 0, w: 50, d: 60 }], /too small|0\.5 m²/);
  await draw([], /needs rooms/);
  // 조금 어긋난 것은 맞춘다
  await one(w, 'plan.draw', { rooms: [A, { name: 'B', x: 404, y: 0, w: 396, d: 300 }] });
  assert.equal(Object.keys((await planOf(w)).walls).length, 7);
});

test('나쁜 입력: 숫자가 아닌 것, 끝이 없는 것, 음수, 너무 먼 곳, 긴 글, 모르는 칸', async () => {
  const w = await fresh();
  const room = (more: Any) => ({ rooms: [{ name: 'A', x: 0, y: 0, w: 400, d: 300, ...more }] });
  for (const [more, want] of [
    [{ w: -400 }, /w of A must be from 50/], [{ w: '400' }, /must be a number/], [{ x: null }, /must be a number/], [{ x: 1e9 }, /must be from -10000 to 10000/],
    [{ name: 'x'.repeat(61) }, /at most 60 characters/], [{ name: '' }, /must be text/], [{ name: 'a\nb' }, /one line/], [{ color: 'red' }, /is a color like/], [{ size: 3 }, /does not have size/], [{ points: [[0, 0], [1, 'a'], [2, 2]] }, /not both|must be a number/],
  ] as const) await no(w, 'plan.draw', room(more), want);
  // JSON 으로는 올 수 없지만 논리 스스로도 막는다(QuickJS 로 넘기는 글은 NaN 을 null 로 바꾼다)
  for (const v of [NaN, Infinity, -Infinity]) assert.equal(call('plan', [{ records: {} }, { op: 'plan.draw', input: room({ w: v }) }, { tempNames: [], stepIndex: 0 }]).error, 'INVALID_INPUT');
  for (const v of [NaN, Infinity]) assert.throws(() => numberInput(v, 'w', -10, 10), /w must be a number in cm/);
  await no(w, 'plan.draw', { rooms: 'A' }, /must be a list/);
  await no(w, 'plan.draw', { ...room({}), height: 5 }, /height/);
  await no(w, 'plan.draw', { ...room({}), items: [{ name: 'X', x: 1, y: 1, w: -5, d: 10 }] }, /items 1: w of X must be from 5/);
  await no(w, 'wall.teleport', {}, /wall\.teleport/);
});

test('한도: 층 10, 층마다 방 60 과 가구 300, 목록의 길이', async () => {
  const w = await fresh();
  const rooms = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `R${i}`, x: (i % 10) * 200, y: Math.floor(i / 10) * 200, w: 200, d: 200 }));
  await no(w, 'plan.draw', { rooms: rooms(61) }, /rooms takes at most 60/, 'RESOURCE_LIMIT');
  await one(w, 'plan.draw', { rooms: rooms(60), items: Array.from({ length: 300 }, (_, i) => ({ name: 'Box', x: 100 + (i % 60), y: 100, w: 10, d: 10, loose: true })) });
  await no(w, 'rooms.add', { rooms: [{ name: 'More', x: -200, y: 0, w: 200, d: 200 }] }, /at most 60 rooms \(there would be 61/, 'RESOURCE_LIMIT');
  await no(w, 'items.add', { items: [{ name: 'More', x: 100, y: 100, w: 10, d: 10 }] }, /at most 300 items/, 'RESOURCE_LIMIT');
  for (let f = 2; f <= 10; f += 1) await one(w, 'plan.draw', { name: `L${f}`, rooms: rooms(1) });
  await no(w, 'plan.draw', { name: 'L11', rooms: rooms(1) }, /at most 10 floors/, 'RESOURCE_LIMIT');
});

test('층: 새로 그리기, 다시 그리기, 이름과 순서와 높이 바꾸기, 지우기', async () => {
  const w = await start(HOUSE);
  await no(w, 'plan.draw', { name: 'Upper floor', rooms: [{ name: 'A', x: 0, y: 0, w: 400, d: 300 }] }, /f2 Upper floor is drawn already.*"replace": true/, 'INVALID_STATE');
  await no(w, 'rooms.add', { rooms: [{ name: 'A', x: -300, y: 0, w: 300, d: 300 }] }, /Say which floor: f1 Ground floor, f2 Upper floor/);
  const r = await one(w, 'floor.set', { floor: 'Upper floor', name: 'Top', height: 260, inner: 10, passage: 80 });
  assert.match(r.text, /^f2 is now Top, floor 2 of 2, ceiling 260, outer walls 20, inner walls 10, passage 80/);
  // 벽이 얇아지면 붙은 가구가 벽에 붙은 채 따라온다
  const m = await planOf(w, 'f2');
  assert.equal(item(m, 'Desk').y, 360 - 5 - 32.5);
  await one(w, 'floor.set', { floor: 'f2', position: 1 });
  assert.deepEqual((await houseOf(w)).order, ['f2', 'f1']);
  await no(w, 'floor.set', { floor: 'f2', position: 3 }, /from 1 \(the lowest floor\) to 2/);
  await no(w, 'floor.set', { floor: 'f2' }, /needs at least one of/);
  await no(w, 'floor.remove', {}, /needs floor/);
  const gone = await one(w, 'floor.remove', { floor: 'Top' });
  assert.match(gone.text, /^Removed f2 Top with 5 rooms and 8 items/);
  assert.deepEqual((await houseOf(w)).order, ['f1']);
  await one(w, 'plan.draw', { floor: 'f1', replace: true, rooms: [{ name: 'Only', x: 0, y: 0, w: 400, d: 300 }] });
  const f = await planOf(w);
  assert.deepEqual([f.floor.name, Object.values(f.rooms).map((x) => x.name), Object.keys(f.items)], ['Ground floor', ['Only'], []]);
});

test('같은 이름의 방은 id 로 물어보고, 층을 주지 않아도 id 로 찾는다', async () => {
  const w = await start(HOUSE);
  await one(w, 'room.set', { room: 'r6', name: 'Living' });
  await no(w, 'room.set', { room: 'Living', name: 'X' }, /2 rooms are named Living\. Use the id: r1 \(Ground floor\), r6 \(Upper floor\)/, 'TARGET_NOT_FOUND');
  await one(w, 'room.set', { room: 'Living', floor: 'f2', name: 'Suite' });
  await one(w, 'items.add', { items: [{ name: 'Lamp', room: 'Suite', against: 'south', w: 30, d: 30 }] });
  assert.equal(Object.values((await planOf(w, 'f2')).items).at(-1)!.name, 'Lamp');
  for (const id of ['constructor', '__proto__', 'toString']) await no(w, 'item.set', { item: id, w: 10 }, /there is no item/, 'TARGET_NOT_FOUND');
});

test('한 요청의 여러 조작에서 앞 조작이 만든 것을 임시 이름으로 부른다', async () => {
  const w = await fresh();
  const r = ok(await send(w, [
    { op: 'plan.draw', as: '$f', input: two },
    { op: 'rooms.add', as: '$r', input: { floor: '$f', rooms: [{ name: 'C', x: 0, y: 300, w: 800, d: 200 }] } },
    { op: 'openings.add', as: '$d', input: { floor: '$f', openings: [{ between: ['A', '$r'] }] } },
    { op: 'items.add', as: '$i', input: { items: [{ name: 'Desk', room: '$r', against: 'south', w: 100, d: 50 }] } },
    { op: 'item.set', input: { item: '$i', along: 'end', against: 'south' } },
  ] as never));
  assert.deepEqual([r.ids.$f, r.ids.$r, r.ids.$d, r.ids.$i], ['f1', 'r3', 'd3', 'i1']);
  assert.doesNotMatch(r.summary, /\$/);
  assert.doesNotMatch(JSON.stringify(await houseOf(w)), /\$/);
});

test('사무실 크기에서도 조작이 되고 벽 하나가 여러 방을 함께 바꾼다', async () => {
  const w = await start([office()]);
  const r = await one(w, 'wall.move', { room: 'Office 3', side: 'east', by: 30 });
  assert.match(r.text, /Moved w\d+ 30 cm east\. r5 Office 3 16\.8 to 18\.6 m², r6 Office 4 16\.8 to 15\.1 m²/);
});
