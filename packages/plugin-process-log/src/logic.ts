// 작업 과정 기록의 논리(docs/ko/plugins/aiakiv-process-log.md 3절). QuickJS 안에서 돌아가는 순수 함수들이다.
// record 는 과정 메모(log) 하나뿐이다. AI 가 메모 여럿으로 기록 글을 써서 생성 결과물을 만들고, 코어의 외부 연결이 그 결과물을
// AiAkiv 로 보낸다. 이 플러그인은 네트워크와 AiAkiv 를 모른다. 어느 메모를 보냈는지는 AI 가 보낸 뒤 log.markSent 로 적은 표시만 안다
// (0.1.9, rawdev 2026-12-01 "코어는 가능하면 플러그인의 흐름과 연관이 없어야 해", 설계 3.4절).
import type {
  CallContext,
  DataDeclaration,
  Description,
  ExchangeData,
  ExportRequest,
  GenerationPrep,
  ImportContext,
  ImportOk,
  PlanResult,
  PluginLogic,
  ProjectResult,
  StateSnapshot,
  Violation,
} from '@aic/plugin-sdk';
import { applyTextEdits, readTextEdits, textEditFailText, TEXT_EDITS_MAX, type TextEditChange } from '@aic/plugin-sdk';
import type { Change, PendingChange, RecordValue, Scope } from '@aic/protocol';

const PACKAGE_ID = 'aic.process-log';
const VERSION = '0.3.0';
const TYPE = 'log';
const PREFIX = 'lg';

/** 과정 메모의 내용(3.2절). 시각은 두지 않는다. 논리는 시각을 읽지 못하고, 언제 적었는지는 코어의 history 에 있다. */
export interface LogContent {
  title: string;
  decided: string;
  why?: string;
  code?: string;
  order: number;
  /** AI 가 보낸 뒤 적은 표시(log.markSent). 보낸 적 없으면 없다. 생성 재료(fullText)에는 넣지 않아 표시만 바뀐 메모는 바뀐 것이 아니다 */
  sent?: SentMark;
}

/** 어디로 보냈는지. changed 는 보낸 뒤 칸이 바뀌었다는 뜻이고 논리가 log.update 에서 켠다. at 은 AI 가 보낸 결과에서 옮긴 글이다 */
export interface SentMark {
  to: string;
  representation: string;
  at?: string;
  changed?: true;
}
/** 표시 칸의 글자 한도. */
export const SENT_LIMITS = { to: 50, representation: 100, at: 40 } as const;

/** 칸마다 글자(코드 포인트) 한도(3.2절 표). */
export const LIMITS = { title: 200, decided: 4000, why: 4000, code: 20000 } as const;
type Field = keyof typeof LIMITS;
const FIELDS: Field[] = ['title', 'decided', 'why', 'code'];
const REQUIRED: ReadonlySet<Field> = new Set(['title', 'decided']);
const FIELD_NAME: Record<Field, string> = { title: 'title', decided: 'decision', why: 'reason', code: 'code' };
/** 한도를 넘었을 때 고치는 방법. */
const SHORTEN: Record<Field, string> = {
  title: 'Shorten the title to a one-line name and put the details in decided',
  decided: 'If there is more than one decision, split it into several memos, and put code in the code field',
  why: 'Keep only the core of the reason',
  code: 'Keep only the changed part or the key part instead of all the code',
};

/**
 * 순서 값의 간격. 순서는 정수다(3.2절). 옮길 때 이웃 사이의 가운데 정수를 써서 대개 옮긴 메모 하나만 바뀌게 한다. 그래야 AI 와
 * 사람이 동시에 다른 메모를 고쳐도 부딪히지 않는다. 사이에 자리가 없으면 그때만 모두 다시 매긴다.
 */
const STEP = 1024;

class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

type S = StateSnapshot;
const chars = (s: string) => [...s].length;
const idNumber = (id: string) => Number(id.replace(/\D/g, '') || '0');
const orderOf = (r: RecordValue) => (r.content as LogContent).order;
const byOrder = (a: RecordValue, b: RecordValue) => orderOf(a) - orderOf(b) || idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/**
 * 들이기 동안의 목록 차례. 들이기의 stepper 가 만든 상태에만 있고 변경을 얹을 때마다 함께 고친다. log.add 가 메모마다 모든 record 를 다시
 * 정렬하면 1000 메모가 있는 기록에 1000 항목을 들일 때 실행기의 시간 한도(2초)를 넘었다.
 */
const LISTS = new WeakMap<S, RecordValue[]>();
/** 목록의 차례. 순서 값이 같으면(두 참여자가 동시에 더한 때) id 번호 차례다. */
const logsOf = (s: S) => LISTS.get(s)?.slice() ?? Object.values(s.records).filter((r) => r.type === TYPE).sort(byOrder);
/** 차례대로인 list 에서 r 이 들 자리(byOrder 로 r 보다 앞인 것의 수). r 이 list 에 있으면 그 자리다. */
function listAt(list: RecordValue[], r: RecordValue): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (byOrder(list[mid], r) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const log = (s: S, id: string) => s.records[id].content as LogContent;

/** 순서 값을 뺀 메모의 칸. 선택 칸의 null 과 undefined 는 "없음" 이다. */
type LogFields = { title: string; decided: string; why?: string | null; code?: string | null; sent?: SentMark };

/** 칸을 늘 같은 차례로 적는다. 빈 선택 칸은 두지 않는다. */
function contentOf(v: LogFields & { order: number }): LogContent {
  return { title: v.title, decided: v.decided, ...(v.why ? { why: v.why } : {}), ...(v.code ? { code: v.code } : {}), order: v.order, ...(v.sent ? { sent: v.sent } : {}) };
}

function inputObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Reject('INVALID_INPUT', 'input must be an object of field names and values');
  return raw as Record<string, unknown>;
}

/** 칸 이름을 잘못 적으면 그 값이 조용히 빠지므로 모르는 칸은 받지 않는다. */
function onlyFields(input: Record<string, unknown>, op: string, allowed: string[]) {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `${op} has unknown fields: ${extra.join(', ')}. The fields you can use are ${allowed.join(', ')}`);
}

/**
 * 글 칸 하나를 확인해 저장할 모양으로 돌려준다. 없으면 undefined, 선택 칸을 비우면(null 이나 빈 글) null 이다.
 * 줄바꿈은 LF 로 맞춘다. 제목은 한 줄이고, 코드는 첫 줄의 들여쓰기를 지키려고 앞의 빈 줄과 끝의 빈칸만 지운다.
 * 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾸므로 그런 글은 받지 않는다(plugin-guide 3.4절).
 */
function textInput(input: Record<string, unknown>, field: Field, ctx: CallContext): string | null | undefined {
  const v = input[field];
  const required = REQUIRED.has(field);
  if (v === undefined) return undefined;
  if (v === null) {
    if (required) throw new Reject('INVALID_INPUT', `${field} cannot be cleared. Give text`);
    return null;
  }
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${field} must be text. It was ${Array.isArray(v) ? 'a list' : `a ${typeof v}`}`);
  const lf = v.replace(/\r\n?/g, '\n');
  const t = field === 'code' ? lf.replace(/^(?:[ \t]*\n)+/, '').trimEnd() : lf.trim();
  if (t === '') {
    if (required) throw new Reject('INVALID_INPUT', `${field} is empty. Give text`);
    return null;
  }
  if (field === 'title' && t.includes('\n')) throw new Reject('INVALID_INPUT', 'Write title on one line. Remove the line breaks and put the details in decided');
  const n = chars(t);
  if (n > LIMITS[field]) throw new Reject('INVALID_INPUT', `${field} is ${n} characters, over the limit of ${LIMITS[field]}. ${SHORTEN[field]}`);
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" in ${field} is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

function need(s: S, id: unknown): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', 'log needs a memo id. Give an id such as (lg1) from read_concept');
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Memo ${id} was not found. Read the memo ids again with read_concept`);
  if (r.type !== TYPE) throw new Reject('INVALID_INPUT', `${id} is not a process memo`);
  return r;
}

/** list(옮기는 메모는 뺀 차례)의 index 자리(0 이면 맨 앞, list.length 면 맨 뒤)에 들 순서 값. 자리가 없으면 null 이다. */
function orderAt(list: RecordValue[], index: number): number | null {
  const left = index > 0 ? orderOf(list[index - 1]) : null;
  const right = index < list.length ? orderOf(list[index]) : null;
  const safe = (x: number) => (Number.isSafeInteger(x) ? x : null);
  if (left === null && right === null) return STEP;
  if (right === null) return safe(left! + STEP);
  if (left === null) return safe(right - STEP);
  // 차이가 2 이상이면 가운데 정수가 두 값 사이에 든다(음수여도 그렇다)
  return right - left >= 2 ? Math.floor((left + right) / 2) : null;
}

/**
 * 메모 하나를 list 의 index 자리에 둔다. 대개 그 메모의 변경 하나이고, 자리가 없으면 다른 메모의 순서 값도 다시 매긴다.
 * 다시 매긴 메모는 서로의 차례가 그대로이므로 옮긴 것으로 적지 않는다.
 */
function placed(list: RecordValue[], index: number, self: Change, content: LogFields): Change[] {
  const at = orderAt(list, index);
  if (at !== null) return [{ ...self, after: contentOf({ ...content, order: at }) }];
  const out: Change[] = [];
  [...list.slice(0, index), null, ...list.slice(index)].forEach((r, i) => {
    const order = STEP * (i + 1);
    if (r === null) out.push({ ...self, after: contentOf({ ...content, order }) });
    else if (orderOf(r) !== order) out.push({ id: r.id, type: TYPE, after: { ...(r.content as LogContent), order } });
  });
  return out;
}

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

/** log.edit 의 요약에 넣는 바뀐 곳의 수(코어의 메모 고치기와 같다). 나머지는 수만 적는다. 칸 전체는 넣지 않는다. */
const EDIT_SNIPPETS_SHOWN = 10;
/** "2 edits: "...바뀐 곳..."; "...바뀐 곳..." (3 places)". 바뀐 곳과 그 둘레만 적는다(코어의 메모 고치기와 같은 모양). */
function editSummary(changes: TextEditChange[]): string {
  const shown = changes.slice(0, EDIT_SNIPPETS_SHOWN).map((c) => `"${c.snippet}"${c.count > 1 ? ` (${c.count} places)` : ''}`);
  const more = changes.length > shown.length ? `; ${changes.length - shown.length} more not shown` : '';
  return `${changes.length} ${changes.length === 1 ? 'edit' : 'edits'}: ${shown.join('; ')}${more}`;
}

const OPERATIONS: Record<string, Handler> = {
  'log.add': (s, input, id, ctx) => {
    onlyFields(input, 'log.add', FIELDS);
    const title = textInput(input, 'title', ctx);
    const decided = textInput(input, 'decided', ctx);
    if (!title) throw new Reject('INVALID_INPUT', 'log.add needs title. Give a one-line name for the memo');
    if (!decided) throw new Reject('INVALID_INPUT', 'log.add needs decided. Give what was decided or what was done');
    const content = { title, decided, why: textInput(input, 'why', ctx), code: textInput(input, 'code', ctx) };
    const list = logsOf(s);
    // 요약의 임시 이름은 코어가 진짜 id 로 바꾼다. read_changes 만 읽어도 새 메모를 가리킬 수 있게 넣는다
    return { changes: placed(list, list.length, { id: id(0), type: TYPE, prefix: PREFIX, after: null }, content), summary: `Added memo (${id(0)}): ${title}` };
  },
  'log.update': (s, input, _id, ctx) => {
    onlyFields(input, 'log.update', ['log', ...FIELDS]);
    const r = need(s, input.log);
    const c = r.content as LogContent;
    const given = FIELDS.filter((f) => input[f] !== undefined);
    if (!given.length) throw new Reject('INVALID_INPUT', 'log.update has no field to change. Give only the fields to change from title, decided, why and code. To clear why or code, give null or empty text');
    const next: Record<Field, string | null | undefined> = { title: c.title, decided: c.decided, why: c.why, code: c.code };
    for (const f of given) next[f] = textInput(input, f, ctx);
    const changed = FIELDS.filter((f) => (c[f] ?? '') !== (next[f] ?? ''));
    // 보낸 메모의 칸이 바뀌면 "보낸 뒤 고침" 이다. AI 가 다시 보내고 log.markSent 를 부르면 꺼진다
    const sent = c.sent && changed.length ? { ...c.sent, changed: true as const } : c.sent;
    const after = contentOf({ title: next.title!, decided: next.decided!, why: next.why, code: next.code, order: c.order, sent });
    return {
      changes: [{ id: r.id, type: TYPE, after }],
      summary: changed.length ? `Edited memo ${r.id} (${changed.map((f) => FIELD_NAME[f]).join(', ')}): ${after.title}` : `Memo ${r.id} (${c.title}): nothing changed`,
    };
  },
  /**
   * 칸 하나의 일부를 찾아 바꾼다(rawdev 2026-12-09). 긴 코드나 정한 것의 몇 곳을 고치려고 칸 전체를 다시 보내지 않게 한다. 찾기는 범위를 준
   * read_concept 가 보이는 칸 글(LF 로 맞춘 저장한 글)에서 하고, 결과는 log.update 에 넘겨 같은 검사와 한도, 보낸 표시를 거친다.
   */
  'log.edit': (s, input, id, ctx) => {
    onlyFields(input, 'log.edit', ['log', 'field', 'edits']);
    const r = need(s, input.log);
    const f = input.field;
    if (typeof f !== 'string' || !(FIELDS as string[]).includes(f)) throw new Reject('INVALID_INPUT', `log.edit needs field, one of ${FIELDS.join(', ')}`);
    const field = f as Field;
    const read = readTextEdits(input.edits);
    if (!read.ok) throw new Reject('INVALID_INPUT', read.message);
    const c = r.content as LogContent;
    const was = c[field];
    if (!was) throw new Reject('INVALID_INPUT', `Memo ${r.id} has no ${field} to edit. Write it with log.update`);
    // 저장한 글에는 \r 이 없다(textInput 이 LF 로 맞춘다). 받은 글의 CRLF 도 LF 로 읽어 줄을 걸친 find 가 맞게 한다
    const lf = (t: string) => t.replace(/\r\n?/g, '\n');
    const res = applyTextEdits(was, read.edits.map((e) => ({ ...e, find: lf(e.find), replace: lf(e.replace) })));
    if (!res.ok) throw new Reject('INVALID_INPUT', textEditFailText(res, `Read memo ${r.id} again with its id in the scope of read_concept`));
    let out: Out;
    try {
      out = OPERATIONS['log.update'](s, { log: r.id, [field]: res.text }, id, ctx);
    } catch (e) {
      if (e instanceof Reject) throw new Reject(e.code, `After the edits: ${e.message}. Nothing was changed`);
      throw e;
    }
    const after = out.changes[0].after as LogContent | null;
    if ((after?.[field] ?? '') === was) return out;
    return { ...out, summary: `Edited memo ${r.id} (${FIELD_NAME[field]}): ${editSummary(res.changes)}` };
  },
  'log.move': (s, input) => {
    onlyFields(input, 'log.move', ['log', 'after']);
    const r = need(s, input.log);
    const all = logsOf(s);
    const list = all.filter((x) => x.id !== r.id);
    const a = input.after;
    let index: number;
    if (a === undefined) index = list.length;
    else if (a === null) index = 0;
    else {
      if (typeof a !== 'string' || a === '') throw new Reject('INVALID_INPUT', 'after is the id of the memo that comes before. Give null for the top, or leave it out for the end');
      if (a === r.id) throw new Reject('INVALID_INPUT', `after cannot be memo ${r.id}, the memo being moved. Give the id of another memo that comes before`);
      need(s, a);
      index = list.findIndex((x) => x.id === a) + 1;
    }
    const c = r.content as LogContent;
    const at = index === 0 ? 'at the top' : index === list.length ? 'at the end' : `after ${list[index - 1].id}`;
    const where = index === 0 ? 'to the top' : index === list.length ? 'to the end' : `after ${list[index - 1].id}`;
    if (all.indexOf(r) === index) return { changes: [], summary: `Memo ${r.id} (${c.title}) is already ${at}` };
    const { order: _order, ...rest } = c;
    const refs = index > 0 ? { after: list[index - 1].id } : undefined;
    return {
      changes: placed(list, index, { id: r.id, type: TYPE, after: null, moved: true, ...(refs ? { refs } : {}) }, rest),
      summary: `Moved memo (${r.id} ${c.title}): ${where}`,
    };
  },
  'log.markSent': (s, input) => {
    onlyFields(input, 'log.markSent', ['logs', 'to', 'representation', 'at']);
    const ids = input.logs;
    if (!Array.isArray(ids) || !ids.length) throw new Reject('INVALID_INPUT', 'log.markSent needs logs, a list of the memo ids that were sent (the keys of the sent sections)');
    const records = [...new Set(ids)].map((id) => need(s, id));
    const rep = input.representation;
    if (rep === null) {
      const marked = records.filter((r) => (r.content as LogContent).sent);
      return {
        changes: marked.map((r) => {
          const { sent: _sent, ...rest } = r.content as LogContent;
          return { id: r.id, type: TYPE, after: rest };
        }),
        summary: marked.length ? `Cleared the sent mark of ${count(marked.length, 'memo')}: ${marked.map((r) => r.id).join(', ')}` : 'None of these memos had a sent mark',
      };
    }
    const one = (field: keyof typeof SENT_LIMITS, v: unknown, required: boolean): string | undefined => {
      if (v === undefined && !required) return undefined;
      if (typeof v !== 'string' || v.trim() === '') throw new Reject('INVALID_INPUT', `${field} must be text${required ? '' : ' or be left out'}`);
      const t = v.trim();
      if (/[\r\n]/.test(t)) throw new Reject('INVALID_INPUT', `Write ${field} on one line`);
      if (chars(t) > SENT_LIMITS[field]) throw new Reject('INVALID_INPUT', `${field} is over the limit of ${SENT_LIMITS[field]} characters`);
      return t;
    };
    if (rep === undefined) throw new Reject('INVALID_INPUT', 'log.markSent needs representation, the representation id from the send result (such as r-...). Give null to clear a wrong mark');
    const mark: SentMark = { to: one('to', input.to ?? 'AiAkiv', true)!, representation: one('representation', rep, true)! };
    const at = one('at', input.at, false);
    if (at) mark.at = at;
    return {
      changes: records.map((r) => ({ id: r.id, type: TYPE, after: { ...(r.content as LogContent), sent: mark } })),
      summary: `Marked ${count(records.length, 'memo')} as saved to ${mark.to} (${mark.representation}): ${records.map((r) => r.id).join(', ')}`,
    };
  },
  'log.remove': (s, input) => {
    onlyFields(input, 'log.remove', ['log']);
    const r = need(s, input.log);
    return { changes: [{ id: r.id, type: TYPE, after: null }], summary: `Removed memo (${r.id}): ${(r.content as LogContent).title}` };
  },
};

/** 내용의 모양이 틀렸으면 그 까닭. 조작이 이미 확인하지만, 되돌리기와 부딪힘 풀기로 바뀐 것도 여기서 본다. */
function contentProblem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'the content is not an object';
  const c = raw as Record<string, unknown>;
  const extra = Object.keys(c).filter((k) => !(FIELDS as string[]).includes(k) && k !== 'order' && k !== 'sent');
  if (extra.length) return `it has unknown fields: ${extra.join(', ')}`;
  for (const f of FIELDS) {
    const v = c[f];
    if (v === undefined && !REQUIRED.has(f)) continue;
    if (typeof v !== 'string' || v.trim() === '') return `${f} must be text that is not empty`;
    if (chars(v) > LIMITS[f]) return `${f} is over the limit of ${LIMITS[f]} characters`;
    if (f === 'title' && /[\r\n]/.test(v)) return 'title must be one line';
  }
  if (!Number.isSafeInteger(c.order)) return 'order must be an integer';
  if (c.sent !== undefined) {
    const m = c.sent as Record<string, unknown>;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return 'sent must be an object';
    const unknown = Object.keys(m).filter((k) => !['to', 'representation', 'at', 'changed'].includes(k));
    if (unknown.length) return `sent has unknown fields: ${unknown.join(', ')}`;
    for (const k of ['to', 'representation', 'at'] as const) {
      const v = m[k];
      if (v === undefined && k === 'at') continue;
      if (typeof v !== 'string' || v.trim() === '' || chars(v) > SENT_LIMITS[k] || /[\r\n]/.test(v)) return `sent.${k} must be one line of text up to ${SENT_LIMITS[k]} characters`;
    }
    if (m.changed !== undefined && m.changed !== true) return 'sent.changed must be true or left out';
  }
  return null;
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type !== TYPE) {
      out.push({ level: 'error', code: 'unknown_type', record: id, message: `${id} has the type ${r.type}, which this screen does not have. It has only process memos (log)` });
      continue;
    }
    const problem = contentProblem(r.content);
    if (problem) out.push({ level: 'error', code: 'bad_log', record: id, message: `Memo ${id}: ${problem}` });
  }
  return out;
}

/** 범위의 메모 id. 없으면 null(전체). 목록의 차례로 돌려준다. */
function logScope(s: S, ids: string[] | null): string[] | null {
  if (ids === null) return null;
  for (const id of ids) {
    if (typeof id !== 'string' || !s.records[id]) throw new Reject('TARGET_NOT_FOUND', `Memo ${String(id)} was not found`);
    if (s.records[id].type !== TYPE) throw new Reject('INVALID_INPUT', `scope takes memo ids. ${id} is a ${s.records[id].type}`);
  }
  const want = new Set(ids);
  return logsOf(s).filter((r) => want.has(r.id)).map((r) => r.id);
}
const scopeIds = (scope: Scope | null): string[] | null => scope?.targets ?? (scope?.target !== undefined ? [scope.target] : null);

/** 전체 읽기에 적는 칸의 앞부분. 줄을 한 줄로 모으고 길면 자른다. */
const HEAD = 120;
function head(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const cs = [...one];
  return cs.length > HEAD ? `${cs.slice(0, HEAD).join('')}... (${chars(text)} characters in all)` : one;
}
const lineCount = (text: string) => text.split('\n').length;
/** AI 가 읽는 보낸 상태. 표시는 AI 가 적은 것이라 외부 연결의 기록과 다르면 그쪽이 맞다 */
function sentText(c: LogContent): string {
  if (!c.sent) return 'not sent to AiAkiv';
  const where = `${c.sent.to}, ${c.sent.representation}${c.sent.at ? `, ${c.sent.at}` : ''}`;
  return c.sent.changed ? `edited after it was saved (${where})` : `saved (${where})`;
}
/** 영어 글의 수. 하나면 단수, 아니면 s 를 붙인다. */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** 코드를 담는 울타리. 코드 안의 가장 긴 ` 줄보다 하나 길게 해 코드가 울타리를 닫지 못하게 한다. */
function fenced(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((x) => x.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code}\n${fence}`;
}

/** 메모 하나를 다 적은 글. 읽기의 좁혀 읽기와 재료 글이 같은 모양을 쓴다. */
function fullText(c: LogContent): string[] {
  return [
    `Title: ${c.title}`,
    'Decision:',
    c.decided,
    ...(c.why ? ['Reason:', c.why] : ['Reason: not written']),
    ...(c.code ? ['Code:', fenced(c.code)] : []),
  ];
}

function conceptText(s: S, ids: string[] | null, mine: PendingChange[]): string {
  const starred = new Set(mine.flatMap((m) => m.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const list = logsOf(s);
  if (!list.length) return 'There are no process memos. Talk with the person and write what you agree to keep with log.add.';
  const pos = new Map(list.map((r, i) => [r.id, i + 1]));
  if (ids === null) {
    const saved = list.filter((r) => (r.content as LogContent).sent && !(r.content as LogContent).sent!.changed).length;
    const edited = list.filter((r) => (r.content as LogContent).sent?.changed).length;
    const lines = [
      `${count(list.length, 'process memo')}, in list order from the top. Only the start of each field is shown. To read one memo in full, give its memo id in scope.`,
      `These memos are kept in this AIC work only. A memo is in AiAkiv only after a write-up with it was sent through the AiAkiv external connection. Marks from log.markSent: ${saved} saved, ${edited} edited after saving, ${list.length - saved - edited} not sent to AiAkiv.`,
    ];
    for (const r of list) {
      const c = r.content as LogContent;
      lines.push(`${pos.get(r.id)}. (${r.id})${star(r.id)} ${c.title}`, `   AiAkiv: ${sentText(c)}`, `   Decision: ${head(c.decided)}`);
      if (c.why) lines.push(`   Reason: ${head(c.why)}`);
      if (c.code) lines.push(`   Code, ${count(lineCount(c.code), 'line')}: ${head(c.code)}`);
    }
    return lines.join('\n');
  }
  const blocks = ids.map((id) => [`Memo (${id})${star(id)}, number ${pos.get(id)} in the list`, `AiAkiv: ${sentText(log(s, id))}`, ...fullText(log(s, id))].join('\n'));
  return [`Read ${ids.length} of ${count(list.length, 'process memo')} in full`, ...blocks].join('\n\n');
}

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const ids = logScope(s, scopeIds(scope));
  return {
    text: conceptText(s, ids, mine),
    scopeLabel: ids ? `Read memos ${ids.join(', ')} in full` : 'Read everything',
    // 화면은 한 번에 받아 목록을 그린다. 좁혀 읽어도 JSON 은 전체다
    json: {
      logs: logsOf(s).map((r) => {
        const c = r.content as LogContent;
        return { id: r.id, title: c.title, decided: c.decided, why: c.why ?? null, code: c.code ?? null, order: c.order, sent: c.sent ?? null };
      }),
    },
    ...(ids ? { records: ids } : {}),
  };
}

/** 기록 글을 쓰는 규칙(3.1절의 aiGuide 와 같은 것). 재료 글에 들어간다. */
const WRITE_RULES = [
  'Rules for writing the write-up',
  '- Write it in the language the person uses with you, the same language the memos are written in. These rules are in English, but that does not mean the write-up should be in English.',
  '- Write one section for each memo. In each section, write what was decided, why it was decided that way, and what to do next, in that order. If there is nothing to do next, leave that out.',
  '- Do not copy the conversation. Write what you understood, so that someone who reads only this write-up later knows what was decided and why.',
  '- Do not make up anything that is not in the memos. If a memo is missing something, ask the person and fix the memo first.',
  '- The section name is the memo title. The receiving side may add the section name as a heading, so do not repeat the title inside the text.',
  '- Put code in a code block, and only the code from the memo that will be needed next.',
  '- Do not put secrets (keys, tokens, passwords) in the write-up, even if a memo has them.',
].join('\n');

/**
 * 결과물을 만들 재료(3.3절, 030 5절). 열쇠는 메모 id, 이름은 제목이다. content 는 그 메모의 칸을 이은 글이라 만든 뒤 메모가
 * 바뀌었는지 볼 때 코어가 견준다. 순서 값은 넣지 않는다. 옮기기만 한 메모는 바뀐 것이 아니다.
 */
function prepareGeneration(s: S, scope: { targets: string[] | null }, medium: string): GenerationPrep {
  if (medium !== 'text') throw new Reject('UNSUPPORTED_CAPABILITY', `This plugin cannot make the medium ${medium}. It makes only text`);
  const ids = logScope(s, Array.isArray(scope?.targets) ? scope.targets : null) ?? logsOf(s).map((r) => r.id);
  if (!ids.length) throw new Reject('INVALID_STATE', 'There are no process memos to keep. Talk with the person and write what you agree on with log.add first');
  const memos = ids.map((id) => [`Memo (${id})`, ...fullText(log(s, id))].join('\n'));
  return {
    material: [`Write a write-up from ${count(ids.length, 'process memo')}.`, '', WRITE_RULES, '', ...memos.flatMap((m) => [m, ''])].join('\n').trimEnd(),
    sections: ids.map((id) => {
      const c = log(s, id);
      return { key: id, label: c.title, content: fullText(c).join('\n') };
    }),
    records: ids,
  };
}

/** 화면이 고른 메모를 보낼 때의 모양(032 30절 1번). logs 는 고른 차례의 메모 id, labels 는 고를 때 보인 제목이다. */
export const SELECTION_FORMAT = 'aic.process-log/selection-1';
export interface LogSelection {
  format: typeof SELECTION_FORMAT;
  rev: string;
  logs: string[];
  labels?: Record<string, string>;
}
const MAX_SELECTED = 200;
export function selectionProblem(v: unknown): string | null {
  const x = v as Partial<LogSelection> | null;
  if (typeof x !== 'object' || x === null || x.format !== SELECTION_FORMAT) return `The format of the selection is not ${SELECTION_FORMAT}`;
  if (typeof x.rev !== 'string') return 'The selection has no revision it was drawn from (rev)';
  if (!Array.isArray(x.logs) || !x.logs.every((id) => typeof id === 'string')) return 'logs of the selection must be a list of memo ids';
  if (x.logs.length > MAX_SELECTED) return `The selection has too many memos (${x.logs.length}, up to ${MAX_SELECTED})`;
  if (x.labels !== undefined && (typeof x.labels !== 'object' || x.labels === null || Array.isArray(x.labels))) return 'labels of the selection must be an object from memo id to title';
  return null;
}

/**
 * 사람이 화면에서 고른 메모를 AI 가 읽을 글로 옮긴다. 코어는 사람이 본 화면과 같은 상태를 준다. 각 메모는 목록의 차례, 제목, 칸의
 * 앞부분만 적고, 다 읽으려면 read_concept 의 scope 에 메모 id 를 주게 한다.
 */
function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } {
  const problem = selectionProblem(input?.selection);
  if (problem) throw new Reject('INVALID_INPUT', problem);
  const sel = input.selection as LogSelection;
  const list = logsOf(s);
  const pos = new Map(list.map((r, i) => [r.id, i + 1]));
  const targets: string[] = [];
  const gone: string[] = [];
  const now = typeof input.current === 'string' && input.current !== sel.rev ? ` Something changed after that (now ${input.current}). What follows is the current state.` : '';
  const lines = [`Revision when selected: ${sel.rev}.${now}`];
  if (!sel.logs.length) lines.push(`No memo is selected. The words are about the whole process log (${count(list.length, 'process memo')}).`);
  else lines.push(`Selected memos (${sel.logs.length}):`);
  for (const id of sel.logs) {
    const r = s.records[id];
    if (r?.type !== TYPE) {
      gone.push(id);
      lines.push(`- (${id}) ${sel.labels?.[id] ?? 'title unknown'} (removed since)`);
      continue;
    }
    targets.push(id);
    const c = r.content as LogContent;
    lines.push(`- (${id}) number ${pos.get(id)} in the list: ${c.title}`, `  AiAkiv: ${sentText(c)}`, `  Decision: ${head(c.decided)}`);
    if (c.why) lines.push(`  Reason: ${head(c.why)}`);
    if (c.code) lines.push(`  Code, ${count(lineCount(c.code), 'line')}: ${head(c.code)}`);
  }
  if (targets.length) lines.push('To read a memo in full, give its memo id in the scope of read_concept.');
  return { text: lines.join('\n'), targets, gone };
}

// --- 화면 사이에 넘기는 데이터(plugin-guide 3.12절, draft_plugin_exchange.md) ---
// 메모 하나가 목록의 항목 하나다. 보낸 표시(sent)는 이 기록을 AiAkiv 로 보낸 일이라 내보내지 않고 notIncluded 에 수만 적는다. 들이기는 log.add 와
// log.update 를 plan 처럼 차례로 불러 변경을 만든다. 그래서 칸의 검사와 한도, 줄바꿈 맞추기가 조작으로 만든 것과 같고, 들인 메모에는 보낸 표시가
// 없다(이 기록에서 보낸 적이 없다).

/** 내보내는 칸과 그 뜻. describe().data.exports 와 exportData 가 같이 쓴다. */
const EXPORT_FIELDS: Record<Field, string> = {
  title: 'One-line name of the memo',
  decided: 'What was decided or done',
  why: 'The reason for the decision. Left out when there is none',
  code: 'Code or commands kept with the memo. Left out when there is none',
};

/** 내보낼 메모. 범위가 없으면 모두이고, 있으면 고른 메모다. 어느 쪽이든 목록의 차례다. 사람이 보낸 선택은 화면이 적은 logs 를 읽는다. */
function exportLogs(s: S, scope: ExportRequest['scope']): RecordValue[] {
  const list = logsOf(s);
  if (!scope) return list;
  const sel = scope.selection;
  const ids = sel ? (selectionProblem(sel.payload) === null ? (sel.payload as LogSelection).logs : sel.records ?? []) : scope.records ?? [];
  const want = new Set<string>();
  const gone: string[] = [];
  for (const id of ids) {
    const r = s.records[id];
    if (r?.type === TYPE) want.add(id);
    else if (!r) gone.push(id);
    else if (!sel) throw new Reject('INVALID_INPUT', `${id} is not a process memo. Give memo ids in records`);
  }
  if (!want.size) {
    if (gone.length) throw new Reject('TARGET_NOT_FOUND', `The selected memos were removed since: ${gone.join(', ')}. Export all memos, or give memo ids that exist`);
    throw new Reject('INVALID_INPUT', 'The selection has no memo. Select memos on the screen, give memo ids in records, or leave scope out for all memos');
  }
  return list.filter((r) => want.has(r.id));
}

function exportData(s: S, req: ExportRequest): ExchangeData {
  if (!logsOf(s).length) throw new Reject('INVALID_STATE', 'There are no process memos to export');
  const picked = exportLogs(s, req?.scope ?? null);
  const items = picked.map((r) => {
    const c = r.content as LogContent;
    return { id: r.id, title: c.title, decided: c.decided, ...(c.why ? { why: c.why } : {}), ...(c.code ? { code: c.code } : {}) };
  });
  const marked = picked.filter((r) => (r.content as LogContent).sent).length;
  const note = 'Whether the memo was saved to AiAkiv from this log (log.markSent). Imported memos have none';
  return { shape: 'list', fields: EXPORT_FIELDS, items, notIncluded: marked ? [{ what: 'sent marks', count: marked, note }] : [] };
}

/**
 * 들이기가 조작 처리기를 차례로 부르는 틀(트리의 stepper 와 같다). 앞 단계의 변경을 얹은 상태를 다음 단계에 주고, 임시 이름은 plan 과 같은
 * 꼴($~단계.번호)이다. 처리기의 거절에는 어느 데이터 항목인지 붙인다. try 는 처리기의 결과만 내고, keep 이 그 결과를 상태에 얹는다. 앞서 들인
 * 메모를 고칠 때 아무 칸도 바뀌지 않으면 얹지 않으려는 것이다.
 */
function stepper(s: S) {
  const state: S = { records: { ...s.records } };
  const list = logsOf(s);
  LISTS.set(state, list);
  const changes: Change[] = [];
  let step = 0;
  const attempt = (op: string, input: Record<string, unknown>, item: string): Out => {
    const i = step;
    step += 1;
    try {
      return OPERATIONS[op](state, input, (k) => `$~${i}.${k}`, { tempNames: [], stepIndex: i });
    } catch (e) {
      if (e instanceof Reject) throw new Reject(e.code, `Item ${item}: ${e.message}`);
      throw e;
    }
  };
  const keep = (out: Out) => {
    // 바뀐 메모를 목록 차례에서 먼저 모두 빼고 새 모양을 넣는다. 순서 값을 다시 매긴 변경은 여럿이 한꺼번에 바뀌어, 하나씩 바꾸면 그 사이에 차례가 어긋난다
    for (const c of out.changes) {
      const old = state.records[c.id];
      if (old?.type !== TYPE) continue;
      const i = listAt(list, old);
      if (list[i]?.id === c.id) list.splice(i, 1);
    }
    for (const c of out.changes) {
      if (c.after === null) {
        delete state.records[c.id];
        continue;
      }
      const r = { id: c.id, type: c.type, owner: s.records[c.id]?.owner ?? null, content: c.after };
      state.records[c.id] = r;
      if (r.type === TYPE) list.splice(listAt(list, r), 0, r);
    }
    changes.push(...out.changes);
  };
  return { state, changes, attempt, keep };
}

interface LogItem {
  id: string;
  title: string;
  decided: string;
  why?: string;
  code?: string;
}

/**
 * 데이터로 메모를 만든다(plugin-guide 3.12절). 항목마다 목록 끝에 메모 하나이고 보낸 표시는 없다. 같은 원본 화면에서 앞서 들인 항목(ctx.imported)은
 * 새로 만들지 않고 log.update 로 고친다. log.update 는 바뀐 칸만 바뀐 것으로 적고, 보낸 표시가 있던 메모의 칸이 바뀌면 "보낸 뒤 고침" 으로 바꾼다.
 * 데이터에 없는 칸(why, code)은 그대로 둔다. 비운 칸과 AI 가 drop 으로 뺀 칸을 데이터로는 가를 수 없어서, 적은 글을 지우지 않는 쪽을 골랐다.
 */
function importData(s: S, input: { data: ExchangeData }, ctx: ImportContext): ImportOk {
  const d = input.data;
  if (d.shape !== 'list') throw new Reject('INVALID_INPUT', `The process log takes list data, not ${d.shape}`);
  const items = d.items as LogItem[];
  const imported = ctx?.imported ?? {};
  const st = stepper(s);
  const ids: Record<string, string> = {};
  const taken = new Set<string>();
  let added = 0;
  let kept = 0;
  let updated = 0;
  let wasSent = 0;
  for (const x of items) {
    const fields = { title: x.title, decided: x.decided, ...(x.why !== undefined ? { why: x.why } : {}), ...(x.code !== undefined ? { code: x.code } : {}) };
    const rec = imported[x.id];
    if (rec && !taken.has(rec) && st.state.records[rec]?.type === TYPE) {
      taken.add(rec);
      kept += 1;
      ids[x.id] = rec;
      const before = log(st.state, rec);
      const out = st.attempt('log.update', { log: rec, ...fields }, x.id);
      const after = out.changes[0].after as LogContent;
      if (FIELDS.every((f) => (before[f] ?? '') === (after[f] ?? ''))) continue;
      st.keep(out);
      updated += 1;
      if (before.sent) wasSent += 1;
    } else {
      const out = st.attempt('log.add', fields, x.id);
      st.keep(out);
      // 순서 값을 다시 매기면 새 메모의 변경이 첫째가 아닐 수 있다. 새 record 는 prefix 를 가진 것 하나다
      ids[x.id] = out.changes.find((c) => c.prefix !== undefined)!.id;
      added += 1;
    }
  }
  const parts = [`Imported ${count(items.length, 'item')} into the process log: ${count(added, 'new memo')} at the end`];
  if (kept) parts.push(`${count(kept, 'memo')} imported before kept (${updated} updated)`);
  const sentNote = wasSent ? ` ${count(wasSent, 'updated memo')} had been saved to AiAkiv, so ${wasSent === 1 ? 'it now shows' : 'they now show'} edited after saving.` : '';
  return { changes: st.changes, summary: `${parts.join(', ')}. Imported memos have no sent mark.${sentNote}`, dropped: [], ids };
}

const DATA: DataDeclaration = {
  exports: { shape: 'list', summary: 'The process memos in list order; sent marks are not exported', fields: EXPORT_FIELDS },
  imports: [
    {
      shape: 'list',
      summary:
        'Each item becomes a process memo at the end of the list, with no sent mark (it was not sent from this log). Items imported before from the same screen are updated instead of added again; a field the data does not carry stays as it is, and an updated memo that was saved to AiAkiv shows edited after saving',
      fields: {
        title: { type: 'text', required: true, about: `One-line name of the memo, up to ${LIMITS.title} characters` },
        decided: { type: 'text', required: true, about: `What was decided or done, up to ${LIMITS.decided} characters` },
        why: { type: 'text', about: `The reason for the decision, up to ${LIMITS.why} characters` },
        code: { type: 'text', about: `Code or commands to keep with the memo, up to ${LIMITS.code} characters` },
      },
      place: { append: { about: 'At the end of the list' } },
      example: { place: { mode: 'append' } },
    },
  ],
};

const AI_GUIDE = [
  'This screen is for writing down, as process memos, what the person and you decided while working and why, and for turning several memos into one write-up as an output. The write-up is saved to AiAkiv through the AiAkiv external connection.',
  'Two different requests: writing a memo here and saving to AiAkiv. A memo (log.add) stays in this AIC work only. It reaches AiAkiv only after steps 2 to 6 below. When the person says to note, write down or log something in the process log, write a memo only. When the person says to save it to AiAkiv, to keep it in AiAkiv, or ak save while this screen is in use, do all the steps below, including the send. If you cannot tell which one the person means, write the memo and ask whether to save it to AiAkiv now. Never tell the person a memo is saved to AiAkiv until the send succeeded.',
  'In this work, save to AiAkiv through the AiAkiv external connection of AIC. Do not use an AiAkiv memory tool you may also have (such as save_memory) for these memos, because then the save project chosen in the AiAkiv bar and the cost check are skipped and this screen does not know about it.',
  'Decide with the person what to keep. Do not decide on your own what to write or save.',
  'Write one decision per memo. title is a one-line name, decided is what was decided or done, why is the reason for it, and code is code or commands to keep with it. Do not copy the conversation. Write what you understood.',
  'Like ak save, a write-up says what, why and what to do next, and does not copy the conversation. Write the memos and the write-up in the language the person uses with you, even though this guide is in English.',
  'Do not put secrets (keys, tokens, passwords) in memos or in the write-up.',
  'The steps to keep a record are: 1) Switch to this instance with propose_switch, then write memos with log.add. If the core waits for the person to agree to the switch, write after the person agrees. The person also writes and edits memos on the screen.',
  '2) Put all the memo ids to keep this time in the scope of begin_generation as one list, and make the write-up in one go. One output is one save in AiAkiv, so splitting it uses more of the daily save limit. Read the material, write one section per memo, and pass them to finish_generation.',
  '3) Switch to the AiAkiv external connection instance with propose_switch. If the work has no AiAkiv external connection instance, or the AiAkiv login is needed, ask the person to press [Connect AiAkiv] or [Log in] in the AiAkiv bar at the top of the Process Log screen. That button makes the connection on this computer after the person confirms it, opens the AiAkiv login, and adds the instance to the work. Never ask the person for keys, tokens or passwords, and do not tell them to edit connection files. If the screen has no such bar (an older AIC), tell the person they need to make an AiAkiv connection on this computer, and stop after making the write-up. 4) Read the cost and the description number with read_link. If the cost is paid or unknown, ask the person whether this may be saved to AiAkiv, then send the description number with it. The person chooses the save project with [Change] in the AiAkiv bar, or on the external connection screen. The AiAkiv login belongs to the storage the work is in, so works in another storage may need their own login. If the person wants to save with another AiAkiv account, they press [Log out] in the AiAkiv bar and then [Log in]. If they do not choose one, it is Main. Do not put project in options. As with ak save, put a search summary in options.summary and the people, products, places and concepts the record is about in options.entities ([{ name, type }], 1 to 3 words each, the same spelling as earlier records); without entities the AiAkiv record does not connect to other records. For update_representation give entities again; if you leave them out, AiAkiv reuses those of the previous record.',
  '5) If it is the first record of the work, send it with send_artifact. If a representation was already sent, call update_representation with dry_run first, then give the keys (memo ids) of new and edited memos in apply. An update is also a new record in AiAkiv and uses the daily save limit. 6) Only when send_artifact or update_representation answered that it succeeded, switch back to this Process Log instance and call log.markSent with the memo ids that were sent (for an update, the keys in apply), the representation id from the result, and the time from the result if it has one. Do not mark memos when the send failed, was refused, or the person cancelled. Then tell the person it was saved and go back to the instance you were working in.',
  'Without the AiAkiv external connection, you can still write memos and make the write-up. This screen knows which memos were sent only from the marks you put with log.markSent, and editing a marked memo turns its mark into edited after saving. The record of the external connection is the truth: read what was sent with read_link and the dry_run of update_representation, and if the marks disagree with it, fix them with log.markSent (representation null clears a wrong mark).',
  'When the person presses [Save unsent memos to AiAkiv] in the AiAkiv bar, the screen sends you those memos as a selection with words asking to save them to AiAkiv. Treat it as a request to save to AiAkiv and do steps 2 to 6, with the cost check.',
  'Read this screen as text with read_concept. It has no picture, so read_image and read_content do not apply here.',
  'A full read shows only the start of each field. To read one memo in full, give its memo id in the scope of read_concept.',
  'To change part of a long field, use log.edit with exact text copied from that full read; use log.update only to rewrite a field whole. The log.edit response shows the changed places, so you do not need to read the memo again.',
  'When the person selects memos on the screen and sends them with words, read them with read_selection. The words are about those memos, for example what to fix in them.',
  'Moving data to and from other screens: export_data gives the memos as a list with title, decided, why and code, in list order; the sent marks are not exported, because they record saves from this log. import_data takes a list with title and decided (both required), why and code, and adds each item as a memo at the end with no sent mark. Importing again from the same screen updates the memos made before instead of adding new ones; a field the data does not carry stays as it is, and an updated memo that was saved to AiAkiv shows edited after saving. An imported memo is not saved to AiAkiv until you do steps 2 to 6.',
].join(' ');

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: 'Process Log',
  aiGuide: AI_GUIDE,
  markGuide: 'Memo fields are plain text. Do not use marks inside the text. For a memo made in the same request, give a $name with "as" and point to it from log in other operations.',
  operations: [
    {
      op: 'log.add',
      input: {
        title: 'A one-line name for the memo. Up to 200 characters. It becomes the section name in the write-up',
        decided: 'What was decided or done. Up to 4000 characters',
        why: 'The reason for the decision. Up to 4000 characters. Leave it out if there is none',
        code: 'Code or commands to keep with it. Up to 20000 characters. Leave it out if there is none',
      },
      summary: 'Adds a process memo at the end of the list',
      example: [
        {
          op: 'log.add',
          as: '$storage',
          input: { title: 'Store in one SQLite file', decided: 'Work data goes in one SQLite file in the data folder.', why: 'With no server to install, it starts right away on a personal computer.' },
        },
        { op: 'log.add', input: { title: 'Backup command', decided: 'Back up by copying the file.', code: 'cp data/aic.sqlite backup/aic.sqlite' } },
      ],
    },
    {
      op: 'log.update',
      input: {
        log: 'Memo id',
        title: 'New title. Leave it out to keep it',
        decided: 'New decision. Leave it out to keep it',
        why: 'New reason. Leave it out to keep it. null or empty text clears it',
        code: 'New code. Leave it out to keep it. null or empty text clears it',
      },
      summary: 'Changes only the fields given. The id and the order stay the same. To change part of a long field, use log.edit',
      example: [{ op: 'log.update', input: { log: 'lg1', why: 'There is no server to install, and one file is easy to move.' } }],
    },
    {
      op: 'log.edit',
      input: {
        log: 'Memo id',
        field: 'The field to change: title, decided, why or code',
        edits: `List of { find, replace, all? }, up to ${TEXT_EDITS_MAX}. find is exact text of that field as read_concept shows it with the memo id in scope. Without all, find must match one place; all: true changes every place. Edits apply in order`,
      },
      summary:
        'Changes part of one field without sending the whole field. If a find does not match, nothing changes. The result is checked like log.update (limits included). The response shows only the changed places, so you do not need to read the memo again',
      example: [{ op: 'log.edit', input: { log: 'lg2', field: 'code', edits: [{ find: 'backup/aic.sqlite', replace: 'backup/aic-1.sqlite' }] } }],
    },
    {
      op: 'log.move',
      input: { log: 'Memo id', after: 'The id of the memo that comes before. null for the top. Leave it out for the end' },
      summary: 'Changes the place of a memo in the list. The id stays the same',
      example: [{ op: 'log.move', input: { log: 'lg2', after: null } }],
    },
    { op: 'log.remove', input: { log: 'Memo id' }, summary: 'Removes a memo. A record already sent outside is not removed. Ask the person first' },
    {
      op: 'log.markSent',
      input: {
        logs: 'The memo ids that were sent: the keys of the sections in the sent write-up, or the keys in apply for an update',
        representation: 'The representation id from the send result, such as r-1a2b. null clears a wrong mark',
        to: 'Where it was sent. Leave it out for AiAkiv',
        at: 'The send time from the result, as text. Leave it out if the result has none',
      },
      summary: 'Marks memos as saved to AiAkiv. Call it only after send_artifact or update_representation succeeded. It does not send anything',
      example: [{ op: 'log.markSent', input: { logs: ['lg1', 'lg2'], representation: 'r-1a2b3c', at: '2026-12-01 20:58' } }],
    },
  ],
  data: DATA,
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. The operations are log.add, log.update, log.edit, log.move, log.remove and log.markSent` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 빈칸으로 잇는다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const out = handler(state, inputObject(op.input ?? {}), id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: () => [],
  prepareGeneration: (state, scope, medium) => run(() => prepareGeneration(state, scope, medium)),
  /** 결과물 글에서 고른 구간의 메모가 후보다(3.3절). targets 는 고른 곳에 걸친 구간의 열쇠 가운데 지금 있는 것이다. */
  interpretSelection(state, sel) {
    const want = new Set(Array.isArray(sel?.targets) ? sel.targets : []);
    const candidates = logsOf(state)
      .filter((r) => want.has(r.id))
      .map((r) => ({ id: r.id, label: `Memo ${r.id}: ${(r.content as LogContent).title}`, why: 'The selected text is in this memo\'s section' }));
    return { candidates };
  },
  resolveTarget(state, target) {
    const r = state.records[target.id];
    return r && r.type === TYPE ? { found: true, label: `Memo ${r.id}: ${(r.content as LogContent).title}` } : { found: false };
  },
  describeSelection: (state, input) => run(() => describeSelection(state, input)),
  exportData: (state, req) => run(() => exportData(state, req)),
  importData: (state, input, ctx) => run(() => importData(state, input, ctx)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
