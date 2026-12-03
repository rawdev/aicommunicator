// 저장소 옮기기의 시험(032 2.3절, aic copy-db). SQLite 에서 SQLite 로는 늘 돌고, 서버 DB 쪽은 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN,
// AIC_TEST_MSSQL_DSN 이 있을 때만 돈다.
// PostgreSQL 은 이 실행만의 schema 를 만들어 쓰고 끝나면 지운다(pg-schema.ts).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyDatabase, copyStorage, HUMAN_ID, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { largeFilesFolder } from '../../packages/core/src/store/large-files.ts';
import { sample, world } from '../conformance/helpers.ts';
import { fillEveryTable, readEverything } from './every-table.ts';
import { SERVER_DBS } from './server-dbs.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-copy-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sqlite = () => `sqlite:${path.join(dir, `${randomUUID().slice(0, 8)}.sqlite`)}`;
const ALL = 'every-table';

/** 엔진으로 만든 작업 하나(007 의 예)와 모든 표에 줄을 넣은 작업 하나가 든 SQLite 파일. */
async function source(): Promise<{ dsn: string; documents: string[] }> {
  const dsn = sqlite();
  const w = await world(dsn);
  await sample(w);
  await w.storage.close();
  const s = await openStorage(dsn);
  await fillEveryTable(s, ALL);
  await s.close();
  return { dsn, documents: [w.documentId, ALL] };
}

/** 옮긴 뒤에도 같아야 하는 것: 작업 목록, 참여자, 모든 표에 넣은 작업의 모든 읽기, 엔진으로 만든 작업의 history 와 record. */
async function snapshot(dsn: string, documents: string[]) {
  const s = await openStorage(dsn);
  try {
    const engineDoc = await s.transaction(documents[0], async (tx) => {
      const revisions = await tx.allRevisions();
      const changes = [];
      for (const r of revisions) changes.push(await tx.changesOf(r.id));
      return { revisions, changes, records: await tx.commonRecords(), branches: await tx.branches(), refs: await tx.refsToTarget('n1') };
    });
    return { documents: await s.listDocuments(), participants: await s.participants(), engineDoc, all: await readEverything(s, ALL) };
  } finally {
    await s.close();
  }
}

/** 메서드 몇 개만 바꾼 Storage. 나머지는 원래 것에 그대로 간다. */
function override(s: Storage, over: Partial<Storage>): Storage {
  return new Proxy(s, {
    get: (target, key) => {
      if (key in over) return (over as Record<PropertyKey, unknown>)[key];
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

async function copy(from: string, to: string, change: (s: Storage) => Storage = (s) => s) {
  const [a, b] = [await openStorage(from), await openStorage(to)];
  try {
    return await copyStorage(a, change(b));
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

describe('저장소 옮기기', () => {
  test('SQLite 에서 빈 SQLite 로 옮기면 표마다 줄 수와 지문이 돌아오고, 모든 읽기가 옮기기 전과 같다', async () => {
    const src = await source();
    const want = await snapshot(src.dsn, src.documents);
    const to = sqlite();
    const tables = await copy(src.dsn, to);
    assert.equal(tables.length, 34, '마이그레이션이 만드는 표 모두(schema_migrations 는 빼고)');
    const rows = Object.fromEntries(tables.map((t) => [t.table, t.rows]));
    assert.equal(rows.documents, 2);
    assert.equal(rows.blobs >= 4, true);
    for (const t of tables) assert.match(t.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(await snapshot(to, src.documents), want);
    // 옮긴 것을 다시 옮겨도 같은 지문이다
    assert.deepEqual(await copy(to, sqlite()), tables);
  });

  test('옮길 곳에 줄이 하나라도 있으면 아무것도 하지 않고 거절한다', async () => {
    const src = await source();
    const to = sqlite();
    const t = await openStorage(to);
    await t.ensureParticipants([{ id: 'someone', kind: 'human', name: '먼저 있던 사람' }]);
    await t.close();
    await assert.rejects(copy(src.dsn, to), /The destination is not empty \(participants 1 row\)/);
    const after = await openStorage(to);
    try {
      assert.deepEqual(await after.listDocuments(), []);
      assert.deepEqual((await after.participants()).map((p) => p.id), ['someone']);
    } finally {
      await after.close();
    }
  });

  test('옮긴 뒤 다시 읽은 것이 다르면 넣은 것을 모두 버리고, 스키마 버전이 다르면 시작하지 않는다', async () => {
    const src = await source();
    const to = sqlite();
    // 옮길 곳의 다시 읽기가 글 하나를 바꿔 돌려준다
    const tamper = (s: Storage) =>
      override(s, {
        importTables: (fill) =>
          s.importTables((set) =>
            fill({
              put: (b) => set.put(b),
              read: (each) => set.read((b) => each(b.table === 'documents' ? { ...b, rows: b.rows.map((r) => r.map((v) => (v === '시험' ? '바뀐 제목' : v))) } : b)),
            }),
          ),
      });
    await assert.rejects(copy(src.dsn, to, tamper), /What was read back after copying differs from the source \(documents 2 rows, read back 2 rows\)\. Everything added was discarded/);
    const check = await openStorage(to);
    assert.deepEqual(await check.listDocuments(), [], '넣은 것이 남지 않았다');
    await check.close();
    await assert.rejects(copy(src.dsn, to, (s) => override(s, { schemaVersion: async () => 6 })), /schema versions of the two DBs differ \(source 13, destination 6\)/);
    // 버린 뒤에는 비어 있으므로 다시 옮길 수 있다
    assert.equal((await copy(src.dsn, to)).find((t) => t.table === 'documents')?.rows, 2);
  });
});

// 큰 파일의 원본(032 37절, rawdev 2026-11-25 "옮기게 하기"). copyDatabase 는 먼저 거절할 것을 보고, 원본을 옮긴 뒤 표를 옮긴다.
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const fileOf = (dsn: string) => dsn.slice('sqlite:'.length);
/** 시드마다 다른 바이트. */
function bytesOf(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i += 1) b[i] = (i * seed + 7) % 251;
  return b;
}
const fresh = () => fs.mkdtempSync(path.join(dir, 'f-'));

interface LargeSource {
  dsn: string;
  /** 줄이 있고 원본도 있는 것. 첫째는 두 작업의 줄이 함께 가리킨다. */
  kept: Buffer[];
  /** 줄은 원본을 지웠다고 하는데 보관소에는 원본이 남은 것. */
  removed: Buffer;
  /** 줄은 원본이 있다고 하는데 보관소에 없는 것(원본 없이 옮긴 저장소). */
  absent: Buffer;
  /** 보관소에만 있고 줄이 없는 것. */
  loose: Buffer;
}

/** 큰 파일 줄과 원본이 여러 모양으로 든 SQLite 저장소. */
async function largeSource(): Promise<LargeSource> {
  const dsn = sqlite();
  const out: LargeSource = { dsn, kept: [bytesOf(70_000, 3), bytesOf(50_000, 5)], removed: bytesOf(40_000, 11), absent: bytesOf(30_000, 13), loose: bytesOf(20_000, 17) };
  const s = await openStorage(dsn);
  try {
    const put = async (b: Buffer, mediaType: string) => {
      const f = path.join(fresh(), 'o.bin');
      fs.writeFileSync(f, b);
      await s.putLargeFile('', sha(b), mediaType, f);
    };
    await put(out.kept[0], 'image/png');
    await put(out.kept[1], 'application/octet-stream');
    await put(out.removed, 'application/octet-stream');
    await put(out.loose, 'application/octet-stream');
    const row = (id: string, b: Buffer, mediaType: string, originalRemovedAt: string | null) => ({
      id,
      digest: sha(b),
      mediaType,
      kind: 'other' as const,
      encoding: null,
      bytes: b.length,
      fileName: `${id}.bin`,
      width: null,
      height: null,
      reducedKind: null,
      reduced: null,
      large: true,
      originalRemovedAt,
      keptUnusedAt: null,
      createdBy: HUMAN_ID,
      createdAt: '2026-11-25T00:00:00.000Z',
    });
    await s.transaction('doc-1', async (tx) => {
      await tx.insertDocument('큰 파일 작업', '2026-11-25T00:00:00.000Z');
      await tx.insertWorkFile(row('file-1', out.kept[0], 'image/png', null));
      await tx.insertWorkFile(row('file-2', out.kept[1], 'application/octet-stream', null));
      await tx.insertWorkFile(row('file-3', out.removed, 'application/octet-stream', '2026-11-25T00:00:01.000Z'));
      await tx.insertWorkFile(row('file-4', out.absent, 'application/octet-stream', null));
      // 작은 파일은 큰 원본 보관소와 상관없다
      await tx.insertWorkFile({ ...row('file-5', bytesOf(10, 19), 'application/octet-stream', null), large: false });
    });
    await s.transaction('doc-2', async (tx) => {
      await tx.insertDocument('같은 원본을 쓰는 작업', '2026-11-25T00:00:00.000Z');
      await tx.insertWorkFile(row('file-1', out.kept[0], 'image/png', null));
    });
  } finally {
    await s.close();
  }
  return out;
}

async function originalOf(s: Storage, digest: string): Promise<Buffer | null> {
  const opened = await s.readLargeFile('', digest);
  if (!opened) return null;
  const chunks: Buffer[] = [];
  for await (const c of opened.stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** copyDatabase 를 부른다. change 로 옮길 곳의 메서드를 바꿀 수 있다. */
async function copyAll(from: string, to: string, opts: { change?: (s: Storage) => Storage; onOriginals?: (files: number, bytes: number) => void; tmpDir?: string } = {}) {
  const [a, b] = [await openStorage(from), await openStorage(to)];
  try {
    return await copyDatabase(a, (opts.change ?? ((s) => s))(b), { onOriginals: opts.onOriginals, tmpDir: opts.tmpDir });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}

/** 열어서 work 를 하고 닫는다. */
async function withStorage<T>(dsn: string, work: (s: Storage) => Promise<T>): Promise<T> {
  const s = await openStorage(dsn);
  try {
    return await work(s);
  } finally {
    await s.close();
  }
}

const emptyTables = async (s: Storage) => (await s.tableRowCounts()).filter((t) => t.rows > 0).map((t) => t.table);

describe('저장소 옮기기: 큰 파일의 원본', () => {
  test('원본을 지우지 않은 큰 파일 줄의 원본을 바이트까지 같게 옮긴다. 원본을 지운 줄과 줄이 없는 원본은 옮기지 않고, 옮길 것에 없는 원본은 건너뛰고 수를 돌려준다', async () => {
    const src = await largeSource();
    const to = sqlite();
    const started: Array<[number, number]> = [];
    const tmp = fresh();
    const r = await copyAll(src.dsn, to, { onOriginals: (files, bytes) => started.push([files, bytes]), tmpDir: tmp });
    const total = src.kept[0].length + src.kept[1].length;
    assert.deepEqual(started, [[2, total]], '시작할 때 한 번 알린다. 두 작업이 함께 쓰는 원본은 하나로 친다');
    assert.deepEqual(r.originals, { files: 2, bytes: total, missing: 1 });
    assert.equal(r.tables.find((t) => t.table === 'files')?.rows, 6);
    assert.deepEqual(fs.readdirSync(tmp), [], '임시 파일이 남지 않는다');
    await withStorage(to, async (t) => {
      for (const b of src.kept) assert.ok((await originalOf(t, sha(b)))?.equals(b), '바이트까지 같다');
      assert.equal(await t.hasLargeFile('', sha(src.removed)), false, '원본을 지운 줄의 원본은 옮기지 않는다');
      assert.equal(await t.hasLargeFile('', sha(src.loose)), false, '줄이 없는 원본은 옮기지 않는다');
      assert.equal(await t.hasLargeFile('', sha(src.absent)), false);
      assert.deepEqual(await t.largeFileStats(), { files: 2, bytes: total });
    });
    // 옮긴 곳의 폴더는 옮긴 SQLite 파일의 것이다
    assert.deepEqual(fs.readdirSync(largeFilesFolder(fileOf(to))).map((n) => n.slice(0, 64)).sort(), src.kept.map(sha).sort());
    // 옮길 것의 원본은 그대로다
    await withStorage(src.dsn, async (s) => {
      for (const b of [...src.kept, src.removed, src.loose]) assert.equal(await s.hasLargeFile('', sha(b)), true);
    });
  });

  test('먼저 거절한다: 옮길 곳이 비어 있지 않거나 스키마 버전이 다르면 원본을 하나도 넣지 않는다', async () => {
    const src = await largeSource();
    const started: number[] = [];
    const filled = sqlite();
    await withStorage(filled, (t) => t.ensureParticipants([{ id: 'someone', kind: 'human', name: '먼저 있던 사람' }]));
    await assert.rejects(copyAll(src.dsn, filled, { onOriginals: (n) => started.push(n) }), /The destination is not empty \(participants 1 row\)/);
    await withStorage(filled, async (t) => assert.deepEqual(await t.largeFileStats(), { files: 0, bytes: 0 }, '옮길 곳의 보관소가 그대로다'));
    const older = sqlite();
    await assert.rejects(copyAll(src.dsn, older, { change: (s) => override(s, { schemaVersion: async () => 6 }), onOriginals: (n) => started.push(n) }), /schema versions of the two DBs differ/);
    await withStorage(older, async (t) => assert.deepEqual(await t.largeFileStats(), { files: 0, bytes: 0 }));
    assert.deepEqual(started, [], '원본 옮기기를 시작하지 않았다');
  });

  test('sha256: 옮길 것의 원본이 깨져 있으면 옮길 곳에 넘기지 않고 실패하며 표를 옮기지 않는다. 바로잡은 뒤 같은 일을 다시 하면 된다', async () => {
    const src = await largeSource();
    const [first, second] = src.kept.map(sha).sort();
    const broken = src.kept.find((b) => sha(b) === second)!;
    const folder = largeFilesFolder(fileOf(src.dsn));
    const file = path.join(folder, fs.readdirSync(folder).find((n) => n.startsWith(second))!);
    const bad = Buffer.from(broken);
    bad[bad.length - 5] ^= 0xff;
    fs.writeFileSync(file, bad);
    const to = sqlite();
    const handed: string[] = [];
    const spy = (s: Storage) =>
      override(s, {
        putLargeFile: (work, digest, mediaType, f) => {
          handed.push(digest);
          return s.putLargeFile(work, digest, mediaType, f);
        },
      });
    await assert.rejects(copyAll(src.dsn, to, { change: spy }), new RegExp(`The bytes of the large file original ${second.slice(0, 12)} of the source differ from its name \\(sha256\\)\\. It was not put in the destination and the tables were not copied`));
    assert.deepEqual(handed, [first], '깨진 원본은 옮길 곳에 넘기지 않는다');
    await withStorage(to, async (t) => {
      assert.deepEqual(await emptyTables(t), [], '옮긴 곳의 표가 비어 있다');
      assert.equal(await t.hasLargeFile('', second), false);
      assert.equal(await t.hasLargeFile('', first), true, '먼저 옮긴 원본은 남아 다시 할 때 그대로 쓴다');
    });
    fs.writeFileSync(file, broken);
    const again = await copyAll(src.dsn, to);
    assert.equal(again.originals.files, 2);
    await withStorage(to, async (t) => {
      for (const b of src.kept) assert.ok((await originalOf(t, sha(b)))?.equals(b));
      assert.deepEqual((await t.listDocuments()).map((d) => d.id).sort(), ['doc-1', 'doc-2']);
    });
  });

  /** 옮긴 곳의 putLargeFile 에 넘긴 digest 를 적는다. */
  const spyPut = (handed: string[]) => (s: Storage) =>
    override(s, {
      putLargeFile: (work, digest, mediaType, f) => {
        handed.push(digest);
        return s.putLargeFile(work, digest, mediaType, f);
      },
    });
  /** 옮길 곳의 폴더에 그 이름의 파일을 미리 둔다(앞서 실패한 옮기기가 남긴 것이나 깨진 것). */
  const plant = (to: string, digest: string, bytes: Buffer) => {
    const folder = largeFilesFolder(fileOf(to));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${digest}.bin`), bytes);
  };

  test('이미 있던 원본: 크기가 같고 내용이 다르면(이름과 내용이 다른 깨진 것) 지우고 새로 넣어 옮길 것과 바이트까지 같게 한다', async () => {
    const src = await largeSource();
    const [first] = src.kept.map(sha).sort();
    const whole = src.kept.find((b) => sha(b) === first)!;
    const other = Buffer.from(whole);
    other[10] ^= 0xff;
    const to = sqlite();
    plant(to, first, other);
    const handed: string[] = [];
    const r = await copyAll(src.dsn, to, { change: spyPut(handed) });
    assert.deepEqual(r.originals, { files: 2, bytes: src.kept[0].length + src.kept[1].length, missing: 1 });
    assert.ok(handed.includes(first), '깨진 것을 지우고 다시 넣었다');
    await withStorage(to, async (t) => assert.ok((await originalOf(t, first))?.equals(whole), '옮긴 곳의 원본이 옮길 것과 바이트까지 같다'));
  });

  test('이미 있던 원본: sha256 이 맞으면(앞서 실패한 옮기기가 넣은 것) putLargeFile 을 다시 부르지 않고 옮긴 것으로 친다', async () => {
    const src = await largeSource();
    const [first, second] = src.kept.map(sha).sort();
    const to = sqlite();
    plant(to, first, src.kept.find((b) => sha(b) === first)!);
    const handed: string[] = [];
    const r = await copyAll(src.dsn, to, { change: spyPut(handed) });
    assert.deepEqual(handed, [second]);
    assert.deepEqual(r.originals, { files: 2, bytes: src.kept[0].length + src.kept[1].length, missing: 1 });
  });

  test('이미 있던 원본이 깨졌는데 지우지 못하면 실패하고 표를 옮기지 않는다', async () => {
    const src = await largeSource();
    const [first] = src.kept.map(sha).sort();
    const to = sqlite();
    plant(to, first, Buffer.from('깨진 원본'));
    await assert.rejects(
      copyAll(src.dsn, to, { change: (s) => override(s, { deleteLargeFile: async () => false }) }),
      new RegExp(`The bytes of the large file original ${first.slice(0, 12)} already in the destination differ from its name \\(sha256\\), and it could not be deleted\\. The tables were not copied`),
    );
    await withStorage(to, async (t) => assert.deepEqual(await emptyTables(t), []));
  });

  test('바이트 수: 넣은 뒤 옮긴 곳이 돌려주는 바이트 수가 옮긴 바이트 수와 다르면 그 원본을 지우고 실패하며 표를 옮기지 않는다. 다시 하면 된다', async () => {
    const src = await largeSource();
    const [first] = src.kept.map(sha).sort();
    const whole = src.kept.find((b) => sha(b) === first)!;
    const to = sqlite();
    // 옮긴 곳이 한 바이트 적게 돌려준다고 한다
    const short = (s: Storage) =>
      override(s, {
        readLargeFile: async (work, digest) => {
          const opened = await s.readLargeFile(work, digest);
          return opened && { ...opened, bytes: opened.bytes - 1 };
        },
      });
    await assert.rejects(copyAll(src.dsn, to, { change: short }), new RegExp(`The large file original ${first.slice(0, 12)} in the destination is ${whole.length - 1} bytes, different from the copied byte count \\(${whole.length}\\)\\. That original was deleted from the destination and the tables were not copied`));
    await withStorage(to, async (t) => {
      assert.deepEqual(await emptyTables(t), []);
      assert.equal(await t.hasLargeFile('', first), false, '그 원본을 지웠다');
    });
    const again = await copyAll(src.dsn, to);
    assert.deepEqual(again.originals, { files: 2, bytes: src.kept[0].length + src.kept[1].length, missing: 1 });
    await withStorage(to, async (t) => assert.ok((await originalOf(t, first))?.equals(whole)));
  });
});

for (const db of SERVER_DBS) describe(`저장소 옮기기: ${db.name}`, { skip: db.skip }, () => {
  test('큰 파일의 원본도 SQLite 에서 서버 DB 로, 다시 SQLite 로 바이트까지 같게 옮긴다. 원본을 지운 줄과 줄이 없는 원본은 옮기지 않는다', async () => {
    const pg = await db.fresh();
    try {
      const src = await largeSource();
      const total = src.kept[0].length + src.kept[1].length;
      const first = await copyAll(src.dsn, pg.dsn);
      assert.deepEqual(first.originals, { files: 2, bytes: total, missing: 1 });
      await withStorage(pg.dsn, async (t) => {
        for (const b of src.kept) assert.ok((await originalOf(t, sha(b)))?.equals(b), 'PostgreSQL 의 줄로 나눈 원본도 같다');
        assert.equal(await t.hasLargeFile('', sha(src.removed)), false);
        assert.equal(await t.hasLargeFile('', sha(src.loose)), false);
        assert.deepEqual(await t.largeFileStats(), { files: 2, bytes: total });
      });
      const back = sqlite();
      const second = await copyAll(pg.dsn, back);
      assert.deepEqual(second.originals, { files: 2, bytes: total, missing: 1 });
      assert.deepEqual(second.tables, first.tables);
      await withStorage(back, async (t) => {
        for (const b of src.kept) assert.ok((await originalOf(t, sha(b)))?.equals(b));
      });
      // 옮길 곳(PostgreSQL)이 비어 있지 않으면 원본을 넣기 전에 거절한다
      await assert.rejects(copyAll(src.dsn, pg.dsn), /The destination is not empty \(/);
    } finally {
      await pg.drop();
    }
  });

  test('SQLite 에서 서버 DB 로, 다시 SQLite 로 옮겨도 표마다 줄 수와 지문(넣은 차례 포함)이 같고 모든 읽기가 같다', async () => {
    const pg = await db.fresh();
    try {
      const src = await source();
      const want = await snapshot(src.dsn, src.documents);
      const first = await copy(src.dsn, pg.dsn);
      assert.deepEqual(await snapshot(pg.dsn, src.documents), want, 'PostgreSQL 에서 읽어도 같다');
      const back = sqlite();
      const second = await copy(pg.dsn, back);
      assert.deepEqual(second, first, '되돌려 옮긴 표의 줄 수와 지문이 같다');
      assert.deepEqual(await snapshot(back, src.documents), want);
      // 옮긴 PostgreSQL 에서 이어서 쓰면 넣은 차례가 이어진다(차례 칸의 번호가 옮긴 줄 뒤에서 이어진다)
      const s = await openStorage(pg.dsn);
      try {
        await s.ensureParticipants([{ id: 'aa-new', kind: 'ai', name: '나중' }]);
        assert.equal((await s.participants()).at(-1)?.id, 'aa-new');
        await s.transaction(ALL, async (tx) => {
          await tx.insertArtifact({ id: 'a0', medium: 'text', digest: 'd', generation: 'g1', scope: null, mapping: [], missing: [], createdBy: 'ai-9', createdAt: 'x' });
          assert.deepEqual((await tx.artifacts()).map((a) => a.id), ['a0', 'a10', 'a2']);
        });
        // 옮길 곳이 비어 있지 않으면 거절한다
        await assert.rejects(copy(src.dsn, pg.dsn), /The destination is not empty \(/);
      } finally {
        await s.close();
      }
    } finally {
      await pg.drop();
    }
  });

  test('글 칸에 NUL 문자가 있으면 PostgreSQL 로 옮기지 못하고 옮길 곳에는 아무것도 남지 않는다', { skip: db.kind === 'postgres' ? undefined : 'MySQL 과 SQL Server 의 글 칸은 NUL 문자를 받는다' }, async () => {
    const pg = await db.fresh();
    try {
      const src = sqlite();
      const s = await openStorage(src);
      await s.transaction('nul', (tx) => tx.insertDocument('제목\u0000끝', '2026-11-18T00:00:00.000Z'));
      await s.close();
      await assert.rejects(copy(src, pg.dsn), /A NUL character/);
      const t = await openStorage(pg.dsn);
      try {
        assert.deepEqual(await t.listDocuments(), []);
      } finally {
        await t.close();
      }
    } finally {
      await pg.drop();
    }
  });
});
