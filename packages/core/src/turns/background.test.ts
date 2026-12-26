// 백그라운드 참가자의 실행을 언제 켜고 끄고 다시 켜는가(background.ts)와 파일의 모양. 시계와 켜는 쪽은 가짜다. 실제 접속과 막기는 tests/e2e/turns-background.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShowClock } from '../show/show.ts';
import { BackgroundRuns, RUN_LEAVE_MS, runNote, type BackgroundEnd, type BackgroundRunner, type BackgroundStart, type RunMember } from './background.ts';
import { backgroundPrompt } from './background-text.ts';
import { FileTurnStore } from './store.ts';

const DONE: BackgroundEnd = { cause: null, note: '' };
const tick = () => new Promise((r) => setImmediate(r));

function stage(o: { runner?: Partial<BackgroundRunner> | null } = {}) {
  let now = 1000;
  const waits: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clock: ShowClock = { now: () => now, later: (fn, ms) => { const w = { at: now + ms, fn, live: true }; waits.push(w); return () => { w.live = false; }; } };
  const started: Array<BackgroundStart & { end: (e: BackgroundEnd) => void }> = [];
  const stopped: string[] = [];
  const ended: string[] = [];
  const failed: string[] = [];
  const reached: string[] = [];
  const member: RunMember = {
    document: 'doc-1', exchange: 'turn-1', chat: 'run:a', engine: 'claude', at: 1, waits: false, failed: false, again: false, folder: null, account: 'x',
    turn: { exchange: 'turn-1', give: 1, wake: 1, round: 1, rounds: 2, role: 'member', name: '검토', posts: [] },
  };
  const members = [member];
  const runner: BackgroundRunner = {
    status: async () => [{ engine: 'claude', app: 'Claude Code', ready: true, why: null, pays: 'plan', account: 'x' }],
    start: (b, end) => void started.push({ ...b, end }),
    stop: (id) => { stopped.push(id); started.find((r) => r.id === id)!.end(DONE); },
    stopAll: async () => undefined,
    ...o.runner,
  };
  const runs = new BackgroundRuns({
    runner: o.runner === null ? null : runner,
    turns: {
      runMembers: () => members.map((m) => ({ ...m })),
      runStarted: () => undefined,
      settled: (_, then) => void setImmediate(then),
      runFailed: (_, chat, at, cause, note) => { members.find((m) => m.chat === chat)!.failed = true; failed.push([at, cause, note].join(' ').trim()); },
    },
    url: () => 'http://127.0.0.1:1/mcp',
    ended: (id) => ended.push(id),
    changed: () => undefined,
    reached: () => reached.push('x'),
    clock,
  });
  const advance = (ms: number) => {
    now += ms;
    for (const w of waits) if (w.live && w.at <= now) { w.live = false; w.fn(); }
  };
  return { runs, member, members, started, stopped, ended, failed, reached, advance };
}

test('알림이 여러 번 와도 하나만 켜고, 코어가 준비되기 전에는 켜지 않는다. 표는 실행마다 새것이고 끝나면 없다', async () => {
  const s = stage();
  s.runs.sync();
  assert.equal(s.started.length, 0);
  s.runs.begin();
  for (let i = 0; i < 5; i += 1) s.runs.sync();
  assert.equal(s.started.length, 1);
  const first = s.started[0];
  assert.deepEqual([s.runs.byTicket(first.ticket)?.id, s.runs.byTicket('no'), s.runs.byTicket('')], [first.id, null, null]);
  assert.deepEqual([s.runs.since('run:a', 1), s.runs.since('run:a', 2)], [1000, null]);
  first.end(DONE);
  first.end(DONE);
  await tick();
  await tick();
  assert.equal(s.started.length, 2, '첫 실패에는 한 번 더 켠다');
  assert.equal(s.runs.byTicket(first.ticket), null);
  assert.notEqual(first.ticket, s.started[1].ticket);
  assert.deepEqual(s.ended, [first.id]);
});

test('실패: 두 번이면 멈추고, 한도와 로그인 같은 까닭은 한 번에 멈춘다. 지우면 다시 두 번이다', async () => {
  const s = stage();
  s.runs.begin();
  const end = async (e: BackgroundEnd) => { s.started.at(-1)!.end(e); await tick(); await tick(); };
  await end({ cause: 'other', note: '첫째' });
  await end({ cause: null, note: '둘째\u0007\n줄' });
  assert.deepEqual([s.started.length, s.failed], [2, ['1 other 둘째 줄']]);
  s.runs.sync();
  assert.equal(s.started.length, 2, '멈춘 뒤에는 켜지 않는다');
  s.member.failed = false;
  s.runs.sync();
  await end({ cause: 'other', note: '' });
  assert.equal(s.started.length, 4, '다시 하기는 처음부터 두 번이다');
  await end(DONE);
  assert.equal(s.failed.length, 2);
  for (const cause of ['limit', 'login', 'account', 'missing'] as const) {
    s.member.failed = false;
    s.runs.sync();
    const count: number = s.started.length;
    await end({ cause, note: '' });
    assert.deepEqual([s.started.length, s.failed.at(-1)], [count, `1 ${cause}`]);
  }
  assert.equal(runNote('a'.repeat(400)).length, 300);
});

test('실행이 끝나고 저장 중인 답을 처리하는 사이에 알림이 와도 새로 켜지 않는다. 한도면 하나, 다른 까닭이면 둘이 끝이다', async () => {
  for (const [cause, most] of [['limit', 1], ['other', 2]] as const) {
    const s = stage();
    s.runs.begin();
    for (let i = 0; i < most; i += 1) {
      s.started[i].end({ cause, note: '' });
      await Promise.resolve();
      assert.equal(s.ended.length, i + 1, '끝난 것을 알았고 아직 까닭을 보지 않았다');
      s.runs.sync();
      assert.equal(s.started.length, i + 1);
      await tick();
      await tick();
    }
    assert.deepEqual([s.started.length, s.stopped, s.failed], [most, [], [`1 ${cause}`]]);
  }
});

test('켤 수 있는지나 값을 내는 방법이 바뀔 때만 알린다. 목록은 로그인을 보는 동안 기다리지 않고 답한다', async () => {
  let done!: () => void;
  const gate = new Promise<void>((r) => (done = r));
  const now = { engine: 'claude' as const, app: 'Claude Code' as const, ready: false, why: 'signed_out' as 'signed_out' | null, pays: 'unknown' as 'unknown' | 'plan' | 'key', account: null };
  const s = stage({ runner: { status: async () => { await gate; return [{ ...now }]; } } });
  assert.deepEqual(s.runs.choices(), [{ engine: 'claude', app: 'Claude Code', ready: false, why: 'checking', pays: 'unknown' }]);
  assert.deepEqual([s.runs.unreachable(), s.runs.pays()], [null, null]);
  done();
  await tick();
  assert.deepEqual([s.runs.unreachable(), s.reached.length], ['background_signed_out', 1]);
  Object.assign(now, { ready: true, why: null, pays: 'plan' });
  assert.equal(s.runs.choices()[0].why, 'signed_out', '앞에 본 것을 준다');
  await tick();
  assert.deepEqual([s.runs.choices()[0].ready, s.runs.unreachable(), s.runs.pays(), s.reached.length], [true, null, 'plan', 2]);
  await s.runs.status();
  assert.equal(s.reached.length, 2, '그대로면 알리지 않는다');
  Object.assign(now, { ready: false, why: 'signed_out', pays: 'unknown' });
  await s.runs.status();
  assert.equal(s.runs.pays(), 'plan', '로그인이 없는 동안에는 앞의 것이다');
  Object.assign(now, { ready: true, why: null, pays: 'key' });
  // 실행이 끝나면 켜는 쪽이 본 것을 다시 읽는다
  s.runs.begin();
  s.started[0].end({ cause: 'account', note: '' });
  await tick();
  await tick();
  assert.deepEqual([s.runs.pays(), s.reached.length], ['key', 4]);
});

test('커서 때문에 거절된 실행은 실패의 수에 넣지 않는다. 끝나기 앞에 커서가 비어도, 뒤에 비어도 다시 켠다', async () => {
  for (const before of [true, false]) {
    const s = stage();
    s.runs.begin();
    for (let i = 1; i <= 4; i += 1) {
      s.member.waits = true;
      s.runs.sync();
      if (before) s.member.waits = false;
      if (before) s.runs.sync();
      assert.equal(s.started.length, i, '도는 것이 있으면 새로 켜지 않는다');
      s.started.at(-1)!.end(DONE);
      await tick();
      await tick();
      if (!before) {
        assert.equal(s.started.length, i, '커서가 빌 때까지 켜지 않는다');
        s.member.waits = false;
        s.runs.sync();
      }
      assert.equal(s.started.length, i + 1);
    }
    assert.deepEqual(s.failed, []);
  }
});

test('답을 저장한 실행은 스스로 끝나게 두고, 오래 남거나 다음 차례가 오면 끈다. 토론에서 빠지면 바로 끈다', async () => {
  const s = stage();
  s.runs.begin();
  s.member.at = null;
  s.runs.sync();
  assert.deepEqual(s.stopped, []);
  s.advance(RUN_LEAVE_MS);
  assert.deepEqual(s.stopped, [s.started[0].id]);
  s.member.at = 2;
  s.runs.sync();
  s.member.at = null;
  s.runs.sync();
  s.member.at = 3;
  s.runs.sync();
  assert.deepEqual([s.stopped.length, s.started.length], [2, 3], '앞의 것을 끄고 새로 켠다');
  s.advance(RUN_LEAVE_MS);
  assert.equal(s.stopped.length, 2, '앞 실행의 시계가 새 실행을 끄지 않는다');
  s.members.length = 0;
  s.runs.sync();
  assert.equal(s.stopped.length, 3);
  await tick();
  await tick();
  assert.deepEqual(s.failed, []);
});

test('코어를 닫으면 모두 끄고 다시 켜지 않는다. 켜는 쪽이 없거나 오류를 내도 토론이 멈춘 까닭이 남는다', async () => {
  const s = stage();
  s.runs.begin();
  await s.runs.close();
  s.runs.sync();
  await tick();
  assert.deepEqual([s.stopped.length, s.started.length, s.failed.length], [1, 1, 0]);
  const none = stage({ runner: null });
  assert.equal(none.runs.unreachable(), 'background_missing');
  assert.deepEqual(none.runs.choices(), []);
  none.runs.begin();
  assert.deepEqual(none.failed, ['1 missing']);
  const broken = stage({ runner: { start: () => { throw new Error('/secret/path'); }, status: async () => { throw new Error('x'); } } });
  broken.runs.begin();
  for (let i = 0; i < 6; i += 1) await tick();
  assert.deepEqual(broken.failed, ['1 other The program could not be started']);
  assert.deepEqual(broken.runs.choices(), [{ engine: 'claude', app: 'Claude Code', ready: false, why: 'unchecked', pays: 'unknown' }]);
  assert.equal(broken.runs.unreachable(), 'background_unchecked');
});

test('실행의 첫 글: 폴더와 다시 켠 것을 알리고, 대화창과 aic watch 의 말이 없다', () => {
  const { turn } = stage().member;
  const none = backgroundPrompt('doc-1', turn!, { folder: null, again: false });
  assert.match(none, /cannot read any files/);
  assert.match(none, /describe_document/);
  assert.match(none, /apply_operation/);
  const again = backgroundPrompt('doc-1', turn!, { folder: 'C:/work', again: true });
  assert.ok(again.includes('C:/work'));
  assert.match(again, /ended without saving/);
  for (const t of [none, again]) assert.doesNotMatch(t, /aic watch|start_work|chat before|[—·]/);
});

test('파일: 백그라운드의 칸을 다시 읽고, 모르는 옛 모양도 읽고, 틀린 칸만 버린다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-run-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'turns.json');
  const party = { app: 'claude-code', turn: null, tellEnd: false };
  const old = {
    id: 'turn-1', storage: 'Default', document: 'doc-1', documentCreatedAt: '2026-12-23T00:00:00.000Z', topic: '주제', rounds: 2, state: 'waiting', reason: null, askedAt: 1, startedAt: null, endedAt: null,
    give: 0, first: ['검토'], givenTo: [], givenRevision: null, lastRevision: 'h1', post: null, answers: [], requests: [],
    control: { ...party, name: 'Claude Code', chat: 'claude:c0' },
    members: [{ ...party, chat: null, name: '검토', code: 'abc234', answers: 0, agree: null, answeredGive: 0, dropped: null }],
  };
  const read = (e: unknown) => {
    fs.writeFileSync(file, JSON.stringify({ format: 'aic-turns/1', exchanges: [e] }));
    return new FileTurnStore(file).read();
  };
  const plain = read(old);
  if (plain.length === 0) assert.fail('옛 모양을 읽지 못했다');
  assert.deepEqual([plain[0].folder, plain[0].background, plain[0].members[0].run], [undefined, undefined, undefined]);
  const run = { engine: 'claude', starts: 2, at: 5, failed: 'limit', note: '한도' };
  const with_ = (r: unknown, more = {}) => ({ ...old, folder: 'C:/work', background: { account: 'x', pays: 'plan' }, members: [{ ...old.members[0], chat: 'run:a', run: r }], ...more });
  const [good] = read(with_(run));
  assert.deepEqual([good.folder, good.background, good.members[0].run], ['C:/work', { account: 'x', pays: 'plan' }, run]);
  const [bad] = read(with_({ ...run, failed: 'x' }, { folder: 5, background: { account: 1 } }));
  assert.deepEqual([bad.folder, bad.background, bad.members[0].run, bad.members[0].chat], [undefined, undefined, undefined, 'run:a']);
});
