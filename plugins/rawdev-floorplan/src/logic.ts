// 평면도의 논리(docs/ko/history/draft_plugin_floorplan.md). QuickJS 안에서 돌아가는 순수 함수들이다. rawdev 의 개인 플러그인이고 공식 플러그인이 아니다.
// 벽과 방을 record 로 두고, 이웃한 방은 같은 벽을 가리킨다. 그래서 벽을 옮기면 양쪽 방과 문과 붙은 가구가 함께 바뀐다(walls.ts).
// 화면과 AI 의 그림과 저장한 파일이 같은 코드(draw.ts)로 그린다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection: 화면이 보낸 고른 것(rawdev.floorplan/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput: 층마다의 그림(svg)과 혼자 열리는 쪽(html).
// - readContent: 층의 글, three.js storyboard 의 코드, openPlan3D 의 JSON.
import type { CallContext, Description, PlanResult, PluginLogic, ProjectFail, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { PendingChange, RecordValue, Scope } from '@aic/protocol';
import { check, checkHouse, checkWith, nameIn, type FloorNote } from './check.ts';
import { areaText } from './draw.ts';
import { changesOf, FORMATS, modelOf, PREFIX, recordProblem, refsOf, TYPES, type Model, type OutputContent, type Type } from './model.ts';
import { operate, OPERATIONS } from './ops.ts';
import { floorOf, kindIn, reader, SIDE_NAMES, type House } from './plan.ts';
import { called, ITEM_FIELDS } from './place.ts';
import { readContent, renderOutput, VIEWS } from './render.ts';
import { describeSelection, floorLines, HEAD, noteLines, partLines, roomText, total } from './say.ts';
import { LOOK_NAMES } from './things.ts';
import { bad, got, LIMIT, many, missing, objectInput, oneOf, onlyKeys, Reject, some } from './values.ts';
import { broken, type Mint } from './walls.ts';

export const PACKAGE_ID = 'rawdev.floorplan';
export const VERSION = '0.1.1';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Floor Plan';

type S = StateSnapshot;

// --- 조작 ---

/** 조작이 만드는 주된 것. AI 가 준 이름(as)은 그 종류의 첫 record 가 갖는다 */
const MAKES: Record<string, string> = { 'plan.draw': 'f', 'rooms.add': 'r', 'openings.add': 'd', 'items.add': 'i', 'wall.add': 'w' };
/** 답에 적는 새 알림의 수 */
const NEWS = 12;

function plan(s: S, op: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): PlanResult {
  const input = op.input ?? {};
  if (op.op === 'output.add') return addOutput(s, op.as ?? `$~${ctx.stepIndex}.0`, objectInput(input, 'output.add'));
  if (op.op === 'output.remove') return dropOutput(s, objectInput(input, 'output.remove'));
  const { house } = modelOf(s);
  let named = op.as;
  let n = 0;
  const mint: Mint = (prefix, main) => {
    if (named && prefix === MAKES[op.op] && (main || prefix !== 'w')) { const id = named; named = undefined; return id; }
    let id: string;
    do { id = `$~${ctx.stepIndex}.${n}`; n += 1; } while (ctx.tempNames.includes(id));
    return id;
  };
  if (op.as && !MAKES[op.op]) throw bad(`${op.op} makes nothing new to name. Leave as out`);
  const done = operate(house, op.op, input, mint);
  const changes = changesOf(house, done.house);
  const news = done.fresh.slice(0, NEWS).map((x) => x.text);
  const summary = [
    done.text,
    ...(news.length ? [`New to look at: ${news.join('; ')}${done.fresh.length > NEWS ? `; and ${done.fresh.length - NEWS} more` : ''}`] : []),
    ...(done.unchecked.length ? [`The width of the ways was not checked in ${some(done.unchecked)}. Read the room with read_concept to check it`] : []),
  ].join('. ');
  if (!changes.length) throw new Reject('INVALID_STATE', `${done.text}. Nothing is different from before`);
  return { changes, summary };
}
function addOutput(s: S, id: string, o: Record<string, unknown>): PlanResult {
  onlyKeys(o, ['file', 'format', 'name'], 'output.add');
  const { file } = o;
  if (typeof file !== 'string' || !/^file-\d+$/.test(file)) throw bad(`file is the id of a file in this work, such as file-3. Got: ${got(file)}`);
  if (s.files && !s.files[file]) throw missing(`There is no file ${file} in this work`);
  const format = oneOf(o.format, FORMATS, 'format');
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 200) : s.files?.[file]?.fileName ?? file;
  const same = modelOf(s).outputs;
  if (same.length >= LIMIT.outputs) throw new Reject('RESOURCE_LIMIT', `A plan keeps at most ${LIMIT.outputs} saved files. Take some out with output.remove`);
  return { changes: [{ id, type: 'output', after: { file, format, name } satisfies OutputContent, prefix: PREFIX.output }], summary: `Kept ${name} (${file}) with the plan` };
}
function dropOutput(s: S, o: Record<string, unknown>): PlanResult {
  onlyKeys(o, ['id'], 'output.remove');
  const r = typeof o.id === 'string' && Object.hasOwn(s.records, o.id) ? s.records[o.id] : undefined;
  if (r?.type !== 'output') throw missing(`There is no saved file ${got(o.id)}`);
  return { changes: [{ id: r.id, type: 'output', after: null }], summary: `Took ${(r.content as OutputContent).name} out of the saved files. The file stays in the work` };
}

// --- 검사 ---

/** 조작은 벽과 방을 스스로 맞춘다. 여기서는 합치기나 되돌리기로 온 것까지 본다 */
function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => { out.push({ level: 'error', code, record, message }); };
  const { records } = candidate;
  const now = changed.flatMap((id) => (records[id] ? [records[id]] : []));
  for (const r of now) { const p = recordProblem(r); if (p) err(r.id, 'bad_record', `${r.type} ${r.id} is not valid: ${p}`); }
  if (out.length) return out;
  const gone = new Set(changed.filter((id) => !records[id]));
  const floor = (r: RecordValue) => (r.type === 'floor' ? r.id : (r.content as { floor?: string }).floor);
  // 바뀐 것이 있는 층만 본다. 지워진 것이 있으면 그것을 가리키는 record 가 남았는지 모두 본다
  for (const r of gone.size ? Object.values(records) : now) {
    for (const ref of refsOf(r)) {
      const to = records[ref.to];
      if (to?.type !== ref.kind) err(r.id, 'dangling_ref', `${r.type} ${r.id} points to the ${ref.kind} ${ref.to}, which does not exist`);
      else if (ref.kind === 'wall' && floor(to) !== floor(r)) err(r.id, 'other_floor', `${r.type} ${r.id} and the wall ${ref.to} are on different floors`);
    }
  }
  if (out.length) return out;
  const { house } = modelOf(candidate);
  for (const f of new Set(now.map(floor))) {
    const m = f === undefined ? undefined : house.floors[f];
    if (!m) continue;
    const why = broken(m);
    if (why) err(f!, 'bad_shape', `On ${m.floor.name}, ${why}`);
    for (const k of ['rooms', 'items', 'openings', 'walls'] as const) { const n = Object.keys(m[k]).length; if (n > LIMIT[k]) err(f!, `too_many_${k}`, `${m.floor.name} can have ${LIMIT[k]} ${k} (there would be ${n})`); }
  }
  if (house.order.length > LIMIT.floors) err(house.order[0], 'too_many_floors', `A plan can have ${LIMIT.floors} floors (there would be ${house.order.length})`);
  return out;
}

// --- 읽기 ---

/** 방, 문, 가구가 이보다 많은 건물은 전체를 읽을 때 방의 목록만 준다 */
const LONG = 400;
/** 전체를 읽을 때 알림을 볼 방과 가구의 수. 넘는 층은 그 층을 읽을 때 본다 */
const LOOKED = 700;
const weight = (m: House['floors'][string]) => Object.keys(m.rooms).length + Object.keys(m.items).length;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star = (id: string) => (starred.has(id) ? ' *' : '');
  const m = modelOf(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  return ids.length ? part(s, m, [...new Set(ids)], star) : whole(m, star);
}
function whole({ house, outputs }: Model, star: (id: string) => string): ProjectResult {
  const json = { version: 1, house, outputs };
  const label = 'The whole building';
  const saved = outputs.length ? [`Saved files: ${some(outputs.map((o) => `${o.id} ${o.name} ${o.format} ${o.file}`), 20)}`] : [];
  if (!house.order.length) return { text: ['Nothing is drawn yet. Draw a floor with plan.draw.', ...saved].join('\n'), json, scopeLabel: label };
  let seen = 0;
  const floors = house.order.filter((f, k) => { seen += weight(house.floors[f]); return !k || seen <= LOOKED; });
  const { notes, unchecked } = checkHouse(house, { budget: { left: 80_000 }, floors });
  const long = house.order.reduce((n, f) => n + weight(house.floors[f]) + Object.keys(house.floors[f].openings).length, 0) > LONG;
  const lines = long ? [...house.order.flatMap((f) => outline(house, f, star)), `This is a short list, because the plan is large. Read one floor or one room with the scope: { "target": "${house.order[0]}" }`] : house.order.flatMap((f) => floorLines(house, f, star));
  const rest = house.order.filter((f) => !floors.includes(f));
  if (rest.length) lines.push(`Not looked for notices on ${rest.join(', ')}. Reading the floor does it`);
  return { text: [HEAD, ...lines, ...floorNotes(house, notes, unchecked), ...saved].join('\n'), json, scopeLabel: label };
}
/** 큰 건물의 짧은 목록 */
function outline(h: House, f: string, star: (id: string) => string): string[] {
  const r = reader(h.floors[f]);
  const { m } = r;
  return [
    `${f} ${m.floor.name}${star(f)} (floor ${h.order.indexOf(f) + 1} of ${h.order.length}): ${many(Object.keys(m.rooms).length, 'room')}, ${total(r).toFixed(1)} m², ${many(Object.keys(m.openings).length, 'door or window', 'doors and windows')}, ${many(Object.keys(m.items).length, 'item')}`,
    `  ${Object.keys(m.rooms).map((id) => `${nameIn(m, id)}${star(id)} ${areaText(r.size(id), 'm2')}`).join(', ') || 'no rooms'}`,
  ];
}
/** 층이 여럿이면 알림 앞에 층의 이름을 적는다 */
function floorNotes(h: House, notes: FloorNote[], unchecked: string[]): string[] {
  if (h.order.length < 2) return noteLines(notes, unchecked);
  return noteLines(notes.map((n) => ({ ...n, text: `${h.floors[n.floor].floor.name}: ${n.text}` })), unchecked);
}
function part(s: S, { house, outputs }: Model, ids: string[], star: (id: string) => string): ProjectResult {
  const records = new Set<string>();
  const lines = [HEAD];
  const notes: FloorNote[] = [];
  const unchecked: string[] = [];
  const budget = { left: 160_000 };
  for (const id of ids) {
    const type = Object.hasOwn(s.records, id) ? (s.records[id].type as Type) : undefined;
    if (!type || !TYPES.includes(type)) throw missing(`There is no ${got(id)} in this plan. A scope is the id of a floor, a room, a wall, a door, a window or an item, such as "${house.order[0] ?? 'f1'}"`);
    records.add(id);
    if (type === 'output') { const o = outputs.find((x) => x.id === id)!; lines.push(`Saved file ${id}: ${o.name}, ${o.format}, ${o.file}`); continue; }
    const f = floorOf(house, id)!;
    const m = house.floors[f];
    const r = reader(m);
    const upper = house.order.indexOf(f) > 0;
    if (type === 'floor') {
      lines.push(...floorLines(house, f, star));
      for (const k of ['rooms', 'walls', 'openings', 'items'] as const) for (const x in m[k]) records.add(x);
      const seen = check(m, { budget, upper });
      notes.push(...seen.notes.map((n) => ({ floor: f, ...n })));
      unchecked.push(...seen.unchecked);
    } else if (type === 'room') {
      lines.push(...roomText(house, id, star));
      for (const w of m.rooms[id].walls) { records.add(w); for (const d of r.openingsOn(w)) records.add(d); }
      for (const i in m.items) if (r.roomAt([m.items[i].x, m.items[i].y]) === id) records.add(i);
      const seen = checkWith(r, { only: new Set([id]), budget, upper });
      notes.push(...seen.notes.map((n) => ({ floor: f, ...n })));
      unchecked.push(...seen.unchecked);
    } else lines.push(...partLines(r, id));
  }
  const label = (id: string) => { const f = floorOf(house, id); return !f ? `saved file ${id}` : f === id ? house.floors[f].floor.name : called(reader(house.floors[f]), id); };
  const seen = new Set<string>();
  const once = notes.filter((n) => { const k = `${n.code} ${n.ids.join(' ')}`; return !seen.has(k) && seen.add(k); });
  return {
    text: [...lines, ...floorNotes(house, once, [...new Set(unchecked)])].join('\n'),
    json: { version: 1, records: Object.fromEntries(ids.map((id) => [id, { type: s.records[id].type, ...(s.records[id].content as object) }])) },
    scopeLabel: ids.length === 1 ? label(ids[0]) : `${ids.length} parts of the plan`,
    records: [...records],
  };
}

// --- 설명 ---

const ROOMS = '[{ name, x, y, w, d }]. x and y are the north-west corner, w goes east, d goes south, on wall center lines. Another shape: { name, points: [[x, y], ...] } going around the room. Also use (what it is for) and color "#e9ede4"';
const FLOOR = 'Floor id or name. Can be left out when there is one floor';
const PLACE = {
  between: '["Hall", "Living"]: on the wall the two rooms share, the longest one when there are more. side picks another. A door opens into the second room',
  room: 'Room id or name, with side', side: `${SIDE_NAMES.join(', ')} side of the room, or of the first room of between`, wall: 'Or the wall id',
  along: '"center" (the default), "start", "end", or cm from the west or north end of that wall to the middle of the door',
};
const OPENING = {
  kind: 'door, window, or opening (a gap without a door)', ...PLACE, width: 'cm. 80 for a door, 150 for a window when left out', hinge: 'start or end: which side of the door the hinge is on, west or north is the start',
  into: 'The room it opens into', slide: 'true for a sliding door', entry: 'true for the front door of the building', height: 'cm', sill: 'cm from the floor to a window',
};
const ITEM = {
  name: 'Name. Common names such as Sofa, Double bed, Desk, Fridge, Toilet, Stairs get their own picture', w: 'cm, along its back', d: 'cm, front to back', room: 'Room id or name, with against', against: `${SIDE_NAMES.join(', ')} wall of the room, or a wall id. Its back goes to the wall`,
  along: '"center", "start", "end" or cm from the west or north corner', gap: 'cm between the wall and its back', x: 'Or its middle', y: 'and', turn: 'degrees clockwise. 0 looks south', h: 'Height in cm', kind: `The picture, when the name does not say it: ${LOOK_NAMES.join(', ')}`, loose: 'true for a thing people push aside, such as a chair. It is left out of the checks',
};
const list = (o: Record<string, string>) => `[{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('; ')} }]`;
const SETTINGS = { name: 'Name of the floor', position: 'Its place from the bottom, 1 is the lowest', height: 'Ceiling, 240 cm when left out', outer: 'Thickness of outer walls, 20', inner: 'Thickness of inner walls, 12', passage: 'Width people need to pass, 60. The checks use it' };

const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  markGuide: 'Plain text.',
  aiGuide: [
    'A floor plan of a house, a flat, an office or a shop, for talking about the layout. You draw it. The person looks at it in 2D and 3D, picks a wall, a door, an item, a room or an empty place, and says what to change. The person cannot draw or drag things. This is a personal plugin by rawdev, not an official AIC plugin.',
    'Units and directions: every length is in cm. x goes east (right), y goes south (down), so north is up. Put the north-west corner of the building at 0, 0.',
    'Rooms are drawn on the center lines of the walls. Rooms next to each other must share the same line: if Living is x 0, w 500, the room east of it starts at x 500. Do not leave a gap for the wall. Two rooms that touch get one wall together, so when that wall moves both rooms change. The area is measured inside the walls, so it is a little smaller than w times d.',
    'New floor: one plan.draw with all rooms, then doors, windows and items in the same call. Plan the numbers first so the rooms fill the outline without holes. Ask the person for the total size and the number of rooms if you do not know them. Example sizes: bedroom 320 x 360, bathroom 180 x 240, hall 120 wide, stairs 100 x 300, door 80, front door 100.',
    'Changes: send only what changes. "Make the kitchen 30 cm wider to the east" is wall.move { room: "Kitchen", side: "east", by: 30 }. The room on the other side gets smaller by itself, and doors, windows and the items against the wall follow. Walls in one straight line move together. Do not draw the floor again for a small change.',
    'Picked things come with their ids, sizes and what is on the other side. Ids never change. Names work too when only one room has that name.',
    'A change that cannot be is refused, and nothing changes. The answer says how far it can go. Tell the person that and ask, do not force it in another way.',
    'After a change, the answer lists what is new to look at: a door that hits a desk, a place too narrow to pass, stairs that do not line up. The screen shows a mark there. Tell the person about each one in plain words and offer a fix. You may leave it if the person says so.',
    'These checks only compare sizes. They are not a review of building codes, structure, fire safety, light or accessibility, and the plan is not a drawing to build from. Say so when the person asks whether it is safe or allowed. An architect has to check it.',
    'More floors: one plan.draw for each, with another name, over the same outline. Put an item named Stairs at the same x, y, w, d on both floors. Stairs go up toward their back: with turn 0 that is north.',
    'Use read_image to look at your work: { "floor": "f1", "marks": true } or { "room": "r3" }. read_concept with a floor or room as the scope gives the numbers.',
    'For a 3D scene in the three.js storyboard plugin, read_content { "as": "storyboard" } gives code for its model.add. For the openPlan3D program, read_content { "as": "openplan3d" }, or the person saves it from the Save menu. Both are copies.',
    'A room, a wall or an item can be linked to records on other screens of this work with core.link.add, for example a room to the story scene that happens there.',
  ].join('\n'),
  operations: [
    {
      op: 'plan.draw', summary: 'Draw a floor: rooms, doors, windows and items in one call',
      input: { ...SETTINGS, rooms: ROOMS, open: '[["Living", "Kitchen"]]: rooms with no wall between them', doors: list(OPENING), windows: 'The same fields as doors', items: list(ITEM), floor: 'With replace, the floor to draw again', replace: 'true throws away what is on that floor' },
      example: { op: 'plan.draw', as: '$ground', input: { name: 'Ground floor', rooms: [{ name: 'Living', x: 0, y: 0, w: 500, d: 420 }, { name: 'Kitchen', x: 500, y: 0, w: 300, d: 420 }, { name: 'Hall', x: 0, y: 420, w: 600, d: 150 }, { name: 'Bath', x: 600, y: 420, w: 200, d: 150 }], open: [['Living', 'Kitchen']], doors: [{ room: 'Hall', side: 'west', entry: true }, { between: ['Hall', 'Living'], along: 120 }, { between: ['Hall', 'Bath'], width: 70 }], windows: [{ room: 'Living', side: 'north', width: 200 }], items: [{ name: 'Sofa', room: 'Living', against: 'west', w: 210, d: 90 }, { name: 'Table', x: 620, y: 200, w: 140, d: 80 }] } },
    },
    { op: 'wall.move', input: { room: 'Room id or name, with side. A positive by makes the room larger', side: SIDE_NAMES.join(', '), wall: 'Or the wall id, with toward', toward: SIDE_NAMES.join(', '), by: 'cm', only: 'true moves only this wall and not the whole straight line', floor: FLOOR }, summary: 'Move a wall. The rooms on both sides, the doors, the windows and the items against it follow', example: { op: 'wall.move', input: { wall: 'w4', toward: 'east', by: 30 } } },
    { op: 'wall.set', input: { wall: 'Wall id', kind: '"open" takes the wall away but keeps two rooms, "wall" puts it back', thick: 'cm, or null for the thickness of the floor' }, summary: 'Take a wall away, put it back, or change its thickness', example: { op: 'wall.set', input: { wall: 'w4', kind: 'open' } } },
    { op: 'wall.add', input: { floor: FLOOR, from: '[x, y]', to: '[x, y]', thick: 'cm' }, summary: 'Add a short wall that does not make a room, such as a half wall', example: { op: 'wall.add', input: { from: [200, 0], to: [200, 120] } } },
    { op: 'rooms.add', input: { floor: FLOOR, rooms: ROOMS }, summary: 'Add rooms next to the others, or cut one out of a room', example: { op: 'rooms.add', input: { rooms: [{ name: 'Storage', x: 0, y: 420, w: 150, d: 150 }] } } },
    { op: 'room.set', input: { room: 'Room id or name', name: 'New name', use: 'What it is for, or null', color: '"#e9ede4", or null', floor: FLOOR }, summary: 'Change the name, the use or the color of a room', example: { op: 'room.set', input: { room: 'r3', name: 'Study' } } },
    { op: 'rooms.merge', input: { keep: 'The room that stays', join: 'The room that becomes part of it', floor: FLOOR }, summary: 'Join two rooms into one. Doors between them go away', example: { op: 'rooms.merge', input: { keep: 'r1', join: 'r2' } } },
    { op: 'room.remove', input: { room: 'Room id or name', floor: FLOOR }, summary: 'Remove a room with the items in it. Its place becomes outside', example: { op: 'room.remove', input: { room: 'r5' } } },
    { op: 'openings.add', input: { floor: FLOOR, openings: list(OPENING) }, summary: 'Add doors, windows and gaps', example: { op: 'openings.add', input: { openings: [{ kind: 'window', room: 'Bath', side: 'east', width: 60, sill: 140 }] } } },
    { op: 'opening.set', input: { opening: 'Id of the door or window', flip: 'true opens it to the other side', ...OPENING }, summary: 'Change or move a door or a window', example: { op: 'opening.set', input: { opening: 'd2', hinge: 'end', flip: true } } },
    { op: 'items.add', input: { floor: FLOOR, items: list(ITEM) }, summary: 'Add furniture and other things, at their real size', example: { op: 'items.add', input: { items: [{ name: 'Desk', room: 'Study', against: 'north', w: 140, d: 70 }] } } },
    { op: 'item.set', input: { item: 'Item id', ...Object.fromEntries(ITEM_FIELDS.map((k) => [k, ITEM[k]])) }, summary: 'Change, move or turn an item', example: { op: 'item.set', input: { item: 'i3', against: 'east', along: 'end' } } },
    { op: 'remove', input: { ids: 'Ids of doors, windows, items and short walls of one floor' }, summary: 'Remove doors, windows, items and short walls', example: { op: 'remove', input: { ids: ['i3', 'd5'] } } },
    { op: 'floor.set', input: { floor: FLOOR, ...SETTINGS }, summary: 'Change the name, the place or the sizes of a floor', example: { op: 'floor.set', input: { floor: 'f1', height: 260, passage: 70 } } },
    { op: 'floor.remove', input: { floor: 'Floor id or name' }, summary: 'Remove a floor with everything on it', example: { op: 'floor.remove', input: { floor: 'f2' } } },
    { op: 'output.add', input: { file: 'File id such as file-3, already in this work', format: FORMATS.join(', '), name: 'Name' }, summary: 'Keep a saved file with the plan. The screen does this when the person saves', example: { op: 'output.add', input: { file: 'file-3', format: 'openplan3d', name: 'Home.openplan3d.json' } } },
    { op: 'output.remove', input: { id: 'Output id' }, summary: 'Take a file out of the saved files. The file stays in the work', example: { op: 'output.remove', input: { id: 'ex1' } } },
  ],
  views: VIEWS,
};
/** 설명에 적은 조작과 있는 조작이 같은지 시험이 본다 */
export const DESCRIBED = DESCRIPTION.operations.map((o) => o.op);
export const KNOWN = [...OPERATIONS, 'output.add', 'output.remove'];

// --- 계약 ---

const run = <T>(f: () => T): T | ProjectFail => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize: () => [],
  plan: (state, op, ctx) => run(() => plan(state, op, ctx)),
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Floor Plan does not make text output for the AI to rewrite. It gives svg and html, and read_content gives the plan in other forms' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = Object.hasOwn(state.records, target.id) ? state.records[target.id] : undefined;
    if (!r || !TYPES.includes(r.type as Type)) return { found: false };
    if (r.type === 'output') return { found: true, label: `file ${(r.content as OutputContent).name}` };
    if (r.type === 'floor') return { found: true, label: `floor ${(r.content as { name: string }).name}` };
    const { house } = modelOf(state);
    const f = floorOf(house, r.id);
    return f && kindIn(house.floors[f], r.id) ? { found: true, label: called(reader(house.floors[f]), r.id) } : { found: true, label: r.id };
  },
  describeSelection: (state, input) => run(() => describeSelection(modelOf(state).house, input?.selection)),
  renderOutput: (state, req) => run(() => renderOutput(modelOf(state).house, req)),
  readContent: (state, req) => run(() => readContent(modelOf(state).house, req)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
