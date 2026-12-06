// 넘기는 데이터의 모양(shapes.ts). 뼈대 검사, 수와 표본과 나눔, describe().data 의 검사, 지시의 검사, select 로 자르기를 모양마다 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData } from '@aic/plugin-sdk';
import type { AicError } from '../engine/engine.ts';
import { checkDeclaration, checkInstructions, countsOf, cutData, frameProblem, partsOf, samplesOf, PART_MAX_ITEMS } from './shapes.ts';

const treeData = (): ExchangeData => ({
  shape: 'tree',
  fields: { name: 'Name' },
  roots: [
    {
      id: 'c',
      name: 'Center',
      children: [
        { id: 'a', name: 'A', children: [{ id: 'a1', name: 'A1', children: [{ id: 'a11', name: 'A11' }] }, { id: 'a2', name: 'A2' }] },
        { id: 'b', name: 'B', children: [] },
      ],
    },
  ],
  links: [
    { from: 'a1', to: 'b', label: 'x' },
    { from: 'a2', to: 'z', label: 'gone' },
    { from: 'b', to: 'c', label: 'y' },
    'plain',
  ],
  direction: 'down',
});

const cut = (d: ExchangeData, select: Record<string, unknown> | undefined, imported: string[] = []) => cutData(d, select, new Set(imported), { ...(select ? { select } : {}), map: { name: 'title' } });

const invalid = (run: () => unknown, pattern: RegExp) => {
  try {
    run();
  } catch (e) {
    assert.equal((e as AicError).reason, 'instructions_invalid');
    assert.match((e as AicError).message, pattern);
    return;
  }
  assert.fail('no instructions_invalid');
};

test('뼈대 검사: id 가 비거나 겹치면, children 이 목록이 아니면, 표의 행이 열 수와 다르면, 파일에 작업 파일 id 가 없으면 그 까닭이다', () => {
  assert.equal(frameProblem(treeData(), true), null);
  assert.match(frameProblem({ shape: 'blob', fields: {} }, true)!, /shape must be one of/);
  assert.match(frameProblem({ shape: 'tree', fields: { a: 1 }, roots: [] }, true)!, /fields must be/);
  assert.match(frameProblem({ shape: 'tree', fields: {}, roots: [{ id: 'a', children: [{ id: 'a' }] }] }, true)!, /id a appears twice/);
  assert.match(frameProblem({ shape: 'tree', fields: {}, roots: [{ id: 'a', children: 'x' }] }, true)!, /children of a must be a list/);
  assert.match(frameProblem({ shape: 'tree', fields: {}, roots: [{ name: 'no id' }] }, true)!, /must have an id/);
  assert.match(frameProblem({ shape: 'graph', fields: {}, nodes: [{ id: 'n' }], edges: [{ id: 'n', from: 'n', to: 'n' }] }, true)!, /id n appears twice/);
  assert.match(frameProblem({ shape: 'graph', fields: {}, nodes: [], edges: [{ id: 'e', from: 1, to: 'n' }] }, true)!, /from and to/);
  assert.match(frameProblem({ shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rows: [[1, 2]] }, true)!, /row 0 has 2 cells/);
  assert.match(frameProblem({ shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rows: [], rowsFile: 'file-1' }, true)!, /rows or rowsFile/);
  assert.equal(frameProblem({ shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rowsFile: 'file-1' }, true), null);
  assert.match(frameProblem({ shape: 'file', fields: {}, files: [{ key: 'p', mediaType: 'image/png', bytes: 3, name: 'p.png' }] }, true)!, /no work file id/);
  assert.equal(frameProblem({ shape: 'file', fields: {}, files: [{ key: 'p', mediaType: 'image/png', bytes: 3, name: 'p.png' }] }, false), null);
  assert.match(frameProblem({ shape: 'list', fields: {}, items: [{ id: 'x' }], notIncluded: [{ count: 1 }] }, true)!, /what/);
});

test('수와 표본: 나무는 층마다의 수와 너비 우선의 앞 다섯(아이 수), 표는 열 전체와 앞 행, 그래프는 앞 노드와 앞 선이다', () => {
  const d = treeData();
  assert.deepEqual(countsOf(d), { items: 6, roots: 1, depth: 4, byDepth: [1, 2, 2, 1] });
  assert.deepEqual(
    (samplesOf(d) as Array<{ id: string; children: number }>).map((s) => [s.id, s.children]),
    [['c', 2], ['a', 2], ['b', 0], ['a1', 1], ['a2', 0]],
  );
  const table: ExchangeData = { shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rows: Array.from({ length: 9 }, (_, i) => [`r${i}`]) };
  assert.deepEqual(countsOf(table), { rows: 9, columns: 1 });
  assert.deepEqual((samplesOf(table) as { rows: unknown[] }).rows.length, 5);
  assert.deepEqual(countsOf({ shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rowsFile: 'file-2' }, 1234), { columns: 1, rowsFile: 'file-2', rowsFileBytes: 1234 });
  assert.deepEqual(countsOf({ shape: 'file', fields: {}, files: [{ key: 'a', mediaType: 'x', bytes: 5, name: 'a' }, { key: 'b', mediaType: 'x', bytes: 7, name: 'b' }] }), { files: 2, bytes: 12 });
  // 표본의 긴 글과 긴 목록
  const long = samplesOf({ shape: 'list', fields: {}, items: [{ id: 'x', text: 'y'.repeat(300), tags: Array.from({ length: 30 }, (_, i) => i) }] }) as Array<{ text: string; tags: unknown[] }>;
  assert.equal([...long[0].text].length, 201);
  assert.deepEqual(long[0].tags.slice(-1), ['… (20 more)']);
});

test('나눔: 항목 수와 바이트로 묶고, 그래프의 선은 뒤 끝의 부분에 함께 가며, 파일은 수로만 나눈다', () => {
  const nodes = Array.from({ length: 1500 }, (_, i) => ({ id: `n${i}` }));
  const edges = [{ id: 'e0', from: 'n0', to: 'n1400' }];
  const g = partsOf({ shape: 'graph', fields: {}, nodes, edges });
  assert.equal(g.suggested, 2);
  assert.equal((g.selects![0].nodes as string[]).length, PART_MAX_ITEMS);
  assert.deepEqual(partsOf({ shape: 'list', fields: {}, items: [{ id: 'a' }] }), { suggested: 1, unit: 'items' });
  // 바이트 한도(2MB)로도 나눈다
  const big = partsOf({ shape: 'list', fields: {}, items: Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, text: 'x'.repeat(900_000) })) });
  assert.deepEqual(big.selects, [{ range: [0, 1] }, { range: [2, 3] }, { range: [4, 4] }]);
  const files = partsOf({ shape: 'file', fields: {}, files: Array.from({ length: 1001 }, (_, i) => ({ key: `k${i}`, mediaType: 'x', bytes: 1e9, name: 'n' })) });
  assert.equal(files.suggested, 2);
  assert.match(partsOf({ shape: 'table', fields: {}, columns: [{ key: 'a', name: 'A', type: 'text' }], rowsFile: 'file-4' }).note!, /work file file-4/);
});

test('describe().data: 맞는 것만 남기고 뺀 것의 까닭을 적는다', () => {
  const ok = { exports: { shape: 'tree', summary: 's', fields: { a: 'b' } }, imports: [{ shape: 'list', summary: 's', instructions: { map: 'm' }, example: { map: { a: 'b' } } }] };
  assert.deepEqual(checkDeclaration(ok), { declared: ok, problems: [] });
  assert.deepEqual(checkDeclaration(undefined), { declared: {}, problems: [] });
  const bad = checkDeclaration({ exports: { shape: 'tree' }, imports: [{ shape: 'list', summary: 's', instructions: { where: 'x' } }] });
  assert.deepEqual(bad.declared, {});
  assert.equal(bad.problems.length, 2);
});

test('지시의 검사: 다섯 말만 받고 모양을 본다', () => {
  assert.deepEqual(checkInstructions(undefined), {});
  assert.deepEqual(checkInstructions({ select: {}, map: { a: 'b' }, drop: ['c'], place: { mode: 'under', at: 'n1' }, options: { x: 1 } }).place, { mode: 'under', at: 'n1' });
  invalid(() => checkInstructions({ pick: 1 }), /unknown words: pick/);
  invalid(() => checkInstructions([]), /JSON object/);
  invalid(() => checkInstructions({ place: { mode: 3 } }), /place must be/);
});

test('나무 자르기: subtree 와 subtrees 의 노드가 뿌리가 되고 depth 로 층을 남긴다. 옆 칸의 선은 양 끝이 자른 것이나 앞서 들인 것일 때만 간다', () => {
  const d = treeData();
  const one = cut(d, { subtree: 'a' });
  assert.deepEqual((one.data.roots as Array<{ id: string }>).map((r) => r.id), ['a']);
  assert.equal(one.items, 4);
  // a1-b 는 b 가 잘린 것도 들인 것도 아니라 빠지고, b 를 앞서 들였으면 간다
  assert.deepEqual(one.data.links, ['plain']);
  assert.deepEqual(cut(d, { subtree: 'a' }, ['b']).data.links, [{ from: 'a1', to: 'b', label: 'x' }, 'plain']);
  assert.equal(one.data.direction, 'down');
  // 지시에서 select 는 빠지고 map 은 그대로 간다
  assert.deepEqual(one.instructions, { map: { name: 'title' } });
  const shallow = cut(d, { subtrees: ['a', 'b'], depth: 2 });
  assert.equal(shallow.items, 4);
  assert.deepEqual((shallow.data.roots as Array<{ children: Array<{ children: unknown[] }> }>)[0].children.map((c) => c.children), [[], []]);
  assert.equal(((d.roots as Array<{ children: Array<{ children: Array<{ children: unknown[] }> }> }>)[0].children[0].children[0].children).length, 1, '원래 데이터는 바뀌지 않는다');
  assert.equal(cut(d, { depth: 1 }).items, 1);
  invalid(() => cut(d, { subtree: 'a', subtrees: ['b'] }), /Give one of them/);
  invalid(() => cut(d, { subtrees: ['a', 'a1'] }), /inside another picked item: a1/);
  invalid(() => cut(d, { subtree: 'zz' }), /not in the data: zz/);
  invalid(() => cut(d, { depth: 0 }), /depth must be/);
  invalid(() => cut(d, { nodes: ['a'] }), /does not fit tree data/);
});

test('표 자르기: columns 는 그 차례로, rows 는 원래 행 번호, where 는 모두 맞는 행이고 자른 행의 원래 번호를 rowIndex 로 둔다. 큰 표는 columns 만 쓰고 rows 와 where 를 넘긴다', () => {
  const d: ExchangeData = {
    shape: 'table',
    fields: {},
    columns: [
      { key: 'name', name: 'Name', type: 'text' },
      { key: 'qty', name: 'Qty', type: 'number' },
    ],
    rows: [
      ['apple', 3],
      ['Banana', 10],
      ['cherry', null],
      ['date', 7],
    ],
  };
  const c = cut(d, { columns: ['qty', 'name'], rows: [1, 3], where: [{ column: 'qty', op: '>=', value: 7 }] });
  assert.deepEqual(c.data.columns, [{ key: 'qty', name: 'Qty', type: 'number' }, { key: 'name', name: 'Name', type: 'text' }]);
  assert.deepEqual(c.data.rows, [[10, 'Banana'], [7, 'date']]);
  assert.deepEqual(c.data.rowIndex, [1, 3]);
  assert.deepEqual(cut(d, { where: [{ column: 'name', op: 'contains', value: 'AN' }] }).data.rows, [['Banana', 10]]);
  assert.deepEqual(cut(d, { where: [{ column: 'qty', op: 'empty' }] }).data.rowIndex, [2]);
  assert.deepEqual(cut(d, { where: [{ column: 'name', op: '!=', value: 'apple' }, { column: 'qty', op: 'notEmpty' }] }).data.rowIndex, [1, 3]);
  assert.equal(cut(d, { columns: ['name'] }).data.rowIndex, undefined, '행을 자르지 않으면 rowIndex 가 없다');
  invalid(() => cut(d, { rows: [2, 9] }), /data has 4 rows/);
  invalid(() => cut(d, { rows: [3, 1] }), /rows must be/);
  invalid(() => cut(d, { where: [{ column: 'price', op: '=', value: 1 }] }), /column price/);
  invalid(() => cut(d, { where: [{ column: 'qty', op: 'like', value: 1 }] }), /op/);
  invalid(() => cut(d, { columns: ['qty', 'qty'] }), /same column twice/);
  const file: ExchangeData = { shape: 'table', fields: {}, columns: d.columns, rowsFile: 'file-9' };
  const passed = cut(file, { columns: ['name'], rows: [0, 99], where: [{ column: 'qty', op: '>', value: 1 }] });
  assert.deepEqual(passed.data.columns, [{ key: 'name', name: 'Name', type: 'text' }]);
  assert.equal(passed.data.rowsFile, 'file-9');
  assert.deepEqual(passed.instructions.select, { rows: [0, 99], where: [{ column: 'qty', op: '>', value: 1 }] });
  assert.equal(cut(file, { columns: ['name'] }).instructions.select, undefined);
});

test('그래프, 목록, 파일 자르기: 선은 양 끝이 자른 것이나 앞서 들인 것이고 적어도 한 끝이 자른 것이다', () => {
  const g: ExchangeData = {
    shape: 'graph',
    fields: {},
    nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    edges: [
      { id: 'ab', from: 'a', to: 'b' },
      { id: 'bc', from: 'b', to: 'c' },
      { id: 'ca', from: 'c', to: 'a' },
    ],
  };
  assert.deepEqual((cut(g, { nodes: ['a', 'b'] }).data.edges as Array<{ id: string }>).map((e) => e.id), ['ab']);
  assert.deepEqual((cut(g, { nodes: ['c'] }, ['a', 'b']).data.edges as Array<{ id: string }>).map((e) => e.id), ['bc', 'ca']);
  assert.equal(cut(g, { nodes: ['c'] }, ['a', 'b']).items, 3);
  invalid(() => cut(g, { nodes: [] }), /non-empty list/);
  const l: ExchangeData = { shape: 'list', fields: {}, items: [{ id: 'x' }, { id: 'y' }, { id: 'z' }] };
  assert.deepEqual((cut(l, { items: ['z', 'x'] }).data.items as Array<{ id: string }>).map((i) => i.id), ['x', 'z']);
  assert.deepEqual((cut(l, { range: [1, 2] }).data.items as Array<{ id: string }>).map((i) => i.id), ['y', 'z']);
  invalid(() => cut(l, { range: [0, 3] }), /3 items/);
  invalid(() => cut(l, { items: ['x'], range: [0, 0] }), /Give one of them/);
  const f: ExchangeData = { shape: 'file', fields: {}, files: [{ key: 'p', mediaType: 'image/png', bytes: 1, name: 'p' }, { key: 'q', mediaType: 'image/png', bytes: 1, name: 'q' }] };
  assert.deepEqual((cut(f, { files: ['q'] }).data.files as Array<{ key: string }>).map((x) => x.key), ['q']);
  invalid(() => cut(f, { files: ['r'] }), /not in the data: r/);
});
