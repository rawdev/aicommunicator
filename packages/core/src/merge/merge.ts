// revision 단위 합치기와 부딪힘을 푼 뒤 다시 이어 가기(011 9.2절 3번, 9.4절, 017 4.4절).
// 판정은 저장된 데이터만으로 하고 플러그인을 부르지 않는다.
import { revisionSeq, sameContent, type Conflict, type ConflictSide, type Notice, type ParticipantId, type RecordId, type RevisionId } from '@aic/protocol';
import type { AppliedEntry, History, Revision, StateView } from '../history/history.ts';
import type { RefIndex } from '../refindex/refindex.ts';
import { COMMON, type ChangeRow, type DocTx } from '../store/store.ts';

export interface MergeResult {
  mergeRevision?: RevisionId;
  applied: AppliedEntry[];
  heldFrom?: { participant: ParticipantId; revision: RevisionId };
  conflicts: Conflict[];
  notices: Notice[];
  records: RecordId[];
}

export type Take = 'mine' | 'theirs';

export interface PreparedCorrection {
  conflicts: Conflict[];
  covered: AppliedEntry[];
  withdrawn: RevisionId[];
  final: StateView;
  changes: ChangeRow[];
}

interface Found {
  record: RecordId;
  reason: Conflict['reason'];
  sides: ConflictSide[];
}

interface Other {
  x: ParticipantId;
  view: StateView;
  touched: Map<RecordId, RevisionId>;
}

export class Merge {
  constructor(
    private readonly history: History,
    private readonly refs: RefIndex,
  ) {}

  private async other(tx: DocTx, x: ParticipantId): Promise<Other> {
    const touched = new Map<RecordId, RevisionId>();
    for (const r of await this.history.pendingRevisions(tx, x)) {
      for (const c of r.changes) touched.set(c.record, r.id);
    }
    return { x, view: await this.history.view(tx, x), touched };
  }

  /** 그 참여자의 남은 revision 에서 record 마다의 처음과 끝 값. 둘이 같으면 그 참여자는 바꾼 것이 없다. */
  private chains(revisions: Revision[]): Chains {
    const out: Chains = new Map();
    for (const r of revisions) {
      for (const c of r.changes) {
        const prev = out.get(c.record);
        out.set(c.record, { first: prev ? prev.first : c.before, last: c.after });
      }
    }
    return out;
  }

  /** 요청자가 아닌 참여자마다, 기준까지의 revision 을 순서대로 넣어 보다가 처음 부딪히는 곳에서 멈춘다. */
  async mergeUpTo(tx: DocTx, requester: ParticipantId, base: RevisionId): Promise<MergeResult> {
    const baseSeq = revisionSeq(base);
    const participants = (await tx.branches()).filter((b) => b.participant !== COMMON).map((b) => b.participant);
    // 합칠 것: 요청자가 아닌 참여자마다 기준까지의 남은 revision. 남은 revision 이 없는 참여자는 아래 반복에서 바뀌는 것이 없다.
    const todo: Array<{ y: ParticipantId; pending: Revision[] }> = [];
    for (const y of participants) {
      if (y === requester) continue;
      const pending = (await this.history.pendingRevisions(tx, y)).filter((r) => r.seq <= baseSeq);
      if (pending.length > 0) todo.push({ y, pending });
    }
    // 합칠 것이 없으면(대부분의 요청이다) 공통 records 전체(큰 작업은 1MB 가 넘는다)와 요청자의 상태를 읽지 않고 끝낸다. 아무것도 쓰지 않고
    // 아래와 같은 결과를 돌려준다(032 22절 8번).
    if (todo.length === 0) return { applied: [], conflicts: await tx.openConflicts(), notices: [], records: [], heldFrom: undefined };
    const cand = await this.history.commonState(tx);
    const original = new Map(cand);
    const other = await this.other(tx, requester);

    const applied: AppliedEntry[] = [];
    const merged = new Map<RecordId, ChangeRow & { source: RevisionId }>();
    const held: Array<{ participant: ParticipantId; revision: RevisionId }> = [];
    const pendingNotices: Array<{ participant: ParticipantId; notice: Notice }> = [];
    const found: Found[] = [];

    for (const { y, pending } of todo) {
      // 처음 부딪히는 곳 앞까지만 공통에 든다. "끝 상태" 는 실제로 들어가는 앞 구간의 끝으로 정해야 하므로,
      // 멈춘 곳이 나오면 그 앞 구간만으로 다시 계산한다. 뒤 revision 에 맡긴 검사가 빠진 채 남지 않는다.
      let n = pending.length;
      let stop: { problems: Found[]; revision: RevisionId } | null = null;
      let run = await this.runPrefix(tx, y, pending.slice(0, n), cand, original, other, participants);
      while (run.stopAt < n) {
        stop = { problems: run.problems, revision: pending[run.stopAt].id };
        n = run.stopAt;
        run = await this.runPrefix(tx, y, pending.slice(0, n), cand, original, other, participants);
      }
      cand.clear();
      for (const [k, v] of run.cand) cand.set(k, v);
      for (const c of run.changes) {
        const prev = merged.get(c.record);
        merged.set(c.record, {
          ...c,
          before: original.get(c.record)?.content ?? null,
          position: { refs: { ...prev?.position?.refs, ...c.position?.refs }, moved: Boolean(prev?.position?.moved || c.position?.moved) },
          sourceRevision: c.source,
        });
      }
      applied.push(...run.applied);
      pendingNotices.push(...run.notices);
      if (stop) {
        found.push(...stop.problems);
        held.push({ participant: y, revision: stop.revision });
      }
    }

    for (const f of found) await this.saveConflict(tx, f);

    const result: MergeResult = { applied, conflicts: [], notices: [], records: [], heldFrom: held[0] };
    if (applied.length > 0) {
      // 바꿨다 되돌린 record 는 공통에서 바뀐 것이 없다. 변경 줄을 남기지 않는다.
      const effective = [...merged.values()].filter((c) => !sameContent(c.before, c.after));
      const id = await this.history.appendCommonRevision(
        tx,
        {
          kind: 'merge',
          participant: null,
          summary: `Merged: ${applied.map((a) => a.revision).join(', ')}`,
          changes: effective.map(({ source: _source, ...c }) => c),
        },
        applied,
      );
      await this.refs.copy(
        tx,
        id,
        effective.filter((c) => c.after !== null).map((c) => ({ from: c.source, record: c.record })),
      );
      const appliedSet = new Set(applied.map((a) => a.revision));
      for (const open of await tx.openConflicts()) {
        if (open.sides.some((s) => appliedSet.has(s.revision))) await tx.resolveConflict(open.id, id);
      }
      for (const [idx, n] of pendingNotices.entries()) await tx.insertNotice(revisionSeq(id), idx, n.participant, n.notice);
      result.mergeRevision = id;
      result.records = effective.map((c) => c.record);
    }
    result.conflicts = await tx.openConflicts();
    result.notices = pendingNotices.map((n) => n.notice);
    return result;
  }

  /** 앞 구간 revs 를 차례로 넣어 본다. 체인(처음과 끝 값)은 이 구간만으로 계산한다. 부딪히면 그 위치에서 멈춘다. */
  private async runPrefix(tx: DocTx, y: ParticipantId, revs: Revision[], cand0: StateView, original: StateView, other: Other, participants: ParticipantId[]) {
    const cand: StateView = new Map(cand0);
    const chains = this.chains(revs);
    const changes: Array<ChangeRow & { source: RevisionId }> = [];
    const applied: AppliedEntry[] = [];
    const notices: Array<{ participant: ParticipantId; notice: Notice }> = [];
    for (let i = 0; i < revs.length; i += 1) {
      const r = revs[i];
      const problems = await this.check(tx, r, y, cand, original, other, chains);
      if (problems.length > 0) return { stopAt: i, problems, cand, changes, applied, notices };
      for (const notice of await this.positionNotices(tx, r, y, cand, other)) notices.push({ participant: y, notice });
      const effective = effectiveChanges(r, chains);
      for (const c of effective) {
        if (c.after === null) cand.delete(c.record);
        else cand.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: r.id });
        changes.push({ ...c, source: r.id });
      }
      // 무른 참조의 대상이 사라졌으면 부딪힘이 아니라 알림이다. 모든 참여자에게 남긴다(029 6절).
      const removed = effective.filter((c) => c.after === null).map((c) => c.record);
      const written = effective.filter((c) => c.after !== null).map((c) => c.record);
      const soft = [...(await this.refs.softNotices(tx, cand, removed, written, y)), ...(await this.softNoticesAgainst(tx, other, y, cand, removed, written))];
      for (const notice of soft) {
        for (const p of participants) notices.push({ participant: p, notice });
      }
      applied.push({ revision: r.id, participant: y, mode: 'original' });
    }
    return { stopAt: revs.length, problems: [] as Found[], cand, changes, applied, notices };
  }

  /**
   * revision 하나를 넣어도 되는지 본다. "다르다" 는 끝 상태로 정한다(011 9.3절). 그 참여자의 남은 revision 전체의
   * 끝 값이 상대와 같거나, 어느 한쪽이 바꿨다 되돌려 공통과 같으면 과정은 묻지 않는다.
   */
  private async check(tx: DocTx, r: Revision, y: ParticipantId, cand: StateView, original: StateView, other: Other, chains: Chains): Promise<Found[]> {
    const out: Found[] = [];
    const add = (f: Found) => {
      if (!out.some((o) => o.record === f.record && o.reason === f.reason)) out.push(f);
    };
    const mine = (id: RecordId, content: unknown): ConflictSide => ({ participant: y, revision: r.id, record: id, content: content ?? null });
    const changes = effectiveChanges(r, chains);
    const writes = new Map(changes.map((c) => [c.record, c]));
    const { x, view: xView, touched: xTouched } = other;

    for (const c of changes) {
      const end = chains.has(c.record) ? chains.get(c.record)!.last : c.after;
      const cv = cand.get(c.record)?.content ?? null;
      if (!sameContent(cv, c.before) && !sameContent(cv, c.after) && !sameContent(cv, end)) {
        add({ record: c.record, reason: 'same_record', sides: [mine(c.record, end), await this.commonSide(tx, c.record, cv)] });
      }
      const xr = xTouched.get(c.record);
      if (xr) {
        const start = original.get(c.record)?.content ?? null;
        const xv = xView.get(c.record)?.content ?? null;
        if (!sameContent(xv, start) && !sameContent(end, start) && !sameContent(xv, end)) {
          add({ record: c.record, reason: 'same_record', sides: [mine(c.record, end), { participant: x, revision: xr, record: c.record, content: xv }] });
        }
      }
    }

    const alive = (id: RecordId, state: StateView) => {
      const w = writes.get(id);
      if (w) return w.after !== null;
      return state.has(id);
    };

    // 이 revision 이 내용 참조로 가리키는 것이 지워졌는가. 무른 참조는 알림으로 다룬다(029 6절).
    for (const ref of await tx.refsOfRevision(r.id)) {
      if (ref.kind === 'owner' || ref.soft || !writes.has(ref.from) || writes.get(ref.from)!.after === null) continue;
      // 같은 참여자의 뒤 revision 이 이 record 를 또 바꿨으면 끝 상태의 참조는 그 revision 에서 본다(011 9.3절).
      const chain = chains.get(ref.from);
      if (chain && !sameContent(chain.last, writes.get(ref.from)!.after)) continue;
      const content = writes.get(ref.from)!.after;
      if (!alive(ref.to, cand)) {
        add({ record: ref.from, reason: 'ref_deleted', sides: [mine(ref.from, content), await this.commonSide(tx, ref.to, null)] });
      } else if (xTouched.has(ref.to) && !alive(ref.to, xView)) {
        add({
          record: ref.from,
          reason: 'ref_deleted',
          sides: [mine(ref.from, content), { participant: x, revision: xTouched.get(ref.to)!, record: ref.to, content: null }],
        });
      }
    }

    // 그 반대. 이 revision 이 지운 것을 공통이나 상대의 overlay 가 가리키는가
    for (const c of changes) {
      if (c.after !== null) continue;
      for (const ref of await this.refs.refsTo(tx, cand, c.record)) {
        if (ref.kind === 'owner' || ref.soft || writes.has(ref.from)) continue;
        add({ record: ref.from, reason: 'ref_deleted', sides: [mine(c.record, null), await this.commonSide(tx, ref.from, cand.get(ref.from)?.content ?? null)] });
      }
      for (const ref of await this.refs.refsTo(tx, xView, c.record)) {
        if (ref.kind === 'owner' || ref.soft || writes.has(ref.from) || !xTouched.has(ref.from)) continue;
        add({
          record: ref.from,
          reason: 'ref_deleted',
          sides: [mine(c.record, null), { participant: x, revision: xTouched.get(ref.from)!, record: ref.from, content: xView.get(ref.from)?.content ?? null }],
        });
      }
    }
    return out;
  }

  /**
   * 요청자의 아직 남은 변경과 견준 무른 참조의 알림. 넣는 revision 이 쓴 record 가 요청자가 지운 것을 가리키거나,
   * 넣는 revision 이 지운 것을 요청자의 record 가 가리키면 알린다. hard 참조라면 ref_deleted 부딪힘이 되는 자리다.
   */
  private async softNoticesAgainst(tx: DocTx, other: Other, y: ParticipantId, cand: StateView, removed: RecordId[], written: RecordId[]): Promise<Notice[]> {
    const out: Notice[] = [];
    const push = (from: RecordId, to: RecordId, kind: string, by: string) =>
      out.push({ kind: 'ref_target_removed', record: from, by, detail: { target: to, kind } });
    for (const id of written) {
      for (const ref of await this.refs.refsFrom(tx, cand, id)) {
        if (ref.soft && other.touched.has(ref.to) && !other.view.has(ref.to)) push(ref.from, ref.to, ref.kind, other.x);
      }
    }
    for (const id of removed) {
      for (const ref of await this.refs.refsTo(tx, other.view, id)) {
        if (ref.soft && other.touched.has(ref.from) && !cand.has(id)) push(ref.from, ref.to, ref.kind, y);
      }
    }
    return out;
  }

  /** 공통 history 에서 그 record 를 마지막으로 바꾼 쪽. 공통 history 전체가 아니라 그 record 의 변경만 읽는다(032 2.2절). */
  private async commonSide(tx: DocTx, record: RecordId, content: unknown): Promise<ConflictSide> {
    const last = (await tx.commonChangesAfter(0, [record])).pop();
    return { participant: last?.author ?? null, revision: last?.sourceRevision ?? last?.revision ?? (await this.history.commonEnd(tx)), record, content: content ?? null };
  }

  /** 위치 참조로 삼은 record 가 지워지거나 옮겨졌으면 부딪힘이 아니라 알림이다. */
  private async positionNotices(tx: DocTx, r: Revision, y: ParticipantId, cand: StateView, other: Other): Promise<Notice[]> {
    const { x, view: xView, touched: xTouched } = other;
    const out: Notice[] = [];
    // 위치 참조가 없는 revision 이 대부분이다. 그때는 공통 history 의 뒤 변경을 읽지 않는다(032 2.2절).
    const targets = [...new Set(r.changes.flatMap((c) => Object.values(c.position?.refs ?? {})))];
    if (targets.length === 0) return out;
    const later = (await tx.commonChangesAfter(r.seq, targets)).filter((c) => c.author !== y);
    const seen = new Set<string>();
    const push = (n: Notice) => {
      const key = `${n.kind}:${n.record}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(n);
      }
    };
    for (const c of r.changes) {
      for (const target of Object.values(c.position?.refs ?? {})) {
        const detail = { revision: r.id, change: c.record };
        if (!cand.has(target) || (xTouched.has(target) && !xView.has(target))) {
          const by = later.find((l) => l.record === target && l.after === null)?.author ?? (xTouched.has(target) ? x : undefined);
          push({ kind: 'position_removed', record: target, by: by ?? undefined, detail });
          continue;
        }
        const moved = later.find((l) => l.record === target && l.position?.moved);
        const xMoved = xTouched.has(target) && (await this.history.pendingRevisions(tx, x)).some((p) => p.changes.some((pc) => pc.record === target && pc.position?.moved));
        if (moved || xMoved) push({ kind: 'position_moved', record: target, by: moved?.author ?? x, detail });
      }
    }
    return out;
  }

  private async saveConflict(tx: DocTx, f: Found): Promise<void> {
    const mine = f.sides[0].revision;
    const open = (await tx.openConflicts()).find((c) => c.record === f.record && c.reason === f.reason && c.sides.some((s) => s.revision === mine));
    if (open) {
      await tx.updateConflictSides(open.id, f.sides);
      return;
    }
    await tx.insertConflict({ id: await tx.nextId('c'), record: f.record, reason: f.reason, sides: f.sides });
  }

  /**
   * 부딪힘의 쪽은 부딪힌 때의 revision 이다. 그 뒤 같은 참여자가 그 record 를 또 바꿨으면 지금 값과 그 revision 으로
   * 맞춰 돌려준다. 사람과 AI 는 이 값을 읽고 고르므로, 고르는 기준도 이 값이다.
   */
  async currentSides(tx: DocTx, c: Conflict): Promise<ConflictSide[]> {
    const out: ConflictSide[] = [];
    for (const s of c.sides) {
      if (s.participant === null || !(await tx.branch(s.participant))) {
        out.push(s);
        continue;
      }
      const pending = await this.history.pendingRevisions(tx, s.participant);
      const touching = pending.filter((r) => r.changes.some((x) => x.record === s.record));
      const last = touching[touching.length - 1];
      if (!last) {
        out.push(s);
        continue;
      }
      out.push({ ...s, revision: last.id, content: (await this.history.view(tx, s.participant)).get(s.record)?.content ?? null });
    }
    return out;
  }

  /**
   * 보정 결과를 계산한다. 처리되는 것은 부딪힌 record 를 마지막으로 바꾼 revision 까지의 남은 revision 이다.
   * take 가 없으면 부딪히지 않은 변경은 그대로 넣고 부딪힌 record 는 요청자가 고친 뒤의 상태를 따른다.
   * take 가 있으면 고르지 않은 쪽에서 그 record 를 건드린 revision 을 통째로 철회한다. 플러그인이 함께 고친 것까지
   * 함께 돌아오도록 revision 을 단위로 삼는다. 그 안의 다른 변경도 넣지 않으므로 응답에 철회한 것을 적는다(011 9.4절).
   */
  async prepareCorrection(tx: DocTx, requester: ParticipantId, conflicts: Conflict[], afterOps: StateView, ops: ChangeRow[], take?: Take): Promise<PreparedCorrection> {
    const opRecords = new Set(ops.map((c) => c.record));
    const positions = new Map<RecordId, ChangeRow['position']>();
    const lastSeq = new Map<ParticipantId, number>();
    const conflictRecords = new Set<RecordId>();
    const sideRecords = new Set<RecordId>();
    for (const c of conflicts) {
      conflictRecords.add(c.record);
      sideRecords.add(c.record);
      for (const s of c.sides) {
        sideRecords.add(s.record);
        const rev = await tx.revisionInfo(s.revision);
        if (rev && rev.branch !== COMMON) lastSeq.set(rev.branch, Math.max(lastSeq.get(rev.branch) ?? 0, rev.seq));
      }
    }

    const common = await this.history.commonState(tx);
    const final: StateView = new Map(common);
    const covered: AppliedEntry[] = [];
    const withdrawn: RevisionId[] = [];
    for (const [p, seq] of lastSeq) {
      for (const r of await this.history.pendingRevisions(tx, p)) {
        if (r.seq > seq) break;
        covered.push({ revision: r.id, participant: p, mode: 'correction' });
        const touches = r.changes.some((c) => sideRecords.has(c.record));
        const loser = (take === 'theirs' && p === requester) || (take === 'mine' && p !== requester);
        if (touches && loser) {
          withdrawn.push(r.id);
          continue;
        }
        for (const c of r.changes) {
          if (!take && conflictRecords.has(c.record)) continue;
          if (p !== requester && opRecords.has(c.record)) {
            throw new CorrectionError(`The fix operation also changes ${c.record}, which is not in the conflict. Read again first`);
          }
          if (c.position) positions.set(c.record, c.position);
          if (c.after === null) final.delete(c.record);
          else final.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: r.id });
        }
      }
    }
    for (const c of ops) if (c.position) positions.set(c.record, c.position);

    const fromRequester = take ? opRecords : new Set([...conflictRecords, ...opRecords]);
    for (const id of fromRequester) {
      const v = afterOps.get(id);
      if (v) final.set(id, v);
      else final.delete(id);
    }

    const changes: ChangeRow[] = [];
    for (const [id, rec] of final) {
      const old = common.get(id);
      if (!old || !sameContent(old.content, rec.content)) {
        changes.push({ record: id, type: rec.type, owner: rec.owner, before: old?.content ?? null, after: rec.content, position: positions.get(id) ?? null });
      }
    }
    for (const [id, rec] of common) {
      if (!final.has(id)) changes.push({ record: id, type: rec.type, owner: rec.owner, before: rec.content, after: null });
    }
    return { conflicts, covered, withdrawn, final, changes };
  }

  /** 보정 revision 을 공통에 넣고, 처리된 revision 들을 "보정으로 처리됨" 으로 적는다. */
  async resolve(tx: DocTx, prepared: PreparedCorrection, meta: { participant: ParticipantId; tool?: unknown; requestId: string; cause: unknown; summary: string }): Promise<RevisionId> {
    const id = await this.history.appendCommonRevision(
      tx,
      {
        kind: 'correction',
        participant: meta.participant,
        tool: meta.tool,
        requestId: meta.requestId,
        cause: meta.cause,
        summary: meta.summary,
        changes: prepared.changes,
      },
      prepared.covered,
    );
    for (const c of prepared.conflicts) await tx.resolveConflict(c.id, id);
    return id;
  }

  /**
   * 보정은 합치기가 아직 보지 않은 남은 revision 앞에서 공통을 바꾼다. 그 revision 들을 새 공통과 바로 견주어,
   * 어긋난 것을 다음 요청까지 미루지 않고 지금 부딪힘으로 적는다(026 2.3절).
   */
  async recheckPending(tx: DocTx): Promise<void> {
    const participants = (await tx.branches()).filter((b) => b.participant !== COMMON).map((b) => b.participant);
    const common = await this.history.commonState(tx);
    for (const y of participants) {
      const x = participants.find((p) => p !== y);
      if (!x) continue;
      const other = await this.other(tx, x);
      const cand = new Map(common);
      const pending = await this.history.pendingRevisions(tx, y);
      const chains = this.chains(pending);
      for (const r of pending) {
        const problems = await this.check(tx, r, y, cand, common, other, chains);
        if (problems.length > 0) {
          for (const f of problems) await this.saveConflict(tx, f);
          break;
        }
        for (const c of effectiveChanges(r, chains)) {
          if (c.after === null) cand.delete(c.record);
          else cand.set(c.record, { id: c.record, type: c.type, owner: c.owner, content: c.after, rev: r.id });
        }
      }
    }
  }
}

export class CorrectionError extends Error {}

type Chains = Map<RecordId, { first: unknown; last: unknown }>;

/** 바꿨다 되돌린 record 의 변경은 합치기에서 없는 것으로 본다. 공통이 그사이 바뀌었어도 덮어쓰지 않는다. */
function effectiveChanges(r: Revision, chains: Chains): ChangeRow[] {
  return r.changes.filter((c) => {
    const chain = chains.get(c.record);
    return !chain || !sameContent(chain.first, chain.last);
  });
}
