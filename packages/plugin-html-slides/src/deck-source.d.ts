// deck-source.js 의 타입. deck-source.js 는 build.mjs 가 @aic/plugin-sdk/html-script 로 만든다.
/** 다른 화면을 넣은 발표 자료의 고정 스크립트. deck-runtime.js 의 guard 표시 사이 글과 이동 스크립트(DECK_RUNTIME)를 잇는다. */
export const HTML_SCRIPT: string;
/** HTML_SCRIPT 의 UTF-8 바이트의 sha256(base64). CSP 의 script-src 에 적는다. */
export const HTML_SCRIPT_SHA256: string;
