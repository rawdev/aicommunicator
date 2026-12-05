// page-script.js 의 타입. page-script.js 는 build.mjs 가 만든다.
/** HTML 파일에 넣는 고정 스크립트. synth.js 와 player.js 의 표시 사이 글로 만든다(sfxPageScript). */
export const PAGE_SCRIPT: string;
/** PAGE_SCRIPT 의 UTF-8 바이트의 sha256(base64). CSP 의 script-src 에 적는다. */
export const PAGE_SCRIPT_SHA256: string;
