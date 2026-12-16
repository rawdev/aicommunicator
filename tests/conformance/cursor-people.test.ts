// 참여자를 가르는 커서(032 47절, rawdev 2026-12-06). 사람은 [Edit] 으로 쥐고 [Done] 으로 돌려준다. 쥔 쪽이 있으면 쓰기와 [Edit] 은 가져오지
// 않고 쥔 쪽에게 요청을 접수한다. 쥔 사람은 [Allow] [Not now] 로 답하고, 쥔 AI 대화는 다음 응답에서 요청을 보고 done 으로 수락한다. 사람은 AI 가
// 쥔 커서만 [Force take back] 으로 가져온다. 사람이 쥔 커서는 누구도 강제로 가져오지 않고, 화면이 모두 닫힌 채 정한 시간이 지나면 빈 상태가 된다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CursorRequestView, OperationFail } from '@aic/protocol';
import { AI_ID, Auth, Cursors, HUMAN_ID, Participants, participantsRefusal, participantName, loopbackPeer, type RequestConnection } from '../../packages/core/src/index.ts';
import { fail, ok, world } from './helpers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const claude: RequestConnection = { session: 's-claude', app: 'claude-code' };
const codex: RequestConnection = { session: 's-codex', app: 'codex' };

/** 커서를 켠 엔진과 작업 하나. 원격 사람(Mina)을 더하고 작업에 붙인다. */
async function setup() {
  const w = await world();
  w.engine.cursorOn = true;
  const notices: string[] = [];
  w.engine.onNotice = (_doc, kind, id) => {
    if (kind === 'cursor') notices.push(id);
  };
  const people = new Participants(w.storage, new Auth(w.storage));
  await people.load();
  const mina = (await people.add('human', 'Mina')).participant.id;
  // 원격 참여자는 작업마다 켠 뒤에 들어온다(cursor.md 13절 10번)
  await w.engine.workAccess.set(w.documentId, mina, true);
  await w.engine.joinWork(w.documentId, mina);
  const doc = w.documentId;
  const remote = { documentId: doc, participant: mina };
  const aiIn = (connection: RequestConnection) => ({ documentId: doc, participant: AI_ID, tool: { name: 'test-ai' }, connection });
  let n = 0;
  const write = (ctx: { documentId: string; participant: string; connection?: RequestConnection }, name: string) =>
    w.engine.apply(ctx, { requestId: `p${(n += 1)}`, base: undefined as never, steps: [{ op: 'node.add', input: { name, kind: '인물' } }] });
  const writeAt = async (ctx: { documentId: string; participant: string; connection?: RequestConnection }, name: string) =>
    w.engine.apply(ctx, { requestId: `p${(n += 1)}`, base: await w.latest(), steps: [{ op: 'node.add', input: { name, kind: '인물' } }] });
  void write;
  const action = (ctx: { documentId: string; participant: string }, a: 'edit' | 'done' | 'allow' | 'decline' | 'cancel', request?: string) =>
    w.engine.cursorAction(ctx, { action: a, ...(request !== undefined ? { request } : {}) });
  const view = (viewer?: { participant: string; connection?: RequestConnection }) => w.engine.cursors.view(doc, viewer);
  const requestOf = (r: unknown) => (r as OperationFail & { cursorRequest?: CursorRequestView }).cursorRequest;
  return { w, doc, notices, mina, remote, aiIn, writeAt, action, view, requestOf };
}

test('[Edit] 은 빈 커서를 쥐고 [Done] 은 빈 상태로 돌려준다. 쥔 사람이 다시 눌러도 바뀌지 않고, AI 키는 누르지 못한다. 커서를 끈 엔진은 아무것도 바꾸지 않는다', async () => {
  const { w, notices, action, view, writeAt } = await setup();
  assert.equal(view().holder, null);
  const edit = await action(w.human, 'edit');
  assert.deepEqual(edit.ok && { changed: edit.changed, holder: edit.cursor.holder, participant: edit.cursor.participant }, { changed: true, holder: 'human', participant: HUMAN_ID });
  // 쥔 사람의 이름이 보인다(기본 참여자의 이름)
  assert.equal(typeof view().name, 'string');
  const again = await action(w.human, 'edit');
  assert.equal(again.ok && again.changed, false, '이미 쥐었으면 그대로다');
  // 쥔 사람의 쓰기는 그대로 된다
  ok(await writeAt(w.human, '철수'));
  const done = await action(w.human, 'done');
  assert.deepEqual(done.ok && { changed: done.changed, holder: done.cursor.holder }, { changed: true, holder: null });
  const doneAgain = await action(w.human, 'done');
  assert.equal(doneAgain.ok && doneAgain.changed, false, '쥐지 않았으면 아무 일도 없다');
  assert.deepEqual(notices, ['human', 'empty']);
  // AI 키는 화면의 커서 버튼을 누르지 못한다
  fail(await action(w.ai, 'edit'), 'PERMISSION_DENIED');
  // 사람이 빈 커서에서 바로 고쳐도 쥔다(032 47절 5번)
  ok(await writeAt(w.human, '영희'));
  assert.equal(view().holder, 'human');
  await w.storage.close();

  // 커서를 끈 엔진은 예전 모양 그대로이고 [Edit] 은 아무것도 바꾸지 않는다
  const off = await world();
  const r = await off.engine.cursorAction(off.human, { action: 'edit' });
  assert.deepEqual(r.ok && { changed: r.changed, cursor: r.cursor }, { changed: false, cursor: { holder: 'human', participant: null, since: null } });
  await off.storage.close();
});

test('사람이 쥔 동안 AI 의 쓰기는 cursor_with_person 으로 거절되고 대화마다 요청이 하나 접수된다. 쥔 사람에게만 요청이 보이고, [Allow] 는 그 대화에게 넘긴다', async () => {
  const { w, notices, aiIn, writeAt, action, view, requestOf } = await setup();
  ok(await action(w.human, 'edit') as never);
  const before = await w.latest();
  const refused = fail(await writeAt(aiIn(claude), '철수'), 'INVALID_STATE', 'cursor_with_person');
  // 대화창에 기다린다고 알리라는 말이 맨 앞이다(rawdev 2026-12-10). watch 의 말 뒤에 있을 때 Codex 가 알리지 않고 턴을 끝냈다
  assert.match(refused.summary, /^Tell your user now, in the chat, that you are waiting for (.+) to allow your edit \(a request for the cursor was sent to \1's screen\)\. \1 is editing this work on the screen and holds the cursor; this request changed nothing\. Send again when it is allowed\. If you end your turn, the watch of your conversation wakes you when it is allowed/);
  assert.equal(await w.latest(), before, '거절된 요청은 아무것도 저장하지 않는다');
  const first = requestOf(refused)!;
  assert.deepEqual({ kind: first.kind, participant: first.participant, label: first.label }, { kind: 'ai', participant: AI_ID, label: 'claude-code (conversation 1)' });
  // 같은 대화가 다시 보내도 요청은 하나다
  const twice = fail(await writeAt(aiIn(claude), '철수'), 'INVALID_STATE', 'cursor_with_person');
  assert.equal(requestOf(twice)!.id, first.id);
  // 다른 대화의 요청은 따로이고 온 차례다
  const second = requestOf(fail(await writeAt(aiIn(codex), '영희'), 'INVALID_STATE', 'cursor_with_person'))!;
  assert.notEqual(second.id, first.id);
  // 요청은 쥔 사람에게만 보인다. 요청한 대화에는 자기 요청(requested)만, 다른 쪽에는 아무것도 싣지 않는다
  assert.deepEqual(view(w.human).requests?.map((q) => q.id), [first.id, second.id]);
  assert.equal(view().requests, undefined);
  assert.deepEqual(view({ participant: AI_ID, connection: claude }).requested?.id, first.id);
  assert.equal(view({ participant: AI_ID, connection: claude }).requests, undefined);
  // 쥔 사람이 아니면 수락하지 못한다
  fail(await action(w.ai, 'allow', first.id), 'PERMISSION_DENIED');
  fail(await action(w.human, 'allow', 'q-없음'), 'INVALID_STATE', 'cursor_request_unknown');
  // [Allow] 는 그 대화에게 넘긴다. 다른 대화의 요청은 앞의 쥔 사람에게 온 것이라 지운다
  const allowed = await action(w.human, 'allow', first.id);
  assert.deepEqual(allowed.ok && { holder: allowed.cursor.holder, label: allowed.cursor.label }, { holder: 'ai', label: 'claude-code (conversation 1)' });
  assert.equal(view(w.human).requests, undefined);
  ok(await writeAt(aiIn(claude), '철수'));
  fail(await writeAt(aiIn(codex), '영희'), 'INVALID_STATE', 'cursor_with_other_ai');
  // 알림: [Edit], 두 요청의 접수, 수락
  assert.deepEqual(notices, ['human', 'human', 'human', 'ai']);
  await w.storage.close();
});

test('[Not now] 는 요청을 지우고, 그 쪽의 다음 시도는 cursor_request_declined 로 한 번 거절된다. 그 뒤의 시도는 새 요청이다. 요청에 시간 한도는 없다', async () => {
  const { w, aiIn, writeAt, action, view, requestOf } = await setup();
  ok(await action(w.human, 'edit') as never);
  const first = requestOf(fail(await writeAt(aiIn(claude), '철수'), 'INVALID_STATE', 'cursor_with_person'))!;
  const declined = await action(w.human, 'decline', first.id);
  assert.deepEqual(declined.ok && { changed: declined.changed, holder: declined.cursor.holder, requests: declined.cursor.requests }, { changed: true, holder: 'human', requests: undefined });
  fail(await action(w.human, 'decline', first.id), 'INVALID_STATE', 'cursor_request_unknown');
  const told = fail(await writeAt(aiIn(claude), '철수'), 'INVALID_STATE', 'cursor_request_declined');
  assert.match(told.summary, /^Tell your user now, in the chat, that .+ declined your request for the cursor\. This request changed nothing\. Trying again sends a new request/);
  assert.equal(requestOf(told), undefined, '거절을 알리는 시도는 요청을 접수하지 않는다');
  assert.equal(view(w.human).requests, undefined);
  const next = requestOf(fail(await writeAt(aiIn(claude), '철수'), 'INVALID_STATE', 'cursor_with_person'))!;
  assert.notEqual(next.id, first.id, '그 뒤의 시도는 새 요청이다');
  // 시간이 지나도 요청은 그대로다
  await sleep(30);
  assert.deepEqual(view(w.human).requests?.map((q) => q.id), [next.id]);
  await w.storage.close();
});

test('다른 사람이 쥐면 사람의 쓰기와 [Edit] 은 cursor_with_other_person 으로 거절되고 요청이 된다. [Cancel] 로 거두고, [Allow] 하면 요청한 사람이 쥔다', async () => {
  const { w, remote, mina, writeAt, action, view, requestOf } = await setup();
  // 원격 사람이 [Edit] 으로 빈 커서를 쥔다. 이름이 보인다
  const took = await action(remote, 'edit');
  assert.deepEqual(took.ok && { holder: took.cursor.holder, participant: took.cursor.participant, name: took.cursor.name }, { holder: 'human', participant: mina, name: 'Mina' });
  const refused = fail(await writeAt(w.human, '철수'), 'INVALID_STATE', 'cursor_with_other_person');
  assert.match(refused.summary, /^Mina is editing this work and holds the cursor\. This request changed nothing\. A request for the cursor was sent to Mina; the cursor comes to you when Mina allows it\./);
  const asked = requestOf(refused)!;
  assert.deepEqual({ kind: asked.kind, participant: asked.participant }, { kind: 'human', participant: HUMAN_ID });
  // [Edit] 도 같은 거절이고 같은 요청이다
  const edit = await action(w.human, 'edit');
  assert.equal(!edit.ok && edit.reason, 'cursor_with_other_person');
  assert.equal(requestOf(edit)!.id, asked.id);
  assert.equal(view(w.human).requested?.id, asked.id, '요청한 사람의 화면에는 기다리는 요청이 보인다');
  // [Cancel]
  const cancel = await action(w.human, 'cancel');
  assert.equal(cancel.ok && cancel.changed, true);
  assert.equal(view(remote).requests, undefined);
  assert.equal(view(w.human).requested, undefined);
  const cancelAgain = await action(w.human, 'cancel');
  assert.equal(cancelAgain.ok && cancelAgain.changed, false);
  // 다시 요청하고 Mina 가 수락하면 human-1 이 쥔다
  const again = requestOf(await action(w.human, 'edit'))!;
  assert.notEqual(again.id, asked.id);
  const allowed = await action(remote, 'allow', again.id);
  assert.deepEqual(allowed.ok && { holder: allowed.cursor.holder, participant: allowed.cursor.participant }, { holder: 'human', participant: HUMAN_ID });
  ok(await writeAt(w.human, '철수'));
  fail(await writeAt(remote, '영희'), 'INVALID_STATE', 'cursor_with_other_person');
  await w.storage.close();
});

test('AI 가 쥔 동안 사람의 쓰기와 [Edit] 은 cursor_with_ai 로 거절되고 그 대화에 요청을 접수한다. 요청은 그 대화에 한 번만 실리고 describe_document 의 cursor 에 남는다. AI 의 done 이 수락이고 기다린 사람이 쥔다', async () => {
  const { w, doc, aiIn, writeAt, action, view, requestOf } = await setup();
  ok(await writeAt(aiIn(claude), '철수'));
  const refused = fail(await writeAt(w.human, '영희'), 'INVALID_STATE', 'cursor_with_ai');
  assert.match(refused.summary, /A request for the cursor was sent to the AI; it sees the request in its next response and gives the cursor back with done\. To not wait, press \[Force take back\]\./);
  const asked = requestOf(refused)!;
  assert.equal(asked.participant, HUMAN_ID);
  // [Edit] 도 가져오지 않고 같은 요청이다
  const edit = await action(w.human, 'edit');
  assert.equal(!edit.ok && edit.reason, 'cursor_with_ai');
  assert.equal(requestOf(edit)!.id, asked.id);
  assert.equal(view().holder, 'ai');
  // 다른 대화와 사람에게는 싣지 않는다. 쥔 대화에는 한 번만 싣는다
  assert.deepEqual(w.engine.cursors.deliver(AI_ID, codex), []);
  const delivered = w.engine.cursors.deliver(AI_ID, claude);
  assert.deepEqual(delivered.map((d) => [d.documentId, d.request.id]), [[doc, asked.id]]);
  assert.deepEqual(w.engine.cursors.deliver(AI_ID, claude), [], '같은 요청은 다시 싣지 않는다');
  // describe_document 의 cursor 에는 답하기 전까지 남는다
  const described = (await w.reads.describeDocument(aiIn(claude), { guides: false })) as { cursor: { requests?: CursorRequestView[] } };
  assert.deepEqual(described.cursor.requests?.map((q) => q.id), [asked.id]);
  const other = (await w.reads.describeDocument(aiIn(codex), { guides: false })) as { cursor: { requests?: CursorRequestView[] } };
  assert.equal(other.cursor.requests, undefined);
  // done 이 수락이다. 빈 상태가 되고 기다린 사람이 [Edit] 으로 쥔다
  assert.equal(w.engine.cursors.release(doc, AI_ID, claude), true);
  assert.equal(view().holder, null);
  const took = await action(w.human, 'edit');
  assert.equal(took.ok && took.cursor.holder, 'human');
  await w.storage.close();
});

test('[Force take back] 은 AI 가 쥔 동안에만 가져온다. 원격 사람도 한다. 누가 눌렀는지 코어의 기록과 AI 의 cursor_taken 글에 남는다. 사람이 쥔 커서는 가져오지 않는다', async () => {
  const { w, remote, mina, aiIn, writeAt, view } = await setup();
  const log: string[] = [];
  w.engine.cursorLog = (line) => log.push(line);
  // 빈 커서는 그대로다
  const empty = await w.engine.takeCursorBack(remote);
  assert.deepEqual(empty.ok && { taken: empty.taken, holder: empty.cursor.holder }, { taken: false, holder: null });
  ok(await writeAt(aiIn(claude), '철수'));
  const taken = await w.engine.takeCursorBack(remote);
  assert.deepEqual(taken.ok && { taken: taken.taken, holder: taken.cursor.holder, participant: taken.cursor.participant }, { taken: true, holder: 'human', participant: mina });
  assert.equal(log.length, 1);
  assert.match(log[0], new RegExp(`^Cursor: Mina \\(${mina}\\) pressed Force take back on work ${w.documentId}; claude-code \\(conversation 1\\) had the cursor$`));
  const stopped = fail(await writeAt(aiIn(claude), '잇던 일'), 'INVALID_STATE', 'cursor_taken');
  assert.match(stopped.summary, /^The person took the cursor \(Mina pressed Force take back\)\./);
  // 사람이 쥔 커서는 다른 사람도 강제로 가져오지 않는다
  const refused = await w.engine.takeCursorBack(w.human);
  assert.equal(!refused.ok && refused.reason, 'cursor_with_other_person');
  assert.equal(view().participant, mina);
  assert.equal(log.length, 1);
  await w.storage.close();
});

test('쥔 사람의 화면이 모두 닫히고 정한 시간이 지나면 빈 상태가 된다. 그 안에 다시 열면 그대로다. 화면을 연 적 없이 API 로만 쓴 사람은 풀리지 않는다', async () => {
  const saved = process.env.AIC_CURSOR_SCREEN_GRACE_MS;
  process.env.AIC_CURSOR_SCREEN_GRACE_MS = '80';
  try {
    const { w, doc, notices, remote, action, view } = await setup();
    const presence: string[] = [];
    const onNotice = w.engine.onNotice;
    w.engine.onNotice = (d, kind, id) => {
      if (kind === 'presence') presence.push(id);
      onNotice(d, kind, id);
    };
    let detach = w.engine.presence.attach(doc, HUMAN_ID);
    assert.equal(presence.length, 1, '처음 연 화면은 presence 알림을 보낸다');
    ok(await action(w.human, 'edit') as never);
    // 새로 고침: 닫고 곧 다시 연다
    detach();
    detach = w.engine.presence.attach(doc, HUMAN_ID);
    await sleep(200);
    assert.equal(view().participant, HUMAN_ID, '정한 시간 안에 다시 열면 그대로다');
    // 한 사람이 화면을 둘 열면 둘 다 닫혀야 한다
    const detach2 = w.engine.presence.attach(doc, HUMAN_ID);
    detach();
    await sleep(200);
    assert.equal(view().participant, HUMAN_ID, '화면이 하나라도 열려 있으면 그대로다');
    detach2();
    for (let i = 0; i < 100 && view().holder !== null; i++) await sleep(10);
    assert.equal(view().holder, null, '모두 닫히고 정한 시간이 지나면 빈 상태다');
    assert.deepEqual(notices, ['human', 'empty']);

    // 화면을 연 적이 없는 사람(API 만 씀)은 닫혔다고 보지 않는다
    ok(await action(remote, 'edit') as never);
    await sleep(200);
    assert.equal(view().holder, 'human');
    await w.storage.close();
  } finally {
    if (saved === undefined) delete process.env.AIC_CURSOR_SCREEN_GRACE_MS;
    else process.env.AIC_CURSOR_SCREEN_GRACE_MS = saved;
  }
});

test('Cursors: 참여자를 빼면 그 사람이 쥔 커서는 정한 시간 뒤 빈 상태가 되고 요청은 곧바로 지운다. AI 참여자를 빼면 쥔 커서는 곧바로 빈 상태가 된다', async () => {
  const changed: string[] = [];
  const c = new Cursors((doc) => changed.push(doc), undefined, 0, 40);
  c.screenOpen = () => true;
  assert.equal(c.takeByPerson('d1', 'remote-1', 'Mina'), true);
  const q = c.request('d1', { kind: 'human', participant: HUMAN_ID, name: 'Me' });
  assert.ok(q);
  // human-1 이 쥔 다른 작업에 remote-1 이 보낸 요청
  c.takeByPerson('d2', HUMAN_ID, 'Me');
  c.request('d2', { kind: 'human', participant: 'remote-1', name: 'Mina' });
  assert.equal(c.view('d2', { participant: HUMAN_ID }).requests?.length, 1);
  c.screenOpen = () => false;
  c.dropParticipant('remote-1');
  assert.equal(c.view('d2', { participant: HUMAN_ID }).requests, undefined, '뺀 참여자의 요청은 곧바로 지운다');
  assert.equal(c.view('d1').participant, 'remote-1', '곧바로 풀지는 않는다');
  for (let i = 0; i < 100 && c.view('d1').holder !== null; i++) await sleep(10);
  assert.equal(c.view('d1').holder, null);

  // AI 참여자를 빼면 쥔 커서는 곧바로 빈 상태다
  c.take('d3', 'remote-2', { session: 's9', app: 'codex' });
  assert.equal(c.view('d3').holder, 'ai');
  c.dropParticipant('remote-2');
  assert.equal(c.view('d3').holder, null);
});

test('Cursors: 사람의 쥐기와 돌려주기, 요청의 수락과 거절과 거두기는 쥔 사람과 요청한 쪽에서만 된다. 쥔 쪽이 바뀌면 앞의 요청과 거절 표시는 지운다', () => {
  const changed: string[] = [];
  const asked: string[] = [];
  const c = new Cursors((doc) => changed.push(doc), undefined, 0, 0);
  c.onRequests = (doc) => asked.push(doc);
  // 빈 상태에는 요청을 접수하지 않는다
  assert.equal(c.request('d', { kind: 'human', participant: 'remote-1', name: 'Mina' }), null);
  assert.equal(c.takeByPerson('d', HUMAN_ID, 'Me'), true);
  assert.equal(c.giveBack('d', 'remote-1'), false, '쥐지 않은 사람은 돌려주지 못한다');
  const q = c.request('d', { kind: 'human', participant: 'remote-1', name: 'Mina' })!;
  assert.equal(c.allow('d', 'remote-1', q.id), null, '쥐지 않은 사람은 수락하지 못한다');
  assert.equal(c.decline('d', 'remote-1', q.id), null);
  assert.equal(c.cancelRequest('d', HUMAN_ID), false, '자기 요청이 없으면 거두지 못한다');
  assert.ok(c.decline('d', HUMAN_ID, q.id));
  assert.deepEqual(asked, ['d', 'd']);
  // 거절 표시는 쥔 쪽이 바뀌면 지운다
  assert.equal(c.giveBack('d', HUMAN_ID), true);
  assert.equal(c.takeDeclined('d', 'remote-1'), false);
  assert.deepEqual(changed, ['d', 'd']);
});

test('붙어 있는 참여자(presence): 화면을 연 사람과 요청을 보낸 AI 대화가 나오고, 쥔 쪽과 읽는 쪽 자신이 표시된다. 키와 주소는 싣지 않는다', async () => {
  const { w, doc, mina, remote, aiIn, writeAt } = await setup();
  const rows = (viewer: { documentId: string; participant: string; connection?: RequestConnection }) => w.tx((t) => w.engine.presenceRows(t, viewer));
  assert.deepEqual(await rows(w.human), []);
  const close = w.engine.presence.attach(doc, HUMAN_ID);
  w.engine.presence.attach(doc, mina);
  w.engine.cursors.touch(doc, AI_ID, claude, '장면을 고치는 중');
  ok(await writeAt(aiIn(claude), '철수'));
  const seen = await rows(w.human);
  assert.deepEqual(
    seen.map((r) => ({ ...r, ...(r.doing ? { doing: { text: r.doing.text, at: 'at' } } : {}) })),
    [
      { participant: HUMAN_ID, kind: 'human', name: seen[0].name, holding: false, self: true },
      { participant: mina, kind: 'human', name: 'Mina', holding: false, self: false },
      { participant: AI_ID, kind: 'ai', name: seen[2].name, label: 'claude-code (conversation 1)', holding: true, self: false, doing: { text: '장면을 고치는 중', at: 'at' } },
    ],
  );
  assert.equal((await rows(aiIn(claude))).find((r) => r.kind === 'ai')!.self, true, 'AI 대화는 자기 줄이 self 다');
  assert.equal((await rows(remote)).find((r) => r.participant === mina)!.self, true);
  assert.ok(!JSON.stringify(seen).includes('s-claude'), '세션 번호는 싣지 않는다');
  close();
  assert.deepEqual((await rows(w.human)).map((r) => r.participant), [mina, AI_ID]);
  await w.storage.close();
});

test('원격 참여자는 처음 요청한 작업에 공통 history 의 끝에서 갈래가 생긴다(032 47절 8번 가). 갈래가 생기기 전에는 거절되고, 남의 합쳐지지 않은 변경을 들이지 않는다', async () => {
  const w = await world();
  const people = new Participants(w.storage, new Auth(w.storage));
  await people.load();
  const id = (await people.add('ai', 'Helper')).participant.id;
  const ctx = { documentId: w.documentId, participant: id };
  // AI 의 합쳐지지 않은 변경 하나
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: 'AI 의 노드', kind: '인물' } }]));
  fail(await w.engine.apply(ctx, { requestId: 'j1', base: await w.latest(), steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }), 'PERMISSION_DENIED');
  const commonEnd = await w.tx((t) => w.engine.history.commonEnd(t));
  // 작업의 목록에 없으면 갈래를 만들지 않고 거절한다(cursor.md 13절 10번)
  await assert.rejects(w.engine.joinWork(w.documentId, id), (e: { code?: string; reason?: string }) => e.code === 'PERMISSION_DENIED' && e.reason === 'not_on_work_list');
  assert.equal(await w.tx((t) => t.branch(id)), null);
  await w.engine.workAccess.set(w.documentId, id, true);
  await w.engine.joinWork(w.documentId, id);
  const branch = await w.tx((t) => t.branch(id));
  assert.equal(branch?.forkedFrom, commonEnd, '공통 history 의 끝에서 갈래가 생긴다');
  ok(await w.engine.apply(ctx, { requestId: 'j2', base: await w.latest(), steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }));
  // 다시 불러도 갈래는 그대로다
  await w.engine.joinWork(w.documentId, id);
  assert.equal((await w.tx((t) => t.branch(id)))?.forkedFrom, commonEnd);
  // 없는 작업과 모르는 원격 참여자는 목록에 없으므로 거절하고 아무것도 만들지 않는다
  await assert.rejects(w.engine.joinWork('doc-없음', id), /cannot enter work doc-없음/);
  await assert.rejects(w.engine.joinWork(w.documentId, 'remote-99'), /cannot enter work/);
  assert.equal(await w.tx((t) => t.branch('remote-99')), null);
  // 참여자 화면에서 더하지 않은 참여자는 들이지 않는다(유효한 키여도 갈래가 없는 작업은 읽지 못한다. memo-image-access 시험의 경계)
  await w.storage.ensureParticipants([{ id: 'outsider', kind: 'human', name: '작업 밖의 사람' }]);
  await w.engine.joinWork(w.documentId, 'outsider');
  assert.equal(await w.tx((t) => t.branch('outsider')), null);
  await w.storage.close();
});

test('참여자: id 는 remote-1 부터 차례이고 다시 쓰지 않는다. 키는 해시만 저장하고, 새 키와 빼기는 옛 키를 거둔다. 기본 참여자는 바꾸지 못한다', async () => {
  const w = await world();
  const auth = new Auth(w.storage);
  const people = new Participants(w.storage, auth);
  await people.load();
  assert.deepEqual(people.list().map((p) => [p.id, p.local, p.active]), [[HUMAN_ID, true, true], [AI_ID, true, true]]);
  const a = await people.add('human', '  Mina\n Park ');
  assert.equal(a.participant.id, 'remote-1');
  assert.equal(a.participant.name, 'Mina Park', '제어 문자와 겹친 빈칸을 지운다');
  assert.equal(await auth.identify(a.key), 'remote-1');
  const b = await people.add('ai', 'Helper');
  assert.equal(b.participant.id, 'remote-2');
  // 키는 해시만 저장한다
  const dump = JSON.stringify(await w.storage.keyedParticipants()) + JSON.stringify(await w.storage.participants());
  assert.ok(!dump.includes(a.key) && !dump.includes(b.key));
  // 새 키는 옛 키를 거둔다
  const fresh = await people.newKey('remote-1');
  assert.equal(await auth.identify(a.key), null);
  assert.equal(await auth.identify(fresh), 'remote-1');
  // 빼면 키를 모두 거두고 줄은 남긴다. 번호는 다시 쓰지 않는다
  await people.remove('remote-2');
  assert.equal(await auth.identify(b.key), null);
  assert.deepEqual(people.list().find((p) => p.id === 'remote-2')?.active, false);
  assert.equal((await people.add('human', 'Next')).participant.id, 'remote-3');
  // 코어를 다시 켜도 같다
  const reloaded = new Participants(w.storage, auth);
  await reloaded.load();
  assert.deepEqual(reloaded.list().map((p) => [p.id, p.active]), [[HUMAN_ID, true], [AI_ID, true], ['remote-1', true], ['remote-2', false], ['remote-3', true]]);
  // 기본 참여자와 모르는 참여자, 잘못된 입력은 거절한다
  await assert.rejects(people.remove(HUMAN_ID), /Only participants added on this screen/);
  await assert.rejects(people.newKey('remote-99'), /Cannot find participant remote-99/);
  await assert.rejects(people.add('robot', 'x'), /kind is human or ai/);
  await assert.rejects(people.add('human', '   '), /Write a name of 1 to 40 characters/);
  assert.equal(participantName('가'.repeat(41)), null);
  await w.storage.close();
});

test('참여자 화면의 요청은 이 컴퓨터의 사람 키로, 이 컴퓨터에서, 이 컴퓨터의 주소로 보낸 것만 받는다', () => {
  const local = { host: '127.0.0.1:4999', origin: 'http://127.0.0.1:4999' };
  assert.equal(participantsRefusal(HUMAN_ID, '127.0.0.1', local, 4999), null);
  assert.equal(participantsRefusal(HUMAN_ID, '::ffff:127.0.0.1', local, 4999), null);
  assert.equal(participantsRefusal(HUMAN_ID, '::1', { host: 'localhost:4999' }, 4999), null);
  assert.match(participantsRefusal('remote-1', '127.0.0.1', local, 4999)!, /Only the person on the computer that runs the core/);
  assert.match(participantsRefusal(AI_ID, '127.0.0.1', local, 4999)!, /Only the person/);
  assert.match(participantsRefusal(HUMAN_ID, '192.168.0.7', local, 4999)!, /only on the computer that runs the core/);
  assert.match(participantsRefusal(HUMAN_ID, undefined, local, 4999)!, /only on the computer that runs the core/);
  // 내부망 연결이어도 다른 주소의 Host 는 받지 않는다
  assert.notEqual(participantsRefusal(HUMAN_ID, '127.0.0.1', { host: '192.168.0.7:4999' }, 4999), null);
  assert.equal(loopbackPeer('127.5.0.1'), true);
  assert.equal(loopbackPeer('10.0.0.1'), false);
});
