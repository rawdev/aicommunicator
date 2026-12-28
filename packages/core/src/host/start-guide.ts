// 호스트 화면의 "AI 에게 처음 할 말"(032 25.1절, rawdev 2026-11-18). 사람은 코어를 켠 뒤 AI 대화창을 따로 켠다. MCP 안내문만으로는
// AI 가 aic watch 를 켜지 않거나 AIC 를 부르지 않는 일이 실제로 있어서, 화면이 대화창마다 맞춘 첫 말을 보이고 사람이 복사해 보낸다.
// 코어는 이 코어가 켜진 뒤 AI 참여자가 MCP 세션을 처음 연 때를 메모리에 적고, 화면은 그때까지만 이 칸을 스스로 연다.
// 키는 어디에도 싣지 않는다. watch 명령과 등록 명령은 키를 데이터 폴더에서 읽는다.
import type { BackgroundRunner } from '../turns/background.ts';
import { outsideCodex } from '../data-folder.ts';

/** 이 코어(프로세스)가 켜진 때와 AI 가 처음 연결한 때. 같은 프로세스에서 코어를 다시 켜도(플러그인 설치) 같은 것을 쓴다. */
export interface AiConnection {
  since: string;
  at: string | null;
  codexWatches?: CodexWatchState[];
}

export interface CodexWatchState {
  thread: string;
  status: 'connecting' | 'ready' | 'waiting' | 'failed' | 'uncertain' | 'stopped';
  note: string;
}

/**
 * 알림 칸의 Codex 대화가 어느 창인지 사람이 알아보게 하는 것(rawdev 2026-12-26 "어느 창인지 인지가 안돼"). 이 컴퓨터의 사람의 화면에만 준다. 이름과 번호는
 * 받는 대화의 목록과 같고(chat-receiver.md 6절), work 는 토론에 들었으면 그 작업, 아니면 마지막으로 쓴 작업이다. 모르는 칸은 null 이다.
 */
export interface CodexWatchChat {
  title: string | null;
  app: string;
  name: string | null;
  number: number | null;
  work: { id: string; title: string } | null;
  discussion: { leads: boolean; role: string | null } | null;
  lastAt: string | null;
}

export interface CodexWatchStart {
  started: boolean;
  already?: boolean;
  ready?: boolean;
  note?: string;
}

export function newAiConnection(): AiConnection {
  return { since: new Date().toISOString(), at: null };
}

/**
 * 작업 시작(032 35절, rawdev 2026-11-25). AI 대화창이 켜지면 등록된 aic bridge 가 코어를 뒤에서 켜고, 사람이 AIC 작업을 말하면 AI 가
 * start_work 를 부른다. 그때 코어가 사람의 화면을 열고 그 대화창을 깨울 방법을 준비한다. 화면을 여는 일과 Codex 를 깨우는 명령을 켜는
 * 일은 코어를 켠 쪽(aic start, main.ts)이 준다. 시험처럼 주지 않은 코어는 그 일을 하지 않는다.
 */
export interface SessionHooks {
  /** 사람의 화면을 브라우저로 연다. 열었으면 true 다. */
  openScreen?: (port: number) => boolean;
  /** 그 Codex 대화를 깨우는 aic watch --thread 를 뒤에서 켠다. 같은 대화의 것이 이미 켜져 있으면 already 다. */
  codexWatch?: (thread: string, port: number) => CodexWatchStart;
  /** 토론의 백그라운드 참가자를 켜는 쪽(turns/background.ts). 빼면 그 기능이 없다. */
  background?: BackgroundRunner;
  /** 이 코어의 출력이 가는 기록 파일의 절대 경로(coreLogFor). aic 가 뒤에서 켠 코어만 준다. 앞에서 켠 코어의 출력은 켠 터미널에 있어 주지 않는다. */
  coreLog?: string;
  /**
   * 데이터 폴더가 Microsoft Store 판 앱의 사본으로 갈라졌을 때 사람에게 전할 글(2026-12-08, packages/cli/src/appdata.ts). aic 가 켠 코어가 사본을
   * 찾았을 때만 준다. start_work 가 data_folder_warning 으로 싣는다.
   */
  dataFolderWarning?: string;
}

/** start_work 가 받는 대화창 종류. other 는 목록에 없는 대화창이다. */
export const WORK_CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'gemini-cli', 'other'] as const;
export type WorkClient = (typeof WORK_CLIENTS)[number];

export interface GuideClient {
  /** aic setup 이 받는 이름. */
  id: string;
  title: string;
  /** 셸 명령을 백그라운드로 돌리고 그 명령이 끝나면 AI 를 다시 부르는가. 그런 대화창에만 watch 를 켜라고 적는다. */
  background: boolean;
  /**
   * 사람이 대화창 밖의 터미널에서 aic watch --thread 를 켜 두면 화면의 알림이 이 대화에 들어간다(Codex). AI 는 그 명령을 켜지 않고,
   * 자기 대화 UUID(셸의 CODEX_THREAD_ID)를 넣은 명령을 사람에게 알려 준다(rawdev 2026-11-18).
   */
  codexWatch?: boolean;
}

/**
 * aic setup 이 받는 대화창(packages/cli/src/setup.ts 의 CLIENTS 와 같은 차례, 시험이 견준다). 백그라운드 명령이 끝나면 AI 를 다시
 * 부르는 것은 Claude Code 만 확인했다. 확인하지 않은 대화창에 watch 를 켜라고 하면 명령이 끝나지 않아 AI 가 멈출 수 있어 넣지 않는다.
 */
export const GUIDE_CLIENTS: readonly GuideClient[] = [
  { id: 'claude-code', title: 'Claude Code', background: true },
  { id: 'claude-desktop', title: 'Claude Desktop', background: false },
  { id: 'codex', title: 'Codex', background: false, codexWatch: true },
  { id: 'gemini-cli', title: 'Gemini CLI', background: false },
];

/**
 * 사람이 AI 에게 보낼 한 줄(032 35절). AI 가 아직 연결하지 않았을 때만 화면이 보인다. 대화창마다 다른 것(지켜보기 명령, Codex 의 대화
 * 번호)은 AI 가 start_work 를 부를 때 그 응답이 준다. 그래서 이 글은 대화창과 상관없이 같다. 사람이 그대로 보내는 말이라 사람의 말투로 쓴다.
 */
export const START_LINE = 'Please start working in AIC. Call start_work of the aic MCP server first.';

/** 사람이 AI 에게 보낼 글. 받는 값은 전과 같게 두었지만 쓰지 않는다. 어느 대화창이든 START_LINE 한 줄이다. */
export function startPrompt(_o?: { background?: boolean; codexWatch?: boolean; watchCommand?: string | null }): string {
  return START_LINE;
}

export const CODEX_THREAD = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/**
 * aic bridge 가 자기 환경의 CODEX_THREAD_ID 를 코어에 알리는 MCP 요청 머리글(rawdev 2026-12-11). 코어는 이 컴퓨터의 연결일 때만 믿고, 그 MCP
 * 세션의 Codex 대화 번호로 적어 같은 대화가 새 세션으로 다시 붙은 것을 하나로 묶는다(server.ts).
 */
export const CODEX_THREAD_HEADER = 'x-aic-codex-thread';

/** 머리글이나 환경 변수의 값이 대화 번호의 모양이면 소문자로, 아니면 null 이다. 앞뒤 빈칸은 뺀다. */
export function codexThreadOf(value: unknown): string | null {
  const v = typeof value === 'string' ? value.trim() : '';
  return CODEX_THREAD.test(v) ? v.toLowerCase() : null;
}

/**
 * aic bridge 가 모든 요청에 싣는 대화의 번호(turn-taking.md 4절). Claude Code 의 대화면 다시 열어도 같은 값이고(bridge.ts 의 sessionChat), 아니면 bridge 가 켜질 때
 * 만든 것이다. Codex 의 대화 번호를 아는 bridge 는 싣지 않는다. 코어는 이 컴퓨터의 Claude Code 연결일 때만 믿는다. aic watch --chat 이 같은 번호로 연결한다.
 */
export const CHAT_HEADER = 'x-aic-chat';

/** 머리글이나 aic watch 가 붙인 chat 이 UUID 의 모양이면 소문자로, 아니면 null 이다. */
export const chatOf = codexThreadOf;

/**
 * 다시 열어도 같은 번호를 쓰는 aic bridge 가 CHAT_HEADER 와 함께 싣는, 자기만의 번호와 켜진 때(<UUID>.<ms>). 같은 대화를 연 창이 둘이면 코어가 이것으로
 * 나중 것을 고른다(activity/windows.ts). aic watch --window 와 지켜보기 연결도 싣는다. 코어는 이 컴퓨터의 연결일 때만 믿는다.
 */
export const WINDOW_HEADER = 'x-aic-window';

export interface BridgeWindow {
  own: string;
  at: number;
}

/** 머리글이나 aic watch 가 붙인 window 의 모양이 맞으면 그 창, 아니면 null 이다. */
export function windowOf(value: unknown): BridgeWindow | null {
  const m = typeof value === 'string' ? /^([^.]+)\.(\d{1,15})$/.exec(value.trim()) : null;
  const own = m && chatOf(m[1]);
  return own ? { own, at: Number(m[2]) } : null;
}

/**
 * aic bridge 가 CHAT_HEADER 와 함께 싣는, 자기를 켠 Claude Code 의 프로세스 번호. 코어는 이 컴퓨터의 연결일 때만 믿고, 사람의 화면에 그 대화창의 제목을
 * 보이는 데만 쓴다(activity/chat-titles.ts). 지켜보기 연결에도 실어, 코어를 다시 켠 뒤 쉬는 대화의 제목도 안다.
 */
export const PID_HEADER = 'x-aic-claude-pid';

/** 머리글이나 환경 변수의 값이 프로세스 번호의 모양이면 그 수, 아니면 null 이다. */
export function pidOf(value: unknown): number | null {
  const v = typeof value === 'string' ? value.trim() : '';
  return /^[1-9]\d{0,9}$/.test(v) ? Number(v) : null;
}

/**
 * aic bridge 가 대화창의 받은 편지함으로 스스로 깨운다는 표시(turn-taking.md 5절). 값은 정해 둔 두 낱말뿐이고 주소와 토큰은 싣지 않는다. 코어는 AI 에게
 * 하는 말을 고르는 데만 쓴다. 깨울 수 있는지는 bridge 의 지켜보기 연결로 본다(activity/bridges.ts). bridge 가 그만두면 WAKE_ENDED 로 바꾼다. 대화에는
 * aic watch 를 켜지 말라는 안내문이 남아 있으므로, 그 뒤에 다시 켠 코어도 그 안내를 대신하는 말을 해야 한다.
 */
export const WAKE_HEADER = 'x-aic-wake';
export const WAKE_INBOX = 'inbox';
export const WAKE_ENDED = 'ended';
/** 긴 일로 알림에 움직이지 않아 그만둔 bridge 가 다시 깨우기 시작한 때(ms). 코어는 이것이 바뀌면 지켜보기 연결을 처음부터 기다린다. */
export const WAKE_AGAIN_HEADER = 'x-aic-wake-again';

/** 스스로 깨우는 aic bridge 가 휴대폰의 요청도 안다는 표시(phone-link.md). 이것이 없는 옛 bridge 의 대화는 휴대폰의 요청을 받겠다고 등록하지 못한다. */
export const PHONE_HEADER = 'x-aic-phone';

/** 그 대화의 aic bridge 가 스스로 깨우는가. on 연결이 있다, connecting 아직 잇는 중이다, lost 깨우다가 그만두었거나 오래 연결이 없다, off 그런 대화가 아니다. */
export type InboxState = 'on' | 'connecting' | 'lost' | 'off';

/** Codex 를 깨우지 못하는 동안 읽는 방법. */
const READ_UNTIL = 'Until then, the AI reads what the person sends from the screen with read_selection when the person says so.';

/**
 * Codex 대화를 깨우는 watcher 가 실패했거나(failed), 알림이 갔는지 모르거나(uncertain), 멈췄을 때(stopped) 그 글 뒤에 붙이는 다음 할 일(rawdev 2026-12-08).
 * AI 가 실패만 전하고 멈춘 일이 있었다. 이 글은 start_work 의 답과 화면의 연결 정보에 함께 보이므로 AI 와 사람이 다 읽을 수 있게 쓴다. 점검 명령은
 * 공유 서버가 없으면 켜진 코어에 켜 달라고도 한다(aic.ts 의 --check-codex).
 */
export function codexWatchNextStep(thread: string, platform: NodeJS.Platform = process.platform): string {
  return `Next: run aic watch --check-codex --thread ${thread} ${outsideCodex(platform)} to see what is wrong (an AI in Codex asks the person to, or runs it outside the sandbox through Codex's approval); it also asks AIC to start the Codex shared server if it is not running. Then call start_work again with codex_thread. ${READ_UNTIL}`;
}

/** AIC 를 다시 켜는 방법(문장 가운데에 넣는 소문자). */
export function restartAicText(platform: NodeJS.Platform = process.platform): string {
  return `restart AIC (aic stop, then aic open ${outsideCodex(platform)})`;
}

/**
 * 코어가 Codex 의 공유 서버를 다시 켜지 못했을 때의 글(rawdev 2026-12-08). detail 은 manageCodexServer 가 준 까닭이다. Codex 를 찾지 못한 까닭은
 * 고치는 방법(AIC_CODEX_BIN)과 다시 켜는 방법을 이미 담으므로 다시 켜는 방법을 되풀이하지 않는다.
 */
export function codexServerDownText(detail: string, platform: NodeJS.Platform = process.platform): string {
  const why = detail.trim().replace(/\.*$/, '.');
  const restart = restartAicText(platform);
  const next = why.includes(restart) ? 'After that, call start_work again with codex_thread.' : `${restart[0].toUpperCase()}${restart.slice(1)}, then call start_work again with codex_thread.`;
  return `The Codex shared server is not running and AIC could not start it: ${why === '.' ? 'no reason was given.' : why} ${next} ${READ_UNTIL}`;
}

/**
 * start_work 의 응답 가운데 "그 대화창을 깨우는 방법"(032 35절). 대화창이 밖에서 깨울 수 있는 종류인지에 따라 다르다.
 * - Claude Code: aic bridge 가 스스로 깨우는 대화(inbox)면 켤 것이 없다. 아니면 aic watch 를 AI 가 백그라운드로 켠다. 그 명령이 끝나면 Claude Code 가
 *   AI 를 다시 부른다.
 * - Codex: 대화 밖에서 도는 aic watch --thread 가 그 대화에 알림을 넣는다. 대화 번호(CODEX_THREAD_ID)는 그 대화만 알므로 AI 가 넘긴다.
 * - 그 밖: 밖에서 깨울 방법이 없다. 사람이 대화창에 말할 때 확인한다.
 */
export function wakeFor(o: { client: WorkClient; watchCommand?: string | null; codexThread?: string; codexWatch?: (thread: string) => CodexWatchStart; inbox?: InboxState }): {
  how: 'inbox' | 'background_command' | 'codex_watch' | 'none';
  ready: boolean;
  command?: string;
  note: string;
} {
  if (o.inbox === 'on') {
    return { how: 'inbox', ready: true, note: 'AIC wakes this chat by itself when there is something for you: your turn in a discussion, an answer in the question box, the cursor, a switch proposal, a selection of the person, or the result of a start. Do not start aic watch. Just end your turn when you are done.' };
  }
  if (o.inbox === 'connecting') {
    return { how: 'inbox', ready: false, note: 'AIC is connecting so that it can wake this chat by itself. Do not start aic watch now. If the connection does not come up, a later tool answer says so and gives the command to use instead.' };
  }
  if (o.client === 'claude-code') {
    if (!o.watchCommand) return { how: 'none', ready: false, note: 'This core was not started with the aic command, so there is no watch command. Check what the person did on the screen with list_documents and read_selection when the person tells you.' };
    return {
      how: 'background_command',
      ready: false,
      command: o.watchCommand,
      // 다시 켤 때 --document 를 붙이게 한다(rawdev 2026-12-09). --document 없이 다시 켜면 그때 화면의 마지막 작업을 고르므로 다른 AI 대화가 연 작업을 가져갈 수 있다.
      // 언제 끝나는지와 작업마다 하나씩 켜는 것은 안내문의 watch 글(mcp.ts 의 watchGuideText)에 있어 뺐다(2026-12-10). PowerShell 의 & 는 명령을 쓰는 곳이라 둔다
      note: `${o.inbox === 'lost' ? 'AIC can no longer wake this chat by itself, so this replaces the earlier instruction not to start aic watch. ' : ''}Start the command above in the background now (in PowerShell, put & at the very front). When it ends, do what is needed, then start it again with --document and the work id it printed, or the id of the work you call tools on. Without --document it picks the work the person opened last on the screen (or the only work) and stays on it.`,
    };
  }
  if (o.client === 'codex') {
    if (!o.codexThread) {
      return { how: 'codex_watch', ready: false, note: 'Read the value of the environment variable CODEX_THREAD_ID in the shell, put it in codex_thread, and call start_work once more. The core then starts aic watch --thread in the background, which wakes this conversation.' };
    }
    if (!CODEX_THREAD.test(o.codexThread)) return { how: 'codex_watch', ready: false, note: 'codex_thread does not have the shape of a conversation UUID. Put in the value of the shell environment variable CODEX_THREAD_ID as it is.' };
    if (!o.codexWatch) {
      const manual = o.watchCommand ? codexWatchCommand(o.watchCommand).replace('<conversation UUID>', o.codexThread) : null;
      return {
        how: 'codex_watch',
        ready: false,
        ...(manual ? { command: manual } : {}),
        note: manual
          ? 'This core cannot start that command by itself. Tell the person the command above so that the person starts it in a terminal outside this chat. The command does not end, so you do not start it.'
          : 'This core was not started with the aic command, so there is no command to wake Codex. Check what the person did on the screen when the person tells you.',
      };
    }
    const thread = o.codexThread.toLowerCase();
    const r = o.codexWatch(thread);
    // 코어(app.ts)가 주는 실패의 글에는 다음 할 일이 이미 붙어 있다. 글이 없으면 여기서 붙인다
    if (!r.started && !r.already) return { how: 'codex_watch', ready: false, note: r.note ? `Could not start aic watch --thread: ${r.note}` : `Could not start aic watch --thread. ${codexWatchNextStep(thread)}` };
    if (r.ready !== true) return { how: 'codex_watch', ready: false, note: r.note ?? 'Codex connection is being checked. Automatic notification delivery is not ready. Call start_work again to check the result; until then, read_selection when the person tells you.' };
    return { how: 'codex_watch', ready: true, note: `${r.already ? 'aic watch --thread, which wakes this conversation, is already running' : 'Started aic watch --thread in the background, which wakes this conversation'}. When the person picks a switch or sends a selection on the screen, a notice comes to this conversation. The command follows the work you call tools on, so when you move to another work, just call that work's tools. You do not need to start it, stop it, or restart it with --document.` };
  }
  return {
    how: 'none',
    ready: false,
    note: 'AIC does not wake this chat by itself yet. When the person picks a switch or sends a selection on the screen and then tells you in the chat, check with list_documents and read_selection. If your chat can run a background command and call you again when it ends, or if you can build a small watcher for it, read "Waking you from the screen (aic watch)" in https://aic.aiakiv.net/install.md and the aic watch source at https://github.com/rawdev/aicommunicator/blob/main/packages/cli/src/watch.ts.',
  };
}

/** start_work 의 core_log 가 읽으라고 하는 끝 줄 수. */
export const CORE_LOG_TAIL = 40;

/**
 * start_work 의 core_log.note(rawdev 2026-12-04). 다른 컴퓨터에서 ChatGPT/Codex 가 쓰던 중 코어가 멈췄는데 화면은 Failed to fetch 만 보였고
 * aic watch 는 끝났다. 사람은 까닭을 알 수 없었다. 그때 AI 가 기록 파일의 끝을 읽고 사람에게 알리게 한다. 옛 버전의 기록에는 화면 주소와 함께
 * 접속 키가 적힌 줄이 있을 수 있어, 키처럼 보이는 것을 옮기지 말라고 적는다.
 */
export const CORE_LOG_NOTE =
  "If AIC stops answering (tool calls fail, the person's screen shows Failed to fetch, or aic watch ends saying it cannot reach the core), run read_command and tell the person in plain words what the last lines show. Each line starts with its time, and a \"Core stopped\" line gives the reason; if the last start has no such line after it, the core was ended from outside (for example from Task Manager or by a shutdown). Do not paste anything that looks like a connection ID, a password or a connection string.";

/** PowerShell 에 넣을 경로. 큰따옴표 안에서 풀리는 글자($, `, ")가 있으면 그대로 읽히는 작은따옴표로 감싼다. */
function psQuote(file: string): string {
  return /[$`"]/.test(file) ? `'${file.replace(/'/g, "''")}'` : `"${file}"`;
}

/** sh 에 넣을 경로. 큰따옴표 안에서 풀리는 글자($, `, ", \, !)가 있으면 그대로 읽히는 작은따옴표로 감싼다. */
function shQuote(file: string): string {
  return /[$`"\\!]/.test(file) ? `'${file.replace(/'/g, "'\\''")}'` : `"${file}"`;
}

/**
 * start_work 의 core_log(rawdev 2026-12-04). 코어의 출력이 가는 기록 파일과 그 끝을 읽는 명령이다. Windows 는 PowerShell 의 Get-Content 이고
 * (Windows PowerShell 5.1 은 BOM 없는 UTF-8 을 ANSI 로 읽어 한국어가 깨지므로 -Encoding UTF8 을 붙인다), 그 밖은 tail 이다. platform 은 시험이 바꿔 넣는다.
 */
export function coreLogFor(file: string, platform: NodeJS.Platform = process.platform): { path: string; read_command: string; note: string } {
  const read_command = platform === 'win32' ? `Get-Content ${psQuote(file)} -Tail ${CORE_LOG_TAIL} -Encoding UTF8` : `tail -n ${CORE_LOG_TAIL} ${shQuote(file)}`;
  return { path: file, read_command, note: CORE_LOG_NOTE };
}

/** aic watch 명령 한 줄(watchCommand)에 Codex 대화 번호를 붙인다. 대화 UUID 자리는 AI 가 채운다. */
export function codexWatchCommand(watchCommand: string): string {
  return watchCommand.replace(/(^|\s)("?watch"?)(?=\s|$)/, '$1$2 --thread <conversation UUID>');
}

export interface StartGuideView {
  /** 이 코어가 켜진 때. 화면은 사람이 이 칸을 닫은 것을 이 값과 함께 기억한다. */
  since: string;
  /** 이 코어가 켜진 뒤 AI 참여자가 MCP 세션을 처음 연 때. 없으면 null 이다. */
  aiConnectedAt: string | null;
  codexWatches: Array<CodexWatchState & { chat?: CodexWatchChat }>;
  port: number;
  /** aic 로 켠 코어만 있다. */
  watchCommand: string | null;
  clients: Array<GuideClient & { prompt: string; setup: string | null }>;
}

/** GET /api/start-guide 의 응답. setupCommand 는 aic 로 켠 코어만 준다(그 대화창의 aic setup 명령). */
export function startGuideView(o: { connection: AiConnection; chats?: Map<string, CodexWatchChat>; port: number; watchCommand?: string; setupCommand?: (client: string, port: number) => string }): StartGuideView {
  return {
    since: o.connection.since,
    aiConnectedAt: o.connection.at,
    codexWatches: (o.connection.codexWatches ?? []).map((w) => ({ ...w, ...(o.chats?.has(w.thread) ? { chat: o.chats.get(w.thread)! } : {}) })),
    port: o.port,
    watchCommand: o.watchCommand ?? null,
    clients: GUIDE_CLIENTS.map((c) => ({ ...c, prompt: startPrompt({ background: c.background, codexWatch: c.codexWatch, watchCommand: o.watchCommand }), setup: o.setupCommand ? o.setupCommand(c.id, o.port) : null })),
  };
}
