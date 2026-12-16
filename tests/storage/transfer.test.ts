// 저장소 전체 내보내기와 가져오기(032 2.3절 6번, transfer.ts). 내보낸 파일을 다른 저장소에 가져오면 작업마다 읽기(read_concept,
// 화면의 메모함, read_changes, history)가 같고, 작업 id 와 이름이 겹치면 새 id 와 " (imported)" 을 받으며, 참여자는 같은 id 와 같은 종류면
// 그대로 쓰고, blob 은 다시 넣지 않는다. 거절할 파일과 확인에 실패한 가져오기는 아무것도 남기지 않는다. 화면 API 는 사람 키로만 된다.
// SQLite 는 늘 돌고, 서버 DB 는 AIC_TEST_DSN(MySQL 은 AIC_TEST_MYSQL_DSN, SQL Server 는 AIC_TEST_MSSQL_DSN)이 있을 때 이 시험만의 schema 나 데이터베이스에서 돈다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { AI_ID, Auth, Engine, exportStorage, exportWork, HUMAN_ID, importStorage, openStorage, Reads, TransferError, type Storage } from '../../packages/core/src/index.ts';
import { BYTES, fillEveryTable } from './every-table.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { ok, runner, world, type World } from '../conformance/helpers.ts';
import { SERVER_DBS } from './server-dbs.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tree = runner.load(path.join(root, 'packages/plugin-tree'));
const plugins = new Map([[tree.manifest.id, tree]]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-transfer-'));
let n = 0;
const file = (name: string) => path.join(dir, `${(n += 1)}-${name}.sqlite`);
const IMAGE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** 노드, 메모, 스티커, 지운 메모, 사람의 아직 공통에 들지 않은 변경이 있는 작업 하나. */
async function fill(w: World, documentId: string, label: string) {
  const ai = { ...w.ai, documentId };
  const human = { ...w.human, documentId, tool: { name: 'host' } };
  const latest = () => w.storage.transaction(documentId, async (t) => (await t.latestRevision())!);
  const apply = async (who: typeof ai, steps: unknown[]) => ok(await w.engine.apply(who, { requestId: `${label}-${(n += 1)}`, base: await latest(), steps: steps as never }));
  const rootNode = (await apply(ai, [{ op: 'node.add', as: '$r', input: { title: `${label} 뿌리` } }])).ids.$r;
  const nodes: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    nodes.push((await apply(ai, [{ op: 'node.add', as: '$n', input: { parent: rootNode, title: `${label} 노드 ${i}` } }])).ids.$n);
    await apply(human, [
      { op: 'core.memo.add', as: '$m', input: { text: `[${label} 노드 ${i}](${nodes[i]}) 의 메모` } },
      { op: 'sticker.add', input: { memo: '$m', node: nodes[i] } },
    ]);
  }
  await apply(ai, [{ op: 'node.remove', input: { node: nodes[0] } }]);
  await apply(human, [{ op: 'node.update', input: { node: nodes[2], title: `${label} 사람이 고침` } }]);
  // 메모의 그림처럼 바이트 그대로의 blob 과 글 blob
  await w.storage.transaction(documentId, async (t) => {
    await t.putBlobBytes(IMAGE);
    await t.putBlob(`${label} 재료 글`);
  });
}

/** 같은 작업의 읽기. 화면이 다시 읽는 것과 AI 가 읽는 것, 몇 revision 의 history 다. */
async function reads(storage: Storage, documentId: string) {
  const r = new Reads(new Engine(storage, runner, plugins, () => '2026-11-18T00:00:00.000Z'));
  const ai = { documentId, participant: AI_ID, tool: { name: 'test-ai' } };
  const human = { documentId, participant: HUMAN_ID, tool: { name: 'host' } };
  const all = await storage.transaction(documentId, (t) => t.allRevisions());
  return {
    concept: await r.readConcept(ai, null, null, { memos: 'all' }),
    screen: await r.readConcept(human, null, null, { forScreen: true }),
    memos: await r.readMemos(human),
    changes: await r.readChanges(ai, null),
    history: [await r.readHistory(ai, all[1].id), await r.readHistory(ai, all[Math.floor(all.length / 2)].id), await r.readHistory(ai, all[all.length - 1].id)],
  };
}

/** JSON 으로 옮긴 것. undefined 칸이 빠진다. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 작업 id 가 바뀐 작업의 읽기는 글 속의 작업 id 만 다르다. */
function renamedId<T>(value: T, from: string, to: string): T {
  return JSON.parse(JSON.stringify(value).split(from).join(to)) as T;
}

const count = (storage: Storage) => storage.documentCount();

let source: World;
let sourceFile: string;
let exported: string;
let sourceReads: Record<string, Awaited<ReturnType<typeof reads>>>;

before(async () => {
  sourceFile = file('source');
  source = await world(`sqlite:${sourceFile}`, [tree]);
  await source.storage.ensureParticipants([{ id: 'ai-2', kind: 'ai', name: '둘째 AI' }]);
  await new Auth(source.storage).issue(HUMAN_ID);
  const second = await source.engine.createDocument({ participant: AI_ID }, { title: '둘째 작업', plugin: tree.manifest.id });
  await fill(source, source.documentId, '첫째');
  await fill(source, second.documentId, '둘째');
  exported = file('exported');
  const r = await exportStorage(source.storage, exported);
  assert.equal(r.works, 2);
  sourceReads = { [source.documentId]: await reads(source.storage, source.documentId), [second.documentId]: await reads(source.storage, second.documentId) };
});
after(async () => {
  await source?.storage.close();
  // 열린 파일이 모두 닫힌 뒤에 지운다(Windows 는 열린 파일을 지우지 못한다)
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('전체 내보내기', () => {
  test('보통의 AIC SQLite 파일이고 모든 작업과 참여자와 blob 이 들고 접속 키는 없다. 있는 파일은 덮어쓰지 않는다', async () => {
    const db = new Database(exported, { readonly: true });
    try {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      assert.equal(n('SELECT count(*) AS n FROM documents'), 2);
      assert.equal(n('SELECT count(*) AS n FROM access_keys'), 0, '접속 키의 해시는 넣지 않는다');
      assert.equal(n("SELECT count(*) AS n FROM participants WHERE id = 'ai-2'"), 1);
      assert.equal(n('SELECT count(*) AS n FROM blobs'), 3, '그림 하나와 글 둘');
      assert.ok(n('SELECT max(version) AS n FROM schema_migrations') >= 8);
    } finally {
      db.close();
    }
    const before = fs.readFileSync(exported);
    await assert.rejects(exportStorage(source.storage, exported), (e: Error) => e instanceof TransferError && e.code === 'INVALID_INPUT' && /It is not overwritten/.test(e.message));
    assert.ok(fs.readFileSync(exported).equals(before), '있던 파일은 그대로다');
  });
});

const targets: Array<{ name: string; open: () => Promise<{ dsn: string; drop(): Promise<void> }>; skip?: string }> = [
  { name: 'SQLite', open: async () => ({ dsn: `sqlite:${file('target')}`, drop: async () => undefined }) },
  ...SERVER_DBS.map((db) => ({ name: `서버 DB(${db.name})`, open: () => db.fresh(), ...(db.skip ? { skip: db.skip } : {}) })),
];

for (const target of targets) {
  describe(`전체 가져오기: ${target.name}`, { skip: target.skip }, () => {
    let place: { dsn: string; drop(): Promise<void> };
    let storage: Storage;
    before(async () => {
      place = await target.open();
      storage = await openStorage(place.dsn);
      // 같은 id 와 같은 종류의 참여자는 그대로 쓴다. 이 저장소에는 둘째 AI 가 없다. 이름은 새 코어의 기본 이름이라 읽기가 같다(999 4.2절)
      await storage.ensureParticipants([
        { id: HUMAN_ID, kind: 'human', name: 'Person' },
        { id: AI_ID, kind: 'ai', name: 'AI' },
      ]);
    });
    after(async () => {
      await storage?.close();
      await place?.drop();
    });

    test('빈 저장소에 가져오면 id 와 이름이 그대로이고 작업마다 읽기가 내보낸 저장소와 같다. 다시 내보내 다시 가져와도 같다', async () => {
      const checked = await importStorage(storage, exported, { check: true });
      assert.equal(checked.checked, true);
      assert.equal(await count(storage), 0, '확인만 하면 아무것도 넣지 않는다');
      const r = await importStorage(storage, exported);
      assert.deepEqual(
        r.works.map((w) => [w.from, w.id, w.title, w.newId, w.renamed]),
        [
          [source.documentId, source.documentId, '시험', false, false],
          ['doc-2', 'doc-2', '둘째 작업', false, false],
        ],
      );
      assert.deepEqual(r.participants.mapped.sort(), [AI_ID, HUMAN_ID]);
      assert.deepEqual(r.participants.added, [{ id: 'ai-2', kind: 'ai', name: '둘째 AI' }]);
      assert.deepEqual(r.blobs, { reused: 0, added: 3 });
      assert.deepEqual(r.plugins.map((p) => [p.plugin, p.action]), [[tree.manifest.id, 'added']]);
      assert.deepEqual(await storage.storagePlugins(), [{ plugin: tree.manifest.id, version: tree.manifest.version }]);
      for (const [id, want] of Object.entries(sourceReads)) assert.deepEqual(await reads(storage, id), want, `${id} 의 읽기`);

      // 이 저장소에서 다시 내보낸 파일을 새 SQLite 저장소에 가져와도 같다(서버 DB 에서 내보내기)
      const again = file('again');
      await exportStorage(storage, again);
      const third = await openStorage(`sqlite:${file('third')}`);
      try {
        await importStorage(third, again);
        for (const [id, want] of Object.entries(sourceReads)) assert.deepEqual(await reads(third, id), want, `다시 내보낸 ${id} 의 읽기`);
      } finally {
        await third.close();
      }
    });

    test('id 와 이름이 겹치면 새 id 와 " (imported)", " (imported 2)" 를 받고, blob 은 다시 넣지 않으며, 읽기는 작업 id 만 다르다', async () => {
      const second = await importStorage(storage, exported);
      assert.deepEqual(
        second.works.map((w) => [w.from, w.id, w.title, w.newId, w.renamed]),
        [
          [source.documentId, 'doc-3', '시험 (imported)', true, true],
          ['doc-2', 'doc-4', '둘째 작업 (imported)', true, true],
        ],
      );
      assert.deepEqual(second.blobs, { reused: 3, added: 0 });
      assert.deepEqual(second.participants.added, [], '둘째 AI 는 앞에서 더했다');
      const third = await importStorage(storage, exported);
      assert.deepEqual(third.works.map((w) => [w.id, w.title]), [['doc-5', '시험 (imported 2)'], ['doc-6', '둘째 작업 (imported 2)']]);
      assert.equal(await count(storage), 6);
      const titles = (await storage.listDocuments()).map((d) => d.title).sort();
      assert.deepEqual(titles, ['둘째 작업', '둘째 작업 (imported)', '둘째 작업 (imported 2)', '시험', '시험 (imported)', '시험 (imported 2)'].sort());
      // 글 속의 작업 id 를 바꿔 견주므로 두 쪽 모두 JSON 으로 옮긴 것(undefined 칸이 빠진 것)을 견준다
      assert.deepEqual(plain(await reads(storage, 'doc-3')), renamedId(sourceReads[source.documentId], source.documentId, 'doc-3'));
      assert.deepEqual(plain(await reads(storage, 'doc-4')), renamedId(sourceReads['doc-2'], 'doc-2', 'doc-4'));
    });

    test('같은 id 의 참여자가 종류가 다르면 거절하고, 다시 읽은 것이 다르면 넣은 것을 모두 버린다', async () => {
      const before = await count(storage);
      // 파일 쪽 참여자의 종류를 바꾼 사본
      const clash = file('clash');
      fs.copyFileSync(exported, clash);
      const db = new Database(clash);
      db.prepare("UPDATE participants SET kind = 'human' WHERE id = 'ai-2'").run();
      db.close();
      await assert.rejects(importStorage(storage, clash), (e: Error) => e instanceof TransferError && e.code === 'INVALID_INPUT' && /Participant ai-2/.test(e.message));
      assert.equal(await count(storage), before);

      // 넣을 때 변경 한 줄을 빠뜨리는 저장소. 확인이 잡아 모두 버린다
      const dropping = new Proxy(storage, {
        get(t, prop) {
          if (prop === 'appendTables') {
            return (work: Parameters<Storage['appendTables']>[0]) =>
              t.appendTables((append) => work({ ...append, put: (b) => append.put(b.table === 'changes' ? { ...b, rows: b.rows.slice(1) } : b) }));
          }
          const v = Reflect.get(t, prop, t) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
      await assert.rejects(importStorage(dropping, exported), (e: Error) => e instanceof TransferError && e.code === 'INVALID_STATE' && /changes/.test(e.message) && /Everything added was discarded/.test(e.message));
      assert.equal(await count(storage), before, '확인에 실패하면 아무것도 남지 않는다');
    });

    test('AIC 의 SQLite 파일이 아니거나, 스키마 버전이 다르거나, 작업이 없는 파일은 거절한다', async () => {
      const before = await count(storage);
      const junk = file('junk');
      fs.writeFileSync(junk, 'SQLite 파일이 아닌 글');
      await assert.rejects(importStorage(storage, junk), (e: Error) => e instanceof TransferError && /not an AIC SQLite storage file/.test(e.message));
      const newer = file('newer');
      fs.copyFileSync(exported, newer);
      const db = new Database(newer);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (99, 'x')").run();
      db.close();
      await assert.rejects(importStorage(storage, newer), (e: Error) => e instanceof TransferError && /schema version of the file \(99\)/.test(e.message));
      const empty = await openStorage(`sqlite:${file('empty-source')}`);
      const emptyFile = file('empty');
      try {
        await exportStorage(empty, emptyFile);
      } finally {
        await empty.close();
      }
      await assert.rejects(importStorage(storage, emptyFile), (e: Error) => e instanceof TransferError && /The file has no works/.test(e.message));
      assert.equal(await count(storage), before);
    });
  });
}

describe('작업 하나 내보내기(032 35절)', () => {
  const sha = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
  const T = '2026-11-25T00:00:00.000Z';
  let storage: Storage;
  let sourcePath: string;
  let one: string;
  let result: Awaited<ReturnType<typeof exportWork>>;

  before(async () => {
    sourcePath = file('work-source');
    storage = await openStorage(`sqlite:${sourcePath}`);
    await fillEveryTable(storage, 'doc-a');
    // 이 작업과 상관없는 참여자. 다른 사람에게 줄 파일에 이름이 실리지 않아야 한다
    await storage.ensureParticipants([{ id: 'ai-other', kind: 'ai', name: '다른 작업의 AI' }]);
    // 메모의 그림(JSON 칸 안의 지문)과 이 작업이 쓰는 플러그인
    await storage.transaction('doc-a', async (tx) => {
      await tx.putCommonRecord({ id: 'memo-image', type: 'memo', owner: null, content: { text: '그림', external: { image: { digest: sha(BYTES), mediaType: 'image/png' } } }, rev: 'h1' });
      await tx.putCommonRecord({ id: 'p1', type: 'instance', owner: null, content: { package: 'aic.tree', version: '0.1.0' }, rev: 'h1' });
    });
    // 다른 작업과 그 작업만 가리키는 blob
    await storage.transaction('doc-b', async (tx) => {
      await tx.insertDocument('다른 작업', T);
      const digest = await tx.putBlob('다른 작업의 결과물');
      await tx.insertOutput({ id: 'out1', instance: 'p1', base: 'h1', format: 'html', mediaType: 'text/html', fileName: 'b.html', digest, bytes: 3, basis: null, createdBy: 'ai-9', createdAt: T });
    });
    one = file('work');
    result = await exportWork(storage, 'doc-a', one);
  });
  after(async () => {
    await storage?.close();
  });

  test('그 작업의 줄과 그 줄이 가리키는 blob, 그 작업이 쓰는 플러그인만 들고 접속 키는 없다', async () => {
    const db = new Database(one, { readonly: true });
    const all = new Database(sourcePath, { readonly: true });
    try {
      const n = (d: Database.Database, sql: string, ...a: unknown[]) => (d.prepare(sql).get(...a) as { n: number }).n;
      assert.deepEqual(db.prepare('SELECT id FROM documents').all(), [{ id: 'doc-a' }]);
      assert.equal(n(db, 'SELECT count(*) AS n FROM access_keys'), 0);
      let withRows = 0;
      for (const t of await storage.tables()) {
        if (!t.columns.includes('document')) continue;
        // 작업 폴더의 경로는 그 컴퓨터의 것이라 어떤 내보내기에도 넣지 않는다(work-folder.md 4절 4번). 작업마다 들어올 수 있는 원격 참여자도
        // 그 코어의 remote-<n> 이라 넣지 않는다(cursor.md 13절 10번)
        if (t.name === 'work_folders' || t.name === 'work_access') {
          assert.equal(n(db, `SELECT count(*) AS n FROM ${t.name}`), 0);
          assert.equal(result.rows[t.name], undefined);
          continue;
        }
        const want = n(all, `SELECT count(*) AS n FROM ${t.name} WHERE document = ?`, 'doc-a');
        assert.equal(n(db, `SELECT count(*) AS n FROM ${t.name}`), want, `${t.name} 의 줄 수`);
        assert.equal(n(db, `SELECT count(*) AS n FROM ${t.name} WHERE document <> ?`, 'doc-a'), 0, `${t.name} 에 다른 작업의 줄이 없다`);
        assert.equal(result.rows[t.name], want);
        if (want > 0) withRows += 1;
      }
      assert.ok(withRows >= 20, `작업에 매인 표 대부분에 줄이 있다(${withRows})`);
      // 가리키는 blob 만. 아무도 가리키지 않는 것과 다른 작업의 것은 없다
      const digests = (db.prepare('SELECT digest FROM blobs ORDER BY digest').all() as Array<{ digest: string }>).map((r) => r.digest);
      assert.deepEqual(digests, [sha(''), sha(BYTES)].sort());
      assert.equal(result.blobs, 2);
      assert.ok((db.prepare('SELECT content FROM blobs WHERE digest = ?').get(sha(BYTES)) as { content: Buffer }).content.equals(BYTES));
      assert.deepEqual(db.prepare('SELECT plugin, version FROM storage_plugins').all(), [{ plugin: 'aic.tree', version: '0.1.0' }]);
      // 참여자는 그 작업의 줄에 나오는 것만. 상관없는 참여자의 이름은 파일에 없다
      assert.deepEqual((db.prepare('SELECT id FROM participants ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id), ['ai-9', 'human-x']);
      assert.equal(fs.readFileSync(one).includes(Buffer.from('다른 작업의 AI', 'utf8')), false);
      assert.deepEqual(result.plugins, [{ plugin: 'aic.tree', version: '0.1.0' }]);
      // 시험 데이터의 결과물은 내용을 넣지 않은 지문을 가리킨다. 그런 것은 알린다
      assert.ok(result.missing.some((m) => m.startsWith('artifacts.digest ')) && result.missing.some((m) => m.startsWith('outputs.digest ')), result.missing.join(', '));
      assert.equal(result.title.startsWith('모든 표'), true);
    } finally {
      db.close();
      all.close();
    }
  });

  test('없는 작업과 이미 있는 파일은 거절하고 파일을 남기지 않는다', async () => {
    const none = file('none');
    await assert.rejects(exportWork(storage, '없는 작업', none), (e: Error) => e instanceof TransferError && e.code === 'INVALID_INPUT' && /is not in this storage/.test(e.message));
    assert.equal(fs.existsSync(none), false);
    const before = fs.readFileSync(one);
    await assert.rejects(exportWork(storage, 'doc-a', one), (e: Error) => e instanceof TransferError && /It is not overwritten/.test(e.message));
    assert.ok(fs.readFileSync(one).equals(before));
  });

  test('다른 저장소에 가져오면 결과물과 그림이 그대로이고, 같은 저장소에 가져오면 새 id 와 " (imported)" 을 받는다', async () => {
    const target = await openStorage(`sqlite:${file('work-target')}`);
    try {
      const r = await importStorage(target, one);
      assert.deepEqual(r.works.map((w) => [w.id, w.newId, w.renamed]), [['doc-a', false, false]]);
      assert.deepEqual(r.blobs, { reused: 0, added: 2 });
      assert.deepEqual(await target.storagePlugins(), [{ plugin: 'aic.tree', version: '0.1.0' }]);
      const read = (s: Storage, id: string) =>
        s.transaction(id, async (tx) => ({ outputs: await tx.outputs(), artifacts: await tx.artifacts(), records: await tx.commonRecords(), all: await tx.allRevisions(), image: await tx.blobBytes(sha(BYTES)), reports: await tx.reports('rep2') }));
      const [got, want] = [await read(target, 'doc-a'), await read(storage, 'doc-a')];
      assert.deepEqual(got, want);
      assert.ok(got.image?.equals(BYTES));
      assert.equal(await target.documentCount(), 1, '다른 작업은 오지 않는다');
    } finally {
      await target.close();
    }
    const again = await importStorage(storage, one);
    assert.deepEqual(again.works.map((w) => [w.newId, w.renamed, w.title.endsWith(' (imported)')]), [[true, true, true]]);
    assert.deepEqual(again.blobs, { reused: 2, added: 0 });
  });

  test('스키마 버전이 낮은 파일은 사본을 올려서 가져오고 받은 파일은 고치지 않는다', async () => {
    const old = file('old');
    fs.copyFileSync(one, old);
    const db = new Database(old);
    const top = (db.prepare('SELECT max(version) AS n FROM schema_migrations').get() as { n: number }).n;
    db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(top);
    db.pragma('journal_mode = DELETE');
    db.close();
    const before = fs.readFileSync(old);
    const target = await openStorage(`sqlite:${file('old-target')}`);
    try {
      const checked = await importStorage(target, old, { check: true });
      assert.equal(checked.upgradedFrom, top - 1);
      assert.equal(await target.documentCount(), 0);
      const r = await importStorage(target, old);
      assert.equal(r.upgradedFrom, top - 1);
      assert.deepEqual(r.works.map((w) => w.id), ['doc-a']);
      assert.ok(fs.readFileSync(old).equals(before), '받은 파일은 그대로다');
    } finally {
      await target.close();
    }
  });

  test('플러그인을 받은 곳과 sha256 도 함께 옮긴다. 그 버전의 것이 아니거나 읽지 못하는 곳은 옮기지 않는다(plugin-source-updates 4절)', async () => {
    const SHA = 'b'.repeat(64);
    const placeOf = (address: string, version: string) => JSON.stringify({ kind: 'index', address, sha256: SHA, version });
    const fromPath = file('place-source');
    const from = await openStorage(`sqlite:${fromPath}`);
    const out = file('place-work');
    try {
      await from.transaction('doc-p', async (tx) => {
        await tx.insertDocument('곳이 있는 작업', T);
        await tx.putCommonRecord({ id: 'p1', type: 'instance', owner: null, content: { package: 'aic.tree', version: '0.1.0' }, rev: 'h1' });
        await tx.putCommonRecord({ id: 'p2', type: 'instance', owner: null, content: { package: 'rawdev.old', version: '1.1.0' }, rev: 'h1' });
        await tx.notePlugin('aic.tree', '0.1.0', placeOf('https://example.test/tree.json', '0.1.0'));
        await tx.notePlugin('rawdev.old', '1.1.0', null);
      });
    } finally {
      await from.close();
    }
    // 옛 AIC 가 버전만 올려 1.0.0 의 곳이 남은 줄
    const db = new Database(fromPath);
    db.prepare('UPDATE storage_plugins SET place = ? WHERE plugin = ?').run(placeOf('https://example.test/old.json', '1.0.0'), 'rawdev.old');
    db.close();
    const again = await openStorage(`sqlite:${fromPath}`);
    try {
      await exportWork(again, 'doc-p', out);
    } finally {
      await again.close();
    }
    const placed = new Database(out, { readonly: true });
    try {
      assert.equal(JSON.parse((placed.prepare('SELECT place FROM storage_plugins WHERE plugin = ?').get('aic.tree') as { place: string }).place).address, 'https://example.test/tree.json');
    } finally {
      placed.close();
    }
    // 같은 버전이 곳 없이 적힌 저장소에 가져오면 곳을 채우고, 옛 버전의 곳은 옮기지 않는다
    const target = await openStorage(`sqlite:${file('place-target')}`);
    try {
      await target.appendTables((t) => t.notePlugin('aic.tree', '0.1.0', null));
      await importStorage(target, out);
      assert.deepEqual(await target.storagePlugins(), [
        { plugin: 'aic.tree', version: '0.1.0', place: { kind: 'index', address: 'https://example.test/tree.json', sha256: SHA, version: '0.1.0' } },
        { plugin: 'rawdev.old', version: '1.1.0' },
      ]);
      const raw = await target.appendTables((t) => t.select('storage_plugins', ['plugin', 'place']));
      assert.deepEqual(raw.find((r) => r[0] === 'rawdev.old')?.[1], null, '옛 버전의 곳은 가져온 저장소에 적지 않는다');
    } finally {
      await target.close();
    }
  });
});

describe('화면 API 의 전체 내보내기와 가져오기', () => {
  test('사람 키로만 되고, 내려받은 파일을 올리면 먼저 확인한 뒤 더한다', { timeout: 60_000 }, async () => {
    const storage = await openStorage(`sqlite:${file('server')}`);
    const auth = new Auth(storage);
    await auth.ensureDefaults();
    const [aiKey, humanKey] = [await auth.issue(AI_ID), await auth.issue(HUMAN_ID)];
    const engine = new Engine(storage, runner, plugins);
    await engine.createDocument({ participant: AI_ID }, { title: '화면의 작업', plugin: tree.manifest.id });
    const server = await startCoreServer({ engine, auth, plugins, port: 0 });
    const base = `${server.url}/api/storages/${encodeURIComponent('기본')}`;
    const call = (p: string, key: string, init: RequestInit = {}) => fetch(`${base}${p}`, { ...init, headers: { authorization: `Bearer ${key}`, ...(init.headers ?? {}) } });
    try {
      assert.equal((await call('/export', aiKey)).status, 403, 'AI 키로는 내보내지 못한다');
      // 코어는 몸을 읽기 전에 403 으로 답한다. 몸이 크면 다 보내기 전에 연결이 닫혀 fetch 가 실패할 때가 있으므로 앞 16 바이트만 보낸다
      assert.equal((await call('/import', aiKey, { method: 'POST', body: new Uint8Array(fs.readFileSync(exported).subarray(0, 16)) })).status, 403, 'AI 키로는 가져오지 못한다');
      assert.equal((await fetch(`${base}/export`)).status, 401);

      const res = await call('/export', humanKey);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/vnd.sqlite3');
      assert.equal(res.headers.get('x-aic-works'), '1');
      assert.match(res.headers.get('content-disposition') ?? '', /filename\*=UTF-8''aic-%EA%B8%B0%EB%B3%B8-\d{8}\.sqlite/);
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.subarray(0, 16).toString('latin1'), 'SQLite format 3\u0000');

      // 다른 저장소에서 내보낸 파일. 확인은 아무것도 넣지 않는다
      const post = async (check: boolean, body: Buffer) =>
        (await (await call(`/import${check ? '?check=1' : ''}`, humanKey, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(body) })).json()) as Record<string, any>;
      const checked = await post(true, fs.readFileSync(exported));
      assert.equal(checked.ok, true, JSON.stringify(checked));
      assert.deepEqual(checked.result.works.map((w: { id: string; title: string }) => [w.id, w.title]), [['doc-2', '시험'], ['doc-3', '둘째 작업']]);
      assert.equal(await storage.documentCount(), 1);
      const done = await post(false, fs.readFileSync(exported));
      assert.equal(done.result.checked, false);
      assert.equal(await storage.documentCount(), 3);
      // 내려받은 자기 파일을 다시 올리면 이름이 겹친다
      const self = await post(false, bytes);
      assert.deepEqual(self.result.works.map((w: { id: string; title: string; renamed: boolean }) => [w.id, w.title, w.renamed]), [['doc-4', '화면의 작업 (imported)', true]]);

      const junk = await post(false, Buffer.from('아님'));
      assert.equal(junk.ok, false);
      assert.equal(junk.error, 'INVALID_INPUT');
      const missing = (await (await fetch(`${server.url}/api/storages/${encodeURIComponent('없는 저장소')}/export`, { headers: { authorization: `Bearer ${humanKey}` } })).json()) as Record<string, any>;
      assert.equal(missing.error, 'TARGET_NOT_FOUND');
    } finally {
      await server.close();
      await storage.close();
    }
  });
});
