// 조작들이 함께 쓰는 것: 바꾼 record 모으기, id 찾기, 키 넣기, 참조 정리, 컷과 소품의 입력 읽기(docs/ko/history/draft_plugin_3d.md 6절).
import type { CallContext, PlanFile, StateSnapshot } from '@aic/plugin-sdk';
import type { Change, RecordValue } from '@aic/protocol';
import { TD, type Camera, type CameraKey, type Ease, type Key, type Mat, type Play, type Target, type Vec3, type When } from './draw.js';
import { buildScene, jointNames, playMoves, PREFIX, TYPE_WORD, type CharacterContent, type PoseContent, type PropContent, type Scene, type SceneContent, type ShotContent, type TrackContent, type Type } from './model.ts';
import { findings, inPicture, label } from './read.ts';
import { CAMERA_KEY_FIELDS, cameraInput, easeInput, fmt, got, isObject, keyOfCamera, LIMIT, onlyKeys, pt, Reject, some, timeInput, turnInput, pointInput, whenText } from './values.ts';

type S = StateSnapshot;
export type Out = { changes: Change[]; summary: string; files?: PlanFile[] };
/**
 * 조작 하나를 하는 데 쓰는 것. fresh(0) 은 요청의 as 이름이다. file(text, fileName) 은 plan 의 답과 함께 만들 작업 파일을 더하고 그 임시 이름을 돌려준다.
 * 그 이름을 record 의 글 값으로 두면 코어가 파일 id 로 바꾼다(PlanOk.files).
 */
export interface Work { s: S; m: Scene; e: Edit; input: Record<string, unknown>; fresh: (k?: number) => string; file: (text: string, fileName: string) => string; ctx: CallContext }
export type Handler = (w: Work) => string;

const bad = (message: string) => new Reject('INVALID_INPUT', message);

/** field 는 id 를 받은 입력 칸의 이름이다. */
export function need(s: S, v: unknown, types: Type | Type[], field: string): RecordValue {
  const list = Array.isArray(types) ? types : [types];
  const words = list.map((t) => TYPE_WORD[t]).join(' or ');
  if (typeof v !== 'string' || v === '') throw bad(`${field} needs the id of ${words}. Got: ${got(v)}`);
  const r = s.records[v];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${v} given in ${field}. Check the id with read_concept`);
  if (!list.includes(r.type as Type)) throw bad(`${v} given in ${field} is ${TYPE_WORD[r.type as Type] ?? r.type}, not ${words}`);
  return r;
}
/** 지우는 조작의 id 나 ids. */
export function idsInput(w: Work, type: Type): string[] {
  onlyKeys(w.input, ['id', 'ids'], `${type === 'shot' ? 'shot' : type}.remove`);
  const v = w.input.ids ?? (w.input.id === undefined ? undefined : [w.input.id]);
  if (!Array.isArray(v) || !v.length || v.length > 500) throw bad(`Give id, or ids as a list of ids of ${TYPE_WORD[type].replace(/^(a|an|the) /, '')}. Got: ${got(v)}`);
  return [...new Set(v.map((x) => need(w.s, x, type, 'ids').id))];
}

/** 한 조작이 바꾸는 record 들. 같은 record 를 여러 번 고치면 하나로 합친다. */
export class Edit {
  private out = new Map<string, Change>();
  constructor(private s: S) {}
  get<C>(id: string): C { return (this.out.get(id)?.after ?? this.s.records[id].content) as C; }
  set(id: string, after: unknown) {
    const prev = this.out.get(id);
    this.out.set(id, prev ? { ...prev, after } : { id, type: this.s.records[id].type, after });
  }
  /** 있는 record 의 칸 몇 개만 바꾼다. */
  patch(id: string, part: object) { this.set(id, { ...this.get<object>(id), ...part }); }
  add(id: string, type: Type, after: unknown) { this.out.set(id, { id, type, prefix: PREFIX[type], after }); }
  remove(id: string) { if (this.out.get(id)?.prefix) this.out.delete(id); else this.out.set(id, { id, type: this.s.records[id].type, after: null }); }
  gone(id: string) { const c = this.out.get(id); return c !== undefined && c.after === null; }
  changes(): Change[] { return [...this.out.values()]; }
  /** 바꾼 뒤의 장면. 요약에 적을 위치와 알림을 여기서 본다. */
  after(): Scene {
    const records = { ...this.s.records };
    for (const c of this.out.values()) { if (c.after === null) delete records[c.id]; else records[c.id] = { id: c.id, type: c.type, owner: null, content: c.after }; }
    return buildScene({ ...this.s, records });
  }
}

/** 하나뿐인 record 를 고친다. 없으면 만든다. */
export function setOnly(w: Work, type: 'camera' | 'light' | 'scene', after: object) {
  const id = w.m.ids[type];
  if (id) w.e.set(id, after); else w.e.add(w.fresh(), type, after);
}
export const sceneOf = (w: Work): SceneContent => (w.m.ids.scene ? w.e.get<SceneContent>(w.m.ids.scene) : { ...TD.DEFAULT_SCENE, shots: w.m.order });

// --- 관절 ---

export const jointsOf = (w: Work, characterId: string) => { const c = w.e.get<CharacterContent>(characterId); return jointNames(c, (id) => w.m.ix.models.get(id)); };
export const rootOf = (w: Work, characterId: string) => jointsOf(w, characterId)[0];
export function jointInput(w: Work, characterId: string, v: unknown, what: string): string {
  const all = jointsOf(w, characterId);
  if (typeof v !== 'string' || !all.includes(v)) throw bad(`${what}: ${characterId} has no joint ${got(v)}. Its joints: ${some(all, 40)}`);
  return v;
}
/** { 관절: 돌림 } 을 읽는다. null 은 쉬는 자세로 되돌리는 것이고, allowNull 일 때만 받는다. */
export function jointsInput(w: Work, characterId: string, v: unknown, allowNull: boolean): Array<[key: string, turn: Vec3 | null, raw: unknown]> {
  if (!isObject(v)) throw bad(`joints is { jointName: [x, y, z] or { bend, side, twist } }. Got: ${got(v)}`);
  return Object.entries(v).map(([k, x]) => {
    const key = jointInput(w, characterId, k, 'joints');
    if (x === null && allowNull) return [key, null, null];
    return [key, turnInput(key, x, `joints.${key}`), x];
  });
}
/** 몸 전체: 쉬는 위치에서 옮긴 거리와 뿌리 관절의 돌림. [x, y, z] 만 쓰면 거리다. */
export function rootInput(v: unknown, rootKey: string): { position?: Vec3; rotation?: Vec3; raw?: unknown } {
  if (Array.isArray(v)) return { position: pointInput(v, 'root (how far the whole body moves from its rest place)') };
  if (!isObject(v)) throw bad(`root is { position: [x, y, z], rotation } or just the position, how far the whole body moves from its rest place. Got: ${got(v)}`);
  onlyKeys(v, ['position', 'rotation'], 'root');
  return { ...(v.position === undefined ? {} : { position: pointInput(v.position, 'position of root (how far the whole body moves from its rest place)') }), ...(v.rotation === undefined ? {} : { rotation: turnInput(rootKey, v.rotation, 'rotation of root'), raw: v.rotation }) };
}
/** 각도가 0 인 관절은 적지 않는다(쉬는 자세와 같다). */
export const keepTurned = (joints: Record<string, Vec3>) => Object.fromEntries(Object.entries(joints).filter(([, a]) => a.some((v) => v !== 0))) as Record<string, Vec3>;

// --- 키 ---

const same = (a: Target | TrackContent['target'], b: TrackContent['target']) => ('prop' in a && a.prop !== undefined ? a.prop === b.prop : 'joint' in a && a.joint === b.joint && a.character === b.character);
/** 이 클립의 트랙. 이 조작이 새로 만든 것과 이미 고친 것도 본다. */
export function tracksOf(w: Work, clip: string): Array<{ id: string; c: TrackContent }> {
  const ids = new Set(w.m.ix.clips.get(clip)?.tracks.map((t) => t.id) ?? []);
  for (const c of w.e.changes()) if (c.type === 'track' && c.after !== null && (c.after as TrackContent).clip === clip) ids.add(c.id);
  return [...ids].filter((id) => !w.e.gone(id)).map((id) => ({ id, c: w.e.get<TrackContent>(id) }));
}
/** 키를 넣으며 알릴 것. alone 은 키가 이것 하나뿐인 트랙, text 는 그 밖의 글이다. */
export interface KeyNotes { alone: string[]; text: string[] }
export const keyNotes = (n: KeyNotes, clip: string): string => {
  const all = [...(n.alone.length ? [`${some(n.alone, 6)} ${n.alone.length === 1 ? 'has' : 'have'} only this key in ${clip} so far. Until another key is added, the value stays the same for the whole clip`] : []), ...n.text];
  return all.length ? ` Note: ${some(all, 4)}.` : '';
};
/**
 * 키 하나를 넣거나 고친다. ease 를 주지 않으면 있던 키의 이음을 지킨다. notes 에는 알릴 것(키가 하나뿐인 트랙, 가까운 쪽으로 도는 것)을 적는다.
 * raw 는 사람이 적은 각도다. 같은 돌림을 한 가지로 고쳐 적으면 270도가 -90도가 되므로 고치기 전의 값으로 본다.
 */
export function putKey(w: Work, clip: string, target: Target, channel: TrackContent['channel'], t: number, value: Vec3, ease: Ease | undefined, notes: KeyNotes, raw?: unknown) {
  const name = 'prop' in target ? target.prop : `${target.character} ${target.joint}`;
  const had = tracksOf(w, clip).find((x) => x.c.channel === channel && same(target, x.c.target));
  const keys = had ? [...had.c.keys] : [];
  const at = keys.findIndex((k) => Math.abs(k[0] - t) < 0.0005);
  const type = ease ?? (at >= 0 ? keys[at][4] : undefined);
  const key: Key = type && type !== 'linear' ? [t, ...value, type] : [t, ...value];
  if (at >= 0) keys[at] = key; else keys.push(key);
  keys.sort((a, b) => a[0] - b[0]);
  if (had) w.e.patch(had.id, { keys }); else w.e.add(w.fresh(), 'track', { clip, target, channel, keys });
  // 처음(0초)에 놓은 키는 시작하는 값이다. 뒤의 키는 같은 요청의 다음 조작으로 오는 일이 많으므로 알리지 않는다
  if (keys.length === 1 && t > 0) notes.alone.push(`${name}${channel === 'position' ? ' position' : ''}`);
  if (channel === 'rotation' && Array.isArray(raw)) {
    const i = keys.indexOf(key);
    for (const k of [keys[i - 1], keys[i + 1]]) {
      if (!k) continue;
      const d = longTurn(raw as number[], k.slice(1, 4) as number[]);
      if (d) notes.text.push(`${name} differs by ${fmt(d)} degrees between ${fmt(k[0], 3)} and ${fmt(t, 3)} s, but motion takes the short way (less than 180). Add a key between them to go the long way`);
    }
  }
}
/** 한 축으로 180도 넘게(또는 꼭 180도) 돌려는 것이면 그 각도, 아니면 0. */
function longTurn(a: number[], b: number[]): number {
  const axis = [0, 1, 2].filter((i) => a[i] !== 0 || b[i] !== 0);
  if (axis.length !== 1) return 0;
  const d = Math.abs(a[axis[0]] - b[axis[0]]);
  return d >= 180 ? d : 0;
}
/** 클립의 시각. 클립보다 늦으면 거절한다. */
export function clipTime(w: Work, clip: string, v: unknown, what = 't'): number {
  const { length } = w.e.get<{ length: number }>(clip);
  const t = timeInput(v, what);
  if (t > length) throw bad(`${what} is ${fmt(t, 4)}, after the end of ${clip} (${fmt(length, 4)} s). Make the clip longer first with clip.set`);
  return t;
}

// --- 순간 ---

/** 순간: 자세나 컷이나 클립의 id, { pose }, { clip, t }, { shot, t }. */
export function whenInput(w: Work, v: unknown, what: string, types: Array<'pose' | 'clip' | 'shot'>): Exclude<When, null> {
  const o: Record<string, unknown> = typeof v === 'string' ? { [need(w.s, v, types, what).type]: v } : isObject(v) ? v : {};
  const type = types.find((k) => o[k] !== undefined);
  if (!type) throw bad(`${what} is ${types.map((k) => (k === 'pose' ? '{ pose }' : `{ ${k}, t }`)).join(' or ')}. Got: ${got(v)}`);
  onlyKeys(o, type === 'pose' ? ['pose'] : [type, 't'], what);
  const { id } = need(w.s, o[type], type, `${what}.${type}`);
  if (type === 'pose') return { pose: id };
  const { length } = w.e.get<{ length: number }>(id);
  const t = o.t === undefined ? 0 : timeInput(o.t, `t of ${what}`);
  if (t > length) throw bad(`t of ${what} is 0 to ${fmt(length, 4)} (the length of ${id}). Got: ${fmt(t, 4)}`);
  return type === 'clip' ? { clip: id, t } : { shot: id, t };
}

// --- 요약에 적는 것 ---

/** 바꾼 관절의 끝(손, 발, 머리)이 어디에 있는지와 이상해 보이는 것. AI 가 그림을 보기 전에 숫자로 확인하게 한다. */
export function report(after: Scene, when: When, changed: Array<[character: string, joint: string]>): string {
  const world = TD.worldAt(after.ix, when);
  const ends: string[] = [];
  for (const c of new Set(changed.map((x) => x[0]))) {
    const tree = TD.jointTree(after.ix, c);
    const at = TD.jointIndex(after.ix, c);
    const parents = new Set(tree.map((j) => j.parent));
    const under = (i: number, top: Set<number>): boolean => i >= 0 && (top.has(i) || under(tree[i].parent, top));
    const top = new Set(changed.filter((x) => x[0] === c).map((x) => at.get(x[1]) ?? -1));
    // 발은 발가락보다 발목이 알기 쉽다
    tree.forEach((j, i) => { if (!parents.has(i) && under(i, top)) { const k = /Toes$/.test(j.key) ? j.parent : i; ends.push(`${c} ${tree[k].key} ${pt(TD.mPos(world.characters.get(c)!.W[k]))}`); } });
  }
  const odd = findings(after, world, [...new Set(changed.map((x) => x[0]))]);
  return `${ends.length ? ` At ${whenText(when)}: ${some(ends, 6)}.` : ''}${odd.length ? ` Check: ${some(odd, 5)}.` : ''}`;
}
/** 컷의 그림에 무엇이 들어왔는지. 비었거나 카메라가 물체 안이거나 바닥 아래면 알린다. */
export function shotReport(after: Scene, id: string): string {
  const c = after.ix.shots.get(id)!;
  const look = (t: number) => {
    const world = TD.worldAt(after.ix, { shot: id, t });
    const seen = inPicture(after, world);
    const people = seen.filter((x) => after.ix.characters.has(x.id));
    const eye = TD.eyeOf(world.camera);
    const inside = [...after.ix.characters.keys(), ...after.ix.props.keys()].filter((x) => { const b = world.hidden.has(x) ? null : TD.boundsOf(after.ix, world, x); return b && [0, 1, 2].every((i) => eye[i] > b[i] + 0.01 && eye[i] < b[i + 3] - 0.01); });
    const odd = [...(inside.length ? [`the camera is inside the box around ${inside.map((x) => label(after, x)).join(', ')}`] : []), ...(after.body.scene.floor && eye[1] < 0 ? ['the camera is below the floor'] : [])];
    return `${people.length ? people.slice(0, 4).map((x) => `${x.id} ${x.text}`).join('; ') : seen.length ? `no character, ${some(seen.map((x) => x.id), 8)}` : 'NOTHING'}${odd.length ? ` (check: ${odd.join(', ')})` : ''}`;
  };
  const a = look(0);
  const b = c.camera.length > 1 || c.play.some((p) => p.clip !== undefined) ? look(c.length) : a;
  return ` In the picture (percent): ${a}${b === a ? '' : `. At the end: ${b}`}.`;
}

// --- 컷 ---

/** play: 클립과 자세. id 만 적어도 된다. 캐릭터나 소품 하나를 둘이 움직이면 거절한다. */
export function playInput(w: Work, v: unknown): Play[] {
  const list = v === null ? [] : Array.isArray(v) ? v : [v];
  if (list.length > LIMIT.play) throw bad(`play can have ${LIMIT.play} entries`);
  const by = new Map<string, string>();
  return list.map((x, i) => {
    const what = `play[${i}]`;
    const o: Record<string, unknown> = typeof x === 'string' ? { [need(w.s, x, ['clip', 'pose'], what).type]: x } : isObject(x) ? x : {};
    if ((o.clip === undefined) === (o.pose === undefined)) throw bad(`${what} is { clip, from? }, { pose } or the id of a clip or a pose. Got: ${got(x)}`);
    onlyKeys(o, o.clip !== undefined ? ['clip', 'from'] : ['pose'], what);
    const p: Play = o.clip !== undefined ? { clip: need(w.s, o.clip, 'clip', `${what}.clip`).id, from: o.from === undefined ? 0 : clipTime(w, o.clip as string, o.from, `from of ${what}`) } : { pose: need(w.s, o.pose, 'pose', `${what}.pose`).id };
    const me = p.clip ?? p.pose!;
    for (const id of playMoves(w.m, p)) {
      if (by.has(id)) throw bad(`Both ${by.get(id)} and ${me} in play move ${id}. One cut can use one clip or pose for each character and prop`);
      by.set(id, me);
    }
    return p;
  });
}
export function hideInput(w: Work, v: unknown): string[] {
  const list = v === null ? [] : Array.isArray(v) ? v : [v];
  return [...new Set(list.map((x, i) => need(w.s, x, ['character', 'prop'], `hide[${i}]`).id))];
}
const sceneCamera = (w: Work): Camera => ({ ...w.m.body.camera, roll: 0, projection: 'perspective' });
/**
 * 컷의 카메라. 목록이면 키 전체를 바꾸고, 객체 하나면 그 순간의 키 하나만 고치거나 더한다(적지 않은 칸은 그 순간에 보이던 카메라의 값이다). null 이나 [] 는 장면의 기본 시점이다.
 */
export function cameraKeysInput(w: Work, v: unknown, had: CameraKey[], length: number): CameraKey[] {
  if (v === null) return [];
  const read = (x: unknown, what: string, base: Camera, t: number | undefined, ease: Ease): CameraKey => {
    if (!isObject(x)) throw bad(`${what} is { t, target, from (or yaw, pitch, distance), lens (or fov), roll?, ease? }. Got: ${got(x)}`);
    onlyKeys(x, CAMERA_KEY_FIELDS, what);
    const at = x.t === undefined ? t : timeInput(x.t, `t of ${what}`);
    if (at === undefined) throw bad(`${what} needs t, the seconds from the start of the cut`);
    if (at > length) throw bad(`t of ${what} is ${fmt(at, 4)}, after the end of the cut (${fmt(length, 4)} s)`);
    return keyOfCamera(cameraInput(x, what, base), at, x.ease === undefined ? ease : easeInput(x.ease));
  };
  let keys: CameraKey[];
  if (Array.isArray(v)) {
    keys = [];
    for (let i = 0; i < v.length; i += 1) keys.push(read(v[i], `camera[${i}]`, i ? { ...keys[i - 1], projection: 'perspective' } : had.length ? TD.cameraAt(had, 0) : sceneCamera(w), i ? undefined : 0, 'linear'));
  } else {
    const t = isObject(v) && v.t !== undefined ? timeInput(v.t, 't of camera') : had.length ? had[0].t : 0;
    if (isObject(v) && v.t === undefined && had.length > 1) throw bad(`The camera of this cut has ${had.length} keys (at ${had.map((k) => fmt(k.t, 3)).join(', ')}). Give t to change one of them, or a list to replace them all`);
    const i = had.findIndex((k) => Math.abs(k.t - t) < 0.0005);
    const key = read(v, 'camera', i >= 0 ? { ...had[i], projection: 'perspective' } : had.length ? TD.cameraAt(had, t) : sceneCamera(w), t, i >= 0 ? had[i].ease : 'linear');
    keys = i >= 0 ? had.map((k, n) => (n === i ? key : k)) : [...had, key];
  }
  keys.sort((a, b) => a.t - b.t);
  if (keys.length > LIMIT.cameraKeys) throw bad(`One cut can have ${LIMIT.cameraKeys} camera keys`);
  const twice = keys.find((k, i) => i > 0 && k.t === keys[i - 1].t);
  if (twice) throw bad(`Two camera keys are at ${fmt(twice.t, 4)} s`);
  return keys;
}
/** 컷이 짧아지면 뒤의 카메라 키를 빼고 새 끝에 그때의 카메라를 둔다. */
export function cutCamera(keys: CameraKey[], length: number): CameraKey[] {
  if (!keys.length || keys[keys.length - 1].t <= length) return keys;
  const end = TD.cameraAt(keys, length);
  const kept = keys.filter((k) => k.t < length);
  const r = (n: number, d: number) => TD.rnd(n, d);
  return [...kept, keyOfCamera({ ...end, target: TD.rnd3(end.target, 4), yaw: r(end.yaw, 2), pitch: r(end.pitch, 2), distance: r(end.distance, 4), fov: r(end.fov, 2), roll: r(end.roll, 2) }, length, 'linear')];
}

// --- 소품의 자리 ---

/** 실제 행렬을 부모 공간의 position, rotation, scale 로. */
export function placeOf(world: Mat, parent: Mat | null): Pick<PropContent, 'position' | 'rotation' | 'scale'> {
  const inv = parent ? TD.mInv(parent) : null;
  const p = TD.mSplit(inv ? TD.mMul(inv, world) : world);
  return { position: TD.rnd3(p.position, 4), rotation: TD.anglesOf(p.q), scale: TD.rnd3(p.scale, 4).map((v) => (v === 0 ? 0.0001 : v)) as Vec3 };
}
/** 관절에서 떼어 쉬는 자세에서 있던 자리에 둔다. */
export function detach(w: Work, propId: string) {
  const world = TD.worldAt(w.m.ix, null);
  w.e.patch(propId, { attach: null, parent: null, ...placeOf(world.props.get(propId)!, null) });
}

// --- 참조 정리 ---

/** 컷의 play 와 hide, 처음 보일 순간에서 지운 것을 뺀다. 한 일을 글로 돌려준다. */
export function dropFromShots(w: Work, ids: Set<string>): string[] {
  const done: string[] = [];
  for (const shot of w.m.order) {
    const c = w.e.get<ShotContent>(shot);
    const play = c.play.filter((p) => !ids.has(p.clip ?? p.pose!));
    const hide = c.hide.filter((x) => !ids.has(x));
    if (play.length === c.play.length && hide.length === c.hide.length) continue;
    w.e.patch(shot, { play, hide });
    if (play.length < c.play.length) done.push(shot);
  }
  const active = sceneOf(w).active;
  if (active && [...ids].some((id) => Object.values(active).includes(id))) setOnly(w, 'scene', { ...sceneOf(w), active: null });
  return done;
}
/** 캐릭터가 쓰는 관절 이름들과 쓰는 곳. */
export function usedJoints(m: Scene, characterId: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const put = (joint: string, where: string) => { const l = out.get(joint); if (!l) out.set(joint, [where]); else if (!l.includes(where)) l.push(where); };
  for (const p of m.body.poses) if (p.character === characterId) for (const k of Object.keys(p.joints)) put(k, p.id);
  for (const c of m.body.clips) for (const t of c.tracks) if (t.target.character === characterId) put(t.target.joint!, c.id);
  for (const p of m.body.props) if (p.attach?.character === characterId) put(p.attach.joint, p.id);
  return out;
}
/** 캐릭터의 모양을 바꾸어 없어진 관절의 값을 자세와 트랙에서 빼고, 거기 붙은 소품은 떼어 둔다. 무엇을 뺐는지 돌려준다. */
export function dropJoints(w: Work, characterId: string, keep: Set<string>): string {
  const lost = [...usedJoints(w.m, characterId)].filter(([k]) => !keep.has(k));
  if (!lost.length) return '';
  for (const p of w.m.body.poses) if (p.character === characterId) w.e.patch(p.id, { joints: Object.fromEntries(Object.entries(w.e.get<PoseContent>(p.id).joints).filter(([k]) => keep.has(k))) });
  for (const c of w.m.body.clips) for (const t of c.tracks) if (t.target.character === characterId && !keep.has(t.target.joint!)) w.e.remove(t.id);
  for (const p of w.m.body.props) if (p.attach?.character === characterId && !keep.has(p.attach.joint)) detach(w, p.id);
  return ` These joints are not in the new shape, so their values were removed: ${some(lost.map(([k, where]) => `${k} (${where.join(', ')})`), 12)}.`;
}
