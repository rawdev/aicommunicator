// 회로를 읽는 도우미: 부품과 넷과 핀을 찾고, 사람과 AI 가 읽는 이름을 만들고, 그림(layout.js)에 줄 모양으로 바꾼다.
import { schPinKey, schPinLabel, schPins } from './symbols.js';
import { refIndex, splitPin, type Circuit, type Net, type Part, type PinDef } from './model.ts';
import { got, missing, some } from './values.ts';

/** 핀의 짧은 글. 번호와 이름이 다르면 "5 (CTRL)" */
export function pinText(p: Part, n: string): string {
  const pin = (schPins(p) as PinDef[]).find((x) => x.n === n);
  return pin?.name && pin.name !== n ? `${n} (${pin.name})` : n;
}
/** 넷에 적는 핀의 이름. 이름이 그 부품에서 하나뿐이면 U1.OUT, 아니면 R1.2 */
export function pinLabel(c: Circuit, key: string, refs = refIndex(c)): string {
  const [ref, n] = splitPin(key);
  const id = refs.get(ref);
  return id ? `${ref}.${schPinLabel(c.parts[id], n)}` : key;
}
/** 부품의 짧은 설명. "R3 (resistor 10k)" */
export function partText(p: Part): string {
  return `${p.ref} (${p.kind}${p.value ? ` ${p.value}` : ''})`;
}

/** 부품 번호나 record id 로 부품을 찾는다. 대소문자가 다른 번호도 하나뿐이면 받는다 */
export function partIn(c: Circuit, v: unknown, what = 'part'): string {
  if (typeof v === 'string') {
    if (Object.hasOwn(c.parts, v)) return v;
    const t = v.trim();
    const exact = Object.keys(c.parts).find((id) => c.parts[id].ref === t);
    if (exact) return exact;
    const low = Object.keys(c.parts).filter((id) => c.parts[id].ref.toLowerCase() === t.toLowerCase());
    if (low.length === 1) return low[0];
  }
  const refs = Object.values(c.parts).map((p) => p.ref);
  throw missing(`There is no ${what} ${got(v)}. ${refs.length ? `Parts: ${some(refs, 30)}` : 'The circuit has no parts yet. Draw it with circuit.draw'}`);
}
/** 넷 이름이나 record id 로 넷을 찾는다. 없으면 null */
export function netFind(c: Circuit, v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (Object.hasOwn(c.nets, v)) return v;
  const t = v.trim();
  const exact = Object.keys(c.nets).find((id) => c.nets[id].name === t);
  if (exact) return exact;
  const low = Object.keys(c.nets).filter((id) => c.nets[id].name.toLowerCase() === t.toLowerCase());
  return low.length === 1 ? low[0] : null;
}
export function netIn(c: Circuit, v: unknown, what = 'net'): string {
  const id = netFind(c, v);
  if (id) return id;
  const names = Object.values(c.nets).map((n) => n.name);
  throw missing(`There is no ${what} ${got(v)}. ${names.length ? `Nets: ${some(names, 30)}` : 'The circuit has no nets yet'}`);
}
/** 이 부품의 핀 목록 글. "1 (GND), 2 (TRIG), 3 (OUT)" */
export const pinsText = (p: Part) => some((schPins(p) as PinDef[]).map((x) => (x.name && x.name !== x.n ? `${x.n} ${x.name}` : x.n)), 40);
/** "R1.2" 나 "U1.OUT" 를 넷에 적는 모양("R1.2")으로. 부품 번호는 record id 도 받는다 */
export function pinIn(c: Circuit, v: unknown, refs = refIndex(c)): string {
  const t = typeof v === 'string' ? v.trim() : '';
  const d = t.lastIndexOf('.');
  if (d <= 0 || d === t.length - 1) throw missing(`A pin is the part and the pin with a dot, such as "R1.2" or "U1.OUT". Got: ${got(v)}`);
  const id = refs.get(t.slice(0, d)) ?? partIn(c, t.slice(0, d));
  const p = c.parts[id];
  const n = schPinKey(p, t.slice(d + 1));
  if (!n) throw missing(`${p.ref} has no pin ${got(t.slice(d + 1))}. Its pins: ${pinsText(p)}`);
  return `${p.ref}.${n}`;
}
/** 핀마다 그 핀이 든 넷의 id */
export function netOfPin(c: Circuit): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, n] of Object.entries(c.nets)) for (const t of n.pins) if (!out.has(t)) out.set(t, id);
  return out;
}
/** 넷의 핀 목록 글. "U1.OUT, C2.1, R3.2" */
export const netPins = (c: Circuit, n: Net, refs = refIndex(c), most = 30) => some(n.pins.map((t) => pinLabel(c, t, refs)), most);
/** 넷의 이름과 전원. "VCC (5V)" */
export const netName = (n: Net) => `${n.name}${n.power ? ` (${n.power === '0V' ? 'ground' : n.power})` : ''}`;
/** 쓰지 않은 자동 넷 이름 N1, N2, ... */
export function freeNetName(c: Circuit): string {
  const used = new Set(Object.values(c.nets).map((n) => n.name.toLowerCase()));
  let k = 1;
  while (used.has(`n${k}`)) k += 1;
  return `N${k}`;
}

/** 그림(layout.js)에 주는 모양. 두 목록은 만든 차례다 */
export function toLayout(c: Circuit) {
  return {
    parts: Object.entries(c.parts).map(([id, p]) => ({ id, ref: p.ref, kind: p.kind, value: p.value, pins: p.pins, at: p.at, beside: p.beside, turn: p.turn })),
    nets: Object.entries(c.nets).map(([id, n]) => ({ id, name: n.name, pins: n.pins, power: n.power })),
  };
}
