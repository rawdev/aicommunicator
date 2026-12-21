// aic export 와 aic import(032 2.3절 6번). 켜진 코어의 화면 API 를 사람 키로 부른다. 화면의 [전체 내보내기], [전체 가져오기] 와 같은
// 일이고, 저장소 목록과 다른 저장소(앞 글자가 붙은 작업)는 코어가 안다. 파일은 보통의 AIC SQLite DB 하나다. 작업 하나는 zip 묶음으로도
// 내보내고, 가져오기는 묶음도 받는다(종류는 코어가 파일의 첫 바이트로 가린다).
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ImportResult } from '../../core/src/index.ts';

/** 기본 저장소의 이름(store/routing.ts 의 DEFAULT_STORAGE). 코어는 옛 이름 "기본" 으로 찾아도 기본 저장소를 준다. */
export const DEFAULT_STORAGE_NAME = 'Default';

async function failure(res: Response, what: string): Promise<Error> {
  if (res.status === 401) return new Error('The core did not accept the connection ID. Check that keys.json in the data folder belongs to this core');
  const body = (await res.json().catch(() => ({}))) as { summary?: string; error?: string };
  return new Error(`${what}: ${body.summary ?? body.error ?? `the core answered ${res.status}`}`);
}

/**
 * 그 저장소의 작업물을 모두 out 파일로 받는다. 파일이 있으면 덮어쓰지 않는다. 받다 실패하면 쓰던 파일을 지운다. folderLeft 는 파일에 들지 않은 작업
 * 폴더의 파일 수다(work-folder.md 10절 3번, 옛 코어는 이 머리가 없어 0).
 */
export async function exportViaCore(url: string, key: string, storage: string, out: string): Promise<{ file: string; works: number; bytes: number; largeOriginals: number; folderLeft: number }> {
  if (fs.existsSync(out)) throw new Error(`${out} already exists. It is not overwritten. Give another name`);
  const res = await fetch(`${url}/api/storages/${encodeURIComponent(storage)}/export`, { headers: { authorization: `Bearer ${key}` } });
  // 거절은 JSON 으로 온다
  if (!res.ok || !res.body || !(res.headers.get('content-type') ?? '').includes('sqlite')) throw await failure(res, 'Could not export');
  try {
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), fs.createWriteStream(out, { flags: 'wx' }));
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  }
  // 큰 파일의 원본은 저장소 파일에 들지 않는다. 옛 코어는 이 머리가 없다(0)
  return {
    file: out,
    works: Number(res.headers.get('x-aic-works') ?? 0),
    bytes: fs.statSync(out).size,
    largeOriginals: Number(res.headers.get('x-aic-large-originals') ?? 0),
    folderLeft: Number(res.headers.get('x-aic-folder-left') ?? 0),
  };
}

/**
 * 작업 하나를 결과물과 함께 out 파일로 받는다(032 35절, 화면의 작업 내보내기). 파일이 있으면 덮어쓰지 않는다. 받다 실패하면 쓰던 파일을
 * 지운다. missing 은 결과물이 가리키지만 저장소에 내용이 없는 것의 수다(보통 0). out 이 .zip 으로 끝나면 안내 파일(README.txt), 작업
 * 파일(work.sqlite), 결과물 파일(outputs/)을 담은 zip 묶음을 받고(rawdev 2026-11-25), 아니면 지금처럼 SQLite 파일이다. outputs 와
 * skipped 는 묶음에 넣은 결과물 파일과 내용이 없어 넣지 못한 결과물의 수다. originals 면 묶음에 큰 파일의 원본(originals/)을 넣는다(rawdev
 * 2026-11-25). originalsIncluded 와 originalsLeft 는 넣은 원본과 원본이 있지만 넣지 않은 수다. originalsMissing 은 줄은 원본이 있다고 하는데
 * 코어의 저장소에 원본이 없어 담지 못한 수다(옛 코어는 이 머리가 없어 0). folderFiles 면 묶음에 작업 폴더의 파일(folder/)을 넣는다(work-folder.md
 * 10절 1번). folderIncluded, folderSkipped, folderLeft 는 넣은 수, 폴더에 없거나 기록과 달라 넣지 못한 수, 넣지 않은 수다(SQLite 파일 하나에는 늘
 * 들지 않는다).
 */
export async function exportWorkViaCore(
  url: string,
  key: string,
  document: string,
  out: string,
  opts: { originals?: boolean; folderFiles?: boolean } = {},
): Promise<{
  file: string;
  title: string;
  blobs: number;
  missing: number;
  bytes: number;
  bundle: boolean;
  outputs: number;
  skipped: number;
  originalsIncluded: number;
  originalsLeft: number;
  originalsMissing: number;
  folderIncluded: number;
  folderSkipped: number;
  folderLeft: number;
}> {
  if (fs.existsSync(out)) throw new Error(`${out} already exists. It is not overwritten. Give another name`);
  const bundle = /\.zip$/i.test(out);
  if (opts.originals && !bundle) throw new Error('Originals of large files go only into a zip bundle. Give --out a .zip name');
  if (opts.folderFiles && !bundle) throw new Error('Files of the work folder go only into a zip bundle. Give --out a .zip name');
  const query = bundle ? `?bundle=1${opts.originals ? '&originals=1' : ''}${opts.folderFiles ? '&folder=1' : ''}` : '';
  const res = await fetch(`${url}/api/documents/${encodeURIComponent(document)}/export${query}`, { headers: { authorization: `Bearer ${key}` } });
  // 거절은 JSON 으로 온다. 작업 내보내기를 모르는 옛 코어는 404 다
  if (res.status === 404) throw new Error('Could not export: the running core does not know how to export a work. Restart the core and try again (aic stop, aic start)');
  const type = res.headers.get('content-type') ?? '';
  // 묶음을 모르는 옛 코어는 bundle=1 을 보지 않고 SQLite 파일을 보낸다. 그것을 .zip 이름으로 쓰지 않는다
  if (res.ok && bundle && type.includes('sqlite')) throw new Error('Could not export: the running core does not know zip bundles. Restart the core and try again, or export to a .sqlite name');
  if (!res.ok || !res.body || !type.includes(bundle ? 'zip' : 'sqlite')) throw await failure(res, 'Could not export');
  try {
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), fs.createWriteStream(out, { flags: 'wx' }));
  } catch (e) {
    fs.rmSync(out, { force: true });
    throw e;
  }
  return {
    file: out,
    title: decodeURIComponent(res.headers.get('x-aic-title') ?? ''),
    blobs: Number(res.headers.get('x-aic-blobs') ?? 0),
    missing: Number(res.headers.get('x-aic-missing') ?? 0),
    bytes: fs.statSync(out).size,
    bundle,
    outputs: Number(res.headers.get('x-aic-outputs') ?? 0),
    skipped: Number(res.headers.get('x-aic-skipped') ?? 0),
    originalsIncluded: Number(res.headers.get('x-aic-originals') ?? 0),
    originalsLeft: Number(res.headers.get('x-aic-originals-left') ?? 0),
    originalsMissing: Number(res.headers.get('x-aic-originals-missing') ?? 0),
    folderIncluded: Number(res.headers.get('x-aic-folder') ?? 0),
    folderSkipped: Number(res.headers.get('x-aic-folder-skipped') ?? 0),
    folderLeft: Number(res.headers.get('x-aic-folder-left') ?? 0),
  };
}

/** file 의 작업물을 모두 그 저장소에 더한다. check 면 아무것도 넣지 않고 무엇을 할지만 받는다. */
export async function importViaCore(url: string, key: string, storage: string, file: string, check: boolean): Promise<ImportResult> {
  if (!fs.existsSync(file)) throw new Error(`The file to import does not exist: ${file}`);
  const res = await fetch(`${url}/api/storages/${encodeURIComponent(storage)}/import${check ? '?check=1' : ''}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/octet-stream' },
    body: await fs.openAsBlob(file),
  });
  const body = (await res.clone().json().catch(() => ({}))) as { ok?: boolean; result?: ImportResult };
  if (!res.ok || body.ok !== true || !body.result) throw await failure(res, check ? 'This file cannot be imported' : 'Could not import. The storage is unchanged');
  return body.result;
}

/** 가져올 것이나 가져온 것을 사람이 읽는 줄로. */
export function importLines(r: ImportResult, storage: string): string[] {
  const lines = [r.checked ? `Will add ${r.works.length} work(s) to storage ${storage}.` : `Added ${r.works.length} work(s) to storage ${storage}.`];
  if (r.upgradedFrom !== undefined) lines.push(`This file was exported by an older version of aic (schema ${r.upgradedFrom}). A copy ${r.checked ? 'will be' : 'was'} upgraded to the current version and imported. The file you gave is not changed.`);
  for (const w of r.works) {
    const notes = [];
    if (w.renamed) notes.push(`renamed to "${w.title}" because the name was taken`);
    if (w.newId) notes.push(`added as ${w.id} because id ${w.from} already exists`);
    lines.push(`  ${w.originalTitle} (${w.id})${notes.length ? `: ${notes.join(', ')}` : ''}`);
  }
  if (r.participants.added.length) lines.push(`${r.checked ? 'Will add' : 'Added'} participants not in this storage: ${r.participants.added.map((p) => `${p.name}(${p.id})`).join(', ')}.`);
  const listed = r.plugins.filter((p) => p.action !== 'kept');
  if (listed.length) lines.push(`${r.checked ? 'Will record' : 'Recorded'} ${listed.map((p) => `${p.plugin} ${p.version}`).join(', ')} in the plugin list. The core downloads plugins that are not on this computer.`);
  lines.push(`Adds ${r.blobs.added} blob(s) and reuses ${r.blobs.reused} that already exist. Connection IDs are not imported.`);
  if (r.originals?.stored) lines.push(`${r.checked ? 'Will unpack' : 'Unpacked'} ${r.originals.stored} original(s) of large files from the bundle into this storage.`);
  if (r.originals?.missing) lines.push(`${r.originals.missing} large file(s) came without originals, so they ${r.checked ? 'will be' : 'were'} recorded as having no original. A reduced image is used if there is one.`);
  // 묶음의 작업 폴더 파일(folder/, work-folder.md 10절 2번)
  if (r.folder) {
    if (r.checked) lines.push(`Will put ${r.folder.files} file(s) of the work folder (${(r.folder.bytes / 1024 / 1024).toFixed(1)}MB) in the work folder of the new work.`);
    for (const f of r.folder.folders ?? []) lines.push(`Put ${r.folder.files} file(s) of the work folder in ${f.path}, the work folder of ${f.work} on this computer.`);
    if (r.folder.skipped) lines.push(`${r.folder.skipped} entr${r.folder.skipped === 1 ? 'y' : 'ies'} in folder/ ${r.checked ? 'will be' : 'were'} left out because the work does not record them.`);
    if (r.folder.error) lines.push(`The work was added, but its work folder could not be set: ${r.folder.error}. Set it with aic folder <work id> <folder>.`);
  }
  return lines;
}

// ---- 다른 컴퓨터에서 이어 하기 묶음(draft_work_handoff.md) ----

/** 코어의 JSON 답. 거절이면 summary 로 던진다. */
async function answer<T>(res: Response, what: string, pick: (body: Record<string, unknown>) => T | undefined): Promise<T> {
  const body = (await res.clone().json().catch(() => ({}))) as Record<string, unknown>;
  const value = body.ok === true ? pick(body) : undefined;
  if (res.status === 404) throw new Error(`${what}: the running core does not know bundles for continuing on another computer. Restart the core and try again (aic stop, aic start)`);
  if (!res.ok || value === undefined) {
    const e = await failure(res, what);
    // 화면처럼 까닭(reason)을 지녀 명령이 다음 할 일을 고른다(비밀번호 묻기)
    throw Object.assign(e, { reason: typeof body.reason === 'string' ? body.reason : undefined });
  }
  return value;
}

/** 이어 하기 묶음으로 내보낸 결과(core 의 HandoffExportResult 에서 사람에게 알리는 것). */
export interface HandoffExportView {
  file: string;
  title: string;
  bytes: number;
  files: number;
  fileBytes: number;
  skipped: { secret: number; hiddenFolders: number; links: number; names: number };
  sqlite: boolean;
  folder: boolean;
  storage: { kind: string; name: string; host?: string; port?: number; database?: string; user?: string };
}

/** 작업 하나를 이어 하기 묶음 out 으로 만든다(aic export <작업 id> --handoff --out <파일>). 코어가 그 파일에 바로 쓴다. 파일이 있으면 덮어쓰지 않는다. */
export async function exportHandoffViaCore(url: string, key: string, document: string, out: string): Promise<HandoffExportView> {
  if (fs.existsSync(out)) throw new Error(`${out} already exists. It is not overwritten. Give another name`);
  const res = await fetch(`${url}/api/documents/${encodeURIComponent(document)}/handoff`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ out }),
  });
  return answer(res, 'Could not export', (b) => b.result as HandoffExportView | undefined);
}

/** 내보낸 결과를 사람이 읽는 줄로(5절). 묶음에 든 DB 의 호스트와 사용자 이름을 알린다(8절 C). */
export function handoffExportLines(r: HandoffExportView): string[] {
  const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
  const lines = [`Exported: work "${r.title}" to ${r.file} (${mb(r.bytes)}MB) to continue on another computer.`];
  lines.push(r.folder ? `Put ${r.files} file(s) of the work folder (${mb(r.fileBytes)}MB) in folder/.` : 'No work folder is set for this work on this computer, so no files of a work folder are in the bundle.');
  const left = [
    r.skipped.secret ? `${r.skipped.secret} file(s) that may hold keys or passwords` : '',
    r.skipped.hiddenFolders ? `${r.skipped.hiddenFolders} folder(s) whose name starts with a dot (such as .git)` : '',
    r.skipped.links ? `${r.skipped.links} link(s) or junction(s)` : '',
    r.skipped.names ? `${r.skipped.names} file(s) whose names cannot be used on other computers` : '',
  ].filter(Boolean);
  if (left.length) lines.push(`Left out: ${left.join(', ')}.`);
  if (r.sqlite) lines.push('The work is in a SQLite storage, so a copy of the work (work.sqlite) is in the bundle. The other computer imports it as a new copy.');
  else lines.push(`Note: the bundle has the host and user name of the database (${r.storage.user}@${r.storage.host}:${r.storage.port}/${r.storage.database}), but no password. Anyone you give it to can see them.`);
  lines.push('On the other computer, import it with aic import <file> or the import button on the screen.');
  return lines;
}

/** 확인 단계의 답(core 의 HandoffPlan). */
export interface HandoffPlanView {
  work: { id: string; title: string; local: string | null };
  exportedOn: string;
  storage: { kind: string; name: string; host?: string; port?: number; database?: string; user?: string; registered: string | null; needsPassword: boolean; passwordChecked: boolean; newCopy: boolean };
  files: number;
  bytes: number;
  folder: { path: string; current: boolean; exists: boolean; empty: boolean; counts: { new: number; same: number; different: number }; bytes: number; problem: { reason: string; summary: string } | null };
  ready: boolean;
}

/** 가져온 결과(core 의 HandoffImportResult). */
export interface HandoffImportView {
  work: { id: string; title: string };
  storage: { name: string; registered: boolean; newCopy: boolean };
  folder: { path: string; counts: { new: number; same: number; different: number }; placed: number; replaced: number; replacedTo: string | null };
}

/** 이어 하기 묶음의 확인 단계(aic import). 코어는 이 컴퓨터의 파일 file 을 그 자리에서 읽는다(올리지 않는다). */
export async function checkHandoffViaCore(url: string, key: string, file: string, opts: { folder?: string; password?: string } = {}): Promise<HandoffPlanView> {
  const res = await fetch(`${url}/api/handoff/check`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ file, ...opts }),
  });
  return answer(res, 'This bundle cannot be imported', (b) => b.plan as HandoffPlanView | undefined);
}

/** 이어 하기 묶음을 가져온다(aic import). */
export async function importHandoffViaCore(url: string, key: string, file: string, opts: { folder: string; password?: string }): Promise<HandoffImportView> {
  const res = await fetch(`${url}/api/handoff/import`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ file, ...opts }),
  });
  return answer(res, 'Could not import. Nothing in the folder was changed unless it says so', (b) => b.result as HandoffImportView | undefined);
}

/** 확인 단계를 사람이 읽는 줄로. */
export function handoffPlanLines(p: HandoffPlanView): string[] {
  const s = p.storage;
  const lines = [`Bundle to continue work "${p.work.title}" (${p.work.id}), exported on ${p.exportedOn}.`];
  if (s.newCopy) lines.push('The work was in a SQLite storage. It will be added to the default storage of this computer as a new copy.');
  else {
    lines.push(`Database: ${s.user}@${s.host}:${s.port}/${s.database}.`);
    lines.push(s.registered ? `It is registered on this computer as storage "${s.registered}". The same work (${p.work.local}) will be opened.` : 'It is not registered on this computer. Its password is needed to register it.');
  }
  const c = p.folder.counts;
  lines.push(`Folder: ${p.folder.path}${p.folder.current ? ' (the work folder of this work on this computer)' : ''}.`);
  if (p.folder.problem) lines.push(`This folder cannot be used: ${p.folder.problem.summary}. Choose another folder with --folder <folder>.`);
  else {
    lines.push(`${c.new} new file(s), ${c.same} file(s) already the same, ${c.different} file(s) that differ.`);
    if (c.different) lines.push('Files that differ will be replaced by the ones in the bundle. The old ones are moved to aic-replaced/ in the folder.');
    lines.push('Files that are only in this folder are kept.');
  }
  return lines;
}

/** 가져온 결과를 사람이 읽는 줄로. */
export function handoffImportLines(r: HandoffImportView): string[] {
  const lines = [`Imported: work "${r.work.title}" (${r.work.id}) uses ${r.folder.path} as its work folder on this computer.`];
  if (r.storage.registered) lines.push(`Registered the database as storage "${r.storage.name}". The connection address is kept in the secrets file of this computer.`);
  if (r.storage.newCopy) lines.push(`Added the work to storage "${r.storage.name}" as a new copy.`);
  lines.push(`Put ${r.folder.placed} file(s) in the folder.${r.folder.replaced ? ` Moved ${r.folder.replaced} old file(s) to ${r.folder.replacedTo}.` : ''}`);
  return lines;
}
