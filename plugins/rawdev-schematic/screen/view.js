// 회로도 그림. 논리의 그림과 같은 schSvg 가 그리고, 그 위에 고른 것, 마우스를 올린 넷, AI 가 보인 것을 덧그린다. 움직일 수 있는 것은 보는 곳뿐이다.
// 마우스: 누르면 고르고, 끌면 여럿을 고르고, 가운데나 오른쪽 버튼으로 끌면 옮기고, 휠은 크기, 빈 곳을 두 번 누르면 전체 보기다. 손가락: 하나로 끌면 옮기고 둘은 크기다.
import { schPx, schSvg } from '../src/draw.js';
import { SCH_GRID } from '../src/symbols.js';
import { svgEl } from './dom.js';
import { choose, chooseMany, fitView, keyOf, partsIn } from './pick.js';

const adding = (e) => e.shiftKey || e.ctrlKey || e.metaKey;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** 눌린 요소에서 고른 것. 핀 점, 부품, 넷(선, 전원 기호, 이름표, 점) 차례로 본다 */
export function targetOf(node) {
  const n = node?.closest?.('[data-pin],[data-part],[data-net]');
  if (!n) return null;
  if (n.classList.contains('pin')) { const part = n.closest('[data-part]'); return part ? { type: 'pin', id: part.getAttribute('data-part'), pin: n.getAttribute('data-pin') } : null; }
  if (n.hasAttribute('data-net')) return { type: 'net', id: n.getAttribute('data-net') };
  return n.hasAttribute('data-part') ? { type: 'part', id: n.getAttribute('data-part') } : null;
}

export function makeView(app, host) {
  let svg = null;
  let over = null;
  let view = null;      // { cx, cy, k }: 칸의 한가운데에 오는 그림의 점(px)과 화면 1px 의 그림 px
  let fitted = true;    // 사람이 옮기거나 키우지 않았다. 칸이나 그림의 크기가 바뀌면 다시 맞춘다
  let hover = null;
  let region = null;    // 끌고 있는 네모(그림 px)
  let drawn = '';
  let bounds = null;    // 그림의 네모(px)
  let shapes = new Map(); // 넷의 차례 -> 덧그릴 선의 d

  const size = () => [host.clientWidth, host.clientHeight];
  function setView() {
    const [w, h] = size();
    if (!view || !w || !svg) return;
    svg.setAttribute('viewBox', `${view.cx - (w / 2) * view.k} ${view.cy - (h / 2) * view.k} ${w * view.k} ${h * view.k}`);
    app.placeMarks();
  }
  const moved = () => { fitted = false; setView(); app.keep(); };
  function fit() {
    if (!bounds) return;
    view = fitView(bounds, ...size(), 0);
    fitted = true;
    setView();
  }
  /** 격자의 점과 화면의 점(칸의 왼쪽 위에서 px)을 오간다 */
  const toScreen = (g) => { const [w, h] = size(); return [(g[0] * SCH_GRID - view.cx) / view.k + w / 2, (g[1] * SCH_GRID - view.cy) / view.k + h / 2]; };
  const toPicture = (x, y) => { const [w, h] = size(); return [view.cx + (x - w / 2) * view.k, view.cy + (y - h / 2) * view.k]; };
  const place = (e) => { const b = host.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };

  // --- 덧그리기 ---

  const rect = (b, cls, more = 0.5) => `<rect class="${cls}" x="${schPx(b.x0 - more)}" y="${schPx(b.y0 - more)}" width="${schPx(b.x1 - b.x0 + more * 2)}" height="${schPx(b.y1 - b.y0 + more * 2)}" rx="${schPx(0.4)}"/>`;
  /** 넷 하나: 선, 그 넷의 핀 끝, 전원 기호와 이름표 */
  function netShape(id, cls) {
    const L = app.L;
    const k = app.netIndex.get(id);
    if (k === undefined) return '';
    const out = [`<g class="${cls} net">`];
    if (shapes.has(k)) out.push(`<path d="${shapes.get(k)}"/>`);
    for (const p of L.parts) {
      for (const q of p.pins) if (q.net === k) out.push(`<circle cx="${schPx(q.x)}" cy="${schPx(q.y)}" r="${schPx(0.45)}"/>`);
      for (const g of p.powers) if (g.net === k) out.push(rect(g.box, 'box', 0.3));
    }
    for (const l of L.labels) if (l.net === k) out.push(rect(l.box, 'box', 0.3));
    out.push('</g>');
    return out.join('');
  }
  function shapeOf(t, cls) {
    const L = app.L;
    if (t.type === 'net') return netShape(t.id, cls);
    const p = L.parts.find((x) => x.id === t.id);
    if (!p) return '';
    if (t.type === 'part') return rect(p.box, cls);
    const q = p.pins.find((x) => x.n === t.pin);
    return q ? `<g class="${cls} pin"><circle cx="${schPx(q.x)}" cy="${schPx(q.y)}" r="${schPx(0.8)}"/></g>` : '';
  }
  function paint() {
    if (!over) return;
    const out = [];
    const picked = new Set(app.pick.items.map(keyOf));
    // 마우스를 올린 것: 핀이나 선이면 그 넷 전체가 밝아진다
    if (hover && !picked.has(keyOf(hover))) {
      if (hover.type === 'part') out.push(shapeOf(hover, 'hov'));
      else { const net = hover.type === 'net' ? hover.id : app.netOfPin(hover); if (net) out.push(netShape(net, 'hov')); if (hover.type === 'pin') out.push(shapeOf(hover, 'hov')); }
    }
    for (const t of app.pick.items) out.push(shapeOf(t, 'sel'));
    for (const id of app.shown?.targets ?? []) out.push(shapeOf({ type: app.circuit?.nets[id] ? 'net' : 'part', id }, 'ai'));
    if (region) out.push(`<rect class="band" x="${region.x0}" y="${region.y0}" width="${region.x1 - region.x0}" height="${region.y1 - region.y0}"/>`);
    over.innerHTML = out.join('');
  }

  // --- 그리기 ---

  function draw() {
    if (!app.L) { host.replaceChildren(); svg = null; over = null; drawn = ''; view = null; bounds = null; return; }
    const L = app.L;
    // 그림은 논리의 저장 그림과 같다. 사람이 적은 글은 schSvg 가 글자로만 바꾸어 넣는다(schEsc)
    const picture = schSvg(app.lay, L, { hits: true, extra: app.marks });
    if (drawn !== picture) {
      drawn = picture;
      host.innerHTML = picture;
      svg = host.firstElementChild;
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('aria-hidden', 'true');
      over = document.createElementNS(SVG_NS, 'g');
      over.setAttribute('class', 'over');
      svg.append(over);
      shapes = new Map();
      for (const s of L.wires) shapes.set(s.net, `${shapes.get(s.net) ?? ''}M${schPx(s.a[0])} ${schPx(s.a[1])}L${schPx(s.b[0])} ${schPx(s.b[1])}`);
    }
    const pad = 3;
    const b = { x0: schPx(L.bounds.x0 - pad), y0: schPx(L.bounds.y0 - pad), x1: schPx(L.bounds.x1 + pad), y1: schPx(L.bounds.y1 + pad) };
    const changedSize = JSON.stringify(b) !== JSON.stringify(bounds);
    bounds = b;
    if (!view || (fitted && changedSize)) fit(); else setView();
    if (hover && !app.has(hover)) hover = null;
    paint();
  }

  // --- 손 ---

  let down = null;
  let lastTap = null;
  const fingers = new Map();
  const zoom = (at, factor) => {
    if (!view) return;
    const most = Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0) / Math.max(200, size()[0]) * 3;
    const k = Math.max(0.05, Math.min(Math.max(most, 1), view.k * factor));
    const p = toPicture(...at);
    const [w, h] = size();
    view = { cx: p[0] - (at[0] - w / 2) * k, cy: p[1] - (at[1] - h / 2) * k, k };
    moved();
  };
  const spread = () => { const [a, b] = [...fingers.values()]; return { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], far: Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1])) }; };

  host.addEventListener('contextmenu', (e) => e.preventDefault());
  host.addEventListener('pointerdown', (e) => {
    if (!svg) return;
    app.focusScene();
    const at = place(e);
    host.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers.set(e.pointerId, at);
    if (fingers.size === 2) { down = { two: spread() }; region = null; return; }
    if (fingers.size > 2) return;
    down = { id: e.pointerId, at, from: toPicture(...at), view: { ...view }, pan: e.pointerType === 'touch' || e.button !== 0, button: e.button, going: false, target: targetOf(e.target) };
    if (e.pointerType === 'mouse') e.preventDefault();
  });
  host.addEventListener('pointermove', (e) => {
    if (!svg) return;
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
    if (!down) {
      const t = e.pointerType === 'mouse' ? targetOf(document.elementFromPoint(e.clientX, e.clientY)) : null;
      if ((t && keyOf(t)) !== (hover && keyOf(hover)) || t?.type !== hover?.type) { hover = t; paint(); app.hovered(t); }
      return;
    }
    if (e.pointerId !== down.id || (!down.going && Math.hypot(at[0] - down.at[0], at[1] - down.at[1]) < 5)) return;
    down.going = true;
    if (hover) { hover = null; app.hovered(null); }
    if (down.pan) { view = { ...view, cx: down.view.cx - (at[0] - down.at[0]) * view.k, cy: down.view.cy - (at[1] - down.at[1]) * view.k }; moved(); return; }
    const p = toPicture(...at);
    region = { x0: Math.min(down.from[0], p[0]), y0: Math.min(down.from[1], p[1]), x1: Math.max(down.from[0], p[0]), y1: Math.max(down.from[1], p[1]) };
    paint();
  });
  host.addEventListener('pointerup', (e) => {
    fingers.delete(e.pointerId);
    const d = down;
    if (!d || (d.two ? fingers.size > 0 : e.pointerId !== d.id)) return;
    down = null;
    if (d.two) return;
    if (d.going) {
      if (region) {
        const g = { x0: region.x0 / SCH_GRID, y0: region.y0 / SCH_GRID, x1: region.x1 / SCH_GRID, y1: region.y1 / SCH_GRID };
        region = null;
        app.setPick(chooseMany(app.pick, partsIn(app.L, g), adding(e)));
      }
      return;
    }
    if (d.button !== 0 && e.pointerType === 'mouse') return;
    // 빈 곳을 두 번 누르면 전체를 본다
    const now = performance.now();
    if (!d.target && lastTap && now - lastTap.t < 400 && Math.hypot(d.at[0] - lastTap.at[0], d.at[1] - lastTap.at[1]) < 8) { lastTap = null; fit(); app.keep(); return; }
    lastTap = d.target ? null : { t: now, at: d.at };
    app.setPick(choose(app.pick, d.target, adding(e)));
  });
  host.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); down = null; region = null; paint(); });
  host.addEventListener('pointerleave', () => { if (hover && !down) { hover = null; paint(); app.hovered(null); } });
  host.addEventListener('wheel', (e) => { if (!svg) return; e.preventDefault(); zoom(place(e), Math.exp(Math.max(-240, Math.min(240, e.deltaMode ? e.deltaY * 30 : e.deltaY)) * 0.0015)); }, { passive: false });

  return {
    draw, paint, fit,
    toScreen: (g) => (view ? toScreen(g) : null),
    resize: () => { if (!svg || !view || !size()[0]) return; if (fitted) fit(); else setView(); },
    nudge: (x, y) => { if (!view) return; view.cx += x * 60 * view.k; view.cy += y * 60 * view.k; moved(); },
    zoom: (factor) => zoom(size().map((v) => v / 2), factor),
    /** 이 네모(격자)가 보이게 옮긴다. close 면 크게 본다 */
    reveal(box, close) {
      if (!view || !box) return;
      const b = { x0: schPx(box.x0 - 2), y0: schPx(box.y0 - 2), x1: schPx(box.x1 + 2), y1: schPx(box.y1 + 2) };
      const [w, h] = size();
      const corners = [[box.x0, box.y0], [box.x1, box.y1]].map(toScreen);
      const seen = corners.every(([x, y]) => x > 10 && x < w - 10 && y > 10 && y < h - 10);
      if (!close && seen) return;
      view = close ? { ...fitView(b, w, h, 0), k: Math.max(fitView(b, w, h, 0).k, 0.6) } : { ...view, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
      moved();
    },
    state: () => (fitted || !view ? null : { cx: view.cx, cy: view.cy, k: view.k }),
    bring: (v) => { if (v && [v.cx, v.cy, v.k].every(Number.isFinite) && v.k > 0.01 && v.k < 100) { view = { cx: v.cx, cy: v.cy, k: v.k }; fitted = false; } },
    svgText: () => drawn,
  };
}
