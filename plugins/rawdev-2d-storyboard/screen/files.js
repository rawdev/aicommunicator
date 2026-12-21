import { call } from './host.js';

const fromData = (address, type) => {
  const start = address.indexOf(';base64,');
  if (start < 0) throw new Error('AIC returned an unsupported file encoding.');
  const base64 = address.slice(start + 8);
  const bytes = Uint8Array.fromBase64?.(base64) ?? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type });
};

export async function original(id) {
  const file = await call('readFile', { file: id, original: true });
  if (!file?.ok) throw new Error(file?.summary ?? `The original file ${id} is unavailable.`);
  const type = file.mediaType?.split(';')[0] ?? 'application/octet-stream';
  const blob = file.blob instanceof Blob ? file.blob : file.dataUrl && fromData(file.dataUrl, type);
  if (!blob) throw new Error(`The original file ${id} is unavailable.`);
  return { blob, type, name: file.fileName };
}

export function mediaCache() {
  const images = new Map();
  const videos = new Map();
  function cached(map, id, read) {
    if (!map.has(id)) map.set(id, read().catch((error) => { map.delete(id); throw error; }));
    return map.get(id);
  }
  return {
    image(id, full = false) {
      return cached(images, `${id}:${full}`, async () => {
        let result = await call('readFile', { file: id, ...(full ? { original: true } : {}) });
        if (full && (!result?.ok || (!result?.blob && !result?.dataUrl))) result = await call('readFile', { file: id });
        if (!result?.ok || !result.mediaType?.startsWith('image/')) throw new Error(`Image ${id} could not be read.`);
        if (result.dataUrl) return result.dataUrl;
        if (!(result.blob instanceof Blob)) throw new Error(`Image ${id} could not be read.`);
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(result.blob);
        });
      });
    },
    video(id) { return cached(videos, id, async () => {
      const { blob, type } = await original(id);
      if (!type.startsWith('video/')) throw new Error(`Video ${id} could not be read.`);
      return URL.createObjectURL(blob.type.startsWith('video/') ? blob : new Blob([blob], { type }));
    }); },
    keep(ids) {
      for (const key of images.keys()) if (!ids.has(key.split(':')[0])) images.delete(key);
      for (const [id, url] of videos) if (!ids.has(id)) { videos.delete(id); void url.then(URL.revokeObjectURL, () => {}); }
    },
  };
}

export function measureVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let watchdog, finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      const seconds = video.duration;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      if (error || !Number.isFinite(seconds) || seconds <= 0) reject(new Error('The browser could not read the video duration. Try a supported MP4 or WebM file.'));
      else resolve(seconds);
    };
    video.preload = 'metadata';
    video.addEventListener('loadedmetadata', () => finish(false), { once: true });
    video.addEventListener('error', () => finish(true), { once: true });
    watchdog = setTimeout(() => finish(true), 12000);
    video.src = url;
  });
}

export { zipInputs } from '@aic/plugin-sdk/zip';
