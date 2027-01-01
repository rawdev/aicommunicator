// 번갈아 쓰기의 토론을 두는 곳(turn-taking.md 8절). 이 컴퓨터의 데이터 폴더의 turns.json 이고 DB, history, 내보내기에는 넣지 않는다. 그래서 작업을
// 가져온 쪽이나 같은 서버 DB 를 쓰는 다른 컴퓨터가 사람의 허락을 들여오지 못한다. 규칙은 turns.ts 에 있고 여기는 모양과 파일만 안다.
import fs from 'node:fs';
import path from 'node:path';
import { isRevisionId, type BackgroundCause, type BackgroundEngine, type BackgroundPays, type RevisionId, type RoleText, type TurnAnswer, type TurnEndReason, type TurnMemberView, type TurnOutcome, type TurnPost, type TurnQuiet, type TurnRequest, type TurnTalkView, type TurnTask } from '@aic/protocol';
import { DOING_MAX } from '../activity/activity.ts';
import { readRequest, storedGrant, type BackgroundGrant } from '../background/permissions.ts';
import type { PermissionRequest } from '@aic/protocol';
import { BACKGROUND_CAUSES, BACKGROUND_ENGINES, isRunChat, isRunWord, runNote } from './background.ts';
import { CHAT_ASKED_MAX, JOB_MAX, keepGood, readError, savedLine, savedName, savedText, TEAM_RULES_MAX } from './roles.ts';

/** 대화 하나가 쥔 차례. 답하거나 토론이 끝나거나 빠질 때까지 남는다. 때는 모두 ms 다. */
export interface HeldTurn {
  /** 차례를 받은 때의 마지막 revision. 답의 기준과 다시 온 요청을 이것과 견준다. */
  revision: RevisionId;
  at: number;
  /** 조용해진 때. 차례를 받은 때, 마지막 도구 호출, 커서가 풀린 때 가운데 가장 늦은 것이다. */
  since: number;
  /** 이 차례에서 몇 번째 깨우기까지 냈는가. 1 부터다. */
  wake: number;
  /** 마지막 깨우기를 낸 때와, 그 뒤에 도구를 불러 받은 것으로 보는 번호. wake 가 seen 보다 크면 아직 알릴 것이 남았다. */
  wokeAt: number;
  seen: number;
  /** 이 차례를 마지막으로 받은 때. 받지 않았거나 옛 파일이면 없다. 그 뒤에 켜진 창만 다시 깨운다. */
  seenAt?: number;
  /** 조용해서 다시 깨운 적이 있는가. 차례마다 한 번이다. */
  quietWoken: boolean;
  /** 쓰기가 커서 때문에 거절되어 풀리기를 기다리는가. person 이면 사람의 커서라서 조용한 시간을 재지 않는다. */
  cursor: 'person' | 'ai' | null;
  /** 차례가 왔다는 안내를 도구의 답에 실었는가. */
  told: boolean;
  // 아래는 나중에 생긴 칸이다. 옛 파일에는 없고 옛 코어는 모르고 지나간다. 틀렸으면 그 칸만 버린다
  /** 이 차례가 시작된 깨우기 번호. 없으면 1 이다(protocol 의 WaitingTurn). */
  first?: number;
  /** 건너뛴 차례. 답을 기다리지 않지만 없애지 않는다. 커서가 풀렸을 때와 창을 다시 연 뒤의 깨우기, 백그라운드 실행이 그대로 되고 늦은 답을 받는다. give 는 그 차례를 준 맡기기 번호다. */
  skipped?: true;
  give?: number;
  /** 조용함을 다시 재는 때. 진행 대화가 더 기다리기로 한 때다. */
  heldFrom?: number;
  /** 이 차례에서 그 대화가 마지막으로 도구의 doing 칸에 적은 한 줄. 다른 AI 의 글이라 깨우는 글에는 싣지 않는다. */
  doing?: string;
  /** 건너뛴 차례를 쥔 채 새 차례를 받았거나 차례를 쥔 채 빠졌다가 다시 받았으면 앞 차례의 revision. 새 차례를 아직 받지 않은 채 온 답은 앞 차례의 글이다. */
  over?: RevisionId;
  /** 진행 대화의 차례에만 있다. ask 는 조용한 이 참가자들을 어떻게 할지 묻는 차례라는 표시다. fresh 는 차례를 받아 읽은 뒤에 온 늦은 답을 쓴 참가자이고, 이름을 모르면 빈 목록이다. */
  ask?: string[];
  fresh?: string[];
}

/** 토론에 든 대화 하나. chat 은 codex:<대화 번호> 나 claude:<bridge 의 번호> 이고 코어 밖으로 내지 않는다. */
export interface TurnParty {
  name: string;
  chat: string | null;
  /** 대화창의 이름(Claude Code, Codex). */
  app: string | null;
  turn: HeldTurn | null;
  /** 끝난 것을 이 대화에 알려야 하는가. 알리면 false 다. */
  tellEnd: boolean;
  /** 함께 작업에서 고치던 중에 끝났거나 빠졌다. 그 작업에 다음에 하려는 화면 쓰기를 거절하고, 그때부터 잠시(turns.ts 의 JOINT_HALT_MS) 뒤에 지운다. 수는 처음 거절한 때다. */
  halt?: true | number;
}

export interface TurnMember extends TurnParty {
  /** 사람이 붙여 넣는 줄에 든 짧은 임의의 글. */
  code: string;
  answers: number;
  /** 마지막 답의 합의 여부와 그 답을 한 맡기기 번호. */
  agree: boolean | null;
  answeredGive: number;
  /** person 은 시작 전에 사람이 뺀 것이다. 도는 중에 빠지면 까닭과 상관없이 quiet 이고, 토론이면 까닭을 out 에 둔다. 옛 코어는 모르는 값이 든 토론을 버린다. */
  dropped: 'person' | 'quiet' | null;
  out?: TurnMemberView['out'];
  /** 건너뛰어 답 없이 쓴 횟수. 늦은 답이 오면 answers 로 옮긴다. */
  skips?: number;
  /** 사람이 정했는가(line: 붙여 넣은 줄이나 화면의 목록), AI 가 스스로 맡았는가(self). 나중에 생겨 옛 파일에는 없다. 없으면 사람이 정한 것이다. */
  joinedBy?: 'line' | 'self' | null;
  /** 앞 토론에서 이 역할을 맡은 대화를 AIC 가 넣었다. joinedBy 는 line 이다. 옛 코어는 모르는 값이 든 파일을 읽지 못하므로 칸을 따로 둔다. */
  before?: true;
  /** 팀으로 요청한 토론에서 대화를 미리 넣은 까닭이나 넣지 못한 까닭(protocol 의 TurnMemberView). */
  pick?: 'elsewhere' | 'leads';
  /** 맡은 일. 시작하기 전에는 요청한 것이고 시작한 뒤에는 사람이 창에서 본 것이다. */
  job?: RoleText;
  /** 도는 중에 이 역할을 이어받았거나 빠졌다가 다시 들어와 아직 답하지 않은 대화다. 처음 받는 차례처럼 맥락을 모두 준다. */
  took?: true;
  /** 빠졌다가 다시 들어와 아직 차례를 받지 않았다. */
  back?: true;
  /** 차례를 쥔 채 빠졌으면 그 차례의 revision. 다시 들어와 받는 다음 차례의 over(HeldTurn)가 된다. */
  over?: RevisionId;
  /** 사람이 다시 넣은 것을 진행 대화가 아는가. new 는 아직 모르는 것, told 는 read_changes 나 도구의 답이나 거절로 안 것이다. 다음 맡기기에서 없앤다. */
  backNews?: 'new' | 'told';
  /** 사용자가 이 역할의 대화를 부른 말. 사람이 대화를 정하면 없앤다. AIC 가 찾아 넣었으면 before 도 있다. */
  asked?: string;
  /** 요청한 AI 가 새 대화창을 열어 맡기기로 한 빈 역할. 누가 맡으면 없앤다. */
  opening?: true;
  /** 백그라운드 AI 가 맡은 역할이면 있다. 이때 chat 은 run:<임의 번호> 다. 틀렸으면 이 칸만 버리고 처음부터 적는다. */
  run?: RunState;
}

/** 백그라운드 참가자의 실행. model 과 effort 는 고른 것만 있다. starts 는 지금까지 켠 횟수, at 은 마지막으로 켠 차례의 때, failed 는 지금 쥔 차례에서 멈춘 까닭이다. */
export interface RunState {
  engine: BackgroundEngine;
  permissions?: PermissionRequest;
  /** undefined는 시작 전 또는 옛 토론, null은 취소되어 다시 허락받아야 하는 역할이다. */
  grant?: BackgroundGrant | null;
  model?: string;
  effort?: string;
  starts: number;
  at?: number;
  failed?: BackgroundCause;
  note?: string;
}

export interface RunLogin {
  account: string | null;
  pays: BackgroundPays;
}

/** 도는 중에 역할을 다른 대화에 넘긴 옛 대화. halt 는 TurnParty 의 것과 같고, 함께 작업에서 끝난 뒤의 쓰기를 잠시 막는다. */
export interface ReplacedChat {
  name: string;
  chat: string;
  halt?: true | number;
}

/** 받아들인 요청 하나. saved 는 엔진에 글을 저장한 요청인가다. */
export interface TurnRecord {
  chat: string;
  id: string;
  /** 고친 요청(change)은 ask 로, 조용한 참가자를 정한 요청(TurnQuiet)과 횟수를 늘린 요청(more)은 give 로 적고 change, quiet, back, more 를 따로 둔다. 옛 코어는 모르는 do 가 든 토론을 버린다. */
  do: Exclude<TurnRequest['do'], 'change' | 'more' | TurnQuiet['do']>;
  change?: true;
  quiet?: Exclude<TurnQuiet['do'], 'back'>;
  back?: true;
  /** 늘린 횟수. */
  more?: number;
  saved: boolean;
  answer: TurnAnswer;
}

/**
 * 함께 작업의 설정과 지금까지 견준 것(joint-work.md). 나중에 생겨 옛 파일에는 없고, 옛 코어는 모르고 토론으로 이어 간다. 하나라도 틀렸으면 모두 버린다. 허락이 줄어들 뿐
 * 늘지 않는다.
 */
export interface JointState {
  folder?: string;
  git?: boolean;
  commands?: string[];
  /** 요청이 to 로 부른 하나뿐인 참가자. 시작할 때 남아 있으면 처음 것을 만든다. 없으면 진행 대화가 처음 차례를 받는다. */
  first?: string;
  /** 화면이 바뀌었는지 본 마지막 revision 의 번호. */
  seq: number;
  /** 마지막 변경의 번호와, 파일이 바뀐 마지막 변경의 번호. 0 이면 아직 없다. */
  n: number;
  fileN: number;
  /** 마지막 변경을 만든 쪽의 이름. 사람이나 토론 밖의 대화가 만들었거나 AIC 가 가리지 못하면 null 이다. */
  by: string | null;
  /** 지금의 차례를 줄 때의 n 과, 차례를 쥔 참가자들의 일. 진행 대화가 쥐었으면 null 이다. */
  start: number;
  task: TurnTask | null;
  /** 지금까지 알린 파일과 그때의 값. 없는 파일은 null 이다. more 는 너무 많아 보지 않는 파일의 수다. */
  files: Record<string, string | null>;
  more: number;
  /** 만든 쪽마다 마지막 변경. 사람이나 가리지 못한 쪽은 null 이다. 모두 문제없다는 확인(ok)이 있고 남은 문제(bad)가 없어야 확인한 것이다. */
  open: JointOpen[];
  /** 명령마다 마지막 실행. n 은 그것이 본 변경의 번호다. */
  runs: Array<{ command: string; exit: number; name: string; n: number }>;
  /** 마지막 변경에서 바뀐 것. screens 는 화면의 제목이고 ids 는 같은 차례의 id 다. 만들던 대화가 빠진 것이면 null 이다. */
  last: { files: string[]; more: number; screens: string[]; ids?: string[]; person?: true } | null;
  /** 끝난 상태. 끝날 때 한 번 적는다. */
  outcome?: TurnOutcome;
}

/**
 * 한 쪽의 마지막 변경. from 은 앞의 변경도 확인되지 않았으면 그 처음 번호다. bad 는 문제를 찾은 대화마다 하나이고, n 은 찾은 때의 마지막 변경의 번호, out 은 그 대화가 그 뒤에 빠졌다는 표시다. n 이
 * 0 인 것은 아무것도 바뀌기 전의 상태에서 찾은 문제다.
 */
export interface JointOpen {
  name: string | null;
  n: number;
  from?: number;
  ok?: true;
  bad?: Array<{ name: string; n: number; out?: true }>;
}

/** 토론이 AI 들에게 전하는 맥락. saved 는 끝난 뒤 작업에 record 로 적었는가다. */
export type ExchangeTalk = TurnTalkView & { saved?: true };

export interface Exchange {
  id: string;
  storage: string;
  document: string;
  /** 작업을 만든 때. 저장소를 바꾼 뒤 같은 id 의 다른 작업에 허락이 붙지 않게 한다. */
  documentCreatedAt: string;
  topic: string;
  /** AI 마다 답하는 횟수. 도는 동안 늘리면 이것이 커진다. */
  rounds: number;
  /** 도는 동안 늘린 횟수의 합. rounds 에서 이것을 빼면 시작할 때의 횟수다. 늘리지 않았으면 이 칸이 없다. */
  added?: number;
  /** 마지막으로 늘린 쪽과, 그쪽이 잇달아 늘린 횟수. */
  addedLast?: { by: 'person' | 'ai'; rounds: number };
  /** 지난 맡기기 뒤에 사람이 화면에서 늘린 횟수. told 는 진행 대화가 read_changes 나 도구의 답이나 거절로 안 것이다. 다음 맡기기에서 없앤다. */
  moreNews?: { rounds: number; told?: true };
  state: 'waiting' | 'running' | 'ended';
  reason: TurnEndReason | null;
  askedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** 맡기기 번호. 시작할 때 1 이고 진행 대화가 차례를 줄 때마다 하나씩 는다. */
  give: number;
  /** 첫 차례를 받을 참가자와 마지막 맡기기를 받은 참가자의 이름, 그 맡기기의 revision. */
  first: string[];
  givenTo: string[];
  givenRevision: RevisionId | null;
  /** 받아들인 마지막 요청의 revision. 끝난 뒤의 옛 ask 를 가린다. */
  lastRevision: RevisionId | null;
  /** 진행 대화의 마지막 글과, 이번 맡기기에 온 답들. */
  post: TurnPost | null;
  answers: TurnPost[];
  /** 이번 맡기기에서 없어진 묻는 차례의 마지막 깨우기 번호. 다음에 진행 대화가 받는 차례의 번호가 이어지게 한다. 같은 번호면 aic watch 가 이미 알린 것으로 본다. */
  woken?: number;
  /** 사람이 AIC 의 화면에서 바로 시작한 토론이다(turn-taking.md 6절). 나중에 생겨 옛 파일에는 없다. 없으면 진행 대화가 요청한 것이다. */
  openedBy?: 'person';
  /** 나중에 생겨 옛 파일에는 없다. 없으면 맥락을 전하지도 요구하지도 기록하지도 않는다. */
  talk?: ExchangeTalk;
  /** 모두가 지킬 규칙과 불러온 팀의 이름. 맡은 일과 함께 이 토론이 따로 지닌 것이라 팀을 고쳐도 바뀌지 않는다. 틀렸으면 그것만 버린다. */
  rules?: RoleText;
  team?: string;
  /** 요청한 AI 가 시작 전에 설정을 고친 횟수. 나중에 생겨 옛 파일에는 없다. */
  changes?: number;
  /** 고친 칸마다 마지막으로 고친 때의 changes(protocol 의 TurnsView). */
  touched?: Record<string, number>;
  /** 함께 작업이면 있다. */
  joint?: JointState;
  /** 옛 버전의 Claude Code 공통 폴더. 시작 전에는 제안으로만 보인다. */
  folder?: string;
  /** AI 가 고쳐 부른 말(asked)이 모두 없어진 토론. 끝날 때까지, 부른 대화를 찾았는지를 계속 감춘다. */
  hush?: true;
  /** 백그라운드 참가자가 있는 토론을 시작할 때의, engine 마다의 로그인과 값을 내는 방법. 로그인이 바뀌면 실행이 멈춘다. 옛 파일은 claude 의 것만 background 칸에 적었다. */
  logins?: Partial<Record<BackgroundEngine, RunLogin>>;
  /** 옛 토론의 folder에서 한 번만 옮긴다. 손상된 허락을 자동 복구하지 않는다. */
  rolePermissions?: true;
  control: TurnParty;
  members: TurnMember[];
  /** 도는 중에 역할을 넘긴 대화들. 없으면 이 칸이 없고, 옛 파일에도 없다. 옛 코어는 모르고 지나간다. */
  replaced?: ReplacedChat[];
  /** 대화마다 받아들인 마지막 몇 개. 다시 온 요청에 같은 답을 준다. */
  requests: TurnRecord[];
}

/** 토론을 두는 곳. 켤 때 한 번 읽고 바뀔 때마다 모두 쓴다. 쓰지 못하면 던진다. */
export interface TurnStore {
  read(): Exchange[];
  write(all: Exchange[]): void;
}

const TURNS_FORMAT = 'aic-turns/1';

/** 메모리 안의 토론. 시험과 데이터 폴더가 없는 코어에 쓴다. */
export class MemoryTurnStore implements TurnStore {
  all: Exchange[] = [];

  read(): Exchange[] {
    return structuredClone(this.all);
  }

  write(all: Exchange[]): void {
    this.all = structuredClone(all);
  }
}

/** 데이터 폴더의 turns.json. 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 읽지 못하는 파일과 모양이 틀린 줄은 허락이 없는 것으로 보고 한 줄로 알린다. */
export class FileTurnStore implements TurnStore {
  constructor(
    readonly file: string,
    private readonly log: (line: string) => void = () => {},
  ) {}

  read(): Exchange[] {
    if (!fs.existsSync(this.file)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { format?: unknown; exchanges?: unknown };
      if (raw.format !== TURNS_FORMAT || !Array.isArray(raw.exchanges)) throw new Error('unknown format');
      const all = raw.exchanges.filter(isExchange);
      for (const e of all) {
        readLogins(e);
        keepGood(e, { rules: (v) => savedText(v, TEAM_RULES_MAX), team: savedName, changes: positive, touched: (v) => (isRow(v) && Object.values(v).every(Number.isSafeInteger) ? v : undefined), joint: (v) => (isJoint(v) ? v : undefined), replaced: (v) => (isReplaced(v) ? (v as ReplacedChat[]) : undefined), folder: (v) => (isFolder(v) ? (v as string) : undefined), woken: positive, hush: onlyTrue, added: (v) => (positive(v) && (v as number) < e.rounds ? v : undefined), addedLast: (v) => (isAdded(v) ? v : undefined), moreNews: (v) => (isMoreNews(v) ? v : undefined) });
        for (const p of [e.control, ...e.members]) {
          keepGood(p, { halt: (v) => (v === true || isNumber(v) ? v : undefined) });
          if (p.turn) keepGood(p.turn, { first: positive, skipped: onlyTrue, give: positive, heldFrom: (v) => (isNumber(v) ? v : undefined), doing: (v) => savedLine(v, DOING_MAX), over: (v) => (isRevisionId(v) ? v : undefined), ask: savedNames, fresh: savedNames });
        }
        for (const r of e.requests) keepGood(r, { quiet: (v) => (v === 'wait' || v === 'skip' || v === 'drop' ? v : undefined), back: onlyTrue, more: positive });
        for (const m of e.members) if (isRow(m.run)) {
          keepGood(m.run, { model: runWord, effort: runWord, permissions: (v) => readRequest.safeParse(v).data });
          if (m.run.grant !== undefined) m.run.grant = storedGrant(m.run.grant);
        }
        for (const m of e.members) keepGood(m, { job: (v) => savedText(v, JOB_MAX), pick: (v) => (v === 'elsewhere' || v === 'leads' ? v : undefined), asked: (v) => savedLine(v, CHAT_ASKED_MAX), opening: (v) => (v === true && m.chat === null ? v : undefined), took: onlyTrue, back: onlyTrue, over: (v) => (isRevisionId(v) ? v : undefined), backNews: (v) => (v === 'new' || v === 'told' ? v : undefined), skips: positive, out: (v) => (OUTS.includes(v) ? v : undefined), run: (v) => (isRunChat(m.chat) && isRun(v) ? (v as RunState) : undefined) });
        settleRead(e);
      }
      if (all.length < raw.exchanges.length) this.log(`turns.json: ignored ${raw.exchanges.length - all.length} damaged discussion(s)`);
      return all;
    } catch (e) {
      this.log(`turns.json could not be read, so no AI discussion is allowed to continue: ${readError(e)}`);
      return [];
    }
  }

  write(all: Exchange[]): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, `${JSON.stringify({ format: TURNS_FORMAT, exchanges: all }, null, 2)}\n`);
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const orNull = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
const listOf = (check: (v: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.every(check);
/** 적힌 칸마다 맞는지 본다. 모르는 칸은 두고, 빠진 칸은 틀린 것이다. */
const shaped = (shape: Record<string, (v: unknown) => boolean>) => (v: unknown) => isRow(v) && Object.entries(shape).every(([k, check]) => check(v[k]));
const oneOf = (...values: unknown[]) => (v: unknown) => values.includes(v);
const isFlag = (v: unknown) => typeof v === 'boolean';

const positive = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 ? v : undefined);
const onlyTrue = (v: unknown) => (v === true ? v : undefined);
const isAdded = (v: unknown) => isRow(v) && (v.by === 'person' || v.by === 'ai') && positive(v.rounds) !== undefined;
const isMoreNews = (v: unknown) => isRow(v) && positive(v.rounds) !== undefined && (v.told === undefined || v.told === true);
const savedNames = (v: unknown) => (listOf(isText)(v) ? v : undefined);
const OUTS: readonly unknown[] = ['lead', 'person', 'closed', 'failed', 'silent'];
/** 틀린 칸을 버린 뒤에도 답을 기다리는 참가자가 있으면 진행 대화는 묻는 차례만 쥔다. 보통 차례로 남아 답을 기다리는 참가자에게 또 맡기지 않게 한다. */
function settleRead(e: Exchange): void {
  const { turn } = e.control;
  if (e.joint || !turn) return;
  const waits = e.members.filter((m) => m.turn && !m.turn.skipped).map((m) => m.name);
  const ask = turn.ask?.filter((n) => waits.includes(n)) ?? [];
  delete turn.ask;
  if (ask.length) turn.ask = ask;
  else if (waits.length) e.control.turn = null;
}

/** 로그인의 칸. 옛 파일의 background 는 claude 의 것이다. 틀린 engine 의 것만 버린다. */
function readLogins(e: Exchange): void {
  const { background, ...row } = e as Exchange & { background?: unknown };
  const logins = { claude: background, ...(isRow(row.logins) ? row.logins : {}) } as Record<string, unknown>;
  delete (e as { background?: unknown }).background;
  delete e.logins;
  const good = BACKGROUND_ENGINES.filter((engine) => isLogin(logins[engine]));
  if (good.length) e.logins = Object.fromEntries(good.map((engine) => [engine, logins[engine] as RunLogin]));
}

const isTurn = shaped({ revision: isText, at: isNumber, since: isNumber, wake: isNumber, wokeAt: isNumber, seen: isNumber, quietWoken: isFlag, cursor: oneOf('person', 'ai', null), told: isFlag });
const PARTY = { name: isText, chat: orNull(isText), app: orNull(isText), turn: orNull(isTurn), tellEnd: isFlag };
const isPost = shaped({ instance: isText, records: listOf(isText) });
const maybe = (check: (v: unknown) => boolean) => (v: unknown) => v === undefined || check(v);
const isWord = shaped({ text: isText, by: oneOf('person', 'ai', 'import') });
const isAside = shaped({ what: isText, why: isText, cover: oneOf(true, undefined) });
const isTalk = shaped({ after: orNull(isText), first: isWord, words: listOf(isWord), leavesOut: listOf(isAside), result: maybe(shaped({ answer: isText, aside: maybe(listOf(isAside)) })), unrecorded: oneOf(true, undefined), saved: oneOf(true, undefined) });
const isReplaced = listOf(shaped({ name: isText, chat: isText, halt: (v) => v === undefined || v === true || isNumber(v) }));
const isCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const isTask = oneOf('make', 'check');
const isLine = (max: number) => (v: unknown) => savedLine(v, max) !== undefined;
const upTo = (max: number, check: (v: unknown) => boolean) => (v: unknown) => listOf(check)(v) && (v as unknown[]).length <= max;
const isFolder = (v: unknown) => isLine(300)(v) && !(v as string).includes('"');
const runWord = (v: unknown) => (isRunWord(v) ? v : undefined);
const isRun = shaped({ engine: oneOf(...BACKGROUND_ENGINES), starts: isCount, at: maybe(isNumber), failed: oneOf(...BACKGROUND_CAUSES, undefined), note: maybe((v) => isText(v) && runNote(v) === v) });
const isLogin = shaped({ account: orNull(isText), pays: oneOf('plan', 'key', 'unknown') });
const isJointRow = shaped({
  folder: maybe(isFolder),
  git: maybe(isFlag),
  commands: maybe(upTo(5, isLine(200))),
  first: maybe(isText),
  seq: isCount,
  n: isCount,
  fileN: isCount,
  by: orNull(isText),
  start: isCount,
  task: orNull(isTask),
  files: (v) => isRow(v) && Object.values(v).every(orNull(isText)),
  more: isCount,
  open: listOf(shaped({ name: orNull(isText), n: isCount, from: maybe(isCount), ok: oneOf(true, undefined), bad: maybe(listOf(shaped({ name: isText, n: isCount, out: oneOf(true, undefined) }))) })),
  runs: listOf(shaped({ command: isText, exit: isNumber, name: isText, n: isCount })),
  last: orNull(shaped({ files: listOf(isLine(300)), more: isCount, screens: listOf(isText), ids: maybe(listOf(isText)), person: oneOf(true, undefined) })),
  outcome: oneOf('checked', 'open', 'unchanged', undefined),
});
/** 명령은 폴더가 있을 때만 있고, 번호는 마지막 변경을 넘지 않는다. */
const isJoint = (v: unknown): v is JointState => {
  if (!isJointRow(v)) return false;
  const j = v as JointState;
  return (!j.commands || j.folder !== undefined) && j.fileN <= j.n && j.start <= j.n && j.open.every((o) => o.n <= j.n && (o.from ?? 0) <= o.n && (o.bad ?? []).every((b) => b.n <= j.n));
};
const isExchangeRow = shaped({
  id: isText,
  storage: isText,
  document: isText,
  documentCreatedAt: isText,
  topic: isText,
  rounds: isNumber,
  state: oneOf('waiting', 'running', 'ended'),
  reason: oneOf('agreed', 'finished', 'stopped', 'no_answer', 'declined', 'work_gone', null),
  askedAt: isNumber,
  startedAt: orNull(isNumber),
  endedAt: orNull(isNumber),
  give: isNumber,
  first: listOf(isText),
  givenTo: listOf(isText),
  givenRevision: orNull(isText),
  lastRevision: orNull(isText),
  post: orNull(isPost),
  answers: listOf(isPost),
  openedBy: oneOf('person', undefined),
  talk: maybe(isTalk),
  control: shaped(PARTY),
  members: listOf(shaped({ ...PARTY, code: isText, answers: isNumber, agree: orNull(isFlag), answeredGive: isNumber, dropped: oneOf('person', 'quiet', null), joinedBy: oneOf('line', 'self', null, undefined), before: oneOf(true, undefined) })),
  requests: listOf(shaped({ chat: isText, id: isText, do: oneOf('ask', 'join', 'give', 'answer', 'finish'), change: oneOf(true, undefined), saved: isFlag, answer: isRow })),
});
const isExchange = (v: unknown): v is Exchange => isExchangeRow(v);
