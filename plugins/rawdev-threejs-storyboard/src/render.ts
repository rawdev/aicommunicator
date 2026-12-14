// AI 의 그림(docs/ko/history/draft_plugin_3d.md 4.3절, 8.2절): 보기 조건을 읽고 SVG 로 그린다. 코어가 같은 SVG 로 PNG 도 만든다. 비율은 16:9 다.
// 여러 순간이나 시점은 칸으로 나누어 한 장에 담고, 칸마다 왼쪽 위에 무엇인지 적는다. 모르는 값은 조용히 빼지 않고 거절한다.
import { TD, type Camera, type Highlight, type Index, type Preset, type When, type World } from './draw.js';
import { activeOf, type Scene } from './model.ts';
import { cameraInput, fmt, got, isObject, LIMIT, onlyKeys, Reject, sec, some, whenText } from './values.ts';

export const WIDTH = 1280;
export const HEIGHT = 720;
/** 글로 된 출력의 한도(코어의 1MB)보다 조금 작게 잡는다. */
const MAX_SVG = 1000000;
/** 칸이 많아도 칸 하나가 쓸 수 있는 삼각형. 이보다 적으면 괴수 하나도 상자가 되어 무엇인지 알아볼 수 없다. */
const LEAST = 2000;
/** 그림 한 장의 삼각형이 이보다 많아지면 칸마다 작게 보이는 물체부터 그리지 않는다. 칸이 12개이고 물체가 수백 개여도 2초 안에 그린다. */
const MOST = 36000;
/** 칸 하나에서는 이만큼까지다. */
const MOST_ONE = 24000;
const MAX_CUTS = 12;
const MAX_STRIP = 6;
const MAX_SHEET = 4;

export const VIEWS = [
  { summary: 'A cut at a moment, through the camera of that cut. Add camera or preset to look from somewhere else', input: { shot: 'A cut id such as s3', time: 'Seconds from the start of the cut or clip. 0 when left out' }, example: { shot: 's3', time: 0.8 } },
  { summary: 'The first moment of several cuts in one picture, to see the flow', input: { shots: `A list of up to ${MAX_CUTS} cut ids, or "all"` }, example: { shots: 'all' } },
  { summary: 'Several moments of one cut or clip side by side, to see the motion', input: { strip: `A list of up to ${MAX_STRIP} times in seconds. Use it with shot or clip` }, example: { shot: 's3', strip: [0, 1, 2] } },
  { summary: 'A clip at a moment, or a pose', input: { clip: 'A clip id such as k1', pose: 'A pose id such as ps1' }, example: { clip: 'k1', time: 1.4 } },
  { summary: 'Look from a set side with everything in the picture, or from several sides at once. With pose it fits the character and what it holds, not the whole scene', input: { preset: 'front, back, left, right, top or iso', sheet: `A list of up to ${MAX_SHEET} of those names` }, example: { pose: 'ps1', sheet: ['front', 'left', 'top', 'iso'] } },
  { summary: 'Look through any camera. The view in a selection from the person fits here as it is', input: { camera: '{ target, from (or yaw, pitch, distance), lens (or fov), roll?, projection? }' }, example: { camera: { target: [0, 1, 0], from: [3, 2, 4], lens: 35 } } },
  { summary: 'One shape made by code, alone. In read_content it gives the code of the shape', input: { model: 'A shape id such as m1', lines: 'Only for read_content: [first, last] line of the code' }, example: { model: 'm1', sheet: ['front', 'left', 'iso'] } },
  { summary: 'Marks on top of any of these pictures', input: { skeleton: 'true draws the bones and joints', labels: 'true writes the joint names', ids: 'true paints every character and prop in one flat color of its own', highlight: '{ joints: [{ character, joint }], props: [ids], parts: [{ record, part }] }' }, example: { shot: 's3', skeleton: true, highlight: { joints: [{ character: 'c1', joint: 'leftHand' }] } } },
];
const FIELDS = VIEWS.flatMap((v) => Object.keys(v.input));

const bad = (message: string) => new Reject('INVALID_INPUT', message);
const presetOf = (v: unknown, what: string): Preset => { if (typeof v !== 'string' || !Object.hasOwn(TD.PRESETS, v)) throw bad(`${what} is one of ${Object.keys(TD.PRESETS).join(', ')}. Got: ${got(v)}`); return v as Preset; };

/** 칸 하나: 어느 순간을 어느 카메라로. camera 가 null 이면 그 순간의 카메라(컷이면 컷의 것, 아니면 장면의 기본 시점)다. */
interface Cell { when: When; camera: Camera | null; preset: Preset | null; title: string }
export interface Look { ix: Index; cells: Cell[]; columns: number; ids: boolean; skeleton: boolean; labels: boolean; highlight: Highlight | null; name: string }

/** 정해진 시점이 맞출 장면. 자세를 볼 때는 그 캐릭터와 든 것에만 맞춘다. 길과 집이 있는 장면 전체에 맞추면 자세가 점이 되어 보이지 않는다. */
function framed(ix: Index, world: World, when: When): World {
  if (!when || !('pose' in when)) return world;
  const who = ix.poses.get(when.pose)!.character;
  const held = (id: string | null): boolean => { const p = id === null ? undefined : ix.props.get(id); return p !== undefined && (p.attach ? p.attach.character === who : held(p.parent)); };
  return { ...world, hidden: new Set([...world.hidden, ...[...ix.characters.keys()].filter((id) => id !== who), ...[...ix.props.keys()].filter((id) => !held(id))]) };
}

/** 이 모양 하나만 있는 장면. 원래 장면의 빛과 바탕을 쓴다. */
function aloneIndex(m: Scene, model: string): Index {
  const { name, joints } = m.ix.models.get(model)!;
  const place = { name, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], color: '#9aa5ad', hidden: false };
  return TD.index({ ...m.body, shots: [], poses: [], clips: [],
    characters: joints.length ? [{ ...place, id: 'shape', source: { model }, proportions: null, scale: 1 }] : [],
    props: joints.length ? [] : [{ ...place, id: 'shape', shape: 'model', model, parent: null, attach: null, scale: [1, 1, 1] }] }, m.ix.meshes);
}

function highlightInput(m: Scene, v: unknown): Highlight {
  if (!isObject(v)) throw bad(`highlight is { joints: [{ character, joint }], props: [ids], parts: [{ record, part }] }. Got: ${got(v)}`);
  onlyKeys(v, ['joints', 'props', 'parts'], 'highlight');
  const list = (x: unknown, what: string): unknown[] => { if (x === undefined) return []; if (!Array.isArray(x) || x.length > LIMIT.prop) throw bad(`highlight.${what} is a list. Got: ${got(x)}`); return x; };
  return {
    joints: list(v.joints, 'joints').map((x) => { if (!isObject(x) || typeof x.character !== 'string' || !m.ix.characters.has(x.character)) throw new Reject('TARGET_NOT_FOUND', `highlight.joints has { character, joint } with a character of this scene. Got: ${got(x)}`); if (typeof x.joint !== 'string' || !TD.jointIndex(m.ix, x.character).has(x.joint)) throw new Reject('TARGET_NOT_FOUND', `${x.character} has no joint ${got(x.joint)}`); return [x.character, x.joint]; }),
    props: list(v.props, 'props').map((x) => { if (typeof x !== 'string' || !(m.ix.props.has(x) || m.ix.characters.has(x))) throw new Reject('TARGET_NOT_FOUND', `highlight.props has ids of props. Got: ${got(x)}`); return x; }),
    parts: list(v.parts, 'parts').map((x) => { const model = isObject(x) && typeof x.record === 'string' && (m.ix.characters.has(x.record) || m.ix.props.has(x.record)) ? TD.modelOf(m.ix, x.record) : null; if (!model || !model.parts.some((p) => p.name === (x as { part: unknown }).part)) throw new Reject('TARGET_NOT_FOUND', `highlight.parts has { record, part } with a part of a shape made by code. Got: ${got(x)}`); return [(x as { record: string }).record, (x as { part: string }).part]; }),
  };
}

/** 보기 조건을 읽는다. 조건이 없으면 처음 볼 순간을, 처음 볼 것을 정하지 않았고 컷이 있으면 컷을 모은 그림을 그린다. */
export function lookOf(m: Scene, v: Record<string, unknown>): Look {
  onlyKeys(v, FIELDS, 'the view');
  const { ix } = m;
  const has = (k: string) => v[k] !== undefined;
  const clash = (a: string, list: string[]) => { const x = list.filter(has); if (has(a) && x.length) throw bad(`${a} cannot be used with ${x.join(', ')}`); };
  const flag = (k: string) => { if (has(k) && typeof v[k] !== 'boolean') throw bad(`${k} is true or false. Got: ${got(v[k])}`); return v[k] === true; };
  const find = (k: string, map: Map<string, unknown>, word: string) => { const id = v[k]; if (typeof id !== 'string' || !map.has(id)) throw new Reject('TARGET_NOT_FOUND', `There is no ${word} ${got(id)}. ${word[0].toUpperCase()}${word.slice(1)}s: ${some([...map.keys()], 30) || 'none'}`); return id; };
  if (has('lines')) throw bad('lines is for read_content with model');
  clash('shots', ['shot', 'clip', 'pose', 'time', 'strip', 'sheet', 'preset', 'camera', 'model']);
  clash('strip', ['sheet', 'pose', 'time', 'model']);
  clash('sheet', ['preset', 'camera']);
  clash('preset', ['camera']);
  clash('model', ['shot', 'clip', 'pose', 'time', 'highlight']);
  clash('shot', ['clip', 'pose']);
  clash('clip', ['pose']);
  clash('pose', ['time']);
  const marks = { ids: flag('ids'), skeleton: flag('skeleton'), labels: flag('labels'), highlight: has('highlight') ? highlightInput(m, v.highlight) : null };

  if (has('shots') || (m.order.length > 0 && m.body.scene.active === null && !['shot', 'clip', 'pose', 'time', 'strip', 'sheet', 'preset', 'camera', 'model'].some(has))) {
    let ids: string[];
    let more = 0;
    if (!has('shots')) { ids = m.order.slice(0, MAX_CUTS); more = m.order.length - ids.length; } else if (v.shots === 'all') {
      ids = m.order;
      if (!ids.length) throw new Reject('INVALID_STATE', 'There are no cuts yet. Add them with shot.add');
      if (ids.length > MAX_CUTS) throw bad(`There are ${ids.length} cuts, and one picture holds ${MAX_CUTS}. Give a list of ids. The first ones: ${m.order.slice(0, MAX_CUTS).join(', ')}`);
    } else {
      if (!Array.isArray(v.shots) || !v.shots.length || v.shots.length > MAX_CUTS) throw bad(`shots is "all" or a list of 1 to ${MAX_CUTS} cut ids. Got: ${got(v.shots)}`);
      ids = v.shots.map((x) => { if (typeof x !== 'string' || !ix.shots.has(x)) throw new Reject('TARGET_NOT_FOUND', `There is no cut ${got(x)}. Cuts: ${some(m.order, 30) || 'none'}`); return x; });
    }
    const cells = ids.map((id, i): Cell => { const c = ix.shots.get(id)!; return { when: { shot: id, t: 0 }, camera: null, preset: null, title: `${m.order.indexOf(id) + 1}  ${id}  ${c.name}  ${sec(c.length)}${more && i === ids.length - 1 ? `  (+${more} more cuts)` : ''}` }; });
    return { ix, cells, columns: cells.length === 1 ? 1 : cells.length <= 4 ? 2 : cells.length <= 9 ? 3 : 4, ...marks, name: 'cuts' };
  }

  // 순간
  const model = has('model') ? find('model', ix.models, 'shape') : null;
  const shot = has('shot') ? ix.shots.get(find('shot', ix.shots, 'cut'))! : null;
  const clip = has('clip') ? ix.clips.get(find('clip', ix.clips, 'clip'))! : null;
  const pose = has('pose') ? find('pose', ix.poses, 'pose') : null;
  const timed = shot ?? clip;
  const time = (x: unknown, what: string) => { if (!timed) throw bad(`${what} goes with shot or clip`); if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > timed.length + 1e-6) throw bad(`${what} is 0 to ${fmt(timed.length, 4)} seconds (the length of ${timed.id}). Got: ${got(x)}`); return Math.min(x, timed.length); };
  const at = (t: number): When => (shot ? { shot: shot.id, t } : { clip: clip!.id, t });
  const when: When = model ? null : timed ? at(has('time') ? time(v.time, 'time') : 0) : pose ? { pose } : has('time') || has('strip') ? at(time(v.time, has('time') ? 'time' : 'strip')) : activeOf(m);
  const index = model ? aloneIndex(m, model) : ix;
  const what = model ?? (when === null ? 'rest' : 'shot' in when ? when.shot : 'clip' in when ? when.clip : when.pose);
  const base = { ix: index, ...marks };

  // 시점
  let camera: Camera | null = null;
  if (has('camera')) {
    if (!isObject(v.camera)) throw bad(`camera is { target, from (or yaw, pitch, distance), lens (or fov) }. Got: ${got(v.camera)}`);
    const { projection, ...rest } = v.camera;
    onlyKeys(rest, ['target', 'from', 'yaw', 'pitch', 'distance', 'fov', 'lens', 'roll'], 'camera');
    if (projection !== undefined && projection !== 'perspective' && projection !== 'orthographic') throw bad(`projection is perspective or orthographic. Got: ${got(projection)}`);
    camera = { ...cameraInput(rest, 'camera', TD.worldAt(ix, when).camera), ...(projection === undefined ? {} : { projection: projection as Camera['projection'] }) };
  }
  const preset = has('preset') ? presetOf(v.preset, 'preset') : model && !camera ? 'iso' : null;
  if (has('sheet')) {
    if (!Array.isArray(v.sheet) || !v.sheet.length || v.sheet.length > MAX_SHEET) throw bad(`sheet is a list of 1 to ${MAX_SHEET} of ${Object.keys(TD.PRESETS).join(', ')}. Got: ${got(v.sheet)}`);
    const cells = v.sheet.map((x): Cell => ({ when, camera: null, preset: presetOf(x, 'sheet'), title: String(x) }));
    return { ...base, cells, columns: cells.length === 1 ? 1 : 2, name: `${what}-sheet` };
  }
  if (has('strip')) {
    if (!Array.isArray(v.strip) || !v.strip.length || v.strip.length > MAX_STRIP) throw bad(`strip is a list of 1 to ${MAX_STRIP} times in seconds. Got: ${got(v.strip)}`);
    const cells = v.strip.map((x): Cell => { const t = time(x, 'strip'); return { when: at(t), camera, preset, title: sec(t) }; });
    return { ...base, cells, columns: cells.length === 1 ? 1 : cells.length <= 4 ? 2 : 3, name: `${what}-strip` };
  }
  const t = when && 't' in when ? `-${fmt(when.t, 3)}s` : '';
  return { ...base, cells: [{ when, camera, preset, title: whenText(when) }], columns: 1, name: `${what}${t}${preset ? `-${preset}` : ''}` };
}

const n1 = (v: number) => String(TD.rnd(v, 1));
/** 칸의 왼쪽에 적는 글(y 는 위쪽 끝). 넓이를 모르므로 글자 수로 어림해 칸을 넘지 않게 자른다. */
function titleText(title: string, w: number, y = 0): string {
  const size = Math.max(11, w / 32);
  let used = 0;
  let out = '';
  for (const c of title) { used += (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58) * size; if (used > w - size * 2.5) { out += '...'; break; } out += c; }
  const wide = Math.min(w, [...out].reduce((s, c) => s + (c.charCodeAt(0) > 0x2e80 ? 1 : 0.58) * size, 0) + size);
  return `<rect x="0" y="${n1(y)}" width="${n1(wide)}" height="${n1(size * 1.6)}" fill="#20242a" fill-opacity="0.72"/><text x="${n1(size * 0.5)}" y="${n1(y + size * 1.15)}" font-family="Arial, sans-serif" font-size="${n1(size)}" fill="#ffffff" xml:space="preserve">${TD.xml(out)}</text>`;
}

/**
 * 그림 한 장. 칸이 여럿이면 삼각형의 한도를 나누어 쓰고, 그래도 글이 max 보다 길면 한도를 줄여 tries 번까지 다시 그린다. share 는 처음에 쓸 한도의 몫이다.
 */
export function draw(look: Look, { max = MAX_SVG, share = 1, tries = 3 } = {}): { svg: string; triangles: number; faces: number } {
  const rows = Math.ceil(look.cells.length / look.columns);
  const cols = look.columns;
  const gap = look.cells.length > 1 ? 4 : 0;
  // 칸은 언제나 16:9 이고 그림 전체도 16:9 다(줄 사이의 틈도 그 비율로 좁힌다). 줄이 모자라면 아래를 비운다
  const gapY = gap / TD.ASPECT;
  const w = (WIDTH - gap * (cols - 1)) / cols;
  const h = w / TD.ASPECT;
  const total = { w: WIDTH, h: Math.max(HEIGHT, Math.round(rows * h + gapY * (rows - 1))) };
  const bg = look.ix.scene.background;
  const render = (k: number) => {
    let triangles = 0;
    let faces = 0;
    const cells = look.cells.map((c, i) => {
      const world = TD.worldAt(look.ix, c.when);
      const camera = c.preset ? TD.presetCamera(look.ix, framed(look.ix, world, c.when), c.preset) : c.camera ?? world.camera;
      const p = TD.paint(look.ix, world, camera, w, h, { ids: look.ids, skeleton: look.skeleton, labels: look.labels, highlight: look.highlight, budget: Math.max(TD.MAX_TRIANGLES / look.cells.length, LEAST) * k, most: Math.min(MOST_ONE, MOST / look.cells.length) * k });
      triangles += p.triangles;
      faces += p.faces;
      // 모양을 상자로 바꾸어 그렸거나 작은 것을 뺐으면 칸의 아래에 적는다. 출력의 계약에는 글을 함께 보내는 칸이 없다. 작은 칸에서도 잘리지 않게 짧게 쓴다
      const note = [p.boxes ? `${p.boxes} ${p.boxes > 1 ? 'shapes' : 'shape'} as plain boxes` : '', p.left ? `${p.left} small ${p.left > 1 ? 'objects' : 'object'} left out` : ''].filter(Boolean).join(', ');
      const words = `${look.cells.length > 1 ? titleText(c.title, w) : ''}${note ? titleText(note, w, h - Math.max(11, w / 32) * 1.6) : ''}`;
      const x = (i % cols) * (w + gap);
      const y = Math.floor(i / cols) * (h + gapY);
      // 칸마다 안쪽 svg 로 두어 넘친 면이 이웃 칸을 덮지 않게 한다
      return `<svg x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" viewBox="0 0 ${n1(w)} ${n1(h)}"><rect width="100%" height="100%" fill="${bg}"/>${p.body}${words}</svg>`;
    });
    const back = look.cells.length > 1 ? '#ffffff' : bg;
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${total.w}" height="${total.h}" viewBox="0 0 ${total.w} ${total.h}"><rect width="100%" height="100%" fill="${back}"/>${cells.join('')}</svg>`, triangles, faces };
  };
  let out = render(share);
  // 넘친 만큼 줄여 다시 그린다. 글의 길이는 삼각형의 수만큼 줄지는 않으므로 조금 더 줄인다
  for (let k = share, n = 0; out.svg.length > max && n < tries; n += 1) { k *= Math.min(0.6, max / out.svg.length * 0.8); out = render(k); }
  return out;
}
