// 장면 위의 손 조작(7.2절, 7.3절): 4픽셀 안에서 떼면 누르기(고르기), 더 움직이면 끌기(시점)다. 끌기는 고른 것을 바꾸지 않는다.
import { orbit, pan, zoomAt } from './look.js';

const CLICK = 4;
/** 손가락은 마우스보다 흔들리므로 더 넓게 본다. */
const TAP = 10;

export function watchHands(app, canvas) {
  const down = new Map(); // pointerId -> { x, y }
  let start = null;       // { x, y, button, shift, ctrl, alt, touch, turn }
  let pinch = null;       // { x, y, d }

  const at = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const middle = () => { const [a, b] = [...down.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) }; };

  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = at(e);
    app.focusScene();
    app.closeMenu();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락이다 */ }
    down.set(e.pointerId, { x, y });
    if (down.size === 2) { pinch = middle(); start = null; app.startDrag(); return; }
    if (down.size > 2) return;
    start = { x, y, button: e.button, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, touch: e.pointerType === 'touch', moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = at(e);
    const was = down.get(e.pointerId);
    if (!was) { app.hoverAt([x, y], e.altKey); return; }
    if (pinch && down.size === 2) {
      down.set(e.pointerId, { x, y });
      const m = middle();
      app.look((c, f) => zoomAt(pan(c, f, m.x - pinch.x, m.y - pinch.y), f, pinch.d / m.d, m.x, m.y));
      pinch = m;
      return;
    }
    if (!start) return;
    if (!start.moved) {
      if (Math.hypot(x - start.x, y - start.y) <= (start.touch ? TAP : CLICK)) return;
      start.moved = true;
      app.startDrag();
    }
    down.set(e.pointerId, { x, y });
    const [dx, dy] = [x - was.x, y - was.y];
    if (start.button === 0 && !start.shift) app.look((c) => orbit(c, dx, dy));
    else if (start.button === 0 || start.button === 1 || start.button === 2) app.look((c, f) => pan(c, f, dx, dy));
  });
  const up = (e) => {
    if (!down.delete(e.pointerId)) return;
    if (pinch) { if (down.size < 2) pinch = null; if (!down.size) app.endDrag(); return; }
    const s = start;
    start = null;
    if (!s) return;
    if (s.moved) { app.endDrag(); return; }
    if (e.type === 'pointerup' && s.button === 0) app.clickAt(s.x, s.y, s.alt ? 'behind' : s.ctrl ? 'toggle' : s.shift ? 'span' : 'one');
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', () => { if (!down.size) app.hoverAt(null, false); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [x, y] = at(e);
    const by = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
    app.look((c, f) => zoomAt(c, f, Math.exp(Math.max(-240, Math.min(240, by)) * 0.0016), x, y));
  }, { passive: false });
}
