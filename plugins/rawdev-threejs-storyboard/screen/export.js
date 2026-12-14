// 내보내기 메뉴와 만드는 순서: 화면이 바이트를 만들고, 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에 저장한다(downloadFile).
//
// 만드는 것의 목록(EXPORTS) 하나하나는 { id, label, enabled(state), make(state, report) -> { bytes, name, format, of } } 다.
// - state: { ix, shots(컷의 목록), watch(지금 보는 것), items(고른 것), config(영상 설정), maxBytes, numberOf(컷 번호) }
// - enabled: 지금 만들 수 있는지. 만들 수 없는 까닭은 why(state)가 글로 준다(없어도 된다)
// - label: 글이거나 label(state)
// - make: bytes 는 Blob 이나 ArrayBuffer 다. report(만든 수, 전체)가 false 를 돌려주면 사람이 그만둔 것이므로 null 을 돌려준다. of 는 output.add 의 of 이고 전체이면 없다
// GLB 와 BVH 는 make 가 아직 없어(null) 메뉴에 나오지 않는다. 만드는 코드(src/gltf.js, src/bvh.js)를 잇는 사람은 그 줄의 enabled 와 make 만 채운다.
import { call } from './host.js';
import { byId, el, toast } from './dom.js';
import { makeMovie } from './movie.js';

const cleanName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Storyboard';
const watched = (state) => (state.watch?.shot ? state.ix.shots.get(state.watch.shot) : null) ?? null;
const noMovie = (state) => (!state.config ? 'This browser cannot make H.264 video. Open the screen in Chrome or Edge' : !state.shots.length ? 'There are no cuts yet' : '');
const seconds = (shots) => `${shots.reduce((n, s) => n + s.length, 0).toFixed(1)} s`;
async function movie(state, report, shots, name, of) {
  const made = await makeMovie({ ix: state.ix, shots, config: state.config, maxBytes: state.maxBytes, report });
  return made && { bytes: made.blob, name: `${cleanName(name)}.mp4`, format: 'mp4', of };
}

export const EXPORTS = [
  {
    id: 'mp4-all', label: (state) => `MP4, all cuts (${seconds(state.shots)})`, why: noMovie, enabled: (state) => !noMovie(state),
    make: (state, report) => movie(state, report, state.shots, 'Storyboard', undefined),
  },
  {
    id: 'mp4-cut', label: (state) => { const s = watched(state); return s ? `MP4, cut ${state.numberOf(s.id)} (${seconds([s])})` : 'MP4, one cut'; },
    why: (state) => noMovie(state) || (watched(state) ? '' : 'Click a cut first'), enabled: (state) => !noMovie(state) && Boolean(watched(state)),
    make: (state, report) => { const s = watched(state); return movie(state, report, [s], `Cut ${state.numberOf(s.id)} ${s.name}`, { shots: [s.id] }); },
  },
  { id: 'glb', label: 'GLB', enabled: () => false, make: null },
  { id: 'bvh', label: 'BVH', enabled: () => false, make: null },
];

export function makeExports(app) {
  const panel = byId('making');
  let job = null;
  const draw = () => {
    panel.hidden = !job;
    if (!job) { panel.replaceChildren(); return; }
    const p = job.total ? Math.floor((job.done * 100) / job.total) : 0;
    if (!panel.firstChild) panel.replaceChildren(el('span'), el('div', { class: 'track' }, el('i')), el('button', { type: 'button', on: { click: () => { if (job) job.cancel = true; } } }, 'Cancel'));
    panel.querySelector('span').textContent = job.words ?? `Making the file, ${p}%`;
    panel.querySelector('i').style.width = `${p}%`;
    panel.querySelector('button').disabled = job.words !== null;
  };
  const stateOf = () => ({ ix: app.ix, shots: [...app.ix.shots.values()], watch: app.watch, items: app.pick.items, config: app.movie, maxBytes: app.caps.files?.maxBytes ?? Infinity, numberOf: app.numberOf });
  /** 이 화면에서 파일을 만들 수 없는 까닭. 만들 수 있으면 빈 글이다. */
  const why = () => (app.readOnly() ? 'Files can be made while you hold the cursor' : app.caps.files?.addFile !== true ? 'This version of AIC cannot take files made by a screen. Update AIC' : !app.stage ? 'Files need 3D graphics (WebGL), which is off here' : '');

  async function run(entry) {
    if (job) return;
    job = { done: 0, total: 0, cancel: false, words: null };
    draw();
    try {
      const made = await entry.make(stateOf(), (done, total) => { job.done = done; job.total = total; draw(); return !job.cancel; });
      if (!made) { toast('Stopped. Nothing was saved'); return; }
      job.words = 'Saving the file';
      draw();
      const blob = made.bytes instanceof Blob ? made.bytes : new Blob([made.bytes]);
      const added = await call('addFile', { name: made.name, data: blob });
      if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
      const step = { op: 'output.add', input: { file: added.file.id, format: made.format, name: made.name, ...(made.of ? { of: made.of } : {}) } };
      let wrote = await call('applyOperation', { base: app.base, steps: [step] });
      // 만드는 동안 AI 가 작업을 고쳤으면 다시 읽고 한 번 더 적는다
      if (!wrote?.ok) { await app.refresh(); wrote = await call('applyOperation', { base: app.base, steps: [step] }); }
      if (!wrote?.ok) toast(`The file is in the work as ${added.file.id}, but it could not be added to the outputs: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true);
      if (app.caps.files.download !== true) { if (wrote?.ok) toast(`Added ${made.name} to the work`); return; }
      const saved = await call('downloadFile', { file: added.file.id, fileName: made.name });
      if (saved?.ok) toast(saved.savedTo === 'folder' ? `Saved ${saved.fileName} to the work folder: ${saved.path ?? saved.fileName}` : `Downloaded ${saved.fileName}`);
      else if (!saved?.cancelled) toast(saved?.summary ?? saved?.error ?? 'Could not save the file to the folder', true);
    } catch (err) {
      toast(`Could not make the file: ${err.message}`, true);
    } finally {
      job = null;
      draw();
    }
  }

  /** 메뉴의 줄들. */
  const rows = (close) => {
    const off = why();
    const state = stateOf();
    return [
      ...EXPORTS.filter((x) => x.make).map((x) => {
        const can = !off && !job && x.enabled(state);
        const reason = off ? '' : job ? '' : x.why?.(state) ?? '';
        return el('button', { type: 'button', 'data-export': x.id, disabled: !can, on: { click: () => { close(); void run(x); } } }, typeof x.label === 'function' ? x.label(state) : x.label, can || !reason ? null : el('small', {}, reason));
      }),
      off || job ? el('p', { class: 'why' }, off || 'Wait until the file being made is done') : null,
    ].filter(Boolean);
  };
  return { rows };
}
