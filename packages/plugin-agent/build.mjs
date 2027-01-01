import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 플러그인 화면은 다른 파일을 요청할 수 없어 한 HTML 안에 모은다.
const root = path.dirname(fileURLToPath(import.meta.url));
const bundle = async (name, platform) =>
  (
    await build({
      absWorkingDir: root,
      entryPoints: ['src/' + name + '.ts'],
      platform,
      bundle: true,
      format: 'iife',
      target: 'es2022',
      mainFields: ['module', 'main'],
      conditions: ['import'],
      legalComments: 'none',
      write: false,
      charset: 'utf8',
      logLevel: 'warning',
    })
  ).outputFiles[0].text;
function put(file, text) {
  const dest = path.join(root, file);
  if (fs.existsSync(dest) && fs.readFileSync(dest, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== text) throw e;
  }
}
const css = fs.readFileSync(path.join(root, 'src/screen.css'), 'utf8').replace(/\r\n/g, '\n');
const robots = fs.readFileSync(path.join(root, 'src/robots.svg'), 'utf8').replace(/\r\n/g, '\n');
put('dist/logic.js', await bundle('logic', 'neutral'));
put(
  'ui/index.html',
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI Agents</title>
<style>
${css}</style>
</head>
<body>
${robots}
<main id="stage"></main>
<div id="banner" role="status" hidden></div>
<script>
${await bundle('screen', 'browser')}</script>
</body>
</html>
`,
);
