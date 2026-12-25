// 손가락과 펜(0.3.0, rawdev 2026-12-25). 두 손가락은 노트를 확대하고 움직인다(맞춘 크기에서 3배까지). 펜 도구를 켠 동안에는 한 손가락이 그리고,
// 두 번째 손가락이 닿으면 그리던 선을 버리고 화면을 움직인다. 터치펜(pointerType pen)이 한 번 닿으면 펜 도구를 끌 때까지 손가락과 손바닥은
// 그리지 않는다.
// 공유 모듈 packages/mark-pen 은 손가락을 가리지 않으므로(그리는 중에 온 다른 손가락의 움직임도 선에 더한다) 고치지 않고 이벤트를 창에서 먼저
// 받는다(capture). 그리지 않을 것은 펜의 층에 닿지 않게 하고, 그리던 선은 층에 pointercancel 을 보내 버린다.
// 펜 도구를 끈 동안에는 touch 이벤트를 쓴다. 한 손가락으로 미는 것은 브라우저에 맡기고, 두 손가락일 때만 막고 스스로 움직인다.

export const ZOOM_MAX = 3;
/** 두 손가락 사이가 d0 에서 d 로 바뀔 때의 확대. 맞춘 크기(1)와 ZOOM_MAX 사이다. d0 이 0 이면(한 손가락) 그대로다. */
export const pinchZoom = (z0, d0, d) => Math.min(ZOOM_MAX, Math.max(1, d0 > 0 ? (z0 * d) / d0 : z0));

const middle = (pts) => ({ x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length });
const spread = (pts) => (pts.length < 2 ? 0 : Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));

/**
 * page 는 스크롤되는 #page, sheet 는 줄고 커지는 #sheet, pen 은 mark-pen 이다. scale() 은 #sheet 의 지금 비율, zoom() 은 맞춘 크기에서의 확대,
 * setZoom(z) 는 확대를 바꾸어 바로 그리는 함수다. 돌려주는 kind() 는 마지막에 닿은 것(mouse, touch, pen)이고 finger() 는 그것이 마우스가 아닌가다.
 */
export function makeTouch({ page, sheet, pen, scale, zoom, setZoom }) {
  let last = '';
  // ---- 두 손가락의 가운데 아래에 있던 곳이 늘 그 아래에 있게 한다 ----
  let grip = null;
  const hold = (pts) => {
    const m = middle(pts);
    const r = sheet.getBoundingClientRect();
    grip = { count: pts.length, x: (m.x - r.left) / scale(), y: (m.y - r.top) / scale(), zoom: zoom(), d: spread(pts) };
  };
  const drag = (pts) => {
    if (!grip || grip.count !== pts.length) { hold(pts); return; }
    const m = middle(pts);
    setZoom(pinchZoom(grip.zoom, grip.d, spread(pts)));
    const r = sheet.getBoundingClientRect();
    page.scrollLeft += r.left + grip.x * scale() - m.x;
    page.scrollTop += r.top + grip.y * scale() - m.y;
  };

  // ---- 펜 도구를 끈 동안 ----
  const at = (list) => [...list].slice(0, 2).map((x) => ({ x: x.clientX, y: x.clientY }));
  let moving = false;
  page.addEventListener('touchstart', (ev) => {
    if (pen.isOn() || ev.touches.length < 2) return;
    moving = true;
    if (ev.cancelable) ev.preventDefault();
    hold(at(ev.touches));
  }, { passive: false });
  page.addEventListener('touchmove', (ev) => {
    if (!moving || pen.isOn()) return;
    if (ev.cancelable) ev.preventDefault();
    drag(at(ev.touches));
  }, { passive: false });
  const lift = (ev) => {
    if (ev.touches.length) { if (moving) hold(at(ev.touches)); return; }
    moving = false;
    grip = null;
  };
  page.addEventListener('touchend', lift);
  page.addEventListener('touchcancel', lift);

  // ---- 펜 도구를 켠 동안 ----
  const fingers = new Map(); // pointerId → { x, y, dead }. dead 는 터치펜과 함께 닿은 손바닥이라 화면도 움직이지 않는다
  const pens = new Set();
  let penSeen = false;
  let turning = false;       // 두 손가락이 닿은 뒤로 모든 손가락이 떨어질 때까지
  let mine = false;          // 이 파일이 보내는 pointercancel
  let pointsBefore = 0;
  /** 그리는 중인 연속 직선의 점 수. */
  const linePoints = () => {
    const d = pen.layer.querySelector('[data-mark-draft="polyline"]');
    if (!d) return 0;
    return d.querySelector('polyline')?.getAttribute('points')?.trim().split(/\s+/).length ?? 1;
  };
  /** 손가락이 그리던 선을 버린다. 연속 직선은 그 손가락이 찍은 점 하나만 뺀다. */
  const dropLine = (id) => {
    mine = true;
    pen.layer.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id }));
    mine = false;
    if (linePoints() > pointsBefore) pen.handleKey(new KeyboardEvent('keydown', { key: 'Backspace' }));
    // 연속 직선은 마지막 점에서 손가락이 있던 곳까지 점선을 그린다. 손가락을 그 점에 둔 것으로 하면 점선이 없어진다
    const end = pen.layer.querySelector('[data-mark-draft="polyline"] polyline, [data-mark-draft="polyline"] circle');
    if (!end) return;
    const [x, y] = end.getAttribute('points')?.trim().split(/\s+/).at(-1).split(',').map(Number) ?? [Number(end.getAttribute('cx')), Number(end.getAttribute('cy'))];
    const p = new DOMPoint(x, y).matrixTransform(pen.layer.getScreenCTM());
    pen.layer.dispatchEvent(new PointerEvent('pointermove', { clientX: p.x, clientY: p.y }));
  };
  const live = () => [...fingers.values()].filter((f) => !f.dead).slice(0, 2);
  const reset = () => { fingers.clear(); pens.clear(); penSeen = false; turning = false; grip = null; };

  const down = (ev) => {
    last = ev.pointerType;
    if (!pen.isOn() || !page.contains(ev.target)) return;
    if (ev.pointerType === 'pen') {
      // 펜보다 먼저 닿은 손바닥이 그리던 것은 버리고, 그 손바닥은 떨어질 때까지 아무것도 하지 않는다
      if (fingers.size && !penSeen && !turning) dropLine([...fingers.keys()][0]);
      for (const f of fingers.values()) { f.dead = true; turning = true; }
      pens.add(ev.pointerId);
      penSeen = true;
      return;
    }
    if (ev.pointerType !== 'touch') return;
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, dead: pens.size > 0 });
    if (!penSeen && fingers.size === 1) { pointsBefore = linePoints(); return; }
    ev.stopPropagation();
    if (!penSeen && !turning) dropLine([...fingers.keys()][0]);
    turning = true;
    if (live().length === 2) hold(live());
  };
  const move = (ev) => {
    const f = ev.pointerType === 'touch' ? fingers.get(ev.pointerId) : null;
    if (!f) return;
    f.x = ev.clientX; // 그리는 동안에도 알아 둔다. 두 번째 손가락이 닿으면 여기서부터 확대한다
    f.y = ev.clientY;
    if (!turning) return;
    ev.stopPropagation();
    if (!f.dead && live().length === 2) drag(live());
  };
  const up = (ev) => {
    if (mine) return;
    pens.delete(ev.pointerId);
    if (!fingers.has(ev.pointerId)) return;
    if (turning) ev.stopPropagation();
    fingers.delete(ev.pointerId);
    grip = null;
    if (!fingers.size) turning = false;
  };
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  pen.onChange(() => {
    page.classList.toggle('drawing', pen.isOn());
    if (!pen.isOn()) reset();
  });

  return { kind: () => last, finger: () => (last ? last !== 'mouse' : matchMedia('(pointer: coarse)').matches) };
}
