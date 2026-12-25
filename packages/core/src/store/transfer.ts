// 저장소 전체 내보내기와 가져오기(032 2.3절 6번, aic export, aic import, 화면의 [전체 내보내기], [전체 가져오기]). 주고받는 파일은 보통의
// AIC SQLite DB 하나다. 내보내기는 저장소 옮기기(copy.ts)로 빈 SQLite 파일에 모든 표를 옮기고 다시 읽어 확인한다. 접속 키의 해시는 그
// 데이터 폴더의 것이므로 넣지 않는다. 가져오기는 파일의 모든 작업을 이미 작업이 있는 저장소에 더한다. 작업 id 가 겹치면 새 id 를 주고,
// 같은 이름의 작업이 있으면 이름 뒤에 " (imported)" 를 붙이며(옛 코어는 " (가져옴)"), 참여자는 같은 id 와 같은 종류면 그대로 쓰고 없으면 더한다. blob 은 내용의
// 지문이 이름이므로 이미 있으면 다시 넣지 않는다. 한 transaction 으로 넣고 같은 transaction 안에서 다시 읽어 줄 수와 바이트를 견주며,
// 다르면 넣은 것을 모두 버린다. 가져온 작업에는 가져온 때(documents.imported_at)를 적는다. 그 내용은 다른 사람이 썼으므로 AI 가 읽을 때마다
// 그렇다고 알린다(mcp.ts). 파일에 적힌 값은 믿지 않고 가져오는 쪽이 늘 새로 적는다.
//
// 휴지통(trash/trash.ts)의 줄. 전체 내보내기는 저장소 옮기기와 같이 모든 줄을 그대로 담으므로 휴지통의 작업과 영구 삭제한 작업의 줄(제목이 빈 줄)도
// 든다. 가져오기는 영구 삭제한 작업의 줄을 넣지 않고(데이터가 없는 줄이라 가져올 작업이 아니다), 휴지통의 작업은 휴지통 밖의 작업으로 넣는다(가져오는
// 사람이 고른 작업이라 목록에 나와야 한다). 작업 하나 내보내기는 영구 삭제한 작업을 거절한다. 가져온 작업의 id 는 이 저장소의 모든 documents 줄과
// 겹치지 않게 고르므로 영구 삭제한 작업의 id 를 받지 않는다.
//
// 작업 하나 내보내기(exportWork, 032 35절, aic export <작업 id>, 화면의 작업 내보내기)는 같은 모양의 파일에 작업 하나만 담는다. 그 작업의
// 줄과, 그 줄이 지문으로 가리키는 blob(결과물, 플러그인의 출력, 메모의 그림, 재료 글, 외부 연결의 기록)과, 그 작업이 쓰는 플러그인의
// 목록과, 그 작업의 줄에 나오는 참여자가 든다. 다른 컴퓨터로 옮길 때와 다른 사람에게 줄 때 쓴다. 가져오기는 전체 가져오기와 같은 importStorage 다. 더 낮은 스키마 버전의 파일은 사본을 올려서 가져오고, 더 높은 버전은 거절한다.
//
// 화면의 작업 내보내기는 그 파일을 zip 묶음에 안내 파일과 결과물 파일과 함께 담는다(exportWorkBundle, bundle.ts, rawdev 2026-11-25).
// 가져오기는 파일의 첫 바이트로 종류를 가려 zip 이면 그 안의 work.sqlite 만 임시 파일에 풀어 같은 가져오기를 한다.
//
// 작업 폴더의 파일(work-folder.md 10절)은 SQLite 파일에 들지 않는다. 묶음에는 사람이 고르면 folder/ 로 넣고(그 작업이 기록한 파일과 폴더에 쓴 결과
// 파일만), 가져오기는 묶음에 folder/ 가 있으면 가져온 작업이 기록한 경로의 항목만 새 작업의 기본 폴더에 풀어 그 폴더를 정한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareVersions } from '../../../manifest/src/index.ts';
import { readStoredPlace, storedPlaceText } from '../registry/place.ts';
import type { Readable } from 'node:stream';
import { jsonMergeText, MAX_MERGED_HTML_BYTES, mergeCounts, mergedBytes, mergedStream, type MergeSource } from '../files/merge.ts';
import {
  BUNDLE_FOLDER,
  BUNDLE_GUIDE,
  BUNDLE_HANDOFF,
  BUNDLE_LIMITS,
  BUNDLE_ORIGINALS,
  BUNDLE_OUTPUTS,
  BUNDLE_SQLITE,
  BundleError,
  bundleGuide,
  extensionFor,
  extractFolderEntries,
  extractOriginals,
  extractWorkSqlite,
  fileKind,
  indexZip,
  listFolderEntries,
  safeOutputName,
  writeZip,
  type BundleLimits,
  type ExtractedOriginal,
  type FolderPick,
  type ZipInput,
  type ZipStreamInput,
} from './bundle.ts';
import { copyStorage, TableDigest, type TableCopy } from './copy.ts';
import { largeFileExtension } from './large-files.ts';
import { ROW_ORDER_TABLES } from './sql.ts';
import { currentPlugin, openStorage, RENAMED_PLUGINS, storedPluginIds, type OutputFileAsset, type Storage, type TableAppend, type TableBatch } from './store.ts';
import { MARKER_FILE, portablePathProblem, secretName, secretPathProblem } from '../files/folder.ts';
import { counted } from '../plural.ts';

/**
 * 내보내기에 넣지 않는 표. 접속 키의 해시는 그 데이터 폴더의 keys.json 과 짝이다. 작업 폴더(work_folders)는 경로에 사람의 폴더 이름이 들어 있고
 * 그 컴퓨터의 것이라 어떤 내보내기에도 넣지 않는다(work-folder.md 4절 4번). 가져오기도 받지 않는다(NOT_IMPORTED). 작업마다 들어올 수 있는 원격
 * 참여자(work_access)는 그 코어가 낸 remote-<n> 을 가리키므로 넣지 않는다. 받는 코어의 같은 번호는 다른 사람이다(cursor.md 13절 10번).
 */
const NOT_EXPORTED = ['access_keys', 'work_folders', 'work_access'];
/**
 * 파일에 있어도 가져오지 않는 표. 손으로 만든 파일이 작업 폴더를 이 컴퓨터의 아무 곳(키가 있는 폴더 같은 곳)으로 정하지 못하게 한다. 손으로 넣은
 * work_access 줄이 이 코어의 원격 참여자를 가져온 작업에 들이지 못하게 한다(가져온 작업은 사람이 작업마다 다시 켠다).
 */
const NOT_IMPORTED = ['work_folders', 'work_access'];

/** 표의 줄 하나가 비밀 파일의 파일 줄인가(work-folder.md 7절). 폴더의 파일은 경로 전체를, DB 의 파일은 이름을 본다. 어떤 내보내기에도 넣지 않는다. */
function secretFileRow(columns: string[], row: unknown[]): boolean {
  const at = (name: string) => columns.indexOf(name);
  const p = at('path') >= 0 ? row[at('path')] : null;
  if (row[at('location')] === 'folder' && typeof p === 'string') return secretPathProblem(p) !== null;
  return typeof row[at('file_name')] === 'string' && secretName(row[at('file_name')] as string);
}

/**
 * 비밀 파일 줄과 그 줄만 가리키는 blob(원본과 줄인 모양)의 digest. 다른 줄도 가리키는 blob 은 남긴다(같은 바이트를 다른 이름으로 넣은 것).
 * 저장소 전체 내보내기가 쓴다.
 */
async function secretBlobs(from: Storage): Promise<Set<string>> {
  const rows = await from.appendTables((s) => s.select('files', ['location', 'path', 'file_name', 'digest', 'reduced']));
  const columns = ['location', 'path', 'file_name', 'digest', 'reduced'];
  const secret = new Set<string>();
  const kept = new Set<string>();
  for (const r of rows) {
    const into = secretFileRow(columns, r) ? secret : kept;
    for (const d of [r[3], r[4]]) if (typeof d === 'string') into.add(d);
  }
  for (const d of kept) secret.delete(d);
  return secret;
}
/** 가져오기가 따로 다루는 표. 작업에 매이지 않고 저장소 전체가 함께 쓴다. */
const SHARED = ['participants', 'access_keys', 'blobs', 'storage_plugins'];
/**
 * 이름이 겹칠 때 붙이는 말. 두 번째부터는 번호를 붙인다. 새로 가져오는 작업부터 영어로 쓴다(999 4.2절, rawdev 2026-11-30). 옛 코어가 붙인
 * " (가져옴)" 은 이미 저장된 이름이라 그대로 두고, 이 표시를 알아보는 코드는 없다(겹치는지는 이름 전체로만 본다).
 */
const IMPORTED_MARK = 'imported';

export interface ExportResult {
  file: string;
  /** 파일에 든 작업의 수. 영구 삭제한 작업의 줄(id 만 남은 것)은 세지 않는다. */
  works: number;
  tables: TableCopy[];
  /** 파일에 넣지 않은 큰 파일 원본의 수와 바이트 합(SQLite 의 large-files 폴더, PostgreSQL 의 large_files 표). */
  largeOriginals: { files: number; bytes: number };
  /** 파일에 들지 않은 작업 폴더의 파일 수(work-folder.md 10절 3번). 폴더의 파일 줄과 폴더에 쓴 결과 파일이고, 비밀 파일은 세지 않는다. */
  folderFiles: number;
}

/** 작업 폴더의 기록 하나(work-folder.md 10절). 폴더의 파일 줄(kind file)이거나 폴더에 쓴 결과 파일(kind output)이다. document 는 저장소 안의 작업 id 다. */
export interface FolderRecord {
  document: string;
  kind: 'file' | 'output';
  id: string;
  path: string;
  digest: string;
  bytes: number;
}

/**
 * 작업 폴더의 기록(파일 줄과 결과 파일). 비밀 파일의 경로는 넣지 않는다(work-folder.md 7절). 결과 파일은 작업과 경로마다 가장 나중의 것만이다. 같은
 * 경로에 다시 저장해 코어가 덮어쓴 앞의 것은 폴더에 없기 때문이다(files.ts 의 latestFolderOutputs 와 같다).
 */
function folderRecordsOf(files: Array<Record<string, unknown>>, outputs: Array<Record<string, unknown>>): FolderRecord[] {
  const out: FolderRecord[] = [];
  for (const r of files) {
    if (r.location !== 'folder' || typeof r.path !== 'string' || secretPathProblem(r.path)) continue;
    out.push({ document: String(r.document), kind: 'file', id: String(r.id), path: r.path, digest: String(r.digest), bytes: Number(r.bytes) });
  }
  const seen = new Set<string>();
  for (const o of [...outputs].sort((a, b) => byTime(b, a))) {
    if (typeof o.path !== 'string' || secretPathProblem(o.path)) continue;
    const key = `${String(o.document)}\u0000${o.path.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ document: String(o.document), kind: 'output', id: String(o.id), path: o.path, digest: String(o.digest), bytes: Number(o.bytes) });
  }
  return out;
}

/** 작업 폴더의 기록 수. 같은 작업의 같은 경로는 하나로 친다(보관 작업은 원래 작업의 폴더를 쓰지만 기록은 작업마다다). */
function folderRecordCount(records: FolderRecord[]): number {
  return new Set(records.map((r) => `${r.document}\u0000${r.path.toLowerCase()}`)).size;
}

/**
 * from 의 모든 작업을 새 SQLite 파일 file 로 내보낸다. 파일이 이미 있으면 덮어쓰지 않고 거절한다. 옮긴 뒤 다시 읽어 표마다 줄 수와
 * 바이트가 같은지 copy.ts 가 확인한다. 실패하면 만들던 파일을 지운다. 큰 파일의 원본(history 밖의 보관소)은 넣지 않고 그 수를 돌려준다.
 */
export async function exportStorage(from: Storage, file: string): Promise<ExportResult> {
  if (fs.existsSync(file)) throw new TransferError('INVALID_INPUT', `${file} already exists. It is not overwritten`);
  let tables: TableCopy[];
  // 작업 폴더의 파일은 이 파일에 들지 않는다. 그 수를 알린다(work-folder.md 10절 3번)
  const folderFiles = await from.appendTables(async (s) => {
    const read = async (table: string, columns: string[]) => (await s.select(table, columns)).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
    return folderRecordCount(folderRecordsOf(await read('files', ['document', 'id', 'location', 'path', 'digest', 'bytes']), await read('outputs', ['document', 'id', 'path', 'digest', 'bytes', 'created_at'])));
  });
  try {
    // 비밀 파일의 줄과 그 바이트는 넣지 않는다(work-folder.md 7절)
    const secret = await secretBlobs(from);
    const keep = (batch: TableBatch): TableBatch => {
      if (batch.table === 'files') return { ...batch, rows: batch.rows.filter((r) => !secretFileRow(batch.columns, r)) };
      if (batch.table === 'blobs' && secret.size) {
        const at = batch.columns.indexOf('digest');
        return { ...batch, rows: batch.rows.filter((r) => !secret.has(r[at] as string)) };
      }
      return batch;
    };
    const to = await openStorage(`sqlite:${file}`);
    try {
      tables = await copyStorage(from, to, { skip: NOT_EXPORTED, filter: keep });
    } finally {
      await to.close();
    }
  } catch (e) {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
    throw e;
  }
  const purged = (await from.removedDocuments()).filter((d) => d.purgedAt).length;
  return { file, works: (tables.find((t) => t.table === 'documents')?.rows ?? 0) - purged, tables, largeOriginals: await from.largeFileStats(), folderFiles };
}

/** 내보낸 작업 하나. */
export interface ExportWorkResult {
  file: string;
  id: string;
  title: string;
  /** 넣은 줄의 수(표마다). */
  rows: Record<string, number>;
  /** 함께 넣은 blob 의 수. */
  blobs: number;
  /** 이 작업이 쓰는 플러그인. */
  plugins: Array<{ plugin: string; version: string }>;
  /** 결과물이나 출력이 가리키지만 이 저장소에 내용이 없는 것. 보통은 비어 있다. */
  missing: string[];
  /** 이 작업의 큰 파일 가운데 원본이 있는 것의 수와 바이트 합. 작업 파일(work.sqlite)에는 들지 않는다. */
  largeOriginals: { files: number; bytes: number };
  /**
   * 이 작업의 큰 파일 가운데 줄은 원본이 있다고 하는데(original_removed_at 이 빈 값) 이 저장소의 보관소에 원본이 없는 것의 수(digest 마다
   * 하나). 원본 없이 옮긴 저장소에서 생긴다. 이런 파일은 묶음에 담지 못하고 받는 사람은 줄인 그림을 본다.
   */
  largeOriginalsMissing: number;
  /** 작업 파일(work.sqlite)에 들지 않은 작업 폴더의 파일 수(work-folder.md 10절 3번). 묶음에서는 folder/ 에 넣지 않은 수다. */
  folderFiles: number;
}

/**
 * 작업의 큰 파일 가운데 원본을 지우지 않은 것(digest 마다 하나). present 는 원본이 이 저장소에 있는 것이고, missing 은 줄은 원본이 있다고
 * 하는데 보관소에 없는 것의 수다.
 */
async function largeOriginalsOf(from: Storage, documentId: string, batches: TableBatch[]): Promise<{ present: Array<{ digest: string; mediaType: string; bytes: number }>; missing: number }> {
  const seen = new Map<string, { digest: string; mediaType: string; bytes: number } | null>();
  for (const r of rowsOf(batches, 'files')) {
    // 작업 폴더의 파일은 큰 원본 보관소를 쓰지 않는다
    if (r.location === 'folder') continue;
    if (Number(r.large) !== 1 || r.original_removed_at !== null || seen.has(r.digest as string)) continue;
    seen.set(r.digest as string, (await from.hasLargeFile(documentId, r.digest as string)) ? { digest: r.digest as string, mediaType: r.media_type as string, bytes: Number(r.bytes) } : null);
  }
  const present = [...seen.values()].filter((v) => v !== null);
  return { present, missing: seen.size - present.length };
}

/** blob 의 이름(내용의 sha256)으로 보이는 글. */
const DIGEST = /[0-9a-f]{64}/g;
/** 결과물의 내용을 지문으로 가리키는 칸. 내보낸 뒤 이 칸의 값이 모두 파일에 들었는지 본다. */
const RESULT_BLOBS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['artifacts', 'digest'],
  ['outputs', 'digest'],
  ['generations', 'material'],
];

/**
 * from 의 작업 documentId 하나를 새 SQLite 파일 file 로 내보낸다. 파일이 이미 있으면 덮어쓰지 않고 거절한다. blob 표에는 작업 칸이 없고
 * 작업의 줄이 지문으로만 가리키므로(결과물, 출력, 메모의 그림, 외부 연결의 기록, JSON 칸 안의 값), 작업의 모든 글 칸에서 지문으로 보이는
 * 값을 찾아 이 저장소의 blob 표에 있는 것을 모두 넣는다. 가리키는 칸이 늘어도 빠지지 않는다. 한 transaction 에서 읽어 한 시점의 상태다.
 * 넣은 뒤 다시 읽어 표마다 줄 수와 바이트가 같은지 보고, 실패하면 만들던 파일을 지운다.
 */
export async function exportWork(from: Storage, documentId: string, file: string): Promise<ExportWorkResult> {
  const { result, batches } = await writeWork(from, documentId, file);
  const large = await largeOriginalsOf(from, documentId, batches);
  return {
    ...result,
    largeOriginals: { files: large.present.length, bytes: large.present.reduce((n, l) => n + l.bytes, 0) },
    largeOriginalsMissing: large.missing,
    // 작업 폴더의 파일은 SQLite 파일 하나에 들지 않는다(work-folder.md 10절 3번)
    folderFiles: folderRecordCount(folderRecordsOf(rowsOf(batches, 'files'), rowsOf(batches, 'outputs'))),
  };
}

/**
 * exportWork 와 같다. 파일에 넣은 줄(batches)도 돌려준다. 묶음이 결과물 파일을 파일과 같은 시점의 줄에서 꺼낸다. also 는 함께 넣을 같은 저장소의
 * 작업이다(원래 작업과 함께 담는 보관 작업, 032 43.3절 4번). 이름(title)은 documentId 의 것이다.
 */
async function writeWork(
  from: Storage,
  documentId: string,
  file: string,
  also: string[] = [],
): Promise<{ result: Omit<ExportWorkResult, 'largeOriginals' | 'largeOriginalsMissing' | 'folderFiles'>; batches: TableBatch[] }> {
  if (fs.existsSync(file)) throw new TransferError('INVALID_INPUT', `${file} already exists. It is not overwritten`);
  const tables = await from.tables();
  const columnsOf = (name: string) => tables.find((t) => t.name === name)?.columns ?? [];
  const ids = [documentId, ...also.filter((id) => id !== documentId)];
  // 읽기만 하지만 여러 표를 한 시점의 상태로 읽어야 하므로 가져오기와 같은 transaction 을 쓴다
  const picked = await from.appendTables(async (source) => {
    const documents = await source.select('documents', columnsOf('documents'), { column: 'id', values: ids });
    const idAt = col(columnsOf('documents'), 'id');
    for (const id of ids) if (!documents.some((d) => d[idAt] === id)) throw new TransferError('INVALID_INPUT', `Work ${id} is not in this storage`);
    // 영구 삭제한 작업은 id 를 쥐려고 줄만 남았다. 내보낼 데이터가 없으므로 거절한다(trash/trash.ts)
    const purgedAt = columnsOf('documents').indexOf('purged_at');
    const purged = purgedAt < 0 ? undefined : documents.find((d) => d[purgedAt] !== null);
    if (purged) throw new TransferError('INVALID_INPUT', `Work ${String(purged[idAt])} was deleted permanently, so it is not exported`, 'purged', { document: purged[idAt] });
    const title = documents.find((d) => d[idAt] === documentId)![col(columnsOf('documents'), 'title')] as string;
    const pluginColumns = columnsOf('storage_plugins');
    const allPlugins = await source.select('storage_plugins', pluginColumns);
    const pluginAt = col(pluginColumns, 'plugin');
    const used = new Set<string>();
    const digests = new Set<string>();
    // 참여자도 그 작업의 줄에 나오는 것만 넣는다. 파일을 다른 사람에게 줄 수 있으므로 이 작업과 상관없는 참여자의 이름을 싣지 않는다.
    // 칸의 값이 그 id 이거나 JSON 칸 안에 그 id 가 글로 적힌 것을 찾는다
    const peopleColumns = columnsOf('participants');
    const allPeople = await source.select('participants', peopleColumns);
    const personAt = col(peopleColumns, 'id');
    const people = new Set<string>();
    const batches: TableBatch[] = [];
    for (const t of tables) {
      if (NOT_EXPORTED.includes(t.name) || t.name === 'blobs' || t.name === 'storage_plugins' || t.name === 'participants') continue;
      if (t.name === 'documents') {
        batches.push({ table: t.name, columns: t.columns, rows: documents });
        continue;
      }
      if (!t.columns.includes('document')) throw new Error(`Table ${t.name} has no work column, so it is unknown how to export it`);
      let rows = await source.select(t.name, t.columns, { column: 'document', values: ids });
      // 비밀 파일의 줄은 넣지 않는다. 그 줄의 digest 를 모으지 않으므로 그 바이트(원본, 줄인 모양)도 들지 않는다(work-folder.md 7절)
      if (t.name === 'files') rows = rows.filter((r) => !secretFileRow(t.columns, r));
      for (const row of rows) {
        for (const v of row) {
          if (typeof v !== 'string') continue;
          for (const d of v.match(DIGEST) ?? []) digests.add(d);
          for (const p of allPlugins) {
            const id = p[pluginAt] as string;
            // 가져온 옛 작업의 줄에는 옛 id 가 그대로 있고 목록에는 새 id 가 있다
            if (!used.has(id) && storedPluginIds(id).some((x) => v.includes(JSON.stringify(x)))) used.add(id);
          }
          for (const p of allPeople) {
            const id = p[personAt] as string;
            if (!people.has(id) && (v === id || v.includes(JSON.stringify(id)))) people.add(id);
          }
        }
      }
      batches.push({ table: t.name, columns: t.columns, rows });
    }
    // 작업의 줄에서 플러그인을 하나도 찾지 못하면 목록을 그대로 넣는다. 가져온 곳이 필요한 플러그인을 받지 못하는 것보다 낫다
    const plugins = used.size > 0 ? allPlugins.filter((p) => used.has(p[pluginAt] as string)) : allPlugins;
    batches.push({ table: 'storage_plugins', columns: pluginColumns, rows: plugins });
    // 참여자는 다른 줄보다 먼저 넣는다(줄들이 참여자를 가리킨다). 하나도 찾지 못하면 목록을 그대로 넣는다
    batches.unshift({ table: 'participants', columns: peopleColumns, rows: people.size > 0 ? allPeople.filter((p) => people.has(p[personAt] as string)) : allPeople });
    const blobColumns = columnsOf('blobs');
    const blobs = digests.size > 0 ? await source.select('blobs', blobColumns, { column: 'digest', values: [...digests] }) : [];
    batches.push({ table: 'blobs', columns: blobColumns, rows: blobs });
    return { title, batches };
  });

  const batchOf = (name: string) => picked.batches.find((b) => b.table === name)!;
  const have = new Set(batchOf('blobs').rows.map((r) => r[col(batchOf('blobs').columns, 'digest')] as string));
  const missing: string[] = [];
  for (const [table, column] of RESULT_BLOBS) {
    const b = picked.batches.find((x) => x.table === table);
    if (!b || !b.columns.includes(column)) continue;
    const at = col(b.columns, column);
    // 작업 폴더에 쓴 결과 파일은 digest 가 폴더의 파일의 것이고 바이트는 DB 에 없다(다시 만들 글은 remake 에 있다)
    const pathAt = table === 'outputs' ? b.columns.indexOf('path') : -1;
    for (const r of b.rows) {
      if (pathAt >= 0 && typeof r[pathAt] === 'string') continue;
      if (typeof r[at] === 'string' && !have.has(r[at] as string)) missing.push(`${table}.${column} ${(r[at] as string).slice(0, 12)}`);
    }
  }

  try {
    const to = await openStorage(`sqlite:${file}`);
    try {
      const target = new Map((await to.tables()).map((t) => [t.name, t.columns]));
      for (const t of tables) if (target.get(t.name)?.join() !== t.columns.join()) throw new Error(`The columns of table ${t.name} differ from the file to export`);
      const digestsOf = () => new Map(tables.map((t) => [t.name, new TableDigest(t.name, t.columns, (ROW_ORDER_TABLES as readonly string[]).includes(t.name))]));
      const [want, got] = [digestsOf(), digestsOf()];
      await to.importTables(async (set) => {
        for (const b of picked.batches) {
          if (b.rows.length === 0) continue;
          want.get(b.table)!.add(b);
          await set.put(b);
        }
        await set.read(async (b) => got.get(b.table)!.add(b));
        const differ = [...want.values()].filter((d) => got.get(d.table)!.rows !== d.rows || got.get(d.table)!.digest() !== d.digest());
        if (differ.length > 0) {
          throw new TransferError('INVALID_STATE', `What was read back after exporting differs from the storage (${differ.map((d) => `${d.table} ${counted(d.rows, 'row')}, read back ${counted(got.get(d.table)!.rows, 'row')}`).join('; ')}). The file was not made`, 'export_check_failed');
        }
      });
    } finally {
      await to.close();
    }
  } catch (e) {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
    throw e;
  }
  const rows: Record<string, number> = {};
  for (const b of picked.batches) if (b.table !== 'blobs' && b.table !== 'storage_plugins') rows[b.table] = b.rows.length;
  const plugins = batchOf('storage_plugins');
  const [plAt, pvAt] = [col(plugins.columns, 'plugin'), col(plugins.columns, 'version')];
  const result = {
    file,
    id: documentId,
    title: picked.title,
    rows,
    blobs: have.size,
    plugins: plugins.rows.map((r) => ({ plugin: r[plAt] as string, version: r[pvAt] as string })),
    missing,
  };
  return { result, batches: picked.batches };
}

/** 묶음으로 내보낸 작업 하나. file 은 zip 파일이다. */
export interface ExportBundleResult extends ExportWorkResult {
  /** outputs/ 에 넣은 파일의 묶음 안 이름. */
  outputs: string[];
  /** 내용이 저장소에 없거나 합칠 파일이 없어 outputs/ 에 넣지 못한 결과물 수. */
  skipped: number;
  /** 파일을 합친 크기가 한도를 넘어 outputs/ 에 넣지 못한 결과물 수. */
  tooLarge: number;
  /** 원본이 지워졌거나 빠져 줄인 그림을 합친 outputs/ 의 파일 수. */
  reduced: number;
  /** 큰 파일의 원본. included 는 originals/ 에 넣은 수, left 는 원본이 있지만 넣지 않은 수, bytes 는 넣은 바이트 합이다. */
  originals: { included: number; left: number; bytes: number };
  /**
   * 작업 폴더의 파일(work-folder.md 10절 1번). included 는 folder/ 에 넣은 수, bytes 는 그 바이트 합, skipped 는 넣기로 했지만 폴더에 없거나 기록과
   * 다르거나 다른 컴퓨터에서 쓸 수 없는 이름이라 넣지 못한 수, left 는 넣지 않기로 해서 들지 않은 수다.
   */
  folder: { included: number; skipped: number; left: number; bytes: number };
}

/**
 * 묶음에 넣을 작업 폴더의 파일 하나를 여는 것(exportWorkBundle 의 folderFiles, work-folder.md 10절 1번). 켠 코어(server.ts)가 그 작업의 이 컴퓨터의
 * 폴더에서 기록과 견주어, 같을 때만 여는 함수를 돌려준다. 폴더가 없거나 파일이 없거나 기록과 다르면 null 이다. 여는 흐름은 다 읽었을 때 digest 를 다시
 * 견주어, 그 사이 바뀌었으면 오류로 끝난다.
 */
export type FolderFileOpener = (record: FolderRecord) => Promise<(() => Promise<NodeJS.ReadableStream>) | null>;

/** 표의 줄을 칸 이름으로 읽는 모양으로. */
function rowsOf(batches: TableBatch[], table: string): Array<Record<string, unknown>> {
  const b = batches.find((x) => x.table === table);
  return b ? b.rows.map((r) => Object.fromEntries(b.columns.map((c, i) => [c, r[i]]))) : [];
}

const byTime = (a: Record<string, unknown>, b: Record<string, unknown>) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || String(a.id).localeCompare(String(b.id));

/** 글 결과물의 글. 화면의 결과물 탭처럼 장면마다 이름을 제목 줄로 붙인다. 대응이 없거나 모양이 틀리면 저장된 글 그대로다. */
function artifactText(text: string, mapping: unknown): string {
  let parsed: unknown;
  try {
    parsed = typeof mapping === 'string' ? JSON.parse(mapping) : mapping;
  } catch {
    return text;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return text;
  const parts: string[] = [];
  for (const m of parsed as Array<Record<string, unknown>>) {
    if (typeof m?.label !== 'string' || !Number.isInteger(m.start) || !Number.isInteger(m.end)) return text;
    parts.push(`# ${m.label.replace(/[\r\n]+/g, ' ')}\n\n${text.slice(m.start as number, m.end as number)}`);
  }
  return `${parts.join('\n\n')}\n`;
}

/** 묶음의 출력에 작업 파일을 합칠 때 쓰는 것. includeOriginals 면 큰 원본을 합치고(large 에 있는 것), 아니면 줄인 그림을 합친다. */
interface BundleMerge {
  includeOriginals: boolean;
  /** 원본이 저장소에 있는 큰 파일의 digest. */
  large: ReadonlySet<string>;
  openLarge(digest: string): Promise<Readable>;
  /** 작업 폴더에 쓴 결과 파일을 여는 것. 작업 id(저장소 안의 id)와 출력 id 로 고르고, 넣지 못하면 null 이다. 없으면 그런 결과물은 넣지 않는다. */
  folderOutput?: FolderOutputOpener;
}

/** 작업 폴더에 쓴 결과 파일을 묶음에 넣을 때 여는 것(exportWorkBundle 의 folderOutput). */
export type FolderOutputOpener = (document: string, id: string) => (() => Promise<NodeJS.ReadableStream>) | null;

/**
 * 묶음의 outputs/ 에 넣을 파일. 화면의 결과물 탭이 보이는 것이다. 글 결과물(artifacts)은 하나하나가 따로 보이는 결과물이므로 모두 넣고
 * 이름은 "<id> <장면 이름들>.txt" 다. 플러그인이 저장한 파일(outputs)도 모두 넣고 저장된 이름에 media type 의 확장자를 붙인다. 메모의
 * 그림은 메모함의 것이라 넣지 않는다(작업 파일에는 든다). 내용(blob)이 없는 것은 넣지 않고 수를 돌려준다.
 * 작업 파일을 가리키는 출력은 내려받기와 같이 원본을 합쳐 흘려 넣는다(rawdev 2026-11-25). 큰 원본은 넣기로 했을 때만 합치고, 아니거나 원본이
 * 지워졌으면 줄인 그림을 합친다(reduced). 합칠 것이 없는 파일이 있으면 넣지 않고(skipped), 합친 크기가 한도를 넘으면 넣지 않는다(tooLarge).
 */
function outputFiles(batches: TableBatch[], merge: BundleMerge): { files: Array<ZipInput | ZipStreamInput>; skipped: number; tooLarge: number; reduced: number } {
  const blobs = new Map(rowsOf(batches, 'blobs').map((r) => [r.digest as string, Buffer.from(r.content as Uint8Array)]));
  const workFiles = new Map(rowsOf(batches, 'files').map((r) => [r.id as string, r]));
  const taken = new Set<string>();
  const files: Array<ZipInput | ZipStreamInput> = [];
  let skipped = 0;
  let tooLarge = 0;
  let reduced = 0;
  /**
   * 출력이 가리키는 파일 하나의 합칠 것. 없으면 null 이다. json 이면 JSON 자리(as: "json")의 것이고, DB 에 원본이 있는 크지 않은 파일이 UTF-8 JSON 으로
   * 풀릴 때만 있다(files.ts 의 jsonSource 와 같은 규칙이다).
   */
  const sourceOf = (fileId: string, json = false): (MergeSource & { file: string; fileName: string }) | null => {
    const f = workFiles.get(fileId);
    if (!f) return null;
    const base = { file: fileId, fileName: String(f.file_name) };
    if (json) {
      const raw = f.original_removed_at === null && Number(f.large) !== 1 ? blobs.get(f.digest as string) : undefined;
      const text = raw ? jsonMergeText(raw) : null;
      return Buffer.isBuffer(text) ? { ...base, mediaType: 'application/json', bytes: text.length, reduced: false, json: true, read: async () => text } : null;
    }
    const present = f.original_removed_at === null && (Number(f.large) !== 1 || merge.large.has(f.digest as string));
    if (present && Number(f.large) !== 1 && blobs.has(f.digest as string)) {
      const bytes = blobs.get(f.digest as string)!;
      return { ...base, mediaType: String(f.media_type), bytes: bytes.length, reduced: false, read: async () => bytes };
    }
    if (present && Number(f.large) === 1 && merge.includeOriginals) {
      return { ...base, mediaType: String(f.media_type), bytes: Number(f.bytes), reduced: false, read: () => merge.openLarge(f.digest as string) };
    }
    const small = f.reduced_kind === 'image' && typeof f.reduced === 'string' ? blobs.get(f.reduced) : undefined;
    return small ? { ...base, mediaType: 'image/png', bytes: small.length, reduced: true, read: async () => small } : null;
  };
  for (const a of rowsOf(batches, 'artifacts').sort(byTime)) {
    const bytes = blobs.get(a.digest as string);
    if (!bytes) {
      skipped += 1;
      continue;
    }
    let labels = '';
    try {
      labels = (JSON.parse(String(a.mapping ?? '[]')) as Array<{ label?: unknown }>).map((m) => String(m.label ?? '')).filter(Boolean).join(', ');
    } catch {
      // 대응을 읽지 못하면 id 만 쓴다
    }
    const name = safeOutputName(labels ? `${a.id} ${labels}` : String(a.id), '.txt', taken);
    files.push({ name: `${BUNDLE_OUTPUTS}${name}`, data: Buffer.from(artifactText(bytes.toString('utf8'), a.mapping), 'utf8') });
  }
  for (const o of rowsOf(batches, 'outputs').sort(byTime)) {
    // 작업 폴더에 쓴 결과 파일(work-folder.md 9절 3번)은 바이트가 DB 에 없다. 내보내는 코어가 폴더의 파일이나 기록으로 다시 만든 파일을 준다
    if (typeof o.path === 'string') {
      const open = merge.folderOutput?.(String(o.document), String(o.id)) ?? null;
      if (!open) {
        skipped += 1;
        continue;
      }
      files.push({ name: `${BUNDLE_OUTPUTS}${safeOutputName(String(o.file_name ?? ''), extensionFor(String(o.media_type ?? ''), String(o.format ?? '')), taken)}`, open });
      continue;
    }
    const bytes = blobs.get(o.digest as string);
    if (!bytes) {
      skipped += 1;
      continue;
    }
    let assets: OutputFileAsset[] = [];
    try {
      assets = typeof o.assets === 'string' ? (JSON.parse(o.assets) as OutputFileAsset[]) : [];
    } catch {
      // 읽지 못하는 목록은 파일을 가리키지 않는 출력으로 본다(글 그대로 넣는다)
    }
    const ext = extensionFor(String(o.media_type ?? ''), String(o.format ?? ''));
    if (!assets.length) {
      files.push({ name: `${BUNDLE_OUTPUTS}${safeOutputName(String(o.file_name ?? ''), ext, taken)}`, data: bytes });
      continue;
    }
    const text = bytes.toString('utf8');
    const sources = new Map(assets.map((a) => [a.key, sourceOf(a.file, a.as === 'json')]));
    if (assets.some((a) => !sources.get(a.key))) {
      skipped += 1;
      continue;
    }
    if (mergedBytes(text, sources) > MAX_MERGED_HTML_BYTES) {
      tooLarge += 1;
      continue;
    }
    if (mergeCounts(text, sources).reduced > 0) reduced += 1;
    files.push({ name: `${BUNDLE_OUTPUTS}${safeOutputName(String(o.file_name ?? ''), ext, taken)}`, open: async () => mergedStream(text, sources) });
  }
  return { files, skipped, tooLarge, reduced };
}

/**
 * 작업의 인스턴스가 쓰는 플러그인과 버전. 인스턴스 record 의 package 와 version 이다. 지운 화면(active false)은 목록에 넣지 않고 수만
 * 센다(032 41.6절). 지운 화면도 record 와 history 는 작업 파일에 그대로 든다.
 */
function instancePlugins(batches: TableBatch[]): { plugins: Array<{ plugin: string; version: string }>; removed: number } {
  const plugins: Array<{ plugin: string; version: string }> = [];
  let removed = 0;
  for (const r of rowsOf(batches, 'records')) {
    if (r.type !== 'instance') continue;
    try {
      const c = JSON.parse(String(r.content)) as { package?: unknown; version?: unknown; active?: unknown; movedTo?: unknown; unlisted?: unknown };
      // 보관 작업으로 옮긴 화면(032 43.4절 2번)은 이 작업에 표시만 남았으므로 플러그인 목록에도 지운 화면에도 넣지 않는다
      if (c.movedTo) continue;
      // 목록에서 뺀 화면은 되살릴 수 없으므로 "되살릴 수 있는 지운 화면" 의 수에 넣지 않는다
      if (c.unlisted === true) continue;
      if (c.active === false) {
        removed += 1;
        continue;
      }
      if (typeof c.package === 'string' && typeof c.version === 'string') plugins.push({ plugin: currentPlugin(c.package), version: c.version });
    } catch {
      // 읽지 못한 인스턴스는 적지 않는다
    }
  }
  return { plugins, removed };
}

/**
 * from 의 작업 documentId 하나를 zip 묶음 file 로 내보낸다(rawdev 2026-11-25). 묶음에는 안내 파일(README.txt), exportWork 와 같은 작업
 * 파일(work.sqlite), 결과물을 보통 파일로 꺼낸 outputs/(결과물이 없으면 없다)가 든다. 결과물은 작업 파일에 넣은 것과 같은 시점의 줄에서
 * 꺼낸다. 파일이 이미 있으면 덮어쓰지 않는다. 작업 파일은 임시 폴더에 만들고 묶음을 쓴 뒤 지운다. 실패하면 만들던 묶음을 지운다.
 * tmpDir 는 임시 폴더를 만들 곳이다(빼면 이 컴퓨터의 임시 폴더). now 는 내보낸 때다(빼면 지금). folderFiles 를 주면(사람이 작업 폴더의 파일도
 * 넣기로 골랐다) 그 작업과 함께 담는 보관 작업이 기록한 폴더의 파일을 folder/ 에 넣는다(work-folder.md 10절 1번).
 */
export async function exportWorkBundle(
  from: Storage,
  documentId: string,
  file: string,
  opts: { now?: Date; tmpDir?: string; originals?: boolean; also?: string[]; folderOutput?: FolderOutputOpener; folderFiles?: FolderFileOpener } = {},
): Promise<ExportBundleResult> {
  if (fs.existsSync(file)) throw new TransferError('INVALID_INPUT', `${file} already exists. It is not overwritten`);
  const now = opts.now ?? new Date();
  const dir = fs.mkdtempSync(path.join(opts.tmpDir ?? os.tmpdir(), 'aic-bundle-'));
  try {
    const sqlite = path.join(dir, BUNDLE_SQLITE);
    // also 는 함께 담는 같은 저장소의 보관 작업이다(032 43.3절 4번). 묶음 안에 작업이 둘 들어가고, 가져오는 쪽이 둘의 사이를 다시 잇는다
    const { result, batches } = await writeWork(from, documentId, sqlite, opts.also ?? []);
    // 큰 파일의 원본은 작업 파일에 들지 않는다. 사람이 넣기로 골랐을 때만 originals/ 에 흘려 넣는다(rawdev 2026-11-25)
    const { present: large, missing } = await largeOriginalsOf(from, documentId, batches);
    const include = opts.originals === true;
    const openLarge = async (digest: string) => {
      const opened = await from.readLargeFile(documentId, digest);
      if (!opened) throw new TransferError('INVALID_STATE', `The original of a large file (${digest.slice(0, 12)}) disappeared while reading it. The bundle was not made`);
      return opened.stream;
    };
    const { files, skipped, tooLarge, reduced } = outputFiles(batches, { includeOriginals: include, large: new Set(large.map((l) => l.digest)), openLarge, ...(opts.folderOutput ? { folderOutput: opts.folderOutput } : {}) });
    const originals: ZipStreamInput[] = include ? large.map((l) => ({ name: `${BUNDLE_ORIGINALS}${l.digest}${largeFileExtension(l.mediaType)}`, open: () => openLarge(l.digest) })) : [];
    const counts = { included: include ? large.length : 0, left: include ? 0 : large.length, bytes: include ? large.reduce((n, l) => n + l.bytes, 0) : 0 };
    const { entries: folderEntries, counts: folder } = await folderFiles(batches, opts.folderFiles);
    const fromInstances = instancePlugins(batches);
    const guide = bundleGuide({
      title: result.title,
      exportedOn: now.toISOString().slice(0, 10),
      outputs: files.length,
      skipped,
      tooLarge,
      plugins: fromInstances.plugins.length ? fromInstances.plugins : result.plugins,
      originals: counts,
      reducedOutputs: reduced,
      removedScreens: fromInstances.removed,
      folder,
    });
    await writeZip(file, [{ name: BUNDLE_GUIDE, data: Buffer.from(guide, 'utf8') }, { name: BUNDLE_SQLITE, file: sqlite }, ...files, ...originals, ...folderEntries], now).catch(rethrowBundle);
    return {
      ...result,
      file,
      outputs: files.map((f) => f.name),
      skipped,
      tooLarge,
      reduced,
      originals: counts,
      largeOriginals: { files: large.length, bytes: large.reduce((n, l) => n + l.bytes, 0) },
      largeOriginalsMissing: missing,
      folder,
      folderFiles: folder.left,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 묶음의 folder/ 에 넣을 작업 폴더의 파일(work-folder.md 10절 1번). open 이 없으면(사람이 넣지 않기로 했다) 넣지 않고 그 수를 left 로 센다. 있으면 그
 * 작업이 기록한 파일과 폴더에 쓴 결과 파일만, 폴더 안의 상대 경로마다 하나씩 넣는다. 함께 담는 보관 작업은 원래 작업의 폴더를 쓰므로 같은 folder/
 * 에 든다. 같은 경로의 기록이 여럿이면(원래 작업과 보관 작업) 폴더의 파일과 맞는 것 하나를 넣는다. 비밀 파일은 기록에서 이미 뺐고, 다른 컴퓨터에서
 * 쓸 수 없는 이름(가져오기가 거절한다)과 폴더에 없거나 기록과 다른 파일은 넣지 않고 skipped 로 센다.
 */
async function folderFiles(batches: TableBatch[], open: FolderFileOpener | undefined): Promise<{ entries: ZipStreamInput[]; counts: ExportBundleResult['folder'] }> {
  const records = folderRecordsOf(rowsOf(batches, 'files'), rowsOf(batches, 'outputs'));
  const counts = { included: 0, skipped: 0, left: 0, bytes: 0 };
  const byPath = new Map<string, FolderRecord[]>();
  for (const r of records) byPath.set(r.path.toLowerCase(), [...(byPath.get(r.path.toLowerCase()) ?? []), r]);
  if (!open) return { entries: [], counts: { ...counts, left: byPath.size } };
  const entries: ZipStreamInput[] = [];
  for (const list of byPath.values()) {
    let opened: { record: FolderRecord; open: () => Promise<NodeJS.ReadableStream> } | null = null;
    for (const r of list) {
      if (portablePathProblem(r.path) || r.path.toLowerCase() === MARKER_FILE) continue;
      const o = await open(r);
      if (o) {
        opened = { record: r, open: o };
        break;
      }
    }
    if (!opened) {
      counts.skipped += 1;
      continue;
    }
    entries.push({ name: `${BUNDLE_FOLDER}${opened.record.path}`, open: opened.open });
    counts.included += 1;
    counts.bytes += opened.record.bytes;
  }
  return { entries, counts };
}

/**
 * 묶음의 거절은 내보내기와 가져오기의 거절과 같은 모양으로 던진다. 묶음의 검사 글(잘림, 손상, 모양)은 여럿이라 화면에는 까닭 둘(zip_damaged,
 * zip_too_large)로만 알린다. AI 와 aic 명령은 글을 그대로 받는다.
 */
function rethrowBundle(e: unknown): never {
  if (e instanceof BundleError) throw new TransferError(e.code, e.message, e.code === 'RESOURCE_LIMIT' ? 'zip_too_large' : 'zip_damaged');
  throw e;
}

/** 가져온 작업 하나. id 와 title 은 이 저장소 안의 것이다. */
export interface ImportedWork {
  /** 파일 안의 작업 id. */
  from: string;
  id: string;
  title: string;
  /** 파일 안의 이름. */
  originalTitle: string;
  /** id 가 겹쳐 새 id 를 받았다. */
  newId: boolean;
  /** 같은 이름의 작업이 있어 이름을 바꿨다. */
  renamed: boolean;
}

export interface ImportResult {
  /** check 면 아무것도 넣지 않고 무엇을 할지만 돌려준 것이다. */
  checked: boolean;
  works: ImportedWork[];
  /** 같은 id 와 같은 종류라 그대로 쓴 참여자와 새로 더한 참여자. */
  participants: { mapped: string[]; added: Array<{ id: string; kind: string; name: string }> };
  blobs: { reused: number; added: number };
  /** 작업이 쓰는 플러그인. added 는 이 저장소에 처음 적고, raised 는 더 높은 버전으로 올리고, kept 는 이미 같거나 높다. */
  plugins: Array<{ plugin: string; version: string; action: 'added' | 'raised' | 'kept' }>;
  /** 넣은 줄의 수(표마다). check 면 넣을 줄의 수다. */
  rows: Record<string, number>;
  /** 파일의 스키마 버전이 이 저장소보다 낮아 사본을 올려서 가져왔을 때, 파일의 원래 버전. */
  upgradedFrom?: number;
  /**
   * 큰 파일의 원본. stored 는 묶음의 originals/ 에서 풀어 넣은(check 면 넣을) 수, missing 은 원본이 오지 않았고 이 저장소에도 없어 원본이
   * 없는 것으로 적은 수다. 큰 파일이 없는 작업은 칸이 없다.
   */
  originals?: { stored: number; missing: number };
  /**
   * 묶음의 작업 폴더 파일(folder/, work-folder.md 10절 2번). files 와 bytes 는 새 작업의 폴더에 푼(check 면 풀) 수와 바이트 합이고, skipped 는 가져오는
   * 작업이 기록하지 않아 풀지 않은 항목 수다. folders 는 정한 폴더(작업 id 와 경로)이고, error 는 작업은 들어왔지만 폴더를 정하지 못한 까닭이다.
   * folder/ 가 없거나 읽지 않은 가져오기(서버 DB 저장소)에는 칸이 없다.
   */
  folder?: { files: number; bytes: number; skipped: number; folders?: Array<{ work: string; path: string }>; error?: string };
}

/**
 * 가져오기가 묶음의 folder/ 를 풀 곳(work-folder.md 10절 2번). 켠 코어(server.ts)가 작업 폴더를 쓰는 저장소(SQLite)에 가져올 때 준다. 없으면 folder/
 * 를 읽지 않고, 작업은 폴더가 정해지지 않은 채 들어온다(6절 5번). stage 는 data 폴더 안에 빈 임시 폴더를 만들고, place 는 그 폴더를 가져온 작업(저장소
 * 안의 id)의 폴더 자리로 옮겨 정한 뒤 그 경로를 돌려주며, discard 는 임시 폴더를 지운다.
 */
export interface ImportFolder {
  stage(): Promise<string>;
  place(staged: string, work: string): Promise<string>;
  discard(staged: string): Promise<void>;
}

/** 내보내기와 가져오기의 거절(INVALID_INPUT), 확인 실패(INVALID_STATE), 묶음의 크기 한도(RESOURCE_LIMIT). 글이 사람에게 그대로 보인다. */
/**
 * 내보내기와 가져오기의 거절. 글은 영어이고, 사람의 화면에 보이는 거절은 reason 과 details 의 값으로 화면이 고른 언어의 글을 만든다
 * (999 4.2절, rawdev 2026-11-30).
 */
export class TransferError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'INVALID_STATE' | 'RESOURCE_LIMIT',
    message: string,
    readonly reason?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

interface Source {
  tables: Map<string, { columns: string[]; rows: unknown[][] }>;
}

/** 파일의 모든 표를 읽는다. 한 시점의 상태로 읽는다(exportTables). */
async function readSource(file: string): Promise<Source> {
  const source = await openStorage(`sqlite:${file}`);
  try {
    const tables = new Map<string, { columns: string[]; rows: unknown[][] }>();
    for (const t of await source.tables()) tables.set(t.name, { columns: t.columns, rows: [] });
    await source.exportTables(async (batch) => {
      tables.get(batch.table)!.rows.push(...batch.rows);
    });
    return { tables };
  } finally {
    await source.close();
  }
}

/** 칸 이름으로 값을 읽고 쓰는 도우미. */
function col(columns: string[], name: string): number {
  const i = columns.indexOf(name);
  if (i < 0) throw new Error(`Column ${name} does not exist`);
  return i;
}

/** 이 저장소에서 겹치지 않는 이름. 같은 이름이 있으면 " (imported)", 그것도 있으면 " (imported 2)" 처럼 붙인다. 앞뒤 공백은 보지 않는다. */
function freeTitle(title: string, taken: Set<string>): string {
  const base = title.trim();
  if (!taken.has(base)) return title;
  for (let n = 1; ; n += 1) {
    const candidate = `${base} (${IMPORTED_MARK}${n === 1 ? '' : ` ${n}`})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 이 저장소에서 겹치지 않는 작업 id. 새 작업의 id 와 같은 모양(doc-<번호>)이다. */
/** 파일의 documents 에서 영구 삭제한 작업의 id. 옛 파일에는 purged_at 칸이 없어 비어 있다. */
function purgedRows(documents: { columns: string[]; rows: unknown[][] } | undefined): Set<string> {
  const [idAt, purgedAt] = [documents?.columns.indexOf('id') ?? -1, documents?.columns.indexOf('purged_at') ?? -1];
  if (!documents || idAt < 0 || purgedAt < 0) return new Set();
  return new Set(documents.rows.filter((r) => r[purgedAt] !== null && r[purgedAt] !== undefined).map((r) => r[idAt] as string));
}

function freeId(taken: Set<string>): string {
  for (let n = taken.size + 1; ; n += 1) if (!taken.has(`doc-${n}`)) return `doc-${n}`;
}

/** file 의 사본을 임시 폴더에 만들어 지금의 스키마 버전으로 올린 뒤 work 에 준다. 받은 파일은 고치지 않는다. */
async function withUpgradedCopy<T>(file: string, work: (copy: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-import-'));
  try {
    const copy = path.join(dir, 'upgraded.sqlite');
    fs.copyFileSync(file, copy);
    // 여는 것이 마이그레이션을 적용한다(sqlite.ts 의 openSqlite)
    await (await openStorage(`sqlite:${copy}`)).close();
    return await work(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 가져오기의 설정. tmpDir 는 묶음의 work.sqlite 를 풀 임시 폴더를 만들 곳이고(빼면 이 컴퓨터의 임시 폴더), limits 는 묶음 읽기의 한도다. folder 는 묶음의
 * folder/ 를 풀 곳이다(ImportFolder).
 */
export interface ImportOptions {
  check?: boolean;
  tmpDir?: string;
  limits?: Partial<BundleLimits>;
  folder?: ImportFolder;
  /**
   * 다른 컴퓨터에서 이어 하기 묶음(handoff.ts)의 work.sqlite 를 가져온다. 그 묶음은 목록(handoff.json)으로 먼저 확인했고 folder/ 는 handoff.ts 가 푼다.
   * 빼면 그 묶음을 거절한다(보통의 가져오기로 들이면 작업 폴더가 따라오지 않는다).
   */
  handoff?: boolean;
}

/** importSqlite 가 받는 것. largePresent 는 가져온 뒤 원본이 이 저장소에 있을 큰 파일의 digest 다. */
type SqliteImportOptions = ImportOptions & { largePresent?: ReadonlySet<string> };

/** 큰 파일 원본 가운데 이미 이 저장소에 있는 것의 digest. */
async function alreadyStored(into: Storage, wanted: Array<{ digest: string }>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const w of wanted) if (await into.hasLargeFile('', w.digest)) out.add(w.digest);
  return out;
}

/**
 * file 의 모든 작업을 into 에 더한다. 종류는 이름이 아니라 첫 바이트로 가린다. 보통의 AIC SQLite DB 는 그대로 가져오고, zip 이면 작업
 * 묶음으로 보고 맨 위의 work.sqlite 하나만 코어가 만든 임시 폴더에 풀어 같은 가져오기를 한 뒤 그 폴더를 지운다(bundle.ts). 그 밖의
 * 파일은 지금처럼 AIC 의 SQLite 파일이 아니라고 거절한다.
 * 묶음에 큰 파일의 원본(originals/)이 있으면 가져오는 작업의 큰 파일 줄이 가리키는 것만 풀어(sha256 이 이름과 같아야 한다) 줄을 넣기 전에
 * 이 저장소의 큰 원본 보관소에 넣는다. 줄을 넣지 못하면 넣은 원본을 다시 지운다. 원본이 오지 않은 큰 파일은 원본이 없는 것으로 적는다.
 */
export async function importStorage(into: Storage, file: string, opts: ImportOptions = {}): Promise<ImportResult> {
  const { sqliteLargeFiles } = await import('./sqlite.ts');
  if (fileKind(file) !== 'zip') {
    const wanted = sqliteLargeFiles(file);
    const present = await alreadyStored(into, wanted);
    const result = await importSqlite(into, file, { ...opts, largePresent: present });
    return wanted.length ? { ...result, originals: { stored: 0, missing: wanted.length - present.size } } : result;
  }
  if (!opts.handoff && (await indexZip(file, opts.limits).catch(rethrowBundle)).some((e) => e.utf8 && e.name === BUNDLE_HANDOFF)) {
    throw new TransferError(
      'INVALID_INPUT',
      'This zip is a bundle for continuing on another computer. Import it with the import button next to the work list or with aic import <file>, which also unpack the work folder',
      'handoff_bundle',
    );
  }
  const dir = fs.mkdtempSync(path.join(opts.tmpDir ?? os.tmpdir(), 'aic-bundle-'));
  try {
    const inner = path.join(dir, BUNDLE_SQLITE);
    await extractWorkSqlite(file, inner, opts.limits).catch(rethrowBundle);
    // zip 안의 zip 같은 것을 다시 풀지 않는다. 푼 것은 SQLite 파일이어야 한다
    if (fileKind(inner) !== 'sqlite') throw new TransferError('INVALID_INPUT', `${BUNDLE_SQLITE} in the zip is not an AIC SQLite storage file`, 'zip_not_work', { name: BUNDLE_SQLITE });
    const wanted = sqliteLargeFiles(inner);
    const extracted: ExtractedOriginal[] = await extractOriginals(file, dir, new Map(wanted.map((w) => [w.digest, w.bytes])), opts.limits).catch(rethrowBundle);
    const present = await alreadyStored(into, wanted);
    for (const o of extracted) present.add(o.digest);
    // 작업 폴더의 파일(folder/). 풀 곳이 있을 때만 읽는다. 이름의 검사는 넣기 전에 모두 한다
    const plan = opts.folder ? await folderPlan(file, inner, opts.limits) : null;
    const put: string[] = [];
    const staged = new Map<string, string>();
    let result: ImportResult;
    try {
      if (!opts.check) {
        // 폴더의 파일은 data 폴더 안의 빈 임시 폴더에 먼저 푼다. 줄을 넣지 못하면 지우고, 넣으면 그 작업의 폴더 자리로 옮긴다
        for (const [owner, picks] of plan?.groups ?? []) {
          const stage = await opts.folder!.stage();
          staged.set(owner, stage);
          const all: FolderPick[] = picks.map((p) => ({ ...p, target: path.join(stage, ...p.rel.split('/')) }));
          await extractFolderEntries(file, all, opts.limits).catch(rethrowBundle);
        }
        for (const o of extracted) {
          if (await into.hasLargeFile('', o.digest)) continue;
          await into.putLargeFile('', o.digest, wanted.find((w) => w.digest === o.digest)!.mediaType, o.file);
          put.push(o.digest);
        }
      }
      result = await importSqlite(into, inner, { ...opts, largePresent: present });
    } catch (e) {
      // 줄을 넣지 못했으면 방금 넣은 원본을 지운다. 다른 작업이 쓰는 것은 deleteLargeFile 이 남긴다
      for (const d of put) await into.deleteLargeFile('', d).catch(() => undefined);
      for (const stage of staged.values()) await opts.folder!.discard(stage).catch(() => undefined);
      throw e;
    }
    if (wanted.length) result = { ...result, originals: { stored: extracted.length, missing: wanted.length - present.size } };
    if (!plan) return result;
    const folder: NonNullable<ImportResult['folder']> = { files: plan.files, bytes: plan.bytes, skipped: plan.skipped };
    if (!opts.check) {
      // 줄은 이미 들어갔다. 폴더를 정하지 못해도 가져오기는 그대로 두고 그 까닭을 알린다. 작업은 폴더가 정해지지 않은 작업이 된다(6절 5번)
      const folders: Array<{ work: string; path: string }> = [];
      const errors: string[] = [];
      for (const [owner, stage] of staged) {
        const work = result.works.find((w) => w.from === owner)?.id;
        try {
          if (!work) throw new Error(`work ${owner} of the file was not imported`);
          folders.push({ work, path: await opts.folder!.place(stage, work) });
        } catch (e) {
          errors.push((e as Error).message);
          await opts.folder!.discard(stage).catch(() => undefined);
        }
      }
      folder.folders = folders;
      if (errors.length) folder.error = errors.join('; ');
    }
    return { ...result, folder };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 묶음의 folder/ 에서 풀 것. groups 는 폴더의 주인인 작업(파일 안의 id)마다 풀 항목이다. files, bytes 는 풀 수와 합, skipped 는 풀지 않을 수다. */
interface FolderPlan {
  groups: Map<string, Array<Omit<FolderPick, 'target'>>>;
  files: number;
  bytes: number;
  skipped: number;
}

/**
 * 묶음의 folder/ 항목을 보고 무엇을 풀지 정한다(work-folder.md 10절 2번). 남이 준 zip 은 믿지 않는 입력이다(storage.md 9절 6번). folder/ 의 항목은
 * 하나라도 이름이 틀리면 묶음 전체를 거절한다: .., 절대 경로, 드라이브 글자, \, Windows 가 막는 글자와 이름, 비밀 파일의 이름과 . 으로 시작하는 폴더
 * 안의 것, 표시 파일, UTF-8 이 아닌 이름, 대소문자만 다른 같은 이름. 이름이 맞아도 가져오는 작업이 기록한 경로(폴더의 파일 줄과 폴더에 쓴 결과 파일)가
 * 아닌 항목은 풀지 않고 skipped 로 센다. 기록한 경로면 적힌 크기가 기록의 크기와 같아야 하고, 하나는 originalBytes, 모두 합쳐 originalsBytes 까지다.
 * 내용의 sha256 은 풀 때 견준다(extractFolderEntries). 보관 작업의 기록은 원래 작업의 폴더로 간다(보관 작업은 원래 작업의 폴더를 쓴다). folder/ 가
 * 없으면 null 이다.
 */
async function folderPlan(file: string, inner: string, limits: Partial<BundleLimits> = {}): Promise<FolderPlan | null> {
  const all = { ...BUNDLE_LIMITS, ...limits };
  const entries = await listFolderEntries(file, all).catch(rethrowBundle);
  if (entries.length === 0) return null;
  const { sqliteFolderRecords } = await import('./sqlite.ts');
  const records = sqliteFolderRecords(inner);
  const byPath = new Map<string, typeof records>();
  for (const r of records) byPath.set(r.path, [...(byPath.get(r.path) ?? []), r]);
  const refuse = (rel: string, why: string) =>
    new TransferError('INVALID_INPUT', `The zip has the entry ${BUNDLE_FOLDER}${rel}, which is not accepted because ${why}. The file is damaged or forged`, 'zip_damaged');
  const plan: FolderPlan = { groups: new Map(), files: 0, bytes: 0, skipped: 0 };
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.utf8) throw refuse(e.rel, 'its name is not written in UTF-8');
    // 폴더 항목(이름이 / 로 끝나는 빈 항목)은 풀 것이 없다. 이름의 모양만 본다
    const folderOnly = e.rel === '' || e.rel.endsWith('/');
    const rel = folderOnly ? e.rel.replace(/\/$/, '') : e.rel;
    if (folderOnly && e.size !== 0) throw refuse(e.rel, 'a folder entry has content');
    if (folderOnly && rel === '') continue;
    const why = portablePathProblem(rel) ?? secretPathProblem(rel) ?? (rel.toLowerCase() === MARKER_FILE ? `${MARKER_FILE} is written by AIC itself` : null);
    if (why) throw refuse(e.rel, why);
    if (folderOnly) continue;
    if (seen.has(rel.toLowerCase())) throw refuse(e.rel, 'the zip has the same name twice (letter case aside)');
    seen.add(rel.toLowerCase());
    const recs = (byPath.get(rel) ?? []).filter((r) => r.bytes === e.size);
    if (!byPath.has(rel)) {
      plan.skipped += 1;
      continue;
    }
    if (recs.length === 0) throw refuse(e.rel, `its size (${e.size} bytes) differs from the size the work recorded`);
    if (e.size > all.originalBytes) throw new TransferError('RESOURCE_LIMIT', `Unpacking ${BUNDLE_FOLDER}${rel} gives ${e.size} bytes, over the limit for one file (${all.originalBytes} bytes)`, 'zip_too_large');
    if (plan.bytes + e.size > all.originalsBytes) throw new TransferError('RESOURCE_LIMIT', `Unpacking the files of the work folder goes over the limit (${all.originalsBytes} bytes)`, 'zip_too_large');
    // 보관 작업의 기록은 그 원래 작업의 폴더로 간다(archiveOf 는 원래 작업이 같은 파일에 있을 때만 있다)
    const digests = new Set(recs.map((r) => r.digest));
    for (const owner of new Set(recs.map((r) => r.archiveOf ?? r.document))) plan.groups.set(owner, [...(plan.groups.get(owner) ?? []), { rel, size: e.size, digests }]);
    plan.files += 1;
    plan.bytes += e.size;
  }
  return plan;
}

/**
 * file(보통의 AIC SQLite DB)의 모든 작업을 into 에 더한다. check 면 아무것도 넣지 않고 무엇을 할지만 돌려준다. 파일의 스키마 버전이
 * into 보다 높거나, 작업이 없거나, 같은 id 의 참여자가 종류가 다르면 거절한다. 버전이 낮은 파일은 사본을 올려서 가져온다(032 35절). 넣은 뒤 같은 transaction 안에서 다시 읽어 표마다 줄 수와
 * 바이트(sha256)가 넣은 것과 같은지 보고, 다르면 넣은 것을 모두 버리고 던진다.
 */
async function importSqlite(into: Storage, file: string, opts: SqliteImportOptions): Promise<ImportResult> {
  // SQLite 드라이버는 SQLite 를 쓸 때만 불러온다(store.ts 의 openStorage 와 같다)
  const { sqliteSchemaVersion } = await import('./sqlite.ts');
  const version = sqliteSchemaVersion(file);
  if (version === null) throw new TransferError('INVALID_INPUT', 'It is not an AIC SQLite storage file. Choose a file made with [Export all] or aic export', 'not_aic_file');
  const want = await into.schemaVersion();
  if (version > want) throw new TransferError('INVALID_INPUT', `The schema version of the file (${version}) is higher than this storage (${want}). It was exported by a newer version of aic. Update aic on this computer, then import it`, 'schema_newer', { version, want });
  if (version < want) {
    return withUpgradedCopy(file, async (copy) => {
      if (sqliteSchemaVersion(copy) !== want) throw new TransferError('INVALID_INPUT', `Could not raise the schema version of the file (${version}) to match this storage (${want})`, 'schema_upgrade_failed', { version, want });
      return { ...(await importSqlite(into, copy, opts)), upgradedFrom: version };
    });
  }
  const source = await readSource(file);
  // 영구 삭제한 작업의 줄(purged_at 이 있는 줄)은 가져오지 않는다. 데이터가 없고 id 를 쥐려고 남은 줄이다(trash/trash.ts). 파일이 그 id 로 다른 표에
  // 줄을 적었어도 함께 버린다. 그 id 는 새 id 를 받지 않으므로 이 저장소의 다른 작업에 들어가게 된다
  const purgedIds = purgedRows(source.tables.get('documents'));
  if (purgedIds.size > 0) {
    for (const [name, t] of source.tables) {
      const at = t.columns.indexOf(name === 'documents' ? 'id' : 'document');
      if (at >= 0 && !SHARED.includes(name)) source.tables.set(name, { ...t, rows: t.rows.filter((r) => !purgedIds.has(r[at] as string)) });
    }
  }
  const table = (name: string) => source.tables.get(name) ?? { columns: [], rows: [] };
  const documents = table('documents');
  if (documents.rows.length === 0) throw new TransferError('INVALID_INPUT', 'The file has no works', 'no_works');

  return into.appendTables(async (target) => {
    // 작업 id 와 이름. 파일의 차례대로 정한다
    const existing = await target.select('documents', ['id', 'title']);
    const takenIds = new Set(existing.map((r) => r[0] as string));
    const takenTitles = new Set(existing.map((r) => (r[1] as string).trim()));
    const [idAt, titleAt] = [col(documents.columns, 'id'), col(documents.columns, 'title')];
    const works: ImportedWork[] = [];
    for (const row of documents.rows) {
      const from = row[idAt] as string;
      const id = takenIds.has(from) ? freeId(takenIds) : from;
      const title = freeTitle(row[titleAt] as string, takenTitles);
      takenIds.add(id);
      takenTitles.add(title.trim());
      works.push({ from, id, title, originalTitle: row[titleAt] as string, newId: id !== from, renamed: title !== row[titleAt] });
    }
    const idOf = new Map(works.map((w) => [w.from, w.id]));

    // 참여자. 같은 id 와 같은 종류면 그대로 쓰고, 없으면 더한다. 같은 id 의 다른 종류는 기록 전체의 참여자를 바꿔야 하므로 거절한다
    const people = table('participants');
    const [pid, pkind, pname] = [col(people.columns, 'id'), col(people.columns, 'kind'), col(people.columns, 'name')];
    const known = new Map((await target.select('participants', ['id', 'kind'], { column: 'id', values: people.rows.map((r) => r[pid]) })).map((r) => [r[0] as string, r[1] as string]));
    const participants: ImportResult['participants'] = { mapped: [], added: [] };
    for (const r of people.rows) {
      const [id, kind] = [r[pid] as string, r[pkind] as string];
      const have = known.get(id);
      if (have === undefined) participants.added.push({ id, kind, name: r[pname] as string });
      else if (have === kind) participants.mapped.push(id);
      else throw new TransferError('INVALID_INPUT', `Participant ${id} is ${have} in this storage and ${kind} in the file. Another participant has the same id, so it is not imported`, 'participant_kind_differs', { participant: id });
    }

    // blob 은 내용의 지문이 이름이다. 이미 있으면 다시 넣지 않는다
    const blobs = table('blobs');
    const digestAt = col(blobs.columns, 'digest');
    const haveBlobs = new Set((await target.select('blobs', ['digest'], { column: 'digest', values: blobs.rows.map((r) => r[digestAt]) })).map((r) => r[0] as string));
    const newBlobs = blobs.rows.filter((r) => !haveBlobs.has(r[digestAt] as string));

    // 플러그인 목록은 더 높은 버전을 남긴다. 받은 곳(place, plugin-source-updates 4절)은 검사를 지난 것만 함께 적는다(notePlugin 의 규칙)
    const sourcePlugins = table('storage_plugins');
    const [plAt, pvAt, ppAt] = [col(sourcePlugins.columns, 'plugin'), col(sourcePlugins.columns, 'version'), sourcePlugins.columns.indexOf('place')];
    const placeOf = new Map<string, string>();
    for (const r of sourcePlugins.rows) {
      const place = ppAt >= 0 && !RENAMED_PLUGINS.has(r[plAt] as string) ? readStoredPlace(r[ppAt]) : null;
      const text = place && place.version === r[pvAt] ? storedPlaceText(place, place.sha256, place.version) : null;
      if (text) placeOf.set(r[plAt] as string, text);
    }
    const targetPlugins = new Map((await target.select('storage_plugins', ['plugin', 'version'])).map((r) => [r[0] as string, r[1] as string]));
    // 파일에 옛 id 와 새 id 의 줄이 모두 있으면 높은 버전 하나로 합친다
    const highest = new Map<string, string>();
    for (const r of sourcePlugins.rows) {
      const [plugin, version] = [currentPlugin(r[plAt] as string), r[pvAt] as string];
      const seen = highest.get(plugin);
      if (seen === undefined || compareVersions(version, seen) > 0) highest.set(plugin, version);
    }
    const plugins: ImportResult['plugins'] = [...highest].map(([plugin, version]) => {
      const have = targetPlugins.get(plugin);
      return { plugin, version, action: have === undefined ? 'added' : compareVersions(version, have) > 0 ? 'raised' : 'kept' };
    });

    // 작업에 매인 표는 작업 id 를 바꾸고, documents 는 이름도 바꾸고 가져온 때를 적는다
    const now = new Date().toISOString();
    const rewritten: TableBatch[] = [];
    for (const [name, t] of source.tables) {
      if (SHARED.includes(name) || NOT_IMPORTED.includes(name)) continue;
      if (name === 'documents') {
        // 가져온 작업의 내용은 다른 사람이 썼다(rawdev 2026-11-25). 파일이 적은 값은 믿지 않고 이 저장소가 가져온 때를 늘 새로 적는다. 그래서 다시
        // 내보내 다른 곳에 가져와도 그곳의 때로 표시되고, 표시를 지운 파일을 만들어도 표시가 붙는다
        const importedAt = col(t.columns, 'imported_at');
        // 휴지통의 작업은 휴지통 밖의 작업으로 넣는다. 가져오는 사람이 고른 작업이라 목록에 나와야 한다(trash/trash.ts). 옛 파일에는 이 칸이 없다
        const deletedAt = t.columns.indexOf('deleted_at');
        // 보관 작업의 원래 작업(032 43.3절)은 같은 파일로 함께 들어온 작업일 때만 그 새 id 로 잇는다. 아니면 이 저장소의 다른 작업을 가리킬 수
        // 있으므로 비운다. 그 작업은 보통의 작업으로 들어온다. 옛 파일에는 이 칸이 없다
        const archiveOfAt = t.columns.indexOf('archive_of');
        rewritten.push({
          table: name,
          columns: t.columns,
          rows: t.rows.map((r) =>
            r.map((v, i) =>
              i === idAt
                ? idOf.get(v as string)
                : i === titleAt
                  ? works.find((w) => w.from === r[idAt])!.title
                  : i === importedAt
                    ? now
                    : i === deletedAt
                      ? null
                      : i === archiveOfAt
                      ? (typeof v === 'string' ? (idOf.get(v) ?? null) : null)
                      : v,
            ),
          ),
        });
        continue;
      }
      const at = t.columns.indexOf('document');
      if (at < 0) throw new Error(`Table ${name} has no work column, so it is unknown how to import it`);
      let rows = t.rows.map((r) => r.map((v, i) => (i === at ? (idOf.get(v as string) ?? v) : v)));
      // 원본이 실려 오지 않았고 이 저장소에도 없는 큰 파일은 가져온 때를 original_removed_at 에 적는다. "원본이 없다" 는 이 칸 하나로 안다
      if (name === 'files') {
        const [largeAt, removedAt, digestAt] = [col(t.columns, 'large'), col(t.columns, 'original_removed_at'), col(t.columns, 'digest')];
        // 작업 폴더의 파일은 원본이 폴더에 있으므로 그대로 둔다. 이 컴퓨터에 폴더가 정해지지 않은 작업으로 들어온다(work-folder.md 6절 5번)
        const locationAt = t.columns.indexOf('location');
        rows = rows.map((r) =>
          Number(r[largeAt]) === 1 && r[removedAt] === null && (locationAt < 0 || r[locationAt] !== 'folder') && !opts.largePresent?.has(r[digestAt] as string) ? r.map((v, i) => (i === removedAt ? now : v)) : r,
        );
      }
      // revision 의 때는 파일이 적은 값이다. 가져온 때보다 뒤로 적힌 것은 그 때가 지나면 이 컴퓨터에서 쓴 것으로 읽히므로(reads/imported.ts) 가져오기 바로 앞으로 고친다
      if (name === 'revisions') {
        const createdAt = col(t.columns, 'created_at');
        const before = new Date(Date.parse(now) - 1).toISOString();
        rows = rows.map((r) => (Date.parse(String(r[createdAt])) >= Date.parse(now) ? r.map((v, i) => (i === createdAt ? before : v)) : r));
      }
      // 결과물의 사본(outputs.copies)은 쓴 컴퓨터의 작업 폴더의 것이라 받지 않는다(work-folder.md 15절 4번). 원본은 결과물의 줄과 blob 으로 함께 온다
      if (name === 'outputs') {
        const copiesAt = t.columns.indexOf('copies');
        if (copiesAt >= 0) rows = rows.map((r) => (r[copiesAt] === null ? r : r.map((v, i) => (i === copiesAt ? null : v))));
      }
      rewritten.push({ table: name, columns: t.columns, rows });
    }
    const addedPeople = people.rows.filter((r) => participants.added.some((p) => p.id === r[pid]));
    const rows: Record<string, number> = { participants: addedPeople.length, blobs: newBlobs.length };
    for (const b of rewritten) rows[b.table] = b.rows.length;
    const result: ImportResult = { checked: opts.check === true, works, participants, blobs: { reused: blobs.rows.length - newBlobs.length, added: newBlobs.length }, plugins, rows };
    if (opts.check) return result;

    if (addedPeople.length) await target.put({ table: 'participants', columns: people.columns, rows: addedPeople });
    if (newBlobs.length) await target.put({ table: 'blobs', columns: blobs.columns, rows: newBlobs });
    for (const b of rewritten) if (b.rows.length) await target.put(b);
    for (const p of plugins) await target.notePlugin(p.plugin, p.version, placeOf.get(p.plugin) ?? null);
    await verify(target, rewritten, works, people, participants, blobs, plugins);
    return result;
  });
}

/** 넣은 것을 같은 transaction 안에서 다시 읽어 견준다. 다르면 던져 넣은 것을 모두 버린다. */
async function verify(
  target: TableAppend,
  rewritten: TableBatch[],
  works: ImportedWork[],
  people: { columns: string[]; rows: unknown[][] },
  participants: ImportResult['participants'],
  blobs: { columns: string[]; rows: unknown[][] },
  plugins: ImportResult['plugins'],
): Promise<void> {
  const ids = works.map((w) => w.id);
  const differ: string[] = [];
  for (const b of rewritten) {
    const ordered = (ROW_ORDER_TABLES as readonly string[]).includes(b.table);
    const want = new TableDigest(b.table, b.columns, ordered);
    want.add(b);
    const got = new TableDigest(b.table, b.columns, ordered);
    got.add({ table: b.table, columns: b.columns, rows: await target.select(b.table, b.columns, { column: b.table === 'documents' ? 'id' : 'document', values: ids }) });
    if (got.rows !== want.rows || got.digest() !== want.digest()) differ.push(`${b.table} ${counted(want.rows, 'row')}, read back ${counted(got.rows, 'row')}`);
  }
  // blob 은 넣었든 이미 있었든 파일의 바이트와 같아야 한다
  const [digestAt, contentAt] = [col(blobs.columns, 'digest'), col(blobs.columns, 'content')];
  const stored = new Map((await target.select('blobs', ['digest', 'content'], { column: 'digest', values: blobs.rows.map((r) => r[digestAt]) })).map((r) => [r[0] as string, r[1] as Uint8Array]));
  for (const r of blobs.rows) {
    const s = stored.get(r[digestAt] as string);
    if (!s || !Buffer.from(s).equals(Buffer.from(r[contentAt] as Uint8Array))) differ.push(`blob ${String(r[digestAt]).slice(0, 12)}`);
  }
  const [pid, pkind] = [col(people.columns, 'id'), col(people.columns, 'kind')];
  const kinds = new Map((await target.select('participants', ['id', 'kind'], { column: 'id', values: people.rows.map((r) => r[pid]) })).map((r) => [r[0] as string, r[1] as string]));
  for (const r of people.rows) if (kinds.get(r[pid] as string) !== r[pkind]) differ.push(`participant ${String(r[pid])}`);
  if (participants.mapped.length + participants.added.length !== people.rows.length) differ.push('number of participants');
  const versions = new Map((await target.select('storage_plugins', ['plugin', 'version'])).map((r) => [r[0] as string, r[1] as string]));
  for (const p of plugins) {
    const v = versions.get(p.plugin);
    if (v === undefined || compareVersions(v, p.version) < 0) differ.push(`plugin ${p.plugin}`);
  }
  if (differ.length > 0) throw new TransferError('INVALID_STATE', `What was read back after importing differs from the file (${differ.join('; ')}). Everything added was discarded`, 'import_check_failed');
}
