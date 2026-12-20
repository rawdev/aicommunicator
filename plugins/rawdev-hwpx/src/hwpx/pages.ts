// Where the pages end, from what Hangul saved (the lay of each paragraph of a section, read by readLayout in
// read.ts), and how many empty lines move a paragraph or a table to the top of the next page. Nothing is laid out
// here: a place is known only where Hangul laid it out and nothing before it on its page changed since.
import { type DocItem, type Lay, type Model, pageStarts, type ParaItem, type SecItem } from './model.ts';

/**
 * A page line before a paragraph: where a person started a page (a section or a page break), or where Hangul ended
 * one because the text ran over. n is the number of the page that starts (person) or ends (hangul). sure is false
 * where something before it on its page changed since Hangul laid it out, and exact false once the pages before
 * it are not all known, so that n is only a count of the lines shown.
 */
export interface PageLine { kind: 'person' | 'hangul'; n: number; sure: boolean; exact: boolean }

export interface PageMarks {
  /** Whether the work knows where Hangul ended pages. Works loaded before, and files without line layout, do not. */
  known: boolean;
  /** The page lines before each paragraph of a section that has any. */
  lines: Map<string, PageLine[]>;
  /** Paragraphs of a section that Hangul cut at a page end (they hold a table, or their lines run on): how many ends. */
  cuts: Map<string, { n: number; sure: boolean }>;
  /** Paragraphs of a section whose place on their page is known. */
  placed: Set<string>;
}

const fresh = (lay: Lay | undefined): lay is Lay => lay !== undefined && lay[0] >= 0;

/** Whether a value is a Lay: three to five whole numbers in their ranges. */
export function layOk(v: unknown): v is Lay {
  if (!Array.isArray(v) || v.length < 3 || v.length > 5 || !v.every((x) => Number.isInteger(x))) return false;
  const [top, h, s, before, inside] = v as number[];
  return top >= -1 && top <= 1e7 && h >= 0 && h <= 1e7 && Math.abs(s) <= 1e7 && (before === undefined || before === 0 || before === 1) && (inside === undefined || (inside >= 1 && inside <= 1000));
}

export function pageMarks(m: Model): PageMarks {
  const out: PageMarks = { known: false, lines: new Map(), cuts: new Map(), placed: new Set() };
  const doc = m.doc ? m.items[m.doc] : undefined;
  if (doc?.type !== 'doc') return out;
  const secs = doc.sections.map((s) => m.items[s]).filter((s): s is SecItem => s?.type === 'sec');
  out.known = secs.some((s) => s.body !== undefined);
  if (!out.known) {
    // the pages a person started, as before
    for (const [pid, n] of pageStarts(m)) out.lines.set(pid, [{ kind: 'person', n, sure: true, exact: true }]);
    return out;
  }
  let n = 0;
  let exact = true;
  for (const s of secs) {
    let sure = false;
    s.paras.forEach((pid, k) => {
      const p = m.items[pid];
      if (p?.type !== 'para') return;
      const lay = s.body === undefined ? undefined : p.lay;
      const here: PageLine[] = [];
      if (k === 0 || p.pageBreak) {
        n += 1;
        here.push({ kind: 'person', n, sure: true, exact });
        // a page a person started is laid out from its top again, so its place is known if it did not change
        sure = fresh(lay);
      } else {
        if (!fresh(lay)) sure = false;
        for (let b = 0; b < (lay?.[3] ?? 0); b += 1) { here.push({ kind: 'hangul', n, sure, exact }); n += 1; }
      }
      if (!sure) exact = false;
      if (here.length) out.lines.set(pid, here);
      const c = lay?.[4] ?? 0;
      if (c) { out.cuts.set(pid, { n: c, sure }); n += c; }
      if (sure) out.placed.add(pid);
    });
  }
  return out;
}

/**
 * The paragraph of a section that holds an item: itself, or the paragraph that holds its table or picture (a cell,
 * a paragraph in a cell, a caption). null for an item in a header, footer, note or text box, or outside the body.
 */
export function bodyParaOf(m: Model, id: string): string | null {
  let at = id;
  for (let k = 0; k < 64; k += 1) {
    const it = m.items[at];
    if (!it || it.type === 'doc' || it.type === 'sec' || it.type === 'output' || it.type === 'defs' || (it.type === 'box' && it.kind !== 'caption')) return null;
    if (it.type === 'para' && m.items[it.in]?.type === 'sec') return at;
    at = it.in;
  }
  return null;
}

/**
 * What page.push does for a paragraph of a section:
 * - lines: put count empty paragraphs before it in the format of like, which then have the lay in lays; the
 *   paragraph then has the lay at. down is true when the last empty line also goes to the next page, so the
 *   paragraph starts one line below its top.
 * - break: give it a page break, for the reason why. top is set when it is already at the top of a page, so the
 *   page break does not move it.
 * - none: it already starts a page, for the reason why.
 */
export type PushPlan =
  | { kind: 'lines'; count: number; like: string; lays: Lay[]; at: Lay; down: boolean }
  | { kind: 'break'; why: string; top?: true }
  | { kind: 'none'; why: string };

const empty = (p: ParaItem) => p.runs.every((x) => x.t === '' || (x.t === undefined && !x.ids?.length && x.o !== 'secPr'));
/** How many paragraphs away to look for an empty paragraph to copy. */
const NEAR = 40;

/** The empty paragraph near a paragraph whose format and line the new empty lines take, or the one before it. */
function likeOf(m: Model, s: SecItem, at: number): string | null {
  const ok = (k: number) => { const p = m.items[s.paras[k]]; return p?.type === 'para' && p.lay !== undefined && empty(p); };
  for (let d = 1; d <= NEAR; d += 1) {
    if (at - d >= 0 && ok(at - d)) return s.paras[at - d];
    if (at + d < s.paras.length && ok(at + d)) return s.paras[at + d];
  }
  const before = m.items[s.paras[at - 1]];
  return before?.type === 'para' && before.lay !== undefined && !before.runs.some((x) => x.ids?.length || x.o === 'secPr') ? s.paras[at - 1] : null;
}

/**
 * How to move a paragraph of a section to the top of the next page. Empty lines go before it until it no longer
 * fits at the bottom of its page, as a person does by pressing Enter: an empty line takes its line height, its space
 * after and the spaces before and after of its paragraph format, and the paragraph moves when its first line no
 * longer fits. A new page starts with its top at 0, as in the files. When where it sits is not known, or it already starts a page, a page break does it instead.
 */
export function pushPlan(m: Model, pid: string, marks: PageMarks = pageMarks(m), maxLines = 200): PushPlan {
  const p = m.items[pid];
  const s = p?.type === 'para' ? m.items[p.in] : undefined;
  if (p?.type !== 'para' || s?.type !== 'sec') return { kind: 'break', why: 'it is not in the body of a section' };
  const at = s.paras.indexOf(pid);
  if (at === 0) return { kind: 'none', why: 'it is the first paragraph of its section, which starts a page' };
  if (p.pageBreak) return { kind: 'none', why: 'it already starts a page with a page break' };
  const doc = m.items[m.doc!] as DocItem;
  if (!marks.known || s.body === undefined) return { kind: 'break', why: 'the file has no page layout from Hangul to measure the space left on its page' };
  const lay = p.lay;
  if (!marks.placed.has(pid) || !fresh(lay)) return { kind: 'break', why: 'the space left on its page is not known: something before it on its page changed since Hangul laid it out, or has no line layout from Hangul' };
  if ((lay[3] ?? 0) > 0 || lay[0] === 0) return { kind: 'break', why: 'it is already at the top of a page', top: true };
  const like = likeOf(m, s, at);
  const e = like ? (m.items[like] as ParaItem) : undefined;
  if (!e?.lay) return { kind: 'break', why: 'there is no empty line near it to copy' };
  const sp = (q: ParaItem) => doc.paraLooks?.[q.paraPr]?.sp ?? [0, 0];
  const [eb, ea] = sp(e);
  const xb = sp(p)[0];
  const [, eh, es] = e.lay;
  const body = s.body;
  // the paragraph moves when its first line no longer fits: a table treated as a letter is that line, and a table
  // or picture placed below it goes with it
  const need = lay[1];
  if (eh <= 0 || eh + es + ea + eb <= 0) return { kind: 'break', why: 'the empty line near it has no height' };
  const lays: Lay[] = [];
  let t = lay[0] - xb + eb;
  for (let k = 1; k <= maxLines; k += 1) {
    // an empty line that does not fit starts the next page, and the paragraph follows it there
    if (t + eh > body) {
      lays.push([0, eh, es, 1]);
      return { kind: 'lines', count: k, like: like!, lays, at: [eh + es + ea + xb, lay[1], lay[2]], down: true };
    }
    lays.push([t, eh, es]);
    const top = t + eh + es + ea + xb;
    // a paragraph or table that was cut stays cut on the new page only when its first line is taller than a page
    if (top + need > body) return { kind: 'lines', count: k, like: like!, lays, at: lay[1] > body ? [0, lay[1], lay[2], 1, 1] : [0, lay[1], lay[2], 1], down: false };
    t = top - xb + eb;
  }
  return { kind: 'break', why: `it would take more than ${maxLines} empty lines` };
}
