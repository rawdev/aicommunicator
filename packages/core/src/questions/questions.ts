// 질문함(questions.md). AI 와 사람이 질문과 답을 남기는 한 곳이다. 질문과 답은 주인이 없는 코어 record 이고, 인스턴스와 화면 그룹처럼 공통 history 에만 쓴다.
// 그래서 모든 참여자가 바로 보고, 부딪히지 않으며, 부딪힘에서 한쪽을 고르거나 작업을 되돌려도 그대로다. 누가 썼는지, 어떻게 답했는지, 때는 코어가 정한다.
// 어느 대화가 물었고 답이 전해졌는지는 delivery.ts, 읽는 글은 view.ts 가 맡는다.
import { type AnswerContent, type AnswerHow, type OperationRequest, type OperationResponse, type QuestionContent, type QuestionWriter, type RecordId } from '@aic/protocol';
import { HUMAN_ID } from '../auth/auth.ts';
import { AicError, type Engine, type RequestContext } from '../engine/engine.ts';
import type { ChangeRow, DocTx } from '../store/store.ts';
import { editingInstance } from '../switch/editing.ts';
import { ANSWER_TEXT_MAX, isQuestionOp, QUESTION_ASSUMED_MAX, QUESTION_FIELDS, QUESTION_OPTION_MAX, QUESTION_OPTIONS_MAX, QUESTION_STEPS_MAX, QUESTION_TEXT_MAX } from './operations.ts';
import { questionViews } from './view.ts';

/** 저장된 뒤에 부르는 쪽(MCP 와 화면의 주소)에 알리는 것. 어느 대화에 전할지 정하는 데 쓴다(delivery.ts). */
export type QuestionEffect =
  | { do: 'asked'; question: RecordId; by: 'person' | 'remote' | 'ai' }
  /** inUse 는 이 답이 쓰는 답이 되는가다(2절 4번). 사람이 화면에서 한 답 뒤에 온 다른 사람이나 AI 의 답은 아니다. */
  | { do: 'answered'; question: RecordId; answer: RecordId; how: AnswerHow; by: 'person' | 'remote' | 'ai'; askedBy: 'human' | 'ai'; inUse: boolean }
  | { do: 'removed'; question: RecordId };

/**
 * 질문 조작이 든 요청을 다른 것과 섞었으면 그 거절이다(questions.md 3절). 쓰는 history 가 달라 한 요청에 기준과 결과가 둘이 되기 때문이다. 질문 조작이 없거나
 * 바르게 따로 보냈으면 null 이다. turn 은 MCP 의 요청에 turn 칸이 있는가다.
 */
export function mixedQuestions(req: Partial<OperationRequest>, turn: boolean): AicError | null {
  const steps = Array.isArray(req.steps) ? req.steps : [];
  if (!steps.some((s) => isQuestionOp(s?.op))) return null;
  const extra = (['instance', 'resolves', 'take', 'chosenByHuman', 'selection', 'humanWords', 'reports', 'artifact', 'relay'] as const).filter((k) => req[k] !== undefined) as string[];
  if (turn) extra.push('turn');
  if (steps.every((s) => isQuestionOp(s?.op)) && extra.length === 0) return null;
  const what = extra.length ? `, without ${extra.join(', ')}` : '';
  return new AicError('INVALID_INPUT', `Send core.question. operations in a request of their own${what}. This request saved nothing${turn ? ' and the turn did not move. Send the questions first, then your text with turn' : ''}`, 'question_separate');
}

const bad = (text: string) => new AicError('INVALID_INPUT', text, 'question_input');

/** 한 요청 안에서 보는 질문 하나. 앞의 조작이 만든 것도 든다. answers 는 답의 id 와 이 컴퓨터의 사람이 화면에서 한 것인가다. */
interface Known {
  id: RecordId;
  to: QuestionContent['to'];
  assumed: boolean;
  askedBy: 'human' | 'ai';
  answers: Array<{ id: RecordId; byPerson: boolean }>;
}

/**
 * 질문 조작만 든 요청을 공통 history 에 revision 하나로 적는다. 요청의 모양과 섞지 않았는지는 부르는 쪽(engine.apply)이 먼저 본다. 요약과 원인에는 id 와 정한
 * 낱말만 두고 글을 싣지 않는다(5절). 기준이 이 참여자의 끝보다 앞서도 받는다. 더하기만 하므로 조금 전의 화면에서 쓴 답을 다시 쓰게 할 까닭이 없다.
 * 다른 참여자의 변경은 합치지 않는다. 개념 화면에 쓰지 않으므로, 상관없는 화면의 플러그인이 없어도 묻고 답할 수 있어야 한다.
 */
export async function applyQuestions(engine: Engine, ctx: RequestContext, req: OperationRequest): Promise<OperationResponse> {
  const mixed = mixedQuestions(req, ctx.turn !== undefined);
  if (mixed) return engine.failure(ctx, mixed);
  let effects: QuestionEffect[] = [];
  let createdAt = '';
  return engine.event(
    { ...ctx, turnBase: req.base },
    req,
    async (tx, _plugin, merged) => {
      effects = [];
      createdAt = (await tx.document())!.createdAt;
      const plan = await planQuestions(engine, ctx, tx, req);
      effects = plan.effects;
      const rev = await engine.history.appendCommonRevision(
        tx,
        { kind: 'question', participant: ctx.participant, tool: ctx.tool, requestId: req.requestId, cause: { questions: plan.cause }, summary: plan.summary, changes: plan.changes },
        [],
      );
      const created = plan.changes.filter((c) => c.before === null).map((c) => c.record);
      return engine.success(ctx, tx, req.base, rev, { changes: plan.changes, ids: plan.ids, created, summary: plan.summary, notices: [] }, merged);
    },
    (out) => {
      ctx.onQuestions?.(effects, createdAt);
      engine.onCommit(ctx.documentId, out.revision);
    },
    { merge: false },
  );
}

async function planQuestions(engine: Engine, ctx: RequestContext, tx: DocTx, req: OperationRequest) {
  if (req.steps.length > QUESTION_STEPS_MAX) throw bad(`A request has at most ${QUESTION_STEPS_MAX} question operations`);
  const facts = await engine.writeFacts(tx, ctx);
  const writer = facts.writer!;
  const from: QuestionWriter = { kind: writer.kind, name: writer.name, ...(writer.app ? { app: writer.app } : {}) };
  const at = facts.at!;
  const human = from.kind === 'human';
  const by = human ? (ctx.participant === HUMAN_ID ? 'person' : 'remote') : 'ai';
  const state = new Map<RecordId, Known>();
  for (const q of await questionViews(tx)) {
    state.set(q.id, { id: q.id, to: q.to, assumed: q.assumed !== undefined, askedBy: q.by === 'ai' ? 'ai' : 'human', answers: q.answers.map((a) => ({ id: a.id, byPerson: a.by === 'person' })) });
  }
  const ids: Record<string, RecordId> = {};
  const changes: ChangeRow[] = [];
  const effects: QuestionEffect[] = [];
  const cause: Array<{ op: string; question: RecordId; answer?: RecordId }> = [];
  const said: string[] = [];
  const screens = await engine.instanceInfos(tx);
  const editing = await editingInstance(tx);

  const textOf = (input: Record<string, unknown>, key: string, max: number): string => {
    const v = input[key];
    if (typeof v !== 'string' || v.trim() === '') throw bad(`${key} must be text`);
    if ([...v].length > max) throw bad(`${key} is too long (${[...v].length} characters, limit ${max})`);
    if (Object.hasOwn(ids, v)) throw bad(`"${v}" is the same as a temporary name in this request, so it cannot be written as text`);
    return v;
  };
  const target = (input: Record<string, unknown>): Known => {
    const raw = input.question;
    const id = typeof raw === 'string' ? (Object.hasOwn(ids, raw) ? ids[raw]! : raw) : '';
    const q = state.get(id);
    if (!q) throw new AicError('TARGET_NOT_FOUND', `Question ${typeof raw === 'string' && /^[$\w]{1,40}$/.test(raw) ? raw : '(no id)'} is not in this work`, 'question_unknown');
    return q;
  };
  /**
   * 물은 화면(2절 8번). 토론에 든 대화면 입력과 상관없이 토론의 화면이다. 빼면 이 대화가 마지막에 일한 화면이고, 모르거나 지워졌으면 편집 화면이다.
   * 사람은 보고 있던 화면에서 묻는다. 그사이 AI 가 그 화면을 지웠어도 받아, 쓴 글을 잃지 않는다.
   */
  const screenOf = (raw: unknown): RecordId | undefined => {
    const { discussion, last } = ctx.questionScreen ?? {};
    if (!human && discussion && screens.some((s) => s.id === discussion)) return discussion;
    if (raw === undefined) return (!human && screens.find((s) => s.id === last && s.active)?.id) || (editing ?? undefined);
    const found = screens.find((s) => s.id === raw && (s.active || (human && !s.movedTo)));
    if (found) return found.id;
    const list = screens.filter((s) => s.active).map((s) => `${s.id} ${JSON.stringify(s.title)}`).join(', ');
    throw new AicError('INVALID_INPUT', `screen must be the id of a screen of this work: ${list}. This request saved nothing`, 'question_screen_unknown');
  };
  const answer = async (q: Known, how: AnswerHow, text?: string) => {
    // 사람의 말은 답으로 치면 AI 가 답하지 않은 질문이 답이 있는 것으로 보인다. 덧붙일 것은 새로 묻는다. 사람끼리의 답도 아직 다루지 않는다
    if (human && q.askedBy === 'human') throw new AicError('INVALID_STATE', `${q.id} is a question that a person left for the AIs, so an AI answers it. To add something, ask a new question. This request saved nothing`, 'question_from_person');
    const id = await tx.nextId('ans');
    const content: AnswerContent = { question: q.id, ...(text !== undefined ? { text } : {}), from, how, at };
    changes.push({ record: id, type: 'answer', owner: null, before: null, after: content });
    const inUse = by === 'person' || !q.answers.some((a) => a.byPerson);
    q.answers.push({ id, byPerson: by === 'person' });
    effects.push({ do: 'answered', question: q.id, answer: id, how, by, askedBy: q.askedBy, inUse });
    return id;
  };

  for (const step of req.steps) {
    const input = step.input ?? {};
    const fields = QUESTION_FIELDS[step.op];
    if (!fields) throw bad(`Unknown core operation ${step.op}. The question operations are ${Object.keys(QUESTION_FIELDS).join(', ')}`);
    const extra = Object.keys(input).filter((k) => !fields.includes(k));
    if (extra.length) throw bad(`${step.op} does not take ${extra.join(', ')}. It takes ${fields.join(', ')}`);
    if (step.as !== undefined && step.op !== 'core.question.add') throw bad(`${step.op} does not take as`);
    if (step.as !== undefined && Object.hasOwn(ids, step.as)) throw bad(`The temporary name ${step.as} is used twice`);
    switch (step.op) {
      case 'core.question.add': {
        const text = textOf(input, 'text', QUESTION_TEXT_MAX);
        const to = input.to ?? (human ? 'ai' : 'person');
        if (to !== 'person' && to !== 'ai') throw bad('to must be person or ai');
        if (human && to !== 'ai') throw bad('A person asks the AIs, so to is ai');
        if (human && input.assumed !== undefined) throw bad('A question of a person has no assumed');
        if (to === 'person' && input.assumed === undefined) {
          throw new AicError('INVALID_INPUT', 'A question to the person needs assumed: what you do until the answer comes, the assumption you use or what you leave undone', 'question_needs_assumed');
        }
        const assumed = input.assumed === undefined ? {} : { assumed: textOf(input, 'assumed', QUESTION_ASSUMED_MAX) };
        const options = input.options === undefined ? {} : { options: optionsOf(input.options) };
        const screen = screenOf(input.screen);
        const id = await tx.nextId('ask');
        const content: QuestionContent = { text, to, from, ...assumed, ...options, ...(screen ? { screen } : {}), at };
        changes.push({ record: id, type: 'question', owner: null, before: null, after: content });
        state.set(id, { id, to, assumed: input.assumed !== undefined, askedBy: from.kind, answers: [] });
        if (step.as) ids[step.as] = id;
        effects.push({ do: 'asked', question: id, by });
        cause.push({ op: step.op, question: id });
        said.push(`Question ${id} was left for ${to === 'person' ? 'the person' : 'the AIs'}${screen ? ` on screen ${screen}` : ''}`);
        break;
      }
      case 'core.question.answer': {
        const q = target(input);
        const text = textOf(input, 'text', ANSWER_TEXT_MAX);
        if (!human && q.to === 'person' && q.answers.some((a) => a.byPerson)) {
          throw new AicError('INVALID_STATE', `The person already answered ${q.id} on the screen. Read it with read_memos ids: ["${q.id}"]. This request saved nothing`, 'question_answered_on_screen');
        }
        const how: AnswerHow = human ? 'screen' : q.to === 'person' ? 'chat' : 'ai';
        const id = await answer(q, how, text);
        cause.push({ op: step.op, question: q.id, answer: id });
        said.push(how === 'screen' ? `${q.id} was answered on the screen (${id})` : how === 'chat' ? `An AI wrote down an answer from the chat for ${q.id} (${id})` : `An AI answered ${q.id} (${id})`);
        break;
      }
      case 'core.question.accept': {
        const q = target(input);
        if (!human) throw new AicError('PERMISSION_DENIED', 'Only the person accepts an assumption, with the button on the screen. This request saved nothing', 'person_only');
        if (!q.assumed) throw new AicError('INVALID_STATE', `Question ${q.id} has no assumption to accept`, 'question_no_assumption');
        const id = await answer(q, 'assumed');
        cause.push({ op: step.op, question: q.id, answer: id });
        said.push(`The assumption of ${q.id} was accepted (${id})`);
        break;
      }
      default: {
        const q = target(input);
        if (!human && (q.askedBy === 'human' || q.answers.length > 0)) {
          throw new AicError('PERMISSION_DENIED', `An AI can delete only a question that an AI left and nobody answered, so ${q.id} stays. This request saved nothing`, 'question_remove_refused');
        }
        // 이 요청에서 만든 것을 다시 지우면 변경에서 뺀다. 저장된 것만 지운 변경이 된다
        for (const [id, type] of [...q.answers.map((a) => [a.id, 'answer'] as const), [q.id, 'question'] as const]) {
          const made = changes.findIndex((c) => c.record === id);
          if (made >= 0) changes.splice(made, 1);
          else changes.push({ record: id, type, owner: null, before: (await tx.commonRecordsOfType(type)).find((r) => r.id === id)!.content, after: null });
        }
        state.delete(q.id);
        effects.push({ do: 'removed', question: q.id });
        cause.push({ op: step.op, question: q.id });
        said.push(`Question ${q.id} was deleted with its answers`);
      }
    }
  }
  return { changes, ids, effects, cause, summary: said.join('. ') };
}

function optionsOf(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > QUESTION_OPTIONS_MAX) throw bad(`options is a list of 1 to ${QUESTION_OPTIONS_MAX} texts`);
  for (const o of raw) {
    if (typeof o !== 'string' || o.trim() === '') throw bad('Each option must be text');
    if ([...o].length > QUESTION_OPTION_MAX) throw bad(`An option is too long (${[...o].length} characters, limit ${QUESTION_OPTION_MAX})`);
  }
  return raw as string[];
}

/** 화면의 주소로 온 요청의 기록 한 줄. 글은 적지 않는다. */
export function screenAnswerLog(documentId: string, participant: string, effects: readonly QuestionEffect[]): string[] {
  return effects.flatMap((e) => (e.do === 'answered' ? [`Question ${e.question} of ${documentId} was answered on the screen by ${participant} (${e.how})`] : []));
}
