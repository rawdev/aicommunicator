// 여러 AI 대화가 번갈아 쓰기(turn-taking.md). 사람이 시작을 허락한 토론의 횟수, 차례, 멈추기, 깨우기만 안다. 글의 내용과 플러그인은 모른다. 엔진, HTTP,
// MCP 를 부르지 않고, 저장과 커서와 알림은 부른 쪽이 준 것으로만 한다. AI 에게 가는 글은 text.ts 에 있다.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { revisionSeq, type BackgroundCause, type BackgroundEngine, type BackgroundPays, type BackgroundView, type LimitedTurnsView, type OperationFail, type OperationOk, type RevisionId, type TalkChoice, type TalkTeam, type TalkView, type TurnAnswer, type TurnEndReason, type TurnMemberView, type TurnPart, type TurnPartyView, type TurnPost, type TurnQuiet, type TurnReport, type TurnRequest, type TurnSettings, type TurnSetup, type TurnsView, type TurnTalkView, type WaitingTurn } from '@aic/protocol';
import type { CallContext } from '@aic/plugin-sdk';
import { doingLine } from '../activity/activity.ts';
import { sameName, type StartedTalk } from '../activity/receivers.ts';
import { appKind, appTitle, cursorQuietMs } from '../cursor/cursor.ts';
import { AicError } from '../engine/engine.ts';
import { realClock, type ShowClock } from '../show/show.ts';
import { askedTalk, changedTalk, chosenTalk, talkResult, type EndedTalk } from '../talks/talks.ts';
import type { TalkTurn, TurnRoles } from '../talks/text.ts';
import { BACKGROUND_AIS, BACKGROUND_ENGINES, effortsFor, isRunChat, newRunChat, pickedRun, readyRun, type BackgroundStatus, type RunMember, type RunPick, type RunTurns } from './background.ts';
import { BACKGROUND_REFUSALS } from './background-text.ts';
import { approveBackground, backgroundPolicy, checkApprovals, checkGrant, noPermissions, sameApprovedFolder, type BackgroundLogin, type PermissionScope } from '../background/permissions.ts';
import { backgroundFiles } from '../background/files.ts';
import { appAsked, appChats, namedChat, type OpenChat } from './chats.ts';
import { abandoned, backgroundFolder, checkReport, jointGate, jointHalted, jointNow, jointOnly, jointRefusal, jointSettings, jointShown, jointTurn, madeOf, measure, missingOf, newJoint, notChecked, outcomeOf, passed, reported, reporterOut, startedJoint, type JointSettings, type JointWant, type ScreenChanges } from './joint.ts';
import { JOINT_KEEP_MAKE, JOINT_REFUSALS, JOINT_WAITS, jointBlock, jointPlace } from './joint-text.ts';
import { askedChats, askedTeam, askedTexts, chosenSetup, teamTexts, withAsked, type AskedTexts, type RoleTexts } from './setup.ts';
import { MemoryTurnStore, type Exchange, type HeldTurn, type TurnMember, type TurnParty, type TurnRecord, type TurnStore } from './store.ts';
import { backText, endedNote, endedText, jointAsked, moreText, newChatLines, pasteLine, quietBlock, STATE_NOTES, TURN_NOTES, TURN_REFUSALS, yourTurnNote } from './text.ts';

/**
 * 차례를 받은 대화가 조용하면 한 번 더 깨우기까지(turn-taking.md 5절 2번)와, 조용한 참가자를 어떻게 할지 진행 대화에게 묻기까지(7절, rawdev 2026-12-26). AIC 는 멈춘 AI 와 오래 계산하는 AI 를
 * 가리지 못하므로 스스로 빼지 않는다. 멈춘 것이 확실한 대화(닫힌 창, 실패한 백그라운드 AI)는 TURN_SILENT_MS 에, 나머지는 LONG_SILENT_MS 에 뺀다.
 */
export const TURN_REMIND_MS = 5 * 60 * 1000;
export const TURN_SILENT_MS = 30 * 60 * 1000;
export const LONG_SILENT_MS = 12 * 60 * 60 * 1000;
/**
 * 함께 작업의 시간(joint-work.md). 고치고 시험하는 차례는 길고, 앱의 권한 창에서 사람을 기다리는 것은 AIC 에 보이지 않는다. 그래서 만드는 쪽과 진행 대화는 밤새 기다린다.
 * 닫힌 대화창은 답을 기다리는 것일 수 없으므로 TURN_SILENT_MS 를 그대로 쓴다. note 는 화면이 조용하다고 알리기까지다.
 */
export const JOINT_REMIND_MS = 20 * 60 * 1000;
export const JOINT_NOTE_MS = 10 * 60 * 1000;
export const JOINT_CHECK_SILENT_MS = 60 * 60 * 1000;
export const JOINT_SILENT_MS = LONG_SILENT_MS;
/** 차례를 쥔 대화의 창이 닫혔는지 다시 보는 간격. 닫힌 것은 알림이 오지 않는다. */
const LOOK_MS = 5 * 60 * 1000;
/** 끝난 함께 작업에서 고치던 대화의 화면 쓰기를 처음 거절한 때부터 거절하는 시간. 그 뒤에 다시 보낸 것은 거절을 읽고 보낸 것으로 본다. */
const JOINT_HALT_MS = 5000;
/** 도구를 부른 때를 파일에 적는 간격. 읽을 때마다 파일을 다시 쓰지 않게 한다. 꺼졌다 켜지면 시계가 이만큼 이를 수 있다. */
const CALL_SAVE_MS = 60 * 1000;
/** 파일에 쓰지 못했을 때 다시 쓰는 간격. */
const RETRY_SAVE_MS = 2 * 1000;
/** 끝난 토론의 기록을 작업에 적지 못했을 때 다시 적는 간격. */
export const TALK_RETRY_MS = 10 * 1000;
export const TURN_MEMBERS_MAX = 4;
export const TURN_ROUNDS_MAX = 10;
/** 긴 토론의 횟수(rawdev 2026-12-24). 시작할 때는 11 부터 99 까지가 없다. AI 는 사용자가 100 이라고 말했을 때만 요청한다. 도는 동안 한 번에 더할 수 있는 가장 큰 수이기도 하다. */
export const TURN_ROUNDS_LONG = 100;
export const TURN_ROUNDS_DEFAULT = 5;
export const TURN_NAME_MAX = 20;
export const TURN_TOPIC_MAX = 200;
/** 주제에 받지 않는 글자. 제어 글자와, 태그 글자와 방향 바꾸기와 폭이 없는 글자처럼 보이지 않는 글자다. watch.ts 와 host.js 도 같은 것을 쓴다. */
const TURN_TOPIC_HIDDEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u;
/** 깨우는 글에 싣는 record 의 수. 넘으면 앞의 것만 싣는다. */
const POST_RECORDS_MAX = 20;
/** 줄의 코드에 쓰는 글자. 헷갈리는 0, 1, i, l, o 는 뺐다. */
const CODE_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const CODE_LENGTH = 6;
/**
 * 대화마다 적어 두는 받아들인 요청의 수. 다시 온 요청에 같은 답을 주는 데만 쓰고, 대화는 답을 받지 못한 마지막 요청을 다시 보낸다. 모두 두면 긴 토론에서
 * 차례마다 쓰는 파일이 끝없이 커진다. 버린 요청이 다시 와도 엔진이 앞서 저장한 revision 을 주어 옛 요청으로 거절된다. 글을 저장하지 않는 TurnQuiet 는 그렇게 가릴 수 없어 따로, 더 많이 둔다.
 */
const REQUESTS_KEPT = 3;
/** 시작을 기다리는 동안 두는 수와, 도는 동안 두는 TurnQuiet 의 수. 글 없이 고친 요청(change)은 revision 으로 가릴 수 없어, 늦게 다시 온 옛 요청이 설정을 되돌리거나 새 차례를 건너뛰지 않게 더 둔다. */
const REQUESTS_KEPT_WAITING = 30;

/** turn 요청을 보낸 대화. chat 은 모르면 null, session 은 MCP 세션, app 은 initialize 의 앱 이름, watch 는 이 작업을 지켜볼 aic watch 명령이다. */
export interface TurnCaller {
  chat: string | null;
  session: string | null;
  app: string;
  local: boolean;
  watch: string | null;
}

/** 요청이 하는 일의 겉모양. steps 는 조작의 수, plugin 은 플러그인 조작이 있는가다. */
export interface TurnCall {
  requestId: string;
  turn: TurnRequest;
  steps: number;
  plugin: boolean;
}

/** 저장할 때 엔진에 건넬 것(RequestContext 의 같은 이름). */
export interface TurnFacts {
  writer?: CallContext['writer'];
  turn?: CallContext['turn'];
  turnBase?: RevisionId;
}

/** 이 요청을 처리하는 데 드는 바깥일. save 의 replayed 는 다시 온 요청이라 앞의 답을 돌려줄 때 그 revision 이다. */
export interface TurnIo {
  save(facts: TurnFacts): Promise<{ out: OperationOk | OperationFail; replayed: RevisionId | null }>;
  /** 저장하지 않는 요청(join, 빈 ask)의 답에 쓸 지금의 작업. editing 은 빈 ask 가 화면을 주었으면 그 화면이다. */
  work(): Promise<TurnWork & { editing: string }>;
  /** 이 대화의 커서를 돌려준다. */
  release(): void;
  /** after 번 뒤에 토론의 화면(screen) 말고 다른 화면이 바뀌었는가. 함께 작업의 차례를 넘길 때만 부른다. */
  screens?(after: number, screen: string): Promise<ScreenChanges>;
}

/** 도구가 받은 turn 칸. */
type RawTurn = { do: TurnRequest['do']; topic?: string; members?: string[]; to?: string[]; rounds?: number; as?: string; agree?: boolean; after?: string; words?: string[]; leaves_out?: Array<{ what: string; why: string }>; result?: { answer: string; aside?: Array<{ what: string; why: string }>; unchecked?: string }; team?: string; jobs?: Array<{ name: string; job: string }>; rules?: string; chats?: TurnSettings['chats']; folder?: string; make?: TurnSettings['make']; task?: 'make' | 'check' } & TurnReport;

/**
 * apply_operation 의 turn 칸을 읽는다. 도구의 칸은 do 마다 갈라지지 않은 객체 하나라서(갈래가 있는 모양을 읽지 못하는 대화창이 있다) do 에 맞는 칸인지는
 * 여기서 본다.
 */
export function turnRequest(raw: RawTurn): TurnRequest {
  const FIELDS: Record<TurnRequest['do'], string[]> = { wait: ['to'], skip: ['to'], drop: ['to'], back: ['to'], more: ['rounds'], ask: ['topic', ...SETTINGS], change: ['topic', ...SETTINGS], join: ['as'], give: ['to', 'task', ...REPORT], answer: ['agree', ...REPORT], finish: ['result', ...REPORT] };
  const extra = Object.entries(raw).find(([k, v]) => k !== 'do' && v !== undefined && !FIELDS[raw.do].includes(k));
  if (extra) throw invalid(`turn { do: "${raw.do}" } does not take ${extra[0]}`);
  switch (raw.do) {
    case 'ask':
      if (raw.topic === undefined || (!raw.members && raw.team === undefined)) throw invalid('turn { do: "ask" } needs topic and members');
      // words 가 빠진 것과 팀만 준 것은 ask 가 온전한 모양을 적어 거절한다
      return { do: 'ask', topic: raw.topic, ...settingsOf(raw) };
    case 'change': {
      const settings = settingsOf(raw);
      if (raw.topic === undefined && !Object.keys(settings).length) throw invalid('turn { do: "change" } needs at least one setting that your user wants different: topic, members, to, rounds, after, words, leaves_out, team, jobs, rules, chats or folder. This request changed nothing');
      return { do: 'change', ...(raw.topic !== undefined ? { topic: raw.topic } : {}), ...settings };
    }
    case 'join':
      if (raw.as === undefined) throw invalid('turn { do: "join" } needs as: the name and code from the line the person copied, or the name of a free role');
      return { do: 'join', as: raw.as };
    case 'give':
      if (!raw.to) throw invalid('turn { do: "give" } needs to, the names of the members');
      return { do: 'give', to: raw.to, ...(raw.task !== undefined ? { task: raw.task } : {}), ...reportOf(raw) };
    case 'wait':
    case 'skip':
    case 'drop':
    case 'back':
      if (!raw.to?.length) throw invalid(`turn { do: "${raw.do}" } needs to, the names of the members`);
      return { do: raw.do, to: raw.to };
    case 'more':
      return { do: 'more', rounds: moreRounds(raw.rounds) };
    case 'answer':
      return { do: 'answer', ...(raw.agree !== undefined ? { agree: raw.agree } : {}), ...reportOf(raw) };
    default:
      return { do: 'finish', ...(raw.result ? { result: raw.result } : {}), ...reportOf(raw) };
  }
}

const SETTINGS = ['members', 'to', 'rounds', 'after', 'words', 'leaves_out', 'team', 'jobs', 'rules', 'chats', 'folder', 'make'];
/** 함께 작업에서 글과 함께 알리는 칸(TurnReport). */
const REPORT = ['changed', 'ran', 'check'];
const reportOf = ({ changed, ran, check }: RawTurn): TurnReport => ({ ...(changed !== undefined ? { changed } : {}), ...(ran !== undefined ? { ran } : {}), ...(check !== undefined ? { check } : {}) });
/** 요청에 적힌 설정만. 도구의 칸 이름은 leaves_out 만 다르다. */
function settingsOf(raw: RawTurn): TurnSettings {
  personRounds(raw.rounds);
  const { members, to, rounds, after, words, leaves_out: leavesOut, team, jobs, rules, chats, folder, make } = raw;
  return Object.fromEntries(Object.entries({ members, to, rounds, after, words, leavesOut, team, jobs, rules, chats, folder, make }).filter(([, v]) => v !== undefined));
}

/** 횟수의 검사. 사람이 화면에서 고른 것과 AI 의 요청에 함께 쓴다. 고르지 않았으면 undefined 다. */
export function personRounds(raw: unknown): number | undefined {
  if (raw === undefined || raw === TURN_ROUNDS_LONG || (Number.isInteger(raw) && (raw as number) >= 1 && (raw as number) <= TURN_ROUNDS_MAX)) return raw as number | undefined;
  throw invalid(`rounds is a whole number from 1 to ${TURN_ROUNDS_MAX}, or ${TURN_ROUNDS_LONG}`);
}

/** 도는 동안 한 번에 더할 횟수의 검사. 사람의 버튼과 AI 의 요청에 함께 쓴다. 늘릴 때마다 사람이 정하므로 합계의 한도는 없다(rawdev 2026-12-30). */
function moreRounds(raw: unknown): number {
  if (Number.isInteger(raw) && (raw as number) >= 1 && (raw as number) <= TURN_ROUNDS_LONG) return raw as number;
  throw invalid(`To add rounds, rounds is how many more each member gets: a whole number from 1 to ${TURN_ROUNDS_LONG}. This request changed nothing`);
}

/** 사람이 화면에서 고른 대화 하나. app 은 대화창의 이름이다(Claude Code, Codex). */
export interface PickedChat {
  chat: string;
  app: string;
  /** 지금 이 작업을 쓰는 대화인가. 다른 작업에서 역할을 맡았던 대화(elsewhere)에만 있다. */
  here?: boolean;
}

/** 토론을 요청하거나 시작할 때 읽는 지금의 작업. people 은 이 작업에 든 사람의 이름, talks 는 끝난 토론의 기록이다. */
export interface TurnWork {
  latest: RevisionId;
  storage: string;
  createdAt: string;
  people: string[];
  talks: TalkView[];
}

export type TurnReply = (OperationOk | OperationFail | { ok: true; revision: RevisionId; summary: string }) & { turn?: TurnAnswer };

/** 커서 때문에 거절된 쓰기의 까닭(engine.ts 의 cursorGate). 사람의 커서를 기다리는 것인지 다른 AI 대화를 기다리는 것인지다. */
export function cursorWait(out: { ok: boolean; reason?: string }): 'person' | 'ai' | null {
  if (out.ok) return null;
  if (out.reason === 'cursor_with_other_ai') return 'ai';
  return out.reason === 'cursor_with_person' || out.reason === 'cursor_taken' || out.reason === 'cursor_request_declined' ? 'person' : null;
}

const refuse = (reason: string, text: string) => new AicError('INVALID_STATE', text, reason);
const invalid = (text: string) => new AicError('INVALID_INPUT', text);
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
const live = (e: Exchange) => e.state !== 'ended';
const present = (e: Exchange) => e.members.filter((m) => m.dropped === null);
const partiesOf = (e: Exchange): TurnParty[] => [e.control, ...e.members];
const partyOf = (e: Exchange, chat: string) => partiesOf(e).find((p) => p.chat === chat) ?? null;
/** 도는 중에 역할을 다른 대화에 넘긴 대화면 그 기록. */
const replacedOf = (e: Exchange, chat: string) => e.replaced?.find((r) => r.chat === chat) ?? null;
const isMember = (e: Exchange, p: TurnParty): p is TurnMember => p !== e.control;
/** 답을 기다리는 차례를 쥐었는가. 건너뛴 차례는 쥐고 있어도 기다리지 않는다. */
const awaited = (p: TurnParty) => p.turn !== null && !p.turn.skipped;
const waitingOn = (e: Exchange) => e.members.filter(awaited);
/** 남은 횟수. 답한 것과 건너뛰어 답 없이 쓴 것을 뺀다. 그래서 건너뛰기와 맡기기를 되풀이해도 끝이 있다. */
const used = (m: TurnMember) => m.answers + (m.skips ?? 0);
const leftOf = (e: Exchange, m: TurnMember) => Math.max(0, e.rounds - used(m));
/** 시작할 때의 횟수. 고를 수 있는 값은 1 부터 10 과 100 뿐이라, 새 토론이나 팀의 설정으로 다시 쓸 때는 늘린 것을 뺀다. added 칸이 틀려 버렸으면 가장 가까운 값이다. */
const startRounds = (e: Exchange) => {
  const n = e.rounds - (e.added ?? 0);
  return n > TURN_ROUNDS_MAX && n !== TURN_ROUNDS_LONG ? TURN_ROUNDS_MAX : n;
};
const isQuiet = (turn: TurnRequest): turn is TurnQuiet => turn.do === 'wait' || turn.do === 'skip' || turn.do === 'drop' || turn.do === 'back';
/** 받아들인 요청을 적을 때의 do(store 의 TurnRecord). */
const recordedDo = (turn: TurnRequest): TurnRecord['do'] => (turn.do === 'change' ? 'ask' : isQuiet(turn) || turn.do === 'more' ? 'give' : turn.do);
/** 그 요청이 조용한 참가자를 정했거나 횟수를 늘린 것이면 함께 적는 칸. */
const recordedQuiet = (turn: TurnRequest): Pick<TurnRecord, 'quiet' | 'back' | 'more'> => (turn.do === 'more' ? { more: turn.rounds } : !isQuiet(turn) ? {} : turn.do === 'back' ? { back: true } : { quiet: turn.do });
/** 만드는 차례를 쥔 참가자의 이름. */
const makersOf = (e: Exchange) => (e.joint?.task === 'make' ? e.members.filter((m) => m.turn).map((m) => m.name) : []);
/** 역할을 비운다. */
const vacate = (m: TurnMember) => {
  Object.assign(m, { chat: null, app: null, joinedBy: null });
  delete m.before;
  delete m.pick;
  delete m.asked;
  delete m.opening;
  delete m.run;
};
/** 백그라운드 참가자의 프로그램. 파일의 run 칸이 틀려 버렸으면 앱의 이름으로 안다. */
const engineOf = (m: TurnMember): BackgroundEngine => m.run?.engine ?? BACKGROUND_ENGINES.find((x) => BACKGROUND_AIS[x].app === m.app) ?? 'claude';
/** 역할을 백그라운드 AI 에게 맡긴다. 같은 프로그램에 이미 맡겼으면 모델과 강도만 바꾼다. */
const runBackground = (m: TurnMember, { engine, model, effort, permissions }: RunPick) => {
  const keep = isRunChat(m.chat) && engineOf(m) === engine;
  const chat = keep ? m.chat : newRunChat();
  const requested = permissions ?? (keep ? m.run?.permissions : undefined);
  vacate(m);
  Object.assign(m, { chat, app: BACKGROUND_AIS[engine].app, joinedBy: 'line', run: { engine, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(requested ? { permissions: requested } : {}), starts: 0 } });
};
// 화면에 실제 대화 번호나 로그인 정보를 보내지 않는다.
const roleId = (m: TurnMember) => createHash('sha256').update(m.chat!).digest('hex').slice(0, 32);
const targetFor = (e: Exchange, m: TurnMember, login: BackgroundLogin): PermissionScope => ({
  document: e.document, owner: e.id, role: roleId(m), kind: 'discussion', engine: engineOf(m),
  model: m.run?.model ?? null, effort: m.run?.effort ?? null, account: login.account, pays: login.pays,
});
/** 백그라운드 AI 가 맡은 역할. 조용해서 빠진 것도 든다. */
const runsIn = (e: Pick<Exchange, 'members'>) => e.members.filter((m) => isRunChat(m.chat));
// 이전 버전의 공통 폴더는 Claude Code에만 제안하거나 이어받는다.
const readsFiles = (m: TurnMember) => engineOf(m) === 'claude';
/** 토론의 폴더를 읽는 백그라운드 참가자. */
const readersIn = (e: Exchange) => runsIn(e).filter(readsFiles);
/** 토론에 든 백그라운드 AI 의 프로그램. */
const enginesIn = (e: Exchange) => BACKGROUND_ENGINES.filter((x) => runsIn(e).some((m) => engineOf(m) === x));
/** 허락한 기능만 진행 대화에게 알린다. */
const runsOf = (e: Exchange) => {
  const runs = runsIn(e).filter((m) => m.dropped === null);
  const access = runs.map((m) => {
    const a = m.run?.grant?.allow;
    return { name: m.name, webSearch: !!a?.webSearch, webFetch: !!a?.webFetch, files: !!a?.readFolder, revoked: !a };
  });
  return { members: runs.map((m) => m.name), ...(e.state === 'running' ? { access } : {}) };
};
/** 창이 보인 값을 내는 방법. 토론에 든 프로그램의 것이 하나라도 없으면 그것을 모르는 옛 화면이다. 옛 화면은 이 까닭(turn_make_unseen)만 알고, 새로 고치라고 보인다. */
const shownPays = (e: Exchange, pays: Record<string, unknown> | undefined): Record<string, unknown> => {
  if (!pays || enginesIn(e).some((x) => typeof pays[x] !== 'string')) throw refuse('turn_make_unseen', BACKGROUND_REFUSALS.unseen);
  return pays;
};
/** 역할마다 맡은 일을 적는다. 들지 않은 역할의 것은 지운다. */
const setJobs = (members: TurnMember[], texts: RoleTexts) => {
  for (const m of members) {
    const job = texts.jobs.find((j) => same(j.name, m.name))?.job;
    if (job) m.job = job;
    else delete m.job;
  }
};
/** 이 토론에 적어 둔 맡은 일과 규칙. */
const textsOf = (e: Exchange): RoleTexts => ({ jobs: e.members.flatMap((m) => (m.job ? [{ name: m.name, job: m.job }] : [])), ...(e.rules ? { rules: e.rules } : {}) });
/** 앞 토론이나 사용자가 부른 말로 AIC 가 미리 넣었을 뿐인 역할. 사람이 그 대화를 다른 역할에 넣으면 비운다. */
const prefilled = (e: Exchange, chat: string) => e.members.find((m) => m.chat === chat && m.before) ?? null;
/** 끝났는데 작업에 기록을 아직 적지 못한 토론인가. 시작하지 않았거나 작업이 없어진 것은 적지 않는다. */
const unsaved = (e: Exchange) => !live(e) && e.startedAt !== null && e.talk !== undefined && !e.talk.saved && e.reason !== 'work_gone';
/** 끝난 것은 작업마다 마지막 하나와, 기록을 아직 적지 못한 것만 남긴다. */
const lastEnded = (all: Exchange[]) =>
  all.filter((e, i) => live(e) || unsaved(e) || !all.some((x, j) => !live(x) && x.document === e.document && (x.endedAt! > e.endedAt! || (x.endedAt === e.endedAt && j > i))));
const SETTINGS_CHANGED = 'The settings changed since the screen showed them. Read them again';
/** 엔진을 거치지 않는 요청의 답에 적는 요약. */
const NOTHING_WRITTEN = { ask: 'Asked for a discussion. Nothing was written', change: 'Changed the request for a discussion. Nothing was written', join: 'Joined the discussion. Nothing was written', quiet: 'Decided about the quiet members. Nothing was written', more: 'Added rounds. Nothing was written' } as const;
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** 지금 몇 회째인가. 답을 기다리는 참가자가 있으면 그 답이 몇 번째인지, 아니면 가장 많이 쓴 횟수다. */
function roundOf(e: Exchange): number {
  return Math.max(0, ...e.members.map((m) => used(m) + (awaited(m) ? 1 : 0)));
}

/** 이름의 검사. 이 이름은 다른 AI 에게 붙여 넣는 줄과 깨우는 글에 들어가므로 따옴표와 줄바꿈을 받지 않는다. */
export function memberName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > TURN_NAME_MAX) throw invalid(`A member name is 1 to ${TURN_NAME_MAX} characters`);
  if (/[\p{C}\u2028\u2029"'`“”‘’]/u.test(name)) throw invalid('A member name has no quotes, backticks, line breaks or control characters');
  return name;
}

/** 주제의 검사. 한 줄이다. 사람이 시작한 토론의 주제는 사람의 말로 AI 에게 가므로, 화면에 보이지 않는 글자를 받지 않는다. */
function topicLine(raw: string): string {
  const topic = raw.trim();
  if (!topic || topic.length > TURN_TOPIC_MAX || TURN_TOPIC_HIDDEN.test(topic)) throw invalid(`topic is one line of 1 to ${TURN_TOPIC_MAX} characters, without control characters or characters that cannot be seen`);
  return topic;
}

/** 참가자 이름들의 검사. app 은 진행 대화의 이름이고 people 은 이 작업에 든 사람의 이름이다. */
function memberNames(raw: string[], app: string, people: string[]): string[] {
  const members = raw.map(memberName);
  if (members.length < 1 || members.length > TURN_MEMBERS_MAX) throw invalid(`A discussion has 1 to ${TURN_MEMBERS_MAX} members`);
  members.forEach((name, i) => {
    if (members.findIndex((x) => same(x, name)) !== i) throw invalid(`Member names must differ: "${name}"`);
    if (people.some((x) => same(x.trim(), name))) throw new AicError('INVALID_INPUT', `"${name}" is the name of a person in this work. Use another member name`, 'turn_name_person');
    if (same(app, name)) throw invalid(`"${name}" is the name of the leading chat app. Use another member name`);
  });
  return members;
}

/** 시작한 토론의 대화와 몫. 시작 전에 뺀 참가자는 대화가 없다. */
const talkOf = (e: Exchange): StartedTalk => ({
  document: e.document,
  storage: e.storage,
  documentCreatedAt: e.documentCreatedAt,
  at: e.startedAt!,
  parts: [...(e.control.chat ? [{ chat: e.control.chat, leads: true, role: null, ...(e.rules ? { rules: e.rules } : {}) }] : []), ...e.members.flatMap((m) => (m.chat ? [{ chat: m.chat, leads: false, role: m.name, ...(m.job ? { job: m.job } : {}) }] : []))],
});

/** 끝난 토론을 작업에 적을 모양. */
const endedTalk = (e: Exchange): EndedTalk => {
  const { after, first, words, leavesOut, result, unrecorded } = e.talk!;
  return {
    document: e.document,
    documentCreatedAt: e.documentCreatedAt,
    content: { exchange: e.id, topic: e.topic, screen: e.post?.instance || null, ...(after ? { after } : {}), first, words, leavesOut, ended: e.reason!, ...(result ? { result } : {}), ...(e.joint ? { made: { changes: e.joint.n, outcome: e.joint.outcome ?? 'open' } } : {}), ...(unrecorded ? { unrecorded } : {}), startedAt: iso(e.startedAt)!, endedAt: iso(e.endedAt)! },
  };
};
/** 화면에 보이는 맥락. 적었는지는 코어만 안다. */
const talkView = ({ saved: _, ...talk }: NonNullable<Exchange['talk']>): TurnTalkView => talk;

/** 아직 아무도 맡지 않은 대화의 칸. */
const emptyParty = (name: string): TurnParty => ({ name, chat: null, app: null, turn: null, tellEnd: false });
const emptyMember = (name: string): TurnMember => ({ ...emptyParty(name), code: newCode(), answers: 0, agree: null, answeredGive: 0, dropped: null, joinedBy: null });

/** ask 나 change 의 설정을 모두 검사한 것. 빠진 칸은 기다리는 요청의 것을 그대로 둔다. */
interface AskedSettings {
  topic?: string;
  names?: string[];
  to?: string[];
  rounds?: number;
  team?: TalkTeam;
  texts: AskedTexts;
  chats: Array<{ name: string; chat: string }>;
  /** 백그라운드 AI의 역할과 요청한 권한. 빈 모델과 강도는 기본값이다. */
  background: Array<{ name: string } & RunPick>;
  /** 요청한 AI 가 새 대화창을 열어 맡길 역할. */
  opening: string[];
  folder?: string;
  /** 불러온 팀에서 다시 넣는 역할의, 저장한 맡은 일. */
  saved: RoleTexts['jobs'];
  talk: TurnTalkView;
  /** 함께 작업의 설정. null 이면 토론으로 되돌린다. */
  make?: JointSettings | null;
}

/** 요청한 백그라운드 AI 를 지금 그 모델과 강도로 켤 수 있는가. 아니면 글을 저장하기 전에 거절한다. 고치는 요청(e)이 적지 않은 것은 그 역할에 고른 것을 그대로 두고, 바꾼 모델에 없는 강도만 창에서처럼 기본값이 된다. */
const pickedRuns = (asked: AskedSettings['background'], now: readonly BackgroundStatus[], e: Exchange | null = null) =>
  asked.map(({ name, engine, ...want }) => {
    const old = e && present(e).find((m) => m.name === name && isRunChat(m.chat) && engineOf(m) === engine)?.run;
    const model = want.model ?? old?.model;
    const picked = pickedRun({ engine, ...(model ? { model } : {}) }, now);
    const kept = want.model === undefined || effortsFor(readyRun(engine, now).models, picked.model).includes(old?.effort ?? '') ? old?.effort : undefined;
    const effort = want.effort ?? kept;
    return { name, ...(effort ? pickedRun({ ...picked, effort }, now) : picked), ...(want.permissions ? { permissions: want.permissions } : {}) };
  });
/** 첫 차례를 받을, 남은 참가자의 이름. */
const firstOf = (e: Exchange) => present(e).map((m) => m.name).filter((n) => e.first.includes(n));
/** 함께 작업에서 처음 것을 만들 참가자. 요청이 하나만 부르지 않았거나 그 참가자가 빠졌으면 없고, 진행 대화가 처음 차례를 받는다. */
const firstMaker = (e: Exchange) => present(e).filter((m) => e.joint?.first === m.name).map((m) => m.name);
/** 창에 보이는 설정. 도구의 칸 이름으로 적는다. 무엇이 바뀌었는지를 견준다. */
const settingsShown = (e: Exchange): Record<string, unknown> => ({
  topic: e.topic, members: present(e).map((m) => m.name), to: e.joint ? firstMaker(e) : firstOf(e), rounds: startRounds(e), after: e.talk?.after, words: [e.talk?.first, e.talk?.words], leaves_out: e.talk?.leavesOut, team: e.team, rules: e.rules, ...(e.joint ? { make: jointShown(e.joint) } : {}), ...(e.folder !== undefined && readersIn(e).length ? { folder: e.folder } : {}),
});
/** 역할마다의 맡은 일과 대화. 견주는 데 쓴다. */
const jobsIn = (e: Exchange) => new Map(e.members.map((m) => [m.name, m.job?.text]));
const chatsIn = (e: Exchange) => new Map(e.members.map((m) => [m.name, m.chat]));
/** 앞의 것과 값이 달라진 역할. 없어진 역할은 넣지 않는다. */
const rolesChanged = <T>(was: Map<string, T | undefined>, now: Map<string, T | undefined>) => [...now].filter(([name, v]) => (v ?? null) !== (was.get(name) ?? null)).map(([name]) => name);

/** make 가 있던 요청을 모양과 함께 거절하면 make 를 빼지 말라고 덧붙인다. 토론의 모양에는 그 칸이 없어, 그대로 따르면 토론을 요청하게 된다. */
function keepingMake<T>(turn: { make?: unknown }, check: () => T): T {
  try {
    return check();
  } catch (e) {
    if (turn.make && e instanceof AicError && e.message.includes('The form is turn')) throw new AicError(e.code, `${e.message}${JOINT_KEEP_MAKE}`, e.reason);
    throw e;
  }
}

export class Turns implements RunTurns {
  /** 토론마다 하나. 작업 하나에 기다리거나 도는 것 하나와 마지막으로 끝난 것 하나까지다. */
  private all: Exchange[];
  private readonly store: TurnStore;
  private readonly clock: ShowClock;
  private readonly log: (line: string) => void;
  /** 사람이 이만큼 고치지 않은 커서를 거둔다. 0 이면 거두지 않는다. */
  private readonly cursorQuietMs: number;
  /** 작업마다 turn 요청의 줄. 검사부터 커서 돌려주기까지를 하나씩 한다. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** 토론마다 MCP 세션이 맡은 대화. 세션 하나가 두 역할을 갖지 못하게 한다. 메모리에만 둔다. */
  private readonly sessions = new Map<string, Map<string, string>>();
  /** 토론마다 진행 대화의 watch 에 건넨 선택과 제안. 메모리에만 둔다. */
  private readonly handed = new Map<string, Set<string>>();
  private timer: (() => void) | null = null;
  /** 메모리의 것을 아직 파일에 쓰지 못했으면 다시 쓰는 시계다. 다 쓰면 null 이다. */
  private retry: (() => void) | null = null;
  /** 지금 작업에 적고 있는 기록과, 적지 못한 것을 다시 적는 시계. */
  private readonly talkSaves = new Map<string, Promise<boolean>>();
  private talkRetry: (() => void) | null = null;
  /** 적지 못했다고 이미 log 에 쓴 토론. 다시 적을 때마다 쓰지 않는다. */
  private readonly talkFailed = new Set<string>();
  private savedCallsAt = 0;
  private readonly startedAt: number;
  /** 닫힌 것을 처음 본 Claude Code 대화와 그때. 다시 붙으면 지운다. 메모리에만 두므로 코어를 다시 켠 뒤에는 새로 잰다. */
  private readonly closedAt = new Map<string, number>();
  /** AIC 의 데이터 폴더. 함께 작업의 폴더가 되지 못한다. */
  private readonly dataDir: string | null;
  private closed = false;

  /** 요청, 차례, 끝, 다시 깨우기가 바뀐 뒤에 부른다. 서버가 화면과 watch 와 Codex 의 watcher 에 알린다. */
  onChange: (documentId: string, exchange: string) => void = () => {};
  /** 그 대화를 이 작업에서 지금 깨울 수 있으면 null, 아니면 까닭(watch_missing, codex_...). 서버가 정한다. */
  unreachable: (documentId: string, chat: string) => string | null = () => null;
  /** 사람이 화면에서 고른 대화를 토론에 넣을 수 있으면 null, 아니면 까닭. 지금 깨울 수 없어도 코어가 시작한 뒤 깨우는 명령을 켤 수 있으면 된다. 서버가 정한다. */
  unpickable: (documentId: string, chat: string) => string | null = (documentId, chat) => this.unreachable(documentId, chat);
  /** 이 작업의 앞 토론에서 그 역할을 맡았고 지금 열려 있는 대화. 없으면 null 이다. 서버가 정한다. */
  before: (documentId: string, role: string) => PickedChat | null = () => null;
  /** 다른 작업에서 그 역할을 맡았고 지금 열려 있는 대화. 나중에 맡은 것이 앞이다. 저장한 팀의 역할에만 쓴다. 서버가 정한다. */
  elsewhere: (documentId: string, role: string) => PickedChat[] = () => [];
  /** 지금 열려 있는 대화와 그 이름, 제목. 사용자가 부른 대화를 찾는 데만 쓰고 이 파일 밖으로 내지 않는다. 서버가 정한다. */
  openChats: (documentId: string) => Promise<OpenChat[]> = async () => [];
  /** 이 작업에서 마지막으로 시작한 토론의 몫과 맡은 일. 사람이 앞 토론의 것을 불러와 그대로 시작하면 누가 썼는지를 지킨다. 서버가 정한다. */
  lastParts: (documentId: string) => TurnPart[] = () => [];
  /** 백그라운드로 켤 수 있는 AI 의 지금 상태. 켜는 쪽이 없으면 빈 목록이다. 서버가 정한다. */
  background: (engines: readonly BackgroundEngine[]) => Promise<BackgroundStatus[]> = async () => [];
  /** 백그라운드 참가자의 지금 차례에서 도는 실행을 켠 때와, 그 프로그램의 지금의 로그인이 값을 내는 방법(아직 모르면 null). 서버가 정한다. */
  runSince: (chat: string, at: number) => number | null = () => null;
  backgroundPays: (engine: BackgroundEngine) => BackgroundPays | null = () => null;
  backgroundAccount: (engine: BackgroundEngine) => string | null = () => null;
  backgroundDefault: (engine: BackgroundEngine) => string | null = () => null;
  modelName: (engine: BackgroundEngine, id: string) => string | undefined = () => undefined;
  /** 사람이 저장한 팀. 읽지 못하면 던진다. 서버가 정한다. */
  teams: () => readonly TalkTeam[] = () => [];
  /** 토론을 시작했다. 서버가 대화마다 맡은 역할을 적어 다음 토론에 쓴다. */
  onStart: (talk: StartedTalk) => void = () => {};
  /** 끝난 토론을 작업에 한 번 적는다. 이미 있으면 아무것도 하지 않고, 적지 못하면 던진다. 서버가 정한다. */
  writeTalk: (talk: EndedTalk) => Promise<void> = async () => {};
  /** 이 작업에서 토론을 시작한 적이 있는가. 기록이 없는 앞 토론을 알린다. 서버가 정한다. */
  talkedBefore: (documentId: string) => boolean = () => false;
  /** 그 대화의 지켜보기가 이 작업을 보고 있는가. 사람의 선택은 작업을 지켜보는 연결로만 닿는다. 서버가 정한다. */
  watching: (documentId: string, chat: string) => boolean = (documentId, chat) => this.unreachable(documentId, chat) === null;
  /** 그 대화가 지금 붙어 있는가. watch 가 끝나 깨울 수 없는 동안에도 참이다. 서버가 정한다. */
  connected: (chat: string) => boolean = () => false;
  /** 그 대화의 창이 닫혀 코어가 닿지 못하는가. 잠깐 끊겼거나 코어를 막 켜 돌아오는 중이면 아니다. 도는 중의 역할은 이때만 다른 대화가 이어받는다. 이 코어에 붙은 적이 없으면 unknown 이다. 서버가 정한다. */
  shut: (documentId: string, chat: string) => boolean | 'unknown' = (_, chat) => chat.startsWith('claude:') && !this.connected(chat);
  /** 같은 대화를 나중에 연 창에 밀려 자기 번호를 쓰는 대화면 원래의 번호. 서버가 정한다. */
  standsFor: (chat: string) => string | null = () => null;
  /** 그 작업의 커서를 쥔 사람이 마지막으로 고친 때. 사람이 쥐지 않았으면 null 이다. 서버가 정한다. */
  editedAt: (documentId: string) => number | null = () => null;
  /** 차례를 쥔 대화가 사람의 커서를 기다리는데 그 사람이 오래 고치지 않았다. 서버가 커서를 거두고, 커서가 풀리면 cursorFree 로 깨운다. */
  onQuietPerson: (documentId: string) => void = () => {};

  constructor(o: { store?: TurnStore; clock?: ShowClock; log?: (line: string) => void; cursorQuietMs?: number; dataDir?: string } = {}) {
    this.store = o.store ?? new MemoryTurnStore();
    this.clock = o.clock ?? realClock;
    this.startedAt = this.clock.now();
    this.log = o.log ?? (() => {});
    this.cursorQuietMs = o.cursorQuietMs ?? cursorQuietMs();
    this.dataDir = o.dataDir ?? null;
    this.all = this.store.read();
    // 업데이트 전에 이미 시작한 토론만 옛 허락을 이어받는다. 대기 중인 폴더는 제안으로만 남긴다.
    for (const e of this.all) if (e.state === 'running') {
      for (const m of runsIn(e)) {
        m.run ??= { engine: engineOf(m), starts: 0 };
        if (m.run.grant !== undefined) continue;
        const login = e.logins?.[engineOf(m)];
        m.run.grant = null;
        if (login && m.dropped === null && !e.rolePermissions) {
          try {
            const allow = noPermissions();
            if (readsFiles(m) && e.folder) allow.readFolder = e.folder;
            m.run.grant = approveBackground(targetFor(e, m, login), allow, this.dataDir);
          } catch { /* 바뀐 폴더는 다시 허락받는다. */ }
        }
      }
      if (runsIn(e).length) {
        e.rolePermissions = true;
        delete e.folder;
      }
    }
  }

  // ---- 읽기 ----

  private liveOf(documentId: string): Exchange | null {
    return this.all.find((e) => e.document === documentId && live(e)) ?? null;
  }

  private endedOf(documentId: string): Exchange | null {
    return this.all.filter((e) => e.document === documentId && !live(e)).sort((a, b) => a.endedAt! - b.endedAt!).at(-1) ?? null;
  }

  /** 그 대화에 아직 알리지 않은 차례(turn-taking.md 5절). 차례를 받은 뒤 그 작업의 도구를 부르면 없어지고, 다시 깨울 때 wake 가 늘어 다시 온다. */
  waitingFor(documentId: string, chat: string): WaitingTurn | null {
    const e = this.liveOf(documentId);
    const p = e ? partyOf(e, chat) : null;
    return e && p?.turn && p.turn.wake > p.turn.seen ? this.waitingTurn(e, p) : null;
  }

  private waitingTurn(e: Exchange, p: TurnParty): WaitingTurn {
    const dropped = e.members.filter((m) => m.dropped === 'quiet' && e.givenTo.includes(m.name)).map((m) => m.name);
    const control = !isMember(e, p);
    // 횟수가 남았는데 합의 없이 끝내지 않게, 끝낼지 정하는 순간에 알린다(rawdev 2026-12-25). 여는 글을 쓸 차례에는 답이 없다
    // 건너뛴 참가자는 앞에서 합의했어도 이번 글에는 합의한 것이 아니다
    const quiet = control && p.turn!.ask ? this.quietRows(e, p.turn!.ask) : null;
    // 다시 들어온 참가자의 합의는 마지막 맡기기의 것일 때만 합의다(allAgreed)
    const notAgreed = control && !quiet && !e.joint && e.answers.length ? present(e).filter((m) => (m.agree !== true || m.turn !== null || (m.back && m.answeredGive !== e.give)) && leftOf(e, m) > 0).map((m) => m.name) : [];
    const over = e.members.filter((m) => m.turn?.skipped && (control || m === p));
    // 멈춘 실행은 사람이 다시 켜야 이어진다. 답이 온다고 진행 대화가 믿고 기다리지 않게 따로 알린다
    const [skipped, stopped] = [false, true].map((failed) => over.filter((m) => (control && m.run?.failed !== undefined) === failed).map((m) => m.name));
    const runs = runsOf(e);
    const back = control && !e.joint ? present(e).filter((m) => m.backNews).map((m) => m.name) : [];
    return {
      exchange: e.id,
      give: e.give,
      wake: p.turn!.wake,
      round: roundOf({ ...e, members: control ? e.members : [p as TurnMember] }),
      rounds: e.rounds,
      role: control ? 'control' : 'member',
      name: p.name,
      // 맡긴 참가자가 모두 답 없이 빠졌으면 읽을 답이 없다. 진행 대화가 마지막에 쓴 글을 주어 토론의 화면을 알게 한다
      posts: control && e.answers.length ? e.answers : e.post ? [e.post] : [],
      ...(control && dropped.length ? { dropped } : {}),
      ...(p.turn!.first ? { first: p.turn!.first } : {}),
      ...(quiet ? { quiet: quiet.map(({ doing: _, ...q }) => q) } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(back.length ? { back } : {}),
      ...(control && e.moreNews ? { more: e.moreNews.rounds } : {}),
      ...(stopped.length ? { stopped } : {}),
      ...(notAgreed.length ? { notAgreed } : {}),
      ...(control && this.opening(e) ? { opening: { topic: e.topic, members: present(e).map((m) => m.name) } } : {}),
      ...(e.joint ? { make: jointTurn(e.joint, control ? null : e.joint.task, p.name) } : {}),
      ...(control && runs.members.length ? { background: runs } : {}),
    };
  }

  /** 어떻게 할지 묻는 참가자마다 조용한 시간과 마지막으로 알린 일. */
  private quietRows(e: Exchange, names: readonly string[]) {
    return e.members.filter((m) => names.includes(m.name) && m.turn).map((m) => ({
      name: m.name,
      minutes: Math.max(0, Math.floor((this.clock.now() - m.turn!.since) / 60_000)),
      ...(this.closedSince(e, m.chat) === null ? {} : { closed: true as const }),
      ...(m.turn!.doing ? { doing: m.turn!.doing } : {}),
    }));
  }

  /** 조용한 참가자를 어떻게 할지 묻는 차례면 read_changes 에 토론의 글 대신 싣는 블록. 아니면 null 이다. 토론의 글은 글을 쓸 차례에 온전히 싣는다. */
  quietFor(documentId: string, chat: string): string | null {
    const e = this.liveOf(documentId);
    const ask = e?.state === 'running' && e.control.chat === chat ? e.control.turn?.ask : undefined;
    return e && ask ? quietBlock(this.quietRows(e, ask), e.post?.instance || null) : null;
  }

  /** read_changes 가 진행 대화에게 이 글들을 주었다. 그 뒤에 온 늦은 답이 없으면 give 와 finish 를 다시 받는다. 읽는 사이에 온 답이 빠졌으면 읽지 않은 것으로 적는다. */
  delivered(documentId: string, chat: string, posts: readonly TurnPost[]): void {
    const e = this.liveOf(documentId);
    const t = e?.state === 'running' && !e.joint && e.control.chat === chat ? e.control.turn : null;
    if (!e || !t || t.ask) return;
    const all = e.answers.every((a) => posts.some((p) => p.instance === a.instance && p.records.join() === a.records.join()));
    if (all === (t.fresh === undefined)) return;
    this.quietly(e, (n) => {
      if (all) delete n.control.turn!.fresh;
      else n.control.turn!.fresh = [];
    });
  }

  /** 사람이 다시 넣은 참가자와 늘린 횟수를 말한 안내(yourTurnNote)를 진행 대화가 받았다. 깨우는 글만으로는 받은 것으로 하지 않는다. */
  toldNews(documentId: string, chat: string): void {
    const e = this.liveOf(documentId);
    if (e?.control.chat === chat && e.control.turn && (this.backUnread(e).length || moreUnread(e))) this.quietly(e, readNews);
  }

  /** 사람이 다시 넣었는데 진행 대화가 아직 모르는 참가자. */
  private backUnread(e: Exchange): string[] {
    return present(e).filter((m) => m.backNews === 'new').map((m) => m.name);
  }

  /** 함께 작업에서 차례를 쥔 대화의 read_changes 맨 앞에 싣는 블록. 사람이 허락한 것과 지금까지 바뀐 것이다. 토론이거나 차례가 아니면 null 이다. */
  jointFor(documentId: string, chat: string): string | null {
    const e = this.liveOf(documentId);
    const p = e?.state === 'running' ? partyOf(e, chat) : null;
    if (!e?.joint || !p?.turn) return null;
    const control = !isMember(e, p);
    const turn = jointTurn(e.joint, control ? null : e.joint.task, p.name);
    return jointBlock(turn, jointNow(e.joint, turn, p.name, makersOf(e)), control);
  }

  /**
   * 그 대화가 이 작업의 화면을 바꾸거나 밖으로 보내려 한다(joint-work.md). 도는 함께 작업에 들었으면 차례와 일에 맞는지 보고, 고치던 중에 끝난 대화의 쓰기는 처음 거절한 때부터 잠시 거절한다. 한
   * 답에서 함께 보낸 쓰기가 거절을 읽기 전에 들어가지 않게 한다. 토론이거나 들지 않은 대화면 null 이다. 커서 설정과는 상관없다.
   */
  gate(documentId: string, chat: string, want: JointWant): AicError | null {
    const e = this.liveOf(documentId);
    const p = e?.state === 'running' ? partyOf(e, chat) : null;
    if (e && p) {
      if (!e.joint) return null;
      if (isMember(e, p) && p.dropped) return refuse('turn_not_member', TURN_REFUSALS.droppedOutJoint);
      const holds = p.turn !== null;
      return jointGate(want, { screen: e.post?.instance ?? '', holds, making: holds && (!isMember(e, p) || e.joint.task === 'make'), folder: e.joint.folder });
    }
    // 역할을 넘긴 대화는 고치던 중이었을 수 있다. 도는 동안 늘 거절하고, 끝난 뒤에는 고치던 대화와 같다
    const gone = e?.joint && replacedOf(e, chat);
    if (gone) return refuse('turn_not_member', TURN_REFUSALS.replaced(gone.name, true));
    // 나중 창이 같은 차례를 받아 이어 간다. 둘이 함께 고치지 않게 한다. 번호를 되찾으면 위에서 지나간다
    if (e?.joint && e.state === 'running' && this.displaced(e, chat)) return refuse('turn_not_member', TURN_REFUSALS.displaced(true));
    const last = this.endedOf(documentId);
    const halted = (x: Exchange) => partyOf(x, chat) ?? replacedOf(x, chat);
    const halt = last && halted(last)?.halt;
    if (!last || !halt) return null;
    const now = this.clock.now();
    if (halt === true) this.quietly(last, (n) => { halted(n)!.halt = now; });
    if (halt === true || (now >= halt && now < halt + JOINT_HALT_MS)) return jointHalted();
    this.quietly(last, (n) => { delete halted(n)!.halt; });
    return null;
  }

  /** 이 창에 있던 몫이 같은 대화의 나중 창으로 갔는가. */
  private displaced(e: Exchange, chat: string): boolean {
    const from = this.standsFor(chat);
    return from !== null && partyOf(e, from) !== null;
  }

  /** 그 대화의 창이 닫혔는가. 이 코어가 본 적이 없는 대화는 일하느라 조용할 수 있으므로, 조용하다고 알리는 때가 지난 뒤에만 닫힌 것으로 본다. */
  private closedNow(e: Exchange, p: TurnParty): boolean {
    if (isRunChat(p.chat)) return false;
    const shut = p.chat !== null && this.shut(e.document, p.chat);
    if (shut !== 'unknown') return shut;
    return this.clock.now() - Math.max(this.startedAt, p.turn?.since ?? 0) >= (e.joint ? JOINT_NOTE_MS : TURN_REMIND_MS);
  }

  /** 그 MCP 세션의 대화 번호가 바뀌었다. 앞의 번호로 맡았던 것을 잊는다. */
  sessionMoved(session: string): void {
    for (const map of this.sessions.values()) map.delete(session);
  }

  /** from 의 몫을 모두 to 의 것으로 한다. 같은 대화의 창이 번호를 되찾았다(turn-taking.md 4절). 한 토론에 둘 다 있으면 그대로 둔다. */
  adopt(from: string, to: string): void {
    for (const e of this.all.filter((x) => partyOf(x, from) && !partyOf(x, to))) {
      this.quietly(e, (n) => {
        partyOf(n, from)!.chat = to;
        for (const r of n.requests) if (r.chat === from) r.chat = to;
      });
      this.onChange(e.document, e.id);
    }
  }

  /** 사람이 화면에서 시작했고 진행 대화가 아직 여는 글을 쓰지 않았는가. */
  private opening(e: Exchange): boolean {
    return e.openedBy === 'person' && e.give === 0;
  }

  /** 그 대화가 아직 받지 않은 차례가 있는 작업. 여럿이면 먼저 받은 것이다. Codex 의 watcher 가 이 작업을 먼저 본다. */
  workFor(chat: string): string | null {
    const waiting = this.all.flatMap((e) => {
      const p = live(e) ? partyOf(e, chat) : null;
      return p?.turn && p.turn.wake > p.turn.seen ? [{ document: e.document, at: p.turn.at }] : [];
    });
    return waiting.sort((a, b) => a.at - b.at)[0]?.document ?? null;
  }

  /** 기다리거나 도는 토론에 든 대화와 그 작업. 코어를 켤 때와 깨우기 전에 Codex 의 watcher 를 켠다. */
  chats(): Array<{ documentId: string; chat: string }> {
    return this.all.filter(live).flatMap((e) => partiesOf(e).flatMap((p) => (p.chat ? [{ documentId: e.document, chat: p.chat }] : [])));
  }

  /** 그 토론에 든 대화. 끝난 토론도 준다. 멈췄을 때 Codex 의 watcher 가 볼 작업을 다시 읽게 한다. */
  chatsOf(exchange: string): string[] {
    const e = this.all.find((x) => x.id === exchange);
    return e ? partiesOf(e).flatMap((p) => (p.chat ? [p.chat] : [])) : [];
  }

  /** 작업마다 마지막으로 시작한 토론. 끝난 것도 준다. 맡은 역할을 적기 전의 코어가 시작한 것을 옮기는 데 쓴다. */
  startedTalks(): StartedTalk[] {
    const last = new Map<string, Exchange>();
    for (const e of this.all) if (e.startedAt !== null && e.startedAt >= (last.get(e.document)?.startedAt ?? 0)) last.set(e.document, e);
    return [...last.values()].map(talkOf);
  }

  /** 이 작업에 기다리거나 도는 토론이 있는가. */
  isLive(documentId: string): boolean {
    return this.liveOf(documentId) !== null;
  }

  /** 그 대화가 도는 토론에 들었는가. 깨어난 대화의 start_work 가 화면을 열지 않게 한다. */
  running(chat: string): boolean {
    return this.all.some((e) => e.state === 'running' && partyOf(e, chat) !== null);
  }

  /** 그 대화가 다른 작업의 기다리거나 도는 토론에 들었는가. 조용해서 빠진 대화는 들지 않은 것이다. */
  busyElsewhere(documentId: string, chat: string): boolean {
    return this.all.some((e) => live(e) && e.document !== documentId && this.partOf(e.document, chat) !== null);
  }

  /** 이 작업에서 도는 토론의 진행 대화. chat 을 주면 그 대화가 든 토론일 때만이다. 토론의 질문과 사람의 질문을 받을 대화를 정한다(questions.md 4절). */
  controlOf(documentId: string, chat?: string): string | null {
    const e = this.liveOf(documentId);
    return e?.state === 'running' && (chat === undefined || partyOf(e, chat)) ? e.control.chat : null;
  }

  /** 이 작업에서 기다리거나 도는 토론의 진행 대화. aic bridge 는 토론에 들지 않은 대화에도 선택을 줄 수 있어 이것을 먼저 본다. */
  leaderOf(documentId: string): string | null {
    return this.liveOf(documentId)?.control.chat ?? null;
  }

  /** 이 대화가 든, 기다리거나 도는 토론의 화면. 토론에서 남긴 질문은 그 화면의 것이다(questions.md 2절 8번). */
  screenFor(documentId: string, chat: string): string | null {
    return this.partOf(documentId, chat) ? this.liveOf(documentId)!.post?.instance || null : null;
  }

  /**
   * 사용자가 부른 대화를 찾아 둔 토론이 있는가. 그동안은 어느 역할이 찼고 비었는지를 AI 에게 말하지 않는다. 부른 대화는 다른 역할이나 다른 작업의 역할에서 빠지므로, 빈 역할을 보면 찾았는지를
   * 안다. 찾았는지와 상관없이 정해지는 것만 본다.
   */
  private hushed(): boolean {
    return this.all.some((e) => live(e) && (e.hush || e.members.some((m) => m.asked !== undefined)));
  }

  /** AI 가 스스로 맡을 수 있는 역할. 사용자가 대화를 부른 역할은 찾지 못했어도 넣지 않는다. 앞서 맡은 대화가 있는데 빈 역할은 그 대화를 부른 말로 찾았다는 뜻일 수 있다(hushed). 새 대화창을 열어 맡길 역할도 다른 대화가 먼저 맡지 않게 넣지 않는다. */
  private freeRoles(e: Exchange): string[] {
    const quiet = this.hushed();
    const had = (role: string) => [this.before(e.document, role), ...(e.team === undefined ? [] : this.elsewhere(e.document, role))].some((c) => c && c.chat !== e.control.chat);
    return present(e).filter((m) => m.chat === null && m.asked === undefined && !m.opening && !(quiet && had(m.name))).map((m) => m.name);
  }

  /**
   * 기다리거나 도는 토론에서 지금 그 역할을 맡은 대화. 아무도 맡지 않았으면 null 이다. 사용자가 부른 대화가 있는 토론이 있으면(hushed) AIC 가 넣은 역할과 빈 역할은 빈 글이다. 이것으로 정하는
   * 대화의 이름을 join_work 가 AI 에게도 주므로, 그 대화를 찾았는지가 이름에 나타나지 않게 한다.
   */
  holderOf(documentId: string, role: string): string | null {
    const e = this.liveOf(documentId);
    const m = e ? present(e).find((x) => same(x.name, role)) : null;
    if (!e || !m) return null;
    return e.state === 'waiting' && this.hushed() && (m.before || m.chat === null) ? '' : m.chat;
  }

  /** 기다리거나 도는 토론에서 이 대화의 몫(chat-receiver.md 5절). role 은 참가자의 이름이다. 토론에 들지 않았거나 빠졌으면 null 이다. */
  partOf(documentId: string, chat: string): { leads: boolean; role: string | null } | null {
    const e = this.liveOf(documentId);
    const p = e ? partyOf(e, chat) : null;
    if (!e || !p) return null;
    if (!isMember(e, p)) return { leads: true, role: null };
    return p.dropped === null ? { leads: false, role: p.name } : null;
  }

  /** 그 대화가 든, 기다리거나 도는 토론의 작업. aic bridge 는 이 작업들을 늘 지켜본다. */
  worksOf(chat: string): string[] {
    return this.chats().filter((c) => c.chat === chat).map((c) => c.documentId);
  }

  /**
   * 사람이 보낸 선택과 화면 옮기기 제안을 이 대화의 watch 에 줄 것인가(turn-taking.md 5절 8번). 토론이 기다리거나 도는 동안 진행 대화를 깨울 수
   * 있으면 참가자에게는 주지 않는다. 모두가 깨어 먼저 읽은 참가자가 사람의 지시를 가져가지 않게 한다. notice 는 그 선택이나 제안의 열쇠다. 진행 대화의
   * aic watch 는 그것을 받으면 끝나므로, 건넨 것을 적어 두고 진행 대화가 붙어 있는 동안 참가자에게 주지 않는다.
   */
  heldBack(documentId: string, chat: string, notice: string | null = null): boolean {
    const e = this.liveOf(documentId);
    const p = e ? partyOf(e, chat) : null;
    if (!e || !p || e.control.chat === null) return false;
    if (!isMember(e, p)) {
      if (notice) this.handed.set(e.id, (this.handed.get(e.id) ?? new Set()).add(notice));
      return false;
    }
    if (p.dropped !== null) return false;
    if (this.watching(documentId, e.control.chat)) return true;
    if (!this.connected(e.control.chat)) this.handed.delete(e.id);
    return notice !== null && !!this.handed.get(e.id)?.has(notice);
  }

  /** 도는 토론의 참가자가 쓰는 글의 글쓴이. turn 칸이 없는 쓰기에도 같은 이름을 쓴다. 참가자가 아니면 undefined 다. */
  writerOf(documentId: string, chat: string): CallContext['writer'] | undefined {
    const e = this.liveOf(documentId);
    const p = e?.state === 'running' ? partyOf(e, chat) : null;
    return e && p && isMember(e, p) && p.dropped === null ? { kind: 'ai', name: p.name, ...(p.app ? { app: p.app } : {}) } : undefined;
  }

  /** 이 대화가 지금 쥔 차례. 깨웠는지와 받았는지는 보지 않는다. read_changes 가 읽을 글을 함께 싣는 데 쓴다(turn-taking.md 5절 5번). */
  heldBy(documentId: string, chat: string): WaitingTurn | null {
    const e = this.liveOf(documentId);
    const p = e?.state === 'running' ? partyOf(e, chat) : null;
    return e && p?.turn ? this.waitingTurn(e, p) : null;
  }

  /**
   * 이 대화가 쥔 차례에 전할 맥락. 토론에서 처음 받는 차례면 full 이다. 참가자는 아직 답하지 않은 동안이고, 진행 대화는 시작한 뒤 처음 차례를 줄 때까지다(요청한
   * 토론에서는 시작이 첫 맡기기다). 맥락이 없는 옛 토론이면 null 이다.
   */
  talkFor(documentId: string, chat: string): TalkTurn | null {
    const e = this.liveOf(documentId);
    const p = e?.state === 'running' ? partyOf(e, chat) : null;
    if (!e?.talk || !p?.turn) return null;
    const roles = this.rolesFor(e, p);
    // 백그라운드 참가자는 차례마다 새로 시작해 앞에서 읽은 것이 없다
    return { exchange: e.id, talk: talkView(e.talk), full: isMember(e, p) ? isRunChat(chat) || p.answers === 0 || p.took === true : e.give <= (e.openedBy === 'person' ? 0 : 1), ...(roles ? { roles } : {}), ...(e.joint ? { joint: true as const } : {}) };
  }

  /** 이 대화가 읽을 맡은 일과 규칙. 하나도 없으면 null 이라 글이 전과 같다. */
  private rolesFor(e: Exchange, p: TurnParty): TurnRoles | null {
    const members = present(e);
    if (!e.rules && !members.some((m) => m.job)) return null;
    const mine = isMember(e, p) ? p.job : undefined;
    return { leads: !isMember(e, p), ...(e.rules ? { rules: e.rules } : {}), ...(mine ? { mine } : {}), others: members.filter((m) => m !== p).map((m) => ({ name: m.name, ...(m.job ? { job: m.job } : {}) })) };
  }

  /** read_changes 의 turn 줄. 기다리거나 도는 토론이 있거나, 끝난 것을 이 대화가 아직 모를 때만 있다. given 은 그 답에 토론의 화면을 실었는가다. */
  stateFor(documentId: string, chat: string | null, given = false): TurnAnswer | null {
    const e = this.liveOf(documentId);
    const p = e && chat ? partyOf(e, chat) : null;
    if (e) {
      if (!p) {
        // 번호를 모르는 대화는 맡지 못하므로 알리지 않는다
        const free = chat && e.state === 'waiting' ? this.freeRoles(e) : [];
        return this.answerOf(e, free.length ? `${STATE_NOTES.freeRoles(free)}${this.place(e)}` : chat && replacedOf(e, chat) ? STATE_NOTES.replaced : chat && this.displaced(e, chat) ? TURN_REFUSALS.displaced(!!e.joint) : STATE_NOTES.outsider);
      }
      const control = !isMember(e, p);
      if (e.state === 'waiting') return this.answerOf(e, control ? STATE_NOTES.waitingControl : `${STATE_NOTES.waitingMember}${this.place(e)}`);
      if (p.turn) return this.answerOf(e, yourTurnNote(this.waitingTurn(e, p), given ? 'given' : 'read_concept'));
      if (!control && (p as TurnMember).dropped) return this.answerOf(e, e.joint ? TURN_REFUSALS.droppedOutJoint : TURN_REFUSALS.droppedOut);
      if (e.joint) return this.answerOf(e, control ? STATE_NOTES.jointControlWaits : JOINT_WAITS);
      return this.answerOf(e, control ? STATE_NOTES.controlWaits : STATE_NOTES.memberWaits);
    }
    const last = this.endedOf(documentId);
    const mine = last && chat ? partyOf(last, chat) : null;
    return last && mine?.tellEnd ? this.answerOf(last, endedNote(last.reason!, !!last.joint, !!mine.halt)) : null;
  }

  /** 함께 작업이면 들기 전에 알아야 할 폴더. 토론이면 빈 글이다. */
  private place(e: Exchange): string {
    return e.joint ? jointPlace(e.joint.folder) : '';
  }

  private answerOf(e: Exchange, note: string): TurnAnswer {
    const waiting = waitingOn(e).map((m) => m.name);
    return {
      state: e.state,
      rounds: e.rounds,
      ...(live(e) ? { left: Object.fromEntries(present(e).map((m) => [m.name, leftOf(e, m)])) } : {}),
      ...(waiting.length ? { waiting } : {}),
      ...(e.reason ? { reason: e.reason } : {}),
      note,
    };
  }

  /** 사람의 화면이 보는 모양. 기다리거나 도는 것이 먼저고, 없으면 마지막으로 끝난 것이다. 대화 번호는 싣지 않는다. */
  view(documentId: string): TurnsView | null {
    const e = this.liveOf(documentId) ?? this.endedOf(documentId);
    if (!e) return null;
    const party = (p: TurnParty): TurnPartyView => {
      const note = p.chat && live(e) ? this.unreachable(documentId, p.chat) : null;
      return {
        name: p.name,
        app: p.app,
        wakeable: p.chat !== null && live(e) && note === null,
        note,
        holds: awaited(p),
        quietSince: iso(awaited(p) ? p.turn!.since : null),
        cursor: p.turn?.cursor === 'person',
        ...(e.state === 'running' && this.closedNow(e, p) ? { closed: true as const } : {}),
      };
    };
    const members = e.members.map((m): TurnMemberView => {
      const seen = party(m);
      return {
        ...seen,
        joined: m.chat !== null,
        joinedBy: m.chat === null ? null : m.before ? (m.asked ? 'asked' : 'before') : (m.joinedBy ?? 'line'),
        answers: m.answers,
        left: leftOf(e, m),
        agreed: m.agree,
        dropped: m.dropped,
        ...(m.out ? { out: m.out } : {}),
        ...(m.turn?.skipped ? { skipped: true as const } : {}),
        ...(m.back && e.state === 'running' ? { back: true as const } : {}),
        pasteLine: m.dropped === null && !isRunChat(m.chat) && (e.state === 'waiting' || seen.closed) ? pasteLine(documentId, m.name, m.code, !!e.joint, e.state === 'running') : null,
        ...(m.job ? { job: m.job } : {}),
        ...(isRunChat(m.chat) ? { background: this.runView(m) } : {}),
        ...(m.pick && e.state === 'waiting' ? { pick: m.pick } : {}),
        ...(m.asked && e.state === 'waiting' ? { asked: m.asked } : {}),
        ...(m.opening && e.state === 'waiting' ? { opening: true as const } : {}),
      };
    });
    const first = e.joint ? firstMaker(e) : firstOf(e);
    const runs = runsIn(e);
    return {
      id: e.id,
      state: e.state,
      topic: e.topic,
      screen: e.post?.instance || null,
      openedBy: e.openedBy ?? 'ai',
      rounds: e.rounds,
      ...(e.added ? { startRounds: startRounds(e) } : {}),
      ...(e.addedLast ? { added: e.addedLast } : {}),
      round: roundOf(e),
      reason: e.reason,
      at: { asked: iso(e.askedAt)!, started: iso(e.startedAt), ended: iso(e.endedAt) },
      control: party(e.control),
      members,
      waiting: waitingOn(e).map((m) => m.name),
      ...(e.control.turn?.ask ? { asking: e.control.turn.ask } : {}),
      startable: e.state === 'waiting' && this.notReady(e) === null,
      ...(first.length > 0 && (e.joint || first.length < present(e).length) ? { first } : {}),
      changes: e.changes ?? 0,
      ...(e.touched ? { touched: e.touched } : {}),
      talk: e.talk ? talkView(e.talk) : null,
      ...(e.rules ? { rules: e.rules } : {}),
      ...(e.team !== undefined ? { team: e.team } : {}),
      ...(e.joint ? this.jointView(e, e.joint) : {}),
      ...(e.state === 'waiting' && readersIn(e).length && e.folder ? { folder: e.folder } : {}),
      ...(runs.length ? { background: this.runsView(e, runs) } : {}),
      seen: this.seenOf(e),
    };
  }

  /** 백그라운드 참가자 모두의 것. 멈춘 참가자가 있으면 [다시 하기] 를 누르기 전에 볼, 시작한 뒤에 바뀐 값을 내는 방법(now)도 준다. */
  private runsView(e: Exchange, runs: TurnMember[]): NonNullable<TurnsView['background']> {
    const pays: NonNullable<TurnsView['background']>['pays'] = {};
    const now: typeof pays = {};
    for (const engine of enginesIn(e)) {
      const live = this.backgroundPays(engine);
      pays[engine] = e.logins?.[engine]?.pays ?? live ?? 'unknown';
      if (live && live !== pays[engine] && runs.some((m) => engineOf(m) === engine && m.dropped === null && (m.turn && m.run?.failed || m.run?.grant === null))) now[engine] = live;
    }
    return { runs: runs.reduce((n, m) => n + (m.run?.starts ?? 0), 0), most: e.rounds * runs.length, pays, ...(Object.keys(now).length ? { now } : {}) };
  }

  /** 백그라운드 참가자의 지금. 켜지 못하고 멈췄으면 까닭도 준다. 조용해서 빠진 뒤에도 까닭은 남는다. */
  private runView(m: TurnMember): BackgroundView {
    const grant = m.run?.grant;
    const state = !m.turn ? 'idle' : m.run?.failed ? 'failed' : m.turn.cursor ? 'waiting' : 'running';
    const modelName = m.run?.model === undefined ? undefined : this.modelName(engineOf(m), m.run.model);
    return {
      app: BACKGROUND_AIS[engineOf(m)].app,
      role: roleId(m),
      ...(m.run?.permissions ? { requested: m.run.permissions } : {}),
      ...(grant !== undefined ? { allowed: grant?.allow ?? null } : {}),
      ...(m.run?.failed && grant?.allow.readFolder && !sameApprovedFolder(grant, this.dataDir) ? { folderChanged: true } : {}),
      ...(m.run?.model === undefined ? {} : { model: m.run.model }),
      ...(modelName === undefined ? {} : { modelName }),
      ...(m.run?.effort === undefined ? {} : { effort: m.run.effort }),
      state,
      since: state === 'running' ? this.runSince(m.chat!, m.turn!.at) : null,
      runs: m.run?.starts ?? 0,
      ...(m.run?.failed ? { cause: m.run.failed, ...(m.run.note ? { note: m.run.note } : {}) } : {}),
    };
  }

  /** 함께 작업의 칸. 조용함은 차례를 쥔 쪽 가운데 먼저 빠질 쪽의 것이다. */
  private jointView(e: Exchange, j: NonNullable<Exchange['joint']>): Pick<TurnsView, 'make' | 'quiet'> {
    const checked = j.outcome ? j.outcome === 'checked' : j.n > 0 && missingOf(j, []).length === 0;
    const outs = partiesOf(e).filter((p) => p.turn).map((p) => this.quietLimits(e, p).out);
    return {
      make: { ...jointShown(j), ...(j.folder ? { git: j.git === true } : {}), change: j.n, checked, task: live(e) ? j.task : null, ...(j.outcome ? { outcome: j.outcome } : {}) },
      quiet: { note: JOINT_NOTE_MS, out: outs.length ? Math.min(...outs) : JOINT_SILENT_MS },
    };
  }

  /** 원격 사람의 화면이 보는 줄인 모양(turn-taking.md 6절). 줄의 코드와 표, 주제, 대화창은 싣지 않는다. */
  limitedView(documentId: string): LimitedTurnsView | null {
    const v = this.view(documentId);
    const background = v?.members.flatMap((m) => (m.background ? [{ name: m.name, app: m.background.app, state: m.background.state }] : [])) ?? [];
    return v && { id: v.id, state: v.state, screen: v.screen, round: v.round, rounds: v.rounds, reason: v.reason, waiting: v.waiting, ...(v.make ? { joint: v.make.outcome ? { outcome: v.make.outcome } : {} } : {}), ...(background.length ? { background } : {}) };
  }

  /** 창에 보인 설정 모두의 표(protocol 의 TurnsView). 하나라도 바뀌면 달라진다. AI 가 고쳤으면 값이 그대로여도 달라져, 창이 그것을 그리기 전의 [시작] 을 받지 않는다. */
  private seenOf(e: Exchange): string {
    // 다시 켠 직후에는 요금과 함께 저장해 둔 계정을 기준으로 삼는다.
    // 시작과 다시 하기에서 확인한 계정이 다를 때만 새 화면을 요구한다.
    const account = (engine: BackgroundEngine) => this.backgroundPays(engine) === null
      ? e.logins?.[engine]?.account ?? null : this.backgroundAccount(engine);
    return createHash('sha256').update(JSON.stringify([settingsShown(e), e.changes ?? 0, e.talk?.unrecorded,
      e.members.map((m) => [m.name, m.chat, m.dropped, m.asked, m.job, m.run?.model, m.run?.effort, m.run?.permissions, m.run?.grant?.id,
        m.run && account(engineOf(m)), m.run && !m.run.model && this.backgroundDefault(engineOf(m))])])).digest('hex').slice(0, 16);
  }

  /** 시작하지 못하는 까닭. 없으면 null 이다. */
  private notReady(e: Exchange): string | null {
    for (const m of present(e)) if (!m.chat) return `Member "${m.name}" has not joined yet`;
    for (const p of [e.control, ...present(e)]) if (this.unreachable(e.document, p.chat!) !== null) return `AIC cannot wake "${p.name}" yet`;
    return null;
  }

  // ---- 사람 ----

  /**
   * 사람이 화면에서 대화를 골라 바로 시작한다(turn-taking.md 6절). 붙여 넣는 줄도, 차례가 오기 전의 알림도 없다. 진행 대화가 첫 차례를 받아 여는 글을 쓰고
   * 참가자에게 차례를 준다. AI 의 요청과 같은 줄에서 돌아, 두 번 누르거나 그사이 AI 가 요청해도 하나만 생긴다. 깨울 수 있는지와 다른 토론에 들었는지는 작업을
   * 읽은 뒤에 본다. choice 를 빼면 주제가 처음 말씀인 새 토론이다. setup 은 창에 보인 맡은 일과 규칙 모두다.
   */
  open(documentId: string, o: { topic: string; instance: string; rounds?: number; choice?: TalkChoice; setup?: TurnSetup; lead: PickedChat; members: Array<PickedChat & { name: string }>; work: () => Promise<TurnWork> }): Promise<void> {
    return this.serial(documentId, async () => {
      if (this.liveOf(documentId)) throw refuse('turn_waiting', 'This work already has a discussion that is waiting or running');
      const topic = topicLine(o.topic);
      const chats = [o.lead, ...o.members].map((c) => c.chat);
      if (new Set(chats).size < chats.length) throw invalid('One chat can have only one part in a discussion');
      await this.settleTalks(documentId);
      const work = await o.work();
      const talk = { ...chosenTalk(o.choice ?? { after: 'new', more: topic }, null, work.talks), ...this.unrecorded(documentId, work.talks) };
      const { app } = o.lead;
      const names = memberNames(o.members.map((m) => m.name), app, work.people);
      // 저장한 팀을 불러왔으면 AI 가 쓴 앞 토론의 글과 같아도 사람이 저장한 것이다
      const texts = o.setup && chosenSetup(o.setup, names, o.setup.team?.trim() ? [] : [this.lastTexts(documentId)]);
      for (const c of [o.lead, ...o.members]) {
        if (this.busyElsewhere(documentId, c.chat)) throw refuse('turn_chat_busy', 'A chosen chat takes part in another discussion. Nothing was started');
        if (this.unpickable(documentId, c.chat) !== null) throw refuse('turn_not_ready', 'AIC cannot wake a chosen chat now. Nothing was started');
      }
      const now = this.clock.now();
      const e: Exchange = {
        id: `turn-${randomUUID().slice(0, 8)}`,
        storage: work.storage,
        document: documentId,
        documentCreatedAt: work.createdAt,
        topic,
        rounds: o.rounds ?? TURN_ROUNDS_DEFAULT,
        state: 'running',
        reason: null,
        askedAt: now,
        startedAt: now,
        endedAt: null,
        give: 0,
        first: names,
        givenTo: [],
        givenRevision: null,
        lastRevision: work.latest,
        post: { instance: o.instance, records: [] },
        answers: [],
        openedBy: 'person',
        talk,
        ...(texts?.rules ? { rules: texts.rules } : {}),
        ...(texts?.team ? { team: texts.team } : {}),
        control: { ...emptyParty(app), chat: o.lead.chat, app },
        members: names.map((name, i) => ({ ...emptyParty(name), chat: o.members[i].chat, app: o.members[i].app, code: newCode(), answers: 0, agree: null, answeredGive: 0, dropped: null, joinedBy: 'line' })),
        requests: [],
      };
      if (texts) setJobs(e.members, texts);
      this.hand(e.control, work.latest, now);
      this.recordPress(() => this.write([...this.all, e]));
      this.log(`AI discussion opened by the person in ${documentId}: ${names.length} member(s), ${e.rounds} round(s)`);
      this.onStart(talkOf(e));
      this.onChange(documentId, e.id);
    });
  }

  /** 사람이 화면의 목록에서 역할에 대화나 백그라운드 AI(engine 이 있는 것)를 넣는다. background 는 방금 다시 본 상태다. 줄을 붙여 넣은 것과 같고, 앞서 맡은 대화를 바꾼다. AIC 가 미리 넣은 다른 역할은 비운다. 시작 전에만 된다. */
  assign(documentId: string, o: { id: string; member: string; seen?: string; to: PickedChat | RunPick; background?: readonly BackgroundStatus[] }): void {
    const e = this.shown(documentId, o.id);
    if (e.state !== 'waiting') throw refuse('turn_started', 'The discussion has already started. Chats can be chosen only before the start');
    if (o.seen !== this.seenOf(e)) throw refuse('turn_changed', SETTINGS_CHANGED);
    const m = present(e).find((x) => x.name === o.member);
    if (!m) throw new AicError('TARGET_NOT_FOUND', `There is no member "${o.member}"`);
    const { to } = o;
    if ('engine' in to) {
      if (e.joint) throw refuse('turn_background_make', BACKGROUND_REFUSALS.make);
      const pick = pickedRun(to, o.background ?? []);
      this.recordPress(() => this.change(e, (n) => runBackground(n.members.find((x) => x.name === m.name)!, pick)));
      return this.onChange(documentId, e.id);
    }
    const now = partyOf(e, to.chat);
    const old = prefilled(e, to.chat);
    if (now && now !== m && now !== old) throw refuse('turn_chat_taken', 'That chat already has another part in this discussion');
    if (this.busyElsewhere(documentId, to.chat)) throw refuse('turn_chat_busy', 'That chat takes part in another discussion');
    this.recordPress(() => this.change(e, (n) => {
      const me = n.members.find((x) => x.name === m.name)!;
      if (old && old !== m) vacate(n.members.find((x) => x.name === old.name)!);
      vacate(me);
      me.chat = to.chat;
      me.app = to.app;
      me.joinedBy = 'line';
    }));
    this.onChange(documentId, e.id);
  }

  /** 사람이 누른 것을 파일에 적는다. 적지 못하면 아무것도 바꾸지 않고 거절한다. */
  private recordPress(write: () => void): void {
    try {
      write();
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      throw refuse('turn_not_saved', 'AIC could not record this in turns.json, so nothing changed');
    }
  }

  /** 화면이 보인 그 토론. 끝났거나 다른 것으로 바뀌었으면 거절한다. */
  private shown(documentId: string, id: string): Exchange {
    const e = this.liveOf(documentId);
    if (e?.id === id) return e;
    const ended = this.endedOf(documentId);
    if (ended?.id === id) throw refuse('turn_ended', endedText(ended.reason!));
    throw refuse('turn_changed', 'This is not the discussion of this work now. Read it again');
  }

  /** [시작]. 화면에 보인 참가자 그대로이고 모두 깨울 수 있을 때만 된다. latest 는 첫 차례의 revision 이고, choice 는 사람이 창에서 정한 맥락이다. talks 는 그때 읽은 기록이다. setup 은 창에 보인 맡은 일과 규칙 모두이고, 빼면 요청한 그대로다. make 는 함께 작업의 폴더와 명령을 보여 준 창인가다. 보여 주지 못하는 옛 화면으로는 시작하지 않는다. background 는 방금 다시 본 백그라운드 AI 의 상태이고 pays 는 창이 보인, engine 마다의 값을 내는 방법이다. 둘 다 그 참가자가 있을 때만 본다. pays 가 다르면 사람이 본 것과 다른 요금이 든다. 고른 모델이 그사이 없어졌으면 다시 고르게 거절한다. */
  start(documentId: string, o: { id: string; rounds?: number; seen?: string; latest: RevisionId; choice?: TalkChoice; setup?: TurnSetup; talks?: readonly TalkView[]; make?: boolean; background?: readonly BackgroundStatus[]; pays?: Record<string, unknown>; permissions?: unknown }): void {
    const e = this.shown(documentId, o.id);
    if (e.state !== 'waiting') throw refuse('turn_started', 'The discussion has already started');
    if (o.seen !== this.seenOf(e)) throw refuse('turn_changed', SETTINGS_CHANGED);
    if (e.joint && !o.make) throw refuse('turn_make_unseen', JOINT_REFUSALS.unseen);
    const runs = runsIn(e);
    const pays = runs.length ? shownPays(e, o.pays) : {};
    if (runs.length && e.joint) throw refuse('turn_background_make', BACKGROUND_REFUSALS.make);
    const logins = enginesIn(e).map((engine) => readyRun(engine, o.background ?? []));
    if (logins.some((s) => pays[s.engine] !== s.pays)) throw refuse('turn_changed', SETTINGS_CHANGED);
    for (const m of runs) pickedRun({ ...m.run, engine: engineOf(m) }, o.background ?? []);
    const problem = this.notReady(e);
    if (problem) throw refuse('turn_not_ready', problem);
    if (o.choice && !e.talk) throw invalid('This discussion was asked for before AIC passed on the words of the person, so it takes no talk');
    // 옛 요청의 AI 는 맡은 일을 받지 못한다(talkFor). 받은 척하지 않는다
    if (o.setup && !e.talk) throw invalid('This discussion was asked for before AIC passed on jobs, so it takes no setup');
    const talk = o.choice && { ...chosenTalk(o.choice, talkView(e.talk!), o.talks ?? []), ...(e.talk!.unrecorded ? { unrecorded: true as const } : {}) };
    const texts = o.setup && chosenSetup(o.setup, present(e).map((m) => m.name), [textsOf(e), this.lastTexts(documentId)]);
    // 요청한 뒤에 폴더가 없어졌거나 다른 곳으로 이어졌을 수 있다
    const joint = e.joint && startedJoint(e.joint, o.latest, this.dataDir);
    if (o.setup?.folder) throw refuse('turn_folder', 'Choose a folder for each role separately.');
    const choices = runs.length || o.permissions !== undefined ? checkApprovals(o.permissions, runs.map(roleId)) : [];
    const grants = runs.map((m, i) => {
      const login = readyRun(engineOf(m), logins);
      const scope = targetFor(e, m, login);
      // 기본 모델을 확인한 경우, 다음 차례에 프로그램의 기본값이 바뀌어도 같은 모델만 켠다.
      scope.model ??= login.models.find((model) => model.isDefault)?.id ?? null;
      return approveBackground(scope, choices[i].allow, this.dataDir);
    });
    const now = this.clock.now();
    const started = this.change(e, (n) => {
      n.state = 'running';
      n.startedAt = now;
      // 시작 전에 줄을 받았다가 바뀐 대화가 그 줄로 도는 중에 역할을 가져가지 못한다. 이미 든 대화는 옛 줄이어도 받는다(join)
      for (const m of n.members) m.code = newCode();
      if (o.rounds !== undefined) n.rounds = o.rounds;
      if (talk) n.talk = talk;
      if (texts) {
        setJobs(n.members, texts);
        delete n.rules;
        delete n.team;
        if (texts.rules) n.rules = texts.rules;
        if (texts.team) n.team = texts.team;
      }
      delete n.folder;
      if (runs.length) n.rolePermissions = true;
      for (const [i, m] of runsIn(n).entries()) {
        m.run ??= { engine: engineOf(m), starts: 0 };
        m.run.grant = grants[i];
        if (grants[i].scope.model) m.run.model = grants[i].scope.model;
      }
      if (logins.length) n.logins = Object.fromEntries(logins.map(({ engine, account, pays }) => [engine, { account, pays }]));
      const some = present(n).filter((m) => n.first.includes(m.name));
      const maker = present(n).filter((m) => m.name === joint?.first);
      if (!joint) this.give(n, some.length ? some : present(n), o.latest, now);
      else if (maker.length) {
        this.give(n, maker, o.latest, now);
        n.joint = passed(joint, 'make');
      } else {
        // 누가 만드는지 요청이 말하지 않았다. 진행 대화가 만들거나 나눈다. 확인만 하는 참가자에게 만들라고 하지 않는다
        this.hand(n.control, o.latest, now);
        n.joint = passed(joint, null);
      }
      return n;
    });
    this.log(`AI discussion started in ${documentId}: ${present(e).length} member(s), ${o.rounds ?? e.rounds} round(s)`);
    this.onStart(talkOf(started));
    this.onChange(documentId, e.id);
  }

  /** 사용자가 언제든 한 역할의 허락을 거둔다. 다음 차례나 재시작도 자동으로 실행하지 않는다. */
  revokeRun(documentId: string, id: string, member: string, seen: unknown): void {
    const e = this.shown(documentId, id);
    const m = this.presentMember(e, member);
    if (e.state !== 'running' || !m.run?.grant || seen !== this.seenOf(e)) throw refuse('turn_changed', SETTINGS_CHANGED);
    this.recordPress(() => this.change(e, (n) => {
      const me = n.members.find((x) => x.chat === m.chat)!;
      me.run!.grant = null;
      delete me.run!.note;
      if (me.turn) {
        me.run!.failed = 'permission';
        me.turn.heldFrom = this.clock.now();
        this.unask(n, me.name);
      }
    }));
    this.onChange(documentId, e.id);
  }

  filesForRun(folder: string) {
    return backgroundFiles(folder, this.dataDir);
  }

  checkBackgroundFolder(raw: string): string {
    return backgroundFolder(raw.trim(), this.dataDir, BACKGROUND_REFUSALS.folder);
  }

  /** [다시 하기]. 실행이 실패해 멈춘 백그라운드 참가자의 실패를 지운다. 차례는 그대로이고 조용한 시간은 다시 잰다. 그 프로그램의 지금의 로그인으로 이어 간다. pays 는 화면이 보인 값을 내는 방법이고, 그 프로그램의 지금과 다르면 거절해 화면이 다시 보이게 한다. */
  retryRun(documentId: string, o: { id: string; member: string; background: readonly BackgroundStatus[]; pays?: Record<string, unknown>; seen?: unknown; permissions?: unknown }): void {
    const e = this.shown(documentId, o.id);
    const m = e.members.find((x) => x.name === o.member);
    if (!m) throw new AicError('TARGET_NOT_FOUND', `There is no member "${o.member}"`);
    if (e.state !== 'running' || m.dropped !== null || !isRunChat(m.chat) || !m.run || !(m.turn && m.run.failed || m.run.grant === null)) throw refuse('turn_not_failed', BACKGROUND_REFUSALS.notFailed);
    const pays = shownPays(e, o.pays);
    const login = readyRun(engineOf(m), o.background);
    if (pays[login.engine] !== login.pays) throw refuse('turn_changed', SETTINGS_CHANGED);
    if (o.seen !== this.seenOf(e)) throw refuse('turn_changed', SETTINGS_CHANGED);
    pickedRun(m.run, o.background);
    const [approved] = checkApprovals(o.permissions, [roleId(m)]);
    const grant = approveBackground(targetFor(e, m, login), approved.allow, this.dataDir);
    this.recordPress(() => this.change(e, (n) => {
      const me = n.members.find((x) => x.name === m.name)!;
      me.run!.grant = grant;
      delete me.run!.failed;
      delete me.run!.note;
      if (me.turn) me.turn.since = this.clock.now();
      this.unask(n, me.name);
      n.logins = { ...n.logins, [login.engine]: { account: login.account, pays: login.pays } };
    }));
    this.onChange(documentId, e.id);
  }

  // ---- 백그라운드 참가자의 실행(background.ts) ----

  /** 이 작업의 토론에 든 백그라운드 AI 의 프로그램. member 를 주면 그 참가자의 것만이다. */
  runEngines(documentId: string, member?: string): BackgroundEngine[] {
    const runs = runsIn(this.liveOf(documentId) ?? { members: [] }).filter((m) => member === undefined || m.name === member);
    return BACKGROUND_ENGINES.filter((x) => runs.some((m) => engineOf(m) === x));
  }

  /** 그 백그라운드 참가자의 프로그램. */
  runEngine(chat: string): BackgroundEngine {
    const m = this.all.flatMap(runsIn).find((x) => x.chat === chat);
    return m ? engineOf(m) : 'claude';
  }

  private runAccess(e: Exchange, m: TurnMember) {
    const grant = m.run?.grant;
    if (grant) {
      try {
        const allow = checkGrant(grant, targetFor(e, m, grant.scope), this.dataDir);
        return { folder: allow.readFolder ?? null, account: grant.scope.account, pays: grant.scope.pays, policy: backgroundPolicy('discussion', allow), grantId: grant.id };
      } catch { /* 실행을 보류한다. */ }
    }
    return { folder: null, account: null, blocked: true };
  }

  /** 각 도구 호출에서는 해당 역할만 다시 확인한다. 다른 작업의 폴더나 차례는 읽지 않는다. */
  runAllowed(document: string, exchange: string, chat: string, at: number, grantId: string): boolean {
    const e = this.liveOf(document);
    if (!e || e.id !== exchange || e.state !== 'running') return false;
    const m = e.members.find((member) => member.chat === chat);
    return !!m && m.dropped === null && m.turn?.at === at && !m.run?.failed && this.runAccess(e, m).grantId === grantId;
  }

  runMembers(): RunMember[] {
    return this.all.filter((e) => e.state === 'running').flatMap((e) =>
      runsIn(e).filter((m) => m.dropped === null).map((m) => ({
        document: e.document,
        exchange: e.id,
        chat: m.chat!,
        engine: engineOf(m),
        model: m.run?.model ?? null,
        effort: m.run?.effort ?? null,
        at: m.turn?.at ?? null,
        waits: m.turn?.cursor != null,
        failed: m.run?.failed !== undefined,
        again: m.turn !== null && m.run?.at === m.turn.at,
        turn: m.turn && this.waitingTurn(e, m),
        ...this.runAccess(e, m),
      })),
    );
  }

  runStarted(exchange: string, chat: string, at: number): void {
    this.editRun(exchange, chat, at, (m) => {
      const { failed: _failed, note: _note, ...run } = m.run ?? { engine: engineOf(m), starts: 0 };
      m.run = { ...run, starts: run.starts + 1, at };
    });
  }

  runFailed(exchange: string, chat: string, at: number, cause: BackgroundCause, note: string): void {
    this.editRun(exchange, chat, at, (m, n) => {
      m.run = { engine: engineOf(m), starts: 0, ...m.run, failed: cause, ...(note ? { note } : {}) };
      // 오래 조용히 일하다 멈춰도 사람이 [다시 하기] 를 누를 시간이 있게, 빼기까지는 멈춘 때부터 잰다
      m.turn!.heldFrom = this.clock.now();
      // 멈춘 것을 알았으니 더 기다릴지 묻지 않는다
      this.unask(n, m.name);
    });
    this.log(`AI discussion: a background member stopped (${cause})`);
  }

  private editRun(exchange: string, chat: string, at: number, edit: (m: TurnMember, n: Exchange) => void): void {
    const mine = (e: Exchange) => e.members.find((m) => m.chat === chat && m.turn?.at === at);
    const e = this.all.find((x) => x.id === exchange);
    if (e && mine(e)) this.quietly(e, (n) => edit(mine(n)!, n));
  }

  settled(documentId: string, then: () => void): void {
    void this.serial(documentId, async () => then()).catch((e: Error) => this.log(`AI discussion: ${e.message}`));
  }

  /** [안 하기]. 시작 전에만 된다. */
  decline(documentId: string, id: string): void {
    const e = this.shown(documentId, id);
    if (e.state !== 'waiting') throw refuse('turn_started', 'The discussion has already started. Stop it instead');
    this.end(e, 'declined', true);
  }

  /** [멈추기]. 저장 중인 글을 기다리지 않는다. */
  stop(documentId: string, id: string): void {
    const e = this.shown(documentId, id);
    if (e.state !== 'running') throw refuse('turn_not_started', 'The discussion has not started yet. Decline it instead');
    this.end(e, 'stopped', true);
  }

  /** [빼기]. 마지막 하나는 빼지 못한다. 도는 토론에서는 차례가 없는 참가자도 뺀다. 도는 함께 작업에서는 되지 않는다. */
  drop(documentId: string, id: string, member: string): void {
    const e = this.shown(documentId, id);
    if (e.state !== 'waiting' && e.joint) throw refuse('turn_started', 'Members can be taken out only before the start');
    this.presentMember(e, member);
    if (present(e).length === 1) throw refuse('turn_last_member', `The last member cannot be taken out. ${e.state === 'waiting' ? 'Decline the request' : 'Stop the discussion'} instead`);
    if (e.state === 'running') return this.press(e, (n) => this.takeOut(n, [member], 'person'));
    this.change(e, (n) => {
      const m = n.members.find((x) => x.name === member)!;
      m.dropped = 'person';
      vacate(m);
    });
    this.onChange(documentId, e.id);
  }

  /** [이번 차례 건너뛰기]. 도는 토론에서 답을 기다리는 참가자면 조용한 시간과 상관없이 된다. */
  skip(documentId: string, id: string, member: string): void {
    const e = this.shown(documentId, id);
    if (e.state !== 'running') throw refuse('turn_not_started', 'The discussion has not started yet');
    if (e.joint) throw refuse('turn_only_discussion', 'A turn can be skipped only in a discussion, not in a joint work');
    const m = this.presentMember(e, member);
    if (!awaited(m)) throw refuse('turn_not_waiting', 'AIC is not waiting for an answer of that member now. Read the discussion again');
    this.press(e, (n) => this.skipTurns(n, [member]));
  }

  /** [다시 넣기]. 도는 토론에서 빠진 참가자면 까닭과 상관없이 된다. 차례는 진행 대화의 다음 맡기기부터 받는다. */
  back(documentId: string, id: string, member: string): void {
    const e = this.shown(documentId, id);
    if (e.state !== 'running') throw refuse('turn_not_started', 'The discussion has not started yet');
    if (e.joint) throw refuse('turn_only_discussion', 'A member can be put back only in a discussion, not in a joint work');
    if (!e.members.some((m) => m.name === member && m.dropped !== 'person')) throw new AicError('TARGET_NOT_FOUND', `There is no member "${member}"`);
    this.checkBack(e, [member]);
    this.press(e, (n) => this.bringBack(n, [member], true));
  }

  /** [5회 더 하기]. 도는 동안 AI 마다 답하는 횟수를 늘린다. from 은 화면이 보인 횟수다. 옛 화면이나 다른 탭에서 눌러도 한 번만 늘게 한다. 두 번 누르기는 화면이 막는다. */
  more(documentId: string, o: { id: string; rounds: unknown; from: unknown }): void {
    const rounds = moreRounds(o.rounds);
    const e = this.shown(documentId, o.id);
    if (e.state !== 'running') throw refuse('turn_not_started', 'The discussion has not started yet');
    if (o.from !== e.rounds) throw refuse('turn_rounds_changed', `The number of rounds is ${e.rounds} now, not what the screen showed. Nothing was added. Read the discussion again`);
    this.press(e, (n) => addRounds(n, rounds, 'person'));
  }

  /** 다시 넣을 수 없는 참가자가 하나라도 있으면 거절한다. 빠진 사이에 다른 작업의 토론에 든 대화는 두 토론의 차례를 함께 받지 않게 넣지 않는다. */
  private checkBack(e: Exchange, names: readonly string[], lead = false): void {
    const members = e.members.filter((m) => names.includes(m.name));
    const which = (off: (m: TurnMember) => boolean) => members.filter(off).map((m) => m.name);
    const inside = which((m) => m.dropped === null);
    if (inside.length) throw refuse('turn_not_out', TURN_REFUSALS.notOut(inside));
    // 남은 횟수가 없으면 화면에 버튼이 없으므로, 사람에게 누르라고 하기 전에 본다
    const over = which((m) => leftOf(e, m) === 0);
    if (over.length) throw refuse('turn_no_rounds', TURN_REFUSALS.backNoRounds(over));
    const person = lead ? which((m) => m.out === 'person') : [];
    if (person.length) throw refuse('turn_person_out', TURN_REFUSALS.personOut(person));
    const busy = which((m) => m.chat !== null && this.busyElsewhere(e.document, m.chat));
    if (busy.length) throw refuse('turn_chat_busy', TURN_REFUSALS.backBusy(busy));
  }

  /** 사람이 누른 줄의 참가자. 도는 토론에서는 진행 대화나 AIC 가 누르기 바로 전에 뺐을 수 있어, 없는 이름과 가른다. */
  private presentMember(e: Exchange, name: string): TurnMember {
    const m = present(e).find((x) => x.name === name);
    if (m) return m;
    if (e.state === 'running' && e.members.some((x) => x.name === name)) throw refuse('turn_member_out', 'That member was already taken out of the discussion. Read the discussion again');
    throw new AicError('TARGET_NOT_FOUND', `There is no member "${name}"`);
  }

  /** 도는 토론에서 사람이 누른 것. 기다리는 참가자가 남지 않으면 진행 대화를 글을 쓸 차례로 깨운다. */
  private press(e: Exchange, edit: (n: Exchange) => void): void {
    this.recordPress(() => this.change(e, (n) => {
      edit(n);
      this.settle(n, this.clock.now());
    }));
    this.onChange(e.document, e.id);
  }

  // ---- AI 의 turn 요청 ----

  /**
   * apply_operation 의 turn 칸(turn-taking.md 3절). 같은 작업의 요청을 하나씩 처리한다. 차례는 검사, 저장, 파일에 적기, 커서 돌려주기, 알림이다.
   * 거절돼도 커서는 돌려준다. 여럿이 함께 답할 때 한 대화의 잘못된 요청이 모두를 막지 않게 하려는 것이다.
   */
  request(documentId: string, caller: TurnCaller, call: TurnCall, io: TurnIo): Promise<TurnReply> {
    return this.serial(documentId, async () => {
      let changed: string | null = null;
      let wait: 'person' | 'ai' | null = null;
      try {
        const r = await this.handle(documentId, caller, call, io);
        changed = r.changed;
        wait = cursorWait(r.out);
        return r.out;
      } finally {
        io.release();
        if (wait) this.refusedByCursor(documentId, caller.chat, wait);
        if (changed) this.onChange(documentId, changed);
      }
    });
  }

  /** 작업마다 하나씩 돌린다. 앞의 것이 실패해도 다음 것은 돈다. */
  private serial<T>(documentId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(documentId) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => undefined).then(() => {
      if (this.queues.get(documentId) === tail) this.queues.delete(documentId);
    });
    this.queues.set(documentId, tail);
    return run;
  }

  private async handle(documentId: string, caller: TurnCaller, call: TurnCall, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    const { turn } = call;
    if (!caller.local) throw refuse('turn_remote', TURN_REFUSALS.remote);
    const chat = caller.chat;
    if (!chat) throw refuse('turn_unknown_chat', TURN_REFUSALS.unknownChat(appKind(caller.app)));
    // 1. 받아들인 요청이 다시 왔다. 검사를 건너뛰어 같은 답을 준다. 번호는 대화와 짝이다
    const done = this.recorded(documentId, call.requestId);
    if (done) {
      if (done.chat !== chat || done.do !== recordedDo(turn) || (done.change === true) !== (turn.do === 'change') || done.quiet !== recordedQuiet(turn).quiet || done.back !== recordedQuiet(turn).back || done.more !== recordedQuiet(turn).more || done.saved !== call.steps > 0) throw new AicError('REQUEST_ID_REUSED', `Request id ${call.requestId} was already used with different content`);
      const out = done.saved ? (await io.save({})).out : await this.nothingSaved(io, isQuiet(turn) ? 'quiet' : turn.do === 'join' || turn.do === 'change' || turn.do === 'more' ? turn.do : 'ask');
      return { out: out.ok ? { ...out, turn: done.answer } : out, changed: null };
    }
    if (turn.do === 'ask') return this.ask(documentId, caller, chat, call, turn, io);
    if (turn.do === 'change') return this.changeAsk(documentId, caller, chat, call, turn, io);
    if (turn.do === 'join') return this.join(documentId, caller, chat, call, turn.as, io);
    if (isQuiet(turn)) return this.decide(documentId, caller, chat, call, turn, io);
    if (turn.do === 'more') return this.addMore(documentId, caller, chat, call, turn.rounds, io);
    // 새 요청이니 지금의 차례를 받은 대화다. 앞의 답을 되풀이한 요청은 그사이 받은 차례를 모를 수 있어 여기까지 오지 않는다. e 를 읽기 전에 한다. 건너뛴 뒤 새 차례를 받은 것을 모른 채
    // 앞 차례에 답하는 대화는 받은 것으로 하지 않는다. 거절된 답을 다시 보내도 앞 차례의 글이다
    const old = this.oldText(documentId, chat);
    this.called(documentId, chat, this.clock.now(), old);
    // 2. 지금 토론에서 이 대화의 몫
    const { e, p, control } = this.runningPart(documentId, chat, caller.session);
    if (control === (turn.do === 'answer')) throw refuse('turn_not_yours', TURN_REFUSALS.wrongRole(control));
    if (turn.do !== 'finish' && !p.turn) throw refuse('turn_not_yours', TURN_REFUSALS.notYours);
    if (turn.do === 'give' && p.turn?.ask) throw refuse('turn_quiet_ask', TURN_REFUSALS.quietAsk(p.turn.ask));
    if (control && p.turn?.fresh) throw refuse('turn_late_answer', TURN_REFUSALS.lateAnswer(p.turn.fresh));
    // 사람이 다시 넣거나 횟수를 늘린 것을 모른 채 끝내지 않게 한 번만 알린다. 알고도 끝내는 것은 받는다. 늘린 것은 차례가 없는 동안에도 알린다
    const unread = turn.do === 'finish' && p.turn ? this.backUnread(e) : [];
    const more = turn.do === 'finish' ? moreUnread(e) : 0;
    if (unread.length || more) {
      // 차례가 없을 때는 다시 들어온 참가자를 말하지 않으므로, 말한 것만 안 것으로 적는다
      this.quietly(e, p.turn ? readNews : (n) => void (n.moreNews && (n.moreNews.told = true)));
      if (!unread.length) throw refuse('turn_more_rounds', TURN_REFUSALS.moreRounds(more, e.rounds));
      throw refuse('turn_member_back', `${TURN_REFUSALS.memberBack(unread, p.turn?.ask)}${more ? `. ${moreText(more, e.rounds)}` : ''}`);
    }
    const to = turn.do === 'give' ? this.receivers(e, turn.to) : [];
    if (!call.plugin) throw refuse('turn_needs_write', TURN_REFUSALS.needsWrite);
    if (!e.joint && jointOnly(turn)) throw jointRefusal('turn_not_joint', JOINT_REFUSALS.notJoint, { holds: p.turn !== null });
    const report = e.joint ? checkReport(e.joint, turn, { making: e.joint.task === 'make', holds: p.turn !== null, to }) : undefined;
    const result = turn.do === 'finish' && e.talk ? talkResult(turn.result) : undefined;
    const handover = e.joint && report && (await this.handover(e, e.joint, p, report, io));
    if (turn.do === 'finish' && handover && !result?.unchecked) {
      const no = notChecked(e.joint!, handover.next(e.joint!), makersOf(e), { name: p.name, holds: p.turn !== null });
      if (no) throw no;
    }
    // 3. 저장. 다시 쓰는 것이므로 앞서 커서를 기다리던 표시는 지운다. 또 거절되면 다시 둔다
    if (p.turn) p.turn.cursor = null;
    // 묻는 차례는 저장하는 사이에 저절로 없어질 수 있다. 끝내기는 차례가 없어도 되므로 그 차례에 매이지 않게 한다
    const held = p.turn?.ask ? null : p.turn;
    const base = (old ? held?.over : undefined) ?? held?.revision;
    const floor = base ?? e.givenRevision;
    const agreed = turn.do === 'finish' ? this.allAgreed(e) : undefined;
    const { out, replayed } = await io.save({
      writer: { kind: 'ai', name: p.name, ...(p.app ? { app: p.app } : {}) },
      turn: { do: turn.do, ...(turn.do === 'answer' && turn.agree !== undefined && !old ? { agree: turn.agree } : {}), ...(agreed !== undefined ? { agreed } : {}), ...(turn.do === 'give' && this.opening(e) ? { opening: true as const } : {}), ...(handover?.made ? { made: handover.made } : {}) },
      ...(turn.do === 'answer' && base ? { turnBase: base } : {}),
    });
    if (!out.ok) return { out, changed: null };
    // 적히지 않은 요청이 다시 온 것이면, 차례를 받은 뒤에 저장된 글일 때만 받아들인다. 옛 요청에 turn 만 붙여 글 없이 넘기는 것을 막는다
    if (replayed !== null && floor !== null && revisionSeq(replayed) <= revisionSeq(floor)) throw refuse('turn_needs_write', TURN_REFUSALS.oldRequest);
    // 4. 차례를 옮긴다. 저장하는 사이에 끝났거나 이 차례가 없어졌으면 글만 남는다.
    const now = this.all.find((x) => x.id === e.id);
    const mine = now ? partyOf(now, chat) : null;
    if (!now || !live(now) || (held ? mine?.turn?.at !== held.at || now.give !== e.give : false)) {
      const answer = now ? this.answerOf(now, TURN_NOTES.kept(now.reason)) : { state: 'ended' as const, rounds: e.rounds, reason: 'work_gone' as const, note: TURN_NOTES.kept('work_gone') };
      if (now) this.quietly(now, (n) => { n.lastRevision = out.revision; keepRequest(n, { chat, id: call.requestId, do: turn.do, saved: true, answer }); });
      return { out: { ...out, turn: answer }, changed: null };
    }
    const post = postOf(out);
    const at = this.clock.now();
    let answer: TurnAnswer;
    try {
      answer = this.change(now, (n) => {
        const me = partyOf(n, chat)!;
        n.lastRevision = out.revision;
        // 저장하는 사이에 사람이 건너뛰었을 수 있어 지금의 것을 본다
        const { turn: mineNow } = me;
        const late = mineNow?.skipped === true;
        let note: string | null = null;
        me.turn = null;
        if (n.joint && handover) n.joint = handover.next(n.joint);
        if (turn.do === 'answer') {
          const m = me as TurnMember;
          delete m.took;
          m.answers += 1;
          if (late) this.unskip(m);
          // 읽지 않은 글에 합의한 것이 되지 않게 한다. 늦은 답의 합의는 그 차례를 준 맡기기의 것이고, 그사이 새 글이 나왔으면 진행 대화가 합의를 다시 묻게 적지 않는다
          m.answeredGive = late ? (mineNow.give ?? 0) : n.give;
          m.agree = old || m.answeredGive !== n.give ? null : turn.agree === true;
          n.answers.push(post);
          const lead = n.control.turn;
          if (late && lead && !lead.ask && lead.seen > 0) lead.fresh = [...(lead.fresh ?? []), m.name];
          this.settle(n, at);
          if (old || late) note = old ? TURN_NOTES.answeredOver : TURN_NOTES.answeredLate;
        } else if (turn.do === 'give') {
          n.post = post;
          const back = this.backUnread(n).filter((x) => !to.includes(x));
          const added = moreUnread(n);
          const got = n.members.filter((m) => to.includes(m.name) && m.dropped === null);
          if (got.length) this.give(n, got, out.revision, at);
          else {
            me.turn = mineNow;
            note = TURN_NOTES.gaveNobody(to);
          }
          // 차례를 넘긴 뒤에는 다음 글에 나오지 않으므로 이 답이 말한다
          if (got.length && (back.length || added)) note = [TURN_NOTES.gave(this.watchFor(n, chat, caller), !!n.joint), ...(back.length ? [backText(back)] : []), ...(added ? [moreText(added, n.rounds)] : [])].join(' ');
          if (n.joint) n.joint = passed(n.joint, turn.task!);
        } else {
          n.post = post;
          if (n.talk && result) n.talk.result = result;
          // 저장하는 사이에 사람이 다시 넣은 참가자는 이 글에 합의하지 않았다. 글은 이미 저장해 거절하지 못하므로 답이 말한다
          const known = this.backUnread(e);
          const came = this.backUnread(n).filter((x) => !known.includes(x) && n.members.find((m) => m.name === x)!.answeredGive !== n.give);
          this.closeExchange(n, agreed && this.allAgreed(n) ? 'agreed' : 'finished', at);
          me.tellEnd = false;
          if (came.length) note = TURN_NOTES.finishedBack(came);
          // 위에서 알렸으므로, 여기서 모르는 것은 저장하는 사이에 늘린 것이다
          if (moreUnread(n)) note = `${note ?? TURN_NOTES.finished} ${TURN_NOTES.finishedMore}`;
        }
        note ??= turn.do === 'answer' ? TURN_NOTES.answered : turn.do === 'give' ? TURN_NOTES.gave(this.watchFor(n, chat, caller), !!n.joint) : TURN_NOTES.finished;
        const a = this.answerOf(n, note);
        keepRequest(n, { chat, id: call.requestId, do: turn.do, saved: true, answer: a });
        return a;
      });
    } catch (e2) {
      this.log(`turns.json could not be written: ${(e2 as Error).message}`);
      return { out: { ...out, turn: this.answerOf(now, TURN_NOTES.notSaved) }, changed: null };
    }
    // 적지 못해도 토론은 끝났다. 나중에 다시 적는다
    if (turn.do === 'finish') await this.saveTalks(documentId);
    return { out: { ...out, turn: answer }, changed: now.id };
  }

  /** 도는 토론에서 이 대화의 몫. 들지 않았거나 빠졌거나 시작 전이면 거절한다. */
  private runningPart(documentId: string, chat: string, session: string | null, before: string = TURN_REFUSALS.notStarted): { e: Exchange; p: TurnParty; control: boolean } {
    const e = this.current(documentId, chat);
    const p = partyOf(e, chat);
    if (!p) {
      const gone = replacedOf(e, chat);
      throw refuse('turn_not_member', gone ? TURN_REFUSALS.replaced(gone.name, !!e.joint) : this.displaced(e, chat) ? TURN_REFUSALS.displaced(!!e.joint) : TURN_REFUSALS.notMember(e.state));
    }
    if (isMember(e, p) && p.dropped) throw refuse('turn_not_member', e.joint ? TURN_REFUSALS.droppedOutJoint : TURN_REFUSALS.droppedOut);
    if (!this.holdsRole(e, session, chat)) throw refuse('turn_not_yours', TURN_REFUSALS.secondName);
    if (e.state === 'waiting') throw refuse('turn_not_started', before);
    return { e, p, control: !isMember(e, p) };
  }

  /** 건너뛰거나 뺀 뒤 새 차례를 받았지만 아직 모르는 대화인가. 지금 보내는 답은 앞 차례의 글이다. */
  private oldText(documentId: string, chat: string): boolean {
    const e = this.liveOf(documentId);
    // 백그라운드 참가자는 차례마다 새 글을 받고 새로 켜진다
    const t = e && !isRunChat(chat) ? partyOf(e, chat)?.turn : null;
    return !!t && t.over !== undefined && t.seen === 0;
  }

  /** 진행 대화가 조용한 참가자를 어떻게 할지 정한다(TurnQuiet). 글은 저장하지 않는다. 사용자가 말로 시킬 수 있으므로 skip 과 drop 은 묻지 않은 참가자에게도 된다. back 만 빠진 참가자의 것이다. */
  private async decide(documentId: string, caller: TurnCaller, chat: string, call: TurnCall, turn: TurnQuiet, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    if (call.steps > 0) throw invalid(TURN_REFUSALS.quietSteps);
    // 사람의 버튼은 줄을 서지 않으므로 기다리는 일을 먼저 한다
    const out = await this.nothingSaved(io, 'quiet');
    // 그사이 답이 모두 와 글을 쓸 차례가 되었을 수 있다. 이 요청은 그것을 모르므로 받은 것으로 하지 않는다
    this.called(documentId, chat, this.clock.now(), true);
    const { e, control } = this.runningPart(documentId, chat, caller.session, TURN_REFUSALS.notStartedChange);
    if (e.joint) throw refuse('turn_only_discussion', TURN_REFUSALS.quietJoint);
    if (!control) throw refuse('turn_not_yours', TURN_REFUSALS.quietMember);
    const members = turn.do === 'back' ? e.members.filter((m) => m.dropped !== 'person') : present(e);
    const names = [...new Set(turn.to.map((t) => this.named(members.map((m) => m.name), t)))];
    if (!names.length) throw invalid('to has at least one member name');
    if (turn.do === 'back') this.checkBack(e, names, true);
    const { ask } = e.control.turn ?? {};
    const off = turn.do === 'drop' || turn.do === 'back' ? [] : names.filter((n) => (turn.do === 'wait' ? !ask?.includes(n) : !awaited(members.find((m) => m.name === n)!)));
    // 실행이 멈춰 답을 기다릴 것이 없는 백그라운드 참가자. 묻던 것은 멈출 때 그만두었다(runFailed)
    const stopped = members.filter((m) => names.includes(m.name) && awaited(m) && m.run?.failed).map((m) => m.name);
    if (turn.do === 'wait' && stopped.length) throw refuse('turn_not_waiting', TURN_REFUSALS.runStopped(stopped));
    if (off.length) throw refuse('turn_not_waiting', turn.do === 'wait' ? TURN_REFUSALS.notAsked(off) : TURN_REFUSALS.notWaiting(off));
    if (turn.do === 'drop' && names.length === members.length) throw refuse('turn_last_member', TURN_REFUSALS.lastMember);
    const now = this.clock.now();
    // 답이 사실과 다르지 않게, 닫힌 창과 멈춘 실행은 따로 말한다
    const sure = { closed: members.filter((m) => names.includes(m.name) && this.closedSince(e, m.chat) !== null).map((m) => m.name), stopped };
    try {
      const answer = this.change(e, (n) => {
        if (turn.do === 'skip') this.skipTurns(n, names);
        else if (turn.do === 'drop') this.takeOut(n, names, 'lead');
        else if (turn.do === 'back') this.bringBack(n, names, false);
        else for (const m of n.members.filter((x) => names.includes(x.name))) {
          m.turn!.heldFrom = now;
          this.unask(n, m.name);
        }
        const before = n.control.turn;
        this.settle(n, now);
        const lead = n.control.turn;
        // 새로 받은 차례와 남은 물음은 이 답이 말한다. 받은 것으로 적어 또 깨우지 않는다
        if (lead && (lead.ask || lead !== before)) Object.assign(lead, { seen: lead.wake, seenAt: now, told: true });
        const a = this.answerOf(n, TURN_NOTES.decided(turn.do, names, !lead ? { watch: this.watchFor(n, chat, caller) } : lead.ask ? { ask: lead.ask } : { turn: true }, sure));
        keepRequest(n, { chat, id: call.requestId, do: recordedDo(turn), ...recordedQuiet(turn), saved: false, answer: a });
        return a;
      });
      return { out: { ...out, turn: answer }, changed: e.id };
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
    }
  }

  /** 진행 대화가 사용자의 말을 듣고 횟수를 늘린다. 글은 저장하지 않고, 차례가 없어도 된다. 아무도 깨우지 않는다. */
  private async addMore(documentId: string, caller: TurnCaller, chat: string, call: TurnCall, rounds: number, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    if (call.steps > 0) throw invalid(TURN_REFUSALS.moreSteps);
    const out = await this.nothingSaved(io, 'more');
    this.called(documentId, chat, this.clock.now(), true);
    const { e, control } = this.runningPart(documentId, chat, caller.session, TURN_REFUSALS.notStartedChange);
    if (!control) throw refuse('turn_not_yours', TURN_REFUSALS.moreMember);
    try {
      const answer = this.change(e, (n) => {
        addRounds(n, rounds, 'ai');
        const lead = n.control.turn;
        const left = present(n).map((m) => ({ name: m.name, left: leftOf(n, m) }));
        const a = this.answerOf(n, TURN_NOTES.more(rounds, n.rounds, left, !lead ? { watch: this.watchFor(n, chat, caller) } : lead.ask ? { ask: lead.ask } : { turn: true }));
        keepRequest(n, { chat, id: call.requestId, do: 'give', more: rounds, saved: false, answer: a });
        return a;
      });
      return { out: { ...out, turn: answer }, changed: e.id };
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
    }
  }

  /**
   * 함께 작업의 차례를 넘기기 전에 파일과 화면이 바뀌었는지 견준다. 아무것도 바꾸지 않는다. next 는 견준 것을 적은 상태이고, 저장한 뒤 차례를 옮길 때 그 안에서 적는다. 저장하지 못하면
   * 버리고 다음 요청이 다시 견준다. made 는 플러그인이 글에 함께 적는 사실이다.
   */
  private async handover(e: Exchange, j: NonNullable<Exchange['joint']>, p: TurnParty, report: ReturnType<typeof checkReport>, io: TurnIo) {
    const making = p.turn !== null && (!isMember(e, p) || j.task === 'make');
    const alone = p.turn !== null && !making && e.members.filter((m) => m.turn).length === 1;
    const together = p.turn && !making ? e.givenTo : [];
    const { name } = p;
    const measured = await measure(j, report, await io.screens!(j.seq, e.post!.instance));
    const next = (now: NonNullable<Exchange['joint']>) => reported(now, { name, making, alone, together }, measured, report);
    return { next, made: madeOf(j, next(j), report) };
  }

  /** 기다리거나 도는 토론. 없으면 끝났는지, 처음부터 없는지로 갈라 거절한다. chat 을 주면 그 토론에 든 대화에게만 끝난 까닭을 알린다. */
  private current(documentId: string, chat?: string): Exchange {
    const e = this.liveOf(documentId);
    if (e) return e;
    const last = this.endedOf(documentId);
    if (!last) throw refuse('turn_not_started', TURN_REFUSALS.noDiscussion);
    if (chat !== undefined && !partyOf(last, chat)) throw refuse('turn_not_member', TURN_REFUSALS.notMember('ended'));
    throw refuse('turn_ended', TURN_REFUSALS.ended(last.reason!, !!last.joint));
  }

  private async ask(documentId: string, caller: TurnCaller, chat: string, call: TurnCall, turn: Extract<TurnRequest, { do: 'ask' }>, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    const live = this.liveOf(documentId);
    if (live) throw refuse('turn_waiting', live.state === 'waiting' && live.control.chat === chat ? TURN_REFUSALS.waitingOwn : TURN_REFUSALS.waiting);
    topicLine(turn.topic);
    await this.settleTalks(documentId);
    const work = await io.work();
    const app = appTitle(caller.app);
    // 아래의 것은 모두 글을 저장하기 전이다. 거절하면 아무것도 남지 않는다
    const asked = keepingMake(turn, () => this.settings(documentId, turn, null, work, app));
    if (asked.background.length) asked.background = pickedRuns(asked.background, await this.background([...new Set(asked.background.map((b) => b.engine))]));
    const { talk, team } = asked;
    if (asked.make && !call.steps && !work.editing) throw refuse('turn_needs_write', TURN_REFUSALS.needsWrite);
    const open = asked.chats.length ? await this.openChats(documentId) : [];
    // 여는 글이 이미 있으면 steps 가 비어도 된다. 그러면 엔진을 거치지 않는다
    const saving = call.steps > 0;
    const writer = { kind: 'ai' as const, name: app, app };
    const { out, replayed } = saving ? await io.save({ writer, turn: { do: 'ask' } }) : { out: await this.nothingSaved(io, 'ask'), replayed: null };
    if (!out.ok) return { out, changed: null };
    const last = this.endedOf(documentId);
    // 받은 차례가 없는 요청이라 마지막으로 끝난 토론과 견준다. 옛 요청만으로 확인 창이 뜨지 않게 한다
    if (replayed !== null && last?.lastRevision && revisionSeq(replayed) <= revisionSeq(last.lastRevision)) throw refuse('turn_needs_write', TURN_REFUSALS.oldRequest);
    const e: Exchange = {
      id: `turn-${randomUUID().slice(0, 8)}`,
      storage: work.storage,
      document: documentId,
      documentCreatedAt: work.createdAt,
      topic: '',
      rounds: TURN_ROUNDS_DEFAULT,
      state: 'waiting',
      reason: null,
      askedAt: this.clock.now(),
      startedAt: null,
      endedAt: null,
      give: 0,
      first: [],
      givenTo: [],
      givenRevision: null,
      lastRevision: out.revision,
      post: saving ? postOf(out as OperationOk) : { instance: work.editing, records: [] },
      answers: [],
      talk,
      control: { ...emptyParty(app), chat, app },
      members: [],
      requests: [],
    };
    const far = this.put(e, asked, open);
    const roles = (filled: boolean) => e.members.filter((m) => (m.chat !== null) === filled && !isRunChat(m.chat) && !m.opening).map((m) => m.name);
    const opening = e.members.filter((m) => m.opening).map((m) => m.name);
    const answer = this.answerOf(e, `${TURN_NOTES.asked(this.watchFor(e, chat, caller), roles(true), roles(false), talk.unrecorded, {
      ...(team ? { team: team.name, rules: team.rules !== undefined && e.rules !== undefined, own: turn.jobs !== undefined || turn.rules !== undefined } : {}),
      chats: asked.chats.length > 0,
      quiet: this.hushed(),
      jobs: e.members.filter((m) => m.job).map((m) => m.name),
      elsewhere: e.members.filter((m) => m.pick === 'elsewhere').map((m) => m.name),
      far,
      background: runsOf(e),
      opening,
      app,
      folder: e.joint?.folder,
    }, !!e.joint)}${e.joint ? jointAsked(e.joint.folder !== undefined) : ''}${newChatLines(documentId, opening, !!e.joint)}`);
    e.requests.push({ chat, id: call.requestId, do: 'ask', saved: saving, answer });
    try {
      this.write([...this.all, e]);
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      if (!saving) throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
      return { out: { ...out, turn: { state: 'ended', rounds: e.rounds, note: TURN_NOTES.notSaved } }, changed: null };
    }
    this.holdsRole(e, caller.session, chat);
    return { out: { ...out, turn: answer }, changed: e.id };
  }

  /**
   * 시작을 기다리는 자기 요청을 고친다(turn-taking.md 3절). 사람의 버튼은 줄을 서지 않으므로 기다리는 일(작업 읽기, 대화 찾기, 글 저장)을 모두 먼저 하고, 다시 읽은
   * 토론에 한 번에 얹는다. 그사이 사람이 시작했거나 거절했으면 글만 남는다.
   */
  private async changeAsk(documentId: string, caller: TurnCaller, chat: string, call: TurnCall, turn: Extract<TurnRequest, { do: 'change' }>, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    this.changeable(documentId, chat, caller.session);
    const work = await io.work();
    const background = await this.background(BACKGROUND_ENGINES.filter((x) => turn.chats?.some((c) => c.background === BACKGROUND_AIS[x].app)));
    const open = turn.chats?.length ? await this.openChats(documentId) : [];
    const e = this.changeable(documentId, chat, caller.session);
    const app = appTitle(caller.app);
    const asked = keepingMake(turn, () => this.settings(documentId, turn, e, work, app));
    asked.background = pickedRuns(asked.background, background, e);
    const saving = call.steps > 0;
    if (asked.make && !saving && !e.post?.instance) throw refuse('turn_needs_write', TURN_REFUSALS.needsWrite);
    const { out, replayed } = saving ? await io.save({ writer: { kind: 'ai', name: app, app }, turn: { do: 'ask' } }) : { out: { ok: true as const, revision: work.latest, summary: NOTHING_WRITTEN.change }, replayed: null };
    if (!out.ok) return { out, changed: null };
    if (replayed !== null && e.lastRevision && revisionSeq(replayed) <= revisionSeq(e.lastRevision)) throw refuse('turn_needs_write', TURN_REFUSALS.oldRequest);
    const now = this.all.find((x) => x.id === e.id);
    const record = (answer: TurnAnswer): TurnRecord => ({ chat, id: call.requestId, do: 'ask', change: true, saved: saving, answer });
    if (now?.state !== 'waiting') {
      const answer = now ? this.answerOf(now, TURN_NOTES.changeKept(now.reason)) : { state: 'ended' as const, rounds: e.rounds, reason: 'work_gone' as const, note: TURN_NOTES.changeKept('work_gone') };
      if (now) this.quietly(now, (n) => { n.lastRevision = out.revision; keepRequest(n, record(answer)); });
      return { out: { ...out, turn: answer }, changed: null };
    }
    try {
      const answer = this.change(now, (n) => {
        const before = settingsShown(n);
        const [jobs, chats] = [jobsIn(n), chatsIn(n)];
        this.put(n, asked, open);
        // 값이 그대로여도 고친 것이다. 사람이 창에서 고른 것을 되돌리라는 말일 수 있고, 여는 글만 바뀌었을 수도 있다
        n.changes = (n.changes ?? 0) + 1;
        if (saving) {
          n.post = postOf(out as OperationOk);
          n.lastRevision = out.revision;
        }
        const shown = settingsShown(n);
        const fields = Object.keys({ ...shown, ...before }).filter((k) => JSON.stringify(shown[k]) !== JSON.stringify(before[k]) && (k !== 'to' || turn.to !== undefined));
        const jobbed = rolesChanged(jobs, jobsIn(n));
        const { do: _, leavesOut, ...sent } = turn;
        const touched = [
          ...fields, ...Object.keys(sent), ...(leavesOut ? ['leaves_out'] : []), ...(asked.team ? ['rounds', 'rules'] : []), ...(saving ? ['text'] : []),
          ...[...jobbed, ...asked.texts.jobs.map((j) => j.name), ...(asked.team ? n.members.map((m) => m.name) : [])].map((name) => `job:${name}`),
          ...[...rolesChanged(chats, chatsIn(n)), ...[...asked.chats, ...asked.background].map((c) => c.name), ...asked.opening].map((name) => `chat:${name}`),
        ];
        n.touched = { ...n.touched, ...Object.fromEntries(touched.map((k) => [k, n.changes!])) };
        // 이번에 적은 역할의 것만 알린다. 앞에서 적은 역할의 창은 이미 열었을 수 있다
        const opening = n.members.filter((m) => m.opening && asked.opening.includes(m.name)).map((m) => m.name);
        // 부른 대화를 찾았는지가 답에 나타나지 않게, chats 가 있으면 늘 바뀐 것으로 적는다
        const a = this.answerOf(n, `${TURN_NOTES.changed([...fields, ...(jobbed.length ? ['jobs'] : []), ...(asked.chats.length ? ['chats'] : []), ...(asked.background.length ? ['background members'] : []), ...(opening.length ? ['new chats'] : [])], this.watchFor(n, chat, caller), runsOf(n), opening, app, n.joint?.folder)}${n.joint ? jointAsked(n.joint.folder !== undefined) : ''}${newChatLines(documentId, opening, !!n.joint)}`);
        keepRequest(n, record(a));
        return a;
      });
      this.holdsRole(e, caller.session, chat);
      return { out: { ...out, turn: answer }, changed: e.id };
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      if (!saving) throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
      return { out: { ...out, turn: this.answerOf(now, TURN_NOTES.changeNotSaved) }, changed: null };
    }
  }

  /** 이 대화가 고칠 수 있는, 시작을 기다리는 자기 요청. 아니면 까닭마다 거절한다. */
  private changeable(documentId: string, chat: string, session: string | null): Exchange {
    const e = this.liveOf(documentId);
    if (!e) {
      const last = this.endedOf(documentId);
      if (last && partyOf(last, chat)) throw refuse('turn_ended', TURN_REFUSALS.changeEnded(last.reason!));
      throw refuse('turn_not_started', TURN_REFUSALS.noneWaits);
    }
    if (e.control.chat !== chat || !this.holdsRole(e, session, chat, false)) throw refuse('turn_not_yours', TURN_REFUSALS.changeNotYours);
    if (e.state !== 'waiting') throw refuse('turn_started', TURN_REFUSALS.changeRuns);
    if (!e.talk) throw refuse('turn_old_request', TURN_REFUSALS.changeOld);
    return e;
  }

  /** 앞서 토론을 했는데 기록이 하나도 없는가. 시작하면 이 토론도 한 것이 되어 알 수 없으므로 만들 때 적어 둔다. */
  private unrecorded(documentId: string, talks: readonly TalkView[]): { unrecorded?: true } {
    return !talks.some((t) => !t.imported) && this.talkedBefore(documentId) ? { unrecorded: true } : {};
  }

  /**
   * 요청의 설정을 모두 검사한다. e 는 고칠 요청이고 처음 요청이면 null 이다. 아무것도 바꾸지 않고, 틀리면 모두 거절한다. 글을 저장하기 전에 부른다.
   */
  private settings(documentId: string, turn: Extract<TurnRequest, { do: 'ask' | 'change' }>, e: Exchange | null, work: TurnWork, app: string): AskedSettings {
    const team = turn.team === undefined ? null : askedTeam(turn, this.teams, work, app);
    // 남는 역할은 있던 이름 그대로 쓴다
    const names = !e || team || turn.members ? memberNames(team ? team.names : (turn.members ?? []), app, work.people).map((n) => e?.members.find((m) => same(m.name, n))?.name ?? n) : undefined;
    const members = names ?? present(e!).map((m) => m.name);
    const texts = askedTexts(turn, members);
    // 불러온 팀의 역할을 다시 넣으면 저장한 맡은 일도 함께 온다
    const back = team || !e?.team ? [] : members.filter((n) => !e.members.some((m) => m.name === n));
    const loaded = back.length ? this.teams().find((t) => sameName(t.name, e!.team!)) : undefined;
    const saved = loaded ? teamTexts(loaded).jobs.filter((j) => back.some((n) => same(n, j.name))) : [];
    const { chats, background, opening } = askedChats(turn.chats ?? [], members);
    for (const b of background) {
      const req = b.permissions?.readFolder;
      if (req?.folder) req.folder = backgroundFolder(req.folder, this.dataDir, BACKGROUND_REFUSALS.folder);
    }
    const named = (name: string) => chats.some((c) => c.name === name) || opening.includes(name);
    // 요청에 적힌 것과, 다시 부르지 않아 남는 것
    const stay = e ? runsIn(e).filter((m) => members.includes(m.name) && !named(m.name) && !background.some((b) => b.name === m.name)) : [];
    if (turn.folder !== undefined && (stay.some((m) => m.run?.permissions) || background.some((b) =>
      b.permissions || e?.members.some((m) => m.name === b.name && m.run?.engine === b.engine && m.run.permissions)))) {
      throw invalid('Use either the old folder or role permissions, not both.');
    }
    const runs = background.length > 0 || stay.length > 0;
    const readers = background.some((b) => b.engine === 'claude') || stay.some(readsFiles);
    if (runs && (turn.make || (turn.make === undefined && e?.joint))) throw refuse('turn_background_make', BACKGROUND_REFUSALS.make);
    if (turn.folder !== undefined && !readers) throw refuse('turn_folder', BACKGROUND_REFUSALS.folderAlone);
    const folder = turn.folder?.trim() ? backgroundFolder(turn.folder.trim(), this.dataDir, BACKGROUND_REFUSALS.folder) : turn.folder?.trim();
    const to = turn.to && [...new Set(turn.to.map((t) => this.named(members, t)))];
    const again = e && (turn.after === undefined || turn.after === (e.talk!.after ?? 'new'));
    const unrecorded = again ? e.talk!.unrecorded : this.unrecorded(documentId, work.talks).unrecorded;
    const talk = { ...(e ? changedTalk(turn, talkView(e.talk!), work.talks) : askedTalk(turn, work.talks)), ...(unrecorded ? { unrecorded } : {}) };
    return { ...(turn.topic === undefined ? {} : { topic: topicLine(turn.topic) }), ...(names ? { names } : {}), ...(to ? { to } : {}), ...(turn.rounds === undefined ? {} : { rounds: turn.rounds }), ...(team ? { team: team.team } : {}), ...(turn.make === undefined ? {} : { make: turn.make && jointSettings(turn.make, this.dataDir) }), texts, chats, background, opening, ...(folder === undefined ? {} : { folder }), saved, talk };
  }

  /**
   * 검사한 설정을 토론에 얹는다. 처음 요청이면 빈 토론에, 고치는 요청이면 저장한 뒤의 토론에 얹는다. 그사이 사람이 뺀 역할의 것은 건너뛰고 던지지 않는다. 이 작업을 쓰지 않는
   * 대화를 넣은 역할을 답한다.
   */
  private put(n: Exchange, a: AskedSettings, open: readonly OpenChat[]): string[] {
    const quiet = n.members.some((m) => m.asked !== undefined);
    if (a.topic !== undefined) n.topic = a.topic;
    const fresh = new Set<string>();
    if (a.names) {
      const all = present(n).every((m) => n.first.includes(m.name));
      n.members = a.names.map((name) => {
        const old = n.members.find((m) => m.name === name);
        if (old?.dropped === null) return old;
        fresh.add(name);
        return { ...emptyMember(name), ...(old?.job ? { job: old.job } : {}) };
      });
      const kept = firstOf(n);
      n.first = all || !kept.length ? [...a.names] : kept;
    }
    const names = present(n).map((m) => m.name);
    if (a.to) n.first = names.filter((x) => a.to!.includes(x));
    if (!n.first.length) n.first = names;
    const { first } = n;
    if (a.team) n.team = a.team.name;
    n.rounds = a.rounds ?? a.team?.rounds ?? n.rounds;
    const had = textsOf(n);
    const texts = withAsked(a.team ? teamTexts(a.team) : { ...had, jobs: [...had.jobs, ...a.saved] }, a.texts);
    setJobs(n.members, texts);
    if (texts.rules) n.rules = texts.rules;
    else delete n.rules;
    n.talk = a.talk;
    // 토론에서 여럿 가운데 하나만 처음 차례인 것도 to 로 부른 것이다
    const to = a.to ?? (n.joint ? n.joint.first && [n.joint.first] : first.length === 1 && names.length > 1 ? first : []);
    if (a.make) n.joint = newJoint(a.make);
    else if (a.make === null) delete n.joint;
    if (n.joint) {
      delete n.joint.first;
      if (to?.length === 1 && names.includes(to[0])) n.joint.first = to[0];
    }
    if (a.folder !== undefined || a.background.some((b) => b.permissions !== undefined)) delete n.folder;
    if (a.folder) n.folder = a.folder;
    for (const m of present(n)) {
      const pick = a.background.find((x) => x.name === m.name);
      if (!pick) continue;
      runBackground(m, pick);
      fresh.delete(m.name);
    }
    // 새 대화창을 바라는 역할이라 앞 토론의 대화를 넣지 않는다
    for (const m of present(n).filter((x) => a.opening.includes(x.name))) {
      vacate(m);
      m.opening = true;
      fresh.delete(m.name);
    }
    const far = this.fill(n, fresh, a.chats, open);
    // AI 가 부른 말을 지워 감춤을 풀지 못하게 한다. 풀리면 다른 빈 역할이 부른 대화를 찾았는지를 드러낸다
    if (quiet && !n.members.some((m) => m.asked !== undefined)) n.hush = true;
    return far;
  }

  /**
   * 사용자가 부른 대화와 앞 토론의 대화를 역할에 미리 넣는다. 새 역할(fresh)과 부른 말이 온 역할만 채우고, 시작은 그대로 사람이 누른다. 찾지 못한 역할은 비워 둔다. 사람이 정한
   * 다른 역할의 대화는 옮기지 않는다. 대화를 옮겨 빈 역할이 앱의 이름만 부른 것이면 그 앱의 남은 대화로 다시 채운다. 이 작업을 쓰지 않는 대화를 넣은 역할을 답한다.
   */
  private fill(n: Exchange, fresh: ReadonlySet<string>, chats: AskedSettings['chats'], open: readonly OpenChat[]): string[] {
    const said = new Map(chats.map((c) => [c.name, c.chat]));
    const mine = present(n).filter((m) => fresh.has(m.name) || said.has(m.name));
    if (!mine.length) return [];
    const last = new Map<string, string>();
    for (const m of mine) {
      const words = said.get(m.name);
      if (words !== undefined && m.chat !== null && appAsked(words) === m.app) last.set(m.name, m.chat);
      vacate(m);
      if (words !== undefined) m.asked = words;
    }
    const others = present(n).filter((m) => !mine.includes(m) && m.chat !== null);
    const chatsOf = (list: TurnMember[]) => list.map((m) => m.chat!);
    const rows = this.proposed(n.document, mine.map((m) => m.name), n.control.chat, n.team !== undefined, { said, last, open, fixed: chatsOf(others.filter((m) => !m.before)), placed: chatsOf(others.filter((m) => m.before)) });
    const again: AskedSettings['chats'] = [];
    rows.forEach(({ to, pick }, i) => {
      if (to) {
        // AIC 가 넣었던 다른 역할의 것이면 그 역할은 비고, 부른 말은 남는다
        for (const m of others.filter((x) => x.chat === to.chat)) {
          const { asked } = m;
          vacate(m);
          if (asked) m.asked = asked;
          if (asked && appAsked(asked)) again.push({ name: m.name, chat: asked });
        }
        Object.assign(mine[i], { chat: to.chat, app: to.app, joinedBy: 'line', before: true });
      }
      if (pick) mine[i].pick = pick;
    });
    const far = rows.filter((r) => r.pick === 'elsewhere' && !r.to!.here).map((r) => r.role);
    return again.length ? [...far, ...this.fill(n, new Set(), again, open)] : far;
  }

  /**
   * 역할마다 미리 넣을 대화. 이 작업에서 그 역할을 맡았던 대화가 먼저이고, 저장한 팀이면(team) 빈 역할에 다른 작업에서 맡았던 대화까지 본다. 진행 대화(lead)와 다른 토론에
   * 든 대화는 넣지 않고, 한 대화는 역할 하나다. 요청의 창과 화면에서 시작하는 창이 함께 쓴다. said 는 사용자가 역할의 대화를 부른 말이고 open 은 그것을 찾을 열린
   * 대화다. 하나로 정한 것이 먼저이고, 앱의 이름만 불렀으면 앞서 맡았던 그 앱의 대화, 남은 그 앱의 대화 차례다. 부른 말이 있는데 찾지 못하면 비워 둔다. last 는 앱의 이름을 다시 부른 역할이
   * 맡겼던 그 앱의 대화다. 다른 대화로 바꾸라는 말이라 남은 것이 없을 때만 다시 넣는다. fixed 는 사람이
   * 정해 둔 대화이고, placed 는 AIC 가 다른 역할에 넣어 둔 것이라 바로 부른 말로만 옮긴다.
   */
  proposed(documentId: string, roles: readonly string[], lead: string | null, team: boolean, o: { said?: ReadonlyMap<string, string>; last?: ReadonlyMap<string, string>; open?: readonly OpenChat[]; fixed?: readonly string[]; placed?: readonly string[] } = {}): Array<{ role: string; to: PickedChat | null; pick?: 'elsewhere' | 'leads' }> {
    const used = new Set([lead, ...(o.fixed ?? [])]);
    // 진행 대화는 역할을 맡지 못하므로 부른 말과 견주지 않는다
    const open = (o.open ?? []).filter((c) => c.chat !== lead);
    const take = (list: readonly PickedChat[], placed = o.placed ?? []): PickedChat | null => {
      const c = list.find((x) => !used.has(x.chat) && !placed.includes(x.chat) && !this.busyElsewhere(documentId, x.chat) && this.unpickable(documentId, x.chat) === null) ?? null;
      if (c) used.add(c.chat);
      return c;
    };
    const picked = (c: OpenChat): PickedChat => ({ chat: c.chat, app: c.app });
    const named = roles.map((role) => {
      const words = o.said?.get(role);
      const c = words === undefined ? null : namedChat(words, open);
      return { role, words, app: words === undefined ? null : appAsked(words), to: take(c ? [picked(c)] : [], []) };
    });
    const known = named.map(({ role, words, app, to }) => {
      const had = this.before(documentId, role);
      return { role, words, app, had, to: to ?? take(had && had.chat !== o.last?.get(role) && (words === undefined || had.app === app) ? [had] : []) };
    });
    const lastly = (role: string, list: OpenChat[]) => list.sort((a, b) => Number(a.chat === o.last?.get(role)) - Number(b.chat === o.last?.get(role)));
    const rows = known.map((r) => ({ ...r, to: r.to ?? take(r.app ? lastly(r.role, appChats(r.app, open)).map(picked) : []) }));
    return rows.map(({ role, words, had, to }) => {
      if (to || !team || words !== undefined) return { role, to };
      const others = this.elsewhere(documentId, role);
      const found = take(others);
      if (found) return { role, to: found, pick: 'elsewhere' };
      return { role, to: null, ...(lead !== null && [had, ...others].some((c) => c?.chat === lead) ? { pick: 'leads' as const } : {}) };
    });
  }

  /** 앞 토론에서 맡은 일과 규칙. 견주는 데만 쓴다. */
  private lastTexts(documentId: string): RoleTexts {
    const parts = this.lastParts(documentId);
    const rules = parts.find((p) => p.rules)?.rules;
    return { jobs: parts.flatMap((p) => (p.role !== null && p.job ? [{ name: p.role, job: p.job }] : [])), ...(rules ? { rules } : {}) };
  }

  /**
   * 참가. as 가 이름과 코드면 사람이 붙여 넣은 줄이고, 앞서 맡은 대화를 바꾼다. 도는 토론에서는 그 줄로만, 앞의 대화창이 닫혔을 때만 이어받는다. 붙여 넣은 대화를 AIC 가 미리 넣은 다른 역할은 비운다. 이름만이면 AI 가 아직 아무도 맡지 않은 역할을 스스로 맡는 것이다
   * (chat-receiver.md 3절). 이름에 '-' 가 들 수 있어 코드가 맞는 것을 먼저 본다.
   */
  private async join(documentId: string, caller: TurnCaller, chat: string, call: TurnCall, as: string, io: TurnIo): Promise<{ out: TurnReply; changed: string | null }> {
    if (call.steps > 0) throw invalid(TURN_REFUSALS.joinSteps);
    const out = await this.nothingSaved(io, 'join');
    const e = this.current(documentId);
    const cut = as.lastIndexOf('-');
    const lined = cut > 0 ? e.members.find((x) => same(x.name, as.slice(0, cut).trim()) && x.code === as.slice(cut + 1).trim()) : undefined;
    // 도는 중에 이어받으면 코드가 바뀐다. 이어받은 대화에 같은 줄을 또 붙여 넣은 것은 이미 든 대화다
    const mine = cut > 0 && e.state === 'running' ? e.members.find((x) => x.chat === chat && same(x.name, as.slice(0, cut).trim())) : undefined;
    const m = lined ?? mine ?? e.members.find((x) => same(x.name, as.trim()));
    if (!m || m.dropped === 'person') throw refuse('turn_name', TURN_REFUSALS.wrongLine(e.state));
    // 시작 전에 사람이 다른 역할의 줄을 붙여 넣었으면 미리 넣은 역할을 비운다. AI 가 스스로 옮기지는 못한다
    const filled = lined && e.state === 'waiting' ? prefilled(e, chat) : null;
    const old = filled === m ? null : filled;
    const now = old ? null : partyOf(e, chat);
    if ((now && now !== m) || !this.holdsRole(e, caller.session, chat, false)) throw refuse('turn_name', TURN_REFUSALS.secondName);
    // 사람이 같은 줄을 두 번 붙여 넣을 수 있다. 이미 든 대화면 지금 상태를 답한다
    if (!now && e.state !== 'waiting') {
      if (!lined) throw refuse('turn_not_member', TURN_REFUSALS.notMember(e.state));
      if (m.dropped) throw refuse('turn_not_member', TURN_REFUSALS.roleDropped(m.name, !e.joint && leftOf(e, m) > 0));
      if (m.chat && !this.closedNow(e, m)) {
        if (isRunChat(m.chat)) throw refuse('turn_role_open', BACKGROUND_REFUSALS.roleOpen(m.name));
        const unseen = this.shut(e.document, m.chat) === 'unknown';
        throw refuse('turn_role_open', unseen ? TURN_REFUSALS.roleUnseen(m.name, !!e.joint) : TURN_REFUSALS.roleOpen(m.name, m.chat.startsWith('codex:')));
      }
      return { out: { ...out, turn: this.takeOver(e, m, caller, chat, call.requestId) }, changed: e.id };
    }
    if (now && e.state === 'running' && m.dropped) throw refuse('turn_not_member', e.joint ? TURN_REFUSALS.droppedOutJoint : TURN_REFUSALS.droppedOut);
    const free = this.freeRoles(e);
    // opening 인 역할은 요청이 비우라고 해서 빈 것이라, 부른 대화를 찾았는지가 드러나지 않는다
    if (!lined && m.chat !== chat && !m.opening && !free.includes(m.name)) throw refuse('turn_role_taken', TURN_REFUSALS.roleTaken(m.name, free));
    // 스스로 맡은 대화에 사람이 줄을 붙여 넣으면 사람이 정한 것이 된다. 이름만 다시 보낸 것은 바꾸지 않는다
    const by = lined ? 'line' : now ? (m.joinedBy ?? 'line') : 'self';
    const moved = !now || by !== (m.joinedBy ?? 'line') || (lined !== undefined && m.before === true);
    let answer: TurnAnswer;
    try {
      answer = this.change(e, (n) => {
        const me = n.members.find((x) => x.name === m.name)!;
        if (old) vacate(n.members.find((x) => x.name === old.name)!);
        me.chat = chat;
        me.joinedBy = by;
        if (lined || !now) {
          delete me.before;
          delete me.pick;
          delete me.asked;
          delete me.opening;
          delete me.run;
        }
        me.app = appTitle(caller.app);
        const watch = this.watchFor(n, chat, caller);
        const note = n.state === 'waiting' ? TURN_NOTES.joined(me.name, watch, this.place(n)) : TURN_NOTES.already(me.name, me.turn ? yourTurnNote(this.waitingTurn(n, me), 'read_changes') : n.joint ? JOINT_WAITS : STATE_NOTES.memberWaits, watch);
        const a = { ...this.answerOf(n, note), topic: n.topic };
        keepRequest(n, { chat, id: call.requestId, do: 'join', saved: false, answer: a });
        return a;
      });
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
    }
    this.holdsRole(e, caller.session, chat);
    return { out: { ...out, turn: answer }, changed: moved ? e.id : null };
  }

  /**
   * 도는 토론에서 닫힌 대화의 역할을 이 대화가 이어받는다(turn-taking.md 4절). 참가자의 수, 남은 횟수, 앞의 답은 그대로이고, 쥐고 있던 차례는 이 대화에 새로
   * 알린다. 옛 대화는 적어 두어, 다시 열려도 쓰지 못하고 왜인지 안다. 코드를 바꾸어 옛 대화가 받은 줄로는 되찾지 못한다.
   */
  private takeOver(e: Exchange, m: TurnMember, caller: TurnCaller, chat: string, requestId: string): TurnAnswer {
    let answer: TurnAnswer;
    let taken!: Exchange;
    try {
      answer = this.change(e, (n) => {
        const me = n.members.find((x) => x.name === m.name)!;
        n.replaced = [...(n.replaced ?? []).filter((r) => r.chat !== chat && r.chat !== me.chat), ...(me.chat ? [{ name: me.name, chat: me.chat, ...(n.joint ? { halt: true as const } : {}) }] : [])];
        Object.assign(me, { chat, app: appTitle(caller.app), joinedBy: 'line', code: newCode(), took: true });
        delete me.before;
        delete me.pick;
        delete me.asked;
        delete me.run;
        delete me.over;
        // 건너뛴 차례는 닫힌 대화가 하던 일이다. 앞의 글을 모르는 새 대화는 다음 차례부터 한다
        if (me.turn?.skipped) me.turn = null;
        if (me.turn) this.hand(me, me.turn.revision, this.clock.now());
        this.unask(n, me.name);
        const a = { ...this.answerOf(n, TURN_NOTES.tookOver(me.name, me.turn !== null, this.watchFor(n, chat, caller), !!n.joint, this.place(n))), topic: n.topic };
        keepRequest(n, { chat, id: requestId, do: 'join', saved: false, answer: a });
        taken = n;
        return a;
      });
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      throw refuse('turn_not_saved', TURN_REFUSALS.saveFailed);
    }
    this.holdsRole(e, caller.session, chat);
    this.log(`AI discussion in ${e.document}: another chat took over a member whose chat window was closed`);
    // 받는 대화의 목록과 다음 토론이 이 역할을 새 대화의 것으로 안다
    this.onStart(talkOf(taken));
    return answer;
  }

  /** 엔진을 거치지 않는 요청의 답. */
  private async nothingSaved(io: TurnIo, what: keyof typeof NOTHING_WRITTEN): Promise<{ ok: true; revision: RevisionId; summary: string }> {
    return { ok: true, revision: (await io.work()).latest, summary: NOTHING_WRITTEN[what] };
  }

  private recorded(documentId: string, requestId: string): TurnRecord | null {
    for (const e of this.all) if (e.document === documentId) for (const r of e.requests) if (r.id === requestId) return r;
    return null;
  }

  /** 이 세션이 이 토론에서 그 대화만 맡는가. note 면 적어 둔다. 세션을 모르는 연결은 본 것으로 한다. */
  private holdsRole(e: Exchange, session: string | null, chat: string, note = true): boolean {
    if (!session) return true;
    let map = this.sessions.get(e.id);
    if (!map) this.sessions.set(e.id, (map = new Map()));
    const before = map.get(session);
    if (before !== undefined) return before === chat;
    if (note) map.set(session, chat);
    return true;
  }

  private named(members: string[], raw: string): string {
    const found = members.find((n) => same(n, raw.trim()));
    if (!found) throw refuse('turn_name', TURN_REFUSALS.noSuchName(raw.trim().slice(0, TURN_NAME_MAX), members));
    return found;
  }

  /** give 의 to. 없는 이름이나 빠진 참가자, 횟수가 남지 않은 참가자를 거절한다. */
  private receivers(e: Exchange, to: string[]): string[] {
    const members = present(e);
    const left = (m: TurnMember) => leftOf(e, m);
    const none = (list: string[]) => {
      const text = TURN_REFUSALS.noRounds(list, !!e.joint);
      return e.joint ? jointRefusal('turn_no_rounds', text, { j: e.joint, holds: true }) : refuse('turn_no_rounds', text);
    };
    if (!members.some((m) => left(m) > 0)) throw none([]);
    if (to.length === 0) throw invalid('to has at least one member name');
    const names = [...new Set(to.map((t) => this.named(members.map((m) => m.name), t)))];
    const over = names.filter((n) => left(members.find((m) => m.name === n)!) <= 0);
    if (over.length) throw none(over);
    return names;
  }

  /** 마지막 맡기기가 남은 참가자 모두에게 갔고 모두 agree 로 답했는가. */
  private allAgreed(e: Exchange): boolean {
    const members = present(e);
    return e.give > 0 && members.length > 0 && members.every((m) => e.givenTo.includes(m.name) && !m.turn && m.answeredGive === e.give && m.agree === true);
  }

  /** 이 대화를 깨울 수 없으면 켤 명령이다. Codex 의 watcher 는 코어가 켜므로 AI 에게 말하지 않는다. */
  private watchFor(e: Exchange, chat: string, caller: TurnCaller): string | null {
    return caller.watch && appKind(caller.app) === 'claude' && this.unreachable(e.document, chat) !== null ? caller.watch : null;
  }

  // ---- 상태를 바꾸는 작은 것들. 모두 change 안에서 복사본에 한다 ----

  private hand(p: TurnParty, revision: RevisionId, at: number): void {
    const { run } = p as Partial<TurnMember>;
    delete run?.failed;
    delete run?.note;
    p.turn = { revision, at, since: at, wake: 1, wokeAt: at, seen: 0, quietWoken: false, cursor: null, told: false };
  }

  /**
   * 진행 대화에게 차례를 준다. ask 면 조용한 이 참가자들을 어떻게 할지 묻는 차례다. 묻는 차례를 대신하거나 그 뒤에 오는 차례는 깨우기 번호를 잇는다. 맡기기 번호가 같아서, 번호가 1 로 돌아가면
   * aic watch 가 이미 알린 차례로 본다.
   */
  private handLead(n: Exchange, at: number, ask?: string[]): void {
    const first = Math.max(n.control.turn?.wake ?? 0, n.woken ?? 0) + 1;
    this.hand(n.control, n.lastRevision ?? n.givenRevision!, at);
    if (first > 1) Object.assign(n.control.turn!, { wake: first, first });
    if (ask) n.control.turn!.ask = ask;
  }

  /** 조용해진 참가자들을 어떻게 할지 진행 대화에게 묻는다. 이미 묻고 있으면 이름을 더하고 다시 깨운다. */
  private askLead(n: Exchange, names: string[], at: number): void {
    const t = n.control.turn;
    if (!t?.ask) return this.handLead(n, at, names);
    t.ask.push(...names);
    t.told = false;
    this.wakeAgain(t, at);
  }

  /** 그 참가자를 더는 묻지 않는다. 물을 것이 남지 않으면 묻는 차례를 없앤다. */
  private unask(n: Exchange, name: string): void {
    const t = n.control.turn;
    if (!t?.ask?.includes(name)) return;
    t.ask = t.ask.filter((x) => x !== name);
    if (t.ask.length) return;
    n.woken = t.wake;
    n.control.turn = null;
  }

  private skipTurns(n: Exchange, names: readonly string[]): void {
    for (const m of n.members.filter((x) => names.includes(x.name))) {
      Object.assign(m.turn!, { skipped: true, give: n.give });
      m.skips = (m.skips ?? 0) + 1;
      this.unask(n, m.name);
    }
  }

  /** 건너뛴 차례의 답이 왔다. 답 없이 쓴 횟수가 답한 횟수가 된다. */
  private unskip(m: TurnMember): void {
    m.skips = Math.max(0, (m.skips ?? 0) - 1);
    if (!m.skips) delete m.skips;
  }

  /** 도는 중에 뺀다. 대화 번호는 남겨 그 대화가 왜 쓰지 못하는지 안다. out 이 없으면 함께 작업이다. */
  private takeOut(n: Exchange, names: readonly string[], out?: TurnMember['out']): void {
    for (const m of n.members.filter((x) => names.includes(x.name))) {
      // 다시 들어온 뒤에도 빠질 때 하던 일의 글을 보낼 수 있다
      if (out && m.turn) m.over = textOf(m.turn);
      m.turn = null;
      m.dropped = 'quiet';
      if (m.run) m.run.grant = null;
      if (out) m.out = out;
      delete m.back;
      delete m.backNews;
      this.unask(n, m.name);
    }
  }

  /** 도는 토론에서 빠진 참가자를 다시 넣는다. 맡은 일, 횟수, 앞의 답은 그대로이고 차례는 주지 않는다. person 이면 사람이 넣은 것이라 진행 대화에게 알릴 것으로 적는다. */
  private bringBack(n: Exchange, names: readonly string[], person: boolean): void {
    for (const m of n.members.filter((x) => names.includes(x.name))) {
      m.dropped = null;
      delete m.out;
      delete m.run?.failed;
      delete m.run?.note;
      m.took = true;
      m.back = true;
      if (person) m.backNews = 'new';
    }
  }

  /** 답을 기다리는 참가자가 남지 않았으면 진행 대화에게 글을 쓸 차례를 준다. 이미 쥐었으면 그대로 둔다. */
  private settle(n: Exchange, at: number): void {
    if (waitingOn(n).length || (n.control.turn && !n.control.turn.ask)) return;
    this.handLead(n, at);
    if (n.joint) n.joint = passed(n.joint, null);
  }

  private give(n: Exchange, to: TurnMember[], revision: RevisionId, at: number): void {
    n.give += 1;
    delete n.woken;
    n.givenTo = to.map((m) => m.name);
    n.givenRevision = revision;
    n.answers = [];
    for (const m of n.members) delete m.backNews;
    delete n.moreNews;
    for (const m of to) {
      const over = m.turn?.skipped ? textOf(m.turn) : m.over;
      delete m.back;
      delete m.over;
      this.hand(m, revision, at);
      if (over) m.turn!.over = over;
    }
  }

  private wakeAgain(t: HeldTurn, at: number): void {
    t.wake += 1;
    t.wokeAt = at;
  }

  private closeExchange(n: Exchange, reason: TurnEndReason, at: number, tell = true): void {
    n.state = 'ended';
    for (const m of runsIn(n)) if (m.run) delete m.run.grant;
    n.reason = reason;
    n.endedAt = at;
    if (n.joint && n.startedAt !== null) {
      // 고치던 중이거나 고칠 수 있던 대화는 끝난 것을 모른 채 더 고칠 수 있다
      const cut = reason === 'stopped' || reason === 'no_answer';
      const atWork = partiesOf(n).filter((p) => p.turn && (p === n.control ? cut : n.joint!.task === 'make'));
      if (reason !== 'work_gone') for (const p of atWork) p.halt = true;
      n.joint.outcome = outcomeOf(n.joint, { atWork: cut || atWork.length > 0, unchecked: n.talk?.result?.unchecked !== undefined });
    }
    for (const p of partiesOf(n)) {
      p.turn = null;
      p.tellEnd = tell && p.chat !== null;
    }
  }

  // ---- 파일 ----

  /** 모두 쓴 뒤에 바꾼다. 쓰지 못하면 던지고 메모리도 그대로다. */
  private write(all: Exchange[]): void {
    const kept = lastEnded(all);
    this.store.write(kept);
    const late = this.retry !== null;
    this.retry?.();
    this.retry = null;
    this.all = kept;
    this.savedCallsAt = this.clock.now();
    for (const map of [this.sessions, this.handed]) for (const id of map.keys()) if (!kept.some((e) => e.id === id && live(e))) map.delete(id);
    this.schedule();
    // 파일에 쓰지 못한 동안 미룬 기록
    if (late) void this.saveTalks();
  }

  private change<T>(e: Exchange, edit: (next: Exchange) => T): T {
    const next = structuredClone(e);
    const out = edit(next);
    this.write(this.all.map((x) => (x.id === e.id ? next : x)));
    return out;
  }

  /** 쓰지 못해도 메모리는 바꾼다. 끝내기와 알림의 표시처럼 허락을 줄이거나 되풀이만 막는 것에 쓴다. */
  private quietly(e: Exchange, edit: (next: Exchange) => void): void {
    try {
      this.change(e, edit);
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      const next = structuredClone(e);
      edit(next);
      this.all = lastEnded(this.all.map((x) => (x.id === e.id ? next : x)));
      this.schedule();
      this.saveLater();
    }
  }

  /** 메모리에만 남은 것을 쓸 때까지 다시 쓴다. 사람이 멈춘 토론이 다시 켠 뒤 되살아나지 않게 한다. 시계는 프로그램이 끝나는 것을 막지 않는다. */
  private saveLater(): void {
    if (this.closed || this.retry) return;
    this.retry = this.clock.later(() => {
      try {
        this.write(this.all);
      } catch {
        this.retry = null;
        this.saveLater();
      }
    }, RETRY_SAVE_MS);
  }

  private end(e: Exchange, reason: TurnEndReason, tell: boolean): void {
    this.quietly(e, (n) => this.closeExchange(n, reason, this.clock.now(), tell));
    void this.saveTalks(e.document);
    this.onChange(e.document, e.id);
  }

  // ---- 끝난 토론의 기록 ----

  /**
   * 끝난 토론을 작업에 적는다. 하나라도 적지 못했으면 false 이고 시계가 다시 적는다. 던지지 않는다. 끝난 것은 되돌리지 않는다. 끝난 것을 turns.json 에 아직
   * 쓰지 못했으면 쓴 뒤에 적는다. 먼저 적고 꺼지면 다시 켠 뒤 토론이 되살아나 이어지는데, 그 끝은 이미 기록이 있어 적지 못한다.
   */
  private async saveTalks(documentId?: string): Promise<boolean> {
    const ended = this.all.filter((e) => unsaved(e) && (documentId === undefined || e.document === documentId));
    if (ended.length && this.retry) return false;
    const done = await Promise.all(ended.map((e) => this.saveTalk(e)));
    return done.every(Boolean);
  }

  /** 적는 중이면 그것을 함께 기다린다. 적은 뒤 turns.json 의 표시를 남기지 못하고 꺼져도, 같은 토론의 기록이 있으면 다시 적지 않는다. */
  private saveTalk(e: Exchange): Promise<boolean> {
    const now = this.talkSaves.get(e.id);
    if (now) return now;
    const run = this.writeTalk(endedTalk(e))
      .then(
        () => {
          const saved = this.all.find((x) => x.id === e.id);
          if (saved?.talk && !this.closed) this.quietly(saved, (n) => { n.talk!.saved = true; });
          return true;
        },
        (err: unknown) => {
          if (!this.talkFailed.has(e.id)) this.log(`The record of the AI discussion in ${e.document} could not be saved yet, so AIC keeps trying: ${(err as Error).message}`);
          this.talkFailed.add(e.id);
          if (!this.closed) this.talkRetry ??= this.clock.later(() => { this.talkRetry = null; void this.saveTalks(); }, TALK_RETRY_MS);
          return false;
        },
      )
      .finally(() => this.talkSaves.delete(e.id));
    this.talkSaves.set(e.id, run);
    return run;
  }

  /** 새 토론을 만들기 전에 앞 토론을 적는다. 적지 못하면 새 토론이 앞의 맥락을 모르게 되므로 거절한다. */
  private async settleTalks(documentId: string): Promise<void> {
    if (this.retry) {
      try {
        this.write(this.all);
      } catch {
        // 아래에서 거절하고, 시계가 다시 쓴다
      }
    }
    if (!(await this.saveTalks(documentId))) throw refuse('turn_talk_not_saved', TURN_REFUSALS.talkNotSaved);
  }

  // ---- 도구 호출과 커서 ----

  /**
   * 그 대화가 이 작업의 도구를 불렀다. startedAt 은 호출이 시작된 때다. 차례를 받기 전에 시작된 호출은 차례를 받은 것으로 보지 않는다. 답에 한 번
   * 실을 안내(차례가 왔다, 끝났다)를 돌려준다. quiet 는 답이 스스로 말하는 도구다. 조용하지 않은 것만 적고, 받은 것은 답을 정한 뒤에 적는다(turn
   * 요청은 handle, read_changes 는 다시 부른다). 답에 없는 차례를 받은 것으로 하지 않으려는 것이다. doing 은 그 대화가 지금 하고 있다고 적은 말이다. 조용해서 진행 대화에게 묻던 참가자면 다시
   * 일하는 것이므로 묻기를 그만둔다.
   */
  called(documentId: string, chat: string, startedAt: number, quiet = false, doing?: string): string | null {
    const e = this.liveOf(documentId);
    const p = e ? partyOf(e, chat) : null;
    if (e && p?.turn && startedAt >= p.turn.at) {
      const t = p.turn;
      const received = !quiet && t.seen < t.wake && startedAt >= t.wokeAt;
      t.since = Math.max(t.since, this.clock.now());
      if (received) Object.assign(t, { seen: t.wake, seenAt: this.clock.now() });
      const line = doingLine(doing);
      if (line) t.doing = line;
      const note = !t.told && !quiet ? yourTurnNote(this.waitingTurn(e, p), 'read_changes') : null;
      if (!quiet) t.told = true;
      // 때는 메모리에 정확히 두고 파일에는 이따금 적는다. 다시 켠 뒤 처리된 차례로 또 깨우지 않게 받은 것은 바로 적는다
      if (e.control.turn?.ask?.includes(p.name) && isMember(e, p)) {
        this.quietly(e, (n) => this.unask(n, p.name));
        this.onChange(documentId, e.id);
      } else if (received || this.clock.now() - this.savedCallsAt >= CALL_SAVE_MS) this.quietly(e, () => {});
      else this.schedule();
      return note;
    }
    const last = e ? null : this.endedOf(documentId);
    const mine = last ? partyOf(last, chat) : null;
    if (!last || !mine?.tellEnd || quiet) return null;
    this.quietly(last, (n) => { partyOf(n, chat)!.tellEnd = false; });
    return `${endedNote(last.reason!, !!last.joint, !!mine.halt)} Do not write in it any more.`;
  }

  /** 차례를 쥔 대화의 쓰기가 커서 때문에 거절됐다. 풀리면 한 번 더 깨운다. 다른 AI 에 막힌 것을 적는 사이에 사람이 가져갔으면 사람을 기다리는 것이다. */
  refusedByCursor(documentId: string, chat: string | null, wait: 'person' | 'ai'): void {
    const e = this.liveOf(documentId);
    const p = e && chat ? partyOf(e, chat) : null;
    if (!e || !p?.turn) return;
    this.quietly(e, (n) => { partyOf(n, chat!)!.turn!.cursor = this.editedAt(documentId) === null ? wait : 'person'; });
    this.onChange(documentId, e.id);
  }

  /** 사람이 커서를 쥐었다. 다른 AI 의 커서를 기다리던 대화는 이제 이 사람을 기다린다([강제로 가져오기]). 그대로 두면 두고 간 커서를 거두지 않는다. */
  cursorToPerson(documentId: string): void {
    const e = this.liveOf(documentId);
    const waits = (x: Exchange) => partiesOf(x).filter((p) => p.turn?.cursor === 'ai');
    if (this.closed || !e || waits(e).length === 0) return;
    this.quietly(e, (n) => { for (const p of waits(n)) p.turn!.cursor = 'person'; });
    this.onChange(documentId, e.id);
  }

  /** 커서가 풀렸다. 기다리던 대화를 한 번 더 깨운다. 사람이 [허락] 으로 넘겼으면 chat 은 받은 대화이고 그 대화만이다. */
  cursorFree(documentId: string, chat?: string): void {
    const e = this.liveOf(documentId);
    const waits = (x: Exchange) => partiesOf(x).filter((p) => p.turn?.cursor && (chat === undefined || p.chat === chat));
    // 코어를 끌 때 연결이 닫히며 풀린 커서로는 깨우지 않는다. 다시 켤 때 resume 이 깨운다
    if (this.closed || !e || waits(e).length === 0) return;
    const now = this.clock.now();
    this.quietly(e, (n) => {
      for (const p of waits(n)) {
        p.turn!.cursor = null;
        p.turn!.since = now;
        this.wakeAgain(p.turn!, now);
      }
    });
    this.onChange(documentId, e.id);
  }

  /**
   * 닫혔던 대화창을 다시 열었다. at 은 그 창이 켜진 때다. 닫힌 창이 이미 받은 차례는 다시 알리지 않으면 아무도 이어 가지 않으므로 한 번 더 깨운다. 이 창이 켜진 뒤에
   * 받은 것이면 이 창이 이미 안다. 코어만 다시 켠 것이 그렇다.
   */
  reopened(chat: string, at: number): void {
    const cut = (p: TurnParty) => p.chat === chat && p.turn !== null && p.turn.cursor === null && p.turn.seen >= p.turn.wake && (p.turn.seenAt ?? p.turn.wokeAt) < at;
    for (const e of this.all.filter((x) => x.state === 'running' && partiesOf(x).some(cut))) {
      const now = this.clock.now();
      this.quietly(e, (n) => {
        for (const p of partiesOf(n)) {
          if (!cut(p)) continue;
          Object.assign(p.turn!, { since: now, quietWoken: false, told: false });
          this.wakeAgain(p.turn!, now);
          if (isMember(n, p)) this.unask(n, p.name);
        }
      });
      this.onChange(e.document, e.id);
    }
  }

  /** 도는 토론에서 차례를 쥔 대화가 사람의 커서를 넘겨받아도 되는가(cursor.md 6절 9번). 차례를 쥐지 않았으면 null 이다. */
  cursorWaits(documentId: string, chat: string): 'passes' | 'waits' | null {
    if (!this.heldBy(documentId, chat)) return null;
    const at = this.quietAt(documentId);
    return at !== null && this.clock.now() >= at ? 'passes' : 'waits';
  }

  /**
   * 쥔 사람이 그대로 고치지 않으면 커서를 거둘 때. 사람이 쥐지 않았거나 거두지 않게 했으면 null 이다. 화면은 토론이 도는 동안만 고치는 기미를 알리므로
   * 시작한 때보다 앞의 시간은 넣지 않는다. 시작 전에 저장하지 않고 쓰던 사람이 고치지 않은 것으로 보이지 않게 한다.
   */
  private quietAt(documentId: string): number | null {
    const at = this.cursorQuietMs > 0 ? this.editedAt(documentId) : null;
    return at === null ? null : Math.max(at, this.liveOf(documentId)?.startedAt ?? 0) + this.cursorQuietMs;
  }

  // ---- 시간 ----

  /** 차례를 쥔 대화가 조용하면 다시 깨우기까지(remind)와, 빼거나 끝내기까지(out). 모두 조용해진 때(since)부터다. why 는 토론에서 빼는 까닭이다. */
  private quietLimits(e: Exchange, p: TurnParty): { remind: number; out: number; why: 'closed' | 'failed' | 'silent' } {
    // 백그라운드 참가자는 AIC 가 끝난 것을 알고 다시 켜므로 조용하다고 다시 깨우지 않는다. 실패해 멈춘 것은 저절로 이어 가지 않는다
    if (isRunChat(p.chat)) {
      const failed = (p as TurnMember).run?.failed !== undefined;
      return failed && p.turn ? { remind: Infinity, out: quietFrom(p.turn) - p.turn.since + TURN_SILENT_MS, why: 'failed' } : { remind: Infinity, out: LONG_SILENT_MS, why: 'silent' };
    }
    const closed = this.closedSince(e, p.chat);
    // 닫힌 대화창은 닫힌 것을 안 때부터도 그만큼 기다린다. 잠깐 끊긴 연결과 막 다시 켠 코어에서 바로 빼지 않는다
    const left = closed === null || !p.turn ? Infinity : Math.max(TURN_SILENT_MS, closed + TURN_SILENT_MS - p.turn.since);
    const checks = e.joint && isMember(e, p) && e.joint.task === 'check' && present(e).some((m) => m !== p);
    const out = checks ? JOINT_CHECK_SILENT_MS : LONG_SILENT_MS;
    return { remind: e.joint ? JOINT_REMIND_MS : TURN_REMIND_MS, out: Math.min(out, left), why: left < out ? 'closed' : 'silent' };
  }

  /** 조용한 참가자를 어떻게 할지 진행 대화에게 물을 때. 묻지 않는 차례거나 이미 묻고 있으면 null 이다. 함께 작업에서는 묻지 않는다. */
  private askAt(e: Exchange, p: TurnParty): number | null {
    const lead = e.control.turn;
    if (e.joint || !isMember(e, p) || !p.turn || p.turn.skipped || p.run?.failed || (lead && !lead.ask) || lead?.ask?.includes(p.name)) return null;
    return quietFrom(p.turn) + TURN_SILENT_MS;
  }

  /**
   * 그 대화가 닫힌 것을 처음 안 때. 붙어 있거나, 닫혔는지 확실히 알 수 없으면 null 이다. 함께 작업은 Claude Code 대화만 보고, 토론은 닫힌 것을 가릴 수 있는 앱이면 모두 본다(shut). 코어를 다시 켠
   * 뒤 아직 붙지 않은 대화(unknown)는 확실한 것이 아니다.
   */
  private closedSince(e: Exchange, chat: string | null): number | null {
    if (!chat || isRunChat(chat) || (e.joint && !chat.startsWith('claude:'))) return null;
    if (e.joint ? this.connected(chat) : this.shut(e.document, chat) !== true) {
      this.closedAt.delete(chat);
      return null;
    }
    const at = this.closedAt.get(chat) ?? this.clock.now();
    this.closedAt.set(chat, at);
    return at;
  }

  /** 그 차례에서 다음에 할 일의 때. 사람의 커서를 기다리는 동안은 그 커서를 거둘 때다. 사람이 그사이 고쳤으면 그때 다시 잰다. 건너뛴 차례는 재지 않는다. */
  private deadline(e: Exchange, p: TurnParty): number | null {
    if (!p.turn) return null;
    if (p.turn.cursor === 'person') return this.quietAt(e.document);
    if (p.turn.skipped) return null;
    const limits = this.quietLimits(e, p);
    const at = Math.min(p.turn.since + (p.turn.quietWoken ? limits.out : Math.min(limits.remind, limits.out)), this.askAt(e, p) ?? Infinity);
    return (e.joint ? p.chat?.startsWith('claude:') : !isRunChat(p.chat)) ? Math.min(at, this.clock.now() + LOOK_MS) : at;
  }

  private schedule(at?: number): void {
    this.timer?.();
    this.timer = null;
    if (this.closed) return;
    const next = at ?? Math.min(Infinity, ...this.all.filter(live).flatMap((e) => partiesOf(e).flatMap((p) => (p.turn ? [this.deadline(e, p) ?? Infinity] : []))));
    if (next !== Infinity) this.timer = this.clock.later(() => this.tick(), Math.max(0, next - this.clock.now()));
  }

  /** 때가 된 것을 한다. 조용하면 다시 깨우고, 토론의 참가자면 진행 대화에게 묻고(askAt), 더 오래 조용하면 참가자는 빼고 진행 대화면 끝낸다(quietLimits). 저장 중인 글을 기다리지 않는다. */
  private tick(): void {
    const now = this.clock.now();
    // 커서를 거두면 그 자리에서 cursorFree 가 토론을 바꾼다. 아래의 것보다 먼저 한다
    for (const { document } of this.all.filter((x) => x.state === 'running' && partiesOf(x).some((p) => p.turn?.cursor === 'person'))) {
      const at = this.quietAt(document);
      if (at !== null && now >= at) this.onQuietPerson(document);
    }
    for (const e of this.all.filter((x) => x.state === 'running')) {
      const due = (p: TurnParty, ms: number) => p.turn !== null && !p.turn.skipped && p.turn.cursor !== 'person' && now >= p.turn.since + ms;
      const asks = (x: Exchange, p: TurnParty) => p.turn?.cursor !== 'person' && now >= (this.askAt(x, p) ?? Infinity);
      const acts = (p: TurnParty) => {
        const { remind, out } = this.quietLimits(e, p);
        return due(p, p.turn?.quietWoken ? out : Math.min(remind, out)) || asks(e, p);
      };
      if (!partiesOf(e).some(acts)) continue;
      this.quietly(e, (n) => {
        for (const m of n.members) {
          const { out, why } = this.quietLimits(n, m);
          if (!due(m, out)) continue;
          this.takeOut(n, [m.name], n.joint ? undefined : why);
          if (n.joint) n.joint = reporterOut(n.joint, m.name);
          if (n.joint?.task === 'make') {
            m.halt = true;
            n.joint = abandoned(n.joint, m.name);
          }
        }
        if (due(n.control, this.quietLimits(n, n.control).out) || present(n).length === 0) return this.closeExchange(n, 'no_answer', now);
        this.settle(n, now);
        const quiet = n.members.filter((m) => asks(n, m)).map((m) => m.name);
        if (quiet.length) this.askLead(n, quiet, now);
        for (const p of partiesOf(n)) {
          if (!p.turn || p.turn.quietWoken || !due(p, this.quietLimits(n, p).remind)) continue;
          p.turn.quietWoken = true;
          this.wakeAgain(p.turn, now);
        }
      });
      this.onChange(e.document, e.id);
    }
    void this.saveTalks();
    this.schedule();
  }

  // ---- 작업과 코어의 수명 ----

  /** 작업이 휴지통으로 갔다. 되살려도 앞의 허락은 돌아오지 않는다. */
  workGone(documentId: string): void {
    const e = this.liveOf(documentId);
    if (e) this.end(e, 'work_gone', false);
  }

  /** 저장소를 목록에서 뺐다. 그 저장소의 토론을 모두 지운다. 같은 이름의 새 저장소에 허락이 붙지 않게 한다. */
  forgetStorage(storage: string): void {
    for (const e of this.all.filter((x) => x.storage === storage)) if (live(e)) this.end(e, 'work_gone', false);
    this.remove((e) => e.storage === storage);
  }

  private remove(gone: (e: Exchange) => boolean): void {
    const kept = this.all.filter((e) => !gone(e));
    if (kept.length === this.all.length) return;
    try {
      this.write(kept);
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
      this.all = kept;
      this.schedule();
      this.saveLater();
    }
  }

  /**
   * 코어를 켠 뒤 이어 간다(turn-taking.md 8절). find 는 그 작업이 지금 무엇인지다. 없거나 만든 때가 다르면 지우고, 저장소를 아직 열지 못했으면(unknown)
   * 그대로 둔다. 차례를 받은 대화가 모두 너무 오래 조용했으면(quietLimits) no_answer 로 끝낸다. 사람의 커서를 기다린 시간은 조용한 것이 아니다(7절). 커서는 코어를
   * 켤 때 비어 있으므로 기다리던 대화를 깨운다. 함께 작업은 끝내지 않는다. 조용한 참가자를 빼거나 묻고 진행 대화에게 돌려주는 것은 tick 이 한다.
   */
  async resume(find: (documentId: string) => Promise<{ storage: string; createdAt: string; trashed: boolean } | null | 'unknown'>): Promise<void> {
    for (const e of [...this.all]) {
      const work = await find(e.document);
      if (this.closed) return;
      if (work === 'unknown') continue;
      if (!work || work.createdAt !== e.documentCreatedAt || work.storage !== e.storage) {
        this.log(`turns.json: removed the AI discussion of ${e.document}, because it is not the same work any more`);
        this.remove((x) => x.id === e.id);
      } else if (work.trashed) this.workGone(e.document);
    }
    const now = this.clock.now();
    for (const e of this.all.filter((x) => x.state === 'running')) {
      const holders = partiesOf(e).filter(awaited);
      if (!e.joint && holders.length && holders.every((p) => p.turn!.cursor !== 'person' && now >= p.turn!.since + this.quietLimits(e, p).out)) this.end(e, 'no_answer', true);
      else {
        // 함께 작업과 토론의 진행 대화는 밤새 기다리므로, 이미 한 번 다시 깨운 대화도 코어를 켠 뒤 한 번 더 깨운다
        const again = (x: Exchange) => (x.joint ? partiesOf(x) : [x.control]).filter((p) => p.turn);
        if (again(e).length) this.quietly(e, (n) => { for (const p of again(n)) p.turn!.quietWoken = false; });
        this.cursorFree(e.document);
      }
    }
    this.tick();
  }

  close(): void {
    this.closed = true;
    this.schedule();
    this.talkRetry?.();
    this.talkRetry = null;
    if (!this.retry) return;
    this.retry();
    this.retry = null;
    try {
      this.store.write(this.all);
    } catch (err) {
      this.log(`turns.json could not be written: ${(err as Error).message}`);
    }
  }
}

/** 조용함을 재기 시작하는 때. 진행 대화가 더 기다리기로 했으면 그때부터다. */
const quietFrom = (t: HeldTurn) => Math.max(t.since, t.heldFrom ?? 0);

/** 그 차례를 쥔 대화가 아는 글의 revision. 새 차례도 모른 채 또 건너뛰거나 뺀 것이면 더 앞의 것이다. */
const textOf = (t: HeldTurn): RevisionId => (t.seen === 0 && t.over ? t.over : t.revision);

/** 다시 들어온 참가자와 늘린 횟수를 진행 대화가 안 것으로 적는다. */
const readNews = (n: Exchange) => {
  for (const m of n.members) if (m.backNews) m.backNews = 'told';
  if (n.moreNews) n.moreNews.told = true;
};

/** 사람이 늘렸는데 진행 대화가 아직 모르는 횟수. 없으면 0 이다. */
const moreUnread = (e: Exchange) => (e.moreNews && !e.moreNews.told ? e.moreNews.rounds : 0);

/** 횟수를 늘린다. 사람이 늘린 것이면 진행 대화에게 알릴 것으로 적는다. */
function addRounds(n: Exchange, rounds: number, by: 'person' | 'ai'): void {
  n.rounds += rounds;
  n.added = (n.added ?? 0) + rounds;
  n.addedLast = { by, rounds: rounds + (n.addedLast?.by === by ? n.addedLast.rounds : 0) };
  if (by === 'person') n.moreNews = { rounds: rounds + (n.moreNews?.rounds ?? 0) };
}

/** 받아들인 요청을 적고 그 대화의 오래된 것을 버린다. TurnQuiet 와 more 는 다른 요청에 밀려나지 않게 따로 헤아린다. */
function keepRequest(n: Exchange, r: TurnRecord): void {
  const mine = [...n.requests.filter((x) => x.chat === r.chat), r];
  const kept = [
    ...mine.filter((x) => x.quiet || x.back || x.more).slice(-REQUESTS_KEPT_WAITING),
    ...mine.filter((x) => !x.quiet && !x.back && !x.more).slice(-(n.state === 'waiting' ? REQUESTS_KEPT_WAITING : REQUESTS_KEPT)),
  ];
  n.requests = [...n.requests.filter((x) => x.chat !== r.chat), ...kept];
}

/** 요청이 쓴 화면과 만든 record. 편집 화면이 아닌 곳을 고쳤으면 edited 에 그 화면이 있다. */
function postOf(out: OperationOk): TurnPost {
  return { instance: out.edited?.[0]?.id ?? out.editing?.id ?? '', records: out.created.slice(0, POST_RECORDS_MAX) };
}

function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
}
