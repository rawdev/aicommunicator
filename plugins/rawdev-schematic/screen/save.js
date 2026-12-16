// 내보내기. 그림(SVG, PNG)과 HTML 은 논리가 그린 것을 코어가 저장한다(saveOutput). PNG 는 코어가 SVG 를 그려 만든다.
// SPICE 넷리스트(.cir), 부품 목록(.csv), KiCad 회로도(.kicad_sch)는 화면이 논리와 같은 export.ts 로 만들어 작업의 파일로 넣고(addFile),
// 결과물로 적고(output.add), 작업 폴더에 저장한다(downloadFile). 평면도의 openPlan3D 파일과 같은 방법이다.
// KiCad 회로도는 export.ts 가 그림과 같은 배치(layout.js)의 자리와 선분으로 만들므로 AI 가 read_content 로 읽는 것과 같은 파일이다.
import { bom, kicad, spice } from '../src/export.ts';
import { call } from './host.js';
import { byId, el, toast } from './dom.js';

const PICTURES = [['svg', 'SVG picture'], ['png', 'PNG picture'], ['html', 'HTML page, opens in any browser']];
/** 화면이 만드는 파일: 형식(model.ts 의 FORMATS), 이름, 종류, 메뉴의 글, 만드는 동안의 글 */
const FILES = [
  { format: 'spice', name: 'circuit.cir', type: 'text/plain', label: 'SPICE netlist (.cir)', making: 'Making the netlist', make: (c) => spice(c, 'Circuit') },
  { format: 'bom', name: 'parts.csv', type: 'text/csv', label: 'Parts list (.csv)', making: 'Making the parts list', make: (c) => bom(c) },
  { format: 'kicad', name: 'circuit.kicad_sch', type: 'text/plain', label: 'KiCad schematic (.kicad_sch)', making: 'Making the KiCad schematic', make: (c) => kicad(c) },
];
const pause = () => new Promise((r) => { setTimeout(r, 0); });

export function makeSave(app) {
  let busy = false;
  const say = (text) => { byId('making').textContent = text; byId('making').hidden = !text; };
  const told = (r, name) => { if (r?.ok) toast(r.savedTo === 'folder' ? `Saved ${r.fileName ?? name} to the work folder: ${r.path ?? r.fileName}` : `Downloaded ${r.fileName ?? name}`); else if (!r?.cancelled) toast(r?.summary ?? r?.error ?? 'Could not save the file', true); };

  async function run(work, words) {
    if (busy) return;
    busy = true;
    say(words);
    await pause();
    try { await work(); } catch (err) { toast(`Could not save the file: ${err.message}`, true); } finally { busy = false; say(''); }
  }
  const file = (f) => run(async () => {
    const data = new Blob([f.make(app.circuit)], { type: f.type });
    const added = await call('addFile', { name: f.name, data });
    if (!added?.ok) { if (!added?.cancelled) toast(added?.summary ?? added?.error ?? 'Could not add the file to the work', true); return; }
    const steps = [{ op: 'output.add', input: { file: added.file.id, format: f.format, name: f.name } }];
    let wrote = await call('applyOperation', { base: app.base, steps });
    // 만드는 동안 AI 가 작업을 고쳤으면 다시 읽고 한 번 더 적는다
    if (!wrote?.ok) { await app.refresh(); wrote = await call('applyOperation', { base: app.base, steps }); }
    if (!wrote?.ok) toast(`The file is in the work as ${added.file.id}, but it could not be added to the list of saved files: ${wrote?.summary ?? wrote?.error ?? 'no reason given'}`, true);
    if (app.caps.files.download !== true) { if (wrote?.ok) toast(`Added ${f.name} to the work`); return; }
    told(await call('downloadFile', { file: added.file.id, fileName: f.name }), f.name);
  }, f.making);
  // 저장하는 그림에는 알림의 주황 네모를 넣지 않는다(view 없이 그린 전체)
  const picture = (format) => run(async () => {
    told(await call('saveOutput', { base: app.base, format, ...(format === 'png' ? { size: 2400 } : {}) }), `the ${format.toUpperCase()}`);
  }, 'Saving the picture');

  /** 메뉴의 줄들. */
  const rows = (close) => {
    const off = !app.L ? 'There is nothing to export yet' : busy ? 'Wait until the file being made is done' : app.readOnly() ? 'Files can be exported while this screen is open for your work' : '';
    const go = (fn) => () => { close(); void fn(); };
    const files = app.caps.files?.addFile === true;
    return [
      ...PICTURES.filter(([f]) => (app.caps.output ?? []).includes(f)).map(([f, label]) => el('button', { type: 'button', 'data-save': f, disabled: Boolean(off), on: { click: go(() => picture(f)) } }, label)),
      ...(files ? FILES.map((f) => el('button', { type: 'button', 'data-save': f.format, disabled: Boolean(off), on: { click: go(() => file(f)) } }, f.label)) : []),
      (off || !files) && el('p', {}, off || 'This version of AIC cannot take files made by a screen. Update AIC'),
    ].filter(Boolean);
  };
  return { rows };
}
