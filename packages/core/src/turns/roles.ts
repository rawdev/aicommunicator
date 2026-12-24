// 토론의 역할이 맡은 일, 공통 규칙, 팀 이름의 한도와 파일에서 읽는 모양. turns.json, receivers.json, teams.json 이 함께 쓴다. 다른 코어 코드를 거의 들이지 않는다.
import type { RoleText } from '@aic/protocol';
import { TALK_HIDDEN } from '../talks/view.ts';

/** 맡은 일 하나의 글자 수. AI 가 ask 에 적는 것은 더 짧게 받는다. */
export const JOB_MAX = 400;
export const JOB_ASKED_MAX = 200;
export const TEAM_RULES_MAX = 600;
/** AI 가 요청에 적는 공통 규칙. */
export const RULES_ASKED_MAX = 300;
/** 사용자가 대화를 부른 말. */
export const CHAT_ASKED_MAX = 60;
export const TEAM_NAME_MAX = 40;

const good = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && [...v].length <= max && !TALK_HIDDEN.test(v);

/** 파일에 적힌 맡은 일이나 규칙. 틀렸으면 undefined 이고, 부른 쪽은 그것만 버린다. */
export function savedText(v: unknown, max: number): RoleText | undefined {
  const t = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  return good(t.text, max) && (t.by === 'person' || t.by === 'ai') ? { text: t.text, by: t.by } : undefined;
}

/** 파일에 적힌 팀 이름. */
export const savedName = (v: unknown): string | undefined => savedLine(v, TEAM_NAME_MAX);

/** 파일에 적힌 한 줄의 글. */
export const savedLine = (v: unknown, max: number): string | undefined => (good(v, max) && !v.includes('\n') ? v : undefined);

/** 파일을 읽지 못한 까닭. JSON 의 오류에는 파일의 글이 섞이므로 log 에 그대로 적지 않는다. */
export const readError = (e: unknown): string => (e instanceof SyntaxError ? 'it is not JSON' : (e as Error).message);

/** 틀린 칸만 지운다. 적히지 않은 칸은 그대로다. */
export function keepGood(row: object, read: Record<string, (v: unknown) => unknown>): void {
  const r = row as Record<string, unknown>;
  for (const [k, of] of Object.entries(read)) {
    if (r[k] === undefined) continue;
    const v = of(r[k]);
    if (v === undefined) delete r[k];
    else r[k] = v;
  }
}
