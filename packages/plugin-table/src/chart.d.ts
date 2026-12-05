// chart.js 의 타입. 계산은 chart.js 에 있다.
export type ColumnType = 'number' | 'text' | 'date' | 'bool';
export type ChartKind = 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'bubble';
export type Cell = number | string | boolean | null;

export interface TcColumn {
  key: string;
  name: string;
  type: ColumnType;
  unit?: string | null;
}
export interface TcTable {
  name?: string;
  columns: TcColumn[];
}
/** 그리는 데 쓰는 차트 설정(record 의 다른 칸은 무시한다). */
export interface TcChart {
  name?: string;
  kind: ChartKind;
  x: string;
  y: string[];
  group?: string | null;
  size?: string | null;
  stacked?: boolean;
  title?: string | null;
  xLabel?: string | null;
  yLabel?: string | null;
  colors?: string[] | null;
}

export interface TcPoint {
  row: number;
  y: number;
  cat?: number;
  x?: number;
  size?: number;
  label?: string;
  base?: number;
  top?: number;
}
export interface TcSeriesItem {
  id: string;
  label: string;
  column: string;
  group: string | null;
  points: TcPoint[];
}
export interface TcSeriesResult {
  kind: ChartKind;
  mode: 'category' | 'continuous' | 'slices';
  xType: ColumnType;
  /** 날짜 x 의 가장 잘게 적힌 정밀도. */
  xPrecision: 'year' | 'month' | 'day' | 'minute' | null;
  categories: Array<{ label: string; row: number }>;
  series: TcSeriesItem[];
  skipped: number;
  repeats: number;
  droppedSeries: number;
  droppedPoints: number;
  problem: string | null;
}
export interface TcNode {
  n: string;
  a: Record<string, string | number | null | undefined>;
  c: Array<TcNode | string>;
}
export interface TcInfo {
  marks: number;
  capped: number;
  skipped: number;
  repeats: number;
  droppedSeries: number;
  droppedPoints: number;
  problem: string | null;
}
export interface TcOptions {
  note?: string | null;
  background?: 'white' | 'none';
  /** 그림의 크기(px). 없으면 TC_SIZE 다. */
  width?: number;
  height?: number;
}

export const TC_KINDS: readonly ChartKind[];
export const TC_TYPES: readonly ColumnType[];
export const TC_COLORS: readonly string[];
export const TC_SIZE: { width: number; height: number };
export const TC_LIMITS: { y: number; series: number; marks: number; legend: number; dots: number; titles: number };

export function tcNum(v: unknown): number | null;
export function tcDays(y: number, m: number, d: number): number;
export function tcCivil(days: number): [number, number, number];
export function tcDateValue(v: unknown): number | null;
export function tcDateText(ms: number, unit: 'year' | 'month' | 'day' | 'hour' | 'minute'): string;
export function tcValueOk(v: unknown, type: ColumnType): boolean;
export function tcCellText(v: unknown): string;
export function tcGroup(text: string): string;
export function tcFormat(v: number, opts?: { step?: number; compact?: boolean }): string;
export function tcNiceTicks(min: number, max: number, count?: number): { min: number; max: number; step: number; ticks: number[] };
export function tcDatePrecision(v: unknown): 'year' | 'month' | 'day' | 'minute' | null;
export function tcDateTicks(lo: number, hi: number, floor?: 'year' | 'month' | 'day' | 'hour' | 'minute' | null, most?: number): { min: number; max: number; ticks: number[]; unit: 'year' | 'month' | 'day' | 'hour' | 'minute' };
export function tcCsv(columns: ReadonlyArray<{ name: string }>, rows: ReadonlyArray<ReadonlyArray<Cell>>, opts?: { bom?: boolean; eol?: string }): string;
export function tcTextWidth(s: string, size: number): number;
export function tcClip(s: string, width: number, size: number): string;
export function tcSeries(chart: TcChart, table: TcTable, rows: ReadonlyArray<ReadonlyArray<Cell>>): TcSeriesResult;
export function tcThin(pts: Array<[number, number]>): Array<[number, number]>;
export function tcChartScene(chart: TcChart, table: TcTable, rows: ReadonlyArray<ReadonlyArray<Cell>>, opts?: TcOptions): { svg: TcNode; info: TcInfo; series: Array<{ id: string; label: string }> };
export function tcSvgText(node: TcNode | string): string;
export function tcChartSvg(chart: TcChart, table: TcTable, rows: ReadonlyArray<ReadonlyArray<Cell>>, opts?: TcOptions): string;
