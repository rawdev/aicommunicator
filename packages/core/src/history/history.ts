// revision 과 각자의 history(017 4.2절). 끝 상태를 계산하는 곳이 여기 하나다.
import { revisionSeq, sameContent, type ParticipantId, type PendingChange, type RecordId, type RevisionId } from '@aic/protocol';
import { COMMON, instancePlugin, type ChangeRow, type DocTx, type OverlayRow, type RevisionRow, type StoredRecord } from '../store/store.ts';
import { LINK_PACKAGE } from '../switch/editing.ts';

export type StateView = Map<RecordId, StoredRecord>;

export interface Revision extends RevisionRow {
  changes: ChangeRow[];
}

export interface NewRevision {
  id?: RevisionId;
  kind: RevisionRow['kind'];
  parents?: RevisionId[];
  participant: ParticipantId | null;
  tool?: unknown;
  requestId?: string | null;
  cause?: unknown;
  summary: string;
  changes: ChangeRow[];
  createdAt?: string;
}

export interface AppliedEntry {
  revision: RevisionId;
  participant: ParticipantId;
  mode: 'original' | 'correction';
}

export interface RebuildReport {
  ok: boolean;
  differences: string[];
}

/**
 * 되돌리기의 표시(032 42.2절). 바뀐 record 가 없는 사람의 revision 으로, 그 사람의 아직 공통에 들지 않은 revision 하나를 거두거나
 * (withdraw, cause { withdraw: R }) 되돌려 넣는다(reinstate, cause { reinstate: R }). 표시는 그 사람의 갈래에서 R 보다 뒤에 있다.
 * 새 revision 을 넣는 저장 작업만 캐시하는 표를 바꾼다는 약속(cache.ts)을 지키려고 표시도 revision 이다.
 */
export const MARK_KINDS: ReadonlySet<RevisionRow['kind']> = new Set(['withdraw', 'reinstate']);

/** 차례대로 놓인 revision 가운데 지금 거둔 것. 표시를 차례로 읽어 마지막 표시가 withdraw 인 revision 이다. */
export function withdrawnIn(revs: ReadonlyArray<Pick<RevisionRow, 'kind' | 'cause'>>): Set<RevisionId> {
  const out = new Set<RevisionId>();
  for (const r of revs) {
    const c = r.cause as { withdraw?: unknown; reinstate?: unknown } | null;
    if (r.kind === 'withdraw' && typeof c?.withdraw === 'string') out.add(c.withdraw);
    else if (r.kind === 'reinstate' && typeof c?.reinstate === 'string') out.delete(c.reinstate);
  }
  return out;
}

/**
 * 표시와 거둔 revision 을 뺀 것. 차례는 그대로다. 내용을 계산하는 곳(overlay, 합치기, 과거 보기)과 다른 참여자에게 보이는 곳(read_changes,
 * others_pending)이 이것만 본다. 표시는 언제나 그 revision 보다 뒤이므로, 어느 구간을 읽든 그 구간의 revision 을 거둔 표시는 같은 구간에 있다.
 */
export function liveRevisions<T extends Pick<RevisionRow, 'id' | 'kind' | 'cause'>>(revs: T[]): T[] {
  if (!revs.some((r) => MARK_KINDS.has(r.kind))) return revs;
  const withdrawn = withdrawnIn(revs);
  return revs.filter((r) => !MARK_KINDS.has(r.kind) && !withdrawn.has(r.id));
}

function applyChange(state: StateView, c: ChangeRow, rev: RevisionId) {
  if (c.after === null) state.delete(c.record);
  else state.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev });
}

export class History {
  /**
   * 플러그인의 그 버전을 받은 곳과 sha256 의 JSON(plugin-source-updates 4절). 켤 때 start.ts 가 이 컴퓨터의 설치 기록으로 정한다. 모르면
   * (설치 패키지에 든 것, 손으로 넣은 것) null 이고 저장소에는 곳 없이 적힌다.
   */
  pluginPlace: (plugin: string, version: string) => string | null = () => null;

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  async commonEnd(tx: DocTx): Promise<RevisionId> {
    return (await tx.branch(COMMON))!.end;
  }

  async participantEnd(tx: DocTx, p: ParticipantId): Promise<RevisionId> {
    return (await tx.branch(p))!.end;
  }

  async lastApplied(tx: DocTx, p: ParticipantId): Promise<RevisionId> {
    return (await tx.branch(p))!.lastApplied;
  }

  async withChanges(tx: DocTx, r: RevisionRow): Promise<Revision> {
    return { ...r, changes: await tx.changesOf(r.id) };
  }

  /** lastApplied 뒤의 것, 순서대로. 되돌리기의 표시와 거둔 revision 은 뺀다(032 42.2절). */
  async pendingRevisions(tx: DocTx, p: ParticipantId): Promise<Revision[]> {
    return liveRevisions(await tx.revisionsWithChanges(p, revisionSeq(await this.lastApplied(tx, p))));
  }

  async commonState(tx: DocTx): Promise<StateView> {
    return new Map((await tx.commonRecords()).map((r) => [r.id, r]));
  }

  /** 공통 끝 상태 위에 그 참여자의 overlay. */
  async view(tx: DocTx, p: ParticipantId): Promise<StateView> {
    const state = await this.commonState(tx);
    for (const o of await tx.overlay(p)) {
      if (o.content === null) state.delete(o.id);
      else state.set(o.id, { id: o.id, type: o.type, owner: o.owner, content: o.content, rev: o.rev });
    }
    return state;
  }

  /**
   * 그 참여자가 보는 record 하나. view(tx, p).get(id) 와 같고 공통 record 전체를 읽지 않는다. read_changes 가 작업 개요(brief1) 하나만 볼 때
   * 쓴다(draft_work_reading_note.md 4절). 큰 작업의 records 는 1MB 가 넘는다.
   */
  async recordInView(tx: DocTx, p: ParticipantId, id: RecordId): Promise<StoredRecord | null> {
    // view 처럼 뒤의 줄이 앞의 줄을 덮는다
    const o = (await tx.overlay(p)).filter((r) => r.id === id).at(-1);
    if (o) return o.content === null ? null : { id: o.id, type: o.type, owner: o.owner, content: o.content, rev: o.rev };
    return (await tx.commonRecordsByIds([id]))[0] ?? null;
  }

  /** 과거 보기와 생성 기준. 공통 끝과 참여자 끝 두 revision 으로 복원한다(011 8절). */
  async pastView(tx: DocTx, common: RevisionId, participantEnd: RevisionId): Promise<StateView> {
    const end = await tx.revisionInfo(participantEnd);
    return this.stateAt(tx, common, end && end.branch !== COMMON ? { branch: end.branch, seq: end.seq } : null);
  }

  /**
   * 공통 history 를 common 까지 따라간 상태 위에, branch 의 revision 가운데 그때까지 공통에 들지 않은 것(seq 까지)을 얹는다. 그때까지 거둔
   * revision 은 그때 그 참여자가 보던 내용에 없다(032 42.2절).
   */
  private async stateAt(tx: DocTx, common: RevisionId, own: { branch: ParticipantId; seq: number } | null): Promise<StateView> {
    const commonSeq = revisionSeq(common);
    const state: StateView = new Map();
    for (const r of await tx.revisionsWithChanges(COMMON, 0, commonSeq)) {
      for (const c of r.changes) applyChange(state, c, r.id);
    }
    if (!own) return state;
    let appliedSeq = 0;
    const merges = await tx.mergesUpTo(commonSeq);
    const infos = await tx.revisionInfos(merges.map((m) => m.participantRevision));
    for (const m of merges) {
      const pr = infos.get(m.participantRevision);
      if (pr && pr.branch === own.branch) appliedSeq = Math.max(appliedSeq, pr.seq);
    }
    for (const r of liveRevisions(await tx.revisionsWithChanges(own.branch, appliedSeq, own.seq))) {
      for (const c of r.changes) applyChange(state, c, r.id);
    }
    return state;
  }

  /**
   * 참여자 revision 이 만들어졌을 때 그 참여자가 본 상태. 공통 revision 이면 공통 history 의 그때 상태이고, viewer 를 주면 그 위에 viewer 의
   * 그때까지 공통에 들지 않은 revision 을 얹은 것, 곧 viewer 가 그때 보던 상태다. restore 는 요청자를 viewer 로 준다. 공통 상태만 쓰면
   * 사람이 화면을 열지 않아 아직 공통에 들지 않은 AI 의 변경이 다른 화면에서까지 지워진다(2026-12-06, exchange.check 6단계).
   */
  async viewAtRevision(tx: DocTx, rev: RevisionId, viewer?: ParticipantId): Promise<StateView> {
    const r = await tx.revisionInfo(rev);
    if (!r) throw new Error(`Revision ${rev} does not exist`);
    if (r.branch === COMMON) return this.stateAt(tx, rev, viewer && viewer !== COMMON ? { branch: viewer, seq: r.seq } : null);
    let commonAt = (await tx.branch(COMMON))!.forkedFrom;
    for (const c of await tx.revisionsOf(COMMON, 0, r.seq)) commonAt = c.id;
    return this.pastView(tx, commonAt, rev);
  }

  async appendParticipantRevision(tx: DocTx, p: ParticipantId, r: NewRevision): Promise<RevisionId> {
    const id = r.id ?? (await tx.nextRevisionId());
    await tx.insertRevision(
      {
        id,
        seq: revisionSeq(id),
        branch: p,
        kind: r.kind,
        parents: r.parents ?? [await this.participantEnd(tx, p)],
        participant: p,
        tool: r.tool ?? null,
        requestId: r.requestId ?? null,
        cause: r.cause ?? null,
        summary: r.summary,
        createdAt: r.createdAt ?? this.now(),
      },
      r.changes,
    );
    await tx.setBranchEnd(p, id);
    await this.refreshOverlay(tx, p);
    return id;
  }

  /** 합치기와 보정. applied 는 함께 공통에 든 참여자 revision 들이다. */
  async appendCommonRevision(tx: DocTx, r: NewRevision, applied: AppliedEntry[]): Promise<RevisionId> {
    const id = r.id ?? (await tx.nextRevisionId());
    const parents = r.parents ?? [await this.commonEnd(tx), ...lastPerParticipant(applied)];
    await tx.insertRevision(
      {
        id,
        seq: revisionSeq(id),
        branch: COMMON,
        kind: r.kind,
        parents,
        participant: r.participant,
        tool: r.tool ?? null,
        requestId: r.requestId ?? null,
        cause: r.cause ?? null,
        summary: r.summary,
        createdAt: r.createdAt ?? this.now(),
      },
      r.changes,
    );
    // 변경을 차례대로 공통 record 에 얹는다. 합치기 revision 은 record 수백 개를 바꾸므로 한 번에 보낸다(applyCommonRecords)
    await tx.applyCommonRecords(r.changes.map((c) => ({ id: c.record, record: c.after === null ? null : { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: id } })));
    for (const c of r.changes) {
      // 인스턴스를 만들거나 버전을 올리면 저장소의 플러그인 목록에 같은 저장 작업으로 적는다(032 2.4절 10번). 코어 안의 외부 연결은 받을 것이 아니라 뺀다.
      const plugin = c.type === 'instance' && c.after !== null ? instancePlugin(c.after) : null;
      if (plugin && plugin.plugin !== LINK_PACKAGE) await tx.notePlugin(plugin.plugin, plugin.version, this.pluginPlace(plugin.plugin, plugin.version));
    }
    await tx.setBranchEnd(COMMON, id);
    await tx.insertMerges(
      id,
      applied.map((a) => ({ participantRevision: a.revision, mode: a.mode })),
    );
    // 참여자마다 들인 revision 가운데 가장 뒤의 것이 반영 기록보다 뒤면 그것으로 바꾼다. 하나씩 바꾸던 것과 끝 상태가 같고 참여자마다 한 번만 쓴다
    const lastApplied = new Map<ParticipantId, RevisionId>();
    for (const a of applied) {
      const cur = lastApplied.get(a.participant) ?? (await tx.branch(a.participant))!.lastApplied;
      if (revisionSeq(a.revision) > revisionSeq(cur)) lastApplied.set(a.participant, a.revision);
    }
    for (const [p, rev] of lastApplied) await tx.setLastApplied(p, rev);
    // overlay 는 공통 상태와 남은 revision 으로 정해진다. 바뀐 record 도 들인 revision 도 없는 revision(옮김)은 둘 다 그대로 두므로 다시 만들지 않는다
    if (r.changes.length > 0 || applied.length > 0) {
      for (const b of await tx.branches()) {
        if (b.participant !== COMMON) await this.refreshOverlay(tx, b.participant);
      }
    }
    return id;
  }

  /**
   * overlay 는 남은 revision 을 지금 공통 끝 상태 위에 차례로 얹어 만든다. 공통과 같은 record 는 남기지 않는다. common 은 남은 revision 이
   * 건드린 record 만 보므로 그 record 들만 있어도 된다.
   */
  private computeOverlay(pending: Revision[], common: StateView): OverlayRow[] {
    const touched = new Map<RecordId, { type: string; owner: RecordId | null; content: unknown | null; rev: RevisionId; first: unknown }>();
    for (const r of pending) {
      for (const c of r.changes) {
        const first = touched.has(c.record) ? touched.get(c.record)!.first : c.before;
        touched.set(c.record, { type: c.type, owner: c.owner, content: c.after, rev: r.id, first });
      }
    }
    const rows: OverlayRow[] = [];
    for (const [id, { first, ...o }] of touched) {
      // 바꿨다 되돌린 record 는 이 참여자가 바꾼 것이 없다. 공통의 값을 그대로 본다(011 9.3절).
      if (sameContent(first, o.content)) continue;
      const cur = common.get(id);
      if (o.content === null ? cur !== undefined : !cur || !sameContent(cur.content, o.content)) rows.push({ id, ...o });
    }
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * 그 참여자의 남은 revision 이 건드린 record 의 공통 값만 읽는다. records 전체(큰 작업은 1MB 가 넘는다)를 읽지 않으므로, 옮기기처럼 record 를
   * 바꾸지 않는 공통 revision 이나 남은 revision 이 없는 참여자는 records 를 읽지 않는다(032 22절 8번).
   */
  private async refreshOverlay(tx: DocTx, p: ParticipantId) {
    const pending = await this.pendingRevisions(tx, p);
    const ids = [...new Set(pending.flatMap((r) => r.changes.map((c) => c.record)))];
    const common: StateView = new Map((await tx.commonRecordsByIds(ids)).map((r) => [r.id, r]));
    await tx.replaceOverlay(p, this.computeOverlay(pending, common));
  }

  /** 011 9.3절. 그 참여자가 보는 상태의 모든 record 가 공통 끝 상태와 내용이 같은가. */
  async sameAsCommon(tx: DocTx, p: ParticipantId): Promise<boolean> {
    const common = await this.commonState(tx);
    const mine = await this.view(tx, p);
    if (common.size !== mine.size) return false;
    for (const [id, rec] of mine) {
      const c = common.get(id);
      if (!c || !sameContent(c.content, rec.content)) return false;
    }
    return true;
  }

  /** changes 와 merges 로 다시 만들어 records, overlays 와 견준다. */
  async rebuild(tx: DocTx): Promise<RebuildReport> {
    const differences: string[] = [];
    const replay: StateView = new Map();
    for (const r of await tx.revisionsWithChanges(COMMON)) {
      for (const c of r.changes) applyChange(replay, c, r.id);
    }
    const stored = await this.commonState(tx);
    compareStates('records', replay, stored, differences);

    const latest = revisionSeq(await this.commonEnd(tx));
    const applied = new Map<string, number>();
    const merges = await tx.mergesUpTo(latest);
    const infos = await tx.revisionInfos(merges.map((m) => m.participantRevision));
    for (const m of merges) {
      const pr = infos.get(m.participantRevision);
      if (pr) applied.set(pr.branch, Math.max(applied.get(pr.branch) ?? 0, pr.seq));
    }
    for (const b of await tx.branches()) {
      if (b.participant === COMMON) continue;
      const lastSeq = applied.get(b.participant) ?? revisionSeq(b.forkedFrom);
      if (lastSeq !== revisionSeq(b.lastApplied)) {
        differences.push(`branches ${b.participant}: the applied record is h${lastSeq}, the stored one is ${b.lastApplied}`);
      }
      const rows = this.computeOverlay(liveRevisions(await tx.revisionsWithChanges(b.participant, lastSeq)), replay);
      const saved = (await tx.overlay(b.participant)).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
      if (rows.length !== saved.length) differences.push(`overlays ${b.participant}: ${rows.length} and ${saved.length}`);
      rows.forEach((row, i) => {
        const s = saved[i];
        if (!s || s.id !== row.id || !sameContent(s.content, row.content)) {
          differences.push(`overlays ${b.participant}: ${row.id} differs`);
        }
      });
    }
    return { ok: differences.length === 0, differences };
  }
}

function lastPerParticipant(applied: AppliedEntry[]): RevisionId[] {
  const last = new Map<string, RevisionId>();
  for (const a of applied) last.set(a.participant, a.revision);
  return [...last.values()];
}

function compareStates(label: string, a: StateView, b: StateView, out: string[]) {
  for (const [id, rec] of a) {
    const o = b.get(id);
    if (!o) out.push(`${label}: ${id} is not in the stored state`);
    else if (!sameContent(rec.content, o.content)) out.push(`${label}: the content of ${id} differs`);
  }
  for (const id of b.keys()) {
    if (!a.has(id)) out.push(`${label}: ${id} is not in the rebuilt state`);
  }
}

/** 아직 공통에 들지 않은 revision 을 읽는 쪽에 건네는 모양으로 옮긴다. */
export function toPendingChange(r: Revision): PendingChange {
  return {
    revision: r.id,
    participant: r.participant ?? '',
    summary: r.summary,
    changes: r.changes.map((c) => ({
      record: c.record,
      type: c.type,
      owner: c.owner,
      action: c.before === null ? 'add' : c.after === null ? 'remove' : c.position?.moved ? 'move' : 'update',
      before: c.before,
      after: c.after,
    })),
  };
}

export function snapshotOf(view: StateView) {
  const records: Record<string, { id: string; type: string; owner: string | null; content: unknown }> = {};
  for (const r of [...view.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))) {
    records[r.id] = { id: r.id, type: r.type, owner: r.owner, content: r.content };
  }
  return { records };
}
