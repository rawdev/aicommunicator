// 화면의 시작점. 보는 층, 2D 와 3D, 단위, 고른 것을 지니고, 다시 읽을 때마다 바뀐 평면을 그린다(draft_plugin_floorplan.md 5절).
// 작업의 값은 record 가 원본이고 화면은 고치지 않는다. 파일을 결과물로 적을 때(save.js)만 조작을 보낸다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { check, stairNotes } from '../src/check.ts';
import { STYLE, UNITS } from '../src/draw.ts';
import { core } from '../src/geometry.ts';
import { along, floorOf, kindIn, len, LISTS, reader, spot } from '../src/plan.ts';
import { nameOf } from '../src/say.ts';
import { byId, el, iconButton, keepFocus, once, press, toast } from './dom.js';
import { makeFlat } from './flat.js';
import { call, onEvent, tell, within } from './host.js';
import { makeLinks } from './links.js';
import { choose, clearOf, emptyPick, gather, keepPick, payloadOf } from './pick.js';
import { makeSave } from './save.js';
import { canSolid, makeSolid } from './solid.js';
import { makeTalk } from './talk.js';

/** 맡긴 보기에서 고른 것까지 되살리는 시간. 커서가 오가면 화면이 다시 열리므로 그때 이어지게 하려는 것이다. */
const KEEP_PICKS = 15 * 60 * 1000;
const SOON = 30;
const UNIT_NAMES = { m2: ['m²', 'square meters'], pyeong: ['m² / py', 'square meters and pyeong'], ft: ['ft²', 'feet'] };
const scene = byId('scene');

const app = { caps: {}, concept: null, base: null, house: null, reader: null, notices: [], floor: null, mode: '2d', units: 'm2', pick: emptyPick(), shown: null, fresh: new Set(), touched: new Set(), said: '', sent: null };
app.away = () => Boolean(app.concept?.editing && app.concept.instance && app.concept.editing.id !== app.concept.instance);
app.readOnly = () => app.caps.edit === false || app.away();
app.canShare = () => Boolean(app.caps.conceptSelection) && !app.readOnly();
app.whyNot = () => (app.away() ? 'You cannot send from here. Open this screen for work to send what you pick' : 'You cannot send yet, because the AI or another window is working. You can still look around');
app.focusScene = () => scene.focus({ preventScroll: true });
app.recordName = (id) => {
  const f = app.house && floorOf(app.house, id);
  if (!f) return 'this plan';
  if (f === id) return app.house.floors[f].floor.name;
  const r = reader(app.house.floors[f]);
  return nameOf(r, { type: kindIn(r.m, id), id });
};
/** 아래 버튼이 그림을 덮는 높이 */
app.foot = () => { const [a, b] = [scene.getBoundingClientRect(), byId('tools').getBoundingClientRect()]; return Math.max(0, a.bottom - b.top); };

let flat = null;
let solid = null;
let solidOff = '';       // 3D 를 쓸 수 없는 이유
const view = () => (app.mode === '3d' ? solid : flat);

// --- 알림과 링크의 표시 ---

let places = [];         // { node, at: 평면의 점, z: 3D 의 높이, name: 이름 옆에 둘 방 }
const middleOf = (m, id) => ({ room: () => core(app.reader.net(id)), wall: () => along(m.walls[id], len(m.walls[id]) / 2), opening: () => spot(m, m.openings[id]), item: () => [m.items[id].x, m.items[id].y] })[kindIn(m, id)]();

/** 느낌표와 링크 표시를 다시 만든다. 놓을 곳은 placeMarks 가 보는 곳에 맞춘다. */
app.drawMarks = () => {
  places = [];
  const corner = [];
  if (app.reader) {
    const { m } = app.reader;
    for (const [i, n] of app.notices.entries()) {
      const node = el('button', {
        type: 'button', class: 'mk', 'data-notice': i, 'data-keep': `note:${n.text}`, 'aria-label': n.text, 'aria-pressed': app.pick.note?.text === n.text ? 'true' : 'false',
        on: { click: () => pickNotice(n), pointerenter: () => tip(n, node), pointerleave: () => tip(null), focus: () => { if (node.matches(':focus-visible')) tip(n, node); }, blur: () => tip(null) },
      }, n.count > 1 ? String(n.count) : '!');
      places.push({ node, at: n.at, z: 110 });
    }
    for (const id of app.links.ids()) {
      const node = app.links.mark(id);
      if (!node) continue;
      const kind = kindIn(m, id);
      if (kind) places.push({ node, at: middleOf(m, id), z: solid?.heightFor(id) ?? 0, name: kind === 'room' ? id : null });
      else if (id === app.floor) corner.push(node);
    }
  }
  const over = byId('over');
  tip(null);
  keepFocus(over, () => over.replaceChildren(el('div', { id: 'corner' }, corner), ...places.map((p) => p.node)));
  app.placeMarks();
};
app.placeMarks = () => {
  const v = view();
  if (!v || !app.reader) return;
  const [w, h] = [scene.clientWidth, scene.clientHeight];
  const put = [];
  for (const p of places) {
    const at = (app.mode === '2d' && p.name && flat.besideName(p.name)) || v.toScreen(p.at, p.z);
    const q = at && clearOf(at, put);
    const off = !q || q[0] < 4 || q[1] < 4 || q[0] > w - 4 || q[1] > h - 4;
    p.node.style.visibility = off ? 'hidden' : '';
    if (off) continue;
    put.push(q);
    p.node.style.transform = `translate(${Math.round(q[0])}px, ${Math.round(q[1])}px) translate(-50%, -50%)`;
  }
};
/** 느낌표의 글을 그 옆에 보인다. */
function tip(n, node) {
  const t = byId('tip');
  t.hidden = !n;
  if (!n) return;
  t.textContent = n.text;
  const [a, b] = [scene.getBoundingClientRect(), node.getBoundingClientRect()];
  const under = b.bottom - a.top + 6;
  t.style.left = `${Math.max(6, Math.min(a.width - t.offsetWidth - 6, b.right - a.left + 8))}px`;
  t.style.top = `${under + t.offsetHeight > a.height ? b.top - a.top - t.offsetHeight - 6 : under}px`;
}
function pickNotice(n) {
  const { m } = app.reader;
  const items = n.ids.flatMap((id) => (kindIn(m, id) ? [{ type: kindIn(m, id), id }] : []));
  // 나가는 문이 없다는 알림처럼 가리키는 것이 없으면 그곳의 방을 고른다
  const room = items.length ? null : app.reader.roomAt(n.at);
  app.setPick({ items: room ? [{ type: 'room', id: room }] : items, note: { text: n.text, ids: n.ids } });
}

// --- 그리기 ---

function draw() {
  const none = !app.reader;
  byId('none').hidden = !none;
  byId('none').textContent = !none || !app.house ? '' : app.floor ? 'This floor has no rooms yet' : 'There is no plan yet. Tell the AI what place you want, such as a small house with two bedrooms';
  byId('flat').hidden = app.mode !== '2d';
  byId('solid').hidden = app.mode !== '3d';
  drawTools();
  // held 는 3D 가 쥐고 있는 모양의 수다. 다시 그려도 늘지 않는지 시험이 본다
  if (app.mode === '3d') { solid.resize(); solid.draw(); byId('solid').dataset.held = solid.info().geometries; } else flat.draw();
  app.drawMarks();
  app.talk.update();
  scene.dataset.drawn = String(Number(scene.dataset.drawn ?? 0) + 1);
}
function paint() { view()?.paint(); app.drawMarks(); app.talk.update(); }

let checked = new Map();  // 층의 글 -> 알림
/** 보고 있는 층의 계산과 알림. 사람의 컴퓨터에서는 시간 한도가 없어 모든 방의 통로를 본다. */
function readFloor() {
  const m = app.floor ? app.house.floors[app.floor] : null;
  app.reader = m && Object.keys(m.rooms).length ? reader(m) : null;
  app.notices = [];
  if (!app.reader) return;
  const upper = app.house.order.indexOf(app.floor) > 0;
  const key = `${upper} ${JSON.stringify(m)}`;
  let notes = checked.get(key);
  if (!notes) { notes = check(m, { upper }).notes; if (checked.size > 12) checked = new Map(); checked.set(key, notes); }
  app.notices = gather([...notes, ...stairNotes(app.house).filter((n) => n.floor === app.floor)]);
}
function setFloor(f) {
  if (f === app.floor) return;
  app.floor = f;
  app.touched.delete(f);
  app.fresh = new Set();
  app.pick = emptyPick();
  app.sent = null;
  readFloor();
  draw();
  notePick();
  keep(SOON);
}
function setMode(mode) {
  if (mode === app.mode) return;
  if (mode === '3d') {
    if (!solid && !solidOff) {
      if (!canSolid()) solidOff = 'This browser cannot show 3D, because WebGL is off or missing. The 2D plan has the same rooms and items';
      else { try { solid = makeSolid(app, byId('solid'), lost); solid.bring(first?.cam); } catch { solidOff = 'This browser could not start 3D. The 2D plan has the same rooms and items'; } }
    }
    if (solidOff) { drawTools(); toast(solidOff, true); return; }
  }
  app.mode = mode;
  draw();
  notePick();
  keep(SOON);
}
/** 그래픽 장치가 끊기면 평면으로 돌아온다. 3D 를 다시 누르면 새로 만든다. */
function lost() {
  solid = null;
  byId('solid').replaceChildren();
  if (app.mode !== '3d') return;
  app.mode = '2d';
  draw();
  toast('The 3D view stopped, so this is the 2D plan. Press 3D to try again', true);
}

// --- 고르기 ---

app.setPick = (pick) => { clearShown(); app.pick = pick; changed(); };
app.pickOne = (t, e) => app.setPick(choose(app.pick, t, e.shiftKey || e.ctrlKey || e.metaKey));
function changed() { app.sent = null; paint(); notePick(); keep(SOON); }
/** Esc: AI 가 보인 표시와 고른 것을 모두 지운다. */
app.leave = () => { clearShown(); if (app.pick.items.length) { app.pick = emptyPick(); changed(); } else if (app.reader) paint(); };

// --- 아래 버튼과 메뉴 ---

let menuOf = null;
function closeMenu() { if (!menuOf) return; menuOf.setAttribute('aria-expanded', 'false'); menuOf = null; byId('menu').hidden = true; }
function openSave(button) {
  const again = menuOf === button;
  closeMenu();
  if (again) return;
  menuOf = button;
  const menu = byId('menu');
  menu.setAttribute('aria-label', 'Save');
  menu.replaceChildren(...app.save.rows(closeMenu));
  menu.hidden = false;
  const [a, b] = [button.getBoundingClientRect(), document.body.getBoundingClientRect()];
  menu.style.left = `${Math.max(6, Math.min(a.left, b.width - menu.offsetWidth - 6))}px`;
  menu.style.bottom = `${b.height - a.top + 6}px`;
  button.setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not(:disabled), input')?.focus({ preventScroll: true });
}
const narrow = matchMedia('(max-width: 720px)');
let toolsKey = '';
function drawTools() {
  const order = app.house?.order ?? [];
  const name = (f) => app.house.floors[f].floor.name;
  const key = JSON.stringify([order.map(name), order, app.floor, app.mode, app.units, [...app.touched], narrow.matches, solidOff, Boolean(app.reader)]);
  if (key === toolsKey) return;
  toolsKey = key;
  closeMenu();
  byId('tools').classList.toggle('ready', Boolean(app.house));
  // 층이 많거나 화면이 좁으면 목록에서 고른다. 목록에서는 위층이 위에 나온다
  const list = order.length > (narrow.matches ? 1 : 4);
  let floors = null;
  if (order.length > 1 && list) {
    floors = el('select', { 'aria-label': 'Floor', title: 'Floor', 'data-keep': 'floor', on: { change: (e) => setFloor(e.target.value) } }, [...order].reverse().map((f) => el('option', { value: f, selected: f === app.floor }, `${name(f)}${app.touched.has(f) ? ' (changed)' : ''}`)));
  } else if (order.length > 1) {
    floors = el('div', { class: 'seg', role: 'group', 'aria-label': 'Floor' }, order.map((f) => el('button', {
      type: 'button', class: app.touched.has(f) ? 'touched' : '', 'data-floor': f, 'data-keep': `floor:${f}`, title: app.touched.has(f) ? `${name(f)}, changed` : name(f), 'aria-pressed': f === app.floor ? 'true' : 'false', on: { click: () => setFloor(f) },
    }, el('span', {}, name(f)))));
  }
  const modes = el('div', { class: 'seg', role: 'group', 'aria-label': 'View' }, [['2d', '2D', 'From above'], ['3d', '3D', solidOff || 'In 3D, without a roof']].map(([k, text, title]) => {
    const b = el('button', { type: 'button', 'data-mode': k, 'data-keep': `mode:${k}`, title, 'aria-disabled': k === '3d' && solidOff ? 'true' : null, on: { click: () => setMode(k) } }, text);
    press(b, app.mode === k);
    return b;
  }));
  const [unit, words] = UNIT_NAMES[app.units];
  const units = el('button', { type: 'button', class: 'units', 'data-tool': 'units', 'data-keep': 'units', title: `Sizes in ${words}. Press to change`, 'aria-label': `Sizes in ${words}. Press to change`, on: { click: () => { app.units = UNITS[(UNITS.indexOf(app.units) + 1) % UNITS.length]; draw(); keep(SOON); } } }, unit);
  const fit = iconButton('fit', 'Show all of it', () => { view()?.fit(); keep(); }, { 'data-tool': 'fit', 'data-keep': 'fit', disabled: !app.reader });
  const save = iconButton('export', 'Save', () => openSave(save), { 'data-tool': 'save', 'data-keep': 'save', 'aria-expanded': 'false' });
  keepFocus(byId('tools'), () => byId('tools').replaceChildren(...[floors, modes, units, fit, save].filter(Boolean)));
}

// --- AI 가 보인 것 ---

const seen = [];
function clearShown() { if (!app.shown) return; tell('show-clear', { id: app.shown.id }); app.shown = null; }
function placeShown() {
  if (!app.shown || app.shown.placed || !app.house) return;
  const id = app.shown.targets.find((x) => floorOf(app.house, x));
  if (!id) return;
  app.shown.placed = true;
  setFloor(floorOf(app.house, id));
  const m = app.reader?.m;
  const kind = m && kindIn(m, id);
  if (!kind) return;
  view().reveal(kind === 'room' ? app.reader.line(id) : kind === 'wall' ? [m.walls[id].a, m.walls[id].b] : [middleOf(m, id)], app.shown.zoom);
}
onEvent('show', (d) => { const s = showRead(d, seen); if (!s) return; app.shown = { ...s, placed: false }; placeShown(); if (app.reader) paint(); });
onEvent('show-clear', (d) => { if (showClears(d, app.shown)) { app.shown = null; if (app.reader) paint(); } });

// --- 보내기 ---

let pickSent = null;
/** 고른 것을 호스트에 알린다(AI 를 깨우지 않는다). 이미 보낸 것([Send])은 다시 알리지 않는다. */
function notePick() {
  if (!app.caps.conceptPick || app.readOnly() || !app.base) return;
  const p = app.pick.items.length && !app.sent ? payloadOf(app.floor, app.pick, app.mode) : null;
  const key = p && JSON.stringify(p);
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p && { base: app.base, ...p }).catch(() => {});
}
app.share = async () => {
  if (!app.pick.items.length || !app.canShare()) return;
  const { said, pick } = app;
  try {
    const res = await call('shareSelection', { base: app.base, role: 'change', said: said.trim(), ...payloadOf(app.floor, pick, app.mode) });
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
/** 움직이는 동안에는 멈출 때까지 기다린다. 한 번 누른 것은 곧바로 맡긴다. 커서가 옮겨지면 화면이 그 자리에서 다시 열려 기다리던 것을 잃기 때문이다 */
function keep(wait = 350) {
  if (app.caps.viewState !== true || !app.house) return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    const v = { v: 1, floor: app.floor, mode: app.mode, units: app.units, flat: flat.state(), cam: solid?.state() ?? first?.cam ?? null };
    const full = { ...v, at: Date.now(), pick: app.pick, said: app.said };
    call('saveViewState', { value: JSON.stringify(full).length < 12000 ? full : v }).catch(() => {});
  }, wait);
}
app.keep = keep;
/** 맡긴 보기를 되살린다. 3D 로 보고 있었으면 true 를 돌려준다. */
function bringBack(v) {
  if (app.house.order.includes(v.floor)) app.floor = v.floor;
  if (UNITS.includes(v.units)) app.units = v.units;
  readFloor();
  if (app.reader && v.floor === app.floor) {
    flat.bring(v.flat);
    if (Date.now() - v.at < KEEP_PICKS) {
      app.said = typeof v.said === 'string' ? v.said : '';
      if (Array.isArray(v.pick?.items)) app.pick = keepPick({ items: v.pick.items, note: v.pick.note ?? null }, app.reader.m, app.notices);
    }
  }
  return v.mode === '3d';
}

// --- 읽기 ---

/** 전과 후에서 바뀌거나 새로 생긴 것을 층마다. 층을 거의 다시 그렸으면 하나하나 칠하지 않는다. */
function changes(was, now) {
  const out = new Map();
  for (const f of now.order) {
    const [a, b] = [was.floors[f], now.floors[f]];
    const ids = [];
    let all = 0;
    for (const list of Object.values(LISTS)) for (const id in b[list]) { all += 1; if (JSON.stringify(a?.[list][id]) !== JSON.stringify(b[list][id])) ids.push(id); }
    if (ids.length || !a) out.set(f, ids.length > Math.max(12, all * 0.7) ? [] : ids);
  }
  return out;
}
function setBody(body) {
  const was = app.house;
  const before = app.floor;
  app.house = body.house;
  if (!app.house.order.includes(app.floor)) app.floor = app.house.order[0] ?? null;
  let three = false;
  if (!was && first) three = bringBack(first); else readFloor();
  app.fresh = new Set();
  if (was?.order.length) for (const [f, ids] of changes(was, app.house)) { if (f === app.floor) app.fresh = new Set(ids); else app.touched.add(f); }
  for (const f of [...app.touched]) if (!app.house.order.includes(f)) app.touched.delete(f);
  const pick = !was || app.floor === before ? keepPick(app.pick, app.reader?.m, app.notices) : emptyPick();
  if (pick !== app.pick) { app.pick = pick; app.sent = null; }
  draw();
  if (three) setMode('3d');
  if (app.fresh.size) { const now = app.fresh; setTimeout(() => { if (app.fresh === now) { app.fresh = new Set(); view()?.paint(); } }, 4200); }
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
      void app.links.read();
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
  if (e.isComposing || typing(e.target) || !app.house) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
    if (app.readOnly()) return;
    e.preventDefault();
    call(k === 'y' || e.shiftKey ? 'redo' : 'undo', {}).catch((err) => toast(err.message, true));
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (menuOf) { const b = menuOf; closeMenu(); b.focus({ preventScroll: true }); } else if (!app.links.close()) app.leave();
    return;
  }
  if (!app.reader || document.activeElement !== scene) return;
  if (ARROWS[e.key]) { e.preventDefault(); view().nudge(...ARROWS[e.key]); } else if (e.key === '+' || e.key === '=') view().zoom(0.83); else if (e.key === '-') view().zoom(1.2); else if (e.key === '0') view().fit();
});
document.addEventListener('pointerdown', (e) => { if (menuOf && !e.target.closest?.('#menu') && !menuOf.contains(e.target)) closeMenu(); });

// --- 시작 ---

async function start() {
  // 그림의 모양(STYLE)은 저장한 SVG 와 같은 글이다
  document.head.append(el('style', {}, STYLE));
  tell('ready', { rendered: true, supports: ['show'] });
  // 답이 오지 않는 호스트에서도 평면은 보이도록 3초까지만 기다린다
  try { app.caps = (await within(call('capabilities', {}), 3000)) ?? {}; } catch { /* 답하지 못한 호스트다. 보기만 하는 화면으로 계속한다 */ }
  if (app.caps.viewState === true) { try { const r = await within(call('readViewState', {}), 1500); if (r?.ok && r.value?.v === 1) first = r.value; } catch { /* 맡긴 보기가 없는 것과 같다 */ } }
  flat = makeFlat(app, byId('flat'));
  app.save = makeSave(app);
  app.links = makeLinks(app, byId('linked'));
  app.talk = makeTalk(app, byId('talk'));
  drawTools();
  onEvent('change', () => void refresh());
  await refresh();
  const resize = once(() => { if (!app.house) return; drawTools(); flat.resize(); solid?.resize(); app.placeMarks(); app.talk.update(); });
  new ResizeObserver(resize).observe(scene);
}
void start();
