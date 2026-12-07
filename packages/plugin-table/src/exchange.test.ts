// 표와 차트의 데이터 넘기기(draft_plugin_exchange.md, plugin-guide.md 3.12절, table.md 14절). 내보내기의 모양과 범위(화면 전체, records, 선택),
// 큰 데이터의 표(rowsFile), 들이기의 세 방법(new, append, replace)과 열 맞추기, 더한 열(addColumns), 빼고 알린 것(dropped), 셀 검사, 큰 표 들이기의
// 거절을 본다. 들이기는 실제 코어의 넘기기(Exchanges)로 하므로 코어의 견주기, 플러그인의 조작, validate 를 모두 지난다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExchangeData, StateSnapshot } from '@aic/plugin-sdk';
import { Exchanges, pluginSnapshot, Switches, type AicError, type LoadedPlugin } from '../../core/src/index.ts';
import { ConceptScreens } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { fail, ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { exchangePlugin } from '../../../tests/fixtures/exchange-fixture.ts';
import { tablePlugin } from './load.ts';
import { buildModel } from './model.ts';

let n = 0;
const rid = () => `tx-${(n += 1)}`;
type Step = { op: string; as?: string; input?: Record<string, unknown> };

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-table-exchange-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));

const SALES = {
  name: 'Monthly sales',
  columns: [{ key: 'month', name: 'Month', type: 'date' }, { key: 'region', name: 'Region' }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }],
  rows: [['2026-01', 'North', 120], ['2026-01', 'South', 90], ['2026-02', 'North', 150], ['2026-02', 'South', 110], ['2026-03', 'North', 170], ['2026-03', 'South', 130]],
};

/** 작업 하나. 첫 플러그인이 p1(편집 인스턴스)이고 나머지를 차례로 p2, p3 으로 더한다. */
async function setup(plugins: LoadedPlugin[] = [tablePlugin, tablePlugin]) {
  const w = await world('sqlite::memory:', plugins);
  for (const p of plugins.slice(1)) ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: p.manifest.id }));
  const ex = new Exchanges(w.engine, w.reads, new ConceptScreens(w.engine, w.reads), new WorkFiles(w.engine, w.reads));
  const add = async (steps: Step[]) => ok(await w.apply(w.ai, await w.latest(), steps));
  const switchTo = async (to: string) => {
    const r = await new Switches(w.engine).propose(w.human, { requestId: rid(), base: await w.latest(), to });
    assert.equal(r.ok && (r as { switched?: boolean }).switched, true, JSON.stringify(r));
  };
  const snap = (instance: string): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant), instance));
  /** 그 화면의 표(표 id 차례). */
  const tables = async (instance: string) => buildModel(await snap(instance)).tables.map((t) => ({ id: t.id, name: t.c.name, columns: t.c.columns, rows: t.rows, source: t.c.source }));
  const dataOf = async (id: string) => (await w.engine.exchange!.files.read(id, w.documentId)).data;
  const importReal = async (data: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, requestId: rid(), base: await w.latest(), ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  const preview = (data: string, instance: string, instructions?: Record<string, unknown>) => ex.importData(w.ai, { data, instance, preview: true, ...(instructions ? { instructions } : {}) }) as Promise<Record<string, any>>;
  let files = 0;
  /** 바이트를 그 작업의 파일로 넣는다(AI 의 add_file 과 같은 코어 경로). */
  const addFile = async (data: string, name: string) => {
    files += 1;
    const p = path.join(fileDir, `${n}-${files}.bin`);
    fs.writeFileSync(p, data);
    return ((await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file as { id: string }).id;
  };
  return { ...w, ex, add, switchTo, snap, tables, dataOf, importReal, preview, addFile };
}

const thrown = async (p: Promise<unknown>, code: string, reason?: string): Promise<AicError> => {
  try {
    await p;
  } catch (e) {
    const err = e as AicError;
    assert.equal(err.code, code, err.message);
    if (reason) assert.equal(err.reason, reason, err.message);
    return err;
  }
  return assert.fail(`no ${code}`);
};
const okOf = (r: unknown) => {
  assert.equal((r as { ok?: boolean }).ok, true, JSON.stringify(r));
  return r as Record<string, any>;
};
const exportOf = (s: StateSnapshot, scope: unknown) => runner.call(tablePlugin, 'exportData' as 'describe', [s, { scope }] as unknown[] as []) as unknown as ExchangeData & { rows?: unknown[][]; rowIndex?: number[]; error?: string; summary?: string };

test('describe().data: 표를 내보내고, 열이 정해지지 않은 표를 new, append, replace, update 로 받는다. 목록은 받지 않는다', () => {
  const d = runner.call(tablePlugin, 'describe', []) as any;
  assert.equal(d.data.exports.shape, 'table');
  assert.deepEqual(d.data.imports.map((i: { shape: string }) => i.shape), ['table']);
  const im = d.data.imports[0];
  assert.equal(im.columns, 'open');
  assert.deepEqual(Object.keys(im.place), ['new', 'append', 'replace', 'update']);
  assert.deepEqual([im.place.append.at, im.place.replace.at, im.place.update.at, im.place.new.at], ['required', 'required', 'required', undefined]);
  assert.deepEqual(Object.keys(im.options), ['name', 'addColumns', 'key', 'removeMissing', 'skipExisting']);
  assert.deepEqual([im.options.key.type, im.options.removeMissing.type, im.options.skipExisting.type], ['texts', 'boolean', 'boolean']);
  assert.match(d.aiGuide, /export_data gives one table with columns \(key, name, type, unit\) and rows/);
  assert.match(d.aiGuide, /give map from the data column keys to the table column keys/);
  assert.match(d.aiGuide, /use place update with options\.key, the table column keys \(after map\) that together name one row/);
  assert.match(d.aiGuide, /If a key repeats in the data or in the table, or a key cell is empty, nothing is imported/);
  assert.match(d.aiGuide, /options\.removeMissing true removes those rows; the preview says how many rows would be changed, added, kept and removed, so ask the person before removing/);
  assert.match(d.aiGuide, /options\.skipExisting true leaves out data rows that are the same as a table row in every column; rows repeated inside the data are still added/);
  assert.doesNotMatch(d.aiGuide, new RegExp('\\u2014'), 'aiGuide 에 줄표를 쓰지 않는다');
});

test('exportData: 화면의 하나뿐인 표, records(표, 차트, 행 조각), 선택(닿는 행과 열, rowIndex), 여러 표의 거절', async () => {
  const w = await setup([tablePlugin]);
  await w.add([
    { op: 'table.add', as: '$s', input: SALES },
    { op: 'chart.add', input: { table: '$s', kind: 'line', x: 'month', y: 'sales', group: 'region' } },
    { op: 'chart.add', input: { table: '$s', kind: 'bar', x: 'month', y: 'sales' } },
  ]);
  const whole = exportOf(await w.snap('p1'), null);
  assert.deepEqual(whole.columns, [{ key: 'month', name: 'Month', type: 'date' }, { key: 'region', name: 'Region', type: 'text' }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }]);
  assert.deepEqual(whole.rows, SALES.rows);
  assert.equal(whole.rowIndex, undefined);
  assert.equal(whole.tableName, 'Monthly sales');
  assert.deepEqual(whole.fields, { month: 'Month (date)', region: 'Region (text)', sales: 'Sales (number, in USD)', tableName: 'Name of the table' });
  assert.deepEqual(whole.notIncluded, [{ what: 'charts', count: 2, note: 'Charts are drawn from the table on this screen and do not go with the data' }]);
  // 차트나 행 조각의 id 도 그 표다
  assert.deepEqual(exportOf(await w.snap('p1'), { records: ['ch1'] }).rows, SALES.rows);
  assert.deepEqual(exportOf(await w.snap('p1'), { records: ['rw1'] }).rows, SALES.rows);
  // 선택: 셀 둘(sales 열)과 행 하나. 닿는 행은 1, 3, 5 이고 열은 sales 하나다
  const sel = exportOf(await w.snap('p1'), { selection: { records: ['tb1'], payload: { kind: 'aic.table/selection-1', table: 'tb1', cells: [{ row: 3, column: 'sales' }, { row: 1, column: 'sales' }], rows: [5] } } });
  assert.deepEqual([sel.columns, sel.rows, sel.rowIndex], [[{ key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }], [[90], [110], [130]], [1, 3, 5]]);
  // 열만 고르면 모든 행이고 rowIndex 가 없다
  const col = exportOf(await w.snap('p1'), { selection: { records: ['tb1'], payload: { kind: 'aic.table/selection-1', table: 'tb1', columns: ['region'] } } });
  assert.deepEqual([col.rows!.length, col.rowIndex], [6, undefined]);
  // 고른 행이 이제 없으면 거절한다
  const gone = exportOf(await w.snap('p1'), { selection: { records: ['tb1'], payload: { kind: 'aic.table/selection-1', table: 'tb1', rows: [40] } } });
  assert.equal(gone.error, 'TARGET_NOT_FOUND');
  // 표가 둘이면 표 id 를 달라고 거절한다
  await w.add([{ op: 'table.add', input: { name: 'Second', columns: ['A'] } }]);
  const two = exportOf(await w.snap('p1'), null);
  assert.equal(two.error, 'INVALID_INPUT');
  assert.match(two.summary!, /This screen has 2 tables: tb1 "Monthly sales", tb2 "Second"\. Export one table at a time: give scope \{ "records": \["tb1"\] \}/);
  const both = exportOf(await w.snap('p1'), { records: ['tb1', 'tb2'] });
  assert.equal(both.error, 'INVALID_INPUT');
  assert.match(both.summary!, /scope names 2 tables/);
  // 코어의 export_data 로도 같다(뼈대 검사를 지난다)
  const out = await w.ex.exportData(w.ai, { instance: 'p1', scope: { records: ['tb1'] } });
  assert.deepEqual([out.shape, out.counts], ['table', { columns: 3, rows: 6 }]);
  await thrown(w.ex.exportData(w.ai, { instance: 'p1' }), 'INVALID_INPUT');
});

test('exportData: 큰 데이터의 표는 행 대신 그 파일(rowsFile)과 rowsFileInfo 를 내고, 행을 고른 선택은 보이는 행을 낸다', async () => {
  const w = await setup([tablePlugin]);
  const file = await w.addFile('month,sales\n2026-01,1\n2026-02,2\n2026-03,3\n', 'all.csv');
  await w.add([{ op: 'table.add', as: '$t', input: { name: 'Big', columns: [{ key: 'month', type: 'date' }, { key: 'sales', type: 'number' }], rows: [['2026-01', 1]] } }]);
  await w.add([{ op: 'source.set', input: { table: 'tb1', file, rows: 3, shown: 'the first row' } }]);
  const d = exportOf(await w.snap('p1'), null);
  assert.equal(d.rowsFile, file);
  assert.equal(d.rows, undefined);
  assert.deepEqual(d.rowsFileInfo, { rows: 3, shown: 'the first row' });
  assert.equal(d.notIncluded![0].what, 'rows shown in the table');
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  assert.equal((out.counts as { rowsFile?: string }).rowsFile, file);
  // 행을 고른 선택은 표에 보이는 행이고, 전체 파일은 담지 않았다고 적는다
  const sel = exportOf(await w.snap('p1'), { selection: { records: ['tb1'], payload: { kind: 'aic.table/selection-1', table: 'tb1', rows: [0] } } });
  assert.deepEqual([sel.rows, sel.rowsFile, sel.rowIndex], [[['2026-01', 1]], undefined, [0]]);
  assert.equal(sel.notIncluded![0].what, 'whole data file');
});

test('importData new: 새 표를 만든다(이름은 options.name, 없으면 데이터의 tableName). 글 셀은 열 종류로 읽고, 미리보기는 남기지 않는다', async () => {
  const w = await setup();
  await w.add([{ op: 'table.add', as: '$s', input: SALES }, { op: 'chart.add', input: { table: '$s', kind: 'bar', x: 'month', y: 'sales' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const before = await w.latest();
  const p = okOf(await w.preview(out.data, 'p2', { options: { name: 'Copied sales' } }));
  assert.deepEqual([p.preview, p.items, p.create], [true, 6, { table: 1, rows: 1 }]);
  assert.deepEqual(p.received, { fields: ['month', 'region', 'sales'], extras: ['tableName'] });
  assert.match(p.summary, /Added table "Copied sales" with 3 columns \(month "Month", region "Region", sales "Sales"\) and 6 rows\./);
  assert.equal(await w.latest(), before, '미리보기는 revision 을 만들지 않는다');
  await w.switchTo('p2');
  const done = okOf(await w.importReal(out.data));
  assert.deepEqual(done.dropped, []);
  assert.deepEqual(done.ids, {});
  const [t] = await w.tables('p2');
  assert.equal(t.name, 'Monthly sales', 'options.name 이 없으면 데이터의 tableName');
  assert.deepEqual(t.columns, [{ key: 'month', name: 'Month', type: 'date', unit: null }, { key: 'region', name: 'Region', type: 'text', unit: null }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }]);
  assert.deepEqual(t.rows, SALES.rows);
  // map 의 as 로 수를 글로 바꾼 열도 새 표의 열 종류(number)로 다시 읽는다. 열 key 를 바꾸면 이름은 그대로다
  const typed = okOf(await w.importReal(out.data, { map: { sales: { to: 'amount', as: 'text' } }, drop: ['region'], options: { name: 'Typed' } }));
  assert.match(typed.summary, /Added table "Typed" with 2 columns \(month "Month", amount "Sales"\) and 6 rows/);
  const t2 = (await w.tables('p2'))[1];
  assert.deepEqual(t2.rows.map((r) => r[1]), [120, 90, 150, 110, 170, 130]);
});

test('importData append, replace: 열 key 로 맞추고, 표에 없는 열은 빼고 dropped 에 적거나 addColumns 로 더한다. 데이터에 없는 표의 열은 빈 칸이다', async () => {
  const w = await setup();
  await w.add([{ op: 'table.add', input: SALES }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'table.add', input: { name: 'Target', columns: [{ key: 'month', type: 'date' }, { key: 'sales', type: 'number' }, { key: 'note' }], rows: [['2025-12', 80, 'old']] } }]);
  // append: region 은 표에 없어 빠진다
  const a = okOf(await w.importReal(out.data, { place: { mode: 'append', at: 'tb2' } }));
  assert.deepEqual(a.dropped, [{ what: 'field region', count: 6, note: 'table tb2 has no column region. Map it to a column key, or give options.addColumns true to add it' }]);
  assert.match(a.summary, /Appended 6 rows to table tb2 "Target" as rows 1 to 6\. The table has 7 rows now\. 1 data column is not in the table and was left out \(region\); see dropped\./);
  let [t] = await w.tables('p2');
  assert.deepEqual(t.rows.slice(0, 3), [['2025-12', 80, 'old'], ['2026-01', 120, null], ['2026-01', 90, null]]);
  // map 으로 열 key 를 맞추면 그 열에 들어간다
  const m = okOf(await w.importReal(out.data, { place: { mode: 'replace', at: 'tb2' }, map: { region: 'note' }, select: { rows: [0, 1] } }));
  assert.deepEqual(m.dropped, []);
  [t] = await w.tables('p2');
  assert.deepEqual(t.rows, [['2026-01', 120, 'North'], ['2026-01', 90, 'South']]);
  // addColumns: 표에 없는 열을 끝에 더한다
  const c = okOf(await w.importReal(out.data, { place: { mode: 'append', at: 'tb2' }, select: { rows: [2, 2] }, options: { addColumns: true } }));
  assert.deepEqual(c.dropped, []);
  assert.match(c.summary, /Changed table tb2 "Target": columns month, sales, note, region "Region" \(new, empty: region\)\. Appended 1 row/);
  [t] = await w.tables('p2');
  assert.deepEqual(t.columns.map((x) => x.key), ['month', 'sales', 'note', 'region']);
  assert.deepEqual(t.rows, [['2026-01', 120, 'North', null], ['2026-01', 90, 'South', null], ['2026-02', 150, null, 'North']]);
  // 맞는 열이 하나도 없으면 거절한다(지시의 잘못)
  const none = await thrown(w.preview(out.data, 'p2', { place: { mode: 'append', at: 'tb2' }, drop: ['month', 'sales'], map: { region: 'place' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(none.message, /None of the data columns \(place\) is a column of table tb2 "Target"/);
  // at 이 표가 아니거나 없으면 거절한다
  await thrown(w.preview(out.data, 'p2', { place: { mode: 'append', at: 'tb9' } }), 'TARGET_NOT_FOUND');
  // 빈 데이터로 바꾸면 표가 비므로 거절한다
  const empty = await thrown(w.preview(out.data, 'p2', { place: { mode: 'replace', at: 'tb2' }, select: { where: [{ column: 'region', op: '=', value: 'East' }] } }), 'INVALID_INPUT');
  assert.match(empty.message, /The data has no rows\. Replacing would empty table tb2/);
});

// update 와 skipExisting(rawdev 2026-12-07, draft_plugin_exchange.md 13절 18번). 원본은 p1 의 표 하나이고 대상은 p2 의 표다
const KEYED = {
  name: 'Source',
  columns: [{ key: 'id', type: 'number' }, { key: 'name' }, { key: 'sales', type: 'number' }],
  rows: [[1, 'A', 15], [2, 'B', 20], [4, 'D', 40]],
};
const TARGET = {
  name: 'Target',
  columns: [{ key: 'id', type: 'number' }, { key: 'name' }, { key: 'sales', type: 'number' }, { key: 'note' }],
  rows: [[1, 'A', 10, 'first'], [2, 'B', 20, 'same'], [3, 'C', 30, 'not in the data']],
};
/** p1 에 원본 표, p2 에 대상 표(tb2)를 두고 원본을 내보낸다. */
async function keyedWorld(source: Record<string, unknown> = KEYED, target: Record<string, unknown> = TARGET) {
  const w = await setup();
  await w.add([{ op: 'table.add', input: source }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'table.add', input: target }]);
  return { w, data: out.data as string };
}

test('importData update: 열쇠가 같은 행은 데이터에 있는 열만 바꾸고, 새 열쇠의 행은 끝에 더하고, 데이터에 없는 표 행은 남긴다. 미리보기는 쓰지 않고 수를 알린다. removeMissing 은 지운다', async () => {
  const { w, data } = await keyedWorld();
  const update = { place: { mode: 'update', at: 'tb2' }, options: { key: ['id'] } };
  const before = await w.latest();
  const p = okOf(await w.preview(data, 'p2', update));
  assert.equal(p.preview, true);
  assert.match(p.summary, /Updated table tb2 "Target" by key id: 1 row changed, 1 row already the same, 1 row added at the end, 1 row not in the data kept, 0 rows removed\. options\.removeMissing true would remove the 1 row not in the data; ask the person first\. Table columns the data does not have \(note\) keep their values and are empty in the added rows\. The table has 4 rows now\./);
  assert.equal(await w.latest(), before, '미리보기는 revision 을 만들지 않는다');
  assert.deepEqual((await w.tables('p2'))[0].rows, TARGET.rows, '미리보기는 표를 바꾸지 않는다');
  // 실제 들이기. id 1 은 sales 만 바뀌고 note 는 그대로, id 2 는 같고, id 3 은 남고, id 4 는 끝에 더한다
  const done = okOf(await w.importReal(data, update));
  assert.deepEqual(done.dropped, []);
  assert.notEqual(await w.latest(), before);
  assert.deepEqual((await w.tables('p2'))[0].rows, [[1, 'A', 15, 'first'], [2, 'B', 20, 'same'], [3, 'C', 30, 'not in the data'], [4, 'D', 40, null]]);
  // 같은 데이터를 다시 들이면 바뀌는 행이 없다
  const again = okOf(await w.importReal(data, update));
  assert.match(again.summary, /by key id: 0 rows changed, 3 rows already the same, 0 rows added at the end, 1 row not in the data kept, 0 rows removed\. .*Nothing changed in the rows\./);
  assert.deepEqual((await w.tables('p2'))[0].rows.length, 4);
  // removeMissing: 미리보기가 지울 수를 알리고, 실제 들이기가 지운다
  const remove = { place: { mode: 'update', at: 'tb2' }, options: { key: ['id'], removeMissing: true } };
  const pr = okOf(await w.preview(data, 'p2', remove));
  assert.match(pr.summary, /0 rows changed, 3 rows already the same, 0 rows added at the end, 0 rows not in the data kept, 1 row removed\. The table has 3 rows now\./);
  assert.doesNotMatch(pr.summary, /ask the person first/);
  assert.equal((await w.tables('p2'))[0].rows.length, 4, '미리보기는 지우지 않는다');
  okOf(await w.importReal(data, remove));
  assert.deepEqual((await w.tables('p2'))[0].rows, [[1, 'A', 15, 'first'], [2, 'B', 20, 'same'], [4, 'D', 40, null]]);
});

test('importData update: 여러 열의 열쇠를 묶어 견주고, 열쇠는 열 종류로 읽은 값으로 견준다(숫자 열의 글 "1" 은 수 1). addColumns 도 된다', async () => {
  const w = await setup();
  await w.add([{ op: 'table.add', input: SALES }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'table.add', input: { name: 'Target', columns: [{ key: 'month', type: 'date' }, { key: 'region' }, { key: 'sales', type: 'number' }], rows: [['2026-01', 'North', 100], ['2026-02', 'South', 999], ['2026-04', 'North', 1]] } }]);
  const done = okOf(await w.importReal(out.data, { place: { mode: 'update', at: 'tb2' }, options: { key: ['month', 'region'] } }));
  assert.match(done.summary, /Updated table tb2 "Target" by key \(month, region\): 2 rows changed, 0 rows already the same, 4 rows added at the end, 1 row not in the data kept, 0 rows removed\./);
  assert.deepEqual((await w.tables('p2'))[0].rows, [['2026-01', 'North', 120], ['2026-02', 'South', 110], ['2026-04', 'North', 1], ['2026-01', 'South', 90], ['2026-02', 'North', 150], ['2026-03', 'North', 170], ['2026-03', 'South', 130]]);
  // 열쇠 열의 값을 글로 바꿔 보내도 숫자 열은 수로 읽으므로 같은 행이다. 표에 없는 열은 addColumns 로 더하고, 맞는 행에 값이 들어간다
  const k = await keyedWorld();
  const typed = okOf(await k.w.importReal(k.data, { place: { mode: 'update', at: 'tb2' }, map: { id: { to: 'id', as: 'text' }, sales: 'amount' }, options: { key: ['id'], addColumns: true } }));
  assert.match(typed.summary, /Changed table tb2 "Target": columns id, name, sales, note, amount "sales \(amount\)" \(new, empty: amount\)\. Updated table tb2 "Target" by key id: 2 rows changed, 0 rows already the same, 1 row added at the end, 1 row not in the data kept, 0 rows removed\. .*Table columns the data does not have \(sales, note\) keep their values and are empty in the added rows/);
  const [t] = await k.w.tables('p2');
  assert.deepEqual(t.columns.map((c) => c.key), ['id', 'name', 'sales', 'note', 'amount']);
  assert.deepEqual(t.rows, [[1, 'A', 10, 'first', 15], [2, 'B', 20, 'same', 20], [3, 'C', 30, 'not in the data', null], [4, 'D', null, null, 40]]);
  // 글 열쇠는 쓴 그대로 견준다. 대소문자와 앞뒤 빈칸이 다르면 다른 열쇠다
  const text = await keyedWorld({ name: 'Names', columns: [{ key: 'name' }, { key: 'v', type: 'number' }], rows: [['a', 1], [' B', 2], ['C', 3]] }, { name: 'Target', columns: [{ key: 'name' }, { key: 'v', type: 'number' }], rows: [['A', 0], ['B', 0], ['C', 0]] });
  const exact = okOf(await text.w.importReal(text.data, { place: { mode: 'update', at: 'tb2' }, options: { key: ['name'] } }));
  assert.match(exact.summary, /by key name: 1 row changed, 0 rows already the same, 2 rows added at the end, 2 rows not in the data kept, 0 rows removed/);
  assert.deepEqual((await text.w.tables('p2'))[0].rows, [['A', 0], ['B', 0], ['C', 3], ['a', 1], [' B', 2]]);
  // 표의 숫자 열에 글로 든 "1"(종류가 맞지 않아 표시된 값)도 열 종류로 읽어 데이터의 수 1 과 같은 열쇠로 본다. 맞은 행은 수 1 로 바뀐다
  const loose = await keyedWorld(KEYED, { name: 'Target', columns: TARGET.columns, rows: [['1', 'A', 0, 'kept']] });
  const read = okOf(await loose.w.importReal(loose.data, { place: { mode: 'update', at: 'tb2' }, options: { key: ['id'] } }));
  assert.match(read.summary, /by key id: 1 row changed, 0 rows already the same, 2 rows added at the end, 0 rows not in the data kept/);
  assert.deepEqual((await loose.w.tables('p2'))[0].rows, [[1, 'A', 15, 'kept'], [2, 'B', 20, null], [4, 'D', 40, null]]);
});

test('importData update: 열쇠가 데이터나 표 안에서 되풀이되거나 비면 아무것도 들이지 않고 거절한다. 미리보기도 같다. 열쇠가 없거나 맞지 않으면 거절한다', async () => {
  const DIRTY = { name: 'Dirty', columns: [{ key: 'id', type: 'number' }, { key: 'name' }, { key: 'sales', type: 'number' }], rows: [[1, 'A', 1], [1, 'B', 2], [null, 'C', 3], [5, '', 4]] };
  const MESSY = { name: 'Target', columns: [{ key: 'id', type: 'number' }, { key: 'name' }, { key: 'sales', type: 'number' }], rows: [[7, 'X', 0], [7, 'Y', 0], [null, 'Z', 0]] };
  const { w, data } = await keyedWorld(DIRTY, MESSY);
  const before = await w.latest();
  // 네 까닭을 함께 적는다. 데이터의 행 번호와 표의 행 번호를 밝힌다
  // 실제 들이기의 거절은 apply_operation 과 같은 실패 응답이다
  const all = fail((await w.importReal(data, { place: { mode: 'update', at: 'tb2' }, options: { key: ['id'] } })) as never, 'INVALID_INPUT', 'instructions_invalid');
  assert.match(
    all.summary,
    /Cannot update table tb2 "Target" by key id, because a key must name one row and must not be empty: the key is empty in the data: data row 2 \(id\); the key repeats in the data: 1 at data rows 0 and 1; the key is empty in table tb2 "Target": table row 2 \(id\); the key repeats in table tb2 "Target": 7 at table rows 0 and 1\. Nothing was imported\. Choose more key columns in options\.key so that each row has its own key, or ask the person to clean the data\. Data row numbers count from 0, or are the rowIndex of the data when it has one \(after select\.rows, the row numbers before the cut\); table row numbers count from 0, as the screen shows them/,
  );
  assert.equal(await w.latest(), before, '거절하면 아무것도 쓰지 않는다');
  assert.deepEqual((await w.tables('p2'))[0].rows, MESSY.rows);
  // 미리보기도 같은 까닭으로 거절한다. 여러 열의 열쇠에서는 빈 열을 적는다
  const two = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: ['id', 'name'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(two.message, /by key \(id, name\), .*the key is empty in the data: data row 2 \(id\), data row 3 \(name\);/);
  assert.match(two.message, /the key is empty in table tb2 "Target": table row 2 \(id\)\./);
  assert.doesNotMatch(two.message, /repeats/);
  // 데이터의 행 번호는 select.rows 가 세는 번호다(자른 뒤에도 원래 번호)
  const cut = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, select: { rows: [1, 3] }, options: { key: ['name'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(cut.message, /the key is empty in the data: data row 3 \(name\)\. Nothing was imported/);
  // 열쇠를 주지 않았거나, 빈 목록이거나, 표나 데이터에 없는 열이면 거절한다
  const none = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(none.message, /place update needs options\.key\. Table rows have no ids, so update matches data rows to table rows by key columns/);
  const emptyList = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: [] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(emptyList.message, /options\.key is the list of table column keys \(after map\) that together name one row/);
  const notTable = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, map: { name: 'label' }, options: { key: ['label'], addColumns: true } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(notTable.message, /options\.key names label, which is not a column key of table tb2 "Target"\. Columns: id, name, sales/);
  const notData = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, drop: ['name'], options: { key: ['name'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(notData.message, /options\.key names name, which is not a column of the data after map and drop \(data columns: id, sales\)/);
  // 코어가 options 의 종류를 본다(글 목록)
  const notList = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: 'id' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(notList.message, /options\.key: "id" is not/);
  // 방법에 맞지 않는 옵션은 거절한다
  const keyAppend = await thrown(w.preview(data, 'p2', { place: { mode: 'append', at: 'tb2' }, options: { key: ['id'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(keyAppend.message, /options\.key is only for place update\. Leave it out with place append/);
  const removeReplace = await thrown(w.preview(data, 'p2', { place: { mode: 'replace', at: 'tb2' }, options: { removeMissing: true } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(removeReplace.message, /options\.removeMissing is only for place update/);
  assert.equal(await w.latest(), before);
});

test('importData update: 거절 글은 열쇠를 모든 까닭을 합쳐 앞의 20개까지 적고, 되풀이된 열쇠 하나에는 행 번호를 다섯까지 적는다', async () => {
  const many = { name: 'Many', columns: [{ key: 'id', type: 'number' }, { key: 'v', type: 'number' }], rows: Array.from({ length: 56 }, (_, i) => [i < 50 ? i % 25 : 99, i]) };
  const { w, data } = await keyedWorld(many, { name: 'Target', columns: [{ key: 'id', type: 'number' }, { key: 'v', type: 'number' }], rows: [[1, 0]] });
  const err = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: ['id'] } }), 'INVALID_INPUT', 'instructions_invalid');
  // 0 에서 19 까지 20개, 남은 것은 수로. 99 는 행 여섯이라 다섯만 적는다(앞의 20개에 들지 않아 보이지 않는다)
  assert.match(err.message, /the key repeats in the data: 0 at data rows 0 and 25, 1 at data rows 1 and 26, .*, 19 at data rows 19 and 44, and 6 more\. Nothing was imported/);
  const err2 = await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, select: { rows: [50, 55] }, options: { key: ['id'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(err2.message, /the key repeats in the data: 99 at data rows 50, 51, 52, 53, 54 and 1 more\. Nothing was imported/);
});

test('importData append 의 skipExisting: 표의 모든 열이 같은 행이 이미 있는 데이터 행은 더하지 않고, 데이터 안에서 되풀이되는 행은 더한다. 다른 방법과는 거절한다', async () => {
  const source = { name: 'New sales', columns: SALES.columns, rows: [['2026-01', 'North', 120], ['2026-03', 'North', 170], ['2026-03', 'North', 170], ['2026-02', 'South', 111]] };
  const target = { name: 'Target', columns: SALES.columns, rows: [['2026-01', 'North', 120], ['2026-02', 'South', 110]] };
  const { w, data } = await keyedWorld(source, target);
  const skip = { place: { mode: 'append', at: 'tb2' }, options: { skipExisting: true } };
  const p = okOf(await w.preview(data, 'p2', skip));
  assert.match(p.summary, /Appended 3 rows to table tb2 "Target" as rows 2 to 4\. The table has 5 rows now\. Skipped 1 data row already in the table \(the same in every column\)\./);
  okOf(await w.importReal(data, skip));
  assert.deepEqual((await w.tables('p2'))[0].rows, [...target.rows, ['2026-03', 'North', 170], ['2026-03', 'North', 170], ['2026-02', 'South', 111]]);
  // 같은 데이터를 다시 들이면 모두 이미 있다
  const again = okOf(await w.importReal(data, skip));
  assert.match(again.summary, /Appended nothing to table tb2 "Target": all 4 data rows are already in the table \(the same in every column\)\./);
  assert.equal((await w.tables('p2'))[0].rows.length, 5);
  // skipExisting 이 없으면 그대로 더한다(지금까지와 같다)
  okOf(await w.importReal(data, { place: { mode: 'append', at: 'tb2' } }));
  assert.equal((await w.tables('p2'))[0].rows.length, 9);
  // append 밖의 방법과는 거절한다
  const replace = await thrown(w.preview(data, 'p2', { place: { mode: 'replace', at: 'tb2' }, options: { skipExisting: true } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(replace.message, /options\.skipExisting is only for place append\. Leave it out with place replace/);
  await thrown(w.preview(data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: ['month', 'region'], skipExisting: true } }), 'INVALID_INPUT', 'instructions_invalid');
  await thrown(w.preview(data, 'p2', { options: { skipExisting: true } }), 'INVALID_INPUT', 'instructions_invalid');
});

test('importData: 표에 넣지 못하는 셀은 모아 앞의 몇 개를 적어 거절한다. 숫자 열에 맞지 않는 글은 그대로 넣고 표가 표시한다', async () => {
  const exTable = exchangePlugin('table');
  const w = await setup([exTable, tablePlugin]);
  // 시험 패키지의 표 내보내기는 노드 이름과 색이다. 이름에 제어 글자가 있으면 표의 셀이 되지 못한다
  await w.add([1, 2, 3, 4, 5, 6, 7].map((i) => ({ op: 'node.add', input: { name: `bad\u0001${i}`, color: 'red' } })));
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  const bad = await thrown(w.preview(out.data, 'p2'), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(bad.message, /7 cells of the data cannot go into a table: data row 0, column name has control characters\. Line breaks and tabs are fine; data row 1, column name/);
  assert.match(bad.message, /; and 2 more\. Change them with map \(as or values\) or leave the column out with drop, and import again/);
  // 숫자 열로 들이면 "12" 는 수가 되고 "x" 는 글 그대로다(rows.append 와 같은 규칙)
  const w2 = await setup([exTable, tablePlugin]);
  await w2.add([{ op: 'node.add', input: { name: '12' } }, { op: 'node.add', input: { name: 'x' } }]);
  const o2 = await w2.ex.exportData(w2.ai, { instance: 'p1' });
  await w2.switchTo('p2');
  await w2.add([{ op: 'table.add', input: { name: 'Numbers', columns: [{ key: 'name', type: 'number' }] } }]);
  okOf(await w2.importReal(o2.data, { place: { mode: 'append', at: 'tb1' }, drop: ['color'] }));
  assert.deepEqual((await w2.tables('p2'))[0].rows, [[12], ['x']]);
});

test('importData: 큰 표(rowsFile)는 new 로만 받아 새 표가 source.set 으로 그 파일을 가리킨다. append, replace, update, skipExisting, 행 고르기, 행 수를 모르는 파일은 거절한다. 목록은 받지 않는다', async () => {
  const w = await setup([tablePlugin, tablePlugin, exchangePlugin('table'), exchangePlugin('list')]);
  const file = await w.addFile('month,sales\n2026-01,1\n2026-02,2\n2026-03,3\n', 'all.csv');
  await w.add([{ op: 'table.add', input: { name: 'Big', columns: [{ key: 'month', type: 'date' }, { key: 'sales', type: 'number' }], rows: [['2026-01', 1]] } }]);
  await w.add([{ op: 'source.set', input: { table: 'tb1', file, rows: 3, shown: 'the first row' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'table.add', input: { name: 'Small', columns: [{ key: 'month', type: 'date' }] } }]);
  const appendRefused = await thrown(w.preview(out.data, 'p2', { place: { mode: 'append', at: 'tb2' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(appendRefused.message, /are in work file file-\d+ \(a large table\), which this screen does not read, so they cannot be added to table tb2\. Import a smaller part/);
  const updateRefused = await thrown(w.preview(out.data, 'p2', { place: { mode: 'update', at: 'tb2' }, options: { key: ['month'] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(updateRefused.message, /\(a large table\), which this screen does not read, so they cannot be matched with the rows of table tb2\. Import a smaller part/);
  const skipRefused = await thrown(w.preview(out.data, 'p2', { place: { mode: 'append', at: 'tb2' }, options: { skipExisting: true } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(skipRefused.message, /\(a large table\), which this screen does not read, so they cannot be added to table tb2/);
  const selectRefused = await thrown(w.preview(out.data, 'p2', { select: { rows: [0, 1] } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(selectRefused.message, /select\.rows and select\.where cannot pick rows here/);
  const done = okOf(await w.importReal(out.data, { options: { name: 'Whole data' } }));
  assert.match(done.summary, /Added table "Whole data" with 2 columns .* and 0 rows\. Table tb3 "Whole data" now shows 0 of 3 rows of file-\d+ \("all\.csv", .*\): no rows chosen yet \(imported from another screen\)\. Put the part of the file to show/);
  const made = (await w.tables('p2')).find((t) => t.name === 'Whole data')!;
  assert.deepEqual(made.source, { file, rows: 3, shown: 'no rows chosen yet (imported from another screen)' });
  // 행 수(rowsFileInfo)가 없는 큰 표는 새 표로도 받지 못한다
  await w.switchTo('p3');
  await w.add([{ op: 'rows.file', input: { file } }]);
  const noInfo = await w.ex.exportData(w.ai, { instance: 'p3' });
  const refused = await thrown(w.preview(noInfo.data, 'p2'), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(refused.message, /does not say how many rows work file file-\d+ has \(rowsFileInfo\.rows\)/);
  // 목록은 받지 않는다(열이 정해지지 않은 표만 받는다)
  await w.switchTo('p4');
  await w.add([{ op: 'node.add', input: { name: 'one' } }]);
  const list = await w.ex.exportData(w.ai, { instance: 'p4' });
  await thrown(w.preview(list.data, 'p2'), 'UNSUPPORTED_CAPABILITY', 'shape_not_accepted');
});

test('importData: 한도의 큰 표(행 5,000 열 40)를 새 표로 한 번에 들인다. 코어의 실행기 한도 안이고 validate 를 지난다', async () => {
  const w = await setup();
  const columns = Array.from({ length: 40 }, (_, i) => ({ key: `c${i}`, name: `C${i}`, type: i === 0 ? 'text' : 'number' }));
  const rows = Array.from({ length: 5000 }, (_, r) => columns.map((_, i) => (i === 0 ? `r${r}` : r * 40 + i)));
  // 행 5,000 은 rows.append 로 나눠 넣는다(조작 하나의 CSV 한도와 무관하게 rows 로)
  await w.add([{ op: 'table.add', input: { name: 'Wide', columns, rows: rows.slice(0, 2500) } }]);
  await w.add([{ op: 'rows.append', input: { table: 'tb1', rows: rows.slice(2500) } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  // 플러그인 부름 하나의 시간(실행기 한도 2초). 실행기가 한도를 넘으면 던지므로 부름이 돌아오면 한도 안이다
  const took: Record<string, number> = {};
  const timed = <T>(name: string, f: () => T): T => {
    const t0 = performance.now();
    const r = f();
    took[name] = Math.round(performance.now() - t0);
    return r;
  };
  const data = await w.dataOf(out.data);
  const p1 = await w.snap('p1');
  assert.equal(timed('exportData', () => exportOf(p1, null)).rows!.length, 5000);
  const res = timed('importData', () => runner.call(tablePlugin, 'importData' as 'describe', [{ records: {} }, { data, instructions: {} }, { tempNames: [], stepIndex: 0, preview: false, imported: {} }] as unknown[] as [])) as unknown as { changes: unknown[] };
  assert.equal(res.changes.length, 1 + Math.ceil(5000 / Math.floor(5000 / 40)));
  await w.switchTo('p2');
  const started = Date.now();
  const done = okOf(await w.importReal(out.data));
  took['import_data (core)'] = Date.now() - started;
  assert.match(done.summary, /with 40 columns .* and 5,000 rows/);
  const [t] = await w.tables('p2');
  assert.deepEqual([t.rows.length, t.rows[4999][39]], [5000, 4999 * 40 + 39]);
  console.log(`행 5,000 열 40 의 표(ms): ${JSON.stringify(took)}`);
});

test('importData update: 한도의 큰 표(행 5,000 열 40)에서 모든 행이 바뀌는 update 를 한 번에 한다. 코어의 실행기 한도 안이고 validate 를 지난다', async () => {
  const w = await setup();
  const columns = Array.from({ length: 40 }, (_, i) => ({ key: `c${i}`, name: `C${i}`, type: i === 0 ? 'text' : 'number' }));
  const rows = Array.from({ length: 5000 }, (_, r) => columns.map((_, i) => (i === 0 ? `r${r}` : r * 40 + i)));
  await w.add([{ op: 'table.add', input: { name: 'Wide', columns, rows: rows.slice(0, 2500) } }]);
  await w.add([{ op: 'rows.append', input: { table: 'tb1', rows: rows.slice(2500) } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  // p2 에 같은 표를 들이고 모든 행의 c1 을 바꾼다. update 는 5,000 행을 모두 맞추고 모두 바꾼다(가장 무거운 경우)
  await w.switchTo('p2');
  okOf(await w.importReal(out.data));
  await w.add([{ op: 'rows.update', input: { table: 'tb2', cells: Array.from({ length: 5000 }, (_, r) => ({ row: r, column: 'c1', value: -1 })) } }]);
  const update = { place: { mode: 'update', at: 'tb2' }, options: { key: ['c0'] } };
  const took: Record<string, number> = {};
  const data = await w.dataOf(out.data);
  const p2 = await w.snap('p2');
  // 플러그인 부름 하나의 시간(실행기 한도 2초). 실행기가 한도를 넘으면 던지므로 부름이 돌아오면 한도 안이다
  const t0 = performance.now();
  const res = runner.call(tablePlugin, 'importData' as 'describe', [p2, { data, instructions: update }, { tempNames: [], stepIndex: 0, preview: false, imported: {} }] as unknown[] as []) as unknown as { changes: unknown[]; summary: string };
  took.importData = Math.round(performance.now() - t0);
  assert.equal(res.changes.length, Math.ceil(5000 / Math.floor(5000 / 40)), JSON.stringify(res).slice(0, 300));
  assert.match(res.summary, /by key c0: 5,000 rows changed, 0 rows already the same, 0 rows added at the end, 0 rows not in the data kept, 0 rows removed/);
  const p0 = Date.now();
  okOf(await w.preview(out.data, 'p2', update));
  took['preview (core)'] = Date.now() - p0;
  const started = Date.now();
  const done = okOf(await w.importReal(out.data, update));
  took['import_data (core)'] = Date.now() - started;
  assert.match(done.summary, /5,000 rows changed/);
  const t = (await w.tables('p2')).find((x) => x.id === 'tb2')!;
  assert.deepEqual(t.rows, rows);
  console.log(`행 5,000 열 40 의 update(ms): ${JSON.stringify(took)}`);
});
