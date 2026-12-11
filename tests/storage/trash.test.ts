// 휴지통의 저장 층(rawdev 2026-12-11 "작업 지우기는 휴지통으로", 마이그레이션 15). 같은 시험을 저장 구현마다 돌린다. 서버 DB 는 AIC_TEST_DSN(PostgreSQL),
// AIC_TEST_MYSQL_DSN(MySQL), AIC_TEST_MSSQL_DSN(SQL Server)이 있을 때만 돈다(storage.test.ts 와 같다). 휴지통으로 옮기기는 documents.deleted_at 만
// 적고, 영구 삭제는 작업에 매인 표(WORK_TABLES)에서 그 작업의 줄을 모두 지우고 documents 의 줄은 제목을 비우고 purged_at 을 적어 남긴다. 그 줄이
// id 를 쥐어 새 작업이 같은 id 를 받지 않는다. 저장소 옮기기, 내보내기, 가져오기가 그 줄을 다루는 방법도 본다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AI_ID, Auth, copyStorage, Engine, exportStorage, exportWork, importStorage, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { SCHEMA_VERSION, WORK_TABLES } from '../../packages/core/src/store/sql.ts';
import { runner, story } from '../conformance/helpers.ts';
import { fillEveryTable } from './every-table.ts';
import { SERVER_DBS } from './server-dbs.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-trash-store-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const sqliteFile = () => path.join(dir, `db-${randomUUID().slice(0, 8)}.sqlite`);
const AT = '2026-12-11T01:02:03.000Z';
const PURGED_AT = '2026-12-11T04:05:06.000Z';

/** 저장 구현마다 빈 저장소 하나. 서버 DB 는 이 실행만의 schema 나 데이터베이스를 만들고 끝나면 지운다. */
const targets: Array<{ name: string; empty(): Promise<{ dsn: string; drop(): Promise<void> }>; skip?: string }> = [
  { name: 'SQLite', empty: async () => ({ dsn: `sqlite:${sqliteFile()}`, drop: async () => undefined }) },
  ...SERVER_DBS.map((db) => ({ name: `서버 DB(${db.name})`, empty: () => db.fresh(), ...(db.skip ? { skip: db.skip } : {}) })),
];

/** 모든 표의 줄. 표마다 칸 이름과 줄이다. */
async function everyRow(storage: Storage): Promise<Map<string, Array<Record<string, unknown>>>> {
  const out = new Map<string, Array<Record<string, unknown>>>();
  await storage.exportTables(async (b) => {
    const rows = out.get(b.table) ?? [];
    for (const r of b.rows) rows.push(Object.fromEntries(b.columns.map((c, i) => [c, r[i]])));
    out.set(b.table, rows);
  });
  return out;
}

/** 표마다 그 작업의 줄 수. 줄이 없는 표는 빠진다. documents 는 id 로 본다. */
function rowsOf(all: Map<string, Array<Record<string, unknown>>>, doc: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [table, rows] of all) {
    const n = rows.filter((r) => (table === 'documents' ? r.id : r.document) === doc).length;
    if (n > 0) out[table] = n;
  }
  return out;
}

for (const target of targets) {
  describe(`휴지통의 저장 층: ${target.name}`, { skip: target.skip }, () => {
    let place: { dsn: string; drop(): Promise<void> };
    let storage: Storage;
    let engine: Engine;
    before(async () => {
      place = await target.empty();
      storage = await openStorage(place.dsn);
      await new Auth(storage).ensureDefaults();
      engine = new Engine(storage, runner, new Map([[story.manifest.id, story]]));
    });
    after(async () => {
      await storage?.close();
      await place?.drop();
    });
    const make = async (title: string) => (await engine.createDocument({ participant: AI_ID }, { title, plugin: story.manifest.id })).documentId;
    const setDeleted = (id: string, at: string | null) => storage.transaction(id, (tx) => tx.setDocumentDeleted(at));

    test('마이그레이션 15 가 documents.deleted_at 과 purged_at 을 더한다. 작업에 매인 표(WORK_TABLES)는 모두 document 칸이 있다', async () => {
      assert.equal(SCHEMA_VERSION, 15);
      assert.equal(await storage.schemaVersion(), 15);
      const tables = new Map((await storage.tables()).map((t) => [t.name, t.columns]));
      assert.ok(tables.get('documents')!.includes('deleted_at'), 'documents.deleted_at');
      assert.ok(tables.get('documents')!.includes('purged_at'), 'documents.purged_at');
      for (const t of WORK_TABLES) assert.ok(tables.get(t)?.includes('document'), `${t}.document`);
      // 저장소 전체의 표만 빠진다
      assert.deepEqual([...tables.keys()].filter((t) => !WORK_TABLES.includes(t)).sort(), ['access_keys', 'blobs', 'documents', 'participants', 'storage_plugins']);
    });

    test('휴지통으로 옮긴 작업은 listDocuments 와 screenPlugins 에서 빠지고 trashedDocuments 에 옮긴 때와 함께 나온다. documentCount 는 그대로다. 되살리면 돌아온다', async () => {
      const kept = await make('남는 작업');
      const gone = await make('휴지통 갈 작업');
      const count = await storage.documentCount();
      assert.deepEqual(await storage.screenPlugins(), [story.manifest.id]);
      assert.equal(await setDeleted(gone, AT), true);
      const live = (await storage.listDocuments()).map((d) => d.id);
      assert.ok(live.includes(kept) && !live.includes(gone), JSON.stringify(live));
      const trashed = await storage.trashedDocuments();
      assert.deepEqual(
        trashed.filter((d) => d.id === gone).map((d) => ({ id: d.id, title: d.title, deletedAt: d.deletedAt })),
        [{ id: gone, title: '휴지통 갈 작업', deletedAt: AT }],
      );
      assert.equal(trashed.some((d) => d.id === kept), false);
      // 휴지통의 작업도 id 를 쥐고 데이터가 남아 있으므로 수에 든다(새 작업의 id 와 저장소 빼기의 확인)
      assert.equal(await storage.documentCount(), count);
      assert.equal((await storage.transaction(gone, (tx) => tx.document()))?.deletedAt, AT);
      assert.equal(await storage.transaction(gone, (tx) => tx.documentExists()), true);
      // 남은 작업의 화면이 같은 플러그인을 쓰므로 그대로다. 남은 작업도 옮기면 빠진다
      assert.deepEqual(await storage.screenPlugins(), [story.manifest.id]);
      await setDeleted(kept, AT);
      assert.deepEqual(await storage.listDocuments(), []);
      assert.deepEqual(await storage.screenPlugins(), [], '휴지통의 작업의 화면은 켤 때 받을 플러그인에 들지 않는다');
      // 되살리기
      await setDeleted(kept, null);
      assert.equal(await setDeleted(gone, null), true);
      const back = (await storage.listDocuments()).filter((d) => d.id === gone);
      assert.deepEqual(Object.keys(back[0]).sort(), ['createdAt', 'id', 'title'], '되살린 작업의 줄에는 deletedAt 이 없다');
      assert.equal((await storage.trashedDocuments()).some((d) => d.id === gone), false);
      assert.equal(await setDeleted('doc-none', AT), false, '없는 작업은 false');
    });

    test('영구 삭제는 그 작업의 줄을 작업에 매인 모든 표에서 지우고 documents 의 줄은 제목을 비워 남긴다. 다른 작업과 저장소 전체의 표(참여자, 접속 키, blob, 플러그인 목록)는 그대로 둔다', async () => {
      const doc = `every-${randomUUID().slice(0, 6)}`;
      await fillEveryTable(storage, doc);
      // fillEveryTable 이 채우지 않는 작업 폴더의 줄. 영구 삭제는 이 연결만 지우고 폴더의 파일은 건드리지 않는다
      await storage.transaction(doc, (tx) => tx.setWorkFolder('computer-x', path.join(dir, 'work-folder'), AT));
      const other = await make('다른 작업');
      await setDeleted(doc, AT);
      const before = await everyRow(storage);
      const mine = rowsOf(before, doc);
      // 시험이 뜻이 있으려면 작업에 매인 모든 표에 그 작업의 줄이 있어야 한다
      for (const t of WORK_TABLES) assert.ok(mine[t] > 0, `${t} 에 ${doc} 의 줄이 있다`);
      const otherBefore = rowsOf(before, other);
      const count = await storage.documentCount();
      const out = await storage.transaction(doc, (tx) => tx.purgeDocument(PURGED_AT));
      // 지운 줄 수에 documents 의 줄은 들지 않는다(남긴다)
      assert.equal(out.rows, Object.values(mine).reduce((a, b) => a + b, 0) - 1);
      // fillEveryTable 의 큰 파일(file-10)은 원본을 지운 줄이라 지울 원본이 없다
      assert.deepEqual(out.largeDigests, []);
      const afterRows = await everyRow(storage);
      assert.deepEqual(rowsOf(afterRows, doc), { documents: 1 }, `${doc} 의 줄은 documents 에만 남는다`);
      const kept = afterRows.get('documents')!.find((r) => r.id === doc)!;
      assert.equal(kept.title, '', '제목은 비운다');
      assert.equal(kept.purged_at, PURGED_AT);
      assert.equal(kept.deleted_at, AT, '휴지통으로 옮긴 때는 그대로 둔다');
      assert.deepEqual(rowsOf(afterRows, other), otherBefore);
      for (const t of ['participants', 'access_keys', 'blobs', 'storage_plugins']) assert.equal(afterRows.get(t)?.length ?? 0, before.get(t)?.length ?? 0, t);
      // 줄은 있지만 작업은 없다. 목록 셋 가운데 removedDocuments 에만 나오고, 수에는 든다
      assert.equal(await storage.transaction(doc, (tx) => tx.documentExists()), false);
      const row = await storage.transaction(doc, (tx) => tx.document());
      assert.deepEqual({ id: row?.id, title: row?.title, deletedAt: row?.deletedAt, purgedAt: row?.purgedAt }, { id: doc, title: '', deletedAt: AT, purgedAt: PURGED_AT });
      assert.equal((await storage.listDocuments()).some((d) => d.id === doc), false);
      assert.equal((await storage.trashedDocuments()).some((d) => d.id === doc), false);
      assert.deepEqual((await storage.removedDocuments()).filter((d) => d.id === doc).map((d) => d.purgedAt), [PURGED_AT]);
      assert.equal(await storage.documentCount(), count);
      // 영구 삭제한 작업은 되살리거나 다시 휴지통으로 옮기지 못한다
      assert.equal(await setDeleted(doc, null), false);
      assert.equal(await setDeleted(doc, AT), false);
      assert.equal((await storage.transaction(doc, (tx) => tx.document()))?.purgedAt, PURGED_AT);
    });

    test('영구 삭제한 id 는 새 작업이 받지 않는다. 그 작업의 캐시도 남지 않는다', async () => {
      const id = await make('지우고 다시 만들 작업');
      // 캐시를 채운다
      assert.equal((await storage.transaction(id, (tx) => tx.commonRecords())).length > 0, true);
      await setDeleted(id, AT);
      await storage.transaction(id, (tx) => tx.purgeDocument(PURGED_AT));
      assert.equal(await storage.transaction(id, (tx) => tx.documentExists()), false);
      assert.deepEqual(await storage.transaction(id, (tx) => tx.commonRecords()), []);
      // 자동으로 고르는 id(doc-<줄 수 + 1>)는 지운 작업의 것이 아니다. 이 엔진에는 작업 폴더가 없어 기본 폴더로 건너뛰지 않는다
      const next = await make('다음 작업');
      assert.notEqual(next, id);
      assert.equal((await storage.transaction(id, (tx) => tx.document()))?.purgedAt, PURGED_AT, '지운 작업의 줄은 그대로다');
      // 그 id 를 직접 주어도 만들지 않는다
      await assert.rejects(
        engine.createDocument({ participant: AI_ID }, { title: '같은 id 의 새 작업', plugin: story.manifest.id, documentId: id }),
        (e: Error & { reason?: string }) => e.reason === 'purged' && /deleted permanently/.test(e.message),
      );
      assert.equal((await storage.transaction(id, (tx) => tx.document()))?.title, '');
    });

    test('마지막에 만든 작업을 영구 삭제해도 다음 작업은 그 번호를 받지 않는다', async () => {
      const last = await make('마지막 작업');
      await setDeleted(last, AT);
      await storage.transaction(last, (tx) => tx.purgeDocument(PURGED_AT));
      const next = await make('그다음 작업');
      assert.notEqual(next, last);
      assert.equal(Number(next.replace(/^doc-/, '')), Number(last.replace(/^doc-/, '')) + 1);
    });

    test('저장소 옮기기는 영구 삭제한 줄도 옮겨 옮긴 곳에서도 그 id 를 쥔다. 전체 내보내기는 그 줄을 담되 작업 수에 넣지 않고, 작업 하나 내보내기는 거절한다', async () => {
      const id = await make('옮길 저장소의 지운 작업');
      await setDeleted(id, AT);
      await storage.transaction(id, (tx) => tx.purgeDocument(PURGED_AT));
      const copied = await openStorage(`sqlite:${sqliteFile()}`);
      try {
        await copyStorage(storage, copied);
        assert.equal(await copied.documentCount(), await storage.documentCount());
        assert.equal((await copied.transaction(id, (tx) => tx.document()))?.purgedAt, PURGED_AT);
        assert.equal(await copied.transaction(id, (tx) => tx.documentExists()), false);
        assert.equal((await copied.listDocuments()).some((d) => d.id === id), false);
        const next = await new Engine(copied, runner, new Map([[story.manifest.id, story]])).createDocument({ participant: AI_ID }, { title: '옮긴 곳의 새 작업', plugin: story.manifest.id });
        assert.notEqual(next.documentId, id);
      } finally {
        await copied.close();
      }
      const file = path.join(dir, `all-${randomUUID().slice(0, 8)}.sqlite`);
      const out = await exportStorage(storage, file);
      const purged = (await storage.removedDocuments()).filter((d) => d.purgedAt).length;
      assert.ok(purged >= 1);
      assert.equal(out.works, (await storage.documentCount()) - purged, '작업 수에 영구 삭제한 줄은 들지 않는다');
      const inFile = new Database(file, { readonly: true });
      assert.deepEqual(inFile.prepare('SELECT title, purged_at FROM documents WHERE id = ?').get(id), { title: '', purged_at: PURGED_AT });
      inFile.close();
      await assert.rejects(exportWork(storage, id, path.join(dir, `one-${randomUUID().slice(0, 8)}.sqlite`)), (e: Error & { reason?: string }) => e.reason === 'purged');
    });

    test('가져오기는 파일의 영구 삭제한 줄을 넣지 않고 휴지통의 작업은 휴지통 밖으로 넣는다. 가져온 작업은 이 저장소의 영구 삭제한 id 를 받지 않는다', async () => {
      // 이 저장소: 영구 삭제한 작업 하나
      const mine = await make('이 저장소의 지운 작업');
      await setDeleted(mine, AT);
      await storage.transaction(mine, (tx) => tx.purgeDocument(PURGED_AT));
      // 다른 저장소: 같은 id 의 살아 있는 작업, 휴지통의 작업, 영구 삭제한 작업
      const otherFile = sqliteFile();
      const other = await openStorage(`sqlite:${otherFile}`);
      const file = path.join(dir, `in-${randomUUID().slice(0, 8)}.sqlite`);
      let ids: { live: string; trashed: string; purged: string };
      try {
        await new Auth(other).ensureDefaults();
        const otherEngine = new Engine(other, runner, new Map([[story.manifest.id, story]]));
        const create = async (title: string, documentId?: string) =>
          (await otherEngine.createDocument({ participant: AI_ID }, { title, plugin: story.manifest.id, ...(documentId ? { documentId } : {}) })).documentId;
        ids = { live: await create('가져올 작업', mine), trashed: await create('휴지통에서 가져올 작업'), purged: await create('가져오지 않을 작업') };
        await other.transaction(ids.trashed, (tx) => tx.setDocumentDeleted(AT));
        await other.transaction(ids.purged, (tx) => tx.setDocumentDeleted(AT));
        await other.transaction(ids.purged, (tx) => tx.purgeDocument(PURGED_AT));
        await exportStorage(other, file);
      } finally {
        await other.close();
      }
      const count = await storage.documentCount();
      const result = await importStorage(storage, file);
      assert.deepEqual(result.works.map((w) => w.from).sort(), [ids.live, ids.trashed].sort(), '영구 삭제한 줄은 가져오지 않는다');
      const live = result.works.find((w) => w.from === ids.live)!;
      assert.notEqual(live.id, mine, '이 저장소의 영구 삭제한 id 를 받지 않는다');
      assert.equal(live.newId, true);
      assert.equal(await storage.documentCount(), count + 2);
      const listed = (await storage.listDocuments()).map((d) => d.id);
      for (const w of result.works) assert.ok(listed.includes(w.id), `${w.id} 가 작업 목록에 있다`);
      assert.equal((await storage.transaction(result.works.find((w) => w.from === ids.trashed)!.id, (tx) => tx.document()))?.deletedAt, undefined);
      assert.equal((await storage.transaction(mine, (tx) => tx.document()))?.purgedAt, PURGED_AT, '이 저장소의 지운 작업은 그대로다');
    });
  });
}

test('마이그레이션 15: 옛 SQLite 저장소(마이그레이션 14 까지)를 열면 documents.deleted_at 과 purged_at 을 더하고 옛 작업은 휴지통 밖이다', async () => {
  const file = sqliteFile();
  const first = await openStorage(`sqlite:${file}`);
  await new Auth(first).ensureDefaults();
  const made = await new Engine(first, runner, new Map([[story.manifest.id, story]])).createDocument({ participant: AI_ID }, { title: '옛 작업', plugin: story.manifest.id });
  await first.close();
  // 마이그레이션 15 앞으로 돌린다
  const db = new Database(file);
  db.exec('ALTER TABLE documents DROP COLUMN deleted_at');
  db.exec('ALTER TABLE documents DROP COLUMN purged_at');
  db.exec('DELETE FROM schema_migrations WHERE version >= 15');
  db.close();
  const old = new Database(file, { readonly: true });
  assert.equal((old.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>).some((c) => c.name === 'deleted_at' || c.name === 'purged_at'), false);
  old.close();
  const reopened = await openStorage(`sqlite:${file}`);
  try {
    assert.equal(await reopened.schemaVersion(), 15);
    assert.deepEqual((await reopened.listDocuments()).map((d) => d.id), [made.documentId]);
    assert.deepEqual(await reopened.trashedDocuments(), []);
    assert.deepEqual(await reopened.removedDocuments(), []);
    assert.equal(await reopened.transaction(made.documentId, (tx) => tx.documentExists()), true);
    assert.equal(await reopened.transaction(made.documentId, (tx) => tx.setDocumentDeleted(AT)), true);
    assert.deepEqual(await reopened.listDocuments(), []);
  } finally {
    await reopened.close();
  }
});
