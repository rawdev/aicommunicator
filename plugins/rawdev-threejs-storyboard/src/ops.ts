// 3D 스토리보드의 조작(docs/ko/history/draft_plugin_3d.md 6절). 조작마다 입력을 엄격하게 보고, 틀리면 AI 가 고칠 수 있게 받는 값을 적어 거절한다.
// AI 가 적게 쓰도록 바꿀 칸만 받는다. 요약에는 바뀐 손발의 위치와 이상해 보이는 것(범위, 바닥, 파고듦, 빈 그림)을 적어, 그림을 보기 전에 숫자로 확인하게 한다.
// 모양의 코드는 model.add 와 model.set 에서만 돈다(shape.js). 그 점은 plan 의 답과 함께 모양 파일로 만든다(model.store 는 옛 모양의 점을 파일로 옮긴다).
import { TD, type Attach, type MeshPart, type Proportions, type ShapePart, type Target, type Vec3, type When, type World } from './draw.js';
import { clipTime, cameraKeysInput, cutCamera, detach, dropFromShots, dropJoints, Edit, hideInput, idsInput, jointInput, jointsInput, jointsOf, keepTurned, keyNotes, need, placeOf, playInput, putKey, report, rootInput, rootOf, sceneOf, setOnly, shotReport, tracksOf, usedJoints, whenInput, type Handler, type KeyNotes, type Out, type Work } from './edit.ts';
import { buildScene, codeOf, FORMATS, glbLinks, isInline, meshSize, nameOf, SHAPE_FIELDS, SHAPES, validSurface, wordKey, type AnyModelContent, type CharacterContent, type ClipContent, type ModelContent, type OutputContent, type OutputFormat, type OutputOf, type PoseContent, type PropContent, type Scene, type ShotContent, type TrackContent, type Type } from './model.ts';
import { boxText, label, usersOf } from './read.ts';
import { splitReferences } from './references.js';
import { buildShape, partName, SHAPE_LIMITS, ShapeError, type Shape } from './shape.js';
import { actionInput, anglesInput, boolInput, cameraInput, colorInput, easeInput, eyeText, FILE_ID, fmt, got, isObject, LIMIT, many, nameInput, numInput, onlyKeys, pointInput, pt, q, Reject, scaleInput, sec, sizeInput, some, timeInput, turnText, whenText } from './values.ts';
import type { CallContext, PlanFile, StateSnapshot } from '@aic/plugin-sdk';

const bad = (message: string) => new Reject('INVALID_INPUT', message);
/** 바꿀 칸이 하나도 없으면 거절한다. */
const needChange = (input: Record<string, unknown>, what: string) => { if (Object.keys(input).length < 2) throw bad(`${what} needs id and at least one field to change`); };
/** 이미 있는 이름이면 번호를 붙인다. 이름을 적지 않았을 때만 쓴다. */
const freeName = (base: string, used: string[]) => { for (let n = 1; ; n += 1) { const t = n === 1 ? base : `${base} ${n}`; if (!used.includes(t)) return t; } };

// --- 캐릭터 ---

// 마네킹마다 다른 옅은 색. 색을 적지 않아도 사람을 구분할 수 있다
const PEOPLE = ['#b9c2cc', '#d9a066', '#7ea6c9', '#9fbf8f', '#c98fa6', '#c9bd7e'];
function sourceInput(w: Work, v: unknown): CharacterContent['source'] {
  if (v === undefined || v === 'mannequin') return 'mannequin';
  if (!isObject(v)) throw bad(`source is "mannequin" or { model: "m1" } (a shape made by code that has joints). Got: ${got(v)}`);
  onlyKeys(v, ['model'], 'source');
  const { id } = need(w.s, v.model, 'model', 'source.model');
  if (!w.m.ix.models.get(id)!.joints.length) throw bad(`${id} has no joints, so it cannot be a character. Use it as a prop: prop.add { shape: "model", model: ${q(id)} }, or add joint(...) to its code`);
  return { model: id };
}
function proportionsInput(v: unknown, base: Proportions | null): Proportions {
  if (v === null) return TD.proportionsOf();
  if (!isObject(v)) throw bad(`proportions is { height, shoulders, armLength, legLength, build }: height in meters, the others are times the usual person (1). Got: ${got(v)}`);
  onlyKeys(v, Object.keys(TD.PROPORTIONS), 'proportions');
  const out = { ...TD.proportionsOf(base) };
  if (v.height !== undefined) out.height = TD.rnd(numInput(v.height, 'height (meters)', 0.1, 100), 4);
  for (const k of ['shoulders', 'armLength', 'legLength', 'build'] as const) if (v[k] !== undefined) out[k] = TD.rnd(numInput(v[k], `${k} (times the usual person)`, 0.2, 5), 4);
  return out;
}
const CHARACTER = ['name', 'source', 'position', 'rotation', 'proportions', 'scale', 'color', 'hidden'];
function characterFields(w: Work, base: CharacterContent): CharacterContent {
  const { input: i } = w;
  const c = { ...base };
  if (i.source !== undefined) c.source = sourceInput(w, i.source);
  const man = c.source === 'mannequin';
  if (man && i.scale !== undefined) throw bad('A mannequin takes proportions.height instead of scale');
  if (!man && i.proportions !== undefined) throw bad('proportions works for mannequins. For a shape made by code use scale');
  c.proportions = man ? (i.proportions === undefined ? c.proportions ?? TD.proportionsOf() : proportionsInput(i.proportions, c.proportions)) : null;
  c.scale = man ? 1 : i.scale === undefined ? c.scale : TD.rnd(numInput(i.scale, 'scale', 0.001, 1000), 4);
  if (i.name !== undefined) c.name = nameInput(i.name, 'name', w.ctx);
  if (i.position !== undefined) c.position = pointInput(i.position, 'position');
  if (i.rotation !== undefined) c.rotation = anglesInput(i.rotation, 'rotation');
  if (i.color !== undefined) c.color = colorInput(i.color, 'color');
  if (i.hidden !== undefined) c.hidden = boolInput(i.hidden, 'hidden');
  return c;
}

// --- 자세 ---

/** 다른 자세나 클립의 순간에서 이 캐릭터의 값. 이 캐릭터에 없는 관절은 뺀다. */
function valuesFrom(w: Work, characterId: string, from: When): { joints: Record<string, Vec3>; root: Vec3 } {
  const all = TD.poseAt(w.m.ix, from).characters;
  const p = all.get(characterId) ?? [...all.values()][0];
  const mine = new Set(jointsOf(w, characterId));
  if (!p) return { joints: {}, root: [0, 0, 0] };
  return { joints: Object.fromEntries([...p.joints].filter(([k]) => mine.has(k)).map(([k, v]) => [k, TD.anglesOf(v)])), root: TD.rnd3(p.root, 4) };
}
/** pose.add 와 pose.set 의 joints 와 root. 바뀐 관절의 이름을 돌려준다. */
function poseFields(w: Work, c: PoseContent): string[] {
  const { input: i } = w;
  const changed: string[] = [];
  if (i.joints !== undefined) for (const [k, v] of jointsInput(w, c.character, i.joints, true)) { if (v) c.joints[k] = v; else delete c.joints[k]; changed.push(k); }
  if (i.root !== undefined) {
    const key = rootOf(w, c.character);
    const r = rootInput(i.root, key);
    if (r.position) c.root = r.position;
    if (r.rotation) c.joints[key] = r.rotation;
    changed.push(key);
  }
  c.joints = keepTurned(c.joints);
  return changed;
}

// --- 소품 ---

const PROP = ['name', 'shape', 'size', 'radius', 'height', 'model', 'parent', 'attach', 'position', 'rotation', 'scale', 'color', 'hidden'];
function attachInput(w: Work, v: unknown): Attach | null {
  if (v === null) return null;
  if (!isObject(v)) throw bad(`attach is { character, joint } or null. Got: ${got(v)}`);
  onlyKeys(v, ['character', 'joint'], 'attach (its place on the joint goes in position and rotation)');
  const { id } = need(w.s, v.character, 'character', 'attach.character');
  return { character: id, joint: jointInput(w, id, v.joint, 'attach.joint') };
}
function parentInput(w: Work, v: unknown, self: string | null): string | null {
  if (v === null) return null;
  const { id } = need(w.s, v, 'prop', 'parent');
  for (let p: string | null = id, n = 0; p !== null && n < 600; p = w.m.ix.props.get(p)?.parent ?? null, n += 1) if (p === self) throw bad(`${id} is inside ${self}, so it cannot hold ${self}`);
  return id;
}
/** 도형과 크기. 도형을 바꾸면 새 도형의 크기만 남긴다. 적지 않은 크기는 흔한 크기다. */
function shapeFields(w: Work, base: PropContent | null): Pick<PropContent, 'shape' | 'size' | 'radius' | 'height' | 'model'> {
  const { input: i } = w;
  const shape = (i.shape ?? base?.shape) as PropContent['shape'];
  if (!SHAPES.includes(shape)) throw bad(`shape is one of ${SHAPES.join(', ')}. Got: ${got(i.shape)}`);
  const takes = SHAPE_FIELDS[shape];
  for (const k of ['size', 'radius', 'height', 'model']) if (i[k] !== undefined && !takes.includes(k)) throw bad(`A ${shape} has no ${k}. It takes ${takes.join(' and ') || 'no size fields'}`);
  const was = base?.shape === shape ? base : null;
  const list = (n: number, words: string, fallback: number[]) => { if (i.size === undefined) return was?.size ?? fallback; if (!Array.isArray(i.size) || i.size.length !== n) throw bad(`size of a ${shape} is ${words} in meters. Got: ${got(i.size)}`); return i.size.map((x, k) => sizeInput(x, `size[${k}]`)); };
  const one = (k: 'radius' | 'height', fallback: number) => (i[k] === undefined ? was?.[k] ?? fallback : sizeInput(i[k], k));
  if (shape === 'box') return { shape, size: list(3, '[x, y, z]', [1, 1, 1]) };
  if (shape === 'plane') return { shape, size: list(2, '[x, z]', [10, 10]) };
  if (shape === 'sphere') return { shape, radius: one('radius', 0.5) };
  if (shape === 'cylinder' || shape === 'cone') return { shape, radius: one('radius', 0.5), height: one('height', 1) };
  if (shape === 'model') return { shape, model: need(w.s, i.model ?? was?.model, 'model', 'model').id };
  return { shape };
}
const half = (p: Pick<PropContent, 'shape' | 'size' | 'radius' | 'height'>) => (p.shape === 'box' ? p.size![1] / 2 : p.shape === 'sphere' ? p.radius! : p.shape === 'cylinder' || p.shape === 'cone' ? p.height! / 2 : 0);

// --- 모양 ---

function build(code: string): Shape {
  try { return buildShape(code); } catch (e) {
    if (e instanceof ShapeError) throw bad(`${e.message}. Nothing was changed`);
    throw e;
  }
}
/**
 * 파일에 둔 모양의 record. 점은 모양 파일로 plan 의 답과 함께 만들고(w.file), record 에는 그 임시 이름(코어가 파일 id 로 바꾼다)과 점의 글자 수를 둔다.
 * fileName 은 사람이 작업의 파일 목록에서 알아보게 짓는다(docs/ko/history/draft_3d_shape_files.md 10절 10번). 코어는 경로의 마지막 조각만 쓰므로 / 와 \ 는 빈칸으로 바꾼다.
 */
function stored(w: Work, c: Pick<ModelContent, 'name' | 'code' | 'joints' | 'parts'>, mesh: MeshPart[], digest: string, fileName: string): ModelContent {
  const file = w.file(TD.meshFile(mesh, c.parts, digest), fileName.replace(/[\\/]+/g, ' '));
  return { name: c.name, code: c.code, joints: c.joints, parts: c.parts, file, size: meshSize(mesh), digest };
}
function codeInput(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) throw bad(`code is JavaScript text that makes the shape with part(...), box(...), ball(...) and so on. Got: ${got(v)}`);
  const code = v.replace(/\r\n?/g, '\n');
  if (code.length > SHAPE_LIMITS.code) throw bad(`code is longer than ${SHAPE_LIMITS.code} characters (${code.length})`);
  return code;
}
function shapeText(x: Shape): string {
  return `${many(x.parts.length, 'part')} (${some(x.parts.map((p) => p.name), 12)}), ${x.joints.length ? `${many(x.joints.length, 'joint')} (${some(x.joints.map((j) => j[0]), 24)})` : 'no joints'}, ${many(x.parts.reduce((s, p) => s + p.triangles, 0), 'triangle')}, ${boxText(TD.unionBox(x.parts.map((p) => p.box))!)}`;
}

// --- 컷 ---

const SHOT = ['name', 'action', 'length', 'play', 'camera', 'hide', 'transition', 'zoom'];
function shotMotion(c: ShotContent, input: Record<string, unknown>) {
  if (input.transition !== undefined) c.transition = numInput(input.transition, 'transition (seconds)', 0, c.length);
  else if (c.transition !== undefined) c.transition = Math.min(c.length, c.transition);
  if (input.zoom !== undefined) {
    if (input.zoom !== 'linear' && input.zoom !== 'log') throw bad('zoom is linear or log');
    c.zoom = input.zoom;
  }
}
/** play 의 클립 가운데 가장 늦게 끝나는 것의 길이. 클립이 없으면 2초. */
const lengthOf = (w: Work, play: ShotContent['play']) => { const l = play.flatMap((p) => (p.clip !== undefined ? [w.e.get<ClipContent>(p.clip).length - (p.from ?? 0)] : [])); return l.length ? TD.rnd(Math.max(0.1, ...l), 4) : 2; };
const lengthInput = (v: unknown, what: string) => { const t = timeInput(v, what); if (t < 0.01) throw bad(`${what} is at least 0.01 seconds. Got: ${t}`); return t; };
/** 목록의 어느 컷 뒤에 넣은 새 목록. after 가 null 이면 맨 앞이다. */
function placeAfter(w: Work, rest: string[], ids: string[], after: unknown): string[] {
  if (after === undefined) return [...rest, ...ids];
  if (after === null) return [...ids, ...rest];
  const i = rest.indexOf(need(w.s, after, 'shot', 'after').id);
  if (i < 0) throw bad(`after is a cut that stays where it is, or null for the beginning. Got: ${got(after)}`);
  return [...rest.slice(0, i + 1), ...ids, ...rest.slice(i + 1)];
}

function setReferences(w: Work, input: Record<string, unknown>) {
  onlyKeys(input, ['id', 'references'], 'shot references');
  const { id } = need(w.s, input.id, 'shot', 'id');
  const shot = w.e.get<ShotContent>(id);
  if (!Array.isArray(input.references) || input.references.length > LIMIT.references) throw bad(`references must be a list of up to ${LIMIT.references} anchors`);
  const saved = new Map((shot.references ?? []).map(({ t, file }) => [t, file]));
  const starts = new Set<number>();
  const references = input.references.map((anchor) => {
    if (!isObject(anchor)) throw bad('Each reference is { t, file } with a work image file ID or null for a gap');
    onlyKeys(anchor, ['t', 'file'], 'reference');
    const t = timeInput(anchor.t, 'reference start');
    const { file } = anchor;
    if (starts.has(t)) throw bad(`There is already a reference start at ${sec(t)} in ${id}`);
    starts.add(t);
    const existing = saved.has(t) && saved.get(t) === file;
    if (t >= shot.length && !existing) throw bad(`A new reference start must be before the end of ${id} (${sec(shot.length)})`);
    if (file !== null && (typeof file !== 'string' || !FILE_ID.test(file) || (!existing && w.s.files?.[file]?.kind !== 'image'))) throw bad('Choose an image file in this work, or use null for a gap');
    return { t, file };
  }).sort((a, b) => a.t - b.t);
  w.e.set(id, { ...shot, references });
  return { id, count: references.length };
}

// --- 조작 ---

export const OPERATIONS: Record<string, Handler> = {
  'character.add': (w) => {
    onlyKeys(w.input, CHARACTER, 'character.add');
    const source = sourceInput(w, w.input.source);
    const list = w.m.body.characters;
    const base: CharacterContent = { name: '', source, position: [0, 0, 0], rotation: [0, 0, 0], proportions: source === 'mannequin' ? TD.proportionsOf() : null, scale: 1, color: PEOPLE[list.length % PEOPLE.length], hidden: false };
    const c = characterFields(w, base);
    if (!c.name) c.name = freeName(source === 'mannequin' ? 'Mannequin' : nameOf(w.m, source.model), list.map((x) => x.name));
    w.e.add(w.fresh(0), 'character', c);
    return `Added character ${q(c.name)} at ${pt(c.position)}`;
  },
  'character.set': (w) => {
    onlyKeys(w.input, ['id', ...CHARACTER], 'character.set');
    const { id } = need(w.s, w.input.id, 'character', 'id');
    needChange(w.input, 'character.set');
    const c = characterFields(w, w.e.get<CharacterContent>(id));
    const keep = new Set(c.source === 'mannequin' ? TD.mannequinJoints().map((j) => j[0]) : w.m.ix.models.get(c.source.model)!.joints.map((j) => j[0]));
    const lost = dropJoints(w, id, keep);
    w.e.set(id, c);
    const kept = w.input.source === undefined || lost || !usedJoints(w.m, id).size ? '' : ' Its poses, motion and what it holds stay, because the new shape has all their joints. Arms and legs can have other lengths now, so check hands and feet.';
    return `Changed ${id} ${q(c.name)}: ${Object.keys(w.input).filter((k) => k !== 'id').join(', ')}.${lost}${kept}`;
  },
  'character.remove': (w) => {
    const ids = new Set(idsInput(w, 'character'));
    const gone = new Set(ids);
    const said: string[] = [];
    for (const p of w.m.body.poses) if (ids.has(p.character)) { w.e.remove(p.id); gone.add(p.id); }
    const tracks = w.m.body.clips.flatMap((c) => c.tracks.filter((t) => ids.has(t.target.character ?? '')).map((t) => t.id));
    for (const t of tracks) w.e.remove(t);
    // 이 캐릭터만 움직이던 클립은 빈 것이 되므로 함께 지운다
    const empty = w.m.body.clips.filter((c) => c.tracks.length > 0 && c.tracks.every((t) => ids.has(t.target.character ?? ''))).map((c) => c.id);
    for (const c of empty) { w.e.remove(c); gone.add(c); }
    const held = w.m.body.props.filter((p) => p.attach && ids.has(p.attach.character)).map((p) => p.id);
    for (const p of held) detach(w, p);
    const cuts = dropFromShots(w, gone);
    for (const id of ids) w.e.remove(id);
    const poses = [...gone].filter((id) => w.m.ix.poses.has(id));
    if (poses.length) said.push(`removed its poses ${some(poses, 12)}`);
    if (empty.length) said.push(`removed the clips that moved only it ${some(empty, 12)}`);
    const mixed = w.m.body.clips.filter((c) => !empty.includes(c.id) && c.tracks.some((t) => ids.has(t.target.character ?? ''))).map((c) => c.id);
    if (mixed.length) said.push(`removed its keys from ${some(mixed, 12)}`);
    if (cuts.length) said.push(`cuts ${some(cuts, 12)} no longer play them`);
    if (held.length) said.push(`${some(held, 12)} stayed where the hand or joint was in the rest pose`);
    return `Removed ${[...ids].map((id) => label(w.m, id)).join(', ')}${said.length ? `. Also ${said.join('; ')}` : ''}`;
  },

  'pose.add': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['character', 'name', 'from', 'joints', 'root'], 'pose.add');
    const { id: character } = need(w.s, i.character, 'character', 'character');
    const c: PoseContent = { name: i.name === undefined ? freeName('Pose', w.m.body.poses.map((p) => p.name)) : nameInput(i.name, 'name', w.ctx), character, joints: {}, root: [0, 0, 0] };
    if (i.from !== undefined) Object.assign(c, valuesFrom(w, character, whenInput(w, i.from, 'from', ['pose', 'clip'])));
    poseFields(w, c);
    const id = w.fresh(0);
    w.e.add(id, 'pose', c);
    const after = w.e.after();
    return `Added pose ${q(c.name)} of ${character} with ${many(Object.keys(c.joints).length, 'turned joint')}.${report(after, { pose: id }, jointsOf(w, character).slice(0, 1).map((k) => [character, k]))}`;
  },
  'pose.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', 'name', 'joints', 'root'], 'pose.set');
    const { id } = need(w.s, i.id, 'pose', 'id');
    needChange(i, 'pose.set');
    const was = w.e.get<PoseContent>(id);
    const c: PoseContent = { ...was, joints: { ...was.joints } };
    if (i.name !== undefined) c.name = nameInput(i.name, 'name', w.ctx);
    const changed = poseFields(w, c);
    w.e.set(id, c);
    const said = changed.map((k) => `${k} ${turnText(wordKey(w.m, c.character, k), c.joints[k] ?? [0, 0, 0]) || 'at rest'}`);
    return `Changed pose ${id} ${q(c.name)} of ${c.character}${said.length ? `: ${some(said, 12)}` : ''}.${said.length ? report(w.e.after(), { pose: id }, changed.map((k) => [c.character, k])) : ''}`;
  },
  'pose.reach': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['pose', 'clip', 't', 'character', 'end', 'target', 'pole', 'ease'], 'pose.reach');
    if ((i.pose === undefined) === (i.clip === undefined)) throw bad('pose.reach needs pose (a pose id), or clip, t and character');
    let when: Exclude<When, null>;
    let character: string;
    if (i.pose !== undefined) {
      for (const k of ['clip', 't', 'ease']) if (i[k] !== undefined) throw bad(`${k} goes with clip, not with pose`);
      const p = need(w.s, i.pose, 'pose', 'pose');
      when = { pose: p.id };
      character = w.e.get<PoseContent>(p.id).character;
      if (i.character !== undefined && i.character !== character) throw bad(`${p.id} is a pose of ${character}, not of ${got(i.character)}`);
    } else {
      const clip = need(w.s, i.clip, 'clip', 'clip').id;
      if (i.t === undefined) throw bad('pose.reach in a clip needs t, the seconds in the clip');
      when = { clip, t: clipTime(w, clip, i.t) };
      const who = [...new Set(w.m.ix.clips.get(clip)!.tracks.flatMap((t) => (t.target.character ? [t.target.character] : [])))];
      if (i.character === undefined && who.length !== 1) throw bad(`pose.reach in a clip needs character. ${clip} moves ${who.join(', ') || 'no character yet'}`);
      character = need(w.s, i.character ?? who[0], 'character', 'character').id;
    }
    const end = jointInput(w, character, i.end, 'end');
    const { ix } = w.m;
    const man = ix.characters.get(character)!.source === 'mannequin';
    if (man && !/(Hand|Foot)$/.test(end)) throw bad(`end of a mannequin is leftHand, rightHand, leftFoot or rightFoot. Got: ${end}`);
    const world = TD.worldAt(ix, when);
    const tree = TD.jointTree(ix, character);
    const up = tree[tree[TD.jointIndex(ix, character).get(end)!].parent]?.parent ?? -1;
    if (up < 0) throw bad(`${end} needs two joints above it (like a hand below an elbow and a shoulder)`);
    const shoulder = TD.mPos(world.characters.get(character)!.W[up]);
    const { point, words } = targetInput(w, world, i.target, shoulder, man && /Hand$/.test(end) ? 0.11 * TD.proportionsOf(ix.characters.get(character)!.proportions).height / 1.7 : 0);
    const pole = i.pole === undefined ? null : pointInput(i.pole, 'pole (where the elbow or knee points to)');
    const r = TD.reach(ix, world.pose, character, end, point, pole);
    if (!r) throw bad(`${end} cannot be placed this way. The two joints above it have no length`);
    const notes: KeyNotes = { alone: [], text: [] };
    if ('pose' in when) { const c = w.e.get<PoseContent>(when.pose); w.e.patch(when.pose, { joints: keepTurned({ ...c.joints, ...r.joints }) }); } else if ('clip' in when) for (const [k, v] of Object.entries(r.joints)) putKey(w, when.clip, { character, joint: k }, 'rotation', when.t, v, i.ease === undefined ? undefined : easeInput(i.ease), notes);
    const turns = Object.entries(r.joints).map(([k, v]) => `${k} ${turnText(wordKey(w.m, character, k), v) || 'at rest'}`).join(', ');
    const far = r.reachable ? '' : r.miss < 0.01 ? ' It is stretched out straight to get there.' : ` The target is too far: ${end} is stretched toward it and misses by ${fmt(r.miss)}. Move the body closer.`;
    const held = r.held.length ? ` Stopped at the usual range of a person: ${r.held.map((h) => `${h.joint} ${h.word} ${fmt(h.value, 1)} (wanted ${fmt(h.wanted, 1)})`).join(', ')}${r.reachable ? `, so it misses by ${fmt(r.miss)}` : ''}. Turn the body or give pole to help.` : '';
    const at = r.miss < 0.01 ? `${end} of ${character} is now at ${pt(r.at)}${words}` : `${end} of ${character} is at ${pt(r.at)}, ${fmt(r.miss)} from the target ${pt(point)}`;
    return `${at} in ${whenText(when)}: ${turns}.${far}${held}${'clip' in when ? keyNotes(notes, when.clip) : ''}`;
  },
  'pose.remove': (w) => {
    const ids = idsInput(w, 'pose');
    const cuts = dropFromShots(w, new Set(ids));
    for (const id of ids) w.e.remove(id);
    return `Removed ${ids.map((id) => label(w.m, id)).join(', ')}${cuts.length ? `. Cuts ${some(cuts, 12)} no longer play it` : ''}`;
  },

  'clip.add': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['name', 'length', 'fps', 'poses'], 'clip.add');
    const list = i.poses ?? [];
    if (!Array.isArray(list) || list.length > 200) throw bad(`poses is a list of { pose, t, ease? }. Got: ${got(i.poses)}`);
    const poses = list.map((x, n) => { if (!isObject(x)) throw bad(`poses[${n}] is { pose, t, ease? }. Got: ${got(x)}`); onlyKeys(x, ['pose', 't', 'ease'], `poses[${n}]`); return { p: w.e.get<PoseContent>(need(w.s, x.pose, 'pose', `poses[${n}].pose`).id), t: timeInput(x.t, `t of poses[${n}]`), ease: x.ease === undefined ? undefined : easeInput(x.ease) }; });
    const last = Math.max(0, ...poses.map((x) => x.t));
    const length = i.length === undefined ? last || 2 : lengthInput(i.length, 'length');
    if (last > length) throw bad(`A pose is at ${fmt(last, 4)} s, after the end of the clip (${fmt(length, 4)} s)`);
    const c: ClipContent = { name: i.name === undefined ? freeName('Clip', w.m.body.clips.map((x) => x.name)) : nameInput(i.name, 'name', w.ctx), length, fps: i.fps === undefined ? 30 : numInput(i.fps, 'fps', 1, 240) };
    const id = w.fresh(0);
    w.e.add(id, 'clip', c);
    // 캐릭터마다 그 자세들이 쓰는 관절을 모두 모아, 자세마다 키를 둔다. 적지 않은 관절은 그때 쉬는 자세다
    for (const who of new Set(poses.map((x) => x.p.character))) {
      const mine = poses.filter((x) => x.p.character === who).sort((a, b) => a.t - b.t);
      const twice = mine.find((x, n) => n > 0 && x.t === mine[n - 1].t);
      if (twice) throw bad(`Two poses of ${who} are at ${fmt(twice.t, 4)} s`);
      const track = (joint: string, channel: TrackContent['channel'], value: (p: PoseContent) => Vec3) => w.e.add(w.fresh(), 'track', { clip: id, target: { character: who, joint }, channel, keys: mine.map((x) => (x.ease && x.ease !== 'linear' ? [x.t, ...value(x.p), x.ease] : [x.t, ...value(x.p)])) });
      for (const k of new Set(mine.flatMap((x) => Object.keys(x.p.joints)))) track(k, 'rotation', (p) => p.joints[k] ?? [0, 0, 0]);
      if (mine.some((x) => x.p.root.some((v) => v !== 0))) track(rootOf(w, who), 'position', (p) => p.root);
    }
    return `Added clip ${q(c.name)}, ${sec(length)}${poses.length ? ` from ${many(poses.length, 'pose')} at ${some(poses.map((x) => fmt(x.t, 3)), 12)}` : '. Add keys with key.set'}`;
  },
  'clip.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', 'name', 'length', 'fps'], 'clip.set');
    const { id } = need(w.s, i.id, 'clip', 'id');
    needChange(i, 'clip.set');
    const c = { ...w.e.get<ClipContent>(id) };
    if (i.name !== undefined) c.name = nameInput(i.name, 'name', w.ctx);
    if (i.fps !== undefined) c.fps = numInput(i.fps, 'fps', 1, 240);
    let cut = 0;
    if (i.length !== undefined) {
      const length = lengthInput(i.length, 'length');
      // 짧아지면 뒤의 키를 빼고, 새 끝에 그때의 값을 키로 둔다. 잘린 구간의 이음이 ease 면 짧아진 구간에서 천천히 시작하고 끝나므로 그 사이는 조금 달라진다
      for (const t of w.m.ix.clips.get(id)!.tracks) {
        const kept = t.keys.filter((k) => k[0] <= length);
        if (kept.length === t.keys.length) continue;
        cut += t.keys.length - kept.length;
        const v = TD.trackAt(t, length);
        const end = t.channel === 'rotation' ? TD.anglesOf(v as [number, number, number, number]) : TD.rnd3(v, 4);
        w.e.patch(t.id, { keys: kept.length && kept[kept.length - 1][0] === length ? kept : [...kept, [length, ...end]] });
      }
      c.length = length;
    }
    w.e.set(id, c);
    return `Changed ${id} ${q(c.name)}: ${sec(c.length)}, ${fmt(c.fps)} fps${cut ? `. ${many(cut, 'key')} after the new end were removed, and the motion now ends where it was at that moment` : ''}`;
  },
  'clip.remove': (w) => {
    const ids = idsInput(w, 'clip');
    for (const id of ids) for (const t of w.m.ix.clips.get(id)!.tracks) w.e.remove(t.id);
    const cuts = dropFromShots(w, new Set(ids));
    for (const id of ids) w.e.remove(id);
    return `Removed ${ids.map((id) => label(w.m, id)).join(', ')}${cuts.length ? `. Cuts ${some(cuts, 12)} no longer play it` : ''}`;
  },

  'key.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['clip', 'character', 't', 'joints', 'root', 'props', 'ease'], 'key.set');
    const { id: clip } = need(w.s, i.clip, 'clip', 'clip');
    const t = clipTime(w, clip, i.t);
    const ease = i.ease === undefined ? undefined : easeInput(i.ease);
    const notes: KeyNotes = { alone: [], text: [] };
    const said: string[] = [];
    const changed: Array<[string, string]> = [];
    if (i.joints !== undefined || i.root !== undefined) {
      const { id: character } = need(w.s, i.character, 'character', 'character');
      if (i.joints !== undefined) for (const [k, v, raw] of jointsInput(w, character, i.joints, false)) { putKey(w, clip, { character, joint: k }, 'rotation', t, v!, ease, notes, raw); said.push(`${character} ${k} ${turnText(wordKey(w.m, character, k), v!) || '[0 0 0]'}`); changed.push([character, k]); }
      if (i.root !== undefined) {
        const joint = rootOf(w, character);
        const r = rootInput(i.root, joint);
        if (r.position) { putKey(w, clip, { character, joint }, 'position', t, r.position, ease, notes); said.push(`${character} whole body moved by ${pt(r.position)}`); }
        if (r.rotation) { putKey(w, clip, { character, joint }, 'rotation', t, r.rotation, ease, notes, r.raw); said.push(`${character} ${joint} ${turnText(wordKey(w.m, character, joint), r.rotation) || '[0 0 0]'}`); }
        changed.push([character, joint]);
      }
    } else if (i.character !== undefined) throw bad('key.set with character needs joints or root');
    if (i.props !== undefined) {
      if (!isObject(i.props)) throw bad(`props is { propId: { position?, rotation? } }. Got: ${got(i.props)}`);
      for (const [k, v] of Object.entries(i.props)) {
        const { id: prop } = need(w.s, k, 'prop', 'props');
        if (!isObject(v)) throw bad(`props.${k} is { position?, rotation? }. Got: ${got(v)}`);
        onlyKeys(v, ['position', 'rotation', 'scale', 'opacity'], `props.${k}`);
        if (v.position !== undefined) { const p = pointInput(v.position, `position of ${k}`); putKey(w, clip, { prop }, 'position', t, p, ease, notes); said.push(`${k} position ${pt(p)}`); }
        if (v.rotation !== undefined) { const a = anglesInput(v.rotation, `rotation of ${k}`); putKey(w, clip, { prop }, 'rotation', t, a, ease, notes, v.rotation); said.push(`${k} rotation [${a.map((x) => fmt(x)).join(' ')}]`); }
        if (v.scale !== undefined) {
          const scale = scaleInput(v.scale, `scale of ${k}`);
          if (scale.some((axis) => axis <= 0)) throw bad('An animated scale needs positive axes');
          putKey(w, clip, { prop }, 'scale', t, scale, ease, notes);
          said.push(`${k} scale ${pt(scale)}`);
        }
        if (v.opacity !== undefined) {
          const opacity = numInput(v.opacity, `opacity of ${k}`, 0, 1);
          putKey(w, clip, { prop }, 'opacity', t, [opacity, 0, 0], ease, notes);
          said.push(`${k} opacity ${opacity}`);
        }
      }
    }
    if (!said.length) throw bad('key.set needs something to key: character with joints or root, or props');
    return `Set keys at ${sec(t)} in ${label(w.m, clip)}: ${some(said, 12)}.${keyNotes(notes, clip)}${changed.length ? report(w.e.after(), { clip, t }, changed) : ''}`;
  },
  'key.move': (w) => {
    onlyKeys(w.input, ['clip', 't', 'to', 'character', 'joints', 'props'], 'key.move');
    const { clip, t, hits } = keysAt(w);
    const to = clipTime(w, clip, w.input.to, 'to');
    if (to === t) throw bad('to is the same as t');
    for (const h of hits) if (h.c.keys.some((k) => Math.abs(k[0] - to) < 0.0005)) throw bad(`${h.name} already has a key at ${fmt(to, 4)}. Remove it first with key.remove, or pick another time`);
    for (const h of hits) w.e.patch(h.id, { keys: h.c.keys.map((k, n) => (n === h.at ? [to, ...k.slice(1)] : k)).sort((a, b) => (a[0] as number) - (b[0] as number)) });
    return `Moved ${many(hits.length, 'key')} from ${sec(t)} to ${sec(to)} in ${label(w.m, clip)}: ${some(hits.map((h) => h.name), 12)}`;
  },
  'key.remove': (w) => {
    onlyKeys(w.input, ['clip', 't', 'character', 'joints', 'props'], 'key.remove');
    const { clip, t, hits } = keysAt(w);
    const empty = hits.filter((h) => h.c.keys.length === 1);
    for (const h of hits) if (h.c.keys.length === 1) w.e.remove(h.id); else w.e.patch(h.id, { keys: h.c.keys.filter((_, n) => n !== h.at) });
    return `Removed ${many(hits.length, 'key')} at ${sec(t)} from ${label(w.m, clip)}: ${some(hits.map((h) => h.name), 12)}${empty.length ? `. ${some(empty.map((h) => h.name), 12)} no longer move in this clip` : ''}`;
  },

  'scene.import': (w) => {
    onlyKeys(w.input, ['objects'], 'scene.import');
    const { objects } = w.input;
    if (!Array.isArray(objects) || !objects.length) throw bad('The GLB must have at least one object with a mesh');
    if (w.m.body.models.length + objects.length > LIMIT.model) throw bad(`A storyboard can have up to ${LIMIT.model} models. Import fewer objects`);
    if (w.m.body.props.length + objects.length > LIMIT.prop) throw bad(`A storyboard can have up to ${LIMIT.prop} props. Import fewer objects`);
    let totalSize = 0;
    let count = w.m.body.models.length;
    const addModel = (name: string, input: unknown, lods?: Array<string | null>) => {
      if (++count > LIMIT.model) throw bad(`A storyboard can have up to ${LIMIT.model} models including detail levels`);
      const where = `GLB object ${q(name)}`;
      if (!Array.isArray(input) || !input.length || input.length > SHAPE_LIMITS.parts) throw bad(`${where} needs 1 to ${SHAPE_LIMITS.parts} mesh parts`);
      const mesh: MeshPart[] = [];
      const parts: ShapePart[] = [];
      let size = 0;
      let triangles = 0;
      for (const part of input) {
        if (!isObject(part)) throw bad(`${where} has an invalid mesh part`);
        onlyKeys(part, ['name', 'color', 'v', 'i', 'n', 'surface'], 'GLB mesh part');
        if (typeof part.name !== 'string' || !partName(part.name) || parts.some((p) => p.name === part.name)
          || typeof part.v !== 'string' || typeof part.i !== 'string' || (part.n !== undefined && typeof part.n !== 'string')) throw bad(`${where} has an invalid mesh part`);
        if (part.surface !== undefined && !validSurface(part.surface)) throw bad(`${where} has an invalid material`);
        const packed = { v: part.v, i: part.i, ...(part.n === undefined ? {} : { n: part.n }) };
        size += meshSize([packed]);
        if (size > SHAPE_LIMITS.bytes || totalSize + size > LIMIT.meshes) throw bad(`${where} exceeds the storyboard mesh storage limit`);
        const measured = TD.measurePart(packed, 0);
        if (!measured || !measured.triangles || measured.box.some((x) => Math.abs(x) > SHAPE_LIMITS.size)) throw bad(`${where} has invalid mesh geometry`);
        triangles += measured.triangles;
        if (triangles > 100000) throw bad(`${where} has more than 100,000 triangles`);
        mesh.push(packed);
        parts.push({ name: part.name, color: colorInput(part.color, 'Base color'), joints: [], ...measured, ...(part.surface ? { surface: part.surface } : {}) });
      }
      totalSize += size;
      const model = w.fresh();
      w.e.add(model, 'model', { ...stored(w, { name, code: '', joints: [], parts }, mesh, TD.meshDigest(mesh), `shape ${name}`), ...(lods ? { lods } : {}) });
      return { model, color: parts[0].color };
    };
    for (const [index, obj] of objects.entries()) {
      if (!isObject(obj)) throw bad(`Object ${index + 1} has no mesh`);
      onlyKeys(obj, ['name', 'position', 'rotation', 'scale', 'parts', 'lods'], 'GLB object');
      const name = nameInput(obj.name, 'Object name', w.ctx);
      const where = `GLB object ${q(name)}`;
      const variants = obj.lods;
      if (variants !== undefined && (!Array.isArray(variants) || variants.length !== 2 || !variants.some(Boolean))) throw bad(`${where} has invalid GLB detail levels`);
      const lods = variants?.map((level, i) => level === null ? null : addModel(`${name.slice(0, 74)} LOD${i + 1}`, level).model);
      const { model, color } = addModel(name, obj.parts, lods);
      const prop: PropContent = {
        name, shape: 'model', model, parent: null, attach: null, hidden: false, color,
        position: pointInput(obj.position, `${where} position`), rotation: anglesInput(obj.rotation, `${where} rotation`), scale: scaleInput(obj.scale, `${where} scale`),
      };
      w.e.add(index === 0 ? w.fresh(0) : w.fresh(), 'prop', prop);
    }
    return `Imported ${many(objects.length, 'prop')} from Preview GLB`;
  },
  'model.add': (w) => {
    onlyKeys(w.input, ['name', 'code'], 'model.add');
    const name = w.input.name === undefined ? freeName('Shape', w.m.body.models.map((x) => x.name)) : nameInput(w.input.name, 'name', w.ctx);
    const code = codeInput(w.input.code);
    const x = build(code);
    // 새 모양의 id 는 코어가 정하므로 파일 이름에는 모양의 이름만 적는다
    w.e.add(w.fresh(0), 'model', stored(w, { name, code, joints: x.joints, parts: x.parts }, x.mesh, x.digest, `shape ${name}`));
    return `Made the shape ${q(name)}: ${shapeText(x)}. Put it in the scene with ${x.joints.length ? 'character.add { source: { model } }' : 'prop.add { shape: "model", model }'}`;
  },
  'model.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', 'name', 'code', 'replace'], 'model.set');
    const { id } = need(w.s, i.id, 'model', 'id');
    needChange(i, 'model.set');
    if (i.code !== undefined && i.replace !== undefined) throw bad('Give code (all of it) or replace (a few places), not both');
    const was = w.e.get<AnyModelContent>(id);
    const name = i.name === undefined ? was.name : nameInput(i.name, 'name', w.ctx);
    if (i.code === undefined && i.replace === undefined) {
      // 점이 record 안에 있는 옛 모양은 이름만 바꿔도 파일로 옮긴다(draft_3d_shape_files.md 8절 3번). 코드는 돌리지 않는다
      if (isInline(was)) { w.e.set(id, stored(w, { name, code: was.code, joints: was.joints, parts: was.parts }, was.mesh, was.digest, `shape ${id} ${name}`)); return `Renamed ${id} to ${q(name)}, and moved its points to a work file`; }
      w.e.set(id, { ...was, name });
      return `Renamed ${id} to ${q(name)}`;
    }
    const code = i.code !== undefined ? codeInput(i.code) : replaced(codeOf(w.m, id), i.replace);
    const users = w.m.body.characters.filter((c) => c.source !== 'mannequin' && c.source.model === id);
    const used = new Map(users.map((c) => [c.id, usedJoints(w.m, c.id)]));
    const x = build(code);
    const keys = new Set(x.joints.map((j) => j[0]));
    if (users.length && !keys.size) throw bad(`The new code has no joints, but ${users.map((c) => c.id).join(', ')} uses ${id} as a character. Keep the joints, or remove the character first. Nothing was changed`);
    const lost = [...used].flatMap(([c, all]) => [...all].filter(([k]) => !keys.has(k)).map(([k, where]) => `${c} ${k} (${where.join(', ')})`));
    if (lost.length) throw bad(`The new code has no longer these joints, but they are used: ${some(lost, 12)}. Keep their names, or remove those values first. Nothing was changed`);
    w.e.set(id, stored(w, { name, code, joints: x.joints, parts: x.parts }, x.mesh, x.digest, `shape ${id} ${name}`));
    // 옛 모양은 점을 견준다. 파일에 둔 모양은 plan 에 점이 오지 않으므로 색, 삼각형 수, 상자로 견준다
    const before = isInline(was) ? was.mesh : null;
    const sign = (p: ShapePart, mesh: MeshPart[] | null, n: number) => (mesh ? `${p.color} ${mesh[n].v} ${mesh[n].i}` : `${p.color} ${p.triangles} ${p.box.join(' ')}`);
    const old = new Map(was.parts.map((p, n) => [p.name, sign(p, before, n)]));
    const diff = x.parts.filter((p, n) => old.get(p.name) !== sign(p, before && x.mesh, n)).map((p) => p.name);
    const away = was.parts.filter((p) => !x.parts.some((y) => y.name === p.name)).map((p) => p.name);
    return `Changed the shape ${id} ${q(name)}. Parts that are new or different: ${some(diff, 12) || 'none'}${away.length ? `, gone: ${some(away, 12)}` : ''}. Now ${shapeText(x)}`;
  },
  'model.store': (w) => {
    onlyKeys(w.input, ['id'], 'model.store');
    const { id } = need(w.s, w.input.id, 'model', 'id');
    const was = w.e.get<AnyModelContent>(id);
    const left = (but: string) => w.m.body.models.filter((x) => x.file === undefined && x.id !== but).map((x) => x.id);
    if (!isInline(was)) { const rest = left(id); throw new Reject('INVALID_STATE', `${id} already keeps its points in ${was.file}. ${rest.length ? `Shapes that still keep their points in the work data: ${some(rest, 20)}` : 'Every shape keeps its points in a file'}`); }
    const c = stored(w, { name: was.name, code: was.code, joints: was.joints, parts: was.parts }, was.mesh, was.digest, `shape ${id} ${was.name}`);
    w.e.set(id, c);
    const rest = left(id);
    return `Moved the points of ${label(w.m, id)} (${many(c.size, 'character')}) to a work file. ${rest.length ? `Still in the work data: ${some(rest, 20)}` : 'Every shape keeps its points in a file now'}`;
  },
  'model.remove': (w) => {
    const ids = idsInput(w, 'model');
    for (const id of ids) { const users = usersOf(w.m, id); if (users.length) throw new Reject('INVALID_STATE', `${id} is used by ${some(users, 12)}. Remove them or give them another shape first`); }
    for (const id of ids) w.e.remove(id);
    return `Removed ${ids.map((id) => label(w.m, id)).join(', ')}`;
  },

  'prop.add': (w) => {
    const { input: i } = w;
    onlyKeys(i, PROP, 'prop.add');
    const shape = shapeFields(w, null);
    const attach = attachInput(w, i.attach ?? null);
    const parent = parentInput(w, i.parent ?? null, null);
    if (attach && parent) throw bad('Give attach (a joint) or parent (another prop), not both');
    const base = shape.shape === 'model' ? nameOf(w.m, shape.model!) : shape.shape[0].toUpperCase() + shape.shape.slice(1);
    const c: PropContent = {
      name: i.name === undefined ? freeName(base, w.m.body.props.map((p) => p.name)) : nameInput(i.name, 'name', w.ctx), parent, attach, ...shape,
      // 위치를 적지 않으면 바닥에 놓는다. 관절이나 묶음에 넣으면 그 자리다
      position: i.position === undefined ? [0, attach || parent ? 0 : TD.rnd(half(shape), 4), 0] : pointInput(i.position, 'position'),
      rotation: i.rotation === undefined ? [0, 0, 0] : anglesInput(i.rotation, 'rotation'), scale: i.scale === undefined ? [1, 1, 1] : scaleInput(i.scale, 'scale'),
      color: i.color === undefined ? '#9aa5ad' : colorInput(i.color, 'color'), hidden: i.hidden === undefined ? false : boolInput(i.hidden, 'hidden'),
    };
    const id = w.fresh(0);
    w.e.add(id, 'prop', c);
    return `Added ${shape.shape} ${q(c.name)}${placeText(w.e.after(), id)}`;
  },
  'prop.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', ...PROP], 'prop.set');
    const { id } = need(w.s, i.id, 'prop', 'id');
    needChange(i, 'prop.set');
    const { size: _s, radius: _r, height: _h, model: _m, ...was } = w.e.get<PropContent>(id);
    const c: PropContent = { ...was, ...shapeFields(w, w.e.get<PropContent>(id)) };
    if (i.name !== undefined) c.name = nameInput(i.name, 'name', w.ctx);
    if (i.attach !== undefined || i.parent !== undefined) {
      if (i.attach && i.parent) throw bad('Give attach (a joint) or parent (another prop), not both');
      c.attach = i.attach === undefined ? (i.parent === null ? c.attach : null) : attachInput(w, i.attach);
      c.parent = i.parent === undefined ? (c.attach ? null : c.parent) : parentInput(w, i.parent, id);
      // 관절에 새로 붙이면 그 관절 자리에서 시작하고, 떼거나 묶음을 바꾸면 지금 자리(쉬는 자세)를 지킨다
      const world = TD.worldAt(w.m.ix, null);
      if (c.attach && i.attach) Object.assign(c, { position: [0, 0, 0], rotation: [0, 0, 0] });
      else if (c.attach !== was.attach || c.parent !== was.parent) Object.assign(c, placeOf(world.props.get(id)!, c.parent ? world.props.get(c.parent)! : null));
    }
    if (i.position !== undefined) c.position = pointInput(i.position, 'position');
    if (i.rotation !== undefined) c.rotation = anglesInput(i.rotation, 'rotation');
    if (i.scale !== undefined) c.scale = scaleInput(i.scale, 'scale');
    if (i.color !== undefined) c.color = colorInput(i.color, 'color');
    if (i.hidden !== undefined) c.hidden = boolInput(i.hidden, 'hidden');
    w.e.set(id, c);
    return `Changed ${id} ${q(c.name)}: ${Object.keys(i).filter((k) => k !== 'id').join(', ')}${placeText(w.e.after(), id)}`;
  },
  'prop.glb': (w) => {
    const { id, files } = w.input;
    onlyKeys(w.input, ['id', 'files'], 'prop.glb');
    const record = need(w.s, id, 'prop', 'prop').id;
    const { glb: _previous, ...prop } = w.e.get<PropContent>(record);
    if (files === null) {
      w.e.set(record, prop);
      return `Unlinked the GLB files from ${record}`;
    }
    if (prop.shape === 'group' || !glbLinks(files)) throw bad('Select a drawable prop and give unique GLB file links with optional local offset and scale, or null to unlink');
    for (const { file } of files) {
      const facts = w.s.files?.[file];
      if (!facts || !/\.glb$/i.test(facts.fileName) || facts.kind !== 'other') throw bad(`${file} must be a GLB file in this work`);
    }
    w.e.set(record, { ...prop, glb: files });
    return `Linked ${many(files.length, 'GLB file')} to ${record}`;
  },
  'prop.remove': (w) => {
    const ids = new Set(idsInput(w, 'prop'));
    const asked = ids.size;
    // 안에 든 것도 함께 지운다
    for (let n = -1; n !== ids.size;) { n = ids.size; for (const p of w.m.body.props) if (p.parent !== null && ids.has(p.parent)) ids.add(p.id); }
    const tracks = w.m.body.clips.flatMap((c) => c.tracks.filter((t) => ids.has(t.target.prop ?? '')).map((t) => ({ clip: c.id, id: t.id })));
    for (const t of tracks) w.e.remove(t.id);
    dropFromShots(w, ids);
    for (const id of ids) w.e.remove(id);
    return `Removed ${some([...ids].map((id) => label(w.m, id)), 12)}${ids.size > asked ? ` (${ids.size - asked} of them were inside the others)` : ''}${tracks.length ? `. Their keys in ${some([...new Set(tracks.map((t) => t.clip))], 12)} were removed too` : ''}`;
  },

  'shot.add': (w) => {
    const { input: i } = w;
    onlyKeys(i, [...SHOT, 'after'], 'shot.add');
    const play = i.play === undefined ? [] : playInput(w, i.play);
    const length = i.length === undefined ? lengthOf(w, play) : lengthInput(i.length, 'length');
    const c: ShotContent = {
      name: i.name === undefined ? freeName(`Cut ${w.m.order.length + 1}`, w.m.body.shots.map((x) => x.name)) : nameInput(i.name, 'name', w.ctx),
      action: i.action === undefined ? '' : actionInput(i.action, w.ctx), length, play,
      camera: i.camera === undefined ? [] : cameraKeysInput(w, i.camera, [], length), hide: i.hide === undefined ? [] : hideInput(w, i.hide),
    };
    shotMotion(c, i);
    const id = w.fresh(0);
    w.e.add(id, 'shot', c);
    setOnly(w, 'scene', { ...sceneOf(w), shots: placeAfter(w, w.m.order, [id], i.after) });
    const after = w.e.after();
    // 글로 적은 컷 목록에는 카메라도 등장인물도 없으므로 그림 이야기를 하지 않는다
    const seen = c.camera.length || c.play.length ? shotReport(after, id) : '';
    return `Added cut ${after.order.indexOf(id) + 1} ${q(c.name)}, ${sec(length)}${i.length === undefined && play.length ? ' (the length of its clip)' : ''}.${seen}`;
  },
  'shot.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', ...SHOT], 'shot.set');
    const { id } = need(w.s, i.id, 'shot', 'id');
    needChange(i, 'shot.set');
    const c: ShotContent = { ...w.e.get<ShotContent>(id) };
    if (i.name !== undefined) c.name = nameInput(i.name, 'name', w.ctx);
    if (i.action !== undefined) c.action = actionInput(i.action, w.ctx);
    if (i.play !== undefined) c.play = playInput(w, i.play);
    if (i.hide !== undefined) c.hide = hideInput(w, i.hide);
    if (i.length !== undefined) c.length = lengthInput(i.length, 'length');
    if (i.camera !== undefined) c.camera = cameraKeysInput(w, i.camera, cutCamera(c.camera, c.length), c.length);
    const cut = cutCamera(c.camera, c.length) !== c.camera;
    c.camera = cutCamera(c.camera, c.length);
    shotMotion(c, i);
    w.e.set(id, c);
    const look = i.play !== undefined || i.hide !== undefined || i.camera !== undefined;
    const keys = i.camera === undefined ? '' : ` Camera: ${c.camera.length ? c.camera.map((k) => `t ${fmt(k.t, 3)} ${eyeText(k)}`).slice(0, 6).join('; ') : 'the scene camera'}.`;
    const inactive = i.length === undefined ? 0 : c.references?.filter(({ t }) => t >= c.length).length ?? 0;
    return `Changed cut ${id} ${q(c.name)}: ${Object.keys(i).filter((k) => k !== 'id').join(', ')}.${cut ? ' Camera keys after the new end were replaced by one key at the end.' : ''}${inactive ? ` ${many(inactive, 'reference start')} kept outside the cut and will not be shown.` : ''}${keys}${look ? shotReport(w.e.after(), id) : ''}`;
  },
  'shot.references': (w) => {
    const { id, count } = setReferences(w, w.input);
    return `Saved ${many(count, 'reference start')} for ${id}.`;
  },
  'scene.references': (w) => {
    const { cuts } = w.input;
    onlyKeys(w.input, ['cuts'], 'scene.references');
    if (!Array.isArray(cuts) || !cuts.length || cuts.length > LIMIT.shot) throw bad('cuts must be a list of { id, references }');
    const ids = new Set<string>();
    let count = 0;
    for (const cut of cuts) {
      if (!isObject(cut)) throw bad('cuts must be a list of { id, references }');
      const updated = setReferences(w, cut);
      if (ids.has(updated.id)) throw bad(`Cut ${updated.id} appears twice`);
      ids.add(updated.id);
      count += updated.count;
    }
    return `Saved ${many(count, 'reference start')} across ${many(ids.size, 'cut')}.`;
  },
  'shot.split': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['id', 't'], 'shot.split');
    const { id } = need(w.s, i.id, 'shot', 'id');
    const shot = w.e.get<ShotContent>(id);
    const t = timeInput(i.t, 'split time');
    const round = (value: number) => TD.rnd(value, 4);
    const remaining = round(shot.length - t);
    if (t < .01 || remaining < .01) throw bad('Both parts of a split cut must be at least 0.01 seconds');
    if (t < (shot.transition ?? 0)) throw bad('Split after the incoming camera transition');
    const [before, after] = splitReferences(shot, t, round);
    const leftCamera = shot.camera.filter((key) => key.t < t);
    const rightCamera = shot.camera.filter((key) => key.t > t).map((key) => ({ ...key, t: round(key.t - t) }));
    if (shot.camera.length) {
      const exact = shot.camera.find((key) => key.t === t);
      const ease = exact?.ease ?? leftCamera.at(-1)?.ease ?? 'linear';
      if (!exact && leftCamera.length && rightCamera.length && ease === 'ease') throw bad('Split at a camera key or a linear segment to preserve the eased camera motion');
      const { projection: _projection, ...camera } = TD.cameraAt(shot.camera, t, shot.zoom === 'log');
      if (shot.camera.at(-1)!.t >= t) leftCamera.push({ ...camera, t, ease: 'linear' });
      if (shot.camera[0].t <= t) rightCamera.unshift({ ...camera, t: 0, ease });
    }
    const play = shot.play.map((entry) => entry.clip ? { clip: entry.clip, from: round(Math.min(w.e.get<ClipContent>(entry.clip).length, (entry.from ?? 0) + t)) } : entry);
    const next = w.fresh(0);
    w.e.set(id, { ...shot, length: t, camera: leftCamera, references: before });
    w.e.add(next, 'shot', { ...shot, length: remaining, camera: rightCamera, play, transition: 0, references: after });
    const scene = sceneOf(w);
    const active = scene.active && 'shot' in scene.active && scene.active.shot === id && scene.active.t >= t
      ? { shot: next, t: round(scene.active.t - t) } : scene.active;
    setOnly(w, 'scene', { ...scene, active, shots: placeAfter(w, w.m.order, [next], id) });
    return `Split ${id} at ${sec(t)}. Reference starts follow both cuts, and a reference spanning the split continues on the second cut.`;
  },
  'shot.order': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['ids', 'after'], 'shot.order');
    if (!Array.isArray(i.ids) || !i.ids.length) throw bad(`ids is the list of cuts in their new order. With after, only the given cuts move. Got: ${got(i.ids)}`);
    const ids = [...new Set(i.ids.map((x) => need(w.s, x, 'shot', 'ids').id))];
    const rest = w.m.order.filter((x) => !ids.includes(x));
    if (i.after === undefined && rest.length) throw bad(`ids needs every cut, or give after to move only some. Missing: ${some(rest, 30)}`);
    const shots = placeAfter(w, rest, ids, i.after);
    setOnly(w, 'scene', { ...sceneOf(w), shots });
    return `The cuts are now in this order: ${some(shots.map((x) => label(w.m, x)), 40)}`;
  },
  'shot.remove': (w) => {
    const ids = idsInput(w, 'shot');
    const references = ids.reduce((count, id) => count + (w.e.get<ShotContent>(id).references?.length ?? 0), 0);
    const s = sceneOf(w);
    const active = s.active && 'shot' in s.active && ids.includes(s.active.shot) ? null : s.active;
    setOnly(w, 'scene', { ...s, active, shots: w.m.order.filter((x) => !ids.includes(x)) });
    for (const id of ids) w.e.remove(id);
    return `Removed ${ids.map((id) => label(w.m, id)).join(', ')}.${references ? ` ${many(references, 'reference start')} removed with these cuts. The original image files remain in the work.` : ''} Clips and poses stay. ${many(w.m.order.length - ids.length, 'cut')} left`;
  },

  'camera.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['target', 'from', 'yaw', 'pitch', 'distance', 'fov', 'lens', 'projection'], 'camera.set (the scene camera. The camera of a cut is in shot.set)');
    if (!Object.keys(i).length) throw bad('camera.set needs at least one field');
    if (i.projection !== undefined && i.projection !== 'perspective' && i.projection !== 'orthographic') throw bad(`projection is perspective or orthographic. Got: ${got(i.projection)}`);
    const { projection: _p, ...rest } = i;
    const { roll: _r, ...c } = cameraInput(rest, 'the scene camera', { roll: 0, ...w.m.body.camera });
    setOnly(w, 'camera', { ...c, projection: i.projection ?? w.m.body.camera.projection });
    return `The scene camera looks ${eyeText({ ...c, roll: 0 })}`;
  },
  'light.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['yaw', 'pitch', 'ambient', 'bloom'], 'light.set');
    if (!Object.keys(i).length) throw bad('light.set needs at least one of yaw, pitch and ambient');
    const l = { ...w.m.body.light };
    if (i.yaw !== undefined) l.yaw = TD.rnd(TD.wrap(numInput(i.yaw, 'yaw', -3600, 3600)), 2);
    if (i.pitch !== undefined) l.pitch = TD.rnd(numInput(i.pitch, 'pitch', -90, 90), 2);
    if (i.ambient !== undefined) l.ambient = TD.rnd(numInput(i.ambient, 'ambient', 0, 1), 2);
    if (i.bloom !== undefined) l.bloom = TD.rnd(numInput(i.bloom, 'bloom', 0, 2), 2);
    setOnly(w, 'light', l);
    return `The light comes from yaw ${fmt(l.yaw)} pitch ${fmt(l.pitch)}, ambient ${fmt(l.ambient)}`;
  },
  'scene.set': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['background', 'floor', 'active'], 'scene.set');
    if (!Object.keys(i).length) throw bad('scene.set needs at least one of background, floor and active');
    const s = { ...sceneOf(w) };
    if (i.background !== undefined) s.background = colorInput(i.background, 'background');
    if (i.floor !== undefined) s.floor = boolInput(i.floor, 'floor');
    if (i.active !== undefined) s.active = i.active === null ? null : whenInput(w, i.active, 'active', ['pose', 'clip', 'shot']);
    setOnly(w, 'scene', s);
    return `Scene: background ${s.background}, floor ${s.floor ? 'on' : 'off'}${i.active === undefined ? '' : `, opens at ${s.active ? whenText(s.active) : 'the first cut'}`}`;
  },

  'output.add': (w) => {
    const { input: i } = w;
    onlyKeys(i, ['name', 'file', 'format', 'of'], 'output.add');
    if (typeof i.file !== 'string' || !FILE_ID.test(i.file)) throw bad(`file is the id of a file in this work, such as file-3. Got: ${got(i.file)}`);
    const f = w.s.files?.[i.file];
    if (!f) throw new Reject('TARGET_NOT_FOUND', `There is no file ${i.file} in this work. Add the file first, then use its id`);
    const ext = /\.(mp4|glb|bvh|html|zip)$/i.exec(f.fileName)?.[1].toLowerCase();
    const format = (i.format ?? ext) as OutputFormat;
    if (!FORMATS.includes(format)) throw bad(`format is one of ${FORMATS.join(', ')}. Got: ${got(i.format)}`);
    if (f.kind === 'image' || (format !== 'bvh' && format !== 'html' && f.kind === 'text') || (ext !== undefined && ext !== format)) throw bad(`${i.file} (${q(f.fileName)}, ${f.mediaType}) is not a ${format} file`);
    const c: OutputContent = { name: i.name === undefined ? fileName(f.fileName, format) : nameInput(i.name, 'name', w.ctx), file: i.file, format, of: ofInput(w, i.of) };
    w.e.add(w.fresh(0), 'output', c);
    return `Added the ${format} file ${i.file} ${q(c.name)}${f.large ? ' (a large file)' : ''} to the outputs`;
  },
  'output.remove': (w) => {
    const ids = idsInput(w, 'output');
    for (const id of ids) w.e.remove(id);
    return `Removed ${ids.map((id) => label(w.m, id)).join(', ')} from the outputs. The files stay in the work`;
  },
};

// --- 조작의 도우미 ---

/** pose.reach 의 목표: 실제 공간의 점, 소품(어깨에서 가장 가까운 겉면), 다른 캐릭터의 관절. 손은 손 길이만큼 앞에서 멈춘다. */
function targetInput(w: Work, world: World, v: unknown, from: Vec3, hand: number): { point: Vec3; words: string } {
  if (Array.isArray(v)) return { point: pointInput(v, 'target'), words: '' };
  if (!isObject(v)) throw bad(`target is a point [x, y, z] in the world, { prop } or { character, joint }. Got: ${got(v)}`);
  let at: Vec3 | null;
  let words: string;
  if (v.prop !== undefined) {
    onlyKeys(v, ['prop'], 'target');
    const { id } = need(w.s, v.prop, 'prop', 'target.prop');
    at = TD.nearestOn(w.m.ix, world, id, from)?.at ?? null;
    if (!at) throw bad(`${id} is a group, so it has no surface. Give one of the props in it, or a point`);
    words = `, with the hand on ${label(w.m, id)}`;
  } else {
    onlyKeys(v, ['character', 'joint'], 'target');
    const { id } = need(w.s, v.character, 'character', 'target.character');
    const joint = jointInput(w, id, v.joint, 'target.joint');
    at = TD.jointPos(w.m.ix, world, id, joint)!;
    words = `, with the hand on ${id} ${joint}`;
  }
  const d = TD.sub(at, from);
  const l = TD.len(d);
  return { point: l > hand * 2 ? TD.add(from, TD.mulS(d, (l - hand) / l)) : at, words: hand ? words : words.replace('with the hand on', 'at') };
}
/** 클립의 어느 순간에 있는 키들. joints 와 props 로 좁힌다. 없으면 어느 시각에 키가 있는지 알리며 거절한다. */
function keysAt(w: Work): { clip: string; t: number; hits: Array<{ id: string; c: TrackContent; at: number; name: string }> } {
  const { input: i } = w;
  const { id: clip } = need(w.s, i.clip, 'clip', 'clip');
  const t = clipTime(w, clip, i.t);
  const character = i.character === undefined ? null : need(w.s, i.character, 'character', 'character').id;
  const names = (v: unknown, what: string) => { if (!Array.isArray(v) || !v.length) throw bad(`${what} is a list of ${what === 'props' ? 'prop ids' : 'joint names'}. Got: ${got(v)}`); return v; };
  const tracks = tracksOf(w, clip);
  let joints: string[] | null = null;
  if (i.joints !== undefined) {
    const who = character ?? (() => { const l = [...new Set(tracks.flatMap((x) => ('character' in x.c.target && x.c.target.character ? [x.c.target.character] : [])))]; if (l.length !== 1) throw bad(`joints needs character. ${clip} moves ${l.join(', ') || 'no character'}`); return l[0]; })();
    joints = names(i.joints, 'joints').map((x) => `${who} ${jointInput(w, who, x, 'joints')}`);
  }
  const props = i.props === undefined ? null : names(i.props, 'props').map((x) => need(w.s, x, 'prop', 'props').id);
  const nameOfTarget = (x: Target | TrackContent['target']) => ('prop' in x && x.prop !== undefined ? x.prop : `${(x as { character: string }).character} ${(x as { joint: string }).joint}`);
  const mine = tracks.filter(({ c }) => { const n = nameOfTarget(c.target); const prop = c.target.prop !== undefined; if (joints || props) return (prop ? props : joints)?.includes(n) ?? false; return !character || c.target.character === character; });
  const hits = mine.flatMap(({ id, c }) => { const at = c.keys.findIndex((k) => Math.abs(k[0] - t) < 0.001); return at < 0 ? [] : [{ id, c, at, name: `${nameOfTarget(c.target)}${c.channel === 'position' ? ' position' : ''}` }]; });
  if (!hits.length) { const times = [...new Set(mine.flatMap((x) => x.c.keys.map((k) => k[0])))].sort((a, b) => a - b); throw new Reject('TARGET_NOT_FOUND', `There is no such key at ${fmt(t, 4)} in ${clip}. ${times.length ? `Keys are at ${some(times.map((x) => fmt(x, 4)), 30)}` : 'Nothing there has keys'}`); }
  return { clip, t, hits };
}
/** 코드의 몇 곳만 바꾼다. from 은 그때의 코드에 꼭 한 번 나와야 한다. */
function replaced(code: string, v: unknown): string {
  const list = isObject(v) ? [v] : v;
  if (!Array.isArray(list) || !list.length || list.length > 50) throw bad(`replace is a list of { from, to }. Got: ${got(v)}`);
  let out = code;
  list.forEach((x, n) => {
    if (!isObject(x) || typeof x.from !== 'string' || !x.from || typeof x.to !== 'string') throw bad(`replace[${n}] is { from, to } with text in both. Got: ${got(x)}`);
    onlyKeys(x, ['from', 'to'], `replace[${n}]`);
    const from = x.from.replace(/\r\n?/g, '\n');
    const at = out.indexOf(from);
    if (at < 0) throw bad(`The from text of replace[${n}] is not in the code. Read the code with read_content and copy it exactly`);
    if (out.indexOf(from, at + 1) >= 0) throw bad(`The from text of replace[${n}] is in the code more than once. Use a longer piece that appears once`);
    out = out.slice(0, at) + x.to + out.slice(at + from.length);
  });
  if (out === code) throw bad('replace does not change the code');
  return codeInput(out);
}
/** 소품이 실제 공간의 어디에 놓였는지. 상자가 바닥 아래로 내려가면 알린다. */
function placeText(after: Scene, id: string): string {
  const p = after.ix.props.get(id)!;
  const world = TD.worldAt(after.ix, null);
  const b = TD.boundsOf(after.ix, world, id);
  if (!b) return ` at ${pt(TD.mPos(world.props.get(id)!))}`;
  return `: ${p.attach ? `on ${p.attach.character} ${p.attach.joint}, ` : p.parent ? `in ${p.parent}, ` : ''}world ${boxText(b)}${after.body.scene.floor && !p.attach && b[1] < -0.02 && b[4] > 0.02 ? `. Check: it goes ${fmt(-b[1])} below the floor` : ''}`;
}
const fileName = (name: string, format: string) => { const t = name.replace(/\.[A-Za-z0-9]+$/, '').split('').filter((c) => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127).join('').replace(/\s+/g, ' ').trim().replace(/^\$+/, '').slice(0, LIMIT.name).trim(); return t || `${format} file`; };
function ofInput(w: Work, v: unknown): OutputOf | null {
  if (v === undefined || v === null) return null;
  if (!isObject(v)) throw bad(`of is { shots?, character?, clip?, ids? }: what the file holds. Got: ${got(v)}`);
  onlyKeys(v, ['shots', 'character', 'clip', 'ids'], 'of');
  const list = (x: unknown, types: Type[], what: string) => { if (!Array.isArray(x) || !x.length) throw bad(`${what} is a list of ids. Got: ${got(x)}`); return [...new Set(x.map((y) => need(w.s, y, types, what).id))]; };
  const out: OutputOf = {};
  if (v.shots !== undefined) out.shots = list(v.shots, ['shot'], 'of.shots');
  if (v.character !== undefined) out.character = need(w.s, v.character, 'character', 'of.character').id;
  if (v.clip !== undefined) out.clip = need(w.s, v.clip, 'clip', 'of.clip').id;
  if (v.ids !== undefined) out.ids = list(v.ids, ['character', 'prop'], 'of.ids');
  return Object.keys(out).length ? out : null;
}

/** 조작 하나를 한다. as 는 요청이 준 임시 이름이다. */
export function operate(s: StateSnapshot, op: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): Out {
  const handler = Object.hasOwn(OPERATIONS, op.op) ? OPERATIONS[op.op] : undefined;
  if (!handler) throw bad(`Unknown operation ${op.op}. Operations: ${Object.keys(OPERATIONS).join(', ')}`);
  const input = op.input ?? {};
  if (!isObject(input)) throw bad('input is an object');
  let n = 0;
  const e = new Edit(s);
  const files: PlanFile[] = [];
  // 파일의 임시 이름. $~ 로 시작하는 이름은 코어가 파일 이름으로 받지 않고, 요청의 as 이름과 겹치면 안 된다
  const file = (text: string, fileName: string) => {
    let name = `$shape${ctx.stepIndex}`;
    for (let k = 2; ctx.tempNames.includes(name) || files.some((f) => f.name === name); k += 1) name = `$shape${ctx.stepIndex}-${k}`;
    files.push({ name, text, fileName });
    return name;
  };
  const summary = handler({ s, m: buildScene(s), e, input, ctx, file, fresh: (k) => { if (k === 0) return op.as ?? `$~${ctx.stepIndex}.0`; n += 1; return `$~${ctx.stepIndex}.${n}`; } });
  return { changes: e.changes(), summary: /[.?!]$/.test(summary) ? summary : `${summary}.`, ...(files.length ? { files } : {}) };
}
