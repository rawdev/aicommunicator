// 파일에서 가져온 작업의 표시(마이그레이션 10, rawdev 2026-11-25 "aic는 ai와 소통할때 항상 보안을 조심하라고 경고해주는 수 밖에 없겠네").
// 가져오기(작업 파일, 묶음, 저장소 전체)는 작업에 가져온 때(documents.imported_at)를 적는다. 여기서 만든 작업에는 없다. 파일에 적힌 값은 믿지
// 않고 가져오는 쪽이 늘 새로 적는다. 옛 저장소 파일은 열 때 칸이 더해진다. SQLite 는 늘 돌고, 서버 DB 는 AIC_TEST_DSN, AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 이 있을 때 이 시험만의
// schema 나 데이터베이스에서 돈다.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AI_ID, Auth, Engine, exportStorage, exportWork, exportWorkBundle, importStorage, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { runner } from '../conformance/helpers.ts';
import { contentFixture } from '../fixtures/content-fixture.ts';
import { SERVER_DBS } from './server-dbs.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-brought-in-'));
let n = 0;
const file = (name: string, ext = '.sqlite') => path.join(dir, `${(n += 1)}-${name}${ext}`);
const plugins = new Map([[contentFixture.manifest.id, contentFixture]]);
const opened: Storage[] = [];
after(async () => {
  for (const s of opened) await s.close().catch(() => undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

async function open(dsn: string): Promise<Storage> {
  const s = await openStorage(dsn);
  opened.push(s);
  await new Auth(s).ensureDefaults();
  return s;
}
async function made(s: Storage, title: string): Promise<string> {
  return (await new Engine(s, runner, plugins).createDocument({ participant: AI_ID }, { title, plugin: contentFixture.manifest.id })).documentId;
}
const markOf = async (s: Storage, id: string) => (await s.listDocuments()).find((d) => d.id === id)?.importedAt;
const docOf = (s: Storage, id: string) => s.transaction(id, (tx) => tx.document());
/** 가져온 때가 시험 중의 시각인지. */
function recent(at: string | undefined, since: string) {
  assert.ok(at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at), String(at));
  assert.ok(at >= since && at <= new Date().toISOString(), `${at} 는 ${since} 뒤의 지금이어야 한다`);
}

describe('가져온 작업의 표시: SQLite', () => {
  test('여기서 만든 작업에는 표시가 없고, 작업 파일과 묶음과 저장소 전체를 가져온 작업에는 가져온 때가 있다', async () => {
    const source = await open(`sqlite:${file('source')}`);
    const id = await made(source, '원래 작업');
    assert.equal(await markOf(source, id), undefined, '여기서 만든 작업은 표시가 없다');
    assert.deepEqual(Object.keys((await docOf(source, id))!), ['id', 'title', 'createdAt']);

    const since = new Date().toISOString();
    const one = file('work');
    await exportWork(source, id, one);
    const fromWork = await open(`sqlite:${file('from-work')}`);
    const mine = await made(fromWork, '이곳의 작업');
    const r = await importStorage(fromWork, one);
    const got = r.works[0].id;
    recent(await markOf(fromWork, got), since);
    assert.equal((await docOf(fromWork, got))!.importedAt, await markOf(fromWork, got), '저장 작업의 줄에도 같은 값이 있다');
    assert.equal(await markOf(fromWork, mine), undefined, '가져온 저장소에서 만든 다른 작업은 그대로다');
    assert.equal(await markOf(source, id), undefined, '내보낸 쪽은 그대로다');

    const zip = file('bundle', '.zip');
    await exportWorkBundle(source, id, zip, { tmpDir: dir });
    const fromZip = await open(`sqlite:${file('from-zip')}`);
    recent(await markOf(fromZip, (await importStorage(fromZip, zip, { tmpDir: dir })).works[0].id), since);

    await made(source, '둘째 작업');
    const whole = file('whole');
    await exportStorage(source, whole);
    const fromWhole = await open(`sqlite:${file('from-whole')}`);
    const all = await importStorage(fromWhole, whole);
    assert.equal(all.works.length, 2);
    for (const w of all.works) recent(await markOf(fromWhole, w.id), since);
    // 확인만 하면 아무것도 넣지 않는다
    const checkOnly = await open(`sqlite:${file('check')}`);
    await importStorage(checkOnly, whole, { check: true });
    assert.equal(await checkOnly.documentCount(), 0);
  });

  test('다시 내보내 다른 곳에 가져오면 그곳의 때로 표시된다. 파일에 적힌 값(지운 것, 옛 날짜)은 믿지 않는다', async () => {
    const a = await open(`sqlite:${file('a')}`);
    const id = await made(a, '건네는 작업');
    const first = file('first');
    await exportWork(a, id, first);
    const b = await open(`sqlite:${file('b')}`);
    const inB = (await importStorage(b, first)).works[0].id;
    const markB = (await markOf(b, inB))!;
    // 다시 내보낸 파일에는 B 의 값이 들어 있다. 그 값을 지운 파일과 옛 날짜로 바꾼 파일을 만든다
    const again = file('again');
    await exportWork(b, inB, again);
    const db = new Database(again, { readonly: true });
    assert.equal((db.prepare('SELECT imported_at AS at FROM documents').get() as { at: string }).at, markB);
    db.close();
    const cleared = file('cleared');
    const old = file('old-date');
    fs.copyFileSync(again, cleared);
    fs.copyFileSync(again, old);
    for (const [f, v] of [[cleared, null], [old, '2000-01-01T00:00:00.000Z']] as const) {
      const w = new Database(f);
      w.prepare('UPDATE documents SET imported_at = ?').run(v);
      w.close();
    }
    const since = new Date().toISOString();
    for (const f of [again, cleared, old]) {
      const c = await open(`sqlite:${file('c')}`);
      recent(await markOf(c, (await importStorage(c, f)).works[0].id), since);
    }
    // 한 번 붙은 표시는 그 저장소에서 바뀌지 않는다(다시 열어도 같다)
    assert.equal(await markOf(b, inB), markB);
  });

  test('옛 저장소 파일(마이그레이션 9)은 열 때 칸이 더해지고 작업은 표시가 없다. 옛 파일을 가져오면 올린 사본으로 가져와 표시한다', async () => {
    const f = file('old');
    const s = await openStorage(`sqlite:${f}`);
    await new Auth(s).ensureDefaults();
    const id = await made(s, '옛 작업');
    await s.close();
    const db = new Database(f);
    // 마이그레이션 11(보관 작업의 archive_of, 032 43.3절)도 그 뒤의 것이므로 함께 뺀다
    db.exec('ALTER TABLE documents DROP COLUMN imported_at; ALTER TABLE documents DROP COLUMN archive_of; DELETE FROM schema_migrations WHERE version >= 10;');
    db.pragma('journal_mode = DELETE');
    db.close();
    const copy = file('old-copy');
    fs.copyFileSync(f, copy);
    const before = fs.readFileSync(copy);
    // 옛 파일을 가져온다(받은 파일은 고치지 않는다)
    const since = new Date().toISOString();
    const target = await open(`sqlite:${file('old-target')}`);
    const r = await importStorage(target, copy);
    assert.equal(r.upgradedFrom, 9);
    recent(await markOf(target, r.works[0].id), since);
    assert.ok(fs.readFileSync(copy).equals(before), '받은 파일은 그대로다');
    // 옛 저장소를 연다
    const reopened = await open(`sqlite:${f}`);
    assert.equal(await reopened.schemaVersion(), 15);
    assert.equal(await markOf(reopened, id), undefined);
    const cols = new Database(f, { readonly: true });
    assert.ok((cols.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>).some((c) => c.name === 'imported_at'));
    cols.close();
  });
});

for (const db of SERVER_DBS) describe(`가져온 작업의 표시: 서버 DB(${db.name})`, { skip: db.skip }, () => {
  test('서버 DB 에 가져온 작업에도 표시가 있고, 그 DB 에서 만든 작업에는 없다', async () => {
    const schema = await db.fresh();
    try {
      const source = await open(`sqlite:${file('pg-source')}`);
      const one = file('pg-work');
      await exportWork(source, await made(source, '서버로 갈 작업'), one);
      const pg = await open(schema.dsn);
      const mine = await made(pg, '서버의 작업');
      const since = new Date().toISOString();
      const got = (await importStorage(pg, one)).works[0].id;
      recent(await markOf(pg, got), since);
      assert.equal((await docOf(pg, got))!.importedAt, await markOf(pg, got));
      assert.equal(await markOf(pg, mine), undefined);
      assert.equal(await pg.schemaVersion(), 15);
    } finally {
      const pg = opened.pop();
      await pg?.close().catch(() => undefined);
      await schema.drop();
    }
  });
});
