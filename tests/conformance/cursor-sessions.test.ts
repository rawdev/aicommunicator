// 같은 AI 대화의 새 MCP 세션, 오래 요청이 없는 AI 대화, 다시 보낸 커서 요청(rawdev 2026-12-11). 깨운 Codex 가 새 MCP 세션으로 붙으면 서버가
// 같은 대화 번호를 보고 cursors.reconnected 를 부르고, 커서는 옛 세션의 대화 상태를 새 세션으로 옮긴다. 붙어 있는 표시는 오래 요청이 없는 대화를
// 뺀다. 사람에게 이미 간 요청을 같은 대화가 다시 보내면 거절 글이 다시 보내지 말고 차례를 끝내라고 적는다. 서버와 실제 MCP 연결로는
// tests/e2e/cursor-sessions.test.ts 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_ID, Cursors, HUMAN_ID, PRESENCE_IDLE_MS, presenceIdleMs, type RequestConnection } from '../../packages/core/src/index.ts';
import { fail, world } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const old: RequestConnection = { session: 's-old', app: 'codex' };
const fresh: RequestConnection = { session: 's-new', app: 'codex' };
const claude: RequestConnection = { session: 's-claude', app: 'claude-code' };
const me = { participant: HUMAN_ID, name: 'Me' };

test('Cursors.reconnected: 옛 세션의 대화 상태(쥔 커서, 보낸 요청, 다시 읽을 표시, doing, 보이는 이름)를 새 세션으로 옮기고, 붙어 있는 표시는 하나다. 옛 세션의 요청도 같은 대화다', () => {
  const changed: string[] = [];
  const presence: string[] = [];
  const c = new Cursors((doc) => changed.push(doc), () => 't', 0, 0, 0);
  c.onPresence = (doc) => presence.push(doc);
  // d1: 옛 세션이 쥐고 doing 을 적었다
  c.touch('d1', AI_ID, old, '장면을 고치는 중');
  c.take('d1', AI_ID, old);
  // d2: 사람이 쥐었고 옛 세션의 요청이 기다린다
  c.takeByPerson('d2', HUMAN_ID, 'Me');
  const asked = c.request('d2', { kind: 'ai', participant: AI_ID, connection: old, name: AI_ID })!;
  // d3: 사람이 가져가 옛 세션이 다시 읽어야 한다
  c.take('d3', AI_ID, old);
  c.takeBack('d3', me);
  // 다른 대화(claude)는 그대로다
  c.touch('d1', AI_ID, claude);
  changed.length = 0;
  presence.length = 0;

  assert.equal(c.reconnected(AI_ID, old.session, fresh.session), 'codex (conversation 1)');
  assert.equal(c.sessionNow(old.session), fresh.session);
  assert.equal(c.sessionNow(fresh.session), fresh.session);
  assert.deepEqual(presence.sort(), ['d1', 'd2', 'd3'], '옮긴 작업마다 붙어 있는 표시를 다시 그리게 한다');
  assert.deepEqual(changed, [], '쥔 쪽은 같은 대화라 cursor 알림은 보내지 않는다');
  // d1: 새 세션이 쥐고 이름은 그대로다. 처음 본 차례도 그대로다
  assert.equal(c.heldByOther('d1', AI_ID, fresh), null);
  assert.deepEqual(c.heldByOther('d1', AI_ID, claude), { label: 'codex (conversation 1)' });
  assert.deepEqual(c.holderOf('d1'), { kind: 'ai', participant: AI_ID, session: fresh.session, label: 'codex (conversation 1)', name: null, doing: { text: '장면을 고치는 중', at: 't' } });
  assert.deepEqual(
    c.conversations('d1').map((x) => [x.session, x.label]),
    [
      [fresh.session, 'codex (conversation 1)'],
      [claude.session, 'claude-code (conversation 1)'],
    ],
  );
  assert.equal(c.label(fresh), 'codex (conversation 1)', '새 세션에 새 번호를 붙이지 않는다');
  // d2: 요청은 새 세션의 것이고 하나다
  assert.equal(c.requestPending('d2', AI_ID, fresh), true);
  assert.equal(c.view('d2', { participant: AI_ID, connection: fresh }).requested?.id, asked.id);
  assert.deepEqual(c.view('d2', { participant: HUMAN_ID }).requests?.map((q) => [q.id, q.label]), [[asked.id, 'codex (conversation 1)']]);
  // d3: 다시 읽을 표시도 옮긴다
  assert.equal(c.mustReread('d3', AI_ID, fresh), true);
  // 옛 세션으로 오는 요청도 같은 대화다
  assert.equal(c.heldByOther('d1', AI_ID, old), null);
  assert.equal(c.mustReread('d3', AI_ID, old), true);
  c.reread('d3', AI_ID, old);
  assert.equal(c.mustReread('d3', AI_ID, fresh), false);
  // [Allow] 하면 새 세션이 쥔다
  assert.ok(c.allow('d2', HUMAN_ID, asked.id));
  assert.equal(c.holderOf('d2')?.session, fresh.session);
  // 옛 세션이 늦게 닫혀도(DELETE) 아무것도 바뀌지 않는다
  c.closed(old.session);
  assert.equal(c.view('d1').holder, 'ai');
  assert.equal(c.release('d1', AI_ID, fresh), true);
});

test('Cursors.reconnected: [Allow] 로 옛 세션에 간 커서를 새 세션이 받아 쓴다. 깨우기는 새 세션의 watch 의 것이고, 새 세션이 요청을 보내면 지운다', () => {
  const c = new Cursors(() => {}, () => 't', 0, 0, 0);
  c.takeByPerson('d', HUMAN_ID, 'Me');
  const q = c.request('d', { kind: 'ai', participant: AI_ID, connection: old, name: AI_ID })!;
  assert.ok(c.allow('d', HUMAN_ID, q.id));
  // 고치기 전에는 새 세션이 다른 대화라 막혔다
  assert.deepEqual(c.heldByOther('d', AI_ID, fresh), { label: 'codex (conversation 1)' });
  c.reconnected(AI_ID, old.session, fresh.session);
  assert.equal(c.heldByOther('d', AI_ID, fresh), null);
  assert.deepEqual(c.allowedWake('d', AI_ID, (s) => s === fresh.session, false), { request: q.id, name: 'Me', at: 't' });
  assert.equal(c.allowedWake('d', AI_ID, (s) => s === old.session, false), null);
  c.touch('d', AI_ID, fresh);
  assert.equal(c.allowedWake('d', AI_ID, () => true, false), null, '깨어난 것이므로 지운다');
  c.take('d', AI_ID, fresh);
  assert.equal(c.view('d').label, 'codex (conversation 1)');
});

test('Cursors.reconnected: 여러 번 이어져도 옛 세션은 모두 지금 세션을 가리키고 돌지 않는다. 지금 세션이 닫히면 옛 세션은 따로인 대화가 된다', () => {
  const c = new Cursors(() => {}, () => 't', 0, 0, 0);
  const s3: RequestConnection = { session: 's-3', app: 'codex' };
  c.take('d', AI_ID, old);
  c.reconnected(AI_ID, old.session, fresh.session);
  c.reconnected(AI_ID, fresh.session, s3.session);
  assert.deepEqual([old, fresh, s3].map((x) => c.sessionNow(x.session)), [s3.session, s3.session, s3.session]);
  assert.equal(c.holderOf('d')?.session, s3.session);
  // 옛 세션이 다시 지금 세션이 되어도(그 세션이 다시 대화 번호를 알림) 돌지 않는다
  c.reconnected(AI_ID, s3.session, old.session);
  assert.deepEqual([old, fresh, s3].map((x) => c.sessionNow(x.session)), [old.session, old.session, old.session]);
  assert.equal(c.holderOf('d')?.session, old.session);
  assert.equal(c.view('d').label, 'codex (conversation 1)');
  // 지금 세션이 닫히면 커서가 풀리고, 이어졌던 옛 세션은 따로다. 다시 쓰면 새 이름이다
  c.closed(old.session);
  assert.equal(c.view('d').holder, null);
  assert.equal(c.sessionNow(fresh.session), fresh.session);
  c.take('d', AI_ID, fresh);
  assert.equal(c.view('d').label, 'codex (conversation 2)');
});

test('Cursors.reconnected: 새 세션도 이미 요청을 보냈으면 요청은 먼저 온 하나만 남고, 다시 읽은 새 세션의 표시는 그대로다', () => {
  const c = new Cursors(() => {}, () => 't', 0, 0, 0);
  c.touch('d', AI_ID, old);
  c.touch('d', AI_ID, fresh);
  c.take('d', AI_ID, claude);
  c.takeBack('d', me);
  // 새 세션만 다시 읽었다
  c.reread('d', AI_ID, fresh);
  const first = c.request('d', { kind: 'ai', participant: AI_ID, connection: old, name: AI_ID })!;
  const second = c.request('d', { kind: 'ai', participant: AI_ID, connection: fresh, name: AI_ID })!;
  assert.notEqual(first.id, second.id);
  c.reconnected(AI_ID, old.session, fresh.session);
  assert.deepEqual(c.view('d', { participant: HUMAN_ID }).requests?.map((q) => [q.id, q.label]), [[first.id, 'codex (conversation 1)']]);
  assert.equal(c.mustReread('d', AI_ID, fresh), false, '새 세션이 이미 다시 읽었다');
  assert.equal(c.conversations('d').filter((x) => x.label === 'codex (conversation 1)').length, 1);
});

test('Cursors: 오래 요청이 없는 AI 대화는 붙어 있는 표시에서 빠지고 알린다. 다시 요청하면 다시 나온다. 커서를 쥔 대화와 요청이 기다리는 대화는 남는다', async () => {
  const IDLE = 120;
  const presence: string[] = [];
  const c = new Cursors(() => {}, () => 't', 0, 0, IDLE);
  c.onPresence = (doc) => presence.push(doc);
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 200 && !fn(); i++) await sleep(10);
    return fn();
  };
  c.touch('d', AI_ID, claude);
  c.take('d', AI_ID, fresh);
  assert.deepEqual(c.conversations('d').map((x) => x.session), [claude.session, fresh.session]);
  presence.length = 0;
  assert.ok(await until(() => c.conversations('d').length === 1), 'claude 가 빠진다');
  assert.deepEqual(c.conversations('d').map((x) => x.session), [fresh.session], '커서를 쥔 대화는 남는다');
  assert.ok(await until(() => presence.length > 0), '빠질 때 알린다');
  presence.length = 0;
  c.touch('d', AI_ID, claude);
  assert.deepEqual(c.conversations('d').map((x) => x.session), [claude.session, fresh.session], '처음 본 차례로 다시 나온다');
  assert.deepEqual(presence, ['d'], '다시 나올 때 알린다');
  // 사람이 쥐고 claude 의 요청이 기다린다. 쥐지 않고 요청도 없는 fresh 만 빠진다
  c.release('d', AI_ID, fresh);
  c.takeByPerson('d', HUMAN_ID, 'Me');
  c.request('d', { kind: 'ai', participant: AI_ID, connection: claude, name: AI_ID });
  await sleep(IDLE * 3);
  assert.deepEqual(c.conversations('d').map((x) => x.session), [claude.session]);
  // 0 이면 빼지 않는다
  const never = new Cursors(() => {}, () => 't', 0, 0, 0);
  never.touch('d', AI_ID, claude);
  await sleep(30);
  assert.equal(never.conversations('d').length, 1);
});

test('AIC_PRESENCE_IDLE_MS: 기본은 커서의 쉬는 시간과 같은 5분이고, 0 이면 빼지 않으며, 숫자가 아니면 기본이다', () => {
  const saved = process.env.AIC_PRESENCE_IDLE_MS;
  try {
    delete process.env.AIC_PRESENCE_IDLE_MS;
    assert.equal(presenceIdleMs(), PRESENCE_IDLE_MS);
    assert.equal(PRESENCE_IDLE_MS, 5 * 60 * 1000);
    process.env.AIC_PRESENCE_IDLE_MS = '0';
    assert.equal(presenceIdleMs(), 0);
    process.env.AIC_PRESENCE_IDLE_MS = '1500';
    assert.equal(presenceIdleMs(), 1500);
    assert.equal(new Cursors().presenceMs, 1500, '커서를 만들 때 읽는다');
    process.env.AIC_PRESENCE_IDLE_MS = 'soon';
    assert.equal(presenceIdleMs(), PRESENCE_IDLE_MS);
  } finally {
    if (saved === undefined) delete process.env.AIC_PRESENCE_IDLE_MS;
    else process.env.AIC_PRESENCE_IDLE_MS = saved;
  }
});

test('사람에게 이미 간 커서 요청을 같은 대화가 다시 보내면 거절 글이 처음과 다르다. 다시 보내지 말고 사용자에게 알린 뒤 차례를 끝내라고 하고, 요청은 그대로 하나다', async () => {
  const w = await world();
  w.engine.cursorOn = true;
  const aiIn = (connection: RequestConnection) => ({ documentId: w.documentId, participant: AI_ID, tool: { name: 'test-ai' }, connection });
  const write = async (ctx: { documentId: string; participant: string; connection?: RequestConnection }, name: string) =>
    w.engine.apply(ctx, { requestId: `again-${name}-${Math.random()}`, base: await w.latest(), steps: [{ op: 'node.add', input: { name, kind: '인물' } }] });
  const requestOf = (r: unknown) => (r as { cursorRequest?: { id: string } }).cursorRequest;
  assert.equal((await w.engine.cursorAction(w.human, { action: 'edit' })).ok, true);

  const first = fail(await write(aiIn(fresh), '철수'), 'INVALID_STATE', 'cursor_with_person');
  assert.match(first.summary, /^Tell your user now, in the chat, that you are waiting for (.+) to allow your edit \(a request for the cursor was sent to \1's screen\)\./);
  assert.match(first.summary, /Send again when it is allowed\./);
  const again = fail(await write(aiIn(fresh), '철수'), 'INVALID_STATE', 'cursor_with_person');
  assert.match(
    again.summary,
    /^Tell your user now, in the chat, that you are still waiting for (.+) to allow your edit, then end your turn\. Your request for the cursor is already waiting on \1's screen; this request changed nothing and sent nothing new\. Do not send it again: sending again does not reach \1 sooner\. When it is allowed, the watch of your conversation wakes you; then continue, or call done right away if nothing is left\. Memos can be used even now$/,
  );
  assert.doesNotMatch(again.summary, /Send again when it is allowed/);
  assert.equal(requestOf(again)!.id, requestOf(first)!.id, '요청은 그대로 하나다');
  assert.equal(w.engine.cursors.view(w.documentId, w.human).requests?.length, 1);
  // 다른 대화의 처음 시도는 처음 글이다
  const other = fail(await write(aiIn(claude), '영희'), 'INVALID_STATE', 'cursor_with_person');
  assert.match(other.summary, /Send again when it is allowed\./);
  // [Not now] 뒤의 시도는 거절을 알리고, 그 다음 시도는 새 요청이라 다시 처음 글이다
  assert.equal((await w.engine.cursorAction(w.human, { action: 'decline', request: requestOf(first)!.id })).ok, true);
  fail(await write(aiIn(fresh), '철수'), 'INVALID_STATE', 'cursor_request_declined');
  const renewed = fail(await write(aiIn(fresh), '철수'), 'INVALID_STATE', 'cursor_with_person');
  assert.match(renewed.summary, /Send again when it is allowed\./);
  assert.notEqual(requestOf(renewed)!.id, requestOf(first)!.id);
  await w.storage.close();
});
