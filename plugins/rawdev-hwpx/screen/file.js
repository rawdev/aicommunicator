// Opening an HWPX file and saving a new one. The bytes stay on the screen: the logic gets only what the reader
// found (doc.load), and the original file is kept as a file of the work, named by its id.
import { HwpxError, openPackage, readModel, sniff } from '../src/hwpx/read.ts';
import { newProblems, validateHwpx } from '../src/hwpx/validate.ts';
import { writeHwpx } from '../src/hwpx/write.ts';
import { busy, toast } from './dom.js';
import { call } from './host.js';

/** The most the screen sends when it opens a file, in UTF-8 bytes. The core takes a request of at most 8 MB; the logic checks the same number (LIMIT.modelBytes). */
export const MODEL_BYTES = 7_000_000;

export const HWP_HELP = 'This is an HWP file, the older format of Hangul. This screen reads HWPX only, so convert the file to HWPX first: with a Chrome extension that saves HWP as HWPX, the standard HWP to HWPX converter, or Save As HWPX in Hangul. Then pick the HWPX file here.';

export function fromDataUrl(url) {
  const comma = url.indexOf(',');
  const head = url.slice(0, comma);
  const body = url.slice(comma + 1);
  if (!/;base64$/i.test(head)) return new TextEncoder().encode(decodeURIComponent(body));
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
export function toDataUrl(bytes, type) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}

/** The original bytes of a file of the work: a data: address for a file kept in AIC, a Blob for one in the work folder. */
export async function bytesOf(file) {
  const r = await call('readFile', { file, original: true });
  if (!r?.ok) throw new Error(r?.summary ?? r?.reason ?? 'The file cannot be read');
  if (r.blob) return new Uint8Array(await r.blob.arrayBuffer());
  if (r.dataUrl) return fromDataUrl(r.dataUrl);
  throw new Error('AIC gave no bytes for this file. A large file must be in the work folder');
}

/** The person picks a file: read it and load what it holds, in one operation. */
export async function openFile(app) {
  let picked;
  try { picked = await call('pickFile', { accept: ['other'] }); } catch (e) { toast(e.message, true); return; }
  if (!picked?.ok) { if (!picked?.cancelled) toast(picked?.summary ?? picked?.error ?? 'Could not add the file', true); return; }
  busy('Reading the file');
  try {
    const bytes = await bytesOf(picked.file.id);
    if (sniff(bytes) === 'hwp') { app.help(HWP_HELP); return; }
    const pkg = openPackage(bytes);
    const { model, size, source } = modelOf(pkg, { file: picked.file.id, name: picked.file.fileName || 'document.hwpx' });
    if (size > MODEL_BYTES) { toast(`This document is too large for one screen: what the screen read from it is ${(size / 1e6).toFixed(1)} MB, and a screen takes ${MODEL_BYTES / 1e6} MB. Split it in Hangul and open a part.`, true); return; }
    const res = await call('applyOperation', { base: app.base, steps: [{ op: 'doc.load', input: { model, replace: Boolean(app.model?.doc) } }] });
    if (!res?.ok) { toast(res?.summary ?? res?.error ?? 'Could not load the document', true); return; }
    app.keepOriginal(picked.file.id, pkg, bytes);
    app.help('');
    const without = source ? '' : '. It is too large to send with its XML, so the AI can change its text and formats but not its XML (table rows, pictures)';
    toast(app.model?.doc ? `Opened ${picked.file.fileName}${without}. Undo brings back the document before it` : `Opened ${picked.file.fileName}${without}`);
    await app.refresh();
  } catch (e) {
    toast(e instanceof HwpxError ? e.message : `Could not read the file: ${e.message}`, true);
  } finally { busy(''); }
}

/**
 * What the screen sends for a file: with the XML of the paragraphs and the definitions of header.xml, so the AI can
 * read and change the XML; without them when that is larger than a screen takes.
 */
export function modelOf(pkg, opts) {
  const sizeOf = (m) => new TextEncoder().encode(JSON.stringify(m)).length;
  const model = readModel(pkg, opts);
  const size = sizeOf(model);
  if (size <= MODEL_BYTES) return { model, size, source: true };
  const plain = readModel(pkg, { ...opts, source: false });
  return { model: plain, size: sizeOf(plain), source: false };
}

const cleanName = (s) => s.replace(/\.hwpx$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';

/** Writes the new file from the original and the records, checks it, adds it to the work and saves it in the work folder. */
export async function saveFile(app) {
  const orig = app.original;
  const doc = app.model?.items?.[app.model.doc];
  if (!doc || !orig?.pkg || orig.file !== doc.file) { toast('The original file is not read yet, so the document cannot be saved', true); return; }
  busy('Writing the HWPX file');
  try {
    // the pictures pic.add put in come from files of the work: their original bytes go into the new file
    const pictures = new Map();
    const used = new Set(Object.values(app.model.items).filter((x) => x.type === 'pic').map((x) => x.bin));
    for (const [id, b] of Object.entries(doc.bins ?? {})) {
      if (!b.file || !used.has(id) || pictures.has(b.file)) continue;
      try { pictures.set(b.file, await bytesOf(b.file)); } catch (e) { toast(`The picture ${id} (${b.file}) cannot be read, so the file was not saved: ${e.message}`, true); return; }
    }
    const out = writeHwpx(orig.pkg, app.model, { pictures });
    orig.check ??= validateHwpx(orig.bytes);
    const after = validateHwpx(out.bytes, { original: orig.bytes });
    const broken = newProblems(orig.check, after).filter((p) => p.level === 'error');
    if (broken.length) { toast(`The new file did not pass the check, so it was not saved: ${broken.slice(0, 3).map((p) => p.message).join('; ')}`, true); return; }
    const name = `${cleanName(doc.name)} (edited).hwpx`;
    const added = await call('addFile', { name, data: new Blob([out.bytes], { type: 'application/hwp+zip' }) });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, name } }];
    let wrote = await call('applyOperation', { base: app.base, steps });
    if (!wrote?.ok) { await app.refresh(); wrote = await call('applyOperation', { base: app.base, steps }); }
    if (!wrote?.ok) { toast(`The file is in the work as ${added.file.id}, but it could not be listed: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true); return; }
    const same = out.report.changed.length === 0 ? ' Nothing was changed, so it is the same as the original.' : '';
    if (app.caps.files?.download !== true) { toast(`Added ${name} to the work.${same}`); return; }
    const r = await call('downloadFile', { file: added.file.id, fileName: name });
    if (r?.ok) toast(`${r.savedTo === 'folder' ? `Saved ${r.fileName ?? name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? name}`}.${same} Open it in Hangul to check the layout.`);
    else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true);
  } catch (e) {
    toast(e instanceof HwpxError ? e.message : `Could not write the file: ${e.message}`, true);
  } finally { busy(''); }
}
