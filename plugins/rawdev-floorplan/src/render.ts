// AI 가 보는 그림과 저장하는 파일(renderOutput), AI 가 읽는 내용(readContent). 사람 화면이 닫혀 있어도 된다.
import { htmlPage, htmlText } from '@aic/plugin-sdk/html-page';
import { htmlPicturePart } from '@aic/plugin-sdk/html-picture';
import type { ProjectFail } from '@aic/plugin-sdk';
import type { PluginContent, PluginOutput } from '@aic/protocol';
import { r1, type Box } from './geometry.ts';
import { checkWith } from './check.ts';
import { esc, picture, UNITS, type Units } from './draw.ts';
import { openPlan3D, stage } from './export.ts';
import { floorOf, reader, type House, type Plan } from './plan.ts';
import { roomIn } from './place.ts';
import { arrivals } from './things.ts';
import { floorLines, HEAD, noteLines, roomText } from './say.ts';
import { bad, boolInput, got, LIMIT, listInput, many, missing, oneOf, onlyKeys, Reject } from './values.ts';

export const VIEWS = [
  { summary: 'One floor of the picture. Without a view every floor is in it', input: { floor: 'Floor id or name', marks: 'true shows an orange mark where something needs a look', units: 'm2, pyeong or ft' }, example: { floor: 'f1', marks: true } },
  { summary: 'One room, large', input: { room: 'Room id, or a name with floor' }, example: { room: 'r3', marks: true } },
  { summary: 'For read_content: the plan in another form. storyboard is code for model.add of the three.js storyboard, openplan3d is a project file of openPlan3D', input: { as: 'text (the default), storyboard or openplan3d', rooms: 'For storyboard: a list of room ids, when the whole floor is too long' }, example: { as: 'storyboard', floor: 'f1' } },
];
type View = Record<string, unknown>;

function floorIn(h: House, v: unknown): string {
  const f = typeof v === 'string' ? h.order.find((x) => x === v) ?? h.order.find((x) => h.floors[x].floor.name === v.trim()) : undefined;
  if (!f) throw missing(`There is no floor ${got(v)}. Floors: ${h.order.map((x) => `${x} ${h.floors[x].floor.name}`).join(', ')}`);
  return f;
}
function roomOf(h: House, v: unknown, floor: string | null): { f: string; id: string } {
  if (floor) return { f: floor, id: roomIn(h.floors[floor], v, 'room') };
  const f = typeof v === 'string' ? floorOf(h, v) : undefined;
  if (f && Object.hasOwn(h.floors[f].rooms, v as string)) return { f, id: v as string };
  const named = h.order.filter((x) => Object.values(h.floors[x].rooms).some((r) => r.name === v));
  if (named.length === 1) return { f: named[0], id: roomIn(h.floors[named[0]], v, 'room') };
  throw missing(named.length ? `${named.length} floors have a room named ${got(v)}. Add floor to the view` : `There is no room ${got(v)}. read_concept gives the ids`);
}
function unitsIn(v: unknown): Units { return v === undefined ? 'm2' : oneOf(v, UNITS, 'units'); }

/** 그림 하나가 너무 커지거나 오래 걸리지 않게 하는 한도. 방과 가구를 더한 수다 */
const DRAWN = 450;
const weight = (m: Plan) => Object.keys(m.rooms).length + Object.keys(m.items).length;
interface Drawn { title: string; svg: string; width: number; height: number }
function drawFloor(h: House, f: string, o: { room?: string; marks: boolean; units: Units }): Drawn {
  const m = h.floors[f];
  const k = h.order.indexOf(f);
  const r = reader(m);
  let region: Box | null = null;
  if (o.room) region = r.lineBox(o.room);
  const notes = o.marks ? checkWith(r, { only: o.room ? new Set([o.room]) : undefined, budget: { left: 60_000 }, upper: k > 0 }).notes : [];
  const made = picture(m, { units: o.units, region, marks: notes.map((n) => n.at), below: k > 0 && !o.room ? h.floors[h.order[k - 1]] : null });
  return { title: o.room ? `${m.rooms[o.room].name}, ${m.floor.name}` : m.floor.name, ...made };
}

export function renderOutput(h: House, req: { format: string; revision: string; view?: View }): PluginOutput | ProjectFail {
  if (req.format !== 'svg' && req.format !== 'html') return { error: 'UNSUPPORTED_CAPABILITY', summary: `Floor Plan makes svg and html (png is made from svg). It does not make ${req.format}` };
  const view = req.view ?? {};
  onlyKeys(view, ['floor', 'room', 'marks', 'units'], 'The view of a picture');
  const marks = view.marks === undefined ? false : boolInput(view.marks, 'marks');
  const units = unitsIn(view.units);
  const floors = h.order.filter((f) => Object.keys(h.floors[f].rooms).length);
  if (!floors.length) throw new Reject('INVALID_STATE', 'There is nothing to draw yet. Draw a floor with plan.draw');
  const floor = view.floor === undefined ? null : floorIn(h, view.floor);
  let drawn: Drawn[];
  let tag = '';
  if (view.room !== undefined) {
    const { f, id } = roomOf(h, view.room, floor);
    drawn = [drawFloor(h, f, { room: id, marks, units })];
    tag = `-${id}`;
  } else {
    const list = floor ? [floor] : floors;
    if (floor && !floors.includes(floor)) throw new Reject('INVALID_STATE', `${floor} has no rooms yet`);
    const n = list.reduce((s, f) => s + weight(h.floors[f]), 0);
    if (list.length > 1 && n > DRAWN) throw new Reject('RESOURCE_LIMIT', `${many(list.length, 'floor')} with ${n} rooms and items are too much for one picture. Use a view with one floor: { "floor": "${list[0]}" }`);
    drawn = list.map((f) => drawFloor(h, f, { marks, units }));
    if (floor && h.order.length > 1) tag = `-${floor}`;
  }
  const name = `floor-plan${tag}-${req.revision}`;
  const content = req.format === 'svg' ? sheet(drawn) : page(drawn);
  if (content.length > 1_000_000) throw new Reject('RESOURCE_LIMIT', `The file is too large (${content.length} characters). Use a view with one floor: { "floor": "${floors[0]}" }`);
  return req.format === 'svg' ? { ok: true, mediaType: 'image/svg+xml; charset=utf-8', fileName: `${name}.svg`, content } : { ok: true, mediaType: 'text/html; charset=utf-8', fileName: `${name}.html`, content };
}

/** 층이 여럿이면 이름을 적어 나란히 놓는다 */
function sheet(list: Drawn[]): string {
  if (list.length === 1) return list[0].svg;
  const cols = Math.ceil(Math.sqrt(list.length));
  const [w, h] = [Math.max(...list.map((x) => x.width)), Math.max(...list.map((x) => x.height))];
  const size = r1(Math.max(26, w / 30));
  const head = size * 2;
  const rows = Math.ceil(list.length / cols);
  const [W, H] = [r1(w * Math.min(cols, list.length)), r1((h + head) * rows)];
  const cells = list.map((x, i) => {
    const [cx, cy] = [(i % cols) * w, Math.floor(i / cols) * (h + head)];
    // 안쪽 svg 는 자기 viewBox 를 그대로 지닌다
    const inner = x.svg.replace('<svg ', `<svg x="${r1(cx)}" y="${r1(cy + head)}" `);
    return `<text x="${r1(cx + size)}" y="${r1(cy + size * 1.5)}" font-size="${size}" font-weight="600" font-family="system-ui,Malgun Gothic,Apple SD Gothic Neo,Noto Sans KR,sans-serif" fill="#2c3440">${esc(x.title)}</text>${inner}`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#ffffff"/>${cells.join('')}</svg>`;
}
// 확대하는 버튼이 그림 위에 겹쳐 치수를 가리지 않게, 버튼의 높이만큼 그림을 내린다
const BAR_ROW = '[data-aic-part].aic-live > [data-aic-stage] { top: 46px; } body:not(.aic-fill) [data-aic-part].aic-live { height: calc(clamp(200px, var(--aic-h, 480px), 80vh) + 46px); }';
/** 혼자 열리는 HTML. 층마다 확대하고 옮길 수 있는 그림 하나다 */
function page(list: Drawn[]): string {
  const parts = list.map((x) => htmlPicturePart({ src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(x.svg)}`, width: Math.round(x.width), height: Math.round(x.height), title: x.title }));
  if (parts.length === 1) return htmlPage({ title: list[0].title, fill: true, css: BAR_ROW, body: parts });
  return htmlPage({ title: 'Floor plan', css: `${BAR_ROW} body { margin: 24px auto; max-width: 1200px; padding: 0 16px; font-family: system-ui, "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #2c3440; } h2 { font-size: 20px; margin: 28px 0 10px; }`, body: parts.flatMap((p, i) => [`<h2>${htmlText(list[i].title)}</h2>`, p]) });
}

export function readContent(h: House, req: { view?: View }): PluginContent {
  const view = req.view ?? {};
  onlyKeys(view, ['floor', 'room', 'as', 'rooms'], 'The view of read_content');
  const as = view.as === undefined ? 'text' : oneOf(view.as, ['text', 'storyboard', 'openplan3d'], 'as');
  if (!h.order.length) throw new Reject('INVALID_STATE', 'There is nothing to read yet. Draw a floor with plan.draw');
  const floor = view.floor === undefined ? null : floorIn(h, view.floor);
  if (view.rooms !== undefined && as !== 'storyboard') throw bad('rooms is for "as": "storyboard"');
  if (as === 'openplan3d') {
    if (view.room !== undefined) throw bad('openplan3d is a whole project. Leave room out');
    const house = floor ? { ...h, order: [floor] } : h;
    return { parts: [{ type: 'text', text: 'A project file of openPlan3D (openplan3d.com, File, Import). Its stairs and furniture are the nearest ones it has.' }, { type: 'text', text: JSON.stringify(openPlan3D(house)) }] };
  }
  if (as === 'storyboard') {
    const list = view.rooms === undefined ? (view.room === undefined ? null : [view.room]) : listInput(view.rooms, 'rooms', LIMIT.rooms);
    if (list && !list.length) throw bad('rooms is empty');
    if (!list && !floor && h.order.length > 1) throw bad(`Say which floor: ${h.order.map((f) => `${f} ${h.floors[f].floor.name}`).join(', ')}`);
    const rooms = list?.map((v) => roomOf(h, v, floor));
    const f = rooms?.[0].f ?? floor ?? h.order[0];
    if (rooms?.some((r) => r.f !== f)) throw bad('Take rooms of one floor at a time');
    if (!Object.keys(h.floors[f].rooms).length) throw new Reject('INVALID_STATE', `${f} has no rooms yet`);
    const s = stage(h.floors[f], rooms ? rooms.map((r) => r.id) : null, arrivals(h, f));
    const walls = s.left.filter((id) => h.floors[f].walls[id]);
    const items = s.left.filter((id) => h.floors[f].items[id]);
    const left = [walls.length ? `slanted walls ${walls.join(', ')}` : '', items.length ? `items that do not stand square ${items.map((id) => `${id} ${h.floors[f].items[id].name}`).join(', ')}` : ''].filter(Boolean).join(' and ');
    return { parts: [
      { type: 'text', text: `Code for model.add of the three.js storyboard, for ${rooms ? rooms.map((r) => h.floors[f].rooms[r.id].name).join(', ') : h.floors[f].floor.name}. Meters, y up, south is the front (+z). Its 0, 0 is x ${s.center[0]}, y ${s.center[1]} of this plan. It is a copy, so it does not follow later changes here. Doors and glass are left open.${left ? ` Left out, because the code has only square boxes: ${left}. Tell the person.` : ''}` },
      { type: 'text', text: s.code },
    ] };
  }
  if (view.room !== undefined) {
    const { f, id } = roomOf(h, view.room, floor);
    const got_ = checkWith(reader(h.floors[f]), { only: new Set([id]), budget: { left: 200_000 }, upper: h.order.indexOf(f) > 0 });
    return { parts: [{ type: 'text', text: [HEAD, ...roomText(h, id), ...noteLines(got_.notes, got_.unchecked)].join('\n') }] };
  }
  return { parts: [{ type: 'text', text: [HEAD, ...(floor ? [floor] : h.order).flatMap((f) => floorLines(h, f))].join('\n') }] };
}
