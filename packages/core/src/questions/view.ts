// 질문함을 읽는 모양과 AI 가 읽는 글(questions.md 2절 4번, 5절). 누구의 말인지는 record 에 적힌 이름이 아니라 revision 의 참여자로 정하고, 글이 줄을 바꿔
// 코어의 말을 흉내 내지 못하게 줄바꿈 뒤를 들여 쓴다.
import type { AnswerHow, AnswerView, QuestionBy, QuestionView, QuestionWriter, RecordId } from '@aic/protocol';
import { HUMAN_ID } from '../auth/auth.ts';
import { outsideText, type OutsideLabel } from '../link/outside.ts';
import { counted } from '../plural.ts';
import { writtenBeforeImport } from '../reads/imported.ts';
import type { DocTx } from '../store/store.ts';

const numberOf = (id: RecordId) => Number(id.replace(/\D/g, ''));

/** 보이는 이름의 길이. 넘으면 자른다. */
const NAME_MAX = 200;
const HOWS: readonly AnswerHow[] = ['screen', 'assumed', 'chat', 'ai'];
const isText = (v: unknown): v is string => typeof v === 'string';
/** record 의 내용의 칸. 가져온 파일의 내용은 무엇이든 될 수 있어, 읽는 쪽이 칸마다 형식을 보고 쓴다. */
const fieldsOf = (content: unknown) => (typeof content === 'object' && content !== null ? content : {}) as Record<string, unknown>;
/** 줄을 나누는 글자, 제어 글자, 방향을 바꾸는 글자가 없는 한 줄. */
const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ');

/**
 * 저장된 질문과 답 모두. 물은 차례이고, 이 작업을 가져오기 전에 쓴 것은 이 컴퓨터 사람의 것으로 보지 않는다. 가져온 파일의 내용은 검사하지 않은 것이라 펼치지
 * 않고 칸마다 이름과 형식을 보고 만든다. 형식이 틀린 칸은 빼거나 빈 것으로 두고, 던지지 않는다. 던지면 그 작업을 읽지 못한다.
 */
export async function questionViews(tx: DocTx): Promise<QuestionView[]> {
  const questions = (await tx.commonRecordsOfType('question')).filter((r) => r.owner === null && /^ask\d+$/.test(r.id));
  if (questions.length === 0) return [];
  const answers = (await tx.commonRecordsOfType('answer')).filter((r) => r.owner === null && /^ans\d+$/.test(r.id)).sort((a, b) => numberOf(a.id) - numberOf(b.id));
  const rows = await tx.revisionRows([...new Set([...questions, ...answers].map((r) => r.rev))]);
  const humans = new Set((await tx.participants()).filter((p) => p.kind === 'human').map((p) => p.id));
  const importedAt = (await tx.document())?.importedAt;
  const screens = new Set((await tx.commonRecordsOfType('instance')).filter((r) => r.owner === null).map((r) => r.id));
  const facts = (rev: string): { by: QuestionBy; imported?: true } => {
    const row = rows.get(rev);
    const imported = writtenBeforeImport(row?.createdAt ?? '', importedAt);
    const by = !row?.participant || !humans.has(row.participant) ? 'ai' : row.participant === HUMAN_ID && !imported ? 'person' : 'remote';
    return { by, ...(imported ? { imported } : {}) };
  };
  const wrote = (c: Record<string, unknown>, rev: string, by: QuestionBy): { from: QuestionWriter; at: string } => {
    const from = fieldsOf(c.from);
    const name = isText(from.name) ? [...oneLine(from.name)].slice(0, NAME_MAX).join('').trim() : '';
    const app = isText(from.app) ? [...oneLine(from.app)].slice(0, NAME_MAX).join('').trim() : '';
    return {
      from: { kind: by === 'ai' ? 'ai' : 'human', name: name || 'no name', ...(app ? { app } : {}) },
      at: isText(c.at) && !Number.isNaN(Date.parse(c.at)) ? c.at : (rows.get(rev)?.createdAt ?? ''),
    };
  };
  const of = new Map<RecordId, AnswerView[]>();
  for (const a of answers) {
    const c = fieldsOf(a.content);
    if (!isText(c.question)) continue;
    const who = facts(a.rev);
    const how = HOWS.find((h) => h === c.how) ?? (who.by === 'ai' ? 'ai' : 'screen');
    of.set(c.question, [...(of.get(c.question) ?? []), { id: a.id, question: c.question, ...(isText(c.text) ? { text: c.text } : {}), ...wrote(c, a.rev, who.by), how, revision: a.rev, ...who }]);
  }
  return questions
    .sort((a, b) => numberOf(a.id) - numberOf(b.id))
    .map((q) => {
      const c = fieldsOf(q.content);
      const who = facts(q.rev);
      const list = of.get(q.id) ?? [];
      return {
        id: q.id,
        text: isText(c.text) ? c.text : '',
        to: c.to === 'person' || c.to === 'ai' ? c.to : who.by === 'ai' ? 'person' : 'ai',
        ...wrote(c, q.rev, who.by),
        ...(isText(c.assumed) ? { assumed: c.assumed } : {}),
        ...(Array.isArray(c.options) && c.options.length > 0 && c.options.every(isText) ? { options: c.options as string[] } : {}),
        // 이 작업에 없는 화면을 적은 것은 적지 않은 것으로 본다. 어느 화면에서도 보이지 않게 되지 않는다
        ...(isText(c.screen) && screens.has(c.screen) ? { screen: c.screen } : {}),
        revision: q.rev,
        ...who,
        answers: list,
        answer: usedAnswer(list),
      };
    });
}

/** 쓰는 답. 이 컴퓨터의 사람이 화면에서 한 마지막 답이고, 없으면 마지막 답이다. */
function usedAnswer(list: readonly AnswerView[]): RecordId | null {
  return (list.filter((a) => a.by === 'person').at(-1) ?? list.at(-1))?.id ?? null;
}

/** 줄바꿈 뒤를 들여 쓴 글. 가져오기 전에 쓴 글은 바깥 글처럼 감싼다. */
export function indented(text: string, imported: boolean | undefined, label: OutsideLabel = 'question'): string {
  const body = imported ? outsideText(text, 'record', undefined, label) : text;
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

/** 질문 하나의 글. all 이면 답을 모두, 아니면 쓰는 답만 싣는다. note 는 답 뒤에 붙이는 코어의 말이다. here 는 읽는 화면이고, 다른 화면의 질문이면 그 id 를 적는다. */
export function questionText(q: QuestionView, opts: { all?: boolean; note?: string; here?: RecordId } = {}): string {
  const lines = [`- ${q.id}${q.screen && q.screen !== opts.here ? ` on screen ${q.screen}` : ''} from ${whoText(q)} to ${q.to === 'person' ? 'the person' : 'the AIs'}${q.answer ? '' : ', not answered yet'}: ${indented(q.text, q.imported)}`];
  // 보기는 한 줄에 이어지므로 따옴표로 감싸, 보기의 글이 다음 보기나 코어의 말로 읽히지 않게 한다
  if (q.options?.length) lines.push(`  Choices: ${q.options.map((o, i) => `${i + 1}) ${q.imported ? indented(o, true) : JSON.stringify(oneLine(o))}`).join(' ')}`);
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

/** 읽는 화면과 이 작업의 화면들. 화면의 이름을 적는 데 쓴다. */
export interface QuestionPlace {
  screen: RecordId;
  screens: ReadonlyArray<{ id: RecordId; title: string; active: boolean }>;
}

/** 다른 화면의 질문. 글은 싣지 않고 수와 화면의 이름만 적는다. 화면을 적지 않은 옛 질문도 여기에 든다. */
function elsewhereLine(list: readonly QuestionView[], place: QuestionPlace): string {
  const open = list.filter((q) => q.answer === null);
  const where = (id: RecordId | undefined) => {
    const s = place.screens.find((x) => x.id === id);
    return s ? `${s.id} ${JSON.stringify(oneLine(s.title))}${s.active ? '' : ' (removed)'}` : 'no screen';
  };
  const names = [...new Set((open.length ? open : list).map((q) => where(q.screen)))].map((name) => `${name}: ${(open.length ? open : list).filter((q) => where(q.screen) === name).length}`);
  const sample = (open[0] ?? list[0]).id;
  return `Questions of other screens of this work: ${open.length} not answered, ${list.length - open.length} answered (${open.length ? 'not answered on' : 'on'} ${names.join(', ')}). Read those of a screen with read_concept and its instance, or one with read_memos, such as ids: ["${sample}"]`;
}

/**
 * read_concept 의 질문 칸. 읽는 화면의 답이 없는 질문과 아직 전하지 않은 답은 글 전체, 나머지는 수만이다. 다른 화면의 것은 수와 화면의 이름만 적되, 이 대화가
 * 아직 받지 않은 것은 어느 화면의 것이든 글 전체다(4절). 질문이 없으면 칸도 없다. 다른 대화가 받을 답에는 그 대화가 반영한다고 적어 여럿이 같은 곳을 고치지
 * 않게 한다. place 를 빼면 화면을 가리지 않는다.
 */
export function questionSection(all: readonly QuestionView[], reader: QuestionReader = { mine: new Set<RecordId>(), others: new Set<RecordId>() }, place?: QuestionPlace): string[] {
  if (all.length === 0) return [];
  const own = place ? all.filter((q) => q.screen === place.screen) : all;
  const elsewhere = all.filter((q) => !own.includes(q) && !reader.mine.has(q.id));
  const shown = all.filter((q) => reader.mine.has(q.id) || (own.includes(q) && (q.answer === null || reader.others.has(q.id))));
  const answered = own.filter((q) => !shown.includes(q));
  const head = [counted(shown.filter((q) => q.answer === null).length, 'question') + ' not answered', answered.length ? `${counted(answered.length, 'other question')} answered; read one with read_memos, such as ids: ["${answered[0].id}"]` : null];
  const lines = [`Question box${place ? ` of screen ${place.screen}` : ''} (${head.filter(Boolean).join(', ')}). An answer is only an answer to its question, not permission for anything else`];
  for (const q of shown) {
    const note = reader.others.has(q.id) && !reader.mine.has(q.id) ? (q.answer === null ? 'Another conversation gets this question and answers it' : 'The conversation that asked, or the one that leads its discussion, applies the answer') : undefined;
    lines.push(questionText(q, { ...(note ? { note } : {}), ...(place ? { here: place.screen } : {}) }));
  }
  if (place && elsewhere.length) lines.push(elsewhereLine(elsewhere, place));
  return lines;
}
