// 다른 도구로 넘기는 글(draft_plugin_floorplan.md 7절): openPlan3D 의 프로젝트 JSON, three.js storyboard 의 model.add 코드.
// openPlan3D 는 형식만 맞춘다. 그쪽의 코드는 쓰지 않는다. 형식에 버전 번호가 없어 그쪽이 바뀌면 맞지 않을 수 있다.
import { boxOf, inside, r1, type Box } from './geometry.ts';
import { m2 } from './draw.ts';
import { bounds, joined, len, reader, type House, type Item, type Opening, type Plan } from './plan.ts';
import { heightOf, lookOf, solids, steps, type Look } from './things.ts';
import { many, Reject } from './values.ts';

// --- openPlan3D ---

/** 그쪽 가구 목록에 있는 id. 모양을 모르는 것은 그쪽의 네모난 수납장으로 보내고, 크기와 높이는 우리 것을 적는다 */
const CATALOG: Partial<Record<Look, (i: Item) => string>> = {
  bed: (i) => (i.w > 120 ? 'bed_queen' : 'bed_twin'),
  sofa: () => 'sofa',
  table: (i) => (/coffee|side|거실 탁자/i.test(i.name) ? 'coffee_table' : 'dining_table'),
  chair: () => 'dining_chair',
  toilet: () => 'toilet',
  bath: () => 'bathtub',
  shower: () => 'shower',
  sink: () => 'sink_b',
  stove: () => 'stove',
  fridge: () => 'fridge',
  desk: () => 'desk',
  wardrobe: () => 'wardrobe',
  counter: () => 'counter',
  tv: () => 'tv_stand',
  rug: () => 'rug',
  plant: () => 'potted_plant',
};
const turnOf = (i: Item) => ((i.turn % 360) + 360) % 360;

/** openPlan3D 가 여는 프로젝트. 단위가 cm 이고 y 가 아래라 좌표가 그대로다. 벽 없는 경계로 이어진 방은 그쪽에서 한 방이 된다 */
export function openPlan3D(h: House, name = 'Floor plan'): Record<string, unknown> {
  return {
    id: 'aic-floor-plan',
    name,
    activeFloorId: h.order[0],
    floors: h.order.map((f, level) => {
      const m = h.floors[f];
      const r = reader(m);
      const at = (o: Opening) => { const L = len(m.walls[o.wall]); return { wallId: o.wall, position: (o.at ?? L / 2) / L, width: o.width }; };
      const openings = Object.entries(m.openings);
      const items = Object.entries(m.items);
      const solid = (w: string) => m.walls[w].kind !== 'open';
      return {
        id: f,
        name: m.floor.name,
        level,
        walls: Object.keys(m.walls).filter(solid).map((id) => ({ id, start: { x: m.walls[id].a[0], y: m.walls[id].a[1] }, end: { x: m.walls[id].b[0], y: m.walls[id].b[1] }, thickness: r.thick(id), height: m.floor.height })),
        // 그쪽의 left 는 벽의 끝 쪽에 경첩이 있다는 뜻이다
        doors: openings.filter(([, o]) => o.kind !== 'window').map(([id, o]) => ({ id, ...at(o), height: o.height ?? 210, type: o.kind === 'opening' ? 'opening' : o.slide ? 'sliding' : 'single', swingDirection: o.hinge === 'end' ? 'left' : 'right', flipSide: (o.side ?? 1) < 0 })),
        windows: openings.filter(([, o]) => o.kind === 'window').map(([id, o]) => ({ id, ...at(o), height: o.height ?? 120, sillHeight: o.sill ?? 90, type: 'standard' })),
        furniture: items.filter(([, i]) => lookOf(i) !== 'stairs').map(([id, i]) => ({ id, catalogId: CATALOG[lookOf(i)]?.(i) ?? 'storage', position: { x: i.x, y: i.y }, rotation: turnOf(i), scale: { x: 1, y: 1, z: 1 }, width: i.w, depth: i.d, height: heightOf(i) })),
        rooms: joined(m).map((g) => ({ id: g[0], name: g.map((x) => m.rooms[x].name).join(' / '), walls: [...new Set(g.flatMap((x) => m.rooms[x].walls.filter(solid)))], floorTexture: 'light-oak', area: r1(g.reduce((n, x) => n + m2(r.size(x)), 0)), roomType: 'indoor' })),
        stairs: items.filter(([, i]) => lookOf(i) === 'stairs').map(([id, i]) => ({ id, position: { x: i.x, y: i.y }, rotation: turnOf(i), width: i.w, depth: i.d, riserCount: steps(i.d), direction: 'up' })),
      };
    }),
  };
}

// --- three.js storyboard ---

/** 그 플러그인의 model.add 가 받는 코드의 길이 */
export const CODE = 20_000;
/** 부품의 색. 벽과 바닥 말고는 가구의 모양마다 하나다 */
const PAINT: Partial<Record<Look, string>> = { bed: '#8fa3b5', sofa: '#7f95a8', rug: '#dcc7a8', toilet: '#f1f3f4', bath: '#f1f3f4', shower: '#cfe2ea', sink: '#f1f3f4', stove: '#5b626a', fridge: '#d9dde0', chair: '#8a7660', desk: '#b08a62', table: '#b08a62', counter: '#d8d2c6', wardrobe: '#c5a580', tv: '#4a4f57', plant: '#6f9a67', stairs: '#d0b99a' };
export interface Stage { code: string; center: [number, number]; left: string[] }

/** 층이나 고른 방을 storyboard 의 모양 코드로. 미터이고 y 가 위, 남쪽이 앞(z)이다. 가운데가 원점이다. left 는 넣지 못한 것(기울어진 벽과 가구), flat 은 solids 와 같다 */
export function stage(m: Plan, rooms: string[] | null = null, flat?: Set<string>): Stage {
  const r = reader(m);
  const b: Box = rooms ? boxOf(rooms.flatMap((id) => r.line(id))) : bounds(m);
  const center: [number, number] = [r1((b.x0 + b.x1) / 2), r1((b.y0 + b.y1) / 2)];
  const n = (cm: number) => Math.round(cm) / 100;
  const walls = rooms && new Set(rooms.flatMap((id) => m.rooms[id].walls));
  const wanted = (s: { id: string; kind: string; of?: string }) => {
    if (!rooms) return true;
    if (s.kind === 'item') { const i = m.items[s.id]; return rooms.some((id) => inside([i.x, i.y], r.line(id))); }
    const w = m.walls[s.of!];
    return walls!.has(s.of!) || (w.free === true && rooms.some((id) => inside([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], r.line(id))));
  };
  const groups = new Map<string, { color: string; boxes: number[][] }>();
  const left = new Set<string>();
  for (const s of solids(r, flat)) {
    if (s.kind === 'door' || s.kind === 'glass' || !wanted(s)) continue;
    const turn = ((Math.round(s.turn) % 180) + 180) % 180;
    if (turn !== 0 && turn !== 90) { left.add(s.id); continue; }
    const [w, d] = turn === 90 ? [s.d, s.w] : [s.w, s.d];
    const key = s.kind === 'wall' ? 'walls' : `${m.items[s.id].name} ${s.id}`;
    let g = groups.get(key);
    if (!g) { g = { color: s.kind === 'wall' ? '#eceae4' : PAINT[s.look!] ?? '#b9a184', boxes: [] }; groups.set(key, g); }
    g.boxes.push([n(s.x - center[0]), n(s.z + s.h / 2), n(s.y - center[1]), n(w), n(s.h), n(d)]);
  }
  // 이름은 JSON 의 글로 적으므로 따옴표나 꺾쇠가 있어도 코드가 되지 않는다
  const part = (name: string, color: string, boxes: number[][]) => `part(${JSON.stringify(name)}, '${color}'); B(${JSON.stringify(boxes)});\n`;
  let code = 'const B = (l) => { for (const [x, y, z, w, h, d] of l) box([x, y, z], [w, h, d]); };\n';
  code += part('floor', '#d9cbb3', floorBoxes(r, rooms ?? Object.keys(m.rooms), center, n));
  for (const [k, g] of groups) code += part(k, g.color, g.boxes);
  if (code.length > CODE) throw new Reject('RESOURCE_LIMIT', `The code for ${rooms ? many(rooms.length, 'room') : m.floor.name} is ${code.length} characters and model.add takes ${CODE}. Read it in parts: { "as": "storyboard", "rooms": ["${Object.keys(m.rooms).slice(0, 2).join('", "')}"] }, a few rooms at a time. Every part has its own center`);
  return { code, center, left: [...left] };
}
/** 바닥. 네모난 방은 그 방의 네모이고, 아니면 줄마다 나눈 네모들이다 */
function floorBoxes(r: ReturnType<typeof reader>, rooms: string[], center: [number, number], n: (cm: number) => number): number[][] {
  const out: number[][] = [];
  const put = (x0: number, x1: number, y0: number, y1: number) => out.push([n((x0 + x1) / 2 - center[0]), -0.05, n((y0 + y1) / 2 - center[1]), n(x1 - x0), 0.1, n(y1 - y0)]);
  for (const id of rooms) {
    const pts = r.line(id);
    const ys = [...new Set(pts.map((p) => p[1]))].sort((a, b) => a - b);
    // 꼭짓점의 높이마다 잘라, 그 줄의 가운데에서 방 안인 구간을 네모로 낸다
    for (let k = 0; k + 1 < ys.length; k += 1) {
      const y = (ys[k] + ys[k + 1]) / 2;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i += 1) { const [p, q] = [pts[i], pts[(i + 1) % pts.length]]; if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1])); }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) put(xs[i], xs[i + 1], ys[k], ys[k + 1]);
    }
  }
  return out;
}
