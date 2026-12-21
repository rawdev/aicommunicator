// 화면의 시작점. 사람이 보는 것(무엇을, 어느 순간을, 어느 시점에서)과 고른 것을 지니고, 다시 읽을 때마다 바뀐 것만 고쳐 그린다
// (docs/ko/history/draft_plugin_3d.md 7절). 작업의 원본은 record 다. 화면은 가져오기와 내보내기에서 조작을 보낸다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { TD } from '../src/draw.js';
import { makeBar } from './bar.js';
import { boxesOf } from './boxes.js';
import { byId, el, iconButton, once, press, relabel, toast } from './dom.js';
import { makeExports } from './export.js';
import { watchHands } from './hand.js';
import { call, onEvent, tell, within } from './host.js';
import { previewProps } from './import-glb.js';
import { decodeLinkedGlb, disposeLinkedGlb, fromGlbBase64, glbBase64, linkedFiles, linkedGlbBounds } from './linked-glb.js';
import { makeLinks } from './links.js';
import { makeList, propOrder } from './list.js';
import { fitFrame, fitPoints, homeCamera, lensFor, placeOn, presetOf, rayAt, seenCamera } from './look.js';
import { movieConfig } from './movie.js';
import { makeOver } from './over.js';
import { behind, emptyPick, hitsAt, jointNear, keepPick, newPlaces, payloadOf, pickOne, pointsOf, samePick } from './pick.js';
import { makeReferences } from './references.js';
import { canDraw, Stage } from './stage.js';
import { makeStrip } from './strip.js';
import { makeTalk } from './talk.js';
import { isTextOnly } from './thumb.js';
import { advance, emptyKeys, fpsOf, keepKeys, keysToSend, lengthOf, ownKeys, step, whenOf } from './time.js';

const PRESETS = [['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['iso', 'Iso']];
/** 한 번에 읽는 모양의 수(read_concept 의 targets 한도). */
const MESHES = 20;
/** 한 번에 읽는 삼각형 수. 답 하나는 8MB 까지다. 모양 하나가 이보다 크면 혼자 읽는다. */
const MESH_TRIANGLES = 60000;
/** 모양 파일을 함께 읽는 수. 호스트가 하나씩 코어에서 받아 온다. */
const FILES_AT_ONCE = 6;
/** 맡긴 보기에서 고른 것까지 되살리는 시간. 커서가 오가면 화면이 다시 열리므로 그때 이어지게 하려는 것이다. */
const KEEP_PICKS = 15 * 60 * 1000;
const noTime = () => ({ range: null, keys: emptyKeys(), moment: false, cut: false });

const app = {
  caps: {}, concept: null, body: null, ix: null, base: null, stage: null, lost: false, why: '', movie: null,
  watch: null, now: 0, playing: false, through: false, playingAll: false, repeat: false, playbackStart: null, world: null,
  free: false, camera: null, joints: false, side: false,
  pick: emptyPick(), point: null, time: noTime(), hover: null, shown: null,
  said: '', sent: null, dragging: false, size: { w: 1, h: 1, ratio: 1 },
};
let meshes = new Map();   // meshKey -> 모양의 점(묶인 글)
let places = newPlaces();
let touched = false;      // 사람이 볼 것을 한 번이라도 골랐는지
const scene = byId('scene');
const over = makeOver(app, byId('over'), byId('tag'));

app.readOnly = () => app.caps.edit === false || Boolean(app.concept?.editing && app.concept.instance && app.concept.editing.id !== app.concept.instance);
app.canShare = () => Boolean(app.caps.conceptSelection) && !app.readOnly();
app.hasPick = () => app.pick.items.length > 0 || app.time.range !== null || app.time.keys.list.length > 0 || app.time.moment || app.time.cut;
app.numberOf = (id) => [...app.ix.shots.keys()].indexOf(id) + 1;
app.focusScene = () => scene.focus({ preventScroll: true });

// --- 그리기 ---

/** 컷을 그 컷의 카메라로 보고 있는지. */
const cutView = () => Boolean(app.watch?.shot) && !app.free;
/** 장면 대신 글을 보이는 컷인지. */
app.onlyWords = () => cutView() && isTextOnly(app.ix.shots.get(app.watch.shot));
/** 지금 보는 카메라와 그 틀. */
const viewNow = () => {
  const frame = fitFrame(app.size.w, app.size.h);
  if (cutView()) return { camera: app.world.camera, frame };
  app.home ??= homeCamera(app.ix, app.world);
  return { camera: app.camera ?? app.home, frame };
};

function draw() {
  const { ix } = app;
  if (!ix) return;
  app.world = TD.worldAt(ix, whenOf(app.watch, app.now));
  const shot = app.watch?.shot ? ix.shots.get(app.watch.shot) : null;
  const empty = ix.characters.size === 0 && ix.props.size === 0;
  const on = app.stage && !app.lost;
  drawCard(!on ? app.why : '', shot, empty, on);
  if (!on || !byId('card').hidden) { over.clear(); return; }
  const { camera, frame } = viewNow();
  app.stage.setWorld(app.world);
  app.stage.setMarks({ picked: app.pick.items, hover: app.hover ? [app.hover] : [], shown: app.shown?.targets ?? [] });
  app.stage.render(camera, frame);
  over.draw(camera, frame, cutView(), Boolean(app.watch?.shot));
}
const redraw = once(draw);
app.redraw = redraw;

/** 장면 대신 보이는 글: WebGL 이 없을 때, 아직 아무것도 없을 때, 글만 있는 컷. */
function drawCard(why, shot, empty, on) {
  const card = byId('card');
  const text = !on || empty || app.onlyWords();
  card.hidden = !text;
  if (!text) return;
  const name = shot ? `Cut ${app.numberOf(shot.id)}, ${shot.name || shot.id}` : '';
  const words = shot ? shot.action || 'No description yet' : empty ? 'Nothing is in the scene yet. Tell the AI what you want to see.' : '';
  const note = why || (shot && on ? 'This cut has only words so far. Ask the AI to draft it.' : '');
  const key = JSON.stringify([name, words, note]);
  if (card.dataset.key === key) return;
  card.dataset.key = key;
  card.replaceChildren(...[name && el('b', {}, name), words && el('p', {}, words), note && el('p', { class: 'why' }, note)].filter(Boolean));
}

/** 고른 것, 보는 것, 순간이 바뀐 뒤 화면의 모든 곳을 맞춘다. 목록과 띠는 달라진 곳만 다시 만든다. */
function update() {
  if (!app.ix) return;
  app.world = TD.worldAt(app.ix, whenOf(app.watch, app.now));
  app.bar.update();
  app.strip.mark();
  app.list.update();
  app.talk.update();
  updateTools();
  redraw();
}
app.update = update;

// --- 보는 것과 순간 ---

function setWatch(watch, now = 0) {
  app.watch = watch;
  app.now = now;
  app.time = noTime();
  app.home = null;
}
/** 자유 시점으로 바꾼다. 컷의 카메라로 보던 중이면 같은 곳에서 이어 간다. */
function goFree() {
  if (app.free || !app.watch?.shot) { app.free = true; return; }
  app.camera = { ...app.world.camera };
  app.free = true;
}
app.openShot = (id, keep) => {
  touched = true;
  app.playingAll = false;
  app.setPlaying(false);
  clearShown();
  if (!keep) { app.pick = emptyPick(); app.point = null; }
  setWatch({ shot: id });
  app.free = false;
  app.time.cut = true;
  changed();
};
app.openWatch = (watch) => {
  touched = true;
  app.playingAll = false;
  app.setPlaying(false);
  clearShown();
  goFree();
  setWatch(watch);
  app.time.cut = true;
  changed();
};
app.setNow = (t) => { app.now = t; app.world = TD.worldAt(app.ix, whenOf(app.watch, t)); app.bar.tick(); app.talk.update(); redraw(); };

let last = 0;
let playbackFrame = 0;
app.setPlaying = (on) => {
  if (on === app.playing || (on && !(lengthOf(app.ix, app.watch) > 0))) return;
  // 끝에서 다시 누르면 처음부터다
  if (on && app.watch.shot && app.now >= lengthOf(app.ix, app.watch) - 1e-3) app.now = 0;
  if (on && !app.playingAll) app.playbackStart = app.watch.shot ?? null;
  app.playing = on;
  app.hover = null;
  last = 0;
  app.bar.tick();
  app.talk.update();
  if (on) playbackFrame = requestAnimationFrame(play);
  else {
    cancelAnimationFrame(playbackFrame);
    app.strip.schedule(); notePick(); keep();
  }
};
app.playAll = () => {
  const shots = app.ix?.shots;
  const selected = app.watch?.shot;
  const start = shots?.has(selected) ? selected : shots?.keys().next().value;
  if (!start) return;
  app.openShot(start, true);
  app.playingAll = true;
  app.playbackStart = start;
  app.strip.reveal(start);
  app.setPlaying(true);
};
/** 사람이 누르는 재생과 멈춤. 멈추면 그 컷과 순간을 고른 것이 된다: 이어 보다가 멈춘 곳에 대해 바로 말할 수 있다. */
app.togglePlay = () => {
  const was = app.playing;
  app.setPlaying(!was);
  if (was && app.watch) { app.time.cut = true; changed(); }
};
function play(at) {
  if (!app.playing) return;
  const dt = last ? Math.min(0.25, (at - last) / 1000) : 0;
  last = at;
  const next = advance(app.ix, app.watch, app.now, dt, app.playingAll || app.through);
  if (next.watch.shot !== app.watch.shot) { setWatch(next.watch, next.now); update(); app.strip.reveal(next.watch.shot); } else app.now = next.now;
  if (!next.playing) {
    if (app.repeat && app.ix.shots.has(app.playbackStart)) {
      setWatch({ shot: app.playbackStart });
      update();
      app.strip.reveal(app.playbackStart);
    } else { app.playingAll = false; app.setPlaying(false); app.setNow(app.now); return; }
  }
  draw();
  app.bar.tick();
  app.talk.update();
  playbackFrame = requestAnimationFrame(play);
}

// --- 고르기 ---

/** 고른 것이 바뀐 뒤: 보낸 표시를 지우고 화면을 맞추고 호스트에 알린다. */
function changed() { app.sent = null; update(); notePick(); keep(); }

app.clickItem = (item, how, at) => {
  clearShown();
  // 고른 키는 남는다. 줄이 바뀌기 전에 누구의 키인지 적어 둔다
  app.time.keys = { ...app.time.keys, list: ownKeys(app.ix, app.watch, app.pick.items, app.time.keys.list) };
  app.pick = pickOne(app.ix, app.pick, item, how, propOrder(app.ix).map((x) => x.prop.id));
  const there = app.pick.items.some((x) => samePick(x, item));
  app.point = there && at ? { ...(item.prop !== undefined ? { prop: item.prop } : { character: item.character, joint: item.joint }), at } : null;
  changed();
};
function clearPick() {
  if (!app.hasPick()) return;
  app.pick = emptyPick();
  app.point = null;
  app.time = noTime();
  changed();
}
app.pickTime = ({ range = null, keys = emptyKeys(), now }) => {
  touched = true;
  clearShown();
  app.now = now;
  app.time = { range, keys, moment: !range && !keys.list.length, cut: app.time.cut };
  changed();
};

/** 누른 점이나 가리킨 점에 있는 것들. 관절 표시를 켰으면 표시가 몸보다 먼저다. */
function thingsAt([x, y]) {
  if (!app.ix || !app.world || !app.stage || app.lost || !byId('card').hidden) return [];
  const { camera, frame } = viewNow();
  const hits = hitsAt(app.ix, app.world, places, rayAt(camera, frame, x, y));
  if (!app.joints) return hits;
  const lens = lensFor(camera, frame);
  const near = jointNear(app.ix, app.world, (p) => placeOn(lens, frame, p), x, y);
  return near ? [near, ...hits.filter((h) => !samePick(h.item, near.item))] : hits;
}
app.clickAt = (x, y, how) => {
  const hits = thingsAt([x, y]);
  const h = how === 'behind' ? behind(hits, app.pick.base ?? app.pick.items[app.pick.items.length - 1] ?? null) : hits[0];
  // Ctrl 이나 Shift 를 누른 채 빈 곳을 누른 것은 잘못 누른 것으로 보고 그대로 둔다
  if (!h) { if (how === 'one') { clearShown(); clearPick(); } return; }
  app.clickItem(h.item, how === 'behind' ? 'one' : how, h.at);
  if (app.side) app.list.reveal(h.item.prop ?? h.item.character, h.item.joint ?? null);
};
app.setHover = (item) => { if (samePick(app.hover, item) || (!item && !app.hover)) return; app.hover = item; redraw(); };
let hoverWant = null;
const hoverNow = once(() => {
  if (app.playing || app.dragging || !hoverWant) { app.setHover(null); return; }
  const hits = thingsAt(hoverWant.at);
  const h = hoverWant.alt ? behind(hits, app.pick.base) : hits[0];
  app.setHover(h?.item ?? null);
  byId('over').style.cursor = h ? 'pointer' : 'default';
});
app.hoverAt = (at, alt) => { hoverWant = at && { at, alt }; hoverNow(); };

// --- 시점 ---

app.startDrag = () => { app.dragging = true; app.setHover(null); touched = true; app.talk.update(); };
app.endDrag = () => {
  app.dragging = false;
  app.talk.update();
  redraw();
  noteLater();
  keep();
  if (waitingRead) { waitingRead = false; void refresh(); }
};
/** 손으로 시점을 바꾼다. 컷의 카메라로 보고 있었으면 자유 시점으로 바뀐다. */
app.look = (fn) => {
  if (!app.ix || !app.world || !app.stage || (!byId('card').hidden && !cutView())) return;
  const { camera, frame } = viewNow();
  goFree();
  app.camera = fn(camera, frame);
  updateTools();
  redraw();
  if (!app.dragging) { noteLater(); keep(); }
};
function setCamera(camera) { touched = true; app.free = true; app.camera = camera; updateTools(); redraw(); noteLater(); keep(); }
function fitPicked() {
  const { camera } = viewNow();
  const points = app.pick.items.flatMap((x) => pointsOf(app.ix, app.world, places, x));
  if (points.length) setCamera(fitPoints(camera, points));
}

// --- 오른쪽 위의 아이콘과 메뉴 ---

const tools = {};
let menuOf = null;
let importing = false;
const previewFile = byId('preview-glb');
const linkedFile = byId('linked-glb');
const linkedGlb = new Map();
const linkedTarget = () => app.pick.items.length === 1 && app.ix?.props.get(app.pick.items[0].prop)?.shape !== 'group' ? app.pick.items[0].prop : null;
linkedFile.addEventListener('change', async () => {
  const files = [...linkedFile.files];
  linkedFile.value = '';
  const id = linkedTarget();
  if (!files.length || !id || importing || !app.base || app.readOnly()) return;
  importing = true;
  updateTools();
  try {
    if (files.length > 16) throw new Error('Select up to 16 GLB files.');
    toast('Reading linked GLB files…');
    for (const file of files) {
      if (!/\.glb$/i.test(file.name) || file.size > app.caps.files.maxBytes) throw new Error(`${file.name} must be a GLB within the work file limit.`);
      disposeLinkedGlb(await decodeLinkedGlb(await file.arrayBuffer()));
    }
    const links = [];
    for (const file of files) {
      const got = await call('addFile', { name: file.name, data: file });
      if (!got?.ok) throw new Error(got?.summary ?? 'The GLB file could not be added to the work.');
      if (!links.some((link) => link.file === got.file.id)) links.push({ file: got.file.id });
    }
    await app.refresh();
    const result = await call('applyOperation', { base: app.base, steps: [{ op: 'prop.glb', input: { id, files: links } }] });
    if (!result?.ok) throw new Error(result?.summary ?? result?.error ?? 'The GLB files could not be linked.');
    await app.refresh();
    toast(result.summary ?? 'Linked GLB files to the prop.');
  } catch (err) {
    toast(`Could not link GLB files. ${err.message}`, true);
  } finally {
    importing = false;
    updateTools();
  }
});
previewFile.addEventListener('change', async () => {
  const file = previewFile.files[0];
  previewFile.value = '';
  if (!file || importing || !app.base || app.readOnly()) return;
  importing = true;
  updateTools();
  toast('Reading Preview GLB…');
  const base = app.base;
  try {
    const objects = previewProps(await file.arrayBuffer());
    const result = await call('applyOperation', { base, steps: [{ op: 'scene.import', input: { objects } }] });
    if (!result?.ok) throw new Error(result?.summary ?? result?.error ?? 'The storyboard did not accept the file.');
    await app.refresh();
    toast(result.summary ?? `Imported ${objects.length} props.`);
  } catch (err) {
    toast(`Could not import GLB. ${err.message}`, true);
  } finally {
    importing = false;
    updateTools();
  }
});
app.closeMenu = () => {
  if (!menuOf) return;
  tools[menuOf].setAttribute('aria-expanded', 'false');
  menuOf = null;
  byId('menu').hidden = true;
};
function openMenu(which, label, rows) {
  const again = menuOf === which;
  app.closeMenu();
  if (again) return;
  if (app.side) setSide(false);
  menuOf = which;
  const menu = byId('menu');
  menu.setAttribute('aria-label', label);
  menu.replaceChildren(...rows);
  menu.hidden = false;
  tools[which].setAttribute('aria-expanded', 'true');
  menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}
function setSide(on) {
  app.side = on;
  byId('side').hidden = !on;
  scene.classList.toggle('listed', on);
  updateTools();
  app.list.update();
  redraw();
  keep();
}
function buildTools() {
  tools.camera = iconButton('camera', 'See through the camera of this cut', () => { touched = true; if (cutView()) goFree(); else app.free = false; update(); noteLater(); keep(); });
  tools.reset = iconButton('reset', 'Reset view', () => setCamera(null));
  tools.preset = iconButton('cube', 'View from a side', () => openMenu('preset', 'View from a side', PRESETS.map(([id, name]) => el('button', { type: 'button', 'data-preset': id, on: { click: () => { app.closeMenu(); setCamera(presetOf(app.ix, app.world, id)); } } }, name))));
  tools.joints = iconButton('joints', 'Show joint marks', () => { app.joints = !app.joints; updateTools(); redraw(); keep(); });
  tools.list = iconButton('list', 'Open the list', () => { app.closeMenu(); setSide(!app.side); });
  app.referenceButton = tools.references = iconButton('references', 'Show or hide reference images', () => app.references.toggle(), { 'aria-expanded': 'false', 'aria-controls': 'references' });
  tools.import = iconButton('import', 'Import Preview GLB', () => { app.closeMenu(); previewFile.click(); });
  tools.linkGlb = iconButton('link', 'Link GLB files to the selected prop', () => { app.closeMenu(); linkedFile.click(); });
  tools.export = iconButton('export', 'Export', () => openMenu('export', 'Export', app.exports.rows(app.closeMenu)));
  for (const [k, b] of Object.entries(tools)) b.dataset.tool = k;
  for (const k of ['preset', 'export', 'list']) tools[k].setAttribute('aria-expanded', 'false');
  byId('tools').replaceChildren(...Object.values(tools));
}
function updateTools() {
  const shot = Boolean(app.watch?.shot);
  const through = cutView();
  tools.camera.disabled = !shot;
  press(tools.camera, through);
  relabel(tools.camera, through ? 'Look around freely' : 'See through the camera of this cut');
  press(tools.joints, app.joints);
  relabel(tools.joints, app.joints ? 'Hide joint marks' : 'Show joint marks');
  tools.list.setAttribute('aria-expanded', app.side ? 'true' : 'false');
  relabel(tools.list, app.side ? 'Close the list' : 'Open the list');
  tools.export.hidden = app.readOnly();
  tools.import.hidden = app.readOnly();
  tools.import.disabled = importing || !app.base;
  tools.linkGlb.hidden = app.readOnly() || !app.caps.files?.addFile || !linkedTarget();
  tools.linkGlb.disabled = importing || !app.base;
}

// --- AI 가 보인 것 ---

const seen = [];
function clearShown() {
  if (!app.shown) return;
  tell('show-clear', { id: app.shown.id });
  app.shown = null;
}
/** 보인 record 의 컷이나 물체로 옮긴다. 사람이 고른 것은 건드리지 않는다. 아직 읽지 않은 record 면 다음에 읽은 뒤에 한다. */
function placeShown() {
  const s = app.shown;
  if (!s || s.placed || !app.ix) return;
  const { ix } = app;
  const has = (map) => s.targets.find((id) => map.has(id));
  const shot = has(ix.shots);
  const moving = shot ? { shot } : has(ix.clips) ? { clip: has(ix.clips) } : has(ix.poses) ? { pose: has(ix.poses) } : null;
  const models = new Set(s.targets.filter((id) => ix.models.has(id)));
  const bodies = [...new Set(s.targets.flatMap((id) => (ix.characters.has(id) || ix.props.has(id) ? [id] : models.size ? [...ix.characters.values(), ...ix.props.values()].filter((r) => TD.modelOf(ix, r.id)?.id === id).map((r) => r.id) : [])))];
  if (!moving && !bodies.length) return;
  s.placed = true;
  touched = true;
  if (moving) app.playingAll = false;
  app.setPlaying(false);
  if (moving) { const shotView = Boolean(shot); if (!shotView) goFree(); if (JSON.stringify(app.watch) !== JSON.stringify(moving)) setWatch(moving); if (shotView) app.free = false; }
  app.world = TD.worldAt(ix, whenOf(app.watch, app.now));
  if (bodies.length) {
    const { camera } = viewNow();
    const lens = TD.lensOf(camera, 160, 90);
    const visible = (id) => !app.world.hidden.has(id) && TD.shows(ix, app.world, lens, id);
    // 지금 시점에 다 보이면 시점은 그대로 둔다
    if (s.zoom || !bodies.some(visible)) {
      const points = bodies.flatMap((id) => (ix.characters.has(id) ? TD.hullPoints(ix, app.world, id) : pointsOf(ix, app.world, places, { prop: id })));
      if (points.length) { goFree(); app.camera = fitPoints(camera, points); }
    }
  }
  if (shot) app.strip.reveal(shot);
  if (app.side) app.list.reveal(s.targets[0]);
  update();
  notePick();
  keep();
}
onEvent('show', (d) => { const s = showRead(d, seen); if (!s) return; app.shown = { ...s, placed: false }; placeShown(); update(); });
onEvent('show-clear', (d) => { if (showClears(d, app.shown)) { app.shown = null; update(); } });

// --- 보내기 ---

/** 지금 보는 시점을 AI 의 그림에 맞는 값으로. 손으로 돌린 시점이면 컷에 넣을 시야각(cutFov)도 준다. */
const seenNow = () => {
  const { camera, frame } = viewNow();
  const free = !cutView();
  return { camera: seenCamera(camera, frame, app.size.w, app.size.h, free), ...(free ? { cutFov: TD.rnd(camera.fov, 2) } : {}) };
};
/** 지금 보는 그림을 저장할 때의 보기(renderOutput 의 view). 컷의 카메라로 보고 있으면 컷과 순간만으로 같은 그림이 된다. */
app.pictureView = () => {
  const { pose, ...when } = whenOf(app.watch, app.now) ?? {};
  const { t, ...what } = when;
  return { ...(pose ? { pose } : what), ...(t === undefined ? {} : { time: TD.rnd(t, 4) }), ...(cutView() ? {} : { camera: seenNow().camera }) };
};
const payload = () => payloadOf({ pick: app.pick, watch: app.watch, now: app.now, playing: app.playing, range: app.time.range, keys: keysToSend(app.ix, app.watch, app.pick.items, app.time.keys.list), view: seenNow(), point: app.point });
let pickSent = null;
/** 고른 것을 호스트에 알린다(AI 를 깨우지 않는다). 이미 보낸 것([Send])은 다시 알리지 않는다. */
function notePick() {
  if (!app.caps.conceptPick || app.readOnly() || !app.base || !app.ix) return;
  const p = app.hasPick() && !app.sent ? payload() : null;
  const key = p ? JSON.stringify({ ...p.payload, at: app.playing ? undefined : p.payload.at }) : null;
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p && { base: app.base, ...p }).catch(() => {});
}
let noteTimer = null;
/** 시점이나 순간을 이어 바꾸는 동안에는 멈춘 뒤에 한 번만 알린다. */
function noteLater() { clearTimeout(noteTimer); noteTimer = setTimeout(notePick, 300); }

app.share = async () => {
  if (!app.hasPick() || !app.canShare()) return;
  const { said, pick, time } = app;
  const p = payload();
  try {
    const res = await call('shareSelection', { base: app.base, role: 'change', said: said.trim(), ...p });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not send the selection', true); return; }
    // 선택을 보내면 코어가 이 화면의 고르기만 한 것을 지운다. 기다리는 사이 다른 것을 골랐으면 그것을 다시 알린다
    pickSent = null;
    if (app.pick !== pick || app.time !== time) { notePick(); toast(`Sent the earlier selection as ${res.selection}. What you selected since then is not sent yet`); return; }
    app.sent = res.selection;
    if (app.said === said) app.said = '';
    toast(said.trim() ? `Sent selection ${res.selection} and your words to the AI` : `Sent selection ${res.selection} to the AI without words`);
    app.talk.update();
    keep();
  } catch (err) {
    toast(err.message, true);
  }
};

// --- 보기 맡기기(커서가 오가면 호스트가 화면을 다시 열므로, 보던 곳과 고른 것을 이어 준다) ---

let keepTimer = null;
function keep() {
  if (app.caps.viewState !== true || !app.ix) return;
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    const view = { v: 1, watch: touched ? app.watch : null, now: TD.rnd(app.now, 4), free: app.free, camera: app.camera, joints: app.joints, through: app.through, repeat: app.repeat, references: app.references.view(), side: app.side, left: Math.round(byId('cuts').scrollLeft), open: [...app.list.open] };
    const full = { ...view, at: Date.now(), pick: app.pick, point: app.point, time: app.time, said: app.said };
    call('saveViewState', { value: JSON.stringify(full).length < 12000 ? full : view }).catch(() => {});
  }, 350);
}
app.keep = keep;
let first = null;
/** 맡긴 보기를 되살린다. 그 사이 사라진 것은 건너뛴다. */
function bringBack(v) {
  const { ix } = app;
  const w = v.watch;
  if (w && (ix.shots.has(w.shot) || ix.clips.has(w.clip) || ix.poses.has(w.pose))) { setWatch(w, TD.clamp(Number(v.now) || 0, 0, lengthOf(ix, w))); touched = true; }
  app.free = v.free === true;
  app.camera = v.camera ?? null;
  app.joints = v.joints === true;
  app.through = v.through === true;
  app.repeat = v.repeat === true;
  app.references.restore(v.references);
  for (const id of Array.isArray(v.open) ? v.open : []) if (ix.characters.has(id)) app.list.open.add(id);
  if (v.side === true) setSide(true);
  if (Date.now() - v.at < KEEP_PICKS && v.pick && v.time) {
    app.pick = keepPick(ix, v.pick).pick;
    if (app.pick.items.length) app.point = v.point ?? null;
    if (touched) app.time = v.time;
    app.said = typeof v.said === 'string' ? v.said : '';
  }
  requestAnimationFrame(() => { byId('cuts').scrollLeft = Number(v.left) || 0; });
}

// --- 읽기 ---

/** 그대로인 물체의 계산(펼친 점, 관절 나무)은 앞의 것을 이어 쓴다. 바뀐 물체만 다시 계산한다. */
function carry(from, to) {
  if (!from) return;
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const shape = (m) => m && [m.joints, m.parts, m.digest];
  const body = (ix, id) => { const c = ix.characters.get(id); const p = ix.props.get(id); return c ? [c.source, c.proportions, shape(TD.modelOf(ix, id))] : p ? [p.shape, p.size, p.radius, p.height, p.model, shape(TD.modelOf(ix, id))] : null; };
  const kept = new Map();
  const keepOf = (id) => { if (!kept.has(id)) kept.set(id, to.models.has(id) ? same(shape(from.models.get(id)), shape(to.models.get(id))) && from.meshes[id] === to.meshes[id] : body(to, id) !== null && same(body(from, id), body(to, id))); return kept.get(id); };
  for (const [key, v] of from.memo) { const [kind, id] = key.split(':'); if (['mesh', 'thin', 'areas', 'parts', 'joints', 'index'].includes(kind) && keepOf(id)) to.memo.set(key, v); }
}

/**
 * 읽은 점을 기억하는 열쇠. 파일에 둔 모양은 파일 id 다(같은 id 는 늘 같은 바이트다). 지문을 함께 두는 것은 받은 작업에서 두 모양이 한 파일을 가리키며 지문이 다를 때를
 * 가리려는 것이다. 옛 모양(점이 record 안에 있음)은 지문이다.
 */
const meshKey = (m) => (m.file ? `${m.file} ${m.digest}` : m.digest);
/** data: 주소(base64)의 글. 글을 함께 주지 않는 호스트에서 쓴다. */
function dataUrlText(url) {
  const at = typeof url === 'string' ? url.indexOf(';base64,') : -1;
  if (at < 0) return null;
  const bin = atob(url.slice(at + 8));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
/**
 * 파일에 둔 모양의 점을 읽는다. 논리를 부르지 않고 호스트의 readFile 로 원본의 글을 받는다(docs/ko/history/draft_3d_shape_files.md 6.1절). 받은 작업의 파일은 검사를
 * 거치지 않으므로 형식, 부분, 지문이 record 와 맞는 것만 쓴다. 맞지 않거나 읽지 못하면 상자로 그리고 다음에 바뀔 때 다시 읽는다.
 */
async function readStored(m) {
  try {
    const got = await call('readFile', { file: m.file, original: true });
    if (!got || got.ok === false) return;
    const text = typeof got.text === 'string' ? got.text : dataUrlText(got.dataUrl);
    const mesh = text === null ? null : TD.fileMesh(text, m, true);
    if (mesh) meshes.set(meshKey(m), mesh);
  } catch { /* 상자로 그린다 */ }
}

async function readLinked(body) {
  const missing = [];
  const files = linkedFiles(body.props);
  const current = new Map();
  for (const file of files) {
    try {
      let asset = linkedGlb.get(file);
      if (!asset) {
        const got = await call('readFile', { file, original: true });
        if (!got?.ok) throw new Error(got?.summary ?? 'File unavailable');
        const data = got.blob instanceof Blob ? glbBase64(new Uint8Array(await got.blob.arrayBuffer())) : got.dataUrl?.split(';base64,')[1];
        if (!data) throw new Error('File bytes unavailable');
        const scene = await decodeLinkedGlb(fromGlbBase64(data).buffer);
        asset = { scene, data, bounds: linkedGlbBounds(scene) };
        linkedGlb.set(file, asset);
      }
      current.set(file, asset);
    } catch (err) {
      missing.push(`${file} (${err.message})`);
    }
  }
  return { current, missing };
}

/** 코드로 만든 모양의 점을 읽는다. 점이 바뀐 것만 읽는다. 파일에 둔 모양은 파일을, 옛 모양은 범위 mesh: 를 읽는다. */
async function readMeshes(models) {
  const stored = models.filter((m) => m.file && !meshes.has(meshKey(m)));
  for (let at = 0; at < stored.length; at += FILES_AT_ONCE) await Promise.all(stored.slice(at, at + FILES_AT_ONCE).map(readStored));
  const want = models.filter((m) => !m.file && !meshes.has(m.digest));
  const triangles = (m) => m.parts.reduce((n, p) => n + p.triangles, 0);
  const ask = async (list) => {
    const got = await call('readConcept', { targets: list.map((m) => `mesh:${m.id}`) });
    if (!got || got.ok === false) throw new Error(got?.summary ?? got?.error ?? 'Could not read the shapes');
    // 들인 작업의 큰 모양은 논리가 점을 다 보지 않으므로, 지문이 다른 점은 쓰지 않고 상자로 그린다
    for (const m of (got.withOthers ?? got.body).meshes) if (Array.isArray(m.mesh) && TD.meshDigest(m.mesh) === m.digest) meshes.set(m.digest, m.mesh);
  };
  while (want.length) {
    const list = [want.shift()];
    for (let n = triangles(list[0]); want.length && list.length < MESHES && n + triangles(want[0]) <= MESH_TRIANGLES;) { n += triangles(want[0]); list.push(want.shift()); }
    // 하나가 안 되면 묶음이 모두 거절되므로 하나씩 다시 읽는다. 끝까지 읽지 못한 것은 상자로 그리고 다음에 바뀔 때 다시 읽는다
    try { await ask(list); } catch { for (const m of list) { try { await ask([m]); } catch { /* 상자로 그린다 */ } } }
  }
  return Object.fromEntries(models.map((m) => [m.id, meshes.get(meshKey(m)) ?? boxesOf(m)]));
}

let inflight = null;
let again = false;
let waitingRead = false;
function refresh() {
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    try {
      const c = await call('readConcept', {});
      if (!c || c.ok === false) throw new Error(c?.summary ?? c?.error ?? 'Could not read the work');
      // 다른 참여자(AI)의 아직 합쳐지지 않은 변경까지 얹은 상태를 그린다. 코어도 선택의 record 를 이 상태로 본다
      const body = c.withOthers ?? c.body;
      const [got, linked] = await Promise.all([readMeshes(body.models), readLinked(body)]);
      const rough = body.models.filter((m) => !meshes.has(meshKey(m)));
      if (app.dragging) { waitingRead = true; return; }
      const issues = [
        rough.length ? `Shown as boxes for now, because the points could not be read yet: ${rough.map((m) => m.name || m.id).join(', ')}` : '',
        linked.missing.length ? `Some linked GLBs could not be read. Showing their original props: ${linked.missing.join(', ')}` : '',
      ].filter(Boolean);
      byId('problem').hidden = !issues.length;
      byId('problem').textContent = issues.join(' ');
      app.concept = c;
      app.base = c.base;
      setBody(body, got, new Set(rough.map((m) => m.id)), linked.current);
      for (const [file, asset] of linkedGlb) if (!linked.current.has(file)) { linkedGlb.delete(file); disposeLinkedGlb(asset.scene); }
      if (typeof c.renderToken === 'string') tell('rendered', { token: c.renderToken });
      scene.dataset.base = c.base;
      notePick();
      void app.links.read();
    } catch (err) {
      byId('problem').textContent = err.message;
      byId('problem').hidden = false;
    }
  })().finally(() => {
    inflight = null;
    if (again) { again = false; void refresh(); }
  });
  return inflight;
}
app.refresh = refresh;

function setBody(body, got, rough, linked) {
  const ix = TD.index(body, got);
  ix.rough = rough;
  ix.linkedGlb = linked;
  carry(app.ix, ix);
  const opening = app.ix === null;
  app.body = body;
  app.ix = ix;
  app.home = null;
  places = newPlaces();
  const keys = new Set(body.models.map(meshKey));
  for (const d of [...meshes.keys()]) if (!keys.has(d)) meshes.delete(d);
  // 처음 열 때 볼 것: 맡긴 보기, AI 가 정한 것(scene.active), 첫 컷의 차례다. 그 뒤에는 사람이 보던 것을 그대로 둔다
  const start = () => { const a = ix.scene.active; if (a && (ix.shots.has(a.shot) || ix.clips.has(a.clip) || ix.poses.has(a.pose))) { const { t = 0, ...w } = a; return [w, t]; } const s = ix.shots.keys().next().value; return [s ? { shot: s } : null, 0]; };
  const gone = app.watch && !(ix.shots.has(app.watch.shot) || ix.clips.has(app.watch.clip) || ix.poses.has(app.watch.pose));
  if (gone || (!touched && !app.watch)) {
    const [w, t] = start();
    app.playingAll = false;
    app.setPlaying(false);
    setWatch(w, t);
    if (gone) app.free = false;
  }
  if (opening && first) bringBack(first);
  app.now = TD.clamp(app.now, 0, lengthOf(ix, app.watch));
  const kept = keepPick(ix, app.pick);
  if (kept.gone) { app.pick = kept.pick; app.sent = null; toast('Deleted items were taken out of your selection'); } else if (!opening) app.pick = { ...app.pick, items: kept.pick.items };
  if (!app.pick.items.length) app.point = null;
  const length = lengthOf(ix, app.watch);
  const r = app.time.range;
  app.time = { ...app.time, range: r && r[0] < length ? [r[0], Math.min(r[1], length)] : null, keys: keepKeys(ix, app.watch, app.time.keys) };
  if (app.hover && !keepPick(ix, { items: [app.hover], base: null, span: [] }).pick.items.length) app.hover = null;
  if (app.stage && !app.lost) app.stage.setData(ix);
  placeShown();
  update();
  draw();
  app.strip.update();
  if (opening && app.watch?.shot && !first) app.strip.reveal(app.watch.shot);
}

// --- 키보드 ---

/** Esc: AI 가 보인 표시와 고른 것을 모두 지운다. */
app.leave = () => { clearShown(); clearPick(); redraw(); };
const typing = (n) => Boolean(n?.closest?.('input, textarea, select, [contenteditable]'));
window.addEventListener('keydown', (e) => {
  if (e.isComposing || typing(e.target) || !app.ix) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
    if (app.readOnly()) return;
    e.preventDefault();
    call(k === 'y' || e.shiftKey ? 'redo' : 'undo', {}).catch((err) => toast(err.message, true));
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (menuOf) { const b = tools[menuOf]; app.closeMenu(); b.focus({ preventScroll: true }); } else if (!app.links.close()) app.leave();
    redraw();
  } else if (e.key === ' ' && !e.target.closest?.('button')) { e.preventDefault(); app.togglePlay(); } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && lengthOf(app.ix, app.watch) > 0 && !e.target.closest?.('#menu')) {
    e.preventDefault();
    app.setPlaying(false);
    app.sent = null;
    app.setNow(step(app.now, e.key === 'ArrowRight' ? 1 : -1, fpsOf(app.ix, app.watch), lengthOf(app.ix, app.watch)));
    noteLater();
    keep();
  } else if (k === 'f' && app.pick.items.length) { e.preventDefault(); fitPicked(); }
});
// 마우스로 버튼을 누른 뒤에는 초점을 장면으로 돌려 Space 와 화살표가 재생에 쓰이게 한다. 키보드로 누른 것(detail 0)은 그대로 둔다
document.addEventListener('click', (e) => { if (e.detail > 0 && e.target.closest?.('button') && !menuOf) app.focusScene(); });
document.addEventListener('pointerdown', (e) => { if (menuOf && !e.target.closest?.('#menu, #tools')) app.closeMenu(); });

// --- 시작 ---

function fitSize() {
  const b = scene.getBoundingClientRect();
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const size = { w: Math.max(1, Math.round(b.width) - 2), h: Math.max(1, Math.round(b.height) - 2), ratio };
  if (size.w === app.size.w && size.h === app.size.h && size.ratio === app.size.ratio) return;
  app.size = size;
  app.stage?.resize(size.w, size.h, ratio);
  if (app.ix) draw();
}

function buildStage() {
  const canvas = byId('gl');
  try {
    if (!canDraw()) throw new Error('no WebGL 2');
    app.stage = new Stage(canvas);
  } catch {
    app.why = '3D pictures are off because this browser has no WebGL 2. The cuts, their words and the list still work.';
    return;
  }
  canvas.addEventListener('webglcontextlost', () => { app.lost = true; app.why = 'The graphics card stopped for a moment. The 3D picture comes back by itself.'; app.stage.empty(); draw(); });
  canvas.addEventListener('webglcontextrestored', () => {
    // 그래픽 메모리가 비었으므로 물체를 처음부터 다시 만든다
    app.lost = false;
    app.why = '';
    if (!app.ix) return;
    app.stage.setData(app.ix);
    draw();
    app.strip.update(true);
  });
}

async function start() {
  tell('ready', { rendered: true, supports: ['show'] });
  // 답이 오지 않는 호스트에서도 그림은 보이도록 3초까지만 기다린다
  try { app.caps = (await within(call('capabilities', {}), 3000)) ?? {}; } catch { /* 답하지 못한 호스트다. 보기만 하는 화면으로 계속한다 */ }
  if (app.caps.viewState === true) { try { const r = await within(call('readViewState', {}), 1500); if (r?.ok && r.value?.v === 1) first = r.value; } catch { /* 맡긴 보기가 없는 것과 같다 */ } }
  app.movie = await movieConfig();
  app.exports = makeExports(app);
  app.links = makeLinks(app, byId('linked'));
  app.list = makeList(app, byId('side'));
  app.strip = makeStrip(app, byId('cuts'));
  app.references = makeReferences(app, byId('references'));
  app.bar = makeBar(app, byId('time'));
  app.talk = makeTalk(app, byId('talk'));
  buildTools();
  buildStage();
  const recolor = () => { const s = getComputedStyle(document.documentElement); app.stage?.setColors(s.getPropertyValue('--accent').trim(), s.getPropertyValue('--ai-show').trim()); over.recolor(); redraw(); };
  recolor();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolor);
  watchHands(app, byId('over'));
  fitSize();
  new ResizeObserver(fitSize).observe(scene);
  onEvent('change', () => void refresh());
  await refresh();
}
void start();
