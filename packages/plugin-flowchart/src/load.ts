// 시험이 쓰는 순서도 플러그인. 루트의 pretest 는 스토리만 빌드하므로 여기서 논리를 빌드해 올린다.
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
  try {
    fs.renameSync(tmp, out);
  } catch (e) {
    // 다른 시험 프로세스가 같은 파일을 읽는 중이면 Windows 에서 바꾸지 못한다. 그쪽이 같은 내용을 이미 썼으면 된다
    fs.rmSync(tmp, { force: true });
    if (fs.readFileSync(out, 'utf8') !== code) throw e;
  }
}
export const flowchart = runner.load(pluginDir);
