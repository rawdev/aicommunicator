// 토론이 다음 토론에 전하는 맥락(turn-taking.md). AI 가 아니라 AIC 가 사람의 말을 전한다. 처음 말씀이 곧 목적이고, AI 가 따로 쓴 목적은 두지 않는다.
// 요청과 창에서 온 것을 검사해 토론의 초안을 만들고, 끝난 토론을 공통 history 에 한 번 적는다. 언제 적는지는 turns.ts 가 정한다.
import type { TalkAside, TalkChoice, TalkContent, TalkResult, TalkView, TalkWord, TurnRequest, TurnSettings, TurnTalkView } from '@aic/protocol';
import { AI_ID } from '../auth/auth.ts';
import { AicError, type Engine } from '../engine/engine.ts';
import { TURN_REFUSALS } from '../turns/text.ts';
import { talkLines } from './text.ts';
import { chainOf, TALK_ANSWER_MAX, TALK_ASIDE_MAX, TALK_ASIDES_MAX, TALK_HIDDEN, TALK_UNCHECKED_MAX, TALK_WORD_MAX, TALK_WORDS_MAX, TALK_WORDS_TOTAL_MAX, talkViews } from './view.ts';

const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);
const invalid = (text: string, reason?: string) => new AicError('INVALID_INPUT', text, reason);

/** 줄바꿈과 탭을 한 가지로 모은 글. */
const tidy = (raw: string) => raw.replace(/\r\n?/g, '\n').replaceAll('\t', ' ').trim();

/** 글 하나의 검사. 사람의 말로 여러 AI 에게 가므로 화면에 보이지 않는 글자를 받지 않는다. 탭은 빈칸으로 둔다. */
export function plain(raw: unknown, max: number, what: string): string {
  if (typeof raw !== 'string') throw invalid(`${what} is text`);
  const text = tidy(raw);
  if (!text) throw invalid(`${what} is empty. This request changed nothing`);
  if ([...text].length > max) throw invalid(`${what} is too long (${[...text].length} characters, limit ${max}). This request changed nothing`);
  if (TALK_HIDDEN.test(text)) throw invalid(`${what} has control characters or characters that cannot be seen, such as emoji joiners. Leave those characters out and send it again. This request changed nothing`);
  return text;
}

function asides(raw: ReadonlyArray<{ what: string; why: string }>, what: string): TalkAside[] {
  if (raw.length > TALK_ASIDES_MAX) throw invalid(`${what} has at most ${TALK_ASIDES_MAX} items. This request changed nothing`);
  return raw.map((x) => ({ what: plain(x?.what, TALK_ASIDE_MAX, `${what} what`), why: plain(x?.why, TALK_ASIDE_MAX, `${what} why`) }));
}

/** 처음 말씀과 이번 토론의 말로 가른다. 이어 가면 처음 말씀은 앞 토론의 것이고, 새로 시작하면 첫 말이다. */
function drafted(after: TalkView | null, all: TalkWord[], leavesOut: TalkAside[]): TurnTalkView {
  if (after) return { after: after.id, first: { ...after.first }, words: all.filter((w) => w.text !== after.first.text), leavesOut };
  return { after: null, first: all[0], words: all.slice(1), leavesOut };
}

/** 가져온 기록은 AI 가 고르지 못한다. 사람이 창에서만 고른다. */
const ownTalks = (talks: readonly TalkView[]) => talks.filter((t) => !t.imported);

/** ask 에 빠진 맥락의 칸. 팀의 거절이 모자란 것을 한 번에 적는 데 쓴다. */
export function talkGaps(turn: TurnSettings, talks: readonly TalkView[]): string[] {
  const own = ownTalks(talks);
  const known = turn.after === 'new' || own.some((t) => t.id === turn.after) || (turn.after === undefined && !own.length);
  return [...(known ? [] : [TURN_REFUSALS.gapAfter(talkLines(own.slice(-3).reverse()))]), ...(turn.words?.length ? [] : [TURN_REFUSALS.gapWords])];
}

/** 요청의 칸으로 만든 초안. 글을 저장하기 전에 부르고, 모자라면 온전한 모양을 적어 거절한다. */
export function askedTalk(turn: TurnSettings, talks: readonly TalkView[]): TurnTalkView {
  const own = ownTalks(talks);
  const after = own.find((t) => t.id === turn.after) ?? null;
  if (!after && turn.after !== 'new' && (turn.after !== undefined || own.length > 0)) throw refuse('turn_needs_after', TURN_REFUSALS.needsAfter(talkLines(own.slice(-3).reverse())));
  if (!turn.words?.length) throw refuse('turn_needs_words', TURN_REFUSALS.needsWords);
  if (turn.words.length > TALK_WORDS_MAX) throw invalid(`words has at most ${TALK_WORDS_MAX} sayings. Keep the first one and those that still count. This request changed nothing`);
  const all = turn.words.map((w): TalkWord => ({ text: plain(w, TALK_WORD_MAX, 'Each of words'), by: 'ai' }));
  const leavesOut = asides(turn.leavesOut ?? [], 'leaves_out');
  // 읽을 때 줄바꿈마다 네 칸을 들여 쓴다
  const total = [...all.map((w) => w.text), ...leavesOut.flatMap((x) => [x.what, x.why])].reduce((n, x) => n + [...x].length + 4 * (x.split('\n').length - 1), 0);
  if (total > TALK_WORDS_TOTAL_MAX) throw invalid(`words and leaves_out have ${total} characters together (a line break counts as 5), limit ${TALK_WORDS_TOTAL_MAX}. Leave out material your user only pasted, such as logs, and write [pasted text left out] there. This request changed nothing`);
  return drafted(after, all, leavesOut);
}

/** 고치는 요청(change)이 바꾼 초안. 말은 앞의 것 뒤에 더하고, 합친 것 전체를 처음 요청과 같이 검사한다. 이미 있는 말은 다시 더하지 않는다. */
export function changedTalk(turn: TurnSettings, old: TurnTalkView, talks: readonly TalkView[]): TurnTalkView {
  if (turn.after === undefined && !turn.words && !turn.leavesOut) return old;
  const { unrecorded: _, ...talk } = old;
  const had = [...(talk.after === null ? [talk.first] : []), ...talk.words].map((w) => w.text);
  const after = turn.after ?? talk.after ?? 'new';
  const words = [...had, ...(turn.words ?? []).filter((w) => !had.includes(tidy(w)))];
  // 이어 가는 토론은 이번에 한 말이 하나도 없을 수 있다. 처음 말씀은 앞 토론의 것이라 넣어도 더해지지 않는다
  if (!words.length && after === talk.after) words.push(talk.first.text);
  return askedTalk({ after, words, leavesOut: turn.leavesOut ?? talk.leavesOut }, talks);
}

/** finish 의 result. 저장하기 전에 부른다. */
export function talkResult(raw: Extract<TurnRequest, { do: 'finish' }>['result']): TalkResult {
  if (!raw) throw refuse('turn_needs_result', TURN_REFUSALS.needsResult);
  const aside = asides(raw.aside ?? [], 'aside');
  return { answer: plain(raw.answer, TALK_ANSWER_MAX, 'answer'), ...(aside.length ? { aside } : {}), ...(raw.unchecked === undefined ? {} : { unchecked: plain(raw.unchecked, TALK_UNCHECKED_MAX, 'unchecked') }) };
}

/** POST turns 의 talk 칸의 모양. 없으면 undefined 다. 무엇을 고를 수 있는지는 chosenTalk 가 본다. */
export function talkChoice(raw: unknown): TalkChoice | undefined {
  if (raw === undefined) return undefined;
  const c = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const numbers = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0));
  if (typeof c.after !== 'string' || !(c.more === undefined || typeof c.more === 'string') || ![c.removed, c.cover, c.coverAside].every(numbers)) {
    throw invalid('talk is { after, removed?, more?, cover?, coverAside? }. after is "new" or the id of a discussion record');
  }
  return raw as TalkChoice;
}

/** 사람이 창에서 정한 초안. draft 는 AI 가 요청한 것이고, 사람이 바로 시작하는 토론이면 null 이다. */
export function chosenTalk(choice: TalkChoice, draft: TurnTalkView | null, talks: readonly TalkView[]): TurnTalkView {
  const after = choice.after === 'new' ? null : talks.find((t) => t.id === choice.after);
  if (after === undefined) throw new AicError('TARGET_NOT_FOUND', 'The chosen discussion record is not in this work. Nothing was started', 'turn_talk_unknown');
  const asked = draft ? (draft.after === null ? [draft.first, ...draft.words] : draft.words) : [];
  const aside = chainOf(talks, after?.id).find((t) => t.result)?.result?.aside ?? [];
  const inside = (list: number[] | undefined, n: number) => (list ?? []).every((i) => i < n);
  if (!inside(choice.removed, asked.length) || !inside(choice.cover, draft?.leavesOut.length ?? 0) || !inside(choice.coverAside, aside.length)) throw invalid('talk points to something the window did not show. Nothing was started');
  const all = asked.filter((_, i) => !choice.removed?.includes(i));
  if (choice.more?.trim()) all.push({ text: plain(choice.more, TALK_WORD_MAX, 'What you wrote'), by: 'person' });
  if (!after && !all.length) throw invalid('A new discussion needs at least one saying of the person. Nothing was started', 'turn_talk_empty');
  const leavesOut = [
    ...(draft?.leavesOut ?? []).map((x, i): TalkAside => (choice.cover?.includes(i) ? { ...x, cover: true } : x)),
    ...aside.filter((_, i) => choice.coverAside?.includes(i)).map((x): TalkAside => ({ what: x.what, why: x.why, cover: true })),
  ];
  return drafted(after, all, leavesOut);
}

/** 끝난 토론 하나. 작업을 만든 때가 다르면 같은 id 의 다른 작업이라 적지 않는다. */
export interface EndedTalk {
  document: string;
  documentCreatedAt: string;
  content: TalkContent;
}

/** 끝난 토론을 record talk 로 적는다. 같은 토론의 것이 이미 있거나 그 작업이 없어졌으면 아무것도 하지 않는다. 적지 못하면 던진다. 요약에는 id 와 정한 낱말만 둔다. */
export async function writeTalk(engine: Engine, t: EndedTalk): Promise<void> {
  const revision = await engine.storage.transaction(t.document, async (tx) => {
    const row = await tx.document();
    if (!row || row.createdAt !== t.documentCreatedAt || row.purgedAt) return null;
    if ((await talkViews(tx)).some((x) => !x.imported && x.exchange === t.content.exchange)) return null;
    const id = await tx.nextId('talk');
    return engine.history.appendCommonRevision(
      tx,
      { kind: 'talk', participant: AI_ID, cause: { talk: id }, summary: `A discussion ended (${t.content.ended}), and AIC saved its record ${id}`, changes: [{ record: id, type: 'talk', owner: null, before: null, after: t.content }] },
      [],
    );
  });
  if (revision) engine.onCommit(t.document, revision);
}
