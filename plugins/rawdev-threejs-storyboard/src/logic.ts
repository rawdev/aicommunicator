// 3D 스토리보드의 논리(docs/ko/history/draft_plugin_3d.md). QuickJS 안에서 돌아가는 순수 함수들이다. rawdev 의 개인 플러그인이고 공식 플러그인이 아니다.
// 컷(shot)이 중심이다: 누가(character) 어디에 어떤 자세(pose, clip 과 track)로 있고 무엇(prop, model)이 놓였고 카메라가 어디서 보는지를 record 로 쌓는다.
// 계산은 draw.js 하나이고 화면도 같은 글을 쓴다. AI 가 코드로 쓴 모양은 model.add 와 model.set 의 plan 에서만 돌고(shape.js), 결과의 점은 plan 의 답과 함께
// 작업의 파일(모양 파일, PlanOk.files)로 만들어 record 는 그 id 만 가리킨다(docs/ko/history/draft_3d_shape_files.md).
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection: 화면이 보낸 고른 것(rawdev.threejs-storyboard/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput: 컷, 순간, 시점의 SVG.
// - readContent: 코드로 만든 모양의 코드.
import type { CallContext, Description, PluginLogic, ProjectFail, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { ContentRef, PendingChange, PluginContent, PluginOutput, RecordValue, Scope } from '@aic/protocol';
import { TD, type Play } from './draw.js';
import { AI_PAGE, storyHtml } from './html.ts';
import { operate } from './ops.ts';
import { buildScene, codeOf, jointNames, meshOf, PREFIX, recordProblem, TYPES, type CharacterContent, type InlineModelContent, type ModelContent, type NewFiles, type OutputContent, type PoseContent, type PropContent, type Scene, type SceneContent, type ShotContent, type TrackContent, type Type } from './model.ts';
import { describeSelection } from './pick.ts';
import { HEAD, label, linesOf, scopeOf, scopeText, usersOf, wholeText, type Star } from './read.ts';
import { draw, lookOf, VIEWS } from './render.ts';
import { fmt, got, group, LIMIT, many, q, Reject, some } from './values.ts';

export const PACKAGE_ID = 'rawdev.threejs-storyboard';
export const VERSION = '0.5.0';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'three.js storyboard';
const SVG_MEDIA = 'image/svg+xml; charset=utf-8';
const HTML_MEDIA = 'text/html; charset=utf-8';

type S = StateSnapshot;

// --- 참조와 검사 ---

/** 이 record 가 가리키는 다른 record. 결과물(output)이 담은 것은 지워져도 파일이 남으므로 넣지 않는다. */
function refsOf(r: RecordValue): ContentRef[] {
  const out: ContentRef[] = [];
  const ref = (to: unknown, kind: string) => { if (typeof to === 'string' && to && !out.some((x) => x.to === to && x.kind === kind)) out.push({ from: r.id, to, kind }); };
  const c = (r.content ?? {}) as Record<string, unknown>;
  if (r.type === 'character') ref((c.source as { model?: string } | undefined)?.model, 'model');
  else if (r.type === 'model') for (const id of (c.lods as Array<string | null> | undefined) ?? []) ref(id, 'model');
  else if (r.type === 'pose') ref(c.character, 'character');
  else if (r.type === 'track') { const t = c.target as { character?: string; prop?: string } | undefined; ref(c.clip, 'clip'); ref(t?.character, 'character'); ref(t?.prop, 'prop'); }
  else if (r.type === 'prop') { ref(c.parent, 'parent'); ref((c.attach as { character?: string } | null)?.character, 'attach'); ref(c.model, 'model'); }
  else if (r.type === 'shot') { for (const p of (c.play as Play[] | undefined) ?? []) { ref(p.clip, 'clip'); ref(p.pose, 'pose'); } for (const h of (c.hide as string[] | undefined) ?? []) ref(h, 'hide'); }
  else if (r.type === 'scene') { for (const s of (c.shots as string[] | undefined) ?? []) ref(s, 'shot'); const a = c.active as { shot?: string; clip?: string; pose?: string } | null; ref(a?.shot ?? a?.clip ?? a?.pose, 'active'); }
  return out;
}

/** 모양 하나의 점이 차지하는 글자 수(record 의 size, 옛 모양은 mesh 의 글). 아직 검사하지 않은 record 에도 쓴다. */
const sizeOf = (r: RecordValue) => {
  const c = r.content as Partial<ModelContent & InlineModelContent> | null;
  if (typeof c?.size === 'number') return c.size;
  const l = c?.mesh;
  return Array.isArray(l) ? l.reduce((n, m) => n + String(m?.v ?? '').length + String(m?.i ?? '').length + String(m?.w ?? '').length, 0) : 0;
};

/**
 * 바뀐 record 의 모든 칸과, 장면 전체의 관계를 본다. 조작을 한 문맥과 다른 새 문맥에서 돌므로, 모양의 코드가 조작을 속였더라도 여기서 걸린다.
 * newFiles 는 이 요청에서 만든 모양 파일의 글이다(코어가 준다, draft_3d_shape_files.md 5.2절). 그 파일을 가리키는 모양은 점까지 풀어 record 와 견준다.
 * 범위를 넘은 관절, 바닥, 파고듦은 막지 않고 조작의 요약과 read_concept 이 알린다.
 */
function validate(candidate: S, changed: string[], newFiles?: NewFiles): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => { out.push({ level: 'error', code, record, message }); };
  const { records } = candidate;
  for (const id of changed) { const r = records[id]; const p = r ? recordProblem(r, newFiles) : ''; if (p) err(id, 'bad_record', `${r.type} ${id} is not valid: ${p}`); }
  // 모양이 틀린 record 가 있으면 관계를 볼 수 없다
  if (out.length) return out;
  const is = (id: string, type: Type) => records[id]?.type === type;
  const list = (t: Type) => Object.values(records).filter((r) => r.type === t);
  const touched = new Set(changed);
  const first = (rs: RecordValue[]) => rs.map((x) => x.id).find((x) => touched.has(x)) ?? rs[0]?.id ?? '';
  for (const [type, max] of [['character', LIMIT.character], ['pose', LIMIT.pose], ['clip', LIMIT.clip], ['track', LIMIT.track], ['prop', LIMIT.prop], ['model', LIMIT.model], ['shot', LIMIT.shot], ['output', LIMIT.output], ['camera', 1], ['light', 1], ['scene', 1]] as const) {
    const n = list(type).length;
    if (n > max) err(first(list(type)), `too_many_${type}s`, `A storyboard can have ${max} ${type}${max > 1 ? 's' : ''} (there would be ${n}). Remove some first`);
  }
  const bytes = list('model').reduce((s, r) => s + sizeOf(r), 0);
  if (bytes > LIMIT.meshes) err(first(list('model')), 'shapes_too_big', `All shapes together would take ${group(bytes)} characters of points, and one storyboard can have ${group(LIMIT.meshes)}. Use fewer segments or remove shapes`);
  const total = list('track').reduce((s, r) => s + (r.content as TrackContent).keys.length, 0);
  if (total > LIMIT.allKeys) err(first(list('track')), 'too_many_keys', `A storyboard can have ${group(LIMIT.allKeys)} keys in all clips together (there would be ${group(total)})`);

  const KIND: Record<string, Type | Type[]> = { model: 'model', character: 'character', attach: 'character', clip: 'clip', prop: 'prop', parent: 'prop', pose: 'pose', hide: ['character', 'prop'], shot: 'shot', active: ['shot', 'clip', 'pose'] };
  for (const r of Object.values(records)) for (const ref of refsOf(r)) if (![KIND[ref.kind]].flat().some((t) => is(ref.to, t))) err(r.id, 'dangling_ref', `${r.type} ${r.id} points to ${ref.to} as its ${ref.kind}, which ${records[ref.to] ? `is a ${records[ref.to].type}` : 'does not exist'}. Remove or change it in the same request`);
  if (out.length) return out;
  for (const r of list('model')) {
    const c = r.content as ModelContent;
    for (const id of c.lods ?? []) {
      if (!id) continue;
      const target = records[id].content as ModelContent;
      if (id === r.id || target.lods || target.joints.length) err(r.id, 'invalid_lod', 'A detail level must be a separate static model without its own detail levels');
    }
  }

  // 관절의 이름
  const joints = new Map(list('character').map((r) => [r.id, new Set(jointNames(r.content as CharacterContent, (id) => records[id]?.content as ModelContent | undefined))]));
  const roots = new Map([...joints].map(([id, l]) => [id, [...l][0]]));
  for (const [id, l] of joints) if (!l.size) err(id, 'no_joints', `Character ${id} uses a shape without joints`);
  const known = (record: string, character: string, joint: string) => { if (!joints.get(character)?.has(joint)) err(record, 'unknown_joint', `${record} uses joint ${joint}, which ${character} does not have`); };
  for (const r of list('pose')) for (const k of Object.keys((r.content as PoseContent).joints)) known(r.id, (r.content as PoseContent).character, k);
  const seen = new Set<string>();
  const moves = new Map<string, Set<string>>();
  for (const r of list('track')) {
    const c = r.content as TrackContent;
    const t = c.target;
    if (t.character !== undefined) { known(r.id, t.character, t.joint!); if (c.channel === 'position' && t.joint !== roots.get(t.character)) err(r.id, 'bad_track', `${r.id} moves joint ${t.joint} of ${t.character}. Only the first joint (${roots.get(t.character)}) can move from its place; the others turn`); }
    const key = `${c.clip} ${t.character ?? ''} ${t.joint ?? t.prop} ${c.channel}`;
    if (seen.has(key)) err(r.id, 'second_track', `${c.clip} already has a ${c.channel} track for ${t.joint ?? t.prop}`);
    seen.add(key);
    const who = moves.get(c.clip) ?? new Set();
    who.add(t.character ?? t.prop!);
    moves.set(c.clip, who);
    const length = (records[c.clip].content as { length: number }).length;
    if (c.keys[c.keys.length - 1][0] > length + 1e-9) err(r.id, 'key_after_end', `${r.id} has a key at ${fmt(c.keys[c.keys.length - 1][0], 4)}, after the end of ${c.clip} (${fmt(length, 4)} s)`);
  }
  for (const r of list('prop')) {
    const c = r.content as PropContent;
    if (c.attach) known(r.id, c.attach.character, c.attach.joint);
    for (let p = c.parent, n = 0; p !== null; p = (records[p].content as PropContent).parent, n += 1) if (p === r.id || n > 50) { err(r.id, 'prop_loop', p === r.id ? `Prop ${r.id} would be inside itself` : `Prop ${r.id} is more than 50 props deep`); break; }
  }
  for (const r of list('shot')) {
    const by = new Map<string, string>();
    for (const p of (r.content as ShotContent).play) for (const who of p.clip !== undefined ? moves.get(p.clip) ?? [] : [(records[p.pose!].content as PoseContent).character]) { const me = p.clip ?? p.pose!; if (by.has(who)) err(r.id, 'moved_twice', `In cut ${r.id} both ${by.get(who)} and ${me} move ${who}. One cut can use one clip or pose for each character and prop. Make another clip, or take one of them out of the cut`); by.set(who, me); }
  }
  for (const r of list('scene')) { const { shots } = r.content as SceneContent; const all = list('shot').map((x) => x.id); if (all.some((id) => !shots.includes(id))) err(r.id, 'shot_order', `The order of the cuts leaves out ${all.filter((id) => !shots.includes(id)).join(', ')}`); }
  return out;
}

// --- 읽기 ---

const MAX_TARGETS = 20;
/** 화면만 쓰는 범위의 앞 글. 옛 모양(점이 record 안에 있음)의 점은 여기로만 나간다. */
const MESH = 'mesh:';

/**
 * project().json: 화면이 그대로 TD.index 에 넣는 body 에 그 밖의 목록을 더한 것이다. 모양의 점(mesh)은 없고 digest 와, 파일에 둔 모양이면 그 파일(file)이 있다.
 * 화면은 파일에 둔 모양을 호스트의 readFile 로 읽고(논리를 부르지 않는다), 옛 모양은 digest 가 바뀐 것만 범위 `mesh:m1` 로 받아 TD.index(json, meshes) 의
 * meshes 에 넣는다. only 를 주면 그 record 만 남긴다.
 */
export function screenJson(m: Scene, only: Set<string> | null = null) {
  const keep = <T extends { id: string }>(l: T[]) => (only ? l.filter((x) => only.has(x.id)) : l);
  return {
    version: 1,
    ...m.body,
    characters: keep(m.body.characters), poses: keep(m.body.poses), clips: keep(m.body.clips), props: keep(m.body.props),
    models: keep(m.body.models).map((x) => ({ ...x, lines: linesOf(m, x.id), usedBy: usersOf(m, x.id) })),
    shots: keep(m.body.shots).map((x) => ({ ...x, start: m.starts.get(x.id)! })),
    outputs: keep(m.outputs),
    length: m.length,
  };
}
export type ScreenJson = ReturnType<typeof screenJson>;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star: Star = (id) => (starred.has(id) ? ' *' : '');
  const m = buildScene(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (!ids.length) return { text: wholeText(m, star), json: screenJson(m), scopeLabel: 'The whole storyboard' };
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `You can read at most ${MAX_TARGETS} scope targets at once (got ${ids.length})`);
  if (ids.some((x) => x.startsWith(MESH))) {
    // 코어는 사람의 읽기에서 공유 기록만의 상태와 다른 참여자의 아직 합치지 않은 변경을 얹은 상태로 두 번 부른다. 방금 만든 모양은 첫 상태에 없으므로
    // 없는 모양의 id 는 거절하지 않고 뺀다. 거절하면 읽기 전체가 실패해 사람의 화면이 새 모양을 받지 못한다. 모양의 id 가 아닌 글만 거절한다
    const asked = ids.map((x) => { const id = x.startsWith(MESH) ? x.slice(MESH.length) : ''; if (!/^m\d{1,9}$/.test(id)) throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${q(x.slice(0, 80))}. ${MESH} goes with the id of a shape, and not with other scopes`); return id; });
    const models = asked.filter((id) => m.ix.models.has(id));
    const missing = asked.filter((id) => !m.ix.models.has(id));
    // 파일에 둔 모양은 점 대신 파일 id 를 준다. 화면은 그 파일을 readFile 로 읽는다
    const filed = models.filter((id) => m.ix.models.get(id)!.file !== undefined);
    const text = [
      ...(models.length ? [`The points of ${models.join(', ')}, for the screen. Read the scope ${models[0]} for its parts and joints, and read_content for its code.`] : []),
      ...(filed.length ? [`The points of ${filed.map((id) => `${id} are in ${m.ix.models.get(id)!.file}`).join(', ')}.`] : []),
      ...(missing.length ? [`There is no shape ${missing.join(', ')} here.`] : []),
    ].join('\n');
    const entry = (id: string) => { const x = m.ix.models.get(id)!; return x.file !== undefined ? { id, digest: x.digest, file: x.file } : { id, digest: x.digest, mesh: meshOf(m, id) }; };
    return { text, json: { version: 1, meshes: models.map(entry) }, scopeLabel: `Points of ${asked.join(', ')}`, records: models };
  }
  const lines = [HEAD];
  const records = new Set<string>();
  for (const x of ids) { const t = scopeText(m, x, star); lines.push(...t.lines); for (const r of t.records) records.add(r); }
  return { text: lines.join('\n'), json: screenJson(m, records), scopeLabel: `Read ${ids.map((x) => { const { id } = scopeOf(m, x); return label(m, id); }).join(', ')}`, records: [...records] };
}

/** 논리가 돌려주는 값의 한도(코어의 실행기, JSON 글의 글자 수)에서 답의 다른 칸을 뺀 것. */
const RESULT_TEXT = 8 * 1024 * 1024 - 4096;

function renderOutput(s: S, req: { format: string; revision: string; view?: Record<string, unknown> }): PluginOutput | ProjectFail {
  // 코어가 빈 상태로 svg 를 물어 낼 수 있는 형식을 알아내므로 형식부터 본다
  if (req.format === 'html') {
    if (req.view && Object.keys(req.view).length) throw new Reject('INVALID_INPUT', 'The HTML file holds every cut, and the reader picks the cut and the view in it. Leave out view. For one moment save svg or png');
    const scene = buildScene(s);
    if (scene.body.props.some((p) => p.glb?.length)) throw new Reject('UNSUPPORTED_CAPABILITY', 'Use Export > HTML page in the storyboard screen to embed its linked GLB files');
    // 파일에 둔 모양은 페이지에 점을 넣지 않는다. 코어가 내려받을 때 데이터 칸에 그 파일의 JSON 을 넣는다(as: "json", draft_3d_shape_files.md 6.3절).
    // 코어는 이 인스턴스의 record 가 가리키는 파일만 받으므로 state.files 에 있는 것만 적는다
    const files = Object.fromEntries(scene.body.models.flatMap((x) => (x.file !== undefined && s.files?.[x.file] ? [[x.id, x.file]] : [])));
    const { html, boxes, assets } = storyHtml(scene, req.revision, AI_PAGE, files);
    if (JSON.stringify(html).length > RESULT_TEXT) throw new Reject('RESOURCE_LIMIT', 'The HTML page is too large to save from here. Ask the person to press Export and HTML page on the screen, which can make a file of up to 100 MB');
    // 출력의 계약에는 글을 함께 보내는 칸이 없고 저장의 답에는 파일 이름이 나온다. 그래서 상자로 바꾼 것이 있으면 이름에도 적는다
    return { ok: true, mediaType: HTML_MEDIA, fileName: `storyboard-${req.revision}${boxes.length ? `-${many(boxes.length, 'shape')} as boxes`.replaceAll(' ', '-') : ''}.html`, content: html, ...(assets.length ? { assets } : {}) };
  }
  if (req.format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY', summary: `The storyboard makes svg pictures (png is made from them) and html. It does not make ${req.format}` };
  const look = lookOf(buildScene(s), req.view ?? {});
  return { ok: true, mediaType: SVG_MEDIA, fileName: `storyboard-${req.revision}-${look.name}.svg`, content: draw(look).svg };
}

/** 코드로 만든 모양의 코드를 줄 번호와 함께 낸다. 코드를 돌리지 않는다. */
function readContent(s: S, req: { revision: string; view?: Record<string, unknown> }): PluginContent | ProjectFail {
  const m = buildScene(s);
  const view = req.view ?? {};
  const other = Object.keys(view).filter((k) => k !== 'model' && k !== 'lines');
  if (other.length) throw new Reject('INVALID_INPUT', `read_content gives the code of a shape, so it takes model and lines. For ${other.join(', ')} use read_image, or read_concept with a scope`);
  const all = m.body.models.map((x) => x.id);
  if (view.model === undefined) {
    if (view.lines !== undefined) throw new Reject('INVALID_INPUT', 'lines goes with model');
    return { parts: [{ type: 'text', text: all.length ? `Shapes made by code:\n${all.map((id) => `- ${label(m, id)}, ${many(linesOf(m, id), 'line')}, used by ${some(usersOf(m, id), 12) || 'nothing'}`).join('\n')}\nGive the view {"model":"${all[0]}"} to read the code of one, and lines [first, last] for a part of it.` : 'There is no shape made by code. The rest of the storyboard is in read_concept.' }] };
  }
  const id = view.model;
  if (typeof id !== 'string' || !m.ix.models.has(id)) throw new Reject('TARGET_NOT_FOUND', `There is no shape ${got(id)}. Shapes: ${some(all, 30) || 'none'}`);
  const code = codeOf(m, id);
  if (!code) return { parts: [{ type: 'text', text: `${label(m, id)} was imported from a Preview GLB. Read its geometry from the model's work file.` }] };
  const lines = code.split('\n');
  let [a, b] = [1, lines.length];
  if (view.lines !== undefined) {
    const l = view.lines;
    if (!Array.isArray(l) || l.length !== 2 || !l.every(Number.isInteger) || l[0] < 1 || l[1] < l[0] || l[0] > lines.length) throw new Reject('INVALID_INPUT', `lines is [first, last], from 1 to ${lines.length}. Got: ${got(l)}`);
    [a, b] = [l[0], Math.min(l[1], lines.length)];
  }
  return { parts: [{ type: 'text', text: `Code of ${label(m, id)}, lines ${a} to ${b} of ${lines.length}. Change a few places with model.set and replace, or all of it with code.` }, { type: 'text', text: lines.slice(a - 1, b).join('\n') }] };
}

// --- 설명 ---

const MOVE = 'angles [x, y, z], or { bend, side, twist } for human joint names';
const ROOT = 'Moves the whole body from its rest place, in its own directions (z is forward): [x, y, z] or { position, rotation }';
const CAMERA = '{ t, target: [x,y,z], from: [x,y,z] (or yaw, pitch, distance), lens: mm (or fov), roll?, ease? }';
const DESCRIPTION: Description = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  markGuide: '',
  aiGuide: [
    'A 3D storyboard for drafts: cuts with who is where in which pose, and where the camera looks from. Speed of talking with the person matters more than finish. This is a personal plugin by rawdev, not an official AIC plugin.',
    'Work in this order. 1) Write the list of cuts in words: shot.add with name, action and length, all in one request. 2) Block every cut with mannequins (character.add) and rough boxes (prop.add), poses, and cameras (shot.set). 3) Show it to the person and let them pick. 4) Refine only what they picked: motion first (clip.add, key.set), then shapes by code (model.add) where a box is not enough.',
    `${HEAD} +z is the front of a character, +x is its left side.`,
    'Change values, not whole things: send only the fields and joints that change, and use one request with many steps. A name in "as" (such as "$man") can be used as an id in later steps. Mannequin joints: hips, spine, chest, neck, head, and with left or right in front (leftUpperArm) Shoulder, UpperArm, LowerArm, Hand, UpperLeg, LowerLeg, Foot, Toes. The rest pose stands with the arms down.',
    'bend bends forward (elbow and knee: closes), side goes away from the body, twist turns around the bone. Words you leave out are 0. Arm straight forward: leftUpperArm { bend: 90 }. Arm out to the side: { side: 90 }. Elbow at a right angle: leftLowerArm { bend: 90 }. Step: leftUpperLeg { bend: 30 }, leftLowerLeg { bend: 20 }. To put a hand or foot on a point or a prop use pose.reach. To let a character hold a thing, attach the thing to a hand, or to the chest when both hands carry it, and then use pose.reach with points on its sides.',
    'A cut plays poses and clips ("play") and shows the rest in its rest place. The same character can have other poses in other cuts. The camera of a cut: from where (from), at what (target), lens in mm (24 wide, 35, 50, 85 close). One key is a still camera, two or more keys move it. Hide what a cut does not need with hide.',
    'Check numbers first: the answer of each operation says where hands and feet are, what is in the picture and what looks wrong. read_concept with the scope of a cut ("s3", or "s3@0.8" for a moment) gives only that cut. A height above the floor is counted from y 0, so on a hill or on stairs compare the feet with the ground there yourself. Then look once with read_image { "shots": "all" }, or { "shot": "s3" }. Your picture is a simple drawing: in a full scene the shapes get simpler, and a thin thing close to a wall can look cut. The screen of the person has neither.',
    'The person can turn the view by hand, and there is no button to save it. When they say to use that view for a cut, read_selection gives the exact shot.set to send. For a camera that moves, ask for the view at the start and then the view at the end, and send both as a list of two keys.',
    'Send at most about 200 steps in one request. AIC stops a request after 10 seconds, so make a large scene in several requests.',
    'Shapes by code (model.add): code is plain JavaScript run once, without network, files, time or random numbers. Lengths are meters, y 0 is the floor, and the front of a creature is +z. Functions: joint(name, parent or null, [x,y,z]); part(name, "#rrggbb", joints it follows); then add to that part: box(center, [x,y,z]), ball(center, radius or [rx,ry,rz], around, rows), tube(points, radius or (u) => radius, around, rings), lathe([[r,y],...], center, around), extrude([[x,y],...], depth, center), grid((u, v) => [x,y,z], stepsU, stepsV), tri(a, b, c). around, rows and rings can be left out, and smaller numbers make fewer triangles. For many thin things such as rain or grass use one tri each.',
    'Example: joint("body", null, [0,1,0]); joint("neck", "body", [0,1.5,0.3]); part("torso", "#8d969e", ["body","neck"]); ball([0,1,0], [0.4,0.5,0.6]); tube([[0,1.3,0.2],[0,1.5,0.3],[0,1.9,0.5]], (u) => 0.2 - 0.08 * u);  Give every part a clear name, because the person picks parts by name. A shape with joints becomes a character, one without joints a prop. To give a mannequin a shape of its own, name the joints of the shape like the mannequin joints, put them at about the same places, and send character.set with source: its poses, its motion and what it holds stay. To change it, read the code with read_content and send model.set with replace.',
    'The points of a shape are kept in a work file made with it (file, such as file-12), and the shape keeps the id of that file and the number of characters of its points (size). Changing the code makes a new file. Shapes made by an older version of this plugin keep their points in the work data (mesh), which makes every request of a large scene slower: move each of them to a file with model.store (one shape for each step; the code does not run again). model.set moves it too. Distances between a hand and a shape made by code, in pose.reach and in what read_concept says, are measured to the boxes of its parts.',
    'Use the game editor Files > GLB with all LODs to send all model levels to the storyboard. The screen switches them by projected size in playback and MP4. Set shot zoom to log for large changes of distance, and transition to seconds to connect its camera to the previous cut. Set scale and opacity on prop keys. Set light bloom from 0 to 2 to add glow around emissive surfaces.',
    'Files. With save_output you save html (one page that opens alone without internet, with every cut to play and turn), and svg or png of one view. An html file that you save keeps every shape kept in a file: AIC puts in its points when the file is read. Shapes that still keep their points in the work data can take 7 MB in it, and in a larger scene the ones with the most points become plain boxes, and the file name and the page say so; model.store avoids this. When AIC says the output is too large, ask the person to press Export and HTML page on the screen, which keeps every shape as it is and can make up to 100 MB. The person makes the other files with the Export button on the screen: MP4 (one cut or all; this is the one to give to a video AI), GLB (the 3D scene for Blender, Unity and others) and BVH (the motion of one character). You cannot make these three, so ask the person to press Export.',
  ].join('\n'),
  operations: [
    { op: 'shot.add', input: { name: 'Name of the cut', action: 'What happens, one or two sentences', length: 'Seconds. 2, or the length of its clip, when left out', play: 'A list of { pose } and { clip, from? }, or their ids', camera: `${CAMERA}, or a list of them`, zoom: 'linear or log camera distance', transition: 'Seconds to connect from the previous cut', hide: 'Ids of characters and props this cut does not show', after: 'Cut id to put it after, or null for the beginning. Last when left out' }, summary: 'Add a cut. Every field can be left out', example: { op: 'shot.add', input: { name: 'Harbour at dawn', action: 'The sea is calm. Workers unload boxes.', length: 3, camera: { from: [12, 3, 14], target: [0, 2, 0], lens: 28 } } } },
    { op: 'shot.set', input: { id: 'Cut id', name: 'Name', action: 'What happens', length: 'Seconds', play: 'The whole list', camera: 'One key changes or adds only the key at its t (fields left out stay). A list replaces all keys. null uses the scene camera', zoom: 'linear or log camera distance', transition: 'Seconds to connect from the previous cut', hide: 'The whole list' }, summary: 'Change a cut', example: { op: 'shot.set', input: { id: 's3', camera: { lens: 50 } } } },
    { op: 'shot.order', input: { ids: 'All cuts in the new order, or only the cuts to move when after is given', after: 'Cut id, or null for the beginning' }, summary: 'Change the order of the cuts', example: { op: 'shot.order', input: { ids: ['s5'], after: 's2' } } },
    { op: 'shot.remove', input: { id: 'Cut id', ids: 'Or several ids' }, summary: 'Remove cuts. Poses, clips, and image files stay', example: { op: 'shot.remove', input: { id: 's4' } } },
    { op: 'shot.references', input: { id: 'Cut ID', references: 'Full list of { t: cut-local seconds, file: work image ID or null for an empty span }' }, summary: 'Place reference images on a cut without copying the work files', example: { op: 'shot.references', input: { id: 's1', references: [{ t: 0, file: null }] } } },
    { op: 'scene.references', input: { cuts: 'List of { id, references }, each using the same format as shot.references' }, summary: 'Set reference starts for several cuts in one revision', example: { op: 'scene.references', input: { cuts: [{ id: 's2', references: [{ t: 0, file: null }] }, { id: 's3', references: [{ t: 0, file: null }] }] } } },
    { op: 'shot.split', input: { id: 'Cut ID', t: 'Seconds from the start of the cut' }, summary: 'Split a cut and carry reference images to the matching times', example: { op: 'shot.split', input: { id: 's1', t: 1 } } },
    { op: 'character.add', input: { source: '"mannequin" (when left out) or { model } for a shape made by code with joints', name: 'Name', position: '[x, y, z] of the feet', rotation: '[x, y, z] in degrees. [0, 90, 0] faces +x', proportions: 'Mannequin only: { height (m), shoulders, armLength, legLength, build } (the last four are times the usual person)', scale: 'Shape by code only: a number', color: '"#rrggbb"', hidden: 'true or false' }, summary: 'Add a character', example: { op: 'character.add', as: '$man', input: { name: 'Dock worker', position: [2, 0, 1], rotation: [0, -60, 0] } } },
    { op: 'character.set', input: { id: 'Character id', source: 'Values of joints the new one does not have are removed', name: 'Name', position: '[x, y, z]', rotation: '[x, y, z]', proportions: 'Only the fields to change', scale: 'A number', color: '"#rrggbb"', hidden: 'true or false' }, summary: 'Change a character', example: { op: 'character.set', input: { id: 'c1', position: [3, 0, 0] } } },
    { op: 'character.remove', input: { id: 'Character id', ids: 'Or several ids' }, summary: 'Remove characters with their poses and motion. Things they held stay where they were', example: { op: 'character.remove', input: { id: 'c2' } } },
    { op: 'pose.add', input: { character: 'Character id', name: 'Name', from: 'Start from a pose id, or { clip, t }', joints: `{ jointName: ${MOVE} }`, root: ROOT }, summary: 'Make a named pose. Joints left out are at rest', example: { op: 'pose.add', as: '$point', input: { character: 'c1', name: 'Pointing', joints: { rightUpperArm: { bend: 95 }, head: { twist: -20 } } } } },
    { op: 'pose.set', input: { id: 'Pose id', joints: `Only the joints to change: ${MOVE}. null puts a joint at rest`, root: ROOT, name: 'Name' }, summary: 'Change a pose', example: { op: 'pose.set', input: { id: 'ps1', joints: { leftLowerArm: { bend: 95 } } } } },
    { op: 'pose.reach', input: { pose: 'Pose id', clip: 'Or a clip id', t: 'Seconds in the clip', character: 'Character id, when the clip moves more than one', end: 'leftHand, rightHand, leftFoot or rightFoot. For a shape by code, a joint with two joints above it', target: '[x, y, z] in the world, { prop } (the side of it nearest to the shoulder; give a point for another side) or { character, joint }', pole: 'A point the elbow or knee points to', ease: 'For a clip: linear, ease or step' }, summary: 'Turn two joints so that a hand or foot gets to a place. The answer says if it got there', example: { op: 'pose.reach', input: { pose: 'ps1', end: 'rightHand', target: { prop: 'pr2' } } } },
    { op: 'pose.remove', input: { id: 'Pose id', ids: 'Or several ids' }, summary: 'Remove poses', example: { op: 'pose.remove', input: { id: 'ps1' } } },
    { op: 'clip.add', input: { name: 'Name', length: 'Seconds. The last pose, or 2, when left out', fps: '30 when left out', poses: 'A list of { pose, t, ease? } to make the keys from' }, summary: 'Make a motion', example: { op: 'clip.add', as: '$wave', input: { name: 'Wave', length: 2, poses: [{ pose: 'ps1', t: 0 }, { pose: 'ps2', t: 1, ease: 'ease' }] } } },
    { op: 'clip.set', input: { id: 'Clip id', name: 'Name', length: 'Seconds. Keys after a shorter end are removed', fps: 'Frames per second' }, summary: 'Change a motion', example: { op: 'clip.set', input: { id: 'k1', length: 3 } } },
    { op: 'clip.remove', input: { id: 'Clip id', ids: 'Or several ids' }, summary: 'Remove motions', example: { op: 'clip.remove', input: { id: 'k1' } } },
    { op: 'key.set', input: { clip: 'Clip id', t: 'Seconds in the clip', character: 'Character id', joints: `{ jointName: ${MOVE} }`, root: ROOT, props: '{ propId: { position?, rotation?, scale?, opacity? } }. Scale is positive, opacity is 0 to 1', ease: 'From this key to the next: linear, ease or step' }, summary: 'Make or change keys at one moment. Only the joints and props given change', example: { op: 'key.set', input: { clip: 'k1', character: 'c1', t: 0.8, joints: { leftUpperArm: { side: 120 } }, ease: 'ease' } } },
    { op: 'key.move', input: { clip: 'Clip id', t: 'Seconds', to: 'New seconds', character: 'Only this character', joints: 'Only these joints', props: 'Only these props' }, summary: 'Move the keys of one moment to another', example: { op: 'key.move', input: { clip: 'k1', t: 0.8, to: 1.1 } } },
    { op: 'key.remove', input: { clip: 'Clip id', t: 'Seconds', character: 'Only this character', joints: 'Only these joints', props: 'Only these props' }, summary: 'Remove the keys of one moment', example: { op: 'key.remove', input: { clip: 'k1', t: 0.8, joints: ['head'] } } },
    { op: 'prop.add', input: { shape: 'box, sphere, cylinder, cone, plane, model (a shape by code) or group (holds others)', size: 'box [x, y, z], plane [x, z]', radius: 'sphere, cylinder, cone', height: 'cylinder, cone', model: 'Shape id, for model', name: 'Name', position: '[x, y, z] of its center. On the floor when left out. Inside a parent or on a joint, from there', rotation: '[x, y, z]', scale: 'A number or [x, y, z]', color: '"#rrggbb"', parent: 'Prop id that holds it', attach: '{ character, joint } to move with a joint', hidden: 'true or false' }, summary: 'Add a thing without joints', example: { op: 'prop.add', input: { shape: 'box', name: 'Container', size: [2.4, 2.6, 6], position: [4, 1.3, -3], color: '#b5533c' } } },
    { op: 'prop.set', input: { id: 'Prop id', shape: 'Change the shape, for example from a box to a model', size: 'Size', radius: 'Radius', height: 'Height', model: 'Shape id', name: 'Name', position: '[x, y, z]', rotation: '[x, y, z]', scale: 'A number or [x, y, z]', color: '"#rrggbb"', parent: 'Prop id or null', attach: '{ character, joint } or null', hidden: 'true or false' }, summary: 'Change a prop', example: { op: 'prop.set', input: { id: 'pr2', position: [1, 0.5, 0] } } },
    { op: 'prop.remove', input: { id: 'Prop id', ids: 'Or several ids' }, summary: 'Remove props with what is inside them and their keys', example: { op: 'prop.remove', input: { ids: ['pr2', 'pr3'] } } },
    { op: 'model.add', input: { name: 'Name', code: 'JavaScript that makes the shape (the guide lists the functions), up to 20,000 characters' }, summary: 'Make a shape from code. The code runs once and its points are kept in a new work file', example: { op: 'model.add', as: '$lamp', input: { name: 'Street lamp', code: 'part("pole", "#4a5157");\ntube([[0,0,0],[0,4,0],[0.6,4.4,0]], 0.06);\npart("light", "#ffe9a8");\nball([0.7,4.35,0], [0.22,0.1,0.14]);' } } },
    { op: 'model.set', input: { id: 'Shape id', replace: 'A list of { from, to }: each from is in the code exactly once', code: 'Or the whole new code', name: 'Name' }, summary: 'Change a shape made by code. New code makes a new work file for its points', example: { op: 'model.set', input: { id: 'm1', replace: [{ from: '0.22,0.1,0.14', to: '0.3,0.14,0.2' }] } } },
    { op: 'model.store', input: { id: 'Id of a shape that still keeps its points in the work data' }, summary: 'Move the points of an old shape from the work data to a work file, so that requests stay small. One shape for each step. The code does not run', example: { op: 'model.store', input: { id: 'm1' } } },
    { op: 'model.remove', input: { id: 'Shape id', ids: 'Or several ids' }, summary: 'Remove shapes that nothing uses', example: { op: 'model.remove', input: { id: 'm1' } } },
    { op: 'camera.set', input: { target: '[x, y, z]', from: '[x, y, z] of the camera', yaw: 'Or degrees around (0 looks from +z, 90 from +x)', pitch: 'Degrees up', distance: 'Meters', lens: 'mm', fov: 'Or vertical degrees', projection: 'perspective or orthographic' }, summary: 'Set the scene camera, used when no cut is shown and by cuts without a camera', example: { op: 'camera.set', input: { from: [6, 3, 8], target: [0, 1, 0] } } },
    { op: 'light.set', input: { yaw: 'Degrees around', pitch: 'Degrees up', ambient: '0 to 1, the light everywhere', bloom: '0 to 2, glow from emissive surfaces' }, summary: 'Set the light', example: { op: 'light.set', input: { yaw: -60, pitch: 20, ambient: 0.35 } } },
    { op: 'scene.set', input: { background: '"#rrggbb"', floor: 'true or false: draw the floor', active: 'What to show when it opens: { shot, t }, { clip, t }, { pose } or null' }, summary: 'Set the background, the floor and what opens first', example: { op: 'scene.set', input: { background: '#26313b' } } },
    { op: 'prop.glb', input: { id: 'Existing prop id', files: '[{ file, offset?, scale? }] using GLB work file ids and prop-local transforms, or null to unlink' }, summary: 'Render linked GLBs with the existing prop transform, visibility and keys', example: { op: 'prop.glb', input: { id: 'pr2', files: [{ file: 'file-4' }] } } },
    { op: 'output.add', input: { file: 'File id such as file-3, already in this work', format: 'mp4, glb, bvh, html or zip', name: 'Name', of: '{ shots, character, clip, ids }: what it holds. Everything when left out' }, summary: 'Keep a finished file with the storyboard. The screen does this when the person exports', example: { op: 'output.add', input: { file: 'file-3', format: 'mp4', name: 'First cut', of: { shots: ['s1', 's2'] } } } },
    { op: 'output.remove', input: { id: 'Output id', ids: 'Or several ids' }, summary: 'Take files out of the outputs. The files stay in the work', example: { op: 'output.remove', input: { id: 'ex1' } } },
    {
      op: 'scene.import', input: { objects: 'Static props converted from a Preview GLB by the storyboard screen' },
      summary: 'Import the game editor Preview GLB as props. Ask the person to use Import Preview GLB on the storyboard screen',
      example: { op: 'scene.import', input: { objects: [{
        name: 'Triangle', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
        parts: [{ name: 'Face', color: '#8d969e', ...TD.packPart([0, 0, 0, 1000, 0, 0, 0, 1000, 0], [0, 1, 2], null) }],
      }] } },
    },
  ],
  views: VIEWS,
};

// --- 계약 ---

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

/** 처음 record: 카메라, 빛, 바닥이 있는 빈 장면. 컷은 없다. */
function initialize() {
  return [
    { id: '$~0.0', type: 'camera', prefix: PREFIX.camera, after: { ...TD.DEFAULT_CAMERA } },
    { id: '$~0.1', type: 'light', prefix: PREFIX.light, after: { ...TD.DEFAULT_LIGHT } },
    { id: '$~0.2', type: 'scene', prefix: PREFIX.scene, after: { ...TD.DEFAULT_SCENE, shots: [] } },
  ];
}

const logic: PluginLogic = {
  describe: () => DESCRIPTION,
  initialize,
  plan: (state, op, ctx: CallContext) => run(() => operate(state, op, ctx)),
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'The storyboard does not make text output for the AI to rewrite. It gives html, svg and png files with save_output' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r || !TYPES.includes(r.type as Type)) return { found: false };
    const { name } = r.content as Partial<OutputContent>;
    return { found: true, label: `${r.type === 'shot' ? 'cut' : r.type === 'model' ? 'shape' : r.type} ${r.id}${typeof name === 'string' && name ? ` ${q(name)}` : ''}` };
  },
  describeSelection: (state, input) => run(() => describeSelection(buildScene(state), input)),
  renderOutput: (state, req) => run(() => renderOutput(state, req)),
  readContent: (state, req) => run(() => readContent(state, req)),
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;
