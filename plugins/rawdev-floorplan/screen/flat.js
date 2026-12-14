// 위에서 본 그림(2D). AI 의 그림과 같은 drawPlan 이 그리고, 그 위에 고른 것과 방금 바뀐 것을 덧그린다. 움직일 수 있는 것은 보는 곳뿐이다.
// 마우스: 누르면 고르고, 끌면 여럿을 고르고, 가운데나 오른쪽 버튼으로 끌면 옮기고, 휠은 크기다. 손가락: 하나로 끌면 옮기고 둘은 크기다.
import { boxOf, round } from '../src/geometry.ts';
import { dimRoom, drawPlan, lengthText, pathOf, scaleOf } from '../src/draw.ts';
import { along, bounds, kindIn, len, lies, run } from '../src/plan.ts';
import { doorShape, hit, itemCorners, wallCorners, within } from '../src/things.ts';
import { svgEl } from './dom.js';
import { below, choose, chooseMany, fitView } from './pick.js';

const adding = (e) => e.shiftKey || e.ctrlKey || e.metaKey;

export function makeFlat(app, host) {
  const svg = svgEl('svg', { 'aria-hidden': 'true' });
  const base = svgEl('g');
  const over = svgEl('g');
  svg.append(base, over);
  host.replaceChildren(svg);
  let view = null;      // { cx, cy, k }: 칸의 한가운데에 오는 점과 1px 의 cm
  let fitted = true;    // 사람이 옮기거나 키우지 않았다. 칸이나 집의 크기가 바뀌면 다시 맞춘다
  let hover = null;
  let region = null;    // 끌고 있는 네모
  let last = null;      // 마지막으로 누른 곳과 거기 있던 것
  let drawn = '';

  const size = () => [host.clientWidth, host.clientHeight];
  function setView() {
    const [w, h] = size();
    if (!view || !w) return;
    svg.setAttribute('viewBox', `${view.cx - (w / 2) * view.k} ${view.cy - (h / 2) * view.k} ${w * view.k} ${h * view.k}`);
    app.placeMarks();
  }
  const moved = () => { fitted = false; setView(); app.keep(); };
  const around = (b, scale) => fitView(b, { before: dimRoom(scale), after: 20 }, ...size(), app.foot());
  /** 글의 크기. 칸이 좁아 그림이 작으면 글을 키워 읽히게 한다 */
  function scaleFor(b) { const s = scaleOf(b); return Math.round(Math.max(s, Math.min(s * 1.9, around(b, s).k * 0.75)) * 10) / 10; }
  function fit() {
    const b = bounds(app.reader.m);
    view = around(b, scaleFor(b));
    fitted = true;
    setView();
  }
  /** 화면의 점(칸의 왼쪽 위에서 px)과 평면의 점을 오간다 */
  const toScreen = (p) => { const [w, h] = size(); return [(p[0] - view.cx) / view.k + w / 2, (p[1] - view.cy) / view.k + h / 2]; };
  const toPlan = (x, y) => { const [w, h] = size(); return [view.cx + (x - w / 2) * view.k, view.cy + (y - h / 2) * view.k]; };
  const place = (e) => { const b = svg.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };

  // --- 덧그리기 ---

  function shape(t) {
    const r = app.reader;
    const { m } = r;
    if (kindIn(m, t.id) !== t.type) return null;
    if (t.type === 'room') return r.net(t.id);
    if (t.type === 'item') return itemCorners(m.items[t.id]);
    return t.type === 'opening' ? doorShape(r, t.id).rect : wallCorners(r, t.id, 8);
  }
  const path = (t, name) => { const p = shape(t); return p ? `<path class="${name} ${t.type}" d="${pathOf(p)}"/>` : ''; };
  const label = (p, text, side = false) => `<text transform="translate(${round(p).join(' ')})${side ? ' rotate(-90)' : ''}" font-size="${13 * view.k}" stroke-width="${4 * view.k}">${text}</text>`;
  /** 하나를 골랐을 때의 치수. 방은 벽의 안쪽, 벽은 그 길이다. 방의 빈 곳은 누른 점도 보인다 */
  function sizes(t) {
    const r = app.reader;
    const u = app.units;
    if (t.type === 'wall') {
      const w = r.m.walls[t.id];
      const [c, off] = [along(w, len(w) / 2), r.thick(t.id) / 2 + 9 * view.k];
      return label(lies(w) ? [c[0], c[1] - off] : [c[0] - off, c[1]], lengthText(len(w), u), !lies(w));
    }
    if (t.type !== 'room') return '';
    const b = r.netBox(t.id);
    const e = 5 * view.k;
    const [x, y] = [b.x1 - Math.min(16 * view.k, (b.x1 - b.x0) / 4), b.y1 - Math.min(16 * view.k, (b.y1 - b.y0) / 4)];
    const lines = `M${b.x0} ${y}H${b.x1}M${b.x0} ${y - e}v${e * 2}M${b.x1} ${y - e}v${e * 2}M${x} ${b.y0}V${b.y1}M${x - e} ${b.y0}h${e * 2}M${x - e} ${b.y1}h${e * 2}`;
    const at = t.at ? `<path class="at" d="M${t.at[0] - 2 * e} ${t.at[1]}h${4 * e}M${t.at[0]} ${t.at[1] - 2 * e}v${4 * e}"/>` : '';
    return `<path d="${lines}"/>${at}${label([(b.x0 + b.x1) / 2, y - 6 * view.k], lengthText(b.x1 - b.x0, u))}${label([x - 6 * view.k, (b.y0 + b.y1) / 2], lengthText(b.y1 - b.y0, u), true)}`;
  }
  function paint() {
    if (!app.reader || !view) { over.innerHTML = ''; return; }
    const { m } = app.reader;
    const picked = new Set(app.pick.items.map((t) => t.id));
    const out = [];
    for (const id of app.fresh) if (kindIn(m, id)) out.push(path({ type: kindIn(m, id), id }, 'new'));
    if (hover && !picked.has(hover.id)) out.push(path(hover, 'hov'));
    const line = new Set(app.pick.items.filter((t) => t.type === 'wall').flatMap((t) => run(m, t.id)));
    for (const id of line) if (!picked.has(id)) out.push(path({ type: 'wall', id }, 'line'));
    for (const t of app.pick.items) out.push(path(t, 'sel'));
    for (const id of app.shown?.targets ?? []) if (kindIn(m, id)) out.push(path({ type: kindIn(m, id), id }, 'ai'));
    if (app.pick.items.length === 1) out.push(`<g class="sizes">${sizes(app.pick.items[0])}</g>`);
    if (region) out.push(`<rect class="band" x="${region.x0}" y="${region.y0}" width="${region.x1 - region.x0}" height="${region.y1 - region.y0}"/>`);
    over.innerHTML = out.join('');
  }

  // --- 그리기 ---

  function draw() {
    if (host.hidden) return;
    if (!app.reader) { base.innerHTML = ''; over.innerHTML = ''; drawn = ''; view = null; return; }
    const { m } = app.reader;
    const lower = app.house.floors[app.house.order[app.house.order.indexOf(app.floor) - 1]] ?? null;
    const picture = drawPlan(app.reader, { units: app.units, marks: app.notices.map((n) => n.at), below: lower, scale: scaleFor(bounds(m)) });
    const b = JSON.stringify(bounds(m));
    // 이름은 drawPlan 이 글자로만 바꾸어 넣는다(esc)
    if (drawn !== picture) { drawn = picture; base.innerHTML = picture; }
    if (!view || (fitted && draw.bounds !== b)) fit(); else setView();
    draw.bounds = b;
    if (hover && kindIn(m, hover.id) !== hover.type) hover = null;
    paint();
  }

  // --- 손 ---

  let down = null;
  const fingers = new Map();
  const under = (e, p) => hit(app.reader, p, (e.pointerType === 'touch' ? 14 : 6) * view.k);
  const zoom = (at, factor) => {
    const b = bounds(app.reader.m);
    const most = (Math.max(b.x1 - b.x0, b.y1 - b.y0) * 4) / Math.max(200, size()[0]);
    const k = Math.max(0.08, Math.min(Math.max(most, 1), view.k * factor));
    const p = toPlan(...at);
    const [w, h] = size();
    view = { cx: p[0] - (at[0] - w / 2) * k, cy: p[1] - (at[1] - h / 2) * k, k };
    moved();
    paint();
  };
  const spread = () => { const [a, b] = [...fingers.values()]; return { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], far: Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1])) }; };

  svg.addEventListener('contextmenu', (e) => e.preventDefault());
  svg.addEventListener('pointerdown', (e) => {
    if (!app.reader) return;
    app.focusScene();
    const at = place(e);
    svg.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers.set(e.pointerId, at);
    if (fingers.size === 2) { down = { two: spread() }; region = null; return; }
    if (fingers.size > 2) return;
    down = { id: e.pointerId, at, from: toPlan(...at), view: { ...view }, pan: e.pointerType === 'touch' || e.button !== 0, button: e.button, going: false };
    if (e.pointerType === 'mouse') e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!app.reader) return;
    const at = place(e);
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, at);
    if (down?.two) {
      const now = spread();
      const { two } = down;
      down.two = now;
      view.cx -= (now.at[0] - two.at[0]) * view.k;
      view.cy -= (now.at[1] - two.at[1]) * view.k;
      zoom(now.at, two.far / now.far);
      return;
    }
    const p = toPlan(...at);
    if (!down) {
      const t = e.pointerType === 'mouse' ? under(e, p)[0] ?? null : null;
      if (t?.id !== hover?.id) { hover = t; paint(); }
      return;
    }
    if (e.pointerId !== down.id || (!down.going && Math.hypot(at[0] - down.at[0], at[1] - down.at[1]) < 5)) return;
    down.going = true;
    hover = null;
    if (down.pan) { view = { ...view, cx: down.view.cx - (at[0] - down.at[0]) * view.k, cy: down.view.cy - (at[1] - down.at[1]) * view.k }; moved(); } else { region = boxOf([down.from, p]); paint(); }
  });
  svg.addEventListener('pointerup', (e) => {
    fingers.delete(e.pointerId);
    const d = down;
    if (!d || (d.two ? fingers.size > 0 : e.pointerId !== d.id)) return;
    down = null;
    if (d.two) return;
    if (d.going) {
      if (region) { const b = region; region = null; app.setPick(chooseMany(app.pick, within(app.reader, b), adding(e))); }
      return;
    }
    if (d.button !== 0) return;
    const p = toPlan(...d.at);
    const all = under(e, p);
    const key = all.map((t) => t.id).join(' ');
    const again = !adding(e) && last && last.key === key && Math.hypot(d.at[0] - last.at[0], d.at[1] - last.at[1]) < 6 && all.some((t) => t.id === app.pick.items[0]?.id);
    last = { key, at: d.at };
    const t = again ? below(all, app.pick) : all[0] ?? null;
    app.setPick(choose(app.pick, t && (t.type === 'room' ? { ...t, at: round(p) } : t), adding(e)));
  });
  svg.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); down = null; region = null; paint(); });
  svg.addEventListener('pointerleave', () => { if (hover && !down) { hover = null; paint(); } });
  svg.addEventListener('wheel', (e) => { if (!app.reader) return; e.preventDefault(); zoom(place(e), Math.exp(Math.max(-240, Math.min(240, e.deltaMode ? e.deltaY * 30 : e.deltaY)) * 0.0015)); }, { passive: false });

  return {
    draw, paint, fit, toScreen: (p) => toScreen(p),
    resize: () => { if (!app.reader || !view || !size()[0]) return; if (fitted) fit(); draw(); },
    nudge: (x, y) => { view.cx += x * 60 * view.k; view.cy += y * 60 * view.k; moved(); },
    zoom: (factor) => zoom(size().map((v) => v / 2), factor),
    /** 이 점들이 보이게 옮긴다. close 면 크게 본다 */
    reveal(points, close) {
      const b = boxOf(points);
      const [w, h] = size();
      const seen = points.map(toScreen).every(([x, y]) => x > 20 && x < w - 20 && y > 20 && y < h - 20 - app.foot());
      if (!close && seen) return;
      view = close ? fitView(b, { before: 60, after: 60 }, w, h, app.foot()) : { ...view, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
      moved();
      paint();
    },
    /** 방의 이름표의 오른쪽(칸의 왼쪽 위에서 px). 링크 표시를 그 옆에 둔다 */
    besideName(id) {
      const n = base.querySelector(`[data-label="${CSS.escape(id)}"]`);
      if (!n) return null;
      const [a, b] = [n.getBoundingClientRect(), svg.getBoundingClientRect()];
      return [a.right - b.left + 14, a.top - b.top + a.height / 2];
    },
    state: () => (fitted || !view ? null : { cx: view.cx, cy: view.cy, k: view.k }),
    bring: (v) => { if (v && [v.cx, v.cy, v.k].every(Number.isFinite) && v.k > 0.05) { view = { cx: v.cx, cy: v.cy, k: v.k }; fitted = false; draw.bounds = JSON.stringify(bounds(app.reader.m)); } },
  };
}
