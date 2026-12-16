// 표와 차트의 계산, 조작, 거절, 한도, 읽기, 선택 설명, 출력(docs/ko/plugins/table.md 3절에서 11절).
// 조작과 읽기는 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 계산(chart.js, csv.ts)만 보는 것은 같은 코드를 node 에서 바로 부른다.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDeterministic, orderBetween, type StateSnapshot } from '@aic/plugin-sdk';
import type { OperationOk, RecordId, RecordValue, SwitchOk } from '@aic/protocol';
import { AicError, pluginSnapshot, Switches } from '../../core/src/index.ts';
import { ConceptScreens, pluginViews } from '../../core/src/concept/concept.ts';
import { WorkFiles } from '../../core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { decodePng } from '../../../tests/fixtures/png-decode.ts';
import { CHART_BLOCK, chartBlock, pluginDir, tablePlugin } from './load.ts';
import { TC_COLORS, TC_LIMITS, tcChartScene, tcCsv, tcDateValue, tcSeries, tcSvgText, tcThin, type Cell, type ChartKind, type TcColumn } from './chart.js';
import { cellOf, guessType, numberOf, parseCsv } from './csv.ts';
import { MAX_PICTURES, PICTURE_POINTS, type ScreenJson, type TableSelection } from './logic.ts';
import { partDigest } from './model.ts';
import { COUNT_POINTS } from './read.ts';
import { MAX_CELLS, MAX_CHARTS, MAX_COLUMNS, MAX_CSV_CHARS, MAX_ROWS, MAX_TABLES, rowsPerPart } from './values.ts';

const snapOf = (w: World): Promise<StateSnapshot> => w.tx(async (t) => pluginSnapshot(await w.engine.history.view(t, w.ai.participant)));
// SDK 의 PluginLogic 밖 함수라 이름을 바꿔 부른다
const callExtra = (method: string, args: unknown[]) => runner.call(tablePlugin, method as 'describe', args as []) as any;
const aiText = async (w: World, scope?: string | string[]) =>
  (await w.reads.readConcept(w.ai, scope === undefined ? null : Array.isArray(scope) ? { targets: scope } : { target: scope })).text.replace(/ \*/g, '');
const screen = async (w: World) => (await w.reads.readConcept(w.ai, null, null, { forScreen: true })).body as ScreenJson;
type Step = { op: string; as?: string; input?: Record<string, unknown> };
const send = async (w: World, steps: Step[]) => w.apply(w.ai, await w.latest(), steps);
const blank = () => world('sqlite::memory:', [tablePlugin]);

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-table-logic-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let fileCount = 0;
/** 바이트를 그 world 의 작업의 파일로 넣는다(AI 의 add_file, 화면의 addFile 과 같은 코어 경로). */
async function addFile(w: World, data: string | Uint8Array, name: string) {
  fileCount += 1;
  const p = path.join(fileDir, `${fileCount}.bin`);
  fs.writeFileSync(p, data);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file;
}

const SALES = {
  name: 'Monthly sales',
  columns: [{ key: 'month', name: 'Month', type: 'date' }, { key: 'region', name: 'Region' }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }],
  rows: [['2026-01', 'North', 120], ['2026-01', 'South', 90], ['2026-02', 'North', 150], ['2026-02', 'South', 110], ['2026-03', 'North', 170], ['2026-03', 'South', 130]],
};

/** 매달 판매 표 tb1(rw1)과 차트 둘: ch1 지역별 선, ch2 달마다 쌓은 막대. */
async function sales() {
  const w = await blank();
  const r = ok(await w.apply(w.ai, w.first, [
    { op: 'table.add', as: '$s', input: SALES },
    { op: 'chart.add', input: { table: '$s', kind: 'line', x: 'month', y: 'sales', group: 'region' } },
    { op: 'chart.add', input: { table: '$s', kind: 'bar', x: 'month', y: 'sales', group: 'region', stacked: true, name: 'Stacked sales' } },
  ]));
  return { w, r };
}

const describeSel = async (w: World, sel: Partial<TableSelection> & Record<string, unknown>, current?: string) =>
  callExtra('describeSelection', [await snapOf(w), { selection: { kind: 'aic.table/selection-1', table: 'tb1', ...sel }, redrawn: null, ...(current ? { current } : {}) }]) as { text: string; targets: string[]; gone: string[]; error?: string; summary?: string };

// --- 계산(chart.js, csv.ts) ---

test('화면 파일에 든 차트 계산이 src/chart.js 의 것과 같은 글이다', (t) => {
  const ui = path.join(pluginDir, 'ui/index.html');
  assert.ok(CHART_BLOCK.startsWith('// chart:begin\n') && CHART_BLOCK.includes('function tcChartScene'));
  if (!fs.existsSync(ui) || chartBlock(fs.readFileSync(ui, 'utf8')) === null) {
    t.skip('ui/index.html 이나 그 안의 chart:begin, chart:end 표시가 아직 없다');
    return;
  }
  assert.equal(chartBlock(fs.readFileSync(ui, 'utf8')), CHART_BLOCK, 'node packages/plugin-table/build.mjs 로 화면 파일에 다시 넣는다');
  assert.equal(fs.readFileSync(ui, 'utf8').split('// chart:begin\n').length, 2, '표시는 한 번만 있다');
});

test('CSV 읽기: 따옴표, 따옴표 안의 줄바꿈과 두 따옴표, 구분자 짐작(쉼표, 탭, 세미콜론), BOM, 빈 줄, 짧은 행과 긴 행', () => {
  const a = parseCsv('﻿Name,Note,Count\r\n"Kim, J","said ""hi""\nthen left",3\r\n\r\nLee,,\r\n');
  assert.deepEqual(a, { header: ['Name', 'Note', 'Count'], rows: [['Kim, J', 'said "hi"\nthen left', '3'], ['Lee', '', '']], delimiter: ',' });
  assert.deepEqual(parseCsv('a\tb\n1\t2').rows, [['1', '2']]);
  assert.equal(parseCsv('a\tb\n1\t2').delimiter, '\t');
  assert.deepEqual(parseCsv('a;b;c\n1,5;2;3\n'), { header: ['a', 'b', 'c'], rows: [['1,5', '2', '3']], delimiter: ';' });
  // 머리의 따옴표 안 구분자는 짐작에 넣지 않는다
  assert.equal(parseCsv('"x;y",z\n1,2').delimiter, ',');
  // 짧은 행은 빈 칸으로 채우고, 끝의 줄바꿈이 없어도 된다
  assert.deepEqual(parseCsv('a,b,c\n1').rows, [['1', '', '']]);
  // CR 만 쓰는 줄 끝
  assert.deepEqual(parseCsv('a,b\r1,2\r3,4').rows, [['1', '2'], ['3', '4']]);
  // 닫는 따옴표 뒤의 글은 붙인다
  assert.deepEqual(parseCsv('a\n"x"y\n').rows, [['xy']]);
  // 칸 중간의 따옴표는 글자 그대로다
  assert.deepEqual(parseCsv('a,b\n5" disk,2').rows, [['5" disk', '2']]);
  const bad = (text: string, re: RegExp) => assert.throws(() => parseCsv(text), (e: Error) => re.test(e.message));
  bad('a,b\n1,2\n3,4,5\n', /line 3 has 3 values but the header has 2 \(the comma is the separator\)\. Quote values that have a comma in them/);
  bad('a,b\n1,"open\n2,3\n', /a quoted value that starts on line 2 has no closing quote/);
  bad('', /csv is empty/);
  bad('\n\n', /csv is empty/);
  assert.throws(() => parseCsv(42), /csv is CSV text with a header line first\. Got: 42/);
  // 행 수와 글 길이의 한도
  assert.throws(() => parseCsv(`a\n${'1\n'.repeat(MAX_ROWS + 1)}`), /more than 5,000 rows/);
  assert.equal(parseCsv(`a\n${'1\n'.repeat(MAX_ROWS)}`).rows.length, MAX_ROWS);
  assert.throws(() => parseCsv(`a\n${'x'.repeat(MAX_CSV_CHARS)}`), /is 1,000,002 characters\. One operation takes at most 1,000,000\. Send the rows in parts with rows\.append, or keep the whole data in a file \(source\.set\)/);
});

test('CSV 값: 숫자(천 단위 쉼표, 앞의 0 은 글), 참과 거짓, ISO 날짜를 짐작하고, 맞지 않는 값은 글 그대로 둔다', () => {
  assert.deepEqual(['12', '-3.5', '1,234,567.8', '.5', '1e3', '007', '0', '0.25', '1,23', 'x', ''].map(numberOf), [12, -3.5, 1234567.8, 0.5, 1000, null, 0, 0.25, null, null, null]);
  assert.equal(guessType(['1', '', '2.5']), 'number');
  assert.equal(guessType(['TRUE', 'false', '']), 'bool');
  assert.equal(guessType(['2026-03', '2026-03-05', '2026-03-05T14:30']), 'date');
  assert.equal(guessType(['007', '010']), 'text', '앞에 0 이 붙은 번호는 글이다(우편번호)');
  assert.equal(guessType(['', ' ']), 'text');
  assert.equal(guessType(['1', 'x']), 'text');
  assert.deepEqual([cellOf('1,200', 'number'), cellOf('n/a', 'number'), cellOf(' ', 'number'), cellOf('True', 'bool'), cellOf(' 2026-01 ', 'date'), cellOf(' a ', 'text')], [1200, 'n/a', null, true, '2026-01', ' a ']);
});

test('CSV 쓰기(tcCsv): UTF-8 BOM, CRLF, 쉼표와 따옴표와 줄바꿈이 든 값은 따옴표로 감싸고, 읽으면 같은 값이 나온다', () => {
  const cols: TcColumn[] = [{ key: 'a', name: 'Name, full', type: 'text', unit: null }, { key: 'b', name: 'Count', type: 'number', unit: null }, { key: 'c', name: 'Ok', type: 'bool', unit: null }];
  const rows: Cell[][] = [['Kim "J"', 1.5, true], ['two\nlines', null, false], ['', -3, null]];
  const text = tcCsv(cols, rows);
  assert.equal(text, '﻿"Name, full",Count,Ok\r\n"Kim ""J""",1.5,true\r\n"two\nlines",,false\r\n,-3,\r\n');
  const back = parseCsv(text);
  assert.deepEqual(back.header, cols.map((c) => c.name));
  assert.deepEqual(back.rows.map((r) => r.map((v, k) => cellOf(v, cols[k].type))), [['Kim "J"', 1.5, true], ['two\nlines', null, false], [null, -3, null]]);
  assert.equal(tcCsv(cols, [], { bom: false, eol: '\n' }), '"Name, full",Count,Ok\n');
});

test('계열과 그림: 여덟 종류가 모두 그려지고, 막대와 점과 조각에 계열 차례와 행 번호를 달며, 같은 값이면 같은 SVG 다', () => {
  const cols: TcColumn[] = [
    { key: 'm', name: 'Month', type: 'date', unit: null },
    { key: 'r', name: 'Region', type: 'text', unit: null },
    { key: 's', name: 'Sales', type: 'number', unit: 'USD' },
    { key: 'p', name: 'Profit', type: 'number', unit: null },
  ];
  const table = { columns: cols };
  const rows: Cell[][] = [['2026-01', 'North', 120, 10], ['2026-01', 'South', 90, -5], ['2026-02', 'North', 150, 20], ['2026-02', 'South', null, 7], ['2026-03', 'North', 170, 'x']];
  const base = { name: 'C', x: 'm', y: ['s'], group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null };
  const kinds: Array<[ChartKind, Record<string, unknown>]> = [
    ['bar', { x: 'r', y: ['s', 'p'] }], ['hbar', { x: 'm', group: 'r', stacked: true }], ['line', { group: 'r' }], ['area', { group: 'r', stacked: true }],
    ['pie', { x: 'r', y: ['s'] }], ['donut', { x: 'm' }], ['scatter', { x: 's', y: ['p'] }], ['bubble', { x: 's', y: ['p'], size: 'p' }],
  ];
  for (const [kind, extra] of kinds) {
    const chart = { ...base, kind, ...extra };
    const scene = tcChartScene(chart, table, rows, {});
    const svg = tcSvgText(scene.svg);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480" width="800" height="480"'), `${kind}: ${svg.slice(0, 120)}`);
    assert.ok(scene.info.marks > 0, `${kind} 은 무언가 그렸다: ${JSON.stringify(scene.info)}`);
    assert.equal(scene.info.problem, null);
    assert.match(svg, /<rect x="0" y="0" width="800" height="480" fill="#ffffff"\/>/, '흰 바탕');
    assert.doesNotMatch(tcSvgText(tcChartScene(chart, table, rows, { background: 'none' }).svg), /fill="#ffffff"\/>/, '투명 바탕');
    assert.equal(svg, tcSvgText(tcChartScene(chart, table, rows, {}).svg), `${kind}: 같은 값이면 같은 SVG`);
    // 막대, 점, 조각은 계열 묶음 안에서 data-row 를 단다. 계열 묶음의 data-series 는 scene.series 의 차례다
    assert.match(svg, /<g class="tc-series" data-series="0"/, kind);
    assert.match(svg, /data-row="\d+"/, kind);
    assert.ok(scene.series.length >= 1 && scene.series.every((s) => typeof s.id === 'string' && typeof s.label === 'string'));
  }
  // 막대: 빈 칸과 숫자가 아닌 값은 그리지 않고 그림 아래에 적는다
  const bar = tcChartScene({ ...base, kind: 'bar', x: 'r', y: ['s', 'p'] }, table, rows, {});
  assert.match(tcSvgText(bar.svg), /Not drawn: 2 empty or not a number/);
  // 묶음 열: 지역마다 계열 하나, 색은 차례대로
  const line = tcSeries({ ...base, kind: 'line', group: 'r' }, table, rows);
  assert.deepEqual(line.series.map((s) => [s.label, s.points.map((p) => p.row)]), [['North', [0, 2, 4]], ['South', [1]]].map(([l, r]) => [l, (r as number[]).filter((x) => rows[x][2] !== null)]));
  assert.equal(line.mode, 'continuous');
  assert.match(tcSvgText(tcChartScene({ ...base, kind: 'line', group: 'r' }, table, rows, {}).svg), new RegExp(`stroke="${TC_COLORS[0]}"[\\s\\S]*stroke="${TC_COLORS[1]}"`));
  // 원: 0 이하와 빈 값은 조각이 되지 않는다
  const pie = tcSeries({ ...base, kind: 'pie', x: 'r', y: ['p'] }, table, rows);
  assert.deepEqual(pie.series[0].points.map((p) => [p.row, p.label, p.y]), [[0, 'North', 10], [2, 'North', 20], [3, 'South', 7]]);
  // 그릴 수 없는 차트는 까닭을 그림에 적는다
  const broken = tcChartScene({ ...base, kind: 'bar', x: 'gone' }, table, rows, {});
  assert.match(broken.info.problem!, /x column "gone" is not in the table/);
  assert.match(tcSvgText(broken.svg), /x column &quot;gone&quot; is not in the table/);
  // 주어진 줄(큰 데이터의 보이는 부분)은 그림 아래에 적는다
  assert.match(tcSvgText(tcChartScene({ ...base, kind: 'bar', x: 'r' }, table, rows, { note: 'Showing 5 of 9 rows: the first rows' }).svg), /Showing 5 of 9 rows: the first rows/);
  // 날짜 값
  assert.deepEqual(['2026', '2026-03', '2026-03-05', '2026-03-05T14:30', '2026-13', 'x'].map((v) => tcDateValue(v) !== null), [true, true, true, true, false, false]);
});

test('점이 많은 선: 픽셀 열마다 처음, 가장 낮은 값, 가장 높은 값, 마지막만 남기고(tcThin), 막대와 점은 6,000 개까지 그린다', () => {
  // 한 픽셀 열의 점 여럿은 넷으로 준다. 모양(가장 낮고 높은 곳)은 그대로다
  const pts: Array<[number, number]> = [[0, 5], [0.2, 1], [0.3, 9], [0.4, 4], [1, 3], [1.1, 3], [2, 7]];
  assert.deepEqual(tcThin(pts), [[0, 5], [0.2, 1], [0.3, 9], [0.4, 4], [1, 3], [1.1, 3], [2, 7]]);
  const dense: Array<[number, number]> = Array.from({ length: 1000 }, (_, i) => [i / 100, Math.sin(i)]);
  const thin = tcThin(dense);
  assert.ok(thin.length <= 11 * 4, `${thin.length}`);
  assert.equal(Math.min(...thin.map((p) => p[1])), Math.min(...dense.map((p) => p[1])));
  assert.equal(Math.max(...thin.map((p) => p[1])), Math.max(...dense.map((p) => p[1])));
  assert.deepEqual([thin[0], thin.at(-1)], [dense[0], dense.at(-1)]);
  // 5,000 행 8 계열의 선: 4만 점이어도 그림은 작고 "처음 몇 개만" 이라고 적지 않는다
  const cols: TcColumn[] = [{ key: 'x', name: 'X', type: 'number', unit: null }, ...Array.from({ length: 8 }, (_, k) => ({ key: `y${k}`, name: `Y${k}`, type: 'number' as const, unit: null }))];
  const rows: Cell[][] = Array.from({ length: MAX_ROWS }, (_, i) => [i, ...Array.from({ length: 8 }, (_, k) => Math.sin(i * (k + 1)))]);
  const chart = { name: 'Dense', x: 'x', y: cols.slice(1).map((c) => c.key), group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null };
  for (const kind of ['line', 'area'] as const) {
    const svg = tcSvgText(tcChartScene({ ...chart, kind }, { columns: cols }, rows, {}).svg);
    assert.ok(svg.length < 700_000, `${kind} ${svg.length}`);
    assert.doesNotMatch(svg, /Drew the first/);
  }
  const scatter = tcChartScene({ ...chart, kind: 'scatter' }, { columns: cols }, rows, {});
  assert.equal(scatter.info.marks, TC_LIMITS.marks);
  assert.match(tcSvgText(scatter.svg), /Drew the first 6,000 of 40,000 points/);
});

// --- 계약 ---

test('manifest, describe, 계약의 나머지 함수', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = runner.call(tablePlugin, 'describe', []);
  assert.deepEqual([manifest.id, manifest.version, manifest.title, manifest.dataVersion, manifest.protocol, manifest.icon, manifest.manual, manifest.logic, manifest.ui, manifest.license], ['aic.table', '0.4.2', 'Table & Chart', 1, '0.1', 'ui/icon.svg', 'docs/manual.md', 'dist/logic.js', 'ui/index.html', 'MIT']);
  assert.equal(manifest.workFolder, undefined, '작업 폴더가 없어도 쓴다');
  assert.deepEqual([d.id, d.version, d.title], [manifest.id, manifest.version, manifest.title]);
  assert.equal(manifest.examples.length, 3);
  assert.ok(fs.existsSync(path.join(pluginDir, manifest.manual)) && fs.existsSync(path.join(pluginDir, 'LICENSE')) && fs.existsSync(path.join(pluginDir, 'README.md')));
  assert.deepEqual(d.operations.map((o) => o.op), [
    'table.add', 'table.csv', 'table.set', 'table.remove', 'rows.set', 'rows.append', 'rows.update', 'rows.remove', 'rows.sort',
    'source.set', 'source.clear', 'csv.set', 'chart.add', 'chart.set', 'chart.order', 'chart.remove',
  ]);
  // 사람과 AI 가 읽는 글은 영어이고 줄표와 가운뎃점을 쓰지 않는다
  const prose = JSON.stringify({ d, about: manifest.about, examples: manifest.examples });
  assert.doesNotMatch(prose, /[—·]|[가-힣]/);
  assert.doesNotMatch(manifest.about, /\b(table|rows|chart|source|csv)\.[a-z]|\b(tb|ch|rw)\d/, 'about 에는 조작 이름과 id 모양을 적지 않는다');
  for (const re of [
    /read_concept is the main way/,
    /read_content and the view \{ "table": "tb1", "offset": 0, "limit": 500 \}/,
    /read_image with the view \{ "chart": "ch1" \}/,
    /Do not read a picture after every change/,
    /read_selection/,
    // 사람은 고치거나 정렬하거나 거르지 않는다. 정렬과 거르기는 AI 의 일이다(rawdev 2026-12-05)
    /The person does not edit, sort or filter on the screen/,
    /several at once and of different kinds together/,
    /rows\.sort \{ table, column, desc \} sorts the rows by one column \(numbers as numbers, dates as dates, text by character code; values that do not match the column type and empty cells go last\)/,
    /Sorting is stable, so to sort by two columns sort by the second one first/,
    /Filtering is your job too: when the person wants to see only some rows, choose those rows and put them in the table with rows\.set, or keep the whole data in a file with source\.set and show the matching part/,
    /One selection can hold several parts together/,
    /screen_folder\.full_path of this screen in describe_document/,
    /never a temp folder/,
    /add it with add_file/,
    /source\.set \{ table, file, rows: <rows in the whole file>, shown: /,
    /Showing 2,340 of 2,340,112 rows: every 1,000th row/,
    // 다른 화면의 데이터(rawdev 2026-12-04). 데이터 넘기기(2026-12-06, table.md 14절) 뒤로는 export_data 와 import_data 를 먼저 말한다
    /To chart data from another screen \(for example the results of a query\), move it with export_data and import_data when that screen exports data, or move the values here as rows or CSV when they are small\. If that screen added the data to the work as a CSV file, give that file id to source\.set/,
    /Screens do not exchange data by themselves/,
    /UTF-8 with BOM/,
  ]) {
    assert.match(d.aiGuide, re);
  }
  assert.doesNotMatch(d.aiGuide, /sorts and filters their own view|change only the person's view/, '0.1.0 의 사람의 정렬과 거르기 글은 없다');
  const sortOp = d.operations.find((o) => o.op === 'rows.sort')!;
  assert.deepEqual(Object.keys(sortOp.input), ['table', 'column', 'desc']);
  assert.match(sortOp.summary, /Values that do not match the column type and empty cells go last either way\. The sort is stable/);
  assert.deepEqual(d.views!.map((v: { input: object }) => Object.keys(v.input)), [['chart', 'background'], ['table', 'offset', 'limit']]);
  const w = await blank();
  const s = await snapOf(w);
  assert.equal((runner.call(tablePlugin, 'prepareGeneration', [s, { targets: null }, 'text']) as { error?: string }).error, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(runner.call(tablePlugin, 'interpretSelection', [s, { text: '이 표', targets: [] }]), { candidates: [] });
  assert.match(await aiText(w), /There are no tables yet[\s\S]*table\.add[\s\S]*table\.csv[\s\S]*chart\.add/);
  assert.deepEqual(await screen(w), { tables: [], charts: [] });
});

test('describe 의 예는 그대로 보내면 성공한다', async () => {
  const d = runner.call(tablePlugin, 'describe', []);
  for (const o of d.operations) {
    if (!o.example) {
      assert.equal(o.op, 'csv.set', '예가 없는 것은 화면이 쓰는 csv.set 하나다');
      continue;
    }
    // 예가 가리키는 tb1, tb2, ch1 에서 ch3, file-3 을 갖춘 작업
    const { w } = await sales();
    ok(await send(w, [
      { op: 'table.add', as: '$p', input: { name: 'Prices', columns: [{ key: 'price', type: 'number' }, { key: 'units', type: 'number' }, { key: 'store' }], rows: [[1, 2, 'A'], [2, 3, 'B']] } },
      { op: 'chart.add', input: { table: '$p', kind: 'scatter', x: 'price', y: 'units' } },
    ]));
    // 같은 바이트는 같은 파일이 되므로 내용을 다르게 둔다
    for (let i = 0; i < 3; i += 1) await addFile(w, `a,b\n${i},2\n`, `data-${i}.csv`);
    const r = await send(w, o.example as Step[]);
    assert.equal(r.ok, true, `${o.op} 의 예: ${JSON.stringify(r)}`);
  }
});

// --- 조작 ---

test('table.add: 열은 이름만 주어도 되고 key 를 만들며, 행은 배열이나 객체이고, 종류와 맞지 않는 값도 받아 둔다. 행은 조각 record 에 나눠 둔다', async () => {
  const w = await blank();
  const r = ok(await w.apply(w.ai, w.first, [
    { op: 'table.add', as: '$t', input: { name: 'People', columns: ['Full Name', { name: 'Age', type: 'int' }, { name: 'Joined', type: 'datetime' }, { name: 'Active', type: 'boolean' }, { name: 'Full.Name' }, '이름'], note: 'From the form', rows: [['Kim', 31, '2026-01-02', true], { 'Full Name': 'Lee', age: 'n/a', active: false }] } },
  ]));
  assert.equal(r.ids.$t, 'tb1');
  assert.equal(r.summary, 'Added table "People" with 6 columns (full_name "Full Name", age "Age", joined "Joined", active "Active", full_name_2 "Full.Name", col6 "이름") and 2 rows.');
  const sc = await screen(w);
  assert.deepEqual(sc.tables[0].columns.map((c) => [c.key, c.type]), [['full_name', 'text'], ['age', 'number'], ['joined', 'date'], ['active', 'bool'], ['full_name_2', 'text'], ['col6', 'text']]);
  assert.deepEqual(sc.tables[0].rows, [['Kim', 31, '2026-01-02', true, null, null], ['Lee', 'n/a', null, false, null, null]]);
  assert.equal(sc.tables[0].note, 'From the form');
  assert.match(sc.tables[0].digest, /^[0-9a-f]{8}$/);
  assert.deepEqual([sc.tables[0].source, sc.tables[0].csv], [null, null]);
  // 맞지 않는 값은 읽기에 적는다
  assert.match(await aiText(w), /- age "Age" \(number\): 1 number from 31 to 31, sum 31, mean 31; 1 not a number \(first at row 1\)/);
  // 행 조각: 열이 많으면 조각 하나의 행이 준다
  const cols = Array.from({ length: 50 }, (_, k) => ({ key: `c${k}`, name: `C${k}`, type: 'number' }));
  const rows = Array.from({ length: 450 }, (_, i) => cols.map((_, k) => i * k));
  ok(await send(w, [{ op: 'table.add', input: { name: 'Wide', columns: cols, rows } }]));
  const parts = Object.values((await snapOf(w)).records).filter((x) => x.type === 'rows' && (x.content as { table: string }).table === 'tb2');
  assert.equal(rowsPerPart(50), 100);
  assert.deepEqual(parts.map((x) => (x.content as { part: number; rows: unknown[] }).rows.length).sort((a, b) => b - a), [100, 100, 100, 100, 50]);
  assert.deepEqual((await screen(w)).tables[1].rows, rows, '조각을 이어 붙이면 준 행 그대로다');
  // 거절
  const bad = async (input: Record<string, unknown>, re: RegExp) => assert.match(fail(await send(w, [{ op: 'table.add', input }]), 'INVALID_INPUT').summary, re);
  await bad({ columns: ['a'] }, /name is required/);
  await bad({ name: 'X' }, /columns is a list of 1 to 100 columns/);
  await bad({ name: 'X', columns: Array.from({ length: MAX_COLUMNS + 1 }, (_, k) => `c${k}`) }, /columns has 101 columns\. A table has at most 100/);
  await bad({ name: 'X', columns: ['a', 'a'] }, /Two columns are named "a"/);
  await bad({ name: 'X', columns: [{ key: 'a b', name: 'A' }] }, /key of columns\[0\] has English letters, digits, _ and -/);
  await bad({ name: 'X', columns: [{ name: 'A', kind: 'number' }] }, /Fields columns\[0\] does not know: kind\. Fields it takes: key, name, type, unit/);
  await bad({ name: 'X', columns: ['a', 'b'], rows: [[1, 2, 3]] }, /row 0 has 3 values but the table has 2 columns/);
  await bad({ name: 'X', columns: ['a'], rows: [{ b: 1 }] }, /row 0 has a field "b" that is not a column/);
  await bad({ name: 'X', columns: ['a'], rows: [[{ v: 1 }]] }, /row 0, column a is a number, text, true or false, or null for an empty cell/);
  await bad({ name: 'X', columns: ['a'], rows: [['x'.repeat(2001)]] }, /row 0, column a is text longer than 2000 characters/);
  await bad({ name: 'X', columns: ['a'], rows: [[1]], csv: 'a\n1' }, /table\.add takes rows \(a list of rows\) or csv \(CSV text with a header line\), one of the two/);
  await bad({ name: 'X', columns: ['a'], rowz: [] }, /Fields table\.add does not know: rowz/);
});

test('table.csv: 머리로 열을 만들고 종류를 짐작하며, columns 로 고쳐 쓰고, 틀린 CSV 는 줄 번호와 함께 거절한다', async () => {
  const w = await blank();
  const r = ok(await w.apply(w.ai, w.first, [
    { op: 'table.csv', input: { name: 'Survey', csv: '﻿Answer;Count;Share;Asked on;Zip\r\n"Yes; sure";1.234;true;2026-03-05;007\r\nNo;17;false;2026-03-06;010\r\n', columns: { Count: { key: 'count', unit: 'people' }, Zip: 'text', Share: 'text' } } },
  ]));
  assert.equal(r.summary, 'Added table "Survey" with 5 columns (answer "Answer", count "Count", share "Share", asked_on "Asked on", zip "Zip") and 2 rows from CSV (columns: answer text, count number, share text, asked_on date, zip text).');
  const t = (await screen(w)).tables[0];
  assert.deepEqual(t.rows, [['Yes; sure', 1.234, 'true', '2026-03-05', '007'], ['No', 17, 'false', '2026-03-06', '010']]);
  assert.equal(t.columns[1].unit, 'people');
  const bad = async (input: Record<string, unknown>, re: RegExp) => assert.match(fail(await send(w, [{ op: 'table.csv', input: { name: 'X', ...input } }]), 'INVALID_INPUT').summary, re);
  await bad({ csv: 'a,,c\n1,2,3' }, /The header of csv has an empty name \(column 2\)/);
  await bad({ csv: 'a,b\n1,2\n1,2,3' }, /csv: line 3 has 3 values but the header has 2/);
  await bad({ csv: 'a,b\n1,2', columns: { c: 'number' } }, /columns names "c", which are not in the CSV header: "a", "b"/);
  await bad({ csv: 'a,b\n1,2', columns: ['a'] }, /columns of table\.csv is an object from a header name to a type/);
  await bad({ csv: `a\n${'1\n'.repeat(MAX_CSV_CHARS / 2)}` }, /One operation takes at most 1,000,000/);
});

test('table.set: 이름, 메모, 열(같은 key 는 값을 이어받고 새 key 는 비며 뺀 열은 값과 함께 지운다). 차트가 쓰는 열을 빼면 막는다', async () => {
  const { w } = await sales();
  const r = ok(await send(w, [{ op: 'table.set', input: { table: 'tb1', name: 'Sales 2026', note: 'Made up', columns: [{ key: 'sales', name: 'Revenue' }, { key: 'month' }, { key: 'region' }, { key: 'target', name: 'Target', type: 'number' }] } }]));
  assert.equal(r.summary, 'Changed table tb1 "Monthly sales": name "Sales 2026"; note; columns sales "Revenue", month "Month", region "Region", target "Target" (new, empty: target).');
  const t = (await screen(w)).tables[0];
  assert.deepEqual(t.columns.map((c) => `${c.key}:${c.name}:${c.type}:${c.unit}`), ['sales:Revenue:number:USD', 'month:Month:date:null', 'region:Region:text:null', 'target:Target:number:null']);
  assert.deepEqual(t.rows[0], [120, '2026-01', 'North', null]);
  // 차트가 쓰는 열(region)을 빼면 막고, 같은 요청에서 차트를 고치면 된다
  const f = fail(await send(w, [{ op: 'table.set', input: { table: 'tb1', columns: [{ key: 'month' }, { key: 'sales' }] } }]), 'INVALID_STATE', 'missing_column');
  assert.match(f.summary, /Chart ch1 "Sales by Month and Region" uses region, which table tb1 no longer has\. In the same request, change the chart with chart\.set or remove it with chart\.remove/);
  ok(await send(w, [
    { op: 'table.set', input: { table: 'tb1', columns: [{ key: 'month' }, { key: 'sales' }] } },
    { op: 'chart.set', input: { chart: 'ch1', group: null } },
    { op: 'chart.remove', input: { chart: 'ch2' } },
  ]));
  assert.deepEqual((await screen(w)).tables[0].rows[0], ['2026-01', 120]);
  assert.match(fail(await send(w, [{ op: 'table.set', input: { table: 'tb1' } }]), 'INVALID_INPUT').summary, /Give at least one of name, columns and note/);
  assert.match(fail(await send(w, [{ op: 'table.set', input: { table: 'ch1', name: 'x' } }]), 'INVALID_INPUT').summary, /ch1 given in table is a chart, not a table/);
  assert.match(fail(await send(w, [{ op: 'table.set', input: { table: 'tb9', name: 'x' } }]), 'TARGET_NOT_FOUND').summary, /Cannot find table tb9 given in table/);
});

test('table.remove: 차트가 있으면 cascade 를 받아야 지우고, 행 조각과 차트를 함께 지우며 파일은 작업에 남긴다', async () => {
  const { w } = await sales();
  const f = await addFile(w, 'a\n1\n', 'whole.csv');
  ok(await send(w, [{ op: 'source.set', input: { table: 'tb1', file: f.id, rows: 100, shown: 'the first rows' } }]));
  assert.match(fail(await send(w, [{ op: 'table.remove', input: { table: 'tb1' } }]), 'INVALID_STATE').summary, /Table tb1 "Monthly sales" has 2 charts: ch1 "Sales by Month and Region", ch2 "Stacked sales"\. Send table\.remove with cascade: true/);
  const r = ok(await send(w, [{ op: 'table.remove', input: { table: 'tb1', cascade: true } }]));
  assert.equal(r.summary, `Removed table tb1 "Monthly sales" with its 6 rows and 2 charts. Files ${f.id} stay in the work.`);
  assert.deepEqual(Object.values((await snapOf(w)).records).filter((x) => x.type !== 'instance'), []);
});

test('행 조작: rows.set, rows.append, rows.update, rows.remove. 바뀐 조각만 다시 쓴다', async () => {
  const { w } = await sales();
  assert.equal(ok(await send(w, [{ op: 'rows.append', input: { table: 'tb1', csv: 'region,sales,month\nEast,10,2026-04\n' } }])).summary, 'Appended 1 row to table tb1 "Monthly sales" as rows 6 to 6. The table has 7 rows now.');
  assert.deepEqual((await screen(w)).tables[0].rows[6], ['2026-04', 'East', 10]);
  assert.equal(ok(await send(w, [{ op: 'rows.update', input: { table: 'tb1', cells: [{ row: 6, column: 'sales', value: 12 }, { row: 6, column: 'Region', value: 'West' }, { row: 0, column: 'sales', value: null }] } }])).summary, 'Changed 3 cells in 2 rows of table tb1 "Monthly sales".');
  assert.deepEqual((await screen(w)).tables[0].rows.map((x) => x[2]), [null, 90, 150, 110, 170, 130, 12]);
  assert.equal(ok(await send(w, [{ op: 'rows.remove', input: { table: 'tb1', rows: [0, 6] } }])).summary, 'Removed 2 rows from table tb1 "Monthly sales". Rows after them move up. The table has 5 rows now.');
  assert.equal(ok(await send(w, [{ op: 'rows.remove', input: { table: 'tb1', from: 3 } }])).summary, 'Removed 2 rows from table tb1 "Monthly sales". Rows after them move up. The table has 3 rows now.');
  assert.equal(ok(await send(w, [{ op: 'rows.set', input: { table: 'tb1', rows: [{ month: '2027-01', sales: 1 }] } }])).summary, 'Replaced the rows of table tb1 "Monthly sales": 1 row. The table has 1 row now.');
  assert.deepEqual((await screen(w)).tables[0].rows, [['2027-01', null, 1]]);
  const bad = async (op: string, input: Record<string, unknown>, re: RegExp) => assert.match(fail(await send(w, [{ op, input: { table: 'tb1', ...input } }]), 'INVALID_INPUT').summary, re);
  await bad('rows.update', { cells: [{ row: 1, column: 'sales', value: 1 }] }, /row of cells\[0\] is 1, but the table has 1 row \(0 to 0\)/);
  await bad('rows.update', { cells: [{ row: 0, column: 'nope', value: 1 }] }, /column of cells\[0\] is a column key\. Got: "nope"\. Columns: month "Month", region "Region", sales "Sales"/);
  await bad('rows.update', { cells: [{ row: 0, column: 'sales' }] }, /cells\[0\] needs value \(null for an empty cell\)/);
  await bad('rows.update', { cells: [] }, /cells is a list of 1 to 5,000 items/);
  await bad('rows.remove', { rows: [0], from: 0 }, /Give rows \(a list of row numbers\) or from and to, not both/);
  await bad('rows.remove', { from: 0, to: -1 }, /to is a row number, a whole number from 0/);
  await bad('rows.append', { rows: [] }, /There are no rows to append/);
  await bad('rows.append', { csv: 'month,profit\n2026-01,3' }, /The header of csv has names that are not columns of the table: "profit"/);
  // 큰 표에서 셀 하나를 고치면 그 셀의 조각 하나만 바뀐다(지문을 다시 구하지 않는 조각은 그대로)
  const cols = Array.from({ length: 10 }, (_, k) => ({ key: `c${k}`, type: 'number' }));
  ok(await send(w, [{ op: 'table.add', input: { name: 'Big', columns: cols, rows: Array.from({ length: 2000 }, (_, i) => cols.map((_, k) => i + k)) } }]));
  const s = await snapOf(w);
  const plan = runner.call(tablePlugin, 'plan', [s, { op: 'rows.update', input: { table: 'tb2', cells: [{ row: 1234, column: 'c3', value: -1 }] } }, { tempNames: [], stepIndex: 0 }]) as { changes: Array<{ id: string; after: { part: number } }> };
  assert.deepEqual(plan.changes.map((c) => [c.after.part]), [[2]], `조각 하나(행 1000 에서 1499): ${JSON.stringify(plan.changes.map((c) => c.id))}`);
  const same = runner.call(tablePlugin, 'plan', [s, { op: 'rows.set', input: { table: 'tb2', rows: Array.from({ length: 2000 }, (_, i) => cols.map((_, k) => i + k)) } }, { tempNames: [], stepIndex: 0 }]) as { changes: unknown[] };
  assert.deepEqual(same.changes, [], '같은 행이면 바꾸는 조각이 없다');
});

test('rows.sort: 열의 종류로 정렬하고(숫자, 날짜, 글자 부호, 참과 거짓), 맞지 않는 값과 빈 칸은 어느 쪽이든 끝에 두며, 같은 값은 차례를 지킨다. 바뀐 조각만 다시 쓴다', async () => {
  // 사람은 화면에서 정렬하지 않는다. 행의 차례는 AI 가 정한다(rawdev 2026-12-05)
  const w = await blank();
  ok(await w.apply(w.ai, w.first, [{
    op: 'table.add',
    input: {
      name: 'Mixed',
      columns: [{ key: 'n', type: 'number' }, { key: 'd', type: 'date' }, { key: 't' }, { key: 'b', type: 'bool' }, { key: 'id', type: 'number' }],
      rows: [
        [10, '2026-03', 'banana', true, 0],
        ['n/a', '2026-01-15', 'Apple', false, 1],
        [2, null, 'apple', true, 2],
        [null, '2025-12', '', false, 3],
        [10, 'soon', 'Banana', null, 4],
        [-1, '2026-01', 'ä', true, 5],
      ],
    },
  }]));
  const ids = async () => (await screen(w)).tables[0].rows.map((r) => r[4]);
  const sort = async (input: Record<string, unknown>) => ok(await send(w, [{ op: 'rows.sort', input: { table: 'tb1', ...input } }])).summary;
  // 숫자: 작은 것부터. 숫자가 아닌 값(n/a)과 빈 칸은 끝에 표의 차례로 둔다. 같은 값(10)은 지금 차례를 지킨다
  assert.equal(await sort({ column: 'n' }), 'Sorted the rows of table tb1 "Mixed" by n from low to high: 6 rows moved. 1 value that is not a number and 1 empty cell stay at the end in table order. Row numbers changed, so use the new numbers in rows.update and rows.remove.');
  assert.deepEqual(await ids(), [5, 2, 0, 4, 1, 3]);
  assert.equal(await sort({ column: 'n', desc: true }), 'Sorted the rows of table tb1 "Mixed" by n from high to low: 4 rows moved. 1 value that is not a number and 1 empty cell stay at the end in table order. Row numbers changed, so use the new numbers in rows.update and rows.remove.');
  assert.deepEqual(await ids(), [0, 4, 2, 5, 1, 3], '큰 것부터여도 맞지 않는 값과 빈 칸은 끝이다');
  // 안정 정렬: 두 열로 정렬하려면 둘째 열로 먼저 정렬한다(id 큰 것부터, 그다음 n 작은 것부터면 같은 10 은 id 4 가 앞)
  await sort({ column: 'id', desc: true });
  await sort({ column: 'n' });
  assert.deepEqual(await ids(), [5, 2, 4, 0, 1, 3]);
  // 글: localeCompare 를 쓰지 않고 글자 부호로(대문자, 소문자, 그 밖의 글자 차례). 빈 글은 빈 칸이라 끝이다
  assert.match(await sort({ column: 't' }), /^Sorted the rows of table tb1 "Mixed" by t from A to Z by character code: \d+ rows moved\. 1 empty cell stays at the end in table order\./);
  assert.deepEqual(await ids(), [1, 4, 2, 0, 5, 3]);
  await sort({ column: 't', desc: true });
  assert.deepEqual(await ids(), [5, 0, 2, 4, 1, 3]);
  // 날짜: 날짜로(2026-01 은 2026-01-15 앞). ISO 날짜가 아닌 값(soon)과 빈 칸은 끝이다
  assert.match(await sort({ column: 'd', desc: true }), /^Sorted the rows of table tb1 "Mixed" by d from latest to earliest: \d+ rows moved\. 1 value that is not an ISO date and 1 empty cell stay at the end in table order\./);
  assert.deepEqual(await ids(), [0, 1, 5, 3, 4, 2]);
  await sort({ column: 'd' });
  assert.deepEqual(await ids(), [3, 5, 1, 0, 4, 2]);
  // 참과 거짓: 거짓 먼저
  assert.match(await sort({ column: 'b' }), /^Sorted the rows of table tb1 "Mixed" by b false first: /);
  assert.deepEqual(await ids(), [3, 1, 5, 0, 2, 4]);
  // 이미 그 차례면 바꾸지 않는다
  const same = ok(await send(w, [{ op: 'rows.sort', input: { table: 'tb1', column: 'b' } }]));
  assert.equal(same.summary, 'The rows of table tb1 "Mixed" are already sorted by b false first. 1 empty cell stays at the end in table order. Nothing changed.');
  assert.deepEqual(await ids(), [3, 1, 5, 0, 2, 4]);
  // 거절
  const bad = async (input: Record<string, unknown>, re: RegExp) => assert.match(fail(await send(w, [{ op: 'rows.sort', input: { table: 'tb1', ...input } }]), 'INVALID_INPUT').summary, re);
  await bad({ column: 'nope' }, /column is the key of the column to sort by\. Got: "nope"\. Columns: n, d, t, b, id/);
  await bad({}, /column is the key of the column to sort by\. Got: nothing|column is the key of the column to sort by\. Got: /);
  await bad({ column: 'n', desc: 'yes' }, /desc is true \(high to low\) or false \(low to high, the default\)\. Got: "yes"/);
  await bad({ column: 'n', by: 'n' }, /Fields rows\.sort does not know: by\. Fields it takes: table, column, desc/);
  assert.match(fail(await send(w, [{ op: 'rows.sort', input: { table: 'tb9', column: 'n' } }]), 'TARGET_NOT_FOUND').summary, /Cannot find table tb9/);
  // 행이 하나면 정렬할 것이 없다
  ok(await send(w, [{ op: 'table.add', input: { name: 'One', columns: [{ key: 'a', type: 'number' }], rows: [[1]] } }]));
  assert.equal(ok(await send(w, [{ op: 'rows.sort', input: { table: 'tb2', column: 'a' } }])).summary, 'Table tb2 "One" has 1 row, so there is nothing to sort.');
  // 큰 표: 한 조각 안의 행만 차례가 바뀌면 그 조각 하나만 다시 쓴다(행 2,000, 열 10 이면 조각마다 500 행)
  const cols = Array.from({ length: 10 }, (_, k) => ({ key: `c${k}`, type: 'number' }));
  const rows = Array.from({ length: 2000 }, (_, i) => cols.map((_, k) => (k === 0 && i >= 1000 && i < 1500 ? 2499 - i : i + k)));
  ok(await send(w, [{ op: 'table.add', input: { name: 'Big', columns: cols, rows } }]));
  const s = await snapOf(w);
  const plan = runner.call(tablePlugin, 'plan', [s, { op: 'rows.sort', input: { table: 'tb3', column: 'c0' } }, { tempNames: [], stepIndex: 0 }]) as { changes: Array<{ id: string; after: { part: number; rows: number[][] } }> };
  assert.deepEqual(plan.changes.map((c) => c.after.part), [2], `조각 하나(행 1000 에서 1499): ${JSON.stringify(plan.changes.map((c) => c.id))}`);
  assert.deepEqual(plan.changes[0].after.rows.slice(0, 2).map((r) => r[0]), [1000, 1001]);
});

test('source.set 과 source.clear: 큰 데이터의 전체 파일과 보이는 부분을 적고, 읽기와 화면 데이터에 "Showing ... of ... rows" 를 싣는다', async () => {
  const { w } = await sales();
  const f = await addFile(w, `month,region,sales\n${'2026-01,North,1\n'.repeat(50)}`, 'all sales.csv');
  const r = ok(await send(w, [{ op: 'source.set', input: { table: 'tb1', file: f.id, rows: 2340112, shown: 'every 1,000th row' } }]));
  assert.match(r.summary, new RegExp(`^Table tb1 "Monthly sales" now shows 6 of 2,340,112 rows of ${f.id} \\("all sales\\.csv", [\\d.]+ (bytes|KB)\\): every 1,000th row\\.$`));
  const text = await aiText(w);
  assert.match(text, new RegExp(`Whole data: file ${f.id} \\("all sales\\.csv", [^)]*text/csv[^)]*\\), 2,340,112 rows\\. This table shows only 6 of them, chosen as: every 1,000th row\\. Tell the person that the screen shows a part when it matters\\.`));
  const t = (await screen(w)).tables[0];
  assert.deepEqual({ ...t.source, bytes: typeof t.source!.bytes }, { file: f.id, rows: 2340112, shown: 'every 1,000th row', fileName: 'all sales.csv', bytes: 'number', missing: false });
  // 선택 설명과 차트 그림에도 보이는 부분을 적는다
  assert.match((await describeSel(w, { rows: [0] })).text, /The table holds only part of the whole data \(Showing 6 of 2,340,112 rows: every 1,000th row; whole data in file-\d+\)/);
  assert.match(callExtra('renderOutput', [await snapOf(w), { format: 'svg', view: { chart: 'ch1' } }]).content, /Showing 6 of 2,340,112 rows: every 1,000th row/);
  // 거절
  const bad = async (input: Record<string, unknown>, code: string, re: RegExp) => assert.match(fail(await send(w, [{ op: 'source.set', input: { table: 'tb1', file: f.id, rows: 10, shown: 'x', ...input } }]), code).summary, re);
  await bad({ file: 'f1' }, 'INVALID_INPUT', /file is the id of a work file such as file-7\. Got: "f1"/);
  await bad({ file: 'file-99' }, 'TARGET_NOT_FOUND', /file-99 is not a file of this work\. Write the CSV file inside this screen's folder \(screen_folder\.full_path in describe_document\), add it with add_file/);
  await bad({ rows: 3 }, 'INVALID_INPUT', /rows \(3\) is fewer than the rows already in the table \(6\)/);
  await bad({ rows: 1.5 }, 'INVALID_INPUT', /rows is the number of data rows in the whole file/);
  await bad({ shown: '' }, 'INVALID_INPUT', /shown is how you chose the rows in the table, in plain English/);
  await bad({ shown: 'x'.repeat(301) }, 'INVALID_INPUT', /shown is longer than 300 characters/);
  const png = await addFile(w, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4d80000000049454e44ae426082', 'hex'), 'dot.png');
  await bad({ file: png.id }, 'INVALID_INPUT', /is a picture, not a CSV file/);
  // CSV 가 아닌 이름의 파일은 받되 알린다
  const txt = await addFile(w, 'a b c', 'notes.md');
  assert.match(ok(await send(w, [{ op: 'source.set', input: { table: 'tb1', file: txt.id, rows: 10, shown: 'all rows' } }])).summary, /Note: its media type is text\/markdown[^,]*, so check that it is the CSV file you meant\./);
  assert.equal(ok(await send(w, [{ op: 'source.clear', input: { table: 'tb1' } }])).summary, `Table tb1 "Monthly sales" no longer points to a whole data file. File ${txt.id} stays in the work.`);
  assert.equal(ok(await send(w, [{ op: 'source.clear', input: { table: 'tb1' } }])).summary, 'Table tb1 "Monthly sales" has no whole data file.');
  assert.equal((await screen(w)).tables[0].source, null);
});

test('csv.set: 화면이 만든 CSV 를 지문과 함께 달고, 표가 바뀌면 옛 것이라고 적으며, file: null 로 뗀다', async () => {
  const { w } = await sales();
  const before = (await screen(w)).tables[0];
  const f = await addFile(w, tcCsv(before.columns as TcColumn[], before.rows as Cell[][]), 'Monthly sales.csv');
  assert.equal(ok(await send(w, [{ op: 'csv.set', input: { table: 'tb1', file: f.id, digest: before.digest } }])).summary, `Linked CSV ${f.id} to table tb1 "Monthly sales". It matches the current table.`);
  assert.match(await aiText(w), new RegExp(`CSV file saved by the person: ${f.id} "Monthly sales\\.csv", up to date with the table\\.`));
  assert.deepEqual((await screen(w)).tables[0].csv, { file: f.id, digest: before.digest, fileName: 'Monthly sales.csv' });
  assert.match(ok(await send(w, [{ op: 'rows.update', input: { table: 'tb1', cells: [{ row: 0, column: 'sales', value: 1 }] } }])).summary, /The CSV file the person saved is now out of date/);
  assert.match(await aiText(w), /out of date \(the table changed after it was saved\)/);
  assert.notEqual((await screen(w)).tables[0].digest, before.digest);
  assert.match(fail(await send(w, [{ op: 'csv.set', input: { table: 'tb1', file: f.id, digest: 'XYZ' } }]), 'INVALID_INPUT').summary, /digest is the digest of the table when the CSV was made: 8 lowercase hex digits/);
  assert.match(ok(await send(w, [{ op: 'csv.set', input: { table: 'tb1', file: f.id, digest: before.digest } }])).summary, /It was made from an older version of the table, so it is out of date\./);
  assert.equal(ok(await send(w, [{ op: 'csv.set', input: { table: 'tb1', file: null } }])).summary, `Removed the CSV link of table tb1 "Monthly sales". File ${f.id} stays in the work.`);
  assert.equal((await screen(w)).tables[0].csv, null);
});

test('다른 화면의 파일(rawdev 2026-12-04): 다른 인스턴스가 가리키는 작업의 파일 id 를 source.set 으로 가리키면, 이 화면에서 그 파일을 내려받을 수 있다', async () => {
  const w = await blank();
  const files = new WorkFiles(w.engine, w.reads);
  // p1(다른 화면)이 질의 결과를 CSV 파일로 작업에 넣고 가리킨다
  const data = `region,sales\n${Array.from({ length: 40 }, (_, i) => `R${i},${i * 10}`).join('\n')}\n`;
  const f = await addFile(w, data, 'query result.csv');
  ok(await w.apply(w.ai, w.first, [{ op: 'table.add', as: '$q', input: { name: 'Query', columns: ['region', { name: 'sales', type: 'number' }] } }, { op: 'source.set', input: { table: '$q', file: f.id, rows: 40, shown: 'none yet' } }]));
  // 두 번째 표 화면 p2 를 더하고 옮긴다
  const sw = new Switches(w.engine);
  let n = 0;
  const added = ok(await w.engine.addInstance(w.ai, { requestId: `x${(n += 1)}`, base: await w.latest(), package: 'aic.table', title: 'Charts' })) as OperationOk & { instance: RecordId };
  assert.equal(added.instance, 'p2');
  // p2 는 아직 그 파일을 가리키지 않으므로 내려받지 못한다
  await assert.rejects(files.download(w.human, f.id, 'p2', 'x.csv'), (e: unknown) => e instanceof AicError && e.reason === 'file_not_used');
  const p = (await sw.propose(w.ai, { requestId: `x${(n += 1)}`, base: await w.latest(), to: 'p2' })) as SwitchOk;
  assert.equal(p.ok, true, JSON.stringify(p));
  const moved = (await sw.act(w.human, { requestId: `x${(n += 1)}`, base: await w.latest(), proposal: p.proposal!.id, action: 'agree' })) as SwitchOk;
  assert.equal(moved.ok && moved.switched, true, JSON.stringify(moved));
  // p2 의 표가 p1 이 넣은 파일을 가리킨다(이 화면이 올린 파일이 아니어도 된다)
  const r = ok(await w.apply(w.ai, await w.latest(), [
    { op: 'table.add', as: '$t', input: { name: 'Top regions', columns: ['region', { name: 'sales', type: 'number' }], rows: [['R39', 390], ['R38', 380]] } },
    { op: 'source.set', input: { table: '$t', file: f.id, rows: 40, shown: 'the 2 regions with the highest sales' } },
    { op: 'chart.add', input: { table: '$t', kind: 'hbar', x: 'region', y: 'sales' } },
  ], { instance: 'p2' }));
  assert.match(r.summary, new RegExp(`now shows 2 of 40 rows of ${f.id} \\("query result\\.csv"`));
  const read = await w.reads.readConcept(w.ai, null, 'p2', { forScreen: true });
  const t = (read.body as ScreenJson).tables[0];
  assert.deepEqual([t.source!.file, t.source!.fileName, t.source!.missing], [f.id, 'query result.csv', false]);
  // 화면의 [CSV 저장](downloadFile)이 그 파일을 원본 그대로 받는다
  const got = await files.download(w.human, f.id, 'p2', 'Top regions.csv');
  assert.equal(got.fileName, 'Top regions.csv');
  assert.equal(Buffer.from(got.body as Buffer).toString('utf8'), data);
  // p2 의 다른 표는 p1 의 표를 보지 않는다(인스턴스마다 따로다)
  assert.deepEqual((read.body as ScreenJson).tables.map((x) => x.name), ['Top regions']);
});

test('chart.add, chart.set, chart.order, chart.remove 와 종류마다의 거절', async () => {
  const { w } = await sales();
  ok(await send(w, [{ op: 'table.add', input: { name: 'Shops', columns: [{ key: 'shop' }, { key: 'price', type: 'number' }, { key: 'units', type: 'number' }, { key: 'size', type: 'number' }], rows: [['A', 1, 10, 3], ['B', 2, 8, 5]] } }]));
  const r = ok(await send(w, [
    { op: 'chart.add', input: { table: 'tb2', kind: 'Doughnut', x: 'shop', y: 'units', title: 'Units', colors: ['#112233', '#abcdef'] } },
    { op: 'chart.add', input: { table: 'tb2', kind: 'bubble', x: 'price', y: ['units'], size: 'size', after: null } },
  ]));
  // 이름 없이 제목만 주면 목록의 이름은 제목이다(rawdev 2026-12-05). 제목도 없으면 열에서 만든다
  assert.equal(r.summary, 'Added donut chart "Units" of table tb2 "Shops" at the end. Added bubble chart "units vs price" of table tb2 "Shops" first.');
  assert.deepEqual((await screen(w)).charts.filter((c) => c.table === 'tb2').map((c) => [c.id, c.name, c.title]), [['ch4', 'units vs price', null], ['ch3', 'Units', 'Units']]);
  const order = async () => (await screen(w)).charts.map((c) => c.id);
  assert.deepEqual(await order(), ['ch4', 'ch1', 'ch2', 'ch3']);
  assert.deepEqual((await screen(w)).charts.find((c) => c.id === 'ch3')!.colors, ['#112233', '#ABCDEF']);
  ok(await send(w, [{ op: 'chart.order', input: { chart: 'ch4', after: 'ch2' } }]));
  assert.deepEqual(await order(), ['ch1', 'ch2', 'ch4', 'ch3']);
  ok(await send(w, [{ op: 'chart.order', input: { chart: 'ch3' } }]));
  assert.deepEqual(await order(), ['ch3', 'ch1', 'ch2', 'ch4']);
  // chart.set 의 제목: AI 가 이름을 따로 정하지 않은 차트(이름이 제목이거나 열에서 만든 것)는 새 제목을 이름으로 따른다. 정한 이름은 그대로다
  const names = async () => Object.fromEntries((await screen(w)).charts.map((c) => [c.id, [c.name, c.title]]));
  assert.equal(ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch3', title: 'Units sold' } }])).summary, 'Changed chart ch3 "Units": title (now named "Units sold").');
  assert.equal(ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch4', title: 'Price and units' } }])).summary, 'Changed chart ch4 "units vs price": title (now named "Price and units").');
  assert.equal(ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch2', title: 'Sales stacked by region' } }])).summary, 'Changed chart ch2 "Stacked sales": title.');
  assert.deepEqual([(await names()).ch3, (await names()).ch4, (await names()).ch2], [['Units sold', 'Units sold'], ['Price and units', 'Price and units'], ['Stacked sales', 'Sales stacked by region']]);
  // 제목을 지우면 열에서 만든 이름으로 돌아가고, 이름과 제목을 함께 주면 준 이름이다
  assert.equal(ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch3', title: null } }])).summary, 'Changed chart ch3 "Units sold": title (now named "units by shop").');
  ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch4', title: 'Bubbles', name: 'My bubbles' } }]));
  assert.deepEqual([(await names()).ch3, (await names()).ch4], [['units by shop', null], ['My bubbles', 'Bubbles']]);
  // chart.set: 다른 표로 옮기려면 열이 맞아야 한다
  assert.match(fail(await send(w, [{ op: 'chart.set', input: { chart: 'ch1', table: 'tb2' } }]), 'INVALID_INPUT').summary, /x month is not a column of the table\. Columns: shop, price, units, size/);
  assert.equal(ok(await send(w, [{ op: 'chart.set', input: { chart: 'ch1', table: 'tb2', kind: 'scatter', x: 'price', y: 'units', group: null, xLabel: 'Price' } }])).summary, 'Changed chart ch1 "Sales by Month and Region": table, kind, x, y, group, xLabel.');
  assert.equal(ok(await send(w, [{ op: 'chart.remove', input: { chart: 'ch1' } }])).summary, 'Removed chart ch1 "Sales by Month and Region".');
  const bad = async (input: Record<string, unknown>, re: RegExp) => assert.match(fail(await send(w, [{ op: 'chart.add', input: { table: 'tb2', kind: 'bar', x: 'shop', y: 'units', ...input } }]), 'INVALID_INPUT').summary, re);
  await bad({ kind: 'histogram' }, /kind is one of bar, hbar, line, area, pie, donut, scatter, bubble[\s\S]*Histograms, heat maps and bar-and-line combinations are not in this version/);
  await bad({ y: 'shop' }, /y column shop is text\. The values of a chart come from number columns/);
  await bad({ y: [] }, /y is a column key, or a list of 1 to 8 column keys/);
  await bad({ y: ['units', 'units'] }, /y names a column twice/);
  await bad({ kind: 'pie', y: ['units', 'price'] }, /A pie chart takes one y column/);
  await bad({ kind: 'pie', group: 'shop' }, /group cannot be the x column|A pie chart has no group/);
  await bad({ kind: 'scatter' }, /x of a scatter chart is a number or date column\. shop is text/);
  await bad({ kind: 'bubble', x: 'price' }, /A bubble chart needs size/);
  await bad({ size: 'size' }, /size is only for a bubble chart/);
  await bad({ kind: 'line', stacked: true }, /A line chart cannot be stacked\. Use area or bar to stack/);
  await bad({ colors: ['red'] }, /colors is a list of 1 to 24 colors like "#0072B2"/);
  await bad({ x: 'nope' }, /x is a column key of the table\. Got: "nope"\. Columns: shop, price, units, size/);
  await bad({ title: 'two\nlines' }, /title is one line of text/);
  assert.match(fail(await send(w, [{ op: 'chart.add', input: { table: 'tb2', kind: 'bar', y: 'units' } }]), 'INVALID_INPUT').summary, /Missing: x/);
  assert.match(fail(await send(w, [{ op: 'chart.order', input: { chart: 'ch2', after: 'ch2' } }]), 'INVALID_INPUT').summary, /cannot be ch2 itself/);
});

test('validate: 표, 차트, 행, 셀의 한도와 지운 표를 가리키는 차트를 까닭과 함께 막는다', async () => {
  const w = await blank();
  const tables = Array.from({ length: MAX_TABLES }, (_, i) => ({ op: 'table.add', input: { name: `T${i}`, columns: ['a'] } }));
  ok(await w.apply(w.ai, w.first, tables));
  assert.match(JSON.stringify(fail(await send(w, [{ op: 'table.add', input: { name: 'One more', columns: ['a'] } }]), 'INVALID_STATE', 'too_many_tables')), /There can be at most 20 tables on this screen \(there are 21\)/);
  ok(await send(w, [{ op: 'rows.set', input: { table: 'tb1', rows: Array.from({ length: MAX_ROWS }, (_, i) => [i]) } }]));
  // 행을 더해 5,000 을 넘기면 검사가 막는다(조작 하나의 행은 조작이 이미 막는다)
  assert.match(JSON.stringify(fail(await send(w, [{ op: 'rows.append', input: { table: 'tb1', rows: [[1]] } }]), 'INVALID_STATE', 'too_many_rows')), /Table tb1 has 5,001 rows\. A table has at most 5,000/);
  // 셀: 열 100 개 표 두 개면 20만을 넘는다
  const wide = Array.from({ length: MAX_COLUMNS }, (_, k) => ({ key: `c${k}`, type: 'number' }));
  const w2 = await blank();
  ok(await w2.apply(w2.ai, w2.first, [{ op: 'table.add', input: { name: 'A', columns: wide, rows: Array.from({ length: 1500 }, () => wide.map(() => 1)) } }]));
  assert.match(JSON.stringify(fail(await send(w2, [{ op: 'table.add', input: { name: 'B', columns: wide, rows: Array.from({ length: 600 }, () => wide.map(() => 1)) } }]), 'INVALID_STATE', 'too_many_cells')), /The tables on this screen have 210,000 cells in all \(rows times columns\)\. A screen has at most 200,000/);
  assert.equal(MAX_CELLS, 200000);
  // 차트 수
  const w3 = await blank();
  ok(await w3.apply(w3.ai, w3.first, [{ op: 'table.add', as: '$a', input: { name: 'A', columns: ['x', { key: 'y', type: 'number' }] } }, ...Array.from({ length: MAX_CHARTS }, () => ({ op: 'chart.add', input: { table: '$a', kind: 'bar', x: 'x', y: 'y' } }))]));
  assert.match(JSON.stringify(fail(await send(w3, [{ op: 'chart.add', input: { table: 'tb1', kind: 'bar', x: 'x', y: 'y' } }]), 'INVALID_STATE', 'too_many_charts')), /There can be at most 40 charts on this screen \(there are 41\)/);
  // 지운 표를 가리키는 행 조각이나 차트
  const s = await snapOf(w3);
  const v = runner.call(tablePlugin, 'validate', [{ records: Object.fromEntries(Object.entries(s.records).filter(([id]) => id !== 'tb1')) }, ['tb1']]) as Array<{ code: string; message: string }>;
  assert.ok(v.some((x) => x.code === 'dangling_ref' && /belong to removed table tb1/.test(x.message)), JSON.stringify(v.slice(0, 2)));
});

// --- 읽기 ---

test('읽기: 표마다 열의 요약(수와 범위와 합과 평균, 흔한 값), 처음 20 행의 CSV, 차트마다 그린 것과 그리지 않은 것. 범위를 주면 그 표만', async () => {
  const { w } = await sales();
  ok(await send(w, [{ op: 'rows.append', input: { table: 'tb1', rows: [['2026-03', 'North', 5]] } }]));
  const text = await aiText(w);
  assert.match(text, /^Table & Chart: 1 table, 2 charts\. Rows are numbered from 0 in table order\./m);
  assert.match(text, /Table tb1 "Monthly sales": 3 columns, 7 rows\.\nColumns:\n- month "Month" \(date\): 7 dates from 2026-01 to 2026-03\n- region "Region" \(text\): 2 different values; most common: "North" 4, "South" 3\n- sales "Sales" \(number, USD\): 7 numbers from 5 to 170, sum 775, mean 110\.7\nAll 7 rows:\n#,month,region,sales\n0,2026-01,North,120/);
  assert.match(text, /- ch1 "Sales by Month and Region": line chart of tb1, x month, y sales, one series per value of region\. 2 series, 7 points\./);
  assert.match(text, /- ch2 "Stacked sales": bar chart of tb1, x month, y sales, one series per value of region, stacked\. 2 series, 6 points\. Not drawn: 1 repeat an x value in the same series \(only the first is drawn; combine them if they should add up\)\./);
  // 내 변경에는 별표가 붙는다
  assert.match((await w.reads.readConcept(w.ai, null)).text, /Table tb1 "Monthly sales" \*:/);
  // 범위: 차트 id 도 그 표를 읽는다
  const scoped = await w.reads.readConcept(w.ai, { target: 'ch2' });
  assert.match(scoped.text, /Table tb1 "Monthly sales"/);
  assert.match(scoped.text, /Read chart ch2/);
  await assert.rejects(w.reads.readConcept(w.ai, { target: 'zz9' }), (e: unknown) => e instanceof AicError && e.code === 'TARGET_NOT_FOUND' && /Cannot find scope "zz9"/.test(e.message));
});

test('선택 설명: 셀(열마다 요약), 행(CSV 와 숫자 열의 요약), 열, 차트의 막대와 점과 조각, 계열, 여러 종류를 함께 고른 것, 지워진 것', async () => {
  const { w } = await sales();
  const a = await describeSel(w, { cells: [{ row: 0, column: 'sales' }, { row: 2, column: 'sales' }, { row: 1, column: 'region' }] });
  assert.match(a.text, /^Selected in table tb1 "Monthly sales" \(6 rows, columns month, region, sales\)\./);
  assert.match(a.text, /Selected 3 cells:\n- row 0, sales "Sales": 120\n- row 2, sales "Sales": 150\n- row 1, region "Region": "South"\nSummary of the selected cells of sales "Sales": 2 numbers from 120 to 150, sum 270, mean 135\./);
  assert.match(a.text, /Change the table with rows\.update, rows\.set or table\.set, sort it with rows\.sort, and the chart with chart\.set\. The person cannot edit, sort or filter on the screen; row numbers are table rows from 0\.$/);
  assert.doesNotMatch(a.text, /several things together|On the screen the person had/, '한 종류만이면 함께 고른 줄이 없고, 사람의 보기(view)는 없어졌다');
  assert.deepEqual(a.targets, ['tb1']);
  // 0.1.0 화면이 보내던 view 가 남은 선택에 있어도 오류로 하지 않고 읽지 않는다
  const old = await describeSel(w, { cells: [{ row: 0, column: 'sales' }, { row: 2, column: 'sales' }, { row: 1, column: 'region' }], view: { sort: { column: 'sales', desc: true }, filter: 'n' } });
  assert.equal(old.error, undefined);
  assert.equal(old.text, a.text);
  assert.equal((await describeSel(w, { rows: [0], view: 'anything' })).error, undefined);
  // 여러 종류를 함께 고른 것(rawdev 2026-12-05): 무엇을 함께 골랐는지 먼저 한 줄로 알리고, 모든 부분을 적는다. 막대, 점, 조각은 차트의 종류를 따른다
  const mix = await describeSel(w, { chart: 'ch2', cells: [{ row: 0, column: 'sales' }, { row: 1, column: 'sales' }, { row: 2, column: 'region' }], rows: [4], marks: [{ series: 'North', row: 0 }, { series: 'South', row: 1 }] });
  assert.match(mix.text, /\nThe person selected several things together: 3 cells, 1 row, 2 bars\. Each part is below; read them together\.\n/);
  assert.match(mix.text, /Selected 3 cells:\n- row 0, sales "Sales": 120\n- row 1, sales "Sales": 90\n- row 2, region "Region": "North"\n/);
  assert.match(mix.text, /Selected 1 row:\n#,month,region,sales\n4,2026-03,North,170\n/);
  assert.match(mix.text, /In chart ch2 "Stacked sales" \(bar, x month, y sales, one series per value of region\):\n- bar of series "North": x "2026-01", y 120 \(row 0\)\n- bar of series "South": x "2026-01", y 90 \(row 1\)/);
  assert.deepEqual(mix.targets, ['tb1', 'ch2']);
  const mix2 = await describeSel(w, { chart: 'ch1', columns: ['sales'], marks: [{ series: 'North', row: 0 }], series: ['South'] });
  assert.match(mix2.text, /The person selected several things together: 1 column, 1 point, 1 series\./);
  assert.match(mix2.text, /Selected column sales "Sales"[\s\S]*- point of series "North": x "2026-01", y 120 \(row 0\)\n- series "South" \(column sales where region is "South"\)/);
  assert.match((await describeSel(w, { cells: [{ row: 0, column: 'month' }, { row: 1, column: 'month' }], columns: ['region', 'sales'] })).text, /several things together: 2 cells, 2 columns\./);
  const b = await describeSel(w, { rows: [3, 1] });
  assert.match(b.text, /Selected 2 rows:\n#,month,region,sales\n1,2026-01,South,90\n3,2026-02,South,110\nNumber columns over the selected rows:\n- sales "Sales": 2 numbers from 90 to 110, sum 200, mean 100/);
  const c = await describeSel(w, { columns: ['sales', 'gone'], labels: { gone: 'Old column' } });
  assert.match(c.text, /Selected column sales "Sales" \(number, USD\): 6 numbers from 90 to 170, sum 770, mean 128\.3\./);
  assert.match(c.text, /The selected column gone "Old column" no longer exists\./);
  const d = await describeSel(w, { chart: 'ch1', marks: [{ series: 'North', row: 2 }, { series: 'South', row: 2 }] });
  assert.match(d.text, /In chart ch1 "Sales by Month and Region" \(line, x month, y sales, one series per value of region\):\n- point of series "North": x "2026-02", y 150 \(row 2\)\n- South at row 2: not drawn any more/);
  assert.deepEqual(d.targets, ['tb1', 'ch1']);
  const e = await describeSel(w, { chart: 'ch2', series: ['South'] });
  assert.match(e.text, /- series "South" \(column sales where region is "South"\): 3 points, from 90 to 130, sum 330, mean 110/);
  assert.match((await describeSel(w, { chart: 'ch2' })).text, /- the whole chart/);
  assert.match((await describeSel(w, {})).text, /The person selected the whole table\./);
  // 원의 조각은 전체에서의 몫을 적는다
  ok(await send(w, [{ op: 'chart.add', input: { table: 'tb1', kind: 'pie', x: 'region', y: 'sales' } }]));
  assert.match((await describeSel(w, { chart: 'ch3', marks: [{ series: 'sales', row: 0 }] })).text, /- slice of series "Sales": x "North", y 120 \(15\.6% of the whole\) \(row 0\)/);
  // 지워진 것
  assert.match((await describeSel(w, { rows: [9] })).text, /Rows 9 no longer exist \(the table has 6 rows now\)\./);
  ok(await send(w, [{ op: 'chart.remove', input: { chart: 'ch1' } }]));
  const g = await describeSel(w, { chart: 'ch1', labels: { ch1: 'Old chart' } }, 'h9');
  assert.match(g.text, /The selected chart \(ch1\) "Old chart" has since been removed\./);
  assert.deepEqual(g.gone, ['ch1']);
  ok(await send(w, [{ op: 'table.remove', input: { table: 'tb1', cascade: true } }]));
  const h = await describeSel(w, { rev: 'h2', labels: { tb1: 'Monthly sales' } }, 'h5');
  assert.match(h.text, /^Selected at h2\. Things have changed since then \(now h5\)\. The values below are the current ones\.\nThe selected table \(tb1\) "Monthly sales" has since been removed\./);
  assert.deepEqual(h.gone, ['tb1']);
  // 틀린 선택 내용
  const bad = async (sel: Record<string, unknown>, re: RegExp) => {
    const r = callExtra('describeSelection', [await snapOf(w), { selection: sel, redrawn: null }]);
    assert.equal(r.error, 'INVALID_INPUT');
    assert.match(r.summary, re);
  };
  await bad({ kind: 'aic.sfx/selection-1', table: 'tb1' }, /The selection kind is not aic\.table\/selection-1/);
  await bad({ kind: 'aic.table/selection-1' }, /The selection needs table/);
  await bad({ kind: 'aic.table/selection-1', table: 'tb1', rows: [-1] }, /rows of a selection is a list of row numbers/);
  await bad({ kind: 'aic.table/selection-1', table: 'tb1', marks: [{ series: 's' }] }, /marks of a selection is a list of \{ series, row \}/);
});

// --- 출력 ---

test('출력 svg: 보기 없이는 차트 모두를 위아래로, 보기 { chart } 면 그 차트만(투명 바탕도). 표 보기와 png 는 거절하고 같은 상태면 같은 그림이다', async () => {
  const { w } = await sales();
  const s = await snapOf(w);
  const all = callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]);
  assert.equal(all.ok, true);
  assert.equal(all.fileName, 'charts.svg');
  assert.match(all.mediaType, /^image\/svg\+xml/);
  assert.deepEqual(all.basis, { revision: 'h2', charts: ['ch1', 'ch2'], left: 0, meta: 'aic.table 0.4.2; revision h2' });
  assert.match(all.content, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 800 960" width="800" height="960"><svg y="0" viewBox="0 0 800 480"[\s\S]*<svg y="480" viewBox="0 0 800 480"/);
  assert.ok(checkDeterministic(() => callExtra('renderOutput', [s, { format: 'svg', revision: 'h2' }]), JSON.stringify));
  const one = callExtra('renderOutput', [s, { format: 'svg', view: { chart: 'ch2' } }]);
  assert.equal(one.fileName, 'stacked-sales.svg');
  assert.deepEqual([one.basis.chart, one.basis.table, one.basis.background], ['ch2', 'tb1', 'white']);
  assert.match(one.content, /<text[^>]*>Stacked sales<\/text>/);
  const clear = callExtra('renderOutput', [s, { format: 'svg', view: { chart: 'ch2', background: 'none' } }]);
  assert.equal(clear.fileName, 'stacked-sales-transparent.svg');
  assert.doesNotMatch(clear.content, /<rect x="0" y="0" width="800" height="480" fill="#ffffff"\/>/);
  const err = (view: unknown, code: string, re: RegExp) => {
    const r = callExtra('renderOutput', [s, { format: 'svg', view }]);
    assert.equal(r.error, code, JSON.stringify(r));
    assert.match(r.summary, re);
  };
  err({ table: 'tb1' }, 'INVALID_INPUT', /A table view is for read_content[\s\S]*such as \{ "chart": "ch1" \}/);
  err({ chart: 'ch9' }, 'TARGET_NOT_FOUND', /There is no chart ch9\. Charts: ch1 "Sales by Month and Region", ch2 "Stacked sales"/);
  err({ chart: 'ch1', background: 'black' }, 'INVALID_INPUT', /background is "white" or "none"/);
  err({ chart: 'ch1', offset: 1 }, 'INVALID_INPUT', /offset and limit go with table/);
  err({ Chart: 'ch1' }, 'INVALID_INPUT', /The view does not know: Chart/);
  err('ch1', 'INVALID_INPUT', /The view is an object like \{ "chart": "ch1" \}/);
  assert.equal(callExtra('renderOutput', [s, { format: 'png' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.equal(callExtra('renderOutput', [s, { format: 'html' }]).error, 'UNSUPPORTED_CAPABILITY');
  assert.match(callExtra('renderOutput', [{ records: {} }, { format: 'svg' }]).summary, /There are no tables or charts yet/);

  // 실제 코어의 그림 읽기: 보기 조건을 describe().views 에서 읽고, 바탕을 칠한 PNG 를 낸다
  const views = pluginViews(w.engine, tablePlugin);
  assert.deepEqual(views.map((x) => Object.keys(x.input)), [['chart', 'background'], ['table', 'offset', 'limit']]);
  const screens = new ConceptScreens(w.engine, w.reads);
  const seen = await screens.readImage(w.ai, { size: 400, view: { chart: 'ch1' } });
  assert.ok(seen.text.includes('view {"chart":"ch1"}'), seen.text);
  assert.equal(seen.png.width, 400);
  assert.deepEqual(decodePng(seen.png.bytes).rgba(1, 1), [255, 255, 255, 255]);
  await assert.rejects(screens.readImage(w.ai, { view: { chart: 'ch9' } }), (e: unknown) => e instanceof AicError && e.code === 'TARGET_NOT_FOUND');
});

test('내용 읽기(read_content): 보기 없이는 글과 차트 그림들, 보기 { table, offset, limit } 는 행의 CSV, 보기 { chart } 는 쓴 값과 그림', async () => {
  const { w } = await sales();
  const s = await snapOf(w);
  const all = callExtra('readContent', [s, { revision: 'h2' }]);
  assert.deepEqual(all.parts.map((p: { type: string }) => p.type), ['text', 'svg', 'svg']);
  assert.match(all.parts[0].text, /Table & Chart: 1 table, 2 charts\.[\s\S]*The pictures below are the charts as the person sees them\.$/);
  assert.equal(all.parts[1].label, 'chart ch1 "Sales by Month and Region"');
  const rows = callExtra('readContent', [s, { view: { table: 'tb1', offset: 2, limit: 2 } }]);
  assert.equal(rows.parts[0].text, [
    'Table tb1 "Monthly sales": 6 rows, columns month (date), region (text), sales (number, USD).',
    'Rows 2 to 3 as CSV (# is the row number):',
    '#,month,region,sales',
    '2,2026-02,North,150',
    '3,2026-02,South,110',
    'More rows follow. Read on with the view { "table": "tb1", "offset": 4, "limit": 2 }.',
  ].join('\n'));
  const chart = callExtra('readContent', [s, { view: { chart: 'ch1' } }]);
  assert.deepEqual(chart.parts.map((p: { type: string }) => p.type), ['text', 'svg']);
  assert.match(chart.parts[0].text, /^- ch1 "Sales by Month and Region": line chart of tb1[\s\S]*The values it uses:\n#,month,sales,region\n0,2026-01,120,North[\s\S]*The picture below is the chart as the person sees it\.$/);
  const err = (view: unknown, re: RegExp) => assert.match(callExtra('readContent', [s, { view }]).summary, re);
  err({ table: 'tb1', offset: 6 }, /offset 6 is past the last row\. Table tb1 has 6 rows/);
  err({ table: 'tb1', limit: 2001 }, /limit is 1 to 2,000 rows/);
  err({ table: 'tb1', background: 'none' }, /background goes with chart, not with table/);
  err({ table: 'tb9' }, /There is no table tb9\. Tables: tb1 "Monthly sales"/);
  err({ chart: 'ch1', table: 'tb1' }, /Give chart or table, not both/);
  assert.match(callExtra('readContent', [{ records: {} }, {}]).parts[0].text, /There are no tables yet/);
  // 실제 코어: 보기 { table } 은 글 하나다
  const screens = new ConceptScreens(w.engine, w.reads);
  const items = await screens.readContent(w.ai, { view: { table: 'tb1', limit: 1 } });
  assert.match(items.filter((x) => x.type === 'text').map((x) => (x as { text: string }).text).join('\n'), /Rows 0 to 0 as CSV[\s\S]*0,2026-01,North,120/);
});

// --- 가장 무거운 화면 ---

/** 행 5,000, 열 40(셀 20만, 한도 그대로)인 표 하나와 차트 charts 개(y 열 여덟인 무거운 것을 돌아가며)의 상태. */
function heaviest(charts: number): Record<string, RecordValue> {
  const cols = [
    { key: 'd', name: 'Day', type: 'date', unit: null },
    { key: 'g', name: 'Group', type: 'text', unit: null },
    ...Array.from({ length: 38 }, (_, k) => ({ key: `n${k}`, name: `Number ${k} with a longer name`, type: 'number', unit: null })),
  ];
  const rows = Array.from({ length: MAX_ROWS }, (_, i) => [
    `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    `group ${i % 24} ${'x'.repeat(i % 7)}`,
    ...Array.from({ length: 38 }, (_, k) => Math.round(Math.sin(i * (k + 1)) * 100000) / 100),
  ]);
  const records: Record<string, RecordValue> = { tb1: { id: 'tb1', type: 'table', owner: 'p1', content: { name: 'Big', columns: cols, note: '', source: null, csv: null } } as RecordValue };
  const per = rowsPerPart(cols.length);
  for (let p = 0; p * per < rows.length; p += 1) {
    const chunk = rows.slice(p * per, (p + 1) * per);
    records[`rw${p + 1}`] = { id: `rw${p + 1}`, type: 'rows', owner: 'p1', content: { table: 'tb1', part: p, rows: chunk, digest: partDigest(chunk) } } as RecordValue;
  }
  const ys = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'];
  const kinds = [
    { kind: 'bar', x: 'g', y: ys },
    { kind: 'line', x: 'd', y: ys },
    { kind: 'area', x: 'd', y: ys, stacked: true },
    { kind: 'scatter', x: 'n8', y: ys },
    { kind: 'bubble', x: 'n8', y: ys, size: 'n9' },
    { kind: 'line', x: 'd', y: ['n0'], group: 'g' },
    { kind: 'pie', x: 'g', y: ['n10'] },
    { kind: 'hbar', x: 'g', y: ys, stacked: true },
  ];
  let order: string | undefined;
  for (let i = 1; i <= charts; i += 1) {
    order = orderBetween(order, undefined);
    records[`ch${i}`] = { id: `ch${i}`, type: 'chart', owner: 'p1', content: { name: `Chart ${i}`, table: 'tb1', group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null, ...kinds[(i - 1) % kinds.length], order } } as RecordValue;
  }
  return records;
}

test('가장 무거운 화면(셀 20만, 차트 40)도 실제 격리 실행기에서 한 번 부름에 2초 안에 읽고 그리며, 그림은 1MB 안이다', () => {
  const records = heaviest(MAX_CHARTS);
  const state = { records };
  assert.deepEqual(runner.call(tablePlugin, 'validate', [state, Object.keys(records)]), [], '한도 안의 화면이다');
  const took: Record<string, number> = {};
  const timed = <T>(name: string, f: () => T): T => {
    const t0 = performance.now();
    const r = f();
    took[name] = Math.round(performance.now() - t0);
    return r;
  };
  // runner.call 은 10초를 넘으면 RESOURCE_LIMIT 으로 던진다. 부름마다 2초 안인지는 아래에서 따로 본다
  const project = timed('project', () => runner.call(tablePlugin, 'project', [state, null, []]) as { text: string });
  timed('project scope', () => runner.call(tablePlugin, 'project', [state, { target: 'ch3' }, []]));
  const svg = timed('svg', () => callExtra('renderOutput', [state, { format: 'svg', revision: 'h1' }]));
  const views: Record<string, any> = {};
  for (let i = 1; i <= 8; i += 1) views[`ch${i}`] = timed(`svg ch${i}`, () => callExtra('renderOutput', [state, { format: 'svg', view: { chart: `ch${i}` } }]));
  const read = timed('readContent', () => callExtra('readContent', [state, { revision: 'h1' }]));
  timed('readContent table', () => callExtra('readContent', [state, { view: { table: 'tb1', offset: 0, limit: 2000 } }]));
  const sel = { kind: 'aic.table/selection-1', table: 'tb1', chart: 'ch1', rows: Array.from({ length: MAX_ROWS }, (_, i) => i), cells: Array.from({ length: 5000 }, (_, i) => ({ row: i, column: `n${i % 38}` })), columns: ['n0', 'n1', 'g', 'd'], marks: Array.from({ length: 5000 }, (_, i) => ({ series: `n${i % 8}`, row: i })), series: ['n0', 'n3'] };
  timed('describeSelection', () => callExtra('describeSelection', [state, { selection: sel, redrawn: null }]));
  timed('plan rows.update', () => runner.call(tablePlugin, 'plan', [state, { op: 'rows.update', input: { table: 'tb1', cells: [{ row: 4321, column: 'n5', value: 1 }] } }, { tempNames: [], stepIndex: 0 }]));
  timed('plan chart.add', () => runner.call(tablePlugin, 'plan', [state, { op: 'chart.add', input: { table: 'tb1', kind: 'bar', x: 'g', y: 'n1' } }, { tempNames: [], stepIndex: 0 }]));
  timed('validate', () => runner.call(tablePlugin, 'validate', [state, ['rw3']]));
  // rows.sort(rawdev 2026-12-05): 5,000 행을 숫자, 날짜, 글 열로 정렬해도 한 번 부름 안이다. 거의 모든 조각이 바뀌므로 그 검사도 잰다
  type Planned = { changes: Array<{ id: string; type: string; after: unknown }>; summary: string };
  const sortPlan = (column: string, desc: boolean) => runner.call(tablePlugin, 'plan', [state, { op: 'rows.sort', input: { table: 'tb1', column, desc } }, { tempNames: [], stepIndex: 0 }]) as unknown as Planned;
  const byNumber = timed('plan rows.sort number', () => sortPlan('n5', true));
  timed('plan rows.sort date', () => sortPlan('d', false));
  timed('plan rows.sort text', () => sortPlan('g', false));
  const parts = Object.keys(records).filter((id) => id.startsWith('rw'));
  assert.deepEqual(byNumber.changes.map((c) => c.id).sort(), parts.sort(), '행이 모두 옮겨 조각이 모두 바뀐다');
  assert.match(byNumber.summary, /^Sorted the rows of table tb1 "Big" by n5 "Number 5 with a longer name" from high to low: [\d,]+ rows moved\. Row numbers changed/);
  const sortedState = { records: { ...records } };
  for (const c of byNumber.changes) sortedState.records[c.id] = { ...records[c.id], content: c.after } as RecordValue;
  assert.deepEqual(timed('validate rows.sort', () => runner.call(tablePlugin, 'validate', [sortedState, parts])), []);
  const firstRows = (sortedState.records.rw1.content as { rows: number[][] }).rows;
  assert.ok(firstRows[0][7] >= firstRows[1][7] && firstRows[1][7] >= firstRows[2][7], '큰 것부터');
  for (const [name, ms] of Object.entries(took)) assert.ok(ms < 2000, `${name}: ${ms}ms`);
  // 저장하는 파일(코어의 출력 한도 1MB) 안이다
  for (const [id, r] of Object.entries(views)) assert.ok(r.ok && Buffer.byteLength(r.content) < 1024 * 1024, `${id} ${r.content?.length}`);
  assert.ok(Buffer.byteLength(svg.content) < 1024 * 1024);
  assert.ok(read.parts.filter((p: { type: string }) => p.type === 'svg').reduce((a: number, p: { svg: string }) => a + Buffer.byteLength(p.svg), 0) < 1024 * 1024);
  // 그림의 한도: 첫 차트(8 계열 4만 점)만 그리고 나머지는 보기로 보라고 적는다
  assert.ok(PICTURE_POINTS < 2 * MAX_ROWS * 8);
  assert.deepEqual([svg.basis.charts, svg.basis.left], [['ch1'], MAX_CHARTS - 1]);
  assert.match(read.parts[0].text, /Only the first 1 chart has a picture here \(large charts take the room\)\. See another with the view \{ "chart": "ch2" \}\.$/);
  assert.ok(MAX_PICTURES >= 1);
  // 읽기의 한도: 점을 셀 만큼(20만) 센 뒤 나머지 차트는 세지 않았다고 적는다
  assert.match(project.text, /^Table & Chart: 1 table, 40 charts\./);
  const counted = project.text.match(/ \d[\d,]* points?\b/g)?.length ?? 0;
  assert.ok(counted >= 1 && counted * MAX_ROWS < COUNT_POINTS * 2, `센 차트 ${counted}`);
  assert.match(project.text, /- ch40 "Chart 40": [^\n]* Its points are not counted here, to keep this answer quick \(large tables with many charts\)\. read_content with the view \{ "chart": "ch40" \} shows it with what it could not draw\./);
  console.log(`셀 20만, 차트 40: ${JSON.stringify(took)}`);
  // 작은 차트 여럿은 여덟 장까지 그린다
  const small = heaviest(0);
  const keep = Object.fromEntries(Object.entries(small).filter(([id]) => id === 'tb1' || id === 'rw1'));
  let order: string | undefined;
  for (let i = 1; i <= 12; i += 1) {
    order = orderBetween(order, undefined);
    keep[`ch${i}`] = { id: `ch${i}`, type: 'chart', owner: 'p1', content: { name: `Small ${i}`, table: 'tb1', kind: 'bar', x: 'g', y: ['n0'], group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null, order } } as RecordValue;
  }
  const many = callExtra('renderOutput', [{ records: keep }, { format: 'svg' }]);
  assert.deepEqual([many.basis.charts.length, many.basis.left], [MAX_PICTURES, 12 - MAX_PICTURES]);
});
