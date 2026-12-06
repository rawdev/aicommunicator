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
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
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

test('describe().data: 표를 내보내고, 열이 정해지지 않은 표를 new, append, replace 로 받는다. 목록은 받지 않는다', () => {
  const d = runner.call(tablePlugin, 'describe', []) as any;
  assert.equal(d.data.exports.shape, 'table');
  assert.deepEqual(d.data.imports.map((i: { shape: string }) => i.shape), ['table']);
  const im = d.data.imports[0];
  assert.equal(im.columns, 'open');
  assert.deepEqual(Object.keys(im.place), ['new', 'append', 'replace']);
  assert.deepEqual([im.place.append.at, im.place.replace.at, im.place.new.at], ['required', 'required', undefined]);
  assert.deepEqual(Object.keys(im.options), ['name', 'addColumns']);
  assert.match(d.aiGuide, /export_data gives one table with columns \(key, name, type, unit\) and rows/);
  assert.match(d.aiGuide, /give map from the data column keys to the table column keys/);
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

test('importData: 큰 표(rowsFile)는 new 로만 받아 새 표가 source.set 으로 그 파일을 가리킨다. append, replace, 행 고르기, 행 수를 모르는 파일은 거절한다. 목록은 받지 않는다', async () => {
  const w = await setup([tablePlugin, tablePlugin, exchangePlugin('table'), exchangePlugin('list')]);
  const file = await w.addFile('month,sales\n2026-01,1\n2026-02,2\n2026-03,3\n', 'all.csv');
  await w.add([{ op: 'table.add', input: { name: 'Big', columns: [{ key: 'month', type: 'date' }, { key: 'sales', type: 'number' }], rows: [['2026-01', 1]] } }]);
  await w.add([{ op: 'source.set', input: { table: 'tb1', file, rows: 3, shown: 'the first row' } }]);
  const out = await w.ex.exportData(w.ai, { instance: 'p1' });
  await w.switchTo('p2');
  await w.add([{ op: 'table.add', input: { name: 'Small', columns: [{ key: 'month', type: 'date' }] } }]);
  const appendRefused = await thrown(w.preview(out.data, 'p2', { place: { mode: 'append', at: 'tb2' } }), 'INVALID_INPUT', 'instructions_invalid');
  assert.match(appendRefused.message, /are in work file file-\d+ \(a large table\), which this screen does not read, so they cannot be added to table tb2\. Import a smaller part/);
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
