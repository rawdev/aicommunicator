// player.js 의 타입. 재생 글은 player.js 에 있다.
/** 고정 스크립트의 마지막 문장. 쪽의 효과음 부분을 모두 켠다. */
export const SFX_SCRIPT_START: string;
/** 효과음 부분 하나를 켠다. 브라우저에서는 고정 스크립트의 htmlViewParts 가 부른다. */
export function sfxPartStart(root: unknown, win: unknown): void;
