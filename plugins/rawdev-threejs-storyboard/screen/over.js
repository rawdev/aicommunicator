// 장면 위에 겹쳐 그리는 것: 컷의 틀 밖을 옅게 덮기, 컷을 보며 돌린 시점에서 컷에 들어갈 틀의 선, 관절 표시(점과 뼈의 선), 고른 것의 이름표. 화면에만 그리고 MP4 와 AI 의 그림에는 들어가지 않는다(7.5절 4번).
import { TD } from '../src/draw.js';
import { lensFor, placeOn } from './look.js';
import { keyOf, samePick, shortName } from './pick.js';

export function makeOver(app, canvas, tag) {
  const c = canvas.getContext('2d');
  let colors = null;
  const readColors = () => { const s = getComputedStyle(document.documentElement); colors = Object.fromEntries(['accent', 'shade', 'panel', 'line', 'key'].map((k) => [k, s.getPropertyValue(`--${k}`).trim()])); };

  /** cutFrame 은 손으로 돌린 시점을 컷의 카메라로 삼으면 들어갈 16:9 의 틀을 선으로 보일지다(7.2절). */
  const draw = (camera, frame, cutView, cutFrame) => {
    if (!colors) readColors();
    const { w, h, ratio } = app.size;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    const { ix, world } = app;
    const lens = lensFor(camera, frame);
    const place = (p) => placeOn(lens, frame, p);
    if (cutView) {
      // 틀의 안은 그대로 두고 밖만 덮는다
      c.fillStyle = colors.shade;
      c.beginPath();
      c.rect(0, 0, w, h);
      c.rect(frame.x, frame.y, frame.w, frame.h);
      c.fill('evenodd');
      c.strokeStyle = colors.line;
      c.lineWidth = 1;
      c.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1);
    } else if (cutFrame) {
      // 밝은 곳에서도 어두운 곳에서도 보이게 두 색의 점선을 엇갈려 긋는다
      c.save();
      c.lineWidth = 1;
      c.globalAlpha = 0.6;
      c.setLineDash([6, 6]);
      for (const [color, from] of [[colors.panel, 0], [colors.key, 6]]) { c.strokeStyle = color; c.lineDashOffset = from; c.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1); }
      c.restore();
    }
    const dot = (v, r, fill, ring) => { c.beginPath(); c.arc(v[0], v[1], r, 0, 7); c.fillStyle = fill; c.fill(); c.strokeStyle = ring; c.lineWidth = 1.5; c.stroke(); };
    if (app.joints) {
      for (const who of ix.characters.values()) {
        if (world.hidden.has(who.id)) continue;
        const tree = TD.jointTree(ix, who.id);
        const at = tree.map((j) => place(TD.jointPos(ix, world, who.id, j.key)));
        for (const [color, width] of [[colors.panel, 4], [colors.key, 1.5]]) {
          c.strokeStyle = color;
          c.lineWidth = width;
          c.beginPath();
          tree.forEach((j, i) => { if (j.parent >= 0 && at[i] && at[j.parent]) { c.moveTo(at[j.parent][0], at[j.parent][1]); c.lineTo(at[i][0], at[i][1]); } });
          c.stroke();
        }
        for (const v of at) if (v) dot(v, 3.2, colors.key, colors.panel);
      }
    }
    // 고른 관절은 표시를 꺼 두어도 크게 보이고, 가리킨 관절은 표시를 켰을 때만 크게 보인다
    const spot = (item) => (item.character === undefined || world.hidden.has(item.character) ? null : place(TD.jointPos(ix, world, item.character, item.joint)));
    for (const x of app.pick.items) { const v = spot(x); if (v) dot(v, 5.5, colors.accent, colors.panel); }
    if (app.hover && app.joints) { const v = spot(app.hover); if (v) dot(v, 4.8, colors.panel, colors.accent); }
    label(place, frame);
  };

  /** 고른 것 곁의 이름표. 여럿이면 마지막에 고른 것 곁에 수를 적는다. */
  const label = (place) => {
    const { ix, world, pick } = app;
    const last = pick.base && pick.items.some((x) => samePick(x, pick.base)) ? pick.base : pick.items[pick.items.length - 1];
    const owner = last && (last.prop ?? last.character);
    let p = null;
    if (last && !world.hidden.has(owner)) {
      if (last.prop === undefined) p = TD.jointPos(ix, world, last.character, last.joint);
      else { const b = TD.boundsOf(ix, world, last.prop); p = app.point?.prop === last.prop && app.point.at ? app.point.at : b ? [(b[0] + b[3]) / 2, b[4], (b[2] + b[5]) / 2] : TD.mPos(world.props.get(last.prop)); }
    }
    const v = p && place(p);
    const inside = v && v[0] >= 0 && v[1] >= 0 && v[0] <= app.size.w && v[1] <= app.size.h;
    tag.hidden = !inside;
    if (!inside) return;
    const text = pick.items.length > 1 ? `${shortName(ix, last)} and ${pick.items.length - 1} more` : shortName(ix, last);
    if (tag.textContent !== text) tag.textContent = text;
    tag.dataset.pick = keyOf(last);
    const x = TD.clamp(v[0] + 34, 4, Math.max(4, app.size.w - tag.offsetWidth - 50));
    const y = TD.clamp(v[1] - 62, 4, Math.max(4, app.size.h - 26));
    tag.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };
  const clear = () => { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height); tag.hidden = true; };
  return { draw, clear, recolor: () => { colors = null; } };
}
