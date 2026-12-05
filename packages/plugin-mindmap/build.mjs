// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(트리의 build.mjs 와 같다).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mmViewerScript } from './src/viewer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = (text, what, name) => {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  if (a < 0 || b < a) throw new Error(`${what} 에 ${name}:begin 과 ${name}:end 표시가 없다`);
  return { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};
const unix = (text) => text.replace(/\r\n/g, '\n');

// HTML 파일(renderOutput 의 html)에 넣을 고정 스크립트. layout.js 와 viewer.js 의 표시 사이 글을 이어 붙이고 CSP 에 적을 sha256 을 여기서 잰다.
// 논리는 QuickJS 안에서 돌아 hash 를 잴 수 없다. 논리가 이 파일을 묶으므로 묶기 전에 만든다. 시각을 넣지 않고, 이미 같으면 쓰지 않는다.
// viewer.test.ts 가 이 파일이 두 원본과 같은지 본다.
const region = (file, name) => cut(unix(fs.readFileSync(path.join(here, file), 'utf8')), file, name).body;
const viewerLayout = region('src/layout.js', 'layout');
const viewerRegion = region('src/viewer.js', 'viewer');
const viewerScript = mmViewerScript(viewerLayout, viewerRegion);
const viewerSource = `${[
  '// build.mjs 가 만든 파일이다. 손으로 고치지 않는다. src/layout.js 나 src/viewer.js 를 고친 뒤 node packages/plugin-mindmap/build.mjs 로 다시 만든다.',
  '// HTML 파일(renderOutput 의 html)에 넣을 고정 스크립트와 CSP 에 적을 그 sha256(base64)이다. viewer.test.ts 가 두 원본과 같은지 본다.',
  "import { mmViewerScript } from './viewer.js';",
  '',
  `export const VIEWER_LAYOUT = ${JSON.stringify(viewerLayout)};`,
  `export const VIEWER_REGION = ${JSON.stringify(viewerRegion)};`,
  'export const VIEWER_SCRIPT = mmViewerScript(VIEWER_LAYOUT, VIEWER_REGION);',
  `export const VIEWER_SCRIPT_SHA256 = '${createHash('sha256').update(viewerScript, 'utf8').digest('base64')}';`,
].join('\n')}\n`;
const viewerPath = path.join(here, 'src/viewer-source.js');
if (!fs.existsSync(viewerPath) || fs.readFileSync(viewerPath, 'utf8') !== viewerSource) fs.writeFileSync(viewerPath, viewerSource);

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

// 배치 계산(src/layout.js)과 재생 순서의 공통 모듈(@aic/plugin-sdk/sequence)을 화면 파일의 같은 표시 사이에 넣는다.
// 화면은 다른 파일을 불러오지 못해(CSP) 같은 글을 안에 둔다. 이미 같으면 쓰지 않는다.
// logic.test.ts 와 sequence.test.ts 가 둘이 같은지 본다.
const uiPath = path.join(here, 'ui/index.html');
const before = fs.readFileSync(uiPath, 'utf8');
let ui = before;
const sources = [
  ['layout', path.join(here, 'src/layout.js')],
  ['sequence', fileURLToPath(import.meta.resolve('@aic/plugin-sdk/sequence'))],
];
for (const [name, file] of sources) {
  const src = cut(unix(fs.readFileSync(file, 'utf8')), file, name);
  const dst = cut(ui, 'ui/index.html', name);
  if (unix(dst.body) !== src.body) ui = dst.head + src.body + dst.tail;
}
if (ui !== before) fs.writeFileSync(uiPath, ui);
