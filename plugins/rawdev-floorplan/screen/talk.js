// 말하는 칸. 높이가 늘 같은 곳에 있고, 고른 것이 없으면 고르는 방법을 적는다. 고르면 이름과 크기가 나오고 글 칸과 [Send] 를 쓸 수 있다.
import { lengthText } from '../src/draw.ts';
import { nameOf, sizeOf } from '../src/say.ts';
import { el } from './dom.js';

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
  root.replaceChildren(p, input, send);

  function names() {
    const { items } = app.pick;
    const all = items.map((t) => nameOf(app.reader, t));
    return all.length > 2 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(', ');
  }
  function update() {
    const has = app.pick.items.length > 0;
    const can = has && app.canShare();
    input.disabled = !can;
    send.disabled = !can;
    if (input.value !== app.said) input.value = app.said;
    input.placeholder = can ? 'What should change here?' : '';
    const why = app.readOnly() ? app.whyNot() : '';
    let parts;
    if (has) {
      const one = app.pick.items.length === 1;
      const more = app.pick.note ? app.pick.note.text : one ? sizeOf(app.reader, app.pick.items[0], app.units, lengthText) : '';
      parts = [el('b', {}, names()), more && el('span', { class: app.pick.note ? 'look' : '' }, ` ${more}`), app.sent && el('span', { class: 'sent' }, ` sent (${app.sent})`), why && el('span', { class: 'off' }, ` ${why}`)];
    } else if (why) parts = [why];
    else parts = [!app.house ? '' : app.reader ? (matchMedia('(max-width: 720px)').matches ? 'Tap a wall, a room, a door or an item' : app.mode === '3d' ? 'Click a wall, a room, a door or an item. Drag to turn the view' : 'Click a wall, a room, a door or an item. Drag to pick several') : 'Tell the AI in the chat what place you want to draw'];
    p.replaceChildren(...parts.filter(Boolean));
    p.className = has ? '' : 'hint';
    p.title = p.textContent;
    // 보낼 수 없는 동안에는 글 칸 대신 그 이유를 넓게 적는다. 쓰던 글은 남는다
    root.classList.toggle('quiet', Boolean(why));
  }
  return { update };
}
