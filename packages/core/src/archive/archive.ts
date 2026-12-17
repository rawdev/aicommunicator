// 보관 작업으로 옮기기(032 43.3절, 43.4절 1번과 2번). 작업마다 보관 작업은 하나이고 처음 옮길 때 만든다(documents.archive_of). 옮기기는 두 작업의 두
// transaction 이다. 1번은 옮길 화면의 인스턴스 record, 그 화면이 소유한 record 의 지금 내용, 그 그룹 record 를 보관 작업에 공통 revision 하나로 넣고
// (archiveIn), 2번은 원래 작업에서 그 record 를 지우고 인스턴스 record 를 옮긴 표시(active false, movedTo)로 바꾼다(archiveOut). 1번을 먼저 COMMIT
// 한다. 2번이 실패하면 원래 작업은 그대로이고 보관 작업에 사본이 있으며, 같은 moveId 로 다시 부르면 1번은 이미 넣은 것을 알고 건너뛴다. 옛 편집 과정은
// 가져오지 않는다. 옛 이력 비우기(43.4절 3번)는 처음 범위에 없다(43.9절 3번).
// 보관 작업은 제 작업 폴더가 없고 원래 작업의 폴더를 쓴다(work-folder.md 12절). 그래서 작업 폴더의 파일 줄은 경로 그대로 옮긴다. 작업 폴더는 저장소
// 종류와 상관이 없으므로(2절 17번, 15절 8번) 어느 저장소의 보관 작업으로든 옮긴다.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { canonicalJson, isCoreId, isRevisionId, type ArchiveMoveRequest, type InstanceRefusal, type OperationFail, type OperationOk, type RecordId, type RevisionId } from '@aic/protocol';
import { AicError, instanceListProblem, instancesRefused, movedInstance, type Engine, type LeaveRefusal, type RequestContext } from '../engine/engine.ts';
import type { StateView } from '../history/history.ts';
import { isCoreRecord, memoTargets, type LinkContent, type MemoContent } from '../memo/memo.ts';
import { collectFileIds } from '../files/facts.ts';
import { COMMON, type ChangeRow, type DocTx, type StoredRecord, type WorkFileRow } from '../store/store.ts';
import { GROUP_PREFIX, GROUP_TYPE, groupRecords, GroupTree, LINK_PACKAGE, nextGroupOrder, withParent, type GroupContent, type InstanceContent } from '../switch/editing.ts';

/** moveId 의 모양. 화면이 옮기기마다 정한다. */
const MOVE_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

/**
 * 옮기기에만 있는 거절의 까닭과 글(032 43.4절). 나머지(남은 화면, 지금 고치는 화면 같은 것)는 지우기와 같은 REMOVE_REFUSALS 다. 화면은 reason
 * 으로 자기 언어의 글을 고른다.
 */
export const MOVE_REFUSALS = {
  referenced_by: 'A record of a screen that stays in this work points to a record of this screen',
  link_instance: 'External connection screens are not moved to the archive work. Remove them instead',
  plugin_missing: 'The plugin of this screen is not on this computer or has another data version, so it cannot be moved',
} as const;

/** 보관 작업의 이름(032 43.3절 1번). 사람이 바꿀 수 있다. */
export function archiveTitle(title: string): string {
  return `${title} (archive)`;
}

/** 옮기기의 성공 응답. revision 은 원래 작업의 archiveOut 이다. */
export type ArchiveMoveOk = OperationOk & {
  archive: { document: string; revision: RevisionId; created: boolean };
  moved: Array<{ instance: RecordId; to: RecordId }>;
};

/** 1번에서 넣을 것. 원래 작업의 공통 상태에서 한 번에 읽는다. */
interface Snapshot {
  title: string;
  instances: StoredRecord[];
  owned: StoredRecord[];
  /** 옮길 화면의 그룹과 그 위의 그룹들. 위 그룹이 먼저다. */
  groups: StoredRecord[];
  /** 그 그룹들이 원래 작업의 나무에서 든 그룹(맨 위면 null). */
  groupParents: Map<RecordId, RecordId | null>;
  memos: StoredRecord[];
  /** 함께 옮길 링크(linkMoves). 원래 작업에서는 지우지 않는다. */
  links: StoredRecord[];
  files: WorkFileRow[];
  /** 옮길 내용(인스턴스와 소유한 record)의 지문. 2번 앞에 다시 읽어 견준다. */
  digest: string;
}

/** 1번의 결과. */
interface ArchiveIn {
  document: string;
  revision: RevisionId;
  created: boolean;
  instances: Map<RecordId, RecordId>;
}

/** id 의 앞 글자. 플러그인과 코어의 id 는 앞 글자와 번호다(engine 의 assignIds). 번호가 없는 id 는 x 로 새로 받는다. */
function prefixOf(id: string): string {
  const m = /^(.*?)(\d+)$/.exec(id);
  return m && m[1] ? m[1] : 'x';
}

/** 내용에서 옛 id 와 똑같은 글 값을 새 id 로 바꾼다(engine 의 replaceTemps 와 같다). 더 긴 글 안의 id 와 객체의 열쇠는 바꾸지 않는다. */
function remap(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => remap(v, ids));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v, ids)]));
  return value;
}

/**
 * 메모의 사본(032 43.4절 1번). 옮기는 record 를 가리키는 표시는 새 id 로 바꾸고, 보관 작업에 없는 record 를 가리키는 표시는 그 글로 바꾼다. 보관 작업에서
 * 그 표시가 "지워진 node" 로 읽히지 않게 하기 위해서다.
 */
function memoCopy(content: MemoContent, ids: ReadonlyMap<string, string>): MemoContent {
  const text: MemoContent['text'] = [];
  for (const s of content.text ?? []) {
    const seg = typeof s === 'string' ? s : ids.has(s.ref) ? { ref: ids.get(s.ref)!, text: s.text } : s.text || s.ref;
    const last = text[text.length - 1];
    if (typeof seg === 'string' && typeof last === 'string') text[text.length - 1] = last + seg;
    else text.push(seg);
  }
  return { ...content, text };
}

/**
 * 보관 작업에 넣는 링크의 사본(rawdev 2026-12-11). 메모의 사본처럼 함께 옮긴 record 를 새 id 로 바꾼다. 링크는 대상을 글로 바꿀 수 없으므로 옮기지 않은
 * 대상은 사본에서 뺀다. 출발과 대상 하나 이상이 함께 옮겨질 때만 사본을 만든다(linkMoves).
 */
function linkCopy(content: LinkContent, ids: ReadonlyMap<string, string>): LinkContent {
  return { ...content, from: ids.get(content.from)!, targets: content.targets.filter((t) => ids.has(t)).map((t) => ids.get(t)!) };
}

/** 이 링크를 보관 작업으로 함께 옮기나. 출발 record 와 대상 하나 이상이 옮길 record 다. 원래 작업의 링크는 메모처럼 그대로 남는다. */
function linkMoves(content: LinkContent, ownedIds: ReadonlySet<RecordId>): boolean {
  return ownedIds.has(content.from) && content.targets.some((t) => ownedIds.has(t));
}

export class Archives {
  constructor(private readonly engine: Engine) {}

  /** 그 작업의 보관 작업(032 43.3절 1번). 없으면 null 이다. 저장 작업 밖에서 부른다. */
  async archiveOf(documentId: string): Promise<{ id: string; title: string } | null> {
    const d = (await this.engine.storage.listDocuments()).find((x) => x.archiveOf === documentId);
    return d ? { id: d.id, title: d.title } : null;
  }

  /**
   * 고른 화면을 보관 작업으로 옮긴다(032 43.4절). 사람만 한다. 거절 조건은 여러 화면 지우기와 같고(43.2절 6번), 옮길 화면의 record 를 남는 화면의
   * record 가 가리키면 referenced_by 로 거절한다. 메모의 스티커와 메모의 표시는 거절하지 않고 메모의 사본을 만든다.
   */
  async move(ctx: RequestContext, req: ArchiveMoveRequest): Promise<ArchiveMoveOk | OperationFail> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    const problem = instanceListProblem(req.instances);
    if (problem) return this.engine.failure(ctx, new AicError('INVALID_INPUT', problem));
    if (typeof req.moveId !== 'string' || !MOVE_ID.test(req.moveId)) return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'moveId must be 1 to 100 letters, digits, or _ . : -'));
    if (req.storage !== undefined && (typeof req.storage !== 'string' || req.storage === '')) return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'storage is a storage name'));
    try {
      // 이미 끝낸 요청을 다시 보냈으면 저장한 응답을 돌려준다. 1번부터 다시 하면 옮긴 화면이라 거절되기 때문이다
      const seen = await this.engine.storage.transaction(ctx.documentId, async (tx) => ((await tx.documentExists()) ? tx.findRequest(ctx.participant, req.requestId) : null), { readOnly: true });
      if (seen) return (await this.engine.event(ctx, req, async () => assertNever())) as ArchiveMoveOk | OperationFail;

      // 0. 옮길 것을 읽고 거절을 본다
      const snap = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        await this.engine.requirePerson(tx, ctx, 'The person moves screens to the archive work on the screen. The AI cannot move them');
        // 2번이 볼 기준 검사를 먼저 해 둔다. 틀린 기준으로 보관 작업에 사본만 만들지 않게 한다
        await this.engine.checkBase(tx, ctx.participant, req.base);
        return this.snapshot(tx, req.instances);
      });

      // 보관 작업은 작업마다 하나다. 있으면 그 저장소로 가고, 없으면 고른 저장소(빼면 원래 작업과 같은 저장소)에 만든다(43.3절 2번)
      const existing = await this.archiveOf(ctx.documentId);
      // 보관 작업이 휴지통에 있으면 새 보관 작업을 만들지 않고 거절한다. 되살렸을 때 보관 작업이 둘이 되지 않게 하려는 것이다(trash/trash.ts)
      if (!existing) {
        const trashed = (await this.engine.storage.trashedDocuments()).find((x) => x.archiveOf === ctx.documentId);
        if (trashed) {
          throw new AicError(
            'INVALID_STATE',
            `The archive work of this work, ${trashed.id}, is in the trash. Restore it from the trash or delete it permanently there, then move the screens again`,
            'archive_in_trash',
            undefined,
            { archive: { id: trashed.id, title: trashed.title } },
          );
        }
      }
      const here = this.engine.storageOf(ctx.documentId);
      // 저장소가 하나인 코어(here 가 없다)는 고른 저장소를 보지 않는다
      const storage = existing ? this.engine.storageOf(existing.id) : here === undefined ? undefined : (req.storage ?? here);
      const sameStorage = storage === here;
      // 다른 저장소면 바이트를 먼저 옮긴다(copy.ts 와 같은 차례). 큰 원본은 저장소마다 digest 로 하나이므로 보관 작업의 id 가 정해지기 전에도 넣는다
      let blobs: Map<string, Buffer> | null = null;
      let firstId: string | null = null;
      if (!sameStorage) {
        firstId = existing?.id ?? (await this.newId(0, storage));
        await this.copyLargeOriginals(ctx.documentId, firstId, snap.files);
        blobs = await this.readBlobs(ctx.documentId, snap);
      }

      // 1. 보관 작업에 넣는다
      const archived = await this.archiveIn(ctx, req, snap, existing?.id ?? null, storage, blobs, firstId);
      if (archived.revision) this.engine.onCommit(archived.document, archived.revision);

      // 2. 원래 작업에서 뺀다
      return (await this.engine.event(ctx, req, async (tx, _plugin, merged) => {
        await this.engine.requirePerson(tx, ctx, 'The person moves screens to the archive work on the screen. The AI cannot move them');
        const now = await this.snapshot(tx, req.instances);
        // 1번 뒤에 그 화면이 바뀌었으면 보관 작업의 사본이 지금과 다르므로 지우지 않는다
        if (now.digest !== snap.digest) throw changedDuringMove();
        const changes = this.archiveOutChanges(now, archived, await tx.commonRecordsOfType('instance'), await this.engine.groupState(tx));
        const moved = req.instances.map((id) => ({ instance: id, to: archived.instances.get(id)! }));
        const names = moved.map((m) => `${m.instance} "${title(now.instances.find((r) => r.id === m.instance)!)}" as ${m.to}`).join(', ');
        const summary = `Moved ${moved.length} screens to archive work ${archived.document}: ${names}`;
        const cause = { archiveOut: { to: archived.document, instances: req.instances, moveId: req.moveId, archiveRevision: archived.revision } };
        const rev = await this.engine.history.appendCommonRevision(tx, { kind: 'instance', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause, summary, changes }, []);
        const out = await this.engine.success(ctx, tx, req.base, rev, { changes, ids: {}, created: [], summary, notices: [] }, merged);
        return { ...out, archive: { document: archived.document, revision: archived.revision, created: archived.created }, moved };
      })) as ArchiveMoveOk | OperationFail;
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /**
   * 옮길 화면과 함께 갈 것(032 43.4절 1번)을 원래 작업의 공통 상태에서 읽고, 화면마다 거절을 본다. 하나라도 걸리면 instances_refused 로 아무것도
   * 하지 않는다. 옮길 화면은 활성이든 지운 화면이든 된다.
   */
  private async snapshot(tx: DocTx, ids: string[]): Promise<Snapshot> {
    const doc = await tx.document();
    if (doc?.archiveOf) throw new AicError('INVALID_STATE', 'This work is an archive work. Its screens are not moved to another archive work', 'archive_work');
    const state = await this.engine.history.commonState(tx);
    const instances = new Map([...state.values()].filter((r) => r.type === 'instance' && r.owner === null).map((r) => [r.id, r]));
    const moving = ids.map((id) => {
      const r = instances.get(id);
      if (!r) throw new AicError('TARGET_NOT_FOUND', `Instance ${id} is not in this work`);
      const c = r.content as InstanceContent;
      if (c.movedTo) throw movedInstance(id, c.movedTo);
      return r;
    });
    const leaving = new Set(ids);
    const owned = [...state.values()].filter((r) => r.owner !== null && leaving.has(r.owner)).sort(byId);
    const ownedIds = new Set(owned.map((r) => r.id));

    // 화면마다 거절. 지우기의 거절(41.2절) 다음에 옮기기의 것을 본다
    const lc = await this.engine.leaveContext(tx);
    const refused: LeaveRefusal[] = [];
    const pointing = await this.pointing(tx, state, owned, ownedIds);
    for (const r of moving) {
      const c = r.content as InstanceContent;
      const { refusal } = await this.engine.leaveRefusal(tx, lc, r.id, instances, leaving, false);
      if (refusal) refused.push(refusal);
      else if (c.package === LINK_PACKAGE) refused.push({ instance: r.id, reason: 'link_instance' });
      else if (this.engine.loadedPlugin(c.package)?.manifest.dataVersion !== c.dataVersion) refused.push({ instance: r.id, reason: 'plugin_missing' });
      else if (pointing.get(r.id)?.length) refused.push({ instance: r.id, reason: 'referenced_by', referencedBy: pointing.get(r.id)! });
    }
    if (refused.length) throw instancesRefused('Screens were not moved to the archive work', refused);

    // 그 화면의 그룹과 그 위의 그룹들(폴더 나무, instances-and-switching.md 8절 6번), 옮길 record 를 가리키는 메모와 옮길 record 가 가리키는 메모,
    // 옮길 record 가 쓰는 작업 파일. 그룹은 위 그룹이 먼저 오게 단계 차례다. 보관 작업에서 같은 경로로 다시 짓기 때문이다
    const tree = new GroupTree(groupRecords(state.values()));
    const groupIds = new Set<RecordId>();
    for (const r of moving) {
      const g = (r.content as InstanceContent).group;
      for (let p: RecordId | null = typeof g === 'string' && tree.has(g) ? g : null; p !== null; p = tree.parent(p)) groupIds.add(p);
    }
    const groups = [...groupIds].map((id) => tree.get(id)!).sort((a, b) => tree.depth(a.id) - tree.depth(b.id) || byId(a, b));
    const groupParents = new Map(groups.map((g) => [g.id, tree.parent(g.id)]));
    const memoIds = new Set<RecordId>();
    for (const r of state.values()) if (r.type === 'memo' && isCoreRecord(r) && memoTargets(r.content).some((t) => ownedIds.has(t))) memoIds.add(r.id);
    for (const refs of (await this.engine.refs.refsFromMany(tx, state, [...ownedIds])).values()) {
      for (const ref of refs) if (isCoreId(ref.to) && state.get(ref.to)?.type === 'memo' && isCoreRecord(state.get(ref.to))) memoIds.add(ref.to);
    }
    const memos = [...memoIds].map((id) => state.get(id)!).sort(byId);
    const links = [...state.values()].filter((r) => r.type === 'link' && isCoreRecord(r) && linkMoves(r.content as LinkContent, ownedIds)).sort(byId);
    const fileIds = new Set<string>();
    for (const r of owned) collectFileIds(r.content, fileIds);
    const files = fileIds.size ? (await tx.workFiles()).filter((f) => fileIds.has(f.id)) : [];
    const digest = createHash('sha256')
      .update(canonicalJson({ instances: moving.map((r) => [r.id, r.content]), owned: owned.map((r) => [r.id, r.type, r.owner, r.content]) }))
      .digest('hex');
    return { title: doc?.title ?? tx.documentId, instances: moving, owned, groups, groupParents, memos, links, files, digest };
  }

  /**
   * 옮길 record 를 가리키는 남는 record(032 43.4절, referenced_by). 참조 목록(ref_index)으로 찾는다. 옮길 record 끼리, 소유 참조(owner), 메모의
   * 표시는 뺀다. 화면마다 가리키는 곳을 돌려준다.
   */
  private async pointing(tx: DocTx, state: StateView, owned: StoredRecord[], ownedIds: ReadonlySet<RecordId>): Promise<Map<RecordId, NonNullable<InstanceRefusal['referencedBy']>>> {
    const out = new Map<RecordId, NonNullable<InstanceRefusal['referencedBy']>>();
    if (owned.length === 0) return out;
    const to = await this.engine.refs.refsToMany(tx, state, owned.map((r) => r.id));
    for (const r of owned) {
      for (const ref of to.get(r.id) ?? []) {
        if (ref.kind === 'owner' || ownedIds.has(ref.from)) continue;
        const from = state.get(ref.from);
        if (!from || isCoreRecord(from)) continue;
        const list = out.get(r.owner!) ?? [];
        list.push({ record: ref.from, owner: from.owner, target: r.id });
        out.set(r.owner!, list);
      }
    }
    return out;
  }

  /** 다른 저장소의 보관 작업에 쓸 새 작업 id. 저장소 이름은 엔진의 newDocumentId 가 쓴다. */
  private async newId(attempt: number, storage: string | undefined): Promise<string> {
    try {
      return await this.engine.newDocumentId(attempt, storage);
    } catch (e) {
      throw new AicError('TARGET_NOT_FOUND', `Storage ${storage ?? ''} cannot be used: ${(e as Error).message}`, 'storage_unavailable');
    }
  }

  /**
   * 다른 저장소로 옮길 때 큰 원본을 먼저 옮긴다(copy.ts 의 copyLargeFiles 와 같은 차례). 이미 있으면 그대로 둔다. 작업 폴더의 파일은 원본이 원래 작업의
   * 폴더에 있고 보관 작업도 그 폴더를 쓰므로 옮기지 않는다.
   */
  private async copyLargeOriginals(from: string, to: string, files: WorkFileRow[]): Promise<void> {
    const large = files.filter((f) => f.large && f.originalRemovedAt === null && f.location !== 'folder');
    if (large.length === 0) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-archive-'));
    try {
      for (const f of large) {
        if (await this.engine.storage.hasLargeFile(to, f.digest)) continue;
        const opened = await this.engine.storage.readLargeFile(from, f.digest);
        if (!opened) continue;
        const file = path.join(dir, `${f.digest}.part`);
        await pipeline(opened.stream, fs.createWriteStream(file));
        await this.engine.storage.putLargeFile(to, f.digest, f.mediaType, file);
        fs.rmSync(file, { force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** 다른 저장소로 옮길 때 넣을 blob(작은 파일의 원본, 줄인 모양, 메모의 그림). 원래 작업에서 읽는다. */
  private readBlobs(documentId: string, snap: Snapshot): Promise<Map<string, Buffer>> {
    const digests = new Set<string>();
    for (const f of snap.files) {
      // 작업 폴더의 파일은 원본이 폴더에 있다. 줄인 모양만 DB 에 있다
      if (!f.large && f.originalRemovedAt === null && f.location !== 'folder') digests.add(f.digest);
      if (f.reduced) digests.add(f.reduced);
    }
    for (const m of snap.memos) {
      const d = (m.content as MemoContent).external?.image?.digest;
      if (d) digests.add(d);
    }
    return this.engine.storage.transaction(
      documentId,
      async (tx) => {
        const out = new Map<string, Buffer>();
        for (const d of digests) {
          const b = await tx.blobBytes(d);
          if (b) out.set(d, b);
        }
        return out;
      },
      { readOnly: true },
    );
  }

  /**
   * 1번(032 43.4절 1번). 보관 작업이 없으면 만들고(그 작업의 첫 revision 이 이것이다), 있으면 공통 revision 하나를 더한다. id 는 보관 작업의 차례로
   * 새로 받고 옛 id 와 새 id 의 짝을 cause 의 idMap 에 적는다. 같은 moveId 의 것이 이미 있으면 건너뛴다.
   */
  private async archiveIn(ctx: RequestContext, req: ArchiveMoveRequest, snap: Snapshot, existing: string | null, storage: string | undefined, blobs: Map<string, Buffer> | null, firstId: string | null): Promise<ArchiveIn> {
    if (existing) {
      const out = await this.engine.storage.transaction(existing, (tx) => this.putArchive(tx, ctx, req, snap, null, blobs));
      return out!;
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = attempt === 0 && firstId ? firstId : await this.newId(attempt, storage);
      const out = await this.engine.storage.transaction(id, (tx) => this.putArchive(tx, ctx, req, snap, { title: archiveTitle(snap.title), archiveOf: ctx.documentId }, blobs));
      if (out) return out;
    }
    throw new AicError('RESOURCE_LIMIT', 'Could not pick a work id for the archive work');
  }

  /** 보관 작업의 저장 작업 하나. create 를 주었는데 그 id 의 작업이 이미 있으면 아무것도 쓰지 않고 null 이다(다음 id 로 다시 한다). */
  private async putArchive(
    tx: DocTx,
    ctx: RequestContext,
    req: ArchiveMoveRequest,
    snap: Snapshot,
    create: { title: string; archiveOf: string } | null,
    blobs: Map<string, Buffer> | null,
  ): Promise<ArchiveIn | null> {
    const now = new Date().toISOString();
    let firstRev: RevisionId | undefined;
    if (create) {
      // 영구 삭제한 작업도 documents 의 줄이 남아 그 id 를 쥔다(trash/trash.ts). 그래서 documentExists 가 아니라 줄이 있는지를 본다
      if (await tx.document()) return null;
      await tx.insertDocument(create.title, now, { archiveOf: create.archiveOf });
      firstRev = await tx.nextRevisionId();
      await tx.insertBranch(COMMON, firstRev);
      for (const p of await tx.participants()) await tx.insertBranch(p.id, firstRev);
    } else {
      if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find archive work ${tx.documentId}`);
      // 같은 moveId 로 이미 넣었으면 건너뛴다(43.4절 4번). 그 사이 원래 작업의 화면이 바뀌었으면 사본이 지금과 다르므로 거절한다
      for (const r of await tx.revisionsOf(COMMON)) {
        const c = (r.cause as { archiveIn?: { moveId?: string; source?: string; instances?: Record<string, string> } } | null)?.archiveIn;
        if (r.kind !== 'instance' || c?.moveId !== req.moveId) continue;
        if (c.source !== snap.digest) throw changedDuringMove();
        return { document: tx.documentId, revision: r.id, created: false, instances: new Map(Object.entries(c.instances ?? {})) };
      }
      // 보관 작업에 처음 들어오는 참여자가 있으면 갈래를 만든다. 원래 작업에서 옮기는 사람은 보관 작업의 참여자다
      if (!(await tx.branch(ctx.participant))) await tx.insertBranch(ctx.participant, (await tx.latestRevision())!);
    }
    if (blobs) for (const b of blobs.values()) await tx.putBlobBytes(b);

    const ids = new Map<string, string>();
    const changes: ChangeRow[] = [];
    // 그룹. 보관 작업에 같은 부모 안의 같은 이름의 그룹이 있으면 그 그룹에 넣는다(같은 그룹을 나눠 옮긴 때). 위 그룹이 먼저 오므로 부모는 이미
    // 보관 작업의 id 로 바뀌어 있다(폴더 나무, instances-and-switching.md 8절 6번)
    const archiveGroups = await this.engine.groupState(tx);
    const archiveTree = new GroupTree(archiveGroups);
    // 이 옮기기에서 새로 만든 그룹은 나무에 없으므로 내용의 parent 로 본다
    const parentIn = (x: StoredRecord) => (archiveTree.has(x.id) ? archiveTree.parent(x.id) : ((x.content as GroupContent).parent ?? null));
    for (const g of snap.groups) {
      const c = g.content as GroupContent;
      const from = snap.groupParents.get(g.id) ?? null;
      const parent = from ? (ids.get(from) ?? null) : null;
      const same = archiveGroups.find((x) => (x.content as GroupContent).name === c.name && parentIn(x) === parent);
      if (same) {
        ids.set(g.id, same.id);
        continue;
      }
      const id = await tx.nextId(GROUP_PREFIX);
      ids.set(g.id, id);
      const after: GroupContent = withParent({ name: c.name, order: nextGroupOrder(archiveGroups), suggested: c.suggested === true }, parent);
      archiveGroups.push({ id, type: GROUP_TYPE, owner: null, content: after, rev: '' });
      changes.push({ record: id, type: GROUP_TYPE, owner: null, before: null, after });
    }
    const instanceIds = new Map<RecordId, RecordId>();
    for (const r of snap.instances) {
      const id = await tx.nextId('p');
      ids.set(r.id, id);
      instanceIds.set(r.id, id);
    }
    // 작업 파일. 보관 작업에 같은 바이트의 파일이 있으면 그 파일이다. 없으면 파일 줄을 새로 만든다. 같은 저장소면 바이트는 digest 로 함께 쓴다
    for (const f of snap.files) {
      const have = await tx.workFileByDigest(f.digest);
      if (have) {
        ids.set(f.id, have.id);
        continue;
      }
      const id = await tx.nextId('file-');
      ids.set(f.id, id);
      await tx.insertWorkFile({ ...f, id, keptUnusedAt: null });
    }
    for (const m of snap.memos) ids.set(m.id, await tx.nextId('memo'));
    for (const l of snap.links) ids.set(l.id, await tx.nextId('lnk'));
    for (const r of snap.owned) ids.set(r.id, await tx.nextId(prefixOf(r.id)));

    // 인스턴스는 보관 작업에서 활성이다. 보관 작업은 그 화면을 두고 읽고 고치는 곳이기 때문이다. 처음 만든 보관 작업의 편집 인스턴스는 첫 화면이다
    for (const r of snap.instances) {
      const { movedTo: _moved, group, ...c } = r.content as InstanceContent;
      const after: InstanceContent = { ...c, active: true, ...(group && ids.has(group) ? { group: ids.get(group)! } : {}) };
      changes.push({ record: instanceIds.get(r.id)!, type: 'instance', owner: null, before: null, after });
    }
    for (const r of snap.owned) changes.push({ record: ids.get(r.id)!, type: r.type, owner: instanceIds.get(r.owner!)!, before: null, after: remap(r.content, ids), position: null });
    for (const m of snap.memos) changes.push({ record: ids.get(m.id)!, type: 'memo', owner: null, before: null, after: memoCopy(m.content as MemoContent, ids) });
    for (const l of snap.links) changes.push({ record: ids.get(l.id)!, type: 'link', owner: null, before: null, after: linkCopy(l.content as LinkContent, ids) });

    const names = snap.instances.map((r) => `${instanceIds.get(r.id)} "${title(r)}" (was ${r.id})`).join(', ');
    const summary = `Moved in ${snap.instances.length} screens from work ${ctx.documentId}: ${names}`;
    const cause = {
      archiveIn: { from: ctx.documentId, instances: Object.fromEntries(instanceIds), moveId: req.moveId, idMap: Object.fromEntries(ids), source: snap.digest },
    };
    const rev = await this.engine.history.appendCommonRevision(
      tx,
      { ...(firstRev ? { id: firstRev, parents: [] } : {}), kind: 'instance', participant: ctx.participant, tool: ctx.tool, cause, summary, changes },
      [],
    );
    // 보관 작업의 참조 목록. 인스턴스마다 그 패키지의 플러그인이 뽑는다
    const pkgOf = new Map(snap.instances.map((r) => [instanceIds.get(r.id)!, (r.content as InstanceContent).package]));
    await this.engine.indexRefs(tx, async (owner) => this.engine.loadedPlugin(pkgOf.get(owner) ?? '')!, rev, changes);
    return { document: tx.documentId, revision: rev, created: create !== null, instances: instanceIds };
  }

  /**
   * 2번(032 43.4절 2번)의 변경. 옮긴 화면이 소유한 record 를 지우고, 인스턴스 record 는 지우지 않고 옮긴 표시(active false, movedTo)로 바꾼다. 옮긴
   * 화면만 들어 있던 그룹은 보관 작업으로 갔으므로 지운다. 그룹이 겹치면(폴더 나무) 아래 그룹부터 보고, 남는 화면이나 남는 안쪽 그룹이 있는 그룹은
   * 두어 안쪽 그룹의 부모가 없어지지 않게 한다. 메모는 그대로 둔다.
   */
  private archiveOutChanges(snap: Snapshot, archived: ArchiveIn, instanceRows: StoredRecord[], groupRows: StoredRecord[]): ChangeRow[] {
    const changes: ChangeRow[] = [];
    for (const r of snap.instances) {
      const { group: _group, ...c } = r.content as InstanceContent;
      changes.push({ record: r.id, type: 'instance', owner: null, before: r.content, after: { ...c, active: false, movedTo: { document: archived.document, instance: archived.instances.get(r.id)! } } });
    }
    for (const r of snap.owned) changes.push({ record: r.id, type: r.type, owner: r.owner, before: r.content, after: null });
    const leaving = new Set(snap.instances.map((r) => r.id));
    const tree = new GroupTree(groupRows);
    const gone = new Set<RecordId>();
    const removed: ChangeRow[] = [];
    // snap.groups 는 위 그룹이 먼저이므로 거꾸로 보면 아래 그룹부터다
    for (const g of [...snap.groups].reverse()) {
      const stays = instanceRows.some((r) => r.owner === null && !leaving.has(r.id) && (r.content as InstanceContent).group === g.id && !(r.content as InstanceContent).movedTo);
      const inner = tree.children(g.id).some((k) => !gone.has(k.id));
      if (stays || inner) continue;
      gone.add(g.id);
      removed.unshift({ record: g.id, type: GROUP_TYPE, owner: null, before: g.content, after: null });
    }
    return [...changes, ...removed];
  }
}

/** 1번 뒤에 그 화면이 바뀌었다. 보관 작업의 사본은 그대로 두고 원래 작업에서는 아무것도 지우지 않는다. 다시 옮기려면 새 moveId 로 한다. */
function changedDuringMove(): AicError {
  return new AicError(
    'INVALID_STATE',
    'A screen changed while it was being moved. Nothing was removed from this work, and the archive work keeps a copy of the earlier state. Move it again',
    'changed_during_move',
  );
}

function title(r: StoredRecord): string {
  const c = r.content as InstanceContent;
  return c.title ?? c.package;
}

function byId(a: StoredRecord, b: StoredRecord): number {
  const na = Number(a.id.replace(/\D/g, ''));
  const nb = Number(b.id.replace(/\D/g, ''));
  return a.id.replace(/\d/g, '').localeCompare(b.id.replace(/\d/g, '')) || na - nb;
}

function assertNever(): never {
  throw new Error('A request that was already done ran again');
}
