// SQLite 저장(032 2.2절). 연결 하나를 쓰고, 프로세스 안의 저장 호출 전체(transaction, 작업 밖의 읽기)를 차례대로 하나씩 돌린다.
// work 가 await 하는 동안 다른 작업의 BEGIN 이 같은 연결에 들어오면 오류가 나고, 작업 밖의 읽기가 열린 transaction 의 쓰기를 보게 되기 때문이다.
// SQL 과 저장 작업(DocTx)은 PostgreSQL 구현과 함께 쓰는 sql.ts 에 있다. 이 파일에는 연결, 차례, 마이그레이션, 표 옮기기가 있다.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { StoreBusyError, type DocTx, type DocumentRow, type ParticipantRow, type Storage, type StorageOptions, type StoragePluginRow, type TableAppend, type TableBatch, type TableSet, type TransactionOptions } from './store.ts';
import { openCache, registerCache, type StorageCache } from './cache.ts';
import { LargeFileFolder, largeFilesFolder } from './large-files.ts';
import {
  LARGE_FILE_ROWS_SQL,
  LEGACY_LARGE_FILE_ROWS_SQL,
  MIGRATIONS,
  SCHEMA_MIGRATIONS,
  SCHEMA_VERSION,
  SqlDocTx,
  TABLES,
  documentCount,
  findKey,
  identifier,
  insertKey,
  insertParticipants,
  largeFileInUse,
  largeFileRows,
  lastChangedAt,
  listDocuments,
  notePlugin,
  participant,
  participants,
  keyedParticipants,
  workAccessRows,
  readMark,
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
import { counted } from '../plural.ts';

function ensureColumns(db: Database.Database, table: string, decls: string[]) {
  const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
  for (const d of decls) if (!have.has(d.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${d}`);
}

function appliedVersion(db: Database.Database): number {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!exists) return 0;
  return (db.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0;
}

/** 다른 프로세스가 쓰기를 쥐고 있어 busy_timeout 을 넘었으면 STORE_BUSY 로 바꾼다. */
function busy(e: unknown): unknown {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code.startsWith('SQLITE_BUSY')) {
    return new StoreBusyError(`Timed out waiting because another process is writing to the same SQLite file (${code}). One file is written by one process`);
  }
  return e;
}

/** 받은 차례대로 하나씩 돌린다. 앞 호출이 실패해도 다음 호출은 돈다. */
class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  // 값은 작업마다 하나다. 작업 안에서 등록한 후속 작업에도 이 값이 따라가므로, 작업이 끝나면 active 를 내려 그 뒤의 호출은 막지 않는다.
  private readonly inside = new AsyncLocalStorage<{ active: boolean }>();

  run<T>(job: () => Promise<T>): Promise<T> {
    // 저장 작업 안에서 다시 부르면 그 작업이 끝나기를 서로 기다려 멈춘다. 멈추는 대신 바로 거절한다.
    if (this.inside.getStore()?.active) return Promise.reject(new Error('Inside a storage transaction, do not call Storage again. Use the methods of tx'));
    const out = this.tail.then(() => {
      const mark = { active: true };
      return this.inside.run(mark, async () => {
        try {
          return await job();
        } finally {
          mark.active = false;
        }
      });
    });
    this.tail = out.catch(() => undefined);
    return out;
  }
}

/**
 * better-sqlite3 연결을 한 벌의 SQL 이 쓰는 모양으로. 문장은 부를 때 바로 돌고 결과만 Promise 로 감싼다. 같은 SQL 은 한 번만 준비한다.
 */
function sqliteConn(db: Database.Database): SqlConn {
  const prepared = new Map<string, Database.Statement<unknown[]>>();
  const statement = (sql: string) => {
    let s = prepared.get(sql);
    if (!s) {
      s = db.prepare<unknown[]>(sql);
      prepared.set(sql, s);
    }
    return s;
  };
  return {
    get: async (sql, ...args) => statement(sql).get(...args) as Row | undefined,
    all: async (sql, ...args) => statement(sql).all(...args) as Row[],
    run: async (sql, ...args) => statement(sql).run(...args).changes,
  };
}

/** 표를 옮길 때 한 번에 읽는 줄 수. */
const BATCH = 500;

/**
 * 파일이 AIC 의 SQLite 저장소면 적용한 마이그레이션의 마지막 번호, 아니면 null 이다. 읽기로만 열고 마이그레이션하지 않는다. 전체 가져오기가
 * 받은 파일의 스키마 버전을 열기 전에 견줄 때 쓴다(transfer.ts).
 */
export function sqliteSchemaVersion(file: string): number | null {
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
  try {
    return appliedVersion(db) || null;
  } catch {
    // SQLite 파일이 아니면 첫 읽기에서 실패한다
    return null;
  } finally {
    db.close();
  }
}

/**
 * 파일이 AIC 의 SQLite 저장소면 그 파일의 큰 파일 원본(원본을 지우지 않은 줄)의 digest 와 바이트 수와 media type. 파일 표가 없는 옛 파일이나
 * 저장소가 아니면 빈 목록이다. 작업 묶음을 가져올 때 originals/ 의 어느 항목을 풀지 정한다(transfer.ts).
 */
export function sqliteLargeFiles(file: string): Array<{ digest: string; bytes: number; mediaType: string }> {
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return [];
  }
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'").get()) return [];
    // 마이그레이션 12 앞의 파일에는 location 칸이 없다(가져올 때 사본을 올리기 전에 읽는다)
    const hasLocation = (db.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>).some((c) => c.name === 'location');
    const rows = db.prepare(hasLocation ? LARGE_FILE_ROWS_SQL : LEGACY_LARGE_FILE_ROWS_SQL).all() as Array<{ digest: string; bytes: number; media_type: string }>;
    return rows.map((r) => ({ digest: r.digest, bytes: Number(r.bytes), mediaType: r.media_type }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** 작업 묶음의 work.sqlite 에 적힌 작업 폴더의 기록 하나(sqliteFolderRecords). */
export interface SqliteFolderRecord {
  document: string;
  /** 그 작업이 보관 작업이고 원래 작업이 같은 파일에 있으면 그 원래 작업 id. 가져오기가 원래 작업과 다시 잇는 경우와 같다(transfer.ts). */
  archiveOf: string | null;
  path: string;
  digest: string;
  bytes: number;
}

/**
 * 파일이 AIC 의 SQLite 저장소면 작업 폴더의 기록(work-folder.md 10절 2번): 폴더의 파일 줄(location folder)과 폴더에 쓴 결과 파일(outputs.path)의 경로,
 * digest, 바이트 수와 그 작업, 그 작업의 원래 작업(보관 작업이면). 마이그레이션 12 앞의 파일이나 저장소가 아니면 빈 목록이다. 작업 묶음을 가져올 때
 * folder/ 의 어느 항목을 풀지 정한다(transfer.ts). 파일의 값은 믿지 않으므로 경로의 모양은 부르는 쪽이 본다.
 */
export function sqliteFolderRecords(file: string): SqliteFolderRecord[] {
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return [];
  }
  try {
    const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
    const [files, outputs, documents] = [columns('files'), columns('outputs'), columns('documents')];
    if (!files.has('location') || !outputs.has('path')) return [];
    const archive = documents.has('archive_of') ? 'CASE WHEN d.archive_of IN (SELECT id FROM documents) THEN d.archive_of END' : 'NULL';
    const rows = db
      .prepare(
        `SELECT f.document AS document, ${archive} AS archive_of, f.path AS path, f.digest AS digest, f.bytes AS bytes FROM files f JOIN documents d ON d.id = f.document
         WHERE f.location = 'folder' AND f.path IS NOT NULL
         UNION ALL
         SELECT o.document, ${archive}, o.path, o.digest, o.bytes FROM outputs o JOIN documents d ON d.id = o.document WHERE o.path IS NOT NULL`,
      )
      .all() as Array<{ document: unknown; archive_of: unknown; path: unknown; digest: unknown; bytes: unknown }>;
    return rows
      .filter((r) => typeof r.document === 'string' && typeof r.path === 'string' && typeof r.digest === 'string')
      .map((r) => ({ document: r.document as string, archiveOf: typeof r.archive_of === 'string' ? r.archive_of : null, path: r.path as string, digest: r.digest as string, bytes: Number(r.bytes) }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function openSqlite(file: string, options: StorageOptions = {}): Promise<Storage> {
  const db = new Database(file, { timeout: options.busyTimeoutMs ?? 5000 });
  // 큰 파일의 원본은 SQLite 파일마다의 폴더에 둔다(aic.sqlite 면 large-files, 아니면 <파일 이름>.large-files). 메모리 DB 는 임시 폴더다(large-files.ts)
  const storage = new SqliteStorage(db, openCache(options.cache), new LargeFileFolder(file === ':memory:' ? null : largeFilesFolder(file)));
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    await storage.migrate();
  } catch (e) {
    db.close();
    throw busy(e);
  }
  return storage;
}

class SqliteStorage implements Storage {
  private readonly queue = new SerialQueue();
  private readonly c: SqlConn;

  constructor(
    private readonly db: Database.Database,
    /** 코어 캐시(cache.ts). 껐으면 null 이다. 같은 컴퓨터 안의 읽기라 얻는 시간은 작지만, 같은 코드가 모든 시험을 거치도록 켠다(draft 3.7절). */
    private readonly cache: StorageCache | null,
    /** 큰 파일의 원본 폴더(large-files.ts). */
    private readonly large: LargeFileFolder,
  ) {
    this.c = sqliteConn(db);
    registerCache(this, cache);
  }

  /** 저장 호출은 모두 이 차례를 지난다. */
  private run<T>(job: () => T | Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      try {
        return await job();
      } catch (e) {
        throw busy(e);
      }
    });
  }

  /** 쓰기 잠금을 잡고 한 transaction 으로 한다. 차례 안에서만 부르므로 그동안 다른 문장이 이 연결에 끼어들지 않는다. */
  private async immediate<T>(work: () => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = await work();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** 열 때 한 번. 이미 맞으면 쓰기 잠금을 잡지 않는다. 두 프로세스가 함께 열어도 한쪽만 적용한다. */
  migrate(): Promise<void> {
    return this.run(async () => {
      if (appliedVersion(this.db) >= SCHEMA_VERSION) return;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(SCHEMA_MIGRATIONS);
        const from = appliedVersion(this.db);
        for (const m of MIGRATIONS) {
          if (m.version <= from) continue;
          if (m.ddl) this.db.exec(m.ddl);
          for (const [table, decls] of [...(m.legacyColumns ?? []), ...(m.columns ?? [])]) ensureColumns(this.db, table, decls);
          if (m.fill) await m.fill(this.c);
          this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, new Date().toISOString());
        }
        this.db.exec('COMMIT');
      } catch (e) {
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  /**
   * 읽기 전용(options.readOnly)도 같은 차례와 쓰기 잠금 안에서 읽는다. tx 가 쓰기만 거절한다. 작업의 버전 표시는 쓰기 잠금을 쥔 뒤에 읽으므로
   * 두 프로세스가 한 파일을 써도 맞다(draft_core_cache.md 3.7절). 같은 컴퓨터 안이라 따로 읽어도 마이크로초다.
   */
  transaction<T>(documentId: string, work: (tx: DocTx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return this.run(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      let tx: SqlDocTx | undefined;
      let out: T;
      try {
        tx = new SqlDocTx(this.c, documentId, options.readOnly === true, { mark: await readMark(this.c, documentId), cache: this.cache });
        await tx.begin();
        out = await work(tx);
        tx.end();
        this.db.exec('COMMIT');
      } catch (e) {
        tx?.end();
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        throw e;
      }
      // COMMIT 이 성공한 뒤에만 캐시에 넣는다. 저장 호출이 차례대로 하나씩 돌므로 넣는 차례가 commit 의 차례와 같다
      tx.committed();
      return out;
    });
  }

  listDocuments(): Promise<DocumentRow[]> {
    return this.run(() => listDocuments(this.c));
  }

  trashedDocuments(): Promise<DocumentRow[]> {
    return this.run(() => trashedDocuments(this.c));
  }

  removedDocuments(): Promise<DocumentRow[]> {
    return this.run(() => removedDocuments(this.c));
  }

  documentCount(): Promise<number> {
    return this.run(() => documentCount(this.c));
  }

  ensureParticipants(rows: ParticipantRow[]): Promise<ParticipantRow[]> {
    return this.run(() => this.immediate(() => insertParticipants(this.c, rows)));
  }

  participants(): Promise<ParticipantRow[]> {
    return this.run(() => participants(this.c));
  }

  participant(id: string): Promise<ParticipantRow | null> {
    return this.run(() => participant(this.c, id));
  }

  insertKey(hash: string, participant: string, createdAt: string): Promise<void> {
    return this.run(() => insertKey(this.c, hash, participant, createdAt));
  }

  findKey(hash: string): Promise<{ participant: string; revokedAt: string | null } | null> {
    return this.run(() => findKey(this.c, hash));
  }

  revokeKey(hash: string, at: string): Promise<void> {
    return this.run(() => revokeKey(this.c, hash, at));
  }

  revokeKeysOf(participant: string, at: string): Promise<number> {
    return this.run(() => revokeKeysOf(this.c, participant, at));
  }

  keyedParticipants(): Promise<string[]> {
    return this.run(() => keyedParticipants(this.c));
  }

  workAccessRows(): Promise<Array<{ document: string; participant: string }>> {
    return this.run(() => workAccessRows(this.c));
  }

  storagePlugins(): Promise<StoragePluginRow[]> {
    return this.run(() => storagePlugins(this.c));
  }

  screenPlugins(): Promise<string[]> {
    return this.run(() => screenPlugins(this.c));
  }

  lastChangedAt(): Promise<Record<string, string>> {
    return this.run(() => lastChangedAt(this.c));
  }

  close(): Promise<void> {
    return this.run(() => {
      this.db.close();
      this.large.close();
    });
  }

  // 큰 파일의 원본(large-files.ts). 넣기와 읽기는 파일만 다루므로 차례를 기다리지 않는다. 같은 이름은 같은 바이트이고 이름 바꾸기로 한 번에
  // 생긴다. 지우기는 파일 표를 읽으므로 차례 안에서 한다
  putLargeFile(_work: string, digest: string, mediaType: string, file: string): Promise<void> {
    return this.large.put(digest, mediaType, file);
  }

  async readLargeFile(_work: string, digest: string): Promise<{ bytes: number; stream: Readable } | null> {
    return this.large.open(digest);
  }

  async hasLargeFile(_work: string, digest: string): Promise<boolean> {
    return this.large.has(digest);
  }

  deleteLargeFile(_work: string, digest: string): Promise<boolean> {
    return this.run(async () => {
      if (await largeFileInUse(this.c, digest)) return false;
      this.large.remove(digest);
      return true;
    });
  }

  async largeFileStats(): Promise<{ files: number; bytes: number }> {
    return this.large.stats();
  }

  largeFileRows(): Promise<Array<{ digest: string; mediaType: string; bytes: number }>> {
    return this.run(() => largeFileRows(this.c));
  }

  // 표 옮기기(aic copy-db). 코어의 요청은 쓰지 않는다.
  schemaVersion(): Promise<number> {
    return this.run(() => appliedVersion(this.db));
  }

  tables(): Promise<Array<{ name: string; columns: string[] }>> {
    return this.run(() => this.tableList());
  }

  tableRowCounts(): Promise<Array<{ table: string; rows: number }>> {
    return this.run(() => tableRowCounts(this.c));
  }

  /** 읽기 transaction 하나로 읽으므로 모든 표가 한 시점의 상태다. */
  exportTables(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    return this.run(async () => {
      this.db.exec('BEGIN');
      try {
        await this.exportRows(each);
        this.db.exec('COMMIT');
      } catch (e) {
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  importTables(fill: (target: TableSet) => Promise<void>): Promise<void> {
    return this.run(() =>
      this.immediate(async () => {
        const tables = this.tableList();
        const filled = tables.flatMap((t) => {
          const n = (this.db.prepare(`SELECT count(*) AS n FROM ${t.name}`).get() as { n: number }).n;
          return n > 0 ? [`${t.name} ${counted(n, 'row')}`] : [];
        });
        if (filled.length > 0) throw new Error(`The destination is not empty (${filled.join(', ')}). Copying is only into an empty DB`);
        const columns = new Map(tables.map((t) => [t.name, t.columns]));
        await fill({
          put: async (batch) => {
            if (columns.get(batch.table)?.join() !== batch.columns.join()) throw new Error(`The columns of table ${batch.table} differ from the destination`);
            const insert = this.db.prepare(`INSERT INTO ${batch.table} (${batch.columns.join(', ')}) VALUES (${batch.columns.map(() => '?').join(', ')})`);
            for (const row of batch.rows) insert.run(...row);
          },
          read: (each) => this.exportRows(each),
        });
      }).then(() => this.cache?.clear()),
    );
  }

  /** 쓰기 잠금을 쥐고 한 transaction 으로 더한다. 표에 줄이 있어도 된다. */
  appendTables<T>(work: (target: TableAppend) => Promise<T>): Promise<T> {
    return this.run(async () => {
      const out = await this.immediate(async () => {
        const columns = new Map(this.tableList().map((t) => [t.name, t.columns]));
        return work({
          select: (table, cols, where) => selectRows(this.c, table, cols, where),
          put: async (batch) => {
            if (columns.get(batch.table)?.join() !== batch.columns.join()) throw new Error(`The columns of table ${batch.table} differ from this storage`);
            const insert = this.db.prepare(`INSERT INTO ${batch.table} (${batch.columns.join(', ')}) VALUES (${batch.columns.map(() => '?').join(', ')})`);
            for (const row of batch.rows) insert.run(...row);
          },
          notePlugin: (plugin, version, place) => notePlugin(this.c, plugin, version, new Date().toISOString(), place ?? null),
        });
      });
      // 더한 작업은 새 id 라 캐시와 겹치지 않지만, 저장소를 통째로 바꾸는 일이므로 캐시를 비운다. 다음 저장 작업이 새로 읽는다
      this.cache?.clear();
      return out;
    });
  }

  /** 알려진 표와 그 칸(이름 차례). schema_migrations 는 빼고, 칸은 이름 차례다. */
  private tableList(): Array<{ name: string; columns: string[] }> {
    return TABLES.map((name) => {
      const columns = (this.db.prepare(`PRAGMA table_info(${identifier(name)})`).all() as Array<{ name: string }>).map((c) => identifier(c.name)).sort();
      if (columns.length === 0) throw new Error(`Table ${name} does not exist`);
      return { name, columns };
    });
  }

  /** 모든 표를 rowid 차례(넣은 차례)로 묶음마다 내준다. 넣은 차례로 읽는 표(ROW_ORDER_TABLES)도 이 차례를 지킨다. 열린 transaction 안에서 부른다. */
  private async exportRows(each: (batch: TableBatch) => Promise<void>): Promise<void> {
    for (const t of this.tableList()) {
      const page = this.db.prepare(`SELECT rowid, ${t.columns.join(', ')} FROM ${t.name} WHERE rowid > ? ORDER BY rowid LIMIT ${BATCH}`).raw();
      let after = Number.MIN_SAFE_INTEGER;
      for (;;) {
        const rows = page.all(after) as unknown[][];
        if (rows.length === 0) break;
        after = rows[rows.length - 1][0] as number;
        await each({ table: t.name, columns: t.columns, rows: rows.map((r) => r.slice(1)) });
        if (rows.length < BATCH) break;
      }
    }
  }
}
