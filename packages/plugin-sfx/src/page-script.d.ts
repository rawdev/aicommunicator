// page-script.js 의 타입. page-script.js 는 build.mjs 가 @aic/plugin-sdk/html-script 로 만든다.
/** HTML 쪽에 넣는 고정 스크립트. synth.js, SDK 의 html-page.js(htmlview), player.js 의 표시 사이 글로 만든다. */
export const HTML_SCRIPT: string;
/** HTML_SCRIPT 의 UTF-8 바이트의 sha256(base64). CSP 의 script-src 에 적는다. */
export const HTML_SCRIPT_SHA256: string;
