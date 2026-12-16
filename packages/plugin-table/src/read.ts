// AI 가 읽는 글(docs/ko/plugins/table.md 2절, 5절). 표마다 이름, 열, 행 수, 큰 데이터의 파일과 보이는 부분, 열의 요약, 처음 몇 행을,
// 차트마다 종류와 쓰는 열과 그린 것의 수를 적는다. 행은 CSV 글로 적고 머리는 열 key 다(조작이 key 로 열을 가리키므로).
import type { StateSnapshot } from '@aic/plugin-sdk';
import { tcCellText, tcCsv, tcDateValue, tcFormat, tcSeries, tcValueOk, type Cell, type TcColumn } from './chart.js';
import type { ChartNode, Model, TableNode } from './model.ts';
import { many, num, q } from './values.ts';

export type Star = (id: string) => string;
const noStar: Star = () => '';

/**
 * 차트 줄에서 그린 것을 세는 한도. 차트마다 행 수 곱하기 y 열 수를 빼 가고, 다 쓰면 나머지 차트는 세지 않고 설정만 적는다. 큰 표에 차트가
 * 많아도 read_concept 와 read_content 가 QuickJS 의 2초(이 값을 정할 때의 호출 한도, 지금은 10초) 안에 끝나게 한다(13절). 부를 때마다 새로 만든다.
 */
export const COUNT_POINTS = 200000;
export type Budget = { points: number };
export const countBudget = (): Budget => ({ points: COUNT_POINTS });

/** project 글에 적는 행과 열. 더 보려면 read_content 의 보기 { table } 로 읽는다. */
export const PREVIEW_ROWS = 20;
export const PREVIEW_COLUMNS = 30;
/** 처음 몇 행의 글 셀을 줄이는 길이. */
const PREVIEW_CELL = 60;

export const READ_HEAD =
  'Rows are numbered from 0 in table order. Rows below are CSV with the column keys as the header and the row number first. Read more rows as CSV with read_content and the view { "table": "<table id>", "offset": 0, "limit": 500 }.';

export function bytesText(n: number): string {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${tcFormat(n / 1024, { step: 0.1 })} KB`;
  if (n < 1024 * 1024 * 1024) return `${tcFormat(n / 1024 / 1024, { step: 0.1 })} MB`;
  return `${tcFormat(n / 1024 / 1024 / 1024, { step: 0.01 })} GB`;
}

export const tableLabel = (t: TableNode) => `${t.id} ${q(t.c.name)}`;
export const chartLabel = (c: ChartNode) => `${c.id} ${q(c.c.name)}`;
export const columnLabel = (c: TcColumn) => (c.key === c.name ? c.key : `${c.key} ${q(c.name)}`);

export interface ColumnStats {
  filled: number;
  empty: number;
  /** 열 종류와 맞지 않는 값의 수와 처음 행. */
  bad: number;
  firstBad: number;
  min: number | null;
  max: number | null;
  sum: number;
  /** 날짜 열의 가장 이른 값과 늦은 값(글 그대로). */
  first: string | null;
  last: string | null;
  distinct: number;
  top: Array<[string, number]>;
  trues: number;
  falses: number;
}

/** 열 하나의 요약. rows 를 주면 그 행만 본다(선택 설명). */
export function columnStats(t: TableNode, k: number, only?: number[]): ColumnStats {
  const c = t.c.columns[k];
  const s: ColumnStats = { filled: 0, empty: 0, bad: 0, firstBad: -1, min: null, max: null, sum: 0, first: null, last: null, distinct: 0, top: [], trues: 0, falses: 0 };
  const counts = c.type === 'text' ? new Map<string, number>() : null;
  let lo = Infinity;
  let hi = -Infinity;
  const see = (row: Cell[] | undefined, i: number) => {
    const v = row ? row[k] : null;
    if (v === null || v === undefined) {
      s.empty += 1;
      return;
    }
    if (!tcValueOk(v, c.type)) {
      s.bad += 1;
      if (s.firstBad < 0) s.firstBad = i;
      return;
    }
    s.filled += 1;
    if (c.type === 'number') {
      const n = v as number;
      s.sum += n;
      if (s.min === null || n < s.min) s.min = n;
      if (s.max === null || n > s.max) s.max = n;
    } else if (c.type === 'date') {
      const ms = tcDateValue(v)!;
      if (ms < lo) {
        lo = ms;
        s.first = String(v);
      }
      if (ms > hi) {
        hi = ms;
        s.last = String(v);
      }
    } else if (c.type === 'bool') {
      if (v === true) s.trues += 1;
      else s.falses += 1;
    } else {
      const text = tcCellText(v);
      counts!.set(text, (counts!.get(text) ?? 0) + 1);
    }
  };
  if (only) for (const i of only) see(t.rows[i], i);
  else t.rows.forEach(see);
  if (counts) {
    s.distinct = counts.size;
    s.top = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 5);
  }
  return s;
}

const clipText = (v: string, n: number) => (v.length > n ? `${v.slice(0, n)}...` : v);

/** 열 요약 한 줄의 뒷부분. */
export function statsText(c: TcColumn, s: ColumnStats): string {
  const parts: string[] = [];
  if (c.type === 'number' && s.filled) {
    const mean = s.sum / s.filled;
    parts.push(`${many(s.filled, 'number')} from ${tcFormat(s.min!)} to ${tcFormat(s.max!)}, sum ${tcFormat(s.sum)}, mean ${tcFormat(mean)}`);
  } else if (c.type === 'date' && s.filled) parts.push(`${many(s.filled, 'date')} from ${s.first} to ${s.last}`);
  else if (c.type === 'bool' && s.filled) parts.push(`${num(s.trues)} true, ${num(s.falses)} false`);
  else if (c.type === 'text' && s.filled) {
    const top = s.top.map(([v, n]) => `${q(clipText(v, 30))} ${num(n)}`).join(', ');
    parts.push(s.distinct === s.filled ? `${many(s.distinct, 'value')}, all different` : `${many(s.distinct, 'different value')}; most common: ${top}`);
  }
  if (s.empty) parts.push(`${num(s.empty)} empty`);
  if (s.bad) parts.push(`${num(s.bad)} not ${c.type === 'number' ? 'a number' : c.type === 'date' ? 'an ISO date' : 'true or false'} (first at row ${s.firstBad})`);
  return parts.length ? parts.join('; ') : 'empty';
}

export function columnLine(t: TableNode, k: number): string {
  const c = t.c.columns[k];
  return `- ${columnLabel(c)} (${c.type}${c.unit ? `, ${c.unit}` : ''}): ${statsText(c, columnStats(t, k))}`;
}

export interface CsvOpts {
  /** 앞에서부터 적을 열의 수. */
  columns?: number;
  /** 글 셀을 줄이는 길이. */
  cellMax?: number;
}

/** AI 가 읽는 CSV 의 머리 줄. #(행 번호)와 열 key 다. */
export function csvHead(t: TableNode, opts: CsvOpts = {}): string {
  const cols = t.c.columns.slice(0, opts.columns ?? t.c.columns.length);
  return tcCsv([{ name: '#' }, ...cols.map((c) => ({ name: c.key }))], [], { bom: false, eol: '' });
}

/** 행 하나의 CSV 글(머리 없이). 따옴표 안의 줄바꿈이 있으면 여러 줄이다. */
export function csvRow(t: TableNode, i: number, opts: CsvOpts = {}): string {
  const n = Math.min(opts.columns ?? t.c.columns.length, t.c.columns.length);
  const max = opts.cellMax ?? Infinity;
  const r = t.rows[i] ?? [];
  const cells: Cell[] = [i];
  for (let k = 0; k < n; k += 1) {
    const v = r[k] ?? null;
    cells.push(typeof v === 'string' && v.length > max ? `${v.slice(0, max)}...` : v);
  }
  const text = tcCsv(cells.map(() => ({ name: '' })), [cells], { bom: false, eol: '\n' });
  return text.slice(text.indexOf('\n') + 1, -1);
}

/** 고른 행을 AI 가 읽을 CSV 글로(머리 포함). */
export function rowsCsv(t: TableNode, indices: number[], opts: CsvOpts = {}): string {
  return [csvHead(t, opts), ...indices.map((i) => csvRow(t, i, opts))].join('\n');
}
export const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);

/** 큰 데이터의 줄(3.3절). 화면의 "Showing 2,340 of 2,340,112 rows: every 1,000th row" 와 같은 뜻이다. */
export function shownLine(t: TableNode): string | null {
  const src = t.c.source;
  return src ? `Showing ${num(t.rows.length)} of ${num(src.rows)} rows: ${src.shown}` : null;
}

export function sourceLines(t: TableNode, files: StateSnapshot['files']): string[] {
  const src = t.c.source;
  if (!src) return [];
  const f = files?.[src.file];
  const facts = f ? `${q(f.fileName)}, ${bytesText(f.bytes)}, ${f.mediaType}${f.large ? ', kept in the work folder' : ''}${f.originalRemoved ? '. ITS ORIGINAL IS NOT ON THIS COMPUTER: the person cannot save the whole data from this screen' : ''}` : 'not a file of this work any more';
  return [`Whole data: file ${src.file} (${facts}), ${many(src.rows, 'row')}. This table shows only ${num(t.rows.length)} of them, chosen as: ${src.shown}. Tell the person that the screen shows a part when it matters.`];
}

export function csvLine(t: TableNode, files: StateSnapshot['files']): string | null {
  const csv = t.c.csv;
  if (!csv) return null;
  const f = files?.[csv.file];
  return `CSV file saved by the person: ${csv.file}${f ? ` ${q(f.fileName)}` : ''}, ${csv.digest === t.digest ? 'up to date with the table' : 'out of date (the table changed after it was saved)'}.`;
}

/** 차트 한 줄. 무엇을 그렸고 무엇을 그리지 않았는지를 계열 계산으로 적는다. */
export function chartLine(t: TableNode | undefined, ch: ChartNode, star: Star = noStar, budget?: Budget): string {
  const c = ch.c;
  const kindWord: Record<string, string> = { bar: 'bar chart', hbar: 'horizontal bar chart', line: 'line chart', area: 'area chart', pie: 'pie chart', donut: 'donut chart', scatter: 'scatter plot', bubble: 'bubble chart' };
  const parts = [`x ${c.x}`, `y ${c.y.join(', ')}`];
  if (c.group) parts.push(`one series per value of ${c.group}`);
  if (c.size) parts.push(`size ${c.size}`);
  if (c.stacked) parts.push('stacked');
  if (c.title && c.title !== c.name) parts.push(`title ${q(c.title)}`);
  if (c.xLabel) parts.push(`x label ${q(c.xLabel)}`);
  if (c.yLabel) parts.push(`y label ${q(c.yLabel)}`);
  if (c.colors) parts.push(`colors ${c.colors.join(' ')}`);
  let drawn = '';
  const cost = t ? t.rows.length * (c.kind === 'pie' || c.kind === 'donut' ? 1 : c.y.length) : 0;
  if (t && budget && cost > budget.points) {
    drawn = ` Its points are not counted here, to keep this answer quick (large tables with many charts). read_content with the view { "chart": "${ch.id}" } shows it with what it could not draw.`;
  } else if (t) {
    if (budget) budget.points -= cost;
    const d = tcSeries(c, t.c, t.rows);
    if (d.problem) drawn = ` CANNOT BE DRAWN: ${d.problem}.`;
    else {
      const points = d.series.reduce((a, s) => a + s.points.length, 0);
      const left: string[] = [];
      if (d.skipped) left.push(`${num(d.skipped)} empty or not a number`);
      if (d.repeats) left.push(`${num(d.repeats)} repeat an x value in the same series (only the first is drawn; combine them if they should add up)`);
      if (d.droppedSeries) left.push(`${d.droppedSeries} series over the limit`);
      drawn = ` ${many(d.series.length, 'series', 'series')}, ${many(points, 'point')}${left.length ? `. Not drawn: ${left.join('; ')}` : ''}.`;
    }
  }
  return `- ${chartLabel(ch)}${star(ch.id)}: ${kindWord[c.kind] ?? c.kind} of ${c.table}, ${parts.join(', ')}.${drawn}`;
}

/** 표 하나의 글. rows 는 처음 몇 행을 적을지다. */
export function tableLines(m: Model, t: TableNode, files: StateSnapshot['files'], star: Star = noStar, opts: { rows?: number; charts?: boolean; budget?: Budget } = {}): string[] {
  const cols = t.c.columns;
  const out = [`Table ${tableLabel(t)}${star(t.id)}: ${many(cols.length, 'column')}, ${many(t.rows.length, 'row')}.`];
  if (t.c.note) out.push(`Note: ${t.c.note}`);
  out.push(...sourceLines(t, files));
  const csv = csvLine(t, files);
  if (csv) out.push(csv);
  out.push('Columns:');
  for (let k = 0; k < cols.length && k < PREVIEW_COLUMNS; k += 1) out.push(columnLine(t, k));
  if (cols.length > PREVIEW_COLUMNS) out.push(`- and ${cols.length - PREVIEW_COLUMNS} more: ${cols.slice(PREVIEW_COLUMNS).map((c) => c.key).join(', ')}`);
  const n = Math.min(opts.rows ?? PREVIEW_ROWS, t.rows.length);
  if (n > 0) {
    out.push(`${n === t.rows.length ? `All ${many(n, 'row')}` : `First ${num(n)} of ${many(t.rows.length, 'row')}`}${cols.length > PREVIEW_COLUMNS ? ` (first ${PREVIEW_COLUMNS} columns)` : ''}:`);
    out.push(rowsCsv(t, range(0, n), { columns: PREVIEW_COLUMNS, cellMax: PREVIEW_CELL }));
  } else out.push('No rows yet.');
  if (opts.charts !== false) {
    if (t.charts.length) out.push('Charts of this table:', ...t.charts.map((ch) => chartLine(t, ch, star, opts.budget)));
    else out.push('No charts of this table yet.');
  }
  return out;
}
