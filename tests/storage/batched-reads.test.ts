// 여러 revision 과 record 를 한 번에 읽는 저장 작업의 메서드(032 2.2절). 하나씩 읽던 메서드와 결과가 같은지, 저장 작업 안에서
// 기억한 것이 쓰기 뒤에 낡지 않는지, revision 이 늘어도 읽기 한 번의 문장 수가 늘지 않는지 본다.
// 결과 비교는 SQLite 에서 늘 돌고, 서버 DB 는 AIC_TEST_DSN(MySQL 은 AIC_TEST_MYSQL_DSN, SQL Server 는 AIC_TEST_MSSQL_DSN)이 있을 때 이 시험만의 schema 나 데이터베이스에서 돈다. 문장 수는 SQLite 에서 잰다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { OperationFail, OperationOk, RecordId, RevisionId, SwitchOk } from '@aic/protocol';
import { COMMON, Generations, pairKey, Switches, type DocTx, type RevisionRow, type StorageOptions } from '../../packages/core/src/index.ts';
import { ok, runner, world, type World } from '../conformance/helpers.ts';
import { type TestSchema } from './pg-schema.ts';
import { SERVER_DBS } from './server-dbs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));

// 이 파일의 프로세스 안에서만 SQLite 문장을 센다. node --test 는 시험 파일마다 프로세스를 따로 쓴다. 참여자를 id 로 읽는 문장은
// 저장 작업 안에서 참여자마다 한 번이라 revision 수가 아니라 참여자 수를 따르므로 따로 센다.
const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1')) as Record<'get' | 'all' | 'run', (...a: unknown[]) => unknown>;
let counting = false;
let counted = 0;
let byParticipant = 0;
// 작업의 records 전체를 읽은 문장. other 에도 든다
let wholeRecords = 0;
// revision 의 줄(원인과 요약 포함)을 id 로 읽은 문장(revisionRows). other 에도 든다
let revisionsById = 0;
for (const m of ['get', 'all', 'run'] as const) {
  const original = statement[m];
  statement[m] = function (this: { source: string }, ...a: unknown[]) {
    if (counting && /FROM participants WHERE id = \?/.test(this.source)) byParticipant += 1;
    else if (counting) counted += 1;
    if (counting && /FROM records WHERE document = \? ORDER BY id/.test(this.source)) wholeRecords += 1;
    if (counting && /SELECT \* FROM revisions WHERE document = \? AND id IN/.test(this.source)) revisionsById += 1;
    return original.apply(this, a);
  };
}
async function statements(job: () => Promise<unknown>): Promise<{ other: number; participants: number; records: number; revisionRows: number }> {
  counted = 0;
  byParticipant = 0;
  wholeRecords = 0;
  revisionsById = 0;
  counting = true;
  try {
    await job();
  } finally {
    counting = false;
  }
  return { other: counted, participants: byParticipant, records: wholeRecords, revisionRows: revisionsById };
}

// 문장 수를 재는 작업은 캐시 확인(AIC_CACHE_CHECK=1)을 끄고 연다. 확인은 캐시가 메모리에서 답한 것마다 DB 에서도 읽어 견주므로(sql.ts 의
// shadow) 문장이 는다. 되돌리기는 revision 마다 revisionInfo 를 메모리에서 답하므로 확인의 문장이 revision 수를 따라 는다. 확인 밖의 문장은
// 확인을 끈 것과 차례까지 같으므로, 확인을 끄고 재면 AIC_CACHE_CHECK=1 npm test 에서도 보통 코어가 보내는 문장을 지킨다. 캐시를 끄는
// AIC_CACHE=off 는 그대로 따른다.
const measuring: StorageOptions = process.env.AIC_CACHE === 'off' ? {} : { cache: { check: false } };

const latest = (w: World) => w.latest();

/**
 * 노드, 메모, 스티커가 있는 작업. 라운드마다 AI 가 노드를 더하고 사람이 그 노드를 가리키는 메모와 스티커를 붙인다. 세 라운드마다
 * 앞 메모를 지우고(스티커만 남는다) 앞 노드를 지운다(메모가 지워진 대상을 가리킨다). 끝에 사람의 아직 공통에 들지 않은 변경을 남긴다.
 */
async function build(w: World, rounds: number): Promise<{ nodes: string[]; memos: string[] }> {
  const rootNode = ok(await w.apply(w.ai, await latest(w), [{ op: 'node.add', as: '$r', input: { title: '뿌리' } }])).ids.$r;
  const nodes: string[] = [];
  const memos: string[] = [];
  for (let i = 0; i < rounds; i += 1) {
    const n = ok(await w.apply(w.ai, await latest(w), [{ op: 'node.add', as: '$n', input: { parent: rootNode, title: `노드 ${i}` } }])).ids.$n;
    nodes.push(n);
    const m = ok(
      await w.apply(w.human, await latest(w), [
        { op: 'core.memo.add', as: '$m', input: { text: `[노드 ${i}](${n}) 의 메모 ${i}` } },
        { op: 'sticker.add', input: { memo: '$m', node: n } },
      ]),
    ).ids.$m;
    memos.push(m);
    if (i % 3 === 2) {
      // 스티커가 붙은 메모는 그 스티커 목록을 확인으로 넣어야 지워진다
      const warned = (await w.apply(w.human, await latest(w), [{ op: 'core.memo.remove', input: { memo: memos[i - 1] } }])) as { details?: { stickers?: Array<{ id: string }> } };
      const confirm = (warned.details?.stickers ?? []).map((s) => s.id);
      ok(await w.apply(w.human, await latest(w), [{ op: 'core.memo.remove', input: { memo: memos[i - 1], confirm } }]));
      ok(await w.apply(w.ai, await latest(w), [{ op: 'node.remove', input: { node: nodes[i - 2] } }]));
    }
  }
  ok(await w.apply(w.ai, await latest(w), [{ op: 'node.update', input: { node: nodes[1], title: '합치기 앞의 이름' } }]));
  ok(await w.apply(w.human, await latest(w), [{ op: 'node.update', input: { node: nodes[rounds - 1], title: '사람이 고침' } }]));
  return { nodes, memos };
}

/** 예전의 commonChangesAfter. revision 마다 변경을 읽고 변경마다 원래 revision 을 읽는다. */
async function commonChangesOneByOne(tx: DocTx, seq: number) {
  const out: Array<Record<string, unknown>> = [];
  for (const r of await tx.revisionsOf(COMMON, seq)) {
    for (const c of await tx.changesOf(r.id)) {
      const source = c.sourceRevision ? await tx.revision(c.sourceRevision) : null;
      out.push({ ...c, revision: r.id, seq: r.seq, author: source?.participant ?? r.participant });
    }
  }
  return out;
}

const pick = (r: RevisionRow) => ({ id: r.id, seq: r.seq, branch: r.branch, kind: r.kind, participant: r.participant });

/** 한 번에 읽은 결과와 하나씩 읽은 결과를 견준다. */
async function compareAll(t: DocTx) {
  const all = await t.allRevisions();
  assert.ok(all.length > 10, `revision 이 ${all.length}개뿐이다`);
  const branches = [...new Set(all.map((r) => r.branch))];
  assert.ok(branches.length >= 3, '공통, AI, 사람의 갈래가 있다');
  const mid = all[Math.floor(all.length / 2)].seq;
  for (const branch of [...branches, null]) {
    for (const [afterSeq, upToSeq] of [[0, undefined], [mid, undefined], [2, mid], [mid, mid]] as Array<[number, number | undefined]>) {
      const one = branch === null ? await t.allRevisions(afterSeq, upToSeq) : await t.revisionsOf(branch, afterSeq, upToSeq);
      const expected = [];
      for (const r of one) expected.push({ ...r, changes: await t.changesOf(r.id) });
      assert.deepEqual(await t.revisionsWithChanges(branch, afterSeq, upToSeq), expected, `갈래 ${branch ?? '전체'} ${afterSeq} 뒤 ${upToSeq ?? '끝'} 까지`);
    }
  }

  // 없는 id 와 겹친 id 를 섞고, 한 문장의 값 수(100)를 넘겨 여러 문장으로 나뉘게 한다
  const ids: RevisionId[] = [...all.map((r) => r.id), 'h9999', all[0].id, ...Array.from({ length: 120 }, (_, i) => `h${10_000 + i}`)];
  const changes = await t.changesOfRevisions(ids);
  for (const r of all) assert.deepEqual(changes.get(r.id), await t.changesOf(r.id), `${r.id} 의 변경`);
  assert.deepEqual(changes.get('h9999'), []);
  const infos = await t.revisionInfos(ids);
  assert.deepEqual([...infos.keys()].sort(), [...new Set(all.map((r) => r.id))].sort(), '없는 revision 은 결과에 없다');
  for (const r of all) assert.deepEqual(infos.get(r.id), pick(r));
  assert.equal(await t.revisionInfo('h9999'), null);

  // 합침 revision 의 변경마다 원래 revision. changeOfRecord 와 같다
  const pairs: Array<{ revision: RevisionId; record: string }> = [];
  for (const r of all) for (const c of await t.changesOf(r.id)) pairs.push({ revision: r.id, record: c.record });
  pairs.push({ revision: all[1].id, record: '없는 record' });
  const sources = await t.changeSources(pairs);
  for (const p of pairs) {
    const one = await t.changeOfRecord(p.revision, p.record);
    assert.equal(sources.get(pairKey(p.revision, p.record)), one ? (one.sourceRevision ?? null) : undefined, `${p.revision} ${p.record}`);
  }
  assert.ok([...sources.values()].some((s) => s !== null), '합침 revision 이 원래 revision 을 가리킨다');

  // 공통 history 의 변경과 만든 참여자
  for (const seq of [0, mid]) assert.deepEqual(await t.commonChangesAfter(seq), await commonChangesOneByOne(t, seq), `${seq} 뒤의 공통 변경`);
  const someRecords = [...new Set(pairs.map((p) => p.record))].slice(0, 5);
  assert.deepEqual(
    await t.commonChangesAfter(0, [...someRecords, '없는 record']),
    (await t.commonChangesAfter(0)).filter((c) => someRecords.includes(c.record)),
  );

  // 참조 색인
  const records = [...new Set(pairs.map((p) => p.record))];
  const refsTo = await t.refsToTargets([...records, '없는 record']);
  for (const id of records) assert.deepEqual(refsTo.get(id), await t.refsToTarget(id), `${id} 을 가리키는 것`);
  assert.deepEqual(refsTo.get('없는 record'), []);
  assert.ok([...refsTo.values()].some((l) => l.length > 0), '가리키는 참조가 있다');
  const refsFrom = await t.refsFromRecordsAt(pairs);
  for (const p of pairs) assert.deepEqual(refsFrom.get(pairKey(p.revision, p.record)), await t.refsFromRecordAt(p.revision, p.record));
  const types = await t.lastTypesOf([...records, '없는 record']);
  for (const id of records) assert.equal(types.get(id) ?? null, await t.lastTypeOf(id));
  assert.equal(types.has('없는 record'), false);
}

const targets: Array<{ name: string; dsn: () => Promise<string>; skip?: string; rounds: number }> = [];
const schemas: TestSchema[] = [];
targets.push({ name: 'SQLite', dsn: async () => 'sqlite::memory:', rounds: 6 });
for (const db of SERVER_DBS) {
  let schema: TestSchema | null = null;
  targets.push({
    name: `서버 DB(${db.name})`,
    dsn: async () => {
      if (!schema) schemas.push((schema = await db.fresh()));
      return schema.dsn;
    },
    rounds: 3,
    ...(db.skip ? { skip: db.skip } : {}),
  });
}
after(async () => {
  for (const s of schemas) await s.drop();
});

for (const target of targets) {
  describe(`여러 개를 한 번에 읽기: ${target.name}`, { skip: target.skip }, () => {
    let w: World;
    before(async () => {
      w = await world(await target.dsn(), [tree]);
      await build(w, target.rounds);
    });
    after(async () => {
      await w?.storage.close();
    });

    test('한 번에 읽은 revision, 변경, 원래 revision, 공통 변경, 참조 색인이 하나씩 읽은 것과 같다', async () => {
      await w.tx(compareAll);
    });

    test('id 로 읽은 revision 의 줄은 처음 읽을 때(DB)와 저장 작업 안에서 이미 읽은 뒤(기억)가 같고 하나씩 읽은 것과 같다', async () => {
      const ids = (await w.tx((t) => t.allRevisions())).map((r) => r.id);
      // 없는 id 와 겹친 id 를 섞는다
      const asked = [...ids.slice().reverse(), 'h9999', ids[0]];
      const one = await w.tx(async (t) => {
        const out = new Map<RevisionId, RevisionRow>();
        for (const id of ids) out.set(id, (await t.revision(id))!);
        return out;
      });
      assert.deepEqual(await w.tx((t) => t.revisionRows(asked)), one, '처음 읽을 때');
      assert.deepEqual(
        await w.tx(async (t) => {
          await t.allRevisions();
          return t.revisionRows(asked);
        }),
        one,
        'allRevisions 로 읽은 뒤',
      );
      // 받은 객체를 고쳐도 다음 읽기에 남지 않는다
      await w.tx(async (t) => {
        const first = (await t.revisionRows([w.first])).get(w.first)!;
        first.summary = '바뀐 요약';
        first.parents.push('h9999');
        assert.deepEqual((await t.revisionRows([w.first])).get(w.first), one.get(w.first));
      });
    });

    test('저장 작업 안에서 기억한 records 와 참여자는 쓰면 쓴 것이 보이고, 받은 객체를 고쳐도 다음 읽기에 남지 않는다', async () => {
      await assert.rejects(
        w.tx(async (t) => {
          const before = await t.commonRecords();
          before[0].content = { 고침: true };
          assert.notDeepEqual((await t.commonRecords())[0].content, { 고침: true }, '받은 객체를 고쳐도 남지 않는다');
          await t.putCommonRecord({ id: 'zz-new', type: 'node', owner: null, content: { a: 1 }, rev: 'h1' });
          assert.deepEqual((await t.commonRecords()).find((r) => r.id === 'zz-new')?.content, { a: 1 }, '쓴 것이 보인다');
          await t.deleteCommonRecord('zz-new');
          assert.equal((await t.commonRecords()).some((r) => r.id === 'zz-new'), false, '지운 것은 없다');
          const p = (await t.participant(w.human.participant))!;
          p.name = '바뀐 이름';
          assert.notEqual((await t.participant(w.human.participant))!.name, '바뀐 이름');
          const info = (await t.revisionInfo(w.first))!;
          info.branch = '바뀐 갈래';
          assert.equal((await t.revisionInfo(w.first))!.branch, COMMON);
          throw new Error('버린다');
        }),
        /버린다/,
      );
      // 버린 저장 작업의 쓰기는 남지 않는다
      assert.equal(await w.tx(async (t) => (await t.commonRecords()).some((r) => r.id === 'zz-new')), false);
    });

    test('끝난 저장 작업에서는 기억한 것도 읽지 못한다', async () => {
      let kept!: DocTx;
      await w.tx(async (t) => {
        kept = t;
        await t.commonRecords();
        await t.participant(w.ai.participant);
        await t.revisionInfo(w.first);
        await t.revisionRows([w.first]);
      });
      await assert.rejects(kept.commonRecords(), /has already ended/);
      await assert.rejects(kept.participant(w.ai.participant), /has already ended/);
      await assert.rejects(kept.revisionInfo(w.first), /has already ended/);
      await assert.rejects(kept.revisionRows([w.first]), /has already ended/);
    });

    test('종류마다 읽은 records 는 전체에서 거른 것과 같고 쓰면 새로 읽는다. 읽기 전용 저장 작업은 같은 것을 읽고 쓰기는 거절한다', async () => {
      const ofType = (t: DocTx, type: string) => t.commonRecordsOfType(type);
      const filtered = async (t: DocTx, type: string) => (await t.commonRecords()).filter((r) => r.type === type);
      for (const type of ['instance', 'node', 'memo', '없는 종류']) {
        // 전체를 읽기 전(그 종류만 묻는다)과 읽은 뒤(전체에서 거른다)가 같다
        await w.tx(async (t) => assert.deepEqual(await ofType(t, type), await filtered(t, type), type));
        await w.tx(async (t) => {
          const all = await filtered(t, type);
          assert.deepEqual(await ofType(t, type), all, `${type}, 전체를 읽은 뒤`);
        });
        assert.deepEqual(await w.storage.transaction(w.documentId, (t) => ofType(t, type), { readOnly: true }), await w.tx((t) => filtered(t, type)), `${type}, 읽기 전용`);
      }
      assert.ok((await w.tx((t) => ofType(t, 'node'))).length > 1, '노드가 여럿이다');
      await assert.rejects(
        w.tx(async (t) => {
          const before = await ofType(t, 'node');
          before[0].content = { 고침: true };
          assert.notDeepEqual((await ofType(t, 'node'))[0].content, { 고침: true }, '받은 객체를 고쳐도 남지 않는다');
          await t.putCommonRecord({ id: 'zz-new', type: 'node', owner: null, content: { a: 1 }, rev: 'h1' });
          assert.deepEqual((await ofType(t, 'node')).find((r) => r.id === 'zz-new')?.content, { a: 1 }, '쓴 뒤에는 새로 읽는다');
          await t.deleteCommonRecord('zz-new');
          assert.equal((await ofType(t, 'node')).some((r) => r.id === 'zz-new'), false, '지운 뒤에도 새로 읽는다');
          throw new Error('버린다');
        }),
        /버린다/,
      );
      // 읽기 전용 저장 작업은 쓰기 문장을 보내기 전에 거절한다. 거절된 저장 작업은 아무것도 남기지 않는다
      const writes: Array<(t: DocTx) => Promise<unknown>> = [
        (t) => t.putCommonRecord({ id: 'zz-ro', type: 'node', owner: null, content: {}, rev: 'h1' }),
        (t) => t.nextId('n'),
        (t) => t.setBranchEnd(w.ai.participant, w.first),
      ];
      for (const write of writes) {
        await assert.rejects(w.storage.transaction(w.documentId, write, { readOnly: true }), /A read-only storage transaction of work \S+ does not write/);
      }
      assert.equal(await w.tx(async (t) => (await t.commonRecords()).some((r) => r.id === 'zz-ro')), false);
    });

    test('id 로 읽은 records 는 전체에서 거른 것과 같고 차례도 같다. 한 문장의 값 수를 넘겨 나뉘어도 같다', async () => {
      const all = await w.tx((t) => t.commonRecords());
      // 서버 DB 는 라운드가 적어 records 가 열 개쯤이다. 없는 id 를 150개 끼우므로 그래도 여러 문장으로 나뉜다
      assert.ok(all.length >= 4, `records 가 ${all.length}개뿐이다`);
      const ids = all.map((r) => r.id);
      const half = Math.floor(ids.length / 2);
      // 앞 절반과 뒤 절반 사이에 없는 id 를 끼워 여러 문장으로 나뉘게 하고, 거꾸로 주고 겹친 id 도 섞는다
      const asked = [...ids.slice(half).reverse(), ...Array.from({ length: 150 }, (_, i) => `없는 record ${i}`), ...ids.slice(0, half), ids[0], ids[ids.length - 1]];
      const some = [ids[ids.length - 1], '없는 record', ids[1]];
      const expected = (want: string[]) => all.filter((r) => want.includes(r.id));
      // 전체를 읽기 전(그 id 만 묻는다)과 읽은 뒤(기억에서 거른다)가 같다
      assert.deepEqual(await w.tx((t) => t.commonRecordsByIds(asked)), all);
      assert.deepEqual(await w.tx((t) => t.commonRecordsByIds(some)), expected(some));
      assert.deepEqual(await w.tx((t) => t.commonRecordsByIds([])), []);
      await w.tx(async (t) => {
        await t.commonRecords();
        assert.deepEqual(await t.commonRecordsByIds(asked), all, '전체를 읽은 뒤');
        assert.deepEqual(await t.commonRecordsByIds(some), expected(some), '전체를 읽은 뒤');
      });
      assert.deepEqual(await w.storage.transaction(w.documentId, (t) => t.commonRecordsByIds(some), { readOnly: true }), expected(some), '읽기 전용');
    });

    test('기억한 records 는 쓰면 다시 읽지 않고 쓴 줄로 고친다. 고친 기억은 새로 읽은 것과 차례까지 같다', async () => {
      const original = await w.tx((t) => t.commonRecords());
      const [replaced, removed, retyped] = [original[1], original[2], original[3]];
      // 바이트 차례(두 DB 의 ORDER BY id)와 UTF-16 차례가 다른 id 를 섞는다. U+FFFD 는 UTF-8 로 EF BF BD 이고 😀 는 F0 9F 98 80 이라 바이트로는
      // U+FFFD 가 앞이고, UTF-16 으로는 😀(D83D DE00)가 앞이다
      const added = ['zz-😀', 'zz-\uFFFD', 'zz-가', '0-맨 앞', `${replaced.id}-뒤`, 'zz'];
      const memo = await w.tx(async (t) => {
        await t.commonRecords();
        for (const [i, id] of added.entries()) await t.putCommonRecord({ id, type: 'node', owner: null, content: { 차례: i }, rev: w.first });
        await t.putCommonRecord({ ...replaced, content: { 바꿈: true }, rev: w.first });
        await t.putCommonRecord({ ...retyped, type: '바뀐 종류' });
        await t.deleteCommonRecord(removed.id);
        await t.deleteCommonRecord('없는 record');
        await t.putCommonRecord({ id: 'zz', type: 'node', owner: null, content: { 다시: true }, rev: w.first });
        return { all: await t.commonRecords(), nodes: await t.commonRecordsOfType('node'), retyped: await t.commonRecordsOfType('바뀐 종류'), some: await t.commonRecordsByIds(['zz', removed.id, replaced.id]) };
      });
      try {
        const fresh = await w.tx(async (t) => ({
          all: await t.commonRecords(),
          nodes: await t.commonRecordsOfType('node'),
          retyped: await t.commonRecordsOfType('바뀐 종류'),
          some: await t.commonRecordsByIds(['zz', removed.id, replaced.id]),
        }));
        assert.deepEqual(memo, fresh);
        const order = fresh.all.map((r) => r.id).filter((id) => added.includes(id));
        assert.deepEqual(order, [...added].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
        assert.ok(order.indexOf('zz-\uFFFD') < order.indexOf('zz-😀'), `바이트 차례다: ${order.join(', ')}`);
        assert.deepEqual(fresh.all.find((r) => r.id === 'zz')?.content, { 다시: true });
        assert.equal(fresh.all.some((r) => r.id === removed.id), false);
      } finally {
        await w.tx(async (t) => {
          for (const id of added) await t.deleteCommonRecord(id);
          for (const r of [replaced, removed, retyped]) await t.putCommonRecord(r);
        });
      }
      assert.deepEqual(await w.tx((t) => t.commonRecords()), original, '되돌렸다');
    });
  });
}

describe('읽기 한 번의 문장 수는 revision 수와 함께 늘지 않는다(SQLite 에서 잼)', () => {
  // 앞 작업과 revision 이 세 배인 작업에서 같은 읽기를 하고 문장 수를 견준다
  const reads: Record<string, (w: World, built: { nodes: string[]; memos: string[] }) => Promise<unknown>> = {
    'read_concept(메모 전부)': (w) => w.reads.readConcept(w.ai, null, null, { memos: 'all' }),
    '화면의 read_concept': (w) => w.reads.readConcept(w.human, null, null, { forScreen: true }),
    '화면의 메모함': (w) => w.reads.readMemos(w.human),
    '메모 찾기': (w) => w.reads.readMemoPage(w.ai, { query: '메모' }),
    'read_changes(처음부터)': (w) => w.reads.readChanges(w.ai, null),
    // 공통 revision 이면 참여자의 갈래를 다시 쌓지 않으므로 가운데쯤의 참여자 revision 을 읽는다
    'read_history(가운데의 참여자 revision)': async (w) => {
      const all = await w.tx((t) => t.allRevisions());
      return w.reads.readHistory(w.ai, all.slice(Math.floor(all.length / 2)).find((r) => r.branch !== COMMON)!.id);
    },
    'aic watch 의 기다림': (w) => w.reads.readWaiting(w.ai),
    'history 다시 만들기': (w) => w.rebuild(),
    // 사람이 쓴 메모와 스티커까지 되돌리므로 사람의 선택을 요구하며 거절된다. 거절 전에 바뀌는 record 마다 칸의 주인을 찾는다
    'AI 의 되돌리기(처음 노드가 생긴 때로)': async (w) => {
      const all = await w.tx((t) => t.allRevisions());
      const r = await w.engine.restore(w.ai, { requestId: 'restore-count', base: await latest(w), to: all[2].id });
      assert.equal(r.ok === false && r.reason, 'human_change_discarded', JSON.stringify(r));
    },
    'AI 의 작은 조작(사람 변경 합침)': async (w, built) => ok(await w.apply(w.ai, await latest(w), [{ op: 'node.update', input: { node: built.nodes[1], title: '새 이름' } }])),
  };
  const counts: Array<{ revisions: number; reads: Record<string, { other: number; participants: number }> }> = [];
  const sizes = [4, 12];

  // 사람의 아직 공통에 들지 않은 변경이 라운드 수만큼 쌓인 뒤의 읽기. 합치지 않고 읽기만 한다
  const pendingReads: Record<string, (w: World) => Promise<unknown>> = {
    '아직 공통에 들지 않은 변경이 많을 때의 read_concept': (w) => w.reads.readConcept(w.ai, null, null, { memos: 'all' }),
    '아직 공통에 들지 않은 변경이 많을 때의 기다림': (w) => w.reads.readWaiting(w.ai),
    '아직 공통에 들지 않은 변경이 많을 때의 read_changes': (w) => w.reads.readChanges(w.ai, null),
  };

  before(async () => {
    for (const rounds of sizes) {
      const w = await world('sqlite::memory:', [tree], measuring);
      const built = await build(w, rounds);
      const out: (typeof counts)[number] = { revisions: (await w.tx((t) => t.allRevisions())).length, reads: {} };
      for (const [name, job] of Object.entries(reads)) out.reads[name] = await statements(() => job(w, built));
      for (let i = 0; i < rounds; i += 1) ok(await w.apply(w.human, await latest(w), [{ op: 'node.update', input: { node: built.nodes[1], title: `사람의 고침 ${i}` } }]));
      for (const [name, job] of Object.entries(pendingReads)) out.reads[name] = await statements(() => job(w));
      counts.push(out);
      await w.storage.close();
    }
  });

  for (const name of [...Object.keys(reads), ...Object.keys(pendingReads)]) {
    test(name, () => {
      const [small, large] = counts;
      assert.ok(large.revisions >= small.revisions * 2.5, `revision ${small.revisions}개와 ${large.revisions}개`);
      const [a, b] = [small.reads[name], large.reads[name]];
      assert.equal(b.other, a.other, `revision ${small.revisions}개에서 ${a.other}문장, ${large.revisions}개에서 ${b.other}문장`);
      // 참여자는 사람과 AI 둘이다
      assert.ok(a.participants <= 2 && b.participants <= 2, `참여자를 id 로 읽은 문장 ${a.participants}, ${b.participants}`);
    });
  }
});

describe('합칠 것이 없는 쓰기 요청은 records 전체를 읽지 않고, 합쳐도 한 번만 읽는다(SQLite 에서 잼)', () => {
  // 옮기기 제안, 취소, AI 의 동의(옮김), 그만 기다리기는 바꾸는 record 가 없다. 합칠 것이 없으면 records 전체(큰 작업은 1MB 가 넘는다)를 읽지 않고,
  // 합치면 합치기 검사에 한 번 읽은 것을 쓴 뒤에도 그대로 쓴다(032 2.2절, 22절 8번). 캐시를 켜면 저장 작업 사이에도 records 를 기억해 합칠 때도
  // 읽지 않으므로(cache.test.ts), 캐시를 끈 코어의 저장 작업 하나 안의 약속을 여기서 본다.
  let w: World;
  let sw: Switches;
  let first: RecordId;
  let second: RecordId;
  before(async () => {
    w = await world('sqlite::memory:', [tree], { cache: false });
    await build(w, 4);
    sw = new Switches(w.engine);
    first = await w.tx((t) => w.engine.editing(t));
    // AI 의 인스턴스 더하기가 사람의 아직 공통에 들지 않은 변경을 합친다. 그 뒤에는 누구의 남은 변경도 없다
    second = (ok(await w.engine.addInstance(w.ai, { requestId: 'nm-add', base: await latest(w), package: 'aic.tree', title: '둘째' })) as OperationOk & { instance: RecordId }).instance;
  });
  after(async () => {
    await w?.storage.close();
  });
  const done = (r: SwitchOk | OperationFail): SwitchOk => {
    assert.equal(r.ok, true, JSON.stringify(r));
    return r as SwitchOk;
  };

  test('합칠 것이 없는 합치기는 아무것도 쓰지 않고 records 와 요청자의 상태를 읽지 않으며, 합친 것 없음과 열린 부딪힘을 돌려준다', async () => {
    const calls: string[] = [];
    const out = await w.tx(async (t) => {
      const watched = new Proxy(t, {
        get(target, prop) {
          const v = Reflect.get(target, prop, target) as unknown;
          if (typeof v !== 'function') return v;
          return (...a: unknown[]) => {
            calls.push(String(prop));
            return (v as (...x: unknown[]) => unknown).apply(target, a);
          };
        },
      });
      const merged = await w.engine.merge.mergeUpTo(watched, w.human.participant, (await t.latestRevision())!);
      return { merged, conflicts: await t.openConflicts() };
    });
    assert.deepEqual(out.merged, { applied: [], conflicts: out.conflicts, notices: [], records: [], heldFrom: undefined });
    assert.deepEqual(calls.filter((c) => /^(insert|put|delete|set|replace|resolve|update|next|save|note)/.test(c)), [], '쓰지 않는다');
    for (const read of ['commonRecords', 'commonRecordsByIds', 'overlay']) assert.equal(calls.includes(read), false, `${read} 를 읽지 않는다: ${calls.join(', ')}`);
  });

  test('사람의 옮기기, 취소, 사람의 동의, AI 의 동의, 그만 기다리기', async () => {
    const records: Record<string, number> = {};
    const measure = async (name: string, job: () => Promise<SwitchOk | OperationFail>): Promise<SwitchOk> => {
      let out!: SwitchOk | OperationFail;
      records[name] = (await statements(async () => (out = await job()))).records;
      return done(out);
    };
    const humanMemo = async (text: string) => ok(await w.apply(w.human, await latest(w), [{ op: 'core.memo.add', input: { text } }]));
    let base = await latest(w);
    // 사람의 옮기기는 AI 의 확인 없이 그 요청에서 옮긴다
    let p = await measure('사람의 옮기기(옮김)', () => sw.propose(w.human, { requestId: 'nm-1', base, to: second }));
    assert.equal(p.switched, true);
    assert.equal(p.merged, null);
    base = await latest(w);
    p = done(await sw.propose(w.ai, { requestId: 'nm-2', base, to: first }));
    base = await latest(w);
    await measure('취소', () => sw.act(w.human, { requestId: 'nm-3', base, proposal: p.proposal.id, action: 'cancel' }));
    // AI 의 제안 뒤 사람이 메모를 쓰고 동의하면 AI 의 확인을 기다리지 않고 옮긴다. 메모는 사람의 몫으로 남아 합치지 않는다
    base = await latest(w);
    p = done(await sw.propose(w.ai, { requestId: 'nm-4', base, to: first }));
    await humanMemo('사람의 메모 1');
    base = await latest(w);
    const agreed = await measure('사람의 동의(옮김)', () => sw.act(w.human, { requestId: 'nm-5', base, proposal: p.proposal.id, action: 'agree' }));
    assert.equal(agreed.switched, true);
    assert.equal(agreed.switch?.pendingHuman.length, 1);
    // AI 가 반대한 제안에 사람이 동의하면 AI 의 답을 기다리고, AI 의 받아들임이 그 사이의 메모를 합치고 옮긴다
    base = await latest(w);
    p = done(await sw.propose(w.ai, { requestId: 'nm-6', base, to: second }));
    assert.equal(done(await sw.answer(w.ai, { requestId: 'nm-7', base: await latest(w), proposal: p.proposal.id, accept: false })).proposal.status, 'waiting_ai');
    assert.equal(done(await sw.act(w.human, { requestId: 'nm-8', base: await latest(w), proposal: p.proposal.id, action: 'agree' })).proposal.status, 'waiting_ai');
    await humanMemo('사람의 메모 2');
    base = await latest(w);
    const answered = await measure('합치는 AI 의 동의(옮김)', () => sw.answer(w.ai, { requestId: 'nm-9', base, proposal: p.proposal.id, accept: true }));
    assert.equal(answered.switched, true);
    assert.ok(answered.merged?.revision, '합쳤다');
    // AI 가 옮긴 뒤 남긴 변경을 사람의 옮기기가 합친다
    ok(await w.apply(w.ai, await latest(w), [{ op: 'core.memo.add', input: { text: 'AI 의 메모' } }]));
    base = await latest(w);
    p = await measure('합치는 사람의 옮기기(옮김)', () => sw.propose(w.human, { requestId: 'nm-10', base, to: first }));
    assert.equal(p.switched, true);
    assert.ok(p.merged?.revision, '합쳤다');
    // 그만 기다리기는 반대한 AI 를 기다리지 않고, 사람의 메모를 남긴 채 옮긴다
    base = await latest(w);
    p = done(await sw.propose(w.ai, { requestId: 'nm-11', base, to: second }));
    done(await sw.answer(w.ai, { requestId: 'nm-12', base: await latest(w), proposal: p.proposal.id, accept: false }));
    await humanMemo('사람의 메모 3');
    base = await latest(w);
    const stopped = await measure('그만 기다리기(옮김)', () => sw.act(w.human, { requestId: 'nm-13', base, proposal: p.proposal.id, action: 'stop_waiting' }));
    assert.equal(stopped.switched, true);
    assert.equal(stopped.switch?.pendingHuman.length, 1);
    assert.deepEqual(records, {
      '사람의 옮기기(옮김)': 0,
      취소: 0,
      '사람의 동의(옮김)': 0,
      '합치는 AI 의 동의(옮김)': 1,
      '합치는 사람의 옮기기(옮김)': 1,
      '그만 기다리기(옮김)': 0,
    });
    assert.deepEqual(await w.rebuild(), { ok: true, differences: [] });
  });
});

describe('aic watch 의 읽기 한 번은 history 가 늘어도 문장 수가 같고 records 전체를 읽지 않는다(SQLite 에서 잼)', () => {
  // 둘째 인스턴스를 더하고 AI 가 옮기기를 제안한 뒤, 사람이 아직 공통에 들지 않은 변경을 남긴다. 그 제안을 옛 코어가 남긴 것처럼
  // AI 의 확인을 기다리는 상태로 바꾼다(지금 코어는 사람의 동의로 바로 옮긴다, rawdev 2026-11-22). watch 는 /waiting 하나(readWatch)로
  // 제안, 답의 재료, 사람의 선택을 읽는다(032 22절 7번). 화면의 위쪽 줄(/instances)도 인스턴스 record 만 읽는다.
  type Counts = Awaited<ReturnType<typeof statements>>;
  const measured: Array<{ revisions: number; watch: Counts; instances: Counts; pending: number }> = [];
  const sizes = [4, 12];

  before(async () => {
    for (const rounds of sizes) {
      const w = await world('sqlite::memory:', [tree], measuring);
      const built = await build(w, rounds);
      const gens = new Generations(w.engine, w.reads);
      const added = ok(await w.engine.addInstance(w.ai, { requestId: `watch-add-${rounds}`, base: await latest(w), package: 'aic.tree', title: '둘째' })) as OperationOk & { instance: RecordId };
      const sw = new Switches(w.engine);
      const p = await sw.propose(w.ai, { requestId: `watch-propose-${rounds}`, base: await latest(w), to: added.instance });
      assert.ok(p.ok, JSON.stringify(p));
      for (let i = 0; i < rounds; i += 1) ok(await w.apply(w.human, await latest(w), [{ op: 'node.update', input: { node: built.nodes[1], title: `사람의 고침 ${i}` } }]));
      // 옛 코어의 동의를 흉내 내어 저장소의 제안을 waiting_ai 로 바꾼다
      const seen = await latest(w);
      await w.tx(async (t) => {
        const row = (await t.switchProposal(p.proposal.id))!;
        const at = new Date().toISOString();
        await t.updateSwitchProposal({ ...row, status: 'waiting_ai', humanAnswer: { participant: w.human.participant, base: seen, at } }, { action: 'agree', participant: w.human.participant, at });
      });

      // 따로 읽던 것(/instances 의 제안, /waiting 의 답의 재료와 선택)과 같다
      const read = await gens.readWatch(w.ai);
      assert.equal(read.proposal?.id, p.proposal.id);
      assert.equal(read.proposal?.toTitle, '둘째');
      assert.deepEqual(read.proposal, (await w.reads.readInstances(w.ai)).proposal);
      const { proposal: _proposal, selection, ...waiting } = read;
      assert.deepEqual(waiting, await w.reads.readWaiting(w.ai));
      assert.deepEqual(selection, await gens.humanCurrentSelection(w.ai));
      assert.ok(waiting.pending.length + waiting.more >= rounds, `사람의 아직 공통에 들지 않은 변경 ${waiting.pending.length + waiting.more}개`);

      measured.push({
        revisions: (await w.tx((t) => t.allRevisions())).length,
        watch: await statements(() => gens.readWatch(w.ai)),
        instances: await statements(() => w.reads.readInstances(w.human)),
        pending: waiting.pending.length + waiting.more,
      });
      await w.storage.close();
    }
  });

  for (const name of ['watch', 'instances'] as const) {
    test(name === 'watch' ? 'aic watch 의 읽기(readWatch)' : '화면의 위쪽 줄(readInstances)', () => {
      const [small, large] = measured;
      assert.ok(large.revisions >= small.revisions * 2.5, `revision ${small.revisions}개와 ${large.revisions}개`);
      assert.ok(large.pending > small.pending, `아직 공통에 들지 않은 변경 ${small.pending}개와 ${large.pending}개`);
      const [a, b] = [small[name], large[name]];
      assert.equal(b.other, a.other, `revision ${small.revisions}개에서 ${a.other}문장, ${large.revisions}개에서 ${b.other}문장`);
      assert.equal(a.records + b.records, 0, 'records 전체를 읽지 않는다');
      assert.ok(a.participants <= 2 && b.participants <= 2, `참여자를 id 로 읽은 문장 ${a.participants}, ${b.participants}`);
      if (name === 'watch') assert.ok(a.other <= 10, `읽기 한 번이 ${a.other}문장이다`);
    });
  }
});

describe('저장 작업 안에서 이미 읽은 revision 의 줄은 id 로 다시 묻지 않는다(SQLite 에서 잼)', () => {
  // read_changes 는 보여 줄 revision 을 allRevisions 로 읽은 뒤, 사람이 바꾼 revision 의 원인을 중개기의 바깥 표시(relay-marks.ts 의
  // relayCauses)로 다시 본다. 그 원인을 revisionRows 로 다시 물으면 원격 DB 에서 왕복이 하나 는다(round-trips.test.ts 의 read_changes 한도 4).
  test('사람의 변경이 있는 read_changes 는 revision 을 id 로 다시 읽지 않는다. 처음 보는 revision 은 한 문장으로 읽는다', async () => {
    const w = await world('sqlite::memory:', [tree], measuring);
    try {
      await build(w, 4);
      let read!: Awaited<ReturnType<typeof w.reads.readChanges>>;
      const counts = await statements(async () => (read = await w.reads.readChanges(w.ai, null)));
      assert.ok(read.newChanges.some((c) => c.participant === w.human.participant), '사람의 변경이 있어 바깥 표시를 보려고 그 원인을 읽는다');
      assert.equal(counts.revisionRows, 0, `revision 을 id 로 읽은 문장 ${counts.revisionRows}`);

      const ids = (await w.tx((t) => t.allRevisions())).map((r) => r.id);
      assert.ok(ids.length < 100, `revision 이 ${ids.length}개다`);
      await w.tx(async (t) => {
        assert.equal((await statements(() => t.revisionRows(ids))).revisionRows, 1, '처음 보는 revision 은 한 문장으로 읽는다');
        assert.equal((await statements(() => t.revisionRows(ids))).other, 0, '읽은 revision 은 다시 묻지 않는다');
      });
    } finally {
      await w.storage.close();
    }
  });
});
