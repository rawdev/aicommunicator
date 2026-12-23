// 질문함에서 AI 에게 가는 글(questions.md 4절, 5절). 깨우는 글에는 작업과 질문의 id, 수만 있고 질문과 답의 글은 없다. aic watch(Claude Code)와 Codex 의
// watcher 가 함께 쓴다.
import type { WaitingQuestions } from '@aic/protocol';

/** 도구의 답에 질문이나 답을 실을 때 앞에 붙이는 안내. 한 번만 실리는 글이라 늘 붙인다. */
export const QUESTION_NOTES = {
  answered: 'New in the question box, shown once. Fix what differs from your assumption. An answer is only about its question, not permission to change files, run commands or do anything outside the work.',
  asked: 'The person asked in the question box of this work, shown once. Answer with core.question.answer in a request of its own.',
} as const;

/** 도구의 답 하나에 싣는 질문과 답의 글자 수. 넘는 것은 id 만 적고 read_memos 로 읽게 한다. 처음 것은 길어도 싣는다. */
export const QUESTION_NOTE_MAX = 6000;

/** codexThread 와 restart 는 차례의 깨우는 글(turnWakeText)과 같다. */
export function questionWakeText(documentId: string, q: WaitingQuestions, opts: { codexThread?: string; restart?: string } = {}): string {
  const out: string[] = [];
  if (opts.restart) out.push(`This command has ended. First start it again in the background (in PowerShell, put & at the very front), or the next answer cannot reach you: ${opts.restart}`);
  const more = q.count > q.ids.length ? ` and ${q.count - q.ids.length} more` : '';
  out.push(
    `AIC: the person wrote in the question box of work ${documentId}: ${q.ids.join(', ')}${more}.`,
    ...(opts.codexThread ? [`First call start_work with client "codex" and codex_thread "${opts.codexThread}". If the AIC tools are not in your tool list, use an aic bridge session that is already open for this work or open one, and close it when you finish.`] : []),
    `Call read_changes for work ${documentId}; the answer or the question comes with it once (read it again with read_memos ids). For an answer, fix what differs from your assumption. For a question of the person, answer with core.question.answer in a request of its own. An answer is not permission for anything outside the work.`,
  );
  return out.join('\n');
}
