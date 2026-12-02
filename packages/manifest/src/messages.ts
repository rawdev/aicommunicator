// 외부 연결의 메시지 표(032 31.3절). 제조사가 AI 에게 보낼 글을 미리 표로 내고, 실행할 때는 자유 글 대신 메시지 id 와 값만 보낸다.
// 등록할 때 검사한 글만 AI 에게 간다. 코어는 연결 정의의 messages 파일을 이 검사로 받고, 등록 사이트(036)가 열리면 같은 검사에
// 사람의 검토를 더한다. 표 파일을 읽는 것과 지문(sha256)은 부르는 쪽이 한다. 여기는 글과 값만 본다.
import { isVersion } from './version.ts';

export const MESSAGE_TABLE_FORMAT = 'aic-link-messages/1';
/** 표 파일의 크기 한도(바이트). */
export const MESSAGE_TABLE_MAX_BYTES = 64 * 1024;
/** 한 표의 메시지 수 한도. */
export const MESSAGE_TABLE_MAX_MESSAGES = 100;
/** 메시지 글 하나의 길이 한도. 글은 ASCII 라 글자 수와 바이트 수가 같다. */
export const MESSAGE_TEXT_MAX = 200;
/** enum 값의 낱말 수와 낱말 하나의 길이 한도. */
export const MESSAGE_ENUM_MAX_VALUES = 20;
export const MESSAGE_ENUM_WORD_MAX = 40;
/** 값을 넣어 푼 글의 길이 한도. 넘으면 값이 틀린 것으로 다룬다. */
export const MESSAGE_RENDERED_MAX = 400;
/** date 값의 길이 한도. RFC 3339 의 소수 자리로 글을 길게 늘이지 못하게 한다. */
export const MESSAGE_DATE_MAX = 40;
/** 검사가 돌려주는 까닭의 수 한도. 나머지는 수만 적는다. */
const MAX_PROBLEMS = 50;

const MESSAGE_ID = /^[a-z][a-z0-9_]{0,63}$/;
/** 글 안의 {이름}. 설계(032 31.3절)가 정하지 않아 메시지 id 와 같은 모양에 32자로 정했다. */
const VALUE_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
/** id 값. 마침표와 : 와 / 를 받지 않는다. 값을 넣어 주소(evil.com, https:)를 만들지 못하게 하기 위해서다. */
const ID_VALUE = /^[A-Za-z0-9_-]{1,64}$/;
/** {이름} 바로 앞과 뒤에 올 수 있는 글자. 빈칸과 문장 부호뿐이다. 글 끝의 마침표는 valueEdgeProblems 가 따로 본다. */
const VALUE_EDGE = /^[ ,;!?()'"]$/;
const ENUM_WORD = /^[A-Za-z0-9 _-]+$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

export type MessageValueType = 'integer' | 'number' | 'date' | 'id' | 'enum';
export const MESSAGE_VALUE_TYPES: readonly MessageValueType[] = ['integer', 'number', 'date', 'id', 'enum'];

/** 값 하나의 종류. 자유 글 값은 없다. */
export type MessageValueSpec = { type: 'integer' | 'number' | 'date' | 'id' } | { type: 'enum'; values: string[] };

export interface MessageDef {
  /** 영어 글. {이름} 은 values 에 적은 값이 들어갈 자리다. */
  text: string;
  values?: Record<string, MessageValueSpec>;
}

export interface MessageTable {
  format: typeof MESSAGE_TABLE_FORMAT;
  version: string;
  messages: Record<string, MessageDef>;
}

export type MessageTableCheck = { ok: true; table: MessageTable } | { ok: false; problems: string[] };

/** 메시지 id 의 모양인가. 모양이 틀린 id 는 AI 에게 옮겨 적지 않는다. */
export function isMessageId(v: unknown): v is string {
  return typeof v === 'string' && MESSAGE_ID.test(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 글에 주소처럼 보이는 것(://, www., 글자 사이의 마침표, @)이 있는가. 표의 글과 값을 넣어 푼 글에 같이 쓴다. */
function hasAddress(text: string): boolean {
  return text.includes('://') || /www\./i.test(text) || /[A-Za-z0-9]\.[A-Za-z0-9]/.test(text) || text.includes('@');
}

/**
 * {이름} 의 앞뒤 글자. 바로 앞과 뒤는 글 처음이나 끝, 빈칸, 문장 부호(, ; ! ? ( ) ' ")여야 한다. 마침표는 {이름} 바로 뒤에서 그 뒤가 빈칸이나
 * 글 끝일 때(문장 끝)만 받는다. 값을 마침표, /, : 나 다른 값과 붙여 주소를 만들지 못하게 하기 위해서다(`{s}//{h}.{t}` 같은 것).
 */
function valueEdgeProblems(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const before = start === 0 ? null : text[start - 1];
    const after = end >= text.length ? null : text[end];
    const beforeOk = before === null || VALUE_EDGE.test(before);
    const afterOk = after === null || VALUE_EDGE.test(after) || (after === '.' && (end + 1 >= text.length || text[end + 1] === ' '));
    if (!beforeOk || !afterOk) {
      out.push(`The characters right before and after {${m[1]}} must be a space or punctuation (, ; ! ? ( ) ' "). A period may follow it only at the end of a sentence (followed by a space or the end of the text)`);
    }
  }
  return out;
}

/**
 * 메시지 글 하나의 까닭들. 영어(눈에 보이는 ASCII 0x20 에서 0x7E, 글자 하나 이상), 200자까지, 주소를 넣지 못하고(://, www., 글자
 * 사이의 마침표, @), < > [ ] 역따옴표 역슬래시를 받지 않는다. {이름} 은 values 에 적은 것만 쓰고, 적은 것은 한 번 이상 나와야 하며, 앞뒤는
 * 빈칸이나 문장 부호다(valueEdgeProblems).
 */
function textProblems(text: unknown, names: readonly string[]): string[] {
  if (typeof text !== 'string' || text === '') return ['text must be non-empty text'];
  const out: string[] = [];
  if (text.length > MESSAGE_TEXT_MAX) out.push(`The text is over ${MESSAGE_TEXT_MAX} characters (${text.length} characters)`);
  if ([...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) > 0x7e)) out.push('The text may only use visible ASCII (0x20 to 0x7E). Line breaks and non-English characters are not accepted');
  if (!/[A-Za-z]/.test(text)) out.push('The text must be an English sentence');
  if (hasAddress(text)) out.push('The text cannot contain addresses (://, www., a period between letters, and @ are not accepted)');
  if (/[<>[\]`\\]/.test(text)) out.push('The text must not use < > [ ] backticks or backslashes');
  out.push(...valueEdgeProblems(text));
  const used = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1];
    if (!VALUE_NAME.test(name)) out.push(`{${name}} is not shaped like a value name (starts with a lowercase English letter, up to 32 lowercase letters, digits, and _)`);
    else if (!names.includes(name)) out.push(`{${name}} is not in values`);
    used.add(name);
  }
  if (/[{}]/.test(text.replace(PLACEHOLDER, ''))) out.push('There is an unmatched { or }');
  for (const n of names) if (!used.has(n)) out.push(`${n} in values does not appear in the text`);
  return out;
}

/** values 의 까닭들. 이름마다 종류 하나이고, enum 은 낱말 목록을 함께 적는다. */
function valuesProblems(values: unknown): string[] {
  if (values === undefined) return [];
  if (!isPlainObject(values)) return ['values must be an object that gives a type for each name'];
  const out: string[] = [];
  for (const [name, spec] of Object.entries(values)) {
    const at = `value ${name}`;
    if (!VALUE_NAME.test(name)) out.push(`${at}: the name starts with a lowercase English letter and has up to 32 lowercase letters, digits, and _`);
    if (!isPlainObject(spec) || !MESSAGE_VALUE_TYPES.includes(spec.type as MessageValueType)) {
      out.push(`${at}: type must be one of ${MESSAGE_VALUE_TYPES.join(', ')}. There is no free text value`);
      continue;
    }
    const extra = Object.keys(spec).filter((k) => k !== 'type' && !(spec.type === 'enum' && k === 'values'));
    if (extra.length) out.push(`${at}: unknown fields ${extra.join(', ')}`);
    if (spec.type !== 'enum') continue;
    const words = spec.values;
    if (!Array.isArray(words) || words.length === 0 || words.length > MESSAGE_ENUM_MAX_VALUES) {
      out.push(`${at}: the values of an enum must be a list of 1 to ${MESSAGE_ENUM_MAX_VALUES} words`);
      continue;
    }
    for (const w of words) {
      if (typeof w !== 'string' || w.length > MESSAGE_ENUM_WORD_MAX || !ENUM_WORD.test(w)) {
        out.push(`${at}: an enum word has up to ${MESSAGE_ENUM_WORD_MAX} English letters, digits, spaces, and _-`);
        break;
      }
    }
    if (new Set(words).size !== words.length) out.push(`${at}: enum words repeat`);
  }
  return out;
}

/**
 * 메시지 표 파일을 검사한다(032 31.3절). 통과하지 못한 표는 통째로 쓰지 않는다. 파일은 64KB 까지, 메시지는 100개까지, id 는
 * `^[a-z][a-z0-9_]{0,63}$`, 글과 값의 규칙은 textProblems 와 valuesProblems 다. 까닭은 사람의 화면에만 보인다.
 */
export function checkMessageTable(data: Uint8Array | string): MessageTableCheck {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (bytes.byteLength > MESSAGE_TABLE_MAX_BYTES) return { ok: false, problems: [`The table file is over ${MESSAGE_TABLE_MAX_BYTES} bytes (${bytes.byteLength} bytes)`] };
  let raw: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    // 해석기의 글은 파일의 일부를 옮겨 적을 수 있어 까닭은 적지 않는다.
    return { ok: false, problems: ['The table file is not UTF-8 JSON'] };
  }
  if (!isPlainObject(raw)) return { ok: false, problems: ['The table must be an object with format, version, and messages'] };
  const problems: string[] = [];
  const extra = Object.keys(raw).filter((k) => !['format', 'version', 'messages'].includes(k));
  if (extra.length) problems.push(`Unknown fields: ${extra.join(', ')}`);
  if (raw.format !== MESSAGE_TABLE_FORMAT) problems.push(`format must be ${MESSAGE_TABLE_FORMAT}`);
  if (!isVersion(raw.version)) problems.push('version must be semver such as 1.0.0');
  if (!isPlainObject(raw.messages)) {
    problems.push('messages must be an object that gives text for each message id');
    return { ok: false, problems };
  }
  const entries = Object.entries(raw.messages);
  if (entries.length === 0) problems.push('messages is empty');
  if (entries.length > MESSAGE_TABLE_MAX_MESSAGES) problems.push(`There are more than ${MESSAGE_TABLE_MAX_MESSAGES} messages (${entries.length})`);
  for (const [id, def] of entries) {
    const at = `message ${MESSAGE_ID.test(id) ? id : '(malformed id)'}`;
    if (!MESSAGE_ID.test(id)) problems.push(`${at}: the id starts with a lowercase English letter and has up to 64 lowercase letters, digits, and _`);
    if (!isPlainObject(def)) {
      problems.push(`${at}: must be an object with text and values`);
      continue;
    }
    const unknown = Object.keys(def).filter((k) => k !== 'text' && k !== 'values');
    if (unknown.length) problems.push(`${at}: unknown fields ${unknown.join(', ')}`);
    const vp = valuesProblems(def.values);
    for (const p of vp) problems.push(`${at}: ${p}`);
    const names = isPlainObject(def.values) ? Object.keys(def.values) : [];
    for (const p of textProblems(def.text, names)) problems.push(`${at}: ${p}`);
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_PROBLEMS);
    if (problems.length > MAX_PROBLEMS) shown.push(`${problems.length - MAX_PROBLEMS} more`);
    return { ok: false, problems: shown };
  }
  return { ok: true, table: raw as unknown as MessageTable };
}

/** 날짜 값: `YYYY-MM-DD` 나 RFC 3339 의 날짜와 시각. 40자까지이고 달력에 있는 날이어야 한다. */
function isDateValue(v: string): boolean {
  if (v.length > MESSAGE_DATE_MAX) return false;
  const time = RFC3339.exec(v);
  const m = DAY.exec(v) ?? time;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return false;
  return !time || (Number(time[4]) <= 23 && Number(time[5]) <= 59 && Number(time[6]) <= 60);
}

/** 값 하나가 그 종류에 맞는가. */
function valueFits(spec: MessageValueSpec, v: unknown): boolean {
  switch (spec.type) {
    case 'integer':
      return typeof v === 'number' && Number.isSafeInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'date':
      return typeof v === 'string' && isDateValue(v);
    case 'id':
      return typeof v === 'string' && ID_VALUE.test(v);
    case 'enum':
      return typeof v === 'string' && spec.values.includes(v);
    default:
      return false;
  }
}

/**
 * 메시지 id 와 값을 글로 푼다(032 31.3절). 표가 없거나 등록하지 않은 id 는 unknown_id, 값이 빠지거나 더 있거나 종류가 틀리면
 * bad_values, id 의 모양이 틀리면 malformed_id 다. 값을 넣은 글에 표의 글과 같은 주소 검사를 다시 하고, 걸리거나 400자를 넘으면
 * bad_values 다. 주소 검사에서 수와 날짜 값 안의 소수점(0.5, 10:00:00.5Z)은 주소로 보지 않는다. 그 값 하나로는 주소가 되지 않고, 보면
 * 소수가 든 number 값을 늘 거절하게 되기 때문이다. 풀지 못하면 글을 만들지 않는다.
 */
export function renderMessage(
  table: MessageTable | null,
  id: unknown,
  values: unknown,
): { ok: true; text: string } | { ok: false; why: 'malformed_id' | 'unknown_id' | 'bad_values' } {
  if (!isMessageId(id)) return { ok: false, why: 'malformed_id' };
  if (!table || !Object.hasOwn(table.messages, id)) return { ok: false, why: 'unknown_id' };
  const def = table.messages[id];
  const given = values === undefined ? {} : values;
  if (!isPlainObject(given)) return { ok: false, why: 'bad_values' };
  const specs = def.values ?? {};
  const names = Object.keys(specs);
  if (Object.keys(given).some((k) => !Object.hasOwn(specs, k))) return { ok: false, why: 'bad_values' };
  for (const n of names) if (!Object.hasOwn(given, n) || !valueFits(specs[n], given[n])) return { ok: false, why: 'bad_values' };
  const text = def.text.replace(PLACEHOLDER, (_, n: string) => String(given[n]));
  const numeric = (n: string) => specs[n].type === 'integer' || specs[n].type === 'number' || specs[n].type === 'date';
  const probe = def.text.replace(PLACEHOLDER, (_, n: string) => (numeric(n) ? String(given[n]).replace(/\./g, '_') : String(given[n])));
  if (text.length > MESSAGE_RENDERED_MAX || hasAddress(probe)) return { ok: false, why: 'bad_values' };
  return { ok: true, text };
}
