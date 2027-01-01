// 명시적으로 이 파일을 실행할 때만 구독 사용량이 든다. npm test에 넣지 않는다.
// npm run build 이후 node --import tsx tests/agent-live.check.mts simple
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { layout } from '../packages/cli/src/paths.ts';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { backgroundRunner, claudeArgs, claudeEnv, emptyFolder, resolveClaude, runFiles } from '../packages/cli/src/background-ai.ts';
import { leaveOrKill } from '../packages/cli/src/background-program.ts';
import { sessionChat } from '../packages/cli/src/bridge.ts';
import { bridgeWakeText } from '../packages/cli/src/bridge-wake.ts';
import type { Routine, RoutineProgress, Worker } from '@aic/protocol/routine';
import { task, makeRoutine } from './agent-fixture.ts';
import { setup } from './e2e/agent-helper.ts';

process.env.AIC_NO_UPDATE_CHECK = '1';
const app = layout(path.resolve(import.meta.dirname, '../packages/cli/dist/bin'));
const simple = (): Routine => {
  const first: Worker = {
    key: 'writer', name: '첫째', part: 'work', about: '입력한 글을 그대로 돌려줍니다.',
    ai: { engine: 'claude', mode: 'background', model: 'haiku' },
  };
  const second: Worker = {
    key: 'reader', name: '둘째', part: 'work', about: '앞 단계에서 받은 글 뒤에 공백 없이 7을 붙입니다.',
    ai: { engine: 'codex', mode: 'background' },
  };
  const plan: Routine = {
    key: 'sample', title: '두 단계 시험', goal: '두 단계를 거쳐 문자열 끝에 숫자를 하나 붙입니다.',
    rules: '인터넷, 파일, 명령을 쓰지 마세요. 각 output은 요구한 값만 짧게 작성하세요.',
    roles: [{ part: 'lead', key: 'lead', name: '진행', about: '순서를 정합니다.' }, first, second],
    vars: [{ name: 'word', type: 'text', first: 'RIVER' }], steps: [], start: { by: 'person' },
  };
  plan.steps = [
    { ...task(plan, first, 'ko'), key: 'copy', uses: ['word'], gives: 'word 변수의 값' },
    { ...task(plan, second, 'ko'), key: 'suffix', uses: ['copy'], gives: '앞 단계의 문자열 뒤에 7을 붙인 값' },
  ];
  return plan;
};
type Session = Awaited<ReturnType<typeof setup>>;
async function start(s: Session) {
  const r = await s.review();
  assert.ok(r.ok);
  const permissions = r.roles.filter((v: { ai: Worker['ai'] }) => v.ai.mode === 'background').map((v: { ai: Worker['ai']; pays: string; role: string; problem: string | null }) => {
    assert.equal(v.ai.mode, 'background');
    assert.equal(v.pays, 'plan', '구독으로 확인된 경우만 시험합니다.');
    assert.ok(!v.problem, v.problem ?? '');
    return { role: v.role, allow: { webSearch: false, webFetch: false } };
  });
  const out = await s.run({ action: 'start', seen: r.seen, permissions });
  assert.ok(out.ok, '시작 실패 ' + out.reason);
}
async function terminal(s: Session) {
  let last = '';
  for (let n = 0; n < 360; n++) {
    const v: RoutineProgress = (await s.run()).view;
    const line = [v.state, v.calls, v.where, v.issue].filter(Boolean).join(' ');
    if (line !== last) console.log(line);
    last = line;
    if (v.state !== 'running' && v.state !== 'waiting') return v;
    await delay(750);
  }
  assert.fail('정해진 시험 시간을 넘겼습니다.');
}
const runner = () => backgroundRunner({ layout: app });
if (process.argv[2] === 'simple') test('백그라운드 Claude Code와 Codex가 앞 단계 결과를 주고받는다', async t => {
  assert.equal(app.mode, 'installed', '먼저 npm run build를 실행하세요.');
  const s = await setup(t, simple(), runner);
  await start(s);
  const v = await terminal(s);
  assert.equal(v.state, 'done');
  assert.ok(v.marks.copy.result === 'RIVER' && v.marks.suffix.result === 'RIVER7');
  assert.ok(v.marks.copy.summary && v.marks.suffix.summary);
});

if (process.argv[2] === 'conditions') test('AI의 판단으로 일찍 종료하고, 중첩 반복에서 최대 도달과 조건 충족, 개선 불가를 구별한다', async t => {
  assert.equal(app.mode, 'installed');
  const d = simple();
  d.roles.pop();
  const writer = d.roles[1] as Worker;
  writer.about = '주어진 글을 확인합니다.';
  d.goal = '주어진 단어만 보고 판단합니다.';
  d.steps = [{
    do: 'if', key: 'early', title: '단어 확인',
    when: { role: writer.key, ask: 'word의 값이 RIVER와 같습니까?', uses: ['word'] },
    then: [{ do: 'end', key: 'empty', why: '같은 단어' }],
    else: [d.steps[0]],
  }];
  const s = await setup(t, d, runner);
  await start(s);
  const early = await terminal(s);
  assert.equal(early.state, 'nothing');
  assert.equal(early.marks.copy.state, 'skipped');
  assert.equal(early.calls, 1);
  const judge = (key: string, name: string, about: string): Worker =>
    ({ ...writer, name, key, about, part: 'loop' });
  const plan = structuredClone(d);
  plan.goal = '입력 글자를 바꿔 보고 조건을 확인합니다.';
  plan.roles.push(
    judge('format', '형식 확인', 'copy 결과가 RIVER이면 다음 바퀴에서 고칠 수 있습니다. 남은 횟수와 관계없이 more를 고르고 copy부터 끝에 7을 붙이라고 하세요. RIVER7이면 done입니다.'),
    judge('fixed', '변경 불가 확인', '항상 BLUE만 나오는 단계입니다. 목표가 불가능하므로 stop을 고릅니다.'),
  );
  plan.vars.push({ name: 'i', type: 'number' });
  plan.steps = [
    { do: 'for', key: 'outer', title: '한 항목', count: 1, laps: 1, as: 'i', inside: [
      { do: 'loop', key: 'change', title: '글자 변경', role: 'format', laps: 1, after: 'stop',
        conditions: [{ key: 'c', text: 'copy 결과가 정확히 RIVER7이다.' }],
        inside: [{ ...task(plan, writer, 'ko'), key: 'copy', uses: ['word'],
          does: '첫 바퀴에는 word 그대로 RIVER를, 수정 요청이 있으면 다음 바퀴에 RIVER7을 출력합니다.' }] },
    ] },
    { do: 'loop', key: 'check', title: '고정된 색', role: 'fixed', laps: 1, after: 'stop',
      conditions: [{ key: 'c', text: 'color 결과가 RED이다.' }],
      inside: [{ ...task(plan, writer, 'ko'), key: 'color', does: '고정된 값 BLUE를 출력합니다.' }] },
  ];
  assert.ok((await s.send('routine.update', { id: s.id, routine: plan })).ok);
  await start(s);
  const boundary = await terminal(s);
  assert.equal(boundary.state, 'limit');
  assert.equal(boundary.marks.change.lap, 1);
  await s.down();
  await s.boot();
  const { revision, view } = await s.run();
  assert.equal(view.values.i, 1);
  assert.equal(view.marks.change.lap, 1);
  assert.ok((await s.run({ action: 'extend', run: view.id, revision, extra: 1, confirmHigh: true })).ok);
  const end = await terminal(s);
  assert.equal(end.state, 'ended');
  assert.equal(end.where, 'check');
  assert.equal(end.marks.change.lap, 2);
  assert.ok(end.marks.copy.result === 'RIVER7');
  assert.equal(end.marks.change.checks?.[0].met, true);
  assert.equal(end.marks.check.checks?.[0].met, false);
});

// 두 Claude Code 세션을 열어 둔다. 창을 여는 OS 동작과 사용자의 연결 문구 전송만 시험 코드가 맡는다.
// 일반 aic bridge를 사용하며 세션 파일과 작업 기록은 사용자 대화에 남기지 않는다.
async function connectChat(s: Session, name: string, link?: string) {
  const id = randomUUID();
  const chat = sessionChat({ CLAUDE_CODE_SESSION_ID: id })!;
  const peer = await s.chat(chat);
  await s.watch(chat);
  const joined = await peer.call('join_work', { document: s.document, name, ...(link ? { routine_link: link } : {}) });
  assert.ok(joined.ok);
  const cmd = resolveClaude();
  assert.ok(cmd);
  const cwd = emptyFolder();
  const mcp = JSON.stringify({ mcpServers: { aic: {
    type: 'stdio', command: process.execPath, args: [...app.nodeArgs, 'bridge', '--no-start', '--data', s.data],
    env: { AIC_URL: '${AIC_URL}', AIC_KEY: '${AIC_KEY}', AIC_WAKE: 'watch', CLAUDE_CODE_SESSION_ID: id },
  } } });
  const args = claudeArgs({ mcp, settings: JSON.stringify(runFiles(app).settings), model: 'haiku', effort: null });
  args[args.indexOf('--allowedTools') + 1] = 'mcp__aic__read_routine_task,mcp__aic__submit_result';
  args.push('--input-format', 'stream-json', '--session-id', id);
  const child = spawn(cmd.command, [...cmd.args, ...args], {
    cwd: cwd.dir, env: claudeEnv(process.env, s.bridgeEnv()), windowsHide: true, detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let closed = false, answers = 0;
  child.on('error', () => { closed = true; });
  child.on('exit', () => { closed = true; });
  child.stdin.on('error', () => { closed = true; });
  const events = createInterface({ input: child.stdout });
  events.on('line', line => {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') {
        if (!event.is_error) answers++;
        else closed = true;
      }
    } catch { /* 시험 기록에 앱의 출력 원문을 남기지 않는다. */ }
  });
  return {
    async respond() {
      for (let i = 0; i < 240; i++) {
        assert.ok(!closed, '시험 대화가 종료됐습니다.');
        const wake = (await s.inbox(chat)).find(w => w.kind === 'routine');
        if (!wake) { await delay(250); continue; }
        const content = bridgeWakeText(wake);
        assert.ok(content);
        const before = answers;
        child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
        for (let j = 0; j < 240 && !closed && answers === before; j++) await delay(250);
        assert.ok(!closed && answers === before + 1, '시험 대화가 응답하지 않았습니다.');
        assert.ok(!(await s.inbox(chat)).some(w => w.kind === 'routine' && w.id === wake.id), '임무를 읽지 않았습니다.');
        return wake.id;
      }
      assert.fail('시험 대화에 임무가 도착하지 않았습니다.');
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, 'close', { signal: AbortSignal.timeout(12000) }).catch(() => {});
        leaveOrKill(child);
        await done;
      }
      cwd.remove();
    },
  };
}

if (process.argv[2] === 'mixed') test('백그라운드와 기존 대화, 새 대화의 세 방식을 두 바퀴 실행한다', async t => {
  assert.equal(app.mode, 'installed');
  const d = makeRoutine('mixed', 'ko');
  d.title = '연결 시험';
  d.goal = '두 단어에 차례로 숫자를 붙입니다. 받은 값만 사용하고 웹, 명령, 파일은 쓰지 않습니다.';
  d.vars[0].first = ['RED', 'BLUE'];
  const group = d.steps[0];
  assert.ok(group.do === 'for');
  group.laps = 2;
  for (const [i, msg] of ['회사 변수의 값을 그대로 복사합니다.', 'find 결과 뒤에 공백 없이 1을 붙입니다.', 'check 결과 뒤에 공백 없이 2를 붙입니다.'].entries()) {
    const step = group.inside[i], role = d.roles[i + 1] as Worker;
    assert.ok(step.do === 'task');
    role.about = step.does = msg;
    step.title = role.name = ['복사', '첫 숫자 추가', '둘째 숫자 추가'][i];
    step.gives = '변환한 문자열만 output에 씁니다.';
    delete role.permissions;
    role.ai.engine = 'claude';
    if (role.ai.mode === 'background') role.ai.model = 'haiku';
  }
  const s = await setup(t, d, runner);
  assert.equal((await s.review()).roles[0].pays, 'plan');
  const existing = await connectChat(s, '대조');
  try {
    const ref = (await s.role('role2')).chats.find((c: { name: string }) => c.name === '대조')?.ref;
    assert.ok(ref);
    assert.ok((await s.act('role2', 'choose', { chat: ref })).ok);
    const fresh = await connectChat(s, '작성', await s.link('role3'));
    try {
      await start(s);
      const ids = new Set<string>();
      for (let i = 0; i < 2; i++) {
        ids.add(await existing.respond());
        ids.add(await fresh.respond());
        console.log('finished lap', i + 1);
      }
      const v = await terminal(s);
      assert.equal(v.state, 'done');
      assert.equal(v.calls, 6);
      assert.equal(ids.size, 4);
      assert.equal(s.opens.length, 1);
      const first = await s.run(undefined, false, '&past=' + v.id + '&step=write&lap=0');
      assert.ok(first.mark.result === 'RED12' && v.marks.write.result === 'BLUE12');
    } finally { await fresh.close(); }
  } finally { await existing.close(); }
});
