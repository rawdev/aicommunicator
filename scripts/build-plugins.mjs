// packages/plugin-*/build.mjs 가 있는 플러그인 패키지를 모두 빌드한다(034 5절). 특별한 플러그인은 없다.
// pretest 와 check:screen 이 npm run build:plugin 으로 부른다. 하나라도 실패하면 멈춘다.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages');
const names = fs
  .readdirSync(packages, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith('plugin-') && fs.existsSync(path.join(packages, e.name, 'build.mjs')))
  .map((e) => e.name)
  // plugin-sdk 를 먼저 빌드한다. 다른 플러그인이 SDK 가 만든 파일(html-picture-source.js)을 묶기 때문이다
  .sort((a, b) => (a === 'plugin-sdk' ? -1 : b === 'plugin-sdk' ? 1 : a.localeCompare(b)));
// aic plugin pack 과 publish 처럼 플러그인 폴더에서 따로 돌린다. esbuild 가 묶음에 적는 원본 경로 주석이 실행 폴더를
// 기준으로 하므로, 같은 폴더에서 돌려야 사이트에 올린 묶음과 바이트가 같다(plugin-publish-status 가 견준다).
for (const name of names) {
  const dir = path.join(packages, name);
  execFileSync(process.execPath, ['build.mjs'], { cwd: dir, stdio: 'inherit' });
  console.log(`빌드함: ${name}`);
}
