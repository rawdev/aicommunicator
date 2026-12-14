// 알리기만 하는 검사(설계 4절의 목록마다)와, 지나갈 폭을 재는 계산. 알림은 조작을 막지 않고 답에 적힌다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, checkHouse, type CheckOptions } from './check.ts';
import { walk } from './passage.ts';
import { copyPlan, reader } from './plan.ts';
import { full, HOUSE } from './samples.ts';
import { drawn, no, one, read, start, type Any } from './tools.ts';

const A = { name: 'A', x: 0, y: 0, w: 400, d: 300 };
const B = { name: 'B', x: 400, y: 0, w: 400, d: 300 };
const entry = { room: 'A', side: 'west', entry: true };
const between = { between: ['A', 'B'] };
const plan = (input: Any) => drawn({ op: 'plan.draw', input: { rooms: [A, B], doors: [entry, between], ...input } }).floors.f1;
const codes = (input: Any, o: CheckOptions = {}) => check(plan(input), o).notes.map((n) => `${n.code} ${n.ids.join(' ')}`);
const crate = (more: Any) => ({ name: 'Crate', w: 60, d: 60, ...more });

test('볼 것이 없는 집은 알림이 없다', () => {
  assert.deepEqual(codes({}), []);
  assert.deepEqual(codes({ items: [{ name: 'Bed', room: 'B', against: 'east', w: 140, d: 200 }] }), []);
});

test('가구: 벽에 들어감, 서로 겹침. 의자와 깔개는 보지 않는다', () => {
  assert.deepEqual(codes({ items: [crate({ x: 30, y: 250 })] }), ['item_in_wall i1 w4']);
  assert.deepEqual(codes({ items: [crate({ x: 200, y: 250 }), crate({ x: 240, y: 250 })] }), ['items_overlap i1 i2']);
  assert.deepEqual(codes({ items: [crate({ x: 200, y: 250 }), { name: 'Chair', x: 240, y: 250, w: 40, d: 40 }, { name: 'Rug', x: 200, y: 200, w: 200, d: 150 }] }), []);
  // 스스로 정할 수도 있다
  assert.deepEqual(codes({ items: [crate({ x: 200, y: 250 }), crate({ x: 240, y: 250, loose: true })] }), []);
});

test('문: 열다가 가구나 다른 문에 부딪힘, 문과 창이 겹침', () => {
  assert.ok(codes({ items: [crate({ x: 450, y: 170 })] }).includes('door_hits d2 i1'));
  assert.ok(!codes({ doors: [entry, { ...between, slide: true }], items: [crate({ x: 500, y: 170 })] }).some((c) => c.startsWith('door_hits')));
  const C = { name: 'C', x: 0, y: 300, w: 400, d: 300 };
  assert.ok(codes({ rooms: [A, B, C], doors: [entry, { between: ['B', 'A'], along: 250 }, { between: ['C', 'A'], along: 360, hinge: 'end' }] }).some((c) => c.startsWith('doors_hit d2 d3')));
  assert.deepEqual(codes({ windows: [{ room: 'A', side: 'north', along: 100, width: 100 }, { room: 'A', side: 'north', along: 150, width: 100 }] }), ['openings_overlap d3 d4']);
});

test('들어갈 문이 없는 방, 밖으로 나가는 문이 없는 집, 가구에 막힌 곳', () => {
  assert.deepEqual(codes({ doors: [entry] }), ['no_way r2']);
  assert.deepEqual(codes({ doors: [between] }), ['no_entrance ']);
  // 방을 가로막는 장
  assert.deepEqual(codes({ items: [{ name: 'Shelf', x: 200, y: 150, w: 30, d: 290 }, crate({ x: 340, y: 60 })] }).filter((c) => c.startsWith('blocked')), ['blocked d2 r1', 'blocked i2 r1']);
  // 현관 안에 놓인 것
  assert.ok(codes({ items: [crate({ x: 25, y: 150, d: 90 })] }).includes('blocked d1 r1'));
  // 마주 보는 두 문이 방 밖으로 이어지지 않는다(칸의 줄 끝과 다음 줄의 처음)
  assert.deepEqual(codes({ items: [{ name: 'Shelf', x: 200, y: 150, w: 30, d: 280 }] }), ['blocked d2 r1']);
});

test('통로의 폭은 실제 모양으로 재고, 기준은 층마다 바꿀 수 있다', () => {
  const items = [{ name: 'Shelf', x: 200, y: 115, w: 40, d: 209 }];
  // 바깥벽 안쪽 면은 y 10 과 290 이다. 장의 남쪽 끝은 219.5 이므로 남은 폭은 70.5
  assert.deepEqual(codes({ items }), []);
  const narrow = check(plan({ items, passage: 80 })).notes;
  assert.deepEqual(narrow.map((n) => n.code), ['narrow']);
  assert.match(narrow[0].text, /is only 7[01] cm wide, next to i1 Shelf$/);
  assert.equal(narrow[0].room, 'r1');
  // 45도로 돌린 가구 사이도 칸의 크기가 아니라 모양으로 잰다
  const turned = check(plan({ items: [{ name: 'One', x: 200, y: 70, w: 120, d: 120, turn: 0 }, { name: 'Two', x: 200, y: 235, w: 120, d: 110, turn: 0 }] })).notes.find((n) => n.code === 'narrow');
  assert.match(turned!.text, /only 50 cm wide, between i1 One and i2 Two|only 50 cm wide, between i2 Two and i1 One/);
  // 방을 여러 각도로 가로막고 틈 하나를 남기면, 어느 각도에서도 그 틈의 폭이 나온다
  for (const turn of [0, 17, 45, 72, 90, 110]) for (const gap of [30, 44, 63, 78]) {
    const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const block = (k: number) => ({ name: 'Block', x: 500 + c * k * (gap / 2 + 450), y: 500 + s * k * (gap / 2 + 450), w: 900, d: 20, turn });
    const m = drawn({ op: 'plan.draw', input: { passage: 100, rooms: [{ name: 'Hall', x: 0, y: 0, w: 1000, d: 1000 }], doors: [{ room: 'Hall', side: turn > 45 && turn < 135 ? 'west' : 'north', entry: true }], items: [block(-1), block(1), { name: 'Safe', x: turn > 45 && turn < 135 ? 900 : 500, y: turn > 45 && turn < 135 ? 500 : 900, w: 40, d: 40 }] } }).floors.f1;
    const n = check(m).notes.find((x) => x.code === 'narrow');
    const got = Number(/only (\d+) cm/.exec(n?.text ?? '')?.[1]);
    assert.ok(Math.abs(got - gap) <= 1, `turn ${turn} gap ${gap}: ${n?.text}`);
  }
  // 폭이 좁은 문도 좁은 곳이다
  assert.deepEqual(codes({ doors: [entry, { ...between, width: 50 }] }), ['narrow d2']);
});

/** 계단에 걸리지 않는 현관 */
const out = { room: 'A', side: 'east', entry: true };
test('계단: 없음, 위층의 빈 곳으로 올라감, 위층에 그려지지 않음, 어긋남', () => {
  const up = (more: Any, stairs: Any | null = { name: 'Stairs', x: 100, y: 200, w: 80, d: 150 }) => checkHouse(drawn(
    { op: 'plan.draw', input: { name: 'G', rooms: [A], doors: [out], items: stairs ? [stairs] : [] } },
    { op: 'plan.draw', input: { name: 'U', rooms: [A], ...more } },
  )).notes.map((n) => `${n.floor} ${n.code}`);
  const same = { name: 'Stairs', x: 100, y: 200, w: 80, d: 150 };
  assert.deepEqual(up({ items: [same] }), []);
  assert.deepEqual(up({ items: [same] }, null), ['f1 no_stairs']);
  assert.ok(up({ items: [] }).includes('f2 stairs_hole'));
  assert.deepEqual(up({ items: [{ ...same, x: 160 }] }), ['f2 stairs_hole']);
  assert.ok(up({ rooms: [{ ...A, x: 400 }], items: [{ ...same, x: 500 }] }).includes('f1 stairs_nowhere'));
});

test('이웃하지 않은 층의 계단은 서로 견주지 않는다', () => {
  const s = (x: number) => ({ name: 'Stairs', x, y: 200, w: 80, d: 150 });
  const h = drawn(
    { op: 'plan.draw', input: { name: '1', rooms: [A], doors: [{ ...out, along: 60 }], items: [s(100)] } },
    { op: 'plan.draw', input: { name: '2', rooms: [A], items: [s(100), s(300)] } },
    { op: 'plan.draw', input: { name: '3', rooms: [A], items: [s(300)] } },
  );
  // 2층에서 3층으로 가는 계단(300)은 맞고, 1층에서 온 계단(100)은 3층에 없다
  assert.deepEqual(checkHouse(h).notes.map((n) => `${n.floor} ${n.code}`), ['f3 stairs_hole']);
});

test('조작의 답에는 새로 생긴 알림만 적는다', async () => {
  const w = await start([{ op: 'plan.draw', input: { rooms: [A, B], doors: [entry, between], items: [crate({ x: 30, y: 250 })] } }]);
  const a = await one(w, 'items.add', { items: [crate({ x: 450, y: 170 })] });
  assert.match(a.text, /New to look at: d2 door hits i2 Crate when it opens/);
  assert.doesNotMatch(a.text, /goes \d+ cm into the wall/);
  assert.match((await read(w)).text, /To look at \(\d\): i1 Crate goes \d+ cm into the wall w4\. d2 door hits i2 Crate/);
  const b = await one(w, 'item.set', { item: 'i2', x: 700, y: 80 });
  assert.doesNotMatch(b.text, /New to look at/);
  const c = await one(w, 'remove', { ids: ['d2'] });
  assert.match(c.text, /New to look at: There is no way into r2 B/);
});

test('검사하지 못한 방은 답과 읽기에 적고, 방 하나를 읽으면 검사한다', async () => {
  const w = await start([]);
  const r = await one(w, 'plan.draw', full().input!);
  const left = /The width of the ways was not checked in (.*?)\. Read the room/.exec(r.text);
  assert.ok(left, r.text.slice(-300));
  const id = /^r\d+/.exec(left[1])![0];
  const m = (await read(w)).json.house.floors.f1;
  // 격리 실행기 밖에서 모두 보면 못 본 방이 없다
  assert.deepEqual(check(m).unchecked, []);
  assert.match((await read(w)).text, /not checked in r\d+/);
  assert.doesNotMatch((await read(w, { target: id })).text, /not checked/);
  await no(w, 'plan.draw', { name: 'Full floor', rooms: [A] }, /is drawn already/, 'INVALID_STATE');
});

test('일의 양을 주면 그 안에서 멈추고, 남은 방을 적는다', () => {
  const m = drawn(HOUSE[0]).floors.f1;
  const all = check(m);
  assert.deepEqual(all.unchecked, []);
  const some = check(m, { budget: { left: 12_000 } });
  assert.ok(some.unchecked.length > 0 && some.unchecked.length < 5, String(some.unchecked));
  assert.equal(check(m, { budget: { left: 0 } }).notes.filter((n) => n.room).length, 0);
  // 방 하나가 남은 일보다 크면 재기 시작하지 않는다. 넓은 방 하나가 시간을 모두 쓰지 않는다
  const budget = { left: 100 };
  assert.equal(walk(reader(m), 'r1', [], [250, 500], budget), null);
  assert.equal(budget.left, 100);
  // 받은 층을 고치지 않는다
  const before = JSON.stringify(m);
  check(copyPlan(m));
  reader(m).size('r1');
  assert.equal(JSON.stringify(m), before);
});
