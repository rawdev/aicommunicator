// HTML 파일(renderOutput 의 html)에 넣을 고정 스크립트를 만든다. 논리는 QuickJS 안에서 돌아 CSP 에 적을 sha256 을 잴 수 없으므로, 논리를 묶기 전에
// 여기서 스크립트와 그 sha256 을 src/html-source.js 에 적어 둔다(애니메이션의 build.mjs 와 같은 방법). build.mjs 와 시험(src/load.ts)이 부른다.
// 시각을 넣지 않아 같은 소스면 같은 글이다.
import { makeHtmlScript } from '@aic/plugin-sdk/html-script';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 파일 하나를 온전히 쓴다. 이미 같으면 쓰지 않는다. node --test 는 시험 파일마다 따로 프로세스를 띄워 함께 돌리므로, 다른 프로세스가 반쯤 쓴 파일을 읽지 않게
 * 임시 파일을 거쳐 바꾼다.
 */
export function writeWhole(file, text) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  // Windows 는 다른 시험 파일이 그 파일을 읽거나 바꾸는 사이에 이름 바꾸기를 거절한다. 잠깐 뒤에 다시 하고, 그새 같은 결과가 놓였으면 그것을 쓴다
  for (let n = 0; ; n += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (n >= 100) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) { fs.rmSync(tmp, { force: true }); return; }
    }
  }
}

/** 보기(screen/viewer.js)를 Three.js 와 draw.js 와 함께 하나로 묶어 줄인 글. 모양을 만드는 코드와 논리는 들어갈 수 없다. */
async function viewerOf(root) {
  const { outputFiles } = await build({
    entryPoints: [path.join(root, 'screen/viewer.js')], absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser', legalComments: 'none', logLevel: 'warning', minify: true,
    plugins: [{ name: 'only', setup: (b) => b.onResolve({ filter: /shape\.(js|ts)$|logic\.ts$/ }, (a) => ({ errors: [{ text: `The HTML file must not include ${a.path}` }] })) }],
  });
  return outputFiles[0].text.trim();
}

/** root 는 플러그인 폴더다. src/html-source.js 를 쓴다. */
export async function writeHtmlSource(root) {
  const viewer = path.join(root, 'dist/viewer.js');
  writeWhole(viewer, `// viewer:begin\n${await viewerOf(root)}\n// viewer:end\n`);
  const { source } = makeHtmlScript({ parts: [{ file: viewer, region: 'viewer' }], start: '' });
  const licenses = fs.readFileSync(path.join(root, 'ui/THIRD_PARTY_LICENSES.txt'), 'utf8').replaceAll('\r\n', '\n').trim();
  if (/--|>/.test(licenses)) throw new Error('ui/THIRD_PARTY_LICENSES.txt holds text that would end an HTML comment');
  writeWhole(path.join(root, 'src/html-source.js'), `${source}/** 파일의 주석에 넣을 Three.js 의 저작권 표시와 허가 글 전체(ui/THIRD_PARTY_LICENSES.txt). */\nexport const HTML_LICENSES = ${JSON.stringify(licenses)};\n`);
}
