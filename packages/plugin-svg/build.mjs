// 논리를 QuickJS 에 넣을 파일 하나로 묶는다. image-quad 의 조각 코드도 함께 묶인다. 시각을 넣지 않아 같은 소스면 같은 digest 가 나온다(HTML 디자인의 build.mjs 와 같다).
import { build } from 'esbuild';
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
