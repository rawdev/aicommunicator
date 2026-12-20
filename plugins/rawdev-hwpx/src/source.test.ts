// The source of paragraphs on the real core and its runner: read_concept with src: scopes, src.set and src.patch,
// the checks that refuse XML, the ids they give, and the file the screen's writer makes after them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot, Undos } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { FIXTURE, fixtureBytes, textOf } from './hwpx/fixture.ts';
import type { Model, ParaItem, TableItem } from './hwpx/model.ts';
import { openPackage, type Pkg, readModel } from './hwpx/read.ts';
import { validateHwpx } from './hwpx/validate.ts';
import { writeHwpx } from './hwpx/write.ts';
import { entryData, readZip } from './hwpx/zip.ts';
import { hwpx } from './load.ts';

type Any = Record<string, any>;
const call = (method: string, args: unknown[]) => runner.call(hwpx, method as 'describe', args as []) as any;
const snap = async (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w[who].participant)), 'p1');
const read = async (w: World, scope: Any | null = null, who: 'ai' | 'human' = 'ai') => call('project', [await snap(w, who), scope, []]);
const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
const one = async (w: World, op: string, input: Any) => ok(await send(w, [{ op, input }]));
/** Refused, with nothing changed. */
async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT', as?: string) {
  const before = await w.latest();
  const f = fail(await send(w, [{ op, input, ...(as ? { as } : {}) }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input).slice(0, 300)}`);
  assert.doesNotMatch(f.summary, /undefined|\[object|NaN/, f.summary);
  assert.equal(await w.latest(), before);
}

const pkg0: Pkg = openPackage(fixtureBytes());

async function start(source = true): Promise<World> {
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  ok(await send(w, [{ op: 'doc.load', input: { model: readModel(pkg0, { file: f.id, name: 'sample.hwpx', source }) } }]));
  return w;
}

/** A read_concept the plugin refuses: its code and its message. */
async function noRead(w: World, scope: Any, code: string, want: RegExp) {
  const r = await read(w, scope);
  assert.equal(r.error, code, JSON.stringify(r));
  assert.match(r.summary, want);
}

/** The source of a paragraph as read_concept gives it in json. */
const src = async (w: World, id: string): Promise<string> => (await read(w, { target: `src:${id}` })).json.src[0].xml;

/** Writes the file from what the screen reads, checks it, and reads it again. */
async function saved(w: World): Promise<{ model: Model; bytes: Uint8Array; screen: Any }> {
  const { json } = await read(w);
  const out = writeHwpx(pkg0, json as Model);
  const v = validateHwpx(out.bytes, { original: pkg0.zip.bytes });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.ok(!v.problems.some((p) => p.code === 'lineseg_kept'), JSON.stringify(v.problems));
  return { model: readModel(openPackage(out.bytes), { file: 'f', name: 'n' }), bytes: out.bytes, screen: json };
}
const part = (bytes: Uint8Array, name: string) => { const zip = readZip(bytes); return new TextDecoder().decode(entryData(zip, zip.entries.find((e) => e.name === name)!)); };
const tables = (m: Model) => Object.values(m.items).filter((x): x is TableItem => x.type === 'table');
const paraText = (m: Model | Any, start: string) => Object.entries(m.items as Record<string, ParaItem>).find(([, x]) => x.type === 'para' && textOf(x).startsWith(start));

/** The cells (hp:tc) of some XML, and the last row (hp:tr). */
const cellsOf = (xml: string) => [...xml.matchAll(/<hp:tc [\s\S]*?<\/hp:tc>/g)].map((m) => m[0]);
const lastRow = (xml: string) => { const at = xml.lastIndexOf('<hp:tr>'); return xml.slice(at, xml.indexOf('</hp:tr>', at) + 8); };
/** The edits that add a fourth row to the table of the test file: its third column is a cell over rows 2 and 3, which then also covers row 4. */
function addRow(xml: string, spanned = true) {
  const row = lastRow(xml);
  const copy = row.replaceAll('rowAddr="2"', 'rowAddr="3"').replace('칸 2-0', '새 칸 3-0').replace('칸 2-1', '새 칸 3-1');
  return [{ old: 'rowCnt="3"', new: 'rowCnt="4"' }, ...(spanned ? [{ old: '<hp:cellSpan colSpan="1" rowSpan="2"/>', new: '<hp:cellSpan colSpan="1" rowSpan="3"/>' }] : []), { old: row, new: row + copy }];
}

test('reading the source: a body paragraph with its table, a cell paragraph, a note paragraph, and the definitions they use', async () => {
  const w = await start();
  const r = await read(w, { target: 'src:pa5' });
  assert.match(r.text, /^HWPX document "sample.hwpx"/);
  assert.match(r.text, /\nSource of pa5, as it is now: OWPML XML without the line layout, which Hangul makes again\. .* It holds table tb1 \(hp:tbl id="103694312", cells ce1 to ce7\)\.\n<hp:p id="1397871144" paraPrIDRef="0"/);
  assert.doesNotMatch(r.text, /linesegarray/);
  assert.match(r.text, /\nHeader definitions it uses \(header\.xml, read only; .*\):\n<hh:charPr id="0" /);
  assert.match(r.text, /\n<hh:paraPr id="0" [\s\S]*\n<hh:borderFill id="3" /);
  assert.equal(r.scopeLabel, 'Source of pa5');
  assert.deepEqual(r.records, ['pa5']);
  const xml = r.json.src[0].xml as string;
  assert.ok(xml.startsWith('<hp:p id="1397871144"') && xml.endsWith('</hp:p>') && xml.includes('<hp:tbl id="103694312"'));
  // the formats it names, its style, and the border fills those name (charPr 0 has border fill 2)
  assert.deepEqual(Object.keys(r.json.src[0].header), ['charPr 0', 'paraPr 0', 'style 0', 'borderFill 2', 'borderFill 3']);
  // a table, a cell or a picture gives the paragraph that holds it; a paragraph in a cell or a note has its own
  for (const t of ['tb1', 'ce4']) assert.equal(await src(w, t), xml);
  const cell = await read(w, { target: 'src:pa6' });
  assert.match(cell.text, /\nSource of pa6 in cell ce1 of table tb1, as it is now/);
  assert.equal(cell.json.src[0].xml, '<hp:p id="155555737" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>칸 0-0</hp:t></hp:run></hp:p>');
  const pic = await read(w, { target: 'src:im1' });
  assert.match(pic.text, /Source of pa15, the paragraph that holds picture im1, .* It holds picture im1 \(hp:pic id="80521324"\)\./);
  const note = await read(w, { targets: ['src:pa17', 'src:bx1'] });
  assert.match(note.text, /Source of pa17 in the footnote bx1, as it is now/);
  assert.match(note.text, /Source of pa16, the paragraph that holds the footnote bx1, .* It holds footnote bx1\./);
  assert.match(note.text, /<hh:style id="\d+" type="PARA" name="각주"/);
  // a section is not a paragraph, and an unknown id is not there
  await noRead(w, { target: 'src:sec1' }, 'INVALID_INPUT', /src: takes a paragraph, table, cell, picture or note id, and sec1 is a section/);
  await noRead(w, { target: 'src:pa999' }, 'TARGET_NOT_FOUND', /There is no "pa999"/);
  // a source read together with a plain scope
  const both = await read(w, { targets: ['pa3', 'src:pa3'] });
  assert.match(both.text, /\(pa3\) .*\n[\s\S]*Source of pa3, as it is now/);
  await w.storage.close();
});

test('the json the screen draws from leaves out the source from the file, and keeps the source an operation made', async () => {
  const w = await start();
  let { json } = await read(w);
  assert.equal(json.items.pa1.x, undefined);
  assert.equal(json.items.doc1.defs, undefined);
  assert.ok(!Object.values(json.items as Record<string, Any>).some((x) => x.type === 'defs'));
  // nothing changed: the screen's writer gives the original file
  assert.deepEqual(writeHwpx(pkg0, json).bytes, pkg0.zip.bytes);
  await one(w, 'src.patch', { para: 'pa5', edits: addRow(await src(w, 'pa5')) });
  ({ json } = await read(w));
  assert.equal(typeof json.items.pa5.x, 'string');
  assert.deepEqual(json.items.pa5.src, { part: 'Contents/section0.xml', path: '', at: 'pa5' });
  const tb = json.items.pa5.runs.find((x: Any) => x.o === 'table').ids[0];
  assert.deepEqual(json.items[tb].src, { part: 'Contents/section0.xml', path: 'run[0]/tbl[0]', at: 'pa5' });
  await w.storage.close();
});

test('src.set with the source as it is changes nothing, and the file stays the same byte for byte', async () => {
  const w = await start();
  for (const id of ['pa1', 'pa5', 'pa6', 'pa15', 'pa16', 'pa17']) {
    const xml = await src(w, id);
    const r = await one(w, 'src.set', { para: id, xml });
    assert.match(r.summary, /^The source of .* was already this XML\. Nothing changed\.$/);
    const p = await one(w, 'src.patch', { para: id, edits: [{ old: xml.slice(0, 20), new: xml.slice(0, 20) }] });
    assert.match(p.summary, /Nothing changed/);
  }
  assert.deepEqual((await saved(w)).bytes, pkg0.zip.bytes);
  await w.storage.close();
});

test('adding a row by copying one: the records, read_concept, the saved file, and Undo in one step', async () => {
  const w = await start();
  const first = await read(w);
  const r = await one(w, 'src.patch', { para: 'pa5', edits: addRow(await src(w, 'pa5')) });
  assert.match(r.summary, /^Replaced the source of pa5 with one paragraph \(pa5\), holding table tb\d+ \(4 by 3\)\.$/);
  const { text, json } = await read(w);
  assert.match(text, /\(pa5\) ⟦table tb\d+, 4 by 3⟧\n {4}⟦table tb\d+⟧ 4 rows by 3 columns:\n/);
  assert.match(text, /ce\d+ row 2-4, column 3:\n/);
  assert.match(text, /ce\d+ row 4, column 1: \(pa\d+\) 새 칸 3-0\n/);
  // the old table and its cells are gone, and the new ones hang from pa5
  assert.equal(json.items.tb1, undefined);
  const t = tables(json)[0];
  assert.deepEqual([t.rows, t.cols, t.cells.length, t.in], [4, 3, 9, 'pa5']);
  // the screen's writer: the new table, checked, and read again
  const s = await saved(w);
  const back = tables(s.model)[0];
  assert.deepEqual([back.rows, back.cells.length], [4, 9]);
  assert.ok(paraText(s.model, '새 칸 3-1'));
  const sec = part(s.bytes, 'Contents/section0.xml');
  assert.match(sec, /<hp:tbl id="103694312" [^>]*rowCnt="4" colCnt="3"/);
  // only the changed paragraph and the 9 paragraphs of its cells lost their line layout; Hangul makes it again
  assert.equal(sec.split('<hp:linesegarray>').length, part(pkg0.zip.bytes, 'Contents/section0.xml').split('<hp:linesegarray>').length - 10);
  // a paragraph inside the new table changes like any other, with para.set and with its own source
  const [nid] = paraText(json, '새 칸 3-0')!;
  await one(w, 'para.set', { para: nid, text: '바꾼 새 칸' });
  const [cid] = paraText(json, '새 칸 3-1')!;
  await one(w, 'src.patch', { para: cid, edits: [{ old: '새 칸 3-1', new: '고친 칸 3-1' }] });
  const s2 = await saved(w);
  assert.ok(paraText(s2.model, '바꾼 새 칸') && paraText(s2.model, '고친 칸 3-1'));
  assert.equal(tables(s2.model)[0].rows, 4);
  await w.storage.close();
  // Undo (the person's, on the screen) takes each step back in one: the same three steps, sent by the person
  const h = await start();
  for (const [op, input] of [['src.patch', { para: 'pa5', edits: addRow(await src(h, 'pa5')) }], ['para.set', { para: nid, text: '바꾼 새 칸' }], ['src.patch', { para: cid, edits: [{ old: '새 칸 3-1', new: '고친 칸 3-1' }] }]] as Array<[string, Any]>) {
    ok(await h.apply(h.human, await h.latest(), [{ op, input }]));
  }
  assert.ok(paraText((await read(h, null, 'human')).json, '고친 칸 3-1'));
  const undos = new Undos(h.engine);
  for (const k of [1, 2]) assert.equal((await undos.undo(h.human, { requestId: `u${k}`, base: await h.latest(), instance: 'p1' })).ok, true);
  assert.equal(tables((await read(h, null, 'human')).json)[0].rows, 4);
  assert.equal((await undos.undo(h.human, { requestId: 'u3', base: await h.latest(), instance: 'p1' })).ok, true);
  assert.equal((await read(h, null, 'human')).text, first.text);
  await h.storage.close();
});

test('merging two cells, and the tables the checks refuse', async () => {
  const w = await start();
  const xml = await src(w, 'pa5');
  const cells = cellsOf(xml);
  const [a, b] = [cells.find((c) => c.includes('rowAddr="2"') && c.includes('colAddr="0"'))!, cells.find((c) => c.includes('rowAddr="2"') && c.includes('colAddr="1"'))!];
  const merged = a.replace('<hp:cellSpan colSpan="1" rowSpan="1"/>', '<hp:cellSpan colSpan="2" rowSpan="1"/>');
  // the merged cell keeps the width of one cell: the row is narrower than the others
  await no(w, 'src.patch', { para: 'pa5', edits: [{ old: a + b, new: merged }] }, /The table id 103694312 has rows of different widths: the cellSz widths of the cells over row 2 add up to 28347 and over row 0 to 42520\. A merged cell is as wide as the cells it covers together/);
  // a span over a cell that is still there, and a row left without its cells
  await no(w, 'src.patch', { para: 'pa5', edits: [{ old: '<hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="14173" height="282"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>', new: '<hp:cellSpan colSpan="2" rowSpan="1"/><hp:cellSz width="14173" height="282"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>' }] }, /has two cells over row 2, column 2\. A merged cell takes the places of the cells it covers/);
  await no(w, 'src.patch', { para: 'pa5', edits: addRow(xml, false) }, /has no cell at row 3, column 2\. Every place of the grid needs one cell/);
  await no(w, 'src.patch', { para: 'pa5', edits: [{ old: 'rowCnt="3"', new: 'rowCnt="4"' }] }, /says rowCnt="4" but has 3 rows \(hp:tr\)/);
  await no(w, 'src.patch', { para: 'pa5', edits: [{ old: '<hp:cellAddr colAddr="0" rowAddr="1"/>', new: '<hp:cellAddr colAddr="0" rowAddr="2"/>' }] }, /has the cell at row 2, column 0 in row 1: the rowAddr of a cell is the number of its hp:tr/);
  await no(w, 'src.patch', { para: 'pa5', edits: [{ old: '<hp:sz width="42520"', new: '<hp:sz width="40000"' }] }, /is 40000 wide \(hp:sz width\) but its rows are 42520 wide/);
  // with the width of both cells it is taken
  const r = await one(w, 'src.patch', { para: 'pa5', edits: [{ old: a + b, new: merged.replace('<hp:cellSz width="14174"', '<hp:cellSz width="28347"') }] });
  assert.match(r.summary, /holding table tb\d+ \(3 by 3\)/);
  const { text } = await read(w);
  assert.match(text, /ce\d+ row 3, column 1-2: \(pa\d+\) 칸 2-0\n/);
  assert.doesNotMatch(text, /칸 2-1/);
  const s = await saved(w);
  assert.equal(tables(s.model)[0].cells.length, 6);
  await w.storage.close();
});

test('header: new definitions with new: names get ids after the file\'s, go into header.xml, and the screen knows how they look', async () => {
  const w = await start();
  const r0 = await read(w, { target: 'src:pa2' });
  const xml = r0.json.src[0].xml as string;
  const c0 = r0.json.src[0].header['charPr 0'] as string;
  const big = c0.replace(/height="\d+"/, 'height="2000"').replace(/textColor="#[0-9A-Fa-f]{6}"/, 'textColor="#0000FF"');
  const r = await one(w, 'src.patch', { para: 'pa2', edits: [{ old: '<hp:run charPrIDRef="11">', new: '<hp:run charPrIDRef="new:big">' }], header: { 'new:big': big } });
  assert.match(r.summary, /^Replaced the source of pa2 with one paragraph \(pa2\)\. Added to header\.xml: charPr 12 for new:big\.$/);
  const { text, json } = await read(w);
  assert.match(text, /c12 = 20 pt blue/);
  assert.deepEqual(json.items.doc1.charPrs['12'], { ...json.items.doc1.charPrs['0'], size: 20, color: '#0000FF' });
  assert.ok(json.items.doc1.charLooks['12']);
  assert.match(json.items.doc1.added.charPr['12'], /^<hh:charPr id="12" height="2000"/);
  // read again, the source names the new id, and the definition is there
  const again = await read(w, { target: 'src:pa2' });
  assert.match(again.json.src[0].xml, /<hp:run charPrIDRef="12">/);
  assert.equal(again.json.src[0].header['charPr 12'], json.items.doc1.added.charPr['12']);
  // a format changed after it gets the next id; the file has both
  await one(w, 'text.format', { para: 'pa3', bold: true });
  const s = await saved(w);
  const head = part(s.bytes, 'Contents/header.xml');
  assert.match(head, /<hh:charProperties itemCnt="14">/);
  assert.match(head, /<hh:charPr id="12" height="2000"[\s\S]*<hh:charPr id="13" /);
  assert.equal(s.model.items[(s.model.items.d0 as Any).charPrs ? 'd0' : 'd0'] !== undefined, true);
  const [, p2] = paraText(s.model, '첫 문단')!;
  assert.deepEqual(p2.runs.map((x) => x.cp), ['0', '9', '10', '12']);
  assert.equal((s.model.items.d0 as Any).charPrs['12'].size, 20);
  assert.ok(xml.includes('charPrIDRef="11"'));
  // a paragraph format and a border fill the same way, one naming the other
  const pf = r0.json.src[0].header['paraPr 0'] as string;
  const tbl = await read(w, { target: 'src:pa5' });
  const bf = (tbl.json.src[0].header['borderFill 3'] as string).replace('<hc:fillBrush>', '<hc:fillBrush>').replace(/<hh:leftBorder type="[A-Z_]+"/, '<hh:leftBorder type="DOUBLE_SLIM"');
  const pr = await one(w, 'src.patch', { para: 'pa3', edits: [{ old: 'paraPrIDRef="0"', new: 'paraPrIDRef="new:centered"' }], header: { 'new:centered': pf.replace(/horizontal="[A-Z]+"/g, 'horizontal="CENTER"') } });
  assert.match(pr.summary, /Added to header\.xml: paraPr \d+ for new:centered/);
  const fr = await one(w, 'src.patch', { para: 'pa5', edits: [{ old: 'borderFillIDRef="3" noAdjust', new: 'borderFillIDRef="new:frame" noAdjust' }], header: { 'new:frame': bf } });
  assert.match(fr.summary, /Added to header\.xml: borderFill 4 for new:frame/);
  const s2 = await saved(w);
  assert.match(part(s2.bytes, 'Contents/header.xml'), /<hh:borderFills itemCnt="4">/);
  assert.equal(tables(s2.model)[0].bf, '4');
  await w.storage.close();
});

test('a format changed in the work and not saved yet shows as new:9~bold=true, and src.set turns it into a format of header.xml', async () => {
  const w = await start();
  await one(w, 'text.format', { para: 'pa6', bold: true });
  const xml = await src(w, 'pa5');
  assert.match(xml, /<hp:run charPrIDRef="new:0~bold=true"><hp:t>칸 0-0<\/hp:t><\/hp:run>/);
  assert.match((await read(w, { target: 'src:pa5' })).text, /A charPrIDRef such as "new:9~bold=true" is a format changed in this work and not saved yet/);
  // as it is: nothing changes
  assert.match((await one(w, 'src.set', { para: 'pa5', xml })).summary, /Nothing changed/);
  const r = await one(w, 'src.patch', { para: 'pa5', edits: [{ old: '칸 1-1', new: '칸 일-일' }] });
  assert.match(r.summary, /Added to header\.xml: charPr 12 for new:0~bold=true/);
  assert.match(await src(w, 'pa5'), /<hp:run charPrIDRef="12"><hp:t>칸 0-0<\/hp:t>/);
  const s = await saved(w);
  const [, cell] = paraText(s.model, '칸 0-0')!;
  assert.equal(cell.runs[0].cp, '12');
  assert.equal((s.model.items.d0 as Any).charPrs['12'].bold, true);
  await w.storage.close();
});

test('ids: new objects get an id and an instid when the XML leaves them out, and ids that clash are refused', async () => {
  const w = await start();
  const table = await src(w, 'pa5');
  const copy = table.replace(' id="103694312"', '');
  const r = await one(w, 'src.set', { para: 'pa3', xml: [await src(w, 'pa3'), copy] });
  assert.match(r.summary, /^Replaced the source of pa3 with 2 paragraphs \(pa\d+ to pa\d+\), holding table tb\d+ \(3 by 3\)\. Gave 1 object id that the XML left out\.$/);
  const { text } = await read(w);
  // two paragraphs in place of one: both get new ids
  assert.match(text, /\n {2}\(pa22\) 특수 문자 [^\n]*\n {2}\(pa23\) ⟦table tb2, 3 by 3⟧\n/);
  assert.equal((text.match(/⟦table tb\d+, 3 by 3⟧/g) ?? []).length, 2);
  // the new id is after the largest one of the document
  const ids = [...part((await saved(w)).bytes, 'Contents/section0.xml').matchAll(/<hp:tbl [^>]*?\bid="(\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['103694313', '103694312']);
  // a copy that keeps the id of another object, and two objects with one id
  await no(w, 'src.set', { para: 'pa4', xml: table.replace('103694312', '80521324') }, /id="80521324" is used by another object of the document\. Leave id out of new objects/);
  await no(w, 'src.set', { para: 'pa4', xml: table }, /id="103694312" is used by another object of the document/);
  const xml5 = await src(w, 'pa5');
  await no(w, 'src.set', { para: 'pa5', xml: xml5.replace('</hp:tbl></hp:run>', `</hp:tbl>${xml5.slice(xml5.indexOf('<hp:tbl '), xml5.indexOf('</hp:tbl>') + 9)}</hp:run>`) }, /Two objects in the XML have id="103694312"\. A copy of an object needs its own id/);
  // a picture copied without its id and instid gets both; one floats, the other sits in the line
  const pic = await src(w, 'pa15');
  const one15 = pic.slice(pic.indexOf('<hp:pic '), pic.indexOf('</hp:pic>') + 9);
  const p = await one(w, 'src.patch', { para: 'pa15', edits: [{ old: one15, new: one15 + one15.replace(' id="80521324"', '').replace(' instid="80521324"', '').replace('treatAsChar="1"', 'treatAsChar="0"') }] });
  assert.match(p.summary, /holding picture im\d+, picture im\d+\. Gave 1 object id and 1 instid that the XML left out\./);
  const sec = part((await saved(w)).bytes, 'Contents/section0.xml');
  assert.match(sec, /<hp:pic [^>]* id="103694314" instid="80521325">[\s\S]*?<hp:pos treatAsChar="0"/);
  await w.storage.close();
});

test('the first paragraph of a section keeps its page settings; new page settings make the pages Hangul ended not known', async () => {
  const w = await start();
  const xml = await src(w, 'pa1');
  const r = await one(w, 'src.patch', { para: 'pa1', edits: [{ old: 'HWPX 시험 문서', new: 'HWPX 시험 문서 (고침)' }] });
  assert.match(r.summary, /^Replaced the source of pa1 with one paragraph \(pa1\)\.$/);
  let { json } = await read(w);
  assert.equal(json.items.sec1.body, 65762);
  const secPr = xml.slice(xml.indexOf('<hp:secPr'), xml.indexOf('</hp:secPr>') + 11);
  await no(w, 'src.patch', { para: 'pa1', edits: [{ old: secPr, new: '' }] }, /pa1 is the first paragraph of its section and holds its page settings \(hp:secPr\)\. Keep them in the first paragraph of the XML, once/);
  await no(w, 'src.set', { para: 'pa1', xml: [await src(w, 'pa1'), await src(w, 'pa1')] }, /Keep them in the first paragraph of the XML, once/);
  await no(w, 'src.patch', { para: 'pa3', edits: [{ old: '<hp:t>', new: `${secPr}<hp:t>` }] }, /Only the first paragraph of a section holds page settings/);
  const colPr = /<hp:colPr [^>]*\/>/.exec(xml)![0];
  await no(w, 'src.patch', { para: 'pa1', edits: [{ old: colPr, new: '' }] }, /The paragraph has 1 column settings \(hp:colPr\) and the XML 0\. Keep them as they are/);
  // wider margins: the text area is not the one Hangul laid the pages out in
  await one(w, 'src.patch', { para: 'pa1', edits: [{ old: 'top="5668" bottom="4252"', new: 'top="8504" bottom="4252"' }] });
  ({ json } = await read(w));
  assert.equal(json.items.sec1.body, undefined);
  const s = await saved(w);
  assert.match(part(s.bytes, 'Contents/section0.xml'), /<hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="8504" bottom="4252"\/>/);
  await w.storage.close();
});

test('refusals: XML that is not well formed, not paragraphs, other prefixes, missing definitions and pictures, sizes, and src.patch pieces', async () => {
  const w = await start();
  const xml = await src(w, 'pa3');
  const cases: Array<[string, Any, RegExp, string?]> = [
    ['src.set', { para: 'pa3', xml: xml.replace('</hp:run>', '') }, /^xml is not well-formed XML: The end tag <\/hp:p> does not match <hp:run> \(line 1, column \d+\)/],
    ['src.set', { para: 'pa3', xml: '<hp:run charPrIDRef="0"/>' }, /xml has <hp:run> at the top\. src\.set takes paragraphs \(hp:p\)/],
    ['src.set', { para: 'pa3', xml: `텍스트${xml}` }, /xml has text outside the paragraphs: "텍스트"/],
    ['src.set', { para: 'pa3', xml: `<!-- note -->${xml}` }, /xml holds <! or <\?/],
    ['src.set', { para: 'pa3', xml: xml.replace('<hp:t>', '<zz:t>').replace('</hp:t>', '</zz:t>') }, /the prefix of <zz:t> is not one the document declares \(ha, hp, hp10, hs, hc, hh, hhs, hm, hpf, dc, opf, ooxmlchart, hwpunitchar, epub, config\)/],
    ['src.set', { para: 'pa3', xml: xml.replace('<hp:p ', '<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" ') }, /declares xmlns:hp\. Leave namespace declarations out/],
    ['src.set', { para: 'pa3', xml: xml.replace('charPrIDRef="0"', 'charPrIDRef="99"') }, /<hp:run> has charPrIDRef="99", but the document has no character format \(charPr\) 99/],
    ['src.set', { para: 'pa3', xml: xml.replace('paraPrIDRef="0"', 'paraPrIDRef="77"') }, /no paragraph format \(paraPr\) 77/],
    ['src.patch', { para: 'pa15', edits: [{ old: 'BIN0001', new: 'BIN0009' }] }, /binaryItemIDRef="BIN0009", but the document has no picture \(binary item\) BIN0009\. A picture can use only the pictures the document holds\. To put in a new one, add the PNG or JPEG file with add_file and use pic\.add/],
    ['src.set', { para: 'pa3', xml: xml.replace('charPrIDRef="0"', 'charPrIDRef="new:nothing"') }, /charPrIDRef="new:nothing" is not defined\. Define new:nothing in header/],
    ['src.set', { para: 'pa3', xml: xml.replace('id="', 'zOrder="new:x" id="') }, /has zOrder="new:x"\. A new: name goes only in an attribute that names/],
    ['src.set', { para: 'pa3', xml: '<hp:p id="0" paraPrIDRef="0" styleIDRef="0"></hp:p>' }, /The XML has a paragraph without a run \(hp:run\)/],
    ['src.set', { para: 'pa3', xml: xml.replace('<hp:t>', '<hp:t>\u0001') }, /holds the character U\+0001, which XML does not allow/],
    ['src.set', { para: 'pa3', xml: 'x'.repeat(1_000_001) }, /One src\.set takes at most 1,000,000 characters of XML/, 'RESOURCE_LIMIT'],
    ['src.set', { para: 'pa3', xml: [] }, /xml is the XML of the new paragraph/],
    ['src.set', { para: 'pa3', xml }, /src\.set does not take as/, undefined],
    ['src.set', { para: 'sec1', xml }, /para must be a paragraph id such as "pa3"; sec1 is a section/],
    ['src.set', { para: 'pa3', xml, header: { red: '<hh:charPr/>' } }, /Each name in header is new: and up to 40 letters/],
    ['src.set', { para: 'pa3', xml, header: { 'new:s': '<hh:style id="0"/>' } }, /header "new:s" is <hh:style>\. header adds character formats \(hh:charPr\), paragraph formats \(hh:paraPr\) and border fills/],
    ['src.set', { para: 'pa3', xml, header: { 'new:c': '<hh:charPr id="0" height="1000"/>' } }, /header "new:c" is not used: no attribute of the XML names it/],
    ['src.set', { para: 'pa3', xml: xml.replace('paraPrIDRef="0"', 'paraPrIDRef="new:c"'), header: { 'new:c': '<hh:charPr id="0" height="1000"/>' } }, /paraPrIDRef="new:c" names new:c, which is a charPr, not a paraPr/],
    ['src.set', { para: 'pa3', xml: xml.replace('charPrIDRef="0"', 'charPrIDRef="new:c"'), header: { 'new:c': '<hh:charPr id="0" height="1000" borderFillIDRef="9"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr>' } }, /header "new:c": <hh:charPr> has borderFillIDRef="9", but the document has no border fill \(borderFill\) 9/],
    ['src.set', { para: 'pa3', xml: xml.replace('charPrIDRef="0"', 'charPrIDRef="new:c"'), header: { 'new:c': '<hh:charPr id="0" height="1000" borderFillIDRef="2"><hh:fontRef hangul="0" latin="7" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr>' } }, /fontRef has latin="7", but the document has no LATIN font 7/],
    ['src.patch', { para: 'pa3', edits: [{ old: '없는 글', new: 'x' }] }, /edits\[0\]\.old is not in the source of pa3: "없는 글"\. Read it with read_concept scope "src:pa3"/, 'TARGET_NOT_FOUND'],
    ['src.patch', { para: 'pa3', edits: [{ old: '"0"', new: '"0"' }] }, /edits\[0\]\.old is in the source of pa3 more than once/],
    ['src.patch', { para: 'pa3', edits: [{ old: 'x' }] }, /edits\[0\] is \{ old, new \}, two texts/],
    ['src.patch', { para: 'pa3', edits: [] }, /edits is a list of \{ old, new \}/],
  ];
  for (const [op, input, want, code] of cases) await no(w, op, input, want, code ?? 'INVALID_INPUT', want.source.includes('does not take as') ? '$x' : undefined);
  await w.storage.close();
});

test('a work opened without the source: the text operations work, the source ones say why they do not', async () => {
  const w = await start(false);
  const { json } = await read(w);
  assert.equal(json.items.doc1.defs, undefined);
  await noRead(w, { target: 'src:pa3' }, 'INVALID_STATE', /opened without its source XML/);
  await no(w, 'src.patch', { para: 'pa3', edits: [{ old: 'a', new: 'b' }] }, /opened without its source XML/, 'INVALID_STATE');
  await one(w, 'para.set', { para: 'pa3', text: '고친 글' });
  assert.ok(paraText((await saved(w)).model, '고친 글'));
  await w.storage.close();
});

test('doc.load takes what the reader makes, and refuses records that only an operation makes', async () => {
  const model = readModel(pkg0, { file: 'file-1', name: 'sample.hwpx' });
  const doc = model.items[model.doc!] as Any;
  const load = async (m: Model) => { const w = await world('sqlite::memory:', [hwpx]); const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file; const r = await send(w, [{ op: 'doc.load', input: { model: { ...m, items: { ...m.items, [m.doc!]: { ...m.items[m.doc!], file: f.id } } } } }]); await w.storage.close(); return r; };
  ok(await load(model));
  const bad = (change: (m: Any) => void) => { const m = JSON.parse(JSON.stringify(model)); change(m); return m as Model; };
  for (const [what, m] of [
    ['a paragraph made from XML (src.at)', bad((m) => { m.items.p1.src.at = 'p1'; })],
    ['definitions an operation added', bad((m) => { m.items[m.doc].added = { charPr: { 12: '<hh:charPr id="12"/>' } }; })],
    ['a source that is not text', bad((m) => { m.items.p1.x = 5; })],
    ['definitions without their namespaces', bad((m) => { delete m.items[doc.defs].ns; })],
  ] as Array<[string, Model]>) assert.equal((await load(m)).ok, false, what);
});
