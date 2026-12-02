// 사람의 되돌리기와 다시 하기(032 42절). 한 단계는 사람이 한 화면에서 보낸 조작 하나(participant revision, kind op)이고, 목록은 따로
// 저장하지 않고 그 사람의 history 를 차례로 읽어 정한다. 아직 공통에 들지 않은 변경은 그 사람의 history 에서 거두고(withdraw 표시), 이미 든
// 변경은 고치기 전 값을 넣는 새 변경(undo)으로 되돌린다. 다시 하기는 거둔 것을 되돌려 넣거나(reinstate 표시) 고친 뒤 값을 다시 넣는 새
// 변경(redo)이다. 모든 요청은 엔진의 사건 순서(재전송 확인, 기준 검사, 합치기)를 그대로 지난다.
import { isRevisionId, revisionSeq, sameContent, type Notice, type OperationFail, type RecordId, type RevisionId, type UndoOk, type UndoRequest, type UndoState, type UndoStep } from '@aic/protocol';
import { AicError, inactiveInstance, movedInstance, type Engine, type PluginGetter, type RequestContext } from '../engine/engine.ts';
import { withdrawnIn, type Revision, type StateView } from '../history/history.ts';
import type { ChangeRow, DocTx, RevisionOutline } from '../store/store.ts';
import type { InstanceContent } from '../switch/editing.ts';

/**
 * 되돌리지 않는 까닭과 사람에게 보이는 글(032 42.2절). 화면은 이 글을 상태 줄에 보이고, 영어 화면은 reason 으로 같은 뜻의 글을 고른다
 * (packages/host-ui/src/lang-en.js). invalid 의 글 뒤에는 플러그인 검사의 글이 붙는다.
 */
export const UNDO_REFUSALS = {
  changed_after: 'Not undone, because the AI or another person changed this part after it',
  nothing_to_undo: 'There is nothing to undo',
  invalid_after_undo: 'Not undone, because the content after undoing does not pass this screen\'s check',
  open_conflicts: 'Not undone, because this change is caught in an unresolved conflict. Resolve the conflict first',
} as const;

/** 다시 하지 않는 까닭과 사람에게 보이는 글(032 42.3절). */
export const REDO_REFUSALS = {
  changed_after: 'Not redone, because the AI or another person changed this part after it',
  nothing_to_redo: 'There is nothing to redo',
  invalid_after_redo: 'Not redone, because the content after redoing does not pass this screen\'s check',
} as const;

/** 되돌리기의 종류. cause 의 칸 이름이 종류와 같다({ undo: R }, { redo: R }, { withdraw: R }, { reinstate: R }). */
const STEP_KINDS = new Set(['undo', 'redo', 'withdraw', 'reinstate']);

/** 그 revision 이 되돌리거나 다시 한 단계(R). 되돌리기의 종류가 아니면 null 이다. */
function stepOf(r: Pick<RevisionOutline, 'kind' | 'cause'>): RevisionId | null {
  if (!STEP_KINDS.has(r.kind)) return null;
  const v = (r.cause as Record<string, unknown> | null)?.[r.kind];
  return typeof v === 'string' ? v : null;
}

/**
 * 그 화면의 되돌리기 목록과 다시 하기 목록(032 42.3절 2번). 그 사람의 revision 을 차례로 읽는다. 그 화면의 record 를 바꾼 op 는 되돌리기
 * 목록에 넣고 다시 하기 목록을 비운다. undo 와 withdraw 는 그 단계를 되돌리기 목록에서 다시 하기 목록으로, redo 와 reinstate 는 반대로 옮긴다.
 * 두 목록 모두 끝이 다음 단계다. 옮기기, 이름 바꾸기, 화면 지우기는 그 사람의 갈래에 없고, 메모만 바꾼 op 는 그 화면의 record 가 없어 들지 않는다.
 */
export function undoLists(outline: readonly RevisionOutline[], instance: RecordId): { undo: RevisionId[]; redo: RevisionId[] } {
  const undo: RevisionId[] = [];
  let redo: RevisionId[] = [];
  const steps = new Set<RevisionId>();
  const move = (from: RevisionId[], to: RevisionId[], id: RevisionId) => {
    const at = from.lastIndexOf(id);
    if (at < 0) return;
    from.splice(at, 1);
    to.push(id);
  };
  for (const r of outline) {
    if (r.kind === 'op') {
      if (!r.owners.includes(instance)) continue;
      steps.add(r.id);
      undo.push(r.id);
      redo = [];
      continue;
    }
    const id = stepOf(r);
    if (!id || !steps.has(id)) continue;
    if (r.kind === 'undo' || r.kind === 'withdraw') move(undo, redo, id);
    else move(redo, undo, id);
  }
  return { undo, redo };
}

/** record 마다 처음의 before 와 마지막의 after 로 모은다. 바꿨다 되돌린 record 는 뺀다. 차례는 처음 나온 차례다. */
function netChanges(changes: readonly ChangeRow[]): ChangeRow[] {
  const out = new Map<RecordId, ChangeRow>();
  for (const c of changes) {
    const prev = out.get(c.record);
    out.set(c.record, prev ? { ...c, before: prev.before } : { ...c });
  }
  return [...out.values()].filter((c) => !sameContent(c.before, c.after));
}

/** 한 번의 되돌리기나 다시 하기가 쓴 것. */
interface Written {
  kind: UndoOk['kind'];
  revision: RevisionId;
  changes: ChangeRow[];
  summary: string;
  notices: Notice[];
}

export class Undos {
  constructor(private readonly engine: Engine) {}

  /** 그 화면에서 그 사람이 한 마지막 변경을 되돌린다(032 42.2절). */
  undo(ctx: RequestContext, req: UndoRequest): Promise<UndoOk | OperationFail> {
    return this.run(ctx, req, 'undo');
  }

  /** 마지막으로 되돌린 단계를 다시 한다(032 42.3절). */
  redo(ctx: RequestContext, req: UndoRequest): Promise<UndoOk | OperationFail> {
    return this.run(ctx, req, 'redo');
  }

  /**
   * 그 화면의 되돌리기 상태(032 42.4절 4번). instance 를 빼면 편집 인스턴스다. 지운 화면도 읽는다(되살리면 이어서 되돌린다). 읽기 전용
   * 저장 작업 하나로 읽는다. 사람만 읽는다.
   */
  async state(ctx: RequestContext, instance?: string | null): Promise<({ ok: true; instance: RecordId } & UndoState) | OperationFail> {
    try {
      return await this.engine.storage.transaction(
        ctx.documentId,
        async (tx) => {
          if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
          if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
          await this.requirePerson(tx, ctx);
          const id = instance || (await this.engine.editing(tx));
          const rec = await this.engine.instanceRecord(tx, id);
          if (!rec || rec.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${id} is not in this work`);
          return { ok: true as const, instance: id, ...(await this.stateIn(tx, id, await tx.branchOutline(ctx.participant))) };
        },
        { readOnly: true },
      );
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /** 그 사람의 갈래의 짧은 모양에서 그 화면의 상태. 다음 단계의 요약은 그 revision 만 읽는다. */
  private async stateIn(tx: DocTx, instance: RecordId, outline: readonly RevisionOutline[]): Promise<UndoState> {
    const { undo, redo } = undoLists(outline, instance);
    const step = async (id: RevisionId | undefined): Promise<UndoStep | null> => (id ? { revision: id, summary: (await tx.revision(id))?.summary ?? '' } : null);
    // 한 저장 작업의 연결에 질의를 겹쳐 보내지 않도록 차례로 읽는다(PostgreSQL)
    const nextUndo = await step(undo.at(-1));
    const nextRedo = await step(redo.at(-1));
    return { canUndo: undo.length > 0, canRedo: redo.length > 0, undo: nextUndo, redo: nextRedo };
  }

  private async run(ctx: RequestContext, req: UndoRequest, action: 'undo' | 'redo'): Promise<UndoOk | OperationFail> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    if (typeof req.instance !== 'string' || req.instance === '') return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'instance is required'));
    const shaped: UndoRequest = { requestId: req.requestId, base: req.base, instance: req.instance };
    return this.engine.event(ctx, shaped, async (tx, plugin, merged) => {
      // 서버가 AI 키를 403 으로 막지만 여기서도 참여자를 다시 본다(화면 지우기와 같다, 032 42.4절 1번)
      await this.requirePerson(tx, ctx);
      await this.checkScreen(tx, shaped.instance);
      // 개념을 고치는 일이므로 커서가 필요하다(999 3절)
      await this.engine.requireCursor(tx, ctx);
      const p = ctx.participant;
      const outline = await tx.branchOutline(p);
      const lists = undoLists(outline, shaped.instance);
      const id = (action === 'undo' ? lists.undo : lists.redo).at(-1);
      if (!id) {
        throw action === 'undo'
          ? new AicError('INVALID_STATE', UNDO_REFUSALS.nothing_to_undo, 'nothing_to_undo')
          : new AicError('INVALID_STATE', REDO_REFUSALS.nothing_to_redo, 'nothing_to_redo');
      }
      const target = await this.engine.history.withChanges(tx, (await tx.revision(id))!);
      const written =
        action === 'undo' ? await this.undoStep(ctx, tx, plugin, shaped, target) : await this.redoStep(ctx, tx, plugin, shaped, target, outline);
      const created = written.changes.filter((c) => c.before === null).map((c) => c.record);
      const out = await this.engine.success(ctx, tx, shaped.base, written.revision, { changes: written.changes, ids: {}, created, summary: written.summary, notices: written.notices }, merged);
      return { ...out, step: { revision: id, summary: target.summary }, kind: written.kind, ...(await this.stateIn(tx, shaped.instance, await tx.branchOutline(p))) };
    });
  }

  private async requirePerson(tx: DocTx, ctx: RequestContext): Promise<void> {
    if ((await tx.participant(ctx.participant))?.kind !== 'human') {
      throw new AicError('PERMISSION_DENIED', 'The person does undo and redo on the screen. The AI uses restore', 'person_only');
    }
  }

  /** 그 화면이 있고, 지운 화면이 아니며(032 41.3절), 지금 고치는 화면이어야 한다(032 42.1절 2번). 인스턴스 record 만 읽는다. */
  private async checkScreen(tx: DocTx, instance: RecordId): Promise<void> {
    const rec = await this.engine.instanceRecord(tx, instance);
    if (!rec || rec.owner !== null) throw new AicError('TARGET_NOT_FOUND', `Instance ${instance} is not in this work`);
    // 보관 작업으로 옮긴 화면은 그 작업에서 되돌린다(032 43.5절 3번)
    const moved = (rec.content as InstanceContent).movedTo;
    if (moved) throw movedInstance(instance, moved);
    if (!(rec.content as InstanceContent).active) throw inactiveInstance(instance);
    if ((await this.engine.editing(tx)) !== instance) {
      const info = await this.engine.editingInfo(tx);
      throw new AicError('INVALID_STATE', `${instance} is not the screen being edited now. The screen being edited now is ${info.id} ${info.title}`, 'not_editing_instance', undefined, undefined, { editing: info });
    }
  }

  /**
   * 되돌리기. R 이 아직 공통에 들지 않았으면 그 사람의 history 에서 거두고(새 변경 없이 withdraw 표시만 남긴다. AI 에게는 R 도 되돌리기도
   * 가지 않는다), 이미 들었으면 R 의 record 마다 고치기 전 값을 넣는 새 변경을 쓴다. 그때 R 의 record 가운데 하나라도 지금 그 사람이 보는 값이
   * R 의 고친 뒤 값과 다르면 전체를 거절한다. 일부만 되돌리면 화면이 어긋날 수 있기 때문이다.
   */
  private async undoStep(ctx: RequestContext, tx: DocTx, plugin: PluginGetter, req: UndoRequest, target: Revision): Promise<Written> {
    const p = ctx.participant;
    const pending = await this.engine.history.pendingRevisions(tx, p);
    if (pending.some((r) => r.id === target.id)) {
      await this.checkWithdraw(tx, target, pending);
      const summary = `Undone by the person (withdrew ${target.id} because it was not in the shared history yet): ${target.summary}`;
      const revision = await this.engine.history.appendParticipantRevision(tx, p, { kind: 'withdraw', participant: p, tool: ctx.tool, requestId: req.requestId, cause: { withdraw: target.id }, summary, changes: [] });
      return { kind: 'withdraw', revision, changes: [], summary, notices: [] };
    }
    const view = await this.engine.history.view(tx, p);
    const net = netChanges(target.changes);
    for (const c of net) {
      if (!sameContent(view.get(c.record)?.content ?? null, c.after)) throw new AicError('INVALID_STATE', UNDO_REFUSALS.changed_after, 'changed_after');
    }
    // R 이 만든 record(before 가 없음)는 지우고, 지운 record(after 가 없음)는 before 로 다시 만든다
    const changes: ChangeRow[] = net.map((c) => ({ record: c.record, type: c.type, owner: c.owner, before: c.after, after: c.before, position: null }));
    const notices = await this.validated(plugin, req.instance, view, changes, 'undo');
    const summary = `Undone by the person: ${target.summary}`;
    const revision = await this.engine.history.appendParticipantRevision(tx, p, { kind: 'undo', participant: p, tool: ctx.tool, requestId: req.requestId, cause: { undo: target.id }, summary, changes });
    await this.engine.indexRefs(tx, plugin, revision, changes);
    const removed = await this.engine.removalNotices(tx, await this.engine.history.view(tx, p), changes);
    return { kind: 'undo', revision, changes, summary, notices: [...notices, ...removed] };
  }

  /**
   * 다시 하기. 거둔 R 이 아직 그 사람의 남은 구간에 있으면 되돌려 넣는다(reinstate 표시). 그 사이 공통이 바뀌었으면 R 이 합쳐질 때 지금의 합치기
   * 검사가 부딪힘으로 알린다. 그 밖에는(새 변경으로 되돌렸거나, 거둔 뒤 그 사람의 뒤 변경이 공통에 들어 남은 구간 밖으로 밀렸으면) R 의 고친 뒤
   * 값을 다시 넣는 새 변경을 쓴다. 그때 지금 값이 R 의 고치기 전 값과 다르면 거절한다.
   */
  private async redoStep(ctx: RequestContext, tx: DocTx, plugin: PluginGetter, req: UndoRequest, target: Revision, outline: readonly RevisionOutline[]): Promise<Written> {
    const p = ctx.participant;
    const lastApplied = revisionSeq(await this.engine.history.lastApplied(tx, p));
    if (withdrawnIn(outline).has(target.id) && target.seq > lastApplied) {
      const pending = await this.engine.history.pendingRevisions(tx, p);
      if (laterTouch(target, pending)) throw new AicError('INVALID_STATE', REDO_REFUSALS.changed_after, 'changed_after');
      const summary = `Redone by the person (put back the withdrawn ${target.id}): ${target.summary}`;
      const revision = await this.engine.history.appendParticipantRevision(tx, p, { kind: 'reinstate', participant: p, tool: ctx.tool, requestId: req.requestId, cause: { reinstate: target.id }, summary, changes: [] });
      return { kind: 'reinstate', revision, changes: [], summary, notices: [] };
    }
    const view = await this.engine.history.view(tx, p);
    const net = netChanges(target.changes);
    for (const c of net) {
      if (!sameContent(view.get(c.record)?.content ?? null, c.before)) throw new AicError('INVALID_STATE', REDO_REFUSALS.changed_after, 'changed_after');
    }
    const changes: ChangeRow[] = net.map((c) => ({ record: c.record, type: c.type, owner: c.owner, before: c.before, after: c.after, position: null }));
    const notices = await this.validated(plugin, req.instance, view, changes, 'redo');
    const summary = `Redone by the person: ${target.summary}`;
    const revision = await this.engine.history.appendParticipantRevision(tx, p, { kind: 'redo', participant: p, tool: ctx.tool, requestId: req.requestId, cause: { redo: target.id }, summary, changes });
    await this.engine.indexRefs(tx, plugin, revision, changes);
    const removed = await this.engine.removalNotices(tx, await this.engine.history.view(tx, p), changes);
    return { kind: 'redo', revision, changes, summary, notices: [...notices, ...removed] };
  }

  /**
   * 거둬도 되는지. 그 뒤의 그 사람의 남은 변경이 R 의 record 를 또 고쳤으면 거두지 않는다(그 변경의 고치기 전 값이 어긋난다). 풀리지 않은
   * 부딪힘이 R 이나 R 의 record 에 걸려 있으면 거두지 않는다. 거두면 부딪힘이 없는 revision 을 가리킨 채 남는다.
   */
  private async checkWithdraw(tx: DocTx, target: Revision, pending: Revision[]): Promise<void> {
    if (laterTouch(target, pending)) throw new AicError('INVALID_STATE', UNDO_REFUSALS.changed_after, 'changed_after');
    const records = new Set(target.changes.map((c) => c.record));
    for (const c of await tx.openConflicts()) {
      if (records.has(c.record) || c.sides.some((s) => s.revision === target.id || records.has(s.record))) {
        throw new AicError('INVALID_STATE', UNDO_REFUSALS.open_conflicts, 'open_conflicts');
      }
    }
  }

  /**
   * 되돌리거나 다시 한 뒤의 내용을 조작과 같이 검사한다(032 42.2절 3번). 그 화면의 플러그인을 먼저 불러 버전과 알림의 거절은 그대로 두고,
   * 검사가 거절한 것만 invalid_after_undo(다시 하기는 invalid_after_redo)로 바꾼다.
   */
  private async validated(plugin: PluginGetter, instance: RecordId, view: StateView, changes: ChangeRow[], action: 'undo' | 'redo') {
    await plugin(instance, 'write');
    try {
      return await this.engine.checkCandidate(plugin, view, changes);
    } catch (e) {
      if (!(e instanceof AicError) || !['INVALID_STATE', 'TARGET_NOT_FOUND', 'INVALID_INPUT'].includes(e.code)) throw e;
      const [reason, text] = action === 'undo' ? (['invalid_after_undo', UNDO_REFUSALS.invalid_after_undo] as const) : (['invalid_after_redo', REDO_REFUSALS.invalid_after_redo] as const);
      throw new AicError('INVALID_STATE', `${text}: ${e.message}`, reason);
    }
  }
}

/** R 뒤의 남은 revision 이 R 의 record 를 고쳤는가. */
function laterTouch(target: Revision, pending: readonly Revision[]): boolean {
  const records = new Set(target.changes.map((c) => c.record));
  return pending.some((r) => r.seq > target.seq && r.changes.some((c) => records.has(c.record)));
}
