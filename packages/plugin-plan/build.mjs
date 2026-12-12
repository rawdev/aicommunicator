// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(스토리의 build.mjs 와 같다).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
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

// 움직이는 그림의 배치와 그리기(src/picture.js)와 재생 순서의 공통 모듈(@aic/plugin-sdk/sequence), AI 가 보인 곳의 공통 모듈(@aic/plugin-sdk/show),
// 링크 칸의 공통 모듈(@aic/plugin-sdk/links)을 화면 파일의 같은 표시 사이에 넣는다(032 39절, 마인드맵의 build.mjs 와 같다). 화면은 다른 파일을 불러오지 못해(CSP) 같은 글을 안에 둔다.
// 이미 같으면 쓰지 않는다. sequence.test.ts 와 SDK 의 show.test.ts, links.test.ts 가 둘이 같은지 본다.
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
  ['picture', path.join(here, 'src/picture.js')],
  ['sequence', fileURLToPath(import.meta.resolve('@aic/plugin-sdk/sequence'))],
  ['show', fileURLToPath(import.meta.resolve('@aic/plugin-sdk/show'))],
  ['links', fileURLToPath(import.meta.resolve('@aic/plugin-sdk/links'))],
];
for (const [name, file] of sources) {
  const src = cut(unix(fs.readFileSync(file, 'utf8')), file, name);
  const dst = cut(ui, 'ui/index.html', name);
  if (unix(dst.body) !== src.body) ui = dst.head + src.body + dst.tail;
}
if (ui !== before) fs.writeFileSync(uiPath, ui);
