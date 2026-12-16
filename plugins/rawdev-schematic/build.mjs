// 논리를 QuickJS 에 넣을 파일 하나로 묶고 화면 파일을 만든다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage } from './screen/page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// src/load.ts 와 같은 설정이다
await build({
  entryPoints: [path.join(here, 'src/logic.ts')],
  outfile: path.join(here, 'dist/logic.js'),
  // 묶음의 원본 경로 주석이 어느 폴더에서 불러도 같게 한다
  absWorkingDir: here,
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
});

// 사람의 화면(ui/index.html)을 파일 하나로 만든다(screen/page.mjs). 기호, 배치, 그리기는 논리와 같은 글이 들어간다.
const page = await buildPage(here);
const uiPath = path.join(here, 'ui/index.html');
if (!fs.existsSync(uiPath) || fs.readFileSync(uiPath, 'utf8') !== page) fs.writeFileSync(uiPath, page);
