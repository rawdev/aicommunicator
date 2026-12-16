// record 와 회로를 오간다(draft_plugin_schematic.md 3.1절). record 마다 칸의 모양을 보는 검사도 여기 있다.
// 종류는 part 와 net 이고, 화면이 만든 파일을 적는 output 이 하나 더 있다(파일을 사람에게 주려면 record 가 가리켜야 한다).
// 위치는 저장하지 않는다. 그림은 부품과 넷만으로 그때그때 놓는다(layout.js). at 은 사람이나 AI 가 자리를 정한 부품에만 있다.
//
// record id 는 코어가 정한다(pt1, n1 처럼). 그래서 부품 번호(R1)는 part 의 ref 칸에 두고, 넷은 핀을 "R1.2" 처럼 부품 번호와 핀 번호로 적는다.
// 부품 번호를 바꾸면(part.rename) 넷의 핀 목록도 함께 바꾼다.
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { Change, ContentRef, RecordValue } from '@aic/protocol';
import { SCH_KINDS, schIsBox, schKindName, schPins } from './symbols.js';
import { isObject, LIMIT, ONE_LINE, PIN_NUMBER, POWER, REF, TURNS, type Turn } from './values.ts';

export type Type = 'part' | 'net' | 'output';
export const TYPES: Type[] = ['part', 'net', 'output'];
export const PREFIX: Record<Type, string> = { part: 'pt', net: 'n', output: 'ex' };
/** 화면이 work 파일로 만들어 output 으로 적는 형식(draft 8절): SPICE 넷리스트, 부품 목록, KiCad 회로도 */
export const FORMATS = ['spice', 'bom', 'kicad'] as const;
export interface OutputContent { file: string; format: (typeof FORMATS)[number]; name: string }

export type Side = 'left' | 'right' | 'top' | 'bottom';
export const SIDES: Side[] = ['left', 'right', 'top', 'bottom'];
export interface PinDef { n: string; name?: string; side?: Side }
export interface Part {
  ref: string;
  kind: string;
  value?: string;
  footprint?: string;
  /** chip, connector, opamp 와 모르는 종류의 핀. 정해진 모양의 부품(저항, 트랜지스터 등)은 없다 */
  pins?: PinDef[];
  /** 정한 자리(격자). 없으면 그림이 스스로 놓는다 */
  at?: [number, number];
  /** 이 핀("U1.3")의 옆에 둔다. 그 부품이 움직이면 따라간다. at 과 함께 두지 않는다(0.1.1) */
  beside?: string;
  turn?: Turn;
  note?: string;
  /** 일부러 잇지 않는 핀의 번호 */
  nc?: string[];
}
export interface Net {
  name: string;
  /** "R1.2" 처럼 부품 번호와 핀 번호 */
  pins: string[];
  /** 전원 넷의 전압. "0V" 는 접지다. 그림은 이 넷의 핀마다 전원 기호를 붙이고 선을 긋지 않는다 */
  power?: string;
  /** net.merge 로 다른 전원이 합쳐졌을 때 두 이름. net.set 으로 power 를 정하면 없어진다 */
  clash?: string[];
}
export interface Circuit { parts: Record<string, Part>; nets: Record<string, Net> }
export interface Model { circuit: Circuit; outputs: (OutputContent & { id: string })[] }

/** 만든 차례. 끝의 숫자로 비교한다(pt2 는 pt10 보다 앞이다). 임시 이름($~)은 길어서 뒤에 온다 */
export const byAge = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

export function modelOf(s: StateSnapshot): Model {
  const circuit: Circuit = { parts: {}, nets: {} };
  const outputs: Model['outputs'] = [];
  for (const r of Object.values(s.records).sort((a, b) => byAge(a.id, b.id))) {
    if (r.type === 'part') circuit.parts[r.id] = r.content as Part;
    else if (r.type === 'net') circuit.nets[r.id] = r.content as Net;
    else if (r.type === 'output') outputs.push({ ...(r.content as OutputContent), id: r.id });
  }
  return { circuit, outputs };
}

const differ = (a: unknown, b: unknown) => a !== b && JSON.stringify(a) !== JSON.stringify(b);
/** 전과 후의 회로에서 바뀐 record. 값을 고치지 않고 새 것으로 바꾸므로 같은 것(===)은 바로 넘긴다 */
export function changesOf(was: Circuit, now: Circuit): Change[] {
  const out: Change[] = [];
  for (const [type, key] of [['part', 'parts'], ['net', 'nets']] as const) {
    const a = was[key] as Record<string, unknown>;
    const b = now[key] as Record<string, unknown>;
    for (const id in b) {
      if (!Object.hasOwn(a, id)) out.push({ id, type, after: b[id], prefix: PREFIX[type] });
      else if (differ(a[id], b[id])) out.push({ id, type, after: b[id] });
    }
    for (const id in a) if (!Object.hasOwn(b, id)) out.push({ id, type, after: null });
  }
  return out;
}

/** 넷은 부품을 record id 가 아니라 부품 번호로 가리키므로 코어에 알릴 참조가 없다. 없는 부품을 가리키는 넷은 validate 가 막는다 */
export function refsOf(_r: RecordValue): ContentRef[] {
  return [];
}

/** 넷의 핀과 beside 가 가리키는 핀. "R1.2" */
const PIN_REF = /^[A-Za-z][A-Za-z0-9_]{0,15}\.[A-Za-z0-9]{1,6}$/;

/** record 하나의 모양. 문제가 없으면 빈 글이다 */
export function recordProblem(r: RecordValue): string {
  const c = r.content;
  if (!isObject(c)) return 'it is not an object';
  const maybe = (k: string, test: () => string) => (c[k] === undefined ? '' : test());
  const text = (k: string, most: number) => (typeof c[k] === 'string' && (c[k] as string).trim() !== '' && (c[k] as string).length <= most && !ONE_LINE.test(c[k] as string) ? '' : `${k} is not one line of text`);
  const only = (keys: string[]) => { const odd = Object.keys(c).filter((k) => !keys.includes(k)); return odd.length ? `it does not have ${odd.join(', ')}` : ''; };
  switch (r.type) {
    case 'part': {
      const p = c as unknown as Part;
      return only(['ref', 'kind', 'value', 'footprint', 'pins', 'at', 'beside', 'turn', 'note', 'nc'])
        || (typeof p.ref === 'string' && REF.test(p.ref) ? '' : 'ref is not a reference such as R1')
        || (typeof p.kind === 'string' && schKindName(p.kind) === p.kind ? '' : 'kind is not a kind name')
        || maybe('value', () => text('value', LIMIT.name)) || maybe('footprint', () => text('footprint', LIMIT.footprint)) || maybe('note', () => text('note', LIMIT.note))
        || maybe('pins', () => pinsProblem(p))
        || maybe('at', () => (Array.isArray(p.at) && p.at.length === 2 && p.at.every((v) => Number.isInteger(v) && Math.abs(v) <= LIMIT.at) ? '' : 'at is not a point on the grid'))
        // 가리키는 부품이 없어도 받는다. 그때는 그림이 스스로 놓고 알림을 낸다(check.ts)
        || maybe('beside', () => (typeof p.beside === 'string' && PIN_REF.test(p.beside) && splitPin(p.beside)[0] !== p.ref && p.at === undefined ? '' : 'beside is not a pin of another part such as "U1.3", or it is given with at'))
        || maybe('turn', () => ((TURNS as readonly unknown[]).includes(p.turn) ? '' : 'turn is not 0, 90, 180 or 270'))
        || maybe('nc', () => { const keys = schPins(p).map((x) => x.n); return Array.isArray(p.nc) && p.nc.length && p.nc.every((n) => keys.includes(n)) && new Set(p.nc).size === p.nc.length ? '' : 'nc is not a list of its pins'; });
    }
    case 'net': {
      const n = c as unknown as Net;
      return only(['name', 'pins', 'power', 'clash']) || text('name', LIMIT.name)
        || (Array.isArray(n.pins) && n.pins.length <= LIMIT.netPins && n.pins.every((t) => typeof t === 'string' && PIN_REF.test(t)) && new Set(n.pins).size === n.pins.length ? '' : 'pins is not a list of pins such as "R1.2"')
        || maybe('power', () => (typeof n.power === 'string' && POWER.test(n.power) ? '' : 'power is not a voltage such as 5V'))
        || maybe('clash', () => (Array.isArray(n.clash) && n.clash.length >= 2 && n.clash.length <= 8 && n.clash.every((v) => typeof v === 'string' && v.length <= 80 && !ONE_LINE.test(v)) ? '' : 'clash is not a list of names'));
    }
    case 'output': return only(['file', 'format', 'name']) || ((FORMATS as readonly unknown[]).includes(c.format) ? '' : `format is not one of ${FORMATS.join(', ')}`) || (typeof c.file === 'string' && /^file-\d+$/.test(c.file) ? '' : 'file is not a file id') || (typeof c.name === 'string' && c.name.length <= 200 ? '' : 'name is too long');
    default: return `the type ${r.type} is not known`;
  }
}
function pinsProblem(p: Part): string {
  const pins = p.pins;
  if (!schIsBox(p.kind) && p.kind !== 'opamp') return `a ${p.kind} has its own pins`;
  if (!Array.isArray(pins) || !pins.length || pins.length > LIMIT.pins) return `pins is not a list of 1 to ${LIMIT.pins} pins`;
  const seen = new Set<string>();
  for (const x of pins as unknown[]) {
    if (!isObject(x) || typeof x.n !== 'string' || !PIN_NUMBER.test(x.n) || seen.has(x.n)) return 'pins has a pin without a number, or the same number twice';
    seen.add(x.n);
    if (Object.keys(x).some((k) => !['n', 'name', 'side'].includes(k))) return 'a pin has a field it does not know';
    if (x.name !== undefined && (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 16 || ONE_LINE.test(x.name))) return 'a pin name is not one line of text';
    if (x.side !== undefined && !SIDES.includes(x.side as Side)) return 'a pin side is not left, right, top or bottom';
  }
  return '';
}

/** 부품 번호로 record id 를 찾는 표 */
export const refIndex = (c: Circuit) => new Map(Object.entries(c.parts).map(([id, p]) => [p.ref, id]));
/** "R1.2" 를 부품 번호와 핀 번호로 */
export function splitPin(t: string): [string, string] {
  const d = t.indexOf('.');
  return [t.slice(0, d), t.slice(d + 1)];
}
export const isKnownKind = (kind: string) => SCH_KINDS.includes(kind);
