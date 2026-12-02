// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(SVG 그림의 build.mjs 와 같다).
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

// 어느 순간의 값을 구하는 계산(src/motion.js)을 화면 파일의 같은 표시 사이에 넣는다. 화면은 다른 파일을 불러오지 못해(CSP) 같은 글을
// 안에 둔다(마인드맵의 layout.js 와 같은 방법). 이미 같으면 쓰지 않는다. logic.test.ts 가 둘이 같은지 본다.
const cut = (text, what) => {
  const a = text.indexOf('// motion:begin');
  const b = text.indexOf('// motion:end');
  if (a < 0 || b < a) throw new Error(`${what} has no motion:begin and motion:end markers`);
  return { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const uiPath = path.join(here, 'ui/index.html');
if (fs.existsSync(uiPath)) {
  const ui = fs.readFileSync(uiPath, 'utf8');
  const src = cut(fs.readFileSync(path.join(here, 'src/motion.js'), 'utf8').replace(/\r\n/g, '\n'), 'src/motion.js');
  const dst = cut(ui, 'ui/index.html');
  if (dst.body.replace(/\r\n/g, '\n') !== src.body) fs.writeFileSync(uiPath, dst.head + src.body + dst.tail);
}
