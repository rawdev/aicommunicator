// 다른 컴퓨터에서 이어 하기 묶음의 내보내기와 가져오기를 코어의 저장소 목록, 작업 폴더와 잇는다(draft_work_handoff.md 3절, 6절). 묶음의 모양과 믿지 않는
// 입력의 검사는 store/handoff.ts 가 한다. 여기서는 받는 컴퓨터의 어느 저장소와 작업인지, 비밀번호가 필요한지, 어느 폴더에 풀지를 정한다. 사람의 화면과
// aic export, aic import 만 부른다(server.ts 가 사람 키와 이 컴퓨터의 연결인지를 먼저 본다). 비밀번호는 이 요청에만 쓰고 등록할 때 접속 주소로 비밀 파일에
// 둔다. 어느 응답과 거절 글에도 비밀번호와 접속 주소를 싣지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { AicError } from '../engine/engine.ts';
import type { WorkFolders } from '../files/folder.ts';
import type { BundleLimits, ZipWriteOptions } from '../store/bundle.ts';
import {
  compareFolder,
  descriptorDsn,
  exportHandoff,
  needSpace,
  placeFiles,
  readHandoff,
  replacedStamp,
  serverDescriptor,
  stageFiles,
  storageFacts,
  type FileState,
  type FolderCompare,
  type HandoffExportResult,
  type HandoffManifest,
  type HandoffStorage,
  type ServerHandoffStorage,
} from '../store/handoff.ts';
import type { RoutedStorage, StorageSlot } from '../store/routing.ts';
import { StorageRequestError, type StorageCatalog } from '../store/storages.ts';
import type { Storage } from '../store/store.ts';
import { importStorage, TransferError, type ImportResult } from '../store/transfer.ts';

/** 묶음을 다루는 데 필요한 코어의 것. */
export interface HandoffDeps {
  places: RoutedStorage;
  folders: WorkFolders;
  /** 저장소 목록. 없는 코어(시험)는 서버 DB 의 묶음을 다루지 못한다. */
  catalog?: StorageCatalog;
  /** SQLite 작업을 기본 저장소에 새 사본으로 넣은 뒤 부른다(새 참여자 넣기, 없는 플러그인 받기, 화면 알리기). */
  afterImport?: (slot: StorageSlot, result: ImportResult) => Promise<void>;
  limits?: Partial<BundleLimits>;
  now?: () => Date;
}

/** 그 저장소에서 작업의 상태(6절 2번). */
type WorkState = 'ok' | 'missing' | 'trashed' | 'purged';

async function workState(storage: Storage, id: string): Promise<WorkState> {
  const removed = (await storage.removedDocuments()).find((d) => d.id === id);
  if (removed) return removed.purgedAt ? 'purged' : 'trashed';
  const doc = await storage.transaction(id, (tx) => tx.document(), { readOnly: true }).catch(() => null);
  return doc ? 'ok' : 'missing';
}

/** 작업이 그 저장소에 없거나 휴지통에 있거나 영구 삭제되었으면 거절한다. */
function requireWork(state: WorkState, m: HandoffManifest): void {
  if (state === 'ok') return;
  const s = m.storage as ServerHandoffStorage;
  const where = `in database ${s.database} on ${s.host}`;
  const text: Record<Exclude<WorkState, 'ok'>, string> = {
    missing: `Work "${m.work.title}" (${m.work.id}) is not ${where}, so it was not imported`,
    trashed: `Work "${m.work.title}" (${m.work.id}) is in the trash ${where}. Restore it from the trash first, then import again`,
    purged: `Work "${m.work.title}" (${m.work.id}) was deleted permanently ${where}, so it cannot be continued`,
  };
  throw new TransferError('INVALID_STATE', text[state], `handoff_work_${state}`, { work: m.work.id, title: m.work.title });
}

/** 이어 하기 묶음으로 내보낸다(3절). 보관 작업은 원래 작업의 폴더를 쓰므로 원래 작업을 내보내게 한다. */
export async function exportHandoffWork(deps: HandoffDeps, documentId: string, file: string, zip?: ZipWriteOptions): Promise<HandoffExportResult> {
  const { slot, inner } = deps.places.route(documentId);
  if (!slot.storage) throw new AicError('INVALID_STATE', `Storage ${slot.name} is not open`, 'storage_closed', undefined, { name: slot.name });
  const owner = await deps.folders.ownerOf(documentId);
  if (owner !== documentId) {
    throw new AicError('INVALID_INPUT', `${documentId} is an archive work. It uses the work folder of its original work ${owner}, so export ${owner} to continue on another computer`, 'handoff_archive', undefined, { original: owner });
  }
  let storage: HandoffStorage;
  if (slot.kind === 'sqlite') storage = { kind: 'sqlite', name: slot.name, prefix: slot.prefix };
  else {
    const server = deps.catalog?.serverDsnOf(slot.name);
    if (!server) throw new AicError('INVALID_STATE', `The connection of storage ${slot.name} is not known on this computer, so the bundle was not made`, 'handoff_storage_unknown', undefined, { name: slot.name });
    storage = serverDescriptor(server.kind, server.dsn, slot.name, slot.prefix);
  }
  const set = await deps.folders.folderOf(documentId);
  const folder = set ? await deps.folders.realFolder(set) : null;
  return exportHandoff(slot.storage, inner, file, { storage, folder, now: deps.now?.(), tmpDir: tmpRoot(deps), ...(zip ? { zip } : {}) });
}

/** 임시 파일을 둘 곳(data 폴더 안). 큰 작업 파일과 원본이 이 컴퓨터의 임시 폴더(작을 수 있다)에 쌓이지 않게 한다. */
function tmpRoot(deps: HandoffDeps): string {
  const dir = path.join(deps.folders.data, 'handoff-tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 받는 컴퓨터의 저장소. registered 는 같은 곳으로 등록된 저장소, dsn 은 비밀번호 없이 만든 접속 주소다(SQLite 면 기본 저장소). */
interface Resolved {
  manifest: HandoffManifest;
  slot: StorageSlot | null;
  server: ServerHandoffStorage | null;
  keyDsn: string | null;
}

function resolve(deps: HandoffDeps, manifest: HandoffManifest): Resolved {
  const s = manifest.storage;
  if (s.kind === 'sqlite') return { manifest, slot: deps.places.main, server: null, keyDsn: null };
  if (!deps.catalog) throw new TransferError('INVALID_STATE', 'This core does not add storages, so a work in a database server cannot be continued here', 'handoff_no_catalog');
  const keyDsn = descriptorDsn(s, '');
  return { manifest, slot: deps.catalog.findServer(s.kind, keyDsn), server: s, keyDsn };
}

/** 확인 단계와 가져오기의 결과에 싣는 받는 폴더. */
export interface HandoffFolderView {
  path: string;
  /** 이 컴퓨터에 그 작업의 폴더가 이미 정해져 있어 그것을 기본값으로 보였는가. */
  current: boolean;
  exists: boolean;
  empty: boolean;
  counts: Record<FileState, number>;
  /** 새로 쓰거나 바꿀 바이트 합. */
  bytes: number;
  /** 이 폴더를 쓸 수 없는 까닭. 화면은 다른 폴더를 고르게 한다. */
  problem: { reason: string; summary: string; details?: unknown } | null;
}

/** 확인 단계의 결과(6절, check=1). */
export interface HandoffPlan {
  work: { id: string; title: string; local: string | null };
  exportedOn: string;
  storage: ReturnType<typeof storageFacts> & {
    /** 같은 곳으로 등록된 이 컴퓨터의 저장소 이름. 없으면 null 이고 비밀번호가 필요하다. */
    registered: string | null;
    needsPassword: boolean;
    /** 확인 단계에 비밀번호를 받아 열어 보았는가. */
    passwordChecked: boolean;
    /** SQLite 저장소의 작업이라 기본 저장소에 새 사본으로 들어가는가. */
    newCopy: boolean;
  };
  files: number;
  bytes: number;
  folder: HandoffFolderView;
  /** 지금 가져오기를 눌러도 되는가(폴더에 문제가 없고 비밀번호가 필요 없거나 받았다). */
  ready: boolean;
}

/** 폴더의 문제를 화면이 고른 언어의 글로 만들 모양으로. 다른 오류는 그대로 던진다. */
function folderProblem(e: unknown): HandoffFolderView['problem'] {
  if (e instanceof AicError || e instanceof TransferError) return { reason: e.reason ?? 'folder_refused', summary: e.message, ...(e.details ? { details: e.details } : {}) };
  throw e;
}

/** 이 컴퓨터에서 그 작업의 코어 밖 id. 저장소가 등록되어 있고 작업이 있을 때만 안다. */
function localId(deps: HandoffDeps, r: Resolved): string | null {
  return r.server && r.slot ? deps.places.outerId(r.slot, r.manifest.work.id) : null;
}

/** 폴더를 정하지 않았을 때 보일 받는 폴더(6절 3번). 이 컴퓨터에 정한 폴더가 있으면 그것, 아니면 data 폴더의 works/ 아래다. */
async function defaultTarget(deps: HandoffDeps, r: Resolved, local: string | null): Promise<{ path: string; current: boolean }> {
  if (local) {
    const set = await deps.folders.folderOf(local).catch(() => null);
    if (set) return { path: set, current: true };
    return { path: deps.folders.defaultFolder(local), current: false };
  }
  if (r.server && r.keyDsn && deps.catalog) return { path: deps.folders.defaultFolder(`${deps.catalog.nextPrefix(r.server.kind, r.keyDsn)}~${r.manifest.work.id}`), current: false };
  // SQLite 작업은 새 id 를 가져올 때 받는다. 작업 이름으로 짓고, 쓰는 폴더가 있으면 " (2)" 를 붙인다
  const base = deps.folders.defaultFolder(r.manifest.work.title.slice(0, 60) || r.manifest.work.id);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? base : `${base} (${n})`;
    const inside = await fs.promises.readdir(candidate).catch(() => null);
    if (inside === null || inside.length === 0) return { path: candidate, current: false };
  }
  return { path: base, current: false };
}

/** 받는 폴더를 보고 묶음과 견준다. 쓸 수 없는 폴더면 problem 에 까닭을 담는다. */
async function viewFolder(deps: HandoffDeps, owner: string | null, given: string, current: boolean, m: HandoffManifest): Promise<{ view: HandoffFolderView; compare: FolderCompare | null }> {
  const blank = { new: 0, same: 0, different: 0 };
  try {
    const { wanted } = await deps.folders.checkFolder(owner, given);
    const compare = await compareFolder(wanted, m.files);
    // 표시 파일이 이 코어가 모르는 작업의 것이면 다른 컴퓨터에서 온 폴더일 수 있다. setFolder 처럼 새로 쓴다
    return { view: { path: wanted, current, exists: compare.exists, empty: compare.empty, counts: compare.counts, bytes: compare.bytes, problem: null }, compare };
  } catch (e) {
    return { view: { path: given, current, exists: false, empty: true, counts: blank, bytes: 0, problem: folderProblem(e) }, compare: null };
  }
}

/** 확인 단계(6절, check=1). 아무것도 바꾸지 않는다. 비밀번호를 주면 그것으로 열어 작업이 있는지까지 본다(등록하지 않는다). */
export async function checkHandoff(deps: HandoffDeps, file: string, input: { folder?: string; password?: string } = {}): Promise<HandoffPlan> {
  const manifest = await readHandoff(file, deps.limits);
  const r = resolve(deps, manifest);
  let passwordChecked = false;
  if (r.server) {
    if (r.slot) {
      if (!r.slot.storage) throw new TransferError('INVALID_STATE', `Storage ${r.slot.name} is registered on this computer but could not be opened. Open it again in the overall settings, then try again`, 'storage_closed', { name: r.slot.name });
      requireWork(await workState(r.slot.storage, manifest.work.id), manifest);
    } else if (input.password) {
      requireWork(await deps.catalog!.withServer(descriptorDsn(r.server, input.password), (s) => workState(s, manifest.work.id)), manifest);
      passwordChecked = true;
    }
  }
  const local = localId(deps, r);
  const target = input.folder ? { path: input.folder, current: false } : await defaultTarget(deps, r, local);
  const { view } = await viewFolder(deps, local, target.path, target.current, manifest);
  const needsPassword = r.server !== null && r.slot === null;
  return {
    work: { id: manifest.work.id, title: manifest.work.title, local },
    exportedOn: manifest.exportedOn,
    storage: { ...storageFacts(manifest.storage), registered: r.server ? (r.slot?.name ?? null) : null, needsPassword, passwordChecked, newCopy: r.server === null },
    files: manifest.files.length,
    bytes: manifest.files.reduce((n, f) => n + f.size, 0),
    folder: view,
    ready: view.problem === null && (!needsPassword || Boolean(input.password)),
  };
}

/** 가져온 결과(6절). */
export interface HandoffImportResult {
  work: { id: string; title: string };
  storage: { name: string; registered: boolean; newCopy: boolean };
  folder: { path: string; counts: Record<FileState, number>; placed: number; replaced: number; replacedTo: string | null };
  /** SQLite 작업을 새 사본으로 넣은 결과. */
  imported?: ImportResult;
}

/**
 * 가져온다(6절). 순서: 묶음 확인, 저장소와 작업 확인, 받는 폴더 확인과 견주기, data 폴더 안의 빈 임시 폴더에 새 파일과 다른 파일을 풀어 크기와 sha256 확인,
 * (서버 DB 가 등록되지 않았으면) 비밀번호로 열어 작업을 본 뒤 등록, (SQLite 면) 새 사본으로 넣기, 받는 폴더에 두기(다른 파일의 원래 것은 aic-replaced/),
 * 그 폴더를 이 컴퓨터의 작업 폴더로 정하기. 서버 DB 의 작업에는 revision 을 만들지 않는다. 실패하면 임시 폴더를 지운다.
 */
export async function importHandoff(deps: HandoffDeps, file: string, input: { folder: string; password?: string }): Promise<HandoffImportResult> {
  if (typeof input.folder !== 'string' || !input.folder) throw new TransferError('INVALID_INPUT', 'Choose the folder to put the files in', 'folder_required');
  const manifest = await readHandoff(file, deps.limits);
  const r = resolve(deps, manifest);
  if (r.server) {
    if (r.slot) {
      if (!r.slot.storage) throw new TransferError('INVALID_STATE', `Storage ${r.slot.name} is registered on this computer but could not be opened. Open it again in the overall settings, then try again`, 'storage_closed', { name: r.slot.name });
      requireWork(await workState(r.slot.storage, manifest.work.id), manifest);
    } else if (!input.password) {
      throw new TransferError('INVALID_INPUT', 'The database of this work is not registered on this computer. Enter its password', 'handoff_password_needed');
    }
  }
  let local = localId(deps, r);
  const first = await viewFolder(deps, local, input.folder, false, manifest);
  if (first.view.problem || !first.compare) throw new TransferError('INVALID_INPUT', first.view.problem?.summary ?? 'The folder cannot be used', first.view.problem?.reason ?? 'folder_refused', (first.view.problem?.details as Record<string, unknown> | undefined) ?? {});
  const target = first.view.path;
  const items = first.compare.items;
  const stage = await deps.folders.stageImport();
  try {
    await stageFiles(file, stage, items, deps.limits);
    // 받는 폴더가 data 폴더와 다른 드라이브면 옮길 때 복사하므로 그쪽 공간도 본다
    await needSpace(fs.existsSync(target) ? target : path.dirname(target), first.compare.bytes, 'Putting the files in the folder');
    let registered = false;
    let slot = r.slot;
    let imported: ImportResult | undefined;
    if (r.server && !slot) {
      const view = await deps.catalog!.addServerFromHandoff(r.server.kind, descriptorDsn(r.server, input.password!), r.server.name, async (s) => requireWork(await workState(s, manifest.work.id), manifest));
      slot = deps.places.slot(view.name) ?? null;
      if (!slot) throw new TransferError('INVALID_STATE', `Storage ${view.name} was registered but is not in the list`);
      registered = true;
      local = deps.places.outerId(slot, manifest.work.id);
    }
    if (!r.server) {
      // SQLite 작업은 지금의 작업 가져오기처럼 기본 저장소에 새 사본으로 넣는다(6절 2번). 작업 폴더는 아래에서 이 묶음의 방식으로 푼다
      const main = deps.places.main;
      imported = await importStorage(main.storage, file, { tmpDir: tmpRoot(deps), limits: deps.limits, handoff: true });
      const work = imported.works[0];
      if (!work) throw new TransferError('INVALID_STATE', 'The work file in the bundle has no work');
      local = deps.places.outerId(main, work.id);
      await deps.afterImport?.(main, imported);
    }
    const owner = local!;
    // 등록하거나 넣는 사이 폴더가 바뀌었을 수 있다. 같은 검사를 이 작업으로 다시 한다
    await deps.folders.checkFolder(owner, target);
    const stamp = replacedStamp(deps.now?.() ?? new Date());
    const placed = await placeFiles(stage, target, items, stamp);
    const set = await deps.folders.setFolder(owner, target);
    const title = imported?.works[0]?.title ?? manifest.work.title;
    return {
      work: { id: owner, title },
      storage: { name: slot?.name ?? deps.places.main.name, registered, newCopy: !r.server },
      folder: { path: set.folder, counts: first.compare.counts, ...placed },
      ...(imported ? { imported } : {}),
    };
  } catch (e) {
    if (e instanceof StorageRequestError) throw new TransferError('INVALID_INPUT', e.message, e.reason, (e.details as Record<string, unknown> | undefined) ?? {});
    throw e;
  } finally {
    await deps.folders.discardStaged(stage).catch(() => undefined);
  }
}
