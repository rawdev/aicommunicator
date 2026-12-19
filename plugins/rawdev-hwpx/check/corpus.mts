// Runs the reader, the writer and the checker on every .hwpx file in a folder of real documents:
//   HWPX_CORPUS_DIR=<folder> node --import tsx plugins/rawdev-hwpx/check/corpus.mts
// For each file: read it; write it back with no change and compare every ZIP entry byte for byte; check the
// original and the copy; load it through the logic on the real core (the limits and the checks of doc.load);
// change the first paragraph with text and the format of its first letters, write, check that nothing new is
// wrong and that the change reads back. It is skipped when HWPX_CORPUS_DIR is not set. The documents are only
// read; nothing is written next to them, and nothing about them is kept except the lines this prints.
import fs from 'node:fs';
import path from 'node:path';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { world } from '../../../tests/conformance/helpers.ts';
import type { Model, ParaItem } from '../src/hwpx/model.ts';
import { HwpxError, openPackage, readModel } from '../src/hwpx/read.ts';
import { newProblems, validateHwpx } from '../src/hwpx/validate.ts';
import { writeHwpx } from '../src/hwpx/write.ts';
import { entryData, readZip } from '../src/hwpx/zip.ts';
import { hwpx } from '../src/load.ts';
import { formatRange, setText } from '../src/text.ts';

const dir = process.env.HWPX_CORPUS_DIR;
if (!dir) { console.log('skipped: set HWPX_CORPUS_DIR to a folder of .hwpx files'); process.exit(0); }
if (!fs.existsSync(dir)) { console.log(`skipped: ${dir} does not exist`); process.exit(0); }
const files: string[] = [];
const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.hwpx$/i.test(e.name)) files.push(p); } };
walk(dir);
files.sort();

const entries = (bytes: Uint8Array) => { const z = readZip(bytes); return new Map(z.entries.map((e) => [e.name, entryData(z, e)])); };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const tally = { ok: 0, refused: 0, failed: 0 };
const reasons = new Map<string, number>();
const note = (r: string) => reasons.set(r, (reasons.get(r) ?? 0) + 1);

for (const file of files) {
  const name = path.relative(dir, file);
  const faults: string[] = [];
  try {
    const original = new Uint8Array(fs.readFileSync(file));
    const pkg = openPackage(original);
    const model = readModel(pkg, { file: 'file-1', name: path.basename(file) });
    const copy = writeHwpx(pkg, model).bytes;
    const a = entries(original);
    const b = entries(copy);
    for (const [k, v] of a) if (!b.has(k) || !same(b.get(k)!, v)) faults.push(`round trip changed ${k}`);
    if (!same(copy, original)) faults.push('round trip is not the same file byte for byte');
    const before = validateHwpx(original);
    for (const p of before.problems) note(`original: ${p.code}`);
    // through the logic: the screen's doc.load
    const w = await world('sqlite::memory:', [hwpx]);
    const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, file, path.basename(file))).file;
    const loaded = await w.apply(w.ai, await w.latest(), [{ op: 'doc.load', input: { model: { ...model, items: { ...model.items, [model.doc!]: { ...model.items[model.doc!], file: f.id } } } } }]);
    if (!loaded.ok) faults.push(`doc.load refused: ${(loaded as { summary: string }).summary}`);
    // one change
    const m: Model = JSON.parse(JSON.stringify(model));
    const target = Object.entries(m.items).find(([, x]) => x.type === 'para' && x.runs.some((r) => r.t?.trim())) as [string, ParaItem] | undefined;
    if (target) {
      const [id, p] = target;
      const doc = m.items[m.doc!];
      const old = p.runs.map((r) => r.t ?? '').join('');
      let runs = setText(p.runs, `${old} (checked)`);
      runs = formatRange(runs, 0, Math.min(2, old.length), { bold: true }, doc.type === 'doc' ? doc.charPrs : {});
      m.items[id] = { ...p, runs };
      const out = writeHwpx(pkg, m).bytes;
      const after = validateHwpx(out, { original });
      for (const x of newProblems(before, after)) faults.push(`after a change: ${x.code}: ${x.message}`);
      const back = readModel(openPackage(out), { file: 'f', name: 'n' });
      if (!Object.values(back.items).some((x) => x.type === 'para' && x.runs.map((r) => r.t ?? '').join('') === `${old} (checked)`)) faults.push('the changed paragraph does not read back');
    }
    if (faults.length) { tally.failed += 1; for (const x of faults) note(x.replace(/ .*$/, '')); console.log(`FAIL ${name}: ${faults.join('; ')}`); } else { tally.ok += 1; console.log(`ok   ${name}`); }
  } catch (e) {
    if (e instanceof HwpxError) { tally.refused += 1; note(`refused: ${e.reason}`); console.log(`skip ${name}: ${e.message}`); } else { tally.failed += 1; note('error'); console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 3).join(' ')}`); }
  }
}
console.log(`\n${files.length} files: ${tally.ok} ok, ${tally.refused} refused with a reason, ${tally.failed} failed`);
for (const [r, n] of [...reasons].sort((x, y) => y[1] - x[1])) console.log(`  ${n} x ${r}`);
process.exit(tally.failed ? 1 : 0);
