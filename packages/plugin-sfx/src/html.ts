// HTML 출력(docs/ko/plugins/sfx.md 6절, 8절): 효과음마다 재생 버튼이 있는 한 장짜리 페이지. 소리는 페이지 안에서 만든다. 화면과 같은
// 계산 글(synth.js 의 synth:begin 과 synth:end 사이)과 재생 글(player.js)로 된 고정 스크립트가, 데이터 칸의 합성 값으로 화면처럼
// sfxQuantize(sfxRender(...)) 를 Web Audio 로 낸다. 그래서 들리는 소리가 화면에서 듣고 저장한 WAV 와 같다. 소리 바이트(base64)는 담지 않는다.
// 작업에서 온 글(효과음 이름)은 실행되는 스크립트에 들지 않는다. 보이는 이름은 esc 로, 합성 값은 pageJson 으로 데이터 칸에 적는다.
// 실행되는 것은 빌드 때 정한 고정 스크립트(page-script.js)뿐이고 CSP 가 그 sha256 만 허락한다. 바깥 주소는 하나도 없다.
import type { Model } from './model.ts';
import { synthLayer, synthSound } from './model.ts';
import { PAGE_SCRIPT, PAGE_SCRIPT_SHA256 } from './page-script.js';
import { esc } from './render.ts';
import { sec } from './values.ts';

/**
 * <script type="application/json"> 안에 넣는 JSON. <, >, &, U+2028, U+2029 를 \u 꼴로 적어 이름의 </script> 나 <!-- 같은 글이
 * script 를 끝내거나 HTML 의 읽기 상태를 바꾸지 못하게 한다. JSON.parse 는 같은 값으로 읽는다.
 */
export const pageJson = (v: unknown) => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * 페이지의 CSP. 스크립트는 고정 스크립트 하나(sha256)이고 꾸밈은 안의 <style> 뿐이다. 그림, 글꼴, 소리 파일을 불러오지 않고 바깥과
 * 주고받지 않는다. Web Audio(AudioContext, createBuffer)는 무엇을 불러오지 않아 허락할 것이 없다.
 */
export const PAGE_CSP = `default-src 'none'; script-src 'sha256-${PAGE_SCRIPT_SHA256}'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'`;

/** HTML 주석에 넣는 글. 바꿔 적은 뒤 -- 가 남지 않게 붙은 - 사이에 빈칸을 둔다. */
const htmlComment = (v: string) => v.replace(/-(?=-)/g, '- ');

/** 혼자 열리는 HTML 파일 하나의 글. comment 는 파일에만 넣는 출처 한 줄이다(만든 플러그인과 기준). */
export function soundsHtml(m: Model, comment: string): string {
  const sounds = m.sounds.map((n) => ({ id: n.id, name: n.c.name, ...synthSound(n.c), layers: n.layers.map(synthLayer) }));
  const items = m.sounds.map((n, i) => {
    const silent = n.length === 0;
    return `  <li><button type="button" data-i="${i}"${silent ? ' disabled' : ''}>Play</button> <span class="name">${esc(n.c.name)}</span> <span class="meta">${silent ? 'silent' : sec(n.length)}</span></li>`;
  });
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Sound Effects</title>',
    `<!-- ${htmlComment(comment)} -->`,
    '<style>',
    '  :root { color-scheme: light dark; }',
    '  body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; background: #f7f8fc; color: #263238; }',
    '  h1 { font-size: 20px; margin: 0 0 4px; }',
    '  p { margin: 0 0 16px; color: #607d8b; font-size: 14px; }',
    '  ul { list-style: none; margin: 0; padding: 0; max-width: 560px; }',
    '  li { display: flex; align-items: center; gap: 12px; padding: 8px 12px; margin-bottom: 6px; background: #ffffff; border: 1px solid #dfe3f6; border-radius: 8px; }',
    '  button { min-width: 64px; padding: 6px 12px; border: 0; border-radius: 6px; background: #3b4cc0; color: #ffffff; font: inherit; cursor: pointer; }',
    '  button:disabled { background: #b0bec5; cursor: default; }',
    '  .name { flex: 1; font-weight: 600; overflow-wrap: anywhere; }',
    '  .meta { color: #607d8b; font-variant-numeric: tabular-nums; }',
    '  @media (prefers-color-scheme: dark) {',
    '    body { background: #121418; color: #e8eaf6; }',
    '    li { background: #1c1f26; border-color: #2f3545; }',
    '    p, .meta { color: #90a4ae; }',
    '  }',
    '</style>',
    '</head>',
    '<body>',
    '<h1>Sound Effects</h1>',
    '<p>Press Play to hear a sound. The sound is made in this page from its settings.</p>',
    '<ul>',
    ...items,
    '</ul>',
    `<script type="application/json" id="sfx-data">${pageJson(sounds)}</script>`,
    `<script>${PAGE_SCRIPT}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
