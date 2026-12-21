// Writes HWPX files to open in Hangul (for example the Hancom Office web viewer) into check/out/, one for each
// kind of change, and a list of what to look at in each. Not part of npm test. From the root of the AIC source:
//   node --import tsx plugins/rawdev-hwpx/check/review.mts
// HWPX_REVIEW_FILE=<an .hwpx file> uses that file instead of the test file. check/out/ is not committed.
import fs from 'node:fs';
import path from 'node:path';
import { makeCases, outDir, sourceFile } from './cases.mts';

const source = sourceFile();
const cases = await makeCases(source);
fs.mkdirSync(outDir, { recursive: true });
const lines = [`Files made from ${path.basename(source)} by check/review.mts. Open each in Hangul and look at what the last line says.`, ''];
let bad = 0;
for (const c of cases) {
  fs.writeFileSync(path.join(outDir, c.file), c.bytes);
  const errors = c.problems.filter((p) => p.startsWith('error'));
  bad += errors.length;
  lines.push(c.file, `  What: ${c.what}`, `  Look: ${c.look}`, `  Checker: ${c.problems.length ? c.problems.join('; ') : 'no problems'}`, '');
  console.log(`${errors.length ? 'FAIL' : 'ok  '} ${c.file}${c.problems.length ? `: ${c.problems.join('; ')}` : ''}`);
}
fs.writeFileSync(path.join(outDir, 'README.txt'), lines.join('\n'));
console.log(`Wrote ${cases.length} files and README.txt to ${outDir}`);
process.exit(bad ? 1 : 0);
