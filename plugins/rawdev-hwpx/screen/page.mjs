// Makes the text of the screen (ui/index.html). build.mjs writes it, and src/screen.test.ts makes the same text to check it.
// The screen runs in a sandbox and cannot load other files (CSP), so everything it needs is inside: the screen code
// (screen/main.js) with the HWPX reader, writer and checker (src/hwpx) and fflate.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

/** Only the logic needs these. The screen must not hold them. */
const only = {
  name: 'only',
  setup(b) { b.onResolve({ filter: /(^|\/)(logic|ops|records|project|pick|values|text|source)\.ts$/ }, (a) => ({ errors: [{ text: `The screen must not include ${a.path}` }] })); },
};

/** root is the plugin folder. */
export async function buildPage(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const { outputFiles } = await build({ entryPoints: [path.join(root, 'screen/main.js')], absWorkingDir: root, bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser', charset: 'utf8', legalComments: 'none', logLevel: 'warning', minify: true, plugins: [only] });
  const script = outputFiles[0].text.trim();
  const licenses = read('ui/THIRD_PARTY_LICENSES.txt');
  const { version } = JSON.parse(read('node_modules/fflate/package.json'));
  const copyright = new RegExp(`^fflate ${version.replaceAll('.', '\\.')} [^\\n]*\\n\\n[\\s\\S]*?^(Copyright [^\\n]*)`, 'm').exec(licenses)?.[1];
  if (!copyright) throw new Error(`ui/THIRD_PARTY_LICENSES.txt does not hold the copyright line of fflate ${version}`);
  const credits = ['<!--', '  HWPX document, a personal AIC plugin by rawdev. MIT License.', '  Not made by or connected with Hancom Inc. Hangul, Hancom, HWP and HWPX are trademarks of Hancom Inc.', '  This file contains a part of this library, under the MIT License:', `  fflate ${version}. ${copyright}`, '  The full license text is in THIRD_PARTY_LICENSES.txt next to this file.', '-->'].join('\n');
  const pieces = { '<!--CREDITS-->': credits, '/*STYLE*/': read('screen/style.css').trim(), '/*SCREEN*/': script };
  let page = read('screen/page.html');
  for (const [mark, text] of Object.entries(pieces)) {
    // these letters inside a script would end it early or change how the browser reads it
    if (mark !== '<!--CREDITS-->' && /<\/(script|style)|<!--/i.test(text)) throw new Error(`${mark} holds text that would end its block early`);
    if (page.split(mark).length !== 2) throw new Error(`screen/page.html must have ${mark} once`);
    page = page.replace(mark, () => text);
  }
  return page;
}
