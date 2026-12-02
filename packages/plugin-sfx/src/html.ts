// HTML 출력(docs/ko/plugins/sfx.md 6절, 8절): 효과음마다 재생 버튼이 있는 한 장짜리 페이지. 소리는 페이지 안에서 만든다. 화면과 같은
// 계산 글(synth.js 의 synth:begin 과 synth:end 사이)과 합성 값을 담고, 재생은 화면처럼 sfxQuantize(sfxRender(...)) 를 Web Audio 로
// 낸다. 그래서 들리는 소리가 화면에서 듣고 저장한 WAV 와 같다. 소리 바이트(base64)는 담지 않는다.
import type { Model } from './model.ts';
import { synthLayer, synthSound } from './model.ts';
import { esc } from './render.ts';
import { sec } from './values.ts';

/** 스크립트 안에 넣는 JSON. </script 와, 줄 끝으로 읽히는 두 글자(U+2028, U+2029)를 풀어 적는다. */
const scriptJson = (v: unknown) => [0x2028, 0x2029].reduce((t, c) => t.split(String.fromCharCode(c)).join(`\\u${c.toString(16)}`), JSON.stringify(v).replace(/</g, '\\u003c'));

const PLAYER = [
  'let sfxContext = null;',
  'let sfxPlaying = null;',
  'const sfxCache = new Map();',
  'function sfxPlay(i) {',
  '  const s = SOUNDS[i];',
  '  let data = sfxCache.get(i);',
  '  if (!data) {',
  '    data = sfxQuantize(sfxRender(s, s.layers));',
  '    sfxCache.set(i, data);',
  '  }',
  '  if (!data.length) return;',
  '  if (!sfxContext) sfxContext = new (window.AudioContext || window.webkitAudioContext)();',
  "  if (sfxContext.state === 'suspended') sfxContext.resume();",
  '  if (sfxPlaying) {',
  '    try { sfxPlaying.stop(); } catch (e) {}',
  '  }',
  '  const buffer = sfxContext.createBuffer(1, data.length, SFX_RATE);',
  '  buffer.copyToChannel(data, 0);',
  '  const source = sfxContext.createBufferSource();',
  '  source.buffer = buffer;',
  '  source.connect(sfxContext.destination);',
  '  source.start();',
  '  sfxPlaying = source;',
  '}',
  "document.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => sfxPlay(Number(b.dataset.i))));",
];

/** synth 는 synth.js 의 "// synth:begin" 부터 "// synth:end" 바로 앞까지의 글이다(빌드가 논리에 넣는다). */
export function soundsHtml(m: Model, synth: string, comment: string): string {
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
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Sound Effects</title>',
    `<!-- ${comment.replace(/--/g, '- -')} -->`,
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
    '<script>',
    `${synth}// synth:end`,
    `const SOUNDS = ${scriptJson(sounds)};`,
    ...PLAYER,
    '</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
