// deck-runtime.js 의 타입. 글은 deck-runtime.js 에 있다.

/** 페이지의 크기(CSS 픽셀). */
export const SLIDE_W: number;
export const SLIDE_H: number;
/** 페이지를 보이고 넘기는 스크립트(6절). 편집 화면과 화면이 없는 발표 자료의 파일에 이 글자 그대로 들어간다. */
export const DECK_RUNTIME: string;
/** 다른 화면을 넣은 발표 자료의 고정 스크립트의 마지막 글(부분을 지키는 문장과 DECK_RUNTIME). */
export const DECK_SCRIPT_START: string;
/** 부분에서 올라오는 click 과 부분의 키를 멈추고, 페이지가 보이면 aic-view-shown 을 알린다. 브라우저에서 고정 스크립트가 부른다. */
export function deckPartGuard(doc: unknown): void;
