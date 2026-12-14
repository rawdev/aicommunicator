// 말하는 칸. 높이가 늘 같은 곳에 있고, 고른 것이 없으면 고르는 방법을 적는다. 고르면 이름이 나오고 글 칸과 [Send] 를 쓸 수 있다.
import { el, keepFocus } from './dom.js';
import { pickText } from './pick.js';

export function makeTalk(app, root) {
  const p = el('p');
  const input = el('input', {
    type: 'text', 'aria-label': 'What to tell the AI about what you picked', maxlength: '4000',
    on: {
      input: () => { app.said = input.value; app.keep(); },
      // Esc 는 쓰던 글이 있으면 칸에서 나오기만 하고(글이 남는다), 없으면 고른 것을 푼다
      keydown: (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); void app.share(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.focusScene(); if (!app.said) app.leave(); } },
    },
  });
  const send = el('button', { type: 'button', class: 'send', on: { click: () => void app.share() } }, 'Send');
  root.replaceChildren(p, el('div', { class: 'line' }, input, send));
  const update = () => {
    const has = app.pick.items.length > 0;
    const can = has && app.canShare();
    input.disabled = !can;
    send.disabled = !can;
    if (input.value !== app.said) input.value = app.said;
    input.placeholder = can ? 'What should change here?' : '';
    let line;
    if (!app.sheet) line = null;
    else if (app.readOnly()) line = 'You can look and listen. Picks are sent while this screen is open for work.';
    else if (!has) line = app.sheet.bars.length ? 'Click a note, an empty place in a bar, or a bar number. Drag over notes to pick several.' : 'Tell the AI what music you want in the chat.';
    const w = has ? pickText(app.sheet, app.pick, app.voiceName) : null;
    const key = JSON.stringify([line, w, app.sent]);
    if (p.dataset.key === key) return;
    p.dataset.key = key;
    keepFocus(root, () => p.replaceChildren(...(w ? [el('b', {}, w.name), w.more ? `, ${w.more}` : '', app.sent ? el('span', { class: 'sent' }, ` sent (${app.sent})`) : ''] : [line ?? ''])));
    p.className = w ? '' : 'hint';
    p.title = w ? `${w.name}, ${w.more}` : line ?? '';
  };
  return { update };
}
