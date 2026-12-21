// Runs the reader, the writer and the checker on every .hwpx file in a folder of real documents:
//   HWPX_CORPUS_DIR=<folder> node --import tsx plugins/rawdev-hwpx/check/corpus.mts
// For each file: read it; write it back with no change and compare every ZIP entry byte for byte; check the
// original and the copy; load it through the logic on the real core (the limits and the checks of doc.load);
// change the first paragraph with text and the format of its first letters, write, check that nothing new is
// wrong and that the change reads back. Then the source of paragraphs (src: reads, src.set and src.patch) on the
// real core: the XML read for a paragraph is the XML of the file without its line layout, giving it back unchanged
// keeps the file byte for byte, and three real edits pass the checker and read back: a row added by copying the last
// row of a table, two cells of a row merged, a picture switched between sitting in the line and floating, and a new
// picture (pic.add) whose bytes go into BinData.
// It is skipped when HWPX_CORPUS_DIR is not set. The documents are only read; nothing is written next to them. With
// HWPX_SRCEDIT_DIR set, the edited files are saved there (as "<name> (src edit).hwpx") to open in Hangul or on the screen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { OBJECT_TAGS } from '../src/hwpx/fragment.ts';
import type { Model, ParaItem } from '../src/hwpx/model.ts';
import { HwpxError, openPackage, type Pkg, readModel } from '../src/hwpx/read.ts';
import { newProblems, validateHwpx } from '../src/hwpx/validate.ts';
import { writeHwpx } from '../src/hwpx/write.ts';
import { atPath, descendants, kidsNamed, parseXml, splice, startTag, withAttr, type XElem } from '../src/hwpx/xml.ts';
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
const srcDir = process.env.HWPX_SRCEDIT_DIR;
if (srcDir) fs.mkdirSync(srcDir, { recursive: true });

type Any = Record<string, any>; // eslint-disable-line
/** The picture pic.add puts into every document: the PNG of the test file, as a work file. */
const PNG_BYTES = entries(new Uint8Array(fs.readFileSync(new URL('../fixtures/sample.hwpx', import.meta.url)))).get('BinData/BIN0001.png')!;
const PNG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-corpus-')), 'new picture.png');
fs.writeFileSync(PNG, PNG_BYTES);
type Patch = { start: number; end: number; text: string };
const attrOf = (el: XElem | undefined, a: string) => Number(el?.attrs[a] ?? NaN);
/** The start tag of an element with an attribute set, as a patch. */
const setAttr = (text: string, el: XElem, a: string, v: string): Patch => ({ start: el.start, end: el.openEnd, text: withAttr(startTag(text, el), a, v) });
/** Objects (tables, pictures, shapes) in copied XML without their id and instid, so that they get new ones. */
const withoutIds = (xml: string) => xml.replace(new RegExp(`<hp:(?:${OBJECT_TAGS.join('|')})\\b[^>]*>`, 'g'), (tag) => tag.replace(/\s(?:id|instid)="[^"]*"/g, ''));

/** A row added to the first table of the XML: a copy of its last row, and the cells above that reach the last row reach the new one too. */
function addRow(xml: string): string | null {
  const tbl = descendants(parseXml(xml).root, 'tbl')[0];
  const trs = tbl ? kidsNamed(tbl, 'tr') : [];
  const rows = attrOf(tbl, 'rowCnt');
  if (!trs.length || trs.length !== rows) return null;
  const last = trs[trs.length - 1];
  const patches: Patch[] = [setAttr(xml, tbl, 'rowCnt', String(rows + 1))];
  for (const tr of trs.slice(0, -1)) {
    for (const tc of kidsNamed(tr, 'tc')) {
      const span = kidsNamed(tc, 'cellSpan')[0];
      if (attrOf(kidsNamed(tc, 'cellAddr')[0], 'rowAddr') + attrOf(span, 'rowSpan') === rows) patches.push(setAttr(xml, span, 'rowSpan', String(attrOf(span, 'rowSpan') + 1)));
    }
  }
  const inner = kidsNamed(last, 'tc').map((tc) => kidsNamed(tc, 'cellAddr')[0]).filter(Boolean).map((a) => ({ ...setAttr(xml, a, 'rowAddr', String(rows)), start: a.start - last.start, end: a.openEnd - last.start }));
  const copy = withoutIds(splice(xml.slice(last.start, last.end), 0, last.end - last.start, inner));
  patches.push({ start: last.end, end: last.end, text: copy });
  return splice(xml, 0, xml.length, patches);
}

/** Two cells side by side in one row of the first table merged into one: the first gets both widths and the paragraphs of the second. */
function mergeCells(xml: string): string | null {
  const tbl = descendants(parseXml(xml).root, 'tbl')[0];
  for (const tr of tbl ? kidsNamed(tbl, 'tr') : []) {
    const tcs = kidsNamed(tr, 'tc');
    for (let k = 0; k + 1 < tcs.length; k += 1) {
      const [a, b] = [tcs[k], tcs[k + 1]];
      const [sa, sb] = [kidsNamed(a, 'cellSpan')[0], kidsNamed(b, 'cellSpan')[0]];
      const [za, zb] = [kidsNamed(a, 'cellSz')[0], kidsNamed(b, 'cellSz')[0]];
      const [la, lb] = [kidsNamed(a, 'subList')[0], kidsNamed(b, 'subList')[0]];
      if (!sa || !sb || !za || !zb || !la || !lb || la.closeStart === undefined || lb.closeStart === undefined) continue;
      if (attrOf(sa, 'rowSpan') !== 1 || attrOf(sb, 'rowSpan') !== 1) continue;
      if (attrOf(kidsNamed(a, 'cellAddr')[0], 'colAddr') + attrOf(sa, 'colSpan') !== attrOf(kidsNamed(b, 'cellAddr')[0], 'colAddr')) continue;
      const moved = xml.slice(lb.openEnd, lb.closeStart);
      return splice(xml, 0, xml.length, [
        setAttr(xml, sa, 'colSpan', String(attrOf(sa, 'colSpan') + attrOf(sb, 'colSpan'))),
        setAttr(xml, za, 'width', String(attrOf(za, 'width') + attrOf(zb, 'width'))),
        { start: la.closeStart, end: la.closeStart, text: moved },
        { start: b.start, end: b.end, text: '' },
      ]);
    }
  }
  return null;
}

/** The source of paragraphs on the real core: what was read is the file's XML, unchanged XML keeps the file, and three edits. */
async function sourceChecks(w: World, pkg: Pkg, original: Uint8Array, before: ReturnType<typeof validateHwpx>, name: string, faults: string[], done: string[]) {
  const snap = async () => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w.ai.participant)), 'p1');
  const read = async (scope: Any | null): Promise<Any> => runner.call(hwpx, 'project' as 'describe', [await snap(), scope, []] as unknown[] as []) as Any;
  const send = async (op: string, input: Any) => w.apply(w.ai, await w.latest(), [{ op, input }]) as Promise<Any>;
  const sourceOf = async (id: string): Promise<{ id: string; xml: string } | null> => { const r = await read({ target: `src:${id}` }); if (r.error) { faults.push(`src:${id} refused: ${r.summary}`); return null; } return r.json.src[0]; };
  const json0 = (await read(null)).json;
  const items = json0.items as Record<string, Any>;
  const roots = new Map<string, XElem>();
  const rootOf = (part: string) => { if (!roots.has(part)) roots.set(part, parseXml(pkg.text(part)).root); return roots.get(part)!; };

  // 1. the read source is the file's XML without the line layout, and giving it back changes nothing
  const tables = Object.keys(items).filter((id) => items[id].type === 'table');
  const firsts = Object.values(items).filter((x) => x.type === 'sec').map((x) => x.paras[0]);
  const holders = new Set<string>(firsts);
  for (const t of tables.slice(0, 20)) { const s = await sourceOf(t); if (s) holders.add(s.id); }
  let same = 0;
  for (const id of holders) {
    const s = await sourceOf(id);
    const p = items[id];
    if (!s || !p?.src) continue;
    const el = atPath(rootOf(p.src.part), p.src.path);
    if (!el) { faults.push(`no element at ${p.src.path}`); continue; }
    const file = pkg.text(p.src.part).slice(el.start, el.end).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>|<hp:linesegarray\/>/g, '');
    if (s.xml !== file) faults.push(`src:${id} is not the XML of the file`);
    const r = await send('src.set', { para: id, xml: s.xml });
    if (!r.ok || !/was already this XML/.test(r.summary)) faults.push(`src.set unchanged ${id}: ${r.summary}`);
    else same += 1;
  }
  const kept = writeHwpx(pkg, (await read(null)).json as Model).bytes;
  if (!(kept.length === original.length && kept.every((x, i) => x === original[i]))) faults.push('the file after src.set with unchanged XML is not the same byte for byte');
  done.push(`${same} sources read and given back unchanged`);

  // 2. a row added to a table, two cells merged, a picture switched
  let row = '';
  for (const t of tables.slice(0, 10)) {
    const s = await sourceOf(t);
    const next = s && addRow(s.xml);
    if (!next) continue;
    const r = await send('src.set', { para: s!.id, xml: next });
    if (!r.ok) { done.push(`row on ${t} refused: ${r.summary.slice(0, 160)}`); continue; }
    row = s!.id;
    done.push(`row added to ${t}`);
    const m = await sourceOf(s!.id);
    const merged = m && mergeCells(m.xml);
    if (merged) {
      const r2 = await send('src.set', { para: s!.id, xml: merged });
      if (r2.ok) done.push('two cells merged'); else faults.push(`merge refused: ${r2.summary.slice(0, 200)}`);
    }
    break;
  }
  if (tables.length && !row) faults.push('no table took an added row');
  // the records under a changed paragraph got new ids: look for the picture again
  const now = (await read(null)).json.items as Record<string, Any>;
  const pic = Object.keys(now).find((id) => now[id].type === 'pic');
  let flipped: [string, string] | null = null;
  if (pic) {
    const s = await sourceOf(pic);
    const el = s && descendants(parseXml(s.xml).root, 'pic')[0];
    const pos = el && kidsNamed(el, 'pos')[0];
    if (s && el && pos) {
      const to = pos.attrs.treatAsChar === '1' ? '0' : '1';
      const old = s.xml.slice(el.start, pos.openEnd);
      const r = await send('src.patch', { para: s.id, edits: [{ old, new: old.slice(0, pos.start - el.start) + withAttr(old.slice(pos.start - el.start), 'treatAsChar', to) }] });
      if (r.ok) { flipped = [el.attrs.id ?? '', to]; done.push(`picture ${pic} treatAsChar="${to}"`); } else faults.push(`picture refused: ${r.summary.slice(0, 200)}`);
    }
  }
  // 3. a new picture (pic.add) after the first paragraph with text, its bytes from the work file
  const picFile = (await new WorkFiles(w.engine, w.reads).add(w.ai, PNG, 'new picture.png')).file.id;
  const at = Object.keys(now).find((id) => now[id].type === 'para' && now[id].src && (now[id].runs as Any[]).some((r) => r.t?.trim()));
  let newBin = '';
  if (at) {
    const r = await send('pic.add', { para: at, file: picFile });
    const m = r.ok && /as (BIN\d+)/.exec(r.summary);
    if (m) { newBin = m[1]; done.push(`picture ${newBin} added after ${at}`); } else faults.push(`pic.add refused: ${r.summary.slice(0, 200)}`);
  }
  const out = writeHwpx(pkg, (await read(null)).json as Model, { pictures: new Map([[picFile, PNG_BYTES]]) }).bytes;
  const after = validateHwpx(out, { original });
  for (const x of newProblems(before, after)) faults.push(`after the source edits: ${x.code}: ${x.message}`);
  const back = readModel(openPackage(out), { file: 'f', name: 'n' });
  const rowsOf = (m: Model) => Object.values(m.items).filter((x) => x.type === 'table').reduce((n, x) => n + (x as Any).rows, 0);
  if (row && rowsOf(back) !== rowsOf(readModel(pkg, { file: 'f', name: 'n' })) + 1) faults.push('the added row does not read back');
  if (flipped && !Array.from(entries(out)).some(([k, v]) => /section\d+\.xml$/.test(k) && new RegExp(`<hp:pic [^>]*\\bid="${flipped![0]}"[\\s\\S]*?<hp:pos treatAsChar="${flipped![1]}"`).test(new TextDecoder().decode(v)))) faults.push('the picture does not read back');
  if (newBin) {
    const bin = (back.items[back.doc!] as Any).bins[newBin];
    const put: Uint8Array | undefined = bin && entries(out).get(bin.href);
    if (!put || put.length !== PNG_BYTES.length || !put.every((x, i) => x === PNG_BYTES[i]) || !Object.values(back.items).some((x) => x.type === 'pic' && x.bin === newBin)) faults.push('the new picture does not read back');
  }
  if (srcDir) fs.writeFileSync(path.join(srcDir, `${name.replace(/\.hwpx$/i, '').replace(/[\\/]/g, '_')} (src edit).hwpx`), out);
}

const tally = { ok: 0, refused: 0, failed: 0 };
const reasons = new Map<string, number>();
const note = (r: string) => reasons.set(r, (reasons.get(r) ?? 0) + 1);

for (const file of files) {
  const name = path.relative(dir, file);
  const faults: string[] = [];
  const done: string[] = [];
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
    if (loaded.ok) await sourceChecks(w, pkg, original, before, name, faults, done);
    await w.storage.close();
    if (faults.length) { tally.failed += 1; for (const x of faults) note(x.replace(/ .*$/, '')); console.log(`FAIL ${name}: ${faults.join('; ')}`); } else { tally.ok += 1; console.log(`ok   ${name}${done.length ? `: ${done.join(', ')}` : ''}`); }
  } catch (e) {
    if (e instanceof HwpxError) { tally.refused += 1; note(`refused: ${e.reason}`); console.log(`skip ${name}: ${e.message}`); } else { tally.failed += 1; note('error'); console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 3).join(' ')}`); }
  }
}
console.log(`\n${files.length} files: ${tally.ok} ok, ${tally.refused} refused with a reason, ${tally.failed} failed`);
for (const [r, n] of [...reasons].sort((x, y) => y[1] - x[1])) console.log(`  ${n} x ${r}`);
process.exit(tally.failed ? 1 : 0);
