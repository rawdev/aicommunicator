// 상태에서 장면을 한 번 정리해 둔다(docs/ko/history/draft_plugin_3d.md 5.2절). record 를 종류마다 모은 body 는 draw.js 의 TD.index 가 받는 모양이자 화면이 받는 JSON 이다.
// record 마다 칸의 모양을 보는 검사(recordProblem)도 여기 있다. 모양의 mesh 는 새 문맥에서 처음부터 다시 풀어 본다(코드를 돌린 문맥을 믿지 않는다).
// 호출마다 새로 만들고 전역에 두지 않는다. 모양의 코드는 여기서 돌지 않는다.
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { TD, type Character, type Clip, type Index, type JointDef, type Key, type Light, type MeshPart, type Model, type Pose, type Prop, type SceneBody, type SceneCamera, type ShapePart, type Shot, type Track, type Vec3, type When } from './draw.js';
import { COLOR, JOINT_NAME, oneLine, partName, reservedName, SHAPE_LIMITS } from './shape.js';
import { FILE_ID, LIMIT } from './values.ts';

type S = StateSnapshot;
// record 의 내용. id 는 record 가 가지므로 뺀다
export type CharacterContent = Omit<Character, 'id'>;
export type PoseContent = Omit<Pose, 'id'>;
export interface ClipContent { name: string; length: number; fps: number }
export type TrackContent = Omit<Track, 'id'> & { clip: string };
export type PropContent = Omit<Prop, 'id'>;
export interface ModelContent { name: string; code: string; joints: JointDef[]; parts: ShapePart[]; mesh: MeshPart[]; digest: string }
export type ShotContent = Omit<Shot, 'id'>;
export interface SceneContent { background: string; floor: boolean; active: When; shots: string[] }
export type OutputFormat = 'mp4' | 'glb' | 'bvh' | 'html';
export interface OutputOf { shots?: string[]; character?: string; clip?: string; ids?: string[] }
export interface OutputContent { name: string; file: string; format: OutputFormat; of: OutputOf | null }
export interface Output extends OutputContent { id: string }

export const TYPES = ['character', 'pose', 'clip', 'track', 'prop', 'model', 'shot', 'camera', 'light', 'scene', 'output'] as const;
export type Type = (typeof TYPES)[number];
export const PREFIX: Record<Type, string> = { character: 'c', pose: 'ps', clip: 'k', track: 'tr', prop: 'pr', model: 'm', shot: 's', camera: 'cam', light: 'li', scene: 'sc', output: 'ex' };
export const TYPE_WORD: Record<Type, string> = { character: 'a character', pose: 'a pose', clip: 'a clip', track: 'a track', prop: 'a prop', model: 'a shape made by code', shot: 'a cut', camera: 'the scene camera', light: 'the light', scene: 'the scene', output: 'an output file' };
export const FORMATS: readonly OutputFormat[] = ['mp4', 'glb', 'bvh', 'html'];
export const SHAPES = ['box', 'sphere', 'cylinder', 'cone', 'plane', 'model', 'group'] as const;
/** 도형마다 꼭 있어야 하는 칸. */
export const SHAPE_FIELDS: Record<(typeof SHAPES)[number], string[]> = { box: ['size'], sphere: ['radius'], cylinder: ['radius', 'height'], cone: ['radius', 'height'], plane: ['size'], model: ['model'], group: [] };

/** 번호가 있는 id 는 번호의 차례로, 임시 이름은 맨 뒤다. */
const idKey = (id: string): [number, number, string] => { const m = /^[a-z]+(\d+)$/.exec(id); return m ? [0, Number(m[1]), id] : [1, 0, id]; };
export const byId = (a: { id: string }, b: { id: string }) => { const x = idKey(a.id); const y = idKey(b.id); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); };

export interface Scene {
  s: S;
  body: SceneBody;
  ix: Index;
  /** 컷의 차례. */
  order: string[];
  /** 컷마다 전체에서 시작하는 시각. */
  starts: Map<string, number>;
  length: number;
  outputs: Output[];
  /** 하나뿐인 record 의 id. 없으면 null. */
  ids: { camera: string | null; light: string | null; scene: string | null };
}

const listOf = <C>(s: S, type: Type): Array<C & { id: string }> => Object.values(s.records).filter((r) => r.type === type).map((r) => ({ id: r.id, ...(r.content as C) })).sort(byId);

export function buildScene(s: S): Scene {
  const one = (type: Type) => Object.values(s.records).filter((r) => r.type === type).sort(byId)[0] ?? null;
  const [camera, light, scene] = [one('camera'), one('light'), one('scene')];
  const sc = (scene?.content ?? { ...TD.DEFAULT_SCENE, shots: [] }) as SceneContent;
  const shots = listOf<ShotContent>(s, 'shot');
  const at = new Map(shots.map((x) => [x.id, x]));
  const order = [...sc.shots.filter((id) => at.has(id)), ...shots.map((x) => x.id).filter((id) => !sc.shots.includes(id))];
  const tracks = new Map<string, Track[]>();
  for (const { clip, ...t } of listOf<TrackContent>(s, 'track')) { const l = tracks.get(clip); if (l) l.push(t); else tracks.set(clip, [t]); }
  const models = listOf<ModelContent>(s, 'model');
  const body: SceneBody = {
    characters: listOf<CharacterContent>(s, 'character'),
    models: models.map(({ id, name, joints, parts, digest }) => ({ id, name, joints, parts, digest })),
    poses: listOf<PoseContent>(s, 'pose'),
    clips: listOf<ClipContent>(s, 'clip').map((c): Clip => ({ ...c, tracks: tracks.get(c.id) ?? [] })),
    props: listOf<PropContent>(s, 'prop'),
    shots: order.map((id) => at.get(id)!),
    camera: (camera?.content ?? { ...TD.DEFAULT_CAMERA }) as SceneCamera,
    light: (light?.content ?? { ...TD.DEFAULT_LIGHT }) as Light,
    scene: { background: sc.background, floor: sc.floor, active: sc.active },
  };
  const starts = new Map<string, number>();
  let length = 0;
  for (const x of body.shots) { starts.set(x.id, TD.rnd(length, 4)); length += x.length; }
  return {
    s, body, order, starts, length: TD.rnd(length, 4),
    ix: TD.index(body, Object.fromEntries(models.map((m) => [m.id, m.mesh]))),
    outputs: listOf<OutputContent>(s, 'output'),
    ids: { camera: camera?.id ?? null, light: light?.id ?? null, scene: scene?.id ?? null },
  };
}

export const codeOf = (m: Scene, modelId: string) => (m.s.records[modelId].content as ModelContent).code;
export const meshOf = (m: Scene, modelId: string) => (m.s.records[modelId].content as ModelContent).mesh;
/** 이 클립이 움직이는 캐릭터와 소품. */
export const movedBy = (c: Clip) => [...new Set(c.tracks.map((t) => t.target.character ?? t.target.prop!))];
/** 컷이 쓰는 것마다 그것이 움직이는 캐릭터와 소품. */
export const playMoves = (m: Scene, p: { clip?: string; pose?: string }): string[] => (p.clip !== undefined ? movedBy(m.ix.clips.get(p.clip) ?? ({ tracks: [] } as unknown as Clip)) : [m.ix.poses.get(p.pose!)?.character ?? ''].filter(Boolean));
/** 처음 볼 순간: 정해 둔 것, 없으면 첫 컷의 처음, 컷도 없으면 쉬는 자세. */
/** turnText 에 줄 관절 이름. bend, side, twist 는 마네킹의 쉬는 자세에 맞춘 말이라, 코드로 만든 모양은 빈 글을 주어 각도만 적게 한다. */
export const wordKey = (m: Scene, character: string, joint: string) => (m.ix.characters.get(character)?.source === 'mannequin' ? joint : '');
export const activeOf = (m: Scene): When => m.body.scene.active ?? (m.order.length ? { shot: m.order[0], t: 0 } : null);
export const nameOf = (m: Scene, id: string) => m.ix.characters.get(id)?.name ?? m.ix.props.get(id)?.name ?? m.ix.models.get(id)?.name ?? m.ix.clips.get(id)?.name ?? m.ix.poses.get(id)?.name ?? m.ix.shots.get(id)?.name ?? m.outputs.find((x) => x.id === id)?.name ?? '';

// --- record 하나의 모양 ---

const num = (v: unknown, a: number, b: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
const vec = (v: unknown, n: number, a: number, b: number) => Array.isArray(v) && v.length === n && v.every((x) => num(x, a, b));
const text = (v: unknown, max: number, empty = false) => typeof v === 'string' && v.length <= max && (empty || v.length > 0) && v.split('\n').every(oneLine);
const line = (v: unknown) => text(v, LIMIT.name) && !(v as string).includes('\n');
const ref = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: unknown, need: string[], may: string[] = []): v is Record<string, unknown> => obj(v) && need.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => need.includes(k) || may.includes(k));
const color = (v: unknown) => typeof v === 'string' && COLOR.test(v);
const far = LIMIT.far;
const place = (v: unknown) => vec(v, 3, -far, far);
const turn = (v: unknown) => vec(v, 3, -180, 180);
const when = (v: unknown) => v === null || (keys(v, ['pose']) && ref(v.pose)) || (keys(v, ['clip', 't']) && ref(v.clip) && num(v.t, 0, LIMIT.time)) || (keys(v, ['shot', 't']) && ref(v.shot) && num(v.t, 0, LIMIT.time));
const lens = (v: Record<string, unknown>) => place(v.target) && num(v.yaw, -180, 180) && num(v.pitch, -90, 90) && num(v.distance, 0.005, far * 4) && num(v.fov, 0.5, 151);
const refs = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every(ref) && new Set(v).size === v.length;

/** 시간 차례이고 값이 숫자인 키 목록인가. */
function keysProblem(list: unknown, rotation: boolean): string {
  if (!Array.isArray(list) || !list.length) return 'keys is a list with at least one key';
  if (list.length > LIMIT.keys) return `keys has ${list.length} keys, and one track can have ${LIMIT.keys}`;
  let last = -1;
  for (const k of list as Key[]) {
    if (!Array.isArray(k) || k.length < 4 || k.length > 5 || !num(k[0], 0, LIMIT.time) || !vec(k.slice(1, 4), 3, rotation ? -180 : -far, rotation ? 180 : far) || (k.length === 5 && k[4] !== 'ease' && k[4] !== 'step')) return 'a key is [t, x, y, z] or [t, x, y, z, "ease" or "step"]';
    if (k[0] <= last) return `keys are in time order, and ${k[0]} comes after ${last}`;
    last = k[0];
  }
  return '';
}

/** 관절 나무가 맞는가. 부모가 늘 먼저 오고 뿌리는 처음 하나뿐이다. */
function jointsProblem(list: unknown): string {
  if (!Array.isArray(list) || list.length > SHAPE_LIMITS.joints) return `joints is a list of up to ${SHAPE_LIMITS.joints}`;
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i += 1) {
    const j = list[i];
    if (!Array.isArray(j) || j.length !== 3 || typeof j[0] !== 'string' || !JOINT_NAME.test(j[0]) || reservedName(j[0]) || seen.has(j[0]) || !vec(j[2], 3, -SHAPE_LIMITS.size, SHAPE_LIMITS.size)) return `joint ${i + 1} is not [name, parent, [x, y, z]] with its own name`;
    if (i === 0 ? j[1] !== null : typeof j[1] !== 'string' || !seen.has(j[1])) return `joint ${j[0]} has no parent before it`;
    seen.add(j[0]);
  }
  return '';
}

const LETTERS = /^[A-Za-z0-9+/]*$/;
/**
 * 모양의 결과를 처음부터 다시 본다: 글자, 번호, 무게, 상자, 삼각형 수, 지문, 한도. 코드는 돌리지 않는다.
 * quick 이면 점은 글자의 종류와 크기만 본다. 그때 빠진 것(점의 차례, 관절 번호)은 그리는 쪽(draw.js 의 modelParts)이 빈 부분으로 다루고, 지문은 화면이 본다.
 */
function modelProblem(c: Record<string, unknown>, quick: boolean): string {
  const L = SHAPE_LIMITS;
  if (!line(c.name)) return 'name';
  if (typeof c.code !== 'string' || c.code.length > L.code) return `code is text of up to ${L.code} characters`;
  const joints = jointsProblem(c.joints);
  if (joints) return joints;
  const names = new Set((c.joints as JointDef[]).map((j) => j[0]));
  const { parts, mesh } = c as { parts: unknown; mesh: unknown };
  if (!Array.isArray(parts) || !Array.isArray(mesh) || !parts.length || parts.length > L.parts || parts.length !== mesh.length) return `parts and mesh are lists of the same length, 1 to ${L.parts}`;
  let triangles = 0;
  let bytes = 0;
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i] as ShapePart;
    if (!keys(p, ['name', 'color', 'joints', 'triangles', 'box']) || typeof p.name !== 'string' || !partName(p.name) || seen.has(p.name) || !color(p.color) || !refs(p.joints, L.joints) || !p.joints.every((k) => names.has(k)) || (names.size > 0) !== (p.joints.length > 0)) return `part ${i + 1} is not { name, color, joints, triangles, box } with its own name and known joints`;
    seen.add(p.name);
    const raw = mesh[i] as MeshPart;
    if (!keys(raw, ['v', 'i'], ['w'])) return `the points of part ${p.name} are not { v, i, w? }`;
    bytes += String(raw.v).length + String(raw.i).length + String(raw.w ?? '').length;
    if (bytes > L.bytes) return `the points take more than ${L.bytes} bytes`;
    if ((p.joints.length > 1) !== (raw.w !== undefined)) return `the weights of part ${p.name} do not match its joints`;
    if (!vec(p.box, 6, -L.size, L.size)) return `the box of part ${p.name} does not match its points`;
    if (quick) {
      if (![raw.v, raw.i, raw.w ?? ''].every((x) => typeof x === 'string' && LETTERS.test(x)) || !Number.isInteger(p.triangles) || p.triangles < 1 || p.triangles * 3 > raw.i.length) return `the points of part ${p.name} cannot be read`;
    } else {
      const u = TD.measurePart(raw, p.joints.length);
      if (!u || !u.triangles) return `the points of part ${p.name} cannot be read`;
      if (u.box.some((x, k) => Math.abs(x - p.box[k]) > 1e-6)) return `the box of part ${p.name} does not match its points`;
      if (p.triangles !== u.triangles) return `the triangle count of part ${p.name} does not match`;
    }
    triangles += p.triangles;
    if (triangles > L.triangles) return `one shape can have ${L.triangles} triangles`;
  }
  return (quick ? typeof c.digest === 'string' && /^[0-9a-f]{16}$/.test(c.digest) : c.digest === TD.meshDigest(mesh as MeshPart[])) ? '' : 'the digest does not match the points';
}

/** 종류마다의 검사. 맞으면 빈 글, 아니면 무엇이 틀렸는지(칸 이름이나 문장). 다른 record 와의 관계는 logic.ts 의 validate 가 본다. */
const CHECKS: Record<Type, (c: Record<string, unknown>, quick: boolean) => string> = {
  character: (c) => {
    if (!keys(c, ['name', 'source', 'position', 'rotation', 'proportions', 'scale', 'color', 'hidden'])) return 'fields';
    const man = c.source === 'mannequin';
    if (!man && !(keys(c.source, ['model']) && ref(c.source.model))) return 'source is "mannequin" or { model }';
    const p = c.proportions;
    if (!(man ? keys(p, ['height', 'shoulders', 'armLength', 'legLength', 'build']) && num(p.height, 0.1, 100) && [p.shoulders, p.armLength, p.legLength, p.build].every((x) => num(x, 0.2, 5)) : p === null)) return 'proportions';
    return !line(c.name) ? 'name' : !place(c.position) ? 'position' : !turn(c.rotation) ? 'rotation' : !num(c.scale, 0.0001, 1000) || (man && c.scale !== 1) ? 'scale' : !color(c.color) ? 'color' : typeof c.hidden !== 'boolean' ? 'hidden' : '';
  },
  pose: (c) => {
    if (!keys(c, ['name', 'character', 'joints', 'root'])) return 'fields';
    if (!obj(c.joints) || !Object.entries(c.joints).every(([k, v]) => JOINT_NAME.test(k) && !reservedName(k) && turn(v))) return 'joints is { name: [x, y, z] } with angles from -180 to 180';
    return !line(c.name) ? 'name' : !ref(c.character) ? 'character' : !place(c.root) ? 'root' : '';
  },
  clip: (c) => (!keys(c, ['name', 'length', 'fps']) ? 'fields' : !line(c.name) ? 'name' : !num(c.length, 0.01, LIMIT.time) ? 'length' : !num(c.fps, 1, 240) ? 'fps' : ''),
  track: (c) => {
    if (!keys(c, ['clip', 'target', 'channel', 'keys'])) return 'fields';
    const t = c.target;
    if (!(keys(t, ['character', 'joint']) && ref(t.character) && typeof t.joint === 'string' && JOINT_NAME.test(t.joint)) && !(keys(t, ['prop']) && ref(t.prop))) return 'target is { character, joint } or { prop }';
    return !ref(c.clip) ? 'clip' : c.channel !== 'rotation' && c.channel !== 'position' ? 'channel is rotation or position' : keysProblem(c.keys, c.channel === 'rotation');
  },
  prop: (c) => {
    const shape = c.shape as (typeof SHAPES)[number];
    if (!SHAPES.includes(shape) || !keys(c, ['name', 'parent', 'attach', 'shape', 'position', 'rotation', 'scale', 'color', 'hidden', ...SHAPE_FIELDS[shape]])) return 'fields';
    const size = (v: unknown) => num(v, 0.00005, far);
    if (shape === 'box' || shape === 'plane' ? !(Array.isArray(c.size) && c.size.length === (shape === 'box' ? 3 : 2) && c.size.every(size)) : SHAPE_FIELDS[shape].some((k) => (k === 'model' ? !ref(c.model) : !size(c[k])))) return SHAPE_FIELDS[shape].join(' or ');
    if (c.parent !== null && !ref(c.parent)) return 'parent';
    if (c.attach !== null && !(keys(c.attach, ['character', 'joint']) && ref(c.attach.character) && typeof c.attach.joint === 'string' && JOINT_NAME.test(c.attach.joint))) return 'attach is null or { character, joint }';
    if (c.parent !== null && c.attach !== null) return 'a prop has a parent or is attached to a joint, not both';
    return !line(c.name) ? 'name' : !place(c.position) ? 'position' : !turn(c.rotation) ? 'rotation' : !vec(c.scale, 3, -1000, 1000) || (c.scale as number[]).includes(0) ? 'scale' : !color(c.color) ? 'color' : typeof c.hidden !== 'boolean' ? 'hidden' : '';
  },
  model: (c, quick) => (keys(c, ['name', 'code', 'joints', 'parts', 'mesh', 'digest']) ? modelProblem(c, quick) : 'fields'),
  shot: (c) => {
    if (!keys(c, ['name', 'action', 'length', 'play', 'camera', 'hide'])) return 'fields';
    if (!num(c.length, 0.01, LIMIT.time)) return 'length';
    if (!Array.isArray(c.play) || c.play.length > LIMIT.play || !c.play.every((p) => (keys(p, ['clip', 'from']) && ref(p.clip) && num(p.from, 0, LIMIT.time)) || (keys(p, ['pose']) && ref(p.pose)))) return 'play is a list of { clip, from } and { pose }';
    if (!Array.isArray(c.camera) || c.camera.length > LIMIT.cameraKeys) return `camera is a list of up to ${LIMIT.cameraKeys} keys`;
    let last = -1;
    for (const k of c.camera) {
      if (!keys(k, ['t', 'target', 'yaw', 'pitch', 'distance', 'fov', 'roll', 'ease']) || !num(k.t, 0, LIMIT.time) || !lens(k) || !num(k.roll, -180, 180) || !TD.EASES.includes(k.ease as 'linear')) return 'a camera key is { t, target, yaw, pitch, distance, fov, roll, ease }';
      if (k.t <= last) return 'camera keys are in time order';
      last = k.t;
    }
    if (last > c.length) return `a camera key is at ${last}, after the end of the cut (${c.length})`;
    return !line(c.name) ? 'name' : !text(c.action, LIMIT.action, true) ? 'action' : !refs(c.hide, LIMIT.prop + LIMIT.character) ? 'hide' : '';
  },
  camera: (c) => (!keys(c, ['target', 'yaw', 'pitch', 'distance', 'fov', 'projection']) || !lens(c) || (c.projection !== 'perspective' && c.projection !== 'orthographic') ? 'the camera is { target, yaw, pitch, distance, fov, projection }' : ''),
  light: (c) => (!keys(c, ['yaw', 'pitch', 'ambient']) || !num(c.yaw, -180, 180) || !num(c.pitch, -90, 90) || !num(c.ambient, 0, 1) ? 'the light is { yaw, pitch, ambient }' : ''),
  scene: (c) => (!keys(c, ['background', 'floor', 'active', 'shots']) || !color(c.background) || typeof c.floor !== 'boolean' || !when(c.active) || !refs(c.shots, LIMIT.shot) ? 'the scene is { background, floor, active, shots }' : ''),
  output: (c) => {
    if (!keys(c, ['name', 'file', 'format', 'of'])) return 'fields';
    const o = c.of;
    if (o !== null && !(keys(o, [], ['shots', 'character', 'clip', 'ids']) && Object.keys(o).length > 0 && (o.shots === undefined || refs(o.shots, LIMIT.shot)) && (o.character === undefined || ref(o.character)) && (o.clip === undefined || ref(o.clip)) && (o.ids === undefined || refs(o.ids, LIMIT.prop + LIMIT.character)))) return 'of is { shots, character, clip, ids }';
    return !line(c.name) ? 'name' : typeof c.file !== 'string' || !FILE_ID.test(c.file) ? 'file is an id such as file-3' : !FORMATS.includes(c.format as OutputFormat) ? 'format is mp4, glb, bvh or html' : '';
  },
};
export function recordProblem(r: RecordValue, quick = false): string {
  if (!TYPES.includes(r.type as Type)) return `there is no record type ${r.type}`;
  if (!obj(r.content)) return 'the content is not an object';
  const what = CHECKS[r.type as Type](r.content, quick);
  // 칸 이름만 돌려준 것은 문장으로 만든다
  return what === 'fields' ? 'it has an unknown field, or one is missing' : /^\w+( or \w+)*$/.test(what) ? `its ${what} is wrong` : what;
}

/** 캐릭터의 관절 이름들. */
export const jointNames = (c: CharacterContent, modelOf: (id: string) => { joints: JointDef[] } | null | undefined): string[] => (c.source === 'mannequin' ? MANNEQUIN : (modelOf(c.source.model)?.joints ?? []).map((j) => j[0]));
const MANNEQUIN: string[] = TD.mannequinJoints().map((j) => j[0]);
export const ZERO: Vec3 = [0, 0, 0];
