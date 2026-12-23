// 시작 창이 여는 AI 앱의 주소(start-app.md 3절). 화면은 앱의 이름만 보내고 주소는 여기서만 만든다. 주소에 넣는 글은 정해 둔 한 줄과 작업 id 뿐이다.
// 접속 구분자, 작업의 이름, 다른 곳에서 온 글은 넣지 않는다.
import { CODEX_THREAD, START_LINE } from '../host/start-guide.ts';

/** 시작 창에서 고르는 앱. chatgpt 는 ChatGPT 앱의 Codex 다. */
export const START_APPS = ['claude', 'chatgpt'] as const;
export type StartApp = (typeof START_APPS)[number];
export const START_CHOICES = [...START_APPS, 'both'] as const;
export type StartChoice = (typeof START_CHOICES)[number];

export const isStartApp = (v: unknown): v is StartApp => typeof v === 'string' && (START_APPS as readonly string[]).includes(v);
export const isStartChoice = (v: unknown): v is StartChoice => typeof v === 'string' && (START_CHOICES as readonly string[]).includes(v);

/** 새 대화를 여는 방법. claude-code 는 Claude 앱의 Code, claude-chat 은 Claude 앱의 대화, claude-cli 는 명령 창의 Claude Code 다. */
export type StartRoute = 'claude-code' | 'claude-chat' | 'claude-cli' | 'codex';

/** 글을 붙이는 주소. 2026-12-23 에 두 앱의 공식 문서에서 확인한 것이다. 폴더를 주면 앱이 확인 창을 띄우므로 주지 않는다. */
const NEW_CHAT: Record<StartRoute, string> = {
  'claude-code': 'claude://code/new?q=',
  'claude-chat': 'claude://claude.ai/new?q=',
  'claude-cli': 'claude-cli://open?q=',
  codex: 'codex://new?prompt=',
};

/** AI 에게 보낼 한 줄. document 를 주면 그 작업에 들어오라는 말을 붙인다. 두 앱을 함께 쓸 때 둘째 앱의 것이다. */
export function startLine(document?: string): string {
  return document === undefined ? START_LINE : `${START_LINE} Then open the work ${document} and register in it with join_work.`;
}

/**
 * 사람이 시작 창에서 고른 대화에 AIC 가 넣는 글(start-app.md 5절). aic bridge, aic watch, Codex 가 함께 쓴다. /clear 뒤에도 혼자 읽힌다. restart 는 이 글을 내고
 * 끝나는 aic watch 를 다시 켜는 명령이다.
 */
export function launchWakeText(document?: string, restart?: string): string {
  const text = `AIC: your user picked this conversation in the AIC start window, to work with AIC here. ${startLine(document)}`;
  return restart ? `This command has ended. First start it again in the background (in PowerShell, put & at the very front): ${restart}\n${text}` : text;
}

/** 새 대화를 열고 그 한 줄을 채우는 주소. 보내기는 사람이 누른다. */
export function newChatAddress(route: StartRoute, document?: string): string {
  // encodeURIComponent 가 그대로 두는 작은따옴표도 바꾼다. 주소는 이 컴퓨터의 여는 명령에 넘어간다
  return NEW_CHAT[route] + encodeURIComponent(startLine(document)).replace(/'/g, '%27');
}

/** 전에 쓰던 Codex 대화를 여는 주소. 글은 채울 수 없다. 대화 번호의 모양이 아니면 null 이다. */
export function codexChatAddress(thread: unknown): string | null {
  return typeof thread === 'string' && CODEX_THREAD.test(thread) ? `codex://threads/${thread.toLowerCase()}` : null;
}
