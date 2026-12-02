import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMON, openStorage, type ChangeRow, type DocTx } from '../store/store.ts';
import { History, type StateView } from './history.ts';

const DOC = 'd1';

async function setup() {
  const storage = await openStorage('sqlite::memory:');
  const h = new History();
  await storage.transaction(DOC, async (tx) => {
    await tx.insertDocument('시험', 'now');
    const id = await tx.nextRevisionId();
    await tx.insertBranch(COMMON, id);
    await tx.insertBranch('ai', id);
    await tx.insertBranch('me', id);
    await h.appendCommonRevision(
      tx,
      {
        id,
        kind: 'init',
        parents: [],
        participant: null,
        summary: '처음',
        changes: [ch('p1', 'instance', null, { pkg: 'story' })],
      },
      [],
    );
  });
  return { storage, h };
}

function ch(record: string, type: string, before: unknown, after: unknown): ChangeRow {
  return { record, type, owner: type === 'instance' ? null : 'p1', before, after };
}

function plain(view: StateView) {
  return Object.fromEntries([...view.values()].map((r) => [r.id, r.content]));
}

function addOp(h: History, tx: DocTx, p: string, changes: ChangeRow[]) {
  return h.appendParticipantRevision(tx, p, { kind: 'op', participant: p, summary: 's', changes });
}

test('store: 저장 작업을 버리면 아무것도 남지 않고, id 를 다시 쓰지 않는다', async () => {
  const { storage, h } = await setup();
  await assert.rejects(() =>
    storage.transaction(DOC, async (tx) => {
      const n = await tx.nextId('n');
      await addOp(h, tx, 'ai', [ch(n, 'node', null, { name: '철수' })]);
      throw new Error('거절');
    }),
  );
  await storage.transaction(DOC, async (tx) => {
    assert.equal(await tx.latestRevision(), 'h1');
    assert.equal((await tx.overlay('ai')).length, 0);
    assert.equal(await tx.nextId('n'), 'n1', '버린 저장 작업의 번호는 비어도 되고 여기서는 되돌아간다');
    assert.equal(await tx.nextId('n'), 'n2');
    await addOp(h, tx, 'ai', [ch('n2', 'node', null, { name: '철수' })]);
  });
  await storage.transaction(DOC, async (tx) => {
    await addOp(h, tx, 'ai', [ch('n2', 'node', { name: '철수' }, null)]);
    assert.equal(await tx.nextId('n'), 'n3', '지운 id 를 다시 쓰지 않는다');
  });
  await storage.close();
});

test('history: 참여자 revision 을 쌓고 view 와 rebuild 가 맞는다', async () => {
  const { storage, h } = await setup();
  await storage.transaction(DOC, async (tx) => {
    await addOp(h, tx, 'ai', [ch('n1', 'node', null, { name: '철수' })]);
    await addOp(h, tx, 'ai', [ch('n1', 'node', { name: '철수' }, { name: '철호' }), ch('n2', 'node', null, { name: '영희' })]);
    assert.deepEqual(plain(await h.view(tx, 'ai')), { p1: { pkg: 'story' }, n1: { name: '철호' }, n2: { name: '영희' } });
    assert.deepEqual(plain(await h.view(tx, 'me')), { p1: { pkg: 'story' } });
    assert.equal(await h.sameAsCommon(tx, 'ai'), false);
    assert.equal(await h.sameAsCommon(tx, 'me'), true);
    assert.equal((await h.pendingRevisions(tx, 'ai')).length, 2);
    assert.deepEqual(await h.rebuild(tx), { ok: true, differences: [] });
  });
  await storage.close();
});

test('history: 합치기와 보정 revision 을 지나도 rebuild 가 같고, 과거 보기가 두 revision 으로 복원된다', async () => {
  const { storage, h } = await setup();
  await storage.transaction(DOC, async (tx) => {
    const a1 = await addOp(h, tx, 'ai', [ch('n1', 'node', null, { name: '철수' })]);
    const a2 = await addOp(h, tx, 'ai', [ch('n2', 'node', null, { name: '영희' })]);
    const m1 = await addOp(h, tx, 'me', [ch('n3', 'node', null, { name: '민수' })]);

    const atA2 = await h.pastView(tx, await h.commonEnd(tx), a2);
    assert.deepEqual(Object.keys(plain(atA2)).sort(), ['n1', 'n2', 'p1']);

    const merged = await h.appendCommonRevision(
      tx,
      {
        kind: 'merge',
        participant: null,
        summary: 'ai 의 첫 revision 을 합침',
        changes: [{ ...ch('n1', 'node', null, { name: '철수' }), sourceRevision: a1 }],
      },
      [{ revision: a1, participant: 'ai', mode: 'original' }],
    );
    assert.equal(await h.lastApplied(tx, 'ai'), a1);
    assert.deepEqual(Object.keys(plain(await h.commonState(tx))).sort(), ['n1', 'p1']);
    assert.deepEqual(Object.keys(plain(await h.view(tx, 'ai'))).sort(), ['n1', 'n2', 'p1']);
    assert.equal((await tx.overlay('ai')).length, 1, '공통과 같아진 record 는 overlay 에서 빠진다');
    assert.deepEqual(await h.rebuild(tx), { ok: true, differences: [] });

    const corrected = await h.appendCommonRevision(
      tx,
      {
        kind: 'correction',
        participant: 'me',
        summary: '보정',
        changes: [ch('n1', 'node', { name: '철수' }, { name: '철수(보정)' }), ch('n2', 'node', null, { name: '영희' })],
      },
      [
        { revision: a2, participant: 'ai', mode: 'correction' },
        { revision: m1, participant: 'me', mode: 'correction' },
      ],
    );
    assert.deepEqual(await h.rebuild(tx), { ok: true, differences: [] });
    assert.equal((await h.pendingRevisions(tx, 'ai')).length, 0);
    assert.equal((await h.pendingRevisions(tx, 'me')).length, 0);
    // 보정은 m1 의 n3 을 넣지 않았다. 공통에 없는 것이 맞고 재구성도 같아야 한다.
    assert.equal((await h.commonState(tx)).has('n3'), false);

    // 뒤에 공통이 바뀌어도 과거는 그대로다
    assert.deepEqual(plain(await h.pastView(tx, merged, a2)), {
      p1: { pkg: 'story' },
      n1: { name: '철수' },
      n2: { name: '영희' },
    });
    assert.deepEqual(plain(await h.pastView(tx, corrected, corrected)).n1, { name: '철수(보정)' });
    assert.deepEqual(plain(await h.pastView(tx, 'h1', a1)), { p1: { pkg: 'story' }, n1: { name: '철수' } });
  });
  await storage.close();
});

test('history: 캐시가 어긋나면 rebuild 가 알아챈다', async () => {
  const { storage, h } = await setup();
  await storage.transaction(DOC, async (tx) => {
    await tx.putCommonRecord({ id: 'n9', type: 'node', owner: 'p1', content: { name: '끼어든 것' }, rev: 'h1' });
    const report = await h.rebuild(tx);
    assert.equal(report.ok, false);
    assert.match(report.differences[0], /n9/);
  });
  await storage.close();
});
