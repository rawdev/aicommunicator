// 문과 가구의 모양, 누른 점에 있는 것, 3D 의 상자. 화면, AI 의 그림, 3D, storyboard 코드가 함께 쓴다.
import { dot, near, sub, type Box, type Pt } from './geometry.ts';
import { along, len, SLAB, spot, unit, type House, type Item, type Kind, type Reader } from './plan.ts';

const turned = (turn: number): Pt => { const t = (turn * Math.PI) / 180; return [Math.cos(t), Math.sin(t)]; };
/** 가구의 가운데를 원점으로 본 점과 평면의 점을 오간다 */
export const toWorld = (i: Item, p: Pt): Pt => { const [c, s] = turned(i.turn); return [i.x + p[0] * c - p[1] * s, i.y + p[0] * s + p[1] * c]; };
const toLocal = (i: Item, p: Pt): Pt => { const [c, s] = turned(i.turn); const [x, y] = [p[0] - i.x, p[1] - i.y]; return [x * c + y * s, -x * s + y * c]; };
export const itemCorners = (i: Item): Pt[] => ([[-i.w / 2, -i.d / 2], [i.w / 2, -i.d / 2], [i.w / 2, i.d / 2], [-i.w / 2, i.d / 2]] as Pt[]).map((p) => toWorld(i, p));

export type Look = 'stairs' | 'bed' | 'sofa' | 'rug' | 'toilet' | 'bath' | 'shower' | 'stove' | 'fridge' | 'sink' | 'desk' | 'chair' | 'tv' | 'plant' | 'table' | 'counter' | 'wardrobe' | 'box';
/** 모양의 종류와 이름에서 찾는 말, 높이를 주지 않았을 때의 높이(cm). 앞의 것이 먼저다 */
const LOOKS: [Look, RegExp, number][] = [
  ['stairs', /stair|계단/, 270],
  ['bed', /bed(?!side|room)|crib|침대/, 55],
  ['sofa', /sofa|couch|소파/, 80],
  ['rug', /\brug|carpet|\bmat\b|러그|깔개|카펫/, 2],
  ['toilet', /toilet|\bwc\b|변기/, 75],
  ['bath', /bath ?tub|\btub\b|욕조/, 55],
  ['shower', /shower|샤워/, 200],
  ['stove', /stove|\bhob\b|cooktop|oven|\brange\b|가스레인지|인덕션/, 88],
  ['fridge', /fridge|refrigerator|냉장고/, 180],
  ['sink', /sink|basin|vanity|세면대|싱크대|개수대/, 85],
  ['desk', /desk|책상/, 74],
  ['chair', /chair|stool|bench|의자/, 85],
  ['tv', /\btv\b|television|텔레비전|티비/, 110],
  ['plant', /plant|tree|화분|나무/, 110],
  ['table', /table|island|식탁|탁자|테이블/, 74],
  ['counter', /counter|worktop|sideboard|조리대|협탁/, 90],
  ['wardrobe', /wardrobe|closet|cabinet|shelf|shelves|dresser|locker|bookcase|옷장|장롱|책장|선반|수납/, 200],
];
export const LOOK_NAMES = [...LOOKS.map(([k]) => k), 'box'] as Look[];
const known = new Map<string, Look>();
/** 가구의 모양. kind 를 주었으면 그것이고, 아니면 이름에서 찾는다. 모르면 상자다 */
export function lookOf(i: Pick<Item, 'name' | 'kind'>): Look {
  if (i.kind) return i.kind as Look;
  let k = known.get(i.name);
  if (!k) { const t = i.name.toLowerCase(); k = LOOKS.find(([, re]) => re.test(t))?.[0] ?? 'box'; known.set(i.name, k); }
  return k;
}
export const heightOf = (i: Item) => i.h ?? LOOKS.find(([k]) => k === lookOf(i))?.[2] ?? 80;
/** 쉽게 옮길 수 있거나 밟고 지나는 것. 길을 막는 것으로 보지 않는다 */
export const isLoose = (i: Item) => i.loose ?? ['rug', 'chair', 'plant'].includes(lookOf(i));

// --- 문 ---

/** 문의 모양. rect 는 벽에 난 네모, hinge 는 경첩, open 은 열린 문의 끝, shut 은 닫힌 문의 끝. u 는 벽의 방향, n 은 법선, t 는 벽 두께의 반 */
export interface DoorShape { c: Pt; u: Pt; n: Pt; t: number; w: number; rect: Pt[]; hinge: Pt; open: Pt; shut: Pt; s: number; k: number }
export function doorShape(r: Reader, id: string): DoorShape {
  const o = r.m.openings[id];
  const u = unit(r.m.walls[o.wall]);
  const n: Pt = [-u[1], u[0]];
  const t = r.thick(o.wall) / 2;
  const c = spot(r.m, o);
  const at = (a: number, b: number): Pt => [c[0] + u[0] * a + n[0] * b, c[1] + u[1] * a + n[1] * b];
  const h = o.width / 2;
  const s = o.side ?? 1;
  const k = o.hinge === 'end' ? 1 : -1;
  return { c, u, n, t, w: o.width, rect: [at(-h, -t), at(h, -t), at(h, t), at(-h, t)], hinge: at(k * h, s * t), open: at(k * h, s * (t + o.width)), shut: at(-k * h, s * t), s, k };
}
/** 문을 열 때 문짝이 쓸고 가는 자리(부채꼴). 미닫이, 창, 뚫린 곳은 없다 */
export function swing(r: Reader, id: string): Pt[] | null {
  const o = r.m.openings[id];
  if (o.kind !== 'door' || o.slide) return null;
  const d = doorShape(r, id);
  const [a, b] = [sub(d.open, d.hinge), sub(d.shut, d.hinge)];
  const pts: Pt[] = [d.hinge];
  for (let i = 0; i <= 6; i += 1) { const [c, s] = turned(i * 15); pts.push([d.hinge[0] + a[0] * c + b[0] * s, d.hinge[1] + a[1] * c + b[1] * s]); }
  return pts;
}
/** 벽의 네 귀 */
export function wallCorners(r: Reader, id: string, least = 0): Pt[] {
  const w = r.m.walls[id];
  const u = unit(w);
  const h = Math.max(r.thick(id), least) / 2;
  const n: Pt = [-u[1] * h, u[0] * h];
  return [[w.a[0] + n[0], w.a[1] + n[1]], [w.b[0] + n[0], w.b[1] + n[1]], [w.b[0] - n[0], w.b[1] - n[1]], [w.a[0] - n[0], w.a[1] - n[1]]];
}

// --- 고르기 ---

export interface Target { type: Kind; id: string }
/** 점 p 에 있는 것들. 앞의 것이 먼저 골라진다: 벽에 난 문, 벽, 가구, 문과 벽의 가까이, 깔개, 방. tol 은 화면에서 벗어나도 되는 거리(cm) */
export function hit(r: Reader, p: Pt, tol: number): Target[] {
  const { m } = r;
  const out: Target[] = [];
  const add = (type: Kind, id: string) => { if (!out.some((x) => x.id === id)) out.push({ type, id }); };
  const openings = Object.keys(m.openings).map((id) => { const d = doorShape(r, id); const v = sub(p, d.c); return { id, a: Math.abs(dot(v, d.u)) - d.w / 2, b: Math.abs(dot(v, d.n)) - d.t }; }).filter((o) => o.a <= 0 && o.b <= tol);
  const walls = Object.keys(m.walls).map((id) => ({ id, d: near(p, m.walls[id].a, m.walls[id].b).d - r.thick(id) / 2 })).filter((w) => w.d <= tol).sort((x, y) => x.d - y.d);
  // 작은 것이 위에 있다
  const items = Object.keys(m.items).filter((id) => { const i = m.items[id]; const q = toLocal(i, p); return Math.abs(q[0]) <= i.w / 2 && Math.abs(q[1]) <= i.d / 2; }).sort((x, y) => m.items[x].w * m.items[x].d - m.items[y].w * m.items[y].d);
  const flat = (id: string) => lookOf(m.items[id]) === 'rug';
  for (const o of openings) if (o.b <= 0) add('opening', o.id);
  for (const w of walls) if (w.d <= 0) add('wall', w.id);
  for (const id of items) if (!flat(id)) add('item', id);
  for (const o of openings) add('opening', o.id);
  for (const w of walls) add('wall', w.id);
  for (const id of items) add('item', id);
  const room = r.roomAt(p);
  if (room) add('room', room);
  return out;
}
/** 끌어서 만든 네모 안에 가운데가 든 가구와 문 */
export function within(r: Reader, b: Box): Target[] {
  const has = (p: Pt) => p[0] > b.x0 && p[0] < b.x1 && p[1] > b.y0 && p[1] < b.y1;
  const { m } = r;
  return [
    ...Object.keys(m.items).filter((id) => has([m.items[id].x, m.items[id].y])).map((id) => ({ type: 'item' as const, id })),
    ...Object.keys(m.openings).filter((id) => has(spot(m, m.openings[id]))).map((id) => ({ type: 'opening' as const, id })),
  ];
}

// --- 입체 ---

/** 상자 하나. x, y 는 평면의 가운데, z 는 바닥의 높이, w 는 turn 방향의 길이. of 는 그것이 속한 벽(벽, 문, 창일 때) */
export interface Solid { id: string; kind: 'wall' | 'door' | 'glass' | 'item'; look?: Look; part?: string; of?: string; x: number; y: number; z: number; w: number; d: number; h: number; turn: number }
/** 층 f 의 계단 가운데 아래층에서 올라와 여기서 끝나는 것. 위로 오르는 단이 아니라 바닥에 난 구멍으로 보인다 */
export function arrivals(h: House, f: string): Set<string> {
  const k = h.order.indexOf(f);
  const beside = (i: Item, g: string | undefined) => g !== undefined && Object.values(h.floors[g].items).some((x) => lookOf(x) === 'stairs' && Math.hypot(x.x - i.x, x.y - i.y) < 100);
  const { items } = h.floors[f];
  return new Set(Object.keys(items).filter((id) => lookOf(items[id]) === 'stairs' && beside(items[id], h.order[k - 1]) && !beside(items[id], h.order[k + 1])));
}
/** 벽과 문과 가구를 상자로 나눈다. 3D 화면과 storyboard 의 무대가 함께 쓴다. flat 은 낮은 판으로만 둘 가구다(arrivals) */
export function solids(r: Reader, flat: Set<string> = new Set()): Solid[] {
  const { m } = r;
  const out: Solid[] = [];
  const high = m.floor.height;
  for (const id in m.walls) {
    const w = m.walls[id];
    if (w.kind === 'open') continue;
    const u = unit(w);
    const t = r.thick(id);
    const L = len(w);
    const turn = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
    // 모서리가 비지 않게 두께의 반만큼 늘린다. 겹친 면이 깜빡이지 않게 조금 모자라게 한다
    const more = w.free ? 0 : t / 2 - 0.05;
    const put = (from: number, to: number, z: number, h: number, kind: Solid['kind'] = 'wall', own = id, d = t) => {
      if (to - from < 0.5 || h < 0.5) return;
      const c = along(w, (from + to) / 2);
      out.push({ id: own, kind, of: id, x: c[0], y: c[1], z, w: to - from, d, h, turn });
    };
    const on = r.openingsOn(id).map((o) => ({ id: o, o: m.openings[o], c: m.openings[o].at ?? L / 2 })).sort((x, y) => x.c - y.c);
    let at = -more;
    for (const { id: oid, o, c } of on) {
      const [s, f] = [Math.max(at, c - o.width / 2), c + o.width / 2];
      const sill = o.kind === 'window' ? Math.min(high, o.sill ?? 90) : 0;
      const top = Math.min(high, sill + (o.height ?? (o.kind === 'window' ? 120 : 210)));
      put(at, s, 0, high);
      put(s, f, 0, sill);
      put(s, f, top, high - top);
      if (o.kind === 'window') put(s, f, sill, top - sill, 'glass', oid, 3);
      if (o.kind === 'door') put(s + 2, f - 2, 0, top - 2, 'door', oid, 4);
      at = Math.max(at, f);
    }
    put(at, L + more, 0, high);
  }
  for (const id in m.items) {
    const i = m.items[id];
    if (flat.has(id)) out.push({ id, kind: 'item', look: lookOf(i), part: 'hole', x: i.x, y: i.y, z: 0, w: i.w, d: i.d, h: 2, turn: i.turn });
    else for (const s of parts(i, high)) out.push({ id, kind: 'item', ...s });
  }
  return out;
}

/** 가구 하나의 상자들 */
function parts(i: Item, high: number): Omit<Solid, 'id' | 'kind'>[] {
  const look = lookOf(i);
  const h = heightOf(i);
  const { w, d } = i;
  const out: Omit<Solid, 'id' | 'kind'>[] = [];
  const add = (x: number, y: number, z: number, bw: number, bd: number, bh: number, part?: string) => { const p = toWorld(i, [x, y]); out.push({ look, part, x: p[0], y: p[1], z, w: bw, d: bd, h: bh, turn: i.turn }); };
  if (look === 'bed') {
    add(0, 3, 0, w, d - 6, h * 0.45, 'frame');
    add(0, 4, h * 0.45, w * 0.96, d * 0.94, h * 0.4, 'soft');
    add(0, -d / 2 + 3, 0, w, 6, h * 1.7);
    for (const x of w > 120 ? [-0.23, 0.23] : [0]) add(x * w, -d / 2 + Math.min(32, d * 0.2), h * 0.85, w * (w > 120 ? 0.38 : 0.7), Math.min(36, d * 0.2), 12, 'pillow');
  } else if (look === 'sofa') {
    add(0, d * 0.05, 0, w, d * 0.9, h * 0.5, 'soft');
    add(0, -d / 2 + d * 0.11, 0, w, d * 0.22, h, 'soft');
    const arm = Math.min(18, w * 0.15);
    for (const s of [-1, 1]) add(s * (w / 2 - arm / 2), 0, 0, arm, d, h * 0.72, 'soft');
  } else if (look === 'table' || look === 'desk') {
    add(0, 0, h - 4, w, d, 4, 'top');
    const leg = Math.min(5, w / 4, d / 4);
    for (const a of [-1, 1]) for (const b of [-1, 1]) add(a * (w / 2 - leg), b * (d / 2 - leg), 0, leg, leg, h - 4, 'leg');
  } else if (look === 'chair') {
    add(0, 0, 0, w * 0.9, d * 0.9, h * 0.5, 'soft');
    add(0, -d * 0.43, h * 0.5, w * 0.9, d * 0.12, h * 0.5, 'soft');
  } else if (look === 'stairs') {
    const n = steps(d);
    for (let q = 0; q < n; q += 1) add(0, d / 2 - (d / n) * (q + 0.5), 0, w, d / n, ((high + SLAB) / n) * (q + 1), 'step');
  } else if (look === 'tv') {
    add(0, 0, 0, w, d, h * 0.38);
    add(0, 0, h * 0.43, w * 0.8, Math.min(5, d), h * 0.57, 'screen');
  } else if (look === 'plant') {
    add(0, 0, 0, w * 0.5, d * 0.5, h * 0.3);
    add(0, 0, h * 0.3, w * 0.9, d * 0.9, h * 0.7, 'leaf');
  } else add(0, 0, 0, w, d, h);
  return out;
}
/** 계단의 단 수. 한 단은 약 27cm 다 */
export const steps = (d: number) => Math.max(3, Math.round(d / 27));
