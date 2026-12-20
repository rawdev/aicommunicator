import { linksBlock } from '@aic/plugin-sdk/links';
import { FIELD_KEYS, FIELD_LABELS, effectiveFields, effectivePrompt, effectiveRatio, framingAt, framesFor, refsFor, resolveFrameFile, sampleTimeline } from '../src/timeline.js';
import { call, on, tell } from './host.js';
import { mediaCache, measureVideo, original, zipInputs } from './files.js';
import { makePreview } from './preview.js';

const $ = (id) => document.getElementById(id);
let caps = {}, model = null, modelKey = '', base = null, ko = false, selected = null, sceneChoice = null;
let watch = 0, scope = 'work', panel = 'shot', playing = false, compareTake = null, pinnedFrame = null, tickAt = 0, tickId = 0;
let busy = false, fileBusy = false, reading = null, readAgain = false, statusTimer, viewTimer, savedView, readyForUpdates = false;
let imageRequest, videoRequest;
const foldedScenes = new Set();
const media = mediaCache();
const t = (en, kr) => ko ? kr : en;
const preview = makePreview(media, t);
const mayEdit = () => caps.edit !== false;
const shotNow = () => model?.shots.find((item) => item.id === selected);
const sceneOf = (shot = shotNow()) => model?.scenes.find((item) => item.id === (shot?.scene ?? sceneChoice));
const sec = (v) => Number(v ?? 0).toFixed(2);
const round = (v) => Math.round(v * 1000) / 1000;
const safe = (s) => String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 90) || 'shot';
const empty = (words) => h('p', { class: 'empty' }, words);

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (name.startsWith('on:')) node.addEventListener(name.slice(3), value);
    else if (name === 'value') node.value = value;
    else if (value === true) node.setAttribute(name, '');
    else node.setAttribute(name, value);
  }
  node.append(...children.flat().filter((part) => part != null && part !== false));
  return node;
}

function status(message, error = false) {
  const box = $('status');
  box.textContent = message;
  box.dataset.error = String(error);
  box.hidden = false;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { box.hidden = true; }, error ? 8500 : 4000);
}
const fail = (err) => status(err.message ?? String(err), true);
const btn = (label, fn, attrs = {}) => h('button', { type: 'button', 'on:click': () => Promise.resolve().then(fn).catch(fail), ...attrs }, label);
const editBtn = (label, fn, attrs = {}) => mayEdit() ? btn(label, () => { if (!busy) return fn(); }, attrs) : null;
const option = (value, title) => h('option', { value }, title);
function selectField(name, value, options) {
  const node = h('select', { name }, options.map(([key, label]) => option(key, label)));
  node.value = value;
  return node;
}
const label = (text, node) => h('label', {}, text, node);
const textInput = (name, value, attrs = {}) => h('input', { name, value, ...attrs });
const numberInput = (name, value, attrs = {}) => textInput(name, value, { type: 'number', step: '.001', ...attrs });
function form(submit, ...children) {
  const draftKey = modelKey;
  const node = h('form', { class: 'panel' }, children);
  const save = () => {
    if (!mayEdit() || busy || !node.reportValidity()) return;
    if (draftKey !== modelKey) { status(t('The storyboard changed while you were editing. Copy your draft, then reopen this panel.', '편집 중 콘티가 바뀌었습니다. 작성 내용을 복사한 뒤 이 패널을 다시 여세요.'), true); return; }
    const data = Object.fromEntries(new FormData(node));
    Promise.resolve().then(() => submit(data)).catch(fail);
  };
  // AIC's sandbox blocks native form submission. Save through a local button action.
  node.addEventListener('click', (event) => { if (event.target.closest('[data-save]')) save(); });
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.target.tagName !== 'INPUT' || event.target.type === 'checkbox') return;
    event.preventDefault();
    save();
  });
  return node;
}
const step = (op, input, as) => ({ op, input, ...(as ? { as } : {}) });

async function apply(steps) {
  if (!mayEdit() || busy || !base) return null;
  busy = true;
  document.body.dataset.busy = 'true';
  try {
    const result = await call('applyOperation', { base, steps });
    if (!result?.ok) { await refresh(); throw new Error(result?.summary ?? result?.error ?? 'AIC could not save the change.'); }
    await refresh();
    return result;
  } finally { busy = false; document.body.dataset.busy = 'false'; drawAccess(); }
}

function bounds() {
  const shot = shotNow();
  if (scope === 'shot' && shot) return [shot.start, shot.start + shot.duration];
  if (scope === 'scene' && sceneOf()) {
    const shots = model.shots.filter((s) => s.scene === sceneOf().id);
    if (shots.length) return [shots[0].start, shots.at(-1).start + shots.at(-1).duration];
  }
  return [0, model?.duration ?? 0];
}
function pick() {
  const current = model && sampleTimeline(model, watch);
  const shot = current?.shot;
  if (!shot) return null;
  const take = pinnedFrame ? null : compareTake?.shot === shot.id ? compareTake : current.videoTime != null ? current.take : null;
  return { base, records: take ? [shot.id, take.id] : [shot.id], payload: { kind: 'rawdev.2d-storyboard/selection-1', shot: shot.id, time: round(current.local), globalTime: round(watch), ...(take ? { take: take.id } : {}) } };
}
function saveView() {
  if (!base) return;
  if (caps.conceptPick) void call('setPick', pick()).catch(() => {});
  if (!caps.viewState) return;
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    void call('saveViewState', { value: { selected, sceneChoice, watch, scope, panel } }).catch(() => {});
  }, 120);
}
function halt() {
  if (tickId) cancelAnimationFrame(tickId);
  tickId = 0;
  playing = false;
  tickAt = 0;
  $('play').textContent = '▶';
  $('play').setAttribute('aria-label', t('Play', '재생'));
  $('play').title = t('Play', '재생');
}
function seek(time, notify = true) {
  watch = Math.max(0, Math.min(model?.duration ?? 0, time));
  renderMoment();
  if (notify) saveView();
}
function tick(now) {
  if (!playing) return;
  const [, end] = bounds();
  const next = watch + (tickAt ? Math.min(.25, (now - tickAt) / 1000) : 0);
  tickAt = now;
  if (next >= end) {
    halt();
    seek(Math.max(0, end - (end < model.duration ? .00001 : 0)));
  } else { seek(next, false); tickId = requestAnimationFrame(tick); }
}
function play() {
  if (playing) { halt(); renderMoment(); saveView(); return; }
  const [start, end] = bounds();
  if (end <= start) return;
  pinnedFrame = null;
  if (!compareTake) watch = watch < start || watch >= end - .001 ? start : watch;
  playing = true;
  $('play').textContent = '❚❚';
  $('play').setAttribute('aria-label', t('Pause', '일시 정지'));
  $('play').title = t('Pause', '일시 정지');
  tickId = requestAnimationFrame(tick);
}
function selectShot(id, time = null) {
  const shot = model.shots.find((item) => item.id === id);
  if (!shot) return;
  halt();
  selected = shot.id;
  sceneChoice = shot.scene;
  foldedScenes.delete(shot.scene);
  compareTake = null;
  pinnedFrame = null;
  watch = time ?? shot.start;
  render();
  saveView();
}
function goToFrame(frame) {
  compareTake = null;
  halt();
  const shot = model.shots.find((s) => s.id === frame.shot);
  pinnedFrame = frame.id;
  seek(Math.min(shot.start + frame.time, shot.start + shot.duration - (shot.start + shot.duration < model.duration ? .00001 : 0)));
}
function renderMoment() {
  if (!model) return;
  const current = sampleTimeline(model, watch);
  const pinned = pinnedFrame && current && model.frames.find((frame) => frame.id === pinnedFrame && frame.shot === current.shot.id);
  if (pinned) {
    current.frame = pinned; current.nextFrame = null; current.mix = 0; current.videoTime = null;
    current.framing = framingAt(current.shot, pinned.time);
  }
  if (current && compareTake?.shot === current.shot.id) {
    const local = current.local;
    current.take = compareTake;
    current.videoTime = local < compareTake.out - compareTake.in ? compareTake.in + local : null;
  }
  $('scene-name').textContent = current?.scene?.name ?? '';
  $('review-title').textContent = current?.shot.name ?? t('Preview', '미리보기');
  $('clock').textContent = `${sec(watch)} / ${sec(model.duration)} s`;
  $('scrub').value = String(watch);
  $('timeline').querySelectorAll('[data-timeline-shot]').forEach((item) => item.classList.toggle('playing', item.dataset.timelineShot === current?.shot.id));
  preview.draw(model, current, playing);
}

function loadThumb(file, node) {
  if (!file) return;
  const img = h('img', { alt: '', decoding: 'async' });
  void media.image(file).then((url) => { img.src = url; if (node.isConnected) node.replaceChildren(img); }).catch(() => {});
}
const firstFrame = (id) => framesFor(model, id)[0];
const lastFrame = (id) => framesFor(model, id).at(-1);
function neighbor(direction) {
  const at = model.shots.findIndex((shot) => shot.id === selected);
  return at >= 0 ? model.shots[at + direction] : null;
}

function renderCompare() {
  for (const [offset, id, frameOf] of [[-1, 'previous-frame', lastFrame], [1, 'next-frame', firstFrame]]) {
    const adjacent = neighbor(offset);
    const frame = adjacent && frameOf(adjacent.id);
    const node = $(id);
    node.replaceChildren(adjacent?.name ?? t('No adjacent shot', '인접 샷 없음'));
    loadThumb(resolveFrameFile(model, frame), node);
  }
}
function renderBin() {
  $('shots').replaceChildren(...model.scenes.map((scene) => {
    const folded = foldedScenes.has(scene.id);
    const shots = model.shots.filter((shot) => shot.scene === scene.id);
    const poster = h('span', { class: 'scene-thumb', 'aria-hidden': 'true' });
    if (shots.length) loadThumb(resolveFrameFile(model, firstFrame(shots[0].id)), poster);
    const toggler = btn('', () => {
      if (!folded) foldedScenes.add(scene.id); else foldedScenes.delete(scene.id);
      sceneChoice = scene.id;
      renderBin();
      saveView();
    }, { class: 'scene-name', 'aria-expanded': String(!folded) });
    toggler.append(h('span', { 'aria-hidden': 'true' }, folded ? '▸' : '▾'), poster, h('span', {}, scene.name));
    const row = h('div', { class: 'scene-row' }, toggler,
      editBtn('＋', () => addShot(scene.id), { class: 'icon', 'aria-label': t('Add shot', '샷 추가') }),
      editBtn('⋯', () => openSettings(scene), { class: 'icon', 'aria-label': t('Scene settings', '장면 설정') }));
    const cards = shots.map((shot) => {
      const thumb = h('span', { class: 'thumb' });
      loadThumb(resolveFrameFile(model, firstFrame(shot.id)), thumb);
      return h('button', { type: 'button', class: 'shot-card', 'data-shot': shot.id, 'aria-current': String(selected === shot.id), 'on:click': () => selectShot(shot.id) },
        thumb, h('span', { class: 'shot-name' }, h('span', { class: 'shot-index' }, String(model.shots.indexOf(shot) + 1).padStart(2, '0')), shot.name),
        h('small', { class: 'duration numbers' }, `${sec(shot.duration)} s${shot.accepted ? ' ▸' : ''}`));
    });
    return h('section', {}, row, h('div', { class: 'shot-list', hidden: folded }, cards.length ? cards : empty(t('Add a shot.', '샷을 추가하세요.'))));
  }), ...(!model.scenes.length ? [empty(t('Add a scene to build your timeline.', '타임라인을 만들려면 장면을 추가하세요.'))] : []));
}
function renderTimeline() {
  $('timeline').replaceChildren(...model.shots.map((shot, i) => {
    const node = btn(`${i + 1}. ${shot.name}`, () => selectShot(shot.id), { 'data-timeline-shot': shot.id, 'aria-current': String(shot.id === selected), 'data-accepted': String(Boolean(shot.accepted)), title: `${shot.name} · ${sec(shot.start)}–${sec(shot.start + shot.duration)} s` });
    node.style.flex = `${shot.duration} 0 ${Math.max(64, shot.duration * 18)}px`;
    return node;
  }));
  $('scrub').max = String(model.duration);
  $('scope').value = scope;
  $('timeline-caption').textContent = t(`${model.shots.length} shots`, `샷 ${model.shots.length}개`);
}

const ratios = () => [['', t('Inherit', '공통 설정 사용')], ['16:9', '16:9'], ['9:16', '9:16'], ['1:1', '1:1'], ['4:3', '4:3'], ['2.39:1', '2.39:1'], ['21:9', '21:9']];
const fieldsKo = ['구도와 피사체','카메라 이동과 속도','피사체와 환경의 동작·타이밍','조명과 분위기','유지할 설정','피할 요소','앞뒤 샷 연결'];
function fieldsContent(fields, inherited = {}) {
  return FIELD_KEYS.map((key, i) => label(t(FIELD_LABELS[key], fieldsKo[i]), h('textarea', { name: `field-${key}`, rows: 2, maxlength: 2000, placeholder: inherited[key] || '' }, fields?.[key] ?? '')));
}
const fieldsOf = (data) => Object.fromEntries(FIELD_KEYS.map((key) => [key, data[`field-${key}`] ?? '']));
const ratioField = (value, project = false) => label(t('Aspect ratio', '화면비'), selectField('ratio', value ?? '', ratios().filter(([key]) => !project || key)));
const saveBtn = () => mayEdit() ? h('button', { type: 'button', 'data-save': '', class: 'primary' }, t('Save changes', '변경 저장')) : null;
function refChecks(owner) {
  const own = new Set(owner.refs ?? []);
  return h('fieldset', { class: 'group' }, h('legend', {}, t('Shared references', '공유 참조 자료')),
    model.assets.map((a) => {
      const input = h('input', { type: 'checkbox', value: a.id, checked: own.has(a.id), 'data-ref': a.id });
      return h('label', { class: 'row' }, input, ` ${a.name} (${a.kind === 'image' ? t('image', '이미지') : t('motion', '동작 영상')})`);
    }));
}
const pickedRefs = (group) => [...group.querySelectorAll('input:checked')].map((input) => input.value);
function openSettings(scene) {
  const owner = scene ?? model.project;
  const op = scene ? 'scene.set' : 'project.set';
  const inputs = refChecks(owner);
  const edit = form(async (data) => {
    const applied = await apply([step(op, { ...(scene ? { id: scene.id } : {}), name: data.name, ratio: data.ratio || null, fields: fieldsOf(data), refs: pickedRefs(inputs) })]);
    if (applied) $('settings-dialog').close();
  }, label(t('Name', '이름'), textInput('name', owner.name, { maxlength: 100, required: true })), ratioField(owner.ratio, !scene),
  h('details', {}, h('summary', {}, t('Default direction', '공통 연출 설정')), h('div', { class: 'panel' }, fieldsContent(owner.fields))), inputs,
  h('div', { class: 'buttons' }, saveBtn(), btn(t('Close', '닫기'), () => $('settings-dialog').close())),
  scene ? h('div', { class: 'buttons' },
    editBtn(t('Move scene earlier', '장면 앞으로'), async () => { await apply([step('scene.move', { id: scene.id, direction: -1 })]); $('settings-dialog').close(); }),
    editBtn(t('Move scene later', '장면 뒤로'), async () => { await apply([step('scene.move', { id: scene.id, direction: 1 })]); $('settings-dialog').close(); })) : null);
  $('settings-content').replaceChildren(h('h2', {}, scene ? t('Scene settings', '장면 설정') : t('Project settings', '작품 설정')), edit);
  $('settings-dialog').showModal();
}
async function addScene() {
  const r = await apply([step('scene.add', { name: t('Scene', '장면') + ` ${model.scenes.length + 1}` }, '$scene')]);
  if (r) { sceneChoice = r.ids.$scene; render(); }
}
async function addShot(scene) {
  const r = await apply([step('shot.add', { scene, name: t('Shot', '샷') + ` ${model.shots.filter((s) => s.scene === scene).length + 1}`, duration: 3 }, '$shot')]);
  if (r) selectShot(r.ids.$shot);
}

function localTime(shot) { return round(Math.min(shot.duration, Math.max(0, watch - shot.start))); }
function drawAccess() {
  $('scene-add').hidden = !mayEdit();
  $('project-open').disabled = !model;
  $('export-open').disabled = !shotNow();
  $('play').disabled = !model?.shots.length;
  $('scrub').disabled = !model?.shots.length;
  $('ai-form').hidden = !caps.conceptSelection || !mayEdit() || !shotNow();
  document.querySelectorAll('form [data-save]').forEach((button) => { button.disabled = busy || !mayEdit(); });
}

function render() {
  if (!model) return;
  $('project-name').textContent = model.project.name;
  drawAccess();
  renderBin();
  renderTimeline();
  renderInspector();
  renderCompare();
  renderMoment();
  drawAccess();
}

function refresh() {
  if (reading) { readAgain = true; return reading; }
  reading = (async () => {
    do {
      readAgain = false;
      const out = await call('readConcept', {});
      if (!out || out.ok === false) throw new Error(out?.summary ?? 'Could not read the storyboard.');
      const next = out.withOthers ?? out.body;
      if (!next?.project) throw new Error('AIC did not return a storyboard.');
      const signature = JSON.stringify(next);
      if (signature === modelKey) {
        base = out.base;
        preview.retryUnavailable();
        renderMoment();
        if (out.renderToken) tell('rendered', { token: out.renderToken });
        continue;
      }
      const before = shotNow();
      const oldTime = before ? localTime(before) : 0;
      const first = !model;
      const openForm = $('inspector-content').querySelector('form:focus-within');
      const keepDraft = !busy && model && openForm && !playing && base !== out.base;
      model = next;
      modelKey = signature;
      base = out.base;
      if (first && savedView) {
        selected = savedView.selected;
        sceneChoice = savedView.sceneChoice;
        watch = savedView.watch ?? 0;
        panel = ['shot', 'frames', 'takes'].includes(savedView.panel) ? savedView.panel : 'shot';
        scope = ['work', 'scene', 'shot'].includes(savedView.scope) ? savedView.scope : 'work';
      }
      const now = shotNow();
      if (!now) {
        selected = model.shots[0]?.id ?? null;
        watch = shotNow()?.start ?? 0;
      } else if (before && !playing && (before.start !== now.start || before.duration !== now.duration)) {
        watch = now.start + Math.min(oldTime, now.duration - .00001);
      }
      sceneChoice = shotNow()?.scene ?? (model.scenes.some((s) => s.id === sceneChoice) ? sceneChoice : model.scenes[0]?.id);
      if (compareTake) compareTake = model.takes.find((take) => take.id === compareTake.id) ?? null;
      watch = Math.max(0, Math.min(model.duration, watch));
      const files = new Set([...model.frames.map((f) => f.file), ...model.assets.map((a) => a.file), ...model.takes.map((a) => a.file)].filter(Boolean));
      media.keep(files);
      preview.retryUnavailable();
      if (keepDraft) {
        renderBin(); renderTimeline(); renderCompare(); renderMoment(); drawAccess();
        status(t('The storyboard changed. Reopen this shot before saving if its settings changed.', '콘티에 새 변경이 있습니다. 이 샷의 설정이 바뀌었다면 샷을 다시 연 뒤 저장하세요.'));
      } else render();
      if (out.renderToken) tell('rendered', { token: out.renderToken });
      if (caps.conceptPick) void call('setPick', pick()).catch(() => {});
    } while (readAgain);
  })().finally(() => { reading = null; });
  return reading;
}

async function copyPrompt(text, field, message = t('Prompt copied.', '프롬프트를 복사했습니다.')) {
  try { await navigator.clipboard.writeText(text); status(message); return; } catch { /* try the visible field */ }
  field.focus();
  field.select();
  if (document.execCommand('copy')) status(message);
  else status(t('The text is selected. Press Ctrl+C or Command+C.', '텍스트를 선택했습니다. Ctrl+C 또는 Command+C를 누르세요.'));
}
function heading(name, extra = null) { return h('div', { class: 'section-title' }, h('h3', {}, name), extra); }
const fractionField = (name, v) => numberInput(name, v, { min: -1, max: 1 });
const zoomField = (name, v) => numberInput(name, v, { min: 1, max: 8 });
function renderShot(shot, scene) {
  const ownFields = effectiveFields(model.project, scene, { fields: {} });
  const refs = refChecks(shot);
  const prompt = effectivePrompt(model.project, scene, shot);
  const previewPrompt = h('textarea', { id: 'prompt-output', rows: 5, readonly: true }, prompt);
  const offsets = (name, point) => h('fieldset', { class: 'grid3' },
    h('legend', {}, name === 'from' ? t('Start framing', '시작 프레이밍') : t('End framing', '종료 프레이밍')),
    label('X', fractionField(`${name}X`, point?.x ?? 0)), label('Y', fractionField(`${name}Y`, point?.y ?? 0)),
    label(t('Zoom', '줌'), zoomField(`${name}Zoom`, point?.zoom ?? 1)));
  const motion = shot.motion;
  const settings = form((data) => apply([step('shot.set', {
    id: shot.id, name: data.name, duration: Number(data.duration), ratio: data.ratio || null, fields: fieldsOf(data),
    transition: data.transition, refs: pickedRefs(refs), prompt: data.prompt.trim() ? data.prompt : null,
    motion: {
      from: { x: Number(data.fromX), y: Number(data.fromY), zoom: Number(data.fromZoom) },
      to: { x: Number(data.toX), y: Number(data.toY), zoom: Number(data.toZoom) }, ease: data.ease,
    },
  })]),
  label(t('Shot name', '샷 이름'), textInput('name', shot.name, { maxlength: 100, required: true })),
  h('div', { class: 'grid2' }, label(t('Duration (s)', '길이 (초)'), numberInput('duration', shot.duration, { min: .001, required: true })), ratioField(shot.ratio)),
  h('div', { class: 'numbers muted' }, `${sec(shot.start)}–${sec(shot.start + shot.duration)} s · ${effectiveRatio(model.project, scene, shot)}`),
  h('details', {}, h('summary', {}, t('Direction and continuity', '연출과 연결 설정')), h('div', { class: 'group' }, fieldsContent(shot.fields, ownFields))),
  h('details', {}, h('summary', {}, t('Playback and framing', '재생과 프레이밍')), h('div', { class: 'group' },
    h('div', { class: 'grid2' }, label(t('Image transitions', '이미지 전환'), selectField('transition', shot.transition, [['hold', t('Hold', '홀드')], ['cut', t('Cut', '컷')], ['dissolve', t('Dissolve', '디졸브')]])),
      label(t('Motion easing', '움직임의 가감속'), selectField('ease', motion?.ease ?? 'linear', [['linear', t('Linear', '일정 속도')], ['smooth', t('Smooth', '부드럽게')]]))),
    offsets('from', motion?.from), offsets('to', motion?.to))),
  h('details', {}, h('summary', {}, t('Shared references', '공유 참조 자료')), refs),
  h('details', {}, h('summary', {}, t('Edit final prompt', '최종 프롬프트 편집')), h('div', { class: 'group' },
    label(t('Manual prompt', '직접 편집한 프롬프트'), h('textarea', { name: 'prompt', rows: 5, maxlength: 12000, placeholder: t('Leave blank to use the automatic prompt', '비워 두면 자동 프롬프트 사용') }, shot.prompt ?? '')))),
  saveBtn());
  const tools = h('div', { class: 'buttons' },
    editBtn(t('Duplicate', '복제'), async () => { const r = await apply([step('shot.duplicate', { id: shot.id }, '$copy')]); if (r) selectShot(r.ids.$copy); }),
    editBtn(t('Split here', '현재 시점에서 분할'), async () => {
      const time = localTime(shot);
      if (time <= 0 || time >= shot.duration) throw new Error(t('Move the playhead inside the shot to split it.', '샷 안쪽으로 재생 위치를 옮긴 뒤 분할하세요.'));
      const r = await apply([step('shot.split', { id: shot.id, time }, '$split')]);
      if (r?.ids?.$split) selectShot(r.ids.$split);
    }),
    editBtn(t('Earlier', '앞으로'), () => apply([step('shot.move', { id: shot.id, direction: -1 })])),
    editBtn(t('Later', '뒤로'), () => apply([step('shot.move', { id: shot.id, direction: 1 })])));
  return h('div', { class: 'panel' }, settings, tools,
    h('div', { class: 'group' },
      heading(shot.prompt == null ? t('Automatic prompt', '자동 프롬프트') : t('Saved manual prompt', '저장한 프롬프트'),
        btn(t('Copy', '복사'), () => copyPrompt(prompt, previewPrompt), { id: 'prompt-copy' })),
      previewPrompt),
    renderLinks(shot));
}
function renderLinks(shot) {
  if (!caps.links) return null;
  const content = h('div', { class: 'group' });
  const list = async () => {
    const response = await call('readLinks', { record: shot.id });
    content.replaceChildren(...(response?.links ?? []).map((link) => linksBlock(document, link, { open: true, detail: link })));
    if (!content.children.length) content.append(h('small', {}, t('No linked records.', '연결한 레코드가 없습니다.')));
  };
  const detail = h('details', { 'on:toggle': (event) => { if (event.currentTarget.open) void list().catch(fail); } },
    h('summary', {}, t('AIC record links', 'AIC 레코드 연결')), content,
    mayEdit() ? form(async (data) => {
      const targets = data.targets.split(/[\s,]+/).filter(Boolean);
      if (!targets.length) return;
      if (await apply([step('core.link.add', { from: shot.id, targets, label: data.label || undefined })])) await list();
    }, label(t('Record IDs in this work', '이 작업의 레코드 ID'), textInput('targets', '', { required: true })),
    label(t('Link name', '연결 이름'), textInput('label', '', { maxlength: 80 })), h('button', { type: 'button', 'data-save': '' }, t('Link records', '레코드 연결'))) : null);
  return detail;
}

const roles = () => [['start', t('Start', '시작')], ['middle', t('Middle', '중간')], ['end', t('End', '종료')]];
const roleName = (role) => roles().find(([key]) => key === role)?.[1] ?? role;
function roleTime(role, time, shot) { return role === 'start' ? 0 : role === 'end' ? shot.duration : Number(time); }

function requestImage(mode, details) {
  if (fileBusy) return;
  imageRequest = { mode, ...details };
  $('image-input').click();
}
function requestVideo(mode, details) {
  if (fileBusy) return;
  videoRequest = { mode, ...details };
  $('video-input').click();
}
async function upload(file) {
  const res = await call('addFile', { name: file.name, data: file });
  if (!res?.ok && !res?.cancelled) throw new Error(res?.summary ?? res?.error ?? 'Could not add the file.');
  return res?.ok ? res.file.id : null;
}
function listenForFile(input, handler) {
  input.addEventListener('change', () => {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen || busy || fileBusy || !mayEdit()) return;
    fileBusy = true;
    void handler(chosen).catch(fail).finally(() => { fileBusy = false; });
  });
}
listenForFile($('image-input'), async (file) => {
  const req = imageRequest;
  imageRequest = null;
  if (!req) return;
  const id = await upload(file);
  if (!id) return;
  if (req.mode === 'frame') await apply([step(req.frame ? 'frame.set' : 'frame.add', req.frame
    ? { id: req.frame, file: id } : { shot: req.shot, role: req.role, time: req.time, file: id })]);
  else if (req.mode === 'replace-asset') await apply([step('asset.set', { id: req.asset, file: id })]);
  else await apply([step('asset.add', { file: id, name: file.name.slice(0, 130), kind: 'image' }, '$ref'), step('shot.set', { id: req.shot, refs: [...(model.shots.find((s) => s.id === req.shot)?.refs ?? []), '$ref'] })]);
});
listenForFile($('video-input'), async (file) => {
  const req = videoRequest;
  videoRequest = null;
  if (!req) return;
  const duration = req.mode === 'take' ? await measureVideo(file) : null;
  const id = await upload(file);
  if (!id) return;
  if (req.mode === 'take') await apply([step('take.add', { shot: req.shot, file: id, name: file.name.slice(0, 130), duration })]);
  else if (req.mode === 'replace-asset') await apply([step('asset.set', { id: req.asset, file: id })]);
  else await apply([step('asset.add', { file: id, name: file.name.slice(0, 130), kind: 'motion' }, '$ref'), step('shot.set', { id: req.shot, refs: [...(model.shots.find((s) => s.id === req.shot)?.refs ?? []), '$ref'] })]);
});

function renderFrame(frame, shot) {
  const art = h('div', { class: 'thumb' });
  loadThumb(resolveFrameFile(model, frame), art);
  const seek = btn(`${roleName(frame.role)} · ${sec(frame.time)} s`, () => goToFrame(frame), { 'data-frame': frame.id });
  const change = form((data) => apply([step('frame.set', { id: frame.id, role: data.role, time: roleTime(data.role, data.time, shot) })]),
    h('div', { class: 'grid2' }, selectField('role', frame.role, roles()), numberInput('time', frame.time, { min: 0, max: shot.duration, 'aria-label': t('Time in shot', '샷 안의 시각') })), saveBtn());
  const replace = () => requestImage('frame', { frame: frame.id, shot: shot.id });
  return h('div', { class: 'media-record' }, art, h('div', { class: 'thin' }, seek,
    frame.source ? h('small', {}, ` ${t('Shared frame', '공유 프레임')}`) : null),
  h('div', { class: 'row' },
    editBtn(t('Replace image', '이미지 교체'), replace, { 'data-replace-frame': frame.id }),
    editBtn(t('Remove', '삭제'), () => apply([step('frame.remove', { id: frame.id })])),
    mayEdit() ? h('details', {}, h('summary', {}, t('Edit time', '시각 편집')), change) : null));
}
function renderFrames(shot) {
  const pictureFrames = framesFor(model, shot.id);
  const seenStart = pictureFrames.find((f) => f.role === 'start');
  const seenEnd = pictureFrames.find((f) => f.role === 'end');
  const prior = neighbor(-1);
  const previous = prior && lastFrame(prior.id);
  const putBoundary = (role, existing) => requestImage('frame', { shot: shot.id, frame: existing?.id, role, time: roleTime(role, null, shot) });
  const middle = Math.min(Math.max(.001, localTime(shot)), Math.max(.001, shot.duration - .001));
  const addMiddle = h('div', { class: 'row' },
    label(t('Middle at (s)', '중간 이미지 시각 (초)'), numberInput('middle', middle, { id: 'middle-time', min: .001, max: Math.max(.001, shot.duration - .001) })),
    editBtn(t('Add middle image', '중간 이미지 추가'), () => requestImage('frame', { shot: shot.id, role: 'middle', time: Number($('middle-time').value) })));
  const carry = () => apply([step(seenStart ? 'frame.set' : 'frame.add', seenStart ? { id: seenStart.id, source: previous.id } : { shot: shot.id, source: previous.id, role: 'start', time: 0 })]);
  return h('div', { class: 'panel' },
    heading(t('Playback frames', '재생용 프레임')),
    h('div', { class: 'buttons' },
      editBtn(seenStart ? t('Replace start', '시작 이미지 교체') : t('Add start image', '시작 이미지 추가'), () => putBoundary('start', seenStart), { id: 'add-start' }),
      editBtn(seenEnd ? t('Replace end', '종료 이미지 교체') : t('Add end image', '종료 이미지 추가'), () => putBoundary('end', seenEnd), { id: 'add-end' }),
      previous ? editBtn(t('Use previous end', '이전 샷의 끝을 시작으로'), carry) : null),
    mayEdit() && shot.duration > .002 ? addMiddle : null,
    pictureFrames.map((frame) => renderFrame(frame, shot)),
    h('div', { class: 'group' }, heading(t('Design and motion references', '디자인·동작 참조 자료')),
      h('div', { class: 'buttons' },
        editBtn(t('Add reference image', '참조 이미지 추가'), () => requestImage('reference', { shot: shot.id })),
        editBtn(t('Add motion reference', '동작 참고 영상 추가'), () => requestVideo('reference', { shot: shot.id }))),
      ...refsFor(model, shot).map((asset) => {
        const thumb = h('div');
        if (asset.kind === 'image') loadThumb(asset.file, thumb);
        const change = () => (asset.kind === 'image' ? requestImage : requestVideo)('replace-asset', { asset: asset.id });
        return h('div', { class: 'media-record' }, thumb, h('div', { class: 'thin' }, asset.name),
          h('div', { class: 'row' }, editBtn(t('Replace shared file', '공유 파일 교체'), change),
            (shot.refs ?? []).includes(asset.id) ? editBtn(t('Detach from shot', '샷 참조에서 빼기'), () => apply([step('shot.set', { id: shot.id, refs: shot.refs.filter((id) => id !== asset.id) })])) : null));
      })),
    renderNotes(shot));
}
function renderNotes(shot) {
  const arrowFields = h('div', { class: 'grid2' }, ...[['x1', 20], ['y1', 70], ['x2', 70], ['y2', 35]].map(([name, value]) => label(`${name.toUpperCase()} %`, numberInput(name, value, { min: 0, max: 100 }))));
  const edit = mayEdit() ? form((data) => apply([step('note.add', { shot: shot.id, time: Number(data.time), text: data.text, arrow: data.arrow ? { from: [Number(data.x1) / 100, Number(data.y1) / 100], to: [Number(data.x2) / 100, Number(data.y2) / 100] } : null })]),
    label(t('Time in shot (s)', '샷 안의 시각 (초)'), numberInput('time', localTime(shot), { min: 0, max: shot.duration })),
    label(t('Direction note', '연출 메모'), h('textarea', { name: 'text', maxlength: 1200, rows: 2 })),
    h('label', {}, h('input', { name: 'arrow', type: 'checkbox' }), t(' Include arrow (0–100% of frame)', ' 화살표 포함 (화면 0~100%)')), arrowFields,
    h('button', { type: 'button', 'data-save': '' }, t('Add note', '메모 추가'))) : null;
  return h('details', {}, h('summary', {}, t('Direction notes and arrows', '연출 메모와 화살표')), edit,
    ...model.notes.filter((n) => n.shot === shot.id).map((note) => h('div', { class: 'group' }, h('div', {}, `${sec(note.time)} s · ${note.text || t('Arrow', '화살표')}`),
      editBtn(t('Remove note', '메모 삭제'), () => apply([step('note.remove', { id: note.id })])))));
}
function renderTakes(shot) {
  const takes = model.takes.filter((take) => take.shot === shot.id);
  return h('div', { class: 'panel' },
    heading(t('Generated versions', '생성 영상 버전'), editBtn(t('Add video', '영상 추가'), () => requestVideo('take', { shot: shot.id }), { id: 'add-take' })),
    ...takes.map((take) => {
      const accepted = shot.accepted === take.id;
      const length = take.out - take.in;
      const diff = length - shot.duration;
      const compare = () => { halt(); compareTake = take; pinnedFrame = null; watch = shot.start; $('scope').value = scope = 'shot'; renderMoment(); saveView(); };
      const trim = form((data) => apply([step('take.set', { id: take.id, in: Number(data.in), out: Number(data.out) })]), h('div', { class: 'grid2' },
        label(t('Source in (s)', '원본 시작 (초)'), numberInput('in', take.in, { min: 0, max: take.duration })),
        label(t('Source out (s)', '원본 끝 (초)'), numberInput('out', take.out, { min: 0, max: take.duration }))), saveBtn());
      return h('section', { class: 'group', 'data-take': take.id },
        heading(take.name, accepted ? h('span', { class: 'tag' }, t('Accepted', '채택됨')) : null),
        h('small', { class: 'numbers' }, `${sec(take.in)}–${sec(take.out)} s / ${sec(take.duration)} s`),
        Math.abs(diff) > .01 ? h('small', { class: 'tag needed' }, diff < 0
          ? t(`${sec(-diff)} s shorter than the shot. The end plays as stills.`, `샷보다 ${sec(-diff)}초 짧습니다. 남은 구간은 정지 이미지로 재생합니다.`)
          : t(`${sec(diff)} s longer than the shot. Only the part that fits is shown.`, `샷보다 ${sec(diff)}초 깁니다. 샷 길이에 맞춰 표시합니다.`)) : null,
        h('div', { class: 'buttons' }, btn(t('Compare version', '이 버전 보기'), compare),
          editBtn(accepted ? t('Revert to stills', '이미지로 되돌리기') : t('Accept version', '이 버전 채택'), () => {
            compareTake = null;
            return apply([step('take.accept', { shot: shot.id, take: accepted ? null : take.id })]);
          }, { 'data-accept-take': take.id }),
          editBtn(t('Remove video', '영상 제거'), async () => {
            const result = await apply([step('take.remove', { id: take.id })]);
            if (result) status(t('Video version removed. The original file remains in the work.', '영상 버전을 제거했습니다. 원본은 작업 파일에 남아 있습니다.'));
          }, { 'data-remove-take': take.id, class: 'remove', title: t('Remove this version from the shot', '이 샷에서 영상 버전 제거') })),
        h('details', {}, h('summary', {}, t('Trim source range', '사용 구간 선택')), trim));
    }),
    !takes.length ? empty(t('Add a generated clip to compare it with the animatic.', '생성 영상을 추가해 애니매틱과 비교하세요.')) : null,
    compareTake ? btn(t('Return to the storyboard', '콘티 재생으로 돌아가기'), () => { compareTake = null; renderMoment(); renderInspector(); saveView(); }) : null);
}
function renderInspector() {
  for (const button of $('take').querySelectorAll('[data-panel]')) button.setAttribute('aria-selected', String(button.dataset.panel === panel));
  const shot = shotNow();
  $('inspector-content').replaceChildren(shot ? (panel === 'frames' ? renderFrames(shot) : panel === 'takes' ? renderTakes(shot) : renderShot(shot, sceneOf(shot))) : empty(t('Select a shot to edit.', '편집할 샷을 선택하세요.')));
}

function pickInput(labelText, key, enabled, checked) {
  return h('label', { class: 'row' },
    h('input', { type: 'checkbox', 'data-package': key, checked: enabled && checked, disabled: !enabled }),
    labelText);
}

function openExport() {
  const shot = shotNow();
  if (!shot) return;
  halt();
  renderMoment();
  const scene = sceneOf(shot);
  const dialog = $('export-dialog');
  const content = $('export-content');
  const frames = framesFor(model, shot.id);
  const start = firstFrame(shot.id), end = lastFrame(shot.id);
  const references = refsFor(model, shot);
  const members = [
    { key: 'start', role: 'start', frame: start, file: resolveFrameFile(model, start), label: t('Starting image', '시작 이미지'), on: true },
    { key: 'end', role: 'end', frame: end, file: resolveFrameFile(model, end), label: t('Ending image', '종료 이미지'), on: end?.id !== start?.id },
    ...frames.filter((frame) => frame.id !== start?.id && frame.id !== end?.id).map((frame, i) => ({
      key: `middle-${i + 1}`, role: 'middle', frame, file: resolveFrameFile(model, frame), label: t(`Middle image at ${sec(frame.time)} s`, `${sec(frame.time)}초 중간 이미지`), on: false,
    })),
    ...references.map((asset, i) => ({
      key: `reference-${i + 1}`, role: asset.kind === 'motion' ? 'motion-reference' : 'design-reference', asset, file: asset.file,
      label: `${asset.name} (${asset.kind === 'motion' ? t('movement', '동작 영상') : t('design', '디자인')})`, on: asset.kind === 'image',
    })),
  ];
  const prompt = effectivePrompt(model.project, scene, shot);
  const field = h('textarea', { id: 'package-prompt', rows: 5, readonly: true }, prompt);
  const use = () => {
    const keys = new Set([...content.querySelectorAll('[data-package]:checked')].map((node) => node.dataset.package));
    return members.filter((member) => keys.has(member.key) && member.file);
  };
  const summary = () => JSON.stringify({
    shot: shot.id, name: shot.name, scene: scene?.name ?? '', duration: shot.duration, ratio: effectiveRatio(model.project, scene, shot),
    prompt, files: use().map(({ name, role, file, frame, asset, label }) => ({ name: name ?? asset?.name ?? label, role, file, ...(frame ? { time: frame.time } : {}) })),
  }, null, 2);
  const copyBundle = btn(t('Copy input details', '입력 정보 복사'), () => {
    field.value = summary();
    return copyPrompt(field.value, field, t('Input details copied.', '입력 정보를 복사했습니다.'));
  });
  let exporting = false;
  const write = async () => {
    if (exporting || !mayEdit() || !caps.files?.addFile) return;
    const revision = base;
    const chosen = use();
    exporting = true;
    const button = $('bundle-export');
    button.disabled = true;
    try {
      status(t('Packaging original files…', '원본 파일을 묶는 중…'));
      const entries = [];
      const inputs = [];
      for (const item of chosen) {
        const raw = await original(item.file);
        const fallback = raw.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
        const name = safe(raw.name ?? `${item.key}.${fallback}`);
        const entry = `${item.key}-${name}`;
        entries.push({ name: entry, blob: raw.blob });
        inputs.push({ role: item.role, path: entry, ...(item.frame ? { time: item.frame.time } : {}), ...(item.asset ? { label: item.asset.name } : {}) });
      }
      const info = {
        work: model.project.name, scene: scene?.name ?? '', shot: shot.id, name: shot.name, duration: shot.duration, ratio: effectiveRatio(model.project, scene, shot),
        prompt, direction: effectiveFields(model.project, scene, shot), inputs,
      };
      entries.unshift({ name: 'shot.json', blob: new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' }) }, { name: 'prompt.txt', blob: new Blob([prompt], { type: 'text/plain' }) });
      const archive = await zipInputs(entries, caps.files.maxBytes ?? 100 * 1024 * 1024);
      if (base !== revision) throw new Error(t('The shot changed during export. Reopen Shot inputs and export it again.', '내보내는 중에 샷이 바뀌었습니다. 샷 입력 자료를 다시 열어 내보내세요.'));
      const name = `${safe(shot.name)}.zip`;
      const stored = await call('addFile', { name, data: archive });
      if (stored?.cancelled) return;
      if (!stored?.ok) throw new Error(stored?.summary ?? stored?.error ?? 'Could not add the ZIP to this work.');
      const attached = await apply([step('export.add', { shot: shot.id, file: stored.file.id, name })]);
      if (!attached) throw new Error(t('The ZIP was added as a file but could not be attached to the shot.', 'ZIP은 작업 파일로 추가됐지만 샷에 연결하지 못했습니다.'));
      if (caps.files.download) {
        const saved = await call('downloadFile', { file: stored.file.id, fileName: name });
        if (!saved?.ok && !saved?.cancelled) throw new Error(saved?.summary ?? saved?.error ?? 'AIC could not save the ZIP to the work folder.');
      }
      dialog.close();
      status(t('Shot inputs saved to the work.', '샷 입력 자료를 작업에 저장했습니다.'));
    } finally { button.disabled = false; exporting = false; }
  };
  content.replaceChildren(h('div', { class: 'panel' },
    heading(t('Shot inputs', '샷 입력 자료'), btn(t('Close', '닫기'), () => dialog.close())),
    h('div', { class: 'numbers' }, `${shot.name} · ${sec(shot.duration)} s · ${effectiveRatio(model.project, scene, shot)}`),
    h('fieldset', { class: 'group' }, h('legend', {}, t('Include in the ZIP', 'ZIP에 넣을 자료')),
      members.map((item) => pickInput(item.label, item.key, Boolean(item.file), item.on))),
    field, h('div', { class: 'buttons' }, btn(t('Copy prompt', '프롬프트 복사'), () => { field.value = prompt; return copyPrompt(prompt, field); }), copyBundle,
      mayEdit() && caps.files?.addFile ? btn(t('Save inputs ZIP', '입력 자료 ZIP 저장'), write, { id: 'bundle-export', class: 'primary' }) : null),
    ...(model.outputs ?? []).filter((o) => o.shot === shot.id).map((o) => caps.files?.download
      ? btn(o.name, async () => { const result = await call('downloadFile', { file: o.file, fileName: o.name }); if (!result?.ok && !result?.cancelled) throw new Error(result?.summary ?? 'AIC could not save the file.'); })
      : h('small', {}, o.name))));
  dialog.showModal();
}

$('scene-add').addEventListener('click', () => void addScene().catch(fail));
$('project-open').addEventListener('click', () => { if (model) openSettings(null); });
$('export-open').addEventListener('click', openExport);
$('take').addEventListener('click', (event) => {
  const button = event.target.closest('[data-panel]');
  if (button && model) { panel = button.dataset.panel; renderInspector(); saveView(); }
});
async function shareMoment() {
  if (!pick() || !caps.conceptSelection || !mayEdit()) return;
  try {
    const sent = await call('shareSelection', { ...pick(), role: 'change', said: $('ai-message').value.trim() });
    if (!sent?.ok) throw new Error(sent?.summary ?? 'AIC could not send the selection.');
    $('ai-message').value = '';
    status(t('Shared the shot and time.', '샷과 시점을 전달했습니다.'));
  } catch (err) { fail(err); }
}
$('ai-send').addEventListener('click', shareMoment);
$('ai-message').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void shareMoment(); }
});
$('play').addEventListener('click', play);
$('scope').addEventListener('change', () => { halt(); scope = $('scope').value; compareTake = null; renderMoment(); saveView(); });
$('scrub').addEventListener('input', () => {
  if (!model) return;
  halt();
  pinnedFrame = null;
  const seconds = Number($('scrub').value);
  const frame = sampleTimeline(model, seconds);
  if (frame && frame.shot.id !== selected) selectShot(frame.shot.id, seconds);
  else seek(seconds);
});
window.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.repeat || event.target?.closest?.('input,textarea,button,select,summary,[contenteditable]') || document.querySelector('dialog[open]') || !model) return;
  event.preventDefault();
  play();
});
on('change', () => { if (readyForUpdates) void refresh().catch(fail); });

async function open() {
  document.body.dataset.busy = 'false';
  tell('ready', { rendered: true });
  caps = await call('capabilities');
  ko = caps.language === 'ko';
  if (ko) {
    document.documentElement.lang = 'ko';
    const labels = { 'plugin-name': '2D 스토리보드', 'project-open': '작품 설정', 'export-open': '샷 입력 자료', 'bin-title': '장면과 샷',
      'notes-label': '연출 메모', 'mute-label': '영상 음소거', 'prev-label': '이전 샷 끝', 'next-label': '다음 샷 시작',
      'ai-label': 'AI에 이 샷 전달', 'ai-send': '보내기', 'scope-label': '재생 범위' };
    for (const [id, words] of Object.entries(labels)) $(id).textContent = words;
    for (const [name, words] of [['shot', '샷'], ['frames', '이미지'], ['takes', '영상 버전']]) $('take').querySelector(`[data-panel="${name}"]`).textContent = words;
    $('scope').replaceChildren(option('work', '작품 전체'), option('scene', '장면'), option('shot', '샷'));
    $('play').setAttribute('aria-label', '재생');
    $('play').title = '재생';
    $('scene-add').setAttribute('aria-label', '장면 추가');
  }
  if (caps.viewState) { try { savedView = (await call('readViewState'))?.value; } catch { /* use the default view */ } }
  readyForUpdates = true;
  await refresh();
  saveView();
}
void open().catch(fail);
