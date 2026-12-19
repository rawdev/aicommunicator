// Builds the logic into one file for the runner (dist/logic.js) and the screen into one page (ui/index.html).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGIC_BUILD } from './build-options.mjs';
import { buildPage } from './screen/page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
  ...LOGIC_BUILD,
  entryPoints: [path.join(here, 'src/logic.ts')],
  outfile: path.join(here, 'dist/logic.js'),
  // the source path comments of the bundle are the same from any folder
  absWorkingDir: here,
});

const page = await buildPage(here);
const uiPath = path.join(here, 'ui/index.html');
if (!fs.existsSync(uiPath) || fs.readFileSync(uiPath, 'utf8') !== page) fs.writeFileSync(uiPath, page);
