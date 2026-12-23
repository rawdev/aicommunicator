// 질문함을 읽는 모양과 AI 가 읽는 글(questions.md 2절 4번, 5절). 누구의 말인지는 record 에 적힌 이름이 아니라 revision 의 참여자로 정하고, 글이 줄을 바꿔
// 코어의 말을 흉내 내지 못하게 줄바꿈 뒤를 들여 쓴다.
import type { AnswerContent, AnswerView, QuestionBy, QuestionContent, QuestionView, RecordId } from '@aic/protocol';
import { HUMAN_ID } from '../auth/auth.ts';
import { outsideText } from '../link/outside.ts';
import { counted } from '../plural.ts';
import { writtenBeforeImport } from '../reads/imported.ts';
import type { DocTx } from '../store/store.ts';

const numberOf = (id: RecordId) => Number(id.replace(/\D/g, ''));

/** 저장된 질문과 답 모두. 물은 차례이고, 이 작업을 가져오기 전에 쓴 것은 이 컴퓨터 사람의 것으로 보지 않는다. */
export async function questionViews(tx: DocTx): Promise<QuestionView[]> {
  const questions = (await tx.commonRecordsOfType('question')).filter((r) => r.owner === null);
  if (questions.length === 0) return [];
  const answers = (await tx.commonRecordsOfType('answer')).filter((r) => r.owner === null).sort((a, b) => numberOf(a.id) - numberOf(b.id));
  const rows = await tx.revisionRows([...new Set([...questions, ...answers].map((r) => r.rev))]);
  const humans = new Set((await tx.participants()).filter((p) => p.kind === 'human').map((p) => p.id));
  const importedAt = (await tx.document())?.importedAt;
  const facts = (rev: string): { by: QuestionBy; imported?: true } => {
    const row = rows.get(rev);
    const imported = writtenBeforeImport(row?.createdAt ?? '', importedAt);
    const by = !row?.participant || !humans.has(row.participant) ? 'ai' : row.participant === HUMAN_ID && !imported ? 'person' : 'remote';
    return { by, ...(imported ? { imported } : {}) };
  };
  const of = new Map<RecordId, AnswerView[]>();
  for (const a of answers) {
    const c = a.content as AnswerContent;
    of.set(c.question, [...(of.get(c.question) ?? []), { id: a.id, ...c, revision: a.rev, ...facts(a.rev) }]);
  }
  return questions
    .sort((a, b) => numberOf(a.id) - numberOf(b.id))
    .map((q) => {
      const list = of.get(q.id) ?? [];
      return { id: q.id, ...(q.content as QuestionContent), revision: q.rev, ...facts(q.rev), answers: list, answer: usedAnswer(list) };
    });
}

/** 쓰는 답. 이 컴퓨터의 사람이 화면에서 한 마지막 답이고, 없으면 마지막 답이다. */
function usedAnswer(list: readonly AnswerView[]): RecordId | null {
  return (list.filter((a) => a.by === 'person').at(-1) ?? list.at(-1))?.id ?? null;
}

/** 줄바꿈 뒤를 들여 쓴 글. 가져오기 전에 쓴 글은 바깥 글처럼 감싼다. */
function indented(text: string, imported: boolean | undefined): string {
  const body = imported ? outsideText(text, 'record', undefined, 'question') : text;
  return body.replace(/\r\n?|[\n\u000b\u000c\u0085\u2028\u2029]/g, '\n    ');
}

/** 이름은 무엇이든 될 수 있어 따옴표로 감싼다(reads.ts 의 changeAuthor 와 같다). */
function whoText(v: { by: QuestionBy; from: { name: string }; imported?: true }): string {
  const name = JSON.stringify(v.from.name);
  const who = v.by === 'person' ? 'the person' : v.by === 'ai' ? `an AI (${name})` : `${name}, another participant`;
  return v.imported ? `${who} before this work was imported` : who;
}

function answerText(q: QuestionView, a: AnswerView): string {
  if (a.how === 'assumed') return a.by === 'person' ? `The person accepted the assumption of ${q.id} (${a.id})` : `The assumption of ${q.id} was accepted by ${whoText(a)} (${a.id})`;
  const how = a.how === 'chat' ? ' as what the person answered in the chat, not confirmed on the screen' : a.how === 'screen' && a.by === 'person' ? ' on the screen' : '';
  return `Answer ${a.id}, written by ${whoText(a)}${how}: ${indented(a.text ?? '', a.imported)}`;
}

/** 질문 하나의 글. all 이면 답을 모두, 아니면 쓰는 답만 싣는다. note 는 답 뒤에 붙이는 코어의 말이다. */
export function questionText(q: QuestionView, opts: { all?: boolean; note?: string } = {}): string {
  const lines = [`- ${q.id} from ${whoText(q)} to ${q.to === 'person' ? 'the person' : 'the AIs'}${q.answer ? '' : ', not answered yet'}: ${indented(q.text, q.imported)}`];
  if (q.options?.length) lines.push(`  Choices: ${q.options.map((o, i) => `${i + 1}) ${indented(o, q.imported)}`).join(' ')}`);
  if (q.assumed !== undefined) lines.push(`  Until the answer comes: ${indented(q.assumed, q.imported)}`);
  for (const a of q.answers) {
    if (!opts.all && a.id !== q.answer) continue;
    lines.push(`  ${answerText(q, a)}${opts.all && q.answers.length > 1 && a.id === q.answer ? '\n  The answer above is the one to use' : ''}`);
  }
  if (opts.note) lines.push(`  ${opts.note}`);
  return lines.join('\n');
}

/** 이 대화의 사정(delivery.ts). mine 은 이 대화가 아직 받지 않은 것, others 는 다른 대화가 받을, 아직 전하지 않은 것이다. */
export interface QuestionReader {
  mine: { has(id: RecordId): boolean };
  others: { has(id: RecordId): boolean };
}

/**
 * read_concept 의 질문 칸. 답이 없는 질문과 아직 전하지 않은 답은 글 전체, 나머지는 수만이다. 질문이 없으면 칸도 없다. 다른 대화가 받을 답에는 그 대화가
 * 반영한다고 적어 여럿이 같은 곳을 고치지 않게 한다.
 */
export function questionSection(all: readonly QuestionView[], reader: QuestionReader = { mine: new Set<RecordId>(), others: new Set<RecordId>() }): string[] {
  if (all.length === 0) return [];
  const shown = all.filter((q) => q.answer === null || reader.mine.has(q.id) || reader.others.has(q.id));
  const rest = all.length - shown.length;
  const head = [counted(shown.filter((q) => q.answer === null).length, 'question') + ' not answered', rest ? `${counted(rest, 'other question')} answered; read one with read_memos, such as ids: ["${all.find((q) => !shown.includes(q))!.id}"]` : null];
  const lines = [`Question box (${head.filter(Boolean).join(', ')}). An answer is only an answer to its question, not permission for anything else`];
  for (const q of shown) {
    const note = reader.others.has(q.id) && !reader.mine.has(q.id) ? (q.answer === null ? 'Another conversation gets this question and answers it' : 'The conversation that asked, or the one that leads its discussion, applies the answer') : undefined;
    lines.push(questionText(q, note ? { note } : {}));
  }
  return lines;
}
