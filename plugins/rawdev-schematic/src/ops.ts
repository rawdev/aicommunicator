// 회로를 바꾸는 조작(draft_plugin_schematic.md 7절). 입력을 끝까지 읽고 맞을 때만 새 회로를 돌려준다. 틀리면 무엇을 하면 되는지 적어 거절한다.
// 회로는 고치지 않고 바뀐 부품과 넷만 새 것으로 바꾼다(model.ts 의 changesOf 가 같은 것을 바로 넘긴다).
import { schKindName, schOpampRole, schPinKey, schPins, schIsBox } from './symbols.js';
import { freeNetName, netFind, netIn, netName, netOfPin, partIn, partText, pinIn, pinLabel, pinsText } from './circuit.ts';
import { refIndex, splitPin, type Circuit, type Net, type Part, type PinDef, type Side, SIDES } from './model.ts';
import {
  bad, boolInput, got, isObject, LIMIT, listInput, many, missing, objectInput, oneOf, onlyKeys, PIN_NUMBER, pointInput, powerInput, refInput, Reject, some, textInput, turnInput, netNameInput,
} from './values.ts';

export const OPERATIONS = ['circuit.draw', 'part.add', 'part.set', 'part.remove', 'part.rename', 'part.move', 'pin.connect', 'pin.disconnect', 'net.rename', 'net.merge', 'net.set'] as const;
/** 새 record 의 임시 이름. main 이 참이면 조작의 주된 것이라 AI 가 준 이름(as)을 받는다 */
export type Mint = (prefix: string, main?: boolean) => string;
export interface Done { circuit: Circuit; text: string }

const PART_KEYS = ['ref', 'kind', 'value', 'footprint', 'pins', 'at', 'turn', 'note', 'nc'];
/** 부품으로 두지 않는 것. 전원과 접지는 넷의 power 로 적는다 */
const NOT_PARTS = ['power', 'ground', 'gnd', 'vcc', 'vdd', 'vss', 'power-symbol', 'net-label', 'label', 'wire', 'junction'];

const copy = (c: Circuit): Circuit => ({ parts: { ...c.parts }, nets: { ...c.nets } });
const lower = (s: string) => s.toLowerCase();
function refFree(c: Circuit, ref: string, except?: string): void {
  const other = Object.keys(c.parts).find((id) => id !== except && lower(c.parts[id].ref) === lower(ref));
  if (other) throw bad(`There is already a part ${c.parts[other].ref}. Each part has its own reference. Use another, such as ${nextRef(c, ref)}`);
}
/** 같은 글자의 다음 번호. R3 이 있으면 R4 */
function nextRef(c: Circuit, ref: string): string {
  const head = (/^[A-Za-z_]+/.exec(ref)?.[0] ?? 'X').toUpperCase();
  const used = new Set(Object.values(c.parts).map((p) => lower(p.ref)));
  let k = 1;
  while (used.has(lower(`${head}${k}`))) k += 1;
  return `${head}${k}`;
}
function nameFree(c: Circuit, name: string, except?: string): void {
  const other = Object.keys(c.nets).find((id) => id !== except && lower(c.nets[id].name) === lower(name));
  if (other) throw bad(`There is already a net ${c.nets[other].name}. Net names are different from each other. To join the two, use net.merge`);
}

// --- 부품의 입력 ---

function kindInput(v: unknown): string {
  const kind = schKindName(v);
  if (!kind) throw bad(`kind is a word such as resistor, capacitor, capacitor-polarized, inductor, diode, led, npn, nmos, opamp, chip, connector, battery. Got: ${got(v)}`);
  if (NOT_PARTS.includes(kind)) throw bad(`${kind} is not a part here. Power and ground are nets: give the net a power, such as { "name": "GND", "power": "0V" } or net.set { "net": "VCC", "power": "5V" }. Wires are nets too`);
  return kind;
}
/** chip, connector, opamp, 모르는 종류의 핀. 8 처럼 수를 주면 1 부터 그 수까지다. 이름만 준 핀은 차례가 번호다 */
function pinsInput(v: unknown, kind: string): PinDef[] {
  const list: unknown[] = typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= LIMIT.pins ? Array.from({ length: v }, (_, i) => ({ n: String(i + 1) })) : listInput(v, 'pins', LIMIT.pins);
  if (!list.length) throw bad(`pins is a number such as 8, or a list such as [{ "n": "1", "name": "GND", "side": "bottom" }, "VCC"]. Got: ${got(v)}`);
  const seen = new Set<string>();
  const out = list.map((x, i) => {
    const o = typeof x === 'string' ? { name: x } : typeof x === 'number' ? { n: x } : x;
    if (!isObject(o)) throw bad(`pin ${i + 1} is { n, name, side } or a name. Got: ${got(x)}`);
    onlyKeys(o, ['n', 'name', 'side'], `pin ${i + 1}`);
    const n = o.n === undefined ? String(i + 1) : String(o.n);
    if (!PIN_NUMBER.test(n)) throw bad(`A pin number is letters and digits, at most 6, such as 1 or A3. Got: ${got(o.n)}`);
    if (seen.has(n)) throw bad(`pins has the number ${n} twice. Give each pin its own n`);
    seen.add(n);
    const pin: PinDef = { n };
    if (o.name !== undefined) pin.name = textInput(o.name, `the name of pin ${n}`, 16);
    if (o.side !== undefined) pin.side = oneOf(o.side, SIDES, `the side of pin ${n}`) as Side;
    return pin;
  });
  if (kind === 'opamp') {
    const roles = out.map((p) => schOpampRole(p.name));
    const odd = out.filter((_, i) => !roles[i]);
    if (odd.length) throw bad(`An opamp pin is named +, -, OUT, V+ or V-. ${some(odd.map((p) => p.name ?? p.n))} is not. For other pins use kind chip`);
    if (new Set(roles).size !== roles.length) throw bad('An opamp has each of +, -, OUT, V+ and V- once');
    if (out.some((p) => p.side)) throw bad('An opamp has its pins in fixed places. Leave side out');
  }
  return out;
}
function partInput(c: Circuit, v: unknown, what: string): Part {
  const o = objectInput(v, what);
  onlyKeys(o, PART_KEYS, what);
  const ref = refInput(o.ref, `${what} ref`);
  const kind = kindInput(o.kind);
  const p: Part = { ref, kind };
  fillPart(p, o, `${ref}`);
  if (kind === 'chip' && !p.pins) throw bad(`${ref} is a chip, so it needs its pins: pins: 8, or pins: [{ "n": "1", "name": "GND", "side": "bottom" }, ...]`);
  return p;
}
/** value, footprint, pins, at, turn, note, nc. null 은 그 칸을 지운다 */
function fillPart(p: Part, o: Record<string, unknown>, what: string): void {
  const opt = (k: 'value' | 'footprint' | 'note', most: number) => {
    if (o[k] === undefined) return;
    if (o[k] === null) delete p[k];
    else p[k] = textInput(o[k], `${what} ${k}`, most);
  };
  opt('value', LIMIT.name);
  opt('footprint', LIMIT.footprint);
  opt('note', LIMIT.note);
  if (o.pins !== undefined) {
    if (o.pins === null) delete p.pins;
    else if (!schIsBox(p.kind) && p.kind !== 'opamp') throw bad(`A ${p.kind} has its own pins (${pinsText({ ref: p.ref, kind: p.kind })}). Leave pins out, or use kind chip`);
    else p.pins = pinsInput(o.pins, p.kind);
  }
  if (p.pins && !schIsBox(p.kind) && p.kind !== 'opamp') delete p.pins;
  if (o.at !== undefined) { if (o.at === null) delete p.at; else p.at = pointInput(o.at, `${what} at`); }
  if (o.turn !== undefined) { if (o.turn === null) delete p.turn; else p.turn = turnInput(o.turn, `${what} turn`); }
  if (o.nc !== undefined) {
    if (o.nc === null) delete p.nc;
    else {
      const list = listInput(o.nc, `${what} nc`, LIMIT.pins);
      const keys = list.map((x) => { const k = schPinKey(p, String(x)); if (!k) throw missing(`${p.ref} has no pin ${got(x)}. Its pins: ${pinsText(p)}`); return k; });
      if (keys.length) p.nc = [...new Set(keys)];
      else delete p.nc;
    }
  }
  if (p.nc) { const keys = (schPins(p) as PinDef[]).map((x) => x.n); p.nc = p.nc.filter((n) => keys.includes(n)); if (!p.nc.length) delete p.nc; }
}

// --- 넷의 입력 ---

/** 핀 목록을 넷에 적는 모양으로. 같은 핀을 두 번 주면 한 번만 둔다 */
function pinsOf(c: Circuit, v: unknown, what: string): string[] {
  const list = listInput(v, what, LIMIT.netPins);
  const refs = refIndex(c);
  return [...new Set(list.map((x) => pinIn(c, x, refs)))];
}
/** 새 넷을 더한다. 핀이 이미 다른 넷에 있으면 거절한다 */
function addNet(c: Circuit, mint: Mint, o: Record<string, unknown>, what: string): string {
  onlyKeys(o, ['name', 'pins', 'power'], what);
  const name = o.name === undefined ? freeNetName(c) : netNameInput(o.name, `${what} name`);
  nameFree(c, name);
  const pins = pinsOf(c, o.pins, `${what} pins`);
  if (!pins.length) throw bad(`${what} needs at least one pin, such as "pins": ["R1.2", "U1.OUT"]`);
  const on = netOfPin(c);
  for (const t of pins) if (on.has(t)) throw bad(`${pinLabel(c, t)} is already on net ${c.nets[on.get(t)!].name}. A pin is on one net only. Put all its connections in one net, or join the nets with net.merge`);
  const net: Net = { name, pins };
  if (o.power !== undefined && o.power !== null) net.power = powerInput(o.power, `${what} power`);
  const id = mint('n');
  c.nets[id] = net;
  takeOffNc(c, pins);
  return id;
}
/** 이은 핀은 일부러 비운 핀(nc)이 아니다 */
function takeOffNc(c: Circuit, pins: string[]): string[] {
  const out: string[] = [];
  const refs = refIndex(c);
  for (const t of pins) {
    const [ref, n] = splitPin(t);
    const id = refs.get(ref);
    const p = id ? c.parts[id] : undefined;
    if (!p?.nc?.includes(n)) continue;
    const nc = p.nc.filter((x) => x !== n);
    c.parts[id!] = { ...p, ...(nc.length ? { nc } : {}) };
    if (!nc.length) delete c.parts[id!].nc;
    out.push(t);
  }
  return out;
}
/** 핀을 넷에서 뺀다. 핀이 없어진 넷은 지운다. 뺀 핀과 지운 넷을 글로 */
function dropPins(c: Circuit, pins: Set<string>): string[] {
  const said: string[] = [];
  for (const [id, n] of Object.entries(c.nets)) {
    const keep = n.pins.filter((t) => !pins.has(t));
    if (keep.length === n.pins.length) continue;
    if (keep.length) c.nets[id] = { ...n, pins: keep };
    else { delete c.nets[id]; said.push(`net ${n.name} had no pins left and was removed`); }
  }
  return said;
}
/** 부품의 핀이 바뀌었을 때 없는 핀을 넷에서 뺀다 */
function dropMissingPins(c: Circuit, p: Part): string[] {
  const keys = new Set((schPins(p) as PinDef[]).map((x) => x.n));
  const gone = new Set<string>();
  for (const n of Object.values(c.nets)) for (const t of n.pins) { const [ref, k] = splitPin(t); if (ref === p.ref && !keys.has(k)) gone.add(t); }
  if (!gone.size) return [];
  return [`took ${some([...gone])} off the nets, because ${p.ref} has no such pins now`, ...dropPins(c, gone)];
}
function limits(c: Circuit): void {
  const parts = Object.keys(c.parts).length;
  const nets = Object.keys(c.nets).length;
  if (parts > LIMIT.parts) throw new Reject('RESOURCE_LIMIT', `A circuit has at most ${LIMIT.parts} parts (it would have ${parts}). Draw a large circuit as blocks in separate works`);
  if (nets > LIMIT.nets) throw new Reject('RESOURCE_LIMIT', `A circuit has at most ${LIMIT.nets} nets (it would have ${nets})`);
}

// --- 조작 ---

export function operate(c0: Circuit, op: string, input: unknown, mint: Mint): Done {
  const o = objectInput(input ?? {}, op);
  const c = copy(c0);
  let text: string;
  switch (op) {
    case 'circuit.draw': text = draw(c, o, mint); break;
    case 'part.add': text = addPart(c, o, mint); break;
    case 'part.set': text = setPart(c, o); break;
    case 'part.remove': text = removeParts(c, o); break;
    case 'part.rename': text = renamePart(c, o); break;
    case 'part.move': text = movePart(c, o); break;
    case 'pin.connect': text = connect(c, o, mint); break;
    case 'pin.disconnect': text = disconnect(c, o); break;
    case 'net.rename': text = renameNet(c, o); break;
    case 'net.merge': text = mergeNets(c, o); break;
    case 'net.set': text = setNet(c, o); break;
    default: throw bad(`There is no operation ${got(op)}. Operations: ${[...OPERATIONS, 'output.add', 'output.remove'].join(', ')}`);
  }
  limits(c);
  return { circuit: c, text };
}

function draw(c: Circuit, o: Record<string, unknown>, mint: Mint): string {
  onlyKeys(o, ['parts', 'nets', 'replace'], 'circuit.draw');
  const replace = o.replace === undefined ? false : boolInput(o.replace, 'replace');
  const had = Object.keys(c.parts).length;
  if (had && !replace) throw new Reject('INVALID_STATE', `The circuit already has ${many(had, 'part')}. Add to it with part.add and pin.connect, or draw it again with replace: true`);
  for (const id of Object.keys(c.parts)) delete c.parts[id];
  for (const id of Object.keys(c.nets)) delete c.nets[id];
  const parts = listInput(o.parts, 'parts', LIMIT.parts);
  if (!parts.length) throw bad('circuit.draw needs parts, such as "parts": [{ "ref": "R1", "kind": "resistor", "value": "10k" }]');
  for (const [i, v] of parts.entries()) {
    const p = partInput(c, v, `part ${i + 1}`);
    refFree(c, p.ref);
    c.parts[mint('pt')] = p;
  }
  const nets = listInput(o.nets, 'nets', LIMIT.nets);
  for (const [i, v] of nets.entries()) addNet(c, mint, objectInput(v, `net ${i + 1}`), `net ${i + 1}`);
  return `${replace && had ? 'Drew the circuit again' : 'Drew the circuit'}: ${many(parts.length, 'part')} and ${many(nets.length, 'net')}`;
}

function addPart(c: Circuit, o: Record<string, unknown>, mint: Mint): string {
  const { connect, ...rest } = o;
  const p = partInput(c, rest, 'part.add');
  refFree(c, p.ref);
  const id = mint('pt', true);
  c.parts[id] = p;
  const said: string[] = [];
  if (connect !== undefined) {
    const map = objectInput(connect, 'connect');
    const on = new Map<string, string[]>();
    for (const [pin, net] of Object.entries(map)) {
      const key = pinIn(c, `${p.ref}.${pin}`);
      if (typeof net !== 'string') throw bad(`connect is { "pin": "net name" }, such as { "1": "VOUT", "2": "GND" }. Got: ${got(net)}`);
      const list = on.get(net) ?? [];
      list.push(key);
      on.set(net, list);
    }
    for (const [net, pins] of on) {
      const at = netFind(c, net);
      if (at) { c.nets[at] = { ...c.nets[at], pins: [...c.nets[at].pins, ...pins.filter((t) => !c.nets[at].pins.includes(t))] }; said.push(`${pins.map((t) => pinLabel(c, t)).join(', ')} on ${c.nets[at].name}`); }
      else { const nid = addNet(c, mint, { name: net, pins }, `the net ${net}`); said.push(`${pins.map((t) => pinLabel(c, t)).join(', ')} on the new net ${c.nets[nid].name}`); }
    }
  }
  return `Added ${partText(p)}${said.length ? `: ${said.join('; ')}` : ''}`;
}

function setPart(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['part', 'kind', 'value', 'footprint', 'pins', 'note', 'nc', 'turn'], 'part.set');
  const id = partIn(c, o.part);
  const what = Object.keys(o).filter((k) => k !== 'part');
  if (!what.length) throw bad('part.set needs something to change: kind, value, footprint, pins, note, nc or turn');
  const p: Part = { ...c.parts[id] };
  if (o.kind !== undefined) {
    p.kind = kindInput(o.kind);
    if (!schIsBox(p.kind) && p.kind !== 'opamp') delete p.pins;
  }
  const { part: _part, kind: _kind, ...rest } = o;
  fillPart(p, rest, p.ref);
  if (p.kind === 'chip' && !p.pins) throw bad(`${p.ref} is a chip, so it needs its pins: pins: 8, or pins: [{ "n": "1", "name": "GND" }, ...]`);
  c.parts[id] = p;
  const said = dropMissingPins(c, p);
  return `Changed the ${what.join(', ')} of ${partText(p)}${said.length ? `. Also ${said.join('; ')}` : ''}`;
}

function removeParts(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['part', 'parts'], 'part.remove');
  const list = o.parts !== undefined ? listInput(o.parts, 'parts', LIMIT.parts) : [o.part];
  const ids = [...new Set(list.map((v) => partIn(c, v)))];
  if (!ids.length) throw bad('part.remove needs part, such as { "part": "R3" }, or parts: ["R3", "C2"]');
  const refs = new Set(ids.map((id) => c.parts[id].ref));
  const pins = new Set<string>();
  for (const n of Object.values(c.nets)) for (const t of n.pins) if (refs.has(splitPin(t)[0])) pins.add(t);
  const left = Object.values(c.parts).filter((p) => p.beside && refs.has(splitPin(p.beside)[0]) && !ids.some((id) => c.parts[id] === p));
  const was = left.map((p) => `${p.ref} was beside ${pinLabel(c, p.beside!)}`);
  for (const id of ids) delete c.parts[id];
  const said = dropPins(c, pins);
  // 옆에 두던 핀이 없어진 부품은 beside 를 남겨 둔다. 그림이 스스로 놓고 알림을 낸다(같은 부품을 다시 넣으면 다시 그 옆이다)
  const after = was.length ? `. ${some(was)}, so the drawing places ${left.length === 1 ? 'it' : 'them'} by itself until you move ${left.length === 1 ? 'it' : 'them'} again or use part.move free: true` : '';
  return `Removed ${some([...refs])}${pins.size ? ` and took ${many(pins.size, 'pin')} off the nets` : ''}${said.length ? `; ${said.join('; ')}` : ''}${after}`;
}

function renamePart(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['part', 'to'], 'part.rename');
  const id = partIn(c, o.part);
  const to = refInput(o.to, 'to');
  const from = c.parts[id].ref;
  if (from === to) throw new Reject('INVALID_STATE', `${from} is already called ${to}`);
  refFree(c, to, id);
  c.parts[id] = { ...c.parts[id], ref: to };
  let moved = 0;
  for (const [nid, n] of Object.entries(c.nets)) {
    if (!n.pins.some((t) => splitPin(t)[0] === from)) continue;
    c.nets[nid] = { ...n, pins: n.pins.map((t) => { const [ref, k] = splitPin(t); if (ref !== from) return t; moved += 1; return `${to}.${k}`; }) };
  }
  const near: string[] = [];
  for (const [pid, q] of Object.entries(c.parts)) {
    if (!q.beside || splitPin(q.beside)[0] !== from) continue;
    c.parts[pid] = { ...q, beside: `${to}.${splitPin(q.beside)[1]}` };
    near.push(q.ref);
  }
  return `Renamed ${from} to ${to}${moved ? `. The nets now list its ${many(moved, 'pin')} as ${to}` : ''}${near.length ? `. ${some(near)} still ${near.length === 1 ? 'stays' : 'stay'} beside it` : ''}`;
}

/**
 * at 은 그 자리에 고정하고, beside 는 핀을 적어 두어 그 핀의 부품이 어디로 가든 옆에 둔다(0.1.1. 0.1.0 은 그때의 자리를 at 으로 적어 주인이 움직이면 남았다).
 * 둘 중 하나만 남는다
 */
function movePart(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['part', 'at', 'turn', 'beside', 'free'], 'part.move');
  const id = partIn(c, o.part);
  const p: Part = { ...c.parts[id] };
  const said: string[] = [];
  let fixed = false;
  if (o.free !== undefined && boolInput(o.free, 'free')) {
    if (o.at !== undefined || o.beside !== undefined) throw bad('free puts the part back where the drawing places it. Leave at and beside out');
    delete p.at;
    delete p.beside;
    said.push('placed by the drawing again');
  }
  if (o.at !== undefined && o.beside !== undefined) throw bad('Give at or beside, not both');
  if (o.at !== undefined) {
    if (o.at === null) { delete p.at; said.push('placed by the drawing again'); } else { p.at = pointInput(o.at, 'at'); delete p.beside; fixed = true; said.push(`fixed at ${p.at.join(', ')}`); }
  }
  if (o.beside !== undefined) {
    if (o.beside === null) { delete p.beside; said.push('placed by the drawing again'); } else {
      const key = pinIn(c, o.beside);
      const ref = splitPin(key)[0];
      if (ref === p.ref) throw bad(`${p.ref} cannot go beside its own pin`);
      // 옆에 두기가 고리가 되면 어느 것도 먼저 놓을 수 없다
      const refs = refIndex(c);
      for (let at = ref, step = 0; step <= Object.keys(c.parts).length; step += 1) {
        const q = c.parts[refs.get(at) ?? ''];
        if (!q?.beside) break;
        at = splitPin(q.beside)[0];
        if (at === p.ref) throw bad(`${ref} is already placed beside ${p.ref}, so ${p.ref} cannot go beside ${ref}. Free one of them first with part.move free: true`);
      }
      p.beside = key;
      delete p.at;
      said.push(`placed beside ${pinLabel(c, key)} and stays beside it when ${ref} moves`);
    }
  }
  if (o.turn !== undefined) {
    if (o.turn === null) { delete p.turn; said.push('turned by the drawing again'); } else { p.turn = turnInput(o.turn, 'turn'); said.push(`turned ${p.turn} degrees`); }
  }
  if (!said.length) throw bad('part.move needs at [x, y], beside "U1.3", turn, or free: true');
  c.parts[id] = p;
  return `${p.ref} is ${said.join(' and ')}${fixed ? '. Other parts are placed around it' : ''}`;
}

function connect(c: Circuit, o: Record<string, unknown>, mint: Mint): string {
  onlyKeys(o, ['pins', 'net', 'power'], 'pin.connect');
  const pins = pinsOf(c, o.pins, 'pins');
  if (!pins.length) throw bad('pin.connect needs pins, such as { "pins": ["R1.2", "U1.OUT"], "net": "VOUT" }');
  const on = netOfPin(c);
  let target = o.net === undefined ? null : netFind(c, o.net);
  if (o.net === undefined) {
    const nets = [...new Set(pins.flatMap((t) => (on.has(t) ? [on.get(t)!] : [])))];
    if (nets.length > 1) throw bad(`These pins are on different nets: ${nets.map((n) => c.nets[n].name).join(' and ')}. Join the nets with net.merge`);
    target = nets[0] ?? null;
  }
  const wrong = pins.filter((t) => on.has(t) && on.get(t) !== target);
  if (wrong.length) throw bad(`${some(wrong.map((t) => `${pinLabel(c, t)} is on ${c.nets[on.get(t)!].name}`))}. A pin is on one net only. Take it off with pin.disconnect first, or join the nets with net.merge`);
  if (!target) {
    const id = addNet(c, mint, { pins, ...(o.net !== undefined ? { name: o.net } : {}), ...(o.power !== undefined ? { power: o.power } : {}) }, 'the new net');
    return `Connected ${some(pins.map((t) => pinLabel(c, t)))} on the new net ${netName(c.nets[id])}`;
  }
  if (o.power !== undefined) throw bad(`${c.nets[target].name} is already there. Change its power with net.set`);
  const add = pins.filter((t) => !c.nets[target!].pins.includes(t));
  if (!add.length) throw new Reject('INVALID_STATE', `${some(pins.map((t) => pinLabel(c, t)))} ${pins.length === 1 ? 'is' : 'are'} already on ${c.nets[target].name}`);
  c.nets[target] = { ...c.nets[target], pins: [...c.nets[target].pins, ...add] };
  takeOffNc(c, add);
  return `Connected ${some(add.map((t) => pinLabel(c, t)))} to ${netName(c.nets[target])}, which now has ${many(c.nets[target].pins.length, 'pin')}`;
}

function disconnect(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['pins'], 'pin.disconnect');
  const pins = pinsOf(c, o.pins, 'pins');
  if (!pins.length) throw bad('pin.disconnect needs pins, such as { "pins": ["R1.2"] }');
  const on = netOfPin(c);
  const off = pins.filter((t) => on.has(t));
  if (!off.length) throw new Reject('INVALID_STATE', `${some(pins.map((t) => pinLabel(c, t)))} ${pins.length === 1 ? 'is' : 'are'} not on any net`);
  const from = [...new Set(off.map((t) => c.nets[on.get(t)!].name))];
  const labels = off.map((t) => pinLabel(c, t));
  const said = dropPins(c, new Set(off));
  return `Took ${some(labels)} off ${some(from)}${said.length ? `; ${said.join('; ')}` : ''}`;
}

function renameNet(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['net', 'to'], 'net.rename');
  const id = netIn(c, o.net);
  const to = netNameInput(o.to, 'to');
  const from = c.nets[id].name;
  if (from === to) throw new Reject('INVALID_STATE', `The net is already called ${to}`);
  nameFree(c, to, id);
  c.nets[id] = { ...c.nets[id], name: to };
  return `Renamed the net ${from} to ${to}`;
}

function mergeNets(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['nets', 'name'], 'net.merge');
  const ids = [...new Set(listInput(o.nets, 'nets', LIMIT.nets).map((v) => netIn(c, v)))];
  if (ids.length < 2) throw bad('net.merge joins two or more nets, such as { "nets": ["N3", "VOUT"] }. The first one stays');
  const [keep, ...rest] = ids;
  const all = ids.map((id) => c.nets[id]);
  const name = o.name === undefined ? all[0].name : netNameInput(o.name, 'name');
  for (const id of rest) delete c.nets[id];
  nameFree(c, name, keep);
  const merged: Net = { name, pins: [...new Set(all.flatMap((n) => n.pins))] };
  const powers = all.filter((n) => n.power);
  if (powers.length) merged.power = powers[0].power;
  // 서로 다른 전압의 전원을 이으면 두 이름을 남겨 알림으로 보인다(draft 4절)
  const volts = new Set(powers.map((n) => n.power));
  const clash = [...new Set([...all.flatMap((n) => n.clash ?? []), ...(volts.size > 1 ? powers.map((n) => `${n.name} ${n.power}`) : [])])];
  if (clash.length > 1) merged.clash = clash.slice(0, 8);
  c.nets[keep] = merged;
  return `Joined ${some(all.map((n) => n.name))} into ${netName(merged)} with ${many(merged.pins.length, 'pin')}${merged.clash ? `. It joins different supplies: ${merged.clash.join(', ')}. Set the right one with net.set, or take the pins apart` : ''}`;
}

function setNet(c: Circuit, o: Record<string, unknown>): string {
  onlyKeys(o, ['net', 'power'], 'net.set');
  const id = netIn(c, o.net);
  if (o.power === undefined) throw bad('net.set needs power, such as { "net": "VCC", "power": "5V" }, or "power": null for a signal net');
  const n: Net = { ...c.nets[id] };
  delete n.clash;
  if (o.power === null) delete n.power;
  else n.power = powerInput(o.power, 'power');
  c.nets[id] = n;
  return n.power ? `${n.name} is a supply of ${n.power === '0V' ? '0V (ground)' : n.power}. The drawing shows its pins with a supply symbol instead of wires` : `${n.name} is a signal net now`;
}
