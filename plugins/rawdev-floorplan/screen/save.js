// 저장하기. 그림(SVG, PNG)과 HTML 은 논리가 그린 것을 코어가 저장한다(saveOutput).
// openPlan3D 의 JSON 은 화면이 만들어 작업의 파일로 넣고(addFile), 결과물로 적고(output.add), 작업 폴더에 저장한다(downloadFile).
import { openPlan3D } from '../src/export.ts';
import { call } from './host.js';
import { byId, el, toast } from './dom.js';

const PICTURES = [['svg', 'SVG picture'], ['png', 'PNG picture'], ['html', 'HTML page, opens in any browser']];
const NAME = 'Floor plan.openplan3d.json';
const pause = () => new Promise((r) => { setTimeout(r, 0); });

export function makeSave(app) {
  let busy = false;
  let part = false;      // 보고 있는 층만 저장할지
  const say = (text) => { byId('making').textContent = text; byId('making').hidden = !text; };
  const told = (r, name) => { if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName ?? name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? name}`); else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true); };

  async function run(work, words) {
    if (busy) return;
    busy = true;
    say(words);
    await pause();
    try { await work(); } catch (err) { toast(`Could not save the file: ${err.message}`, true); } finally { busy = false; say(''); }
  }
  const project = () => run(async () => {
    const data = new Blob([JSON.stringify(openPlan3D(app.house), null, 1)], { type: 'application/json' });
    const added = await call('addFile', { name: NAME, data });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, format: 'openplan3d', name: NAME } }];
    let wrote = await call('applyOperation', { base: app.base, steps });
    // 만드는 동안 AI 가 작업을 고쳤으면 다시 읽고 한 번 더 적는다
    if (!wrote?.ok) { await app.refresh(); wrote = await call('applyOperation', { base: app.base, steps }); }
    if (!wrote?.ok) toast(`The file is in the work as ${added.file.id}, but it could not be added to the list of saved files: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true);
    if (app.caps.files.download !== true) { if (wrote?.ok) toast(`Added ${NAME} to the work`); return; }
    told(await call('downloadFile', { file: added.file.id, fileName: NAME }), NAME);
  }, 'Making the openPlan3D file');
  const picture = (format) => run(async () => {
    const view = { ...(part ? { floor: app.floor } : {}), ...(app.units === 'm2' ? {} : { units: app.units }) };
    const some = app.caps.outputView === true && Object.keys(view).length > 0;
    told(await call('saveOutput', { base: app.base, format, ...(format === 'png' ? { size: 2400 } : {}), ...(some ? { view } : {}) }), `the ${format.toUpperCase()}`);
  }, 'Saving the picture');

  /** 메뉴의 줄들. */
  const rows = (close) => {
    const off = !app.reader ? 'There is nothing to save yet' : busy ? 'Wait until the file being made is done' : app.readOnly() ? 'Files can be saved while this screen is open for your work' : '';
    const go = (fn) => () => { close(); void fn(); };
    const floors = app.house?.order.length ?? 0;
    if (floors < 2 || app.caps.outputView !== true) part = false;
    const files = app.caps.files?.addFile === true;
    return [
      floors > 1 && app.caps.outputView === true && el('label', {}, el('input', { type: 'checkbox', checked: part, on: { change: (e) => { part = e.target.checked; } } }), 'Pictures and page: only this floor'),
      ...PICTURES.filter(([f]) => (app.caps.output ?? []).includes(f)).map(([f, label]) => el('button', { type: 'button', 'data-save': f, disabled: Boolean(off), on: { click: go(() => picture(f)) } }, label)),
      files && el('button', { type: 'button', 'data-save': 'openplan3d', disabled: Boolean(off), on: { click: go(project) } }, 'openPlan3D project (JSON)'),
      (off || !files) && el('p', {}, off || 'This version of AIC cannot take files made by a screen. Update AIC'),
    ].filter(Boolean);
  };
  return { rows };
}
