// Draws the document as plain HTML: paragraphs with their character formats, tables with merged cells and their
// colors, lines and widths, pictures and notes. It is for reading and picking, not a copy of the pages Hangul lays
// out: a page is shown only where a person started it (each section and each page break), with a thin line and its
// number.
import { objectName, pageStarts } from '../src/hwpx/model.ts';
import { el } from './dom.js';

/** HWP units in a CSS pixel: 7200 in an inch, 96 pixels in an inch. */
const PER_PX = 75;
const ALIGN = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFY: 'justify', DISTRIBUTE: 'justify', DISTRIBUTE_SPACE: 'justify' };
const HIDDEN = new Set(['secPr', 'colPr']);
const BOX_NAMES = { header: 'Header', footer: 'Footer', footNote: 'Footnote', endNote: 'Endnote', textbox: 'Text box', caption: 'Caption' };
/** CSS pixels in a millimeter. */
const MM_PX = 96 / 25.4;
/** The CSS line for each kind of border line Hangul has. Others are drawn solid. */
const LINE_STYLES = {
  SOLID: 'solid', DOT: 'dotted', CIRCLE: 'dotted', DASH: 'dashed', LONG_DASH: 'dashed', DASH_DOT: 'dashed', DASH_DOT_DOT: 'dashed',
  DOUBLE_SLIM: 'double', SLIM_THICK: 'double', THICK_SLIM: 'double', SLIM_THICK_SLIM: 'double',
};
const SIDES = { l: 'left', r: 'right', t: 'top', b: 'bottom' };

/** A border line of the file ([kind, mm, color]) as a CSS border: at least 1 pixel, and 3 for a double line. */
export function borderCss(line) {
  const style = LINE_STYLES[line[0]] ?? 'solid';
  return `${Math.max(style === 'double' ? 3 : 1, Math.round(line[1] * MM_PX))}px ${style} ${line[2]}`;
}

/**
 * The widths of the columns of a table in HWP units, from the widths of its cells, or null when the cells have none.
 * A column is known from a cell whose other columns are known; what is left of the table goes evenly to the rest.
 */
export function columnWidths(t, items) {
  const n = t.cols;
  const w = Array.from({ length: n }, () => null);
  const cells = t.cells.map((id) => items[id]).filter((c) => c?.w > 0 && c.col >= 0 && c.col + c.colSpan <= n);
  if (!cells.length || !n) return null;
  for (let again = true; again;) {
    again = false;
    for (const c of cells) {
      const span = Array.from({ length: c.colSpan }, (_, k) => c.col + k);
      const open = span.filter((k) => w[k] === null);
      if (open.length !== 1) continue;
      w[open[0]] = Math.max(150, c.w - span.reduce((sum, k) => sum + (w[k] ?? 0), 0));
      again = true;
    }
  }
  const known = w.reduce((sum, x) => sum + (x ?? 0), 0);
  const open = w.filter((x) => x === null).length;
  const left = (t.w ?? 0) - known;
  const each = Math.max(150, left > 0 ? left / Math.max(1, open) : known / Math.max(1, n - open));
  return w.map((x) => x ?? each);
}

/**
 * Draws the model into a new element. pictureUrl(binId) gives a data: address of a picture of the original file,
 * or null while it is not read. Every element of a record has data-id and data-kind.
 */
export function renderDoc(model, pictureUrl) {
  const items = model.items;
  const doc = items[model.doc];
  const base = { size: 10, bold: false, italic: false, underline: false, strike: false, color: '#000000' };
  const styleOf = (p) => {
    const c = { ...base, ...(doc.charPrs[p.cp] ?? {}), ...(p.f ?? {}) };
    const s = { 'font-size': `${c.size}pt` };
    if (c.bold) s['font-weight'] = '700';
    if (c.italic) s['font-style'] = 'italic';
    if (c.underline || c.strike) s['text-decoration'] = [c.underline && 'underline', c.strike && 'line-through'].filter(Boolean).join(' ');
    if (c.color && c.color !== '#000000') s.color = c.color;
    return s;
  };

  function para(id) {
    const p = items[id];
    if (p?.type !== 'para') return null;
    const align = ALIGN[doc.paraPrs[p.paraPr]?.align] ?? 'justify';
    const node = el('div', { class: 'para', 'data-id': id, 'data-kind': 'para', style: { 'text-align': align } });
    const after = [];
    let off = 0;
    for (const x of p.runs) {
      if (x.t !== undefined) {
        node.append(el('span', { class: 't', 'data-off': String(off), style: styleOf(x) }, x.t));
        off += x.t.length;
        continue;
      }
      if (HIDDEN.has(x.o)) continue;
      const ids = x.ids ?? [];
      if (x.o === 'table' && items[ids[0]]) { node.append(table(ids[0])); continue; }
      if (x.o === 'picture' && items[ids[0]]) { node.append(picture(ids[0])); continue; }
      if (ids.length) {
        node.append(el('sup', { class: 'mark', title: objectName(x.o) }, objectName(x.o)));
        for (const b of ids) after.push(box(b));
        continue;
      }
      node.append(el('span', { class: 'obj', title: `${objectName(x.o)}, kept as it is` }, objectName(x.o)));
    }
    return after.length ? [node, ...after] : [node];
  }
  function paras(list) { return list.flatMap((id) => para(id) ?? []); }
  function box(id) {
    const b = items[id];
    if (b?.type !== 'box') return null;
    return el('div', { class: 'box', 'data-id': id, 'data-kind': 'box' }, el('div', { class: 'boxname' }, BOX_NAMES[b.kind] ?? objectName(b.kind)), paras(b.paras));
  }
  function picture(id) {
    const pic = items[id];
    const w = Math.max(8, Math.round(pic.width / PER_PX));
    const h = Math.max(8, Math.round(pic.height / PER_PX));
    const url = pictureUrl(pic.bin);
    const size = { width: `${w}px`, height: `${h}px` };
    const img = url ? el('img', { class: 'pic', src: url, alt: 'Picture', 'data-id': id, 'data-kind': 'pic', style: size, draggable: 'false' }) : el('span', { class: 'pic none', 'data-id': id, 'data-kind': 'pic', style: size, title: 'Picture' }, 'Picture');
    return pic.boxes.length ? el('span', { class: 'picwrap' }, img, ...pic.boxes.map(box)) : img;
  }
  /** The fill and the lines of a border fill, as CSS. Nothing when the work has no border fills (loaded before). */
  function lookCss(bf, s) {
    const look = bf === undefined ? undefined : doc.borderFills?.[bf];
    if (!look) return false;
    for (const [k, side] of Object.entries(SIDES)) s[`border-${side}`] = look[k] ? borderCss(look[k]) : 'none';
    return look;
  }
  const padCss = (pad) => [pad[2], pad[1], pad[3], pad[0]].map((x) => `${Math.round(x / PER_PX)}px`).join(' ');
  function cell(cid, t) {
    const c = items[cid];
    const s = {};
    const look = lookCss(c.bf, s);
    // the fill goes in a variable, so that the hover and pick marks can lay over it (style.css)
    if (look?.fill) s['--fill'] = look.fill;
    const pad = c.pad ?? t.pad;
    if (pad) s.padding = padCss(pad);
    if (c.h && c.rowSpan === 1) s.height = `${Math.round(c.h / PER_PX)}px`;
    if (c.va) s['vertical-align'] = c.va === 'center' ? 'middle' : 'bottom';
    const body = paras(c.paras);
    return el('td', { 'data-id': cid, 'data-kind': 'cell', class: c.vert ? 'vert' : null, rowspan: c.rowSpan > 1 ? String(c.rowSpan) : null, colspan: c.colSpan > 1 ? String(c.colSpan) : null, style: s }, c.vert ? el('div', { class: 'vtext' }, body) : body);
  }
  function table(id) {
    const t = items[id];
    const rows = Array.from({ length: t.rows }, () => []);
    for (const cid of t.cells) { const c = items[cid]; if (c && rows[c.row]) rows[c.row].push(cid); }
    for (const r of rows) r.sort((a, b) => items[a].col - items[b].col);
    const body = el('tbody', {}, rows.map((r) => el('tr', {}, r.map((cid) => cell(cid, t)))));
    // the widths of the file: the table keeps its width (no wider than the page here) and each column its share
    const widths = columnWidths(t, items);
    const s = {};
    let cols = null;
    if (widths) {
      const sum = widths.reduce((a, b) => a + b, 0);
      s.width = `min(${Math.round(sum / PER_PX)}px, 100%)`;
      s['table-layout'] = 'fixed';
      cols = el('colgroup', {}, widths.map((x) => el('col', { style: { width: `${((x / sum) * 100).toFixed(3)}%` } })));
    }
    // the table's own border fill gives only its fill: with no space between the cells, the cells draw the lines
    const look = t.bf === undefined ? undefined : doc.borderFills?.[t.bf];
    if (look?.fill) s['background-color'] = look.fill;
    return el('div', { class: 'tblwrap' },
      el('button', { type: 'button', class: 'tblhead', 'data-id': id, 'data-kind': 'table', title: 'Pick the whole table' }, `Table, ${t.rows} by ${t.cols}`),
      ...t.boxes.map(box),
      el('table', { class: 'tbl', style: s }, cols, body));
  }

  const pages = pageStarts(model);
  /** The line where a page starts. The first page has only its number, and only when there are more pages. */
  const pageLine = (n) => (n > 1 || pages.size > 1 ? el('div', { class: n > 1 ? 'page' : 'page first', 'data-page': String(n) }, el('span', {}, `Page ${n}`)) : null);

  const root = el('div', { class: 'doc' });
  doc.sections.forEach((sid, k) => {
    const s = items[sid];
    if (s?.type !== 'sec') return;
    const body = s.paras.flatMap((pid, i) => [...(i > 0 && pages.has(pid) ? [pageLine(pages.get(pid))] : []), ...(para(pid) ?? [])]);
    const first = pages.has(s.paras[0]) ? pageLine(pages.get(s.paras[0])) : null;
    root.append(el('section', { class: 'sec', 'data-id': sid, 'data-kind': 'sec' }, first, doc.sections.length > 1 ? el('div', { class: 'secname' }, `Section ${k + 1}`) : null, body));
  });
  return root;
}

/** The offset in its paragraph of a place in the page (a text node and an offset), or null. */
export function offsetOf(node, offset) {
  if (node.nodeType === 3) {
    const span = node.parentElement?.closest('span.t');
    return span ? { para: span.parentElement, at: Number(span.dataset.off) + offset } : null;
  }
  const kids = [...node.childNodes];
  const next = kids[offset];
  if (next?.nodeType === 1 && next.matches('span.t')) return { para: next.parentElement, at: Number(next.dataset.off) };
  const before = kids.slice(0, offset).reverse().find((k) => k.nodeType === 1 && k.matches('span.t'));
  if (before) return { para: before.parentElement, at: Number(before.dataset.off) + before.textContent.length };
  if (node.nodeType === 1 && node.matches('span.t')) return { para: node.parentElement, at: Number(node.dataset.off) + (offset ? node.textContent.length : 0) };
  return null;
}
