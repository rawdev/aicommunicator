// 넘기는 데이터의 모양(shapes.ts). 뼈대 검사(AI 가 쓴 데이터의 것도), 수와 표본과 나눔, describe().data 의 검사, 지시의 검사, select 로 자르기, 그리고 지시대로 칸을 바꾸어 대상의
// 규정과 견주기(drop, map 의 이름과 규칙, 받지 않는 칸과 옆 칸, 꼭 있어야 하는 칸과 종류와 정해진 값, 표의 열, 파일의 형식과 수, place 와 options)를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExchangeData, ImportDeclaration, ImportFieldSpec, ImportInstructions } from '@aic/plugin-sdk';
import type { AicError } from '../engine/engine.ts';
import {
  checkDeclaration,
  checkInstructions,
  convertData,
  convertValue,
  countsOf,
  cutData,
  frameProblem,
  partsOf,
  receivedFields,
  sameAsTempText,
  samplesOf,
  writtenProblem,
  PART_MAX_ITEMS,
  PROBLEMS_SHOWN,
  type DataProblem,
  type WrittenFileFacts,
} from './shapes.ts';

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
    assert.equal((e as AicError).reason, 'instructions_invalid', (e as Error).message);
    assert.match((e as AicError).message, pattern);
    return;
  }
  assert.fail('no instructions_invalid');
};

/** data_not_accepted 로 거절되면 그 details 와 글. */
const refused = (run: () => unknown): { problems: DataProblem[]; count: number; accepted: unknown; message: string } => {
  try {
    run();
  } catch (e) {
    const err = e as AicError;
    assert.equal(err.code, 'INVALID_INPUT', err.message);
    assert.equal(err.reason, 'data_not_accepted', err.message);
    assert.match(err.message, /nothing was imported/);
    return { ...(err.details as { problems: DataProblem[]; count: number; accepted: unknown }), message: err.message };
  }
  return assert.fail('no data_not_accepted');
};

const NOT_TAKEN = 'the target does not take it';
const NAME: ImportFieldSpec = { type: 'text', required: true, about: 'Name' };
/** 받는 규정 하나. 넣는 방법은 append 하나다. */
const decl = (more: Partial<ImportDeclaration> & Pick<ImportDeclaration, 'shape'>): ImportDeclaration => ({ summary: 'Each item becomes a thing', place: { append: { about: 'At the end' } }, ...more });
/** 자르고(cutData) 바꾸고 견준다(convertData). 들이기의 차례와 같다. */
const convert = (d: ExchangeData, ins: ImportInstructions, dl: ImportDeclaration) => convertData(cutData(d, ins.select, new Set(), ins, dl), dl);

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

test('AI 가 쓴 데이터의 뼈대(writtenProblem): 내보낸 데이터와 같은 검사에 더해, 파일 항목은 이 작업의 작업 파일을 가리키고 그 사실로 채운다. rowIndex 와 없는 rowsFile 은 거절한다', () => {
  const files = new Map<string, WrittenFileFacts>([
    ['file-2', { mediaType: 'image/png', bytes: 120, fileName: 'chart.png', width: 40, height: 30 }],
    ['file-3', { mediaType: 'text/csv', bytes: 5000, fileName: 'rows.csv', width: null, height: null }],
  ]);
  assert.equal(writtenProblem({ shape: 'list', fields: { name: 'Name' }, items: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }, files), null);
  // 항목 id 가 없거나 겹치면 내보낸 데이터의 검사와 같은 까닭이다
  assert.match(writtenProblem({ shape: 'list', fields: {}, items: [{ id: 'a' }, { id: 'a' }] }, files)!, /^id a appears twice$/);
  assert.match(writtenProblem({ shape: 'list', fields: {}, items: [{ name: 'no id' }] }, files)!, /must have an id/);
  assert.match(writtenProblem({ shape: 'graph', fields: {}, nodes: [{ id: 'n' }], edges: [{ id: 'n', from: 'n', to: 'n' }] }, files)!, /id n appears twice/);
  assert.match(writtenProblem([1, 2], files)!, /must be a JSON object/);
  assert.match(writtenProblem({ shape: 'csv', fields: {} }, files)!, /shape must be one of/);
  // 파일 항목: 형식, 바이트, 크기는 작업 파일의 것으로 바꾸고(AI 가 적은 값은 믿지 않는다) 이름이 없으면 파일의 이름이다
  const file = { shape: 'file', fields: {}, files: [{ key: 'chart', file: 'file-2', mediaType: 'text/plain', bytes: 1, width: 9999 }, { key: 'named', file: 'file-2', name: 'Mine.png' }] };
  assert.equal(writtenProblem(file, files), null);
  assert.deepEqual(file.files, [
    { key: 'chart', file: 'file-2', mediaType: 'image/png', bytes: 120, name: 'chart.png', width: 40, height: 30 },
    { key: 'named', file: 'file-2', name: 'Mine.png', mediaType: 'image/png', bytes: 120, width: 40, height: 30 },
  ]);
  const csv = { shape: 'file', fields: {}, files: [{ key: 'rows', file: 'file-3', width: 10, height: 10 }] };
  assert.equal(writtenProblem(csv, files), null);
  assert.deepEqual(csv.files[0], { key: 'rows', file: 'file-3', mediaType: 'text/csv', bytes: 5000, name: 'rows.csv' }, '그림이 아닌 파일에는 크기를 두지 않는다');
  // 작업 파일을 가리키지 않거나 이 작업에 없는 작업 파일을 가리키면 그 까닭이다
  assert.match(writtenProblem({ shape: 'file', fields: {}, files: [{ key: 'p', mediaType: 'image/png', bytes: 3, name: 'p.png' }] }, files)!, /^file p has no work file id \(file\)\. A file item points to a work file of this work by its id, because data you write carries no bytes; add the file with add_file first$/);
  assert.match(writtenProblem({ shape: 'file', fields: {}, files: [{ key: 'p', file: 'file-9' }, { key: 'q', file: 'file-8' }] }, files)!, /^file-9, file-8 are not work files of this work\. Add the file with add_file first/);
  assert.match(writtenProblem({ shape: 'file', fields: {}, files: [{ key: 'p', file: 'file-2' }, { key: 'p', file: 'file-3' }] }, files)!, /file key p appears twice/);
  // 표: rowIndex 는 코어만 만들고, 큰 표의 rowsFile 은 이 작업의 작업 파일이어야 한다
  const columns = [{ key: 'a', name: 'A', type: 'text' }];
  assert.equal(writtenProblem({ shape: 'table', fields: {}, columns, rows: [['x']] }, files), null);
  assert.match(writtenProblem({ shape: 'table', fields: {}, columns, rows: [['x']], rowIndex: [3] }, files)!, /rowIndex is made by the core/);
  assert.equal(writtenProblem({ shape: 'table', fields: {}, columns, rowsFile: 'file-3' }, files), null);
  assert.match(writtenProblem({ shape: 'table', fields: {}, columns, rowsFile: 'file-7' }, files)!, /^file-7 is not a work file of this work/);
  assert.match(writtenProblem({ shape: 'table', fields: {}, columns, rows: [['x', 'y']] }, files)!, /row 0 has 2 cells/);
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
  const tree = {
    shape: 'tree',
    summary: 's',
    fields: { name: NAME, color: { type: 'text', values: ['red', 'blue'], about: 'Color' } },
    extras: { links: 'Lines' },
    place: { append: { about: 'a' }, under: { about: 'u', at: 'required' } },
    options: { keep: { type: 'boolean', about: 'k' } },
    example: { place: { mode: 'under', at: 'n1' } },
  };
  const graph = { shape: 'graph', summary: 's', fields: {}, edgeFields: {}, place: { append: { about: 'a', at: 'optional' } } };
  const open = { shape: 'table', summary: 's', columns: 'open', place: { append: { about: 'a' } } };
  const numbers = { shape: 'list', summary: 's', fields: { qty: { type: 'number', values: [1, 2], about: 'q' } }, place: { append: { about: 'a' } } };
  const file = { shape: 'file', summary: 's', files: { mediaTypes: ['image/png'], max: 1 }, place: { append: { about: 'a' } } };
  const exports = { shape: 'tree', summary: 's', fields: { a: 'b' } };
  const ok = { exports, imports: [tree, graph, open, numbers, file] };
  assert.deepEqual(checkDeclaration(ok), { declared: ok, problems: [] });
  // 표의 열에는 뼈대가 없어 id 도 열 이름이 된다
  assert.deepEqual(checkDeclaration({ imports: [{ shape: 'table', summary: 's', fields: { id: NAME }, place: { append: { about: 'a' } } }] }).problems, []);
  assert.deepEqual(checkDeclaration(undefined), { declared: {}, problems: [] });
  const bad = checkDeclaration({ exports: { shape: 'tree' }, imports: [{ shape: 'list', summary: 's', instructions: { where: 'x' } }, tree, tree] });
  assert.deepEqual(bad.declared.imports, [tree]);
  assert.equal(bad.problems.length, 3);
  assert.match(bad.problems[1], /^data\.imports item 0 \(list\): it has unknown keys \(instructions\)/);
  assert.match(bad.problems[2], /declares shape tree twice, so item 2 was left out/);

  /** 규정 하나가 빠진 까닭. */
  const why = (im: Record<string, unknown>) => {
    const r = checkDeclaration({ imports: [im] });
    assert.equal(r.declared.imports, undefined, JSON.stringify(im));
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /so it was left out$/);
    return r.problems[0];
  };
  const base = { summary: 's', place: { append: { about: 'a' } } };
  // 모양마다 칸이 붙는 곳
  assert.match(why({ ...base, shape: 'tree' }), /tree needs fields/);
  assert.match(why({ ...base, shape: 'list' }), /list needs fields/);
  assert.match(why({ ...base, shape: 'graph', fields: {} }), /graph needs edgeFields/);
  assert.match(why({ ...base, shape: 'table' }), /table needs either fields or columns: "open"/);
  assert.match(why({ ...base, shape: 'table', fields: {}, columns: 'open' }), /table needs either fields or columns/);
  assert.match(why({ ...base, shape: 'table', columns: 'any' }), /columns must be "open"/);
  assert.match(why({ ...base, shape: 'file' }), /file needs files/);
  assert.match(why({ ...base, shape: 'file', files: { mediaTypes: [] } }), /files\.mediaTypes must be a non-empty list/);
  assert.match(why({ ...base, shape: 'file', files: { mediaTypes: ['image/png', ''] } }), /files\.mediaTypes must be a non-empty list/);
  assert.match(why({ ...base, shape: 'file', files: { mediaTypes: ['image/png'], max: 0 } }), /files\.max must be a whole number of 1 or more/);
  assert.match(why({ ...base, shape: 'file', files: { mediaTypes: ['image/png'], count: 1 } }), /files has unknown keys \(count\)/);
  assert.match(why({ ...base, shape: 'file', files: { mediaTypes: ['image/png'] }, fields: {} }), /file takes files, not fields/);
  assert.match(why({ ...base, shape: 'tree', fields: {}, edgeFields: {} }), /edgeFields is only for graph/);
  assert.match(why({ ...base, shape: 'list', fields: {}, columns: 'open' }), /columns is only for table/);
  assert.match(why({ ...base, shape: 'graph', fields: {}, edgeFields: {}, files: { mediaTypes: ['image/png'] } }), /files is only for file/);
  // 뼈대 칸은 밝히지 못한다
  assert.match(why({ ...base, shape: 'tree', fields: { id: NAME } }), /fields cannot declare id, which is part of the frame/);
  assert.match(why({ ...base, shape: 'graph', fields: {}, edgeFields: { from: NAME } }), /edgeFields cannot declare from/);
  // 칸 규정
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'text', about: '' } } }), /fields\.a needs about/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'date', about: 'x' } } }), /type of fields\.a must be one of text, number, boolean, id, ids, texts, json/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'text', requried: true, about: 'x' } } }), /fields\.a has unknown keys \(requried\)/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'text', required: 'yes', about: 'x' } } }), /required of fields\.a must be true or false/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'ids', values: ['n1'], about: 'x' } } }), /values of fields\.a is only for text, number and boolean, not ids/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'number', values: [1, '2'], about: 'x' } } }), /values of fields\.a must all be a number, and "2" is not/);
  assert.match(why({ ...base, shape: 'list', fields: { a: { type: 'text', values: [], about: 'x' } } }), /values of fields\.a must be a non-empty list/);
  assert.match(why({ ...base, shape: 'list', fields: { a: 'text' } }), /fields\.a must be an object with type and about/);
  // 옆 칸, 넣는 방법, 선택, 그 밖
  assert.match(why({ ...base, shape: 'tree', fields: {}, extras: { roots: 'x' } }), /extras cannot name roots/);
  assert.match(why({ ...base, shape: 'tree', fields: {}, extras: { links: '' } }), /extras must be an object of key names and their meaning/);
  assert.match(why({ ...base, shape: 'list', fields: {}, place: {} }), /place must name at least one mode/);
  assert.match(why({ ...base, shape: 'list', fields: {}, place: { under: { about: 'u', at: 'maybe' } } }), /at of place\.under must be "required" or "optional"/);
  assert.match(why({ ...base, shape: 'list', fields: {}, place: { under: { at: 'required' } } }), /place\.under needs about/);
  assert.match(why({ ...base, shape: 'list', fields: {}, place: { under: { about: 'u', target: 'x' } } }), /place\.under has unknown keys \(target\)/);
  assert.match(why({ ...base, shape: 'list', fields: {}, options: { keep: { type: 'boolean', required: true, about: 'k' } } }), /options\.keep cannot have required/);
  assert.match(why({ ...base, shape: 'list', fields: {}, example: 'append' }), /example must be an object/);
  assert.match(why({ ...base, shape: 'list', fields: {}, summary: '' }), /summary must be non-empty text/);
  assert.match(why({ ...base, shape: 'blob', fields: {} }), /^data\.imports item 0: shape must be one of/);
});

test('지시의 검사: 다섯 말만 받고 모양을 본다. map 의 값은 대상 칸의 이름이거나 { to, values, else, as } 다', () => {
  assert.deepEqual(checkInstructions(undefined), {});
  assert.deepEqual(checkInstructions({ select: {}, map: { a: 'b' }, drop: ['c'], place: { mode: 'under', at: 'n1' }, options: { x: 1 } }).place, { mode: 'under', at: 'n1' });
  const rule = { to: 'kind', values: { rect: 'process', 1: 2, yes: true }, else: 'other', as: 'text' };
  assert.deepEqual(checkInstructions({ map: { shape: rule } }).map, { shape: rule });
  invalid(() => checkInstructions({ pick: 1 }), /unknown words: pick/);
  invalid(() => checkInstructions([]), /JSON object/);
  invalid(() => checkInstructions({ place: { mode: 3 } }), /place must be/);
  invalid(() => checkInstructions({ place: { mode: 'under', at: '' } }), /place\.at must be a record id/);
  invalid(() => checkInstructions({ place: { mode: 'under', at: 'n1', after: 'n2' } }), /place has unknown keys \(after\)/);
  invalid(() => checkInstructions({ drop: [''] }), /drop must be a list of field names/);
  invalid(() => checkInstructions({ map: { a: '' } }), /map\.a must name a target field/);
  invalid(() => checkInstructions({ map: { a: 3 } }), /map\.a must be a target field name or/);
  invalid(() => checkInstructions({ map: { a: { values: { x: 'y' } } } }), /map\.a\.to must name a target field/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', else: 'x' } } }), /map\.a\.else .* needs values/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', as: 'date' } } }), /map\.a\.as must be one of text, number, boolean/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', values: { x: ['y'] } } } }), /map\.a\.values must be an object from data values to target values/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', values: { x: 'y' }, else: null } } }), /map\.a\.else must be text/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', type: 'text' } } }), /map\.a has unknown keys \(type\)/);
  // 대상의 규정을 주면 거절에 싣는다
  const dl = decl({ shape: 'list', fields: { name: NAME } });
  try {
    checkInstructions({ pick: 1 }, dl);
    assert.fail('no instructions_invalid');
  } catch (e) {
    const err = e as AicError;
    assert.deepEqual(err.details, { words: ['select', 'map', 'drop', 'place', 'options'], accepted: dl });
    assert.match(err.message, /The target screen takes list data with fields name \(text, required\); place append; options none$/);
  }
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

test('칸 바꾸기: drop 의 칸을 빼고 그 칸을 가진 항목의 수를 적고, map 대로 이름을 바꾼다(맞바꾸기도 된다). 받은 데이터는 고치지 않는다', () => {
  const d: ExchangeData = {
    shape: 'list',
    fields: { name: 'Name', color: 'Color', size: 'Size' },
    items: [
      { id: 'a', name: 'A', color: 'red', size: 1 },
      { id: 'b', name: 'B', size: 2 },
    ],
  };
  const dl = decl({ shape: 'list', fields: { title: NAME, shade: { type: 'text', about: 'Shade' }, size: { type: 'number', about: 'Size' } } });
  const r = convert(d, { map: { name: 'title', color: 'shade' } }, dl);
  assert.deepEqual(r.data.items, [{ id: 'a', title: 'A', shade: 'red', size: 1 }, { id: 'b', title: 'B', size: 2 }]);
  assert.deepEqual(r.data.fields, { title: 'Name', shade: 'Color', size: 'Size' }, 'fields 도 받는 이름으로 바뀐다');
  assert.deepEqual([r.dropped, r.instructions, r.items], [[], {}, 2]);
  assert.deepEqual(receivedFields(r.data), { fields: ['title', 'shade', 'size'] });
  assert.deepEqual((d.items as Array<Record<string, unknown>>)[0], { id: 'a', name: 'A', color: 'red', size: 1 }, '받은 데이터는 그대로다');
  const dropped = convert(d, { map: { name: 'title' }, drop: ['color', 'size'] }, dl);
  assert.deepEqual(dropped.data.items, [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]);
  assert.deepEqual(dropped.dropped, [{ what: 'field color', count: 1 }, { what: 'field size', count: 2 }]);
  // 두 칸의 이름을 맞바꾼다
  const both = decl({ shape: 'list', fields: { name: { type: 'text', about: 'n' }, color: { type: 'text', about: 'c' }, size: { type: 'number', about: 's' } } });
  assert.deepEqual(convert(d, { map: { name: 'color', color: 'name' } }, both).data.items, [{ id: 'a', color: 'A', name: 'red', size: 1 }, { id: 'b', color: 'B', size: 2 }]);
  // 틀린 지시
  invalid(() => convert(d, { drop: ['weight'] }, dl), /drop names weight, which is not a field of the data. Its fields are name, color, size/);
  invalid(() => convert(d, { drop: ['id'] }, dl), /drop names id, which is part of the frame of list data/);
  invalid(() => convert(d, { map: { weight: 'title' } }, dl), /map names weight, which is not a field of the data/);
  invalid(() => convert(d, { map: { id: 'title' } }, dl), /map names id, which is part of the frame/);
  invalid(() => convert(d, { map: { name: 'title' }, drop: ['name'] }, dl), /name is in both drop and map/);
  invalid(() => convert(d, { map: { name: 'title', color: 'title' } }, dl), /map\.name and map\.color both go to title/);
  invalid(() => convert(d, { map: { name: 'size' } }, dl), /map\.name goes to size, but the data already has a field size that stays as it is/);
  invalid(() => convert(d, { map: { name: 'children' } }, dl), /map\.name goes to children, which is part of the frame/);
  // 데이터의 fields 에 없어도 항목에 있는 칸은 데이터의 칸이다
  assert.deepEqual(convert({ ...d, fields: {} }, { map: { name: 'title' }, drop: ['color', 'size'] }, dl).data.items, [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]);
});

test('map 의 규칙: as 는 text, number, boolean 으로 바꾸고, values 는 값을, else 는 values 에 없는 값을 바꾼다. 빈 값은 as 와 else 로 바꾸지 않는다', () => {
  const by = (rule: Parameters<typeof convertValue>[1], ...values: unknown[]) => values.map((v) => convertValue(v, rule));
  assert.deepEqual(by({ to: 't', as: 'text' }, 3, true, 'x', '').map((r) => r.value), ['3', 'true', 'x', '']);
  assert.match(convertValue({ a: 1 }, { to: 't', as: 'text' }).problem!, /^\{"a":1\} cannot be read as text$/);
  assert.match(convertValue([1], { to: 't', as: 'text' }).problem!, /cannot be read as text/);
  assert.deepEqual(by({ to: 'n', as: 'number' }, ' 4.5 ', 7, '1e3', '-2').map((r) => r.value), [4.5, 7, 1000, -2]);
  assert.equal(convertValue('abc', { to: 'n', as: 'number' }).problem, '"abc" cannot be read as a number');
  assert.equal(convertValue('abc', { to: 'n', as: 'number' }).value, 'abc', '바꾸지 못한 값은 그대로다');
  for (const v of [true, '  ', [3], '3 apples']) assert.match(convertValue(v, { to: 'n', as: 'number' }).problem!, /cannot be read as a number/, JSON.stringify(v));
  assert.deepEqual(by({ to: 'b', as: 'boolean' }, 'TRUE', ' false ', 1, 0, false).map((r) => r.value), [true, false, true, false, false]);
  for (const v of ['yes', 2, 'tru', {}]) assert.match(convertValue(v, { to: 'b', as: 'boolean' }).problem!, /cannot be read as true or false/, JSON.stringify(v));
  // 빈 값은 바꾸지 않는다. values 에 '' 를 적으면 빈 글은 바꾼다
  assert.deepEqual(by({ to: 'n', as: 'number' }, '', null).map((r) => [r.value, r.problem]), [['', undefined], [null, undefined]]);
  const kinds = { to: 'kind', values: { rect: 'process', diamond: 'decision', '': 'none' }, else: 'other' };
  assert.deepEqual(by(kinds, 'rect', 'circle', '', null).map((r) => r.value), ['process', 'other', 'none', null]);
  assert.equal(convertValue('', { to: 'x', values: { a: 'b' }, else: 'z' }).value, '', '빈 글은 else 가 되지 않는다');
  assert.equal(convertValue('circle', { to: 'x', values: { rect: 'p' } }).value, 'circle', 'else 가 없으면 그대로다');
  // as 를 먼저 하고 values 를 본다. values 의 열쇠는 값을 글로 적은 것이다
  assert.equal(convertValue(' 1 ', { to: 'x', as: 'number', values: { 1: 'one' } }).value, 'one');
  assert.equal(convertValue(true, { to: 'x', values: { true: 'yes' } }).value, 'yes');
  assert.equal(convertValue(2, { to: 'x', values: { 2: false } }).value, false);
});

test('map 의 as lines 와 text: lines 는 글을 \\r\\n 과 \\n 에서 나눠 글의 목록으로 하고 끝의 빈 줄 하나만 뺀다. text 는 글의 목록을 \\n 으로 잇는다. 바꾼 뒤 대상의 규정과 견준다', () => {
  const lines = (v: unknown) => convertValue(v, { to: 'l', as: 'lines' });
  assert.deepEqual(lines('one\ntwo\r\nthree').value, ['one', 'two', 'three']);
  assert.deepEqual(lines('one\n').value, ['one'], '끝의 줄바꿈이 만드는 빈 줄은 뺀다');
  assert.deepEqual(lines('one\n\n').value, ['one', ''], '빼는 것은 마지막 빈 줄 하나뿐이다');
  assert.deepEqual(lines('one\n\nthree').value, ['one', '', 'three'], '가운데의 빈 줄은 빈 글로 둔다');
  assert.deepEqual(lines('\r\n').value, ['']);
  assert.deepEqual(lines('single').value, ['single']);
  assert.deepEqual(lines(['a', '', 'b']).value, ['a', '', 'b'], '이미 글의 목록이면 그대로다');
  assert.deepEqual(lines([]).value, []);
  assert.deepEqual([lines(3).value, lines(false).value], [['3'], ['false']]);
  for (const v of [{ a: 1 }, ['a', 1], Number.NaN]) assert.match(lines(v).problem!, /cannot be read as lines of text$/, String(v));
  // 빈 값은 다른 as 처럼 바꾸지 않는다. 그래서 꼭 있어야 하지 않는 칸이면 빠지고, 꼭 있어야 하는 칸이면 없는 것으로 거절된다
  assert.deepEqual([lines('').value, lines(null).value], ['', null]);
  const text = (v: unknown) => convertValue(v, { to: 't', as: 'text' });
  assert.equal(text(['one', '', 'three']).value, 'one\n\nthree');
  assert.equal(text([]).value, '');
  assert.equal(text(lines('a\r\nb\n').value).value, 'a\nb', '나눈 것을 다시 이으면 줄바꿈은 \\n 이고 끝의 줄바꿈은 없다');
  assert.match(text(['a', 2]).problem!, /cannot be read as text$/);

  // 지시의 검사: lines 를 받고, 값 하나를 바꾸는 values 와 함께는 받지 않는다
  assert.deepEqual(checkInstructions({ map: { a: { to: 'b', as: 'lines' } } }).map, { a: { to: 'b', as: 'lines' } });
  invalid(() => checkInstructions({ map: { a: { to: 'b', as: 'lines', values: { x: 'y' } } } }), /map\.a\.values changes one value into another, so it cannot be used with as lines/);
  invalid(() => checkInstructions({ map: { a: { to: 'b', as: 'line' } } }), /map\.a\.as must be one of text, number, boolean, lines\. Nothing was imported/);

  // 들이기의 차례: 바꾼 값을 대상의 규정과 견준다. 글의 목록을 받는 칸에 나눈 줄이 가고, 글을 받는 칸에 이은 글이 간다
  const dl = decl({ shape: 'list', fields: { title: NAME, lines: { type: 'texts', about: 'Lines' }, decided: { type: 'text', about: 'Decided' } } });
  const d: ExchangeData = {
    shape: 'list',
    fields: {},
    items: [
      { id: 'i1', name: 'One', text: 'a\r\nb\n', said: ['x', '', 'y'] },
      { id: 'i2', name: 'Two', text: '', said: [] },
    ],
  };
  const out = convert(d, { map: { name: 'title', text: { to: 'lines', as: 'lines' }, said: { to: 'decided', as: 'text' } } }, dl);
  assert.deepEqual(out.data.items, [
    { id: 'i1', title: 'One', lines: ['a', 'b'], decided: 'x\n\ny' },
    { id: 'i2', title: 'Two' },
  ]);
  // as 없이 글을 글의 목록 칸에 넣으면 지금처럼 거절된다. lines 로 바꾼 값이 글을 받는 칸에 가도 거절된다
  const plain = refused(() => convert(d, { map: { name: 'title', text: 'lines' } }, dl));
  assert.deepEqual(plain.problems, [{ item: 'i1', field: 'lines', value: 'a\r\nb\n', problem: '"a\\r\\nb\\n" is not a list of texts' }]);
  const wrong = refused(() => convert(d, { map: { name: 'title', text: { to: 'decided', as: 'lines' } } }, dl));
  assert.deepEqual(wrong.problems, [{ item: 'i1', field: 'decided', value: ['a', 'b'], problem: '["a","b"] is not text' }]);
});

test('견주기:꼭 있어야 하는 칸, 종류, 정해진 값을 모든 항목에서 보고 맞지 않는 것을 모두 모아 data_not_accepted 로 던진다. as 가 바꾸지 못한 값도 그렇다. 꼭 있어야 하지 않는 빈 칸은 뺀다', () => {
  const dl = decl({
    shape: 'list',
    fields: {
      name: NAME,
      kind: { type: 'text', values: ['a', 'b'], about: 'k' },
      qty: { type: 'number', about: 'q' },
      tags: { type: 'texts', about: 't' },
      ref: { type: 'id', about: 'r' },
      refs: { type: 'ids', about: 'r' },
      ok: { type: 'boolean', about: 'o' },
      extra: { type: 'json', about: 'j' },
    },
  });
  const d: ExchangeData = {
    shape: 'list',
    fields: {},
    items: [
      { id: 'i1', name: 'One', kind: 'a', qty: 2, tags: ['x'], ref: 'n1', refs: ['n1'], ok: true, extra: { any: [1] } },
      { id: 'i2', name: '', kind: 'c', qty: '3', tags: [1], ref: '', refs: ['n1', ''], ok: 'yes', extra: null },
      { id: 'i3', name: 'Three', kind: null, qty: 'x' },
      { id: 'i4', qty: 1 },
    ],
  };
  const r = refused(() => convert(d, { map: { qty: { to: 'qty', as: 'number' } } }, dl));
  assert.deepEqual(r.problems, [
    { item: 'i2', field: 'name', problem: 'required but missing' },
    { item: 'i2', field: 'kind', value: 'c', problem: '"c" is not one of the allowed values ("a", "b")' },
    { item: 'i2', field: 'tags', value: [1], problem: '[1] is not a list of texts' },
    { item: 'i2', field: 'refs', value: ['n1', ''], problem: '["n1",""] is not a list of ids (non-empty text)' },
    { item: 'i2', field: 'ok', value: 'yes', problem: '"yes" is not true or false' },
    { item: 'i3', field: 'qty', value: 'x', problem: '"x" cannot be read as a number' },
    { item: 'i4', field: 'name', problem: 'required but missing' },
  ]);
  assert.equal(r.count, 7);
  assert.deepEqual(r.accepted, dl);
  assert.match(r.message, /^The target screen: the data does not fit what it takes, so nothing was imported\. 7 problems: i2 name: required but missing; i2 kind: "c" is not one of the allowed values \("a", "b"\); i2 tags: \[1\] is not a list of texts, and 4 more\. Fix map/);
  // 꼭 있어야 하지 않는 빈 칸(null, '')은 빼고 넘긴다. 빈 목록은 빈 값이 아니다
  const fine = convert({ shape: 'list', fields: {}, items: [{ id: 'i1', name: 'One', kind: null, qty: '', tags: [], extra: 0 }] }, {}, dl);
  assert.deepEqual(fine.data.items, [{ id: 'i1', name: 'One', tags: [], extra: 0 }]);
  // 받지 않아 빠지는 칸이면 as 가 바꾸지 못해도 거절하지 않는다
  const skipped = convert({ shape: 'list', fields: {}, items: [{ id: 'i1', name: 'One', weight: 'heavy' }] }, { map: { weight: { to: 'mass', as: 'number' } } }, dl);
  assert.deepEqual(skipped.dropped, [{ what: 'field mass', count: 1, note: NOT_TAKEN }]);
});

test('대상이 받지 않는 칸과 옆 칸: 코어가 빼고 dropped 에 칸 이름과 그 칸을 가진 항목의 수를 적는다. drop 은 옆 칸도 빼고, map 은 옆 칸을 받지 않는다', () => {
  const d: ExchangeData = {
    shape: 'tree',
    fields: { name: 'Name', color: 'Color', stickers: 'Memo ids', links: 'Lines', side: 'Side' },
    roots: [{ id: 'c', name: 'Center', children: [{ id: 'a', name: 'A', color: 'red', stickers: ['memo1'], children: [{ id: 'a1', name: 'A1', color: 'blue' }] }] }],
    links: [{ from: 'a', to: 'a1', label: 'x' }],
    direction: 'down',
  };
  const dl = decl({ shape: 'tree', fields: { title: NAME }, extras: { links: 'Lines between branches' } });
  const r = convert(d, { map: { name: 'title' } }, dl);
  assert.deepEqual(r.dropped, [
    { what: 'field color', count: 2, note: NOT_TAKEN },
    { what: 'field stickers', count: 1, note: NOT_TAKEN },
    { what: 'direction', note: NOT_TAKEN },
  ]);
  assert.deepEqual(r.data.roots, [{ id: 'c', title: 'Center', children: [{ id: 'a', title: 'A', children: [{ id: 'a1', title: 'A1' }] }] }]);
  assert.deepEqual([r.data.links, r.data.direction, r.data.fields], [[{ from: 'a', to: 'a1', label: 'x' }], undefined, { title: 'Name', links: 'Lines' }]);
  assert.deepEqual(receivedFields(r.data), { fields: ['title'], extras: ['links'] });
  assert.deepEqual((d.roots as Array<{ children: Array<Record<string, unknown>> }>)[0].children[0].color, 'red', '받은 데이터는 그대로다');
  // drop 은 옆 칸도 뺀다. 옆 칸의 이름을 map 에 주면 거절한다
  const noLinks = convert(d, { map: { name: 'title' }, drop: ['links', 'color'] }, dl);
  assert.deepEqual(noLinks.dropped.slice(0, 2), [{ what: 'links', count: 1 }, { what: 'field color', count: 2 }]);
  // 받지 않는 옆 칸이 목록이면 그 수를 적고, 빈 목록이면 적지 않는다
  const noExtras = decl({ shape: 'tree', fields: { title: NAME } });
  assert.deepEqual(convert(d, { map: { name: 'title' }, drop: ['color', 'stickers', 'side'] }, noExtras).dropped.filter((x) => x.what === 'links'), [{ what: 'links', count: 1, note: NOT_TAKEN }]);
  assert.deepEqual(convert({ ...d, links: [] }, { map: { name: 'title' }, drop: ['color', 'stickers', 'side'] }, noExtras).dropped.filter((x) => x.what === 'links'), []);
  assert.equal(noLinks.data.links, undefined);
  invalid(() => convert(d, { map: { name: 'title', links: 'deps' } }, dl), /map names links, which is beside the items, not a field of them/);
});

test('그래프: 하나의 map 이 노드와 선에 함께 쓰이고 선은 edgeFields 와 견준다. values 에 없는 값은 else 로 고친다', () => {
  const g: ExchangeData = {
    shape: 'graph',
    fields: { text: 'Text', shape: 'Shape', name: 'Edge name', style: 'Edge style' },
    nodes: [
      { id: 'a', text: 'Start', shape: 'rect' },
      { id: 'b', text: 'Ask', shape: 'diamond' },
      { id: 'c', text: 'End', shape: 'circle' },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', name: 'go', style: 'dotted', weight: 2 },
      { id: 'bc', from: 'b', to: 'c', name: 'yes', style: 'wavy' },
    ],
  };
  const dl = decl({
    shape: 'graph',
    fields: { label: NAME, kind: { type: 'text', required: true, values: ['process', 'decision', 'end'], about: 'Box kind' } },
    edgeFields: { title: { type: 'text', about: 'Edge text' }, line: { type: 'text', values: ['dotted', 'thick'], about: 'Line style' } },
  });
  const kinds = { rect: 'process', diamond: 'decision' };
  const first = refused(() => convert(g, { map: { text: 'label', name: 'title', shape: { to: 'kind', values: kinds }, style: 'line' } }, dl));
  assert.deepEqual(
    first.problems.map((p) => [p.item, p.field, p.value]),
    [
      ['c', 'kind', 'circle'],
      ['bc', 'line', 'wavy'],
    ],
  );
  const r = convert(g, { map: { text: 'label', name: 'title', shape: { to: 'kind', values: kinds, else: 'end' }, style: { to: 'line', values: { dotted: 'dotted' }, else: 'thick' } } }, dl);
  assert.deepEqual(r.data.nodes, [
    { id: 'a', label: 'Start', kind: 'process' },
    { id: 'b', label: 'Ask', kind: 'decision' },
    { id: 'c', label: 'End', kind: 'end' },
  ]);
  assert.deepEqual(r.data.edges, [
    { id: 'ab', from: 'a', to: 'b', title: 'go', line: 'dotted' },
    { id: 'bc', from: 'b', to: 'c', title: 'yes', line: 'thick' },
  ]);
  assert.deepEqual(r.dropped, [{ what: 'edge field weight', count: 1, note: NOT_TAKEN }]);
  assert.deepEqual(receivedFields(r.data), { fields: ['label', 'kind'], edgeFields: ['title', 'line'] });
  // 노드의 칸과 선의 칸이 같은 대상 칸으로 가는 것도 한 map 이라 겹친다
  invalid(() => convert(g, { map: { text: 'label', name: 'label' } }, dl), /map\.text and map\.name both go to label/);
  invalid(() => convert(g, { map: { text: 'from' } }, dl), /goes to from, which is part of the frame of graph data/);
});

test('표: 열이 정해진 표는 밝히지 않은 열을 빼고 칸마다 견주며 행은 원래 행 번호로 알린다. columns: "open" 은 바꾸고 빼기만 한다. 큰 표(rowsFile)는 값을 바꾸는 map 을 받지 않는다', () => {
  const d: ExchangeData = {
    shape: 'table',
    fields: { name: 'Name', qty: 'Quantity', note: 'Note' },
    columns: [
      { key: 'name', name: 'Name', type: 'text' },
      { key: 'qty', name: 'Qty', type: 'text' },
      { key: 'note', name: 'Note', type: 'text' },
    ],
    rows: [
      ['apple', '3', 'x'],
      ['pear', '', null],
      ['plum', 'many', 'y'],
    ],
  };
  const fixed = decl({ shape: 'table', fields: { title: NAME, amount: { type: 'number', about: 'Amount' } } });
  const toNumber = { name: 'title', qty: { to: 'amount', as: 'number' as const } };
  const bad = refused(() => convert(d, { select: { rows: [1, 2] }, map: toNumber }, fixed));
  assert.deepEqual(bad.problems, [{ item: 'row 2', field: 'amount', value: 'many', problem: '"many" cannot be read as a number' }]);
  const ok = convert(d, { select: { rows: [0, 1] }, map: toNumber }, fixed);
  assert.deepEqual((ok.data.columns as Array<{ key: string; name: string }>).map((c) => [c.key, c.name]), [['title', 'Name'], ['amount', 'Qty']]);
  assert.deepEqual(ok.data.rows, [['apple', 3], ['pear', '']], '꼭 있어야 하지 않는 빈 칸은 그대로 된다');
  assert.deepEqual(ok.data.rowIndex, [0, 1]);
  assert.deepEqual(ok.dropped, [{ what: 'field note', count: 1, note: NOT_TAKEN }]);
  assert.deepEqual(ok.data.fields, { title: 'Name', amount: 'Quantity' });
  assert.deepEqual(receivedFields(ok.data), { fields: ['title', 'amount'] });
  assert.deepEqual(d.rows, [['apple', '3', 'x'], ['pear', '', null], ['plum', 'many', 'y']], '받은 데이터는 그대로다');
  // 꼭 있어야 하는 열이 없거나 그 칸이 비었다. 종류가 틀린 칸
  assert.deepEqual(refused(() => convert(d, { drop: ['name'] }, fixed)).problems, [{ item: 'columns', field: 'title', problem: 'this required column is missing' }]);
  const strict = decl({ shape: 'table', fields: { name: NAME, qty: { type: 'text', required: true, about: 'q' }, note: { type: 'number', about: 'n' } } });
  assert.deepEqual(refused(() => convert(d, {}, strict)).problems, [
    { item: 'row 0', field: 'note', value: 'x', problem: '"x" is not a number' },
    { item: 'row 1', field: 'qty', problem: 'required but empty' },
    { item: 'row 2', field: 'note', value: 'y', problem: '"y" is not a number' },
  ]);
  // 열이 정해지지 않은 표: 모든 열이 가고 견주지 않는다. as 가 바꾸지 못한 값은 거절한다
  const open = decl({ shape: 'table', columns: 'open' });
  const o = convert(d, { map: { name: 'title' }, drop: ['note'] }, open);
  assert.deepEqual([(o.data.columns as Array<{ key: string }>).map((c) => c.key), o.data.rows, o.dropped], [['title', 'qty'], [['apple', '3'], ['pear', ''], ['plum', 'many']], [{ what: 'field note', count: 2 }]]);
  assert.deepEqual(o.data.fields, { title: 'Name', qty: 'Quantity' });
  assert.deepEqual(refused(() => convert(d, { map: { qty: { to: 'qty', as: 'number' } } }, open)).problems.map((p) => p.item), ['row 2']);
  // 큰 표: 이름 바꾸기와 빼기만 된다
  const big: ExchangeData = { shape: 'table', fields: {}, columns: d.columns, rowsFile: 'file-9' };
  invalid(() => convert(big, { map: toNumber }, fixed), /map\.qty changes values, but the rows of this table are in work file file-9/);
  invalid(() => convert(big, { map: { qty: { to: 'amount', values: { 3: 'three' } } } }, open), /changes values/);
  const renamed = convert(big, { map: { name: 'title', qty: 'amount' }, select: { rows: [0, 9] } }, fixed);
  assert.deepEqual((renamed.data.columns as Array<{ key: string }>).map((c) => c.key), ['title', 'amount']);
  assert.deepEqual([renamed.data.rowsFile, renamed.dropped, renamed.instructions], ['file-9', [{ what: 'field note', note: NOT_TAKEN }], { select: { rows: [0, 9] } }]);
  assert.deepEqual(refused(() => convert(big, { map: { qty: 'amount' } }, fixed)).problems, [{ item: 'columns', field: 'title', problem: 'this required column is missing' }]);
});

test('파일: 받는 형식(charset 같은 뒤 칸은 보지 않는다)과 한 번에 받는 수를 견준다. 파일 항목의 뼈대 밖 칸은 뺀다', () => {
  const f: ExchangeData = {
    shape: 'file',
    fields: { name: 'File name' },
    files: [
      { key: 'p', mediaType: 'image/png', bytes: 1, name: 'p.png', caption: 'x' },
      { key: 'g', mediaType: 'image/gif', bytes: 1, name: 'g.gif' },
      { key: 's', mediaType: 'image/svg+xml; charset=utf-8', bytes: 1, name: 's.svg' },
    ],
  };
  const texture = decl({ shape: 'file', files: { mediaTypes: ['image/png', 'image/jpeg', 'image/SVG+xml'], max: 2 } });
  const bad = refused(() => convert(f, {}, texture));
  assert.deepEqual(bad.problems, [
    { item: 'g', field: 'mediaType', value: 'image/gif', problem: 'image/gif is not a media type the target takes (image/png, image/jpeg, image/SVG+xml)' },
    { item: 'files', problem: '3 files, but the target takes at most 2 at once. Pick fewer with select.files' },
  ]);
  const ok = convert(f, { select: { files: ['p', 's'] } }, texture);
  assert.deepEqual(ok.data.files, [
    { key: 'p', mediaType: 'image/png', bytes: 1, name: 'p.png' },
    { key: 's', mediaType: 'image/svg+xml; charset=utf-8', bytes: 1, name: 's.svg' },
  ]);
  assert.deepEqual([ok.dropped, ok.data.fields, receivedFields(ok.data)], [[{ what: 'field caption', count: 1, note: NOT_TAKEN }], {}, {}]);
  invalid(() => convert(f, { drop: ['name'] }, texture), /drop names name, which is part of the frame of file data/);
});

test('place 와 options: mode 는 대상이 밝힌 것이고 at 은 그 방법이 받을 때만 준다. options 는 밝힌 이름과 종류와 값만 받는다. 넘기는 지시에는 place, options 와 코어가 쓰지 못한 select 만 남는다', () => {
  const dl = decl({
    shape: 'list',
    fields: { name: NAME },
    place: { append: { about: 'a' }, under: { about: 'Under the node in at', at: 'required' }, near: { about: 'n', at: 'optional' } },
    options: { keep: { type: 'boolean', about: 'k' }, speed: { type: 'text', values: ['fast', 'slow'], about: 's' } },
  });
  const l: ExchangeData = { shape: 'list', fields: { name: 'N' }, items: [{ id: 'x', name: 'X' }] };
  const r = convert(l, { select: { items: ['x'] }, map: { name: 'name' }, drop: [], place: { mode: 'under', at: 'n1' }, options: { keep: true, speed: 'slow' } }, dl);
  assert.deepEqual(r.instructions, { place: { mode: 'under', at: 'n1' }, options: { keep: true, speed: 'slow' } });
  assert.deepEqual(convert(l, { place: { mode: 'near' } }, dl).instructions, { place: { mode: 'near' } });
  assert.deepEqual(convert(l, { place: { mode: 'near', at: 'n2' } }, dl).instructions, { place: { mode: 'near', at: 'n2' } });
  invalid(() => convert(l, { place: { mode: 'replace' } }, dl), /place\.mode replace is not a mode the target takes\. It takes append, under, near/);
  invalid(() => convert(l, { place: { mode: 'under' } }, dl), /place\.mode under needs at \(Under the node in at\)/);
  invalid(() => convert(l, { place: { mode: 'append', at: 'n1' } }, dl), /place\.mode append takes no at/);
  invalid(() => convert(l, { place: { mode: 'constructor' } }, dl), /is not a mode the target takes/);
  invalid(() => convert(l, { options: { other: 1 } }, dl), /options\.other is not an option the target takes\. It takes keep, speed/);
  invalid(() => convert(l, { options: { keep: 'yes' } }, dl), /options\.keep: "yes" is not true or false/);
  invalid(() => convert(l, { options: { speed: 'medium' } }, dl), /options\.speed: "medium" is not one of the allowed values \("fast", "slow"\)/);
  invalid(() => convert(l, { options: { toString: true } }, dl), /options\.toString is not an option/);
  invalid(() => convert(l, { options: { keep: true } }, decl({ shape: 'list', fields: { name: NAME } })), /It takes no options/);
  // 데이터가 맞지 않으면 place 를 보기 전에 data_not_accepted 다
  refused(() => convert({ ...l, items: [{ id: 'x' }] }, { place: { mode: 'replace' } }, dl));
});

test('맞지 않는 것은 앞 20개를 details 에 싣고 모두의 수를 적는다. 글에는 앞의 셋과 남은 수를 쓰고, 값은 80 글자에서 자른다', () => {
  const items = Array.from({ length: 25 }, (_, i) => ({ id: `i${i}`, name: `${'x'.repeat(100)}${i}` }));
  const dl = decl({ shape: 'list', fields: { name: { type: 'text', values: ['ok'], about: 'n' } } });
  const r = refused(() => convertData(cutData({ shape: 'list', fields: {}, items }, undefined, new Set(), {}, dl), dl, 'Screen p2 (aic.plan)'));
  assert.equal(r.count, 25);
  assert.equal(r.problems.length, PROBLEMS_SHOWN);
  assert.deepEqual(r.problems.map((p) => p.item).slice(-1), ['i19']);
  assert.equal(r.problems[0].value, `${'x'.repeat(80)}…`);
  assert.equal(r.problems[0].problem, `"${'x'.repeat(79)}… is not one of the allowed values ("ok")`);
  assert.match(r.message, /^Screen p2 \(aic\.plan\): the data does not fit what it takes, so nothing was imported\. 25 problems: i0 name: "x{79}… is not one/);
  assert.match(r.message, /i2 name: "x{79}… is not one of the allowed values \("ok"\), and 22 more\. Fix map/);
  assert.ok(r.message.length < 800, `${r.message.length}`);
});

test('임시 이름과 같은 글: 받은 임시 이름 가운데 하나와 똑같은 글 값만 항목과 칸과 함께 찾는다. 칸 안의 목록과 객체, 표의 행과 열, 몸통 밖의 칸도 본다', () => {
  const names = new Set(['$~1.0', '$~0.1']);
  const problem = (v: string) => `"${v}" is exactly the temporary name of a new record in this import, and the core cannot tell such text from a reference to that record`;
  // 같은 꼴이라도 받은 이름이 아니거나(더 긴 글, 다른 번호) 글이 아닌 값은 들지 않는다
  const list: ExchangeData = {
    shape: 'list',
    fields: { title: 'Title', lines: 'Lines' },
    items: [
      { id: 'a', title: '$~1.0', lines: ['ok', '$~0.1'] },
      { id: 'b', title: '$~1.0 ', lines: ['$~9.9'], meta: { deep: [{ x: '$~0.1' }] } },
      { id: 'c', title: 10 },
    ],
  };
  assert.deepEqual(sameAsTempText(list, names), [
    { item: 'a', field: 'title', value: '$~1.0', problem: problem('$~1.0') },
    { item: 'a', field: 'lines', value: '$~0.1', problem: problem('$~0.1') },
    { item: 'b', field: 'meta', value: '$~0.1', problem: problem('$~0.1') },
  ]);
  assert.deepEqual(sameAsTempText(list, new Set()), []);
  // 나무는 children 을 따라 모든 노드를, 옆 칸(links)은 그 칸 이름으로 적는다
  const tree: ExchangeData = { shape: 'tree', fields: { name: 'Name' }, roots: [{ id: 'r', name: 'R', children: [{ id: 'k', name: '$~1.0' }] }], links: [{ from: 'r', to: 'k', label: '$~0.1' }] };
  assert.deepEqual(sameAsTempText(tree, names).map((p) => [p.item, p.field]), [['k', 'name'], ['links', undefined]]);
  // 표는 행 번호(rowIndex 가 있으면 원래 번호)와 열 열쇠, 열의 이름은 columns 로 적는다
  const table: ExchangeData = { shape: 'table', fields: {}, columns: [{ key: 'a', name: '$~0.1', type: 'text' }, { key: 'b', name: 'B', type: 'text' }], rows: [['x', '$~1.0'], ['$~0.1', 'y']], rowIndex: [4, 7] };
  assert.deepEqual(sameAsTempText(table, names).map((p) => [p.item, p.field]), [['columns', 'a'], ['row 4', 'b'], ['row 7', 'a']]);
  // 그래프의 선과 파일의 이름도 본다. fields 의 뜻도 플러그인에 가는 글이다
  const graph: ExchangeData = { shape: 'graph', fields: { name: '$~1.0' }, nodes: [{ id: 'n', name: 'N' }], edges: [{ id: 'e', from: 'n', to: 'n', label: '$~0.1' }] };
  assert.deepEqual(sameAsTempText(graph, names).map((p) => [p.item, p.field]), [['e', 'label'], ['fields', undefined]]);
  const file: ExchangeData = { shape: 'file', fields: {}, files: [{ key: 'k', mediaType: 'image/png', bytes: 3, name: '$~1.0', file: 'file-1' }] };
  assert.deepEqual(sameAsTempText(file, names).map((p) => [p.item, p.field]), [['k', 'name']]);
});
