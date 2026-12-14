// 시험이 쓰는 3D 스토리보드. 논리를 빌드해 올린다(애니메이션의 load.ts 와 같다).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { runner } from '../../../tests/conformance/helpers.ts';
import { writeHtmlSource, writeWhole } from '../screen/html.mjs';

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(pluginDir, 'dist/logic.js');
// 논리가 묶는 HTML 파일의 고정 스크립트를 먼저 만든다(build.mjs 와 같다)
await writeHtmlSource(pluginDir);
const made = await build({
  // 묶음의 원본 경로 주석이 build.mjs 와 aic plugin publish 처럼 플러그인 폴더를 기준으로 하게 한다(사이트의 묶음과 같은 바이트)
  absWorkingDir: pluginDir,
  entryPoints: [path.join(pluginDir, 'src/logic.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import'],
  legalComments: 'none',
  logLevel: 'warning',
  write: false,
});
writeWhole(out, made.outputFiles[0].text);
export const storyboard = runner.load(pluginDir);
