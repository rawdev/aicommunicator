// 점과 선분의 계산. 길이는 cm, x 는 동쪽, y 는 남쪽이다. 방이나 벽은 모른다. 화면과 논리가 함께 쓴다.
export type Pt = [number, number];
export interface Box { x0: number; y0: number; x1: number; y1: number }

export const r1 = (v: number) => Math.round(v * 10) / 10;
export const round = (p: Pt): Pt => [r1(p[0]), r1(p[1])];
/** 같은 점인가. 좌표는 0.1cm 까지 적으므로 그보다 가까우면 같다. */
export const same = (p: Pt, q: Pt) => Math.abs(p[0] - q[0]) < 0.06 && Math.abs(p[1] - q[1]) < 0.06;
/** 점의 열쇠. 같은 점이면 같은 값이다(0.1cm 로 적은 좌표에서). */
export const keyOf = (p: Pt) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)}`;
export const sub = (p: Pt, q: Pt): Pt => [p[0] - q[0], p[1] - q[1]];
export const dot = (p: Pt, q: Pt) => p[0] * q[0] + p[1] * q[1];
export const cross = (p: Pt, q: Pt) => p[0] * q[1] - p[1] * q[0];
export const dist = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);
export const middle = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
export const showPt = (p: Pt) => `(${r1(p[0])}, ${r1(p[1])})`;

/** 점에서 선분 ab 까지. d 는 거리, t 는 a 부터의 길이, q 는 가장 가까운 점 */
export function near(p: Pt, a: Pt, b: Pt): { d: number; t: number; q: Pt } {
  const e = sub(b, a);
  const l2 = dot(e, e) || 1;
  const k = Math.max(0, Math.min(1, dot(sub(p, a), e) / l2));
  const q: Pt = [a[0] + e[0] * k, a[1] + e[1] * k];
  return { d: dist(p, q), t: k * Math.sqrt(l2), q };
}

/** 부호가 있는 넓이. 화면 좌표(y 가 아래)에서 시계 방향이면 양수다. */
export function area(pts: Pt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i += 1) s += cross(pts[i], pts[(i + 1) % pts.length]);
  return s / 2;
}

export function inside(p: Pt, pts: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [a, b] = [pts[i], pts[j]];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

export function boxOf(pts: Pt[]): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, x1, y1 };
}
export const apart = (a: Box, b: Box) => a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0;
export const inBox = (p: Pt, b: Box) => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1;
export const grow = (b: Box, v: number): Box => ({ x0: b.x0 - v, y0: b.y0 - v, x1: b.x1 + v, y1: b.y1 + v });

/** 두 선분이 서로를 가로지르는가. 끝이 닿은 것(0.5cm 안)은 가로지른 것이 아니다. */
export function crosses(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) return false;
  if (Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
  const side = (p: Pt, q: Pt, r: Pt) => {
    const v = cross(sub(q, p), sub(r, p));
    const e = 0.5 * dist(p, q);
    return v > e ? 1 : v < -e ? -1 : 0;
  };
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** 볼록한 두 모양이 겹친 깊이. 겹치지 않으면 0 */
export function overlap(p: Pt[], q: Pt[]): number {
  let least = Infinity;
  for (const s of [p, q]) {
    for (let i = 0; i < s.length; i += 1) {
      const [a, b] = [s[i], s[(i + 1) % s.length]];
      const l = dist(a, b);
      if (l < 0.01) continue;
      const n: Pt = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      let [p0, p1, q0, q1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const x of p) { const v = dot(x, n); if (v < p0) p0 = v; if (v > p1) p1 = v; }
      for (const x of q) { const v = dot(x, n); if (v < q0) q0 = v; if (v > q1) q1 = v; }
      const deep = Math.min(p1, q1) - Math.max(p0, q0);
      if (deep <= 0) return 0;
      if (deep < least) least = deep;
    }
  }
  return least;
}

/** 한 방향으로만 꺾이는 모양인가 */
function convex(pts: Pt[]): boolean {
  let s = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [a, b, c] = [pts[i], pts[(i + 1) % pts.length], pts[(i + 2) % pts.length]];
    const v = cross(sub(b, a), sub(c, b));
    if (Math.abs(v) < 0.01) continue;
    if (s && Math.sign(v) !== s) return false;
    s = Math.sign(v);
  }
  return true;
}

/** 모양의 안쪽 점 하나. 볼록하면 가운데이고, 아니면 변에서 먼 곳을 찾는다. */
export function core(pts: Pt[]): Pt {
  if (convex(pts)) {
    const s = pts.reduce<Pt>((n, p) => [n[0] + p[0], n[1] + p[1]], [0, 0]);
    return [s[0] / pts.length, s[1] / pts.length];
  }
  const b = boxOf(pts);
  const step = Math.max(b.x1 - b.x0, b.y1 - b.y0) / 14;
  let best = -1;
  let at = pts[0];
  for (let x = b.x0 + step / 2; x < b.x1; x += step) {
    for (let y = b.y0 + step / 2; y < b.y1; y += step) {
      if (!inside([x, y], pts)) continue;
      let d = Infinity;
      for (let i = 0; i < pts.length; i += 1) d = Math.min(d, near([x, y], pts[i], pts[(i + 1) % pts.length]).d);
      if (d > best) { best = d; at = [x, y]; }
    }
  }
  return at;
}

/** 겹친 점과 한 줄 위의 점을 뺀다 */
export function clean(pts: Pt[]): Pt[] {
  let p = pts;
  for (let i = 0; i < p.length;) {
    const [a, b, c] = [p[(i + p.length - 1) % p.length], p[i], p[(i + 1) % p.length]];
    if (p.length > 3 && (same(a, b) || Math.abs(cross(sub(b, a), sub(c, b))) < 0.01 * dist(a, b) * dist(b, c) + 0.001)) { p = p.filter((_, k) => k !== i); i = 0; } else i += 1;
  }
  return p;
}
