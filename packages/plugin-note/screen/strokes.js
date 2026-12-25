// 그림 층의 선(stroke record, 0.2.0)을 노트 위에 그린다. 화면과 저장(HTML, PNG)이 같은 것을 쓴다.
// 선의 점은 붙은 블록의 왼쪽 위에서 잰 px 라서, 그 블록이 지금 놓인 곳에 더해 그린다. 위의 블록이 길어지면 선도 블록과 함께 내려간다.
// 블록을 잃은 선(lost)과 숨긴 층의 선은 그리지 않는다. 짐작해서 다른 곳에 그리지 않는다.
import { mpContrast } from '../../mark-pen/src/mark-pen.js';
import { noteStrokeNumbers } from '../src/note.js';

const NS = 'http://www.w3.org/2000/svg';
export const LAYERS = ['ai', 'me'];

const r1 = (v) => Math.round(v * 10) / 10 || 0;

/** 노트의 맨 위 블록들. 블록은 노트(.note)의 바로 아래에 있다. */
export const blockEls = (noteEl) => [...noteEl.children].filter((e) => e.dataset && e.dataset.block);

/** 블록의 왼쪽 위와 크기(노트 안의 px). 노트는 position: relative 라 블록의 offsetParent 다. 화면이 줄어 보여도 이 값은 쪽의 px 그대로다. */
export function blockBox(be) {
  return { id: be.dataset.block, x: be.offsetLeft, y: be.offsetTop, w: be.offsetWidth, h: be.offsetHeight };
}

/**
 * 노트 안의 점(px) 아래의 블록. 블록 안이면 그 블록, 블록 사이나 여백이면 위아래로 가장 가까운 블록이다. 블록이 없으면 null.
 * 사람이 그린 선은 첫 점의 이 블록에 붙는다.
 */
export function blockUnder(noteEl, [x, y]) {
  let best = null;
  let bestD = Infinity;
  for (const be of blockEls(noteEl)) {
    const b = blockBox(be);
    const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - (b.y + b.h) : 0;
    const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
    const d = dy * 10000 + dx;
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

/** 선들이 지나는 블록들(노트 안의 네모가 겹치는 블록). 고른 선을 AI 에게 보낼 때 쓴다. */
export function blocksOver(noteEl, box) {
  const out = [];
  for (const be of blockEls(noteEl)) {
    const b = blockBox(be);
    if (b.x <= box.x1 && b.x + b.w >= box.x0 && b.y <= box.y1 && b.y + b.h >= box.y0) out.push(b.id);
  }
  return out.slice(0, 20);
}

/** 선 하나가 노트 안에서 차지하는 네모. 붙은 블록이 없으면 null. */
export function strokeBox(noteEl, st) {
  const be = blockEls(noteEl).find((e) => e.dataset.block === st.block);
  if (!be || !Array.isArray(st.points) || !st.points.length) return null;
  const b = blockBox(be);
  const xs = st.points.map((p) => p[0] + b.x);
  const ys = st.points.map((p) => p[1] + b.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/**
 * 노트 안의 점(px)에서 가장 가까운 선의 id. reach(px)보다 멀면 null. 손가락은 가는 선을 바로 누르기 어려워 이것으로 고른다. 선은 보이는 것만 준다.
 */
export function strokeNear(noteEl, strokes, [x, y], reach) {
  const boxes = new Map(blockEls(noteEl).map((be) => [be.dataset.block, blockBox(be)]));
  let best = null;
  let bestD = reach;
  for (const st of strokes) {
    const b = boxes.get(st.block);
    if (!b || !Array.isArray(st.points)) continue;
    const pts = st.points.map((p) => [p[0] + b.x - x, p[1] + b.y - y]);
    if (st.closed) pts.push(pts[0]);
    pts.forEach((q, i) => {
      const p = pts[Math.max(0, i - 1)];
      const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
      const k = Math.min(1, Math.max(0, -(p[0] * dx + p[1] * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(p[0] + dx * k, p[1] + dy * k) - (Number(st.width) || 3) / 2;
      if (d <= bestD) { best = st.id; bestD = d; }
    });
  }
  return best;
}

function svgEl(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) n.setAttribute(k, String(v));
  return n;
}

/**
 * 노트 위에 선들을 그린다. 지난번에 그린 것은 지운다. opts:
 * - show: { ai, me } 층마다 보이는가.
 * - badges: 사람의 층의 선에 번호를 단다(화면). 저장 파일에는 달지 않는다.
 * - hit: 누를 수 있는 굵은 투명 선을 단다(화면에서 선을 고른다).
 * 돌려주는 것: 선 id 에서 그 선의 g 요소로.
 */
export function drawStrokes(noteEl, strokes, opts = {}) {
  for (const old of noteEl.querySelectorAll(':scope > svg.nd-layer')) old.remove();
  const at = new Map();
  const show = opts.show ?? { ai: true, me: true };
  const list = (strokes ?? []).filter((s) => s && !s.lost && show[s.layer] !== false && Array.isArray(s.points) && s.points.length);
  if (!list.length) return at;
  const numbers = noteStrokeNumbers(strokes);
  const boxes = new Map(blockEls(noteEl).map((be) => [be.dataset.block, blockBox(be)]));
  const layer = svgEl('svg', { class: 'nd-layer', width: noteEl.offsetWidth, height: noteEl.offsetHeight, 'aria-hidden': 'true' });
  // AI 의 층을 먼저, 사람의 층을 위에 그린다
  for (const name of LAYERS) {
    for (const st of list.filter((s) => s.layer === name)) {
      const b = boxes.get(st.block);
      if (!b) continue;
      const pts = st.points.map((p) => [r1(p[0] + b.x), r1(p[1] + b.y)]);
      const text = pts.map((p) => `${p[0]},${p[1]}`).join(' ');
      const g = svgEl('g', { class: `nd-stroke nd-${st.layer}`, 'data-stroke': st.id, 'data-layer': st.layer });
      const halo = mpContrast(st.color);
      const width = Number(st.width) || 3;
      if (pts.length === 1) {
        g.append(svgEl('circle', { class: 'nd-line', cx: pts[0][0], cy: pts[0][1], r: r1(Math.max(2, width / 2 + 1)), fill: st.color, stroke: halo, 'stroke-width': 1, 'stroke-opacity': 0.7 }));
      } else {
        const tag = st.closed ? 'polygon' : 'polyline';
        const base = { points: text, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
        g.append(svgEl(tag, { ...base, class: 'nd-halo', stroke: halo, 'stroke-opacity': 0.55, 'stroke-width': r1(width + 2) }));
        g.append(svgEl(tag, { ...base, class: 'nd-line', stroke: st.color, 'stroke-width': r1(width) }));
      }
      if (opts.hit) g.append(svgEl(pts.length === 1 ? 'circle' : st.closed ? 'polygon' : 'polyline', pts.length === 1 ? { class: 'nd-hit', cx: pts[0][0], cy: pts[0][1], r: r1(Math.max(8, width)), fill: 'transparent' } : { class: 'nd-hit', points: text, fill: 'none', stroke: 'transparent', 'stroke-width': r1(Math.max(14, width + 10)), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      const n = numbers.get(st.id);
      if (opts.badges && n) {
        const cx = r1(pts[0][0] - 11);
        const cy = r1(pts[0][1] - 11);
        const badge = svgEl('g', { class: 'nd-badge' });
        badge.append(svgEl('circle', { cx, cy, r: 8, fill: st.color, stroke: mpContrast(st.color), 'stroke-width': 1.5 }));
        const label = svgEl('text', { x: cx, y: cy, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 11, 'font-weight': 700, 'font-family': 'system-ui, sans-serif', fill: mpContrast(st.color) });
        label.textContent = String(n);
        badge.append(label);
        g.append(badge);
      }
      layer.append(g);
      at.set(st.id, g);
    }
  }
  noteEl.append(layer);
  return at;
}
