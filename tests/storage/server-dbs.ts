// 서버 DB 시험의 도우미(032 2.3절 2번, 45.4절 2번). PostgreSQL 은 AIC_TEST_DSN 의 DB 에 새 schema 를(pg-schema.ts), MySQL 과 SQL Server 는
// AIC_TEST_MYSQL_DSN, AIC_TEST_MSSQL_DSN 의 서버에 aic_test_<무작위> 데이터베이스를 만들고, 그것을 쓰는 DSN 을 준다. 시험이 끝나면 만든 것만
// 지운다. 서버의 다른 데이터베이스는 건드리지 않는다. DSN 에는 비밀번호가 있으므로 글(시험 이름, 오류, 로그)에 적지 않는다. 오류 글에서도 지운다.
import { randomUUID } from 'node:crypto';
import { TEST_DSN, pgSchema, type TestSchema } from './pg-schema.ts';
import { hideDsnSecrets, targetOfDsn } from '../../packages/core/src/store/server-db.ts';

export const MYSQL_DSN = process.env.AIC_TEST_MYSQL_DSN ?? '';
export const MSSQL_DSN = process.env.AIC_TEST_MSSQL_DSN ?? '';

export interface ServerDb {
  /** 시험 이름에 쓰는 이름. 접속 주소는 넣지 않는다. */
  name: 'PostgreSQL' | 'MySQL' | 'SQL Server';
  kind: 'postgres' | 'mysql' | 'mssql';
  /** 환경 변수가 없으면 건너뛰는 까닭. */
  skip?: string;
  /** 이 시험만 쓰는 빈 저장소. */
  fresh(): Promise<TestSchema>;
}

const newName = () => `aic_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

/** 기준 DSN 의 DB 자리를 name 으로 바꾼다. */
function withDatabase(base: string, name: string): string {
  const u = new URL(base);
  u.pathname = `/${name}`;
  return u.toString();
}

/** 드라이버의 오류 글에서 접속 주소와 비밀번호를 지워 다시 던진다. */
function hidden(e: unknown, dsn: string): Error {
  return new Error(hideDsnSecrets((e as Error)?.message ?? String(e), dsn));
}

async function mysqlRun(sql: string): Promise<void> {
  const { default: mysql } = await import('mysql2/promise');
  const t = targetOfDsn(MYSQL_DSN);
  let conn;
  try {
    conn = await mysql.createConnection({
      host: t.host,
      port: t.port,
      user: t.user,
      password: t.password,
      ...(t.encrypt ? { ssl: { rejectUnauthorized: !t.trustCertificate } } : { allowPublicKeyRetrieval: true }),
    });
    await conn.query(sql);
  } catch (e) {
    throw hidden(e, MYSQL_DSN);
  } finally {
    await conn?.end().catch(() => undefined);
  }
}

export async function mysqlDatabase(): Promise<TestSchema> {
  if (!MYSQL_DSN) throw new Error('AIC_TEST_MYSQL_DSN 이 없다');
  const name = newName();
  await mysqlRun(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  let dropped = false;
  return {
    name,
    dsn: withDatabase(MYSQL_DSN, name),
    drop: async () => {
      if (dropped) return;
      dropped = true;
      await mysqlRun(`DROP DATABASE IF EXISTS ${name}`);
    },
  };
}

/** AIC_TEST_MSSQL_DSN 의 로그인으로 database(기본 master)에서 SQL 묶음 하나를 돌린다. */
export async function mssqlRun(sql: string, database = 'master'): Promise<void> {
  const { default: mssql } = await import('mssql');
  const t = targetOfDsn(MSSQL_DSN);
  const pool = new mssql.ConnectionPool({ server: t.host, port: t.port, user: t.user, password: t.password, database, options: { encrypt: t.encrypt, trustServerCertificate: t.trustCertificate } });
  try {
    await pool.connect();
    await pool.request().batch(sql);
  } catch (e) {
    throw hidden(e, MSSQL_DSN);
  } finally {
    await pool.close().catch(() => undefined);
  }
}

export async function mssqlDatabase(): Promise<TestSchema> {
  if (!MSSQL_DSN) throw new Error('AIC_TEST_MSSQL_DSN 이 없다');
  const name = newName();
  // 서버의 기본 정렬(대개 SQL_Latin1_General_CP1_CI_AS)로 만든다. 사용자의 데이터베이스도 대개 그렇다. AIC 의 글 칸은 칸마다 UTF-8 정렬이다
  await mssqlRun(`CREATE DATABASE ${name}`);
  let dropped = false;
  return {
    name,
    dsn: withDatabase(MSSQL_DSN, name),
    drop: async () => {
      if (dropped) return;
      dropped = true;
      await mssqlRun(`IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${name}; END`);
    },
  };
}

/** 서버 DB 세 가지. 환경 변수가 없는 것은 skip 이 있다. */
export const SERVER_DBS: ServerDb[] = [
  { name: 'PostgreSQL', kind: 'postgres', fresh: pgSchema, ...(TEST_DSN ? {} : { skip: 'AIC_TEST_DSN 이 없다' }) },
  { name: 'MySQL', kind: 'mysql', fresh: mysqlDatabase, ...(MYSQL_DSN ? {} : { skip: 'AIC_TEST_MYSQL_DSN 이 없다' }) },
  { name: 'SQL Server', kind: 'mssql', fresh: mssqlDatabase, ...(MSSQL_DSN ? {} : { skip: 'AIC_TEST_MSSQL_DSN 이 없다' }) },
];

/** 시험이 만든 schema 나 데이터베이스에서 SQL 하나를 드라이버로 바로 돌려 줄을 받는다(저장 구현을 거치지 않고 표를 볼 때). */
export async function queryRows(kind: ServerDb['kind'], place: TestSchema, sql: string): Promise<Array<Record<string, unknown>>> {
  if (kind === 'postgres') {
    const { default: pg } = await import('pg');
    const client = new pg.Client({ connectionString: TEST_DSN });
    try {
      await client.connect();
      // 연결 풀 서버(트랜잭션 모드)는 문장마다 다른 연결로 보낼 수 있어 세션의 SET 이 다음 문장에 남지 않는다. 한 트랜잭션 안에서 SET LOCAL 로 돌린다
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO ${place.name}`);
      const rows = (await client.query(sql)).rows;
      await client.query('COMMIT');
      return rows;
    } catch (e) {
      throw hidden(e, TEST_DSN);
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  if (kind === 'mysql') {
    const { default: mysql } = await import('mysql2/promise');
    const t = targetOfDsn(place.dsn);
    let conn;
    try {
      conn = await mysql.createConnection({ host: t.host, port: t.port, user: t.user, password: t.password, database: t.database, ...(t.encrypt ? { ssl: { rejectUnauthorized: !t.trustCertificate } } : { allowPublicKeyRetrieval: true }) });
      const [rows] = await conn.query(sql);
      return rows as Array<Record<string, unknown>>;
    } catch (e) {
      throw hidden(e, place.dsn);
    } finally {
      await conn?.end().catch(() => undefined);
    }
  }
  const { default: mssql } = await import('mssql');
  const t = targetOfDsn(place.dsn);
  const pool = new mssql.ConnectionPool({ server: t.host, port: t.port, user: t.user, password: t.password, database: t.database, options: { encrypt: t.encrypt, trustServerCertificate: t.trustCertificate } });
  try {
    await pool.connect();
    return (await pool.request().query(sql)).recordset;
  } catch (e) {
    throw hidden(e, place.dsn);
  } finally {
    await pool.close().catch(() => undefined);
  }
}

export type { TestSchema };
