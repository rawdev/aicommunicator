// 같은 대화를 연 창 가운데 누가 그 대화인지(turn-taking.md 4절).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowOf } from '../host/start-guide.ts';
import { BRIDGE_GAP_MS } from './bridges.ts';
import { ChatWindows } from './windows.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const CHAT = uuid(0);
const win = (n: number, at: number) => ({ own: uuid(n), at });

test('열려 있는 창 가운데 가장 나중에 켜진 창이 그 대화이고 앞의 창은 자기 번호다. 어느 차례로 붙어도 같다', () => {
  const [a, b, c] = [win(1, 100), win(2, 200), win(3, 200)];
  for (const order of [[a, b, c], [c, b, a], [b, a, c], [c, a, b]]) {
    const w = new ChatWindows();
    for (const x of order) w.resolve(CHAT, x);
    assert.deepEqual([a, b, c].map((x) => w.resolve(CHAT, x)), [a.own, b.own, CHAT], JSON.stringify(order));
  }
});

test('이어받을 때만 한 번 알리고 앞 창의 번호를 준다. 창을 알리지 않는 옛 bridge 는 그대로다', () => {
  const w = new ChatWindows();
  const seen: unknown[] = [];
  w.onTaken = (chat, now, before) => seen.push([chat, now.at, before]);
  assert.equal(w.resolve(CHAT, null), CHAT);
  w.resolve(CHAT, win(1, 100));
  w.resolve(CHAT, win(1, 100));
  w.resolve(CHAT, win(2, 200));
  w.resolve(CHAT, win(1, 100));
  assert.deepEqual(seen, [[CHAT, 100, null], [CHAT, 200, uuid(1)]]);
});

/** 창의 연결과 시각을 바꿔 끼우는 무대. */
function stage() {
  const s = { now: 1_000_000, open: new Set<string>(), waits: new Set<string>(), taken: [] as unknown[] };
  const w = new ChatWindows(() => s.now);
  w.connected = (own) => s.open.has(own);
  w.waits = (own) => s.waits.has(own);
  w.onTaken = (_, now, before, again) => s.taken.push([now.own, before, again]);
  const on = (x: { own: string; at: number }) => { s.open.add(x.own); return w.resolve(CHAT, x); };
  const off = (x: { own: string }) => { s.open.delete(x.own); w.touch(x.own); };
  return Object.assign(s, { w, on, off });
}

test('나중 창이 닫혀 재연결 시간이 지나면 열려 있는 앞 창이 번호를 되찾는다. 잠깐 끊긴 것이면 그대로다', () => {
  const s = stage();
  const [a, b, c] = [win(1, 100), win(2, 200), win(3, 300)];
  for (const x of [a, b, c]) s.on(x);
  assert.equal(s.w.displacedFrom(a.own), CHAT);
  s.off(c);
  s.now += BRIDGE_GAP_MS;
  s.w.settle();
  assert.equal(s.on(b), b.own, '아직 돌아올 수 있다');
  s.now += 1;
  s.w.settle();
  assert.deepEqual(s.taken.at(-1), [b.own, c.own, true], '열려 있는 것 가운데 나중 것이다');
  assert.deepEqual([s.on(a), s.on(b), s.w.displacedFrom(b.own)], [a.own, CHAT, null]);
  s.w.settle();
  assert.equal(s.taken.length, 4);
});

test('번호를 되찾으면서 닫힌 창의 남은 연결을 끊어도 그 창에 번호를 다시 넘기지 않는다. 살아 있던 창이면 다음 요청 때 되찾는다', () => {
  // 요청으로 되찾을 때와 시간이 지나 되찾을 때
  for (const back of [(s: ReturnType<typeof stage>, x: { own: string; at: number }) => void s.on(x), (s: ReturnType<typeof stage>) => s.w.settle()]) {
    const s = stage();
    const [a, b] = [win(1, 100), win(2, 200)];
    for (const x of [a, b]) s.on(x);
    s.off(b);
    s.now += BRIDGE_GAP_MS + 1;
    // 서버는 번호를 넘기면서 앞의 주인이던 창의 연결을 끊고, 그때 touch 가 온다
    const taken = s.w.onTaken;
    s.w.onTaken = (chat, now, before, again) => { taken(chat, now, before, again); if (before) s.w.touch(before); };
    back(s, a);
    const count = s.taken.length;
    s.w.settle();
    assert.equal(s.on(a), CHAT);
    assert.equal(s.taken.length, count, '번호가 다시 오가지 않는다');
    assert.equal(s.on(b), CHAT);
    assert.equal(s.on(a), a.own);
  }
});

test('켜진 때는 열려 있는 창끼리만 견준다. 시계가 뒤로 간 뒤에 다시 연 창도 닫힌 창에 밀리지 않는다', () => {
  const s = stage();
  s.on(win(1, 500));
  s.off(win(1, 500));
  s.now += BRIDGE_GAP_MS + 1;
  assert.equal(s.on(win(2, 100)), CHAT);
});

test('코어를 다시 켠 뒤, 자기 번호로 하던 일이 있는 창은 나중 창을 기다렸다가 오지 않으면 번호를 잇는다', () => {
  const s = stage();
  const [a, b] = [win(1, 100), win(2, 200)];
  s.waits.add(a.own);
  assert.equal(s.on(a), a.own);
  s.w.settle();
  assert.equal(s.on(a), a.own);
  assert.equal(s.on(b), CHAT);
  assert.deepEqual(s.taken, [[b.own, null, false]]);
  const t = stage();
  t.waits.add(a.own);
  t.on(a);
  t.waits.clear();
  t.w.settle();
  assert.deepEqual([t.on(a), t.taken], [CHAT, [[a.own, null, true]]]);
});

test('머리글의 모양이 다르면 받지 않는다', () => {
  assert.deepEqual(windowOf(`${uuid(1)}.123`), win(1, 123));
  for (const bad of [undefined, '', uuid(1), `${uuid(1)}.`, 'x.1', `${uuid(1)}.-1`, `${uuid(1)}.1.2`, ['a']]) assert.equal(windowOf(bad), null);
});
