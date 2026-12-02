// sol(Codex), 032 A 구현 74b95f0의 반례. 현재의 잘못된 결과를 검증한다.
// 실행: node --import tsx --test records/reviews/review032_impl_checks.mts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage } from '../../packages/core/src/index.ts';
import { runner, story } from '../../tests/conformance/helpers.ts';

test('F1: commit 뒤에 풀린 후속 작업도 Storage 재진입으로 잘못 거절한다', async () => {
  const storage = await openStorage('sqlite::memory:');
  try {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let afterCommit!: Promise<unknown>;
    await storage.transaction('d', async (tx) => {
      await tx.insertDocument('commit 된 작업', '2026-11-08T00:00:00Z');
      // 여기서는 후속 작업만 등록한다. Storage 호출은 commit 이후 release 뒤에 실행된다.
      afterCommit = gate.then(() => storage.listDocuments());
    });
    const rejected = assert.rejects(afterCommit, /Storage 를 다시 부르지 않는다/);
    release();
    await rejected;
    assert.equal((await storage.listDocuments()).length, 1);
  } finally { await storage.close(); }
});

test('F2: id를 생략한 서로 다른 생성 요청 둘 중 하나가 충돌한다', async () => {
  const storage = await openStorage('sqlite::memory:');
  try {
    await new Auth(storage).ensureDefaults();
    const engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
    const results = await Promise.allSettled([
      engine.createDocument({ participant: AI_ID }, { title: '첫 요청' }),
      engine.createDocument({ participant: AI_ID }, { title: '둘째 요청' }),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const failed = results.find((r) => r.status === 'rejected');
    assert.equal(failed?.status === 'rejected' && failed.reason.code, 'INVALID_INPUT');
    assert.equal((await storage.listDocuments()).length, 1);
  } finally { await storage.close(); }
});

test('F3a: 동시에 호출한 기본 참여자 초기화 하나가 UNIQUE 오류로 실패한다', async () => {
  const storage = await openStorage('sqlite::memory:');
  try {
    const auth = new Auth(storage);
    const results = await Promise.allSettled([auth.ensureDefaults(), auth.ensureDefaults()]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const failed = results.find((r) => r.status === 'rejected');
    assert.equal(failed?.status === 'rejected' && failed.reason.code, 'SQLITE_CONSTRAINT_PRIMARYKEY');
  } finally { await storage.close(); }
});

test('F3b: 사람을 넣고 AI를 넣기 전에 중단된 초기화는 재시작해도 복구되지 않는다', async () => {
  const storage = await openStorage('sqlite::memory:');
  try {
    // 첫 insert만 commit된 뒤 중단된 DB와 같은 상태다.
    await storage.insertParticipant({ id: HUMAN_ID, kind: 'human', name: '사람' });
    const auth = new Auth(storage);
    assert.deepEqual(await auth.ensureDefaults(), { created: false });
    assert.equal(await storage.participant(AI_ID), null);
    await assert.rejects(auth.issue(AI_ID), /참여자 ai-1 이 없다/);
  } finally { await storage.close(); }
});
