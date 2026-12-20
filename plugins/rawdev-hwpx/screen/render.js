// Draws the document as plain HTML: paragraphs with their alignment, margins, line spacing, numbers and bullets,
// characters with their formats, fonts, spacing and highlight, tables with merged cells and their colors, lines and
// widths, pictures and notes. It is for reading and picking, not a copy of the pages Hangul lays
// out: it draws a thin line with its number where a person started a page (each section and each page break), and,
// when the file has Hangul's line layout, a faint line where Hangul ended a page and a label on what Hangul cut at a
// page end (src/hwpx/pages.ts). It computes no pages of its own.
import { fontKind, objectName, paraNumbers } from '../src/hwpx/model.ts';
import { pageMarks } from '../src/hwpx/pages.ts';
import { el } from './dom.js';

/** HWP units in a CSS pixel: 7200 in an inch, 96 pixels in an inch. */
const PER_PX = 75;
const ALIGN = { LEFT: 'left', CENTER: 'center', RIGHT: 'right', JUSTIFY: 'justify', DISTRIBUTE: 'justify', DISTRIBUTE_SPACE: 'justify' };
/** Alignments that spread the line over the whole width, the last line too: between letters, or between words. */
const SPREAD = { DISTRIBUTE: 'inter-character', DISTRIBUTE_SPACE: 'inter-word' };
/** Points in a CSS pixel, and the size of a superscript or subscript against its letters. */
const PT_PX = 96 / 72;
const SCRIPT_SIZE = 0.7;
const px = (hwp) => `${Math.round(hwp / PER_PX)}px`;
const em = (n) => `${Number(n.toFixed(3))}em`;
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
/** How the screen draws a floating picture by its textWrap: a line of its own, beside the text, or over or under it. */
const WRAP_KIND = { TOP_AND_BOTTOM: 'block', SQUARE: 'side', TIGHT: 'side', THROUGH: 'side', BEHIND_TEXT: 'over behind', IN_FRONT_OF_TEXT: 'over front' };
const NOT_SURE = 'Not sure: something before it on its page changed after Hangul laid the pages out. Hangul lays them out again when it opens the saved file';

/** A list of font names as CSS: the names of the file in their order, then a generic family of the kind of the first. */
export function fontCss(names) {
  return [...names.map((n) => `"${n.replace(/["\\]/g, '\\$&')}"`), fontKind(names[0])].join(', ');
}

/**
 * The letter spacing for the spacing and the width of letters of the file, in em. Spacing is a percent of the letter
 * size. The width is drawn as spacing too, at half its change, because a browser cannot make letters narrower
 * without a transform, which would stop the lines from wrapping: half is between a Hangul letter (one em wide) and
 * Latin letters and digits (about half). It is no less than -0.2em, so that letters do not run into each other.
 */
export function letterSpacing(look) {
  const n = (look.sp ?? 0) + (look.ra === undefined ? 0 : (look.ra - 100) / 2);
  return n ? em(Math.max(-0.2, n / 100)) : null;
}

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
 * Where the screen draws a floating picture (PicFloat in src/hwpx/model.ts): its kind (block, side, or over with
 * behind or front) and its CSS. The screen does not lay out pages, so the picture cannot be put where Hangul puts it on
 * the page: it is drawn at the paragraph that holds it, moved by its offsets only when they are measured from that
 * paragraph or its column (an offset from the paper or the page is left out), and aligned left, center or right.
 */
export function floatLook(f) {
  const kind = WRAP_KIND[f.wrap] ?? 'block';
  const side = f.h[1] === 'RIGHT' || f.h[1] === 'OUTSIDE' ? 'right' : f.h[1] === 'CENTER' ? 'center' : 'left';
  const dx = f.h[0] === 'PARA' || f.h[0] === 'COLUMN' ? f.h[2] : 0;
  const dy = f.v[0] === 'PARA' ? f.v[2] : 0;
  const [ml, mr, mt, mb] = f.m ?? [0, 0, 0, 0];
  const s = {};
  if (kind === 'block') {
    s['text-align'] = side;
    s['margin-top'] = px(mt + Math.max(0, dy));
    s['margin-bottom'] = px(mb);
    if (dx && side !== 'center') s[`padding-${side}`] = px(Math.max(0, side === 'left' ? dx : -dx));
  } else if (kind === 'side') {
    s.float = side === 'right' ? 'right' : 'left';
    s.margin = [mt + Math.max(0, dy), mr + (side === 'right' ? Math.max(0, -dx) : 0), mb, ml + (side === 'right' ? 0 : Math.max(0, dx))].map(px).join(' ');
  } else {
    s.top = px(dy);
    if (side === 'right') s.right = px(-dx);
    else if (side === 'center') { s.left = '50%'; s.transform = `translateX(calc(-50% + ${px(dx)}))`; } else s.left = px(dx);
  }
  return { kind, style: s };
}

/**
 * Draws the model into a new element. pictureUrl(binId) gives a data: address of a picture of the original file,
 * or null while it is not read. Every element of a record has data-id and data-kind.
 */
export function renderDoc(model, pictureUrl) {
  const items = model.items;
  const doc = items[model.doc];
  const base = { size: 10, bold: false, italic: false, underline: false, strike: false, color: '#000000' };
  const sizeOf = (p) => ({ ...base, ...(doc.charPrs[p.cp] ?? {}), ...(p.f ?? {}) }).size;
  const styleOf = (p) => {
    const c = { ...base, ...(doc.charPrs[p.cp] ?? {}), ...(p.f ?? {}) };
    const s = { 'font-size': `${c.size}pt` };
    if (c.bold) s['font-weight'] = '700';
    if (c.italic) s['font-style'] = 'italic';
    if (c.underline || c.strike) s['text-decoration'] = [c.underline && 'underline', c.strike && 'line-through'].filter(Boolean).join(' ');
    if (c.color && c.color !== '#000000') s.color = c.color;
    // the rest of how the letters look; works loaded before the screen drew it have no character looks
    const look = doc.charLooks?.[p.cp];
    if (!look) return s;
    const names = (look.fn ?? []).map((k) => doc.fonts?.[k]).filter(Boolean);
    if (names.length) s['font-family'] = fontCss(names);
    const spacing = letterSpacing(look);
    if (spacing) s['letter-spacing'] = spacing;
    if (look.sh) s['background-color'] = look.sh;
    if (look.va) {
      s['vertical-align'] = look.va === 'sup' ? 'super' : 'sub';
      s['font-size'] = `${Number((c.size * SCRIPT_SIZE).toFixed(1))}pt`;
    }
    return s;
  };

  /** How a paragraph sits: its alignment, and with the looks of the file its margins, indent, spacing and line spacing. */
  function paraCss(p) {
    const align = doc.paraPrs[p.paraPr]?.align;
    const s = { 'text-align': ALIGN[align] ?? 'justify' };
    if (SPREAD[align]) { s['text-align-last'] = 'justify'; s['text-justify'] = SPREAD[align]; }
    const look = doc.paraLooks?.[p.paraPr];
    if (!look) return s;
    const [left, right, indent] = look.m ?? [0, 0, 0];
    // a negative indent hangs the lines after the first: they start further in, and the first line where the margin is
    if (left || right || indent) {
      s['margin-left'] = px(left + Math.max(0, -indent));
      s['margin-right'] = px(right);
      if (indent) s['text-indent'] = px(indent);
    }
    const [prev, next] = look.sp ?? [0, 0];
    s['margin-top'] = px(prev);
    s['margin-bottom'] = px(next);
    if (look.ls) {
      const [kind, v] = look.ls;
      // Hangul measures a line from the size of its largest letters: 100 percent is that size
      const sizes = p.runs.filter((x) => x.t).map(sizeOf);
      const big = (sizes.length ? Math.max(...sizes) : base.size) * PT_PX;
      const line = v / PER_PX;
      if (kind === 'PERCENT') s['line-height'] = String(Math.max(0.5, v / 100));
      else if (kind === 'FIXED') s['line-height'] = `${Math.max(1, Math.round(line))}px`;
      else if (kind === 'AT_LEAST') s['line-height'] = `${Math.round(Math.max(line, big))}px`;
      else if (kind === 'BETWEEN_LINES') s['line-height'] = `${Math.round(big + line)}px`;
    }
    return s;
  }

  const numbers = paraNumbers(model);
  const marks = pageMarks(model);
  function para(id) {
    const p = items[id];
    if (p?.type !== 'para') return null;
    // a paragraph or table Hangul cut at a page end gets a label above it, which is not part of the paragraph
    const cut = marks.cuts.get(id);
    // a picture behind or in front of the text is placed from the paragraph that holds it
    const anchor = p.runs.some((x) => { const f = x.o === 'picture' ? items[x.ids?.[0]]?.float : null; return Boolean(f) && floatLook(f).kind.startsWith('over'); });
    const node = el('div', { class: ['para', cut && 'cut', anchor && 'anchor'].filter(Boolean).join(' '), 'data-id': id, 'data-kind': 'para', style: paraCss(p) });
    // the number or bullet Hangul puts in front: not text of the paragraph, so not picked or sent to the AI as text
    if (numbers.has(id)) {
      const first = p.runs.find((x) => x.t !== undefined);
      const s = first ? styleOf(first) : {};
      delete s['text-decoration'];
      delete s['background-color'];
      node.append(el('span', { class: 'num', style: s }, numbers.get(id)));
    }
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
    const label = cut ? el('div', { class: cut.sure ? 'cutmark' : 'cutmark unsure', title: cut.sure ? 'Hangul cut this at the end of a page when it saved the file' : NOT_SURE }, 'Cut by the page end') : null;
    return [...(label ? [label] : []), node, ...after];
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
    const node = pic.boxes.length ? el('span', { class: 'picwrap' }, img, ...pic.boxes.map(box)) : img;
    if (!pic.float) return node;
    const look = floatLook(pic.float);
    return el('span', { class: `picfloat ${look.kind}`, 'data-wrap': pic.float.wrap, style: look.style }, node);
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

  const pages = [...marks.lines.values()].flat().length + [...marks.cuts.values()].reduce((n, c) => n + c.n, 0);
  /**
   * A page line: where a person started a page ("Page 3"; the first page has only its number, and only when there
   * are more pages), or where Hangul ended one because the text ran over ("Hangul page 2 ends"), dashed and lighter
   * when it is not sure. A number with "?" only counts the lines shown, as the pages before it are not all known.
   */
  const pageLine = (x) => {
    const n = `${x.n}${x.exact ? '' : '?'}`;
    if (x.kind === 'person') return x.n > 1 || pages > 1 ? el('div', { class: x.n > 1 ? 'page' : 'page first', 'data-page': String(x.n) }, el('span', {}, `Page ${n}`)) : null;
    return el('div', { class: x.sure ? 'page soft' : 'page soft unsure', 'data-ends': String(x.n), title: x.sure ? 'Hangul ended this page here when it saved the file' : NOT_SURE }, el('span', {}, `Hangul page ${n} ends`));
  };
  const linesOf = (pid, first) => (marks.lines.get(pid) ?? []).filter((x) => (first ? x.kind === 'person' : true)).map(pageLine);

  const root = el('div', { class: 'doc' });
  doc.sections.forEach((sid, k) => {
    const s = items[sid];
    if (s?.type !== 'sec') return;
    const body = s.paras.flatMap((pid, i) => [...(i > 0 ? linesOf(pid, false) : []), ...(para(pid) ?? [])]);
    const first = linesOf(s.paras[0], true);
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
