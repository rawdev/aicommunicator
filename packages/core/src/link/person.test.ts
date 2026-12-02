// 사람이 고르는 연결 설정의 모양(032 32절, link-tools.md 4절). 맨 위 properties 의 칸에 x-aic-chosenBy: "person" 이 붙고, type 이 string
// 이며 enum 이 선택 키이고 required 에 없는 칸만 사람이 고르는 칸이다. 모양이 맞지 않는 칸은 고르지 않지만 표시가 있으므로 AI 도 넣지
// 못한다(marked). 선택 키의 이름은 200자에서 자르고, 맨 위 밖의 표시는 쓰지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTSIDE_CUT } from './outside.ts';
import { markPersonFields, PERSON_LABEL_MAX, personFields, personLine, personOptionViews, personText } from './person.ts';

const project = {
  type: 'string',
  enum: ['p-3f9a1c', 'p-77b02e'],
  'x-aic-chosenBy': 'person',
  'x-aic-labels': { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': 'contents:novel:scratch', 'p-none': '목록에 없는 키' },
  description: 'Where saves go. Unset means the account\'s Main project.',
};

test('personFields: 4.1절 모양의 칸은 고르는 칸이고 선택 키, 이름, 설명을 읽는다. 표시가 없는 칸은 AI 의 칸이다', () => {
  const p = personFields({ type: 'object', properties: { project, summary: { type: 'string', maxLength: 300 } } });
  assert.deepEqual(p.marked, ['project']);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.fields, [
    {
      name: 'project',
      values: ['p-3f9a1c', 'p-77b02e'],
      // 목록에 없는 키의 이름은 쓰지 않는다
      labels: { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': 'contents:novel:scratch' },
      note: "Where saves go. Unset means the account's Main project.",
    },
  ]);
  assert.deepEqual(personFields(undefined), { fields: [], marked: [], problems: [], issues: [], notes: [] });
  assert.deepEqual(personFields({ type: 'object', properties: { style: { type: 'string', enum: ['a'] } } }).marked, []);
});

test('personFields: 모양이 맞지 않는 칸은 고르지 않고 까닭을 적지만 marked 에는 남아 AI 도 넣지 못한다', () => {
  const options = {
    type: 'object',
    properties: {
      free: { type: 'string', 'x-aic-chosenBy': 'person' },
      number: { type: 'integer', enum: [1, 2], 'x-aic-chosenBy': 'person' },
      spaced: { type: 'string', enum: ['two words', 'ok'], 'x-aic-chosenBy': 'person' },
      twice: { type: 'string', enum: ['a', 'a'], 'x-aic-chosenBy': 'person' },
      must: { type: 'string', enum: ['a', 'b'], 'x-aic-chosenBy': 'person' },
      listType: { type: ['string'], enum: ['a'], 'x-aic-chosenBy': 'person' },
      'bad name': { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' },
      other: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'ai' },
    },
    required: ['must'],
  };
  const p = personFields(options);
  assert.deepEqual(p.fields, []);
  assert.deepEqual(p.marked, ['free', 'number', 'spaced', 'twice', 'must', 'listType', 'bad name']);
  const text = p.problems.join('\n');
  assert.match(text, /Field free: there is no enum of choice keys/);
  assert.match(text, /Field number: type is not "string"\. not all enum values are text in the shape of a choice key/);
  assert.match(text, /Field spaced: not all enum values are text in the shape of a choice key/);
  assert.match(text, /Field twice: enum has the same value twice/);
  assert.match(text, /Field must: it is in required/);
  assert.match(text, /Field listType: type is not "string"/);
  // AI 와 사람의 읽기에는 칸 이름 모양이 아닌 이름을 옮기지 않는다. 점검 도구(detail)는 옮긴다
  assert.match(text, /Field \(a field that does not have the shape of a field name\): the field name is not/);
  assert.doesNotMatch(text, /bad name/);
  assert.match(personFields(options, true).problems.join('\n'), /Field bad name: the field name is not/);
  assert.match(text, /x-aic-chosenBy of field other has meaning only as "person"/);
  assert.ok(!p.marked.includes('other'), 'person 이 아닌 값은 표시가 아니다');
  // 사람의 화면은 글 대신 까닭과 값(issues)으로 고른 언어의 글을 만든다(999 4.2절). 차례와 수는 problems 와 같다
  assert.equal(p.issues.length, p.problems.length);
  assert.deepEqual(p.issues.slice(0, 2), [
    { kind: 'bad_field', field: 'free', why: ['no_enum'] },
    { kind: 'bad_field', field: 'number', why: ['type', 'enum_shape'] },
  ]);
  assert.deepEqual(p.issues.find((x) => x.kind === 'bad_field' && x.field === 'must'), { kind: 'bad_field', field: 'must', why: ['required'] });
  assert.deepEqual(p.issues.find((x) => x.kind === 'bad_field' && x.field.startsWith('(')), { kind: 'bad_field', field: '(a field that does not have the shape of a field name)', why: ['name'] });
  assert.deepEqual(p.issues.at(-1), { kind: 'bad_mark_value', field: 'other' });
});

test('personFields: 맨 위 properties 밖의 표시는 쓰지 않고 알린다. 점검 도구에는 자리를 적는다', () => {
  const options = {
    type: 'object',
    'x-aic-chosenBy': 'person',
    properties: {
      nested: { type: 'object', properties: { project: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' } } },
      list: { type: 'array', items: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' } },
    },
  };
  const p = personFields(options);
  assert.deepEqual([p.fields, p.marked], [[], []]);
  assert.deepEqual(p.problems, ['x-aic-chosenBy is put only on fields of the top-level properties. 3 other marks are ignored']);
  assert.deepEqual(p.issues, [{ kind: 'elsewhere', count: 3 }]);
  assert.match(personFields(options, true).problems[0], /\(root\), properties\.nested\.properties\.project, properties\.list\.items$/);
  assert.deepEqual(personFields(options, true).issues, [{ kind: 'elsewhere', count: 3, places: ['(root)', 'properties.nested.properties.project', 'properties.list.items'] }]);
});

test('personFields: 선택 키의 이름은 200자에서 자르고 줄바꿈과 제어 글자는 빈칸이다. 글이 아닌 이름과 객체가 아닌 x-aic-labels 는 쓰지 않고 notes 에 적는다', () => {
  const long = '가'.repeat(PERSON_LABEL_MAX + 5);
  const sep = String.fromCharCode(0x2028);
  const p = personFields({
    type: 'object',
    properties: {
      a: { type: 'string', enum: ['k1', 'k2', 'k3', 'k4'], 'x-aic-chosenBy': 'person', 'x-aic-labels': { k1: long, k2: `둘째\n줄${sep}끝\u0007`, k3: 3, k4: '   ' } },
      b: { type: 'string', enum: ['k1'], 'x-aic-chosenBy': 'person', 'x-aic-labels': ['k1'] },
    },
  });
  assert.equal(p.fields[0].labels.k1, `${'가'.repeat(PERSON_LABEL_MAX)}${OUTSIDE_CUT}`);
  assert.equal(p.fields[0].labels.k2, '둘째 줄 끝');
  assert.ok(!('k3' in p.fields[0].labels) && !('k4' in p.fields[0].labels));
  assert.deepEqual(p.fields[1].labels, {});
  assert.deepEqual(p.problems, []);
  assert.equal(p.notes.length, 3, p.notes.join('\n'));
  assert.equal(personText('  ', 10), null);
});

test('personOptionViews: 고른 값, 고르지 않음, 목록에 없는 값(stale), 지원하지 않는 모양, 설명에 없는 칸을 보인다. 이름과 칸 설명은 사람의 읽기에만 있다', () => {
  const options = { type: 'object', properties: { project, broken: { type: 'string', 'x-aic-chosenBy': 'person' }, other: { ...project, 'x-aic-labels': undefined, description: undefined } } };
  const human = personOptionViews(options, { project: 'p-77b02e', other: 'p-gone', gone: 'x1' }, true);
  assert.deepEqual(human.views, [
    { field: 'project', chosen: 'p-77b02e', values: ['p-3f9a1c', 'p-77b02e'], declared: 'choice', stale: false, labels: { 'p-3f9a1c': 'AiCommunicator', 'p-77b02e': 'contents:novel:scratch' }, note: "Where saves go. Unset means the account's Main project." },
    { field: 'broken', chosen: null, values: [], declared: 'unsupported', stale: false },
    { field: 'other', chosen: 'p-gone', values: ['p-3f9a1c', 'p-77b02e'], declared: 'choice', stale: true, labels: {} },
    { field: 'gone', chosen: 'x1', values: [], declared: 'absent', stale: true },
  ]);
  assert.equal(human.problems.length, 1);
  const ai = personOptionViews(options, { project: 'p-77b02e' }, false);
  assert.ok(ai.views.every((v) => v.labels === undefined && v.note === undefined), JSON.stringify(ai.views));
  assert.equal(ai.views[1].chosen, null);
  // 설명이 없어도 고른 값은 보인다
  assert.deepEqual(personOptionViews(undefined, { project: 'p-1' }, false).views, [{ field: 'project', chosen: 'p-1', values: [], declared: 'absent', stale: true }]);
  assert.deepEqual(personOptionViews(undefined, undefined, true), { views: [], problems: [], issues: [] });
});

test('personLine: AI 에게 가는 한 줄은 칸 이름과 선택 키만 쓰고, 보낼 수 없는 까닭을 적는다. 칸이 없으면 null 이다', () => {
  const options = { type: 'object', properties: { project, style: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' }, broken: { type: 'string', 'x-aic-chosenBy': 'person' } } };
  const v = personOptionViews(options, { project: 'p-gone', gone: 'x1' }, false);
  const line = personLine(v.views, v.problems)!;
  assert.match(line, /^Settings the person chooses \(only the person chooses them on the external connection screen\. The AI does not put these fields in options; the core puts in the chosen values when sending\): /);
  assert.match(line, /project is p-gone \(not in the vendor's list\. It is not sent until the person chooses again\)/);
  assert.match(line, /style is not chosen \(not sent\)/);
  assert.match(line, /broken was stated in a shape the vendor does not support, so it is not chosen and not sent/);
  assert.match(line, /gone is x1 \(not a field the person chooses in the current description/);
  assert.match(line, /\nPerson settings the vendor stated in a shape it does not support: Field broken:/);
  assert.doesNotMatch(line, /AiCommunicator|Where saves go/, '이름과 칸 설명은 AI 의 줄에 없다');
  assert.equal(personLine([], []), null);
});

test('markPersonFields: AI 에게 싣는 options 의 맨 위 칸에 사람이 고르는 칸임을 다시 붙인다', () => {
  const shown = { type: 'object', properties: { project: { type: 'string', enum: ['a'] }, summary: { type: 'string' } } };
  assert.deepEqual(markPersonFields(shown, ['project', 'missing']), {
    type: 'object',
    properties: { project: { type: 'string', enum: ['a'], 'x-aic-chosenBy': 'person' }, summary: { type: 'string' } },
  });
  assert.equal(markPersonFields(shown, []), shown);
});
