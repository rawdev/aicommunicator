// Changing the pieces of a paragraph: the least change, formats kept, objects never moved or lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CharFmt, Piece } from './hwpx/model.ts';
import { findAll, formatRange, normalizeFmt, replaceRange, setText } from './text.ts';

const t = (r: number, cp: string, text: string, at = 0): Piece => ({ r, at, cp, t: text });
const o = (r: number, at: number, kind: string): Piece => ({ r, at, cp: '0', o: kind });
const view = (runs: Piece[]) => runs.map((x) => (x.o ? `[${x.o}]` : `${x.cp}${x.f ? JSON.stringify(x.f) : ''}:${x.t}`)).join(' ');
const base: CharFmt = { size: 10, bold: false, italic: false, underline: false, strike: false, color: '#000000', font: '' };
const charPrs = { 0: base, 9: { ...base, bold: true } };

test('setText rewrites only the part that differs and keeps the formats of the rest', () => {
  const runs = [t(0, '0', 'Hello '), t(1, '9', 'bold'), t(2, '0', ' world')];
  assert.equal(view(setText(runs, 'Hello bold world')), view(runs));
  assert.equal(setText(runs, 'Hello bold world'), runs);
  assert.equal(view(setText(runs, 'Hi bold world')), '0:Hi  9:bold 0: world');
  assert.equal(view(setText(runs, 'Hello BOLD world')), '0:Hello  9:BOLD 0: world');
  // new text at the end of a run takes the format of the character before it
  assert.equal(view(setText(runs, 'Hello bold!! world')), '0:Hello  9:bold!! 0: world');
  // all text gone: one empty text piece stays
  assert.equal(view(setText(runs, '')), '0:');
  // untouched pieces keep their place and text, so the writer copies them from the original
  const after = setText(runs, 'Hello bold world, again');
  assert.deepEqual(after.slice(0, 2), runs.slice(0, 2));
});

test('objects stay where they are; the text around them changes', () => {
  const runs = [o(0, 0, 'secPr'), o(0, 1, 'colPr'), t(1, '0', 'Title')];
  assert.equal(view(setText(runs, 'New title')), '[secPr] [colPr] 0:New title');
  const field = [t(0, '0', 'Name: ', 0), o(0, 1, 'fieldBegin'), t(0, '0', 'Kim', 2), o(0, 3, 'fieldEnd'), t(0, '0', ' (2025)', 4)];
  assert.equal(view(setText(field, 'Name: Lee (2025)')), '0:Name:  [fieldBegin] 0:Lee [fieldEnd] 0: (2025)');
  assert.equal(view(setText(field, 'Name: Kim (2026)')), '0:Name:  [fieldBegin] 0:Kim [fieldEnd] 0: (2026)');
  // a change across an object keeps the object; the new text goes where the replaced text starts
  assert.equal(view(setText(field, 'Name: X')), '0:Name:  [fieldBegin] 0:X [fieldEnd]');
  assert.equal(view(setText(field, 'Nome: Kim (2025)')), '0:Nome:  [fieldBegin] 0:Kim [fieldEnd] 0: (2025)');
  // a paragraph with only a table gets its text after the table, in the table's run
  const table = [o(0, 0, 'table')];
  assert.deepEqual(setText(table, 'caption'), [o(0, 0, 'table'), { r: 0, at: -1, cp: '0', t: 'caption' }]);
  assert.equal(setText(table, ''), table);
});

test('surrogate pairs are never cut', () => {
  const runs = [t(0, '0', 'a😀b')];
  assert.equal(view(setText(runs, 'a😃b')), '0:a😃b');
  assert.equal(view(replaceRange(runs, 1, 3, 'x')), '0:axb');
});

test('formatRange splits pieces, keeps only real changes and joins neighbours back', () => {
  const runs = [t(0, '0', 'one two three')];
  const bold = formatRange(runs, 4, 7, { bold: true }, charPrs);
  assert.equal(view(bold), '0:one  0{"bold":true}:two 0: three');
  assert.equal(view(formatRange(bold, 4, 7, { bold: false }, charPrs)), '0:one two three');
  // making bold text bold changes nothing
  assert.equal(view(formatRange([t(0, '9', 'b')], 0, 1, { bold: true }, charPrs)), '9:b');
  assert.deepEqual(normalizeFmt({ color: '#000000', size: 12 }, base), { size: 12 });
  assert.equal(normalizeFmt({ color: '#000000' }, base), undefined);
  const objects = [t(0, '0', 'ab'), o(0, 1, 'pic'), t(0, '0', 'cd', 2)];
  assert.equal(view(formatRange(objects, 1, 3, { italic: true }, charPrs)), '0:a 0{"italic":true}:b [pic] 0{"italic":true}:c 0:d');
});

test('findAll and replaceRange for text.replace', () => {
  assert.deepEqual(findAll('aaaa', 'aa'), [0, 2]);
  assert.deepEqual(findAll('abc', ''), []);
  let runs = [t(0, '0', '2025 and '), t(1, '9', '2025'), t(2, '0', ' again')];
  for (const i of findAll('2025 and 2025 again', '2025').reverse()) runs = replaceRange(runs, i, i + 4, '2026');
  assert.equal(view(runs), '0:2026 and  9:2026 0: again');
});
