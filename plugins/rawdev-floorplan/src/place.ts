// 문과 가구를 둘 곳을 읽는다(draft_plugin_floorplan.md 6절). AI 는 벽 id 를 몰라도 "두 방 사이", "방의 북쪽", "어느 벽에 붙여서" 로 말한다.
import { cross, inside, near, r1, sub, type Pt } from './geometry.ts';
import { along, kindIn, len, lies, SIDE_NAMES, sideWalls, unit, type Item, type Opening, type Plan, type Reader, type Side } from './plan.ts';
import { forward, nameOf } from './say.ts';
import { LOOK_NAMES } from './things.ts';
import { bad, boolInput, got, LIMIT, missing, nameInput, numberInput, oneOf, some } from './values.ts';

type Input = Record<string, unknown>;

/** 방을 id 나 이름으로 찾는다. 같은 이름이 둘이면 id 로 물어본다 */
export function roomIn(m: Plan, v: unknown, what: string): string {
  if (typeof v !== 'string') throw bad(`${what} is a room id or a room name. Got: ${got(v)}`);
  if (Object.hasOwn(m.rooms, v)) return v;
  const same = Object.keys(m.rooms).filter((r) => m.rooms[r].name === v.trim());
  if (same.length === 1) return same[0];
  const rooms = some(Object.keys(m.rooms).map((r) => `${r} ${m.rooms[r].name}`), 30);
  throw missing(same.length ? `${what}: ${same.length} rooms are named ${v}. Use the id: ${same.join(', ')}` : `${what}: there is no room ${got(v)} on this floor. Rooms: ${rooms || 'none yet'}`);
}
export function wallIn(m: Plan, v: unknown, what: string): string {
  if (typeof v === 'string' && Object.hasOwn(m.walls, v)) return v;
  throw missing(`${what}: there is no wall ${got(v)} on this floor. read_concept gives the walls of each room`);
}
export const sideInput = (v: unknown, what: string) => oneOf<Side>(v, SIDE_NAMES, what);

// --- 문과 창 ---

export const PLACE = ['wall', 'between', 'room', 'side', 'along'] as const;
const OPENING = ['kind', 'width', 'height', 'sill', 'slide', 'entry', 'hinge', 'into'] as const;
export const OPENING_FIELDS = [...PLACE, ...OPENING];
/** 모서리에서 문까지 남기는 거리(cm). along 이 start 나 end 일 때다 */
const CORNER = 17;
const WIDTH = { door: 80, window: 150, opening: 100 };

/** 벽들과 부르는 이름. 벽은 서쪽이나 북쪽부터의 차례다 */
function wallsFor(r: Reader, o: Input, kind: Opening['kind']): { walls: string[]; name: string } {
  const { m } = r;
  const solid = (l: string[]) => l.filter((w) => m.walls[w].kind !== 'open');
  if (o.wall !== undefined) {
    const w = wallIn(m, o.wall, 'wall');
    if (m.walls[w].kind === 'open') throw bad(`${w} is a line without a wall. Give it a wall first with wall.set { wall: "${w}", kind: "wall" }`);
    return { walls: [w], name: w };
  }
  if (o.between !== undefined) {
    if (!Array.isArray(o.between) || o.between.length !== 2) throw bad(`between is two rooms, such as ["Hall", "Living"]. Got: ${got(o.between)}`);
    const [a, b] = o.between.map((x, i) => roomIn(m, x, `between ${i + 1}`));
    const name = `the wall between ${m.rooms[a].name} and ${m.rooms[b].name}`;
    const shared = m.rooms[a].walls.filter((w) => m.rooms[b].walls.includes(w));
    if (!shared.length) throw bad(`${m.rooms[a].name} and ${m.rooms[b].name} do not share a wall`);
    let walls = solid(shared);
    if (!walls.length) throw bad(`There is no wall between ${m.rooms[a].name} and ${m.rooms[b].name}, only an open line`);
    if (o.side !== undefined) { const side = sideInput(o.side, 'side'); walls = walls.filter((w) => sideWalls(r, a, side, true).includes(w)); if (!walls.length) throw bad(`${m.rooms[a].name} does not touch ${m.rooms[b].name} on its ${side} side`); }
    return { walls, name };
  }
  if (o.room === undefined || o.side === undefined) throw bad('Say where: between: ["Hall", "Living"], or room and side (north, south, east, west), or wall');
  const room = roomIn(m, o.room, 'room');
  const side = sideInput(o.side, 'side');
  let walls = solid(sideWalls(r, room, side));
  if (kind === 'window') walls = walls.filter((w) => r.outer(w));
  if (!walls.length) throw bad(`${m.rooms[room].name} has no ${kind === 'window' ? 'outer ' : ''}wall on its ${side} side`);
  return { walls, name: `the ${side} side of ${m.rooms[room].name}` };
}

/** 폭이 width 인 문을 어느 벽의 어디에 둘지. at 이 null 이면 벽의 가운데다 */
function spotFor(r: Reader, o: Input, kind: Opening['kind'], width: number): { wall: string; at: number | null } {
  const { m } = r;
  const { walls, name } = wallsFor(r, o, kind);
  const longest = [...walls].sort((a, b) => len(m.walls[b]) - len(m.walls[a]))[0];
  // 긴 벽과 한 줄에 있는 것만 함께 잰다. along 은 그 줄의 서쪽이나 북쪽 끝에서부터다
  const main = m.walls[longest];
  const u = unit(main);
  const d: Pt = forward(main) ? u : [-u[0], -u[1]];
  const line = walls.filter((w) => Math.abs(cross(sub(m.walls[w].a, main.a), u)) < 1 && Math.abs(cross(sub(m.walls[w].b, main.a), u)) < 1)
    .map((w) => { const [a, b] = [m.walls[w].a, m.walls[w].b].map((p) => p[0] * d[0] + p[1] * d[1]).sort((x, y) => x - y); return { w, from: a, to: b }; }).sort((x, y) => x.from - y.from);
  const zero = line[0].from;
  const fits = line.filter((x) => x.to - x.from >= width);
  if (!fits.length) throw bad(`${name} is only ${r1(len(main))} cm long, too short for ${width} cm`);
  const v = o.along ?? 'center';
  if (v === 'center') return { wall: fits.sort((x, y) => y.to - y.from - (x.to - x.from))[0].w, at: null };
  let t: number;
  if (v === 'start') t = fits[0].from + Math.min(CORNER, (fits[0].to - fits[0].from - width) / 2) + width / 2;
  else if (v === 'end') { const x = fits[fits.length - 1]; t = x.to - Math.min(CORNER, (x.to - x.from - width) / 2) - width / 2; } else if (typeof v === 'number' && Number.isFinite(v)) t = zero + v;
  else throw bad(`along is "center", "start", "end" or the cm from the ${lies(main) ? 'west' : 'north'} end of the wall to the middle of it. Got: ${got(v)}`);
  const x = fits.find((l) => t - width / 2 >= l.from - 0.5 && t + width / 2 <= l.to + 0.5);
  if (!x) throw bad(`${width} cm does not fit at along ${got(v)}. On ${name} along can be ${fits.map((l) => `${r1(l.from - zero + width / 2)} to ${r1(l.to - zero - width / 2)} (${l.w})`).join(' or ')}`);
  const c = Math.max(x.from + width / 2, Math.min(x.to - width / 2, t)) - x.from;
  return { wall: x.w, at: r1(forward(m.walls[x.w]) ? c : len(m.walls[x.w]) - c) };
}

/** 문, 창, 뚫린 곳 하나. old 가 있으면 준 칸만 바꾼다 */
export function openingInput(r: Reader, o: Input, old: Opening | null, kindNow: Opening['kind']): Opening {
  const { m } = r;
  const kind = o.kind === undefined ? old?.kind ?? kindNow : oneOf<Opening['kind']>(o.kind, ['door', 'window', 'opening'], 'kind');
  const entry = o.entry === undefined ? old?.entry === true : boolInput(o.entry, 'entry');
  const width = o.width === undefined ? old?.width ?? (entry ? 100 : WIDTH[kind]) : numberInput(o.width, 'width', 20, 2000);
  const moved = PLACE.some((k) => o[k] !== undefined);
  let place: { wall: string; at: number | null };
  if (!old || moved) place = spotFor(r, old && PLACE.slice(0, 4).every((k) => o[k] === undefined) ? { ...o, wall: old.wall } : o, kind, width);
  else {
    const L = len(m.walls[old.wall]);
    if (width > L) throw bad(`${old.wall} is only ${r1(L)} cm long, too short for ${width} cm`);
    place = { wall: old.wall, at: old.at === null ? null : r1(Math.max(width / 2, Math.min(L - width / 2, old.at))) };
  }
  const out: Opening = { kind, wall: place.wall, at: place.at, width };
  const w = m.walls[place.wall];
  if (kind === 'door') {
    const rooms = r.roomsOf(place.wall);
    if (entry && rooms.length > 1) throw bad(`entry is for a door to the outside. ${place.wall} is between ${rooms.map((x) => `${x} ${m.rooms[x].name}`).join(' and ')}`);
    let side = old && place.wall === old.wall ? old.side : undefined;
    // 여는 쪽: into 로 준 방, 두 방 사이면 뒤에 적은 방, 방의 한쪽이면 그 방
    const into = o.into !== undefined ? roomIn(m, o.into, 'into') : Array.isArray(o.between) ? roomIn(m, o.between[1], 'between 2') : o.room !== undefined ? roomIn(m, o.room, 'room') : side ? null : rooms[0] ?? null;
    if (into !== null) {
      if (!rooms.includes(into)) throw bad(`into: ${m.rooms[into].name} is not next to ${place.wall}. It can open into ${some(rooms.map((x) => m.rooms[x].name)) || 'nothing'}`);
      const p = along(w, place.at ?? len(w) / 2);
      const u = unit(w);
      side = inside([p[0] - u[1] * 3, p[1] + u[0] * 3], r.line(into)) ? 1 : -1;
    }
    out.side = side ?? 1;
    // 조작의 start 는 서쪽이나 북쪽 끝이고, 저장은 벽의 a 가 기준이다
    if (o.hinge !== undefined ? (oneOf(o.hinge, ['start', 'end'], 'hinge') === 'end') === forward(w) : old && place.wall === old.wall ? old.hinge === 'end' : !forward(w)) out.hinge = 'end';
    if (o.slide === undefined ? old?.slide : boolInput(o.slide, 'slide')) out.slide = true;
    if (entry) out.entry = true;
  } else for (const k of ['slide', 'entry', 'hinge', 'into'] as const) if (o[k] !== undefined && o[k] !== false) throw bad(`${k} is for doors, not for kind "${kind}"`);
  const height = o.height === undefined ? old?.height : numberInput(o.height, 'height', 20, 1000);
  if (height !== undefined) out.height = height;
  if (kind === 'window') { const sill = o.sill === undefined ? old?.sill : numberInput(o.sill, 'sill', 0, 900); if (sill !== undefined) out.sill = sill; } else if (o.sill !== undefined) throw bad('sill is for windows');
  return out;
}

// --- 가구 ---

export const ITEM_FIELDS = ['name', 'kind', 'x', 'y', 'w', 'd', 'h', 'turn', 'loose', 'room', 'against', 'along', 'gap'] as const;

/** 가구 하나. old 가 있으면 준 칸만 바꾼다. against 를 주면 그 벽에 등을 대고 방 안쪽을 보게 돌린다 */
export function itemInput(r: Reader, o: Input, old: Item | null): Item {
  const name = o.name === undefined && old ? old.name : nameInput(o.name, 'name of an item');
  const size = (k: 'w' | 'd', was: number | undefined) => { if (o[k] === undefined && was !== undefined) return was; if (o[k] === undefined) throw bad(`${name} needs w (width along its back) and d (depth, front to back) in cm`); return numberInput(o[k], `${k} of ${name}`, 5, LIMIT.big); };
  const i: Item = { name, x: old?.x ?? 0, y: old?.y ?? 0, w: size('w', old?.w), d: size('d', old?.d), turn: old?.turn ?? 0 };
  const kind = o.kind === undefined ? old?.kind : o.kind === null ? undefined : oneOf(o.kind, LOOK_NAMES, `kind of ${name}`);
  if (kind) i.kind = kind;
  const h = o.h === undefined ? old?.h : o.h === null ? undefined : numberInput(o.h, `h of ${name}`, 1, 1000);
  if (h !== undefined) i.h = h;
  const loose = o.loose === undefined ? old?.loose : o.loose === null ? undefined : boolInput(o.loose, `loose of ${name}`);
  if (loose !== undefined) i.loose = loose;
  const free = o.x !== undefined || o.y !== undefined;
  if (o.against !== undefined) {
    if (free || o.turn !== undefined) throw bad(`${name}: give against, or x, y and turn, not both`);
    lean(r, i, o, old);
    return i;
  }
  if (o.along !== undefined || o.gap !== undefined) throw bad(`${name}: along and gap need against, the wall it stands against`);
  if (!old && (o.x === undefined || o.y === undefined)) throw bad(`Say where ${name} goes: room and against (north, south, east, west), or x and y of its middle`);
  if (free) { if (o.x !== undefined) i.x = numberInput(o.x, `x of ${name}`, -LIMIT.far, LIMIT.far); if (o.y !== undefined) i.y = numberInput(o.y, `y of ${name}`, -LIMIT.far, LIMIT.far); }
  if (o.turn !== undefined) i.turn = ((numberInput(o.turn, `turn of ${name}`, -360, 360) % 360) + 360) % 360;
  if (old?.wall && !free && o.turn === undefined) {
    // 벽에 붙인 채 깊이가 바뀌면 등은 그 자리에 둔다
    i.wall = old.wall;
    const t = (i.turn * Math.PI) / 180;
    const k = (i.d - old.d) / 2;
    i.x = r1(i.x - Math.sin(t) * k);
    i.y = r1(i.y + Math.cos(t) * k);
  }
  return i;
}
function lean(r: Reader, i: Item, o: Input, old: Item | null): void {
  const { m } = r;
  const direct = typeof o.against === 'string' && Object.hasOwn(m.walls, o.against) ? o.against : null;
  const room = o.room !== undefined ? roomIn(m, o.room, 'room') : (old && r.roomAt([old.x, old.y])) ?? (direct && r.roomsOf(direct)[0]);
  if (!room) throw bad(`${i.name}: say which room with room`);
  const walls = direct ? [direct] : sideWalls(r, room, sideInput(o.against, `against of ${i.name}`));
  if (!walls.length) throw bad(`${m.rooms[room].name} has no wall on its ${o.against} side`);
  if (direct && !m.rooms[room].walls.includes(direct)) throw bad(`${direct} is not a wall of ${m.rooms[room].name}`);
  const inner = r.net(room);
  const w = m.walls[walls[0]];
  let u = unit(w);
  if (!forward(w)) u = [-u[0], -u[1]];
  const t = r.thick(walls[0]) / 2;
  const mid = along(w, len(w) / 2);
  let n: Pt = [-u[1], u[0]];
  if (!inside([mid[0] + n[0] * (t + 4), mid[1] + n[1] * (t + 4)], inner)) n = [-n[0], -n[1]];
  // 벽 안쪽 면을 따라 양 모서리까지
  const p: Pt = [mid[0] + n[0] * (t + 4), mid[1] + n[1] * (t + 4)];
  const reach = (s: 1 | -1) => {
    let best = Infinity;
    for (let k = 0; k < inner.length; k += 1) {
      const [a, b] = [inner[k], inner[(k + 1) % inner.length]];
      const e = sub(b, a);
      const c = cross([u[0] * s, u[1] * s], e);
      if (Math.abs(c) < 1e-6) continue;
      const q = sub(a, p);
      const far = cross(q, e) / c;
      const v = cross(q, [u[0] * s, u[1] * s]) / c;
      if (far > 0 && v >= -1e-6 && v <= 1 + 1e-6) best = Math.min(best, far);
    }
    return best;
  };
  const [lo, hi] = [-reach(-1), reach(1)];
  const v = o.along ?? 'center';
  let c: number;
  if (v === 'center') c = (lo + hi) / 2;
  else if (v === 'start') c = lo + i.w / 2;
  else if (v === 'end') c = hi - i.w / 2;
  else if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= hi - lo + 0.5) c = lo + v;
  else throw bad(`along of ${i.name} is "center", "start", "end" or the cm from the ${lies(w) ? 'west' : 'north'} corner of the room to its middle, 0 to ${r1(hi - lo)}. Got: ${got(v)}`);
  const g = t + i.d / 2 + (o.gap === undefined ? 0 : numberInput(o.gap, `gap of ${i.name}`, 0, 500));
  i.x = r1(mid[0] + u[0] * c + n[0] * g);
  i.y = r1(mid[1] + u[1] * c + n[1] * g);
  // 돌리지 않은 가구는 앞이 남쪽(0, 1)이다
  i.turn = (r1((Math.atan2(-n[0], n[1]) * 180) / Math.PI) + 360) % 360;
  i.wall = walls.find((id) => near([i.x, i.y], m.walls[id].a, m.walls[id].b).d < g + 2) ?? walls[0];
}
/** 답에 적는 이름 */
export const called = (r: Reader, id: string) => { const type = kindIn(r.m, id); return type ? `${id} ${nameOf(r, { type, id })}` : id; };
