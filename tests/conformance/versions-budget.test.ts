// 버전 올리기는 플러그인 실행 시간의 상한(engine.ts 의 REQUEST_BUDGET_MS, 10초) 밖에서 한다(033 4.3절 "계획 앞에"). 아직 공통에 들지 않은
// revision 이 많은 참여자가 낮은 버전으로 만든 작업에 처음 쓰면, 버전 올리기가 참여자마다 overlay 를 다시 만들어 DB 문장이 많다. 원격 DB 에서는
// 그 왕복이 10초를 넘어 RESOURCE_LIMIT 으로 거절되고 다시 보내도 같았다. SQLite 의 문장마다 시계(Date.now)를 1초씩 앞으로 돌려 왕복이 느린 DB 를
// 흉내 낸다. 실제로 기다리지 않으므로 시험은 빠르다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type { OperationResponse } from '@aic/protocol';
import { AI_ID, Auth, Engine, openStorage, type DocTx, type InstanceContent } from '../../packages/core/src/index.ts';
import { fixtureBuild } from '../fixtures/fixture-plugin.ts';
import { ok, runner } from './helpers.ts';

/** 흉내 내는 DB 왕복 하나의 시간(ms). */
const ROUND_TRIP_MS = 1000;
// 이 파일의 프로세스 안에서만 SQLite 문장마다 시계를 앞으로 돌린다(node --test 는 시험 파일마다 프로세스를 따로 쓴다)
const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1')) as Record<'get' | 'all' | 'run', (...a: unknown[]) => unknown>;
let slow = false;
let skew = 0;
for (const m of ['get', 'all', 'run'] as const) {
  const original = statement[m];
  statement[m] = function (this: unknown, ...a: unknown[]) {
    if (slow) skew += ROUND_TRIP_MS;
    return original.apply(this, a);
  };
}

/** job 동안 DB 문장마다 ROUND_TRIP_MS 가 흐른 것으로 한다. */
async function onSlowDb<T>(job: () => Promise<T>): Promise<T> {
  const realNow = Date.now;
  Date.now = () => realNow() + skew;
  slow = true;
  try {
    return await job();
  } finally {
    slow = false;
    Date.now = realNow;
  }
}

test('남은 revision 이 많은 참여자의 첫 쓰기: 버전 올리기가 느린 DB 에서 10초를 넘어도 RESOURCE_LIMIT 이 아니고, 버전이 공통에서 오르고 조작이 남는다', async () => {
  const storage = await openStorage('sqlite::memory:');
  await new Auth(storage).ensureDefaults();
  const v1 = fixtureBuild('0.1.0');
  const v2 = fixtureBuild('0.2.0');
  assert.equal(v1.manifest.dataVersion, v2.manifest.dataVersion);
  const e1 = new Engine(storage, runner, new Map([[v1.manifest.id, v1]]));
  const e2 = new Engine(storage, runner, new Map([[v2.manifest.id, v2]]));
  const made = await e1.createDocument({ participant: AI_ID }, { title: '느린 DB', plugin: 'aic.fixture' });
  const ai = { documentId: made.documentId, participant: AI_ID };
  const tx = <T>(work: (t: DocTx) => Promise<T>) => storage.transaction(made.documentId, work);

  // 0.1.0 코어로 AI 가 30번 쓴다. 다른 참여자가 쓰지 않았으므로 아무것도 합쳐지지 않고 30개 revision 의 쪽지 300개가 모두 AI 의 overlay 에 있다
  let base = made.revision;
  for (let i = 0; i < 30; i += 1) {
    const steps = Array.from({ length: 10 }, (_, j) => ({ op: 'note.add', input: { text: `쪽지 ${i}-${j}` } }));
    base = ok(await e1.apply(ai, { requestId: `fill-${i}`, base, steps })).revision;
  }
  assert.equal((await tx((t) => e1.history.pendingRevisions(t, AI_ID))).length, 30);
  assert.equal((await tx((t) => t.overlay(AI_ID))).length, 300);

  // 버전 올리기(공통에 바로 넣는 instance revision 과 참여자마다 overlay 다시 만들기)에 흉내 낸 시계로 얼마나 흘렀는지 잰다
  let raiseMs = 0;
  const append = e2.history.appendCommonRevision.bind(e2.history);
  e2.history.appendCommonRevision = async (t, r, applied) => {
    const from = skew;
    try {
      return await append(t, r, applied);
    } finally {
      if ((r.cause as { upgrade?: unknown } | undefined)?.upgrade) raiseMs += skew - from;
    }
  };

  // 0.2.0 코어로 처음 쓴다
  const r: OperationResponse = await onSlowDb(() => e2.apply(ai, { requestId: 'raise', base, steps: [{ op: 'note.add', input: { text: '새 코드의 쪽지' } }] }));
  const done = ok(r);
  assert.ok(raiseMs > 10_000, `버전 올리기에 흉내 낸 시계로 ${raiseMs}ms 가 흘렀다. 상한 10초를 넘어야 이 시험이 뜻이 있다`);
  // overlay 를 여러 줄씩 넣으므로(sql.ts 의 INSERT_ROWS) 버전 올리기의 문장 수가 overlay 의 줄 수(300)를 따라 늘지 않는다
  assert.ok(raiseMs / ROUND_TRIP_MS < 50, `버전 올리기가 ${raiseMs / ROUND_TRIP_MS}문장이다`);

  const instance = await tx(async (t) => (await e2.history.commonState(t)).get('p1')!.content as InstanceContent);
  assert.equal(instance.version, '0.2.0');
  assert.equal(instance.digest, v2.digest);
  const upgrades = await tx(async (t) => (await t.revisionsOf('')).filter((x) => x.kind === 'instance'));
  assert.deepEqual(
    upgrades.map((u) => u.cause),
    [{ upgrade: { package: 'aic.fixture', from: '0.1.0', to: '0.2.0' } }],
  );
  assert.equal((await tx((t) => t.overlay(AI_ID))).length, 301, '앞의 쪽지 300개와 새 쪽지가 AI 의 overlay 에 있다');
  assert.deepEqual(await tx((t) => t.changesOf(done.revision)).then((cs) => cs.map((c) => c.type)), ['note']);
  assert.deepEqual(await tx((t) => e2.history.rebuild(t)), { ok: true, differences: [] });
  await storage.close();
});
