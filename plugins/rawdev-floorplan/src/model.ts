// record 와 건물을 오간다(draft_plugin_floorplan.md 3.2절). record 마다 칸의 모양을 보는 검사도 여기 있다.
// 종류는 floor, wall, room, opening, item 이고, 화면이 만든 파일을 적는 output 이 하나 더 있다(파일을 사람에게 주려면 record 가 가리켜야 한다).
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { Change, ContentRef, RecordValue } from '@aic/protocol';
import { emptyPlan, LISTS, type FloorSet, type House, type Item, type Kind, type Opening, type Plan, type Room, type Wall } from './plan.ts';
import { LOOK_NAMES } from './things.ts';
import { isObject, LIMIT } from './values.ts';

export type Type = 'floor' | Kind | 'output';
export const TYPES: Type[] = ['floor', 'wall', 'room', 'opening', 'item', 'output'];
export const PREFIX: Record<Type, string> = { floor: 'f', wall: 'w', room: 'r', opening: 'd', item: 'i', output: 'ex' };
export const FORMATS = ['openplan3d'] as const;
export interface OutputContent { file: string; format: (typeof FORMATS)[number]; name: string }

export interface Model { house: House; outputs: (OutputContent & { id: string })[] }

const KINDS = Object.keys(LISTS) as Kind[];
/** 만든 차례. 끝의 숫자로 비교한다(w2 는 w10 보다 앞이다) */
const byAge = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

export function modelOf(s: StateSnapshot): Model {
  const floors: Record<string, Plan> = {};
  const at = new Map<string, number>();
  const all = Object.values(s.records).sort((a, b) => byAge(a.id, b.id));
  for (const r of all) if (r.type === 'floor') { const { order, ...floor } = r.content as FloorSet & { order: number }; floors[r.id] = { ...emptyPlan(), floor }; at.set(r.id, order); }
  const outputs: Model['outputs'] = [];
  for (const r of all) {
    if (r.type === 'output') { outputs.push({ ...(r.content as OutputContent), id: r.id }); continue; }
    if (!KINDS.includes(r.type as Kind)) continue;
    const { floor, ...c } = r.content as { floor: string };
    const list = floors[floor]?.[LISTS[r.type as Kind]] as Record<string, unknown> | undefined;
    if (list) list[r.id] = c;
  }
  return { house: { floors, order: [...at.keys()].sort((a, b) => at.get(a)! - at.get(b)! || byAge(a, b)) }, outputs };
}

const differ = (a: unknown, b: unknown) => a !== b && JSON.stringify(a) !== JSON.stringify(b);
/** 전과 후의 건물에서 바뀐 record. 값을 고치지 않고 새 것으로 바꾸므로 같은 것(===)은 바로 넘긴다 */
export function changesOf(was: House, now: House): Change[] {
  const out: Change[] = [];
  const put = (type: Type, id: string, before: unknown, after: unknown, full: () => unknown) => { if (before === undefined) out.push({ id, type, after: full(), prefix: PREFIX[type] }); else if (differ(before, after)) out.push({ id, type, after: full() }); };
  now.order.forEach((f, order) => {
    const [old, m] = [was.floors[f] as Plan | undefined, now.floors[f]];
    const before = old && { ...old.floor, order: was.order.indexOf(f) };
    put('floor', f, before, { ...m.floor, order }, () => ({ ...m.floor, order }));
    for (const type of KINDS) {
      const [a, b] = [(old?.[LISTS[type]] ?? {}) as Record<string, unknown>, m[LISTS[type]] as Record<string, unknown>];
      for (const id in b) put(type, id, a[id], b[id], () => ({ floor: f, ...(b[id] as object) }));
      for (const id in a) if (!b[id]) out.push({ id, type, after: null });
    }
  });
  for (const f of was.order) {
    if (now.floors[f]) continue;
    for (const type of KINDS) for (const id in was.floors[f][LISTS[type]]) out.push({ id, type, after: null });
    out.push({ id: f, type: 'floor', after: null });
  }
  return out;
}

export function refsOf(r: RecordValue): ContentRef[] {
  const c = (r.content ?? {}) as Record<string, unknown>;
  const out: ContentRef[] = [];
  const add = (to: unknown, kind: string) => { if (typeof to === 'string') out.push({ from: r.id, to, kind }); };
  if (KINDS.includes(r.type as Kind)) add(c.floor, 'floor');
  if (r.type === 'room' && Array.isArray(c.walls)) for (const w of new Set(c.walls)) add(w, 'wall');
  if (r.type === 'opening' || r.type === 'item') add(c.wall, 'wall');
  return out;
}

/** record 하나의 모양. 문제가 없으면 빈 글이다 */
export function recordProblem(r: RecordValue): string {
  const c = r.content;
  if (!isObject(c)) return 'it is not an object';
  const num = (k: string, from: number, to: number) => (typeof c[k] === 'number' && Number.isFinite(c[k]) && (c[k] as number) >= from && (c[k] as number) <= to ? '' : `${k} is not a number from ${from} to ${to}`);
  const maybe = (k: string, test: () => string) => (c[k] === undefined ? '' : test());
  const text = (k: string) => (typeof c[k] === 'string' && (c[k] as string).length <= LIMIT.name && !/[\u0000-\u001f]/.test(c[k] as string) ? '' : `${k} is not one line of text`);
  const point = (k: string) => { const p = c[k]; return Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMIT.far * 2) ? '' : `${k} is not a point`; };
  const one = (k: string, list: readonly unknown[]) => (list.includes(c[k]) ? '' : `${k} is not one of ${list.join(', ')}`);
  const flag = (k: string) => maybe(k, () => one(k, [true, false]));
  const only = (keys: string[]) => { const odd = Object.keys(c).filter((k) => !keys.includes(k)); return odd.length ? `it does not have ${odd.join(', ')}` : ''; };
  switch (r.type) {
    case 'floor': return only(['name', 'order', 'height', 'outer', 'inner', 'passage']) || text('name') || num('order', 0, LIMIT.floors * 10) || num('height', 150, 1000) || num('outer', 2, 100) || num('inner', 2, 100) || num('passage', 20, 300);
    case 'wall': { const w = c as unknown as Wall; return only(['floor', 'a', 'b', 'kind', 'thick', 'free']) || point('a') || point('b') || one('kind', ['wall', 'open']) || maybe('thick', () => num('thick', 2, 100)) || maybe('free', () => one('free', [true])) || (Math.hypot(w.a[0] - w.b[0], w.a[1] - w.b[1]) < 0.1 ? 'it has no length' : ''); }
    case 'room': { const w = (c as unknown as Room).walls; return only(['floor', 'name', 'walls', 'use', 'color']) || text('name') || maybe('use', () => text('use')) || maybe('color', () => (typeof c.color === 'string' && /^#[0-9a-f]{6}$/.test(c.color) ? '' : 'color is not a color')) || (Array.isArray(w) && w.length >= 3 && w.length <= LIMIT.walls && w.every((x) => typeof x === 'string') ? '' : 'walls is not a list of walls'); }
    case 'opening': { const o = c as unknown as Opening; return only(['floor', 'kind', 'wall', 'at', 'width', 'side', 'hinge', 'slide', 'entry', 'height', 'sill']) || one('kind', ['door', 'window', 'opening']) || (typeof o.wall === 'string' ? '' : 'wall is missing') || (o.at === null ? '' : num('at', 0, LIMIT.far * 4)) || num('width', 10, 2000) || maybe('side', () => one('side', [1, -1])) || maybe('hinge', () => one('hinge', ['end'])) || flag('slide') || flag('entry') || maybe('height', () => num('height', 10, 1000)) || maybe('sill', () => num('sill', 0, 1000)); }
    case 'item': { const i = c as unknown as Item; return only(['floor', 'name', 'kind', 'x', 'y', 'w', 'd', 'h', 'turn', 'wall', 'loose']) || text('name') || maybe('kind', () => one('kind', LOOK_NAMES)) || num('x', -LIMIT.far * 2, LIMIT.far * 2) || num('y', -LIMIT.far * 2, LIMIT.far * 2) || num('w', 1, LIMIT.big) || num('d', 1, LIMIT.big) || maybe('h', () => num('h', 1, 1000)) || num('turn', 0, 360) || maybe('wall', () => (typeof i.wall === 'string' ? '' : 'wall is not an id')) || flag('loose'); }
    case 'output': return only(['file', 'format', 'name']) || one('format', FORMATS) || (typeof c.file === 'string' && /^file-\d+$/.test(c.file) ? '' : 'file is not a file id') || (typeof c.name === 'string' && c.name.length <= 200 ? '' : 'name is too long');
    default: return `the type ${r.type} is not known`;
  }
}
