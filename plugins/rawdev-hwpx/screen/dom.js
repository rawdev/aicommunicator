// Helpers that make elements. Text from the work always goes in as text nodes, never as HTML.
export const byId = (id) => document.getElementById(id);

export function el(tag, props, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === 'class') n.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) n.style.setProperty(sk, sv);
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : String(c));
  }
  return n;
}

// Icons are fixed line drawings (20 by 20). No text of a person or the AI goes into them
const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  open: ['M3 6.5V15.5h14V8H9.5L8 6.5z', 'M10 9.5v4.5M8 12l2 2 2-2'],
  save: ['M10 3v9M6.5 8.5L10 12l3.5-3.5M3.5 14v3h13v-3'],
  push: ['M4 3h12M4 17h12', 'M10 6v8M7 11l3 3 3-3'],
};
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  for (const d of ICONS[name]) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
/** A button with an icon and a word. */
export const toolButton = (name, label, title, onClick) => el('button', { type: 'button', class: 'tool', 'data-tool': name, title, on: { click: onClick } }, icon(name), label);

/** Keeps the focus and the caret of the field being typed in while the screen draws again (plugin guide 4.7). */
export function keepFocus(root, fn) {
  const a = document.activeElement;
  const id = a && root.contains(a) ? a.getAttribute('data-keep') : null;
  const caret = id && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  fn();
  if (!id) return;
  const next = [...root.querySelectorAll('[data-keep]')].find((n) => n.getAttribute('data-keep') === id);
  if (!next) return;
  next.focus({ preventScroll: true });
  if (caret) next.setSelectionRange(caret[0], caret[1]);
}

let toastTimer = null;
export function toast(text, bad = false) {
  const n = byId('toast');
  n.textContent = text;
  n.classList.toggle('bad', bad);
  n.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { n.hidden = true; }, bad ? 9000 : 4000);
}
export function busy(text) { byId('making').textContent = text; byId('making').hidden = !text; }
