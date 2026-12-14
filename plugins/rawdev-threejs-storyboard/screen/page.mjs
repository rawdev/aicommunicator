// 사람의 화면(ui/index.html)의 글을 만든다. build.mjs 가 파일로 쓰고, 시험(src/screen.test.ts)이 같은 것을 만들어 규칙을 본다.
// 화면은 샌드박스 안에서 열려 다른 파일을 불러오지 못하므로(CSP) 필요한 것을 모두 안에 둔다:
// 줄인 Three.js 의 부분(screen/three.js), src/draw.js 의 표시 사이의 글 그대로, 나머지 화면 코드(screen/main.js)의 차례다.
// 사람의 화면과 AI 의 그림은 같은 draw.js 로 계산한다. 모양을 만드는 코드(src/shape.js)는 논리에만 있고 화면에는 넣지 않는다.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

/** 이미 화면에 넣은 것(Three.js 는 T3, draw.js 는 TD)을 다시 넣지 않고 그 이름을 쓰게 한다. */
const shared = {
  name: 'shared',
  setup(b) {
    b.onResolve({ filter: /(^|\/)(three|draw)\.js$/ }, (a) => ({ path: path.basename(a.path), namespace: 'shared' }));
    b.onLoad({ filter: /.*/, namespace: 'shared' }, (a) => ({ contents: a.path === 'three.js' ? 'module.exports = T3;' : 'module.exports = { TD };', loader: 'js' }));
    b.onResolve({ filter: /shape\.(js|ts)$|logic\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] }));
  },
};

/** root 는 플러그인 폴더다. */
export async function buildPage(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const bundle = async (entry, options) => {
    const { outputFiles } = await build({
      entryPoints: [path.join(root, entry)], absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser', charset: 'utf8', legalComments: 'none', logLevel: 'warning', ...options,
    });
    return outputFiles[0].text.trim();
  };
  const three = JSON.parse(read('node_modules/three/package.json'));
  const licenses = read('ui/THIRD_PARTY_LICENSES.txt');
  const copyright = /Copyright © [^\n]*three\.js authors/.exec(licenses)?.[0];
  if (!copyright || !licenses.includes(three.version)) throw new Error(`ui/THIRD_PARTY_LICENSES.txt does not hold the copyright line of three.js ${three.version}`);
  const credits = [
    '<!--',
    '  three.js storyboard, MIT License.',
    `  This file contains parts of Three.js ${three.version} (npm package "three"). ${copyright}. MIT License.`,
    '  The full license text is in THIRD_PARTY_LICENSES.txt next to this file.',
    '-->',
  ].join('\n');
  const draw = read('src/draw.js');
  const pieces = {
    '<!--CREDITS-->': credits,
    '/*STYLE*/': read('screen/style.css').trim(),
    '/*THREE*/': await bundle('screen/three.js', { globalName: 'T3', minify: true }),
    '/*SCREEN*/': `${draw.slice(draw.indexOf('// draw:begin'), draw.indexOf('// draw:end') + '// draw:end'.length)}\n${await bundle('screen/main.js', { plugins: [shared] })}`,
  };
  // 화면이 만드는 HTML 파일의 글(src/html.ts)에는 script 와 주석의 태그가 든다. 스크립트 안에서 같은 글자를 뜻하는 다른 글로 적는다
  pieces['/*SCREEN*/'] = pieces['/*SCREEN*/'].replaceAll('<!--', '<\\!--').replaceAll('<script', '\\x3cscript').replace(/<\/(script|style)/gi, '<\\/$1');
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    // 스크립트 안에 이 글자들이 있으면 브라우저가 그곳에서 스크립트를 끝내거나 다르게 읽는다
    if (mark !== '<!--CREDITS-->' && /<\/(script|style)|<!--/i.test(text)) throw new Error(`${mark} holds text that would end its block early`);
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    page = page.replace(mark, () => text);
  }
  return page;
}
