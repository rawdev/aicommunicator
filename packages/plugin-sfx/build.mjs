// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. src/synth.js 도 함께 묶인다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다
// (PNG 그림의 build.mjs 와 같다). HTML 출력은 화면과 같은 계산 글을 페이지의 고정 스크립트에 담는다. 그 스크립트와 sha256 은 묶기 전에
// src/page-script.js 로 만든다(아래). src/load.ts 가 시험에서 같은 설정으로 묶는다.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sfxPageScript } from './src/player.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = (text, name = 'synth') => {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  return a < 0 || b < a ? null : { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const unix = (text) => text.replace(/\r\n/g, '\n');
const src = cut(unix(fs.readFileSync(path.join(here, 'src/synth.js'), 'utf8')));
if (!src) throw new Error('src/synth.js 에 synth:begin 과 synth:end 표시가 없다');
const player = cut(unix(fs.readFileSync(path.join(here, 'src/player.js'), 'utf8')), 'player');
if (!player) throw new Error('src/player.js 에 player:begin 과 player:end 표시가 없다');

// HTML 파일(renderOutput 의 html)에 넣을 고정 스크립트. synth.js 와 player.js 의 표시 사이 글을 이어 붙이고 CSP 에 적을 sha256 을 여기서 잰다.
// 논리는 QuickJS 안에서 돌아 hash 를 잴 수 없다. 논리가 이 파일을 묶으므로 묶기 전에 만든다. 시각을 넣지 않고, 이미 같으면 쓰지 않는다.
// html.test.ts 가 이 파일이 두 원본과 같은지 본다(마인드맵의 viewer-source.js 와 같은 방법).
const pageScript = sfxPageScript(src.body, player.body);
const pageSource = `${[
  '// build.mjs 가 만든 파일이다. 손으로 고치지 않는다. src/synth.js 나 src/player.js 를 고친 뒤 node packages/plugin-sfx/build.mjs 로 다시 만든다.',
  '// HTML 파일(renderOutput 의 html)에 넣을 고정 스크립트와 CSP 에 적을 그 sha256(base64)이다. html.test.ts 가 두 원본과 같은지 본다.',
  `export const PAGE_SCRIPT = ${JSON.stringify(pageScript)};`,
  `export const PAGE_SCRIPT_SHA256 = '${createHash('sha256').update(pageScript, 'utf8').digest('base64')}';`,
].join('\n')}\n`;
const pagePath = path.join(here, 'src/page-script.js');
if (!fs.existsSync(pagePath) || fs.readFileSync(pagePath, 'utf8') !== pageSource) fs.writeFileSync(pagePath, pageSource);

await build({
  entryPoints: [path.join(here, 'src/logic.ts')],
  outfile: path.join(here, 'dist/logic.js'),
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
});

// 소리를 만드는 계산(src/synth.js)을 화면 파일의 같은 표시 사이에 넣는다. 화면은 다른 파일을 불러오지 못해(CSP) 같은 글을 안에 둔다
// (PNG 그림의 draw.js, 애니메이션의 motion.js 와 같은 방법). 그래서 화면에서 들은 소리, 저장한 WAV, 논리의 파형 그림이 같은 계산에서
// 나온다. logic.test.ts 가 둘이 같은지 본다. 화면 파일이 없거나 표시가 아직 없으면 조용히 건너뛰고, 이미 같으면 쓰지 않는다(화면을 고치는
// 중일 수 있다).
const uiPath = path.join(here, 'ui/index.html');
if (fs.existsSync(uiPath)) {
  const ui = fs.readFileSync(uiPath, 'utf8');
  const dst = cut(ui);
  // 화면 파일의 줄 끝(Windows 에서 받은 저장소는 CRLF)을 그대로 따른다. 섞이면 한 파일에 두 가지 줄 끝이 남는다
  const eol = ui.includes('\r\n') ? '\r\n' : '\n';
  if (dst && dst.body.replace(/\r\n/g, '\n') !== src.body) fs.writeFileSync(uiPath, dst.head + src.body.replace(/\n/g, eol) + dst.tail);
}
