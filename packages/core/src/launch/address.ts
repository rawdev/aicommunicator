// 새 대화를 여는 AI 앱의 주소(new-chat.md). 화면은 앱의 이름만 보내고 주소는 여기서만 만든다. 주소에 넣는 글은 정해 둔 한 줄과 작업 id 뿐이다.
// 접속 구분자, 작업의 이름, 다른 곳에서 온 글은 넣지 않는다.
import { START_LINE } from '../host/start-guide.ts';

/** 새 대화를 여는 앱. chatgpt 는 ChatGPT 앱의 Codex 다. */
export const START_APPS = ['claude', 'chatgpt'] as const;
export type StartApp = (typeof START_APPS)[number];

export const isStartApp = (v: unknown): v is StartApp => typeof v === 'string' && (START_APPS as readonly string[]).includes(v);

/** 새 대화를 여는 방법. Claude 앱의 일반 대화는 토론에 참가하지 못하므로 열지 않는다. claude-code 는 Claude 앱의 Code, claude-cli 는 명령 창의 Claude Code 다. */
export type StartRoute = 'claude-code' | 'claude-cli' | 'codex';

/** 글을 붙이는 주소. 2026-12-23 에 두 앱의 공식 문서에서 확인한 것이다. 폴더를 주면 앱이 확인 창을 띄우므로 주지 않는다. */
const NEW_CHAT: Record<StartRoute, string> = {
  'claude-code': 'claude://code/new?q=',
  'claude-cli': 'claude-cli://open?q=',
  codex: 'codex://new?prompt=',
};

/** AI 에게 보낼 한 줄. document 를 주면 그 작업에 들어오라는 말을 붙인다. */
export function startLine(document?: string, routineLink?: string): string {
  if (document && routineLink) return `${START_LINE} In the work ${document}, call join_work with routine_link "${routineLink}" and receive false. This only connects this chat. Wait for the person.`;
  return document === undefined ? START_LINE : `${START_LINE} Then open the work ${document} and register in it with join_work.`;
}

/** 새 대화를 열고 그 한 줄을 채우는 주소. 보내기는 사람이 누른다. */
export function newChatAddress(route: StartRoute, document?: string, routineLink?: string): string {
  // encodeURIComponent 가 그대로 두는 작은따옴표도 바꾼다. 주소는 이 컴퓨터의 여는 명령에 넘어간다
  return NEW_CHAT[route] + encodeURIComponent(startLine(document, routineLink)).replace(/'/g, '%27');
}
