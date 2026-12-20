// The operations, the reading and the picks, on the real core and its isolated runner (QuickJS). After each
// operation the screen's writer makes the HWPX file from what read_concept gives the screen, the checker looks at
// it, and the reader reads it again to see the change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { FIXTURE, fixtureBytes, paraWith, textOf, withParaLooks } from './hwpx/fixture.ts';
import type { CellItem, Model, ParaItem } from './hwpx/model.ts';
import { openPackage, type Pkg, readModel } from './hwpx/read.ts';
import { validateHwpx } from './hwpx/validate.ts';
import { writeHwpx } from './hwpx/write.ts';
import { entryData, readZip } from './hwpx/zip.ts';
import { hwpx } from './load.ts';

type Any = Record<string, any>;
const call = (method: string, args: unknown[]) => runner.call(hwpx, method as 'describe', args as []) as any;
const snap = async (w: World): Promise<StateSnapshot> => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w.ai.participant)), 'p1');
const read = async (w: World, scope: Any | null = null) => call('project', [await snap(w), scope, []]);
const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
const one = async (w: World, op: string, input: Any, as?: string) => ok(await send(w, [{ op, input, ...(as ? { as } : {}) }]));
/** Refused, with nothing changed. */
async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT') {
  const before = await w.latest();
  const f = fail(await send(w, [{ op, input }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input)}`);
  assert.doesNotMatch(f.summary, /undefined|\[object|NaN/, f.summary);
  assert.equal(await w.latest(), before);
}

const pkg0: Pkg = openPackage(fixtureBytes());

async function start(): Promise<World> {
  const w = await world('sqlite::memory:', [hwpx]);
  const files = new WorkFiles(w.engine, w.reads);
  const f = (await files.add(w.ai, FIXTURE, 'sample.hwpx')).file;
  ok(await send(w, [{ op: 'doc.load', input: { model: readModel(pkg0, { file: f.id, name: 'sample.hwpx' }) } }]));
  return w;
}

/** Writes the file from what the screen reads, checks it, and reads it again. */
async function saved(w: World): Promise<{ model: Model; bytes: Uint8Array; screen: Model }> {
  const { json } = await read(w);
  const out = writeHwpx(pkg0, json as Model);
  const v = validateHwpx(out.bytes, { original: pkg0.zip.bytes });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.ok(!v.problems.some((p) => p.code === 'lineseg_kept'), JSON.stringify(v.problems));
  return { model: readModel(openPackage(out.bytes), { file: 'f', name: 'n' }), bytes: out.bytes, screen: json };
}
const texts = (m: Model) => Object.values(m.items).filter((x): x is ParaItem => x.type === 'para').map(textOf);

test('loading: records in document order, read_concept with ids, formats and objects, and the json the screen writes from', async () => {
  const w = await start();
  const { text, json } = await read(w);
  assert.equal(json.doc, 'doc1');
  assert.deepEqual(json.items.doc1.sections, ['sec1', 'sec2']);
  assert.deepEqual(json.items.sec1.paras.slice(0, 3), ['pa1', 'pa2', 'pa3']);
  assert.match(text, /^HWPX document "sample.hwpx" \(doc1\) from the work file file-1/);
  assert.match(text, /2 sections, 21 paragraphs \(10 of them in tables, notes or boxes\), 1 table, 1 picture, 1 footnote\./);
  assert.match(text, /Kept in the file as they are, not shown as text: 1 number\./);
  assert.match(text, /\nFormats \(.*\): c0 = 10 pt 함초롬바탕 \(most of the text, not marked\); c3 = 9 pt 함초롬바탕; c8 = 16 pt bold 함초롬바탕; c9 = 10 pt bold 함초롬바탕; c10 = 10 pt italic 함초롬바탕; c11 = 10 pt red 함초롬바탕\.\n/);
  assert.match(text, /\n {2}\(pa1\) ⟦c8⟧HWPX 시험 문서\n/);
  assert.match(text, /\(pa2\) 첫 문단입니다\. ⟦c9⟧굵은 글자⟦c10⟧ 그리고 기울임⟦c11⟧ 빨간색\n/);
  assert.match(text, /\(pa4\) 탭⟦tab⟧다음과 줄⟦br⟧바꿈이 있는 문단/);
  assert.match(text, /\(pa5\) ⟦table tb1, 3 by 3⟧\n {4}⟦table tb1⟧ 3 rows by 3 columns:\n {6}ce1 row 1, column 1-2:\n {8}\(pa6\) 칸 0-0\n {8}\(pa7\) 칸 0-1\n {6}ce2 row 1, column 3: \(pa8\) 칸 0-2\n/);
  assert.match(text, /ce5 row 2-3, column 3:\n/);
  assert.match(text, /\(pa15\) ⟦picture im1, 2\.0 cm by 1\.5 cm⟧/);
  assert.match(text, /\(pa16\) 각주가 달린 문단입니다\.⟦footnote bx1⟧\n {4}⟦footnote bx1⟧:\n {6}\(pa17 style "각주"\) ⟦number⟧⟦c3⟧각주의 글입니다\./);
  // the footnote paragraph of the test file has no line layout, so whether Hangul ended a page after it is not known
  assert.match(text, /Section 2 \(sec2\):\n {2}⟦page 2\?⟧\n {2}\(pa19\) \n {2}\(pa20\) 둘째 구역/);
  assert.match(text, /\n2 pages where a person started them \(each section and each page break\), and the pages Hangul ended where the text ran over, from the line layout in the file: ⟦page N⟧ marks where page N starts, ⟦Hangul page N ends⟧ where Hangul ended page N, and ⟦cut by the page end⟧ a paragraph or table Hangul cut at a page end\./);
  assert.doesNotMatch(text, /⟦page 1⟧/);
  assert.doesNotMatch(text, /section settings|\$~/);
  // the screen writes from json: nothing changed gives the original file
  assert.deepEqual(writeHwpx(pkg0, json).bytes, pkg0.zip.bytes);
  await no(w, 'doc.load', { model: json }, /already loaded/, 'INVALID_STATE');
});

test('loading refuses a model that does not hang together, and a file that is not in the work', async () => {
  const w = await world('sqlite::memory:', [hwpx]);
  const model = readModel(pkg0, { file: 'file-9', name: 'x.hwpx' });
  await no(w, 'doc.load', { model }, /file-9 is not a file of this work/, 'TARGET_NOT_FOUND');
  const files = new WorkFiles(w.engine, w.reads);
  const f = (await files.add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const good = readModel(pkg0, { file: f.id, name: 'x.hwpx' });
  const broken = JSON.parse(JSON.stringify(good));
  broken.items.p1.in = 's1';
  await no(w, 'doc.load', { model: broken }, /p1 does not point back to s0/);
  const loose = JSON.parse(JSON.stringify(good));
  loose.items.zz = { ...loose.items.p1 };
  await no(w, 'doc.load', { model: loose }, /zz is not part of the document/);
  const pageBroken = JSON.parse(JSON.stringify(good));
  pageBroken.items.p2.pageBreak = 'yes';
  await no(w, 'doc.load', { model: pageBroken }, /the para p2 is not valid/);
  // how tables look: optional, but of the right shape when it is there
  const looks: Array<[string, (m: Any) => void, RegExp]> = [
    ['a fill that is not a color', (m) => { m.items.d0.borderFills['3'].fill = 'navy'; }, /the doc d0 is not valid/],
    ['a line with a width that is text', (m) => { m.items.d0.borderFills['3'].l = ['SOLID', '1 mm', '#000000']; }, /the doc d0 is not valid/],
    ['an unknown side', (m) => { m.items.d0.borderFills['3'].diagonal = ['SOLID', 0.1, '#000000']; }, /the doc d0 is not valid/],
    ['border fills that are a list', (m) => { m.items.d0.borderFills = []; }, /the doc d0 is not valid/],
    ['a table width below one', (m) => { m.items.t0.w = 0; }, /the table t0 is not valid/],
    ['margins of three numbers', (m) => { m.items.t0.pad = [1, 2, 3]; }, /the table t0 is not valid/],
    ['a cell alignment that is not known', (m) => { m.items.c0.va = 'middle'; }, /the cell c0 is not valid/],
    ['vertical text that is false', (m) => { m.items.c0.vert = false; }, /the cell c0 is not valid/],
    ['a border fill id that is a number', (m) => { m.items.c0.bf = 3; }, /the cell c0 is not valid/],
    // how paragraphs and characters look: optional too, and of the right shape
    ['margins of two numbers', (m) => { m.items.d0.paraLooks['0'].m = [1, 2]; }, /the doc d0 is not valid/],
    ['a margin that is not whole', (m) => { m.items.d0.paraLooks['0'].m = [1, 2, 0.5]; }, /the doc d0 is not valid/],
    ['a line spacing kind in small letters', (m) => { m.items.d0.paraLooks['0'].ls = ['percent', 160]; }, /the doc d0 is not valid/],
    ['a heading of an unknown kind', (m) => { m.items.d0.paraLooks['0'].hd = ['x', '1', 0]; }, /the doc d0 is not valid/],
    ['a heading level past 9', (m) => { m.items.d0.paraLooks['0'].hd = ['n', '1', 10]; }, /the doc d0 is not valid/],
    ['an unknown key of a paragraph look', (m) => { m.items.d0.paraLooks['0'].align = 'CENTER'; }, /the doc d0 is not valid/],
    ['a font index past the list', (m) => { m.items.d0.charLooks['0'].fn = [5]; }, /the doc d0 is not valid/],
    ['a width past 200 percent', (m) => { m.items.d0.charLooks['0'].ra = 500; }, /the doc d0 is not valid/],
    ['a highlight that is not a color', (m) => { m.items.d0.charLooks['0'].sh = 'yellow'; }, /the doc d0 is not valid/],
    ['an unknown script', (m) => { m.items.d0.charLooks['0'].va = 'super'; }, /the doc d0 is not valid/],
    ['fonts that are not a list', (m) => { m.items.d0.fonts = { 0: 'Batang' }; }, /the doc d0 is not valid/],
    ['a number level of two values', (m) => { m.items.d0.numberings = { 1: [['DIGIT', '^1.']] }; }, /the doc d0 is not valid/],
    ['eleven number levels', (m) => { m.items.d0.numberings = { 1: Array.from({ length: 11 }, () => ['DIGIT', '^1.', 1]) }; }, /the doc d0 is not valid/],
    ['an empty bullet', (m) => { m.items.d0.bullets = { 1: '' }; }, /the doc d0 is not valid/],
    ['an outline numbering that is a number', (m) => { m.items.s0.outline = 1; }, /the sec s0 is not valid/],
  ];
  for (const [what, spoil, want] of looks) {
    const bad = JSON.parse(JSON.stringify(readModel(pkg0, { file: f.id, name: 'x.hwpx' })));
    spoil(bad);
    const f2 = fail(await send(w, [{ op: 'doc.load', input: { model: bad } }]), 'INVALID_INPUT');
    assert.match(f2.summary, want, what);
  }
  await no(w, 'para.set', { para: 'pa1', text: 'x' }, /No HWPX file is loaded yet/, 'INVALID_STATE');
  // a model read before the screen drew tables (no border fills, no sizes) still loads
  const old = JSON.parse(JSON.stringify(readModel(pkg0, { file: f.id, name: 'x.hwpx' })));
  delete old.items.d0.borderFills;
  for (const it of Object.values(old.items) as Any[]) for (const k of ['bf', 'w', 'h', 'pad', 'va', 'vert']) if (it.type === 'table' || it.type === 'cell') delete it[k];
  // nor how paragraphs and characters look
  for (const k of ['paraLooks', 'charLooks', 'numberings', 'bullets', 'fonts']) delete old.items.d0[k];
  ok(await send(w, [{ op: 'doc.load', input: { model: old } }]));
  ok(await send(w, [{ op: 'doc.load', input: { model: good, replace: true } }]));
  // and the new fields reach the screen as they were read
  const loaded = (await read(w)).json as Any;
  const cell = (Object.values(loaded.items) as Any[]).find((x) => x.type === 'cell' && x.row === 0 && x.col === 0)!;
  assert.deepEqual([cell.bf, cell.w, cell.h, cell.va], ['3', 28347, 282, 'center']);
  assert.deepEqual(Object.keys(loaded.items[loaded.doc].borderFills), ['3']);
  assert.deepEqual(loaded.items[loaded.doc].paraLooks['10'], { m: [0, 0, -1310], ls: ['PERCENT', 130] });
  // another file replaces the first one
  ok(await send(w, [{ op: 'doc.load', input: { model: good, replace: true } }]));
  const { json } = await read(w);
  assert.equal(Object.values(json.items).filter((x: any) => x.type === 'doc').length, 1);
});

test('read_concept names the number or bullet in front of a paragraph apart from its text, and a new paragraph takes the next number', async () => {
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const looks = withParaLooks();
  ok(await send(w, [{ op: 'doc.load', input: { model: readModel(openPackage(looks), { file: f.id, name: 'sample.hwpx' }) } }]));
  const { text } = await read(w);
  assert.match(text, /\n {2}\(pa2 numbered "1\."\) 첫 문단입니다\. /);
  assert.match(text, /\n {2}\(pa3 numbered "1-다\)"\) 특수 문자/);
  assert.match(text, /\n {8}\(pa7 bullet "●"\) 칸 0-1\n/);
  assert.match(text, /\(pa\d+ numbered "가\."\) 둘째 구역의 첫 문단입니다\./);
  // the text the AI edits has no number: para.set keeps it out, and the screen draws it in front
  await one(w, 'para.insert', { after: 'pa2', text: '새 문단' });
  const after = (await read(w)).text;
  assert.match(after, /\(pa2 numbered "1\."\) 첫 문단입니다\..*\n {2}\(pa\d+ numbered "2\."\) ⟦c11⟧새 문단\n {2}\(pa3 numbered "2-다\)"\)/);
  assert.match(after, /\(pa\d+ numbered "3\."\) 각주가 달린/);
});

test('para.set: only the changed part is new, formats stay, and the file says so', async () => {
  const w = await start();
  const r = await one(w, 'para.set', { para: 'pa2', text: '첫 문단을 고쳤습니다. 굵은 글자 그리고 기울임 빨간색' });
  assert.equal(r.summary, 'Changed the text of pa2 from "첫 문단입니다. 굵은 글자 그리고 기울임 빨간색" to "첫 문단을 고쳤습니다. 굵은 글자 그리고 기울임 빨간색".');
  await one(w, 'para.set', { para: 'pa4', text: '줄⟦br⟧바꿈과⟦tab⟧탭' });
  await one(w, 'para.set', { para: 'pa9', text: '칸의 문단도 됩니다' });
  const { model } = await saved(w);
  const [, p] = paraWith(model, '첫 문단을');
  assert.deepEqual(p.runs.map((x) => [x.cp, x.t]), [['0', '첫 문단을 고쳤습니다. '], ['9', '굵은 글자'], ['10', ' 그리고 기울임'], ['11', ' 빨간색']]);
  assert.ok(texts(model).includes('줄\n바꿈과\t탭'));
  assert.ok(texts(model).includes('칸의 문단도 됩니다'));
  assert.match((await read(w, { target: 'pa4' })).text, /\(pa4\) 줄⟦br⟧바꿈과⟦tab⟧탭/);
  await no(w, 'para.set', { para: 'pa99', text: 'x' }, /There is no paragraph "pa99"/, 'TARGET_NOT_FOUND');
  await no(w, 'para.set', { para: 'ce1', text: 'x' }, /Use cell\.set/);
  await no(w, 'para.set', { para: 'pa2', text: '⟦c9⟧굵게' }, /Leave it out: marks in ⟦ ⟧ show formats and objects.*text\.format/);
  await no(w, 'para.set', { para: 'pa5', text: 'x ⟦table tb1, 3 by 3⟧' }, /Leave it out/);
  await no(w, 'para.set', { para: 'pa2', text: 'a\u0007b' }, /control character U\+0007/);
  await no(w, 'para.set', { para: 'pa2', text: 'x'.repeat(20_001) }, /at most 20,000 characters/);
  await no(w, 'para.set', { para: 'pa2', text: 'x', extra: 1 }, /does not take extra/);
});

test('para.insert and para.remove, in a section and in a cell', async () => {
  const w = await start();
  const r = ok(await send(w, [{ op: 'para.insert', as: '$a', input: { after: 'pa3', text: ['하나', '둘'] } }]));
  assert.match(r.summary, /^Added 2 paragraphs pa\d+ to pa\d+ after pa3\.$/);
  await one(w, 'para.insert', { before: 'pa20', text: '제목처럼', like: 'pa1' });
  await one(w, 'para.insert', { after: 'pa6', text: '칸에 넣은 문단' });
  await one(w, 'para.remove', { para: ['pa18', 'pa7'] });
  await no(w, 'para.insert', { before: 'pa1', text: 'x' }, /first paragraph of its section and holds the page settings/, 'INVALID_STATE');
  await no(w, 'para.remove', { para: 'pa1' }, /holds the page settings/, 'INVALID_STATE');
  await no(w, 'para.remove', { para: 'pa8' }, /Cell ce2 must keep one paragraph/, 'INVALID_STATE');
  await no(w, 'para.insert', { after: 'pa3', before: 'pa4', text: 'x' }, /takes after or before/);
  const { model } = await saved(w);
  const all = texts(model);
  const at = (s: string) => all.indexOf(s);
  assert.ok(at('특수 문자 & < > " \' 도 들어갑니다.') < at('하나') && at('하나') < at('둘') && at('둘') < at('탭\t다음과 줄\n바꿈이 있는 문단'));
  assert.ok(!all.includes('마지막 문단입니다.') && !all.includes('칸 0-1'));
  const [, title] = paraWith(model, '제목처럼');
  assert.equal(title.runs[0].cp, '8');
  const cell = Object.values(model.items).find((x): x is CellItem => x.type === 'cell' && x.row === 0 && x.col === 0)!;
  assert.deepEqual(cell.paras.map((id) => textOf(model.items[id] as ParaItem)), ['칸 0-0', '칸에 넣은 문단']);
  // removing the paragraph of the table removes the table and its cells
  const r2 = await one(w, 'para.remove', { para: 'pa5' });
  assert.match(r2.summary, /with what they held \(table\)/);
  const { json } = await read(w);
  assert.equal(Object.values(json.items).filter((x: any) => x.type === 'table' || x.type === 'cell').length, 0);
  assert.ok(!texts((await saved(w)).model).some((t) => t.startsWith('칸')));
});

test('cell.set reuses the paragraphs of a cell, adds or removes the rest', async () => {
  const w = await start();
  await one(w, 'cell.set', { cell: 'ce1', text: '하나만' });
  await one(w, 'cell.set', { cell: 'ce2', text: ['첫째', '둘째'] });
  await no(w, 'cell.set', { cell: 'pa1', text: 'x' }, /pa1 is not a table cell/);
  await no(w, 'cell.set', { cell: 'ce99', text: 'x' }, /There is no cell "ce99"/, 'TARGET_NOT_FOUND');
  const { model } = await saved(w);
  const cells = Object.values(model.items).filter((x): x is CellItem => x.type === 'cell');
  const of = (row: number, col: number) => cells.find((c) => c.row === row && c.col === col)!.paras.map((id) => textOf(model.items[id] as ParaItem));
  assert.deepEqual(of(0, 0), ['하나만']);
  assert.deepEqual(of(0, 2), ['첫째', '둘째']);
  assert.deepEqual(of(1, 1), ['칸 1-1']);
});

test('text.format: a match, an occurrence, offsets, a cell and a whole table, written as new formats in header.xml', async () => {
  const w = await start();
  const r = await one(w, 'text.format', { para: 'pa2', match: '문단', bold: true, color: 'blue' });
  assert.equal(r.summary, 'Made 1 place of "문단" in pa2 bold, #0000FF.');
  await one(w, 'text.format', { para: 'pa20', from: 0, to: 2, size: 14, underline: true });
  await one(w, 'text.format', { cell: 'ce4', italic: true });
  await one(w, 'text.format', { table: 'tb1', size: 9 });
  await one(w, 'text.format', { para: 'pa2', match: '굵은', bold: true });
  await no(w, 'text.format', { para: 'pa2', match: '없는 글', bold: true }, /"없는 글" is not in pa2, which says/, 'TARGET_NOT_FOUND');
  await no(w, 'text.format', { para: 'pa2', bold: 'yes' }, /bold is true or false/);
  await no(w, 'text.format', { para: 'pa2', size: 0 }, /size is the letter size in points/);
  await no(w, 'text.format', { para: 'pa2', color: 'teal' }, /color is a color such as/);
  await no(w, 'text.format', { para: 'pa2' }, /needs at least one of/);
  await no(w, 'text.format', { para: 'pa2', from: 5, to: 99, bold: true }, /0 <= from < to <= /);
  const { text } = await read(w, { target: 'pa2' });
  assert.match(text, /\(pa2\) 첫 ⟦c0\+bold\+#0000FF⟧문단⟦c0⟧입니다\. ⟦c9⟧굵은 글자/);
  assert.match(text, /c0\+bold\+#0000FF = 10 pt bold blue/);
  const { model, bytes } = await saved(w);
  const doc = model.items[model.doc!];
  if (doc.type !== 'doc') throw new Error('no doc');
  const fmt = (p: ParaItem) => p.runs.filter((x) => x.t).map((x) => { const c = doc.charPrs[x.cp]; return `${x.t}:${c.size}${c.bold ? 'b' : ''}${c.italic ? 'i' : ''}${c.underline ? 'u' : ''}${c.color}`; });
  assert.deepEqual(fmt(paraWith(model, '첫 문단')[1]), ['첫 :10#000000', '문단:10b#0000FF', '입니다. :10#000000', '굵은 글자:10b#000000', ' 그리고 기울임:10i#000000', ' 빨간색:10#FF0000']);
  assert.deepEqual(fmt(paraWith(model, '둘째 구역')[1]), ['둘째:14u#000000', ' 구역의 첫 문단입니다.:10#000000']);
  assert.deepEqual(fmt(paraWith(model, '칸 1-1')[1]), ['칸 1-1:9i#000000']);
  assert.deepEqual(fmt(paraWith(model, '칸 0-0')[1]), ['칸 0-0:9#000000']);
  assert.ok(validateHwpx(bytes).ok);
});

test('page.break: on and off, read_concept marks the pages, and the file changes only the attribute', async () => {
  const w = await start();
  const r = await one(w, 'page.break', { para: ['pa15', 'pa18'] });
  assert.equal(r.summary, '2 paragraphs now start a new page: pa15, pa18.');
  assert.equal((await one(w, 'page.break', { para: 'pa15', on: true })).summary, 'pa15 already started a new page.');
  const { text } = await read(w);
  assert.match(text, /\n4 pages where a person started them/);
  assert.match(text, /\n {2}⟦page 2⟧\n {2}\(pa15\) ⟦picture im1/);
  // after the footnote paragraph, which has no line layout, the numbers only count the lines shown
  assert.match(text, /\n {2}⟦page 3\?⟧\n {2}\(pa18\) 마지막/);
  assert.match(text, /Section 2 \(sec2\):\n {2}⟦page 4\?⟧\n {2}\(pa19\)/);
  // a scope keeps the numbers of the whole document
  assert.match((await read(w, { target: 'pa18' })).text, /\n⟦page 3\?⟧\n\(pa18\) 마지막/);
  assert.equal((await one(w, 'page.break', { para: 'pa18', on: false })).summary, 'pa18 now has no page break.');
  assert.doesNotMatch((await read(w)).text, /⟦page 4/);
  await no(w, 'page.break', { para: 'pa1' }, /pa1 is the first paragraph of its section, and a section already starts a new page/, 'INVALID_STATE');
  await no(w, 'page.break', { para: 'pa19' }, /first paragraph of its section/, 'INVALID_STATE');
  await no(w, 'page.break', { para: ['pa2', 'pa9'] }, /pa9 in cell ce3 is not in the body of a section.*not in a table cell/, 'INVALID_STATE');
  await no(w, 'page.break', { para: 'pa17' }, /pa17 in the footNote bx1 is not in the body of a section/, 'INVALID_STATE');
  await no(w, 'page.break', { para: 'ce1' }, /must be a paragraph id/);
  await no(w, 'page.break', { para: 'pa99' }, /There is no paragraph "pa99"/, 'TARGET_NOT_FOUND');
  await no(w, 'page.break', { para: 'pa2', on: 'yes' }, /on is true to start a new page/);
  await no(w, 'page.break', { para: 'pa2', at: 1 }, /does not take at/);
  const { model, bytes, screen } = await saved(w);
  assert.equal((screen.items.pa15 as ParaItem).pageBreak, true);
  assert.equal(paraWith(model, '각주가 달린')[1].pageBreak, undefined);
  assert.equal(Object.values(model.items).filter((x) => x.type === 'para' && x.pageBreak).length, 1);
  // only the start tag of pa15 differs from the original, and its line layout stays
  const sec = (b: Uint8Array) => { const z = readZip(b); return new TextDecoder().decode(entryData(z, z.entries.find((e) => e.name === 'Contents/section0.xml')!)); };
  const old = sec(pkg0.zip.bytes);
  const now = sec(bytes);
  assert.equal(now.replace(/pageBreak="1"/, 'pageBreak="0"'), old);
  assert.equal(now.split('pageBreak="1"').length, 2);
});

test('text.replace changes every place and keeps the formats around them', async () => {
  const w = await start();
  const r = await one(w, 'text.replace', { find: '칸', with: 'Cell' });
  assert.match(r.summary, /^Replaced 9 places of "칸" with "Cell" in 9 paragraphs: /);
  await one(w, 'text.replace', { find: '문단', with: 'paragraph', in: 'sec2' });
  await no(w, 'text.replace', { find: 'nowhere', with: 'x' }, /"nowhere" is not in the document/, 'TARGET_NOT_FOUND');
  await no(w, 'text.replace', { find: '', with: 'x' }, /cannot be empty/);
  const { model } = await saved(w);
  assert.ok(texts(model).includes('Cell 2-2'));
  assert.ok(texts(model).includes('둘째 구역의 첫 paragraph입니다.'));
  assert.ok(texts(model).includes('마지막 문단입니다.'));
});

test('scopes: a section, a table, a cell, a range of paragraphs, a picture; unknown ones are refused', async () => {
  const w = await start();
  const sec = await read(w, { target: 'sec2' });
  assert.match(sec.text, /Section 2 \(sec2\):\n {2}⟦page 2\?⟧\n {2}\(pa19\) \n {2}\(pa20\) 둘째/);
  assert.equal(sec.scopeLabel, 'Section sec2');
  assert.deepEqual(sec.records, ['sec2', 'pa19', 'pa20', 'pa21']);
  assert.match((await read(w, { target: 'tb1' })).text, /In paragraph pa5:\n {2}⟦table tb1⟧ 3 rows by 3 columns:/);
  assert.match((await read(w, { target: 'ce5' })).text, /Cell ce5 of table tb1:\n {2}ce5 row 2-3, column 3:\n {4}\(pa11\) 칸 1-2\n {4}\(pa12\) 칸 2-2/);
  const range = await read(w, { target: 'pa2..pa4' });
  assert.match(range.text, /Paragraphs pa2 to pa4 \(3 paragraphs\):\n {2}\(pa2\)[^\n]*\n {2}\(pa3\)[^\n]*\n {2}\(pa4\)/);
  assert.match((await read(w, { target: 'im1' })).text, /Picture im1 in paragraph pa15: 2\.0 cm by 1\.5 cm, in the line, BinData\/BIN0001\.png\./);
  assert.deepEqual((await read(w, { targets: ['pa1', 'pa2'] })).records, ['pa1', 'pa2']);
  assert.equal((await read(w, { target: 'nope' })).error, 'TARGET_NOT_FOUND');
  assert.match((await read(w, { target: 'pa2..pa8' })).summary, /not a range of paragraphs/);
});

test('a long document stops at the read limit and says how to read the rest', async () => {
  const w = await world('sqlite::memory:', [hwpx]);
  const files = new WorkFiles(w.engine, w.reads);
  const f = (await files.add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const model = readModel(pkg0, { file: f.id, name: 'long.hwpx' });
  const sec = model.items.s1 as { paras: string[] };
  const like = model.items.p20 as ParaItem;
  for (let k = 0; k < 900; k += 1) { model.items[`x${k}`] = { ...like, runs: [{ ...like.runs[0], t: `Line ${k} ${'text '.repeat(16)}` }] }; sec.paras.push(`x${k}`); }
  ok(await send(w, [{ op: 'doc.load', input: { model } }]));
  const { text } = await read(w);
  assert.ok(text.length < 62_000, String(text.length));
  const m = /\.\.\. and ([\d,]+) more paragraphs not shown, from (pa\d+)\. Read them with read_concept and a scope: a section id, a table id, or a range of paragraphs such as "(pa\d+)\.\.(pa\d+)"\./.exec(text);
  assert.ok(m, text.slice(-300));
  assert.equal(m[3], m[2]);
  assert.match((await read(w, { target: `${m[2]}..${m[4]}` })).text, new RegExp(`\\(${m[4]}\\) Line 899`));
});

test('picks: paragraphs, cells, tables, pictures and a piece of text, as the AI reads them, also after a change', async () => {
  const w = await start();
  const selection = { v: 1, items: [
    { kind: 'text', id: 'pa2', from: 9, to: 14, text: '굵은 글자' },
    { kind: 'para', id: 'pa16', text: '각주가 달린 문단입니다.' },
    { kind: 'cell', id: 'ce3' },
    { kind: 'table', id: 'tb1' },
    { kind: 'pic', id: 'im1' },
    { kind: 'para', id: 'pa99', text: 'gone' },
  ] };
  const d = call('describeSelection', [await snap(w), { selection, redrawn: null }]);
  assert.deepEqual(d.targets, ['pa2', 'pa16', 'ce3', 'tb1', 'im1']);
  assert.deepEqual(d.gone, ['pa99']);
  assert.match(d.text, /^The person picked 6 places in the HWPX document "sample\.hwpx" \(doc1\)\./);
  assert.match(d.text, /- The text "굵은 글자", characters 9 to 14 of paragraph pa2 in section 1\. To change only it, use text\.format with para "pa2" and match "굵은 글자"/);
  assert.match(d.text, /- A cell of table tb1\. Use cell\.set[^\n]*\nCell ce3 of table tb1:\n {2}ce3 row 2, column 1: \(pa9\) 칸 1-0/);
  assert.match(d.text, /- Paragraph pa99, which is not in the document any more \(it said "gone"\)\./);
  await one(w, 'para.set', { para: 'pa2', text: '앞에 더한 글. 첫 문단입니다. 굵은 글자 그리고 기울임 빨간색' });
  const after = call('describeSelection', [await snap(w), { selection, redrawn: null }]);
  assert.match(after.text, /it is not there any more: the paragraph changed after the pick; the same text is now at 18/);
  assert.equal(call('describeSelection', [await snap(w), { selection: { v: 1, items: [] }, redrawn: null }]).error, 'INVALID_INPUT');
});

test('saved files: the screen lists the file it saved, and the list can be cleared', async () => {
  const w = await start();
  const r = await one(w, 'output.add', { file: 'file-1', name: 'sample (edited).hwpx' });
  assert.match(r.summary, /^Saved "sample \(edited\)\.hwpx" as ex1 \(file-1\)\.$/);
  assert.match((await read(w)).text, /Saved files: ex1 "sample \(edited\)\.hwpx" \(file-1\)\./);
  await no(w, 'output.add', { file: 'file-5', name: 'x' }, /file-5 is not a file of this work/, 'TARGET_NOT_FOUND');
  await one(w, 'output.remove', { output: 'ex1' });
  assert.doesNotMatch((await read(w)).text, /Saved files/);
});

test('describe: the examples of the operations go through one after another, and no name starts with core.', async () => {
  const d = call('describe', []);
  assert.equal(d.id, 'rawdev.hwpx');
  assert.ok(d.aiGuide.length < 6000);
  assert.doesNotMatch(JSON.stringify(d), /[가-힣—·]/);
  const w = await start();
  const order = ['para.set', 'text.format', 'text.replace', 'cell.set', 'para.insert', 'page.break', 'page.push', 'src.set', 'src.patch', 'para.remove'];
  assert.deepEqual(d.operations.map((o: Any) => o.op).filter((op: string) => !op.startsWith('output.')).sort(), [...order, 'pic.add'].sort());
  for (const op of order) for (const step of d.operations.find((o: Any) => o.op === op).example) ok(await send(w, [step]));
  for (const o of d.operations) assert.ok(!o.op.startsWith('core.'));
  await saved(w);
  // pic.add takes a PNG or JPEG file of the work: its example with the PNG of the test file as that file
  const png = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-logic-')), 'picture.png');
  fs.writeFileSync(png, entryData(pkg0.zip, pkg0.zip.entries.find((e) => e.name === 'BinData/BIN0001.png')!));
  const file = (await new WorkFiles(w.engine, w.reads).add(w.ai, png, 'picture.png')).file.id;
  for (const step of d.operations.find((o: Any) => o.op === 'pic.add').example) ok(await send(w, [{ ...step, input: { ...step.input, file } }]));
});
