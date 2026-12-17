// 화면 그룹의 나무(editing.ts 의 GroupTree, instances-and-switching.md 8절 6번, rawdev 2026-12-17). 부모, 단계, 높이, 경로, 나무 차례, 그리고 옛 작업의
// 그룹(parent 칸이 없다)과 부모가 없거나 고리가 진 그룹을 맨 위로 읽는 것을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StoredRecord } from '../store/store.ts';
import { GroupTree, groupRecords, withParent, type GroupContent } from './editing.ts';

const g = (id: string, name: string, order: number, parent?: string | null): StoredRecord => ({
  id,
  type: 'group',
  owner: null,
  rev: 'h1',
  content: { name, order, suggested: false, ...(parent === undefined ? {} : { parent }) } satisfies GroupContent,
});

test('옛 작업의 그룹(parent 칸 없음)은 모두 맨 위 그룹이고 경로는 이름이다', () => {
  const tree = new GroupTree(groupRecords([g('g2', '2화', 2), g('g1', ' 1화 ', 1)]));
  assert.deepEqual(tree.children(null).map((x) => x.id), ['g1', 'g2']);
  assert.deepEqual([tree.parent('g1'), tree.depth('g1'), tree.height('g1'), tree.path('g1')], [null, 1, 1, '1화']);
  assert.deepEqual(tree.ordered().map((x) => x.id), ['g1', 'g2']);
});

test('부모, 단계, 높이, 경로, 자손, 나무 차례(같은 부모 안에서는 order 차례)', () => {
  // 3D(g1) > Episode 1(g2) > cuts(g4), 3D > Episode 0(g5, order 가 더 작다), Other(g3)
  const tree = new GroupTree(groupRecords([g('g1', '3D', 1), g('g2', 'Episode 1', 3, 'g1'), g('g3', 'Other', 2, null), g('g4', 'cuts', 4, 'g2'), g('g5', 'Episode 0', 0, 'g1')]));
  assert.deepEqual(tree.ordered().map((x) => tree.path(x.id)), ['3D', '3D/Episode 0', '3D/Episode 1', '3D/Episode 1/cuts', 'Other']);
  assert.deepEqual([tree.depth('g4'), tree.height('g1'), tree.height('g2'), tree.height('g4')], [3, 3, 2, 1]);
  assert.deepEqual(tree.descendants('g1'), ['g5', 'g2', 'g4']);
  assert.deepEqual(tree.children('g2').map((x) => x.id), ['g4']);
});

test('부모가 이 작업에 없거나 고리가 진 그룹은 맨 위로 읽어 목록이 깨지지 않는다', () => {
  const tree = new GroupTree(groupRecords([g('g1', 'a', 1, 'g9'), g('g2', 'b', 2, 'g3'), g('g3', 'c', 3, 'g2'), g('g4', 'd', 4, 'g4')]));
  assert.deepEqual([tree.parent('g1'), tree.parent('g4')], [null, null]);
  // 고리(g2 와 g3 가 서로의 부모)는 끊는다. 어느 쪽이든 끝이 나고 모두 목록에 한 번씩 나온다
  assert.deepEqual(tree.ordered().map((x) => x.id).sort(), ['g1', 'g2', 'g3', 'g4']);
  for (const id of ['g2', 'g3']) assert.ok(tree.depth(id) <= 2, id);
});

test('withParent: 맨 위(null)면 parent 칸을 두지 않는다', () => {
  const c: GroupContent = { name: 'x', order: 1, suggested: true, parent: 'g1' };
  assert.deepEqual(withParent(c, null), { name: 'x', order: 1, suggested: true });
  assert.deepEqual(withParent({ name: 'x', order: 1, suggested: true }, 'g2'), { name: 'x', order: 1, suggested: true, parent: 'g2' });
});
