// 커서(999 3.1절, 032 33절, rawdev 2026-11-22). 누가 개념을 고치는지는 하나다. AI 의 개념 쓰기가 커서를 쥐고, 그동안 사람의 개념 쓰기와
// 옮기기는 거절된다. AI 가 돌려주거나 사람이 가져오면 사람이 다시 고친다. 메모와 작업 의도는 커서와 상관없다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OperationOk, RecordId } from '@aic/protocol';
import { appName, Cursors, isLoopback, Switches, type RequestConnection } from '../../packages/core/src/index.ts';
import { fail, ok, sample, world } from './helpers.ts';

async function setup() {
  const w = await world();
  w.engine.cursorOn = true;
  const notices: string[] = [];
  w.engine.onNotice = (_doc, kind, id) => {
    if (kind === 'cursor') notices.push(id);
  };
  const node = (name: string) => [{ op: 'node.add', input: { name, kind: '인물' } }];
  const memo = (text: string) => [{ op: 'core.memo.add', input: { text } }];
  return { w, notices, node, memo, cursor: () => w.engine.cursors.view(w.documentId) };
}

test('커서를 켜지 않은 엔진은 막지 않는다. 커서는 늘 사람에게 있는 것으로 보인다', async () => {
  const w = await world();
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '철수', kind: '인물' } }]));
  ok(await w.apply(w.human, await w.latest(), [{ op: 'node.add', input: { name: '영희', kind: '인물' } }]));
  assert.deepEqual(w.engine.cursors.view(w.documentId), { holder: 'human', participant: null, since: null });
  await w.storage.close();
});

test('AI 의 개념 쓰기가 커서를 쥐고, 그동안 사람의 개념 쓰기와 옮기기는 cursor_with_ai 로 거절되며 아무것도 저장하지 않는다. 메모는 쓴다', async () => {
  const { w, notices, node, memo, cursor } = await setup();
  // 처음은 빈 상태다(032 47절 2번, rawdev 2026-12-06). 예전에는 사람에게 있었고 사람이 먼저 고쳤다. 지금은 사람이 고치면 사람이 쥐므로
  // 이 시험은 빈 커서에서 시작한다
  assert.deepEqual(cursor(), { holder: null, participant: null, since: null });
  // AI 의 메모만 있는 요청은 커서를 쥐지 않는다
  ok(await w.apply(w.ai, await w.latest(), memo('AI 의 메모')));
  assert.equal(cursor().holder, null);
  assert.deepEqual(notices, []);
  // 빈 커서는 AI 의 개념 쓰기가 묻지 않고 쥔다
  ok(await w.apply(w.ai, await w.latest(), node('철수')));
  assert.deepEqual({ holder: cursor().holder, participant: cursor().participant }, { holder: 'ai', participant: w.ai.participant });
  assert.ok(cursor().since);
  assert.deepEqual(notices, ['ai']);
  // 이어지는 AI 의 쓰기는 알림을 더 보내지 않는다
  ok(await w.apply(w.ai, await w.latest(), node('민수')));
  assert.deepEqual(notices, ['ai']);

  const before = await w.latest();
  const refused = fail(await w.apply(w.human, before, node('사람의 노드')), 'INVALID_STATE', 'cursor_with_ai');
  // [Take back] 은 [Force take back] 으로 이름이 바뀌었다(032 47절 6-1번). 사람의 쓰기는 그 AI 대화에 요청을 접수한다
  assert.match(refused.summary, /\[Force take back\]/);
  assert.equal((refused as unknown as { cursor: { holder: string } }).cursor.holder, 'ai');
  assert.equal((refused as unknown as { cursorRequest: { participant: string } }).cursorRequest.participant, w.human.participant);
  assert.equal(await w.latest(), before, '거절된 요청은 아무것도 저장하지 않는다');
  // 되돌리기와 옮기기도 같다
  fail(await w.engine.restore(w.human, { requestId: 'c-restore', base: before, to: w.first }), 'INVALID_STATE', 'cursor_with_ai');
  const added = ok(await w.engine.addInstance(w.ai, { requestId: 'c-add', base: before, package: 'aic.story', title: '둘째' })) as OperationOk & { instance: RecordId };
  const sw = new Switches(w.engine);
  const moved = await sw.propose(w.human, { requestId: 'c-sw', base: await w.latest(), to: added.instance });
  assert.equal(moved.ok === false && moved.reason, 'cursor_with_ai', JSON.stringify(moved));
  // 메모는 커서와 상관없이 쓴다
  ok(await w.apply(w.human, await w.latest(), memo('사람의 메모')));
  assert.equal(cursor().holder, 'ai');
  await w.storage.close();
});

test('AI 가 돌려주면 빈 상태가 되고 사람이 고친다. 쥐고 있지 않은 AI 의 돌려주기는 아무 일도 없다', async () => {
  const { w, notices, node, cursor } = await setup();
  assert.equal(w.engine.cursors.release(w.documentId, w.ai.participant), false);
  ok(await w.apply(w.ai, await w.latest(), node('철수')));
  assert.equal(w.engine.cursors.release(w.documentId, w.ai.participant), true);
  // AI 가 돌려주면 빈 상태다(032 47절 2번). 예전에는 사람에게 돌아갔다
  assert.equal(cursor().holder, null);
  assert.deepEqual(notices, ['ai', 'empty']);
  ok(await w.apply(w.human, await w.latest(), node('영희')));
  // 사람이 빈 커서에서 고치면 사람이 쥔다(032 47절 5번). 예전에는 AI 의 다음 쓰기가 바로 됐다. 지금은 사람이 [Done] 으로 돌려준 뒤에 된다
  assert.equal(cursor().participant, w.human.participant);
  assert.equal(w.engine.cursors.giveBack(w.documentId, w.human.participant), true);
  // AI 가 다시 쓰면 다시 쥔다
  ok(await w.apply(w.ai, await w.latest(), node('민수')));
  assert.equal(cursor().holder, 'ai');
  await w.storage.close();
});

test('사람이 가져오면 사람이 고치고, 그 AI 의 쓰기는 다시 읽을 때까지 cursor_taken 으로 거절된다. 다시 읽은 뒤의 쓰기는 커서를 다시 쥔다', async () => {
  const { w, notices, node, memo, cursor } = await setup();
  ok(await w.apply(w.ai, await w.latest(), node('철수')));
  // AI 는 가져오지 못한다
  fail(await w.engine.takeCursorBack(w.ai), 'PERMISSION_DENIED');
  assert.equal(cursor().holder, 'ai');
  const taken = await w.engine.takeCursorBack(w.human);
  assert.deepEqual(taken.ok && { taken: taken.taken, holder: taken.cursor.holder }, { taken: true, holder: 'human' });
  assert.deepEqual(notices, ['ai', 'human']);
  // 이미 사람에게 있으면 그대로다
  const again = await w.engine.takeCursorBack(w.human);
  assert.equal(again.ok && again.taken, false);
  ok(await w.apply(w.human, await w.latest(), node('영희')));

  const before = await w.latest();
  const refused = fail(await w.apply(w.ai, before, node('AI 가 잇던 일')), 'INVALID_STATE', 'cursor_taken');
  assert.match(refused.summary, /read_changes/);
  assert.equal(await w.latest(), before);
  assert.equal(cursor().holder, 'human', '거절된 요청은 커서를 쥐지 않는다');
  // 메모는 그동안에도 쓴다
  ok(await w.apply(w.ai, await w.latest(), memo('AI 의 메모')));
  // 다시 읽은 뒤에는 cursor_taken 이 아니다(MCP 의 read_changes, read_concept 가 부른다). 가져온 사람이 쥐고 있으므로(032 47절 6-1번) 예전처럼
  // 바로 쓰지 않고 cursor_with_person 으로 거절되며 요청이 접수된다. 사람이 [Allow] 를 누르면 그 대화가 쥐고 다음 쓰기가 된다
  w.engine.cursors.reread(w.documentId, w.ai.participant);
  const asked = fail(await w.apply(w.ai, await w.latest(), node('다시 읽고 이음')), 'INVALID_STATE', 'cursor_with_person');
  const request = (asked as unknown as { cursorRequest: { id: string } }).cursorRequest;
  assert.ok(w.engine.cursors.allow(w.documentId, w.human.participant, request.id));
  ok(await w.apply(w.ai, await w.latest(), node('다시 읽고 이음')));
  assert.equal(cursor().holder, 'ai');
  await w.storage.close();
});

test('AI 가 돌려주는 것을 잊고 요청을 보내지 않으면 커서가 저절로 빈 상태가 되고 알림이 간다. 가져온 것이 아니라 다시 읽지 않아도 된다. 요청을 이어 보내면 돌아가지 않는다', async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // 부하가 크면 타이머가 늦으므로 돌아갈 때까지 1초 안에서 기다린다
  const humanAgain = async (c: Cursors, doc: string) => {
    for (let i = 0; i < 100 && c.view(doc).holder === 'ai'; i++) await sleep(10);
    return c.view(doc);
  };
  const changed: string[] = [];
  const cursors = new Cursors((doc) => changed.push(doc), undefined, 30);
  cursors.take('d1', 'ai-1');
  assert.equal(cursors.view('d1').holder, 'ai');
  assert.deepEqual(changed, ['d1']);
  const back = await humanAgain(cursors, 'd1');
  // 빈 상태다(032 47절 2번). 예전에는 사람에게 돌아갔다
  assert.deepEqual({ holder: back.holder, participant: back.participant }, { holder: null, participant: null });
  assert.deepEqual(changed, ['d1', 'd1'], '돌아갈 때 알린다');
  assert.equal(cursors.mustReread('d1', 'ai-1'), false, '사람이 가져간 것이 아니다');

  // 쉬는 시간보다 짧은 간격으로 요청을 이어 보내면 돌아가지 않는다. 간격이 타이머의 오차보다 넉넉하도록 쉬는 시간을 길게 준다
  const busy = new Cursors(() => {}, undefined, 150);
  busy.take('d2', 'ai-1');
  for (let i = 0; i < 10; i++) {
    await sleep(20);
    busy.touch('d2', 'ai-1');
  }
  assert.equal(busy.view('d2').holder, 'ai', '쉬는 시간보다 오래 요청을 이어 보내는 동안 쥐고 있다');
  // 요청을 멈추면 돌아간다
  assert.equal((await humanAgain(busy, 'd2')).holder, null);
  // 쥐지 않은 AI 의 touch 는 아무 일도 없다
  busy.touch('d2', 'ai-2');
  assert.equal(busy.view('d2').holder, null);
});

/** 둘째 인스턴스를 더하고 옮기기를 준비한다. 인스턴스 더하기는 커서를 쥐지 않는다. */
async function second(w: Awaited<ReturnType<typeof setup>>['w']) {
  const added = ok(await w.engine.addInstance(w.ai, { requestId: 'p-add', base: await w.latest(), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: RecordId };
  return { to: added.instance, sw: new Switches(w.engine), editing: () => w.tx((t) => w.engine.editing(t)) };
}

test('커서를 쥔 AI 의 옮기기는 사람의 동의를 기다리지 않고 바로 옮긴다. 그동안 사람의 쓰기와 옮기기는 거절되고, 이유는 옮김의 원인과 글에 남는다', async () => {
  const { w, node, cursor } = await setup();
  const { to, sw, editing } = await second(w);
  assert.equal(cursor().holder, null, '인스턴스 더하기는 커서를 쥐지 않는다');
  const req = { requestId: 'p-1', base: await w.latest(), to, reason: '둘째 화면의 인물을 고치려고' };
  const moved = await sw.propose(w.ai, req);
  assert.ok(moved.ok, JSON.stringify(moved));
  assert.equal(moved.switched, true);
  assert.deepEqual(moved.switch, {
    revision: moved.revision,
    proposal: moved.proposal.id,
    from: 'p1',
    to,
    mode: 'ai_direct',
    proposedBy: w.ai.participant,
    pendingHuman: [],
    reason: '둘째 화면의 인물을 고치려고',
  });
  assert.equal(moved.proposal.status, 'committed');
  assert.match(moved.summary, /switched by the AI/);
  assert.match(moved.summary, /Reason: 둘째 화면의 인물을 고치려고/);
  assert.equal(await editing(), to);
  assert.equal(cursor().holder, 'ai', '옮긴 AI 가 커서를 쥔다');
  assert.equal(await w.tx((t) => t.openSwitchProposal()), null, '열린 제안이 남지 않는다');
  // 제안의 줄은 결과의 상태로 한 번만 들어간다
  assert.deepEqual((await w.tx((t) => t.switchProposalEvents(moved.proposal.id))).map((e) => [e.seq, e.action, e.status]), [[1, 'propose', 'committed']]);
  assert.equal((await w.reads.readInstances(w.human)).lastSwitch?.mode, 'ai_direct');
  // 응답을 잃고 같은 요청을 다시 보내면 같은 응답이다
  assert.deepEqual(await sw.propose(w.ai, req), moved);
  // 사람의 개념 쓰기와 옮기기는 AI 가 돌려줄 때까지 거절된다
  const before = await w.latest();
  fail(await w.apply(w.human, before, node('사람의 노드')), 'INVALID_STATE', 'cursor_with_ai');
  const back = await sw.propose(w.human, { requestId: 'p-2', base: before, to: 'p1' });
  assert.equal(back.ok === false && back.reason, 'cursor_with_ai', JSON.stringify(back));
  assert.equal(await w.latest(), before);
  // AI 가 돌려주면 사람이 옮긴 화면에서 고친다
  w.engine.cursors.release(w.documentId, w.ai.participant);
  ok(await w.apply(w.human, await w.latest(), node('사람의 노드')));
  await w.storage.close();
});

test('AI 가 바로 옮길 때 AI 가 아직 보지 않은 사람의 변경은 옮김에 적히고, AI 의 합쳐지지 않은 변경은 사람의 다음 요청에서 공통에 든다', async () => {
  const { w, node, memo } = await setup();
  const { to, sw } = await second(w);
  const pending = (who: typeof w.ai) => w.tx(async (t) => (await w.engine.history.pendingRevisions(t, who.participant)).map((r) => r.id));
  const base0 = await w.latest();
  // AI 가 고치고 돌려준 뒤, 그 변경을 아직 그리지 않은 화면에서 사람이 고친다. 둘 다 공통에 들지 않은 채다
  const a = ok(await w.apply(w.ai, base0, node('철수')));
  w.engine.cursors.release(w.documentId, w.ai.participant);
  const h = ok(await w.apply(w.human, base0, node('영희')));
  // 사람이 고치면 사람이 쥐므로(032 47절 5번) [Done] 으로 돌려준 뒤에 AI 가 옮긴다. 예전에는 돌려줄 것이 없었다
  w.engine.cursors.giveBack(w.documentId, w.human.participant);
  // AI 는 사람의 변경을 보지 않은 기준(자기 마지막 변경)으로 옮긴다
  const moved = await sw.propose(w.ai, { requestId: 'p-1', base: a.revision, to });
  assert.ok(moved.ok && moved.switched, JSON.stringify(moved));
  assert.deepEqual(moved.switch?.pendingHuman, [h.revision]);
  assert.match(moved.summary, new RegExp(`Changes by the person the AI has not seen yet: ${h.revision}`));
  // 사람의 확인이 없었으므로 AI 의 변경은 아직 AI 의 몫이다
  assert.deepEqual(await pending(w.ai), [a.revision]);
  // AI 가 돌려준 뒤 사람이 화면에서 보내는 다음 요청이 그 변경을 공통에 넣는다
  w.engine.cursors.release(w.documentId, w.ai.participant);
  ok(await w.apply(w.human, await w.latest(), memo('사람의 메모')));
  assert.deepEqual(await pending(w.ai), []);
  await w.storage.close();
});

test('사람이 커서를 가져간 뒤에는 AI 의 옮기기가 cursor_taken 으로 거절되고 아무것도 바꾸지 않는다. 다시 읽은 뒤에는 옮긴다', async () => {
  const { w, node, cursor } = await setup();
  const { to, sw, editing } = await second(w);
  ok(await w.apply(w.ai, await w.latest(), node('철수')));
  await w.engine.takeCursorBack(w.human);
  const before = await w.latest();
  const refused = await sw.propose(w.ai, { requestId: 'p-1', base: before, to });
  assert.equal(refused.ok === false && refused.reason, 'cursor_taken', JSON.stringify(refused));
  assert.equal(await w.latest(), before);
  assert.equal(await editing(), 'p1');
  assert.equal(await w.tx((t) => t.openSwitchProposal()), null);
  assert.equal(cursor().holder, 'human');
  w.engine.cursors.reread(w.documentId, w.ai.participant);
  // 가져온 사람이 쥐고 있으므로(032 47절 6-1번) [Done] 으로 돌려준 뒤에 옮긴다. 예전에는 다시 읽으면 바로 옮겼다
  w.engine.cursors.giveBack(w.documentId, w.human.participant);
  const moved = await sw.propose(w.ai, { requestId: 'p-2', base: await w.latest(), to });
  assert.ok(moved.ok && moved.switched, JSON.stringify(moved));
  assert.equal(await editing(), to);
  await w.storage.close();
});

/** AI 가 바로 옮기려는데 합치기에서 부딪힘이 생겨 보류된 데까지 간다. */
async function held() {
  const { w } = await setup();
  const s = await sample(w);
  // 예제를 넣은 AI 가 커서를 돌려준 뒤에 사람이 고친다
  w.engine.cursors.release(w.documentId, w.ai.participant);
  const { to, sw, editing } = await second(w);
  const base0 = await w.latest();
  ok(await w.apply(w.human, base0, [{ op: 'node.update', input: { node: s.$철수, name: '사람의 철수' } }]));
  // 사람이 고치면 사람이 쥐므로(032 47절 5번) [Done] 으로 돌려준다. 예전에는 돌려줄 것이 없었다
  w.engine.cursors.giveBack(w.documentId, w.human.participant);
  // 사람의 변경을 보지 않은 AI 가 같은 node 를 다르게 고치고, 그 변경까지 본 기준으로 옮긴다. 합치기에서 처음 부딪힘이 생긴다
  const a = ok(await w.apply(w.ai, base0, [{ op: 'node.update', input: { node: s.$철수, name: 'AI 의 철수' } }]));
  const r = await sw.propose(w.ai, { requestId: 'h-1', base: a.revision, to });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.switched, false);
  assert.equal(r.proposal.status, 'needs_resolution');
  const conflict = (await w.tx((t) => t.openConflicts())).map((c) => c.id);
  assert.equal(conflict.length, 1);
  assert.match(r.summary, new RegExp(`After resolving conflicts ${conflict[0]}, send propose_switch again, or`));
  assert.equal((await w.tx((t) => t.switchProposal(r.proposal.id)))?.heldMode, 'ai_direct');
  assert.equal(await editing(), 'p1');
  // AI 가 자기 변경을 철회해 부딪힘을 푼다
  ok(await w.apply(w.ai, await w.latest(), [], { resolves: conflict, take: 'theirs' }));
  return { w, to, sw, editing, proposal: r.proposal.id };
}

test('부딪힘이 있으면 AI 의 옮기기는 보류되고, 푼 뒤 AI 가 다시 보내면 앞 제안을 바꾸고 바로 옮긴다', async () => {
  const { w, to, sw, editing, proposal } = await held();
  const moved = await sw.propose(w.ai, { requestId: 'h-2', base: await w.latest(), to });
  assert.ok(moved.ok && moved.switched, JSON.stringify(moved));
  assert.equal(moved.switch?.mode, 'ai_direct');
  assert.match(moved.summary, new RegExp(`Replaced the earlier proposal ${proposal}\\.`));
  assert.equal((await w.tx((t) => t.switchProposal(proposal)))?.status, 'replaced');
  assert.equal(await editing(), to);
  await w.storage.close();
});

test('보류된 AI 의 옮기기를 사람이 화면에서 누르면 AI 의 제안에 사람이 동의한 것으로 옮긴다', async () => {
  const { w, to, sw, editing, proposal } = await held();
  const c = await sw.act(w.human, { requestId: 'h-3', base: await w.latest(), proposal, action: 'agree' });
  assert.ok(c.ok && c.switched, JSON.stringify(c));
  assert.equal(c.switch?.mode, 'agreed');
  assert.equal(await editing(), to);
  await w.storage.close();
});

test('커서를 끈 코어에서는 AI 의 옮기기가 예전처럼 사람의 동의를 기다린다', async () => {
  const { w } = await setup();
  w.engine.cursorOn = false;
  const { to, sw, editing } = await second(w);
  const p = await sw.propose(w.ai, { requestId: 'p-1', base: await w.latest(), to });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.switched, false);
  assert.equal(p.proposal.status, 'waiting_human');
  assert.equal(await editing(), 'p1');
  const agreed = await sw.act(w.human, { requestId: 'p-2', base: await w.latest(), proposal: p.proposal.id, action: 'agree' });
  assert.equal(agreed.ok && agreed.switched, true, JSON.stringify(agreed));
  assert.equal(agreed.ok && agreed.switch?.mode, 'agreed');
  await w.storage.close();
});

// ---- 여러 AI 대화(032 33절 12번, rawdev 2026-12-01). 모든 AI 가 참여자 하나라서 커서는 MCP 연결(대화)마다 쥔다 ----

/** 같은 AI 참여자의 두 대화. Claude Code 와 Codex 처럼 앱이 다르다. */
const claude: RequestConnection = { session: 's-claude', app: 'claude-code', ip: '127.0.0.1' };
const codex: RequestConnection = { session: 's-codex', app: 'codex', ip: '::1' };

test('Cursors: 같은 참여자의 두 대화는 따로다. 쥔 대화는 그대로 쥐고, 다른 대화는 heldByOther 로 막히며, done(release) 은 쥔 대화만 한다', () => {
  const changed: string[] = [];
  const c = new Cursors((doc) => changed.push(doc), () => 't', 0);
  c.take('d1', 'ai-1', claude);
  assert.deepEqual(c.view('d1'), { holder: 'ai', participant: 'ai-1', since: 't', app: 'claude-code', label: 'claude-code (conversation 1)' }, 'loopback 이면 ip 를 싣지 않는다');
  assert.deepEqual(changed, ['d1']);
  // 쥔 대화의 다음 요청은 아무것도 바꾸지 않는다
  assert.equal(c.heldByOther('d1', 'ai-1', claude), null);
  c.take('d1', 'ai-1', claude);
  assert.deepEqual(changed, ['d1']);
  // 같은 참여자라도 다른 대화는 막힌다. 세션이 없는 요청(호스트 API)도 다른 대화다
  assert.deepEqual(c.heldByOther('d1', 'ai-1', codex), { label: 'claude-code (conversation 1)' });
  assert.deepEqual(c.heldByOther('d1', 'ai-1'), { label: 'claude-code (conversation 1)' });
  // 다른 작업에는 상관없다
  assert.equal(c.heldByOther('d2', 'ai-1', codex), null);
  // 쥐지 않은 대화의 done 은 아무 일도 없다
  assert.equal(c.release('d1', 'ai-1', codex), false);
  assert.equal(c.release('d1', 'ai-1'), false);
  assert.equal(c.view('d1').holder, 'ai');
  assert.equal(c.release('d1', 'ai-1', claude), true);
  // 빈 상태다(032 47절 2번). 예전에는 사람에게 돌아갔다
  assert.deepEqual(c.view('d1'), { holder: null, participant: null, since: 't' });
  assert.deepEqual(changed, ['d1', 'd1']);
  // 풀렸으면 먼저 쓰는 대화가 쥔다
  assert.equal(c.heldByOther('d1', 'ai-1', codex), null);
  c.take('d1', 'ai-1', codex);
  assert.equal(c.view('d1').label, 'codex (conversation 1)', '앱마다 번호를 따로 붙인다');
  // 세션이 없는 대화가 쥐면 이름이 없고, 그 대화는 참여자마다 하나다
  c.release('d1', 'ai-1', codex);
  c.take('d1', 'ai-1');
  assert.deepEqual(c.view('d1'), { holder: 'ai', participant: 'ai-1', since: 't' });
  assert.deepEqual(c.heldByOther('d1', 'ai-1', claude), { label: null });
  assert.equal(c.heldByOther('d1', 'ai-1'), null);
  assert.equal(c.release('d1', 'ai-1'), true);
});

test('Cursors: 보이는 이름은 코어를 켠 뒤 앱마다 처음 본 차례이고, IP 는 이 컴퓨터가 아닐 때만 싣는다. 앱 이름이 없으면 AI 다', () => {
  const c = new Cursors(() => {}, () => 't', 0);
  // 요청을 보낸 차례로 번호를 붙이고, 한 번 붙인 번호는 그대로다
  c.touch('d1', 'ai-1', { session: 'a', app: 'claude-code' });
  c.touch('d2', 'ai-1', { session: 'b', app: 'codex' });
  c.touch('d1', 'ai-1', { session: 'c', app: 'claude-code' });
  assert.equal(c.label({ session: 'a', app: 'claude-code' }), 'claude-code (conversation 1)');
  assert.equal(c.label({ session: 'c', app: 'claude-code' }), 'claude-code (conversation 2)');
  assert.equal(c.label({ session: 'b', app: 'codex' }), 'codex (conversation 1)');
  // 닫힌 세션의 번호는 다시 쓰지 않는다
  c.closed('a');
  assert.equal(c.label({ session: 'd', app: 'claude-code' }), 'claude-code (conversation 3)');
  c.take('d3', 'ai-1', { session: 'e', app: 'remote', ip: '192.168.0.7' });
  assert.deepEqual(c.view('d3'), { holder: 'ai', participant: 'ai-1', since: 't', app: 'remote', label: 'remote (conversation 1)', ip: '192.168.0.7' });
  assert.deepEqual(['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '10.0.0.1', '::ffff:10.0.0.1'].map(isLoopback), [true, true, true, true, false, false]);
  assert.deepEqual([appName('codex'), appName(undefined), appName('  '), appName('a\nb'), appName('x'.repeat(80)).length], ['codex', 'AI', 'AI', 'a b', 60]);
});

test('Cursors: 쥔 대화의 연결이 닫히면 빈 상태가 되고 알리며, 다시 읽으라고 표시하지 않는다. 열려 있지 않은 연결이 쥔 커서는 막지 않는다', () => {
  const changed: string[] = [];
  const c = new Cursors((doc) => changed.push(doc), () => 't', 0);
  c.take('d1', 'ai-1', claude);
  c.take('d2', 'ai-1', claude);
  c.take('d3', 'ai-1', codex);
  changed.length = 0;
  c.closed(claude.session);
  assert.deepEqual(changed, ['d1', 'd2'], '그 대화가 쥔 작업마다 알린다');
  // 빈 상태다(032 47절 2번). 예전에는 사람에게 돌아갔다
  assert.equal(c.view('d1').holder, null);
  assert.equal(c.view('d2').holder, null);
  assert.equal(c.view('d3').label, 'codex (conversation 1)', '다른 대화가 쥔 것은 그대로다');
  assert.equal(c.mustReread('d1', 'ai-1', claude), false);
  // 코어가 닫힌 것을 알리기 전이라도 서버의 세션 목록에 없는 연결이 쥔 커서는 다른 대화가 가져간다
  c.connectionOpen = (session) => session !== codex.session;
  assert.equal(c.heldByOther('d3', 'ai-1', claude), null);
  c.connectionOpen = () => true;
  assert.deepEqual(c.heldByOther('d3', 'ai-1', claude), { label: 'codex (conversation 1)' }, '연결이 열려 있으면 다른 대화를 막는다');
});

test('Cursors: 쉬는 시간은 쥔 대화마다 잰다. 같은 참여자의 다른 대화가 요청을 보내도 다시 재지 않는다', async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const c = new Cursors(() => {}, undefined, 150);
  c.take('d1', 'ai-1', claude);
  // 다른 대화만 요청을 보내는 동안 쥔 대화는 쉬고 있으므로 돌아간다
  const until = Date.now() + 1500;
  while (c.view('d1').holder === 'ai' && Date.now() < until) {
    await sleep(20);
    c.touch('d1', 'ai-1', codex);
    c.touch('d1', 'ai-1');
  }
  assert.equal(c.view('d1').holder, null, '다른 대화의 요청이 쥔 대화의 쉬는 시간을 늘리지 않는다(빈 상태가 된다, 032 47절 2번)');
  // 쥔 대화의 요청은 쉬는 시간을 다시 잰다
  c.take('d2', 'ai-1', codex);
  for (let i = 0; i < 10; i++) {
    await sleep(20);
    c.touch('d2', 'ai-1', codex);
  }
  assert.equal(c.view('d2').label, 'codex (conversation 1)');
  for (let i = 0; i < 100 && c.view('d2').holder === 'ai'; i++) await sleep(10);
  assert.equal(c.view('d2').holder, null);
});

test('Cursors: 사람이 가져가면 그 작업에 요청을 보낸 모든 AI 대화가 다시 읽어야 쓴다. 다른 작업에만 보낸 대화와 닫힌 대화는 표시하지 않는다', () => {
  const c = new Cursors(() => {}, () => 't', 0);
  const third: RequestConnection = { session: 's-third', app: 'claude-code' };
  c.touch('d1', 'ai-1', codex);
  c.touch('d1', 'ai-1');
  c.touch('d2', 'ai-1', third);
  c.take('d1', 'ai-1', claude);
  // 가져온 사람이 쥔다(032 47절 6-1번). 그래서 가져온 사람을 준다
  const person = { participant: 'human-1', name: 'Person' };
  assert.equal(c.takeBack('d1', person), true);
  assert.deepEqual([claude, codex, undefined, third].map((conn) => c.mustReread('d1', 'ai-1', conn)), [true, true, true, false]);
  // 다시 읽은 대화만 풀린다
  c.reread('d1', 'ai-1', codex);
  assert.deepEqual([claude, codex, undefined].map((conn) => c.mustReread('d1', 'ai-1', conn)), [true, false, true]);
  // 닫힌 대화의 표시는 지운다(다시 요청을 보내지 못한다)
  c.closed(claude.session);
  assert.equal(c.mustReread('d1', 'ai-1', claude), false);
  // 이미 사람에게 있으면 아무것도 바꾸지 않는다
  assert.equal(c.takeBack('d1', person), false);
});

test('여러 AI 대화: 다른 대화가 쥔 동안 AI 의 개념 쓰기는 cursor_with_other_ai 로 거절되고 아무것도 저장하지 않는다. 사람의 거절 글에 쥔 대화의 이름이 든다', async () => {
  const { w, notices, node, memo, cursor } = await setup();
  const a = { ...w.ai, connection: claude };
  const b = { ...w.ai, connection: codex };
  ok(await w.apply(a, await w.latest(), node('철수')));
  assert.deepEqual(cursor(), { holder: 'ai', participant: w.ai.participant, since: cursor().since, app: 'claude-code', label: 'claude-code (conversation 1)' });
  assert.deepEqual(notices, ['ai']);

  const before = await w.latest();
  const refused = fail(await w.apply(b, before, node('코덱스의 노드')), 'INVALID_STATE', 'cursor_with_other_ai');
  assert.match(refused.summary, /^Tell your user now, in the chat, that another AI conversation, claude-code \(conversation 1\), is editing this work/);
  // [Take back] 은 [Force take back] 으로 이름이 바뀌었다(032 47절 6-1번)
  assert.match(refused.summary, /and that they can press \[Force take back\] on the screen if you should go on now\. This request changed nothing\. Wait until it finishes, or until the person has taken the cursor back, then send again\. Memos can be used even now$/);
  assert.equal((refused as unknown as { cursor: { label: string } }).cursor.label, 'claude-code (conversation 1)');
  assert.ok((refused as unknown as { editing?: unknown }).editing, '거절에 편집 인스턴스를 싣는다');
  assert.equal(await w.latest(), before, '거절된 요청은 아무것도 저장하지 않는다');
  assert.equal(cursor().label, 'claude-code (conversation 1)', '거절된 대화는 커서를 쥐지 않는다');
  // 세션이 없는 요청(호스트 API 의 AI 키)도 다른 대화로 막힌다
  fail(await w.apply(w.ai, before, node('세션 없는 노드')), 'INVALID_STATE', 'cursor_with_other_ai');
  // 되돌리기와 옮기기도 같다
  fail(await w.engine.restore(b, { requestId: 'm-restore', base: before, to: w.first }), 'INVALID_STATE', 'cursor_with_other_ai');
  // 메모는 커서와 상관없이 쓴다
  ok(await w.apply(b, await w.latest(), memo('코덱스의 메모')));
  // 사람의 거절 글에 쥔 대화의 이름이 든다
  const human = fail(await w.apply(w.human, await w.latest(), node('사람의 노드')), 'INVALID_STATE', 'cursor_with_ai');
  assert.match(human.summary, /^The AI is working\. claude-code \(conversation 1\) is editing\. The cursor comes back when it finishes\./);

  // 쥔 대화의 done 만 돌려준다
  assert.equal(w.engine.cursors.release(w.documentId, w.ai.participant, codex), false);
  assert.equal(w.engine.cursors.release(w.documentId, w.ai.participant, claude), true);
  ok(await w.apply(b, await w.latest(), node('코덱스의 노드')));
  assert.equal(cursor().label, 'codex (conversation 1)');
  fail(await w.apply(a, await w.latest(), node('클로드의 노드')), 'INVALID_STATE', 'cursor_with_other_ai');
  // 쥔 대화의 연결이 닫혔으면(서버의 세션 목록에 없으면) 다른 대화가 쥔다
  w.engine.cursors.connectionOpen = (session) => session !== codex.session;
  ok(await w.apply(a, await w.latest(), node('클로드의 노드')));
  assert.equal(cursor().label, 'claude-code (conversation 1)');
  // 사람의 거절이 접수한 요청이 한 번(둘째 ai), 돌려주면 빈 상태(empty)다(032 47절). 예전에는 ['ai', 'human', 'ai', 'ai'] 였다
  assert.deepEqual(notices, ['ai', 'ai', 'empty', 'ai', 'ai']);
  await w.storage.close();
});

test('여러 AI 대화: 사람이 가져오면 그 작업에 요청을 보낸 대화가 모두 cursor_taken 으로 막히고, 다시 읽은 대화만 쓴다', async () => {
  const { w, node, cursor } = await setup();
  const a = { ...w.ai, connection: claude };
  const b = { ...w.ai, connection: codex };
  // b 는 읽기만 했다. 읽기도 이 작업에 보낸 요청이다
  await w.reads.readConcept(b);
  ok(await w.apply(a, await w.latest(), node('철수')));
  assert.equal((await w.engine.takeCursorBack(w.human)).ok, true);
  assert.equal(cursor().holder, 'human');
  const before = await w.latest();
  fail(await w.apply(a, before, node('잇던 일')), 'INVALID_STATE', 'cursor_taken');
  fail(await w.apply(b, before, node('다른 대화의 일')), 'INVALID_STATE', 'cursor_taken');
  assert.equal(await w.latest(), before);
  assert.equal(cursor().holder, 'human');
  // b 가 다시 읽으면 b 만 풀린다. 가져온 사람이 쥐고 있으므로(032 47절 6-1번) 사람이 [Done] 으로 돌려준 뒤에 쓴다
  await w.reads.readChanges(b);
  w.engine.cursors.giveBack(w.documentId, w.human.participant);
  ok(await w.apply(b, await w.latest(), node('다시 읽은 대화')));
  assert.equal(cursor().label, 'codex (conversation 1)');
  fail(await w.apply(a, await w.latest(), node('잇던 일')), 'INVALID_STATE', 'cursor_taken');
  await w.reads.readConcept(a);
  fail(await w.apply(a, await w.latest(), node('잇던 일')), 'INVALID_STATE', 'cursor_with_other_ai');
  await w.storage.close();
});
