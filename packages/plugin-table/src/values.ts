// 표와 차트의 값: 입력을 읽고 거절하는 것, 한도, 숫자를 글로 적는 것(docs/ko/plugins/table.md 3절, 4절).
// 거절 글은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 어떤 값을 받는지 적는다.
import type { CallContext } from '@aic/plugin-sdk';
import { TC_TYPES, tcGroup, type Cell, type ColumnType, type TcColumn } from './chart.js';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

// --- 한도(13절에 잰 값과 까닭을 적었다) ---

/** 한 화면의 표와 차트. */
export const MAX_TABLES = 20;
export const MAX_CHARTS = 40;
/** 표 하나의 열. */
export const MAX_COLUMNS = 100;
/**
 * 표 하나의 행과 한 화면의 셀. 논리는 부를 때마다 상태 전체(모든 표의 모든 행)를 받아 읽으므로, 이것이 없으면 큰 표가 한 번 부름의
 * 2초를 넘는다. 이 한도에서 읽기(project)와 그림이 QuickJS 에서 1초 안팎이다(logic.test.ts 의 가장 무거운 화면). 넘는 데이터는 파일로 두고
 * 고른 부분만 넣는다(3.3절).
 */
export const MAX_ROWS = 5000;
export const MAX_CELLS = 200000;
/** 행 조각(record rows) 하나의 셀. 행 하나를 고치면 그 조각만 다시 쓴다. */
export const PART_CELLS = 5000;
/**
 * 조작 하나가 받는 CSV 글의 길이. 글을 칸으로 나누고 종류를 짐작하고 지문을 구하는 데 QuickJS 에서 1MB 가 1초 가까이 걸린다(13절).
 * 더 큰 데이터는 rows.append 로 나눠 보내거나 파일로 둔다.
 */
export const MAX_CSV_CHARS = 1_000_000;
/** rows.update 하나가 바꾸는 셀. */
export const MAX_UPDATES = 5000;
export const MAX_NAME = 120;
export const MAX_NOTE = 2000;
export const MAX_SHOWN = 300;
/** 글 셀 하나의 길이. */
export const MAX_CELL_TEXT = 2000;
export const MAX_UNIT = 40;
export const FILE_ID = /^file-[1-9][0-9]*$/;
export const DIGEST = /^[0-9a-f]{8}$/;
export const KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** 행 조각 하나의 행 수. 열이 많으면 줄어든다. */
export const rowsPerPart = (columns: number) => Math.max(1, Math.floor(PART_CELLS / Math.max(1, columns)));

// --- 글 ---

export const q = (t: string) => `"${t}"`;
export const many = (n: number, word: string, plural = `${word}s`) => `${tcGroup(String(n))} ${n === 1 ? word : plural}`;
export const num = (n: number) => tcGroup(String(n));
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const got = (v: unknown) => {
  if (v === undefined) return 'nothing';
  const s = JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 120)}...` : s;
};

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
export function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Fields ${what} does not know: ${extra.join(', ')}. Fields it takes: ${allowed.join(', ')}`);
}

// 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다. 플러그인이 만든 임시 이름($~0.1)도 같다
const looksTemp = (t: string, ctx: CallContext) => ctx.tempNames.includes(t) || /^\$~\d+\.\d+$/.test(t);

/** 한 줄 글. 앞뒤 빈칸은 뺀다. */
export function lineInput(v: unknown, what: string, ctx: CallContext, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text. Got: ${got(v)}`);
  const t = v.trim();
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters (${t.length})`);
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new Reject('INVALID_INPUT', `${what} is one line of text without line breaks or control characters`);
  if (looksTemp(t, ctx)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

/** 이름. need 가 참이면 빈 이름을 받지 않는다. */
export function nameInput(v: unknown, what: string, ctx: CallContext, need: boolean): string {
  const t = lineInput(v, what, ctx, MAX_NAME);
  if (need && t === '') throw new Reject('INVALID_INPUT', `${what} is required: one line of text, 1 to ${MAX_NAME} characters`);
  return t;
}

/** 여러 줄이어도 되는 메모. */
export function noteInput(v: unknown, ctx: CallContext): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `note must be text. Got: ${got(v)}`);
  const t = v.trim();
  if (t.length > MAX_NOTE) throw new Reject('INVALID_INPUT', `note is longer than ${MAX_NOTE} characters (${t.length})`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t)) throw new Reject('INVALID_INPUT', 'note has control characters. Line breaks and tabs are fine');
  if (looksTemp(t, ctx)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

// --- 열 ---

/** 열 종류. 모르는 종류는 text 로 본다(3.1절, 거절하지 않는다). 흔한 다른 이름은 바꾼다. */
export function typeInput(v: unknown, what: string): ColumnType {
  if (v === undefined || v === null) return 'text';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} is one of ${TC_TYPES.join(', ')}. Got: ${got(v)}`);
  const t = v.trim().toLowerCase();
  const alias: Record<string, ColumnType> = { int: 'number', integer: 'number', float: 'number', double: 'number', decimal: 'number', numeric: 'number', boolean: 'bool', datetime: 'date', time: 'date', timestamp: 'date', string: 'text', category: 'text' };
  if ((TC_TYPES as readonly string[]).includes(t)) return t as ColumnType;
  return alias[t] ?? 'text';
}

/** 이름에서 열 key 를 만든다. 영문자, 숫자, _, - 만 남기고, 없으면 col 과 차례다. */
export function keyFrom(name: string, index: number, taken: Set<string>): string {
  let base = name
    .trim()
    .toLowerCase()
    .replace(/[\s.]+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (!base) base = `col${index + 1}`;
  let key = base;
  for (let k = 2; taken.has(key); k += 1) key = `${base}_${k}`;
  return key;
}

/**
 * 열 목록. 항목은 { key?, name, type?, unit? } 이나 이름 글 하나다. key 가 없으면 이름에서 만든다. old 가 있으면 같은 key 의 열을 이어받는
 * 것으로 본다(table.set). 돌려주는 from 은 새 열마다 옛 열의 차례(새 열이면 -1)다.
 */
export function columnsInput(v: unknown, ctx: CallContext, old: TcColumn[] = []): { columns: TcColumn[]; from: number[] } {
  if (!Array.isArray(v) || v.length === 0) throw new Reject('INVALID_INPUT', `columns is a list of 1 to ${MAX_COLUMNS} columns, each { "key": "sales", "name": "Sales", "type": "number", "unit": "USD" } (key, type and unit can be left out) or just a name. Got: ${got(v)}`);
  if (v.length > MAX_COLUMNS) throw new Reject('INVALID_INPUT', `columns has ${v.length} columns. A table has at most ${MAX_COLUMNS}`);
  const taken = new Set<string>();
  const given = v.map((item, i) => {
    const at = `columns[${i}]`;
    const c = typeof item === 'string' ? { name: item } : item;
    if (!isObject(c)) throw new Reject('INVALID_INPUT', `${at} is a column like { "name": "Sales", "type": "number" } or a name. Got: ${got(item)}`);
    onlyKeys(c, ['key', 'name', 'type', 'unit'], at);
    if (c.key !== undefined && (typeof c.key !== 'string' || !KEY.test(c.key))) throw new Reject('INVALID_INPUT', `key of ${at} has English letters, digits, _ and -, up to 64 characters. Got: ${got(c.key)}`);
    if (typeof c.key === 'string') {
      if (taken.has(c.key)) throw new Reject('INVALID_INPUT', `Two columns have key ${c.key}. Keys are different in one table`);
      taken.add(c.key);
    }
    return c;
  });
  const columns = given.map((c, i): TcColumn => {
    const at = `columns[${i}]`;
    const prev = typeof c.key === 'string' ? old.find((o) => o.key === c.key) : undefined;
    // 이름이 없으면 옛 열의 이름, 새 열이면 key 를 이름으로 쓴다({ "key": "price", "type": "number" } 만 보내도 된다)
    const name = c.name === undefined && prev ? prev.name : c.name === undefined && typeof c.key === 'string' ? c.key : nameInput(c.name, `name of ${at}`, ctx, true);
    const key = typeof c.key === 'string' ? c.key : keyFrom(name, i, taken);
    taken.add(key);
    const type = c.type === undefined && prev ? prev.type : typeInput(c.type, `type of ${at}`);
    const unit = c.unit === undefined ? (prev?.unit ?? null) : lineInput(c.unit, `unit of ${at}`, ctx, MAX_UNIT) || null;
    return { key, name, type, unit };
  });
  const names = new Set<string>();
  for (const c of columns) {
    if (names.has(c.name)) throw new Reject('INVALID_INPUT', `Two columns are named ${q(c.name)}. Give each column its own name (the CSV header uses the names)`);
    names.add(c.name);
  }
  return { columns, from: columns.map((c) => old.findIndex((o) => o.key === c.key)) };
}

/** key 나 이름으로 찾은 열의 차례. 없으면 -1. */
export function columnIndex(columns: TcColumn[], v: unknown): number {
  if (typeof v !== 'string') return -1;
  const k = columns.findIndex((c) => c.key === v);
  return k >= 0 ? k : columns.findIndex((c) => c.name === v);
}

export const columnList = (columns: TcColumn[]) => columns.map((c) => (c.key === c.name ? c.key : `${c.key} ${q(c.name)}`)).join(', ');

// --- 셀 ---

/** 셀 하나. 숫자, 글, 참과 거짓, null(빈 칸)이다. 열 종류와 맞지 않아도 받고 그대로 둔다(3.1절). */
export function cellInput(v: unknown, at: string, ctx: CallContext): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${at} is not a finite number`);
    return v === 0 ? 0 : v;
  }
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (v.length > MAX_CELL_TEXT) throw new Reject('INVALID_INPUT', `${at} is text longer than ${MAX_CELL_TEXT} characters (${v.length})`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) throw new Reject('INVALID_INPUT', `${at} has control characters. Line breaks and tabs are fine`);
    if (looksTemp(v, ctx)) throw new Reject('INVALID_INPUT', `${at} "${v}" is the same as a temporary name in this request, so it cannot be used as text`);
    return v;
  }
  throw new Reject('INVALID_INPUT', `${at} is a number, text, true or false, or null for an empty cell. Got: ${got(v)}`);
}

/**
 * 행 목록. 행은 열의 차례대로의 값 배열이거나 열 key(또는 열 이름)를 칸으로 가진 객체다. 짧은 배열과 빠진 칸은 빈 칸이다.
 * first 는 거절 글에 적을 첫 행의 번호다.
 */
export function rowsInput(v: unknown, columns: TcColumn[], ctx: CallContext, first = 0): Cell[][] {
  if (!Array.isArray(v)) throw new Reject('INVALID_INPUT', `rows is a list of rows. A row is a list of values in column order, like ["2026-01", "North", 120], or an object with column keys, like { "month": "2026-01", "sales": 120 }. Got: ${got(v)}`);
  if (v.length > MAX_ROWS) throw new Reject('INVALID_INPUT', `rows has ${num(v.length)} rows. A table has at most ${num(MAX_ROWS)} rows. For more data, keep the whole data in a CSV file and put a chosen part in the table (source.set)`);
  const n = columns.length;
  return v.map((row, i) => {
    const at = `row ${first + i}`;
    if (Array.isArray(row)) {
      if (row.length > n) throw new Reject('INVALID_INPUT', `${at} has ${row.length} values but the table has ${n} columns (${columnList(columns)})`);
      const out: Cell[] = new Array(n);
      for (let k = 0; k < n; k += 1) out[k] = cellInput(row[k], `${at}, column ${columns[k].key}`, ctx);
      return out;
    }
    if (isObject(row)) {
      const out: Cell[] = new Array(n).fill(null);
      for (const [k, val] of Object.entries(row)) {
        const c = columnIndex(columns, k);
        if (c < 0) throw new Reject('INVALID_INPUT', `${at} has a field ${q(k)} that is not a column. Columns: ${columnList(columns)}`);
        out[c] = cellInput(val, `${at}, column ${columns[c].key}`, ctx);
      }
      return out;
    }
    throw new Reject('INVALID_INPUT', `${at} is a list of values or an object with column keys. Got: ${got(row)}`);
  });
}

/** 행 번호. 0 에서 시작한다. */
export function rowIndexInput(v: unknown, what: string, count: number): number {
  if (!Number.isInteger(v) || (v as number) < 0) throw new Reject('INVALID_INPUT', `${what} is a row number, a whole number from 0. Got: ${got(v)}`);
  if ((v as number) >= count) throw new Reject('INVALID_INPUT', `${what} is ${v}, but the table has ${many(count, 'row')} (0 to ${count - 1})`);
  return v as number;
}
