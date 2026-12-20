// The source of a paragraph in the logic: the XML it has now, made from the sources the records keep (the x of the
// paragraphs of sections, read from the file, and the x of paragraphs src.set made), the object ids that XML uses,
// and the checks of a table. Pure code without browser APIs: the logic runs it in its runner, and the tests in Node.
import type { Fmt, Model, Src } from './model.ts';
import { HwpxError } from './read.ts';
import { atSources, fmtKey, paraWriter, type SourceText } from './write.ts';
import { kid, kidsNamed, type XElem } from './xml.ts';

/**
 * The sources the records keep. An item read from the file has a path in its section part; the paragraph of the
 * section at the first step of that path (p[k]) keeps its XML as x, and the rest of the path is below it. An item
 * made from XML (src.at) is in the x of that paragraph.
 */
export function modelSource(m: Model): SourceText {
  const at = atSources(m.items);
  const tops = new Map<string, string>();
  const doc = m.doc ? m.items[m.doc] : undefined;
  for (const sid of doc?.type === 'doc' ? doc.sections : []) {
    const s = m.items[sid];
    if (s?.type !== 'sec') continue;
    for (const pid of s.paras) {
      const p = m.items[pid];
      if (p?.type === 'para' && p.src && !p.src.at && typeof p.x === 'string' && /^p\[\d+\]$/.test(p.src.path)) tops.set(`${p.src.part}|${p.src.path}`, pid);
    }
  }
  const find = (src: Src) => {
    if (src.at) { const s = at(src.at); return { text: s.text, node: s.atPath.get(src.path) }; }
    const slash = src.path.indexOf('/');
    const top = slash < 0 ? src.path : src.path.slice(0, slash);
    const id = tops.get(`${src.part}|${top}`);
    if (!id) throw new HwpxError(`The work keeps no source of ${src.part} ${src.path || '(the section)'}. The document was opened without its source.`, 'no_source');
    const s = at(id);
    return { text: s.text, node: s.atPath.get(slash < 0 ? '' : src.path.slice(slash + 1)) };
  };
  return { text: (src) => find(src).text, node: (src) => find(src).node };
}

/**
 * The charPrIDRef the logic writes for text whose format an operation changed (text.format) and which is not saved
 * yet: new:9~bold=true,color=#FF0000 is format 9 with those changes. src.set and src.patch turn it into a new format
 * of header.xml (autoCharOf).
 */
export const autoChar = (cp: string, f: Fmt | undefined) => (f && fmtKey(f) ? `new:${cp}~${fmtKey(f)}` : cp);

/** The format and the changes an autoChar stands for, or null when the text is not one. */
export function autoCharOf(v: string): { cp: string; f: Fmt } | null {
  const m = /^new:([^~\s]{1,20})~(.{1,200})$/.exec(v);
  if (!m) return null;
  const f: Fmt = {};
  for (const pair of m[2].split(',')) {
    const [k, x] = pair.split('=');
    if ((k === 'bold' || k === 'italic' || k === 'underline') && (x === 'true' || x === 'false')) f[k] = x === 'true';
    else if (k === 'size' && /^\d{1,4}(\.\d)?$/.test(x ?? '') && Number(x) >= 1 && Number(x) <= 4096) f.size = Number(x);
    else if (k === 'color' && /^#[0-9A-F]{6}$/.test(x ?? '')) f.color = x;
    else return null;
  }
  return fmtKey(f) ? { cp: m[1], f } : null;
}

/** The XML a paragraph has now, as the writer would write it, with autoChar for formats not saved yet. */
export function currentXml(m: Model, id: string): string {
  const p = m.items[id];
  if (p?.type !== 'para') throw new HwpxError(`There is no paragraph ${id}.`, 'bad_model');
  return paraWriter(modelSource(m), m.items, { drop: true, charOf: autoChar, newParaId: () => '0' }).paraXml(p, 'hp');
}

/** Objects with an id of their own (AbstractShapeObjectType of OWPML): tables, pictures, shapes, equations and the like. */
export const OBJECT_TAGS = ['tbl', 'pic', 'rect', 'ellipse', 'line', 'arc', 'polygon', 'curve', 'connectLine', 'container', 'ole', 'equation', 'textart', 'video', 'chart'];
/** The objects that also have an instid (AbstractShapeComponentType): every one of them but tables, equations and charts. */
export const COMPONENT_TAGS = new Set(['pic', 'rect', 'ellipse', 'line', 'arc', 'polygon', 'curve', 'connectLine', 'container', 'ole', 'textart', 'video']);
const OBJECT_TAG = new RegExp(`<(/?)(?:[A-Za-z_][\\w.-]*:)?(${OBJECT_TAGS.join('|')})(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>`, 'g');

/**
 * The object ids and instids in some XML, found by their tags. The id of an object inside a group of shapes
 * (container) is left out: in the files Hangul saved, shapes in a group repeat ids, while every instid and the id of
 * every object outside a group were different.
 */
export function objectIds(xml: string): { ids: string[]; inst: string[] } {
  const out = { ids: [] as string[], inst: [] as string[] };
  let depth = 0;
  for (const m of xml.matchAll(OBJECT_TAG)) {
    if (m[1]) { if (m[2] === 'container') depth = Math.max(0, depth - 1); continue; }
    const id = /\sid="([^"]*)"/.exec(m[3])?.[1];
    const inst = /\sinstid="([^"]*)"/.exec(m[3])?.[1];
    if (id !== undefined && depth === 0) out.ids.push(id);
    if (inst !== undefined) out.inst.push(inst);
    if (m[2] === 'container' && !/\/\s*$/.test(m[3])) depth += 1;
  }
  return out;
}

/** How much the widths of the rows of a table may differ, in HWP units (about 0.35 mm). */
export const WIDTH_SLACK = 100;

/**
 * What is wrong with a table, as sentences, or nothing. The rules, read from the 147 tables of five documents saved
 * by Hangul (2026-12-20):
 * - rowCnt and colCnt are whole numbers, and there are rowCnt rows (hp:tr);
 * - every cell (hp:tc) has cellAddr, cellSpan, cellSz and a text list (subList) with a paragraph; its rowAddr is
 *   the number of the row it is in (true of every cell in the files), and its span stays inside the table;
 * - every place of the grid is covered by exactly one cell;
 * - the widths (cellSz width) of the cells that cover each row of the grid add up to the same width, and the table
 *   (hp:sz width) is that wide, both within WIDTH_SLACK: 144 tables matched exactly, and the others were off by 20
 *   to 93. A merged cell is as wide as the cells it covers together.
 */
export function tableProblems(tbl: XElem): string[] {
  const out: string[] = [];
  const name = `The table${tbl.attrs.id ? ` id ${tbl.attrs.id}` : ''}`;
  const n = (v: string | undefined) => (v !== undefined && /^\d{1,9}$/.test(v) ? Number(v) : NaN);
  const rows = n(tbl.attrs.rowCnt);
  const cols = n(tbl.attrs.colCnt);
  if (!(rows >= 1) || !(cols >= 1)) return [`${name} needs rowCnt and colCnt, whole numbers from 1`];
  const trs = kidsNamed(tbl, 'tr');
  if (trs.length !== rows) out.push(`${name} says rowCnt="${rows}" but has ${trs.length} rows (hp:tr)`);
  const grid: number[] = new Array(rows * cols).fill(0);
  const cells: Array<{ r: number; c: number; rs: number; cs: number; w: number }> = [];
  trs.forEach((tr, ri) => {
    for (const tc of kidsNamed(tr, 'tc')) {
      const [addr, span, size] = [kid(tc, 'cellAddr'), kid(tc, 'cellSpan'), kid(tc, 'cellSz')];
      if (!addr || !span || !size) { out.push(`${name} has a cell in row ${ri} without ${[!addr && 'cellAddr', !span && 'cellSpan', !size && 'cellSz'].filter(Boolean).join(' and ')}`); continue; }
      const [r, c, rs, cs, w] = [n(addr.attrs.rowAddr), n(addr.attrs.colAddr), n(span.attrs.rowSpan), n(span.attrs.colSpan), n(size.attrs.width)];
      if (![r, c, rs, cs, w].every(Number.isInteger) || rs < 1 || cs < 1) { out.push(`${name} has a cell in row ${ri} whose rowAddr, colAddr, rowSpan, colSpan or width is not a whole number (spans from 1)`); continue; }
      const at = `row ${r}, column ${c}`;
      if (r !== ri) out.push(`${name} has the cell at ${at} in row ${ri}: the rowAddr of a cell is the number of its hp:tr, from 0`);
      if (r + rs > rows || c + cs > cols) { out.push(`${name} has the cell at ${at} spanning ${rs} rows and ${cs} columns, past its ${rows} rows and ${cols} columns`); continue; }
      const sub = kid(tc, 'subList');
      if (!sub || !kidsNamed(sub, 'p').length) out.push(`${name} has the cell at ${at} without a text list (hp:subList) with a paragraph`);
      for (let y = r; y < r + rs; y += 1) for (let x = c; x < c + cs; x += 1) grid[y * cols + x] += 1;
      cells.push({ r, c, rs, cs, w });
    }
  });
  const over = grid.findIndex((k) => k > 1);
  if (over >= 0) out.push(`${name} has two cells over row ${Math.floor(over / cols)}, column ${over % cols}. A merged cell takes the places of the cells it covers, and those cells are left out`);
  const gap = grid.findIndex((k) => k === 0);
  if (gap >= 0) out.push(`${name} has no cell at row ${Math.floor(gap / cols)}, column ${gap % cols}. Every place of the grid needs one cell, or a cell whose span covers it`);
  if (out.length) return out;
  const sums = Array.from({ length: rows }, (_, y) => cells.filter((x) => x.r <= y && y < x.r + x.rs).reduce((a, x) => a + x.w, 0));
  const [lo, hi] = [Math.min(...sums), Math.max(...sums)];
  if (hi - lo > WIDTH_SLACK) out.push(`${name} has rows of different widths: the cellSz widths of the cells over row ${sums.indexOf(lo)} add up to ${lo} and over row ${sums.indexOf(hi)} to ${hi}. A merged cell is as wide as the cells it covers together`);
  const sz = n(kid(tbl, 'sz')?.attrs.width);
  if (Number.isInteger(sz) && Math.abs(sz - hi) > WIDTH_SLACK) out.push(`${name} is ${sz} wide (hp:sz width) but its rows are ${hi} wide`);
  return out;
}
