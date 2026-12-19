// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. image-quad 의 조각 코드도 함께 묶인다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(HTML 디자인의 build.mjs 와 같다).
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

// The mark pen (packages/mark-pen/src/mark-pen.js) is copied into the screen file between the lines mark-pen:begin and
// mark-pen:end, because the screen cannot load other files (CSP). src/screen.test.ts checks that the two copies are the
// same. A missing source (a copy of this folder outside the repository) or a screen file without the lines is skipped,
// and nothing is written when the copy is already the same.
const cut = (text, name) => {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  return a < 0 || b < a ? null : { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const uiPath = path.join(here, 'ui/index.html');
const penPath = path.join(here, '../mark-pen/src/mark-pen.js');
if (fs.existsSync(uiPath) && fs.existsSync(penPath)) {
  const src = cut(fs.readFileSync(penPath, 'utf8').replace(/\r\n/g, '\n'), 'mark-pen');
  if (!src) throw new Error(`${penPath} has no mark-pen:begin and mark-pen:end lines`);
  const ui = fs.readFileSync(uiPath, 'utf8');
  const dst = cut(ui, 'mark-pen');
  // keep the line ends of the screen file (CRLF in a repository checked out on Windows)
  const eol = ui.includes('\r\n') ? '\r\n' : '\n';
  if (dst && dst.body.replace(/\r\n/g, '\n') !== src.body) fs.writeFileSync(uiPath, dst.head + src.body.replace(/\n/g, eol) + dst.tail);
}
