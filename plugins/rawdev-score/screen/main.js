// 화면의 시작점. 사람이 보는 크기, 고른 것, 소리의 설정을 지니고, 다시 읽을 때마다 바뀐 악보를 그린다(draft_plugin_score.md 5절).
// 작업의 값은 record 가 원본이고 화면은 고치지 않는다. 파일을 결과물로 적을 때(save.js)만 조작을 보낸다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { byId, el, iconButton, keepFocus, once, press, relabel, toast } from './dom.js';
import { call, onEvent, tell, within } from './host.js';
import { makeLinks } from './links.js';
import { cellKey, choose, emptyPick, keepPick, payloadOf } from './pick.js';
import { makePlayer } from './play.js';
import { makeSave } from './save.js';
import { drawSheet, elementsOf, hitAt, notesIn } from './sheet.js';
import { makeTalk } from './talk.js';

const ZOOMS = [0.6, 0.7, 0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.8, 2.2];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];
/** 맡긴 보기에서 고른 것까지 되살리는 시간. 커서가 오가면 화면이 다시 열리므로 그때 이어지게 하려는 것이다. */
const KEEP_PICKS = 15 * 60 * 1000;
const scene = byId('scene');
const paper = byId('paper');

const app = { caps: {}, concept: null, base: null, doc: null, sheet: null, pick: emptyPick(), shown: null, said: '', sent: null, zoom: 1, speed: 1, off: new Set(), playing: false, preparing: false };
app.readOnly = () => app.caps.edit === false || Boolean(app.concept?.editing && app.concept.instance && app.concept.editing.id !== app.concept.instance);
app.canShare = () => Boolean(app.caps.conceptSelection) && !app.readOnly();
app.focusScene = () => scene.focus({ preventScroll: true });
app.voiceName = (id) => { const v = app.doc.voices.find((x) => x.id === id); return v?.name || `voice ${app.doc.voices.indexOf(v) + 1}`; };
app.recordName = (id) => { const n = app.doc.bars.findIndex((b) => b.id === id); return n >= 0 ? `bar ${n + 1}` : app.doc.voices.some((v) => v.id === id) ? app.voiceName(id) : 'this piece'; };

// --- 그리기 ---

let drawn = '';
/** 악보를 그린다. 자료와 크기가 그대로면 다시 그리지 않는다. */
function draw(force = false) {
  const room = scene.clientWidth;
  const key = JSON.stringify([app.doc.score, app.doc.voices, app.doc.bars, app.zoom, room]);
  if (!force && key === drawn) return;
  drawn = key;
  const top = scene.scrollTop;
  const none = !app.doc.bars.length;
  byId('none').hidden = !none;
  byId('none').textContent = none ? 'There is no music yet. Tell the AI what you want to hear.' : '';
  if (none) {
    byId('sheet').replaceChildren();
    for (const n of [byId('sheet'), paper]) Object.assign(n.style, { width: 'auto', height: '0' });
    app.sheet = { bars: [], voices: [], cells: new Map(), notes: [], boxes: [] };
  } else app.sheet = drawSheet(app.doc, app.zoom, room);
  byCell = new Map();
  for (const n of app.sheet.notes) { const k = cellKey(n.bar, n.voice); if (!byCell.has(k)) byCell.set(k, []); byCell.get(k).push(n); }
  app.player.relight();
  scene.scrollTop = top;
  paint();
}
let byCell = new Map();
app.noteAt = (bar, voice, from) => byCell.get(cellKey(bar, voice))?.find((n) => n.from === from) ?? null;
app.noteIndex = (bar, voice, from) => app.noteAt(bar, voice, from)?.i ?? -1;

const boxStyle = (b, more = 0) => ({ left: `${b.x0}px`, top: `${b.y0 - more}px`, width: `${b.x1 - b.x0}px`, height: `${b.y1 - b.y0 + more * 2}px` });
const boxesOf = (bar, voice = null) => app.sheet.boxes.filter((b) => b.bar === bar && (voice === null || b.voice === voice));

/** 마디 번호와 링크 표시. 첫 보표 위에 둔다. 줄의 첫 마디는 맨 왼쪽에 두어 빠르기 글을 가리지 않게 한다. */
app.drawOver = () => {
  if (!app.sheet) return;
  const out = [];
  const lines = new Map();
  for (const b of app.sheet.boxes) { const at = lines.get(b.line) ?? { top: Infinity, bars: new Map() }; lines.set(b.line, at); at.top = Math.min(at.top, b.y0); const old = at.bars.get(b.bar); if (!old || b.x0 < old.x0) at.bars.set(b.bar, b); }
  const picked = new Set(app.pick.items.map((x) => x.bar));
  for (const [line, { top, bars }] of lines) {
    let first = true;
    for (const [bar, b] of bars) {
      const n = app.sheet.bars.indexOf(bar) + 1;
      // 첫째와 둘째 마침의 숫자를 가리지 않게 그 옆으로 민다
      const x = first ? 2 : b.x0 + (app.doc.bars[n - 1].ending ? 22 * app.zoom : 0);
      const style = { left: `${x}px`, top: `${Math.max(0, top - 30)}px` };
      out.push(el('button', { type: 'button', class: 'num', style, 'data-bar': bar, 'data-keep': `bar:${bar}`, 'aria-pressed': picked.has(bar) ? 'true' : 'false', 'aria-label': `Pick bar ${n} in all voices`, title: `Pick bar ${n} in all voices`, on: { click: (e) => pickItems(app.sheet.voices.map((voice) => ({ bar, voice, i: null })), howOf(e)) } }, String(n)));
      out.push(app.links.mark(bar, { left: `${x + 14 + String(n).length * 7}px`, top: style.top }));
      first = false;
    }
    if (line !== [...lines.keys()][0]) continue;
    for (const v of app.sheet.voices) { const b = app.sheet.boxes.find((x) => x.line === line && x.voice === v); if (b) out.push(app.links.mark(v, { left: '2px', top: `${b.y1 + 4}px` })); }
  }
  if (app.sheet.bars.length) out.push(app.links.mark(app.doc.score.id, { left: '2px', top: '4px' }));
  keepFocus(byId('over'), () => byId('over').replaceChildren(...out.filter(Boolean), ...byId('over').querySelectorAll('#band')));
};

let fresh = [];       // 방금 바뀐 칸
/** 고른 것, AI 가 보인 것, 방금 바뀐 것의 표시. */
function paint() {
  for (const n of byId('sheet').querySelectorAll('.sel')) n.classList.remove('sel');
  const marks = [];
  const mark = (b, kind) => marks.push(el('div', { class: `cell ${kind}`, style: boxStyle(b, 12) }));
  for (const [bar, voice] of fresh) for (const b of boxesOf(bar, voice)) mark(b, 'new');
  for (const x of app.pick.items) {
    const notes = byCell.get(cellKey(x.bar, x.voice)) ?? [];
    if (x.i === null) { for (const b of boxesOf(x.bar, x.voice)) mark(b, 'sel'); for (const n of notes) for (const e of n.els) e.classList.add('sel'); } else if (notes[x.i]) for (const e of elementsOf(notes[x.i], x)) e.classList.add('sel');
  }
  for (const id of app.shown?.targets ?? []) for (const b of app.sheet.boxes.filter((x) => x.bar === id || x.voice === id)) mark(b, 'ai');
  byId('marks').replaceChildren(...marks);
  app.drawOver();
  app.talk.update();
  app.updateTools();
}
/** 그 네모가 보이게 민다. */
app.reveal = (b) => {
  const [top, high] = [scene.scrollTop, scene.clientHeight];
  if (b.y0 < top + 10 || b.y1 > top + high - 10) scene.scrollTo({ top: Math.max(0, b.y0 - high * 0.25) });
  if (b.x0 < scene.scrollLeft || b.x1 > scene.scrollLeft + scene.clientWidth) scene.scrollTo({ left: Math.max(0, b.x0 - 60) });
};

// --- 고르기 ---

const howOf = (e) => (e.ctrlKey || e.metaKey ? 'add' : e.shiftKey ? 'span' : 'one');
function pickItems(items, how) {
  clearShown();
  app.pick = choose(app.sheet, app.pick, items, how);
  changed();
}
function changed() { app.sent = null; paint(); notePick(); keep(); }
/** Esc: AI 가 보인 표시와 고른 것을 모두 지운다. */
app.leave = () => { clearShown(); if (app.pick.items.length) { app.pick = emptyPick(); changed(); } else paint(); };

let press0 = null;
const place = (e) => { const r = paper.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
paper.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !app.sheet || e.target.closest('button')) return;
  app.focusScene();
  press0 = { at: place(e), id: e.pointerId, band: null };
  if (e.pointerType === 'mouse') { paper.setPointerCapture(e.pointerId); e.preventDefault(); }
});
paper.addEventListener('pointermove', (e) => {
  if (!press0 || e.pointerId !== press0.id || e.pointerType !== 'mouse') return;
  const [x, y] = place(e);
  const [a, b] = press0.at;
  if (!press0.band && Math.hypot(x - a, y - b) < 5) return;
  if (!press0.band) { press0.band = el('div', { id: 'band' }); byId('over').append(press0.band); }
  press0.box = { x0: Math.min(a, x), y0: Math.min(b, y), x1: Math.max(a, x), y1: Math.max(b, y) };
  Object.assign(press0.band.style, boxStyle(press0.box));
});
paper.addEventListener('pointerup', (e) => {
  if (!press0 || e.pointerId !== press0.id) return;
  const { band, box } = press0;
  const [x, y] = press0.at;
  press0 = null;
  band?.remove();
  if (band) { pickItems(notesIn(app.sheet, box), howOf(e) === 'one' ? 'one' : 'add'); return; }
  const hit = hitAt(app.sheet, x, y);
  pickItems(hit ? [hit] : [], howOf(e));
});
paper.addEventListener('pointercancel', () => { press0?.band?.remove(); press0 = null; });

// --- 아이콘과 메뉴 ---

const tools = {};
let menuOf = null;
function closeMenu() { if (!menuOf) return; tools[menuOf].setAttribute('aria-expanded', 'false'); menuOf = null; byId('menu').hidden = true; }
function openMenu(which, label, rows) {
  const again = menuOf === which;
  closeMenu();
  if (again) return;
  menuOf = which;
  const menu = byId('menu');
  menu.setAttribute('aria-label', label);
  menu.replaceChildren(...rows);
  menu.hidden = false;
  tools[which].setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not(:disabled), input')?.focus({ preventScroll: true });
}
const toggleAll = () => { if (app.playing || app.preparing) app.player.stop(); else void app.player.play({ items: app.pick.items }); };
function zoomBy(step) {
  const at = ZOOMS.reduce((best, z, i) => (Math.abs(z - app.zoom) < Math.abs(ZOOMS[best] - app.zoom) ? i : best), 0);
  app.zoom = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + step))];
  draw();
  keep();
}
function buildTools() {
  tools.play = iconButton('play', 'Play', toggleAll);
  tools.onward = iconButton('onward', 'Play from the picked bar to the end', () => void app.player.play({ from: app.sheet.bars.find((b) => app.pick.items.some((x) => x.bar === b)) }));
  tools.speed = el('select', { 'aria-label': 'Speed', title: 'Speed', on: { change: (e) => { app.speed = Number(e.target.value); app.player.stop(); keep(); } } }, SPEEDS.map((s) => el('option', { value: String(s) }, `${Math.round(s * 100)}%`)));
  tools.voices = iconButton('voices', 'Voices you hear', () => openMenu('voices', 'Voices you hear', app.doc.voices.map((v) => el('label', {}, el('input', { type: 'checkbox', checked: !app.off.has(v.id), 'data-voice': v.id, on: { change: (e) => { if (e.target.checked) app.off.delete(v.id); else app.off.add(v.id); app.player.stop(); keep(); } } }), app.voiceName(v.id)))));
  tools.out = iconButton('out', 'Smaller', () => zoomBy(-1));
  tools.in = iconButton('in', 'Larger', () => zoomBy(1));
  tools.save = iconButton('export', 'Save', () => openMenu('save', 'Save', app.save.rows(closeMenu)));
  for (const [k, b] of Object.entries(tools)) b.dataset.tool = k;
  for (const k of ['voices', 'save']) tools[k].setAttribute('aria-expanded', 'false');
  byId('tools').replaceChildren(...Object.values(tools));
}
let icon0 = '';
app.updateTools = () => {
  const on = app.playing || app.preparing;
  const has = Boolean(app.sheet?.bars.length);
  if (icon0 !== String(on)) { icon0 = String(on); tools.play.replaceChildren(...iconButton(on ? 'stop' : 'play', '', () => {}).childNodes); }
  relabel(tools.play, on ? 'Stop' : app.pick.items.length ? 'Play what you picked' : 'Play');
  press(tools.play, on);
  tools.play.disabled = !has;
  tools.onward.disabled = !has || !app.pick.items.length;
  tools.voices.hidden = !app.doc || app.doc.voices.length < 2;
  tools.speed.value = String(app.speed);
  tools.out.disabled = app.zoom <= ZOOMS[0];
  tools.in.disabled = app.zoom >= ZOOMS[ZOOMS.length - 1];
};

// --- AI 가 보인 것 ---

const seen = [];
function clearShown() { if (!app.shown) return; tell('show-clear', { id: app.shown.id }); app.shown = null; }
function placeShown() {
  if (!app.shown || app.shown.placed || !app.sheet) return;
  const b = app.sheet.boxes.find((x) => app.shown.targets.includes(x.bar)) ?? app.sheet.boxes.find((x) => app.shown.targets.includes(x.voice));
  if (!b) return;
  app.shown.placed = true;
  app.reveal(b);
}
onEvent('show', (d) => { const s = showRead(d, seen); if (!s) return; app.shown = { ...s, placed: false }; placeShown(); if (app.sheet) paint(); });
onEvent('show-clear', (d) => { if (showClears(d, app.shown)) { app.shown = null; if (app.sheet) paint(); } });

// --- 보내기 ---

let pickSent = null;
/** 고른 것을 호스트에 알린다(AI 를 깨우지 않는다). 이미 보낸 것([Send])은 다시 알리지 않는다. */
function notePick() {
  if (!app.caps.conceptPick || app.readOnly() || !app.base || !app.sheet) return;
  const p = app.pick.items.length && !app.sent ? payloadOf(app.sheet, app.pick) : null;
  const key = p && JSON.stringify(p);
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p && { base: app.base, ...p }).catch(() => {});
}
app.share = async () => {
  if (!app.pick.items.length || !app.canShare()) return;
  const { said, pick } = app;
  try {
    const res = await call('shareSelection', { base: app.base, role: 'change', said: said.trim(), ...payloadOf(app.sheet, pick) });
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
function keep() {
  if (app.caps.viewState !== true || !app.sheet) return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    const view = { v: 1, zoom: app.zoom, speed: app.speed, off: [...app.off], top: Math.round(scene.scrollTop) };
    const full = { ...view, at: Date.now(), pick: app.pick, said: app.said };
    call('saveViewState', { value: JSON.stringify(full).length < 12000 ? full : view }).catch(() => {});
  }, 350);
}
app.keep = keep;
scene.addEventListener('scroll', keep, { passive: true });
let first = null;
function bringBack(v) {
  if (ZOOMS.includes(v.zoom)) app.zoom = v.zoom;
  if (SPEEDS.includes(v.speed)) app.speed = v.speed;
  app.off = new Set((Array.isArray(v.off) ? v.off : []).filter((id) => app.doc.voices.some((x) => x.id === id)));
  if (Date.now() - v.at < KEEP_PICKS && Array.isArray(v.pick?.items)) {
    app.said = typeof v.said === 'string' ? v.said : '';
    return () => { const items = v.pick.items.filter((x) => { const c = app.sheet.cells.get(cellKey(x.bar, x.voice)); return c && (x.i === null || c.notes[x.i]); }); app.pick = { items, anchor: items.length === v.pick.items.length ? v.pick.anchor : null }; paint(); };
  }
  return () => {};
}

// --- 읽기 ---

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function setBody(body) {
  const { doc: old, sheet: before } = app;
  app.doc = { score: { ...body.score, id: body.scoreId }, voices: body.voices, bars: body.bars };
  for (const id of [...app.off]) if (!app.doc.voices.some((v) => v.id === id)) app.off.delete(id);
  fresh = [];
  if (old && before) {
    const was = new Map(old.bars.map((b) => [b.id, b]));
    for (const b of body.bars) for (const v of body.voices) { const part = (x) => x?.parts.find((p) => p.voice === v.id); if (!same(part(was.get(b.id)), part(b)) || !was.has(b.id)) fresh.push([b.id, v.id]); }
    if (!same([old.score, old.voices, old.bars.map(({ n, ...b }) => b)], [app.doc.score, app.doc.voices, body.bars.map(({ n, ...b }) => b)])) app.player.stop();
    // 곡을 통째로 바꾼 때는 칠하지 않는다
    if (fresh.length > body.bars.length * body.voices.length * 0.8) fresh = [];
  }
  const back = !old && first ? bringBack(first) : null;
  const pick = app.pick;
  if (before) app.pick = emptyPick();
  draw();
  if (before) { app.pick = keepPick(before, app.sheet, pick); if (app.pick !== pick) app.sent = null; paint(); }
  if (back) { back(); requestAnimationFrame(() => { scene.scrollTop = Number(first.top) || 0; }); }
  if (fresh.length) { const list = fresh; setTimeout(() => { if (fresh === list) { fresh = []; paint(); } }, 4200); }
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
window.addEventListener('keydown', (e) => {
  if (e.isComposing || typing(e.target) || !app.sheet) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
    if (app.readOnly()) return;
    e.preventDefault();
    call(k === 'y' || e.shiftKey ? 'redo' : 'undo', {}).catch((err) => toast(err.message, true));
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (menuOf) { const b = tools[menuOf]; closeMenu(); b.focus({ preventScroll: true }); } else if (!app.links.close()) app.leave();
  } else if (e.key === ' ' && !e.target.closest?.('button, input')) { e.preventDefault(); if (app.sheet.bars.length) toggleAll(); }
});
// 마우스로 버튼을 누른 뒤에는 초점을 악보로 돌려 Space 가 듣기에 쓰이게 한다. 키보드로 누른 것(detail 0)은 그대로 둔다
document.addEventListener('click', (e) => { if (e.detail > 0 && e.target.closest?.('button') && !menuOf) app.focusScene(); });
document.addEventListener('pointerdown', (e) => { if (menuOf && !e.target.closest?.('#menu, #tools')) closeMenu(); });

// --- 시작 ---

async function start() {
  tell('ready', { rendered: true, supports: ['show'] });
  // 답이 오지 않는 호스트에서도 악보는 보이도록 3초까지만 기다린다
  try { app.caps = (await within(call('capabilities', {}), 3000)) ?? {}; } catch { /* 답하지 못한 호스트다. 보기만 하는 화면으로 계속한다 */ }
  if (app.caps.viewState === true) { try { const r = await within(call('readViewState', {}), 1500); if (r?.ok && r.value?.v === 1) first = r.value; } catch { /* 맡긴 보기가 없는 것과 같다 */ } }
  app.player = makePlayer(app);
  app.save = makeSave(app);
  app.links = makeLinks(app, byId('linked'));
  app.talk = makeTalk(app, byId('talk'));
  buildTools();
  onEvent('change', () => void refresh());
  await refresh();
  const resize = once(() => { if (app.doc) draw(); });
  new ResizeObserver(resize).observe(scene);
}
void start();
