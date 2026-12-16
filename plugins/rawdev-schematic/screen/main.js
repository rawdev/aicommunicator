// 화면의 시작점. 고른 것과 보는 곳을 지니고, 다시 읽을 때마다 회로를 배치해 그린다(draft_plugin_schematic.md 6절).
// 작업의 값은 record 가 원본이고 사람은 그림을 고치지 않는다. 파일을 결과물로 적을 때(save.js)만 조작을 보낸다.
// 배치와 그리기는 논리와 같은 layout.js, draw.js 이고 page.mjs 가 화면 파일에 넣는다. 사람의 컴퓨터에서도 같은 회로면 같은 그림이다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { schMarks } from '../src/draw.js';
import { schLayout } from '../src/layout.js';
import { schUnion } from '../src/symbols.js';
import { notices } from '../src/check.ts';
import { toLayout } from '../src/circuit.ts';
import { byId, el, iconButton, keepFocus, once, toast } from './dom.js';
import { call, onEvent, tell, within } from './host.js';
import { emptyPick, keepPick, noticePick, noticeSpots, payloadOf } from './pick.js';
import { makeSave } from './save.js';
import { makeTalk } from './talk.js';
import { makeView } from './view.js';

/** 맡긴 보기에서 고른 것까지 되살리는 시간. 커서가 오가면 화면이 다시 열리므로 그때 이어지게 하려는 것이다. */
const KEEP_PICKS = 15 * 60 * 1000;
const SOON = 30;
const HELP = [
  'The AI draws the circuit. You look, pick and tell the AI what to change. You do not edit the drawing here.',
  'Click a part, a pin or a wire. A wire, a supply symbol or a net label picks the whole net. Hold Shift or Ctrl to pick more than one. Drag over empty space to pick the parts inside the box. Click empty space or press Esc to clear.',
  'When you pick something, write what should change in the box at the top and press Enter or Send.',
  'Hover over a wire or a pin to light up its whole net.',
  'Use the wheel to zoom. Drag with the right or middle button to move the drawing. Double-click empty space or press 0 to see all of it. On a touch screen, drag with one finger and pinch with two.',
  'An orange box or a ! marks something to look at, such as a pin that is not connected. The triangle at the top lists them. These checks only look at the connections. They do not compute voltages.',
  'The arrow at the top saves an SVG or PNG picture, an HTML page, a SPICE netlist (.cir) or a parts list (.csv).',
];
const scene = byId('scene');

const app = { caps: {}, concept: null, base: null, circuit: null, lay: null, L: null, netIndex: new Map(), marks: '', notices: [], pick: emptyPick(), shown: null, said: '', sent: null };
app.away = () => Boolean(app.concept?.editing && app.concept.instance && app.concept.editing.id !== app.concept.instance);
app.readOnly = () => app.caps.edit === false || app.away();
app.canShare = () => Boolean(app.caps.conceptSelection) && !app.readOnly();
app.whyNot = () => (app.away() ? 'You cannot send from here. Open this screen for work to send what you pick' : 'You cannot send yet, because the AI or another window is working. You can still look around');
app.focusScene = () => scene.focus({ preventScroll: true });
app.has = (t) => (t.type === 'net' ? Boolean(app.circuit?.nets[t.id]) : Boolean(app.circuit?.parts[t.id]));
app.netOfPin = (t) => { const p = app.circuit?.parts[t.id]; const key = p && `${p.ref}.${t.pin}`; return key ? Object.keys(app.circuit.nets).find((id) => app.circuit.nets[id].pins.includes(key)) ?? null : null; };
app.hovered = () => {};

let view = null;

// --- 알림의 표시 ---

let places = [];         // { node, at: 격자의 점 }
/** 알림의 느낌표를 다시 만든다. 놓을 곳은 placeMarks 가 보는 곳에 맞춘다. */
app.drawMarks = () => {
  places = [];
  if (app.L) {
    for (const [i, s] of noticeSpots(app.L, app.notices, app.netIndex).entries()) {
      const text = s.list.map((n) => n.text).join('. ');
      const node = el('button', {
        type: 'button', class: 'mk', 'data-notice': i, 'data-keep': `note:${text}`, 'aria-label': text, 'aria-pressed': app.pick.note?.text === text ? 'true' : 'false',
        on: { click: () => pickNotices(s.list), pointerenter: () => tip(text, node), pointerleave: () => tip(null), focus: () => { if (node.matches(':focus-visible')) tip(text, node); }, blur: () => tip(null) },
      }, s.list.length > 1 ? String(s.list.length) : '!');
      places.push({ node, at: s.at });
    }
  }
  const over = byId('over');
  tip(null);
  keepFocus(over, () => over.replaceChildren(...places.map((p) => p.node)));
  app.placeMarks();
};
app.placeMarks = () => {
  if (!view || !app.L) return;
  const [w, h] = [scene.clientWidth, scene.clientHeight];
  for (const p of places) {
    const q = view.toScreen(p.at);
    const off = !q || q[0] < 4 || q[1] < 4 || q[0] > w - 4 || q[1] > h - 4;
    p.node.style.visibility = off ? 'hidden' : '';
    if (!off) p.node.style.transform = `translate(${Math.round(q[0])}px, ${Math.round(q[1])}px) translate(-50%, -50%)`;
  }
};
/** 느낌표의 글을 그 옆에 보인다. */
function tip(text, node) {
  const t = byId('tip');
  t.hidden = !text;
  if (!text) return;
  t.textContent = text;
  const [a, b] = [scene.getBoundingClientRect(), node.getBoundingClientRect()];
  const under = b.bottom - a.top + 6;
  t.style.left = `${Math.max(6, Math.min(a.width - t.offsetWidth - 6, b.right - a.left + 8))}px`;
  t.style.top = `${under + t.offsetHeight > a.height ? b.top - a.top - t.offsetHeight - 6 : under}px`;
}
/** 알림을 고른다. 같은 곳의 알림 여럿이면 그 모두가 가리키는 것을 고른다 */
function pickNotices(list) {
  const picks = list.map(noticePick);
  app.setPick({ items: picks.flatMap((p) => p.items).filter((t, i, all) => all.findIndex((x) => x.type === t.type && x.id === t.id) === i), note: { text: list.map((n) => n.text).join('. ') } });
}

// --- 그리기 ---

function readCircuit() {
  const c = app.circuit;
  app.lay = null; app.L = null; app.notices = []; app.marks = ''; app.netIndex = new Map();
  if (!c || !Object.keys(c.parts).length) return;
  app.lay = toLayout(c);
  app.L = schLayout(app.lay, {});
  app.netIndex = new Map(app.lay.nets.map((n, i) => [n.id, i]));
  app.notices = notices(c);
  const marked = [...new Set(app.notices.flatMap((n) => n.parts))];
  app.marks = marked.length ? schMarks(app.L, marked) : '';
}
function draw() {
  const none = !app.L;
  byId('none').hidden = !none;
  byId('none').textContent = !none || !app.circuit ? '' : 'There is no circuit yet. Tell the AI what to draw, such as an LDO that makes 3.3V from 5V';
  view.draw();
  drawTools();
  app.drawMarks();
  app.talk.update();
  scene.dataset.drawn = String(Number(scene.dataset.drawn ?? 0) + 1);
}
function paint() { view.paint(); app.drawMarks(); app.talk.update(); if (panelOf === 'notices') fillPanel('notices'); }

// --- 고르기 ---

app.setPick = (pick) => { clearShown(); app.pick = pick; changed(); };
function changed() { app.sent = null; paint(); notePick(); keep(SOON); }
/** Esc: AI 가 보인 표시와 고른 것을 모두 지운다. */
app.leave = () => { clearShown(); if (app.pick.items.length || app.pick.note) { app.pick = emptyPick(); changed(); } else paint(); };

// --- 위의 아이콘과 칸 ---

let panelOf = null;      // 'notices', 'export' 또는 'manual'
const buttons = {};
function closePanel() { if (!panelOf) return; buttons[panelOf]?.setAttribute('aria-expanded', 'false'); panelOf = null; byId('panel').hidden = true; }
function fillPanel(which) {
  const panel = byId('panel');
  let rows;
  if (which === 'notices') {
    rows = app.notices.length
      ? [el('h2', {}, `To look at (${app.notices.length})`), ...app.notices.map((n) => el('button', { type: 'button', class: 'note', 'data-keep': `list:${n.text}`, 'aria-pressed': app.pick.note?.text === n.text ? 'true' : 'false', on: { click: () => { pickNotices([n]); reveal(n); } } }, n.text)), el('p', {}, 'These checks only look at the connections.')]
      : [el('h2', {}, 'Nothing to look at'), el('p', {}, app.L ? 'Every pin is connected and no supply is shorted. These checks only look at the connections.' : 'There is no circuit yet.')];
  } else if (which === 'export') rows = [el('h2', {}, 'Export'), ...app.save.rows(closePanel)];
  else rows = [el('h2', {}, 'How to use'), ...HELP.map((t) => el('p', {}, t))];
  panel.setAttribute('aria-label', which === 'notices' ? 'Things to look at' : which === 'export' ? 'Export' : 'How to use');
  panel.className = which;
  keepFocus(panel, () => panel.replaceChildren(...rows));
}
function openPanel(which) {
  const again = panelOf === which;
  closePanel();
  if (again) return;
  panelOf = which;
  fillPanel(which);
  byId('panel').hidden = false;
  buttons[which].setAttribute('aria-expanded', 'true');
  byId('panel').querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}
/** 알림이 가리키는 것이 보이게 옮긴다 */
function reveal(n) {
  const boxes = app.L.parts.filter((p) => n.parts.includes(p.id)).map((p) => p.box);
  const ks = n.nets.map((id) => app.netIndex.get(id));
  for (const p of app.L.parts) for (const q of p.pins) if (ks.includes(q.net)) boxes.push({ x0: q.x, y0: q.y, x1: q.x, y1: q.y });
  if (boxes.length) view.reveal(boxes.reduce(schUnion), false);
}
let toolsKey = '';
function drawTools() {
  const key = JSON.stringify([app.notices.length, Boolean(app.L)]);
  if (key === toolsKey) return;
  toolsKey = key;
  const count = app.notices.length;
  buttons.notices = iconButton('notices', count ? `${count} to look at` : 'Nothing to look at', () => openPanel('notices'), { 'data-tool': 'notices', 'data-keep': 'notices', 'aria-expanded': String(panelOf === 'notices'), class: `ic${count ? ' some' : ''}` });
  if (count) buttons.notices.append(el('span', { class: 'count', 'aria-hidden': 'true' }, count > 99 ? '99+' : String(count)));
  buttons.export = iconButton('export', 'Export', () => openPanel('export'), { 'data-tool': 'export', 'data-keep': 'export', 'aria-expanded': String(panelOf === 'export') });
  buttons.manual = iconButton('manual', 'How to use', () => openPanel('manual'), { 'data-tool': 'manual', 'data-keep': 'manual', 'aria-expanded': String(panelOf === 'manual') });
  keepFocus(byId('tools'), () => byId('tools').replaceChildren(buttons.notices, buttons.export, buttons.manual));
  byId('tools').classList.add('ready');
  if (panelOf) fillPanel(panelOf);
}

// --- AI 가 보인 것 ---

const seen = [];
function clearShown() { if (!app.shown) return; tell('show-clear', { id: app.shown.id }); app.shown = null; }
function placeShown() {
  if (!app.shown || app.shown.placed || !app.L) return;
  const ids = app.shown.targets;
  const boxes = app.L.parts.filter((p) => ids.includes(p.id)).map((p) => p.box);
  const ks = ids.map((id) => app.netIndex.get(id)).filter((k) => k !== undefined);
  for (const p of app.L.parts) for (const q of p.pins) if (ks.includes(q.net)) boxes.push({ x0: q.x, y0: q.y, x1: q.x, y1: q.y });
  if (!boxes.length) return;
  app.shown.placed = true;
  view.reveal(boxes.reduce(schUnion), app.shown.zoom);
}
onEvent('show', (d) => { const s = showRead(d, seen); if (!s) return; app.shown = { ...s, placed: false }; placeShown(); paint(); });
onEvent('show-clear', (d) => { if (showClears(d, app.shown)) { app.shown = null; paint(); } });

// --- 보내기 ---

let pickSent = null;
/** 고른 것을 호스트에 알린다(AI 를 깨우지 않는다). 이미 보낸 것([Send])은 다시 알리지 않는다. */
function notePick() {
  if (!app.caps.conceptPick || app.readOnly() || !app.base) return;
  const p = (app.pick.items.length || app.pick.note) && !app.sent ? payloadOf(app.pick) : null;
  const key = p && JSON.stringify(p);
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p && { base: app.base, ...p }).catch(() => {});
}
app.share = async () => {
  if (!(app.pick.items.length || app.pick.note) || !app.canShare()) return;
  const { said, pick } = app;
  try {
    const res = await call('shareSelection', { base: app.base, role: 'change', said: said.trim(), ...payloadOf(pick) });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not send the selection', true); return; }
    // 선택을 보내면 코어가 이 화면의 고르기만 한 것을 지운다. 기다리는 사이 다른 것을 골랐으면 그것을 다시 알린다
    pickSent = null;
    if (app.said === said) app.said = '';
    if (app.pick !== pick) { notePick(); toast(`Sent the earlier selection as ${res.selection}. What you picked since then is not sent yet`); } else { app.sent = res.selection; toast(said.trim() ? `Sent selection ${res.selection} and your words to the AI` : `Sent selection ${res.selection} to the AI without words`); }
    app.talk.update();
    keep();
  } catch (err) { toast(err.message, true); }
};

// --- 보기 맡기기 ---

let keepTimer = null;
let first = null;
/** 움직이는 동안에는 멈출 때까지 기다린다. 한 번 누른 것은 곧바로 맡긴다. 커서가 옮겨지면 화면이 다시 열려 기다리던 것을 잃기 때문이다 */
function keep(wait = 350) {
  if (app.caps.viewState !== true || !app.circuit) return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    const v = { v: 1, view: view.state() };
    const full = { ...v, at: Date.now(), pick: app.pick, said: app.said };
    call('saveViewState', { value: JSON.stringify(full).length < 12000 ? full : v }).catch(() => {});
  }, wait);
}
app.keep = keep;
/** 맡긴 보기를 되살린다. */
function bringBack(v) {
  view.bring(v.view);
  if (Date.now() - v.at < KEEP_PICKS) {
    app.said = typeof v.said === 'string' ? v.said : '';
    if (Array.isArray(v.pick?.items)) app.pick = keepPick({ items: v.pick.items.filter((t) => t && ['part', 'pin', 'net'].includes(t.type) && typeof t.id === 'string'), note: typeof v.pick.note?.text === 'string' ? { text: v.pick.note.text } : null }, app.circuit, app.notices);
  }
}

// --- 읽기 ---

function setBody(body) {
  const was = app.circuit;
  app.circuit = body?.circuit ?? { parts: {}, nets: {} };
  readCircuit();
  if (!was && first) bringBack(first);
  const pick = keepPick(app.pick, app.circuit, app.notices);
  if (pick !== app.pick) { app.pick = pick; app.sent = null; }
  draw();
  placeShown();
}

let inflight = null;
let again = false;
function refresh() {
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    try {
      const c = await call('readConcept', {});
      if (!c || c.ok === false) throw new Error(c?.summary ?? c?.error ?? 'Could not read the work');
      app.concept = c;
      // 다른 참여자(AI)의 아직 합쳐지지 않은 변경까지 얹은 상태를 그린다. 코어도 선택의 record 를 이 상태로 본다
      setBody(c.withOthers ?? c.body);
      app.base = c.base;
      byId('problem').hidden = true;
      if (typeof c.renderToken === 'string') tell('rendered', { token: c.renderToken });
      scene.dataset.base = c.base;
      notePick();
    } catch (err) {
      byId('problem').textContent = err.message;
      byId('problem').hidden = false;
    }
  })().finally(() => { inflight = null; if (again) { again = false; void refresh(); } });
  return inflight;
}
app.refresh = refresh;

// --- 키보드 ---

const typing = (n) => Boolean(n?.closest?.('input:not([type=checkbox]), textarea, select'));
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
window.addEventListener('keydown', (e) => {
  if (e.isComposing || typing(e.target) || !app.circuit) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
    if (app.readOnly()) return;
    e.preventDefault();
    call(k === 'y' || e.shiftKey ? 'redo' : 'undo', {}).catch((err) => toast(err.message, true));
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (panelOf) { const b = buttons[panelOf]; closePanel(); b?.focus({ preventScroll: true }); } else app.leave();
    return;
  }
  if (!app.L || document.activeElement !== scene) return;
  if (ARROWS[e.key]) { e.preventDefault(); view.nudge(...ARROWS[e.key]); } else if (e.key === '+' || e.key === '=') view.zoom(0.83); else if (e.key === '-') view.zoom(1.2); else if (e.key === '0') { view.fit(); keep(); }
});
document.addEventListener('pointerdown', (e) => { if (panelOf && !e.target.closest?.('#panel') && !buttons[panelOf]?.contains(e.target)) closePanel(); });

// --- 시작 ---

async function start() {
  tell('ready', { rendered: true, supports: ['show'] });
  // 답이 오지 않는 호스트에서도 그림은 보이도록 3초까지만 기다린다
  try { app.caps = (await within(call('capabilities', {}), 3000)) ?? {}; } catch { /* 답하지 못한 호스트다. 보기만 하는 화면으로 계속한다 */ }
  if (app.caps.viewState === true) { try { const r = await within(call('readViewState', {}), 1500); if (r?.ok && r.value?.v === 1) first = r.value; } catch { /* 맡긴 보기가 없는 것과 같다 */ } }
  view = makeView(app, byId('paper'));
  app.save = makeSave(app);
  app.talk = makeTalk(app, byId('talk'));
  drawTools();
  onEvent('change', () => void refresh());
  await refresh();
  const resize = once(() => { if (!app.circuit) return; view.resize(); app.placeMarks(); app.talk.update(); });
  new ResizeObserver(resize).observe(scene);
}
void start();
