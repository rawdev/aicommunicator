// 옮기기 제안, 답, commit(032 3.4절). 제안은 개념이 아니라 진행 기록이라 switch_proposals 에 두고, commit 만 공통 history 에
// switch revision 으로 남는다. 모든 요청은 엔진의 사건 순서(재전송 확인, 기준과 구간 검사, 합치기)를 그대로 지난다.
import {
  isRevisionId,
  OPEN_SWITCH_STATUSES,
  revisionSeq,
  type AnswerSwitchRequest,
  type Conflict,
  type OperationFail,
  type ParticipantId,
  type ProposeSwitchRequest,
  type RecordId,
  type RevisionId,
  type SwitchAction,
  type SwitchActionRequest,
  type SwitchCause,
  type SwitchMode,
  type SwitchOk,
  type SwitchOutcomeView,
  type SwitchStatus,
} from '@aic/protocol';
import { AicError, inactiveInstance, movedInstance, switchText, type Engine, type PluginGetter, type RequestContext } from '../engine/engine.ts';
import { liveRevisions } from '../history/history.ts';
import type { MergeResult } from '../merge/merge.ts';
import { COMMON, type DocTx, type SwitchProposalEvent, type SwitchProposalRow } from '../store/store.ts';
import { lastSwitch, type InstanceContent } from './editing.ts';

const ACTIONS: readonly SwitchAction[] = ['agree', 'decline', 'stop_waiting', 'cancel'];

/** commit 을 해 본 결과. committed 만 편집 인스턴스를 옮긴다. */
type Outcome =
  | { kind: 'committed'; revision: RevisionId; cause: SwitchCause; text: string }
  | { kind: 'held'; conflicts: Conflict[] }
  | { kind: 'waiting_ai'; unseen: RevisionId[] }
  | { kind: 'waiting_human'; unseen: RevisionId[] }
  | { kind: 'cancelled' }
  | { kind: 'open' }
  | { kind: 'closed'; status: SwitchStatus };

export class Switches {
  constructor(
    private readonly engine: Engine,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * 옮기기 제안. 사람이 화면에서 목적지를 고르면 AI 의 확인을 기다리지 않고 같은 요청에서 바로 옮긴다(mode direct, rawdev 2026-11-22).
   * 사람의 작업을 AI 가 그때그때 알 필요가 없고, AI 는 다음 요청의 응답(editing, switched_since_base)과 read_changes 로 옮김과 남은 사람의
   * 변경을 안다. AI 의 옮기기도 커서를 쥐면 사람의 동의를 기다리지 않고 같은 요청에서 바로 옮긴다(mode ai_direct, 032 33절 11번,
   * rawdev 2026-11-25). 커서가 AI 에게 있으면 사람은 고치지 않는 중이고, AI 의 다른 개념 쓰기처럼 사람의 화면은 "AI 가 고치는 중" 으로
   * 읽기만 된다. 사람이 커서를 가져간 뒤라면 requireCursor 가 cursor_taken 으로 거절한다. 커서를 끈 코어(AIC_CURSOR=off)에서는 AI 가
   * 고치는 중임을 사람에게 알릴 방법이 없으므로 예전처럼 사람의 동의를 기다린다. 부딪힘이 있으면 옮기지 않고 제안을 needs_resolution
   * 으로 남긴다. 열린 제안은 작업마다 하나다. 새 제안은 열린 제안을 replaced 로 닫고, 사람의 제안이 열려 있을 때(부딪힘으로 보류) AI 의
   * 제안은 switch_pending 이다.
   */
  async propose(ctx: RequestContext, req: ProposeSwitchRequest): Promise<SwitchOk | OperationFail> {
    const bad = shapeProblem(req) ?? (typeof req.to !== 'string' || req.to === '' ? 'to must be an instance id' : null) ?? reasonProblem(req.reason);
    if (bad) return this.engine.failure(ctx, new AicError('INVALID_INPUT', bad));
    return this.engine.event(
      ctx,
      keyed('propose_switch', req),
      async (tx, plugin, merged) => {
        const me = await kindOf(tx, ctx.participant);
        // 옮기기도 커서가 필요하다(032 33절). AI 가 고치는 동안 사람은 옮기지 못하고, AI 의 제안은 커서를 쥔다
        await this.engine.requireCursor(tx, ctx, { screen: null, kind: 'switch' });
        const editing = await this.engine.editing(tx);
        await this.checkTarget(tx, req.to, editing);
        const open = await tx.openSwitchProposal();
        let replaced = '';
        if (open) {
          if (me === 'ai' && (await kindOf(tx, open.proposedBy)) === 'human') {
            throw new AicError(
              'INVALID_STATE',
              open.status === 'needs_resolution'
                ? `The person's switch ${open.id} (to ${open.to}) is on hold because of a conflict. After the conflict is resolved, the person presses [Switch] on the screen again`
                : `The person's switch proposal ${open.id} (to ${open.to}) is open. Finish what you are doing and answer that proposal with answer_switch`,
              'switch_pending',
              undefined,
              undefined,
              { editing: await this.engine.editingInfo(tx), switch_proposal: await this.engine.proposalView(tx, open) },
            );
          }
          await this.close(tx, open, 'replaced', { action: 'replace', participant: ctx.participant, at: this.now() });
          replaced = `Replaced the earlier proposal ${open.id}. `;
        }
        const at = this.now();
        const p: SwitchProposalRow = {
          id: await tx.nextId('sw'),
          from: editing,
          to: req.to,
          proposedBy: ctx.participant,
          reason: req.reason?.trim() || null,
          base: req.base,
          switchRevision: (await lastSwitch(tx))?.id ?? null,
          status: 'waiting_human',
          // AI 가 시작한 제안에는 그 기준까지의 AI 의 동의가, 사람이 시작한 제안에는 화면이 그린 기준까지의 사람의 동의가 들어 있다.
          aiAnswer: me === 'ai' ? { participant: ctx.participant, accept: true, reason: null, base: req.base, at } : null,
          humanAnswer: me === 'human' ? { participant: ctx.participant, base: req.base, at } : null,
          heldMode: null,
          commitRevision: null,
          createdAt: at,
          closedAt: null,
        };
        if (me === 'human' || this.engine.cursorOn) {
          // 바로 옮기는 것은 제안과 commit 이 한 저장 작업이다. 제안의 줄은 결과의 상태로 한 번만 넣는다.
          // 사람의 확인은 화면이 그린 기준(req.base)까지다. AI 가 바로 옮길 때는 사람의 확인이 없다.
          const { outcome, merges } =
            me === 'human'
              ? await this.tryCommit(tx, ctx, req.requestId, plugin, p, 'direct', req.base, 'propose', true)
              : await this.tryCommit(tx, ctx, req.requestId, plugin, p, 'ai_direct', null, 'propose', true);
          return this.respond(tx, ctx, req.base, p, outcome, [merged, ...merges], `${replaced}${outcomeText(p, outcome, me)}`, open?.id ?? null);
        }
        await tx.insertSwitchProposal(p, { action: 'propose', participant: ctx.participant, at });
        return this.respond(tx, ctx, req.base, p, { kind: 'open' }, [merged], `${replaced}Switch proposal ${p.id}: from ${p.from} to ${p.to}. The switch happens when the person agrees on the screen`, open?.id ?? null);
      },
      this.notify(ctx),
    );
  }

  /** AI 의 답. 반대는 이유를 남길 뿐이고 제안은 열린 채 남는다. 받아들이면 commit 을 해 본다. */
  async answer(ctx: RequestContext, req: AnswerSwitchRequest): Promise<SwitchOk | OperationFail> {
    const bad =
      shapeProblem(req) ??
      (typeof req.proposal !== 'string' || req.proposal === '' ? 'proposal must be a proposal id' : null) ??
      (typeof req.accept !== 'boolean' ? 'accept must be true or false' : null) ??
      reasonProblem(req.reason);
    if (bad) return this.engine.failure(ctx, new AicError('INVALID_INPUT', bad));
    return this.engine.event(
      ctx,
      keyed('answer_switch', req),
      async (tx, plugin, merged) => {
        if ((await kindOf(tx, ctx.participant)) !== 'ai') throw new AicError('PERMISSION_DENIED', 'The person answers on the screen');
        const p = await this.openProposal(tx, req.proposal);
        p.aiAnswer = { participant: ctx.participant, accept: req.accept, reason: req.reason?.trim() || null, base: req.base, at: this.now() };
        if (!req.accept) {
          p.status = 'waiting_ai';
          await tx.updateSwitchProposal(p, { action: 'answer', participant: ctx.participant, at: p.aiAnswer.at });
          return this.respond(tx, ctx, req.base, p, { kind: 'open' }, [merged], `Opposed switch proposal ${p.id}. The objection only shows on the screen as a reason, and the person can wait, change the destination, or stop waiting`);
        }
        const { outcome, merges } = await this.tryCommit(tx, ctx, req.requestId, plugin, p, 'agreed', null, 'answer');
        return this.respond(tx, ctx, req.base, p, outcome, [merged, ...merges], outcomeText(p, outcome, await kindOf(tx, p.proposedBy)));
      },
      this.notify(ctx),
    );
  }

  /**
   * 사람이 화면의 띠에서 하는 답. agree 와 stop_waiting 에는 화면이 마지막으로 다시 읽고 그린 revision 이 base 로 든다.
   * 동의는 사람이 화면에서 한다. AI 의 도구 호출로는 이 답을 보낼 수 없다(999 3.1절).
   */
  async act(ctx: RequestContext, req: SwitchActionRequest): Promise<SwitchOk | OperationFail> {
    const bad =
      shapeProblem(req) ??
      (typeof req.proposal !== 'string' || req.proposal === '' ? 'proposal must be a proposal id' : null) ??
      (!ACTIONS.includes(req.action) ? `action is one of ${ACTIONS.join(', ')}` : null);
    if (bad) return this.engine.failure(ctx, new AicError('INVALID_INPUT', bad));
    return this.engine.event(
      ctx,
      keyed('switch_action', req),
      async (tx, plugin, merged) => {
        if ((await kindOf(tx, ctx.participant)) !== 'human') throw new AicError('PERMISSION_DENIED', 'The person agrees to a switch on the screen');
        const p = await this.openProposal(tx, req.proposal);
        if (req.action === 'decline' || req.action === 'cancel') {
          const status: SwitchStatus = req.action === 'decline' ? 'declined' : 'cancelled';
          await this.close(tx, p, status, { action: req.action, participant: ctx.participant, at: this.now() });
          return this.respond(tx, ctx, req.base, p, { kind: 'closed', status }, [merged], `Switch proposal ${p.id} was ${req.action === 'decline' ? 'closed, keeping things as they are' : 'cancelled'}`);
        }
        // 그만 기다리기는 AI 확인 없이 옮긴다. 부딪힘으로 보류한 것을 다시 누르면 보류한 방식(사람이 바로 옮긴 것이면 direct) 그대로 한다.
        // AI 가 바로 옮기려다 보류된 것(ai_direct)을 사람이 누르면 AI 의 제안에 사람이 동의한 것이다.
        const held = p.heldMode === 'ai_direct' ? 'agreed' : p.heldMode;
        const mode: SwitchMode = req.action === 'stop_waiting' ? 'without_ai' : (held ?? 'agreed');
        const { outcome, merges } = await this.tryCommit(tx, ctx, req.requestId, plugin, p, mode, req.base, req.action);
        return this.respond(tx, ctx, req.base, p, outcome, [merged, ...merges], outcomeText(p, outcome, await kindOf(tx, p.proposedBy)));
      },
      this.notify(ctx),
    );
  }

  /**
   * commit 은 저장 작업 하나다(032 3.4절 1번에서 6번). 어긋나면 제안의 상태만 바꾸고 옮기지 않는다. 부딪힘이 있으면 합치기와
   * 그 부딪힘을 그대로 저장하고 needs_resolution 으로 둔다. 저장 작업을 버리면 방금 찾은 부딪힘도 사라지기 때문이다.
   * fresh 는 이 요청이 만든 제안(사람이나 AI 의 바로 옮기기)이다. 줄이 아직 없으므로 결과의 상태로 한 번 넣는다.
   * ai_direct 는 사람의 확인 없이 옮긴다. 사람의 변경은 요청의 기준까지 이미 합쳤고(엔진의 사건 순서), AI 의 변경은 사람이 화면에서
   * 다음 요청을 보낼 때 공통에 든다.
   */
  private async tryCommit(
    tx: DocTx,
    ctx: RequestContext,
    requestId: string,
    plugin: PluginGetter,
    p: SwitchProposalRow,
    mode: SwitchMode,
    screenBase: RevisionId | null,
    action: 'answer' | 'agree' | 'stop_waiting' | 'propose',
    fresh = false,
  ): Promise<{ outcome: Outcome; merges: MergeResult[] }> {
    const merges: MergeResult[] = [];
    const at = this.now();
    // 제안의 과정 표에 남기는 줄. 이 요청에서 누가 무엇을 했는지이고, 바뀐 상태는 줄에 함께 담긴다.
    const ev = (unseen: RevisionId[] = []) => ({ action, participant: ctx.participant, at, unseen });
    const save = (e: SwitchProposalEvent) => (fresh ? tx.insertSwitchProposal(p, e) : tx.updateSwitchProposal(p, e));
    // 1. 제안은 그 구간에 묶인다. 출발이나 마지막 switch 가 바뀌었으면 commit 하지 않고 닫는다.
    const editing = await this.engine.editing(tx);
    if (p.from !== editing || p.switchRevision !== ((await lastSwitch(tx))?.id ?? null)) {
      await this.close(tx, p, 'cancelled', ev());
      return { outcome: { kind: 'cancelled' }, merges };
    }
    if (screenBase) p.humanAnswer = { participant: ctx.participant, base: screenBase, at };
    const human = mode === 'ai_direct' ? null : p.humanAnswer;
    if (mode !== 'ai_direct') {
      if (!human) return { outcome: await this.wait(tx, p, 'waiting_human', ev()), merges };
      // 사람의 확인은 화면이 실제로 그린 것까지다. 그 뒤의 AI 변경은 사람이 아직 못 본 것이다.
      const unseenAi = await this.changesAfter(tx, human.base, 'ai');
      if (unseenAi.length > 0) {
        if (screenBase) {
          throw new AicError(
            'INVALID_STATE',
            `There are new AI changes (${unseenAi.join(', ')}). Check them, then press again`,
            'stale_view',
            undefined,
            { revisions: unseenAi },
            { editing: await this.engine.editingInfo(tx), ...(await this.engine.proposalExtra(tx)) },
          );
        }
        return { outcome: await this.wait(tx, p, 'waiting_human', ev(unseenAi)), merges };
      }
    }
    if (mode === 'agreed') {
      // AI 가 반대한 제안은 AI 의 답을 기다린다. AI 의 답 뒤에 사람이 바꾼 것이 있어도 AI 의 확인을 다시 기다리지 않는다(032 33절 10번,
      // rawdev 2026-11-22). 사람의 작업을 AI 가 그때그때 알 필요가 없고, 그 변경은 사람의 몫으로 남아 AI 의 다음 요청에서 공통에 든다.
      const ai = p.aiAnswer;
      if (!ai?.accept) return { outcome: await this.wait(tx, p, 'waiting_ai', ev()), merges };
      // 2. 받아들인 AI 의 답의 기준까지 사람의 변경을 합친다. 그 답의 요청에서 이미 합쳤으면 할 일이 없다.
      merges.push(await this.engine.merge.mergeUpTo(tx, ai.participant, ai.base));
    }
    // 3. 화면의 기준까지의 AI 의 변경을 공통에 넣는다(999 3절의 "별말 없으면 확정"). AI 가 바로 옮길 때는 사람의 확인이 없어 넣지 않는다.
    if (human) merges.push(await this.engine.merge.mergeUpTo(tx, human.participant, human.base));
    for (const m of merges) await this.engine.checkMergedPlugins(tx, plugin, m);
    // 4. 풀리지 않은 부딪힘이 있으면 옮기지 않는다. 합치기와 부딪힘은 그대로 남긴다.
    const conflicts = await tx.openConflicts();
    if (conflicts.length > 0) {
      p.status = 'needs_resolution';
      p.heldMode = mode;
      await save(ev());
      return { outcome: { kind: 'held', conflicts }, merges };
    }
    // 5. 바뀐 record 가 없는 switch revision. AI 확인 없이 옮기면 AI 가 아직 보지 않은 사람의 변경을 남긴다.
    // AI 가 바로 옮기면 동의를 묻는 띠가 없으므로 이유를 원인에 실어 화면이 옮긴 뒤에 보이게 한다.
    const cause: SwitchCause = {
      proposal: p.id,
      from: p.from,
      to: p.to,
      mode,
      proposedBy: p.proposedBy,
      pendingHuman: await this.pendingOf(tx, 'human'),
      ...(mode === 'ai_direct' && p.reason ? { reason: p.reason } : {}),
    };
    const id = await tx.nextRevisionId();
    const text = switchText(id, cause, (await tx.participant(p.proposedBy))?.kind === 'human' ? 'human' : 'ai');
    await this.engine.history.appendCommonRevision(tx, { id, kind: 'switch', participant: ctx.participant, tool: ctx.tool, requestId, cause, summary: text, changes: [] }, []);
    // 6. 제안을 commit 으로 닫는다. 열린 화면에는 저장이 끝난 뒤 알린다.
    p.status = 'committed';
    p.commitRevision = id;
    p.closedAt = at;
    await save(ev());
    return { outcome: { kind: 'committed', revision: id, cause, text }, merges };
  }

  private async wait(tx: DocTx, p: SwitchProposalRow, status: 'waiting_ai' | 'waiting_human', ev: SwitchProposalEvent & { unseen: RevisionId[] }): Promise<Outcome> {
    p.status = status;
    await tx.updateSwitchProposal(p, ev);
    return { kind: status, unseen: ev.unseen };
  }

  /** 기준 뒤에 그 종류의 참여자가 만든 revision. 합치기와 옮김은 누구의 변경도 아니다. 사람이 거둔 변경과 그 표시도 아니다(032 42.2절). */
  private async changesAfter(tx: DocTx, base: RevisionId, kind: 'human' | 'ai'): Promise<RevisionId[]> {
    const out: RevisionId[] = [];
    for (const r of liveRevisions(await tx.allRevisions(revisionSeq(base)))) {
      if (!r.participant || r.kind === 'merge' || r.kind === 'switch') continue;
      if ((await kindOf(tx, r.participant)) === kind) out.push(r.id);
    }
    return out;
  }

  /** 그 종류의 참여자가 남긴, 아직 공통에 들지 않은 revision. */
  private async pendingOf(tx: DocTx, kind: 'human' | 'ai'): Promise<RevisionId[]> {
    const out: RevisionId[] = [];
    for (const b of await tx.branches()) {
      if (b.participant === COMMON || (await kindOf(tx, b.participant)) !== kind) continue;
      out.push(...(await this.engine.history.pendingRevisions(tx, b.participant)).map((r) => r.id));
    }
    return out.sort((a, b) => revisionSeq(a) - revisionSeq(b));
  }

  /**
   * 목적지는 이 작업의 활성 인스턴스여야 하고 지금 편집 인스턴스가 아니어야 한다(032 11절). 인스턴스 record 만 읽는다. 합칠 것이 없는
   * 제안은 records 전체를 읽지 않는다(032 22절 8번).
   */
  private async checkTarget(tx: DocTx, to: RecordId, editing: RecordId): Promise<void> {
    const rec = await this.engine.instanceRecord(tx, to);
    if (!rec || rec.type !== 'instance') throw new AicError('TARGET_NOT_FOUND', `Cannot find instance ${to}`);
    // 보관 작업으로 옮긴 화면은 그 작업에서 연다(032 43.5절 3번). 지운 화면으로는 옮기지 않는다(032 41.3절). 되살린 뒤에 옮긴다
    const moved = (rec.content as InstanceContent).movedTo;
    if (moved) throw movedInstance(to, moved);
    if (!(rec.content as InstanceContent).active) throw inactiveInstance(to);
    if (to === editing) throw new AicError('INVALID_INPUT', `Already editing ${to}`);
  }

  /** 답은 제안 id 를 정확히 가리켜야 하고, 닫힌 제안의 답은 받지 않는다. 닫힌 제안의 답을 새 제안에 옮겨 쓰지 않는다. */
  private async openProposal(tx: DocTx, id: string): Promise<SwitchProposalRow> {
    const p = await tx.switchProposal(id);
    if (!p) throw new AicError('TARGET_NOT_FOUND', `Switch proposal ${id} is not in this work`);
    if (!OPEN_SWITCH_STATUSES.includes(p.status)) {
      throw new AicError(
        'INVALID_STATE',
        `Switch proposal ${id} is already closed (${p.status}). If there is an open proposal, answer that one`,
        'proposal_closed',
        undefined,
        { proposal: await this.engine.proposalView(tx, p) },
        { editing: await this.engine.editingInfo(tx), ...(await this.engine.proposalExtra(tx)) },
      );
    }
    return p;
  }

  private async close(tx: DocTx, p: SwitchProposalRow, status: SwitchStatus, ev: SwitchProposalEvent): Promise<void> {
    p.status = status;
    p.closedAt = ev.at;
    await tx.updateSwitchProposal(p, ev);
  }

  /**
   * 응답. summary 는 AI 에게 가는 영어 글이고, outcome 은 사람의 화면이 고른 언어의 상태 글을 만드는 값이다(999 4.2절, rawdev 2026-11-30).
   * replaced 는 이 요청이 닫은 앞 제안이다.
   */
  private async respond(tx: DocTx, ctx: RequestContext, base: RevisionId, p: SwitchProposalRow, outcome: Outcome, merges: MergeResult[], summary: string, replaced: string | null = null): Promise<SwitchOk> {
    const context = await this.engine.responseContext(tx, ctx.participant, base);
    const view: SwitchOutcomeView = {
      kind: outcome.kind,
      ...(outcome.kind === 'waiting_ai' || outcome.kind === 'waiting_human' ? { unseen: outcome.unseen } : {}),
      ...(outcome.kind === 'held' ? { conflicts: outcome.conflicts.map((c) => c.id) } : {}),
      ...(outcome.kind === 'closed' ? { status: outcome.status } : {}),
      ...(replaced ? { replaced } : {}),
    };
    return {
      ok: true,
      switched: outcome.kind === 'committed',
      proposal: await this.engine.proposalView(tx, p),
      revision: outcome.kind === 'committed' ? outcome.revision : (await tx.latestRevision())!,
      summary,
      outcome: view,
      ...(outcome.kind === 'committed' ? { switch: { revision: outcome.revision, ...outcome.cause } } : {}),
      merged: await this.engine.mergedInfo(tx, merges),
      ...context,
    };
  }

  /** 저장이 끝난 뒤 알린다. 합치거나 옮겼으면 revision 알림을, 제안이 바뀌었으면 종류 switch 의 알림을 보낸다(032 10.3절). */
  private notify(ctx: RequestContext) {
    return (out: SwitchOk) => {
      if (out.merged || out.switched) this.engine.onCommit(ctx.documentId, out.revision);
      this.engine.onNotice(ctx.documentId, 'switch', out.proposal.id);
    };
  }
}

/** 요청의 종류를 함께 해시에 넣는다. 같은 요청 id 를 다른 종류의 요청에 다시 쓰면 REQUEST_ID_REUSED 다. */
function keyed<T extends { requestId: string; base: RevisionId }>(request: string, req: T): T & { request: string } {
  return { request, ...req };
}

async function kindOf(tx: DocTx, participant: ParticipantId): Promise<'human' | 'ai'> {
  return (await tx.participant(participant))?.kind ?? 'ai';
}

function shapeProblem(req: { requestId?: unknown; base?: unknown } | null | undefined): string | null {
  if (typeof req !== 'object' || req === null) return 'The request must be an object';
  if (typeof req.requestId !== 'string' || req.requestId === '') return 'requestId is required';
  if (!isRevisionId(req.base)) return 'base must be a revision id such as h17';
  return null;
}

function reasonProblem(reason: unknown): string | null {
  return reason !== undefined && reason !== null && typeof reason !== 'string' ? 'reason must be text' : null;
}

function outcomeText(p: SwitchProposalRow, o: Outcome, proposer: 'human' | 'ai'): string {
  switch (o.kind) {
    case 'committed':
      return `${o.text}. Send the next request with this revision as the base`;
    case 'held':
      return proposer === 'ai'
        ? `The request was processed and the switch is on hold. After resolving conflicts ${o.conflicts.map((c) => c.id).join(', ')}, send propose_switch again, or the person presses [Switch] on the screen`
        : `The request was processed and the switch is on hold. After conflicts ${o.conflicts.map((c) => c.id).join(', ')} are resolved, the person presses [Switch] again`;
    case 'waiting_ai':
      return o.unseen.length
        ? `Did not switch because there are changes by the person the AI has not seen yet (${o.unseen.join(', ')}). The AI reads again and answers with answer_switch, or the person stops waiting`
        : `Switch proposal ${p.id} is waiting for the AI's confirmation`;
    case 'waiting_human':
      return o.unseen.length
        ? `Did not switch because there are AI changes the person has not seen yet (${o.unseen.join(', ')}). The switch happens when the person checks them on the screen and presses [Switch] again`
        : `Switch proposal ${p.id} switches when the person agrees on the screen`;
    case 'cancelled':
      return `Switch proposal ${p.id} was cancelled because the editing instance or the last switch changed after it was made`;
    default:
      return `Switch proposal ${p.id}`;
  }
}
