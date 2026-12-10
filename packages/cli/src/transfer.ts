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
