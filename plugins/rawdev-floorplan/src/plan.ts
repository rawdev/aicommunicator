// 평면의 자료와 거기서 구하는 값. 건물은 층의 차례이고, 층은 벽과 방과 문과 가구다(docs/ko/history/draft_plugin_floorplan.md 3절).
// 이웃한 방은 같은 벽을 함께 쓴다. 면적과 안쪽 모양은 저장하지 않고 벽에서 구한다. 화면과 논리가 함께 쓴다.
import { area, boxOf, cross, dist, dot, inBox, inside, keyOf, same, sub, type Box, type Pt } from './geometry.ts';

export interface FloorSet { name: string; height: number; outer: number; inner: number; passage: number }
/** 중심선의 두 끝점. kind 가 open 이면 벽 없이 방을 가르는 경계다. free 는 방을 이루지 않고 따로 더한 벽 */
export interface Wall { a: Pt; b: Pt; kind: 'wall' | 'open'; thick?: number; free?: true }
/** walls 는 둘레를 도는 차례다 */
export interface Room { name: string; walls: string[]; use?: string; color?: string }
/** at 은 벽의 a 부터 가운데까지(cm)이고 null 이면 늘 벽의 가운데다. side 는 열리는 쪽(1 은 벽의 법선 쪽), hinge 가 end 면 경첩이 b 쪽 */
export interface Opening { kind: 'door' | 'window' | 'opening'; wall: string; at: number | null; width: number; side?: 1 | -1; hinge?: 'end'; slide?: true; entry?: true; height?: number; sill?: number }
/** x, y 는 가운데, w 는 등 쪽의 폭, d 는 앞뒤, turn 은 시계 방향의 도. 돌리지 않은 가구는 앞이 남쪽이다. wall 은 붙어 있는 벽 */
export interface Item { name: string; kind?: string; x: number; y: number; w: number; d: number; h?: number; turn: number; wall?: string; loose?: boolean }
export interface Plan { floor: FloorSet; walls: Record<string, Wall>; rooms: Record<string, Room>; openings: Record<string, Opening>; items: Record<string, Item> }
export interface House { floors: Record<string, Plan>; order: string[] }

export type Side = 'north' | 'south' | 'west' | 'east';
export const SIDES: Record<Side, Pt> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
export const SIDE_NAMES = Object.keys(SIDES) as Side[];
/** 층을 새로 만들 때의 값(cm) */
export const FLOOR: FloorSet = { name: '', height: 240, outer: 20, inner: 12, passage: 60 };
/** 층과 층 사이 바닥의 두께(cm). 3D 와 계단의 높이에 쓴다 */
export const SLAB = 25;

export const emptyPlan = (): Plan => ({ floor: { ...FLOOR }, walls: {}, rooms: {}, openings: {}, items: {} });
/** 고칠 사본. 벽, 방, 문, 가구의 값은 고치지 않고 새 것으로 바꾸므로 목록만 베낀다. */
export const copyPlan = (m: Plan): Plan => ({ floor: { ...m.floor }, walls: { ...m.walls }, rooms: { ...m.rooms }, openings: { ...m.openings }, items: { ...m.items } });
export const copyHouse = (h: House): House => ({ floors: Object.fromEntries(h.order.map((f) => [f, copyPlan(h.floors[f])])), order: [...h.order] });

export const len = (w: Wall) => dist(w.a, w.b);
export function unit(w: Wall): Pt { const l = len(w) || 1; return [(w.b[0] - w.a[0]) / l, (w.b[1] - w.a[1]) / l]; }
/** 벽의 법선. 벽의 a 에서 b 를 볼 때 오른쪽이다 */
export function normal(w: Wall): Pt { const u = unit(w); return [-u[1], u[0]]; }
export function along(w: Wall, t: number): Pt { const u = unit(w); return [w.a[0] + u[0] * t, w.a[1] + u[1] * t]; }
/** 문이나 창의 가운데 */
export const spot = (m: Plan, o: Opening) => along(m.walls[o.wall], o.at ?? len(m.walls[o.wall]) / 2);
/** 동서로 놓인 벽인가(아니면 남북) */
export const lies = (w: Wall) => { const u = unit(w); return Math.abs(u[0]) > Math.abs(u[1]); };

/** 방의 꼭짓점. 벽의 차례대로 이은 점이고, 이어지지 않으면 null */
export function loop(m: Plan, room: Room): Pt[] | null {
  const ws = room.walls.map((id) => m.walls[id]);
  if (ws.length < 3 || ws.some((w) => !w)) return null;
  const pts: Pt[] = [];
  for (let i = 0; i < ws.length; i += 1) {
    const [v, w] = [ws[(i + ws.length - 1) % ws.length], ws[i]];
    const p = [v.a, v.b].find((q) => same(q, w.a) || same(q, w.b));
    if (!p) return null;
    pts.push(p);
  }
  return pts;
}

/** 벽마다 그 벽을 쓰는 방들 */
export function roomsByWall(m: Plan): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const id in m.rooms) for (const w of m.rooms[id].walls) { const l = out.get(w); if (!l) out.set(w, [id]); else if (!l.includes(id)) l.push(id); }
  return out;
}

/** 꼭짓점 pts 의 모양에서 변마다 half[i] 만큼 안으로 들어간 모양 */
function inset(pts: Pt[], half: number[]): Pt[] {
  const s = area(pts) > 0 ? 1 : -1;
  const n = pts.length;
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const l = dist(a, b) || 1;
    const d: Pt = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    const k: Pt = [-d[1] * s * half[i], d[0] * s * half[i]];
    return { p: [a[0] + k[0], a[1] + k[1]] as Pt, q: [b[0] + k[0], b[1] + k[1]] as Pt, d };
  });
  const out: Pt[] = [];
  for (let i = 0; i < n; i += 1) {
    const [u, v] = [lines[(i + n - 1) % n], lines[i]];
    const c = cross(u.d, v.d);
    if (Math.abs(c) < 0.02) { if (!same(u.q, v.p)) out.push(u.q); out.push(v.p); continue; }
    const t = cross(sub(v.p, u.p), v.d) / c;
    out.push([u.p[0] + u.d[0] * t, u.p[1] + u.d[1] * t]);
  }
  return out;
}

/**
 * 층 하나를 읽는 계산. 같은 값을 거듭 구하지 않게 기억하므로, 층을 고친 뒤에는 새로 만든다.
 * thick 은 벽의 두께(경계는 0), net 은 벽 안쪽의 바닥 모양, size 는 그 넓이(cm²), line 은 벽 중심선의 모양이다.
 */
export interface Reader {
  m: Plan;
  roomsOf(wall: string): string[];
  outer(wall: string): boolean;
  thick(wall: string): number;
  openingsOn(wall: string): string[];
  line(room: string): Pt[];
  lineBox(room: string): Box;
  net(room: string): Pt[];
  netBox(room: string): Box;
  size(room: string): number;
  roomAt(p: Pt): string | undefined;
}
export function reader(m: Plan): Reader {
  const owners = roomsByWall(m);
  const on = new Map<string, string[]>();
  for (const id in m.openings) { const w = m.openings[id].wall; const l = on.get(w); if (l) l.push(id); else on.set(w, [id]); }
  const memo = <T>(make: (id: string) => T) => {
    const got = new Map<string, T>();
    return (id: string): T => { let v = got.get(id); if (v === undefined) { v = make(id); got.set(id, v); } return v; };
  };
  const none: string[] = [];
  const roomsOf = (w: string) => owners.get(w) ?? none;
  const outer = (w: string) => roomsOf(w).length < 2 && !m.walls[w].free;
  const thick = (id: string) => { const w = m.walls[id]; return w.kind === 'open' ? 0 : w.thick ?? (outer(id) ? m.floor.outer : m.floor.inner); };
  const line = memo((id) => loop(m, m.rooms[id]) ?? []);
  const lineBox = memo((id) => boxOf(line(id)));
  const net = memo((id) => inset(line(id), m.rooms[id].walls.map((w) => thick(w) / 2)));
  return {
    m, roomsOf, outer, thick, line, lineBox, net,
    openingsOn: (w) => on.get(w) ?? none,
    netBox: memo((id) => boxOf(net(id))),
    size: memo((id) => Math.abs(area(net(id)))),
    roomAt: (p) => { for (const id in m.rooms) if (inBox(p, lineBox(id)) && inside(p, line(id))) return id; return undefined; },
  };
}

export function bounds(m: Plan): Box {
  const p = Object.values(m.walls).flatMap((w) => [w.a, w.b]);
  return p.length ? boxOf(p) : { x0: 0, y0: 0, x1: 400, y1: 300 };
}

/** 방의 한쪽에 있는 벽들. 그쪽에서 가장 바깥에 있는 줄이고, 긴 것이 먼저다. every 면 그쪽을 보는 벽 모두다. */
export function sideWalls(r: Reader, room: string, side: Side, every = false): string[] {
  const p = r.line(room);
  const s = area(p) > 0 ? 1 : -1;
  const d = SIDES[side];
  const all = r.m.rooms[room].walls.map((id, i) => {
    const [a, b] = [p[i], p[(i + 1) % p.length]];
    const l = dist(a, b) || 1;
    return { id, l, face: dot([((b[1] - a[1]) / l) * s, (-(b[0] - a[0]) / l) * s], d), far: dot([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], d) };
  }).filter((x) => x.face > 0.8);
  const far = Math.max(...all.map((x) => x.far));
  return all.filter((x) => every || far - x.far < 1).sort((x, y) => y.l - x.l).map((x) => x.id);
}

/** 이 벽과 한 줄로 이어진 벽들. 벽을 옮기면 함께 움직인다. */
export function run(m: Plan, id: string): string[] {
  const u = unit(m.walls[id]);
  const at = new Map<string, string[]>();
  for (const x in m.walls) {
    if (Math.abs(cross(unit(m.walls[x]), u)) > 0.002) continue;
    for (const p of [m.walls[x].a, m.walls[x].b]) { const k = keyOf(p); const l = at.get(k); if (l) l.push(x); else at.set(k, [x]); }
  }
  const got = new Set([id]);
  for (const x of got) for (const p of [m.walls[x].a, m.walls[x].b]) for (const y of at.get(keyOf(p)) ?? []) got.add(y);
  return [...got];
}

/** 벽 없는 경계로 이어진 방들의 묶음. 눈으로 보면 한 방이다 */
export function joined(m: Plan): string[][] {
  const left = new Set(Object.keys(m.rooms));
  const by = roomsByWall(m);
  const out: string[][] = [];
  for (const first of left) {
    left.delete(first);
    const group = [first];
    for (const r of group) for (const w of m.rooms[r].walls) if (m.walls[w]?.kind === 'open') for (const o of by.get(w) ?? []) if (left.delete(o)) group.push(o);
    out.push(group);
  }
  return out;
}

export type Kind = 'wall' | 'room' | 'opening' | 'item';
/** 층 안의 record 종류와 담긴 목록의 이름 */
export const LISTS = { wall: 'walls', room: 'rooms', opening: 'openings', item: 'items' } as const;
/** 층 안에서 id 가 가리키는 것의 종류. id 는 바깥에서 온 글일 수 있어 목록이 직접 가진 것만 본다. */
export const kindIn = (m: Plan, id: string): Kind | undefined => (Object.keys(LISTS) as Kind[]).find((k) => Object.hasOwn(m[LISTS[k]], id));
/** id 가 있는 층 */
export const floorOf = (h: House, id: string) => h.order.find((f) => f === id || kindIn(h.floors[f], id) !== undefined);
