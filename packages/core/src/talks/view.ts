// 토론의 기록을 읽는 모양(turn-taking.md). 가져온 파일의 내용은 무엇이든 될 수 있어 칸마다 형식과 길이를 보고, 틀린 것은 빼고, 던지지 않는다.
import type { RecordId, TalkAside, TalkContent, TalkResult, TalkRow, TalkView, TalkWord, TurnEndReason, TurnOutcome } from '@aic/protocol';
import { writtenBeforeImport } from '../reads/imported.ts';
import type { DocTx } from '../store/store.ts';

export const TALK_WORD_MAX = 2000;
export const TALK_WORDS_MAX = 20;
/** AI 가 옮겨 적은 말과 빼자고 한 것을 모두 더한 길이. 줄바꿈은 들여 쓴 만큼이다. 자르지 않고 차례마다 싣는 글이라, 대화창이 답 하나로 읽을 수 있는 만큼만 받는다. */
export const TALK_WORDS_TOTAL_MAX = 12_000;
export const TALK_ASIDES_MAX = 10;
export const TALK_ASIDE_MAX = 300;
export const TALK_ANSWER_MAX = 3000;
/** 함께 작업에서 확인하지 못한 채 끝낸 것. */
export const TALK_UNCHECKED_MAX = 1000;
const TOPIC_MAX = 200;
/** 화면에 보이지 않는 글자. turns.ts 의 주제와 같다. 줄바꿈은 뺀다. */
export const TALK_HIDDEN = /(?!\n)[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
const ALL_HIDDEN = new RegExp(TALK_HIDDEN, 'gu');

const REASONS: readonly TurnEndReason[] = ['agreed', 'finished', 'stopped', 'no_answer', 'declined', 'work_gone'];
const OUTCOMES: readonly TurnOutcome[] = ['checked', 'open', 'unchanged'];
const numberOf = (id: RecordId) => Number(id.replace(/\D/g, ''));
const fieldsOf = (v: unknown) => (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** 글 하나. 가져온 파일의 글에는 사람이 볼 수 없는 글자가 있을 수 있고, 창에서 고르면 새 토론의 말이 되므로 읽을 때 뺀다. */
function textOf(v: unknown, max: number): string | null {
  const text = typeof v === 'string' ? v.replace(/\r\n?|[\u2028\u2029]/g, '\n').replaceAll('\t', ' ').replace(ALL_HIDDEN, '') : '';
  return text.trim() === '' ? null : [...text].slice(0, max).join('');
}
const some = <T>(v: T | null): T[] => (v === null ? [] : [v]);

function wordOf(v: unknown, imported: boolean): TalkWord | null {
  const w = fieldsOf(v);
  const text = textOf(w.text, TALK_WORD_MAX);
  // 가져온 파일의 "사람이 썼다" 는 믿지 않는다
  return text === null ? null : { text, by: imported || w.by === 'import' ? 'import' : w.by === 'person' ? 'person' : 'ai' };
}

function asidesOf(v: unknown, max: number): TalkAside[] {
  return listOf(v)
    .slice(0, max)
    .flatMap((x) => {
      const a = fieldsOf(x);
      const what = textOf(a.what, TALK_ASIDE_MAX);
      const why = textOf(a.why, TALK_ASIDE_MAX);
      return what === null || why === null ? [] : [{ what, why, ...(a.cover === true ? { cover: true as const } : {}) }];
    });
}

function resultOf(v: unknown): TalkResult | null {
  const r = fieldsOf(v);
  const answer = textOf(r.answer, TALK_ANSWER_MAX);
  if (answer === null) return null;
  const aside = asidesOf(r.aside, TALK_ASIDES_MAX);
  const unchecked = textOf(r.unchecked, TALK_UNCHECKED_MAX);
  return { answer, ...(aside.length ? { aside } : {}), ...(unchecked === null ? {} : { unchecked }) };
}

/** 함께 작업이었는가와 그 끝. 하나라도 틀렸으면 토론으로 읽는다. */
function madeOf(v: unknown): TalkContent['made'] | null {
  const { changes, outcome } = fieldsOf(v);
  const known = OUTCOMES.find((x) => x === outcome);
  return known && Number.isSafeInteger(changes) && (changes as number) >= 0 ? { changes: changes as number, outcome: known } : null;
}

/** 이 작업의 토론의 기록 모두. 끝난 차례다. 처음 말씀이나 토론의 id 를 읽지 못하는 것은 이을 수 없어 뺀다. */
export async function talkViews(tx: DocTx): Promise<TalkView[]> {
  const records = (await tx.commonRecordsOfType('talk')).filter((r) => r.owner === null && /^talk\d+$/.test(r.id));
  if (records.length === 0) return [];
  const rows = await tx.revisionRows([...new Set(records.map((r) => r.rev))]);
  const importedAt = (await tx.document())?.importedAt;
  return records
    .sort((a, b) => numberOf(a.id) - numberOf(b.id))
    .flatMap((r): TalkView[] => {
      const c = fieldsOf(r.content);
      const written = rows.get(r.rev)?.createdAt ?? '';
      const imported = writtenBeforeImport(written, importedAt);
      const first = wordOf(c.first, imported);
      const exchange = textOf(c.exchange, 100);
      if (!first || exchange === null) return [];
      const at = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : written);
      const result = resultOf(c.result);
      const made = madeOf(c.made);
      return [
        {
          id: r.id,
          revision: r.rev,
          ...(imported ? { imported } : {}),
          exchange,
          topic: textOf(c.topic, TOPIC_MAX) ?? '',
          screen: textOf(c.screen, 100),
          ...(typeof c.after === 'string' && /^talk\d+$/.test(c.after) ? { after: c.after } : {}),
          first,
          // 사람이 창에서 덧붙인 말 하나까지, 되살린 것은 앞 토론에서 미뤄 둔 것까지 든다
          words: listOf(c.words).slice(0, TALK_WORDS_MAX + 1).flatMap((w) => some(wordOf(w, imported))),
          leavesOut: asidesOf(c.leavesOut, TALK_ASIDES_MAX * 2),
          ended: REASONS.find((x) => x === c.ended) ?? null,
          ...(result ? { result } : {}),
          ...(made ? { made } : {}),
          ...(c.unrecorded === true ? { unrecorded: true as const } : {}),
          startedAt: at(c.startedAt),
          endedAt: at(c.endedAt),
        },
      ];
    });
}

/** 그 기록부터 거슬러 이어진 기록들. 자기가 처음이다. 고리가 된 파일에서도 끝난다. */
export function chainOf(talks: readonly TalkView[], id: RecordId | null | undefined): TalkView[] {
  const out: TalkView[] = [];
  for (let at = talks.find((t) => t.id === id); at && !out.includes(at); ) {
    const { after } = at;
    out.push(at);
    at = talks.find((t) => t.id === after);
  }
  return out;
}

/** 화면의 창이 보는 줄들. 새것이 앞이다. */
export function talkRows(talks: readonly TalkView[]): TalkRow[] {
  return [...talks].reverse().map((t) => {
    const chain = chainOf(talks, t.id);
    return { ...t, chain: chain.map((x) => x.id), resultOf: chain.find((x) => x.result)?.id ?? null };
  });
}
