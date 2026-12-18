// 표와 차트의 논리(docs/ko/plugins/table.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 표(table)는 열 정의와 메모, 큰 데이터의 전체 파일(source), 화면이 만든 CSV 파일(csv)을 적고, 행은 표마다 조각 record(rows) 여럿에
// 배열의 배열로 나눠 둔다. 행 하나를 고쳐도 그 조각만 다시 쓰고, 조각마다 지문을 적어 두어 표의 지문을 빨리 구한다. 차트(chart)는 표 하나의
// 열로 그리는 설정이다. 그리는 계산은 chart.js 하나이고, 화면과 이 논리(그림, 저장)가 같은 글을 쓴다.
// 플러그인은 보여 주기와 고른 것 공유만 한다. 표의 내용, 차트의 모양, 큰 데이터에서 보일 부분을 고르는 방법은 AI 가 정한다(1절).
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.table/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision, view }): 차트의 SVG 그림. PNG 는 코어가 이 SVG 로 그린다.
// - readContent(state, { revision, view }): 글과 차트 그림, 또는 표의 행을 CSV 글로.
import {
  boundAfterOrder,
  orderBetween,
  type CallContext,
  type Description,
  type ExchangeData,
  type ExchangeNote,
  type ExportRequest,
  type ImportContext,
  type ImportDeclaration,
  type ImportInstructions,
  type ImportOk,
  type PlanResult,
  type PluginLogic,
  type ProjectResult,
  type StateSnapshot,
  type Violation,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { TC_KINDS, TC_LIMITS, TC_SIZE, tcCellText, tcChartScene, tcDateValue, tcFormat, tcSeries, tcSvgText, type Cell, type ChartKind, type ColumnType, type TcColumn, type TcNode } from './chart.js';
import { cellOf, guessType, parseCsv } from './csv.ts';
import { all, buildModel, byKey, chartC, keyOf, partDigest, rowsC, tableC, type ChartContent, type ChartNode, type Model, type PartNode, type RowsContent, type TableContent, type TableNode } from './model.ts';
import { bytesText, chartLabel, chartLine, columnLabel, columnStats, countBudget, csvHead, csvRow, PREVIEW_ROWS, range, READ_HEAD, rowsCsv, shownLine, statsText, tableLabel, tableLines, type Star } from './read.ts';
import {
  cellInput,
  columnIndex,
  columnList,
  columnsInput,
  DIGEST,
  FILE_ID,
  got,
  isObject,
  KEY,
  lineInput,
  many,
  MAX_CELLS,
  MAX_CHARTS,
  MAX_COLUMNS,
  MAX_NAME,
  MAX_ROWS,
  MAX_SHOWN,
  MAX_TABLES,
  MAX_UNIT,
  MAX_UPDATES,
  nameInput,
  noteInput,
  num,
  onlyKeys,
  q,
  Reject,
  rowIndexInput,
  rowsInput,
  rowsPerPart,
} from './values.ts';

export const PACKAGE_ID = 'aic.table';
export const VERSION = '0.4.3';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Table & Chart';
export const SELECTION_FORMAT = 'aic.table/selection-1';
const SVG_MEDIA = 'image/svg+xml; charset=utf-8';

type S = StateSnapshot;
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => { changes: Change[]; summary: string };

// --- 입력 ---

const TYPE_WORD: Record<string, string> = { table: 'a table', chart: 'a chart', rows: 'a part of table rows' };

/** field 는 id 를 받은 입력 칸의 이름이다(table, chart, after 같은 것). */
function need(s: S, id: unknown, type: string, field: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `${field} needs the id of ${TYPE_WORD[type] ?? type}. Got: ${got(id)}`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${type} ${id} given in ${field}. Check the id with read_concept`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} given in ${field} is ${TYPE_WORD[r.type] ?? r.type}, not ${TYPE_WORD[type] ?? type}`);
  return r;
}

const label = (s: S, id: string) => {
  const r = s.records[id];
  const name = r ? (r.content as { name?: string }).name : '';
  return name ? `${id} ${q(name)}` : id;
};

/** 표의 행 조각을 차례대로. 같은 번호가 둘이면(동시에 더한 것이 합쳐진 것) id 차례다. */
function partsOf(s: S, table: string): PartNode[] {
  return all(s, 'rows')
    .filter((r) => rowsC(r).table === table)
    .map((r) => ({ id: r.id, c: rowsC(r) }))
    .sort((a, b) => a.c.part - b.c.part || (Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, ''))));
}
const rowsOf = (parts: PartNode[]): Cell[][] => ([] as Cell[][]).concat(...parts.map((p) => p.c.rows));

/**
 * 표의 행 전체를 조각으로 나눠 쓰는 변경. 조각 크기는 열 수로 정해지고(rowsPerPart), 앞에서부터 채운다. 있던 조각과 번호와 지문이 같은 것은
 * 건드리지 않는다. 남는 조각은 지운다. 새 조각의 id 는 id(k) 로 k0 부터 받는다.
 */
function partChanges(table: string, old: PartNode[], rows: Cell[][], columns: number, id: (k: number) => string, k0: number): Change[] {
  const per = rowsPerPart(columns);
  const count = Math.ceil(rows.length / per);
  const out: Change[] = [];
  let k = k0;
  for (let i = 0; i < count; i += 1) {
    const chunk = rows.slice(i * per, (i + 1) * per);
    const was = old[i];
    // 행 배열이 그대로(같은 객체)면 바뀌지 않은 조각이다. 지문을 구하지 않고 건너뛴다(큰 표에서 행 하나를 고칠 때 빠르다)
    if (was && was.c.part === i && was.c.table === table && was.c.rows.length === chunk.length && chunk.every((r, j) => r === was.c.rows[j])) continue;
    const digest = partDigest(chunk);
    if (was && was.c.part === i && was.c.digest === digest && was.c.table === table) continue;
    const after: RowsContent = { table, part: i, rows: chunk, digest };
    if (was) out.push({ id: was.id, type: 'rows', after });
    else out.push({ id: id(k++), type: 'rows', prefix: 'rw', after });
  }
  for (let i = count; i < old.length; i += 1) out.push({ id: old[i].id, type: 'rows', after: null });
  return out;
}

/** CSV 의 머리를 표의 열에 맞춘다. 머리마다 그 열의 차례다. 모르는 이름이 있으면 거절한다. */
function headerMap(header: string[], columns: TcColumn[], what: string): number[] {
  const at = header.map((h) => columnIndex(columns, h));
  const unknown = header.filter((_, i) => at[i] < 0);
  if (unknown.length) throw new Reject('INVALID_INPUT', `The header of ${what} has names that are not columns of the table: ${unknown.map(q).join(', ')}. Columns: ${columnList(columns)}. Change the columns with table.set first, or make a new table with table.csv`);
  const seen = new Set<number>();
  for (const k of at) {
    if (seen.has(k)) throw new Reject('INVALID_INPUT', `The header of ${what} names column ${columns[k].key} twice`);
    seen.add(k);
  }
  return at;
}

/** rows 나 csv 로 받은 행. 둘 가운데 하나만 받는다. */
function newRows(input: Record<string, unknown>, columns: TcColumn[], ctx: CallContext, op: string, first: number, room: number): Cell[][] {
  if ((input.rows === undefined) === (input.csv === undefined)) throw new Reject('INVALID_INPUT', `${op} takes rows (a list of rows) or csv (CSV text with a header line), one of the two`);
  if (input.rows !== undefined) return rowsInput(input.rows, columns, ctx, first);
  const parsed = parseCsv(input.csv, 'csv', room);
  const at = headerMap(parsed.header, columns, 'csv');
  return parsed.rows.map((r, i) => {
    const out: Cell[] = new Array(columns.length).fill(null);
    at.forEach((k, j) => {
      out[k] = cellInput(cellOf(r[j], columns[k].type), `row ${first + i}, column ${columns[k].key}`, ctx);
    });
    return out;
  });
}

const tableNow = (s: S, id: string) => {
  const r = need(s, id, 'table', 'table');
  const parts = partsOf(s, r.id);
  return { r, c: tableC(r), parts, rows: rowsOf(parts) };
};

/** 행이 바뀐 뒤의 요약 끝. CSV 파일과 큰 데이터가 있으면 알린다. */
function afterRows(c: TableContent, count: number): string {
  const notes: string[] = [`The table has ${many(count, 'row')} now`];
  if (c.csv) notes.push('The CSV file the person saved is now out of date; they can save it again on the screen');
  if (c.source) notes.push(`If the shown part changed, update shown with source.set (now: ${q(c.source.shown)})`);
  return notes.join('. ');
}

// --- 정렬(rows.sort) ---
// 사람은 화면에서 정렬하거나 거르지 않는다. 행의 차례를 바꾸는 것은 AI 의 일이다(rawdev 2026-12-05, table.md 13.2절).

/**
 * rows.sort 가 견주는 값. 묶음 g 는 0 이 열 종류에 맞는 값, 1 이 맞지 않는 값, 2 가 빈 칸(null 과 빈 글)이다. 1 과 2 는 어느 쪽으로
 * 정렬해도 끝에 두고 표의 차례를 지킨다. 글은 localeCompare 를 쓰지 않고 글자 부호로 견준다(QuickJS 와 node 에서 같은 차례가 나온다).
 */
function rowSortValue(v: Cell, type: ColumnType): { g: 0 | 1 | 2; k: number | string } {
  if (v === null || v === undefined || v === '') return { g: 2, k: 0 };
  if (type === 'number') return typeof v === 'number' ? { g: 0, k: v } : { g: 1, k: 0 };
  if (type === 'date') {
    const ms = tcDateValue(v);
    return ms === null ? { g: 1, k: 0 } : { g: 0, k: ms };
  }
  if (type === 'bool') return typeof v === 'boolean' ? { g: 0, k: v ? 1 : 0 } : { g: 1, k: 0 };
  return { g: 0, k: tcCellText(v) };
}
const SORT_WORDS: Record<ColumnType, [string, string]> = {
  number: ['from low to high', 'from high to low'],
  date: ['from earliest to latest', 'from latest to earliest'],
  text: ['from A to Z by character code', 'from Z to A by character code'],
  bool: ['false first', 'true first'],
};
const NOT_TYPE: Record<ColumnType, string> = { number: 'not a number', date: 'not an ISO date', bool: 'not true or false', text: '' };

// --- 차트 입력 ---

const KIND_ALIAS: Record<string, ChartKind> = { column: 'bar', columns: 'bar', vbar: 'bar', barh: 'hbar', horizontal: 'hbar', 'horizontal-bar': 'hbar', doughnut: 'donut', ring: 'donut', point: 'scatter', points: 'scatter', dot: 'scatter', xy: 'scatter', lines: 'line' };

function kindInput(v: unknown): ChartKind {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if ((TC_KINDS as readonly string[]).includes(t)) return t as ChartKind;
  if (KIND_ALIAS[t]) return KIND_ALIAS[t];
  throw new Reject('INVALID_INPUT', `kind is one of ${TC_KINDS.join(', ')} (bar is vertical bars, hbar horizontal bars). This screen does not draw ${got(v)}. Histograms, heat maps and bar-and-line combinations are not in this version: make the bins or totals as rows and use bar`);
}

const colorsInput = (v: unknown): string[] | null => {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length === 0 || v.length > TC_LIMITS.series || !v.every((x) => typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x))) {
    throw new Reject('INVALID_INPUT', `colors is a list of 1 to ${TC_LIMITS.series} colors like "#0072B2", one per series in order (or per slice for pie and donut), or null for the default colors. Got: ${got(v)}`);
  }
  return (v as string[]).map((x) => x.toUpperCase());
};

/** 차트의 열 하나. key 나 열 이름을 받아 key 로 적는다. */
function chartColumn(columns: TcColumn[], v: unknown, field: string): string {
  const k = columnIndex(columns, v);
  if (k < 0) throw new Reject('INVALID_INPUT', `${field} is a column key of the table. Got: ${got(v)}. Columns: ${columnList(columns)}`);
  return columns[k].key;
}

/** 차트 설정이 표의 열과 맞는지 본다. 맞지 않으면 무엇을 고칠지 적어 거절한다. */
function checkChart(c: ChartContent, columns: TcColumn[]): void {
  const col = (k: string | null) => columns.find((x) => x.key === k);
  const kind = c.kind;
  if (!c.y.length || c.y.length > TC_LIMITS.y) throw new Reject('INVALID_INPUT', `y is 1 to ${TC_LIMITS.y} column keys`);
  if (new Set(c.y).size !== c.y.length) throw new Reject('INVALID_INPUT', 'y names a column twice');
  for (const y of c.y) {
    if (col(y)!.type !== 'number') throw new Reject('INVALID_INPUT', `y column ${y} is ${col(y)!.type}. The values of a chart come from number columns. Change the column type with table.set if its values are numbers`);
  }
  if (kind === 'pie' || kind === 'donut') {
    if (c.y.length !== 1) throw new Reject('INVALID_INPUT', `A ${kind} chart takes one y column (the value of each slice). x is the name of each slice`);
    if (c.group) throw new Reject('INVALID_INPUT', `A ${kind} chart has no group. Each row is a slice`);
    if (c.stacked) throw new Reject('INVALID_INPUT', `A ${kind} chart cannot be stacked`);
  }
  if (kind === 'scatter' || kind === 'bubble') {
    const t = col(c.x)!.type;
    if (t !== 'number' && t !== 'date') throw new Reject('INVALID_INPUT', `x of a ${kind} chart is a number or date column. ${c.x} is ${t}. Use bar for names on the x axis`);
    if (c.stacked) throw new Reject('INVALID_INPUT', `A ${kind} chart cannot be stacked`);
  }
  if (kind === 'bubble') {
    if (!c.size) throw new Reject('INVALID_INPUT', 'A bubble chart needs size: a number column for the size of each bubble');
    if (col(c.size)!.type !== 'number') throw new Reject('INVALID_INPUT', `size column ${c.size} is ${col(c.size)!.type}, not number`);
  } else if (c.size) throw new Reject('INVALID_INPUT', 'size is only for a bubble chart');
  if ((kind === 'line' || kind === 'scatter') && c.stacked) throw new Reject('INVALID_INPUT', `A ${kind} chart cannot be stacked. Use area or bar to stack`);
  if (c.group && c.group === c.x) throw new Reject('INVALID_INPUT', 'group cannot be the x column');
}

const CHART_FIELDS = ['kind', 'x', 'y', 'name', 'group', 'size', 'stacked', 'title', 'xLabel', 'yLabel', 'colors'];

/** chart.add 와 chart.set 의 칸을 읽어 base 에 얹는다. base 가 없으면 새 차트다. */
function chartInput(input: Record<string, unknown>, columns: TcColumn[], ctx: CallContext, base: ChartContent): ChartContent {
  const c: ChartContent = { ...base };
  if (input.kind !== undefined) c.kind = kindInput(input.kind);
  if (input.x !== undefined) c.x = chartColumn(columns, input.x, 'x');
  if (input.y !== undefined) {
    const list = typeof input.y === 'string' ? [input.y] : input.y;
    if (!Array.isArray(list) || list.length === 0 || list.length > TC_LIMITS.y) throw new Reject('INVALID_INPUT', `y is a column key, or a list of 1 to ${TC_LIMITS.y} column keys (one series each). Got: ${got(input.y)}`);
    c.y = list.map((v, i) => chartColumn(columns, v, `y[${i}]`));
  }
  if (input.group !== undefined) c.group = input.group === null ? null : chartColumn(columns, input.group, 'group');
  if (input.size !== undefined) c.size = input.size === null ? null : chartColumn(columns, input.size, 'size');
  if (input.stacked !== undefined) {
    if (typeof input.stacked !== 'boolean') throw new Reject('INVALID_INPUT', `stacked is true or false. Got: ${got(input.stacked)}`);
    c.stacked = input.stacked;
  }
  for (const k of ['title', 'xLabel', 'yLabel'] as const) if (input[k] !== undefined) c[k] = lineInput(input[k], k, ctx, MAX_NAME) || null;
  if (input.colors !== undefined) c.colors = colorsInput(input.colors);
  if (input.name !== undefined) c.name = nameInput(input.name, 'name', ctx, true);
  // 열이 표에 그대로 있는지(chart.set 이 표를 바꿀 때)
  for (const [k, v] of [['x', c.x], ['group', c.group], ['size', c.size]] as const) if (v !== null && !columns.some((x) => x.key === v)) throw new Reject('INVALID_INPUT', `${k} ${v} is not a column of the table. Columns: ${columnList(columns)}`);
  for (const y of c.y) if (!columns.some((x) => x.key === y)) throw new Reject('INVALID_INPUT', `y ${y} is not a column of the table. Columns: ${columnList(columns)}`);
  checkChart(c, columns);
  return c;
}

/** 이름이 없을 때의 차트 이름: "Sales by Month", 산점도는 "Profit vs Sales". */
function defaultName(c: ChartContent, columns: TcColumn[]): string {
  const name = (k: string) => columns.find((x) => x.key === k)?.name ?? k;
  const ys = c.y.map(name).join(', ');
  const text = c.kind === 'scatter' || c.kind === 'bubble' ? `${ys} vs ${name(c.x)}` : `${ys} by ${name(c.x)}${c.group ? ` and ${name(c.group)}` : ''}`;
  return text.length > MAX_NAME ? `${text.slice(0, MAX_NAME - 3)}...` : text;
}

// --- 차례 ---

const chartsInOrder = (s: S, except?: string) => all(s, 'chart').filter((r) => r.id !== except).sort(byKey);
const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder(chartC(r).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? chartC(r).order : keyOf(r)) : undefined);

/** after 칸으로 정하는 차트의 차례. 없으면(undefined) 끝, null 이면 맨 앞, 아니면 그 차트 바로 뒤다. */
function chartOrder(s: S, after: unknown, self?: string): { order: string; where: string } {
  const list = chartsInOrder(s, self);
  if (after === undefined) return { order: orderBetween(leftKey(list[list.length - 1]), undefined), where: 'at the end' };
  if (after === null) return { order: orderBetween(undefined, rightKey(list[0])), where: 'first' };
  const r = need(s, after, 'chart', 'after');
  if (r.id === self) throw new Reject('INVALID_INPUT', `after is the chart to put it right after, so it cannot be ${r.id} itself. Give another chart, or null for first`);
  const at = list.findIndex((x) => x.id === r.id);
  return { order: orderBetween(leftKey(list[at]), rightKey(list[at + 1])), where: `after ${label(s, r.id)}` };
}

// --- 조작 ---

function newTable(id: (k: number) => string, name: string, columns: TcColumn[], note: string, rows: Cell[][]): Change[] {
  const content: TableContent = { name, columns, note, source: null, csv: null };
  return [{ id: id(0), type: 'table', prefix: 'tb', after: content }, ...partChanges(id(0), [], rows, columns.length, id, 1)];
}

const tableWord = (s: S, id: string, name: string, columns: TcColumn[], rows: number) => `table ${id.startsWith('$') ? q(name) : label(s, id)} with ${many(columns.length, 'column')} (${columnList(columns)}) and ${many(rows, 'row')}`;

/** 파일 id 를 받는다. 작업의 어느 파일이든 된다(이 화면이 올린 파일이 아니어도, rawdev 2026-12-04). 그림 파일은 받지 않는다. */
function dataFile(s: S, v: unknown, field: string, what: string) {
  if (typeof v !== 'string' || !FILE_ID.test(v)) throw new Reject('INVALID_INPUT', `${field} is the id of a work file such as file-7. Got: ${got(v)}`);
  const f = s.files?.[v];
  if (!f) throw new Reject('TARGET_NOT_FOUND', `${v} is not a file of this work. ${what}`);
  if (f.kind === 'image') throw new Reject('INVALID_INPUT', `${v} (${q(f.fileName)}) is a picture, not a CSV file`);
  return f;
}

const OPERATIONS: Record<string, Handler> = {
  'table.add': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'columns', 'note', 'rows', 'csv'], 'table.add');
    const name = nameInput(input.name, 'name', ctx, true);
    const { columns } = columnsInput(input.columns, ctx);
    const note = noteInput(input.note, ctx);
    const rows = input.rows === undefined && input.csv === undefined ? [] : newRows(input, columns, ctx, 'table.add', 0, MAX_ROWS);
    return { changes: newTable(id, name, columns, note, rows), summary: `Added ${tableWord(s, id(0), name, columns, rows.length)}` };
  },

  'table.csv': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'csv', 'columns', 'note'], 'table.csv');
    const name = nameInput(input.name, 'name', ctx, true);
    const parsed = parseCsv(input.csv);
    if (parsed.header.some((h) => h === '')) throw new Reject('INVALID_INPUT', `The header of csv has an empty name (column ${parsed.header.indexOf('') + 1}). Give every column a name`);
    const over = input.columns === undefined ? {} : input.columns;
    if (!isObject(over)) throw new Reject('INVALID_INPUT', `columns of table.csv is an object from a header name to a type ("number", "text", "date", "bool") or to { "key", "name", "type", "unit" }. Got: ${got(over)}`);
    const unknownOver = Object.keys(over).filter((k) => !parsed.header.includes(k));
    if (unknownOver.length) throw new Reject('INVALID_INPUT', `columns names ${unknownOver.map(q).join(', ')}, which are not in the CSV header: ${parsed.header.map(q).join(', ')}`);
    const defs = parsed.header.map((h, i) => {
      const o = over[h];
      const guessed = guessType(parsed.rows.map((r) => r[i]));
      if (o === undefined) return { name: h, type: guessed };
      if (typeof o === 'string') return { name: h, type: o };
      if (!isObject(o)) throw new Reject('INVALID_INPUT', `columns[${q(h)}] is a type or { "key", "name", "type", "unit" }. Got: ${got(o)}`);
      return { name: h, type: guessed, ...o };
    });
    const { columns } = columnsInput(defs, ctx);
    const note = noteInput(input.note, ctx);
    const rows = parsed.rows.map((r, i) => r.map((v, k) => cellInput(cellOf(v, columns[k].type), `row ${i}, column ${columns[k].key}`, ctx)));
    const typed = columns.map((c) => `${c.key} ${c.type}`).join(', ');
    return { changes: newTable(id, name, columns, note, rows), summary: `Added ${tableWord(s, id(0), name, columns, rows.length)} from CSV (columns: ${typed})` };
  },

  'table.set': (s, input, id, ctx) => {
    onlyKeys(input, ['table', 'name', 'columns', 'note'], 'table.set');
    const t = tableNow(s, input.table as string);
    if (input.name === undefined && input.columns === undefined && input.note === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name, columns and note');
    const next: TableContent = { ...t.c };
    const done: string[] = [];
    if (input.name !== undefined) {
      next.name = nameInput(input.name, 'name', ctx, true);
      done.push(`name ${q(next.name)}`);
    }
    if (input.note !== undefined) {
      next.note = noteInput(input.note, ctx);
      done.push(next.note ? 'note' : 'removed the note');
    }
    const changes: Change[] = [];
    if (input.columns !== undefined) {
      const { columns, from } = columnsInput(input.columns, ctx, t.c.columns);
      next.columns = columns;
      const rows = from.every((k, i) => k === i) && columns.length === t.c.columns.length ? t.rows : t.rows.map((r) => from.map((k) => (k < 0 ? null : (r[k] ?? null))));
      changes.push(...partChanges(t.r.id, t.parts, rows, columns.length, id, 0));
      const gone = t.c.columns.filter((c) => !columns.some((x) => x.key === c.key)).map((c) => c.key);
      const added = columns.filter((c) => !t.c.columns.some((x) => x.key === c.key)).map((c) => c.key);
      done.push(`columns ${columnList(columns)}${added.length ? ` (new, empty: ${added.join(', ')})` : ''}${gone.length ? ` (removed with their values: ${gone.join(', ')})` : ''}`);
    }
    changes.unshift({ id: t.r.id, type: 'table', after: next });
    return { changes, summary: `Changed table ${label(s, t.r.id)}: ${done.join('; ')}` };
  },

  'table.remove': (s, input) => {
    onlyKeys(input, ['table', 'cascade'], 'table.remove');
    const t = tableNow(s, input.table as string);
    if (input.cascade !== undefined && typeof input.cascade !== 'boolean') throw new Reject('INVALID_INPUT', `cascade is true or false. Got: ${got(input.cascade)}`);
    const charts = all(s, 'chart').filter((r) => chartC(r).table === t.r.id);
    if (charts.length && input.cascade !== true) {
      throw new Reject('INVALID_STATE', `Table ${label(s, t.r.id)} has ${many(charts.length, 'chart')}: ${charts.map((r) => label(s, r.id)).join(', ')}. Send table.remove with cascade: true to remove them too, or move them to another table with chart.set first`);
    }
    const changes: Change[] = [
      { id: t.r.id, type: 'table', after: null },
      ...t.parts.map((p): Change => ({ id: p.id, type: 'rows', after: null })),
      ...charts.map((r): Change => ({ id: r.id, type: 'chart', after: null })),
    ];
    const kept = [t.c.source?.file, t.c.csv?.file].filter(Boolean);
    return { changes, summary: `Removed table ${label(s, t.r.id)} with its ${many(t.rows.length, 'row')}${charts.length ? ` and ${many(charts.length, 'chart')}` : ''}${kept.length ? `. Files ${kept.join(', ')} stay in the work` : ''}` };
  },

  'rows.set': (s, input, id, ctx) => {
    onlyKeys(input, ['table', 'rows', 'csv'], 'rows.set');
    const t = tableNow(s, input.table as string);
    const rows = newRows(input, t.c.columns, ctx, 'rows.set', 0, MAX_ROWS);
    const changes = partChanges(t.r.id, t.parts, rows, t.c.columns.length, id, 0);
    return { changes, summary: `Replaced the rows of table ${label(s, t.r.id)}: ${many(rows.length, 'row')}. ${afterRows(t.c, rows.length)}` };
  },

  'rows.append': (s, input, id, ctx) => {
    onlyKeys(input, ['table', 'rows', 'csv'], 'rows.append');
    const t = tableNow(s, input.table as string);
    const added = newRows(input, t.c.columns, ctx, 'rows.append', t.rows.length, MAX_ROWS);
    if (!added.length) throw new Reject('INVALID_INPUT', 'There are no rows to append');
    const rows = t.rows.concat(added);
    const changes = partChanges(t.r.id, t.parts, rows, t.c.columns.length, id, 0);
    return { changes, summary: `Appended ${many(added.length, 'row')} to table ${label(s, t.r.id)} as rows ${t.rows.length} to ${rows.length - 1}. ${afterRows(t.c, rows.length)}` };
  },

  'rows.update': (s, input, id, ctx) => {
    onlyKeys(input, ['table', 'cells'], 'rows.update');
    const t = tableNow(s, input.table as string);
    const cells = input.cells;
    if (!Array.isArray(cells) || cells.length === 0 || cells.length > MAX_UPDATES) throw new Reject('INVALID_INPUT', `cells is a list of 1 to ${num(MAX_UPDATES)} items like { "row": 3, "column": "sales", "value": 120 }. Got: ${got(cells)}`);
    const rows = t.rows.slice();
    const touched = new Set<number>();
    cells.forEach((it, i) => {
      const at = `cells[${i}]`;
      if (!isObject(it)) throw new Reject('INVALID_INPUT', `${at} is { "row": 3, "column": "sales", "value": 120 }. Got: ${got(it)}`);
      onlyKeys(it, ['row', 'column', 'value'], at);
      const row = rowIndexInput(it.row, `row of ${at}`, rows.length);
      const k = columnIndex(t.c.columns, it.column);
      if (k < 0) throw new Reject('INVALID_INPUT', `column of ${at} is a column key. Got: ${got(it.column)}. Columns: ${columnList(t.c.columns)}`);
      if (!('value' in it)) throw new Reject('INVALID_INPUT', `${at} needs value (null for an empty cell)`);
      if (!touched.has(row)) rows[row] = rows[row].slice();
      touched.add(row);
      rows[row][k] = cellInput(it.value, `value of ${at}`, ctx);
    });
    const changes = partChanges(t.r.id, t.parts, rows, t.c.columns.length, id, 0);
    return { changes, summary: `Changed ${many(cells.length, 'cell')} in ${many(touched.size, 'row')} of table ${label(s, t.r.id)}${t.c.csv ? '. The CSV file the person saved is now out of date' : ''}` };
  },

  'rows.remove': (s, input, id) => {
    onlyKeys(input, ['table', 'rows', 'from', 'to'], 'rows.remove');
    const t = tableNow(s, input.table as string);
    const n = t.rows.length;
    const drop = new Set<number>();
    if (input.rows !== undefined) {
      if (input.from !== undefined || input.to !== undefined) throw new Reject('INVALID_INPUT', 'Give rows (a list of row numbers) or from and to, not both');
      if (!Array.isArray(input.rows) || input.rows.length === 0) throw new Reject('INVALID_INPUT', `rows is a list of row numbers (from 0). Got: ${got(input.rows)}`);
      input.rows.forEach((v, i) => drop.add(rowIndexInput(v, `rows[${i}]`, n)));
    } else {
      if (input.from === undefined) throw new Reject('INVALID_INPUT', 'Give rows (a list of row numbers), or from and to (row numbers, both included; to is the last row if left out)');
      const from = rowIndexInput(input.from, 'from', n);
      const to = input.to === undefined ? n - 1 : rowIndexInput(input.to, 'to', n);
      if (to < from) throw new Reject('INVALID_INPUT', `to (${to}) is before from (${from})`);
      for (let i = from; i <= to; i += 1) drop.add(i);
    }
    const rows = t.rows.filter((_, i) => !drop.has(i));
    const changes = partChanges(t.r.id, t.parts, rows, t.c.columns.length, id, 0);
    return { changes, summary: `Removed ${many(drop.size, 'row')} from table ${label(s, t.r.id)}. Rows after them move up. ${afterRows(t.c, rows.length)}` };
  },

  'rows.sort': (s, input, id) => {
    onlyKeys(input, ['table', 'column', 'desc'], 'rows.sort');
    const t = tableNow(s, input.table as string);
    const k = columnIndex(t.c.columns, input.column);
    if (k < 0) throw new Reject('INVALID_INPUT', `column is the key of the column to sort by. Got: ${got(input.column)}. Columns: ${columnList(t.c.columns)}`);
    if (input.desc !== undefined && typeof input.desc !== 'boolean') throw new Reject('INVALID_INPUT', `desc is true (high to low) or false (low to high, the default). Got: ${got(input.desc)}`);
    const col = t.c.columns[k];
    const desc = input.desc === true;
    const how = `by ${columnLabel(col)} ${SORT_WORDS[col.type][desc ? 1 : 0]}`;
    const n = t.rows.length;
    if (n < 2) return { changes: [], summary: `Table ${label(s, t.r.id)} has ${many(n, 'row')}, so there is nothing to sort` };
    // 값을 한 번만 구해 두고 견준다. 같은 값은 표의 차례(행 번호)로 두어, 엔진의 sort 가 안정적이지 않아도 결과가 같다
    const keys = t.rows.map((r) => rowSortValue(r[k] ?? null, col.type));
    const sign = desc ? -1 : 1;
    const order = range(0, n).sort((a, b) => {
      const x = keys[a];
      const y = keys[b];
      if (x.g !== y.g) return x.g - y.g;
      if (x.g === 0 && x.k !== y.k) return (x.k < y.k ? -1 : 1) * sign;
      return a - b;
    });
    let moved = 0;
    for (let i = 0; i < n; i += 1) if (order[i] !== i) moved += 1;
    const bad = keys.filter((x) => x.g === 1).length;
    const empty = keys.filter((x) => x.g === 2).length;
    const tail = [bad ? `${many(bad, 'value')} that ${bad === 1 ? 'is' : 'are'} ${NOT_TYPE[col.type]}` : '', empty ? many(empty, 'empty cell') : ''].filter(Boolean);
    const end = tail.length ? `. ${tail.join(' and ')} ${bad + empty === 1 ? 'stays' : 'stay'} at the end in table order` : '';
    if (!moved) return { changes: [], summary: `The rows of table ${label(s, t.r.id)} are already sorted ${how}${end}. Nothing changed` };
    // 바뀐 조각만 다시 쓴다(행 객체가 같은 자리에 그대로인 조각은 partChanges 가 건너뛴다)
    const changes = partChanges(t.r.id, t.parts, order.map((i) => t.rows[i]), t.c.columns.length, id, 0);
    return {
      changes,
      summary: `Sorted the rows of table ${label(s, t.r.id)} ${how}: ${many(moved, 'row')} moved${end}. Row numbers changed, so use the new numbers in rows.update and rows.remove${t.c.csv ? '. The CSV file the person saved is now out of date; they can save it again on the screen' : ''}`,
    };
  },

  'source.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['table', 'file', 'rows', 'shown'], 'source.set');
    const t = tableNow(s, input.table as string);
    const f = dataFile(s, input.file, 'file', 'Write the CSV file inside this screen\'s folder (screen_folder.full_path in describe_document), add it with add_file, and give the file id it returns. A CSV file another screen added to the work works too');
    if (!Number.isInteger(input.rows) || (input.rows as number) < 0) throw new Reject('INVALID_INPUT', `rows is the number of data rows in the whole file (without the header line), a whole number. Got: ${got(input.rows)}`);
    const total = input.rows as number;
    if (total < t.rows.length) throw new Reject('INVALID_INPUT', `rows (${num(total)}) is fewer than the rows already in the table (${num(t.rows.length)}). rows is the number of rows in the whole file`);
    const shown = lineInput(input.shown, 'shown', ctx, MAX_SHOWN);
    if (!shown) throw new Reject('INVALID_INPUT', `shown is how you chose the rows in the table, in plain English the person will understand, such as "every 1,000th row", "the first 500 rows" or "daily totals of the hourly data". Up to ${MAX_SHOWN} characters`);
    const next: TableContent = { ...t.c, source: { file: input.file as string, rows: total, shown } };
    const type = f.mediaType.split(';')[0].trim().toLowerCase();
    const warn = type === 'text/csv' || type === 'text/plain' || type === 'text/tab-separated-values' ? '' : `. Note: its media type is ${f.mediaType}, so check that it is the CSV file you meant`;
    return {
      changes: [{ id: t.r.id, type: 'table', after: next }],
      summary: `Table ${label(s, t.r.id)} now shows ${num(t.rows.length)} of ${many(total, 'row')} of ${input.file} (${q(f.fileName)}, ${bytesText(f.bytes)}): ${shown}${warn}`,
    };
  },

  'source.clear': (s, input) => {
    onlyKeys(input, ['table'], 'source.clear');
    const t = tableNow(s, input.table as string);
    if (!t.c.source) return { changes: [], summary: `Table ${label(s, t.r.id)} has no whole data file` };
    return { changes: [{ id: t.r.id, type: 'table', after: { ...t.c, source: null } }], summary: `Table ${label(s, t.r.id)} no longer points to a whole data file. File ${t.c.source.file} stays in the work` };
  },

  'csv.set': (s, input) => {
    onlyKeys(input, ['table', 'file', 'digest'], 'csv.set');
    const t = tableNow(s, input.table as string);
    if (input.file === null) {
      if (input.digest !== undefined && input.digest !== null) throw new Reject('INVALID_INPUT', 'To remove the CSV link give file: null and no digest');
      return { changes: [{ id: t.r.id, type: 'table', after: { ...t.c, csv: null } }], summary: `Removed the CSV link of table ${label(s, t.r.id)}${t.c.csv ? `. File ${t.c.csv.file} stays in the work` : ' (it had none)'}` };
    }
    dataFile(s, input.file, 'file', 'The screen adds the CSV file first and then sends csv.set with its id');
    const digest = input.digest;
    if (typeof digest !== 'string' || !DIGEST.test(digest)) throw new Reject('INVALID_INPUT', `digest is the digest of the table when the CSV was made: 8 lowercase hex digits such as "aaf7c30b". Got: ${got(digest)}`);
    const now = buildModel(s).byId.get(t.r.id)!.digest;
    return {
      changes: [{ id: t.r.id, type: 'table', after: { ...t.c, csv: { file: input.file as string, digest } } }],
      summary: `Linked CSV ${input.file} to table ${label(s, t.r.id)}${digest === now ? '. It matches the current table' : '. It was made from an older version of the table, so it is out of date'}`,
    };
  },

  'chart.add': (s, input, id, ctx) => {
    onlyKeys(input, ['table', 'after', ...CHART_FIELDS], 'chart.add');
    const t = need(s, input.table, 'table', 'table');
    const columns = tableC(t).columns;
    for (const k of ['kind', 'x', 'y']) if (input[k] === undefined) throw new Reject('INVALID_INPUT', `chart.add needs kind (${TC_KINDS.join(', ')}), x (a column key) and y (a column key or a list of them). Missing: ${k}`);
    const where = chartOrder(s, input.after);
    const base: ChartContent = { name: '', table: t.id, kind: 'bar', x: '', y: [], group: null, size: null, stacked: false, title: null, xLabel: null, yLabel: null, colors: null, order: where.order };
    const c = chartInput(input, columns, ctx, base);
    // 이름이 없으면 제목을, 제목도 없으면 열에서 만든 이름을 쓴다(목록에 제목이 보이게, rawdev 2026-12-05)
    if (!c.name) c.name = c.title ?? defaultName(c, columns);
    return { changes: [{ id: id(0), type: 'chart', prefix: 'ch', after: c }], summary: `Added ${c.kind} chart ${q(c.name)} of table ${label(s, t.id)} ${where.where}` };
  },

  'chart.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['chart', 'table', ...CHART_FIELDS], 'chart.set');
    const r = need(s, input.chart, 'chart', 'chart');
    const old = chartC(r);
    if (Object.keys(input).length === 1) throw new Reject('INVALID_INPUT', `Give at least one field to change: table, ${CHART_FIELDS.join(', ')}`);
    const t = input.table === undefined ? need(s, old.table, 'table', 'table of the chart') : need(s, input.table, 'table', 'table');
    const c = chartInput(input, tableC(t).columns, ctx, { ...old, table: t.id });
    // 이름을 AI 가 따로 정하지 않았으면(제목이거나 열에서 만든 이름이면) 새 제목을 따른다. 제목을 지우면 열에서 만든 이름이다
    const was = s.records[old.table];
    const derived = old.name === old.title || (was?.type === 'table' && old.name === defaultName(old, tableC(was).columns));
    if (input.title !== undefined && input.name === undefined && derived) c.name = c.title ?? defaultName(c, tableC(t).columns);
    const renamed = c.name !== old.name ? ` (now named ${q(c.name)})` : '';
    return { changes: [{ id: r.id, type: 'chart', after: c }], summary: `Changed chart ${label(s, r.id)}: ${Object.keys(input).filter((k) => k !== 'chart').join(', ')}${renamed}` };
  },

  'chart.order': (s, input) => {
    onlyKeys(input, ['chart', 'after'], 'chart.order');
    const r = need(s, input.chart, 'chart', 'chart');
    const where = chartOrder(s, input.after === undefined ? null : input.after, r.id);
    return { changes: [{ id: r.id, type: 'chart', after: { ...chartC(r), order: where.order } }], summary: `Moved chart ${label(s, r.id)} ${where.where}` };
  },

  'chart.remove': (s, input) => {
    onlyKeys(input, ['chart'], 'chart.remove');
    const r = need(s, input.chart, 'chart', 'chart');
    return { changes: [{ id: r.id, type: 'chart', after: null }], summary: `Removed chart ${label(s, r.id)}` };
  },
};

// --- 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'rows') return [{ from: r.id, to: rowsC(r).table, kind: 'table' }];
  if (r.type === 'chart') return [{ from: r.id, to: chartC(r).table, kind: 'table' }];
  return [];
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  const firstChanged = (list: RecordValue[]) => list.map((x) => x.id).find((x) => changedSet.has(x)) ?? list[0]?.id;
  const tables = all(candidate, 'table');
  const charts = all(candidate, 'chart');
  const parts = all(candidate, 'rows');
  if (tables.length > MAX_TABLES) err(firstChanged(tables)!, 'too_many_tables', `There can be at most ${MAX_TABLES} tables on this screen (there are ${tables.length}). Remove some first`);
  if (charts.length > MAX_CHARTS) err(firstChanged(charts)!, 'too_many_charts', `There can be at most ${MAX_CHARTS} charts on this screen (there are ${charts.length}). Remove some first`);
  // 행과 셀의 수. 바뀐 조각이 있을 때만 센다(셀이 많으면 오래 걸린다)
  const tableOf = new Map(tables.map((r) => [r.id, r]));
  const rowCount = new Map<string, number>();
  let cells = 0;
  for (const p of parts) {
    const c = rowsC(p);
    const t = tableOf.get(c?.table);
    const n = Array.isArray(c?.rows) ? c.rows.length : 0;
    rowCount.set(c?.table, (rowCount.get(c?.table) ?? 0) + n);
    if (t) cells += n * tableC(t).columns.length;
  }
  const touchedRows = changed.some((id) => (candidate.records[id]?.type ?? 'rows') !== 'chart');
  if (touchedRows) {
    for (const t of tables) {
      const n = rowCount.get(t.id) ?? 0;
      if (n > MAX_ROWS) err(t.id, 'too_many_rows', `Table ${t.id} has ${num(n)} rows. A table has at most ${num(MAX_ROWS)}. Keep the whole data in a CSV file and put a chosen part in the table (source.set)`);
      if (tableC(t).columns.length > MAX_COLUMNS) err(t.id, 'too_many_columns', `Table ${t.id} has ${tableC(t).columns.length} columns, at most ${MAX_COLUMNS}`);
    }
    if (cells > MAX_CELLS) err(firstChanged(parts.length ? parts : tables)!, 'too_many_cells', `The tables on this screen have ${num(cells)} cells in all (rows times columns). A screen has at most ${num(MAX_CELLS)}. Show a smaller part of the data, or remove tables`);
  }
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'rows') {
      const c = rowsC(r);
      const t = tableOf.get(c.table);
      if (!t) {
        err(id, candidate.records[c.table] ? 'wrong_ref_type' : 'dangling_ref', `Rows ${id} belong to ${c.table}, which is not a table`);
        continue;
      }
      const n = tableC(t).columns.length;
      const bad = c.rows.findIndex((row) => !Array.isArray(row) || row.length !== n);
      if (bad >= 0) err(id, 'bad_rows', `Some rows of table ${t.id} do not have ${n} values (the columns changed while rows were added). Send rows.set for table ${t.id} again`);
    } else if (r.type === 'chart') {
      const c = chartC(r);
      const t = tableOf.get(c.table);
      if (!t) {
        err(id, candidate.records[c.table] ? 'wrong_ref_type' : 'dangling_ref', `Chart ${id} uses ${c.table}, which is not a table`);
        continue;
      }
      const keys = new Set(tableC(t).columns.map((x) => x.key));
      const missing = [c.x, ...c.y, c.group, c.size].filter((k): k is string => k !== null && !keys.has(k));
      if (missing.length) err(id, 'missing_column', `Chart ${id} uses ${missing.join(', ')}, which table ${t.id} does not have. Change the chart with chart.set or remove it`);
    } else if (r.type === 'table') {
      // 열이 바뀌어 차트가 쓰던 열이 없어졌는지
      const keys = new Set(tableC(r).columns.map((x) => x.key));
      for (const ch of charts) {
        const c = chartC(ch);
        if (c.table !== id || changedSet.has(ch.id)) continue;
        const missing = [c.x, ...c.y, c.group, c.size].filter((k): k is string => k !== null && !keys.has(k));
        if (missing.length) err(ch.id, 'missing_column', `Chart ${ch.id} ${q(c.name)} uses ${missing.join(', ')}, which table ${id} no longer has. In the same request, change the chart with chart.set or remove it with chart.remove`);
      }
    }
  }
  // 지운 표를 남은 행 조각이나 차트가 가리키면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) {
    for (const r of [...parts, ...charts]) {
      const table = (r.content as { table?: string })?.table;
      if (!changedSet.has(r.id) && table && gone.has(table)) err(r.id, 'dangling_ref', `${r.type === 'chart' ? 'Chart' : 'Rows'} ${r.id} belong to removed table ${table}. table.remove with cascade: true removes its charts too`);
    }
  }
  return out;
}

// --- 읽기 ---

const noTablesText = () =>
  [
    'There are no tables yet. If this response lists changes by other participants that are not yet in the shared history, merge those changes with a request that has no operations, and read again.',
    'Otherwise make a table with table.add (columns and rows) or table.csv (CSV text), then a chart of it with chart.add.',
  ].join('\n');

/** project().json: 화면이 그대로 그리는 값(7절). tables 를 주면 그 표와 그 차트만 싣는다. */
export function screenJson(m: Model, files: S['files'], only?: Set<string>) {
  const tables = only ? m.tables.filter((t) => only.has(t.id)) : m.tables;
  return {
    tables: tables.map((t) => {
      const src = t.c.source;
      const sf = src ? files?.[src.file] : undefined;
      const cf = t.c.csv ? files?.[t.c.csv.file] : undefined;
      return {
        id: t.id,
        name: t.c.name,
        note: t.c.note,
        columns: t.c.columns,
        rows: t.rows,
        digest: t.digest,
        source: src ? { ...src, fileName: sf?.fileName ?? null, bytes: sf?.bytes ?? null, missing: !sf || sf.originalRemoved } : null,
        csv: t.c.csv ? { ...t.c.csv, fileName: cf?.fileName ?? null } : null,
      };
    }),
    charts: (only ? m.charts.filter((c) => only.has(c.c.table)) : m.charts).map((ch) => ({ id: ch.id, ...ch.c })),
  };
}
export type ScreenJson = ReturnType<typeof screenJson>;

export const MAX_TARGETS = 20;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const m = buildModel(s);
  const starred = new Set<string>();
  for (const p of mine) {
    for (const c of p.changes) {
      if (c.after === null) continue;
      const r = s.records[c.record];
      starred.add(r?.type === 'rows' ? rowsC(r).table : c.record);
    }
  }
  const star: Star = (id) => (starred.has(id) ? ' *' : '');
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (ids.length === 0) {
    if (!m.tables.length) return { text: noTablesText(), scopeLabel: 'No tables', json: screenJson(m, s.files) };
    const head = `${TITLE}: ${many(m.tables.length, 'table')}, ${many(m.charts.length, 'chart')}. ${READ_HEAD}`;
    const budget = countBudget();
    const blocks = m.tables.map((t) => tableLines(m, t, s.files, star, { budget }).join('\n'));
    return { text: [head, ...blocks].join('\n\n'), scopeLabel: 'All tables', json: screenJson(m, s.files) };
  }
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `You can read at most ${MAX_TARGETS} scope targets at once (got ${ids.length})`);
  const picked = new Set<string>();
  const budget = countBudget();
  const labels: string[] = [];
  const records: string[] = [];
  const blocks: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    const tableId = r?.type === 'table' ? id : r?.type === 'chart' ? chartC(r).table : r?.type === 'rows' ? rowsC(r).table : null;
    const t = tableId ? m.byId.get(tableId) : undefined;
    if (!t) throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${JSON.stringify(id)}. A scope is a table id (tb1) or a chart id (ch2)`);
    labels.push(`${r!.type === 'chart' ? 'chart' : 'table'} ${id}`);
    if (picked.has(t.id)) continue;
    picked.add(t.id);
    records.push(t.id, ...t.parts.map((p) => p.id), ...t.charts.map((c) => c.id));
    blocks.push(tableLines(m, t, s.files, star, { rows: 50, budget }).join('\n'));
  }
  return { text: [READ_HEAD, ...blocks].join('\n\n'), scopeLabel: `Read ${labels.join(', ')}`, json: screenJson(m, s.files, picked), records: [...new Set(records)] };
}

// --- 선택 설명(table.md 9절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. row 는 표에 넣은 행의 차례(0부터)다. 빈 칸은 뺀다.
 * - table: 고른 곳의 표. 언제나 있다. chart: 고른 차트. cells: 고른 셀. rows: 고른 행. columns: 고른 열(key).
 * - series: 고른 계열(범례). marks: 차트에서 고른 막대, 점, 조각.
 * 0.2.0 부터 사람은 Ctrl(맥은 Cmd)을 누르고 여러 종류를 함께 고른다. 그래서 위 목록이 한 선택에 함께 올 수 있다.
 * 다른 플러그인처럼 format 칸으로 와도 받는다. rev 와 labels(그때의 이름, 지워진 것을 적을 때)는 있어도 된다.
 * 0.1.0 화면이 보내던 view(사람의 정렬과 거르기)는 없어졌다. 남은 선택에 있어도 오류로 하지 않고 읽지 않는다.
 */
export interface TableSelection {
  kind?: typeof SELECTION_FORMAT;
  format?: typeof SELECTION_FORMAT;
  rev?: string;
  table: string;
  chart?: string;
  cells?: Array<{ row: number; column: string }>;
  rows?: number[];
  columns?: string[];
  series?: string[];
  marks?: Array<{ series: string; row: number }>;
  labels?: Record<string, string>;
}

const MAX_SELECTED = 5000;
const isRow = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const strList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= MAX_SELECTED && v.every((x) => typeof x === 'string' && x !== ''));

export function selectionProblem(v: unknown): string | null {
  if (!isObject(v) || (v.kind !== SELECTION_FORMAT && v.format !== SELECTION_FORMAT)) return `The selection kind is not ${SELECTION_FORMAT}`;
  const x = v as unknown as TableSelection;
  if (typeof x.table !== 'string' || x.table === '') return 'The selection needs table (a table id)';
  if (x.chart !== undefined && (typeof x.chart !== 'string' || x.chart === '')) return 'chart of a selection is a chart id';
  if (x.rev !== undefined && typeof x.rev !== 'string') return 'rev of a selection must be text';
  if (x.cells !== undefined && !(Array.isArray(x.cells) && x.cells.length <= MAX_SELECTED && x.cells.every((c) => isObject(c) && isRow(c.row) && typeof c.column === 'string'))) return 'cells of a selection is a list of { row, column }';
  if (x.rows !== undefined && !(Array.isArray(x.rows) && x.rows.length <= MAX_SELECTED && x.rows.every(isRow))) return 'rows of a selection is a list of row numbers';
  if (!strList(x.columns)) return 'columns of a selection is a list of column keys';
  if (!strList(x.series)) return 'series of a selection is a list of series ids';
  if (x.marks !== undefined && !(Array.isArray(x.marks) && x.marks.length <= MAX_SELECTED && x.marks.every((p) => isObject(p) && typeof p.series === 'string' && isRow(p.row)))) return 'marks of a selection is a list of { series, row }';
  if (x.labels !== undefined && !isObject(x.labels)) return 'labels of a selection is an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 40;
const cellWord = (v: Cell | undefined) => (v === null || v === undefined ? '(empty)' : typeof v === 'string' ? q(v.length > 200 ? `${v.slice(0, 200)}...` : v) : tcCellText(v));

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as TableSelection;
  const m = buildModel(s);
  const targets: string[] = [];
  const gone: string[] = [];
  const was = (id: string) => (sel.labels?.[id] ? q(sel.labels[id]) : 'name unknown');
  const lines: string[] = [];
  if (sel.rev) lines.push(`Selected at ${sel.rev}.${typeof input.current === 'string' && input.current !== sel.rev ? ` Things have changed since then (now ${input.current}). The values below are the current ones.` : ''}`);
  const t = m.byId.get(sel.table);
  if (!t) {
    gone.push(sel.table);
    if (sel.chart && !m.chartById.has(sel.chart)) gone.push(sel.chart);
    lines.push(`The selected table (${sel.table}) ${was(sel.table)} has since been removed. Ask the person what they meant, or read the tables with read_concept.`);
    return { text: lines.join('\n'), targets, gone };
  }
  targets.push(t.id);
  const cols = t.c.columns;
  const colAt = new Map(cols.map((c, i) => [c.key, i]));
  lines.push(`Selected in table ${tableLabel(t)} (${many(t.rows.length, 'row')}, columns ${cols.map((c) => c.key).join(', ')}).`);
  const shown = shownLine(t);
  if (shown) lines.push(`The table holds only part of the whole data (${shown}; whole data in ${t.c.source!.file}). The rows below are rows of that part.`);
  // 여러 종류를 함께 골랐으면 먼저 무엇을 골랐는지 한 줄로 알린다(사람은 Ctrl 로 셀, 행, 열, 막대, 계열을 섞어 고른다)
  const selChart = sel.chart ? m.chartById.get(sel.chart) : undefined;
  const markWord = !selChart ? 'mark' : selChart.c.kind === 'pie' || selChart.c.kind === 'donut' ? 'slice' : selChart.c.kind === 'bar' || selChart.c.kind === 'hbar' ? 'bar' : 'point';
  const parts = [
    [sel.cells?.length ?? 0, 'cell'],
    [new Set(sel.rows ?? []).size, 'row'],
    [sel.columns?.length ?? 0, 'column'],
    [sel.marks?.length ?? 0, markWord],
    [sel.series?.length ?? 0, 'series'],
  ].filter(([n]) => (n as number) > 0) as Array<[number, string]>;
  if (parts.length > 1) {
    const words = parts.map(([n, w]) => many(n, w, w === 'series' ? w : `${w}s`));
    lines.push(`The person selected several things together: ${words.join(', ')}. Each part is below; read them together.`);
  }
  const missingRows: number[] = [];
  const rowOk = (i: number) => {
    if (i < t.rows.length) return true;
    if (!missingRows.includes(i)) missingRows.push(i);
    return false;
  };

  // 셀
  const cells = (sel.cells ?? []).filter((c) => rowOk(c.row));
  if (cells.length) {
    const byCol = new Map<string, number[]>();
    for (const c of cells) byCol.set(c.column, [...(byCol.get(c.column) ?? []), c.row]);
    lines.push(`Selected ${many(cells.length, 'cell')}:`);
    for (const c of cells.slice(0, MAX_SELECTION_LINES)) {
      const k = colAt.get(c.column);
      lines.push(k === undefined ? `- row ${c.row}, column ${c.column}: that column no longer exists` : `- row ${c.row}, ${columnLabel(cols[k])}: ${cellWord(t.rows[c.row][k])}`);
    }
    if (cells.length > MAX_SELECTION_LINES) lines.push(`- and ${num(cells.length - MAX_SELECTION_LINES)} more`);
    for (const [key, rows] of byCol) {
      const k = colAt.get(key);
      if (k === undefined || rows.length < 2) continue;
      lines.push(`Summary of the selected cells of ${columnLabel(cols[k])}: ${statsText(cols[k], columnStats(t, k, rows))}.`);
    }
  }

  // 행
  const rows = [...new Set((sel.rows ?? []).filter(rowOk))].sort((a, b) => a - b);
  if (rows.length) {
    const shownRows = rows.slice(0, PREVIEW_ROWS);
    lines.push(`Selected ${many(rows.length, 'row')}${rows.length > shownRows.length ? ` (the first ${shownRows.length} below)` : ''}:`);
    lines.push(rowsCsv(t, shownRows, { cellMax: 200 }));
    if (rows.length > 1) {
      const sums = cols.map((c, k) => (c.type === 'number' ? `${columnLabel(c)}: ${statsText(c, columnStats(t, k, rows))}` : null)).filter(Boolean);
      if (sums.length) lines.push(`Number columns over the selected rows:`, ...sums.map((x) => `- ${x}`));
    }
  }

  // 열
  for (const key of sel.columns ?? []) {
    const k = colAt.get(key);
    if (k === undefined) {
      lines.push(`The selected column ${key} ${was(key)} no longer exists.`);
      continue;
    }
    lines.push(`Selected column ${columnLabel(cols[k])} (${cols[k].type}${cols[k].unit ? `, ${cols[k].unit}` : ''}): ${statsText(cols[k], columnStats(t, k))}.`);
  }

  // 차트
  if (sel.chart) {
    const ch = m.chartById.get(sel.chart);
    if (!ch) {
      gone.push(sel.chart);
      lines.push(`The selected chart (${sel.chart}) ${was(sel.chart)} has since been removed.`);
    } else if (ch.c.table !== t.id) {
      lines.push(`Chart ${chartLabel(ch)} now draws table ${ch.c.table}, not ${t.id}.`);
      targets.push(ch.id);
    } else {
      targets.push(ch.id);
      lines.push(`In chart ${chartLabel(ch)} (${ch.c.kind}, x ${ch.c.x}, y ${ch.c.y.join(', ')}${ch.c.group ? `, one series per value of ${ch.c.group}` : ''}):`);
      const d = tcSeries(ch.c, t.c, t.rows);
      const byId = new Map(d.series.map((x) => [x.id, x]));
      const marks = sel.marks ?? [];
      for (const mk of marks.slice(0, MAX_SELECTION_LINES)) {
        const se = byId.get(mk.series);
        const p = se?.points.find((x) => x.row === mk.row);
        if (!se || !p) {
          lines.push(`- ${mk.series} at row ${mk.row}: not drawn any more`);
          continue;
        }
        const xText = d.mode === 'slices' ? q(p.label ?? '') : cellWord(t.rows[p.row][colAt.get(ch.c.x)!]);
        const share = d.mode === 'slices' ? ` (${tcFormat((p.y / se.points.reduce((a, x) => a + x.y, 0)) * 100, { step: 0.1 })}% of the whole)` : '';
        lines.push(`- ${d.mode === 'slices' ? 'slice' : d.kind === 'bar' || d.kind === 'hbar' ? 'bar' : 'point'} of series ${q(se.label)}: x ${xText}, y ${tcFormat(p.y)}${share}${p.size !== undefined ? `, size ${tcFormat(p.size)}` : ''} (row ${p.row})`);
        if (!targets.includes(ch.id)) targets.push(ch.id);
      }
      if (marks.length > MAX_SELECTION_LINES) lines.push(`- and ${num(marks.length - MAX_SELECTION_LINES)} more`);
      for (const id of sel.series ?? []) {
        const se = byId.get(id);
        if (!se) {
          lines.push(`- series ${id} ${was(id)} is not in the chart any more`);
          continue;
        }
        const ys = se.points.map((p) => p.y);
        const sum = ys.reduce((a, v) => a + v, 0);
        lines.push(`- series ${q(se.label)} (column ${se.column}${se.group !== null ? ` where ${ch.c.group} is ${q(se.group)}` : ''}): ${many(ys.length, 'point')}${ys.length ? `, from ${tcFormat(Math.min(...ys))} to ${tcFormat(Math.max(...ys))}, sum ${tcFormat(sum)}, mean ${tcFormat(sum / ys.length)}` : ''}`);
      }
      if (!marks.length && !(sel.series ?? []).length) lines.push('- the whole chart');
    }
  }
  if (missingRows.length) lines.push(`Rows ${missingRows.slice(0, 10).join(', ')}${missingRows.length > 10 ? ' and more' : ''} no longer exist (the table has ${many(t.rows.length, 'row')} now).`);
  if (!cells.length && !rows.length && !(sel.columns ?? []).length && !sel.chart) lines.push('The person selected the whole table.');
  lines.push('Change the table with rows.update, rows.set or table.set, sort it with rows.sort, and the chart with chart.set. The person cannot edit, sort or filter on the screen; row numbers are table rows from 0.');
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(table.md 6절, 8절) ---

const slug = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** 보기 조건(view). describe().views 에 밝힌 칸만 코어가 넘긴다. 값은 여기서 본다. */
const VIEW_KEYS = ['chart', 'background', 'table', 'offset', 'limit'];
const VIEWS = [
  { summary: 'See one chart', input: { chart: 'A chart id, such as ch1', background: '"white" (the default) or "none" for a transparent background' }, example: { chart: 'ch1' } },
  { summary: 'Read rows of one table as CSV text (read_content only; read_image draws charts, not tables)', input: { table: 'A table id, such as tb1', offset: 'The first row number to read, from 0. 0 if left out', limit: `How many rows to read, 1 to ${num(2000)}. 500 if left out` }, example: { table: 'tb1', offset: 0, limit: 500 } },
];
const READ_LIMIT = 500;
const MAX_READ = 2000;
/** read_content 한 번의 CSV 글. 코어의 한도(200,000자) 안에 들도록 넘으면 그 행에서 멈추고 이어 읽을 offset 을 적는다. */
const READ_CHARS = 150000;
/** 보기 없이 그리는 차트 수(read_image, read_content). */
export const MAX_PICTURES = 8;

type Fail = { error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE'; summary: string };
type ViewPick = { kind: 'chart'; ch: ChartNode; t: TableNode; background: 'white' | 'none' } | { kind: 'table'; t: TableNode; offset: number; limit: number };

function viewInput(m: Model, view: Record<string, unknown>): ViewPick | Fail {
  const extra = Object.keys(view).filter((k) => !VIEW_KEYS.includes(k));
  if (extra.length) return { error: 'INVALID_INPUT', summary: `The view does not know: ${extra.join(', ')}. It takes: ${VIEW_KEYS.join(', ')}` };
  const chartList = () => (m.charts.length ? m.charts.slice(0, 30).map((c) => chartLabel(c)).join(', ') : 'none');
  const tableList = () => (m.tables.length ? m.tables.slice(0, 30).map((t) => tableLabel(t)).join(', ') : 'none');
  if (view.chart !== undefined && view.table !== undefined) return { error: 'INVALID_INPUT', summary: 'Give chart or table, not both' };
  if (view.chart !== undefined) {
    if (view.offset !== undefined || view.limit !== undefined) return { error: 'INVALID_INPUT', summary: 'offset and limit go with table, not with chart' };
    if (typeof view.chart !== 'string' || view.chart === '') return { error: 'INVALID_INPUT', summary: `chart is a chart id such as ch1. Got: ${got(view.chart)}` };
    const ch = m.chartById.get(view.chart);
    if (!ch) return { error: 'TARGET_NOT_FOUND', summary: `There is no chart ${view.chart}. Charts: ${chartList()}` };
    const t = m.byId.get(ch.c.table);
    if (!t) return { error: 'INVALID_STATE', summary: `Chart ${view.chart} uses table ${ch.c.table}, which does not exist` };
    if (view.background !== undefined && view.background !== 'white' && view.background !== 'none') return { error: 'INVALID_INPUT', summary: `background is "white" or "none". Got: ${got(view.background)}` };
    return { kind: 'chart', ch, t, background: view.background === 'none' ? 'none' : 'white' };
  }
  if (view.table !== undefined) {
    if (view.background !== undefined) return { error: 'INVALID_INPUT', summary: 'background goes with chart, not with table' };
    if (typeof view.table !== 'string' || view.table === '') return { error: 'INVALID_INPUT', summary: `table is a table id such as tb1. Got: ${got(view.table)}` };
    const t = m.byId.get(view.table);
    if (!t) return { error: 'TARGET_NOT_FOUND', summary: `There is no table ${view.table}. Tables: ${tableList()}` };
    const offset = view.offset === undefined ? 0 : view.offset;
    const limit = view.limit === undefined ? READ_LIMIT : view.limit;
    if (!Number.isInteger(offset) || (offset as number) < 0) return { error: 'INVALID_INPUT', summary: `offset is a row number from 0. Got: ${got(view.offset)}` };
    if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_READ) return { error: 'INVALID_INPUT', summary: `limit is 1 to ${num(MAX_READ)} rows. Got: ${got(view.limit)}` };
    if ((offset as number) > 0 && (offset as number) >= t.rows.length) return { error: 'INVALID_INPUT', summary: `offset ${offset} is past the last row. Table ${t.id} has ${many(t.rows.length, 'row')}` };
    return { kind: 'table', t, offset: offset as number, limit: limit as number };
  }
  return { error: 'INVALID_INPUT', summary: `A view needs chart (a chart id) or table (a table id). Charts: ${chartList()}. Tables: ${tableList()}` };
}

/** 차트 그림의 아래 줄: 큰 데이터의 보이는 부분. */
const chartNote = (t: TableNode) => shownLine(t);

function chartScene(ch: ChartNode, t: TableNode, background: 'white' | 'none' = 'white') {
  return tcChartScene(ch.c, t.c, t.rows, { note: chartNote(t), background });
}

const SVG_HEAD = '<svg xmlns="http://www.w3.org/2000/svg" ';

/** 차트 여럿을 위아래로 이은 그림. 차트마다의 SVG 글을 안쪽 svg 로 둔다. */
function stackSvg(texts: string[]): string {
  if (texts.length === 1) return texts[0];
  const W = TC_SIZE.width;
  const H = TC_SIZE.height;
  const kids = texts.map((t, i) => (t.startsWith(SVG_HEAD) ? `<svg y="${i * H}" ${t.slice(SVG_HEAD.length)}` : t));
  return `${SVG_HEAD}viewBox="0 0 ${W} ${H * texts.length}" width="${W}" height="${H * texts.length}">${kids.join('')}</svg>`;
}

/**
 * 보기 없이 그리는 차트 그림(read_image, 저장, read_content)의 한도. 그리기 전에 점의 수(행 수 곱하기 y 열 수)로 어림하고, 그린 뒤 SVG 의
 * 바이트도 더해 본다. 넘으면 거기서 멈춘다. 첫 차트는 언제나 그린다. QuickJS 의 2초(그때의 호출 한도, 지금은 10초)와 코어의 출력 1MB 안에 들도록 쟀다(13절).
 */
export const PICTURE_POINTS = 50000;
export const PICTURE_BYTES = 900000;
/** UTF-8 바이트 수(ASCII 가 아닌 글자는 3바이트로 어림한다). */
const utf8Bytes = (t: string) => t.length + (t.match(/[^\x00-\x7f]/g)?.length ?? 0) * 2;

function drawCharts(m: Model): { drawn: Array<{ ch: ChartNode; svg: string }>; all: ChartNode[] } {
  const list = m.charts.filter((c) => m.byId.has(c.c.table));
  const drawn: Array<{ ch: ChartNode; svg: string }> = [];
  let points = 0;
  let bytes = 0;
  for (const ch of list) {
    if (drawn.length >= MAX_PICTURES) break;
    const t = m.byId.get(ch.c.table)!;
    const est = t.rows.length * (ch.c.kind === 'pie' || ch.c.kind === 'donut' ? 1 : ch.c.y.length);
    if (drawn.length && points + est > PICTURE_POINTS) break;
    const svg = tcSvgText(chartScene(ch, t).svg);
    const size = utf8Bytes(svg);
    if (drawn.length && bytes + size > PICTURE_BYTES) break;
    drawn.push({ ch, svg });
    points += est;
    bytes += size;
  }
  return { drawn, all: list };
}

const metaOf = (req: { revision?: string } | undefined) => `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`;

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  const format = req?.format ?? 'svg';
  if (format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `${TITLE} output is svg (a chart picture; the core makes PNG from it). It does not make ${String(req?.format)}. The person saves a table as CSV on the screen` };
  const m = buildModel(s);
  const view = req?.view;
  if (view !== undefined && view !== null) {
    if (!isObject(view)) return { error: 'INVALID_INPUT' as const, summary: `The view is an object like { "chart": "ch1" }. Got: ${got(view)}` };
    if (Object.keys(view).length > 0) {
      const v = viewInput(m, view);
      if ('error' in v) return v;
      if (v.kind === 'table') return { error: 'INVALID_INPUT' as const, summary: `A table view is for read_content, which gives the rows as CSV text. read_image and saving draw charts: give { "chart": "<chart id>" }${v.t.charts.length ? `, such as { "chart": "${v.t.charts[0].id}" }` : `. Table ${v.t.id} has no chart yet`}` };
      const { svg, info } = chartScene(v.ch, v.t, v.background);
      const basis = { revision: req?.revision ?? null, chart: v.ch.id, table: v.t.id, digest: v.t.digest, background: v.background, marks: info.marks, meta: metaOf(req) };
      return { ok: true as const, mediaType: SVG_MEDIA, fileName: `${slug(v.ch.c.name) || v.ch.id}${v.background === 'none' ? '-transparent' : ''}.svg`, content: tcSvgText(svg), basis };
    }
  }
  const { drawn, all: drawable } = drawCharts(m);
  if (!drawable.length) return { error: 'INVALID_STATE' as const, summary: m.tables.length ? 'There are no charts yet. Add one with chart.add' : 'There are no tables or charts yet. Make a table with table.add or table.csv, then a chart with chart.add' };
  return {
    ok: true as const,
    mediaType: SVG_MEDIA,
    fileName: drawn.length === 1 ? `${slug(drawn[0].ch.c.name) || drawn[0].ch.id}.svg` : 'charts.svg',
    content: stackSvg(drawn.map((d) => d.svg)),
    basis: { revision: req?.revision ?? null, charts: drawn.map((d) => d.ch.id), left: drawable.length - drawn.length, meta: metaOf(req) },
  };
}

// --- 내용 읽기(read_content) ---

/** 표의 행을 CSV 글로(보기 { table, offset, limit }). 글이 길면 중간에 멈추고 이어 읽을 offset 을 적는다. */
function tableRead(t: TableNode, offset: number, limit: number): string {
  const end = Math.min(t.rows.length, offset + limit);
  const lines = [`Table ${tableLabel(t)}: ${many(t.rows.length, 'row')}, columns ${t.c.columns.map((c) => `${c.key} (${c.type}${c.unit ? `, ${c.unit}` : ''})`).join(', ')}.`];
  const src = shownLine(t);
  if (src) lines.push(`${src}. Whole data in ${t.c.source!.file}.`);
  if (!t.rows.length) {
    lines.push('No rows yet.');
    return lines.join('\n');
  }
  const body: string[] = [];
  let chars = 0;
  let i = offset;
  for (; i < end; i += 1) {
    const line = csvRow(t, i);
    if (chars + line.length > READ_CHARS && body.length) break;
    body.push(line);
    chars += line.length + 1;
  }
  lines.push(`Rows ${offset} to ${i - 1} as CSV (# is the row number):`, csvHead(t), ...body);
  if (i < t.rows.length) lines.push(`More rows follow. Read on with the view { "table": "${t.id}", "offset": ${i}, "limit": ${Math.min(MAX_READ, limit)} }.`);
  return lines.join('\n');
}

/** 차트 하나가 쓴 값의 글(보기 { chart }). 그림과 함께 읽는다. */
function chartRead(t: TableNode, ch: ChartNode): string {
  const keys = [ch.c.x, ...ch.c.y, ch.c.group, ch.c.size].filter((k): k is string => k !== null);
  const at = keys.map((k) => t.c.columns.findIndex((c) => c.key === k)).filter((k) => k >= 0);
  const sub: TableNode = { ...t, c: { ...t.c, columns: at.map((k) => t.c.columns[k]) }, rows: t.rows.map((r) => at.map((k) => r[k] ?? null)) };
  const n = Math.min(sub.rows.length, READ_LIMIT);
  return [
    chartLine(t, ch),
    ...(shownLine(t) ? [`${shownLine(t)}.`] : []),
    `The values it uses${n < sub.rows.length ? ` (first ${num(n)} of ${many(sub.rows.length, 'row')}; read the rest with the view { "table": "${t.id}", "offset": ${n} })` : ''}:`,
    rowsCsv(sub, range(0, n), { cellMax: 200 }),
  ].join('\n');
}

function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }) {
  const m = buildModel(s);
  if (req?.view && Object.keys(req.view).length) {
    const v = viewInput(m, req.view);
    if ('error' in v) return v;
    if (v.kind === 'table') return { parts: [{ type: 'text' as const, text: tableRead(v.t, v.offset, v.limit) }] };
    return {
      parts: [
        { type: 'text' as const, text: `${chartRead(v.t, v.ch)}\nThe picture below is the chart as the person sees it.` },
        { type: 'svg' as const, svg: tcSvgText(chartScene(v.ch, v.t, v.background).svg), label: `chart ${chartLabel(v.ch)}` },
      ],
    };
  }
  if (!m.tables.length) return { parts: [{ type: 'text' as const, text: noTablesText() }] };
  const head = `${TITLE}: ${many(m.tables.length, 'table')}, ${many(m.charts.length, 'chart')}. ${READ_HEAD}`;
  const budget = countBudget();
  const text = [head, ...m.tables.map((t) => tableLines(m, t, s.files, undefined, { budget }).join('\n'))].join('\n\n');
  const { drawn, all: charts } = drawCharts(m);
  const n = drawn.length;
  const tail = n
    ? `\n\nThe ${n === 1 ? 'picture' : 'pictures'} below ${n === 1 ? 'is the chart' : 'are the charts'} as the person sees ${n === 1 ? 'it' : 'them'}.${charts.length > n ? ` Only the first ${many(n, 'chart')} ${n === 1 ? 'has a picture' : 'have pictures'} here (large charts take the room). See another with the view { "chart": "${charts[n].id}" }.` : ''}`
    : '';
  return {
    parts: [{ type: 'text' as const, text: text + tail }, ...drawn.map((d) => ({ type: 'svg' as const, svg: d.svg, label: `chart ${chartLabel(d.ch)}` }))],
  };
}

// --- 데이터 넘기기(draft_plugin_exchange.md, plugin-guide.md 3.12절) ---
// 내보내기는 표 하나를 열과 행으로 낸다. 큰 데이터의 표(source)는 행 대신 그 작업 파일 id(rowsFile)를 낸다. 들이기는 열이 정해지지 않은 표
// (columns: 'open')를 받아 새 표를 만들거나, at 의 표에 열 key 로 맞춰 행을 더하거나 바꾼다. 표와 행은 조작(table.add, table.set, rows.append,
// rows.set, source.set)을 그대로 불러 쓰므로 한도와 검사가 같다. 표의 행에는 id 가 없으므로 다시 들여 같은 행을 고치려면 AI 가 열쇠 열
// (options.key)을 주고 update 로 들인다. 열쇠가 되풀이되거나 비면 짐작하지 않고 거절한다(rawdev 2026-12-07, draft_plugin_exchange.md 13절 18번).

interface ExColumn {
  key: string;
  name: string;
  type: string;
  unit?: string;
}

const NEW_TABLE_NAME = 'Imported table';
const IMPORT_SHOWN = 'no rows chosen yet (imported from another screen)';
/** 거절 글에 적는 맞지 않는 셀의 수. */
const BAD_CELLS_SHOWN = 5;
/** update 의 거절 글에 적는 열쇠의 수(모든 까닭을 합쳐)와, 되풀이된 열쇠 하나에 적는 행 번호의 수. */
const BAD_KEYS_SHOWN = 20;
const KEY_ROWS_SHOWN = 5;
const isEmptyCell = (v: unknown) => v === null || v === undefined || v === '';
/** 방법 하나에만 쓰는 options. 다른 방법에 주면 거절한다. */
const OPTION_MODE: Record<string, string> = { key: 'update', removeMissing: 'update', skipExisting: 'append' };

const EXTRA_MEANING = {
  tableName: 'Name of the table',
  rowsFileInfo: '{ rows, shown }: the number of data rows in rowsFile and how the table chose the rows it shows from that file',
};

/** 조작이 낸 변경을 얹은 상태. 다음 조작이 앞 조작의 결과를 본다. */
function applied(s: S, changes: Change[]): S {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
  }
  return { ...s, records };
}

/** 같은 record 의 변경은 뒤의 것으로 합친다. 새로 만드는 record 의 prefix 는 지킨다. 만들고 바로 지운 record 는 뺀다(HTML 디자인의 merge 와 같다). */
function merge(a: Change[], b: Change[]): Change[] {
  const out = [...a];
  for (const c of b) {
    const at = out.findIndex((x) => x.id === c.id);
    if (at < 0) out.push(c);
    else out[at] = { ...out[at], ...c, ...(out[at].prefix && !c.prefix ? { prefix: out[at].prefix } : {}) };
  }
  return out.filter((c) => !(c.after === null && c.prefix));
}

const columnMeaning = (c: TcColumn) => `${c.name} (${c.type}${c.unit ? `, in ${c.unit}` : ''})`;

/**
 * 표 하나를 내보낸다. 범위가 없으면 화면의 하나뿐인 표이고, 표가 여럿이면 표 id 를 달라고 거절한다. records 는 표나 그 차트, 행 조각의 id 이고 표
 * 하나여야 한다. 사람이 보낸 선택은 그것이 닿는 행(행, 셀, 막대의 행)과 열(열, 셀의 열)만 내고, 행을 골랐으면 원래 행 번호를 rowIndex 로 둔다.
 * 큰 데이터의 표는 행을 고르지 않았으면 rowsFile 로 그 파일을 가리킨다.
 */
function exportData(s: S, req: ExportRequest): ExchangeData {
  const m = buildModel(s);
  const scope = req?.scope ?? null;
  const ask = (id: string) => `Export one table at a time: give scope { "records": ["${id}"] }`;
  let t: TableNode | undefined;
  let rowPick: number[] | null = null;
  let colPick: Set<string> | null = null;
  if (scope?.selection) {
    const problem = selectionProblem(scope.selection.payload);
    if (problem) throw new Reject('INVALID_INPUT', `${problem}. Export a table with scope { "records": [table id] } instead`);
    const sel = scope.selection.payload as TableSelection;
    t = m.byId.get(sel.table);
    if (!t) throw new Reject('TARGET_NOT_FOUND', `Table ${sel.table} of the selection is no longer on this screen. Ask the person to select again, or export a table with scope { "records": [table id] }`);
    const n = t.rows.length;
    const rows = new Set([...(sel.rows ?? []), ...(sel.cells ?? []).map((c) => c.row), ...(sel.marks ?? []).map((p) => p.row)]);
    const cols = new Set([...(sel.columns ?? []), ...(sel.cells ?? []).map((c) => c.column)]);
    if (rows.size) {
      rowPick = [...rows].filter((r) => r < n).sort((a, b) => a - b);
      if (!rowPick.length) throw new Reject('TARGET_NOT_FOUND', `The selected rows are no longer in table ${label(s, t.id)} (it has ${many(n, 'row')}). Ask the person to select again`);
    }
    if (cols.size) {
      colPick = new Set(t.c.columns.filter((c) => cols.has(c.key)).map((c) => c.key));
      if (!colPick.size) throw new Reject('TARGET_NOT_FOUND', `The selected columns are no longer in table ${label(s, t.id)}. Columns: ${columnList(t.c.columns)}`);
    }
  } else if (scope?.records?.length) {
    const tables = new Set<string>();
    for (const id of scope.records) {
      const r = s.records[id];
      if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${id} on this screen`);
      tables.add(r.type === 'chart' ? chartC(r).table : r.type === 'rows' ? rowsC(r).table : r.id);
    }
    if (tables.size > 1) throw new Reject('INVALID_INPUT', `scope names ${many(tables.size, 'table')} (${[...tables].map((id) => label(s, id)).join(', ')}). ${ask([...tables][0])}`);
    t = m.byId.get([...tables][0]);
    if (!t) throw new Reject('INVALID_INPUT', `${scope.records[0]} is not a table, a chart or rows of a table. ${ask(m.tables[0]?.id ?? 'tb1')}`);
  } else {
    if (!m.tables.length) throw new Reject('INVALID_STATE', 'This screen has no table to export');
    if (m.tables.length > 1) throw new Reject('INVALID_INPUT', `This screen has ${many(m.tables.length, 'table')}: ${m.tables.map((x) => label(s, x.id)).join(', ')}. ${ask(m.tables[0].id)}`);
    t = m.tables[0];
  }
  const cols = colPick ? t.c.columns.filter((c) => colPick!.has(c.key)) : t.c.columns;
  const at = cols.map((c) => t!.c.columns.indexOf(c));
  const fields: Record<string, string> = Object.fromEntries(cols.map((c) => [c.key, columnMeaning(c)]));
  const extra = (k: keyof typeof EXTRA_MEANING) => {
    if (!(k in fields)) fields[k] = EXTRA_MEANING[k];
  };
  extra('tableName');
  const columns = cols.map((c): ExColumn => ({ key: c.key, name: c.name, type: c.type, ...(c.unit ? { unit: c.unit } : {}) }));
  const notIncluded: ExchangeNote[] = t.charts.length ? [{ what: 'charts', count: t.charts.length, note: 'Charts are drawn from the table on this screen and do not go with the data' }] : [];
  const source = t.c.source;
  if (source && !rowPick) {
    extra('rowsFileInfo');
    notIncluded.push({ what: 'rows shown in the table', count: t.rows.length, note: `The table shows rows chosen from the file (${source.shown}). Only the file goes with the data; send a selection of rows to export the shown rows` });
    return { shape: 'table', fields, columns, rowsFile: source.file, tableName: t.c.name, rowsFileInfo: { rows: source.rows, shown: source.shown }, notIncluded };
  }
  if (source) notIncluded.push({ what: 'whole data file', note: `The table shows a part of work file ${source.file} (${many(source.rows, 'row')}): ${source.shown}. Export the table without picking rows to point to the whole file` });
  const rows = (rowPick ?? range(0, t.rows.length)).map((i) => at.map((k) => t!.rows[i][k] ?? null));
  return { shape: 'table', fields, columns, rows, ...(rowPick ? { rowIndex: rowPick } : {}), tableName: t.c.name, ...(notIncluded.length ? { notIncluded } : {}) };
}

/** 한 줄의 이름으로(새 표와 열의 이름). 줄 바꿈과 제어 글자는 빈칸으로 바꾸고 길면 자른다. */
const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim() : '');

/**
 * 데이터의 열을 table.add 와 table.set 이 받는 열로. key 가 열 key 의 규칙에 맞지 않으면 빼서 이름에서 만들게 한다. 이름이 없으면 key 를 쓰고,
 * 이름이 겹치면(표의 열 이름은 하나씩이다) 뒤에 key 를 붙인다. taken 은 이미 쓰는 이름이다.
 */
function newColumns(columns: ExColumn[], taken: Iterable<string> = []): Array<Record<string, unknown>> {
  const names = new Set(taken);
  return columns.map((c) => {
    const base = oneLine(c.name, MAX_NAME) || oneLine(c.key, MAX_NAME) || 'Column';
    let name = base;
    for (let n = 1; names.has(name); n += 1) name = oneLine(`${base} (${n === 1 ? c.key : `${c.key} ${n}`})`, MAX_NAME);
    names.add(name);
    const unit = oneLine(c.unit, MAX_UNIT);
    return { ...(KEY.test(c.key) ? { key: c.key } : {}), name, type: c.type, ...(unit ? { unit } : {}) };
  });
}

/**
 * 데이터의 행을 표의 셀로. types 는 데이터의 열마다 들어갈 열의 종류이고, null 이면 그 열은 들이지 않는다. 글 셀은 CSV 의 칸처럼 열 종류로 읽고
 * (cellOf, 숫자 열의 "120" 은 수), 모든 셀을 rows.append 와 같은 규칙(cellInput)으로 본다. 맞지 않는 셀은 모아 앞의 몇 개를 적어 거절한다.
 */
function importCells(rows: unknown[][], types: Array<ColumnType | null>, keys: string[], rowIndex: number[] | null, ctx: CallContext): Cell[][] {
  const bad: string[] = [];
  let count = 0;
  const out = rows.map((r, i) =>
    types.map((type, k) => {
      if (type === null) return null;
      const v = r[k];
      try {
        return cellInput(typeof v === 'string' && type !== 'text' ? cellOf(v, type) : v, `data row ${rowIndex ? rowIndex[i] : i}, column ${keys[k]}`, ctx);
      } catch (e) {
        if (!(e instanceof Reject)) throw e;
        count += 1;
        if (bad.length < BAD_CELLS_SHOWN) bad.push(e.message);
        return null;
      }
    }),
  );
  if (count) {
    throw new Reject('INVALID_INPUT', `${many(count, 'cell')} of the data cannot go into a table: ${bad.join('; ')}${count > bad.length ? `; and ${num(count - bad.length)} more` : ''}. Change them with map (as or values) or leave the column out with drop, and import again`);
  }
  return out;
}

/**
 * 열쇠와 같은 행을 견줄 때의 셀 값. 들이기가 셀을 읽는 것처럼 열 종류로 읽는다(숫자 열의 글 "12" 는 수 12, 날짜 열은 앞뒤 빈칸을 뺀다).
 * 글 열의 수와 참거짓은 화면에 보이는 그 글로 본다. 글은 쓴 그대로이고 대소문자나 빈칸을 고치지 않는다. 빈 칸은 null 이다.
 */
function sameValue(v: Cell | undefined, type: ColumnType): Cell {
  if (isEmptyCell(v)) return null;
  if (typeof v === 'string') return type === 'text' ? v : cellOf(v, type);
  return type === 'text' ? String(v) : (v as Cell);
}
/** 견줄 값들을 하나의 글로. JSON 이라 수 12 와 글 "12" 가 다르다. */
const valuesKey = (values: Cell[]) => JSON.stringify(values);
const shownValue = (v: Cell) => JSON.stringify(typeof v === 'string' && v.length > 40 ? `${v.slice(0, 40)}...` : v);
const shownKey = (values: Cell[]) => (values.length === 1 ? shownValue(values[0]) : `(${values.map(shownValue).join(', ')})`);
const rowList = (word: string, rows: number[]) =>
  `${word} ${rows.length > KEY_ROWS_SHOWN ? `${rows.slice(0, KEY_ROWS_SHOWN).join(', ')} and ${num(rows.length - KEY_ROWS_SHOWN)} more` : rows.length === 1 ? rows[0] : `${rows.slice(0, -1).join(', ')} and ${rows[rows.length - 1]}`}`;

/**
 * update 의 열쇠. 행마다 열쇠 열(at 은 표의 열 차례)의 값을 읽어 하나의 글로 만든다. 빈 열쇠 칸과 되풀이된 열쇠를 모은다.
 * label 은 행 번호(거절 글에 적는 것)이고, 되풀이는 처음 나온 차례로 둔다.
 */
function rowKeys(rows: Cell[][], at: number[], types: ColumnType[], names: string[], label: (i: number) => number) {
  const keys: string[] = new Array(rows.length);
  const empty: Array<{ row: number; columns: string[] }> = [];
  const first = new Map<string, number>();
  const repeats = new Map<string, { values: Cell[]; rows: number[] }>();
  rows.forEach((r, i) => {
    const values = at.map((k) => sameValue(r[k], types[k]));
    const blank = names.filter((_, j) => values[j] === null);
    if (blank.length) {
      empty.push({ row: label(i), columns: blank });
      return;
    }
    const key = valuesKey(values);
    keys[i] = key;
    const was = first.get(key);
    if (was === undefined) first.set(key, i);
    else {
      const rep = repeats.get(key);
      if (rep) rep.rows.push(label(i));
      else repeats.set(key, { values, rows: [label(was), label(i)] });
    }
  });
  return { keys, empty, repeats: [...repeats.values()], first };
}

/**
 * 열쇠가 비었거나 되풀이된 곳을 모아 거절한다. 모든 까닭을 합쳐 앞의 20개를 적고, 데이터의 행과 표의 행이 어떻게 번호를 매기는지 밝힌다.
 * 아무것도 들이지 않는다. 짐작해서 맞추면 다른 행의 값을 덮어쓸 수 있기 때문이다(rawdev 2026-12-07).
 */
function keyRefusal(table: string, keyWord: string, data: ReturnType<typeof rowKeys>, now: ReturnType<typeof rowKeys>): Reject | null {
  let room = BAD_KEYS_SHOWN;
  const part = (what: string, entries: string[]) => {
    if (!entries.length) return [];
    const shown = entries.slice(0, Math.max(0, room));
    room -= shown.length;
    const more = entries.length - shown.length;
    return [shown.length ? `${what}: ${shown.join(', ')}${more ? `, and ${num(more)} more` : ''}` : `${what} too (${num(more)} more)`];
  };
  const emptyEntry = (word: string) => (e: { row: number; columns: string[] }) => `${word} ${e.row} (${e.columns.join(', ')})`;
  const repeatEntry = (word: string) => (e: { values: Cell[]; rows: number[] }) => `${shownKey(e.values)} at ${rowList(word, e.rows)}`;
  const parts = [
    ...part('the key is empty in the data', data.empty.map(emptyEntry('data row'))),
    ...part('the key repeats in the data', data.repeats.map(repeatEntry('data rows'))),
    ...part(`the key is empty in table ${table}`, now.empty.map(emptyEntry('table row'))),
    ...part(`the key repeats in table ${table}`, now.repeats.map(repeatEntry('table rows'))),
  ];
  if (!parts.length) return null;
  return new Reject(
    'INVALID_INPUT',
    `Cannot update table ${table} by key ${keyWord}, because a key must name one row and must not be empty: ${parts.join('; ')}. Nothing was imported. Choose more key columns in options.key so that each row has its own key, or ask the person to clean the data. Data row numbers count from 0, or are the rowIndex of the data when it has one (after select.rows, the row numbers before the cut); table row numbers count from 0, as the screen shows them`,
  );
}

/**
 * 데이터를 표로 들인다. place 가 없으면 new 다.
 * - new: 데이터의 열과 행으로 새 표(table.add). 이름은 options.name, 데이터의 tableName, 아니면 "Imported table" 이다.
 * - append, replace: at 의 표에 열 key 로 맞춰 행을 더하거나(rows.append) 모두 바꾼다(rows.set). 표에 없는 데이터의 열은 options.addColumns 이면
 *   table.set 으로 더하고, 아니면 빼고 dropped 에 적는다. 데이터에 없는 표의 열은 빈 칸이다. append 에 options.skipExisting 을 주면 모든 열의
 *   값이 표의 어느 행과 같은 데이터 행은 더하지 않는다. 데이터 안에서 되풀이되는 행은 그대로 더한다(실제 데이터에 같은 행이 있을 수 있다).
 * - update: options.key 의 열(map 뒤의 표 열 key)로 데이터 행과 표 행을 맞춘다. 맞는 행은 데이터에 있는 열의 셀만 바꾸고, 새 열쇠의 행은 끝에
 *   더하고, 데이터에 없는 표 행은 남긴다(options.removeMissing 이면 지운다). 열쇠가 데이터나 표 안에서 되풀이되거나 열쇠 칸이 비면 아무것도
 *   들이지 않고 거절한다. 미리보기도 같은 검사를 지나므로 AI 는 쓰기 전에 안다. 쓰기는 rows.set 하나다.
 * - rowsFile(큰 표): 행을 읽지 못하므로 new 만 되고, 새 표가 source.set 으로 그 파일을 가리킨다. 보일 부분은 AI 가 넣는다.
 */
function importData(s: S, input: { data: ExchangeData; instructions: Pick<ImportInstructions, 'select' | 'place' | 'options'> }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'table') throw new Reject('INVALID_INPUT', `This screen takes table data, not ${d.shape}`);
  const ins = input.instructions ?? {};
  const mode = ins.place?.mode ?? 'new';
  const opt = ins.options ?? {};
  const columns = d.columns as ExColumn[];
  const keys = columns.map((c) => c.key);
  // 조작마다 임시 이름의 번호를 나눈다(앞 조작이 만든 조각과 겹치지 않게)
  const step = (n: number) => (k: number) => `$~${ctx.stepIndex}.${n * 1000 + k}`;
  const end = (t: string) => (/[.?!]$/.test(t) ? t : `${t}.`);
  const tableName = () => oneLine(opt.name, 1000) || oneLine(d.tableName, MAX_NAME) || NEW_TABLE_NAME;
  if (!['new', 'append', 'replace', 'update'].includes(mode)) throw new Reject('INVALID_INPUT', `place.mode is new, append, replace or update. Got: ${got(mode)}`);
  for (const [k, only] of Object.entries(OPTION_MODE)) {
    if (opt[k] !== undefined && mode !== only) throw new Reject('INVALID_INPUT', `options.${k} is only for place ${only}. Leave it out with place ${mode}`);
  }

  if (typeof d.rowsFile === 'string') {
    const file = d.rowsFile;
    if (ins.select) throw new Reject('INVALID_INPUT', `The rows of this table are in work file ${file}, which this screen does not read, so select.rows and select.where cannot pick rows here. Leave them out to import a new table that points to the file, or export a selection of rows on the source screen`);
    if (mode !== 'new') {
      throw new Reject('INVALID_INPUT', `The rows of this table are in work file ${file} (a large table), which this screen does not read, so they cannot be ${mode === 'update' ? 'matched with the rows of' : 'added to'} table ${ins.place?.at ?? ''}. Import a smaller part (export a selection of rows on the source screen), or import it with place new: the new table points to the whole file (source.set) and you put the part to show in it`);
    }
    const info = d.rowsFileInfo;
    if (!isObject(info) || !Number.isInteger(info.rows) || (info.rows as number) < 0) {
      throw new Reject('INVALID_INPUT', `The data does not say how many rows work file ${file} has (rowsFileInfo.rows), so this screen cannot point a new table to it. Make the table with table.add and send source.set { table, file, rows, shown } yourself`);
    }
    const add = OPERATIONS['table.add'](s, { name: tableName(), columns: newColumns(columns) }, step(0), ctx);
    const src = OPERATIONS['source.set'](applied(s, add.changes), { table: step(0)(0), file, rows: info.rows, shown: IMPORT_SHOWN }, step(1), ctx);
    return { changes: merge(add.changes, src.changes), summary: `${end(add.summary)} ${end(src.summary)} Put the part of the file to show in the table with rows.set, and say how you chose it with source.set.` };
  }

  const rows = d.rows as unknown[][];
  const rowIndex = Array.isArray(d.rowIndex) ? (d.rowIndex as number[]) : null;
  if (mode === 'new') {
    const defs = newColumns(columns);
    const made = columnsInput(defs, ctx).columns;
    const cells = importCells(rows, made.map((c) => c.type), keys, rowIndex, ctx);
    const add = OPERATIONS['table.add'](s, { name: tableName(), columns: defs, rows: cells }, step(0), ctx);
    return { changes: add.changes, summary: end(add.summary) };
  }

  const target = need(s, ins.place?.at, 'table', 'place.at');
  const t = tableNow(s, target.id);
  let state = s;
  let changes: Change[] = [];
  const summaries: string[] = [];
  const dropped: ExchangeNote[] = [];
  const missing = columns.filter((c) => !t.c.columns.some((x) => x.key === c.key));
  if (!rows.length) {
    throw new Reject(
      'INVALID_INPUT',
      mode === 'append' ? 'The data has no rows, so there is nothing to append'
      : mode === 'update' ? 'The data has no rows, so there is nothing to update'
      : `The data has no rows. Replacing would empty table ${label(s, t.r.id)}; send rows.set with rows [] if that is what the person wants`,
    );
  }
  // update 의 열쇠 열. 표에도 데이터에도 있어야 한다(더할 열은 표의 행에 값이 없으므로 열쇠가 되지 못한다)
  let keyCols: string[] = [];
  if (mode === 'update') {
    const howKey = 'options.key is the list of table column keys (after map) that together name one row, such as ["id"] or ["month", "region"]';
    if (opt.key === undefined) throw new Reject('INVALID_INPUT', `place update needs options.key. Table rows have no ids, so update matches data rows to table rows by key columns. ${howKey}. To add rows use append, to rewrite all rows use replace`);
    if (!Array.isArray(opt.key) || opt.key.length === 0 || !opt.key.every((k) => typeof k === 'string')) throw new Reject('INVALID_INPUT', `${howKey}. Got: ${got(opt.key)}`);
    keyCols = [...new Set(opt.key as string[])];
    for (const k of keyCols) {
      if (!t.c.columns.some((c) => c.key === k)) throw new Reject('INVALID_INPUT', `options.key names ${k}, which is not a column key of table ${label(s, t.r.id)}. Columns: ${columnList(t.c.columns)}`);
      if (!keys.includes(k)) throw new Reject('INVALID_INPUT', `options.key names ${k}, which is not a column of the data after map and drop (data columns: ${keys.join(', ')}). Map the data column that holds the key to ${k}`);
    }
  }
  if (missing.length && opt.addColumns === true) {
    const added = newColumns(missing, t.c.columns.map((c) => c.name));
    const set = OPERATIONS['table.set'](s, { table: t.r.id, columns: [...t.c.columns.map((c) => ({ key: c.key })), ...added] }, step(0), ctx);
    changes = set.changes;
    summaries.push(set.summary);
    state = applied(s, set.changes);
  } else if (missing.length) {
    for (const c of missing) {
      const k = columns.indexOf(c);
      dropped.push({ what: `field ${c.key}`, count: rows.filter((r) => !isEmptyCell(r[k])).length, note: `table ${t.r.id} has no column ${c.key}. Map it to a column key, or give options.addColumns true to add it` });
    }
  }
  // 더한 열은 표의 끝에 데이터의 차례로 붙는다. key 가 열 key 의 규칙에 맞지 않아 새로 만든 열도 그 자리로 찾는다
  const tableCols = tableC(state.records[t.r.id]).columns;
  const grew = tableCols.length > t.c.columns.length;
  const at = columns.map((c) => {
    const k = t.c.columns.findIndex((x) => x.key === c.key);
    return k >= 0 ? k : grew ? t.c.columns.length + missing.indexOf(c) : -1;
  });
  if (!at.some((k) => k >= 0)) {
    throw new Reject('INVALID_INPUT', `None of the data columns (${keys.join(', ')}) is a column of table ${label(s, t.r.id)} (${columnList(t.c.columns)}). Give map from the data columns to the column keys of the table, or options.addColumns true`);
  }
  const cells = importCells(rows, at.map((k) => (k >= 0 ? tableCols[k].type : null)), keys, rowIndex, ctx);
  const full = cells.map((r) => {
    const out: Cell[] = new Array(tableCols.length).fill(null);
    at.forEach((k, j) => {
      if (k >= 0) out[k] = r[j];
    });
    return out;
  });
  const left = missing.length && opt.addColumns !== true ? ` ${many(missing.length, 'data column')} ${missing.length === 1 ? 'is' : 'are'} not in the table and ${missing.length === 1 ? 'was' : 'were'} left out (${missing.map((c) => c.key).join(', ')}); see dropped.` : '';
  /** 행을 쓰는 조작(없으면 행은 그대로)의 변경을 더하고 요약을 맺는다. */
  const finish = (put: { changes: Change[] } | null, summary: string): ImportOk => {
    if (put) changes = merge(changes, put.changes);
    summaries.push(summary);
    return { changes, summary: `${summaries.map(end).join(' ')}${left}`, ...(dropped.length ? { dropped } : {}) };
  };
  const types = tableCols.map((c) => c.type);
  const name = label(s, t.r.id);

  if (mode === 'update') {
    const now = tableNow(state, t.r.id).rows;
    const kAt = keyCols.map((k) => tableCols.findIndex((c) => c.key === k));
    const keyWord = keyCols.length === 1 ? keyCols[0] : `(${keyCols.join(', ')})`;
    const inData = rowKeys(full, kAt, types, keyCols, (i) => (rowIndex ? rowIndex[i] : i));
    const inTable = rowKeys(now, kAt, types, keyCols, (i) => i);
    const refused = keyRefusal(name, keyWord, inData, inTable);
    if (refused) throw refused;
    const has = [...new Set(at.filter((k) => k >= 0))];
    const u = updateRows(now, full, inData.keys, inTable.first, has, opt.removeMissing === true);
    const counts = `${many(u.changed, 'row')} changed, ${many(u.same, 'row')} already the same, ${many(u.added, 'row')} added at the end, ${many(u.kept, 'row')} not in the data kept, ${many(u.removed, 'row')} removed`;
    const ask = u.kept ? `. options.removeMissing true would remove the ${many(u.kept, 'row')} not in the data; ask the person first` : '';
    const untouched = tableCols.filter((_, k) => !has.includes(k)).map((c) => c.key);
    const keep = untouched.length && (u.changed || u.added) ? `. Table columns the data does not have (${untouched.join(', ')}) keep their values${u.added ? ' and are empty in the added rows' : ''}` : '';
    const head = `Updated table ${name} by key ${keyWord}: ${counts}${ask}${keep}`;
    if (!u.changed && !u.added && !u.removed) return finish(null, `${head}. Nothing changed in the rows`);
    return finish(OPERATIONS['rows.set'](state, { table: t.r.id, rows: u.next }, step(1), ctx), `${head}. ${afterRows(t.c, u.next.length)}`);
  }

  if (mode === 'append' && opt.skipExisting === true) {
    // 표의 모든 열이 같은 행만 뺀다. 데이터 안에서 되풀이되는 행은 견주지 않는다(실제 데이터에 같은 행이 있을 수 있다)
    const same = (r: Cell[]) => valuesKey(r.map((v, k) => sameValue(v, types[k])));
    const there = new Set(tableNow(state, t.r.id).rows.map(same));
    const fresh = full.filter((r) => !there.has(same(r)));
    const skipped = full.length - fresh.length;
    if (!fresh.length) return finish(null, `Appended nothing to table ${name}: all ${many(full.length, 'data row')} are already in the table (the same in every column)`);
    const put = OPERATIONS['rows.append'](state, { table: t.r.id, rows: fresh }, step(1), ctx);
    return finish(put, `${end(put.summary)} Skipped ${many(skipped, 'data row')} already in the table (the same in every column)`);
  }

  const put = OPERATIONS[mode === 'append' ? 'rows.append' : 'rows.set'](state, { table: t.r.id, rows: full }, step(1), ctx);
  return finish(put, put.summary);
}

/**
 * update 의 새 행. now 는 표의 지금 행(더한 열까지 늘인 것), full 은 표의 열 차례로 놓은 데이터 행, keys 는 데이터 행마다의 열쇠, index 는 표의
 * 열쇠에서 행 차례로의 표, has 는 데이터에 있는 표 열의 차례다. 맞는 행은 그 자리에서 has 의 셀만 바꾸고(나머지 열은 그대로), 새 열쇠의 행은
 * 데이터의 차례로 끝에 더하고, 데이터에 없는 표 행은 remove 이면 뺀다. 행이 그대로인 조각은 rows.set 이 지문을 견주어 다시 쓰지 않는다.
 */
function updateRows(now: Cell[][], full: Cell[][], keys: string[], index: Map<string, number>, has: number[], remove: boolean) {
  const rows = now.slice();
  const matched: boolean[] = new Array(now.length).fill(false);
  const added: Cell[][] = [];
  let changed = 0;
  let same = 0;
  full.forEach((r, i) => {
    const j = index.get(keys[i]);
    if (j === undefined) {
      added.push(r);
      return;
    }
    matched[j] = true;
    const was = now[j];
    if (has.every((k) => was[k] === r[k])) {
      same += 1;
      return;
    }
    const out = was.slice();
    for (const k of has) out[k] = r[k];
    rows[j] = out;
    changed += 1;
  });
  const missing = matched.filter((m) => !m).length;
  const next = (remove && missing ? rows.filter((_, j) => matched[j]) : rows).concat(added);
  return { next, changed, same, added: added.length, kept: remove ? 0 : missing, removed: remove ? missing : 0 };
}

const TABLE_IMPORT: ImportDeclaration = {
  shape: 'table',
  summary: 'A table with any columns becomes a new table, or rows added to, replacing or updating the rows of a table here. Data columns match the columns of the table by key, so rename them with map. Text cells in number, bool and date columns are read like CSV cells; a value that does not match its column type is kept and marked. Table rows have no ids: update matches rows by the key columns in options.key',
  columns: 'open',
  extras: {
    tableName: 'Name of the table in the data. A new table takes it when options.name is left out',
    rowsFileInfo: '{ rows, shown } of a large table (rowsFile): the number of rows in the file. A large table can only be imported with place new; the new table points to the file',
  },
  place: {
    new: { about: 'A new table with the columns and rows of the data. This is the default when place is left out' },
    append: { about: 'Rows added at the end of the table given in at (a table id)', at: 'required' },
    replace: { about: 'All rows of the table given in at (a table id) replaced by the rows of the data. Its columns and charts stay', at: 'required' },
    update: {
      about: 'Rows of the table given in at (a table id) matched to data rows by the key columns in options.key (required). A matched row takes the values of the columns the data has, and its other columns keep their values. A data row with a new key is added at the end. Table rows whose key is not in the data stay, unless options.removeMissing. Refused, with nothing written, when a key repeats in the data or in the table, or a key cell is empty',
      at: 'required',
    },
  },
  options: {
    name: { type: 'text', about: `Name of a new table, 1 to ${MAX_NAME} characters` },
    addColumns: { type: 'boolean', about: 'With append, replace or update: add data columns the table does not have as new columns. Without it they are left out and listed in dropped' },
    key: { type: 'texts', about: 'With update, required: the table column keys (after map) that together name one row, such as ["id"] or ["month", "region"]. Each must be a column of the table and of the data. Numbers are compared as numbers and text exactly as written' },
    removeMissing: { type: 'boolean', about: 'With update: remove the table rows whose key is not in the data. The preview says how many; ask the person before removing' },
    skipExisting: { type: 'boolean', about: 'With append: leave out a data row that is the same as a table row in every column of the table. Rows repeated inside the data are still added, because real data can have the same row twice' },
  },
  example: { place: { mode: 'append', at: 'tb1' }, map: { qty: 'units' } },
};

// --- 안내 ---

const AI_GUIDE = [
  'This screen shows data tables and charts drawn from them, so you and the person look at the same numbers. You make the tables and charts and decide how they look; the person looks, selects cells, rows, columns, bars, points, slices or series (several at once and of different kinds together), and sends them to you with a few words. The person does not edit, sort or filter on the screen. A table (tb plus a number) has columns (key, name, type number, text, date or bool, optional unit) and rows. A chart (ch plus a number) draws one table: kind, x, y and optionally group, size and stacked.',
  `Put data in with table.add (columns and rows; a row is a list of values in column order or an object with column keys) or table.csv (CSV text with a header line; column types are guessed from the values and you can override them). Change rows with rows.set (all rows), rows.append, rows.update (some cells) and rows.remove. Dates are ISO 8601 text (2026-03, 2026-03-05, 2026-03-05T14:30). A value that does not match its column type is kept and marked, so fix it if it is wrong. The screen shows the rows in the order you give, so sort them the way they should be read: rows.sort { table, column, desc } sorts the rows by one column (numbers as numbers, dates as dates, text by character code; values that do not match the column type and empty cells go last). Sorting is stable, so to sort by two columns sort by the second one first. Row numbers change after sorting. Filtering is your job too: when the person wants to see only some rows, choose those rows and put them in the table with rows.set, or keep the whole data in a file with source.set and show the matching part.`,
  `Limits: ${num(MAX_ROWS)} rows per table, ${num(MAX_COLUMNS)} columns per table, ${num(MAX_CELLS)} cells (rows times columns) on the screen, ${MAX_TABLES} tables and ${MAX_CHARTS} charts. For larger data, keep the whole data as a CSV file and show a part: write the file inside this screen's folder (screen_folder.full_path of this screen in describe_document; create the folder if needed, never a temp folder), add it with add_file, choose the part to show in the way that fits the question (the first rows, every n-th row, a random sample, the rows that match a condition, the top rows by some value, totals per group, or anything else), put those rows in the table, and send source.set { table, file, rows: <rows in the whole file>, shown: "<how you chose, in plain English, such as every 1,000th row>" }. The screen then says "Showing 2,340 of 2,340,112 rows: every 1,000th row" above the table and under its charts, and the person can save the whole file from the screen. When the add_file answer has full_path, tell the person that path. If you cannot write files (no shell), show the first rows and say so in shown.`,
  'To chart data from another screen (for example the results of a query), move it with export_data and import_data when that screen exports data, or move the values here as rows or CSV when they are small. If that screen added the data to the work as a CSV file, give that file id to source.set and put a chosen part of it in the table. Screens do not exchange data by themselves.',
  'Moving data: export_data gives one table with columns (key, name, type, unit) and rows; a table that shows a part of a large CSV file gives rowsFile, that work file id, instead of rows. With several tables give scope { "records": [table id] }; a sent selection exports only the rows and columns it touches. import_data takes a table: a new table (place new, the default; options.name names it), or rows added to (append) or replacing (replace) the rows of the table given in at. Data columns match the columns of the table by key, so give map from the data column keys to the table column keys (a map rule with as or values changes the cells too); options.addColumns adds the columns the table does not have, otherwise they are left out and listed in dropped. Table rows have no ids, so importing the same data again with append adds the rows again, and replace rewrites every row. To bring a table up to date, use place update with options.key, the table column keys (after map) that together name one row, such as ["id"] or ["month", "region"]: a row whose key is already in the table takes the values of the columns the data has (its other columns keep their values), a row with a new key is added at the end, and table rows whose key is not in the data stay. options.removeMissing true removes those rows; the preview says how many rows would be changed, added, kept and removed, so ask the person before removing. If a key repeats in the data or in the table, or a key cell is empty, nothing is imported and the refusal lists the rows: choose more key columns, or ask the person to clean the data. Without a key column that names each row, use new, append or replace. With append, options.skipExisting true leaves out data rows that are the same as a table row in every column; rows repeated inside the data are still added. A large table (rowsFile) comes in only as a new table that points to the file.',
  'Charts: bar (vertical bars) and hbar (horizontal bars) for comparing categories; line and area for change over time or order (x is a date or number column, or text in row order); pie and donut for parts of a whole (x names the slices, one y column with positive values); scatter (x and y are number or date columns) and bubble (plus size, a number column). y can be several number columns, one series each. group splits rows into one series per value of a text column (put the categories in x and one row per x and group value; rows that repeat an x value in the same series are not drawn, so add them up first). stacked stacks bars and areas. Up to 8 series colors are colorblind-safe; give colors only when the person asks. The chart draws the values as they are: make totals, bins or averages as rows yourself.',
  'How to read this screen. read_concept is the main way and costs little: every table with its columns, the count, range, sum and mean of each number column, the most common values of text columns, the first 20 rows, and every chart with what it draws and what it could not draw. Read more rows as CSV with read_content and the view { "table": "tb1", "offset": 0, "limit": 500 }. Use read_image with the view { "chart": "ch1" } only when you need to see how a chart looks (crowded labels, a wrong kind of chart), or read_content without a view for all text and the charts together. Do not read a picture after every change.',
  'When the person says "this", "these" or "here", call read_selection first. It gives the selected cells and rows with their values, sums and ranges of the selected columns, and the x and y of the selected bars or points. One selection can hold several parts together (for example some cells, two bars and a row); read all of them. Row numbers are always table rows from 0.',
  'The person saves files on the screen: a table as CSV (UTF-8 with BOM, opens in spreadsheet programs) and a chart as SVG or PNG. They go into this screen\'s folder in the work folder. csv.set is for the screen: it links the CSV it made. read_concept says whether that CSV is up to date with the table.',
  'Write table names, column names, chart names and titles in the language the person uses. Keep column keys short and in English letters.',
].join(' ');

const COLUMNS_HELP = `a list of columns in order, each { "key": "sales", "name": "Sales", "type": "number", "unit": "USD" } or just a name. type is number, text, date (ISO 8601) or bool (text if left out). key is English letters, digits, _ and - (made from the name if left out; the name is the key if left out). Up to ${MAX_COLUMNS}`;
const ROWS_HELP = `a list of rows, each a list of values in column order (["2026-01", "North", 120]) or an object with column keys ({ "month": "2026-01", "sales": 120 }). Values are numbers, text, true or false, or null for empty. Up to ${num(MAX_ROWS)} rows in a table`;
const CSV_HELP = 'CSV text, the first line the header with column names or keys. Comma, tab or semicolon separated. Quote values with separators or line breaks';
const CHART_INPUT: Record<string, string> = {
  kind: `${TC_KINDS.join(', ')}`,
  x: 'the column key for the x axis (the names of slices for pie and donut)',
  y: `a number column key, or a list of up to ${TC_LIMITS.y} (one series each)`,
  group: 'a column key whose values split the rows into series (one per value). Not for pie and donut. null to remove',
  size: 'bubble only: a number column key for the size of each bubble',
  stacked: 'true stacks the series (bar, hbar, area). false if left out',
  name: `the chart's name in the list, up to ${MAX_NAME} characters. The title if left out, or made from the columns when there is no title`,
  title: 'the title drawn above the chart. The name if left out or null',
  xLabel: 'the label under the x axis. None if left out or null',
  yLabel: 'the label beside the value axis. None if left out or null',
  colors: `a list of colors like "#0072B2", one per series (or slice), or null for the default colorblind-safe colors`,
};

const DESCRIPTION: Description & { views: typeof VIEWS } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  aiGuide: AI_GUIDE,
  views: VIEWS,
  data: {
    exports: {
      shape: 'table',
      summary: 'One table: its columns (key, name, type, unit) and rows. A table that shows a part of a large CSV file gives that work file as rowsFile instead of rows. scope records takes one table id (or a chart or rows of it); a sent selection exports only the rows and columns it touches, with rowIndex',
      fields: {
        'column key': 'Each column of the table is a field named by its key; its meaning gives the column name, type (number, text, date or bool) and unit',
        ...EXTRA_MEANING,
      },
    },
    imports: [TABLE_IMPORT],
  },
  markGuide: 'Names and cells are plain text. Do not use marks inside text. For a table made in the same request, give "as" a $name and use it in table of later operations.',
  operations: [
    {
      op: 'table.add',
      input: { name: `name of the table, 1 to ${MAX_NAME} characters. Required`, columns: `${COLUMNS_HELP}. Required`, rows: `${ROWS_HELP}. Optional`, csv: `instead of rows: ${CSV_HELP}. The header must name the columns`, note: 'a note shown with the table, such as where the numbers come from. Optional' },
      summary: 'Adds a table with its columns, and its rows if you give them',
      example: [
        {
          op: 'table.add',
          as: '$sales',
          input: {
            name: 'Monthly sales',
            columns: [{ key: 'month', name: 'Month', type: 'date' }, { key: 'region', name: 'Region', type: 'text' }, { key: 'sales', name: 'Sales', type: 'number', unit: 'USD' }],
            rows: [['2026-01', 'North', 120], ['2026-01', 'South', 90], ['2026-02', 'North', 150], ['2026-02', 'South', 110]],
          },
        },
        { op: 'chart.add', input: { table: '$sales', kind: 'line', x: 'month', y: 'sales', group: 'region', title: 'Sales by month' } },
      ],
    },
    {
      op: 'table.csv',
      input: { name: `name of the table, 1 to ${MAX_NAME} characters. Required`, csv: `${CSV_HELP}. Required`, columns: 'optional: an object from a header name to a type ("number", "text", "date", "bool") or to { "key", "name", "type", "unit" }, to override what is guessed', note: 'a note shown with the table. Optional' },
      summary: 'Adds a table from CSV text. Column types are guessed from the values (numbers, true and false, ISO dates, otherwise text)',
      example: [{ op: 'table.csv', input: { name: 'Survey', csv: 'Answer,Count\nYes,42\nNo,17\nNot sure,8\n', columns: { Count: { key: 'count', unit: 'people' } } } }],
    },
    { op: 'table.set', input: { table: 'table id', name: 'new name', columns: `the whole new column list (${COLUMNS_HELP}). A column with the key of an old column keeps its values; a new key starts empty; a left-out column is removed with its values`, note: 'new note, or "" to remove' }, summary: 'Changes the name, columns or note of a table. Only the fields you give change', example: [{ op: 'table.set', input: { table: 'tb1', columns: [{ key: 'month' }, { key: 'region' }, { key: 'sales', name: 'Sales (USD)' }, { key: 'target', name: 'Target', type: 'number' }] } }] },
    { op: 'table.remove', input: { table: 'table id', cascade: 'true also removes the charts of the table. Without it a table with charts is not removed' }, summary: 'Removes a table with its rows', example: [{ op: 'table.remove', input: { table: 'tb2', cascade: true } }] },
    { op: 'rows.set', input: { table: 'table id', rows: ROWS_HELP, csv: `instead of rows: ${CSV_HELP}. The header names the columns; a column not in the header is empty` }, summary: 'Replaces all rows of a table', example: [{ op: 'rows.set', input: { table: 'tb1', csv: 'month,region,sales\n2026-03,North,170\n2026-03,South,130\n' } }] },
    { op: 'rows.append', input: { table: 'table id', rows: 'rows to add at the end, like rows of rows.set', csv: 'or CSV text with a header line' }, summary: 'Adds rows at the end of a table', example: [{ op: 'rows.append', input: { table: 'tb1', rows: [{ month: '2026-04', region: 'North', sales: 160 }] } }] },
    { op: 'rows.update', input: { table: 'table id', cells: `a list of up to ${num(MAX_UPDATES)} items { "row": row number from 0, "column": column key, "value": new value or null }` }, summary: 'Changes some cells', example: [{ op: 'rows.update', input: { table: 'tb1', cells: [{ row: 2, column: 'sales', value: 155 }] } }] },
    { op: 'rows.remove', input: { table: 'table id', rows: 'a list of row numbers (from 0)', from: 'or the first row to remove', to: 'and the last row to remove (included). The last row if left out' }, summary: 'Removes rows. The rows after them move up', example: [{ op: 'rows.remove', input: { table: 'tb1', rows: [0, 3] } }] },
    {
      op: 'rows.sort',
      input: { table: 'table id', column: 'the column key to sort by', desc: 'true sorts from high to low (latest first, Z to A). From low to high if left out' },
      summary: 'Sorts the rows of a table by one column: numbers as numbers, dates as dates, text by character code. Values that do not match the column type and empty cells go last either way. The sort is stable, so rows with the same value keep their order; to sort by two columns, sort by the second one first. Row numbers change',
      example: [{ op: 'rows.sort', input: { table: 'tb1', column: 'sales', desc: true } }],
    },
    {
      op: 'source.set',
      input: { table: 'table id', file: 'the work file id of the whole data as CSV (from add_file, or a CSV file another screen added)', rows: 'the number of data rows in the whole file, without the header', shown: `how you chose the rows in the table, in plain English, up to ${MAX_SHOWN} characters, such as "every 1,000th row" or "the 50 regions with the highest sales"` },
      summary: 'Says that the table shows a part of a larger CSV file of the work, and how that part was chosen. The person can then save the whole file from the screen',
      example: [{ op: 'source.set', input: { table: 'tb1', file: 'file-3', rows: 2340112, shown: 'every 1,000th row' } }],
    },
    { op: 'source.clear', input: { table: 'table id' }, summary: 'Removes the whole data file from a table. The file stays in the work', example: [{ op: 'source.clear', input: { table: 'tb1' } }] },
    { op: 'csv.set', input: { table: 'table id', file: 'the work file id of the CSV the screen made, or null to remove the link', digest: 'the table digest when the CSV was made (8 hex digits)' }, summary: 'For the screen: links the CSV file made with Save CSV to a table' },
    {
      op: 'chart.add',
      input: { table: 'table id or $name', ...CHART_INPUT, after: 'the chart to put it right after. At the end if left out, first if null' },
      summary: 'Adds a chart of a table',
      example: [
        { op: 'chart.add', input: { table: 'tb1', kind: 'bar', x: 'region', y: 'sales', yLabel: 'USD' } },
        { op: 'chart.add', input: { table: 'tb2', kind: 'scatter', x: 'price', y: 'units', group: 'store' } },
      ],
    },
    { op: 'chart.set', input: { chart: 'chart id', table: 'another table to draw (its columns must fit)', ...CHART_INPUT }, summary: 'Changes the fields you give', example: [{ op: 'chart.set', input: { chart: 'ch1', kind: 'area', stacked: true } }] },
    { op: 'chart.order', input: { chart: 'chart id', after: 'the chart to put it right after. First if left out or null' }, summary: 'Changes the place of a chart in the list', example: [{ op: 'chart.order', input: { chart: 'ch3', after: 'ch1' } }] },
    { op: 'chart.remove', input: { chart: 'chart id' }, summary: 'Removes a chart. The table stays', example: [{ op: 'chart.remove', input: { chart: 'ch2' } }] },
  ],
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

/** 처음 record. 코어는 지금 언제나 {} 를 넘기므로 빈 화면이다. */
function initialize() {
  return [];
}

export interface TableLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
  readContent: typeof readContent;
}

const logic: TableLogic = {
  describe: () => DESCRIPTION,
  initialize,
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. Operations: ${Object.keys(OPERATIONS).join(', ')}` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 이어 붙인다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const input = op.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new Reject('INVALID_INPUT', 'input is an object');
      const out = handler(state, input, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Table & Chart does not make output for the AI to rewrite. Charts become SVG pictures through renderOutput, and tables CSV files on the screen' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'table') return { found: true, label: `table ${label(state, r.id)}` };
    if (r.type === 'chart') return { found: true, label: `chart ${label(state, r.id)} of table ${label(state, chartC(r).table)}` };
    if (r.type === 'rows') return { found: true, label: `rows of table ${label(state, rowsC(r).table)}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  readContent,
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
