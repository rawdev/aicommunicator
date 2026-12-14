// 벽과 방을 바꾸는 계산: 벽 놓기, 나누고 합치기, 벽 옮기기, 방 더하기와 합치기(draft_plugin_floorplan.md 3.1~3.3절, 4절).
// 받은 층을 고친다. 부르는 쪽이 copyPlan 으로 사본을 만들어 주고, 거절(Reject)되면 그 사본을 버린다.
// 벽과 방의 값은 고치지 않고 새 것으로 바꾼다. 그래서 전의 층과 값이 같은 것(===)이면 바뀌지 않은 것이다.
import { apart, area, boxOf, clean, core, cross, crosses, dist, dot, grow, inBox, inside, keyOf, middle, near, r1, round, same, showPt, sub, type Box, type Pt } from './geometry.ts';
import { copyPlan, len, lies, loop, normal, reader, roomsByWall, run, SIDES, spot, unit, type Opening, type Plan, type Room, type Side, type Wall } from './plan.ts';
import { bad, Reject } from './values.ts';

/** 새 record 의 임시 이름을 만든다. main 은 부른 사람이 더한 벽이다(나뉘어 생긴 벽과 다르다) */
export type Mint = (prefix: 'w' | 'r' | 'd' | 'i' | 'f', main?: boolean) => string;
/** 이만큼 안의 어긋남은 있는 벽에 맞춘다(cm) */
const SNAP = 6;
/** 가장 작은 방(벽 중심선으로, cm²) */
const SMALLEST = 5000;

const wallBox = (w: Wall) => boxOf([w.a, w.b]);
/** 먼저 만든 것의 순서. 새로 만드는 중인 것($~조작.차례)은 저장된 것보다 뒤다. */
function age(id: string): number {
  const m = /^\$~(\d+)\.(\d+)$/.exec(id);
  return m ? (Number(m[1]) + 1) * 1e6 + Number(m[2]) : id.startsWith('$') ? 1e6 : Number(/\d+$/.exec(id)?.[0] ?? 0);
}
const withWalls = (r: Room, walls: string[]): Room => ({ ...r, walls });

// --- 벽을 놓고, 나누고, 합치기 ---

/** 벽 id 를 점 p 에서 둘로 나눈다. a 쪽이 원래 id 를 갖는다. */
function splitWall(m: Plan, id: string, p: Pt, mint: Mint): string {
  const w = m.walls[id];
  const fresh = mint('w');
  for (const [rid, r] of Object.entries(m.rooms)) {
    const i = r.walls.indexOf(id);
    if (i < 0) continue;
    const pts = loop(m, r);
    m.rooms[rid] = withWalls(r, [...r.walls.slice(0, i), ...(pts && same(pts[i], w.a) ? [id, fresh] : [fresh, id]), ...r.walls.slice(i + 1)]);
  }
  m.walls[fresh] = { ...w, a: p };
  m.walls[id] = { ...w, b: p };
  return fresh;
}

/** 점들을 이은 벽을 놓고 그 벽들의 차례를 준다. 이미 있는 벽은 함께 쓰고, 조금 어긋난 점은 있는 벽에 맞춘다. */
export function lay(m: Plan, raw: Pt[], mint: Mint, { closed = true, kind = 'wall' as Wall['kind'], free = false } = {}): string[] {
  const around = grow(boxOf(raw), SNAP + 1);
  // 이 모양의 곁에 있는 벽만 본다
  const close = new Set(Object.keys(m.walls).filter((id) => !apart(wallBox(m.walls[id]), around)));
  const corners = () => { const out = new Map<string, Pt>(); for (const id of close) for (const p of [m.walls[id].a, m.walls[id].b]) out.set(keyOf(p), p); return [...out.values()]; };
  const had = corners();
  let pts = raw.map((p): Pt => {
    let best: { d: number; p: Pt } | null = null;
    for (const c of had) { const d = dist(c, p); if (d <= SNAP && (!best || d < best.d)) best = { d, p: c }; }
    if (best) return best.p;
    for (const id of close) {
      const w = m.walls[id];
      const h = near(p, w.a, w.b);
      if (h.d <= SNAP && (!best || h.d < best.d)) best = { d: h.d, p: round(h.q) };
    }
    return best ? best.p : round(p);
  });
  pts = pts.filter((p, i) => (!closed && i === pts.length - 1) || !same(p, pts[(i + 1) % pts.length]));
  for (const p of pts) {
    for (const id of [...close]) {
      const w = m.walls[id];
      if (inBox(p, grow(wallBox(w), 1)) && !same(p, w.a) && !same(p, w.b) && near(p, w.a, w.b).d < 0.6) close.add(splitWall(m, id, p, mint));
    }
  }
  const ids: string[] = [];
  const last = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < last; i += 1) {
    const [p, q] = [pts[i], pts[(i + 1) % pts.length]];
    const span = grow(boxOf([p, q]), 1);
    const on = corners().filter((c) => inBox(c, span) && !same(c, p) && !same(c, q)).map((c) => ({ c, h: near(c, p, q) })).filter((x) => x.h.d < 0.6).sort((x, y) => x.h.t - y.h.t).map((x) => x.c);
    const path = [p, ...on, q];
    for (let k = 0; k + 1 < path.length; k += 1) {
      const [a, b] = [path[k], path[k + 1]];
      let id = [...close].find((x) => { const w = m.walls[x]; return (same(w.a, a) && same(w.b, b)) || (same(w.a, b) && same(w.b, a)); });
      if (!id) {
        for (const x of close) if (crosses(a, b, m.walls[x].a, m.walls[x].b)) throw bad(`A wall from ${showPt(a)} to ${showPt(b)} would cross ${x}. End it at that wall`);
        id = mint('w', free);
        m.walls[id] = { a, b, kind, ...(free ? { free: true as const } : {}) };
        close.add(id);
      }
      ids.push(id);
    }
  }
  return ids;
}

/** 벽을 정리한다: 길이가 없는 벽을 빼고, 다른 벽의 끝이 닿은 곳을 나누고, 겹친 벽을 합치고, 쓰지 않는 벽을 빼고, 끊길 까닭이 없는 벽을 잇는다. 오래된 id 가 남는다. */
export function tidy(m: Plan, mint: Mint): void {
  const drop = (id: string, instead: string | null) => {
    for (const [rid, r] of Object.entries(m.rooms)) if (r.walls.includes(id)) m.rooms[rid] = withWalls(r, instead ? r.walls.map((x) => (x === id ? instead : x)) : r.walls.filter((x) => x !== id));
    delete m.walls[id];
  };
  for (const [id, w] of Object.entries(m.walls)) if (len(w) < 0.1) drop(id, null);
  splitAtCorners(m, mint);
  const seen = new Map<string, string>();
  for (const id of Object.keys(m.walls).sort((x, y) => age(x) - age(y))) {
    const w = m.walls[id];
    const k = [keyOf(w.a), keyOf(w.b)].sort().join('|');
    const old = seen.get(k);
    if (old) drop(id, old); else seen.set(k, id);
  }
  const owners = roomsByWall(m);
  for (const id of Object.keys(m.walls)) if (!owners.has(id) && !m.walls[id].free) delete m.walls[id];
  const at = new Map<string, { p: Pt; ids: string[] }>();
  for (const id in m.walls) for (const p of [m.walls[id].a, m.walls[id].b]) { const k = keyOf(p); const c = at.get(k); if (c) c.ids.push(id); else at.set(k, { p, ids: [id] }); }
  for (const { p, ids } of at.values()) {
    if (ids.length !== 2) continue;
    const [x, y] = [...ids].sort((a, b) => age(a) - age(b));
    const [v, w] = [m.walls[x], m.walls[y]];
    if (!v || !w || v.kind !== w.kind || v.thick !== w.thick || v.free !== w.free || Math.abs(cross(unit(v), unit(w))) > 0.002) continue;
    const mine = owners.get(x) ?? [];
    if (mine.join() !== (owners.get(y) ?? []).join() || mine.some((r) => m.rooms[r].walls.length < 4)) continue;
    const end = same(w.a, p) ? w.b : w.a;
    m.walls[x] = same(v.b, p) ? { ...v, b: end } : { ...v, a: end };
    drop(y, null);
    const other = at.get(keyOf(end));
    if (other) other.ids = other.ids.map((id) => (id === y ? x : id));
  }
}

/** 벽의 중간에 다른 벽의 끝이 닿았으면 그곳에서 나눈다 */
function splitAtCorners(m: Plan, mint: Mint): void {
  // 1cm 칸으로 나눠 x 나 y 가 같은 점만 본다. 기울어진 벽은 모든 점을 본다
  const corners = new Map<string, Pt>();
  for (const id in m.walls) for (const p of [m.walls[id].a, m.walls[id].b]) corners.set(keyOf(p), p);
  const all = [...corners.values()];
  const lanes = [new Map<number, Pt[]>(), new Map<number, Pt[]>()];
  for (const p of all) for (const i of [0, 1]) { const k = Math.floor(p[i]); const l = lanes[i].get(k); if (l) l.push(p); else lanes[i].set(k, [p]); }
  const beside = (w: Wall) => {
    const i = Math.abs(w.a[0] - w.b[0]) < 0.3 ? 0 : Math.abs(w.a[1] - w.b[1]) < 0.3 ? 1 : null;
    if (i === null) return all;
    const k = Math.floor(w.a[i]);
    return [k - 1, k, k + 1].flatMap((x) => lanes[i].get(x) ?? []);
  };
  for (const id of Object.keys(m.walls)) {
    const first = m.walls[id];
    const span = grow(wallBox(first), 0.5);
    const on = beside(first).filter((c) => inBox(c, span) && !same(c, first.a) && !same(c, first.b)).map((c) => ({ c, h: near(c, first.a, first.b) })).filter((x) => x.h.d < 0.3);
    // b 쪽부터 나누면 a 쪽이 늘 원래 id 다
    for (const { c } of on.sort((x, y) => y.h.t - x.h.t)) splitWall(m, id, c, mint);
  }
}

/** 벽으로 둘러싸인 칸들. 벽 id 의 차례와 모양 */
function faces(m: Plan): { walls: string[]; pts: Pt[] }[] {
  interface Half { id: string; p: Pt; q: Pt; turn: number }
  const out = new Map<string, Half[]>();
  const halves: Half[] = [];
  for (const id in m.walls) {
    const w = m.walls[id];
    if (w.free) continue;
    for (const [p, q] of [[w.a, w.b], [w.b, w.a]]) {
      const h = { id, p, q, turn: Math.atan2(q[1] - p[1], q[0] - p[0]) };
      halves.push(h);
      const l = out.get(keyOf(p));
      if (l) l.push(h); else out.set(keyOf(p), [h]);
    }
  }
  for (const l of out.values()) l.sort((x, y) => x.turn - y.turn);
  const done = new Set<Half>();
  const list: { walls: string[]; pts: Pt[] }[] = [];
  for (const h of halves) {
    const walls: string[] = [];
    const pts: Pt[] = [];
    for (let e = h; !done.has(e);) {
      done.add(e);
      walls.push(e.id);
      pts.push(e.p);
      const l = out.get(keyOf(e.q)) ?? [];
      const i = l.findIndex((x) => x.id === e.id);
      e = l[(i + l.length - 1) % l.length];
    }
    if (pts.length > 2 && area(pts) > 1) list.push({ walls, pts });
  }
  return list;
}

// --- 문과 가구가 벽을 따라가게 하기 ---

interface Before {
  openings: Record<string, { p: Pt; u: Pt; w: Wall }>;
  items: Record<string, { p: Pt; u: Pt; side: 1 | -1; gap: number }>;
}
/** 바꾸기 전에 문과 붙은 가구가 벽의 어디에 있었는지 적어 둔다. gap 은 벽의 겉면부터 가구의 가운데까지다 */
export function remember(m: Plan): Before {
  const r = reader(m);
  const out: Before = { openings: {}, items: {} };
  for (const id in m.openings) { const w = m.walls[m.openings[id].wall]; out.openings[id] = { p: spot(m, m.openings[id]), u: unit(w), w }; }
  for (const id in m.items) {
    const i = m.items[id];
    const w = i.wall ? m.walls[i.wall] : undefined;
    if (!w) continue;
    const u = unit(w);
    const off = cross(u, sub([i.x, i.y], w.a));
    out.items[id] = { p: near([i.x, i.y], w.a, w.b).q, u, side: off < 0 ? -1 : 1, gap: Math.abs(off) - r.thick(i.wall!) / 2 };
  }
  return out;
}
/** 바뀐 벽에 문과 붙은 가구를 다시 놓는다. 벽이 없어져 함께 없어지거나 벽 안으로 밀린 것은 notes 에 적는다. */
export function settle(m: Plan, was: Before, notes: string[]): void {
  /** 점 p 가 있던 벽을 찾는다. 옮긴 벽이면 p 가 벽에서 떨어져 있어도 그 벽이다 */
  const find = (id: string, p: Pt): string | null => {
    const w = m.walls[id];
    if (w) { const t = dot(sub(p, w.a), unit(w)); if (t >= -0.5 && t <= len(w) + 0.5) return id; }
    return Object.keys(m.walls).find((x) => near(p, m.walls[x].a, m.walls[x].b).d < 1) ?? (w ? id : null);
  };
  for (const [id, o] of Object.entries(m.openings)) {
    const old = was.openings[id];
    if (!old || m.walls[o.wall] === old.w) continue;
    const wall = find(o.wall, old.p);
    if (!wall || m.walls[wall].kind === 'open') { delete m.openings[id]; notes.push(`${o.kind} ${id} was on a wall that is gone, so it was removed`); continue; }
    const w = m.walls[wall];
    const l = len(w);
    if (l < o.width) throw bad(`${o.kind} ${id} is ${o.width} cm wide and ${wall} would be only ${r1(l)} cm long. Move or remove it first`);
    // 벽의 방향이 뒤집혔으면 여는 쪽과 경첩도 뒤집는다
    let next: Opening = { ...o, wall };
    if (dot(unit(w), old.u) < 0) { const { side, hinge, ...rest } = next; next = { ...rest, ...(side ? { side: side === 1 ? -1 : 1 } : {}), ...(o.kind === 'door' && hinge !== 'end' ? { hinge: 'end' as const } : {}) }; }
    // 가운데에 단 것은 벽이 길어지거나 짧아져도 가운데다. 벽이 나뉘어 남은 부분이면 있던 곳에 둔다
    const cut = Object.keys(m.walls).some((x) => x !== wall && near(middle(m.walls[x].a, m.walls[x].b), old.w.a, old.w.b).d < 0.6);
    if (o.at !== null || wall !== o.wall || cut) {
      const t = dot(sub(old.p, w.a), unit(w));
      const c = Math.max(o.width / 2, Math.min(l - o.width / 2, t));
      if (Math.abs(c - t) > 0.5) notes.push(`${o.kind} ${id} moved ${r1(Math.abs(c - t))} cm to stay on ${wall}`);
      next.at = r1(c);
    }
    if (next.wall !== o.wall || next.at !== o.at || next.side !== o.side || next.hinge !== o.hinge) m.openings[id] = next;
  }
  const held = Object.keys(was.items).filter((id) => m.items[id]);
  if (!held.length) return;
  const r = reader(m);
  for (const id of held) {
    const s = was.items[id];
    const i = m.items[id];
    const wall = i.wall ? find(i.wall, s.p) : null;
    if (!wall || m.walls[wall].kind === 'open') { const { wall: _, ...rest } = i; m.items[id] = rest; continue; }
    const w = m.walls[wall];
    let u = unit(w);
    if (dot(u, s.u) < 0) u = [-u[0], -u[1]];
    const t = dot(sub([i.x, i.y], w.a), u);
    const g = s.side * (s.gap + r.thick(wall) / 2);
    const [x, y] = [r1(w.a[0] + u[0] * t - u[1] * g), r1(w.a[1] + u[1] * t + u[0] * g)];
    if (x !== i.x || y !== i.y || wall !== i.wall) m.items[id] = { ...i, x, y, wall };
  }
}

// --- 모양이 깨졌는지 ---

const label = (m: Plan, id: string) => `${id} ${m.rooms[id].name}`;
/** 모양이 깨졌으면 그 이유, 아니면 빈 글. from 을 주면 그때와 달라진 벽과 방만 본다(from 은 온전한 층이다). */
export function broken(m: Plan, from?: Plan): string {
  const walls = Object.entries(m.walls);
  const changed = new Set(walls.filter(([id, w]) => from?.walls[id] !== w).map(([id]) => id));
  const polys = new Map<string, { pts: Pt[]; box: Box; fresh: boolean }>();
  for (const id in m.rooms) {
    const r = m.rooms[id];
    const fresh = from?.rooms[id] !== r || r.walls.some((w) => changed.has(w));
    const pts = loop(m, r);
    if (!pts) return `room ${label(m, id)} would not be closed`;
    if (fresh && Math.abs(area(pts)) < SMALLEST) return `room ${label(m, id)} would be too small`;
    polys.set(id, { pts, box: boxOf(pts), fresh });
  }
  const boxes = walls.map(([id, w]) => ({ id, w, box: wallBox(w), changed: changed.has(id) }));
  for (let i = 0; i < boxes.length; i += 1) {
    const x = boxes[i];
    for (let j = i + 1; j < boxes.length; j += 1) {
      const y = boxes[j];
      if ((x.changed || y.changed) && !apart(x.box, y.box) && crosses(x.w.a, x.w.b, y.w.a, y.w.b)) return `walls ${x.id} and ${y.id} would cross`;
    }
  }
  // 가로지르는 벽이 없으므로, 방이 겹치면 한 방의 벽이 다른 방 안에 들어 있거나 두 방의 둘레가 같다
  const owners = roomsByWall(m);
  for (const x of boxes) {
    if (x.w.free) continue;
    const c = middle(x.w.a, x.w.b);
    for (const [id, p] of polys) {
      if ((!x.changed && !p.fresh) || !inBox(c, p.box) || m.rooms[id].walls.includes(x.id) || !inside(c, p.pts)) continue;
      const other = (owners.get(x.id) ?? []).find((o) => o !== id);
      if (other && !p.pts.some((a, i) => near(c, a, p.pts[(i + 1) % p.pts.length]).d < 0.6)) return `rooms ${label(m, id)} and ${label(m, other)} would overlap`;
    }
  }
  const round_ = new Map<string, string>();
  for (const [id, p] of polys) {
    const k = [...m.rooms[id].walls].sort().join();
    const twin = round_.get(k);
    if (twin && (p.fresh || polys.get(twin)!.fresh)) return `rooms ${label(m, twin)} and ${label(m, id)} would overlap`;
    round_.set(k, id);
  }
  return '';
}

// --- 벽 옮기기 ---

/** 지나친 이동. 얼마까지 되는지 찾는 데 쓰고 밖으로 나가지 않는다 */
class TooFar extends Error {}

/** 한 줄의 벽 ids 를 n 쪽으로 by 만큼 옮긴다. 이어진 벽은 길이가 바뀌고, 기울어진 벽이면 그 벽을 따라 미끄러진다. */
function shift(m: Plan, ids: string[], by: number, n: Pt, mint: Mint): void {
  const line = new Set(ids);
  const ends = new Map<string, Pt>();
  for (const id of ids) for (const c of [m.walls[id].a, m.walls[id].b]) ends.set(keyOf(c), c);
  const lead = new Map<string, Pt>();
  for (const id in m.walls) {
    if (line.has(id)) continue;
    const w = m.walls[id];
    for (const p of [w.a, w.b]) {
      const k = keyOf(p);
      if (!ends.has(k)) continue;
      const u = unit(w);
      const old = lead.get(k);
      if (!old || Math.abs(dot(u, n)) > Math.abs(dot(old, n))) lead.set(k, u);
    }
  }
  const to = new Map<string, Pt>();
  for (const [k, c] of ends) {
    const u = lead.get(k);
    const f = u ? dot(u, n) : 0;
    to.set(k, round(u && Math.abs(f) > 0.15 ? [c[0] + (u[0] * by) / f, c[1] + (u[1] * by) / f] : [c[0] + n[0] * by, c[1] + n[1] * by]));
  }
  for (const id in m.walls) {
    const w = m.walls[id];
    const [a, b] = [to.get(keyOf(w.a)), to.get(keyOf(w.b))];
    if (!a && !b) continue;
    const next = { ...w, a: a ?? w.a, b: b ?? w.b };
    if (len(next) > 0.1 && dot(unit(next), unit(w)) < 0.5) throw new TooFar('it would pass another wall');
    m.walls[id] = next;
  }
  tidy(m, mint);
}

/** 벽 하나만 옮기고 양 끝에 꺾인 벽을 만든다 */
function jog(m: Plan, id: string, by: number, n: Pt, mint: Mint): void {
  const w = m.walls[id];
  const go = (p: Pt): Pt => round([p[0] + n[0] * by, p[1] + n[1] * by]);
  const owners = roomsByWall(m).get(id) ?? [];
  if (!owners.length) { m.walls[id] = { ...w, a: go(w.a), b: go(w.b) }; return; }
  const shapes = owners.map((rid) => {
    const p = loop(m, m.rooms[rid])!;
    const i = m.rooms[rid].walls.indexOf(id);
    return clean([...p.slice(0, i + 1), go(p[i]), go(p[(i + 1) % p.length]), ...p.slice(i + 1)]);
  });
  const had = new Set(Object.keys(m.walls));
  const loops = shapes.map((s) => lay(m, s, mint, { kind: w.kind }));
  owners.forEach((rid, i) => { m.rooms[rid] = withWalls(m.rooms[rid], loops[i]); });
  // 옮긴 벽이 원래 id 를 갖는다
  const [a, b] = [go(w.a), go(w.b)];
  const fresh = Object.keys(m.walls).find((x) => !had.has(x) && near(m.walls[x].a, a, b).d < 1 && near(m.walls[x].b, a, b).d < 1);
  if (fresh && !loops.some((l) => l.includes(id))) {
    const f = m.walls[fresh];
    const turned = dot(unit(f), unit(w)) < 0;
    m.walls[id] = { ...w, a: turned ? f.b : f.a, b: turned ? f.a : f.b };
    delete m.walls[fresh];
    for (const rid of owners) m.rooms[rid] = withWalls(m.rooms[rid], m.rooms[rid].walls.map((x) => (x === fresh ? id : x)));
  }
  tidy(m, mint);
}

function tryMove(m: Plan, id: string, by: number, n: Pt, only: boolean, was: Before, line: string[], mint: Mint): { m: Plan; notes: string[] } {
  const c = copyPlan(m);
  const notes: string[] = [];
  try {
    if (only) jog(c, id, by, n, mint); else shift(c, line, by, n, mint);
    const why = broken(c, m);
    if (why) throw new TooFar(why);
    settle(c, was, notes);
  } catch (e) {
    if (e instanceof Reject) throw new TooFar(e.message);
    throw e;
  }
  const lost = Object.keys(m.openings).find((x) => !c.openings[x]);
  if (lost) throw new TooFar(`${m.openings[lost].kind} ${lost} would have no wall left. Move or remove it first`);
  return { m: c, notes };
}

/** 벽을 toward 쪽으로 by cm 옮긴 층을 준다. only 면 그 벽만, 아니면 한 줄로 이어진 벽 전체다. 안 되면 얼마까지 되는지 적어 거절한다. */
export function moveWall(m: Plan, id: string, toward: Side, by: number, only: boolean, mint: Mint): { m: Plan; notes: string[] } {
  const w = m.walls[id];
  const d = SIDES[toward];
  let n = normal(w);
  if (dot(n, d) < 0) n = [-n[0], -n[1]];
  if (dot(n, d) < 0.3) throw bad(`${id} runs ${lies(w) ? 'west to east, so move it north or south' : 'north to south, so move it west or east'}`);
  const was = remember(m);
  const line = only ? [id] : run(m, id);
  const at = (v: number): string => { try { tryMove(m, id, v, n, only, was, line, mint); return ''; } catch (e) { if (e instanceof TooFar) return e.message; throw e; } };
  let why: string;
  try { return tryMove(m, id, by, n, only, was, line, mint); } catch (e) { if (!(e instanceof TooFar)) throw e; why = e.message; }
  // 중간에 막히는 구간이 있을 수 있어 0 에서부터 차례로 올라가 처음 막히는 곳을 찾는다. 반씩 나눠 찾으면 그 구간을 건너뛴다
  let [lo, hi] = [0, by];
  const step = Math.max(10, by / 24);
  for (let v = step; v < by; v += step) { const t = at(v); if (t) { hi = v; why = t; break; } lo = v; }
  while (hi - lo > 0.4) { const v = (lo + hi) / 2; const t = at(v); if (t) { hi = v; why = t; } else lo = v; }
  let most = Math.floor((lo + 0.5) / 5) * 5;
  if (most > lo && at(most)) most -= 5;
  throw bad(`${id} cannot move ${by} cm ${toward}. ${most > 0 ? `It can move ${most} cm before it is blocked` : 'It cannot move that way at all'}. Past that: ${why}`);
}

// --- 방 더하기와 합치기 ---

/** 방을 더한다. 있는 방 안에 들어가면 그 방에서 떼어 내고, 있던 방이 원래 id 를 갖는다. */
export function addRoom(m: Plan, name: string, pts: Pt[], mint: Mint): { id: string; notes: string[] } {
  const notes: string[] = [];
  const mid = core(pts);
  let host: string | undefined;
  let hostPts: Pt[] = [];
  for (const id in m.rooms) {
    const p = loop(m, m.rooms[id]);
    if (p && inBox(mid, boxOf(p)) && inside(mid, p)) { host = id; hostPts = p; break; }
  }
  const walls = lay(m, pts, mint);
  if (walls.length < 3) throw bad(`${name}: the points do not make a room`);
  const id = mint('r');
  m.rooms[id] = { name, walls };
  if (host) {
    const rest = faces(m).filter((f) => { const c = core(f.pts); return inside(c, hostPts) && !inside(c, pts); });
    if (rest.length !== 1) throw bad(rest.length ? `${name} would cut ${label(m, host)} into ${rest.length} parts. Add each part as a room of its own` : `${name} covers all of ${label(m, host)}. Use room.set to give ${host} a new name`);
    if (inside(mid, rest[0].pts)) throw bad(`${name} would stand in the middle of ${label(m, host)} without touching a wall. Let it touch a wall of ${host}`);
    m.rooms[host] = withWalls(m.rooms[host], rest[0].walls);
    notes.push(`cut out of ${label(m, host)}`);
  }
  return { id, notes };
}

/** 방 b 를 a 에 합친다. 둘 사이의 벽이 없어지고 a 의 id 와 이름이 남는다. */
export function mergeRooms(m: Plan, a: string, b: string): void {
  const shared = m.rooms[a].walls.filter((w) => m.rooms[b].walls.includes(w));
  if (!shared.length) throw bad(`${label(m, a)} and ${label(m, b)} do not share a wall`);
  const mid = core(loop(m, m.rooms[a])!);
  for (const w of shared) delete m.walls[w];
  delete m.rooms[b];
  const f = faces(m).find((x) => inside(mid, x.pts));
  if (!f) throw bad(`${a} and ${b} cannot be joined into one room`);
  m.rooms[a] = withWalls(m.rooms[a], f.walls);
}

/** 방의 모양이 되는 점 목록인가. 자기 자신을 가로지르면 안 된다 */
export function simple(pts: Pt[]): boolean {
  for (let i = 0; i < pts.length; i += 1) for (let j = i + 2; j < pts.length; j += 1) if (!(i === 0 && j === pts.length - 1) && crosses(pts[i], pts[(i + 1) % pts.length], pts[j], pts[(j + 1) % pts.length])) return false;
  return Math.abs(area(pts)) >= SMALLEST;
}
