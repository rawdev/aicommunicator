// 사용자가 역할에 맡기라고 부른 말로 열린 대화를 찾는다(turn-taking.md 6절). 찾았는지는 AI 에게 알리지 않는다. 제목과 작업의 이름은 견주는 데만 쓰고 거절, log, 파일에
// 적지 않는다. 넣을 수 있는 대화인지(다른 토론에 들었는가, 깨울 수 있는가)는 turns.ts 가 본다.
import { seenName } from '../activity/receivers.ts';

/** 열린 대화 하나. names 는 화면이 부르는 이름, 앱과 번호, 이 작업의 앞 토론에서 맡은 역할이다. */
export interface OpenChat {
  chat: string;
  /** 대화창의 이름(Claude Code, Codex). */
  app: string;
  names: readonly string[];
  /** 대화창의 제목. */
  title: string | null;
  /** 그 대화가 쓰는 다른 작업의 이름. 이 작업의 이름은 여기의 대화를 가르지 못하므로 null 이다. */
  work: string | null;
  /** 지금 이 작업을 쓰는가. */
  here: boolean;
  lastAt: number;
}

/** 제목에서 찾는 말의 가장 짧은 길이. 한 글자는 아무 제목에나 들어 있다. */
const TEXT_MIN = 2;

/** 앱의 다른 이름을 모은 이름. "Claude 2" 와 "클로드 2" 는 "claude code 2" 다. AI 는 사용자가 한 말 그대로 보낸다. */
const called = (name: string) => seenName(name).replace(/^(?:(claude code|claude|클로드 ?코드|클로드)|codex|chatgpt|코덱스|챗지피티)(?: ?(\d+)번?)?$/, (_, claude?: string, n?: string) => `${claude ? 'claude code' : 'codex'}${n ? ` ${n}` : ''}`);

/** 끝에 붙은 "대화", "대화창", "창", "chat" 을 뺀 말. */
const bare = (words: string) => seenName(words).replace(/(?:\s*대화창?|\s+창|\s+chat)$/, '') || words;

/** 앱의 이름만 부른 말이면 그 앱이다. 번호가 붙었으면 null 이다. */
export function appAsked(words: string): string | null {
  const name = called(bare(words));
  return name === 'claude code' ? 'Claude Code' : name === 'codex' ? 'Codex' : null;
}

/** 그 말에 맞는 대화들. 이름이 같은 것이 먼저이고, 없으면 제목, 그다음 작업의 이름에 그 말이 든 것이다. */
function fitting(words: string, open: readonly OpenChat[]): OpenChat[] {
  const name = called(words);
  const named = open.filter((c) => c.names.some((n) => called(n) === name));
  if (named.length) {
    const here = named.filter((c) => c.here);
    return named.length > 1 && here.length === 1 ? here : named;
  }
  const squeezed = (text: string) => seenName(text).replaceAll(' ', '');
  const part = squeezed(words);
  if ([...part].length < TEXT_MIN) return [];
  const within = (of: (c: OpenChat) => string | null) => open.filter((c) => squeezed(of(c) ?? '').includes(part));
  const titled = within((c) => c.title);
  return titled.length ? titled : within((c) => c.work);
}

/**
 * 부른 말의 대화. 하나로 정하지 못하면 null 이다. 말 그대로 맞는 것이 없을 때만 끝의 "대화" 를 빼고 다시 찾는다. 넣을 수 없는 대화도 견준다. 빼고 견주면 사용자가 부른 대화
 * 대신 비슷한 다른 대화를 넣는다.
 */
export function namedChat(words: string, open: readonly OpenChat[]): OpenChat | null {
  if (appAsked(words)) return null;
  const whole = fitting(words, open);
  const found = whole.length ? whole : fitting(bare(words), open);
  return found.length === 1 ? found[0] : null;
}

/** 앱의 이름만 불렀을 때 넣어 볼 차례. 이 작업을 쓰는 것이 먼저이고 나중에 쓴 것이 앞이다. */
export const appChats = (app: string, open: readonly OpenChat[]): OpenChat[] => open.filter((c) => c.app === app).sort((a, b) => Number(b.here) - Number(a.here) || b.lastAt - a.lastAt);
