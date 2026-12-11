// 작업의 휴지통(rawdev 2026-12-11 "작업 지우기는 휴지통으로"). 작업 지우기는 휴지통으로 옮기는 것이고 데이터는 그대로 둔 채 옮긴 때만 적는다
// (마이그레이션 15, documents.deleted_at). 휴지통의 작업은 작업 목록, AI 의 list_documents, 저장소의 작업 수에서 빠지고, id 로 열거나 AI 도구를
// 부르면 휴지통에 있다고 거절한다(Engine.refuseTrashed). 되살리면 옮긴 때를 비운다. 영구 삭제는 휴지통에서만 하고, 그 작업의 다른 모든 표의 줄을
// 지운다. documents 의 줄은 제목을 비우고 영구 삭제한 때(purged_at)를 적어 남긴다. 새 작업의 id 는 documents 의 줄 수로 고르므로(doc-N), 줄이
// 남아 있어야 같은 id 가 다시 나오지 않는다. 그 id 를 기억하는 AI 대화, 원격 참여자, 다른 컴퓨터, 작업 폴더의 표시 파일, 원래 작업의 옮긴 화면이
// 다른 새 작업을 옛 작업으로 알지 않게 하려는 것이다(rawdev 2026-12-11). 영구 삭제한 id 로 오는 요청은 purged 로 거절한다. 작업 폴더의 파일은 영구
// 삭제에서도 지우지 않고 연결(work_folders 의 줄)만 없어진다. 셋 다 사람만, 이 컴퓨터의 화면에서 한다(서버의 /api/documents/<id>/trash). AI 에게는
// 도구가 없다.
//
// 보관 작업(032 43.3절)은 원래 작업과 함께 옮기는 것이 기본이고 함께 옮긴 것은 옮긴 때가 같다. 원래 작업을 되살리면 함께 옮긴 보관 작업도 되살린다.
// 보관 작업만 따로 옮기고 되살릴 수도 있다. 원래 작업이 휴지통에 있는 동안 되살린 보관 작업은 작업 목록에 보통의 작업처럼 나온다(호스트 화면의
// homeWorks). 원래 작업은 휴지통 밖에 보관 작업이 있는 동안 영구 삭제하지 않는다. 보관 작업의 원래 작업(archive_of)은 바뀌지 않는다는 약속을
// 지키려는 것이다.
import type { ParticipantId } from '@aic/protocol';
import { AicError, purgedWork, type Engine } from '../engine/engine.ts';
import { isCoreRecord } from '../memo/memo.ts';
import type { Reads } from '../reads/reads.ts';
import type { DocumentRow } from '../store/store.ts';

/** 확인 창에 보이는 작업 하나. */
export interface TrashWorkView {
  id: string;
  title: string;
  storage: string;
  /** 지우지 않고 옮기지 않은 화면의 수. */
  screens: number;
  /** 메모의 수. 확인을 부른 사람의 화면에 보이는 메모다(메모함과 같다). */
  memos: number;
  /** 휴지통으로 옮긴 때. 휴지통에 없으면 없다. */
  deletedAt?: string;
}

/** 휴지통으로 옮기기 전에 화면이 보일 것. blocked 가 있으면 옮기지 못한다. */
export interface TrashPlan {
  document: TrashWorkView;
  /** 휴지통 밖에 있는 그 작업의 보관 작업. */
  archives: TrashWorkView[];
  blocked: TrashBlock | null;
}

/** 휴지통으로 옮기지 못하는 까닭. work_open 은 누군가 그 작업의 화면을 열어 두었고(names 는 그 사람의 이름), ai_cursor 는 AI 가 커서를 쥐었다. */
export interface TrashBlock {
  reason: 'work_open' | 'ai_cursor';
  document: string;
  names?: string[];
}

/** 영구 삭제하기 전에 화면이 보일 것. archives 는 함께 지울 휴지통의 보관 작업이다. */
export interface PurgePlan {
  document: TrashWorkView;
  archives: TrashWorkView[];
}

export class WorkTrash {
  constructor(
    private readonly engine: Engine,
    /** 확인 창의 메모 수를 그 사람의 화면과 같은 상태로 읽는다. */
    private readonly reads: Reads,
    /** 코어의 출력에 남길 한 줄. 작업 id 만 쓰고 이름은 쓰지 않는다. */
    private readonly log: (line: string) => void = () => {},
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** 휴지통으로 옮기기 전의 확인(이름, 저장소, 화면 수, 메모 수, 보관 작업, 막는 까닭). 휴지통의 작업이면 거절한다. viewer 는 확인을 볼 사람이다. */
  async plan(documentId: string, viewer: ParticipantId): Promise<TrashPlan> {
    const work = await this.workOf(documentId, viewer);
    if (work.deletedAt) throw alreadyInTrash(documentId);
    const archives: TrashWorkView[] = [];
    for (const a of await this.liveArchivesOf(documentId)) archives.push(await this.workOf(a.id, viewer));
    return { document: work, archives, blocked: (await this.blockOf(documentId)) ?? (await this.firstBlock(archives.map((a) => a.id))) };
  }

  /**
   * 휴지통으로 옮긴다. withArchives 면 휴지통 밖의 보관 작업도 같은 때로 함께 옮긴다. 그 작업이나 함께 옮길 보관 작업을 누가 열어 두었거나 AI 가
   * 커서를 쥐었으면 아무것도 옮기지 않고 거절한다. 원래 작업을 먼저 옮긴다.
   */
  async trash(documentId: string, opts: { withArchives: boolean; by: ParticipantId }): Promise<{ trashed: string[]; deletedAt: string }> {
    const work = await this.workOf(documentId, opts.by);
    if (work.deletedAt) throw alreadyInTrash(documentId);
    const archives = opts.withArchives ? (await this.liveArchivesOf(documentId)).map((a) => a.id) : [];
    const ids = [documentId, ...archives];
    for (const id of ids) {
      const block = await this.blockOf(id);
      if (block) throw blockedError(block);
    }
    const at = this.now();
    const trashed: string[] = [];
    for (const id of ids) {
      const done = await this.engine.storage.transaction(id, (tx) => tx.setDocumentDeleted(at));
      if (!done) continue;
      this.engine.trashMarks.set(id, { deletedAt: at });
      trashed.push(id);
    }
    this.log(`Moved to the trash by ${opts.by}: ${trashed.join(', ')}`);
    return { trashed, deletedAt: at };
  }

  /**
   * 휴지통에서 되살린다. 함께 옮긴 보관 작업(원래 작업과 옮긴 때가 같은 것)도 되살린다. 휴지통에 없으면 거절한다. 같은 이름의 작업이 그 사이
   * 생겼어도 되살린다(그 저장소에서 같은 이름을 고를 때 사람이 고른다, duplicate_title).
   */
  async restore(documentId: string, by: ParticipantId): Promise<{ restored: string[] }> {
    const work = await this.workOf(documentId, by);
    if (!work.deletedAt) throw notInTrash(documentId);
    const together = (await this.engine.storage.trashedDocuments()).filter((d) => d.archiveOf === documentId && d.deletedAt === work.deletedAt).map((d) => d.id);
    const restored: string[] = [];
    for (const id of [documentId, ...together]) {
      const done = await this.engine.storage.transaction(id, (tx) => tx.setDocumentDeleted(null));
      if (!done) continue;
      this.engine.trashMarks.set(id, null);
      restored.push(id);
    }
    this.log(`Restored from the trash by ${by}: ${restored.join(', ')}`);
    return { restored };
  }

  /** 영구 삭제하기 전의 확인. 휴지통에 없는 작업이나 휴지통 밖에 보관 작업이 있는 원래 작업이면 거절한다. viewer 는 확인을 볼 사람이다. */
  async purgePlan(documentId: string, viewer: ParticipantId): Promise<PurgePlan> {
    const work = await this.workOf(documentId, viewer);
    if (!work.deletedAt) throw notInTrash(documentId);
    const live = await this.liveArchivesOf(documentId);
    if (live.length > 0) throw archiveLive(documentId, live);
    const archives: TrashWorkView[] = [];
    for (const a of (await this.engine.storage.trashedDocuments()).filter((d) => d.archiveOf === documentId)) archives.push(await this.workOf(a.id, viewer));
    return { document: work, archives };
  }

  /**
   * 영구 삭제한다. 휴지통의 작업만이고, 그 작업의 휴지통에 있는 보관 작업도 함께 지운다. 작업마다 한 저장 작업으로 그 작업의 다른 모든 표의 줄을
   * 지우고 documents 의 줄은 제목을 비워 남긴다(DocTx.purgeDocument). 그 뒤 큰 파일의 원본을 다른 작업이 쓰지 않으면 지운다. blob 은 내용의 sha256
   * 이 이름이고 작업 사이에 함께 쓰므로 지우지 않는다. 작업 폴더의 파일도 지우지 않는다.
   */
  async purge(documentId: string, by: ParticipantId): Promise<{ purged: string[]; rows: number; largeFiles: number }> {
    const plan = await this.purgePlan(documentId, by);
    const ids = [documentId, ...plan.archives.map((a) => a.id)];
    for (const id of ids) {
      const block = await this.blockOf(id);
      if (block) throw blockedError(block);
    }
    const purged: string[] = [];
    let rows = 0;
    let largeFiles = 0;
    const at = this.now();
    for (const id of ids) {
      const out = await this.engine.storage.transaction(id, (tx) => tx.purgeDocument(at));
      rows += out.rows;
      purged.push(id);
      this.engine.trashMarks.set(id, { purgedAt: at });
      this.engine.forgetWork(id);
      // 큰 원본은 저장 작업 밖에서 지운다. 다른 작업이 같은 digest 를 쓰면 deleteLargeFile 이 남긴다. 지우지 못해도 작업은 이미 지워졌다
      for (const digest of out.largeDigests) {
        try {
          if (await this.engine.storage.deleteLargeFile(id, digest)) largeFiles += 1;
        } catch (e) {
          this.log(`Could not delete a large original of the deleted work ${id}: ${(e as Error).message}`);
        }
      }
    }
    this.log(`Deleted permanently by ${by}: ${purged.join(', ')} (${rows} rows)`);
    return { purged, rows, largeFiles };
  }

  /**
   * 작업 하나의 줄과 화면 수, 메모 수. 메모는 viewer 의 화면에 보이는 것이다(아직 공통에 들지 않은 변경을 얹은 상태). 없으면 TARGET_NOT_FOUND 이고,
   * 영구 삭제한 작업이면 purged 다. 옮기기, 되살리기, 영구 삭제가 모두 이것을 먼저 부르므로 영구 삭제한 작업에는 아무것도 하지 않는다.
   */
  private async workOf(documentId: string, viewer: ParticipantId): Promise<TrashWorkView> {
    const found = await this.engine.storage.transaction(
      documentId,
      async (tx) => {
        const doc = await tx.document();
        if (!doc) return null;
        if (doc.purgedAt) throw purgedWork(documentId, doc.purgedAt);
        const screens = (await this.engine.instanceInfos(tx)).filter((i) => i.active && !i.movedTo).length;
        const memos = [...(await this.reads.screenState(tx, viewer)).values()].filter((r) => r.type === 'memo' && isCoreRecord(r)).length;
        return { doc, screens, memos };
      },
      { readOnly: true },
    );
    if (!found) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${documentId}`);
    const { doc, screens, memos } = found;
    return {
      id: documentId,
      title: doc.title,
      storage: this.engine.storageOf(documentId) ?? this.engine.defaultStorage(),
      screens,
      memos,
      ...(doc.deletedAt ? { deletedAt: doc.deletedAt } : {}),
    };
  }

  /** 휴지통 밖에 있는 그 작업의 보관 작업. */
  private async liveArchivesOf(documentId: string): Promise<DocumentRow[]> {
    return (await this.engine.storage.listDocuments()).filter((d) => d.archiveOf === documentId);
  }

  /** 그 작업을 지금 옮기지 못하는 까닭. 사람의 화면이 붙어 있거나 AI 가 커서를 쥐었다. */
  private async blockOf(documentId: string): Promise<TrashBlock | null> {
    const people = this.engine.presence.people(documentId);
    if (people.length > 0) {
      const names = await this.engine.storage
        .transaction(documentId, async (tx) => Promise.all(people.map(async (p) => (await tx.participant(p))?.name ?? p)), { readOnly: true })
        .catch(() => people);
      return { reason: 'work_open', document: documentId, names };
    }
    if (this.engine.cursors.heldByAi(documentId)) return { reason: 'ai_cursor', document: documentId };
    return null;
  }

  private async firstBlock(ids: string[]): Promise<TrashBlock | null> {
    for (const id of ids) {
      const block = await this.blockOf(id);
      if (block) return block;
    }
    return null;
  }
}

function alreadyInTrash(documentId: string): AicError {
  return new AicError('INVALID_STATE', `Work ${documentId} is already in the trash`, 'already_in_trash', undefined, { document: documentId });
}

function notInTrash(documentId: string): AicError {
  return new AicError('INVALID_STATE', `Work ${documentId} is not in the trash. Move it to the trash first`, 'not_in_trash', undefined, { document: documentId });
}

function archiveLive(documentId: string, live: DocumentRow[]): AicError {
  return new AicError(
    'INVALID_STATE',
    `Work ${documentId} has an archive work outside the trash (${live.map((d) => d.id).join(', ')}). Move the archive work to the trash too, or restore this work`,
    'archive_live',
    undefined,
    { document: documentId, archives: live.map((d) => ({ id: d.id, title: d.title })) },
  );
}

function blockedError(block: TrashBlock): AicError {
  if (block.reason === 'work_open') {
    return new AicError(
      'INVALID_STATE',
      `Work ${block.document} is open on a screen now (${(block.names ?? []).join(', ')}). Close it there or open another work there, then try again`,
      'work_open',
      undefined,
      { document: block.document, names: block.names ?? [] },
    );
  }
  return new AicError('INVALID_STATE', `The AI is changing work ${block.document} now (it holds the cursor). Wait until it finishes or take the cursor back, then try again`, 'ai_cursor', undefined, {
    document: block.document,
  });
}
