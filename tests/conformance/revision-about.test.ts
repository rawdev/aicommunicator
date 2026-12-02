// 코어가 쓰는 변경 요약의 종류와 값(999 4.2절, rawdev 2026-11-30). 요약과 AI 에게 가는 글은 영어로 저장되고, read_changes 의 about 과
// 옮기기 응답의 outcome 은 사람의 화면이 고른 언어의 글을 만드는 값이다. 저장된 요약은 바꾸지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OperationOk, RecordId, SwitchOk } from '@aic/protocol';
import { revisionAbout, Switches, Undos } from '../../packages/core/src/index.ts';
import { ok, sample, world } from './helpers.ts';

test('read_changes: 화면 더하기, 이름 바꾸기, 지우기와 되살리기, 옮김, 되돌리기와 다시 하기에 about 이 있고 플러그인의 조작에는 없다. summary 와 text 는 영어 그대로다', async () => {
  const w = await world();
  await sample(w);
  const since = await w.latest();
  const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: RecordId };
  const p2 = added.instance;
  ok(await w.engine.renameInstance(w.human, { requestId: 'rename', base: await w.latest(), instance: p2, title: '셋째' }));
  ok(await w.engine.setInstanceActive(w.human, { requestId: 'off', base: await w.latest(), instance: p2, active: false }));
  ok(await w.engine.setInstanceActive(w.human, { requestId: 'on', base: await w.latest(), instance: p2, active: true }));
  const sw = new Switches(w.engine);
  const moved = (await sw.propose(w.human, { requestId: 'sw', base: await w.latest(), to: p2 })) as SwitchOk;
  assert.equal(moved.switched, true, JSON.stringify(moved));
  assert.deepEqual(moved.outcome, { kind: 'committed' });
  const op = ok(await w.apply(w.human, await w.latest(), [{ op: 'node.add', input: { name: '민수' } }]));
  // AI 의 빈 조작이 사람의 조작을 공통에 넣는다. 그 뒤의 되돌리기는 새 변경(undo)이고 다시 하기도 새 변경(redo)이다
  ok(await w.apply(w.ai, op.revision, []));
  const undos = new Undos(w.engine);
  const undone = await undos.undo(w.human, { requestId: 'undo', base: await w.latest(), instance: p2 });
  assert.equal(undone.ok && undone.kind, 'undo', JSON.stringify(undone));
  const redone = await undos.redo(w.human, { requestId: 'redo', base: await w.latest(), instance: p2 });
  assert.equal(redone.ok && redone.kind, 'redo', JSON.stringify(redone));

  const read = await w.reads.readChanges(w.human, since);
  const shown = read.newChanges.map((c) => [c.revision === op.revision ? 'op' : c.summary.split(':')[0], c.about ?? null]);
  assert.deepEqual(shown, [
    ['Instance added', { kind: 'addInstance', instance: p2, package: 'aic.story', title: '둘째' }],
    ['Instance renamed', { kind: 'renameInstance', instance: p2, from: '둘째', title: '셋째' }],
    ['Screen removed', { kind: 'removeInstance', instance: p2, title: '셋째', closedGenerations: 0 }],
    ['Screen restored', { kind: 'restoreInstance', instance: p2, title: '셋째' }],
    ['Switch', { kind: 'switch', from: 'p1', to: p2, mode: 'direct', proposer: 'human', reason: null, pendingHuman: [] }],
    ['op', null],
    ['Undone by the person', { kind: 'undo', target: op.revision, targetSummary: op.summary }],
    ['Redone by the person', { kind: 'redo', target: op.revision, targetSummary: op.summary }],
  ], '저장된 요약은 영어 그대로이고 about 이 함께 있다. 플러그인의 조작에는 없다');
  assert.doesNotMatch(read.text, /바꿈|옮김|되돌림/, 'AI 에게 가는 글에 화면의 글을 넣지 않는다');
  await w.storage.close();
});

test('revisionAbout: 공통에 든 변경을 되돌리면 undo 와 redo 의 대상 요약을 앞머리에서 뗀다. 옛 한국어 앞머리도 떼고, 모양을 모르면 about 이 없다', () => {
  const undo = { kind: 'undo' as const, cause: { undo: 'h4' }, summary: 'Undone by the person: Created character: 민수' };
  assert.deepEqual(revisionAbout(undo, [], 'ai'), { kind: 'undo', target: 'h4', targetSummary: 'Created character: 민수' });
  const withdraw = { kind: 'withdraw' as const, cause: { withdraw: 'h4' }, summary: 'Undone by the person (withdrew h4 because it was not in the shared history yet): Created character: 민수' };
  assert.deepEqual(revisionAbout(withdraw, [], 'ai'), { kind: 'withdraw', target: 'h4', targetSummary: 'Created character: 민수' });
  const oldRedo = { kind: 'redo' as const, cause: { redo: 'h4' }, summary: '사람이 다시 함: 인물 만듦: 민수' };
  assert.deepEqual(revisionAbout(oldRedo, [], 'ai'), { kind: 'redo', target: 'h4', targetSummary: '인물 만듦: 민수' });
  const oldReinstate = { kind: 'reinstate' as const, cause: { reinstate: 'h4' }, summary: '사람이 다시 함(거둔 h4 을 되돌려 넣음): 인물 만듦: 민수' };
  assert.deepEqual(revisionAbout(oldReinstate, [], 'ai'), { kind: 'reinstate', target: 'h4', targetSummary: '인물 만듦: 민수' });
  assert.equal(revisionAbout({ kind: 'undo', cause: { undo: 'h4' }, summary: 'something else' }, [], 'ai'), null);
  assert.equal(revisionAbout({ kind: 'op', cause: { humanWords: [] }, summary: 'x' }, [], 'ai'), null, '플러그인의 조작은 about 이 없다');
  assert.equal(revisionAbout({ kind: 'instance', cause: null, summary: 'x' }, [], 'ai'), null);
  // 옮김의 방식과 제안한 쪽, 연결 설정, 버전 올리기
  assert.deepEqual(revisionAbout({ kind: 'switch', cause: { proposal: 'sw1', from: 'p1', to: 'p2', mode: 'agreed', proposedBy: 'ai-1', pendingHuman: ['h3'], reason: '이유' }, summary: 'x' }, [], 'ai'), { kind: 'switch', from: 'p1', to: 'p2', mode: 'agreed', proposer: 'ai', reason: '이유', pendingHuman: ['h3'] });
  assert.deepEqual(revisionAbout({ kind: 'instance', cause: { chooseOption: { instance: 'p3', field: 'project', from: null, to: 'p-1' } }, summary: 'x' }, [], 'ai'), { kind: 'chooseOption', instance: 'p3', field: 'project', from: null, to: 'p-1' });
  assert.deepEqual(
    revisionAbout({ kind: 'instance', cause: { upgrade: { package: 'aic.story', from: '0.1.0', to: '0.2.0' } }, summary: 'x' }, [{ record: 'p1', type: 'instance', owner: null, before: {}, after: {} }], 'ai'),
    { kind: 'upgrade', instance: 'p1', package: 'aic.story', from: '0.1.0', to: '0.2.0' },
  );
});

test('옮기기의 outcome: 사람이 닫거나 취소한 제안, AI 의 확인을 기다리는 제안의 상태를 화면이 만들 값으로 준다', async () => {
  const w = await world();
  await sample(w);
  const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story', title: '둘째' })) as OperationOk & { instance: RecordId };
  const sw = new Switches(w.engine);
  // AI 의 제안은 커서를 끈 코어에서 사람의 동의를 기다린다
  const asked = (await sw.propose(w.ai, { requestId: 'ask', base: await w.latest(), to: added.instance })) as SwitchOk;
  assert.deepEqual([asked.switched, asked.outcome], [false, { kind: 'open' }]);
  const declined = (await sw.act(w.human, { requestId: 'decline', base: await w.latest(), proposal: asked.proposal.id, action: 'decline' })) as SwitchOk;
  assert.deepEqual([declined.switched, declined.outcome], [false, { kind: 'closed', status: 'declined' }]);
  assert.match(declined.summary, /was closed, keeping things as they are/, 'AI 에게 가는 글은 영어 그대로다');
  const again = (await sw.propose(w.ai, { requestId: 'ask2', base: await w.latest(), to: added.instance })) as SwitchOk;
  const replaced = (await sw.propose(w.ai, { requestId: 'ask3', base: await w.latest(), to: added.instance })) as SwitchOk;
  assert.deepEqual(replaced.outcome, { kind: 'open', replaced: again.proposal.id });
  await w.storage.close();
});
