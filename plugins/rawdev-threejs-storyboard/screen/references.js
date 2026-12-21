import { el, toast } from './dom.js';
import { call } from './host.js';
import { referenceAt, timedReferences } from '../src/references.js';

const button = (text, click, props = {}) => el('button', { type: 'button', ...props, on: { click } }, text);
const rounded = (time) => Math.round(time * 10000) / 10000;
const caption = (ref) => `${ref.file ?? 'Empty'} at ${ref.t.toFixed(2)} s`;

function uploadControl(id, label, help, click) {
  const control = button(label, click, { id, title: help });
  const target = el('span', { class: 'ref-upload-hint' }, control);
  let previous;
  return { target, update(reason) {
    if (reason === previous) return;
    previous = reason;
    control.disabled = Boolean(reason);
    control.title = reason || help;
    target.title = reason;
    if (reason) {
      target.tabIndex = 0;
      target.setAttribute('aria-label', `${label}. ${reason}`);
    } else {
      target.removeAttribute('tabindex');
      target.removeAttribute('aria-label');
    }
  } };
}

export function makeReferences(app, root) {
  const picture = el('div', { class: 'ref-picture' });
  const thumbs = el('div', { class: 'ref-thumbs', 'aria-label': 'Nearby references' });
  const range = el('input', { type: 'range', min: 25, max: 55, value: 35, 'aria-label': 'Reference panel width', title: 'Resize the reference panel beside the 3D view.', on: { input: () => width(), change: () => app.keep() } });
  const width = () => root.style.setProperty('--reference-width', `${range.value}%`);
  const fileID = el('input', { placeholder: 'file-…', 'aria-label': 'Existing work image file ID', title: 'Enter the ID of an image already in this work, such as file-244.', list: 'ref-work-files' });
  const fileChoices = el('datalist', { id: 'ref-work-files' });
  const rows = el('div', { class: 'ref-entries' });
  const details = el('details', {}, el('summary', { title: 'Show each image start in this cut. Times are measured from the cut start.' }, 'Image starts in this cut'), rows);
  const original = el('dialog', { class: 'ref-original' });
  const originalImage = el('div');
  original.append(button('Close', () => original.close()), originalImage);
  original.addEventListener('close', () => originalImage.replaceChildren());
  const assets = new Map();
  let mode = null, pinned = null, active = null, signature = '', rowSignature = '', busy = false, uploadRequest = null, originalRequest = 0;

  function asset(file) {
    const old = assets.get(file);
    if (old) { assets.delete(file); assets.set(file, old); return old; }
    const load = readImage(file).catch((error) => { if (assets.get(file) === load) assets.delete(file); throw error; });
    assets.set(file, load);
    if (assets.size > 32) {
      const [key, evicted] = assets.entries().next().value;
      assets.delete(key);
      void evicted.then(revoke, () => {});
    }
    return load;
  }
  async function readImage(file, full = false) {
    const got = await call('readFile', { file, ...(full ? { original: true } : {}) });
    if (!got?.ok || !got.mediaType?.startsWith('image/')) throw new Error(got?.summary ?? 'The image is unavailable.');
    if (got.dataUrl) return { src: got.dataUrl };
    if (got.blob instanceof Blob) return { src: URL.createObjectURL(got.blob), objectUrl: true };
    throw new Error('The image is unavailable.');
  }
  const revoke = (value) => { if (value.objectUrl) URL.revokeObjectURL(value.src); };
  function show(target, file, fallback) {
    target.replaceChildren(fallback);
    if (!file) return;
    const image = el('img', { alt: '', decoding: 'async' });
    target.replaceChildren(image);
    const unavailable = () => { if (image.parentNode === target) target.replaceChildren('Image unavailable'); };
    image.addEventListener('error', unavailable, { once: true });
    void asset(file).then(({ src }) => { if (image.parentNode === target) image.src = src; }, unavailable);
  }
  const currentShot = () => app.ix?.shots.get(app.watch?.shot);
  function editBlock() {
    if (!currentShot()) return 'Select a cut to edit its references.';
    if (!app.base || busy) return 'Wait for the current change to finish.';
    if (app.readOnly()) return 'Open this cut in an editable view to change its references.';
    if (app.playing) return 'Pause playback to edit reference images.';
    return '';
  }
  const editable = () => !editBlock();
  const currentTime = (shot) => Math.max(0, Math.min(rounded(app.now), rounded(shot.length - .0001)));
  function visibility() {
    root.hidden = !(mode ?? [...(app.ix?.shots.values() ?? [])].some((shot) => shot.references?.length));
    app.referenceButton?.setAttribute('aria-expanded', String(!root.hidden));
  }
  function toggle() { mode = root.hidden; visibility(); tick(); app.keep(); }
  async function edit(change) {
    if (!editable()) return;
    const shot = currentShot();
    const before = shot.references ?? [];
    busy = true;
    tick();
    try {
      const next = await change(shot, before);
      if (!next) return;
      await app.refresh();
      const saved = app.ix.shots.get(shot.id);
      if (!saved || saved.length !== shot.length || JSON.stringify(saved.references ?? []) !== JSON.stringify(before)) throw new Error('This cut changed while editing. Try again.');
      const result = await call('applyOperation', { base: app.base, steps: [{ op: 'shot.references', input: { id: shot.id, references: next } }] });
      if (!result?.ok) throw new Error(result?.summary ?? 'Could not save the reference images.');
      mode = true;
      await app.refresh();
      toast(result.summary ?? 'Reference images saved.');
    } catch (error) { toast(error.message, true); }
    finally { busy = false; tick(); }
  }
  const upsert = (anchors, t, file) => [...anchors.filter((item) => item.t !== t), { t, file }];
  const upload = el('input', { type: 'file', id: 'ref-image-input', hidden: true, accept: 'image/*' });
  upload.addEventListener('change', () => {
    const file = upload.files[0];
    upload.value = '';
    const request = uploadRequest;
    uploadRequest = null;
    if (!file || !request) return;
    if (!editable() || currentShot().id !== request.shot) { toast('The selected cut changed. Choose the image again.', true); return; }
    void edit(async (_shot, anchors) => {
      const added = await call('addFile', { name: file.name, data: file });
      if (added?.cancelled) return null;
      if (!added?.ok || !added.file?.id) throw new Error(added?.summary ?? 'Could not add the image.');
      return upsert(anchors, request.t, added.file.id);
    });
  });
  function choose(replace) {
    if (!editable() || !app.caps.files?.addFile) return;
    const shot = currentShot();
    const t = replace ? referenceAt(shot, app.now)?.t : currentTime(shot);
    if (t === undefined) return;
    uploadRequest = { shot: shot.id, t };
    upload.click();
  }
  const add = uploadControl('ref-add', 'Add image at playhead', 'Choose a local image and start showing it at the playhead.', () => choose(false));
  const replace = uploadControl('ref-replace', 'Replace current image', 'Choose a local image and keep the current reference start time.', () => choose(true));
  const reuse = button('Use file ID', () => edit((shot, list) => upsert(list, currentTime(shot), fileID.value.trim())), { title: 'Show an existing work image starting at the playhead.' });
  const gap = button('Clear image at playhead', () => edit((shot, list) => upsert(list, currentTime(shot), null)), { title: 'Show no reference from the playhead until the next image starts.' });
  const pin = button('Pin image', () => { pinned = pinned ? null : active; signature = ''; tick(); });
  const zoom = button('Open original', async () => {
    const file = (pinned ?? active)?.file;
    if (!file) return;
    const request = ++originalRequest;
    originalImage.replaceChildren('Loading original…');
    original.showModal();
    try {
      const value = await readImage(file, true);
      if (!original.open || request !== originalRequest) { revoke(value); return; }
      original.addEventListener('close', () => revoke(value), { once: true });
      originalImage.replaceChildren(el('img', { src: value.src, alt: 'Original reference image' }));
    } catch (error) { if (original.open && request === originalRequest) originalImage.replaceChildren(error.message); }
  }, { id: 'ref-open-original', title: 'Open the full-size source image in a separate viewer.' });
  root.replaceChildren(el('header', {}, el('b', {}, 'Reference images'), range, button('Hide', toggle, { title: 'Collapse the reference panel. Reopen it with the picture icon.' })), picture, thumbs,
    el('div', { class: 'ref-actions' }, pin, zoom), el('div', { class: 'ref-actions' }, add.target, replace.target, gap),
    el('div', { class: 'ref-actions' }, fileID, fileChoices, reuse), details, original, upload);

  function updateRows(shot) {
    const key = JSON.stringify([shot?.id, shot?.length, shot?.references, Boolean(editable())]);
    if (key === rowSignature) return;
    rowSignature = key;
    const canEdit = Boolean(editable());
    rows.replaceChildren(...(shot?.references ?? []).map((ref) => {
      const outside = ref.t >= shot.length;
      const input = el('input', { type: 'number', value: ref.t, min: 0, step: 'any', 'aria-label': `Start time for ${caption(ref)}`, title: 'Seconds after the start of this cut. Enter 0 for the first moment.', disabled: !canEdit });
      const save = () => edit((_shot, list) => {
        if (input.value === '' || !input.checkValidity()) throw new Error('Enter a start time within the cut.');
        const t = rounded(Number(input.value));
        if (t !== ref.t && list.some((item) => item.t === t)) throw new Error('An image already starts at this time.');
        return upsert(list.filter((item) => item.t !== ref.t), t, ref.file);
      });
      return el('div', { class: 'ref-entry', 'data-outside': outside }, el('span', {}, `${ref.file ?? 'Empty span'}${outside ? ' (past cut end)' : ''}`), input,
        button('Move', save, { title: 'Save the new start time for this reference.', disabled: !canEdit }),
        button('Remove', () => edit((_shot, list) => list.filter((item) => item.t !== ref.t)), { title: 'Remove this start from the cut. The original file stays in the work.', disabled: !canEdit }));
    }));
  }

  let indexed, byCut, available;
  function near(shot, at) {
    const cut = byCut.get(shot?.id);
    if (!cut) return [null, null, null];
    const index = available.findIndex((ref, i) => i >= cut.first && (i >= cut.end || ref.t > app.now));
    const next = index < 0 ? available.length : index;
    return [available[next - (at?.file ? 2 : 1)], at?.file ? { ...at, shot: shot.id } : null, available[next]];
  }
  function tick() {
    if (indexed !== app.ix) {
      indexed = app.ix;
      byCut = new Map();
      available = [];
      for (const shot of app.ix?.shots.values() ?? []) {
        const first = available.length;
        for (const entry of timedReferences(shot)) if (entry.file) available.push({ ...entry, shot: shot.id });
        byCut.set(shot.id, { first, end: available.length });
      }
      fileChoices.replaceChildren(...[...new Set(available.map(({ file }) => file))].map((file) => el('option', { value: file })));
      visibility();
    }
    if (root.hidden) return;
    const shot = currentShot();
    const ref = referenceAt(shot, app.now);
    active = ref?.file ? { ...ref, shot: shot.id } : null;
    const [previous, current, next] = near(shot, ref);
    const shown = pinned ?? current;
    const key = JSON.stringify([shown, previous, current, next]);
    if (key !== signature) {
      signature = key;
      root.dataset.file = shown?.file ?? '';
      root.dataset.shot = shown?.shot ?? shot?.id ?? '';
      show(picture, shown?.file, shot ? 'No reference at this time' : 'Select a cut');
      thumbs.replaceChildren(...[previous, current, next].map((entry, i) => {
        const label = ['Previous', 'Current', 'Next'][i];
        const go = button(label, () => {
          if (entry.shot !== app.watch?.shot) app.openShot(entry.shot, true);
          app.setPlaying(false);
          app.setNow(entry.t);
          app.strip.reveal(entry.shot);
          app.keep();
        }, { disabled: !entry, 'aria-label': `${label} reference`, title: entry ? `Jump to ${caption(entry)} in its cut.` : `No ${label.toLowerCase()} reference.` });
        if (entry) show(go, entry.file, label);
        return go;
      }));
    }
    pin.textContent = pinned ? 'Follow playhead' : 'Pin image';
    pin.title = pinned ? 'Show the reference at the current 3D playhead again.' : 'Keep this image visible while you play or jump to other cuts.';
    pin.disabled = !pinned && !active;
    zoom.disabled = !shown;
    const blocked = editBlock();
    gap.disabled = reuse.disabled = Boolean(blocked);
    const uploadBlocked = blocked || (app.caps.files?.addFile ? '' : 'This view cannot add files. Use a work image ID to link an existing image.');
    add.update(uploadBlocked);
    replace.update(uploadBlocked || (active ? '' : 'Move the playhead to an existing reference image to replace it.'));
    updateRows(shot);
  }
  return { tick, toggle, view: () => ({ shown: mode, width: Number(range.value) }), restore(value) {
    if (typeof value?.shown === 'boolean') mode = value.shown;
    if (Number.isFinite(value?.width)) { range.value = value.width; width(); }
    visibility();
  } };
}
