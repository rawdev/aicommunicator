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

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  return c;
});

async function crc32(blob) {
  let sum = -1;
  for await (const chunk of blob.stream()) for (const byte of chunk) sum = CRC[(sum ^ byte) & 255] ^ (sum >>> 8);
  return (sum ^ -1) >>> 0;
}

/** Store ZIP. Image and video input are already compressed, so keep their original bytes. */
export async function zipInputs(entries, maxBytes) {
  if (entries.length > 65535 || entries.reduce((sum, { blob }) => sum + blob.size, 0) > Math.min(maxBytes, 0xffffffff)) throw new Error('The ZIP exceeds the AIC file size limit.');
  const enc = new TextEncoder();
  const locals = [], central = [];
  let offset = 0, centralSize = 0;
  for (const { name, blob } of entries) {
    const bytes = enc.encode(name);
    const crc = await crc32(blob);
    const local = new Uint8Array(30 + bytes.length);
    const directory = new Uint8Array(46 + bytes.length);
    const l = new DataView(local.buffer), c = new DataView(directory.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
    l.setUint16(12, 33, true); l.setUint32(14, crc, true); l.setUint32(18, blob.size, true);
    l.setUint32(22, blob.size, true); l.setUint16(26, bytes.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
    c.setUint16(14, 33, true); c.setUint32(16, crc, true); c.setUint32(20, blob.size, true);
    c.setUint32(24, blob.size, true); c.setUint16(28, bytes.length, true); c.setUint32(42, offset, true);
    local.set(bytes, 30); directory.set(bytes, 46);
    locals.push(local, blob); central.push(directory);
    offset += local.length + blob.size; centralSize += directory.length;
  }
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
  if (offset + centralSize + 22 > Math.min(maxBytes, 0xffffffff)) throw new Error('The ZIP exceeds the AIC file size limit.');
  return new Blob([...locals, ...central, e.buffer], { type: 'application/zip' });
}
