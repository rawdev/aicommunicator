// The start of the screen. It draws the records as a document, keeps what the person picked, and opens and saves
// files (file.js). The records are the truth; the screen sends an operation only when the person opens or saves a
// file, or presses Next page (page.push).
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { piecesText } from '../src/hwpx/model.ts';
import { bodyParaOf, pushPlan } from '../src/hwpx/pages.ts';
import { openPackage } from '../src/hwpx/read.ts';
import { busy, byId, el, toast, toolButton } from './dom.js';
import { bytesOf, openFile, saveFile, toDataUrl } from './file.js';
import { call, onEvent, tell, within } from './host.js';
import { choose, emptyPick, keepPick, payloadOf } from './pick.js';
import { offsetOf, renderDoc } from './render.js';
import { makeTalk } from './talk.js';

const scene = byId('scene');
const paper = byId('paper');
const app = { caps: {}, concept: null, base: null, model: null, pick: emptyPick(), said: '', sent: null, shown: null, original: null, helpText: '' };
app.readOnly = () => app.caps.edit === false || Boolean(app.concept?.editing && app.concept.instance && app.concept.editing.id !== app.concept.instance);
app.canShare = () => Boolean(app.caps.conceptSelection) && !app.readOnly();
app.focusScene = () => scene.focus({ preventScroll: true });
app.help = (text) => { app.helpText = text; drawNone(); };
const docOf = () => (app.model?.doc ? app.model.items[app.model.doc] : null);

// --- the original file ---

app.keepOriginal = (file, pkg, bytes) => { app.original = { file, pkg, bytes, pictures: new Map(), check: null, error: null }; };
let loading = null;
async function ensureOriginal() {
  const doc = docOf();
  if (!doc || app.original?.file === doc.file || loading === doc.file) return;
  if (!app.caps.files) { app.original = { file: doc.file, error: 'This version of AIC cannot give files to a screen. Update AIC to see pictures and to save.' }; showName(); return; }
  loading = doc.file;
  try {
    const bytes = await bytesOf(doc.file);
    app.keepOriginal(doc.file, openPackage(bytes), bytes);
  } catch (e) {
    app.original = { file: doc.file, error: `The original file cannot be read: ${e.message}` };
  } finally { loading = null; }
  draw(true);
}
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
/**
 * A picture pic.add put in the document comes from a work file, not from the original file: the screen reads it from
 * the work (the smaller copy AIC shows), once, and draws the document again when it has it.
 */
const workPictures = new Map();
function workPicture(file) {
  if (workPictures.has(file)) return workPictures.get(file);
  workPictures.set(file, null);
  if (app.caps.files) {
    call('readFile', { file }).then((r) => {
      const url = r?.ok && typeof r.dataUrl === 'string' && /^data:image\/(png|jpeg|webp|gif);/.test(r.dataUrl) ? r.dataUrl : null;
      workPictures.set(file, url);
      if (url) draw(true);
    }).catch(() => {});
  }
  return null;
}
function pictureUrl(bin) {
  const file = docOf()?.bins?.[bin]?.file;
  if (file) return workPicture(file);
  const o = app.original;
  if (!o?.pkg) return null;
  if (o.pictures.has(bin)) return o.pictures.get(bin);
  const d = docOf()?.bins?.[bin];
  const type = d ? (/^image\/(png|jpeg|gif|bmp|webp|svg\+xml)$/.test(d.type) ? d.type : TYPES[/\.([a-z]+)$/i.exec(d.href)?.[1]?.toLowerCase() ?? '']) : null;
  let url = null;
  try { if (type) url = toDataUrl(o.pkg.bytes(d.href), type); } catch { url = null; }
  o.pictures.set(bin, url);
  return url;
}

// --- drawing ---

function drawNone() {
  const none = byId('none');
  const has = Boolean(docOf());
  none.hidden = has;
  if (has) return;
  const parts = [el('p', {}, app.readOnly() ? 'No HWPX file is open on this screen yet.' : 'Pick an HWPX file to start. The AI reads it and changes it with you, and Save gives you a new HWPX file.')];
  if (!app.readOnly() && app.caps.files) parts.push(toolButton('open', 'Open an HWPX file', 'Pick an HWPX file', () => void openFile(app)));
  if (app.helpText) parts.push(el('p', { class: 'help' }, app.helpText));
  none.replaceChildren(...parts);
}

function showName() {
  const doc = docOf();
  const n = byId('name');
  if (!doc) { n.textContent = ''; return; }
  const paras = Object.values(app.model.items).filter((x) => x.type === 'para').length;
  n.textContent = `${doc.name}, ${paras} paragraph${paras === 1 ? '' : 's'}${app.original?.error ? `. ${app.original.error}` : ''}`;
  n.title = n.textContent;
}

let drawn = '';
let before = new Map();
function draw(force = false) {
  drawNone();
  showName();
  updateTools();
  const m = app.model;
  if (!docOf()) { paper.replaceChildren(); drawn = ''; before = new Map(); paint(); return; }
  const key = JSON.stringify(m.items);
  if (force || key !== drawn) {
    const top = scene.scrollTop;
    paper.replaceChildren(renderDoc(m, pictureUrl));
    scene.scrollTop = top;
    const now = new Map(Object.entries(m.items).filter(([, x]) => x.type === 'para').map(([id, x]) => [id, JSON.stringify(x.runs)]));
    if (drawn) for (const [id, runs] of now) if (before.get(id) !== runs) for (const n of paper.querySelectorAll(`.para[data-id="${id}"]`)) n.classList.add('new');
    before = now;
    drawn = key;
  }
  paint();
}

const nodesOf = (kind, id) => paper.querySelectorAll(`[data-kind="${kind === 'text' ? 'para' : kind}"][data-id="${CSS.escape(id)}"]`);
function paint() {
  for (const n of paper.querySelectorAll('.sel, .ai')) n.classList.remove('sel', 'ai');
  for (const x of app.pick.items) for (const n of nodesOf(x.kind, x.id)) n.classList.add('sel');
  for (const id of app.shown?.targets ?? []) for (const n of paper.querySelectorAll(`[data-id="${CSS.escape(id)}"]`)) n.classList.add('ai');
  app.talk?.update();
  updateTools();
}

// --- buttons ---

const tools = {};
function buildTools() {
  tools.open = toolButton('open', 'Open', 'Pick an HWPX file. It takes the place of the document on this screen', () => void openFile(app));
  tools.save = toolButton('save', 'Save', 'Save a new HWPX file with the changes in the work folder', () => void saveFile(app));
  tools.push = toolButton('push', 'Next page', 'Move what you picked to the top of the next page, with empty lines before it as people do in Hangul', () => void pushPage());
  byId('tools').replaceChildren(tools.push, tools.open, tools.save);
}
function updateTools() {
  if (!tools.open) return;
  const ro = app.readOnly();
  tools.open.hidden = ro || !app.caps.files || !docOf();
  tools.save.hidden = ro || !docOf();
  tools.save.disabled = !app.original?.pkg || app.caps.files?.addFile !== true;
  tools.save.title = app.caps.files?.addFile !== true ? 'This version of AIC cannot take files made by a screen. Update AIC' : !app.original?.pkg ? app.original?.error ?? 'Reading the original file' : 'Save a new HWPX file with the changes in the work folder';
  tools.push.hidden = ro || !docOf() || !pushTarget();
}

// --- moving to the next page ---

/** What Next page moves: one picked paragraph, table, cell (its table) or picture in the body of a section. */
function pushTarget() {
  const [x, more] = app.pick.items;
  if (!x || more || !['para', 'table', 'cell', 'pic'].includes(x.kind) || !app.model?.items[x.id]) return null;
  const pid = bodyParaOf(app.model, x.id);
  return pid ? { id: x.id, pid } : null;
}
/** One person's edit: page.push, which Undo takes back in one step. Its summary says what it did. */
async function pushPage() {
  const t = pushTarget();
  if (!t || app.readOnly()) return;
  const plan = pushPlan(app.model, t.pid);
  if (plan.kind === 'none') { toast(`It already starts a page: ${plan.why}.`); return; }
  try {
    const res = await call('applyOperation', { base: app.base, steps: [{ op: 'page.push', input: { at: t.id } }] });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not move it to the next page', true); return; }
    toast(plan.kind === 'break' ? `It now starts a new page with a page break, because ${plan.why}.` : `Moved it to the next page with ${plan.count} empty line${plan.count === 1 ? '' : 's'} before it. Undo takes them away.`, false);
    await app.refresh();
  } catch (e) { toast(e.message, true); }
}

// --- picking ---

const howOf = (e) => (e.ctrlKey || e.metaKey ? 'add' : e.shiftKey ? 'span' : 'one');
function pickItem(item, how) {
  clearShown();
  app.pick = choose(app.model, app.pick, item, how);
  app.sent = null;
  paint();
  notePick();
}
app.leave = () => { clearShown(); if (app.pick.items.length) pickItem(null, 'one'); else paint(); };

function itemAt(target, alt, x, y) {
  const pic = target.closest('.pic[data-kind="pic"]');
  if (pic) return { kind: 'pic', id: pic.dataset.id };
  // a picture behind the text is under the paragraphs: a click on it where there is no text picks it
  if (!target.closest('span.t, .tblwrap, .box')) {
    const under = document.elementsFromPoint(x, y).find((n) => n.matches?.('.picfloat.behind .pic[data-kind="pic"]'));
    if (under) return { kind: 'pic', id: under.dataset.id };
  }
  const head = target.closest('.tblhead');
  if (head) return { kind: 'table', id: head.dataset.id };
  const para = target.closest('.para[data-id]');
  const cell = target.closest('td[data-kind="cell"]');
  if (cell && !(alt && para && cell.contains(para))) return { kind: 'cell', id: cell.dataset.id };
  return para ? { kind: 'para', id: para.dataset.id } : null;
}

// A drag selects text; a click picks a paragraph, a cell, a table or a picture. Shift and click would stretch the
// browser's selection, so the screen stops that and picks a run instead.
let fromSelection = false;
let down = null;
paper.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.clientX, y: e.clientY };
  if (e.shiftKey || e.detail > 1) e.preventDefault();
});
paper.addEventListener('mouseup', (e) => {
  if (e.button !== 0 || !app.model?.doc) return;
  const moved = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
  down = null;
  const sel = window.getSelection();
  if (!moved) { if (sel && !sel.isCollapsed) sel.removeAllRanges(); return; }
  if (!sel || sel.isCollapsed || !sel.rangeCount || !paper.contains(sel.anchorNode)) return;
  const r = sel.getRangeAt(0);
  const a = offsetOf(r.startContainer, r.startOffset);
  const b = offsetOf(r.endContainer, r.endOffset);
  fromSelection = true;
  if (a && b && a.para === b.para && b.at > a.at) {
    const id = a.para.dataset.id;
    const text = piecesText(app.model.items[id]?.runs ?? []).slice(a.at, b.at);
    if (text.trim()) { pickItem({ kind: 'text', id, from: a.at, to: b.at, text }, howOf(e) === 'add' ? 'add' : 'one'); return; }
  }
  const ids = [];
  for (const s of paper.querySelectorAll('span.t')) if (r.intersectsNode(s)) { const id = s.parentElement.dataset.id; if (!ids.includes(id)) ids.push(id); }
  if (ids.length) {
    app.pick = { items: ids.slice(0, 200).map((id) => ({ kind: 'para', id })), anchor: null };
    app.sent = null;
    clearShown();
    paint();
    notePick();
  }
});
paper.addEventListener('click', (e) => {
  if (fromSelection) { fromSelection = false; return; }
  if (!app.model?.doc) return;
  pickItem(itemAt(e.target, e.altKey, e.clientX, e.clientY), howOf(e));
});

// --- what the AI shows ---

const seen = [];
function clearShown() { if (!app.shown) return; tell('show-clear', { id: app.shown.id }); app.shown = null; }
onEvent('show', (d) => {
  const s = showRead(d, seen);
  if (!s) return;
  app.shown = s;
  paint();
  const first = s.targets.map((id) => paper.querySelector(`[data-id="${CSS.escape(id)}"]`)).find(Boolean);
  first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});
onEvent('show-clear', (d) => { if (showClears(d, app.shown)) { app.shown = null; paint(); } });

// --- sending ---

let pickSent = null;
/** Tells the host what is picked (it does not wake the AI). What was sent with [Send] is not told again. */
function notePick() {
  if (!app.caps.conceptPick || app.readOnly() || !app.base || !app.model?.doc) return;
  const p = app.pick.items.length && !app.sent ? payloadOf(app.model, app.pick) : null;
  const key = p && JSON.stringify(p);
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p && { base: app.base, ...p }).catch(() => {});
}
app.share = async () => {
  if (!app.pick.items.length || !app.canShare()) return;
  const { said, pick } = app;
  try {
    const res = await call('shareSelection', { base: app.base, role: 'change', said: said.trim(), ...payloadOf(app.model, pick) });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not send the selection', true); return; }
    pickSent = null;
    if (app.said === said) app.said = '';
    if (app.pick !== pick) { notePick(); toast(`Sent the earlier pick as ${res.selection}. What you picked since then is not sent yet`); } else { app.sent = res.selection; toast(said.trim() ? `Sent ${res.selection} and your words to the AI` : `Sent ${res.selection} to the AI without words`); }
    app.talk.update();
  } catch (err) { toast(err.message, true); }
};

// --- reading ---

let inflight = null;
let again = false;
function refresh() {
  if (inflight) { again = true; return inflight; }
  inflight = (async () => {
    try {
      const c = await call('readConcept', {});
      if (!c || c.ok === false) throw new Error(c?.summary ?? c?.error ?? 'Could not read the work');
      app.concept = c;
      app.model = c.withOthers ?? c.body;
      app.base = c.base;
      const kept = keepPick(app.model, app.pick);
      if (kept !== app.pick) { app.pick = kept; app.sent = null; }
      draw();
      byId('problem').hidden = true;
      if (typeof c.renderToken === 'string') tell('rendered', { token: c.renderToken });
      scene.dataset.base = c.base;
      notePick();
      void ensureOriginal();
    } catch (err) {
      byId('problem').textContent = err.message;
      byId('problem').hidden = false;
    }
  })().finally(() => { inflight = null; if (again) { again = false; void refresh(); } });
  return inflight;
}
app.refresh = refresh;

// --- keys ---

const typing = (n) => Boolean(n?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
window.addEventListener('keydown', (e) => {
  if (e.isComposing || typing(e.target)) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
    if (app.readOnly()) return;
    e.preventDefault();
    call(k === 'y' || e.shiftKey ? 'redo' : 'undo', {}).catch((err) => toast(err.message, true));
    return;
  }
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) app.leave();
});

// --- start ---

async function start() {
  tell('ready', { rendered: true, supports: ['show'] });
  try { app.caps = (await within(call('capabilities', {}), 3000)) ?? {}; } catch { /* a host that cannot answer: go on as a screen that only shows */ }
  buildTools();
  app.talk = makeTalk(app, byId('talk'));
  onEvent('change', () => void refresh());
  busy('');
  await refresh();
}
void start();
