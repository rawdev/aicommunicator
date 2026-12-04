// CSV 글 읽기(docs/ko/plugins/table.md 4절). RFC 4180(따옴표, 따옴표 안의 줄바꿈, 두 따옴표), 쉼표와 탭과 세미콜론 구분자 짐작,
// 앞의 BOM 무시. 첫 줄이 머리다. 열 종류는 값으로 짐작한다(숫자, 참과 거짓, ISO 날짜, 나머지는 글). 쓰기는 chart.js 의 tcCsv 다.
import { tcDateValue, type Cell, type ColumnType } from './chart.js';
import { MAX_COLUMNS, MAX_CSV_CHARS, MAX_ROWS, num, Reject } from './values.ts';

export interface ParsedCsv {
  header: string[];
  rows: string[][];
  delimiter: string;
}

const DELIMITERS = [',', '\t', ';'];
const delimiterWord = (d: string) => (d === '\t' ? 'tab' : d === ';' ? 'semicolon' : 'comma');

/** 머리 줄(따옴표 밖)에 가장 많이 나오는 구분자. 없으면 쉼표다. */
function guessDelimiter(text: string): string {
  let best = ',';
  let most = 0;
  for (const d of DELIMITERS) {
    let n = 0;
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (c === '"') quoted = !quoted;
      else if (!quoted && (c === '\n' || c === '\r')) break;
      else if (!quoted && c === d) n += 1;
    }
    if (n > most) {
      most = n;
      best = d;
    }
  }
  return best;
}

/**
 * CSV 글을 머리와 행으로 나눈다. 빈 줄은 건너뛴다. 머리보다 칸이 많은 행은 줄 번호를 적어 거절하고, 적은 행은 빈 칸으로 채운다.
 * maxRows 를 넘으면 거절한다.
 */
export function parseCsv(input: unknown, what = 'csv', maxRows = MAX_ROWS): ParsedCsv {
  if (typeof input !== 'string') throw new Reject('INVALID_INPUT', `${what} is CSV text with a header line first. Got: ${JSON.stringify(input)?.slice(0, 80) ?? 'nothing'}`);
  if (input.length > MAX_CSV_CHARS) throw new Reject('INVALID_INPUT', `${what} is ${num(input.length)} characters. One operation takes at most ${num(MAX_CSV_CHARS)}. Send the rows in parts with rows.append, or keep the whole data in a file (source.set)`);
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const d = guessDelimiter(text);
  const records: Array<{ cells: string[]; line: number }> = [];
  // 칸마다 정규식 하나로 읽는다. 글자마다 이어 붙이면 QuickJS 에서 2MB 가 2초를 넘는다(13절).
  // 따옴표 칸: 두 따옴표("")가 섞인 글을 되돌아가지 않고 읽는다(닫는 따옴표가 없어도 빨리 실패한다). 보통 칸: 구분자와 줄바꿈 앞까지
  const quotedRe = /"([^"]*(?:""[^"]*)*)"/y;
  const plainRe = new RegExp(`[^${d === '\t' ? '\\t' : d}\\r\\n]*`, 'y');
  const dCode = d.charCodeAt(0);
  const n = text.length;
  let cells: string[] = [];
  let line = 1;
  let start = 1;
  const endRow = () => {
    if (!(cells.length === 1 && cells[0] === '')) records.push({ cells, line: start });
    if (records.length > maxRows + 1) throw new Reject('INVALID_INPUT', `${what} has more than ${num(maxRows)} rows. A table has at most ${num(MAX_ROWS)} rows. Keep the whole data in a CSV file and put a chosen part in the table (source.set)`);
    cells = [];
  };
  const plain = (at: number) => {
    plainRe.lastIndex = at;
    return plainRe.exec(text)![0];
  };
  let i = 0;
  for (;;) {
    let cell: string;
    if (text.charCodeAt(i) === 34) {
      // 칸 처음의 따옴표만 따옴표 칸을 연다
      quotedRe.lastIndex = i;
      const m = quotedRe.exec(text);
      if (!m) throw new Reject('INVALID_INPUT', `${what}: a quoted value that starts on line ${line} has no closing quote`);
      cell = m[1].includes('""') ? m[1].replace(/""/g, '"') : m[1];
      if (m[1].includes('\n')) line += m[1].split('\n').length - 1;
      i = quotedRe.lastIndex;
      // 닫는 따옴표 뒤에 글이 더 있으면 그대로 붙인다
      const tail = plain(i);
      cell += tail;
      i += tail.length;
    } else {
      cell = plain(i);
      i += cell.length;
    }
    cells.push(cell);
    if (i >= n) {
      endRow();
      break;
    }
    const c = text.charCodeAt(i);
    if (c === dCode) {
      i += 1;
      continue;
    }
    // 줄바꿈(CR LF, LF, CR)
    i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
    endRow();
    line += 1;
    start = line;
    if (i >= n) break;
  }
  if (!records.length) throw new Reject('INVALID_INPUT', `${what} is empty. Give a header line with the column names first`);
  const header = records[0].cells.map((h) => h.trim());
  if (header.length > MAX_COLUMNS) throw new Reject('INVALID_INPUT', `${what} has ${header.length} columns. A table has at most ${MAX_COLUMNS}`);
  const rows = records.slice(1).map((r) => {
    if (r.cells.length > header.length) throw new Reject('INVALID_INPUT', `${what}: line ${r.line} has ${r.cells.length} values but the header has ${header.length} (the ${delimiterWord(d)} is the separator). Quote values that have a ${delimiterWord(d)} in them`);
    while (r.cells.length < header.length) r.cells.push('');
    return r.cells;
  });
  return { header, rows, delimiter: d };
}

const NUMBER = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?(?:[eE][+-]?\d+)?$|^[+-]?\.\d+(?:[eE][+-]?\d+)?$/;

/** 글을 숫자로. 천 단위 쉼표를 받는다. 앞에 0 이 붙은 정수(007, 우편번호 같은 것)는 숫자로 보지 않는다. */
export function numberOf(text: string): number | null {
  const t = text.trim();
  if (!NUMBER.test(t)) return null;
  if (/^[+-]?0\d/.test(t)) return null;
  const v = Number(t.replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
}
const boolOf = (text: string) => {
  const t = text.trim().toLowerCase();
  return t === 'true' ? true : t === 'false' ? false : null;
};

/** 열 하나의 값으로 종류를 짐작한다. 빈 칸은 보지 않는다. 모두 비었으면 text 다. */
export function guessType(values: string[]): ColumnType {
  let seen = 0;
  let isNum = true;
  let isBool = true;
  let isDate = true;
  for (const raw of values) {
    const v = raw.trim();
    if (v === '') continue;
    seen += 1;
    if (isNum && numberOf(v) === null) isNum = false;
    if (isBool && boolOf(v) === null) isBool = false;
    if (isDate && tcDateValue(v) === null) isDate = false;
    if (!isNum && !isBool && !isDate) return 'text';
  }
  if (!seen) return 'text';
  return isNum ? 'number' : isBool ? 'bool' : isDate ? 'date' : 'text';
}

/** CSV 의 글 칸 하나를 열 종류의 값으로. 빈 칸은 null 이다. 바꾸지 못하는 값은 글 그대로 둔다(맞지 않는 값으로 보인다). */
export function cellOf(text: string, type: ColumnType): Cell {
  if (text.trim() === '') return null;
  if (type === 'number') return numberOf(text) ?? text;
  if (type === 'bool') return boolOf(text) ?? text;
  if (type === 'date') return text.trim();
  return text;
}
