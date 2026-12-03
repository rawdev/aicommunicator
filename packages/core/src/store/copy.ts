// 저장소를 통째로 옮긴다(032 2.3절, aic copy-db). 예: 지금의 SQLite 파일을 PostgreSQL 로. 옮길 곳이 비어 있을 때만 하고, 한
// transaction 으로 넣은 뒤 같은 transaction 안에서 다시 읽어 표마다 줄 수와 바이트의 sha256 이 같은지 본다. 다르면 넣은 것을 모두 버린다.
// 코어를 켜지 않고 쓴다. 비밀(DSN 의 비밀번호, 연결의 인증 정보)은 DB 에 없으므로 옮길 것도 없다(032 2.2절).
// aic copy-db 는 큰 파일의 원본(history 밖의 보관소, 032 37절)도 옮긴다(copyDatabase, rawdev 2026-11-25 "옮기게 하기"). 원본을 먼저 옮기고
// 표를 그다음에 옮긴다. 표는 한 transaction 이라 실패하면 모두 버려지지만 원본은 하나씩 넣으므로, 원본을 먼저 넣으면 어디서 실패해도 옮긴 곳의
// 표가 비어 있어 같은 명령을 다시 부를 수 있고, 이미 넣은 원본은 sha256 이 맞으면 그대로 두어 다시 넣지 않는다. 그 전에 옮길 곳이 비어
// 있는지와 스키마를 먼저 본다(checkCopy). 원본을 수 GB 옮긴 뒤에 그 까닭으로 끝나지 않게 하려는 것이다.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ROW_ORDER_TABLES } from './sql.ts';
import type { Storage, TableBatch } from './store.ts';
import { counted } from '../plural.ts';

export interface TableCopy {
  table: string;
  rows: number;
  /** 표의 줄을 칸 이름 차례로 늘어놓은 바이트의 sha256. 넣은 차례로 읽는 표는 그 차례까지 든다. */
  sha256: string;
}

/**
 * 표 하나의 줄 수와 내용의 지문. 값마다 형식과 바이트 길이를 앞에 붙여 이어 쓰므로 글과 바이트가 한 바이트라도 다르면 지문이 다르다.
 * 넣은 차례로 읽는 표는 줄의 차례까지 견주고, 다른 표는 두 DB 가 돌려주는 차례가 다를 수 있어 줄의 지문을 정렬해 견준다.
 */
export class TableDigest {
  rows = 0;
  private readonly rowDigests: string[] = [];

  constructor(
    readonly table: string,
    readonly columns: string[],
    private readonly ordered: boolean,
  ) {}

  add(batch: TableBatch): void {
    if (batch.columns.join() !== this.columns.join()) throw new Error(`The columns of table ${this.table} differ between the two DBs`);
    for (const row of batch.rows) {
      const h = createHash('sha256');
      for (const v of row) encode(h, v, this.table);
      this.rowDigests.push(h.digest('hex'));
      this.rows += 1;
    }
  }

  digest(): string {
    const list = this.ordered ? this.rowDigests : [...this.rowDigests].sort();
    return createHash('sha256').update(`${this.table}\n${this.columns.join(',')}\n${list.join('\n')}`, 'utf8').digest('hex');
  }
}

function encode(h: ReturnType<typeof createHash>, v: unknown, table: string): void {
  if (v === null || v === undefined) h.update('n;');
  else if (typeof v === 'string') {
    const bytes = Buffer.from(v, 'utf8');
    h.update(`s${bytes.length}:`).update(bytes);
  } else if (typeof v === 'number' || typeof v === 'bigint') h.update(`i${String(v)};`);
  else if (v instanceof Uint8Array) h.update(`b${v.length}:`).update(v);
  else throw new Error(`Table ${table} has a value that is not text, number or bytes (${typeof v})`);
}

/**
 * 옮기기 전에 거절할 것을 본다. 두 저장소의 스키마 버전과 표, 칸이 같아야 하고 to 의 표에 줄이 하나도 없어야 한다. 옮길 것의 표 목록을
 * 돌려준다. 아무것도 쓰지 않는다. 표를 옮기는 transaction 안의 검사(importTables)는 따로 그대로이므로, 이 검사와 표 옮기기 사이에 누가 줄을
 * 넣어도 그 검사가 거절한다.
 */
export async function checkCopy(from: Storage, to: Storage): Promise<Array<{ name: string; columns: string[] }>> {
  const [fromVersion, toVersion] = [await from.schemaVersion(), await to.schemaVersion()];
  if (fromVersion !== toVersion) throw new Error(`The schema versions of the two DBs differ (source ${fromVersion}, destination ${toVersion}). Open both with the same version of aic`);
  const source = await from.tables();
  const target = new Map((await to.tables()).map((t) => [t.name, t.columns]));
  for (const t of source) {
    if (target.get(t.name)?.join() !== t.columns.join()) throw new Error(`The columns of table ${t.name} differ between the two DBs`);
  }
  if (target.size !== source.length) throw new Error('The table lists of the two DBs differ');
  // importTables 의 거절과 같은 글이다
  const filled = (await to.tableRowCounts()).filter((t) => t.rows > 0).map((t) => `${t.table} ${counted(t.rows, 'row')}`);
  if (filled.length > 0) throw new Error(`The destination is not empty (${filled.join(', ')}). Copying is only into an empty DB`);
  return source;
}

/**
 * from 의 모든 표를 빈 to 로 옮기고 표마다 줄 수와 지문을 돌려준다. 두 저장소의 스키마 버전과 표, 칸이 같아야 한다. to 에 줄이 하나라도
 * 있으면 아무것도 하지 않고 거절한다. 넣은 뒤 다시 읽은 것이 다르면 넣은 것을 모두 버리고 던진다. skip 의 표는 옮기지 않고 비워 둔다
 * (전체 내보내기는 접속 키의 해시를 넣지 않는다, transfer.ts). 큰 파일의 원본은 옮기지 않는다(copyDatabase 가 함께 옮긴다). filter 는 묶음마다
 * 넣을 줄만 남긴다(전체 내보내기가 비밀 파일의 줄과 바이트를 뺀다). 지문은 남긴 줄로 낸다.
 */
export async function copyStorage(from: Storage, to: Storage, opts: { skip?: string[]; filter?: (batch: TableBatch) => TableBatch } = {}): Promise<TableCopy[]> {
  const skip = new Set(opts.skip ?? []);
  const source = await checkCopy(from, to);
  const digests = () => new Map(source.map((t) => [t.name, new TableDigest(t.name, t.columns, (ROW_ORDER_TABLES as readonly string[]).includes(t.name))]));
  const want = digests();
  const got = digests();
  const add = (into: Map<string, TableDigest>, batch: TableBatch) => {
    const d = into.get(batch.table);
    if (!d) throw new Error(`An unknown table ${batch.table} came`);
    d.add(batch);
  };
  await to.importTables(async (target) => {
    // 옮길 것은 한 시점의 상태로 읽으므로, 그 읽기에서 낸 지문이 곧 옮길 것의 지문이다.
    await from.exportTables(async (read) => {
      if (skip.has(read.table)) return;
      const batch = opts.filter ? opts.filter(read) : read;
      add(want, batch);
      await target.put(batch);
    });
    await target.read(async (batch) => add(got, batch));
    const differ = [...want.values()].filter((d) => {
      const other = got.get(d.table)!;
      return other.rows !== d.rows || other.digest() !== d.digest();
    });
    if (differ.length > 0) {
      throw new Error(`What was read back after copying differs from the source (${differ.map((d) => `${d.table} ${counted(d.rows, 'row')}, read back ${counted(got.get(d.table)!.rows, 'row')}`).join('; ')}). Everything added was discarded`);
    }
  });
  return [...want.values()].filter((d) => !skip.has(d.table)).map((d) => ({ table: d.table, rows: d.rows, sha256: d.digest() }));
}

/** 옮긴 큰 파일의 원본. */
export interface LargeFilesCopy {
  /** 옮긴 원본의 수(digest 마다 하나)와 옮긴 바이트 합. */
  files: number;
  bytes: number;
  /** 줄은 원본이 있다고 하는데(original_removed_at 이 빈 값) 옮길 것의 보관소에 원본이 없어 옮기지 못한 수. 실패가 아니다. */
  missing: number;
}

/** 원본의 앞 12자. 글에 digest 를 적을 때 쓴다. */
const short = (digest: string) => digest.slice(0, 12);

/**
 * 흘려 읽던 것을 닫고 닫힐 때까지 기다린다. 원본(SQLite 의 파일)이 열린 채 남지 않게 한다. Windows 에서는 열린 파일을 지우면 닫힐 때까지 폴더
 * 목록에 남으므로, 지우거나 다시 넣기 전에 닫힌 것을 확인한다.
 */
async function discard(stream: Readable): Promise<void> {
  if (stream.closed) return;
  const closed = once(stream, 'close').catch(() => undefined);
  stream.destroy();
  await closed;
}

/** to 에 있는 원본을 끝까지 흘려 읽어 낸 sha256. 없으면 null 이다. 메모리에는 한 조각씩만 든다. */
async function storedSha256(to: Storage, digest: string): Promise<string | null> {
  const opened = await to.readLargeFile('', digest);
  if (!opened) return null;
  const hash = createHash('sha256');
  try {
    for await (const chunk of opened.stream) hash.update(chunk as Buffer);
  } finally {
    await discard(opened.stream);
  }
  return hash.digest('hex');
}

/**
 * 큰 파일의 원본 하나를 from 에서 to 로 옮기고 옮긴 바이트 수를 돌려준다. 흘려 읽으며 sha256 과 바이트 수를 내어 임시 파일 file 에 쓰고(원본
 * 하나가 1GB 까지라 메모리에 올리지 않는다), sha256 이 digest 와 같을 때만 to 에 넣는다. putLargeFile 은 같은 이름이 이미 있으면 아무것도
 * 하지 않으므로, to 에 이미 있던 원본은 끝까지 읽어 sha256 을 본다. 같으면(앞서 실패한 옮기기가 넣은 것) 다시 넣지 않고, 다르면 이름과 내용이
 * 다른 깨진 원본이므로 지우고 새로 넣는다(to 의 표는 비어 있어 아무 줄도 그것을 가리키지 않는다). 새로 넣는 원본은 두 저장소의 putLargeFile 이
 * 쓰면서 sha256 을 보므로 다시 읽지 않는다. 넣은 뒤 to 가 돌려주는 바이트 수가 옮긴 바이트 수와 다르면 그 원본을 to 에서 지우고 던진다. 임시
 * 파일은 끝나면 지운다.
 */
async function copyLargeFile(from: Storage, to: Storage, row: { digest: string; mediaType: string }, file: string): Promise<number> {
  const opened = await from.readLargeFile('', row.digest);
  if (!opened) throw new Error(`The large file original ${short(row.digest)} of the source disappeared while copying. The tables were not copied. Try again`);
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    await pipeline(
      opened.stream,
      new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          bytes += chunk.length;
          cb(null, chunk);
        },
      }),
      fs.createWriteStream(file, { flags: 'wx' }),
    );
    if (hash.digest('hex') !== row.digest) {
      throw new Error(
        `The bytes of the large file original ${short(row.digest)} of the source differ from its name (sha256). It was not put in the destination and the tables were not copied. Fix the original in the source, then try again`,
      );
    }
    const kept = (await to.hasLargeFile('', row.digest)) ? await storedSha256(to, row.digest) : null;
    if (kept !== row.digest) {
      if (kept !== null && !(await to.deleteLargeFile('', row.digest).catch(() => false))) {
        throw new Error(`The bytes of the large file original ${short(row.digest)} already in the destination differ from its name (sha256), and it could not be deleted. The tables were not copied. Delete that original in the destination, then try again`);
      }
      await to.putLargeFile('', row.digest, row.mediaType, file);
    }
  } finally {
    fs.rmSync(file, { force: true });
  }
  const stored = await to.readLargeFile('', row.digest);
  if (stored) await discard(stored.stream);
  if (stored?.bytes !== bytes) {
    // 옮길 곳의 표는 아직 비어 있으므로 deleteLargeFile 이 지운다
    const removed = await to.deleteLargeFile('', row.digest).catch(() => false);
    throw new Error(
      `The large file original ${short(row.digest)} in the destination is ${stored?.bytes ?? 0} bytes, different from the copied byte count (${bytes}). ${removed ? 'That original was deleted from the destination and' : 'That original could not be deleted from the destination and'} the tables were not copied. Try again`,
    );
  }
  return bytes;
}

/**
 * from 의 큰 파일 원본을 to 의 보관소에 옮긴다. 옮기는 것은 원본을 지우지 않은 큰 파일 줄(Storage.largeFileRows)의 digest 마다 하나이고,
 * 줄이 없는 원본과 원본을 지운 줄은 옮기지 않는다. 줄은 원본이 있다고 하는데 from 에 원본이 없으면 건너뛰고 수를 돌려준다. 옮길 원본이 하나라도
 * 있으면 시작하기 전에 onStart 에 수와 바이트 합(줄에 적힌 것)을 준다. 하나씩 옮기고, 하나라도 실패하면 던진다. 그때 이미 옮긴 원본은 to 에
 * 남는다(다시 부르면 sha256 을 확인해 그대로 둔다). tmpDir 는 임시 폴더를 만들 곳이다(빼면 이 컴퓨터의 임시 폴더).
 */
export async function copyLargeFiles(from: Storage, to: Storage, opts: { onStart?: (files: number, bytes: number) => void; tmpDir?: string } = {}): Promise<LargeFilesCopy> {
  const rows = await from.largeFileRows();
  const present: typeof rows = [];
  for (const r of rows) if (await from.hasLargeFile('', r.digest)) present.push(r);
  const out: LargeFilesCopy = { files: 0, bytes: 0, missing: rows.length - present.length };
  if (present.length === 0) return out;
  opts.onStart?.(present.length, present.reduce((n, r) => n + r.bytes, 0));
  const dir = fs.mkdtempSync(path.join(opts.tmpDir ?? os.tmpdir(), 'aic-copy-db-'));
  try {
    for (const r of present) {
      out.bytes += await copyLargeFile(from, to, r, path.join(dir, `${r.digest}.part`));
      out.files += 1;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

/** aic copy-db 가 옮긴 것. */
export interface DatabaseCopy {
  tables: TableCopy[];
  originals: LargeFilesCopy;
}

/**
 * aic copy-db 의 일 전체(032 2.3절, 37절). 먼저 거절할 것을 보고(checkCopy), 큰 파일의 원본을 옮긴 뒤(copyLargeFiles), 표를 한 transaction 으로
 * 옮긴다(copyStorage). 원본을 옮기다 실패하면 표는 옮기지 않으므로 to 의 표는 비어 있고, 같은 일을 다시 부를 수 있다.
 */
export async function copyDatabase(from: Storage, to: Storage, opts: { onOriginals?: (files: number, bytes: number) => void; tmpDir?: string } = {}): Promise<DatabaseCopy> {
  await checkCopy(from, to);
  const originals = await copyLargeFiles(from, to, { onStart: opts.onOriginals, tmpDir: opts.tmpDir });
  const tables = await copyStorage(from, to);
  return { tables, originals };
}
