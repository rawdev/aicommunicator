// 로그의 논리. QuickJS 안에서 돌아가는 순수 함수들이다(rawdev 2026-12-09).
// 화면은 로그 하나를 보인다. 사람이 열었거나 AI 가 올린 작업 파일 하나(log record 의 file)와, AI 가 끝에 더한 줄들(chunk record)이다.
// 파일의 줄은 record 에 넣지 않는다. 화면이 파일을 직접 읽고 마지막 20,000 줄을 보인다. 논리가 받는 파일의 글은 앞 20,000자뿐이다(코어의 한도).
// 형식은 짐작하지 않는다. 처음에는 줄을 그대로 보이고, AI 가 처음 줄들을 읽고 format.set 으로 정하면 화면이 모든 줄을 다시 읽는다.
import type {
  CallContext,
  DataDeclaration,
  Description,
  ExchangeData,
  ExchangeNote,
  ExportRequest,
  ImportContext,
  ImportOk,
  PlanResult,
  PluginLogic,
  ProjectResult,
  StateSnapshot,
  Violation,
  WorkFileFacts,
} from '@aic/plugin-sdk';
import type { Change, ContentRef, RecordValue, Scope } from '@aic/protocol';
import { LOG_MATCH_CHARS, LOG_PRESET_NAMES, logCompile, logFormatName, logFormatProblem, type LogFormat, type LogLine } from './parse.js';

const PACKAGE_ID = 'aic.log';
const VERSION = '0.1.1';
export const SELECTION_FORMAT = 'aic.log/selection-1';

/** 화면에 보이는 줄의 한도. 파일의 마지막 줄과 AI 가 더한 줄을 합쳐 이만큼이다. AI 가 더한 줄도 이만큼만 남긴다. */
export const MAX_LINES = 20_000;
/** chunk record 하나의 줄 수. */
export const CHUNK_LINES = 100;
/** AI 가 더하는 줄 하나의 글자 수. 넘으면 자른다. */
export const LINE_CHARS = 2_000;
/** 한 번에 더하는 줄 수와 글자 수. 요청 하나는 8MB 를 넘지 못한다. */
export const APPEND_LINES = 5_000;
export const APPEND_CHARS = 1_000_000;
/** AI 가 더한 줄의 모든 글자 수. 넘으면 오래된 줄부터 버린다. 화면이 받는 JSON 이 실행기의 한도(8MB) 안에 들게 한다. */
export const KEPT_CHARS = 2_000_000;
/** 사람이 파일을 열 때 화면이 함께 보내는 파일 끝의 줄. AI 가 큰 파일의 끝을 읽게 한다. */
export const TAIL_LINES = 50;
export const TAIL_CHARS = 500;
/** 선택의 줄 하나에 실어 오는 글자 수와 줄 수. 선택 내용은 64KB 를 넘지 못한다. */
export const PICK_RAW_CHARS = 500;
export const PICK_LINES = 2_000;
const HEAD_SHOWN = 40;
const LAST_SHOWN = 50;
const SHOWN_CHARS = 300;
const SELECTION_SHOWN = 200;
const FILE_ID = /^file-[1-9][0-9]*$/;
const REF = /^([fa])([1-9][0-9]*)$/;

export interface LogContent {
  format: LogFormat | null;
  /** 보이는 작업 파일(file-3). 없으면 null. */
  file: string | null;
  /** 그 파일의 줄 수. 화면이나 AI 가 센 것이고, 모르면 null. */
  lines: number | null;
  /** 사람이 파일을 열 때 화면이 읽은 파일 끝의 줄. 없으면 null. */
  tail: string[] | null;
  /** AI 가 다음에 더할 줄의 번호(a 번호). 지워도 되돌아가지 않는다. */
  seq: number;
}

export interface ChunkContent {
  /** 첫 줄의 번호(a 번호). */
  start: number;
  lines: string[];
}

class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

type S = StateSnapshot;
type Id = (k: number) => string;
type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: Id, ctx: CallContext) => Out;

// QuickJS 에는 Intl 이 없어 toLocaleString 이 자리 쉼표를 넣지 않는다
const num = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const many = (n: number, word: string) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const got = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 80) ?? String(v));
const cutText = (v: string, max: number) => (v.length > max ? `${v.slice(0, max)}... (${num(v.length)} characters)` : v);
const all = (s: S, type: string) => Object.values(s.records).filter((r) => r.type === type);
const byNumber = (a: RecordValue, b: RecordValue) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')) || (a.id < b.id ? -1 : 1);
const logRecord = (s: S): RecordValue | undefined => all(s, 'log').sort(byNumber)[0];
const chunksOf = (s: S): RecordValue[] => all(s, 'chunk').sort((a, b) => (a.content as ChunkContent).start - (b.content as ChunkContent).start);
const chunkC = (r: RecordValue) => r.content as ChunkContent;

function onlyKeys(input: Record<string, unknown>, keys: string[], op: string) {
  for (const k of Object.keys(input)) if (!keys.includes(k)) throw new Reject('INVALID_INPUT', `${op} does not take ${k}. It takes ${keys.join(', ')}`);
}

/** 글이 이 요청의 임시 이름과 같으면 코어가 바꿔 버리므로 받지 않는다. */
function notTempName(v: string, what: string, ctx: CallContext) {
  if (ctx.tempNames?.includes(v)) throw new Reject('INVALID_INPUT', `${what} is the same as ${v}, a $name of this request. The core would replace it with an id. Write it another way`);
}

/** 글 하나를 줄로 나눈다. 끝의 줄바꿈 하나는 빈 줄을 만들지 않는다. */
function splitLines(v: string): string[] {
  const parts = v.split(/\r\n|\r|\n/);
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** 더할 줄. 글 하나나 글의 목록이고, 줄바꿈이 든 글은 여러 줄이 된다. 긴 줄은 자른다. */
function linesInput(v: unknown, ctx: CallContext, field: string): { lines: string[]; cut: number } {
  const items = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(items) || items.length === 0 || !items.every((x) => typeof x === 'string')) {
    throw new Reject('INVALID_INPUT', `${field} is a list of lines (text), or one text with line breaks. Got: ${got(v)}`);
  }
  const lines: string[] = [];
  let chars = 0;
  let cut = 0;
  for (const item of items as string[]) {
    for (const line of splitLines(item)) {
      if (lines.length >= APPEND_LINES) throw new Reject('INVALID_INPUT', `${field} has more than ${num(APPEND_LINES)} lines. Send them in several requests`);
      const kept = line.length > LINE_CHARS ? line.slice(0, LINE_CHARS) : line;
      if (kept !== line) cut += 1;
      notTempName(kept, `Line ${lines.length + 1}`, ctx);
      chars += kept.length;
      if (chars > APPEND_CHARS) throw new Reject('INVALID_INPUT', `${field} has more than ${num(APPEND_CHARS)} characters. Send them in several requests`);
      lines.push(kept);
    }
  }
  return { lines, cut };
}

function fileInput(s: S, v: unknown): WorkFileFacts & { id: string } {
  if (typeof v !== 'string' || !FILE_ID.test(v)) throw new Reject('INVALID_INPUT', `file is the id of a work file such as file-3. Got: ${got(v)}`);
  const f = s.files?.[v];
  if (!f) {
    throw new Reject(
      'TARGET_NOT_FOUND',
      `${v} is not a file of this work. Copy the log file into this screen's folder (screen_folder.full_path in describe_document), add it with add_file, and give the file id it returns`,
    );
  }
  if (f.kind !== 'text') throw new Reject('INVALID_INPUT', `${v} (${JSON.stringify(f.fileName)}) is ${f.kind === 'image' ? 'a picture' : 'not a text file'}. The log shows text files such as .log and .txt`);
  return { ...f, id: v };
}

interface LogRef {
  id: string;
  content: LogContent;
  isNew: boolean;
}

const EMPTY_LOG: LogContent = { format: null, file: null, lines: null, tail: null, seq: 1 };

/** 로그 record. 없으면 이 요청에서 만든다(임시 이름 id(0)). */
function logOf(s: S, id: Id): LogRef {
  const r = logRecord(s);
  return r ? { id: r.id, content: r.content as LogContent, isNew: false } : { id: id(0), content: { ...EMPTY_LOG }, isNew: true };
}
const logChange = (l: LogRef, after: LogContent): Change => (l.isNew ? { id: l.id, type: 'log', prefix: 'lg', after } : { id: l.id, type: 'log', after });

/**
 * 줄을 끝에 더한다. 마지막 chunk 가 차지 않았으면 먼저 채우고, 나머지는 새 chunk(임시 이름 id(firstK) 부터)에 담는다. 더한 뒤 줄이나 글자가
 * 한도를 넘으면 오래된 줄부터 버린다. at 은 줄마다 그 줄을 담은 chunk 의 id 다.
 */
function appendLines(s: S, l: LogRef, lines: string[], id: Id, firstK: number) {
  const chunks = chunksOf(s).map((r) => ({ id: r.id, start: chunkC(r).start, lines: [...chunkC(r).lines], isNew: false, changed: false }));
  let seq = l.content.seq;
  let k = firstK;
  const at: string[] = [];
  for (const line of lines) {
    let last = chunks[chunks.length - 1];
    if (!last || last.lines.length >= CHUNK_LINES || last.start + last.lines.length !== seq) {
      last = { id: id(k), start: seq, lines: [], isNew: true, changed: true };
      k += 1;
      chunks.push(last);
    }
    last.lines.push(line);
    last.changed = true;
    at.push(last.id);
    seq += 1;
  }
  let total = chunks.reduce((n, c) => n + c.lines.length, 0);
  let chars = chunks.reduce((n, c) => n + c.lines.reduce((m, x) => m + x.length, 0), 0);
  let dropped = 0;
  const removed: string[] = [];
  while (chunks.length && (total > MAX_LINES || chars > KEPT_CHARS)) {
    const c = chunks[0];
    let n = 0;
    while (n < c.lines.length && (total > MAX_LINES || chars > KEPT_CHARS)) {
      total -= 1;
      chars -= c.lines[n].length;
      n += 1;
    }
    dropped += n;
    if (n === c.lines.length) {
      chunks.shift();
      if (!c.isNew) removed.push(c.id);
    } else {
      c.lines = c.lines.slice(n);
      c.start += n;
      c.changed = true;
    }
  }
  const changes: Change[] = [
    ...removed.map((x): Change => ({ id: x, type: 'chunk', after: null })),
    ...chunks.filter((c) => c.changed).map((c): Change => {
      const after: ChunkContent = { start: c.start, lines: c.lines };
      return c.isNew ? { id: c.id, type: 'chunk', prefix: 'lc', after } : { id: c.id, type: 'chunk', after };
    }),
  ];
  return { changes, seq, dropped, at };
}

/** format.set 의 입력을 저장할 형식으로. 거짓인 join 과 ignoreCase 는 빼고, 틀리면 고칠 것을 적어 거절한다. */
function formatInput(input: Record<string, unknown>): LogFormat {
  const f: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if ((k === 'join' || k === 'ignoreCase') && v === false) continue;
    if (k === 'name' && typeof v === 'string') f.name = v.trim();
    else f[k] = v;
  }
  const problem = logFormatProblem(f);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  return f as LogFormat;
}

/**
 * 되짚기가 많은 정규식을 저장하기 전에 걸러 낸다. 1000자의 시험 줄들에 형식을 걸어 본다. 오래 걸리면 실행기의 시간 한도(10초)가 이 계획을
 * 멈추고 코어가 조작을 거절한다(RESOURCE_LIMIT). 화면도 모든 줄을 읽는 데 시간 한도를 둔다.
 */
const PROBES = ['a', '1', ' ', 'a ', '- ', 'aA1 -:[]."/,=_'].map((u) => u.repeat(Math.ceil(LOG_MATCH_CHARS / u.length)).slice(0, LOG_MATCH_CHARS));
function probe(f: LogFormat) {
  const p = logCompile(f);
  if (!p) throw new Reject('INVALID_INPUT', 'The format cannot be used');
  for (const x of PROBES) p.line(x);
}

const sameFormat = (a: LogFormat | null, b: LogFormat | null) => JSON.stringify(a) === JSON.stringify(b);

/** 형식을 사람이 읽는 한 줄로. */
function formatText(f: LogFormat | null): string {
  if (!f) return 'not set';
  const parts: string[] = [];
  if (f.preset !== undefined) parts.push(`preset ${f.preset}`);
  else parts.push(`custom pattern${f.name !== undefined ? ` "${f.name}"` : ''}: ${f.pattern}${f.ignoreCase ? ' (case-insensitive)' : ''}`);
  if (f.levels) parts.push(`level words ${JSON.stringify(f.levels)}`);
  if (f.join) parts.push('lines that do not match join the line above');
  return parts.join(', ');
}

const OPERATIONS: Record<string, Handler> = {
  'log.load': (s, input, id, ctx) => {
    onlyKeys(input, ['file', 'lines', 'tail'], 'log.load');
    const f = fileInput(s, input.file);
    let lines: number | null = null;
    if (input.lines !== undefined && input.lines !== null) {
      if (typeof input.lines !== 'number' || !Number.isInteger(input.lines) || input.lines < 0 || input.lines > 1e10) {
        throw new Reject('INVALID_INPUT', `lines is the number of lines in the file (a whole number from 0). Got: ${got(input.lines)}`);
      }
      lines = input.lines;
    }
    let tail: string[] | null = null;
    if (input.tail !== undefined && input.tail !== null) {
      if (!Array.isArray(input.tail) || !input.tail.every((x) => typeof x === 'string')) throw new Reject('INVALID_INPUT', `tail is a list of the last lines of the file (text). Got: ${got(input.tail)}`);
      tail = (input.tail as string[]).slice(-TAIL_LINES).map((x) => (x.length > TAIL_CHARS ? x.slice(0, TAIL_CHARS) : x));
      for (const [i, x] of tail.entries()) notTempName(x, `Line ${i + 1} of tail`, ctx);
    }
    const l = logOf(s, id);
    const old = chunksOf(s);
    const addedLines = old.reduce((n, r) => n + chunkC(r).lines.length, 0);
    const changes: Change[] = [logChange(l, { ...l.content, file: f.id, lines, tail }), ...old.map((r): Change => ({ id: r.id, type: 'chunk', after: null }))];
    const parts = [`Loaded ${f.id} (${JSON.stringify(f.fileName)}${lines !== null ? `, ${many(lines, 'line')}` : ''}) into the log ${l.id}`];
    if (l.content.file && l.content.file !== f.id) parts.push(`It replaces ${l.content.file}, which stays in the work's files`);
    if (addedLines) parts.push(`Removed ${many(addedLines, 'line')} added before`);
    if (lines !== null && lines > MAX_LINES) parts.push(`The screen shows the last ${num(MAX_LINES)} lines`);
    parts.push(l.content.format ? `The format stays ${logFormatName(l.content.format)}. Read the log and check that it fits this file` : 'The format is not set. Read the first lines with read_concept, then send format.set');
    return { changes, summary: parts.join('. ') };
  },
  'line.append': (s, input, id, ctx) => {
    onlyKeys(input, ['lines'], 'line.append');
    const { lines, cut } = linesInput(input.lines, ctx, 'lines');
    const l = logOf(s, id);
    const out = appendLines(s, l, lines, id, 1);
    const first = l.content.seq;
    const parts = [`Added ${many(lines.length, 'line')} to the log ${l.id} (${lines.length === 1 ? `a${first}` : `a${first} to a${out.seq - 1}`})`];
    if (cut) parts.push(`${many(cut, 'line')} longer than ${num(LINE_CHARS)} characters ${cut === 1 ? 'was' : 'were'} cut`);
    if (out.dropped) parts.push(`Dropped the oldest ${many(out.dropped, 'added line')} to keep the last ${num(MAX_LINES)} lines and ${num(KEPT_CHARS)} characters`);
    return { changes: [logChange(l, { ...l.content, seq: out.seq }), ...out.changes], summary: parts.join('. ') };
  },
  'format.set': (s, input, id) => {
    const f = formatInput(input);
    probe(f);
    const l = logOf(s, id);
    if (sameFormat(l.content.format, f)) return { changes: [], summary: `The format is already ${formatText(f)}. Nothing changed` };
    // 이미 더한 줄의 뒤쪽으로 바로 견주어 본다. 파일의 글은 계획이 받지 못하므로 읽기에서 확인하게 한다
    const p = logCompile(f)!;
    const recent = chunksOf(s).flatMap((r) => chunkC(r).lines).slice(-200);
    const matched = recent.filter((x) => p.line(x) !== null).length;
    const parts = [`Set the format of the log ${l.id} to ${formatText(f)}. The screen reads all lines again`];
    if (recent.length) parts.push(`${num(matched)} of the last ${many(recent.length, 'added line')} match it`);
    parts.push('Read the log with read_concept and check a few parsed lines');
    return { changes: [logChange(l, { ...l.content, format: f })], summary: parts.join('. ') };
  },
  'format.clear': (s, input, id) => {
    onlyKeys(input, [], 'format.clear');
    const l = logOf(s, id);
    if (!l.content.format) return { changes: [], summary: 'The format is not set. Nothing changed' };
    return { changes: [logChange(l, { ...l.content, format: null })], summary: `Cleared the format of the log ${l.id} (it was ${logFormatName(l.content.format)}). The screen shows the lines as they are` };
  },
  'log.clear': (s, input, id) => {
    onlyKeys(input, [], 'log.clear');
    const l = logOf(s, id);
    const old = chunksOf(s);
    const addedLines = old.reduce((n, r) => n + chunkC(r).lines.length, 0);
    if (!l.content.file && old.length === 0) return { changes: [], summary: 'The log is already empty. Nothing changed' };
    const parts = [`Cleared the log ${l.id}`];
    if (l.content.file) parts.push(`It no longer shows ${l.content.file}, which stays in the work's files`);
    if (addedLines) parts.push(`Removed ${many(addedLines, 'added line')}`);
    if (l.content.format) parts.push(`The format stays ${logFormatName(l.content.format)}`);
    return {
      changes: [logChange(l, { ...l.content, file: null, lines: null, tail: null }), ...old.map((r): Change => ({ id: r.id, type: 'chunk', after: null }))],
      summary: parts.join('. '),
    };
  },
};

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const logs = all(candidate, 'log');
  if (logs.length > 1) err(logs[1].id, 'one_log', `A log screen has one log record. ${logs.map((r) => r.id).join(', ')} are several`);
  let added = 0;
  for (const r of all(candidate, 'chunk')) added += Array.isArray(chunkC(r).lines) ? chunkC(r).lines.length : 0;
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'log') {
      const c = r.content as LogContent;
      if (c.format !== null && logFormatProblem(c.format) !== null) err(id, 'bad_format', `The format is wrong: ${logFormatProblem(c.format)}`);
      if (c.file !== null && (typeof c.file !== 'string' || !FILE_ID.test(c.file))) err(id, 'bad_file', 'file must be a work file id or null');
      if (c.lines !== null && (!Number.isInteger(c.lines) || c.lines < 0)) err(id, 'bad_lines', 'lines must be a whole number from 0 or null');
      if (c.tail !== null && (!Array.isArray(c.tail) || c.tail.length > TAIL_LINES || !c.tail.every((x) => typeof x === 'string' && x.length <= TAIL_CHARS))) err(id, 'bad_tail', `tail must be up to ${TAIL_LINES} lines of up to ${TAIL_CHARS} characters`);
      if (!Number.isInteger(c.seq) || c.seq < 1) err(id, 'bad_seq', 'seq must be a whole number from 1');
    } else if (r.type === 'chunk') {
      const c = chunkC(r);
      if (!Number.isInteger(c.start) || c.start < 1) err(id, 'bad_chunk', 'start must be a whole number from 1');
      if (!Array.isArray(c.lines) || c.lines.length === 0 || c.lines.length > CHUNK_LINES || !c.lines.every((x) => typeof x === 'string' && x.length <= LINE_CHARS)) {
        err(id, 'bad_chunk', `A chunk holds 1 to ${CHUNK_LINES} lines of up to ${num(LINE_CHARS)} characters`);
      }
    }
  }
  if (added > MAX_LINES) err(all(candidate, 'chunk')[0].id, 'too_many_lines', `The log keeps up to ${num(MAX_LINES)} added lines`);
  return out;
}

// --- AI 가 읽는 글 ---

const FMT_NOT_SET =
  'Format: not set. The screen shows each line as it is, with time and level empty. Read the first lines below, choose a preset (iso, space-date, syslog, access, json) or write a pattern, and send format.set. Then read again and check a few parsed lines.';

/** 한 줄을 읽기 글의 한 줄로. 형식이 있으면 시각, 수준, 글로 나누어 적는다. */
function rowText(ref: string, raw: string, p: ReturnType<typeof logCompile>): string {
  if (!p) return `${ref} | ${cutText(raw, SHOWN_CHARS)}`;
  const m = p.line(raw);
  if (!m) return `${ref} | ${p.join ? '(joins the line above)' : '(does not match)'} | ${cutText(raw, SHOWN_CHARS)}`;
  return `${ref} | ${m.time || '-'} | ${m.level || '-'} | ${cutText(m.text, SHOWN_CHARS)}`;
}

/** 논리가 받은 파일의 앞부분을 줄로. 글이 앞 20,000자에서 잘렸으면 마지막 줄은 잘렸을 수 있으므로 뺀다. */
function headLines(f: WorkFileFacts | undefined): { lines: string[]; whole: boolean } | null {
  if (!f || typeof f.text !== 'string') return null;
  const lines = splitLines(f.text);
  // 글자 수로는 앞부분인지 알 수 없다. 바이트가 글자 수보다 훨씬 크면 잘린 것으로 본다(UTF-8 은 한 글자가 1~4 바이트)
  const whole = f.text.length < 20_000 || f.bytes <= f.text.length;
  if (!whole && lines.length > 1) lines.pop();
  return { lines, whole };
}

function fileText(l: LogContent, f: WorkFileFacts | undefined): string[] {
  if (!l.file) return [];
  if (!f) return [`File: ${l.file}, which is not a file of this work any more. The screen cannot show it.`];
  const size = f.bytes >= 1024 * 1024 ? `${(f.bytes / 1024 / 1024).toFixed(1)} MB` : f.bytes >= 1024 ? `${(f.bytes / 1024).toFixed(1)} KB` : `${f.bytes} bytes`;
  const count = l.lines === null ? 'The line count was not given' : `${many(l.lines, 'line')}${l.lines > MAX_LINES ? `; the screen shows the last ${num(MAX_LINES)}` : ''}`;
  const out = [`File: ${l.file} ${JSON.stringify(f.fileName)}, ${size}, ${f.mediaType}. ${count}.`];
  if (f.originalRemoved) out.push('The original of this file is not on this computer, so the screen cannot show it.');
  return out;
}

function conceptText(s: S, chunkScope: string[] | null): string {
  const r = logRecord(s);
  const chunks = chunksOf(s);
  if (!r && chunks.length === 0) {
    return [
      'The log is empty.',
      FMT_NOT_SET,
      "To load a log file the person names, copy it into this screen's folder (screen_folder.full_path in describe_document), add it with add_file, and send log.load with the file id. The person can also open a file on the screen. To write lines yourself, send line.append.",
    ].join('\n');
  }
  const l = (r?.content as LogContent | undefined) ?? EMPTY_LOG;
  const p = logCompile(l.format);
  const out: string[] = [`Log ${r?.id ?? '(no log record)'}.`, l.format ? `Format: ${formatText(l.format)}.` : FMT_NOT_SET];
  if (chunkScope) {
    for (const id of chunkScope) {
      const c = chunkC(s.records[id]);
      out.push(`Chunk ${id}: lines a${c.start} to a${c.start + c.lines.length - 1} that the AI added:`);
      for (const [i, x] of c.lines.entries()) out.push(rowText(`a${c.start + i}`, x, p));
    }
    return out.join('\n');
  }
  const f = l.file ? s.files?.[l.file] : undefined;
  out.push(...fileText(l, f));
  if (l.file && f) {
    const head = headLines(f);
    if (f.textOmitted) out.push('The core did not give the text of this file to the plugin (too much text at once). Read the file itself, or ask the person to select lines.');
    else if (!head) out.push('The core gave no text for this file.');
    else {
      const shown = head.lines.slice(0, HEAD_SHOWN);
      out.push(`The first ${many(shown.length, 'line')} of the file${head.whole ? '' : ' (plugins get only the first 20,000 characters of a file; for later lines read the file itself, or ask the person to select lines on the screen)'}:`);
      for (const [i, x] of shown.entries()) out.push(rowText(`f${i + 1}`, x, p));
    }
    if (l.tail?.length) {
      const first = l.lines !== null ? l.lines - l.tail.length + 1 : null;
      out.push(`The last ${many(l.tail.length, 'line')} of the file, as the screen read them when the person opened it${first === null ? ' (line numbers unknown)' : ''}:`);
      for (const [i, x] of l.tail.entries()) out.push(rowText(first === null ? '(end)' : `f${first + i}`, x, p));
    }
  } else if (!l.file) out.push('File: none.');
  const added = chunks.reduce((n, c) => n + chunkC(c).lines.length, 0);
  if (added === 0) out.push('Lines added by the AI: none.');
  else {
    const first = chunkC(chunks[0]).start;
    const last = chunkC(chunks[chunks.length - 1]).start + chunkC(chunks[chunks.length - 1]).lines.length - 1;
    const shown = chunks.flatMap((c) => chunkC(c).lines.map((x, i) => [`a${chunkC(c).start + i}`, x] as const)).slice(-LAST_SHOWN);
    const ids = chunks.length > 6 ? `${chunks.slice(0, 3).map((c) => c.id).join(', ')} ... ${chunks.slice(-2).map((c) => c.id).join(', ')}` : chunks.map((c) => c.id).join(', ');
    out.push(`Lines added by the AI: ${num(added)} (a${first} to a${last}) in ${many(chunks.length, 'chunk')} (${ids}). ${added > shown.length ? `The last ${shown.length}; read a chunk id as scope for all its lines` : 'All of them'}:`);
    for (const [ref, x] of shown) out.push(rowText(ref, x, p));
  }
  return out.join('\n');
}

function chunkScopeOf(s: S, scope: Scope | null): string[] | null {
  const ids = scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);
  if (ids === null) return null;
  const out: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (!r) throw new Reject('TARGET_NOT_FOUND', `${id} was not found. The scope is a chunk id (lc3) or the log id`);
    if (r.type === 'log') return null;
    if (r.type !== 'chunk') throw new Reject('INVALID_INPUT', `The scope is a chunk id or the log id. ${id} is a ${r.type}`);
    out.push(id);
  }
  return out.sort((a, b) => chunkC(s.records[a]).start - chunkC(s.records[b]).start);
}

function project(s: S, scope: Scope | null): ProjectResult {
  const ids = chunkScopeOf(s, scope);
  const r = logRecord(s);
  const l = (r?.content as LogContent | undefined) ?? EMPTY_LOG;
  const f = l.file ? s.files?.[l.file] : undefined;
  return {
    text: conceptText(s, ids),
    scopeLabel: ids ? `Read the lines of ${ids.join(', ')}` : 'Read everything',
    // 화면은 한 번에 받아 그린다. 파일의 줄은 화면이 파일에서 직접 읽는다. 좁혀 읽어도 JSON 은 전체다
    json: {
      log: r?.id ?? null,
      format: l.format,
      file: l.file ? { id: l.file, ...(f ? { fileName: f.fileName, bytes: f.bytes, mediaType: f.mediaType, kind: f.kind, large: f.large, originalRemoved: f.originalRemoved } : { missing: true }) } : null,
      lines: l.lines,
      chunks: chunksOf(s).map((c) => ({ id: c.id, start: chunkC(c).start, lines: chunkC(c).lines })),
    },
    ...(ids ? { records: ids } : {}),
  };
}

function resolveLabel(s: S, id: string): string {
  const r = s.records[id];
  if (!r) return id;
  if (r.type === 'log') {
    const c = r.content as LogContent;
    return `Log ${id}${c.file ? ` showing ${c.file}` : ''}, format ${logFormatName(c.format) || 'not set'}`;
  }
  if (r.type === 'chunk') return `Added lines ${id}: a${chunkC(r).start} to a${chunkC(r).start + chunkC(r).lines.length - 1}`;
  return id;
}

// --- 화면이 보낸 선택. 사람이 고른 줄을 AI 가 읽을 글로 옮긴다 ---

/**
 * 화면이 만드는 선택 내용. file 은 그때 보이던 파일, lines 는 고른 줄의 이름(f12 는 파일의 12번째 줄, a3 은 AI 가 더한 3번째 줄)과 그 줄의 글
 * (앞 500자), rec 은 그 줄을 담은 record(파일의 줄은 log, 더한 줄은 chunk)다. more 는 크기 때문에 싣지 못한 줄의 수다.
 */
export interface LogSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  file: string | null;
  lines: Array<{ ref: string; raw: string; rec?: string }>;
  more?: number;
}

export function selectionProblem(v: unknown): string | null {
  const x = v as LogSelection;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (x.file !== null && typeof x.file !== 'string') return 'file of the selection must be a work file id or null';
  if (!Array.isArray(x.lines) || x.lines.length > PICK_LINES) return `lines of the selection must be a list of up to ${num(PICK_LINES)} lines`;
  for (const line of x.lines) {
    if (typeof line !== 'object' || line === null || typeof line.ref !== 'string' || !REF.test(line.ref) || typeof line.raw !== 'string') return 'Each line of the selection has ref (f12 or a3) and raw (text)';
    if (line.rec !== undefined && typeof line.rec !== 'string') return 'rec of a selected line must be a record id';
  }
  if (x.more !== undefined && (!Number.isInteger(x.more) || x.more < 0)) return 'more of the selection must be a whole number';
  return null;
}

/** 지금 상태에서 AI 가 더한 줄 a 번호의 글과 그 chunk. 없으면 null. */
function addedLine(s: S, n: number): { text: string; chunk: string } | null {
  for (const c of all(s, 'chunk')) {
    const x = chunkC(c);
    if (n >= x.start && n < x.start + x.lines.length) return { text: x.lines[n - x.start], chunk: c.id };
  }
  return null;
}

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as LogSelection;
  const r = logRecord(s);
  const l = (r?.content as LogContent | undefined) ?? EMPTY_LOG;
  const p = logCompile(l.format);
  const targets = new Set<string>();
  const gone = new Set<string>();
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  const lines = [`Revision when selected: ${sel.rev}.${now}`];
  if (sel.lines.length === 0) lines.push('No line is selected. The words are about the whole log.');
  else lines.push(`Selected lines (${num(sel.lines.length + (sel.more ?? 0))}), read with the current format (${l.format ? logFormatName(l.format) : 'not set'}). f12 is line 12 of the file, a3 is the third line the AI added:`);
  const fileNow = l.file !== null && l.file === sel.file;
  for (const line of sel.lines.slice(0, SELECTION_SHOWN)) {
    const [, kind, n] = REF.exec(line.ref)!;
    if (kind === 'f') {
      if (!fileNow) {
        if (line.rec) gone.add(line.rec);
        lines.push(`- ${line.ref} (gone: the log ${l.file ? `now shows ${l.file}, not ${sel.file}` : 'no longer shows a file'}). It was: ${cutText(line.raw, SHOWN_CHARS)}`);
        continue;
      }
      if (r) targets.add(r.id);
      lines.push(`- ${rowText(line.ref, line.raw, p)}`);
    } else {
      const now = addedLine(s, Number(n));
      if (!now) {
        if (line.rec) gone.add(line.rec);
        lines.push(`- ${line.ref} (gone: the added lines were cleared or dropped to keep the last ${num(MAX_LINES)}). It was: ${cutText(line.raw, SHOWN_CHARS)}`);
        continue;
      }
      targets.add(now.chunk);
      lines.push(`- ${rowText(line.ref, now.text, p)}`);
    }
  }
  if (sel.lines.length > SELECTION_SHOWN) lines.push(`- and ${num(sel.lines.length - SELECTION_SHOWN)} more lines`);
  if (sel.more) lines.push(`${many(sel.more, 'more line')} ${sel.more === 1 ? 'was' : 'were'} selected but not sent, because the selection is too large. Ask the person which lines matter, or read the file itself.`);
  if (sel.lines.some((x) => x.raw.length >= PICK_RAW_CHARS && x.ref.startsWith('f'))) lines.push(`Long lines of the file carry only their first ${PICK_RAW_CHARS} characters.`);
  if (sel.lines.length + (sel.more ?? 0) > 1) lines.push('More than one line is selected. If it is not clear which one the person means, ask the person.');
  for (const id of targets) gone.delete(id);
  return { text: lines.join('\n'), targets: [...targets], gone: [...gone] };
}

// --- 넘기기(plugin-guide 3.12절). 내보내기는 표, 들이기는 목록이다 ---

const EXPORT_FIELDS: Record<string, string> = {
  line: 'Line id: f12 is line 12 of the file, a3 is the third line the AI added',
  time: 'Time as written in the line, empty if the format finds none',
  level: 'error, warn, info, debug, or empty',
  text: 'The rest of the line. The whole line if the format is not set',
};
const COLUMNS = [
  { key: 'line', name: 'Line', type: 'text' },
  { key: 'time', name: 'Time', type: 'text' },
  { key: 'level', name: 'Level', type: 'text' },
  { key: 'text', name: 'Text', type: 'text' },
];

function exportRows(s: S, picks: Array<[string, string]>, p: ReturnType<typeof logCompile>): unknown[][] {
  return picks.map(([ref, raw]) => {
    const m: LogLine | null = p ? p.line(raw) : null;
    return m ? [ref, m.time, m.level, m.text] : [ref, '', '', raw];
  });
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  const r = logRecord(s);
  const chunks = chunksOf(s);
  if (!r && chunks.length === 0) throw new Reject('INVALID_STATE', 'The log is empty. There is nothing to export');
  const l = (r?.content as LogContent | undefined) ?? EMPTY_LOG;
  const p = logCompile(l.format);
  const scope = req?.scope ?? null;
  const addedOf = (list: RecordValue[]) => list.flatMap((c) => chunkC(c).lines.map((x, i) => [`a${chunkC(c).start + i}`, x] as [string, string]));
  const notIncluded: ExchangeNote[] = [];
  let picks: Array<[string, string]>;
  const sel = scope?.selection;
  const payload = sel && selectionProblem(sel.payload) === null ? (sel.payload as LogSelection) : null;
  if (payload) {
    const fileNow = l.file !== null && l.file === payload.file;
    picks = [];
    let lost = 0;
    for (const line of payload.lines) {
      const [, kind, n] = REF.exec(line.ref)!;
      if (kind === 'f') {
        if (fileNow) picks.push([line.ref, line.raw]);
        else lost += 1;
      } else {
        const now = addedLine(s, Number(n));
        if (now) picks.push([line.ref, now.text]);
        else lost += 1;
      }
    }
    if (picks.length === 0) throw new Reject('TARGET_NOT_FOUND', 'The selected lines are gone since (the log was cleared or shows another file). Export the whole log, or select lines again');
    if (lost) notIncluded.push({ what: 'selected lines that are gone', count: lost });
    if (payload.more) notIncluded.push({ what: 'selected lines the screen did not send', count: payload.more, note: 'The selection was too large' });
    if (payload.lines.some((x) => x.raw.length >= PICK_RAW_CHARS && x.ref.startsWith('f'))) notIncluded.push({ what: 'the rest of long file lines', note: `Selected lines of the file carry only their first ${PICK_RAW_CHARS} characters` });
  } else {
    const ids = sel ? sel.records ?? [] : scope?.records ?? null;
    const picked = ids ? ids.map((id) => s.records[id]).filter((x): x is RecordValue => x !== undefined) : null;
    const whole = picked === null || picked.some((x) => x.type === 'log');
    picks = [];
    if (whole) {
      const f = l.file ? s.files?.[l.file] : undefined;
      const head = headLines(f);
      if (head) picks.push(...head.lines.map((x, i) => [`f${i + 1}`, x] as [string, string]));
      if (l.file && (!head || !head.whole)) {
        notIncluded.push({
          what: 'file lines the plugin cannot read',
          ...(l.lines !== null && head ? { count: Math.max(0, l.lines - head.lines.length) } : {}),
          note: `Plugins get only the first 20,000 characters of a file. The whole file is work file ${l.file}`,
        });
      }
      picks.push(...addedOf(chunks));
    } else {
      const bad = picked.find((x) => x.type !== 'chunk');
      if (bad) throw new Reject('INVALID_INPUT', `${bad.id} is a ${bad.type}. Give the log id or chunk ids in records`);
      if (picked.length === 0) throw new Reject('TARGET_NOT_FOUND', `The records are gone since: ${ids!.join(', ')}. Export the whole log`);
      picks.push(...addedOf(picked.sort((a, b) => chunkC(a).start - chunkC(b).start)));
    }
  }
  return { shape: 'table', fields: EXPORT_FIELDS, columns: COLUMNS, rows: exportRows(s, picks, p), notIncluded };
}

function importData(s: S, input: { data: ExchangeData; instructions?: unknown }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'list') throw new Reject('INVALID_INPUT', `The log takes list data, not ${d.shape}`);
  const items = d.items as Array<{ id: string; text?: string }>;
  const imported = ctx?.imported ?? {};
  const id: Id = (k) => `$~${ctx?.stepIndex ?? 0}.${k}`;
  const fresh = items.filter((x) => !(imported[x.id] && s.records[imported[x.id]]?.type === 'chunk'));
  const skipped = items.length - fresh.length;
  const lines: string[] = [];
  const firstLine: Array<[string, number]> = [];
  let cut = 0;
  for (const x of fresh) {
    firstLine.push([x.id, lines.length]);
    for (const line of splitLines(String(x.text ?? ''))) {
      if (lines.length >= APPEND_LINES) throw new Reject('INVALID_INPUT', `The data has more than ${num(APPEND_LINES)} lines. Import a part with select, then the rest`);
      if (line.length > LINE_CHARS) cut += 1;
      lines.push(line.length > LINE_CHARS ? line.slice(0, LINE_CHARS) : line);
    }
  }
  if (lines.reduce((n, x) => n + x.length, 0) > APPEND_CHARS) throw new Reject('INVALID_INPUT', `The data has more than ${num(APPEND_CHARS)} characters. Import a part with select, then the rest`);
  const dropped: ExchangeNote[] = [];
  if (skipped) dropped.push({ what: 'items imported before', count: skipped, note: 'Skipped; they are already in the log' });
  if (cut) dropped.push({ what: 'the rest of long lines', count: cut, note: `Lines are cut at ${num(LINE_CHARS)} characters` });
  if (lines.length === 0) return { changes: [], summary: `Imported nothing: all ${many(items.length, 'item')} were imported before.`, dropped, ids: {} };
  const l = logOf(s, id);
  const out = appendLines(s, l, lines, id, 1);
  const ids: Record<string, string> = {};
  for (const [item, at] of firstLine) if (out.at[at]) ids[item] = out.at[at];
  const parts = [`Imported ${many(fresh.length, 'item')} as ${many(lines.length, 'line')} at the end of the log (a${l.content.seq} to a${out.seq - 1})`];
  if (out.dropped) parts.push(`dropped the oldest ${many(out.dropped, 'added line')} to keep the last ${num(MAX_LINES)}`);
  return { changes: [logChange(l, { ...l.content, seq: out.seq }), ...out.changes], summary: `${parts.join(', ')}.`, dropped, ids };
}

const DATA: DataDeclaration = {
  exports: {
    shape: 'table',
    summary: 'The lines of the log with time, level and text: the lines of the file that plugins can read (its first 20,000 characters) and the lines the AI added, or the picked lines',
    fields: EXPORT_FIELDS,
  },
  imports: [
    {
      shape: 'list',
      summary: 'Each item is added at the end of the log as a line (text with line breaks becomes several lines). Items imported before from the same screen are skipped',
      fields: { text: { type: 'text', required: true, about: 'The line, as it should appear in the log' } },
      place: { append: { about: 'At the end of the log' } },
      example: { place: { mode: 'append' }, map: { name: 'text' } },
    },
  ],
};

const AI_GUIDE = [
  'This screen shows one log: a log file the person opened on the screen or that you loaded, and lines you add at the end. The person searches it, shows only errors or warnings, and selects lines to send you with their words.',
  "To show a log file the person names, copy the file into this screen's folder (screen_folder.full_path of this screen in describe_document; create the folder if needed, never a temp folder), add it with add_file, and send log.load with the file id it returns. Give lines (the number of lines in the file) when you can count them. Loading a file replaces the file shown and removes the lines you added before.",
  'The screen does not guess the format. After a file loads, the lines show as they are, with time and level empty. When the person opened the file on the screen, its log.load is listed under the changes by other participants until you send a request; take it in with apply_operation with empty steps first. Read the first lines with read_concept, pick a preset (iso, space-date, syslog, access, json) or write a pattern, and send format.set. Then read again and check that a few parsed lines have the right time, level and text. The format is saved with the work and used for later lines too; change it with format.set at any time. Use join: true when a log has stack traces or other lines that continue the line above.',
  'A pattern is a regular expression with the named groups time, level and text (text is required), matched from the start of each line. levels maps the words in the level group to error, warn, info or debug, such as { "E": "error", "W": "warn" }. For safety a pattern cannot repeat a group (only ? may follow a group), cannot use back references, uses .* or .+ at most twice, and sees only the first 1,000 characters of a line (the rest stays in text).',
  'You read only the first 20,000 characters of a file: the core gives no more of a file to plugins. When the person opened the file, the screen also sends its last 50 lines. For other parts of a large file, read the file itself from the disk if you can, or ask the person to select lines on the screen.',
  `line.append adds lines at the end. It never changes or removes lines already there. Up to ${num(APPEND_LINES)} lines in one request; the log keeps the last ${num(MAX_LINES)} lines you added. The screen shows at most ${num(MAX_LINES)} lines in all (the end of the file, then your lines) and tells the person when it cut lines.`,
  'Lines are named by where they come from: f12 is line 12 of the file and a3 is the third line you added. When the person selects lines and sends them with words, read them with read_selection.',
  'Send log.clear only when the person asks; the person also has Clear all in the menu of the screen. Clearing keeps the file in the work\'s files and keeps the format.',
  'For a narrowed read, use a chunk id (lc3) as scope to read all the lines in it.',
  'Moving data to and from other screens: export_data gives a table with the columns line, time, level and text. import_data takes a list whose items have text, and adds each item at the end as a line; map another field to text (such as name to text).',
].join(' ');

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Log',
  aiGuide: AI_GUIDE,
  data: DATA,
  markGuide: 'Log lines are plain text, kept as they are. Marks are not read.',
  operations: [
    {
      op: 'log.load',
      input: {
        file: 'Work file id of the log file (from add_file, or a text file the person added)',
        lines: 'Number of lines in the file, if you counted them. Leave it out if you do not know',
        tail: `The last lines of the file, up to ${TAIL_LINES}. The screen sends these when the person opens a file; you normally leave it out`,
      },
      summary: 'Shows a log file on the screen. It replaces the file shown and removes the lines added before. The format stays',
      example: [{ op: 'log.load', input: { file: 'file-3', lines: 48213 } }],
    },
    {
      op: 'line.append',
      input: { lines: `List of lines, or one text with line breaks. Up to ${num(APPEND_LINES)} lines; a line longer than ${num(LINE_CHARS)} characters is cut` },
      summary: 'Adds lines at the end of the log. Lines already there never change',
      example: [{ op: 'line.append', input: { lines: ['2026-12-09 10:00:00,120 [INFO] Server started on port 8080', '2026-12-09 10:00:03,512 [ERROR] Could not connect to the database'] } }],
    },
    {
      op: 'format.set',
      input: {
        preset: `One of ${LOG_PRESET_NAMES.join(', ')}. Give preset or pattern`,
        pattern: 'A regular expression with the named groups time, level and text (text is required), matched from the start of each line',
        levels: 'Optional. Words of the level to error, warn, info or debug, such as { "E": "error", "W": "warn" }',
        join: 'Optional. true to join lines that do not match to the line above (stack traces)',
        ignoreCase: 'Optional, with pattern. true to match letters in any case',
        name: 'Optional, with pattern. A short name shown on the screen',
      },
      summary: 'Sets how the lines are read. The screen reads all lines again',
      example: [
        { op: 'format.set', input: { preset: 'space-date', join: true } },
        { op: 'format.set', input: { pattern: '^(?<time>\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}\\.\\d{3})\\s+\\d+\\s+\\d+ (?<level>[VDIWEF]) (?<text>.*)$', levels: { E: 'error', F: 'error', W: 'warn', I: 'info', D: 'debug', V: 'debug' }, name: 'Android logcat' } },
      ],
    },
    { op: 'format.clear', input: {}, summary: 'Clears the format. The screen shows the lines as they are' },
    { op: 'log.clear', input: {}, summary: 'Clears the log: the file shown and the lines added. The file stays in the work and the format stays. Only when the person asks' },
  ],
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

export interface LogLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
}

function refsOf(): ContentRef[] {
  return [];
}

const logic: LogLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. See the list of operations with describe_document` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 빈칸으로 잇는다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const out = handler(state, op.input ?? {}, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope) => run(() => project(state, scope)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'The log does not make an output rewritten by the AI' }),
  interpretSelection(state, sel) {
    const text = sel.text.trim();
    if (text === '') return { candidates: [] };
    const candidates = chunksOf(state)
      .filter((c) => chunkC(c).lines.some((x) => x.includes(text)))
      .slice(0, 10)
      .map((c) => ({ id: c.id, label: resolveLabel(state, c.id), why: 'An added line has the selected text' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    return r ? { found: true, label: resolveLabel(state, r.id) } : { found: false };
  },
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
  describeSelection,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
