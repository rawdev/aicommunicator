// packages/plugin-*/build.mjs 가 있는 플러그인 패키지를 모두 빌드한다(034 5절). 특별한 플러그인은 없다.
// pretest 와 check:screen 이 npm run build:plugin 으로 부른다. 하나라도 실패하면 멈춘다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages');
const names = fs
  .readdirSync(packages, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith('plugin-') && fs.existsSync(path.join(packages, e.name, 'build.mjs')))
  .map((e) => e.name)
  .sort();
for (const name of names) {
  await import(pathToFileURL(path.join(packages, name, 'build.mjs')).href);
  console.log(`빌드함: ${name}`);
}
