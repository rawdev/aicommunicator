// 화면과 작업 폴더의 파일 하나 맞추기(draft_file_sync.md, rawdev 2026-12-18 "일단 코어에 기능은 두고 점차 지원 플러그인 확대해 가는 방향으로 가자").
// 연결은 화면마다 하나인 공통 record(type sync, owner 없음, id sync1)이고 history 에 남으므로 restore 와 사람의 되돌리기가 연결을 만들고 끊은 것도
// 되돌린다. 맞추기는 파일 쪽 해시와 화면 쪽 해시를 연결의 두 기준(fileBase, screenBase)과 견주어 정한다(4.1절). 파일만 바뀌었으면 플러그인의
// syncFrom 으로 가져오고, 화면만 바뀌었으면 syncText 의 글을 파일에 쓰고, 둘 다 바뀌었으면 아무것도 하지 않고 sync_conflict 로 거절한다. 파일 수정
// 시각과 revision 번호는 판단에 쓰지 않는다. 코어는 파일을 지켜보지 않는다. AI 의 sync_file 이나 사람의 [맞추기] 로만 맞추고(6절 1번), 읽기와 작업을
// 열 때 바뀐 것을 알아채면 알리기만 한다(6절 2번). 코어가 aic- 폴더 밖에 쓰는 것은 사람이나 AI 가 연결한 이 파일뿐이다(9절 1번).
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, type OperationFail, type OperationOk, type RecordId, type SyncFileCause } from '@aic/protocol';
import type { StateSnapshot, SyncDeclaration } from '@aic/plugin-sdk';
import { AicError, pluginSnapshot, type Engine, type Importer, type RequestContext } from '../engine/engine.ts';
import type { StateView } from '../history/history.ts';
import type { Reads } from '../reads/reads.ts';
import type { LoadedPlugin } from '../runner/runner.ts';
import type { ChangeRow, DocTx } from '../store/store.ts';
import { commitOf, isInside, MARKER_FILE, relativeOf, samePlace, secretFileError, secretPathProblem, writeAtomic, writtenByCore, type WorkFolders } from './folder.ts';
import { changedLinesOf, fileBytes, isSyncRecord, readFileText, syncDecision, syncLimit, SYNC_MAX_BYTES, SYNC_PREFIX, SYNC_TYPE, textHash, type FileText, type SyncContent } from './sync-text.ts';

/** sync_file 과 화면의 [맞추기] 가 주는 것(2절 2번). path 는 처음 연결할 때만, prefer 는 사람이 고른 때만 준다. */
export interface SyncInput {
  instance?: string;
  path?: string;
  prefer?: 'file' | 'screen';
  unlink?: boolean;
  humanWords?: string;
}

/** 맞추기가 한 일. none 은 이미 맞았다는 것이다. */
export type SyncAction = 'none' | 'linked' | 'imported' | 'wrote' | 'unlinked';

/** 성공 답의 sync 칸. note 는 가져오며 화면의 글 모양이 파일과 달라졌을 때의 알림이다(5.2절). */
export interface SyncResult {
  link: RecordId;
  instance: RecordId;
  path: string;
  action: SyncAction;
  commit?: string;
  note?: string;
}

/** 화면에 보이는 연결 하나(GET .../sync). file 은 코어가 지금 본 파일 쪽 상태다. 화면 쪽은 [맞추기] 를 누를 때 본다. */
export interface SyncLinkView {
  link: RecordId;
  instance: RecordId;
  path: string;
  file: 'same' | 'changed' | 'missing' | 'unknown';
}

/** 파일과 맞출 수 있는 화면 하나(FileSync.screens). */
export interface SyncScreenView {
  instance: RecordId;
  title: string | null;
  package: string;
  extensions: string[];
  write: boolean;
}

/** 지금 상태의 연결 record 들. id 차례다. */
function linksIn(view: StateView): Array<{ id: RecordId; content: SyncContent; rev: string }> {
  return [...view.values()]
    .filter((r) => isSyncRecord(r))
    .map((r) => ({ id: r.id, content: r.content as SyncContent, rev: r.rev }))
    .sort((a, b) => Number(a.id.slice(SYNC_PREFIX.length)) - Number(b.id.slice(SYNC_PREFIX.length)));
}

/** 경로의 비교. Windows 는 대소문자를 가리지 않는다. */
const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** 읽기에서 본 파일마다의 크기, 수정 시각, 파일 쪽 해시. 작업 폴더(코어에 하나)마다 둔다. 알림이 파일을 다시 읽지 않게 한다(4.1절). */
const seenFiles = new WeakMap<WorkFolders, Map<string, { size: number; mtimeMs: number; hash: string | null }>>();

/** 한 번의 맞추기가 저장 작업 밖에서 읽은 것. */
interface Looked {
  instance: RecordId;
  link: { id: RecordId; content: SyncContent; rev: string } | null;
  plugin: LoadedPlugin;
  decl: SyncDeclaration;
  screen: { text: string; hash: string };
  /** 둘 다 바뀌었을 때 견줄 지난 맞추기의 화면 쪽 글. 해시가 screenBase 와 같을 때만 있다. */
  base: string | null;
  latest: string;
}

/** 파일 쪽. 없으면 null 이다. */
interface FileSide {
  file: string;
  text: FileText;
  hash: string;
}

/**
 * 저장 작업 밖에서 읽는 연결과 화면은 사람의 화면과 같은 상태(다른 참여자의 아직 공통에 들지 않은 변경을 얹은 것, Reads.screenState)에서 본다. AI 가
 * 연결하고 가져온 것을 사람이 바로 [맞추기] 할 수 있게 하려는 것이다. 맞추기는 기준을 가장 마지막 revision 으로 두므로 저장 작업 안에서는 그것이
 * 합쳐진 상태(참여자의 상태)에서 다시 본다.
 */
export class FileSync {
  constructor(
    private readonly engine: Engine,
    private readonly reads: Reads,
  ) {}

  private folders(): WorkFolders {
    const folders = this.engine.workFolders;
    if (!folders) throw new AicError('INVALID_STATE', 'This core does not use work folders, so it cannot sync a screen with a file', 'folder_unavailable');
    return folders;
  }

  /** 맞추기 하나(4절). 저장 작업 밖의 거절도 다른 쓰기와 같은 거절 모양으로 돌려준다. */
  async sync(ctx: RequestContext, input: SyncInput): Promise<(OperationOk & { sync: SyncResult }) | { ok: true; sync: SyncResult; summary: string } | OperationFail> {
    try {
      return await this.run(ctx, input);
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  private async run(ctx: RequestContext, input: SyncInput) {
    if (input.prefer !== undefined && input.prefer !== 'file' && input.prefer !== 'screen') throw new AicError('INVALID_INPUT', 'prefer is "file" or "screen"');
    if (input.unlink && (input.path !== undefined || input.prefer !== undefined)) throw new AicError('INVALID_INPUT', 'unlink removes the link only, so do not give path or prefer with it');
    const folders = this.folders();
    const kind = await this.engine.storage.transaction(ctx.documentId, async (tx) => (await tx.participant(ctx.participant))?.kind ?? null, { readOnly: true });
    // AI 는 사람이 고른 말이 있을 때만 prefer 를 쓴다(4.2절)
    if (input.prefer && kind !== 'human' && !input.humanWords?.trim()) {
      throw new AicError('INVALID_INPUT', 'prefer is only for the side the person chose. Ask the person which side to keep and put their words in human_words', 'human_words_required');
    }
    if (input.unlink) return this.unlink(ctx, input);
    const looked = await this.look(ctx, input);
    const set = await folders.folderOf(ctx.documentId);
    if (!set) {
      throw new AicError('INVALID_STATE', 'This work has no work folder on this computer, so there is no linked file to sync. The person sets the folder on the screen, or you set it with set_work_folder when they ask', 'folder_not_set');
    }
    const folder = await folders.realFolder(set);
    const rel = looked.link ? looked.link.content.path : await this.newPath(ctx, folder, input.path!, looked);
    const limit = syncLimit(looked.decl.maxBytes);
    const file = await this.readFile(folders, folder, rel, limit);
    const where = `screen ${looked.instance}`;
    if (!looked.link) return this.first(ctx, input, looked, folder, rel, file, limit);
    const link = looked.link;
    if (!file) {
      // 파일이 없어졌으면 다시 만들지는 사람이 정한다(4.3절 5번)
      if (input.prefer !== 'screen') {
        throw new AicError(
          'INVALID_STATE',
          `The file ${rel} linked to ${where} is not in the work folder. Nothing was changed. Ask the person: sync_file with prefer "screen" writes the screen to that path again, and unlink: true removes the link`,
          'sync_file_missing',
          undefined,
          { path: rel },
        );
      }
      return this.write(ctx, input, looked, folder, rel, null, limit, link.content);
    }
    const fileChanged = file.hash !== link.content.fileBase;
    const screenChanged = looked.screen.hash !== link.content.screenBase;
    const decision = syncDecision(fileChanged, screenChanged, input.prefer);
    if (decision === 'none') {
      // 내용은 같고 줄바꿈이나 BOM 만 바뀌었으면 다음 쓰기가 옛 모양으로 되돌리지 않게 연결만 고친다
      if (file.text.eol !== link.content.eol || file.text.bom !== link.content.bom) {
        return this.linkOnly(ctx, input, looked, { ...link.content, eol: file.text.eol, bom: file.text.bom }, `Noted the new line endings of ${rel} for ${where}`, 'none', folder);
      }
      return { ok: true as const, sync: { link: link.id, instance: looked.instance, path: rel, action: 'none' as const }, summary: `${rel} and ${where} already match. Nothing was changed` };
    }
    if (decision === 'conflict') throw this.conflict(rel, where, file.text.text, looked, false);
    if (decision === 'import') return this.importFile(ctx, input, looked, folder, rel, file, link.id, link.content);
    return this.write(ctx, input, looked, folder, rel, file, limit, link.content);
  }

  /** 저장 작업 밖에서 화면, 연결, 플러그인의 선언, 화면 쪽 글을 읽는다. */
  private look(ctx: RequestContext, input: SyncInput): Promise<Looked> {
    return this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        await this.member(tx, ctx);
        const instance = await this.engine.writeTarget(tx, input.instance);
        const view = await this.reads.screenState(tx, ctx.participant);
        const link = linksIn(view).find((l) => l.content.instance === instance) ?? null;
        if (link && input.path !== undefined && !samePath(normalized(input.path), link.content.path)) {
          throw new AicError('INVALID_INPUT', `Screen ${instance} is already linked to ${link.content.path}. Leave path out to sync it, or unlink it first (unlink: true) to link another file`, 'sync_already_linked', undefined, { link: link.id, path: link.content.path });
        }
        if (!link && input.path === undefined) {
          throw new AicError('INVALID_INPUT', `Screen ${instance} is not linked to a file. Give path (a file in the work folder) to link it and sync it the first time`, 'sync_not_linked');
        }
        const { plugin } = await this.engine.instanceOf(tx, instance, 'read');
        const decl = this.engine.runner.call(plugin, 'describe', []).sync;
        if (!decl || !this.engine.runner.has(plugin, 'syncText') || !this.engine.runner.has(plugin, 'syncFrom')) {
          throw new AicError('INVALID_INPUT', `Screen ${instance} (${plugin.manifest.id}) does not support syncing with a file`, 'sync_unsupported');
        }
        const text = this.screenText(plugin, pluginSnapshot(view, instance));
        const screen = { text, hash: textHash(text) };
        let base: string | null = null;
        // 둘 다 바뀌었을 때 각 쪽의 바뀐 줄을 알리려고 지난 맞추기 때의 화면 쪽 글을 그때의 상태에서 다시 구한다(4.2절)
        if (link && screen.hash !== link.content.screenBase) {
          const past = await this.engine.history.viewAtRevision(tx, link.rev, ctx.participant).catch(() => null);
          const then = past ? this.screenTextOr(plugin, pluginSnapshot(past, instance)) : null;
          if (then !== null && textHash(then) === link.content.screenBase) base = then;
        }
        return { instance, link, plugin, decl, screen, base, latest: (await tx.latestRevision())! };
      },
      { readOnly: true },
    );
  }

  private async member(tx: DocTx, ctx: RequestContext): Promise<void> {
    if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
    if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
  }

  /** 플러그인의 syncText. 거절과 틀린 모양은 던진다. */
  private screenText(plugin: LoadedPlugin, state: StateSnapshot): string {
    const res = this.engine.runner.call(plugin, 'syncText', [state]) as unknown;
    if (!res || typeof res !== 'object') throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id}: syncText returned no object`);
    if ('error' in res) {
      const r = res as { error: string; summary?: string };
      throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id} could not give the text of the screen: ${r.summary ?? r.error}`);
    }
    const text = (res as { text?: unknown }).text;
    if (typeof text !== 'string') throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id}: syncText must return { text }`);
    return text;
  }

  private screenTextOr(plugin: LoadedPlugin, state: StateSnapshot): string | null {
    try {
      return this.screenText(plugin, state);
    } catch {
      return null;
    }
  }

  /**
   * 처음 연결할 경로를 검사하고 작업 폴더 안의 / 로 나눈 상대 경로로 돌려준다(3절). 이 컴퓨터의 절대 경로도 작업 폴더 안이면 받는다. 비밀 파일,
   * 코어가 쓰는 aic- 폴더와 표시 파일, 플러그인이 받지 않는 확장자, 다른 화면에 이미 연결된 파일은 거절한다. 링크와 접합점은 resolve 가 거절한다.
   */
  private async newPath(ctx: RequestContext, folder: string, given: string, looked: Looked): Promise<string> {
    if (typeof given !== 'string' || given.trim() === '') throw new AicError('INVALID_INPUT', 'path is the path of a file in the work folder');
    let rel = given.trim();
    if (path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel)) {
      const real = await realOrSelf(path.resolve(rel));
      if (!isInside(folder, real)) {
        throw new AicError('INVALID_INPUT', `${given} is not inside the work folder. Only a file in the work folder can be linked`, 'sync_outside_folder');
      }
      rel = relativeOf(folder, real);
    } else {
      rel = normalized(rel);
    }
    const secret = secretPathProblem(rel);
    if (secret) throw secretFileError(`Linking ${rel}`, secret);
    if (writtenByCore(rel) || samePath(rel, MARKER_FILE)) {
      throw new AicError('INVALID_INPUT', `${rel} is in a folder AIC writes itself (aic-files, aic-outputs, aic-screens) or is its marker file, so it cannot be linked`, 'sync_core_folder');
    }
    const ext = path.posix.extname(rel).toLowerCase();
    if (!looked.decl.extensions.includes(ext)) {
      throw new AicError('INVALID_INPUT', `Screen ${looked.instance} (${looked.plugin.manifest.id}) syncs only ${looked.decl.extensions.join(', ')} files, not ${rel}`, 'sync_extension', undefined, { extensions: looked.decl.extensions });
    }
    // 한 파일에 연결 하나(3절 5번). 다른 화면의 연결이 같은 파일(같은 실제 경로)을 가리키면 서로 덮어쓰므로 거절한다
    const folders = this.folders();
    const target = await folders.resolve(folder, rel);
    const others = await this.engine.storage.transaction(ctx.documentId, async (tx) => linksIn(await this.reads.screenState(tx, ctx.participant)), { readOnly: true });
    for (const o of others) {
      if (o.content.instance === looked.instance) continue;
      const theirs = await folders.resolve(folder, o.content.path).catch(() => null);
      if (samePath(o.content.path, rel) || (target && theirs && samePlace(target, theirs))) {
        throw new AicError('INVALID_INPUT', `${rel} is already linked to screen ${o.content.instance} (${o.id}). One file is linked to one screen`, 'sync_path_taken', undefined, { link: o.id, instance: o.content.instance });
      }
    }
    return rel;
  }

  /**
   * 파일 쪽을 읽는다(4.1절). 다른 프로그램이 쓰는 도중이면 그대로일 때까지 기다리고(waitSettled, folder_file_busy), 한도를 넘거나 UTF-8 로 읽히지
   * 않으면 거절한다. 없으면 null 이다. 경로가 작업 폴더 밖으로 이어지면(링크, 접합점) resolve 가 folder_path_unsafe 로 던진다.
   */
  private async readFile(folders: WorkFolders, folder: string, rel: string, limit: number): Promise<FileSide | null> {
    const file = await folders.resolve(folder, rel);
    if (!file) return null;
    let st: fs.Stats;
    try {
      st = await folders.waitSettled(file);
    } catch (e) {
      if (e instanceof AicError && e.reason === 'path_not_found') return null;
      throw e;
    }
    if (!st.isFile()) throw new AicError('INVALID_INPUT', `${rel} is not a file`, 'sync_not_file');
    if (st.size > limit) throw tooLarge(rel, limit);
    const bytes = await fs.promises.readFile(file);
    if (bytes.length > limit) throw tooLarge(rel, limit);
    const text = readFileText(bytes);
    if (!text) throw new AicError('INVALID_INPUT', `${rel} is not UTF-8 text, so it cannot be synced`, 'sync_not_utf8');
    const hash = textHash(text.text);
    seenOf(folders).set(file, { size: st.size, mtimeMs: st.mtimeMs, hash });
    return { file, text, hash };
  }

  /**
   * 처음 연결(2절 2번). 같은 글이면 연결만 만든다. 화면이 비었으면 파일을 가져오고, 파일이 비었거나 없는데 사람이 화면 쪽을 골랐으면 쓴다. 둘 다
   * 내용이 있고 다르면 어느 쪽을 쓸지 사람이 정한다(sync_conflict, prefer 로 다시 부름).
   */
  private async first(ctx: RequestContext, input: SyncInput, looked: Looked, folder: string, rel: string, file: FileSide | null, limit: number) {
    const fresh = (f: FileText | null, hash: string): SyncContent => ({ instance: looked.instance, path: rel, fileBase: f ? textHash(f.text) : hash, screenBase: hash, eol: f?.eol ?? 'lf', bom: f?.bom ?? false });
    if (!file) {
      if (input.prefer !== 'screen') {
        throw new AicError(
          'INVALID_INPUT',
          `${rel} is not in the work folder. To make it from screen ${looked.instance}, ask the person and call again with prefer "screen"`,
          'path_not_found',
          undefined,
          { path: rel },
        );
      }
      return this.write(ctx, input, looked, folder, rel, null, limit, null);
    }
    if (file.hash === looked.screen.hash && !input.prefer) {
      return this.linkOnly(ctx, input, looked, fresh(file.text, file.hash), `Linked screen ${looked.instance} to ${rel}. They already match`, 'linked', folder);
    }
    const prefer = input.prefer ?? (looked.screen.text === '' ? 'file' : file.text.text === '' ? 'screen' : null);
    if (prefer === 'file') return this.importFile(ctx, input, looked, folder, rel, file, null, null);
    if (prefer === 'screen') return this.write(ctx, input, looked, folder, rel, file, limit, null);
    throw this.conflict(rel, `screen ${looked.instance}`, file.text.text, looked, true);
  }

  /**
   * 둘 다 바뀌었다(4.2절). 아무것도 바꾸지 않고 각 쪽의 바뀐 줄 수와 처음 몇 줄을 싣는다. 지난 맞추기 때의 글을 구하지 못했거나 처음 연결이면
   * 파일과 화면을 서로 견준다.
   */
  private conflict(rel: string, where: string, fileText: string, looked: Looked, firstLink: boolean): AicError {
    const base = looked.base;
    const file = changedLinesOf(base ?? looked.screen.text, fileText);
    const screen = base !== null ? changedLinesOf(base, looked.screen.text) : null;
    const both = firstLink
      ? `${rel} and ${where} have different content (${file.changedLines} lines differ from line ${file.from} of the file)`
      : screen
        ? `Both ${rel} and ${where} changed since the last sync (the file in ${file.changedLines} lines from line ${file.from}, the screen in ${screen.changedLines} lines from line ${screen.from})`
        : `Both ${rel} and ${where} changed since the last sync (${file.changedLines} lines differ from line ${file.from} of the file)`;
    return new AicError(
      'CONFLICT',
      `${both}. Nothing was changed. Ask the person which side to keep, then call sync_file again with prefer "file" or "screen" and their words in human_words. Keeping the file leaves the screen's changes in history; keeping the screen overwrites the file`,
      'sync_conflict',
      undefined,
      { path: rel, ...(firstLink ? { firstLink: true } : {}), file, ...(screen ? { screen } : {}) },
    );
  }

  /** 기준 revision. 맞추기는 AI 가 읽은 기준이 아니라 지금 상태에서 하므로 가장 마지막 revision 이다. */
  private request(looked: Looked, input: SyncInput) {
    return { requestId: `sync-${randomUUID()}`, base: looked.latest, ...(input.humanWords ? { humanWords: input.humanWords } : {}) };
  }

  /** 저장 작업 안에서 연결이 읽은 그대로인지 본다. 그사이 바뀌었으면 다시 부르게 한다. */
  private async sameLink(tx: DocTx, ctx: RequestContext, looked: Looked): Promise<{ id: RecordId; content: SyncContent } | null> {
    const now = linksIn(await this.engine.history.view(tx, ctx.participant)).find((l) => l.content.instance === looked.instance) ?? null;
    if (canonicalJson(now ? { id: now.id, content: now.content } : null) !== canonicalJson(looked.link ? { id: looked.link.id, content: looked.link.content } : null)) {
      throw new AicError('STALE_BASE', `The link of screen ${looked.instance} changed while syncing. Call sync_file again`, 'sync_link_changed');
    }
    return now;
  }

  /** 저장 작업 안에서 화면 쪽 글이 견준 그대로인지 본다(4.3절 1번과 같은 생각). */
  private sameScreen(plugin: LoadedPlugin, state: StateSnapshot, looked: Looked): void {
    if (textHash(this.screenText(plugin, state)) !== looked.screen.hash) {
      throw new AicError('CONFLICT', `Screen ${looked.instance} changed while syncing. Nothing was changed. Call sync_file again`, 'sync_conflict');
    }
  }

  /** 연결 record 의 변경 한 줄. */
  private linkChange(id: RecordId, before: SyncContent | null, after: SyncContent | null): ChangeRow {
    return { record: id, type: SYNC_TYPE, owner: null, before, after, position: null };
  }

  /** 연결 record 만 바꾼다(처음 연결에 같은 글, 줄바꿈만 바뀜). */
  private async linkOnly(ctx: RequestContext, input: SyncInput, looked: Looked, content: SyncContent, summary: string, action: SyncAction, folder: string) {
    const commit = commitOf(folder) ?? undefined;
    let id = '';
    const out = await this.engine.event(ctx, this.request(looked, input), async (tx, getPlugin, merged) => {
      const now = await this.sameLink(tx, ctx, looked);
      id = now?.id ?? (await tx.nextId(SYNC_PREFIX));
      const cause: SyncFileCause = { link: id, instance: looked.instance, path: content.path, action: 'link', ...(commit ? { commit } : {}) };
      return this.engine.applySync(ctx, tx, getPlugin, merged, this.request(looked, input), looked.instance, null, cause, () => ({ change: this.linkChange(id, now?.content ?? null, content), summary }));
    });
    return withSync(out, { link: id, instance: looked.instance, path: content.path, action, ...(commit ? { commit } : {}) });
  }

  /**
   * 파일을 가져온다(4.1절 표의 둘째 줄, 4.4절). 화면을 고치는 일이므로 편집 차례가 필요하다. 플러그인의 syncFrom 이 낸 변경과 연결 record 를 부른
   * 참여자의 revision 하나로 남긴다. fileBase 는 읽은 파일 쪽 해시, screenBase 는 가져온 뒤의 syncText 해시다. 둘이 다르면 알린다(5.2절).
   */
  private async importFile(ctx: RequestContext, input: SyncInput, looked: Looked, folder: string, rel: string, file: FileSide, linkId: RecordId | null, before: SyncContent | null) {
    const commit = commitOf(folder) ?? undefined;
    const req = this.request(looked, input);
    const held: { id: RecordId; note?: string } = { id: linkId ?? '' };
    const out = await this.engine.event(ctx, req, async (tx, getPlugin, merged) => {
      const instance = await this.engine.writeTarget(tx, looked.instance);
      await this.engine.requireCursor(tx, ctx, { screen: instance });
      const now = await this.sameLink(tx, ctx, looked);
      held.id = now?.id ?? (await tx.nextId(SYNC_PREFIX));
      const importer: Importer = (state, plugin) => {
        if (input.prefer !== 'file') this.sameScreen(plugin, state, looked);
        const res = this.engine.runner.call(plugin, 'syncFrom', [state, { text: file.text.text }, { tempNames: [], stepIndex: 0 }]) as unknown;
        if (!res || typeof res !== 'object') throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id}: syncFrom returned no object`);
        if ('error' in res) {
          const r = res as { error: string; summary?: string };
          throw new AicError('INVALID_INPUT', `${plugin.manifest.id} did not take ${rel}: ${r.summary ?? r.error}. Nothing was changed`, 'sync_refused');
        }
        const r = res as { changes?: unknown; summary?: unknown; files?: unknown };
        if (!Array.isArray(r.changes) || typeof r.summary !== 'string') throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id}: syncFrom must return changes (a list) and summary (text)`);
        if (Array.isArray(r.files) && r.files.length) throw new AicError('PLUGIN_FAILURE', `${plugin.manifest.id}: syncFrom cannot make work files`);
        return { changes: r.changes as never, summary: r.summary };
      };
      const cause: SyncFileCause = { link: held.id, instance, path: rel, action: 'import', ...(commit ? { commit } : {}), ...(input.prefer ? { prefer: input.prefer } : {}) };
      const plugin = await getPlugin(instance, 'read');
      return this.engine.applySync(ctx, tx, getPlugin, merged, req, instance, importer, cause, (after, pluginSummary) => {
        const text = this.screenText(plugin, pluginSnapshot(after, instance));
        const hash = textHash(text);
        if (hash !== file.hash) {
          const d = changedLinesOf(file.text.text, text);
          held.note = `The screen keeps the text in its own form, so it differs from ${rel} in ${d.changedLines} lines from line ${d.from}. The file was not changed; the next sync does not see this as a change`;
        }
        const content: SyncContent = { instance, path: rel, fileBase: file.hash, screenBase: hash, eol: file.text.eol, bom: file.text.bom };
        const head = `Imported from file: ${rel}${commit ? ` (git ${commit.slice(0, 12)})` : ''}`;
        return { change: this.linkChange(held.id, now?.content ?? before, content), summary: pluginSummary ? `${head}. ${pluginSummary}` : head };
      });
    });
    return withSync(out, { link: held.id, instance: looked.instance, path: rel, action: 'imported', ...(commit ? { commit } : {}), ...(held.note ? { note: held.note } : {}) });
  }

  /**
   * 화면 내용을 파일에 쓴다(4.3절). 쓰기 직전에 파일을 다시 읽어 견준 뒤 바뀌었으면 쓰지 않는다. 연결의 eol 과 bom 대로 쓰고, 같은 폴더의 임시
   * 이름에 다 쓴 뒤 이름을 바꾼다. 화면은 바꾸지 않으므로 편집 차례가 필요 없고, 연결 record 의 두 기준만 바꾸는 revision 을 남긴다(4.4절). 파일은
   * 저장 작업의 끝에 쓴다. 쓰다가 실패하면 revision 도 남지 않는다. 덮어쓰기 전 내용은 AIC 가 갖지 않으므로 git 저장소면 커밋 id 를 알린다(9절 4번).
   */
  private async write(ctx: RequestContext, input: SyncInput, looked: Looked, folder: string, rel: string, file: FileSide | null, limit: number, before: SyncContent | null) {
    if (!looked.decl.write) {
      throw new AicError(
        'INVALID_STATE',
        `Screen ${looked.instance} (${looked.plugin.manifest.id}) only brings files in; it does not write them. ${looked.decl.summary} Nothing was changed`,
        'sync_write_unsupported',
      );
    }
    const folders = this.folders();
    const commit = commitOf(folder) ?? undefined;
    const eol = before?.eol ?? file?.text.eol ?? 'lf';
    const bom = before?.bom ?? file?.text.bom ?? false;
    const bytes = fileBytes(looked.screen.text, eol, bom);
    if (bytes.length > limit) throw tooLarge(rel, limit, true);
    const written = readFileText(bytes)!;
    const target = file?.file ?? path.join(folder, ...rel.split('/'));
    const req = this.request(looked, input);
    let id = looked.link?.id ?? '';
    const out = await this.engine.event(ctx, req, async (tx, getPlugin, merged) => {
      const instance = await this.engine.writeTarget(tx, looked.instance);
      // 화면은 그대로지만 파일이 바뀐다. 함께 작업에서 고칠 차례가 아니거나 사람이 허락한 폴더의 파일이 아니면 쓰지 않는다
      await this.engine.requireJoint(tx, ctx, { screen: instance, kind: 'file', path: target });
      const now = await this.sameLink(tx, ctx, looked);
      id = now?.id ?? (await tx.nextId(SYNC_PREFIX));
      const plugin = await getPlugin(instance, 'read');
      this.sameScreen(plugin, pluginSnapshot(await this.engine.history.view(tx, ctx.participant), instance), looked);
      // 쓰기 직전에 파일을 다시 읽는다(4.3절 1번, 2번). 저장 작업이 다시 돌아 이미 쓴 글이 있으면 그대로 둔다
      const again = await this.readFile(folders, folder, rel, Math.max(limit, bytes.length));
      const already = again !== null && again.hash === textHash(written.text) && again.text.eol === eol && again.text.bom === bom;
      if (!already && (again?.hash ?? null) !== (file?.hash ?? null)) {
        throw new AicError('CONFLICT', `${rel} changed after it was compared. Nothing was written. Call sync_file again`, 'sync_conflict', undefined, { path: rel });
      }
      const content: SyncContent = { instance, path: rel, fileBase: textHash(written.text), screenBase: looked.screen.hash, eol, bom };
      const cause: SyncFileCause = { link: id, instance, path: rel, action: 'write', ...(commit ? { commit } : {}), ...(input.prefer ? { prefer: input.prefer } : {}) };
      const ok = await this.engine.applySync(ctx, tx, getPlugin, merged, req, instance, null, cause, () => ({
        change: this.linkChange(id, now?.content ?? before, content),
        summary: `Wrote screen ${instance} to file: ${rel}${commit ? ` (the folder was at git ${commit.slice(0, 12)} before writing)` : ''}`,
      }));
      if (!already) {
        if (!file) await makeParent(folder, target);
        await writeAtomic(target, bytes);
        await folders.remember(target, sha256(bytes));
      }
      const st = await fs.promises.stat(target).catch(() => null);
      if (st) seenOf(folders).set(target, { size: st.size, mtimeMs: st.mtimeMs, hash: content.fileBase });
      return ok;
    });
    return withSync(out, { link: id, instance: looked.instance, path: rel, action: 'wrote', ...(commit ? { commit } : {}) });
  }

  /** 연결을 끊는다. 파일과 화면은 그대로이고 연결 record 를 지우는 revision 만 남는다. 지운 화면의 연결도 끊는다. */
  private async unlink(ctx: RequestContext, input: SyncInput) {
    const found = await this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        await this.member(tx, ctx);
        const instance = input.instance ?? (await this.engine.editing(tx));
        const link = linksIn(await this.reads.screenState(tx, ctx.participant)).find((l) => l.content.instance === instance) ?? null;
        if (!link) throw new AicError('INVALID_STATE', `Screen ${instance} is not linked to a file`, 'sync_not_linked');
        return { instance, link, latest: (await tx.latestRevision())! };
      },
      { readOnly: true },
    );
    const { instance, link } = found;
    const req = { requestId: `sync-${randomUUID()}`, base: found.latest, ...(input.humanWords ? { humanWords: input.humanWords } : {}) };
    const out = await this.engine.event(ctx, req, async (tx, getPlugin, merged) => {
      const now = linksIn(await this.engine.history.view(tx, ctx.participant)).find((l) => l.id === link.id);
      if (!now) throw new AicError('INVALID_STATE', `Screen ${instance} is not linked to a file`, 'sync_not_linked');
      const cause: SyncFileCause = { link: link.id, instance, path: now.content.path, action: 'unlink' };
      return this.engine.applySync(ctx, tx, getPlugin, merged, req, instance, null, cause, () => ({
        change: this.linkChange(link.id, now.content, null),
        summary: `Unlinked screen ${instance} from file: ${now.content.path}. The file and the screen were not changed`,
      }));
    });
    return withSync(out, { link: link.id, instance, path: link.content.path, action: 'unlinked' });
  }

  /**
   * 그 참여자가 보는 연결과 파일 쪽 상태(6절 2번). 크기와 수정 시각이 지난번과 같으면 다시 읽지 않고, 다르면 해시를 구해 fileBase 와 견준다. 기다리지
   * 않고(다른 프로그램이 쓰는 도중이면 그때의 내용을 본다) 거절하지 않는다. 읽지 못한 파일은 unknown 이다. 폴더가 없으면 빈 목록이다.
   */
  async links(ctx: RequestContext): Promise<SyncLinkView[]> {
    const folders = this.engine.workFolders;
    if (!folders) return [];
    const links = await this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        await this.member(tx, ctx);
        return linksIn(await this.reads.screenState(tx, ctx.participant));
      },
      { readOnly: true },
    );
    if (!links.length) return [];
    const set = await folders.folderOf(ctx.documentId).catch(() => null);
    const folder = set ? await folders.realFolder(set).catch(() => null) : null;
    const out: SyncLinkView[] = [];
    for (const l of links) {
      const state = folder ? await this.fileState(folders, folder, l.content).catch(() => 'unknown' as const) : 'unknown';
      out.push({ link: l.id, instance: l.content.instance, path: l.content.path, file: state });
    }
    return out;
  }

  /**
   * 파일과 맞출 수 있는 화면(지운 화면과 보관 작업으로 옮긴 화면은 빼고, 플러그인이 sync 를 밝히고 두 함수를 가진 것). 사람의 작업 폴더 창이 연결할
   * 화면과 받는 확장자를 보이는 데 쓴다. id 차례다.
   */
  async screens(ctx: RequestContext): Promise<SyncScreenView[]> {
    return this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        await this.member(tx, ctx);
        const out: SyncScreenView[] = [];
        for (const rec of (await this.engine.history.commonState(tx)).values()) {
          if (rec.type !== 'instance') continue;
          const got = await this.engine.instanceOf(tx, rec.id, 'write').catch(() => null);
          if (!got) continue;
          const decl = this.engine.runner.call(got.plugin, 'describe', []).sync;
          if (!decl || !this.engine.runner.has(got.plugin, 'syncText') || !this.engine.runner.has(got.plugin, 'syncFrom')) continue;
          out.push({ instance: rec.id, title: got.content.title ?? null, package: got.content.package, extensions: decl.extensions, write: decl.write });
        }
        return out.sort((a, b) => a.instance.localeCompare(b.instance, 'en', { numeric: true }));
      },
      { readOnly: true },
    );
  }

  private async fileState(folders: WorkFolders, folder: string, c: SyncContent): Promise<SyncLinkView['file']> {
    const file = await folders.resolve(folder, c.path);
    if (!file) return 'missing';
    const st = await fs.promises.stat(file).catch(() => null);
    if (!st) return 'missing';
    if (!st.isFile() || st.size > SYNC_MAX_BYTES) return 'unknown';
    const seen = seenOf(folders);
    const known = seen.get(file);
    let hash = known && known.size === st.size && known.mtimeMs === st.mtimeMs ? known.hash : undefined;
    if (hash === undefined) {
      const text = readFileText(await fs.promises.readFile(file));
      hash = text ? textHash(text.text) : null;
      seen.set(file, { size: st.size, mtimeMs: st.mtimeMs, hash });
    }
    if (hash === null) return 'unknown';
    return hash === c.fileBase ? 'same' : 'changed';
  }

  /** AI 의 읽기(read_changes, read_concept)에 붙이는 알림(6절 2번). 바뀌었거나 없어진 연결된 파일마다 한 줄이다. 저절로 가져오지 않는다. */
  async noticeLines(ctx: RequestContext): Promise<string[]> {
    const lines: string[] = [];
    for (const l of await this.links(ctx)) {
      if (l.file === 'changed') lines.push(`The file ${l.path} linked to screen ${l.instance} changed outside AIC and was not brought in. If you or the person edited it, call sync_file with instance ${l.instance}.`);
      if (l.file === 'missing') lines.push(`The file ${l.path} linked to screen ${l.instance} is not in the work folder. Ask the person before calling sync_file with prefer "screen" (writes it again) or unlink: true.`);
    }
    return lines;
  }
}

/** 성공 답에 sync 칸을 붙인다. 거절은 그대로다. */
function withSync(out: OperationOk | OperationFail, sync: SyncResult): (OperationOk & { sync: SyncResult }) | OperationFail {
  return out.ok ? { ...out, sync } : out;
}

function tooLarge(rel: string, limit: number, screen = false): AicError {
  return new AicError(
    'RESOURCE_LIMIT',
    screen ? `The text of the screen is larger than the file limit of this screen (${limit} bytes), so ${rel} was not written` : `${rel} is larger than the file limit of this screen (${limit} bytes), so it cannot be synced`,
    'sync_too_large',
    undefined,
    { limit },
  );
}

/** 상대 경로의 모양. 앞뒤 빈칸을 떼고 ./ 로 시작하면 뗀다. Windows 의 \ 는 / 로 바꾼다. */
function normalized(rel: string): string {
  let r = rel.trim();
  if (process.platform === 'win32') r = r.replace(/\\/g, '/');
  while (r.startsWith('./')) r = r.slice(2);
  return r;
}

/** 절대 경로의 실제 경로. 파일이 없으면 있는 위 폴더의 실제 경로에 이름을 잇는다. */
async function realOrSelf(abs: string): Promise<string> {
  try {
    return await fs.promises.realpath(abs);
  } catch {
    const dir = await fs.promises.realpath(path.dirname(abs)).catch(() => path.dirname(abs));
    return path.join(dir, path.basename(abs));
  }
}

/** 없어진 파일을 다시 쓸 때 그 위 폴더를 만든다. 있는 가장 가까운 위 폴더의 실제 경로가 작업 폴더 밖이면(링크, 접합점) 쓰지 않는다. */
async function makeParent(folder: string, target: string): Promise<void> {
  let at = path.dirname(target);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  const real = await fs.promises.realpath(at);
  if (!samePlace(folder, real) && !isInside(folder, real)) {
    throw new AicError('INVALID_INPUT', `The path ${relativeOf(folder, target)} leads outside the work folder (a link or a junction), so it was not written`, 'folder_path_unsafe');
  }
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
}

function seenOf(folders: WorkFolders) {
  let m = seenFiles.get(folders);
  if (!m) seenFiles.set(folders, (m = new Map()));
  return m;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
