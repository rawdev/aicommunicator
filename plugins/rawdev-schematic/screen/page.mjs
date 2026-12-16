// 사람의 화면(ui/index.html)의 글을 만든다. build.mjs 가 파일로 쓰고, 시험(src/screen.test.ts, src/layout.test.ts)이 같은 것을 만들어 규칙을 본다.
// 화면은 샌드박스 안에서 열려 다른 파일을 불러오지 못하므로(CSP) 필요한 것을 모두 안에 둔다.
// 기호, 배치, 그리기(src/symbols.js, layout.js, draw.js)는 논리와 같은 글을 "이름:begin" 과 "이름:end" 표시째로 첫 스크립트에 넣는다(순서도 플러그인과 같은 방법).
// 화면 코드(screen/main.js)가 그 파일을 부르는 곳은 첫 스크립트의 이름을 쓰게 바꾼다. 그 밖의 src/*.ts(연결 검사, 내보내기)는 그대로 묶는다.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

/** 화면에 넣는 공통 파일. 차례는 쓰는 차례다(layout 과 draw 가 symbols 를 쓴다) */
export const SHARED = ['symbols', 'layout', 'draw'];

/** 파일에서 표시 사이(표시 줄 포함)를 잘라 낸다. */
export function cut(text, name) {
  const a = text.indexOf(`// ${name}:begin`);
  const b = text.indexOf(`// ${name}:end`);
  if (a < 0 || b < a) throw new Error(`src/${name}.js must have the markers ${name}:begin and ${name}:end`);
  return text.slice(a, b + `// ${name}:end`.length);
}
/** 파일 끝의 export { ... } 에 적힌 이름들 */
function exported(text, name) {
  const m = /\nexport \{([^}]*)\};?\s*$/.exec(text);
  if (!m) throw new Error(`src/${name}.js must end with one export { ... }`);
  return m[1].split(',').map((s) => s.trim()).filter(Boolean);
}

/** root 는 플러그인 폴더다. */
export async function buildPage(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const sources = Object.fromEntries(SHARED.map((name) => [name, read(`src/${name}.js`)]));
  const names = Object.fromEntries(SHARED.map((name) => [name, exported(sources[name], name)]));
  /** 공통 파일을 부르면 첫 스크립트의 이름을 쓴다. 논리만 쓰는 파일은 화면에 들어가지 않는다 */
  const shared = {
    name: 'shared',
    setup(b) {
      b.onResolve({ filter: /\/(symbols|layout|draw)\.js$/ }, (a) => ({ path: /(\w+)\.js$/.exec(a.path)[1], namespace: 'shared' }));
      b.onLoad({ filter: /.*/, namespace: 'shared' }, (a) => ({ contents: `module.exports = { ${names[a.path].join(', ')} };`, loader: 'js' }));
      b.onResolve({ filter: /\/(logic|ops|render)\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] }));
    },
  };
  const { outputFiles } = await build({
    entryPoints: [path.join(root, 'screen/main.js')], absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser', charset: 'utf8', legalComments: 'none', logLevel: 'warning', plugins: [shared],
  });
  const pieces = {
    '<!--CREDITS-->': '<!-- Circuit Diagram, a personal plugin by rawdev. MIT License. -->',
    '/*STYLE*/': read('screen/style.css').trim(),
    '/*SHARED*/': SHARED.map((name) => cut(sources[name], name)).join('\n'),
    '/*SCREEN*/': outputFiles[0].text.trim(),
  };
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    // 스크립트 안에 이 글자들이 있으면 브라우저가 그곳에서 스크립트를 끝내거나 다르게 읽는다. 스타일 안의 </style 도 같다
    const early = mark === '/*STYLE*/' ? /<\/style|<!--/i : /<\/script|<!--/i;
    if (mark !== '<!--CREDITS-->' && early.test(text)) throw new Error(`${mark} holds text that would end its block early`);
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    page = page.replace(mark, () => text);
  }
  return page;
}
