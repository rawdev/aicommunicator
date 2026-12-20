import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const absolute = (name) => path.join(root, name);
const common = { absWorkingDir: root, bundle: true, target: 'es2022', format: 'iife', legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/logic.ts'], outfile: absolute('dist/logic.js'), platform: 'neutral' });
const [{ outputFiles }, layout, css] = await Promise.all([
  build({ ...common, entryPoints: ['screen/app.js'], write: false, minify: true, platform: 'browser' }),
  fs.readFile(absolute('screen/layout.html'), 'utf8'),
  fs.readFile(absolute('screen/style.css'), 'utf8'),
]);
const script = outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script');
await fs.writeFile(absolute('ui/index.html'), layout.replace('<!--STYLE-->', () => `<style>${css}</style>`).replace('<!--SCRIPT-->', () => `<script>${script}</script>`));
