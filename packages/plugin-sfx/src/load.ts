// 시험이 쓰는 효과음 플러그인. 논리를 빌드해 올린다(PNG 그림의 load.ts 와 같다). 묶는 설정은 build.mjs 와 같아야 한다(같은 dist).
// node --test 는 시험 파일마다 따로 프로세스를 띄워 함께 돌리므로, 빌드 결과가 다를 때만 임시 파일을 거쳐 바꾼다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { runner } from '../../../tests/conformance/helpers.ts';

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** synth.js 의 "// synth:begin" 부터 "// synth:end" 바로 앞까지. 줄 끝은 LF 로 맞춘다. */
export function synthBlock(text: string): string | null {
  const t = text.replace(/\r\n/g, '\n');
  const a = t.indexOf('// synth:begin');
  const b = t.indexOf('// synth:end');
  return a < 0 || b < a ? null : t.slice(a, b);
}
export const SYNTH_BLOCK = synthBlock(fs.readFileSync(path.join(pluginDir, 'src/synth.js'), 'utf8'))!;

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
  define: { __SFX_SYNTH__: JSON.stringify(SYNTH_BLOCK) },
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
    fs.rmSync(tmp, { force: true });
    if (fs.readFileSync(out, 'utf8') !== code) throw e;
  }
}
export const sfxPlugin = runner.load(pluginDir);
