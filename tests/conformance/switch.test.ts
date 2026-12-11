// 인스턴스, 편집 인스턴스, 옮기기(032 3절, 13.2절 "외부 인스턴스로 옮기고 돌아옴", 13.3절 "옮기기와 화면", "구간", "인스턴스").
// B 단계는 외부 연결 없이 개념 인스턴스(스토리 둘, 또는 스토리와 시험용 쪽지 패키지)로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { OperationFail, OperationOk, OperationStep, RecordId, RevisionId, SwitchOk } from '@aic/protocol';
import { AI_ID, Engine, Generations, HUMAN_ID, makePlugin, openStorage, Reads, Switches } from '../../packages/core/src/index.ts';
import { fixture, fixtureBuild } from '../fixtures/fixture-plugin.ts';
import { fail, ok, runner, sample, story, world } from './helpers.ts';

let counter = 0;
const rid = () => `sw-${(counter += 1)}`;

function done(r: SwitchOk | OperationFail): SwitchOk {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as SwitchOk;
}

/** 세계 하나에 옮기기와 생성을 더한다. */
async function setup(plugins = [story], dsn = 'sqlite::memory:') {
  const w = await world(dsn, plugins);
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  type Who = typeof w.ai | typeof w.human;
  const editing = () => w.tx((t) => w.engine.editing(t));
  const add = async (pkg = 'aic.story', title?: string) =>
    ok(await w.engine.addInstance(w.ai, { requestId: rid(), base: await w.latest(), package: pkg, ...(title ? { title } : {}) })) as OperationOk & { instance: RecordId };
  const propose = async (who: Who, to: RecordId, base?: RevisionId, reason?: string) => sw.propose(who, { requestId: rid(), base: base ?? (await w.latest()), to, ...(reason ? { reason } : {}) });
  const answer = async (proposal: string, accept: boolean, base?: RevisionId, reason?: string) =>
    sw.answer(w.ai, { requestId: rid(), base: base ?? (await w.latest()), proposal, accept, ...(reason ? { reason } : {}) });
  const act = async (proposal: string, action: 'agree' | 'decline' | 'stop_waiting' | 'cancel', base?: RevisionId) =>
    sw.act(w.human, { requestId: rid(), base: base ?? (await w.latest()), proposal, action });
  /** AI 가 제안하고 사람이 화면에서 동의해 옮긴다. */
  const move = async (to: RecordId) => {
    const p = done(await propose(w.ai, to));
    const c = done(await act(p.proposal.id, 'agree'));
    assert.equal(c.switched, true, JSON.stringify(c));
    return c;
  };
  /**
   * 옛 코어가 남긴, AI 의 확인을 기다리는 제안을 흉내 낸다. 지금 코어는 사람의 옮기기도, AI 의 제안에 대한 사람의 동의도 바로 옮기므로
   * (rawdev 2026-11-22) waiting_ai 는 AI 가 반대했을 때와 옛 코어가 남긴 열린 제안에만 있다. answer_switch 의 받아들임과 그만 기다리기는
   * 옛 제안을 위해 남아 있다. AI 가 제안하고 사람이 고친 뒤, 옛 코어의 동의처럼 저장소의 제안을 waiting_ai 로 바꾼다.
   */
  const legacyWaitingAi = async (to: RecordId, step: OperationStep = { op: 'core.memo.add', input: { text: '사람의 메모' } }) => {
    const p = done(await propose(w.ai, to));
    const h = ok(await w.apply(w.human, p.revision, [step]));
    const base = await w.latest();
    await w.tx(async (t) => {
      const row = (await t.switchProposal(p.proposal.id))!;
      const at = new Date().toISOString();
      await t.updateSwitchProposal({ ...row, status: 'waiting_ai', humanAnswer: { participant: HUMAN_ID, base, at } }, { action: 'agree', participant: HUMAN_ID, at, unseen: [h.revision] });
    });
    assert.equal(await status(p.proposal.id), 'waiting_ai');
    return { p, h, base };
  };
  const status = async (id: string) => (await w.tx((t) => t.switchProposal(id)))?.status;
  return { ...w, sw, gens, editing, add, propose, answer, act, move, legacyWaitingAi, status };
}

test('p1 고정 없이 인스턴스마다 그 패키지의 플러그인으로 계획, 검증, 참조 뽑기, 색인 다시 만들기를 한다', async () => {
  const w = await setup([story, fixture]);
  await sample(w);
  const added = await w.add('aic.fixture', '쪽지함');
  assert.equal(added.instance, 'p2');
  assert.equal(await w.editing(), 'p1', '더한다고 옮겨지지 않는다');
  // 시험용 패키지의 처음 record 도 그 인스턴스의 것으로 공통에 바로 든다
  const first = added.created.find((id) => id !== 'p2')!;
  assert.equal(first, 'k1');
  assert.equal((await w.tx(async (t) => (await w.engine.history.commonState(t)).get(first)))?.owner, 'p2');

  // 편집 인스턴스가 아닌 화면도 instance 로 옮기지 않고 바로 고친다(rawdev 2026-12-11). 응답이 고친 화면을 적고 편집 인스턴스는 그대로다
  const direct = ok(await w.apply(w.ai, await w.latest(), [{ op: 'note.add', input: { text: '옮기지 않고 더함' } }], { instance: 'p2' }));
  assert.equal(await w.editing(), 'p1');
  assert.deepEqual(direct.editing, { id: 'p1', title: 'Story List', kind: 'concept' });
  assert.deepEqual(direct.edited, [{ id: 'p2', title: '쪽지함', package: 'aic.fixture' }]);
  assert.match(direct.editedNote!, /p2 쪽지함 \(aic\.fixture\).*did not move.*show_on_screen/);
  assert.deepEqual(w.engine.aiEditedScreens(w.documentId), { p2: direct.revision });
  // 그 화면의 조작은 describe_document operations 에 instance 를 주어 읽는다
  const forms = await w.reads.describeForms(w.ai, { operations: ['note.add', 'node.add'], instance: 'p2' });
  assert.deepEqual((forms.operations as Array<{ op: string }>).map((o) => o.op), ['note.add']);
  assert.deepEqual(forms.unknownOperations, ['node.add']);
  assert.match(forms.unknownOperationsNote as string, /of screen p2 or of the core/);
  assert.deepEqual(((await w.reads.describeForms(w.ai, { operations: ['node.add'] })).operations as Array<{ op: string }>).map((o) => o.op), ['node.add']);
  await assert.rejects(w.reads.describeForms(w.ai, { operations: ['note.add'], instance: 'p9' }), /p9 is not an active screen of this work/);

  await w.move('p2');
  // 조작은 편집 인스턴스(p2)의 플러그인이 계산하고, 메모의 빈 표시 글자는 그 대상의 인스턴스 플러그인이 이름을 준다
  const r = ok(
    await w.apply(w.ai, await w.latest(), [
      { op: 'note.add', as: '$k', input: { text: '둘째 쪽지' } },
      { op: 'core.memo.add', as: '$m', input: { text: `[](${first}) 를 보라` } },
    ]),
  );
  const changes = await w.tx((t) => t.changesOf(r.revision));
  assert.deepEqual(changes.map((c) => [c.record, c.type, c.owner]).sort(), [
    [r.ids.$k, 'note', 'p2'],
    [r.ids.$m, 'memo', null],
  ].sort());
  assert.deepEqual((await w.concept(w.ai)).memos.map((m) => m.display), ['처음 쪽지 를 보라']);
  // 스토리 조작은 쪽지 플러그인으로 가므로 모르는 조작이다
  fail(await w.apply(w.ai, r.revision, [{ op: 'node.add', input: { name: '철수' } }]), 'INVALID_INPUT');
  // 검증도 그 인스턴스의 플러그인이 한다
  fail(await w.apply(w.ai, r.revision, [{ op: 'note.update', input: { note: r.ids.$k, text: '' } }]), 'INVALID_STATE');

  const p2 = await w.reads.readConcept(w.ai);
  assert.equal(p2.instance, 'p2');
  assert.match(p2.text, /^Editing now: p2 쪽지함\n/);
  assert.match(p2.text, /둘째 쪽지/);
  const p1 = await w.reads.readConcept(w.ai, null, 'p1');
  assert.equal(p1.instance, 'p1');
  assert.match(JSON.stringify(p1.body), /철수/);
  // 스토리의 그림에는 쪽지가 없다. 아직 공통에 들지 않은 내 변경의 목록은 인스턴스와 상관없이 모두 나온다
  assert.doesNotMatch(JSON.stringify(p1.body), /둘째 쪽지/);

  await w.tx(async (t) => {
    const refs = await t.refsOfRevision(r.revision);
    assert.ok(refs.some((x) => x.kind === 'owner' && x.from === r.ids.$k && x.to === 'p2' && x.extractorVersion === fixture.extractorVersion));
    assert.ok(refs.some((x) => x.kind === 'memo_mark' && x.to === first));
    assert.deepEqual(await w.engine.refs.rebuild(t, runner, await w.engine.pluginsByInstance(t)), { ok: true, differences: [] });
    // 스토리 하나로 다시 만들면 p2 의 색인에 맞는 추출기가 없다
    assert.equal((await w.engine.refs.rebuild(t, runner, story)).ok, false);
  });
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('같은 패키지의 두 인스턴스는 서로의 record 를 보지 않는다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째 이야기');
  await w.move('p2');
  const c = await w.reads.readConcept(w.ai);
  assert.equal(c.instance, 'p2');
  assert.deepEqual((c.body as { nodes: unknown[] }).nodes, []);
  const r = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', as: '$민수', input: { name: '민수' } }]));
  assert.equal((await w.tx((t) => t.changesOf(r.revision)))[0].owner, 'p2');
  // p2 의 줄은 p1 의 node 를 보지 못한다
  fail(await w.apply(w.ai, r.revision, [{ op: 'row.add', input: { list: 'scene', lines: [`[철수](${s.$철수})가 온다`] } }]), 'TARGET_NOT_FOUND');
  const p1 = (await w.reads.readConcept(w.ai, null, 'p1')).body as { nodes: Array<{ name: string }> };
  assert.ok(p1.nodes.some((n) => n.name === '철수'));
  assert.ok(!p1.nodes.some((n) => n.name === '민수'));
});

test('add_instance 는 요청자의 기준까지 합친 뒤 공통에 바로 넣고 옮기지 않는다. 같은 요청은 같은 응답이고, 정의에 없는 외부 연결은 받지 않는다', async () => {
  const w = await setup([story, fixture]);
  const s = await sample(w);
  const h = ok(await w.apply(w.human, s.rev, [{ op: 'node.add', input: { name: '사람' } }]));
  const req = { requestId: 'add-1', base: h.revision, package: 'aic.fixture' };
  const added = ok(await w.engine.addInstance(w.ai, req)) as OperationOk & { instance: string };
  assert.deepEqual(added.merged?.revisions, [h.revision], '기준까지 사람의 변경을 합친다');
  const rev = await w.tx((t) => t.revision(added.revision));
  assert.equal(rev?.kind, 'instance');
  assert.equal(rev?.branch, '');
  assert.equal(added.editing?.id, 'p1');
  assert.deepEqual(await w.engine.addInstance(w.ai, req), added);
  const described = await w.reads.describeDocument(w.ai);
  assert.deepEqual(
    described.instances.map((i) => [i.id, i.kind, i.package, i.title]),
    [
      ['p1', 'concept', 'aic.story', 'Story List'],
      ['p2', 'concept', 'aic.fixture', '쪽지'],
    ],
  );
  assert.match(described.editingText, /^Editing now: p1 Story List/);
  assert.match((await w.reads.readChanges(w.human, h.revision)).text, /Instance added: p2 쪽지 \(aic\.fixture 0\.1\.0\)/);

  const base = await w.latest();
  // C 단계부터 외부 연결은 연결 정의 파일에 있는 이름으로 더한다. 이 코어에는 연결이 없다(032 3.2절).
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, connection: 'md-folder' }), 'TARGET_NOT_FOUND', 'connection_undefined');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, package: 'aic.link' }), 'INVALID_INPUT');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base, package: 'aic.none' }), 'TARGET_NOT_FOUND');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base }), 'INVALID_INPUT');
  assert.equal(await w.latest(), base, '거절은 아무것도 남기지 않는다');
});

test('AI 가 제안하고 사람이 [옮기기] 를 누르면 옮긴다. switch revision 은 바뀐 record 가 없고, 화면 API 와 AI 읽기가 같은 편집 인스턴스를 보인다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const p = done(await w.propose(w.ai, 'p2', undefined, '둘째 이야기를 쓰자'));
  assert.equal(p.switched, false);
  assert.equal(p.proposal.status, 'waiting_human');
  assert.equal(p.switch_proposal?.id, p.proposal.id);
  assert.equal(await w.editing(), 'p1', '대화나 AI 의 호출만으로는 옮기지 않는다');
  // AI 가 제안한 뒤 더 쓴 것은 AI 의 동의를 무르지 않는다. 응답마다 열린 제안이 붙는다
  const more = ok(await w.apply(w.ai, p.revision, [{ op: 'core.memo.add', input: { text: '제안 뒤의 메모' } }]));
  assert.equal(more.switch_proposal?.id, p.proposal.id);
  assert.match((await w.reads.readConcept(w.human)).text, /Open switch proposal sw1: the AI from p1 to p2 둘째, reason: 둘째 이야기를 쓰자/);

  const c = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(c.switched, true);
  assert.deepEqual(c.switch, { revision: c.revision, proposal: p.proposal.id, from: 'p1', to: 'p2', mode: 'agreed', proposedBy: AI_ID, pendingHuman: [] });
  assert.deepEqual(c.editing, { id: 'p2', title: '둘째', kind: 'concept' });
  assert.equal(c.switch_proposal, undefined);
  assert.equal(c.proposal.status, 'committed');
  assert.equal(c.proposal.commitRevision, c.revision);
  const rev = await w.tx((t) => t.revision(c.revision));
  assert.equal(rev?.kind, 'switch');
  assert.equal(rev?.branch, '');
  assert.deepEqual(await w.tx((t) => t.changesOf(c.revision)), []);
  // AI 의 변경은 화면의 기준까지 모두 공통에 들었다
  assert.equal((await w.tx((t) => w.engine.history.pendingRevisions(t, AI_ID))).length, 0);

  const inst = await w.reads.readInstances(w.human);
  assert.equal(inst.editing.id, 'p2');
  assert.equal(inst.proposal, null);
  assert.equal(inst.lastSwitch?.revision, c.revision);
  assert.equal((await w.reads.readConcept(w.ai)).editing.id, 'p2');
  assert.match((await w.reads.readConcept(w.ai)).text, /^Editing now: p2 둘째\n/);
  assert.equal((await w.reads.describeDocument(w.ai)).editing.id, 'p2');
  assert.equal((await w.reads.screenOf(w.human)).instance, 'p2');
  const changes = await w.reads.readChanges(w.ai, p.revision);
  assert.match(changes.text, /^Editing now: p2 둘째\n/);
  assert.match(changes.text, new RegExp(`Switch: from p1 to p2 \\(agreed by the person, ${c.revision}\\)`));
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('사람이 [옮기기] 를 누르면 AI 의 확인을 기다리지 않고 같은 요청에서 옮긴다(direct). 남은 사람의 변경은 글과 pendingHuman 에 남고 AI 의 다음 요청에서 공통에 든다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const before = await w.latest();
  const c = done(await w.propose(w.human, 'p2'));
  assert.equal(c.switched, true);
  assert.equal(c.proposal.status, 'committed');
  assert.equal(c.proposal.proposedByKind, 'human');
  assert.equal(c.proposal.commitRevision, c.revision);
  assert.deepEqual(c.switch, { revision: c.revision, proposal: c.proposal.id, from: 'p1', to: 'p2', mode: 'direct', proposedBy: HUMAN_ID, pendingHuman: [] });
  assert.deepEqual(c.editing, { id: 'p2', title: '둘째', kind: 'concept' });
  assert.equal(c.switch_proposal, undefined, '열린 제안이 남지 않는다');
  assert.equal(await w.editing(), 'p2');
  const rev = await w.tx((t) => t.revision(c.revision));
  assert.equal(rev?.kind, 'switch');
  assert.deepEqual(await w.tx((t) => t.changesOf(c.revision)), []);
  assert.equal((await w.reads.readInstances(w.human)).lastSwitch?.mode, 'direct');
  // 남은 사람의 변경이 없으면 보통의 옮김이라 남은 변경을 적지 않는다
  const line = new RegExp(`Switch: from p1 to p2 \\(switched by the person, ${c.revision}\\)(?!\\. Changes by the person)`);
  assert.match(c.summary, line);
  assert.match((await w.reads.readChanges(w.ai, before)).text, line);
  // 제안과 commit 이 한 요청이라 제안의 과정 표에는 한 줄만 생기고, 그 줄이 committed 다
  const events = await w.tx((t) => t.switchProposalEvents(c.proposal.id));
  assert.deepEqual(events.map((e) => [e.seq, e.action, e.participant, e.status, e.commitRevision]), [[1, 'propose', HUMAN_ID, 'committed', c.revision]]);
  // AI 는 다음 요청에서 옮김을 안다. 옛 기준의 요청은 거절된다
  fail(await w.apply(w.ai, before, [{ op: 'core.memo.add', input: { text: '늦은 요청' } }]), 'INVALID_STATE', 'switched_since_base');

  // AI 가 아직 보지 않은 사람의 변경이 있어도 옮긴다. 지우지 않고 남기고 글에 적는다
  const h = ok(await w.apply(w.human, c.revision, [{ op: 'node.add', input: { name: '사람이 더함' } }]));
  const back = done(await w.propose(w.human, 'p1'));
  assert.equal(back.switched, true);
  assert.equal(back.switch?.mode, 'direct');
  assert.deepEqual(back.switch?.pendingHuman, [h.revision]);
  assert.deepEqual((await w.tx((t) => w.engine.history.pendingRevisions(t, HUMAN_ID))).map((r) => r.id), [h.revision]);
  const left = new RegExp(`Switch: from p2 to p1 \\(switched by the person, ${back.revision}\\)\\. Changes by the person the AI has not seen yet: ${h.revision}`);
  assert.match(back.summary, left);
  assert.match((await w.reads.readChanges(w.ai, c.revision)).text, left);
  const next = ok(await w.apply(w.ai, back.revision, [{ op: 'core.memo.add', input: { text: '이어서' } }]));
  assert.deepEqual(next.merged?.revisions, [h.revision]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('AI 가 자기 제안에 반대하면 이유가 남고 제안은 열린 채이며, 사람이 동의해도 AI 의 답을 기다린다. AI 가 받아들이면 옮긴다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const p = done(await w.propose(w.ai, 'p2'));
  const no = done(await w.answer(p.proposal.id, false, undefined, '장면 3 을 마치는 중이다'));
  assert.equal(no.switched, false);
  assert.equal(no.proposal.status, 'waiting_ai');
  assert.deepEqual(no.proposal.aiAnswer, { accept: false, reason: '장면 3 을 마치는 중이다', base: no.proposal.aiAnswer!.base });
  assert.match((await w.reads.readConcept(w.human)).text, /AI's objection: 장면 3 을 마치는 중이다/);
  assert.match((await w.reads.readChanges(w.ai)).text, /Open switch proposal sw\d+: the AI from p1 to p2 둘째\. waiting for the AI's confirmation\. Finish what you are doing and answer with answer_switch, AI's objection: 장면 3 을 마치는 중이다/);
  // 반대한 제안은 사람이 [옮기기] 를 눌러도 AI 의 답을 기다린다
  const agreed = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(agreed.switched, false);
  assert.equal(agreed.proposal.status, 'waiting_ai');
  assert.equal(await w.editing(), 'p1');
  const yes = done(await w.answer(p.proposal.id, true));
  assert.equal(yes.switched, true);
  assert.equal(yes.switch?.proposedBy, AI_ID);
  assert.equal(yes.switch?.mode, 'agreed');
  assert.equal(yes.editing.id, 'p2');
  const line = new RegExp(`Switch: from p1 to p2 \\(agreed by the person, ${yes.switch!.revision}\\)`);
  assert.match((await w.reads.readChanges(w.human, p.revision)).text, line);
  assert.match(yes.summary, line);
});

test('옛 코어가 남긴 AI 의 확인을 기다리는 제안: AI 가 일을 더 하고 받아들이면, 사람이 그 AI 변경을 확인하고 다시 눌러야 옮긴다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const { p, base } = await w.legacyWaitingAi('p2');
  const work = ok(await w.apply(w.ai, base, [{ op: 'node.add', input: { name: '마무리' } }]));
  const yes = done(await w.answer(p.proposal.id, true, work.revision));
  assert.equal(yes.switched, false);
  assert.equal(yes.proposal.status, 'waiting_human');
  assert.match(yes.summary, new RegExp(`AI changes the person has not seen yet \\(${work.revision}\\)`));
  assert.equal(await w.editing(), 'p1');
  const c = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(c.switched, true);
  assert.equal(c.switch?.mode, 'agreed');
});

test('그만 기다리기는 AI 확인 없이 옮기고, AI 가 보지 않은 사람의 변경을 지우지 않고 남긴다. AI 의 다음 요청에서 공통에 든다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  // 옛 코어가 남긴 제안: AI 의 제안 뒤 사람이 더하고 동의해 AI 의 확인을 기다린다
  const { p, h } = await w.legacyWaitingAi('p2', { op: 'node.add', input: { name: '사람이 더함' } });
  const stop = done(await w.act(p.proposal.id, 'stop_waiting'));
  assert.equal(stop.switched, true);
  assert.equal(stop.switch?.mode, 'without_ai');
  assert.deepEqual(stop.switch?.pendingHuman, [h.revision]);
  assert.deepEqual((await w.tx((t) => w.engine.history.pendingRevisions(t, HUMAN_ID))).map((r) => r.id), [h.revision]);
  assert.equal((await w.reads.readInstances(w.human)).lastSwitch?.mode, 'without_ai');
  const changes = await w.reads.readChanges(w.ai, p.revision);
  assert.match(changes.text, new RegExp(`Switch: from p1 to p2 \\(switched without AI confirmation, ${stop.revision}\\)\\. Changes by the person the AI has not seen yet: ${h.revision}`));
  // 옮긴 뒤 도착한 AI 의 옛 기준 요청은 거절되고, 새 기준의 요청에서 남은 사람 변경이 공통에 든다
  fail(await w.apply(w.ai, p.revision, [{ op: 'core.memo.add', input: { text: '늦은 요청' } }]), 'INVALID_STATE', 'switched_since_base');
  const next = ok(await w.apply(w.ai, stop.revision, [{ op: 'core.memo.add', input: { text: '이어서' } }]));
  assert.deepEqual(next.merged?.revisions, [h.revision]);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('목적지 바꾸기와 닫힌 제안: 사람의 옮기기는 열린 제안을 replaced 로 닫고, 닫힌 제안에 대한 답은 proposal_closed 다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  await w.add('aic.story', '셋째');
  // AI 의 제안이 열려 있는데 사람이 다른 목적지로 옮긴다
  const a = done(await w.propose(w.ai, 'p2'));
  const b = done(await w.propose(w.human, 'p3'));
  assert.equal(b.switched, true);
  assert.equal(b.proposal.to, 'p3');
  assert.match(b.summary, new RegExp(`Replaced the earlier proposal ${a.proposal.id}\\.`));
  assert.equal(await w.status(a.proposal.id), 'replaced');
  assert.equal(await w.editing(), 'p3');
  const closed = fail(await w.answer(a.proposal.id, true), 'INVALID_STATE', 'proposal_closed');
  assert.equal(closed.switch_proposal, undefined, '열린 제안이 없다');
  assert.equal((closed.details as { proposal: { status: string } }).proposal.status, 'replaced');
  fail(await w.act(b.proposal.id, 'agree'), 'INVALID_STATE', 'proposal_closed');
  fail(await w.act('sw99', 'agree'), 'TARGET_NOT_FOUND');
  // AI 가 목적지를 바꾸면 앞 제안의 답을 새 제안에 옮겨 쓰지 않는다
  const c1 = done(await w.propose(w.ai, 'p1'));
  const c2 = done(await w.propose(w.ai, 'p2'));
  const closed2 = fail(await w.answer(c1.proposal.id, true), 'INVALID_STATE', 'proposal_closed');
  assert.equal(closed2.switch_proposal?.id, c2.proposal.id, '닫힌 제안의 답을 새 제안에 옮겨 쓰지 않는다');
  assert.equal(await w.status(c2.proposal.id), 'waiting_human');
  // 그대로 두기로 닫은 제안도 닫혔다
  assert.equal(done(await w.act(c2.proposal.id, 'decline')).proposal.status, 'declined');
  fail(await w.answer(c2.proposal.id, true), 'INVALID_STATE', 'proposal_closed');
  assert.equal(await w.editing(), 'p3');
});

test('열린 제안은 하나다: 사람의 옮기기가 부딪힘으로 보류되어 있으면 AI 의 제안은 switch_pending 이고, AI 의 다시 제안은 자기 앞 제안을 바꾼다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  await w.add('aic.story', '셋째');
  // 사람의 옮기기가 열린 채 남는 것은 부딪힘으로 보류될 때뿐이다
  const base0 = await w.latest();
  ok(await w.apply(w.ai, base0, [{ op: 'node.update', input: { node: s.$철수, name: 'AI 의 철수' } }]));
  ok(await w.apply(w.human, base0, [{ op: 'node.update', input: { node: s.$철수, name: '사람의 철수' } }]));
  const h = done(await w.propose(w.human, 'p2'));
  assert.equal(h.switched, false);
  assert.equal(h.proposal.status, 'needs_resolution');
  const f = fail(await w.propose(w.ai, 'p3'), 'INVALID_STATE', 'switch_pending');
  assert.match(f.summary, new RegExp(`The person's switch ${h.proposal.id} \\(to p2\\) is on hold because of a conflict`));
  assert.equal(f.switch_proposal?.id, h.proposal.id);
  assert.equal(f.editing?.id, 'p1');
  assert.equal(done(await w.act(h.proposal.id, 'cancel')).proposal.status, 'cancelled');
  const a1 = done(await w.propose(w.ai, 'p2'));
  const a2 = done(await w.propose(w.ai, 'p3'));
  assert.equal(await w.status(a1.proposal.id), 'replaced');
  assert.equal(a2.proposal.status, 'waiting_human');
  // 사람의 옮기기는 AI 의 열린 제안도 바꾼다
  done(await w.propose(w.human, 'p2'));
  assert.equal(await w.status(a2.proposal.id), 'replaced');
});

test('AI 의 제안에 사람이 동의하면, AI 의 기준 뒤에 사람이 쓴 확정 안 된 메모와 의도가 있어도 AI 의 확인을 기다리지 않고 옮긴다. 그 변경은 사람의 몫으로 남고 AI 의 다음 요청에서 공통에 든다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const p = done(await w.propose(w.ai, 'p2'));
  const memo = ok(await w.apply(w.human, p.revision, [{ op: 'core.memo.add', input: { text: '사람의 메모' } }]));
  const r = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(r.switched, true);
  assert.equal(r.proposal.status, 'committed');
  assert.equal(r.switch?.mode, 'agreed');
  assert.deepEqual(r.switch?.pendingHuman, [memo.revision]);
  assert.equal(await w.editing(), 'p2');
  assert.deepEqual((await w.tx((t) => w.engine.history.pendingRevisions(t, HUMAN_ID))).map((x) => x.id), [memo.revision], '지우지 않고 사람의 몫으로 남긴다');
  const line = new RegExp(`Switch: from p1 to p2 \\(agreed by the person, ${r.revision}\\)\\. Changes by the person the AI has not seen yet: ${memo.revision}`);
  assert.match(r.summary, line);
  assert.match((await w.reads.readChanges(w.ai, p.revision)).text, line);
  // 과정 표에는 AI 의 확인을 기다린 줄이 없다
  assert.deepEqual((await w.tx((t) => t.switchProposalEvents(p.proposal.id))).map((e) => [e.action, e.status]), [
    ['propose', 'waiting_human'],
    ['agree', 'committed'],
  ]);
  // AI 의 다음 요청에서 공통에 든다
  const next = ok(await w.apply(w.ai, r.revision, [{ op: 'core.memo.add', input: { text: '이어서' } }]));
  assert.deepEqual(next.merged?.revisions, [memo.revision]);
  // 의도도 같다
  const q = done(await w.propose(w.ai, 'p1'));
  const intent = ok(await w.apply(w.human, q.revision, [{ op: 'core.intent.set', input: { text: '사람의 의도' } }]));
  const r2 = done(await w.act(q.proposal.id, 'agree'));
  assert.equal(r2.switched, true);
  assert.deepEqual(r2.switch?.pendingHuman, [intent.revision]);
  assert.equal(await w.editing(), 'p1');
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('stale_view: 화면이 아직 받지 못한 AI 변경이 있으면 [옮기기] 와 [그만 기다리기] 는 아무것도 저장하지 않고(사람의 옮기기는 제안도 만들지 않는다), 다시 그린 기준으로 누르면 옮긴다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const p = done(await w.propose(w.ai, 'p2'));
  const seen = await w.latest();
  const more = ok(await w.apply(w.ai, p.revision, [{ op: 'node.add', input: { name: '늦게 알린 AI 변경' } }]));
  const before = await w.latest();
  const stale = fail(await w.act(p.proposal.id, 'agree', seen), 'INVALID_STATE', 'stale_view');
  assert.match(stale.summary, /There are new AI changes/);
  assert.deepEqual((stale.details as { revisions: string[] }).revisions, [more.revision]);
  assert.equal(stale.switch_proposal?.id, p.proposal.id);
  assert.equal(await w.latest(), before, '합치기도 남기지 않는다');
  const row = await w.tx((t) => t.switchProposal(p.proposal.id));
  assert.equal(row?.status, 'waiting_human');
  assert.equal(row?.humanAnswer, null);
  assert.equal(await w.editing(), 'p1');
  assert.equal(done(await w.act(p.proposal.id, 'agree', more.revision)).switched, true);

  // 사람이 화면에서 바로 옮기려는데 화면이 아직 받지 못한 AI 변경이 있다
  const seen1 = await w.latest();
  const late = ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', input: { text: '늦게 알린 AI 메모' } }]));
  const before1 = await w.latest();
  const stale1 = fail(await w.propose(w.human, 'p1', seen1), 'INVALID_STATE', 'stale_view');
  assert.deepEqual((stale1.details as { revisions: string[] }).revisions, [late.revision]);
  assert.equal(stale1.switch_proposal, undefined);
  assert.equal(await w.latest(), before1, '합치기도 옮김도 남기지 않는다');
  assert.equal(await w.tx((t) => t.openSwitchProposal()), null, '제안도 만들지 않는다');
  assert.equal(await w.editing(), 'p2');
  const moved = done(await w.propose(w.human, 'p1'));
  assert.equal(moved.switch?.mode, 'direct');
  assert.equal(moved.proposal.id, 'sw2', '거절된 옮기기는 제안 id 도 쓰지 않았다');
  assert.equal(await w.editing(), 'p1');

  // 옛 코어가 남긴 제안을 그만 기다리는 중에 새 AI 변경이 온다
  const { p: q } = await w.legacyWaitingAi('p2');
  const seen2 = await w.latest();
  ok(await w.apply(w.ai, seen2, [{ op: 'core.memo.add', input: { text: 'AI 가 계속 씀' } }]));
  fail(await w.act(q.proposal.id, 'stop_waiting', seen2), 'INVALID_STATE', 'stale_view');
  assert.equal(await w.status(q.proposal.id), 'waiting_ai');
  assert.equal(await w.editing(), 'p1');
  const c = done(await w.act(q.proposal.id, 'stop_waiting'));
  assert.equal(c.switch?.mode, 'without_ai');
  assert.equal(await w.editing(), 'p2');
});

test('commit 에서 처음 생긴 부딪힘은 되돌리지 않고 보류로 저장한다. 같은 요청은 같은 응답이고, 그 id 로 푼 뒤 다시 누르면 보류한 방식으로 옮긴다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  const base0 = await w.latest();
  const h = ok(await w.apply(w.human, base0, [{ op: 'node.update', input: { node: s.$철수, name: '사람의 철수' } }]));
  // 사람의 변경을 보지 않은 AI 가 같은 node 를 다르게 고친다
  const a = ok(await w.apply(w.ai, base0, [{ op: 'node.update', input: { node: s.$철수, name: 'AI 의 철수' } }]));
  assert.equal((await w.tx((t) => t.openConflicts())).length, 0);
  // 사람이 그 AI 변경까지 그린 화면에서 [옮기기] 를 누른다. 합치기에서 처음 부딪힘이 생긴다
  const req = { requestId: 'hold-1', base: a.revision, to: 'p2' };
  const held = done(await w.sw.propose(w.human, req));
  assert.equal(held.switched, false);
  assert.equal(held.proposal.status, 'needs_resolution');
  assert.equal(held.conflicts.length, 1);
  const conflict = held.conflicts[0].id;
  assert.match(held.summary, new RegExp(`conflicts ${conflict}`));
  assert.deepEqual((await w.tx((t) => t.openConflicts())).map((c) => c.id), [conflict], '합치기와 부딪힘을 버리지 않는다');
  assert.equal((await w.tx((t) => t.switchProposal(held.proposal.id)))?.heldMode, 'direct');
  assert.equal(await w.editing(), 'p1');
  // 보류 응답을 잃고 같은 요청을 다시 보내면 같은 응답이다
  assert.deepEqual(await w.sw.propose(w.human, req), held);
  assert.deepEqual((await w.tx((t) => t.openConflicts())).map((c) => c.id), [conflict]);
  // AI 가 그 부딪힘 id 로 자기 변경을 철회해 푼 뒤, 화면이 다시 읽고 [옮기기] 를 누른다. 보류한 방식(direct) 그대로 옮긴다
  const fixed = ok(await w.apply(w.ai, await w.latest(), [], { resolves: [conflict], take: 'theirs' }));
  assert.deepEqual(fixed.withdrawn, [a.revision]);
  const c = done(await w.act(held.proposal.id, 'agree'));
  assert.equal(c.switched, true);
  assert.equal(c.switch?.mode, 'direct');
  assert.deepEqual((await w.tx((t) => t.switchProposalEvents(held.proposal.id))).map((e) => [e.seq, e.action, e.status]), [
    [1, 'propose', 'needs_resolution'],
    [2, 'agree', 'committed'],
  ]);
  assert.ok(h);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('풀리지 않은 부딪힘이 이미 있으면 정상 commit 도 보류하고, 푼 뒤 다시 누르면 옮긴다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  const base0 = await w.latest();
  ok(await w.apply(w.ai, base0, [{ op: 'node.update', input: { node: s.$철수, name: 'AI 의 철수' } }]));
  ok(await w.apply(w.human, base0, [{ op: 'node.update', input: { node: s.$철수, name: '사람의 철수' } }]));
  const p = done(await w.propose(w.ai, 'p2'));
  assert.equal(p.conflicts.length, 1, 'AI 의 제안이 기준까지 합치며 부딪힘을 찾았다');
  const held = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(held.proposal.status, 'needs_resolution');
  assert.equal(await w.editing(), 'p1');
  ok(await w.apply(w.ai, await w.latest(), [], { resolves: [held.conflicts[0].id], take: 'theirs' }));
  const c = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(c.switched, true);
  assert.equal(c.switch?.mode, 'agreed');
});

test('구간: p1 에서 p2 로, 다시 p1 로 옮긴 뒤 첫 p1 구간의 늦은 요청은 switched_since_base 다. 저장한 요청의 재전송은 이 검사보다 먼저 원래 응답이다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  const old = await w.latest();
  const stored = { requestId: 'late-1', base: old, steps: [{ op: 'node.add', input: { name: '첫 구간' } }] };
  const first = ok(await w.engine.apply(w.ai, stored));
  await w.move('p2');
  const back = await w.move('p1');
  assert.equal(await w.editing(), 'p1');
  // 편집 인스턴스는 같지만 기준이 마지막 switch 앞이다
  const late = fail(await w.engine.apply(w.ai, { requestId: 'late-2', base: first.revision, steps: [{ op: 'node.add', input: { name: '늦은 요청' } }] }), 'INVALID_STATE', 'switched_since_base');
  assert.deepEqual(late.editing, { id: 'p1', title: 'Story List', kind: 'concept' });
  assert.deepEqual((late.details as { switch: object }).switch, { revision: back.revision, from: 'p2', to: 'p1', mode: 'agreed', proposal: back.proposal.id, pendingHuman: [] });
  assert.deepEqual(await w.engine.apply(w.ai, stored), first);
  // 코어 조작, restore, 생성, 인스턴스 더하기, 제안과 답도 같은 검사를 받는다
  const old2 = first.revision;
  fail(await w.engine.apply(w.ai, { requestId: rid(), base: old2, steps: [{ op: 'core.memo.add', input: { text: '메모' } }] }), 'INVALID_STATE', 'switched_since_base');
  fail(await w.engine.restore(w.ai, { requestId: rid(), base: old2, to: s.rev }), 'INVALID_STATE', 'switched_since_base');
  fail((await w.gens.begin(w.ai, { requestId: rid(), base: old2, scope: null, medium: 'text' })) as OperationFail, 'INVALID_STATE', 'switched_since_base');
  fail(await w.engine.addInstance(w.ai, { requestId: rid(), base: old2, package: 'aic.story' }), 'INVALID_STATE', 'switched_since_base');
  fail(await w.propose(w.ai, 'p2', old2), 'INVALID_STATE', 'switched_since_base');
  fail(await w.propose(w.human, 'p2', old2), 'INVALID_STATE', 'switched_since_base');
  fail(await w.answer('sw99', true, old2), 'INVALID_STATE', 'switched_since_base');
  fail(await w.act('sw99', 'agree', old2), 'INVALID_STATE', 'switched_since_base');
  // 새 기준이면 된다
  ok(await w.engine.apply(w.ai, { requestId: rid(), base: back.revision, steps: [{ op: 'node.add', input: { name: '새 구간' } }] }));
});

test('편집 인스턴스: 플러그인 조작은 instance 로 준 활성 화면 어디로나 옮기지 않고 가고, 빼면 편집 인스턴스다. 코어 조작과 읽기도 어디서나 된다(rawdev 2026-12-11)', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  for (const who of [w.ai, w.human]) {
    const r = ok(await w.apply(who, await w.latest(), [{ op: 'node.add', as: '$n', input: { name: `${who.participant} 의 인물` } }], { instance: 'p2' }));
    assert.equal(r.editing?.id, 'p1', who.participant);
    assert.equal(await w.editing(), 'p1', '편집 인스턴스는 그대로다');
    const changes = await w.tx((t) => t.changesOf(r.revision));
    assert.deepEqual(changes.map((c) => [c.record, c.owner]), [[r.ids.$n, 'p2']]);
    // 응답의 edited 는 AI 의 요청에만 있다. 화면 목록의 표시가 AI 의 것만 달기 때문이다
    if (who === w.ai) assert.deepEqual(r.edited, [{ id: 'p2', title: '둘째', package: 'aic.story' }]);
    else assert.equal(r.edited, undefined);
    ok(await w.apply(who, await w.latest(), [{ op: 'core.memo.add', input: { text: `${who.participant} 의 메모` } }], { instance: 'p2' }));
  }
  const memo = ok(await w.apply(w.ai, await w.latest(), [{ op: 'core.memo.add', as: '$m', input: { text: '붙일 메모' } }]));
  // 스티커는 플러그인 조작이다. p2 에서는 p1 의 장면을 모른다
  assert.equal((await w.apply(w.ai, memo.revision, [{ op: 'sticker.add', input: { memo: memo.ids.$m, target: s.$장면1 } }], { instance: 'p2' })).ok, false);
  const stuck = ok(await w.apply(w.ai, memo.revision, [{ op: 'sticker.add', input: { memo: memo.ids.$m, target: s.$장면1 } }]));
  assert.equal(stuck.edited, undefined, '편집 인스턴스만 고치면 edited 가 없다');
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: 'x' } }], { instance: 'p9' }), 'TARGET_NOT_FOUND');
  assert.equal((await w.reads.readConcept(w.ai, null, 'p2')).instance, 'p2');
  await w.move('p2');
  // p2 로 옮긴 뒤에도 p1 은 instance 로 고친다
  const back = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.update', input: { node: s.$철수, name: '철수2' } }], { instance: 'p1' }));
  assert.deepEqual(back.edited, [{ id: 'p1', title: 'Story List', package: 'aic.story' }]);
  assert.equal(await w.editing(), 'p2');
  // 빼면 편집 인스턴스(p2)로 가고, p2 는 p1 의 node 를 모른다
  fail(await w.apply(w.human, await w.latest(), [{ op: 'node.update', input: { node: s.$철수, name: '안 됨' } }]), 'TARGET_NOT_FOUND');
  assert.ok((await w.reads.readConcept(w.human, null, 'p1')).text.includes('철수2'), '읽기는 어디서나 된다');
});

test('편집 인스턴스가 아닌 화면 쓰기의 거절: 지운 화면, 보관 작업으로 옮긴 화면은 그대로 거절한다(rawdev 2026-12-11)', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  ok(await w.engine.setInstanceActive(w.human, { requestId: rid(), base: await w.latest(), instance: 'p2', active: false }));
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }], { instance: 'p2' }), 'INVALID_STATE', 'instance_inactive');
  // 옮긴 화면은 movedTo 가 있다. 저장소의 인스턴스 record 를 옮긴 모양으로 바꿔 본다
  await w.tx(async (t) => {
    const rec = (await t.commonRecordsOfType('instance')).find((r) => r.id === 'p2')!;
    await w.engine.history.appendCommonRevision(
      t,
      { kind: 'instance', participant: AI_ID, tool: null, cause: {}, summary: 'moved (test)', changes: [{ record: 'p2', type: 'instance', owner: null, before: rec.content, after: { ...(rec.content as object), movedTo: { document: 'd-archive', instance: 'p1' } } }] },
      [],
    );
  });
  fail(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', input: { name: '안 됨' } }], { instance: 'p2' }), 'INVALID_STATE', 'moved');
  assert.deepEqual(w.engine.aiEditedScreens(w.documentId), {});
});

test('restore 는 switch 를 만들지 않고 편집 인스턴스를 옮기지 않는다. 인스턴스 record 도 되돌리지 않는다', async () => {
  const w = await setup();
  const s = await sample(w);
  await w.add('aic.story', '둘째');
  const c = await w.move('p2');
  ok(await w.apply(w.ai, c.revision, [{ op: 'node.add', input: { name: 'p2 의 인물' } }]));
  ok(await w.engine.restore(w.ai, { requestId: rid(), base: await w.latest(), to: s.rev }));
  assert.equal(await w.editing(), 'p2');
  assert.equal(await w.tx(async (t) => (await t.lastCommonRevision('switch'))?.id), c.revision);
  const instances = await w.tx(async (t) => [...(await w.engine.history.view(t, AI_ID)).values()].filter((r) => r.type === 'instance').map((r) => r.id));
  assert.deepEqual(instances.sort(), ['p1', 'p2']);
  assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
});

test('restore 는 편집 인스턴스가 아닌 화면의 record 도 옮기지 않고 되돌리고, 응답의 edited 가 그 화면을 적는다(rawdev 2026-12-11)', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const before = await w.latest();
  const r = ok(await w.apply(w.ai, before, [{ op: 'node.add', as: '$n', input: { name: 'p2 의 인물' } }], { instance: 'p2' }));
  const back = ok(await w.engine.restore(w.ai, { requestId: rid(), base: r.revision, to: before }));
  assert.equal(await w.editing(), 'p1');
  assert.deepEqual(back.edited, [{ id: 'p2', title: '둘째', package: 'aic.story' }]);
  assert.equal(await w.tx(async (t) => (await w.engine.history.view(t, AI_ID)).get(r.ids.$n)), undefined);
  assert.deepEqual(w.engine.aiEditedScreens(w.documentId), { p2: back.revision });
});

test('begin_generation 은 instance 를 받아 그 인스턴스의 플러그인으로 재료를 낸다. 편집 인스턴스가 아니어도 되고, 빼면 편집 인스턴스다', async () => {
  const w = await setup([story, fixture]);
  await sample(w);
  await w.add('aic.fixture');
  const g = await w.gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text', instance: 'p2' });
  assert.equal(g.ok, true, JSON.stringify(g));
  if (!g.ok) return;
  assert.equal(g.instance, 'p2');
  assert.deepEqual(g.sections, [{ key: 'k1', label: '처음 쪽지' }]);
  assert.match(g.material, /처음 쪽지/);
  assert.equal((await w.tx((t) => t.generation(g.generation)))?.instance, 'p2');
  const f = await w.gens.finish(w.ai, { generation: g.generation, body: '<<k1>>\n쪽지의 글' });
  assert.equal(f.ok, true, JSON.stringify(f));
  if (!f.ok) return;
  const art = await w.gens.readArtifact(w.ai, f.artifact);
  assert.equal(art.pluginError, null);
  assert.deepEqual(art.changes?.scenes, [{ key: 'k1', label: '처음 쪽지', state: 'same' }]);
  const g2 = await w.gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text' });
  assert.equal(g2.ok && g2.instance, 'p1');
  fail((await w.gens.begin(w.ai, { requestId: rid(), base: await w.latest(), scope: null, medium: 'text', instance: 'p9' })) as OperationFail, 'TARGET_NOT_FOUND');
});

test('제안은 그 구간에 묶인다. 만든 뒤 편집 인스턴스나 마지막 switch 가 바뀌었으면 commit 하지 않고 cancelled 로 닫는다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  await w.add('aic.story', '셋째');
  const p = done(await w.propose(w.ai, 'p2'));
  // 지금의 흐름에는 열린 제안 밖에서 옮기는 길이 없다. 다른 길로 구간이 바뀐 상태를 직접 만든다
  await w.tx(async (t) => {
    const id = await t.nextRevisionId();
    const cause = { proposal: 'sw0', from: 'p1', to: 'p3', mode: 'agreed', proposedBy: AI_ID, pendingHuman: [] };
    await w.engine.history.appendCommonRevision(t, { id, kind: 'switch', participant: null, summary: '시험', cause, changes: [] }, []);
  });
  const r = done(await w.act(p.proposal.id, 'agree'));
  assert.equal(r.switched, false);
  assert.equal(r.proposal.status, 'cancelled');
  assert.equal(await w.editing(), 'p3');
});

test('동의는 사람이 화면에서 한다. AI 는 화면의 답을 보낼 수 없고, 사람은 answer_switch 를 쓰지 않는다. 잘못된 요청은 거절한다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  const p = done(await w.propose(w.ai, 'p2'));
  fail(await w.sw.act(w.ai, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'agree' }), 'PERMISSION_DENIED');
  fail(await w.sw.answer(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, accept: true }), 'PERMISSION_DENIED');
  assert.equal(await w.editing(), 'p1');
  fail(await w.sw.act(w.human, { requestId: rid(), base: 'x', proposal: p.proposal.id, action: 'agree' }), 'INVALID_INPUT');
  fail(await w.sw.act(w.human, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, action: 'jump' as never }), 'INVALID_INPUT');
  fail(await w.sw.answer(w.ai, { requestId: rid(), base: await w.latest(), proposal: p.proposal.id, accept: 'yes' as never }), 'INVALID_INPUT');
  fail(await w.propose(w.ai, 'p1'), 'INVALID_INPUT');
  fail(await w.propose(w.ai, 'p9'), 'TARGET_NOT_FOUND');
  // 같은 요청 id 를 다른 종류의 요청에 다시 쓰면 거절한다
  const id = rid();
  done(await w.sw.answer(w.ai, { requestId: id, base: await w.latest(), proposal: p.proposal.id, accept: false }));
  fail(await w.sw.propose(w.ai, { requestId: id, base: await w.latest(), to: 'p2' }), 'REQUEST_ID_REUSED');
});

test('A 단계에서 만든 DB 를 열면 마이그레이션 2 가 붙고, 출발 인스턴스가 없는 옛 생성은 작업을 만들 때의 인스턴스로 읽는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-switch-'));
  const file = path.join(dir, 'a.sqlite');
  try {
    const w = await setup([story], `sqlite:${file}`);
    const s = await sample(w);
    const g = await w.gens.begin(w.ai, { requestId: rid(), base: s.rev, scope: [s.$장면1], medium: 'text' });
    assert.ok(g.ok);
    const f = await w.gens.finish(w.ai, { generation: (g as { generation: string }).generation, body: `<<${s.$장면1}>>\n영희가 왔다.` });
    assert.ok(f.ok);
    await w.storage.close();
    // A 단계의 모양으로 되돌린다
    const db = new Database(file);
    db.exec('DROP TABLE switch_proposals; ALTER TABLE generations DROP COLUMN instance; DROP TABLE switch_proposal_events; DELETE FROM schema_migrations WHERE version >= 2;');
    db.close();
    const storage = await openStorage(`sqlite:${file}`);
    try {
      const engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
      const reads = new Reads(engine);
      const gens = new Generations(engine, reads);
      const ctx = { documentId: w.documentId, participant: AI_ID };
      assert.equal((await storage.transaction(w.documentId, (t) => t.generation('gen1')))?.instance, null);
      const art = await gens.readArtifact(ctx, (f as { artifact: string }).artifact);
      assert.equal(art.pluginError, null);
      assert.deepEqual(art.changes?.scenes.map((x) => x.state), ['same']);
      assert.equal((await reads.readInstances(ctx)).editing.id, 'p1');
      // 새 표에 제안을 쓴다
      const base = await storage.transaction(w.documentId, async (t) => (await t.latestRevision())!);
      const added = ok(await engine.addInstance(ctx, { requestId: 'm-1', base, package: 'aic.story' }));
      const p = done(await new Switches(engine).propose(ctx, { requestId: 'm-2', base: added.revision, to: 'p2' }));
      assert.equal(p.proposal.id, 'sw1');
    } finally {
      await storage.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Sol 의 B 단계 구현 리뷰(records/reviews/review032_b_sol.md)를 고친 것의 회귀 시험

test('F2: 플러그인 project 의 내 변경 목록에는 그 인스턴스의 변경만 들어간다. 섞인 revision 은 요약을 비우고, 코어 응답의 목록은 전체다', async () => {
  // project 가 받은 인자를 본문과 글에 드러내는 스토리
  const observer = makePlugin(story.manifest, `${story.code}
var projectBefore = globalThis.__aicPlugin.project;
globalThis.__aicPlugin.project = function(s, scope, pending) {
  var r = projectBefore(s, scope, pending);
  if (r && r.json) { r.json.receivedPending = pending; r.text = r.text + ' PENDING:' + JSON.stringify(pending); }
  return r;
};`);
  const w = await setup([observer, fixture]);
  const s = await sample(w);
  // p1 의 결과물과 사람의 선택
  const g = await w.gens.begin(w.ai, { requestId: rid(), base: s.rev, scope: [s.$장면1], medium: 'text' });
  assert.ok(g.ok, JSON.stringify(g));
  const f = await w.gens.finish(w.ai, { generation: (g as { generation: string }).generation, body: `<<${s.$장면1}>>\n영희가 왔다.` });
  assert.ok(f.ok, JSON.stringify(f));
  const art = (f as { artifact: string }).artifact;
  const text = (await w.gens.readArtifact(w.human, art)).text;
  assert.ok((await w.gens.select(w.human, { artifact: art, start: 0, end: 2, text: text.slice(0, 2) })).ok);
  await w.add('aic.fixture', '쪽지함');
  // AI 의 아직 공통에 들지 않은 revision 하나에 p1 의 변경과 코어 메모가 섞인다. 사람은 그 앞의 기준으로 써서
  // AI 의 revision 을 합치지 않는다.
  const pre = await w.latest();
  const mixed = ok(
    await w.apply(w.ai, pre, [
      { op: 'node.add', input: { name: 'P1_ONLY_SENTINEL' } },
      { op: 'core.memo.add', input: { text: 'MEMO_SECRET' } },
    ]),
  );
  ok(await w.apply(w.human, pre, [{ op: 'node.add', input: { name: '사람의 인물' } }]));

  type Body = { receivedPending: Array<{ revision: string; summary: string; changes: Array<{ owner: string | null }> }> };
  const p1 = await w.reads.readConcept(w.ai, null, 'p1');
  const mine = (p1.body as Body).receivedPending;
  const row = mine.find((r) => r.revision === mixed.revision)!;
  assert.ok(row, '자기 인스턴스의 변경이 든 revision 은 남는다');
  assert.ok(row.changes.every((c) => c.owner === 'p1'));
  assert.equal(row.summary, '', '다른 변경을 뺀 revision 은 요약을 비운다');
  assert.doesNotMatch(JSON.stringify(mine), /MEMO_SECRET/);
  // 다른 참여자 변경을 얹은 본문도 같은 목록을 받는다
  assert.ok(p1.withOthers, '사람의 변경이 있어 withOthers 가 따로 만들어진다');
  assert.doesNotMatch(JSON.stringify((p1.withOthers as Body).receivedPending), /MEMO_SECRET/);
  assert.match(JSON.stringify((p1.withOthers as Body).receivedPending), /P1_ONLY_SENTINEL/);
  // 코어 응답(AI 와 화면이 받는 것)은 전체다
  assert.match(JSON.stringify(p1.myPending), /MEMO_SECRET/);
  // 다른 인스턴스로 읽으면 p1 의 변경도 코어 메모도 받지 않는다
  const p2 = await w.reads.readConcept(w.ai, null, 'p2');
  assert.deepEqual((p2.body as Body).receivedPending ?? [], []);
  // 선택 읽기의 개념 투영도 같다
  const sel = await w.gens.readSelection(w.ai);
  assert.match(sel.concept ?? '', /PENDING:/);
  assert.doesNotMatch(sel.concept ?? '', /MEMO_SECRET/);
  assert.match(sel.concept ?? '', /P1_ONLY_SENTINEL/);
});

test('F3: record 기록 조회는 인스턴스 더하기와 그 처음 record, 여러 번의 버전 올리기를 돌려준다', async () => {
  const w = await setup([story, fixture]);
  const added = await w.add('aic.fixture', '쪽지함');
  const p2 = (await w.reads.readHistory(w.ai, 'p2')) as { revisions: Array<{ revision: string }> };
  assert.deepEqual(p2.revisions.map((r) => r.revision), [added.revision]);
  const k1 = (await w.reads.readHistory(w.ai, 'k1')) as { revisions: Array<{ revision: string; before: unknown }> };
  assert.deepEqual(k1.revisions.map((r) => [r.revision, r.before]), [[added.revision, null]]);

  const u = await world('sqlite::memory:', [fixture]);
  let base = u.first;
  for (const v of ['0.2.0', '0.3.0'] as const) {
    const plugin = fixtureBuild(v);
    const e = new Engine(u.storage, runner, new Map([[plugin.manifest.id, plugin]]));
    base = ok(await e.apply(u.ai, { requestId: `up-${v}`, base, steps: [{ op: 'note.add', input: { text: v } }] })).revision;
  }
  const hist = (await u.reads.readHistory(u.ai, 'p1')) as { revisions: Array<{ after: { version: string } }> };
  assert.deepEqual(hist.revisions.map((r) => r.after.version), ['0.1.0', '0.2.0', '0.3.0']);
});

test('제안의 과정은 따로 쌓인다: AI 의 반대, 반대 뒤의 동의, 사람의 옮기기로 바뀜, 옛 제안의 재확인 뒤 동의. 사람의 옮기기는 한 줄이고, 거절된 답과 성공 재전송은 줄을 더하지 않는다', async () => {
  const w = await setup();
  await sample(w);
  await w.add('aic.story', '둘째');
  await w.add('aic.story', '셋째');
  const events = (id: string) => w.tx((t) => t.switchProposalEvents(id));
  const brief = async (id: string) => (await events(id)).map((e) => [e.seq, e.action, e.participant, e.status]);

  // AI 의 제안, AI 의 반대, 사람의 동의(반대한 AI 의 답을 기다림), 사람이 다른 곳으로 옮김
  const a = done(await w.propose(w.ai, 'p2'));
  done(await w.answer(a.proposal.id, false, undefined, '마무리 중'));
  assert.equal(done(await w.act(a.proposal.id, 'agree')).proposal.status, 'waiting_ai');
  const b = done(await w.propose(w.human, 'p3'));
  assert.equal(b.switched, true);
  assert.deepEqual(await brief(a.proposal.id), [
    [1, 'propose', AI_ID, 'waiting_human'],
    [2, 'answer', AI_ID, 'waiting_ai'],
    [3, 'agree', HUMAN_ID, 'waiting_ai'],
    [4, 'replace', HUMAN_ID, 'replaced'],
  ]);
  const aEvents = await events(a.proposal.id);
  assert.deepEqual([aEvents[1].aiAnswer?.accept, aEvents[1].aiAnswer?.reason], [false, '마무리 중'], '그때의 AI 의 답이 그대로 남는다');
  assert.ok(aEvents[2].humanAnswer, '사람의 동의가 남는다');
  assert.equal((await w.tx((t) => t.switchProposal(a.proposal.id)))?.aiAnswer?.reason, '마무리 중');
  // 사람의 옮기기는 제안과 commit 이 한 요청이라 한 줄이다
  const bEvents = await events(b.proposal.id);
  assert.deepEqual(bEvents.map((e) => [e.seq, e.action, e.participant, e.status]), [[1, 'propose', HUMAN_ID, 'committed']]);
  assert.equal(bEvents[0].commitRevision, b.switch?.revision);

  // 옛 코어가 남긴 제안에 AI 가 일을 마치고 받아들였지만 사람이 그 변경을 아직 보지 않았다. 다시 확인한 뒤 옮긴다
  const { p: c0, base: seen } = await w.legacyWaitingAi('p1');
  const work = ok(await w.apply(w.ai, seen, [{ op: 'node.add', input: { name: '마무리' } }]));
  const req = { requestId: rid(), base: work.revision, proposal: c0.proposal.id, accept: true };
  const yes = done(await w.sw.answer(w.ai, req));
  assert.equal(yes.proposal.status, 'waiting_human');
  // 성공한 요청의 재전송은 저장한 응답이고 줄을 더하지 않는다
  assert.deepEqual(await w.sw.answer(w.ai, req), yes);
  // 화면이 그 변경을 그리기 전의 기준으로 누르면 stale_view 이고 줄을 더하지 않는다
  fail(await w.act(c0.proposal.id, 'agree', seen), 'INVALID_STATE', 'stale_view');
  const c = done(await w.act(c0.proposal.id, 'agree'));
  assert.equal(c.switched, true);
  const cEvents = await events(c0.proposal.id);
  assert.deepEqual(cEvents.map((e) => [e.seq, e.action, e.status]), [
    [1, 'propose', 'waiting_human'],
    [2, 'agree', 'waiting_ai'],
    [3, 'answer', 'waiting_human'],
    [4, 'agree', 'committed'],
  ]);
  assert.deepEqual(cEvents[2].unseen, [work.revision], '기다리게 한 AI 변경이 남는다');
  assert.equal(cEvents[3].commitRevision, c.switch?.revision);
});
