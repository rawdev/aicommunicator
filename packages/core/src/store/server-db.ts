// 서버 DB 저장(PostgreSQL, MySQL, SQL Server)이 함께 쓰는 것(032 2.2절, 45절). 저장 작업 안의 재호출 막기(Inside), 작업 id 마다의 차례
// (KeyedQueue), 표 정의를 읽은 모양(키 칸과 아닌 칸), 두 방언(mysql.ts, mssql.ts)이 함께 쓰는 SQL 글 다루기(따옴표 밖만 바꾸기, 예약어 감싸기,
// 넣으며 고치기 문장 표), 로그인으로 만든 접속 주소 읽기, 드라이버 부르기가 있다. PostgreSQL 은 Inside 와 KeyedQueue 만 쓴다.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS, SCHEMA_MIGRATIONS } from './sql.ts';

/** 저장 작업 안에서 Storage 를 다시 부르면 바로 거절한다. SQLite 구현과 같은 약속이다(032 2.2절). */
export class Inside {
  // 값은 호출마다 하나다. 작업 안에서 등록한 후속 작업에도 이 값이 따라가므로, 끝나면 active 를 내려 그 뒤의 호출은 막지 않는다.
  private readonly store = new AsyncLocalStorage<{ active: boolean }>();

  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.store.getStore()?.active) return Promise.reject(new Error('Inside a storage transaction, do not call Storage again. Use the methods of tx'));
    const mark = { active: true };
    return this.store.run(mark, async () => {
      try {
        return await job();
      } finally {
        mark.active = false;
      }
    });
  }
}

/**
 * 작업 id 마다 받은 차례대로 하나씩 돌린다. 같은 작업의 요청은 프로세스 안에서 먼저 차례를 기다리고, 차례가 오면 연결을 빌린다.
 * 그래서 같은 작업의 요청이 풀의 연결을 모두 잡고 잠금을 기다리는 일이 없고, 프로세스 안의 기다림에는 잠금의 시간 한도가 걸리지 않는다
 * (SQLite 구현의 프로세스 안 차례와 같다). 다른 프로세스와는 DB 의 잠금으로 차례를 정한다.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const out = (this.tails.get(key) ?? Promise.resolve()).then(job);
    const tail = out.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return out;
  }
}

/** 다른 프로세스가 같은 작업의 잠금을 쥐고 있을 때 기다리는 기본 시간(ms). PostgreSQL 과 같다(032 2.2절). */
export const LOCK_TIMEOUT_MS = 30_000;

/** 쉬는 연결을 풀에 두는 시간(ms). PostgreSQL 과 같다(postgres.ts 의 POOL_IDLE_MS). */
export const SERVER_POOL_IDLE_MS = 5 * 60 * 1000;

/** 큰 원본을 나눠 두는 줄 하나의 바이트 수. PostgreSQL 과 같다. */
export const LARGE_CHUNK = 4 * 1024 * 1024;

/** 표를 옮길 때 한 번에 읽는 줄 수. */
export const EXPORT_BATCH = 500;

/**
 * 잠금 이름. 작업 id 를 섞은 sha256 이다(032 45.3절 5번). MySQL 의 잠금 표와 SQL Server 의 applock 이 이 글을 이름으로 쓴다. SQL Server 는
 * 로그인의 기본 schema 가 dbo 가 아니면 schema 를 섞은 이름을 쓴다(mssql.ts 의 applockName).
 */
export function lockName(kind: 'document' | 'global' | 'file', name: string): string {
  return createHash('sha256').update(`${kind}\u0000${name}`, 'utf8').digest('hex');
}

// ---- 표 정의를 읽은 모양

export type ColumnType = 'TEXT' | 'INTEGER' | 'BLOB';

export interface ColumnShape {
  name: string;
  type: ColumnType;
  /** 형식 뒤의 글(NOT NULL, DEFAULT 0, PRIMARY KEY). */
  rest: string;
}

export interface TableShape {
  name: string;
  columns: ColumnShape[];
  primaryKey: string[];
  /** PRIMARY KEY 와 UNIQUE INDEX 의 칸 목록. */
  uniques: string[][];
  /** 키나 색인(PRIMARY KEY, UNIQUE, INDEX)에 드는 칸. 서버 DB 에서 길이가 정해진 형식이 된다(032 45.3절 1번). */
  keyColumns: Set<string>;
}

export interface IndexShape {
  name: string;
  table: string;
  columns: string[];
  unique: boolean;
}

/** 표 정의의 칸 하나("name TYPE rest"). */
export function columnOf(decl: string): ColumnShape {
  const m = /^(\w+)\s+(TEXT|INTEGER|BLOB)\b\s*(.*)$/s.exec(decl.trim());
  if (!m) throw new Error(`Could not read a column definition: ${decl}`);
  return { name: m[1], type: m[2] as ColumnType, rest: m[3].trim() };
}

/** 괄호 밖의 쉼표로 나눈다. */
function splitTop(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

export type DdlStep = { kind: 'table'; table: string; columns: ColumnShape[]; primaryKey: string[] } | ({ kind: 'index' } & IndexShape);

/** sql.ts 의 표 정의 글(SQLite 문법, 문장마다 ;)을 단계로 읽는다. CREATE TABLE IF NOT EXISTS 와 CREATE [UNIQUE] INDEX IF NOT EXISTS 만 있다. */
export function ddlSteps(ddl: string): DdlStep[] {
  const out: DdlStep[] = [];
  for (const raw of ddl.split(';')) {
    const s = raw.trim().replace(/\s+/g, ' ');
    if (!s) continue;
    const table = /^CREATE TABLE IF NOT EXISTS (\w+) \((.*)\)$/.exec(s);
    if (table) {
      const columns: ColumnShape[] = [];
      let primaryKey: string[] = [];
      for (const part of splitTop(table[2])) {
        const pk = /^PRIMARY KEY \(([^)]*)\)$/.exec(part);
        if (pk) primaryKey = pk[1].split(',').map((c) => c.trim());
        else {
          const col = columnOf(part);
          if (/\bPRIMARY KEY\b/.test(col.rest)) primaryKey = [col.name];
          columns.push(col);
        }
      }
      out.push({ kind: 'table', table: table[1], columns, primaryKey });
      continue;
    }
    const index = /^CREATE (UNIQUE )?INDEX IF NOT EXISTS (\w+) ON (\w+) \(([^)]*)\)$/.exec(s);
    if (index) {
      out.push({ kind: 'index', name: index[2], table: index[3], columns: index[4].split(',').map((c) => c.trim()), unique: Boolean(index[1]) });
      continue;
    }
    throw new Error(`A table definition that the server DB dialect cannot read: ${s}`);
  }
  return out;
}

/**
 * 모든 마이그레이션의 표 정의(schema_migrations 와 큰 원본 보관소 large_files 를 넣고)를 읽은 표의 모양. 칸이 키 칸인지는 마지막 상태로
 * 정한다. 나중의 마이그레이션이 옛 칸에 색인을 더하면 그 칸의 형식이 처음 만든 표와 달라지므로 시험(server-dialect.test.ts)이 막는다.
 */
export const TABLE_SHAPES: ReadonlyMap<string, TableShape> = (() => {
  const shapes = new Map<string, TableShape>();
  const steps = [SCHEMA_MIGRATIONS, ...MIGRATIONS.flatMap((m) => [m.ddl ?? '', m.pgDdl ?? ''])].flatMap(ddlSteps);
  for (const s of steps) {
    if (s.kind === 'table') shapes.set(s.table, { name: s.table, columns: [...s.columns], primaryKey: s.primaryKey, uniques: [s.primaryKey], keyColumns: new Set(s.primaryKey) });
  }
  for (const s of steps) {
    if (s.kind !== 'index') continue;
    const t = shapes.get(s.table)!;
    for (const c of s.columns) t.keyColumns.add(c);
    if (s.unique) t.uniques.push(s.columns);
  }
  for (const m of MIGRATIONS) for (const [table, decls] of m.columns ?? []) shapes.get(table)!.columns.push(...decls.map(columnOf));
  return shapes;
})();

export function tableShape(table: string): TableShape {
  const t = TABLE_SHAPES.get(table);
  if (!t) throw new Error(`Unknown table ${table}`);
  return t;
}

// ---- 예약어

/** MySQL 8.4 의 예약어(키워드 가운데 (R) 인 것). */
const MYSQL_RESERVED = `accessible add all alter analyze and as asc asensitive before between bigint binary blob both by call cascade case change char
character check collate column condition constraint continue convert create cross cube cume_dist current_date current_time current_timestamp
current_user cursor database databases day_hour day_microsecond day_minute day_second dec decimal declare default delayed delete dense_rank desc
describe deterministic distinct distinctrow div double drop dual each else elseif empty enclosed escaped except exists exit explain false fetch
first_value float float4 float8 for force foreign from fulltext function generated get grant group grouping groups having high_priority
hour_microsecond hour_minute hour_second if ignore in index infile inner inout insensitive insert int int1 int2 int3 int4 int8 integer intersect
interval into io_after_gtids io_before_gtids is iterate join json_table key keys kill lag last_value lateral lead leading leave left like limit
linear lines load localtime localtimestamp lock long longblob longtext loop low_priority manual master_bind master_ssl_verify_server_cert match
maxvalue mediumblob mediumint mediumtext middleint minute_microsecond minute_second mod modifies natural not no_write_to_binlog nth_value ntile
null numeric of on optimize optimizer_costs option optionally or order out outer outfile over parallel partition percent_rank precision primary
procedure purge qualify range rank read reads read_write real recursive references regexp release rename repeat replace require resignal
restrict return revoke right rlike row rows row_number schema schemas second_microsecond select sensitive separator set show signal smallint
spatial specific sql sqlexception sqlstate sqlwarning sql_big_result sql_calc_found_rows sql_small_result ssl starting stored straight_join
system table tablesample terminated then tinyblob tinyint tinytext to trailing trigger true undo union unique unlock unsigned update usage use
using utc_date utc_time utc_timestamp values varbinary varchar varcharacter varying virtual when where while window with write xor year_month
zerofill`.split(/\s+/);

/** SQL Server 의 예약 키워드(Transact-SQL reserved keywords). */
const MSSQL_RESERVED = `add all alter and any as asc authorization backup begin between break browse bulk by cascade case check checkpoint close
clustered coalesce collate column commit compute constraint contains containstable continue convert create cross current current_date
current_time current_timestamp current_user cursor database dbcc deallocate declare default delete deny desc disk distinct distributed double
drop dump else end errlvl escape except exec execute exists exit external fetch file fillfactor for foreign freetext freetexttable from full
function goto grant group having holdlock identity identity_insert identitycol if in index inner insert intersect into is join key kill left
like lineno load merge national nocheck nonclustered not null nullif of off offsets on open opendatasource openquery openrowset openxml
option or order outer over percent pivot plan precision primary print proc procedure public raiserror read readtext reconfigure references
replication restore restrict return revert revoke right rollback rowcount rowguidcol rule save schema securityaudit select
semantickeyphrasetable semanticsimilaritydetailstable semanticsimilaritytable session_user set setuser shutdown some statistics system_user
table tablesample textsize then to top tran transaction trigger truncate try_convert tsequal union unique unpivot update updatetext use user
values varying view waitfor when where while with writetext`.split(/\s+/);

/**
 * 표 정의의 칸 이름 가운데 두 DB 의 예약어와 겹치는 것(032 45.3절 2번). 두 방언 모두 SQL 의 이 이름을 따옴표로 감싼다. MySQL 은 연결마다
 * ANSI_QUOTES 를 켜고 SQL Server 는 QUOTED_IDENTIFIER ON 이라 "이름" 이 칸 이름이다.
 */
export const RESERVED_COLUMNS: string[] = (() => {
  const reserved = new Set([...MYSQL_RESERVED, ...MSSQL_RESERVED]);
  const names = new Set<string>();
  for (const t of TABLE_SHAPES.values()) for (const c of t.columns) if (reserved.has(c.name)) names.add(c.name);
  return [...names].sort();
})();

const RESERVED_PATTERN = RESERVED_COLUMNS.length > 0 ? new RegExp(`(?<![\\w"])(${RESERVED_COLUMNS.join('|')})(?![\\w"])`, 'g') : null;

// ---- SQL 글 다루기

/** SQL 글을 따옴표 안('글', "이름")과 밖으로 나눈다. */
function segments(sql: string): Array<{ quoted: boolean; text: string }> {
  const out: Array<{ quoted: boolean; text: string }> = [];
  let i = 0;
  let plain = '';
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      if (plain) out.push({ quoted: false, text: plain });
      plain = '';
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) break;
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) j += 2;
          else break;
        } else j += 1;
      }
      out.push({ quoted: true, text: sql.slice(i, j + 1) });
      i = j + 1;
    } else {
      plain += ch;
      i += 1;
    }
  }
  if (plain) out.push({ quoted: false, text: plain });
  return out;
}

/** 따옴표 밖의 글만 fn 으로 바꾼다. */
export function outsideQuotes(sql: string, fn: (text: string) => string): string {
  return segments(sql)
    .map((s) => (s.quoted ? s.text : fn(s.text)))
    .join('');
}

/** 따옴표 밖의 빈칸과 줄바꿈을 빈칸 하나로 모으고 앞뒤를 자른다. */
export function normalizeSql(sql: string): string {
  return outsideQuotes(sql, (t) => t.replace(/\s+/g, ' ')).trim();
}

/** 예약어인 칸 이름을 따옴표로 감싼다. */
export function quoteReserved(sql: string): string {
  if (!RESERVED_PATTERN) return sql;
  return outsideQuotes(sql, (t) => t.replace(RESERVED_PATTERN, '"$1"'));
}

/** 따옴표 밖에 이 글이 있는가. */
export function hasOutside(sql: string, pattern: RegExp): boolean {
  return segments(sql).some((s) => !s.quoted && pattern.test(s.text));
}

/** SQLite 의 넣기(INSERT [OR IGNORE] INTO 표 (칸, ...) VALUES (...), (...) 뒤). 줄의 값은 ? 나 짧은 상수다. */
export interface InsertParts {
  ignore: boolean;
  table: string;
  columns: string[];
  rows: string[][];
  /** VALUES 뒤의 글(ON CONFLICT ..., RETURNING ...). 없으면 빈 글이다. */
  tail: string;
}

/** 모은 SQL(normalizeSql) 의 넣기를 읽는다. 넣기가 아니거나 읽지 못하면 null 이다. */
export function parseInsert(sql: string): InsertParts | null {
  const head = /^INSERT (OR IGNORE )?INTO (\w+) \(([^)]*)\) VALUES /.exec(sql);
  if (!head) return null;
  let rest = sql.slice(head[0].length);
  const rows: string[][] = [];
  for (;;) {
    const m = /^\(([^()]*)\)(, )?/.exec(rest);
    if (!m) break;
    rows.push(m[1].split(',').map((v) => v.trim()));
    rest = rest.slice(m[0].length);
    if (!m[2]) break;
  }
  if (rows.length === 0) return null;
  return { ignore: Boolean(head[1]), table: head[2], columns: head[3].split(',').map((c) => c.trim()), rows, tail: rest.trim() };
}

/** 넣으며 고치기의 종류. ignore 는 INSERT OR IGNORE, update 는 ON CONFLICT DO UPDATE, counter 는 그 뒤에 RETURNING 이 붙은 것이다. */
export type UpsertKind = 'ignore' | 'update' | 'counter';

/**
 * 넣으며 고치기 문장 표(032 45.3절 3번). 이 셋은 일반 규칙으로 옮기지 않고 sql.ts 의 SQL 글마다 정해 둔다. 열쇠는 모은 SQL 의 VALUES 를 첫 줄
 * 하나로 줄인 글이다(여러 줄을 한 문장으로 넣는 것은 줄 수만 다르다). sql.ts 에 새 넣으며 고치기가 생기면 방언 층이 이 표에 없다고 던지고,
 * SQLite 에서 모은 SQL 을 두 방언으로 옮기는 시험(server-dialect.test.ts)이 그것을 찾는다.
 */
const UPSERTS = new Map<string, UpsertKind>([
  ['INSERT OR IGNORE INTO participants (id, kind, name) VALUES (?, ?, ?)', 'ignore'],
  ['INSERT OR IGNORE INTO ref_index (document, revision, record, target, kind, extractor_version, soft) VALUES (?, ?, ?, ?, ?, ?, ?)', 'ignore'],
  ['INSERT OR IGNORE INTO blobs (digest, content) VALUES (?, ?)', 'ignore'],
  [
    'INSERT INTO records (document, id, type, owner, content, rev) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (document, id) DO UPDATE SET type = excluded.type, owner = excluded.owner, content = excluded.content, rev = excluded.rev',
    'update',
  ],
  ['INSERT INTO counters (document, prefix, next) VALUES (?, ?, 2) ON CONFLICT (document, prefix) DO UPDATE SET next = counters.next + 1 RETURNING next', 'counter'],
]);

/** 넣으며 고치기 하나. conflict 는 ON CONFLICT 의 칸, set 은 DO UPDATE SET 뒤의 글, returning 은 RETURNING 의 칸이다. */
export interface Upsert extends InsertParts {
  kind: UpsertKind;
  conflict: string[];
  set: string;
  returning: string | null;
}

/** SQLite 의 넣으며 고치기 문법(INSERT OR, ON CONFLICT, RETURNING)이 있는 문장인가. */
export function isUpsert(sql: string): boolean {
  return hasOutside(sql, /\bINSERT OR\b|\bON CONFLICT\b|\bRETURNING\b/);
}

/** 문장 표에서 그 넣으며 고치기를 찾는다. 표에 없으면 dialect 의 이름으로 던진다. */
export function upsertOf(normalized: string, dialect: string): Upsert {
  const parts = parseInsert(normalized);
  const first = parts ? `(${parts.rows[0].join(', ')})` : '';
  const same = parts !== null && parts.rows.every((r) => `(${r.join(', ')})` === first);
  const key = parts && same ? `INSERT ${parts.ignore ? 'OR IGNORE ' : ''}INTO ${parts.table} (${parts.columns.join(', ')}) VALUES ${first}${parts.tail ? ` ${parts.tail}` : ''}` : '';
  const kind = UPSERTS.get(key);
  if (!parts || !kind) throw new Error(`The ${dialect} dialect has no form for this statement. Add it to the statement table (UPSERTS in server-db.ts): ${normalized}`);
  if (kind === 'ignore') return { ...parts, kind, conflict: tableShape(parts.table).primaryKey, set: '', returning: null };
  const m = /^ON CONFLICT \(([^)]*)\) DO UPDATE SET (.*?)(?: RETURNING (\w+))?$/.exec(parts.tail);
  if (!m) throw new Error(`Could not read the upsert: ${normalized}`);
  return { ...parts, kind, conflict: m[1].split(',').map((c) => c.trim()), set: m[2], returning: m[3] ?? null };
}

// ---- 로그인으로 만든 접속 주소(032 45.2절 5번)

export type LoginKind = 'mysql' | 'mssql';

/** 사람이 화면에 넣은 로그인. 비밀번호는 접속 주소를 만들 때와 목록을 읽을 때만 쓴다. */
export interface ServerLogin {
  host: string;
  port: number;
  user: string;
  password: string;
  /** 암호화 연결. 기본 켬. */
  encrypt: boolean;
  /** 서버 인증서를 확인하지 않음. 기본 끔(자체 서명 인증서를 쓰는 사내 서버와 내 컴퓨터의 서버용). */
  trustCertificate: boolean;
}

export interface ServerTarget extends ServerLogin {
  database: string;
}

export const DEFAULT_PORT: Record<LoginKind, number> = { mysql: 3306, mssql: 1433 };

/** 접속 주소의 형식. MySQL 은 mysql://, SQL Server 는 sqlserver:// 이고 mssql:// 도 받는다. */
export function loginKindOfDsn(dsn: string): LoginKind | null {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(dsn.trim())?.[1]?.toLowerCase();
  if (scheme === 'mysql') return 'mysql';
  if (scheme === 'sqlserver' || scheme === 'mssql') return 'mssql';
  return null;
}

/** 로그인과 DB 이름으로 접속 주소를 만든다. 사용자, 비밀번호, DB 이름은 퍼센트 인코딩한다. */
export function loginDsn(kind: LoginKind, t: ServerTarget): string {
  const enc = encodeURIComponent;
  const host = t.host.includes(':') && !t.host.startsWith('[') ? `[${t.host}]` : t.host;
  return `${kind === 'mysql' ? 'mysql' : 'sqlserver'}://${enc(t.user)}:${enc(t.password)}@${host}:${t.port}/${enc(t.database)}?encrypt=${t.encrypt}&trustServerCertificate=${t.trustCertificate}`;
}

/** 접속 주소를 로그인과 DB 이름으로 읽는다. 읽지 못하면 던진다(글에 접속 주소를 넣지 않는다). */
export function targetOfDsn(dsn: string): ServerTarget {
  const kind = loginKindOfDsn(dsn);
  let u: URL;
  try {
    u = new URL(dsn.trim());
  } catch {
    throw new Error('Could not read the connection address');
  }
  const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
  return {
    host: decodeURIComponent(host),
    port: Number(u.port) || DEFAULT_PORT[kind ?? 'mysql'],
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    encrypt: u.searchParams.get('encrypt') !== 'false',
    trustCertificate: u.searchParams.get('trustServerCertificate') === 'true',
  };
}

/** 접속 주소 전체와 그 비밀번호를 글에서 지운다. 드라이버의 오류 글에 들 일은 없지만 한 번 더 막는다(postgres.ts 의 hideSecrets 와 같다). */
export function hideDsnSecrets(message: string, dsn: string): string {
  const secrets = [dsn, dsn.trim()];
  try {
    const u = new URL(dsn.trim());
    if (u.password) secrets.push(u.password, decodeURIComponent(u.password));
  } catch {
    // 읽지 못한 주소는 통째로만 지운다
  }
  return secrets
    .filter((s) => s.length > 0)
    .sort((a, b) => b.length - a.length)
    .reduce((m, s) => m.split(s).join('***'), message);
}

/** 데이터베이스 목록 읽기의 답(032 45.2절 2번, 3번). 읽지 못하면 listed 가 false 이고 화면은 이름을 직접 적는 칸을 보인다. */
export type DatabaseList = { databases: string[]; listed: true } | { databases: string[]; listed: false; reason: 'empty' | 'not_permitted' | 'login_rejected' };

/**
 * 열지 못한 까닭의 이름을 단 오류. 저장소 목록(storages.ts)이 화면에 보일 까닭으로 옮긴다. login_failed 는 비밀번호나 사용자가 틀림,
 * server_too_old 는 버전이 낮은 서버다. 나머지는 connect_failed 다.
 */
export class ServerOpenError extends Error {
  constructor(
    message: string,
    readonly reason: 'login_failed' | 'server_too_old' | 'connect_failed',
  ) {
    super(message);
  }
}

// ---- 드라이버 부르기(032 45.1절 2번)

/**
 * 드라이버(mysql2 의 promise API, mssql)를 부른다. 설치 패키지는 두 드라이버를 의존으로 두지 않고 packages/cli/build.mjs 가 묶은 한 파일
 * (bin/aic.js 옆의 ../drivers/<이름>.cjs)로 싣는다. 그 파일이 있으면 createRequire 로 부르고, 없으면(소스로 돌 때) node_modules 의 꾸러미를
 * 부른다. base 는 시험이 설치 패키지의 자리를 줄 때만 바꾼다.
 */
export async function loadDriver(name: 'mysql2' | 'mssql', base: string = import.meta.url): Promise<unknown> {
  const bundled = fileURLToPath(new URL(`../drivers/${name}.cjs`, base));
  if (fs.existsSync(bundled)) return createRequire(base)(bundled);
  const mod = (await (name === 'mysql2' ? import('mysql2/promise') : import('mssql'))) as { default?: unknown };
  return mod.default ?? mod;
}
