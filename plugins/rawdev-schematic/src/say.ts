// 사람과 AI 가 읽는 글: 회로의 목록, 부품과 넷 하나, 사람이 고른 것(draft_plugin_schematic.md 6절, 7절).
import { schPins } from './symbols.js';
import { notices, noticeLines, type Notice } from './check.ts';
import { netName, netOfPin, netPins, partText, pinLabel, pinText } from './circuit.ts';
import { refIndex, splitPin, type Circuit, type Net, type Part, type PinDef } from './model.ts';
import { isObject, many, Reject, some } from './values.ts';

export const HEAD = 'A circuit diagram. Parts are "reference (record id) kind value". Pins are reference.pin, such as R1.2 or U1.OUT. A net lists the pins it connects. A supply net is drawn with a supply symbol at each pin, 0V is ground.';
/** 이보다 부품이 많으면 전체를 읽을 때 부품을 짧게 적는다(넷은 모두 적는다) */
export const LONG = 60;

type Star = (id: string) => string;
const none: Star = () => '';

/** 놓는 방법. "fixed at 10, 4", "beside U1.VIN". 정하지 않았으면 빈 글이다 */
export const placeText = (c: Circuit, p: Part) => (p.at ? `fixed at ${p.at.join(', ')}` : p.beside ? `beside ${pinLabel(c, p.beside)}` : '');
/** 부품 한 줄. "U1 (pt2) chip AMS1117-3.3, footprint SOT-223, fixed at 10, 4: pins 3 VIN left, 2 VOUT right, 1 GND bottom" */
export function partLine(c: Circuit, id: string, p: Part, star: Star = none): string {
  const more = [
    p.footprint ? `footprint ${p.footprint}` : '',
    placeText(c, p),
    p.turn !== undefined ? `turned ${p.turn}` : '',
    p.nc?.length ? `left open on purpose: ${p.nc.join(', ')}` : '',
    p.note ? `note: ${p.note}` : '',
  ].filter(Boolean);
  const pins = p.pins ? `: pins ${some((p.pins).map((x) => [x.n, x.name && x.name !== x.n ? x.name : '', x.side ?? ''].filter(Boolean).join(' ')), 60)}` : '';
  return `${p.ref} (${id})${star(id)} ${p.kind}${p.value ? ` ${p.value}` : ''}${more.length ? `, ${more.join(', ')}` : ''}${pins}`;
}
export function netLine(c: Circuit, id: string, n: Net, star: Star = none, refs = refIndex(c)): string {
  return `${n.name} (${id})${star(id)}${n.power ? ` supply ${n.power}${n.power === '0V' ? ' (ground)' : ''}` : ''}: ${netPins(c, n, refs, 200)}`;
}

/** 회로 전체의 글 */
export function wholeLines(c: Circuit, star: Star = none): string[] {
  const parts = Object.entries(c.parts);
  const nets = Object.entries(c.nets);
  if (!parts.length) return ['Nothing is drawn yet. Draw the circuit with circuit.draw.'];
  const refs = refIndex(c);
  const out = [HEAD, `Parts (${parts.length}):`];
  if (parts.length <= LONG) out.push(...parts.map(([id, p]) => `  ${partLine(c, id, p, star)}`));
  else {
    // 큰 회로는 종류마다 한 줄로 적는다. 부품 하나를 자세히 보려면 그 부품을 scope 로 읽는다
    const kinds = new Map<string, string[]>();
    for (const [id, p] of parts) { const l = kinds.get(p.kind) ?? []; l.push(`${p.ref}${p.value ? ` ${p.value}` : ''}${star(id)}`); kinds.set(p.kind, l); }
    for (const [kind, list] of kinds) out.push(`  ${kind}: ${list.join(', ')}`);
    out.push(`  This is a short list, because the circuit is large. Read one part with the scope: { "target": "${parts[0][0]}" }`);
  }
  out.push(`Nets (${nets.length}):`, ...nets.map(([id, n]) => `  ${netLine(c, id, n, star, refs)}`));
  return out;
}

/** 부품 하나를 자세히. 핀마다 그 핀의 넷과 넷의 다른 핀 */
export function partLines(c: Circuit, id: string, star: Star = none): string[] {
  const p = c.parts[id];
  const on = netOfPin(c);
  const refs = refIndex(c);
  const out = [partLine(c, id, p, star)];
  for (const pin of schPins(p) as PinDef[]) {
    const nid = on.get(`${p.ref}.${pin.n}`);
    const n = nid ? c.nets[nid] : undefined;
    const others = n ? n.pins.filter((t) => t !== `${p.ref}.${pin.n}`) : [];
    out.push(`  pin ${pinText(p, pin.n)}: ${n ? `net ${netName(n)} (${nid})${others.length ? ` with ${some(others.map((t) => pinLabel(c, t, refs)), 20)}` : ', no other pin'}` : p.nc?.includes(pin.n) ? 'left open on purpose' : 'not connected'}`);
  }
  return out;
}
export function netLines(c: Circuit, id: string, star: Star = none): string[] {
  const n = c.nets[id];
  const refs = refIndex(c);
  const parts = [...new Set(n.pins.map((t) => splitPin(t)[0]))].flatMap((r) => (refs.has(r) ? [partText(c.parts[refs.get(r)!])] : []));
  return [netLine(c, id, n, star, refs), `  Parts on it: ${some(parts, 40)}`];
}
/** 그 부품이나 넷에 닿은 알림 */
export const noticesOn = (list: Notice[], ids: string[]) => list.filter((x) => x.parts.some((id) => ids.includes(id)) || x.nets.some((id) => ids.includes(id)));
export { noticeLines };

// --- 사람이 고른 것 ---

export const SELECTION = 'rawdev.schematic/selection-1';
/** 한 번에 고를 수 있는 수 */
export const MOST_PICKED = 200;
/** 글에 하나하나 적는 수 */
const SHOWN = 24;
const idOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
export interface PickItem { type: 'part' | 'pin' | 'net'; id: string; pin?: string }
interface Pick { items: PickItem[]; note: { text: string } | null }
/** 화면이 보낸 값. 믿지 않고 모양을 처음부터 본다 */
export function readPick(v: unknown): Pick {
  const wrong = (what: string) => new Reject('INVALID_INPUT', `The selection from the screen has a wrong ${what}, so it cannot be read. Ask the person to pick again`);
  if (!isObject(v) || v.kind !== SELECTION) throw wrong('kind');
  const note = isObject(v.note) && typeof v.note.text === 'string' && v.note.text.length <= 500 ? { text: v.note.text } : null;
  if (!Array.isArray(v.items) || v.items.length > MOST_PICKED || (!v.items.length && !note)) throw wrong('list');
  const items = v.items.map((t: unknown): PickItem => {
    if (!isObject(t) || !idOk(t.id) || !['part', 'pin', 'net'].includes(t.type as string)) throw wrong('item');
    if (t.type === 'pin' && !(typeof t.pin === 'string' && /^[A-Za-z0-9]{1,6}$/.test(t.pin))) throw wrong('pin');
    return t.type === 'pin' ? { type: 'pin', id: t.id, pin: t.pin as string } : { type: t.type as 'part' | 'net', id: t.id };
  });
  return { items, note };
}

/** "R3 (resistor 10k, pt6)" */
const withId = (p: Part, id: string) => `${p.ref} (${p.kind}${p.value ? ` ${p.value}` : ''}, ${id})`;
/** 고른 것을 AI 가 읽는 글로. 예: "R3 (resistor 10k), pin 2 on net VOUT (U1.OUT, C2.1, R3.2)" */
export function describeSelection(c: Circuit, selection: unknown): { text: string; targets: string[]; gone: string[] } {
  const p = readPick(selection);
  const on = netOfPin(c);
  const refs = refIndex(c);
  const gone = p.items.filter((t) => !(t.type === 'net' ? Object.hasOwn(c.nets, t.id) : Object.hasOwn(c.parts, t.id))).map((t) => t.id);
  const targets = [...new Set(p.items.map((t) => t.id).filter((id) => !gone.includes(id)))];
  const out = [`Picked on the circuit diagram (${many(p.items.length, 'thing')}):`];
  for (const t of p.items.slice(0, SHOWN)) {
    if (gone.includes(t.id)) { out.push(`${t.type} ${t.id}, which was removed after it was picked`); continue; }
    if (t.type === 'net') { const n = c.nets[t.id]; out.push(`net ${netName(n)} (${t.id}) with ${n.pins.length === 1 ? 'one pin' : `${n.pins.length} pins`}: ${netPins(c, n, refs, 40)}`); continue; }
    const part = c.parts[t.id];
    if (t.type === 'part') {
      const pins = (schPins(part) as PinDef[]).map((x) => { const nid = on.get(`${part.ref}.${x.n}`); return `${pinText(part, x.n)} on ${nid ? c.nets[nid].name : 'nothing'}`; });
      const place = placeText(c, part);
      out.push(`${withId(part, t.id)}${part.footprint ? `, footprint ${part.footprint}` : ''}${place ? `, ${place}` : ''}: pins ${some(pins, 20)}`);
      continue;
    }
    const key = `${part.ref}.${t.pin}`;
    if (!(schPins(part) as PinDef[]).some((x) => x.n === t.pin)) { out.push(`${withId(part, t.id)}, pin ${t.pin}, which is not there any more`); continue; }
    const nid = on.get(key);
    out.push(nid ? `${withId(part, t.id)}, pin ${pinText(part, t.pin!)} on net ${netName(c.nets[nid])} (${netPins(c, c.nets[nid], refs, 40)})` : `${withId(part, t.id)}, pin ${pinText(part, t.pin!)}, which is not connected`);
  }
  if (p.items.length > SHOWN) out.push(`and ${p.items.length - SHOWN} more: ${p.items.slice(SHOWN).map((t) => (t.pin ? `${t.id}.${t.pin}` : t.id)).join(', ')}`);
  const near = noticesOn(notices(c), targets);
  if (near.length) out.push(`To look at: ${near.slice(0, 12).map((x) => x.text).join('. ')}`);
  if (p.note) out.push(`The person clicked the notice: ${p.note.text}${notices(c).some((x) => x.text === p.note!.text) ? '' : ' (it may be solved by now)'}`);
  return { text: out.join('\n'), targets, gone };
}
