import type { CallContext, OperationDescription, PluginLogic, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { Change, ContentRef, ErrorCode, RecordValue } from '@aic/protocol';
import { effectiveFields, effectivePrompt, effectiveRatio, FIELD_KEYS, framingAt, refsFor, resolveFrameFile } from './timeline.js';

type Field = typeof FIELD_KEYS[number];
type Fields = Partial<Record<Field, string>>;
type View = { x: number; y: number; zoom: number };
type Motion = { from: View; to: View; ease: 'linear' | 'smooth' };
type Project = { name: string; ratio: string; fields: Fields; refs: string[] };
type Scene = { name: string; order: number; fields: Fields; ratio: string | null; refs: string[] };
type Shot = { scene: string; name: string; order: number; duration: number; ratio: string | null; fields: Fields; prompt: string | null; transition: 'hold' | 'cut' | 'dissolve'; motion: Motion; refs: string[]; accepted: string | null };
type Frame = { shot: string; time: number; role: 'start' | 'middle' | 'end'; file?: string; source?: string };
type Asset = { name: string; kind: 'image' | 'motion'; file: string };
type Take = { shot: string; name: string; file: string; duration: number; in: number; out: number };
type Arrow = { from: [number, number]; to: [number, number] };
type Note = { shot: string; time: number; text: string; arrow: Arrow | null };
type Output = { shot: string; name: string; file: string };
type Content = { project: Project; scene: Scene; shot: Shot; frame: Frame; asset: Asset; take: Take; note: Note; output: Output };
type Type = keyof Content;
type Item<T> = T & { id: string };
type Input = Record<string, unknown>;

const ID = 'rawdev.2d-storyboard';
const VERSION = '0.1.1';
const TITLE = '2D Storyboard';
const PREFIX: Record<Type, string> = { project: 'proj', scene: 'sc', shot: 'sh', frame: 'fr', asset: 'as', take: 'tk', note: 'nt', output: 'out' };
const DEFAULT_PROJECT: Project = { name: '2D 스토리보드', ratio: '16:9', fields: {}, refs: [] };
const CENTER: View = { x: 0, y: 0, zoom: 1 };
const DEFAULT_MOTION: Motion = { from: CENTER, to: CENTER, ease: 'smooth' };
const FILE = /^file-[1-9][0-9]*$/;
const RECIPE_KEYS = ['name', 'ratio', 'fields', 'refs'];
const SHOT_KEYS = [...RECIPE_KEYS, 'duration', 'prompt', 'transition', 'motion'];

class Reject extends Error {
  constructor(message: string, readonly code: ErrorCode = 'INVALID_INPUT') { super(message); }
}
function object(value: unknown, field: string): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Reject(`${field} must be an object.`);
  return value as Input;
}
function only(input: Input, allowed: readonly string[]) {
  const key = Object.keys(input).find((item) => !allowed.includes(item));
  if (key) throw new Reject(`Unknown field ${key}. Expected ${allowed.join(', ')}.`);
}
function str(value: unknown, field: string, max = 8000, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) throw new Reject(`${field} must be ${empty ? 'at most' : 'non-empty text of at most'} ${max} characters.`);
  return empty ? value : value.trim();
}
const name = (value: unknown) => str(value, 'Name', 160);
function number(value: unknown, field: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Reject(`${field} must be between ${min} and ${max}.`);
  return value;
}
function choose<T extends string>(value: unknown, field: string, values: readonly T[]): T {
  if (!values.includes(value as T)) throw new Reject(`${field} must be one of ${values.join(', ')}.`);
  return value as T;
}
function ratio(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,4}(?:\.\d{1,4})?:\d{1,4}(?:\.\d{1,4})?$/.test(value) || value.split(':').some((part) => Number(part) <= 0)) {
    throw new Reject('Use an aspect ratio such as 16:9, 9:16, or 2.39:1.');
  }
  return value;
}
function fields(value: unknown, previous: Fields = {}): Fields {
  const input = object(value, 'fields');
  only(input, FIELD_KEYS);
  return { ...previous, ...Object.fromEntries(Object.entries(input).map(([key, val]) => [key, val === null ? '' : str(val, key, 8000, true)])) };
}
function framing(value: unknown, previous: View): View {
  const input = object(value, 'Framing');
  only(input, ['x', 'y', 'zoom']);
  return {
    x: input.x === undefined ? previous.x : number(input.x, 'x', -1, 1),
    y: input.y === undefined ? previous.y : number(input.y, 'y', -1, 1),
    zoom: input.zoom === undefined ? previous.zoom : number(input.zoom, 'zoom', 1, 8),
  };
}
function motion(value: unknown, previous: Motion): Motion {
  const input = object(value, 'Motion');
  only(input, ['from', 'to', 'ease']);
  return {
    from: input.from === undefined ? previous.from : framing(input.from, previous.from),
    to: input.to === undefined ? previous.to : framing(input.to, previous.to),
    ease: input.ease === undefined ? previous.ease : choose(input.ease, 'Easing', ['linear', 'smooth']),
  };
}
function arrow(value: unknown): Arrow | null {
  if (value === null) return null;
  const input = object(value, 'Arrow');
  only(input, ['from', 'to']);
  const point = (v: unknown): [number, number] => {
    if (!Array.isArray(v) || v.length !== 2) throw new Reject('Arrow points must be [x, y] in normalized image coordinates.');
    return [number(v[0], 'Arrow x', 0, 1), number(v[1], 'Arrow y', 0, 1)];
  };
  return { from: point(input.from), to: point(input.to) };
}

function list<K extends Type>(state: StateSnapshot, type: K): Item<Content[K]>[] {
  return Object.values(state.records).filter((item) => item.type === type).map((item) => ({ ...item.content as Content[K], id: item.id }));
}
function need<K extends Type>(state: StateSnapshot, value: unknown, type: K): Item<Content[K]> {
  const row = typeof value === 'string' && Object.hasOwn(state.records, value) ? state.records[value] : undefined;
  if (!row || row.type !== type) throw new Reject(`Cannot find ${type} ${String(value)}.`, 'TARGET_NOT_FOUND');
  return { ...row.content as Content[K], id: row.id };
}
function withoutId<T extends object>(item: Item<T>): T {
  const { id: _id, ...content } = item;
  return content as unknown as T;
}
function refs(state: StateSnapshot, value: unknown) {
  if (!Array.isArray(value)) throw new Reject('References must be a list of shared asset IDs.');
  return [...new Set(value.map((item) => need(state, item, 'asset').id))];
}
function file(state: StateSnapshot, value: unknown, kind: Asset['kind']) {
  if (typeof value !== 'string' || !FILE.test(value)) throw new Reject('Use a work file ID such as file-1.');
  const fact = state.files?.[value];
  if (!fact) throw new Reject(`Work file ${value} is unavailable.`, 'TARGET_NOT_FOUND');
  if (kind === 'image' ? fact.kind !== 'image' : fact.kind !== 'other' || !fact.mediaType.startsWith('video/')) {
    throw new Reject(`Work file ${value} must be ${kind === 'image' ? 'an image' : 'a video'}.`);
  }
  return value;
}
const ordered = <T extends { order: number; id: string }>(items: T[]) => items.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
const round = (value: number) => Math.round(value * 1e9) / 1e9;
function model(state: StateSnapshot) {
  const project = list(state, 'project')[0] ?? { id: 'proj1', ...DEFAULT_PROJECT };
  const scenes = ordered(list(state, 'scene'));
  const allShots = list(state, 'shot');
  const shots: (Item<Shot> & { start: number; sceneStart: number })[] = [];
  let duration = 0;
  for (const scene of scenes) {
    let sceneStart = 0;
    for (const shot of ordered(allShots.filter((item) => item.scene === scene.id))) {
      shots.push({ ...shot, start: duration, sceneStart });
      duration = round(duration + shot.duration);
      sceneStart = round(sceneStart + shot.duration);
    }
  }
  return { project, scenes, shots, frames: list(state, 'frame'), assets: list(state, 'asset'), takes: list(state, 'take'), notes: list(state, 'note'), outputs: list(state, 'output'), duration };
}

function planOperation(state: StateSnapshot, op: string, input: Input, fresh: (index: number) => string) {
  const changes = new Map<string, Change>();
  let sequence = 0;
  const add = <K extends Type>(type: K, content: Content[K]) => {
    const id = fresh(sequence++);
    changes.set(id, { id, type, prefix: PREFIX[type], after: content });
    return id;
  };
  const set = <K extends Type>(type: K, id: string, content: Content[K]) => changes.set(id, { id, type, after: content });
  const drop = (type: Type, id: string) => changes.set(id, { id, type, after: null });
  const recipe = <T extends Scene | Shot>(previous: T): T => ({
    ...previous,
    name: input.name === undefined ? previous.name : name(input.name),
    ratio: input.ratio === undefined ? previous.ratio : input.ratio === null ? null : ratio(input.ratio),
    fields: input.fields === undefined ? previous.fields : fields(input.fields, previous.fields),
    refs: input.refs === undefined ? previous.refs : refs(state, input.refs),
  });
  const shotInput = (previous: Shot): Shot => ({
    ...recipe(previous),
    duration: input.duration === undefined ? previous.duration : number(input.duration, 'Shot duration', .001, 86400),
    prompt: input.prompt === undefined ? previous.prompt : input.prompt === null ? null : str(input.prompt, 'Final prompt', 32000, true),
    transition: input.transition === undefined ? previous.transition : choose(input.transition, 'Transition', ['hold', 'cut', 'dissolve']),
    motion: input.motion === undefined ? previous.motion : motion(input.motion, previous.motion),
  });
  const frameTime = (role: Frame['role'], time: unknown, shot: Shot) => {
    if (time !== undefined) number(time, 'Frame time', 0, shot.duration);
    if (role === 'start') return 0;
    if (role === 'end') return shot.duration;
    if (typeof time !== 'number' || time <= 0 || time >= shot.duration) throw new Reject('Middle frames must be inside the shot.');
    return time;
  };
  const frameContent = (shot: Item<Shot>, previous?: Frame): Frame => {
    const role = input.role === undefined && previous ? previous.role : choose(input.role, 'Frame role', ['start', 'middle', 'end']);
    const time = frameTime(role, input.time ?? (role === 'middle' ? previous?.time : undefined), shot);
    if (input.file != null && input.source != null) throw new Reject('A frame uses either a work image or another frame.');
    const source = input.source === null || input.file != null ? undefined : input.source === undefined ? previous?.source : need(state, input.source, 'frame').id;
    const stored = input.file === null || input.source != null ? undefined : input.file === undefined ? previous?.file : file(state, input.file, 'image');
    if (Boolean(source) === Boolean(stored)) throw new Reject('Choose a work image or a source frame.');
    return { shot: shot.id, time, role, ...(source ? { source } : { file: stored }) };
  };
  const takeRange = (previous: Take): Take => {
    const start = input.in === undefined ? previous.in : number(input.in, 'Source in', 0, previous.duration);
    const end = input.out === undefined ? previous.out : number(input.out, 'Source out', 0, previous.duration);
    if (end <= start) throw new Reject('Source out must come after source in.');
    return { ...previous, name: input.name === undefined ? previous.name : name(input.name), in: start, out: end };
  };
  const move = (type: 'scene' | 'shot', items: Item<Scene | Shot>[], row: Item<Scene | Shot>) => {
    if (input.direction !== -1 && input.direction !== 1) throw new Reject('Move direction must be -1 or 1.');
    const orderedItems = ordered(items);
    const other = orderedItems[orderedItems.findIndex((item) => item.id === row.id) + input.direction];
    if (!other) return;
    set(type, row.id, { ...withoutId(row), order: other.order });
    set(type, other.id, { ...withoutId(other), order: row.order });
  };
  const afterShot = (row: Item<Shot>) => {
    for (const item of list(state, 'shot')) if (item.scene === row.scene && item.order > row.order) set('shot', item.id, { ...withoutId(item), order: item.order + 1 });
    return row.order + 1;
  };
  const shotFrames = (shot: string) => list(state, 'frame').filter((item) => item.shot === shot).sort((a, b) => a.time - b.time);
  const shotTakes = (shot: string) => list(state, 'take').filter((item) => item.shot === shot);
  const shotNotes = (shot: string) => list(state, 'note').filter((item) => item.shot === shot);
  let summary: string;
  switch (op) {
    case 'project.set': {
      only(input, RECIPE_KEYS);
      const row = list(state, 'project')[0];
      const before = row ?? DEFAULT_PROJECT;
      const after: Project = {
        name: input.name === undefined ? before.name : name(input.name),
        ratio: input.ratio === undefined ? before.ratio : ratio(input.ratio),
        fields: input.fields === undefined ? before.fields : fields(input.fields, before.fields),
        refs: input.refs === undefined ? before.refs : refs(state, input.refs),
      };
      if (row) set('project', row.id, after); else add('project', after);
      summary = 'Updated the storyboard settings';
      break;
    }
    case 'scene.add': {
      only(input, RECIPE_KEYS);
      const order = Math.max(-1, ...list(state, 'scene').map((item) => item.order)) + 1;
      const content = recipe<Scene>({ name: name(input.name), fields: {}, ratio: null, order, refs: [] });
      add('scene', content);
      summary = `Added scene ${content.name}`;
      break;
    }
    case 'scene.set': {
      only(input, ['id', ...RECIPE_KEYS]);
      const row = need(state, input.id, 'scene');
      set('scene', row.id, recipe(withoutId(row)));
      summary = `Updated scene ${row.id}`;
      break;
    }
    case 'scene.move': {
      only(input, ['id', 'direction']);
      const row = need(state, input.id, 'scene');
      move('scene', list(state, 'scene'), row);
      summary = `Reordered scene ${row.id}`;
      break;
    }
    case 'shot.add': {
      only(input, ['scene', ...SHOT_KEYS]);
      const scene = need(state, input.scene, 'scene').id;
      const order = Math.max(-1, ...list(state, 'shot').filter((item) => item.scene === scene).map((item) => item.order)) + 1;
      const content = shotInput({ scene, order, name: name(input.name), duration: number(input.duration, 'Shot duration', .001, 86400), ratio: null, fields: {}, prompt: null, transition: 'hold', motion: DEFAULT_MOTION, refs: [], accepted: null });
      add('shot', content);
      summary = `Added shot ${content.name}`;
      break;
    }
    case 'shot.set': {
      only(input, ['id', ...SHOT_KEYS]);
      const row = need(state, input.id, 'shot');
      const after = shotInput(withoutId(row));
      set('shot', row.id, after);
      if (after.duration !== row.duration) {
        const proportion = after.duration / row.duration;
        for (const frame of shotFrames(row.id)) set('frame', frame.id, { ...withoutId(frame), time: frame.role === 'end' ? after.duration : frame.time * proportion });
        for (const note of shotNotes(row.id)) set('note', note.id, { ...withoutId(note), time: Math.min(after.duration, note.time * proportion) });
      }
      summary = `Updated shot ${row.id}`;
      break;
    }
    case 'shot.move': {
      only(input, ['id', 'direction']);
      const row = need(state, input.id, 'shot');
      move('shot', list(state, 'shot').filter((item) => item.scene === row.scene), row);
      summary = `Reordered shot ${row.id}`;
      break;
    }
    case 'shot.duplicate': {
      only(input, ['id']);
      const row = need(state, input.id, 'shot');
      const content = { ...withoutId(row), name: `${row.name.slice(0, 153)} (copy)`, order: afterShot(row), accepted: null };
      const copy = add('shot', content);
      const mappedFrames = new Map<string, string>();
      for (const frame of shotFrames(row.id)) mappedFrames.set(frame.id, add('frame', { ...withoutId(frame), shot: copy }));
      for (const frame of shotFrames(row.id)) {
        const original = frame.source && mappedFrames.get(frame.source);
        if (original) {
          const target = mappedFrames.get(frame.id)!;
          const change = changes.get(target)!;
          change.after = { ...withoutId(frame), shot: copy, source: original };
        }
      }
      for (const take of shotTakes(row.id)) {
        const twin = add('take', { ...withoutId(take), shot: copy });
        if (row.accepted === take.id) changes.get(copy)!.after = { ...content, accepted: twin };
      }
      for (const note of shotNotes(row.id)) add('note', { ...withoutId(note), shot: copy });
      summary = `Duplicated shot ${row.id}`;
      break;
    }
    case 'shot.split': {
      only(input, ['id', 'time']);
      const row = need(state, input.id, 'shot');
      const time = number(input.time, 'Split time', .001, row.duration - .001);
      const at = framingAt(row, time);
      const content = withoutId(row);
      const tail: Shot = { ...content, name: `${row.name.slice(0, 153)} (cont.)`, duration: row.duration - time, order: afterShot(row), motion: { ...row.motion, from: at }, accepted: null };
      const copy = add('shot', tail);
      const head: Shot = { ...content, duration: time, motion: { ...row.motion, to: at } };
      const existing = shotFrames(row.id);
      const boundary = existing.find((item) => item.time === time);
      const carry = boundary ?? existing.filter((item) => item.time < time).at(-1) ?? existing[0];
      for (const frame of existing) {
        if (frame.time > time) set('frame', frame.id, { ...withoutId(frame), shot: copy, time: frame.time - time });
        if (frame.id === boundary?.id) set('frame', frame.id, { ...withoutId(frame), role: 'end' });
      }
      if (carry) {
        if (!boundary) add('frame', { shot: row.id, time, role: 'end', source: carry.id });
        add('frame', { shot: copy, time: 0, role: 'start', source: carry.id });
      }
      for (const take of shotTakes(row.id)) {
        const pivot = take.in + time;
        if (pivot < take.out) {
          const other = add('take', { ...withoutId(take), shot: copy, in: pivot });
          if (row.accepted === take.id) tail.accepted = other;
          set('take', take.id, { ...withoutId(take), out: pivot });
        }
      }
      for (const note of shotNotes(row.id)) if (note.time >= time) set('note', note.id, { ...withoutId(note), shot: copy, time: note.time - time });
      set('shot', row.id, head);
      summary = `Split shot ${row.id} at ${time} s`;
      break;
    }
    case 'frame.add': {
      only(input, ['shot', 'time', 'role', 'file', 'source']);
      const shot = need(state, input.shot, 'shot');
      add('frame', frameContent(shot));
      summary = `Added an image to shot ${shot.id}`;
      break;
    }
    case 'frame.set': {
      only(input, ['id', 'time', 'role', 'file', 'source']);
      const row = need(state, input.id, 'frame');
      set('frame', row.id, frameContent(need(state, row.shot, 'shot'), row));
      summary = `Updated frame ${row.id}`;
      break;
    }
    case 'frame.remove': {
      only(input, ['id']);
      const row = need(state, input.id, 'frame');
      const original = resolveFrameFile(model(state), row);
      for (const other of list(state, 'frame')) {
        if (other.source !== row.id || !original) continue;
        const { source: _source, ...retained } = withoutId(other);
        set('frame', other.id, { ...retained, file: original });
      }
      drop('frame', row.id);
      summary = `Removed frame ${row.id} and retained its image on linked frames`;
      break;
    }
    case 'asset.add': {
      only(input, ['file', 'name', 'kind']);
      const kind = choose(input.kind, 'Asset kind', ['image', 'motion']);
      add('asset', { kind, file: file(state, input.file, kind), name: name(input.name) });
      summary = 'Added a shared reference';
      break;
    }
    case 'asset.set': {
      only(input, ['id', 'file', 'name']);
      const row = need(state, input.id, 'asset');
      set('asset', row.id, { kind: row.kind, file: input.file === undefined ? row.file : file(state, input.file, row.kind), name: input.name === undefined ? row.name : name(input.name) });
      summary = `Updated shared reference ${row.id}`;
      break;
    }
    case 'take.add': {
      only(input, ['shot', 'name', 'file', 'duration', 'in', 'out']);
      const shot = need(state, input.shot, 'shot');
      const duration = number(input.duration, 'Source duration', .001, 86400);
      add('take', takeRange({ shot: shot.id, name: name(input.name), file: file(state, input.file, 'motion'), duration, in: 0, out: duration }));
      summary = `Added video version to shot ${shot.id}`;
      break;
    }
    case 'take.set': {
      only(input, ['id', 'in', 'out', 'name']);
      const row = need(state, input.id, 'take');
      set('take', row.id, takeRange(withoutId(row)));
      summary = `Updated video version ${row.id}`;
      break;
    }
    case 'take.accept': {
      only(input, ['shot', 'take']);
      const shot = need(state, input.shot, 'shot');
      const accepted = input.take === null ? null : need(state, input.take, 'take');
      if (accepted && accepted.shot !== shot.id) throw new Reject('The video version belongs to another shot.');
      set('shot', shot.id, { ...withoutId(shot), accepted: accepted?.id ?? null });
      summary = accepted ? `Accepted video version ${accepted.id}` : `Restored the animatic for shot ${shot.id}`;
      break;
    }
    case 'take.remove': {
      only(input, ['id']);
      const take = need(state, input.id, 'take');
      const shot = need(state, take.shot, 'shot');
      if (shot.accepted === take.id) set('shot', shot.id, { ...withoutId(shot), accepted: null });
      drop('take', take.id);
      summary = shot.accepted === take.id
        ? `Removed video version ${take.id} and restored the animatic for shot ${shot.id}`
        : `Removed video version ${take.id} from shot ${shot.id}`;
      break;
    }
    case 'note.add': {
      only(input, ['shot', 'time', 'text', 'arrow']);
      const shot = need(state, input.shot, 'shot');
      add('note', { shot: shot.id, time: number(input.time, 'Note time', 0, shot.duration), text: str(input.text, 'Note', 1200, input.arrow != null), arrow: arrow(input.arrow ?? null) });
      summary = `Added an overlay note to shot ${shot.id}`;
      break;
    }
    case 'note.remove': {
      only(input, ['id']);
      const row = need(state, input.id, 'note');
      drop('note', row.id);
      summary = `Removed overlay note ${row.id}`;
      break;
    }
    case 'export.add': {
      only(input, ['shot', 'file', 'name']);
      const shot = need(state, input.shot, 'shot');
      const id = typeof input.file === 'string' && FILE.test(input.file) ? input.file : '';
      const facts = state.files?.[id];
      if (!facts || facts.kind !== 'other' || !/\.zip$/i.test(facts.fileName)) throw new Reject('Choose a ZIP archive already stored in the work.');
      add('output', { shot: shot.id, file: id, name: name(input.name) });
      summary = `Stored the input package for shot ${shot.id}`;
      break;
    }
    default: throw new Reject(`Unknown operation ${op}.`);
  }
  return { changes: [...changes.values()], summary: `${summary}.` };
}

function contentRefs(record: RecordValue): ContentRef[] {
  const c = record.content as Input;
  const result: ContentRef[] = [];
  const add = (target: unknown, kind: string) => {
    if (typeof target === 'string' && target) result.push({ from: record.id, to: target, kind });
  };
  if (record.type === 'project' || record.type === 'scene' || record.type === 'shot') {
    if (Array.isArray(c.refs)) for (const id of c.refs) add(id, 'asset');
  }
  if (record.type === 'shot') {
    add(c.scene, 'scene');
    add(c.accepted, 'take');
  }
  if (['frame', 'take', 'note', 'output'].includes(record.type)) add(c.shot, 'shot');
  if (record.type === 'frame') add(c.source, 'frame');
  return result;
}

function validate(state: StateSnapshot): Violation[] {
  const errors: Violation[] = [];
  const orderKeys = new Set<string>();
  const frameKeys = new Set<string>();
  const frameStates = new Map<string, boolean>();
  const project = list(state, 'project');
  if (project.length !== 1) errors.push({ level: 'error', code: 'project_count', record: project[1]?.id ?? 'proj1', message: 'A storyboard has one work settings record.' });
  const frameResolvable = (original: Item<Frame>) => {
    const visited = new Set<string>();
    let current = original;
    while (current.source && !visited.has(current.id) && !frameStates.has(current.id)) {
      visited.add(current.id);
      const next = state.records[current.source];
      if (!next || next.type !== 'frame') break;
      current = { ...next.content as Frame, id: next.id };
    }
    const resolved = frameStates.get(current.id) ?? Boolean(current.file && FILE.test(current.file) && !current.source);
    frameStates.set(original.id, resolved);
    for (const id of visited) frameStates.set(id, resolved);
    return resolved;
  };
  for (const record of Object.values(state.records)) {
    try {
      if (!Object.hasOwn(PREFIX, record.type)) continue;
      const c = object(record.content, record.type);
      for (const ref of contentRefs(record)) need(state, ref.to, ref.kind as Type);
      if (['project', 'scene', 'shot'].includes(record.type)) {
        name(c.name);
        fields(c.fields);
        if (c.ratio !== null || record.type === 'project') ratio(c.ratio);
        refs(state, c.refs);
      }
      if (record.type === 'scene' || record.type === 'shot') {
        const order = number(c.order, 'Order', 0, Number.MAX_SAFE_INTEGER);
        if (!Number.isInteger(order)) throw new Reject('Order must be a whole number.');
        const parent = record.type === 'scene' ? 'scene' : need(state, c.scene, 'scene').id;
        const key = `${parent}|${order}`;
        if (orderKeys.has(key)) throw new Reject('Two records share the same timeline order.');
        orderKeys.add(key);
      }
      if (record.type === 'shot') {
        number(c.duration, 'Shot duration', .001, 86400);
        if (c.prompt !== null) str(c.prompt, 'Final prompt', 32000, true);
        choose(c.transition, 'Transition', ['hold', 'cut', 'dissolve']);
        motion(c.motion, DEFAULT_MOTION);
        if (c.accepted !== null && need(state, c.accepted, 'take').shot !== record.id) throw new Reject('The accepted video version belongs to another shot.');
      }
      if (record.type === 'frame') {
        const { duration } = need(state, c.shot, 'shot');
        const time = number(c.time, 'Frame time', 0, duration);
        const role = choose(c.role, 'Frame role', ['start', 'middle', 'end']);
        if (role === 'start' ? time !== 0 : role === 'end' ? time !== duration : time <= 0 || time >= duration) throw new Reject('The image frame time does not match its role.');
        if (Boolean(c.file) === Boolean(c.source)) throw new Reject('A frame needs exactly one file or source frame.');
        if (!frameResolvable({ ...c as unknown as Frame, id: record.id })) throw new Reject('A frame source must lead to an image without cycles.');
        const key = `${c.shot}|${time}`;
        if (frameKeys.has(key)) throw new Reject('Only one image can occupy this moment in the shot.');
        frameKeys.add(key);
      }
      if (record.type === 'take' || record.type === 'asset' || record.type === 'output') {
        name(c.name);
        if (typeof c.file !== 'string' || !FILE.test(c.file)) throw new Reject('The file reference is invalid.');
      }
      if (record.type === 'asset') choose(c.kind, 'Asset kind', ['image', 'motion']);
      if (record.type === 'take') {
        need(state, c.shot, 'shot');
        const duration = number(c.duration, 'Source duration', .001, 86400);
        const start = number(c.in, 'Source in', 0, duration);
        const end = number(c.out, 'Source out', 0, duration);
        if (end <= start) throw new Reject('Source out must come after source in.');
      }
      if (record.type === 'note') {
        const { duration } = need(state, c.shot, 'shot');
        number(c.time, 'Note time', 0, duration);
        arrow(c.arrow);
        str(c.text, 'Note', 1200, c.arrow !== null);
      }
      if (record.type === 'output') need(state, c.shot, 'shot');
    } catch (error) {
      if (!(error instanceof Reject)) throw error;
      errors.push({ level: 'error', code: error.code, record: record.id, message: error.message });
    }
  }
  return errors;
}

const fieldInput = 'Partial inherited settings: composition, camera, action, lighting, continuity, avoid, connection. A blank or null field inherits.';
const commonInput = { name: 'Name displayed in the storyboard', ratio: 'Aspect ratio such as 16:9. A null ratio inherits when supported', fields: fieldInput, refs: 'Shared reference asset IDs' };
const shotInputDescription = { ...commonInput, duration: 'Shot length in seconds', prompt: 'Edited final prompt, or null to use the automatic prompt', transition: 'hold, cut, or dissolve between image keys', motion: 'from/to framing objects { x, y, zoom }; ease is linear or smooth' };
const operations: OperationDescription[] = [
  { op: 'project.set', input: commonInput, summary: 'Update storyboard defaults' },
  { op: 'scene.add', input: commonInput, summary: 'Add a story scene' },
  { op: 'scene.set', input: { id: 'Scene ID', ...commonInput }, summary: 'Change scene settings' },
  { op: 'scene.move', input: { id: 'Scene ID', direction: '-1 earlier, 1 later' }, summary: 'Reorder a scene and its shots' },
  { op: 'shot.add', input: { scene: 'Scene ID', ...shotInputDescription }, summary: 'Add a shot to a scene' },
  { op: 'shot.set', input: { id: 'Shot ID', ...shotInputDescription }, summary: 'Change only the supplied shot fields' },
  { op: 'shot.duplicate', input: { id: 'Shot ID' }, summary: 'Duplicate a shot, keeping work file references' },
  { op: 'shot.split', input: { id: 'Shot ID', time: 'Seconds from the start of the shot' }, summary: 'Split at a local time while preserving timeline length' },
  { op: 'shot.move', input: { id: 'Shot ID', direction: '-1 earlier, 1 later in the scene' }, summary: 'Reorder a shot within its scene' },
  { op: 'frame.add', input: { shot: 'Shot ID', time: 'Local seconds; start/end roles can omit time', role: 'start, middle, or end', file: 'Work image file ID', source: 'Use this frame ID instead of a file to share an image' }, summary: 'Place a timeline image' },
  { op: 'frame.set', input: { id: 'Frame ID', time: 'Local seconds', role: 'start, middle, or end', file: 'Replace with a work image ID', source: 'Replace with a shared frame reference' }, summary: 'Edit an image frame without changing its ID' },
  { op: 'frame.remove', input: { id: 'Frame ID' }, summary: 'Remove a frame and retain the image for other frames sharing it' },
  { op: 'asset.add', input: { name: 'Reference name', file: 'Work file ID', kind: 'image for design reference or motion for reference video' }, summary: 'Register a reusable design or motion reference' },
  { op: 'asset.set', input: { id: 'Reference asset ID', name: 'Optional replacement name', file: 'Optional replacement work file of the same kind' }, summary: 'Replace a reusable asset for all its shots' },
  { op: 'take.add', input: { shot: 'Shot ID', name: 'Version name', file: 'Generated video work file ID', duration: 'Source length in seconds', in: 'Optional source start in seconds', out: 'Optional source end in seconds' }, summary: 'Add one generated video version' },
  { op: 'take.set', input: { id: 'Video version ID', name: 'Optional new name', in: 'Source start in seconds', out: 'Source end in seconds' }, summary: 'Trim a generated video version' },
  { op: 'take.accept', input: { shot: 'Shot ID', take: 'Version ID or null for the original animatic' }, summary: 'Select a generated version or restore the animatic' },
  { op: 'take.remove', input: { id: 'Video version ID' }, summary: 'Remove one generated version while keeping its original work file. If the version is accepted, restore the animatic for that shot' },
  { op: 'note.add', input: { shot: 'Shot ID', time: 'Local seconds', text: 'Overlay note', arrow: 'Optional { from: [x,y], to: [x,y] } with coordinates from 0 to 1' }, summary: 'Add an overlay without editing an image' },
  { op: 'note.remove', input: { id: 'Overlay note ID' }, summary: 'Remove an overlay note' },
  { op: 'export.add', input: { shot: 'Shot ID', file: 'Existing work ZIP file ID', name: 'Display name of the local package' }, summary: 'Record a shot input package generated in the screen' },
];

function summaryLine(shot: ReturnType<typeof model>['shots'][number]) {
  return `[${shot.id}] ${shot.name}, starts ${shot.start} s, lasts ${shot.duration} s${shot.accepted ? ', video accepted' : ''}`;
}

function protect<T>(run: () => T) {
  try { return run(); }
  catch (error) {
    if (!(error instanceof Reject)) throw error;
    return { error: error.code, summary: error.message };
  }
}
const plugin: PluginLogic = {
  describe: () => ({
    id: ID, title: TITLE, version: VERSION, operations,
    markGuide: 'A selection identifies a shot and its local time, and includes the video version ID when a version is being viewed.',
    aiGuide: 'A reusable 2D storyboard and animatic. The default concept is a short shot list. Scope by shot ID to read prompt, time keys, shared references, take trims and overlay notes. Use partial edits. Keep a manually edited final prompt unless the person asks to change it. To remove a video version, use take.remove with the specified version ID from the selection or scoped shot. Images and videos stay in AIC work files. The screen prepares local shot packages for the person to use.',
  }),
  initialize: () => [{ id: '$~0.0', prefix: PREFIX.project, type: 'project', after: DEFAULT_PROJECT }],
  plan: (state, op, context: CallContext) => protect(() => planOperation(state, op.op, object(op.input ?? {}, 'Input'), (index) => index === 0 && op.as ? op.as : `$~${context.stepIndex}.${index}`)),
  validate,
  extractRefs: contentRefs,
  resolveTarget(state, target) {
    const record = state.records[target.id];
    return record ? { found: true, label: `${record.type} ${target.id}${(record.content as Input).name ? ` ${String((record.content as Input).name)}` : ''}` } : { found: false };
  },
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Prepare and copy the shot prompt in the storyboard screen.' }),
  interpretSelection(state, selection) {
    const text = selection.text.toLowerCase().trim();
    const matches = (item: { id: string; name: string }) => selection.targets.includes(item.id) || item.id === text || item.name.toLowerCase() === text;
    return { candidates: [
      ...list(state, 'take').filter(matches).map((take) => ({ id: take.id, label: take.name, why: 'Selected video version' })),
      ...list(state, 'shot').filter(matches).map((shot) => ({ id: shot.id, label: shot.name, why: 'Selected storyboard shot' })),
    ] };
  },
  project(state, scope) {
    return protect(() => {
      const full = model(state);
      const wanted = scope?.targets?.length ? scope.targets : scope?.target ? [scope.target] : [];
      if (!wanted.length) return {
        text: [`${full.project.name}. ${full.scenes.length} scenes, ${full.shots.length} shots, ${full.duration} s.`, ...full.scenes.flatMap((scene) => [`[${scene.id}] ${scene.name}`, ...full.shots.filter((shot) => shot.scene === scene.id).map(summaryLine)])].join('\n'),
        json: full,
        scopeLabel: 'Storyboard shot list',
      };
      const recordIds = new Set<string>();
      const details = wanted.map((id) => {
        const record = state.records[id];
        if (!record) throw new Reject(`Cannot find storyboard record ${id}.`, 'TARGET_NOT_FOUND');
        recordIds.add(id);
        const shot = full.shots.find((item) => item.id === id);
        if (!shot) return { id, type: record.type, ...(record.content as object) };
        const scene = full.scenes.find((item) => item.id === shot.scene);
        const frames = full.frames.filter((item) => item.shot === id).map((frame) => ({ ...frame, resolvedFile: resolveFrameFile(full, frame) }));
        const versions = full.takes.filter((item) => item.shot === id);
        const notes = full.notes.filter((item) => item.shot === id);
        const assets = refsFor(full, shot);
        for (const item of [...frames, ...versions, ...notes, ...assets]) recordIds.add(item.id);
        return { ...shot, effectiveRatio: effectiveRatio(full.project, scene, shot), effectiveFields: effectiveFields(full.project, scene, shot), finalPrompt: effectivePrompt(full.project, scene, shot), frames, versions, notes, assets };
      });
      return { text: JSON.stringify(details, null, 2), json: details, scopeLabel: 'Storyboard record details', records: [...recordIds] };
    });
  },
  describeSelection(state, { selection }) {
    return protect(() => {
      const envelope = object(selection, 'Selection');
      const value = object(envelope.payload ?? envelope, 'Selection payload');
      const id = value.shot;
      const gone = typeof id === 'string' && !state.records[id] ? [id] : [];
      if (gone.length) return { text: `Previously selected shot ${id} is no longer present.`, targets: [], gone };
      const shot = need(state, id, 'shot');
      const seconds = number(value.time ?? 0, 'Selection time', 0, shot.duration);
      const text = `[${shot.id}] ${shot.name}, ${seconds} s into the shot.`;
      if (typeof value.take !== 'string') return { text, targets: [shot.id], gone };
      const record = state.records[value.take];
      if (!record) return { text: `${text} Previously viewed version ${value.take} is gone.`, targets: [shot.id], gone: [value.take] };
      const take = need(state, value.take, 'take');
      if (take.shot !== shot.id) return { text, targets: [shot.id], gone };
      return { text: `${text} Viewing video version [${take.id}] ${take.name}${shot.accepted === take.id ? ' (accepted)' : ''}.`, targets: [shot.id, take.id], gone };
    });
  },
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = plugin;
export { plugin };
