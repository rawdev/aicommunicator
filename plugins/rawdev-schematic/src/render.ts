// AI 가 보는 그림과 저장하는 파일(renderOutput), AI 가 읽는 내용(readContent). 사람 화면이 닫혀 있어도 된다.
// 그림은 화면과 같은 코드(layout.js, draw.js)로 그린다.
import { htmlPage } from '@aic/plugin-sdk/html-page';
import { htmlPicturePart } from '@aic/plugin-sdk/html-picture';
import type { ProjectFail } from '@aic/plugin-sdk';
import type { PluginContent, PluginOutput } from '@aic/protocol';
import { schLayout } from './layout.js';
import { schMarks, schSvg } from './draw.js';
import { SCH_GRID } from './symbols.js';
import { notices, noticeLines } from './check.ts';
import { netIn, partIn, toLayout } from './circuit.ts';
import { bom, kicad, spice } from './export.ts';
import type { Circuit } from './model.ts';
import { netLines, partLines, wholeLines } from './say.ts';
import { boolInput, oneOf, onlyKeys, Reject } from './values.ts';

export const VIEWS = [
  { summary: 'The whole diagram. marks puts an orange box around parts that have a notice', input: { marks: 'true or false' }, example: { marks: true } },
  { summary: 'For read_content: the circuit as text (the default), a SPICE netlist, a parts list (BOM) as CSV grouped by kind, value and footprint, or a KiCad 10 schematic (.kicad_sch) placed like the drawing', input: { as: 'text, spice, bom or kicad', part: 'For text: one part id or reference', net: 'For text: one net id or name' }, example: { as: 'spice' } },
];
/** read_content 가 한 번에 싣는 글의 한도. 코어의 READ_CONTENT_LIMITS.textChars 와 같다. 넘는 파트는 코어가 통째로 빼므로 그 전에 알린다 */
const READ_CHARS = 200_000;
/** 1234567 을 1,234,567 로. 격리 실행기(QuickJS)에는 toLocaleString 의 묶음이 없다 */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
type View = Record<string, unknown>;

/** 그림의 이름. 사람이 받는 파일 이름에 들어간다 */
export const FILE_NAME = 'circuit';

export function picture(c: Circuit, marks: boolean, title: string): { svg: string; width: number; height: number } {
  const shape = toLayout(c);
  const L = schLayout(shape, {});
  const marked = marks ? [...new Set(notices(c).flatMap((n) => n.parts))] : [];
  const svg = schSvg(shape, L, { title, extra: marked.length ? schMarks(L, marked) : '' });
  const b = L.bounds;
  return { svg, width: (b.x1 - b.x0 + 6) * SCH_GRID, height: (b.y1 - b.y0 + 6) * SCH_GRID };
}

export function renderOutput(c: Circuit, req: { format: string; revision: string; view?: View }): PluginOutput | ProjectFail {
  if (req.format !== 'svg' && req.format !== 'html') return { error: 'UNSUPPORTED_CAPABILITY', summary: `Circuit Diagram makes svg and html (png is made from svg). It does not make ${req.format}. read_content gives a SPICE netlist, a BOM and a KiCad schematic` };
  const view = req.view ?? {};
  onlyKeys(view, ['marks'], 'The view of a picture');
  const marks = view.marks === undefined ? false : boolInput(view.marks, 'marks');
  if (!Object.keys(c.parts).length) throw new Reject('INVALID_STATE', 'There is nothing to draw yet. Draw the circuit with circuit.draw');
  const title = 'Circuit diagram';
  const made = picture(c, marks, title);
  const name = `${FILE_NAME}-${req.revision}`;
  if (req.format === 'svg') return { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: `${name}.svg`, content: made.svg };
  const part = htmlPicturePart({ src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(made.svg)}`, width: Math.round(made.width), height: Math.round(made.height), title });
  // 확대하는 버튼이 그림 위에 겹쳐 글을 가리지 않게, 버튼의 높이만큼 그림을 내린다(평면도 플러그인과 같다)
  const css = '[data-aic-part].aic-live > [data-aic-stage] { top: 46px; } body:not(.aic-fill) [data-aic-part].aic-live { height: calc(clamp(200px, var(--aic-h, 480px), 80vh) + 46px); }';
  return { ok: true, mediaType: 'text/html; charset=utf-8', fileName: `${name}.html`, content: htmlPage({ title, fill: true, css, body: [part] }) };
}

export function readContent(c: Circuit, req: { view?: View }): PluginContent {
  const view = req.view ?? {};
  onlyKeys(view, ['as', 'part', 'net'], 'The view of read_content');
  const as = view.as === undefined ? 'text' : oneOf(view.as, ['text', 'spice', 'bom', 'kicad'], 'as');
  if (!Object.keys(c.parts).length) throw new Reject('INVALID_STATE', 'There is nothing to read yet. Draw the circuit with circuit.draw');
  if (as !== 'text' && (view.part !== undefined || view.net !== undefined)) throw new Reject('INVALID_INPUT', `${as} is the whole circuit. Leave part and net out`);
  if (as === 'spice') return { parts: [{ type: 'text', text: 'A SPICE netlist (.cir) for ngspice or LTspice. Ground is node 0. Parts without a SPICE form, such as connectors, are comments. Diodes, transistors and chips need their .model or .subckt lines, listed at the end. It is a copy, so it does not follow later changes.' }, { type: 'text', text: spice(c, 'Circuit diagram') }] };
  if (as === 'bom') return { parts: [{ type: 'text', text: 'A parts list (BOM) as CSV, one line for each kind, value and footprint.' }, { type: 'text', text: bom(c) }] };
  if (as === 'kicad') {
    const head = 'A KiCad 10 schematic (.kicad_sch) placed like the drawing. Its symbols are inside the file, so it opens without KiCad libraries. Supply and ground nets are KiCad power symbols, nets drawn with labels are labels, and the other nets are wires, so KiCad names them by a pin (Net-(R1-Pad2)). All pins are passive. It is a copy, so it does not follow later changes.';
    const text = kicad(c);
    const size = Array.from(text).length;
    if (head.length + size > READ_CHARS) throw new Reject('RESOURCE_LIMIT', `The KiCad file of this circuit is ${grouped(size)} characters, more than read_content carries at once (${grouped(READ_CHARS)}). The person can save it from the export menu of the screen (KiCad schematic)`);
    return { parts: [{ type: 'text', text: head }, { type: 'text', text }] };
  }
  const all = notices(c);
  if (view.part !== undefined) { const id = partIn(c, view.part); return { parts: [{ type: 'text', text: [...partLines(c, id), ...noticeLines(all.filter((n) => n.parts.includes(id)))].join('\n') }] }; }
  if (view.net !== undefined) { const id = netIn(c, view.net); return { parts: [{ type: 'text', text: [...netLines(c, id), ...noticeLines(all.filter((n) => n.nets.includes(id)))].join('\n') }] }; }
  return { parts: [{ type: 'text', text: [...wholeLines(c), ...noticeLines(all)].join('\n') }] };
}
