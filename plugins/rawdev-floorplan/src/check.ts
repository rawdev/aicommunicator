// 알리기만 하는 검사(draft_plugin_floorplan.md 4절). 막지 않고 화면의 느낌표와 AI 의 답에 적는다. 치수만 본 것이고 건축 기준의 검토가 아니다.
import { apart, boxOf, core, dist, inside, overlap, r1, type Box, type Pt } from './geometry.ts';
import { kindIn, reader, spot, type House, type Plan, type Reader } from './plan.ts';
import { ways, walk, type Budget, type Tight, type Way } from './passage.ts';
import { isLoose, itemCorners, lookOf, swing, toWorld, wallCorners } from './things.ts';

export type NoteCode = 'item_in_wall' | 'items_overlap' | 'door_hits' | 'doors_hit' | 'openings_overlap' | 'no_entrance' | 'no_way' | 'blocked' | 'narrow' | 'no_stairs' | 'stairs_nowhere' | 'stairs_hole';
/** 알림 하나. ids 는 관련된 것, at 은 화면에서 느낌표를 둘 점, room 은 지나갈 폭을 보다가 나온 알림이면 그 방이다 */
export interface Note { code: NoteCode; ids: string[]; text: string; at: Pt; room?: string }
export interface FloorNote extends Note { floor: string }
/** 지나갈 폭을 보지 못했거나 보다가 만 방은 unchecked 에 적는다 */
export interface Checked { notes: Note[]; unchecked: string[] }
export interface CheckOptions {
  /** 이 방들만 본다. 빼면 모두 */
  only?: Set<string>;
  /** 지나갈 폭을 보는 데 쓸 일의 양. 격리 실행기의 시간 한도 때문이다. 빼면 모두 본다 */
  budget?: Budget;
  /** 지나갈 폭은 이 방들만 본다. 나머지는 unchecked 에도 적지 않는다 */
  walk?: Set<string>;
  /** 아래층이 있는 층인가. 그러면 계단으로 들어온다 */
  upper?: boolean;
}

/** 이보다 얕게 겹친 것은 알리지 않는다(cm) */
const SLACK = 2;
/** 문짝이 이보다 적게 걸리면 알리지 않는다(cm) */
const DOOR_SLACK = 3;

export const nameIn = (m: Plan, id: string): string => {
  const k = kindIn(m, id);
  return `${id} ${k === 'room' ? m.rooms[id].name : k === 'item' ? m.items[id].name : k === 'opening' ? m.openings[id].kind : ''}`.trim();
};

export function check(m: Plan, o: CheckOptions = {}): Checked { return checkWith(reader(m), o); }
export function checkWith(r: Reader, { only, budget = { left: Infinity }, walk: just, upper = false }: CheckOptions = {}): Checked {
  const { m } = r;
  const notes: Note[] = [];
  const say = (code: NoteCode, ids: string[], text: string, at: Pt, room?: string) => { notes.push({ code, ids, text, at: [r1(at[0]), r1(at[1])], ...(room === undefined ? {} : { room }) }); };
  const nm = (id: string) => nameIn(m, id);
  const rooms = Object.keys(m.rooms).filter((id) => !only || only.has(id));
  const spans = only ? rooms.map((id) => r.lineBox(id)) : [];
  const seen = (b: Box) => !only || spans.some((s) => !apart(b, s));

  const items = Object.keys(m.items).filter((id) => !isLoose(m.items[id])).map((id) => { const q = itemCorners(m.items[id]); return { id, q, b: boxOf(q), c: [m.items[id].x, m.items[id].y] as Pt }; }).filter((x) => seen(x.b));
  const walls = Object.keys(m.walls).filter((id) => m.walls[id].kind !== 'open').map((id) => { const q = wallCorners(r, id); return { id, q, b: boxOf(q) }; }).filter((x) => seen(x.b));
  const gapsIn = openGaps(r);
  for (const x of items) {
    for (const w of walls) {
      if (apart(x.b, w.b)) continue;
      const d = overlap(x.q, w.q);
      if (d > SLACK) { say('item_in_wall', [x.id, w.id], `${nm(x.id)} goes ${Math.round(d)} cm into the wall ${w.id}`, x.c); break; }
    }
  }
  for (let a = 0; a < items.length; a += 1) {
    for (let b = a + 1; b < items.length; b += 1) {
      const [x, y] = [items[a], items[b]];
      if (apart(x.b, y.b)) continue;
      const d = overlap(x.q, y.q);
      if (d > SLACK) say('items_overlap', [x.id, y.id], `${nm(x.id)} and ${nm(y.id)} overlap by ${Math.round(d)} cm`, [(x.c[0] + y.c[0]) / 2, (x.c[1] + y.c[1]) / 2]);
    }
  }
  const swings = Object.keys(m.openings).flatMap((id) => { const q = swing(r, id); if (!q) return []; const b = boxOf(q); return seen(b) ? [{ id, q, b }] : []; });
  swings.forEach((s, k) => {
    for (const x of items) if (!apart(s.b, x.b) && overlap(s.q, x.q) > DOOR_SLACK) say('door_hits', [s.id, x.id], `${nm(s.id)} hits ${nm(x.id)} when it opens`, x.c);
    for (const t of swings.slice(k + 1)) if (!apart(s.b, t.b) && overlap(s.q, t.q) > DOOR_SLACK + 2) say('doors_hit', [s.id, t.id], `${nm(s.id)} and ${nm(t.id)} hit each other when both are open`, s.q[0]);
  });
  for (const w of walls) {
    const on = r.openingsOn(w.id);
    for (let a = 0; a < on.length; a += 1) {
      for (let b = a + 1; b < on.length; b += 1) {
        const [x, y] = [m.openings[on[a]], m.openings[on[b]]];
        if ((x.width + y.width) / 2 - dist(spot(m, x), spot(m, y)) > 1) say('openings_overlap', [on[a], on[b]], `${nm(on[a])} and ${nm(on[b])} overlap on ${w.id}`, spot(m, x));
      }
    }
  }
  const unchecked: string[] = [];
  if (!rooms.length) return { notes, unchecked };

  const first = entries(r, gapsIn, upper);
  if (!first) { say('no_entrance', [], upper ? 'There are no stairs to this floor and no door from outside' : 'There is no door from outside', core(r.line(Object.keys(m.rooms)[0]))); return { notes, unchecked }; }
  for (const room of rooms) {
    const from = first.get(room);
    if (!from) { say('no_way', [room], `There is no way into ${nm(room)}`, core(r.line(room))); continue; }
    const gaps = gapsIn(room);
    if (just ? !just.has(room) : plain(r, room, gaps)) continue;
    const p = walk(r, room, gaps, from, budget);
    if (!p) { unchecked.push(room); continue; }
    if (p.shut) { const d = gaps.find((x) => dist(x.c, from) < 1); say('blocked', [...(d ? [d.id] : []), room], `Furniture stands in the way where you come into ${nm(room)}`, from, room); continue; }
    const tell = (id: string, w: Tight) => {
      if (w.width >= m.floor.passage - 1 || notes.some((n) => n.code === 'narrow' && dist(n.at, w.at) < 40)) return;
      const by = [...new Set(w.between)];
      say('narrow', [id, ...by.filter((x) => x !== id)], `The way to ${nm(id)} in ${nm(room)} is only ${w.width} cm wide${by.length > 1 ? `, between ${by.map(nm).join(' and ')}` : by.length ? `, next to ${nm(by[0])}` : ''}`, w.at, room);
    };
    for (const x of gaps) {
      if (budget.left < 0 || dist(x.c, from) < 1) continue;
      const w = p.to(x.c);
      if (w) tell(x.id, w); else say('blocked', [x.id, room], `Furniture blocks the way to ${nm(x.id)} in ${nm(room)}`, x.c, room);
    }
    for (const { id, q } of p.here) {
      if (budget.left < 0 || lookOf(m.items[id]) === 'stairs') continue;
      const w = p.beside(q);
      if (w) tell(id, w); else say('blocked', [id, room], `There is no way to ${nm(id)} in ${nm(room)}`, [m.items[id].x, m.items[id].y], room);
    }
    if (budget.left < 0) unchecked.push(room);
  }
  return { notes, unchecked };
}

/** 방마다 나가는 곳을 한 번만 구한다 */
function openGaps(r: Reader): (room: string) => Way[] {
  const got = new Map<string, Way[]>();
  return (room) => { let v = got.get(room); if (!v) { v = ways(r, room); got.set(room, v); } return v; };
}

/** 좁은 곳이 있을 수 없는 방인가: 네모이고 안에 막는 것이 없고, 방과 문이 모두 기준보다 넓다 */
function plain(r: Reader, room: string, gaps: Way[]): boolean {
  const { m } = r;
  const pts = r.net(room);
  const b = r.netBox(room);
  const least = m.floor.passage - 1;
  if (pts.length !== 4 || Math.min(b.x1 - b.x0, b.y1 - b.y0) < least || gaps.some((x) => x.w < least)) return false;
  if (Math.abs(r.size(room) - (b.x1 - b.x0) * (b.y1 - b.y0)) > 100) return false;
  for (const id in m.items) if (!isLoose(m.items[id]) && !apart(boxOf(itemCorners(m.items[id])), b)) return false;
  for (const id in m.walls) if (m.walls[id].free && m.walls[id].kind !== 'open' && !apart(boxOf(wallCorners(r, id)), b)) return false;
  return true;
}

/** 방마다 처음 들어오는 점. 현관(위층이면 계단)에서 방을 따라가고, 거기서 닿지 않는 방은 자기 바깥문으로 들어온다. 들어올 곳이 하나도 없으면 null */
function entries(r: Reader, gapsIn: (room: string) => Way[], upper: boolean): Map<string, Pt> | null {
  const { m } = r;
  const first = new Map<string, Pt>();
  const follow = (room: string, at: Pt) => {
    if (first.has(room)) return;
    first.set(room, at);
    const todo = [room];
    for (const x of todo) for (const g of gapsIn(x)) if (g.to && !first.has(g.to)) { first.set(g.to, g.c); todo.push(g.to); }
  };
  const outside = Object.keys(m.rooms).flatMap((room) => gapsIn(room).filter((g) => g.to === null && !g.line).map((g) => ({ room, g })));
  if (upper) climb(r, follow);
  for (const { room, g } of outside) if (m.openings[g.id]?.entry) follow(room, g.c);
  for (const { room, g } of outside) follow(room, g.c);
  if (!upper && !first.size) climb(r, follow);
  // 벽이 없는 바깥 경계(발코니, 필로티)는 다른 곳이 없을 때만 들어오는 곳으로 본다
  if (!first.size) for (const room in m.rooms) for (const g of gapsIn(room)) if (g.to === null) follow(room, g.c);
  return first.size ? first : null;
}
/** 계단의 위쪽 끝에서 내려서는 점. 끝이 벽이면 옆으로 내려선다 */
function climb(r: Reader, follow: (room: string, at: Pt) => void): void {
  for (const i of Object.values(r.m.items)) {
    if (lookOf(i) !== 'stairs') continue;
    for (const p of [[0, -i.d / 2 - 35], [i.w / 2 + 35, -i.d / 2 + 25], [-i.w / 2 - 35, -i.d / 2 + 25]] as Pt[]) {
      const at = toWorld(i, p);
      const room = r.roomAt(at);
      if (!room || !inside(at, r.net(room))) continue;
      follow(room, at);
      break;
    }
  }
}

/** 이웃한 층 사이에서 계단이 맞는지 */
export function stairNotes(h: House): FloorNote[] {
  const out: FloorNote[] = [];
  h.order.slice(0, -1).forEach((f, k) => {
    const up = h.order[k + 1];
    const [m, n] = [h.floors[f], h.floors[up]];
    if (!Object.keys(m.rooms).length || !Object.keys(n.rooms).length) return;
    const on = (p: Plan) => Object.keys(p.items).filter((id) => lookOf(p.items[id]) === 'stairs');
    const here = on(m);
    if (!here.length) { out.push({ floor: f, code: 'no_stairs', ids: [f], text: `There are no stairs from ${m.floor.name} to ${n.floor.name}`, at: core(reader(m).line(Object.keys(m.rooms)[0])) }); return; }
    const above = reader(n);
    for (const id of here) {
      const i = m.items[id];
      const room = above.roomAt([i.x, i.y]);
      if (!room) { out.push({ floor: f, code: 'stairs_nowhere', ids: [id], text: `The stairs ${id} come up where ${n.floor.name} has no room`, at: [i.x, i.y] }); continue; }
      const near_ = on(n).map((x) => n.items[x]).sort((a, b) => dist([a.x, a.y], [i.x, i.y]) - dist([b.x, b.y], [i.x, i.y]))[0];
      const off = near_ ? Math.round(dist([near_.x, near_.y], [i.x, i.y])) : null;
      if (off === null || off > 200) out.push({ floor: up, code: 'stairs_hole', ids: [room], text: `${n.floor.name} does not show the stairs ${id} coming up in ${nameIn(n, room)}. Put an item named Stairs at the same place`, at: [i.x, i.y] });
      else if (off > 30) out.push({ floor: up, code: 'stairs_hole', ids: [room], text: `The stairs of ${m.floor.name} and ${n.floor.name} are ${off} cm apart`, at: [near_.x, near_.y] });
    }
  });
  return out;
}

/** 건물 전체의 알림. 화면은 모두 보고, 논리는 budget 으로 일의 양을 줄인다 */
export function checkHouse(h: House, { budget, floors = h.order }: { budget?: Budget; floors?: string[] } = {}): { notes: FloorNote[]; unchecked: string[] } {
  const notes: FloorNote[] = [];
  const unchecked: string[] = [];
  for (const f of floors) {
    const got = check(h.floors[f], { budget, upper: h.order.indexOf(f) > 0 });
    for (const n of got.notes) notes.push({ floor: f, ...n });
    unchecked.push(...got.unchecked);
  }
  return { notes: [...notes, ...stairNotes(h).filter((n) => floors.includes(n.floor))], unchecked };
}
