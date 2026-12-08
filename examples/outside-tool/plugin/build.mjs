// Copies the comparison (src/reconcile.js) into the screen (ui/index.html) between the same "reconcile:begin" and "reconcile:end" marks.
// The screen runs in a sandbox and cannot load other files, so the same text lives in both. It uses only Node's own modules, writes LF line
// endings and writes nothing when the screen already has the same text. Run it after changing src/reconcile.js:
//   node examples/outside-tool/plugin/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const unix = (text) => text.replace(/\r\n/g, '\n');
const cut = (text, what) => {
  const a = text.indexOf('// reconcile:begin');
  const b = text.indexOf('// reconcile:end');
  if (a < 0 || b < a) throw new Error(`${what} has no "// reconcile:begin" and "// reconcile:end" marks`);
  return { head: text.slice(0, a), body: text.slice(a, b), tail: text.slice(b) };
};

const uiPath = path.join(here, 'ui/index.html');
const before = fs.readFileSync(uiPath, 'utf8');
const src = cut(unix(fs.readFileSync(path.join(here, 'src/reconcile.js'), 'utf8')), 'src/reconcile.js');
const dst = cut(unix(before), 'ui/index.html');
const ui = dst.head + src.body + dst.tail;
if (ui !== before) {
  fs.writeFileSync(uiPath, ui);
  console.log('ui/index.html: the comparison was copied from src/reconcile.js');
} else {
  console.log('ui/index.html already has the same comparison');
}
