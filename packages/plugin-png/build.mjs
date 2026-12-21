// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. image-quad 의 구역 코드와 src/draw.js 도 함께 묶인다. 시각을 넣지 않아 같은 소스면 같은
// digest 가 나온다(애니메이션의 build.mjs 와 같다).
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

// 조각들을 SVG 로 그리는 코드(src/draw.js)를 화면 파일의 같은 표시 사이에 넣는다. 화면은 다른 파일을 불러오지 못해(CSP) 같은 글을
// 안에 둔다(애니메이션의 motion.js 와 같은 방법). 그래서 사람이 본 그림과 저장한 PNG 와 AI 가 본 그림이 같다. logic.test.ts 가 둘이
// 같은지 본다. 화면 파일이 없거나 표시가 아직 없으면 조용히 건너뛰고, 이미 같으면 쓰지 않는다(화면을 고치는 중일 수 있다).
// The mark pen (packages/mark-pen/src/mark-pen.js, the text between mark-pen:begin and mark-pen:end) goes into the
// screen file the same way. src/screen.test.ts checks that the two copies are the same. A source that is not there (a
// copy of this folder outside the repository) is skipped, and the screen file keeps the copy it has.
const cut = (text, name) => {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  return a < 0 || b < a ? null : { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const uiPath = path.join(here, 'ui/index.html');
const copies = [
  ['draw', path.join(here, 'src/draw.js')],
  ['mark-pen', path.join(here, '../mark-pen/src/mark-pen.js')],
];
for (const [name, file] of copies) {
  if (!fs.existsSync(uiPath)) break;
  if (!fs.existsSync(file)) continue;
  const src = cut(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), name);
  if (!src) throw new Error(`${file} has no ${name}:begin and ${name}:end lines`);
  const ui = fs.readFileSync(uiPath, 'utf8');
  const dst = cut(ui, name);
  // 화면 파일의 줄 끝(Windows 에서 받은 저장소는 CRLF)을 그대로 따른다. 섞이면 한 파일에 두 가지 줄 끝이 남는다
  const eol = ui.includes('\r\n') ? '\r\n' : '\n';
  if (dst && dst.body.replace(/\r\n/g, '\n') !== src.body) fs.writeFileSync(uiPath, dst.head + src.body.replace(/\n/g, eol) + dst.tail);
}
