// AI 가 읽는 글(docs/ko/history/draft_plugin_3d.md 8절): 컷 목록, 관절의 실제 위치, 관계(바닥, 파고듦, 범위, 손과 소품의 거리).
// 모양의 점(mesh)은 글에도 json 에도 넣지 않는다. 화면은 모양 파일을 readFile 로 읽고, 옛 모양(점이 record 안에 있음)은 범위 `mesh:m1` 로 따로 받는다(logic.ts 의
// project). 모양의 코드는 read_content 로 읽는다. 손과 파일에 둔 모양의 거리는 부분의 상자로 잰다(draw.js 의 nearestOn).
import { TD, type Character, type Clip, type Key, type Prop, type World } from './draw.js';
import { activeOf, codeOf, movedBy, nameOf, playMoves, wordKey, type Output, type Scene } from './model.ts';
import { attachText, eyeText, fmt, lensText, many, pt, q, Reject, sec, some, turnText, whenText } from './values.ts';

/** 내 미리보기(pending)에 든 record 에 붙이는 표시. */
export type Star = (id: string) => string;

export const HEAD = 'y is up, x is right, z is toward the default camera. A character that is not turned faces +z. Units are meters, seconds and degrees. Points are x,y,z in the world. [a b c] are angles around x, y and z.';
const MAX_LINES = 60;

const turned = (a: readonly number[]) => (a[0] || a[1] || a[2] ? ` turned [${a.map((v) => fmt(v)).join(' ')}]` : '');
export const label = (m: Scene, id: string) => `${id}${nameOf(m, id) ? ` ${q(nameOf(m, id))}` : ''}`;
export const boxText = (b: readonly number[]) => `x ${fmt(b[0])}..${fmt(b[3])} y ${fmt(b[1])}..${fmt(b[4])} z ${fmt(b[2])}..${fmt(b[5])}`;
/** 캐릭터가 보는 쪽(+z 가 향하는 쪽). */
function facing(w: World, id: string): string {
  const b = w.characters.get(id)!.base;
  const d = TD.unit([b[2], b[6], b[10]]);
  const i = d.findIndex((v) => Math.abs(v) > 0.999);
  return i < 0 ? pt(d) : `${d[i] > 0 ? '+' : '-'}${'xyz'[i]}`;
}

// --- 캐릭터와 소품 ---

/** 관절의 나무. 돌지 않고 갈라지지 않는 관절은 한 줄로 잇는다. 위치는 그 줄 끝 관절의 것이다. */
function jointLines(m: Scene, w: World, id: string, indent: string): string[] {
  const tree = TD.jointTree(m.ix, id);
  const turns = w.pose.characters.get(id)?.joints;
  const { W } = w.characters.get(id)!;
  const kids = tree.map(() => [] as number[]);
  tree.forEach((j, i) => { if (j.parent >= 0) kids[j.parent].push(i); });
  const out: string[] = [];
  const visit = (first: number, depth: number) => {
    const run: string[] = [];
    let i = first;
    for (;;) {
      const a = turns?.get(tree[i].key);
      const t = a ? turnText(wordKey(m, id, tree[i].key), TD.anglesOf(a)) : '';
      run.push(tree[i].key + (t ? ` ${t}` : ''));
      if (t || kids[i].length !== 1) break;
      i = kids[i][0];
    }
    out.push(`${indent}${'  '.repeat(depth)}- ${run.join(' > ')} at ${pt(TD.mPos(W[i]))}`);
    for (const k of kids[i]) visit(k, depth + 1);
  };
  if (tree.length) visit(0, 0);
  return out;
}
/** 나무의 끝 관절(손, 발, 머리)의 번호. */
export function endJoints(m: Scene, id: string): number[] {
  const tree = TD.jointTree(m.ix, id);
  const parents = new Set(tree.map((j) => j.parent));
  return tree.map((_, i) => i).filter((i) => !parents.has(i));
}
const endsText = (m: Scene, w: World, id: string) => some(endJoints(m, id).map((i) => `${TD.jointTree(m.ix, id)[i].key} ${pt(TD.mPos(w.characters.get(id)!.W[i]))}`), 8);

function characterLine(w: World, c: Character, star: Star): string {
  const p = c.proportions;
  const build = p ? (['shoulders', 'armLength', 'legLength', 'build'] as const).filter((k) => p[k] !== 1).map((k) => ` ${k} ${fmt(p[k])}`).join('') : '';
  const what = c.source === 'mannequin' ? `mannequin height ${fmt(TD.proportionsOf(p).height)}${build}` : `shape ${c.source.model}${c.scale === 1 ? '' : ` scale ${fmt(c.scale)}`}`;
  return `- ${c.id}${star(c.id)} ${q(c.name)} ${what} at ${pt(c.position)}${turned(c.rotation)}, faces ${facing(w, c.id)}${c.hidden ? ', hidden' : ''}`;
}
function sizeText(p: Prop): string {
  if (p.shape === 'box' || p.shape === 'plane') return ` ${p.size!.map((v) => fmt(v)).join('x')}`;
  if (p.shape === 'sphere') return ` radius ${fmt(p.radius!)}`;
  if (p.shape === 'cylinder' || p.shape === 'cone') return ` radius ${fmt(p.radius!)} height ${fmt(p.height!)}`;
  return p.shape === 'model' ? ` ${p.model}` : '';
}
export function propLine(w: World, p: Prop, star: Star): string {
  const held = p.attach ? ` attached to ${attachText(p.attach)},` : p.parent ? ` in ${p.parent},` : '';
  const scale = p.scale.some((v) => v !== 1) ? ` scale ${p.scale.every((v) => v === p.scale[0]) ? fmt(p.scale[0]) : pt(p.scale)}` : '';
  return `- ${p.id}${star(p.id)} ${p.shape}${sizeText(p)} ${q(p.name)}${held} at ${pt(TD.mPos(w.props.get(p.id)!))}${held ? ` (${pt(p.position)} from there)` : ''}${turned(p.rotation)}${scale}${p.shape === 'group' || p.shape === 'model' ? '' : ` ${p.color}`}${p.hidden ? ', hidden' : ''}`;
}

// --- 관계 ---

/** 이 순간에 이상해 보이는 것: 사람의 범위를 넘은 관절, 바닥 아래, 파고든 몸. 막지 않고 알리기만 한다. 바닥을 끈 장면(바다, 하늘)은 바닥을 보지 않는다. */
export function findings(m: Scene, w: World, ids: string[]): string[] {
  const out: string[] = [];
  const seen = ids.filter((id) => m.ix.characters.has(id) && !w.hidden.has(id));
  for (const id of seen) {
    if (m.ix.characters.get(id)!.source === 'mannequin') {
      for (const [key, turn] of w.pose.characters.get(id)?.joints ?? []) for (const o of TD.outOfRange(key, TD.anglesOf(turn))) out.push(`${id} ${key} ${o.word} ${fmt(o.value, 1)} is outside the usual range ${o.min}..${o.max}`);
    }
    if (m.body.scene.floor) for (const l of TD.lowest(m.ix, w, id)) if (l.y < -0.02) out.push(`${id} ${l.part} is ${fmt(-l.y)} below the floor`);
  }
  for (const o of TD.overlaps(m.ix, w)) if (seen.includes(o.a[0]) || seen.includes(o.b[0])) out.push(`${o.a.join(' ')} passes ${fmt(o.depth)} into ${o.b.join(' ')}`);
  return out;
}
function relationLines(m: Scene, w: World, ids: string[]): string[] {
  const out = findings(m, w, ids);
  for (const id of ids) {
    if (!m.ix.characters.has(id) || w.hidden.has(id)) continue;
    const low = m.body.scene.floor ? TD.lowest(m.ix, w, id).filter((l) => l.y >= -0.02) : [];
    if (low.length) out.push(`${id}: ${low.map((l) => (l.y <= 0.02 ? `${l.part} on the floor` : `${l.part} ${fmt(l.y)} above the floor`)).join(', ')}`);
    for (const hand of ['leftHand', 'rightHand']) {
      const at = TD.jointPos(m.ix, w, id, hand);
      if (!at) continue;
      const near = [...m.ix.props.values()].filter((p) => !w.hidden.has(p.id) && p.attach?.character !== id).map((p) => ({ p, d: TD.nearestOn(m.ix, w, p.id, at, 0.6)?.distance ?? Infinity })).filter((x) => x.d < 0.6).sort((a, b) => a.d - b.d)[0];
      if (near) out.push(`${id} ${hand} is ${near.d < 0.005 ? 'touching or inside' : `${fmt(near.d)} from`} ${label(m, near.p.id)}`);
    }
  }
  return out.slice(0, 40).map((x) => `- ${x}`);
}
/** 한 순간의 캐릭터, 소품, 관계. full 이 아니면 관절은 끝만 적는다. */
function sceneLines(m: Scene, w: World, people: string[], props: string[], star: Star, full: boolean): string[] {
  const lines: string[] = [];
  const at = whenText(w.when);
  if (people.length) {
    lines.push(`Characters at ${at} (joint, its turn from the rest pose, where it is):`);
    for (const id of people) {
      lines.push(characterLine(w, m.ix.characters.get(id)!, star));
      if (full) lines.push(...jointLines(m, w, id, '  ')); else lines.push(`  ends: ${endsText(m, w, id)}`);
    }
  }
  if (props.length) {
    lines.push(`Props at ${at}:`);
    for (const id of props.slice(0, MAX_LINES)) lines.push(propLine(w, m.ix.props.get(id)!, star));
    if (props.length > MAX_LINES) lines.push(`- and ${props.length - MAX_LINES} more`);
  }
  const rel = relationLines(m, w, people);
  if (rel.length) lines.push(`Relations at ${at}:`, ...rel);
  return lines;
}

// --- 컷과 움직임 ---

/** 컷의 어느 순간에 그림에 들어온 것과 그 자리(그림 크기의 %). 묶음은 빠진다. */
export function inPicture(m: Scene, w: World): Array<{ id: string; text: string }> {
  return [...m.ix.characters.keys(), ...m.ix.props.keys()].flatMap((id) => {
    const f = w.hidden.has(id) ? null : TD.inFrame(m.ix, w, w.camera, id);
    return f ? [{ id, text: `x ${f.x0}..${f.x1} y ${f.y0}..${f.y1}${f.cut ? ', partly outside' : ''}` }] : [];
  });
}
const playText = (m: Scene, id: string) => m.ix.shots.get(id)!.play.map((p) => `${p.pose ?? p.clip}${p.from ? ` from ${sec(p.from)}` : ''} (${playMoves(m, p).join(', ') || 'moves nothing'})`).join(', ');
function cameraText(m: Scene, id: string): string {
  const keys = m.ix.shots.get(id)!.camera;
  if (!keys.length) return 'the scene camera';
  return keys.length === 1 ? `camera still, ${eyeText(keys[0])}` : `camera ${many(keys.length, 'key')}, ${eyeText(keys[0])}, to ${eyeText(keys[keys.length - 1])}`;
}
function cutLine(m: Scene, id: string, star: Star): string {
  const c = m.ix.shots.get(id)!;
  const w = TD.worldAt(m.ix, { shot: id, t: 0 });
  const lens = TD.lensOf(w.camera, 100 * TD.ASPECT, 100);
  const seen = (x: string) => !w.hidden.has(x) && TD.shows(m.ix, w, lens, x);
  const people = [...m.ix.characters.keys()].filter(seen);
  // 소품은 하나라도 보이는지만 본다
  const shows = people.length ? `shows ${some(people, 12)}` : [...m.ix.props.keys()].some(seen) ? 'shows no character' : 'NOTHING is in the picture';
  return `- ${id}${star(id)} ${q(c.name)} ${sec(c.length)} from ${fmt(m.starts.get(id)!, 3)}${c.action ? `: ${c.action.replace(/\s*\n\s*/g, ' ')}` : ''} | ${c.play.length ? `plays ${playText(m, id)} | ` : ''}${cameraText(m, id)} | ${shows}${c.hide.length ? ` | hides ${some(c.hide, 12)}` : ''}`;
}
/** 컷 하나: 그 컷에 보이는 것만 적는다. */
function cutLines(m: Scene, id: string, t: number, star: Star): { lines: string[]; records: string[] } {
  const c = m.ix.shots.get(id)!;
  const w = TD.worldAt(m.ix, { shot: id, t });
  const lines = [`Cut ${id}${star(id)} ${q(c.name)}, number ${m.order.indexOf(id) + 1} of ${m.order.length}, ${sec(c.length)} long, starts at ${sec(m.starts.get(id)!)}.`];
  if (c.action) lines.push(`Action: ${c.action}`);
  lines.push(`Plays: ${playText(m, id) || 'nothing, everything is in its rest pose'}`);
  for (const p of c.play) if (p.clip !== undefined && (t > 0 || p.from)) lines.push(`- ${sec(t)} of this cut is ${p.clip} at ${sec(Math.min(m.ix.clips.get(p.clip)!.length, (p.from ?? 0) + t))}`);
  if (c.camera.length) {
    lines.push(`Camera, ${many(c.camera.length, 'key')}:`);
    for (const k of c.camera) lines.push(`- t ${fmt(k.t, 3)} ${eyeText(k)} | yaw ${fmt(k.yaw)} pitch ${fmt(k.pitch)} distance ${fmt(k.distance)}${c.camera.length > 1 ? ` | ${k.ease}` : ''}`);
  } else lines.push(`Camera: the scene camera, ${eyeText(w.camera)}`);
  if (c.hide.length) lines.push(`Hides: ${c.hide.map((x) => label(m, x)).join(', ')}`);
  // 컷이 흐르는 동안 한 번이라도 보이는 것
  const seen = inPicture(m, w);
  const ids = new Set(seen.map((x) => x.id));
  for (const x of [0, c.length / 2, c.length]) if (x !== t) for (const s of inPicture(m, TD.worldAt(m.ix, { shot: id, t: x }))) ids.add(s.id);
  lines.push(`In the picture at ${sec(t)} (percent of the picture, x from the left, y from the top):`);
  for (const x of seen.slice(0, MAX_LINES)) lines.push(`- ${label(m, x.id)} ${x.text}`);
  if (seen.length > MAX_LINES) lines.push(`- and ${seen.length - MAX_LINES} more`);
  if (!seen.length) lines.push('- nothing. Move the camera with shot.set');
  const people = [...ids].filter((x) => m.ix.characters.has(x));
  const props = [...ids].filter((x) => m.ix.props.has(x));
  lines.push(...sceneLines(m, w, people, props, star, true));
  // 컷의 끝까지 가며 5cm 넘게 옮긴 끝 관절과 소품
  if (t < c.length && c.play.some((p) => p.clip !== undefined)) {
    const z = TD.worldAt(m.ix, { shot: id, t: c.length });
    const moves: string[] = [];
    const moved = (name: string, a: number[], b: number[]) => { if (TD.len(TD.sub(TD.mPos(a), TD.mPos(b))) > 0.05) moves.push(`${name} to ${pt(TD.mPos(b))}`); };
    for (const p of people) for (const i of endJoints(m, p)) moved(`${p} ${TD.jointTree(m.ix, p)[i].key}`, w.characters.get(p)!.W[i], z.characters.get(p)!.W[i]);
    for (const p of props) moved(p, w.props.get(p)!, z.props.get(p)!);
    if (moves.length) lines.push(`At the end of the cut (${sec(c.length)}) these have moved: ${some(moves, 30)}`);
  }
  return { lines, records: [id, ...people, ...props, ...c.play.map((p) => p.clip ?? p.pose!)] };
}

const keyTimes = (c: Clip) => [...new Set(c.tracks.flatMap((t) => t.keys.map((k) => k[0])))].sort((a, b) => a - b);
function clipLine(m: Scene, c: Clip, star: Star): string {
  const times = keyTimes(c);
  const used = m.body.shots.filter((x) => x.play.some((p) => p.clip === c.id)).map((x) => x.id);
  return `- ${c.id}${star(c.id)} ${q(c.name)} ${sec(c.length)}, ${times.length ? `keys at ${some(times.map((t) => fmt(t, 3)), 12)}, moves ${movedBy(c).join(', ')}` : 'no keys yet'}${used.length ? `, used in ${some(used, 12)}` : ', not used in a cut'}`;
}
const keyText = (joint: string, position: boolean, k: Key) => `${fmt(k[0], 3)}: ${position ? pt(k.slice(1, 4) as number[]) : turnText(joint, k.slice(1, 4) as number[]) || '[0 0 0]'}${k[4] ? ` (${k[4]})` : ''}`;
function clipLines(m: Scene, c: Clip, star: Star): string[] {
  const tracks = c.tracks.slice(0, MAX_LINES).map((t) => {
    if (t.channel === 'scale' || t.channel === 'opacity') {
      const keys = t.keys.map((k) => `${fmt(k[0], 3)}: ${t.channel === 'opacity' ? fmt(k[1]) : pt([k[1], k[2], k[3]])}${k[4] ? ` (${k[4]})` : ''}`);
      return `  - ${t.target.prop} ${t.channel} | ${some(keys, 40)}`;
    }
    const position = t.channel === 'position';
    const what = !position ? 'turn' : t.target.prop ? 'position' : 'moved from its rest place by';
    return `  - ${t.target.prop ?? `${t.target.character} ${t.target.joint}`} ${what} | ${some(t.keys.map((k) => keyText(t.target.character ? wordKey(m, t.target.character, t.target.joint!) : '', position, k)), 40)}`;
  });
  return [clipLine(m, c, star), ...tracks, ...(c.tracks.length > MAX_LINES ? [`  - and ${c.tracks.length - MAX_LINES} more tracks`] : [])];
}
function poseLine(m: Scene, id: string, star: Star, max: number): string {
  const p = m.ix.poses.get(id)!;
  const turns = Object.entries(p.joints).map(([k, v]) => `${k} ${turnText(wordKey(m, p.character, k), v) || '[0 0 0]'}`);
  return `- ${id}${star(id)} ${q(p.name)} of ${p.character}: ${some(turns, max) || 'the rest pose'}${p.root.some((v) => v) ? ` | the whole body moved by ${pt(p.root)}` : ''}`;
}

// --- 모양과 결과물 ---

export const usersOf = (m: Scene, id: string) => [...m.body.characters.filter((c) => c.source !== 'mannequin' && c.source.model === id).map((c) => c.id), ...m.body.props.filter((p) => p.model === id).map((p) => p.id), ...m.body.models.filter((model) => model.lods?.includes(id)).map((model) => model.id)];
export const linesOf = (m: Scene, id: string) => codeOf(m, id) ? codeOf(m, id).split('\n').length : 0;
function modelLine(m: Scene, id: string, star: Star): string {
  const x = m.ix.models.get(id)!;
  const used = usersOf(m, id);
  // 점이 record 안에 있는 옛 모양만 적는다. AI 가 model.store 로 옮길 것을 알게 한다
  return `- ${id}${star(id)} ${q(x.name)} ${x.joints.length ? many(x.joints.length, 'joint') : 'no joints'}, ${many(x.parts.length, 'part')} (${some(x.parts.map((p) => p.name), 8)}), ${many(x.parts.reduce((s, p) => s + p.triangles, 0), 'triangle')}, ${boxText(TD.unionBox(x.parts.map((p) => p.box))!)}, code ${many(linesOf(m, id), 'line')}, ${used.length ? `used by ${some(used, 8)}` : 'not used yet'}${x.file === undefined ? ', points still in the work data (model.store moves them to a file)' : ''}`;
}
function modelLines(m: Scene, id: string, star: Star): string[] {
  const x = m.ix.models.get(id)!;
  return [modelLine(m, id, star),
    ...(x.joints.length ? ['  Joints (parent, place):', ...x.joints.map(([k, p, at]) => `  - ${k} (${p ?? 'root'}) ${pt(at)}`)] : []),
    '  Parts:', ...x.parts.map((p) => `  - ${p.name} ${p.color} ${many(p.triangles, 'triangle')}, ${boxText(p.box)}${p.joints.length ? `, follows ${p.joints.join(', ')}` : ''}`),
    ...(x.file !== undefined ? [`  Points: in the work file ${x.file}.`] : []),
    `  Read the code with read_content and the view {"model":"${id}"}.`];
}
function outputLine(m: Scene, x: Output, star: Star): string {
  // 담았던 것이 나중에 지워져도 파일은 남는다
  const has = (id: string) => (m.s.records[id] ? label(m, id) : `${id} (removed)`);
  const o = x.of;
  const what = !o ? (x.format === 'mp4' ? 'all cuts' : 'the whole scene') : [o.shots ? `cuts ${some(o.shots.map(has), 12)}` : '', o.character ? `character ${has(o.character)}` : '', o.clip ? `clip ${has(o.clip)}` : '', o.ids ? some(o.ids.map(has), 12) : ''].filter(Boolean).join(', ');
  const f = m.s.files?.[x.file];
  return `- ${x.id}${star(x.id)} ${x.format} ${q(x.name)} ${x.file}${f ? ` (${fmt(f.bytes / 1048576, 1)} MB${f.originalRemoved ? ', the original file is not on this computer' : ''})` : ''} holds ${what}. Changes made after it are not in it`;
}
function lookLine(m: Scene, star: Star): string {
  const { camera: c, light: l, scene: s } = m.body;
  const mark = (id: string | null) => (id ? star(id) : '');
  const opens = s.active ? whenText(s.active) : m.order.length ? 'the first cut' : 'the rest pose';
  return `Scene: background ${s.background}, floor ${s.floor ? 'on' : 'off'}${mark(m.ids.scene)} | scene camera${mark(m.ids.camera)} from ${pt(TD.eyeOf(c))} looking at ${pt(c.target)}, ${lensText(c.fov)}${c.projection === 'orthographic' ? ', no perspective' : ''} | light${mark(m.ids.light)} yaw ${fmt(l.yaw)} pitch ${fmt(l.pitch)} ambient ${fmt(l.ambient)} | opens at ${opens}`;
}

// --- 범위 ---

/** 범위 글: 컷과 클립은 `s3@0.8` 처럼 순간을 붙일 수 있다. */
export function scopeOf(m: Scene, text: string): { id: string; t: number | null } {
  const at = text.lastIndexOf('@');
  const id = at > 0 ? text.slice(0, at) : text;
  const shown = q(text.slice(0, 80));
  if (!m.s.records[id]) throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${shown}. A scope is the id of a cut (s3, or s3@0.8 for a moment in it), character (c1), pose (ps1), clip (k1 or k1@1.2), prop (pr1), shape (m1) or output (ex1)`);
  if (at <= 0) return { id, t: null };
  const length = m.ix.shots.get(id)?.length ?? m.ix.clips.get(id)?.length;
  if (length === undefined) throw new Reject('INVALID_INPUT', `A moment such as ${shown} works for a cut or a clip. Use the id alone`);
  const t = text.slice(at + 1).trim() === '' ? NaN : Number(text.slice(at + 1));
  if (!Number.isFinite(t) || t < 0 || t > length) throw new Reject('INVALID_INPUT', `The moment in ${shown} is 0 to ${fmt(length, 4)} seconds`);
  return { id, t };
}
/** 범위 하나의 글과 그 글이 보여 준 record. */
export function scopeText(m: Scene, text: string, star: Star): { lines: string[]; records: string[] } {
  const { id, t } = scopeOf(m, text);
  const { ix, body } = m;
  if (ix.shots.has(id)) return cutLines(m, id, t ?? 0, star);
  const cutsWith = (moves: (p: { clip?: string; pose?: string }) => boolean) => { const l = body.shots.filter((s) => s.play.some(moves)).map((s) => s.id); return l.length ? [`Cuts that use it: ${some(l, 30)}`] : []; };
  if (ix.characters.has(id)) {
    const held = body.props.filter((p) => p.attach?.character === id).map((p) => p.id);
    const poses = body.poses.filter((p) => p.character === id).map((p) => p.id);
    const clips = body.clips.filter((c) => movedBy(c).includes(id));
    return {
      lines: [...sceneLines(m, TD.worldAt(ix, activeOf(m)), [id], held, star, true), ...(poses.length ? ['Poses:', ...poses.map((p) => poseLine(m, p, star, 40))] : []), ...(clips.length ? ['Clips:', ...clips.map((c) => clipLine(m, c, star))] : []), ...cutsWith((p) => playMoves(m, p).includes(id))],
      records: [id, ...held, ...poses, ...clips.map((c) => c.id)],
    };
  }
  if (ix.poses.has(id)) {
    const who = ix.poses.get(id)!.character;
    return { lines: [poseLine(m, id, star, 100), ...sceneLines(m, TD.worldAt(ix, { pose: id }), [who], [], star, true), ...cutsWith((p) => p.pose === id)], records: [id, who] };
  }
  if (ix.clips.has(id)) {
    const c = ix.clips.get(id)!;
    const who = movedBy(c);
    const lines = clipLines(m, c, star);
    if (t !== null) lines.push(...sceneLines(m, TD.worldAt(ix, { clip: id, t }), who.filter((x) => ix.characters.has(x)), who.filter((x) => ix.props.has(x)), star, true));
    else lines.push(`For where the joints are at a moment, read the scope ${id}@${fmt(c.length / 2)}.`);
    return { lines, records: [id, ...who, ...c.tracks.map((x) => x.id)] };
  }
  if (ix.props.has(id)) {
    const w = TD.worldAt(ix, activeOf(m));
    const kids = body.props.filter((p) => p.parent === id).map((p) => p.id);
    const b = TD.boundsOf(ix, w, id);
    return { lines: [`Props at ${whenText(w.when)}:`, propLine(w, ix.props.get(id)!, star), ...(b ? [`  In the world ${boxText(b)}`] : []), ...kids.map((k) => `  ${propLine(w, ix.props.get(k)!, star)}`)], records: [id, ...kids] };
  }
  if (ix.models.has(id)) return { lines: modelLines(m, id, star), records: [id] };
  const out = m.outputs.find((x) => x.id === id);
  if (out) return { lines: [outputLine(m, out, star)], records: [id] };
  const clip = body.clips.find((c) => c.tracks.some((x) => x.id === id));
  return clip ? { lines: clipLines(m, clip, star), records: [id, clip.id] } : { lines: [lookLine(m, star)], records: [id] };
}

/** 전체의 글(8.1절). 캐릭터가 셋까지면 관절을 모두 적고, 더 많으면 끝 관절만 적는다. */
export function wholeText(m: Scene, star: Star): string {
  const b = m.body;
  const triangles = [...b.characters, ...b.props].reduce((s, x) => s + TD.trianglesIn(m.ix, x.id), 0);
  const head = (list: string[]) => (list.length > MAX_LINES ? [...list.slice(0, MAX_LINES), `- and ${list.length - MAX_LINES} more`] : list);
  const lines = [`3D storyboard. ${HEAD}`,
    `${many(m.order.length, 'cut')} (${sec(m.length)}), ${many(b.characters.length, 'character')}, ${many(b.props.length, 'prop')}, ${many(b.models.length, 'shape')} made by code, ${many(b.poses.length, 'pose')}, ${many(b.clips.length, 'clip')}, ${many(triangles, 'triangle')} (the AI picture draws up to 15,000).`,
    lookLine(m, star)];
  if (m.order.length) lines.push('Cuts (read the scope of a cut, such as s3 or s3@0.8, for its joints, its props and what is in the picture):', ...m.order.map((id) => cutLine(m, id, star)));
  else lines.push('No cuts yet. Start with shot.add: a name, an action and a length are enough.');
  lines.push(...sceneLines(m, TD.worldAt(m.ix, activeOf(m)), b.characters.map((c) => c.id), b.props.map((p) => p.id), star, b.characters.length <= 3));
  if (b.models.length) lines.push('Shapes made by code:', ...b.models.map((x) => modelLine(m, x.id, star)));
  if (b.poses.length) lines.push('Poses:', ...head(b.poses.map((p) => poseLine(m, p.id, star, 8))));
  if (b.clips.length) lines.push('Clips (read the scope of a clip for its keys):', ...head(b.clips.map((c) => clipLine(m, c, star))));
  if (m.outputs.length) lines.push('Output files:', ...head(m.outputs.map((x) => outputLine(m, x, star))));
  return lines.join('\n');
}
