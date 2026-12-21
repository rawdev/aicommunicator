// 화면 요소를 만드는 작은 도구들.
export const byId = (id) => document.getElementById(id);

/** HTML 글자로 옮긴다. 그리는 글은 모두 이것을 거친다. */
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function el(tag, props, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === 'class') n.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : String(c));
  }
  return n;
}

let toastTimer = null;
export function toast(text, bad = false) {
  const t = byId('toast');
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
}

export const num = (n) => Number(n).toLocaleString('en-US');
export const many = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
export const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
