// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(스토리의 build.mjs 와 같다).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHtmlScript } from '@aic/plugin-sdk/html-script';
import { DECK_SCRIPT_START } from './src/deck-runtime.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// 다른 화면을 넣은 발표 자료(html-slides.md 22절)의 고정 스크립트. deck-runtime.js 의 guard 표시 사이 글(부분을 지키는 함수) 뒤에 이동
// 스크립트(DECK_RUNTIME)를 글자 그대로 잇는다. 코어가 쪽의 script 로 받아 CSP 에 그 sha256 을 적는다. 논리는 QuickJS 안에서 돌아 hash 를 잴
// 수 없으므로 여기서 재어 src/deck-source.js 에 적는다. 논리가 그 파일을 묶으므로 묶기 전에 만든다. 이미 같으면 쓰지 않는다.
// screens.test.ts 가 같은 목록으로 다시 만들어 이 파일과 같은지 본다(마인드맵의 viewer-source.js 와 같은 방법).
writeHtmlScript(path.join(here, 'src/deck-source.js'), {
  parts: [{ file: path.join(here, 'src/deck-runtime.js'), region: 'guard' }],
  start: DECK_SCRIPT_START,
});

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

// AI 가 보인 곳의 공통 모듈(@aic/plugin-sdk/show)을 화면 파일의 같은 표시 사이에 넣는다(트리의 build.mjs 와 같다). 화면은 다른 파일을
// 불러오지 못해(CSP) 같은 글을 안에 둔다. 이미 같으면 쓰지 않는다. SDK 의 show.test.ts 가 둘이 같은지 본다.
const cut = (text, what, name) => {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  if (a < 0 || b < a) throw new Error(`${what} 에 ${name}:begin 과 ${name}:end 표시가 없다`);
  return { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const unix = (text) => text.replace(/\r\n/g, '\n');
const uiPath = path.join(here, 'ui/index.html');
const before = fs.readFileSync(uiPath, 'utf8');
let ui = before;
const sources = [
  ['show', fileURLToPath(import.meta.resolve('@aic/plugin-sdk/show'))],
];
for (const [name, file] of sources) {
  const src = cut(unix(fs.readFileSync(file, 'utf8')), file, name);
  const dst = cut(ui, 'ui/index.html', name);
  if (unix(dst.body) !== src.body) ui = dst.head + src.body + dst.tail;
}
if (ui !== before) fs.writeFileSync(uiPath, ui);
