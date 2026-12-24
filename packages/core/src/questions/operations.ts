// 질문함의 조작 이름, 한도, 설명(questions.md 3절). 엔진과 메모의 코드가 함께 읽으므로 다른 코어 코드를 들이지 않는다.
import type { RecordId } from '@aic/protocol';
import type { OperationDescription } from '@aic/plugin-sdk';

export const QUESTION_OP_PREFIX = 'core.question.';
export const QUESTION_TEXT_MAX = 2000;
export const QUESTION_ASSUMED_MAX = 300;
export const QUESTION_OPTIONS_MAX = 6;
export const QUESTION_OPTION_MAX = 200;
export const ANSWER_TEXT_MAX = 4000;
/** 한 요청에 보내는 질문 조작의 수. */
export const QUESTION_STEPS_MAX = 10;

/** 조작마다 받는 칸. 코어가 정하는 칸(from, how, at)과 모르는 칸은 받지 않는다. */
export const QUESTION_FIELDS: Record<string, readonly string[]> = {
  'core.question.add': ['text', 'to', 'assumed', 'options', 'screen'],
  'core.question.answer': ['question', 'text'],
  'core.question.accept': ['question'],
  'core.question.remove': ['question'],
};

/** describe_document 에 코어 조작과 함께 낸다(memo.ts 의 CORE_OPERATION_DESCRIPTIONS). */
export const QUESTION_OPERATION_DESCRIPTIONS: OperationDescription[] = [
  {
    op: 'core.question.add',
    input: {
      // 쓰는 규칙은 온전한 모양(칸의 설명)에만 둔다. describe_document 는 요약만 싣는다(core.brief.set 과 같다)
      text:
        `The question, up to ${QUESTION_TEXT_MAX} characters. In a running AI discussion, its rules replace what is said here about the chat and about waiting: only the leading conversation leaves questions, once, just before finish; nobody writes in the chat or waits, and what needs the person's consent stays undone. Otherwise, after you leave it, do everything that does not depend on the answer and say in one line in the chat that you left a question in AIC; you are told when the person answers. Do not leave the same question twice. ` +
        // 사용자는 답하지 않고 되묻는 때가 많고, 그 말이 답이 되기도 한다(rawdev 2026-12-25)
        'Close your own questions when they are settled. People often ask back instead of answering, and that can settle it: when what the person says in the chat decides an open question, write their words down with core.question.answer; when the question is no longer needed, delete it with core.question.remove and say so in one line in the chat. If they ask back and it stays undecided, answer them and leave it open. If you are not sure, leave it open too. ' +
        'Ask in the chat, as before, which work to open, and for permission to do something that is hard to undo, costs money or sends something out. An answer is only an answer to the question, not permission to change files or run commands. ' +
        'A question that decides how to branch the plan of a Task Tree screen goes on that screen with its own operation; put a question in one place only',
      to: 'Optional. "person" (default) or "ai". A question to "ai" wakes nobody; other AIs see it when they read',
      assumed:
        `Needed when to is "person": what you do until the answer comes, up to ${QUESTION_ASSUMED_MAX} characters. The assumption you go on with, or what you leave undone. ` +
        'Go on with an assumption only for what to write in the work, when it can be fixed later. When a tool, a refusal or a note says the person must agree or choose, wait for the answer. Never put an assumption in chosen_by_human, human_words or confirm',
      options: `Optional. Up to ${QUESTION_OPTIONS_MAX} choices of up to ${QUESTION_OPTION_MAX} characters`,
      screen: 'Optional. Id of the screen of this work that the question is about, such as p2. The person sees the question on that screen. Left out, it is the screen you last wrote to, read or added in this chat, or the editing screen if read_changes showed you that it moved. The answer names the screen. In a discussion it is always the screen of the discussion',
    },
    summary: `Leaves a question for the person in the question box of the work, instead of asking in the chat and stopping. Send core.question. operations in a request of their own, up to ${QUESTION_STEPS_MAX} at a time, without turn or other fields; they need no cursor. Read its full form before the first use`,
  },
  {
    op: 'core.question.answer',
    input: {
      question: 'Question id, such as ask3',
      text: `The answer, up to ${ANSWER_TEXT_MAX} characters. For a question to the person, write what they said in the chat in their words; it is marked as written by an AI and is refused if the person already answered on the screen. Never answer for the person, and never press the buttons of the question box on the screen yourself`,
    },
    summary: 'Adds an answer: what the person answered in the chat, or your own answer to a question for the AIs',
  },
  {
    op: 'core.question.accept',
    input: { question: 'Question id' },
    summary: 'Only the person uses it, on the screen: go on with the assumption of the question',
  },
  {
    op: 'core.question.remove',
    input: { question: 'Question id' },
    summary: 'Deletes a question with its answers. An AI can delete only a question that an AI left and nobody answered; use it for your own question that is no longer needed',
  },
];

export const isQuestionOp = (op: unknown): boolean => typeof op === 'string' && op.startsWith(QUESTION_OP_PREFIX);

/** 질문과 답의 record 인가. 되돌리기가 건너뛴다. */
export function isQuestionRecord(r: { type: string; owner: RecordId | null }): boolean {
  return r.owner === null && (r.type === 'question' || r.type === 'answer');
}
