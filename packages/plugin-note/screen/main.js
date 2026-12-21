// 노트 화면. 노트 한 장을 그려 보이고, AI 의 첨삭을 색과 여백의 카드로 보이며, 사람이 고른 곳을 AI 에게 보낸다(note-plugin-design 4절).
// 사람은 본문을 고치지 않는다. 첨삭마다 받아들이기(mark.accept)와 버리기(mark.dismiss)만 하고, 저장은 HTML 과 PNG 파일을 만든다.
// 글 블록의 읽기(src/inline.js)와 위치 잃기(src/note.js)는 논리와 같은 파일이다.
// 0.2.0: 그림 층 둘(AI, 나)을 노트 위에 그리고(screen/strokes.js), 사람이 펜으로 그린 선 하나를 조작 하나(stroke.add, layer me)로 저장한다.
// 펜의 모양과 그리기는 공유 모듈 packages/mark-pen 을 그대로 쓰고, 펜이 선 하나를 마치면 그 선을 받아 저장한 뒤 펜의 임시 표시는 지운다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { createMarkPen } from '../../mark-pen/src/mark-pen.js';
import { noteInline, noteInlineWiden } from '../src/inline.js';
import { noteStrokeNumbers } from '../src/note.js';
import { blockBox, blockUnder, blocksOver, drawStrokes, strokeBox } from './strokes.js';
import { viewStore } from './view.js';
import { columnEls, cellEl, domAt, noteHtml, rowEl, sourceAt, valueAt, valueEls } from './render.js';
import { boxOf, buildCards, drawInk, mathParts, numberMarks, paintMarks } from './marks.js';
import { makeSave } from './save.js';
import { call, onEvent, tell } from './host.js';
import { byId, cut, el, num, toast } from './dom.js';
import { setLang, t } from './lang.js';

const SELECTION_FORMAT = 'aic.note/selection-1';
/** 한 번에 보내는 고른 곳의 수(논리의 PICK_ITEMS 와 같다). 넘는 것은 more 로 알린다. */
const PICK_ITEMS = 100;
const PICK_QUOTE = 2000;

const pageEl = byId('page');
const sheetEl = byId('sheet');
const noteEl = byId('note');
const marginEl = byId('margin');
const overlayEl = byId('overlay');
const talkEl = byId('talk');
const saidEl = byId('talkSaid');
const menuEl = byId('menu');
const helpEl = byId('help');
const layersEl = byId('layers');
const problemEl = byId('problem');

let caps = {};
let canEdit = true;
let concept = null;
let drawPending = false;
let model = { note: null, title: '', blocks: [], marks: [], strokes: [], files: {}, outputs: [] };
let showMarks = true;
let layers = { ai: true, me: true }; // 층마다 보이는가. 보기 값(view state)이라 작업에 들지 않는다
let layersStore = null;
let strokeEls = new Map();  // 선 id → 그린 g 요소
let pending = [];           // 저장을 기다리는 사람의 선(답이 오면 뺀다)
let fitScale = 1;           // 좁은 틀에 맞추어 쪽을 줄인 비율. 1 이면 줄이지 않는다(데스크톱)
let picks = [];
let anchorBlock = null;   // Shift 로 고를 때의 시작 블록
let stripFor = null;      // 수식 원문 띠를 보이는 수식 블록
let aiShow = null;
const showSeen = [];
let lastDrawn = new Map(); // 블록 id → 지난번에 그린 내용(JSON). 바뀐 블록을 잠깐 칠한다
let firstDraw = true;
let paintedAt = new Map(); // 첨삭 id → 칠한 요소들
const panels = { help: false, menu: false, layers: false };

const readOnly = () => !canEdit || Boolean(concept && concept.editing && concept.instance && concept.editing.id !== concept.instance);
const blockById = (id) => model.blocks.find((b) => b.id === id);
const blockEl = (id) => noteEl.querySelector(`[data-block="${CSS.escape(id)}"]`);
const strokeById = (id) => model.strokes.find((x) => x.id === id);
/** 사람의 층의 선을 고른 것. 지우기 버튼과 Delete 키가 이것만 지운다. */
const myPicked = () => picks.filter((p) => p.kind === 'stroke' && strokeById(p.stroke)?.layer === 'me').map((p) => p.stroke);
const noteTitle = () => model.title || model.blocks.find((b) => b.kind === 'heading')?.text || 'Note';

// ---- 읽기 ----

let inflight = null;
let queued = null;
let queuedRevs = null;
const seq = (rev) => Number(String(rev).slice(1));
function refresh(rev = null) {
  if (inflight) {
    (queuedRevs ??= []).push(rev);
    queued ??= inflight.then(() => {
      queued = null;
      const revs = queuedRevs ?? [];
      queuedRevs = null;
      if (revs.length > 0 && concept && revs.every((r) => r !== null && seq(r) <= seq(concept.base))) return undefined;
      return refresh();
    });
    return queued;
  }
  inflight = (async () => {
    try {
      const c = await call('readConcept');
      problemEl.hidden = true;
      concept = c;
      drawPending = typeof c.renderToken === 'string';
      apply(c);
    } catch (err) {
      problemEl.textContent = err.message;
      problemEl.hidden = false;
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

function apply(c) {
  const body = c.withOthers ?? c.body ?? {};
  model = {
    note: typeof body.note === 'string' ? body.note : null,
    title: typeof body.title === 'string' ? body.title : '',
    blocks: Array.isArray(body.blocks) ? body.blocks : [],
    marks: Array.isArray(body.marks) ? body.marks : [],
    strokes: Array.isArray(body.strokes) ? body.strokes : [],
    files: body.files && typeof body.files === 'object' ? body.files : {},
    outputs: Array.isArray(body.outputs) ? body.outputs : [],
  };
  remapPicks();
  draw();
  if (panels.menu) drawMenu();
  // 그림은 readFile 로 받은 뒤 다시 그린다. 그린 것을 알리는 것(rendered)은 그림까지 넣은 뒤다
  const ready = loadPictures();
  if (drawPending && typeof c.renderToken === 'string') {
    const token = c.renderToken;
    drawPending = false;
    void ready.then(() => tell('rendered', { token }));
  }
  syncPick();
}

/** 내용이 바뀐 뒤에도 고른 것이 같은 곳을 가리키게 한다. 블록이 없어졌거나 고른 글이 바뀌었으면 뺀다. */
function remapPicks() {
  picks = picks.filter((p) => {
    if (p.kind === 'mark') return model.marks.some((m) => m.id === p.mark && m.state === 'open');
    if (p.kind === 'stroke') { const st = strokeById(p.stroke); return Boolean(st && !st.lost && layers[st.layer] !== false); }
    const b = blockById(p.block);
    if (!b) return false;
    if (p.kind === 'text') return (b.text ?? '').slice(p.from, p.to) === p.quote;
    if (p.kind === 'math') return (b.tex ?? '').slice(p.from, p.to) === p.quote;
    return true;
  });
  if (anchorBlock && !blockById(anchorBlock)) anchorBlock = null;
  if (stripFor && blockById(stripFor)?.kind !== 'math') stripFor = null;
}

// ---- 그림 파일 ----

const pics = new Map();     // 파일 id → data: 주소(받지 못하면 null)
const loading = new Map();  // 파일 id → Promise
function loadPictures() {
  const want = model.blocks.filter((b) => b.kind === 'image' && b.file && !pics.has(b.file) && model.files[b.file] && !model.files[b.file].missing && model.files[b.file].kind === 'image');
  if (!want.length || !caps.files) return Promise.resolve();
  return Promise.all(want.map((b) => {
    if (!loading.has(b.file)) {
      loading.set(b.file, call('readFile', { file: b.file }).then((r) => {
        pics.set(b.file, r?.ok && typeof r.dataUrl === 'string' && /^data:image\//.test(r.dataUrl) ? r.dataUrl : null);
      }).catch(() => { pics.set(b.file, null); }).finally(() => { loading.delete(b.file); }));
    }
    return loading.get(b.file);
  })).then(() => draw());
}

// ---- 그리기 ----

function draw() {
  const ctx = { byId: blockById, pics, files: model.files, mathParts: showMarks ? mathParts(model.marks) : new Map() };
  noteEl.innerHTML = noteHtml(model, ctx);
  const empty = byId('empty');
  empty.hidden = model.blocks.length > 0 || Boolean(model.title);
  empty.textContent = readOnly() ? t('The note is empty.') : t('The note is empty. Ask the AI to write it: text, headings, math, tables, charts and pictures.');
  // 바뀐 블록을 잠깐 칠한다(처음 그릴 때와 빈 노트에 처음 쓴 것은 칠하지 않는다)
  const now = new Map(model.blocks.map((b) => [b.id, JSON.stringify(b)]));
  if (!firstDraw && lastDrawn.size) for (const [id, json] of now) if (lastDrawn.get(id) !== json) blockEl(id)?.classList.add('changed');
  lastDrawn = now;
  firstDraw = false;
  drawStrip();
  const n = numberMarks(model.marks, model.blocks);
  paintedAt = showMarks ? paintMarks(noteEl, model.marks, n) : new Map();
  drawMargin(n);
  drawLayer();
  fitPage();
  drawBar();
  if (panels.layers) drawLayers();
  paintPicks();
  drawTalk();
  pen.redraw();
}

const PAGE_PAD = 24;  // #page 의 왼쪽과 오른쪽 여백(style.css)
const FIT_PAD = 8;    // 줄여 보일 때의 여백(#page.fit)

/**
 * 틀이 800px 쪽보다 좁으면(휴대폰, 세워 든 태블릿) 쪽의 레이아웃은 그대로 두고 너비에 맞게 줄여 보인다. 옆으로 밀지 않고 쪽 전체를 보며 그릴 수 있다.
 * 넓은 틀(데스크톱)에서는 아무것도 바꾸지 않는다. 여백의 카드는 쪽의 오른쪽에 같은 비율로 있어, 카드가 있으면 옆으로 밀어 본다.
 * 줄인 쪽은 레이아웃에서 원래 크기를 차지하므로, 남는 아래와 오른쪽을 음수 여백으로 당겨 스크롤이 줄인 크기에 맞게 한다.
 */
function fitPage() {
  const width = noteEl.offsetWidth || 800;
  const room = pageEl.clientWidth - 2 * PAGE_PAD;
  const k = room >= width ? 1 : Math.max(0.2, (pageEl.clientWidth - 2 * FIT_PAD) / width);
  const changed = Math.abs(k - fitScale) > 0.0005;
  fitScale = k;
  pageEl.classList.toggle('fit', k < 1);
  if (k < 1) {
    sheetEl.style.transform = `scale(${k.toFixed(4)})`;
    sheetEl.style.marginRight = `${(-(sheetEl.offsetWidth * (1 - k))).toFixed(1)}px`;
    sheetEl.style.marginBottom = `${(-(sheetEl.offsetHeight * (1 - k))).toFixed(1)}px`;
  } else {
    sheetEl.style.transform = '';
    sheetEl.style.marginRight = '';
    sheetEl.style.marginBottom = '';
  }
  if (changed && concept) { paintPicks(); if (!talkEl.hidden) placeTalk(); pen.redraw(); }
}

/** 그림 층의 선들. 블록의 지금 자리에 그리므로 노트의 높이가 바뀌면(글꼴, 그림) 다시 그린다. */
function drawLayer() {
  strokeEls = drawStrokes(noteEl, [...model.strokes, ...pending], { show: layers, badges: true, hit: true });
}

/** 여백의 카드와 손글씨. 카드의 위쪽은 그 첨삭이 칠한 곳(위치를 잃은 것은 그 블록)의 위쪽에 맞춘다. */
function drawMargin(n = numberMarks(model.marks, model.blocks)) {
  sheetEl.classList.toggle('with-margin', showMarks && model.marks.some((m) => m.state === 'open'));
  if (!showMarks) { marginEl.replaceChildren(); return; }
  drawInk(noteEl, model.marks, paintedAt);
  const tops = new Map();
  const base = noteEl.getBoundingClientRect().top;
  for (const m of model.marks) {
    if (m.state !== 'open') continue;
    const els = paintedAt.get(m.id) ?? [blockEl(m.block)].filter(Boolean);
    const box = els.length ? boxOf(els, noteEl) : null;
    tops.set(m.id, box ? box.y : ((blockEl(m.block)?.getBoundingClientRect().top ?? base) - base) / fitScale);
  }
  const bottom = buildCards(marginEl, model.marks, n, tops, blockById, { readOnly: readOnly() });
  sheetEl.style.minHeight = `${Math.ceil(bottom + 40)}px`;
}

function drawBar() {
  byId('noteTitle').textContent = model.blocks.length || model.title ? noteTitle() : '';
  const open = model.marks.filter((m) => m.state === 'open').length;
  const s = byId('status');
  if (!/^\.\.\./.test(s.dataset.busy ?? '')) s.textContent = model.blocks.length ? `${model.blocks.length === 1 ? t('1 block') : t('{n} blocks', { n: num(model.blocks.length) })}${open ? `, ${open === 1 ? t('1 open correction') : t('{n} open corrections', { n: num(open) })}` : ''}` : '';
  const mb = byId('marksBtn');
  mb.setAttribute('aria-pressed', String(showMarks));
  mb.title = showMarks ? t('Hide corrections') : t('Show corrections');
  mb.setAttribute('aria-label', mb.title);
  mb.hidden = model.marks.length === 0;
  byId('saveBtn').hidden = !caps.files;
  byId('layersBtn').hidden = model.strokes.length === 0 && pending.length === 0;
  // 펜은 사람의 층에 저장하므로 이 화면이 쓸 수 있을 때만 보인다
  const canDraw = canWrite();
  pen.button().hidden = !canDraw;
  if (!canDraw && pen.isOn()) pen.setOn(false);
}

/** 수식 블록 아래의 LaTeX 원문 띠. 수식의 일부를 끌어 고른다. */
function drawStrip() {
  if (!stripFor) return;
  const b = blockById(stripFor);
  const host = blockEl(stripFor);
  if (!b || !host) return;
  const tex = b.tex ?? '';
  const strip = el('div', { class: 'tex-strip', title: t('LaTeX of the formula. Drag over part of it to select that part.') },
    el('span', { class: 't', 'data-s': '0', 'data-e': String(tex.length) }, tex));
  host.append(strip);
}

// ---- 고른 것의 표시 ----

/** 고른 곳의 요소들과 글자 네모. */
function pickTargets(p) {
  if (p.kind === 'stroke') return { els: [strokeEls.get(p.stroke)].filter(Boolean), rects: [] };
  if (p.kind === 'mark') {
    const card = marginEl.querySelector(`.card[data-mark="${CSS.escape(p.mark)}"]`);
    return { els: [card, ...(paintedAt.get(p.mark) ?? [])].filter(Boolean), rects: [] };
  }
  const be = blockEl(p.block);
  if (!be) return { els: [], rects: [] };
  if (p.kind === 'block') return { els: [be], rects: [] };
  if (p.kind === 'text' || p.kind === 'math') {
    const root = p.kind === 'math' ? be.querySelector('.tex-strip') : be;
    if (!root) return { els: [be], rects: [] };
    const [sn, so] = domAt(root, p.from, 'start');
    const [en, eo] = domAt(root, p.to, 'end');
    const r = document.createRange();
    try { r.setStart(sn, so); r.setEnd(en, eo); } catch { return { els: [be], rects: [] }; }
    return { els: [], rects: [...r.getClientRects()] };
  }
  if (p.kind === 'cell') return { els: [cellEl(be, p.row, p.column)].filter(Boolean), rects: [] };
  if (p.kind === 'row') return { els: [rowEl(be, p.row)].filter(Boolean), rects: [] };
  if (p.kind === 'column') return { els: columnEls(be, p.column), rects: [] };
  if (p.kind === 'value') return { els: valueEls(be, p.row, p.column), rects: [] };
  return { els: [], rects: [] };
}

let marked = [];
function paintPicks() {
  for (const [n, cls] of marked) n.classList.remove(cls);
  marked = [];
  overlayEl.replaceChildren();
  const mark = (n, cls) => { if (n) { n.classList.add(cls); marked.push([n, cls]); } };
  const base = sheetEl.getBoundingClientRect();
  // 겹칠 네모는 #sheet 안의 px 다. 쪽을 줄여 보이면 화면의 거리를 그 비율로 나눈다
  const k = fitScale;
  for (const p of picks) {
    const { els, rects } = pickTargets(p);
    for (const e of els) mark(e, p.kind === 'block' ? 'picked' : 'picked-part');
    for (const r of rects) {
      if (!r.width) continue;
      overlayEl.append(el('div', { class: 'pick-rect', style: `left:${((r.left - base.left) / k).toFixed(1)}px;top:${((r.top - base.top) / k).toFixed(1)}px;width:${(r.width / k).toFixed(1)}px;height:${(r.height / k).toFixed(1)}px` }));
    }
  }
  if (aiShow) {
    for (const id of aiShow.targets) {
      mark(blockEl(id), 'ai-show');
      mark(strokeEls.get(id), 'ai-show');
      mark(marginEl.querySelector(`.card[data-mark="${CSS.escape(id)}"]`), 'ai-show');
    }
  }
}

// ---- 고르기 ----

const mod = (ev) => ev.ctrlKey || ev.metaKey;
const pickKey = (p) => JSON.stringify([p.kind, p.block ?? p.mark ?? p.stroke, p.from, p.to, p.row, p.column]);
function setPicks(next) {
  const seen = new Set();
  picks = next.filter((p) => {
    const k = pickKey(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  afterPick();
}
function toggle(p) {
  const k = pickKey(p);
  setPicks(picks.some((x) => pickKey(x) === k) ? picks.filter((x) => pickKey(x) !== k) : [...picks, p]);
}
/** 그냥 누르면 그것 하나, Ctrl 은 더하고 빼기, 같은 것을 다시 누르면 더 큰 것(then)이나 풀기다. */
function choose(p, ev, then = null) {
  if (mod(ev)) { toggle(p); return; }
  if (picks.length === 1 && pickKey(picks[0]) === pickKey(p)) { setPicks(then ? [then] : []); return; }
  setPicks([p]);
}
const order = () => model.blocks.map((b) => b.id);

function pickBlock(id, ev) {
  if (ev.shiftKey && anchorBlock && blockById(anchorBlock)) {
    const ids = order();
    const [a, z] = [ids.indexOf(anchorBlock), ids.indexOf(id)].sort((x, y) => x - y);
    const range = ids.slice(a, z + 1).map((b) => ({ kind: 'block', block: b }));
    setPicks(mod(ev) ? [...picks, ...range] : range);
    return;
  }
  anchorBlock = id;
  const b = blockById(id);
  const was = stripFor;
  stripFor = b?.kind === 'math' ? id : stripFor === id ? null : (mod(ev) ? stripFor : null);
  if (stripFor !== was) draw();
  choose({ kind: 'block', block: id }, ev);
}

let suppressClick = false;
noteEl.addEventListener('click', (ev) => {
  if (suppressClick) { suppressClick = false; return; }
  if (!concept || pen.isOn()) return;
  const tg = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
  if (!tg) return;
  if (tg.closest('.tex-strip')) return;
  const line = tg.closest('[data-stroke]');
  if (line && noteEl.contains(line)) {
    if (strokeById(line.dataset.stroke)) choose({ kind: 'stroke', stroke: line.dataset.stroke }, ev);
    return;
  }
  const badge = tg.closest('.mk-n[data-mark]');
  if (badge) { choose({ kind: 'mark', mark: badge.dataset.mark }, ev); scrollCard(badge.dataset.mark); return; }
  const link = tg.closest('.link');
  if (link && !mod(ev)) toast(t('Link to {href}. Links do not open on this screen.', { href: link.title }));
  const be = tg.closest('[data-block]');
  if (!be || !noteEl.contains(be)) {
    if (!mod(ev) && !ev.shiftKey && picks.length) setPicks([]);
    return;
  }
  const id = be.dataset.block;
  if (!ev.shiftKey) {
    const td = tg.closest('td[data-row]');
    if (td) {
      const row = Number(td.dataset.row);
      choose({ kind: 'cell', block: id, row, column: td.dataset.col }, ev, { kind: 'row', block: id, row });
      anchorBlock = id;
      return;
    }
    const rn = tg.closest('th.rn[data-row]');
    if (rn) { choose({ kind: 'row', block: id, row: Number(rn.dataset.row) }, ev, { kind: 'block', block: id }); anchorBlock = id; return; }
    const th = tg.closest('th[data-col]');
    if (th) { choose({ kind: 'column', block: id, column: th.dataset.col }, ev, { kind: 'block', block: id }); anchorBlock = id; return; }
    const v = be.classList.contains('nb-chart') ? valueAt(be, tg) : null;
    if (v) { choose({ kind: 'value', block: id, row: v.row, column: v.column }, ev, { kind: 'block', block: id }); anchorBlock = id; return; }
  }
  pickBlock(id, ev);
});

/** 끌어 고른 글자. 한 글 블록 안이면 그 글자, 수식 원문 띠 안이면 수식의 부분이다. 여러 블록에 걸치면 그 블록들이다. */
function textPick(sel) {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const elOf = (n) => (n instanceof Element ? n : n?.parentElement);
  const sb = elOf(range.startContainer)?.closest('[data-block]');
  const eb = elOf(range.endContainer)?.closest('[data-block]');
  if (!sb || !eb || !noteEl.contains(sb)) return null;
  if (sb !== eb) {
    const ids = order();
    const [a, z] = [ids.indexOf(sb.dataset.block), ids.indexOf(eb.dataset.block)].sort((x, y) => x - y);
    return ids.slice(a, z + 1).map((b) => ({ kind: 'block', block: b }));
  }
  const id = sb.dataset.block;
  const b = blockById(id);
  const strip = elOf(range.startContainer)?.closest('.tex-strip');
  if (strip && strip === elOf(range.endContainer)?.closest('.tex-strip')) {
    const tex = b?.tex ?? '';
    const from = sourceAt(strip, range.startContainer, range.startOffset, 'start');
    const to = sourceAt(strip, range.endContainer, range.endOffset, 'end');
    if (to <= from || !tex.slice(from, to).trim()) return null;
    return [{ kind: 'math', block: id, from, to, quote: tex.slice(from, to) }];
  }
  if (!b || (b.kind !== 'text' && b.kind !== 'heading')) return null;
  const text = b.text ?? '';
  let from = sourceAt(sb, range.startContainer, range.startOffset, 'start');
  let to = sourceAt(sb, range.endContainer, range.endOffset, 'end');
  [from, to] = noteInlineWiden(noteInline(text), Math.min(from, to), Math.max(from, to));
  // 앞뒤의 빈칸은 뺀다
  while (from < to && /\s/.test(text[from])) from += 1;
  while (to > from && /\s/.test(text[to - 1])) to -= 1;
  if (to <= from) return null;
  return [{ kind: 'text', block: id, from, to, quote: text.slice(from, to) }];
}

document.addEventListener('mouseup', (ev) => {
  if (pen.isOn() || !concept) return;
  if (!noteEl.contains(ev.target instanceof Node ? ev.target : null)) return;
  const p = textPick(window.getSelection());
  if (!p) return;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);
  window.getSelection()?.removeAllRanges();
  setPicks(mod(ev) ? [...picks, ...p] : p);
});

// 여백의 카드: 버튼은 받아들이기와 버리기, 카드를 누르면 그 첨삭을 고른다
marginEl.addEventListener('click', (ev) => {
  const tg = ev.target instanceof Element ? ev.target : null;
  const card = tg?.closest('.card[data-mark]');
  if (!card || !concept) return;
  const id = card.dataset.mark;
  const act = tg.closest('button[data-act]')?.dataset.act;
  if (act) { void decide(id, act); return; }
  choose({ kind: 'mark', mark: id }, ev);
});

async function decide(id, act) {
  if (readOnly()) return;
  const n = numberMarks(model.marks, model.blocks).get(id);
  const res = await send([{ op: act === 'accept' ? 'mark.accept' : 'mark.dismiss', input: { mark: id } }]);
  if (res) toast(act === 'accept' ? t('Accepted correction {n}', { n }) : t('Dismissed correction {n}', { n }));
}

function scrollCard(id) {
  const card = marginEl.querySelector(`.card[data-mark="${CSS.escape(id)}"]`);
  card?.scrollIntoView({ block: 'nearest' });
}

function afterPick() {
  paintPicks();
  drawTalk();
  syncPick();
}

// ---- AI 에게 보내기 ----

/** 고른 곳 하나의 짧은 이름. */
function pickLabel(p) {
  const n = numberMarks(model.marks, model.blocks);
  if (p.kind === 'mark') return t('Correction {n}', { n: n.get(p.mark) ?? p.mark });
  if (p.kind === 'stroke') return strokeById(p.stroke)?.layer === 'me' ? t('My drawing {n}', { n: noteStrokeNumbers(model.strokes).get(p.stroke) ?? '' }) : t('Drawing by the AI');
  const b = blockById(p.block);
  if (p.kind === 'text') return t('Text "{text}"', { text: cut(p.quote, 40) });
  if (p.kind === 'math') return t('Formula part "{text}"', { text: cut(p.quote, 40) });
  if (p.kind === 'cell') return t('Cell: row {row}, {column}', { row: p.row, column: p.column });
  if (p.kind === 'row') return t('Row {row}', { row: p.row });
  if (p.kind === 'column') return t('Column {column}', { column: p.column });
  if (p.kind === 'value') return t('Chart value: row {row}, {column}', { row: p.row, column: p.column });
  const kind = { heading: t('Heading'), text: t('Paragraph'), math: t('Formula'), table: t('Table'), chart: t('Chart'), image: t('Picture'), divider: t('Divider') }[b?.kind] ?? t('Block');
  const words = b?.text ?? b?.caption ?? b?.chart?.title ?? b?.alt ?? '';
  return words ? `${kind}: ${cut(words, 40)}` : kind;
}

function payload() {
  const items = picks.slice(0, PICK_ITEMS).map((p) => {
    const it = { kind: p.kind };
    if (p.kind === 'mark') it.mark = p.mark;
    else if (p.kind === 'stroke') {
      it.stroke = p.stroke;
      // 화면에서 그 선이 지나는 블록들. 논리는 블록의 크기를 모르므로 화면이 알린다
      const st = strokeById(p.stroke);
      const box = st ? strokeBox(noteEl, st) : null;
      if (box) it.over = blocksOver(noteEl, box);
    } else it.block = p.block;
    if (p.kind === 'block') {
      const be = blockEl(p.block);
      // 블록의 화면 크기. AI 가 그 블록에 선을 그릴 때 쓴다
      if (be) { const b = blockBox(be); it.size = [Math.round(b.w), Math.round(b.h)]; }
    }
    if (p.kind === 'text' || p.kind === 'math') Object.assign(it, { from: p.from, to: p.to, quote: p.quote.slice(0, PICK_QUOTE) });
    if (p.row !== undefined) it.row = p.row;
    if (p.column !== undefined) it.column = p.column;
    const be = p.block ? blockEl(p.block) : null;
    if (be?.dataset.error && (p.kind === 'block' || p.kind === 'math')) it.error = be.dataset.error.slice(0, 500);
    return it;
  });
  const out = { format: SELECTION_FORMAT, rev: concept.base, items };
  if (picks.length > PICK_ITEMS) out.more = picks.length - PICK_ITEMS;
  return out;
}
function records(p) {
  const ids = new Set();
  for (const it of p.items) ids.add(it.mark ?? it.stroke ?? it.block);
  for (const it of p.items) for (const b of it.over ?? []) ids.add(b);
  if (!ids.size && model.note) ids.add(model.note);
  return [...ids];
}

const canTalk = () => Boolean(caps.conceptSelection) && !readOnly() && Boolean(concept);
const canWrite = () => !readOnly() && Boolean(concept);

function drawTalk() {
  const has = picks.length > 0;
  const show = has && canTalk() && !pen.isOn();
  talkEl.hidden = !show;
  if (!show) return;
  const labels = picks.map(pickLabel);
  const mine = myPicked().length;
  const del = byId('talkDelete');
  del.hidden = !mine || !canWrite();
  del.title = mine === 1 ? t('Delete my selected drawing') : t('Delete my {n} selected drawings', { n: num(mine) });
  del.setAttribute('aria-label', del.title);
  byId('talkCount').textContent = labels.length === 1 ? labels[0] : t('{n} selected', { n: num(labels.length) });
  byId('talkCount').title = labels.join('\n');
  placeTalk();
}

/**
 * 고른 곳 옆(아래)에 말하는 칸을 둔다. 칸은 #page 안에 있어(노트를 줄여 보여도 칸은 줄지 않는다) #page 의 좌표로 두고, 노트와 함께 움직인다.
 */
function placeTalk() {
  const pr = pageEl.getBoundingClientRect();
  const base = { left: pr.left + pageEl.clientLeft - pageEl.scrollLeft, top: pr.top + pageEl.clientTop - pageEl.scrollTop };
  let box = null;
  const last = picks[picks.length - 1];
  if (last) {
    const { els, rects } = pickTargets(last);
    const all = [...rects, ...els.flatMap((e) => [...(e.getClientRects?.() ?? [])])].filter((r) => r.width || r.height);
    if (all.length) {
      const r = all[all.length - 1];
      box = { left: Math.min(...all.map((x) => x.left)) - base.left, bottom: r.bottom - base.top };
    }
  }
  if (!box) box = { left: noteEl.getBoundingClientRect().left - base.left + 24, bottom: pageEl.scrollTop + 24 };
  const w = talkEl.offsetWidth || 380;
  const left = Math.max(pageEl.scrollLeft + 8, Math.min(box.left, pageEl.scrollLeft + pageEl.clientWidth - w - 8));
  talkEl.style.left = `${Math.round(left)}px`;
  talkEl.style.top = `${Math.round(box.bottom + 8)}px`;
}

async function share() {
  if (!concept || !canTalk() || picks.length === 0) return;
  const said = saidEl.value.trim();
  if (said === '') { toast(t('Write what you want the AI to do'), true); saidEl.focus(); return; }
  const p = payload();
  try {
    const res = await call('shareSelection', { base: p.rev, role: 'change', said, payload: p, records: records(p) });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? t('Could not send the selection'), true); return; }
    if (saidEl.value.trim() === said) saidEl.value = '';
    toast(p.more ? t('{n} places did not fit and were left out. The AI is told.', { n: num(p.more) }) : t('Sent to the AI ({id})', { id: res.selection }));
  } catch (err) {
    toast(err.message, true);
  }
}
saidEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void share(); }
  else if (ev.key === 'Escape') setPicks([]);
});
byId('talkSend').addEventListener('click', () => void share());
byId('talkClear').addEventListener('click', () => { setPicks([]); });
byId('talkDelete').addEventListener('click', () => void deleteMine());

/** 고른 것 가운데 사람의 층의 선을 지운다(조작 하나라 되돌리기 한 번에 돌아온다). AI 의 선은 사람이 지우지 않는다. */
async function deleteMine() {
  const ids = myPicked();
  if (!ids.length || !canWrite()) return;
  const res = await send([{ op: 'stroke.remove', input: { layer: 'me', strokes: ids } }]);
  if (res) toast(ids.length === 1 ? t('Deleted 1 drawing') : t('Deleted {n} drawings', { n: num(ids.length) }));
}

// 고르기만 하고 보내지 않은 것도 AI 가 read_selection 으로 읽게 호스트에 알린다. 고른 것이나 기준이 바뀔 때만 보낸다
let pickSent = '';
function syncPick() {
  if (!caps.conceptPick || readOnly() || !concept) return;
  const p = picks.length ? payload() : null;
  const key = p ? JSON.stringify(p) : '';
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p ? { base: p.rev, payload: p, records: records(p) } : null).catch(() => {});
}

// ---- 펜(공유 모듈 packages/mark-pen)과 사람의 층 ----

/**
 * 노트 안의 px 로 옮긴다. 노트가 줄어 보이면(휴대폰에서 쪽을 화면 너비에 맞추거나 확대를 바꾼 때) 화면의 px 를 그 비율로 나눈다.
 * 노트의 너비는 늘 800px 라 offsetWidth 와 화면의 너비를 견주면 비율이 나온다.
 */
function toNote(x, y) {
  const r = noteEl.getBoundingClientRect();
  const k = noteEl.offsetWidth ? r.width / noteEl.offsetWidth : 1;
  return [(x - r.left) / (k || 1), (y - r.top) / (k || 1)];
}

const pen = createMarkPen({
  host: sheetEl,
  toContent: toNote,
  // 펜의 층은 #sheet 안에 있어 노트와 같은 배율로 줄어든다. 그래서 #sheet 안의 px 를 준다
  toScreen: ([x, y]) => [x + noteEl.offsetLeft, y + noteEl.offsetTop],
  lang: 'en',
  notify: (text, bad) => toast(text, bad),
});

/** 펜의 작은 창의 글 가운데 "표시는 저장되지 않는다" 는 노트에서 맞지 않으므로 노트의 글로 바꾸고, 펜의 [표시 지우기] 는 감춘다(그린 것은 바로 저장된다). */
function fitPen() {
  const box = pen.button();
  const btn = box.querySelector('[data-mark-pen="button"]');
  btn.title = t('Pen: draw on the note. Each line you draw is saved in your layer');
  btn.setAttribute('aria-label', t('Pen'));
  box.querySelector('[data-mark-pen="panel"]')?.setAttribute('aria-label', t('Pen'));
  const note = box.querySelector('.mp-note');
  if (note) {
    note.textContent = t('Esc ends drawing. Each line is saved in your layer; Ctrl+Z takes it back.');
    note.title = t('Each line you draw is saved in your layer of the note. Select a line to send it to the AI or to delete it. The layers button hides or clears your layer.');
  }
  const clear = box.querySelectorAll('.mp-side [role="group"] button')[2];
  if (clear) clear.hidden = true;
}

let strokeQueue = Promise.resolve();
let pendingNo = 0;
const r1 = (v) => Math.round(v * 10) / 10 || 0;

/** 펜이 마친 선 하나를 사람의 층에 저장한다. 첫 점 아래의 블록에 붙이고 점은 그 블록의 왼쪽 위에서 잰다. 저장은 차례대로 한다. */
function keepStroke(m) {
  if (!canWrite()) { toast(t('Drawings can be saved while this screen is open for your work'), true); return; }
  const b = blockUnder(noteEl, m.points[0]);
  if (!b) { toast(t('There is nothing on the note to draw on yet'), true); return; }
  const stroke = {
    block: b.id,
    points: m.points.map(([x, y]) => [r1(x - b.x), r1(y - b.y)]),
    color: m.color,
    width: Math.min(40, Math.max(0.5, r1(m.width))),
    mode: m.kind === 'polyline' ? 'lines' : 'free',
    closed: Boolean(m.closed),
    created: new Date().toISOString(),
  };
  const shown = { id: `pending-${(pendingNo += 1)}`, layer: 'me', lost: false, ...stroke };
  pending.push(shown);
  if (!layers.me) setLayer('me', true);
  else { drawLayer(); drawBar(); }
  strokeQueue = strokeQueue.then(async () => {
    await send([{ op: 'stroke.add', input: { layer: 'me', strokes: [stroke] } }]);
    pending = pending.filter((x) => x !== shown);
    drawLayer();
    drawBar();
    paintPicks();
  });
}

let taking = false;
pen.onChange(() => {
  // 펜은 선을 화면에만 지니므로, 선이 생기면 받아 저장하고 펜의 것은 지운다
  if (!taking && pen.count()) {
    taking = true;
    const got = pen.marks({ over: false });
    pen.clear();
    taking = false;
    for (const m of got) keepStroke(m);
  }
  drawTalk();
  syncPick();
});

/** 층 하나를 보이거나 감춘다. 보기 값이라 작업에 들지 않는다. 감춘 층의 고른 선은 푼다. */
function setLayer(name, on) {
  layers = { ...layers, [name]: Boolean(on) };
  layersStore?.set({ ...layers });
  const keep = picks.filter((p) => p.kind !== 'stroke' || layers[strokeById(p.stroke)?.layer] !== false);
  draw();
  if (keep.length !== picks.length) setPicks(keep);
  if (panels.layers) drawLayers();
}

// ---- AI 가 보인 곳(show_on_screen) ----

onEvent('show', (d) => {
  const s = showRead(d, showSeen);
  if (!s) return;
  aiShow = s;
  paintPicks();
  const first = s.targets.map((id) => blockEl(id) ?? strokeEls.get(id) ?? marginEl.querySelector(`.card[data-mark="${CSS.escape(id)}"]`) ?? (model.marks.find((m) => m.id === id) ? blockEl(model.marks.find((m) => m.id === id).block) : null)).find(Boolean);
  if (first) first.scrollIntoView({ block: 'center' });
  else {
    const out = model.outputs.find((o) => s.targets.includes(o.id));
    if (out) toast(out.name);
  }
});
onEvent('show-clear', (d) => {
  if (showClears(d, aiShow)) { aiShow = null; paintPicks(); }
});
onEvent('change', (d) => refresh(typeof d.rev === 'string' ? d.rev : null));
document.addEventListener('click', (ev) => {
  if (!aiShow) return;
  const tg = ev.target instanceof Element ? ev.target : null;
  if (tg?.closest('.ai-show')) return;
  tell('show-clear', { id: aiShow.id });
  aiShow = null;
  paintPicks();
}, true);

// ---- 보내기, 위의 버튼들, 메뉴 ----

let lastOwn = null;
async function send(steps, quiet = false) {
  if (!concept) return null;
  let base = concept.base;
  if (lastOwn && seq(lastOwn) > seq(base)) base = lastOwn;
  let res;
  try {
    res = await call('applyOperation', { base, steps });
  } catch (err) {
    toast(err.message, true);
    return null;
  }
  if (!res?.ok) {
    if (!quiet) toast(res?.summary ?? res?.error ?? t('The change was not saved'), true);
    await refresh();
    return null;
  }
  lastOwn = res.revision;
  await refresh(res.revision);
  return res;
}

const save = makeSave({
  model: () => model,
  caps: () => caps,
  title: noteTitle,
  readOnly,
  send,
  refresh: () => refresh(),
  pictures: () => loadPictures(),
  pics,
  byId: blockById,
  layers: () => layers,
});

function drawMenu() {
  menuEl.hidden = !panels.menu;
  byId('saveBtn').setAttribute('aria-expanded', String(panels.menu));
  if (!panels.menu) return;
  menuEl.replaceChildren(...save.rows(() => { panels.menu = false; drawMenu(); }));
  const r = byId('saveBtn').getBoundingClientRect();
  menuEl.style.top = `${r.bottom + 4}px`;
  menuEl.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
}

let clearArmed = 0; // [내 그림 모두 지우기] 를 한 번 누른 시각. 4초 안에 다시 누르면 지운다

/** 층 메뉴: 층마다 보이기, 블록을 잃은 선의 수, 내 그림 지우기. */
function drawLayers() {
  layersEl.hidden = !panels.layers;
  byId('layersBtn').setAttribute('aria-expanded', String(panels.layers));
  if (!panels.layers) return;
  const count = (layer, lost) => model.strokes.filter((x) => x.layer === layer && Boolean(x.lost) === lost).length;
  const check = (name, label) => {
    const box = el('input', { type: 'checkbox', 'data-layer': name, on: { change: (ev) => setLayer(name, ev.target.checked) } });
    box.checked = layers[name] !== false;
    return el('label', { class: 'm-check' }, box, label);
  };
  const mine = count('me', false) + count('me', true);
  const lostAi = count('ai', true);
  const lostMe = count('me', true);
  const write = canWrite();
  const armed = Date.now() - clearArmed < 4000;
  const rows = [
    el('p', { class: 'm-head' }, t('Drawing layers')),
    check('ai', t('Drawings by the AI ({n})', { n: num(count('ai', false)) })),
    check('me', t('My drawings ({n})', { n: num(count('me', false)) })),
    lostAi + lostMe > 0 && el('p', { class: 'm-note' }, lostAi + lostMe === 1 ? t('1 drawing lost its block, because the block was removed. It is not shown.') : t('{n} drawings lost their block, because the block was removed. They are not shown.', { n: num(lostAi + lostMe) })),
    write && lostMe > 0 && el('button', { type: 'button', role: 'menuitem', 'data-act': 'lost', on: { click: () => void removeMine(model.strokes.filter((x) => x.layer === 'me' && x.lost).map((x) => x.id)) } }, t('Delete my drawings that lost their block ({n})', { n: num(lostMe) })),
    write && mine > 0 && el('button', { type: 'button', role: 'menuitem', class: armed ? 'warn' : '', 'data-act': 'clear', on: { click: () => void clearMine() } }, armed ? t('Press again to delete all {n} of my drawings', { n: num(mine) }) : t('Delete all my drawings')),
    el('p', { class: 'm-note' }, t('Your drawings are saved in the note. The AI reads them but does not change them.')),
  ];
  layersEl.replaceChildren(...rows.filter(Boolean));
  const r = byId('layersBtn').getBoundingClientRect();
  layersEl.style.top = `${r.bottom + 4}px`;
  layersEl.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
}

async function removeMine(ids) {
  if (!ids.length || !canWrite()) return;
  const res = await send([{ op: 'stroke.remove', input: { layer: 'me', strokes: ids } }]);
  if (res) toast(ids.length === 1 ? t('Deleted 1 drawing') : t('Deleted {n} drawings', { n: num(ids.length) }));
  if (panels.layers) drawLayers();
}

/** 내 층을 비운다. 한 번 누르면 묻고(버튼의 글이 바뀐다), 4초 안에 다시 누르면 지운다. 창(alert, confirm)은 쓰지 않는다. */
async function clearMine() {
  if (!canWrite()) return;
  if (Date.now() - clearArmed >= 4000) {
    clearArmed = Date.now();
    drawLayers();
    setTimeout(() => { if (panels.layers) drawLayers(); }, 4100);
    return;
  }
  clearArmed = 0;
  const n = model.strokes.filter((x) => x.layer === 'me').length;
  const res = await send([{ op: 'stroke.clear', input: { layer: 'me' } }]);
  if (res) toast(n === 1 ? t('Deleted 1 drawing') : t('Deleted {n} drawings', { n: num(n) }));
  if (panels.layers) drawLayers();
}

const HELP = () => [
  ['h2', t('Read, select, then tell the AI')],
  ['p', t('The AI writes this note and corrects it. You do not edit it yourself: you accept or dismiss each correction, and you tell the AI what to change.')],
  ['ul',
    t('Click a paragraph, heading, formula, table, chart or picture to select it.'),
    t('Drag over a few words to select just those words.'),
    t('Click a formula, then drag over part of its LaTeX shown under it to select that part.'),
    t('Click a table cell; click it again for its row. Click a row number or a column name for the whole row or column.'),
    t('Click a bar, point or slice of a chart to select that value.'),
    t('Ctrl-click (Cmd-click on a Mac) adds or removes, and Shift-click selects the blocks in between.'),
    t('Use the pen to draw on the note with a finger, a stylus or the mouse. Each line is saved in your layer; select it to send it to the AI, and press Delete to remove it.'),
    t('Write what should change in the box next to the selection and press Enter or Send. Esc clears the selection.')],
  ['h2', t('Corrections')],
  ['p', t('The AI marks corrections in color on the note and as numbered cards in the margin. Accept applies a replace, insert or delete to the note; Dismiss closes it. A correction that lost its place can only be dismissed.')],
  ['h2', t('Drawing layers')],
  ['p', t('The note has two drawing layers: the AI draws arrows and circles on its layer, and what you draw with the pen goes to your layer. The layers button shows or hides each layer and clears yours.')],
  ['p', t('Save the note as an HTML page that opens on its own (it also fits in another page) or as a PNG picture, with or without the corrections and drawings.')],
];
function drawHelp() {
  helpEl.hidden = !panels.help;
  byId('helpBtn').setAttribute('aria-pressed', String(panels.help));
  if (!panels.help) return;
  helpEl.replaceChildren(...HELP().map(([tag, ...rest]) => (tag === 'ul' ? el('ul', {}, rest.map((x) => el('li', {}, x))) : el(tag, {}, rest[0]))));
}

byId('marksBtn').addEventListener('click', () => { showMarks = !showMarks; draw(); });
byId('saveBtn').addEventListener('click', (ev) => { ev.stopPropagation(); panels.menu = !panels.menu; drawMenu(); });
byId('layersBtn').addEventListener('click', (ev) => { ev.stopPropagation(); panels.layers = !panels.layers; drawLayers(); });
byId('helpBtn').addEventListener('click', (ev) => { ev.stopPropagation(); panels.help = !panels.help; drawHelp(); });
document.addEventListener('click', (ev) => {
  const tg = ev.target instanceof Element ? ev.target : null;
  // 메뉴 안의 버튼이 누르는 동안 메뉴를 다시 그리면(내 그림 모두 지우기의 첫 누름) 눌린 버튼은 문서에서 빠져 있다. 바깥을 누른 것이 아니다
  if (tg && !tg.isConnected) return;
  if (panels.menu && !tg?.closest('#menu, #saveBtn')) { panels.menu = false; drawMenu(); }
  if (panels.help && !tg?.closest('#help, #helpBtn')) { panels.help = false; drawHelp(); }
  if (panels.layers && !tg?.closest('#layers, #layersBtn')) { panels.layers = false; drawLayers(); }
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !pen.isOn()) {
    if (panels.menu || panels.help || panels.layers) { panels.menu = false; panels.help = false; panels.layers = false; drawMenu(); drawHelp(); drawLayers(); return; }
    if (picks.length && !ev.target?.closest?.('input, textarea, select')) { setPicks([]); return; }
  }
  // 고른 내 선을 Delete(또는 Backspace)로 지운다. 글 칸 안의 키와 펜을 쓰는 중의 키는 그쪽의 것이다
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && !pen.isOn() && myPicked().length && !ev.target?.closest?.('input, textarea, select, [contenteditable]')) {
    ev.preventDefault();
    void deleteMine();
    return;
  }
  // 되돌리기와 다시 하기는 호스트에 넘긴다. 글 칸 안에서는 그 칸의 것이다
  if (readOnly() || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.isComposing || ev.target?.closest?.('input, textarea, select, [contenteditable]')) return;
  const key = String(ev.key).toLowerCase();
  const redo = (key === 'z' && ev.shiftKey) || (key === 'y' && !ev.shiftKey);
  if (key !== 'z' && !redo) return;
  ev.preventDefault();
  call(redo ? 'redo' : 'undo').catch((err) => toast(err.message, true));
});
window.addEventListener('resize', () => { fitPage(); if (concept) { drawMargin(); drawLayer(); paintPicks(); if (!talkEl.hidden) placeTalk(); pen.redraw(); } });
// 글꼴과 그림이 늦게 들어와 블록의 높이가 바뀌면 선을 블록의 새 자리에 다시 그린다
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => { if (concept) { drawLayer(); paintPicks(); } }).observe(noteEl);
  // 쪽의 높이가 바뀌면 줄인 쪽이 차지하는 높이도 다시 맞추고, 틀의 너비가 바뀌면 비율을 다시 정한다
  const fitWatch = new ResizeObserver(() => fitPage());
  fitWatch.observe(sheetEl);
  fitWatch.observe(pageEl);
}

/** 화면의 글을 언어에 맞춘다. 본문의 고정 글(page.html)은 영어로 적혀 있고 여기서 바꾼다. */
function applyLanguage(language) {
  setLang(language);
  pen.setLang(language === 'ko' ? 'ko' : 'en');
  fitPen();
  document.documentElement.lang = language === 'ko' ? 'ko' : 'en';
  byId('layersBtn').title = t('Drawing layers');
  byId('layersBtn').setAttribute('aria-label', t('Drawing layers'));
  layersEl.setAttribute('aria-label', t('Drawing layers'));
  byId('bar').setAttribute('aria-label', t('Note tools'));
  byId('saveBtn').title = t('Save as an HTML page or a PNG picture');
  byId('saveBtn').setAttribute('aria-label', t('Save'));
  byId('helpBtn').title = t('How to use this screen');
  byId('helpBtn').setAttribute('aria-label', t('Help'));
  helpEl.setAttribute('aria-label', t('How to use this screen'));
  marginEl.setAttribute('aria-label', t('Corrections in the margin'));
  talkEl.setAttribute('aria-label', t('Tell the AI about what you selected'));
  saidEl.placeholder = t('What should change here?');
  saidEl.setAttribute('aria-label', t('Your words to the AI'));
  byId('talkSend').textContent = t('Send');
  byId('talkClear').title = t('Clear the selection (Esc)');
  byId('talkClear').setAttribute('aria-label', t('Clear the selection'));
}

byId('tools').append(pen.button());
fitPen();

// supports 의 show: 호스트가 AI 가 보인 곳(show, show-clear)을 넘긴다
tell('ready', { rendered: true, supports: ['show'] });

// 읽기만 하는 보조 보기는 capabilities().edit 가 거짓이다. 시작할 때 한 번 읽는다
call('capabilities', {}).then((cap) => {
  caps = cap ?? {};
  if (cap && cap.edit === false) canEdit = false;
  applyLanguage(caps.language);
  if (caps.viewState === true) {
    const store = viewStore(call);
    pen.setStorage(store('markPen'));
    layersStore = store('layers');
    layersStore.get().then((v) => {
      if (!v || typeof v !== 'object') return;
      layers = { ai: v.ai !== false, me: v.me !== false };
      if (concept) draw();
    }).catch(() => {});
  }
  if (concept) apply(concept);
  else drawBar();
}).catch(() => {});

// 시험과 check 가 쓰는 것(화면의 상태를 읽기만 한다)
window.__note = { picks: () => picks, payload: () => (concept ? payload() : null), model: () => model, numbers: () => Object.fromEntries(numberMarks(model.marks, model.blocks)), layers: () => layers, pending: () => pending.length };
