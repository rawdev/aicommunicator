// The box to tell the AI. It stays in one place with the same height. Without a pick it says how to pick;
// with one it names it, and the field and [Send] work.
import { el, keepFocus } from './dom.js';
import { pickText } from './pick.js';

export function makeTalk(app, root) {
  const p = el('p');
  const input = el('input', {
    type: 'text', 'aria-label': 'What to tell the AI about what you picked', maxlength: '4000', 'data-keep': 'said',
    on: {
      input: () => { app.said = input.value; },
      keydown: (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); void app.share(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.focusScene(); if (!app.said) app.leave(); }
      },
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
    let line = '';
    if (!app.model?.doc) line = '';
    else if (app.readOnly()) line = 'You can read the document. Picks are sent while this screen is open for work.';
    else if (!has) line = 'Click a paragraph, a table cell or a picture, or select some text. Ctrl adds, Shift picks a run.';
    const w = has && app.model?.doc ? pickText(app.model, app.pick) : null;
    const key = JSON.stringify([line, w, app.sent]);
    if (p.dataset.key === key) return;
    p.dataset.key = key;
    keepFocus(root, () => p.replaceChildren(...(w ? [el('b', {}, w.name), w.more ? `, ${w.more}` : '', app.sent ? el('span', { class: 'sent' }, ` sent (${app.sent})`) : ''] : [line])));
    p.className = w ? '' : 'hint';
    p.title = w ? `${w.name}${w.more ? `, ${w.more}` : ''}` : line;
  };
  return { update };
}
