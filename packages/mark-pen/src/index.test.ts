// Unit tests of the mark pen (mark-pen.js): point reduction, 45 degree steps, closed shapes, the round trip between
// screen and content positions, limits, color names, keys, language and the stored choices. A small fake DOM stands in
// for the browser. How the pen works on the PNG and SVG screens is in their screen.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MP_CLOSE_PX, MP_KO, MP_LIMITS, MP_PALETTE, createMarkPen, mpBox, mpColorName, mpFitIndexes, mpIsClosed, mpSimplify, mpSnap45, mpText, mpTyping, mpViewStateStorage,
  type MpPoint,
} from './mark-pen.js';

type Handler = (e: any) => unknown;
class FakeEl {
  children: Array<FakeEl | string> = [];
  attrs = new Map<string, string>();
  handlers = new Map<string, Handler[]>();
  hidden = false;
  value = '';
  className = '';
  removed = false;
  private ownText = '';
  constructor(public tag: string) {}
  get textContent(): string { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this.ownText; }
  set textContent(v: string) { this.children = []; this.ownText = String(v); }
  append(...c: Array<FakeEl | string>) { this.children.push(...c); }
  replaceChildren(...c: Array<FakeEl | string>) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  remove() { this.removed = true; }
  fire(type: string, e: any = {}) { for (const fn of this.handlers.get(type) ?? []) fn(e); }
}
const all = (n: unknown, pred: (e: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] => {
  if (!(n instanceof FakeEl)) return out;
  if (pred(n)) out.push(n);
  for (const c of n.children) all(c, pred, out);
  return out;
};
const byAria = (root: FakeEl, label: string) => all(root, (e) => e.attrs.get('aria-label') === label)[0];

/** A pen over a host that sits at client (100, 50), with a view that zooms and moves like the plugins' views. */
function setup(extra: Record<string, unknown> = {}) {
  const view = { zoom: 2, x: 10, y: 20 };
  const host = new FakeEl('div');
  const keys: Handler[] = [];
  const win = { addEventListener: (t: string, fn: Handler) => { if (t === 'keydown') keys.push(fn); }, removeEventListener: (t: string, fn: Handler) => { const i = keys.indexOf(fn); if (i >= 0) keys.splice(i, 1); } };
  const doc = { createElement: (t: string) => new FakeEl(t), createElementNS: (_: string, t: string) => new FakeEl(t) };
  const notes: string[] = [];
  const changes: number[] = [];
  const pen = createMarkPen({
    host: host as never,
    toContent: (cx, cy) => [(cx - 100 - view.x) / view.zoom, (cy - 50 - view.y) / view.zoom],
    toScreen: ([x, y]) => [view.x + x * view.zoom, view.y + y * view.zoom],
    notify: (text) => { notes.push(text); },
    document: doc as never,
    window: win as never,
    ...extra,
  });
  pen.onChange(() => changes.push(pen.count()));
  const layer = pen.layer as unknown as FakeEl;
  /** Client position of a content point. */
  const at = (x: number, y: number) => ({ clientX: 100 + view.x + x * view.zoom, clientY: 50 + view.y + y * view.zoom });
  const ev = (x: number, y: number, more: Record<string, unknown> = {}) => ({ ...at(x, y), button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...more });
  const drag = (pts: MpPoint[]) => {
    layer.fire('pointerdown', ev(...pts[0]));
    for (const p of pts.slice(1)) layer.fire('pointermove', ev(...p));
    layer.fire('pointerup', ev(...pts[pts.length - 1]));
  };
  const click = (x: number, y: number, more: Record<string, unknown> = {}) => { layer.fire('pointerdown', ev(x, y, more)); layer.fire('pointerup', ev(x, y, more)); };
  const key = (k: string, target: unknown = null) => { let stopped = false; const e = { key: k, target, preventDefault() {}, stopPropagation() { stopped = true; } }; for (const fn of keys.slice()) fn(e); return stopped; };
  const box = pen.button() as unknown as FakeEl;
  const press = (label: string) => { const b = all(box, (e) => e.tag === 'button' && (e.attrs.get('aria-label') === label || e.textContent === label))[0]; assert.ok(b, label); b.fire('click', {}); };
  return { pen, view, host, layer, box, notes, changes, keys, at, ev, drag, click, key, press };
}

/** The screen points of the drawn line of mark n (the colored line, not its outline). */
const linePoints = (layer: FakeEl, n: number) => {
  const g = all(layer, (e) => e.attrs.get('data-mark') === String(n))[0];
  const line = all(g, (e) => e.attrs.has('data-mark-line'))[0];
  return line.attrs.get('points')!.split(' ').map((s) => s.split(',').map(Number));
};

test('point reduction: Ramer-Douglas-Peucker keeps the ends and the corners, and drops points closer than eps to the line', () => {
  const wobbly: MpPoint[] = [[0, 0], [1, 0.2], [2, -0.3], [3, 0.1], [4, 0], [4.1, 1], [3.9, 2], [4, 3]];
  assert.deepEqual(mpSimplify(wobbly, 0.5), [[0, 0], [4, 0], [4, 3]]);
  assert.deepEqual(mpSimplify(wobbly, 0.05).length, wobbly.length, 'a tiny eps keeps every point');
  assert.deepEqual(mpSimplify([[0, 0], [5, 5]], 1), [[0, 0], [5, 5]]);
  // a stroke that comes back to its start (first and last are the same point) keeps its far side
  const loop: MpPoint[] = Array.from({ length: 41 }, (_, i) => [Math.round(50 * Math.cos((i / 40) * 2 * Math.PI)), Math.round(50 * Math.sin((i / 40) * 2 * Math.PI))]);
  const kept = mpSimplify(loop, 2);
  assert.ok(kept.length >= 8 && kept.length < loop.length, String(kept.length));
  assert.ok(kept.some(([x]) => x === -50), 'the far side of the loop stays');
  // fitting raises eps until the points fit
  const long: MpPoint[] = Array.from({ length: 2000 }, (_, i) => [i, 10 * Math.sin(i / 7)]);
  const idx = mpFitIndexes(long, 0.1, MP_LIMITS.points);
  assert.ok(idx.length <= MP_LIMITS.points && idx.length > 20, String(idx.length));
  assert.equal(idx[0], 0);
  assert.equal(idx[idx.length - 1], 1999);
});

test('45 degree steps: the next point moves onto the nearest multiple of 45 degrees from the last one', () => {
  for (const [to, want] of [[[10, 1], [10, 0]], [[1, 10], [0, 10]], [[9, 11], [10, 10]], [[-10, 2], [-10, 0]], [[-7, -8], [-7.5, -7.5]], [[3, -9], [0, -9]]] as Array<[MpPoint, MpPoint]>) {
    assert.deepEqual(mpSnap45([0, 0], to), want, JSON.stringify(to));
  }
  const p = mpSnap45([5, 5], [12, 13]);
  const angle = (Math.atan2(p[1] - 5, p[0] - 5) * 180) / Math.PI;
  assert.equal(Math.round(angle) % 45, 0);
  assert.deepEqual(mpSnap45([2, 2], [2, 2]), [2, 2]);
});

test('closed shapes: a stroke that ends near its start is closed, a short scribble or an open line is not', () => {
  const ring: MpPoint[] = [[0, 0], [40, 0], [40, 40], [0, 40], [3, 4]];
  assert.equal(mpIsClosed(ring, MP_CLOSE_PX), true);
  assert.equal(mpIsClosed([[0, 0], [40, 0], [40, 40], [0, 40], [0, 25]], MP_CLOSE_PX), false, 'ends too far from the start');
  assert.equal(mpIsClosed([[0, 0], [6, 2], [2, 3]], MP_CLOSE_PX), false, 'too small to be a shape');
  assert.equal(mpIsClosed([[0, 0], [50, 0]], MP_CLOSE_PX), false);
  assert.deepEqual(mpBox(ring), [0, 0, 40, 40]);
});

test('positions: a stroke is kept in content positions, and after zooming and moving it is drawn on the same content place', () => {
  const t = setup();
  t.pen.setOn(true);
  t.drag([[10, 10], [20, 10], [30, 10], [30, 20], [30, 30]]);
  const [m] = t.pen.marks();
  assert.equal(m.kind, 'pen');
  assert.deepEqual(m.points, [[10, 10], [30, 10], [30, 30]], 'the straight runs were reduced to their corners');
  assert.deepEqual(m.bbox, [10, 10, 20, 20]);
  assert.equal(m.width, 2, '4 screen pixels at zoom 2 are 2 content units');
  assert.deepEqual(linePoints(t.layer, 1), [[30, 40], [70, 40], [70, 80]]);
  // zoom in and move: the content positions stay, and the screen positions follow the new view
  Object.assign(t.view, { zoom: 5, x: -40, y: 7 });
  t.pen.redraw();
  assert.deepEqual(t.pen.marks()[0].points, m.points);
  assert.deepEqual(linePoints(t.layer, 1), m.points.map(([x, y]) => [-40 + x * 5, 7 + y * 5]));
  const line = all(t.layer, (e) => e.attrs.has('data-mark-line'))[0];
  assert.equal(line.attrs.get('stroke-width'), '10', 'the line keeps its width on the content');
  // and back: a point drawn at the new view comes back to the same content position
  t.pen.setOn(true);
  t.click(12.5, 40.2);
  assert.deepEqual(t.pen.marks()[1].points, [[12.5, 40.2]]);
});

test('lines: clicks add points, Enter or a double-click ends, a click on the first point closes, Shift keeps 45 degrees', () => {
  const t = setup();
  t.pen.setOn(true);
  t.press('Lines');
  assert.equal(t.pen.prefs().mode, 'polyline');
  t.click(0, 0);
  t.click(20, 0);
  t.layer.fire('pointermove', t.ev(30, 12));
  assert.ok(all(t.layer, (e) => e.attrs.has('data-mark-hover')).length === 1, 'the next segment is shown while moving');
  t.click(20, 20);
  assert.equal(t.pen.count(), 0, 'still drawing');
  assert.equal(t.key('Enter'), true);
  assert.deepEqual(t.pen.marks().map((m) => [m.kind, m.closed, m.points]), [['polyline', false, [[0, 0], [20, 0], [20, 20]]]]);
  // closed: three points and a click near the first one
  t.click(50, 50);
  t.click(80, 50);
  t.click(80, 80);
  t.click(51, 51);
  assert.deepEqual(t.pen.marks()[1].closed, true);
  assert.deepEqual(t.pen.marks()[1].points, [[50, 50], [80, 50], [80, 80]]);
  // double-click: the second press lands on the last point and adds nothing, then dblclick ends the line
  t.click(0, 100);
  t.click(30, 100);
  t.click(30, 100);
  t.layer.fire('dblclick', t.ev(30, 100));
  assert.deepEqual(t.pen.marks()[2].points, [[0, 100], [30, 100]]);
  // Shift: the point moves onto 45 degrees from the last one
  t.click(0, 200);
  t.click(20, 219, { shiftKey: true });
  t.key('Enter');
  assert.deepEqual(t.pen.marks()[3].points, [[0, 200], [19.5, 219.5]]);
  // Backspace takes back the last point of the line being drawn
  t.click(0, 300);
  t.click(10, 300);
  t.click(20, 310);
  t.key('Backspace');
  t.key('Enter');
  assert.deepEqual(t.pen.marks()[4].points, [[0, 300], [10, 300]]);
  // Space ends the line too
  t.click(0, 400);
  t.click(40, 400);
  assert.equal(t.key(' '), true);
  assert.deepEqual(t.pen.marks()[5].points, [[0, 400], [40, 400]]);
  // a second click on the last point ends it, without a dblclick event
  t.click(0, 500);
  t.click(40, 500);
  t.click(40, 500);
  assert.deepEqual(t.pen.marks()[6].points, [[0, 500], [40, 500]]);
  // Space with no line being drawn is not the pen's
  assert.equal(t.key(' '), false);
});

test('hint: a line at the bottom says how the chosen way of drawing works while the pen is on', () => {
  const t = setup();
  const hint = all(t.host, (e) => e.attrs.get('data-mark-pen') === 'hint')[0];
  assert.ok(hint, 'the hint element exists');
  assert.equal(hint.hidden, true);
  t.pen.setOn(true);
  assert.equal(hint.hidden, false);
  assert.match(hint.textContent, /^Pen:/);
  t.press('Lines');
  assert.match(hint.textContent, /^Lines:/);
  t.click(0, 0);
  assert.match(hint.textContent, /Space or Enter ends the line/);
  t.pen.setOn(false);
  assert.equal(hint.hidden, true);
});

test('Esc: drops only the line being drawn and keeps the marks; Esc with nothing being drawn turns the pen off', () => {
  const t = setup();
  t.pen.setOn(true);
  t.drag([[0, 0], [10, 10], [20, 0]]);
  t.press('Lines');
  t.click(5, 5);
  t.click(25, 5);
  assert.equal(t.pen.drawing(), true);
  assert.equal(t.key('Escape'), true, 'the pen takes Esc');
  assert.equal(t.pen.drawing(), false);
  assert.equal(t.pen.count(), 1);
  assert.equal(t.pen.isOn(), true);
  t.key('Escape');
  assert.equal(t.pen.isOn(), false);
  assert.equal(t.pen.count(), 1, 'marks stay after the pen is off');
  assert.equal(t.key('Escape'), false, 'an off pen leaves keys to the plugin');
  // keys typed into a text box are not the pen's
  t.pen.setOn(true);
  assert.equal(t.key('Escape', { tagName: 'INPUT', type: 'text' }), false);
  assert.equal(t.key('Escape', { tagName: 'INPUT', type: 'range' }), true);
  assert.equal(mpTyping({ tagName: 'TEXTAREA' }), true);
});

test('pen: a drag is one mark, a click is a one-point mark, and a loop is closed without repeating its first point', () => {
  const t = setup();
  t.pen.setOn(true);
  t.drag([[0, 0], [5, 0], [10, 0]]);
  t.click(50, 50);
  const ring: MpPoint[] = [];
  for (let i = 0; i <= 24; i += 1) ring.push([100 + 30 * Math.cos((i / 24) * 2 * Math.PI), 100 + 30 * Math.sin((i / 24) * 2 * Math.PI)]);
  t.drag(ring);
  const marks = t.pen.marks();
  assert.deepEqual(marks.map((m) => [m.n, m.kind, m.closed, m.points.length]), [[1, 'pen', false, 2], [2, 'pen', false, 1], [3, 'pen', true, marks[2].points.length]]);
  assert.ok(marks[2].points.length >= 8);
  assert.notDeepEqual(marks[2].points[0], marks[2].points[marks[2].points.length - 1]);
  assert.equal(all(t.layer, (e) => e.tag === 'polygon').length, 2, 'a closed mark is drawn as a polygon (with its outline)');
  assert.equal(all(t.layer, (e) => e.attrs.has('data-mark-badge')).map((e) => e.textContent).join(), '1,2,3');
  assert.deepEqual(t.changes, [0, 1, 2, 3], 'each mark is one change (the first is the pen turning on)');
  // a press while the pen is off, or with another button, is the plugin's
  t.pen.setOn(false);
  t.drag([[0, 0], [9, 9]]);
  t.pen.setOn(true);
  t.layer.fire('pointerdown', t.ev(0, 0, { button: 1 }));
  t.layer.fire('pointermove', t.ev(5, 5));
  t.layer.fire('pointerup', t.ev(5, 5));
  assert.equal(t.pen.count(), 3);
});

test('ignore: a press the plugin wants (Space held to pan) goes through, with its moves and release', () => {
  let space = false;
  const t = setup({ ignore: () => space });
  t.pen.setOn(true);
  space = true;
  let stopped = 0;
  const e = (x: number, y: number) => ({ ...t.ev(x, y), stopPropagation() { stopped += 1; } });
  t.layer.fire('pointerdown', e(0, 0));
  t.layer.fire('pointermove', e(9, 9));
  t.layer.fire('pointerup', e(9, 9));
  assert.equal(stopped, 0);
  assert.equal(t.pen.count(), 0);
  space = false;
  t.layer.fire('pointerdown', e(0, 0));
  t.layer.fire('pointerup', e(0, 0));
  assert.equal(stopped, 2);
  assert.equal(t.pen.count(), 1);
});

test('limits: up to 20 marks, 200 points in one line (it ends there) and 1,500 points in all; over that the screen is told', () => {
  const t = setup();
  t.pen.setOn(true);
  for (let i = 0; i < MP_LIMITS.marks + 1; i += 1) t.click(i * 3, 0);
  assert.equal(t.pen.count(), MP_LIMITS.marks);
  assert.deepEqual(t.notes, ['You can draw up to 20 marks. Clear marks to draw more']);
  t.press('Clear marks');
  assert.equal(t.pen.count(), 0);
  t.press('Lines');
  for (let i = 0; i < MP_LIMITS.points + 5; i += 1) t.click(i * 4, (i % 2) * 4);
  assert.equal(t.pen.marks()[0].points.length, MP_LIMITS.points);
  assert.equal(t.notes[1], 'A line can have up to 200 points, so it ended there');
  // total points: 7 lines of 200 points fit, the 8th does not
  t.pen.clear();
  for (let k = 0; k < 8; k += 1) for (let i = 0; i < MP_LIMITS.points; i += 1) t.click(i * 4, k * 20 + (i % 2) * 4);
  assert.equal(t.pen.count(), 7);
  assert.equal(t.notes.at(-1), 'All marks together can have up to 1500 points. Clear marks to draw more');
  assert.ok(JSON.stringify(t.pen.marks()).length < 40000, 'the marks stay well under the 64 KB selection limit');
});

test('color names: 30 colors in 6 columns, each with its own name and Korean name; other colors get the nearest name', () => {
  assert.equal(MP_PALETTE.length, 30);
  assert.equal(new Set(MP_PALETTE.map((c) => c.hex)).size, 30);
  assert.equal(new Set(MP_PALETTE.map((c) => c.name)).size, 30);
  for (const c of MP_PALETTE) {
    assert.match(c.hex, /^#[0-9a-f]{6}$/);
    assert.equal(mpColorName(c.hex), c.name);
    assert.ok(MP_KO[c.name], c.name);
  }
  assert.deepEqual(['#ff0000', '#fffffe', '#010101', '#2060d0', '#bada55', 'red'].map(mpColorName), ['red', 'white', 'black', 'blue', 'lime', 'unknown']);
  const t = setup();
  t.pen.setOn(true);
  t.press('blue');
  t.click(1, 1);
  t.press('light yellow');
  t.click(2, 2);
  assert.deepEqual(t.pen.marks().map((m) => [m.color, m.colorName]), [['#1971c2', 'blue'], ['#fff3bf', 'light yellow']]);
  assert.equal(t.pen.summary(), '2 marks: 1 blue, 2 light yellow');
  const swatches = all(t.box, (e) => e.className === 'mp-swatch');
  assert.equal(swatches.length, 30);
  assert.deepEqual(swatches.filter((s) => s.attrs.get('aria-pressed') === 'true').map((s) => s.attrs.get('data-color')), ['#fff3bf'], 'the chosen color is marked');
});

test('button and small window: the button turns the pen on and opens the window, drawing folds the window, and the button shows that it is pressed', () => {
  const t = setup();
  const button = all(t.box, (e) => e.tag === 'button' && e.attrs.get('data-mark-pen') === 'button')[0];
  const panel = all(t.box, (e) => e.attrs.get('data-mark-pen') === 'panel')[0];
  assert.deepEqual([button.attrs.get('aria-label'), button.attrs.get('aria-pressed'), panel.hidden, t.layer.attrs.get('data-on')], ['Mark pen', 'false', true, 'false']);
  button.fire('click', {});
  assert.deepEqual([button.attrs.get('aria-pressed'), panel.hidden, t.layer.attrs.get('data-on'), t.pen.isOn()], ['true', false, 'true', true]);
  // width: the slider and the preview line
  const range = byAria(t.box, 'Line width');
  range.fire('input', { target: { value: '11' } });
  assert.equal(t.pen.prefs().width, 11);
  assert.equal(all(t.box, (e) => e.tag === 'line')[0].attrs.get('stroke-width'), '11');
  range.fire('input', { target: { value: '99' } });
  assert.equal(t.pen.prefs().width, 24, 'kept inside 1 to 24');
  assert.ok(byAria(t.box, 'Clear marks') === undefined && all(t.box, (e) => e.textContent === 'Clear marks' && e.attrs.has('disabled')).length === 1, '[Clear marks] is off without marks');
  // drawing folds the window away so it does not cover the picture; the button opens it again, and then turns the pen off
  t.click(5, 5);
  assert.deepEqual([t.pen.isOn(), panel.hidden, button.attrs.get('aria-expanded')], [true, true, 'false']);
  button.fire('click', {});
  assert.deepEqual([t.pen.isOn(), panel.hidden, button.attrs.get('aria-pressed')], [true, false, 'true']);
  button.fire('click', {});
  assert.deepEqual([t.pen.isOn(), panel.hidden, button.attrs.get('aria-pressed')], [false, true, 'false']);
  assert.equal(t.pen.count(), 1, 'turning the pen off keeps the marks');
  assert.equal(t.pen.button(), t.pen.button(), 'the same element every time');
  t.pen.destroy();
  assert.equal(t.layer.removed, true);
  assert.equal(t.keys.length, 0);
});

test('over: describeAt tells what is under each mark, and a mark without anything under it has no over', () => {
  const t = setup({ describeAt: (pts: MpPoint[], m: { n: number }) => (pts[0][0] < 50 ? { parts: [`pt${m.n}`] } : null) });
  t.pen.setOn(true);
  t.click(10, 10);
  t.click(90, 10);
  assert.deepEqual(t.pen.marks().map((m) => m.over ?? null), [{ parts: ['pt1'] }, null]);
  assert.equal('over' in t.pen.marks()[1], false);
  assert.equal('over' in t.pen.marks({ over: false })[0], false, 'describeAt is skipped when only showing the marks');
});

test('language: Korean screen text when the plugin says ko, and the AI still reads English color names', () => {
  const t = setup({ lang: 'ko' });
  const button = all(t.box, (e) => e.attrs.get('data-mark-pen') === 'button')[0];
  assert.equal(button.attrs.get('aria-label'), '표시 펜');
  t.pen.setOn(true);
  t.press('파랑');
  t.click(1, 1);
  t.click(2, 2);
  assert.equal(t.pen.summary(), '표시 2개: 1 파랑, 2 파랑');
  assert.equal(t.pen.marks()[0].colorName, 'blue');
  t.pen.setLang('en');
  assert.equal(button.attrs.get('aria-label'), 'Mark pen');
  assert.equal(t.pen.summary(), '2 marks: 1 blue, 2 blue');
  for (let i = 0; i < 6; i += 1) t.click(3 + i, 3);
  assert.equal(t.pen.summary(), '8 marks: 1 blue, 2 blue, 3 blue, 4 blue, 5 blue, 6 blue, and 2 more');
  assert.equal(mpText('ko', 'and {n} more', { n: 2 }), '외 2개');
});

test('Korean text: every entry has the same {name} places, no dashes or middle dots, and none of the words the plugins avoid', () => {
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const [en, ko] of Object.entries(MP_KO)) {
    assert.equal(holes(ko), holes(en), en);
    assert.match(ko, /[가-힣]/, en);
    assert.doesNotMatch(ko, /[—·]|단추|정본|좌표|(?<!가장)자리|레이어|마스크|실측|경합/, ko);
  }
  const t = setup({ lang: 'ko' });
  const texts = all(t.box, () => true).flatMap((e) => [e.attrs.get('aria-label'), e.attrs.get('title'), e.children.filter((c) => typeof c === 'string').join('')]).filter(Boolean) as string[];
  assert.deepEqual(texts.filter((s) => /[A-Za-z]{2,} [A-Za-z]{2,}/.test(s)), [], 'no English sentence is left on the Korean screen');
});

test('stored choices: color, width and mode go to the storage and come back from it; mpViewStateStorage keeps them in the view state', async () => {
  const saved: unknown[] = [];
  const t = setup();
  await t.pen.setStorage({ get: () => ({ color: '#2f9e44', width: 9, mode: 'polyline', extra: 1 }), set: (v) => { saved.push(v); } });
  assert.deepEqual(t.pen.prefs(), { color: '#2f9e44', width: 9, mode: 'polyline' });
  assert.deepEqual(saved, [], 'reading does not write');
  t.pen.setOn(true);
  t.press('pink');
  assert.deepEqual(saved, [{ color: '#e64980', width: 9, mode: 'polyline' }]);
  await t.pen.setStorage({ get: () => ({ color: 'not a color', width: 'x', mode: 'spray' }), set: () => {} });
  assert.deepEqual(t.pen.prefs(), { color: '#e64980', width: 9, mode: 'polyline' }, 'wrong values are ignored');
  // the host's view state: one value per screen, the pen's choices under their own key next to other keys
  const calls: Array<[string, unknown]> = [];
  let value: Record<string, unknown> | null = { folded: ['a'] };
  const host = async (method: string, params?: any) => { calls.push([method, params]); if (method === 'readViewState') return { ok: true, value }; value = params.value; return { ok: true, saved: true }; };
  const s = mpViewStateStorage(host, 'markPen');
  assert.equal(await s.get(), null);
  await s.set({ color: '#000000', width: 2, mode: 'pen' });
  assert.deepEqual(value, { folded: ['a'], markPen: { color: '#000000', width: 2, mode: 'pen' } });
  assert.equal(calls.filter(([m]) => m === 'readViewState').length, 1, 'the view state is read once');
  const again = mpViewStateStorage(host, 'markPen');
  assert.deepEqual(await again.get(), { color: '#000000', width: 2, mode: 'pen' });
});
