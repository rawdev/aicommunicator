// Markdown 화면. 문서를 그려 보이고, 사람이 고른 곳을 AI 에게 보낸다(draft_plugin_markdown.md 4절). 사람은 글을 고치지 않는다.
// 문서 읽기는 논리와 같은 src/md.js 다. 그래서 화면의 블록 번호(data-b)와 줄 번호가 논리의 것과 같다.
import { mdLines, mdModel, mdParser } from '../src/md.js';
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { mathHtml, renderHtml, useRules } from './render.js';
import { fillDiagram, itemAt, itemElement, renderMermaid, sourceOfBox } from './diagram.js';
import { pickKey, pickLabel, pickLines, selectionPayload } from './pick.js';
import { makeSave } from './save.js';
import { call, onEvent, tell } from './host.js';
import { byId, el, esc, many, num, toast } from './dom.js';

const md = mdParser();
useRules(md);

const docEl = byId('doc');
const pageEl = byId('page');
const outlineEl = byId('outline');
const sourceEl = byId('source');
const talkEl = byId('talk');
const saidEl = byId('talkSaid');
const menuEl = byId('menu');
const helpEl = byId('help');
const confirmEl = byId('confirm');
const problemEl = byId('problem');

let caps = {};
let canEdit = true;
let concept = null;
let drawPending = false;
let doc = { id: null, title: '', text: '', files: {}, outputs: [] };
let model = mdModel('', md);
let firstDraw = true;
let picks = [];
let anchor = null;               // Shift 로 고를 때의 시작 블록
let lastChanged = null;          // 마지막으로 바뀐 줄 [from, to](지금 글의 줄 번호). AI 가 show_on_screen 으로 문서를 가리키면 이곳을 보인다
let drawErrors = new Map();      // 그리지 못한 Mermaid 그림과 수식. 블록 번호 → 오류
let aiShow = null;
const showSeen = [];
const panels = { outline: false, source: false, help: false, menu: false };
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const mermaidTheme = () => (darkQuery.matches ? 'dark' : 'default');

const readOnly = () => !canEdit || Boolean(concept && concept.editing && concept.instance && concept.editing.id !== concept.instance);
const docTitle = () => doc.title || model.headings.find((h) => h.level === 1)?.text || model.headings[0]?.text || 'Document';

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

/** 두 글에서 바뀐 줄(새 글의 줄 번호). 같으면 null. */
function changedLines(before, after) {
  let a = 0;
  while (a < before.length && a < after.length && before[a] === after[a]) a += 1;
  if (a === before.length && a === after.length) return null;
  let z = 0;
  while (z < before.length - a && z < after.length - a && before[before.length - 1 - z] === after[after.length - 1 - z]) z += 1;
  const from = a + 1;
  const to = after.length - z;
  return to >= from ? [from, to] : [Math.max(1, from - 1), Math.min(Math.max(1, after.length), from)];
}

/** 글이 바뀐 뒤에도 고른 것이 같은 곳을 가리키게 한다. 같은 종류와 같은 원문의 블록 중 가장 가까운 것으로 옮기고, 없으면 뺀다. */
function remapPicks(old, next) {
  const same = (b) => {
    const ob = old.blocks[b];
    if (!ob) return null;
    const text = old.lines.slice(ob.from - 1, ob.to).join('\n');
    let best = null;
    for (const [i, nb] of next.blocks.entries()) {
      if (nb.kind !== ob.kind || nb.inline !== ob.inline || nb.column !== ob.column || nb.tex !== ob.tex || nb.src !== ob.src) continue;
      if (next.lines.slice(nb.from - 1, nb.to).join('\n') !== text) continue;
      if (best === null || Math.abs(nb.from - ob.from) < Math.abs(next.blocks[best].from - ob.from)) best = i;
    }
    return best;
  };
  const out = [];
  for (const p of picks) {
    if (p.type === 'source-lines') {
      const want = old.lines.slice(p.from - 1, p.to).join('\n');
      if (next.lines.slice(p.from - 1, p.to).join('\n') === want) out.push(p);
      continue;
    }
    if (p.type === 'text') {
      const b1 = same(p.b1);
      const b2 = same(p.b2);
      if (b1 !== null && b2 !== null) out.push({ ...p, b1, b2 });
      continue;
    }
    const b = same(p.b);
    if (b === null) continue;
    if (p.type === 'section' && !next.headings.some((h) => h.b === b)) continue;
    out.push({ ...p, b });
  }
  picks = out;
  if (anchor !== null) anchor = same(anchor);
}

function apply(c) {
  const body = c.withOthers ?? c.body ?? {};
  const text = typeof body.text === 'string' ? body.text : '';
  const changed = text !== doc.text || firstDraw;
  const next = { id: typeof body.doc === 'string' ? body.doc : null, title: typeof body.title === 'string' ? body.title : '', text, files: body.files && typeof body.files === 'object' ? body.files : {}, outputs: Array.isArray(body.outputs) ? body.outputs : [] };
  if (changed) {
    const old = model;
    model = mdModel(text, md);
    lastChanged = firstDraw ? null : changedLines(mdLines(doc.text), model.lines);
    remapPicks(old, model);
    // 빈 문서에 처음 쓴 글은 모두 새것이라 칠하지 않는다
    const flash = !firstDraw && doc.text !== '';
    doc = next;
    drawDoc(flash);
    firstDraw = false;
  } else {
    const filesChanged = JSON.stringify(next.files) !== JSON.stringify(doc.files);
    doc = next;
    if (filesChanged) fillPictures();
  }
  drawBar();
  drawOutline();
  drawSource();
  marks();
  drawTalk();
  if (panels.menu) drawMenu();
  if (drawPending && typeof c.renderToken === 'string') {
    tell('rendered', { token: c.renderToken });
    drawPending = false;
  }
  syncPick();
}

// ---- 그리기 ----

let rootEls = [];   // 문서 바로 아래 블록들의 { b, from, to, el }. 줄로 블록을 찾고 함께 움직일 때 쓴다

function drawDoc(flash) {
  docEl.innerHTML = renderHtml(md, model);
  // 수식은 그리면서 오류를 안다(KaTeX 의 답은 render.js 가 기억해 두어 다시 묻는 값은 싸다). 그림의 오류는 fillDiagrams 가 넣는다
  drawErrors = new Map();
  for (const [b, x] of model.blocks.entries()) {
    if (x.kind !== 'math') continue;
    const e = mathHtml(x.tex ?? '', Boolean(x.display)).error;
    if (e) drawErrors.set(b, e);
  }
  const empty = byId('empty');
  empty.hidden = doc.text !== '';
  empty.textContent = readOnly() ? 'The document is empty.' : 'The document is empty. Ask the AI to write it, or open a .md file with the open button at the top right.';
  rootEls = [];
  for (const [b, block] of model.blocks.entries()) {
    if (block.parent !== -1) continue;
    const e = docEl.querySelector(`[data-b="${b}"]`);
    if (e) rootEls.push({ b, from: block.from, to: block.to, el: e.closest('.table-wrap') ?? e });
  }
  fillPictures();
  fillDiagrams();
  if (flash && lastChanged) for (const r of rootsIn(lastChanged)) r.el.classList.add('changed');
}

/** 줄 범위에 걸친 바깥 블록들. */
const rootsIn = ([from, to]) => rootEls.filter((r) => r.to >= from && r.from <= to);

const pictures = new Map(); // 파일 id → 읽은 답(Promise)
function fillPictures() {
  for (const p of docEl.querySelectorAll('.pic[data-file]')) {
    const file = p.getAttribute('data-file');
    const facts = doc.files[file];
    const note = (text) => {
      p.classList.add('missing');
      p.replaceChildren(el('span', { class: 'pic-note' }, text));
    };
    if (facts?.missing || (facts && facts.kind !== 'image')) {
      note(`${p.getAttribute('data-alt') || 'Picture'} (${facts?.missing ? `${file} is not a file of this work` : `${file} is not a picture`})`);
      continue;
    }
    if (!caps.files || p.querySelector('img')) continue;
    if (!pictures.has(file)) pictures.set(file, call('readFile', { file }).catch(() => null));
    pictures.get(file).then((r) => {
      if (!p.isConnected) return;
      if (r?.ok && typeof r.dataUrl === 'string' && /^data:image\//.test(r.dataUrl)) {
        const img = el('img', { src: r.dataUrl, alt: p.getAttribute('data-alt') ?? '', ...(r.width ? { width: r.width, height: r.height } : {}) });
        p.replaceChildren(img);
      } else note(`${p.getAttribute('data-alt') || 'Picture'} (${r?.summary ?? `${file} cannot be shown`})`);
    });
  }
}

function fillDiagrams() {
  const theme = mermaidTheme();
  for (const box of docEl.querySelectorAll('.mmd[data-b]')) {
    const b = Number(box.dataset.b);
    const source = sourceOfBox(box);
    box.dataset.source = source;
    renderMermaid(source, theme).then((r) => {
      if (!box.isConnected) return;
      fillDiagram(box, source, r);
      if (r.error) drawErrors.set(b, r.error);
      else drawErrors.delete(b);
      marks();
      drawBar();
    });
  }
}
darkQuery.addEventListener('change', () => { if (concept) drawDoc(false); marks(); });

function drawBar() {
  byId('docTitle').textContent = doc.text === '' && !doc.title ? '' : docTitle();
  byId('openBtn').hidden = readOnly() || !caps.files || caps.files.addFile === undefined;
  byId('saveBtn').hidden = !caps.files;
  drawStatus();
}
function drawStatus() {
  const s = byId('status');
  if (s.textContent && /^(Opening|Saving|Making)/.test(s.textContent)) return;
  const bad = drawErrors.size;
  s.textContent = doc.text === '' ? '' : `${many(model.lines.length, 'line')}${bad ? `, ${many(bad, 'part')} not drawn` : ''}`;
  s.title = bad ? 'Some diagrams or math cannot be drawn. Select them to send the error to the AI.' : '';
}

// ---- 목차와 원문 ----

function drawOutline() {
  outlineEl.hidden = !panels.outline;
  byId('outlineBtn').setAttribute('aria-pressed', String(panels.outline));
  if (!panels.outline) return;
  const picked = new Set(picks.filter((p) => p.type === 'section').map((p) => p.b));
  const top = Math.min(6, ...model.headings.map((h) => h.level));
  const rows = model.headings.map((h) => el('button', {
    type: 'button', class: `o${picked.has(h.b) ? ' picked' : ''}`, style: `padding-left:${12 + (h.level - top) * 14}px`, title: `${h.text}: lines ${h.from} to ${h.end}. Click to select this section, Ctrl or Cmd to add it`,
    on: { click: (ev) => { pickSection(h.b, ev); scrollToLine(h.from); } },
  }, el('span', { class: 'ol' }, `L${h.from}`), h.text || '(empty heading)'));
  outlineEl.replaceChildren(el('div', { class: 'o-head' }, model.headings.length ? 'Click a heading to select its section' : ''), ...(rows.length ? rows : [el('div', { class: 'o-none' }, 'No headings')]));
}

let sourceDrawn = null; // 원문 칸에 그린 글
function drawSource() {
  sourceEl.hidden = !panels.source;
  byId('sourceBtn').setAttribute('aria-pressed', String(panels.source));
  if (!panels.source || sourceDrawn === doc.text) return;
  sourceDrawn = doc.text;
  sourceEl.innerHTML = model.lines.map((x, i) => `<div class="sl" data-l="${i + 1}"><span class="sn" title="Select line ${i + 1}; drag to select more lines">${i + 1}</span><span class="st">${esc(x) || ' '}</span></div>`).join('');
  syncFromPage();
}

const lineEl = (n) => sourceEl.querySelector(`.sl[data-l="${n}"]`);

/** 문서에서 그 줄을 품은(없으면 그 뒤의) 바깥 블록으로 옮긴다. */
function scrollToLine(line) {
  const r = rootEls.find((x) => x.to >= line) ?? rootEls[rootEls.length - 1];
  if (!r) return;
  syncing = Date.now();
  pageEl.scrollTo({ top: Math.max(0, r.el.offsetTop - 12) });
  if (panels.source) lineEl(line)?.scrollIntoView({ block: 'start' });
}

// 문서와 원문이 함께 움직인다. 한쪽을 움직이면 다른 쪽을 맞추고, 그 움직임이 되돌아오지 않게 잠깐 막는다
let syncing = 0;
function syncFromPage() {
  if (!panels.source || Date.now() - syncing < 120) return;
  const top = pageEl.scrollTop;
  const r = rootEls.find((x) => x.el.offsetTop + x.el.offsetHeight > top);
  if (!r) return;
  const part = r.el.offsetHeight > 0 ? Math.max(0, Math.min(1, (top - r.el.offsetTop) / r.el.offsetHeight)) : 0;
  const line = Math.round(r.from + part * (r.to - r.from));
  const target = lineEl(line);
  if (!target) return;
  syncing = Date.now();
  sourceEl.scrollTop = Math.max(0, target.offsetTop - 8);
}
function syncFromSource() {
  if (Date.now() - syncing < 120) return;
  const top = sourceEl.scrollTop;
  const rows = sourceEl.children;
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].offsetTop + rows[mid].offsetHeight <= top) lo = mid + 1;
    else hi = mid;
  }
  const line = lo + 1;
  const r = rootEls.find((x) => x.to >= line);
  if (!r) return;
  const part = r.to > r.from ? (line - r.from) / (r.to - r.from + 1) : 0;
  syncing = Date.now();
  pageEl.scrollTop = Math.max(0, r.el.offsetTop + part * r.el.offsetHeight - 8);
}
pageEl.addEventListener('scroll', syncFromPage, { passive: true });
sourceEl.addEventListener('scroll', syncFromSource, { passive: true });

// ---- 고르기 ----

const mod = (ev) => ev.ctrlKey || ev.metaKey;
const blockOf = (b) => model.blocks[b];

function isSelfOrAncestor(a, b) {
  for (let x = b; x !== -1 && x !== undefined; x = model.blocks[x]?.parent) if (x === a) return true;
  return false;
}
const chain = (b) => {
  const out = [];
  for (let x = b; x !== -1 && x !== undefined; x = model.blocks[x]?.parent) out.push(x);
  return out;
};

/** a 에서 b 까지 이어진 블록들. 둘의 가장 가까운 공통 바깥 블록 바로 아래의 블록들 중 그 사이의 것이다. */
function blocksBetween(a, b) {
  const ca = chain(a);
  const cb = chain(b);
  const common = ca.find((x) => cb.includes(x)) ?? -1;
  if (common === a || common === b) return [common];
  const ka = ca[ca.indexOf(common) - 1] ?? ca[ca.length - 1];
  const kb = cb[cb.indexOf(common) - 1] ?? cb[cb.length - 1];
  const [lo, hi] = ka < kb ? [ka, kb] : [kb, ka];
  const out = [];
  for (let i = lo; i <= hi; i += 1) if (model.blocks[i].parent === common && !model.blocks[i].inline) out.push(i);
  return out;
}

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

/** 블록을 누른다. 그냥 누르면 가장 안쪽 블록, 같은 곳을 다시 누르면 한 단계 바깥 블록, Ctrl(Cmd)은 더하고 빼기, Shift 는 이어진 블록들이다. */
function pickBlock(b, ev) {
  if (ev.shiftKey && anchor !== null && model.blocks[anchor]) {
    const range = blocksBetween(anchor, b).map((x) => ({ type: 'block', b: x }));
    setPicks(mod(ev) ? [...picks, ...range] : range);
    return;
  }
  if (mod(ev)) {
    anchor = b;
    toggle({ type: 'block', b });
    return;
  }
  const one = picks.length === 1 && picks[0].type === 'block' ? picks[0].b : null;
  if (one !== null && isSelfOrAncestor(one, b)) {
    const parent = model.blocks[one].parent;
    anchor = parent >= 0 ? parent : null;
    setPicks(parent >= 0 ? [{ type: 'block', b: parent }] : []);
    return;
  }
  anchor = b;
  setPicks([{ type: 'block', b }]);
}

function pickSection(b, ev) {
  const p = { type: 'section', b };
  if (mod(ev)) toggle(p);
  else if (picks.length === 1 && pickKey(picks[0]) === pickKey(p)) setPicks([]);
  else setPicks([p]);
}

function pickMermaid(b, item, ev) {
  const p = { type: 'mermaid-item', b, item };
  if (mod(ev)) { toggle(p); return; }
  // 같은 것을 다시 누르면 그림 전체로 넓힌다
  if (picks.length === 1 && pickKey(picks[0]) === pickKey(p)) setPicks([{ type: 'block', b }]);
  else setPicks([p]);
  anchor = b;
}

let suppressClick = false;
docEl.addEventListener('click', (ev) => {
  if (suppressClick) { suppressClick = false; return; }
  const t = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
  if (!t) return;
  if (!concept) return;
  const sec = t.closest('.sec');
  if (sec) { pickSection(Number(sec.dataset.sec), ev); return; }
  if (t.closest('.ln')) return;
  const link = t.closest('a.link');
  if (link) toast(`Link to ${link.dataset.href}. Links do not open on this screen.`);
  const box = t.closest('.mmd');
  const svg = box?.querySelector('svg');
  if (box && svg && svg.contains(t)) {
    const item = itemAt(t, svg, sourceOfBox(box));
    if (item) { pickMermaid(Number(box.dataset.b), item, ev); return; }
  }
  const blockEl = t.closest('[data-b]');
  if (!blockEl || !docEl.contains(blockEl)) {
    if (!mod(ev) && !ev.shiftKey && picks.length) setPicks([]);
    return;
  }
  pickBlock(Number(blockEl.dataset.b), ev);
});

/** 끌어 고른 글자. 한 블록 안이면 그 글자와 앞뒤 몇 글자, 여러 블록에 걸치면 그 블록들의 줄과 글자다. */
function textPick(sel) {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const elOf = (n) => (n instanceof Element ? n : n?.parentElement);
  // 글 안의 수식이나 그림은 작은 블록이다. 글자를 끌어 고를 때는 그것을 품은 블록으로 본다
  const outer = (e) => {
    let x = e?.closest('[data-b]');
    while (x && blockOf(Number(x.dataset.b))?.inline) x = x.parentElement?.closest('[data-b]');
    return x && docEl.contains(x) ? x : null;
  };
  const s = outer(elOf(range.startContainer));
  const e = outer(elOf(range.endContainer));
  if (!s || !e) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const before = document.createRange();
  before.selectNodeContents(s);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.selectNodeContents(e);
  after.setStart(range.endContainer, range.endOffset);
  let b1 = Number(s.dataset.b);
  let b2 = Number(e.dataset.b);
  if (b1 > b2) [b1, b2] = [b2, b1];
  const squash = (v) => v.replace(/\s+/g, ' ');
  return { type: 'text', b1, b2, text: text.replace(/ /g, ' '), before: squash(before.toString()).slice(-40), after: squash(after.toString()).slice(0, 40) };
}

// 코드 줄 번호와 원문 줄 번호는 끌어서 여러 줄을 고른다
let lineDrag = null; // { kind: 'code' | 'source', b?, a, z, ev }
docEl.addEventListener('mousedown', (ev) => {
  const ln = ev.target instanceof Element ? ev.target.closest('.ln') : null;
  if (!ln || ev.button !== 0) return;
  ev.preventDefault();
  const code = ln.closest('.code[data-b]');
  const n = Number(ln.parentElement.dataset.cl);
  lineDrag = { kind: 'code', b: Number(code.dataset.b), a: n, z: n, ctrl: mod(ev) };
  liveLines();
});
sourceEl.addEventListener('mousedown', (ev) => {
  const sn = ev.target instanceof Element ? ev.target.closest('.sn') : null;
  if (!sn || ev.button !== 0) return;
  ev.preventDefault();
  const n = Number(sn.parentElement.dataset.l);
  lineDrag = { kind: 'source', a: n, z: n, ctrl: mod(ev), shift: ev.shiftKey };
  liveLines();
});
document.addEventListener('mousemove', (ev) => {
  if (!lineDrag) return;
  const t = ev.target instanceof Element ? ev.target : null;
  if (lineDrag.kind === 'code') {
    const row = t?.closest('.cl');
    if (row && row.closest('.code[data-b]')?.dataset.b === String(lineDrag.b)) lineDrag.z = Number(row.dataset.cl);
  } else {
    const row = t?.closest('.sl');
    if (row && sourceEl.contains(row)) lineDrag.z = Number(row.dataset.l);
  }
  liveLines();
});
/** 끄는 동안의 표시(live). 고른 것의 표시(picked)와 따로 두고 놓으면 지운다. */
function liveLines() {
  for (const n of document.querySelectorAll('.live')) n.classList.remove('live');
  if (!lineDrag) return;
  const [a, z] = lineDrag.a <= lineDrag.z ? [lineDrag.a, lineDrag.z] : [lineDrag.z, lineDrag.a];
  if (lineDrag.kind === 'code') {
    for (const row of docEl.querySelectorAll(`.code[data-b="${lineDrag.b}"] .cl`)) if (Number(row.dataset.cl) >= a && Number(row.dataset.cl) <= z) row.classList.add('live');
  } else {
    for (let n = a; n <= z; n += 1) lineEl(n)?.classList.add('live');
  }
}
document.addEventListener('mouseup', (ev) => {
  if (lineDrag) {
    const d = lineDrag;
    lineDrag = null;
    liveLines();
    const [a, z] = d.a <= d.z ? [d.a, d.z] : [d.z, d.a];
    const p = d.kind === 'code' ? { type: 'code-lines', b: d.b, a, z } : { type: 'source-lines', from: a, to: z };
    if (d.ctrl) toggle(p);
    else if (picks.length === 1 && pickKey(picks[0]) === pickKey(p)) setPicks([]);
    else setPicks([p]);
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    return;
  }
  if (!docEl.contains(ev.target instanceof Node ? ev.target : null)) return;
  const p = textPick(window.getSelection());
  if (!p) return;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);
  setPicks(mod(ev) ? [...picks, p] : [p]);
});

function afterPick() {
  marks();
  drawTalk();
  drawOutline();
  syncPick();
  if (picks.length && !talkEl.hidden && document.activeElement !== saidEl) saidEl.focus({ preventScroll: true });
}

let marked = [];
/** 고른 것과 AI 가 보인 곳을 문서와 원문에 칠한다. */
function marks() {
  for (const [n, cls] of marked) n.classList.remove(cls);
  marked = [];
  const mark = (n, cls) => { if (n) { n.classList.add(cls); marked.push([n, cls]); } };
  const near = new Set();
  const picked = new Set();
  for (const p of picks) {
    const lines = pickLines(model, p);
    if (!lines) continue;
    if (p.type === 'source-lines') for (let n = lines[0]; n <= lines[1]; n += 1) picked.add(n);
    else for (let n = lines[0]; n <= lines[1]; n += 1) near.add(n);
    if (p.type === 'block') mark(docEl.querySelector(`[data-b="${p.b}"]`), 'picked');
    else if (p.type === 'section') {
      mark(docEl.querySelector(`[data-b="${p.b}"]`), 'picked');
      for (const r of rootsIn(lines)) if (r.b !== p.b) mark(r.el, 'picked-sec');
    } else if (p.type === 'text') for (const b of blocksBetween(p.b1, p.b2)) mark(docEl.querySelector(`[data-b="${b}"]`), 'picked-text');
    else if (p.type === 'code-lines') {
      for (const row of docEl.querySelectorAll(`.code[data-b="${p.b}"] .cl`)) if (Number(row.dataset.cl) >= p.a && Number(row.dataset.cl) <= p.z) mark(row, 'picked');
    } else if (p.type === 'source-lines') for (const r of rootsIn(lines)) mark(r.el, 'near');
    else if (p.type === 'mermaid-item') {
      const svg = docEl.querySelector(`.mmd[data-b="${p.b}"] svg`);
      mark(svg ? itemElement(svg, p.item) : null, 'picked-item');
    }
  }
  if (panels.source) {
    for (const n of near) if (!picked.has(n)) mark(lineEl(n), 'near');
    for (const n of picked) mark(lineEl(n), 'picked');
  }
  if (aiShow && aiShow.targets.includes(doc.id)) {
    const area = lastChanged ?? null;
    if (area) {
      for (const r of rootsIn(area)) mark(r.el, 'ai-show');
      if (panels.source) for (let n = area[0]; n <= area[1]; n += 1) mark(lineEl(n), 'ai');
    } else mark(docEl, 'ai-show');
  }
}

// ---- AI 에게 보내기 ----

function drawTalk() {
  const show = picks.length > 0 && Boolean(caps.conceptSelection) && !readOnly() && Boolean(concept);
  talkEl.hidden = !show;
  if (!show) return;
  const labels = picks.map((p) => pickLabel(model, p));
  byId('talkCount').textContent = picks.length === 1 ? labels[0] : `${num(picks.length)} selected`;
  byId('talkCount').title = labels.join('\n');
}

const payload = () => selectionPayload(model, picks, concept.base, doc.id, drawErrors);
const records = () => (doc.id ? [doc.id] : []);

async function share() {
  if (!concept || !caps.conceptSelection || picks.length === 0) return;
  const said = saidEl.value.trim();
  if (said === '') { toast('Write what you want the AI to do', true); saidEl.focus(); return; }
  const p = payload();
  try {
    const res = await call('shareSelection', { base: p.rev, role: 'change', said, payload: p, records: records() });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not send the selection', true); return; }
    if (saidEl.value.trim() === said) saidEl.value = '';
    toast(p.more ? `${many(p.more, 'selected place')} did not fit and ${p.more === 1 ? 'was' : 'were'} left out. The AI is told.` : `Sent to the AI (${res.selection})`);
  } catch (err) {
    toast(err.message, true);
  }
}
saidEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); share(); }
  else if (ev.key === 'Escape') setPicks([]);
});
byId('talkSend').addEventListener('click', share);
byId('talkClear').addEventListener('click', () => setPicks([]));

// 고르기만 하고 보내지 않은 것도 AI 가 read_selection 으로 읽게 호스트에 알린다. 고른 것이나 기준이 바뀔 때만 보낸다
let pickSent = '';
function syncPick() {
  if (!caps.conceptPick || readOnly() || !concept) return;
  const p = picks.length ? payload() : null;
  const key = p ? JSON.stringify(p) : '';
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p ? { base: p.rev, payload: p, records: records() } : null).catch(() => {});
}

// ---- AI 가 보인 곳(show_on_screen) ----

onEvent('show', (d) => {
  const s = showRead(d, showSeen);
  if (!s) return;
  aiShow = s;
  marks();
  if (s.targets.includes(doc.id)) {
    if (lastChanged) scrollToLine(lastChanged[0]);
    else pageEl.scrollTo({ top: 0 });
  } else {
    const out = doc.outputs.find((o) => s.targets.includes(o.id));
    if (out) toast(`Saved file: ${out.name}`);
  }
});
onEvent('show-clear', (d) => {
  if (showClears(d, aiShow)) { aiShow = null; marks(); }
});
onEvent('change', (d) => refresh(typeof d.rev === 'string' ? d.rev : null));
// 사람이 다른 곳을 누르면 AI 가 보인 것의 강조를 지운다. 보인 곳 안을 누른 것은 그대로 둔다
document.addEventListener('click', (ev) => {
  if (!aiShow) return;
  const t = ev.target instanceof Element ? ev.target : null;
  if (t?.closest('.ai-show')) return;
  tell('show-clear', { id: aiShow.id });
  aiShow = null;
  marks();
}, true);

// ---- 보내기, 위의 버튼들, 메뉴, 확인 ----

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
    if (!quiet) toast(res?.summary ?? res?.error ?? 'The change was not saved', true);
    await refresh();
    return null;
  }
  lastOwn = res.revision;
  await refresh(res.revision);
  return res;
}

function confirm(text, goLabel, go) {
  const close = () => { confirmEl.hidden = true; confirmEl.replaceChildren(); };
  const goBtn = el('button', { type: 'button', class: 'go', on: { click: () => { close(); void go(); } } }, goLabel);
  confirmEl.replaceChildren(el('div', { class: 'box' }, el('p', {}, text), el('div', { class: 'row' }, el('button', { type: 'button', on: { click: close } }, 'Cancel'), goBtn)));
  confirmEl.hidden = false;
  goBtn.focus();
}

const save = makeSave({
  md,
  model: () => model,
  doc: () => doc,
  caps: () => caps,
  title: docTitle,
  readOnly,
  send,
  refresh: () => refresh(),
  confirm,
  drawStatus,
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

const HELP = [
  ['h2', 'Select, then tell the AI'],
  ['p', 'The AI writes and changes this document. Select what you mean, write what to do in the box that opens at the top, and press Enter or Send.'],
  ['ul',
    'Click a heading, paragraph, list item, table cell, code block, quote, picture, formula or diagram to select it. Click the same place again to select the block around it (cell, row, table).',
    'Ctrl-click (Cmd-click on a Mac) adds or removes a block. Shift-click selects the blocks from the last one you clicked.',
    'Drag over words to select just those words.',
    'Click § next to a heading, or a heading in the outline, to select the whole section.',
    'Click or drag the line numbers of a code block to select those lines.',
    'In a flowchart click a box or an arrow; in a sequence diagram click a participant, message or note. Click the same thing again to select the whole diagram.',
    'In the source view, click or drag the line numbers to select lines.',
    'Esc clears the selection.'],
  ['p', 'Links do not open here, and pictures from web addresses are not loaded: the screen shows their address. Use the open button for a .md file and the save button for a .md file or an HTML page.'],
];
function drawHelp() {
  helpEl.hidden = !panels.help;
  byId('helpBtn').setAttribute('aria-pressed', String(panels.help));
  if (!panels.help || helpEl.childElementCount) return;
  helpEl.replaceChildren(...HELP.map(([tag, ...rest]) => (tag === 'ul' ? el('ul', {}, rest.map((x) => el('li', {}, x))) : el(tag, {}, rest[0]))));
}

byId('outlineBtn').addEventListener('click', () => { panels.outline = !panels.outline; drawOutline(); });
byId('sourceBtn').addEventListener('click', () => { panels.source = !panels.source; drawSource(); marks(); });
byId('openBtn').addEventListener('click', () => { if (!readOnly()) save.open(); });
byId('saveBtn').addEventListener('click', (ev) => { ev.stopPropagation(); panels.menu = !panels.menu; drawMenu(); });
byId('helpBtn').addEventListener('click', (ev) => { ev.stopPropagation(); panels.help = !panels.help; drawHelp(); });
document.addEventListener('click', (ev) => {
  const t = ev.target instanceof Element ? ev.target : null;
  if (panels.menu && !t?.closest('#menu, #saveBtn')) { panels.menu = false; drawMenu(); }
  if (panels.help && !t?.closest('#help, #helpBtn')) { panels.help = false; drawHelp(); }
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (!confirmEl.hidden) { confirmEl.hidden = true; return; }
    if (panels.menu || panels.help) { panels.menu = false; panels.help = false; drawMenu(); drawHelp(); return; }
    if (picks.length && !ev.target?.closest?.('input, textarea, select')) { setPicks([]); return; }
  }
  // 되돌리기와 다시 하기는 호스트에 넘긴다(로그와 같다). 글 칸 안에서는 그 칸의 것이다
  if (readOnly() || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.isComposing || ev.target?.closest?.('input, textarea, select, [contenteditable]')) return;
  const key = String(ev.key).toLowerCase();
  const redo = (key === 'z' && ev.shiftKey) || (key === 'y' && !ev.shiftKey);
  if (key !== 'z' && !redo) return;
  ev.preventDefault();
  call(redo ? 'redo' : 'undo').catch((err) => toast(err.message, true));
});

// supports 의 show: 호스트가 AI 가 보인 곳(show, show-clear)을 넘긴다
tell('ready', { rendered: true, supports: ['show'] });

// 읽기만 하는 보조 보기는 capabilities().edit 가 거짓이다. 시작할 때 한 번 읽는다
call('capabilities', {}).then((cap) => {
  caps = cap ?? {};
  if (cap && cap.edit === false) canEdit = false;
  // 그림은 files 를 알고서야 읽는다. 먼저 그린 문서의 그림을 채운다
  if (concept) { fillPictures(); apply(concept); } else drawBar();
}).catch(() => {});
