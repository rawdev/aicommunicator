// 화면 사이에 넘기는 데이터의 모양(draft_plugin_exchange.md 3.3절, 3.5절, 4절, 6절, 8.1절). 코어는 모양과 뼈대(항목의 id, 나무의 children, 선의
// from 과 to, 표의 열과 행, 파일의 열쇠)만 보고 칸의 뜻은 읽지 않는다. 이 모듈은 뼈대 검사, 설명(수, 표본, 나눔), describe().data 의 검사, 들이기
// 지시의 검사와 select 로 자르기를 한다. 파일과 저장소에 닿지 않는 계산뿐이다.
import { EXCHANGE_SHAPES, isExchangeShape, type DataDeclaration, type ExchangeData, type ExchangeNote, type ExchangeShape, type ImportInstructions } from '@aic/plugin-sdk';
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

/** 플러그인이 밝힌 data 를 본다. 맞는 것만 남기고 뺀 것의 까닭을 problems 에 적는다. */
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
      const imports: NonNullable<DataDeclaration['imports']> = [];
      for (const [i, im] of data.imports.entries()) {
        const ins = isObject(im) ? im.instructions : undefined;
        const insOk = isObject(ins) && Object.entries(ins).every(([k, v]) => (INSTRUCTION_KEYS as readonly string[]).includes(k) && typeof v === 'string');
        if (!isObject(im) || !isExchangeShape(im.shape) || typeof im.summary !== 'string' || !insOk || (im.example !== undefined && !isObject(im.example))) {
          problems.push(`data.imports item ${i} must have shape, summary (text) and instructions (text for any of ${INSTRUCTION_KEYS.join(', ')}), and example must be an object, so it was left out`);
          continue;
        }
        if (imports.some((x) => x.shape === im.shape)) {
          problems.push(`data.imports declares shape ${im.shape} twice, so item ${i} was left out`);
          continue;
        }
        imports.push({ shape: im.shape, summary: im.summary, instructions: ins as Record<string, string>, ...(im.example !== undefined ? { example: im.example as ImportInstructions } : {}) });
      }
      if (imports.length) declared.imports = imports;
    }
  }
  return { declared, problems };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 들이기 지시(4절, 13절 16번). 코어가 말의 종류와 모양을 보고 select 로 자른다. map, drop, place, options 는 플러그인이 본다.

/** 지시의 거절. 받는 말과 대상이 밝힌 지시를 함께 싣는다. */
export function instructionsInvalid(problem: string, accepted?: Record<string, string>): AicError {
  const declared = accepted ? Object.entries(accepted).map(([k, v]) => `${k} (${v})`).join(', ') : '';
  return new AicError(
    'INVALID_INPUT',
    `${problem}. Nothing was imported. The instruction words are ${INSTRUCTION_KEYS.join(', ')}${declared ? `. The target screen accepts for this shape: ${declared}` : ''}`,
    'instructions_invalid',
    undefined,
    { accepted: [...INSTRUCTION_KEYS], ...(accepted ? { declared: accepted } : {}) },
  );
}

/** 지시의 모양을 본다. 모르는 말이나 틀린 모양이면 instructions_invalid 로 던진다. 빼면 빈 지시다. */
export function checkInstructions(given: unknown, accepted?: Record<string, string>): ImportInstructions {
  if (given === undefined || given === null) return {};
  if (!isObject(given)) throw instructionsInvalid('instructions must be a JSON object', accepted);
  const unknown = Object.keys(given).filter((k) => !(INSTRUCTION_KEYS as readonly string[]).includes(k));
  if (unknown.length) throw instructionsInvalid(`instructions has unknown words: ${unknown.join(', ')}`, accepted);
  const { select, map, drop, place, options } = given;
  if (select !== undefined && !isObject(select)) throw instructionsInvalid('select must be a JSON object', accepted);
  if (map !== undefined && (!isObject(map) || Object.values(map).some((v) => typeof v !== 'string'))) throw instructionsInvalid('map must be an object from data field names to target field names (text)', accepted);
  if (drop !== undefined && (!Array.isArray(drop) || drop.some((v) => typeof v !== 'string'))) throw instructionsInvalid('drop must be a list of field names', accepted);
  if (place !== undefined && (!isObject(place) || typeof place.mode !== 'string')) throw instructionsInvalid('place must be a JSON object with mode (text), such as { "mode": "under", "at": "t3" }', accepted);
  if (options !== undefined && !isObject(options)) throw instructionsInvalid('options must be a JSON object', accepted);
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
export function cutData(d: ExchangeData, select: Record<string, unknown> | undefined, imported: ReadonlySet<string>, instructions: ImportInstructions, accepted?: Record<string, string>): CutResult {
  const shape = d.shape;
  const { select: _select, ...rest } = instructions;
  const bad = (problem: string) => instructionsInvalid(problem, accepted);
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

/**
 * 칸의 말(map, drop)을 어디서 쓰고 검사하는가(4절, 13절 16번). 지금은 대상 플러그인이 받아 쓰고 자기가 밝힌 칸과 견주어 거절하므로(5.2절), 코어는
 * select 로 자른 데이터를 그대로 두고 map 과 drop 을 지시에 남겨 넘긴다. 코어가 칸을 바꾸고 그 결과를 대상의 선언(describe().data.imports)과 견주게
 * 바꿀 때는 이 함수만 고친다. 받는 것은 cutData 의 결과와 그 모양의 대상 선언이다.
 */
export function fieldWords(cut: CutResult, _declared?: NonNullable<DataDeclaration['imports']>[number]): CutResult {
  return cut;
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
