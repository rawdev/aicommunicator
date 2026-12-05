// viewer.js 의 타입. 글은 viewer.js 에 있다.
/** 고정 스크립트의 마지막 문장. 쪽의 움직이는 그림 부분을 모두 켠다. */
export const MO_SCRIPT_START: string;
/** 움직이는 그림 부분 하나를 켠다. 브라우저에서는 고정 스크립트의 htmlViewParts 가 부른다. */
export function moPartStart(root: unknown): void;
