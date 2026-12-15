// 시험이 쓰는 장면: 코드로 만든 괴수와 달팽이, 그리고 항구의 스토리보드. 모두 실제 조작으로 만든다.
// 모양 파일을 다루는 도움 함수도 둔다: 그림을 그릴 때의 상태(파일의 글이 든 것)와 0.1.4 까지의 모양(점이 record 안에 있음)으로 되돌리기.
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationOk, OperationStep } from '@aic/protocol';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { pluginFileFacts } from '../../../packages/core/src/files/files.ts';
import { ok, world, type World } from '../../../tests/conformance/helpers.ts';
import { TD } from './draw.js';
import { storyboard } from './load.ts';

const snapWith = (draw: boolean) => (w: World, owner = 'p1'): Promise<StateSnapshot> =>
  w.tx(async (t) => { const v = await w.engine.history.view(t, w.ai.participant); return pluginSnapshot(v, owner, await pluginFileFacts(t, v, owner, { draw })); });
/** AI 의 그림(svg, png)을 그릴 때 코어가 주는 상태와 같다. 모양 파일의 글이 files 에 든다(코어의 pluginFileFacts, draw). */
export const drawSnap = snapWith(true);
/** 그 밖의 부름(project, readContent, describeSelection, html 저장)에 코어가 주는 상태와 같다. 파일의 사실만 있고 모양 파일의 글은 없다. */
export const factSnap = snapWith(false);

/** 모양 파일의 글. */
export const shapeFileText = (w: World, file: string): Promise<string> =>
  w.tx(async (t) => { const row = (await t.workFiles()).find((r) => r.id === file)!; return (await t.blobBytes(row.digest))!.toString('utf8'); });

/**
 * 모양 record 를 0.1.4 까지의 모양(점이 record 안에 있음, file 과 size 가 없음)으로 바꾼다. 옛 작업을 열었을 때와 같게 하려고 플러그인의 검사를 거치지 않고
 * AI 의 revision 을 바로 적는다(AI 의 변경은 사람이 합치기 전까지 AI 의 갈래에 있다).
 */
export async function inlineModel(w: World, id: string): Promise<void> {
  await w.tx(async (t) => {
    const rec = (await w.engine.history.view(t, w.ai.participant)).get(id)!;
    const { file, size: _size, ...rest } = rec.content as { file: string; size: number; digest: string; parts: Array<{ name: string }> };
    const row = (await t.workFiles()).find((r) => r.id === file)!;
    const mesh = TD.fileMesh((await t.blobBytes(row.digest))!.toString('utf8'), rest, true);
    if (!mesh) throw new Error(`${id} 의 모양 파일을 읽지 못했다`);
    await w.engine.history.appendParticipantRevision(t, w.ai.participant, { kind: 'op', participant: w.ai.participant, summary: `${id} 를 옛 모양으로`, changes: [{ record: id, type: 'model', owner: rec.owner, before: rec.content, after: { ...rest, mesh } }] });
  });
}

/** 앞발 둘, 꼬리, 목이 있는 괴수. 관절 19개, 부분 10개다. +x 를 보게 그렸다. */
export const MONSTER = `joint('body', null, [0, 1.6, 0]); joint('neck', 'body', [.7, 2.3, 0]); joint('head', 'neck', [1.15, 3.0, 0]); joint('jaw', 'head', [1.25, 2.95, 0]);
joint('tail1', 'body', [-.8, 1.3, 0]); joint('tail2', 'tail1', [-1.6, .8, 0]); joint('tail3', 'tail2', [-2.4, .45, 0]);
for (const [s, z] of [['left', 1], ['right', -1]]) {
  joint(s + 'Shoulder', 'body', [.5, 2.0, .55 * z]); joint(s + 'Elbow', s + 'Shoulder', [.95, 1.35, .85 * z]); joint(s + 'Hand', s + 'Elbow', [1.5, .95, .85 * z]);
  joint(s + 'Hip', 'body', [-.2, 1.3, .5 * z]); joint(s + 'Knee', s + 'Hip', [.15, .7, .6 * z]); joint(s + 'Foot', s + 'Knee', [-.05, .12, .6 * z]); }
part('torso', '#8d969e', ['body', 'neck']); ball([0, 1.65, 0], [.95, .75, .62], 22, 16); tube([[.4, 2.0, 0], [.75, 2.4, 0], [1.1, 2.95, 0]], (u) => .48 - .2 * u, 18, 16);
part('head', '#9aa3ab', 'head'); ball([1.38, 3.1, 0], [.46, .26, .3], 18, 12); part('jaw', '#7d868e', 'jaw'); ball([1.42, 2.86, 0], [.38, .1, .24], 16, 8);
part('tail', '#8d969e', ['tail1', 'tail2', 'tail3']); tube([[-.5, 1.45, 0], [-.8, 1.3, 0], [-1.6, .8, 0], [-2.4, .45, 0], [-3.2, .35, 0]], (u) => .5 * (1 - u) + .04, 16, 36);
for (const [s, z] of [['left', 1], ['right', -1]]) {
  part(s + 'Arm', '#8d969e', [s + 'Shoulder', s + 'Elbow', s + 'Hand']); tube([[.4, 2.05, .4 * z], [.95, 1.35, .85 * z], [1.5, .95, .85 * z]], (u) => .26 - .1 * u, 14, 28);
  part(s + 'Claws', '#4a5157', s + 'Hand'); for (const k of [-1, 0, 1]) tube([[1.5, .95, (.85 + .1 * k) * z], [1.75, .85, (.85 + .16 * k) * z], [1.85, .65, (.85 + .17 * k) * z]], (u) => .07 * (1 - u) + .005, 8, 8);
  part(s + 'Leg', '#8d969e', [s + 'Hip', s + 'Knee', s + 'Foot']); tube([[-.2, 1.4, .4 * z], [.15, .7, .6 * z], [-.05, .15, .6 * z]], (u) => .42 - .2 * u, 16, 26); ball([.15, .1, .6 * z], [.38, .1, .22], 14, 8); }`;

/** 관절이 없는 달팽이. 껍데기는 grid 로 감는다. */
export const SNAIL = `const T = Math.PI * 2, {sin, cos, pow, abs} = Math;
part('shell', '#c9793f');
grid((u, v) => { const a = u * T * 2.75, r = .045 * Math.exp(a * .125), t = v * T, w = r * .39 * (1 + .04 * cos(10 * a)); return [-.12 - cos(a) * (r + w * cos(t)), .44 + sin(a) * (r + w * cos(t)), w * 1.35 * sin(t)]; }, 130, 20);
part('foot', '#e9d8a6');
grid((u, v) => { const x = -1.15 + 2.2 * u, w = .3 * pow(sin(Math.PI * pow(u, .7)), .6), t = v * T; return [x, -.2 + w * .45 * max0(sin(t)) + .03 * sin(u * 20) * .4, w * cos(t)]; }, 44, 20);
function max0(x) { return x > 0 ? x : 0; }
part('neck', '#e9d8a6');
grid((u, v) => { const w = .17 - .05 * u, t = v * T; return [.78 + .28 * sin(u * 1.5), -.12 + .62 * u, w * cos(t)].map((c, k) => k === 0 ? c + w * sin(t) : c); }, 16, 16);
part('head', '#e9d8a6'); ball([1.08, .52, 0], [.17, .15, .16], 20, 14);
for (const s of [-1, 1]) { part(s < 0 ? 'leftEye' : 'rightEye', '#bc6c25'); tube([[1.1, .62, s * .07], [1.26, .92, s * .15]], .022, 8, 6); ball([1.27, .95, s * .15], .05, 10, 8); }`;

/** 크레인의 탑. 관절이 없는 소품 모양이다. */
const CRANE = `part('tower', '#b5543a');
for (const x of [-.55, .55]) for (const z of [-.55, .55]) box([x, 5.2, z], [.22, 10.4, .22]);
for (let y = 1; y < 10.4; y += 1.15) { for (const k of [-.55, .55]) { box([0, y, k], [1.2, .12, .12]); box([k, y, 0], [.12, .12, 1.2]); } }
part('boom', '#b5543a'); box([-1.9, 10.55, 0], [9.4, .3, .5]); box([-1.9, 11.07, 0], [9.4, .14, .14]);
for (let x = -6; x <= 2.6; x += .95) box([x, 10.78, 0], [.1, .55, .1]);
part('cabin', '#e0ddd5'); box([.1, 9.8, .75], [1, 1.05, .5]);
part('weight', '#8b8f93'); box([2.4, 10, 0], [1.2, 1, 1.1]); box([0, .25, 0], [2.4, .5, 2.4]);`;

const A = '$';
/** 항구의 장면: 괴수 하나, 사람 둘, 크레인, 컨테이너. more 개의 상자를 더 놓고, 컷은 cuts 개까지 만든다. */
export async function harbour(more = 0, cuts = 8) {
  const w = await world('sqlite::memory:', [storyboard]);
  const ids: Record<string, string> = {};
  const answers: OperationOk[] = [];
  const send = async (steps: OperationStep[]) => { const r = ok(await w.apply(w.ai, await w.latest(), steps)); for (const [k, v] of Object.entries(r.ids)) ids[k.replace(A, '')] = v; answers.push(r); return r; };
  await send([
    { op: 'scene.set', input: { floor: false, background: '#dfe5e8' } },
    { op: 'model.add', as: '$monster', input: { name: 'Monster', code: MONSTER } },
    { op: 'model.add', as: '$crane', input: { name: 'Crane', code: CRANE } },
  ]);
  const boxes: Array<[string, number, number, number, string]> = [['Grey container', 12, 0.625, -3.5, '#8fa3ad'], ['Tan container', 12, 1.925, -3.5, '#b9a98a'], ['Brown container', 15.4, 0.625, -3.2, '#a6988f'], ['Green container', 13.2, 0.625, 4.4, '#9fb0a2'], ['Far tan container', -9, 0.625, -5, '#b9a98a'], ['Far grey container', -12.4, 0.625, -4.4, '#8fa3ad']];
  await send([
    { op: 'character.add', as: '$big', input: { name: 'Monster', source: { model: ids.monster }, scale: 3.1, position: [-2.6, -0.3, 0] } },
    { op: 'character.add', as: '$man', input: { name: 'Orange worker', position: [10.6, 0, 4.4], rotation: [0, -110, 0], color: '#d08a3c' } },
    { op: 'character.add', as: '$mate', input: { name: 'Blue worker', position: [11.6, 0, 5.1], rotation: [0, -120, 0], color: '#5b7fa6' } },
    { op: 'prop.add', as: '$sea', input: { shape: 'plane', name: 'Sea', size: [400, 400], position: [0, -2.2, 0], color: '#b7c1c6' } },
    { op: 'prop.add', as: '$pier', input: { shape: 'box', name: 'Pier', size: [40, 0.6, 15], position: [6, -0.3, 0], color: '#c9c6be' } },
    { op: 'prop.add', as: '$tower', input: { shape: 'model', model: ids.crane, name: 'Crane', position: [7.6, 0, 2.6] } },
    ...boxes.map(([name, x, y, z, color]) => ({ op: 'prop.add', input: { shape: 'box', name, size: [3.1, 1.25, 1.35], position: [x, y, z], color } })),
    ...Array.from({ length: more }, (_, i) => ({ op: 'prop.add', input: { shape: (['box', 'cylinder', 'sphere', 'cone'] as const)[i % 4], name: `Cargo ${i + 1}`, position: [-10 + (i % 12) * 2.2, 0.5, i % 2 ? 6.4 : -6.4] } })),
  ]);
  const reach = { neck: [0, 0, 8], head: [0, 0, 10], jaw: [0, 0, -30], leftShoulder: [0, -12, 62], leftElbow: [0, 0, 26], rightShoulder: [0, 0, 22], tail1: [0, 18, -8], tail2: [0, 25, 0], tail3: [0, 30, 12], leftHip: [0, 0, 14], rightHip: [0, 0, -12] };
  await send([
    { op: 'pose.add', as: '$calm', input: { character: ids.big, name: 'Walks in', joints: { tail1: [0, -10, 0], tail2: [0, -15, 0], leftHip: [0, 0, -10], rightHip: [0, 0, 12] } } },
    { op: 'pose.add', as: '$grab', input: { character: ids.big, name: 'Claw on the crane', joints: reach } },
    { op: 'pose.add', as: '$roar', input: { character: ids.big, name: 'Roars', from: '$grab', joints: { neck: [0, 0, 18], head: [0, 0, 24], jaw: [0, 0, -42] } } },
    { op: 'pose.add', as: '$look', input: { character: ids.man, name: 'Looks up and points', joints: { head: { bend: -30 }, neck: { bend: -12 }, rightUpperArm: { bend: 130, side: 10 }, rightLowerArm: { bend: 15 } } } },
    { op: 'pose.add', as: '$look2', input: { character: ids.mate, name: 'Steps back', joints: { head: { bend: -25 }, spine: { bend: -8 }, leftUpperLeg: { bend: 24 }, leftLowerLeg: { bend: 30 }, leftUpperArm: { bend: 35 }, rightUpperArm: { bend: 40 }, leftLowerArm: { bend: 60 }, rightLowerArm: { bend: 70 } } } },
    { op: 'clip.add', as: '$attack', input: { name: 'Reaches for the crane', length: 2, poses: [{ pose: '$calm', t: 0 }, { pose: '$grab', t: 1.2, ease: 'ease' }, { pose: '$roar', t: 2 }] } },
    { op: 'clip.add', as: '$run', input: { name: 'Both run', length: 1.5 } },
    { op: 'key.set', input: { clip: '$run', character: ids.man, t: 0, root: { position: [0, 0, 0], rotation: [0, 180, 0] }, joints: { leftUpperLeg: { bend: 45 }, leftLowerLeg: { bend: 30 }, rightUpperLeg: { bend: -20 }, rightLowerLeg: { bend: 60 }, leftUpperArm: { bend: -30 }, rightUpperArm: { bend: 45 }, leftLowerArm: { bend: 80 }, rightLowerArm: { bend: 80 }, spine: { bend: 10 } } } },
    { op: 'key.set', input: { clip: '$run', character: ids.man, t: 1.5, root: [0, 0, -5], joints: { leftUpperLeg: { bend: -20 }, leftLowerLeg: { bend: 60 }, rightUpperLeg: { bend: 45 }, rightLowerLeg: { bend: 30 }, leftUpperArm: { bend: 45 }, rightUpperArm: { bend: -30 } } } },
    { op: 'key.set', input: { clip: '$run', character: ids.mate, t: 0, root: { position: [0, 0, 0], rotation: [0, 180, 0] }, joints: { leftUpperLeg: { bend: -15 }, rightUpperLeg: { bend: 50 }, rightLowerLeg: { bend: 40 }, leftLowerLeg: { bend: 50 }, leftLowerArm: { bend: 85 }, rightLowerArm: { bend: 85 } } } },
    { op: 'key.set', input: { clip: '$run', character: ids.mate, t: 1.5, root: [0, 0, -4], joints: { leftUpperLeg: { bend: 45 }, rightUpperLeg: { bend: -15 } } } },
  ]);
  const a = ids.attack;
  const people = [ids.look, ids.look2];
  const list: Array<[string, string, number, object, unknown[]]> = [
    ['Harbour at dawn', 'The sea is calm. A huge back rises behind the pier.', 3, { from: [34, 9, 30], target: [3, 4, 0], fov: 34 }, [ids.calm]],
    ['Workers look up', 'Two dock workers look up from their work.', 1.5, { from: [8.8, 1.2, 6.6], target: [11, 1.55, 4.6], fov: 42 }, people],
    ['Claw on the crane', 'The monster reaches up and grabs the crane.', 2, { from: [14.5, 2.2, 15.5], target: [2.9, 5.9, 0.6], fov: 46 }, [{ clip: a }, ...people]],
    ['The roar', 'It roars toward the camera.', 1.5, { from: [8.6, 9.4, 5.6], target: [1.6, 9.3, 0], fov: 40 }, [ids.roar]],
    ['Under the arm', 'From the ground, the arm covers the sky.', 2, { from: [10.2, 1.5, 7.2], target: [3.6, 7.6, 2.2], fov: 62 }, [ids.grab, ...people]],
    ['From above', 'The whole pier, with the workers tiny below.', 2.5, { from: [10, 24, 14], target: [3.4, 2, 0], fov: 40 }, [ids.grab, ...people]],
    ['They run', 'Both workers run toward the camera.', 1.5, [{ t: 0, from: [16.5, 1.5, 7.2], target: [5, 4.4, 1.5], fov: 48 }, { t: 1.5, from: [17.5, 1.4, 7.6] }], [ids.run, ids.roar]],
    ['The pier shakes', 'Seen from behind the tail, the crane bends.', 2, { from: [-13, 3, 12], target: [1, 4.4, 0], fov: 44 }, [ids.grab]],
    ['Boxes fall', 'Boxes slide into the sea.', 1.5, { from: [20, 4, -10], target: [12, 1, -3], lens: 35 }, [ids.roar]],
    ['Eye', 'Very close on the head.', 1, { from: [5, 9.5, 3], target: [1.8, 9.2, 0], lens: 85 }, [ids.roar]],
    ['Tail', 'The tail sweeps the far containers.', 2, { from: [-16, 2, 6], target: [-9, 1.5, -3], lens: 28 }, [ids.calm]],
    ['Silence', 'The monster walks back into the sea.', 3, { from: [30, 6, 10], target: [0, 4, 0], lens: 50 }, [ids.calm]],
  ];
  await send(list.slice(0, cuts).map(([name, action, length, camera, play], i) => ({ op: 'shot.add', as: `$cut${i + 1}`, input: { name, action, length, camera, play } })));
  return { w, ids, answers, send };
}
export type Harbour = { w: World; ids: Record<string, string> };
