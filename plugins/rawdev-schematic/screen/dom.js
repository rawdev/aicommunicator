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
export const svgEl = (tag, props = {}) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); return n; };
const ICONS = {
  notices: ['M10 2.8L18 16.8H2z', 'M10 8v4.3', 'M10 14.6v.2'],
  export: ['M10 3v9M6.5 8.5L10 12l3.5-3.5M3.5 14v3h13v-3'],
  manual: ['M10 5.2C8.4 4 6 3.6 3 3.8v11.6c3-.2 5.4.2 7 1.4 1.6-1.2 4-1.6 7-1.4V3.8c-3-.2-5.4.2-7 1.4z', 'M10 5.2v11.6'],
};
export function icon(name) {
  const svg = svgEl('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' });
  for (const d of ICONS[name]) svg.append(svgEl('path', { d }));
  return svg;
}
/** 아이콘 버튼. 이름은 읽어 주는 프로그램과 마우스를 올렸을 때의 글(title)에 둔다. */
export const iconButton = (name, label, onClick, extra = {}) => el('button', { type: 'button', class: 'ic', 'aria-label': label, title: label, on: { click: onClick }, ...extra }, icon(name));
export const press = (b, on) => b.setAttribute('aria-pressed', on ? 'true' : 'false');

/** 다시 그리는 동안 쓰던 칸의 초점을 지킨다(plugin-guide 4.7절). 칸은 data-keep 으로 다시 찾는다. */
export function keepFocus(root, fn) {
  const a = document.activeElement;
  const id = a && root.contains(a) ? a.getAttribute('data-keep') : null;
  fn();
  if (id) [...root.querySelectorAll('[data-keep]')].find((n) => n.getAttribute('data-keep') === id)?.focus({ preventScroll: true });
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
