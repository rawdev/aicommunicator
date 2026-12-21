// What the person picked, and what goes to the AI. Pure functions that do not know the page.
//
// A pick is { items, anchor }. An item is { kind, id } with kind "para", "cell", "table" or "pic", or
// { kind: "text", id, from, to, text } for characters from..to of the paragraph id.
// The logic reads what payloadOf gives (src/pick.ts, rawdev.hwpx/pick-1).
import { piecesText } from '../src/hwpx/model.ts';

export const emptyPick = () => ({ items: [], anchor: null });
export const itemKey = (x) => (x.kind === 'text' ? `text ${x.id} ${x.from} ${x.to}` : `${x.kind} ${x.id}`);
const MAX = 200;

/** The paragraphs of a cell, as one text. */
const cellText = (model, id) => (model.items[id]?.paras ?? []).map((p) => piecesText(model.items[p]?.runs ?? [])).join('\n');

/** The items from the anchor to this one: paragraphs of the same list, or a block of cells of the same table. */
function spanOf(model, a, b) {
  if (a.kind !== b.kind) return null;
  if (a.kind === 'para') {
    const pa = model.items[a.id];
    const pb = model.items[b.id];
    if (!pa || !pb || pa.in !== pb.in) return null;
    const list = model.items[pa.in]?.paras ?? [];
    const [i, j] = [list.indexOf(a.id), list.indexOf(b.id)];
    return list.slice(Math.min(i, j), Math.max(i, j) + 1).map((id) => ({ kind: 'para', id }));
  }
  if (a.kind === 'cell') {
    const ca = model.items[a.id];
    const cb = model.items[b.id];
    if (!ca || !cb || ca.in !== cb.in) return null;
    const [r0, r1] = [Math.min(ca.row, cb.row), Math.max(ca.row + ca.rowSpan, cb.row + cb.rowSpan) - 1];
    const [c0, c1] = [Math.min(ca.col, cb.col), Math.max(ca.col + ca.colSpan, cb.col + cb.colSpan) - 1];
    return (model.items[ca.in]?.cells ?? []).filter((id) => { const c = model.items[id]; return c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0; }).map((id) => ({ kind: 'cell', id }));
  }
  return null;
}

/** Click: how is "one", "add" (Ctrl or Cmd) or "span" (Shift). */
export function choose(model, pick, item, how) {
  if (!item) return how === 'one' ? emptyPick() : pick;
  if (how === 'add') {
    const k = itemKey(item);
    const has = pick.items.some((x) => itemKey(x) === k);
    const items = has ? pick.items.filter((x) => itemKey(x) !== k) : [...pick.items, item];
    return { items: items.slice(0, MAX), anchor: has ? pick.anchor : item };
  }
  if (how === 'span' && pick.anchor) {
    const span = spanOf(model, pick.anchor, item);
    if (span) return { items: span.slice(0, MAX), anchor: pick.anchor };
  }
  return { items: [item], anchor: item };
}

/** After a change: drops what is gone, and a piece of text that is not there any more. */
export function keepPick(model, pick) {
  const items = pick.items.filter((x) => {
    const it = model.items[x.id];
    if (!it) return false;
    if (x.kind === 'text') return it.type === 'para' && piecesText(it.runs).slice(x.from, x.to) === x.text;
    return it.type === x.kind;
  });
  return items.length === pick.items.length ? pick : { items, anchor: null };
}

/** What setPick and shareSelection send. */
export function payloadOf(model, pick) {
  const items = pick.items.map((x) => {
    const it = model.items[x.id];
    if (x.kind === 'text') return { kind: 'text', id: x.id, from: x.from, to: x.to, text: x.text.slice(0, 2000) };
    if (x.kind === 'para') return { kind: 'para', id: x.id, text: piecesText(it?.runs ?? []).slice(0, 2000) };
    if (x.kind === 'cell') return { kind: 'cell', id: x.id, text: cellText(model, x.id).slice(0, 2000) };
    return { kind: x.kind, id: x.id };
  });
  return { payload: { v: 1, items }, records: [...new Set(items.map((x) => x.id))].slice(0, MAX) };
}

const short = (s, n = 40) => { const t = s.replace(/\s+/g, ' ').trim(); return [...t].length > n ? `${[...t].slice(0, n).join('')}...` : t; };

/** The pick in a few words for the person. */
export function pickText(model, pick) {
  const { items } = pick;
  if (!items.length) return null;
  if (items.length === 1) {
    const [x] = items;
    const it = model.items[x.id];
    if (x.kind === 'text') return { name: `"${short(x.text)}"`, more: 'in a paragraph' };
    if (x.kind === 'para') return { name: 'Paragraph', more: `"${short(piecesText(it?.runs ?? []))}"` };
    if (x.kind === 'cell') return { name: `Cell, row ${it.row + 1}, column ${it.col + 1}`, more: `"${short(cellText(model, x.id))}"` };
    if (x.kind === 'table') return { name: 'Table', more: `${it.rows} rows by ${it.cols} columns` };
    return { name: 'Picture', more: '' };
  }
  const kinds = new Set(items.map((x) => x.kind));
  const names = { para: 'paragraphs', cell: 'cells', table: 'tables', pic: 'pictures', text: 'pieces of text' };
  return { name: kinds.size === 1 ? `${items.length} ${names[items[0].kind]}` : `${items.length} places`, more: '' };
}
