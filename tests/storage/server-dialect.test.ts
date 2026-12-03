// MySQL 과 SQL Server 방언 층의 시험(032 45.4절 1번). 서버 없이 돈다. 표 정의를 옮긴 모양(키 칸의 형식, 넣은 차례 칸, 예약어 감싸기), 넣으며
// 고치기 문장 표, LIMIT 1 과 length, 값 표시, 로그인으로 만든 접속 주소, 버전 거절, 드라이버 부르기, SQL Server 의 applock 이름과 로그인의 기본
// schema 를 보고, SQLite 저장에서 저장 시험을 돌리며 보낸
// SQL 글을 모두 모아 두 방언으로 옮겨 SQLite 문법(INSERT OR, ON CONFLICT, RETURNING, rowid, LIMIT)이 남지 않는지 본다.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { AI_ID, HUMAN_ID, Switches, Undos, describeDsn, openStorage } from '../../packages/core/src/index.ts';
import { MARK_SQL, MIGRATIONS, ROW_ORDER_TABLES, TABLES } from '../../packages/core/src/store/sql.ts';
import { mysqlDdl, mysqlSql, mysqlVersionProblem } from '../../packages/core/src/store/mysql.ts';
import { MSSQL_COLLATION, applockName, mssqlAddColumn, mssqlDdl, mssqlDefaultSchema, mssqlSql, mssqlVersionProblem } from '../../packages/core/src/store/mssql.ts';
import { RESERVED_COLUMNS, TABLE_SHAPES, columnOf, ddlSteps, hideDsnSecrets, loadDriver, lockName, loginDsn, targetOfDsn } from '../../packages/core/src/store/server-db.ts';
import { copyStorage } from '../../packages/core/src/store/copy.ts';
import { exportStorage, importStorage } from '../../packages/core/src/store/transfer.ts';
import { ok, sample, world } from '../conformance/helpers.ts';
import { fillEveryTable, readEverything } from './every-table.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-dialect-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('서버 DB 방언: 표 정의', () => {
  test('모든 표의 모양을 읽고, 키 칸은 키와 색인의 칸이며, 마이그레이션이 나중에 더한 칸은 키 칸이 아니다. 예약어인 칸 이름은 before, current, keys 다', () => {
    for (const t of TABLES) {
      const shape = TABLE_SHAPES.get(t);
      assert.ok(shape, t);
      assert.ok(shape.primaryKey.length > 0, `${t} 에 기본 키가 있다`);
    }
    assert.ok(TABLE_SHAPES.get('large_files') && TABLE_SHAPES.get('schema_migrations'));
    for (const m of MIGRATIONS) {
      for (const [table, decls] of m.columns ?? []) for (const d of decls) assert.equal(TABLE_SHAPES.get(table)!.keyColumns.has(columnOf(d).name), false, `${table}.${d} 를 나중에 더한 칸은 키 칸이 아니어야 처음 만든 표와 형식이 같다`);
    }
    assert.deepEqual([...TABLE_SHAPES.get('ref_index')!.keyColumns].sort(), ['document', 'kind', 'record', 'revision', 'target']);
    assert.deepEqual([...TABLE_SHAPES.get('files')!.keyColumns].sort(), ['digest', 'document', 'id']);
    assert.deepEqual(RESERVED_COLUMNS, ['before', 'current', 'keys']);
  });

  test('MySQL: 키 칸은 VARBINARY(512), 나머지 글은 바이트 차례의 LONGTEXT, BLOB 은 LONGBLOB, INTEGER 는 BIGINT 이고, 넣은 차례 칸이 맨 앞이며 예약어는 감싼다', () => {
    const changes = mysqlDdl(ddlSteps(MIGRATIONS[0].ddl!).find((s) => s.kind === 'table' && s.table === 'changes')!);
    assert.equal(
      changes,
      'CREATE TABLE IF NOT EXISTS changes (row_order BIGINT NOT NULL AUTO_INCREMENT UNIQUE, document VARBINARY(512) NOT NULL, revision VARBINARY(512) NOT NULL, idx BIGINT NOT NULL, record VARBINARY(512) NOT NULL, type LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, owner LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, "before" LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, after LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, position LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, source_revision LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin, PRIMARY KEY (document, revision, idx)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin',
    );
    assert.equal(mysqlDdl(ddlSteps(MIGRATIONS[0].ddl!).find((s) => s.kind === 'table' && s.table === 'blobs')!), 'CREATE TABLE IF NOT EXISTS blobs (digest VARBINARY(512) PRIMARY KEY, content LONGBLOB NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin');
    assert.equal(mysqlDdl(ddlSteps(MIGRATIONS[6].ddl!).find((s) => s.kind === 'index')!), 'CREATE INDEX concept_selections_current ON concept_selections (document, participant, "current")');
    // InnoDB 의 색인 한도(3072바이트) 안에 모든 키가 든다
    for (const t of TABLE_SHAPES.values()) {
      for (const key of [...t.uniques, ...[...t.keyColumns].map((c) => [c])]) {
        const bytes = key.reduce((n, c) => n + (t.columns.find((x) => x.name === c)?.type === 'TEXT' ? 512 : 8), 0);
        assert.ok(bytes <= 3072, `${t.name} (${key.join(', ')}) ${bytes}`);
      }
    }
  });

  test('SQL Server: 키 칸은 UTF-8 정렬의 VARCHAR(450), 나머지 글은 VARCHAR(MAX), BLOB 은 VARBINARY(MAX) 이고, 표와 색인과 칸은 로그인의 기본 schema 에 있는지 보고 만든다', () => {
    const steps = ddlSteps(MIGRATIONS[0].ddl!);
    const records = mssqlDdl(steps.find((s) => s.kind === 'table' && s.table === 'records')!);
    const K = `VARCHAR(450) COLLATE ${MSSQL_COLLATION}`;
    const T = `VARCHAR(MAX) COLLATE ${MSSQL_COLLATION}`;
    // 한 부분 이름은 기본 schema 에 없으면 dbo 의 것을 찾으므로 있는지 볼 때는 기본 schema 를 붙인다. 만드는 문장은 그대로 기본 schema 에 만든다
    const own = (t: string) => `QUOTENAME(SCHEMA_NAME()) + N'.${t}'`;
    assert.equal(records, `IF OBJECT_ID(${own('records')}, N'U') IS NULL CREATE TABLE records (document ${K} NOT NULL, id ${K} NOT NULL, type ${T} NOT NULL, owner ${T}, content ${T} NOT NULL, rev ${T} NOT NULL, PRIMARY KEY (document, id))`);
    assert.match(mssqlDdl(steps.find((s) => s.kind === 'table' && s.table === 'participants')!), /^IF OBJECT_ID\(QUOTENAME\(SCHEMA_NAME\(\)\) \+ N'\.participants', N'U'\) IS NULL CREATE TABLE participants \(row_order BIGINT IDENTITY\(1,1\) NOT NULL, id VARCHAR\(450\)/);
    assert.match(mssqlDdl(steps.find((s) => s.kind === 'table' && s.table === 'blobs')!), /content VARBINARY\(MAX\) NOT NULL/);
    assert.match(mssqlDdl(steps.find((s) => s.kind === 'table' && s.table === 'selections')!), /"current" BIGINT NOT NULL/);
    assert.equal(
      mssqlDdl(steps.find((s) => s.kind === 'index' && s.name === 'ref_index_target')!),
      `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'ref_index_target' AND object_id = OBJECT_ID(${own('ref_index')})) CREATE INDEX ref_index_target ON ref_index (document, target)`,
    );
    assert.match(mssqlDdl(ddlSteps(MIGRATIONS[3].ddl!).find((s) => s.kind === 'table' && s.table === 'link_mappings')!), /"keys" VARCHAR\(MAX\)/);
    assert.equal(mssqlAddColumn('generations', columnOf('instance TEXT')), `IF COL_LENGTH(${own('generations')}, N'instance') IS NULL ALTER TABLE generations ADD instance ${T}`);
    // 모든 마이그레이션의 표, 색인, 더한 칸이 있는지 볼 때 schema 를 붙이지 않은 이름을 쓰지 않는다
    const all = [...MIGRATIONS.flatMap((m) => ddlSteps(`${m.ddl ?? ''};${m.pgDdl ?? ''}`).map(mssqlDdl)), ...MIGRATIONS.flatMap((m) => (m.columns ?? []).flatMap(([t, ds]) => ds.map((d) => mssqlAddColumn(t, columnOf(d)))))];
    assert.ok(all.length > 30);
    for (const s of all) assert.doesNotMatch(s, /(OBJECT_ID|COL_LENGTH)\(N'/, s);
  });
});

describe('서버 DB 방언: SQL Server 의 schema 와 applock', () => {
  test('applock 의 이름: schema 가 다르면 이름이 다르고 같으면 같다. dbo 는 schema 를 섞기 전의 이름(lockName)과 같다', () => {
    for (const kind of ['document', 'global', 'file'] as const) {
      const name = kind === 'global' ? '' : 'doc-1';
      const alice = applockName('alice', kind, name);
      const bob = applockName('bob', kind, name);
      assert.notEqual(alice, bob, `${kind}: 두 사람의 같은 이름은 서로 기다리지 않는다`);
      assert.equal(applockName('alice', kind, name), alice, `${kind}: 같은 schema 는 같은 잠금이다`);
      assert.equal(applockName('dbo', kind, name), lockName(kind, name), `${kind}: dbo 는 전과 같은 이름이라 옛 코어와 함께 켜도 서로 기다린다`);
      assert.notEqual(alice, lockName(kind, name), `${kind}: 다른 schema 는 dbo 와 서로 기다리지 않는다`);
      // sp_getapplock 의 @Resource 는 nvarchar(255) 이고 넘으면 잘린다
      assert.match(alice, /^[0-9a-f]{64}$/);
    }
    assert.notEqual(applockName('alice', 'document', 'doc-1'), applockName('alice', 'document', 'doc-2'), '같은 schema 의 다른 작업은 다른 잠금이다');
    assert.notEqual(applockName('alice', 'document', 'x'), applockName('alice', 'file', 'x'), '종류가 다르면 다른 잠금이다');
    assert.equal(applockName('Alice', 'document', 'doc-1'), applockName('alice', 'document', 'doc-1'), '대소문자만 다른 schema 이름은 같은 잠금이다');
    assert.equal(applockName('DBO', 'global', ''), lockName('global', ''));
  });

  test('로그인의 기본 schema: 서버가 쓰는 schema 를 쓰고, 적힌 schema 가 없어 dbo 로 바뀌었거나 기본 schema 가 없으면 열지 않는다', () => {
    assert.equal(mssqlDefaultSchema('alice', 'alice'), 'alice');
    assert.equal(mssqlDefaultSchema('dbo', 'dbo'), 'dbo', 'sysadmin 과 데이터베이스 주인(dbo 사용자)은 지금처럼 dbo 다');
    assert.equal(mssqlDefaultSchema('dbo', null), 'dbo', '사용자 줄을 읽지 못하면 서버가 쓰는 schema 를 믿는다');
    assert.equal(mssqlDefaultSchema('dbo', undefined), 'dbo');
    assert.equal(mssqlDefaultSchema('Alice', 'alice'), 'Alice');
    assert.throws(() => mssqlDefaultSchema('dbo', 'alice'), /Schema alice, the default schema of this login, is not in the database.*CREATE SCHEMA alice AUTHORIZATION <user>/);
    assert.throws(() => mssqlDefaultSchema(null, 'alice'), /Schema alice, the default schema of this login, is not in the database.*CREATE SCHEMA alice AUTHORIZATION <user>/, '적힌 schema 를 만들지 않으면 SQL Server 2022 는 SCHEMA_NAME() 으로 NULL 을 준다');
    assert.throws(() => mssqlDefaultSchema(null, null), /The login has no default schema in this database/);
    assert.throws(() => mssqlDefaultSchema('', null), /no default schema/);
  });
});

describe('서버 DB 방언: 문장', () => {
  test('넣으며 고치기 문장 표: 두 방언의 모양', () => {
    const P = (n: number) => Array.from({ length: n }, () => '?').join(', ');
    // INSERT OR IGNORE
    assert.deepEqual(mysqlSql(`INSERT OR IGNORE INTO participants (id, kind, name) VALUES (${P(3)})`), { steps: [{ sql: 'INSERT INTO participants (id, kind, name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = id', args: null }] });
    assert.equal(
      mssqlSql('INSERT OR IGNORE INTO blobs (digest, content) VALUES (?, ?)'),
      'INSERT INTO blobs (digest, content) SELECT v.digest, v.content FROM (VALUES (@p1, @p2, 1)) AS v (digest, content, aic_n) WHERE NOT EXISTS (SELECT 1 FROM blobs AS aic_t WITH (UPDLOCK, HOLDLOCK) WHERE aic_t.digest = v.digest) ORDER BY v.aic_n',
    );
    // 여러 줄의 INSERT OR IGNORE 는 겹치는 열쇠의 앞 줄만 넣고 줄의 차례로 넣는다
    const refs2 = `INSERT OR IGNORE INTO ref_index (document, revision, record, target, kind, extractor_version, soft) VALUES (${P(7)}), (${P(7)})`;
    assert.equal(mysqlSql(refs2).steps[0].sql, `INSERT INTO ref_index (document, revision, record, target, kind, extractor_version, soft) VALUES (${P(7)}), (${P(7)}) ON DUPLICATE KEY UPDATE document = document`);
    const ms = mssqlSql(refs2);
    assert.match(ms, /ROW_NUMBER\(\) OVER \(PARTITION BY v\.document COLLATE Latin1_General_100_BIN2_UTF8, v\.revision COLLATE Latin1_General_100_BIN2_UTF8, v\.record COLLATE Latin1_General_100_BIN2_UTF8, v\.target COLLATE Latin1_General_100_BIN2_UTF8, v\.kind COLLATE Latin1_General_100_BIN2_UTF8 ORDER BY v\.aic_n\) AS aic_k/);
    assert.match(ms, /\(@p1, @p2, @p3, @p4, @p5, @p6, @p7, 1\), \(@p8, @p9, @p10, @p11, @p12, @p13, @p14, 2\)/);
    assert.match(ms, /WHERE v\.aic_k = 1 AND NOT EXISTS .* ORDER BY v\.aic_n$/);
    // ON CONFLICT DO UPDATE
    const rec = 'INSERT INTO records (document, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (document, id) DO UPDATE SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev';
    assert.equal(mysqlSql(rec).steps[0].sql, 'INSERT INTO records (document, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?) AS excluded ON DUPLICATE KEY UPDATE type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev');
    assert.equal(
      mssqlSql(rec),
      'UPDATE aic_t SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev FROM records AS aic_t JOIN (VALUES (@p1, @p2, @p3, @p4, @p5, @p6)) AS excluded (document, id, type, owner, content, rev) ON aic_t.document = excluded.document AND aic_t.id = excluded.id; ' +
        'INSERT INTO records (document, id, type, owner, content, rev) SELECT excluded.document, excluded.id, excluded.type, excluded.owner, excluded.content, excluded.rev FROM (VALUES (@p1, @p2, @p3, @p4, @p5, @p6)) AS excluded (document, id, type, owner, content, rev) WHERE NOT EXISTS (SELECT 1 FROM records AS aic_t WHERE aic_t.document = excluded.document AND aic_t.id = excluded.id)',
    );
    assert.match(mssqlSql(`INSERT INTO records (document, id, type, owner, content, rev)\n       VALUES (${P(6)}), (${P(6)})\n       ON CONFLICT (document, id) DO UPDATE SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev`), /\(@p7, @p8, @p9, @p10, @p11, @p12\)\) AS excluded/);
    // 차례 번호(RETURNING)
    const counter = 'INSERT INTO counters (document, prefix, next) VALUES (?, ?, 2) ON CONFLICT (document, prefix) DO UPDATE SET next = counters.next + 1 RETURNING next';
    assert.deepEqual(mysqlSql(counter), {
      steps: [
        { sql: 'INSERT INTO counters (document, prefix, next) VALUES (?, ?, 2) ON DUPLICATE KEY UPDATE next = counters.next + 1', args: null },
        { sql: 'SELECT next FROM counters WHERE document = ? AND prefix = ?', args: [0, 1] },
      ],
    });
    assert.equal(mssqlSql(counter), 'UPDATE counters SET next = counters.next + 1 OUTPUT inserted.next WHERE document = @p1 AND prefix = @p2; IF @@ROWCOUNT = 0 INSERT INTO counters (document, prefix, next) OUTPUT inserted.next VALUES (@p1, @p2, 2)');
    // 표에 없는 넣으며 고치기는 옮기지 않고 던진다(sql.ts 에 새 넣으며 고치기가 생기면 여기서 찾는다)
    assert.throws(() => mysqlSql('INSERT OR IGNORE INTO documents (id, title, created_at) VALUES (?, ?, ?)'), /The MySQL dialect has no form for this statement\. Add it to the statement table \(UPSERTS in server-db\.ts\)/);
    assert.throws(() => mssqlSql('INSERT INTO counters (document, prefix, next) VALUES (?, ?, 1) ON CONFLICT DO NOTHING'), /The SQL Server dialect has no form/);
    assert.throws(() => mssqlSql('INSERT OR REPLACE INTO blobs (digest, content) VALUES (?, ?)'), /no form/);
  });

  test('LIMIT 은 SQL Server 에서 SELECT TOP 이고 length 는 DATALENGTH, 값 표시는 @p1 차례, rowid 는 넣은 차례 칸이다. MySQL 은 LIMIT 과 ? 를 그대로 쓴다', () => {
    assert.equal(mssqlSql(MARK_SQL), 'SELECT TOP (1) id, seq, created_at FROM revisions WHERE document = @p1 ORDER BY seq DESC');
    assert.equal(mysqlSql(MARK_SQL).steps[0].sql, MARK_SQL);
    assert.equal(mssqlSql('SELECT id, seq, branch, kind, participant, created_at FROM revisions WHERE document = ? AND seq >= ? ORDER BY seq LIMIT ?'), 'SELECT TOP (@p3) id, seq, branch, kind, participant, created_at FROM revisions WHERE document = @p1 AND seq >= @p2 ORDER BY seq');
    assert.equal(mssqlSql('SELECT type FROM changes WHERE document = ? AND record = ? ORDER BY rowid DESC LIMIT 1'), 'SELECT TOP (1) type FROM changes WHERE document = @p1 AND record = @p2 ORDER BY row_order DESC');
    assert.equal(mysqlSql('SELECT type FROM changes WHERE document = ? AND record = ? ORDER BY rowid DESC LIMIT 1').steps[0].sql, 'SELECT type FROM changes WHERE document = ? AND record = ? ORDER BY row_order DESC LIMIT 1');
    assert.equal(mssqlSql('SELECT count(*) AS n, coalesce(sum(length(content)), 0) AS b FROM large_files WHERE digest = ?'), 'SELECT count(*) AS n, coalesce(sum(DATALENGTH(content)), 0) AS b FROM large_files WHERE digest = @p1');
    assert.equal(mssqlSql("SELECT * FROM switch_proposals WHERE document = ? AND status IN ('waiting_human', 'what? rowid LIMIT 1') ORDER BY rowid DESC LIMIT 1"), "SELECT TOP (1) * FROM switch_proposals WHERE document = @p1 AND status IN ('waiting_human', 'what? rowid LIMIT 1') ORDER BY row_order DESC", '따옴표 안의 글은 바꾸지 않는다');
    assert.equal(mssqlSql('SELECT * FROM selections WHERE document = ? AND current = 1'), 'SELECT * FROM selections WHERE document = @p1 AND "current" = 1');
    assert.equal(mysqlSql('SELECT c.before, c.after FROM changes c').steps[0].sql, 'SELECT c."before", c.after FROM changes c');
    // 넣은 차례로 읽는 표에 여러 줄을 한 문장으로 넣으면 SQL Server 는 IDENTITY 가 줄의 차례를 따르도록 ORDER BY 가 있는 SELECT 로 넣는다
    assert.equal(
      mssqlSql('INSERT INTO changes (document, revision, idx, record, type, owner, before, after, position, source_revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      'INSERT INTO changes (document, revision, idx, record, type, owner, "before", after, position, source_revision) SELECT v.document, v.revision, v.idx, v.record, v.type, v.owner, v."before", v.after, v.position, v.source_revision FROM (VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, 1), (@p11, @p12, @p13, @p14, @p15, @p16, @p17, @p18, @p19, @p20, 2)) AS v (document, revision, idx, record, type, owner, "before", after, position, source_revision, aic_n) ORDER BY v.aic_n',
    );
    assert.equal(mssqlSql('INSERT INTO overlays (document, participant, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)').includes('ORDER BY'), false, '넣은 차례로 읽지 않는 표는 그대로다');
  });

  test('로그인으로 만든 접속 주소: 사용자, 비밀번호, DB 이름을 퍼센트 인코딩하고 되읽으며, 글에 적을 때는 형식, 호스트, 포트, DB 이름만 남는다', () => {
    const t = { host: 'db.example.test', port: 3307, user: 'a@b:c', password: 'p@ss:w/rd?#%한글', database: 'db name/x', encrypt: false, trustCertificate: true };
    const dsn = loginDsn('mysql', t);
    assert.equal(dsn.startsWith('mysql://a%40b%3Ac:'), true);
    assert.deepEqual(targetOfDsn(dsn), t);
    assert.equal(describeDsn(dsn), 'mysql://db.example.test:3307/db%20name%2Fx');
    assert.equal(hideDsnSecrets(`실패: ${t.password} 와 ${dsn}`, dsn), '실패: *** 와 ***');
    const v6 = loginDsn('mssql', { ...t, host: '::1', port: 1433, database: 'aic', encrypt: true, trustCertificate: false });
    assert.equal(v6.startsWith('sqlserver://'), true);
    assert.equal(targetOfDsn(v6).host, '::1');
    assert.equal(targetOfDsn('sqlserver://sa:x@h/aic').port, 1433, '포트를 빼면 기본 포트다');
    assert.equal(targetOfDsn('mssql://sa:x@h:1500/aic').encrypt, true, '암호화 연결은 기본 켬이다');
  });

  test('버전: MySQL 8.0.19 이상만 받고 MariaDB 는 거절한다. SQL Server 는 2019 이상과 Azure SQL 이다', () => {
    for (const v of ['8.0.19', '8.0.40', '8.4.13', '9.1.0']) assert.equal(mysqlVersionProblem(v), null, v);
    assert.match(mysqlVersionProblem('8.0.18')!, /needs MySQL 8\.0\.19 or later/);
    assert.match(mysqlVersionProblem('5.7.44-log')!, /needs MySQL 8\.0\.19 or later/);
    assert.match(mysqlVersionProblem('10.11.6-MariaDB')!, /MariaDB/);
    assert.equal(mssqlVersionProblem(15, 3), null);
    assert.equal(mssqlVersionProblem(16, 2), null);
    assert.equal(mssqlVersionProblem(12, 5), null, 'Azure SQL Database');
    assert.match(mssqlVersionProblem(14, 3)!, /SQL Server 2019 or later/);
  });

  test('드라이버: 설치 패키지의 drivers/<이름>.cjs 가 있으면 그것을, 없으면 node_modules 의 꾸러미를 부른다. Azure 대신 모듈은 거절한다', async () => {
    const pkg = path.join(dir, 'pkg');
    fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(pkg, 'drivers'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'drivers', 'mysql2.cjs'), 'module.exports = { bundled: "mysql2" };\n');
    const base = pathToFileURL(path.join(pkg, 'bin', 'aic.js')).href;
    assert.deepEqual(await loadDriver('mysql2', base), { bundled: 'mysql2' });
    const real = (await loadDriver('mssql', base)) as { ConnectionPool?: unknown };
    assert.equal(typeof real.ConnectionPool, 'function', '묶은 파일이 없으면 꾸러미를 부른다');
    assert.equal(typeof ((await loadDriver('mysql2')) as { createPool?: unknown }).createPool, 'function');
    const stub = createRequire(import.meta.url)(path.join(here, '../../packages/cli/src/azure-stub.cjs')) as Record<string, unknown>;
    assert.equal((stub.isTokenCredential as () => boolean)(), false);
    for (const name of ['DefaultAzureCredential', 'ClientSecretCredential', 'ManagedIdentityCredential', 'UsernamePasswordCredential', 'KeyClient', 'CryptographyClient']) {
      assert.throws(() => new (stub[name] as new () => unknown)(), /Azure sign-in is not supported/, name);
    }
  });
});

describe('서버 DB 방언: SQLite 에서 보낸 SQL 을 모두 옮긴다', () => {
  test('저장 시험을 돌리며 보낸 SQL 글을 두 방언으로 옮기면 SQLite 문법이 남지 않고, 예약어인 칸 이름은 감싸며, SQL Server 에는 ? 가 없다', async () => {
    // SQLite 저장이 준비하는 문장을 모두 모은다(한 벌의 SQL 은 sqliteConn 이 prepare 한다)
    const seen = new Set<string>();
    const proto = Database.prototype as unknown as { prepare: (sql: string) => unknown };
    const prepare = proto.prepare;
    proto.prepare = function (this: unknown, sql: string) {
      seen.add(sql);
      return prepare.call(this, sql);
    };
    try {
      // 모든 표의 쓰기와 읽기
      const a = await openStorage(`sqlite:${path.join(dir, 'a.sqlite')}`);
      await fillEveryTable(a, 'all-1');
      await readEverything(a, 'all-1');
      // 작업 폴더의 줄과 결과물의 사본(work-folder.md 15절 8번). 서버 DB 저장소의 작업도 같은 문장을 쓴다
      await a.transaction('all-1', async (tx) => {
        await tx.setWorkFolder('c'.repeat(32), '/work/all-1', '2026-12-03T00:00:00.000Z');
        await tx.setWorkFolder('c'.repeat(32), '/work/all-1b', '2026-12-03T00:00:01.000Z');
        await tx.workFolder('c'.repeat(32));
        await tx.setOutputCopies('out2', [{ computer: 'c'.repeat(32), path: 'aic-outputs/out2.html', digest: 'd'.repeat(64), bytes: 12, at: '2026-12-03T00:00:02.000Z' }]);
        await tx.output('out2');
        await tx.setOutputCopies('out2', []);
      });
      // 엔진의 일: 조작, 메모, 합치기, 되돌리기, 읽기
      const w = await world(`sqlite:${path.join(dir, 'w.sqlite')}`);
      const s = await sample(w);
      ok(await w.apply(w.human, (await w.reads.readConcept(w.human, null, null, { forScreen: true })).base, [{ op: 'core.memo.add', input: { text: `[장면](${s.$장면1}) 메모` } }]));
      ok(await w.apply(w.ai, s.rev, [{ op: 'node.add', input: { name: '나중' } }]));
      await w.reads.readMemos(w.human);
      await w.reads.readConcept(w.ai, null, null, { memos: 'all' });
      await w.reads.readChanges(w.ai, null);
      // 인스턴스 더하기, 이름 바꾸기, 옮기기 제안, 되돌리기와 다시 하기(revision-about.test.ts 와 같은 차례)
      const added = ok(await w.engine.addInstance(w.ai, { requestId: 'add', base: await w.latest(), package: 'aic.story', title: '둘째' })) as ReturnType<typeof ok> & { instance: string };
      ok(await w.engine.renameInstance(w.human, { requestId: 'rename', base: await w.latest(), instance: added.instance, title: '셋째' }));
      await new Switches(w.engine).propose(w.human, { requestId: 'sw', base: await w.latest(), to: added.instance });
      const op = ok(await w.apply(w.human, await w.latest(), [{ op: 'node.add', input: { name: '민수' } }]));
      ok(await w.apply(w.ai, op.revision, []));
      const undos = new Undos(w.engine);
      await undos.undo(w.human, { requestId: 'undo', base: await w.latest(), instance: added.instance });
      await undos.redo(w.human, { requestId: 'redo', base: await w.latest(), instance: added.instance });
      await w.reads.readInstances(w.human);
      // 같은 파일을 연 다른 코어가 쓴 뒤 따라잡기(cache.ts)
      const other = await openStorage(`sqlite:${path.join(dir, 'w.sqlite')}`);
      await w.reads.readMemos(w.human);
      await other.close();
      // 표 옮기기, 전체 내보내기와 가져오기
      const to = await openStorage(`sqlite:${path.join(dir, 'to.sqlite')}`);
      await copyStorage(a, to);
      const file = path.join(dir, 'export.sqlite');
      await exportStorage(w.storage, file);
      await importStorage(to, file);
      await a.largeFileStats();
      await a.largeFileRows();
      await a.lastChangedAt();
      await a.findKey('k'.repeat(64));
      await to.close();
      await a.close();
      await w.storage.close();
    } finally {
      proto.prepare = prepare;
    }
    // SQLite 저장만 쓰는 문장(sqlite.ts 의 카탈로그 읽기와 표 옮기기의 rowid 쪽 읽기)은 방언으로 옮기지 않는다
    const shared = [...seen].filter((sql) => !/sqlite_master|PRAGMA|WHERE rowid > \?/.test(sql));
    assert.ok(shared.length >= 120, `모은 문장이 ${shared.length}개다`);
    assert.ok(shared.some((sql) => /INSERT OR IGNORE INTO ref_index/.test(sql)) && shared.some((sql) => /ON CONFLICT/.test(sql)) && shared.some((sql) => /RETURNING/.test(sql)));
    assert.ok(shared.some((sql) => /INSERT INTO work_folders/.test(sql)) && shared.some((sql) => /UPDATE work_folders/.test(sql)) && shared.some((sql) => /SET copies/.test(sql)), '작업 폴더의 문장도 옮긴다');
    const sqliteOnly = /\bINSERT OR\b|\bON CONFLICT\b|\bRETURNING\b|\browid\b/i;
    const bare = (text: string) => text.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, '');
    for (const sql of shared) {
      const my = mysqlSql(sql).steps.map((s) => s.sql);
      const ms = mssqlSql(sql);
      for (const out of [...my, ms]) {
        assert.doesNotMatch(bare(out), sqliteOnly, `${sql}\n=> ${out}`);
        assert.doesNotMatch(bare(out), /(?<![\w"])(before|current|keys)(?![\w"])/, `예약어인 칸 이름을 감싼다: ${out}`);
      }
      assert.doesNotMatch(bare(ms), /\?|\bLIMIT\b/, `SQL Server 에 ? 나 LIMIT 이 남지 않는다: ${ms}`);
      const marks = (bare(sql).match(/\?/g) ?? []).length;
      const used = new Set(bare(ms).match(/@p\d+/g) ?? []);
      assert.equal(used.size, marks, `값 표시 ${marks}개가 모두 @p 로 바뀐다: ${ms}`);
    }
    assert.ok(ROW_ORDER_TABLES.length > 0 && AI_ID && HUMAN_ID);
  });
});
