// 코어 캐시(032 2.5절, packages/core/src/store/cache.ts). 캐시를 켠 코어와 끈 코어가 같은 요청 차례에 같은 응답과 같은 표를 내는지(견주기),
// 다른 저장소(다른 컴퓨터의 코어를 흉내 낸다)가 쓴 것을 따라잡거나 새로 읽는지, 버려진 저장 작업과 COMMIT 이 실패한 저장 작업이 캐시를 바꾸지
// 않는지, 캐시가 맞을 때 메모함과 개념 읽기가 records, 참조 색인, 변경 전체를 다시 읽지 않는지 본다. 캐시를 켠 쪽은 대부분 캐시 확인
// (CacheOptions.check)도 켜서 메모리에서 답한 것마다 DB 에서 다시 읽어 견준다. SQLite 에서 늘 돌고, 서버 DB 는 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때 이 시험만의
// schema 나 데이터베이스에서 돈다. 문장 수는 SQLite 에서 잰다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { OperationFail, OperationOk, OperationStep, RecordId, RevisionId, SwitchOk } from '@aic/protocol';
import { AI_ID, Auth, Engine, Generations, HUMAN_ID, openStorage, Reads, Switches, type DocTx, type LoadedPlugin, type Storage, type StorageOptions } from '../../packages/core/src/index.ts';
import { StorageCache, cacheOf, type CacheEntry } from '../../packages/core/src/store/cache.ts';
import { ROW_ORDER_TABLES } from '../../packages/core/src/store/sql.ts';
import { ok, runner, story, world, type World } from '../conformance/helpers.ts';
import { TEST_DSN, type TestSchema } from './pg-schema.ts';
import { MSSQL_DSN, MYSQL_DSN, SERVER_DBS } from './server-dbs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));

// 캐시를 켜고 끄는 설정. 환경 변수(AIC_CACHE, AIC_CACHE_CHECK)와 상관없이 정한다
const OFF: StorageOptions = { cache: false };
const ON: StorageOptions = { cache: { check: false } };
const CHECKED: StorageOptions = { cache: { check: true } };

// 이 파일의 프로세스 안에서만 SQLite 문장을 센다(node --test 는 시험 파일마다 프로세스를 따로 쓴다)
const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1')) as Record<'get' | 'all' | 'run', (...a: unknown[]) => unknown>;
let counting = false;
const counted = { all: 0, records: 0, refs: 0, changes: 0 };
for (const m of ['get', 'all', 'run'] as const) {
  const original = statement[m];
  statement[m] = function (this: { source: string }, ...a: unknown[]) {
    if (counting) {
      counted.all += 1;
      // 작업의 records 전체, 참조 색인 전체, 변경 전체를 읽은 문장
      if (/FROM records WHERE document = \? ORDER BY id/.test(this.source)) counted.records += 1;
      if (/FROM ref_index WHERE document = \? ORDER BY rowid/.test(this.source)) counted.refs += 1;
      if (/FROM changes WHERE document = \? ORDER BY rowid/.test(this.source)) counted.changes += 1;
    }
    return original.apply(this, a);
  };
}
async function statements(job: () => Promise<unknown>): Promise<typeof counted> {
  Object.assign(counted, { all: 0, records: 0, refs: 0, changes: 0 });
  counting = true;
  try {
    await job();
  } finally {
    counting = false;
  }
  return { ...counted };
}

// COMMIT 의 실패를 흉내 낸다. before 는 COMMIT 을 보내지 않고 던지고, after 는 COMMIT 을 한 뒤 던진다(됐는지 모르는 경우).
let commitFault: 'before' | 'after' | null = null;
const faultError = (kind: string) => Object.assign(new Error(`시험이 낸 COMMIT 실패(${kind})`), { code: 'TEST_COMMIT' });
{
  const proto = Database.prototype as unknown as { exec(sql: string): unknown };
  const exec = proto.exec;
  proto.exec = function (this: unknown, sql: string) {
    if (sql === 'COMMIT' && commitFault) {
      const kind = commitFault;
      commitFault = null;
      if (kind === 'after') exec.call(this, sql);
      throw faultError(kind);
    }
    return exec.call(this, sql);
  };
}
if (TEST_DSN) {
  const { default: pg } = await import('pg');
  const proto = pg.Client.prototype as unknown as { query: (...a: unknown[]) => unknown };
  const query = proto.query;
  proto.query = function (this: unknown, ...a: unknown[]) {
    if (a[0] === 'COMMIT' && commitFault) {
      const kind = commitFault;
      commitFault = null;
      if (kind === 'before') return Promise.reject(faultError(kind));
      return (query.apply(this, a) as Promise<unknown>).then(() => {
        throw faultError(kind);
      });
    }
    return query.apply(this, a);
  };
}
// MySQL 저장은 연결의 query('COMMIT') 으로, SQL Server 저장은 드라이버의 Transaction.commit() 으로 COMMIT 한다
if (MYSQL_DSN) {
  const { default: mysql } = await import('mysql2/promise');
  const proto = (mysql as unknown as { PromiseConnection: { prototype: unknown } }).PromiseConnection.prototype as { query: (...a: unknown[]) => Promise<unknown> };
  const query = proto.query;
  proto.query = function (this: unknown, ...a: unknown[]) {
    if (a[0] === 'COMMIT' && commitFault) {
      const kind = commitFault;
      commitFault = null;
      if (kind === 'before') return Promise.reject(faultError(kind));
      return query.apply(this, a).then(() => {
        throw faultError(kind);
      });
    }
    return query.apply(this, a);
  };
}
if (MSSQL_DSN) {
  const { default: mssql } = await import('mssql');
  const proto = mssql.Transaction.prototype as { commit: (...a: unknown[]) => Promise<unknown> };
  const commit = proto.commit;
  proto.commit = function (this: unknown, ...a: unknown[]) {
    if (commitFault) {
      const kind = commitFault;
      commitFault = null;
      if (kind === 'before') return Promise.reject(faultError(kind));
      return commit.apply(this, a).then(() => {
        throw faultError(kind);
      });
    }
    return commit.apply(this, a);
  };
}

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;
/** 견줄 모양. 시각은 지우고 맵은 줄 목록으로 바꾼다. */
function norm(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (x instanceof Map ? [...x] : x)).replace(ISO, '<시각>'));
}

/** 저장소의 모든 표. 넣은 차례로 읽는 표가 아니면 차례를 약속하지 않으므로 줄을 정렬해 견준다. */
async function tables(storage: Storage): Promise<unknown> {
  const out: Record<string, unknown[][]> = {};
  await storage.exportTables(async (b) => {
    (out[b.table] ??= []).push(...b.rows);
  });
  const shown = norm(out) as Record<string, unknown[][]>;
  for (const [table, rows] of Object.entries(shown)) {
    if (!(ROW_ORDER_TABLES as readonly string[]).includes(table)) rows.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }
  return shown;
}

type Who = World['ai'] | World['human'];
const done = (r: SwitchOk | OperationFail): SwitchOk => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as SwitchOk;
};

/**
 * 견주기의 요청 차례. 요청 id 를 정해 두므로 같은 코드면 같은 결과다. 메모 더하기, 고치기, 지우기(닫기), 스티커, 작업 의도, 합치기, 부딪힘과 보정,
 * 인스턴스 더하기와 옮기기, 되돌리기가 들고, 단계마다 메모함, 개념 읽기(AI, 화면), 변경 읽기, 위쪽 줄, aic watch 의 읽기(읽기 전용 저장 작업)를
 * 한다. 응답을 차례대로 모아 돌려준다.
 */
async function scenario(w: World, full: boolean): Promise<unknown[]> {
  const sw = new Switches(w.engine);
  const gens = new Generations(w.engine, w.reads);
  const out: unknown[] = [];
  let n = 0;
  const rid = () => `cache-${(n += 1)}`;
  const keep = <T>(v: T): T => {
    out.push(norm(v));
    return v;
  };
  const apply = async (who: Who, base: RevisionId, steps: OperationStep[], extra: object = {}) => keep(await w.engine.apply(who, { requestId: rid(), base, steps, ...extra }));
  const screen = async () => keep(await w.reads.readConcept(w.human, null, null, { forScreen: true })).base;
  const aiBase = async () => keep(await w.reads.readConcept(w.ai, null, null, { memos: 'all' })).base;
  const reads = async () => {
    keep(await w.reads.readMemos(w.human));
    keep(await w.reads.readConcept(w.ai, null, null, { memos: 'all' }));
    if (!full) return;
    keep(await w.reads.readConcept(w.human, null, null, { forScreen: true }));
    keep(await w.reads.readChanges(w.ai, null));
    keep(await w.reads.readInstances(w.human));
    keep(await w.reads.readMemoPage(w.ai, { limit: 50 }));
    keep(await gens.readWatch(w.ai));
  };

  // 1. AI 가 처음 상태를 만든다(007 4.1절의 예)
  const s = ok(
    await apply(w.ai, w.first, [
      { op: 'node.add', as: '$철수', input: { name: '철수', kind: '인물' } },
      { op: 'node.add', as: '$영희', input: { name: '영희', kind: '인물' } },
      { op: 'relation.add', input: { a: '$철수', b: '$영희', name: '연관 있다' } },
      { op: 'row.add', as: '$사실', input: { list: 'fact', lines: ['열 살 여름, [철수]($철수)는 냇가에서 혼자 놀았다'] } },
      { op: 'row.add', as: '$장면1', input: { list: 'scene', lines: ['[영희]($영희)가 도착한다'] } },
    ]),
  );
  const line = s.created.find((id) => id.startsWith('l'))!;
  await reads();

  // 2. 사람이 메모 둘과 스티커, 작업 의도를 더한다. AI 의 변경을 합친다
  const m = ok(
    await apply(w.human, await screen(), [
      { op: 'core.memo.add', as: '$m1', input: { text: `[장면](${s.ids.$장면1}) 을 다시 본다` } },
      { op: 'sticker.add', input: { memo: '$m1', target: s.ids.$장면1 } },
      { op: 'core.memo.add', as: '$m2', input: { text: '두 번째 메모' } },
      { op: 'core.intent.set', input: { text: '여름 이야기를 쓴다' } },
    ]),
  );
  assert.ok(m.merged, '사람의 조작이 AI 의 변경을 합친다');
  await reads();

  // 3. AI 가 사람의 변경을 합치며 고치고, 사람이 메모를 고친다
  ok(await apply(w.ai, await aiBase(), [{ op: 'node.update', input: { node: s.ids.$철수, name: '철수(열 살)' } }]));
  ok(await apply(w.human, await screen(), [{ op: 'core.memo.update', input: { memo: m.ids.$m2, text: '고친 두 번째 메모' } }]));
  await reads();

  // 4. 같은 줄을 둘이 고쳐 부딪히고, 사람이 골라 푼다
  const h0 = ok(await apply(w.human, await screen(), [{ op: 'node.add', input: { name: '사람 것' } }]));
  ok(await apply(w.ai, await aiBase(), [{ op: 'line.update', input: { line, text: 'AI 의 글' } }]));
  const h1 = ok(await apply(w.human, h0.revision, [{ op: 'line.update', input: { line, text: '사람의 글' } }]));
  const h2 = ok(await apply(w.human, h1.revision, [{ op: 'node.add', input: { name: '다음 일' } }]));
  await reads();
  const conflicts = h2.conflicts.length ? h2.conflicts : (await w.reads.readConcept(w.human)).conflicts;
  assert.equal(conflicts.length, 1, '부딪혔다');
  ok(await apply(w.human, await screen(), [{ op: 'line.update', input: { line, text: 'AI 의 글' } }], { resolves: [conflicts[0].id] }));
  await reads();

  // 5. 스티커가 붙은 메모를 지운다(경고에서 받은 스티커 목록으로 확인)
  const warned = (await apply(w.human, await screen(), [{ op: 'core.memo.remove', input: { memo: m.ids.$m1 } }])) as { details?: { stickers?: Array<{ id: string }> } };
  ok(await apply(w.human, await screen(), [{ op: 'core.memo.remove', input: { memo: m.ids.$m1, confirm: (warned.details?.stickers ?? []).map((x) => x.id) } }]));
  await reads();

  // 6. 인스턴스를 더하고 옮긴 뒤 돌아온다. AI 의 제안과 사람의 동의, 사람의 바로 옮기기, AI 의 반대와 받아들임, 사람의 메모를 남긴
  // 동의가 든다
  const added = ok(keep(await w.engine.addInstance(w.ai, { requestId: rid(), base: await aiBase(), package: 'aic.story', title: '둘째' }))) as OperationOk & { instance: RecordId };
  const p = done(keep(await sw.propose(w.ai, { requestId: rid(), base: await aiBase(), to: added.instance })));
  done(keep(await sw.act(w.human, { requestId: rid(), base: await screen(), proposal: p.proposal.id, action: 'agree' })));
  ok(await apply(w.ai, await aiBase(), [{ op: 'node.add', input: { name: '둘째의 인물' } }]));
  const back = done(keep(await sw.propose(w.human, { requestId: rid(), base: await screen(), to: 'p1' })));
  assert.equal(back.switched, true, '사람의 옮기기는 그 요청에서 옮긴다');
  // AI 가 제안했다가 반대하고, 사람이 동의한 뒤 AI 가 받아들여 옮긴다. 그 사이 사람의 메모를 AI 의 받아들임이 합친다
  const again = done(keep(await sw.propose(w.ai, { requestId: rid(), base: await aiBase(), to: added.instance })));
  done(keep(await sw.answer(w.ai, { requestId: rid(), base: await aiBase(), proposal: again.proposal.id, accept: false })));
  const waiting = done(keep(await sw.act(w.human, { requestId: rid(), base: await screen(), proposal: again.proposal.id, action: 'agree' })));
  assert.equal(waiting.proposal.status, 'waiting_ai');
  ok(await apply(w.human, await screen(), [{ op: 'core.memo.add', input: { text: '옮기기 전의 메모' } }]));
  assert.equal(done(keep(await sw.answer(w.ai, { requestId: rid(), base: await aiBase(), proposal: again.proposal.id, accept: true }))).switched, true);
  // AI 의 제안에 사람이 메모를 남긴 채 동의해 옮긴다
  const there = done(keep(await sw.propose(w.ai, { requestId: rid(), base: await aiBase(), to: 'p1' })));
  ok(await apply(w.human, await screen(), [{ op: 'core.memo.add', input: { text: '동의 전의 메모' } }]));
  const agreed = done(keep(await sw.act(w.human, { requestId: rid(), base: await screen(), proposal: there.proposal.id, action: 'agree' })));
  assert.equal(agreed.switch?.pendingHuman.length, 1);
  // 다시 둘째로 옮겨 두고 아래에서 바로 돌아온다
  done(keep(await sw.propose(w.human, { requestId: rid(), base: await screen(), to: added.instance })));
  // 사람의 남은 변경을 둔 채 바로 돌아온다. 그 사이 AI 의 요청이 없어 동의 전의 메모도 아직 남아 있다
  ok(await apply(w.human, await screen(), [{ op: 'core.memo.add', input: { text: '돌아가기 전의 메모' } }]));
  const home = done(keep(await sw.propose(w.human, { requestId: rid(), base: await screen(), to: 'p1' })));
  assert.equal(home.switch?.pendingHuman.length, 2);
  await reads();

  // 7. 되돌리기: record 하나, 그리고 작업 전체(사람의 답과 함께)
  const all = await w.tx((t) => t.allRevisions());
  const mid = all[Math.floor(all.length / 2)].id;
  keep(await w.engine.restore(w.ai, { requestId: rid(), base: await aiBase(), to: mid, records: [s.ids.$철수] }));
  keep(await w.engine.restore(w.ai, { requestId: rid(), base: await aiBase(), to: mid, chosenByHuman: '되돌린다' }));
  await reads();
  keep(await w.rebuild());
  return out;
}

interface Target {
  name: string;
  /** 새 저장소의 DSN. 서버 DB 는 부를 때마다 새 schema 다. */
  dsn: () => Promise<string>;
  skip?: string;
  /** 단계마다 모든 읽기를 할지. 서버 DB 는 문장마다 왕복이라 줄인다. */
  full: boolean;
}

const schemas: TestSchema[] = [];
const targets: Target[] = [
  { name: 'SQLite', dsn: async () => 'sqlite::memory:', full: true },
  ...SERVER_DBS.map((db) => ({
    name: `서버 DB(${db.name})`,
    dsn: async () => {
      const schema = await db.fresh();
      schemas.push(schema);
      return schema.dsn;
    },
    full: false,
    ...(db.skip ? { skip: db.skip } : {}),
  })),
];
after(async () => {
  for (const s of schemas) await s.drop().catch(() => undefined);
});

/** 같은 저장소 파일(SQLite)이나 schema(서버 DB)를 여는 DSN 하나. SQLite 는 시험마다 새 폴더의 파일이다. */
const temps: string[] = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});
async function sharedDsn(target: Target): Promise<string> {
  if (target.name !== 'SQLite') return target.dsn();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cache-'));
  temps.push(dir);
  return `sqlite:${path.join(dir, 'aic.sqlite')}`;
}

/** 같은 저장소를 여는 다른 코어(다른 컴퓨터를 흉내 낸다). 작업은 이미 있다. */
async function otherCore(dsn: string, documentId: string, options: StorageOptions, plugins: LoadedPlugin[] = [story]) {
  const storage = await openStorage(dsn, options);
  await new Auth(storage).ensureDefaults();
  const engine = new Engine(storage, runner, new Map(plugins.map((p) => [p.manifest.id, p])));
  const reads = new Reads(engine);
  return {
    storage,
    engine,
    reads,
    ai: { documentId, participant: AI_ID, tool: { name: 'test-ai' } },
    human: { documentId, participant: HUMAN_ID },
    latest: () => storage.transaction(documentId, async (t) => (await t.latestRevision())!),
  };
}

/** 메모함, 개념 읽기(AI 와 화면), 변경 읽기. 다른 코어의 것과 견줄 때 쓴다. */
async function readAll(r: { reads: Reads; ai: Who; human: Who }) {
  return norm([
    await r.reads.readMemos(r.human),
    await r.reads.readConcept(r.ai, null, null, { memos: 'all' }),
    await r.reads.readConcept(r.human, null, null, { forScreen: true }),
    await r.reads.readChanges(r.ai, null),
  ]);
}

for (const target of targets) {
  describe(`캐시: ${target.name}`, { skip: target.skip }, () => {
    test('캐시를 켠 코어와 끈 코어가 같은 요청 차례에 같은 응답과 같은 표를 낸다', async () => {
      const runs: Array<{ name: string; outputs: unknown[]; tables: unknown; cache: StorageCache | null }> = [];
      const modes: Array<[string, StorageOptions]> = target.full ? [['끔', OFF], ['켬', ON], ['켬(확인)', CHECKED]] : [['끔', OFF], ['켬(확인)', CHECKED]];
      for (const [name, options] of modes) {
        const w = await world(await target.dsn(), [story], options);
        try {
          const outputs = await scenario(w, target.full);
          runs.push({ name, outputs, tables: await tables(w.storage), cache: cacheOf(w.storage) });
        } finally {
          await w.storage.close();
        }
      }
      const [off, ...on] = runs;
      assert.equal(off.cache, null, '끈 코어에는 캐시가 없다');
      for (const r of on) {
        assert.ok(r.cache && r.cache.stats.hits > 10, `${r.name}: 캐시를 썼다 ${JSON.stringify(r.cache?.stats)}`);
        assert.equal(r.outputs.length, off.outputs.length);
        r.outputs.forEach((o, i) => assert.deepEqual(o, off.outputs[i], `${r.name}: ${i}번째 응답`));
        assert.deepEqual(r.tables, off.tables, `${r.name}: 표`);
      }
    });

    test('다른 코어가 쓴 것은 다음 저장 작업이 새 revision 만 읽어 따라잡고, 너무 뒤처졌으면 버리고 새로 읽는다', async () => {
      const dsn = await sharedDsn(target);
      const w = await world(dsn, [story], CHECKED);
      const near = await otherCore(dsn, w.documentId, CHECKED);
      const far = await otherCore(dsn, w.documentId, { cache: { check: true, catchUpRevisions: 2 } });
      const writer = await otherCore(dsn, w.documentId, ON);
      const fresh = await otherCore(dsn, w.documentId, OFF);
      try {
        const s = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$a', input: { name: '처음' } }, { op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['장면'] } }]));
        const seen = await w.reads.readConcept(w.human, null, null, { forScreen: true });
        ok(await w.apply(w.human, seen.base, [{ op: 'core.memo.add', as: '$m', input: { text: '이 컴퓨터의 메모' } }]));
        // 세 코어가 모두 캐시를 채운다
        for (const c of [{ reads: w.reads, ai: w.ai, human: w.human }, near, far]) await readAll(c);
        const nearCache = cacheOf(near.storage)!;
        const farCache = cacheOf(far.storage)!;
        const before = { near: { ...nearCache.stats }, far: { ...farCache.stats } };
        const markBefore = nearCache.peek(near.human.documentId)!.mark!;

        // 다른 코어가 메모를 더한다(사람의 revision 하나)
        const added = ok(await writer.engine.apply(writer.human, { requestId: 'other-1', base: await writer.latest(), steps: [{ op: 'core.memo.add', input: { text: '다른 컴퓨터의 메모' } }] }));
        assert.match(JSON.stringify((await near.reads.readMemos(near.human)).memos), /다른 컴퓨터의 메모/, '따라잡은 메모함에 다른 코어의 메모가 있다');
        assert.equal(nearCache.stats.catchUps, before.near.catchUps + 1, '따라잡았다');
        assert.equal(nearCache.stats.reloads, before.near.reloads, '버리지 않았다');
        assert.ok(nearCache.peek(near.human.documentId)!.mark!.seq > markBefore.seq);
        assert.deepEqual(await readAll(near), await readAll(fresh), '따라잡은 코어가 캐시 없는 코어와 같다');

        // 공통 revision 을 여럿 더한다(AI 의 변경을 사람이 합친다). 한도 2개를 넘긴 코어는 버리고 새로 읽는다
        ok(await writer.engine.apply(writer.ai, { requestId: 'other-2', base: await writer.latest(), steps: [{ op: 'node.update', input: { node: s.ids.$a, name: '다른 컴퓨터가 고침' } }] }));
        const screen = await writer.reads.readConcept(writer.human, null, null, { forScreen: true });
        ok(await writer.engine.apply(writer.human, { requestId: 'other-3', base: screen.base, steps: [{ op: 'node.add', input: { name: '다른 컴퓨터의 인물' } }] }));
        ok(await writer.engine.apply(writer.human, { requestId: 'other-4', base: await writer.latest(), steps: [{ op: 'core.memo.update', input: { memo: added.created[0], text: '다른 컴퓨터가 고친 메모' } }] }));
        assert.deepEqual(await readAll(far), await readAll(fresh), '새로 읽은 코어가 캐시 없는 코어와 같다');
        assert.equal(farCache.stats.catchUps, before.far.catchUps, '한도를 넘겨 따라잡지 않았다');
        assert.ok(farCache.stats.reloads > before.far.reloads, '버리고 새로 읽었다');
        assert.deepEqual(await readAll(near), await readAll(fresh), '공통 revision 여럿을 따라잡은 코어도 같다');
        assert.equal(nearCache.stats.catchUps, before.near.catchUps + 2);
        assert.deepEqual(await readAll({ reads: w.reads, ai: w.ai, human: w.human }), await readAll(fresh));
        // 따라잡은 캐시로 이어서 쓴다. 쓴 것이 다른 코어에서도 보인다
        ok(await near.engine.apply(near.human, { requestId: 'near-1', base: (await near.reads.readConcept(near.human, null, null, { forScreen: true })).base, steps: [{ op: 'core.memo.add', input: { text: '따라잡은 코어의 메모' } }] }));
        assert.deepEqual(await readAll(far), await readAll(fresh));
        assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
      } finally {
        for (const c of [near, far, writer, fresh]) await c.storage.close();
        await w.storage.close();
      }
    });

    test('쓴 뒤 던진 저장 작업, COMMIT 이 실패한 저장 작업은 캐시를 바꾸지 않고, 됐는지 모르는 COMMIT 은 다음 저장 작업이 따라잡는다', async () => {
      const dsn = await sharedDsn(target);
      const w = await world(dsn, [story], CHECKED);
      const fresh = await otherCore(dsn, w.documentId, OFF);
      const mine = { reads: w.reads, ai: w.ai, human: w.human };
      try {
        const s = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$a', input: { name: '처음' } }, { op: 'row.add', as: '$장면', input: { list: 'scene', lines: ['장면'] } }]));
        ok(await w.apply(w.human, (await w.reads.readConcept(w.human, null, null, { forScreen: true })).base, [{ op: 'core.memo.add', as: '$m', input: { text: '메모' } }, { op: 'sticker.add', input: { memo: '$m', target: s.ids.$장면 } }]));
        await readAll(mine);
        const cache = cacheOf(w.storage)!;
        const entry = cache.peek(w.documentId)!;
        assert.ok(entry.records && entry.refs && entry.changes && entry.infos && entry.branches, '캐시가 찼다');

        // 캐시하는 표를 모두 쓴 뒤 던진다
        const writeAll = async (t: DocTx) => {
          const end = (await t.latestRevision())!;
          const id = await t.nextRevisionId();
          const seq = Number(id.slice(1));
          // 공통 revision 의 변경과 records 의 쓰기가 맞아야 다른 코어가 따라잡을 수 있다(History.appendCommonRevision 과 같다)
          await t.insertRevision({ id, seq, branch: '', kind: 'op', parents: [end], participant: AI_ID, tool: null, requestId: null, cause: null, summary: '버릴 것', createdAt: new Date().toISOString() }, [
            { record: 'zz-버림', type: 'node', owner: null, before: null, after: { name: '버림' } },
            { record: s.ids.$a, type: 'node', owner: null, before: null, after: null },
          ]);
          await t.putCommonRecord({ id: 'zz-버림', type: 'node', owner: null, content: { name: '버림' }, rev: id });
          await t.deleteCommonRecord(s.ids.$a);
          await t.insertRefs(id, [{ from: 'zz-버림', to: s.ids.$a, kind: 'ref' }], 'test');
          await t.replaceOverlay(HUMAN_ID, []);
          await t.setBranchEnd('', id);
          await t.setLastApplied(AI_ID, id);
          assert.equal(await t.latestRevision(), id, '저장 작업 안에서는 넣은 revision 이 마지막이다');
          assert.ok((await t.commonRecords()).some((r) => r.id === 'zz-버림'));
          assert.equal((await t.refsToTarget(s.ids.$a)).some((r) => r.from === 'zz-버림'), true);
          return id;
        };
        await assert.rejects(
          w.tx(async (t) => {
            await writeAll(t);
            throw new Error('버린다');
          }),
          /버린다/,
        );
        assert.equal(cache.peek(w.documentId), entry, '던진 저장 작업은 캐시를 바꾸지 않는다');
        assert.deepEqual(await readAll(mine), await readAll(fresh));

        // COMMIT 을 보내지 못했다
        commitFault = 'before';
        await assert.rejects(w.tx(writeAll), /COMMIT 실패\(before\)/);
        assert.equal(commitFault, null, 'COMMIT 에서 던졌다');
        assert.equal(cache.peek(w.documentId)?.mark?.id, entry.mark?.id, 'COMMIT 이 실패한 저장 작업은 캐시에 넣지 않는다');
        assert.deepEqual(await readAll(mine), await readAll(fresh));
        assert.equal((await fresh.storage.transaction(w.documentId, (t) => t.commonRecords())).some((r) => r.id === 'zz-버림'), false, 'DB 에도 없다');

        // COMMIT 은 됐는데 결과를 받지 못했다. 캐시에는 넣지 않았고, 다음 저장 작업이 버전 표시가 다른 것을 보고 따라잡는다
        const before = { ...cache.stats };
        const kept = cache.peek(w.documentId);
        commitFault = 'after';
        let written = '';
        await assert.rejects(
          w.tx(async (t) => (written = await writeAll(t))),
          /COMMIT 실패\(after\)/,
        );
        assert.equal(cache.peek(w.documentId), kept, '됐는지 모르는 COMMIT 은 캐시에 넣지 않는다');
        assert.equal(await fresh.latest(), written, 'DB 에는 들어갔다');
        assert.equal(await w.latest(), written, '다음 저장 작업이 새 revision 을 본다');
        assert.equal(cache.stats.catchUps, before.catchUps + 1, '따라잡았다');
        assert.ok((await w.tx((t) => t.commonRecords())).some((r) => r.id === 'zz-버림'), '따라잡은 records 에 있다');
        assert.ok((await w.tx((t) => t.refsToTarget(s.ids.$a))).some((r) => r.from === 'zz-버림'), '따라잡은 참조 색인에 있다');
      } finally {
        commitFault = null;
        await fresh.storage.close();
        await w.storage.close();
      }
    });

    // 한 프로세스의 SQLite 저장소 둘은 BEGIN IMMEDIATE 의 기다림이 이벤트 루프를 멈추므로 서버 DB 에서만 본다(두 프로세스의 SQLite 는 storage.test.ts)
    test('작업 잠금을 기다린 저장 작업의 버전 표시는 기다리는 동안 다른 쪽이 commit 한 revision 을 본다(시작 묶음)', { skip: target.name === 'SQLite' ? '서버 DB 만' : undefined }, async () => {
      const dsn = await sharedDsn(target);
      const w = await world(dsn, [story], ON);
      const other = await otherCore(dsn, w.documentId, ON);
      try {
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        let holding!: () => void;
        const held = new Promise<void>((r) => (holding = r));
        // 한쪽이 잠금을 쥐고 revision 을 넣은 채 기다린다
        const first = w.storage.transaction(w.documentId, async (t) => {
          const end = (await t.latestRevision())!;
          const id = await t.nextRevisionId();
          await t.insertRevision({ id, seq: Number(id.slice(1)), branch: AI_ID, kind: 'op', parents: [end], participant: AI_ID, tool: null, requestId: null, cause: null, summary: '잠금 안', createdAt: new Date().toISOString() }, []);
          holding();
          await gate;
          return id;
        });
        await held;
        const second = other.storage.transaction(w.documentId, (t) => t.latestRevision());
        await new Promise((r) => setTimeout(r, 1500));
        release();
        const inserted = await first;
        assert.equal(await second, inserted, '잠금을 얻은 뒤의 버전 읽기가 그 commit 을 본다');
      } finally {
        await other.storage.close();
        await w.storage.close();
      }
    });

    test('받은 객체를 고쳐도 캐시는 바뀌지 않는다', async () => {
      const w = await world(await target.dsn(), [story], CHECKED);
      try {
        const s = ok(await w.apply(w.ai, w.first, [{ op: 'node.add', as: '$a', input: { name: '처음' } }]));
        ok(await w.apply(w.human, (await w.reads.readConcept(w.human, null, null, { forScreen: true })).base, [{ op: 'core.memo.add', input: { text: '메모' } }]));
        // 저장 작업 안의 호출은 하나씩 한다
        const read = async (t: DocTx) =>
          [await t.commonRecords(), await t.overlay(AI_ID), await t.branches(), await t.refsToTarget(s.ids.$a), await t.revisionInfo(w.first), await t.participant(AI_ID), await t.lastTypesOf([s.ids.$a])] as const;
        const first = await w.tx(read);
        const expected = norm(first);
        // 캐시에서 받은 것을 고친다
        const [records, overlay, branches, refs, info, who, types] = await w.tx(read);
        records[0].content = { 고침: true };
        records.pop();
        overlay.push({ id: 'zz', type: 'node', owner: null, content: null, rev: 'h1' });
        branches[0].end = 'h999';
        refs.length = 0;
        info!.branch = '바뀐 갈래';
        who!.name = '바뀐 이름';
        types.clear();
        assert.deepEqual(norm(await w.tx(read)), expected);
      } finally {
        await w.storage.close();
      }
    });
  });
}

describe('캐시의 보관과 버리기', () => {
  test('한도를 넘으면 가장 오래 쓰지 않은 작업의 캐시부터 버리고, 버린 작업은 다음 읽기가 새로 읽는다', async () => {
    const plain = await world('sqlite::memory:', [story], ON);
    let one: number;
    try {
      await readAll({ reads: plain.reads, ai: plain.ai, human: plain.human });
      one = cacheOf(plain.storage)!.size().bytes;
      assert.ok(one > 0);
    } finally {
      await plain.storage.close();
    }
    // 작업 하나가 들어가고 둘은 넘는 한도. 같은 차례를 캐시를 끈 코어에서도 한다
    const w = await world('sqlite::memory:', [story], { cache: { check: true, maxBytes: Math.floor(one * 1.5) } });
    const plainOff = await world('sqlite::memory:', [story], OFF);
    try {
      const coresOf = async (x: World) => {
        const second = await x.engine.createDocument({ participant: AI_ID }, { title: '둘째', plugin: 'aic.story' });
        return [x.documentId, second.documentId].map((documentId) => ({ reads: x.reads, ai: { documentId, participant: AI_ID, tool: { name: 'test-ai' } }, human: { documentId, participant: HUMAN_ID } }));
      };
      const cores = await coresOf(w);
      const offCores = await coresOf(plainOff);
      const second = cores[1].human;
      const cache = cacheOf(w.storage)!;
      const expected = [await readAll(offCores[0]), await readAll(offCores[1])];
      assert.deepEqual([await readAll(cores[0]), await readAll(cores[1])], expected);
      assert.ok(cache.stats.evictions >= 1, `버렸다 ${JSON.stringify(cache.stats)}`);
      assert.ok(cache.size().bytes <= cache.maxBytes);
      assert.equal(cache.size().documents, 1);
      assert.ok(cache.peek(second.documentId), '마지막으로 쓴 작업이 남는다');
      assert.equal(cache.peek(w.documentId), undefined, '오래 쓰지 않은 작업을 버렸다');
      assert.deepEqual(await readAll(cores[0]), expected[0], '버린 작업은 새로 읽는다');
      assert.ok(cache.peek(w.documentId));
      assert.equal(cache.peek(second.documentId), undefined);
      assert.deepEqual(await readAll(cores[1]), expected[1]);
    } finally {
      await w.storage.close();
      await plainOff.storage.close();
    }
    // 한도가 아주 작으면 아무것도 쥐지 않아도 맞다
    const tiny = await world('sqlite::memory:', [story], { cache: { check: true, maxBytes: 1 } });
    const off = await world('sqlite::memory:', [story], OFF);
    try {
      for (const x of [tiny, off]) ok(await x.engine.apply(x.ai, { requestId: 'tiny-1', base: x.first, steps: [{ op: 'node.add', input: { name: '하나' } }] }));
      assert.deepEqual(
        await readAll({ reads: tiny.reads, ai: tiny.ai, human: tiny.human }),
        await readAll({ reads: off.reads, ai: off.ai, human: off.human }),
      );
      assert.equal(cacheOf(tiny.storage)!.size().documents, 0);
    } finally {
      await tiny.storage.close();
      await off.storage.close();
    }
  });

  test('앞선 시점의 읽기 전용 저장 작업은 캐시를 쓰지도 넣지도 않고, 더 새로운 캐시를 덮지 않는다', async () => {
    const cache = new StorageCache({});
    const mark = (seq: number) => ({ id: `h${seq}`, seq, at: `t${seq}` });
    const entry = (seq: number, extra: Partial<CacheEntry> = {}): CacheEntry => ({
      mark: mark(seq),
      exists: true,
      records: [],
      branches: null,
      overlays: new Map(),
      infos: null,
      refs: null,
      changes: null,
      markRows: new Map(),
      ...extra,
    });
    const noConn = { get: async () => assert.fail('묻지 않는다'), all: async () => assert.fail('묻지 않는다'), run: async () => assert.fail('묻지 않는다') };
    cache.install('d', entry(5), true);
    assert.deepEqual(await cache.begin(noConn, 'd', mark(5), false), { entry: cache.peek('d'), fill: true }, '같은 버전 표시는 캐시를 준다');
    assert.deepEqual(await cache.begin(noConn, 'd', mark(4), true), { entry: null, fill: false }, '앞선 시점의 읽기 전용은 쓰지도 채우지도 않는다');
    assert.ok(cache.peek('d'), '버리지 않는다');
    cache.install('d', entry(4, { refs: [] }), false);
    assert.equal(cache.peek('d')!.mark!.seq, 5, '앞선 시점의 것은 넣지 않는다');
    // 같은 버전 표시에서 쓰지 않은 저장 작업은 모르는 것을 이어 받고, 쓴 저장 작업은 이어 받지 않는다
    cache.install('d', entry(5, { records: null, refs: [] }), false);
    assert.deepEqual(cache.peek('d')!.records, [], '모르는 records 는 이어 받는다');
    assert.deepEqual(cache.peek('d')!.refs, []);
    cache.install('d', entry(5, { records: null }), true);
    assert.equal(cache.peek('d')!.records, null, '쓴 저장 작업은 이어 받지 않는다');
    // 같은 차례에 다른 revision(DB 를 다른 사본으로 바꿈)이나 잠금 저장 작업이 앞선 시점을 보면 버린다
    assert.deepEqual(await cache.begin(noConn, 'd', { id: 'h5', seq: 5, at: '다른 때' }, true), { entry: null, fill: true });
    assert.equal(cache.peek('d'), undefined);
    cache.install('d', entry(5), true);
    assert.deepEqual(await cache.begin(noConn, 'd', mark(4), false), { entry: null, fill: true });
    assert.equal(cache.peek('d'), undefined);
    assert.equal(cache.stats.reloads, 2);
  });
});

describe('캐시가 맞을 때의 문장 수(SQLite 에서 잼)', () => {
  /** 노드, 메모, 스티커가 있는 작업(batched-reads.test.ts 의 build 와 같은 모양). 끝에 사람의 아직 공통에 들지 않은 변경을 남긴다. */
  async function build(w: World, rounds: number) {
    const rootNode = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', as: '$r', input: { title: '뿌리' } }])).ids.$r;
    const nodes: string[] = [];
    for (let i = 0; i < rounds; i += 1) {
      const n = ok(await w.apply(w.ai, await w.latest(), [{ op: 'node.add', as: '$n', input: { parent: rootNode, title: `노드 ${i}` } }])).ids.$n;
      nodes.push(n);
      ok(
        await w.apply(w.human, await w.latest(), [
          { op: 'core.memo.add', as: '$m', input: { text: `[노드 ${i}](${n}) 의 메모 ${i}` } },
          { op: 'sticker.add', input: { memo: '$m', node: n } },
        ]),
      );
    }
    ok(await w.apply(w.human, await w.latest(), [{ op: 'node.update', input: { node: nodes[rounds - 1], title: '사람이 고침' } }]));
    return nodes;
  }
  const reads: Record<string, (w: World) => Promise<unknown>> = {
    '화면의 메모함': (w) => w.reads.readMemos(w.human),
    'read_concept(메모 전부)': (w) => w.reads.readConcept(w.ai, null, null, { memos: 'all' }),
    '화면의 read_concept': (w) => w.reads.readConcept(w.human, null, null, { forScreen: true }),
    'read_memos(AI, 50개)': (w) => w.reads.readMemoPage(w.ai, { limit: 50 }),
  };
  const sizes = [4, 12];
  const measured: Array<{ revisions: number; on: Record<string, typeof counted>; off: Record<string, typeof counted>; merge: typeof counted }> = [];

  before(async () => {
    for (const rounds of sizes) {
      const one: (typeof measured)[number] = { revisions: 0, on: {}, off: {}, merge: { ...counted } };
      for (const [mode, options] of [['on', ON], ['off', OFF]] as const) {
        const w = await world('sqlite::memory:', [tree], options);
        const nodes = await build(w, rounds);
        one.revisions = (await w.tx((t) => t.allRevisions())).length;
        // 처음 읽기가 캐시를 채운다
        for (const job of Object.values(reads)) await job(w);
        for (const [name, job] of Object.entries(reads)) one[mode][name] = await statements(() => job(w));
        if (mode === 'on') {
          // 사람의 변경을 합치는 AI 의 작은 고침도 records 전체를 다시 읽지 않는다
          const base = await w.latest();
          one.merge = await statements(async () => assert.ok(ok(await w.apply(w.ai, base, [{ op: 'node.update', input: { node: nodes[0], title: '새 이름' } }])).merged, '사람의 변경을 합친다'));
        }
        await w.storage.close();
      }
      measured.push(one);
    }
  });

  for (const name of Object.keys(reads)) {
    test(name, () => {
      const [small, large] = measured;
      assert.ok(large.revisions >= small.revisions * 2.5, `revision ${small.revisions}개와 ${large.revisions}개`);
      const [a, b] = [small.on[name], large.on[name]];
      for (const x of [a, b]) {
        assert.equal(x.records, 0, 'records 전체를 다시 읽지 않는다');
        assert.equal(x.refs, 0, '참조 색인 전체를 다시 읽지 않는다');
        assert.equal(x.changes, 0, '변경 전체를 다시 읽지 않는다');
      }
      assert.equal(b.all, a.all, `revision ${small.revisions}개에서 ${a.all}문장, ${large.revisions}개에서 ${b.all}문장`);
      assert.ok(a.all < small.off[name].all, `캐시를 끄면 ${small.off[name].all}문장, 켜면 ${a.all}문장`);
      console.log(`${name}: 캐시 끔 ${small.off[name].all}문장(revision ${small.revisions}개), ${large.off[name].all}문장(${large.revisions}개), 켬 ${a.all}문장, ${b.all}문장`);
    });
  }

  test('사람의 변경을 합치는 AI 의 작은 고침', () => {
    for (const m of measured) {
      assert.equal(m.merge.records, 0, 'records 전체를 다시 읽지 않는다');
      assert.equal(m.merge.refs, 0, '참조 색인 전체를 다시 읽지 않는다');
      assert.equal(m.merge.changes, 0, '변경 전체를 다시 읽지 않는다');
    }
    assert.equal(measured[1].merge.all, measured[0].merge.all, `문장 ${measured[0].merge.all}, ${measured[1].merge.all}`);
  });
});
