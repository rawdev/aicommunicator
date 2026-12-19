// Reads the files of review.mts with python-hwpx, another HWPX implementation, and checks that it opens them,
// that its validator finds nothing, and that the changed text is there. A check for development, not part of
// npm test; it is skipped when Python or python-hwpx is missing. From the root of the AIC source:
//   node --import tsx plugins/rawdev-hwpx/check/crosscheck.mts
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { here, makeCases, outDir, sourceFile } from './cases.mts';

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);
if (!python) { console.log('skipped: Python is not installed'); process.exit(0); }
const cases = await makeCases(sourceFile());
fs.mkdirSync(outDir, { recursive: true });
const input = cases.map((c) => { const p = path.join(outDir, c.file); fs.writeFileSync(p, c.bytes); return { file: c.file, path: p, has: c.has, hasNot: c.hasNot }; });
const run = spawnSync(python, [path.join(here, 'crosscheck.py')], { input: JSON.stringify(input), encoding: 'utf8' });
if (run.status !== 0) { console.error(run.stderr); process.exit(1); }
let bad = 0;
for (const line of run.stdout.trim().split('\n')) {
  const r = JSON.parse(line);
  if (r.skip) { console.log(`skipped: ${r.skip}`); process.exit(0); }
  const faults = [r.error, ...(r.issues ?? []).map((x: string) => `validator: ${x}`), ...(r.missing ?? []).map((x: string) => `missing: ${x}`), ...(r.left ?? []).map((x: string) => `still there: ${x}`)].filter(Boolean);
  if (faults.length) bad += 1;
  console.log(`${faults.length ? 'FAIL' : 'ok  '} ${r.file}${faults.length ? `: ${faults.join('; ')}` : ''}`);
}
process.exit(bad ? 1 : 0);
