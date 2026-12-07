// 보인 것의 1초 제한과 나중에 연 화면이 읽는 2분(draft_ai_show_on_screen.md 4절 3번, 4번). 시각과 기다림을 바꿔 끼워 실제로 기다리지 않는다.
// 저장소와 화면 검사는 가짜이고, 그 검사는 tests/e2e/show-on-screen.test.ts 가 실제 코어로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ShowNotice } from '@aic/protocol';
import type { Engine } from '../engine/engine.ts';
import type { Reads } from '../reads/reads.ts';
import { SHOW_RECENT_MS, SHOW_REPLACE_MS, Showings, type ShowClock } from './show.ts';

/** 바꿔 끼우는 시각. advance 가 시각을 옮기고 그때까지 걸린 기다림을 차례로 부른다. */
function fakeClock() {
  let t = 1_000_000;
  const waits: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clock: ShowClock = {
    now: () => t,
    later: (fn, ms) => {
      const w = { at: t + ms, fn, live: true };
      waits.push(w);
      return () => {
        w.live = false;
      };
    },
  };
  return {
    clock,
    waiting: () => waits.filter((w) => w.live).length,
    advance(ms: number) {
      t += ms;
      for (const w of [...waits].sort((a, b) => a.at - b.at)) {
        if (!w.live || w.at > t) continue;
        w.live = false;
        w.fn();
      }
    },
  };
}

/** 작업 doc 의 화면 p1 에 n1, n2 가 있는 가짜 엔진. 참여자의 이름은 id 를 크게 쓴 것이다. */
function setup() {
  const tx = {
    documentExists: async () => true,
    branch: async () => ({}),
    participant: async (id: string) => ({ id, kind: 'ai', name: id.toUpperCase() }),
  };
  const engine = {
    storage: { transaction: async (_doc: string, work: (t: typeof tx) => Promise<unknown>) => work(tx) },
    conceptInstance: async (_tx: unknown, given: string | null) => given ?? 'p1',
    instanceOf: async () => ({ content: { active: true } }),
  } as unknown as Engine;
  const reads = { screenState: async () => new Map([['n1', { owner: 'p1' }], ['n2', { owner: 'p1' }]]) } as unknown as Reads;
  const fake = fakeClock();
  const showings = new Showings(engine, reads, fake.clock);
  const sent: Array<{ doc: string; showing: ShowNotice }> = [];
  let open = 1;
  showings.screens = {
    send: (doc, showing) => {
      sent.push({ doc, showing });
      return open;
    },
    count: () => open,
  };
  const show = (said: string, participant = 'ai-1', doc = 'doc') => showings.show({ documentId: doc, participant }, { records: ['n1'], said });
  return { showings, fake, sent, show, setOpen: (n: number) => (open = n) };
}

test('1초 제한: 처음 것은 곧바로 보내고, 1초 안의 것은 바꾸기만 하며, 그 1초가 끝날 때 마지막 것 하나만 보낸다', async () => {
  const t = setup();
  const a = await t.show('A');
  assert.equal(a.replaced, undefined);
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A']);
  t.fake.advance(300);
  const b = await t.show('B');
  t.fake.advance(300);
  const c = await t.show('C');
  assert.deepEqual([b.replaced, c.replaced, b.shown, c.shown], [true, true, 1, 1]);
  assert.equal(t.fake.waiting(), 1, '기다림은 하나만 건다');
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A'], '1초가 끝나기 전에는 보내지 않는다');
  t.fake.advance(SHOW_REPLACE_MS - 600 - 1);
  assert.equal(t.sent.length, 1);
  t.fake.advance(1);
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A', 'C'], 'B 는 보내지 않는다');
  assert.equal(t.sent[1].showing.id, c.showing);
  // 뒤늦게 보낸 때부터 다시 1초다
  t.fake.advance(SHOW_REPLACE_MS - 1);
  const d = await t.show('D');
  assert.equal(d.replaced, true);
  t.fake.advance(1);
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A', 'C', 'D']);
  // 1초가 지난 뒤의 것은 곧바로 간다
  t.fake.advance(SHOW_REPLACE_MS);
  const e = await t.show('E');
  assert.equal(e.replaced, undefined);
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A', 'C', 'D', 'E']);
});

test('1초 제한은 작업과 AI 참여자마다다', async () => {
  const t = setup();
  await t.show('A', 'ai-1', 'doc');
  assert.equal((await t.show('B', 'remote-2', 'doc')).replaced, undefined, '다른 AI');
  assert.equal((await t.show('C', 'ai-1', 'other')).replaced, undefined, '다른 작업');
  assert.deepEqual(t.sent.map((s) => [s.doc, s.showing.name, s.showing.said]), [['doc', 'AI-1', 'A'], ['doc', 'REMOTE-2', 'B'], ['other', 'AI-1', 'C']]);
});

test('나중에 연 화면: 작업의 AI 마다 마지막 것 가운데 2분이 지나지 않은 것을 나중의 것부터 돌려준다', async () => {
  const t = setup();
  await t.show('A', 'ai-1');
  t.fake.advance(10_000);
  await t.show('B', 'remote-2');
  await t.show('X', 'ai-1', 'other');
  assert.deepEqual(t.showings.recent('doc').map((s) => s.said), ['B', 'A']);
  t.fake.advance(SHOW_RECENT_MS - 10_000);
  assert.deepEqual(t.showings.recent('doc').map((s) => s.said), ['B'], 'A 는 2분이 지났다');
  t.fake.advance(10_000);
  assert.deepEqual(t.showings.recent('doc'), []);
  // 바뀐 것은 아직 보내지 않았어도 읽힌다
  t.fake.advance(SHOW_REPLACE_MS);
  await t.show('C', 'ai-1');
  await t.show('D', 'ai-1');
  assert.deepEqual(t.showings.recent('doc').map((s) => s.said), ['D']);
});

test('화면이 없으면 shown 0 과 note 다. 닫으면 걸린 알림을 보내지 않는다', async () => {
  const t = setup();
  t.setOpen(0);
  const a = await t.show('A');
  assert.equal(a.shown, 0);
  assert.match(a.note ?? '', /does not have this work open/);
  const b = await t.show('B');
  assert.match(b.note ?? '', /replaced it.*does not have this work open/);
  t.showings.close();
  t.fake.advance(SHOW_REPLACE_MS * 2);
  assert.deepEqual(t.sent.map((s) => s.showing.said), ['A']);
});
