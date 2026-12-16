// md.js 의 타입. 계산은 md.js 에 있다.

export const MD_MAX_BYTES: number;
export const MD_BLOCK_KINDS: string[];
export const MD_FILE_ID: RegExp;

/** 블록 하나. from, to 는 원문의 줄 번호(1부터, 끝 포함)이고 parent 는 바깥 블록의 번호(없으면 -1)다. */
export interface MdBlock {
  kind: string;
  from: number;
  to: number;
  parent: number;
  path: string[];
  level?: number;
  text?: string;
  ordered?: boolean;
  number?: string;
  task?: boolean;
  checked?: boolean;
  row?: number;
  rows?: number;
  column?: number;
  columns?: number;
  header?: string;
  cell?: string;
  language?: string;
  diagram?: string;
  fenced?: boolean;
  closed?: boolean;
  display?: boolean;
  inline?: boolean;
  tex?: string;
  src?: string;
  alt?: string;
}

/** 문서 바로 아래의 제목. end 는 절의 끝 줄(다음 같은 수준 이상의 제목 앞 줄, 없으면 문서 끝)이다. */
export interface MdHeading {
  b: number;
  level: number;
  text: string;
  from: number;
  end: number;
  path: string[];
}

export interface MdImage {
  b: number;
  src: string;
  alt: string;
  line: number;
}

/** 확인할 것. kind 는 table-cells, table-like, fence-open, math-open, same-heading, html 이다. */
export interface MdProblem {
  kind: string;
  line: number;
  cells?: number;
  columns?: number;
  marker?: string;
  text?: string;
  lines?: number[];
}

export interface MdModel {
  lines: string[];
  tokens: unknown[];
  blocks: MdBlock[];
  headings: MdHeading[];
  images: MdImage[];
  problems: MdProblem[];
}

export function mdUtf8Bytes(text: string): number;
export function mdNormalize(text: string): string;
export function mdLines(text: string): string[];
export function mdParser(options?: { linkify?: boolean }): unknown;
export function mdSplitCells(line: string): string[];
export function mdPlain(children: unknown[] | null | undefined): string;
export function mdMermaidKind(source: string): string;
export function mdModel(text: string, md?: unknown): MdModel;
export function mdSource(model: MdModel, block: MdBlock): string;
export function mdSectionTo(model: MdModel, h: MdHeading): number;
export function mdFindHeadings(model: MdModel, query: string): MdHeading[];
export function mdFileIds(model: MdModel): string[];
