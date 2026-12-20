// The manual (docs/manual.md) against the plugin: its examples run one after another on the test file, it names
// every operation and only those, and its limits are the limits of the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import { entries, FIXTURE, fixtureBytes } from './hwpx/fixture.ts';
import { openPackage, readModel } from './hwpx/read.ts';
import { hwpx } from './load.ts';
import { LIMIT, num } from './values.ts';

const manual = readFileSync(new URL('../docs/manual.md', import.meta.url), 'utf8');

test('the examples of the manual run one after another', async () => {
  const lists = [...manual.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.equal(lists.length, 9);
  const w = await world('sqlite::memory:', [hwpx]);
  const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, FIXTURE, 'sample.hwpx')).file;
  // the picture of the pic.add example: the PNG of the test file, as file-2
  const dir = mkdtempSync(path.join(tmpdir(), 'hwpx-manual-'));
  writeFileSync(path.join(dir, 'picture.png'), entries(fixtureBytes()).get('BinData/BIN0001.png')!);
  assert.equal((await new WorkFiles(w.engine, w.reads).add(w.ai, path.join(dir, 'picture.png'), 'picture.png')).file.id, 'file-2');
  ok(await w.apply(w.ai, await w.latest(), [{ op: 'doc.load', input: { model: readModel(openPackage(fixtureBytes()), { file: f.id, name: 'sample.hwpx' }) } }]));
  for (const steps of lists) ok(await w.apply(w.ai, await w.latest(), steps));
});

test('the manual names every operation, and no other, and the right limits', () => {
  const known = ((runner.call(hwpx, 'describe', []) as any).operations as { op: string }[]).map((o) => o.op);
  for (const op of [...known, 'doc.load']) assert.ok(manual.includes(`\`${op}\``), op);
  for (const [, op] of manual.matchAll(/`((?:para|cell|text|doc|output|page|src|pic)\.[a-z]+)`/g)) assert.ok(known.includes(op) || op === 'doc.load', op);
  for (const [row, n] of [['Paragraphs in a document, including tables and notes', LIMIT.paragraphs], ['Parts of a document (paragraphs, tables, cells and others)', LIMIT.records], ['Characters of text in a document', LIMIT.text], ['What the screen reads from a file and sends when you open it', LIMIT.modelBytes], ['Characters in one paragraph', LIMIT.paraText], ['Paragraphs added at once', LIMIT.lines], ['Places one text.replace changes', LIMIT.replaced], ['Characters one read_concept gives without a scope', LIMIT.readChars], ['Characters of XML in one src.set or src.patch', LIMIT.srcChars], ['Characters of XML one read_concept gives with src: scopes', LIMIT.srcRead]] as const) assert.ok(manual.includes(`| ${row} | ${num(n)} |`) || manual.includes(`| ${row} | ${num(n)} bytes |`), row);
  assert.ok(manual.length <= 50_000);
  assert.doesNotMatch(manual, /[—·]/);
  for (const word of ['Hangul', 'Hancom', 'HWP', 'HWPX', 'trademarks of Hancom Inc.', 'fflate 0.8.4', 'Permission is hereby granted']) assert.ok(manual.includes(word), word);
});
