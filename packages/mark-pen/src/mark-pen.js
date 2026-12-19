// Mark pen: a shared screen module for AIC plugins. The person draws marks over the plugin screen to show the AI
// "this place, like this" faster than words. A mark is not work content. It is never sent as an operation, never kept
// in the work or its history, and never drawn into an output file. It lives on the screen only, and goes to the AI as
// part of what the screen shares (setPick and shareSelection, in payload.marks).
//
// The module knows nothing about the core, the logic or any one plugin. The plugin gives it a host element and two
// functions that convert between screen and content positions (picture pixels, viewBox units, and so on). Marks are
// kept in content positions, so after the view zooms or moves they are drawn on the same place of the content again.
// It draws with plain DOM and one SVG layer, and uses no library.
//
// This file is plain JavaScript without imports. The screen cannot load other files (plugin-guide 4.1), so a plugin's
// build.mjs copies the text between the "mark-pen:begin" and "mark-pen:end" lines into the same two lines of its
// ui/index.html. Tests import the exports after the end line. On the screen these become top-level names that start
// with mp, MP_ or createMarkPen. README.md in this folder says how a plugin uses it.

// mark-pen:begin
const MP_NS = 'http://www.w3.org/2000/svg';
/** How many marks, how many points in one mark, and how many points in all marks. Keeps the selection under the core's 64 KB. */
const MP_LIMITS = { marks: 20, points: 200, totalPoints: 1500 };
/** Line width in screen pixels, as chosen in the small window. */
const MP_WIDTH = { min: 1, max: 24, start: 4 };
const MP_CLOSE_PX = 10;   // a click this near the first point closes a line, and a pen stroke ending this near its start is closed
const MP_STEP_PX = 2;     // a pen stroke takes a new point after the pointer moved this far on the screen
const MP_EPS_PX = 1;      // Ramer-Douglas-Peucker tolerance for pen strokes, in screen pixels at the time of drawing
const MP_SAME_PX = 3;     // a line click this near the last point adds nothing (the second click of a double-click)
const MP_SUMMARY_MAX = 6; // marks named one by one in summary()
const MP_START = { color: '#e03131', width: MP_WIDTH.start, mode: 'pen' };

/** 30 colors, 6 columns and 5 rows. name is the plain English name the AI reads (colorName). */
const MP_PALETTE = [
  ['#000000', 'black'], ['#495057', 'dark gray'], ['#868e96', 'gray'], ['#ced4da', 'light gray'], ['#ffffff', 'white'], ['#8b5a2b', 'brown'],
  ['#e03131', 'red'], ['#f76707', 'orange'], ['#fcc419', 'yellow'], ['#2f9e44', 'green'], ['#0c8599', 'teal'], ['#1971c2', 'blue'],
  ['#7048e8', 'purple'], ['#ae3ec9', 'magenta'], ['#e64980', 'pink'], ['#82c91e', 'lime'], ['#22b8cf', 'cyan'], ['#4dabf7', 'sky blue'],
  ['#9b1c1c', 'dark red'], ['#a64b00', 'dark orange'], ['#b08800', 'gold'], ['#1b5e20', 'dark green'], ['#1c2f6b', 'navy'], ['#4b2a8a', 'dark purple'],
  ['#ffc9c9', 'light red'], ['#ffd8a8', 'light orange'], ['#fff3bf', 'light yellow'], ['#b2f2bb', 'light green'], ['#a5d8ff', 'light blue'], ['#d0bfff', 'light purple'],
].map(([hex, name]) => ({ hex, name }));

// The module's own screen text. English is the base text. When the plugin says the screen language is 'ko', the
// Korean below is shown. Color names stay English in what the AI reads.
const MP_KO = {
  'Mark pen': '표시 펜',
  'Mark pen: draw on the screen to show the AI what you mean. Marks are not saved in the work': '표시 펜: 화면에 그려서 AI 에게 뜻을 보입니다. 표시는 작업에 저장되지 않습니다',
  'Marks for the AI': 'AI 에게 보일 표시',
  'Color': '색',
  'Width': '굵기',
  'Line width': '선 굵기',
  'Drawing mode': '그리는 방식',
  'Pen': '펜',
  'Lines': '연속 직선',
  'Hold the button and drag to draw freely': '누른 채 끌어서 자유롭게 그립니다',
  'Click to add points. Space, Enter, a double-click or a second click on the last point ends the line. A click on the first point closes the shape, Shift keeps 45 degree steps and Esc cancels the line': '누를 때마다 점을 더합니다. Space, Enter, 두 번 누르기, 마지막 점 다시 누르기 중 하나로 끝냅니다. 첫 점을 누르면 닫힌 모양이 되고, Shift 를 누르면 45도 단위로 맞추며, Esc 로 그리던 선을 버립니다',
  'Clear marks': '표시 지우기',
  'Pen: hold and drag to draw. Esc turns the pen off': '펜: 누른 채 끌어서 그립니다. Esc 로 펜을 끕니다',
  'Lines: click to add points. Esc turns the pen off': '연속 직선: 누를 때마다 점을 더합니다. Esc 로 펜을 끕니다',
  'Space or Enter ends the line. Click the first point to close it. Shift: 45 degrees. Esc cancels': 'Space 나 Enter 로 끝냅니다. 첫 점을 누르면 닫힙니다. Shift 는 45도, Esc 는 취소',
  'Removes all marks from the screen': '화면의 표시를 모두 지웁니다',
  'Marks stay on the screen until you clear them, and go to the AI with your selection and message. They are not saved in the work or in saved files. Press Esc or the pen button to stop drawing.': '표시는 지울 때까지 화면에 남고, 고른 것과 말과 함께 AI 에게 갑니다. 작업과 저장한 파일에는 들어가지 않습니다. 그리기를 마치려면 Esc 나 펜 버튼을 누릅니다.',
  'Esc ends drawing. Marks are not saved in the work.': 'Esc 로 그리기를 마칩니다. 표시는 작업에 저장되지 않습니다.',
  'You can draw up to {n} marks. Clear marks to draw more': '표시는 {n}개까지 그릴 수 있습니다. 더 그리려면 표시를 지워 주세요',
  'All marks together can have up to {n} points. Clear marks to draw more': '모든 표시의 점은 합쳐서 {n}개까지입니다. 더 그리려면 표시를 지워 주세요',
  'A line can have up to {n} points, so it ended there': '연속 직선의 점은 {n}개까지라 거기서 끝냈습니다',
  '{n} mark': '표시 {n}개',
  '{n} marks': '표시 {n}개',
  'and {n} more': '외 {n}개',
  'black': '검정', 'dark gray': '짙은 회색', 'gray': '회색', 'light gray': '옅은 회색', 'white': '흰색', 'brown': '갈색',
  'red': '빨강', 'orange': '주황', 'yellow': '노랑', 'green': '초록', 'teal': '청록', 'blue': '파랑',
  'purple': '보라', 'magenta': '자주', 'pink': '분홍', 'lime': '연두', 'cyan': '밝은 청록', 'sky blue': '하늘색',
  'dark red': '짙은 빨강', 'dark orange': '짙은 주황', 'gold': '황금색', 'dark green': '짙은 초록', 'navy': '남색', 'dark purple': '짙은 보라',
  'light red': '연한 빨강', 'light orange': '연한 주황', 'light yellow': '연한 노랑', 'light green': '연한 초록', 'light blue': '연한 파랑', 'light purple': '연한 보라',
};

/** Screen text in the language ('ko' or anything else for English). {name} is filled from vars once. */
function mpText(lang, text, vars) {
  const s = lang === 'ko' && Object.prototype.hasOwnProperty.call(MP_KO, text) ? MP_KO[text] : text;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : s;
}

const mpRound = (v, digits = 1) => {
  const k = 10 ** digits;
  return Math.round(v * k) / k || 0;
};
const mpDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mpNear = (a, b, tol) => mpDist(a, b) <= tol;

/** Distance from point p to the segment from a to b. */
function mpSegDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) return mpDist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Ramer-Douglas-Peucker: the indexes of the points to keep so that no dropped point is farther than eps from the
 * kept line. The first and last points are always kept. It works with a stack, so long strokes do not recurse deeply.
 */
function mpSimplifyIndexes(points, eps) {
  const n = points.length;
  if (n <= 2) return points.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let best = eps;
    for (let i = a + 1; i < b; i += 1) {
      const d = mpSegDist(points[i], points[a], points[b]);
      if (d > best) { best = d; far = i; }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i += 1) if (keep[i]) out.push(i);
  return out;
}

/** The points mpSimplifyIndexes keeps. */
const mpSimplify = (points, eps) => mpSimplifyIndexes(points, eps).map((i) => points[i]);

/** Like mpSimplifyIndexes, but raises eps by half each time until at most max points are left (max is 2 or more). */
function mpFitIndexes(points, eps, max) {
  let e = eps > 0 ? eps : 1;
  let idx = mpSimplifyIndexes(points, e);
  while (idx.length > Math.max(2, max)) {
    e *= 1.5;
    idx = mpSimplifyIndexes(points, e);
  }
  return idx;
}

/**
 * The point "to" moved onto the nearest 45 degree direction from "from", as far along it as "to" reaches. The
 * direction is a step of -1, 0 or 1 on each axis, so a diagonal comes out exact.
 */
function mpSnap45(from, to) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (!dx && !dy) return [to[0], to[1]];
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const ux = Math.round(Math.cos(a));
  const uy = Math.round(Math.sin(a));
  const t = (dx * ux + dy * uy) / (ux * ux + uy * uy);
  return [from[0] + t * ux || 0, from[1] + t * uy || 0];
}

/** [x, y, w, h] around the points, rounded. */
function mpBox(points, digits = 1) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  if (!(x1 >= x0)) return [0, 0, 0, 0];
  return [mpRound(x0, digits), mpRound(y0, digits), mpRound(x1 - x0, digits), mpRound(y1 - y0, digits)];
}

/**
 * Whether a drawn stroke reads as a closed shape: it has at least 3 points, ends within tol of where it started, and
 * is larger than 2 tol, so a short scribble or a dot is not closed. Points and tol are in the same units (screen pixels).
 */
function mpIsClosed(points, tol) {
  if (points.length < 3 || !mpNear(points[0], points[points.length - 1], tol)) return false;
  const [, , w, h] = mpBox(points, 6);
  return Math.max(w, h) > 2 * tol;
}

const mpRgb = (hex) => {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** The plain name of a color: the palette name when it is a palette color, otherwise the name of the nearest one. */
function mpColorName(hex) {
  const rgb = mpRgb(hex);
  if (!rgb) return 'unknown';
  let best = MP_PALETTE[0];
  let bestD = Infinity;
  for (const c of MP_PALETTE) {
    const o = mpRgb(c.hex);
    const d = (o[0] - rgb[0]) ** 2 + (o[1] - rgb[1]) ** 2 + (o[2] - rgb[2]) ** 2;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best.name;
}

/** Black for a light color and white for a dark one. Used for the outline that keeps a mark visible on any picture. */
function mpContrast(hex) {
  const rgb = mpRgb(hex) ?? [0, 0, 0];
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 150 ? '#000000' : '#ffffff';
}

/** A text field where keys belong to typing. A range slider or a checkbox is not one. */
function mpTyping(t) {
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = String(t.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !/^(range|checkbox|radio|button|color)$/i.test(String(t.type ?? ''));
}

/**
 * A storage for the pen's choices (color, width, mode) on an AIC screen. The sandbox of a plugin screen blocks the
 * browser's own storage, so this keeps them with the host's view state (readViewState and saveViewState, plugin-guide
 * 4.4), under key inside the screen's one view state value. call is the plugin's function that calls the host.
 * Use it only when capabilities().viewState is true. The host keeps the value per screen in this browser.
 */
function mpViewStateStorage(call, key) {
  let loaded = null;
  let whole = {};
  const load = () => {
    loaded = loaded ?? Promise.resolve()
      .then(() => call('readViewState'))
      .then((r) => { whole = r && r.value && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}; return whole; }, () => whole);
    return loaded;
  };
  return {
    get: () => load().then((w) => (Object.prototype.hasOwnProperty.call(w, key) ? w[key] : null)),
    set: (value) => load().then(() => {
      whole = { ...whole, [key]: value };
      return call('saveViewState', { value: whole });
    }).catch(() => {}),
  };
}

const MP_CSS = [
  '.mp-layer { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; z-index: 2; pointer-events: none; }',
  '.mp-layer[data-on="true"] { pointer-events: all; cursor: crosshair; }',
  '.mp-box { position: relative; display: flex; }',
  '.mp-box[hidden] { display: none; }',
  '.mp-panel { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; width: max-content; max-width: calc(100vw - 16px); display: flex; gap: 12px; align-items: flex-start; padding: 8px 10px; background: var(--panel, #ffffff); color: var(--text, #1f2328); border: 1px solid var(--line, #dcdfe3); border-radius: 8px; box-shadow: 0 6px 20px rgba(0, 0, 0, .2); font-size: 12px; }',
  '.mp-panel[hidden] { display: none; }',
  '.mp-swatches { display: grid; grid-template-columns: repeat(6, 16px); gap: 3px; }',
  '.mp-swatch { width: 16px; height: 16px; padding: 0; border: 1px solid rgba(127, 127, 127, .55); border-radius: 3px; cursor: pointer; }',
  '.mp-side { display: grid; gap: 6px; }',
  '.mp-swatch[aria-pressed="true"] { outline: 2px solid var(--accent, #1f6a8c); outline-offset: 2px; }',
  '.mp-row { display: flex; gap: 6px; align-items: center; }',
  '.mp-row input[type=range] { width: 110px; }',
  '.mp-cap { color: var(--muted, #5f6771); }',
  '.mp-note { margin: 0; max-width: 230px; color: var(--muted, #5f6771); }',
  '.mp-hint { position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); z-index: 3; max-width: calc(100% - 16px); padding: 4px 10px; border-radius: 12px; background: rgba(20, 24, 28, .82); color: #ffffff; font-size: 12px; line-height: 1.4; text-align: center; pointer-events: none; }',
  '.mp-hint[hidden] { display: none; }',
].join('\n');

// A pen drawn as lines, 20 by 20, like the plugins' own icons
const MP_ICON = ['M13.5 3.5l3 3L7 16l-4 1 1-4z', 'M11.5 5.5l3 3', 'M3 19h8'];

/**
 * Makes a mark pen on a plugin screen. opts:
 * - host: the element that holds the content. The pen puts its own layer in it (the host should be position: relative).
 * - toContent(clientX, clientY): the content position [x, y] under a pointer, or null where there is none.
 * - toScreen([x, y]): the position of a content point in host pixels, from the top left of the host.
 * - describeAt(points, mark): optional. What is under a mark, any JSON value. It goes into the mark as over.
 * - lang: 'ko' for Korean screen text, anything else for English. setLang changes it later.
 * - notify(text, bad): optional. Shows a short notice (limits). Without it, notices are dropped.
 * - ignore(event): optional. True lets that pointer press through to the plugin (for example while Space is held to pan).
 * - storage: optional { get(), set(value) } for the chosen color, width and mode. setStorage gives it later.
 * - digits: decimal places of content positions (default 1).
 * - buttonClass: class of the toolbar button (default 'btn icon').
 * - document, window: for tests. Default to the globals.
 */
function createMarkPen(opts) {
  const doc = opts.document ?? document;
  const win = opts.window !== undefined ? opts.window : (typeof window !== 'undefined' ? window : null);
  const host = opts.host;
  const digits = Number.isInteger(opts.digits) ? opts.digits : 1;
  let lang = opts.lang === 'ko' ? 'ko' : 'en';
  let storage = null;
  let on = false;
  const prefs = { ...MP_START };
  let list = [];            // { color, width (content units), kind, closed, points (content) }
  let draft = null;         // the mark being drawn: { kind, content: [[x, y]], screen?: [[px, py]] }
  let hover = null;         // where the next point of a line would go
  let passing = false;      // a press went through to the plugin; its moves and release are the plugin's too
  const listeners = [];
  const tx = (text, vars) => mpText(lang, text, vars);
  const stop = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
  };
  const notify = (text) => { if (typeof opts.notify === 'function') opts.notify(text, true); };

  const svg = (tag, attrs) => {
    const n = doc.createElementNS(MP_NS, tag);
    for (const [k, v] of Object.entries(attrs ?? {})) if (v !== null && v !== undefined) n.setAttribute(k, String(v));
    return n;
  };
  const el = (tag, attrs, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else if (k === 'class') n.className = v;
      else if (k === 'value') n.value = v;
      else if (v !== null && v !== undefined && v !== false) n.setAttribute(k, String(v));
    }
    for (const c of kids) if (c !== null && c !== undefined) n.append(c);
    return n;
  };
  const setOff = (n, off) => (off ? n.setAttribute('disabled', '') : n.removeAttribute('disabled'));

  const style = el('style', {});
  style.textContent = MP_CSS;
  const layer = svg('svg', { class: 'mp-layer', 'aria-hidden': 'true', 'data-mark-pen': 'layer', 'data-on': 'false' });
  // a short line at the bottom of the picture that says how the chosen way of drawing works, shown while the pen is on
  const hint = el('div', { class: 'mp-hint', role: 'status', 'data-mark-pen': 'hint' });
  hint.hidden = true;
  host.append(style, layer, hint);

  // ---- toolbar button and small window ----
  const icon = svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' });
  for (const d of MP_ICON) icon.append(svg('path', { d }));
  // the button turns the pen on and opens the small window. The window folds away when drawing starts, so it never
  // covers the place being marked; then the button opens it again, and a press with the window open turns the pen off
  const button = el('button', { type: 'button', class: opts.buttonClass ?? 'btn icon', 'aria-pressed': 'false', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'data-mark-pen': 'button', on: { click: () => (!on ? setOn(true) : panel.hidden ? showPanel(true) : setOn(false)) } }, icon);
  const panel = el('div', { class: 'mp-panel', role: 'group', 'data-mark-pen': 'panel' });
  panel.hidden = true;
  const box = el('div', { class: 'mp-box' }, button, panel);
  const ui = {};

  function buildPanel() {
    const label = tx('Mark pen');
    button.setAttribute('aria-label', label);
    button.setAttribute('title', tx('Mark pen: draw on the screen to show the AI what you mean. Marks are not saved in the work'));
    panel.setAttribute('aria-label', tx('Marks for the AI'));
    ui.swatches = MP_PALETTE.map((c) => el('button', { type: 'button', class: 'mp-swatch', style: `background:${c.hex}`, 'data-color': c.hex, 'aria-label': tx(c.name), title: tx(c.name), on: { click: () => choose({ color: c.hex }) } }));
    ui.line = svg('line', { x1: 6, y1: 14, x2: 58, y2: 14, 'stroke-linecap': 'round' });
    ui.preview = svg('svg', { class: 'mp-preview', viewBox: '0 0 64 28', width: 64, height: 28, 'aria-hidden': 'true' });
    ui.preview.append(ui.line);
    ui.range = el('input', { type: 'range', min: MP_WIDTH.min, max: MP_WIDTH.max, step: 1, 'aria-label': tx('Line width'), on: { input: (e) => choose({ width: Number(e?.target?.value ?? ui.range.value) }) } });
    ui.modes = {
      pen: el('button', { type: 'button', class: 'btn small', title: tx('Hold the button and drag to draw freely'), on: { click: () => choose({ mode: 'pen' }) } }, tx('Pen')),
      polyline: el('button', { type: 'button', class: 'btn small', title: tx('Click to add points. Space, Enter, a double-click or a second click on the last point ends the line. A click on the first point closes the shape, Shift keeps 45 degree steps and Esc cancels the line'), on: { click: () => choose({ mode: 'polyline' }) } }, tx('Lines')),
    };
    ui.clear = el('button', { type: 'button', class: 'btn small', title: tx('Removes all marks from the screen'), on: { click: () => clear() } }, tx('Clear marks'));
    // two short columns, so the window fits in the band that plugins keep free above the picture for their message box
    // (hidden while the pen is on) and does not cover the picture after fitting
    panel.replaceChildren(
      el('div', { class: 'mp-swatches', role: 'group', 'aria-label': tx('Color') }, ...ui.swatches),
      el('div', { class: 'mp-side' },
        el('div', { class: 'mp-row' }, el('span', { class: 'mp-cap' }, tx('Width')), ui.preview, ui.range),
        el('div', { class: 'mp-row', role: 'group', 'aria-label': tx('Drawing mode') }, ui.modes.pen, ui.modes.polyline, ui.clear),
        el('p', { class: 'mp-note', title: tx('Marks stay on the screen until you clear them, and go to the AI with your selection and message. They are not saved in the work or in saved files. Press Esc or the pen button to stop drawing.') }, tx('Esc ends drawing. Marks are not saved in the work.'))),
    );
    syncPanel();
  }

  function showPanel(show) {
    panel.hidden = !show;
    button.setAttribute('aria-expanded', show ? 'true' : 'false');
  }

  function syncPanel() {
    for (const b of ui.swatches) b.setAttribute('aria-pressed', b.getAttribute('data-color') === prefs.color ? 'true' : 'false');
    ui.line.setAttribute('stroke', prefs.color);
    ui.line.setAttribute('stroke-width', String(prefs.width));
    ui.range.value = String(prefs.width);
    for (const [k, b] of Object.entries(ui.modes)) b.setAttribute('aria-pressed', k === prefs.mode ? 'true' : 'false');
    setOff(ui.clear, !list.length && !draft);
  }

  /** Takes the valid fields of p as the new choices. save is false when they came from the storage. */
  function choose(p, save = true) {
    if (!p || typeof p !== 'object') return;
    if (typeof p.color === 'string' && MP_PALETTE.some((c) => c.hex === p.color)) prefs.color = p.color;
    if (Number.isFinite(p.width)) prefs.width = Math.min(MP_WIDTH.max, Math.max(MP_WIDTH.min, Math.round(p.width)));
    if (p.mode === 'pen' || p.mode === 'polyline') {
      if (p.mode !== prefs.mode && draft) draft = null;
      prefs.mode = p.mode;
    }
    syncPanel();
    redraw();
    if (save && storage) storage.set({ ...prefs });
  }

  // ---- positions ----
  const screenOf = (p) => opts.toScreen(p);
  /** Screen pixels per content unit now. */
  function scaleNow() {
    const a = screenOf([0, 0]);
    const b = screenOf([1, 0]);
    const s = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return s > 0 && Number.isFinite(s) ? s : 1;
  }
  function contentAt(e) {
    const c = opts.toContent(e.clientX, e.clientY);
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) ? [c[0], c[1]] : null;
  }

  // ---- drawing ----
  const ptsText = (scr) => scr.map((p) => `${mpRound(p[0], 1)},${mpRound(p[1], 1)}`).join(' ');
  function strokeEls(points, closed, color, px, extra = {}) {
    const scr = points.map(screenOf);
    const halo = mpContrast(color);
    if (scr.length === 1) {
      const r = Math.max(2, px / 2 + 1);
      return [svg('circle', { cx: mpRound(scr[0][0], 1), cy: mpRound(scr[0][1], 1), r: mpRound(r, 1), fill: color, stroke: halo, 'stroke-width': 1, 'stroke-opacity': 0.7, ...extra })];
    }
    const tag = closed ? 'polygon' : 'polyline';
    const base = { points: ptsText(scr), fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...extra };
    return [
      svg(tag, { ...base, stroke: halo, 'stroke-opacity': 0.55, 'stroke-width': mpRound(px + 2, 1) }),
      svg(tag, { ...base, stroke: color, 'stroke-width': mpRound(px, 1), 'data-mark-line': '' }),
    ];
  }
  function badge(n, at, color) {
    const g = svg('g', { 'data-mark-badge': n });
    const cx = mpRound(at[0] - 11, 1);
    const cy = mpRound(at[1] - 11, 1);
    g.append(svg('circle', { cx, cy, r: 8, fill: color, stroke: mpContrast(color), 'stroke-width': 1.5 }));
    const label = svg('text', { x: cx, y: cy, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 11, 'font-weight': 700, 'font-family': 'system-ui, sans-serif', fill: mpContrast(color) });
    label.textContent = String(n);
    g.append(label);
    return g;
  }
  function redraw() {
    const out = [];
    const k = scaleNow();
    list.forEach((m, i) => {
      const g = svg('g', { 'data-mark': i + 1 });
      for (const n of strokeEls(m.points, m.closed, m.color, Math.max(1, m.width * k))) g.append(n);
      g.append(badge(i + 1, screenOf(m.points[0]), m.color));
      out.push(g);
    });
    if (draft) {
      const g = svg('g', { 'data-mark-draft': draft.kind });
      for (const n of strokeEls(draft.content, false, prefs.color, prefs.width)) g.append(n);
      if (draft.kind === 'polyline' && hover) {
        const a = screenOf(draft.content[draft.content.length - 1]);
        const b = screenOf(hover);
        g.append(svg('line', { x1: mpRound(a[0], 1), y1: mpRound(a[1], 1), x2: mpRound(b[0], 1), y2: mpRound(b[1], 1), stroke: prefs.color, 'stroke-width': prefs.width, 'stroke-dasharray': '6 4', 'stroke-linecap': 'round', 'data-mark-hover': '' }));
      }
      out.push(g);
    }
    layer.replaceChildren(...out);
    syncHint();
  }

  function syncHint() {
    hint.hidden = !on;
    if (!on) return;
    hint.textContent = prefs.mode === 'pen'
      ? tx('Pen: hold and drag to draw. Esc turns the pen off')
      : draft?.kind === 'polyline'
        ? tx('Space or Enter ends the line. Click the first point to close it. Shift: 45 degrees. Esc cancels')
        : tx('Lines: click to add points. Esc turns the pen off');
  }

  function emit() {
    syncPanel();
    for (const cb of listeners.slice()) {
      try { cb(); } catch (err) { if (typeof console !== 'undefined') console.error(err); }
    }
  }

  function addMark(kind, closed, points) {
    if (list.length >= MP_LIMITS.marks) { notify(tx('You can draw up to {n} marks. Clear marks to draw more', { n: MP_LIMITS.marks })); return false; }
    const total = list.reduce((s, m) => s + m.points.length, 0);
    if (total + points.length > MP_LIMITS.totalPoints) { notify(tx('All marks together can have up to {n} points. Clear marks to draw more', { n: MP_LIMITS.totalPoints })); return false; }
    const width = Math.max(10 ** -digits, prefs.width / scaleNow());
    list.push({ color: prefs.color, width, kind, closed, points: points.map((p) => [mpRound(p[0], digits), mpRound(p[1], digits)]) });
    return true;
  }

  function finishPen() {
    const d = draft;
    draft = null;
    if (d.content.length === 1) addMark('pen', false, d.content);
    else {
      const idx = mpFitIndexes(d.screen, MP_EPS_PX, MP_LIMITS.points);
      let closed = mpIsClosed(d.screen, MP_CLOSE_PX);
      let pts = idx.map((i) => d.content[i]);
      // a closed stroke ends where it began, so the last point repeats the first one
      if (closed && pts.length >= 4) pts = pts.slice(0, -1);
      else closed = false;
      addMark('pen', closed, pts);
    }
    redraw();
    emit();
  }

  function finishLine(closed) {
    const d = draft;
    draft = null;
    hover = null;
    if (d && d.content.length >= 2) addMark('polyline', closed && d.content.length >= 3, d.content.slice());
    redraw();
    emit();
  }

  function cancelDraft() {
    draft = null;
    hover = null;
    redraw();
    syncPanel();
  }

  function addLinePoint(c, shift) {
    if (!draft || draft.kind !== 'polyline') {
      draft = { kind: 'polyline', content: [c] };
      hover = null;
      syncPanel();
      return;
    }
    const pts = draft.content;
    const p = shift ? mpSnap45(pts[pts.length - 1], c) : c;
    const s = screenOf(p);
    if (pts.length >= 3 && mpNear(s, screenOf(pts[0]), MP_CLOSE_PX)) { finishLine(true); return; }
    // a second click on the last point ends the line, so a double-click ends it even where dblclick does not arrive
    if (mpNear(s, screenOf(pts[pts.length - 1]), MP_SAME_PX)) { if (pts.length >= 2) finishLine(false); return; }
    pts.push(p);
    hover = null;
    if (pts.length >= MP_LIMITS.points) {
      notify(tx('A line can have up to {n} points, so it ended there', { n: MP_LIMITS.points }));
      finishLine(false);
    }
  }

  // ---- pointer and keys ----
  function onDown(e) {
    if (!on) return;
    if (e.button !== 0 || (typeof opts.ignore === 'function' && opts.ignore(e))) { passing = true; return; }
    stop(e);
    // preventDefault keeps the focus where it was, often outside this frame; take it so Space, Enter and Esc reach the pen
    try { if (win && typeof win.focus === 'function') win.focus(); if (doc.activeElement && doc.activeElement !== doc.body && typeof doc.activeElement.blur === 'function') doc.activeElement.blur(); } catch {}
    const c = contentAt(e);
    if (!c) return;
    showPanel(false);
    if (prefs.mode === 'pen') {
      draft = { kind: 'pen', content: [c], screen: [screenOf(c)] };
      try { layer.setPointerCapture?.(e.pointerId); } catch {}
    } else addLinePoint(c, Boolean(e.shiftKey));
    redraw();
  }
  function onMove(e) {
    if (!on || passing) return;
    stop(e);
    if (!draft) return;
    const c = contentAt(e);
    if (!c) return;
    if (draft.kind === 'pen') {
      const s = screenOf(c);
      if (mpDist(s, draft.screen[draft.screen.length - 1]) < MP_STEP_PX) return;
      draft.content.push(c);
      draft.screen.push(s);
    } else hover = e.shiftKey ? mpSnap45(draft.content[draft.content.length - 1], c) : c;
    redraw();
  }
  function onUp(e) {
    if (passing) { passing = false; return; }
    if (!on) return;
    stop(e);
    try { layer.releasePointerCapture?.(e.pointerId); } catch {}
    if (draft?.kind === 'pen') finishPen();
  }
  function onCancel() {
    passing = false;
    if (draft?.kind === 'pen') cancelDraft();
  }
  function onDouble(e) {
    if (!on) return;
    stop(e);
    if (draft?.kind === 'polyline') finishLine(false);
  }
  /**
   * Keys while the pen is on. Esc drops the line being drawn, or turns the pen off when there is none. Enter or Space ends a
   * line, and Backspace takes back its last point. Delete and Backspace do nothing else, so they do not delete what the
   * plugin selected. Returns true when the key was the pen's.
   */
  function handleKey(e) {
    if (!on || !e || mpTyping(e.target)) return false;
    const k = e.key;
    if (k === 'Escape') {
      if (draft) cancelDraft();
      else setOn(false);
    } else if ((k === 'Enter' || k === ' ' || k === 'Spacebar') && draft?.kind === 'polyline') finishLine(false);
    else if (k === 'Backspace' || k === 'Delete') {
      if (draft?.kind === 'polyline') {
        draft.content.pop();
        if (!draft.content.length) draft = null;
        redraw();
        syncPanel();
      }
    } else return false;
    stop(e);
    return true;
  }

  layer.addEventListener('pointerdown', onDown);
  layer.addEventListener('pointermove', onMove);
  layer.addEventListener('pointerup', onUp);
  layer.addEventListener('pointercancel', onCancel);
  layer.addEventListener('dblclick', onDouble);
  // capture, so the pen sees Esc before the plugin uses it to clear its own selection
  if (win && typeof win.addEventListener === 'function') win.addEventListener('keydown', handleKey, true);

  function setOn(v) {
    const next = Boolean(v);
    if (next === on) return;
    on = next;
    if (!on) { draft = null; hover = null; passing = false; }
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    showPanel(on);
    layer.setAttribute('data-on', on ? 'true' : 'false');
    redraw();
    emit();
  }

  function clear() {
    if (!list.length && !draft) return;
    list = [];
    draft = null;
    hover = null;
    redraw();
    emit();
  }

  /**
   * The marks as they go to the AI. Positions are content positions. over is what describeAt says is under the mark
   * now; { over: false } leaves it out, for a screen that only shows the marks and does not send them.
   */
  function marks(how) {
    const withOver = !(how && how.over === false);
    return list.map((m, i) => {
      const out = { n: i + 1, color: m.color, colorName: mpColorName(m.color), width: mpRound(m.width, 2), kind: m.kind, closed: m.closed, points: m.points.map((p) => [p[0], p[1]]), bbox: mpBox(m.points, digits) };
      if (withOver && typeof opts.describeAt === 'function') {
        try {
          const over = opts.describeAt(out.points, out);
          if (over !== null && over !== undefined) out.over = over;
        } catch (err) {
          if (typeof console !== 'undefined') console.error(err);
        }
      }
      return out;
    });
  }

  /** A short line for the plugin's message box, such as "2 marks: 1 red, 2 blue". Empty when there are none. */
  function summary() {
    if (!list.length) return '';
    const items = list.slice(0, MP_SUMMARY_MAX).map((m, i) => `${i + 1} ${tx(mpColorName(m.color))}`);
    if (list.length > MP_SUMMARY_MAX) items.push(tx('and {n} more', { n: list.length - MP_SUMMARY_MAX }));
    return `${tx(list.length === 1 ? '{n} mark' : '{n} marks', { n: list.length })}: ${items.join(', ')}`;
  }

  function setStorage(s) {
    storage = s && typeof s.get === 'function' && typeof s.set === 'function' ? s : null;
    if (!storage) return Promise.resolve();
    return Promise.resolve().then(() => storage.get()).then((v) => choose(v, false), () => {});
  }

  buildPanel();
  if (opts.storage) setStorage(opts.storage);

  return {
    /** The toolbar element: the pen button and its small window. The same element every time. */
    button: () => box,
    marks,
    count: () => list.length,
    summary,
    clear,
    isOn: () => on,
    setOn,
    /** True while a mark is being drawn. */
    drawing: () => Boolean(draft),
    /** cb() runs when marks are added or cleared and when the pen turns on or off. */
    onChange(cb) {
      listeners.push(cb);
      return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); };
    },
    /** Draws the marks again at the current view. Call it after the view zooms or moves. */
    redraw,
    setLang(v) {
      lang = v === 'ko' ? 'ko' : 'en';
      buildPanel();
    },
    setStorage,
    prefs: () => ({ ...prefs }),
    handleKey,
    layer,
    destroy() {
      if (win && typeof win.removeEventListener === 'function') win.removeEventListener('keydown', handleKey, true);
      listeners.length = 0;
      for (const n of [layer, style, box]) n.remove?.();
    },
  };
}
// mark-pen:end

export { MP_LIMITS, MP_WIDTH, MP_PALETTE, MP_KO, MP_CLOSE_PX, mpText, mpRound, mpSimplify, mpSimplifyIndexes, mpFitIndexes, mpSnap45, mpBox, mpIsClosed, mpColorName, mpContrast, mpTyping, mpViewStateStorage, createMarkPen };
