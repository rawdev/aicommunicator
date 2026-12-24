// note.js 의 타입. 계산은 note.js 에 있다.

export type NoteKind = 'text' | 'heading' | 'math' | 'table' | 'chart' | 'image' | 'divider';
export type MarkKind = 'replace' | 'insert' | 'delete' | 'comment' | 'underline' | 'ink';
export type MarkState = 'open' | 'accepted' | 'dismissed';
export type ColumnType = 'number' | 'text' | 'date' | 'bool';
export type Cell = number | string | boolean | null;

export interface NoteColumn {
  name: string;
  type: ColumnType;
  unit?: string;
}

export interface ChartSettings {
  kind: 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter' | 'bubble';
  x: string;
  y: string[];
  group?: string;
  size?: string;
  stacked?: boolean;
  title?: string;
  xLabel?: string;
  yLabel?: string;
}

/** 블록의 내용. kind 에 따라 쓰는 칸이 다르다. */
export interface BlockContent {
  kind: NoteKind;
  order: number;
  text?: string;
  level?: number;
  tex?: string;
  columns?: NoteColumn[];
  rows?: Cell[][];
  caption?: string;
  chart?: ChartSettings;
  table?: string;
  file?: string;
  alt?: string;
  width?: number;
  /** 이 블록을 만든 노트의 너비. 너비 400 노트의 블록에만 있고, 없으면 800 이다. */
  page?: 400;
}

export type Anchor =
  | { at: 'block'; gone?: boolean }
  | { at: 'text'; from: number; to: number; quote: string; gone?: boolean }
  | { at: 'math'; from: number; to: number; quote: string; gone?: boolean }
  | { at: 'cell'; row: number; column: string; quote: string; gone?: boolean }
  | { at: 'value'; row: number; column: string; quote: string; gone?: boolean }
  | { at: 'row'; row: number; quote: string; gone?: boolean };

export interface AnchorState {
  lost: boolean;
  now?: string;
  why?: string;
}

export const NOTE_KINDS: NoteKind[];
export const NOTE_MARK_KINDS: MarkKind[];
export const NOTE_MARK_STATES: MarkState[];
export const NOTE_COLUMN_TYPES: ColumnType[];
export const NOTE_FILE_ID: RegExp;
export const NOTE_WIDTH: number;
export const NOTE_WIDTHS: number[];
export function noteWidthOf(note: { width?: unknown } | null | undefined): number;
export function noteFrame(width: number): { pad: number; block: number };
export const NOTE_LIMITS: {
  blocks: number; marks: number; bytes: number; columns: number; rows: number; charts: number; title: number; text: number; tex: number; cell: number;
  caption: number; alt: number; columnName: number; markText: number; comment: number; strokes: number; strokePoints: number;
  drawStrokes: number; drawPoints: number; drawPointsAll: number; drawPerStep: number;
};
export type NoteLayer = 'ai' | 'me';
export type StrokeMode = 'free' | 'lines';
/** 그림 층의 선 하나(stroke record). 점은 붙은 블록의 왼쪽 위에서 잰 px 다. */
export interface StrokeContent {
  layer: NoteLayer;
  block: string;
  color: string;
  width: number;
  mode: StrokeMode;
  closed: boolean;
  points: number[][];
  created?: string;
  /** 이 선을 그린 노트의 너비. 너비 400 노트의 선에만 있고, 없으면 800 이다. */
  page?: 400;
}
export const NOTE_LAYERS: NoteLayer[];
export const NOTE_STROKE_MODES: StrokeMode[];
export const NOTE_STROKE_WIDTH: { min: number; max: number };
export const NOTE_STROKE_RANGE: { x: [number, number]; y: [number, number] };
export function noteIdNumber(id: string): number;
export function noteStrokeNumbers(strokes: Array<{ id: string; layer: string }>): Map<string, number>;
export function noteStrokeBox(points: number[][]): [number, number, number, number];
export function noteCellText(v: unknown): string;
export function noteRowText(row: unknown): string;
export function noteColumnIndex(columns: NoteColumn[] | undefined, name: string): number;
export function noteChartData(chart: BlockContent | undefined, byId: (id: string) => BlockContent | undefined): { columns: NoteColumn[]; rows: Cell[][]; from: string | null } | null;
export function noteTcTable(columns: NoteColumn[]): { columns: Array<{ key: string; name: string; type: ColumnType; unit?: string }> };
export function noteAnchorState(block: BlockContent | undefined, anchor: Anchor | undefined, byId: (id: string) => BlockContent | undefined): AnchorState;
export function noteUtf8Bytes(s: string): number;
