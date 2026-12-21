// 사람의 화면(ui/index.html)을 만든다. build.mjs 가 파일로 쓰고, 시험(src/screen.test.ts)이 같은 것을 만들어 규칙을 본다.
// 화면은 샌드박스 안에서 열려 다른 파일을 불러오지 못하므로(CSP) 모양과 화면 코드(screen/main.js 를 묶은 것)를 모두 안에 둔다.
// 바깥 라이브러리는 쓰지 않는다. AI 가 보인 곳을 읽는 코드는 @aic/plugin-sdk/show 를 그대로 묶는다.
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

/** 논리 파일은 화면에 들어가지 않는다. */
const guard = {
  name: 'guard',
  setup(b) {
    b.onResolve({ filter: /\/logic\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] }));
  },
};

/** root 는 플러그인 폴더다. 화면 파일의 글을 돌려준다. */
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
    plugins: [guard],
  });
  const pieces = {
    '<!--CREDITS-->': '<!--\n  Camera, an official AiCommunicator plugin (aic.camera). MIT License.\n-->',
    '/*STYLE*/': read('screen/style.css').trim(),
    '/*SCREEN*/': scriptSafe(outputFiles[0].text.trim(), 'screen/main.js'),
  };
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    if (mark === '/*STYLE*/' && /<\/style/i.test(text)) throw new Error(`${mark} would end its <style> block early`);
    page = page.replace(mark, () => text);
  }
  return page;
}
