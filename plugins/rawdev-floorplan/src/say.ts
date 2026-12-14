// 사람과 AI 가 읽는 글: 이름, 층의 요약, 사람이 고른 것(draft_plugin_floorplan.md 6절). 화면은 nameOf 를 쓴다.
import { area, inside, type Box, type Pt } from './geometry.ts';
import { areaText, m2, type Units } from './draw.ts';
import { checkWith, nameIn, type FloorNote, type Note } from './check.ts';
import { floorOf, kindIn, len, lies, reader, run, SIDE_NAMES, sideWalls, unit, type House, type Kind, type Opening, type Plan, type Reader, type Wall } from './plan.ts';
import { isObject, LIMIT, many, Reject, some } from './values.ts';

const n0 = (v: number) => String(Math.round(v));
export const areaOf = (cm2: number) => areaText(cm2, 'm2');

/** 화면에 나오는 이름. 없는 것이면 빈 글 */
export function nameOf(r: Reader, t: { type: Kind; id: string }): string {
  const { m } = r;
  if (kindIn(m, t.id) !== t.type) return '';
  if (t.type === 'room') return m.rooms[t.id].name;
  if (t.type === 'item') return m.items[t.id].name;
  const rooms = (wall: string) => r.roomsOf(wall).map((x) => m.rooms[x].name);
  if (t.type === 'opening') {
    const o = m.openings[t.id];
    const at = rooms(o.wall);
    const kind = { door: o.entry ? 'Entrance' : 'Door', window: 'Window', opening: 'Opening' }[o.kind];
    return at.length > 1 ? `${kind} between ${at.join(' and ')}` : at.length ? `${kind} of ${at[0]}` : kind;
  }
  const w = m.walls[t.id];
  const at = rooms(t.id);
  const kind = w.kind === 'open' ? 'Line' : 'Wall';
  return at.length > 1 ? `${kind} between ${at.join(' and ')}` : at.length ? `Outer ${kind.toLowerCase()} of ${at[0]}` : 'Short wall';
}
/** 고른 것 하나의 크기(화면의 위 줄) */
export function sizeOf(r: Reader, t: { type: Kind; id: string }, units: Units, length: (cm: number, u: Units) => string): string {
  const { m } = r;
  if (t.type === 'room') { const b = r.netBox(t.id); return `${areaText(r.size(t.id), units)}, inside ${length(b.x1 - b.x0, units)} x ${length(b.y1 - b.y0, units)}`; }
  if (t.type === 'wall') return length(len(m.walls[t.id]), units);
  if (t.type === 'opening') return length(m.openings[t.id].width, units);
  return `${length(m.items[t.id].w, units)} x ${length(m.items[t.id].d, units)}`;
}

/** 벽의 서쪽이나 북쪽 끝이 a 인가. 조작의 along 은 그 끝에서부터다 */
export const forward = (w: Wall) => { const u = unit(w); return Math.abs(u[0]) > Math.abs(u[1]) ? u[0] > 0 : u[1] > 0; };
/** 문이 달린 위치를 조작의 along 과 같게 적는다 */
function alongText(m: Plan, o: Opening): string {
  if (o.at === null) return 'center';
  const w = m.walls[o.wall];
  return `${n0(forward(w) ? o.at : len(w) - o.at)} from its ${lies(w) ? 'west' : 'north'} end`;
}
function openingText(r: Reader, id: string): string {
  const { m } = r;
  const o = m.openings[id];
  const kind = o.entry ? 'entrance' : o.slide ? 'sliding door' : o.kind;
  const more = [o.kind === 'window' ? `sill ${n0(o.sill ?? 90)}` : '', o.kind === 'door' && !o.slide ? swingText(r, id) : ''].filter(Boolean).join(', ');
  return `${id} ${kind} ${n0(o.width)} on ${o.wall}, ${alongText(m, o)}${more ? ` (${more})` : ''}`;
}
function swingText(r: Reader, id: string): string {
  const { m } = r;
  const o = m.openings[id];
  const w = m.walls[o.wall];
  const u = unit(w);
  const at = o.at ?? len(w) / 2;
  const reach = (r.thick(o.wall) / 2 + 5) * (o.side ?? 1);
  const into = r.roomAt([w.a[0] + u[0] * at - u[1] * reach, w.a[1] + u[1] * at + u[0] * reach]);
  const start = (o.hinge === 'end') !== forward(w);
  return `opens ${into ? `into ${into}` : 'outward'}, hinge at its ${start ? 'start' : 'end'}`;
}
const square = (pts: Pt[], b: Box) => Math.abs(Math.abs(area(pts)) - (b.x1 - b.x0) * (b.y1 - b.y0)) < 100;
const roomSize = (r: Reader, id: string) => { const b = r.netBox(id); return `${areaOf(r.size(id))}, inside ${n0(b.x1 - b.x0)} x ${n0(b.y1 - b.y0)} cm`; };
export const total = (r: Reader) => Object.keys(r.m.rooms).reduce((n, id) => n + m2(r.size(id)), 0);
const itemText = (m: Plan, id: string) => { const i = m.items[id]; return `${id} ${i.name} ${n0(i.w)}x${n0(i.d)} at ${i.x},${i.y}${i.turn ? ` turn ${i.turn}` : ''}${i.wall ? ` against ${i.wall}` : ''}`; };
/** 방의 둘레 안에 든 가구 */
const itemsIn = (r: Reader, id: string) => { const b = r.lineBox(id); return Object.keys(r.m.items).filter((x) => { const i = r.m.items[x]; return i.x >= b.x0 && i.x <= b.x1 && i.y >= b.y0 && i.y <= b.y1 && inside([i.x, i.y], r.line(id)); }); };
/** 방의 네 쪽에 있는 벽과 그 건너편. 예: "N w3 (r2), w9 (out)" */
function sidesText(r: Reader, id: string): string {
  const { m } = r;
  const named = new Set<string>();
  const side = SIDE_NAMES.map((d) => {
    const l = sideWalls(r, id, d);
    for (const w of l) named.add(w);
    return l.length ? `${d} ${l.map((w) => `${w}${m.walls[w].kind === 'open' ? ' no wall' : ''} (${r.roomsOf(w).find((x) => x !== id) ?? 'out'})`).join(', ')}` : '';
  }).filter(Boolean);
  const other = m.rooms[id].walls.filter((w) => !named.has(w));
  return `${side.join('; ')}${other.length ? `; also ${other.map((w) => `${w}${m.walls[w].kind === 'open' ? ' no wall' : ''} (${r.roomsOf(w).find((x) => x !== id) ?? 'out'})`).join(', ')}` : ''}`;
}
function roomLines(r: Reader, id: string, star: (id: string) => string): string[] {
  const { m } = r;
  const b = r.lineBox(id);
  const here = itemsIn(r, id);
  const shape = square(r.line(id), b) ? '' : `. Corners ${r.line(id).map((p) => `${p[0]},${p[1]}`).join(' ')}`;
  return [
    `${id} ${m.rooms[id].name}${star(id)}: ${roomSize(r, id)}, x ${b.x0} to ${b.x1}, y ${b.y0} to ${b.y1}${shape}. Walls: ${sidesText(r, id)}`,
    ...(here.length ? [`  Items: ${here.map((x) => `${itemText(m, x)}${star(x)}`).join('; ')}`] : []),
  ];
}
/** 층 하나의 글 */
export function floorLines(h: House, f: string, star: (id: string) => string = () => ''): string[] {
  const m = h.floors[f];
  const r = reader(m);
  const rooms = Object.keys(m.rooms);
  const { floor } = m;
  const out = [`${f} ${floor.name}${star(f)} (floor ${h.order.indexOf(f) + 1} of ${h.order.length}): ${many(rooms.length, 'room')}, ${total(r).toFixed(1)} m², ceiling ${floor.height}, outer walls ${floor.outer}, inner walls ${floor.inner}, passage ${floor.passage}`];
  for (const id of rooms) out.push(...roomLines(r, id, star));
  const lost = Object.keys(m.items).filter((x) => !r.roomAt([m.items[x].x, m.items[x].y]));
  if (lost.length) out.push(`Outside the rooms: ${lost.map((x) => itemText(m, x)).join('; ')}`);
  const free = Object.keys(m.walls).filter((w) => m.walls[w].free);
  if (free.length) out.push(`Short walls: ${free.map((w) => `${w} ${m.walls[w].a.join(',')} to ${m.walls[w].b.join(',')}`).join('; ')}`);
  const doors = Object.keys(m.openings);
  if (doors.length) out.push(`Doors and windows: ${doors.map((id) => `${openingText(r, id)}${star(id)}`).join('; ')}`);
  return out;
}
/** 방 하나만 읽을 때의 글 */
export function roomText(h: House, id: string, star: (id: string) => string = () => ''): string[] {
  const m = h.floors[floorOf(h, id)!];
  const r = reader(m);
  const doors = m.rooms[id].walls.flatMap((w) => r.openingsOn(w));
  return [...roomLines(r, id, star), ...(doors.length ? [`  Doors and windows: ${doors.map((x) => openingText(r, x)).join('; ')}`] : [])];
}
export const HEAD = 'Lengths are cm, x goes east, y goes south. x and y of rooms are wall center lines, areas and inside sizes are between the walls.';
export function noteLines(notes: (Note | FloorNote)[], unchecked: string[]): string[] {
  return [
    ...(notes.length ? [`To look at (${notes.length}): ${notes.slice(0, 40).map((n) => n.text).join('. ')}${notes.length > 40 ? `. And ${notes.length - 40} more` : ''}`] : []),
    ...(unchecked.length ? [`The width of the ways was not checked in ${some(unchecked, 30)}. Reading one room checks it, and the screen marks every room`] : []),
  ];
}

// --- 사람이 고른 것 ---

export const SELECTION = 'rawdev.floorplan/selection-1';
/** 한 번에 고를 수 있는 수 */
export const MOST_PICKED = 200;
/** 글에 하나하나 적는 수 */
const SHOWN = 24;
const ids = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
interface Pick { floor: string; items: { type: Kind; id: string; at: Pt | null }[]; note: { text: string; ids: string[] } | null; view: '2d' | '3d' }
/** 화면이 보낸 값. 믿지 않고 모양을 처음부터 본다 */
export function readPick(v: unknown): Pick {
  const wrong = (what: string) => new Reject('INVALID_INPUT', `The selection from the screen has a wrong ${what}, so it cannot be read. Ask the person to pick again`);
  if (!isObject(v) || v.kind !== SELECTION || !ids(v.floor)) throw wrong('floor');
  if (!Array.isArray(v.items) || !v.items.length || v.items.length > MOST_PICKED) throw wrong('list');
  const items = v.items.map((t: unknown) => {
    if (!isObject(t) || !ids(t.id) || !['wall', 'room', 'opening', 'item'].includes(t.type as string)) throw wrong('item');
    const at = Array.isArray(t.at) && t.at.length === 2 && t.at.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= LIMIT.far * 2) ? (t.at as Pt) : null;
    return { type: t.type as Kind, id: t.id, at };
  });
  const n = v.note;
  const note = isObject(n) && typeof n.text === 'string' && n.text.length <= 500 && Array.isArray(n.ids) && n.ids.every(ids) ? { text: n.text, ids: n.ids as string[] } : null;
  return { floor: v.floor, items, note, view: v.view === '3d' ? '3d' : '2d' };
}

export function describeSelection(h: House, selection: unknown): { text: string; targets: string[]; gone: string[] } {
  const p = readPick(selection);
  const m = Object.hasOwn(h.floors, p.floor) ? h.floors[p.floor] : undefined;
  const gone = p.items.map((t) => t.id).filter((id) => !m || !kindIn(m, id));
  if (!m) return { text: `The person picked ${some(gone)} on the floor ${p.floor}, which is gone now. Ask the person to pick again`, targets: [], gone };
  const r = reader(m);
  const targets = p.items.map((t) => t.id).filter((id) => kindIn(m, id));
  const out = [`Picked on floor ${p.floor} ${m.floor.name}${h.order.length > 1 ? ` (floor ${h.order.indexOf(p.floor) + 1} of ${h.order.length})` : ''}${p.view === '3d' ? ', in the 3D view' : ''}:`];
  for (const t of p.items.slice(0, SHOWN)) {
    if (!targets.includes(t.id)) { out.push(`${t.type} ${t.id}, which was removed after it was picked`); continue; }
    out.push(...partLines(r, t.id, t.at));
  }
  if (p.items.length > SHOWN) out.push(`and ${p.items.length - SHOWN} more: ${p.items.slice(SHOWN).map((t) => t.id).join(', ')}`);
  // 고른 것이 닿는 방만 다시 검사한다
  const close = new Set(targets.flatMap((id) => { const k = kindIn(m, id); if (k === 'room') return [id]; if (k === 'wall') return r.roomsOf(id); if (k === 'opening') return r.roomsOf(m.openings[id].wall); const x = r.roomAt([m.items[id].x, m.items[id].y]); return x ? [x] : []; }));
  const { notes } = checkWith(r, { only: close, budget: { left: 40_000 }, upper: h.order.indexOf(p.floor) > 0 });
  const rel = notes.filter((n) => n.ids.some((id) => targets.includes(id)));
  if (rel.length) out.push(`To look at: ${rel.map((n) => n.text).join('. ')}`);
  if (p.note) out.push(`The person clicked the notice: ${p.note.text}${notes.some((n) => n.text === p.note!.text) ? '' : ' (it may be solved by now)'}`);
  return { text: out.join('\n'), targets, gone };
}
/** 하나를 자세히 적은 글. at 은 사람이 누른 점이다 */
export function partLines(r: Reader, id: string, at: Pt | null = null): string[] {
  const kind = kindIn(r.m, id);
  return kind === 'wall' ? wallPick(r, id) : kind === 'room' ? roomPick(r, id, at) : kind === 'opening' ? openingPick(r, id) : itemPick(r, id);
}
function wallPick(r: Reader, id: string): string[] {
  const { m } = r;
  const w = m.walls[id];
  const out = [`Wall ${id}: ${n0(len(w))} cm long, ${w.kind === 'open' ? 'a line without a wall' : `${r.thick(id)} cm thick`}, from ${w.a.join(',')} to ${w.b.join(',')}. ${lies(w) ? 'It runs west to east and can move north or south' : 'It runs north to south and can move west or east'}`];
  for (const room of r.roomsOf(id)) { const side = SIDE_NAMES.find((d) => sideWalls(r, room, d).includes(id)); out.push(`  ${side ? `${side} side` : 'one side'} of ${room} ${m.rooms[room].name}: ${roomSize(r, room)}`); }
  const line = run(m, id);
  if (line.length > 1) out.push(`  In one straight line with ${line.filter((x) => x !== id).join(', ')}. They move together unless you say only: true`);
  const on = r.openingsOn(id);
  if (on.length) out.push(`  On it: ${on.map((x) => openingText(r, x)).join('; ')}`);
  const held = Object.keys(m.items).filter((x) => m.items[x].wall && line.includes(m.items[x].wall!));
  if (held.length) out.push(`  Against the line, moving with it: ${held.map((x) => nameIn(m, x)).join(', ')}`);
  return out;
}
function roomPick(r: Reader, id: string, at: Pt | null): string[] {
  const { m } = r;
  const b = r.netBox(id);
  const here = itemsIn(r, id);
  return [
    `Room ${id} ${m.rooms[id].name}: ${roomSize(r, id)}. Walls: ${sidesText(r, id)}`,
    ...(at ? [`  The person clicked the empty place at x ${n0(at[0])}, y ${n0(at[1])}: ${n0(at[0] - b.x0)} cm from the west side and ${n0(at[1] - b.y0)} cm from the north side of the room`] : []),
    ...(here.length ? [`  In it: ${here.map((x) => itemText(m, x)).join('; ')}`] : []),
  ];
}
function openingPick(r: Reader, id: string): string[] {
  const { m } = r;
  const at = r.roomsOf(m.openings[id].wall);
  return [`${m.openings[id].kind === 'window' ? 'Window' : 'Door'} ${openingText(r, id)}, ${at.length > 1 ? `between ${at.map((x) => nameIn(m, x)).join(' and ')}` : at.length ? `in the outer wall of ${nameIn(m, at[0])}` : 'on a short wall'}. The wall is ${n0(len(m.walls[m.openings[id].wall]))} cm long`];
}
function itemPick(r: Reader, id: string): string[] {
  const i = r.m.items[id];
  const room = r.roomAt([i.x, i.y]);
  return [`Item ${itemText(r.m, id)}${room ? `, in ${nameIn(r.m, room)}` : ', outside the rooms'}`];
}
