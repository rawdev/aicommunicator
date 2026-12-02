// SQL Server 데이터베이스 하나를 사람마다 schema 로 나눠 쓰는 시험(design/storage.md 10절 6번). AIC_TEST_MSSQL_DSN 이 있을 때만 돈다. 그 로그인
// (sysadmin 이라 dbo 다)으로 이 시험만의 데이터베이스를 만들고, 서버에 로그인 셋(aic_t_<무작위>_a, _b, _c)을 만들어 그 데이터베이스의 사용자로 잇는다.
// a 와 b 는 기본 schema 가 자기 이름의 schema 이고 그 schema 의 주인이며 데이터베이스에는 CREATE TABLE 권한만 있다. a 는 dbo 의 표를 읽을 수도
// 있다(한 부분 이름이 dbo 의 표를 찾는 경우). c 는 기본 schema 를 만들지 않은 db_owner 다. 끝나면 데이터베이스와 로그인을 지운다. 접속 주소와
// 비밀번호는 글(시험 이름, 오류, 로그)에 적지 않는다.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StoreBusyError, openStorage, type Storage } from '../../packages/core/src/index.ts';
import { SCHEMA_VERSION, TABLES } from '../../packages/core/src/store/sql.ts';
import { loginDsn, targetOfDsn } from '../../packages/core/src/store/server-db.ts';
import { MSSQL_DSN, mssqlDatabase, mssqlRun, queryRows, type TestSchema } from './server-dbs.ts';

const NOW = '2026-12-02T00:00:00.000Z';

describe('SQL Server: 데이터베이스 하나를 사람마다 로그인의 기본 schema 로 나눠 쓴다', { skip: MSSQL_DSN ? undefined : 'AIC_TEST_MSSQL_DSN 이 없다' }, () => {
  const tag = randomUUID().replaceAll('-', '').slice(0, 12);
  const people = { a: `aic_t_${tag}_a`, b: `aic_t_${tag}_b`, c: `aic_t_${tag}_c` };
  // 서버의 암호 규칙(대문자, 소문자, 숫자, 기호)을 채운다
  const password = `Aa1!${randomBytes(18).toString('hex')}`;
  const made: string[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mssql-schemas-'));
  let place: TestSchema;

  /** 시험의 로그인으로 SQL 묶음 하나를 돌린다. 오류 글에서 만든 로그인의 비밀번호를 지운다. */
  const run = async (sql: string, database?: string): Promise<void> => {
    try {
      await mssqlRun(sql, database);
    } catch (e) {
      throw new Error(String((e as Error)?.message ?? e).split(password).join('***'));
    }
  };
  const dsnOf = (login: string) => loginDsn('mssql', { ...targetOfDsn(place.dsn), user: login, password });

  before(async () => {
    place = await mssqlDatabase();
    for (const login of Object.values(people)) {
      await run(`CREATE LOGIN ${login} WITH PASSWORD = N'${password}'`);
      made.push(login);
    }
    // 설계에 적을 준비와 같다: 사람마다 로그인, 기본 schema 가 자기 schema 인 사용자, 그 사용자가 주인인 schema, CREATE TABLE 권한
    for (const p of [people.a, people.b]) {
      await run(`CREATE USER ${p} FOR LOGIN ${p} WITH DEFAULT_SCHEMA = ${p}; GRANT CREATE TABLE TO ${p}`, place.name);
      // CREATE SCHEMA 는 묶음의 첫 문장이어야 한다
      await run(`CREATE SCHEMA ${p} AUTHORIZATION ${p}`, place.name);
    }
    await run(`GRANT SELECT ON SCHEMA::dbo TO ${people.a}`, place.name);
    // c 의 기본 schema 는 만들지 않는다. db_owner 라 dbo 에 표를 만들 수 있다
    await run(`CREATE USER ${people.c} FOR LOGIN ${people.c} WITH DEFAULT_SCHEMA = ${people.c}; ALTER ROLE db_owner ADD MEMBER ${people.c}`, place.name);
  });

  after(async () => {
    fs.rmSync(dir, { recursive: true, force: true });
    await place?.drop();
    for (const login of made) {
      await run(
        `IF SUSER_ID(N'${login}') IS NOT NULL BEGIN DECLARE @k NVARCHAR(MAX) = N''; ` +
          `SELECT @k += N'KILL ' + CAST(session_id AS NVARCHAR(10)) + N'; ' FROM sys.dm_exec_sessions WHERE login_name = N'${login}'; EXEC (@k); DROP LOGIN ${login}; END`,
      );
    }
  });

  test('기본 schema 를 만들지 않은 로그인은 열지 않고 dbo 에 표를 만들지 않는다', async () => {
    await assert.rejects(openStorage(dsnOf(people.c)), (e: Error) => /^Could not open SQL Server/.test(e.message) && e.message.includes(people.c) && !e.message.includes(password));
    assert.deepEqual(await queryRows('mssql', place, 'SELECT TABLE_SCHEMA AS s, TABLE_NAME AS t FROM INFORMATION_SCHEMA.TABLES'), []);
  });

  test('a, b, dbo 는 각자의 schema 에 표를 만들고 같은 doc-1 을 따로 가지며 서로의 잠금을 기다리지 않는다. 같은 schema 의 코어끼리는 지금처럼 기다린다', async () => {
    const open: Storage[] = [];
    const opened = async (dsn: string, busyTimeoutMs?: number) => {
      const s = await openStorage(dsn, busyTimeoutMs === undefined ? {} : { busyTimeoutMs });
      open.push(s);
      return s;
    };
    try {
      // dbo 를 먼저 열어 dbo 에 표를 둔다. a 는 그 표를 읽을 수 있지만 자기 schema 에 표를 만든다
      const admin = await opened(place.dsn, 200);
      const a = await opened(dsnOf(people.a));
      const b = await opened(dsnOf(people.b), 200);
      const a2 = await opened(dsnOf(people.a), 200);
      const tables = await queryRows('mssql', place, 'SELECT TABLE_SCHEMA AS s, TABLE_NAME AS t FROM INFORMATION_SCHEMA.TABLES');
      for (const s of ['dbo', people.a, people.b]) for (const t of TABLES) assert.ok(tables.some((r) => r.s === s && r.t === t), `${s}.${t}`);
      assert.equal(tables.some((r) => r.s === people.c), false);
      assert.deepEqual(await Promise.all([admin, a, b].map((s) => s.schemaVersion())), [SCHEMA_VERSION, SCHEMA_VERSION, SCHEMA_VERSION]);

      await admin.transaction('doc-1', (tx) => tx.insertDocument('dbo 의 작업', NOW));
      await a.transaction('doc-1', (tx) => tx.insertDocument('a 의 작업', NOW));
      await b.transaction('doc-1', (tx) => tx.insertDocument('b 의 작업', NOW));
      for (const [s, title] of [[admin, 'dbo 의 작업'], [a, 'a 의 작업'], [a2, 'a 의 작업'], [b, 'b 의 작업']] as const) {
        assert.deepEqual((await s.listDocuments()).map((d) => [d.id, d.title]), [['doc-1', title]]);
      }
      const rows = await queryRows('mssql', place, `SELECT N'dbo' AS w, title FROM dbo.documents UNION ALL SELECT N'a', title FROM ${people.a}.documents UNION ALL SELECT N'b', title FROM ${people.b}.documents`);
      assert.deepEqual(rows.map((r) => `${r.w}:${r.title}`).sort(), ['a:a 의 작업', 'b:b 의 작업', 'dbo:dbo 의 작업']);

      // a 가 doc-1 의 잠금을 쥔 동안 b 와 dbo 의 doc-1 은 기다리지 않는다(잠금이 같으면 200ms 뒤 STORE_BUSY 다). a 의 다른 코어는 기다린다
      let release: () => void = () => undefined;
      const gate = new Promise<void>((done) => (release = done));
      let entered!: () => void;
      const inside = new Promise<void>((done) => (entered = done));
      let first = '';
      const held = a.transaction('doc-1', async (tx) => {
        first = await tx.nextId('n');
        entered();
        await gate;
      });
      // 잠금을 쥐기 전에 실패하면 기다리지 않고 그 실패로 끝난다
      await Promise.race([inside, held]);
      try {
        assert.equal(await b.transaction('doc-1', (tx) => tx.nextId('n')), 'n1');
        assert.equal(await admin.transaction('doc-1', (tx) => tx.nextId('n')), 'n1');
        assert.equal(await b.transaction('doc-1', (tx) => tx.documentExists(), { readOnly: true }), true);
        await assert.rejects(a2.transaction('doc-1', (tx) => tx.nextId('n')), (e: Error) => e instanceof StoreBusyError);
        await assert.rejects(a2.transaction('doc-1', (tx) => tx.documentExists(), { readOnly: true }), (e: Error) => e instanceof StoreBusyError);
      } finally {
        release();
        await held;
      }
      assert.equal(first, 'n1');
      assert.equal(await a2.transaction('doc-1', (tx) => tx.nextId('n')), 'n2');

      // 전역 잠금(참여자, 접속 키, 마이그레이션, 표 옮기기)도 schema 마다다
      let releaseGlobal: () => void = () => undefined;
      const gateGlobal = new Promise<void>((done) => (releaseGlobal = done));
      let enteredGlobal!: () => void;
      const insideGlobal = new Promise<void>((done) => (enteredGlobal = done));
      const heldGlobal = a.appendTables(async () => {
        enteredGlobal();
        await gateGlobal;
      });
      await Promise.race([insideGlobal, heldGlobal]);
      try {
        assert.deepEqual(await b.ensureParticipants([{ id: 'human-1', kind: 'human', name: 'b' }]), [{ id: 'human-1', kind: 'human', name: 'b' }]);
        assert.deepEqual(await admin.ensureParticipants([{ id: 'human-1', kind: 'human', name: 'dbo' }]), [{ id: 'human-1', kind: 'human', name: 'dbo' }]);
        await assert.rejects(a2.ensureParticipants([{ id: 'human-1', kind: 'human', name: 'a' }]), (e: Error) => e instanceof StoreBusyError);
      } finally {
        releaseGlobal();
        await heldGlobal;
      }
      assert.deepEqual(await a2.ensureParticipants([{ id: 'human-1', kind: 'human', name: 'a' }]), [{ id: 'human-1', kind: 'human', name: 'a' }]);
      assert.deepEqual((await b.participants()).map((p) => p.name), ['b']);

      // 큰 원본의 보관소도 schema 마다다
      const file = path.join(dir, 'large.bin');
      fs.writeFileSync(file, Buffer.from('a 의 큰 원본', 'utf8'));
      const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      await a.putLargeFile('doc-1', digest, 'application/octet-stream', file);
      assert.equal(await a2.hasLargeFile('doc-1', digest), true);
      assert.equal(await b.hasLargeFile('doc-1', digest), false);
      assert.equal(await admin.hasLargeFile('doc-1', digest), false);

      // 표 옮기기(aic copy-db)의 읽기도 자기 schema 의 표만 읽는다
      const titles: string[] = [];
      await b.exportTables(async (batch) => {
        if (batch.table === 'documents') titles.push(...batch.rows.map((r) => String(r[batch.columns.indexOf('title')])));
      });
      assert.deepEqual(titles, ['b 의 작업']);
      assert.equal((await b.tableRowCounts()).find((r) => r.table === 'documents')?.rows, 1);
    } finally {
      await Promise.all(open.map((s) => s.close()));
    }
  });
});
