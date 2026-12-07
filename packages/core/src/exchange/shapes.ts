// 화면 사이에 넘기는 데이터의 모양(draft_plugin_exchange.md 3.3절, 3.5절, 4절, 6절, 8.1절). 코어는 모양과 뼈대(항목의 id, 나무의 children, 선의
// from 과 to, 표의 열과 행, 파일의 열쇠)만 보고 칸의 뜻은 읽지 않는다. 이 모듈은 뼈대 검사(AI 가 쓴 데이터의 것도), 설명(수, 표본, 나눔), describe().data 의 검사, 들이기
// 지시의 검사와 select 로 자르기, 그리고 지시대로 칸을 바꾸어 대상의 규정과 견주기(13절 17번)를 한다. 파일과 저장소에 닿지 않는 계산뿐이다.
import {
  EXCHANGE_FRAME_KEYS,
  EXCHANGE_SHAPES,
  IMPORT_FIELD_TYPES,
  isExchangeShape,
  type DataDeclaration,
  type ExchangeData,
  type ExchangeNote,
  type ExchangeShape,
  type ImportDeclaration,
  type ImportFieldSpec,
  type ImportFieldType,
  type ImportInstructions,
  type MapRule,
} from '@aic/plugin-sdk';
import { AicError } from '../engine/engine.ts';
import { FILE_ID } from '../files/facts.ts';

/** 한 부분에 권하는 항목 수와 JSON 바이트(6절 3번). 바꾸기 쉽게 상수로 둔다. */
export const PART_MAX_ITEMS = 1000;
export const PART_MAX_BYTES = 2 * 1024 * 1024;
/** 설명에 싣는 표본의 수와 글의 길이(3.5절). */
export const SAMPLE_COUNT = 5;
export const SAMPLE_TEXT_MAX = 200;
/** 표본 안의 목록 값은 이만큼만 싣는다. */
const SAMPLE_LIST_MAX = 10;
/** 지시의 말(13절 16번). */
export const INSTRUCTION_KEYS = ['select', 'map', 'drop', 'place', 'options'] as const;
/** 모양마다 select 가 받는 말. */
export const SELECT_KEYS: Record<ExchangeShape, readonly string[]> = {
  tree: ['subtree', 'subtrees', 'depth'],
  table: ['columns', 'rows', 'where'],
  graph: ['nodes'],
  list: ['items', 'range'],
  file: ['files'],
};
/** 표의 where 가 받는 비교. */
export const WHERE_OPS = ['=', '!=', '<', '<=', '>', '>=', 'contains', 'empty', 'notEmpty'] as const;
/** 모양마다 몸통의 칸. 이 밖의 칸(나무 옆의 links 같은 것)은 옆 칸이다. */
const BODY_KEYS: Record<ExchangeShape, readonly string[]> = { tree: ['roots'], table: ['columns', 'rows', 'rowsFile', 'rowIndex'], graph: ['nodes', 'edges'], list: ['items'], file: ['files'] };
const HEAD_KEYS = ['shape', 'fields', 'notIncluded'];
/** 모양마다 나누는 단위(parts.unit). */
const PART_UNITS: Record<ExchangeShape, string> = { tree: 'top branches', table: 'rows', graph: 'nodes', list: 'items', file: 'files' };
/** 받는 쪽의 규정 하나(describe().data.imports 의 항목)와 그 안의 칸 규정, 넣는 방법, map 의 규칙이 가질 수 있는 칸(8.1절, 4절). */
const IMPORT_KEYS = ['shape', 'summary', 'fields', 'edgeFields', 'columns', 'files', 'extras', 'place', 'options', 'example'];
const FIELD_SPEC_KEYS = ['type', 'required', 'values', 'about'];
const PLACE_SPEC_KEYS = ['about', 'at'];
const MAP_RULE_KEYS = ['to', 'values', 'else', 'as'];
/** map 의 as 가 바꾸는 칸의 종류. 정해진 값(values)도 이 종류에만 쓴다. */
const AS_TYPES: readonly ImportFieldType[] = ['text', 'number', 'boolean'];
/** map 의 as 에 적는 말. AS_TYPES 에 글을 줄마다 나눠 글의 목록(texts)으로 하는 lines 를 더한 것이다(rawdev 2026-12-07). */
const MAP_AS: readonly string[] = [...AS_TYPES, 'lines'];
/** 파일 항목의 뼈대. 파일 모양은 받는 칸을 밝히지 않으므로 이 밖의 칸은 코어가 뺀다. */
const FILE_FRAME_KEYS = ['key', 'mediaType', 'bytes', 'name', 'width', 'height', 'file'];
/** data_not_accepted 의 details 에 싣는 맞지 않는 것의 수, 글에 보이는 수, 글에 보이는 값의 길이(4절 4번). */
export const PROBLEMS_SHOWN = 20;
const PROBLEMS_IN_TEXT = 3;
const VALUE_TEXT_MAX = 80;
/** 코어가 뺀, 대상이 받지 않는 칸과 옆 칸의 note. */
const NOT_TAKEN = 'the target does not take it';
/** 값의 종류를 사람이 읽는 말로(거절의 글). */
const TYPE_WORDS: Record<ImportFieldType, string> = {
  text: 'text',
  number: 'a number',
  boolean: 'true or false',
  id: 'an id (non-empty text)',
  ids: 'a list of ids (non-empty text)',
  texts: 'a list of texts',
  json: 'a JSON value',
};

type Obj = Record<string, unknown>;
export interface TreeNode extends Obj {
  id: string;
  children?: TreeNode[];
}
export interface TableColumn extends Obj {
  key: string;
  name: string;
  type: string;
  unit?: string;
}
export interface FileItem extends Obj {
  key: string;
  mediaType: string;
  bytes: number;
  name: string;
  width?: number;
  height?: number;
  file?: string;
}

const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';
const has = (o: object, k: string) => Object.hasOwn(o, k);
const isScalar = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
/** 빈 값. 꼭 있어야 하는 칸에서는 없는 것이고, 그렇지 않은 칸에서는 빼고 넘긴다. */
const isEmpty = (v: unknown) => v === null || v === undefined || v === '';
/** 칸 하나를 둔다. __proto__ 같은 이름도 그 객체의 칸이 되게 한다(대입은 프로토타입을 바꾼다). */
function put(o: Obj, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}
/** 글에 보이는 값. JSON 으로 적고 VALUE_TEXT_MAX 글자에서 자른다. */
export function shownValue(v: unknown): string {
  const chars = Array.from(v === undefined ? 'nothing' : (JSON.stringify(v) ?? String(v)));
  return chars.length > VALUE_TEXT_MAX ? `${chars.slice(0, VALUE_TEXT_MAX).join('')}…` : chars.join('');
}
/** details 에 싣는 값. 글은 VALUE_TEXT_MAX 글자에서 자르고, 목록과 객체는 JSON 이 그보다 길면 자른 JSON 글로 싣는다. */
function detailValue(v: unknown): unknown {
  const chars = Array.from(typeof v === 'string' ? v : (JSON.stringify(v) ?? ''));
  return chars.length > VALUE_TEXT_MAX ? `${chars.slice(0, VALUE_TEXT_MAX).join('')}…` : v;
}
/** 목록을 글로. 열 개가 넘으면 남은 수만 적는다. */
const listText = (list: readonly string[]) => (list.length > 10 ? `${list.slice(0, 10).join(', ')} and ${list.length - 10} more` : list.join(', '));

/** 나무의 노드를 위에서부터 층마다(너비 우선) 돈다. 깊이는 뿌리가 1 이다. 재귀를 쓰지 않는다(깊은 나무에서 스택이 넘지 않게). */
export function treeLevels(roots: readonly TreeNode[]): Array<{ node: TreeNode; depth: number }> {
  const out: Array<{ node: TreeNode; depth: number }> = roots.map((node) => ({ node, depth: 1 }));
  for (let i = 0; i < out.length; i += 1) {
    const { node, depth } = out[i];
    for (const c of node.children ?? []) out.push({ node: c, depth: depth + 1 });
  }
  return out;
}

/** 노드 하나의 칸(children 을 뺀 것). */
function ownFields(node: TreeNode): Obj {
  const { children: _children, ...rest } = node;
  return rest;
}

/** 나무 데이터의 모든 노드(너비 우선). */
const treeNodes = (d: ExchangeData) => treeLevels(d.roots as TreeNode[]).map((x) => x.node);

// ---------------------------------------------------------------------------------------------------------------------------------
// 뼈대 검사(3.5절). 틀리면 PLUGIN_FAILURE 이고 어느 화면인지 붙인다. 코어는 칸의 뜻을 읽지 않는다.

/** 담지 않은 것이나 버린 것의 목록의 모양이 틀린 까닭. 맞으면 null 이다. */
export function notesProblem(v: unknown, name: string): string | null {
  if (v === undefined) return null;
  if (!Array.isArray(v)) return `${name} must be a list`;
  for (const n of v) {
    if (!isObject(n) || typeof n.what !== 'string') return `each item of ${name} must have what (text)`;
    if (n.count !== undefined && !(typeof n.count === 'number' && Number.isInteger(n.count) && n.count >= 0)) return `count in ${name} must be a whole number of 0 or more`;
    if (n.note !== undefined && typeof n.note !== 'string') return `note in ${name} must be text`;
  }
  return null;
}

/**
 * 데이터의 뼈대를 본다. 틀리면 그 까닭이고 맞으면 null 이다. 항목의 id 는 비지 않은 글이고 겹치지 않는다(그래프는 노드와 선을 통틀어). 나무의
 * children 은 목록이다(없으면 잎이다). 선의 from 과 to 는 글이다. 표의 행은 열의 수만큼 칸을 가진 목록이고, 큰 표는 rows 대신 작업 파일 id 하나
 * (rowsFile)다. 파일 항목은 key, mediaType, bytes, name 을 가진다. fromPlugin 이면 파일 항목마다 작업 파일 id(file)가 있어야 한다. 플러그인은
 * 바이트를 내지 못하기 때문이다.
 */
export function frameProblem(data: unknown, fromPlugin: boolean): string | null {
  if (!isObject(data)) return 'the data must be a JSON object';
  if (!isExchangeShape(data.shape)) return `shape must be one of ${EXCHANGE_SHAPES.join(', ')}`;
  if (!isObject(data.fields) || Object.values(data.fields).some((v) => typeof v !== 'string')) return 'fields must be an object of field names and their meaning (text)';
  const notes = notesProblem(data.notIncluded, 'notIncluded');
  if (notes) return notes;
  const ids = new Set<string>();
  const idOf = (item: unknown, what: string): string | null => {
    if (!isObject(item)) return `each ${what} must be a JSON object`;
    if (!nonEmpty(item.id)) return `each ${what} must have an id (non-empty text)`;
    if (ids.has(item.id)) return `id ${item.id} appears twice`;
    ids.add(item.id);
    return null;
  };
  switch (data.shape) {
    case 'tree': {
      if (!Array.isArray(data.roots)) return 'a tree must have roots (a list)';
      const stack: unknown[] = [...data.roots];
      while (stack.length) {
        const n = stack.pop();
        const bad = idOf(n, 'tree item');
        if (bad) return bad;
        const children = (n as Obj).children;
        if (children === undefined) continue;
        if (!Array.isArray(children)) return `children of ${(n as Obj).id as string} must be a list`;
        stack.push(...children);
      }
      return null;
    }
    case 'table': {
      if (!Array.isArray(data.columns) || data.columns.length === 0) return 'a table must have columns (a non-empty list)';
      const keys = new Set<string>();
      for (const c of data.columns) {
        if (!isObject(c) || !nonEmpty(c.key) || typeof c.name !== 'string' || typeof c.type !== 'string') return 'each column must have key (non-empty text), name and type (text)';
        if (c.unit !== undefined && typeof c.unit !== 'string') return `unit of column ${c.key} must be text`;
        if (keys.has(c.key)) return `column key ${c.key} appears twice`;
        keys.add(c.key);
      }
      if (data.rowsFile !== undefined) {
        if (data.rows !== undefined) return 'a table has rows or rowsFile, not both';
        if (typeof data.rowsFile !== 'string' || !FILE_ID.test(data.rowsFile)) return 'rowsFile must be a work file id (such as file-3)';
        return null;
      }
      if (!Array.isArray(data.rows)) return 'a table must have rows (a list) or rowsFile';
      for (const [i, r] of data.rows.entries()) {
        if (!Array.isArray(r)) return `row ${i} must be a list of cells`;
        if (r.length !== data.columns.length) return `row ${i} has ${r.length} cells, but the table has ${data.columns.length} columns`;
      }
      return null;
    }
    case 'graph': {
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) return 'a graph must have nodes and edges (lists)';
      for (const n of data.nodes) {
        const bad = idOf(n, 'graph node');
        if (bad) return bad;
      }
      for (const e of data.edges) {
        const bad = idOf(e, 'graph edge');
        if (bad) return bad;
        if (typeof (e as Obj).from !== 'string' || typeof (e as Obj).to !== 'string') return `edge ${(e as Obj).id as string} must have from and to (text)`;
      }
      return null;
    }
    case 'list': {
      if (!Array.isArray(data.items)) return 'a list must have items (a list)';
      for (const it of data.items) {
        const bad = idOf(it, 'list item');
        if (bad) return bad;
      }
      return null;
    }
    case 'file': {
      if (!Array.isArray(data.files)) return 'file data must have files (a list)';
      const keys = new Set<string>();
      for (const f of data.files) {
        if (!isObject(f) || !nonEmpty(f.key) || typeof f.mediaType !== 'string' || typeof f.name !== 'string') return 'each file must have key (non-empty text), mediaType and name (text)';
        if (!(typeof f.bytes === 'number' && Number.isInteger(f.bytes) && f.bytes >= 0)) return `bytes of file ${f.key} must be a whole number of 0 or more`;
        for (const side of ['width', 'height'] as const) if (f[side] !== undefined && !(typeof f[side] === 'number' && (f[side] as number) > 0)) return `${side} of file ${f.key} must be a positive number`;
        if (f.file !== undefined && (typeof f.file !== 'string' || !FILE_ID.test(f.file))) return `file of ${f.key} must be a work file id (such as file-3)`;
        if (fromPlugin && f.file === undefined) return `file ${f.key} has no work file id (file). A plugin exports only work files it points to`;
        if (keys.has(f.key)) return `file key ${f.key} appears twice`;
        keys.add(f.key);
      }
      return null;
    }
  }
}

/** 작업 파일의 사실 가운데 AI 가 쓴 데이터의 파일 항목에 채우는 것. 작업 파일의 줄(WorkFileRow)이 이것을 가진다. */
export interface WrittenFileFacts {
  mediaType: string;
  bytes: number;
  fileName: string;
  width: number | null;
  height: number | null;
}

/**
 * AI 가 쓴 데이터(draft_plugin_exchange.md 14절 2번)의 뼈대가 틀린 까닭. 맞으면 null 이다. files 는 이 작업의 작업 파일이다.
 * 1. 파일 항목의 file 이 이 작업의 작업 파일이면 형식, 바이트, 크기를 그 작업 파일의 것으로 바꾸고, 이름이 없으면 파일의 이름을 둔다. AI 가 적은 값을
 *    믿지 않는다(대상은 형식으로 파일을 견준다). 이 작업에 없는 작업 파일을 가리키면 틀린 것이다.
 * 2. 내보낸 데이터 파일과 같은 검사(frameProblem)를 한다. 항목 id 가 없거나 겹치면 여기서 틀린다.
 * 3. 코어만 만드는 표의 rowIndex, 작업 파일을 가리키지 않는 파일 항목(AI 의 데이터는 바이트를 담지 않는다), 이 작업에 없는 큰 표의 rowsFile 을 거절한다.
 * data 를 고친다(1번). data 는 부르는 쪽이 방금 JSON 에서 읽은 것이다.
 */
export function writtenProblem(data: unknown, files: ReadonlyMap<string, WrittenFileFacts>): string | null {
  const absent = new Set<string>();
  const bare: string[] = [];
  if (isObject(data) && data.shape === 'file' && Array.isArray(data.files)) {
    for (const f of data.files) {
      if (!isObject(f)) continue;
      if (f.file === undefined) bare.push(nonEmpty(f.key) ? f.key : '(no key)');
      if (typeof f.file !== 'string') continue;
      const facts = files.get(f.file);
      if (!facts) {
        absent.add(f.file);
        continue;
      }
      f.mediaType = facts.mediaType;
      f.bytes = facts.bytes;
      if (!nonEmpty(f.name)) f.name = facts.fileName;
      delete f.width;
      delete f.height;
      if (facts.width && facts.height) Object.assign(f, { width: facts.width, height: facts.height });
    }
  }
  const notHere = (ids: Iterable<string>) => {
    const list = [...ids];
    return `${listText(list)} ${list.length === 1 ? 'is not a work file' : 'are not work files'} of this work. Add the file with add_file first and use the id it gives`;
  };
  if (bare.length) return `file ${listText(bare)} has no work file id (file). A file item points to a work file of this work by its id, because data you write carries no bytes; add the file with add_file first`;
  if (absent.size) return notHere(absent);
  const frame = frameProblem(data, false);
  if (frame) return frame;
  const d = data as ExchangeData;
  if (d.shape === 'table') {
    if (d.rowIndex !== undefined) return 'rowIndex is made by the core when it cuts rows. Leave it out';
    if (typeof d.rowsFile === 'string' && !files.has(d.rowsFile)) return notHere([d.rowsFile]);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 설명(3.5절). 코어가 모양을 알기 때문에 숫자와 표본은 코어가 만든다.

/** 표본의 값. 긴 글은 SAMPLE_TEXT_MAX 글자에서 자르고, 긴 목록은 앞의 몇 개와 남은 수만 싣는다. */
export function sampleValue(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') {
    const chars = Array.from(v);
    return chars.length > SAMPLE_TEXT_MAX ? `${chars.slice(0, SAMPLE_TEXT_MAX).join('')}…` : v;
  }
  if (depth > 6) return Array.isArray(v) || isObject(v) ? '…' : v;
  if (Array.isArray(v)) {
    const head = v.slice(0, SAMPLE_LIST_MAX).map((x) => sampleValue(x, depth + 1));
    return v.length > SAMPLE_LIST_MAX ? [...head, `… (${v.length - SAMPLE_LIST_MAX} more)`] : head;
  }
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sampleValue(x, depth + 1)]));
  return v;
}

export type ExchangeCounts =
  | { items: number; roots: number; depth: number; byDepth: number[] }
  | { rows: number; columns: number }
  | { columns: number; rowsFile: string; rowsFileBytes?: number; rows?: undefined }
  | { nodes: number; edges: number }
  | { items: number }
  | { files: number; bytes: number };

/** 모양마다의 수(3.5절). 큰 표의 rowsFile 은 행이 작업 파일에 있다고 적고, 알면 그 크기를 싣는다. */
export function countsOf(d: ExchangeData, rowsFileBytes?: number | null): ExchangeCounts {
  switch (d.shape) {
    case 'tree': {
      const levels = treeLevels(d.roots as TreeNode[]);
      const byDepth: number[] = [];
      for (const l of levels) byDepth[l.depth - 1] = (byDepth[l.depth - 1] ?? 0) + 1;
      return { items: levels.length, roots: (d.roots as unknown[]).length, depth: byDepth.length, byDepth };
    }
    case 'table':
      return d.rowsFile !== undefined
        ? { columns: (d.columns as unknown[]).length, rowsFile: d.rowsFile as string, ...(typeof rowsFileBytes === 'number' ? { rowsFileBytes } : {}) }
        : { rows: (d.rows as unknown[]).length, columns: (d.columns as unknown[]).length };
    case 'graph':
      return { nodes: (d.nodes as unknown[]).length, edges: (d.edges as unknown[]).length };
    case 'list':
      return { items: (d.items as unknown[]).length };
    case 'file':
      return { files: (d.files as unknown[]).length, bytes: (d.files as FileItem[]).reduce((s, f) => s + f.bytes, 0) };
  }
}

/**
 * 표본(3.5절). 앞의 SAMPLE_COUNT 항목이고 긴 글은 자른다. 나무는 너비 우선이라 위쪽 두 층이 먼저 나오고, children 목록 대신 아이의 수를 적는다.
 * 표는 열 전체와 앞의 행, 그래프는 앞의 노드와 앞의 선이다.
 */
export function samplesOf(d: ExchangeData): unknown {
  switch (d.shape) {
    case 'tree':
      return treeLevels(d.roots as TreeNode[])
        .slice(0, SAMPLE_COUNT)
        .map(({ node }) => ({ ...(sampleValue(ownFields(node)) as Obj), children: (node.children ?? []).length }));
    case 'table':
      return { columns: d.columns, ...(d.rows !== undefined ? { rows: (d.rows as unknown[]).slice(0, SAMPLE_COUNT).map((r) => sampleValue(r)) } : {}) };
    case 'graph':
      return { nodes: (d.nodes as unknown[]).slice(0, SAMPLE_COUNT).map((n) => sampleValue(n)), edges: (d.edges as unknown[]).slice(0, SAMPLE_COUNT).map((e) => sampleValue(e)) };
    case 'list':
      return (d.items as unknown[]).slice(0, SAMPLE_COUNT).map((x) => sampleValue(x));
    case 'file':
      return (d.files as unknown[]).slice(0, SAMPLE_COUNT).map((x) => sampleValue(x));
  }
}

export interface ExchangeParts {
  suggested: number;
  unit: string;
  /** 부분마다 그대로 쓰면 되는 select. suggested 가 1 이면 없다. */
  selects?: Array<Record<string, unknown>>;
  note?: string;
}

/** 항목들을 차례대로 묶는다. 한 묶음은 PART_MAX_ITEMS 항목과 PART_MAX_BYTES 바이트를 넘지 않는다(항목 하나가 넘으면 그것만 한 묶음이다). */
function groupBySize<T>(list: readonly T[], size: (x: T) => { items: number; bytes: number }): T[][] {
  const groups: T[][] = [];
  let cur: T[] = [];
  let items = 0;
  let bytes = 0;
  for (const x of list) {
    const s = size(x);
    if (cur.length && (items + s.items > PART_MAX_ITEMS || bytes + s.bytes > PART_MAX_BYTES)) {
      groups.push(cur);
      cur = [];
      items = 0;
      bytes = 0;
    }
    cur.push(x);
    items += s.items;
    bytes += s.bytes;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/**
 * 나눠 들이기를 권하는 수와 부분마다의 select(6절 3번). 한 부분은 PART_MAX_ITEMS 항목과 PART_MAX_BYTES 바이트(JSON)를 넘지 않게 묶는다. 나무는 위쪽
 * 가지의 묶음이고, 뿌리가 하나뿐이면 그 아래의 가지를 묶으며 뿌리 하나는 첫 부분({ subtree, depth: 1 })이다. 표는 행 구간, 그래프는 노드의 묶음(선은
 * 양 끝이 들어온 부분에 함께 간다), 목록은 항목 구간, 파일은 열쇠의 묶음이다. 큰 표의 rowsFile 은 코어가 행을 모르므로 나누지 않는다.
 */
export function partsOf(d: ExchangeData): ExchangeParts {
  const unit = PART_UNITS[d.shape];
  const one: ExchangeParts = { suggested: 1, unit };
  const fits = (items: number, bytes: number) => items <= PART_MAX_ITEMS && bytes <= PART_MAX_BYTES;
  switch (d.shape) {
    case 'tree': {
      const roots = d.roots as TreeNode[];
      const all = treeLevels(roots);
      const own = new Map(all.map(({ node }) => [node, jsonBytes(ownFields(node))]));
      if (fits(all.length, [...own.values()].reduce((s, b) => s + b, 0))) return one;
      const single = roots.length === 1 ? roots[0] : null;
      const branches = single ? (single.children ?? []) : roots;
      const sizeOf = (b: TreeNode) => {
        const nodes = treeLevels([b]);
        return { items: nodes.length, bytes: nodes.reduce((s, x) => s + (own.get(x.node) ?? 0), 0) };
      };
      const selects: Array<Record<string, unknown>> = single ? [{ subtree: single.id, depth: 1 }] : [];
      for (const g of groupBySize(branches, sizeOf)) selects.push(g.length === 1 ? { subtree: g[0].id } : { subtrees: g.map((b) => b.id) });
      return selects.length > 1 ? { suggested: selects.length, unit, selects, ...(single ? { note: `The first part is the single root ${single.id} alone. Import it first, then put the other parts under the record it became` } : {}) } : one;
    }
    case 'table': {
      if (d.rowsFile !== undefined) return { ...one, note: `The rows are in work file ${d.rowsFile as string}. The core does not split them; the target screen reads that file` };
      const rows = d.rows as unknown[][];
      if (fits(rows.length, jsonBytes(rows))) return one;
      const indexed = rows.map((r, i) => ({ i, bytes: jsonBytes(r) }));
      const groups = groupBySize(indexed, (x) => ({ items: 1, bytes: x.bytes }));
      if (groups.length < 2) return one;
      return { suggested: groups.length, unit, selects: groups.map((g) => ({ rows: [g[0].i, g[g.length - 1].i] })) };
    }
    case 'graph': {
      const nodes = d.nodes as Array<Obj & { id: string }>;
      const edges = d.edges as Array<Obj & { from: string; to: string }>;
      if (fits(nodes.length + edges.length, jsonBytes(nodes) + jsonBytes(edges))) return one;
      // 선은 두 끝 가운데 뒤에 오는 노드의 부분에 함께 간다
      const order = new Map(nodes.map((n, i) => [n.id, i]));
      const extra = new Map<number, { items: number; bytes: number }>();
      for (const e of edges) {
        const at = Math.max(order.get(e.from) ?? -1, order.get(e.to) ?? -1);
        if (at < 0) continue;
        const cur = extra.get(at) ?? { items: 0, bytes: 0 };
        extra.set(at, { items: cur.items + 1, bytes: cur.bytes + jsonBytes(e) });
      }
      const groups = groupBySize(
        nodes.map((n, i) => ({ n, i })),
        ({ n, i }) => ({ items: 1 + (extra.get(i)?.items ?? 0), bytes: jsonBytes(n) + (extra.get(i)?.bytes ?? 0) }),
      );
      if (groups.length < 2) return one;
      return { suggested: groups.length, unit, selects: groups.map((g) => ({ nodes: g.map((x) => x.n.id) })) };
    }
    case 'list': {
      const items = d.items as unknown[];
      if (fits(items.length, jsonBytes(items))) return one;
      const groups = groupBySize(
        items.map((x, i) => ({ i, bytes: jsonBytes(x) })),
        (x) => ({ items: 1, bytes: x.bytes }),
      );
      if (groups.length < 2) return one;
      return { suggested: groups.length, unit, selects: groups.map((g) => ({ range: [g[0].i, g[g.length - 1].i] })) };
    }
    case 'file': {
      // 파일의 바이트는 실행기에 들어가지 않으므로(코어가 작업 파일로 넣고 id 만 넘긴다) 항목 수로만 나눈다
      const files = d.files as FileItem[];
      if (files.length <= PART_MAX_ITEMS) return one;
      const selects: Array<Record<string, unknown>> = [];
      for (let i = 0; i < files.length; i += PART_MAX_ITEMS) selects.push({ files: files.slice(i, i + PART_MAX_ITEMS).map((f) => f.key) });
      return { suggested: selects.length, unit, selects };
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// describe().data(8.1절). 모양이 틀린 항목은 빼고 그 까닭을 남긴다(보기 조건 views 를 다루는 방법과 같다).

/** 값이 그 종류가 아닌 까닭. 맞으면 null 이다. */
function typeProblem(v: unknown, type: ImportFieldType): string | null {
  const ok =
    type === 'text' ? typeof v === 'string'
    : type === 'number' ? typeof v === 'number' && Number.isFinite(v)
    : type === 'boolean' ? typeof v === 'boolean'
    : type === 'id' ? nonEmpty(v)
    : type === 'ids' ? Array.isArray(v) && v.every(nonEmpty)
    : type === 'texts' ? Array.isArray(v) && v.every((x) => typeof x === 'string')
    : true;
  return ok ? null : `${shownValue(v)} is not ${TYPE_WORDS[type]}`;
}

/** 값이 칸 규정(종류와 정해진 값)에 맞지 않는 까닭. 맞으면 null 이다. */
function valueProblem(v: unknown, spec: ImportFieldSpec): string | null {
  const t = typeProblem(v, spec.type);
  if (t) return t;
  if (spec.values && !spec.values.some((x) => x === v)) return `${shownValue(v)} is not one of the allowed values (${listText(spec.values.map((x) => shownValue(x)))})`;
  return null;
}

/** 칸 규정 하나가 틀린 까닭. 맞으면 null 이다. option 이면 required 를 받지 않는다. */
function specProblem(where: string, spec: unknown, option: boolean): string | null {
  if (!isObject(spec)) return `${where} must be an object with type and about`;
  const unknown = Object.keys(spec).filter((k) => !FIELD_SPEC_KEYS.includes(k));
  if (unknown.length) return `${where} has unknown keys (${unknown.join(', ')}). A field takes type, required, values and about`;
  if (!(IMPORT_FIELD_TYPES as readonly unknown[]).includes(spec.type)) return `type of ${where} must be one of ${IMPORT_FIELD_TYPES.join(', ')}`;
  const type = spec.type as ImportFieldType;
  if (spec.required !== undefined) {
    if (option) return `${where} cannot have required. An option is never required`;
    if (typeof spec.required !== 'boolean') return `required of ${where} must be true or false`;
  }
  if (spec.values !== undefined) {
    if (!AS_TYPES.includes(type)) return `values of ${where} is only for text, number and boolean, not ${type}`;
    if (!Array.isArray(spec.values) || spec.values.length === 0) return `values of ${where} must be a non-empty list`;
    const at = spec.values.findIndex((x) => typeProblem(x, type) !== null);
    if (at >= 0) return `values of ${where} must all be ${TYPE_WORDS[type]}, and ${shownValue(spec.values[at])} is not`;
  }
  if (!nonEmpty(spec.about)) return `${where} needs about (non-empty text)`;
  return null;
}

/** 칸 규정의 모음(fields, edgeFields, options)이 틀린 까닭. 뼈대 칸의 이름은 밝히지 못한다. */
function specsProblem(name: string, specs: unknown, frame: readonly string[], option = false): string | null {
  if (!isObject(specs)) return `${name} must be an object of names and their specs`;
  for (const [k, spec] of Object.entries(specs)) {
    if (k === '') return `${name} has an empty name`;
    if (frame.includes(k)) return `${name} cannot declare ${k}, which is part of the frame`;
    const p = specProblem(`${name}.${k}`, spec, option);
    if (p) return p;
  }
  return null;
}

/**
 * 받는 쪽의 규정 하나가 틀린 까닭(8.1절). 맞으면 null 이다. 나무와 목록은 fields, 그래프는 fields 와 edgeFields, 표는 fields 나 columns: "open"
 * 가운데 하나, 파일은 files 가 있어야 하고, edgeFields 는 그래프, columns 는 표, files 는 파일에만 쓴다. 칸 규정마다 about 이 있어야 하고 values 는
 * 그 종류의 값이다. place 는 적어도 하나다. 모르는 칸은 받지 않는다(옛 instructions 나 required 의 오타가 조용히 지나가지 않게).
 */
function importProblem(im: Obj): string | null {
  const unknown = Object.keys(im).filter((k) => !IMPORT_KEYS.includes(k));
  if (unknown.length) return `it has unknown keys (${unknown.join(', ')}). An import takes ${IMPORT_KEYS.join(', ')}`;
  if (!isExchangeShape(im.shape)) return `shape must be one of ${EXCHANGE_SHAPES.join(', ')}`;
  const shape = im.shape;
  if (!nonEmpty(im.summary)) return 'summary must be non-empty text';
  if (im.edgeFields !== undefined && shape !== 'graph') return 'edgeFields is only for graph';
  if (im.columns !== undefined && shape !== 'table') return 'columns is only for table';
  if (im.files !== undefined && shape !== 'file') return 'files is only for file';
  if (shape === 'file' && im.fields !== undefined) return 'file takes files, not fields';
  if ((shape === 'tree' || shape === 'list' || shape === 'graph') && im.fields === undefined) return `${shape} needs fields`;
  if (shape === 'graph' && im.edgeFields === undefined) return 'graph needs edgeFields ({} when edges take no fields)';
  if (shape === 'table') {
    if ((im.fields === undefined) === (im.columns === undefined)) return 'table needs either fields or columns: "open"';
    if (im.columns !== undefined && im.columns !== 'open') return 'columns must be "open"';
  }
  if (shape === 'file') {
    if (!isObject(im.files)) return 'file needs files: { mediaTypes, max? }';
    const extra = Object.keys(im.files).filter((k) => k !== 'mediaTypes' && k !== 'max');
    if (extra.length) return `files has unknown keys (${extra.join(', ')}). It takes mediaTypes and max`;
    const { mediaTypes, max } = im.files;
    if (!Array.isArray(mediaTypes) || mediaTypes.length === 0 || !mediaTypes.every(nonEmpty)) return 'files.mediaTypes must be a non-empty list of media types';
    if (max !== undefined && !(typeof max === 'number' && Number.isInteger(max) && max >= 1)) return 'files.max must be a whole number of 1 or more';
  }
  // 표의 열에는 뼈대 칸이 없다(행은 칸의 목록이다)
  const frame = shape === 'table' ? [] : EXCHANGE_FRAME_KEYS;
  const fields = im.fields === undefined ? null : specsProblem('fields', im.fields, frame);
  if (fields) return fields;
  const edges = im.edgeFields === undefined ? null : specsProblem('edgeFields', im.edgeFields, frame);
  if (edges) return edges;
  if (im.extras !== undefined) {
    if (!isObject(im.extras) || !Object.values(im.extras).every(nonEmpty)) return 'extras must be an object of key names and their meaning (text)';
    const body = Object.keys(im.extras).filter((k) => HEAD_KEYS.includes(k) || BODY_KEYS[shape].includes(k));
    if (body.length) return `extras cannot name ${body.join(', ')}, which ${shape} data has in its frame`;
  }
  if (!isObject(im.place) || Object.keys(im.place).length === 0) return 'place must name at least one mode, such as { "append": { "about": "At the end" } }';
  for (const [mode, spec] of Object.entries(im.place)) {
    if (mode === '') return 'place has an empty mode name';
    if (!isObject(spec)) return `place.${mode} must be an object with about`;
    const extra = Object.keys(spec).filter((k) => !PLACE_SPEC_KEYS.includes(k));
    if (extra.length) return `place.${mode} has unknown keys (${extra.join(', ')}). A mode takes about and at`;
    if (!nonEmpty(spec.about)) return `place.${mode} needs about (non-empty text)`;
    if (spec.at !== undefined && spec.at !== 'required' && spec.at !== 'optional') return `at of place.${mode} must be "required" or "optional", or left out when the mode takes no at`;
  }
  const options = im.options === undefined ? null : specsProblem('options', im.options, [], true);
  if (options) return options;
  if (im.example !== undefined && !isObject(im.example)) return 'example must be an object';
  return null;
}

/** 플러그인이 밝힌 data 를 본다. 맞는 것만 남기고 뺀 것의 까닭을 problems 에 적는다. 받는 규정은 모양마다 하나다. */
export function checkDeclaration(data: unknown): { declared: DataDeclaration; problems: string[] } {
  const problems: string[] = [];
  const declared: DataDeclaration = {};
  if (data === undefined) return { declared, problems };
  if (!isObject(data)) return { declared, problems: ['data must be a JSON object, so it was left out'] };
  const fieldsOk = (v: unknown): v is Record<string, string> => isObject(v) && Object.values(v).every((x) => typeof x === 'string');
  if (data.exports !== undefined) {
    const e = data.exports;
    if (!isObject(e) || !isExchangeShape(e.shape) || typeof e.summary !== 'string' || !fieldsOk(e.fields)) {
      problems.push(`data.exports must have shape (one of ${EXCHANGE_SHAPES.join(', ')}), summary (text) and fields (field names and their meaning), so it was left out`);
    } else declared.exports = { shape: e.shape, summary: e.summary, fields: e.fields };
  }
  if (data.imports !== undefined) {
    if (!Array.isArray(data.imports)) problems.push('data.imports must be a list, so it was left out');
    else {
      const imports: ImportDeclaration[] = [];
      for (const [i, im] of data.imports.entries()) {
        const problem = isObject(im) ? importProblem(im) : 'it must be a JSON object';
        if (problem) {
          problems.push(`data.imports item ${i}${isObject(im) && isExchangeShape(im.shape) ? ` (${im.shape})` : ''}: ${problem}, so it was left out`);
          continue;
        }
        const decl = im as unknown as ImportDeclaration;
        if (imports.some((x) => x.shape === decl.shape)) {
          problems.push(`data.imports declares shape ${decl.shape} twice, so item ${i} was left out`);
          continue;
        }
        imports.push(decl);
      }
      if (imports.length) declared.imports = imports;
    }
  }
  return { declared, problems };
}

/** 받는 쪽의 규정을 한 줄의 글로(지시의 거절에 붙인다). 정해진 값은 열 개까지 적는다. */
export function declarationText(decl: ImportDeclaration): string {
  const spec = (name: string, s: ImportFieldSpec) => `${name} (${s.type}${s.required ? ', required' : ''}${s.values ? `: ${listText(s.values.map((v) => String(v)))}` : ''})`;
  const specs = (o: Record<string, ImportFieldSpec> | undefined) => (o && Object.keys(o).length ? Object.entries(o).map(([k, s]) => spec(k, s)).join(', ') : 'none');
  const parts = [
    ...(decl.fields ? [`${decl.shape === 'table' ? 'columns' : 'fields'} ${specs(decl.fields)}`] : []),
    ...(decl.columns === 'open' ? ['any columns'] : []),
    ...(decl.edgeFields ? [`edge fields ${specs(decl.edgeFields)}`] : []),
    ...(decl.files ? [`files ${decl.files.mediaTypes.join(', ')}${decl.files.max !== undefined ? ` (at most ${decl.files.max} at once)` : ''}`] : []),
    ...(decl.extras ? [`beside the items ${Object.keys(decl.extras).join(', ')}`] : []),
    `place ${Object.entries(decl.place).map(([m, p]) => `${m}${p.at === 'required' ? ' (at required)' : p.at === 'optional' ? ' (at optional)' : ''}`).join(', ')}`,
    `options ${specs(decl.options)}`,
  ];
  return `The target screen takes ${decl.shape} data with ${parts.join('; ')}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 들이기 지시(4절, 13절 16번, 17번). 코어가 말의 종류와 모양을 보고 select 로 자르고(cutData), map 과 drop 으로 칸을 바꾸어 대상의 규정과 견주며,
// place 와 options 도 규정과 견준다(convertData). 플러그인은 규정에 맞는 데이터와 place, options 만 받는다.

/** 지시의 거절. 받는 말과 대상의 규정(그 모양의 imports 항목)을 함께 싣는다. */
export function instructionsInvalid(problem: string, decl?: ImportDeclaration): AicError {
  return new AicError(
    'INVALID_INPUT',
    `${problem}. Nothing was imported. The instruction words are ${INSTRUCTION_KEYS.join(', ')}${decl ? `. ${declarationText(decl)}` : ''}`,
    'instructions_invalid',
    undefined,
    { words: [...INSTRUCTION_KEYS], ...(decl ? { accepted: decl } : {}) },
  );
}

/** map 의 값 하나가 틀린 까닭. 대상 칸의 이름(글)이거나 { to, values?, else?, as? } 다. 맞으면 null 이다. */
function mapRuleProblem(key: string, v: unknown): string | null {
  if (typeof v === 'string') return v === '' ? `map.${key} must name a target field` : null;
  if (!isObject(v)) return `map.${key} must be a target field name or { "to", "values"?, "else"?, "as"? }`;
  const unknown = Object.keys(v).filter((k) => !MAP_RULE_KEYS.includes(k));
  if (unknown.length) return `map.${key} has unknown keys (${unknown.join(', ')}). It takes to, values, else and as`;
  if (!nonEmpty(v.to)) return `map.${key}.to must name a target field`;
  if (v.values !== undefined && (!isObject(v.values) || !Object.values(v.values).every(isScalar))) return `map.${key}.values must be an object from data values to target values (text, number, true or false)`;
  if (v.else !== undefined && !isScalar(v.else)) return `map.${key}.else must be text, a number, true or false`;
  if (v.else !== undefined && v.values === undefined) return `map.${key}.else is the value for values not listed in values, so it needs values`;
  if (v.as !== undefined && !(MAP_AS as readonly unknown[]).includes(v.as)) return `map.${key}.as must be one of ${MAP_AS.join(', ')}`;
  // values 는 값 하나를 다른 값 하나로 바꾸므로, 글의 목록을 만드는 lines 와는 함께 쓰지 않는다(else 는 values 와만 쓴다)
  if (v.as === 'lines' && v.values !== undefined) return `map.${key}.values changes one value into another, so it cannot be used with as lines, which makes a list of texts`;
  return null;
}

/** 지시의 모양을 본다. 모르는 말이나 틀린 모양이면 instructions_invalid 로 던진다. 빼면 빈 지시다. 대상의 규정과 견주는 일은 convertData 가 한다. */
export function checkInstructions(given: unknown, decl?: ImportDeclaration): ImportInstructions {
  const bad = (problem: string) => instructionsInvalid(problem, decl);
  if (given === undefined || given === null) return {};
  if (!isObject(given)) throw bad('instructions must be a JSON object');
  const unknown = Object.keys(given).filter((k) => !(INSTRUCTION_KEYS as readonly string[]).includes(k));
  if (unknown.length) throw bad(`instructions has unknown words: ${unknown.join(', ')}`);
  const { select, map, drop, place, options } = given;
  if (select !== undefined && !isObject(select)) throw bad('select must be a JSON object');
  if (map !== undefined) {
    if (!isObject(map)) throw bad('map must be an object from data field names to target field names, or to { "to", "values"?, "else"?, "as"? }');
    for (const [k, v] of Object.entries(map)) {
      const p = mapRuleProblem(k, v);
      if (p) throw bad(p);
    }
  }
  if (drop !== undefined && (!Array.isArray(drop) || drop.some((v) => !nonEmpty(v)))) throw bad('drop must be a list of field names');
  if (place !== undefined) {
    if (!isObject(place) || !nonEmpty(place.mode)) throw bad('place must be a JSON object with mode (text), such as { "mode": "under", "at": "t3" }');
    const extra = Object.keys(place).filter((k) => k !== 'mode' && k !== 'at');
    if (extra.length) throw bad(`place has unknown keys (${extra.join(', ')}). It takes mode and at; give other choices in options`);
    if (place.at !== undefined && !nonEmpty(place.at)) throw bad('place.at must be a record id (text)');
  }
  if (options !== undefined && !isObject(options)) throw bad('options must be a JSON object');
  return given as ImportInstructions;
}

export interface CutResult {
  data: ExchangeData;
  /** 플러그인에 넘기는 지시. 코어가 쓴 select 는 빼고, 코어가 쓰지 못한 것(큰 표의 rows, where)만 select 에 남긴다. */
  instructions: ImportInstructions;
  /** 자른 데이터의 항목 수(나무의 노드, 표의 행, 그래프의 노드와 선, 목록의 항목, 파일). */
  items: number;
}

const idList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(nonEmpty);
const rangeOf = (v: unknown): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0) && (v[0] as number) <= (v[1] as number) ? [v[0] as number, v[1] as number] : null;

/**
 * 옆 칸(나무 옆의 links 같은 것). kept 를 주면 from 과 to 가 있는 항목은 양 끝이 자른 것이나 앞서 들인 것이고 적어도 한 끝이 자른 것일 때만 남긴다.
 * kept 가 null 이면(표, 파일) 그대로 둔다.
 */
function keepLinks(d: ExchangeData, shape: ExchangeShape, kept: ReadonlySet<string> | null, imported: ReadonlySet<string>): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(d)) {
    if (HEAD_KEYS.includes(k) || BODY_KEYS[shape].includes(k)) continue;
    out[k] = Array.isArray(v) && kept
      ? v.filter((x) => {
          if (!isObject(x) || typeof x.from !== 'string' || typeof x.to !== 'string') return true;
          const has = (id: string) => kept.has(id) || imported.has(id);
          return has(x.from) && has(x.to) && (kept.has(x.from) || kept.has(x.to));
        })
      : v;
  }
  return out;
}

/** 표의 where 하나가 그 칸에 맞는가. 수끼리는 수로, 그 밖에는 글로 견준다. contains 는 큰 글자와 작은 글자를 가리지 않는다. */
function whereHolds(cell: unknown, op: (typeof WHERE_OPS)[number], value: unknown): boolean {
  const empty = cell === null || cell === undefined || cell === '';
  if (op === 'empty') return empty;
  if (op === 'notEmpty') return !empty;
  const asNumber = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)) ? Number(x) : null);
  const text = (x: unknown) => (x === null || x === undefined ? '' : typeof x === 'string' ? x : JSON.stringify(x));
  if (op === 'contains') return text(cell).toLowerCase().includes(text(value).toLowerCase());
  const a = asNumber(cell);
  const b = asNumber(value);
  const cmp = a !== null && b !== null && (typeof cell === 'number' || typeof value === 'number') ? a - b : text(cell) < text(value) ? -1 : text(cell) > text(value) ? 1 : 0;
  switch (op) {
    case '=':
      return cmp === 0;
    case '!=':
      return cmp !== 0;
    case '<':
      return cmp < 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '>=':
      return cmp >= 0;
  }
}

/**
 * select 로 데이터를 자른다(6절 3번). 플러그인은 전체를 받지 않는다. imported 는 앞서 들인 데이터 항목 id 다. 그래프의 선과 나무 옆의 links 처럼
 * from 과 to 가 있는 것은 양 끝이 자른 것이나 앞서 들인 것일 때 함께 간다. 모양에 맞지 않는 말이나 데이터에 없는 id 는 instructions_invalid 다.
 * - tree: subtree 나 subtrees 의 노드가 뿌리가 되고 그 아래가 함께 간다. depth 는 자른 뿌리부터 남길 층의 수다.
 * - table: columns(열 열쇠의 목록, 그 차례로), rows([처음, 끝], 0 부터, 끝 포함, 원래 행 번호), where([{ column, op, value }], 모두 맞는 행).
 *   행을 자르면 원래 행 번호를 rowIndex 로 옆에 둔다. 큰 표(rowsFile)는 코어가 행을 모르므로 columns 만 쓰고 rows 와 where 는 플러그인에 넘긴다.
 * - graph: nodes(노드 id 의 목록). - list: items(항목 id 의 목록)나 range([처음, 끝]). - file: files(열쇠의 목록).
 */
export function cutData(d: ExchangeData, select: Record<string, unknown> | undefined, imported: ReadonlySet<string>, instructions: ImportInstructions, decl?: ImportDeclaration): CutResult {
  const shape = d.shape;
  const { select: _select, ...rest } = instructions;
  const bad = (problem: string) => instructionsInvalid(problem, decl);
  if (!select || Object.keys(select).length === 0) return { data: d, instructions: rest, items: itemCount(d) };
  const wrong = Object.keys(select).filter((k) => !SELECT_KEYS[shape].includes(k));
  if (wrong.length) throw bad(`select has ${wrong.join(', ')}, which does not fit ${shape} data. For ${shape}, select takes ${SELECT_KEYS[shape].join(', ')}`);
  const missing = (ids: string[], known: ReadonlySet<string>, what: string) => {
    const not = ids.filter((id) => !known.has(id));
    if (not.length) throw bad(`select names ${what} that are not in the data: ${not.slice(0, 20).join(', ')}${not.length > 20 ? ` and ${not.length - 20} more` : ''}`);
  };
  switch (shape) {
    case 'tree': {
      if (select.subtree !== undefined && select.subtrees !== undefined) throw bad('select has subtree and subtrees. Give one of them');
      if (select.subtree !== undefined && !nonEmpty(select.subtree)) throw bad('select.subtree must be an item id');
      if (select.subtrees !== undefined && !idList(select.subtrees)) throw bad('select.subtrees must be a non-empty list of item ids');
      if (select.depth !== undefined && !(typeof select.depth === 'number' && Number.isInteger(select.depth) && select.depth >= 1)) throw bad('select.depth must be a whole number of 1 or more');
      const all = treeLevels(d.roots as TreeNode[]);
      const byId = new Map(all.map((x) => [x.node.id, x.node]));
      const picked = select.subtree !== undefined ? [select.subtree as string] : (select.subtrees as string[] | undefined);
      let roots = d.roots as TreeNode[];
      if (picked) {
        missing(picked, new Set(byId.keys()), 'items');
        if (new Set(picked).size !== picked.length) throw bad('select.subtrees names the same item twice');
        roots = picked.map((id) => byId.get(id)!);
        // 고른 가지가 다른 고른 가지 안에 있으면 같은 항목이 두 번 간다
        const inside = new Set<string>();
        for (const r of roots) for (const x of treeLevels(r.children ?? [])) inside.add(x.node.id);
        const nested = picked.filter((id) => inside.has(id));
        if (nested.length) throw bad(`select.subtrees has items inside another picked item: ${nested.join(', ')}`);
      }
      const depth = select.depth as number | undefined;
      if (depth !== undefined) {
        const copies = roots.map((r) => ({ ...r }));
        const queue: Array<{ from: TreeNode; to: TreeNode; level: number }> = roots.map((r, i) => ({ from: r, to: copies[i], level: 1 }));
        for (let i = 0; i < queue.length; i += 1) {
          const { from, to, level } = queue[i];
          if (level >= depth) {
            to.children = [];
            continue;
          }
          to.children = (from.children ?? []).map((c) => ({ ...c }));
          to.children.forEach((c, j) => queue.push({ from: (from.children ?? [])[j], to: c, level: level + 1 }));
        }
        roots = copies;
      }
      const kept = new Set(treeLevels(roots).map((x) => x.node.id));
      return { data: { ...keepLinks(d, shape, kept, imported), shape, fields: d.fields, ...(d.notIncluded ? { notIncluded: d.notIncluded } : {}), roots }, instructions: rest, items: kept.size };
    }
    case 'table': {
      const columns = d.columns as TableColumn[];
      const keys = new Set(columns.map((c) => c.key));
      if (select.columns !== undefined) {
        if (!idList(select.columns)) throw bad('select.columns must be a non-empty list of column keys');
        missing(select.columns, keys, 'columns');
        if (new Set(select.columns).size !== select.columns.length) throw bad('select.columns names the same column twice');
      }
      let range: [number, number] | null = null;
      if (select.rows !== undefined) {
        range = rangeOf(select.rows);
        if (!range) throw bad('select.rows must be [from, to]: row numbers from 0, from not after to');
      }
      const where: Array<{ column: string; op: (typeof WHERE_OPS)[number]; value: unknown }> = [];
      if (select.where !== undefined) {
        if (!Array.isArray(select.where) || select.where.length === 0) throw bad('select.where must be a non-empty list of { column, op, value }');
        for (const w of select.where) {
          if (!isObject(w) || typeof w.column !== 'string' || !(WHERE_OPS as readonly string[]).includes(w.op as string)) throw bad(`each item of select.where must have column and op (one of ${WHERE_OPS.join(', ')})`);
          if (!keys.has(w.column)) throw bad(`select.where names column ${w.column}, which is not in the data`);
          if (w.op !== 'empty' && w.op !== 'notEmpty' && w.value === undefined) throw bad(`select.where on ${w.column} with ${w.op as string} needs value`);
          where.push({ column: w.column, op: w.op as (typeof WHERE_OPS)[number], value: w.value });
        }
      }
      const picked = select.columns !== undefined ? (select.columns as string[]).map((k) => columns.findIndex((c) => c.key === k)) : null;
      const outColumns = picked ? picked.map((i) => columns[i]) : columns;
      const extras = keepLinks(d, shape, null, imported);
      const head = { ...extras, shape, fields: d.fields, ...(d.notIncluded ? { notIncluded: d.notIncluded } : {}), columns: outColumns };
      if (d.rowsFile !== undefined) {
        // 큰 표는 코어가 행을 읽지 않는다. rows 와 where 는 플러그인이 받아 하거나 거절한다
        const left = { ...(select.rows !== undefined ? { rows: select.rows } : {}), ...(select.where !== undefined ? { where: select.where } : {}) };
        return { data: { ...head, rowsFile: d.rowsFile }, instructions: Object.keys(left).length ? { ...rest, select: left } : rest, items: 0 };
      }
      const rows = d.rows as unknown[][];
      if (range && range[1] >= rows.length) throw bad(`select.rows goes to row ${range[1]}, but the data has ${rows.length} rows (0 to ${rows.length - 1})`);
      const index: number[] = [];
      const [from, to] = range ?? [0, rows.length - 1];
      for (let i = from; i <= to; i += 1) {
        const cells = rows[i];
        if (where.every((w) => whereHolds(cells[columns.findIndex((c) => c.key === w.column)], w.op, w.value))) index.push(i);
      }
      const outRows = index.map((i) => (picked ? picked.map((c) => rows[i][c]) : rows[i]));
      const rowsCut = range !== null || where.length > 0;
      return { data: { ...head, rows: outRows, ...(rowsCut ? { rowIndex: index } : {}) }, instructions: rest, items: outRows.length };
    }
    case 'graph': {
      if (!idList(select.nodes)) throw bad('select.nodes must be a non-empty list of node ids');
      const nodes = d.nodes as Array<Obj & { id: string }>;
      missing(select.nodes, new Set(nodes.map((n) => n.id)), 'nodes');
      const kept = new Set(select.nodes);
      const has = (id: string) => kept.has(id) || imported.has(id);
      const edges = (d.edges as Array<Obj & { from: string; to: string }>).filter((e) => has(e.from) && has(e.to) && (kept.has(e.from) || kept.has(e.to)));
      const outNodes = nodes.filter((n) => kept.has(n.id));
      return {
        data: { ...keepLinks(d, shape, kept, imported), shape, fields: d.fields, ...(d.notIncluded ? { notIncluded: d.notIncluded } : {}), nodes: outNodes, edges },
        instructions: rest,
        items: outNodes.length + edges.length,
      };
    }
    case 'list': {
      if (select.items !== undefined && select.range !== undefined) throw bad('select has items and range. Give one of them');
      const items = d.items as Array<Obj & { id: string }>;
      let out: Array<Obj & { id: string }>;
      if (select.items !== undefined) {
        if (!idList(select.items)) throw bad('select.items must be a non-empty list of item ids');
        missing(select.items, new Set(items.map((x) => x.id)), 'items');
        const wanted = new Set(select.items);
        out = items.filter((x) => wanted.has(x.id));
      } else {
        const range = rangeOf(select.range);
        if (!range) throw bad('select.range must be [from, to]: item numbers from 0, from not after to');
        if (range[1] >= items.length) throw bad(`select.range goes to item ${range[1]}, but the data has ${items.length} items (0 to ${items.length - 1})`);
        out = items.slice(range[0], range[1] + 1);
      }
      const kept = new Set(out.map((x) => x.id));
      return { data: { ...keepLinks(d, shape, kept, imported), shape, fields: d.fields, ...(d.notIncluded ? { notIncluded: d.notIncluded } : {}), items: out }, instructions: rest, items: out.length };
    }
    case 'file': {
      if (!idList(select.files)) throw bad('select.files must be a non-empty list of file keys');
      const files = d.files as FileItem[];
      missing(select.files, new Set(files.map((f) => f.key)), 'files');
      const wanted = new Set(select.files);
      const out = files.filter((f) => wanted.has(f.key));
      return { data: { ...keepLinks(d, shape, null, imported), shape, fields: d.fields, ...(d.notIncluded ? { notIncluded: d.notIncluded } : {}), files: out }, instructions: rest, items: out.length };
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 칸 바꾸기와 견주기(4절, 5.5절, 13절 17번). 대상이 밝힌 규정대로 바꾸고, 맞지 않으면 아무것도 들이지 않는다.

/** data_not_accepted 에 싣는 맞지 않는 것 하나. item 은 항목 id, 파일의 열쇠, 'row 3'(원래 행 번호), 'columns', 'files' 가운데 하나다. */
export interface DataProblem {
  item: string;
  field?: string;
  value?: unknown;
  problem: string;
}

/** importData 에 넘길 것. 자르고(cutData) 바꾸고 견준(convertData) 데이터와 지시, 그리고 코어가 넣지 않은 것이다. */
export interface PreparedData extends CutResult {
  /** 코어가 뺀 것(drop 의 칸, 대상이 받지 않는 칸과 옆 칸). 플러그인이 돌려준 dropped 는 이 뒤에 붙는다. */
  dropped: ExchangeNote[];
}

/**
 * 바꾼 데이터가 대상의 규정에 맞지 않는다(5.5절). 아무것도 들이지 않았다고 말하고 앞의 몇 개를 글로 적는다. details 에는 앞의 PROBLEMS_SHOWN 개,
 * 모두의 수, 대상의 규정을 싣는다. 값은 VALUE_TEXT_MAX 글자에서 자른다. 이 컴퓨터의 경로는 싣지 않는다(7절 5번).
 */
export function dataNotAccepted(problems: DataProblem[], decl: ImportDeclaration, where = 'The target screen'): AicError {
  const line = (p: DataProblem) => `${p.item}${p.field !== undefined ? ` ${p.field}` : ''}: ${p.problem}`;
  const more = problems.length > PROBLEMS_IN_TEXT ? `, and ${problems.length - PROBLEMS_IN_TEXT} more` : '';
  return new AicError(
    'INVALID_INPUT',
    `${where}: the data does not fit what it takes, so nothing was imported. ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}: ${problems.slice(0, PROBLEMS_IN_TEXT).map(line).join('; ')}${more}. Fix map (values, else or as change values; a name renames a field) or drop, and call again. details.problems lists the first ${PROBLEMS_SHOWN} and details.accepted is what the target takes`,
    'data_not_accepted',
    undefined,
    { problems: problems.slice(0, PROBLEMS_SHOWN).map((p) => (p.value !== undefined ? { ...p, value: detailValue(p.value) } : p)), count: problems.length, accepted: decl },
  );
}

/**
 * 데이터에서 names(id 를 정할 때 내용에서 진짜 id 로 바꾼 임시 이름) 가운데 하나와 똑같은 글 값(5.2절). 코어는 플러그인 내용의 뜻을 모르므로 내용에서
 * 그런 글이 데이터에서 온 글인지 새 record 를 가리키는 임시 이름인지 가를 수 없다. 그래서 하나라도 있으면 들이기를 data_not_accepted 로 거절한다.
 * 임시 이름과 같은 꼴이라도 이 들이기가 쓰지 않은 이름이면 바뀌지 않으므로 여기에 들지 않는다. 항목의 칸은 항목 id(파일은 열쇠, 표는 행 번호)와
 * 칸 이름으로, 몸통 밖의 칸(fields 의 뜻, notIncluded, 옆 칸)은 그 칸 이름을 item 으로 적는다. 칸 안의 목록과 객체도 본다. 재귀를 쓰지 않는다.
 */
export function sameAsTempText(d: ExchangeData, names: ReadonlySet<string>): DataProblem[] {
  const out: DataProblem[] = [];
  if (!names.size) return out;
  const scan = (item: string, field: string | undefined, value: unknown) => {
    const stack: unknown[] = [value];
    while (stack.length) {
      const v = stack.pop();
      if (typeof v === 'string') {
        if (names.has(v)) out.push({ item, ...(field !== undefined ? { field } : {}), value: v, problem: `"${v}" is exactly the temporary name of a new record in this import, and the core cannot tell such text from a reference to that record` });
      } else if (Array.isArray(v)) {
        for (let i = v.length - 1; i >= 0; i -= 1) stack.push(v[i]);
      } else if (isObject(v)) {
        const values = Object.values(v);
        for (let i = values.length - 1; i >= 0; i -= 1) stack.push(values[i]);
      }
    }
  };
  const items = (list: readonly Obj[], label: (x: Obj) => string, skip?: string) => {
    for (const x of list) for (const [k, v] of Object.entries(x)) if (k !== skip) scan(label(x), k, v);
  };
  const byId = (x: Obj) => String(x.id);
  switch (d.shape) {
    case 'tree':
      items(treeNodes(d), byId, 'children');
      break;
    case 'list':
      items(d.items as Obj[], byId);
      break;
    case 'graph':
      items(d.nodes as Obj[], byId);
      items(d.edges as Obj[], byId);
      break;
    case 'file':
      items(d.files as Obj[], (x) => String(x.key));
      break;
    case 'table': {
      const columns = d.columns as TableColumn[];
      for (const c of columns) scan('columns', c.key, c);
      const rowLabel = (n: number) => `row ${Array.isArray(d.rowIndex) ? (d.rowIndex as number[])[n] : n}`;
      for (const [n, r] of ((d.rows as unknown[][] | undefined) ?? []).entries()) for (const [i, v] of r.entries()) scan(rowLabel(n), columns[i]?.key ?? String(i), v);
      break;
    }
  }
  for (const [k, v] of Object.entries(d)) if (k !== 'shape' && !BODY_KEYS[d.shape].includes(k)) scan(k, undefined, v);
  return out;
}

/** as 가 값을 바꾸지 못했다는 표시. */
const NOT_CAST = Symbol('not cast');

/** 글의 목록(texts)인가. */
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * 값의 종류를 바꾼다(MapRule.as). 글은 수와 true, false 를 글로, 글의 목록을 줄바꿈("\n")으로 이은 한 글로 받는다. 수는 유한한 수나 앞뒤 빈칸을 빼면
 * 유한한 수인 글을, 참거짓은 true, false, "true", "false"(큰 글자 작은 글자 가리지 않는다), 1, 0 을 받는다. lines 는 글을 줄바꿈(\r\n 과 \n)에서
 * 나눠 글의 목록으로 한다. 끝의 줄바꿈이 만드는 마지막 빈 줄 하나는 빼고, 가운데의 빈 줄은 빈 글로 둔다(texts 는 빈 글을 막지 않는다). 이미 글의
 * 목록이면 그대로 두고, 수와 true, false 는 한 줄의 목록이 된다.
 */
function castValue(v: unknown, as: NonNullable<MapRule['as']>): unknown {
  switch (as) {
    case 'text':
      if (isTexts(v)) return v.join('\n');
      return typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' ? String(v) : NOT_CAST;
    case 'lines': {
      if (isTexts(v)) return v;
      if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') return [String(v)];
      if (typeof v !== 'string') return NOT_CAST;
      const lines = v.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      return lines;
    }
    case 'number': {
      if (typeof v === 'number') return Number.isFinite(v) ? v : NOT_CAST;
      if (typeof v !== 'string' || v.trim() === '') return NOT_CAST;
      const n = Number(v.trim());
      return Number.isFinite(n) ? n : NOT_CAST;
    }
    case 'boolean': {
      if (typeof v === 'boolean') return v;
      if (v === 1 || v === 0) return v === 1;
      const t = typeof v === 'string' ? v.trim().toLowerCase() : null;
      return t === 'true' ? true : t === 'false' ? false : NOT_CAST;
    }
  }
}

/**
 * map 의 규칙으로 값 하나를 바꾼다(4절). as 로 종류를 바꾸고 values 로 값을 바꾸며, values 에 없는 값은 else 가 있으면 그 값이 된다. 빈 값(null, '')은
 * as 와 else 로 바꾸지 않는다(빈 것은 빈 것이다). values 에 '' 를 적으면 빈 글은 바꾼다. as 가 바꾸지 못하면 값은 그대로이고 그 까닭을 돌려준다.
 * 거절은 견주는 차례에 한다(대상이 받지 않아 빠지는 칸이면 거절하지 않는다).
 */
export function convertValue(v: unknown, rule: MapRule): { value: unknown; problem?: string } {
  if (v === null || v === undefined) return { value: v };
  let value: unknown = v;
  if (rule.as !== undefined && value !== '') {
    const cast = castValue(value, rule.as);
    if (cast === NOT_CAST) return { value: v, problem: `${shownValue(v)} cannot be read as ${rule.as === 'lines' ? 'lines of text' : TYPE_WORDS[rule.as]}` };
    value = cast;
  }
  if (rule.values !== undefined) {
    const key = typeof value === 'string' ? value : isScalar(value) ? String(value) : (JSON.stringify(value) ?? '');
    if (has(rule.values, key)) value = rule.values[key];
    else if (rule.else !== undefined && value !== '') value = rule.else;
  }
  return { value };
}

/** 나무를 노드마다 얕게 베낀다. 칸을 고쳐도 데이터 파일에서 읽은 것은 그대로다. 재귀를 쓰지 않는다. */
function copyTree(roots: readonly TreeNode[]): { roots: TreeNode[]; nodes: TreeNode[] } {
  const out = roots.map((r) => ({ ...r }));
  const nodes: TreeNode[] = [...out];
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (Array.isArray(n.children)) {
      n.children = n.children.map((c) => ({ ...c }));
      nodes.push(...n.children);
    }
  }
  return { roots: out, nodes };
}

/** 칸을 가진 항목의 무리. 그래프는 노드(fields)와 선(edgeFields)이 따로이고, 파일은 받는 칸이 없다. */
interface ItemGroup {
  items: Obj[];
  specs: Record<string, ImportFieldSpec>;
  edge: boolean;
  label: (item: Obj) => string;
}

/**
 * select 로 자른 데이터를 지시와 대상의 규정(그 모양의 imports 항목)대로 바꾸고 견준다(4절의 2번에서 6번). 차례는 이렇다.
 * 1. drop 의 칸(표는 열)을 뺀다. 데이터에 없는 이름은 instructions_invalid 다. 옆 칸의 이름이면 그 옆 칸을 뺀다.
 * 2. map 대로 칸 이름을 바꾸고, 규칙(MapRule)이면 값도 바꾼다(convertValue). 그래프는 노드와 선에 같은 map 을 쓰고, 표는 열 열쇠를 바꾸고 그 열의
 *    칸을 바꾼다. 큰 표(rowsFile)는 코어가 행을 읽지 않으므로 값을 바꾸는 규칙은 instructions_invalid 다. 한 칸을 빼면서 바꾸거나, 두 칸이 같은
 *    이름이 되거나, 바꾼 이름이 그대로 가는 다른 칸의 이름이면 instructions_invalid 다. 뼈대 칸은 바꾸거나 빼지 못한다.
 * 3. 대상이 받지 않는 칸(fields, edgeFields 밖. 열이 정해진 표는 밝히지 않은 열)을 빼고 dropped 에 적는다. columns: "open" 이면 빼지 않는다.
 * 4. 대상이 받지 않는 옆 칸(extras 밖)을 빼고 dropped 에 적는다.
 * 5. 모든 항목을 규정과 견준다(꼭 있어야 하는 칸, 종류, 정해진 값, 파일 형식과 수). 꼭 있어야 하지 않는 칸의 빈 값(null, '')은 뺀다. 맞지 않는 것이
 *    하나라도 있으면 모두 모아 data_not_accepted 로 던진다.
 * 6. place 의 방법과 at, options 의 이름과 값을 규정과 견준다. 틀리면 instructions_invalid 다.
 * 결과의 항목에는 대상이 밝힌 칸만 있고, fields 도 바꾼 이름 가운데 대상이 받는 것만 남는다. 지시에는 place, options 와 코어가 쓰지 못한 select 만
 * 남는다. 받은 데이터는 고치지 않는다. where 는 거절의 글에 쓰는 화면의 이름이다.
 */
export function convertData(cut: CutResult, decl: ImportDeclaration, where?: string): PreparedData {
  const d = cut.data;
  const shape = d.shape;
  const bad = (problem: string) => instructionsInvalid(problem, decl);
  const given = cut.instructions;
  const rules = new Map<string, MapRule>(Object.entries(given.map ?? {}).map(([k, v]) => [k, typeof v === 'string' ? { to: v } : v]));
  const drop = [...new Set(given.drop ?? [])];
  const frame: readonly string[] = shape === 'file' ? FILE_FRAME_KEYS : shape === 'table' ? [] : EXCHANGE_FRAME_KEYS;
  const sides = Object.keys(d).filter((k) => !HEAD_KEYS.includes(k) && !BODY_KEYS[shape].includes(k));
  const out: Obj = { ...d };
  const groups: ItemGroup[] = [];
  const byId = (x: Obj) => x.id as string;
  let columns: TableColumn[] = [];
  let rows: unknown[][] | null = null;
  switch (shape) {
    case 'tree': {
      const t = copyTree(d.roots as TreeNode[]);
      out.roots = t.roots;
      groups.push({ items: t.nodes, specs: decl.fields ?? {}, edge: false, label: byId });
      break;
    }
    case 'list':
      out.items = (d.items as Obj[]).map((x) => ({ ...x }));
      groups.push({ items: out.items as Obj[], specs: decl.fields ?? {}, edge: false, label: byId });
      break;
    case 'graph':
      out.nodes = (d.nodes as Obj[]).map((x) => ({ ...x }));
      out.edges = (d.edges as Obj[]).map((x) => ({ ...x }));
      groups.push({ items: out.nodes as Obj[], specs: decl.fields ?? {}, edge: false, label: byId }, { items: out.edges as Obj[], specs: decl.edgeFields ?? {}, edge: true, label: byId });
      break;
    case 'file':
      out.files = (d.files as Obj[]).map((x) => ({ ...x }));
      groups.push({ items: out.files as Obj[], specs: {}, edge: false, label: (x) => x.key as string });
      break;
    case 'table':
      columns = (d.columns as TableColumn[]).map((c) => ({ ...c }));
      rows = Array.isArray(d.rows) ? (d.rows as unknown[][]).map((r) => [...r]) : null;
      break;
  }
  const rowLabel = (n: number) => `row ${Array.isArray(d.rowIndex) ? (d.rowIndex as number[])[n] : n}`;
  /** 표의 열을 뺀다. 행이 있으면 빈 값이 아닌 칸의 수를 함께 돌려준다. */
  const removeColumns = (gone: (key: string) => boolean): Array<{ key: string; count?: number }> => {
    const at = columns.flatMap((c, i) => (gone(c.key) ? [i] : []));
    if (!at.length) return [];
    const removed = at.map((i) => ({ key: columns[i].key, ...(rows ? { count: rows.filter((r) => !isEmpty(r[i])).length } : {}) }));
    const keep = columns.flatMap((_, i) => (at.includes(i) ? [] : [i]));
    columns = keep.map((i) => columns[i]);
    if (rows) rows = rows.map((r) => keep.map((i) => r[i]));
    return removed;
  };

  // 데이터의 칸 이름. 표는 열 열쇠이고, 그 밖에는 fields 에 적은 칸(옆 칸은 빼고)과 항목에 실제로 있는 칸이다. 뼈대 칸은 들지 않는다
  const known = new Set<string>();
  if (shape === 'table') for (const c of columns) known.add(c.key);
  else {
    for (const k of Object.keys(d.fields)) if (!sides.includes(k) && !frame.includes(k)) known.add(k);
    for (const g of groups) for (const it of g.items) for (const k of Object.keys(it)) if (!frame.includes(k)) known.add(k);
  }
  const kindOf = (name: string): 'frame' | 'field' | 'side' | null => (frame.includes(name) ? 'frame' : known.has(name) ? 'field' : sides.includes(name) ? 'side' : null);
  const fieldList = () => listText([...known]) || 'none';
  for (const name of drop) {
    const kind = kindOf(name);
    if (kind === 'frame') throw bad(`drop names ${name}, which is part of the frame of ${shape} data and always goes`);
    if (kind === null) throw bad(`drop names ${name}, which is not a field of the data. Its fields are ${fieldList()}`);
  }
  const targets = new Map<string, string>();
  for (const [name, rule] of rules) {
    const kind = kindOf(name);
    if (drop.includes(name)) throw bad(`${name} is in both drop and map. Give it in one of them`);
    if (kind === 'frame') throw bad(`map names ${name}, which is part of the frame of ${shape} data and cannot be renamed`);
    if (kind === 'side') throw bad(`map names ${name}, which is beside the items, not a field of them. map works on fields of the items; give ${name} in drop to leave it out`);
    if (kind === null) throw bad(`map names ${name}, which is not a field of the data. Its fields are ${fieldList()}`);
    if (frame.includes(rule.to)) throw bad(`map.${name} goes to ${rule.to}, which is part of the frame of ${shape} data`);
    const first = targets.get(rule.to);
    if (first !== undefined) throw bad(`map.${first} and map.${name} both go to ${rule.to}. Give each target field once`);
    targets.set(rule.to, name);
    if (known.has(rule.to) && !rules.has(rule.to) && !drop.includes(rule.to)) throw bad(`map.${name} goes to ${rule.to}, but the data already has a field ${rule.to} that stays as it is. Map ${rule.to} to another name or drop it`);
    if (shape === 'table' && !rows && (rule.as !== undefined || rule.values !== undefined)) {
      throw bad(`map.${name} changes values, but the rows of this table are in work file ${d.rowsFile as string}, which the core does not read. Give only a new name for the column, or leave it as it is`);
    }
  }

  const dropped: ExchangeNote[] = [];
  // 1. drop
  for (const name of drop) {
    if (kindOf(name) === 'side') {
      const v = out[name];
      delete out[name];
      dropped.push({ what: name, ...(Array.isArray(v) ? { count: v.length } : {}) });
    } else if (shape === 'table') {
      const [r] = removeColumns((k) => k === name);
      dropped.push({ what: `field ${name}`, ...(r?.count !== undefined ? { count: r.count } : {}) });
    } else {
      let count = 0;
      for (const g of groups) {
        for (const it of g.items) {
          if (!has(it, name)) continue;
          delete it[name];
          count += 1;
        }
      }
      dropped.push({ what: `field ${name}`, count });
    }
  }
  // 2. map. 값을 바꾸지 못한 것은 견주는 차례(5)에서 그 칸이 아직 있을 때만 거절의 까닭이 된다
  const failed = new Map<string, DataProblem>();
  const cellKey = (item: string, field: string) => `${item}\u0000${field}`;
  if (shape === 'table') {
    for (const [i, c] of columns.entries()) {
      const rule = rules.get(c.key);
      if (!rule) continue;
      c.key = rule.to;
      if (!rows || (rule.as === undefined && rule.values === undefined)) continue;
      for (const [n, r] of rows.entries()) {
        const res = convertValue(r[i], rule);
        r[i] = res.value;
        if (res.problem) failed.set(cellKey(rowLabel(n), rule.to), { item: rowLabel(n), field: rule.to, value: r[i], problem: res.problem });
      }
    }
  } else if (rules.size) {
    for (const g of groups) {
      for (const it of g.items) {
        // 먼저 모두 꺼낸 뒤 둔다. 두 칸의 이름을 맞바꾸는 map 도 된다
        const moved: Array<[MapRule, unknown]> = [];
        for (const [name, rule] of rules) {
          if (!has(it, name)) continue;
          moved.push([rule, it[name]]);
          delete it[name];
        }
        for (const [rule, v] of moved) {
          const res = convertValue(v, rule);
          put(it, rule.to, res.value);
          if (res.problem) failed.set(cellKey(g.label(it), rule.to), { item: g.label(it), field: rule.to, value: v, problem: res.problem });
        }
      }
    }
  }
  // 3. 대상이 받지 않는 칸
  if (shape === 'table') {
    if (decl.fields) for (const r of removeColumns((k) => !has(decl.fields!, k))) dropped.push({ what: `field ${r.key}`, ...(r.count !== undefined ? { count: r.count } : {}), note: NOT_TAKEN });
  } else {
    for (const g of groups) {
      const counts = new Map<string, number>();
      for (const it of g.items) {
        for (const k of Object.keys(it)) {
          if (frame.includes(k) || has(g.specs, k)) continue;
          delete it[k];
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
      for (const [k, count] of counts) dropped.push({ what: `${g.edge ? 'edge field' : 'field'} ${k}`, count, note: NOT_TAKEN });
    }
  }
  // 4. 대상이 받지 않는 옆 칸
  for (const k of sides) {
    if (!has(out, k) || (decl.extras && has(decl.extras, k))) continue;
    const v = out[k];
    delete out[k];
    // 빈 목록은 버린 것이 없으므로 적지 않는다. 목록이면 그 수를 적는다
    if (Array.isArray(v) && v.length === 0) continue;
    dropped.push({ what: k, ...(Array.isArray(v) ? { count: v.length } : {}), note: NOT_TAKEN });
  }
  if (shape === 'table') {
    out.columns = columns;
    if (rows) out.rows = rows;
  }
  // fields 도 바꾼 이름으로, 대상이 받는 것만 남긴다
  const taken = new Set([...Object.keys(decl.fields ?? {}), ...Object.keys(decl.edgeFields ?? {}), ...Object.keys(decl.extras ?? {}), ...(decl.columns === 'open' ? columns.map((c) => c.key) : [])]);
  const fields: Record<string, string> = {};
  for (const [k, meaning] of Object.entries(d.fields)) {
    if (drop.includes(k)) continue;
    const to = rules.get(k)?.to ?? k;
    if (taken.has(to) && !has(fields, to)) put(fields, to, meaning);
  }
  out.fields = fields;

  // 5. 견주기
  const problems: DataProblem[] = [];
  /** 빈 값이 아닌 칸 하나를 견준다. as 가 바꾸지 못한 칸이면 그 까닭이다. */
  const checkValue = (item: string, field: string, v: unknown, spec: ImportFieldSpec | null) => {
    const cast = failed.get(cellKey(item, field));
    if (cast) problems.push(cast);
    else if (spec) {
      const p = valueProblem(v, spec);
      if (p) problems.push({ item, field, value: v, problem: p });
    }
  };
  if (shape === 'table') {
    const specs = decl.fields;
    if (specs) {
      for (const [name, spec] of Object.entries(specs)) if (spec.required && !columns.some((c) => c.key === name)) problems.push({ item: 'columns', field: name, problem: 'this required column is missing' });
    }
    for (const [n, r] of (rows ?? []).entries()) {
      for (const [i, c] of columns.entries()) {
        const spec = specs && has(specs, c.key) ? specs[c.key] : null;
        if (isEmpty(r[i])) {
          if (spec?.required) problems.push({ item: rowLabel(n), field: c.key, problem: 'required but empty' });
          continue;
        }
        checkValue(rowLabel(n), c.key, r[i], spec);
      }
    }
  } else if (shape === 'file') {
    const files = decl.files ?? { mediaTypes: [] };
    const base = (t: string) => t.split(';')[0].trim().toLowerCase();
    const takes = files.mediaTypes.map(base);
    const list = groups[0].items;
    for (const f of list) {
      if (!takes.includes(base(f.mediaType as string))) problems.push({ item: f.key as string, field: 'mediaType', value: f.mediaType, problem: `${base(f.mediaType as string)} is not a media type the target takes (${files.mediaTypes.join(', ')})` });
    }
    if (files.max !== undefined && list.length > files.max) problems.push({ item: 'files', problem: `${list.length} files, but the target takes at most ${files.max} at once. Pick fewer with select.files` });
  } else {
    for (const g of groups) {
      for (const it of g.items) {
        const item = g.label(it);
        for (const [name, spec] of Object.entries(g.specs)) {
          const v = has(it, name) ? it[name] : undefined;
          if (isEmpty(v)) {
            if (spec.required) problems.push({ item, field: name, problem: 'required but missing' });
            else if (has(it, name)) delete it[name];
            continue;
          }
          checkValue(item, name, v, spec);
        }
      }
    }
  }
  if (problems.length) throw dataNotAccepted(problems, decl, where);

  // 6. place 와 options
  const { select, place, options } = given;
  if (place !== undefined) {
    if (!has(decl.place, place.mode)) throw bad(`place.mode ${place.mode} is not a mode the target takes. It takes ${Object.keys(decl.place).join(', ')}`);
    const spec = decl.place[place.mode];
    if (spec.at === 'required' && place.at === undefined) throw bad(`place.mode ${place.mode} needs at (${spec.about})`);
    if (spec.at === undefined && place.at !== undefined) throw bad(`place.mode ${place.mode} takes no at`);
  }
  if (options !== undefined) {
    for (const [k, v] of Object.entries(options)) {
      if (!decl.options || !has(decl.options, k)) {
        const names = Object.keys(decl.options ?? {});
        throw bad(`options.${k} is not an option the target takes. It takes ${names.length ? names.join(', ') : 'no options'}`);
      }
      const p = valueProblem(v, decl.options[k]);
      if (p) throw bad(`options.${k}: ${p}`);
    }
  }
  return {
    data: out as ExchangeData,
    instructions: { ...(select !== undefined ? { select } : {}), ...(place !== undefined ? { place } : {}), ...(options !== undefined ? { options } : {}) },
    items: cut.items,
    dropped,
  };
}

/**
 * 대상이 받는 칸 이름(미리보기, 5.3절). 나무와 목록의 항목과 그래프의 노드는 fields, 그래프의 선은 edgeFields, 표는 열 열쇠(fields), 옆 칸은 extras 다.
 * 항목에 실제로 있는 칸만이고, 차례는 데이터의 fields 의 차례다.
 */
export function receivedFields(d: ExchangeData): { fields?: string[]; edgeFields?: string[]; extras?: string[] } {
  const names = (items: readonly Obj[]) => {
    const seen = new Set(items.flatMap((x) => Object.keys(x)).filter((k) => !EXCHANGE_FRAME_KEYS.includes(k)));
    return [...Object.keys(d.fields).filter((k) => seen.has(k)), ...[...seen].filter((k) => !has(d.fields, k))];
  };
  const extras = Object.keys(d).filter((k) => !HEAD_KEYS.includes(k) && !BODY_KEYS[d.shape].includes(k));
  const side = extras.length ? { extras } : {};
  switch (d.shape) {
    case 'tree':
      return { fields: names(treeNodes(d)), ...side };
    case 'list':
      return { fields: names(d.items as Obj[]), ...side };
    case 'graph':
      return { fields: names(d.nodes as Obj[]), edgeFields: names(d.edges as Obj[]), ...side };
    case 'table':
      return { fields: (d.columns as TableColumn[]).map((c) => c.key), ...side };
    case 'file':
      return side;
  }
}

/** 데이터의 항목 수(cutData 의 items 와 같은 셈). */
export function itemCount(d: ExchangeData): number {
  switch (d.shape) {
    case 'tree':
      return treeNodes(d).length;
    case 'table':
      return Array.isArray(d.rows) ? d.rows.length : 0;
    case 'graph':
      return (d.nodes as unknown[]).length + (d.edges as unknown[]).length;
    case 'list':
      return (d.items as unknown[]).length;
    case 'file':
      return (d.files as unknown[]).length;
  }
}

/** 버린 것의 목록(dropped)을 본다. 틀리면 PLUGIN_FAILURE 의 까닭이다. */
export function droppedOf(v: unknown): { notes: ExchangeNote[]; problem: string | null } {
  const problem = notesProblem(v, 'dropped');
  return { notes: problem || v === undefined ? [] : (v as ExchangeNote[]), problem };
}
