// Draws the document as plain HTML: paragraphs with their character formats, tables with merged cells, pictures
// and notes. It is for reading and picking, not a copy of the pages Hangul lays out: a page is shown only where a
// person started it (each section and each page break), with a thin line and its number.
import { objectName, pageStarts } from '../src/hwpx/model.ts';
import { el } from './dom.js';

/** HWP units in a CSS pixel: 7200 in an inch, 96 pixels in an inch. */
const PER_PX = 75;
const ALIGN = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFY: 'justify', DISTRIBUTE: 'justify', DISTRIBUTE_SPACE: 'justify' };
const HIDDEN = new Set(['secPr', 'colPr']);
const BOX_NAMES = { header: 'Header', footer: 'Footer', footNote: 'Footnote', endNote: 'Endnote', textbox: 'Text box', caption: 'Caption' };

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
  function table(id) {
    const t = items[id];
    const rows = Array.from({ length: t.rows }, () => []);
    for (const cid of t.cells) { const c = items[cid]; if (c && rows[c.row]) rows[c.row].push(cid); }
    for (const r of rows) r.sort((a, b) => items[a].col - items[b].col);
    const body = el('tbody', {}, rows.map((r) => el('tr', {}, r.map((cid) => {
      const c = items[cid];
      return el('td', { 'data-id': cid, 'data-kind': 'cell', rowspan: c.rowSpan > 1 ? String(c.rowSpan) : null, colspan: c.colSpan > 1 ? String(c.colSpan) : null }, paras(c.paras));
    }))));
    return el('div', { class: 'tblwrap' },
      el('button', { type: 'button', class: 'tblhead', 'data-id': id, 'data-kind': 'table', title: 'Pick the whole table' }, `Table, ${t.rows} by ${t.cols}`),
      ...t.boxes.map(box),
      el('table', { class: 'tbl' }, body));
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
