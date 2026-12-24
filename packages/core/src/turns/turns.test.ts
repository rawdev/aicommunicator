// 번갈아 쓰기의 차례와 파일(turn-taking.md 3절, 5절, 7절, 8절). 시각을 바꿔 끼우고 엔진 대신 revision 만 매기는 가짜 저장을 쓴다. 실제 엔진과 MCP,
// 커서를 지나는 흐름은 tests/e2e/turns.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OperationFail, OperationOk, TalkTeam, TalkView, TurnAnswer, TurnRequest } from '@aic/protocol';
import type { StartedTalk } from '../activity/receivers.ts';
import { AicError } from '../engine/engine.ts';
import type { ShowClock } from '../show/show.ts';
import type { EndedTalk } from '../talks/talks.ts';
import { FileTurnStore, MemoryTurnStore, type TurnStore } from './store.ts';
import { endedNote, endedText, pasteLine, TURN_NOTES, turnWakeText, yourTurnNote } from './text.ts';
import { personRounds, TALK_RETRY_MS, TURN_REMIND_MS, TURN_SILENT_MS, Turns, type TurnCaller, type TurnFacts, type TurnReply } from './turns.ts';

const DOC = 'doc-1';
const MIN = 60_000;
const CONTROL = 'claude:c0';
/** 화면에 보이지 않는 글자가 든 주제. 태그 글자, 방향 바꾸기, 폭이 없는 글자, 변형 선택자다. */
const HIDDEN = ['앱\u{e0041}\u{e0042}', '앱\u202e', '앱\u200b', '앱\u{e0101}'];

/** 바꿔 끼우는 시각. advance 는 그사이에 걸린 기다림을 제 때에 부른다. */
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

type Save = { requestId: string; facts: TurnFacts };

/** 토론 하나의 무대. 저장은 revision 을 하나씩 매기고, 같은 요청 번호면 앞의 답을 다시 준다. */
function stage(o: { talks?: TalkView[]; cursorQuietMs?: number; store?: TurnStore; clock?: ReturnType<typeof fakeClock>; revision?: number; saved?: Map<string, OperationOk> } = {}) {
  const time = o.clock ?? fakeClock();
  const logs: string[] = [];
  const turns = new Turns({ store: o.store ?? new MemoryTurnStore(), clock: time.clock, log: (l) => logs.push(l), ...(o.cursorQuietMs === undefined ? {} : { cursorQuietMs: o.cursorQuietMs }) });
  const changes: string[] = [];
  turns.onChange = (d, id) => changes.push(`${d} ${id}`);
  const world = { revision: o.revision ?? 10, saves: [] as Save[], saved: o.saved ?? new Map<string, OperationOk>(), released: [] as string[], refuse: null as string | null, hold: null as Promise<void> | null };
  let n = 0;
  const caller = (chat: string | null, extra: Partial<TurnCaller> = {}): TurnCaller => ({ chat, session: chat ? `s-${chat}` : 's-none', app: chat?.startsWith('codex:') ? 'codex-mcp-client' : 'claude-code', local: true, watch: 'aic watch --chat x --document doc-1', ...extra });
  const send = (chat: string | null, turn: TurnRequest, extra: { id?: string; steps?: number; plugin?: boolean; caller?: Partial<TurnCaller> } = {}): Promise<TurnReply> => {
    const requestId = extra.id ?? `r-${(n += 1)}`;
    const steps = extra.steps ?? (turn.do === 'join' ? 0 : 1);
    return turns.request(DOC, caller(chat, extra.caller), { requestId, turn, steps, plugin: extra.plugin ?? steps > 0 }, {
      save: async (facts) => {
        world.saves.push({ requestId, facts });
        const before = world.saved.get(requestId);
        if (before) return { out: before, replayed: before.revision };
        if (world.hold) await world.hold;
        if (world.refuse) return { out: { ok: false, error: 'INVALID_STATE', reason: world.refuse, summary: 'refused' } as OperationFail, replayed: null };
        world.revision += 1;
        const out = { ok: true, revision: `h${world.revision}`, ids: {}, created: [`say-${world.revision}`], summary: '', merged: null, others_pending: [], notices: [], conflicts: [], editing: { id: 'p1', title: 'x', kind: 'concept' } } as unknown as OperationOk;
        world.saved.set(requestId, out);
        return { out, replayed: null };
      },
      work: async () => ({ latest: `h${world.revision}`, editing: 'p1', storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', people: ['rawdev'], talks: o.talks ?? [] }),
      release: () => { world.released.push(chat ?? '-'); },
    });
  };
  const code = (name: string) => /as:"(.*)-(\w+)"/.exec(turns.view(DOC)!.members.find((m) => m.name === name)!.pasteLine!)![2];
  const join = (chat: string, name: string) => send(chat, { do: 'join', as: `${name}-${code(name)}` });
  const start = (more: { rounds?: number; seen?: string } = {}) => turns.start(DOC, { id: turns.view(DOC)!.id, seen: turns.view(DOC)!.seen, latest: `h${world.revision}`, ...more });
  /** 그 대화가 이 작업의 도구를 부른다. */
  const tool = (chat: string, at = time.clock.now()) => turns.called(DOC, chat, at);
  return { turns, time, logs, changes, world, send, join, start, tool, code };
}

/** 이름마다 대화 하나로 요청, 참가, 시작까지 한다. 대화는 codex:<이름> 이다. */
async function running(names = ['검토'], more: { rounds?: number; to?: string[] } = {}, o: Parameters<typeof stage>[0] = {}) {
  const s = stage(o);
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: names, ...(more.to ? { to: more.to } : {}), ...(more.rounds ? { rounds: more.rounds } : {}) }, { id: 'ask' }));
  for (const name of names) turnOf(await s.join(`codex:${name}`, name));
  s.start();
  return s;
}

function turnOf(r: TurnReply): TurnAnswer {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.turn!;
}

async function refused(p: Promise<unknown>, reason: string, code = 'INVALID_STATE'): Promise<AicError> {
  try {
    const r = await p;
    assert.fail(`${reason} expected, got ${JSON.stringify(r)}`);
  } catch (e) {
    assert.ok(e instanceof AicError, String(e));
    assert.equal(e.reason ?? e.code, reason, e.message);
    assert.equal(e.code, code, e.message);
    return e;
  }
}
const thrown = (fn: () => void, reason: string) => refused((async () => fn())(), reason);

test('참가자 하나: 요청, 참가, 시작, 답, 맡기기, 합의로 끝내기까지. 진행 대화가 마지막 글을 쓴다', async () => {
  const s = stage();
  const asked = turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'], rounds: 2 }));
  assert.deepEqual([asked.state, asked.rounds, asked.left], ['waiting', 2, { 검토: 2 }]);
  // 붙여 넣을 줄은 AI 에게 주지 않는다. 사람의 화면만 받는다
  assert.ok(!JSON.stringify(asked).includes(s.code('검토')));
  assert.equal(s.turns.waitingFor(DOC, CONTROL), null);
  const joined = turnOf(await s.join('codex:a', '검토'));
  assert.match(joined.note, /You joined as "검토"/);
  assert.equal(s.turns.waitingFor(DOC, 'codex:a'), null, '시작 전에는 차례가 없다');
  s.start();
  const first = s.turns.waitingFor(DOC, 'codex:a')!;
  assert.deepEqual([first.give, first.wake, first.round, first.rounds, first.role, first.name], [1, 1, 1, 2, 'member', '검토']);
  assert.deepEqual(first.posts, [{ instance: 'p1', records: ['say-11'] }]);
  const a1 = turnOf(await s.send('codex:a', { do: 'answer' }));
  assert.deepEqual([a1.state, a1.left, a1.waiting], ['running', { 검토: 1 }, undefined]);
  assert.equal(s.turns.waitingFor(DOC, 'codex:a'), null);
  const back = s.turns.waitingFor(DOC, CONTROL)!;
  assert.deepEqual([back.role, back.round, back.posts], ['control', 1, [{ instance: 'p1', records: ['say-12'] }]]);
  const g = turnOf(await s.send(CONTROL, { do: 'give', to: ['검토'] }));
  assert.deepEqual(g.waiting, ['검토']);
  assert.deepEqual([s.turns.waitingFor(DOC, 'codex:a')!.give, s.turns.waitingFor(DOC, 'codex:a')!.round], [2, 2]);
  turnOf(await s.send('codex:a', { do: 'answer', agree: true }));
  // 횟수를 모두 썼으면 끝맺기만 된다
  await refused(s.send(CONTROL, { do: 'give', to: ['검토'] }), 'turn_no_rounds');
  const end = turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } }));
  assert.deepEqual([end.state, end.reason, end.left], ['ended', 'agreed', undefined]);
  assert.deepEqual(s.world.saves.at(-1)!.facts.turn, { do: 'finish', agreed: true });
  assert.deepEqual(s.world.saves.at(-1)!.facts.writer, { kind: 'ai', name: 'Claude Code', app: 'Claude Code' });
  assert.deepEqual(s.world.saves[1].facts, { writer: { kind: 'ai', name: '검토', app: 'Codex' }, turn: { do: 'answer' }, turnBase: 'h11' });
  assert.equal(s.world.released.length, s.world.saves.length + 2, '성공이든 거절이든 커서를 돌려준다');
  await refused(s.send('codex:a', { do: 'answer' }), 'turn_ended');
});

test('참가자 셋: 함께 차례를 받고, 모두 답했을 때 진행 대화를 한 번 깨운다. 하나에게만 맡기면 그 횟수만 준다', async () => {
  const s = await running(['가', '나', '다'], { rounds: 3 });
  for (const n of ['가', '나', '다']) assert.equal(s.turns.waitingFor(DOC, `codex:${n}`)!.wake, 1);
  turnOf(await s.send('codex:나', { do: 'answer' }));
  const two = turnOf(await s.send('codex:가', { do: 'answer' }));
  assert.deepEqual(two.waiting, ['다']);
  assert.equal(s.turns.waitingFor(DOC, CONTROL), null);
  turnOf(await s.send('codex:다', { do: 'answer' }));
  const back = s.turns.waitingFor(DOC, CONTROL)!;
  assert.equal(back.wake, 1);
  assert.deepEqual(back.posts.map((p) => p.records[0]), ['say-12', 'say-13', 'say-14']);
  const g = turnOf(await s.send(CONTROL, { do: 'give', to: ['나', '나'] }));
  assert.deepEqual([g.waiting, g.left], [['나'], { 가: 2, 나: 2, 다: 2 }]);
  assert.equal(s.turns.waitingFor(DOC, 'codex:가'), null);
  await refused(s.send('codex:가', { do: 'answer' }), 'turn_not_yours');
  assert.equal(s.turns.view(DOC)!.round, 2);
  turnOf(await s.send('codex:나', { do: 'answer', agree: true }));
  // 마지막 맡기기가 모두에게 간 것이 아니므로 합의가 아니다
  assert.equal(turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } })).reason, 'finished');
});

test('to 를 준 요청은 그 참가자만 먼저 받는다. finish 는 답을 기다리는 중에도 된다', async () => {
  const s = await running(['초안', '검토'], { to: ['초안'] });
  assert.ok(s.turns.waitingFor(DOC, 'codex:초안'));
  assert.equal(s.turns.waitingFor(DOC, 'codex:검토'), null);
  const end = turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } }));
  assert.equal(end.reason, 'finished');
  assert.match(s.tool('codex:초안')!, /has ended/);
  assert.equal(s.tool('codex:초안'), null, '끝난 것은 한 번만 알린다');
  assert.equal(s.tool(CONTROL), null, '끝낸 대화에는 알리지 않는다');
});

test('합의는 모두에게 맡긴 마지막 글에 모두 agree 했을 때만이다', async () => {
  for (const [agree, reason] of [[true, 'agreed'], [false, 'finished']] as const) {
    const s = await running(['가', '나'], { rounds: 2 });
    for (const n of ['가', '나']) turnOf(await s.send(`codex:${n}`, { do: 'answer', agree: true }));
    turnOf(await s.send(CONTROL, { do: 'give', to: ['가', '나'] }));
    turnOf(await s.send('codex:가', { do: 'answer', agree: true }));
    turnOf(await s.send('codex:나', { do: 'answer', agree }));
    assert.equal(turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } })).reason, reason);
  }
});

test('거절: 까닭마다 상태가 그대로이고 커서는 돌아간다', async () => {
  const s = stage();
  const still = async (p: Promise<unknown>, reason: string, code?: string) => {
    const before = JSON.stringify(s.turns.view(DOC));
    const saves = s.world.saves.length;
    const released = s.world.released.length;
    const e = await refused(p, reason, code);
    assert.equal(JSON.stringify(s.turns.view(DOC)), before);
    assert.equal(s.world.saves.length, saves, '저장 전에 거절한다');
    assert.equal(s.world.released.length, released + 1);
    return e;
  };
  const ask = (members: string[], more: object = {}) => s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members, ...more });
  await still(s.send(CONTROL, { do: 'give', to: ['검토'] }), 'turn_not_started');
  for (const bad of ['', ' ', 'a'.repeat(21), '가"나', '가`나', '가\n나', "가'나", '가\u2028나']) await still(ask([bad]), 'INVALID_INPUT', 'INVALID_INPUT');
  await still(ask(['검토', ' 검토 ']), 'INVALID_INPUT', 'INVALID_INPUT');
  await still(ask(['Review', 'review']), 'INVALID_INPUT', 'INVALID_INPUT');
  await still(ask(['RawDev']), 'turn_name_person', 'INVALID_INPUT');
  await still(ask(['claude code']), 'INVALID_INPUT', 'INVALID_INPUT');
  for (const topic of ['두\n줄', ...HIDDEN]) await still(s.send(CONTROL, { do: 'ask', topic, words: ['처음 말씀'], members: ['검토'] }), 'INVALID_INPUT', 'INVALID_INPUT');
  await still(ask(['검토'], { to: ['없음'] }), 'turn_name');
  await still(s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { caller: { local: false } }), 'turn_remote');
  assert.match((await still(s.send(null, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { caller: { app: 'codex-mcp-client' } }), 'turn_unknown_chat')).message, /codex_thread/);
  assert.match((await still(s.send(null, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }), 'turn_unknown_chat')).message, /open this chat window again/);
  assert.match((await still(s.send(null, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { caller: { app: 'other' } }), 'turn_unknown_chat')).message, /Only Claude Code and Codex/);
  turnOf(await ask(['검토', '보안']));
  await still(ask(['다른']), 'turn_waiting');
  await still(s.send(CONTROL, { do: 'give', to: ['검토'] }), 'turn_not_started');
  await still(s.send('codex:a', { do: 'join', as: '검토-wrong1' }), 'turn_name');
  // 코드 없는 이름은 빈 역할을 스스로 맡는 것이라 역할에 없는 이름만 거절한다(chat-receiver.md 3절)
  await still(s.send('codex:a', { do: 'join', as: '없음' }), 'turn_name');
  await still(s.send(CONTROL, { do: 'join', as: '검토' }), 'turn_name');
  await still(s.send('codex:a', { do: 'join', as: `검토-${s.code('검토')}` }, { steps: 1 }), 'INVALID_INPUT', 'INVALID_INPUT');
  await still(s.join(CONTROL, '검토'), 'turn_name');
  turnOf(await s.join('codex:a', '검토'));
  await still(s.join('codex:a', '보안'), 'turn_name');
  // MCP 세션 하나가 대화 번호를 바꿔 두 역할을 갖지 못한다
  await still(s.send('codex:b', { do: 'join', as: `보안-${s.code('보안')}` }, { caller: { session: 's-codex:a' } }), 'turn_name');
  turnOf(await s.join('codex:b', '보안'));
  s.start();
  await still(s.send('codex:c', { do: 'answer' }), 'turn_not_member');
  await still(s.send(CONTROL, { do: 'answer' }), 'turn_not_yours');
  await still(s.send(CONTROL, { do: 'give', to: ['검토'] }), 'turn_not_yours');
  await still(s.send('codex:a', { do: 'finish', result: { answer: '결론' } }), 'turn_not_yours');
  await still(s.send('codex:a', { do: 'answer' }, { steps: 0 }), 'turn_needs_write');
  await still(s.send('codex:a', { do: 'answer' }, { steps: 1, plugin: false }), 'turn_needs_write');
  turnOf(await s.send('codex:a', { do: 'answer' }));
  turnOf(await s.send('codex:b', { do: 'answer' }));
  await still(s.send(CONTROL, { do: 'give', to: ['없음'] }), 'turn_name');
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  const ended = await still(s.send(CONTROL, { do: 'give', to: ['검토'] }), 'turn_ended');
  assert.match(ended.message, /stopped/);
  await still(s.send('codex:c', { do: 'answer' }), 'turn_not_member');
});

test('참가: 시작 전이면 맞는 코드의 새 대화가 대신하고, 같은 대화가 두 번 붙여 넣어도 된다', async () => {
  const s = stage();
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '보안'] }));
  turnOf(await s.join('codex:a', '검토'));
  const seen = s.turns.view(DOC)!.seen;
  turnOf(await s.join('codex:a', '검토'));
  assert.equal(s.turns.view(DOC)!.seen, seen);
  turnOf(await s.join('claude:z', '검토'));
  assert.deepEqual(s.turns.view(DOC)!.members.map((m) => [m.name, m.app, m.joined]), [['검토', 'Claude Code', true], ['보안', null, false]]);
  assert.notEqual(s.turns.view(DOC)!.seen, seen);
  // 밀려난 대화는 다른 이름으로 들어올 수 있다
  turnOf(await s.join('codex:a', '보안'));
  // 시작한 뒤에는 새 대화가 들어오지 못한다. 이미 든 대화가 같은 줄을 다시 붙여 넣은 것은 된다
  const line = `검토-${s.code('검토')}`;
  s.start();
  await refused(s.send('codex:n', { do: 'join', as: line }), 'turn_not_member');
  assert.equal(turnOf(await s.send('claude:z', { do: 'join', as: line })).state, 'running');
});

test('시작: 모두 들어왔고 모두 깨울 수 있고 화면이 본 그대로일 때만 된다', async () => {
  const s = stage();
  let asleep: string | null = null;
  s.turns.unreachable = (_d, chat) => (chat === asleep ? 'watch_missing' : null);
  const asked = turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '보안'] }));
  assert.ok(!asked.note.includes('aic watch'), '깨울 수 있으면 명령을 싣지 않는다');
  const stale = s.turns.view(DOC)!.seen;
  await thrown(() => s.start(), 'turn_not_ready');
  turnOf(await s.join('codex:a', '검토'));
  await thrown(() => s.start(), 'turn_not_ready');
  await thrown(() => s.start({ seen: stale }), 'turn_changed');
  await thrown(() => s.turns.start(DOC, { id: 'turn-other', seen: stale, latest: 'h1' }), 'turn_changed');
  assert.throws(() => s.turns.drop(DOC, s.turns.view(DOC)!.id, '없음'), (e: AicError) => e.code === 'TARGET_NOT_FOUND');
  s.turns.drop(DOC, s.turns.view(DOC)!.id, '보안');
  assert.equal(s.turns.view(DOC)!.members[1].dropped, 'person');
  await thrown(() => s.turns.drop(DOC, s.turns.view(DOC)!.id, '검토'), 'turn_last_member');
  for (const chat of [CONTROL, 'codex:a']) {
    asleep = chat;
    assert.equal(s.turns.view(DOC)!.startable, false);
    await thrown(() => s.start(), 'turn_not_ready');
  }
  asleep = null;
  assert.equal(s.turns.view(DOC)!.startable, true);
  s.start({ rounds: 9 });
  assert.equal(s.turns.waitingFor(DOC, 'codex:a')!.rounds, 9);
  await thrown(() => s.start(), 'turn_started');
  await thrown(() => s.turns.drop(DOC, s.turns.view(DOC)!.id, '검토'), 'turn_started');
  await thrown(() => s.turns.decline(DOC, s.turns.view(DOC)!.id), 'turn_started');
  assert.ok(s.logs.some((l) => /started in doc-1: 1 member\(s\), 9 round/.test(l)) && !s.logs.join().includes('주제'));
});

test('안 하기는 진행 대화에 한 번 알리고, 다시 요청할 수 있다. 끝난 것은 작업마다 마지막 하나만 남는다', async () => {
  const store = new MemoryTurnStore();
  const s = stage({ store });
  for (let i = 0; i < 3; i += 1) {
    turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { steps: i === 0 ? 1 : 0 }));
    assert.equal(s.turns.stateFor(DOC, CONTROL)!.state, 'waiting');
    s.turns.decline(DOC, s.turns.view(DOC)!.id);
    s.time.advance(1000);
    assert.equal(s.turns.stateFor(DOC, CONTROL)!.reason, 'declined');
    if (i === 1) continue;
    assert.match(s.tool(CONTROL)!, /declined/);
    assert.equal(s.tool(CONTROL), null);
    assert.equal(s.turns.stateFor(DOC, CONTROL), null);
  }
  assert.equal(s.world.saves.length, 1, '빈 steps 는 엔진을 거치지 않는다');
  assert.equal(store.all.length, 1);
});

test('한 번에 하나: 저장하는 동안 다음 답은 기다리고, 저장하는 사이에 멈추면 글은 남고 차례는 움직이지 않는다', async () => {
  const s = await running(['가', '나']);
  let open!: () => void;
  s.world.hold = new Promise((r) => { open = r; });
  const order: string[] = [];
  const a = s.send('codex:가', { do: 'answer' }).then((r) => (order.push('가'), r));
  const b = s.send('codex:나', { do: 'answer' }).then((r) => (order.push('나'), r), (e: AicError) => (order.push(`나 ${e.reason}`), e));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.world.saves.length, 2, '여는 글과 가의 답만 저장을 시작했다');
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.equal(s.turns.view(DOC)!.state, 'ended', '멈추기는 저장을 기다리지 않는다');
  open();
  const kept = turnOf(await a);
  await b;
  assert.deepEqual(order, ['가', '나 turn_ended']);
  assert.deepEqual([kept.state, kept.reason], ['ended', 'stopped']);
  assert.match(kept.note, /saved, but the turn did not move/);
  assert.equal(s.turns.view(DOC)!.members[0].answers, 0);
});

test('같은 요청을 다시 보내면 그 뒤에 차례가 움직였어도 같은 답이다. 다른 대화가 같은 번호를 쓰면 거절한다', async () => {
  const s = await running(['가', '나']);
  const first = turnOf(await s.send('codex:가', { do: 'answer' }, { id: 'same' }));
  turnOf(await s.send('codex:나', { do: 'answer' }));
  turnOf(await s.send(CONTROL, { do: 'give', to: ['가'] }));
  const changes = s.changes.length;
  // MCP 는 요청을 처리하기 전에 도구를 부른 것부터 알린다
  assert.equal(s.turns.called(DOC, 'codex:가', s.time.clock.now(), true), null);
  assert.deepEqual(turnOf(await s.send('codex:가', { do: 'answer' }, { id: 'same' })), first);
  assert.equal(s.changes.length, changes, '다시 온 요청은 아무도 깨우지 않는다');
  assert.ok(s.turns.waitingFor(DOC, 'codex:가'), '새로 받은 차례는 그대로다');
  await refused(s.send('codex:나', { do: 'answer' }, { id: 'same' }), 'REQUEST_ID_REUSED', 'REQUEST_ID_REUSED');
  await refused(s.send('codex:가', { do: 'answer' }, { id: 'same', steps: 0 }), 'REQUEST_ID_REUSED', 'REQUEST_ID_REUSED');
  await refused(s.send('codex:가', { do: 'join', as: 'x-y' }, { id: 'same' }), 'REQUEST_ID_REUSED', 'REQUEST_ID_REUSED');
  // 새 요청이면 거절돼도 그 대화는 깨어 있다. 다시 깨우지 않는다
  await refused(s.send('codex:가', { do: 'answer' }, { id: 'new', steps: 0 }), 'turn_needs_write');
  assert.equal(s.turns.waitingFor(DOC, 'codex:가'), null);
});

test('적히지 않은 요청이 다시 온 것이면 차례를 받은 뒤에 저장된 글일 때만 받아들인다', async () => {
  const s = await running();
  // 앞의 차례에서 저장한 요청의 기록만 잊은 것처럼 한다. 다시 받은 차례에 그 요청을 보내면 새 글이 없는 답이다
  turnOf(await s.send('codex:검토', { do: 'answer' }, { id: 'old-1' }));
  s.turns['all'][0].requests = [];
  turnOf(await s.send(CONTROL, { do: 'give', to: ['검토'] }));
  await refused(s.send('codex:검토', { do: 'answer' }, { id: 'old-1' }), 'turn_needs_write');
  assert.equal(s.turns.view(DOC)!.members[0].holds, true);
  // 저장은 됐는데 차례를 적지 못한 요청은 살린다
  const w = await running();
  const write = w.turns['store'].write;
  w.turns['store'].write = () => { throw new Error('disk full'); };
  const half = turnOf(await w.send('codex:검토', { do: 'answer' }, { id: 'half' }));
  assert.match(half.note, /Send the same request again/);
  assert.deepEqual([half.state, half.waiting], ['running', ['검토']]);
  assert.equal(w.turns.waitingFor(DOC, CONTROL), null);
  w.turns['store'].write = write;
  assert.equal(turnOf(await w.send('codex:검토', { do: 'answer' }, { id: 'half' })).waiting, undefined);
  assert.ok(w.turns.waitingFor(DOC, CONTROL));
});

test('적히지 않은 ask 가 다시 오면 앞의 토론보다 뒤에 저장된 글일 때만 요청이 된다', async () => {
  const s = await running();
  turnOf(await s.send('codex:검토', { do: 'answer' }));
  turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } }));
  s.turns['all'][0].requests = [];
  await refused(s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { id: 'ask' }), 'turn_needs_write');
  s.turns['store'].write = () => { throw new Error('disk full'); };
  const lost = turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { id: 'ask-2' }));
  assert.match(lost.note, /Send the same request again/);
  delete (s.turns['store'] as { write?: unknown }).write;
  assert.equal(turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }, { id: 'ask-2' })).state, 'waiting');
});

test('깨우기: 받은 때 한 번, 5분 조용하면 한 번 더, 그 뒤에는 되풀이하지 않는다', async () => {
  const s = await running();
  const chat = 'codex:검토';
  const wake = () => s.turns.waitingFor(DOC, chat)?.wake ?? null;
  assert.equal(wake(), 1);
  s.time.advance(TURN_REMIND_MS - 1);
  assert.equal(wake(), 1);
  // 4분 59초에 도구를 부르면 시계가 처음부터다. 차례를 받은 것으로 본다
  assert.match(s.tool(chat)!, /it is your turn now/);
  assert.equal(s.tool(chat), null, '안내는 한 번이다');
  assert.equal(wake(), null);
  s.time.advance(TURN_REMIND_MS - 1);
  assert.equal(wake(), null);
  const before = s.changes.length;
  s.time.advance(1);
  assert.equal(wake(), 2);
  assert.equal(s.changes.length, before + 1);
  s.tool(chat);
  s.time.advance(20 * MIN);
  assert.equal(wake(), null);
  assert.equal(s.changes.length, before + 1);
});

test('차례가 오기 전에 시작된 도구 호출은 차례를 받은 것으로 보지 않는다', async () => {
  const s = await running();
  const early = s.time.clock.now() - 1;
  s.time.advance(MIN);
  assert.equal(s.tool('codex:검토', early), null);
  assert.equal(s.turns.waitingFor(DOC, 'codex:검토')!.wake, 1);
});

test('커서: 사람의 커서를 기다리는 동안 시계가 멈추고, 풀리면 한 번 더 깨운다', async () => {
  const s = await running();
  const chat = 'codex:검토';
  s.world.refuse = 'cursor_with_person';
  s.tool(chat);
  assert.equal((await s.send(chat, { do: 'answer' })).ok, false);
  assert.equal(s.world.released.at(-1), chat);
  assert.equal(s.turns.view(DOC)!.members[0].cursor, true);
  s.time.advance(3 * TURN_SILENT_MS);
  assert.equal(s.turns.view(DOC)!.members[0].dropped, null);
  assert.equal(s.turns.waitingFor(DOC, chat), null);
  s.turns.cursorFree(DOC, 'codex:other');
  assert.equal(s.turns.waitingFor(DOC, chat), null, '다른 대화가 받은 커서로는 깨우지 않는다');
  s.turns.cursorFree(DOC);
  assert.equal(s.turns.waitingFor(DOC, chat)!.wake, 2);
  s.turns.cursorFree(DOC);
  assert.equal(s.turns.waitingFor(DOC, chat)!.wake, 2);
  // 다른 AI 대화의 커서면 시계는 그대로 흐른다
  s.world.refuse = 'cursor_with_other_ai';
  await s.send(chat, { do: 'answer' });
  assert.equal(s.turns.view(DOC)!.members[0].cursor, false);
  s.time.advance(TURN_SILENT_MS);
  assert.equal(s.turns.view(DOC)!.reason, 'no_answer');
});

test('커서: 쥔 사람이 2분 동안 고치지 않으면 거두게 하고 깨운다. 그사이 고치면 그때부터 다시 잰다', async () => {
  const s = await running();
  const chat = 'codex:검토';
  let edited: number | null = s.time.clock.now();
  const asked: string[] = [];
  s.turns.editedAt = () => edited;
  // 서버는 커서를 거두고, 거둔 알림으로 그 자리에서 cursorFree 를 부른다
  s.turns.onQuietPerson = (d) => {
    asked.push(d);
    edited = null;
    s.turns.cursorFree(d);
  };
  assert.deepEqual([s.turns.cursorWaits(DOC, chat), s.turns.cursorWaits(DOC, CONTROL)], ['waits', null], '차례가 없는 대화는 해당하지 않는다');
  s.world.refuse = 'cursor_with_person';
  await s.send(chat, { do: 'answer' });
  s.time.advance(2 * MIN - 1);
  assert.deepEqual([asked, s.turns.cursorWaits(DOC, chat)], [[], 'waits']);
  edited = s.time.clock.now(); // 2분이 되기 바로 전에 돌아와 고쳤다
  s.time.advance(2 * MIN - 1);
  assert.deepEqual([asked, s.turns.waitingFor(DOC, chat)], [[], null]);
  s.time.advance(1);
  assert.deepEqual(asked, [DOC]);
  assert.equal(s.turns.view(DOC)!.members[0].cursor, false);
  assert.equal(s.turns.waitingFor(DOC, chat)!.wake, 2);
  s.time.advance(10 * MIN);
  assert.deepEqual(asked, [DOC], '한 번이다');
  // 이미 2분이 지난 커서면 쓰기가 바로 넘겨받아도 된다
  edited = s.time.clock.now() - 2 * MIN;
  assert.equal(s.turns.cursorWaits(DOC, chat), 'passes');
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.equal(s.turns.cursorWaits(DOC, chat), null, '끝난 토론에서는 거두지 않는다');
});

test('커서: 토론이 시작하기 전의 시간은 고치지 않은 것으로 보지 않는다', async () => {
  const s = await running();
  const started = s.time.clock.now();
  s.turns.editedAt = () => started - 10 * MIN;
  s.time.advance(2 * MIN - 1);
  assert.equal(s.turns.cursorWaits(DOC, 'codex:검토'), 'waits');
  s.time.advance(1);
  assert.equal(s.turns.cursorWaits(DOC, 'codex:검토'), 'passes');
});

test('커서: 다른 AI 의 커서를 기다리는데 사람이 가져가면 그 사람을 기다린다. 두고 가면 거두고, 그동안 조용한 것으로 보지 않는다', async () => {
  const s = await running(['가', '나'], { rounds: 3 });
  let edited: number | null = null;
  const asked: string[] = [];
  s.turns.editedAt = () => edited;
  s.turns.onQuietPerson = (d) => {
    asked.push(d);
    edited = null;
    s.turns.cursorFree(d);
  };
  s.world.refuse = 'cursor_with_other_ai';
  await s.send('codex:나', { do: 'answer' });
  const waits = () => s.turns.view(DOC)!.members.map((m) => m.cursor);
  assert.deepEqual(waits(), [false, false]);
  edited = s.time.clock.now();
  s.turns.cursorToPerson(DOC);
  assert.deepEqual(waits(), [false, true]);
  s.time.advance(2 * MIN);
  assert.deepEqual([asked, waits()], [[DOC], [false, false]]);
  assert.equal(s.turns.waitingFor(DOC, 'codex:나')!.wake, 2);
  // 거절을 적기 전에 사람이 가져갔어도 같다
  edited = s.time.clock.now();
  await s.send('codex:나', { do: 'answer' });
  assert.deepEqual(waits(), [false, true]);
});

test('커서: 0 으로 두면 거두지 않고 사람을 끝없이 기다린다', async () => {
  const s = await running(undefined, undefined, { cursorQuietMs: 0 });
  s.turns.editedAt = () => 0;
  s.turns.onQuietPerson = () => assert.fail('거두지 않는다');
  s.world.refuse = 'cursor_with_person';
  await s.send('codex:검토', { do: 'answer' });
  s.time.advance(3 * TURN_SILENT_MS);
  assert.deepEqual([s.turns.cursorWaits(DOC, 'codex:검토'), s.turns.view(DOC)!.members[0].cursor], ['waits', true]);
});

test('30분: 조용한 참가자는 빼고 진행 대화를 깨운다. 진행 대화가 조용하거나 참가자가 남지 않으면 no_answer 다', async () => {
  const s = await running(['가', '나'], { rounds: 3 });
  turnOf(await s.send('codex:가', { do: 'answer', agree: true }));
  s.time.advance(TURN_SILENT_MS);
  const v = s.turns.view(DOC)!;
  assert.deepEqual([v.state, v.members.map((m) => m.dropped), v.waiting], ['running', [null, 'quiet'], []]);
  const w = s.turns.waitingFor(DOC, CONTROL)!;
  assert.deepEqual([w.wake, w.dropped], [1, ['나']]);
  // 맡긴 참가자가 답 없이 빠졌으면 읽을 답이 없다. 진행 대화가 마지막에 쓴 글로 화면을 안다
  const alone = await running(['가', '나'], { to: ['나'] });
  alone.time.advance(TURN_SILENT_MS);
  assert.deepEqual(alone.turns.waitingFor(DOC, CONTROL)!.posts, [{ instance: 'p1', records: ['say-11'] }]);
  assert.match(turnWakeText(DOC, w), /Taken out after 30 quiet minutes: "나"/);
  assert.match((await refused(s.send('codex:나', { do: 'answer' }), 'turn_not_member')).message, /30 quiet minutes/);
  await refused(s.send(CONTROL, { do: 'give', to: ['나'] }), 'turn_name');
  // 남은 모두가 합의했으면 합의다
  assert.equal(turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } })).reason, 'agreed');

  const all = await running(['가', '나']);
  all.time.advance(TURN_SILENT_MS);
  assert.equal(all.turns.view(DOC)!.reason, 'no_answer');

  const control = await running();
  turnOf(await control.send('codex:검토', { do: 'answer' }));
  control.time.advance(TURN_SILENT_MS);
  assert.deepEqual([control.turns.view(DOC)!.reason, control.turns.view(DOC)!.members[0].dropped], ['no_answer', null]);
  assert.match(control.tool('codex:검토')!, /no_answer/);
  assert.equal(control.time.waiting(), 0, '끝난 뒤에는 기다림을 걸지 않는다');
});

test('다시 켜기: 상태와 깨운 횟수가 이어지고, 30분이 지난 것은 끝난다. 다른 작업이 된 것은 지운다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-'));
  try {
    const file = path.join(dir, 'turns.json');
    const clock = fakeClock();
    const s = await running(['가', '나'], {}, { store: new FileTurnStore(file), clock });
    s.tool('codex:가');
    clock.advance(TURN_REMIND_MS);
    s.tool('codex:가');
    s.turns.close();
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
    const same = { storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', trashed: false };
    const again = (work: typeof same | null | 'unknown', c = clock) => {
      const n = stage({ store: new FileTurnStore(file), clock: c, revision: s.world.revision, saved: s.world.saved });
      return n.turns.resume(async () => work).then(() => n);
    };
    const kept = fs.readFileSync(file, 'utf8');
    const n = await again(same);
    assert.equal(n.turns.waitingFor(DOC, 'codex:가'), null, '이미 받은 차례로 다시 깨우지 않는다');
    assert.equal(n.turns.waitingFor(DOC, 'codex:나')!.wake, 2);
    turnOf(await n.send('codex:가', { do: 'answer' }, { id: 'after-restart' }));
    n.turns.close();
    fs.writeFileSync(file, kept);
    assert.equal((await again('unknown')).turns.view(DOC)!.state, 'running', '저장소를 아직 열지 못했으면 둔다');
    for (const other of [null, { ...same, createdAt: '2027-01-01T00:00:00.000Z' }, { ...same, storage: 'other' }]) {
      fs.writeFileSync(file, kept);
      const gone = await again(other);
      assert.equal(gone.turns.view(DOC), null);
      assert.match(gone.logs.join(), /not the same work/);
      assert.ok(!gone.logs.join().includes('주제'));
    }
    fs.writeFileSync(file, kept);
    assert.equal((await again({ ...same, trashed: true })).turns.view(DOC)!.reason, 'work_gone');
    fs.writeFileSync(file, kept);
    clock.advance(TURN_SILENT_MS);
    assert.equal((await again(same)).turns.view(DOC)!.reason, 'no_answer');
    // 망가진 파일은 허락이 없는 것이다
    for (const bad of ['{', '{"format":"aic-turns/9","exchanges":[]}', '{"format":"aic-turns/1","exchanges":[{"id":"x"}]}']) {
      fs.writeFileSync(file, bad);
      const lines: string[] = [];
      assert.deepEqual(new FileTurnStore(file, (l) => lines.push(l)).read(), []);
      assert.equal(lines.length, 1);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('다시 켜기: 사람의 커서를 기다리던 토론은 30분이 지났어도 이어 가고 다시 깨운다. 함께 차례를 받은 조용한 참가자만 뺀다', async () => {
  const store = new MemoryTurnStore();
  const clock = fakeClock();
  const s = await running(['가', '나'], {}, { store, clock });
  s.world.refuse = 'cursor_with_person';
  assert.equal((await s.send('codex:가', { do: 'answer' })).ok, false);
  s.turns.close();
  clock.advance(TURN_SILENT_MS + MIN);
  const n = stage({ store, clock, revision: s.world.revision });
  await n.turns.resume(async () => ({ storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', trashed: false }));
  const v = n.turns.view(DOC)!;
  assert.deepEqual([v.state, v.waiting, v.members[0].cursor, v.members[1].dropped], ['running', ['가'], false, 'quiet']);
  assert.equal(n.turns.waitingFor(DOC, 'codex:가')!.wake, 2);
});

test('파일에 쓰지 못한 끝은 쓸 때까지 다시 쓰고, 코어를 끌 때 한 번 더 쓴다. 멈춘 토론이 다시 켠 뒤 되살아나지 않는다', async () => {
  const store = new MemoryTurnStore();
  const s = await running(['검토'], {}, { store });
  const write = store.write.bind(store);
  let tries = 0;
  const broken = () => { tries += 1; throw new Error('EPERM'); };
  const saved = () => store.read().map((e) => e.state);
  store.write = broken;
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.equal(s.turns.view(DOC)!.state, 'ended');
  assert.deepEqual(saved(), ['running']);
  s.time.advance(10_000);
  assert.ok(tries > 2, '짧은 간격으로 다시 쓴다');
  assert.equal(s.logs.filter((l) => l.includes('EPERM')).length, 1, '다시 쓸 때마다 적지는 않는다');
  store.write = write;
  s.time.advance(10_000);
  assert.deepEqual(saved(), ['ended']);
  assert.equal(s.time.waiting(), 0, '쓴 뒤에는 시계가 없다');

  // [안 하기] 도 같다. 끝내 쓰지 못하면 코어를 끌 때 한 번 더 쓰고 시계를 남기지 않는다
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토'] }));
  store.write = broken;
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  assert.equal(s.time.waiting(), 1);
  assert.equal(s.turns.view(DOC)!.reason, 'declined', '쓰지 못해도 화면은 마지막으로 끝난 것을 보인다');
  store.write = write;
  s.turns.close();
  assert.equal(s.time.waiting(), 0);
  assert.deepEqual(store.read().map((e) => e.reason), ['declined']);
  // 저장소를 빼며 지운 것도 같다
  const g = await running(['검토'], {}, { store: new MemoryTurnStore() });
  const gone = g.turns['store'];
  const real = gone.write.bind(gone);
  gone.write = broken;
  g.turns.forgetStorage('Default');
  g.turns.close();
  assert.equal(g.time.waiting(), 0, '끌 때도 쓰지 못하면 그만둔다');
  gone.write = real;
  assert.equal(gone.read().length, 1);
});

test('휴지통과 저장소 빼기는 토론을 끝내고 아무에게도 알리지 않는다', async () => {
  const s = await running();
  s.turns.workGone(DOC);
  assert.equal(s.turns.view(DOC)!.reason, 'work_gone');
  assert.equal(s.tool('codex:검토'), null);
  const t = await running();
  t.turns.forgetStorage('other');
  assert.equal(t.turns.view(DOC)!.state, 'running');
  t.turns.forgetStorage('Default');
  assert.equal(t.turns.view(DOC), null);
});

test('사람의 화면에 가는 모양과 깨우는 글에 대화 번호, 주제, 다른 AI 의 글이 없다', async () => {
  const s = stage();
  turnOf(await s.send(CONTROL, { do: 'ask', topic: 'SECRET TOPIC', words: ['처음 말씀'], members: ['검토'] }));
  turnOf(await s.join('codex:thread-1', '검토'));
  assert.equal(s.turns.view(DOC)!.members[0].pasteLine, pasteLine(DOC, '검토', s.code('검토')));
  assert.ok(!s.turns.view(DOC)!.members[0].pasteLine!.includes('SECRET'));
  for (const text of [JSON.stringify(s.turns.view(DOC))]) assert.ok(!text.includes('thread-1') && !text.includes(CONTROL), text);
  s.start();
  assert.ok(!JSON.stringify(s.turns.view(DOC)).includes('thread-1'));
  assert.equal(s.turns.view(DOC)!.members[0].pasteLine, null, '시작한 뒤에는 줄이 없다');
  const w = s.turns.waitingFor(DOC, 'codex:thread-1')!;
  const text = turnWakeText(DOC, w, { codexThread: 'T-1' });
  assert.ok(!JSON.stringify(w).includes('SECRET') && !text.includes('SECRET'));
  const lines = text.split('\n');
  assert.match(lines[0], /^AIC: it is your turn .*doc-1\. If read_changes says it is not your turn now, do nothing\.$/);
  assert.match(lines[1], /start_work .*"T-1"/);
  // read_changes 한 번이면 되고, 싣지 못한 것만 read_concept 로 읽는다. 쓸 화면도 말한다. 편집 화면은 다른 화면일 수 있다
  assert.match(text, /Read first: read_changes for work doc-1\. Its answer has the whole discussion screen \(instance "p1"\), the new texts in full \(records say-11\), your user's new answers and the base_revision for your text\. Use read_concept only for what the answer does not have\./);
  assert.match(text, /write your answer with apply_operation on work doc-1, instance "p1", and turn \{ do: "answer" \}/);
  assert.equal(s.turns.heldBy(DOC, 'codex:thread-1')!.give, w.give);
  assert.equal(s.turns.heldBy(DOC, CONTROL), null);
  assert.match(s.turns.stateFor(DOC, 'codex:thread-1')!.note, /Read the whole screen with read_concept \(instance "p1"\)/);
  assert.match(s.turns.stateFor(DOC, 'codex:thread-1', true)!.note, /Read the discussion screen in this answer, and with read_concept only what it does not have/);
  assert.match(s.tool('codex:thread-1')!, /Read the discussion with read_changes.*apply_operation with instance "p1" and turn \{ do: "answer" \}/);
  turnOf(await s.send('codex:thread-1', { do: 'answer' }));
  const back = turnWakeText(DOC, s.turns.waitingFor(DOC, CONTROL)!);
  assert.match(back, /\(instance "p1"\).*\(records say-12\)/);
  assert.match(back, /apply_operation on work doc-1, instance "p1": turn \{ do: "give", to: \[names\] \}/);
  // 답이 여럿이어도 화면은 한 번만 적는다. 글이 없는 차례면 읽을 record 를 적지 않는다
  assert.match(turnWakeText(DOC, { ...w, role: 'control', posts: [{ instance: 'p2', records: ['a1'] }, { instance: 'p2', records: ['a2', 'a3'] }] }), /\(instance "p2"\).*\(records a1, a2, a3\)/);
  assert.doesNotMatch(turnWakeText(DOC, { ...w, posts: [{ instance: 'p2', records: [] }] }), /in full/);
  const second = turnWakeText(DOC, { ...w, wake: 2 });
  assert.ok(!/reminder/.test(text) && /reminder.*do not wait: take an assumption, or write as unchecked what needs a permission, and answer now/.test(second));
  // 사용자 없이 이어 가는 규칙은 AI 에게 가는 글마다 있다. 가정은 허락이 아니고, 권한 창이 뜰 일은 하지 않는다
  for (const t of [text, second, back]) {
    assert.match(t, /Go on without your user: .*take the most sensible assumption and say it in your text; it is not permission\. Ask and report nothing in the chat/);
    assert.match(t, /need no permission.*Never get around a permission; write what you could not check as unchecked/);
    assert.match(t, /Propose no screen switch, storage or install, and do not ask for the cursor/);
  }
  // 질문함에는 진행 대화만, 끝내기 바로 앞에 한 번 남긴다. 의견이 갈리거나 횟수가 다 되어도 사용자를 부르지 않는다
  assert.match(text, /Leave no question in the question box/);
  assert.doesNotMatch(text, /core\.question\.add/);
  assert.match(back, /Just before finish, leave the few questions only your user can answer, theirs and yours, once, with core\.question\.add in a request of its own.*never wait/);
  assert.match(back, /Keep the points members leave for your user until the end/);
  // AIC 의 도구와 명령까지 막는 말로 읽히지 않게 한다
  for (const t of [text, second, back]) assert.match(t, /Besides the tools and commands of AIC, use only reading/);
  assert.match(pasteLine(DOC, '검토', 'abc'), /Besides the tools and commands of AIC, use nothing that needs my permission/);
  for (const r of ['stopped', 'no_answer'] as const) assert.match(endedNote(r), /what only your user can decide may still be in the texts/);
  for (const r of ['agreed', 'finished', 'declined', 'work_gone'] as const) assert.equal(endedNote(r), endedText(r));
  assert.match(back, /Decide disagreements yourself\. If the rounds run out, close with your decision and the other views as still open/);
  assert.match(pasteLine(DOC, '검토', 'abc'), /do not ask me anything in this chat or wait for me: take an assumption/);
  assert.doesNotMatch(pasteLine(DOC, '검토', 'abc'), /core\.question\.add/);
  for (const note of [TURN_NOTES.asked(null), TURN_NOTES.joined('검토', null)]) assert.match(note, /do not ask your user in the chat or wait for an answer/);
  assert.match(TURN_NOTES.asked(null), /pick an open chat for each member from the list, then press Start\. For a chat that is not in the list/, '창의 첫 방법을 먼저 알린다');
  assert.match(TURN_NOTES.finished, /each question they have not answered with the assumption/);
  assert.match(turnWakeText(DOC, w, { restart: 'aic watch --chat c' }), /^This command has ended\. First start it again in the background \(in PowerShell, put & at the very front\), or the next turn cannot reach you: aic watch --chat c/);
  assert.ok(!/[—·]/.test(text));
});

test('참가자의 watch 에는 진행 대화를 깨울 수 있는 동안 사람의 선택과 옮기기 제안을 주지 않는다. 참가자의 쓰기는 늘 참가자 이름이다', async () => {
  const s = await running();
  let control: string | null = null;
  s.turns.unreachable = (_d, chat) => (chat === CONTROL ? control : null);
  assert.deepEqual([s.turns.heldBack(DOC, 'codex:검토'), s.turns.heldBack(DOC, CONTROL), s.turns.heldBack(DOC, 'codex:x')], [true, false, false]);
  control = 'watch_missing';
  assert.equal(s.turns.heldBack(DOC, 'codex:검토'), false);
  // 진행 대화의 watch 에 건넨 것은 그 watch 가 그것으로 끝난 뒤에도 진행 대화가 붙어 있는 동안 감춘다. 그 뒤에 온 것은 감추지 않는다
  let open = true;
  s.turns.connected = (chat) => chat === CONTROL && open;
  assert.equal(s.turns.heldBack(DOC, 'codex:검토', 's1'), false, '건네지 않은 것');
  assert.equal(s.turns.heldBack(DOC, CONTROL, 's1'), false);
  assert.deepEqual(['s1', 's2', null].map((n) => s.turns.heldBack(DOC, 'codex:검토', n)), [true, false, false]);
  open = false;
  assert.equal(s.turns.heldBack(DOC, 'codex:검토', 's1'), false);
  open = true;
  assert.equal(s.turns.heldBack(DOC, 'codex:검토', 's1'), false, '진행 대화가 닫히면 잊는다');
  assert.deepEqual(s.turns.writerOf(DOC, 'codex:검토'), { kind: 'ai', name: '검토', app: 'Codex' });
  assert.equal(s.turns.writerOf(DOC, CONTROL), undefined);
  assert.equal(s.turns.running('codex:검토'), true);
  assert.equal(s.turns.workFor('codex:검토'), DOC);
  s.tool('codex:검토');
  assert.equal(s.turns.workFor('codex:검토'), null);
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.deepEqual([s.turns.running('codex:검토'), s.turns.writerOf(DOC, 'codex:검토'), s.turns.chats()], [false, undefined, []]);
});

test('AI 가 빈 역할을 스스로 맡는다(chat-receiver.md 3절): 코드 없이 이름만 준다. 이미 맡은 역할은 거절하고, 사람이 붙여 넣은 줄은 바꾼다. [시작] 은 사람만이다', async () => {
  const s = stage();
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['QA-1', '검토'] }));
  assert.deepEqual(s.turns.view(DOC)!.members.map((m) => m.joinedBy), [null, null]);
  // 빈 역할과 맡는 방법은 번호를 아는 토론 밖의 대화에만 알린다
  assert.match(s.turns.stateFor(DOC, 'codex:a')!.note, /"QA-1".*"검토"/);
  assert.doesNotMatch(s.turns.stateFor(DOC, null)!.note, /QA-1/);
  assert.doesNotMatch(s.turns.stateFor(DOC, CONTROL)!.note, /QA-1/);
  const seen = s.turns.view(DOC)!.seen;
  const joined = turnOf(await s.send('codex:a', { do: 'join', as: ' qa-1 ' }));
  assert.match(joined.note, /You joined as "QA-1"/);
  assert.deepEqual([joined.state, s.turns.view(DOC)!.members.map((m) => [m.joined, m.joinedBy])], ['waiting', [[true, 'self'], [false, null]]]);
  assert.throws(() => s.start({ seen }), (e: unknown) => e instanceof AicError, '옛 화면의 [시작] 은 거절한다');
  assert.match((await refused(s.send('codex:b', { do: 'join', as: 'QA-1' }), 'turn_role_taken')).message, /검토/);
  await refused(s.send('codex:a', { do: 'join', as: '검토' }), 'turn_name');
  await refused(s.send(CONTROL, { do: 'join', as: '검토' }), 'turn_name');
  // 사람이 붙여 넣은 줄은 맡은 대화를 바꾼다. 앞의 대화는 밖이다
  turnOf(await s.join('codex:b', 'QA-1'));
  assert.equal(s.turns.view(DOC)!.members[0].joinedBy, 'line');
  assert.equal(s.turns.partOf(DOC, 'codex:a'), null);
  assert.deepEqual([s.turns.partOf(DOC, 'codex:b'), s.turns.partOf(DOC, CONTROL)], [{ leads: false, role: 'QA-1' }, { leads: true, role: null }]);
  // 스스로 맡은 대화에 사람이 그 줄을 주면 사람이 정한 것이 되고 화면에 알린다
  turnOf(await s.send('codex:a', { do: 'join', as: '검토' }));
  const changes = s.changes.length;
  turnOf(await s.join('codex:a', '검토'));
  assert.deepEqual([s.turns.view(DOC)!.members[1].joinedBy, s.changes.length], ['line', changes + 1]);
  assert.doesNotMatch(s.turns.stateFor(DOC, 'codex:c')!.note, /free/i, '빈 역할이 없으면 말하지 않는다');
  s.start();
  await refused(s.send('codex:c', { do: 'join', as: '검토' }), 'turn_not_member');
});

test('joinedBy 가 없는 옛 turns.json 을 그대로 읽고, 그때 들어온 것은 사람이 붙여 넣은 것으로 본다', async () => {
  const store = new MemoryTurnStore();
  const s = stage({ store });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '보안'] }));
  turnOf(await s.join('codex:a', '검토'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-old-'));
  try {
    const file = path.join(dir, 'turns.json');
    const from = new FileTurnStore(file);
    from.write(store.read());
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const m of raw.exchanges[0].members) delete m.joinedBy;
    fs.writeFileSync(file, JSON.stringify(raw));
    const again = stage({ store: new FileTurnStore(file) });
    assert.deepEqual(again.turns.view(DOC)!.members.map((m) => [m.name, m.joinedBy]), [['검토', 'line'], ['보안', null]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 사람이 화면에서 대화를 골라 바로 시작한다. 대화는 codex:<이름> 이다. */
function opens(s: ReturnType<typeof stage>, names = ['검토', '설계'], more: { topic?: string; rounds?: number; lead?: string; members?: Array<{ chat: string; app: string; name: string }>; doc?: string } = {}) {
  return s.turns.open(more.doc ?? DOC, {
    topic: more.topic ?? '앱을 만들 것인가',
    instance: 'p1',
    ...(more.rounds === undefined ? {} : { rounds: more.rounds }),
    lead: { chat: more.lead ?? CONTROL, app: 'Claude Code' },
    members: more.members ?? names.map((name) => ({ chat: `codex:${name}`, app: 'Codex', name })),
    work: async () => ({ latest: `h${s.world.revision}`, storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', people: ['rawdev'], talks: [] }),
  });
}

test('사람이 화면에서 시작한다: 바로 돌고 첫 차례는 진행 대화다. 여는 글의 재료는 그 차례에만 있고 플러그인에는 첫 give 에만 알린다', async () => {
  const s = stage();
  await opens(s, ['검토', '설계'], { rounds: 2 });
  const v = s.turns.view(DOC)!;
  assert.deepEqual([v.state, v.openedBy, v.round, v.rounds, v.control.holds, v.members.map((m) => m.holds)], ['running', 'person', 0, 2, true, [false, false]]);
  assert.deepEqual([s.turns.waitingFor(DOC, 'codex:검토'), s.turns.waitingFor(DOC, 'codex:설계')], [null, null], '차례가 오기 전에는 아무 말도 하지 않는다');
  const first = s.turns.waitingFor(DOC, CONTROL)!;
  assert.deepEqual([first.role, first.give, first.opening, first.posts], ['control', 0, { topic: '앱을 만들 것인가', members: ['검토', '설계'] }, [{ instance: 'p1', records: [] }]]);

  const woken = turnWakeText(DOC, first);
  for (const part of ['Your user started this discussion on the AIC screen and picked you to lead it', `in your user's own words: "앱을 만들 것인가"`, '"검토", "설계"', 'up to 2 times', 'read_changes', 'in ONE apply_operation request', 'turn { do: "give"', 'end your reply', 'Rules\n']) assert.ok(woken.includes(part), `${part}\n${woken}`);
  assert.ok(!/Round 0|round 0|You asked for|records \)/.test(woken), woken);
  assert.match(turnWakeText(DOC, { ...first, wake: 2 }), /This is a reminder/);
  for (const from of ['read_changes', 'given', 'read_concept'] as const) {
    const note = yourTurnNote(first, from);
    assert.ok(note.includes('"앱을 만들 것인가"') && note.includes('in ONE apply_operation request') && !/round 0/i.test(note), note);
  }

  turnOf(await s.send(CONTROL, { do: 'give', to: ['검토', '설계'] }));
  assert.deepEqual(s.world.saves.at(-1)!.facts.turn, { do: 'give', opening: true });
  assert.deepEqual(s.turns.waitingFor(DOC, 'codex:검토')!.posts, [{ instance: 'p1', records: ['say-11'] }]);
  assert.equal(s.turns.waitingFor(DOC, 'codex:검토')!.opening, undefined);
  for (const name of ['검토', '설계']) turnOf(await s.send(`codex:${name}`, { do: 'answer' }));
  const second = s.turns.waitingFor(DOC, CONTROL)!;
  assert.equal(second.opening, undefined);
  assert.match(turnWakeText(DOC, second), /Round 1 of 2\. You lead this discussion\./);
  assert.ok(!turnWakeText(DOC, second).includes('앱을 만들'), '여는 차례가 지나면 주제를 싣지 않는다');
  turnOf(await s.send(CONTROL, { do: 'give', to: ['검토'] }));
  assert.deepEqual(s.world.saves.at(-1)!.facts.turn, { do: 'give' });
  turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } }));
  assert.equal(s.turns.view(DOC)!.state, 'ended');
});

test('AI 가 요청한 토론에는 여는 차례도 opening 도 없고, 주제는 깨우는 글에 싣지 않는다', async () => {
  const s = await running();
  turnOf(await s.send('codex:검토', { do: 'answer' }));
  const w = s.turns.waitingFor(DOC, CONTROL)!;
  assert.equal(w.opening, undefined);
  assert.match(turnWakeText(DOC, w), /You lead this discussion\./);
  turnOf(await s.send(CONTROL, { do: 'give', to: ['검토'] }));
  assert.ok(s.world.saves.every((x) => x.facts.turn?.opening === undefined));
});

test('사람이 화면에서 시작하지 못하는 때: 까닭마다 아무것도 생기지 않는다', async () => {
  const s = stage();
  const m = (chat: string, name: string) => ({ chat, app: 'Codex', name });
  const bad = async (p: Promise<void>, reason: string, code?: string) => {
    await refused(p, reason, code);
    assert.equal(s.turns.view(DOC), null, reason);
  };
  await bad(opens(s, []), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, ['a', 'b', 'c', 'd', 'e']), 'INVALID_INPUT', 'INVALID_INPUT');
  for (const topic of ['두\n줄', ...HIDDEN]) await bad(opens(s, ['검토'], { topic }), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, ['검토'], { topic: '  ' }), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, ['검토', '검토']), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, ['rawdev']), 'turn_name_person', 'INVALID_INPUT');
  await bad(opens(s, ['claude code']), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, ['a"b']), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, [], { members: [m(CONTROL, '검토')] }), 'INVALID_INPUT', 'INVALID_INPUT');
  await bad(opens(s, [], { members: [m('codex:a', '검토'), m('codex:a', '설계')] }), 'INVALID_INPUT', 'INVALID_INPUT');
  s.turns.unpickable = (_d, chat) => (chat === 'codex:설계' ? 'watch_missing' : null);
  await bad(opens(s), 'turn_not_ready');
  s.turns.unpickable = () => null;

  // 다른 작업의 토론에 든 대화는 고를 수 없다. 끝나면 된다
  await opens(s, ['검토'], { doc: 'doc-2', lead: 'claude:other' });
  await bad(opens(s), 'turn_chat_busy');
  s.turns.stop('doc-2', s.turns.view('doc-2')!.id);

  // 두 번 눌러도 하나다
  const twice = await Promise.allSettled([opens(s), opens(s)]);
  assert.deepEqual(twice.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal((twice[1] as PromiseRejectedResult).reason.reason, 'turn_waiting');
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.equal(s.turns.waitingFor(DOC, CONTROL)?.opening, undefined);
  await opens(s, ['검토']);
  assert.equal(s.turns.view(DOC)!.state, 'running');
});

test('사람이 시작한 토론도 다시 켠 뒤 이어지고, openedBy 가 없는 옛 파일은 AI 가 요청한 것이다. 모르는 값이면 버린다', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'turns.json');
  const s = stage({ store: new FileTurnStore(file) });
  await opens(s, ['검토']);
  const again = () => stage({ store: new FileTurnStore(file), clock: s.time }).turns;
  assert.deepEqual(again().waitingFor(DOC, CONTROL)!.opening, { topic: '앱을 만들 것인가', members: ['검토'] });
  const saved = fs.readFileSync(file, 'utf8');
  assert.match(saved, /"openedBy": ?"person"/);
  fs.writeFileSync(file, saved.replace(/"openedBy": ?"person",?/, ''));
  assert.equal(again().waitingFor(DOC, CONTROL)!.opening, undefined);
  fs.writeFileSync(file, saved.replace(/"openedBy": ?"person"/, '"openedBy": "x"'));
  assert.equal(again().view(DOC), null);
});

test('사람이 목록에서 역할에 대화를 넣는다: 줄을 붙여 넣은 것과 같고 바꿀 수 있다. 한 대화는 역할 하나이고 시작 뒤에는 안 된다', async () => {
  const s = stage();
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['검토', '설계'] }));
  const v = () => s.turns.view(DOC)!;
  const assign = (chat: string, member: string, seen = v().seen) => s.turns.assign(DOC, { id: v().id, member, seen, to: { chat, app: 'Codex' } });
  const before = v().seen;
  assign('codex:a', '검토');
  assert.deepEqual([v().members[0].app, v().members[0].joinedBy, v().startable], ['Codex', 'line', false]);
  assert.notEqual(v().seen, before);
  await thrown(() => assign('codex:b', '검토', before), 'turn_changed');
  await thrown(() => assign('codex:a', '설계'), 'turn_chat_taken');
  await thrown(() => assign(CONTROL, '설계'), 'turn_chat_taken');
  await refused((async () => assign('codex:b', '없음'))(), 'TARGET_NOT_FOUND', 'TARGET_NOT_FOUND');
  assign('codex:b', '검토');
  assert.deepEqual([s.turns.partOf(DOC, 'codex:a'), s.turns.partOf(DOC, 'codex:b')], [null, { leads: false, role: '검토' }]);
  assign('codex:a', '설계');
  s.start();
  assert.equal(s.turns.waitingFor(DOC, 'codex:b')!.name, '검토');
  await thrown(() => assign('codex:c', '검토'), 'turn_started');
});

test('100회: 사람만 고른다. 요청의 기록은 대화마다 마지막 것만 남아 파일이 늘지 않고, 버린 요청이 다시 와도 차례를 넘기지 않는다', async (t) => {
  for (const ok of [1, 10, 100]) assert.equal(personRounds(ok), ok);
  assert.equal(personRounds(undefined), undefined);
  for (const no of [0, 11, 99, 101, 1.5, '100', null]) assert.throws(() => personRounds(no), /from 1 to 10, or 100/, String(no));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-100-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'turns.json');
  const writes = { count: 0, ms: 0 };
  const store = new FileTurnStore(file);
  const timed: TurnStore = {
    read: () => store.read(),
    write: (all) => {
      const from = performance.now();
      store.write(all);
      writes.count += 1;
      writes.ms += performance.now() - from;
    },
  };
  const names = ['가', '나', '다', '라'];
  const s = stage({ store: timed });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: names }));
  for (const name of names) turnOf(await s.join(`codex:${name}`, name));
  s.start({ rounds: 100 });
  let early = 0;
  for (let round = 1; round <= 100; round += 1) {
    for (const name of names) {
      s.time.advance(1000);
      s.tool(`codex:${name}`);
      turnOf(await s.send(`codex:${name}`, { do: 'answer', agree: true }, { id: `${name}-${round}` }));
    }
    // 방금 보낸 요청이 다시 오면 같은 답이다
    turnOf(await s.send('codex:라', { do: 'answer', agree: true }, { id: `라-${round}` }));
    if (round === 10) early = fs.statSync(file).size;
    if (round === 100) break;
    turnOf(await s.send(CONTROL, { do: 'give', to: names }));
    if (round === 50) {
      await refused(s.send('codex:가', { do: 'answer', agree: true }, { id: '가-1' }), 'turn_needs_write');
      assert.equal(s.turns.view(DOC)!.waiting.length, 4);
    }
  }
  await refused(s.send(CONTROL, { do: 'give', to: names }), 'turn_no_rounds');
  assert.ok(fs.statSync(file).size < early * 1.1, `${early} -> ${fs.statSync(file).size}`);
  const kept = store.read()[0].requests;
  assert.ok(kept.length <= 15 && kept.some((r) => r.id === '가-100') && !kept.some((r) => r.id === '가-1'));
  assert.equal(turnOf(await s.send(CONTROL, { do: 'finish', result: { answer: '결론' } })).reason, 'agreed');
  t.diagnostic(`turns.json: ${writes.count} writes, ${(writes.ms / writes.count).toFixed(2)} ms each, ${fs.statSync(file).size} bytes`);
});

/** 앞 토론의 대화를 아는 서버처럼 답한다. */
const remember = (s: ReturnType<typeof stage>, chats: Record<string, string>) => {
  s.turns.before = (_doc, role) => (chats[role] ? { chat: chats[role], app: 'Codex' } : null);
};
const joinedBy = (s: ReturnType<typeof stage>) => s.turns.view(DOC)!.members.map((m) => m.joinedBy);

test('요청할 때 앞 토론의 대화를 같은 역할에 넣는다. 고를 수 없는 대화, 다른 토론에 든 대화, 요청한 대화는 넣지 않고, 시작은 사람이 누른다', async () => {
  const s = stage();
  const stuck = 'codex:stuck';
  s.turns.unpickable = (_doc, chat) => (chat === stuck ? 'watch_missing' : null);
  await s.turns.open('doc-2', { topic: '다른 일', instance: 'p1', lead: { chat: 'claude:z', app: 'Claude Code' }, members: [{ chat: 'codex:busy', app: 'Codex', name: '검토' }], work: async () => ({ latest: 'h1', storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', people: [], talks: [] }) });
  remember(s, { 가: 'codex:a', 나: stuck, 다: 'codex:busy', 라: CONTROL });
  const { note, state } = turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '나', '다', '라'] }));
  assert.deepEqual([state, joinedBy(s)], ['waiting', ['before', null, null, null]]);
  assert.match(note, /already put the chats of the last discussion in this role: "가"\. Tell your user: in the discussion window of AIC, check that chat, pick an open chat for the rest \("나", "다", "라"\) from the list, then press Start\. For a chat/);
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  // 한 대화는 한 자리만 채운다. 모두 채우면 고르라는 말이 없다
  remember(s, { 가: 'codex:a', 나: 'codex:b', 다: 'codex:a' });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '다'] }));
  assert.deepEqual(joinedBy(s), ['before', null]);
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  const all = turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '나'] })).note;
  assert.match(all, /these roles: "가", "나"\. Tell your user: in the discussion window of AIC, check those chats, then press Start\./);
  assert.equal(s.turns.view(DOC)!.startable, true);
  s.start();
  assert.deepEqual([s.turns.view(DOC)!.state, s.turns.view(DOC)!.waiting], ['running', ['가', '나']]);
  // 채운 것이 없으면 글이 그대로다
  assert.equal(TURN_NOTES.asked(null, [], ['가']), TURN_NOTES.asked(null));
});

test('미리 넣은 표시: 사람이 고르거나 줄을 붙여 넣으면 사람이 정한 것이 되고, 이름만 다시 보내면 그대로다. 빼면 없어진다', async () => {
  const s = stage();
  remember(s, { 가: 'codex:a', 나: 'codex:b', 다: 'codex:c' });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '나', '다'] }));
  assert.deepEqual(joinedBy(s), ['before', 'before', 'before']);
  turnOf(await s.send('codex:a', { do: 'join', as: '가' }));
  assert.equal(joinedBy(s)[0], 'before');
  const changes = s.changes.length;
  turnOf(await s.join('codex:a', '가'));
  assert.deepEqual([joinedBy(s)[0], s.changes.length], ['line', changes + 1], '화면에 알린다');
  const v = s.turns.view(DOC)!;
  s.turns.assign(DOC, { id: v.id, member: '나', seen: v.seen, to: { chat: 'codex:x', app: 'Codex' } });
  s.turns.drop(DOC, v.id, '다');
  assert.deepEqual(joinedBy(s), ['line', 'line', null]);
});

test('미리 넣은 대화는 다른 역할로 옮길 수 있다. 고르거나 줄을 붙여 넣으면 앞의 역할이 비고, 사람이 정한 역할과 AI 스스로는 옮기지 못한다', async () => {
  const s = stage();
  remember(s, { fable: 'codex:a', sol: 'codex:b' });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['fable', 'sol', 'astra'] }));
  const chats = () => ['fable', 'sol', 'astra'].map((r) => s.turns.holderOf(DOC, r));
  const assign = (member: string, chat: string) => { const v = s.turns.view(DOC)!; s.turns.assign(DOC, { id: v.id, member, seen: v.seen, to: { chat, app: 'Codex' } }); };
  // 둘을 서로 바꾼다
  assign('fable', 'codex:b');
  assert.deepEqual([chats(), joinedBy(s)], [['codex:b', null, null], ['line', null, null]]);
  assign('sol', 'codex:a');
  assert.deepEqual(chats(), ['codex:b', 'codex:a', null]);
  assert.throws(() => assign('astra', 'codex:a'), /already has another part/, '사람이 정한 역할이다');
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['fable', 'sol', 'astra'] }));
  await refused(s.send('codex:a', { do: 'join', as: 'astra' }), 'turn_name');
  turnOf(await s.join('codex:a', 'astra'));
  assert.deepEqual([chats(), joinedBy(s)], [[null, 'codex:b', 'codex:a'], [null, 'before', 'line']]);
  await refused(s.join('codex:a', 'fable'), 'turn_name');
  assert.throws(() => assign('sol', CONTROL), /already has another part/);
  // 시작한 뒤에는 옮기지 못한다
  assign('fable', 'codex:c');
  const line = `fable-${s.code('fable')}`;
  s.start();
  await refused(s.send('codex:b', { do: 'join', as: line }), 'turn_name');
  assert.deepEqual(chats(), ['codex:c', 'codex:b', 'codex:a']);
});

test('turns.json: 미리 넣은 표시는 따로 둔 칸이고 옛 코어가 읽는 값은 line 이다. 시작하면 대화마다 몫을 알리고, 거절한 토론은 알리지 않는다', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-before-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'turns.json');
  const s = stage({ store: new FileTurnStore(file) });
  const talks: unknown[] = [];
  s.turns.onStart = (talk) => talks.push(talk);
  remember(s, { 가: 'codex:a' });
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '나', '다'] }));
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')).exchanges[0].members;
  assert.deepEqual(raw.map((m: any) => [m.joinedBy, m.before]), [['line', true], [null, undefined], [null, undefined]]);
  const again = () => stage({ store: new FileTurnStore(file), clock: s.time }).turns;
  assert.equal(again().view(DOC)!.members[0].joinedBy, 'before');
  assert.deepEqual(again().startedTalks(), []);
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  assert.deepEqual(talks, []);
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['가', '나', '다'] }));
  turnOf(await s.join('codex:b', '나'));
  s.turns.drop(DOC, s.turns.view(DOC)!.id, '다');
  s.start();
  const parts = [{ chat: CONTROL, leads: true, role: null }, { chat: 'codex:a', leads: false, role: '가' }, { chat: 'codex:b', leads: false, role: '나' }];
  const talk = { document: DOC, storage: 'Default', documentCreatedAt: '2026-12-23T00:00:00.000Z', at: s.time.clock.now(), parts };
  assert.deepEqual(talks, [talk]);
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  assert.deepEqual(again().startedTalks(), [talk], '끝난 토론에서도 옮긴다');
  // 새 요청이 기다리는 동안에도 마지막으로 시작한 것은 앞의 토론이다
  turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['처음 말씀'], members: ['라'] }));
  assert.deepEqual(again().startedTalks(), [talk]);
  await opens(s, ['검토']).catch(() => undefined);
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  await opens(s, ['검토']);
  assert.equal(talks.length, 2, '사람이 화면에서 시작한 것도 알린다');
});

// ---- 토론의 맥락: 요청과 끝의 검사, 기록을 한 번 적기 ----

/** 다른 Promise 가 모두 돌 때까지 기다린다. */
const settled = () => new Promise((r) => setImmediate(r));
const RESULT = { answer: '처음 물은 것의 답', aside: [{ what: '게임', why: '곁가지다' }] };
const talkOf = (id: string, more: Partial<TalkView> = {}): TalkView => ({
  id, revision: 'h5', exchange: `turn-${id}`, topic: `${id} 의 주제`, screen: 'p1', first: { text: '처음 말씀', by: 'person' }, words: [], leavesOut: [], ended: 'finished', startedAt: '2026-12-20T00:00:00.000Z', endedAt: '2026-12-21T00:00:00.000Z', ...more,
});
/** 적은 기록을 모은다. fail 이 참인 동안 적지 못한다. */
function writer(s: { turns: Turns }) {
  const w = { talks: [] as EndedTalk[], tries: 0, fail: false, hold: null as Promise<void> | null };
  s.turns.writeTalk = async (t) => {
    w.tries += 1;
    if (w.hold) await w.hold;
    if (w.fail) throw new Error('disk full');
    w.talks.push(t);
  };
  return w;
}

test('맥락: ask 에 words 가 없거나 앞 토론이 있는데 after 가 없으면 저장 전에 거절한다. 거절은 온전한 모양과 앞 토론 셋을 적는다', async () => {
  const s = stage({ talks: ['talk1', 'talk2', 'talk3', 'talk4'].map((id) => talkOf(id)) });
  const ask = (more: object) => s.send(CONTROL, { do: 'ask', topic: '주제', members: ['검토'], ...more } as TurnRequest);
  for (const more of [{ words: ['말'] }, { words: ['말'], after: 'talk9' }]) {
    const e = await refused(ask(more), 'turn_needs_after');
    assert.match(e.message, /saved nothing.*do: "ask", topic, members: \[names\], after: "new" \| "talk1", words: \[texts\].*The newest: talk4, "talk4 의 주제", 2026-12-21, first saying "처음 말씀"; talk3.*; talk2,/);
    assert.ok(!e.message.includes('talk1,'), '새것 셋만 적는다');
  }
  for (const words of [undefined, []]) assert.match((await refused(ask({ after: 'new', words }), 'turn_needs_words')).message, /saved nothing.*From memory:|From memory:.*saved nothing/);
  for (const more of [{ words: ['가\u200b'] }, { words: [''] }, { words: Array(21).fill('말') }, { words: ['가'.repeat(2001)] }, { words: Array(7).fill('가'.repeat(2000)) }, { words: ['말'], leavesOut: [{ what: '가', why: '나\u202e' }] }]) {
    await refused(ask({ after: 'new', ...more }), 'INVALID_INPUT', 'INVALID_INPUT');
  }
  assert.deepEqual([s.world.saves.length, s.turns.view(DOC)], [0, null]);
  turnOf(await ask({ after: 'talk2', words: ['첫 줄\r\n둘째 줄', '처음 말씀'], leavesOut: [{ what: '게임', why: '곁가지' }] }));
  // 이어 가면 처음 말씀은 앞 토론의 것이고, 다시 적은 처음 말씀은 되풀이하지 않는다
  assert.deepEqual(s.turns.view(DOC)!.talk, { after: 'talk2', first: { text: '처음 말씀', by: 'person' }, words: [{ text: '첫 줄\n둘째 줄', by: 'ai' }], leavesOut: [{ what: '게임', why: '곁가지' }] });
  assert.ok(!('talk' in s.turns.limitedView(DOC)!));
});

test('맥락: 가져온 기록은 after 로 고르지 못하고, 앞 토론이 있는 것으로도 보지 않는다', async () => {
  const s = stage({ talks: [talkOf('talk1', { imported: true })] });
  assert.match((await refused(s.send(CONTROL, { do: 'ask', topic: '주제', after: 'talk1', words: ['말'], members: ['검토'] }), 'turn_needs_after')).message, /set after to "new".*Only the person can choose/);
  assert.equal(s.world.saves.length, 0);
  s.turns.talkedBefore = () => true;
  assert.match(turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', words: ['말'], members: ['검토'] })).note, /had a discussion before that AIC has no record of/);
  // 시작한 뒤에도 남고 기록에도 적힌다. 시작하면 이 토론도 앞서 한 토론이 되어 다시 알아낼 수 없다
  const w = writer(s);
  turnOf(await s.join('codex:a', '검토'));
  s.start({ choice: { after: 'new' }, talks: [] } as never);
  assert.equal(s.turns.talkFor(DOC, 'codex:a')!.talk.unrecorded, true);
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  await settled();
  assert.equal(w.talks[0].content.unrecorded, true);
});

test('기록: 끝난 것을 turns.json 에 쓰지 못한 동안에는 적지 않는다. 그대로 꺼지면 되살아난 토론의 끝을 적는다', async () => {
  const store = new MemoryTurnStore();
  const write = store.write.bind(store);
  const broken = () => { throw new Error('EBUSY'); };
  const s = await running(['검토'], {}, { store });
  const w = writer(s);
  store.write = broken;
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  await settled();
  s.time.advance(TALK_RETRY_MS);
  await settled();
  assert.equal(w.tries, 0);
  await refused(s.send(CONTROL, { do: 'ask', topic: '다음', after: 'new', words: ['말'], members: ['검토'] }), 'turn_talk_not_saved');
  // 꺼진 뒤 다시 켠 코어가 읽을 파일에서는 아직 돈다
  assert.deepEqual(store.read().map((e) => e.state), ['running']);
  store.write = write;
  s.time.advance(TALK_RETRY_MS);
  await settled();
  assert.deepEqual([store.read().map((e) => e.state), w.talks.map((t) => t.content.ended)], [['ended'], ['stopped']]);
});

test('맥락: 시작 창에서 지우기, 덧붙이기, 빼지 않기, 다른 토론에 잇기. 새로 시작하면 남은 첫 말이 처음 말씀이다', async () => {
  const talks = [talkOf('talk1', { result: { answer: '답', aside: [{ what: '전단', why: '비싸다' }] } }), talkOf('talk2', { after: 'talk1', ended: 'stopped' })];
  const waiting = async () => {
    const s = stage({ talks });
    turnOf(await s.send(CONTROL, { do: 'ask', topic: '주제', after: 'new', words: ['하나', '둘', '셋'], leavesOut: [{ what: '게임', why: '곁가지' }], members: ['검토'] }));
    turnOf(await s.join('codex:a', '검토'));
    return s;
  };
  const a = await waiting();
  for (const choice of [{ after: 'talk7' }, { after: 'new', removed: [3] }, { after: 'new', removed: [0, 1, 2] }, { after: 'new', cover: [1] }, { after: 'new', coverAside: [0] }, { after: 'talk2', more: '가\u200b' }]) {
    assert.throws(() => a.start({ choice, talks } as never), AicError, JSON.stringify(choice));
    assert.equal(a.turns.view(DOC)!.state, 'waiting');
  }
  a.start({ choice: { after: 'new', removed: [0], more: ' 더 할 말 ', cover: [0] }, talks } as never);
  assert.deepEqual(a.turns.view(DOC)!.talk, { after: null, first: { text: '둘', by: 'ai' }, words: [{ text: '셋', by: 'ai' }, { text: '더 할 말', by: 'person' }], leavesOut: [{ what: '게임', why: '곁가지', cover: true }] });
  // 미뤄 둔 것은 이어진 토론 가운데 결론이 있는 가장 새것의 것이다
  const b = await waiting();
  b.start({ choice: { after: 'talk2', coverAside: [0] }, talks } as never);
  assert.deepEqual(b.turns.view(DOC)!.talk, { after: 'talk2', first: { text: '처음 말씀', by: 'person' }, words: ['하나', '둘', '셋'].map((text) => ({ text, by: 'ai' })), leavesOut: [{ what: '게임', why: '곁가지' }, { what: '전단', why: '비싸다', cover: true }] });
});

test('맥락: 처음 받는 차례에만 온전하다. 둘째 맡기기에 처음 불린 참가자도 온전히 받고, 진행 대화는 처음 차례를 줄 때까지다', async () => {
  const s = await running(['가', '나'], { to: ['가'] });
  const full = (chat: string) => s.turns.talkFor(DOC, chat)?.full;
  assert.deepEqual([full('codex:가'), full('codex:나'), full(CONTROL)], [true, undefined, undefined]);
  turnOf(await s.send('codex:가', { do: 'answer' }));
  assert.equal(full(CONTROL), true);
  turnOf(await s.send(CONTROL, { do: 'give', to: ['가', '나'] }));
  assert.deepEqual([full('codex:가'), full('codex:나')], [false, true]);
  turnOf(await s.send('codex:가', { do: 'answer' }));
  turnOf(await s.send('codex:나', { do: 'answer' }));
  assert.equal(full(CONTROL), false);
});

test('기록: 합의, 한도, 멈추기, 조용함은 한 번씩 적고, 안 하기와 휴지통은 적지 않는다. result 가 없으면 저장 전에 거절한다', async () => {
  const s = await running(['검토']);
  const w = writer(s);
  turnOf(await s.send('codex:검토', { do: 'answer', agree: true }));
  const saves = s.world.saves.length;
  assert.match((await refused(s.send(CONTROL, { do: 'finish' }), 'turn_needs_result')).message, /do: "finish", result: \{ answer, aside\?/);
  assert.equal(s.world.saves.length, saves);
  turnOf(await s.send(CONTROL, { do: 'finish', result: RESULT }, { id: 'end' }));
  assert.equal(w.talks.length, 1);
  const { content } = w.talks[0];
  assert.deepEqual([content.ended, content.result, content.first, content.exchange, content.screen], ['agreed', RESULT, { text: '처음 말씀', by: 'ai' }, s.turns.view(DOC)!.id, 'p1']);
  assert.ok(!('saved' in content));
  // 같은 요청이 다시 와도 또 적지 않는다
  turnOf(await s.send(CONTROL, { do: 'finish', result: RESULT }, { id: 'end' }));
  s.time.advance(TALK_RETRY_MS * 3);
  await settled();
  assert.equal(w.tries, 1);

  for (const [end, ended] of [['stop', 'stopped'], ['decline', null], ['gone', null], ['quiet', 'no_answer'], ['finish', 'finished']] as const) {
    const x = stage();
    const got = writer(x);
    turnOf(await x.send(CONTROL, { do: 'ask', topic: '주제', words: ['말'], members: ['검토'], rounds: 1 }));
    turnOf(await x.join('codex:a', '검토'));
    if (end === 'decline') x.turns.decline(DOC, x.turns.view(DOC)!.id);
    else x.start();
    if (end === 'stop') x.turns.stop(DOC, x.turns.view(DOC)!.id);
    if (end === 'gone') x.turns.workGone(DOC);
    if (end === 'quiet') x.time.advance(TURN_SILENT_MS * 2);
    if (end === 'finish') {
      turnOf(await x.send('codex:a', { do: 'answer' }));
      turnOf(await x.send(CONTROL, { do: 'finish', result: RESULT }));
    }
    await settled();
    assert.deepEqual(got.talks.map((t) => t.content.ended), ended ? [ended] : [], end);
  }
});

test('기록: 끝맺는 글을 저장하는 사이에 사람이 멈추면 멈춘 것으로 한 번 적는다', async () => {
  const s = await running(['검토']);
  const w = writer(s);
  turnOf(await s.send('codex:검토', { do: 'answer' }));
  let go = () => {};
  s.world.hold = new Promise((r) => { go = r; });
  const end = s.send(CONTROL, { do: 'finish', result: RESULT });
  await settled();
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  go();
  assert.equal(turnOf(await end).reason, 'stopped');
  await settled();
  assert.deepEqual(w.talks.map((t) => [t.content.ended, t.content.result]), [['stopped', undefined]]);
});

test('기록: 적지 못해도 토론은 끝나고, 시계가 다시 적고, 다음 요청은 그것을 먼저 적는다. 그래도 못 적으면 요청을 거절한다', async () => {
  const s = await running(['검토']);
  const w = writer(s);
  w.fail = true;
  turnOf(await s.send('codex:검토', { do: 'answer' }));
  assert.equal(turnOf(await s.send(CONTROL, { do: 'finish', result: RESULT })).state, 'ended');
  const next = () => s.send(CONTROL, { do: 'ask', topic: '다음', after: 'new', words: ['말'], members: ['검토'] });
  const saves = s.world.saves.length;
  await refused(next(), 'turn_talk_not_saved');
  await refused(s.turns.open(DOC, { topic: '다음', instance: 'p1', lead: { chat: CONTROL, app: 'Claude Code' }, members: [{ chat: 'codex:b', app: 'Codex', name: '검토' }], work: async () => assert.fail('작업을 읽지 않는다') }), 'turn_talk_not_saved');
  assert.deepEqual([s.world.saves.length, s.turns.view(DOC)!.state], [saves, 'ended']);
  s.time.advance(TALK_RETRY_MS);
  await settled();
  assert.deepEqual([w.talks.length, s.logs.filter((l) => l.includes('disk full')).length], [0, 1], '되풀이해 log 에 쓰지 않는다');
  w.fail = false;
  // 시계가 적는 사이에 요청이 와도 하나만 적는다
  let go = () => {};
  w.hold = new Promise((r) => { go = r; });
  s.time.advance(TALK_RETRY_MS);
  const asked = next();
  await settled();
  go();
  turnOf(await asked);
  assert.equal(w.talks.length, 1);
});

test('기록: 적기 전에 꺼진 코어는 다시 켤 때 적고, 적었으면 또 적지 않는다. 맥락이 없는 옛 토론은 요구도 기록도 없이 전처럼 끝난다', async () => {
  const store = new MemoryTurnStore();
  const s = await running(['검토'], {}, { store });
  const w = writer(s);
  w.fail = true;
  s.turns.stop(DOC, s.turns.view(DOC)!.id);
  await settled();
  s.turns.close();
  const same = async () => ({ storage: 'Default', createdAt: '2026-12-23T00:00:00.000Z', trashed: false });
  const again = stage({ store, clock: s.time });
  const w2 = writer(again);
  await again.turns.resume(same);
  await settled();
  assert.deepEqual(w2.talks.map((t) => t.content.ended), ['stopped']);
  again.turns.close();
  const third = stage({ store, clock: s.time });
  const w3 = writer(third);
  await third.turns.resume(same);
  await settled();
  assert.equal(w3.tries, 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-old-'));
  try {
    const file = path.join(dir, 'turns.json');
    const before = await running(['검토'], {}, { store: new FileTurnStore(file) });
    before.turns.close();
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete raw.exchanges[0].talk;
    fs.writeFileSync(file, JSON.stringify(raw));
    const old = stage({ store: new FileTurnStore(file), clock: before.time, revision: 20 });
    const none = writer(old);
    assert.deepEqual([old.turns.view(DOC)!.state, old.turns.view(DOC)!.talk, old.turns.talkFor(DOC, 'codex:검토')], ['running', null, null]);
    turnOf(await old.send('codex:검토', { do: 'answer' }, { id: 'old-1' }));
    assert.equal(turnOf(await old.send(CONTROL, { do: 'finish' }, { id: 'old-2' })).state, 'ended');
    assert.equal(none.tries, 0);
    raw.exchanges[0].talk = { after: null, first: { text: 3 }, words: [], leavesOut: [] };
    fs.writeFileSync(file, JSON.stringify(raw));
    assert.deepEqual(new FileTurnStore(file).read(), [], '틀린 맥락이 든 허락은 읽지 않는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 맡은 일, 공통 규칙, 저장한 팀 ----

const TEAM: TalkTeam = { name: '홍보 토론 팀', rounds: 3, rules: '근거를 적는다', roles: [{ name: '조사', job: '사실인지 본다', note: '사람만 보는 메모' }, { name: '반대', job: '약한 곳을 찾는다' }] };
const ASK = { do: 'ask' as const, topic: '주제', words: ['처음 말씀'], after: 'new' };
const jobsOf = (s: ReturnType<typeof stage>) => { const v = s.turns.view(DOC)!; return { jobs: v.members.map((m) => m.job ?? null), rules: v.rules ?? null, team: v.team ?? null }; };

test('팀 없이 요청하고 시작하면 전과 같다: 화면, 파일, AI 의 글 어디에도 새 칸이 없다', async () => {
  const store = new MemoryTurnStore();
  const s = await running(['검토'], {}, { store });
  const words = /"(job|jobs|rules|team|pick|roles)"/;
  assert.ok(!words.test(JSON.stringify([s.turns.view(DOC), store.read(), s.turns.talkFor(DOC, 'codex:검토'), s.turns.startedTalks()])));
  assert.ok(!/ job|team/.test(TURN_NOTES.asked('w', ['가'], ['나'], true)));
});

test('ask 의 jobs: 참가자마다 200자까지 AI 가 쓴 것으로 적는다. 틀리면 저장 전에 거절한다', async () => {
  const s = stage();
  const ask = (more: object) => s.send(CONTROL, { ...ASK, members: ['조사', '반대'], ...more } as TurnRequest);
  await refused(ask({ jobs: [{ name: '없는 이', job: '본다' }] }), 'turn_name');
  await refused(ask({ jobs: [{ name: '조사', job: '본다' }], team: '홍보' }), 'turn_team_or_jobs', 'INVALID_INPUT');
  for (const jobs of [[{ name: '조사', job: '' }], [{ name: '조사', job: '가'.repeat(201) }], [{ name: '조사', job: '가\u200b' }], [{ name: '조사', job: '가' }, { name: ' 조사 ', job: '나' }]]) await refused(ask({ jobs }), 'INVALID_INPUT', 'INVALID_INPUT');
  assert.deepEqual([s.world.saves.length, s.turns.view(DOC)], [0, null]);
  const { note } = turnOf(await ask({ jobs: [{ name: '조사', job: '사실인지 본다' }] }));
  assert.match(note, /The jobs of "조사" are the ones you wrote\. AIC gives each member its job.*change it for this discussion\./);
  assert.ok(!note.includes('사실인지'));
  assert.deepEqual(jobsOf(s), { jobs: [{ text: '사실인지 본다', by: 'ai' }, null], rules: null, team: null });
});

test('ask 의 team: 역할 이름을 주기 전에는 그 팀과 모자란 것을 모두 적어 거절하고, 주면 파일의 일과 규칙과 횟수를 쓴다', async () => {
  const s = stage({ talks: [talkOf('talk1')] });
  s.turns.teams = () => [TEAM, { ...TEAM, name: 'Review A' }, { ...TEAM, name: 'Review B', rounds: 100 }];
  const ask = (more: object) => s.send(CONTROL, { do: 'ask', topic: '주제', ...more } as TurnRequest);
  const bare = (await refused(ask({ team: '홍보 토론' }), 'turn_team_roles')).message;
  for (const x of ['saved nothing', '"사실인지 본다"', '"약한 곳을 찾는다"', '"근거를 적는다"', 'The team has 3 rounds.', 'send only these two: {"team":"홍보 토론 팀","members":["조사","반대"]}', 'do not send jobs or rules', 'There is no saved team "홍보 토론". The only one with a name like it is "홍보 토론 팀"', 'What is missing: (1) members', '(2) after: ', 'talk1, ', '(3) words: ', 'do: "ask", topic', 'team? }', 'never permission']) assert.ok(bare.includes(x), `${x}\n${bare}`);
  assert.ok(!bare.includes('사람만 보는 메모') && !bare.includes('"rounds"'), '다음 요청에 옮기면 거절될 칸은 옮길 것에 없다');
  assert.ok(!(await refused(ask({ team: ' 홍보  토론 팀' }), 'turn_team_roles')).message.includes('There is no saved team'));
  for (const members of [['조사'], ['조사', '검토'], ['조사', '조사'], ['조사', '반대', '검토'], []]) await refused(ask({ ...ASK, team: '홍보', members }), 'turn_team_roles');
  assert.ok(!/\(\d\) (after|words): /.test((await refused(ask({ ...ASK, team: '홍보', members: ['검토'] }), 'turn_team_roles')).message));
  for (const team of ['없는 팀', 'review', '']) {
    const { message } = await refused(ask({ team, members: ['조사', '반대'] }), 'turn_team_unknown');
    for (const x of ['{"team":"홍보 토론 팀","roles":["조사","반대"]}', '"Review A"', '(1) team', '(2) after', '(3) words']) assert.ok(message.includes(x), `${x}\n${message}`);
    assert.ok(!message.includes('사실인지'));
  }
  await refused(ask({ team: '홍보', members: ['조사', '반대'], after: 'new' }), 'turn_needs_words');
  s.turns.teams = () => [{ ...TEAM, roles: [{ name: 'RawDev', job: '본다' }] }];
  assert.match((await refused(ask({ team: '홍보' }), 'turn_team_clash')).message, /pick the team in the discussion window of AIC/);
  s.turns.teams = () => { throw new AicError('INVALID_STATE', 'unreadable', 'team_unreadable'); };
  await refused(ask({ ...ASK, team: '홍보', members: ['조사', '반대'] }), 'team_unreadable');
  s.turns.teams = () => [];
  assert.match((await refused(ask({ ...ASK, team: '홍보', members: ['조사', '반대'] }), 'turn_team_unknown')).message, /no saved team\. Tell them/);
  assert.deepEqual([s.world.saves.length, s.turns.view(DOC)], [0, null]);

  s.turns.teams = () => [{ ...TEAM, rounds: 100 }];
  const CUT = 'Your user saved 100 rounds for this team, but a request of an AI has at most 10. Tell them that they can pick 100 in the window.';
  assert.ok((await refused(ask({ team: '홍보' }), 'turn_team_roles')).message.includes(CUT));
  const { note, rounds } = turnOf(await ask({ ...ASK, team: '홍보', members: [' 반대', '조사'], to: ['반대'] }));
  assert.equal(rounds, 10, '100회는 사람만 고른다');
  assert.match(note, /The jobs of "조사", "반대" and the common rules came from the team "홍보 토론 팀" that your user saved\./);
  assert.ok(note.includes(CUT));
  assert.deepEqual(jobsOf(s), { jobs: [{ text: '사실인지 본다', by: 'person' }, { text: '약한 곳을 찾는다', by: 'person' }], rules: { text: '근거를 적는다', by: 'person' }, team: '홍보 토론 팀' });
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  const two = turnOf(await ask({ ...ASK, team: '홍보', members: ['조사', '반대'], rounds: 2 }));
  assert.deepEqual([two.rounds, two.note.includes('100')], [2, false]);
});

test('[시작]: 창에 보인 일과 규칙 그대로 적는다. 고치지 않은 것만 쓴 이를 지키고, 없거나 뺀 역할은 거절하며, 팀을 다시 읽지 않는다', async () => {
  const s = stage();
  const talks: StartedTalk[] = [];
  s.turns.onStart = (t) => talks.push(t);
  s.turns.lastParts = () => [{ leads: true, role: null, rules: { text: '앞의 규칙', by: 'ai' } }, { leads: false, role: '셋째', job: { text: '앞의 일', by: 'ai' } }];
  turnOf(await s.send(CONTROL, { ...ASK, members: ['하나', '둘째', '셋째', '넷째'], jobs: [{ name: '하나', job: '그대로' }, { name: '둘째', job: '고칠 일' }, { name: '넷째', job: '뺄 일' }] }));
  for (const name of ['하나', '둘째', '셋째']) turnOf(await s.join(`codex:${name}`, name));
  s.turns.drop(DOC, s.turns.view(DOC)!.id, '넷째');
  const go = (setup: unknown) => s.start({ setup } as never);
  const jobs = [{ name: '하나', job: '그대로' }, { name: '둘째', job: ' 고친 일\r\n둘째 줄 ' }, { name: '셋째', job: '앞의 일' }];
  s.turns.teams = () => { throw new Error('읽지 않는다'); };
  await thrown(() => go({ jobs: [{ name: '넷째', job: '뺄 일' }] }), 'turn_job_role');
  await thrown(() => go({ jobs: [{ name: '없음', job: 'x' }] }), 'turn_job_role');
  for (const bad of [{ jobs: [...jobs, jobs[0]] }, { jobs: [{ name: '하나', job: '가'.repeat(401) }] }, { jobs: [{ name: '하나', job: '가\u202e' }] }, { jobs, rules: '가'.repeat(601) }, { jobs, team: '가'.repeat(41) }]) await refused((async () => go(bad))(), 'INVALID_INPUT', 'INVALID_INPUT');
  assert.equal(s.turns.view(DOC)!.state, 'waiting');
  assert.deepEqual(jobsOf(s).jobs[1], { text: '고칠 일', by: 'ai' });
  go({ jobs, rules: '새 규칙', team: '이름표' });
  const want = [{ text: '그대로', by: 'ai' }, { text: '고친 일\n둘째 줄', by: 'person' }, { text: '앞의 일', by: 'ai' }];
  assert.deepEqual(jobsOf(s), { jobs: [...want, null], rules: { text: '새 규칙', by: 'person' }, team: '이름표' });
  assert.deepEqual(talks[0].parts.map((p) => p.job ?? p.rules), [{ text: '새 규칙', by: 'person' }, ...want]);
  const { roles } = s.turns.talkFor(DOC, 'codex:하나')!;
  assert.deepEqual([roles!.leads, roles!.mine, roles!.others.map((o) => o.name)], [false, want[0], ['둘째', '셋째']], '뺀 역할은 싣지 않는다');
});

test('[시작]: setup 이 없으면 요청한 그대로이고, 들지 않은 일과 규칙은 없어진다. 끝난 기록, log, 깨우는 글, 줄인 모양에는 없다', async () => {
  const SECRET = /사실인지|약한 곳|근거를|홍보 토론/;
  for (const setup of [undefined, { jobs: [{ name: '조사', job: '사실인지 본다' }, { name: '반대', job: ' ' }] }]) {
    const s = stage();
    const w = writer(s);
    s.turns.teams = () => [TEAM];
    turnOf(await s.send(CONTROL, { ...ASK, team: TEAM.name, members: ['조사', '반대'] }));
    for (const name of ['조사', '반대']) turnOf(await s.join(`codex:${name}`, name));
    s.start({ setup } as never);
    assert.deepEqual(jobsOf(s), setup ? { jobs: [{ text: '사실인지 본다', by: 'person' }, null], rules: null, team: null } : { jobs: TEAM.roles.map((r) => ({ text: r.job, by: 'person' })), rules: { text: TEAM.rules, by: 'person' }, team: TEAM.name });
    const wake = turnWakeText(DOC, s.turns.waitingFor(DOC, 'codex:조사')!);
    const line = JSON.stringify([s.turns.stateFor(DOC, 'codex:조사'), s.turns.stateFor(DOC, 'codex:밖')]);
    s.turns.stop(DOC, s.turns.view(DOC)!.id);
    await settled();
    assert.equal(w.talks.length, 1);
    assert.ok(!SECRET.test([wake, line, JSON.stringify(w.talks), JSON.stringify(s.turns.limitedView(DOC)), ...s.logs].join('\n')));
    assert.deepEqual(Object.keys(s.turns.limitedView(DOC)!).sort(), ['id', 'reason', 'round', 'rounds', 'screen', 'state', 'waiting']);
    if (!setup) assert.equal(s.turns.view(DOC)!.rules!.text, TEAM.rules, '끝난 뒤에도 사람의 화면에는 있다');
  }
});

test('사람이 화면에서 시작: 보인 일과 규칙을 적는다. 앞 토론의 AI 의 글을 그대로 두면 AI 의 것이고, 저장한 팀이면 사람의 것이다', async () => {
  const setup = { jobs: [{ name: '검토', job: '앞의 일' }, { name: '설계', job: '새 일' }], rules: '규칙' };
  const open = async (more: object) => {
    const s = stage();
    s.turns.lastParts = () => [{ leads: false, role: '검토', job: { text: '앞의 일', by: 'ai' } }];
    const run = s.turns.open(DOC, { topic: '주제', instance: 'p1', lead: { chat: CONTROL, app: 'Claude Code' }, members: ['검토', '설계'].map((name) => ({ chat: `codex:${name}`, app: 'Codex', name })), work: async () => ({ latest: 'h1', storage: 'Default', createdAt: 'x', people: [], talks: [] }), setup: { ...setup, ...more } });
    return { s, run };
  };
  // 창을 연 뒤에 다른 토론이 시작해 앞의 것과 견줄 수 없거나 역할의 이름을 바꿔도, 고치지 않은 AI 의 글은 AI 의 것이다
  const marked = await open({ jobs: [{ name: '검토', job: 'AI 의 일', by: 'ai' }, { name: '설계', job: '앞의 일' }] });
  await marked.run;
  assert.deepEqual(jobsOf(marked.s).jobs, [{ text: 'AI 의 일', by: 'ai' }, { text: '앞의 일', by: 'person' }]);
  for (const [more, by, team] of [[{}, 'ai', null], [{ team: '홍보' }, 'person', '홍보']] as const) {
    const { s, run } = await open(more);
    await run;
    assert.deepEqual(jobsOf(s), { jobs: [{ text: '앞의 일', by }, { text: '새 일', by: 'person' }], rules: { text: '규칙', by: 'person' }, team });
    const lead = s.turns.talkFor(DOC, CONTROL)!;
    assert.deepEqual([lead.full, lead.roles!.leads, lead.roles!.mine, lead.roles!.others.length], [true, true, undefined, 2]);
    assert.ok(!/앞의 일|새 일|홍보/.test(turnWakeText(DOC, s.turns.waitingFor(DOC, CONTROL)!)));
  }
  const { s, run } = await open({ jobs: [{ name: '없음', job: 'x' }] });
  await refused(run, 'turn_job_role');
  assert.equal(s.turns.view(DOC), null);
});

test('맥락을 전하기 전의 코어가 받은 요청은 맡은 일을 전하지 못하므로 setup 을 받지 않는다', async () => {
  const store = new MemoryTurnStore();
  const first = stage({ store });
  turnOf(await first.send(CONTROL, { ...ASK, members: ['조사'] }));
  turnOf(await first.join('codex:조사', '조사'));
  const old = store.read();
  delete old[0].talk;
  store.write(old);
  const s = stage({ store });
  await refused((async () => s.start({ setup: { jobs: [{ name: '조사', job: '본다' }] } } as never))(), 'INVALID_INPUT', 'INVALID_INPUT');
  assert.deepEqual([s.turns.view(DOC)!.state, jobsOf(s).jobs], ['waiting', [null]]);
  s.start({});
  assert.equal(s.turns.view(DOC)!.state, 'running');
});

test('팀의 역할에 미리 넣는 대화: 이 작업의 것이 먼저, 없으면 다른 작업의 새것이다. 요청한 대화와 이미 넣은 대화는 넣지 않는다', async () => {
  const s = stage();
  const roles = ['가', '나', '다', '라'];
  s.turns.teams = () => [{ name: '팀', rounds: 3, roles: roles.map((name) => ({ name, job: '본다' })) }];
  s.turns.unpickable = (_d, chat) => (chat === 'codex:stuck' ? 'x' : null);
  remember(s, { 나: 'codex:b' });
  const elsewhere: Record<string, string[]> = { 가: ['codex:b', 'codex:stuck', 'codex:a'], 나: ['codex:z'], 다: ['codex:a'], 라: [CONTROL, 'codex:a'] };
  s.turns.elsewhere = (_d, role) => elsewhere[role].map((chat) => ({ chat, app: 'Codex' }));
  const { note } = turnOf(await s.send(CONTROL, { ...ASK, team: '팀', members: roles }));
  const picks = () => s.turns.view(DOC)!.members.map((m) => [s.turns.holderOf(DOC, m.name), m.joinedBy, m.pick]);
  assert.deepEqual(picks(), [['codex:a', 'before', 'elsewhere'], ['codex:b', 'before', undefined], [null, null, undefined], [null, null, 'leads']]);
  assert.match(note, /chats that had the same role before in these roles: "가", "나".*The chats in "가" had the role in another work, and may not be able to read the files/);
  // 이미 이 작업을 쓰는 대화면 파일을 읽지 못한다고 하지 않는다
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  const others = s.turns.elsewhere;
  s.turns.elsewhere = (d, role) => others(d, role).map((c) => ({ ...c, here: true }));
  const here = turnOf(await s.send(CONTROL, { ...ASK, team: '팀', members: roles })).note;
  assert.ok(here.includes('chats that had the same role before') && !here.includes('another work'), here);
  assert.equal(picks()[0][2], 'elsewhere');
  // 사람이 고르면 까닭이 없어진다
  const assign = (member: string, chat: string) => s.turns.assign(DOC, { id: s.turns.view(DOC)!.id, member, seen: s.turns.view(DOC)!.seen, to: { chat, app: 'Codex' } });
  assign('라', 'codex:a');
  assert.deepEqual(picks()[0], [null, null, undefined]);
  assert.deepEqual(picks()[3], ['codex:a', 'line', undefined]);
  // 팀 없이 요청하면 다른 작업의 대화를 넣지 않는다
  s.turns.decline(DOC, s.turns.view(DOC)!.id);
  turnOf(await s.send(CONTROL, { ...ASK, members: roles }));
  assert.deepEqual(picks().map((p) => p[0]), [null, 'codex:b', null, null]);
});

test('turns.json: 틀린 일, 규칙, 팀 이름, 넣은 까닭은 그것만 버린다. 토론은 남는다', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-turns-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'turns.json');
  const s = stage({ store: new FileTurnStore(file) });
  s.turns.teams = () => [TEAM];
  turnOf(await s.send(CONTROL, { ...ASK, team: '홍보', members: ['조사', '반대'] }));
  const good = fs.readFileSync(file, 'utf8');
  const read = () => jobsOf({ turns: stage({ store: new FileTurnStore(file) }).turns } as never);
  assert.deepEqual(read(), jobsOf(s));
  for (const x of [null, 3, {}, [], { text: '', by: 'ai' }, { text: '본다', by: 'import' }, { text: '가\u200b', by: 'ai' }, { text: '가'.repeat(601), by: 'person' }]) {
    const raw = JSON.parse(good);
    Object.assign(raw.exchanges[0], { rules: x, team: x });
    Object.assign(raw.exchanges[0].members[0], { job: x, pick: x });
    fs.writeFileSync(file, JSON.stringify(raw));
    assert.deepEqual(read(), { jobs: [null, { text: '약한 곳을 찾는다', by: 'person' }], rules: null, team: null }, JSON.stringify(x));
  }
  // 읽지 못한 까닭에 파일의 글이 섞이지 않는다
  fs.writeFileSync(file, '{"job": 비밀 일}');
  const logs: string[] = [];
  new FileTurnStore(file, (l) => logs.push(l)).read();
  assert.ok(logs.length === 1 && !logs[0].includes('비밀'), logs[0]);
});
