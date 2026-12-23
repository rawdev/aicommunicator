// aic bridge 가 스스로 깨우는 대화의 지켜보기 연결과, 사람의 선택을 받을 대화 고르기(turn-taking.md 5절). 시각을 바꿔 끼운다. 실제 코어와 bridge 를
// 지나는 흐름은 packages/cli/src/bridge-wake.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ShowClock } from '../show/show.ts';
import { BRIDGE_GAP_MS, BRIDGE_RETURN_MS, BridgeWatches } from './bridges.ts';

const DOC = 'doc-1';
const [A, B, X] = ['claude:a', 'claude:b', 'codex:x'];

function stage(callers: string[]) {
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
  const b = new BridgeWatches(clock);
  const world = { callers, others: new Map<string, boolean>() };
  b.callers = () => [...world.callers];
  b.others = (_doc, chat) => world.others.get(chat) ?? null;
  const reach: string[] = [];
  const moved: string[] = [];
  b.onReach = (chat) => reach.push(`${chat} ${b.alive(chat)}`);
  b.onMoved = (doc, kind) => moved.push(`${kind} ${doc} ${b.recipient(doc, kind)}`);
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = waits.filter((w) => w.live && w.at <= end).sort((p, q) => p.at - q.at)[0];
      if (!next) break;
      next.live = false;
      t = Math.max(t, next.at);
      next.fn();
    }
    t = end;
  };
  return { b, world, reach, moved, advance, afterStart: () => advance(BRIDGE_RETURN_MS + 1) };
}

test('연결이 하나라도 있으면 살아 있고, 15초 안의 재연결은 끊긴 것이 아니다. 바뀔 때만 한 번씩 알린다', () => {
  const s = stage([]);
  const all = s.b.open('a', null);
  const work = s.b.open('a', DOC);
  assert.deepEqual([s.b.alive('a'), s.b.watches(DOC, 'a'), s.b.watches('doc-2', 'a'), s.b.alive('b')], [true, true, false, false]);
  all();
  work();
  s.advance(BRIDGE_GAP_MS);
  assert.deepEqual([s.b.alive('a'), s.b.watches(DOC, 'a'), s.b.connected('a')], [true, true, false]);
  const again = s.b.open('a', null);
  s.advance(BRIDGE_GAP_MS * 2);
  assert.deepEqual(s.reach, ['a true']);
  assert.deepEqual([s.b.alive('a'), s.b.watches(DOC, 'a')], [true, false], '작업의 연결은 돌아오지 않았다');
  again();
  s.advance(BRIDGE_GAP_MS + 2);
  assert.deepEqual(s.reach, ['a true', 'a false']);
  // 그만둔 것은 기다리지 않는다. 늦게 닫힌 옛 연결은 새 연결을 지우지 않는다
  const old = s.b.open('a', null);
  s.b.forget('a');
  assert.equal(s.b.alive('a'), false);
  s.b.open('a', null);
  old();
  s.advance(BRIDGE_GAP_MS * 2);
  assert.equal(s.b.alive('a'), true);
});

test('가장 나중에 부른 대화가 받고, 정한 뒤에는 다른 대화가 도구를 불러도 바뀌지 않는다. 짧은 재연결에도 그대로다', () => {
  const s = stage([A, B]);
  s.afterStart();
  const a = s.b.open('a', DOC);
  s.b.open('b', DOC);
  s.b.arise(DOC, 'selection');
  s.world.callers = [B, A];
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  a();
  s.advance(BRIDGE_GAP_MS - 1000);
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  s.b.open('a', DOC);
  s.advance(BRIDGE_GAP_MS * 3);
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  assert.deepEqual(s.moved, []);
  // 다음 알림은 그때의 마지막 대화가 받는다
  s.b.arise(DOC, 'selection');
  assert.equal(s.b.recipient(DOC, 'selection'), B);
});

test('받을 대화의 연결이 15초 넘게 없으면 다음 대화로 넘기고 알린다. 대화창이 닫혔으면 곧 넘긴다', () => {
  const s = stage([A, B]);
  s.afterStart();
  const a = s.b.open('a', DOC);
  s.b.open('b', DOC);
  s.b.arise(DOC, 'switch');
  a();
  s.advance(BRIDGE_GAP_MS - 1000);
  assert.deepEqual(s.moved, []);
  s.advance(10_000);
  assert.deepEqual(s.moved, [`switch ${DOC} ${B}`]);
  // 돌아와도 되찾지 않는다
  s.b.open('a', DOC);
  assert.equal(s.b.recipient(DOC, 'switch'), B);

  s.b.arise(DOC, 'selection');
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  s.b.left(A);
  s.b.forget('a');
  assert.equal(s.b.recipient(DOC, 'selection'), B);
});

test('Codex 와 aic watch 의 대화가 가장 나중이면 그 대화의 것이라 bridge 의 대화에 주지 않고, 그 대화가 없어지면 넘긴다', () => {
  const s = stage([X, A]);
  s.afterStart();
  s.b.open('a', DOC);
  s.world.others.set(X, true);
  s.b.arise(DOC, 'selection');
  assert.equal(s.b.recipient(DOC, 'selection'), X);
  s.advance(60_000);
  assert.deepEqual(s.moved, []);
  s.world.others.set(X, false);
  s.advance(5_000);
  assert.deepEqual(s.moved, [`selection ${DOC} ${A}`]);
});

test('코어를 켠 뒤 30초는 돌아오지 않은 대화를 기다린다. 받을 대화가 모두 없어졌으면 그 뒤의 대화들에서 다시 고른다', () => {
  const s = stage([A, B]);
  s.b.open('b', DOC);
  s.b.arise(DOC, 'selection');
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  s.advance(BRIDGE_RETURN_MS + 6_000);
  assert.deepEqual(s.moved, [`selection ${DOC} ${B}`]);
  s.b.left(B);
  s.b.forget('b');
  assert.equal(s.b.recipient(DOC, 'selection'), null);
  s.world.callers = ['claude:c', B, A];
  s.b.open('c', DOC);
  assert.equal(s.b.recipient(DOC, 'selection'), 'claude:c');
});

test('마지막 하나가 없어진 것도 알린다. 받을 대화를 모르는 aic watch 가 다시 읽어야 받는다', () => {
  const s = stage([A]);
  s.afterStart();
  s.b.open('a', DOC);
  s.b.arise(DOC, 'selection');
  s.b.left(A);
  s.b.forget('a');
  s.advance(6_000);
  assert.deepEqual(s.moved, [`selection ${DOC} null`]);
  // 모두 지나친 뒤에는 되풀이해 알리지 않는다
  s.advance(60_000);
  assert.equal(s.moved.length, 1);
});

test('읽는 사이에 넘어가면 다른 대화에도 알리고, 먼저 받을 차례였던 대화를 안다', () => {
  const s = stage([A, B]);
  s.afterStart();
  s.b.open('a', DOC);
  s.b.open('b', DOC);
  assert.equal(s.b.next(DOC), A);
  s.b.arise(DOC, 'selection');
  assert.deepEqual([s.b.worksOf(A), s.b.worksOf(B)], [[DOC], []]);
  s.b.left(A);
  s.b.forget('a');
  assert.equal(s.b.recipient(DOC, 'selection'), B);
  assert.deepEqual(s.moved, []);
  s.advance(0);
  assert.deepEqual(s.moved, [`selection ${DOC} ${B}`]);
  assert.equal(s.b.firstOf(DOC, 'selection'), A);
  assert.deepEqual([s.b.worksOf(A), s.b.worksOf(B)], [[], [DOC]]);
});

test('사람이 바꾸면 이미 넘어간 것도 그때의 차례에서 다시 고른다', () => {
  const s = stage([A, B]);
  s.afterStart();
  s.b.open('a', DOC);
  s.b.open('b', DOC);
  s.b.arise(DOC, 'selection');
  s.world.callers = [B, A];
  assert.equal(s.b.recipient(DOC, 'selection'), A);
  s.b.again(DOC);
  assert.equal(s.b.recipient(DOC, 'selection'), B);
});
