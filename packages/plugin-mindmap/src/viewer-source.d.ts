// viewer-source.js 의 타입. viewer-source.js 는 build.mjs 가 @aic/plugin-sdk/html-script 로 만든다.
/** HTML 파일에 넣는 고정 스크립트. src/layout.js 의 layout, SDK html-page.js 의 htmlview, src/viewer.js 의 viewer 표시 사이 글을 잇는다. */
export const HTML_SCRIPT: string;
/** HTML_SCRIPT 의 UTF-8 바이트의 sha256(base64). CSP 의 script-src 에 적는다. */
export const HTML_SCRIPT_SHA256: string;
