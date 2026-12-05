// HTML 출력(docs/ko/plugins/sfx.md 6절, 8절): 효과음마다 재생 버튼이 있는 한 장짜리 페이지. 소리는 페이지 안에서 만든다. 화면과 같은
// 계산 글(synth.js 의 synth:begin 과 synth:end 사이)과 재생 글(player.js)로 된 고정 스크립트가, 데이터 칸의 합성 값으로 화면처럼
// sfxQuantize(sfxRender(...)) 를 Web Audio 로 낸다. 그래서 들리는 소리가 화면에서 듣고 저장한 WAV 와 같다. 소리 바이트(base64)는 담지 않는다.
// 재생 버튼 목록은 SDK 의 HTML 부분(htmlPart) 하나다. 이 파일의 쪽은 그 부분 하나를 담고(htmlPage), 코어가 html 디자인의 쪽에 이 화면을
// 넣을 때(renderPart, 코어 032 30절 15번)는 같은 부분이 그 쪽에 들어간다. 한 쪽에 효과음 부분이 여럿이어도 고정 스크립트는 하나다.
// 작업에서 온 글(효과음 이름)은 실행되는 스크립트에 들지 않는다. 보이는 이름은 esc 로, 합성 값은 htmlJson 으로 데이터 칸에 적는다.
// 실행되는 것은 빌드 때 정한 고정 스크립트(page-script.js)뿐이고 CSP 가 그 sha256 만 허락한다. 바깥 주소는 하나도 없다.
import { htmlPage, htmlPart, type HtmlPart } from '@aic/plugin-sdk/html-page';
import type { Model } from './model.ts';
import { synthLayer, synthSound } from './model.ts';
import { HTML_SCRIPT, HTML_SCRIPT_SHA256 } from './page-script.js';
import { esc } from './render.ts';
import { sec } from './values.ts';

/** 효과음 부분의 부분 이름(data-aic-part). 플러그인 id 다. */
export const SFX_PART = 'aic.sfx';

/** 효과음 부분의 CSS. [data-aic-part="aic.sfx"] 아래로 좁혀 쓴다(쪽의 다른 글과 섞이지 않는다). */
const PART_CSS = [
  '[data-aic-part="aic.sfx"] ul { list-style: none; margin: 0; padding: 0; max-width: 560px; font-family: system-ui, sans-serif; }',
  '[data-aic-part="aic.sfx"] li { display: flex; align-items: center; gap: 12px; padding: 8px 12px; margin-bottom: 6px; background: #ffffff; border: 1px solid #dfe3f6; border-radius: 8px; color: #263238; }',
  '[data-aic-part="aic.sfx"] button { min-width: 64px; padding: 6px 12px; border: 0; border-radius: 6px; background: #3b4cc0; color: #ffffff; font: inherit; cursor: pointer; }',
  '[data-aic-part="aic.sfx"] button:disabled { background: #b0bec5; cursor: default; }',
  '[data-aic-part="aic.sfx"] .name { flex: 1; font-weight: 600; overflow-wrap: anywhere; }',
  '[data-aic-part="aic.sfx"] .meta { color: #607d8b; font-variant-numeric: tabular-nums; }',
].join('\n');

/** 효과음 페이지(renderOutput 의 html)의 CSS. 부분 밖의 제목과 안내 글이다. */
const PAGE_CSS = [
  'body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; background: #f7f8fc; color: #263238; }',
  'h1 { font-size: 20px; margin: 0 0 4px; }',
  'p { margin: 0 0 16px; color: #607d8b; font-size: 14px; }',
].join('\n');

/**
 * 재생 버튼이 있는 효과음 부분 하나(SDK 의 htmlPart). 효과음마다 버튼, 이름, 길이를 적고, 합성 값은 부분의 데이터 칸에 둔다.
 * 스크립트가 꺼져 있어도 목록은 보인다(버튼만 소리를 내지 않는다).
 */
export function soundsPart(m: Model): HtmlPart {
  const sounds = m.sounds.map((n) => ({ id: n.id, name: n.c.name, ...synthSound(n.c), layers: n.layers.map(synthLayer) }));
  const items = m.sounds.map((n, i) => {
    const silent = n.length === 0;
    return `  <li><button type="button" data-i="${i}"${silent ? ' disabled' : ''}>Play</button> <span class="name">${esc(n.c.name)}</span> <span class="meta">${silent ? 'silent' : sec(n.length)}</span></li>`;
  });
  return htmlPart({
    plugin: SFX_PART,
    label: 'Sound effects',
    zoom: false,
    content: ['<ul>', ...items, '</ul>'].join('\n'),
    data: sounds,
    css: PART_CSS,
    script: HTML_SCRIPT,
    hash: HTML_SCRIPT_SHA256,
  });
}

/** 혼자 열리는 HTML 파일 하나의 글. comment 는 파일에만 넣는 출처 한 줄이다(만든 플러그인과 기준). */
export function soundsHtml(m: Model, comment: string): string {
  return htmlPage({
    title: 'Sound Effects',
    meta: comment,
    css: PAGE_CSS,
    body: ['<h1>Sound Effects</h1>', '<p>Press Play to hear a sound. The sound is made in this page from its settings.</p>', soundsPart(m)],
  });
}
