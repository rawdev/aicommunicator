// 사람의 화면(ui/index.html)과 그 라이선스 글(ui/THIRD_PARTY_LICENSES.txt)을 만든다. build.mjs 가 파일로 쓰고, 시험(src/screen.test.ts)이 같은
// 것을 만들어 규칙을 본다. 화면은 샌드박스 안에서 열려 다른 파일을 불러오지 못하므로(CSP) 필요한 것을 모두 안에 둔다:
// KaTeX(글꼴은 woff2 만 data: 주소로), 너비 400 노트의 글꼴(fonts/pretendard)과 화면 코드(screen/main.js 를 묶은 것)다. 화면 코드는 다른 패키지의 파일을 그대로 묶어 쓴다:
// 차트 계산(packages/plugin-table/src/chart.js), 펜(packages/mark-pen/src/mark-pen.js), 혼자 열리는 HTML(packages/plugin-sdk/src/html-page.js).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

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

/** 패키지 폴더. 워크스페이스에서는 루트의 node_modules 에 있다. */
function pkgDir(root, name) {
  for (const base of [path.join(root, 'node_modules'), path.join(root, '../../node_modules')]) {
    const dir = path.join(base, name);
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  throw new Error(`${name} is not installed. Run npm install in the repository root`);
}

/** KaTeX 의 CSS. 글꼴은 woff2 만 data: 주소로 넣고 woff 와 ttf 는 뺀다(브라우저는 모두 woff2 를 읽는다). */
export function katexCss(root) {
  const base = path.join(pkgDir(root, 'katex'), 'dist');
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

const PRETENDARD = 'fonts/pretendard';
/** fonts/pretendard 의 버전. SOURCE.txt 의 첫 줄에 적혀 있다. */
const pretendardVersion = (root) => /^Pretendard (\S+),/.exec(fs.readFileSync(path.join(root, PRETENDARD, 'SOURCE.txt'), 'utf8'))[1];

/**
 * #note-font 칸의 JSON. 조각을 굵기마다 번호 차례로 data: 주소로 담는다(screen/font.js 가 읽는다). 비공개
 * 검사(scripts/private-rules.mjs)는 data: 주소 안의 글자를 보지 않는다. 앞머리 없이 담으면 우연히 나온 글자가 걸린다. 라이선스의 저작권 표시(credit)는 저장 파일에
 * 조각과 함께 들어간다. 글꼴 이름 Pretendard 는 고친 글꼴에 쓸 수 없으므로 조각은 npm 의 것을 그대로 넣는다.
 */
export function noteFontJson(root) {
  const dir = path.join(root, PRETENDARD);
  const ranges = JSON.parse(fs.readFileSync(path.join(dir, 'ranges.json'), 'utf8'));
  const slices = {};
  for (const [weight, name] of [[400, 'Regular'], [700, 'Bold']]) slices[weight] = ranges.map((_, i) => `data:font/woff2;base64,${fs.readFileSync(path.join(dir, `Pretendard-${name}.subset.${i}.woff2`)).toString('base64')}`);
  const out = JSON.stringify({ credit: `Pretendard ${pretendardVersion(root)}, Copyright (c) 2021 Kil Hyung-jin, SIL Open Font License 1.1`, ranges, slices });
  if (/[<]/.test(out)) throw new Error('The font data would end its <script> block early');
  return out;
}

/** ui/THIRD_PARTY_LICENSES.txt 의 글. */
export function licensesText(root) {
  const dir = pkgDir(root, 'katex');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return [
    'Third-party software in index.html of the Note plugin (aic.note)',
    '',
    'The Note plugin itself is under the MIT License (LICENSE in the plugin folder).',
    'index.html contains the following packages from npm, each under the license that follows it.',
    '',
    '='.repeat(78),
    `katex ${pkg.version} (${pkg.license}): KaTeX, draws the math, with its fonts`,
    '='.repeat(78),
    '',
    fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').replaceAll('\r\n', '\n').trim(),
    '',
    '='.repeat(78),
    `pretendard ${pretendardVersion(root)} (OFL-1.1): the font of notes 400 px wide, Regular and Bold, unchanged`,
    '='.repeat(78),
    '',
    fs.readFileSync(path.join(root, PRETENDARD, 'LICENSE.txt'), 'utf8').replaceAll('\r\n', '\n').trim(),
    '',
  ].join('\n');
}

/** 논리 파일은 화면에 들어가지 않는다. */
const guard = {
  name: 'guard',
  setup(b) {
    b.onResolve({ filter: /\/logic\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] }));
  },
};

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
    plugins: [guard],
  });
  const katexJs = fs.readFileSync(path.join(pkgDir(root, 'katex'), 'dist/katex.min.js'), 'utf8');
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir(root, 'katex'), 'package.json'), 'utf8')).version;
  const credits = [
    '<!--',
    '  Note, an official AiCommunicator plugin (aic.note). MIT License.',
    `  This file contains KaTeX ${version} with its fonts, and the font Pretendard ${pretendardVersion(root)}.`,
    '  Their licenses are in THIRD_PARTY_LICENSES.txt next to this file.',
    '-->',
  ].join('\n');
  const pieces = {
    '<!--CREDITS-->': credits,
    '/*KATEX_CSS*/': katexCss(root),
    '/*STYLE*/': `${read('screen/note.css').trim()}\n${read('screen/style.css').trim()}`,
    '/*KATEX*/': scriptSafe(katexJs.trim(), 'katex.min.js'),
    '/*SCREEN*/': scriptSafe(outputFiles[0].text.trim(), 'screen/main.js'),
    '/*NOTE_FONT*/': noteFontJson(root),
  };
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    if ((mark === '/*KATEX_CSS*/' || mark === '/*STYLE*/') && /<\/style/i.test(text)) throw new Error(`${mark} would end its <style> block early`);
    page = page.replace(mark, () => text);
  }
  return { page, licenses: licensesText(root) };
}
