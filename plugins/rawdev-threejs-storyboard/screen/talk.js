// 말하기 띠(7.1절 2번): 고른 것이 있을 때만 위쪽에 이름과 순간, 글 칸, [Send] 를 보인다. 보낸 뒤의 표시는 aic.animation 과 같다.
import { el, keepFocus } from './dom.js';
import { pickText } from './pick.js';
import { secText } from './time.js';

/** 띠의 첫 줄: 굵은 이름과 그 뒤의 순간. */
export function talkWords(app) {
  const { ix, watch, time } = app;
  const shot = watch?.shot ? ix.shots.get(watch.shot) : null;
  const place = shot ? `cut ${app.numberOf(shot.id)}` : watch?.clip ? `the clip ${ix.clips.get(watch.clip)?.name || watch.clip}` : watch?.pose ? `the pose ${ix.poses.get(watch.pose)?.name || watch.pose}` : 'the rest pose';
  const when = watch?.pose || !watch ? '' : time.range ? ` from ${time.range[0].toFixed(2)} to ${secText(time.range[1])}` : ` at ${secText(app.now)}`;
  const keys = time.keys.list.length ? `, ${time.keys.list.length === 1 ? `${time.keys.list[0].row === 'camera' ? 'camera ' : ''}key at ${secText(time.keys.list[0].t)}` : `${time.keys.list.length} keys`}` : '';
  const more = `${when}${keys}${app.playing ? ' (playing)' : ''}`;
  if (app.pick.items.length) return { name: pickText(ix, app.pick.items), more: `in ${place}${more}` };
  const name = shot ? `Cut ${app.numberOf(shot.id)}, ${shot.name || shot.id}` : place[0].toUpperCase() + place.slice(1);
  return { name, more: more.trim() };
}

export function makeTalk(app, root) {
  const update = () => {
    // 재생하는 동안에는 그림을 가리지 않게 숨긴다. 쓰던 글이 있으면 둔다
    const show = app.ix !== null && app.hasPick() && app.canShare() && !app.dragging && !(app.playing && !app.said);
    root.hidden = !show;
    if (!show) return;
    // 컷, 자세, 클립만 보고 있으면 한 줄로 줄여 그림을 덜 가린다
    root.classList.toggle('one', !app.pick.items.length);
    const w = talkWords(app);
    const line = `${w.name} ${w.more}${app.sent ?? ''}`;
    // 글을 쓰는 동안 칸을 다시 만들지 않는다. 이름과 순간만 바뀐다. Esc 는 쓰던 글이 있으면 칸에서 나오기만 하고(글이 남는다), 없으면 고른 것을 지운다
    if (!root.firstChild) {
      const input = el('input', {
        type: 'text', 'data-keep': 'said', 'aria-label': 'What to tell the AI about this', placeholder: 'What should change here?', value: app.said, maxlength: '4000',
        on: {
          input: (e) => { app.said = e.target.value; app.keep(); },
          keydown: (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); void app.share(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); app.focusScene(); if (!app.said) app.leave(); } },
        },
      });
      root.replaceChildren(el('p'), el('div', { class: 'line' }, input, el('button', { type: 'button', class: 'send', on: { click: () => void app.share() } }, 'Send')));
    }
    const input = root.querySelector('input');
    if (input.value !== app.said) input.value = app.said;
    const p = root.querySelector('p');
    if (p.dataset.line === line) return;
    p.dataset.line = line;
    keepFocus(root, () => p.replaceChildren(el('b', {}, w.name), ` ${w.more}`, app.sent ? el('span', { class: 'sent' }, ` sent (${app.sent})`) : ''));
    p.title = `${w.name} ${w.more}`;
  };
  return { update };
}
