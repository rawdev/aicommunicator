// AI 의 조작(draft_plugin_floorplan.md 6절). 조작 하나가 건물의 사본을 고치고 한 줄의 답을 낸다. 거절하면 사본을 버리므로 아무것도 바뀌지 않는다.
// 답에는 바뀐 방의 면적을 전과 후로 적고, 새로 생긴 알림(check.ts)을 붙인다.
import { middle, same, showPt, type Pt } from './geometry.ts';
import { check, nameIn, stairNotes, type FloorNote } from './check.ts';
import { m2 } from './draw.ts';
import { copyHouse, copyPlan, emptyPlan, floorOf, kindIn, len, reader, run, sideWalls, type FloorSet, type House, type Plan, type Side } from './plan.ts';
import { called, ITEM_FIELDS, itemInput, OPENING_FIELDS, openingInput, roomIn, sideInput } from './place.ts';
import { total } from './say.ts';
import { bad, boolInput, colorInput, got, LIMIT, listInput, many, missing, nameInput, numberInput, objectInput, oneOf, onlyKeys, pointInput, Reject, some } from './values.ts';
import { addRoom, broken, lay, mergeRooms, moveWall, remember, settle, simple, tidy, type Mint } from './walls.ts';

type Input = Record<string, unknown>;
interface Work { h: House; input: Input; mint: Mint }
/** 조작의 답. f 는 고친 층이고, 층이 없어졌으면 null */
interface Said { f: string | null; text: string }

/** 조작 하나에서 지나갈 폭을 보는 데 쓸 일의 양(passage.ts 의 Budget). 격리 실행기의 호출 하나가 2초이던 때 재어서 정했다(2026-12-16 부터 10초). 25m² 방 20개쯤이다 */
const WORK = 80_000;

// --- 찾기 ---

const floorList = (h: House) => h.order.map((f) => `${f} ${h.floors[f].floor.name}`).join(', ');
function floorIn(h: House, v: unknown): string {
  if (v === undefined) {
    if (h.order.length === 1) return h.order[0];
    throw h.order.length ? bad(`Say which floor: ${floorList(h)}`) : new Reject('INVALID_STATE', 'There is no floor yet. Draw one with plan.draw');
  }
  if (typeof v !== 'string') throw bad(`floor is a floor id or a floor name. Got: ${got(v)}`);
  if (h.order.includes(v)) return v;
  const named = h.order.filter((f) => h.floors[f].floor.name === v.trim());
  if (named.length === 1) return named[0];
  throw missing(named.length ? `${named.length} floors are named ${v}. Use the id: ${named.join(', ')}` : `There is no floor ${got(v)}. Floors: ${floorList(h) || 'none yet'}`);
}
/** 방을 id 로, 또는 이름으로 찾는다. 층을 주지 않았으면 모든 층에서 찾는다 */
function roomRef(h: House, v: unknown, what: string, floor?: unknown): { f: string; id: string } {
  if (floor !== undefined) { const f = floorIn(h, floor); return { f, id: roomIn(h.floors[f], v, what) }; }
  if (typeof v !== 'string') throw bad(`${what} is a room id or a room name. Got: ${got(v)}`);
  const all = h.order.flatMap((f) => Object.keys(h.floors[f].rooms).map((id) => ({ f, id, name: h.floors[f].rooms[id].name })));
  const exact = all.filter((r) => r.id === v);
  const hits = exact.length ? exact : all.filter((r) => r.name === v.trim());
  if (hits.length === 1) return hits[0];
  throw missing(hits.length
    ? `${what}: ${hits.length} rooms are named ${v}. Use the id: ${hits.map((r) => `${r.id} (${h.floors[r.f].floor.name})`).join(', ')}`
    : `${what}: there is no room ${got(v)}. Rooms: ${some(all.map((r) => `${r.id} ${r.name}`), 30) || 'none yet'}`);
}
const KIND_WORD = { wall: 'wall', opening: 'door or window', item: 'item' };
function idRef(h: House, v: unknown, what: string, kind: 'wall' | 'opening' | 'item'): { f: string; id: string } {
  const f = typeof v === 'string' ? floorOf(h, v) : undefined;
  if (!f || kindIn(h.floors[f], v as string) !== kind) throw missing(`${what}: there is no ${KIND_WORD[kind]} ${got(v)}. read_concept gives the ids`);
  return { f, id: v as string };
}

// --- 읽기 ---

const FLOOR_FIELDS = ['height', 'outer', 'inner', 'passage'] as const;
function floorInput(o: Input, old: FloorSet): FloorSet {
  const out = { ...old };
  if (o.height !== undefined) out.height = numberInput(o.height, 'height (the ceiling)', 180, 1000);
  if (o.outer !== undefined) out.outer = numberInput(o.outer, 'outer (thickness of outer walls)', 2, 100);
  if (o.inner !== undefined) out.inner = numberInput(o.inner, 'inner (thickness of inner walls)', 2, 100);
  if (o.passage !== undefined) out.passage = numberInput(o.passage, 'passage (the width people need to pass)', 20, 300);
  return out;
}
/** 층의 순서를 옮긴다. position 은 1 이 맨 아래다 */
function reorder(h: House, f: string, v: unknown): void {
  if (v === undefined) return;
  const n = h.order.length;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > n) throw bad(`position is from 1 (the lowest floor) to ${n}. Got: ${got(v)}`);
  h.order = h.order.filter((x) => x !== f);
  h.order.splice(v - 1, 0, f);
}

const ROOM_FIELDS = ['name', 'x', 'y', 'w', 'd', 'points', 'use', 'color'];
interface RoomIn { name: string; pts: Pt[]; more: { use?: string; color?: string } }
function roomInput(v: unknown, what: string): RoomIn {
  const o = objectInput(v, what);
  onlyKeys(o, ROOM_FIELDS, what);
  const name = nameInput(o.name, `name of ${what}`);
  const more: RoomIn['more'] = {};
  if (o.use !== undefined) more.use = nameInput(o.use, `use of ${name}`);
  if (o.color !== undefined) more.color = colorInput(o.color, `color of ${name}`);
  return { name, pts: shapeInput(o, name), more };
}
function shapeInput(o: Input, name: string): Pt[] {
  if (o.points !== undefined) {
    if (['x', 'y', 'w', 'd'].some((k) => o[k] !== undefined)) throw bad(`${name}: give x, y, w and d for a rectangle, or points for another shape, not both`);
    let pts = listInput(o.points, `points of ${name}`, LIMIT.points).map((p, i) => pointInput(p, `point ${i + 1} of ${name}`));
    if (pts.length > 3 && same(pts[0], pts[pts.length - 1])) pts = pts.slice(0, -1);
    if (pts.length < 3 || !simple(pts)) throw bad(`points of ${name} must go around the room once without crossing, and hold at least 0.5 m²`);
    return pts;
  }
  const at = (k: string) => numberInput(o[k], `${k} of ${name}`, -LIMIT.far, LIMIT.far);
  const size = (k: string) => numberInput(o[k], `${k} of ${name}`, 50, LIMIT.far);
  const [x, y, w, d] = [at('x'), at('y'), size('w'), size('d')];
  return [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
}
const roomsInput = (v: unknown) => listInput(v, 'rooms', LIMIT.rooms).map((r, i) => roomInput(r, `room ${i + 1}`));

function putRooms(m: Plan, rooms: RoomIn[], mint: Mint): { id: string; text: string }[] {
  return rooms.map(({ name, pts, more }) => {
    const made = addRoom(m, name, pts, mint);
    m.rooms[made.id] = { ...m.rooms[made.id], ...more };
    return { id: made.id, text: `${made.id} ${name}${made.notes.length ? ` (${made.notes.join('; ')})` : ''}` };
  });
}
/** 목록의 몇 번째에서 거절됐는지 앞에 적는다 */
const each = <T>(list: unknown[], what: string, fields: readonly string[], read: (o: Input) => T): T[] => list.map((v, i) => {
  const where = `${what} ${i + 1}`;
  const o = objectInput(v, where);
  onlyKeys(o, fields, where);
  try { return read(o); } catch (e) { throw e instanceof Reject ? new Reject(e.code, `${where}: ${e.message}`) : e; }
});
function putOpenings(m: Plan, list: unknown[], what: string, kind: 'door' | 'window', mint: Mint): string[] {
  const r = reader(m);
  return each(list, what, OPENING_FIELDS, (o) => openingInput(r, o, null, kind)).map((made) => { const id = mint('d'); m.openings[id] = made; return id; });
}
function putItems(m: Plan, list: unknown[], mint: Mint): string[] {
  const r = reader(m);
  return each(list, 'items', ITEM_FIELDS, (o) => itemInput(r, o, null)).map((made) => { const id = mint('i'); m.items[id] = made; return id; });
}

// --- 답의 글 ---

/** 전과 후에서 달라진 방의 면적 */
function sizeChanges(was: Plan, now: Plan): string {
  const [a, b] = [reader(was), reader(now)];
  const l: string[] = [];
  for (const id in now.rooms) {
    if (!was.rooms[id]) continue;
    const [x, y] = [m2(a.size(id)), m2(b.size(id))];
    if (Math.abs(x - y) > 0.04) l.push(`${nameIn(now, id)} ${x.toFixed(1)} to ${y.toFixed(1)} m²`);
  }
  return l.length ? `. ${some(l, 20)}` : '';
}
const tail = (notes: string[]) => (notes.length ? `. ${notes.join('; ')}` : '');
function outside(m: Plan, ids: string[]): string {
  const r = reader(m);
  const l = ids.filter((i) => !r.roomAt([m.items[i].x, m.items[i].y]));
  return l.length ? `. Outside the rooms: ${l.map((i) => nameIn(m, i)).join(', ')}` : '';
}

// --- 조작 ---

const OPS: Record<string, (w: Work) => Said> = {
  'plan.draw'({ h, input: o, mint }) {
    onlyKeys(o, ['floor', 'name', 'position', ...FLOOR_FIELDS, 'rooms', 'open', 'doors', 'windows', 'items', 'replace'], 'plan.draw');
    const replace = o.replace !== undefined && boolInput(o.replace, 'replace');
    const name = o.name === undefined ? undefined : nameInput(o.name, 'name');
    const rooms = roomsInput(o.rooms);
    if (!rooms.length) throw bad('plan.draw needs rooms, such as [{ "name": "Living", "x": 0, "y": 0, "w": 500, "d": 420 }]');
    let f: string | undefined;
    if (o.floor !== undefined || (replace && name === undefined)) f = floorIn(h, o.floor);
    else if (name === undefined) f = h.order.length === 1 ? h.order[0] : undefined;
    else f = h.order.find((x) => h.floors[x].floor.name === name);
    if (f && Object.keys(h.floors[f].rooms).length && !replace) throw new Reject('INVALID_STATE', `${f} ${h.floors[f].floor.name} is drawn already. Change it with the other operations. To draw all of it again add "floor": "${f}" and "replace": true. For another floor give it another name`);
    const old = f ? h.floors[f].floor : null;
    if (!f) { f = mint('f'); h.order.push(f); }
    const m = emptyPlan();
    m.floor = floorInput(o, { ...(old ?? m.floor), name: name ?? old?.name ?? `Floor ${h.order.length}` });
    h.floors[f] = m;
    reorder(h, f, o.position);
    putRooms(m, rooms, mint);
    tidy(m, mint);
    const why = broken(m);
    if (why) throw bad(`These rooms do not fit together: ${why}`);
    listInput(o.open, 'open', LIMIT.rooms * 2).forEach((v, i) => {
      if (!Array.isArray(v) || v.length !== 2) throw bad(`open ${i + 1} is two rooms without a wall between them, such as ["Living", "Kitchen"]. Got: ${got(v)}`);
      const [a, b] = v.map((x) => roomIn(m, x, `open ${i + 1}`));
      const shared = m.rooms[a].walls.filter((w) => m.rooms[b].walls.includes(w));
      if (!shared.length) throw bad(`open ${i + 1}: ${m.rooms[a].name} and ${m.rooms[b].name} do not touch`);
      for (const w of shared) m.walls[w] = { ...m.walls[w], kind: 'open' };
    });
    const doors = putOpenings(m, listInput(o.doors, 'doors', LIMIT.openings), 'doors', 'door', mint);
    const windows = putOpenings(m, listInput(o.windows, 'windows', LIMIT.openings), 'windows', 'window', mint);
    const items = putItems(m, listInput(o.items, 'items', LIMIT.items), mint);
    const r = reader(m);
    const list = Object.keys(m.rooms).map((id) => `${nameIn(m, id)} ${m2(r.size(id)).toFixed(1)}`).join(', ');
    return { f, text: `Drew ${f} ${m.floor.name}: ${many(rooms.length, 'room')}, ${total(r).toFixed(1)} m² inside the walls, ${many(doors.length, 'door')}, ${many(windows.length, 'window')}, ${many(items.length, 'item')}. Rooms in m²: ${list}${outside(m, items)}` };
  },

  'floor.set'({ h, input: o }) {
    onlyKeys(o, ['floor', 'name', 'position', ...FLOOR_FIELDS], 'floor.set');
    const f = floorIn(h, o.floor);
    if (Object.keys(o).every((k) => k === 'floor')) throw bad(`floor.set needs at least one of name, position, ${FLOOR_FIELDS.join(', ')}`);
    const m = h.floors[f];
    const was = remember(m);
    m.floor = floorInput(o, o.name === undefined ? m.floor : { ...m.floor, name: nameInput(o.name, 'name') });
    const notes: string[] = [];
    settle(m, was, notes);
    reorder(h, f, o.position);
    const { floor } = m;
    return { f, text: `${f} is now ${floor.name}, floor ${h.order.indexOf(f) + 1} of ${h.order.length}, ceiling ${floor.height}, outer walls ${floor.outer}, inner walls ${floor.inner}, passage ${floor.passage}${tail(notes)}` };
  },
  'floor.remove'({ h, input: o }) {
    onlyKeys(o, ['floor'], 'floor.remove');
    if (o.floor === undefined) throw bad(`floor.remove needs floor: ${floorList(h) || 'there is none yet'}`);
    const f = floorIn(h, o.floor);
    const m = h.floors[f];
    h.order = h.order.filter((x) => x !== f);
    delete h.floors[f];
    return { f: null, text: `Removed ${f} ${m.floor.name} with ${many(Object.keys(m.rooms).length, 'room')} and ${many(Object.keys(m.items).length, 'item')}` };
  },

  'rooms.add'({ h, input: o, mint }) {
    onlyKeys(o, ['floor', 'rooms'], 'rooms.add');
    const rooms = roomsInput(o.rooms);
    if (!rooms.length) throw bad('rooms.add needs rooms, such as [{ "name": "Storage", "x": 0, "y": 0, "w": 150, "d": 120 }]');
    const f = floorIn(h, o.floor);
    const m = h.floors[f];
    const before = copyPlan(m);
    const was = remember(m);
    const notes: string[] = [];
    const made = putRooms(m, rooms, mint);
    tidy(m, mint);
    const why = broken(m, before);
    if (why) throw bad(why);
    settle(m, was, notes);
    const r = reader(m);
    return { f, text: `Added ${made.map((x) => `${x.text} ${m2(r.size(x.id)).toFixed(1)} m²`).join(', ')}${sizeChanges(before, m)}${tail(notes)}` };
  },
  'room.set'({ h, input: o }) {
    onlyKeys(o, ['room', 'floor', 'name', 'use', 'color'], 'room.set');
    const { f, id } = roomRef(h, o.room, 'room', o.floor);
    if (o.name === undefined && o.use === undefined && o.color === undefined) throw bad('room.set needs at least one of name, use, color');
    const { name, walls, use, color } = h.floors[f].rooms[id];
    const next = {
      name: o.name === undefined ? name : nameInput(o.name, 'name'),
      use: o.use === undefined ? use : o.use === null ? undefined : nameInput(o.use, 'use'),
      color: o.color === undefined ? color : o.color === null ? undefined : colorInput(o.color, 'color'),
    };
    h.floors[f].rooms[id] = { name: next.name, walls, ...(next.use === undefined ? {} : { use: next.use }), ...(next.color === undefined ? {} : { color: next.color }) };
    return { f, text: `${id} is ${next.name}${next.use ? `, used as ${next.use}` : ''}${next.color ? `, color ${next.color}` : ''}` };
  },
  'rooms.merge'({ h, input: o, mint }) {
    onlyKeys(o, ['keep', 'join', 'floor'], 'rooms.merge');
    const { f, id: a } = roomRef(h, o.keep, 'keep', o.floor);
    const m = h.floors[f];
    const b = roomIn(m, o.join, 'join');
    if (a === b) throw bad('keep and join are the same room');
    const names = [nameIn(m, a), nameIn(m, b)];
    const was = remember(m);
    const notes: string[] = [];
    mergeRooms(m, a, b);
    tidy(m, mint);
    const why = broken(m);
    if (why) throw bad(`${names.join(' and ')} cannot be joined: ${why}`);
    settle(m, was, notes);
    return { f, text: `Joined ${names[1]} to ${names[0]}, now ${m2(reader(m).size(a)).toFixed(1)} m²${tail(notes)}` };
  },
  'room.remove'({ h, input: o, mint }) {
    onlyKeys(o, ['room', 'floor'], 'room.remove');
    const { f, id } = roomRef(h, o.room, 'room', o.floor);
    const m = h.floors[f];
    const before = copyPlan(m);
    const was = remember(m);
    const r = reader(before);
    const name = nameIn(m, id);
    const notes: string[] = [];
    // 방 안의 가구도 함께 지운다. 남겨 두면 어느 방에도 없는 가구가 된다
    const held = Object.keys(m.items).filter((i) => r.roomAt([m.items[i].x, m.items[i].y]) === id);
    if (held.length) notes.push(`Its items went with it: ${some(held.map((i) => nameIn(m, i)))}`);
    for (const i of held) delete m.items[i];
    delete m.rooms[id];
    tidy(m, mint);
    settle(m, was, notes);
    return { f, text: `Removed ${name}${sizeChanges(before, m)}${tail(notes)}` };
  },

  'wall.move'({ h, input: o, mint }) {
    onlyKeys(o, ['wall', 'toward', 'room', 'side', 'floor', 'by', 'only'], 'wall.move');
    const only = o.only !== undefined && boolInput(o.only, 'only');
    let by = numberInput(o.by, 'by', -LIMIT.big, LIMIT.big);
    if (!by) throw bad('by is how many cm to move, not 0');
    let f: string;
    let id: string;
    let toward: Side;
    if (o.wall !== undefined) {
      if (o.room !== undefined || o.side !== undefined) throw bad('Give wall and toward, or room and side, not both');
      ({ f, id } = idRef(h, o.wall, 'wall', 'wall'));
      toward = sideInput(o.toward, 'toward');
    } else {
      if (o.room === undefined) throw bad('Say which wall: wall and toward, or room and side');
      if (o.toward !== undefined) throw bad('With room and side, a positive by makes the room larger and a negative one smaller. Leave toward out');
      const at = roomRef(h, o.room, 'room', o.floor);
      f = at.f;
      toward = sideInput(o.side, 'side');
      const walls = sideWalls(reader(h.floors[f]), at.id, toward);
      const side = `the ${toward} side of ${nameIn(h.floors[f], at.id)}`;
      if (!walls.length) throw bad(`There is no straight wall on ${side}. Give wall and toward`);
      if (only && walls.length > 1) throw bad(`There are ${walls.length} walls on ${side}: ${walls.join(', ')}. Say which one with wall and toward`);
      id = walls[0];
    }
    if (by < 0) { by = -by; toward = ({ north: 'south', south: 'north', east: 'west', west: 'east' } as const)[toward]; }
    const m = h.floors[f];
    const line = only ? [id] : run(m, id);
    const moved = moveWall(m, id, toward, by, only, mint);
    h.floors[f] = moved.m;
    return { f, text: `Moved ${some(line)} ${by} cm ${toward}${sizeChanges(m, moved.m)}${tail(moved.notes)}` };
  },
  'wall.set'({ h, input: o, mint }) {
    onlyKeys(o, ['wall', 'kind', 'thick'], 'wall.set');
    const { f, id } = idRef(h, o.wall, 'wall', 'wall');
    if (o.kind === undefined && o.thick === undefined) throw bad('wall.set needs kind or thick');
    const m = h.floors[f];
    const before = copyPlan(m);
    const was = remember(m);
    const { thick, ...rest } = m.walls[id];
    const kind = o.kind === undefined ? rest.kind : oneOf(o.kind, ['wall', 'open'], 'kind');
    const t = o.thick === undefined ? thick : o.thick === null ? undefined : numberInput(o.thick, 'thick', 2, 100);
    const on = reader(m).openingsOn(id);
    if (kind === 'open' && on.length) throw new Reject('INVALID_STATE', `${id} holds ${on.map((d) => nameIn(m, d)).join(', ')}. Remove ${on.length > 1 ? 'them' : 'it'} first`);
    if (kind === 'open' && rest.free) throw bad(`${id} is a short wall. Take it away with remove`);
    m.walls[id] = { ...rest, kind, ...(t === undefined ? {} : { thick: t }) };
    const now = kind === 'open' ? 'a line without a wall' : `a wall ${reader(m).thick(id)} cm thick`;
    const notes: string[] = [];
    tidy(m, mint);
    settle(m, was, notes);
    return { f, text: `${id} is now ${now}${sizeChanges(before, m)}${tail(notes)}` };
  },
  'wall.add'({ h, input: o, mint }) {
    onlyKeys(o, ['floor', 'from', 'to', 'thick'], 'wall.add');
    const f = floorIn(h, o.floor);
    const [from, to] = [pointInput(o.from, 'from'), pointInput(o.to, 'to')];
    const thick = o.thick === undefined ? undefined : numberInput(o.thick, 'thick', 2, 100);
    if (Math.hypot(from[0] - to[0], from[1] - to[1]) < 10) throw bad('A wall is at least 10 cm long');
    const m = h.floors[f];
    const had = new Set(Object.keys(m.walls));
    const was = remember(m);
    const notes: string[] = [];
    const ids = lay(m, [from, to], mint, { closed: false, free: true }).filter((w) => !had.has(w) && m.walls[w].free);
    if (!ids.length) throw bad(`There is a wall from ${showPt(from)} to ${showPt(to)} already`);
    if (thick !== undefined) for (const w of ids) m.walls[w] = { ...m.walls[w], thick };
    settle(m, was, notes);
    return { f, text: `Added the short wall ${ids.map((w) => `${w} (${Math.round(len(m.walls[w]))} cm)`).join(', ')}${tail(notes)}` };
  },

  'openings.add'({ h, input: o, mint }) {
    onlyKeys(o, ['floor', 'openings'], 'openings.add');
    const list = listInput(o.openings, 'openings', LIMIT.openings);
    if (!list.length) throw bad('openings.add needs openings, such as [{ "kind": "door", "between": ["Hall", "Living"] }]');
    // 층을 주지 않으면 첫 문의 벽이나 방에서 찾는다
    const first = objectInput(list[0], 'openings 1');
    const ref = first.wall ?? first.room ?? (Array.isArray(first.between) ? first.between[0] : undefined);
    const f = o.floor === undefined && typeof ref === 'string' && h.order.length > 1 ? floorOf(h, ref) ?? roomRef(h, ref, 'openings 1').f : floorIn(h, o.floor);
    const m = h.floors[f];
    const ids = putOpenings(m, list, 'openings', 'door', mint);
    const r = reader(m);
    return { f, text: `Added ${ids.map((d) => `${called(r, d)} on ${m.openings[d].wall}`).join(', ')}` };
  },
  'opening.set'({ h, input: o }) {
    onlyKeys(o, ['opening', 'flip', ...OPENING_FIELDS], 'opening.set');
    const { f, id } = idRef(h, o.opening, 'opening', 'opening');
    if (Object.keys(o).length < 2) throw bad(`opening.set needs at least one of ${['flip', ...OPENING_FIELDS].join(', ')}`);
    const m = h.floors[f];
    const { opening: _, flip, ...more } = o;
    let next = openingInput(reader(m), more, m.openings[id], m.openings[id].kind);
    if (flip !== undefined && boolInput(flip, 'flip')) {
      if (next.kind !== 'door') throw bad('flip is for doors');
      next = { ...next, side: next.side === -1 ? 1 : -1 };
    }
    m.openings[id] = next;
    return { f, text: `Changed ${called(reader(m), id)} on ${next.wall}, ${next.width} cm wide` };
  },

  'items.add'({ h, input: o, mint }) {
    onlyKeys(o, ['floor', 'items'], 'items.add');
    const list = listInput(o.items, 'items', LIMIT.items);
    if (!list.length) throw bad('items.add needs items, such as [{ "name": "Sofa", "room": "Living", "against": "west", "w": 210, "d": 90 }]');
    const first = objectInput(list[0], 'items 1');
    const f = o.floor === undefined && first.room !== undefined && h.order.length > 1 ? roomRef(h, first.room, 'items 1').f : floorIn(h, o.floor);
    const m = h.floors[f];
    const ids = putItems(m, list, mint);
    return { f, text: `Added ${ids.map((i) => nameIn(m, i)).join(', ')}${outside(m, ids)}` };
  },
  'item.set'({ h, input: o }) {
    onlyKeys(o, ['item', ...ITEM_FIELDS], 'item.set');
    const { f, id } = idRef(h, o.item, 'item', 'item');
    if (Object.keys(o).length < 2) throw bad(`item.set needs at least one of ${ITEM_FIELDS.join(', ')}`);
    const m = h.floors[f];
    const { item: _, ...more } = o;
    m.items[id] = itemInput(reader(m), more, m.items[id]);
    const i = m.items[id];
    return { f, text: `Changed ${nameIn(m, id)}: ${i.w} x ${i.d} at ${i.x},${i.y}${i.turn ? ` turn ${i.turn}` : ''}${outside(m, [id])}` };
  },

  remove({ h, input: o }) {
    onlyKeys(o, ['ids'], 'remove');
    const ids = [...new Set(listInput(o.ids, 'ids', LIMIT.items))];
    if (!ids.length) throw bad('remove needs ids, such as ["d3", "i7"]');
    let f: string | null = null;
    const names: string[] = [];
    for (const v of ids) {
      const at = typeof v === 'string' ? floorOf(h, v) : undefined;
      const id = v as string;
      const kind = at && kindIn(h.floors[at], id);
      if (!at || !kind) throw missing(`There is no door, window, item or short wall ${got(v)}${at ? '. To remove a floor use floor.remove' : ''}`);
      if (f && f !== at) throw bad('Remove things of one floor at a time');
      f = at;
      const m = h.floors[at];
      if (kind === 'room') throw bad(`${nameIn(m, id)} is a room. Use room.remove, or rooms.merge to join it to the next one`);
      if (kind === 'wall' && !m.walls[id].free) throw bad(`${id} is part of a room. Use wall.move to move it, wall.set { "kind": "open" } to take the wall away, or rooms.merge to join the rooms`);
      names.push(nameIn(m, id));
      if (kind === 'opening') delete m.openings[id]; else if (kind === 'item') delete m.items[id]; else delete m.walls[id];
    }
    return { f, text: `Removed ${some(names, 30)}` };
  },
};
export const OPERATIONS = Object.keys(OPS);

// --- 부르는 곳 ---

/** 바뀐 것이 닿는 방들. 이 방들만 다시 검사한다 */
export function touched(a: Plan | undefined, b: Plan): Set<string> {
  const diff = (k: 'walls' | 'rooms' | 'openings' | 'items') => [...new Set([...Object.keys(a?.[k] ?? {}), ...Object.keys(b[k])])].filter((id) => a?.[k][id] !== b[k][id]);
  const out = new Set(diff('rooms').filter((id) => b.rooms[id]));
  const walls = new Set(diff('walls'));
  for (const id of diff('openings')) for (const o of [a?.openings[id], b.openings[id]]) if (o) walls.add(o.wall);
  for (const id in b.rooms) if (b.rooms[id].walls.some((w) => walls.has(w))) out.add(id);
  const r = reader(b);
  const at = (p: Pt) => { const room = r.roomAt(p); if (room) out.add(room); };
  for (const id of diff('items')) for (const i of [a?.items[id], b.items[id]]) if (i) at([i.x, i.y]);
  // 방을 이루지 않는 벽은 그것이 든 방을 본다
  for (const id of walls) { const w = b.walls[id] ?? a?.walls[id]; if (w?.free) at(middle(w.a, w.b)); }
  return out;
}

function limits(h: House): void {
  if (h.order.length > LIMIT.floors) throw new Reject('RESOURCE_LIMIT', `A plan has at most ${LIMIT.floors} floors`);
  for (const f of h.order) {
    const m = h.floors[f];
    for (const [k, word] of [['rooms', 'rooms'], ['items', 'items'], ['openings', 'doors and windows'], ['walls', 'walls']] as const) {
      const n = Object.keys(m[k]).length;
      if (n > LIMIT[k]) throw new Reject('RESOURCE_LIMIT', `A floor has at most ${LIMIT[k]} ${word} (there would be ${n} on ${m.floor.name}). Put some on another floor, or draw a part of the building`);
    }
    for (const id in m.walls) for (const v of [...m.walls[id].a, ...m.walls[id].b]) if (Math.abs(v) > LIMIT.far) throw bad(`Walls must stay within ${LIMIT.far} cm of 0, 0`);
  }
}

/** fresh 는 이 조작으로 새로 생긴 알림, unchecked 는 지나갈 폭을 보지 못한 방 */
export interface Done { house: House; floor: string | null; text: string; fresh: FloorNote[]; unchecked: string[] }
export function operate(house: House, op: string, input: unknown, mint: Mint): Done {
  if (!Object.hasOwn(OPS, op)) throw bad(`There is no operation ${got(op)}. Operations: ${OPERATIONS.join(', ')}`);
  const h = copyHouse(house);
  const { f, text } = OPS[op]({ h, input: objectInput(input ?? {}, op), mint });
  limits(h);
  const key = (n: { code: string; ids: string[] }) => `${n.code} ${n.ids.join(' ')}`;
  const fresh: FloorNote[] = [];
  let unchecked: string[] = [];
  if (f && op !== 'room.set') {
    const now = h.floors[f];
    const was = op === 'plan.draw' ? undefined : (house.floors[f] as Plan | undefined);
    const only = !was || op === 'floor.set' ? new Set(Object.keys(now.rooms)) : touched(was, now);
    const got_ = check(now, { only, budget: { left: WORK }, upper: h.order.indexOf(f) > 0 });
    unchecked = got_.unchecked;
    let old = new Set<string>();
    if (was && got_.notes.length) {
      // 전에도 있던 알림은 뺀다. 지나갈 폭은 지금 알림이 있는 방만 다시 본다
      const walk = new Set(got_.notes.flatMap((n) => (n.room && was.rooms[n.room] ? [n.room] : [])));
      old = new Set(check(was, { only: new Set([...only].filter((id) => was.rooms[id])), walk, budget: { left: WORK }, upper: house.order.indexOf(f) > 0 }).notes.map(key));
    }
    for (const n of got_.notes) if (!old.has(key(n))) fresh.push({ floor: f, ...n });
  }
  const before = new Set(stairNotes(house).map(key));
  for (const n of stairNotes(h)) if (!before.has(key(n))) fresh.push(n);
  return { house: h, floor: f, text, fresh, unchecked };
}
