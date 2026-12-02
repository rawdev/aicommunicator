// 사람이 고르는 연결 설정(032 32절, link-tools.md 4절). 제조사가 aic_describe 의 options 스키마에서 맨 위 properties 의 칸에
// x-aic-chosenBy: "person" 을 붙이면, 그 칸의 값은 사람만 외부 연결 기본 화면에서 고르고 AI 는 읽기만 한다. 코어가 보내기와 갱신 때
// options 에 넣는다. 이 파일은 설명에서 그 칸을 읽고 모양을 보는 것과 읽기에 싣는 모양만 만든다. 저장과 보내기는 links.ts 가 한다.
// 특정 제조사의 코드는 없다.
import { FIELD_NAME } from '@aic/link-protocol';
import { OUTSIDE_CUT } from './outside.ts';
import { counted } from '../plural.ts';

/** 사람이 고르는 칸의 표시. 값은 PERSON_VALUE 만 뜻이 있다. */
export const PERSON_MARK = 'x-aic-chosenBy';
export const PERSON_VALUE = 'person';
/** 선택 키마다 사람에게 보일 이름을 적는 칸. */
export const PERSON_LABELS = 'x-aic-labels';
/** 사람에게 보일 이름의 길이 한도(글자). 넘으면 자르고 "(잘림)" 을 붙인다. */
export const PERSON_LABEL_MAX = 200;
/** 칸의 description 을 사람에게 보일 때의 길이 한도(글자). */
export const PERSON_NOTE_MAX = 500;
/**
 * 선택 키의 모양(link-tools.md 4절). AI 에게 보이는 options 의 enum 값 가운데 감싸지 않는 모양과 같다. 빈칸, 마침표, 콜론, 줄바꿈이 없어
 * 문장이나 주소를 담지 못한다. 사람이 고른 값은 이 모양이라 AI 의 읽기와 history 의 요약에 그대로 적는다.
 */
export const CHOICE_KEY = /^[A-Za-z0-9_-]{1,64}$/;
/** 맨 위 properties 밖의 표시를 찾을 때 내려가는 깊이 한도. */
const SEARCH_DEPTH = 12;

/** 사람이 화면에서 고르는 칸 하나. 첫 버전은 type string 이고 선택 키의 enum 이 있는 칸만이다. */
export interface PersonField {
  name: string;
  /** 고를 수 있는 값(enum). 모두 선택 키 모양이다. */
  values: string[];
  /** 선택 키마다 사람에게 보일 이름. 제조사가 준 바깥 글이라 사람의 화면에만 글자로 보인다. */
  labels: Record<string, string>;
  /** 칸의 description. 사람의 화면에만 보인다. */
  note: string | null;
}

/** 설명의 options 에서 읽은 사람이 고르는 설정. */
export interface PersonFields {
  /** 첫 버전이 지원하는 모양의 칸. 사람이 화면에서 고르고, 고른 값만 코어가 보낸다. */
  fields: PersonField[];
  /**
   * 맨 위 properties 에서 표시(x-aic-chosenBy: "person")가 붙은 모든 칸의 이름. 모양이 맞지 않아 고르는 칸으로 쓰지 않는 칸도 든다. AI 가
   * options 에 이 칸을 넣으면 거절한다. 제조사가 사람만 고르게 하려고 붙인 표시이므로, 모양이 틀렸다고 AI 에게 넘기지 않는다.
   */
  marked: string[];
  /** 모양이 맞지 않아 쓰지 않는 표시의 까닭. 코어가 쓴 글이다(영어). */
  problems: string[];
  /** problems 와 같은 것의 까닭과 값. 사람의 화면은 이것으로 고른 언어의 글을 만든다(999 4.2절, rawdev 2026-11-30). 차례는 problems 와 같다. */
  issues: PersonIssue[];
  /** 쓰기는 하지만 제조사가 알면 좋은 것(이름을 자름, 이름이 글이 아님 같은 것). 점검 도구가 보인다. */
  notes: string[];
}

/** 모양이 맞지 않는 칸의 까닭 하나. name 은 칸 이름 모양, type 은 string, enum 은 없음, 모양, 겹침, required 는 required 에 든 것이다. */
export type PersonFieldWhy = 'name' | 'type' | 'no_enum' | 'enum_shape' | 'enum_repeat' | 'required';

/**
 * 쓰지 않는 표시의 까닭과 값. bad_mark_value 는 표시의 값이 "person" 이 아닌 칸, bad_field 는 고르는 칸의 모양이 아닌 칸, elsewhere 는 맨 위
 * properties 밖의 표시다(places 는 detail 일 때만 있다).
 */
export type PersonIssue =
  | { kind: 'bad_mark_value'; field: string }
  | { kind: 'bad_field'; field: string; why: PersonFieldWhy[] }
  | { kind: 'elsewhere'; count: number; places?: string[] };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 사람에게 보일 글. 줄을 나누는 글자와 제어 글자는 빈칸으로 바꾸고, 한도를 넘으면 자르고 "(잘림)" 을 붙인다. 빈 글이면 null 이다. */
export function personText(s: string, max: number): string | null {
  const plain = String(s)
    .replace(/[\u0000-\u001f\u007f-\u009f]|\p{Zl}|\p{Zp}/gu, ' ')
    .trim();
  if (plain === '') return null;
  const chars = Array.from(plain);
  return chars.length > max ? `${chars.slice(0, max).join('')}${OUTSIDE_CUT}` : plain;
}

/**
 * 설명의 options 스키마에서 사람이 고르는 칸을 읽는다(032 32절). 맨 위 properties 의 칸 가운데 x-aic-chosenBy 가 "person" 인 것이 표시다.
 * 그 칸이 칸 이름 모양이고, type 이 "string" 이며, enum 이 하나 이상의 겹치지 않는 선택 키이고, required 에 없을 때만 고르는 칸이다. 아니면
 * 그 까닭을 problems 에 적는다. 그래도 marked 에는 든다. 맨 위 properties 밖의 표시도 problems 에 적고 쓰지 않는다. detail 이면 까닭에
 * 제조사가 정한 칸 이름을 그대로 적는다(점검 도구). 아니면 칸 이름 모양이 아닌 이름은 옮기지 않는다(AI 와 사람의 읽기).
 */
export function personFields(options: unknown, detail = false): PersonFields {
  const out: PersonFields = { fields: [], marked: [], problems: [], issues: [], notes: [] };
  if (!isObject(options)) return out;
  const nameOf = (name: string) => (detail || FIELD_NAME.test(name) ? name : '(a field that does not have the shape of a field name)');
  const props = isObject(options.properties) ? options.properties : {};
  const required = Array.isArray(options.required) ? options.required : [];
  // 까닭마다의 영어 글. 화면은 issues 의 why 로 고른 언어의 글을 만든다
  const WHY_TEXT: Record<PersonFieldWhy, string> = {
    name: 'the field name is not a name of up to 64 characters starting with an English letter (^[A-Za-z][A-Za-z0-9_]{0,63}$)',
    type: 'type is not "string"',
    no_enum: 'there is no enum of choice keys',
    enum_shape: 'not all enum values are text in the shape of a choice key (^[A-Za-z0-9_-]{1,64}$)',
    enum_repeat: 'enum has the same value twice',
    required: 'it is in required. A field the person chooses can always be in the not chosen state, so it is not put in required',
  };
  for (const [name, p] of Object.entries(props)) {
    if (!isObject(p) || p[PERSON_MARK] === undefined) continue;
    const n = nameOf(name);
    if (p[PERSON_MARK] !== PERSON_VALUE) {
      out.problems.push(`${PERSON_MARK} of field ${n} has meaning only as "${PERSON_VALUE}". Other values are ignored`);
      out.issues.push({ kind: 'bad_mark_value', field: n });
      continue;
    }
    out.marked.push(name);
    const why: PersonFieldWhy[] = [];
    if (!FIELD_NAME.test(name)) why.push('name');
    if (p.type !== 'string') why.push('type');
    const values = Array.isArray(p.enum) ? p.enum : null;
    if (!values || values.length === 0) why.push('no_enum');
    else if (!values.every((v) => typeof v === 'string' && CHOICE_KEY.test(v))) why.push('enum_shape');
    else if (new Set(values).size !== values.length) why.push('enum_repeat');
    if (required.includes(name)) why.push('required');
    if (why.length) {
      out.problems.push(`Field ${n}: ${why.map((w) => WHY_TEXT[w]).join('. ')}. It is not chosen on the screen and not sent. The AI cannot put it in either`);
      out.issues.push({ kind: 'bad_field', field: n, why });
      continue;
    }
    const keys = values as string[];
    const labels: Record<string, string> = {};
    const given = p[PERSON_LABELS];
    if (given !== undefined && !isObject(given)) out.notes.push(`${PERSON_LABELS} of field ${n} must be an object with a name for each choice key. It is not used, and the choice keys are shown`);
    else if (isObject(given)) {
      for (const key of keys) {
        const label = given[key];
        if (label === undefined) continue;
        if (typeof label !== 'string') {
          out.notes.push(`In ${PERSON_LABELS} of field ${n}, the name of ${key} is not text. The choice key is shown`);
          continue;
        }
        const text = personText(label, PERSON_LABEL_MAX);
        if (text === null) continue;
        if (Array.from(label.trim()).length > PERSON_LABEL_MAX) out.notes.push(`The name of ${key} of field ${n} is over ${PERSON_LABEL_MAX} characters and is cut`);
        labels[key] = text;
      }
    }
    out.fields.push({ name, values: keys, labels, note: typeof p.description === 'string' ? personText(p.description, PERSON_NOTE_MAX) : null });
  }
  // 맨 위 properties 의 칸 밖에 붙은 표시. 코어는 그 칸을 사람에게 보이지 않고 그대로 둔다.
  const elsewhere: string[] = [];
  const walk = (v: unknown, at: string, depth: number) => {
    if (depth > SEARCH_DEPTH) return;
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${at}[${i}]`, depth + 1));
      return;
    }
    if (!isObject(v)) return;
    for (const [k, x] of Object.entries(v)) {
      if (k === PERSON_MARK && !(depth === 2 && at.startsWith('properties.'))) elsewhere.push(at || '(root)');
      walk(x, at ? `${at}.${k}` : k, depth + 1);
    }
  };
  walk(options, '', 0);
  if (elsewhere.length) {
    out.problems.push(
      detail
        ? `${PERSON_MARK} is put only on fields of the top-level properties. Marks in these places are ignored: ${elsewhere.join(', ')}`
        : `${PERSON_MARK} is put only on fields of the top-level properties. ${counted(elsewhere.length, 'other mark')} ${elsewhere.length === 1 ? 'is' : 'are'} ignored`,
    );
    out.issues.push({ kind: 'elsewhere', count: elsewhere.length, ...(detail ? { places: elsewhere } : {}) });
  }
  return out;
}

/** 읽기에 싣는 사람이 고르는 설정 하나(032 32절). */
export interface PersonOptionView {
  /** 칸 이름. 칸 이름 모양만 싣는다. */
  field: string;
  /** 사람이 고른 값(선택 키). 고르지 않았으면 null 이다. */
  chosen: string | null;
  /** 지금 설명에서 고를 수 있는 값. 고르는 칸이 아니면 빈 목록이다. */
  values: string[];
  /**
   * 지금 설명에서 그 칸이 어떤가. choice 는 사람이 고르는 칸, unsupported 는 표시는 있지만 지원하지 않는 모양이라 고르지도 보내지도 않는 칸,
   * absent 는 지금 설명에 사람이 고르는 칸으로 없는데 고른 값이 남은 칸이다.
   */
  declared: 'choice' | 'unsupported' | 'absent';
  /** 고른 값이 지금 설명에서 고를 수 있는 값이 아니다. 사람이 다시 고르기 전에는 보내지 않는다(person_option_stale). */
  stale: boolean;
  /** 선택 키마다 보일 이름. 사람의 읽기에만 있다. */
  labels?: Record<string, string>;
  /** 칸의 description. 사람의 읽기에만 있다. */
  note?: string;
}

/**
 * 읽기에 싣는 사람이 고르는 설정과 그 까닭. 설명의 표시가 붙은 칸(칸 이름 모양인 것)과 사람이 고른 값을 합친다. human 이면 이름과 칸
 * 설명을 싣는다. options 가 없거나 설명이 없으면 고른 값만 absent 로 보인다.
 */
export function personOptionViews(options: unknown, chosen: Readonly<Record<string, string>> | undefined, human: boolean): { views: PersonOptionView[]; problems: string[]; issues: PersonIssue[] } {
  const p = personFields(options);
  const picked = chosen ?? {};
  const views: PersonOptionView[] = [];
  for (const name of p.marked) {
    if (!FIELD_NAME.test(name)) continue;
    const f = p.fields.find((x) => x.name === name);
    const value = picked[name] ?? null;
    views.push({
      field: name,
      chosen: value,
      values: f ? [...f.values] : [],
      declared: f ? 'choice' : 'unsupported',
      stale: value !== null && !(f?.values.includes(value) ?? false),
      ...(human && f ? { labels: { ...f.labels } } : {}),
      ...(human && f?.note ? { note: f.note } : {}),
    });
  }
  for (const [name, value] of Object.entries(picked)) {
    if (p.marked.includes(name)) continue;
    views.push({ field: name, chosen: value, values: [], declared: 'absent', stale: true });
  }
  return { views, problems: p.problems, issues: p.issues };
}

/**
 * AI 에게 싣는 options 에 사람이 고르는 칸임을 적는다. aiOptions 가 남긴 맨 위 properties 의 칸 가운데 표시가 붙은 것에 x-aic-chosenBy:
 * "person" 을 다시 붙인다. 모양이 맞지 않아 고르지 않는 칸에도 붙인다. AI 가 그 칸을 넣지 않게 하기 위해서다.
 */
export function markPersonFields(shown: Record<string, unknown>, marked: readonly string[]): Record<string, unknown> {
  if (marked.length === 0 || !isObject(shown.properties)) return shown;
  const props: Record<string, unknown> = { ...shown.properties };
  for (const name of marked) if (isObject(props[name])) props[name] = { ...props[name], [PERSON_MARK]: PERSON_VALUE };
  return { ...shown, properties: props };
}

/** AI 와 history 에 적는 한 줄. 사람이 고른 값과 고르지 않은 칸, 보낼 수 없는 까닭이다. 칸이 없으면 null 이다. */
export function personLine(views: readonly PersonOptionView[], problems: readonly string[]): string | null {
  if (views.length === 0 && problems.length === 0) return null;
  const parts = views.map((v) => {
    if (v.declared === 'unsupported') return `${v.field} was stated in a shape the vendor does not support, so it is not chosen and not sent`;
    if (v.declared === 'absent') return `${v.field} is ${v.chosen} (not a field the person chooses in the current description. It is not sent until the person changes it to not chosen)`;
    if (v.chosen === null) return `${v.field} is not chosen (not sent)`;
    if (v.stale) return `${v.field} is ${v.chosen} (not in the vendor's list. It is not sent until the person chooses again)`;
    return `${v.field} is ${v.chosen}`;
  });
  const head = 'Settings the person chooses (only the person chooses them on the external connection screen. The AI does not put these fields in options; the core puts in the chosen values when sending)';
  return [`${head}: ${parts.length ? parts.join(', ') : 'no fields to choose'}`, ...(problems.length ? [`Person settings the vendor stated in a shape it does not support: ${problems.join(' / ')}`] : [])].join('\n');
}
