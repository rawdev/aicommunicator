import { zipInputs } from '@aic/plugin-sdk/zip';
import { referenceAt } from '../src/references.js';
import { call } from './host.js';
import { makeMovie, MOVIE } from './movie.js';

export const VIDEO_PROFILES = {
  general: { label: 'General storyboard package', frames: ['first', 'last'], guide: 'Use the cut timing and original images with your preferred tool.' },
  runway: { label: 'Runway Gen-4.5', frames: ['first'], seconds: [2, 3, 4, 5, 6, 7, 8, 9, 10], guide: 'Use the PNG as the input image in Image to Video. Use the 3D MP4 for review and timing.' },
  veo: { label: 'Google Veo 3.1 (Vertex AI)', frames: ['first', 'last'], seconds: [4, 6, 8], guide: 'Use Start and, when available, End in the video generator. Review or translate the draft prompt into English before generating.' },
  'firefly-frames': { label: 'Adobe Firefly Video - frames', frames: ['first', 'last'], seconds: [5], guide: 'Upload the available PNGs in First frame and Last frame. Frame inputs and motion reference are separate modes.' },
  'firefly-motion': { label: 'Adobe Firefly Video - camera motion', frames: [], seconds: [5], motion: true, guide: 'Upload the 5-second MP4 in Motion reference. Exclude the frame inputs when using this mode.' },
};

const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/tiff': 'tif' };
const json = (body) => new Blob([`${JSON.stringify(body, null, 2)}\n`], { type: 'application/json' });
const text = (body) => new Blob([body], { type: 'text/plain;charset=utf-8' });
const round = (time) => Math.round(time * 10000) / 10000;

async function readOriginal(file) {
  const answer = await call('readFile', { file, original: true });
  const type = answer?.mediaType?.split(';')[0];
  if (!answer?.ok || answer.originalRemoved || !type?.startsWith('image/')) throw new Error(`Could not read original image ${file}. Restore the original before exporting.`);
  const extension = MIME_EXT[type] ?? (/\.([a-z0-9]{1,8})$/i.exec(answer.fileName ?? '')?.[1] || 'img');
  let blob = answer.blob;
  if (!(blob instanceof Blob) && answer.dataUrl) {
    const start = answer.dataUrl.indexOf(';base64,');
    if (start >= 0) {
      const data = answer.dataUrl.slice(start + 8);
      const bytes = Uint8Array.fromBase64?.(data) ?? Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      blob = new Blob([bytes], { type });
    }
  }
  if (!(blob instanceof Blob) || !blob.size) throw new Error(`Could not get original image bytes for ${file}.`);
  return { name: answer.fileName ?? file, type, blob, path: `2d/originals/${file}.${extension}` };
}

async function openImage(blob) {
  try {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  } catch {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const image = new Image();
    image.src = url;
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => {} };
  }
}

async function openingFrame(blob, file) {
  let decoded;
  try {
    decoded = await openImage(blob);
    const canvas = document.createElement('canvas');
    canvas.width = MOVIE.width;
    canvas.height = MOVIE.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / decoded.width, canvas.height / decoded.height);
    const w = decoded.width * scale;
    const h = decoded.height * scale;
    ctx.drawImage(decoded.image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return await new Promise((resolve, reject) => canvas.toBlob((png) => png ? resolve(png) : reject(new Error('Could not encode a PNG')), 'image/png'));
  } catch {
    throw new Error(`Could not prepare ${file} as a 16:9 PNG. Try the general package to preserve the original.`);
  } finally { decoded?.close(); }
}

export async function makeVideoPackage(state, report, { profile, scope }) {
  const settings = VIDEO_PROFILES[profile];
  if (!settings || !['all', 'cut'].includes(scope)) throw new Error('Select a video profile and a cut range.');
  const ordered = state.shots;
  const shots = scope === 'cut' ? ordered.filter(({ id }) => id === state.watch?.shot) : ordered;
  if (!shots.length) throw new Error('Select a cut before exporting.');
  const names = new Map(state.body.shots.map((shot) => [shot.id, shot]));
  const archives = [], originals = new Map(), prepared = new Map();
  const assets = new Set(shots.flatMap((shot) => (shot.references ?? []).map(({ file }) => file).filter(Boolean)));
  const picks = shots.map((shot) => ({
    first: referenceAt(shot, 0)?.file ?? null,
    last: referenceAt(shot, shot.length)?.file ?? null,
  }));
  const upload = new Set(profile === 'general' ? [] : picks.flatMap((pair) => settings.frames.map((role) => pair[role])).filter(Boolean));
  const seconds = shots.reduce((sum, { length }) => sum + length, 0);
  const total = assets.size + upload.size + seconds + (settings.motion ? 5 * shots.length : 0) + 1;
  let done = 0, bytes = 0;
  const add = (name, blob) => {
    bytes += blob.size;
    if (bytes > state.maxBytes) throw new Error('This ZIP exceeds the AIC file size limit. Export the current cut separately.');
    archives.push({ name, blob });
  };
  for (const file of assets) {
    if (report(done, total) === false) return null;
    const original = await readOriginal(file);
    add(original.path, original.blob);
    originals.set(file, original);
    done += 1;
  }
  for (const file of upload) {
    if (report(done, total) === false) return null;
    const p = `2d/upload/${file}.png`;
    add(p, await openingFrame(originals.get(file).blob, file));
    prepared.set(file, p);
    done += 1;
  }
  const render = async (selection, duration, clipDuration, name) => {
    const remaining = state.maxBytes - bytes;
    const limit = clipDuration === undefined ? remaining : Math.min(remaining, 199_999_999);
    const made = await makeMovie({ ix: state.ix, shots: selection, config: state.config, maxBytes: limit, clipDuration,
      report: (frame, frames) => report(done + duration * frame / Math.max(frames, 1), total) });
    if (!made) return false;
    if (made.blob.size > limit) throw new Error('The encoded video exceeds the export size limit.');
    add(name, made.blob);
    done += duration;
    return true;
  };
  const mp4 = '3d/storyboard.mp4';
  if (!await render(shots, seconds, undefined, mp4)) return null;
  const notes = [];
  const cuts = [];
  let packageStart = 0;
  for (const [i, shot] of shots.entries()) {
    const number = state.numberOf(shot.id);
    const id = `cut-${String(number).padStart(3, '0')}`;
    const folder = `cuts/${id}`;
    const prompt = `${folder}/prompt.txt`;
    add(prompt, text(shot.action || ''));
    const pathFor = (file) => file ? (prepared.get(file) ?? originals.get(file).path) : null;
    const images = Object.fromEntries(settings.frames.map((role) => [role, pathFor(picks[i][role])]));
    const secondsOptions = settings.seconds;
    const suggestedSeconds = secondsOptions?.find((length) => length >= shot.length - 1e-6) ?? secondsOptions?.at(-1) ?? null;
    const cutNotes = [];
    if (suggestedSeconds !== null && Math.abs(suggestedSeconds - shot.length) > 1e-6) cutNotes.push(`Cut lasts ${shot.length} s. Suggested generation is ${suggestedSeconds} s. ${suggestedSeconds < shot.length ? 'Split or extend the generated result.' : 'Trim the generated result in your edit.'}`);
    if (settings.frames.includes('first') && !images.first) cutNotes.push('There is no image at the start of this cut. Add one for image-to-video inputs that require a first frame.');
    if (!shot.action) cutNotes.push('Write a prompt before generating this cut.');
    let motion = null;
    if (settings.motion) {
      motion = `${folder}/motion.mp4`;
      if (!await render([shot], 5, 5, motion)) return null;
      if (shot.length !== 5) cutNotes.push(shot.length < 5 ? 'The motion clip holds the final 3D frame to reach 5 s.' : 'The motion clip uses the first 5 s of the cut.');
    }
    cuts.push({ id: shot.id, number, name: shot.name, start: names.get(shot.id)?.start ?? round(packageStart), packageStart: round(packageStart), duration: shot.length, prompt,
      videoInputs: { aspectRatio: '16:9', generationSeconds: suggestedSeconds, images, motion },
      references: (shot.references ?? []).map(({ t, file }) => ({ t, file: file ? originals.get(file).path : null, insideCut: t < shot.length })),
      notes: cutNotes });
    if (cutNotes.length) notes.push(id);
    packageStart += shot.length;
  }
  const manifest = {
    format: 'aic.storyboard-video-inputs/1', revision: state.base, profile, scope, sourceAspectRatio: '16:9',
    storyboard: { path: mp4, ...MOVIE, duration: round(seconds) },
    originals: [...originals].map(([id, image]) => ({ id, name: image.name, type: image.type, path: image.path })),
    cuts,
  };
  add('storyboard.json', json(manifest));
  add('README.txt', text([
    `${settings.label}\n${settings.guide}`,
    'Start with storyboard.json. It lists each cut in order, the original timeline time, its location in the included MP4, the prompt file and the inputs to use.',
    'The 3D overview is an H.264 reference for framing, timing and motion. 2d/originals contains one unchanged original for every linked image. Cut reference starts include gaps and times outside shortened cuts.',
    ...(prepared.size ? ['Prepared PNGs are 1280 x 720 with the full image fitted on a black background. Original files are included separately.'] : []),
    'Review each cut note and upload the selected files by hand. Generation times are suggestions. The original storyboard and cut timings have not been changed.',
  ].join('\n\n') + '\n'));
  const archive = await zipInputs(archives, state.maxBytes, (index, count) => report(done + index / count, total));
  if (!archive) return null;
  return { bytes: archive, name: `Video inputs - ${profile}${scope === 'cut' ? ` - cut ${cuts[0].number}` : ''}.zip`, format: 'zip',
    of: scope === 'cut' ? { shots: [shots[0].id] } : undefined,
    notes: notes.length ? [`Check storyboard.json for timing and input notes on ${notes.length} cut${notes.length === 1 ? '' : 's'}.`] : [] };
}
