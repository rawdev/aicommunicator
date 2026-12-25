// 질문과 답이 어느 대화에 언제 닿는가와 questions.json(questions.md 4절). 시각과 대화의 사정을 바꿔 끼운다. 실제 코어와 MCP, 토론을 지나는 흐름은
// tests/e2e/questions.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShowClock } from '../show/show.ts';
import { QUESTION_RETURN_MS, QUESTION_WAIT_MS, QuestionDeliveries } from './delivery.ts';
import type { QuestionEffect } from './questions.ts';
import { FileQuestionStore, MemoryQuestionStore, type QuestionStore } from './store.ts';

const DOC = 'doc-1';
const A = 'claude:a';
const B = 'claude:b';
const X = 'codex:x';
const CREATED = '2026-12-23T00:00:00.000Z';

function fakeClock() {
  let t = 1_000_000_000;
  const waits: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clock: ShowClock = {
    now: () => t,
    later: (fn, ms) => {
      const w = { at: t + ms, fn, live: true };
      waits.push(w);
      return () => { w.live = false; };
    },
  };
  return {
    clock,
    waiting: () => waits.filter((w) => w.live).length,
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = waits.filter((w) => w.live && w.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        next.live = false;
        t = Math.max(t, next.at);
        next.fn();
      }
      t = end;
    },
  };
}

/** 붙어 있는 대화(open), 깨울 수 있는 대화(awake), 도는 토론(talk)을 바꿔 끼우는 무대. */
function stage(o: { store?: QuestionStore; clock?: ReturnType<typeof fakeClock> } = {}) {
  const time = o.clock ?? fakeClock();
  const logs: string[] = [];
  const q = new QuestionDeliveries({ store: o.store ?? new MemoryQuestionStore(), clock: time.clock, log: (l) => logs.push(l) });
  const world = { open: new Set([A, B, X]), awake: new Set([A, B, X]), start: new Set<string>(), talk: null as { control: string; members: string[] } | null };
  q.present = (chat) => world.open.has(chat);
  q.reachable = (_doc, chat) => world.awake.has(chat);
  q.startable = (chat) => world.start.has(chat);
  const inTalk = (chat: string) => world.talk !== null && [world.talk.control, ...world.talk.members].includes(chat);
  q.turns = { running: inTalk, controlOf: (_doc, chat) => (world.talk && (chat === undefined || inTalk(chat)) ? world.talk.control : null) };
  const due: string[] = [];
  q.onDue = (doc, question, chat) => due.push(`${doc} ${question} ${chat}`);
  const moved: string[] = [];
  q.onWork = (chat) => moved.push(`${chat} ${q.workFor(chat)}`);
  const save = (chat: string | null, effects: QuestionEffect[], doc = DOC, storage = 'Default') => q.saved(doc, { storage, createdAt: CREATED, chat }, effects);
  const ask = (chat: string | null, question: string, doc = DOC) => save(chat, [{ do: 'asked', question, by: 'ai' }], doc);
  const answer = (question: string, id: string, more: Partial<Extract<QuestionEffect, { do: 'answered' }>> = {}, chat: string | null = null, doc = DOC) =>
    save(chat, [{ do: 'answered', question, answer: id, how: 'screen', by: 'person', askedBy: 'ai', inUse: true, ...more }], doc);
  const ids = (chat: string | null, reading = false, doc = DOC) => [...q.pendingFor(doc, chat, reading).keys()];
  /** 도구의 답에 실어 받게 한다. */
  const read = (chat: string | null, reading = true, doc = DOC) => {
    const given = q.pendingFor(doc, chat, reading);
    q.received(doc, chat, given);
    return [...given.keys()];
  };
  return { q, time, world, logs, due, moved, save, ask, answer, ids, read };
}

test('답을 받기 전까지만 기다리는 대화이고, 번호를 되찾은 창은 자기 번호로 물은 것의 답을 받는다. 다시 켜도 같다', () => {
  const store = new MemoryQuestionStore();
  const s = stage({ store });
  s.q.called(DOC, B);
  s.ask(B, 'ask1');
  assert.deepEqual([s.q.asking(B), s.q.asking(A), s.q.holds(B)], [true, false, true]);
  s.q.adopt(B, A);
  assert.deepEqual([s.q.asking(B), s.q.asking(A), s.q.holds(B), s.q.callersOf(DOC)], [false, true, false, [A]]);
  const again = stage({ store });
  assert.equal(again.q.asking(A), true);
  again.answer('ask1', 'ans1');
  assert.equal(again.q.asking(A), true, '아직 전하지 않았다');
  assert.deepEqual(again.read(A), ['ask1']);
  assert.equal(again.q.asking(A), false);
});

test('물은 대화만 깨운다: 10초 안의 답 셋은 마지막 답의 10초 뒤에 한 번이고, watch 를 다시 켜도 또 깨우지 않는다', () => {
  const s = stage();
  for (const id of ['ask1', 'ask2', 'ask3']) s.ask(A, id);
  s.answer('ask1', 'ans1');
  s.time.advance(QUESTION_WAIT_MS - 1000);
  s.answer('ask2', 'ans2');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans2']), { delivery: 'will_wake', reader: 'Claude Code' });
  s.time.advance(QUESTION_WAIT_MS - 1000);
  s.answer('ask3', 'ans3');
  assert.equal(s.q.waitingFor(DOC, A, true), null);
  s.time.advance(QUESTION_WAIT_MS - 1);
  assert.deepEqual(s.due, []);
  s.time.advance(1);
  assert.deepEqual(s.due, ['ask1', 'ask2', 'ask3'].map((id) => `${DOC} ${id} ${A}`));
  assert.equal(s.q.waitingFor(DOC, B, true), null, '다른 대화');
  assert.equal(s.q.workFor(B), null);
  const w = s.q.waitingFor(DOC, A, true)!;
  assert.deepEqual([w.ids, w.count], [['ask1', 'ask2', 'ask3'], 3]);
  assert.equal(s.q.waitingFor(DOC, A, true), null, '한 번만 가져간다');
  assert.deepEqual(s.read(A), ['ask1', 'ask2', 'ask3'], '가져간 것과 받은 것은 다르다. 다음 도구 답에는 실린다');
  assert.deepEqual(s.read(A), []);
  // 다시 답하면 새 것이다
  s.answer('ask1', 'ans4');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.q.waitingFor(DOC, A, true)!.ids, ['ask1']);
});

test('깨우기 전에 물은 대화가 도구를 부르면 그 답에 실리고 깨우지 않는다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.answer('ask1', 'ans1');
  assert.deepEqual(s.ids(B, true), []);
  assert.deepEqual([...s.q.othersFor(DOC, B)], ['ask1']);
  assert.deepEqual(s.read(A, false), ['ask1'], '작업을 읽는 도구가 아니어도 실린다');
  s.time.advance(QUESTION_WAIT_MS * 2);
  assert.deepEqual(s.due, []);
  assert.equal(s.q.waitingFor(DOC, A, true), null);
  assert.deepEqual([...s.q.othersFor(DOC, B)], []);
});

test('실은 사이에 새 답이 오면 새 답은 다시 전한다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.answer('ask1', 'ans1');
  const given = s.q.pendingFor(DOC, A, true);
  s.answer('ask1', 'ans2');
  s.q.received(DOC, A, given);
  assert.deepEqual(s.read(A), ['ask1']);
});

test('가정대로, AI 가 적은 답, 원격 사람의 답은 깨우지 않고 작업을 읽을 때 보인다', () => {
  const s = stage();
  for (const id of ['ask1', 'ask2', 'ask3', 'ask4']) s.ask(A, id);
  s.answer('ask1', 'ans1', { how: 'assumed' });
  s.answer('ask2', 'ans2', { how: 'chat', by: 'ai' }, B);
  s.answer('ask3', 'ans3', { by: 'remote' });
  s.answer('ask4', 'ans4', { how: 'chat', by: 'ai' }, A);
  for (const id of ['ans1', 'ans2', 'ans3', 'ans4']) assert.deepEqual(s.q.deliveryOf(DOC, [id]), { delivery: 'saved' });
  s.time.advance(QUESTION_WAIT_MS * 2);
  assert.deepEqual(s.due, []);
  assert.equal(s.q.waitingFor(DOC, A, true), null);
  assert.deepEqual(s.ids(A, false), []);
  assert.deepEqual(s.read(A), ['ask1', 'ask2', 'ask3'], '자기가 적은 답은 받은 것이다');
});

test('Codex: 받을 때까지 보이고, 볼 작업은 먼저 때가 된 작업이며, 대화를 모르는 질문은 깨우지 않는다', () => {
  const s = stage();
  s.ask(X, 'ask1');
  s.ask(X, 'ask1', 'doc-2');
  s.ask(null, 'ask2');
  s.answer('ask1', 'ans1', {}, null, 'doc-2');
  s.answer('ask2', 'ans2');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans2']), { delivery: 'saved' });
  assert.equal(s.q.deliveryOf('doc-2', ['ans1']).reader, 'Codex');
  s.time.advance(1000);
  s.answer('ask1', 'ans1');
  assert.equal(s.q.workFor(X), null, '아직 때가 아니다');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`doc-2 ask1 ${X}`, `${DOC} ask1 ${X}`]);
  assert.equal(s.q.workFor(X), 'doc-2');
  const look = s.q.waitingFor('doc-2', X, false)!;
  assert.deepEqual(s.q.waitingFor('doc-2', X, false), look, '보기만 하는 읽기는 가져가지 않는다');
  s.read(X, true, 'doc-2');
  assert.equal(s.q.waitingFor('doc-2', X, false), null);
  assert.equal(s.q.workFor(X), DOC);
  // 모르는 대화의 답은 작업을 먼저 읽는 대화가 한 번 받는다
  assert.deepEqual(s.ids(B, false), []);
  assert.deepEqual(s.read(B), ['ask2']);
  assert.deepEqual(s.ids(A, true), []);
});

test('물은 대화가 없어졌으면 아무도 깨우지 않고, 코어를 켠 뒤 3분이 지나면 먼저 읽는 대화가 한 번 받는다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.world.open.delete(A);
  s.world.awake.delete(A);
  s.answer('ask1', 'ans1');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans1']), { delivery: 'saved' });
  assert.deepEqual(s.ids(B, true), [], '아직 다시 붙을 수 있다');
  s.time.advance(QUESTION_RETURN_MS);
  assert.ok(s.due.every((d) => d.endsWith(A)));
  assert.equal(s.q.waitingFor(DOC, B, true), null);
  assert.deepEqual(s.read(B), ['ask1']);
  assert.deepEqual(s.ids(null, true), []);
});

test('사람이 물은 것: 도구를 마지막에 부른, 닿는 대화 하나에 간다. 없으면 저장만 하고 먼저 읽는 대화가 받는다', () => {
  const s = stage();
  const asked = (id: string, by: 'person' | 'remote' = 'person') => s.save(null, [{ do: 'asked', question: id, by }]);
  asked('ask1');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask1']), { delivery: 'saved' });
  assert.deepEqual(s.read(B), ['ask1']);
  s.q.called(DOC, A);
  s.q.called(DOC, B);
  s.q.called(DOC, X);
  s.world.awake.delete(X);
  asked('ask2');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask2']), { delivery: 'will_wake', reader: 'Claude Code' });
  asked('ask3', 'remote');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask3']), { delivery: 'saved' });
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`${DOC} ask2 ${B}`]);
  // AI 가 답하면 더 전하지 않는다
  s.answer('ask2', 'ans1', { how: 'ai', by: 'ai', askedBy: 'human' }, A);
  assert.equal(s.q.waitingFor(DOC, B, true), null);
  assert.deepEqual(s.ids(B, true), ['ask3']);
});

test('토론: 도는 동안 깨우지 않고 물은 참가자와 진행 대화의 다음 도구 답에 싣는다. 끝나면 진행 대화가 받지 않은 것만 한 번 깨운다', () => {
  const s = stage();
  s.world.talk = { control: A, members: [B] };
  s.ask(B, 'ask1');
  s.ask(B, 'ask2');
  s.ask(X, 'ask3');
  s.answer('ask1', 'ans1');
  s.answer('ask2', 'ans2');
  s.answer('ask3', 'ans3');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans1']), { delivery: 'next_turn', reader: 'Claude Code' });
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans3']), { delivery: 'will_wake', reader: 'Codex' }, '토론 밖의 대화는 평소와 같다');
  s.save(null, [{ do: 'asked', question: 'ask4', by: 'person' }]);
  assert.equal(s.q.deliveryOf(DOC, ['ask4']).delivery, 'next_turn', '사람이 물은 것은 진행 대화에 간다');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`${DOC} ask3 ${X}`]);
  for (const chat of [A, B]) assert.equal(s.q.waitingFor(DOC, chat, true), null);
  assert.deepEqual(s.read(B, false), ['ask1', 'ask2'], '물은 참가자');
  assert.ok(s.q.waitingFor(DOC, X, true));
  s.q.turnsChanged();
  assert.equal(s.due.length, 1, '아직 돈다');
  // 진행 대화가 토론 동안 하나를 받았다
  const given = s.q.pendingFor(DOC, A, false);
  assert.deepEqual([...given.keys()], ['ask1', 'ask2', 'ask4']);
  given.delete('ask2');
  s.q.received(DOC, A, given);
  s.world.talk = null;
  s.q.turnsChanged();
  assert.deepEqual(s.due.slice(1), [`${DOC} ask2 ${A}`]);
  assert.equal(s.q.waitingFor(DOC, B, true), null);
  assert.deepEqual(s.q.waitingFor(DOC, A, true)!.ids, ['ask2']);
  s.q.turnsChanged();
  assert.equal(s.due.length, 2, '가져간 뒤에는 다시 알리지 않는다');
});

test('토론: 진행 대화가 먼저 읽어도 물은 참가자가 자기 답을 한 번 받는다. 토론이 끝난 뒤에 읽어도 같고, 다른 대화에는 새 것으로 보이지 않는다', () => {
  const s = stage();
  s.world.talk = { control: A, members: [B] };
  for (const id of ['ask1', 'ask2']) s.ask(B, id);
  s.answer('ask1', 'ans1');
  // 진행 대화가 대화창의 답을 적은 것도 물은 참가자에게 간다
  s.answer('ask2', 'ans2', { how: 'chat', by: 'ai' }, A);
  assert.deepEqual(s.read(A), ['ask1']);
  assert.deepEqual(s.read(A), []);
  assert.deepEqual([...s.q.othersFor(DOC, A), ...s.q.othersFor(DOC, X)], [], '진행 대화가 받은 답을 다른 대화가 반영한다고 적지 않는다');
  s.world.open.delete(A);
  s.world.awake.delete(A);
  s.time.advance(QUESTION_RETURN_MS);
  assert.deepEqual(s.ids(X, true), [], '진행 대화가 받았으므로 임자 없는 답이 아니다');
  s.world.talk = null;
  s.q.turnsChanged();
  assert.deepEqual(s.due, []);
  assert.deepEqual(s.read(B), ['ask1', 'ask2']);
  assert.deepEqual(s.read(B), []);
});

test('쓰는 답이 바뀌지 않는 답은 전할 것을 바꾸지 않는다: 사람이 화면에서 한 답이 그대로 깨우고, 받은 뒤에는 새 것으로 보이지 않는다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.ask(A, 'ask2');
  for (const id of ['ask1', 'ask2']) s.answer(id, `ans-${id}`);
  s.answer('ask1', 'ans3', { how: 'ai', by: 'ai', inUse: false }, B);
  s.answer('ask2', 'ans4', { by: 'remote', inUse: false });
  assert.equal(s.q.deliveryOf(DOC, ['ans-ask1']).delivery, 'will_wake');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.q.waitingFor(DOC, A, true)?.ids, ['ask1', 'ask2']);
  assert.deepEqual([...s.q.pendingFor(DOC, A, false)], [['ask1', 'ans-ask1'], ['ask2', 'ans-ask2']]);
  s.read(A);
  s.answer('ask1', 'ans5', { how: 'ai', by: 'ai', inUse: false }, B);
  assert.deepEqual(s.ids(A, true), []);
});

test('다른 작업의 토론이 도는 동안 미룬 답은 그 토론이 끝나면 알린다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.world.talk = { control: A, members: [B] };
  s.answer('ask1', 'ans1');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, []);
  s.world.talk = null;
  // doc-2 의 토론이 끝났다
  s.q.turnsChanged();
  assert.deepEqual(s.due, [`${DOC} ask1 ${A}`]);
});

test('대화가 볼 작업이 바뀔 때마다 한 번 알린다: 때가 됨, 받음, 토론, 새 답, 지움. Claude Code 대화도 알린다', () => {
  const s = stage();
  /** 그사이 X(Codex)에 알린 것. */
  const movedX = () => s.moved.splice(0).filter((m) => m.startsWith(X));
  s.ask(X, 'ask1');
  s.ask(X, 'ask1', 'doc-2');
  s.ask(A, 'ask2');
  s.answer('ask1', 'ans1');
  s.time.advance(1000);
  s.answer('ask1', 'ans1', {}, null, 'doc-2');
  s.answer('ask2', 'ans2');
  assert.deepEqual(s.moved, []);
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual([...s.moved].sort(), [`${A} ${DOC}`, `${X} ${DOC}`]);
  assert.deepEqual([s.q.dueWorks(X), s.q.dueWorks(A)], [[DOC, 'doc-2'], [DOC]]);
  s.moved.length = 0;
  s.read(X);
  assert.deepEqual(movedX(), [`${X} doc-2`]);
  s.world.talk = { control: X, members: [] };
  s.q.turnsChanged();
  s.world.talk = null;
  s.q.turnsChanged();
  assert.deepEqual(movedX(), [`${X} null`, `${X} doc-2`]);
  s.answer('ask1', 'ans2', { how: 'assumed' }, null, 'doc-2');
  assert.deepEqual(movedX(), [`${X} null`]);
  s.answer('ask1', 'ans3');
  s.time.advance(QUESTION_WAIT_MS);
  s.q.workGone(DOC);
  assert.deepEqual(movedX(), [`${X} ${DOC}`, `${X} null`]);
});

test('코어가 watcher 를 켤 수 있는 쉬는 Codex 대화는 없어진 것이 아니다. 켜지 못했으면 먼저 읽는 대화가 받는다', () => {
  const s = stage();
  s.ask(X, 'ask1');
  s.ask(X, 'ask2');
  s.world.open.delete(X);
  s.world.awake.delete(X);
  s.world.start.add(X);
  s.time.advance(QUESTION_RETURN_MS);
  s.answer('ask1', 'ans1');
  s.answer('ask2', 'ans2', { by: 'remote' });
  assert.deepEqual(s.q.deliveryOf(DOC, ['ans1']), { delivery: 'will_wake', reader: 'Codex' });
  assert.deepEqual(s.read(B), ['ask2'], '깨우지 않는 답은 watcher 를 켜지 않으므로 먼저 읽는 대화가 받는다');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`${DOC} ask1 ${X}`]);
  s.world.start.delete(X);
  assert.equal(s.q.deliveryOf(DOC, ['ans1']).delivery, 'saved');
  assert.deepEqual(s.read(B), ['ask1']);
});

test('코어를 다시 켜도 물은 대화와 깨울 때가 남고, 가져간 것은 다시 깨우지 않는다. 없어진 작업의 것은 지운다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-questions-'));
  try {
    const file = path.join(dir, 'questions.json');
    const time = fakeClock();
    const s = stage({ store: new FileQuestionStore(file), clock: time });
    for (const doc of [DOC, 'doc-2', 'doc-3', 'doc-4', 'doc-5']) s.ask(A, 'ask1', doc);
    s.ask(A, 'ask2');
    s.answer('ask2', 'ans2');
    time.advance(QUESTION_WAIT_MS);
    assert.ok(s.q.waitingFor(DOC, A, true));
    for (const doc of [DOC, 'doc-2', 'doc-3', 'doc-4', 'doc-5']) s.answer('ask1', 'ans1', {}, null, doc);
    s.q.close();
    assert.equal(time.waiting(), 0);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('text'), '글은 없다');

    const again = stage({ store: new FileQuestionStore(file), clock: time });
    const work = { storage: 'Default', createdAt: CREATED, trashed: false };
    await again.q.resume(async (doc) => ({ [DOC]: work, 'doc-2': { ...work, trashed: true }, 'doc-3': { ...work, createdAt: 'x' }, 'doc-4': null, 'doc-5': 'unknown' as const })[doc] ?? null);
    time.advance(QUESTION_WAIT_MS - 1);
    assert.deepEqual(again.due, []);
    time.advance(1);
    assert.deepEqual(again.due.sort(), [`${DOC} ask1 ${A}`, `doc-5 ask1 ${A}`]);
    assert.deepEqual(again.q.waitingFor(DOC, A, true)!.ids, ['ask1']);
    again.q.workGone(DOC);
    assert.deepEqual(again.ids(A, true), []);
    again.q.forgetStorage('Default');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).questions, []);

    // 도구를 마지막에 부른 대화도 남는다. 사람의 질문이 다시 켠 뒤에도 지켜보는 그 대화에 간다
    for (const chat of [A, X, B, 'claude:c', 'claude:d', 'claude:e', A, B, B]) again.q.called(DOC, chat);
    again.q.called('doc-2', A);
    again.q.workGone('doc-2');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).callers, [[DOC, [X, 'claude:c', 'claude:d', 'claude:e', A, B]]]);
    const third = stage({ store: new FileQuestionStore(file), clock: time });
    third.world.awake.delete(B);
    third.save(null, [{ do: 'asked', question: 'ask9', by: 'person' }]);
    assert.deepEqual(third.q.deliveryOf(DOC, ['ask9']), { delivery: 'will_wake', reader: 'Claude Code' });
    time.advance(QUESTION_WAIT_MS);
    assert.deepEqual(third.due, [`${DOC} ask9 ${A}`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('읽지 못하는 questions.json 과 틀린 줄은 버리고 한 줄로 알린다. 쓰지 못해도 이어 간다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-questions-'));
  try {
    const file = path.join(dir, 'questions.json');
    const good = { storage: 'Default', document: DOC, documentCreatedAt: CREATED, question: 'ask1', asker: A, to: A, item: { id: 'ans1', at: 1, due: 1, handed: false, got: [], done: false } };
    const bad = [null, 3, { ...good, question: 'n1' }, { ...good, to: 7 }, { ...good, item: { ...good.item, due: 'x' } }, { ...good, item: { ...good.item, got: [1] } }];
    const logs: string[] = [];
    const store = new FileQuestionStore(file, (l) => logs.push(l));
    fs.writeFileSync(file, JSON.stringify({ format: 'aic-questions/1', questions: [...bad, good] }));
    assert.deepEqual(store.read(), { questions: [good], callers: [] }, 'callers 가 없는 옛 파일도 읽는다');
    fs.writeFileSync(file, JSON.stringify({ format: 'aic-questions/1', questions: [good], callers: [[DOC, [A]], [DOC, A], [3, []], null] }));
    assert.deepEqual(store.read(), { questions: [good], callers: [[DOC, [A]]] });
    fs.writeFileSync(file, JSON.stringify({ format: 'aic-questions/1', questions: [good], callers: 'x' }));
    assert.deepEqual(store.read().questions, [good]);
    for (const text of ['{', '[]', JSON.stringify({ format: 'other', questions: [good] })]) {
      fs.writeFileSync(file, text);
      assert.deepEqual(store.read(), { questions: [], callers: [] });
    }
    assert.equal(logs.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const s = stage({ store: { read: () => ({ questions: [], callers: [] }), write: () => { throw new Error('disk full'); } } });
  s.ask(A, 'ask1');
  s.answer('ask1', 'ans1');
  assert.deepEqual(s.read(A), ['ask1']);
  assert.match(s.logs[0], /questions\.json could not be written: disk full/);
});

test('질문을 지우면 전할 것도 없어진다', () => {
  const s = stage();
  s.ask(A, 'ask1');
  s.answer('ask1', 'ans1');
  s.save(null, [{ do: 'removed', question: 'ask1' }]);
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual([s.due, s.ids(A, true)], [[], []]);
});

test('깨울 수 없는 대화 여럿이 뒤에 도구를 불러도, 사람의 질문은 지켜보는 대화에 간다. 대화는 50개까지만 둔다', () => {
  const s = stage();
  s.q.called(DOC, A);
  for (let i = 0; i < 49; i++) s.q.called(DOC, `claude:closed-${i}`);
  s.save(null, [{ do: 'asked', question: 'ask1', by: 'person' }]);
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask1']), { delivery: 'will_wake', reader: 'Claude Code' });
  s.q.called(DOC, 'claude:closed-49');
  s.save(null, [{ do: 'asked', question: 'ask2', by: 'person' }]);
  assert.equal(s.q.deliveryOf(DOC, ['ask2']).delivery, 'saved');
  s.q.close();
});

test('사람이 고른 대화(chat-receiver.md 2절): 사람의 질문은 그 대화만 받고, 닿지 않으면 넘기지 않고 저장만 하며, 다시 닿으면 전한다', () => {
  const s = stage();
  const asked = (id: string, by: 'person' | 'remote' = 'person') => s.save(null, [{ do: 'asked', question: id, by }]);
  s.q.called(DOC, A);
  s.q.called(DOC, B);
  s.q.chosen = () => A;
  s.world.talk = { control: B, members: [] };
  asked('ask1');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask1']), { delivery: 'will_wake', reader: 'Claude Code' });
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`${DOC} ask1 ${A}`], '토론이 도는 동안에도 고른 대화다');
  s.world.talk = null;
  assert.deepEqual(s.read(A), ['ask1']);

  s.world.open.delete(A);
  s.world.awake.delete(A);
  asked('ask2');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask2']), { delivery: 'saved' });
  s.time.advance(QUESTION_RETURN_MS * 2);
  assert.deepEqual(s.read(B), [], '다른 대화가 읽어도 넘기지 않는다');
  assert.equal(s.q.waitingFor(DOC, B, true), null);
  s.world.open.add(A);
  s.world.awake.add(A);
  assert.deepEqual(s.q.waitingFor(DOC, A, true)?.ids, ['ask2']);
  assert.deepEqual(s.read(A), ['ask2']);
  // 물은 대화가 정해진 답과, 원격 사람의 질문은 그대로다
  s.ask(B, 'ask3');
  s.answer('ask3', 'ans3');
  s.time.advance(QUESTION_WAIT_MS);
  assert.equal(s.due.at(-1), `${DOC} ask3 ${B}`);
  asked('ask4', 'remote');
  assert.deepEqual(s.q.deliveryOf(DOC, ['ask4']), { delivery: 'saved' });
});

test('사람이 받을 대화를 바꾸면 아직 받지 않은 사람의 질문이 새 대화로 가고 곧 깨운다. 받은 것과 AI 가 물은 것은 그대로다', () => {
  const s = stage();
  const asked = (id: string) => s.save(null, [{ do: 'asked', question: id, by: 'person' }]);
  let chosen: string | null = null;
  s.q.chosen = () => chosen;
  s.q.called(DOC, A);
  asked('ask1');
  s.ask(A, 'ask2');
  s.answer('ask2', 'ans2');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.q.waitingFor(DOC, A, true)?.ids, ['ask1', 'ask2']);
  chosen = X;
  s.due.length = 0;
  s.q.receiverChanged(DOC);
  assert.deepEqual(s.due, [`${DOC} ask1 ${X}`], '때가 이미 지났으면 곧 깨운다');
  assert.deepEqual(s.q.waitingFor(DOC, X, false)?.ids, ['ask1']);
  assert.deepEqual(s.read(A), ['ask2']);
  assert.deepEqual(s.read(X), ['ask1']);
  chosen = B;
  s.q.receiverChanged(DOC);
  assert.deepEqual(s.read(B), [], '이미 받은 것은 옮기지 않는다');
});

test('자동이면 받겠다고 등록한 대화가 도구를 마지막에 부른 대화보다 먼저다. 닿지 않으면 지나간다', () => {
  const s = stage();
  const asked = (id: string) => s.save(null, [{ do: 'asked', question: id, by: 'person' }]);
  s.q.before = () => [X, A];
  s.q.called(DOC, B);
  asked('ask1');
  s.world.awake.delete(X);
  asked('ask2');
  s.time.advance(QUESTION_WAIT_MS);
  assert.deepEqual(s.due, [`${DOC} ask1 ${X}`, `${DOC} ask2 ${A}`]);
});
