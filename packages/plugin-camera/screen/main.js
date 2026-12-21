// 카메라 화면. 사진을 화면 가득 격자로 보이고, 사람이 사진을 찍어 더하고(pickFile 다음 photo.add), 지우고, 고른 사진을 AI 에게 보낸다.
// 휴대폰(세로, 375px 쯤)에서 AIC 화면을 열고 쓰는 것이 주된 쓰임이다. 사람의 버튼은 간단히 두고(찍기, 지우기), 고르기는 여러 장을 함께 한다.
// 붙인 말과 차례는 AI 가 고친다(src/logic.ts). 그림은 readFile 의 줄인 그림이고, 크기는 원본의 width, height 로 잡는다.
import { showClears, showRead } from '@aic/plugin-sdk/show';
import { call, onEvent, tell } from './host.js';
import { byId, el, toast } from './dom.js';
import { setLang, t } from './lang.js';

const SELECTION_FORMAT = 'aic.camera/selection-1';
/** 한 번에 보내는 고른 사진의 수(논리의 LIMITS.pick 과 같다). */
const PICK_MAX = 200;

const gridEl = byId('grid');
const talkEl = byId('talk');
const saidEl = byId('talkSaid');
const takeBtn = byId('takeBtn');
const albumBtn = byId('albumBtn');
const takeNote = byId('takeNote');
const helpEl = byId('help');
const problemEl = byId('problem');

let caps = {};
let canEdit = true;
let concept = null;
let drawPending = false;
let shownBase = null;     // 호스트에 그렸다고 알린 기준(rendered)
let model = { photos: [], files: {} };
let picks = [];          // 고른 사진 id, 고른 차례
let confirmFor = null;   // 지울지 묻는 사진 id
let taking = false;
let aiShow = null;
const showSeen = [];

const readOnly = () => !canEdit || Boolean(concept && concept.editing && concept.instance && concept.editing.id !== concept.instance);
const canTake = () => !readOnly() && Boolean(caps.files);
const canTalk = () => !readOnly() && caps.conceptSelection === true;
const photoById = (id) => model.photos.find((p) => p.id === id);
const tileEl = (id) => gridEl.querySelector(`.tile[data-photo="${CSS.escape(id)}"]`);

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
    photos: Array.isArray(body.photos) ? body.photos : [],
    files: body.files && typeof body.files === 'object' ? body.files : {},
  };
  // 없어진 사진은 고른 것에서 뺀다
  picks = picks.filter((id) => photoById(id));
  if (confirmFor && !photoById(confirmFor)) confirmFor = null;
  draw();
  // 그림은 readFile 로 받은 뒤 넣는다. 그린 것을 알리는 것(rendered)은 그림까지 넣은 뒤다. 호스트는 그렸다고 알린 기준의 선택만 받으므로
  // setPick 은 rendered 를 보낸 뒤에 보낸다(먼저 보내면 "그렸다고 알린 revision 이 아닙니다" 로 거절된다)
  const ready = loadPictures();
  if (drawPending && typeof c.renderToken === 'string') {
    const token = c.renderToken;
    const base = c.base;
    drawPending = false;
    void ready.then(() => {
      tell('rendered', { token });
      // 그림을 늦게 받은 옛 기준이 새 기준을 덮지 않게 한다
      if (!shownBase || seq(base) >= seq(shownBase)) shownBase = base;
      syncPick();
    });
  } else {
    shownBase = c.base;
    syncPick();
  }
}

// ---- 그림 파일 ----

const pics = new Map();     // 파일 id → data: 주소(받지 못하면 null)
const loading = new Map();  // 파일 id → Promise
function loadPictures() {
  const want = model.photos.filter((p) => !pics.has(p.file) && model.files[p.file] && !model.files[p.file].missing && model.files[p.file].kind === 'image');
  if (!want.length || !caps.files) return Promise.resolve();
  return Promise.all(want.map((p) => {
    if (!loading.has(p.file)) {
      loading.set(p.file, call('readFile', { file: p.file }).then((r) => {
        pics.set(p.file, r?.ok && typeof r.dataUrl === 'string' && /^data:image\//.test(r.dataUrl) ? r.dataUrl : null);
      }).catch(() => { pics.set(p.file, null); }).finally(() => { loading.delete(p.file); }));
    }
    return loading.get(p.file);
  })).then(() => fillPictures());
}

/** 받은 그림을 칸에 넣는다. 격자를 다시 만들지 않아 스크롤과 누르던 곳이 그대로다. */
function fillPictures() {
  for (const img of gridEl.querySelectorAll('img[data-file]')) {
    const src = pics.get(img.dataset.file);
    if (src && img.getAttribute('src') !== src) img.setAttribute('src', src);
    img.closest('.pic')?.classList.toggle('nopic', src === null);
  }
}

// ---- 그리기 ----

const ICON_TRASH = 'M4.5 6h11M8 6V4.5h4V6M6 6l.8 10h6.4L14 6';
const ICON_CHECK = 'M5 10.5l3.2 3.2L15 7';

function svgIcon(d) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

function tile(p, n) {
  const f = model.files[p.file] ?? {};
  const picked = picks.includes(p.id);
  const label = `${t('Photo {n}', { n })}${p.caption ? `: ${p.caption}` : ''}`;
  const w = Number.isFinite(f.width) ? f.width : null;
  const h = Number.isFinite(f.height) ? f.height : null;
  const img = el('img', { alt: p.caption ?? f.fileName ?? '', 'data-file': p.file, ...(w && h ? { width: String(w), height: String(h) } : {}) });
  const src = pics.get(p.file);
  if (src) img.setAttribute('src', src);
  const pic = el('button', { type: 'button', class: `pic${src === null || f.missing ? ' nopic' : ''}`, 'aria-pressed': String(picked), 'aria-label': label, disabled: !canTalk(), on: { click: () => togglePick(p.id) } },
    img, el('span', { class: 'check', 'aria-hidden': 'true' }, svgIcon(ICON_CHECK)));
  const cap = el('div', { class: 'cap' }, el('span', { class: 'n' }, String(n)), p.caption ? el('span', { class: 'text' }, p.caption) : null);
  const kids = [pic, cap];
  if (!readOnly()) {
    kids.push(el('button', { type: 'button', class: 'del icon small', title: t('Delete this photo'), 'aria-label': t('Delete photo {n}', { n }), on: { click: (ev) => { ev.stopPropagation(); confirmFor = p.id; draw(); tileEl(p.id)?.querySelector('[data-act="yes"]')?.focus(); } } }, svgIcon(ICON_TRASH)));
    if (confirmFor === p.id) {
      kids.push(el('div', { class: 'confirm', role: 'alertdialog', 'aria-label': t('Delete this photo?') },
        el('p', {}, t('Delete this photo?')),
        el('div', { class: 'acts' },
          el('button', { type: 'button', class: 'danger', 'data-act': 'yes', on: { click: () => removePhoto(p.id) } }, t('Delete')),
          el('button', { type: 'button', 'data-act': 'no', on: { click: () => { confirmFor = null; draw(); } } }, t('Cancel')))));
    }
  }
  return el('div', { class: `tile${picked ? ' picked' : ''}${aiShow?.targets.includes(p.id) ? ' ai-show' : ''}`, 'data-photo': p.id, role: 'listitem' }, kids);
}

function draw() {
  gridEl.replaceChildren(...model.photos.map((p, i) => tile(p, i + 1)));
  const empty = byId('empty');
  empty.hidden = model.photos.length > 0;
  empty.textContent = canTake() ? t('No photos yet. Press Take photo. On a phone it opens the camera.') : t('No photos yet.');
  const s = byId('status');
  s.textContent = model.photos.length ? (model.photos.length === 1 ? t('1 photo') : t('{n} photos', { n: model.photos.length })) : '';
  byId('allBtn').hidden = !canTalk() || model.photos.length < 2;
  const all = model.photos.length > 0 && picks.length === model.photos.length;
  byId('allBtn').setAttribute('aria-pressed', String(all));
  byId('allBtn').title = all ? t('Clear the selection') : t('Select all photos');
  byId('allBtn').setAttribute('aria-label', byId('allBtn').title);
  drawTake();
  drawTalk();
}

function drawTake() {
  takeBtn.hidden = !canTake();
  takeBtn.disabled = taking;
  albumBtn.hidden = !canTake();
  albumBtn.disabled = taking;
  byId('takeLabel').textContent = taking ? t('Adding the photo') : t('Take photo');
  // 찍을 수 없는 까닭을 짧게 알린다. 보기 화면이면 큰 화면에서, 옛 AIC 면 파일을 받지 못한다
  let note = '';
  if (!canTake() && concept) note = !caps.files ? t('This AIC cannot add files to a work. Update AIC to take photos.') : t('Photos are taken on the main screen of this work.');
  takeNote.textContent = note;
  takeNote.hidden = note === '';
}

// ---- 사진 찍기와 지우기 ----

// album 이 false 면 휴대폰에서 카메라를 바로 연다(capture). 사진첩에서 고르는 것은 옆의 작은 버튼이다(rawdev 2026-12-21 "카메라가 아니라 사진첩이 열리네")
async function takePhoto(album = false) {
  if (taking || !canTake()) return;
  taking = true;
  drawTake();
  try {
    let r;
    try {
      r = await call('pickFile', album ? { accept: ['image/*'] } : { accept: ['image/*'], capture: 'environment' });
    } catch (err) {
      toast(err.message, true);
      return;
    }
    if (!r || r.cancelled) return;
    if (!r.ok) { toast(r.summary ?? r.error ?? t('The photo was not added'), true); return; }
    if (r.file?.kind !== 'image') { toast(t('That file is not a picture. Choose a photo.'), true); return; }
    const res = await send([{ op: 'photo.add', input: { file: r.file.id, added: new Date().toISOString() } }]);
    if (!res) return;
    // 막 찍은 사진은 고른 것에 더한다. 찍고 바로 보낼 수 있다
    const p = model.photos.find((x) => x.file === r.file.id);
    if (p && canTalk() && !picks.includes(p.id)) { picks = [...picks, p.id]; afterPick(); }
    if (p) tileEl(p.id)?.scrollIntoView({ block: 'nearest' });
    if (/already photo/.test(res.summary ?? '')) toast(t('That photo is already here.'));
  } finally {
    taking = false;
    drawTake();
  }
}
takeBtn.addEventListener('click', () => void takePhoto());
albumBtn.addEventListener('click', () => void takePhoto(true));

async function removePhoto(id) {
  confirmFor = null;
  picks = picks.filter((x) => x !== id);
  draw();
  syncPick();
  await send([{ op: 'photo.remove', input: { photos: [id] } }]);
}

// ---- 고르기와 보내기 ----

function togglePick(id) {
  if (!canTalk()) return;
  picks = picks.includes(id) ? picks.filter((x) => x !== id) : [...picks, id];
  afterPick();
}
function setPicks(ids) {
  picks = ids;
  afterPick();
}
function afterPick() {
  for (const n of gridEl.querySelectorAll('.tile')) {
    const on = picks.includes(n.dataset.photo);
    n.classList.toggle('picked', on);
    n.querySelector('.pic')?.setAttribute('aria-pressed', String(on));
  }
  const all = model.photos.length > 0 && picks.length === model.photos.length;
  byId('allBtn').setAttribute('aria-pressed', String(all));
  byId('allBtn').title = all ? t('Clear the selection') : t('Select all photos');
  byId('allBtn').setAttribute('aria-label', byId('allBtn').title);
  drawTalk();
  syncPick();
}

/** 고른 사진을 화면의 차례로. */
const ordered = () => model.photos.filter((p) => picks.includes(p.id)).map((p) => p.id).slice(0, PICK_MAX);
const payload = () => ({ format: SELECTION_FORMAT, rev: concept.base, photos: ordered() });

function drawTalk() {
  talkEl.hidden = !(canTalk() && picks.length > 0);
  byId('talkCount').textContent = picks.length === 1 ? t('1 photo selected') : t('{n} photos selected', { n: picks.length });
}

async function share() {
  if (!concept || !canTalk() || picks.length === 0) return;
  const said = saidEl.value.trim();
  // 막 찍은 사진의 그림을 받는 동안에는 아직 그렸다고 알리지 않았다. 알릴 때까지 조금 기다린다
  for (let i = 0; i < 50 && concept.base !== shownBase; i += 1) await new Promise((r) => { setTimeout(r, 100); });
  const p = payload();
  try {
    const res = await call('shareSelection', { base: p.rev, role: 'reference', ...(said ? { said } : {}), payload: p, records: p.photos });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? t('Could not send the photos'), true); return; }
    if (saidEl.value.trim() === said) saidEl.value = '';
    toast(t('Sent to the AI ({id})', { id: res.selection }));
  } catch (err) {
    toast(err.message, true);
  }
}
saidEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); void share(); }
  else if (ev.key === 'Escape') setPicks([]);
});
byId('talkSend').addEventListener('click', () => void share());
byId('talkClear').addEventListener('click', () => setPicks([]));
byId('allBtn').addEventListener('click', () => setPicks(picks.length === model.photos.length ? [] : model.photos.map((p) => p.id)));

// 고르기만 하고 보내지 않은 것도 AI 가 read_selection 으로 읽게 호스트에 알린다. 고른 것이나 기준이 바뀔 때만 보낸다
let pickSent = '';
function syncPick() {
  // 그렸다고 알리기 전의 기준은 호스트가 받지 않는다. 알린 뒤 apply 가 다시 부른다
  if (!caps.conceptPick || readOnly() || !concept || concept.base !== shownBase) return;
  const p = picks.length ? payload() : null;
  const key = p ? JSON.stringify(p) : '';
  if (key === pickSent) return;
  pickSent = key;
  call('setPick', p ? { base: p.rev, payload: p, records: p.photos } : null).catch(() => {});
}

// ---- AI 가 보인 곳(show_on_screen) ----

onEvent('show', (d) => {
  const s = showRead(d, showSeen);
  if (!s) return;
  aiShow = s;
  draw();
  const first = s.targets.map((id) => tileEl(id)).find(Boolean);
  if (first) first.scrollIntoView({ block: 'center' });
});
onEvent('show-clear', (d) => {
  if (showClears(d, aiShow)) { aiShow = null; draw(); }
});
onEvent('change', (d) => refresh(typeof d.rev === 'string' ? d.rev : null));
document.addEventListener('click', (ev) => {
  if (!aiShow) return;
  const tg = ev.target instanceof Element ? ev.target : null;
  if (tg?.closest('.ai-show')) return;
  tell('show-clear', { id: aiShow.id });
  aiShow = null;
  draw();
}, true);

// ---- 보내기, 도움말 ----

let lastOwn = null;
async function send(steps) {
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
    toast(res?.summary ?? res?.error ?? t('The change was not saved'), true);
    await refresh();
    return null;
  }
  if (res.revision) lastOwn = res.revision;
  await refresh(res.revision ?? null);
  return res;
}

const HELP = () => [
  ['h2', t('Take photos and give them to the AI')],
  ['ul',
    t('Press Take photo. On a phone it opens the camera. To pick photos you already have, press the picture button next to it. Take as many as you like, one after another.'),
    t('A new photo is selected for you. Tap photos to select or unselect them.'),
    t('Write what the AI should do in the box at the top and press Send. You can also send without words.'),
    t('The trash button deletes a photo from this screen. You are asked first.')],
  ['p', t('The AI can read the photos, write captions, put them in order and use them in other screens, for example as a picture in a note.')],
  ['p', t('A photo larger than 10 MB is kept outside the change history, and AIC asks you before it is added.')],
];
let helpOpen = false;
function drawHelp() {
  helpEl.hidden = !helpOpen;
  byId('helpBtn').setAttribute('aria-pressed', String(helpOpen));
  if (!helpOpen) return;
  helpEl.replaceChildren(...HELP().map(([tag, ...rest]) => (tag === 'ul' ? el('ul', {}, rest.map((x) => el('li', {}, x))) : el(tag, {}, rest[0]))));
}
byId('helpBtn').addEventListener('click', (ev) => { ev.stopPropagation(); helpOpen = !helpOpen; drawHelp(); });
document.addEventListener('click', (ev) => {
  const tg = ev.target instanceof Element ? ev.target : null;
  if (helpOpen && !tg?.closest('#help, #helpBtn')) { helpOpen = false; drawHelp(); }
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (helpOpen) { helpOpen = false; drawHelp(); return; }
    if (confirmFor) { confirmFor = null; draw(); return; }
    if (picks.length && !ev.target?.closest?.('input, textarea')) { setPicks([]); return; }
  }
  // 되돌리기와 다시 하기는 호스트에 넘긴다. 글 칸 안에서는 그 칸의 것이다
  if (readOnly() || !(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.isComposing || ev.target?.closest?.('input, textarea')) return;
  const key = String(ev.key).toLowerCase();
  const redo = (key === 'z' && ev.shiftKey) || (key === 'y' && !ev.shiftKey);
  if (key !== 'z' && !redo) return;
  ev.preventDefault();
  call(redo ? 'redo' : 'undo').catch((err) => toast(err.message, true));
});

/** 화면의 글을 언어에 맞춘다. 본문의 고정 글(page.html)은 영어로 적혀 있고 여기서 바꾼다. */
function applyLanguage(language) {
  setLang(language);
  document.documentElement.lang = language === 'ko' ? 'ko' : 'en';
  byId('bar').setAttribute('aria-label', t('Camera tools'));
  byId('title').textContent = t('Camera');
  albumBtn.title = t('Choose from photos');
  albumBtn.setAttribute('aria-label', t('Choose from photos'));
  byId('helpBtn').title = t('How to use this screen');
  byId('helpBtn').setAttribute('aria-label', t('Help'));
  helpEl.setAttribute('aria-label', t('How to use this screen'));
  gridEl.setAttribute('aria-label', t('Photos'));
  talkEl.setAttribute('aria-label', t('Send the selected photos to the AI'));
  saidEl.placeholder = t('What should the AI do with them?');
  saidEl.setAttribute('aria-label', t('Your words to the AI'));
  byId('talkSend').textContent = t('Send');
  byId('talkClear').title = t('Clear the selection (Esc)');
  byId('talkClear').setAttribute('aria-label', t('Clear the selection'));
}

tell('ready', { rendered: true, supports: ['show'] });

// 읽기만 하는 보조 보기는 capabilities().edit 가 거짓이다. 시작할 때 한 번 읽는다
call('capabilities', {}).then((cap) => {
  caps = cap ?? {};
  if (cap && cap.edit === false) canEdit = false;
  applyLanguage(caps.language);
  if (concept) apply(concept);
  else draw();
}).catch(() => {});

// 시험과 check 가 쓰는 것(화면의 상태를 읽기만 한다)
window.__camera = { picks: () => picks, payload: () => (concept ? payload() : null), model: () => model };
