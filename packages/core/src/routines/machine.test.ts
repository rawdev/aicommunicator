import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRoutine, flatten, type Routine, type Step } from '@aic/protocol/routine';
import { makeLoop, makeRoutine } from '../../../../tests/agent-fixture.ts';
import { advance, answerStep, machine, parseAnswer, retry, taskData } from './machine.ts';
import { nextContext, priorNote, rememberNote, type LocalContext } from './context.ts';

const work = (key: string, role = 'role1', uses: string[] = []): Extract<Step, { do: 'task' }> =>
  ({ do: 'task', key, role, title: key, does: key, gives: 'text', uses });
const base = (): Routine => ({
  ...makeRoutine('demo', 'en'),
  vars: [{ name: 'n', type: 'number', first: 0 }, { name: 'flag', type: 'yesno' }, { name: 'names', type: 'list' }, { name: 'name', type: 'text' }],
  steps: [],
});
function setup(plan: Routine, context?: LocalContext) {
  assert.deepEqual(checkRoutine(plan).errors, []);
  const run = machine(plan, 'run', 0, context);
  let now = 1;
  const tick = () => {
    while (advance(plan, run, now++)) {
      assert.ok(now < 1000);
      // 전이마다 파일로 내보냈다가 읽어도 유지돼야 한다.
      Object.assign(run, JSON.parse(JSON.stringify(run)));
    }
    return Object.keys(run.jobs);
  };
  const reply = (key: string, answer: unknown) => {
    const step = flatten(plan.steps).find(s => s.key === key)!;
    answerStep(plan, run, key, parseAnswer(plan, step, JSON.stringify(answer)), now++);
    return tick();
  };
  return { run, tick, reply, data: (key: string) => taskData(plan, run, key), resume: (extra?: number) => { retry(plan, run, now++, extra); return tick(); } };
}
const ok = (output: string, sets?: Record<string, unknown>) => ({ status: 'done', output, sets });

test('declared values only, for snapshots, counted laps, early exit and skipped branches', () => {
  const d = base();
  d.steps = [
    { ...work('input'), sets: ['names'] },
    { do: 'for', key: 'each', title: 'each', each: 'names', as: 'name', laps: 2, inside: [
      { do: 'set', key: 'inc', name: 'n', to: { add: 1 } },
      { do: 'set', key: 'append', name: 'names', to: { push: 'extra' } },
      { do: 'if', key: 'if', title: 'if', when: [{ var: 'n', is: '>', to: 1 }, { var: 'names', is: 'has', to: 'b' }],
        then: [{ do: 'end', key: 'early', why: 'nothing' }], else: [work('first', 'role1', ['name', 'input'])] },
    ] },
    work('never'),
  ];
  const a = setup(d);
  assert.deepEqual(a.tick(), ['input']);
  for (const sets of [undefined, { names: 1 }, { other: 'bad' }, { names: [], flag: true }, { names: Array(201).fill('') }])
    assert.throws(() => a.reply('input', ok('result', sets)), /sets/);
  assert.deepEqual(a.reply('input', ok('result', { names: ['a', 'b', 'c'] })), ['first']);
  assert.deepEqual(a.data('first').inputs, { name: 'a', input: 'result' });
  assert.deepEqual(a.reply('first', ok('value')), []);
  const v = a.run.view;
  assert.equal(v.state, 'nothing');
  assert.equal(v.values.n, 2);
  assert.equal(v.marks.never.state, 'skipped');
  assert.equal(v.marks.first.state, 'skipped');
  assert.equal(v.values.name, 'b');
  assert.equal(v.written.n, 'inc');
});

test('parallel work uses a consistent snapshot and joins once, AI questions wait for an answer', () => {
  const d = base();
  d.steps = [
    { do: 'together', key: 'parallel', title: 'pair', inside: [{ ...work('a'), sets: ['n'] }, work('b', 'role2', ['n', 'a'])] },
    { do: 'if', key: 'ask', title: 'check', when: { ask: 'yes?', role: 'role1', uses: ['a', 'b', 'n'] }, then: [work('yes')], else: [work('no')] },
  ];
  const a = setup(d);
  assert.deepEqual(a.tick(), ['a', 'b']);
  assert.deepEqual(a.reply('a', ok('one', { n: 3 })), ['b']);
  assert.deepEqual(a.data('b').inputs, { n: 0, a: null });
  assert.deepEqual(a.reply('b', ok('two')), ['ask']);
  assert.deepEqual(a.data('ask').inputs, { a: 'one', b: 'two', n: 3 });
  assert.throws(() => a.reply('ask', { status: 'done', answer: 'yes' }));
  assert.deepEqual(a.reply('ask', { status: 'done', answer: true, reason: 'yes' }), ['yes']);
  assert.equal(a.run.view.marks.no.state, 'skipped');
  a.reply('yes', ok('ok'));
  assert.equal(a.run.view.state, 'done');
});

function reviewing(after: 'stop' | 'go_on' = 'stop') {
  const d = base();
  const loop = makeLoop(d);
  loop.key = 'again';
  loop.laps = 2;
  loop.after = after;
  loop.inside = [work('start'), work('edit', 'role2', ['start'])];
  d.steps = [loop, work('next')];
  const a = setup(d);
  a.tick();
  a.reply('start', ok('original'));
  a.reply('edit', ok('draft'));
  return a;
}
const judge = (status: string, met = false) => ({ status, checks: [{ key: 'c1', met, reason: 'proof' }], reason: 'summary', from: 'edit', fix: 'fix it' });

test('judge checks all conditions, resumes only from the requested step, can extend a limit', () => {
  const a = reviewing();
  assert.throws(() => a.reply('again', judge('done')), /conditions/);
  assert.throws(() => a.reply('again', { ...judge('more'), from: 'next' }), /direct child/);
  assert.deepEqual(a.reply('again', judge('more')), ['edit']);
  assert.equal(a.data('edit').loops[0].previous, 'draft');
  assert.deepEqual(a.data('edit').inputs, { start: 'original' });
  a.reply('edit', ok('better'));
  a.reply('again', judge('more'));
  assert.equal(a.run.view.state, 'limit');
  assert.deepEqual(a.resume(1), ['edit']);
  assert.equal(a.run.view.marks.again.lap, 3);
  a.reply('edit', ok('done'));
  assert.deepEqual(a.reply('again', judge('done', true)), ['next']);
  a.reply('next', ok('done'));
  assert.equal(a.run.view.state, 'done');
});

test('judge stops without success, or passes unmet conditions as instructed', () => {
  const a = reviewing();
  a.reply('again', judge('stop'));
  assert.equal(a.run.view.state, 'ended');
  const b = reviewing('go_on');
  assert.deepEqual(b.reply('again', judge('stop')), ['next']);
  assert.equal(b.data('next').unmet.again[0].met, false);
  const c = reviewing();
  c.reply('again', judge('more'));
  c.reply('edit', { status: 'stuck', reason: 'unchecked' });
  assert.equal(c.run.view.marks.edit.state, 'stuck');
  c.reply('again', judge('more'));
  assert.deepEqual(c.resume(), ['next']);
});

test('nested for and two judges reset lap counts, retries change request ids', () => {
  const d = base();
  const make = (key: string): Step => ({ ...makeLoop(d), key, inside: [work('inner' + key)] });
  d.steps = [{ do: 'for', key: 'count', title: '2', count: 3, as: 'n', inside: [make('loopA'), make('loopB')], laps: 2 }];
  const a = setup(d);
  a.tick();
  for (let i = 1; i <= 2; i++) {
    for (const key of ['loopA', 'loopB']) {
      const task = 'inner' + key;
      const id = a.run.jobs[task].id;
      assert.equal(a.run.view.marks[key].lap, 1);
      a.reply(task, { status: 'stuck', permission: true, reason: 'denied' });
      assert.equal(a.run.view.state, 'paused');
      a.resume();
      assert.notEqual(a.run.jobs[task].id, id);
      assert.equal(a.run.view.values.n, i);
      a.reply(task, ok('text'));
      a.reply(key, judge('done', true));
    }
  }
  assert.equal(a.run.view.state, 'done');
  assert.equal(a.run.view.marks.count.left, 1);
});

test('A blocked task reports to the judge without passing the error to downstream work', () => {
  const d = base(), l = makeLoop(d);
  l.inside = [
    { do: 'together', title: 'check', key: 'both', inside: [work('a'), work('b', 'role2')] },
    work('save', 'role3', ['a', 'b']),
  ];
  d.steps = [l];
  const a = setup(d);
  assert.deepEqual(a.tick(), ['a', 'b']);
  assert.deepEqual(a.reply('a', { status: 'stuck', reason: 'no evidence' }), ['b']);
  assert.deepEqual(a.reply('b', ok('verified')), [l.key]);
  assert.equal(a.run.view.marks.save.state, 'skipped');
  const judgeInput = a.data(l.key);
  assert.ok('results' in judgeInput);
  assert.equal(judgeInput.results?.find(v => v.key === 'a')?.output, 'no evidence');
  assert.deepEqual(a.reply(l.key, { ...judge('more'), from: 'both' }), ['a', 'b']);
  assert.equal(a.data('a').loops[0].previous, 'no evidence');
  assert.deepEqual(a.reply('b', ok('verified 2')), ['a']);
  assert.deepEqual(a.reply('a', ok('new')), ['save']);
  assert.deepEqual(a.reply('save', ok('output')), [l.key]);
  const next = a.data(l.key);
  assert.ok('previousJudgment' in next);
  assert.equal(next.previousJudgment?.[0].met, false);
  assert.deepEqual(a.reply(l.key, judge('done', true)), []);
  assert.equal(a.run.view.state, 'done');
});

test('역할, 책상과 중첩된 목록 항목 전체가 같은 메모만 다음 실행에 넘긴다', () => {
  const d = base();
  const prefix = '가'.repeat(81);
  const A = prefix + '전자', B = prefix + '기계';
  d.vars[2].first = [A, B];
  d.vars.push({ name: 'regions', type: 'list', first: ['동', '서'] }, { name: 'region', type: 'text' });
  d.steps = [
    work('overall', 'role1', ['names']),
    { do: 'for', key: 'companies', title: '회사', each: 'names', as: 'name', laps: 3, inside: [
      { do: 'for', key: 'branches', title: '지역', each: 'regions', as: 'region', laps: 2, inside: [
        work('find', 'role1', ['name', 'region']), work('write'), work('check', 'role2'),
      ] },
    ] },
  ];
  const a = setup(d);
  a.tick();
  a.reply('overall', { ...ok('overview'), summary: 'two companies' });
  for (const name of [A, B]) for (const region of ['동', '서']) for (const key of ['find', 'write', 'check']) {
    assert.equal(a.data(key).previousWork, undefined);
    a.reply(key, { ...ok('do not reuse'), summary: 'short', handoff: name + region + key });
  }
  assert.equal(a.run.view.state, 'done');
  assert.equal(a.run.context?.notes.length, 13);
  assert.doesNotMatch(JSON.stringify(a.run.view), /전자동find/);
  const changed = structuredClone(d);
  changed.vars[2].first = [B, '새 회사', A];
  changed.vars[4].first = ['서', '동'];
  const worker = changed.roles[1];
  assert.notEqual(worker.part, 'lead');
  if (worker.part !== 'lead') {
    worker.ai = { mode: 'existing', engine: 'codex' };
    delete worker.permissions;
  }
  const saved = { plan: d, context: a.run.context };
  const b = setup(changed, nextContext(changed, saved));
  b.tick();
  assert.equal(b.data('overall').previousWork, undefined);
  b.reply('overall', ok('new'));
  for (const name of [B, '새 회사', A]) for (const region of ['서', '동']) for (const key of ['find', 'write', 'check']) {
    const input = b.data(key);
    assert.equal(input.previousWork?.text, name === '새 회사' ? undefined : name + region + key);
    assert.doesNotMatch(JSON.stringify(input), /do not reuse/);
    b.reply(key, { ...ok('new'), handoff: '' });
  }
  assert.equal(b.run.context?.notes.length, 0);
  assert.equal(a.run.context?.notes.length, 13);
  for (const change of [{ key: 'different' }, { rules: 'new rules' }, { goal: 'new mission' },
    { steps: [work('find')] }, { roles: d.roles.map(r => ({ ...r, about: 'different task' })) }]) {
    assert.deepEqual(nextContext({ ...d, ...change }, saved), { notes: [], kept: {} });
  }
});

test('책상마다 최근 대상 200개를 남긴다. 메모 갱신은 한 자리를 차지한다', () => {
  const d = base();
  const find = work('find'), write = work('write');
  const each: Step = { do: 'for', key: 'each', title: 'each', each: 'names', as: 'name', laps: 1, inside: [find, write] };
  d.steps = [each];
  d.vars[2].first = ['first'];
  const a = setup(d);
  a.tick();
  const record = (step: Step, name: string, text: string) => {
    a.run.frames.each.items = [name];
    rememberNote(a.run, [each, step], text, 100);
  };
  record(write, 'first', 'separate');
  for (let i = 0; i < 200; i++) record(find, String(i), 'note ' + i);
  record(find, '0', 'updated');
  record(find, '200', 'new');
  assert.equal(a.run.context?.notes.length, 201);
  a.run.frames.each.items = ['1'];
  assert.equal(priorNote(a.run, [each, find]), undefined);
  a.run.frames.each.items = ['0'];
  assert.equal(priorNote(a.run, [each, find])?.text, 'updated');
  a.run.frames.each.items = ['first'];
  assert.equal(priorNote(a.run, [each, write])?.text, 'separate');
});

test('메모 길이와 필드를 검사한다. 명시한 요약만 대신 쓰고 보류한 답은 저장하지 않는다', () => {
  const d = base();
  d.steps = [work('one')];
  const first = setup(d);
  first.tick();
  const answer = { ...ok('private result'), summary: 'shared brief' };
  for (const extra of [{ handoff: 'x'.repeat(801) }, { handoff: 2 }, { tag: 'other' }, { previousWork: {} }])
    assert.throws(() => first.reply('one', { ...answer, ...extra }));
  assert.equal(first.run.context?.notes.length, 0);
  first.reply('one', answer);
  const prev = () => nextContext(d, { plan: d, context: first.run.context });
  for (const next of [ok('new output'), { ...answer, handoff: ' ' }]) {
    const a = setup(d, prev());
    a.tick();
    assert.equal(a.data('one').previousWork?.text, 'shared brief');
    assert.doesNotMatch(JSON.stringify(a.data('one')), /private result/);
    a.reply('one', { status: 'stuck', reason: 'unavailable', summary: 'failed' });
    assert.equal(a.run.view.state, 'paused');
    assert.equal(a.run.context?.notes[0].text, 'shared brief');
    a.resume();
    a.reply('one', next);
    assert.deepEqual(a.run.context?.notes, []);
  }
  assert.deepEqual(nextContext(d, { plan: d }), { notes: [], kept: {} });
});

test('완료한 실행에서 keep을 지정한 값만 이어받는다. 도중에 멈춘 실행은 이전 시작 값을 바꾸지 않는다', () => {
  for (const early of [false, true]) {
    const d = base();
    d.vars[0].first = 7;
    for (const v of d.vars) v.keep = true;
    d.vars.push({ name: 'temp', type: 'text', first: 'reset' });
    d.steps = [{ ...work('change'), sets: d.vars.map(v => v.name) }, work('verify')];
    if (early) d.steps.push({ do: 'end', key: 'end', why: 'nothing else' });
    const a = setup(d);
    const values = { n: 0, flag: false, names: ['item'], name: '' };
    a.tick();
    a.reply('change', ok('value', { ...values, temp: 'scratch' }));
    assert.deepEqual(a.run.context?.kept, {});
    a.reply('verify', ok('complete'));
    assert.equal(a.run.view.state, early ? 'nothing' : 'done');
    assert.deepEqual(a.run.context?.kept, values);
    const b = setup(d, nextContext(d, { plan: d, context: a.run.context }));
    assert.deepEqual(b.run.view.values, { ...values, temp: 'reset' });
    b.tick();
    b.reply('change', ok('new', { ...values, n: 42, temp: '' }));
    b.reply('verify', { status: 'stuck', reason: 'failed' });
    assert.equal(b.run.view.values.n, 42);
    assert.equal(nextContext(d, { plan: d, context: b.run.context }).kept.n, 0);
    assert.deepEqual(nextContext({ ...d, rules: 'new' }, { plan: d, context: b.run.context }).kept, {});
  }
});
