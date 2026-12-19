// The files to look at in Hangul, made with the real logic on the real core: each case loads the document,
// sends operations as the AI would, and writes the file the way the screen's Save does. review.mts writes them,
// crosscheck.mts reads them with python-hwpx.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { ok, runner, world } from '../../../tests/conformance/helpers.ts';
import type { CellItem, Model, ParaItem } from '../src/hwpx/model.ts';
import { openPackage, readModel } from '../src/hwpx/read.ts';
import { validateHwpx } from '../src/hwpx/validate.ts';
import { writeHwpx } from '../src/hwpx/write.ts';
import { hwpx } from '../src/load.ts';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const outDir = path.join(here, 'out');

export interface Case {
  file: string;
  what: string;
  /** What to look at in Hangul. */
  look: string;
  /** Texts that must be in the file, and texts that must not. */
  has: string[];
  hasNot: string[];
}

const text = (p: ParaItem) => p.runs.map((x) => x.t ?? '').join('');

/** Places in the document to change: the first paragraphs with text, the first cell, a paragraph to remove. */
function places(m: Model) {
  const doc = m.items[m.doc!];
  if (doc.type !== 'doc') throw new Error('no document');
  const top = doc.sections.flatMap((s) => (m.items[s] as { paras: string[] }).paras).filter((id) => { const p = m.items[id] as ParaItem; return text(p).trim() && !p.runs.some((x) => x.ids?.length); });
  const cell = Object.entries(m.items).find(([, x]) => x.type === 'cell' && (x as CellItem).paras.length) as [string, CellItem] | undefined;
  assert.ok(top.length >= 3, 'the document needs at least three paragraphs with text');
  return { first: top[0], second: top[1], last: top[top.length - 1], cell: cell?.[0] ?? null };
}

/**
 * Makes every case from the HWPX file at source (the test file when it is not given). Returns the cases with
 * the bytes of each file and the problems the checker found.
 */
export async function makeCases(source: string) {
  const original = new Uint8Array(fs.readFileSync(source));
  const pkg = openPackage(original);
  const name = path.basename(source);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-review-'));
  const results: Array<Case & { bytes: Uint8Array; problems: string[] }> = [];

  async function make(c: Omit<Case, 'has' | 'hasNot'>, steps: (ids: ReturnType<typeof places>, m: Model) => OperationStep[], expect: (m: Model, ids: ReturnType<typeof places>) => { has: string[]; hasNot: string[] }, opts: { dropLineSegs?: boolean } = {}) {
    const w = await world('sqlite::memory:', [hwpx]);
    fs.copyFileSync(source, path.join(tmp, name));
    const f = (await new WorkFiles(w.engine, w.reads).add(w.ai, path.join(tmp, name), name)).file;
    ok(await w.apply(w.ai, await w.latest(), [{ op: 'doc.load', input: { model: readModel(pkg, { file: f.id, name }) } }]));
    const read = async () => (runner.call(hwpx, 'project', [pluginSnapshot(await w.tx((t) => w.engine.history.view(t, w.ai.participant)), 'p1'), null, []]) as { json: Model }).json;
    const before = await read();
    const ids = places(before);
    const want = expect(before, ids);
    const list = steps(ids, before);
    if (list.length) ok(await w.apply(w.ai, await w.latest(), list));
    const out = writeHwpx(pkg, await read(), opts);
    const v = validateHwpx(out.bytes, { original });
    results.push({ ...c, ...want, bytes: out.bytes, problems: v.problems.map((p) => `${p.level} ${p.code}: ${p.message}`) });
  }

  const T = (m: Model, id: string) => text(m.items[id] as ParaItem);
  const NEW1 = 'This paragraph was changed by the plugin. 이 문단은 플러그인이 바꿨습니다.';
  await make({ file: '01-roundtrip-unchanged.hwpx', what: 'Read and written again with no change.', look: 'The file opens and looks exactly like the original. Every part of the ZIP is the same byte for byte.' }, () => [], (m, ids) => ({ has: [T(m, ids.first), T(m, ids.last)], hasNot: [] }));
  await make({ file: '02-para-text-linesegs-dropped.hwpx', what: 'para.set on the first paragraph with text. The changed paragraph has no line layout (linesegarray removed, the default).', look: 'The changed paragraph shows its new text without letters on top of each other, and the lines after it are laid out normally.' }, (ids) => [{ op: 'para.set', input: { para: ids.first, text: NEW1 } }], (m, ids) => ({ has: [NEW1, T(m, ids.second)], hasNot: [T(m, ids.first)] }));
  await make({ file: '03-para-text-linesegs-kept.hwpx', what: 'The same change as 02, but the changed paragraph keeps its old line layout (linesegarray kept).', look: 'Compare with 02: do the letters of the changed paragraph overlap, or does a line end too early or too late? If this file looks right too, keeping the layout is safe.' }, (ids) => [{ op: 'para.set', input: { para: ids.first, text: NEW1 } }], (m, ids) => ({ has: [NEW1], hasNot: [T(m, ids.first)] }), { dropLineSegs: false });
  await make({ file: '04-cell-text.hwpx', what: 'cell.set on the first table cell, with two paragraphs.', look: 'The first cell shows two lines, the table keeps its borders and merged cells, and its height grows if needed.' }, (ids) => (ids.cell ? [{ op: 'cell.set', input: { cell: ids.cell, text: ['Changed cell', '바뀐 칸의 둘째 줄'] } }] : []), () => ({ has: ['Changed cell', '바뀐 칸의 둘째 줄'], hasNot: [] }));
  await make({ file: '05-format-bold-italic-underline-size-color.hwpx', what: 'text.format: the first word of the second paragraph bold, red and 14 pt; the last paragraph italic and underlined.', look: 'The first word of the second paragraph is bold, red and larger; the last paragraph is italic and underlined; the rest keeps its font.' }, (ids, m) => [{ op: 'text.format', input: { para: ids.second, match: T(m, ids.second).trim().split(/\s+/)[0], occurrence: 1, bold: true, color: '#C00000', size: 14 } }, { op: 'text.format', input: { para: ids.last, italic: true, underline: true } }], (m, ids) => ({ has: [T(m, ids.second), T(m, ids.last)], hasNot: [] }));
  await make({ file: '06-para-insert-and-remove.hwpx', what: 'para.insert: two new paragraphs after the first paragraph with text; para.remove: the second paragraph with text.', look: 'Two new paragraphs follow the first one, in its format; the second paragraph is gone; the page breaks are where Hangul puts them.' }, (ids) => [{ op: 'para.insert', input: { after: ids.first, text: ['Inserted paragraph one. 새 문단 하나.', 'Inserted paragraph two. 새 문단 둘.'] } }, { op: 'para.remove', input: { para: ids.second } }], (m, ids) => ({ has: ['Inserted paragraph one. 새 문단 하나.', 'Inserted paragraph two. 새 문단 둘.', T(m, ids.first)], hasNot: [T(m, ids.second)] }));
  await make({ file: '07-text-replace.hwpx', what: 'text.replace of the first word of the first paragraph with text, everywhere.', look: 'Every place of the word is replaced, and the formats around each place stay.' }, (ids, m) => [{ op: 'text.replace', input: { find: T(m, ids.first).trim().split(/\s+/)[0], with: 'REPLACED' } }], () => ({ has: ['REPLACED'], hasNot: [] }));
  fs.rmSync(tmp, { recursive: true, force: true });
  return results;
}

export const sourceFile = () => process.env.HWPX_REVIEW_FILE || path.join(here, '..', 'fixtures', 'sample.hwpx');
