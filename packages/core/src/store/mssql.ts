// SQL Server 저장(032 45절). 모양은 PostgreSQL 저장(postgres.ts)과 같다: 연결 풀을 쓰고, 작업의 저장 작업은 연결 하나를 그 동안 빌려 첫 문장으로
// 작업 id 의 잠금을 얻는다. 잠금은 transaction 이 가진 applock(sp_getapplock)이라 transaction 이 끝나면 풀린다(032 45.3절 5번). 스냅숏 격리는
// 데이터베이스 설정 권한이 있어야 켜므로 쓰지 않고, 읽기 전용 저장 작업은 그 작업의 applock 을 Shared 로 잡는다. 쓰는 쪽과만 서로 기다리고
// 읽는 쪽끼리는 기다리지 않는다. SQL 과 저장 작업(DocTx)은 sql.ts 의 한 벌이고 이 파일의 작은 방언 층(mssqlSql, mssqlDdl)이 SQL Server 문법으로
// 옮긴다. 첫 구현은 왕복을 묶지 않고 문장을 하나씩 보낸다(032 45.3절). 드라이버(mssql 과 그 안의 tedious)는 이 DSN 을 쓸 때만 불러온다.
// 값 표시가 있는 문장은 드라이버가 sp_executesql 로 보내므로 그 안의 SET 은 그 문장에서만 산다. 그래서 잠금 기다림(SET LOCK_TIMEOUT)은 문장마다
// 앞에 붙인다.
// 데이터베이스 하나를 여러 사람이 나눠 쓸 때는 사람마다 로그인을 따로 두고 그 로그인의 기본 schema(DEFAULT_SCHEMA)를 그 사람의 schema 로 한다
// (design/storage.md 10절 6번). DSN 에는 schema 칸이 없다. 문장의 표 이름에는 schema 를 붙이지 않으므로 기본 schema 의 표를 쓰고, 표와 칸이
// 있는지 볼 때(한 부분 이름은 기본 schema 에 없으면 dbo 의 것을 찾는다)와 applock 의 이름(데이터베이스 하나에 하나다)에는 기본 schema 를 넣는다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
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
  hasOutside,
  hideDsnSecrets,
  isUpsert,
  loadDriver,
  lockName,
  normalizeSql,
  outsideQuotes,
  parseInsert,
  quoteReserved,
  tableShape,
  targetOfDsn,
  upsertOf,
  type ColumnShape,
  type DatabaseList,
  type DdlStep,
  type ServerLogin,
  type Upsert,
} from './server-db.ts';
import { counted } from '../plural.ts';

// mssql 은 형식 파일이 없으므로 이 파일이 쓰는 것만 적는다.
interface MsRecordset extends Array<Record<string, unknown>> {
  columns?: Record<string, { type?: unknown }>;
}
interface MsResult {
  recordsets: MsRecordset[];
  rowsAffected: number[];
}
interface MsRequest {
  input(name: string, value: unknown): MsRequest;
  input(name: string, type: unknown, value: unknown): MsRequest;
  query(sql: string): Promise<MsResult>;
  batch(sql: string): Promise<MsResult>;
}
interface MsPool {
  connect(): Promise<MsPool>;
  close(): Promise<void>;
  on(event: 'error', listener: (e: unknown) => void): void;
}
interface MsTransaction {
  begin(isolationLevel?: number): Promise<MsTransaction>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}
interface MsDriver {
  ConnectionPool: new (config: object) => MsPool;
  Transaction: new (pool: MsPool) => MsTransaction;
  Request: new (parent: MsPool | MsTransaction) => MsRequest;
  ISOLATION_LEVEL: { READ_COMMITTED: number; SERIALIZABLE: number };
  BigInt: unknown;
  NVarChar: (length?: number) => unknown;
  VarBinary: (length?: number) => unknown;
  MAX: number;
}

/** 글 칸의 정렬(032 45.3절 1번). UTF-8 바이트 차례로 견준다. 데이터베이스의 기본 정렬과 상관없이 칸마다 단다. */
export const MSSQL_COLLATION = 'Latin1_General_100_BIN2_UTF8';
/** 키 칸의 형식. 색인의 실제 키가 900바이트를 넘는 줄은 서버가 거절한다. */
const KEY_TYPE = `VARCHAR(450) COLLATE ${MSSQL_COLLATION}`;
const TEXT_TYPE = `VARCHAR(MAX) COLLATE ${MSSQL_COLLATION}`;
/** 한 문장의 값 표시는 2100 개까지다. 여러 줄을 한 INSERT 로 넣을 때 이만큼 아래로 나눈다. */
const MAX_PARAMS = 2000;
/** 한 문장에 싣는 줄의 대략의 바이트(표 옮기기). */
const PUT_BYTES = 16 * 1024 * 1024;

const plans = new Map<string, string>();

/**
 * 방언 층. 한 벌의 SQL(SQLite 문법)을 SQL Server 문법으로 옮긴다. 값 표시 ? 는 글의 차례대로 @p1, @p2 로, 넣으며 고치기는 문장 표(server-db.ts 의
 * UPSERTS)로, rowid 는 넣은 차례 칸(ROW_ORDER)으로, LIMIT 은 SELECT TOP 으로, length 는 DATALENGTH 로, 예약어인 칸 이름은 따옴표로 바꾼다.
 * 넣은 차례로 읽는 표에 여러 줄을 한 문장으로 넣으면 IDENTITY 가 줄의 차례를 따르도록 ORDER BY 가 있는 SELECT 로 넣는다.
 */
export function mssqlSql(sql: string): string {
  let out = plans.get(sql);
  if (out !== undefined) return out;
  const s = normalizeSql(sql);
  out = isUpsert(s) ? upsertSql(upsertOf(s, 'SQL Server')) : plainSql(s);
  plans.set(sql, out);
  return out;
}

/** 따옴표 밖의 ? 를 글의 차례대로 @p1, @p2 로. */
function numbered(s: string): string {
  let n = 0;
  return outsideQuotes(s, (t) => t.replace(/\?/g, () => `@p${(n += 1)}`));
}

function plainSql(s: string): string {
  let out = outsideQuotes(numbered(s), (t) => t.replace(/\browid\b/g, ROW_ORDER).replace(/\blength\(/gi, 'DATALENGTH('));
  const limit = /^SELECT (DISTINCT )?(.*) LIMIT (\d+|@p\d+)$/s.exec(out);
  if (limit) out = `SELECT ${limit[1] ?? ''}TOP (${limit[3]}) ${limit[2]}`;
  if (hasOutside(out, /\bLIMIT\b/)) throw new Error(`The SQL Server dialect has no form for this LIMIT: ${s}`);
  const insert = parseInsert(out);
  if (insert && insert.rows.length > 1 && !insert.tail && (ROW_ORDER_TABLES as readonly string[]).includes(insert.table)) {
    const cols = insert.columns.join(', ');
    const values = insert.rows.map((r, i) => `(${r.join(', ')}, ${i + 1})`).join(', ');
    out = `INSERT INTO ${insert.table} (${cols}) SELECT ${insert.columns.map((c) => `v.${c}`).join(', ')} FROM (VALUES ${values}) AS v (${cols}, aic_n) ORDER BY v.aic_n`;
  }
  return quoteReserved(out);
}

/**
 * 넣으며 고치기(032 45.3절 3번). INSERT OR IGNORE 는 열쇠가 없을 때만 넣는 INSERT ... SELECT ... WHERE NOT EXISTS 이고 열쇠를 UPDLOCK, HOLDLOCK
 * 으로 잡는다. 한 문장에 여러 줄이면 열쇠가 겹치는 줄은 앞의 것만 넣고(SQLite 와 같다) 넣은 차례 칸이 줄의 차례를 따르게 한다. ON CONFLICT DO
 * UPDATE 는 같은 묶음 안의 UPDATE 와 없는 줄만의 INSERT 이고, 차례 번호(RETURNING)는 UPDATE ... OUTPUT 과 없을 때의 INSERT ... OUTPUT 이다. 모두
 * 작업의 잠금 안이다.
 */
function upsertSql(u: Upsert): string {
  // 넣기의 값 표시는 모두 VALUES 에 있으므로 줄의 차례대로 @p1, @p2 로 바꾼다
  let n = 0;
  const rows = u.rows.map((r) => r.map((v) => (v === '?' ? `@p${(n += 1)}` : v)));
  const cols = u.columns.join(', ');
  const shape = tableShape(u.table);
  const on = (a: string, b: string, keys: string[]) => keys.map((c) => `${a}.${c} = ${b}.${c}`).join(' AND ');
  if (u.kind === 'ignore') {
    if (shape.uniques.length !== 1) throw new Error(`INSERT OR IGNORE into ${u.table} with more than one unique key has no SQL Server form`);
    const key = shape.uniques[0];
    const values = rows.map((r, i) => `(${r.join(', ')}, ${i + 1})`).join(', ');
    let source = `(VALUES ${values}) AS v (${cols}, aic_n)`;
    const where = [`NOT EXISTS (SELECT 1 FROM ${u.table} AS aic_t WITH (UPDLOCK, HOLDLOCK) WHERE ${on('aic_t', 'v', key)})`];
    if (rows.length > 1) {
      // 열쇠의 같음은 칸의 정렬로 본다(값 표시는 데이터베이스의 기본 정렬이다)
      const part = key.map((c) => (shape.columns.find((x) => x.name === c)?.type === 'TEXT' ? `v.${c} COLLATE ${MSSQL_COLLATION}` : `v.${c}`)).join(', ');
      source = `(SELECT v.*, ROW_NUMBER() OVER (PARTITION BY ${part} ORDER BY v.aic_n) AS aic_k FROM ${source}) AS v`;
      where.unshift('v.aic_k = 1');
    }
    return quoteReserved(`INSERT INTO ${u.table} (${cols}) SELECT ${u.columns.map((c) => `v.${c}`).join(', ')} FROM ${source} WHERE ${where.join(' AND ')} ORDER BY v.aic_n`);
  }
  if (u.kind === 'update') {
    const values = `(VALUES ${rows.map((r) => `(${r.join(', ')})`).join(', ')}) AS excluded (${cols})`;
    return quoteReserved(
      `UPDATE aic_t SET ${u.set} FROM ${u.table} AS aic_t JOIN ${values} ON ${on('aic_t', 'excluded', u.conflict)}; ` +
        `INSERT INTO ${u.table} (${cols}) SELECT ${u.columns.map((c) => `excluded.${c}`).join(', ')} FROM ${values} WHERE NOT EXISTS (SELECT 1 FROM ${u.table} AS aic_t WHERE ${on('aic_t', 'excluded', u.conflict)})`,
    );
  }
  const row = rows[0];
  const where = u.conflict.map((c) => `${c} = ${row[u.columns.indexOf(c)]}`).join(' AND ');
  return quoteReserved(
    `UPDATE ${u.table} SET ${u.set} OUTPUT inserted.${u.returning} WHERE ${where}; ` + `IF @@ROWCOUNT = 0 INSERT INTO ${u.table} (${cols}) OUTPUT inserted.${u.returning} VALUES (${row.join(', ')})`,
  );
}

/** 칸 하나의 SQL Server 정의. 키 칸의 글은 VARCHAR(450), 나머지 글은 VARCHAR(MAX)(둘 다 UTF-8 정렬), BLOB 은 VARBINARY(MAX), INTEGER 는 BIGINT 다. */
export function mssqlColumn(table: string, c: ColumnShape): string {
  const type = c.type === 'INTEGER' ? 'BIGINT' : c.type === 'BLOB' ? 'VARBINARY(MAX)' : tableShape(table).keyColumns.has(c.name) ? KEY_TYPE : TEXT_TYPE;
  return quoteReserved(`${c.name} ${type}${c.rest ? ` ${c.rest}` : ''}`);
}

/**
 * 로그인의 기본 schema 안의 표 이름을 만드는 SQL 식(OBJECT_ID, COL_LENGTH 에 준다). 한 부분 이름은 기본 schema 에 없으면 dbo 의 것을 찾으므로,
 * 다른 사람이 dbo 에 만든 표를 내 것으로 여겨 내 schema 에 표를 만들지 않는 일이 없게 schema 를 붙여 본다. 기본 schema 가 dbo 이면 전과 같다.
 */
function ownTable(table: string): string {
  return `QUOTENAME(SCHEMA_NAME()) + N'.${table}'`;
}

/** 표 정의의 단계 하나를 SQL Server 문장으로. IF NOT EXISTS 가 없으므로 표와 색인이 로그인의 기본 schema 에 있는지 먼저 본다. */
export function mssqlDdl(step: DdlStep): string {
  if (step.kind === 'index') {
    return quoteReserved(
      `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${step.name}' AND object_id = OBJECT_ID(${ownTable(step.table)})) CREATE ${step.unique ? 'UNIQUE ' : ''}INDEX ${step.name} ON ${step.table} (${step.columns.join(', ')})`,
    );
  }
  const parts = step.columns.map((c) => mssqlColumn(step.table, c));
  if ((ROW_ORDER_TABLES as readonly string[]).includes(step.table)) parts.unshift(`${ROW_ORDER} BIGINT IDENTITY(1,1) NOT NULL`);
  if (!step.columns.some((c) => /\bPRIMARY KEY\b/.test(c.rest))) parts.push(quoteReserved(`PRIMARY KEY (${step.primaryKey.join(', ')})`));
  return `IF OBJECT_ID(${ownTable(step.table)}, N'U') IS NULL CREATE TABLE ${step.table} (${parts.join(', ')})`;
}

/** 마이그레이션이 옛 표에 더하는 칸 하나. 칸이 로그인의 기본 schema 의 그 표에 없을 때만 더한다. */
export function mssqlAddColumn(table: string, c: ColumnShape): string {
  return `IF COL_LENGTH(${ownTable(identifier(table))}, N'${identifier(c.name)}') IS NULL ALTER TABLE ${identifier(table)} ADD ${mssqlColumn(table, c)}`;
}

/**
 * applock 의 이름(032 45.3절 5번). applock 은 데이터베이스 하나에 하나이므로, 데이터베이스 하나를 사람마다 schema 로 나눠 쓸 때 다른 사람의 같은
 * 작업 id 와 서로 기다리지 않게 로그인의 기본 schema 를 섞는다(postgres.ts 의 lockKey 와 같다). 같은 schema 의 코어끼리는 지금처럼 같은 이름이다.
 * dbo 는 섞지 않아 schema 를 섞기 전의 코어(0.3.18 까지)와 이름이 같다. 한 사람이 dbo 에서 두 버전의 코어를 함께 켜도 서로 기다린다. schema
 * 이름은 소문자로 바꿔 섞는다. 대소문자를 가리지 않는 데이터베이스에서 같은 schema 가 다르게 적혀 와도 같은 잠금이고, 가리는 데이터베이스에서
 * 대소문자만 다른 두 schema 는 서로 기다릴 뿐이다.
 */
export function applockName(schema: string, kind: 'document' | 'global' | 'file', name: string): string {
  const s = schema.toLowerCase();
  if (s === 'dbo') return lockName(kind, name);
  return createHash('sha256').update(`${s}\u0000${kind}\u0000${name}`, 'utf8').digest('hex');
}

/**
 * 열 때 읽은 로그인의 기본 schema(SCHEMA_NAME())를 확인한다. effective 는 서버가 쓰는 기본 schema, declared 는 데이터베이스 사용자에 적힌
 * DEFAULT_SCHEMA 다. 서버는 적힌 schema 를 정하지 못하면 dbo 를 쓴다. 적힌 schema 가 dbo 가 아닌데 dbo 를 쓰게 되면(schema 를 아직 만들지 않음)
 * 다른 사람의 dbo 표와 섞이지 않도록 열지 않는다.
 */
export function mssqlDefaultSchema(effective: unknown, declared: unknown): string {
  // 적힌 기본 schema 를 아직 만들지 않으면 SQL Server 는 SCHEMA_NAME() 으로 NULL 을 준다(SQL Server 2022 에서 확인). 그때도 무엇을 만들지 알린다
  const declaredOther = typeof declared === 'string' && declared !== '' && declared.toLowerCase() !== 'dbo';
  if ((typeof effective !== 'string' || effective === '') && declaredOther) {
    throw new Error(`Schema ${declared}, the default schema of this login, is not in the database, so there is no place to make tables. Create it first with CREATE SCHEMA ${declared} AUTHORIZATION <user>`);
  }
  if (typeof effective !== 'string' || effective === '') {
    throw new Error('The login has no default schema in this database, so there is no place to make tables. Give the database user one with ALTER USER <user> WITH DEFAULT_SCHEMA = <schema>');
  }
  if (typeof declared === 'string' && declared !== '' && declared.toLowerCase() !== 'dbo' && effective.toLowerCase() === 'dbo') {
    throw new Error(`Schema ${declared}, the default schema of this login, is not in the database, so SQL Server would use dbo instead. Create it first with CREATE SCHEMA ${declared} AUTHORIZATION <user>`);
  }
  return effective;
}

/** 드라이버에 넘기는 값. 바이트는 Buffer 로, undefined 는 null 로 바꾼다. */
function msValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

/** 드라이버의 줄. BIGINT 칸은 드라이버가 글로 주므로 SQLite 처럼 수로 바꾼다(032 45.3절 4번). */
function rowsOf(sql: MsDriver, set: MsRecordset | undefined): Row[] {
  if (!set) return [];
  const big = Object.entries(set.columns ?? {})
    .filter(([, c]) => c.type === sql.BigInt)
    .map(([name]) => name);
  if (big.length === 0) return set as Row[];
  return set.map((r) => {
    const out: Row = { ...r };
    for (const k of big) if (out[k] !== null && out[k] !== undefined) out[k] = Number(out[k]);
    return out;
  });
}

/**
 * 값 표시 하나를 넣는다. 바이트는 길이와 상관없이 VARBINARY(MAX) 로 보낸다(드라이버가 길이로 형식을 정하면 빈 바이트가 VARBINARY(0) 이 되어
 * 서버가 거절한다). 나머지는 드라이버가 값으로 형식을 정한다(글은 NVARCHAR, 수는 INT 나 BIGINT).
 */
function msInput(sql: MsDriver, req: MsRequest, name: string, v: unknown): void {
  const value = msValue(v);
  if (Buffer.isBuffer(value)) req.input(name, sql.VarBinary(sql.MAX), value);
  else req.input(name, value);
}

/** 연결(transaction 이나 풀) 하나를 한 벌의 SQL 이 쓰는 모양으로. 줄은 처음 줄이 있는 결과의 것이다(차례 번호는 둘째 결과일 수 있다). */
function msConn(sql: MsDriver, parent: MsPool | MsTransaction, lockTimeoutMs: number): SqlConn {
  const exec = async (text: string, args: unknown[]): Promise<MsResult> => {
    const req = new sql.Request(parent);
    args.forEach((v, i) => msInput(sql, req, `p${i + 1}`, v));
    return req.query(`SET LOCK_TIMEOUT ${lockTimeoutMs}; ${mssqlSql(text)}`);
  };
  const rows = (r: MsResult) => rowsOf(sql, r.recordsets.find((s) => s.length > 0) ?? r.recordsets[0]);
  return {
    get: async (text, ...args) => rows(await exec(text, args))[0],
    all: async (text, ...args) => rows(await exec(text, args)),
    run: async (text, ...args) => (await exec(text, args)).rowsAffected.reduce((a, b) => a + b, 0),
  };
}

const errorNumber = (e: unknown): unknown => (e as { number?: unknown } | null)?.number ?? (e as { originalError?: { number?: unknown; info?: { number?: unknown } } } | null)?.originalError?.info?.number;

/** 잠금의 기다림과 부딪힘은 STORE_BUSY 로, 키 칸보다 긴 값은 알아볼 수 있는 글로 바꾼다. 나머지는 그대로 둔다. */
function busy(e: unknown): unknown {
  if (e instanceof StoreBusyError) return e;
  const n = errorNumber(e);
  if (n === 1222) {
    return new StoreBusyError('Timed out waiting because a core on another computer or process is using the same work (SQL Server 1222). Nothing changed and the data is not broken. Try again shortly');
  }
  if (n === 1205) {
    return new StoreBusyError('Stopped this storage transaction because it clashed with a core on another computer or process using the same data (SQL Server 1205). Nothing changed and the data is not broken. Try again');
  }
  if (n === 2628 || n === 8152 || n === 1946) {
    return Object.assign(new Error('A value is too long for a key column in SQL Server (a key holds up to 450 bytes and an index up to 900 bytes). This storage transaction was discarded'), { code: 'DATA_TOO_LONG' });
  }
  return e;
}

/** applock 의 결과가 0 보다 작으면(얻지 못함) 그 까닭. -1 은 시간을 넘음, -3 은 서로 기다림이다. */
function lockFailure(code: number): Error {
  if (code === -1) return new StoreBusyError('Timed out waiting because a core on another computer or process is using the same work (SQL Server applock -1). Nothing changed and the data is not broken. Try again shortly');
  if (code === -3) return new StoreBusyError('Stopped this storage transaction because it clashed with a core on another computer or process using the same data (SQL Server applock -3). Nothing changed and the data is not broken. Try again');
  return new Error(`Could not take the lock of the work (SQL Server applock ${code})`);
}

/**
 * 서버의 버전(SERVERPROPERTY 의 ProductMajorVersion 과 EngineEdition)이 받을 수 있는가. 아니면 그 까닭이다. UTF-8 정렬이 있는 SQL Server
 * 2019(15) 이상과 Azure SQL Database(5), Azure SQL Managed Instance(8)를 받는다(032 45.1절 4번).
 */
export function mssqlVersionProblem(major: number, edition: number): string | null {
  if (edition === 5 || edition === 8) return null;
  if (major >= 15) return null;
  return `The server is SQL Server major version ${major}. AIC needs SQL Server 2019 or later, or Azure SQL Database`;
}

function poolConfig(login: ServerLogin, database: string | undefined): object {
  return {
    server: login.host,
    port: login.port,
    user: login.user,
    password: login.password,
    ...(database ? { database } : {}),
    options: { encrypt: login.encrypt, trustServerCertificate: login.trustCertificate, appName: 'aic' },
    pool: { max: 10, min: 0, idleTimeoutMillis: SERVER_POOL_IDLE_MS },
    connectionTimeout: 15_000,
    // 잠금을 기다리는 동안(작업의 잠금은 30초)과 큰 저장 작업이 끊기지 않게 문장의 시간 한도를 두지 않는다(PostgreSQL 과 같다)
    requestTimeout: 0,
  };
}

async function driver(): Promise<MsDriver> {
  return (await loadDriver('mssql')) as MsDriver;
}

/** 열지 못한 까닭. 로그인이 거절되면 login_failed, 버전이 낮으면 server_too_old, 나머지는 connect_failed 다. 글에 비밀번호를 넣지 않는다. */
function openFailure(dsn: string, e: unknown): ServerOpenError {
  const code = (e as { code?: unknown } | null)?.code;
  const reason = e instanceof ServerOpenError ? e.reason : code === 'ELOGIN' ? 'login_failed' : 'connect_failed';
  const out = new ServerOpenError(`Could not open SQL Server (${describeDsn(dsn)}): ${hideDsnSecrets((e as Error)?.message ?? String(e), dsn)}`, reason);
  if (typeof code === 'string') Object.assign(out, { code });
  return out;
}

export async function openMssql(dsn: string, options: StorageOptions = {}): Promise<Storage> {
  let pool: MsPool | undefined;
  try {
    const target = targetOfDsn(dsn);
    if (!target.database) throw new Error('The connection address has no database name');
    const sql = await driver();
    pool = new sql.ConnectionPool(poolConfig(target, target.database));
    // 연결이 끊기면 풀이 error 를 낸다. 받는 곳이 없으면 프로세스가 끝나므로 받아 둔다. 그 연결로 하던 문장은 실패로 돌아온다
    pool.on('error', () => undefined);
    await pool.connect();
    const storage = new MssqlStorage(sql, pool, Math.max(0, Math.floor(options.busyTimeoutMs ?? LOCK_TIMEOUT_MS)), openCache(options.cache));
    await storage.open();
    return storage;
  } catch (e) {
    await pool?.close().catch(() => undefined);
    const mapped = busy(e);
    if (mapped instanceof StoreBusyError) throw mapped;
    throw openFailure(dsn, e);
  }
}

/**
 * 로그인이 볼 수 있는 데이터베이스 목록(032 45.2절 2번, 3번). 데이터베이스를 정하지 않고 접속해 sys.databases 를 읽고 바로 닫는다. 시스템
 * 데이터베이스(database_id 1~4)와 들어갈 수 없는 것은 뺀다. 데이터베이스를 정하지 않은 로그인이 거절되면 비밀번호가 틀렸는지 데이터베이스에만 있는
 * 사용자(Azure SQL 의 포함된 사용자)인지 서버가 가리지 않으므로, 던지지 않고 listed 가 false(login_rejected)다. 사람이 적은 이름으로 더하기에서
 * 접속하고, 그때 거절되면 login_failed 다.
 */
export async function listMssqlDatabases(login: ServerLogin): Promise<DatabaseList> {
  const sql = await driver();
  const pool = new sql.ConnectionPool(poolConfig(login, undefined));
  pool.on('error', () => undefined);
  try {
    try {
      await pool.connect();
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === 'ELOGIN') return { databases: [], listed: false, reason: 'login_rejected' };
      throw new ServerOpenError((e as Error)?.message ?? String(e), 'connect_failed');
    }
    try {
      const r = await new sql.Request(pool).query('SELECT name FROM sys.databases WHERE database_id > 4 AND HAS_DBACCESS(name) = 1');
      const names = (r.recordsets[0] ?? []).map((x) => String(x.name));
      return names.length > 0 ? { databases: names.sort(byteOrder), listed: true } : { databases: [], listed: false, reason: 'empty' };
    } catch {
      return { databases: [], listed: false, reason: 'not_permitted' };
    }
  } finally {
    await pool.close().catch(() => undefined);
  }
}

type Lock = { name: string; mode: 'Exclusive' | 'Shared' } | null;

class MssqlStorage implements Storage {
  private readonly inside = new Inside();
  private readonly queue = new KeyedQueue();
  /** applock 의 이름에 섞는 로그인의 기본 schema. 열 때 한 번 읽는다. */
  private lockSchema = '';
  private closed: Promise<void> | null = null;

  constructor(
    private readonly sql: MsDriver,
    private readonly pool: MsPool,
    /** 다른 프로세스가 같은 작업의 잠금을 쥐고 있을 때 기다리는 시간(ms). applock 과 줄 잠금(SET LOCK_TIMEOUT)에 같게 쓴다. */
    private readonly lockTimeoutMs: number,
    /** 코어 캐시(cache.ts). 껐으면 null 이다. */
    private readonly cache: StorageCache | null,
  ) {
    registerCache(this, cache);
  }

  private get globalLock(): Lock {
    return { name: applockName(this.lockSchema, 'global', ''), mode: 'Exclusive' };
  }

  /** 서버의 버전과 로그인의 기본 schema 를 한 번에 읽는다. 기본 schema 는 마이그레이션의 잠금 앞에 정한다. */
  async open(): Promise<void> {
    const v = await this.read((c) =>
      c.get(
        "SELECT CAST(SERVERPROPERTY('ProductMajorVersion') AS INT) AS v, CAST(SERVERPROPERTY('EngineEdition') AS INT) AS e, SCHEMA_NAME() AS s, " +
          '(SELECT default_schema_name FROM sys.database_principals WHERE principal_id = DATABASE_PRINCIPAL_ID()) AS d',
      ),
    );
    const problem = mssqlVersionProblem(Number(v?.v ?? 0), Number(v?.e ?? 0));
    if (problem) throw new ServerOpenError(problem, 'server_too_old');
    this.lockSchema = mssqlDefaultSchema(v?.s, v?.d);
    await this.migrate();
  }

  /**
   * transaction 하나를 한다. 드라이버의 transaction 이 풀에서 연결 하나를 빌려 끝날 때 돌려준다. lock 이 있으면 첫 문장으로 그 applock 을 잡는다
   * (transaction 이 가진 잠금이라 끝나면 풀린다). versionOf 에 작업 id 를 주면 같은 문장에서 잠금 뒤에 그 작업의 버전 표시(마지막 revision)를
   * 읽는다. READ COMMITTED 에서는 문장마다 그때 commit 된 상태를 보므로 잠금을 쥐었던 쪽의 commit 을 본다. work 가 던지면 ROLLBACK 이다.
   */
  private async withTx<T>(
    lock: Lock,
    work: (c: SqlConn, tx: MsTransaction, mark: VersionMark | null) => Promise<T>,
    isolation: 'READ_COMMITTED' | 'SERIALIZABLE' = 'READ_COMMITTED',
    versionOf: string | null = null,
  ): Promise<T> {
    const tx = new this.sql.Transaction(this.pool);
    try {
      await tx.begin(this.sql.ISOLATION_LEVEL[isolation]);
    } catch (e) {
      throw busy(e);
    }
    const c = msConn(this.sql, tx, this.lockTimeoutMs);
    let mark: VersionMark | null = null;
    try {
      if (lock !== null || versionOf !== null) {
        const req = new this.sql.Request(tx);
        const parts = [`SET LOCK_TIMEOUT ${this.lockTimeoutMs};`];
        if (lock !== null) {
          req.input('aic_lock', lock.name);
          parts.push(`DECLARE @aic_r INT; EXEC @aic_r = sp_getapplock @Resource = @aic_lock, @LockMode = '${lock.mode}', @LockOwner = 'Transaction', @LockTimeout = ${this.lockTimeoutMs}; SELECT @aic_r AS r;`);
        }
        if (versionOf !== null) {
          req.input('p1', versionOf);
          parts.push(mssqlSql(MARK_SQL));
        }
        const r = await req.query(parts.join(' '));
        let i = 0;
        if (lock !== null) {
          const code = Number(r.recordsets[i++]?.[0]?.r);
          if (code < 0) throw lockFailure(code);
        }
        if (versionOf !== null) mark = markOf(rowsOf(this.sql, r.recordsets[i])[0]);
      }
    } catch (e) {
      await tx.rollback().catch(() => undefined);
      throw busy(e);
    }
    let out: T;
    try {
      out = await work(c, tx, mark);
    } catch (e) {
      // 서로 기다림으로 서버가 이미 버린 transaction 이면 드라이버가 ROLLBACK 을 거절한다. 그래도 연결은 돌려준다
      await tx.rollback().catch(() => undefined);
      throw busy(e);
    }
    try {
      await tx.commit();
    } catch (e) {
      await tx.rollback().catch(() => undefined);
      throw busy(e);
    }
    return out;
  }

  /** 작업 밖의 읽기. 풀에서 transaction 없이(문장마다 commit) 읽는다. */
  private read<T>(job: (c: SqlConn) => Promise<T>): Promise<T> {
    return this.inside.run(async () => {
      try {
        return await job(msConn(this.sql, this.pool, this.lockTimeoutMs));
      } catch (e) {
        throw busy(e);
      }
    });
  }

  /** 로그인의 기본 schema 에 적용한 마이그레이션 번호. 표가 그 schema 에 있을 때만 읽으므로 dbo 의 schema_migrations 를 읽지 않는다. */
  private async appliedVersion(c: SqlConn): Promise<number> {
    if ((await c.get(`SELECT OBJECT_ID(${ownTable('schema_migrations')}, N'U') AS t`))?.t == null) return 0;
    return Number((await c.get('SELECT max(version) AS v FROM schema_migrations'))?.v ?? 0);
  }

  /** 열 때 한 번. 이미 맞으면 잠그지 않는다. 표 정의도 transaction 안이라 전역 잠금 하나로 한쪽만 적용한다. 번호는 SQLite 와 같다. */
  private async migrate(): Promise<void> {
    if ((await this.read((c) => this.appliedVersion(c))) >= SCHEMA_VERSION) return;
    await this.inside.run(() =>
      this.withTx(this.globalLock, async (c, tx) => {
        const ddl = (text: string) => new this.sql.Request(tx).batch(text);
        await ddl(mssqlDdl(ddlSteps(SCHEMA_MIGRATIONS)[0]));
        const from = await this.appliedVersion(c);
        for (const m of MIGRATIONS) {
          if (m.version <= from) continue;
          // 마이그레이션 앞의 DB 는 SQLite 뿐이므로 legacyColumns 는 쓰지 않는다. 새 DB 의 표 정의에 그 칸이 이미 있다
          for (const step of ddlSteps(`${m.ddl ?? ''};${m.pgDdl ?? ''}`)) await ddl(mssqlDdl(step));
          for (const [table, decls] of m.columns ?? []) {
            for (const d of decls) await ddl(mssqlAddColumn(table, columnOf(d)));
          }
          if (m.fill) await m.fill(c);
          await c.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', m.version, new Date().toISOString());
        }
      }),
    );
  }

  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    const readOnly = options.readOnly === true;
    const run = async (): Promise<T> => {
      let tx: SqlDocTx | null = null;
      const out = await this.withTx(
        { name: applockName(this.lockSchema, 'document', documentId), mode: readOnly ? 'Shared' : 'Exclusive' },
        async (c, _tx, mark) => {
          const t = (tx = new SqlDocTx(c, documentId, readOnly, { mark, cache: this.cache }));
          try {
            await t.begin();
            return await work(t);
          } finally {
            t.end();
          }
        },
        'READ_COMMITTED',
        documentId,
      );
      // withTx 가 COMMIT 까지 마쳤다. 같은 작업의 쓰는 저장 작업은 프로세스 안의 차례 안에서 넣으므로 캐시에 넣는 차례가 commit 의 차례와 같다
      (tx as SqlDocTx | null)?.committed();
      return out;
    };
    // 읽기 전용은 프로세스 안의 차례를 기다리지 않는다. 그 작업의 applock 을 Shared 로 잡으므로 쓰는 쪽과만 서로 기다린다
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
    return this.inside.run(() => (this.closed ??= this.pool.close()));
  }

  // 큰 파일의 원본(large_files 표). PostgreSQL 과 같은 모양이다(postgres.ts 의 putLargeFile)
  putLargeFile(_work: string, digest: string, _mediaType: string, file: string): Promise<void> {
    return this.inside.run(() =>
      this.withTx({ name: applockName(this.lockSchema, 'file', digest), mode: 'Exclusive' }, async (c) => {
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
      this.withTx({ name: applockName(this.lockSchema, 'file', digest), mode: 'Exclusive' }, async (c) => {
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

  /**
   * 모든 표를 한 시점의 상태로 읽는다. 스냅숏 격리는 데이터베이스 설정에 따라 쓰지 못할 수 있으므로 SERIALIZABLE transaction 하나로 읽는다. 읽는
   * 동안 그 줄과 범위를 바꾸려는 쓰기는 기다린다.
   */
  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    return this.inside.run(() => this.withTx(null, (c, tx) => this.exportRows(c, tx, each), 'SERIALIZABLE'));
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 넣는다. 넣은 차례로 읽는 표는 받은 차례대로 넣으므로 차례 칸이 그 차례를 따른다. */
  importTables(fill: (target: TableSet) => Promise<void>): Promise<void> {
    return this.inside.run(() =>
      this.withTx(this.globalLock, async (c, tx) => {
        const tables = await this.tableList(c);
        const filled: string[] = [];
        for (const t of tables) {
          const n = Number((await c.get(`SELECT count(*) AS n FROM ${t.name}`))!.n);
          if (n > 0) filled.push(`${t.name} ${counted(n, 'row')}`);
        }
        if (filled.length > 0) throw new Error(`The destination is not empty (${filled.join(', ')}). Copying is only into an empty DB`);
        const columns = new Map(tables.map((t) => [t.name, t.columns]));
        await fill({
          put: (batch) => this.putRows(tx, columns, batch),
          read: (each) => this.exportRows(c, tx, each),
        });
      }).then(() => this.cache?.clear()),
    );
  }

  /** 전역 잠금을 쥐고 한 transaction 으로 더한다. 표에 줄이 있어도 된다. */
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T> {
    return this.inside.run(async () => {
      const out = await this.withTx(this.globalLock, async (c, tx) => {
        const columns = new Map((await this.tableList(c)).map((t) => [t.name, t.columns]));
        return work({
          select: (table, cols, where) => selectRows(c, table, cols, where),
          put: (batch) => this.putRows(tx, columns, batch),
          notePlugin: (plugin, version, place) => notePlugin(c, plugin, version, new Date().toISOString(), place ?? null),
        });
      });
      this.cache?.clear();
      return out;
    });
  }

  /**
   * 여러 줄을 한 INSERT 로 넣는다. 값 표시 한도(2100)와 줄 수(1000), 크기(PUT_BYTES)를 넘지 않게 나눈다. 넣은 차례로 읽는 표는 IDENTITY 가 줄의
   * 차례를 따르도록 ORDER BY 가 있는 SELECT 로 넣는다. 빈 값(null)은 칸의 형식으로 보낸다(바이트 칸에 글 형식의 null 을 넣지 못한다).
   */
  private async putRows(tx: MsTransaction, columns: Map<string, string[]>, batch: TableBatch): Promise<void> {
    if (columns.get(batch.table)?.join() !== batch.columns.join()) throw new Error(`The columns of table ${batch.table} differ from the destination`);
    const shape = tableShape(batch.table);
    const types = batch.columns.map((name) => shape.columns.find((c) => c.name === name)?.type ?? 'TEXT');
    const ordered = (ROW_ORDER_TABLES as readonly string[]).includes(batch.table);
    const cols = batch.columns.join(', ');
    const width = batch.columns.length;
    const step = Math.max(1, Math.min(1000, Math.floor(MAX_PARAMS / width)));
    const size = (r: unknown[]) => r.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length * 2 : v instanceof Uint8Array ? v.length : 16), 16);
    let part: unknown[][] = [];
    let bytes = 0;
    const flush = async () => {
      if (part.length === 0) return;
      const req = new this.sql.Request(tx);
      let n = 0;
      const rows = part.map((r, i) => {
        const marks = r.map((v, k) => {
          n += 1;
          if (v === null || v === undefined) req.input(`p${n}`, types[k] === 'BLOB' ? this.sql.VarBinary(this.sql.MAX) : this.sql.NVarChar(this.sql.MAX), null);
          else msInput(this.sql, req, `p${n}`, v);
          return `@p${n}`;
        });
        return ordered ? `(${marks.join(', ')}, ${i + 1})` : `(${marks.join(', ')})`;
      });
      const text = ordered
        ? `INSERT INTO ${batch.table} (${cols}) SELECT ${batch.columns.map((c) => `v.${c}`).join(', ')} FROM (VALUES ${rows.join(', ')}) AS v (${cols}, aic_n) ORDER BY v.aic_n`
        : `INSERT INTO ${batch.table} (${cols}) VALUES ${rows.join(', ')}`;
      await req.query(quoteReserved(text));
      part = [];
      bytes = 0;
    };
    for (const r of batch.rows) {
      const n = size(r);
      if (part.length > 0 && (bytes + n > PUT_BYTES || part.length >= step)) await flush();
      part.push(r);
      bytes += n;
    }
    await flush();
  }

  /**
   * 알려진 표와 그 칸(이름 차례). 차례 칸은 SQLite 에 없으므로 뺀다. 로그인의 기본 schema 의 표만 보므로 같은 데이터베이스에 다른 프로그램이나
   * 다른 사람(다른 schema)의 표가 있어도 건드리지 않는다.
   */
  private async tableList(c: SqlConn): Promise<Array<{ name: string; columns: string[] }>> {
    const rows = await c.all('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = SCHEMA_NAME() AND TABLE_CATALOG = DB_NAME()');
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
  private async exportRows(c: SqlConn, tx: MsTransaction, each: (batch: TableBatch) => Promise<void>): Promise<void> {
    for (const t of await this.tableList(c)) {
      const order = (ROW_ORDER_TABLES as readonly string[]).includes(t.name) ? ROW_ORDER : tableShape(t.name).primaryKey.join(', ');
      for (let offset = 0; ; offset += EXPORT_BATCH) {
        const text = quoteReserved(`SELECT ${t.columns.join(', ')} FROM ${t.name} ORDER BY ${order} OFFSET ${offset} ROWS FETCH NEXT ${EXPORT_BATCH} ROWS ONLY`);
        const rows = rowsOf(this.sql, (await new this.sql.Request(tx).query(text)).recordsets[0]);
        if (rows.length > 0) await each({ table: t.name, columns: t.columns, rows: rows.map((r) => t.columns.map((k) => r[k] ?? null)) });
        if (rows.length < EXPORT_BATCH) break;
      }
    }
  }
}
