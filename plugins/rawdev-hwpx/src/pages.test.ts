// Where Hangul ended the pages (read from the line layout of the file) and Next page (page.push): the reading of
// test files laid out as Hangul does it, what read_concept shows, the empty lines page.push puts in, its page break
// when the space left is not known, Undo, and the places that a change makes not sure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot, Undos } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { FIXTURE, FIXTURE_BODY, fixtureBytes, load, textOf, withLayout } from './hwpx/fixture.ts';
import type { Model, ParaItem, SecItem } from './hwpx/model.ts';
import { pageMarks, pushPlan } from './hwpx/pages.ts';
import { openPackage, type Pkg, readModel } from './hwpx/read.ts';
import { validateHwpx } from './hwpx/validate.ts';
import { writeHwpx } from './hwpx/write.ts';
import { entryData, readZip, writeZip } from './hwpx/zip.ts';
import { hwpx } from './load.ts';

type Any = Record<string, any>;
type Who = 'ai' | 'human';
const call = (method: string, args: unknown[]) => runner.call(hwpx, method as 'describe', args as []) as any;
const snap = async (w: World, who: Who): Promise<StateSnapshot> => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w[who].participant)), 'p1');
const read = async (w: World, who: Who = 'ai') => call('project', [await snap(w, who), null, []]);
const send = async (w: World, steps: OperationStep[], who: Who = 'ai') => w.apply(w[who], await w.latest(), steps);
const one = async (w: World, op: string, input: Any, who: Who = 'ai') => ok(await send(w, [{ op, input }], who));

/** The paragraphs of the first section with their lay, by their ids in the model. */
const lays = (m: Model) => (m.items[(m.items[m.doc!] as Any).sections[0]] as SecItem).paras.map((p) => [p, (m.items[p] as ParaItem).lay]);
const layOf = (m: Model, id: string) => (m.items[id] as ParaItem).lay;
/** The paragraphs of the first section, and the one that holds the table. */
const body = (m: Model | Any) => (m.items[(m.items[m.doc!] as Any).sections[0]] as SecItem).paras;
const tableAt = (m: Model | Any) => body(m).find((p) => (m.items[p] as ParaItem).runs.some((x) => x.o === 'table'))!;

async function start(bytes: Uint8Array, who: Who = 'ai'): Promise<{ w: World; pkg: Pkg }> {
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const pkg = openPackage(bytes);
  ok(await send(w, [{ op: 'doc.load', input: { model: readModel(pkg, { file: f.id, name: 'sample.hwpx' }) } }], who));
  return { w, pkg };
}

/** The text of a section part. */
function sectionText(bytes: Uint8Array, name = 'Contents/section0.xml'): string {
  const zip = readZip(bytes);
  return new TextDecoder().decode(entryData(zip, zip.entries.find((e) => e.name === name)!));
}
/** The file with a part written again. */
function repack(bytes: Uint8Array, name: string, text: string): Uint8Array {
  return writeZip(readZip(bytes), new Map([[name, new TextEncoder().encode(text)]]));
}
/** The file with no line layout in any section, as a converter from HWP makes it. */
function bare(bytes: Uint8Array): Uint8Array {
  const strip = (name: string) => new TextEncoder().encode(sectionText(bytes, name).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''));
  return writeZip(readZip(bytes), new Map(['Contents/section0.xml', 'Contents/section1.xml'].map((n) => [n, strip(n)])));
}

test('reading: the text area of a page, the top of each paragraph, the pages Hangul ended, and what it cut', () => {
  // the test file as it is: every paragraph of the body has its lines, but the footnote paragraph has none
  const plain = load().model;
  assert.equal((plain.items.s0 as SecItem).body, FIXTURE_BODY);
  assert.deepEqual(lays(plain).map(([, l]) => l), [[0, 1600, 960], [2560, 1000, 600], [4160, 1000, 600], [5760, 1000, 600], [8960, 5764, 600], [15324, 4252, 600], undefined, [-1, 1000, 600]]);
  // laid out again, with 34 empty lines before the paragraph with a tab: the table does not fit and goes to page 2
  const { model: m, bytes, pkg } = load(withLayout(34, '탭'));
  const table = lays(m).find(([p]) => (m.items[p as string] as ParaItem).runs.some((x) => x.o === 'table'))![0] as string;
  assert.deepEqual(layOf(m, table), [0, 5764, 600, 1]);
  assert.deepEqual(layOf(m, 'p37'), [60160, 1000, 600]);
  // an empty paragraph keeps the character format of its empty run, and nothing changed writes the same file
  assert.equal((m.items.p4 as ParaItem).cp, '0');
  assert.deepEqual((m.items.p4 as ParaItem).runs, []);
  assert.deepEqual(writeHwpx(pkg, m).bytes, bytes);
  const marks = pageMarks(m);
  assert.deepEqual([...marks.lines], [['p0', [{ kind: 'person', n: 1, sure: true, exact: true }]], [table, [{ kind: 'hangul', n: 1, sure: true, exact: true }]], ['p52', [{ kind: 'person', n: 3, sure: true, exact: true }]]]);
  // 36: the paragraph with a tab has its second line on page 2, so it is cut
  const cut = load(withLayout(36, '탭')).model;
  assert.deepEqual(layOf(cut, 'p39'), [63360, 1000, 600, 0, 1]);
  assert.deepEqual([...pageMarks(cut).cuts], [['p39', { n: 1, sure: true }]]);
  // a floating table whose rows do not fit is cut after a row: hp:sz holds the part on the page, and the next
  // paragraph sits below the rest of the rows on page 2
  const tbl = load(withLayout(20, '칸 0-0', undefined, 20000)).model;
  assert.deepEqual(layOf(tbl, 'p24'), [40960, 1000, 600, 0, 1]);
  assert.deepEqual(layOf(tbl, 'p34'), [40000, 4252, 600]);
  // a line moved by a program after Hangul laid it out does not follow the rules: its place is not known
  const text = sectionText(bytes);
  const shifted = text.replace('vertpos="60160"', 'vertpos="60000"');
  assert.notEqual(shifted, text);
  const other = readModel(openPackage(repack(bytes, 'Contents/section0.xml', shifted)), { file: 'f', name: 'n' });
  assert.deepEqual(layOf(other, 'p37'), [-1, 1000, 600]);
  assert.equal(pageMarks(other).placed.has('p37'), false);
  // a file without line layout (as a converter makes it) has no text area, so no pages Hangul ended
  const none = readModel(openPackage(bare(bytes)), { file: 'f', name: 'n' });
  assert.equal((none.items.s0 as SecItem).body, undefined);
  assert.equal(pageMarks(none).known, false);
});

test('pushPlan: empty lines until it no longer fits, the same count as Hangul would lay out, and a page break when not known', () => {
  // the table after 5 empty lines: 27 more move it to the top of page 2
  const m = load(withLayout(5, '탭')).model;
  const paras = body(m);
  assert.equal(tableAt(m), paras[9]);
  const plan = pushPlan(m, paras[9]) as Any;
  assert.equal(plan.kind, 'lines');
  assert.equal(plan.count, 27);
  // the nearest empty line, two paragraphs before it
  assert.equal(plan.like, paras[7]);
  assert.deepEqual(plan.lays[0], [16960, 1000, 600]);
  assert.deepEqual(plan.lays[26], [16960 + 26 * 1600, 1000, 600]);
  assert.deepEqual(plan.at, [0, 5764, 600, 1]);
  assert.equal(plan.down, false);
  // and the layout withLayout makes as Hangul does agrees: with 5 + 27 empty lines the table is on page 2, with one
  // less it is not
  const table = (n: number) => { const x = load(withLayout(n, '칸 0-0')).model; return layOf(x, tableAt(x)); };
  assert.deepEqual(table(32), [0, 5764, 600, 1]);
  assert.deepEqual(table(31), [8960 + 31 * 1600, 5764, 600]);
  // a first line lower than an empty line: the last empty line goes to the next page too, and it sits below it
  const low = JSON.parse(JSON.stringify(m)) as Model;
  (low.items[paras[8]] as ParaItem).lay = [64000, 100, 0];
  const down = pushPlan(low, paras[8]) as Any;
  assert.deepEqual([down.kind, down.count, down.lays[1], down.at, down.down], ['lines', 2, [0, 1000, 600, 1], [1600, 100, 0], true]);
  // a page break when the place is not known, at the top of a page, or with no layout; nothing for a page start
  const stale = JSON.parse(JSON.stringify(m)) as Model;
  (stale.items[paras[2]] as ParaItem).lay = [-1, 1000, 600];
  assert.match((pushPlan(stale, paras[9]) as Any).why, /^the space left on its page is not known/);
  const moved = load(withLayout(34, '탭')).model;
  assert.deepEqual(pushPlan(moved, tableAt(moved)), { kind: 'break', why: 'it is already at the top of a page', top: true });
  assert.equal(pushPlan(m, paras[0]).kind, 'none');
  const old = JSON.parse(JSON.stringify(m)) as Any;
  for (const it of Object.values(old.items) as Any[]) { delete it.lay; delete it.body; }
  assert.match((pushPlan(old as Model, paras[9]) as Any).why, /no page layout from Hangul/);
});

test('page.push: empty lines like the one near it before the table, read_concept, the saved file, and Undo in one step', async () => {
  const { w, pkg } = await start(withLayout(5, '탭'), 'human');
  const first = await read(w, 'human');
  const paras = body(first.json);
  const [like, tbl] = [paras[7], paras[9]];
  // a cell gives its table
  const r = await one(w, 'page.push', { at: 'ce1' }, 'human');
  const made = /^Put 27 empty lines \((pa\d+) to (pa\d+)\) before table tb1, like (pa\d+), so it starts the next page\.$/.exec(r.summary);
  assert.ok(made, r.summary);
  assert.equal(made[3], like);
  const { text, json } = await read(w, 'human');
  const now = body(json);
  const at = now.indexOf(tbl);
  const added = now.slice(at - 27, at);
  assert.deepEqual([added[0], added[26], now.length], [made[1], made[2], paras.length + 27]);
  const e = json.items[added[0]] as ParaItem;
  assert.deepEqual([e.paraPr, e.style, e.runs, e.lay], [(json.items[like] as ParaItem).paraPr, (json.items[like] as ParaItem).style, [{ r: -1, at: -1, cp: '0', t: '' }], [16960, 1000, 600]]);
  assert.deepEqual((json.items[tbl] as ParaItem).lay, [0, 5764, 600, 1]);
  // what follows it moved by an amount Hangul works out: not sure up to the next page a person started
  assert.equal((json.items[now[at + 1]] as ParaItem).lay![0], -1);
  assert.match(text, new RegExp(`\\(${added[26]}\\) \\n {2}⟦Hangul page 1 ends⟧\\n {2}\\(${tbl}\\) ⟦table tb1`));
  // the next section starts page 3, but the pages after the table are not all known any more
  assert.match(text, /Section 2 \(sec2\):\n {2}⟦page 3\?⟧\n/);
  // the saved file: only new empty paragraphs, which have no line layout, so Hangul lays them out
  const out = writeHwpx(pkg, json as Model);
  const v = validateHwpx(out.bytes, { original: pkg.zip.bytes });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  const again = readModel(openPackage(out.bytes), { file: 'f', name: 'n' });
  const back = body(again);
  assert.equal(back.length, paras.length + 27);
  assert.equal(back.slice(at - 27, at).every((p) => (again.items[p] as ParaItem).lay === undefined && textOf(again.items[p] as ParaItem) === ''), true);
  // the table after them is not placed, so pushing it again is a page break, not more lines
  assert.equal(pushPlan(again, back[at]).kind, 'break');
  // Undo takes it back in one step
  const u = await new Undos(w.engine).undo(w.human, { requestId: 'u1', base: await w.latest(), instance: 'p1' });
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal((await read(w, 'human')).text, first.text);
  await w.storage.close();
});

test('page.push: a page break when the space left is not known or it is at the top, nothing for a page start, refusals', async () => {
  const { w } = await start(withLayout(34, '탭'));
  let json = (await read(w)).json;
  const paras = body(json);
  const tbl = tableAt(json);
  const k = paras.indexOf(tbl);
  // at the top of page 2 already: a page break that keeps its place and what follows
  const top = await one(w, 'page.push', { at: 'tb1' });
  assert.equal(top.summary, `table tb1 now starts a new page with a page break (${tbl}), because it is already at the top of a page.`);
  json = (await read(w)).json;
  assert.equal((json.items[tbl] as ParaItem).pageBreak, true);
  assert.equal((json.items[paras[k + 1]] as ParaItem).lay![0], 6364);
  assert.equal((await one(w, 'page.push', { at: tbl })).summary, `paragraph ${tbl} already starts a page: it already starts a page with a page break.`);
  assert.equal((await one(w, 'page.push', { at: paras[0] })).summary, `paragraph ${paras[0]} already starts a page: it is the first paragraph of its section, which starts a page.`);
  // a change before it: not known, so a page break, and what follows is not sure
  await one(w, 'para.set', { para: paras[1], text: 'Changed' });
  json = (await read(w)).json;
  assert.equal((json.items[paras[1]] as ParaItem).lay![0], -1);
  const r = await one(w, 'page.push', { at: paras[k - 1] });
  assert.match(r.summary, new RegExp(`^paragraph ${paras[k - 1]} now starts a new page with a page break \\(${paras[k - 1]}\\), because the space left on its page is not known`));
  json = (await read(w)).json;
  assert.deepEqual([(json.items[paras[k - 1]] as ParaItem).pageBreak, (json.items[paras[k - 1]] as ParaItem).lay], [true, [0, 1000, 600]]);
  // refusals change nothing
  const before = await w.latest();
  fail(await send(w, [{ op: 'page.push', input: { at: 'pa999' } }]), 'TARGET_NOT_FOUND');
  fail(await send(w, [{ op: 'page.push', input: { at: 'sec1' } }]), 'INVALID_INPUT');
  fail(await send(w, [{ op: 'page.push', input: { at: tbl, more: 1 } }]), 'INVALID_INPUT');
  const note = Object.keys(json.items).find((id) => json.items[id].type === 'para' && json.items[json.items[id].in]?.type === 'box')!;
  const f = fail(await send(w, [{ op: 'page.push', input: { at: note } }]), 'INVALID_STATE');
  assert.match(f.summary, /is in a header, footer, note or text box/);
  assert.equal(await w.latest(), before);
  await w.storage.close();
});

test('a file without line layout: page.push sets a page break, and read_concept shows only the pages a person started', async () => {
  const { w } = await start(bare(fixtureBytes()));
  const r = await one(w, 'page.push', { at: 'tb1' });
  assert.equal(r.summary, 'table tb1 now starts a new page with a page break (pa5), because the file has no page layout from Hangul to measure the space left on its page.');
  const { text } = await read(w);
  assert.match(text, /\n3 pages where a person started them \(each section and each page break\); ⟦page N⟧ marks where page N starts\./);
  assert.match(text, /\n {2}⟦page 2⟧\n {2}\(pa5\) ⟦table tb1/);
  await w.storage.close();
});

test('changes make the places after them not sure: a cell of a table, a removed paragraph', async () => {
  const { w } = await start(withLayout(34, '탭'));
  let { json } = await read(w);
  const paras = body(json);
  const tbl = tableAt(json);
  const k = paras.indexOf(tbl);
  const fresh = (j: Any, id: string) => (j.items[id] as ParaItem).lay![0] >= 0;
  // a cell of the table changed: its paragraph is not where it was, the one before it is
  await one(w, 'cell.set', { cell: 'ce1', text: 'x' });
  json = (await read(w)).json;
  assert.deepEqual([fresh(json, tbl), fresh(json, paras[k - 1])], [false, true]);
  // the table paragraph keeps its page end, which is now not sure, and the numbers after it carry "?"
  const text = (await read(w)).text;
  assert.match(text, new RegExp(`⟦Hangul page 1 ends, not sure⟧\\n {2}\\(${tbl}\\)`));
  assert.match(text, /Section 2 \(sec2\):\n {2}⟦page 3\?⟧/);
  // a removed paragraph: the one after it is not where it was
  await one(w, 'para.remove', { para: paras[k - 2] });
  json = (await read(w)).json;
  assert.deepEqual([fresh(json, paras[k - 1]), fresh(json, paras[k - 3])], [false, true]);
  await w.storage.close();
});

test('doc.load takes the new fields, refuses broken ones, and works loaded before load and show as before', async () => {
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const m = readModel(openPackage(withLayout(3, '탭')), { file: f.id, name: 'sample.hwpx' });
  const bad = (edit: (x: Any) => void, why: RegExp) => {
    const x = JSON.parse(JSON.stringify(m));
    edit(x);
    return send(w, [{ op: 'doc.load', input: { model: x } }]).then((r) => assert.match(fail(r, 'INVALID_INPUT').summary, why));
  };
  await bad((x) => { x.items.p1.lay = [1, 2]; }, /the para p1 is not valid/);
  await bad((x) => { x.items.p1.lay = [-2, 1000, 600]; }, /the para p1 is not valid/);
  await bad((x) => { x.items.p1.lay = [0, 1000, 600, 2]; }, /the para p1 is not valid/);
  await bad((x) => { x.items.p1.lay = [0, 1000, 600, 0, 0]; }, /the para p1 is not valid/);
  await bad((x) => { x.items.p1.lay = [0.5, 1000, 600]; }, /the para p1 is not valid/);
  await bad((x) => { x.items.p1.cp = 7; }, /the para p1 is not valid/);
  await bad((x) => { x.items.s0.body = 0; }, /the sec s0 is not valid/);
  await bad((x) => { x.items.s0.body = '65762'; }, /the sec s0 is not valid/);
  const cell = Object.entries(m.items).find(([, it]) => it.type === 'para' && m.items[it.in]?.type === 'cell')![0];
  await bad((x) => { x.items[cell].lay = [0, 1000, 600]; }, new RegExp(`${cell} is not in a section but has a place on a page`));
  ok(await send(w, [{ op: 'doc.load', input: { model: m } }]));
  // a work loaded before has none of them
  const v = await world('sqlite::memory:', [hwpx]);
  const g = (await new WorkFiles(v.engine, v.reads).add(v.ai, FIXTURE, 'sample.hwpx')).file;
  const old = JSON.parse(JSON.stringify(readModel(openPackage(fixtureBytes()), { file: g.id, name: 'sample.hwpx' })));
  for (const it of Object.values(old.items) as Any[]) { delete it.lay; delete it.body; delete it.cp; }
  ok(await send(v, [{ op: 'doc.load', input: { model: old } }]));
  const { text } = await read(v);
  assert.match(text, /\n2 pages where a person started them \(each section and each page break\); ⟦page N⟧ marks where page N starts\./);
  assert.match(text, /Section 2 \(sec2\):\n {2}⟦page 2⟧\n/);
  assert.doesNotMatch(text, /Hangul page|cut by/);
  await w.storage.close();
  await v.storage.close();
});
