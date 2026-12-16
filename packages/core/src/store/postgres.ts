// PostgreSQL 저장(032 2.2절). 연결 풀을 쓰고, 작업의 transaction 은 연결 하나를 그 transaction 동안 빌려 BEGIN 뒤 첫 문장으로
// 작업 id 의 잠금(pg_advisory_xact_lock)을 얻는다. 그래서 코어를 여러 프로세스로 돌려도 한 작업은 하나씩이고 다른 작업은 함께 돈다.
// 읽기만 하는 요청도 보통은 같은 잠금 안에서 읽는다. 읽기 전용으로 연 저장 작업(aic watch 의 읽기)만 잠금 없이 한 시점의 상태를 읽는다.
// 참여자와 키를 바꾸는 일과 마이그레이션은 전역 잠금 하나로 하나씩 한다.
// SQL 과 저장 작업(DocTx)은 SQLite 구현과 같은 sql.ts 의 한 벌이고, 이 파일의 작은 방언 층(pgSql, pgDdl)이 PostgreSQL 문법으로 옮긴다.
// 연결 풀 서버(PgBouncer 의 transaction 방식)를 거쳐도 되도록 잠금과 설정은 모두 transaction 안에 둔다(SET LOCAL, xact 잠금).
// 원격 DB 는 문장마다 왕복하므로 transaction 의 시작(BEGIN, 설정, 잠금, 작업의 버전 표시, 거의 모든 읽기가 묻는 작은 읽기)과 접속 키 찾기는 값 표시
// 없는 여러 문장 하나로 보낸다. 작업 밖의 읽기도 BEGIN 과 첫 문장을 함께 보낸다. 쓰기를 보내지 않은 transaction 은 COMMIT 의 답을 기다리지 않는다.
// 드라이버(pg)는 이 DSN 을 쓸 때만 불러온다(store.ts 의 openStorage).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { StoreBusyError, describeDsn, type DocTx, type DocumentRow, type ParticipantRow, type Storage, type StorageOptions, type StoragePluginRow, type TableAppend, type TableBatch, type TableSet, type TransactionOptions } from './store.ts';
import { openCache, registerCache, type StorageCache, type VersionMark } from './cache.ts';
import {
  FIND_KEY_SQL,
  MARK_SQL,
  MIGRATIONS,
  PREFETCH,
  prefetchedOf,
  ROW_ORDER,
  ROW_ORDER_TABLES,
  SCHEMA_MIGRATIONS,
  SCHEMA_VERSION,
  SqlDocTx,
  TABLES,
  documentCount,
  findKey,
  identifier,
  insertKey,
  insertParticipants,
  keyOf,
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
  type Prefetched,
  type Row,
  type SqlConn,
} from './sql.ts';
import { Inside, KeyedQueue } from './server-db.ts';
import { counted } from '../plural.ts';

/** PostgreSQL 의 int8 형식 번호. 차례 번호와 줄 수가 이 형식이다. */
const INT8 = 20;
/** 표를 옮길 때 한 번에 읽는 줄 수. */
const BATCH = 500;
/** 큰 원본을 나눠 두는 줄 하나의 바이트 수. 넣고 읽을 때 메모리에 드는 것도 이만큼이다. */
const LARGE_CHUNK = 4 * 1024 * 1024;
/** 한 문장의 값 표시는 65535 개까지다. 여러 줄을 한 INSERT 로 넣을 때 이만큼 아래로 나눈다. */
const MAX_PARAMS = 60_000;
/** 잠금을 기다리다 시간을 넘음(55P03), 서로 기다림(40P01), 직렬화 실패(40001). 데이터는 깨지지 않고 다시 하면 된다. */
const BUSY_CODES = new Set(['55P03', '40P01', '40001']);
/**
 * 다른 프로세스가 같은 작업의 잠금을 쥐고 있을 때 기다리는 기본 시간(ms). 원격 DB 는 문장마다 왕복이 있어 정상인 저장 작업도 몇 초가
 * 걸리므로 SQLite 의 5초보다 길게 둔다. 같은 프로세스 안의 요청은 잠금 앞에서 차례를 기다리므로(KeyedQueue) 이 시간을 쓰지 않는다.
 */
const LOCK_TIMEOUT_MS = 30_000;

/**
 * 저장소 하나가 DB 로 보낸 왕복의 수(시험과 측정이 읽는다). queries 는 연결이 보낸 query 의 수이고 값 표시 없는 여러 문장 하나는 한 번이다.
 * connects 는 새로 연 연결의 수다(원격 DB 는 연결 하나를 여는 데 여러 번 왕복한다). trace 를 주면 query 마다 그 글을 받는다. 보통의 출력에는
 * 아무것도 쓰지 않는다.
 */
export interface RoundTrips {
  queries: number;
  connects: number;
  /** queries 가운데 답을 기다리지 않고 보낸 COMMIT(commitLater)의 수. 요청이 기다린 왕복은 queries 에서 이것을 뺀 것이다. */
  background: number;
  trace: ((sql: string) => void) | null;
}

const roundTrips = new WeakMap<object, RoundTrips>();

/** 그 PostgreSQL 저장소의 왕복 수. PostgreSQL 저장소가 아니면 null 이다. */
export function roundTripsOf(storage: Storage): RoundTrips | null {
  return roundTrips.get(storage) ?? null;
}

const converted = new Map<string, string>();

/** 값 표시를 빼고 방언만 옮긴다. INSERT OR IGNORE 는 ON CONFLICT DO NOTHING 으로, rowid 는 넣은 차례 칸(ROW_ORDER)으로 바꾼다. */
function dialect(sql: string): string {
  let out = sql;
  if (/^\s*INSERT OR IGNORE INTO /.test(out)) out = `${out.replace('INSERT OR IGNORE INTO ', 'INSERT INTO ')} ON CONFLICT DO NOTHING`;
  return out.replace(/\browid\b/g, ROW_ORDER);
}

/**
 * 방언 층. 한 벌의 SQL(SQLite 문법)을 PostgreSQL 문법으로 옮긴다. INSERT OR IGNORE 는 ON CONFLICT DO NOTHING 으로, rowid 는
 * 넣은 차례 칸(ROW_ORDER)으로, 값 표시 ? 는 $1, $2 로 바꾼다. sql.ts 의 SQL 에는 글 안의 ? 가 없다.
 */
export function pgSql(sql: string): string {
  let out = converted.get(sql);
  if (out !== undefined) return out;
  let n = 0;
  out = dialect(sql).replace(/\?/g, () => `$${(n += 1)}`);
  converted.set(sql, out);
  return out;
}

/**
 * 값 표시 ? 에 값을 글로 넣은 문장. 값 표시가 없는 여러 문장 하나(한 번의 왕복)에 이어 붙일 때 쓴다. 값은 모두 드라이버의 escapeLiteral 로
 * 감싼 따옴표 글(형식이 정해지지 않은 상수)로 넣는다. 그래서 수도 글로 넣고, 서버가 값 표시처럼 칸의 형식으로 읽는다. null 은 NULL 이다.
 * 바이트와 그 밖의 값은 글로 넣지 않고 null 을 돌려준다(부르는 쪽이 값 표시로 따로 보낸다).
 */
export function pgInline(sql: string, args: unknown[], escapeLiteral: (s: string) => string): string | null {
  const parts: string[] = [];
  for (const v of args) {
    if (v === null || v === undefined) parts.push('NULL');
    else if (typeof v === 'string') parts.push(escapeLiteral(v));
    else if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'bigint' || typeof v === 'boolean') parts.push(escapeLiteral(String(v)));
    else return null;
  }
  let i = 0;
  const out = dialect(sql).replace(/\?/g, () => parts[i++] ?? '?');
  return i === parts.length ? out : null;
}

/** 쓰기가 아닌 문장(SELECT 로 시작한다). 쓰기를 보내지 않은 transaction 만 COMMIT 을 기다리지 않는다. */
const READ_SQL = /^\s*SELECT\b/i;

/**
 * 방언 층의 표 정의. BLOB 은 BYTEA, INTEGER 는 BIGINT(SQLite 의 INTEGER 는 8바이트다), TEXT 는 바이트 차례로 견주는 TEXT COLLATE "C" 다.
 * 그래서 ORDER BY 의 글 차례가 SQLite(BINARY)와 같다. 넣은 차례로 읽는 표에는 차례 칸을 맨 앞에 더한다.
 */
export function pgDdl(ddl: string): string {
  return ddl
    .replace(/\bBLOB\b/g, 'BYTEA')
    .replace(/\bINTEGER\b/g, 'BIGINT')
    .replace(/\bTEXT\b/g, 'TEXT COLLATE "C"')
    .replace(/CREATE TABLE IF NOT EXISTS (\w+) \(/g, (whole, table: string) =>
      (ROW_ORDER_TABLES as readonly string[]).includes(table) ? `${whole}${ROW_ORDER} BIGINT GENERATED ALWAYS AS IDENTITY, ` : whole,
    );
}

function pgConn(client: Pool | PoolClient): SqlConn {
  return {
    get: async (sql, ...args) => (await client.query(pgSql(sql), args)).rows[0] as Row | undefined,
    all: async (sql, ...args) => (await client.query(pgSql(sql), args)).rows as Row[],
    run: async (sql, ...args) => (await client.query(pgSql(sql), args)).rowCount ?? 0,
  };
}

/** transaction 하나의 연결. 쓰기 문장(SELECT 가 아닌 것)을 보냈는지 적는다. */
function txConn(client: PoolClient, sent: { write: boolean }): SqlConn {
  const query = (sql: string, args: unknown[]) => {
    if (!READ_SQL.test(sql)) sent.write = true;
    return client.query(pgSql(sql), args);
  };
  return {
    get: async (sql, ...args) => (await query(sql, args)).rows[0] as Row | undefined,
    all: async (sql, ...args) => (await query(sql, args)).rows as Row[],
    run: async (sql, ...args) => (await query(sql, args)).rowCount ?? 0,
  };
}

/**
 * 읽기 전용 transaction 이 끝났다. 쓴 것이 없으므로 COMMIT 의 답을 기다리지 않고 부른 쪽에 돌려준다. 연결은 COMMIT 이 끝난 뒤 풀에 돌아가고,
 * 그사이 다른 요청에 빌려 주지 않는다. 작업의 잠금은 COMMIT 이 서버에서 끝날 때 풀리므로 같은 작업의 다음 저장 작업은 그때까지 잠금을
 * 기다린다. COMMIT 이 실패한 연결은 버린다.
 */
function commitLater(client: PoolClient, trips: RoundTrips): void {
  trips.background += 1;
  client.query('COMMIT').then(
    () => client.release(),
    (e: unknown) => client.release(e as Error),
  );
}

/** 잠금의 기다림과 부딪힘은 STORE_BUSY 로, 글 칸의 NUL 문자는 알아볼 수 있는 글로 바꾼다. 나머지는 그대로 둔다. */
function busy(e: unknown): unknown {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === '55P03') {
    return new StoreBusyError('Timed out waiting because a core on another computer or process is using the same work (55P03). Nothing changed and the data is not broken. Try again shortly');
  }
  if (typeof code === 'string' && BUSY_CODES.has(code)) {
    return new StoreBusyError(`Stopped this storage transaction because it clashed with a core on another computer or process using the same data (${code}). Nothing changed and the data is not broken. Try again`);
  }
  // SQLite 는 글 칸에 NUL 문자를 받지만 PostgreSQL 은 받지 않는다. JSON 칸(이스케이프된다)과 blob(바이트)은 된다.
  if (code === '22021' && /0x00/.test(String((e as Error).message))) {
    return Object.assign(new Error('A NUL character (\\u0000) cannot be put in a PostgreSQL text column. This storage transaction was discarded'), { code });
  }
  return e;
}

/** 잠금 번호. schema 를 섞어 같은 DB 의 다른 schema(다른 AIC)와 부딪히지 않게 한다. pg_advisory_xact_lock(bigint) 에 준다. */
function lockKey(schema: string, kind: 'document' | 'global' | 'file', name: string): string {
  return createHash('sha256').update(`${schema}\u0000${kind}\u0000${name}`, 'utf8').digest().readBigInt64BE(0).toString();
}

/** DSN 의 비밀번호를 글에서 지운다. 드라이버의 오류 글에 들어갈 일은 없지만 한 번 더 막는다. */
function hideSecrets(message: string, dsn: string): string {
  const secrets: string[] = [];
  try {
    const u = new URL(dsn);
    if (u.password) secrets.push(u.password, decodeURIComponent(u.password));
    const inQuery = u.searchParams.get('password');
    if (inQuery) secrets.push(inQuery);
  } catch {
    // 읽지 못한 DSN 이면 지울 것도 찾지 못한다. 글은 아래에서 앞부분만 쓴다.
  }
  return secrets.filter((s) => s.length > 0).reduce((m, s) => m.split(s).join('***'), message);
}

// 저장 작업 안의 재호출 막기(Inside)와 작업 id 마다의 차례(KeyedQueue)는 MySQL, SQL Server 저장과 함께 쓴다(server-db.ts).

/**
 * transaction 마다 거는 설정. 연결 풀 서버(PgBouncer 의 transaction 방식, Neon 의 pooled 주소)는 연결을 열 때의 설정(options 의
 * search_path, lock_timeout)을 받지 않거나 다른 클라이언트와 섞으므로, 설정은 모두 transaction 안의 SET LOCAL 로 건다.
 */
interface PgSettings {
  /** DSN 의 schema 칸(AIC 만 읽는다). 주면 모든 문장을 그 schema 에서 한다. 없으면 접속한 사용자의 search_path 를 그대로 쓴다. */
  schema: string | null;
  /** 다른 프로세스가 같은 작업의 잠금을 쥐고 있을 때 기다리는 시간(ms). SQLite 의 busy_timeout 과 같은 자리다. */
  lockTimeoutMs: number;
}

/** DSN 의 schema 칸. 드라이버(pg)는 모르는 칸을 서버에 보내지 않으므로 DSN 은 그대로 넘긴다. */
function schemaOf(dsn: string): string | null {
  let schema: string | null = null;
  try {
    schema = new URL(dsn).searchParams.get('schema');
  } catch {
    // 읽지 못하는 DSN 은 드라이버가 오류로 알린다.
  }
  if (schema !== null && !/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Write the schema of the DSN with lowercase English letters, digits and _');
  return schema;
}

/** 쉬는 연결을 풀에 두는 시간(ms). pg 의 기본값은 10초다. */
export const POOL_IDLE_MS = 5 * 60 * 1000;

export async function openPostgres(dsn: string, options: StorageOptions = {}): Promise<Storage> {
  const pg = await import('pg');
  let pool: Pool | undefined;
  try {
    const settings: PgSettings = { schema: schemaOf(dsn), lockTimeoutMs: Math.max(0, Math.floor(options.busyTimeoutMs ?? LOCK_TIMEOUT_MS)) };
    pool = new pg.Pool({
      connectionString: dsn,
      // DSN 에 application_name 이 있으면 그것이 이긴다.
      application_name: 'aic',
      // 쉬는 연결만 남으면 프로세스가 끝날 수 있다. 코어는 화면 서버가 프로세스를 붙잡는다.
      allowExitOnIdle: true,
      // 쉬는 연결을 오래 둔다(POOL_IDLE_MS). 원격 DB 는 연결 하나를 새로 여는 데 0.35~0.45초가 들어, 기본값 10초면 잠깐 쉰 뒤의 첫 요청마다
      // 그만큼 늦었다(rawdev 2026-11-30 "Yes, lengthen it"). 풀은 많아야 10개를 연다. 그동안 서버나 중간 장비가 끊은 연결은 TCP keepalive 로
      // 일찍 알아 풀이 버린다.
      idleTimeoutMillis: POOL_IDLE_MS,
      keepAlive: true,
      // 차례 번호와 줄 수(int8)를 SQLite 처럼 수로 받는다. 이 풀에만 걸고 드라이버 전체의 설정은 바꾸지 않는다.
      types: {
        getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
          oid === INT8 && format !== 'binary' ? (v: string) => Number(v) : pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser,
      },
    });
    // 연결이 끊기면 풀이나 빌려 간 연결이 error 를 낸다. 받는 곳이 없으면 프로세스가 끝나므로 받아 둔다. 그 연결로 하던 문장은 실패로
    // 돌아오고, 풀은 그 연결을 버리며 다음 요청은 새 연결을 쓴다.
    pool.on('error', () => undefined);
    // 연결마다 query 를 감싸 왕복을 잰다. 풀에서 바로 읽는 query(pool.query)도 빌린 연결의 query 를 부르므로 함께 잰다
    const trips: RoundTrips = { queries: 0, connects: 0, background: 0, trace: null };
    pool.on('connect', (client) => {
      client.on('error', () => undefined);
      trips.connects += 1;
      const query = client.query.bind(client) as (...a: unknown[]) => unknown;
      client.query = ((...a: unknown[]) => {
        trips.queries += 1;
        trips.trace?.(typeof a[0] === 'string' ? a[0] : String((a[0] as { text?: unknown } | null)?.text ?? ''));
        return query(...a);
      }) as typeof client.query;
    });
    const storage = new PgStorage(pool, settings, openCache(options.cache), trips);
    roundTrips.set(storage, trips);
    await storage.open();
    return storage;
  } catch (e) {
    await pool?.end().catch(() => undefined);
    const mapped = busy(e);
    if (mapped instanceof StoreBusyError) throw mapped;
    // 원래 오류를 cause 로 달지 않는다. URL 해석 오류 같은 것은 DSN 전체를 칸에 들고 있기 때문이다.
    const out = new Error(`Could not open PostgreSQL (${describeDsn(dsn)}): ${hideSecrets((e as Error).message ?? String(e), dsn)}`);
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') Object.assign(out, { code });
    throw out;
  }
}

class PgStorage implements Storage {
  private readonly inside = new Inside();
  private readonly queue = new KeyedQueue();
  /** 잠금 번호에 섞는 schema 이름. 열 때 정한다. */
  private lockSchema = '';
  private closed: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly settings: PgSettings,
    /** 코어 캐시(cache.ts). 껐으면 null 이다. */
    private readonly cache: StorageCache | null,
    /** 왕복 수(roundTripsOf). */
    private readonly trips: RoundTrips,
  ) {
    registerCache(this, cache);
  }

  private get globalLock(): string {
    return lockKey(this.lockSchema, 'global', '');
  }

  async open(): Promise<void> {
    const schema = (await this.read((c) => c.get('SELECT current_schema() AS s')))?.s as string | null;
    if (!schema) {
      throw new Error(
        this.settings.schema
          ? `Schema ${this.settings.schema} of the DSN is not in the DB. Create it first with CREATE SCHEMA ${this.settings.schema}`
          : 'No schema in search_path exists, so there is no place to make tables. Give schema=<name> in the DSN or fix the search_path of the DB',
      );
    }
    this.lockSchema = schema;
    await this.migrate();
  }

  /** BEGIN 과 이 transaction 의 설정을 한 번에 보낸다(값 표시가 없는 여러 문장은 한 번의 왕복이다). */
  private begin(isolation: string): string {
    const parts = [`BEGIN${isolation}`, `SET LOCAL lock_timeout = ${this.settings.lockTimeoutMs}`];
    if (this.settings.schema) parts.push(`SET LOCAL search_path TO ${identifier(this.settings.schema)}`);
    return parts.join('; ');
  }

  /**
   * 연결 하나를 빌려 transaction 하나를 한다. lock 이 있으면 BEGIN 뒤 첫 문장으로 그 잠금을 얻는다(transaction 이 끝나면 풀린다).
   * versionOf 에 작업 id 를 주면 잠금 뒤에 그 작업의 버전 표시(마지막 revision)를 읽어 work 에 준다. BEGIN, 설정, 잠금, 버전 읽기는 값 표시 없는
   * 여러 문장 하나로 보내므로 한 번의 왕복이다(draft_core_cache.md 3.3절). 잠금 번호는 코어가 만든 수이고 작업 id 는 드라이버의 escapeLiteral 로
   * 감싸 글로 넣는다. READ COMMITTED 에서는 문장마다 그 문장을 시작할 때의 상태를 보고 버전 읽기는 잠금을 얻은 뒤에 시작하므로, 잠금을 쥐었던
   * 쪽의 commit 을 본다. 반복 읽기(읽기 전용 저장 작업)에서는 버전 읽기가 첫 읽기라 그 저장 작업의 시점을 정한다.
   * work 가 던지면 ROLLBACK 이다. 시작 묶음이 BEGIN 뒤에서 실패해도(잠금을 기다리다 시간을 넘음) ROLLBACK 한다. ROLLBACK 도 실패한 연결은 풀에
   * 돌려주지 않고 버린다.
   * quickCommit 이면(작업의 저장 작업) work 가 쓰기 문장을 하나도 보내지 않았을 때 COMMIT 의 답을 기다리지 않는다(commitLater). 읽기만 한
   * 요청이 왕복 하나를 덜 기다린다. 쓰기를 보냈으면 지금처럼 COMMIT 이 끝난 뒤에 돌려준다.
   */
  private async withTx<T>(
    lock: string | null,
    work: (c: SqlConn, client: PoolClient, mark: VersionMark | null, prefetched: Prefetched | null) => Promise<T>,
    isolation = '',
    versionOf: string | null = null,
    quickCommit = false,
  ): Promise<T> {
    const client = await this.pool.connect();
    const parts = [this.begin(isolation)];
    if (lock !== null) parts.push(`SELECT pg_advisory_xact_lock((${lock})::bigint)`);
    if (versionOf !== null) parts.push(MARK_SQL.replace('?', client.escapeLiteral(versionOf)));
    // 작업의 저장 작업이면 거의 모든 읽기가 묻는 작은 읽기(sql.ts 의 PREFETCH)도 같은 왕복에 보낸다. 잠금과 버전 표시 뒤에 읽는다
    const esc = (s: string) => client.escapeLiteral(s);
    const extra = versionOf !== null ? PREFETCH.map((p) => pgInline(p.sql, p.byDocument ? [versionOf] : [], esc)!) : [];
    parts.push(...extra);
    let mark: VersionMark | null = null;
    let prefetched: Prefetched | null = null;
    try {
      const results = (await client.query(parts.join('; '))) as unknown as QueryResult | QueryResult[];
      const list = Array.isArray(results) ? results : [results];
      const last = list[list.length - 1 - extra.length];
      if (versionOf !== null) mark = markOf(last.rows[0] as Row | undefined);
      if (extra.length > 0) prefetched = prefetchedOf(list.slice(list.length - extra.length).map((r) => r.rows as Row[]));
    } catch (e) {
      await this.abandon(client);
      throw busy(e);
    }
    const sent = { write: false };
    let out: T;
    try {
      out = await work(txConn(client, sent), client, mark, prefetched);
    } catch (e) {
      let broken: Error | undefined;
      try {
        await client.query('ROLLBACK');
      } catch (r) {
        broken = r as Error;
      }
      client.release(broken);
      throw busy(e);
    }
    if (quickCommit && !sent.write) {
      commitLater(client, this.trips);
      return out;
    }
    try {
      await client.query('COMMIT');
    } catch (e) {
      // COMMIT 이 실패한 연결은 transaction 이 어떤 상태인지 모르므로 ROLLBACK 해 보고, 그것도 안 되면 버린다
      let broken: Error | undefined;
      try {
        await client.query('ROLLBACK');
      } catch (r) {
        broken = r as Error;
      }
      client.release(broken);
      throw busy(e);
    }
    client.release();
    return out;
  }

  /** 시작이 실패한 연결. BEGIN 뒤에서 실패했으면 transaction 이 멈춰 있으므로 ROLLBACK 하고 돌려준다. ROLLBACK 도 안 되면 버린다. */
  private async abandon(client: PoolClient): Promise<void> {
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (r) {
      client.release(r as Error);
    }
  }

  /**
   * 작업 밖의 읽기. schema 를 주지 않았으면 문장마다 transaction 없이 풀에서 바로 읽는다. 주었으면 search_path 를 transaction 안에서만
   * 걸 수 있으므로 읽기 transaction 하나로 읽는다(readTx).
   */
  private read<T>(job: (c: SqlConn) => Promise<T>): Promise<T> {
    return this.inside.run(() =>
      this.settings.schema
        ? this.readTx(job)
        : job(pgConn(this.pool)).catch((e) => {
            throw busy(e);
          }),
    );
  }

  /**
   * schema 를 준 저장소의 작업 밖 읽기. 읽기 전용 transaction 하나로 읽되, BEGIN 과 설정을 첫 문장과 함께 값 표시 없는 여러 문장 하나로
   * 보낸다(첫 문장의 값은 pgInline 으로 글로 넣는다. 넣지 못하는 값이면 BEGIN 을 먼저 보낸다). 쓴 것이 없으므로 COMMIT 의 답은 기다리지
   * 않는다(commitLater). 그래서 문장 하나인 읽기는 왕복 하나다. 문장을 보내지 않은 job 은 transaction 을 열지 않는다.
   */
  private async readTx<T>(job: (c: SqlConn) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let begun = false;
    const query = async (sql: string, args: unknown[]): Promise<QueryResult> => {
      if (begun) return client.query(pgSql(sql), args);
      begun = true;
      const head = this.begin(' READ ONLY');
      const inlined = pgInline(sql, args, (s) => client.escapeLiteral(s));
      if (inlined === null) {
        await client.query(head);
        return client.query(pgSql(sql), args);
      }
      const results = (await client.query(`${head}; ${inlined}`)) as unknown as QueryResult[];
      return results[results.length - 1];
    };
    let out: T;
    try {
      out = await job({
        get: async (sql, ...args) => (await query(sql, args)).rows[0] as Row | undefined,
        all: async (sql, ...args) => (await query(sql, args)).rows as Row[],
        run: async (sql, ...args) => (await query(sql, args)).rowCount ?? 0,
      });
    } catch (e) {
      if (begun) await this.abandon(client);
      else client.release();
      throw busy(e);
    }
    if (begun) commitLater(client, this.trips);
    else client.release();
    return out;
  }

  private async appliedVersion(c: SqlConn): Promise<number> {
    if ((await c.get("SELECT to_regclass('schema_migrations') AS t"))?.t == null) return 0;
    return Number((await c.get('SELECT max(version) AS v FROM schema_migrations'))?.v ?? 0);
  }

  /** 열 때 한 번. 이미 맞으면 잠금을 잡지 않는다. 두 프로세스가 함께 열어도 전역 잠금으로 한쪽만 적용한다. 번호는 SQLite 와 같다. */
  private async migrate(): Promise<void> {
    if ((await this.read((c) => this.appliedVersion(c))) >= SCHEMA_VERSION) return;
    await this.withTx(this.globalLock, async (c, client) => {
      await client.query(pgDdl(SCHEMA_MIGRATIONS));
      const from = await this.appliedVersion(c);
      for (const m of MIGRATIONS) {
        if (m.version <= from) continue;
        // 마이그레이션 앞의 DB 는 SQLite 뿐이므로 legacyColumns 는 쓰지 않는다. 새 DB 의 표 정의에 그 칸이 이미 있다.
        if (m.ddl) await client.query(pgDdl(m.ddl));
        // PostgreSQL 만 만드는 표(큰 파일의 원본 보관소 large_files). 표 목록(TABLES)에 들지 않는다. 저장소 옮기기는 원본을 따로 옮긴다(copy.ts)
        if (m.pgDdl) await client.query(pgDdl(m.pgDdl));
        for (const [table, decls] of m.columns ?? []) {
          for (const d of decls) await client.query(`ALTER TABLE ${identifier(table)} ADD COLUMN IF NOT EXISTS ${pgDdl(d)}`);
        }
        if (m.fill) await m.fill(c);
        await c.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', m.version, new Date().toISOString());
      }
    });
  }

  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    const readOnly = options.readOnly === true;
    const run = async (): Promise<T> => {
      let tx: SqlDocTx | null = null;
      const out = await this.withTx(
        readOnly ? null : lockKey(this.lockSchema, 'document', documentId),
        async (c, _client, mark, prefetched) => {
          const t = (tx = new SqlDocTx(c, documentId, readOnly, { mark, cache: this.cache, prefetched }));
          try {
            await t.begin();
            return await work(t);
          } finally {
            t.end();
          }
        },
        readOnly ? ' ISOLATION LEVEL REPEATABLE READ READ ONLY' : '',
        documentId,
        true,
      );
      // 쓰기를 보낸 저장 작업은 withTx 가 COMMIT 까지 마쳤다. COMMIT 이 실패했거나 됐는지 모르면 withTx 가 던지므로 캐시에 넣지 않는다. 쓰기를
      // 보내지 않은 저장 작업은 COMMIT 의 답을 기다리지 않지만, 읽은 것은 버전 표시의 상태 그대로이므로 COMMIT 과 상관없이 맞다. 같은 작업의
      // 잠금 저장 작업은 프로세스 안의 차례(queue) 안에서 넣으므로 캐시에 넣는 차례가 commit 의 차례와 같다
      (tx as SqlDocTx | null)?.committed();
      return out;
    };
    // 읽기 전용은 차례와 잠금을 기다리지 않고 반복 읽기(REPEATABLE READ)의 읽기 전용 transaction 하나로 읽는다. 모든 문장이 첫 문장 때
    // commit 된 상태를 보고, 쓰기는 작업의 잠금 안에서 하나씩 통째로 commit 되므로 어느 쓰기의 앞이나 뒤 한 시점의 상태다(032 2.2절).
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

  /**
   * 화면 API 가 요청마다 참여자의 종류를 본다. 참여자의 줄은 넣은 뒤 바뀌지 않으므로(cache.ts 의 StorageCache.participants) 한 번 찾은
   * 참여자는 캐시에서 답한다. 없는 참여자는 기억하지 않는다(다른 프로세스가 넣을 수 있다). 캐시 확인을 켜면 DB 에서도 읽어 견준다.
   */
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

  /**
   * 요청마다 부르는 접속 키 확인. 기억하지 않고 매번 DB 에서 읽는다. 키를 거두면 바로 막혀야 하기 때문이다(999 3.3절). schema 를 주었으면
   * BEGIN, 설정, 읽기, COMMIT 을 값 표시 없는 여러 문장 하나로 보내 한 번의 왕복으로 한다. 해시는 드라이버의 escapeLiteral 로 감싸 글로 넣는다.
   */
  findKey(hash: string): Promise<{ participant: string; revokedAt: string | null } | null> {
    if (!this.settings.schema) return this.read((c) => findKey(c, hash));
    return this.inside.run(async () => {
      const client = await this.pool.connect();
      let results: QueryResult[];
      try {
        const sql = [this.begin(' READ ONLY'), FIND_KEY_SQL.replace('?', client.escapeLiteral(hash)), 'COMMIT'].join('; ');
        results = (await client.query(sql)) as unknown as QueryResult[];
      } catch (e) {
        await this.abandon(client);
        throw busy(e);
      }
      client.release();
      return keyOf(results.find((r) => r.command === 'SELECT')?.rows[0] as Row | undefined);
    });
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

  // 큰 파일의 원본(large_files 표, 마이그레이션 9). 원본 하나를 LARGE_CHUNK 씩 나눈 줄(seq 0 부터)로 둔다. 넣을 때는 파일을 그 크기씩 흘려
  // 읽어 한 transaction 안에서 줄마다 넣고, 끝에 sha256 이 이름과 다르면 모두 버린다. 그래서 반쯤 넣은 원본은 남지 않는다. 같은 digest 를
  // 두 곳에서 함께 넣지 않게 그 digest 의 잠금을 쥔다. 읽을 때도 줄 하나씩 읽어 흘려 준다. 메모리에는 한 줄(몇 MB)만 든다
  putLargeFile(_work: string, digest: string, _mediaType: string, file: string): Promise<void> {
    return this.inside.run(() =>
      this.withTx(lockKey(this.lockSchema, 'file', digest), async (c) => {
        if ((await c.get('SELECT 1 AS x FROM large_files WHERE digest = ? AND seq = 0', digest)) !== undefined) return;
        const hash = createHash('sha256');
        let seq = 0;
        for await (const part of fs.createReadStream(file, { highWaterMark: LARGE_CHUNK })) {
          const chunk = part as Buffer;
          hash.update(chunk);
          await c.run('INSERT INTO large_files (digest, seq, content) VALUES (?, ?, ?)', digest, seq, chunk);
          seq += 1;
        }
        // 빈 파일도 줄 하나로 둔다. 줄이 없으면 원본이 없는 것이다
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
      this.withTx(lockKey(this.lockSchema, 'file', digest), async (c) => {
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

  /** 반복 읽기(REPEATABLE READ)의 읽기 전용 transaction 하나로 읽으므로 모든 표가 한 시점의 상태다. */
  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    return this.inside.run(() => this.withTx(null, (c, client) => this.exportRows(c, client, each), ' ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 넣는다. 넣은 차례로 읽는 표는 받은 차례대로 넣으므로 차례 칸이 그 차례를 따른다. */
  importTables(fill: (target: TableSet) => Promise<void>): Promise<void> {
    return this.inside.run(() =>
      this.withTx(this.globalLock, async (c, client) => {
        const tables = await this.tableList(c);
        const filled: string[] = [];
        for (const t of tables) {
          const n = Number((await c.get(`SELECT count(*) AS n FROM ${t.name}`))!.n);
          if (n > 0) filled.push(`${t.name} ${counted(n, 'row')}`);
        }
        if (filled.length > 0) throw new Error(`The destination is not empty (${filled.join(', ')}). Copying is only into an empty DB`);
        const columns = new Map(tables.map((t) => [t.name, t.columns]));
        await fill({
          put: (batch) => this.putRows(client, columns, batch),
          read: (each) => this.exportRows(c, client, each),
        });
      }).then(() => this.cache?.clear()),
    );
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 더한다. 표에 줄이 있어도 된다. 다른 작업의 저장 작업은 그대로 돈다. */
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T> {
    return this.inside.run(async () => {
      const out = await this.withTx(this.globalLock, async (c, client) => {
        const columns = new Map((await this.tableList(c)).map((t) => [t.name, t.columns]));
        return work({
          select: (table, cols, where) => selectRows(c, table, cols, where),
          put: (batch) => this.putRows(client, columns, batch),
          notePlugin: (plugin, version, place) => notePlugin(c, plugin, version, new Date().toISOString(), place ?? null),
        });
      });
      // 더한 작업은 새 id 라 캐시와 겹치지 않지만, 저장소를 통째로 바꾸는 일이므로 캐시를 비운다. 다음 저장 작업이 새로 읽는다
      this.cache?.clear();
      return out;
    });
  }

  /** 여러 줄을 한 INSERT 로 넣는다. 값 표시가 한도를 넘지 않게 나눈다. 칸은 그 표의 모든 칸이어야 한다. */
  private async putRows(client: PoolClient, columns: Map<string, string[]>, batch: TableBatch): Promise<void> {
    if (columns.get(batch.table)?.join() !== batch.columns.join()) throw new Error(`The columns of table ${batch.table} differ from the destination`);
    const width = batch.columns.length;
    const step = Math.max(1, Math.floor(MAX_PARAMS / width));
    for (let i = 0; i < batch.rows.length; i += step) {
      const rows = batch.rows.slice(i, i + step);
      const values = rows.map((_, r) => `(${batch.columns.map((_, k) => `$${r * width + k + 1}`).join(', ')})`).join(', ');
      await client.query(`INSERT INTO ${batch.table} (${batch.columns.join(', ')}) VALUES ${values}`, rows.flat());
    }
  }

  /** 알려진 표와 그 칸(이름 차례). 차례 칸은 SQLite 에 없으므로 뺀다. 같은 schema 에 다른 프로그램의 표가 있어도 건드리지 않는다. */
  private async tableList(c: SqlConn): Promise<Array<{ name: string; columns: string[] }>> {
    const rows = await c.all('SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()');
    const byTable = new Map<string, string[]>();
    for (const r of rows) {
      const table = r.table_name as string;
      if (r.column_name === ROW_ORDER) continue;
      byTable.set(table, [...(byTable.get(table) ?? []), r.column_name as string]);
    }
    return TABLES.map((name) => {
      const columns = byTable.get(name);
      if (!columns) throw new Error(`Table ${name} does not exist`);
      return { name, columns: columns.map(identifier).sort() };
    });
  }

  /** 모든 표를 묶음마다 내준다. 넣은 차례로 읽는 표는 차례 칸 차례로 준다. 열린 transaction 안에서 부른다. */
  private async exportRows(c: SqlConn, client: PoolClient, each: (batch: TableBatch) => Promise<void>): Promise<void> {
    for (const t of await this.tableList(c)) {
      const order = (ROW_ORDER_TABLES as readonly string[]).includes(t.name) ? ` ORDER BY ${ROW_ORDER}` : '';
      await client.query(`DECLARE aic_export NO SCROLL CURSOR FOR SELECT ${t.columns.join(', ')} FROM ${t.name}${order}`);
      try {
        for (;;) {
          const r = await client.query<unknown[]>({ text: `FETCH ${BATCH} FROM aic_export`, rowMode: 'array' });
          if (r.rows.length > 0) await each({ table: t.name, columns: t.columns, rows: r.rows });
          if (r.rows.length < BATCH) break;
        }
      } finally {
        // 앞의 문장이 실패해 transaction 이 멈췄으면 CLOSE 도 실패한다. 그때는 원래 오류를 낸다.
        await client.query('CLOSE aic_export').catch(() => undefined);
      }
    }
  }
}
