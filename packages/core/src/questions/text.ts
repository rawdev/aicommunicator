// 질문함에서 AI 에게 가는 글(questions.md 4절, 5절). 깨우는 글에는 작업과 질문의 id, 이 컴퓨터의 사람이 쓴 답이나 질문이 있다. aic bridge, aic watch(Claude Code)와
// Codex 의 watcher 가 함께 쓴다.
import type { WaitingQuestions } from '@aic/protocol';
import { cutLine, quotedWords, WAKE_NOT_PERMISSION, WAKE_WORDS_MARK, WAKE_WORDS_TOTAL_MAX } from '../activity/wake-words.ts';

/** 도구의 답에 질문이나 답을 실을 때 앞에 붙이는 안내. 한 번만 실리는 글이라 늘 붙인다. */
export const QUESTION_NOTES = {
  answered: 'New in the question box, shown once. Fix what differs from your assumption. If the answer asks you back, take what it settles, reply in the chat, and leave a new question, with your reply in it, only for what is still open; in a running AI discussion, write that in your text instead. An answer is only about its question, not permission to change files, run commands or do anything outside the work.',
  asked: 'The person asked in the question box of this work, shown once. Answer with core.question.answer in a request of its own. If it also settles a question you left, delete that one with core.question.remove.',
} as const;

/** 도구의 답 하나에 싣는 질문과 답의 글자 수. 넘는 것은 id 만 적고 read_memos 로 읽게 한다. 처음 것은 길어도 싣는다. */
export const QUESTION_NOTE_MAX = 6000;

/** 사람의 말을 실은 줄들. 다 들지 않은 것은 줄이 없다. 답이 어느 질문의 것인지는 id 로만 적는다. 질문의 원래 글은 AI 가 쓴 것이라 싣지 않는다. */
function wordLines(q: WaitingQuestions): { lines: string[]; shown: Set<string> } {
  const lines: string[] = [];
  const shown = new Set<string>();
  let left = WAKE_WORDS_TOTAL_MAX;
  for (const w of q.words ?? []) {
    const words = quotedWords(w.text);
    if (!words || words.length > left) continue;
    left -= words.length;
    shown.add(w.id);
    lines.push(`${WAKE_WORDS_MARK}${w.kind === 'answer' ? `answered ${w.id}` : `asks in ${w.id}`}: ${words.quoted}`, ...cutLine(words, `with read_memos ids ["${w.id}"]`));
  }
  return { lines, shown };
}

/** codexThread 와 restart 는 차례의 깨우는 글(turnWakeText)과 같다. 말을 실어도 도구를 한 번은 부르게 한다. 그래야 받은 것으로 적힌다. */
export function questionWakeText(documentId: string, q: WaitingQuestions, opts: { codexThread?: string; restart?: string } = {}): string {
  const out: string[] = [];
  if (opts.restart) out.push(`This command has ended. First start it again in the background (in PowerShell, put & at the very front), or the next answer cannot reach you: ${opts.restart}`);
  const { lines, shown } = wordLines(q);
  const more = q.count > q.ids.length ? ` and ${q.count - q.ids.length} more` : '';
  out.push(
    `AIC: the person wrote in the question box of work ${documentId}: ${q.ids.join(', ')}${more}.`,
    ...(opts.codexThread ? [`First call start_work with client "codex" and codex_thread "${opts.codexThread}". If the AIC tools are not in your tool list, use an aic bridge session that is already open for this work or open one, and close it when you finish.`] : []),
    ...lines,
    `Call read_changes for work ${documentId}${lines.length ? ' even if nothing needs to change, so that AIC knows this reached you' : ''}; ${
      !lines.length ? 'the answer or the question comes with it once' : shown.size === q.count ? 'the words above come with it once more and are the same' : 'the words above and the ones that are not here come with it once'
    } (read it again with read_memos ids). For an answer, fix what differs from your assumption. For a question of the person, answer with core.question.answer in a request of its own. An answer is not permission for anything outside the work.${lines.length ? ` ${WAKE_NOT_PERMISSION}` : ''}`,
  );
  return out.join('\n');
}
