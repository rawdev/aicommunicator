// 상태에서 표와 차트 목록을 한 번 정리해 둔다(docs/ko/plugins/table.md 3절). 표(table)는 id 의 번호 차례로, 행 조각(rows)은 표마다
// 조각 번호 차례로 이어 붙이고, 차트(chart)는 목록의 차례로 둔다. 표마다 지문(digest)도 구한다. 지문은 CSV 에 들어가는 것(열 이름과 셀)만
// 보고, 조각마다 저장해 둔 지문을 이어서 구하므로 행이 많아도 부를 때마다 셀 전체를 다시 읽지 않는다.
// 읽기, 선택 설명, 출력이 모두 이것을 쓴다. 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import type { Cell, ChartKind, TcColumn } from './chart.js';

/** 큰 데이터의 전체 파일(3.3절). 표에는 AI 가 고른 부분만 든다. */
export interface SourceRef {
  /** 작업의 파일 id(file-7). AI 가 add_file 로 넣었거나 다른 화면이 올린 파일이다. */
  file: string;
  /** 파일의 전체 행 수(머리 줄 빼고). */
  rows: number;
  /** 보이는 부분을 고른 방법. AI 가 사람이 알아볼 영어 글로 적는다. */
  shown: string;
}

/** 화면이 만든 CSV 파일(7절). */
export interface CsvRef {
  file: string;
  /** 그 CSV 를 만들 때의 표 지문. 지금 지문과 다르면 옛 CSV 다. */
  digest: string;
}

export interface TableContent {
  name: string;
  columns: TcColumn[];
  note: string;
  source: SourceRef | null;
  csv: CsvRef | null;
}

export interface RowsContent {
  table: string;
  /** 표 안의 조각 번호. 0 에서 시작한다. */
  part: number;
  rows: Cell[][];
  /** rows 의 지문. 조작이 조각을 쓸 때 구한다. */
  digest: string;
}

export interface ChartContent {
  name: string;
  table: string;
  kind: ChartKind;
  x: string;
  y: string[];
  group: string | null;
  size: string | null;
  stacked: boolean;
  title: string | null;
  xLabel: string | null;
  yLabel: string | null;
  colors: string[] | null;
  order: string;
}

export interface PartNode {
  id: string;
  c: RowsContent;
}
export interface ChartNode {
  id: string;
  c: ChartContent;
}
export interface TableNode {
  id: string;
  c: TableContent;
  /** 조각 차례로 이은 행. */
  rows: Cell[][];
  parts: PartNode[];
  /** 열 이름과 조각 지문으로 구한 지문(8자리 16진수). */
  digest: string;
  /** 이 표로 그린 차트(목록의 차례). */
  charts: ChartNode[];
}

export interface Model {
  tables: TableNode[];
  byId: Map<string, TableNode>;
  charts: ChartNode[];
  chartById: Map<string, ChartNode>;
}

/** FNV-1a 32비트. 8자리 16진수. */
export function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export const partDigest = (rows: Cell[][]) => fnv(JSON.stringify(rows));
export const tableDigest = (columns: TcColumn[], parts: Array<{ digest: string }>) => fnv(`${JSON.stringify(columns.map((c) => c.name))}|${parts.map((p) => p.digest).join(',')}`);

const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
export const byIdNumber = (a: { id: string }, b: { id: string }) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const all = (s: StateSnapshot, type: string) => Object.values(s.records).filter((r) => r.type === type);
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);

export const tableC = (r: RecordValue) => r.content as TableContent;
export const rowsC = (r: RecordValue) => r.content as RowsContent;
export const chartC = (r: RecordValue) => r.content as ChartContent;

export function buildModel(s: StateSnapshot): Model {
  const tables: TableNode[] = all(s, 'table')
    .sort(byIdNumber)
    .map((r) => ({ id: r.id, c: tableC(r), rows: [], parts: [], digest: '', charts: [] }));
  const byId = new Map(tables.map((t) => [t.id, t]));
  for (const r of all(s, 'rows')) {
    const t = byId.get(rowsC(r).table);
    if (t) t.parts.push({ id: r.id, c: rowsC(r) });
  }
  for (const t of tables) {
    t.parts.sort((a, b) => a.c.part - b.c.part || byIdNumber(a, b));
    t.rows = t.parts.length === 1 ? t.parts[0].c.rows : ([] as Cell[][]).concat(...t.parts.map((p) => p.c.rows));
    t.digest = tableDigest(t.c.columns, t.parts.map((p) => p.c));
  }
  const charts: ChartNode[] = all(s, 'chart')
    .sort(byKey)
    .map((r) => ({ id: r.id, c: chartC(r) }));
  const chartById = new Map(charts.map((c) => [c.id, c]));
  for (const c of charts) byId.get(c.c.table)?.charts.push(c);
  return { tables, byId, charts, chartById };
}
