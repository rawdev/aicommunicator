// 사람이 화면에서 고른 것(rawdev.threejs-storyboard/selection-1, docs/ko/history/draft_plugin_3d.md 7.6절)을 AI 가 읽을 글로 옮긴다(8.3절).
// 화면이 보낸 값은 믿지 않고 모양을 처음부터 본다. 글의 값은 모두 지금 상태에서 다시 계산한다.
import { TD, type Key, type Shot, type Target, type Vec3, type When } from './draw.js';
import { playMoves, wordKey, type Scene } from './model.ts';
import { boxText, label, propLine } from './read.ts';
import { eyeText, fmt, isObject, LIMIT, many, pt, q, Reject, sec, some, turnText } from './values.ts';

export const SELECTION = 'rawdev.threejs-storyboard/selection-1';
const MAX_PICKS = 200;
/** 키를 적는 줄과, 한 줄에 적는 값의 한도. 넘는 것은 수만 알린다. */
const KEY_LINES = 12;
const KEY_VALUES = 8;

/** 고른 키(화면의 time.js 의 keysToSend 가 만든다). at 은 시간 막대의 시각들이고 t 는 같은 차례의 그 클립의 시각들이다. */
type Keys = { camera: true; at: number[] } | { camera?: undefined; clip: string; who: 'all' | 'picked' | Target[]; at: number[]; t: number[] };
interface Pick {
  joints: Array<{ character: string; joint: string }>;
  props: string[];
  parts: Array<{ record: string; part: string }>;
  shot: string | null;
  clip: string | null;
  pose: string | null;
  at: number;
  playing: boolean;
  range: [number, number] | null;
  keys: Keys[];
  camera: Record<string, unknown> | null;
  /** 손으로 돌린 시점을 컷에 넣을 때의 시야각. 컷의 카메라로 보고 있었으면 null 이다. */
  cutFov: number | null;
  point: { character?: string; joint?: string; prop?: string; at: Vec3 } | null;
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
const isNum = (v: unknown, a = -1e6, b = 1e6): v is number => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x));
const isTime = (v: unknown): v is number => isNum(v, 0, LIMIT.time);
const isJoint = (x: unknown): x is { character: string; joint: string } => isObject(x) && isId(x.character) && isId(x.joint);
const isTimes = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.length <= 500 && v.every(isTime);
const isKeys = (x: unknown): x is Keys => isObject(x) && isTimes(x.at) && (x.camera === true || (isId(x.clip) && isTimes(x.t) && x.t.length === x.at.length && (x.who === 'all' || x.who === 'picked' || (Array.isArray(x.who) && x.who.length <= MAX_PICKS && x.who.every((w) => isJoint(w) || (isObject(w) && isId(w.prop)))))));

/** 화면이 보낸 값을 읽는다. 모양이 틀리면 어느 칸인지 적어 거절한다. */
function readPick(v: unknown): Pick {
  const bad = (what: string) => new Reject('INVALID_INPUT', `The selection from the screen has a wrong ${what}, so it cannot be read. Ask the person to pick again`);
  if (!isObject(v)) throw bad('shape');
  const list = <T>(k: string, ok: (x: unknown) => x is T, max = MAX_PICKS): T[] => { const x = v[k] ?? []; if (!Array.isArray(x) || x.length > max || !x.every(ok)) throw bad(k); return x; };
  const one = (k: string): string | null => { const x = v[k] ?? null; if (x !== null && !isId(x)) throw bad(k); return x; };
  const at = v.at;
  if (!isTime(at)) throw bad('at');
  const range = v.range ?? null;
  if (range !== null && !(Array.isArray(range) && range.length === 2 && range.every(isTime) && range[0] <= range[1])) throw bad('range');
  const camera = isObject(v.view) ? v.view.camera ?? null : v.view ?? null;
  if (camera !== null && !(isObject(camera) && isVec(camera.target) && ['yaw', 'pitch', 'distance', 'fov'].every((k) => isNum(camera[k])) && (camera.roll === undefined || isNum(camera.roll)) && [undefined, 'perspective', 'orthographic'].includes(camera.projection as string))) throw bad('view');
  const cutFov = isObject(v.view) ? v.view.cutFov ?? null : null;
  if (cutFov !== null && !isNum(cutFov, 1, 150)) throw bad('view');
  const point = v.point ?? null;
  if (point !== null && !(isObject(point) && isVec(point.at) && [point.character, point.joint, point.prop].every((x) => x === undefined || x === null || isId(x)))) throw bad('point');
  return {
    joints: list('joints', isJoint),
    props: list('props', isId, LIMIT.prop),
    parts: list('parts', (x): x is { record: string; part: string } => isObject(x) && isId(x.record) && isId(x.part)),
    keys: list('keys', isKeys),
    shot: one('shot'), clip: one('clip'), pose: one('pose'), at, playing: v.playing === true,
    range: range as [number, number] | null, camera: camera as Record<string, unknown> | null, cutFov, point: point as unknown as Pick['point'],
  };
}

/** 카메라의 값을 shot.set 의 칸으로. 기울임은 0 이어도 적는다. 적지 않으면 컷의 옛 값이 남는다. */
const cameraFields = (c: Record<string, unknown>, fov: number) => ({ target: TD.rnd3(c.target as number[], 4), yaw: TD.rnd(c.yaw as number, 2), pitch: TD.rnd(c.pitch as number, 2), distance: TD.rnd(c.distance as number, 4), fov: TD.rnd(fov, 2), roll: TD.rnd((c.roll as number | undefined) ?? 0, 2) });

/**
 * 고른 키마다 그 키를 지금 값 그대로 쓰는 조작을 한 줄로. AI 는 값만 바꾸어 보내면 된다. 값은 지금 상태에서 다시 읽고, 사라진 키는 없다고 적는다.
 * 시간 막대의 시각과 클립의 시각은 다를 수 있다(컷이 클립을 중간부터 쓴다).
 */
function keyLines(m: Scene, p: Pick, shot: Shot | undefined): string[] {
  const lines: Array<{ at: number; text: string }> = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.0005;
  let [camera, motion] = [false, false];
  for (const g of p.keys) {
    if (g.camera) {
      camera = true;
      for (const at of g.at) { const k = shot?.camera.find((x) => near(x.t, at)); lines.push({ at, text: k ? `the camera: shot.set ${JSON.stringify({ id: shot!.id, camera: { t: k.t, ...cameraFields(k as unknown as Record<string, unknown>, k.fov) } })}` : 'a camera key that is not there now' }); }
      continue;
    }
    motion = true;
    const tracks = m.ix.clips.get(g.clip)?.tracks ?? [];
    const who = g.who === 'picked' ? [...p.joints, ...p.props.map((prop) => ({ prop }))] : g.who === 'all' ? null : g.who;
    g.t.forEach((t, i) => {
      // 조작 하나는 캐릭터 하나와 소품 여럿을 받으므로 캐릭터마다 나눈다
      const steps = new Map<string, { joints: Record<string, number[]>; root?: { position: number[] }; props: Record<string, { position?: number[]; rotation?: number[] }> }>();
      let [count, more] = [0, 0];
      for (const tr of tracks) {
        const { character, joint, prop } = tr.target;
        if (who && !who.some((x) => ('prop' in x ? x.prop === prop : x.character === character && x.joint === joint))) continue;
        const key = tr.keys.find((k: Key) => near(k[0], t));
        if (!key) continue;
        if (count >= KEY_VALUES) { more += 1; continue; }
        count += 1;
        const of = character ?? '';
        const s = steps.get(of) ?? { joints: {}, props: {} };
        steps.set(of, s);
        const v = key.slice(1, 4) as number[];
        if (prop !== undefined) s.props[prop] = { ...s.props[prop], [tr.channel]: v };
        else if (tr.channel === 'position') s.root = { position: v };
        else s.joints[joint!] = v;
      }
      const at = g.at[i];
      if (!steps.size) lines.push({ at, text: `a key of ${g.clip} at ${fmt(t, 4)} that is not there now` });
      for (const [character, s] of steps) lines.push({ at, text: `key.set ${JSON.stringify({ clip: g.clip, t: TD.rnd(t, 4), ...(character ? { character } : {}), ...(Object.keys(s.joints).length ? { joints: s.joints } : {}), ...(s.root ? { root: s.root } : {}), ...(Object.keys(s.props).length ? { props: s.props } : {}) })}` });
      if (more) lines.push({ at, text: `${many(more, 'more key')} of ${g.clip} at ${fmt(t, 4)}. Read the scope ${g.clip} for all` });
    });
  }
  if (!lines.length) return [];
  lines.sort((a, b) => a.at - b.at);
  return [
    'Picked keys, written as the operation that sets them to what they are now. Change only the values you need:',
    ...lines.slice(0, KEY_LINES).map((x) => `- at ${fmt(x.at, 4)}: ${x.text}`),
    ...(lines.length > KEY_LINES ? [`- and ${lines.length - KEY_LINES} more`] : []),
    ...(motion ? ['To move or remove such a key use key.move { clip, t, to } or key.remove { clip, t } with character and joints (a list of names; hips or the first joint for the whole body), or props (a list of ids).'] : []),
    ...(camera ? ['To move a camera key to another time, send the whole list of camera keys.'] : []),
  ];
}

/** 손으로 돌린 시점을 컷의 카메라로 넣는 조작. 그림을 다시 그리는 값(보기의 camera)은 화면 전체를 담게 넓힌 시야각이므로, 컷에는 cutFov 를 넣는다. */
function cutViewLines(p: Pick, shot: Shot | undefined): string[] {
  if (!p.camera || p.cutFov === null) return [];
  const camera = cameraFields(p.camera, p.cutFov);
  const several = (shot?.camera.length ?? 0) > 1;
  const flat = p.camera.projection === 'orthographic' ? ' The person saw it without perspective, and a cut always has perspective, so look at the picture of the cut afterwards.' : '';
  const frame = 'The cut then shows the middle 16:9 part of what the person saw, at the same size.';
  if (!shot) return [`The person turned this view by hand. To use it as the camera of a cut, give shot.set or shot.add "camera":${JSON.stringify(camera)}. ${frame}${flat}`];
  const set = `shot.set ${JSON.stringify({ id: shot.id, camera: several ? { t: TD.rnd(Math.min(p.at, shot.length), 4), ...camera } : camera })}`;
  return [`The person turned this view by hand. To save it as the camera of ${shot.id}: ${set}. ${frame}${several ? ` The camera of this cut moves (keys at ${shot.camera.map((k) => fmt(k.t, 3)).join(', ')}), so this changes or adds only the key at that t. For a still camera send "camera" as a list with this one key.` : ''}${flat}`];
}

export function describeSelection(m: Scene, input: { selection: unknown }): { text: string; targets: string[]; gone: string[] } {
  const p = readPick(input?.selection);
  const { ix } = m;
  const targets: string[] = [];
  const gone: string[] = [];
  /** 지금 있으면 targets 에, 없으면 gone 에 적는다. */
  const there = (id: string) => { const has = m.s.records[id] !== undefined; const l = has ? targets : gone; if (!l.includes(id)) l.push(id); return has; };

  // 보고 있던 순간. 컷이 먼저이고, 컷을 보지 않았으면 클립이나 자세다
  let when: When = null;
  let place = 'the rest pose';
  const moment = (length: number) => `t ${fmt(p.at)} of ${fmt(length, 3)} s`;
  const shot = p.shot !== null && there(p.shot) ? ix.shots.get(p.shot) : undefined;
  const clip = p.clip !== null && there(p.clip) ? ix.clips.get(p.clip) : undefined;
  const pose = p.pose !== null && there(p.pose) ? ix.poses.get(p.pose) : undefined;
  if (shot) { when = { shot: shot.id, t: Math.min(p.at, shot.length) }; place = `cut ${label(m, shot.id)} ${moment(shot.length)}`; }
  else if (p.shot !== null) place = `cut ${p.shot}, which is gone`;
  else if (clip) { when = { clip: clip.id, t: Math.min(p.at, clip.length) }; place = `clip ${label(m, clip.id)} ${moment(clip.length)}`; }
  else if (p.clip !== null) place = `clip ${p.clip}, which is gone`;
  else if (pose) { when = { pose: pose.id }; place = `pose ${label(m, pose.id)}`; }
  else if (p.pose !== null) place = `pose ${p.pose}, which is gone`;
  const w = TD.worldAt(ix, when);

  const counts = [p.joints.length ? many(p.joints.length, 'joint') : '', p.parts.length ? many(p.parts.length, 'part') : '', p.props.length ? many(p.props.length, 'prop') : ''].filter(Boolean);
  const what = counts.length ? counts.join(' and ') : p.range || p.keys.length ? 'a time' : 'a moment';
  const lines = [`The person picked ${what}, at ${place} (${p.playing ? 'PLAYING, so the moment is approximate' : 'paused'})${p.range ? `, range ${fmt(p.range[0])}..${fmt(p.range[1])}` : ''}${p.keys.length ? `, keys ${some([...new Set(p.keys.flatMap((g) => g.at))].sort((a, b) => a - b).map((t) => fmt(t)), 20)}` : ''}${counts.length ? ':' : '.'}`];
  for (const j of p.joints) {
    const at = there(j.character) && ix.characters.has(j.character) ? TD.jointPos(ix, w, j.character, j.joint) : null;
    if (!at) { lines.push(`- ${j.character} ${q(j.joint)}: not there now`); continue; }
    const turn = w.pose.characters.get(j.character)?.joints.get(j.joint);
    lines.push(`- ${j.character} ${j.joint} ${turn ? turnText(wordKey(m, j.character, j.joint), TD.anglesOf(turn)) || '[0 0 0]' : 'not turned'} | at ${pt(at)}`);
  }
  for (const x of p.parts) {
    const model = there(x.record) ? TD.modelOf(ix, x.record) : null;
    const part = model?.parts.find((y) => y.name === x.part);
    if (model && part) lines.push(`- part ${q(part.name)} ${part.color} of ${label(m, x.record)}, made by the code of ${model.id}${part.joints.length ? `, follows ${part.joints.join(', ')}` : ''}`);
    else lines.push(`- part ${q(x.part)} of ${x.record}: ${ix.characters.get(x.record)?.source === 'mannequin' ? 'a mannequin has no code. Use its joints and proportions' : 'not there now'}`);
  }
  for (const x of p.props) {
    const prop = there(x) ? ix.props.get(x) : undefined;
    if (!prop) { lines.push(`- ${x}: not there now`); continue; }
    const b = TD.boundsOf(ix, w, x);
    lines.push(`${propLine(w, prop, () => '')}${b ? ` | world ${boxText(b)}` : ''}`);
  }
  lines.push(...keyLines(m, p, shot));
  if (shot && when && 'shot' in when) {
    if (shot.action) lines.push(`This cut: ${shot.action}`);
    // key.set 은 클립의 시각을 받으므로 컷의 시각을 클립의 시각으로 옮겨 적는다
    for (const x of shot.play) {
      const who = playMoves(m, x).join(', ') || 'nothing';
      lines.push(x.clip !== undefined ? `In this cut clip ${x.clip} moves ${who}, and this moment is ${x.clip} at ${sec(Math.min(ix.clips.get(x.clip)!.length, (x.from ?? 0) + when.t))}.` : `In this cut ${who} holds the pose ${x.pose}.`);
    }
    lines.push(`Cut camera then: ${eyeText(w.camera)}.`);
  }
  if (p.camera) {
    const c = p.camera;
    const view: Record<string, unknown> = when === null ? {} : 'shot' in when ? { shot: when.shot, time: TD.rnd(when.t, 3) } : 'clip' in when ? { clip: when.clip, time: TD.rnd(when.t, 3) } : { pose: when.pose };
    view.camera = { target: TD.rnd3(c.target as number[], 3), yaw: TD.rnd(c.yaw as number, 2), pitch: TD.rnd(c.pitch as number, 2), distance: TD.rnd(c.distance as number, 3), fov: TD.rnd(c.fov as number, 2), roll: TD.rnd((c.roll as number | undefined) ?? 0, 2), projection: c.projection ?? 'perspective' };
    lines.push(`To see what the person saw, call read_image with the view ${JSON.stringify(view)}`);
    lines.push(...cutViewLines(p, shot));
  }
  if (p.point) {
    const on = p.point.prop ?? (p.point.character ? `${p.point.character}${p.point.joint ? ` ${p.point.joint}` : ''}` : 'the scene');
    lines.push(`Last click: on ${on} at ${pt(p.point.at)}`);
  }
  return { text: lines.join('\n'), targets, gone };
}
