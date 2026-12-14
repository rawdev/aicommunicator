// 평면의 그림(SVG). 사람의 화면과 AI 의 그림과 저장한 파일이 같은 글을 쓴다. 단위는 cm 그대로다.
// 이름은 esc 를 거쳐 글자로만 들어간다. 나머지 값은 숫자와 정해진 글뿐이라 화면에 innerHTML 로 넣어도 안전하다.
import { apart, area, boxOf, dist, inside, overlap, same, type Box, type Pt } from './geometry.ts';
import { bounds, reader, unit, type Item, type Plan, type Reader, type Room } from './plan.ts';
import { doorShape, itemCorners, lookOf, steps, swing } from './things.ts';

const f = (v: number) => String(Math.round(v * 10) / 10);
const xy = (p: Pt) => `${f(p[0])} ${f(p[1])}`;
export const pathOf = (pts: Pt[]) => `${pts.map((p, i) => `${i ? 'L' : 'M'}${xy(p)}`).join('')}Z`;
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// --- 단위 ---

export type Units = 'm2' | 'pyeong' | 'ft';
export const UNITS: Units[] = ['m2', 'pyeong', 'ft'];
export const m2 = (cm2: number) => cm2 / 10_000;
/** 넓이. 평은 m² 와 함께, 피트면 ft² 로 적는다 */
export function areaText(cm2: number, units: Units): string {
  const v = m2(cm2);
  if (units === 'pyeong') return `${v.toFixed(1)} m² (${(v / 3.305785).toFixed(1)} py)`;
  return units === 'ft' ? `${Math.round(v * 10.76391)} ft²` : `${v.toFixed(1)} m²`;
}
export function lengthText(cm: number, units: Units): string {
  if (units !== 'ft') return (cm / 100).toFixed(2);
  const inches = Math.round(cm / 2.54);
  return `${Math.floor(inches / 12)}' ${inches % 12}"`;
}

// --- 방의 색과 이름 ---

const TONES: [RegExp, string][] = [
  [/bath|toilet|\bwc\b|shower|laundry|utility|restroom|욕실|화장실|세탁|다용도/, '#e3eef2'],
  [/bed|guest|kids|nursery|침실|아이|안방/, '#f1ebe0'],
  [/hall|corridor|entry|landing|lobby|stair|복도|현관|계단|로비/, '#f3f2ee'],
  [/balcony|terrace|garden|porch|deck|베란다|발코니|테라스|마당/, '#e4ebdc'],
  [/office|study|meeting|work|사무|서재|회의|작업/, '#e9ede4'],
];
export const tone = (r: Room) => r.color ?? TONES.find(([re]) => re.test(`${r.use ?? ''} ${r.name}`.toLowerCase()))?.[1] ?? '#f6f1e6';

/** 이름에 견준 넓이 글의 크기 */
const UNDER = 0.72;
/** 글의 폭(글자 크기를 1 로 볼 때). 한글과 한자는 넓다 */
const wide = (s: string) => [...s].reduce((n, c) => n + (c.codePointAt(0)! > 0x2e7f ? 1 : 0.57), 0);
/** 큰 평면은 글과 선을 크게 적는다 */
export const scaleOf = (b: Box) => Math.max(1, Math.min(2.6, Math.max(b.x1 - b.x0, b.y1 - b.y0) / 1100));

export interface Label { x: number; y: number; size: number; name: string; turn: boolean }
/** 방의 이름과 넓이를 적을 곳. 가구, 문이 열리는 자국, 느낌표를 피하고, 자리가 없으면 글자를 줄인다. 좁고 긴 방은 세워서도 적는다 */
export function labelAt(r: Reader, id: string, avoid: Pt[][], under: string, k = 1): Label {
  const pts = r.net(id);
  const b = r.netBox(id);
  const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
  const full = r.m.rooms[id].name;
  const close = avoid.map((q) => ({ q, c: boxOf(q) })).filter(({ c }) => !apart(c, b));
  const mid: Pt = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  // 꼭 맞는 네모 방이면 둘레만 보면 된다
  const square = Math.abs(Math.abs(area(pts)) - w * h) < 1;
  // 글을 둘 만한 점들. 가운데에서 가까운 것부터 본다
  const step = Math.max(8, w / 18, h / 18);
  const spots: { x: number; y: number; far: number }[] = [];
  for (let x = mid[0] - Math.floor(w / 2 / step) * step; x < b.x1; x += step) for (let y = mid[1] - Math.floor(h / 2 / step) * step; y < b.y1; y += step) spots.push({ x, y, far: Math.hypot(x - mid[0], y - mid[1]) * 0.35 });
  spots.sort((p, q) => p.far - q.far);
  let best: (Label & { bad: number }) | null = null;
  for (const turn of h > w * 1.6 ? [false, true] : [false]) {
    const span = turn ? h : w;
    const most = Math.min(24 * k, (span * 0.92) / Math.max(wide(full), wide(under) * UNDER), (turn ? w : h) / 2.6);
    const least = Math.min(9 * k, most);
    for (const part of [1, 0.82, 0.66, 0.52, 0.42]) {
      const size = Math.max(least, most * part);
      const [lw, lh] = [(Math.max(wide(full), wide(under) * UNDER) * size) / 2 + size * 0.15, size * 1.05];
      const [hw, hh] = turn ? [lh, lw] : [lw, lh];
      const found = place(hw, hh);
      if (!best || found.bad < best.bad - 1 || (found.bad <= best.bad && size > best.size)) best = { x: found.x, y: found.y, size, name: full, turn, bad: found.bad };
      if (found.bad === 0 || size === least) break;
    }
    if (best?.bad === 0 && best.size >= 14 * k) break;
  }
  const { bad: _, ...label } = best!;
  // 그래도 방보다 길면 줄여 적는다. 온전한 이름은 고르면 위에 나온다
  const room = (label.turn ? h : w) * 0.94;
  if (wide(full) * label.size > room) { label.size = Math.max(label.size, 9); let t = [...full]; while (t.length > 1 && wide(`${t.join('')}…`) * label.size > room) t = t.slice(0, -1); label.name = `${t.join('')}…`; }
  return label;

  function place(hw: number, hh: number): { x: number; y: number; bad: number } {
    let out = { x: mid[0], y: mid[1], bad: Infinity };
    let low = Infinity;
    for (const { x, y, far } of spots) {
      if (far >= low) break;
      const here = { x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh };
      const box: Pt[] = [[here.x0, here.y0], [here.x1, here.y0], [here.x1, here.y1], [here.x0, here.y1]];
      let bad = (square ? here.x0 >= b.x0 && here.x1 <= b.x1 && here.y0 >= b.y0 && here.y1 <= b.y1 : box.every((p) => inside(p, pts))) ? 0 : 400;
      for (const { q, c } of close) { if (bad + far >= low) break; if (apart(c, here)) continue; const d = overlap(box, q); if (d > 0) bad += 60 + d; }
      if (bad + far < low) { low = bad + far; out = { x, y, bad }; }
    }
    return out;
  }
}

// --- 가구 ---

function furniture(i: Item): string {
  const { w, d } = i;
  const [x, y] = [-w / 2, -d / 2];
  const look = lookOf(i);
  const box = (a: number, b: number, c: number, e: number, r = 2, more = '') => `<rect x="${f(a)}" y="${f(b)}" width="${f(Math.max(0, c))}" height="${f(Math.max(0, e))}" rx="${f(r)}"${more}/>`;
  const line = (p: string, more = '') => `<path d="${p}" fill="none"${more}/>`;
  const base = box(x, y, w, d, look === 'rug' ? 0 : 3);
  switch (look) {
    case 'bed': {
      const [ph, top] = [Math.min(34, d * 0.2), Math.min(10, d * 0.06)];
      const pillows = w > 120 ? box(x + w * 0.06, y + top, w * 0.4, ph, 6) + box(x + w * 0.54, y + top, w * 0.4, ph, 6) : box(-w * 0.35, y + top, w * 0.7, ph, 6);
      return `${base}${pillows}${line(`M${f(x)} ${f(y + top + ph + 14)}H${f(x + w)}`)}`;
    }
    case 'sofa': {
      const [arm, back] = [Math.min(16, w * 0.12), Math.min(22, d * 0.28)];
      return `${base}${line(`M${f(x + arm)} ${f(y + d)}V${f(y + back)}H${f(x + w - arm)}V${f(y + d)}`)}${w > 130 ? line(`M0 ${f(y + back)}V${f(y + d)}`) : ''}`;
    }
    case 'table': return Math.abs(w - d) < 2 && /round|circle|둥근|원형/i.test(i.name) ? `<circle r="${f(w / 2)}"/>` : base;
    case 'desk': return base + line(`M${f(x + w * 0.3)} ${f(y + 8)}H${f(x + w * 0.7)}`);
    case 'chair': return box(x, y, w, d, Math.min(w, d) * 0.16) + line(`M${f(x + 3)} ${f(y + d * 0.18)}H${f(x + w - 3)}`);
    case 'toilet': return `${box(x + w * 0.08, y, w * 0.84, d * 0.28, 3)}<ellipse cx="0" cy="${f(y + d * 0.62)}" rx="${f(w * 0.42)}" ry="${f(d * 0.38)}"/>`;
    case 'sink': return `${base}<ellipse cx="0" cy="${f(d * 0.06)}" rx="${f(Math.min(w * 0.32, 26))}" ry="${f(d * 0.3)}"/><circle cy="${f(y + d * 0.12)}" r="2"/>`;
    case 'bath': return base + box(x + w * 0.05, y + d * 0.1, w * 0.9, d * 0.8, Math.min(w, d) * 0.3);
    case 'shower': return `${base}${line(`M${f(x)} ${f(y)}L${f(x + w)} ${f(y + d)}M${f(x + w)} ${f(y)}L${f(x)} ${f(y + d)}`, ' opacity=".45"')}<circle r="4"/>`;
    case 'stove': return base + [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => `<circle cx="${f(a * w * 0.22)}" cy="${f(b * d * 0.21)}" r="${f(Math.min(w, d) * 0.14)}"/>`).join('');
    case 'fridge': return base + line(`M${f(x)} ${f(y + d * 0.88)}H${f(x + w)}`);
    case 'counter': return base + line(`M${f(x)} ${f(y + d * 0.9)}H${f(x + w)}`);
    case 'wardrobe': return base + line(`M${f(x)} 0H${f(x + w)}`, ' stroke-dasharray="6 4"');
    case 'tv': return base + box(x + w * 0.1, y + d * 0.35, w * 0.8, Math.min(5, d * 0.3), 1, ' class="dark"');
    case 'plant': return `<circle r="${f(Math.min(w, d) / 2)}"/>${line(`M0 ${f(-d * 0.35)}V${f(d * 0.35)}M${f(-w * 0.35)} 0H${f(w * 0.35)}`)}`;
    case 'stairs': {
      const n = steps(d);
      const treads = Array.from({ length: n - 1 }, (_, q) => `M${f(x)} ${f(y + (d / n) * (q + 1))}H${f(x + w)}`).join('');
      // 화살표는 올라가는 쪽(가구의 뒤)을 가리킨다
      return `${base}${line(treads)}${line(`M0 ${f(d / 2 - 12)}V${f(y + 14)}M-9 ${f(y + 26)}L0 ${f(y + 13)}L9 ${f(y + 26)}`, ' class="up"')}`;
    }
    default: return base;
  }
}

// --- 치수 ---

/** 위와 왼쪽의 바깥 치수. 벽의 중심선 사이를 잰다. 칸이 둘 이상이면 전체 길이를 한 줄 더 적는다 */
function dimensions(r: Reader, units: Units, k: number): string {
  const { m } = r;
  const b = bounds(m);
  const walls = Object.values(m.walls).filter((w) => !w.free);
  const rooms = Object.keys(m.rooms);
  const covered = (p: Pt) => rooms.some((id) => { const c = r.lineBox(id); return p[0] > c.x0 && p[0] < c.x1 && p[1] > c.y0 && p[1] < c.y1 && inside(p, r.line(id)); });
  const row = (axis: 0 | 1, edge: number, values: number[], off: number) => {
    const c = edge - off;
    const tick = 4 * k;
    const at = (v: number) => (axis ? `${f(c)} ${f(v)}` : `${f(v)} ${f(c)}`);
    const ticks = values.map((v) => (axis ? `M${f(c - tick)} ${f(v + tick)}l${f(2 * tick)} ${f(-2 * tick)}` : `M${f(v - tick)} ${f(c + tick)}l${f(2 * tick)} ${f(-2 * tick)}`)).join('');
    let out = `<path d="M${at(values[0])}L${at(values[values.length - 1])}${ticks}"/>`;
    for (let i = 0; i + 1 < values.length; i += 1) {
      const gap = values[i + 1] - values[i];
      const text = esc(lengthText(gap, units));
      if (gap < wide(text) * 14 * k + 4) continue;
      const q = (values[i] + values[i + 1]) / 2;
      out += axis ? `<text transform="translate(${f(c - 5 * k)} ${f(q)}) rotate(-90)">${text}</text>` : `<text x="${f(q)}" y="${f(c - 5 * k)}">${text}</text>`;
    }
    return out;
  };
  const chain = (axis: 0 | 1) => {
    const other = (1 - axis) as 0 | 1;
    const edge = axis ? b.x0 : b.y0;
    const values: number[] = [];
    const seen: Pt[] = [];
    // 그쪽에서 보이는 벽의 끝만 적는다: 벽이 그쪽을 보고 있고, 바깥까지 사이에 방이 없다
    for (const w of walls) {
      if (Math.abs(unit(w)[axis]) > 0.02) continue;
      for (const p of [w.a, w.b]) {
        if (values.some((v) => Math.abs(v - p[axis]) < 3) || seen.some((q) => same(p, q))) continue;
        seen.push(p);
        const probe: Pt = [p[0], p[1]];
        let hidden = false;
        for (let s = 5; s < Math.abs(p[other] - edge) && !hidden; s += 25) { probe[other] = p[other] - s; hidden = covered(probe); }
        if (!hidden) values.push(p[axis]);
      }
    }
    values.sort((x, y) => x - y);
    if (values.length < 2) return '';
    return row(axis, edge, values, 34 * k) + (values.length > 2 ? row(axis, edge, [values[0], values[values.length - 1]], 60 * k) : '');
  };
  return `<g class="dim" font-size="${f(14 * k)}" stroke-width="${f(k)}">${chain(0)}${chain(1)}</g>`;
}
/** 선 a b 를 양쪽으로 t 만큼 넓힌 네모 */
function band(a: Pt, b: Pt, t: number): Pt[] { const l = dist(a, b) || 1; const n: Pt = [(-(b[1] - a[1]) / l) * t, ((b[0] - a[0]) / l) * t]; return [[a[0] + n[0], a[1] + n[1]], [b[0] + n[0], b[1] + n[1]], [b[0] - n[0], b[1] - n[1]], [a[0] - n[0], a[1] - n[1]]]; }
/** 치수가 차지하는 바깥 여백(cm) */
export const dimRoom = (k: number) => 85 * k;

// --- 한 층 ---

export const STYLE = `.plan text{font-family:system-ui,"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif;text-anchor:middle;fill:#2c3440}
.plan .wall{stroke:#39424e;stroke-linecap:square;fill:none}
.plan .wall.free{stroke-linecap:butt}
.plan .gap{fill:#fffdf9}
.plan .item{fill:#fffdf8;stroke:#7a838e;stroke-width:1.4;stroke-linejoin:round}
.plan .item .dark{fill:#4a5460}
.plan .item .up{stroke:#39424e;stroke-width:2}
.plan .rug{fill:#efe3d2;stroke:#cdb999}
.plan .leaf{fill:none;stroke:#39424e;stroke-width:2.6}
.plan .arc{fill:none;stroke:#9aa3ad;stroke-width:1}
.plan .glass{fill:#d8ebf4;stroke:#39424e;stroke-width:1.2}
.plan .line{stroke:#9aa3ad;stroke-width:1.6;stroke-dasharray:9 7;fill:none}
.plan .below{stroke:#c9ced4;stroke-width:3;fill:none;stroke-dasharray:3 6}
.plan .dim{stroke:#8a929c;fill:none}
.plan .dim text{stroke:none;fill:#68717c}
.plan .name{font-weight:600}
.plan .size{fill:#68717c}`;

export interface DrawOptions {
  units?: Units;
  /** 느낌표의 점. 글이 이것을 피한다 */
  marks?: Pt[];
  /** 아래층. 그 벽을 옅게 보인다 */
  below?: Plan | null;
  scale?: number;
}
/** 평면 하나의 그림(g 하나). 요소마다 data-room, data-wall, data-opening, data-item 에 id 가 있다 */
export function drawPlan(r: Reader, { units = 'm2', marks = [], below = null, scale = scaleOf(bounds(r.m)) }: DrawOptions = {}): string {
  const { m } = r;
  const ids = Object.keys(m.items);
  const flat = (id: string) => lookOf(m.items[id]) === 'rug';
  const out: string[] = ['<g class="plan">'];
  if (below) out.push(`<path class="below" d="${Object.values(below.walls).map((w) => `M${xy(w.a)}L${xy(w.b)}`).join('')}"/>`);
  for (const id in m.rooms) out.push(`<path data-room="${esc(id)}" d="${pathOf(r.line(id))}" fill="${esc(tone(m.rooms[id]))}"/>`);
  for (const id of [...ids.filter(flat), ...ids.filter((x) => !flat(x))]) { const i = m.items[id]; out.push(`<g data-item="${esc(id)}" class="item${flat(id) ? ' rug' : ''}" transform="translate(${f(i.x)} ${f(i.y)}) rotate(${f(i.turn)})">${furniture(i)}</g>`); }
  for (const id in m.walls) { const w = m.walls[id]; if (w.kind === 'open') out.push(`<path data-wall="${esc(id)}" class="line" d="M${xy(w.a)}L${xy(w.b)}"/>`); }
  for (const id in m.walls) { const w = m.walls[id]; if (w.kind !== 'open') out.push(`<path data-wall="${esc(id)}" class="wall${w.free ? ' free' : ''}" stroke-width="${f(r.thick(id))}" d="M${xy(w.a)}L${xy(w.b)}"/>`); }
  for (const id in m.openings) out.push(`<g data-opening="${esc(id)}">${openingPicture(r, id)}</g>`);
  const avoid: Pt[][] = [
    ...ids.filter((id) => !flat(id)).map((id) => itemCorners(m.items[id])),
    // 깔개 위에는 적어도 되지만 그 가장자리에 걸치지 않게 한다
    ...ids.filter(flat).flatMap((id) => { const q = itemCorners(m.items[id]); return q.map((p, k): Pt[] => band(p, q[(k + 1) % 4], 3)); }),
    ...Object.keys(m.openings).flatMap((id) => { const q = swing(r, id); return q ? [q] : []; }),
    ...Object.values(m.walls).filter((w) => w.free).map((w) => band(w.a, w.b, 8)),
    ...marks.map(([x, y]): Pt[] => { const s = 15 * scale; return [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s]]; }),
  ];
  for (const id in m.rooms) {
    const size = areaText(r.size(id), units);
    const l = labelAt(r, id, avoid, size, scale);
    const at = l.turn ? ` transform="translate(${f(l.x)} ${f(l.y)}) rotate(-90)"` : ` transform="translate(${f(l.x)} ${f(l.y)})"`;
    out.push(`<g data-label="${esc(id)}"${at}><text class="name" y="${f(l.size * -0.06)}" font-size="${f(l.size)}">${esc(l.name)}</text><text class="size" y="${f(l.size * 0.84)}" font-size="${f(Math.max(l.size * UNDER, Math.min(l.size, 11.5 * scale)))}">${size}</text></g>`);
  }
  if (Object.keys(m.walls).length) out.push(dimensions(r, units, scale));
  out.push('</g>');
  return out.join('');
}

function openingPicture(r: Reader, id: string): string {
  const o = r.m.openings[id];
  const d = doorShape(r, id);
  const [a, b, c, e] = d.rect;
  const half = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const [from, to] = [half(a, e), half(b, c)];
  if (o.kind === 'window') return `<path class="glass" d="${pathOf(d.rect)}"/><path class="leaf" style="stroke-width:1" d="M${xy(from)}L${xy(to)}"/>`;
  const gap = `<path class="gap" d="${pathOf(d.rect)}"/>`;
  if (o.kind === 'opening') return gap;
  if (o.slide) return `${gap}<path class="leaf" d="M${xy(from)}L${xy(half(from, to))}"/>`;
  return `${gap}<path class="arc" d="M${xy(d.open)}A${f(d.w)} ${f(d.w)} 0 0 ${d.s * d.k > 0 ? 1 : 0} ${xy(d.shut)}"/><path class="leaf" d="M${xy(d.hinge)}L${xy(d.open)}"/>`;
}

/** 느낌표. 화면은 누를 수 있게 따로 만들고, 그림에는 이것을 쓴다 */
export const markPicture = (p: Pt, k = 1) => `<circle cx="${f(p[0])}" cy="${f(p[1])}" r="${f(12 * k)}" fill="#d9480f" stroke="#fff" stroke-width="${f(2.5 * k)}"/><text x="${f(p[0])}" y="${f(p[1] + 5.5 * k)}" font-size="${f(16 * k)}" font-weight="700" fill="#fff" text-anchor="middle" font-family="Arial,sans-serif">!</text>`;

export interface PictureOptions extends DrawOptions {
  /** 이 네모만 크게 본다(방 하나). 치수 줄은 나오지 않는다 */
  region?: Box | null;
}
/** 혼자 열리는 SVG 파일 하나 */
export function picture(m: Plan, { region = null, marks = [], ...more }: PictureOptions = {}): { svg: string; width: number; height: number } {
  const r = reader(m);
  const b = region ?? bounds(m);
  const scale = region ? 1 : scaleOf(b);
  const [before, after] = region ? [25, 25] : [dimRoom(scale), 30];
  const [x, y, width, height] = [b.x0 - before, b.y0 - before, b.x1 - b.x0 + before + after, b.y1 - b.y0 + before + after];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(x)} ${f(y)} ${f(width)} ${f(height)}" width="${f(width)}" height="${f(height)}"><style>${STYLE}</style><rect x="${f(x)}" y="${f(y)}" width="${f(width)}" height="${f(height)}" fill="#ffffff"/>${drawPlan(r, { ...more, marks, scale })}${marks.map((p) => markPicture(p, scale)).join('')}</svg>`;
  return { svg, width, height };
}
