// New pictures (pic.add) on the real core and its runner: the size it takes, the records, the file the screen's writer
// makes with the picture in BinData and content.hpf, Undo, the refusals, and where a floating picture sits (read from
// the file, in read_concept and on the screen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zlibSync } from 'fflate';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot, Undos } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { entries, FIXTURE, fixtureBytes } from './hwpx/fixture.ts';
import type { DocItem, Model, PicItem } from './hwpx/model.ts';
import { HwpxError, openPackage, readModel } from './hwpx/read.ts';
import { validateHwpx } from './hwpx/validate.ts';
import { writeHwpx } from './hwpx/write.ts';
import { crc32 } from './hwpx/zip.ts';
import { hwpx } from './load.ts';

type Any = any; // eslint-disable-line
const call = (method: string, args: unknown[]) => runner.call(hwpx, method as 'describe', args as []) as Any;
const snap = async (w: World, who: 'ai' | 'human' = 'ai'): Promise<StateSnapshot> => pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w[who].participant)), 'p1');
const read = async (w: World, scope: Any | null = null, who: 'ai' | 'human' = 'ai') => call('project', [await snap(w, who), scope, []]);
const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
const one = async (w: World, op: string, input: Any) => ok(await send(w, [{ op, input }]));
async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT', as?: string) {
  const before = await w.latest();
  const f = fail(await send(w, [{ op, input, ...(as ? { as } : {}) }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input).slice(0, 300)}`);
  assert.doesNotMatch(f.summary, /undefined|\[object|NaN/, f.summary);
  assert.equal(await w.latest(), before);
}

/** A real PNG of w by h pixels, gray. */
function png(w: number, h: number): Uint8Array {
  const chunk = (kind: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(kind), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, w);
  new DataView(head.buffer).setUint32(4, h);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = new Uint8Array((w + 1) * h).fill(128);
  for (let y = 0; y < h; y += 1) rows[y * (w + 1)] = 0;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlibSync(rows)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** The start of a JPEG of 64 by 32 pixels: enough for AIC to know it and its size. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x02, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b]);

const pkg0 = openPackage(fixtureBytes());
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-pic-'));
const FILES: Array<[string, Uint8Array]> = [['small.png', png(16, 12)], ['wide.png', png(1000, 500)], ['photo.jpg', JPEG], ['moving.gif', GIF], ['notes.txt', new TextEncoder().encode('not a picture\n')]];
for (const [name, bytes] of FILES) fs.writeFileSync(path.join(dir, name), bytes);

/** The test file loaded, and the work files: small.png, wide.png, photo.jpg, moving.gif and notes.txt by name, and their bytes by file id. */
async function start(): Promise<{ w: World; f: Record<string, string>; bytes: Map<string, Uint8Array> }> {
  const w = await world('sqlite::memory:', [hwpx]);
  const files = new WorkFiles(w.engine, w.reads);
  const doc = (await files.add(w.ai, FIXTURE, 'sample.hwpx')).file;
  const f: Record<string, string> = {};
  const bytes = new Map<string, Uint8Array>();
  for (const [name, b] of FILES) { const id = (await files.add(w.ai, path.join(dir, name), name)).file.id; f[name] = id; bytes.set(id, b); }
  ok(await send(w, [{ op: 'doc.load', input: { model: readModel(pkg0, { file: doc.id, name: 'sample.hwpx' }) } }]));
  return { w, f, bytes };
}

/** Writes the file from what the screen reads with the pictures it reads from the work, checks it, and reads it again. */
async function saved(w: World, pictures: Map<string, Uint8Array>, who: 'ai' | 'human' = 'ai'): Promise<{ model: Model; bytes: Uint8Array; screen: Any; changed: string[] }> {
  const { json } = await read(w, null, who);
  const out = writeHwpx(pkg0, json as Model, { pictures });
  const v = validateHwpx(out.bytes, { original: pkg0.zip.bytes });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  return { model: readModel(openPackage(out.bytes), { file: 'f', name: 'n' }), bytes: out.bytes, screen: json, changed: out.report.changed };
}
const text = (bytes: Uint8Array, name: string) => new TextDecoder().decode(entries(bytes).get(name));
const pics = (m: Model | Any) => Object.entries(m.items as Record<string, PicItem>).filter(([, x]) => x.type === 'pic');
const docOf = (m: Model | Any) => m.items[m.doc] as DocItem;

test('pic.add: a PNG of the work in a new paragraph, the records, read_concept, and the saved file with BinData and content.hpf', async () => {
  const { w, f, bytes } = await start();
  const before = await read(w);
  const r = await one(w, 'pic.add', { para: 'pa3', file: f['small.png'] });
  assert.match(r.summary, new RegExp(`^Added the picture im2 \\(${f['small.png']} as BIN0002, 0\\.4 cm by 0\\.3 cm, in the line\\) in a new paragraph pa22 after pa3\\. To place, wrap or size it, read "src:im2" and change it with src\\.patch\\.$`));
  const { text: t, json } = await read(w);
  assert.match(t, /\n {2}\(pa3\) [^\n]*\n {2}\(pa22\) ⟦picture im2, 0\.4 cm by 0\.3 cm⟧\n {2}\(pa4\) /);
  assert.match(t, /, 2 pictures/);
  // the document keeps the work file of the picture, not its bytes; the new paragraph keeps its source
  assert.deepEqual(docOf(json).bins.BIN0002, { href: 'BinData/BIN0002.png', type: 'image/png', file: f['small.png'] });
  assert.equal(json.items.im2.bin, 'BIN0002');
  assert.deepEqual([json.items.im2.width, json.items.im2.height], [16 * 75, 12 * 75]);
  assert.deepEqual(json.items.pa22.src, { part: 'Contents/section0.xml', path: '', at: 'pa22' });
  assert.match((await read(w, { target: 'im2' })).text, new RegExp(`Picture im2 in paragraph pa22: 0\\.4 cm by 0\\.3 cm, in the line, BinData/BIN0002\\.png from the work file ${f['small.png']}, put in by pic\\.add\\.`));
  // its source, as Hangul writes a picture: new id and instid after the ones in use, the size at 96 pixels an inch
  const src = (await read(w, { target: 'src:im2' })).json.src[0].xml as string;
  assert.match(src, /^<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:pic id="103694313" zOrder="2" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" [^>]* instid="80521325" /);
  assert.match(src, /<hp:orgSz width="1200" height="900"\/><hp:curSz width="1200" height="900"\/>.*<hc:img binaryItemIDRef="BIN0002" .*<hp:pos treatAsChar="1" .*<\/hp:pic><hp:t\/><\/hp:run><\/hp:p>$/);
  // the saved file: the picture in BinData, an item in content.hpf, the paragraph in the section; everything else as it was
  const s = await saved(w, bytes);
  const out = entries(s.bytes);
  assert.deepEqual(out.get('BinData/BIN0002.png'), bytes.get(f['small.png']));
  assert.match(text(s.bytes, 'Contents/content.hpf'), /<opf:item id="BIN0001" href="BinData\/BIN0001\.png" media-type="image\/png" isEmbeded="1"\/>.*<opf:item id="BIN0002" href="BinData\/BIN0002\.png" media-type="image\/png" isEmbeded="1"\/><\/opf:manifest>/);
  assert.equal(text(s.bytes, 'Contents/content.hpf'), text(pkg0.zip.bytes, 'Contents/content.hpf').replace('</opf:manifest>', '<opf:item id="BIN0002" href="BinData/BIN0002.png" media-type="image/png" isEmbeded="1"/></opf:manifest>'));
  assert.ok(text(s.bytes, 'Contents/section0.xml').includes(src));
  assert.deepEqual(s.changed.sort(), ['BinData/BIN0002.png', 'Contents/content.hpf', 'Contents/section0.xml', 'Preview/PrvText.txt']);
  for (const [name, b] of entries(pkg0.zip.bytes)) if (!s.changed.includes(name)) assert.deepEqual(out.get(name), b, name);
  // read again: the picture is a picture of the file now
  const [, back] = pics(s.model).find(([, x]) => x.bin === 'BIN0002')!;
  assert.deepEqual([back.width, back.height, back.float], [1200, 900, undefined]);
  assert.deepEqual(docOf(s.model).bins.BIN0002, { href: 'BinData/BIN0002.png', type: 'image/png' });
  // a picture put in and taken out again is not written
  await one(w, 'para.remove', { para: 'pa22' });
  const gone = await saved(w, new Map());
  assert.ok(!entries(gone.bytes).has('BinData/BIN0002.png'));
  assert.equal(text(gone.bytes, 'Contents/content.hpf'), text(pkg0.zip.bytes, 'Contents/content.hpf'));
  assert.equal((await read(w)).text, before.text);
  await w.storage.close();
});

test('pic.add: the size: narrower to fit the page or a cell, or the cm given; a JPEG; the same file twice is one picture of the file', async () => {
  const { w, f, bytes } = await start();
  // 1000 pixels are 75,000 HWP units, wider than the text area of the page (42,520)
  const r = await one(w, 'pic.add', { para: 'pa3', file: f['wide.png'] });
  assert.match(r.summary, /15\.0 cm by 7\.5 cm, in the line, made narrower to fit the page\)/);
  let { json } = await read(w);
  assert.deepEqual([json.items.im2.width, json.items.im2.height], [42520, 21260]);
  // in a cell: its width less its inner margins
  const c = await one(w, 'pic.add', { para: 'pa6', file: f['wide.png'] });
  assert.match(c.summary, /made narrower to fit its cell\) in a new paragraph pa\d+ after pa6/);
  ({ json } = await read(w));
  const cell = json.items.ce1;
  const [, inCell] = pics(json).find(([, x]) => json.items[x.in].in === 'ce1')!;
  assert.equal(inCell.width, cell.w - (cell.pad ?? json.items.tb1.pad)[0] - (cell.pad ?? json.items.tb1.pad)[1]);
  assert.equal(Object.keys(docOf(json).bins).length, 2, 'the same file is one picture of the file');
  // the width or the height in cm, the other side keeping the shape; a floating one
  const g = await one(w, 'pic.add', { para: 'pa4', file: f['photo.jpg'], height: 2, inline: false });
  assert.match(g.summary, /as BIN0003, 4\.0 cm by 2\.0 cm, floating, with the text above and below it\)/);
  ({ json } = await read(w));
  assert.deepEqual(docOf(json).bins.BIN0003, { href: 'BinData/BIN0003.jpg', type: 'image/jpg', file: f['photo.jpg'] });
  const s = await saved(w, bytes);
  const out = entries(s.bytes);
  assert.deepEqual([...out.keys()].filter((k) => k.startsWith('BinData/')), ['BinData/BIN0001.png', 'BinData/BIN0002.png', 'BinData/BIN0003.jpg']);
  assert.match(text(s.bytes, 'Contents/content.hpf'), /<opf:item id="BIN0003" href="BinData\/BIN0003\.jpg" media-type="image\/jpg" isEmbeded="1"\/>/);
  const [, jpg] = pics(s.model).find(([, x]) => x.bin === 'BIN0003')!;
  // 2 cm is 5,669 HWP units, and the picture is twice as wide as high
  assert.deepEqual([jpg.width, jpg.height, jpg.float?.wrap], [11338, 5669, 'TOP_AND_BOTTOM']);
  // the writer refuses to write without the bytes, or with bytes that are not the picture
  assert.throws(() => writeHwpx(pkg0, s.screen, { pictures: new Map() }), (e: unknown) => e instanceof HwpxError && e.reason === 'missing_picture');
  assert.throws(() => writeHwpx(pkg0, s.screen, { pictures: new Map([...bytes].map(([k]) => [k, GIF])) }), (e: unknown) => e instanceof HwpxError && e.reason === 'bad_picture');
  await w.storage.close();
});

test('pic.add refusals: no such file, not PNG or JPEG, no such paragraph, sizes and options', async () => {
  const { w, f } = await start();
  const cases: Array<[Any, RegExp, string?, string?]> = [
    [{ para: 'pa3', file: 'file-99' }, /file-99 is not a file of this work\. Add the PNG or JPEG file with add_file first/, 'TARGET_NOT_FOUND'],
    [{ para: 'pa3', file: 'BIN0001' }, /file is the id of a PNG or JPEG file of this work, such as "file-7", which add_file gives/],
    [{ para: 'pa3', file: f['moving.gif'] }, /\("moving\.gif"\) is image\/gif, not a PNG or JPEG picture/],
    [{ para: 'pa3', file: f['notes.txt'] }, /\("notes\.txt"\) is text\/plain[^,]*, not a PNG or JPEG picture/],
    [{ para: 'pa999', file: f['small.png'] }, /There is no paragraph "pa999"/, 'TARGET_NOT_FOUND'],
    [{ para: 'tb1', file: f['small.png'] }, /para must be a paragraph id such as "pa3"; tb1 is a table/],
    [{ para: 'pa3', file: f['small.png'], width: 0 }, /width is the width of the picture in cm, from 0\.1 to 500/],
    [{ para: 'pa3', file: f['small.png'], height: '3cm' }, /height is the height of the picture in cm/],
    [{ para: 'pa3', file: f['small.png'], inline: 'no' }, /inline is true \(the default/],
    [{ para: 'pa3', file: f['small.png'], at: 'end' }, /pic\.add does not take at\. It takes: para, file, width, height, inline/],
    [{ para: 'pa3', file: f['small.png'] }, /pic\.add does not take as/, undefined, '$p'],
  ];
  for (const [input, want, code, as] of cases) await no(w, 'pic.add', input, want, code ?? 'INVALID_INPUT', as);
  await w.storage.close();
});

test('pic.add is one step for Undo, and the person\'s Undo takes it back whole', async () => {
  const { w, f } = await start();
  const first = await read(w);
  ok(await w.apply(w.human, await w.latest(), [{ op: 'pic.add', input: { para: 'pa16', file: f['small.png'] } }]));
  assert.equal(pics((await read(w, null, 'human')).json).length, 2);
  const undos = new Undos(w.engine);
  assert.equal((await undos.undo(w.human, { requestId: 'u1', base: await w.latest(), instance: 'p1' })).ok, true);
  const after = await read(w, null, 'human');
  assert.equal(after.text, first.text);
  assert.deepEqual(docOf(after.json).bins, docOf(first.json).bins);
  await w.storage.close();
});

test('a floating picture: read from the file, said in read_concept, kept when saved', async () => {
  const { w, f, bytes } = await start();
  await one(w, 'pic.add', { para: 'pa3', file: f['small.png'] });
  // the AI lets the new picture float at the right of its paragraph, with the text beside it
  const xml = (await read(w, { target: 'src:im2' })).json.src[0].xml as string;
  const pos = /<hp:pos [^>]*\/>/.exec(xml)![0];
  const r = await one(w, 'src.patch', { para: 'pa22', edits: [{ old: 'textWrap="TOP_AND_BOTTOM"', new: 'textWrap="SQUARE"' }, { old: pos, new: pos.replace('treatAsChar="1"', 'treatAsChar="0"').replace('horzAlign="LEFT"', 'horzAlign="RIGHT"').replace('horzOffset="0"', 'horzOffset="2835"').replace('vertOffset="0"', 'vertOffset="4294966969"') }, { old: '<hp:outMargin left="0" right="0" top="0" bottom="0"/>', new: '<hp:outMargin left="283" right="283" top="0" bottom="0"/>' }] });
  assert.match(r.summary, /holding picture im\d+/);
  const { text: t, json } = await read(w);
  const [id, pic] = pics(json).find(([, x]) => x.bin === 'BIN0002')!;
  assert.deepEqual(pic.float, { wrap: 'SQUARE', v: ['PARA', 'TOP', -327], h: ['PARA', 'RIGHT', 2835], m: [283, 283, 0, 0] });
  assert.match(t, new RegExp(`⟦picture ${id}, 0\\.4 cm by 0\\.3 cm, floating⟧`));
  assert.match((await read(w, { target: id })).text, new RegExp(`Picture ${id} in paragraph pa22: 0\\.4 cm by 0\\.3 cm, floating, square wrap, 1\\.0 cm from the paragraph right, -0\\.1 cm from the paragraph top, BinData/BIN0002\\.png`));
  // the picture of the file switched to floating too
  const p = await one(w, 'src.patch', { para: 'pa15', edits: [{ old: 'treatAsChar="1"', new: 'treatAsChar="0"' }] });
  assert.match(p.summary, /holding picture im\d+/);
  const s = await saved(w, bytes);
  const floats = pics(s.model).map(([, x]) => [x.bin, x.float]).sort();
  assert.deepEqual(floats, [['BIN0001', { wrap: 'SQUARE', v: ['PARA', 'TOP', 0], h: ['COLUMN', 'LEFT', 0] }], ['BIN0002', { wrap: 'SQUARE', v: ['PARA', 'TOP', -327], h: ['PARA', 'RIGHT', 2835], m: [283, 283, 0, 0] }]]);
  const [old] = pics((await read(w)).json).find(([, x]) => x.bin === 'BIN0001')!;
  assert.match((await read(w, { target: old })).text, /: 2\.0 cm by 1\.5 cm, floating, square wrap, at the column left, at the paragraph top, BinData\/BIN0001\.png\./);
  await w.storage.close();
});

test('doc.load takes a floating picture the reader read, and refuses a broken one and a picture of a work file', async () => {
  const model = readModel(pkg0, { file: 'file-1', name: 'sample.hwpx' });
  const load = async (m: Model) => { const w = await world('sqlite::memory:', [hwpx]); const doc = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file; const r = await send(w, [{ op: 'doc.load', input: { model: { ...m, items: { ...m.items, [m.doc!]: { ...m.items[m.doc!], file: doc.id } } } } }]); await w.storage.close(); return r; };
  const change = (fn: (m: Any) => void) => { const m = JSON.parse(JSON.stringify(model)); fn(m); return m as Model; };
  ok(await load(change((m) => { m.items.i0.float = { wrap: 'BEHIND_TEXT', v: ['PAPER', 'TOP', -100], h: ['PAGE', 'CENTER', 0], side: 'LEFT_ONLY', flow: false }; })));
  for (const [what, m] of [
    ['a wrap that is not a code', change((m) => { m.items.i0.float = { wrap: '<b>', v: ['PARA', 'TOP', 0], h: ['PARA', 'LEFT', 0] }; })],
    ['an offset that is not a number', change((m) => { m.items.i0.float = { wrap: 'SQUARE', v: ['PARA', 'TOP', 'x'], h: ['PARA', 'LEFT', 0] }; })],
    ['another key', change((m) => { m.items.i0.float = { wrap: 'SQUARE', v: ['PARA', 'TOP', 0], h: ['PARA', 'LEFT', 0], z: 1 }; })],
    ['a picture of a work file', change((m) => { m.items[m.doc].bins.BIN0001.file = 'file-1'; })],
  ] as Array<[string, Model]>) assert.equal((await load(m)).ok, false, what);
});
