// 논리를 묶는 esbuild 설정. build.mjs 와 시험의 src/load.ts 가 같은 것을 써서 같은 바이트(같은 digest)가 나온다.
import path from 'node:path';

/** root 는 플러그인 폴더다. 묶음의 원본 경로 주석이 어느 폴더에서 불러도 같게 absWorkingDir 를 준다. */
export const LOGIC_BUILD = (root) => ({
  absWorkingDir: root,
  entryPoints: [path.join(root, 'src/logic.ts')],
  outfile: path.join(root, 'dist/logic.js'),
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
});
