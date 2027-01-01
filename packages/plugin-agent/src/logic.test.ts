import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Description, PlanResult, StateSnapshot } from '@aic/plugin-sdk';
import { checkRoutine, type Routine, type Step, type Worker } from '@aic/protocol/routine';
import { runner } from '../../../tests/conformance/helpers.ts';
import { addRole, makeRoutine, makeLoop, task } from '../../../tests/agent-fixture.ts';
import { selectionFormat } from './selection.ts';

await import(new URL('../build.mjs', import.meta.url).href);
const plugin = runner.load(path.resolve(import.meta.dirname, '..'));
const check = (routine: unknown) => checkRoutine(routine);
const sample = () => makeRoutine('brief', 'ko');
const empty: StateSnapshot = { records: {} };
const call = (s: StateSnapshot, op: string, input: Record<string, unknown>, tempNames: string[] = []) =>
  runner.call(plugin, 'plan', [s, { op, input }, { stepIndex: 1, tempNames }]) as PlanResult;
const state = (routine: Routine): StateSnapshot => ({
  records: { rt1: { type: 'routine', id: 'rt1', owner: 'p1', content: routine } },
});
const room = (d: Routine) => (d.steps[0] as Extract<Step, { do: 'for' }>).inside;
const worker = (d: Routine, i = 1) => d.roles[i] as Worker;

test('복합 루틴의 설계 문법과 실제 플러그인의 예시가 저장되고 다시 읽힌다', () => {
  const desc = runner.call(plugin, 'describe', []) as Description;
  assert.equal(desc.id, 'aic.agent');
  assert.equal(desc.version, plugin.manifest.version);
  assert.deepEqual(
    desc.operations.map((o) => o.op),
    ['routine.add', 'routine.update', 'role.assign', 'routine.remove'],
  );
  for (const routine of [sample(), makeRoutine('brief', 'en'), (desc.operations[0].example as { routine: Routine }).routine]) {
    const add = call(empty, 'routine.add', { routine });
    assert.ok('changes' in add, JSON.stringify(add));
    assert.deepEqual(add.changes[0].after, routine);
    const s = state(routine);
    assert.deepEqual(runner.call(plugin, 'validate', [s, ['rt1']]), []);
    const read = runner.call(plugin, 'project', [s, { target: 'rt1' }, []]) as {
      json: { routines: { routine: Routine }[] };
      text: string;
    };
    assert.deepEqual(read.json.routines[0].routine, routine);
    assert.match(read.text, /AI calls/);
    assert.deepEqual(check(routine).errors, []);
  }
});
test('선택은 현재 설계, 제안, 질문 대상을 구분하고 없어진 요소와 바뀐 버전을 알린다', () => {
  const d = sample();
  const proposal = {
    format: selectionFormat,
    rev: 'v1',
    record: 'rt1',
    items: ['step:find', 'tool:role1:webSearch', 'mode:role1:existing', 'role:role2', 'var:회사', 'step:write'],
  };
  const read = (selection: unknown, s = state(d)) =>
    runner.call(plugin, 'describeSelection', [s, { selection, redrawn: null, current: 'v2' }]) as {
      text: string;
      targets: string[];
      gone: string[];
      error?: string;
    };
  const result = read(proposal);
  assert.deepEqual(result.targets, ['rt1']);
  for (const re of [
    /Changed since/,
    /Step find in perCompany/,
    /proposed webSearch/,
    /not a grant/,
    /Current mode: background/,
    /Preference to consider: existing/,
    /Role role2/,
    /Variable 회사/,
    /Step write/,
  ])
    assert.match(result.text, re);
  assert.deepEqual(d, sample());
  room(d).pop();
  assert.match(read(proposal).text, /step:write  No longer present/);
  assert.deepEqual(read(proposal, empty).gone, ['rt1']);
  assert.match(read({ ...proposal, record: null, items: [] }, empty).text, /empty AI Agents/);
  for (const x of [
    null,
    {},
    { ...proposal, record: '__proto__' },
    { ...proposal, items: [null] },
    { ...proposal, items: Array(101).fill('plan') },
    { ...proposal, items: ['1\ntext'] },
  ]) {
    assert.equal(read(x).error, 'INVALID_INPUT');
  }
});
test('실행 방식은 AI의 명시적인 설계 수정으로 반영하고, 기존 권한 제안과 모델을 잘못 이어받지 않는다', () => {
  const d = sample();
  assert.deepEqual(
    d.roles.slice(1).map((r) => (r as Worker).ai.mode),
    ['background', 'existing', 'new'],
  );
  for (const part of ['work', 'evaluate', 'record', 'loop'] as const) {
    const role = addRole(d, part, 'ko');
    if (part === 'loop')
      d.steps = [
        {
          do: 'loop',
          key: 'judge',
          title: '반복 확인',
          role: role.key,
          inside: d.steps,
          conditions: [{ key: 'enough', text: '출처와 날짜를 확인함' }],
          laps: 2,
          after: 'stop',
        },
      ];
    for (const mode of ['existing', 'new', 'background'] as const) {
      const res = call(state(d), 'role.assign', {
        id: 'rt1',
        role: role.key,
        ai: { mode, engine: 'codex' },
        ...(role.part === 'record' ? { permissions: role.permissions } : {}),
      });
      assert.ok('changes' in res, JSON.stringify(res));
      const next = (res.changes[0].after as Routine).roles.find((x) => x.key === role.key) as Worker;
      assert.deepEqual(next.ai, { mode, engine: 'codex' });
      assert.equal(!!next.permissions?.save, part === 'record');
    }
  }
});
test('진행 AI의 담당 제안은 지정한 역할만 바꾸고 권한이나 대화 번호를 저장할 수 없다', () => {
  const d = sample(),
    s = state(d);
  const res = call(s, 'role.assign', { id: 'rt1', role: 'role1', ai: { mode: 'existing', engine: 'claude' } });
  assert.ok('changes' in res);
  const next = res.changes[0].after as Routine;
  assert.equal(worker(next).permissions, undefined);
  assert.deepEqual(worker(next, 2), worker(d, 2));
  assert.deepEqual(next.steps, d.steps);
  assert.deepEqual(worker(next).ai, { mode: 'existing', engine: 'claude' });
  for (const input of [
    { role: 'lead', ai: { mode: 'existing', engine: 'codex' } },
    { role: 'role1', ai: { mode: 'new', engine: 'codex', chat: 'private' } },
    { role: 'role1', ai: { mode: 'existing', engine: 'claude', model: 'secret' } },
    { role: 'role1', ai: { mode: 'existing', engine: 'claude' }, permissions: {} },
    { role: 'role1', ai: { mode: 'background', engine: 'codex' }, permissions: { save: { reason: 'write', how: 'new' } } },
    { role: 'role1', ai: { mode: 'background', engine: 'codex' }, permissions: { readFolder: { folder: 'x' } } },
    { role: 'role1', ai: { mode: 'background', engine: 'codex' }, allow: { webFetch: true } },
  ])
    assert.ok('error' in call(s, 'role.assign', { id: 'rt1', ...input }), JSON.stringify(input));
  assert.ok('error' in call(s, 'routine.add', { routine: d }));
  assert.ok('error' in call(s, 'routine.update', { id: 'rt1', routine: { ...d, key: 'different' } }));
  assert.ok('error' in call(empty, 'routine.add', { routine: { ...d, goal: '$other' } }, ['$other']));
  const drop = call(s, 'routine.remove', { id: 'rt1' });
  assert.ok('changes' in drop && drop.changes[0].after === null);
});
test('목록의 회사마다 소식을 찾고 글을 쓸 때 바깥 반복의 최대 횟수를 적용한다', () => {
  const d = sample(),
    group = d.steps[0];
  assert.ok(group.do === 'for' && 'each' in group);
  assert.equal(check(d).calls, 30);
  assert.equal(check(d).needsChat, true);
  assert.equal(check(d).high, false);
  room(d).splice(1, 1);
  const writer = room(d)[1];
  assert.equal(writer.do, 'task');
  writer.uses = ['회사', 'find'];
  assert.equal(check(d).calls, 20);
  assert.deepEqual(check(d).errors, []);
  group.laps = 11;
  assert.equal(check(d).high, true);
});
test('반복 판단을 매 바퀴 더하고 조건의 큰 갈래만 합친다. 같은 판단 역할은 반복 하나만 맡는다', () => {
  const d = sample(),
    group = d.steps[0];
  const loop = makeLoop(d);
  assert.equal(loop.do, 'loop');
  loop.conditions[0].text = 'Three sources are included';
  loop.laps = 4;
  loop.inside = [group];
  d.steps = [loop];
  assert.deepEqual(check(d).errors, []);
  assert.equal(check(d).calls, 124);
  assert.equal(check(d).high, true);
  const branch: Step = {
    do: 'if',
    key: 'when',
    title: 'If',
    when: { ask: 'Need a brief?', role: 'role1', uses: [] },
    then: [loop],
    else: [{ do: 'end', key: 'none', why: 'Nothing to do' }],
  };
  d.steps = [branch];
  assert.equal(check(d).calls, 125);
  d.steps.push({ ...loop, key: 'next' });
  assert.match(check(d).errors.join(' '), /judge may own/);
  const s = room({ ...d, steps: [group] })[0];
  if (s.do === 'task') s.role = loop.role;
  assert.match(check(d).errors.join(' '), /eligible/);
});
test('함께 하는 단계는 서로 다른 역할과 변수를 쓰고 동시에 쓰면 안 되는 역할 쌍을 기록한다', () => {
  const d = sample(),
    [a, b] = room(d);
  assert.ok(a.do === 'task' && b.do === 'task');
  d.steps = [{ do: 'together', key: 'parallel', title: 'Together', inside: [a, b] }];
  b.uses = [];
  assert.deepEqual(check(d).parallel, [['role1', 'role2']]);
  assert.deepEqual(check(d).errors, []);
  b.role = a.role;
  a.sets = ['회사'];
  b.sets = ['회사'];
  const out = check(d);
  assert.match(out.errors.join(' '), /share a role/);
  assert.match(out.errors.join(' '), /both change/);
});
test('모든 방식의 기록 역할은 저장만 제안한다. 조건 질문은 일하거나 평가하는 역할에만 맡긴다', () => {
  const d = sample();
  const record = addRole(d, 'record', 'ko');
  d.steps.push(task(d, record, 'ko'));
  for (const mode of ['new', 'background', 'existing'] as const) {
    record.ai = { mode, engine: 'claude' };
    assert.deepEqual(check(d).errors, []);
  }
  const question: Step = {
    do: 'if',
    key: 'if',
    title: 'Check',
    when: { ask: 'A?', role: record.key, uses: [] },
    then: [{ do: 'end', key: 'out', why: 'Done' }],
  };
  d.steps.push(question);
  assert.match(check(d).errors.join(' '), /eligible/);
  const reviewer = addRole(d, 'evaluate', 'en');
  if (!Array.isArray(question.when)) question.when.role = reviewer.key;
  assert.deepEqual(check(d).errors, []);
  record.permissions!.webFetch = { reason: 'web' };
  assert.match(check(d).errors.join(' '), /webFetch/);
  delete record.permissions;
  assert.match(check(d).errors.join(' '), /save proposal/);
});
test('값과 종류, 깊이, 최대 횟수, 없는 입력의 문제를 모두 알리고 없는 결과일 수도 있는 때는 경고한다', () => {
  const d = sample(),
    g = d.steps[0];
  const first = room(d)[0];
  if (first.do === 'task') first.uses.push('write');
  assert.equal(check(d).warnings.length, 1);
  if (first.do === 'task') first.uses.push('missing');
  const wrap = (s: Step, k: string): Step => ({ do: 'for', key: k, count: 2, laps: 5, inside: [s], title: k });
  d.steps = [wrap(wrap(wrap(g, 'one'), 'two'), 'three'), { do: 'set', key: 'bad', name: '회사', to: { add: 1 } }];
  if (g.do === 'for') g.laps = -1;
  d.vars[1].first = 2;
  d.roles.push({ key: 'bad', part: 'lead', name: 'Other', about: 'More' });
  const out = check(d);
  for (const pattern of [/Unknown input/, /three deep/, /number of laps/, /initial value/, /One design lead/])
    assert.match(out.errors.join('\n'), pattern);
  assert.equal(checkRoutine(d, 'ko').errors.length, out.errors.length);
  assert.ok('error' in call(empty, 'routine.add', { routine: d }));
});
test('다음 실행에 넘길 변수는 설계에서 지정할 수 있다', () => {
  const d = sample();
  d.vars[0].keep = true;
  d.vars[1].keep = false;
  assert.deepEqual(check(d).errors, []);
  const add = call(empty, 'routine.add', { routine: d });
  assert.ok('changes' in add);
  assert.deepEqual(add.changes[0].after, d);
});

test('첫 버전에 없는 문법과 잘못된 구조는 입력 오류이며 권한이나 연결을 꾸며 넣지 못한다', () => {
  const d = sample();
  for (const value of [
    null,
    {},
    [],
    { ...d, version: 'version' },
    { ...d, roles: [{ ...d.roles[0], ai: { mode: 'new' } }] },
    { ...d, start: { by: 'timer' } },
    { ...d, vars: d.vars.map((v, i) => i ? v : { ...v, keep: 'yes' }) },
    { ...d, steps: [{ do: 'goto' }] },
    { ...d, steps: [{ do: 'call' }] },
    { ...d, steps: [{ do: 'for', inside: null }] },
    { ...d, steps: [{ do: 'if', when: [null], then: [{ do: 'set' }] }] },
    { ...d, steps: [{ do: 'loop', conditions: [false] }] },
    { ...d, steps: [{ do: 'task', uses: [null] }] },
    { ...d, roles: [null, {}] },
    { ...d, permissions: [true] },
    { ...d, chat: 'a' },
    { ...d, key: 'constructor' },
  ]) {
    assert.ok('error' in call(empty, 'routine.add', { routine: value }), JSON.stringify(value));
  }
});
