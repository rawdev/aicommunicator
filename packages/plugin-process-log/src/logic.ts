// 작업 과정 기록의 논리(docs/ko/plugins/aiakiv-process-log.md 3절). QuickJS 안에서 돌아가는 순수 함수들이다.
// record 는 과정 메모(log) 하나뿐이다. AI 가 메모 여럿으로 기록 글을 써서 생성 결과물을 만들고, 코어의 외부 연결이 그 결과물을
// AiAkiv 로 보낸다. 이 플러그인은 네트워크와 AiAkiv 를 모른다. 어느 메모를 보냈는지는 AI 가 보낸 뒤 log.markSent 로 적은 표시만 안다
// (0.1.9, rawdev 2026-12-01 "코어는 가능하면 플러그인의 흐름과 연관이 없어야 해", 설계 3.4절).
import type { CallContext, Description, GenerationPrep, PlanResult, PluginLogic, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { Change, PendingChange, RecordValue, Scope } from '@aic/protocol';

const PACKAGE_ID = 'aic.process-log';
const VERSION = '0.1.11';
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
/** 목록의 차례. 순서 값이 같으면(두 참여자가 동시에 더한 때) id 번호 차례다. */
const logsOf = (s: S) => Object.values(s.records).filter((r) => r.type === TYPE).sort(byOrder);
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
  'When the person selects memos on the screen and sends them with words, read them with read_selection. The words are about those memos, for example what to fix in them.',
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
      summary: 'Changes only the fields given. The id and the order stay the same',
      example: [{ op: 'log.update', input: { log: 'lg1', why: 'There is no server to install, and one file is easy to move.' } }],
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
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. The operations are log.add, log.update, log.move, log.remove and log.markSent` };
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
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
