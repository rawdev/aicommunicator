// 저장하기. ABC, MIDI, WAV, MusicXML 은 화면이 만들어 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에 저장한다(downloadFile).
// SVG 와 PNG 는 논리가 그린 것을 코어가 저장한다(saveOutput).
import { midiOf, musicXmlOf } from '../src/files.js';
import { compose } from '../src/score.js';
import { render, wavOf } from '../src/synth.js';
import { call } from './host.js';
import { byId, el, toast } from './dom.js';
import { heardNotes } from './play.js';

const cleanName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Music';
const pause = () => new Promise((r) => { setTimeout(r, 0); });

/** 만드는 것. range 는 고른 마디의 { from, to }(compose 의 순서)이거나 빈 것이다. */
export const FILES = [
  { format: 'mid', label: 'MIDI, for music programs', make: (doc, range) => new Blob([midiOf(ABCJS, doc, range)], { type: 'audio/midi' }) },
  { format: 'musicxml', label: 'MusicXML, for notation programs', make: (doc, range) => new Blob([musicXmlOf(doc, range)], { type: 'application/vnd.recordare.musicxml+xml' }) },
  {
    format: 'wav', label: 'WAV, the sound you hear here',
    make: async (doc, range, maxBytes) => {
      const some = { ...doc, bars: range.to === undefined ? doc.bars : doc.bars.slice(range.from, range.to) };
      const notes = heardNotes(doc, range.to === undefined ? {} : { items: some.bars.flatMap((b) => doc.voices.map((v) => ({ bar: b.id, voice: v.id, i: null }))) });
      const end = notes.reduce((n, x) => Math.max(n, x.t + x.d), 0) + 1;
      const rate = end * 44100 * 2 > Math.min(maxBytes, 60e6) ? 22050 : 44100;
      return new Blob([wavOf(await render(notes, rate, pause), rate)], { type: 'audio/wav' });
    },
  },
  { format: 'abc', label: 'ABC text', make: (doc, range) => new Blob([compose(doc, range).abc], { type: 'text/plain' }) },
];
const PICTURES = [['svg', 'SVG picture'], ['png', 'PNG picture']];

export function makeSave(app) {
  let busy = false;
  let part = false;      // 고른 마디만 저장할지
  const say = (text) => { byId('making').textContent = text; byId('making').hidden = !text; };
  const range = () => {
    const at = app.pick.items.map((x) => app.sheet.bars.indexOf(x.bar));
    return part && at.length ? { from: Math.min(...at), to: Math.max(...at) + 1 } : {};
  };
  const told = (r, name) => { if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName ?? name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? name}`); else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true); };
  const tail = (r) => (r.to === undefined ? '' : r.to - r.from === 1 ? `, bar ${r.from + 1}` : `, bars ${r.from + 1} to ${r.to}`);

  async function run(work, words) {
    if (busy) return;
    busy = true;
    say(words);
    await pause();
    try { await work(); } catch (err) { toast(`Could not make the file: ${err.message}`, true); } finally { busy = false; say(''); }
  }
  const file = (x) => run(async () => {
    const r = range();
    const blob = await x.make(app.doc, r, app.caps.files.maxBytes ?? Infinity);
    const name = `${cleanName(app.doc.score.title.split('\n')[0])}${tail(r)}.${x.format}`;
    say('Saving the file');
    const added = await call('addFile', { name, data: blob });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, format: x.format, name, ...(r.to === undefined ? {} : { bars: { from: app.sheet.bars[r.from], to: app.sheet.bars[r.to - 1] } }) } }];
    let wrote = await call('applyOperation', { base: app.base, steps });
    // 만드는 동안 AI 가 작업을 고쳤으면 다시 읽고 한 번 더 적는다
    if (!wrote?.ok) { await app.refresh(); wrote = await call('applyOperation', { base: app.base, steps }); }
    if (!wrote?.ok) toast(`The file is in the work as ${added.file.id}, but it could not be added to the list of saved files: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true);
    if (app.caps.files.download !== true) { if (wrote?.ok) toast(`Added ${name} to the work`); return; }
    told(await call('downloadFile', { file: added.file.id, fileName: name }), name);
  }, `Making ${x.format === 'musicxml' ? 'MusicXML' : x.format.toUpperCase()}`);
  const picture = (format) => run(async () => {
    const r = range();
    const view = r.to === undefined ? null : { from: app.sheet.bars[r.from], to: app.sheet.bars[r.to - 1] };
    told(await call('saveOutput', { base: app.base, format, ...(format === 'png' ? { size: 2048 } : {}), ...(view ? { view } : {}) }), `the ${format.toUpperCase()}`);
  }, 'Saving the picture');

  /** 메뉴의 줄들. */
  const rows = (close) => {
    const files = app.caps.files?.addFile === true;
    const off = !app.doc.bars.length ? 'There is no music yet' : busy ? 'Wait until the file being made is done' : app.readOnly() ? 'Files can be made while this screen is open for work' : '';
    const picked = app.pick.items.length > 0;
    if (!picked) part = false;
    const views = app.caps.outputView === true;
    const go = (fn) => () => { close(); void fn(); };
    const box = picked ? el('input', { type: 'checkbox', checked: part, on: { change: (e) => { part = e.target.checked; for (const b of document.querySelectorAll('#menu [data-picture]')) b.disabled = Boolean(off) || (part && !views); } } }) : null;
    return [
      box && el('label', {}, box, 'Only the picked bars'),
      ...(files ? FILES.map((x) => el('button', { type: 'button', 'data-save': x.format, disabled: Boolean(off), on: { click: go(() => file(x)) } }, x.label)) : []),
      ...PICTURES.filter(([f]) => (app.caps.output ?? []).includes(f)).map(([f, label]) => el('button', { type: 'button', 'data-save': f, 'data-picture': '', disabled: Boolean(off) || (part && !views), on: { click: go(() => picture(f)) } }, label)),
      off || !files ? el('p', {}, off || 'This version of AIC cannot take files made by a screen. Update AIC') : null,
    ].filter(Boolean);
  };
  return { rows };
}
