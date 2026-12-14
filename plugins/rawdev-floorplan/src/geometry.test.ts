// 도형의 계산. 답을 손으로 구할 수 있는 모양으로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { area, clean, core, crosses, inside, near, overlap, type Pt } from './geometry.ts';

const box = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const L: Pt[] = [[0, 0], [300, 0], [300, 100], [100, 100], [100, 300], [0, 300]];
const close = (a: number, b: number, d = 0.5) => assert.ok(Math.abs(a - b) <= d, `${a} ${b}`);

test('넓이와 안쪽, 점에서 선까지', () => {
  assert.equal(Math.abs(area(L)), 50000);
  assert.equal(Math.abs(area([...L].reverse())), 50000);
  assert.deepEqual([[50, 50], [200, 50], [50, 200], [200, 200], [-1, 50]].map((p) => inside(p as Pt, L)), [true, true, true, false, false]);
  const n = near([50, 30], [0, 0], [100, 0]);
  assert.deepEqual([n.d, n.t, n.q], [30, 50, [50, 0]]);
  assert.equal(near([-30, 40], [0, 0], [100, 0]).d, 50, '끝을 지난 점은 끝까지의 거리');
});

test('겹친 깊이: 모서리를 함께 쓰면 0 이고, 겹치면 빼내는 데 드는 거리다. 점의 차례는 상관없다', () => {
  assert.equal(overlap(box(0, 0, 100, 100), box(100, 0, 100, 100)), 0);
  assert.equal(overlap(box(0, 0, 100, 100), box(100, 100, 100, 100)), 0);
  close(overlap(box(0, 0, 100, 100), box(60, 0, 100, 100)), 40, 0.01);
  close(overlap(box(0, 0, 100, 100), box(60, 90, 100, 100)), 10, 0.01);
  close(overlap(box(0, 0, 100, 100).reverse(), box(60, 90, 100, 100)), 10, 0.01);
  // 돌아간 가구: 네모끼리는 겹치지만 모양은 겹치지 않는다
  const diamond: Pt[] = [[50, 0], [100, 50], [50, 100], [0, 50]];
  assert.equal(overlap(diamond, box(80, 80, 40, 40)), 0);
  assert.equal(overlap(diamond, box(75, 75, 40, 40)), 0);
  close(overlap(diamond, box(60, 60, 40, 40)), 30 / Math.SQRT2, 0.01);
});

test('두 선이 서로를 가로지르는지: 끝이 닿거나 나란한 것은 아니다', () => {
  assert.equal(crosses([0, 0], [100, 100], [0, 100], [100, 0]), true);
  assert.equal(crosses([0, 0], [100, 0], [100, 0], [100, 100]), false);
  assert.equal(crosses([0, 0], [100, 0], [0, 10], [100, 10]), false);
  assert.equal(crosses([0, 0], [100, 0], [50, 10], [50, 100]), false);
});

test('이름을 둘 가운데는 꺾인 방에서도 방 안이다', () => {
  for (const p of [L, box(0, 0, 400, 100), [[0, 0], [300, 0], [300, 300], [200, 300], [200, 50], [100, 50], [100, 300], [0, 300]] as Pt[]]) assert.ok(inside(core(p), p));
  assert.deepEqual(core(box(0, 0, 200, 200)).map(Math.round), [100, 100]);
});

test('한 줄 위의 점과 겹친 점은 없앤다', () => {
  assert.equal(clean([[0, 0], [50, 0], [100, 0], [100, 0], [100, 100], [0, 100], [0, 50]]).length, 4);
});
