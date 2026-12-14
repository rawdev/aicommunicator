// 사람이 화면에서 고른 것(rawdev.threejs-storyboard/selection-1, docs/ko/history/draft_plugin_3d.md 7.6절)을 AI 가 읽을 글로 옮긴다(8.3절).
// 화면이 보낸 값은 믿지 않고 모양을 처음부터 본다. 글의 값은 모두 지금 상태에서 다시 계산한다.
import { TD, type Vec3, type When } from './draw.js';
import { playMoves, wordKey, type Scene } from './model.ts';
import { boxText, label, propLine } from './read.ts';
import { eyeText, fmt, isObject, LIMIT, many, pt, q, Reject, sec, some, turnText } from './values.ts';

export const SELECTION = 'rawdev.threejs-storyboard/selection-1';
const MAX_PICKS = 200;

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
  keys: number[];
  camera: Record<string, unknown> | null;
  point: { character?: string; joint?: string; prop?: string; at: Vec3 } | null;
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80;
const isNum = (v: unknown, a = -1e6, b = 1e6): v is number => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => isNum(x));
const isTime = (v: unknown): v is number => isNum(v, 0, LIMIT.time);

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
  const point = v.point ?? null;
  if (point !== null && !(isObject(point) && isVec(point.at) && [point.character, point.joint, point.prop].every((x) => x === undefined || x === null || isId(x)))) throw bad('point');
  return {
    joints: list('joints', (x): x is { character: string; joint: string } => isObject(x) && isId(x.character) && isId(x.joint)),
    props: list('props', isId, LIMIT.prop),
    parts: list('parts', (x): x is { record: string; part: string } => isObject(x) && isId(x.record) && isId(x.part)),
    keys: list('keys', isTime, 500),
    shot: one('shot'), clip: one('clip'), pose: one('pose'), at, playing: v.playing === true,
    range: range as [number, number] | null, camera: camera as Record<string, unknown> | null, point: point as unknown as Pick['point'],
  };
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
  const lines = [`The person picked ${what}, at ${place} (${p.playing ? 'PLAYING, so the moment is approximate' : 'paused'})${p.range ? `, range ${fmt(p.range[0])}..${fmt(p.range[1])}` : ''}${p.keys.length ? `, keys ${some(p.keys.map((t) => fmt(t)), 20)}` : ''}${counts.length ? ':' : '.'}`];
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
  if (shot && when && 'shot' in when) {
    if (shot.action) lines.push(`This cut: ${shot.action}`);
    // key.set 은 클립의 시각을 받으므로 컷의 시각을 클립의 시각으로 옮겨 적는다
    for (const x of shot.play) {
      const who = playMoves(m, x).join(', ') || 'nothing';
      lines.push(x.clip !== undefined ? `In this cut ${who} plays clip ${x.clip}, and this moment is ${x.clip} at ${sec(Math.min(ix.clips.get(x.clip)!.length, (x.from ?? 0) + when.t))}.` : `In this cut ${who} holds pose ${x.pose}.`);
    }
    lines.push(`Cut camera then: ${eyeText(w.camera)}.`);
  }
  if (p.camera) {
    const c = p.camera;
    const view: Record<string, unknown> = when === null ? {} : 'shot' in when ? { shot: when.shot, time: TD.rnd(when.t, 3) } : 'clip' in when ? { clip: when.clip, time: TD.rnd(when.t, 3) } : { pose: when.pose };
    view.camera = { target: TD.rnd3(c.target as number[], 3), yaw: TD.rnd(c.yaw as number, 2), pitch: TD.rnd(c.pitch as number, 2), distance: TD.rnd(c.distance as number, 3), fov: TD.rnd(c.fov as number, 2), ...(c.roll ? { roll: TD.rnd(c.roll as number, 2) } : {}), projection: c.projection ?? 'perspective' };
    lines.push(`To see what the person saw, call read_image with the view ${JSON.stringify(view)}`);
  }
  if (p.point) {
    const on = p.point.prop ?? (p.point.character ? `${p.point.character}${p.point.joint ? ` ${p.point.joint}` : ''}` : 'the scene');
    lines.push(`Last click: on ${on} at ${pt(p.point.at)}`);
  }
  return { text: lines.join('\n'), targets, gone };
}
