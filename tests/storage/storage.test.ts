// 저장 인터페이스의 시험(032 2.3절 2번, 13.3절). 같은 시험을 구현마다 돌린다. 서버 DB 는 AIC_TEST_DSN(PostgreSQL), AIC_TEST_MYSQL_DSN(MySQL),
// AIC_TEST_MSSQL_DSN(SQL Server)이 있을 때만 돈다(032 45.4절 2번).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { canonicalJson } from '@aic/protocol';
import { AI_ID, Auth, HUMAN_ID, StoreBusyError, describeDsn, openStorage } from '../../packages/core/src/index.ts';
import { ok, world } from '../conformance/helpers.ts';
import { fillEveryTable, readEverything } from './every-table.ts';
import { type TestSchema } from './pg-schema.ts';
import { SERVER_DBS, queryRows } from './server-dbs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECOND = path.join(root, 'tests/storage/second-process.ts');
const NOW = '2026-11-08T00:00:00.000Z';
const uid = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-storage-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sqliteFile = () => path.join(dir, `${uid('db')}.sqlite`);

interface Target {
  name: string;
  /** 시험 하나가 쓸 DSN. SQLite 는 시험마다 새 파일이다. 서버 DB 는 이 실행의 schema 하나를 함께 쓰므로 id 를 겹치지 않게 만든다. */
  dsn(): string;
  /** 이 시험만 쓰는 빈 저장소. 서버 DB 는 schema 를 하나 더 만들고 끝나면 지운다. */
  empty(): Promise<{ dsn: string; drop(): Promise<void> }>;
  /** 프로세스 안의 저장 호출을 모두 하나씩 돌리는가. SQLite 는 그렇고, 서버 DB 는 다른 작업이 함께 돈다. */
  serial: boolean;
  before?(): Promise<void>;
  after?(): Promise<void>;
}

// 서버 DB 는 이 실행만의 schema(PostgreSQL)나 데이터베이스(MySQL, SQL Server)를 만들어 쓰고 끝나면 지운다. 다른 실행이나 사용자의 표와 섞이지 않는다.
const targets: Array<Target & { skip?: string }> = [
  { name: 'SQLite', dsn: () => `sqlite:${sqliteFile()}`, empty: async () => ({ dsn: `sqlite:${sqliteFile()}`, drop: async () => undefined }), serial: true },
  ...SERVER_DBS.map((db) => {
    let shared: TestSchema | null = null;
    return {
      name: `서버 DB(${db.name})`,
      dsn: () => shared!.dsn,
      empty: () => db.fresh(),
      serial: false,
      before: async () => {
        shared = await db.fresh();
      },
      after: async () => {
        await shared?.drop();
      },
      ...(db.skip ? { skip: db.skip } : {}),
    };
  }),
];

/** 마이그레이션 앞의 코드(52d11f5 까지)가 만든 표. 열 때마다 아래 칸을 더했다. */
const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS access_keys (hash TEXT PRIMARY KEY, participant TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS counters (document TEXT NOT NULL, prefix TEXT NOT NULL, next INTEGER NOT NULL, PRIMARY KEY (document, prefix));
CREATE TABLE IF NOT EXISTS branches (
  document TEXT NOT NULL, participant TEXT NOT NULL, forked_from TEXT NOT NULL,
  end_rev TEXT NOT NULL, last_applied TEXT NOT NULL, PRIMARY KEY (document, participant));
CREATE TABLE IF NOT EXISTS revisions (
  document TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, branch TEXT NOT NULL, kind TEXT NOT NULL,
  parents TEXT NOT NULL, participant TEXT, tool TEXT, request_id TEXT, cause TEXT, summary TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE INDEX IF NOT EXISTS revisions_branch ON revisions (document, branch, seq);
CREATE TABLE IF NOT EXISTS changes (
  document TEXT NOT NULL, revision TEXT NOT NULL, idx INTEGER NOT NULL, record TEXT NOT NULL, type TEXT NOT NULL,
  owner TEXT, before TEXT, after TEXT, position TEXT, source_revision TEXT, PRIMARY KEY (document, revision, idx));
CREATE INDEX IF NOT EXISTS changes_record ON changes (document, record);
CREATE TABLE IF NOT EXISTS ref_index (
  document TEXT NOT NULL, revision TEXT NOT NULL, record TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL,
  extractor_version TEXT NOT NULL, soft INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (document, revision, record, target, kind));
CREATE INDEX IF NOT EXISTS ref_index_target ON ref_index (document, target);
CREATE TABLE IF NOT EXISTS merges (
  document TEXT NOT NULL, merge_revision TEXT NOT NULL, participant_revision TEXT NOT NULL, mode TEXT NOT NULL,
  PRIMARY KEY (document, merge_revision, participant_revision));
CREATE TABLE IF NOT EXISTS records (
  document TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, owner TEXT, content TEXT NOT NULL, rev TEXT NOT NULL,
  PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS overlays (
  document TEXT NOT NULL, participant TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, owner TEXT, content TEXT, rev TEXT NOT NULL,
  PRIMARY KEY (document, participant, id));
CREATE TABLE IF NOT EXISTS conflicts (
  document TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL, reason TEXT NOT NULL, sides TEXT NOT NULL,
  resolved_by TEXT, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS requests (
  document TEXT NOT NULL, participant TEXT NOT NULL, request_id TEXT NOT NULL, hash TEXT NOT NULL, response TEXT NOT NULL,
  merge_base TEXT NOT NULL, PRIMARY KEY (document, participant, request_id));
CREATE TABLE IF NOT EXISTS notices (
  document TEXT NOT NULL, seq INTEGER NOT NULL, idx INTEGER NOT NULL, participant TEXT NOT NULL, notice TEXT NOT NULL,
  PRIMARY KEY (document, seq, idx, participant));
CREATE TABLE IF NOT EXISTS generations (
  document TEXT NOT NULL, id TEXT NOT NULL, common_rev TEXT NOT NULL, participant_rev TEXT NOT NULL, unconfirmed INTEGER NOT NULL,
  scope TEXT, status TEXT NOT NULL, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS artifacts (
  document TEXT NOT NULL, id TEXT NOT NULL, medium TEXT NOT NULL, digest TEXT NOT NULL, generation TEXT NOT NULL,
  scope TEXT, mapping TEXT, PRIMARY KEY (document, id));
CREATE TABLE IF NOT EXISTS blobs (digest TEXT PRIMARY KEY, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS selections (
  document TEXT NOT NULL, id TEXT NOT NULL, participant TEXT NOT NULL, artifact TEXT NOT NULL, position TEXT,
  target TEXT, words TEXT, created_at TEXT NOT NULL, current INTEGER NOT NULL, PRIMARY KEY (document, id));
`;

function addColumns(db: Database.Database, table: string, decls: string[]) {
  for (const d of decls) db.exec(`ALTER TABLE ${table} ADD COLUMN ${d}`);
}

const LEGACY: Array<{ name: string; sameOrder: boolean; build: (db: Database.Database) => void }> = [
  {
    // 029 앞(7663d44). soft 칸도, 030 의 칸도 없다.
    name: '029 앞',
    sameOrder: true,
    build: (db) => db.exec(LEGACY_SCHEMA.replace('extractor_version TEXT NOT NULL, soft INTEGER NOT NULL DEFAULT 0,', 'extractor_version TEXT NOT NULL,')),
  },
  {
    // 030 첫 구현(2e9e4ed)이 연 DB. material_key 가 없어 새 코드가 끝에 더한다.
    name: '030 첫 구현',
    sameOrder: false,
    build: (db) => {
      db.exec(LEGACY_SCHEMA);
      addColumns(db, 'generations', ['participant TEXT', 'request_id TEXT', 'medium TEXT', 'material TEXT', 'sections TEXT', 'body_digest TEXT', 'artifact TEXT', 'created_at TEXT']);
      addColumns(db, 'artifacts', ['created_by TEXT', 'created_at TEXT', 'missing TEXT']);
      addColumns(db, 'selections', ['text TEXT']);
    },
  },
  {
    // 마이그레이션 바로 앞(52d11f5)이 연 DB. data/aic.sqlite 가 이 모양이다.
    name: '마이그레이션 바로 앞',
    sameOrder: true,
    build: (db) => {
      db.exec(LEGACY_SCHEMA);
      addColumns(db, 'generations', ['participant TEXT', 'request_id TEXT', 'medium TEXT', 'material TEXT', 'material_key TEXT', 'sections TEXT', 'body_digest TEXT', 'artifact TEXT', 'created_at TEXT']);
      addColumns(db, 'artifacts', ['created_by TEXT', 'created_at TEXT', 'missing TEXT']);
      addColumns(db, 'selections', ['text TEXT']);
    },
  },
];

for (const target of targets) {
  describe(`저장 인터페이스: ${target.name}`, { skip: target.skip }, () => {
    before(async () => target.before?.());
    after(async () => target.after?.());

    test('서로 다른 작업의 transaction 이 await 사이에서 엇갈려도 오류가 없고 서로 섞이지 않는다', async () => {
      const storage = await openStorage(target.dsn());
      const [docA, docB] = [uid('a'), uid('b')];
      const events: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      const a = storage.transaction(docA, async (tx) => {
        await tx.insertDocument('A', NOW);
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content: { name: 'A' }, rev: 'h1' });
        events.push('A 씀');
        // A 가 transaction 을 연 채 기다리는 동안 B 가 들어온다
        await gate;
        const id = await tx.nextId('n');
        events.push('A 끝');
        return id;
      });
      await wait(10);
      const b = storage.transaction(docB, async (tx) => {
        events.push('B 시작');
        await tx.insertDocument('B', NOW);
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content: { name: 'B' }, rev: 'h1' });
        return { id: await tx.nextId('n'), records: (await tx.commonRecords()).map((r) => r.content) };
      });
      await wait(30);
      if (target.serial) assert.deepEqual(events, ['A 씀'], 'B 는 A 가 끝날 때까지 기다린다');
      release();
      const [ra, rb] = await Promise.all([a, b]);
      assert.equal(ra, 'n1');
      assert.deepEqual(rb, { id: 'n1', records: [{ name: 'B' }] });
      if (target.serial) assert.deepEqual(events, ['A 씀', 'A 끝', 'B 시작']);
      const seenA = await storage.transaction(docA, async (tx) => (await tx.commonRecords()).map((r) => r.content));
      assert.deepEqual(seenA, [{ name: 'A' }]);
      const ids = (await storage.listDocuments()).map((d) => d.id);
      assert.ok(ids.includes(docA) && ids.includes(docB));
      await storage.close();
    });

    test('같은 작업에 차례 번호가 필요한 요청이 동시에 와도 겹치지 않는 번호를 차례로 받는다', async () => {
      const storage = await openStorage(target.dsn());
      const doc = uid('d');
      await storage.transaction(doc, (tx) => tx.insertDocument('D', NOW));
      const ids = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          storage.transaction(doc, async (tx) => {
            // 다른 요청이 끼어들 틈을 준다
            await new Promise((done) => setImmediate(done));
            const id = await tx.nextId('n');
            await wait((8 - i) % 3);
            await tx.putCommonRecord({ id, type: 'node', owner: null, content: { i }, rev: 'h1' });
            return id;
          }),
        ),
      );
      const expected = Array.from({ length: 8 }, (_, i) => `n${i + 1}`);
      assert.deepEqual([...ids].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))), expected);
      if (target.serial) assert.deepEqual(ids, expected, '받은 차례대로 번호가 붙는다');
      const stored = await storage.transaction(doc, async (tx) => (await tx.commonRecords()).length);
      assert.equal(stored, 8);
      await storage.close();
    });

    test('같은 요청 id 가 동시에 두 번 오면 한 번만 처리하고 같은 응답을 준다', async () => {
      const w = await world(target.dsn());
      const req = { requestId: uid('r'), base: w.first, steps: [{ op: 'node.add', input: { name: '철수' } }] };
      const [r1, r2] = await Promise.all([w.engine.apply(w.ai, req), w.engine.apply(w.ai, req)]);
      ok(r1);
      assert.deepEqual(r2, r1);
      const revisions = await w.tx(async (t) => (await t.allRevisions()).map((r) => r.id));
      assert.deepEqual(revisions, [w.first, ok(r1).revision], 'revision 은 하나만 더해졌다');
      await w.storage.close();
    });

    test('버린 transaction 은 그 안에서 넣은 blob 까지 남기지 않고, 그동안 다른 작업의 읽기는 그 쓰기를 보지 않는다', async () => {
      const storage = await openStorage(target.dsn());
      const [docA, docB] = [uid('a'), uid('b')];
      await storage.transaction(docB, (tx) => tx.insertDocument('B', NOW));
      const secret = `버려질 글 ${randomUUID()}`;
      const digest = sha(secret);
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      const a = storage.transaction(docA, async (tx) => {
        await tx.insertDocument('A', NOW);
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content: { name: 'A' }, rev: 'h1' });
        assert.equal(await tx.putBlob(secret), digest);
        assert.equal(await tx.nextId('n'), 'n1');
        await gate;
        throw new Error('거절');
      });
      await wait(10);
      const duringB = storage.transaction(docB, async (tx) => ({ blob: await tx.blob(digest), records: await tx.commonRecords() }));
      const duringList = storage.listDocuments();
      await wait(30);
      release();
      await assert.rejects(a, /거절/);
      assert.deepEqual(await duringB, { blob: null, records: [] });
      assert.equal((await duringList).some((d) => d.id === docA), false, '작업 밖의 읽기도 버려진 쓰기를 보지 않는다');
      const afterward = await storage.transaction(docA, async (tx) => ({
        exists: await tx.documentExists(),
        blob: await tx.blob(digest),
        records: await tx.commonRecords(),
        next: await tx.nextId('n'),
      }));
      assert.deepEqual(afterward, { exists: false, blob: null, records: [], next: 'n1' });
      await storage.close();
    });

    test('JSON 글과 blob 의 바이트가 넣은 그대로 돌아온다', async () => {
      const storage = await openStorage(target.dsn());
      const doc = uid('d');
      const texts = ['', '한글과 English', '줄바꿈\r\n둘째\n셋째\r', '이모지 😀 결합 é 와 é', 'NUL\u0000 탭\t', '   \\ " \'', 'x'.repeat(200_000)];
      const content = { z: 1, a: [1.5, -2, 1e21, null, true], '한글 키': texts[3], nested: { b: 'B', a: texts[2] }, nul: texts[4] };
      const out = await storage.transaction(doc, async (tx) => {
        await tx.insertDocument('바이트', NOW);
        const digests: string[] = [];
        for (const s of texts) digests.push(await tx.putBlob(s));
        assert.equal(await tx.putBlob(texts[1]), digests[1], '같은 글은 같은 digest 로 한 번만 저장한다');
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content, rev: 'h1' });
        await tx.saveRequest('ai-1', 'r1', 'hash', { ok: true, content }, 'h1');
        return digests;
      });
      assert.deepEqual(out, texts.map(sha), 'digest 는 글의 UTF-8 바이트로 낸다');
      const back = await storage.transaction(doc, async (tx) => {
        const blobs: Array<string | null> = [];
        for (const d of out) blobs.push(await tx.blob(d));
        return { blobs, record: (await tx.commonRecords())[0].content, request: await tx.findRequest('ai-1', 'r1') };
      });
      back.blobs.forEach((b, i) => {
        assert.equal(b, texts[i]);
        assert.equal(Buffer.compare(Buffer.from(b!, 'utf8'), Buffer.from(texts[i], 'utf8')), 0, `blob ${i}`);
      });
      assert.equal(JSON.stringify(back.record), JSON.stringify(content), '칸 순서까지 같은 글이다');
      assert.equal(canonicalJson(back.record), canonicalJson(content));
      assert.equal(JSON.stringify(back.request?.response), JSON.stringify({ ok: true, content }));
      await storage.close();
    });

    test('바이트 blob(메모의 그림, 032 21절)은 넣은 바이트 그대로 돌아오고, 같은 바이트의 글 blob 과 digest 가 같으며, 버린 transaction 의 것은 남지 않는다', async () => {
      const storage = await openStorage(target.dsn());
      const doc = uid('img');
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0x00, 0x0d, 0x0a]);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const text = `같은 바이트 ${randomUUID()}`;
      await storage.transaction(doc, async (tx) => {
        await tx.insertDocument('그림', NOW);
        assert.equal(await tx.putBlobBytes(bytes), digest);
        assert.equal(await tx.putBlobBytes(new Uint8Array(bytes)), digest, '같은 바이트는 한 번만 저장한다');
        assert.equal(await tx.putBlobBytes(Buffer.from(text, 'utf8')), sha(text));
      });
      const back = await storage.transaction(doc, async (tx) => ({ bytes: await tx.blobBytes(digest), text: await tx.blob(sha(text)), none: await tx.blobBytes(sha('없는 것')) }));
      assert.ok(back.bytes && Buffer.compare(back.bytes, bytes) === 0);
      assert.equal(back.text, text, '바이트로 넣은 글도 글 blob 으로 읽힌다');
      assert.equal(back.none, null);
      const dropped = Buffer.from([0xff, 0xd8, 0xff, ...Buffer.from(randomUUID())]);
      await assert.rejects(
        storage.transaction(doc, async (tx) => {
          await tx.putBlobBytes(dropped);
          throw new Error('거절');
        }),
        /거절/,
      );
      assert.equal(await storage.transaction(doc, (tx) => tx.blobBytes(createHash('sha256').update(dropped).digest('hex'))), null);
      await storage.close();
    });

    test('저장 작업 안에서 Storage 를 다시 부르면 바로 거절하고, 끝난 저장 작업의 tx 는 쓸 수 없으며, 끝난 뒤의 후속 작업은 막지 않는다', async () => {
      const storage = await openStorage(target.dsn());
      const doc = uid('d');
      let later!: Promise<unknown>;
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      await assert.rejects(
        storage.transaction(doc, async (tx) => {
          await tx.insertDocument('안에서', NOW);
          later = gate.then(() => storage.participants());
          await storage.participants();
        }),
        /do not call Storage again/,
      );
      release();
      assert.ok(Array.isArray(await later), '저장 작업이 끝난 뒤의 후속 작업은 막지 않는다');
      assert.equal((await storage.listDocuments()).some((d) => d.id === doc), false, '거절된 저장 작업은 버려진다');
      const leaked = await storage.transaction(doc, async (tx) => tx);
      await assert.rejects(() => leaked.insertDocument('밖에서', NOW), /has already ended/);
      assert.equal((await storage.listDocuments()).some((d) => d.id === doc), false);
      await storage.close();
    });

    test('모든 표에 넣고 모든 읽기로 다시 읽은 결과가 SQLite 와 같다(차례, 글, 바이트)', async () => {
      const own = await target.empty();
      const reference = await openStorage('sqlite::memory:');
      let storage: Awaited<ReturnType<typeof openStorage>> | undefined;
      try {
        storage = await openStorage(own.dsn);
        const doc = uid('all');
        await fillEveryTable(reference, doc);
        await fillEveryTable(storage, doc);
        const want = await readEverything(reference, doc);
        assert.deepEqual(await readEverything(storage, doc), want);
        // 플러그인이 만든 파일의 표시(마이그레이션 16)와 JSON 자리(as: "json")가 그대로 남는다. 견주기만으로는 모든 저장소가 함께 버려도 지나간다
        const kept = await storage.transaction(doc, async (tx) => ({ plugin: (await tx.workFile('file-3'))?.plugin, others: (await tx.workFiles()).filter((f) => f.id !== 'file-3').map((f) => f.plugin), assets: (await tx.outputs()).find((o) => o.id === 'out10')?.assets }));
        assert.deepEqual(kept.plugin, 'aic.x');
        assert.deepEqual(kept.others, [null, null]);
        assert.deepEqual(kept.assets?.map((a) => a.as ?? null), [null, 'json']);
        // 같은 마이그레이션 번호, 같은 표와 칸이다
        assert.equal(await storage.schemaVersion(), await reference.schemaVersion());
        assert.deepEqual(await storage.tables(), await reference.tables());
      } finally {
        await storage?.close();
        await reference.close();
        await own.drop();
      }
    });

    test('작업에 남은 화면이 쓰는 플러그인(screenPlugins)은 지운 화면, 보관 작업으로 옮긴 화면, 작업 목록에 없는 작업의 화면, 플러그인의 record 를 빼고, storage_plugins 의 줄은 그대로다', async () => {
      // 다른 시험의 작업이 섞이지 않게 이 시험만 쓰는 빈 저장소다
      const own = await target.empty();
      let storage: Awaited<ReturnType<typeof openStorage>> | undefined;
      try {
        storage = await openStorage(own.dsn);
        const screen = (pkg: string, extra: object = {}) => ({ package: pkg, version: '1.0.0', dataVersion: 1, active: true, ...extra });
        await storage.transaction('doc-a', async (tx) => {
          await tx.insertDocument('남은 화면과 지운 화면', NOW);
          await tx.putCommonRecord({ id: 'p1', type: 'instance', owner: null, content: screen('acme.live'), rev: 'h1' });
          await tx.putCommonRecord({ id: 'p2', type: 'instance', owner: null, content: screen('acme.private', { active: false }), rev: 'h1' });
          await tx.putCommonRecord({ id: 'p3', type: 'instance', owner: null, content: screen('test.moved', { active: false, movedTo: { document: 'doc-b', instance: 'p2' } }), rev: 'h1' });
          // 플러그인이 자기 record 에 같은 종류 이름을 써도 owner 가 있으면 화면이 아니다. 화면이 아닌 record 도 보지 않는다
          await tx.putCommonRecord({ id: 'n1', type: 'instance', owner: 'p1', content: screen('test.owned'), rev: 'h1' });
          await tx.putCommonRecord({ id: 'n2', type: 'node', owner: 'p1', content: screen('test.node'), rev: 'h1' });
          for (const p of ['acme.live', 'acme.private', 'test.moved', 'test.gone']) await tx.notePlugin(p, '1.0.0');
        });
        // 다른 작업의 남은 화면도 함께 모은다
        await storage.transaction('doc-b', async (tx) => {
          await tx.insertDocument('다른 작업', NOW);
          await tx.putCommonRecord({ id: 'p1', type: 'instance', owner: null, content: screen('acme.other', { version: '1.1.0' }), rev: 'h1' });
        });
        // 작업 목록(documents)에 없는 작업의 record. 지운 작업이 남긴 것과 같다
        await storage.transaction('doc-gone', (tx) => tx.putCommonRecord({ id: 'p1', type: 'instance', owner: null, content: screen('test.gone'), rev: 'h1' }));
        assert.deepEqual((await storage.listDocuments()).map((d) => d.id).sort(), ['doc-a', 'doc-b']);
        assert.deepEqual(await storage.screenPlugins(), ['acme.live', 'acme.other']);
        assert.deepEqual((await storage.storagePlugins()).map((p) => p.plugin), ['acme.live', 'acme.private', 'test.gone', 'test.moved'], 'storage_plugins 의 줄은 지우지 않는다');
        // 사람이 지운 화면을 되살리면 다시 남은 화면이다
        await storage.transaction('doc-a', (tx) => tx.putCommonRecord({ id: 'p2', type: 'instance', owner: null, content: screen('acme.private'), rev: 'h2' }));
        assert.deepEqual(await storage.screenPlugins(), ['acme.live', 'acme.other', 'acme.private']);
      } finally {
        await storage?.close();
        await own.drop();
      }
    });
  });
}

for (const db of SERVER_DBS) describe(`저장 인터페이스: 서버 DB 만의 것(${db.name})`, { skip: db.skip }, () => {
  let schema: TestSchema;
  before(async () => {
    schema = await db.fresh();
  });
  after(async () => {
    await schema?.drop();
  });

  test('두 프로세스(연결 풀 둘)가 같은 작업을 쓰면 잠금으로 하나씩 하고, 시간을 넘기면 STORE_BUSY 이며, 다른 작업은 함께 돈다', async () => {
    const first = await openStorage(schema.dsn);
    const second = await openStorage(schema.dsn, { busyTimeoutMs: 200 });
    const patient = await openStorage(schema.dsn, { busyTimeoutMs: 5000 });
    try {
      const [doc, other] = [uid('a'), uid('b')];
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      let entered!: () => void;
      const inside = new Promise<void>((done) => (entered = done));
      const held = first.transaction(doc, async (tx) => {
        await tx.insertDocument('첫째', NOW);
        entered();
        await gate;
      });
      await inside;
      // 다른 작업은 기다리지 않는다
      await second.transaction(other, (tx) => tx.insertDocument('다른 작업', NOW));
      // 같은 작업은 잠금을 기다리다 시간을 넘긴다. 아무것도 쓰지 않는다. 사람과 AI 가 읽는 글은 다른 코어가 쓰고 있으니 다시 하라고 한다
      await assert.rejects(
        second.transaction(doc, (tx) => tx.nextId('n')),
        (e: Error) => e instanceof StoreBusyError && (e as StoreBusyError).code === 'STORE_BUSY' && /a core on another computer or process is using the same work/.test(e.message) && /Try again/.test(e.message),
      );
      // 오래 기다리는 쪽은 첫째가 끝난 뒤에 들어와 첫째의 쓰기를 본다
      const started = Date.now();
      const waiting = patient.transaction(doc, async (tx) => ({ exists: await tx.documentExists(), id: await tx.nextId('n') }));
      await wait(300);
      release();
      await held;
      assert.deepEqual(await waiting, { exists: true, id: 'n1' });
      assert.ok(Date.now() - started >= 250, '첫째가 끝날 때까지 기다렸다');
    } finally {
      await Promise.all([first.close(), second.close(), patient.close()]);
    }
  });

  test('읽기 전용 저장 작업은 같은 작업의 잠금을 쥔 쓰기를 기다리지 않고 그 쓰기 앞의 상태를 읽으며, 끝난 뒤에는 쓴 것을 읽는다', { skip: db.kind === 'mssql' ? 'SQL Server 는 스냅숏 격리를 쓰지 않고 Shared applock 으로 쓰기를 기다린다(아래 시험)' : undefined }, async () => {
    // 같은 프로세스(차례)와 다른 프로세스(잠금) 둘 다 본다. aic watch 의 읽기가 화면의 읽기와 쓰기 뒤에서 기다리지 않게 한다(032 2.2절)
    const first = await openStorage(schema.dsn);
    const second = await openStorage(schema.dsn, { busyTimeoutMs: 200 });
    let release: () => void = () => undefined;
    let held: Promise<void> = Promise.resolve();
    try {
      const doc = uid('ro');
      await first.transaction(doc, (tx) => tx.insertDocument('읽기 전용', NOW));
      const gate = new Promise<void>((done) => (release = done));
      let entered!: () => void;
      const inside = new Promise<void>((done) => (entered = done));
      held = first.transaction(doc, async (tx) => {
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content: { 이름: '쓰는 중' }, rev: 'h1' });
        entered();
        await gate;
      });
      await inside;
      const read = (s: typeof first) => s.transaction(doc, async (tx) => ({ exists: await tx.documentExists(), nodes: (await tx.commonRecordsOfType('node')).length }), { readOnly: true });
      // 잠금을 기다리면 second 는 200ms 에 STORE_BUSY 이고, first 는 쓰기가 끝날 때까지 돌아오지 않는다. 기다리면 5초 안에 실패한다
      const soon = <T>(p: Promise<T>) => Promise.race([p, wait(5000).then(() => Promise.reject(new Error('쓰기가 끝나기를 기다렸다')))]);
      assert.deepEqual(await soon(read(first)), { exists: true, nodes: 0 });
      assert.deepEqual(await soon(read(second)), { exists: true, nodes: 0 });
      // 같은 작업의 보통 저장 작업은 그대로 잠금을 기다린다
      await assert.rejects(second.transaction(doc, (tx) => tx.documentExists()), (e: Error) => e instanceof StoreBusyError);
      // 읽기 전용은 쓰지 못한다. 서버의 읽기 전용 transaction 이기도 하다
      await assert.rejects(second.transaction(doc, (tx) => tx.nextId('n'), { readOnly: true }), /A read-only storage transaction of work \S+ does not write/);
      release();
      await held;
      assert.deepEqual(await read(second), { exists: true, nodes: 1 });
      assert.deepEqual(await read(first), { exists: true, nodes: 1 });
    } finally {
      // 실패해도 쓰기를 끝내야 연결 풀이 닫힌다
      release();
      await held.catch(() => undefined);
      await Promise.all([first.close(), second.close()]);
    }
  });

  test('읽기 전용 저장 작업(SQL Server)은 같은 작업의 쓰기가 끝나기를 기다린 뒤 쓴 것을 읽고, 읽기 전용끼리는 서로 기다리지 않는다', { skip: db.kind === 'mssql' ? undefined : 'SQL Server 만의 동작이다' }, async () => {
    // 스냅숏 격리는 데이터베이스 설정 권한이 있어야 켜므로 쓰지 않고, 그 작업의 applock 을 Shared 로 잡는다(032 45.3절 5번)
    const first = await openStorage(schema.dsn);
    const second = await openStorage(schema.dsn, { busyTimeoutMs: 200 });
    let release: () => void = () => undefined;
    let held: Promise<void> = Promise.resolve();
    try {
      const doc = uid('ro');
      await first.transaction(doc, (tx) => tx.insertDocument('읽기 전용', NOW));
      const read = (s: typeof first) => s.transaction(doc, async (tx) => ({ exists: await tx.documentExists(), nodes: (await tx.commonRecordsOfType('node')).length }), { readOnly: true });
      // 읽기 전용끼리는 기다리지 않는다
      let readerRelease: () => void = () => undefined;
      const readerGate = new Promise<void>((done) => (readerRelease = done));
      let readerIn!: () => void;
      const readerInside = new Promise<void>((done) => (readerIn = done));
      const reader = first.transaction(doc, async (tx) => { readerIn(); await readerGate; return tx.documentExists(); }, { readOnly: true });
      await readerInside;
      assert.deepEqual(await read(second), { exists: true, nodes: 0 });
      readerRelease();
      assert.equal(await reader, true);
      // 쓰는 저장 작업이 잠금을 쥔 동안
      const gate = new Promise<void>((done) => (release = done));
      let entered!: () => void;
      const inside = new Promise<void>((done) => (entered = done));
      held = first.transaction(doc, async (tx) => {
        await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content: { 이름: '쓰는 중' }, rev: 'h1' });
        entered();
        await gate;
      });
      await inside;
      // 잠금을 오래 기다리지 않는 쪽은 STORE_BUSY 이고, 기다리는 쪽은 쓰기가 끝난 뒤의 상태를 읽는다
      await assert.rejects(read(second), (e: Error) => e instanceof StoreBusyError);
      let done = false;
      const waiting = read(first).then((r) => ((done = true), r));
      await wait(300);
      assert.equal(done, false, '쓰기가 끝나기를 기다린다');
      await assert.rejects(second.transaction(doc, (tx) => tx.nextId('n'), { readOnly: true }), (e: Error) => e instanceof StoreBusyError || /does not write/.test(e.message));
      release();
      await held;
      assert.deepEqual(await waiting, { exists: true, nodes: 1 });
      assert.deepEqual(await read(second), { exists: true, nodes: 1 });
      await assert.rejects(second.transaction(doc, (tx) => tx.nextId('n'), { readOnly: true }), /A read-only storage transaction of work \S+ does not write/);
    } finally {
      release();
      await held.catch(() => undefined);
      await Promise.all([first.close(), second.close()]);
    }
  });

  test('새 schema 나 데이터베이스를 두 프로세스가 동시에 처음 열어도 마이그레이션은 한 번만 적용되고 번호는 SQLite 와 같다', async () => {
    const own = await db.fresh();
    try {
      const both = await Promise.all([openStorage(own.dsn), openStorage(own.dsn)]);
      assert.deepEqual(await Promise.all(both.map((s) => s.schemaVersion())), [17, 17]);
      await Promise.all(both.map((s) => s.close()));
      const versions = (await queryRows(db.kind, own, 'SELECT version FROM schema_migrations ORDER BY version')).map((r) => Number(r.version));
      assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    } finally {
      await own.drop();
    }
  });

  test('키 칸보다 긴 값은 알아볼 수 있는 글로 거절하고 그 저장 작업은 버려진다', { skip: db.kind === 'postgres' ? 'PostgreSQL 의 글 칸은 길이 한도가 없다' : undefined }, async () => {
    const storage = await openStorage(schema.dsn);
    try {
      const doc = uid('long');
      await assert.rejects(
        storage.transaction(doc, async (tx) => {
          await tx.insertDocument('긴 키', NOW);
          await tx.putCommonRecord({ id: `n${'가'.repeat(400)}`, type: 'node', owner: null, content: {}, rev: 'h1' });
        }),
        /A value is too long/,
      );
      assert.equal((await storage.listDocuments()).some((d) => d.id === doc), false);
    } finally {
      await storage.close();
    }
  });
});

describe('저장 인터페이스: SQLite 만의 것', () => {
  test('DSN 을 고른다. PostgreSQL 은 열지 못하면 비밀번호와 사용자 없이 알리고, 모르는 DSN 은 거절한다', async () => {
    // 실제 서버에 붙지 않도록, 받자마자 끊는 TCP 서버에 붙인다.
    const server = net.createServer((socket) => socket.destroy());
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as AddressInfo).port;
    try {
      await assert.rejects(
        () => openStorage(`postgres://someone:secret-word@127.0.0.1:${port}/aic?options=-c%20search_path%3Dx`),
        (e: Error) =>
          e.message.startsWith(`Could not open PostgreSQL (postgres://127.0.0.1:${port}/aic)`) && !e.message.includes('secret-word') && !e.message.includes('someone') && !e.message.includes('search_path'),
      );
      await assert.rejects(() => openStorage(`postgresql://127.0.0.1:${port}/aic`), /^Error: Could not open PostgreSQL \(postgresql:\/\/127\.0\.0\.1:\d+\/aic\)/);
    } finally {
      server.close();
    }
    assert.equal(describeDsn('postgres://a:b%40c@db.example:5433/aic?sslmode=require&password=z'), 'postgres://db.example:5433/aic');
    assert.equal(describeDsn('sqlite:data/aic.sqlite'), 'sqlite:data/aic.sqlite');
    await assert.rejects(() => openStorage('oracle://localhost/aic'), /Unknown DSN \(oracle\)/);
    await assert.rejects(() => openStorage('sqlite:'), /has no SQLite file/);
    const memory = await openStorage('sqlite::memory:');
    assert.deepEqual(await memory.listDocuments(), []);
    await memory.close();
  });

  test('저장 작업 안에서 Storage 를 다시 부르면 멈추지 않고 바로 거절하고, 그 저장 작업은 버려진다', async () => {
    const storage = await openStorage('sqlite::memory:');
    const doc = uid('d');
    await assert.rejects(
      storage.transaction(doc, async (tx) => {
        await tx.insertDocument('안에서', NOW);
        await storage.participants();
      }),
      /do not call Storage again/,
    );
    assert.deepEqual(await storage.listDocuments(), []);
    // 끝난 저장 작업의 tx 는 쓸 수 없다
    const leaked = await storage.transaction(doc, async (tx) => tx);
    await assert.rejects(() => leaked.insertDocument('밖에서', NOW), /has already ended/);
    assert.deepEqual(await storage.listDocuments(), []);
    await storage.close();
  });

  test('저장한 JSON 칸과 blob 칸은 넣은 글과 바이트 그대로다', async () => {
    const file = sqliteFile();
    const storage = await openStorage(`sqlite:${file}`);
    const doc = uid('d');
    const content = { b: '둘\r\n', a: ['😀', 1e21, null] };
    const text = '그대로\r\n남는 글 é';
    const digest = await storage.transaction(doc, async (tx) => {
      await tx.putCommonRecord({ id: 'n1', type: 'node', owner: null, content, rev: 'h1' });
      return tx.putBlob(text);
    });
    await storage.close();
    const db = new Database(file, { readonly: true });
    const row = db.prepare('SELECT content FROM records WHERE document = ? AND id = ?').get(doc, 'n1') as { content: string };
    const blob = db.prepare('SELECT content FROM blobs WHERE digest = ?').get(digest) as { content: Buffer };
    db.close();
    assert.equal(row.content, JSON.stringify(content));
    assert.equal(Buffer.compare(blob.content, Buffer.from(text, 'utf8')), 0);
  });

  test('두 번째 프로세스는 첫 프로세스가 쓰기를 쥐고 있는 동안 기다렸다가 쓴다', async () => {
    const dsn = `sqlite:${sqliteFile()}`;
    const first = await openStorage(dsn);
    const [docA, docB] = [uid('a'), uid('b')];
    const second = spawnSecond(dsn, docB, 5000);
    await second.next(/^ready/);
    await first.transaction(docA, async (tx) => {
      await tx.insertDocument('첫째', NOW);
      second.send('go');
      await second.next(/^trying/);
      // 둘째가 BEGIN IMMEDIATE 에서 기다리는 동안 쓰기를 쥐고 있는다
      await wait(400);
    });
    const line = await second.next(/^(done|error)/);
    assert.match(line, /^done \d+$/, line);
    const waited = Number(line.split(' ')[1]);
    assert.ok(waited >= 250, `첫째가 끝날 때까지 기다렸다(${waited}ms)`);
    await second.exited;
    const ids = (await first.listDocuments()).map((d) => d.id);
    assert.ok(ids.includes(docA) && ids.includes(docB), ids.join(','));
    await first.close();
  });

  test('두 번째 프로세스가 busy_timeout 을 넘기면 STORE_BUSY 이고 아무것도 쓰지 않는다', async () => {
    const dsn = `sqlite:${sqliteFile()}`;
    const first = await openStorage(dsn);
    const [docA, docB] = [uid('a'), uid('b')];
    const second = spawnSecond(dsn, docB, 200);
    await second.next(/^ready/);
    let line = '';
    await first.transaction(docA, async (tx) => {
      await tx.insertDocument('첫째', NOW);
      second.send('go');
      line = await second.next(/^(done|error)/);
    });
    assert.equal(line, 'error STORE_BUSY');
    await second.exited;
    const ids = (await first.listDocuments()).map((d) => d.id);
    assert.ok(ids.includes(docA));
    assert.ok(!ids.includes(docB));
    await first.close();
  });

  for (const legacy of LEGACY) {
    test(`마이그레이션 앞에 만든 DB(${legacy.name})를 열면 새 DB 와 같은 스키마가 되고 데이터는 그대로다`, async () => {
      const fresh = sqliteFile();
      await (await openStorage(`sqlite:${fresh}`)).close();
      const file = sqliteFile();
      const db = new Database(file);
      legacy.build(db);
      db.prepare('INSERT INTO documents (id, title, created_at) VALUES (?, ?, ?)').run('story-1', '옛 작업', NOW);
      db.prepare('INSERT INTO participants (id, kind, name) VALUES (?, ?, ?)').run('human-1', 'human', '사람');
      db.prepare('INSERT INTO records (document, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?)').run('story-1', 'n1', 'node', 'p1', '{"name":"철수"}', 'h1');
      db.close();

      const storage = await openStorage(`sqlite:${file}`);
      assert.deepEqual(await storage.listDocuments(), [{ id: 'story-1', title: '옛 작업', createdAt: NOW }]);
      assert.deepEqual(await storage.participants(), [{ id: 'human-1', kind: 'human', name: '사람' }]);
      const records = await storage.transaction('story-1', (tx) => tx.commonRecords());
      assert.deepEqual(records, [{ id: 'n1', type: 'node', owner: 'p1', content: { name: '철수' }, rev: 'h1' }]);
      // 더한 칸을 쓰는 쓰기도 된다
      await storage.transaction('story-1', async (tx) => {
        await tx.insertRefs('h1', [{ from: 'n1', to: 'memo1', kind: 'memo_mark', soft: true }], 'x');
        assert.deepEqual(await tx.refsOfRevision('h1'), [{ from: 'n1', to: 'memo1', kind: 'memo_mark', soft: true, extractorVersion: 'x' }]);
      });
      await storage.close();
      // 다시 열어도 그대로다
      await (await openStorage(`sqlite:${file}`)).close();

      const want = schemaOf(fresh);
      const got = schemaOf(file);
      assert.deepEqual(got.versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
      assert.deepEqual(want.versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
      if (legacy.sameOrder) assert.deepEqual(got.tables, want.tables);
      else assert.deepEqual(byName(got.tables), byName(want.tables), '칸 순서만 다르다');
    });
  }
});

type Tables = Record<string, { columns: unknown[]; indexes: unknown[] }>;

/** 표마다의 칸(이름, 형식, NOT NULL, 기본값, 키)과 색인. */
function schemaOf(file: string): { tables: Tables; versions: number[] } {
  const db = new Database(file, { readonly: true });
  const tables: Tables = {};
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  for (const { name } of names) {
    const indexes = (db.prepare(`PRAGMA index_list(${name})`).all() as Array<{ name: string; unique: number; origin: string; partial: number }>)
      .map((i) => ({ name: i.name, unique: i.unique, origin: i.origin, partial: i.partial, columns: (db.prepare(`PRAGMA index_info(${i.name})`).all() as Array<{ name: string }>).map((c) => c.name) }))
      .sort((x, y) => (x.name < y.name ? -1 : 1));
    tables[name] = { columns: db.prepare(`PRAGMA table_info(${name})`).all(), indexes };
  }
  const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);
  db.close();
  return { tables, versions };
}

/** 칸 순서를 빼고 견준다. */
function byName(tables: Tables): Tables {
  const out: Tables = {};
  for (const [name, t] of Object.entries(tables)) {
    const columns = (t.columns as Array<{ cid: number; name: string }>).map(({ cid: _cid, ...c }) => c).sort((x, y) => (x.name < y.name ? -1 : 1));
    out[name] = { columns, indexes: t.indexes };
  }
  return out;
}

/** second-process.ts 를 띄우고 그 줄을 기다린다. */
function spawnSecond(dsn: string, documentId: string, busyTimeoutMs: number) {
  const child = spawn(process.execPath, ['--import', 'tsx', SECOND, dsn, documentId, String(busyTimeoutMs)], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines: string[] = [];
  const waiting: Array<{ pattern: RegExp; done: (line: string) => void }> = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      const w = waiting.findIndex((x) => x.pattern.test(line));
      if (w >= 0) waiting.splice(w, 1)[0].done(line);
      else lines.push(line);
    }
  });
  const exited = new Promise<number | null>((done) => child.on('exit', done));
  return {
    exited,
    send: (line: string) => child.stdin.write(`${line}\n`),
    next: (pattern: RegExp) =>
      new Promise<string>((done, fail) => {
        const i = lines.findIndex((l) => pattern.test(l));
        if (i >= 0) return done(lines.splice(i, 1)[0]);
        waiting.push({ pattern, done });
        exited.then((code) => fail(new Error(`두 번째 프로세스가 ${pattern} 전에 끝났다(${code})`)));
      }),
  };
}


// Sol 의 032 A 구현 리뷰(records/reviews/review032_impl_sol.md)의 반례를 고친 뒤의 기대 동작으로 본다.
describe('저장 인터페이스: Sol 구현 리뷰의 경계', () => {
  test('F1: 저장 작업 안에서 등록한 후속 작업이 commit 이나 rollback 뒤에 Storage 를 부르면 막지 않는다', async () => {
    const storage = await openStorage('sqlite::memory:');
    try {
      let release!: () => void;
      const gate = new Promise<void>((go) => { release = go; });
      let afterCommit!: Promise<unknown>;
      let afterRollback!: Promise<unknown>;
      await storage.transaction('d1', async (tx) => {
        await tx.insertDocument('commit 할 작업', NOW);
        afterCommit = gate.then(() => storage.listDocuments());
      });
      await assert.rejects(
        storage.transaction('d2', async (tx) => {
          await tx.insertDocument('버릴 작업', NOW);
          afterRollback = gate.then(() => storage.listDocuments());
          throw new Error('버린다');
        }),
        /버린다/,
      );
      release();
      assert.deepEqual(((await afterCommit) as Array<{ id: string }>).map((d) => d.id), ['d1']);
      assert.deepEqual(((await afterRollback) as Array<{ id: string }>).map((d) => d.id), ['d1']);
      // 저장 작업이 살아 있는 동안의 재호출은 여전히 바로 거절한다.
      await assert.rejects(
        storage.transaction('d3', async () => {
          await storage.listDocuments();
        }),
        /do not call Storage again/,
      );
    } finally {
      await storage.close();
    }
  });

  test('F2: id 없이 작업 둘을 동시에 만들면 둘 다 다른 id 로 만들어지고, 사용자가 준 id 가 겹칠 때만 INVALID_INPUT 이다', async () => {
    const w = await world();
    try {
      const made = await Promise.all([
        w.engine.createDocument({ participant: AI_ID }, { title: '첫 요청' }),
        w.engine.createDocument({ participant: AI_ID }, { title: '둘째 요청' }),
        w.engine.createDocument({ participant: AI_ID }, { title: '셋째 요청' }),
      ]);
      assert.equal(new Set(made.map((m) => m.documentId)).size, 3);
      assert.equal((await w.storage.listDocuments()).length, 4); // world 가 만든 작업 하나와 셋
      await assert.rejects(
        w.engine.createDocument({ participant: AI_ID }, { title: '같은 id', documentId: made[0].documentId }),
        (e: { code?: string }) => e.code === 'INVALID_INPUT',
      );
    } finally {
      await w.storage.close();
    }
  });

  test('F3: 기본 참여자 초기화를 동시에 불러도 둘 다 성공하고, 사람만 남은 DB 는 다음 초기화에서 AI 가 채워진다', async () => {
    const storage = await openStorage('sqlite::memory:');
    try {
      const auth = new Auth(storage);
      const both = await Promise.all([auth.ensureDefaults(), auth.ensureDefaults()]);
      assert.deepEqual(both.map((r) => r.created).sort(), [false, true]);
      assert.deepEqual((await storage.participants()).map((p) => p.id), [HUMAN_ID, AI_ID]);
    } finally {
      await storage.close();
    }
    const partial = await openStorage('sqlite::memory:');
    try {
      // 사람을 넣고 AI 를 넣기 전에 멈춘 초기화와 같은 상태다.
      await partial.ensureParticipants([{ id: HUMAN_ID, kind: 'human', name: '사람' }]);
      const auth = new Auth(partial);
      assert.deepEqual(await auth.ensureDefaults(), { created: true });
      assert.ok(await partial.participant(AI_ID));
      assert.equal(typeof (await auth.issue(AI_ID)), 'string');
      assert.deepEqual(await auth.ensureDefaults(), { created: false });
    } finally {
      await partial.close();
    }
  });

  test('두 프로세스가 같은 새 SQLite 파일을 동시에 처음 열어도 둘 다 열리고 마이그레이션은 한 번만 적용된다', async () => {
    const file = sqliteFile();
    const opener = path.join(root, 'tests/storage/open-process.ts');
    const run = () =>
      new Promise<string>((done) => {
        const child = spawn(process.execPath, ['--import', 'tsx', opener, `sqlite:${file}`], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        child.stdout.on('data', (b: Buffer) => (out += b.toString()));
        child.on('exit', () => done(out.trim()));
      });
    const results = await Promise.all([run(), run()]);
    assert.deepEqual(results, ['opened', 'opened']);
    const db = new Database(file, { readonly: true });
    try {
      assert.deepEqual(db.prepare('SELECT version FROM schema_migrations').all(), [{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }]);
      assert.equal((db.prepare('SELECT count(*) AS n FROM documents').get() as { n: number }).n, 2);
    } finally {
      db.close();
    }
  });
});
