// The plugin for the tests. It builds the logic and loads it into the core's runner.
// node --test runs each test file in its own process at the same time, so the built file is replaced only when it differs, through a temporary file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { runner } from '../../../tests/conformance/helpers.ts';
import { LOGIC_BUILD } from '../build-options.mjs';

export const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(pluginDir, 'dist/logic.js');
const made = await build({ ...LOGIC_BUILD, absWorkingDir: pluginDir, entryPoints: [path.join(pluginDir, 'src/logic.ts')], write: false });
const code = made.outputFiles[0].text;
if (!fs.existsSync(out) || fs.readFileSync(out, 'utf8') !== code) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, code);
  // Windows refuses a rename while another test file reads the file. Try again a little later, and use the file if the same build is there by then
  for (let n = 0; ; n += 1) {
    try {
      fs.renameSync(tmp, out);
      break;
    } catch (e) {
      if (n >= 100) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      if (fs.existsSync(out) && fs.readFileSync(out, 'utf8') === code) { fs.rmSync(tmp, { force: true }); break; }
    }
  }
}
export const hwpx = runner.load(pluginDir);
