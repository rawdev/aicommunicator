// 시작 창에서 고른 대화에 넣을 시작하는 말의 규칙(start-app.md 5절). 시각을 바꿔 끼운다. 실제 bridge 를 지나는 흐름은 packages/cli/src/bridge-wake.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ShowClock } from '../show/show.ts';
import { LAUNCH_KEEP_MS, LAUNCH_REPEAT_MS, LaunchNotices, type CodexSent } from './notices.ts';

const A = 'claude:a';
const X = 'codex:x';

function stage() {
  let t = 1_000_000;
  const waits: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clock: ShowClock = {
    now: () => t,
    later: (fn, ms) => {
      const w = { at: t + ms, fn, live: true };
      waits.push(w);
      return () => { w.live = false; };
    },
  };
  const n = new LaunchNotices(clock);
  const world = { reachable: true, told: 0 };
  n.reachable = () => world.reachable;
  n.tell = () => { world.told += 1; };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = waits.filter((w) => w.live && w.at <= end).sort((p, q) => p.at - q.at)[0];
      if (!next) break;
      next.live = false;
      t = Math.max(t, next.at);
      next.fn();
    }
    t = end;
    await new Promise((r) => setImmediate(r));
  };
  return { n, world, advance };
}

test('넣기 전에 두 번 누르면 하나이고, 넣은 뒤에는 start_work 를 불러도 1분 동안 같은 것을 더 넣지 않는다. 다른 작업의 것은 새 것이다', async () => {
  const s = stage();
  const [one, two] = [s.n.ask(A), s.n.ask(A)];
  const first = s.n.waiting(A)!;
  s.n.delivered(A, first.id);
  assert.deepEqual(await Promise.all([one, two]), ['sent', 'sent']);
  assert.equal(s.n.waiting(A), null, '넣은 것은 다시 주지 않는다');
  assert.equal(await s.n.ask(A), 'already', '대화가 움직이기 전이다');
  s.n.started(A);
  assert.equal(await s.n.ask(A), 'already', '빠른 대화는 1초 안에 시작한다. 두 번 누른 것이 두 번 들어가지 않는다');
  const again = s.n.ask(A, 'doc-1');
  const second = s.n.waiting(A)!;
  assert.notEqual(second.id, first.id);
  assert.equal(second.document, 'doc-1');
  s.n.delivered(A, first.id);
  assert.ok(s.n.waiting(A), '앞의 것의 알림은 새 것을 지우지 않는다');
  s.n.delivered(A, second.id);
  assert.equal(await again, 'sent');
  await s.advance(LAUNCH_REPEAT_MS);
  void s.n.ask(A, 'doc-1');
  assert.ok(s.n.waiting(A), '도구를 부르지 않아도 1분 뒤에는 다시 넣는다');
});

test('넣지 못한 것은 10분 뒤에 없어지고, 그때까지 다시 읽게 한다', async () => {
  const s = stage();
  const asked = s.n.ask(A);
  await s.advance(10_000);
  assert.equal(await asked, 'waiting');
  assert.ok(s.world.told > 2);
  await s.advance(LAUNCH_KEEP_MS - 10_001);
  assert.ok(s.n.waiting(A));
  await s.advance(1);
  assert.equal(s.n.waiting(A), null);
  await s.advance(5_000);
  const { told } = s.world;
  await s.advance(60_000);
  assert.equal(s.world.told, told, '남은 것이 없으면 알리지 않는다');
});

test('넣었다는 알림보다 start_work 가 먼저 오면 시작한 것으로 답하고, 곧바로 다시 눌러도 넣지 않는다', async () => {
  const s = stage();
  const asked = s.n.ask(A);
  s.n.started(A);
  assert.equal(s.n.waiting(A), null);
  assert.equal(await asked, 'started');
  assert.equal(await s.n.ask(A), 'already');
  assert.equal(s.n.waiting(A), null);
  await s.advance(LAUNCH_REPEAT_MS);
  void s.n.ask(A);
  assert.ok(s.n.waiting(A), '1분 뒤에는 다시 넣는다');
});

test('닿을 수 없는 대화에는 넣지 않고 남겨 두지도 않는다', async () => {
  const s = stage();
  s.world.reachable = false;
  assert.equal(await s.n.ask(A), 'not_sent');
  s.world.reachable = true;
  const asked = s.n.ask(A);
  s.world.reachable = false;
  await s.advance(10_000);
  assert.equal(await asked, 'not_sent');
  assert.equal(s.n.waiting(A), null);
});

test('Codex 에는 동시에 두 번 눌러도 한 번 넣고, 확실하지 않은 것은 다음에 다시 넣을 수 있다', async () => {
  const s = stage();
  let puts = 0;
  let next: CodexSent = 'unsure';
  const put = async () => { puts += 1; await new Promise((r) => setImmediate(r)); return next; };
  assert.deepEqual(await Promise.all([s.n.send(X, undefined, put), s.n.send(X, undefined, put)]), ['unsure', 'unsure']);
  assert.equal(puts, 1);
  next = 'sent';
  assert.equal(await s.n.send(X, undefined, put), 'sent');
  assert.equal(await s.n.send(X, undefined, put), 'already');
  assert.equal(puts, 2);
  s.n.started(X);
  assert.equal(await s.n.send(X, undefined, put), 'already');
  assert.equal(puts, 2);
  await s.advance(LAUNCH_REPEAT_MS);
  assert.equal(await s.n.send(X, undefined, put), 'sent');
  assert.equal(puts, 3);
});

test('Codex 의 대화에 먼저 들어갈 알림이 있으면 기다렸다가 한 번 넣는다', async () => {
  const s = stage();
  let held = true;
  let puts = 0;
  let next: CodexSent = 'queued';
  s.n.held = () => held;
  const put = async () => { puts += 1; return next; };
  const slow = s.n.send(X, undefined, put);
  await s.advance(10_000);
  assert.deepEqual([await slow, puts], ['waiting', 0]);
  const again = s.n.send(X, undefined, put);
  held = false;
  await s.advance(3_000);
  assert.deepEqual([await again, puts], ['queued', 1]);
  await s.advance(10_000);
  assert.equal(puts, 1, '한 번만 넣는다');

  await s.advance(LAUNCH_REPEAT_MS);
  held = true;
  next = 'not_sent';
  const failed = s.n.send(X, undefined, put);
  held = false;
  await s.advance(3_000);
  assert.deepEqual([await failed, puts], ['not_sent', 2]);
  await s.advance(10_000);
  assert.equal(puts, 2, '넣지 못한 것을 스스로 다시 넣지 않는다');

  held = true;
  void s.n.send(X, undefined, put);
  s.n.started(X);
  held = false;
  await s.advance(10_000);
  assert.equal(puts, 2, '그사이 스스로 시작한 대화에는 넣지 않는다');
});
