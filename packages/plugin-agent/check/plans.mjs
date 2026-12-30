// 시험과 확인이 함께 쓰는 지어낸 계획과, 코어가 주는 ctx 를 흉내 내어 계획을 처음부터 돌리는 함수. 이름과 데이터는 모두 지어낸 것이다.
// screen.test.ts, check/screen.check.mjs, check/sample.make.mjs 가 쓴다. 실제 코어의 차례를 지나는 흐름은 tests/e2e/agent.test.ts 가 본다.

export const LEAD = { kind: 'ai', name: 'Claude Code', app: 'Claude Code' };
export const PERSON = { kind: 'human', name: 'Person' };
export const member = (name, app = 'Codex') => ({ kind: 'ai', name, app });

/** 글만 쓰는 계획. 쓰는 단계, 함께 하는 두 확인, 마지막 평가. */
export const textPlan = (more = {}) => ({
  title: 'Launch note for the Tidewater app',
  goal: 'A launch note of about 300 words that a new user understands, with every number checked.',
  rules: 'Write plain English. Use only the facts in the brief.',
  roles: [
    { name: 'Lead', about: 'Leads the plan and writes the conclusion.', part: 'lead' },
    { name: 'Writer', about: 'Writes the note.', part: 'work' },
    { name: 'Critic', about: 'Reads it as a new user.', part: 'work' },
    { name: 'Judge', about: 'Checks facts and the goal.', part: 'evaluate' },
  ],
  steps: [
    { key: 'draft', role: 'Writer', kind: 'write', title: 'Write the note', gets: 'The brief', gives: 'The note', done: 'About 300 words, all facts from the brief' },
    { key: 'review', role: 'Critic', kind: 'check', title: 'Read as a new user', gets: 'The note', gives: 'Passed or what is unclear', done: 'Every paragraph is read', needs: ['draft'], back: { to: 'draft', times: 1 } },
    { key: 'facts', role: 'Judge', kind: 'check', title: 'Check the numbers', gets: 'The note and the brief', gives: 'Each number with passed or wrong', done: 'Every number is compared', needs: ['draft'] },
    { key: 'final', role: 'Judge', kind: 'check', title: 'Final evaluation', gets: 'The note and the checks', gives: 'Passed or what to fix', done: 'Every done condition is checked', needs: ['review', 'facts'], back: { to: 'draft', times: 1 } },
  ],
  ...more,
});

/** 파일을 고치는 계획. 진행하는 AI 의 단계, 만드는 단계, 시험, 마지막 평가. */
export const makePlan = (more = {}) => ({
  title: 'Fix the date parser of Ledgerly',
  goal: 'Dates like 2031-1-5 parse, and npm test passes.',
  roles: [
    { name: 'Lead', about: 'Leads the plan.', part: 'lead' },
    { name: 'Maker', about: 'Changes the code.', part: 'work' },
    { name: 'Tester', about: 'Runs the tests.', part: 'work' },
    { name: 'Review', about: 'Checks the change against the goal.', part: 'evaluate' },
  ],
  steps: [
    { key: 'plan', role: 'Lead', kind: 'write', title: 'Pick the cases', gets: 'The bug report', gives: 'The list of date cases', done: 'Each case has an expected result' },
    { key: 'fix', role: 'Maker', kind: 'make', title: 'Fix the parser', gets: 'The cases', gives: 'The change', done: 'The cases parse', needs: ['plan'] },
    { key: 'test', role: 'Tester', kind: 'check', title: 'Run the tests', gets: 'The change', gives: 'Test results', done: 'npm test passes', needs: ['fix'] },
    { key: 'final', role: 'Review', kind: 'check', title: 'Final review', gets: 'The change and results', gives: 'Passed or what to fix', done: 'Every case and condition is checked', needs: ['test'], back: { to: 'fix', times: 1 } },
  ],
  ...more,
});

/** 읽기의 Next 줄에서 ask 에 보낼 값을 꺼낸다. */
export function askOf(text) {
  const line = /^Next: .*$/m.exec(text)?.[0] ?? '';
  const m = /and turn (\{.*\})$/.exec(line);
  if (!m) throw new Error(`Next 줄에 ask 가 없다: ${line}`);
  const json = m[1].replace('"topic": "<one line>", "words": [<what your user said>], ', '').replace(/, "make": \{ "folder": "<full path>", "commands": \[<allowed commands>\] \}/, '');
  const v = JSON.parse(json);
  return { do: 'ask', members: v.members, to: v.to ?? [], rounds: v.rounds, jobs: v.jobs, hold: v.hold };
}
