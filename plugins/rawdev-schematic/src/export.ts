// 다른 프로그램이 읽는 글(draft_plugin_schematic.md 8절): SPICE 넷리스트(.cir), 부품 목록(BOM, .csv), KiCad 회로도(.kicad_sch).
// read_content 의 as 가 이 글을 주고, 화면은 같은 글을 work 파일로 만들어 내려받게 한다(screen/save.js).
// KiCad 회로도는 layout.js 의 결과(부품 자리, 돌림, 선분, 갈라지는 점, 전원 기호, 넷 이름표)를 그대로 적는다(아래 KiCad 의 설명).
import { schLayout } from './layout.js';
import type { Layout } from './layout.js';
import { schPins, schPlace, schPowerShape } from './symbols.js';
import type { Piece, PlacedPin, Text } from './symbols.js';
import { partText, toLayout } from './circuit.ts';
import { byAge, refIndex, splitPin, type Circuit, type Part, type PinDef } from './model.ts';

// --- SPICE ---

/** 값을 SPICE 의 수로. 4k7 은 4.7k, µ 는 u, 메가는 Meg(SPICE 의 M 은 밀리다). 단위 글자(Ω, F, H, V, A)는 뺀다. 수가 아니면 null */
export function spiceValue(v: string | undefined): string | null {
  if (!v) return null;
  let t = v.trim().replace(/\s+/g, '').replace(/µ|μ/g, 'u').replace(/ohms?$|Ω$/i, '');
  const rkm = /^(\d+)([RrKkMmUuNnPp])(\d+)$/.exec(t);
  if (rkm) t = `${rkm[1]}.${rkm[3]}${/[Rr]/.test(rkm[2]) ? '' : rkm[2]}`;
  else t = t.replace(/^(\d+(?:\.\d+)?)[Rr]$/, '$1');
  const m = /^(\d+(?:\.\d+)?|\.\d+)(?:e([+-]?\d+))?([pnumkKMG]|meg|Meg|MEG)?[FHVAfhva]?$/.exec(t);
  if (!m) return null;
  const scale = m[3] === undefined ? '' : /^meg$/i.test(m[3]) || m[3] === 'M' ? 'Meg' : m[3] === 'K' ? 'k' : m[3] === 'G' ? 'G' : m[3];
  return `${m[1]}${m[2] ? `e${m[2]}` : ''}${scale}`;
}
/** SPICE 의 이름으로 쓸 수 있는 글자만 남긴다 */
const spiceName = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '') || 'N';
const numeric = (a: string, b: string) => { const [x, y] = [Number(a), Number(b)]; return Number.isFinite(x) && Number.isFinite(y) ? x - y : a < b ? -1 : a > b ? 1 : 0; };
/** SPICE 의 첫 글자. 정해진 모양이 없는 것(커넥터, 스위치, 퓨즈, 수정 진동자, 테스트 점)은 주석으로 남긴다 */
const LETTER: Record<string, string> = {
  resistor: 'R', capacitor: 'C', 'capacitor-polarized': 'C', inductor: 'L', diode: 'D', led: 'D', zener: 'D', schottky: 'D',
  npn: 'Q', pnp: 'Q', nmos: 'M', pmos: 'M', 'voltage-source': 'V', 'current-source': 'I', battery: 'V', chip: 'X', opamp: 'X',
};

/** SPICE 넷리스트. 접지(0V 의 넷)는 노드 0 이고, 잇지 않은 핀은 저마다 NC_ 노드다 */
export function spice(c: Circuit, title: string): string {
  const node = new Map<string, string>();
  const taken = new Set<string>(['0']);
  for (const n of Object.values(c.nets)) {
    let name = n.power === '0V' ? '0' : spiceName(n.name);
    if (name !== '0') { let k = 2; const base = name; while (taken.has(name.toLowerCase())) { name = `${base}_${k}`; k += 1; } taken.add(name.toLowerCase()); }
    for (const t of n.pins) node.set(t, name);
  }
  const at = (p: Part, n: string) => node.get(`${p.ref}.${n}`) ?? `NC_${spiceName(p.ref)}_${spiceName(n)}`;
  const lines = [`* ${title.replace(/[\r\n]+/g, ' ')}`, '* Made by the Circuit Diagram plugin (rawdev.schematic). It holds the connections; check values and models before you simulate.'];
  const notes: string[] = [];
  const supplies = Object.values(c.nets).filter((n) => n.power && n.power !== '0V');
  for (const [, p] of Object.entries(c.parts).sort((a, b) => byAge(a[0], b[0]))) {
    const letter = LETTER[p.kind];
    const pins = schPins(p) as PinDef[];
    const pin = (name: string) => pins.find((x) => x.name === name)?.n ?? name;
    const name = `${letter ?? ''}${letter && p.ref.toUpperCase().startsWith(letter) ? spiceName(p.ref).slice(1) || '1' : spiceName(p.ref)}`;
    if (!letter) { lines.push(`* ${partText(p)} is not simulated: ${pins.map((x) => `${x.n}=${at(p, x.n)}`).join(' ')}`); continue; }
    const value = spiceValue(p.value);
    const model = spiceName(p.value ?? p.kind);
    switch (letter) {
      case 'R': case 'C': case 'L':
        if (!value) notes.push(`${p.ref} has the value "${p.value ?? ''}", which is not a number. 1 is written in its place`);
        lines.push(`${name} ${at(p, '1')} ${at(p, '2')} ${value ?? '1'}`);
        break;
      case 'D':
        lines.push(`${name} ${at(p, '1')} ${at(p, '2')} ${model}`);
        notes.push(`${p.ref} needs a .model ${model} D(...)`);
        break;
      case 'Q':
        lines.push(`${name} ${at(p, pin('C'))} ${at(p, pin('B'))} ${at(p, pin('E'))} ${model}`);
        notes.push(`${p.ref} needs a .model ${model} ${p.kind.toUpperCase()}(...)`);
        break;
      case 'M':
        lines.push(`${name} ${at(p, pin('D'))} ${at(p, pin('G'))} ${at(p, pin('S'))} ${at(p, pin('S'))} ${model}`);
        notes.push(`${p.ref} needs a .model ${model} ${p.kind.toUpperCase()}(...)`);
        break;
      case 'V': case 'I': {
        if (!value) notes.push(`${p.ref} has the value "${p.value ?? ''}", which is not a number. 0 is written in its place`);
        lines.push(`${name} ${at(p, '1')} ${at(p, '2')} DC ${value ? value.replace(/V$/i, '') : '0'}`);
        break;
      }
      default: {
        // op amp 은 흔한 다섯 핀 모델의 차례(+ - V+ V- OUT)다. 칩은 핀 번호의 차례다
        const order = p.kind === 'opamp' ? ['+', '-', 'V+', 'V-', 'OUT'].map((r) => pins.find((x) => x.name === r)?.n).filter((n): n is string => !!n) : pins.map((x) => x.n).sort(numeric);
        lines.push(`${name} ${order.map((n) => at(p, n)).join(' ')} ${model}`);
        notes.push(`${p.ref} needs a .subckt ${model} with its pins in the order ${order.join(' ')}`);
      }
    }
  }
  // 전원 넷은 기호일 뿐이라 시뮬레이터가 모른다. 전원을 넣을 줄을 주석으로 둔다
  for (const n of supplies) lines.push(`* Supply ${n.name} is ${n.power}. Add a source if nothing drives it: V${spiceName(n.name)} ${node.get(n.pins[0]) ?? spiceName(n.name)} 0 DC ${n.power!.replace(/V$/, '')}`);
  if (notes.length) lines.push(...notes.map((t) => `* ${t}`));
  lines.push('.end', '');
  return lines.join('\n');
}

// --- BOM ---

/** 칸 하나. 쉼표, 따옴표, 줄바꿈이 있으면 따옴표로 싼다. =, +, -, @ 로 시작하면 표 프로그램이 식으로 읽지 않게 ' 를 앞에 둔다 */
export function csvCell(v: string): string {
  let t = v;
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
/** 부품 번호의 차례. 글자, 그다음 수(R2 가 R10 앞이다) */
export function refOrder(a: string, b: string): number {
  const [pa, pb] = [/^([A-Za-z_]*)(\d*)(.*)$/.exec(a)!, /^([A-Za-z_]*)(\d*)(.*)$/.exec(b)!];
  return pa[1].localeCompare(pb[1]) || Number(pa[2] || 0) - Number(pb[2] || 0) || pa[3].localeCompare(pb[3]);
}
/** 부품 목록. 종류, 값, 풋프린트가 같은 것을 한 줄에 모은다 */
export function bom(c: Circuit): string {
  const groups = new Map<string, Part[]>();
  for (const p of Object.values(c.parts)) {
    const key = JSON.stringify([p.kind, p.value ?? '', p.footprint ?? '']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }
  const rows = [...groups.values()].map((list) => list.sort((a, b) => refOrder(a.ref, b.ref))).sort((a, b) => refOrder(a[0].ref, b[0].ref));
  const out = ['References,Quantity,Value,Kind,Footprint'];
  for (const list of rows) {
    const p = list[0];
    out.push([list.map((x) => x.ref).join(' '), String(list.length), p.value ?? '', p.kind, p.footprint ?? ''].map(csvCell).join(','));
  }
  return `${out.join('\r\n')}\r\n`;
}
/** 넷의 핀에서 부품 번호를 뺀 목록. 시험이 쓴다 */
export const refsOnNet = (c: Circuit, name: string) => { const refs = refIndex(c); return (Object.values(c.nets).find((n) => n.name === name)?.pins ?? []).map((t) => splitPin(t)[0]).filter((r) => refs.has(r)); };

// --- KiCad 회로도(.kicad_sch) ---
// 배치(layout.js)가 정한 것을 그대로 옮긴다. 격자 하나는 KiCad 의 50 mil(1.27mm)이라 핀 끝, 선분, 전원 기호, 이름표가 모두 KiCad 의 격자 위에 온다.
// 회로도의 좌표는 우리와 같이 y 가 아래로 가고, 기호 정의(lib_symbols) 안의 좌표만 y 가 위로 간다. 그래서 기호 안의 y 만 뒤집는다.
// KiCad 의 돌림(at 의 셋째 수)은 화면에서 반시계 방향이고 우리 turn 은 시계 방향이라 360 에서 뺀다.
// 네모 기호(chip, connector, 모르는 종류)는 돌리면 쪽을 바꿔 다시 놓으므로(symbols.js 의 schBoxPlace) 놓인 모양대로 부품마다 기호를 만들고 돌리지 않는다.
// 기호는 모두 lib_symbols 에 넣어 KiCad 의 라이브러리 없이 열린다. 핀의 전기 종류는 모르므로 passive 다(전원 기호의 핀만 KiCad 처럼 power_in).
// 전원과 접지 넷은 KiCad 의 전원 기호(Value 가 넷 이름)로, 이름표로 그린 넷은 KiCad 의 넷 이름표(한 장이라 local label)로 적는다.
// uuid 는 record id 와 자리로 만든 해시다. 같은 회로는 같은 파일이고, 부품의 uuid 는 회로를 고쳐도 같아 기판(PCB)과의 연결이 이어진다.

/** KiCad 10 이 쓰는 회로도 파일의 버전. KiCad 10.0.8 의 kicad-cli sch upgrade 가 쓰는 수와 같다 */
export const KICAD_VERSION = '20260306';
/** 파일 안의 기호 라이브러리 이름 */
export const KICAD_LIB = 'aic_schematic';
const MM = 1.27;
/** 그림의 왼쪽 위를 종이의 끝에서 띄우는 거리(격자) */
const KICAD_MARGIN = 20;
/** 종이(mm). 가로로 놓아 보고 안 되면 세로로 본다. 다 안 되면 크기를 정한 종이(User)다 */
const PAPERS: [string, number, number][] = [['A4', 297, 210], ['A3', 420, 297], ['A2', 594, 420], ['A1', 841, 594], ['A0', 1189, 841]];
/** 오른쪽 아래의 제목 칸이 차지하는 높이(mm) */
const TITLE_BLOCK = 30;

/** 격자를 mm 의 글로. 소수 넷째 자리까지 */
const mm = (v: number) => { const t = Math.round(v * MM * 10000) / 10000; return String(t === 0 ? 0 : t); };
/** KiCad 의 따옴표 글 */
const kq = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/**
 * 글의 크기(mm). KiCad 의 글꼴은 배치가 어림한 글의 폭(symbols.js 의 schTextWidth)보다 1.5배쯤 넓다. 1.27mm 로 쓰면 긴 값이 옆의 글에 겹치므로
 * KiCad 에서도 흔한 1.016mm(40 mil)로 쓴다. 이 크기면 어림한 폭과 거의 같다
 */
const SIZE = '(size 1.016 1.016)';
const FONT = `(effects (font ${SIZE}))`;
const STROKE = '(stroke (width 0) (type default))';
const FLAGS = '(exclude_from_sim no) (in_bom yes) (on_board yes) (in_pos_files yes)';

/** 글에서 만든 uuid. 128비트 해시(cyrb128)에 버전 8(정한 방법으로 만든 uuid)과 variant 를 넣는다. 난수를 쓰지 않는다 */
export function kicadUuid(key: string): string {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < key.length; i += 1) {
    const k = key.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  const hex = [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${'89ab'[parseInt(hex[16], 16) & 3]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** KiCad 이 버스로 읽는 넷 이름(D[0..7], X{A})은 괄호를 ( ) 로 바꿔 적는다. 글자 꾸밈(~{RESET})과 그 밖의 이름은 그대로다 */
export function kicadNetName(name: string): string {
  const vector = /\[[^\]]*\.\.[^\]]*\]/.test(name) ? name.replace(/\[/g, '(').replace(/\]/g, ')') : name;
  return vector.replace(/(^|[^~_^])\{([^{}]*)\}/g, '$1($2)');
}

/** 화면에서 반시계 방향으로 a 도 돌린 방향(y 는 아래). KiCad 의 돌림과 같은 방향이다 */
function ccw(v: readonly number[], a: number): [number, number] {
  let [x, y] = [v[0], v[1]];
  for (let k = 0; k < a / 90; k += 1) [x, y] = [y, -x];
  return [x, y];
}
/** from 쪽을 보는 기호를 to 쪽으로 돌리는 KiCad 의 각도 */
const angleTo = (from: readonly number[], to: readonly number[]) => [0, 90, 180, 270].find((a) => { const [x, y] = ccw(from, a); return x === to[0] && y === to[1]; }) ?? 0;

/** 모양의 조각 하나를 기호 안의 그림으로. 기호 안이라 y 를 뒤집는다 */
function kicadPiece(piece: Piece): string {
  const [t, ...v] = piece;
  if (t === 'c') return `(circle (center ${mm(v[0])} ${mm(-v[1])}) (radius ${mm(v[2])}) ${STROKE} (fill (type none)))`;
  if (t === 'a') {
    // KiCad 의 원호는 시작, 가운데, 끝의 세 점이다. 가운데 점은 줄의 가운데에서 수직으로 (r - 중심까지의 거리)만큼 간다. sweep 1 은 화면에서 시계 방향(SVG 와 같다)
    const [x1, y1, x2, y2, r, sweep] = v;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const [px, py] = [-(y2 - y1) / len, (x2 - x1) / len];
    const h = (sweep ? -1 : 1) * (r - Math.sqrt(Math.max(0, r * r - (len / 2) ** 2)));
    const [mx, my] = [(x1 + x2) / 2 + h * px, (y1 + y2) / 2 + h * py];
    return `(arc (start ${mm(x1)} ${mm(-y1)}) (mid ${mm(mx)} ${mm(-my)}) (end ${mm(x2)} ${mm(-y2)}) ${STROKE} (fill (type none)))`;
  }
  const pts: string[] = [];
  for (let i = 0; i + 1 < v.length; i += 2) pts.push(`(xy ${mm(v[i])} ${mm(-v[i + 1])})`);
  if (t !== 'l') pts.push(`(xy ${mm(v[0])} ${mm(-v[1])})`);
  return `(polyline (pts ${pts.join(' ')}) ${STROKE} (fill (type ${t === 'g' ? 'outline' : 'none'})))`;
}
/** 기호 안의 핀. at 은 이어지는 끝이고, 각도는 그 끝에서 몸통 쪽(우리 d 의 반대)이다. 기호 안이라 y 가 위다(0 은 오른쪽, 90 은 위) */
function kicadPin(q: PlacedPin, length: number, type: string): string {
  const [ux, uy] = [-q.d[0], q.d[1]];
  const angle = ux > 0 ? 0 : uy > 0 ? 90 : ux < 0 ? 180 : 270;
  return `(pin ${type} line (at ${mm(q.x)} ${mm(-q.y)} ${angle}) (length ${mm(length)}) (name ${kq(q.name ?? '')} ${FONT}) (number ${kq(q.n)} ${FONT}))`;
}

interface KicadLib { power?: boolean; value: string; description: string; numbers: boolean; names: boolean; graphics: string[]; pins: string[] }
/** lib_symbols 의 기호 하나. 그림은 단위 0(모든 단위), 핀은 단위 1 에 둔다 */
function kicadLib(name: string, prefix: string, o: KicadLib): string {
  const t = '\t\t\t';
  return [
    `\t\t(symbol ${kq(`${KICAD_LIB}:${name}`)}`,
    ...(o.power ? [`${t}(power global)`] : []),
    ...(o.numbers ? [] : [`${t}(pin_numbers (hide yes))`]),
    `${t}(pin_names (offset ${o.names ? '0.508' : '0'})${o.names ? '' : ' (hide yes)'})`,
    `${t}${FLAGS} (duplicate_pin_numbers_are_jumpers no)`,
    `${t}(property "Reference" ${kq(prefix)} (at 0 0 0)${o.power ? ' (hide yes)' : ''} ${FONT})`,
    `${t}(property "Value" ${kq(o.value)} (at 0 0 0) ${FONT})`,
    `${t}(property "Footprint" "" (at 0 0 0) (hide yes) ${FONT})`,
    `${t}(property "Datasheet" "" (at 0 0 0) (hide yes) ${FONT})`,
    `${t}(property "Description" ${kq(o.description)} (at 0 0 0) (hide yes) ${FONT})`,
    `${t}(symbol ${kq(`${name}_0_1`)}`,
    ...o.graphics.map((g) => `${t}\t${g}`),
    `${t})`,
    `${t}(symbol ${kq(`${name}_1_1`)}`,
    ...o.pins.map((g) => `${t}\t${g}`),
    `${t})`,
    `${t}(embedded_fonts no)`,
    '\t\t)',
  ].join('\n');
}

/** 글의 자리. p 는 글이 붙는 점(가로는 anchor 쪽 끝, 세로는 가운데)이다 */
interface Spot { p: [number, number]; anchor: 'start' | 'middle' | 'end' }
/**
 * 놓인 기호의 글이 화면처럼 anchor 쪽에서 뻗게 하는 justify. KiCad 는 기호의 글을 돌리기 전의 모양에서 justify 로 놓은 뒤 기호와 함께 돌리므로,
 * 돌린 뒤에 오른쪽(start)이나 왼쪽(end)으로 뻗는 쪽을 고른다. 글의 각도 0 은 오른쪽으로, 90 은 화면의 위로 읽는다
 */
function fieldJustify(anchor: Spot['anchor'], angle: number): string {
  if (anchor === 'middle') return '';
  const left = ccw(angle % 180 === 0 ? [1, 0] : [0, -1], angle);
  return (left[0] > 0) === (anchor === 'start') ? ' (justify left)' : ' (justify right)';
}
interface KicadPlaced { lib: string; at: [number, number]; angle: number; key: string; ref: string; refAt: Spot | null; value: string; valueAt: Spot | null; footprint: string; pins: string[] }
/** 놓인 기호 하나. 글의 자리(refAt, valueAt)가 없으면 그 글은 숨긴다 */
function kicadSymbol(o: KicadPlaced, sheet: string, project: string): string {
  const t = '\t\t';
  const here = `${mm(o.at[0])} ${mm(o.at[1])}`;
  // 글은 늘 가로로 읽게 둔다. KiCad 는 90 도나 270 도로 돌린 기호의 글을 가로와 세로를 바꿔 그리므로 그때는 90 으로 적는다
  const fa = o.angle % 180 === 0 ? 0 : 90;
  const field = (name: string, text: string, s: Spot | null) => (s
    ? `${t}(property ${kq(name)} ${kq(text)} (at ${mm(s.p[0])} ${mm(s.p[1])} ${fa}) (effects (font ${SIZE})${fieldJustify(s.anchor, o.angle)}))`
    : `${t}(property ${kq(name)} ${kq(text)} (at ${here} ${fa}) (hide yes) ${FONT})`);
  return [
    `\t(symbol (lib_id ${kq(`${KICAD_LIB}:${o.lib}`)}) (at ${here} ${o.angle}) (unit 1) (body_style 1) ${FLAGS} (dnp no)`,
    `${t}(uuid ${kq(kicadUuid(o.key))})`,
    field('Reference', o.ref, o.refAt),
    field('Value', o.value, o.valueAt),
    `${t}(property "Footprint" ${kq(o.footprint)} (at ${here} 0) (hide yes) ${FONT})`,
    `${t}(property "Datasheet" "" (at ${here} 0) (hide yes) ${FONT})`,
    `${t}(property "Description" "" (at ${here} 0) (hide yes) ${FONT})`,
    ...o.pins.map((n) => `${t}(pin ${kq(n)} (uuid ${kq(kicadUuid(`${o.key} pin ${n}`))}))`),
    `${t}(instances (project ${kq(project)} (path ${kq(`/${sheet}`)} (reference ${kq(o.ref)}) (unit 1))))`,
    '\t)',
  ].join('\n');
}

/** 전원 기호. 접지(0V 와 음의 전원)는 아래를, 다른 전원은 위를 보게 정의하고 놓을 때 돌린다. 그림은 화면의 것(symbols.js)과 같다 */
function powerLib(ground: boolean): KicadLib {
  const d: [number, number] = ground ? [0, 1] : [0, -1];
  return {
    power: true,
    value: ground ? 'GND' : 'VCC',
    description: ground ? 'Ground. The net name is the Value' : 'Supply. The net name is the Value',
    numbers: false,
    names: false,
    graphics: schPowerShape(0, 0, d, '', ground, 1.2).shape.map(kicadPiece),
    pins: [kicadPin({ n: '1', name: '', x: 0, y: 0, d: [-d[0], -d[1]] }, 0, 'power_in')],
  };
}

/**
 * KiCad 10 회로도(.kicad_sch). 그림과 같은 배치(layout.js)로 놓는다. title 은 제목 칸에 들어간다.
 * project 는 KiCad 가 부품 번호를 찾는 프로젝트 이름이다. 파일 이름(circuit.kicad_sch)과 같게 둔다. 다른 이름으로 열어도 Reference 칸의 번호를 쓴다.
 */
export function kicad(c: Circuit, title = 'Circuit diagram', project = 'circuit'): string {
  const shape = toLayout(c);
  const L: Layout = schLayout(shape, {});
  const sheet = kicadUuid(`sheet ${JSON.stringify(shape)}`);
  const b = L.bounds;
  const ox = KICAD_MARGIN - Math.floor(b.x0);
  const oy = KICAD_MARGIN - Math.floor(b.y0);
  const at = (x: number, y: number): [number, number] => [x + ox, y + oy];
  const pt = (x: number, y: number) => `${mm(x + ox)} ${mm(y + oy)}`;
  /** 화면의 글이 붙는 점. 가로는 anchor 쪽 끝, 세로는 글 상자의 가운데다 */
  const spot = (t: Text | undefined): Spot | null => (t?.box ? { p: at(t.x, (t.box.y0 + t.box.y1) / 2), anchor: t.anchor } : null);
  const netIds = shape.nets.map((n) => n.id);
  const netText = (k: number) => kicadNetName(shape.nets[k].name);

  // 같은 기호는 한 번만 넣는다. 이름은 정해진 모양이면 종류, 네모와 op amp 이면 종류와 처음 쓴 부품의 번호다
  const libs = new Map<string, string>();
  const libOf = new Map<string, string>();
  const lib = (name: string, prefix: string, o: KicadLib) => {
    const key = JSON.stringify(o);
    const had = libOf.get(key);
    if (had) return had;
    let free = name;
    for (let k = 2; libs.has(free); k += 1) free = `${name}_${k}`;
    libOf.set(key, free);
    libs.set(free, kicadLib(free, prefix, o));
    return free;
  };

  const wires: string[] = [];
  const wire = (key: string, a: [number, number], z: [number, number]) => wires.push(`\t(wire (pts (xy ${pt(a[0], a[1])}) (xy ${pt(z[0], z[1])})) ${STROKE} (uuid ${kq(kicadUuid(key))}))`);
  for (const w of L.wires) wire(`wire ${netIds[w.net]} ${w.a.join(',')} ${w.b.join(',')}`, w.a, w.b);
  const junctions = L.dots.map((d) => `\t(junction (at ${pt(d.x, d.y)}) (diameter 0) (color 0 0 0 0) (uuid ${kq(kicadUuid(`dot ${netIds[d.net]} ${d.x},${d.y}`))}))`);
  const labels = L.labels.map((l) => {
    const angle = angleTo([1, 0], l.d);
    return `\t(label ${kq(netText(l.net))} (at ${pt(l.x, l.y)} ${angle}) (effects (font ${SIZE}) (justify ${angle < 180 ? 'left' : 'right'} bottom)) (uuid ${kq(kicadUuid(`label ${L.parts[l.part].id} ${l.pin}`))}))`;
  });
  const open: string[] = [];
  const symbols: string[] = [];
  const powers: string[] = [];
  for (const lp of L.parts) {
    const p = c.parts[lp.id];
    const opamp = p.kind === 'opamp';
    // 네모 기호는 놓인 쪽 그대로, 나머지는 돌리기 전의 모양이다
    const local = schPlace(p, 0, 0, lp.boxed ? lp.turn : 0, lp.side);
    const angle = lp.boxed ? 0 : (360 - lp.turn) % 360;
    // 네모와 op amp 의 핀은 KiCad 의 핀(길이 2 격자)이 줄을 그리므로 모양에서 핀의 줄을 뺀다. 다른 기호는 줄까지 모양이고 핀의 길이가 0 이다
    const long = lp.boxed || opamp;
    const stub = (s: Piece) => s[0] === 'l' && s.length === 5 && local.pins.some((q) => {
      const e = [q.x, q.y, q.x - 2 * q.d[0], q.y - 2 * q.d[1]];
      return (s[1] === e[0] && s[2] === e[1] && s[3] === e[2] && s[4] === e[3]) || (s[1] === e[2] && s[2] === e[3] && s[3] === e[0] && s[4] === e[1]);
    });
    const graphics: string[] = [];
    if (lp.boxed) graphics.push(`(rectangle (start ${mm(local.body.x0)} ${mm(-local.body.y0)}) (end ${mm(local.body.x1)} ${mm(-local.body.y1)}) (stroke (width 0.254) (type default)) (fill (type background)))`);
    local.shape.forEach((s, k) => { if (!(lp.boxed && k === 0) && !(long && stub(s))) graphics.push(kicadPiece(s)); });
    // 모르는 종류는 네모 아래의 종류 이름도 기호에 넣는다(돌리지 않고 놓으므로 자리를 그대로 옮긴다)
    for (const t of lp.texts) {
      if (t.cls !== 'kind' || !t.box) continue;
      const justify = t.anchor === 'start' ? ' (justify left)' : t.anchor === 'end' ? ' (justify right)' : '';
      graphics.push(`(text ${kq(t.s)} (at ${mm(t.x - lp.x)} ${mm(-((t.box.y0 + t.box.y1) / 2 - lp.y))} 0) (effects (font ${SIZE} (italic yes))${justify}))`);
    }
    const name = lib(long ? `${p.kind}_${p.ref}` : p.kind, /^[A-Za-z_]+/.exec(p.ref)?.[0] ?? 'X', {
      value: p.kind, description: `${p.kind} (Circuit Diagram plugin)`, numbers: long, names: lp.boxed, graphics, pins: local.pins.map((q) => kicadPin(q, long ? 2 : 0, 'passive')),
    });
    symbols.push(kicadSymbol({
      lib: name, at: at(lp.x, lp.y), angle, key: `part ${lp.id}`, ref: p.ref,
      refAt: spot(lp.texts.find((t) => t.cls === 'ref')),
      // 값이 없으면 종류를 숨겨 적는다. KiCad 의 부품 목록과 풋프린트 고르기가 값으로 부품을 묶기 때문이다
      value: p.value || p.kind, valueAt: p.value ? spot(lp.texts.find((t) => t.cls === 'val')) : null,
      footprint: p.footprint ?? '', pins: local.pins.map((q) => q.n),
    }, sheet, project));
    // 전원 기호. 화면에서 옆 기호를 비키느라 줄(stem)을 늘린 것은 늘린 만큼 선을 긋고 그 끝에 놓는다
    for (const g of lp.powers) {
      const s0 = g.shape[0];
      const stem = Math.abs(s0[3] - s0[1]) + Math.abs(s0[4] - s0[2]);
      const far = Math.max(0, Math.round(stem - 1.2));
      const end: [number, number] = [g.x + g.d[0] * far, g.y + g.d[1] * far];
      if (far) wire(`stem ${lp.id} ${g.pin}`, [g.x, g.y], end);
      powers.push(kicadSymbol({
        lib: lib(g.ground ? 'power_ground' : 'power_supply', '#PWR', powerLib(g.ground)), at: at(end[0], end[1]), angle: angleTo(g.ground ? [0, 1] : [0, -1], g.d),
        key: `power ${lp.id} ${g.pin}`, ref: `#PWR${String(powers.length + 1).padStart(2, '0')}`, refAt: null,
        value: netText(g.net), valueAt: spot(g.texts[0]), footprint: '', pins: ['1'],
      }, sheet, project));
    }
    // 일부러 비운 핀(nc)에는 KiCad 의 잇지 않음 표시를 둔다
    for (const q of lp.pins) if (q.net < 0 && p.nc?.includes(q.n)) open.push(`\t(no_connect (at ${pt(q.x, q.y)}) (uuid ${kq(kicadUuid(`nc ${lp.id} ${q.n}`))}))`);
  }

  // 종이: 그림과 둘레, 오른쪽 아래의 제목 칸이 들어가는 가장 작은 것
  const need = [(Math.ceil(b.x1) + ox + KICAD_MARGIN) * MM, (Math.ceil(b.y1) + oy + KICAD_MARGIN) * MM + TITLE_BLOCK];
  let paper = '';
  for (const [size, w, h] of PAPERS) {
    if (w >= need[0] && h >= need[1]) paper = `(paper "${size}")`;
    else if (h >= need[0] && w >= need[1]) paper = `(paper "${size}" portrait)`;
    if (paper) break;
  }
  if (!paper) paper = `(paper "User" ${Math.ceil(need[0] / 10) * 10} ${Math.ceil(need[1] / 10) * 10})`;
  return [
    '(kicad_sch',
    `\t(version ${KICAD_VERSION})`,
    '\t(generator "rawdev.schematic")',
    '\t(generator_version "0.1")',
    `\t(uuid ${kq(sheet)})`,
    `\t${paper}`,
    `\t(title_block (title ${kq(title.replace(/[\r\n]+/g, ' '))}) (comment 1 "Made by the Circuit Diagram plugin (rawdev.schematic). Pins are passive."))`,
    '\t(lib_symbols',
    ...libs.values(),
    '\t)',
    ...junctions,
    ...open,
    ...wires,
    ...labels,
    ...symbols,
    ...powers,
    '\t(sheet_instances (path "/" (page "1")))',
    '\t(embedded_fonts no)',
    ')',
    '',
  ].join('\n');
}
