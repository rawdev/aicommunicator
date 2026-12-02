// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. src/synth.js 도 함께 묶인다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다
// (PNG 그림의 build.mjs 와 같다). HTML 출력은 화면과 같은 계산 글을 페이지에 담으므로, synth.js 의 "// synth:begin" 부터
// "// synth:end" 바로 앞까지를 글로 __SFX_SYNTH__ 에 넣는다(esbuild define). src/load.ts 가 시험에서 같은 설정으로 묶는다.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = (text) => {
  const a = text.indexOf('// synth:begin');
  const b = text.indexOf('// synth:end');
  return a < 0 || b < a ? null : { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const src = cut(fs.readFileSync(path.join(here, 'src/synth.js'), 'utf8').replace(/\r\n/g, '\n'));
if (!src) throw new Error('src/synth.js 에 synth:begin 과 synth:end 표시가 없다');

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
  define: { __SFX_SYNTH__: JSON.stringify(src.body) },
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
