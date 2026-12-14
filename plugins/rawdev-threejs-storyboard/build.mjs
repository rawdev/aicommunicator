// 논리를 QuickJS 에 넣을 파일 하나로 묶고 화면 파일을 만든다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(애니메이션의 build.mjs 와 같다).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeHtmlSource } from './screen/html.mjs';
import { buildPage } from './screen/page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// HTML 파일에 넣을 고정 스크립트와 그 sha256(screen/html.mjs). 논리가 이 파일을 묶으므로 먼저 만든다.
await writeHtmlSource(here);

await build({
  entryPoints: [path.join(here, 'src/logic.ts')],
  outfile: path.join(here, 'dist/logic.js'),
  // 묶음의 원본 경로 주석이 어느 폴더에서 불러도 같게 한다
  absWorkingDir: here,
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
});

// 사람의 화면(ui/index.html)을 파일 하나로 만든다(screen/page.mjs).
const page = await buildPage(here);
const uiPath = path.join(here, 'ui/index.html');
if (!fs.existsSync(uiPath) || fs.readFileSync(uiPath, 'utf8') !== page) fs.writeFileSync(uiPath, page);
