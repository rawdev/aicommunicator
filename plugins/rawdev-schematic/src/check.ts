// 연결만 보는 검사(draft_plugin_schematic.md 4절). 전압과 전류는 계산하지 않는다.
// 틀림(errors)은 회로가 될 수 없는 것이라 validate 가 그 변경을 막는다. 알림(notices)은 볼 것을 알려 줄 뿐이고 조작의 답, read_concept, 화면에 나온다.
import { schPins } from './symbols.js';
import { netOfPin, partText, pinLabel, pinText } from './circuit.ts';
import { refIndex, splitPin, type Circuit, type Part, type PinDef } from './model.ts';
import { many, some } from './values.ts';

/** 막는 틀림. 없는 부품이나 핀을 가리키는 넷, 두 넷에 든 핀, 같은 넷 이름, 같은 부품 번호 */
export function errors(c: Circuit): { record: string; code: string; message: string }[] {
  const out: { record: string; code: string; message: string }[] = [];
  const refs = new Map<string, string>();
  for (const [id, p] of Object.entries(c.parts)) {
    const key = p.ref.toLowerCase();
    if (refs.has(key)) out.push({ record: id, code: 'same_ref', message: `Two parts are called ${p.ref} (${refs.get(key)} and ${id})` });
    else refs.set(key, id);
  }
  const names = new Map<string, string>();
  const seen = new Map<string, string>();
  const byRef = refIndex(c);
  for (const [id, n] of Object.entries(c.nets)) {
    const key = n.name.toLowerCase();
    if (names.has(key)) out.push({ record: id, code: 'same_net_name', message: `Two nets are called ${n.name} (${names.get(key)} and ${id})` });
    else names.set(key, id);
    for (const t of n.pins) {
      const [ref, k] = splitPin(t);
      const pid = byRef.get(ref);
      if (!pid) out.push({ record: id, code: 'no_part', message: `Net ${n.name} has ${t}, but there is no part ${ref}` });
      else if (!(schPins(c.parts[pid]) as PinDef[]).some((x) => x.n === k)) out.push({ record: id, code: 'no_pin', message: `Net ${n.name} has ${t}, but ${ref} has no pin ${k}` });
      if (seen.has(t) && seen.get(t) !== id) out.push({ record: id, code: 'pin_in_two_nets', message: `${t} is on two nets, ${c.nets[seen.get(t)!].name} and ${n.name}` });
      else seen.set(t, id);
    }
  }
  return out;
}

export interface Notice {
  code: 'unconnected' | 'one_pin' | 'two_supplies' | 'source_short' | 'same_net' | 'no_ground' | 'beside_gone';
  text: string;
  /** 표시를 붙일 부품과 넷의 record id */
  parts: string[];
  nets: string[];
}
const SOURCES = ['voltage-source', 'battery', 'current-source'];

/** 볼 것. 같은 회로면 같은 차례로 나온다(부품, 넷의 만든 차례) */
export function notices(c: Circuit): Notice[] {
  const out: Notice[] = [];
  const on = netOfPin(c);
  const refs = refIndex(c);
  // 핀 셋 이상인 넷이 없거나 부품이 없으면 접지를 묻지 않는다
  const parts = Object.entries(c.parts);
  /** beside 가 가리키는 부품. 그 부품이나 핀이 없으면 null */
  const anchorOf = (p: Part): Part | null => {
    if (!p.beside || p.at) return null;
    const [ref, k] = splitPin(p.beside);
    const host = c.parts[refs.get(ref) ?? ''];
    return host && host !== p && (schPins(host) as PinDef[]).some((x) => x.n === k) ? host : null;
  };
  for (const [id, p] of parts) {
    const pins = schPins(p) as PinDef[];
    const open = pins.filter((x) => !on.has(`${p.ref}.${x.n}`) && !p.nc?.includes(x.n));
    if (open.length === pins.length && pins.length) out.push({ code: 'unconnected', text: `${p.ref} is not connected to anything`, parts: [id], nets: [] });
    else if (open.length) out.push({ code: 'unconnected', text: `${p.ref} ${open.length === 1 ? 'pin' : 'pins'} ${some(open.map((x) => pinText(p, x.n)), 8)} ${open.length === 1 ? 'is' : 'are'} not connected`, parts: [id], nets: [] });
    const nets = pins.map((x) => on.get(`${p.ref}.${x.n}`));
    if (pins.length >= 2 && nets[0] && nets.every((n) => n === nets[0])) {
      const name = c.nets[nets[0]].name;
      out.push(SOURCES.includes(p.kind)
        ? { code: 'source_short', text: `${partText(p)} has both ends on ${name}, which shorts it`, parts: [id], nets: [nets[0]] }
        : { code: 'same_net', text: `${partText(p)} has all its pins on ${name}, so it does nothing`, parts: [id], nets: [nets[0]] });
    }
    // 옆에 둘 핀이 없어졌거나 서로의 옆에 두는 고리이면 그림이 스스로 놓는다(layout.js 의 besideOf 와 같은 규칙)
    if (p.beside && !p.at) {
      const ref = splitPin(p.beside)[0];
      const host = anchorOf(p);
      let loop = false;
      for (let at = host, step = 0; at && step <= parts.length; step += 1, at = anchorOf(at)) if (at === p) { loop = true; break; }
      const why = !c.parts[refs.get(ref) ?? ''] ? `there is no part ${ref} now` : !host ? `${ref} has no pin ${splitPin(p.beside)[1]} now` : loop ? `${ref} is placed beside ${p.ref} too` : '';
      if (why) out.push({ code: 'beside_gone', text: `${p.ref} is set to go beside ${pinLabel(c, p.beside, refs)}, but ${why}, so the drawing places ${p.ref} by itself`, parts: [id], nets: [] });
    }
  }
  for (const [id, n] of Object.entries(c.nets)) {
    if (n.pins.length === 1) out.push({ code: 'one_pin', text: `Net ${n.name} has only one pin (${pinLabel(c, n.pins[0], refs)})`, parts: [refs.get(splitPin(n.pins[0])[0]) ?? ''].filter(Boolean), nets: [id] });
    if (n.clash) out.push({ code: 'two_supplies', text: `Net ${n.name} joins different supplies: ${n.clash.join(' and ')}`, parts: [], nets: [id] });
  }
  const used = Object.keys(c.nets).length;
  if (parts.length && used && !Object.values(c.nets).some((n) => n.power === '0V')) {
    out.push({ code: 'no_ground', text: 'There is no ground net. Mark one with net.set { "net": "GND", "power": "0V" }', parts: [], nets: [] });
  }
  return out;
}

/** 알림의 짧은 목록 글 */
export function noticeLines(list: Notice[], most = 40): string[] {
  if (!list.length) return [];
  return [`To look at (${list.length}): ${list.slice(0, most).map((n) => n.text).join('. ')}${list.length > most ? `. And ${list.length - most} more` : ''}`];
}
/** 두 회로의 알림 중 새로 생긴 것 */
export function freshNotices(before: Circuit, after: Circuit): Notice[] {
  const was = new Set(notices(before).map((n) => n.text));
  return notices(after).filter((n) => !was.has(n.text));
}
export const noticeCount = (list: Notice[]) => many(list.length, 'notice');
