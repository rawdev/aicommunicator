// viewer-source.js 의 타입. viewer-source.js 는 build.mjs 가 만든다.
/** src/layout.js 의 "layout:begin" 부터 "layout:end" 앞까지. */
export const VIEWER_LAYOUT: string;
/** src/viewer.js 의 "viewer:begin" 부터 "viewer:end" 앞까지. */
export const VIEWER_REGION: string;
/** HTML 파일에 넣는 고정 스크립트. */
export const VIEWER_SCRIPT: string;
/** VIEWER_SCRIPT 의 UTF-8 바이트의 sha256(base64). CSP 의 script-src 에 적는다. */
export const VIEWER_SCRIPT_SHA256: string;
