// 시험이 쓰는 3D 스토리보드. 논리를 빌드해 올린다(애니메이션의 load.ts 와 같다).
// node --test 는 시험 파일마다 따로 프로세스를 띄워 함께 돌리므로, 빌드 결과가 다를 때만 임시 파일을 거쳐 바꾼다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { runner } from '../../../tests/conformance/helpers.ts';

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(pluginDir, 'dist/logic.js');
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
const code = made.outputFiles[0].text;
if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== code) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, code);
  // Windows 는 다른 시험 파일이 그 파일을 읽거나 바꾸는 사이에 이름 바꾸기를 거절한다. 잠깐 뒤에 다시 하고, 그새 같은 결과가 놓였으면 그것을 쓴다
  for (let n = 0; ; n += 1) {
    try {
      fs.renameSync(tmp, out);
      break;
    } catch (e) {
      if (n >= 100) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      if (fs.existsSync(out) && fs.readFileSync(out, 'utf8') === code) { fs.rmSync(tmp, { force: true }); break; }
    }
  }
}
export const storyboard = runner.load(pluginDir);
