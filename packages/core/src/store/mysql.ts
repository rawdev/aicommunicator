// MySQL 저장(032 45절). 모양은 PostgreSQL 저장(postgres.ts)과 같다: 연결 풀을 쓰고, 작업의 저장 작업은 연결 하나를 그 동안 빌려 첫 문장으로 작업
// id 의 잠금을 얻는다. 잠금은 잠금 표(aic_locks)의 그 줄을 넣으며 고치기로 잡는 줄 잠금이라 transaction 이 끝나면 풀린다(032 45.3절 5번).
// 읽기 전용 저장 작업은 잠금 없이 한 시점의 상태(WITH CONSISTENT SNAPSHOT)를 읽는다. SQL 과 저장 작업(DocTx)은 sql.ts 의 한 벌이고 이 파일의
// 작은 방언 층(mysqlSql, mysqlDdl)이 MySQL 문법으로 옮긴다. 첫 구현은 왕복을 묶지 않고 문장을 하나씩 보낸다(032 45.3절).
// 드라이버(mysql2)는 이 DSN 을 쓸 때만 불러온다(store.ts 의 openStorage). 설치 패키지는 묶은 한 파일로 싣는다(server-db.ts 의 loadDriver).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { Connection, Pool, PoolConnection, PoolOptions, ResultSetHeader, TypeCast } from 'mysql2/promise';
import { StoreBusyError, describeDsn, type DocTx, type DocumentRow, type ParticipantRow, type Storage, type StorageOptions, type StoragePluginRow, type TableAppend, type TableBatch, type TableSet, type TransactionOptions } from './store.ts';
import { openCache, registerCache, type StorageCache, type VersionMark } from './cache.ts';
import {
  MARK_SQL,
  MIGRATIONS,
  ROW_ORDER,
  ROW_ORDER_TABLES,
  SCHEMA_MIGRATIONS,
  SCHEMA_VERSION,
  SqlDocTx,
  TABLES,
  byteOrder,
  documentCount,
  findKey,
  identifier,
  insertKey,
  insertParticipants,
  largeFileRows,
  lastChangedAt,
  listDocuments,
  markOf,
  notePlugin,
  participant,
  participants,
  keyedParticipants,
  workAccessRows,
  revokeKey,
  revokeKeysOf,
  screenPlugins,
  selectRows,
  storagePlugins,
  tableRowCounts,
  trashedDocuments,
  removedDocuments,
  type Row,
  type SqlConn,
} from './sql.ts';
import {
  EXPORT_BATCH,
  Inside,
  KeyedQueue,
  LARGE_CHUNK,
  LOCK_TIMEOUT_MS,
  SERVER_POOL_IDLE_MS,
  ServerOpenError,
  columnOf,
  ddlSteps,
  hideDsnSecrets,
  isUpsert,
  lockName,
  normalizeSql,
  outsideQuotes,
  quoteReserved,
  tableShape,
  targetOfDsn,
  upsertOf,
  loadDriver,
  type ColumnShape,
  type DatabaseList,
  type DdlStep,
  type ServerLogin,
  type Upsert,
} from './server-db.ts';
import { counted } from '../plural.ts';

type MySqlDriver = typeof import('mysql2/promise');

/**
 * 연결마다 거는 sql_mode. ANSI_QUOTES 로 "이름" 을 칸 이름으로 읽고(032 45.3절 2번), 엄격한 모드로 너무 긴 값을 자르지 않고 거절한다.
 * 서버의 설정과 상관없이 같게 하려고 통째로 정한다. NO_BACKSLASH_ESCAPES 가 없어야 드라이버가 값을 글로 넣는 방법이 맞다.
 */
const SQL_MODE = 'ANSI_QUOTES,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY';
/** 넣으며 고치기의 줄 별칭(AS excluded)과 utf8mb4_0900_bin 이 있는 가장 낮은 버전(032 45.1절 4번). */
const MIN_VERSION = [8, 0, 19];
/** 시스템 데이터베이스. 목록에서 뺀다(032 45.2절 2번). */
const SYSTEM_DATABASES = new Set(['information_schema', 'mysql', 'performance_schema', 'sys']);
/** 한 문장에 싣는 줄의 대략의 바이트(표 옮기기). 값은 글로 넣으므로 바이트는 두 배쯤이 된다. 서버의 기본 max_allowed_packet(64MB) 안이다. */
const PUT_BYTES = 16 * 1024 * 1024;
/** 키 칸의 형식(032 45.3절 1번). UTF-8 바이트를 그대로 두므로 견주기와 차례가 SQLite 의 BINARY 와 같다. */
const KEY_TYPE = 'VARBINARY(512)';
const TEXT_TYPE = 'LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin';

/** 방언이 옮긴 문장. 대개 하나이고, 차례 번호(RETURNING)는 넣으며 고치기 뒤 같은 transaction 에서 읽는 둘이다. args 가 null 이면 받은 값 그대로다. */
export interface MySqlPlan {
  steps: Array<{ sql: string; args: number[] | null }>;
}

const plans = new Map<string, MySqlPlan>();

/**
 * 방언 층. 한 벌의 SQL(SQLite 문법)을 MySQL 문법으로 옮긴다. 넣으며 고치기는 문장 표(server-db.ts 의 UPSERTS)로 옮기고, rowid 는 넣은 차례
 * 칸(ROW_ORDER)으로, 예약어인 칸 이름은 따옴표로 감싼다. 값 표시 ? 는 그대로다. LIMIT 과 length 도 그대로 쓴다.
 */
export function mysqlSql(sql: string): MySqlPlan {
  let plan = plans.get(sql);
  if (plan) return plan;
  const s = normalizeSql(sql);
  plan = isUpsert(s) ? upsertPlan(upsertOf(s, 'MySQL')) : { steps: [{ sql: plainSql(s), args: null }] };
  plans.set(sql, plan);
  return plan;
}

function plainSql(s: string): string {
  return quoteReserved(outsideQuotes(s, (t) => t.replace(/\browid\b/g, ROW_ORDER)));
}

/**
 * 넣으며 고치기(032 45.3절 3번). INSERT OR IGNORE 는 첫 키 칸을 그대로 두는 ON DUPLICATE KEY UPDATE 다(INSERT IGNORE 는 다른 오류도 경고로
 * 바꾸므로 쓰지 않는다. 바뀐 줄 수가 SQLite 와 같도록 연결의 FOUND_ROWS 를 끈다). ON CONFLICT DO UPDATE 는 줄 별칭 excluded 를 단
 * ON DUPLICATE KEY UPDATE 이고, 차례 번호는 넣으며 고친 뒤 같은 transaction 에서 그 줄을 읽는다.
 */
function upsertPlan(u: Upsert): MySqlPlan {
  const head = `INSERT INTO ${u.table} (${u.columns.join(', ')}) VALUES ${u.rows.map((r) => `(${r.join(', ')})`).join(', ')}`;
  if (u.kind === 'ignore') return { steps: [{ sql: quoteReserved(`${head} ON DUPLICATE KEY UPDATE ${u.conflict[0]} = ${u.conflict[0]}`), args: null }] };
  if (u.kind === 'update') return { steps: [{ sql: quoteReserved(`${head} AS excluded ON DUPLICATE KEY UPDATE ${u.set}`), args: null }] };
  // 차례 번호는 한 줄이다. 키 칸의 값이 받은 값의 몇 번째인지 찾아 읽는 문장에 준다
  const at = new Map<string, number>();
  let n = 0;
  u.rows[0].forEach((v, i) => {
    if (v === '?') at.set(u.columns[i], n++);
  });
  return {
    steps: [
      { sql: quoteReserved(`${head} ON DUPLICATE KEY UPDATE ${u.set}`), args: null },
      { sql: quoteReserved(`SELECT ${u.returning} FROM ${u.table} WHERE ${u.conflict.map((c) => `${c} = ?`).join(' AND ')}`), args: u.conflict.map((c) => at.get(c)!) },
    ],
  };
}

/** 칸 하나의 MySQL 정의. 키 칸의 글은 VARBINARY(512), 나머지 글은 바이트 차례로 견주는 LONGTEXT, BLOB 은 LONGBLOB, INTEGER 는 BIGINT 다. */
export function mysqlColumn(table: string, c: ColumnShape): string {
  const type = c.type === 'INTEGER' ? 'BIGINT' : c.type === 'BLOB' ? 'LONGBLOB' : tableShape(table).keyColumns.has(c.name) ? KEY_TYPE : TEXT_TYPE;
  return quoteReserved(`${c.name} ${type}${c.rest ? ` ${c.rest}` : ''}`);
}

/** 표 정의의 단계 하나를 MySQL 문장으로. 색인은 IF NOT EXISTS 가 없으므로 부르는 쪽이 있는지 먼저 본다. */
export function mysqlDdl(step: DdlStep): string {
  if (step.kind === 'index') return quoteReserved(`CREATE ${step.unique ? 'UNIQUE ' : ''}INDEX ${step.name} ON ${step.table} (${step.columns.join(', ')})`);
  const parts = step.columns.map((c) => mysqlColumn(step.table, c));
  // 넣은 차례로 읽는 표에는 차례 칸을 맨 앞에 더한다(PostgreSQL 과 같은 자리)
  if ((ROW_ORDER_TABLES as readonly string[]).includes(step.table)) parts.unshift(`${ROW_ORDER} BIGINT NOT NULL AUTO_INCREMENT UNIQUE`);
  if (!step.columns.some((c) => /\bPRIMARY KEY\b/.test(c.rest))) parts.push(quoteReserved(`PRIMARY KEY (${step.primaryKey.join(', ')})`));
  return `CREATE TABLE IF NOT EXISTS ${step.table} (${parts.join(', ')}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`;
}

/**
 * 드라이버가 돌려주는 값. VARBINARY 키 칸(드라이버의 형식 이름 VAR_STRING)은 UTF-8 글로 돌려준다(032 45.3절 1번). LONGBLOB 은 바이트 그대로,
 * LONGTEXT 는 글이다.
 */
const typeCast: TypeCast = (field, next) => {
  if (field.type === 'VAR_STRING' || field.type === 'STRING') return field.string('utf8');
  return next();
};

/** 드라이버에 넘기는 값. 바이트는 Buffer 로, undefined 는 null 로 바꾼다. */
function myValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

/** 바뀐 줄 수. UPDATE 는 SQLite 처럼 조건에 맞은 줄 수다(FOUND_ROWS 를 껐으므로 드라이버의 글에서 읽는다). */
function affectedOf(sql: string, r: ResultSetHeader): number {
  if (/^\s*UPDATE\b/i.test(sql)) {
    const m = /Rows matched:\s*(\d+)/i.exec(r.info ?? '');
    if (m) return Number(m[1]);
  }
  return r.affectedRows ?? 0;
}

/** 연결 하나를 한 벌의 SQL 이 쓰는 모양으로. 방언이 옮긴 문장이 둘이면 차례로 보내고 마지막 읽기의 줄을 돌려준다. */
function myConn(conn: Connection): SqlConn {
  const exec = async (sql: string, args: unknown[]): Promise<{ rows: Row[]; affected: number }> => {
    const plan = mysqlSql(sql);
    let rows: Row[] = [];
    let affected = 0;
    for (const step of plan.steps) {
      const values = (step.args ? step.args.map((i) => args[i]) : args).map(myValue);
      const [result] = await conn.query({ sql: step.sql, values });
      if (Array.isArray(result)) rows = result as Row[];
      else affected += affectedOf(step.sql, result as ResultSetHeader);
    }
    return { rows, affected };
  };
  return {
    get: async (sql, ...args) => (await exec(sql, args)).rows[0],
    all: async (sql, ...args) => (await exec(sql, args)).rows,
    run: async (sql, ...args) => (await exec(sql, args)).affected,
  };
}

/** 잠금의 기다림과 부딪힘은 STORE_BUSY 로, 키 칸보다 긴 값은 알아볼 수 있는 글로 바꾼다. 나머지는 그대로 둔다. */
function busy(e: unknown): unknown {
  const errno = (e as { errno?: unknown } | null)?.errno;
  if (errno === 1205) {
    return new StoreBusyError('Timed out waiting because a core on another computer or process is using the same work (MySQL 1205). Nothing changed and the data is not broken. Try again shortly');
  }
  if (errno === 1213) {
    return new StoreBusyError('Stopped this storage transaction because it clashed with a core on another computer or process using the same data (MySQL 1213). Nothing changed and the data is not broken. Try again');
  }
  if (errno === 1406) {
    const column = /column '(\w+)'/.exec(String((e as Error).message))?.[1] ?? '?';
    return Object.assign(new Error(`A value is too long for column ${column} in MySQL (a key column holds up to 512 bytes). This storage transaction was discarded`), { code: 'ER_DATA_TOO_LONG' });
  }
  return e;
}

/** 버전 글("8.4.3", "10.11.6-MariaDB")이 받을 수 있는 MySQL 인가. 아니면 그 까닭이다. */
export function mysqlVersionProblem(version: string): string | null {
  if (/mariadb/i.test(version)) return `This is MariaDB (${version}). AIC needs MySQL 8.0.19 or later`;
  const parts = (/^(\d+)\.(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
  if (parts.length !== 3) return `Could not read the server version (${version}). AIC needs MySQL 8.0.19 or later`;
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] > MIN_VERSION[i]) return null;
    if (parts[i] < MIN_VERSION[i]) return `The server is MySQL ${version}. AIC needs MySQL 8.0.19 or later`;
  }
  return null;
}

/**
 * 연결의 설정. 암호화 연결이면 TLS 로 접속하고 서버 인증서는 사람이 고른 대로 확인한다. 사람이 암호화 연결을 끄면 MySQL 8 의 기본 로그인
 * 방식(caching_sha2_password)이 비밀번호를 보내려고 서버의 공개 키를 받아야 하므로 받기를 허용한다(032 45.2절 1번).
 */
function connectionOptions(login: ServerLogin, database: string | undefined): PoolOptions {
  return {
    host: login.host,
    port: login.port,
    user: login.user,
    password: login.password,
    ...(database ? { database } : {}),
    // 연결의 글자 집합. 값과 칸을 견줄 때는 칸의 정렬(utf8mb4_0900_bin, VARBINARY)이 이긴다. 접속 인사는 정렬 번호를 한 바이트로 보내므로 0900_bin(309)은 쓰지 못한다
    charset: 'UTF8MB4_BIN',
    // 큰 수와 합(DECIMAL)을 SQLite 처럼 수로 받는다
    decimalNumbers: true,
    // 바뀐 줄 수가 SQLite 와 같도록 한다(INSERT ... ON DUPLICATE KEY UPDATE 가 그대로 둔 줄은 0)
    flags: ['-FOUND_ROWS'],
    typeCast,
    connectTimeout: 15_000,
    ...(login.encrypt ? { ssl: { rejectUnauthorized: !login.trustCertificate } } : { allowPublicKeyRetrieval: true }),
  };
}

async function driver(): Promise<MySqlDriver> {
  return (await loadDriver('mysql2')) as MySqlDriver;
}

/** 열지 못한 까닭. 비밀번호가 틀리면 login_failed, 버전이 낮으면 server_too_old, 나머지는 connect_failed 다. 글에 비밀번호를 넣지 않는다. */
function openFailure(dsn: string, e: unknown): ServerOpenError {
  const errno = (e as { errno?: unknown } | null)?.errno;
  const reason = e instanceof ServerOpenError ? e.reason : errno === 1045 ? 'login_failed' : 'connect_failed';
  const out = new ServerOpenError(`Could not open MySQL (${describeDsn(dsn)}): ${hideDsnSecrets((e as Error)?.message ?? String(e), dsn)}`, reason);
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string') Object.assign(out, { code });
  return out;
}

export async function openMysql(dsn: string, options: StorageOptions = {}): Promise<Storage> {
  let pool: Pool | undefined;
  try {
    const target = targetOfDsn(dsn);
    if (!target.database) throw new Error('The connection address has no database name');
    const mysql = await driver();
    const lockWaitSeconds = Math.max(1, Math.ceil(Math.max(0, options.busyTimeoutMs ?? LOCK_TIMEOUT_MS) / 1000));
    pool = mysql.createPool({
      ...connectionOptions(target, target.database),
      connectionLimit: 10,
      maxIdle: 10,
      idleTimeout: SERVER_POOL_IDLE_MS,
      enableKeepAlive: true,
    });
    const storage = new MySqlStorage(pool, target.database, lockWaitSeconds, openCache(options.cache));
    await storage.open();
    return storage;
  } catch (e) {
    await pool?.end().catch(() => undefined);
    const mapped = busy(e);
    if (mapped instanceof StoreBusyError) throw mapped;
    throw openFailure(dsn, e);
  }
}

/**
 * 로그인이 볼 수 있는 데이터베이스 목록(032 45.2절 2번, 3번). 데이터베이스를 정하지 않고 접속해 SHOW DATABASES 를 읽고 바로 닫는다. 시스템
 * 데이터베이스는 뺀다. 비밀번호가 틀리면 login_failed, 서버에 닿지 못하면 connect_failed 로 던진다. 목록을 읽지 못하거나 비었으면 listed 가
 * false 다.
 */
export async function listMysqlDatabases(login: ServerLogin): Promise<DatabaseList> {
  const mysql = await driver();
  let conn: Connection;
  try {
    conn = await mysql.createConnection(connectionOptions(login, undefined));
  } catch (e) {
    const errno = (e as { errno?: unknown } | null)?.errno;
    throw new ServerOpenError((e as Error)?.message ?? String(e), errno === 1045 ? 'login_failed' : 'connect_failed');
  }
  try {
    const [rows] = await conn.query('SHOW DATABASES');
    const names = (rows as Row[]).map((r) => String(Object.values(r)[0])).filter((n) => !SYSTEM_DATABASES.has(n.toLowerCase()));
    return names.length > 0 ? { databases: names.sort(byteOrder), listed: true } : { databases: [], listed: false, reason: 'empty' };
  } catch {
    return { databases: [], listed: false, reason: 'not_permitted' };
  } finally {
    await conn.end().catch(() => conn.destroy());
  }
}

class MySqlStorage implements Storage {
  private readonly inside = new Inside();
  private readonly queue = new KeyedQueue();
  /** 세션 설정(sql_mode, 격리 수준, 잠금 기다림)을 건 연결. */
  private readonly ready = new WeakSet<object>();
  private closed: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly database: string,
    /** 다른 프로세스가 같은 작업의 잠금을 쥐고 있을 때 기다리는 시간(초, innodb_lock_wait_timeout). */
    private readonly lockWaitSeconds: number,
    /** 코어 캐시(cache.ts). 껐으면 null 이다. */
    private readonly cache: StorageCache | null,
  ) {
    registerCache(this, cache);
  }

  private get globalLock(): string {
    return lockName('global', '');
  }

  async open(): Promise<void> {
    const version = String((await this.read((c) => c.get('SELECT VERSION() AS v')))?.v ?? '');
    const problem = mysqlVersionProblem(version);
    if (problem) throw new ServerOpenError(problem, 'server_too_old');
    await this.read(async (c) => {
      await c.run('CREATE TABLE IF NOT EXISTS aic_locks (name VARBINARY(64) NOT NULL PRIMARY KEY) ENGINE=InnoDB');
    });
    await this.migrate();
  }

  /**
   * 풀에서 연결 하나를 빌린다. 처음 빌린 연결에는 세션 설정을 건다: sql_mode(ANSI_QUOTES 와 엄격한 모드), 쓰는 저장 작업의 격리 수준 READ
   * COMMITTED(PostgreSQL 과 같다), 다른 프로세스의 잠금을 기다리는 시간. 설정이 실패한 연결은 버린다.
   */
  private async acquire(): Promise<PoolConnection> {
    const conn = await this.pool.getConnection();
    if (this.ready.has(conn.connection)) return conn;
    try {
      // 쉬는 동안 서버가 끊은 연결의 오류는 풀이 그 연결을 버리는 것으로 끝난다. 받는 곳이 없으면 프로세스가 끝나므로 받아 둔다
      (conn.connection as unknown as { on(e: string, f: () => void): void }).on('error', () => undefined);
      await conn.query(`SET SESSION sql_mode = '${SQL_MODE}', SESSION transaction_isolation = 'READ-COMMITTED', SESSION innodb_lock_wait_timeout = ${this.lockWaitSeconds}`);
    } catch (e) {
      conn.destroy();
      throw e;
    }
    this.ready.add(conn.connection);
    return conn;
  }

  /**
   * 연결 하나를 빌려 transaction 하나를 한다. lock 이 있으면 첫 문장으로 그 잠금(잠금 표의 줄)을 잡는다. versionOf 에 작업 id 를 주면 잠금 뒤에
   * 그 작업의 버전 표시(마지막 revision)를 읽어 work 에 준다. READ COMMITTED 에서는 문장마다 그 문장을 시작할 때의 상태를 보므로 잠금을 쥐었던
   * 쪽의 commit 을 본다. readOnly 는 반복 읽기의 한 시점(WITH CONSISTENT SNAPSHOT)을 읽는 읽기 전용 transaction 이다. work 가 던지면 ROLLBACK
   * 이다. ROLLBACK 도 실패한 연결은 풀에 돌려주지 않고 버린다.
   */
  private async withTx<T>(lock: string | null, work: (c: SqlConn, conn: PoolConnection, mark: VersionMark | null) => Promise<T>, readOnly = false, versionOf: string | null = null): Promise<T> {
    const conn = await this.acquire().catch((e) => {
      throw busy(e);
    });
    const c = myConn(conn);
    let mark: VersionMark | null = null;
    try {
      if (readOnly) {
        await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      } else await conn.query('START TRANSACTION');
      if (lock !== null) await conn.query('INSERT INTO aic_locks (name) VALUES (?) ON DUPLICATE KEY UPDATE name = name', [lock]);
      if (versionOf !== null) mark = markOf(await c.get(MARK_SQL, versionOf));
    } catch (e) {
      await this.abandon(conn);
      throw busy(e);
    }
    let out: T;
    try {
      out = await work(c, conn, mark);
    } catch (e) {
      await this.abandon(conn);
      throw busy(e);
    }
    try {
      await conn.query('COMMIT');
    } catch (e) {
      // COMMIT 이 실패한 연결은 transaction 이 어떤 상태인지 모르므로 ROLLBACK 해 보고, 그것도 안 되면 버린다
      await this.abandon(conn);
      throw busy(e);
    }
    conn.release();
    return out;
  }

  /** 실패한 transaction 의 연결. ROLLBACK 하고 돌려준다. ROLLBACK 도 안 되면 버린다. */
  private async abandon(conn: PoolConnection): Promise<void> {
    try {
      await conn.query('ROLLBACK');
      conn.release();
    } catch {
      conn.destroy();
    }
  }

  /** 작업 밖의 읽기. 연결 하나를 빌려 transaction 없이(문장마다 commit) 읽는다. */
  private read<T>(job: (c: SqlConn) => Promise<T>): Promise<T> {
    return this.inside.run(async () => {
      const conn = await this.acquire().catch((e) => {
        throw busy(e);
      });
      try {
        return await job(myConn(conn));
      } catch (e) {
        throw busy(e);
      } finally {
        conn.release();
      }
    });
  }

  private async appliedVersion(c: SqlConn): Promise<number> {
    const t = await c.get("SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'schema_migrations'");
    if (Number(t?.n ?? 0) === 0) return 0;
    return Number((await c.get('SELECT max(version) AS v FROM schema_migrations'))?.v ?? 0);
  }

  /**
   * 열 때 한 번. 이미 맞으면 잠그지 않는다. MySQL 의 표 정의(DDL)는 transaction 밖이라(문장마다 commit 된다) 잠금 표의 줄 잠금은 첫 DDL 에서
   * 풀린다. 그래서 마이그레이션만은 세션의 이름 잠금(GET_LOCK)으로 두 프로세스가 함께 열어도 한쪽만 적용한다. 단계는 모두 다시 해도 되는
   * 모양이고(표는 IF NOT EXISTS, 색인과 칸은 있는지 보고 만든다) 번호는 그 마이그레이션의 단계를 모두 마친 뒤에 적으므로, 도중에 끊겨도 다음에
   * 열 때 이어서 한다. 번호는 SQLite 와 같다.
   */
  private async migrate(): Promise<void> {
    if ((await this.read((c) => this.appliedVersion(c))) >= SCHEMA_VERSION) return;
    await this.inside.run(async () => {
      const conn = await this.acquire();
      const c = myConn(conn);
      // 이름 잠금은 서버 전체에 하나이므로 데이터베이스 이름을 섞는다(64글자까지)
      const name = `aic_migrate_${createHash('sha256').update(this.database, 'utf8').digest('hex').slice(0, 40)}`;
      try {
        const got = Number((await c.get('SELECT GET_LOCK(?, ?) AS l', name, this.lockWaitSeconds))?.l ?? 0);
        if (got !== 1) throw new StoreBusyError('Timed out waiting because a core on another computer or process is preparing the same database. Try again shortly');
        try {
          await c.run(mysqlDdl(ddlSteps(SCHEMA_MIGRATIONS)[0]));
          const from = await this.appliedVersion(c);
          for (const m of MIGRATIONS) {
            if (m.version <= from) continue;
            // 마이그레이션 앞의 DB 는 SQLite 뿐이므로 legacyColumns 는 쓰지 않는다. 새 DB 의 표 정의에 그 칸이 이미 있다
            for (const step of ddlSteps(`${m.ddl ?? ''};${m.pgDdl ?? ''}`)) await this.applyStep(c, step);
            for (const [table, decls] of m.columns ?? []) {
              for (const d of decls) {
                const col = columnOf(d);
                const has = await c.get('SELECT 1 AS x FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', table, col.name);
                if (!has) await c.run(`ALTER TABLE ${identifier(table)} ADD COLUMN ${mysqlColumn(table, col)}`);
              }
            }
            await conn.query('START TRANSACTION');
            try {
              if (m.fill) await m.fill(c);
              await c.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', m.version, new Date().toISOString());
              await conn.query('COMMIT');
            } catch (e) {
              await conn.query('ROLLBACK').catch(() => undefined);
              throw e;
            }
          }
        } finally {
          await c.get('SELECT RELEASE_LOCK(?) AS l', name).catch(() => undefined);
        }
      } catch (e) {
        throw busy(e);
      } finally {
        conn.release();
      }
    });
  }

  private async applyStep(c: SqlConn, step: DdlStep): Promise<void> {
    if (step.kind === 'index') {
      const has = await c.get('SELECT 1 AS x FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1', step.table, step.name);
      if (has) return;
    }
    await c.run(mysqlDdl(step));
  }

  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    const readOnly = options.readOnly === true;
    const run = async (): Promise<T> => {
      let tx: SqlDocTx | null = null;
      const out = await this.withTx(
        readOnly ? null : lockName('document', documentId),
        async (c, _conn, mark) => {
          const t = (tx = new SqlDocTx(c, documentId, readOnly, { mark, cache: this.cache }));
          try {
            await t.begin();
            return await work(t);
          } finally {
            t.end();
          }
        },
        readOnly,
        documentId,
      );
      // withTx 가 COMMIT 까지 마쳤다. COMMIT 이 실패했거나 됐는지 모르면 withTx 가 던지므로 캐시에 넣지 않는다. 같은 작업의 잠금 저장 작업은
      // 프로세스 안의 차례(queue) 안에서 넣으므로 캐시에 넣는 차례가 commit 의 차례와 같다
      (tx as SqlDocTx | null)?.committed();
      return out;
    };
    // 읽기 전용은 차례와 잠금을 기다리지 않고 한 시점의 상태를 읽는다(postgres.ts 와 같다)
    if (readOnly) return this.inside.run(run);
    return this.inside.run(() => this.queue.run(documentId, run));
  }

  listDocuments(): Promise<DocumentRow[]> {
    return this.read((c) => listDocuments(c));
  }

  trashedDocuments(): Promise<DocumentRow[]> {
    return this.read((c) => trashedDocuments(c));
  }

  removedDocuments(): Promise<DocumentRow[]> {
    return this.read((c) => removedDocuments(c));
  }

  documentCount(): Promise<number> {
    return this.read((c) => documentCount(c));
  }

  ensureParticipants(rows: ParticipantRow[]): Promise<ParticipantRow[]> {
    return this.inside.run(() => this.withTx(this.globalLock, (c) => insertParticipants(c, rows)));
  }

  participants(): Promise<ParticipantRow[]> {
    return this.read((c) => participants(c));
  }

  /** 한 번 찾은 참여자는 캐시에서 답한다(postgres.ts 와 같다). */
  participant(id: string): Promise<ParticipantRow | null> {
    const cache = this.cache;
    const kept = cache?.participants.get(id);
    if (kept && !cache!.check) return this.inside.run(async () => ({ ...kept }));
    return this.read(async (c) => {
      const found = await participant(c, id);
      if (kept && (!found || found.kind !== kept.kind || found.name !== kept.name)) {
        throw new Error(`The cache differs from the DB (participant ${id}): cache ${JSON.stringify(kept)}, DB ${JSON.stringify(found)}`);
      }
      if (found) cache?.noteParticipants([found]);
      return found;
    });
  }

  insertKey(hash: string, participant: string, createdAt: string): Promise<void> {
    return this.inside.run(() => this.withTx(this.globalLock, (c) => insertKey(c, hash, participant, createdAt)));
  }

  /** 요청마다 부르는 접속 키 확인. 기억하지 않고 매번 DB 에서 읽는다(999 3.3절). */
  findKey(hash: string): Promise<{ participant: string; revokedAt: string | null } | null> {
    return this.read((c) => findKey(c, hash));
  }

  revokeKey(hash: string, at: string): Promise<void> {
    return this.inside.run(() => this.withTx(this.globalLock, (c) => revokeKey(c, hash, at)));
  }

  revokeKeysOf(participant: string, at: string): Promise<number> {
    return this.inside.run(() => this.withTx(this.globalLock, (c) => revokeKeysOf(c, participant, at)));
  }

  keyedParticipants(): Promise<string[]> {
    return this.read((c) => keyedParticipants(c));
  }

  workAccessRows(): Promise<Array<{ document: string; participant: string }>> {
    return this.read((c) => workAccessRows(c));
  }

  storagePlugins(): Promise<StoragePluginRow[]> {
    return this.read((c) => storagePlugins(c));
  }

  screenPlugins(): Promise<string[]> {
    return this.read((c) => screenPlugins(c));
  }

  lastChangedAt(): Promise<Record<string, string>> {
    return this.read((c) => lastChangedAt(c));
  }

  /** 빌려 준 연결이 돌아오기를 기다려 닫는다. 두 번 불러도 한 번만 닫는다. */
  close(): Promise<void> {
    return this.inside.run(() => (this.closed ??= this.pool.end()));
  }

  // 큰 파일의 원본(large_files 표). PostgreSQL 과 같은 모양이다: 원본 하나를 LARGE_CHUNK 씩 나눈 줄로 두고, 넣을 때는 한 transaction 안에서
  // 줄마다 넣은 뒤 sha256 이 이름과 다르면 모두 버린다. 같은 digest 를 두 곳에서 함께 넣지 않게 그 digest 의 잠금을 쥔다
  putLargeFile(_work: string, digest: string, _mediaType: string, file: string): Promise<void> {
    return this.inside.run(() =>
      this.withTx(lockName('file', digest), async (c) => {
        if ((await c.get('SELECT 1 AS x FROM large_files WHERE digest = ? AND seq = 0', digest)) !== undefined) return;
        const hash = createHash('sha256');
        let seq = 0;
        for await (const part of fs.createReadStream(file, { highWaterMark: LARGE_CHUNK })) {
          const chunk = part as Buffer;
          hash.update(chunk);
          await c.run('INSERT INTO large_files (digest, seq, content) VALUES (?, ?, ?)', digest, seq, chunk);
          seq += 1;
        }
        if (seq === 0) await c.run('INSERT INTO large_files (digest, seq, content) VALUES (?, ?, ?)', digest, 0, Buffer.alloc(0));
        if (hash.digest('hex') !== digest) throw new Error('The sha256 of the original differs from its name. It was not put in');
      }),
    );
  }

  async readLargeFile(_work: string, digest: string): Promise<{ bytes: number; stream: Readable } | null> {
    const row = await this.read((c) => c.get('SELECT count(*) AS n, coalesce(sum(length(content)), 0) AS b FROM large_files WHERE digest = ?', digest));
    const parts = Number(row?.n ?? 0);
    if (parts === 0) return null;
    const self = this;
    async function* chunks(): AsyncGenerator<Buffer> {
      for (let seq = 0; seq < parts; seq += 1) {
        const r = await self.read((c) => c.get('SELECT content FROM large_files WHERE digest = ? AND seq = ?', digest, seq));
        if (!r) throw new Error('A large original was deleted while reading it');
        yield Buffer.from(r.content as Uint8Array);
      }
    }
    return { bytes: Number(row?.b ?? 0), stream: Readable.from(chunks(), { objectMode: false }) };
  }

  async hasLargeFile(_work: string, digest: string): Promise<boolean> {
    return (await this.read((c) => c.get('SELECT 1 AS x FROM large_files WHERE digest = ? AND seq = 0', digest))) !== undefined;
  }

  /** 아무 작업도 그 원본을 쓰지 않을 때만 지운다. 견주기와 지우기가 한 문장이다. */
  deleteLargeFile(_work: string, digest: string): Promise<boolean> {
    return this.inside.run(() =>
      this.withTx(lockName('file', digest), async (c) => {
        await c.run('DELETE FROM large_files WHERE digest = ? AND NOT EXISTS (SELECT 1 FROM files WHERE digest = ? AND large = 1 AND original_removed_at IS NULL)', digest, digest);
        return (await c.get('SELECT 1 AS x FROM large_files WHERE digest = ? AND seq = 0', digest)) === undefined;
      }),
    );
  }

  async largeFileStats(): Promise<{ files: number; bytes: number }> {
    const r = await this.read((c) => c.get('SELECT count(DISTINCT digest) AS n, coalesce(sum(length(content)), 0) AS b FROM large_files'));
    return { files: Number(r?.n ?? 0), bytes: Number(r?.b ?? 0) };
  }

  largeFileRows(): Promise<Array<{ digest: string; mediaType: string; bytes: number }>> {
    return this.read((c) => largeFileRows(c));
  }

  // 표 옮기기(aic copy-db). 코어의 요청은 쓰지 않는다.
  schemaVersion(): Promise<number> {
    return this.read((c) => this.appliedVersion(c));
  }

  tables(): Promise<Array<{ name: string; columns: string[] }>> {
    return this.read((c) => this.tableList(c));
  }

  tableRowCounts(): Promise<Array<{ table: string; rows: number }>> {
    return this.read((c) => tableRowCounts(c));
  }

  /** 한 시점(WITH CONSISTENT SNAPSHOT)의 읽기 전용 transaction 하나로 읽으므로 모든 표가 한 시점의 상태다. */
  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    return this.inside.run(() => this.withTx(null, (c, conn) => this.exportRows(c, conn, each), true));
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 넣는다. 넣은 차례로 읽는 표는 받은 차례대로 넣으므로 차례 칸이 그 차례를 따른다. */
  importTables(fill: (target: TableSet) => Promise<void>): Promise<void> {
    return this.inside.run(() =>
      this.withTx(this.globalLock, async (c, conn) => {
        const tables = await this.tableList(c);
        const filled: string[] = [];
        for (const t of tables) {
          const n = Number((await c.get(`SELECT count(*) AS n FROM ${t.name}`))!.n);
          if (n > 0) filled.push(`${t.name} ${counted(n, 'row')}`);
        }
        if (filled.length > 0) throw new Error(`The destination is not empty (${filled.join(', ')}). Copying is only into an empty DB`);
        const columns = new Map(tables.map((t) => [t.name, t.columns]));
        await fill({
          put: (batch) => this.putRows(conn, columns, batch),
          read: (each) => this.exportRows(c, conn, each),
        });
      }).then(() => this.cache?.clear()),
    );
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 더한다. 표에 줄이 있어도 된다. */
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T> {
    return this.inside.run(async () => {
      const out = await this.withTx(this.globalLock, async (c, conn) => {
        const columns = new Map((await this.tableList(c)).map((t) => [t.name, t.columns]));
        return work({
          select: (table, cols, where) => selectRows(c, table, cols, where),
          put: (batch) => this.putRows(conn, columns, batch),
          notePlugin: (plugin, version, place) => notePlugin(c, plugin, version, new Date().toISOString(), place ?? null),
        });
      });
      this.cache?.clear();
      return out;
    });
  }

  /** 여러 줄을 한 INSERT 로 넣는다. 한 문장의 크기(PUT_BYTES)와 줄 수(1000)를 넘지 않게 나눈다. 칸은 그 표의 모든 칸이어야 한다. */
  private async putRows(conn: PoolConnection, columns: Map<string, string[]>, batch: TableBatch): Promise<void> {
    if (columns.get(batch.table)?.join() !== batch.columns.join()) throw new Error(`The columns of table ${batch.table} differ from the destination`);
    const row = `(${batch.columns.map(() => '?').join(', ')})`;
    const head = quoteReserved(`INSERT INTO ${identifier(batch.table)} (${batch.columns.join(', ')}) VALUES `);
    const size = (r: unknown[]) => r.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length * 3 : v instanceof Uint8Array ? v.length * 2 : 24), 16);
    let part: unknown[][] = [];
    let bytes = 0;
    const flush = async () => {
      if (part.length === 0) return;
      await conn.query({ sql: head + part.map(() => row).join(', '), values: part.flat().map(myValue) });
      part = [];
      bytes = 0;
    };
    for (const r of batch.rows) {
      const n = size(r);
      if (part.length > 0 && (bytes + n > PUT_BYTES || part.length >= 1000)) await flush();
      part.push(r);
      bytes += n;
    }
    await flush();
  }

  /** 알려진 표와 그 칸(이름 차례). 차례 칸은 SQLite 에 없으므로 뺀다. 같은 데이터베이스에 다른 프로그램의 표가 있어도 건드리지 않는다. */
  private async tableList(c: SqlConn): Promise<Array<{ name: string; columns: string[] }>> {
    const rows = await c.all('SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE()');
    const byTable = new Map<string, string[]>();
    for (const r of rows) {
      const table = String(r.t);
      if (r.c === ROW_ORDER) continue;
      byTable.set(table, [...(byTable.get(table) ?? []), String(r.c)]);
    }
    return TABLES.map((name) => {
      const columns = byTable.get(name);
      if (!columns) throw new Error(`Table ${name} does not exist`);
      return { name, columns: columns.map(identifier).sort() };
    });
  }

  /** 모든 표를 묶음마다 내준다. 넣은 차례로 읽는 표는 차례 칸 차례로, 나머지는 기본 키 차례로 준다. 열린 transaction 안에서 부른다. */
  private async exportRows(c: SqlConn, conn: PoolConnection, each: (batch: TableBatch) => Promise<void>): Promise<void> {
    for (const t of await this.tableList(c)) {
      const order = (ROW_ORDER_TABLES as readonly string[]).includes(t.name) ? ROW_ORDER : tableShape(t.name).primaryKey.join(', ');
      for (let offset = 0; ; offset += EXPORT_BATCH) {
        const sql = quoteReserved(`SELECT ${t.columns.join(', ')} FROM ${t.name} ORDER BY ${order} LIMIT ${EXPORT_BATCH} OFFSET ${offset}`);
        const [rows] = await conn.query({ sql, rowsAsArray: true });
        const list = rows as unknown as unknown[][];
        if (list.length > 0) await each({ table: t.name, columns: t.columns, rows: list });
        if (list.length < EXPORT_BATCH) break;
      }
    }
  }
}
