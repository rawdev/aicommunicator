// 사람의 화면(ui/index.html)과 그 라이선스 글(ui/THIRD_PARTY_LICENSES.txt)을 만든다. build.mjs 가 파일로 쓰고, 시험(src/screen.test.ts)이 같은
// 것을 만들어 규칙을 본다. 화면은 샌드박스 안에서 열려 다른 파일을 불러오지 못하므로(CSP) 필요한 것을 모두 안에 둔다:
// KaTeX(글꼴은 woff2 만 data: 주소로), Mermaid 의 작은 버전(@mermaid-js/tiny), markdown-it 과 화면 코드(screen/main.js 를 묶은 것)다.
// 코드의 색은 코드 보기 플러그인(packages/plugin-code-viewer/ui/index.html)의 문법표를 그대로 잘라 쓴다(draft_plugin_markdown.md 4.1절).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/** 코드 보기의 화면에서 색칠 부분을 자르는 표시. 없으면 빌드가 멈춘다(코드 보기를 고쳤으면 여기도 맞춘다). */
export const COLOR_FROM = 'const R = {';
export const COLOR_TO = '\nfunction drawCode(';

/** 코드 보기의 문법표를 모듈 글로. grammars, languageId, tokenClass 를 낸다. */
export function colorModule(root) {
  const file = path.join(root, '../plugin-code-viewer/ui/index.html');
  const html = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const a = html.indexOf(COLOR_FROM);
  const b = html.indexOf(COLOR_TO, a);
  if (a < 0 || b < 0) throw new Error(`${file} no longer has the color code between "${COLOR_FROM}" and "${COLOR_TO.trim()}". Update COLOR_FROM and COLOR_TO in screen/page.mjs`);
  // 코드 보기의 말 바꾸기(t.plain)는 이 화면에 없다. 그 함수는 쓰지 않지만 빈 이름을 남기지 않는다
  const body = html.slice(a, b).replace('t.plain', "'Plain text'");
  return `${body}\nexport { grammars, languageId, tokenClass };\n`;
}

/** <script> 안에 넣을 글. 스크립트를 일찍 끝내거나 HTML 주석으로 읽힐 글자를 JS 에서 같은 뜻의 글자로 바꾸고 문법을 확인한다. */
export function scriptSafe(js, name) {
  const out = js.replace(/<\/script/gi, '<\\/script').replace(/<script/gi, '\\x3cscript').replace(/<!--/g, '<\\!--');
  try {
    new vm.Script(out, { filename: name });
  } catch (e) {
    throw new Error(`${name} cannot be put into a <script> block safely: ${e.message}`);
  }
  if (/<\/script|<script|<!--/i.test(out)) throw new Error(`${name} still has text that would end its <script> block early`);
  return out;
}

/** KaTeX 의 CSS. 글꼴은 woff2 만 data: 주소로 넣고 woff 와 ttf 는 뺀다(브라우저는 모두 woff2 를 읽는다). */
export function katexCss(root) {
  const dir = path.join(root, 'node_modules/katex/dist');
  const fallback = path.join(root, '../../node_modules/katex/dist');
  const base = fs.existsSync(dir) ? dir : fallback;
  const css = fs.readFileSync(path.join(base, 'katex.min.css'), 'utf8');
  let fonts = 0;
  const out = css.replace(/src:url\(fonts\/([\w-]+)\.woff2\) format\("woff2"\)(?:,url\(fonts\/[\w-]+\.woff\) format\("woff"\))?(?:,url\(fonts\/[\w-]+\.ttf\) format\("truetype"\))?/g, (m, name) => {
    fonts += 1;
    const data = fs.readFileSync(path.join(base, 'fonts', `${name}.woff2`)).toString('base64');
    return `src:url(data:font/woff2;base64,${data}) format("woff2")`;
  });
  if (fonts < 10 || /url\(fonts\//.test(out)) throw new Error('katex.min.css changed: some fonts are not put in as data: addresses');
  if (/<\/style/i.test(out)) throw new Error('katex.min.css would end its <style> block early');
  return out;
}

/** 패키지 폴더. 워크스페이스에서는 루트의 node_modules 에 있다. */
function pkgDir(root, name) {
  for (const base of [path.join(root, 'node_modules'), path.join(root, '../../node_modules')]) {
    const dir = path.join(base, name);
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  throw new Error(`${name} is not installed. Run npm install in the repository root`);
}

/** 화면에 넣는 라이브러리. 라이선스 글은 THIRD_PARTY_LICENSES.txt 에 모두 담는다. */
const LIBRARIES = [
  { name: '@mermaid-js/tiny', what: 'Mermaid (the tiny build), draws the ```mermaid diagrams', files: ['LICENSE', 'THIRD_PARTY_NOTICES'] },
  { name: 'katex', what: 'KaTeX, draws the math, with its fonts', files: ['LICENSE'] },
  { name: 'markdown-it', what: 'markdown-it, reads the Markdown', files: ['LICENSE'] },
  { name: 'linkify-it', what: 'linkify-it, used by markdown-it', files: ['LICENSE'] },
  { name: 'mdurl', what: 'mdurl, used by markdown-it', files: ['LICENSE'] },
  { name: 'uc.micro', what: 'uc.micro, used by markdown-it', files: ['LICENSE.txt'] },
  { name: 'punycode.js', what: 'punycode.js, used by markdown-it', files: ['LICENSE-MIT.txt'] },
  { name: 'entities', what: 'entities, used by markdown-it', files: ['LICENSE'] },
];

/** ui/THIRD_PARTY_LICENSES.txt 의 글. Mermaid 파일이 안에 지닌 "Bundled license information" 도 옮긴다. */
export function licensesText(root, mermaidJs) {
  const parts = [
    'Third-party software in index.html of the Markdown plugin (aic.markdown)',
    '',
    'The Markdown plugin itself is under the MIT License (LICENSE in the plugin folder).',
    'index.html contains the following packages from npm, each under the license that follows it.',
  ];
  for (const lib of LIBRARIES) {
    const dir = pkgDir(root, lib.name);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    parts.push('', '='.repeat(78), `${lib.name} ${pkg.version} (${pkg.license}): ${lib.what}`, '='.repeat(78));
    for (const f of lib.files) parts.push('', fs.readFileSync(path.join(dir, f), 'utf8').replaceAll('\r\n', '\n').trim());
  }
  const at = mermaidJs.indexOf('Bundled license information:');
  const end = mermaidJs.indexOf('*/', at);
  if (at < 0 || end < 0) throw new Error('mermaid.tiny.js has no "Bundled license information" comment');
  parts.push('', '='.repeat(78), 'Packages inside mermaid.tiny.js, as listed in that file', '='.repeat(78), '', mermaidJs.slice(at, end).trim());
  return `${parts.join('\n')}\n`;
}

/** 코드 보기의 문법표를 'code-colors' 라는 이름으로 묶음에 넣는다. 논리 파일은 화면에 들어가지 않는다. */
const shared = (root) => ({
  name: 'shared',
  setup(b) {
    b.onResolve({ filter: /^code-colors$/ }, () => ({ path: 'code-colors', namespace: 'shared' }));
    b.onLoad({ filter: /.*/, namespace: 'shared' }, () => ({ contents: colorModule(root), loader: 'js' }));
    b.onResolve({ filter: /\/logic\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] }));
  },
});

/** root 는 플러그인 폴더다. { page, licenses } 를 돌려준다. */
export async function buildPage(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const { outputFiles } = await build({
    entryPoints: [path.join(root, 'screen/main.js')],
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'warning',
    loader: { '.css': 'text' },
    plugins: [shared(root)],
  });
  const mermaidDir = pkgDir(root, '@mermaid-js/tiny');
  const mermaidJs = fs.readFileSync(path.join(mermaidDir, 'dist/mermaid.tiny.js'), 'utf8');
  const katexJs = fs.readFileSync(path.join(pkgDir(root, 'katex'), 'dist/katex.min.js'), 'utf8');
  const version = (name) => JSON.parse(fs.readFileSync(path.join(pkgDir(root, name), 'package.json'), 'utf8')).version;
  const credits = [
    '<!--',
    '  Markdown, an official AiCommunicator plugin (aic.markdown). MIT License.',
    `  This file contains Mermaid ${version('@mermaid-js/tiny')} (npm package "@mermaid-js/tiny"), KaTeX ${version('katex')} with its fonts,`,
    `  and markdown-it ${version('markdown-it')} with the packages it uses. Their licenses are in THIRD_PARTY_LICENSES.txt next to this file.`,
    '-->',
  ].join('\n');
  const pieces = {
    '<!--CREDITS-->': credits,
    '/*KATEX_CSS*/': katexCss(root),
    '/*STYLE*/': `${read('screen/doc.css').trim()}\n${read('screen/style.css').trim()}`,
    '/*KATEX*/': scriptSafe(katexJs.trim(), 'katex.min.js'),
    '/*MERMAID*/': scriptSafe(mermaidJs.trim(), 'mermaid.tiny.js'),
    '/*SCREEN*/': scriptSafe(outputFiles[0].text.trim(), 'screen/main.js'),
  };
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    if (mark.startsWith('/*') && mark !== '/*KATEX*/' && mark !== '/*MERMAID*/' && mark !== '/*SCREEN*/' && /<\/style/i.test(text)) throw new Error(`${mark} would end its <style> block early`);
    page = page.replace(mark, () => text);
  }
  return { page, licenses: licensesText(root, mermaidJs) };
}
