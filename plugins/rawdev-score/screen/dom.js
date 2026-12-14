// 화면의 요소를 만드는 도우미. 작업에서 온 글은 언제나 글 노드로만 들어간다(HTML 로 읽지 않는다).
export const byId = (id) => document.getElementById(id);

export function el(tag, props, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === 'class') n.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'value') n.value = v;
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) n.style.setProperty(sk, sv);
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : String(c));
  }
  return n;
}

// 아이콘은 정해진 선 그림이다(20x20). 사람이나 AI 의 글이 들어가지 않는다
const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  play: ['M6.5 4l9 6-9 6z'],
  stop: ['M5.5 5.5h9v9h-9z'],
  onward: ['M3.5 4v12', 'M8 4.5l8 5.5-8 5.5z'],
  out: ['M5 10h10'],
  in: ['M5 10h10M10 5v10'],
  voices: ['M3 8v4h3l4 3.5v-11L6 8z', 'M13 7.5a3.5 3.5 0 0 1 0 5M15.3 5a7 7 0 0 1 0 10'],
  export: ['M10 3v9M6.5 8.5L10 12l3.5-3.5M3.5 14v3h13v-3'],
  link: ['M8.5 11.5a3 3 0 0 0 4.3 0l2.7-2.7a3 3 0 0 0-4.3-4.3l-1 1', 'M11.5 8.5a3 3 0 0 0-4.3 0l-2.7 2.7a3 3 0 0 0 4.3 4.3l1-1'],
};
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  for (const d of ICONS[name]) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); if (name === 'play') p.setAttribute('fill', 'currentColor'); svg.append(p); }
  return svg;
}
/** 아이콘 버튼. 이름은 읽어 주는 프로그램과 마우스를 올렸을 때의 글(title)에 둔다. */
export const iconButton = (name, label, onClick, extra = {}) => el('button', { type: 'button', class: 'ic', 'aria-label': label, title: label, on: { click: onClick }, ...extra }, icon(name));
export const relabel = (b, label) => { if (b.title !== label) { b.title = label; b.setAttribute('aria-label', label); } };
export const press = (b, on) => b.setAttribute('aria-pressed', on ? 'true' : 'false');

/** 다시 그리는 동안 쓰던 칸의 초점과 글자 위치를 지킨다(plugin-guide 4.7절). 칸은 data-keep 으로 다시 찾는다. */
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

/** 여러 번 불러도 다음 그림에 한 번만 한다. */
export function once(fn) {
  let asked = false;
  return () => { if (asked) return; asked = true; requestAnimationFrame(() => { asked = false; fn(); }); };
}

let toastTimer = null;
export function toast(text, bad = false) {
  const n = byId('toast');
  n.textContent = text;
  n.classList.toggle('bad', bad);
  n.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { n.hidden = true; }, bad ? 7000 : 3500);
}
