// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(SVG 그림의 build.mjs 와 같다).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHtmlScript } from '@aic/plugin-sdk/html-script';
import { MO_SCRIPT_START } from './src/viewer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// HTML 쪽(renderOutput 의 html 과 renderPart 의 부분)에 넣을 고정 스크립트. SDK 의 보기 틀(html-page.js 의 htmlview)과 누르면 멈추기
// (viewer.js 의 pause)의 표시 사이 글을 잇고, 쪽의 움직이는 그림 부분을 모두 켜는 문장으로 끝낸다. CSP 에 적을 sha256 도 여기서 잰다.
// 논리는 QuickJS 안에서 돌아 hash 를 잴 수 없다. 논리가 이 파일을 묶으므로 묶기 전에 만든다. 시각을 넣지 않고, 이미 같으면 쓰지 않는다.
// html.test.ts 가 같은 목록으로 다시 만들어 이 파일과 같은지 본다(마인드맵의 viewer-source.js 와 같은 방법).
writeHtmlScript(path.join(here, 'src/html-source.js'), {
  parts: [
    { file: fileURLToPath(import.meta.resolve('@aic/plugin-sdk/html-page')), region: 'htmlview' },
    { file: path.join(here, 'src/viewer.js'), region: 'pause' },
  ],
  start: MO_SCRIPT_START,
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
