// 내보내기 메뉴와 만드는 순서. 만드는 것의 목록(EXPORTS)은 두 가지다.
// - make 가 있는 것(MP4, GLB, BVH, HTML): 화면이 바이트를 만들고, 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에 저장한다(downloadFile).
// - save 가 있는 것(PNG, SVG): 논리가 그린 것을 코어가 저장한다(saveOutput). 작업의 결과물로 남는 것도 코어가 한다.
//
// 줄 하나는 { id, label, why, make 나 save } 다. 칸은 모두 state 를 받는다: { ix, body(읽은 장면), shots(컷의 목록), watch(지금 보는 것), items(고른 것), config(영상 설정), maxBytes, numberOf(컷 번호), onlyWords(글만 있는 컷을 보는지), base(지금 보는 revision), view(지금 보는 그림의 보기) }
// - label: 메뉴의 글. 빈 글이면 그 줄을 보이지 않는다
// - why: 지금 만들 수 없는 까닭. 만들 수 있으면 빈 글이다
// - make(state, report) -> { bytes, name, format, of, notes }: bytes 는 Blob 이나 ArrayBuffer 나 Uint8Array, of 는 output.add 의 of 이고 전체이면 없다. notes 는 사람에게 보일 글이다.
//   steps 가 참이면 조금씩 만드는 것이라 report(만든 수, 전체)를 부르고, 그 답이 false 이면 사람이 그만둔 것이므로 null 을 돌려준다
// - save(state) -> saveOutput 에 보낼 { format, size, view }
import { toBvh } from '../src/bvh.js';
import { toGlb } from '../src/gltf.js';
import { LARGEST_PAGE, storyHtml } from '../src/html.ts';
import { fileName } from '../src/rig.js';
import { call } from './host.js';
import { byId, el, toast } from './dom.js';
import { makeMovie } from './movie.js';
import { linkedFiles } from './linked-glb.js';
import { motionOf } from './time.js';
import { makeVideoPackage, VIDEO_PROFILES } from './video-package.js';

/** PNG 의 긴 변(픽셀). */
const PNG_SIZE = 1920;
const watched = (state) => (state.watch?.shot ? state.ix.shots.get(state.watch.shot) : null) ?? null;
const nameOf = (ix, id) => (ix.characters.get(id) ?? ix.props.get(id) ?? ix.clips.get(id))?.name || id;
const noCuts = (state) => (state.shots.length ? '' : 'There are no cuts yet');
const missingGlb = ({ ix }) => linkedFiles(ix.props.values()).find((file) => !ix.linkedGlb?.has(file));
const linkedIssue = (state) => { const file = missingGlb(state); return file ? `Could not read the linked GLB ${file}. Restore it before exporting.` : ''; };
const noMovie = (state) => (!state.config ? 'This browser cannot make H.264 video. Open the screen in Chrome or Edge' : noCuts(state) || linkedIssue(state));
const noPicture = (state) => (state.onlyWords ? 'This cut has only words so far' : '');
/** 점을 읽지 못한 모양은 화면에 상자로 그린다. 그 상자가 파일에 들어가면 안 된다. */
const rough = ({ ix }) => (ix.rough.size ? `Some shapes could not be read yet: ${[...ix.rough].map((id) => ix.models.get(id).name || id).join(', ')}. Reload the screen and try again` : '');
const seconds = (shots) => `${shots.reduce((n, s) => n + s.length, 0).toFixed(1)} s`;
/** 고른 캐릭터와 소품의 id. 관절을 골랐으면 그 캐릭터다. */
const pickedIds = (state) => [...new Set(state.items.map((x) => x.prop ?? x.character))];
const pickedName = (state) => { const ids = pickedIds(state); return ids.length === 1 ? nameOf(state.ix, ids[0]) : `${ids.length} things`; };
async function movie(state, report, shots, name, of) {
  const made = await makeMovie({ ix: state.ix, shots, config: state.config, maxBytes: state.maxBytes, report });
  return made && { bytes: made.blob, name: fileName(name, 'mp4'), format: 'mp4', of };
}

export const EXPORTS = [
  {
    id: 'mp4-all', label: (state) => `MP4, all cuts (${seconds(state.shots)})`, why: noMovie, steps: true,
    make: (state, report) => movie(state, report, state.shots, 'Storyboard', undefined),
  },
  {
    id: 'mp4-cut', label: (state) => { const s = watched(state); return s ? `MP4, cut ${state.numberOf(s.id)} (${seconds([s])})` : 'MP4, one cut'; }, steps: true,
    why: (state) => noMovie(state) || (watched(state) ? '' : 'Click a cut first'),
    make: (state, report) => { const s = watched(state); return movie(state, report, [s], `Cut ${state.numberOf(s.id)} ${s.name}`, { shots: [s.id] }); },
  },
  {
    id: 'html', label: () => 'HTML page, all cuts to play and turn', why: (state) => rough(state) || noCuts(state) || linkedIssue(state),
    make: (state) => {
      const glb = Object.fromEntries([...(state.ix.linkedGlb ?? [])].map(([file, asset]) => [file, asset.data]));
      const { html, boxes } = storyHtml({ body: state.body, ix: state.ix }, state.base, Math.min(LARGEST_PAGE, state.maxBytes), {}, glb);
      return { bytes: new Blob([html], { type: 'text/html' }), name: fileName('Storyboard', 'html'), format: 'html', notes: boxes.length ? [`Some shapes are plain boxes in this file, because it would be too large: ${boxes.map((m) => m.name || m.id).join(', ')}`] : [] };
    },
  },
  { id: 'png', label: () => 'PNG, what you see now', why: noPicture, save: (state) => ({ format: 'png', size: PNG_SIZE, view: state.view }) },
  { id: 'svg', label: () => 'SVG, what you see now', why: noPicture, save: (state) => ({ format: 'svg', view: state.view }) },
  {
    id: 'glb', label: () => 'GLB for Blender, Unity and others', why: (state) => rough(state) || (state.ix.characters.size || state.ix.props.size ? '' : 'Nothing is in the scene yet'),
    make: (state) => { const { bytes, notes } = toGlb(state.ix); return { bytes, name: fileName('Storyboard', 'glb'), format: 'glb', notes }; },
  },
  {
    id: 'glb-picked', label: (state) => (state.items.length ? `GLB, only ${pickedName(state)}` : ''), why: rough,
    make: (state) => { const ids = pickedIds(state); const { bytes, notes } = toGlb(state.ix, { only: ids, shots: [] }); return { bytes, name: fileName(pickedName(state), 'glb'), format: 'glb', of: { ids }, notes }; },
  },
  {
    id: 'bvh', label: (state) => { const m = motionOf(state.ix, state.watch, state.items); return m.why ? 'BVH, motion of one character' : `BVH, ${nameOf(state.ix, m.character)} in "${nameOf(state.ix, m.clip)}"`; },
    why: (state) => rough(state) || (motionOf(state.ix, state.watch, state.items).why ?? ''),
    make: (state) => { const { character, clip } = motionOf(state.ix, state.watch, state.items); const { text, notes } = toBvh(state.ix, { character, clip }); return { bytes: new Blob([text], { type: 'text/plain' }), name: fileName(`${nameOf(state.ix, character)} ${nameOf(state.ix, clip)}`, 'bvh'), format: 'bvh', of: { character, clip }, notes }; },
  },
];

/** 방금 바꾼 글이 그려질 때까지 기다린다. 가려진 탭에서는 그리지 않으므로 오래 기다리지 않는다. */
const painted = () => new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); setTimeout(r, 100); });

export function makeExports(app) {
  const panel = byId('making');
  const notes = byId('notes');
  let job = null;
  const videoPackage = { steps: true, why: (state) => noMovie(state) || rough(state), make: makeVideoPackage };
  const profile = el('select', { 'aria-label': 'Video tool profile' }, Object.entries(VIDEO_PROFILES).map(([value, item]) => el('option', { value }, item.label)));
  const currentCut = el('option', { value: 'cut' }, 'Current cut');
  const scope = el('select', { 'aria-label': 'Cuts to export' }, el('option', { value: 'all' }, 'All cuts'), currentCut);
  const guide = el('p', { class: 'why' });
  const exportPackage = () => {
    const options = { profile: profile.value, scope: scope.value };
    dialog.close();
    void run(videoPackage, options);
  };
  const dialog = el('dialog', { id: 'video-package', 'aria-labelledby': 'video-package-title' },
    el('h2', { id: 'video-package-title' }, 'Video tool package'),
    el('label', {}, 'Video tool', profile), el('label', {}, 'Cut range', scope), guide,
    el('p', {}, 'Includes a 3D MP4, linked 2D originals, cut prompts and a file list for manual upload.'),
    el('div', { class: 'ref-actions' },
      el('button', { type: 'button', on: { click: () => dialog.close() } }, 'Cancel'),
      el('button', { type: 'button', 'data-package-save': true, on: { click: exportPackage } }, 'Export ZIP')));
  const updateGuide = () => { guide.textContent = VIDEO_PROFILES[profile.value].guide; };
  profile.addEventListener('change', updateGuide);
  document.body.append(dialog);
  const draw = () => {
    panel.hidden = !job;
    if (!job) { panel.replaceChildren(); return; }
    const p = job.total ? Math.floor((job.done * 100) / job.total) : 0;
    if (!panel.firstChild) panel.replaceChildren(el('span'), el('div', { class: 'track' }, el('i')), el('button', { type: 'button', on: { click: () => { if (job) job.cancel = true; } } }, 'Cancel'));
    panel.querySelector('span').textContent = job.words ?? `Making the file, ${p}%`;
    panel.querySelector('i').style.width = `${p}%`;
    // 한 번에 만드는 것은 진행도 그만두기도 없다
    panel.querySelector('.track').hidden = !job.steps;
    panel.querySelector('button').hidden = !job.steps;
    panel.querySelector('button').disabled = job.words !== null;
  };
  /** 만든 파일에서 달라진 것을 알리는 칸. 사람이 닫거나 다음 파일을 만들 때까지 남는다. */
  const tell = (name, list) => {
    notes.hidden = !list?.length;
    notes.replaceChildren(...(notes.hidden ? [] : [el('h2', {}, `About ${name}`), el('ul', {}, list.map((t) => el('li', {}, t))), el('button', { type: 'button', on: { click: () => tell() } }, 'Close')]));
  };
  const stateOf = () => ({ ix: app.ix, body: app.body, shots: [...app.ix.shots.values()], watch: app.watch, items: app.pick.items, config: app.movie, maxBytes: app.caps.files?.maxBytes ?? Infinity, numberOf: app.numberOf, onlyWords: app.onlyWords(), base: app.base, view: app.pictureView() });
  /** 이 화면에서 만들 수 없는 까닭. 만들 수 있으면 빈 글이다. */
  const off = (entry) => (entry.save ? (!app.caps.output?.includes(entry.save(stateOf()).format) || app.caps.outputView !== true ? 'This version of AIC cannot save it. Update AIC' : '')
    : app.caps.files?.addFile !== true ? 'This version of AIC cannot take files made by a screen. Update AIC' : entry.steps && !app.stage ? 'MP4 needs 3D graphics (WebGL), which is off here' : '');

  /** 만드는 동안 AI 가 작업을 고쳤으면 다시 읽고 한 번 더 한다. */
  const twice = async (ask) => { const base = app.base; const r = await ask(); if (r?.ok || r?.cancelled) return r; await app.refresh(); return app.base === base ? r : ask(); };
  const told = (r) => { if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName}`); else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true); };

  async function make(entry, state, options) {
    const made = await entry.make(state, (done, total) => { job.done = done; job.total = total; draw(); return !job.cancel; }, options);
    if (!made) { toast('Stopped. Nothing was saved'); return; }
    job.words = 'Saving the file';
    draw();
    const blob = made.bytes instanceof Blob ? made.bytes : new Blob([made.bytes]);
    const added = await call('addFile', { name: made.name, data: blob });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    tell(made.name, made.notes);
    const step = { op: 'output.add', input: { file: added.file.id, format: made.format, name: made.name, ...(made.of ? { of: made.of } : {}) } };
    const wrote = await twice(() => call('applyOperation', { base: app.base, steps: [step] }));
    if (!wrote?.ok) toast(`The file is in the work as ${added.file.id}, but it could not be added to the outputs: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true);
    if (app.caps.files.download !== true) { if (wrote?.ok) toast(`Added ${made.name} to the work`); return; }
    told(await call('downloadFile', { file: added.file.id, fileName: made.name }));
  }
  async function run(entry, options) {
    if (job) return;
    const state = stateOf();
    const why = app.readOnly() ? 'Files can be made while you hold the cursor' : off(entry) || entry.why(state);
    if (why) { toast(why, true); return; }
    job = { done: 0, total: 0, cancel: false, steps: entry.steps === true, words: entry.steps ? null : 'Making the file' };
    draw();
    tell();
    try {
      await painted();
      if (entry.make) await make(entry, state, options); else told(await twice(() => call('saveOutput', { base: app.base, ...entry.save(state) })));
    } catch (err) {
      toast(`Could not make the file: ${err.message}`, true);
    } finally {
      job = null;
      draw();
    }
  }

  /** 메뉴의 줄들. */
  const rows = (close) => {
    const wait = app.readOnly() ? 'Files can be made while you hold the cursor' : job ? 'Wait until the file being made is done' : '';
    const state = stateOf();
    const packageWhy = wait || off(videoPackage) || videoPackage.why(state);
    return [
      el('button', { type: 'button', 'data-export': 'video-package', disabled: Boolean(packageWhy), on: { click: () => {
        close();
        currentCut.disabled = !watched(state);
        if (currentCut.disabled) scope.value = 'all';
        updateGuide();
        dialog.showModal();
      } } }, 'Video tool package (ZIP)', packageWhy && !wait ? el('small', {}, packageWhy) : null),
      ...EXPORTS.filter((x) => x.label(state)).map((x) => {
        const why = wait ? '' : off(x) || x.why(state);
        return el('button', { type: 'button', 'data-export': x.id, disabled: Boolean(wait || why), on: { click: () => { close(); void run(x); } } }, x.label(state), why ? el('small', {}, why) : null);
      }),
      wait ? el('p', { class: 'why' }, wait) : null,
    ].filter(Boolean);
  };
  return { rows };
}
