// 회로도의 논리(docs/ko/history/draft_plugin_schematic.md). QuickJS 안에서 돌아가는 순수 함수들이다. rawdev 의 개인 플러그인이고 공식 플러그인이 아니다.
// 부품(part)과 넷(net)을 record 로 두고, 선과 위치는 저장하지 않는다. 그림은 그때그때 부품과 넷으로 놓고 긋는다(layout.js).
// 화면과 AI 의 그림과 저장한 파일이 같은 코드(symbols.js, layout.js, draw.js)로 그린다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection: 화면이 보낸 고른 것(rawdev.schematic/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput: 회로도 그림(svg)과 혼자 열리는 쪽(html).
// - readContent: 회로의 글, SPICE 넷리스트, 부품 목록(BOM), KiCad 회로도(export.ts). KiCad 회로도는 한 번에 싣는 한도(200,000자)를 넘으면 거절한다.
import type { CallContext, Description, PlanResult, PluginLogic, ProjectFail, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { PendingChange, Scope } from '@aic/protocol';
import { errors, freshNotices, noticeLines, notices } from './check.ts';
import { netName, partText } from './circuit.ts';
import { changesOf, FORMATS, modelOf, PREFIX, recordProblem, refsOf, TYPES, type Model, type OutputContent, type Type } from './model.ts';
import { operate, OPERATIONS, type Mint } from './ops.ts';
import { readContent, renderOutput, VIEWS } from './render.ts';
import { describeSelection, HEAD, netLines, noticesOn, partLines, wholeLines } from './say.ts';
import { bad, got, LIMIT, missing, objectInput, oneOf, onlyKeys, Reject, some } from './values.ts';

export const PACKAGE_ID = 'rawdev.schematic';
export const VERSION = '0.1.1';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Circuit Diagram';

type S = StateSnapshot;

// --- 조작 ---

/** 조작이 만드는 주된 것. AI 가 준 이름(as)은 그것이 갖는다 */
const MAKES: Record<string, string> = { 'part.add': 'pt' };
/** 답에 적는 새 알림의 수 */
const NEWS = 12;

function plan(s: S, op: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): PlanResult {
  const input = op.input ?? {};
  if (op.op === 'output.add') return addOutput(s, op.as ?? `$~${ctx.stepIndex}.0`, objectInput(input, 'output.add'));
  if (op.op === 'output.remove') return dropOutput(s, objectInput(input, 'output.remove'));
  if (op.as && !MAKES[op.op]) throw bad(`${op.op} makes nothing new to name. Leave as out`);
  const { circuit } = modelOf(s);
  let named = op.as;
  let n = 0;
  const mint: Mint = (prefix, main) => {
    if (named && main && prefix === MAKES[op.op]) { const id = named; named = undefined; return id; }
    let id: string;
    do { id = `$~${ctx.stepIndex}.${n}`; n += 1; } while (ctx.tempNames.includes(id));
    return id;
  };
  const done = operate(circuit, op.op, input, mint);
  const changes = changesOf(circuit, done.circuit);
  if (!changes.length) throw new Reject('INVALID_STATE', `${done.text}. Nothing is different from before`);
  const fresh = freshNotices(circuit, done.circuit);
  const news = fresh.slice(0, NEWS).map((x) => x.text);
  const summary = [done.text, ...(news.length ? [`New to look at: ${news.join('; ')}${fresh.length > NEWS ? `; and ${fresh.length - NEWS} more` : ''}`] : [])].join('. ');
  return { changes, summary };
}
function addOutput(s: S, id: string, o: Record<string, unknown>): PlanResult {
  onlyKeys(o, ['file', 'format', 'name'], 'output.add');
  const { file } = o;
  if (typeof file !== 'string' || !/^file-\d+$/.test(file)) throw bad(`file is the id of a file in this work, such as file-3. Got: ${got(file)}`);
  if (s.files && !s.files[file]) throw missing(`There is no file ${file} in this work`);
  const format = oneOf(o.format, FORMATS, 'format');
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 200) : s.files?.[file]?.fileName ?? file;
  if (modelOf(s).outputs.length >= LIMIT.outputs) throw new Reject('RESOURCE_LIMIT', `A circuit keeps at most ${LIMIT.outputs} saved files. Take some out with output.remove`);
  return { changes: [{ id, type: 'output', after: { file, format, name } satisfies OutputContent, prefix: PREFIX.output }], summary: `Kept ${name} (${file}) with the circuit` };
}
function dropOutput(s: S, o: Record<string, unknown>): PlanResult {
  onlyKeys(o, ['id'], 'output.remove');
  const r = typeof o.id === 'string' && Object.hasOwn(s.records, o.id) ? s.records[o.id] : undefined;
  if (r?.type !== 'output') throw missing(`There is no saved file ${got(o.id)}`);
  return { changes: [{ id: r.id, type: 'output', after: null }], summary: `Took ${(r.content as OutputContent).name} out of the saved files. The file stays in the work` };
}

// --- 검사 ---

/** 조작은 틀린 회로를 만들지 않는다. 여기서는 합치기나 되돌리기로 온 것까지 본다(draft 4절의 틀림) */
function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const { records } = candidate;
  for (const id of changed) {
    const r = records[id];
    if (!r) continue;
    const p = recordProblem(r);
    if (p) out.push({ level: 'error', code: 'bad_record', record: r.id, message: `${r.type} ${r.id} is not valid: ${p}` });
  }
  if (out.length) return out;
  if (!changed.some((id) => (records[id]?.type ?? 'part') !== 'output')) return out;
  const { circuit } = modelOf(candidate);
  for (const e of errors(circuit)) out.push({ level: 'error', ...e });
  const [parts, nets] = [Object.keys(circuit.parts).length, Object.keys(circuit.nets).length];
  if (parts > LIMIT.parts) out.push({ level: 'error', code: 'too_many_parts', record: Object.keys(circuit.parts)[0], message: `A circuit can have ${LIMIT.parts} parts (there would be ${parts})` });
  if (nets > LIMIT.nets) out.push({ level: 'error', code: 'too_many_nets', record: Object.keys(circuit.nets)[0], message: `A circuit can have ${LIMIT.nets} nets (there would be ${nets})` });
  return out;
}

// --- 읽기 ---

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const m = modelOf(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  return ids.length ? part(s, m, [...new Set(ids)], star) : whole(m, star);
}
function whole({ circuit, outputs }: Model, star: (id: string) => string): ProjectResult {
  const json = { version: 1, circuit, outputs };
  const saved = outputs.length ? [`Saved files: ${some(outputs.map((o) => `${o.id} ${o.name} ${o.format} ${o.file}`), 20)}`] : [];
  return { text: [...wholeLines(circuit, star), ...noticeLines(notices(circuit)), ...saved].join('\n'), json, scopeLabel: 'The whole circuit' };
}
function part(s: S, { circuit, outputs }: Model, ids: string[], star: (id: string) => string): ProjectResult {
  const lines = [HEAD];
  const records = new Set<string>();
  for (const id of ids) {
    const type = Object.hasOwn(s.records, id) ? (s.records[id].type as Type) : undefined;
    if (!type || !TYPES.includes(type)) throw missing(`There is no ${got(id)} in this circuit. A scope is the id of a part, a net or a saved file, such as "${Object.keys(circuit.parts)[0] ?? 'pt1'}"`);
    records.add(id);
    if (type === 'output') { const o = outputs.find((x) => x.id === id)!; lines.push(`Saved file ${id}: ${o.name}, ${o.format}, ${o.file}`); continue; }
    lines.push(...(type === 'part' ? partLines(circuit, id, star) : netLines(circuit, id, star)));
  }
  lines.push(...noticeLines(noticesOn(notices(circuit), ids)));
  const label = (id: string) => (circuit.parts[id] ? partText(circuit.parts[id]) : circuit.nets[id] ? `net ${netName(circuit.nets[id])}` : `saved file ${id}`);
  return {
    text: lines.join('\n'),
    json: { version: 1, records: Object.fromEntries(ids.map((id) => [id, { type: s.records[id].type, ...(s.records[id].content as object) }])) },
    scopeLabel: ids.length === 1 ? label(ids[0]) : `${ids.length} parts of the circuit`,
    records: [...records],
  };
}

// --- 설명 ---

const PART = {
  ref: 'Reference such as R1, C2, U1, Q1, D1, J1. Unique',
  kind: 'resistor, capacitor, capacitor-polarized, inductor, fuse, crystal, diode, led, zener, schottky, npn, pnp, nmos, pmos, voltage-source, current-source, battery, switch, push-button, connector, test-point, chip, opamp. Another word draws a box with that name',
  value: 'Such as 10k, 100n, 22u, 2N3904, NE555, 9V',
  footprint: 'Such as 0805 or Package_SO:SOIC-8. Kept for the parts list and the export',
  pins: 'Only for chip, connector, opamp and other boxes: a number such as 8, or [{ n: "1", name: "GND", side: "left|right|top|bottom" }, "VCC", ...]. A name alone gets the next number. An opamp has +, -, OUT, V+, V-',
  at: '[x, y] in grid steps (1.27 mm), only to fix a place. Leave it out and the drawing places the part',
  turn: '0, 90, 180 or 270 degrees clockwise',
  note: 'A short note',
  nc: 'Pins left open on purpose, such as ["5"]. They are not reported as unconnected',
};
const NET = '[{ name: "VOUT", pins: ["U1.OUT", "C2.1", "R3.2"], power: "3.3V" }]. power only for supply nets: "0V" is ground, then the drawing shows a supply symbol at each pin and no wires. A pin is reference.pin, by number or by pin name';

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  markGuide: 'Plain text.',
  aiGuide: [
    'A circuit diagram for talking about a circuit: what the parts are and how they connect. It is a draft, not a simulator and not a PCB tool. You write the parts and the nets. The drawing places the parts and draws the wires by itself. The person looks at it, picks a part, a pin, a wire or a notice, and says what to change. The person cannot draw or drag things. This is a personal plugin by rawdev, not an official AIC plugin.',
    'A net is a list of pins that are connected, such as VOUT: U1.OUT, C2.1, R3.2. A pin is the reference and the pin number or pin name with a dot. Two-pin parts have pins 1 and 2 (diodes and LEDs also A and K, polarized capacitors, batteries and voltage sources also + and -). Transistors have B, C, E or G, D, S. A pin is on one net only.',
    'Supplies and ground are nets with a power: { name: "GND", power: "0V", pins: [...] }, { name: "VCC", power: "5V", pins: [...] }. Do not add parts for them. Every circuit should have a ground net.',
    'New circuit: one circuit.draw with all parts and nets. Give chips their pins with names and a side when it helps the drawing: inputs left, outputs right, supply top, ground bottom.',
    'Changes: send only what changes. part.add with connect adds a part and wires it. pin.connect and pin.disconnect move single pins. net.merge joins two nets. Do not draw the circuit again for a small change. Ids never change, and references work too.',
    'A change that cannot be is refused, and nothing changes. The answer says why and what to do.',
    'After a change, the answer lists what is new to look at: a pin that is not connected, a net with one pin, two supplies joined, a source with both ends on one net, no ground, a part placed beside a pin that is gone. Tell the person about each one in plain words and offer a fix. Mark pins that stay open with nc.',
    'Placing: the drawing puts each decoupling capacitor beside the supply pin it serves, so you rarely need part.move. When the person wants a part next to a pin, use part.move beside; the part then follows that pin. Use at only for a place on the sheet the person names. A fixed part on a signal path brings the parts connected to it along.',
    'These checks only look at connections. They do not compute voltages or currents and do not check part ratings. Say so when the person asks whether the circuit works. read_content { "as": "spice" } gives a netlist to simulate elsewhere.',
    'Use read_image to look at the drawing: { "marks": true } shows the parts with a notice. read_concept gives the parts and nets; a part or net id as the scope gives its details. read_content { "as": "bom" } gives the parts list as CSV.',
    'The person can save the drawing as SVG, PNG or HTML, the netlist as .cir, the parts list as .csv and a KiCad 10 schematic as .kicad_sch from the export menu. read_content { "as": "kicad" } gives the same KiCad file when it fits in one read (200,000 characters, about 80 parts).',
    'For KiCad, write footprint as a KiCad footprint name, such as Resistor_SMD:R_0603_1608Metric. A short name such as 0603 is kept in the file, but KiCad cannot find that footprint.',
  ].join('\n'),
  operations: [
    {
      op: 'circuit.draw', summary: 'Draw a whole circuit: parts and nets in one call',
      input: { parts: `[{ ${Object.entries(PART).map(([k, v]) => `${k}: ${v}`).join('; ')} }]`, nets: NET, replace: 'true throws away the parts and nets that are there' },
      example: { op: 'circuit.draw', input: { parts: [{ ref: 'BT1', kind: 'battery', value: '9V' }, { ref: 'R1', kind: 'resistor', value: '470' }, { ref: 'D1', kind: 'led', value: 'red' }], nets: [{ name: 'VCC', power: '9V', pins: ['BT1.+', 'R1.1'] }, { name: 'LED', pins: ['R1.2', 'D1.A'] }, { name: 'GND', power: '0V', pins: ['D1.K', 'BT1.-'] }] } },
    },
    { op: 'part.add', input: { ...PART, connect: '{ "1": "VOUT", "2": "GND" }: pin to net name. A net that is not there is made' }, summary: 'Add one part and connect its pins', example: { op: 'part.add', input: { ref: 'C3', kind: 'capacitor', value: '100n', connect: { 1: 'VCC', 2: 'GND' } } } },
    { op: 'part.set', input: { part: 'Reference or part id', kind: PART.kind, value: 'New value, or null', footprint: 'Footprint, or null', pins: PART.pins, note: 'Note, or null', nc: 'Pins left open on purpose, or null', turn: PART.turn }, summary: 'Change a part. Pins that are gone come off their nets', example: { op: 'part.set', input: { part: 'R3', value: '4.7k', footprint: '0603' } } },
    { op: 'part.remove', input: { part: 'Reference or part id', parts: 'Or a list of them' }, summary: 'Remove parts. Their pins come off the nets, and nets with no pins left go away', example: { op: 'part.remove', input: { parts: ['R3', 'C2'] } } },
    { op: 'part.rename', input: { part: 'Reference or part id', to: 'New reference' }, summary: 'Change a reference. The nets follow', example: { op: 'part.rename', input: { part: 'R3', to: 'R10' } } },
    { op: 'part.move', input: { part: 'Reference or part id', at: '[x, y] grid steps to fix it, or null', beside: 'A pin of another part such as "U1.VCC": keep the part next to that pin wherever the other part goes, or null', turn: '0, 90, 180, 270, or null', free: 'true lets the drawing place it again (clears at and beside)' }, summary: 'Fix or free the place and the turn of a part. Only when the person asks for a place', example: { op: 'part.move', input: { part: 'C3', beside: 'U1.VCC' } } },
    { op: 'pin.connect', input: { pins: 'Pins such as ["R1.2", "U1.OUT"]', net: 'Net name or id. A new name makes a new net. Without it the pins join the net one of them is on', power: 'Only for a new net' }, summary: 'Connect pins to a net', example: { op: 'pin.connect', input: { pins: ['R5.2', 'U1.OUT'], net: 'VOUT' } } },
    { op: 'pin.disconnect', input: { pins: 'Pins such as ["R1.2"]' }, summary: 'Take pins off their nets', example: { op: 'pin.disconnect', input: { pins: ['C2.1'] } } },
    { op: 'net.rename', input: { net: 'Net name or id', to: 'New name, no spaces' }, summary: 'Rename a net', example: { op: 'net.rename', input: { net: 'N3', to: 'FB' } } },
    { op: 'net.merge', input: { nets: 'Two or more net names or ids. The first stays', name: 'Name of the joined net' }, summary: 'Join nets into one', example: { op: 'net.merge', input: { nets: ['N3', 'VOUT'] } } },
    { op: 'net.set', input: { net: 'Net name or id', power: '"5V", "3.3V", "-12V", "0V" for ground, or null for a signal net' }, summary: 'Make a net a supply or ground, or a signal again', example: { op: 'net.set', input: { net: 'GND', power: '0V' } } },
    { op: 'output.add', input: { file: 'File id such as file-3, already in this work', format: FORMATS.join(', '), name: 'Name' }, summary: 'Keep a saved file with the circuit. The screen does this when the person exports', example: { op: 'output.add', input: { file: 'file-3', format: 'spice', name: 'circuit.cir' } } },
    { op: 'output.remove', input: { id: 'Output id' }, summary: 'Take a file out of the saved files. The file stays in the work', example: { op: 'output.remove', input: { id: 'ex1' } } },
  ],
  views: VIEWS,
};
/** 설명에 적은 조작과 있는 조작이 같은지 시험이 본다 */
export const DESCRIBED = DESCRIPTION.operations.map((o) => o.op);
export const KNOWN = [...OPERATIONS, 'output.add', 'output.remove'];

// --- 계약 ---

const run = <T>(f: () => T): T | ProjectFail => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan: (state, op, ctx) => run(() => plan(state, op, ctx)),
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Circuit Diagram does not make text output for the AI to rewrite. It gives svg and html, and read_content gives the circuit as text, SPICE, BOM or a KiCad schematic' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = Object.hasOwn(state.records, target.id) ? state.records[target.id] : undefined;
    if (!r || !TYPES.includes(r.type as Type)) return { found: false };
    if (r.type === 'output') return { found: true, label: `file ${(r.content as OutputContent).name}` };
    if (r.type === 'net') return { found: true, label: `net ${(r.content as { name: string }).name}` };
    return { found: true, label: partText(r.content as Parameters<typeof partText>[0]) };
  },
  describeSelection: (state, input) => run(() => describeSelection(modelOf(state).circuit, input?.selection)),
  renderOutput: (state, req) => run(() => renderOutput(modelOf(state).circuit, req)),
  readContent: (state, req) => run(() => readContent(modelOf(state).circuit, req)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
