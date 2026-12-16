// 지나갈 폭. 방 하나의 바닥을 작은 칸으로 나눠, 들어오는 곳에서 다른 문과 가구까지 가는 가장 넓은 길의 가장 좁은 곳을 찾는다(draft_plugin_floorplan.md 4절).
// 칸으로는 어디가 좁은지만 찾고, 폭은 그 점에서 실제 모양으로 다시 잰다. 의자, 깔개, 화분은 막는 것으로 보지 않는다.
import { apart, boxOf, cross, crosses, dist, dot, grow, inside, near, sub, type Box, type Pt } from './geometry.ts';
import { along, len, unit, type Reader } from './plan.ts';
import { doorShape, isLoose, itemCorners, wallCorners } from './things.ts';

/** 방에서 나가는 곳: 문, 뚫린 곳, 벽이 없는 경계. to 는 건너편 방이고 null 이면 밖이다 */
export interface Way { id: string; to: string | null; c: Pt; u: Pt; n: Pt; t: number; w: number; line: boolean }
export function ways(r: Reader, room: string): Way[] {
  const { m } = r;
  const out: Way[] = [];
  for (const wid of new Set(m.rooms[room].walls)) {
    const to = r.roomsOf(wid).find((x) => x !== room) ?? null;
    const w = m.walls[wid];
    if (w.kind === 'open') { const u = unit(w); out.push({ id: wid, to, c: along(w, len(w) / 2), u, n: [-u[1], u[0]], t: 0, w: len(w), line: true }); continue; }
    for (const id of r.openingsOn(wid)) if (m.openings[id].kind !== 'window') { const d = doorShape(r, id); out.push({ id, to, c: d.c, u: d.u, n: d.n, t: d.t, w: d.w, line: false }); }
  }
  return out;
}

/** 가장 좁은 곳. width 가 Infinity 면 기준보다 넓다. between 은 그 양쪽의 가구나 벽 */
export interface Tight { width: number; at: Pt; between: string[] }
interface Edge { a: Pt; b: Pt; id: string | null }
/** 문 밖으로 열어 두는 거리(cm) */
const OUT = 60;

/** 이 계산에 쓸 수 있는 일의 양. 칸 하나가 1 이다. 격리 실행기는 호출마다 시간 한도(10초)가 있어 논리는 한도를 주고, 화면은 주지 않는다 */
export interface Budget { left: number }

/** 방을 나눈 칸. free 는 비었으면 1 */
class Grid {
  readonly g: number; readonly x0: number; readonly y0: number; readonly W: number; readonly H: number; readonly free: Uint8Array;
  constructor(b: Box, g: number) {
    this.g = g;
    this.x0 = b.x0;
    this.y0 = b.y0;
    this.W = Math.ceil((b.x1 - b.x0) / g);
    this.H = Math.ceil((b.y1 - b.y0) / g);
    this.free = new Uint8Array(this.W * this.H);
  }
  at(p: Pt): number {
    const [i, j] = [Math.floor((p[0] - this.x0) / this.g), Math.floor((p[1] - this.y0) / this.g)];
    return i < 0 || j < 0 || i >= this.W || j >= this.H ? -1 : j * this.W + i;
  }
  point(k: number): Pt { return [this.x0 + ((k % this.W) + 0.5) * this.g, this.y0 + (Math.floor(k / this.W) + 0.5) * this.g]; }
  /** 모양 안의 칸을 v 로 채운다 */
  fill(q: Pt[], v: 0 | 1): void {
    const { g, x0, y0, W, H } = this;
    const b = boxOf(q);
    const last = Math.min(H - 1, Math.ceil((b.y1 - y0) / g));
    for (let j = Math.max(0, Math.floor((b.y0 - y0) / g)); j <= last; j += 1) {
      const y = y0 + (j + 0.5) * g;
      const xs: number[] = [];
      for (let i = 0; i < q.length; i += 1) { const [p, r] = [q[i], q[(i + 1) % q.length]]; if ((p[1] > y) !== (r[1] > y)) xs.push(p[0] + ((y - p[1]) * (r[0] - p[0])) / (r[1] - p[1])); }
      xs.sort((p, r) => p - r);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const [from, to] = [Math.max(0, Math.ceil((xs[i] - x0) / g - 0.5)), Math.min(W - 1, Math.floor((xs[i + 1] - x0) / g - 0.5))];
        if (to >= from) this.free.fill(v, j * W + from, j * W + to + 1);
      }
    }
  }
  /** 칸마다 막힌 곳까지의 거리(칸 수) */
  clearance(): Float32Array {
    const { W, H, free } = this;
    const D = new Float32Array(W * H);
    for (let k = 0; k < D.length; k += 1) D[k] = free[k] ? 1e6 : 0;
    const sweep = (from: number, to: number, step: number) => {
      const [side, up, left, right] = [-step, -step * W, -step * W - 1, -step * W + 1];
      for (let j = from; j !== to; j += step) {
        const end = step > 0 ? j * W + W - 1 : j * W;
        for (let k = step > 0 ? j * W + 1 : j * W + W - 2; k !== end; k += step) {
          let v = D[k];
          if (!v) continue;
          let o = D[k + side] + 1; if (o < v) v = o;
          o = D[k + up] + 1; if (o < v) v = o;
          o = D[k + left] + 1.414; if (o < v) v = o;
          o = D[k + right] + 1.414; if (o < v) v = o;
          D[k] = v;
        }
      }
    };
    sweep(1, H, 1);
    sweep(H - 2, -1, -1);
    return D;
  }
}

export interface Walk {
  /** 이 방의 가구 가운데 길을 막는 것과 그 네 귀 */
  here: { id: string; q: Pt[] }[];
  /** 들어오는 곳이 가구로 막혔는가 */
  shut: boolean;
  /** 점까지의 길, 갈 수 없으면 null */
  to(p: Pt): Tight | null;
  /** 가구의 곁까지 가는 길, 갈 수 없으면 null */
  beside(q: Pt[]): Tight | null;
}

/** 방의 변 a b 에서 문과 뚫린 곳을 뺀 나머지 */
function solid(a: Pt, b: Pt, gaps: Way[]): Edge[] {
  const l = dist(a, b);
  if (l < 0.5) return [];
  const u: Pt = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const at = (t: number): Pt => [a[0] + u[0] * t, a[1] + u[1] * t];
  const cuts = gaps.filter((d) => Math.abs(cross(u, d.u)) < 0.02 && Math.abs(cross(u, sub(d.c, a))) < d.t + 2).map((d) => { const t = dot(sub(d.c, a), u); return [t - d.w / 2, t + d.w / 2]; }).sort((x, y) => x[0] - y[0]);
  const out: Edge[] = [];
  let from = 0;
  for (const [x, y] of [...cuts, [l, l]]) { if (Math.min(x, l) - from > 0.5) out.push({ a: at(from), b: at(Math.min(x, l)), id: null }); from = Math.max(from, y); }
  return out;
}
/** 두 선분 사이의 거리 */
const apartBy = (x: Edge, y: Edge) => (crosses(x.a, x.b, y.a, y.b) ? 0 : Math.min(near(x.a, y.a, y.b).d, near(x.b, y.a, y.b).d, near(y.a, x.a, x.b).d, near(y.b, x.a, x.b).d));

/** 방 room 에 from 으로 들어와 다닐 수 있는 길. 남은 일의 양이 모자라면 null 이고, 쓴 만큼 budget 에서 뺀다 */
export function walk(r: Reader, room: string, gaps: Way[], from: Pt, budget: Budget): Walk | null {
  const { m } = r;
  const pts = r.net(room);
  const b = r.netBox(room);
  // 폭은 실제 모양으로 다시 재므로 큰 방은 칸을 크게 해도 된다
  const g = (b.x1 - b.x0) * (b.y1 - b.y0) > 60_000 ? 10 : 5;
  // 문 밖으로 낸 곳이 칸의 끝줄에 닿지 않아야 한다. 닿으면 다음 줄의 처음 칸과 이어진 것으로 보인다
  const room_ = grow(b, OUT + 2 * g + 2 * Math.max(0, ...gaps.map((d) => d.t)));
  const cells = ((room_.x1 - room_.x0) / g) * ((room_.y1 - room_.y0) / g);
  if (cells > budget.left) return null;
  budget.left -= cells;
  const grid = new Grid(room_, g);
  grid.fill(pts, 1);
  const at = (d: Way, a: number, c: number): Pt => [d.c[0] + d.u[0] * a + d.n[0] * c, d.c[1] + d.u[1] * a + d.n[1] * c];
  for (const d of gaps) {
    const h = d.w / 2;
    const s = inside(at(d, 0, d.t + 5), pts) ? 1 : -1;
    grid.fill([at(d, -h, -s * (d.t + OUT)), at(d, h, -s * (d.t + OUT)), at(d, h, s * (d.t + g)), at(d, -h, s * (d.t + g))], 1);
  }
  const edges: Edge[] = pts.flatMap((p, i) => solid(p, pts[(i + 1) % pts.length], gaps));
  const here: Walk['here'] = [];
  const near_ = grow(b, 5);
  const block = (id: string, q: Pt[]) => {
    if (apart(boxOf(q), near_)) return false;
    grid.fill(q, 0);
    for (let k = 0; k < 4; k += 1) edges.push({ a: q[k], b: q[(k + 1) % 4], id });
    return true;
  };
  for (const id in m.items) { const i = m.items[id]; if (isLoose(i)) continue; const q = itemCorners(i); if (block(id, q) && inside([i.x, i.y], pts)) here.push({ id, q }); }
  for (const id in m.walls) if (m.walls[id].free && m.walls[id].kind !== 'open') block(id, wallCorners(r, id));
  for (const d of gaps) for (const k of [-1, 1]) edges.push({ a: at(d, (k * d.w) / 2, -d.t), b: at(d, (k * d.w) / 2, d.t), id: null });

  // 넓은 곳부터 나아간다. best 는 그 칸까지 가는 길의 폭(칸 수), tight 는 그 길의 가장 좁은 칸
  const { W, H, free } = grid;
  const D = grid.clearance();
  const most = Math.ceil(240 / g);
  const queue: number[][] = Array.from({ length: most }, () => []);
  const best = new Int16Array(W * H).fill(-1);
  const tight = new Int32Array(W * H).fill(-1);
  const start = grid.at(from);
  const shut = start < 0 || !free[start];
  if (!shut) { best[start] = most - 1; queue[most - 1].push(start); }
  const steps = [1, -1, W, -W];
  for (let q = most - 1; q > 0; q -= 1) {
    const line = queue[q];
    for (let n = 0; n < line.length; n += 1) {
      const k = line[n];
      if (best[k] !== q) continue;
      for (const s of steps) {
        const o = k + s;
        if (!free[o] || best[o] >= q) continue;
        const l = Math.round(D[o] * 2);
        const v = l < q ? l : q;
        if (v < 1 || best[o] >= v) continue;
        tight[o] = v < q ? o : tight[k];
        best[o] = v;
        queue[v].push(o);
      }
    }
  }

  /** 점 p 의 양쪽에서 가장 가까운 두 변 사이의 거리. clear 는 칸으로 구한 p 의 여유(cm)다 */
  const measure = (p: Pt, clear: number): { width: number; between: string[] } => {
    budget.left -= edges.length * 0.7;
    const close = edges.map((e) => ({ e, ...near(p, e.a, e.b) }));
    const least = (list: typeof close) => list.reduce<(typeof close)[number] | null>((m_, x) => (!m_ || x.d < m_.d ? x : m_), null);
    const x = least(close);
    const y = x && least(close.filter((c) => (c.e.id === null || c.e.id !== x.e.id) && dot(sub(c.q, p), sub(x.q, p)) < -0.5 * c.d * x.d));
    if (!x || !y) return { width: Math.round(clear * 2), between: [] };
    // 두 변이 다른 곳에서 더 가까우면(이 길이 지나지 않는 곳이다) p 에서 잰 것을 쓴다
    const between = [x.e.id, y.e.id].filter((i): i is string => i !== null);
    const d = apartBy(x.e, y.e);
    return { width: Math.round(Math.abs(d - clear * 2) <= 3 * g ? d : x.d + y.d), between };
  };
  // 좁은 곳 하나를 지나 여러 가구로 가므로 잰 것을 기억한다
  const measured = new Map<number, Tight>();
  const answer = (k: number): Tight | null => {
    if (k < 0 || best[k] < 1) return null;
    if (tight[k] < 0 || (best[k] - 2) * g > m.floor.passage) return { width: Infinity, at: from, between: [] };
    let t = measured.get(tight[k]);
    if (!t) { const p = grid.point(tight[k]); t = { ...measure(p, (D[tight[k]] - 0.5) * g), at: p }; measured.set(tight[k], t); }
    return t;
  };
  return {
    here, shut,
    to: (p) => answer(grid.at(p)),
    beside(q) {
      const c = grow(boxOf(q), 60);
      budget.left -= ((c.x1 - c.x0) / g) * ((c.y1 - c.y0) / g);
      let k = -1;
      for (let y = c.y0 + g / 2; y <= c.y1; y += g) {
        for (let x = c.x0 + g / 2; x <= c.x1; x += g) {
          const o = grid.at([x, y]);
          if (o < 0 || best[o] < 1 || (k >= 0 && best[o] <= best[k])) continue;
          let d = Infinity;
          for (let i = 0; i < 4; i += 1) d = Math.min(d, near([x, y], q[i], q[(i + 1) % 4]).d);
          if (d <= (best[o] * g) / 2 + g) k = o;
        }
      }
      return answer(k);
    },
  };
}
