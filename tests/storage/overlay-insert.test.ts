// overlay 를 다시 만들 때(replaceOverlay) 여러 줄을 INSERT 하나로 넣는다(sql.ts 의 INSERT_ROWS). 줄마다 INSERT 하던 예전 구현을 이 시험에 그대로
// 두고 SqlDocTx 의 메서드를 잠시 바꿔 같은 저장소에 넣은 뒤, DB 의 줄, 캐시의 줄, 읽은 overlay 가 예전과 같은지 본다. 줄 수는 0, 1, 묶음 하나의
// 앞뒤(127, 128, 129)와 수백 개다. 캐시 확인(CacheOptions.check)을 켜서 캐시가 답한 overlay 를 DB 에서 다시 읽어 견준다. SQLite 에서 늘 돌고, 서버
// DB 는 AIC_TEST_DSN(MySQL 은 AIC_TEST_MYSQL_DSN, SQL Server 는 AIC_TEST_MSSQL_DSN)이 있을 때 이 시험만의 schema 나 데이터베이스에서 돈다. 문장 수와 문장 글의 가짓수는 SQLite 에서 잰다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type { OverlayRow, Storage } from '../../packages/core/src/index.ts';
import { cacheOf } from '../../packages/core/src/store/cache.ts';
import { SqlDocTx, byteOrder, type Row } from '../../packages/core/src/store/sql.ts';
import { world, type World } from '../conformance/helpers.ts';
import { type TestSchema } from './pg-schema.ts';
import { SERVER_DBS } from './server-dbs.ts';

// 이 파일의 프로세스 안에서만 SQLite 의 overlays 문장을 센다(node --test 는 시험 파일마다 프로세스를 따로 쓴다)
const statement = Object.getPrototypeOf(new Database(':memory:').prepare('SELECT 1')) as Record<'get' | 'all' | 'run', (...a: unknown[]) => unknown>;
let counting = false;
let counted = 0;
const insertTexts = new Set<string>();
for (const m of ['get', 'all', 'run'] as const) {
  const original = statement[m];
  statement[m] = function (this: { source: string }, ...a: unknown[]) {
    if (counting && /^(INSERT INTO|DELETE FROM) overlays /.test(this.source)) {
      counted += 1;
      if (this.source.startsWith('INSERT')) insertTexts.add(this.source);
    }
    return original.apply(this, a);
  };
}

const text = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

/** 예전의 replaceOverlay(줄마다 INSERT 하나). 캐시를 고치는 것까지 그대로다. */
async function oldReplaceOverlay(
  this: { documentId: string; cache: unknown; wrote: boolean; overlayRows: Map<string, Row[]>; run(sql: string, ...args: unknown[]): Promise<number> },
  participant: string,
  rows: OverlayRow[],
): Promise<void> {
  await this.run('DELETE FROM overlays WHERE document = ? AND participant = ?', this.documentId, participant);
  for (const r of rows) {
    await this.run('INSERT INTO overlays (document, participant, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?, ?)', this.documentId, participant, r.id, r.type, r.owner, text(r.content), r.rev);
  }
  this.wrote = true;
  if (this.cache) {
    const kept = rows.map((r): Row => ({ document: this.documentId, participant, id: r.id, type: r.type, owner: r.owner ?? null, content: text(r.content), rev: r.rev }));
    this.overlayRows.set(participant, kept.sort((a, b) => byteOrder(a.id as string, b.id as string)));
  }
}

async function withOldReplace<T>(job: () => Promise<T>): Promise<T> {
  const proto = SqlDocTx.prototype as unknown as { replaceOverlay: unknown };
  const current = proto.replaceOverlay;
  proto.replaceOverlay = oldReplaceOverlay;
  try {
    return await job();
  } finally {
    proto.replaceOverlay = current;
  }
}

/**
 * overlay 줄 n 개. 넣는 차례와 id 의 차례가 다르고, 바이트 차례가 JS 의 < 와 다른 글자(U+E000 과 BMP 밖의 글자)를 섞는다. 지운 record(content
 * null)와 owner 가 없는 줄도 든다.
 */
function overlayRows(n: number, tag: string): OverlayRow[] {
  const heads = ['n', '가', '', '\u{1F600}'];
  return Array.from({ length: n }, (_, i) => ({
    id: `${heads[i % heads.length]}${n - i}`,
    type: i % 2 === 0 ? 'node' : 'memo',
    owner: i % 5 === 0 ? null : 'p1',
    content: i % 7 === 3 ? null : { text: `${tag} 줄 ${i}`, n: i, nested: { list: [i, '한글', null] } },
    rev: `h${1000 + i}`,
  }));
}

/** 저장소의 overlays 표에서 그 참여자의 줄. 칸 이름을 열쇠로 하고 id 의 바이트 차례로 둔다. participant 칸은 비교하려고 지운다. */
async function dbRows(storage: Storage, participant: string): Promise<Row[]> {
  const out: Row[] = [];
  await storage.exportTables(async (b) => {
    if (b.table !== 'overlays') return;
    for (const values of b.rows) {
      const row: Row = Object.fromEntries(b.columns.map((c, i) => [c, values[i]]));
      if (row.participant === participant) out.push(row);
    }
  });
  return out.sort((a, b) => byteOrder(a.id as string, b.id as string)).map(({ participant: _p, ...rest }) => rest);
}

/** 캐시에 든 그 참여자의 줄. participant 칸은 비교하려고 지운다. */
function cachedRows(w: World, participant: string): Row[] | undefined {
  return cacheOf(w.storage)
    ?.peek(w.documentId)
    ?.overlays.get(participant)
    ?.map(({ participant: _p, ...rest }) => rest);
}

/** 다시 만들기 전에 다른 줄이 있게 한 뒤 rows 로 다시 만들고, 같은 저장 작업 안에서 읽은 overlay 를 돌려준다. */
async function rebuild(w: World, participant: string, rows: OverlayRow[]): Promise<OverlayRow[]> {
  await w.tx((t) => t.replaceOverlay(participant, overlayRows(5, '앞')));
  return w.tx(async (t) => {
    await t.replaceOverlay(participant, rows);
    return t.overlay(participant);
  });
}

const targets: Array<{ name: string; dsn: () => Promise<string>; counts: number[]; skip?: string }> = [];
const schemas: TestSchema[] = [];
targets.push({ name: 'SQLite', dsn: async () => 'sqlite::memory:', counts: [0, 1, 2, 63, 64, 127, 128, 129, 255, 256, 257, 300, 1000] });
for (const db of SERVER_DBS) {
  let schema: TestSchema | null = null;
  targets.push({
    name: `서버 DB(${db.name})`,
    dsn: async () => {
      if (!schema) schemas.push((schema = await db.fresh()));
      return schema.dsn;
    },
    // 예전 구현은 줄마다 왕복하므로 서버 DB 에서는 줄 수를 줄인다
    counts: [0, 1, 127, 128, 129, 300],
    ...(db.skip ? { skip: db.skip } : {}),
  });
}
after(async () => {
  for (const s of schemas) await s.drop();
});

for (const target of targets) {
  describe(`overlay 를 여러 줄씩 넣기: ${target.name}`, { skip: target.skip }, () => {
    let w: World;
    before(async () => {
      w = await world(await target.dsn(), undefined, { cache: { check: true } });
    });
    after(async () => {
      await w?.storage.close();
    });

    for (const n of target.counts) {
      test(`${n}줄: DB 의 줄, 캐시의 줄, 읽은 overlay 가 줄마다 넣던 예전 구현과 같다`, async () => {
        const rows = overlayRows(n, `${n}`);
        const expected = [...rows].sort((a, b) => byteOrder(a.id, b.id));
        const old = await withOldReplace(() => rebuild(w, `old-${n}`, rows));
        const oldDb = await dbRows(w.storage, `old-${n}`);
        const oldCache = cachedRows(w, `old-${n}`);

        if (target.name === 'SQLite') counting = true;
        counted = 0;
        let now: OverlayRow[];
        try {
          now = await rebuild(w, `new-${n}`, rows);
        } finally {
          counting = false;
        }
        const nowDb = await dbRows(w.storage, `new-${n}`);

        assert.deepEqual(old, expected, '예전 구현이 읽은 overlay');
        assert.deepEqual(now, expected, '같은 저장 작업 안에서 읽은 overlay(캐시가 답하고 DB 와 견준다)');
        assert.equal(nowDb.length, n);
        assert.deepEqual(nowDb, oldDb, 'DB 의 줄이 글자까지 같다');
        assert.ok(oldCache, '예전 구현의 캐시가 있다');
        assert.deepEqual(cachedRows(w, `new-${n}`), oldCache, '캐시의 줄이 예전과 같다');
        assert.deepEqual(cachedRows(w, `new-${n}`), nowDb, '캐시의 줄이 DB 의 줄과 같다');
        // 다음 저장 작업은 캐시에서 읽고 DB 와 견준다
        assert.deepEqual(await w.tx((t) => t.overlay(`new-${n}`)), expected);

        if (target.name === 'SQLite') {
          // 지우기 하나, 꽉 찬 묶음마다 하나, 나머지의 2진수 자리마다 하나다. 앞에 둔 5줄(2진수 101)의 지우기 하나와 INSERT 둘도 함께 세었다
          const ones = [...(n % 128).toString(2)].filter((d) => d === '1').length;
          assert.equal(counted, 3 + 1 + Math.floor(n / 128) + ones, `${n}줄에 ${counted}문장`);
        }
      });
    }

    if (target.name === 'SQLite') {
      test('INSERT 문장의 글은 줄 수 1, 2, 4, ..., 128 의 여덟 가지를 넘지 않는다(서버 DB 의 바꾼 글 목록이 끝없이 늘지 않는다)', () => {
        const sizes = [...insertTexts].map((s) => s.split('), (').length).sort((a, b) => a - b);
        assert.deepEqual(sizes, [1, 2, 4, 8, 16, 32, 64, 128]);
      });
    }
  });
}
