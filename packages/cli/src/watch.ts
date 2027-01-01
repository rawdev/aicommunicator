// aic watch 의 논리(032 3.4절). AI 의 제안에 사람이 동의했는데 그 사이 사람의 변경이 있으면 제안이 waiting_ai 로 열린다(사람이 스스로 옮기는 것은 바로 옮겨져 깨우지 않는다, rawdev 2026-11-22). MCP 서버는 대화 AI 를
// 깨울 수 없으므로, AI 쪽 프로그램이 이 명령을 백그라운드로 돌리다가 명령이 끝나면 AI 를 다시 부른다.
// 이 명령은 읽기만 한다. 답은 AI 가 answer_switch 로 한다. app.ts 처럼 인자를 읽지 않고 프로세스를 끝내지 않는다.
// 사람이 화면에서 선택과 말을 보내도 깨운다(rawdev 2026-11-18). AI 가 read_selection 으로 읽은 선택으로는 다시 깨우지 않는다.
// AI 가 create_document 로 연 시작할 작업을 사람이 선택창에서 고르거나 취소해도 깨운다(032 2.4절 5번). 작업이 없거나 여럿이어도 그 결과를 기다린다.
// --chat 이 있으면 여러 AI 의 토론에서 그 대화의 차례가 온 것도 알린다(turn-taking.md 5절). 첫 번째는 대화창의 받은 편지함에 넣고 계속 지켜본다.
// 그 대화가 질문함에 남긴 질문에 사람이 답한 것과 사람이 그 대화에 물은 것도 알린다(questions.md 4절).
import path from 'node:path';
import type { ChatWatchView, SwitchProposalView, WaitingCursor, WaitingPhone, WaitingQuestions, WaitingRead, WaitingSelection, WaitingTurn } from '@aic/protocol';
import { saysWords, selectionWakeText, WAKE_RECORDS_MAX, type WakeSelection } from '../../core/src/activity/wake-words.ts';
import { questionWakeText } from '../../core/src/questions/text.ts';
import { PID_HEADER, WAKE_INBOX, WINDOW_HEADER, windowOf } from '../../core/src/host/start-guide.ts';
import { turnWakeText } from '../../core/src/turns/text.ts';
import type { ClaudeInbox } from './claude-inbox.ts';
import { DEFAULT_PORT, defaultDataDir, type Layout } from './paths.ts';

export interface WatchOptions {
  /** 코어 주소. http://127.0.0.1:4320 같은 것. 함수면 이을 때마다 부르고, null 은 코어가 아직 켜지지 않은 것이다(turn-taking.md 5절 7번). */
  url: string | (() => string | null);
  /** AI 키. 함수면 이을 때마다 부르고, null 은 아직 없는 것이다. */
  key: string | (() => string | null);
  /** 작업 id. 빼면 작업이 하나일 때 그것이다. */
  document?: string;
  /** 빼면 시간 제한이 없다. */
  timeoutMs?: number;
  /** 연결이 끊긴 뒤 다시 잇기까지 기다리는 시간. 기본 2000. */
  retryMs?: number;
  /** 잇기가 이만큼 이어서 실패하면 그만둔다. 기본 5. */
  maxRetries?: number;
  /** 주면 maxRetries 대신, 기다린 시간의 합이 이만큼 될 때까지 다시 잇는다. 기다림은 retryMs 에서 시작해 그 다섯 배까지 는다. */
  retryForMs?: number;
  /** 코어가 이 대화의 명령에 넣은 번호(turn-taking.md 4절). 주면 그 대화의 차례와 커서와 시작의 결과만 받는다. */
  chat?: string;
  /** aic bridge 가 싣는 대화창의 프로세스 번호(PID_HEADER). */
  pid?: string;
  /** 같은 대화를 연 창들을 코어가 가리는 값(WINDOW_HEADER). */
  window?: string;
  /** 이 대화창의 받은 편지함. 없으면 차례도 이 명령이 끝나는 것으로 깨운다. */
  inbox?: ClaudeInbox | null;
  /** 차례를 알리고 끝날 때 다시 켜라고 적을 명령. --chat, --window, --document 는 여기서 붙인다. */
  command?: string;
  /** 앞의 명령이 이미 알린 차례(turnKey). 그 차례로는 다시 깨우지 않는다. */
  seenTurn?: string;
  signal?: AbortSignal;
}

/** aic watch 가 코어에 닿지 않을 때 다시 잇는 시간. 코어를 다시 켜거나 버전을 올리는 동안을 넘긴다(turn-taking.md 5절 7번). */
export const WATCH_RETRY_MS = 180_000;

export type WatchWake =
  | { kind: 'routine'; key: string; id: string; document: string }
  | { kind: 'switch' | 'cursor'; key: string; id: string; document: string }
  /** remote 는 이 컴퓨터의 사람이 아니라 다른 참여자가 보낸 선택이다. selection 은 깨우는 글에 말을 실어도 되는 선택과, 이 AI 가 다른 컴퓨터에 있어 보낸 이의 이름을 적는 선택에만 있다. */
  | { kind: 'selection'; key: string; id: string; document: string; remote?: true; selection?: WakeSelection }
  | { kind: 'turn'; key: string; id: string; document: string; turn: WaitingTurn }
  | { kind: 'question'; key: string; id: string; document: string; questions: WaitingQuestions }
  | { kind: 'start'; key: string; id: string; document?: string; status: StartOutcome['status'] };

/** 휴대폰 앱의 요청(phone-link.md). 작업에 매이지 않고, 받는 대화의 aic bridge 와 Codex watcher 만 받는다. */
export type PhoneNotice = { kind: 'phone'; key: string; id: string; document?: undefined; words: string };

/** aic bridge 와 Codex 의 watcher 가 받는 알림. */
export type BridgeNotice = WatchWake | PhoneNotice;

export const cursorWakeKey = (document: string, cursor: WaitingCursor) => JSON.stringify(['cursor', document, cursor.request, cursor.at]);

/** 차례 하나를 한 번 깨운 것의 열쇠(turn-taking.md 5절). 다시 깨우면 wake 가 늘어 다른 열쇠가 된다. */
export const turnKey = (turn: WaitingTurn) => `${turn.exchange}:${turn.give}:${turn.wake}`;
export const turnWakeKey = (document: string, turn: WaitingTurn) => JSON.stringify(['turn', document, turnKey(turn)]);

/** 질문함의 답 한 묶음을 한 번 깨운 것의 열쇠. 답이 더 오면 at 이 바뀌어 다른 열쇠가 된다. */
export const questionWakeKey = (document: string, q: WaitingQuestions) => JSON.stringify(['question', document, q.at]);

export const routineWakeKey = (document: string, request: string) => JSON.stringify(['routine', document, request]);
export const routineWakeText = (document: string, request: string, thread?: string) => [
  'AIC has one AI Agents step for this chat.',
  ...(thread ? ['First call start_work with client "codex" and codex_thread ' + JSON.stringify(thread) + '.'] : []),
  'Call read_routine_task with ' + JSON.stringify({ document, request }) + ' and follow only the current assignment. If expired, stop. Submit the result once using submit_result with the same document and request. Do not edit the work.',
].join(' ');

type WatchObservation = { wake?: WatchWake; document?: string };

export interface WatchResult {
  /** 0 깨울 제안이 있다, 2 작업을 고르지 못했다, 3 코어에 닿지 않는다, 4 시간이 다 됐거나 멈췄다. */
  code: 0 | 2 | 3 | 4;
  /** 깨울 때(code 0)는 변경의 요약을 실어 여러 줄일 수 있다. */
  line: string;
}

const UNREACHABLE: WatchResult = { code: 3, line: 'Cannot reach the core. Run this again after the core starts.' };
const BAD_KEY: WatchResult = { code: 3, line: "The core did not accept the AI's connection ID. Check that AIC_KEY or keys.json in the data folder belongs to this core." };
const TIMED_OUT: WatchResult = { code: 4, line: 'While waiting, there was no switch proposal to answer, no new selection, and no result for a work to start.' };
/** aic bridge 가 스스로 깨우는 대화에서 켠 aic watch --chat. 아무것도 가져가지 않고 끝난다(turn-taking.md 5절). */
export const ALREADY_WOKEN: WatchResult = { code: 0, line: 'AIC already wakes this chat, so you do not need this command' };
const STOPPED: WatchResult = { code: 4, line: 'Stopped waiting.' };

/**
 * AI 의 답이 필요한 제안인가. 누가 시작했는지는 가리지 않는다. AI 가 시작한 제안도 사람이 그 뒤에 바꾸고 동의하면 waiting_ai 로
 * 돌아온다. AI 가 반대한 제안은 열린 채 waiting_ai 로 남으므로 빼지 않으면 다시 켤 때마다 깨운다.
 */
export function needsAiAnswer(p: SwitchProposalView | null | undefined): boolean {
  return !!p && p.status === 'waiting_ai' && p.aiAnswer?.accept !== false;
}

/**
 * 깨울 때 내는 글(032 22절 1번). waiting 은 코어의 /waiting 읽기다. 그것을 읽었으면 기준 revision 과 AI 가 아직 보지 않은
 * 변경의 요약을 실어, 변경이 없을 때 AI 가 answer_switch 한 번으로 답하게 한다. 읽지 못했으면 read_changes 와 read_concept 를
 * 부르라는 한 줄이다. 글은 알림일 뿐이고 동의와 확인의 규칙(3.4절)은 그대로다.
 */
export function wakeLine(documentId: string, p: SwitchProposalView, waiting?: WaitingRead | null): string {
  const who = p.proposedByKind === 'human' ? 'started by a person' : 'started by an AI';
  const head = `Switch proposal ${p.id} is waiting for the AI to confirm (work ${documentId}, from ${p.from} to ${p.to} ${p.toTitle}, ${who}${p.reason ? `, reason: ${p.reason}` : ''}).`;
  const again = runAgain(documentId);
  if (!waiting) return `${head} Read the person's changes with read_changes, get the base with read_concept, answer with answer_switch, then ${again}`;
  const total = waiting.pending.length + waiting.more;
  if (total === 0) return `${head} The person has no new changes. Call answer_switch right away with base_revision ${waiting.latest}. After you answer, ${again}`;
  const lines = [`${head} ${total} change(s) you have not seen yet:`];
  for (const c of waiting.pending) lines.push(`- ${c.revision} ${c.name}: ${c.summary.replace(/\s*\n\s*/g, ' ')}`);
  if (waiting.more > 0) lines.push(`- Read the other ${waiting.more} with read_changes.`);
  lines.push(`If this summary is enough to decide, call answer_switch with base_revision ${waiting.latest}. If you need more, call read_changes. After you answer, ${again}`);
  return lines.join('\n');
}

/**
 * 다시 켜는 방법(rawdev 2026-12-09). 지켜본 작업을 --document 로 붙여 다시 켜게 한다. --document 없이 다시 켜면 그때 사람의 화면에서 마지막으로 연
 * 작업을 고르므로, 다른 AI 대화가 화면에 연 작업을 이 대화가 지켜보게 된다.
 */
const runAgain = (documentId: string) => `run this command again with --document ${documentId}.`;

/** 코어의 답에서 온 작업, 화면, record 의 id. 다른 저장소의 작업에는 앞 글자와 ~ 가 붙는다. */
export const plainId = (v: unknown): v is string => typeof v === 'string' && /^[\p{L}\p{N}_.~-]{1,100}$/u.test(v);
/** 참가자 이름. 규칙은 코어의 memberName(turns.ts)과 같다. */
const plainName = (v: unknown, max = 20) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\p{C}\u2028\u2029"'`“”‘’]/u.test(v);
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
/** 깨우는 글(turnWakeText)로 만들어도 되는 차례인가. 진행 대화의 이름은 앱의 이름이고 글에 싣지 않으므로 보지 않는다. */
function isWaitingTurn(t: WaitingTurn): boolean {
  return (
    /^turn-[\w-]{1,40}$/.test(String(t.exchange)) && [t.give, t.wake, t.round, t.rounds].every(count) &&
    (t.role === 'control' || (t.role === 'member' && plainName(t.name))) &&
    Array.isArray(t.posts) && t.posts.every((p) => (p?.instance === '' || plainId(p?.instance)) && Array.isArray(p.records) && p.records.every(plainId)) &&
    (t.dropped === undefined || (Array.isArray(t.dropped) && t.dropped.every((n) => plainName(n)))) &&
    [t.first, t.more].every((n) => n === undefined || count(n)) &&
    (t.quiet === undefined || (Array.isArray(t.quiet) && t.quiet.length > 0 && t.quiet.every((q) => plainName(q?.name) && count(q.minutes) && (q.closed === undefined || q.closed === true)))) &&
    [t.skipped, t.stopped, t.back].every((list) => list === undefined || (Array.isArray(list) && list.every((n) => plainName(n)))) &&
    // 사람이 화면에서 시작한 토론의 여는 차례. 주제는 따옴표에 넣는 한 줄이고 보이지 않는 글자가 없다(turns.ts)
    (t.opening === undefined || (typeof t.opening?.topic === 'string' && t.opening.topic.length <= 200 && !/[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(t.opening.topic) && Array.isArray(t.opening.members) && t.opening.members.every((n) => plainName(n)))) &&
    (t.make === undefined || isWaitingMake(t.make)) &&
    // 진행 대화에는 역할 이름과 허락한 기능만 싣는다.
    (t.background === undefined || (Array.isArray(t.background?.members) && t.background.members.length > 0 && t.background.members.every((n) => plainName(n)) &&
      (t.background.access === undefined || (Array.isArray(t.background.access) && t.background.access.every((a) =>
        plainName(a?.name) && t.background!.members.includes(a.name) && [a.webSearch, a.webFetch, a.files, a.revoked].every((v) => typeof v === 'boolean'))))))
  );
}

const line = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && [...v].length <= max && !/[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(v);
const plainFolder = (v: unknown) => line(v, 300) && !(v as string).includes('"');

/** 함께 작업의 칸(joint-work.md). 폴더와 명령은 사람이 허락한 한 줄의 글이고 그대로 깨우는 글에 싣는다. */
function isWaitingMake(m: NonNullable<WaitingTurn['make']>): boolean {
  return (
    typeof m === 'object' && m !== null &&
    (m.folder === undefined || plainFolder(m.folder)) &&
    (m.commands === undefined || (Array.isArray(m.commands) && m.commands.length <= 5 && m.commands.every((c) => line(c, 200)))) &&
    (m.task === undefined || m.task === 'make' || m.task === 'check') && count(m.change) &&
    (m.by === undefined || plainName(m.by, 40))
  );
}

/** 깨우는 글(questionWakeText)로 만들어도 되는 질문의 묶음인가. */
function isWaitingQuestions(q: WaitingQuestions): boolean {
  return Array.isArray(q.ids) && q.ids.length > 0 && q.ids.length <= 10 && q.ids.every((id) => /^ask\d{1,9}$/.test(String(id))) && count(q.count) && typeof q.at === 'string' && q.at.length <= 40;
}

/** 깨우는 글에 실어도 되는 말의 칸인가. 글은 따옴표에 넣으므로 길이와 내용은 보지 않는다. */
const areWaitingWords = (words: unknown, q: WaitingQuestions) =>
  Array.isArray(words) && words.length <= q.ids.length && words.every((w) => q.ids.includes(w?.id) && (w.kind === 'answer' || w.kind === 'question') && typeof w.text === 'string');

/** 깨우는 글(selectionWakeText)에 말을 실어도 되는 모양인가. */
const isWaitingSelection = (s: WaitingSelection) =>
  plainId(s.id) && plainId(s.where) && (s.kind === 'concept' || s.kind === 'artifact') && (s.said === null || typeof s.said === 'string') &&
  Array.isArray(s.records) && s.records.length <= WAKE_RECORDS_MAX && s.records.every(plainId) && count(s.recordCount);

/** 한 줄로 모은다. */
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ');

/**
 * 사람이 선택과 말을 보냈을 때 깨우는 글(rawdev 2026-11-18). 사람의 선택은 AI 에게 하는 지시라서 옮기기 제안처럼 깨운다. aic bridge 와 Codex 의 watcher 와
 * 같은 글에, 아직 보지 않은 변경의 수와 다시 켜라는 말을 더한다. 변경의 요약은 플러그인이 만든 글이라 싣지 않고 read_changes 로 읽게 한다(rawdev 2026-12-23).
 */
export function selectionWakeLine(documentId: string, s: WaitingSelection, waiting: WaitingRead): string {
  const total = waiting.pending.length + waiting.more;
  return [
    selectionWakeText(documentId, s),
    ...(total ? [`There are ${total} change(s) you have not seen yet. Read them with read_changes before you change the work.`] : []),
    `When you are done, ${runAgain(documentId)}`,
  ].join('\n');
}

/**
 * 쥔 사람이 [Allow] 를 눌러 커서가 이 대화로 왔을 때 깨우는 글(rawdev 2026-12-09). cursor_with_person 으로 거절된 AI 가 턴을 끝냈으면 허락을 모른 채
 * 커서를 쥐고 있게 되므로, 하던 고침을 잇거나 할 것이 없으면 곧바로 done 으로 돌려주게 한다.
 */
export function cursorWakeLine(documentId: string, c: WaitingCursor): string {
  return `${oneLine(c.name)} allowed your request for the cursor on work ${documentId}, so you now hold the cursor. Continue the change you were asked to make. If nothing is left to do, call any tool of this work with done: true right away so the person can edit. Then ${runAgain(documentId)}`;
}

/** 코어가 /waiting 에 싣는 시작할 작업의 결과(032 2.4절 5번). 코어의 workstart.ts 의 StartView 가운데 쓰는 칸이다. */
export interface StartOutcome {
  id: string;
  title: string;
  status: 'waiting' | 'created' | 'resumed' | 'cancelled' | 'replaced';
  document?: string;
  documentTitle?: string;
  storage?: string;
  closedAt?: string;
}

/**
 * 시작할 작업의 결과로 깨우는 글(032 2.4절 5번). 새로 만든 작업이면 describe_document 부터, 이어서 하는 작업이면 read_changes 와
 * read_concept 부터 하라고 한다. 다시 켤 명령에는 그 작업 id 를 붙이라고 한다. 작업이 없는 결과(취소, 다른 요청으로 닫힘)는 지켜보던 작업
 * (watched)이 있으면 그 작업을 붙이라고 한다(rawdev 2026-12-09). inChat 은 --chat 의 watch 다. 지켜보던 작업에 그 대화의 토론이 있을 수 있어, 새 작업만
 * 지켜보다가 차례를 놓치지 않게 두 작업의 watch 를 켜라고 한다.
 */
export function startWakeLine(s: StartOutcome, watched?: string, inChat = false): string {
  const both = inChat && s.document && watched && s.document !== watched;
  const again = both
    ? ` Start this command again in the background with --document ${s.document}. It was watching work ${watched}; if you are in an AI discussion there, start another one with --document ${watched} as well.`
    : s.document ? ` When you run this command again, add --document ${s.document}.` : watched ? ` Run this command again with --document ${watched}.` : ' Run this command again.';
  const where = s.document ? `work ${s.document} "${oneLine(s.documentTitle ?? '')}", storage ${s.storage ?? ''}` : '';
  if (s.status === 'created') return `The person created a new work in the chooser (work to start ${s.id}, ${where}). Call describe_document with document ${s.document} and start working.${again}`;
  if (s.status === 'resumed') {
    return `The person picked an existing work in the chooser to continue (work to start ${s.id}, ${where}). Nothing new was created and no plugins were added. Following the work order, start with read_changes and read_concept.${again}`;
  }
  if (s.status === 'cancelled') return `The person cancelled starting a work in the chooser (work to start ${s.id} "${oneLine(s.title)}"). Ask the person what to do.${again}`;
  return `Work to start ${s.id} was closed because another start request came in. The person's screen shows the chooser for the new request.${again}`;
}

const startWake = (s: StartOutcome): WatchWake => ({
  kind: 'start', key: JSON.stringify(['start', s.id, s.closedAt]), id: s.id, document: s.document, status: s.status,
});

/** 깨우는 글(phoneWakeText)로 만들어도 되는 휴대폰의 요청인가. 말은 따옴표에 넣으므로 내용은 보지 않는다. */
const isWaitingPhone = (p: WaitingPhone) => /^[0-9a-f]{24}$/.test(String(p.id)) && count(p.wake) && typeof p.words === 'string';
const phoneNotice = (p: WaitingPhone | null | undefined): PhoneNotice | null => (p && isWaitingPhone(p) ? { kind: 'phone', key: JSON.stringify(['phone', p.id, p.wake]), id: p.id, words: p.words } : null);

type WaitingAnswer = WaitingRead & { start?: StartOutcome | null };

/** 차례와 질문은 대화창에 그대로 들어가는 글이 되므로 모양이 다르면 버린다. 사람의 말의 칸만 다르면 그 칸만 버리고 id 로 깨운다. */
function cleanWaiting(documentId: string, w: WaitingAnswer): WaitingAnswer {
  if (w.turn && !(plainId(documentId) && isWaitingTurn(w.turn))) delete w.turn;
  if (w.routine && (!plainId(documentId) || !plainId(w.routine))) delete w.routine;
  if (w.questions && !(plainId(documentId) && isWaitingQuestions(w.questions))) delete w.questions;
  if (w.questions && w.questions.words !== undefined && !areWaitingWords(w.questions.words, w.questions)) delete w.questions.words;
  if (w.selection?.records !== undefined && !(plainId(documentId) && isWaitingSelection(w.selection))) delete w.selection.records;
  return w;
}

/** /watch-waiting 의 답에 있는 알림들. 먼저 넣을 것이 앞이다. */
function wakesIn(documentId: string, waiting: WaitingAnswer, p: SwitchProposalView | null | undefined): WatchWake[] {
  const wakes: WatchWake[] = [];
  const s = waiting.selection;
  if (waiting.turn) wakes.push({ kind: 'turn', key: turnWakeKey(documentId, waiting.turn), id: waiting.turn.exchange, document: documentId, turn: waiting.turn });
  if (waiting.routine) wakes.push({ kind: 'routine', key: routineWakeKey(documentId, waiting.routine), id: waiting.routine, document: documentId });
  if (waiting.questions) wakes.push({ kind: 'question', key: questionWakeKey(documentId, waiting.questions), id: waiting.questions.ids[0], document: documentId, questions: waiting.questions });
  // [Allow] 로 이 대화에 넘어온 커서가 먼저다(rawdev 2026-12-09). 커서를 쥔 채 아무것도 하지 않으면 사람이 기다린다
  if (waiting.cursor) wakes.push({ kind: 'cursor', key: cursorWakeKey(documentId, waiting.cursor), id: waiting.cursor.request, document: documentId });
  if (p && needsAiAnswer(p)) {
    wakes.push({ kind: 'switch', key: JSON.stringify(['switch', documentId, p.id, p.createdAt, p.humanBase, p.aiAnswer?.base]), id: p.id, document: documentId });
  }
  if (waiting.start) wakes.push(startWake(waiting.start));
  if (s) wakes.push({ kind: 'selection', key: JSON.stringify(['selection', documentId, s.id, s.at]), id: s.id, document: documentId, ...(s.remote ? { remote: true as const } : {}), ...(saysWords(s) ? { selection: { id: s.id, kind: s.kind, where: s.where, said: s.said, records: s.records, recordCount: s.recordCount } } : s.elsewhere ? { selection: { id: s.id, name: s.name, elsewhere: true as const } } : {}) });
  return wakes;
}

/** 코어를 한 번 읽는 데 기다리는 시간. */
const READ_LIMIT_MS = 8000;

/**
 * 읽기 하나를 READ_LIMIT_MS 안에 끝낸다. 넘으면 던지고 연결을 끊는다. AbortSignal.any 와 AbortSignal.timeout 을 함께 쓰지 않는다. Node 22 에서는
 * 아무도 쥐지 않은 시간 신호가 거둬져 멈추지 않는다. fetch 가 신호를 따르지 않아도 넘어가도록 타이머와 겨룬다.
 */
async function withinLimit<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const limit = new AbortController();
  let stop = () => {};
  const stopped = new Promise<never>((_, reject) => {
    stop = () => {
      reject(new Error('The core did not answer in time'));
      limit.abort();
    };
  });
  const timer = setTimeout(stop, READ_LIMIT_MS);
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([read(limit.signal), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** 알림을 읽을 때 붙이는 표시. 질문함의 답에 사람의 말도 달라는 것이다. 이것을 붙이는 쪽은 그 말을 파일에 적지 않는다. */
const WORDS_QUERY = 'words=1';

/** aic bridge 의 지켜보기(turn-taking.md 5절)가 붙이는 표시. 코어가 그 대화를 bridge 가 깨우는 것으로 적는다. */
const inboxQuery = (chat: string) => `?chat=${encodeURIComponent(chat)}&wake=${WAKE_INBOX}`;

/** 지켜보기의 모든 요청에 싣는 머리글. pid 와 window 는 그 대화의 aic bridge 가 준 것이다. */
const watchHeaders = (o: { key: string | (() => string | null); pid?: string; window?: string }) => ({
  authorization: `Bearer ${typeof o.key === 'function' ? (o.key() ?? '') : o.key}`,
  ...(o.pid ? { [PID_HEADER]: o.pid } : {}),
  ...(o.window ? { [WINDOW_HEADER]: o.window } : {}),
});

/**
 * aic bridge 가 넣기 바로 앞에 다시 읽는, 지금 이 대화에 온 알림들. 작업이 없으면 시작의 결과와 휴대폰의 요청만이다. 코어가 답하지 않으면 던진다. 작업을 읽지 못했거나
 * 알림이 없으면 비어 있다.
 */
export async function readChatWakes(o: { url: string; key: string; chat: string; window?: string; document?: string; /** 시작의 결과를 받은 것으로 적는다. */ takeStart?: boolean; signal: AbortSignal }): Promise<BridgeNotice[]> {
  const at = o.document === undefined ? (o.takeStart ? '/api/waiting' : '/api/watch-waiting') : `/api/documents/${encodeURIComponent(o.document)}/watch-waiting`;
  const w = await withinLimit(o.signal, async (signal) => {
    const res = await fetch(`${o.url.replace(/\/+$/, '')}${at}${inboxQuery(o.chat)}&${WORDS_QUERY}`, { headers: watchHeaders(o), signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as WaitingAnswer & { ok: boolean; phone?: WaitingPhone | null };
  });
  if (!w.ok) return [];
  if (o.document === undefined) {
    const phone = phoneNotice(w.phone);
    return [...(w.start ? [startWake(w.start)] : []), ...(phone ? [phone] : [])];
  }
  return wakesIn(o.document, cleanWaiting(o.document, w), w.proposal);
}

/**
 * Codex 의 watcher 가 읽는, 지금 이 대화에 온 휴대폰의 요청. 없거나 받는 대화가 아니거나 옛 코어면 null 이고, 코어가 답하지 않으면 던진다. busy 는 대화가
 * 일하는 중이라 아직 넣지 못했다는 말이고, 코어는 그동안을 읽지 않은 시간으로 보지 않는다.
 */
export async function readPhoneNotice(o: { url: string; key: string; thread: string; busy: boolean; signal: AbortSignal }): Promise<PhoneNotice | null> {
  return withinLimit(o.signal, async (signal) => {
    const res = await fetch(`${o.url.replace(/\/+$/, '')}/api/watch-waiting?thread=${encodeURIComponent(o.thread)}&${WORDS_QUERY}${o.busy ? '&busy=1' : ''}`, { headers: watchHeaders(o), signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return phoneNotice(((await res.json()) as { phone?: WaitingPhone | null }).phone);
  });
}

/** 그 대화가 지켜볼 작업. 작업에 매이지 않은 읽기 한 번이다. 옛 코어면 null 이고, 코어가 답하지 않으면 던진다. */
export async function readChatWorks(o: { url: string; key: string; chat: string; pid?: string; window?: string; signal: AbortSignal }): Promise<ChatWatchView | null> {
  return withinLimit(o.signal, async (signal) => {
    const res = await fetch(`${o.url.replace(/\/+$/, '')}/api/watch-focus${inboxQuery(o.chat)}`, { headers: watchHeaders(o), signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return chatWorksOf((await res.json()) as Partial<ChatWatchView>);
  });
}

/** 답에 inbox 칸이 없으면 옛 코어다. */
function chatWorksOf(r: Partial<ChatWatchView>): ChatWatchView | null {
  if (typeof r.inbox !== 'boolean') return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(plainId) : []);
  return { works: list(r.works), due: list(r.due), inbox: r.inbox, ...(r.open === true ? { open: true as const } : {}) };
}

class KeyRefused extends Error {}
class WatchApiUnavailable extends Error {}

/** 끝난 결과를 들고 연결을 모두 끊는다. 루프 안의 fetch 와 기다림은 이 신호로 멈춘다. */
class Ending {
  readonly controller = new AbortController();
  result: WatchResult | null = null;
  end(r: WatchResult): WatchResult {
    this.result ??= r;
    this.controller.abort();
    return this.result;
  }
}

/**
 * 코어의 SSE 를 듣다가 AI 의 답이 필요한 옮기기 제안이나 AI 가 아직 읽지 않은 사람의 선택이 생기면 한 줄을 돌려준다. SSE 를 먼저 열고(머리글을 받은 뒤) 그다음
 * 지금 상태를 읽는다. 반대 순서면 그 사이에 생긴 제안을 놓친다. 그 뒤로는 switch 알림마다 상태를 다시 읽는다.
 */
export function runWatch(o: WatchOptions): Promise<WatchResult> {
  return watch(o);
}

/**
 * 어댑터는 시작 결과를 미리 보기만 한다. pending 이 사라지면 다음 작업으로 넘어갈 수 있게 알린다. thread 는 Codex 대화 번호다. 주면 작업의 알림 연결에
 * ?watch=codex&thread=<대화 번호> 를 붙여, 코어가 이 연결을 그 대화의 watcher 로 알아보게 한다(2026-12-08, 화면의 눈 아이콘). held 는 이미 넣은
 * 알림들의 열쇠다. 다시 보내지 않고, 남아 있으면 처리되기를 기다린다.
 */
export function observeWatch(o: WatchOptions, pending?: string, thread?: string, held?: readonly string[]): Promise<WatchResult & WatchObservation> {
  return watch(o, { pending, thread, held });
}

/** aic bridge 가 스스로 깨우는 대화의 지켜보기. wakes 는 읽을 때마다 지금 온 알림 모두를 받고, unsent 는 그 가운데 아직 넣지 않은 것이 있는가다. */
export interface ChatObserver {
  wakes: (wakes: WatchWake[]) => void;
  unsent: (wakes: WatchWake[]) => boolean;
}

/**
 * aic bridge 가 작업 하나를 지켜본다(turn-taking.md 5절). 알림을 찾아도 끝나지 않고 멈출 때까지 다시 잇는다. 키가 거절돼도 나중에 다시 해 본다.
 * code 2 는 코어가 없는 작업이나 휴지통의 작업이라고 답한 것이고, code 3 은 이 방식을 모르는 옛 코어다.
 */
export function observeChat(o: WatchOptions & { chat: string; document: string }, observer: ChatObserver): Promise<WatchResult> {
  return watch({ ...o, retryForMs: Infinity }, { chat: observer });
}

/** 코어가 없는 작업이나 휴지통의 작업이라고 답했는가. 저장소를 열지 못한 것은 나중에 돌아올 수 있어 넣지 않는다. */
const workGone = (r: { error?: string; reason?: string }) => (r.error === 'TARGET_NOT_FOUND' && r.reason !== 'storage_unavailable') || r.reason === 'in_trash';

async function watch(o: WatchOptions, observe?: { pending?: string; thread?: string; held?: readonly string[]; chat?: ChatObserver }): Promise<WatchResult & WatchObservation> {
  /** 지금 잇는 코어의 주소. 코어가 다른 포트로 다시 켜질 수 있어 이을 때마다 다시 정한다. */
  let base = '';
  const resolveBase = () => {
    const url = typeof o.url === 'function' ? o.url() : o.url;
    if (url === null) throw new Error('The core is not up yet');
    base = url.replace(/\/+$/, '');
  };
  const retryMs = o.retryMs ?? 2000;
  const maxRetries = o.maxRetries ?? 5;
  const ending = new Ending();
  const signal = ending.controller.signal;
  const onAbort = () => ending.end(STOPPED);
  if (o.signal?.aborted) return STOPPED;
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = o.timeoutMs !== undefined ? setTimeout(() => ending.end(TIMED_OUT), o.timeoutMs) : undefined;
  const headers = () => watchHeaders(o);
  // Codex 대화의 watcher 는 대화 번호를 붙여, 그 대화가 연 시작할 작업의 결과만 받는다(rawdev 2026-12-09)
  const chatQuery = !observe && o.chat ? `?chat=${encodeURIComponent(o.chat)}` : '';
  const waitingPath = observe?.chat
    ? `watch-waiting${inboxQuery(o.chat!)}&${WORDS_QUERY}`
    : observe
      ? `watch-waiting?${observe.thread ? `thread=${encodeURIComponent(observe.thread)}&` : ''}${WORDS_QUERY}`
      : `waiting${chatQuery ? `${chatQuery}&` : '?'}${WORDS_QUERY}`;
  /** aic watch 가 이미 알린 차례. */
  let toldTurn = o.seenTurn;
  /** 이미 알렸지만 아직 처리되지 않은 것이 있는가. 처리에는 알림이 오지 않으므로 그동안 이따금 다시 읽는다. */
  let recheck = observe?.pending !== undefined;
  /** 지켜보는 작업. 끝날 때 그 작업을 --document 로 붙여 다시 켜라고 적는다(rawdev 2026-12-09). */
  let watched = o.document;
  /**
   * 코어에 닿지 않거나 시간이 다 되어 끝날 때도 지켜본 작업을 적는다(rawdev 2026-12-09). 깨우는 글(code 0)은 글마다 적는다. Codex 쪽(observe)은
   * 다시 켜지 않으므로 붙이지 않는다.
   */
  const finish = <T extends WatchResult>(r: T): T =>
    !observe && watched && (r.code === 3 || r.code === 4) ? { ...r, line: `${r.line} It was watching work ${watched}; when you run it again, add --document ${watched}.` } : r;

  /** aic bridge 가 마지막에 읽은 알림들. */
  let last: WatchWake[] = [];
  const observed = (wakes: WatchWake[], document?: string): (WatchResult & WatchObservation) | null => {
    if (observe?.chat) {
      last = wakes;
      recheck = wakes.some((w) => w.kind === 'turn' || w.kind === 'routine' || w.kind === 'question' || w.kind === 'cursor');
      observe.chat.wakes(wakes);
      return null;
    }
    // 차례는 처리되지 않은 다른 알림이 있어도 먼저 보낸다(turn-taking.md 5절 4번)
    const turn = wakes.find((wake) => wake.kind === 'turn' || wake.kind === 'routine');
    if (turn && turn.key !== observe?.pending) return { code: 0, line: '', document, wake: turn };
    const queued = wakes.some((wake) => wake.key === observe?.pending || observe?.held?.includes(wake.key));
    recheck = queued || observe?.pending !== undefined;
    if (queued) return null;
    if (observe?.pending) return { code: 0, line: '', document };
    return wakes.length ? { code: 0, line: '', document, wake: wakes[0] } : null;
  };

  const getJson = (p: string): Promise<unknown> => {
    const read = async (readSignal: AbortSignal): Promise<unknown> => {
      const res = await fetch(`${base}${p}`, { headers: headers(), signal: readSignal });
      if (res.status === 401) throw new KeyRefused();
      if (res.status === 404 && p.split('?')[0].endsWith('/watch-waiting')) throw new WatchApiUnavailable();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    return observe ? withinLimit(signal, read) : read(signal);
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const t = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    });

  // read_selection 과 list_documents 는 SSE 를 보내지 않는다. 기존 연결을 닫지 않고 수신 여부를 다시 읽는다.
  const refresh = (check: () => Promise<WatchResult | null>) => {
    if (!observe && !o.chat) return undefined;
    let reading = false;
    let closed = false;
    const interval = setInterval(async () => {
      if (!(recheck || observe?.chat?.unsent(last)) || reading || closed || signal.aborted) return;
      reading = true;
      try {
        const found = await check();
        // aic watch 의 읽기는 커서와 시작의 결과를 한 번만 가져가므로, 그사이 연결이 끊겼어도 찾은 것을 버리지 않는다
        if (found && (!closed || !observe)) ending.end(found);
      } catch (e) {
        if (!closed && !observe?.chat && e instanceof KeyRefused) ending.end(BAD_KEY);
        // SSE 가 끊기면 아래의 재연결 경로가 처리한다. 읽기만 실패했다면 다음 주기에 다시 본다.
      } finally {
        reading = false;
      }
    }, 2500);
    return () => {
      closed = true;
      clearInterval(interval);
    };
  };

  /**
   * 작업을 고르지 못했을 때 연 시작할 작업의 결과를 기다린다(032 2.4절 5번). 알리지 않은 결과가 있으면 그것으로 깨우고, 열어 둔 것이 있으면
   * 작업에 매이지 않는 알림 연결을 들으며 기다린다. 둘 다 없으면 null 이다.
   */
  const waitForStart = async (connected: () => void): Promise<WatchResult | null> => {
    const read = async () => (await getJson(`/api/${waitingPath}`)) as { ok: boolean; start?: StartOutcome | null; waiting?: StartOutcome | null };
    const result = (r: Awaited<ReturnType<typeof read>>) => {
      if (observe) {
        if (!r.ok) throw new Error('Could not read the work to start.');
        return observed(r.start ? [startWake(r.start)] : []);
      }
      return r.start ? { code: 0 as const, line: startWakeLine(r.start) } : null;
    };
    const first = await read();
    const initial = result(first);
    if (initial) return initial;
    if (!observe && !first.waiting) return null;
    const res = await fetch(`${base}/api/events`, { headers: headers(), signal });
    if (res.status === 401) throw new KeyRefused();
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    connected();
    const reader = res.body.getReader();
    let stopRefresh: (() => void) | undefined;
    try {
      // 연결을 연 사이에 고른 것을 놓치지 않게 한 번 더 읽는다
      const again = result(await read());
      if (again) return again;
      stopRefresh = refresh(async () => result(await read()));
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new Error('The notification connection was lost');
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          if (block.split('\n').find((line) => line.startsWith('event:'))?.slice('event:'.length).trim() !== 'start') continue;
          const r = result(await read());
          if (r) return r;
        }
      }
    } finally {
      stopRefresh?.();
      reader.cancel().catch(() => undefined);
    }
  };

  /**
   * 사람이 화면에서 마지막으로 연 작업(rawdev 2026-12-07). 코어의 /api/watch-focus 가 대화 번호 없이 주는 것이다. 열린 작업이 없거나 그 칸이 없는
   * 옛 코어면 document 가 null 이다. --chat 의 대화가 아직 받지 않은 차례가 있으면 코어는 그 작업을 준다(from: turn). 질문함에서 그 대화를 깨울 것이 있는 작업(from: question)과 사람이 보낸 것을 그 대화가 받을 작업(from: sent)도 같다. skipped 는 화면에 열렸지만 다른 AI 대화가 create_document 로 열어 코어가 주지 않은 작업이다(rawdev 2026-12-09).
   */
  const screenWork = async (): Promise<{ document: string | null; skipped: string[] }> => {
    const res = await fetch(`${base}/api/watch-focus${chatQuery}`, { headers: headers(), signal });
    if (res.status === 401) throw new KeyRefused();
    if (!res.ok) return { document: null, skipped: [] };
    const r = (await res.json()) as { document?: unknown; from?: unknown; skipped?: unknown };
    const skipped = Array.isArray(r.skipped) ? r.skipped.filter((d): d is string => typeof d === 'string') : [];
    return { document: (r.from === 'screen' || r.from === 'turn' || r.from === 'routine' || r.from === 'question' || r.from === 'sent') && typeof r.document === 'string' ? r.document : null, skipped };
  };

  /**
   * 작업을 고른다. 작업이 하나면 그것이고, 여럿이면 사람이 화면에서 마지막으로 연 작업이다(rawdev 2026-12-07). 고르지 못하면 code 2 의 결과다.
   * 한 번 고르면 사람이 화면에서 다른 작업을 열어도 옮기지 않는다(rawdev 2026-12-09). 같은 코어에 붙은 다른 AI 대화가 새 작업을 화면에 열어도 이
   * 대화의 watch 가 그 작업으로 가지 않게 하려는 것이다. Codex 쪽(observe)은 화면을 보지 않는다. 그 대화의 AI 가 일하는 작업이 화면보다 먼저이고,
   * 그것은 대화 번호를 아는 followFocus 가 정한다.
   */
  const pickDocument = async (): Promise<string | WatchResult> => {
    const docs = (await getJson('/api/documents')) as { id: string; title: string }[];
    if (docs.length === 1) return docs[0].id;
    if (docs.length === 0) return { code: 2, line: 'There is no work. Create a work, then run this again.' };
    const shown = observe ? { document: null, skipped: [] } : await screenWork();
    if (shown.document && docs.some((d) => d.id === shown.document)) return shown.document;
    const list = docs.map((d) => `${d.id} ${d.title}`).join(', ');
    const others = shown.skipped.filter((id) => docs.some((d) => d.id === id));
    if (others.length > 0) {
      const them = others.length === 1 ? `work ${others[0]}` : `works ${others.join(', ')}`;
      return {
        code: 2,
        line: `There are several works (${list}). The person's screen shows ${them}, which another AI conversation started, so this command does not pick ${others.length === 1 ? 'it' : 'them'}. Pick the work you call tools on with --document <work id>.`,
      };
    }
    return { code: 2, line: `There are several works (${list}) and none of them is open on the person's screen. Pick one with --document <work id>.` };
  };

  /** aic bridge 가 이 대화를 스스로 깨우는가. 그러면 이 명령은 아무것도 가져가지 않고 끝난다. 읽지 못하면 아닌 것으로 보고 잇는다. */
  const bridgeWakes = async (): Promise<boolean> => {
    if (observe || !o.chat) return false;
    const res = await fetch(`${base}/api/watch-focus${chatQuery}`, { headers: headers(), signal });
    return res.ok && ((await res.json()) as Partial<ChatWatchView>).inbox === true;
  };

  /** 답의 재료(032 22절 1번). 읽지 못하면 null 이고, 그때는 예전 한 줄로 깨운다. 멈춘 것만 그대로 던진다. */
  const waitingOf = async (documentId: string): Promise<WaitingAnswer | null> => {
    try {
      const w = (await getJson(`/api/documents/${encodeURIComponent(documentId)}/${waitingPath}`)) as (WaitingAnswer & { ok: true }) | { ok: false };
      if (!w.ok || typeof w.latest !== 'string' || !Array.isArray(w.pending)) return null;
      return cleanWaiting(documentId, w);
    } catch (e) {
      if (observe || signal.aborted) throw e;
      return null;
    }
  };

  /**
   * 차례를 알리고 끝날 때 다시 켜라고 적는 명령. 글이 다른 일보다 이것을 먼저 하라고 하므로, 새 명령은 아직 처리되지 않은 같은 차례를 읽는다. 그것으로
   * 곧바로 다시 끝나지 않게 이미 알린 차례를 붙인다.
   */
  const restartCommand = (documentId: string, key?: string) =>
    `${o.command ?? 'aic watch'}${o.chat ? ` --chat ${o.chat}` : ''}${o.window ? ` --window ${o.window}` : ''} --document ${documentId}${key ? ` --seen-turn ${key}` : ''}`;

  /**
   * 지금 상태를 읽는다. 깨울 제안이나 AI 가 아직 읽지 않은 사람의 선택이 있거나 작업을 읽지 못하면 결과를, 아니면 null 이다.
   * 둘이 함께 있으면 제안이 먼저다. 사람이 화면에서 옮기기의 답을 기다리기 때문이다. 선택은 답한 뒤 다시 켠 명령이 깨운다. 연 시작할 작업의
   * 결과는 제안 다음이다.
   */
  const check = async (documentId: string): Promise<WatchResult | null> => {
    // 새 코어는 /waiting 하나에 열린 옮기기 제안까지 싣는다(032 22절 7번). 그 칸이 없는 옛 코어이거나 /waiting 을 읽지 못했을 때만
    // /instances 를 따로 읽는다. 원격 DB 에서는 읽기 한 번이 1초 남짓이라 깨우기가 그만큼 늦어진다.
    type InstancesRead = { ok: boolean; proposal?: SwitchProposalView | null; summary?: string; error?: string; reason?: string };
    const waiting = await waitingOf(documentId);
    // 코어는 aic bridge 가 스스로 깨우는 대화의 이 명령에 아무것도 주지 않는다
    if (!observe && waiting?.inbox) return ALREADY_WOKEN;
    const r: InstancesRead =
      waiting?.proposal !== undefined ? { ok: true, proposal: waiting.proposal } : ((await getJson(`/api/documents/${encodeURIComponent(documentId)}/instances`)) as InstancesRead);
    if (!r.ok && observe?.chat && !workGone(r)) throw new Error('Could not read the work.');
    if (!r.ok) return { code: 2, line: `Could not read work ${documentId}: ${r.summary ?? 'unknown reason'}` };
    if (observe) {
      if (!waiting) throw new Error('Could not read the notifications of the work.');
      return observed(wakesIn(documentId, waiting, r.proposal), documentId);
    }
    // 이 대화의 차례가 먼저다(turn-taking.md 5절 5번). 편지함에 넣었으면 끝나지 않고 다른 알림도 계속 본다. 권한 확인을 건너뛰는 대화는 편지함의 글을
    // 붙잡아 둘 수 있어, 두 번째부터는 끝나는 것으로 깨운다
    const turn = waiting?.turn;
    if (turn && turnKey(turn) !== toldTurn) {
      const key = turnKey(turn);
      const sent = turn.wake === (turn.first ?? 1) && o.inbox ? await o.inbox.send(turnWakeText(documentId, turn)) : false;
      if (!sent) return { code: 0, line: turnWakeText(documentId, turn, { restart: restartCommand(documentId, key) }) };
      toldTurn = key;
    }
    // 읽지 못한 것은 다음 알림(없으면 5분 뒤의 새 연결)까지 두지 않고 곧 다시 읽는다. 그사이 온 차례를 놓치지 않게 한다
    recheck = !!turn || (o.chat !== undefined && waiting === null);
    if (waiting?.routine) return { code: 0, line: routineWakeText(documentId, waiting.routine) + ' After responding, restart ' + restartCommand(documentId) };
    // 질문함의 답과 사람의 질문은 차례 다음이다(questions.md 4절). /waiting 이 이미 가져갔고, 그 답에는 커서와 시작의 결과가 없다
    if (waiting?.questions) return { code: 0, line: questionWakeText(documentId, waiting.questions, { restart: restartCommand(documentId) }) };
    // /waiting 이 커서의 깨우기를 이미 가져갔으므로 다른 것보다 먼저 알린다(rawdev 2026-12-09). 커서를 켠 코어에는 AI 의 답을 기다리는 제안이 없다
    if (waiting?.cursor) return { code: 0, line: cursorWakeLine(documentId, waiting.cursor) };
    if (needsAiAnswer(r.proposal)) return { code: 0, line: wakeLine(documentId, r.proposal!, waiting) };
    if (waiting?.start) return { code: 0, line: startWakeLine(waiting.start, documentId, o.chat !== undefined) };
    if (waiting?.selection) return { code: 0, line: selectionWakeLine(documentId, waiting.selection, waiting) };
    return null;
  };

  /** check 를 한 번에 하나씩 한다. 알림과 다시 읽기가 겹쳐 같은 차례를 두 번 넣지 않게 한다. */
  let checking: Promise<unknown> = Promise.resolve();
  const checkInTurn = (documentId: string): Promise<WatchResult | null> => {
    const run = () => check(documentId);
    const next = checking.then(run, run);
    checking = next;
    return next;
  };

  /** 연결이 끊길 때까지 듣는다. 깨울 결과가 있으면 그것을, 끊기면 null 이다. 이어진 뒤에는 failures 를 0 으로 돌린다. */
  const listen = async (documentId: string, connected: () => void): Promise<WatchResult | null> => {
    const mark = observe?.chat ? inboxQuery(o.chat!) : observe?.thread ? `?watch=codex&thread=${encodeURIComponent(observe.thread)}` : chatQuery;
    const res = await fetch(`${base}/api/documents/${encodeURIComponent(documentId)}/events${mark}`, { headers: headers(), signal });
    if (res.status === 401) throw new KeyRefused();
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    if (!observe) connected();
    const reader = res.body.getReader();
    let stopRefresh: (() => void) | undefined;
    try {
      const first = await checkInTurn(documentId);
      if (first) return first;
      if (observe) connected();
      stopRefresh = refresh(() => checkInTurn(documentId));
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
        let cut: number;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          // 종류 없는 알림은 revision 이다. 옮기기 제안, 사람의 선택, 시작할 작업, 커서를 쥔 쪽이 바뀐 알림만 본다. 커서는 [Allow] 로 이 대화에
          // 넘어온 것을 깨운다(rawdev 2026-12-09). turn 은 토론의 차례가 바뀐 알림이고, question 은 질문함의 것을 전할 때가 된 알림이다
          const kind = block.split('\n').find((line) => line.startsWith('event:'))?.slice('event:'.length).trim();
          if (kind !== 'switch' && kind !== 'selection' && kind !== 'start' && kind !== 'cursor' && kind !== 'turn' && kind !== 'routine' && kind !== 'question') continue;
          const found = await checkInTurn(documentId);
          if (found) return found;
        }
      }
    } finally {
      stopRefresh?.();
      reader.cancel().catch(() => undefined);
    }
  };

  try {
    let failures = 0;
    /** 이어서 실패하는 동안 기다린 시간의 합. 시계로 재지 않아 컴퓨터가 잠들었던 시간은 들지 않는다. */
    let waited = 0;
    for (;;) {
      try {
        resolveBase();
        if (await bridgeWakes()) return ending.end(ALREADY_WOKEN);
        if (!watched) {
          const picked = await pickDocument();
          if (typeof picked !== 'string') {
            // 작업을 고르지 못해도 연 시작할 작업이 있으면 그 결과를 기다린다
            const started = await waitForStart(() => {
              failures = 0;
            });
            return finish(ending.end(started ?? picked));
          }
          watched = picked;
        }
        const found = await listen(watched, () => {
          failures = 0;
        });
        if (found) return finish(ending.end(found));
      } catch (e) {
        if (signal.aborted) return finish(ending.result ?? STOPPED);
        if (e instanceof KeyRefused && !observe?.chat) return finish(ending.end(BAD_KEY));
        if (e instanceof WatchApiUnavailable) return ending.end({ code: 3, line: 'This core does not support aic watch --thread. Update the core and aic together.' });
        failures += 1;
        if (failures === 1) waited = 0;
        // 처음 잇기에 더해 maxRetries 번(retryForMs 를 주었으면 그 시간만큼) 다시 이어 봐도 안 되면 그만둔다.
        if (o.retryForMs === undefined ? failures > maxRetries : waited >= o.retryForMs) return finish(ending.end(UNREACHABLE));
      }
      if (signal.aborted) return finish(ending.result ?? STOPPED);
      const pause = o.retryForMs === undefined ? retryMs : Math.min(retryMs * 1.5 ** Math.max(0, failures - 1), retryMs * 5);
      waited += pause;
      await sleep(pause);
      if (signal.aborted) return finish(ending.result ?? STOPPED);
    }
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    ending.controller.abort();
  }
}

/** 지켜볼 작업을 정한 까닭. AI 가 도구를 부른 작업, 사람이 화면에서 연 작업, 토론의 차례가 온 작업, 질문함에서 이 대화를 깨울 작업, 사람이 화면에서 보낸 것을 이 대화가 받을 작업. */
export type WorkFrom = 'ai' | 'screen' | 'turn' | 'routine' | 'question' | 'sent';

/**
 * 이 Codex 대화의 AI 가 지금 일하는 작업을 코어에서 읽고(/api/watch-focus), 작업에 매이지 않는 알림 연결의 focus 알림마다 다시 읽는다.
 * AI 가 아직 작업 도구를 부르지 않았으면 코어는 사람이 화면에서 마지막으로 연 작업을 준다(from: screen, rawdev 2026-12-07). AI 의 작업이 생기면
 * 그것이 먼저이고, 그 뒤로는 화면에서 다른 작업을 열어도 바뀌지 않는다. 작업이나 from 이 바뀌면 change 를 부른다. 화면에서 고른 작업과 같은
 * 작업의 도구를 AI 가 불러도(from 만 바뀌어도) 알린다. 화면의 것은 옮기지 않고 AI 의 것은 옮기므로 부르는 쪽이 둘을 가린다(rawdev 2026-12-09).
 * 이 대화가 아직 받지 않은 토론의 차례가 있으면 코어는 그 작업을 먼저 준다(from: turn, turn-taking.md 5절 4번). 질문함에서 이 대화를 깨울 것이 있는 작업은 그다음이다(from: question, questions.md 4절 7번).
 * 사람이 화면에서 보낸 것을 이 대화가 받을, 아직 읽지 않은 작업이 그다음이다(from: sent, chat-receiver.md 2절).
 * 옛 코어라 그 주소가 없으면 known(false) 를 부르고 그만둔다. 연결이 끊기면 다시 잇는다.
 * thread 대신 chat 을 주면 aic bridge 의 지켜보기다(turn-taking.md 5절). change 대신 works 가 지켜볼 작업들을 받고, start 는 이었을 때와 시작할 작업의
 * 알림마다 불린다. 다시 잇는 간격은 다섯 배까지 는다. 답에 inbox 칸이 없으면 옛 코어다.
 * phone 은 Codex 의 watcher 가 이었을 때와 휴대폰의 요청을 다시 읽으라는 알림마다 불린다(phone-link.md 5절).
 */
export async function followFocus(
  o: { url: string | (() => string | null); key: string | (() => string | null); thread?: string; chat?: string; pid?: string; window?: string; signal: AbortSignal; retryMs?: number },
  on: { change?: (document: string, from: WorkFrom) => void; works?: (v: ChatWatchView) => void; start?: () => void; phone?: () => void; known: (yes: boolean) => void },
): Promise<void> {
  const id = o.chat ?? o.thread!;
  // 같은 대화를 더 나중에 연 창이 있으면 코어는 이 창을 자기만의 번호로 부른다(WINDOW_HEADER)
  const own = windowOf(o.window)?.own;
  const query = o.chat ? inboxQuery(o.chat) : `?thread=${encodeURIComponent(o.thread!)}`;
  const retryMs = o.retryMs ?? 2000;
  let base = '';
  const headers = () => watchHeaders(o);
  let last: string | null = null;
  /** 읽고 바뀌었으면 알린다. 옛 코어면 false 다. from 이 없는 옛 코어의 답은 AI 의 작업이다. */
  const read = async (): Promise<boolean> => {
    const ask = async (signal: AbortSignal) => {
      const res = await fetch(`${base}/api/watch-focus${query}`, { headers: headers(), signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { document?: string | null; from?: string | null } & Partial<ChatWatchView>;
    };
    const r = await (o.chat ? withinLimit(o.signal, ask) : ask(o.signal));
    if (!r) return false;
    if (o.chat) {
      const v = chatWorksOf(r);
      if (v) on.works?.(v);
      return v !== null;
    }
    const document = r.document ?? null;
    const from = r.from === 'screen' || r.from === 'turn' || r.from === 'routine' || r.from === 'question' || r.from === 'sent' ? r.from : 'ai';
    if (document && `${from} ${document}` !== last) {
      last = `${from} ${document}`;
      on.change?.(document, from);
    }
    return true;
  };
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        o.signal.removeEventListener('abort', done);
        resolve();
      };
      const t = setTimeout(done, ms);
      o.signal.addEventListener('abort', done, { once: true });
    });
  let told = false;
  let failures = 0;
  while (!o.signal.aborted) {
    try {
      const url = typeof o.url === 'function' ? o.url() : o.url;
      if (url === null) throw new Error('The core is not up yet');
      base = url.replace(/\/+$/, '');
      const res = await fetch(`${base}/api/events${query}`, { headers: headers(), signal: o.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      try {
        // 연결을 연 뒤에 읽는다. 반대 순서면 그 사이의 바뀜을 놓친다
        const supported = await read();
        // 옛 코어로 바뀌었을 수 있으므로 aic bridge 에는 옛 코어라는 것을 언제든 알린다
        if (!told || (o.chat && !supported)) {
          told = true;
          on.known(supported);
        }
        if (!supported) return;
        failures = 0;
        on.start?.();
        on.phone?.();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) throw new Error('The notification connection was lost');
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
          let cut: number;
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const lines = buffer.slice(0, cut).split('\n');
            buffer = buffer.slice(cut + 2);
            const kind = lines.find((l) => l.startsWith('event:'))?.slice('event:'.length).trim();
            const data = lines.find((l) => l.startsWith('data:'))?.slice('data:'.length).trim();
            // 이 대화의 AI 가 작업을 바꿨거나(data 는 대화 번호), 사람이 화면에서 다른 작업을 열었다(data 는 screen)
            if (kind === 'focus' && (data === id || (own && data === own) || (data === 'screen' && !o.chat))) await read();
            if (kind === 'start') on.start?.();
            if (kind === 'phone' && data === id) on.phone?.();
          }
        }
      } finally {
        reader.cancel().catch(() => undefined);
      }
    } catch {
      if (o.signal.aborted) return;
    }
    failures += 1;
    await pause(o.chat ? Math.min(retryMs * 1.5 ** (failures - 1), retryMs * 5) : retryMs);
  }
}

/**
 * AI 가 셸에 그대로 넣을 watch 명령 한 줄. bridgeCommand 처럼 기본값과 다른 포트와 데이터 폴더만 붙인다. 포트 0 은 실제
 * 포트를 모르므로 붙이지 않는다(watch 는 run.json 의 주소를 먼저 읽는다). 경로의 역슬래시는 슬래시로 바꾸고 인자마다
 * 큰따옴표로 감싸서 bash 와 Git Bash 에서 그대로 돈다.
 */
export function watchCommand(l: Layout, port: number, data: string): string {
  const args = [process.execPath, ...l.nodeArgs, 'watch'];
  if (port !== DEFAULT_PORT && port !== 0) args.push('--port', String(port));
  if (path.resolve(data) !== path.resolve(defaultDataDir())) args.push('--data', data);
  return args.map((a) => `"${a.replace(/\\/g, '/')}"`).join(' ');
}
