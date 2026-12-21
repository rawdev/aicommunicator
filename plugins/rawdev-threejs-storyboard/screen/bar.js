// 시간 막대(7.4절): 재생과 멈춤, 지금 순간과 프레임, 카메라 줄과 고른 것의 줄의 키. 누르면 그 순간, 끌면 구간, 키를 누르면 그 키를 고른다.
import { el, icon, iconButton, press, relabel } from './dom.js';
import { fpsOf, frameOf, lengthOf, pickKey, rowsOf, secText, snap } from './time.js';
import { timedReferences } from '../src/references.js';

export function makeBar(app, root) {
  const play = iconButton('play', 'Play (Space)', () => app.togglePlay());
  const playAll = el('button', {
    id: 'play-all', type: 'button', class: 'ic', disabled: true,
    title: app.caps.language === 'ko' ? '선택한 컷부터 마지막 컷까지 재생' : 'Play from the selected cut to the end',
    on: { click: () => app.playAll() },
  }, app.caps.language === 'ko' ? '전체 재생' : 'Play all');
  const through = iconButton('through', 'Play on through the next cuts', () => { app.through = !app.through; press(through, app.through); app.keep(); }, { class: 'ic small' });
  const repeat = iconButton('reset', 'Repeat playback', () => { app.repeat = !app.repeat; press(repeat, app.repeat); app.keep(); }, { class: 'ic small', id: 'repeat-playback' });
  const at = el('b');
  const all = document.createTextNode('');
  const frame = el('span');
  const names = el('div', { class: 'names' });
  const lanes = el('div', { id: 'lanes' });
  const range = el('i', { id: 'range' });
  const now = el('i', { id: 'now' });
  const over = el('div', { class: 'inner' }, range, now);
  root.replaceChildren(play, playAll, el('div', { class: 'clock' }, at, all, el('br'), frame), through, repeat, names, lanes);
  let drawn = '';
  let rows = [];
  const percent = (t) => { const l = lengthOf(app.ix, app.watch); return `${l > 0 ? (t / l) * 100 : 0}%`; };

  const keyButton = (row, t) => {
    const b = el('button', {
      type: 'button', class: 'k', style: { left: percent(t) }, 'data-row': row.id, 'data-t': String(t), 'aria-label': `${row.name} key at ${secText(t)}`, title: `${row.name} key at ${secText(t)}`,
      on: {
        pointerdown: (e) => e.stopPropagation(),
        click: (e) => app.pickTime({ keys: pickKey(app.time.keys, { row: row.id, t }, e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'span' : 'one', rows), now: t }),
      },
    });
    return b;
  };

  /** 줄과 키를 다시 만든다. 달라진 것이 없으면 그대로 둔다. */
  const update = () => {
    rows = app.ix ? rowsOf(app.ix, app.watch, app.pick.items) : [];
    const shot = app.ix?.shots.get(app.watch?.shot);
    const anchors = timedReferences(shot);
    const key = JSON.stringify([app.watch, rows, app.ix && lengthOf(app.ix, app.watch)]);
    const signature = JSON.stringify([key, anchors]);
    if (signature !== drawn) {
      drawn = signature;
      const references = anchors.map(({ t, file }, i) => file && el('i', { class: 'ref-segment', 'data-file': file, style: { left: percent(t), width: percent((anchors[i + 1]?.t ?? shot.length) - t) } }));
      root.toggleAttribute('data-references', Boolean(anchors.length));
      names.replaceChildren(...rows.map((r) => el('div', { class: r.picked ? 'on' : '', title: r.name }, r.name)), ...(anchors.length ? [el('div', {}, 'References')] : []));
      lanes.replaceChildren(...rows.map((r) => el('div', { class: 'lane', 'data-row': r.id }, el('div', { class: 'inner' }, r.keys.map((t) => keyButton(r, t))))),
        ...(anchors.length ? [el('div', { class: 'lane', 'data-row': 'references' }, el('div', { class: 'inner' }, references))] : []), ...(rows.length ? [over] : []));
    }
    for (const b of lanes.querySelectorAll('.k')) press(b, app.time.keys.list.some((k) => k.row === b.dataset.row && String(k.t) === b.dataset.t));
    playAll.disabled = !app.ix?.shots.size;
    through.hidden = !app.watch?.shot;
    press(through, app.through);
    repeat.hidden = !app.watch?.shot;
    press(repeat, app.repeat);
    tick();
  };

  /** 지금 순간만 고친다. 재생하는 동안 매 장면 부른다. */
  const tick = () => {
    const length = app.ix ? lengthOf(app.ix, app.watch) : 0;
    const moving = length > 0;
    play.disabled = !moving;
    const label = app.playing ? 'Pause (Space)' : 'Play (Space)';
    if (play.title !== label) { relabel(play, label); play.replaceChildren(icon(app.playing ? 'pause' : 'play')); }
    at.textContent = app.now.toFixed(2);
    all.data = moving ? ` / ${length.toFixed(2)} s` : ' s';
    frame.textContent = app.watch?.pose ? 'pose' : `frame ${app.ix ? frameOf(app.now, fpsOf(app.ix, app.watch)) : 0}`;
    now.style.left = percent(app.now);
    const r = app.time.range;
    range.hidden = !r;
    if (r) { range.style.left = percent(r[0]); range.style.width = `calc(${percent(r[1])} - ${percent(r[0])})`; }
    app.references.tick();
  };

  // --- 누르기와 끌기 ---
  let drag = null;
  const timeAt = (e) => {
    const b = over.getBoundingClientRect();
    const length = lengthOf(app.ix, app.watch);
    return snap(((e.clientX - b.left) / Math.max(1, b.width)) * length, fpsOf(app.ix, app.watch), length);
  };
  lanes.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !rows.length) return;
    app.setPlaying(false);
    drag = { x: e.clientX, from: timeAt(e), moved: false };
    lanes.setPointerCapture(e.pointerId);
    app.setNow(drag.from);
  });
  lanes.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x) <= 4) return;
    drag.moved = true;
    const t = timeAt(e);
    app.time.range = [Math.min(drag.from, t), Math.max(drag.from, t)];
    app.setNow(t);
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    // 끌기는 구간, 누르기는 그 순간이다. 어느 쪽이든 고른 키는 풀린다
    const r = d.moved && e.type === 'pointerup' ? app.time.range : null;
    app.pickTime({ range: r && r[1] > r[0] ? r : null, now: app.now });
  };
  lanes.addEventListener('pointerup', end);
  lanes.addEventListener('pointercancel', end);
  return { update, tick };
}
