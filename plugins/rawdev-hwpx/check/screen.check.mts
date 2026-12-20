// Clicks through the screen with the real core and a real browser. Not part of npm test; run node build.mjs first.
//   AIC_CHECK_OUT=<an empty folder> node --import tsx plugins/rawdev-hwpx/check/screen.check.mts
// It opens the test file through the file picker, picks paragraphs, cells, a table, a picture and selected text,
// moves the table to the next page with Next page and takes it back with Undo, sends words, lets the AI change the
// document, lets it add a table row through the XML (src.patch) and a new picture (add_file and pic.add), and saves a
// new file, which it checks and reads again.
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';
import { openPackage, readModel } from '../src/hwpx/read.ts';
import { validateHwpx } from '../src/hwpx/validate.ts';
import { openBrowser, openCore, out, pluginDir, sleep, type Any } from './open.mts';

const FIXTURE = path.join(pluginDir, 'fixtures', 'sample.hwpx');
const core = await openCore('check');
const folder = path.join(core.work, 'folder');
assert.equal((await core.tool('set_work_folder', { document: core.doc, path: folder })).ok, true);
const b = await openBrowser(core);
let bad = 0;
async function check(name: string, fn: () => Promise<string | void>) {
  try { const n = await fn(); console.log(`ok   ${name}${n ? `: ${n}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name}: ${(e as Error).stack?.split('\n').slice(0, 5).join('\n     ')}`); await b.photo(`fail-${bad}.png`).catch(() => undefined); }
}
const count = (selector: string) => b.frame(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const text = (selector: string) => b.frame(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
const last = async (method: string) => { await sleep(150); return ((await b.calls(method)).at(-1)?.params ?? null) as Any | null; };
const W = { ALT: 1, CTRL: 2, SHIFT: 8 };

await b.open();
await b.alone(1200, 820);

await check('an empty screen offers to open a file', async () => {
  await b.waitFor(async () => /Pick an HWPX file/.test(await text('#none')), 'the empty screen');
  await b.photo('1-empty.png');
});

await check('an HWP file gets the advice to convert it to HWPX', async () => {
  await b.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const hwp = path.join(core.work, 'old.hwp');
  fs.writeFileSync(hwp, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]));
  const seen = b.choosers.length;
  await b.press('#none button.tool');
  const node = await b.waitFor(() => b.choosers.length > seen && b.choosers.at(-1), 'the file picker');
  await b.send('DOM.setFileInputFiles', { files: [hwp], backendNodeId: node });
  await b.waitFor(async () => /This is an HWP file.*convert the file to HWPX first.*Chrome extension.*standard HWP to HWPX converter/.test(await text('#none')), 'the advice');
  await b.photo('1-hwp.png');
});

await check('Open picks the file through the file picker and draws the document', async () => {
  const seen = b.choosers.length;
  await b.press('#none button.tool');
  const node = await b.waitFor(() => b.choosers.length > seen && b.choosers.at(-1), 'the file picker');
  await b.send('DOM.setFileInputFiles', { files: [FIXTURE], backendNodeId: node });
  await b.waitFor(async () => (await count('.para')) > 20, 'paragraphs', 20000);
  await b.waitFor(async () => (await count('img.pic')) === 1, 'the picture from the file');
  assert.equal(await count('table.tbl td'), 7);
  assert.equal(await count('.box'), 1);
  assert.match(await text('#name'), /sample\.hwpx, 21 paragraphs/);
  await b.photo('2-open.png');
  const ops = await b.calls('applyOperation');
  assert.equal(ops.at(-1)?.params.steps[0].op, 'doc.load');
});

await check('a click picks a paragraph, Ctrl adds a cell, Shift picks a run, a table and a picture', async () => {
  await b.press('.para[data-id="pa2"]');
  const first = (await last('setPick'))!;
  assert.deepEqual(first.payload.items, [{ kind: 'para', id: 'pa2', text: '첫 문단입니다. 굵은 글자 그리고 기울임 빨간색' }], JSON.stringify(first));
  await b.press('td[data-id="ce3"]', W.CTRL);
  assert.deepEqual((await last('setPick'))!.records, ['pa2', 'ce3']);
  await b.press('.para[data-id="pa1"]');
  await b.press('.para[data-id="pa4"]', W.SHIFT);
  assert.deepEqual((await last('setPick'))!.records, ['pa1', 'pa2', 'pa3', 'pa4']);
  await b.press('.tblhead');
  assert.deepEqual((await last('setPick'))!.payload.items, [{ kind: 'table', id: 'tb1' }]);
  await b.press('img.pic');
  assert.deepEqual((await last('setPick'))!.payload.items, [{ kind: 'pic', id: 'im1' }]);
  assert.match(await text('#talk p'), /Picture/);
  await b.key('Escape', 'Escape');
  assert.equal(await last('setPick'), null);
});

await check('Next page puts empty lines before the picked table, draws where Hangul ends the page, and Ctrl+Z takes them away', async () => {
  const shown = () => b.frame(`!document.querySelector('#tools button[data-tool="push"]').hidden`);
  await b.press('.para[data-id="pa2"]');
  await b.press('td[data-id="ce3"]', W.CTRL);
  assert.equal(await shown(), false, 'two picks');
  await b.press('.tblhead');
  assert.equal(await shown(), true, 'one table');
  const paras = await count('.para');
  await b.press('#tools button[data-tool="push"]');
  await b.waitFor(async () => (await count('.para')) === paras + 32, 'the empty lines', 10000);
  assert.match(await text('#toast'), /Moved it to the next page with 32 empty lines before it/);
  assert.equal(await count('.page.soft'), 1);
  assert.equal(await text('.page.soft'), 'Hangul page 1 ends');
  const ops = await b.calls('applyOperation');
  assert.deepEqual(ops.at(-1)?.params.steps, [{ op: 'page.push', input: { at: 'tb1' } }]);
  await b.frame(`document.querySelector('.page.soft').scrollIntoView({ block: 'center' })`);
  await b.photo('3-next-page.png');
  await b.key('Escape', 'Escape');
  await b.key('z', 'KeyZ', W.CTRL);
  await b.waitFor(async () => (await count('.para')) === paras, 'the undo', 10000);
  assert.equal(await count('.page.soft'), 0);
});

await check('selecting text with the mouse picks that text', async () => {
  const box = await b.frame(`(() => { const s = document.querySelectorAll('.para[data-id="pa2"] span.t')[1]; s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return { x0: r.left + 1, x1: r.right - 1, y: r.top + r.height / 2 }; })()`);
  await b.drag({ x: box.x0, y: box.y }, { x: box.x1, y: box.y });
  const p = (await last('setPick'))!;
  assert.equal(p.payload.items.length, 1, JSON.stringify(p));
  const [item] = p.payload.items;
  assert.equal(item.kind, 'text');
  assert.equal(item.id, 'pa2');
  assert.ok('첫 문단입니다. 굵은 글자 그리고 기울임 빨간색'.slice(item.from, item.to) === item.text && /굵은/.test(item.text), JSON.stringify(item));
  await b.photo('3-text-picked.png');
  return JSON.stringify(item.text);
});

await check('the words and the pick go to the AI with Send', async () => {
  await b.press('.para[data-id="pa18"]');
  await b.press('#talk input');
  await b.send('Input.insertText', { text: 'Make this the closing sentence' });
  await b.key('Enter', 'Enter');
  const s = (await last('shareSelection'))!;
  assert.equal(s.said, 'Make this the closing sentence');
  assert.deepEqual(s.records, ['pa18']);
  await b.waitFor(async () => /sent \(sel/.test(await text('#talk p')), 'the sent mark');
});

await check('an AI change is drawn and marked', async () => {
  await core.letGo();
  await core.latest();
  // the AI takes in what the person did (doc.load) with an empty apply_operation, as the core tells it to
  await core.apply([]);
  await core.apply([{ op: 'para.set', input: { para: 'pa18', text: 'This is the closing sentence.' } }, { op: 'text.format', input: { para: 'pa18', match: 'closing', bold: true, color: '#C00000' } }, { op: 'cell.set', input: { cell: 'ce3', text: '바뀐 칸' } }], { instance: core.instance, done: true });
  await core.settle();
  await b.waitFor(async () => (await text('.para[data-id="pa18"]')) === 'This is the closing sentence.', 'the new text');
  const spans = await b.frame(`[...document.querySelectorAll('.para[data-id="pa18"] span.t')].map((s) => [s.textContent, getComputedStyle(s).fontWeight, getComputedStyle(s).color])`);
  assert.deepEqual(spans, [['This is the ', '400', 'rgb(17, 17, 17)'], ['closing', '700', 'rgb(192, 0, 0)'], [' sentence.', '400', 'rgb(17, 17, 17)']]);
  assert.equal(await text('td[data-id="ce3"]'), '바뀐 칸');
  await b.photo('4-ai-change.png');
});

await check('the AI reads the XML of the table, adds a row with src.patch, and the screen draws it', async () => {
  const r = await core.tool('read_concept', { document: core.doc, scope: 'src:tb1' });
  const said: string = r.text ?? JSON.stringify(r);
  const xml = said.split('\n').find((l) => l.startsWith('<hp:p ') && l.includes('<hp:tbl '));
  assert.ok(xml, said.slice(0, 600));
  assert.match(said, /Source of pa5, the paragraph that holds table tb1/);
  // a fourth row, copied from the third
  const at = xml!.lastIndexOf('<hp:tr>');
  const row = xml!.slice(at, xml!.indexOf('</hp:tr>', at) + 8);
  const copy = row.replaceAll('rowAddr="2"', 'rowAddr="3"').replace('칸 2-0', '새 칸 3-0').replace('칸 2-1', '새 칸 3-1');
  await core.apply([{ op: 'src.patch', input: { para: 'pa5', edits: [{ old: 'rowCnt="3"', new: 'rowCnt="4"' }, { old: '<hp:cellSpan colSpan="1" rowSpan="2"/>', new: '<hp:cellSpan colSpan="1" rowSpan="3"/>' }, { old: row, new: row + copy }] } }], { instance: core.instance, done: true });
  await core.settle();
  await b.waitFor(async () => (await count('table.tbl td')) === 9, 'the new row');
  const rows = await b.frame(`[...document.querySelectorAll('table.tbl tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent + (td.rowSpan > 1 ? ' rowspan ' + td.rowSpan : '')))`);
  assert.deepEqual(rows.filter((x: string[]) => x.length), [['칸 0-0칸 0-1', '칸 0-2'], ['바뀐 칸', '칸 1-1', '칸 1-2칸 2-2 rowspan 3'], ['칸 2-0', '칸 2-1'], ['새 칸 3-0', '새 칸 3-1']]);
  await b.photo('5-src-row.png');
});

let picture = '';
await check('the AI adds a PNG file with add_file and puts it in with pic.add, and the screen shows it', async () => {
  const png = path.join(core.work, 'logo.png');
  fs.writeFileSync(png, unzipSync(new Uint8Array(fs.readFileSync(FIXTURE)))['BinData/BIN0001.png']);
  const added = await core.tool('add_file', { document: core.doc, path: png });
  picture = added.file?.id;
  assert.match(picture, /^file-\d+$/, JSON.stringify(added));
  const before = await count('img.pic');
  await core.apply([{ op: 'pic.add', input: { para: 'pa18', file: picture, width: 3 } }], { instance: core.instance, done: true });
  await core.settle();
  await b.waitFor(async () => (await count('img.pic')) === before + 1, 'the new picture');
  const shown = await b.frame(`(() => { const i = [...document.querySelectorAll('img.pic')].at(-1); return [i.closest('.para').previousElementSibling?.dataset.id, i.src.slice(0, 15), Math.round(i.getBoundingClientRect().width)]; })()`);
  assert.deepEqual(shown, ['pa18', 'data:image/png;', Math.round((3 / 2.54) * 96)]);
  await b.photo('6-new-picture.png');
});

await check('Save writes a checked HWPX file into the work folder', async () => {
  await b.press('#tools button[data-tool="save"]');
  await b.waitFor(async () => /Saved .*\(edited\)\.hwpx to the work folder/.test(await text('#toast')), 'the saved message', 20000);
  const files: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
  walk(folder);
  const saved = files.find((f) => f.endsWith('(edited).hwpx'));
  assert.ok(saved, files.join(', '));
  const bytes = new Uint8Array(fs.readFileSync(saved!));
  const v = validateHwpx(bytes, { original: new Uint8Array(fs.readFileSync(FIXTURE)) });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  const m = readModel(openPackage(bytes), { file: 'f', name: 'n' });
  const texts = Object.values(m.items).filter((x) => x.type === 'para').map((x) => (x as Any).runs.map((r: Any) => r.t ?? '').join(''));
  assert.ok(texts.includes('This is the closing sentence.') && texts.includes('바뀐 칸') && texts.includes('새 칸 3-1'));
  assert.equal((Object.values(m.items).find((x) => x.type === 'table') as Any).rows, 4);
  // the picture pic.add put in, with the bytes of the work file
  const zip = unzipSync(bytes);
  assert.deepEqual(Object.keys(zip).filter((k) => k.startsWith('BinData/')), ['BinData/BIN0001.png', 'BinData/BIN0002.png']);
  assert.deepEqual(zip['BinData/BIN0002.png'], unzipSync(new Uint8Array(fs.readFileSync(FIXTURE)))['BinData/BIN0001.png']);
  assert.equal(Object.values(m.items).filter((x) => x.type === 'pic').length, 2);
  fs.copyFileSync(saved!, path.join(out, 'saved-from-screen.hwpx'));
  return path.relative(folder, saved!);
});

await check('no errors in the browser', async () => {
  const problems = b.problems.filter((p) => !/favicon|DevTools/.test(p));
  assert.deepEqual(problems, []);
});

await b.close();
await core.close();
console.log(bad ? `${bad} failed. Pictures in ${out}` : `All good. Pictures in ${out}`);
process.exit(bad ? 1 : 0);
