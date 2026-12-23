// 글 결과물의 왕복(030). 생성의 시작과 끝, 재료 글, 형식 읽기와 대응, 선택의 저장과 읽기, 만든 뒤 바뀐 것.
// 결과물과 선택은 개념 record 가 아니라 revision 을 만들지 않는다. history 에는 선택 id 가 조작의 원인으로 남는다.
import { createHash } from 'node:crypto';
import {
  artifactSections,
  isRevisionId,
  type ArtifactListItem,
  type ArtifactMapping,
  type GenerationFinishOk,
  type GenerationRequest,
  type GenerationSection,
  type GenerationStartOk,
  type OperationFail,
  type RecordId,
  type SelectionInput,
  type SelectionOk,
  type SwitchProposalView,
  type WaitingRead,
  type WaitingSelection,
} from '@aic/protocol';
import type { GenerationPrep } from '@aic/plugin-sdk';
import { WAKE_RECORDS_MAX } from '../activity/wake-words.ts';
import { HUMAN_ID } from '../auth/auth.ts';
import { AicError, closedGeneration, pluginPending, pluginSnapshot, type Engine, type PluginGetter, type RequestContext } from '../engine/engine.ts';
import { toPendingChange, type StateView } from '../history/history.ts';
import type { Reads } from '../reads/reads.ts';
import { describeConceptPick, describeConceptSelection, humanConceptSelection, livePicks, PICK_LABEL, PICK_RULE } from '../concept/concept.ts';
import { pickAge, pickSlot, type TextPick } from '../concept/picks.ts';
import { RELAY_WRAPPED, relayCauses, relayHeadline, relayLine, relayName, relayWrapped, screenRelayMarks, type RelayMark } from '../link/relay-marks.ts';
import { PluginCallError } from '../runner/runner.ts';
import type { ArtifactRow, DocTx, GenerationRow, ParticipantRow, SelectionRow } from '../store/store.ts';
import { creatingInstance } from '../switch/editing.ts';
import { counted } from '../plural.ts';

/** 줄바꿈을 LF 로 맞춘다. 결과물 글과 text-range/1 의 위치는 이 글 위에서 잰다(030 2.2절). */
export const toLf = (s: string) => s.replace(/\r\n?/g, '\n');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const SEPARATOR = '\n\n';
const MARK = /^\s*<<([^<>\s]+)>>\s*$/;

/** 재료 글 끝에 붙는 쓰는 형식. 매체 text 의 형식이라 플러그인마다 같다(030 4절). */
export function formatGuide(sections: GenerationSection[]): string {
  return [
    'Writing format',
    `The body of each scene starts with one mark line that holds the scene id. Write nothing else on the mark line. Example: <<${sections[0]?.key ?? 's1'}>>`,
    'Write nothing before the first mark line. Do not write the same scene twice. For a scene you will not write, leave out its mark line too.',
    `Scenes in this scope: ${sections.map((s) => `<<${s.key}>> ${s.label}`).join(', ')}`,
  ].join('\n');
}

export interface ParsedArtifact {
  text: string;
  mapping: ArtifactMapping[];
  missing: GenerationSection[];
  reordered: boolean;
}

/** 표시 줄을 읽어 대응을 만든다. 형식이 틀리면 INVALID_INPUT 이다(030 4절). */
export function parseTextArtifact(body: string, sections: GenerationSection[]): ParsedArtifact {
  const known = new Map(sections.map((s) => [s.key, s]));
  const chunks: Array<{ key: string; lines: string[] }> = [];
  for (const line of toLf(body).split('\n')) {
    const m = MARK.exec(line);
    if (m) {
      const key = m[1];
      if (!known.has(key)) throw new AicError('INVALID_INPUT', `Unknown mark <<${key}>>. The scenes of this generation are ${sections.map((s) => s.key).join(', ')}`);
      if (chunks.some((c) => c.key === key)) throw new AicError('INVALID_INPUT', `Mark <<${key}>> appears twice`);
      chunks.push({ key, lines: [] });
      continue;
    }
    if (chunks.length === 0) {
      if (line.trim() !== '') throw new AicError('INVALID_INPUT', 'The body must start with a <<scene id>> mark line');
      continue;
    }
    chunks[chunks.length - 1].lines.push(line);
  }
  if (chunks.length === 0) throw new AicError('INVALID_INPUT', 'The body has no <<scene id>> mark line');
  const mapping: ArtifactMapping[] = [];
  const parts: string[] = [];
  let at = 0;
  for (const c of chunks) {
    const text = c.lines.join('\n').trim();
    if (text === '') throw new AicError('INVALID_INPUT', `The text of <<${c.key}>> is empty. For a scene you will not write, leave out its mark line too`);
    if (parts.length > 0) at += SEPARATOR.length;
    mapping.push({ ...known.get(c.key)!, start: at, end: at + text.length });
    parts.push(text);
    at += text.length;
  }
  const present = new Set(chunks.map((c) => c.key));
  const order = sections.filter((s) => present.has(s.key)).map((s) => s.key);
  return {
    text: parts.join(SEPARATOR),
    mapping,
    missing: sections.filter((s) => !present.has(s.key)).map(({ key, label }) => ({ key, label })),
    reordered: order.some((k, i) => k !== chunks[i].key),
  };
}

/** 플러그인을 불러오지 못했거나 실행이 실패한 것. 저장된 원문은 그래도 돌려주고 이 값을 따로 알린다(030 6.2절). */
export interface PluginProblem {
  code: string;
  message: string;
}

function pluginProblem(e: unknown): PluginProblem | null {
  if (e instanceof AicError || e instanceof PluginCallError) return { code: e.code, message: e.message };
  return null;
}

export interface GenerationChanges {
  scenes: Array<{ key: string; label: string; state: 'same' | 'changed' | 'deleted' }>;
  materialChanged: boolean;
}

/** 이 컴퓨터의 사람이 아닌 참여자가 보낸 선택이라는 표시. aic bridge 의 깨우는 글이 그 말을 사용자의 지시로 다루지 않게 한다. */
const sentByOther = (participant: string): { remote?: true } => (participant === HUMAN_ID ? {} : { remote: true });
/** 가리킨 record. 깨우는 글에 함께 싣는다(activity/wake-words.ts). */
const pointedAt = (records: readonly string[]) => ({ records: records.slice(0, WAKE_RECORDS_MAX), recordCount: records.length });

export class Generations {
  constructor(
    private readonly engine: Engine,
    private readonly reads: Reads,
  ) {}

  private async name(tx: DocTx, id: string | null | undefined): Promise<string> {
    if (!id) return 'shared';
    return (await tx.participant(id))?.name ?? id;
  }

  /**
   * 그 인스턴스 플러그인의 prepareGeneration. 키가 겹치지 않고 범위와 하나씩 맞는지 저장 전에 본다(030 3.1절).
   * 생성을 시작할 때는 낮은 코드를 거절하고(check), 만든 뒤 바뀐 것을 견줄 때는 낮은 코드로도 읽는다(read).
   */
  private async prepare(plugin: PluginGetter, instance: RecordId, mode: 'read' | 'check', view: StateView, scope: RecordId[] | null, medium: string): Promise<GenerationPrep> {
    const res = this.engine.runner.call(await plugin(instance, mode), 'prepareGeneration', [pluginSnapshot(view, instance), { targets: scope }, medium]);
    if ('error' in res) throw new AicError(res.error, res.summary);
    const keys = res.sections.map((s) => s.key);
    if (keys.some((k) => typeof k !== 'string' || k === '') || new Set(keys).size !== keys.length) {
      throw new AicError('PLUGIN_FAILURE', 'The plugin\'s mapping keys are empty or overlap');
    }
    if (scope && (keys.length !== new Set(scope).size || keys.some((k) => !scope.includes(k)))) {
      throw new AicError('PLUGIN_FAILURE', 'The plugin\'s mapping keys do not match the scope');
    }
    if (!Array.isArray(res.records)) throw new AicError('PLUGIN_FAILURE', 'The plugin did not give the records of the scope');
    return res;
  }

  /**
   * 재료 글: 작업 의도, 플러그인이 쓴 범위의 개념, 범위에 닿은 참고 메모, 쓰는 형식(030 3.2절).
   * provenance 가 false 이면 출처 표시(마지막으로 쓴 참여자, revision)를 뺀다. 내용이 같은지 견줄 때 쓴다(030 6.5절).
   */
  private async material(tx: DocTx, view: StateView, prep: GenerationPrep, provenance = true): Promise<string> {
    const lines: string[] = [];
    const intent = await this.reads.intentOf(tx, view);
    if (intent) lines.push(provenance ? `Work intent: ${intent.text} (last written by ${intent.lastEditor}, ${intent.revision})` : `Work intent: ${intent.text}`, '');
    lines.push(prep.material, '');
    const { shown, total } = await this.reads.scopedMemos(tx, view, new Set(prep.records));
    lines.push(`Reference memos (not binding). ${counted(shown.length, 'memo')} touching this scope, ${counted(total - shown.length, 'other memo')}`);
    // 외부 결과 메모의 그림은 재료 글에 넣지 않고 "그림 있음" 만 적는다(032 8절, 21절).
    lines.push(...(await this.reads.memoLines(tx, view, shown, false, true)));
    lines.push('', formatGuide(prep.sections));
    return lines.join('\n');
  }

  async begin(ctx: RequestContext, req: GenerationRequest): Promise<GenerationStartOk | OperationFail> {
    if (typeof req?.requestId !== 'string' || req.requestId === '' || !isRevisionId(req.base)) {
      return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'requestId and base are required'));
    }
    const scope = req.scope && req.scope.length > 0 ? req.scope : null;
    if (scope && (!scope.every((x) => typeof x === 'string') || new Set(scope).size !== scope.length)) {
      return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'scope must be a list of scene ids that do not overlap'));
    }
    const medium = req.medium ?? 'text';
    if (medium !== 'text') return this.engine.failure(ctx, new AicError('UNSUPPORTED_CAPABILITY', `Medium ${medium} cannot be made yet`));
    if (req.instance !== undefined && (typeof req.instance !== 'string' || req.instance === '')) {
      return this.engine.failure(ctx, new AicError('INVALID_INPUT', 'instance must be an instance id'));
    }
    return this.engine.event(
      ctx,
      { ...req, scope, medium } as GenerationRequest,
      async (tx, plugin, merged) => {
        const p = ctx.participant;
        // 생성은 개념을 쓰지 않으므로 편집 인스턴스가 아니어도 된다. 빼면 read_concept 와 같은 규칙으로 고른다(032 3.3절).
        const instance = await this.engine.conceptInstance(tx, req.instance ?? null);
        const view = await this.engine.history.view(tx, p);
        const prep = await this.prepare(plugin, instance, 'check', view, scope, medium);
        const material = await this.material(tx, view, prep);
        const id = await tx.nextId('gen');
        const basis = { common: await this.engine.history.commonEnd(tx), participant: await this.engine.history.participantEnd(tx, p) };
        const unconfirmed = (await tx.overlay(p)).length > 0;
        await tx.insertGeneration({
          id,
          commonRev: basis.common,
          participantRev: basis.participant,
          unconfirmed,
          scope,
          status: 'open',
          participant: p,
          requestId: req.requestId,
          medium,
          material: await tx.putBlob(material),
          materialKey: sha(await this.material(tx, view, prep, false)),
          sections: prep.sections.map(({ key, label, content }) => ({ key, label, content })),
          bodyDigest: null,
          artifact: null,
          createdAt: new Date().toISOString(),
          instance,
        });
        const context = await this.engine.responseContext(tx, p, req.base);
        const sections = prep.sections.map(({ key, label }) => ({ key, label }));
        return {
          ok: true as const,
          generation: id,
          instance,
          basis,
          unconfirmed,
          material,
          sections,
          revision: (await tx.latestRevision())!,
          summary: `Started generation ${id}: ${sections.map((s) => s.label).join(', ')}${unconfirmed ? '. It includes my changes the person has not confirmed yet' : ''}`,
          merged: await this.engine.mergedInfo(tx, merged),
          ...context,
        };
      },
      (out) => {
        if (out.merged) this.engine.onCommit(ctx.documentId, out.merged.revision);
      },
    );
  }

  private finishResponse(tx: DocTx, g: GenerationRow, a: ArtifactRow): GenerationFinishOk {
    const order = a.mapping.map((m) => m.key);
    const expected = g.sections.map((s) => s.key).filter((k) => order.includes(k));
    const reordered = expected.some((k, i) => k !== order[i]);
    const parts = [`Made output ${a.id} (${counted(a.mapping.length, 'scene')})`];
    if (a.missing.length) parts.push(`Scenes not in the body: ${a.missing.map((m) => `${m.key} ${m.label}`).join(', ')}`);
    if (reordered) parts.push('The scene order differs from the concept screen');
    return { ok: true, artifact: a.id, generation: g.id, mapping: a.mapping, missing: a.missing, summary: parts.join('. ') };
  }

  async finish(ctx: RequestContext, input: { generation: string; body: string }): Promise<GenerationFinishOk | OperationFail> {
    let created: string | null = null;
    try {
      const out = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        const g = typeof input?.generation === 'string' ? await tx.generation(input.generation) : null;
        if (!g) throw new AicError('TARGET_NOT_FOUND', `Generation ${String(input?.generation)} is not in this work`);
        if (g.participant !== ctx.participant) throw new AicError('PERMISSION_DENIED', `Generation ${g.id} was started by another participant`);
        // 화면을 지우면서 닫은 생성은 끝내지 않는다. 화면을 되살려도 다시 열지 않는다(032 41.9절 4번)
        if (g.status === 'closed') throw closedGeneration(g.id, await this.instanceOf(tx, g));
        if (typeof input.body !== 'string') throw new AicError('INVALID_INPUT', 'body must be text');
        const raw = toLf(input.body);
        const bodyDigest = sha(raw);
        if (g.status === 'done') {
          // 재전송은 원문으로 가린다. 빈 줄만 달라도 다른 본문이다(030 3.3절).
          if (g.bodyDigest !== bodyDigest) throw new AicError('INVALID_STATE', `Generation ${g.id} has already ended. To make it again, start from begin_generation`, 'generation_done');
          return this.finishResponse(tx, g, (await tx.artifact(g.artifact!))!);
        }
        const parsed = parseTextArtifact(raw, g.sections);
        const id = await tx.nextId('art');
        const row: ArtifactRow = {
          id,
          medium: g.medium,
          digest: await tx.putBlob(parsed.text),
          generation: g.id,
          scope: g.scope,
          mapping: parsed.mapping,
          missing: parsed.missing,
          createdBy: ctx.participant,
          createdAt: new Date().toISOString(),
        };
        await tx.insertArtifact(row);
        await tx.finishGeneration(g.id, bodyDigest, id);
        created = id;
        return this.finishResponse(tx, g, row);
      });
      if (created) this.engine.onNotice(ctx.documentId, 'artifact', created);
      return out;
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /** 결과물 글에서 고른 범위를 검사한다. 보내는 선택과 고르기만 한 것이 같은 검사를 한다(030 6.1절). */
  private async textRange(tx: DocTx, input: { artifact?: unknown; start?: unknown; end?: unknown; text?: unknown } | null | undefined) {
    const a = typeof input?.artifact === 'string' ? await tx.artifact(input.artifact) : null;
    if (!a) throw new AicError('TARGET_NOT_FOUND', `Output ${String(input?.artifact)} is not in this work`);
    const { start, end, text } = input!;
    const body = (await tx.blob(a.digest)) ?? '';
    if (!Number.isInteger(start) || !Number.isInteger(end) || !((start as number) >= 0 && (start as number) < (end as number) && (end as number) <= body.length)) {
      throw new AicError('INVALID_INPUT', `Position [${start}, ${end}) is not a range within the output text (length ${body.length})`);
    }
    if (typeof text !== 'string' || body.slice(start as number, end as number) !== text) throw new AicError('INVALID_INPUT', 'The picked text differs from the text at that position');
    const targets = a.mapping.filter((m) => m.start < (end as number) && (start as number) < m.end).map((m) => m.key);
    if (targets.length === 0) throw new AicError('INVALID_INPUT', 'There is no scene text at the picked place');
    return { artifact: a.id, start: start as number, end: end as number, text, targets };
  }

  /** 사람의 선택을 저장한다. 위치는 다시 찾지 않고 검증만 한다(030 6.1절). 결과물 탭에서 고르기만 한 것은 지운다. */
  async select(ctx: RequestContext, input: SelectionInput): Promise<SelectionOk | OperationFail> {
    let created: string | null = null;
    try {
      const out = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        const { artifact, start, end, text, targets } = await this.textRange(tx, input);
        const words = typeof input.words === 'string' && input.words.trim() !== '' ? input.words.trim() : null;
        const id = await tx.nextId('sel');
        await tx.insertSelection({ id, participant: ctx.participant, artifact, position: { format: 'text-range/1', start, end }, targets, words, text, createdAt: new Date().toISOString() });
        created = id;
        return { ok: true as const, selection: id, targets, summary: `Selection ${id}: ${targets.join(', ')}${words ? `, words "${words}"` : ''}` };
      });
      if (created) {
        // 보낸 선택이 결과물 탭에서 고르기만 한 것을 대신한다(032 30절 11번)
        this.engine.picks.clear(ctx.documentId, ctx.participant, pickSlot({ kind: 'artifact' }));
        this.engine.onNotice(ctx.documentId, 'selection', created);
      }
      return out;
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /**
   * 호스트 화면의 결과물 탭에서 끌어 고르기만 한 글(032 30절 11번). 보내는 선택과 같은 검사를 하지만 저장하지 않고 알림도 보내지
   * 않는다. 참여자마다 마지막 하나만 메모리에 둔다. null 이면 지운다. 사람 키로만 받는다.
   */
  async setTextPick(ctx: RequestContext, input: { artifact?: unknown; start?: unknown; end?: unknown; text?: unknown } | null): Promise<{ ok: true; cleared?: boolean } | OperationFail> {
    try {
      const pick = await this.tx(ctx, async (tx): Promise<TextPick | null> => {
        if ((await tx.participant(ctx.participant))?.kind !== 'human') throw new AicError('PERMISSION_DENIED', 'Only the person\'s screen reports what was picked on the screen');
        if (input === null) return null;
        if (typeof input !== 'object') throw new AicError('INVALID_INPUT', 'The pick has the wrong shape. Send null to clear it');
        return { kind: 'artifact', participant: ctx.participant, ...(await this.textRange(tx, input)), at: new Date().toISOString() };
      });
      if (!pick) return { ok: true, cleared: this.engine.picks.clear(ctx.documentId, ctx.participant, pickSlot({ kind: 'artifact' })) };
      this.engine.picks.set(ctx.documentId, pick);
      return { ok: true };
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  async clearSelection(ctx: RequestContext): Promise<{ ok: true; cleared: boolean } | OperationFail> {
    try {
      const cleared = await this.engine.storage.transaction(ctx.documentId, async (tx) => {
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        return tx.clearCurrentSelection(ctx.participant);
      });
      if (cleared) this.engine.onNotice(ctx.documentId, 'selection', '');
      return { ok: true, cleared };
    } catch (e) {
      return this.engine.failure(ctx, e);
    }
  }

  /**
   * 만든 뒤 바뀐 것(030 6.5절). 그때 플러그인이 준 키마다의 내용과 재료 글을, 지금 보는 상태에서 다시 만든 것과 견준다.
   * 바꿨다 되돌린 것은 끝 상태가 같으므로 바뀌지 않은 것이다.
   */
  async changes(tx: DocTx, plugin: PluginGetter, view: StateView, g: GenerationRow): Promise<GenerationChanges> {
    const alive = g.sections.filter((s) => view.has(s.key));
    let now: GenerationPrep | null = null;
    if (alive.length > 0) now = await this.prepare(plugin, await this.instanceOf(tx, g), 'read', view, alive.map((s) => s.key), g.medium);
    const content = new Map((now?.sections ?? []).map((s) => [s.key, s.content]));
    const scenes = g.sections.map((s) => ({
      key: s.key,
      label: s.label,
      state: (!view.has(s.key) ? 'deleted' : content.get(s.key) === s.content ? 'same' : 'changed') as 'same' | 'changed' | 'deleted',
    }));
    // 재료는 출처 표시를 뺀 글로 견준다. 의도를 바꿨다 되돌리면 revision 은 달라도 내용은 같다.
    // material_key 가 없는 옛 생성은 재료 글 전체로 견준다.
    const materialChanged =
      now === null || (g.materialKey ? sha(await this.material(tx, view, now, false)) !== g.materialKey : (await this.material(tx, view, now)) !== (await tx.blob(g.material)));
    return { scenes, materialChanged };
  }

  /** named 는 장면 이름을 AI 에게 보일 모양으로 바꾼다. 바깥 표시가 있는 장면의 이름은 감싼다(relay.md 8.2절). */
  private changesText(c: GenerationChanges | null, problem: PluginProblem | null, named: (id: string, label: string) => string = (_id, label) => label): string {
    if (!c) return `Changed since it was made: unknown because of a plugin error (${problem?.code ?? 'PLUGIN_FAILURE'})`;
    const scenes = c.scenes.filter((s) => s.state !== 'same');
    if (scenes.length === 0 && !c.materialChanged) return 'Changed since it was made: nothing';
    const parts = scenes.map((s) => `${s.key} ${named(s.key, s.label)} ${s.state === 'deleted' ? 'deleted' : 'scene changed'}`);
    if (c.materialChanged) parts.push('material changed (characters, facts, work intent, reference memos and so on)');
    return `Changed since it was made: ${parts.join(', ')}`;
  }

  /** 생성의 출발 인스턴스. B 단계 앞의 생성은 적지 않았으므로 작업을 만들 때의 인스턴스다. */
  private async instanceOf(tx: DocTx, g: GenerationRow): Promise<RecordId> {
    const id = g.instance ?? (await creatingInstance(tx));
    if (!id) throw new AicError('TARGET_NOT_FOUND', `Cannot find the instance of generation ${g.id}`);
    return id;
  }

  /** readOnly 면 읽기 전용 저장 작업이다(TransactionOptions.readOnly). */
  private tx<T>(ctx: RequestContext, work: (tx: DocTx) => Promise<T>, readOnly = false): Promise<T> {
    return this.engine.storage.transaction(
      ctx.documentId,
      async (tx) => {
        if (!(await tx.documentExists())) throw new AicError('TARGET_NOT_FOUND', `Cannot find work ${ctx.documentId}`);
        if (!(await tx.branch(ctx.participant))) throw new AicError('PERMISSION_DENIED', `${ctx.participant} is not a participant of this work`);
        return work(tx);
      },
      readOnly ? { readOnly } : undefined,
    );
  }

  /** 플러그인 오류는 부분 실패로 받는다. 결과물과 선택의 원문은 코어가 지니므로 그것까지 실패시키지 않는다. */
  private async safeChanges(tx: DocTx, plugin: PluginGetter, view: StateView, g: GenerationRow): Promise<{ changes: GenerationChanges | null; problem: PluginProblem | null }> {
    try {
      return { changes: await this.changes(tx, plugin, view, g), problem: null };
    } catch (e) {
      const problem = pluginProblem(e);
      if (problem) return { changes: null, problem };
      throw e;
    }
  }

  /**
   * 호스트의 결과물 목록. 새로 만든 것이 앞에 온다. 플러그인 화면의 readArtifacts 도 이것을 읽는다(033 4.2절). instance 는
   * 그 결과물을 만든 개념 인스턴스이고, 같은 작업의 다른 인스턴스에서 만든 결과물도 함께 나온다.
   */
  listArtifacts(ctx: RequestContext): Promise<ArtifactListItem[]> {
    return this.tx(ctx, async (tx) => {
      const out: ArtifactListItem[] = [];
      for (const a of await tx.artifacts()) {
        const g = (await tx.generation(a.generation))!;
        out.push({
          id: a.id,
          generation: a.generation,
          instance: await this.instanceOf(tx, g),
          basis: { common: g.commonRev, participant: g.participantRev },
          unconfirmed: g.unconfirmed,
          scenes: g.sections.map(({ key, label }) => ({ key, label })),
          createdBy: await this.name(tx, a.createdBy),
          createdAt: a.createdAt,
        });
      }
      return out;
    });
  }

  /**
   * 결과물 하나: 글, 대응, 구간, 빠진 장면, 그 뒤 바뀐 것. 호스트 화면이 읽으므로 "그 뒤 바뀐 것" 은 화면이 그리는 상태
   * (다른 참여자의 확정 안 된 변경을 얹은 상태)와 견준다. 화면에 보이는 장면을 지워졌다고 적지 않기 위해서다(031 D1).
   * sections 는 조작에 건네는 CallContext.artifact 와 같은 함수로 나눈 대응 순서의 구간이다(033 4.2절). 읽기만 하므로
   * 낮은 코드로도 읽고 revision 도 버전 올리기도 만들지 않는다.
   */
  readArtifact(ctx: RequestContext, id: string) {
    return this.tx(ctx, async (tx) => {
      const a = await tx.artifact(id);
      if (!a) throw new AicError('TARGET_NOT_FOUND', `Output ${id} is not in this work`);
      const g = (await tx.generation(a.generation))!;
      const { changes, problem } = await this.safeChanges(tx, this.engine.lazyPlugin(tx), await this.reads.screenState(tx, ctx.participant), g);
      const text = (await tx.blob(a.digest)) ?? '';
      return {
        id: a.id,
        generation: g.id,
        instance: await this.instanceOf(tx, g),
        basis: { common: g.commonRev, participant: g.participantRev },
        unconfirmed: g.unconfirmed,
        createdBy: await this.name(tx, a.createdBy),
        createdAt: a.createdAt,
        text,
        // 그 생성의 재료 글(032 9절 read_artifact). AI 가 결과물을 다시 읽을 때 무엇을 바탕으로 썼는지 함께 본다.
        material: (await tx.blob(g.material)) ?? '',
        mapping: a.mapping,
        sections: artifactSections(text, a.mapping),
        missing: a.missing,
        changes,
        pluginError: problem,
        current: await tx.currentSelection(ctx.participant),
      };
    });
  }

  /** 사람의 지금 선택. 첫 구현은 사람이 하나라고 본다(030 6.2절). people 은 이미 읽은 참여자 목록이고, 빼면 읽는다. */
  private async humanSelection(tx: DocTx, people?: ParticipantRow[]): Promise<SelectionRow | null> {
    for (const p of people ?? (await tx.participants())) {
      if (p.kind !== 'human') continue;
      const s = await tx.currentSelection(p.id);
      if (s) return s;
    }
    return null;
  }

  /**
   * AI 가 읽는 선택(030 6.2절). 고른 글, 말, 만들 때 이름은 늘 돌려준다. 이어진 장면이 지워졌어도 실패하지 않고,
   * 살아 있는 장면만 지금 개념으로 읽는다. 기준 revision 계약을 지키므로 다음 조작의 기준으로 쓸 수 있다.
   */
  readSelection(ctx: RequestContext, id: string | null = null) {
    return this.tx(ctx, async (tx) => {
      const p = ctx.participant;
      const view = await this.engine.history.view(tx, p);
      const { base, context, tail } = await this.selectionTail(tx, p);
      const sel = id ? await tx.selection(id) : await this.humanSelection(tx);
      if (id && !sel) throw new AicError('TARGET_NOT_FOUND', `Selection ${id} is not in this work`);
      if (!sel) return { selection: null, changes: null, pluginError: null as PluginProblem | null, candidates: [] as Array<{ id: string; label: string; why: string }>, concept: null as string | null, base, ...context, text: ['Current selection: none', ...tail].join('\n') };
      return this.textSelection(tx, p, view, sel, base, context, tail);
    });
  }

  /**
   * MCP read_selection 의 글(030 6.2절, 032 30절). 선택 id 가 개념 화면 선택이면(지금 선택이 개념 화면 선택이어도) 그것을, 아니면
   * 글 결과물의 선택을 읽는다. 지금 선택은 두 종류를 합쳐 하나라 사람의 지금 선택은 둘 가운데 하나에만 있다.
   */
  async readAnySelection(ctx: RequestContext, id: string | null = null, taken?: (selection: string) => string | null): Promise<{ text: string; selection: string | null }> {
    const sent = await this.readSentSelection(ctx, id, taken);
    // 다른 대화가 맡은 선택이면 그 한 줄만 준다. 이 대화가 할 일이 없다
    if (id || sent.taken) return { text: sent.text, selection: sent.selection };
    // 선택 id 를 주지 않았으면 사람이 화면에서 고르기만 한 것도 나누어 붙인다(032 30절 11번). 보낸 선택이 없어도 보인다
    const picks = await this.tx(ctx, async (tx) => {
      const blocks: string[][] = [];
      for (const p of await livePicks(this.engine, tx)) blocks.push(p.kind === 'concept' ? await describeConceptPick(this.engine, this.reads, tx, ctx.participant, p) : await this.describeTextPick(tx, ctx.participant, p));
      return blocks;
    });
    if (!picks.length) return sent;
    const text = sent.selection ? sent.text : sent.text.replace(/^Current selection: none/, `Sent selection: none. Below is what the person only picked on the screen and did not send with [Send to AI]`);
    return { text: [text, ...picks.flatMap((b) => ['', ...b])].join('\n'), selection: sent.selection };
  }

  /**
   * 보낸 선택(선택 id 가 있는 것)의 글. 개념 화면 선택이면 그것을, 아니면 글 결과물의 선택을 읽는다. taken 은 읽을 선택의 id 를 받아 다른 대화가
   * 이미 맡았으면 선택 대신 돌려줄 한 줄을, 아니면 null 을 준다(rawdev 2026-12-07 "먼저 읽은 대화가 맡습니다"). 그 한 줄이면 selection 은 null 이다.
   */
  private async readSentSelection(ctx: RequestContext, id: string | null, taken?: (selection: string) => string | null): Promise<{ text: string; selection: string | null; taken?: true }> {
    const concept = await this.tx(ctx, async (tx): Promise<{ text: string; selection: string | null; taken?: true } | null> => {
      const sel = id ? await tx.conceptSelection(id) : await humanConceptSelection(tx);
      if (!sel) {
        // 글 결과물의 선택도 설명을 만들기 전에 맡은 대화를 본다
        const text = taken ? (id ? await tx.selection(id) : await this.humanSelection(tx)) : null;
        const line = text ? taken!(text.id) : null;
        return line ? { text: line, selection: null, taken: true } : null;
      }
      const line = taken?.(sel.id);
      if (line) return { text: line, selection: null, taken: true };
      const { tail } = await this.selectionTail(tx, ctx.participant);
      const d = await describeConceptSelection(this.engine, this.reads, tx, ctx.participant, sel);
      return { text: [...d.lines, ...tail, '', d.body ?? `Description of the pointed place: could not be read because of a plugin error (${d.problem?.code ?? 'PLUGIN_FAILURE'})`].join('\n'), selection: sel.id };
    });
    if (concept) return concept;
    const r = await this.readSelection(ctx, id);
    return { text: r.text, selection: r.selection?.id ?? null };
  }

  /** 결과물 탭에서 고르기만 한 글. 보낸 결과물 선택과 같은 글(고른 글, 이어진 장면, 지금 개념, 후보)로 읽는다. */
  private async describeTextPick(tx: DocTx, p: string, pick: TextPick): Promise<string[]> {
    const view = await this.engine.history.view(tx, p);
    const who = await tx.participant(pick.participant);
    const row: SelectionRow = { id: '', participant: pick.participant, artifact: pick.artifact, position: { format: 'text-range/1', start: pick.start, end: pick.end }, targets: pick.targets, words: null, text: pick.text, createdAt: pick.at, current: false };
    const head = [`${PICK_LABEL}: text of output ${pick.artifact} picked by ${who?.name ?? pick.participant} ${pickAge(pick.at)} (${pick.at})`, PICK_RULE];
    const { base, context } = await this.selectionTail(tx, p);
    return (await this.textSelection(tx, p, view, row, base, context, [], head)).text.split('\n');
  }

  /**
   * 사람의 지금 선택(개념 화면 선택과 결과물 선택 가운데 있는 것). aic watch 가 깨울 선택을 고를 때 쓴다(rawdev 2026-11-18).
   * 지금 선택은 두 종류를 합쳐 하나라 둘 가운데 하나에만 있다.
   */
  humanCurrentSelection(ctx: RequestContext): Promise<WaitingSelection | null> {
    return this.tx(ctx, (tx) => this.humanCurrentSelectionIn(tx));
  }

  /** humanCurrentSelection 의 몸. 참여자 목록은 한 번만 읽는다(읽은 참여자는 tx 가 기억하므로 이름도 다시 묻지 않는다). */
  private async humanCurrentSelectionIn(tx: DocTx): Promise<WaitingSelection | null> {
    const people = await tx.participants();
    const c = await humanConceptSelection(tx, people);
    if (c) {
      const who = await tx.participant(c.participant);
      return { id: c.id, kind: 'concept' as const, name: who?.name ?? c.participant, where: c.instance, said: c.said, at: c.createdAt, ...pointedAt(c.records), ...sentByOther(c.participant) };
    }
    const s = await this.humanSelection(tx, people);
    if (!s) return null;
    const who = await tx.participant(s.participant);
    return { id: s.id, kind: 'artifact' as const, name: who?.name ?? s.participant, where: s.artifact, said: s.words, at: s.createdAt, ...pointedAt(s.targets), ...sentByOther(s.participant) };
  }

  /**
   * aic watch 의 읽기 한 번(032 22절 1번, 7번). 답의 재료(Reads.readWaiting 과 같다), 열린 옮기기 제안, 사람의 지금 선택을 읽기 전용 저장 작업
   * 하나로 읽는다. 서버 DB 에서는 작업의 잠금과 다른 요청의 차례를 기다리지 않고, 깨운 알림은 commit 뒤에 나가므로 그 commit 뒤의 상태를
   * 읽는다. records 전체는 읽지 않는다(제안의 목적지 이름은 인스턴스 record 만 읽는다).
   */
  readWatch(ctx: RequestContext): Promise<WaitingRead & { proposal: SwitchProposalView | null; selection: WaitingSelection | null }> {
    return this.tx(
      ctx,
      async (tx) => {
        // 선택을 먼저 읽는다. 참여자 목록을 읽어 두면 tx 가 기억하므로 아래의 이름은 다시 묻지 않는다
        const selection = await this.humanCurrentSelectionIn(tx);
        return { ...(await this.reads.waitingIn(tx, ctx.participant)), proposal: await this.engine.openProposalView(tx), selection };
      },
      true,
    );
  }

  /**
   * 선택 읽기 끝의 기준과 다른 참여자의 변경, 알림, 부딪힘. 두 종류의 선택 읽기가 같은 글을 쓴다. 사람의 화면이 중개기에서 받은 데이터로 만든
   * 변경은 요약을 바깥 자료로 감싼다(relay.md 8.2절).
   */
  private async selectionTail(tx: DocTx, p: string) {
      const base = (await tx.latestRevision())!;
      const context = await this.engine.responseContext(tx, p, `h${await tx.lastMergeBaseSeq(p)}`);
      const relays = await relayCauses(tx, context.others_pending.map((x) => x.revision));
      const summaryOf = (x: { revision: string; summary: string }) => {
        const relay = relays.get(x.revision);
        return relay ? relayLine(x.summary, relay) : x.summary;
      };
      const tail = [
        `Base revision ${base}. You can use this response as the base of the next operation.`,
        context.others_pending.length
          ? `Changes by other participants not yet in the shared history: ${context.others_pending.map((x) => `${x.revision} ${summaryOf(x)}`).join(' / ')}`
          : 'Changes by other participants not yet in the shared history: none',
        context.notices.length ? `Notices: ${context.notices.map((n) => `${n.kind} ${n.record}`).join(', ')}` : 'Notices: none',
        context.conflicts.length ? `Conflicts the person must choose: ${context.conflicts.map((c) => `${c.id} (${c.record})`).join(', ')}` : 'Conflicts the person must choose: none',
      ];
      return { base, context, tail };
  }

  /** 글 결과물의 선택 하나를 읽는다. head 를 주면 첫 줄과 말 줄 대신 쓴다(고르기만 한 글). */
  private async textSelection(tx: DocTx, p: string, view: StateView, sel: SelectionRow, base: string, context: Awaited<ReturnType<Engine['responseContext']>>, tail: string[], head?: string[]) {
      const a = (await tx.artifact(sel.artifact))!;
      const g = (await tx.generation(a.generation))!;
      const labels = new Map(a.mapping.map((m) => [m.key, m.label]));
      const alive = sel.targets.filter((k) => view.has(k));
      const deleted = sel.targets.filter((k) => !view.has(k));
      const plugin = this.engine.lazyPlugin(tx);
      const instance = await this.instanceOf(tx, g);
      let concept: string | null = null;
      let candidates: Array<{ id: string; label: string; why: string }> = [];
      let problem: PluginProblem | null = null;
      let older: string | null = null;
      // 바깥 표시(relay.md 8.2절). 그 화면에서 중개기 데이터로 만든 record 다. 지금 개념의 글, 후보와 장면의 이름에 쓴다
      const relay = await screenRelayMarks(tx, view, instance);
      // 지금 개념의 글에 든 표시. 글을 읽지 못하면 비어 있다
      let conceptMarks = new Map<RecordId, RelayMark>();
      if (alive.length > 0) {
        try {
          // 결과물을 만든 인스턴스의 개념으로 읽는다. 낮은 코드로 읽으면 안내를 단다(033 4.3절).
          const read = await this.reads.conceptPlugin(tx, instance);
          older = read.older;
          const snap = pluginSnapshot(view, instance);
          const mine = (await this.engine.history.pendingRevisions(tx, p)).map(toPendingChange);
          const projected = this.engine.runner.call(read.plugin, 'project', [snap, { targets: alive }, pluginPending(mine, instance)]);
          if ('error' in projected) throw new AicError(projected.error, projected.summary);
          // 범위를 좁힌 읽기는 그 범위의 record 의 표시만 본다(read_concept 과 같다). 플러그인이 범위의 record 를 밝히지 않으면 화면 전체다
          const inScope = Array.isArray(projected.records) ? new Set(projected.records) : null;
          conceptMarks = new Map([...relay.marks].filter(([id]) => !inScope || inScope.has(id)));
          concept = conceptMarks.size ? relayWrapped(projected.text) : projected.text;
          candidates = this.engine.runner.call(read.plugin, 'interpretSelection', [snap, { text: sel.text, targets: alive }]).candidates;
        } catch (e) {
          problem = pluginProblem(e);
          if (!problem) throw e;
          concept = null;
          conceptMarks = new Map();
          candidates = [];
        }
      }
      const changed = await this.safeChanges(tx, plugin, view, g);
      const changes = changed.changes;
      problem ??= changed.problem;
      const who = await tx.participant(sel.participant);
      // 바깥 표시가 있는 record 의 이름은 바깥 자료로 감싼다
      const named = (id: string, label: string) => (relay.marks.has(id) ? relayName(label) : label);
      const lines = [
        ...(head ?? [`Selection ${sel.id}${sel.current ? ' (current selection)' : ''}, picked by ${who?.name ?? sel.participant}, output ${a.id} (base shared ${g.commonRev}, end of the maker's history ${g.participantRev}${g.unconfirmed ? ', includes unconfirmed changes' : ''})`]),
        `Picked text: "${sel.text}"`,
        ...(head ? [] : [sel.words ? `Words the person wrote on the screen (${sel.createdAt}): "${sel.words}". Do not copy them again into human_words` : 'Words the person wrote on the screen: none']),
        `Linked scenes: ${sel.targets.map((k) => `${k} ${named(k, labels.get(k) ?? '')}${view.has(k) ? '' : ' (deleted now)'}`).join(', ')}`,
        this.changesText(changes, changed.problem, named),
        candidates.length ? `Candidates: ${candidates.map((c) => `[${named(c.id, c.label)}](${c.id})`).join(', ')} (their names appear in the picked text)` : 'Candidates: none',
        ...(problem ? [`Plugin error ${problem.code}: ${problem.message}. The picked text, words and base are intact; only the current concept, candidates and changes could not be obtained`] : []),
        ...(older ? [older] : []),
        ...relayHeadline(conceptMarks, new Map([...relay.relations].filter(([id]) => conceptMarks.has(id))), RELAY_WRAPPED.concept),
        ...tail,
        '',
        concept
          ? `Current concept (scope of the living scenes ${alive.join(', ')})\n${concept}`
          : alive.length === 0
            ? 'Current concept: all linked scenes were deleted'
            : `Current concept: could not be read because of a plugin error (${problem?.code ?? 'PLUGIN_FAILURE'}). Linked scenes ${alive.join(', ')} were not deleted`,
      ];
      return {
        selection: {
          id: sel.id,
          current: sel.current,
          participant: sel.participant,
          artifact: a.id,
          basis: { common: g.commonRev, participant: g.participantRev },
          position: sel.position,
          text: sel.text,
          words: sel.words ? { text: sel.words, source: 'screen' as const, at: sel.createdAt } : null,
          targets: sel.targets.map((k) => ({ key: k, label: labels.get(k) ?? k, deleted: deleted.includes(k) })),
        },
        changes,
        pluginError: problem,
        candidates,
        concept,
        ...(older ? { incomplete: 'older_plugin' as const } : {}),
        base,
        ...context,
        text: lines.join('\n'),
      };
  }
}
