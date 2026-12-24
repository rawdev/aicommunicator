// 3D 스토리보드의 조작, 거절, 지울 때의 참조, 한 요청의 여러 조작, 설명(docs/ko/history/draft_plugin_3d.md 6절, 8절).
// 실제 코어 엔진과 격리 실행기(QuickJS)에 올려 돌린다. 읽기와 그림과 선택은 read.test.ts 가 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StateSnapshot } from '@aic/plugin-sdk';
import type { OperationStep } from '@aic/protocol';
import { DEFAULT_LIMITS, pluginSnapshot } from '../../../packages/core/src/index.ts';
import { WorkFiles } from '../../../packages/core/src/files/files.ts';
import { fail, ok, runner, world, type World } from '../../../tests/conformance/helpers.ts';
import { TD, type Vec3 } from './draw.js';
import { pluginDir, storyboard } from './load.ts';
import { inlineModel, shapeFileText } from './scenes.ts';
import { SELECTION } from './pick.ts';
import { SHAPE_LIMITS } from './shape.js';
import { LIMIT } from './values.ts';

type Any = Record<string, any>;
const send = async (w: World, steps: OperationStep[]) => w.apply(w.ai, await w.latest(), steps);
const view = async (w: World) => w.tx((t) => w.engine.history.view(t, w.ai.participant));
const snap = async (w: World): Promise<StateSnapshot> => pluginSnapshot(await view(w), 'p1');
const get = async (w: World, id: string) => (await view(w)).get(id)?.content as Any | undefined;
const ofType = async (w: World, type: string) => [...(await view(w)).values()].filter((r) => r.type === type).map((r) => ({ id: r.id, ...(r.content as Any) }) as Any);
const call = (method: string, args: unknown[]) => runner.call(storyboard, method as 'describe', args as []) as any;
const near = (a: readonly number[], b: readonly number[], eps = 0.01) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${JSON.stringify(a)} 와 ${JSON.stringify(b)} 가 다르다`));
/** 조작 하나를 하고 요약을 돌려준다. */
const one = async (w: World, op: string, input: Any, as?: string) => { const r = ok(await send(w, [{ op, input, ...(as ? { as } : {}) }])); return Object.assign(r, { text: r.summary, id: as ? r.ids[as] : '' }); };
/** 거절되고 아무것도 바뀌지 않았는지 본다. */
async function no(w: World, op: string, input: Any, want: RegExp, code = 'INVALID_INPUT') {
  const before = await w.latest();
  const f = fail(await send(w, [{ op, input }]), code);
  assert.match(f.summary, want, `${op} ${JSON.stringify(input)}`);
  assert.doesNotMatch(f.summary, /[\u2014\u00b7]|undefined|\[object/, f.summary);
  assert.equal(await w.latest(), before);
}

const fileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-storyboard-'));
after(() => fs.rmSync(fileDir, { recursive: true, force: true }));
let files = 0;
/** 바이트를 그 world 의 작업의 파일로 넣는다(AI 의 add_file, 화면의 addFile 과 같은 코어 경로). */
async function addFile(w: World, data: string | Uint8Array, name: string): Promise<string> {
  files += 1;
  const p = path.join(fileDir, `${files}.bin`);
  fs.writeFileSync(p, data);
  return (await new WorkFiles(w.engine, w.reads).add(w.ai, p, name)).file.id;
}
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isommp41'), Buffer.alloc(200, 7)]);

/** 사람 둘, 상자 셋(하나는 왼손에 든 것, 하나는 묶음 안), 모양 하나, 자세 둘, 클립 하나, 컷 다섯. describe 의 예가 쓰는 id 가 모두 있다. */
async function scene() {
  const w = await world('sqlite::memory:', [storyboard]);
  const r = ok(await send(w, [
    { op: 'character.add', as: '$a', input: { name: 'Ann' } },
    { op: 'character.add', as: '$b', input: { name: 'Bob', position: [1.5, 0, 0], rotation: [0, -90, 0] } },
    { op: 'prop.add', as: '$table', input: { shape: 'group', name: 'Table', position: [0, 0, 1] } },
    { op: 'prop.add', as: '$top', input: { shape: 'box', name: 'Top', parent: '$table', size: [1, 0.1, 0.6], position: [0, 0.8, 0] } },
    { op: 'prop.add', as: '$cup', input: { shape: 'cylinder', name: 'Cup', radius: 0.04, height: 0.1, attach: { character: '$a', joint: 'leftHand' }, position: [0, -0.1, 0.03] } },
    { op: 'model.add', as: '$lamp', input: { name: 'Lamp', code: 'part("pole", "#4a5157");\ntube([[0,0,0],[0,4,0],[0.6,4.4,0]], 0.06);\npart("light", "#ffe9a8");\nball([0.7,4.35,0], [0.22,0.1,0.14]);' } },
    { op: 'pose.add', as: '$p1', input: { character: '$a', name: 'Point', joints: { rightUpperArm: { bend: 95 } } } },
    { op: 'pose.add', as: '$p2', input: { character: '$a', name: 'Sit', joints: { leftUpperLeg: { bend: 90 }, leftLowerLeg: { bend: 90 } }, root: [0, -0.4, 0] } },
    { op: 'clip.add', as: '$k', input: { name: 'Sits down', poses: [{ pose: '$p1', t: 0 }, { pose: '$p2', t: 0.8, ease: 'ease' }, { pose: '$p1', t: 2 }] } },
    ...[1, 2, 3, 4, 5].map((n) => ({ op: 'shot.add', as: `$s${n}`, input: { name: `Cut ${n}`, length: 2, camera: { from: [3, 1.6, 4], target: [0, 1, 0] }, play: n === 1 ? ['$p1'] : n === 2 ? ['$k'] : [] } })),
  ]));
  assert.deepEqual(r.ids, { $a: 'c1', $b: 'c2', $table: 'pr1', $top: 'pr2', $cup: 'pr3', $lamp: 'm1', $p1: 'ps1', $p2: 'ps2', $k: 'k1', $s1: 's1', $s2: 's2', $s3: 's3', $s4: 's4', $s5: 's5' });
  return w;
}

test('설명서와 샘플: 설명서의 조작과 한도는 실제와 같고, 샘플은 작고 이 컴퓨터의 흔적이 없다', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const manual = fs.readFileSync(path.join(pluginDir, manifest.manual), 'utf8');
  const ops = call('describe', []).operations.map((o: Any) => o.op).sort();
  assert.deepEqual([...new Set([...manual.matchAll(/`([a-z]+\.[a-z]+)`/g)].map((m) => m[1]))].sort(), ops);
  const row = (name: string) => [...new RegExp(`^\\| ${name} \\| (.*) \\|$`, 'm').exec(manual)![1].replaceAll(',', '').matchAll(/\d+/g)].map((m) => Number(m[0]));
  for (const [name, want] of [['Cuts', [LIMIT.shot, LIMIT.cameraKeys]], ['Characters', [LIMIT.character]], ['Props', [LIMIT.prop]], ['Poses', [LIMIT.pose]], ['Clips', [LIMIT.clip]], ['Keys', [LIMIT.keys, LIMIT.allKeys]], ['Length of a cut or clip', [LIMIT.time]], ['Distance from the middle', [LIMIT.far]], ['Models', [LIMIT.model]], ['One form', [SHAPE_LIMITS.code, SHAPE_LIMITS.triangles, SHAPE_LIMITS.bytes, SHAPE_LIMITS.parts, SHAPE_LIMITS.joints]], ['All forms together', [LIMIT.meshes, 60000]], ['Exported files in the list', [LIMIT.output]]] as Array<[string, number[]]>) assert.deepEqual(row(name), want, name);
  assert.deepEqual(manifest.samples.map((x: Any) => x.id), ['delivery-robot']);
  const sample = fs.readFileSync(path.join(pluginDir, manifest.samples[0].file), 'utf8');
  assert.ok(sample.length <= 200000, `${sample.length}`);
  assert.doesNotMatch(sample, /[A-Z]:\\\\|\/Users\/|127\.0\.0\.1|localhost|[가-힣]/);
});

test('manifest 와 describe: 이름, 버전, 제목, 쉬운 영어, 공식 플러그인이 아니라는 말', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  const d = call('describe', []);
  assert.equal(manifest.id, 'rawdev.threejs-storyboard');
  assert.deepEqual([d.id, d.version, d.title], [manifest.id, manifest.version, manifest.title]);
  assert.equal(manifest.title, 'three.js storyboard');
  assert.equal(SELECTION, `${manifest.id}/selection-1`);
  const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
  const manual = fs.readFileSync(path.join(pluginDir, manifest.manual), 'utf8');
  for (const prose of [JSON.stringify(d), JSON.stringify(manifest), readme, manual]) {
    assert.doesNotMatch(prose, /[\u2014\u2013\u00b7]/, '줄표와 가운뎃점을 쓰지 않는다');
    assert.doesNotMatch(prose, /[가-힣]/, '사용자에게 보이는 글은 영어다');
  }
  for (const prose of [d.aiGuide, manifest.about, readme, manual]) assert.match(prose, /personal plugin by rawdev/);
  assert.ok(manifest.about.endsWith('Uses Three.js (MIT License).'));
  assert.match(readme, /Three\.js 0\.\d+\.\d+, https:\/\/threejs\.org, .*MIT License/);
  // 조작마다 설명과 예가 있고, 실제로 받는 조작과 같다
  const unknown = call('plan', [{ records: {}, order: {} }, { op: 'nope', input: {} }, { tempNames: [], stepIndex: 0 }]).summary as string;
  assert.deepEqual(unknown.replace(/^.*Operations: /, '').replace(/\.$/, '').split(', ').sort(), d.operations.map((o: Any) => o.op).sort());
  for (const o of d.operations) { assert.equal(o.example.op, o.op); for (const k of Object.keys(o.example.input)) assert.ok(k in o.input, `${o.op} 의 예가 설명에 없는 칸 ${k} 을 쓴다`); }
});

test('빈 작업: 카메라, 빛, 장면이 하나씩 있고 컷은 없다', async () => {
  const w = await world('sqlite::memory:', [storyboard]);
  assert.deepEqual((await ofType(w, 'camera')).map(({ id, ...c }) => [id, c]), [['cam1', TD.DEFAULT_CAMERA]]);
  assert.equal((await ofType(w, 'light')).length, 1);
  assert.deepEqual((await ofType(w, 'scene'))[0].shots, []);
  assert.match((await w.reads.readConcept(w.ai, null)).text, /No cuts yet\. Start with shot\.add/);
});

test('describe 의 조작 예가 모두 그대로 되고, 같은 요청은 같은 결과다', async () => {
  const w = await scene();
  // file-1 은 램프의 모양 파일이다(model.add 가 만든다). 예가 쓰는 file-3 이 MP4 가 되게 둘을 더 넣는다
  assert.equal((await get(w, 'm1'))!.file, 'file-1');
  for (const [data, name] of [['one', 'a.txt'], [MP4, 'first.mp4'], [Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]), 'source.glb']] as const) await addFile(w, data, name);
  // model.store 의 예는 옛 모양(점이 record 안에 있음)을 옮긴다
  await inlineModel(w, 'm1');
  ok(await send(w, [{ op: 'output.add', input: { file: 'file-3', format: 'mp4' } }]));
  // key.remove 의 예는 0.8초에 있는 머리의 키를 뺀다
  const s = await (async () => {
    ok(await send(w, [{ op: 'key.set', input: { clip: 'k1', character: 'c1', t: 0.8, joints: { head: { bend: 10 } } } }]));
    return pluginSnapshot(await view(w), 'p1', { 'file-3': { id: 'file-3', fileName: 'first.mp4', kind: 'binary', mediaType: 'video/mp4', bytes: 1, large: false }, 'file-4': { id: 'file-4', fileName: 'source.glb', kind: 'other', mediaType: 'application/octet-stream', bytes: 12, large: false } });
  })();
  for (const { example } of call('describe', []).operations) {
    const ctx = { tempNames: example.as ? [example.as] : [], stepIndex: 0 };
    const out = call('plan', [s, example, ctx]);
    assert.equal(out.error, undefined, `${example.op}: ${out.summary}`);
    assert.ok(out.changes.length > 0 && out.summary, example.op);
    assert.deepEqual(call('plan', [s, example, ctx]), out);
  }
  // 엔진을 지나서도 된다(검사와 참조까지). 하나씩 따로 된 작업이 아니므로 지우는 것은 뒤에 한다
  const ops = call('describe', []).operations.map((o: Any) => o.example) as Any[];
  for (const e of ops.filter((x) => !/remove$/.test(x.op))) {
    // 앞의 model.set 이 m1 을 이미 파일로 옮겼다
    if (e.op === 'model.store') await inlineModel(w, 'm1');
    ok(await send(w, [e as OperationStep]));
  }
});

test('character: 마네킹과 모양, 비율과 크기, 바꾸기, 거절', async () => {
  const w = await scene();
  const r = await one(w, 'character.add', { name: 'Kid', proportions: { height: 1.1, build: 0.9 }, color: '#ABC', position: [0, 0, -1] }, '$kid');
  const kid = (await get(w, r.id))!;
  assert.deepEqual([kid.proportions.height, kid.proportions.build, kid.proportions.shoulders, kid.color, kid.source], [1.1, 0.9, 1, '#aabbcc', 'mannequin']);
  await one(w, 'character.set', { id: r.id, proportions: { build: 1.2 } });
  assert.deepEqual([(await get(w, r.id))!.proportions.height, (await get(w, r.id))!.proportions.build], [1.1, 1.2], '적은 칸만 바뀐다');
  const m = await one(w, 'model.add', { name: 'Arm', code: 'joint("base", null, [0,0,0]); joint("leftHand", "base", [0,1,0]); part("a", "#112233", ["base","leftHand"]); box([0,0.5,0], [0.2,1,0.2]);' }, '$m');
  // 마네킹을 모양으로 바꾸면 없는 관절의 값은 빠지고, 있는 관절에 붙은 컵은 그대로다
  const s = await one(w, 'character.set', { id: 'c1', source: { model: m.id } });
  assert.match(s.text, /not in the new shape, so their values were removed: rightUpperArm \(ps1, k1\)/);
  assert.deepEqual([(await get(w, 'ps1'))!.joints, (await get(w, 'c1'))!.proportions, (await get(w, 'pr3'))!.attach], [{}, null, { character: 'c1', joint: 'leftHand' }]);
  assert.doesNotMatch(s.text, /motion and what it holds stay/);
  // 쓰는 관절이 모두 있는 모양이면 자세와 움직임이 그대로라고 알린다
  const other = await one(w, 'model.add', { name: 'Arm 2', code: 'joint("base", null, [0,0,0]); joint("leftHand", "base", [0,2,0]); part("a", "#112233", ["base","leftHand"]); box([0,1,0], [0.2,2,0.2]);' }, '$m2');
  assert.match((await one(w, 'character.set', { id: 'c1', source: { model: other.id } })).text, /Its poses, motion and what it holds stay/);
  assert.doesNotMatch((await one(w, 'character.set', { id: 'c1', name: 'Arms' })).text, /motion and what it holds stay/);
  await no(w, 'character.add', { source: { model: 'm1' } }, /m1 has no joints.*prop\.add/);
  await no(w, 'character.add', { source: 'robot' }, /source is "mannequin" or/);
  await no(w, 'character.add', { scale: 2 }, /proportions\.height instead of scale/);
  await no(w, 'character.set', { id: 'c1', proportions: { height: 2 } }, /use scale/);
  await no(w, 'character.add', { proportions: { height: 900 } }, /height \(meters\) is from 0\.1 to 100/);
  await no(w, 'character.add', { pos: [0, 0, 0] }, /does not know: pos\. Fields it takes: name/);
  await no(w, 'character.add', { position: [0, 0] }, /a point \[x, y, z\] in meters/);
  await no(w, 'character.add', { color: 'red' }, /a color like "#8d969e"/);
  await no(w, 'character.set', { id: 'c1' }, /at least one field/);
  await no(w, 'character.set', { id: 'pr1', name: 'x' }, /pr1 given in id is/);
  await no(w, 'character.set', { id: 'c9', name: 'x' }, /Cannot find c9/, 'TARGET_NOT_FOUND');
});

test('pose: 만들기, 다른 자세에서 시작하기, 고치기, 쉬는 자세로 되돌리기, 이상한 자세를 알리기, 거절', async () => {
  const w = await scene();
  const r = await one(w, 'pose.add', { character: 'c1', name: 'Wave', from: 'ps1', joints: { head: { twist: 20 }, leftUpperArm: [0, 0, 90] }, root: { position: [0, 0.1, 0], rotation: [0, 45, 0] } }, '$p');
  let p = (await get(w, r.id))!;
  assert.deepEqual(Object.keys(p.joints).sort(), ['head', 'hips', 'leftUpperArm', 'rightUpperArm']);
  assert.deepEqual([p.root, p.joints.leftUpperArm, p.joints.hips], [[0, 0.1, 0], [0, 0, 90], [0, 45, 0]]);
  const s = await one(w, 'pose.set', { id: r.id, joints: { head: null, leftLowerArm: { bend: 30 } } });
  p = (await get(w, r.id))!;
  assert.deepEqual(Object.keys(p.joints).sort(), ['hips', 'leftLowerArm', 'leftUpperArm', 'rightUpperArm']);
  assert.match(s.text, /leftLowerArm bend 30.*c1 leftHand -?\d/);
  // 요약의 손 위치는 계산한 값과 같다
  const scene2 = await w.reads.readConcept(w.ai, null);
  const ix = TD.index(scene2.body as never);
  const at = TD.jointPos(ix, TD.worldAt(ix, { pose: r.id }), 'c1', 'leftHand')!;
  near(/c1 leftHand (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(s.text)!.slice(1).map(Number), at);
  // 클립의 순간에서 시작한 자세
  const from = await one(w, 'pose.add', { character: 'c1', from: { clip: 'k1', t: 0.8 } }, '$q');
  assert.deepEqual([(await get(w, from.id))!.root, (await get(w, from.id))!.joints], [(await get(w, 'ps2'))!.root, (await get(w, 'ps2'))!.joints]);
  assert.match((await one(w, 'pose.add', { character: 'c1', joints: { leftLowerArm: { bend: -60 } } })).text, /Check: .*leftLowerArm bend -60/, '팔꿈치가 거꾸로면 알린다');
  assert.match((await one(w, 'pose.add', { character: 'c1', root: [0, -0.3, 0] })).text, /below the floor/);
  await no(w, 'pose.add', { character: 'c1', joints: { leftArm: { bend: 10 } } }, /no joint "leftArm"\. Its joints: hips, spine/);
  await no(w, 'pose.add', { character: 'c1', joints: { head: { turn: 10 } } }, /does not know: turn/);
  for (const bad of ['up', 20]) await no(w, 'pose.add', { character: 'c1', joints: { head: bad } }, /^joints\.head is three angles \[x, y, z\] in degrees, or \{ bend, side, twist \} for human joint names\. Got: /);
  await no(w, 'pose.add', { character: 'c1', from: { clip: 'k1', t: 9 } }, /t of from is 0 to 2/);
  await no(w, 'pose.set', { id: 'ps1', joints: { hips: [0, 0, 'a'] } }, /z of joints\.hips.*number/);
});

test('pose.reach: 점, 소품, 다른 사람의 손에 닿고, 너무 멀면 모자란 거리를 알린다', async () => {
  const w = await scene();
  const t = await one(w, 'pose.reach', { pose: 'ps1', end: 'rightHand', target: [-0.2, 1.2, 0.35] });
  assert.match(t.text, /rightHand of c1 is now at -0\.2,1\.2,0\.35 in pose ps1: rightUpperArm bend/);
  const read = async () => { const ix = TD.index((await w.reads.readConcept(w.ai, null)).body as never); return (when: Parameters<typeof TD.worldAt>[1], who: string, joint: string) => TD.jointPos(ix, TD.worldAt(ix, when), who, joint)!; };
  near((await read())({ pose: 'ps1' }, 'c1', 'rightHand'), [-0.2, 1.2, 0.35]);
  // 소품의 겉면에는 손 길이만큼 앞에서 멈춘다
  const box = await one(w, 'prop.add', { shape: 'box', name: 'Button', size: [0.2, 0.2, 0.2], position: [-0.2, 1.2, 0.6] }, '$b');
  assert.match((await one(w, 'pose.reach', { pose: 'ps1', end: 'rightHand', target: { prop: box.id } })).text, new RegExp(`with the hand on ${box.id} "Button"`));
  const hand = (await read())({ pose: 'ps1' }, 'c1', 'rightHand');
  const gap = TD.len(TD.sub(hand, TD.mPoint([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [-0.2, 1.2, 0.5])));
  assert.ok(gap > 0.05 && gap < 0.2, `손목은 상자에서 손 길이만큼 떨어진다: ${gap}`);
  // 거의 닿았으면(1cm 안) 모자란다고 하지 않는다
  const ix = TD.index((await w.reads.readConcept(w.ai, null)).body as never);
  const pose = TD.worldAt(ix, { pose: 'ps1' });
  const [a, b, c] = ['leftUpperArm', 'leftLowerArm', 'leftHand'].map((j) => TD.jointPos(ix, pose, 'c1', j)!);
  const long = TD.len(TD.sub(b, a)) + TD.len(TD.sub(c, b));
  const straight = await one(w, 'pose.reach', { pose: 'ps1', end: 'leftHand', target: [a[0], a[1], a[2] + long + 0.005] });
  assert.match(straight.text, /leftHand of c1 is now at .* It is stretched out straight to get there\./);
  assert.doesNotMatch(straight.text, /too far/);
  // 클립에서는 그때의 키가 된다
  const k = await one(w, 'pose.reach', { clip: 'k1', t: 0.4, end: 'leftHand', target: { character: 'c2', joint: 'rightHand' } });
  assert.match(k.text, /too far: leftHand is stretched toward it and misses by/);
  const keys = (await ofType(w, 'track')).filter((x) => x.target.joint === 'leftUpperArm');
  assert.deepEqual(keys.map((x) => x.keys.map((y: number[]) => y[0])), [[0.4]]);
  await no(w, 'pose.reach', { pose: 'ps1', end: 'head', target: [0, 1, 0] }, /leftHand, rightHand, leftFoot or rightFoot/);
  await no(w, 'pose.reach', { end: 'leftHand', target: [0, 1, 0] }, /needs pose .*or clip, t and character/);
  await no(w, 'pose.reach', { pose: 'ps1', clip: 'k1', end: 'leftHand', target: [0, 1, 0] }, /needs pose/);
  await no(w, 'pose.reach', { pose: 'ps1', end: 'leftHand', target: { prop: 'pr1' } }, /pr1 is a group/);
  await no(w, 'pose.reach', { pose: 'ps1', end: 'leftHand', target: 'pr2' }, /target is a point/);
  await no(w, 'pose.reach', { clip: 'k1', end: 'leftHand', target: [0, 1, 0] }, /needs t/);
});

test('clip 과 key: 자세에서 만들기, 키 넣기와 고치기, 옮기기, 빼기, 짧게 하기, 거절', async () => {
  const w = await scene();
  const track = async (joint: string, channel = 'rotation') => (await ofType(w, 'track')).find((x) => x.clip === 'k1' && x.target.joint === joint && x.channel === channel);
  assert.deepEqual((await track('leftUpperLeg'))!.keys, [[0, 0, 0, 0], [0.8, -90, 0, 0, 'ease'], [2, 0, 0, 0]]);
  assert.deepEqual((await track('hips', 'position'))!.keys.map((k: number[]) => k.slice(0, 4)), [[0, 0, 0, 0], [0.8, 0, -0.4, 0], [2, 0, 0, 0]]);
  // 있는 시각의 키를 고치면 이음은 그대로고, 새 시각은 사이에 들어간다
  await one(w, 'key.set', { clip: 'k1', character: 'c1', t: 0.8, joints: { leftUpperLeg: { bend: 70 } } });
  assert.deepEqual((await track('leftUpperLeg'))!.keys[1], [0.8, -70, 0, 0, 'ease']);
  const k = await one(w, 'key.set', { clip: 'k1', character: 'c1', t: 1, joints: { leftUpperLeg: [-30, 0, 0], head: { twist: 30 } }, props: { pr2: { position: [0, 1, 0], rotation: [0, 20, 0] } }, ease: 'step' });
  assert.match(k.text, /Set keys at 1 s in k1 "Sits down"/);
  assert.match(k.text, /Note: c1 head, pr2 position, pr2 have only this key in k1 so far/);
  // 처음(0초)의 키는 시작하는 값이라 알리지 않는다
  assert.doesNotMatch((await one(w, 'key.set', { clip: 'k1', t: 0, props: { pr1: { position: [0, 0, 1] } } })).text, /only this key/);
  await one(w, 'key.remove', { clip: 'k1', t: 0, props: ['pr1'] });
  assert.deepEqual((await track('leftUpperLeg'))!.keys.map((x: number[]) => x[0]), [0, 0.8, 1, 2]);
  // 반 바퀴 넘게 도는 키는 가까운 쪽으로 돈다고 알린다
  assert.match((await one(w, 'key.set', { clip: 'k1', character: 'c1', t: 2, joints: { head: [0, 270, 0] } })).text, /takes the short way/);
  await one(w, 'key.move', { clip: 'k1', t: 1, to: 1.2, character: 'c1', joints: ['leftUpperLeg'] });
  assert.deepEqual((await track('leftUpperLeg'))!.keys.map((x: number[]) => x[0]), [0, 0.8, 1.2, 2]);
  assert.deepEqual((await track('head'))!.keys.map((x: number[]) => x[0]), [1, 2]);
  await no(w, 'key.move', { clip: 'k1', t: 0, to: 0.8 }, /already has a key at 0\.8/);
  await no(w, 'key.move', { clip: 'k1', t: 0.3, to: 0.5 }, /no such key at 0\.3 in k1\. Keys are at 0, 0\.8, 1, 1\.2, 2/, 'TARGET_NOT_FOUND');
  // 짧게 하면 새 끝에 그때의 값을 둔다. 남은 키까지의 움직임과 끝의 모습이 같다
  const before = TD.index((await w.reads.readConcept(w.ai, null)).body as never);
  assert.match((await one(w, 'clip.set', { id: 'k1', length: 1.5 })).text, /keys? after the new end were removed/);
  const now = TD.index((await w.reads.readConcept(w.ai, null)).body as never);
  for (const t of [0, 0.5, 0.8, 1.5]) near(TD.jointPos(now, TD.worldAt(now, { clip: 'k1', t }), 'c1', 'leftFoot')!, TD.jointPos(before, TD.worldAt(before, { clip: 'k1', t }), 'c1', 'leftFoot')!, 0.001);
  // 마지막 키를 빼면 트랙도 없어진다
  await one(w, 'key.remove', { clip: 'k1', t: 1, props: ['pr2'] });
  assert.equal((await ofType(w, 'track')).filter((x) => x.target.prop).length, 0);
  await no(w, 'key.set', { clip: 'k1', t: 1 }, /needs something to key/);
  await no(w, 'key.set', { clip: 'k1', t: 5, character: 'c1', joints: { head: [0, 0, 0] } }, /after the end of k1 \(1\.5 s\)\. Make the clip longer first/);
  await no(w, 'key.set', { clip: 'k1', t: 1, character: 'c1', joints: { head: [0, 0, 0] }, ease: 'bounce' }, /linear, ease, step/);
  await no(w, 'key.set', { clip: 'k1', t: 1, joints: { head: [0, 0, 0] } }, /character needs the id/);
  await no(w, 'clip.add', { poses: [{ pose: 'ps1', t: 0 }, { pose: 'ps2', t: 0 }] }, /Two poses of c1 are at 0 s/);
  await no(w, 'clip.add', { length: 1, poses: [{ pose: 'ps1', t: 3 }] }, /after the end of the clip/);
});

test('model: 코드의 몇 곳 바꾸기, 쓰는 관절을 없애는 코드의 거절, 쓰이는 모양은 지우지 못한다', async () => {
  const w = await scene();
  const code = 'joint("base", null, [0,0,0]); joint("hand", "base", [0,1,0]);\npart("arm", "#112233", ["base","hand"]); box([0,0.5,0], [0.2,1,0.2]);\npart("tip", "#445566", "hand"); ball([0,1.1,0], 0.15);';
  const r = ok(await send(w, [{ op: 'model.add', as: '$m', input: { name: 'Arm', code } }, { op: 'character.add', as: '$c', input: { source: { model: '$m' } } }, { op: 'pose.add', as: '$p', input: { character: '$c', joints: { hand: [0, 0, 20] } } }]));
  const id = r.ids.$m;
  const s = await one(w, 'model.set', { id, replace: [{ from: '0.15)', to: '0.2)' }] });
  assert.match(s.text, /Parts that are new or different: tip\. Now 2 parts \(arm, tip\)/);
  assert.equal((await get(w, id))!.code, code.replace('0.15)', '0.2)'));
  await no(w, 'model.set', { id, replace: [{ from: 'cylinder', to: 'x' }] }, /not in the code\. Read the code with read_content/);
  await no(w, 'model.set', { id, replace: [{ from: 'base', to: 'x' }] }, /more than once/);
  await no(w, 'model.set', { id, code: code.replaceAll('"hand"', '"fist"') }, /no longer these joints, but they are used: \S+ hand \(ps\d\)/);
  await no(w, 'model.set', { id, code: 'part("a","#112233"); box([0,0,0],1)' }, /no joints, but c\d uses/);
  await no(w, 'model.set', { id, code, replace: [] }, /not both/);
  await no(w, 'model.set', { id, code: 'part("a","#112233");\nbox([0,0,0],' }, /error at line 2.*Nothing was changed/s);
  await no(w, 'model.add', { code: 'part("a","#112233"); box([0,0,0],1)', name: 'two\nlines' }, /one line of text/);
  await no(w, 'model.remove', { id }, /is used by c\d/, 'INVALID_STATE');
  await one(w, 'model.set', { id, name: 'Other arm' });
  assert.equal((await get(w, id))!.name, 'Other arm');
  await one(w, 'character.remove', { id: r.ids.$c });
  await one(w, 'model.remove', { id });
});

test('prop: 도형마다 받는 크기, 묶음과 관절에 넣고 떼도 자리를 지킨다, 거절', async () => {
  const w = await scene();
  const at = async (id: string, when: Parameters<typeof TD.worldAt>[1] = null) => { const ix = TD.index((await w.reads.readConcept(w.ai, null)).body as never); return TD.mPos(TD.worldAt(ix, when).props.get(id)!); };
  assert.deepEqual((await get(w, (await one(w, 'prop.add', { shape: 'sphere', radius: 0.3 }, '$s')).id))!.position, [0, 0.3, 0], '위치를 적지 않으면 바닥에 놓는다');
  const was = await at('pr2');
  await one(w, 'prop.set', { id: 'pr2', parent: null });
  near(await at('pr2'), was);
  assert.equal((await get(w, 'pr2'))!.parent, null);
  // 손에 든 것은 자세를 따라 움직이고, 떼면 쉬는 자세에서 있던 자리에 남는다
  const held = await at('pr3');
  assert.ok(TD.len(TD.sub(await at('pr3', { clip: 'k1', t: 0.8 }), held)) > 0.3);
  await one(w, 'prop.set', { id: 'pr3', attach: null });
  near(await at('pr3'), held);
  const n = await one(w, 'prop.set', { id: 'pr3', attach: { character: 'c2', joint: 'rightHand' } });
  assert.match(n.text, /on c2 rightHand/);
  assert.deepEqual([(await get(w, 'pr3'))!.position, (await get(w, 'pr3'))!.parent], [[0, 0, 0], null]);
  // 도형을 바꾸면 그 도형의 크기만 남는다
  await one(w, 'prop.set', { id: 'pr3', shape: 'model', model: 'm1' });
  assert.deepEqual(Object.keys((await get(w, 'pr3'))!).filter((k) => ['size', 'radius', 'height', 'model'].includes(k)), ['model']);
  assert.match((await one(w, 'prop.add', { shape: 'box', position: [0, 0, 5] })).text, /Check: it goes 0\.5 below the floor/);
  await no(w, 'prop.add', { shape: 'ball' }, /shape is one of box, sphere, cylinder, cone, plane, model, group/);
  await no(w, 'prop.add', { shape: 'box', radius: 1 }, /A box has no radius\. It takes size/);
  await no(w, 'prop.add', { shape: 'box', size: [1, 1] }, /size of a box is \[x, y, z\] in meters/);
  await no(w, 'prop.add', { shape: 'box', size: [1, 0, 1] }, /more than 0/);
  await no(w, 'prop.add', { shape: 'model' }, /model needs the id/);
  await no(w, 'prop.add', { shape: 'box', scale: 0 }, /cannot be 0/);
  await no(w, 'prop.add', { shape: 'box', attach: { character: 'c1', joint: 'tail' } }, /no joint "tail"/);
  await no(w, 'prop.add', { shape: 'box', parent: 'pr1', attach: { character: 'c1', joint: 'head' } }, /not both/);
  await one(w, 'prop.set', { id: 'pr2', parent: 'pr1' });
  await no(w, 'prop.set', { id: 'pr1', parent: 'pr2' }, /pr2 is inside pr1/);
  await no(w, 'prop.set', { id: 'pr1', parent: 'pr1' }, /inside/);
});

test('shot: 글만 있는 컷, 길이와 카메라, 순서, 짧게 하기, 한 캐릭터를 둘이 움직이는 컷의 거절', async () => {
  const w = await scene();
  const order = async () => (await ofType(w, 'scene'))[0].shots as string[];
  const t = await one(w, 'shot.add', { name: 'Words only', action: 'They talk.\nThen leave.', after: 's1' }, '$n');
  assert.equal(t.text, 'Added cut 2 "Words only", 2 s.');
  assert.deepEqual(await order(), ['s1', t.id, 's2', 's3', 's4', 's5']);
  assert.match((await one(w, 'shot.add', { play: ['k1'], after: null })).text, /Added cut 1 .*2 s \(the length of its clip\)\. In the picture \(percent\): c1 x \d+\.\.\d+/);
  await one(w, 'shot.remove', { id: (await order())[0] });
  // 카메라 하나를 고치면 나머지 값은 그대로다
  const c0 = (await get(w, 's3'))!.camera[0];
  await one(w, 'shot.set', { id: 's3', camera: { lens: 50 } });
  assert.deepEqual((await get(w, 's3'))!.camera, [{ ...c0, fov: TD.rnd(TD.fovOfLens(50), 2) }]);
  await one(w, 'shot.set', { id: 's3', camera: { t: 2, from: [1, 1.6, 2] } });
  assert.equal((await get(w, 's3'))!.camera.length, 2);
  await no(w, 'shot.set', { id: 's3', camera: { lens: 35 } }, /has 2 keys \(at 0, 2\)\. Give t/);
  const s = await one(w, 'shot.set', { id: 's3', length: 1 });
  assert.match(s.text, /Camera keys after the new end were replaced/);
  assert.deepEqual((await get(w, 's3'))!.camera.map((k: Any) => k.t), [0, 1]);
  await one(w, 'shot.set', { id: 's3', camera: null });
  assert.deepEqual((await get(w, 's3'))!.camera, []);
  await one(w, 'shot.order', { ids: ['s5', 's4'], after: null });
  assert.deepEqual(await order(), ['s5', 's4', 's1', t.id, 's2', 's3']);
  await no(w, 'shot.order', { ids: ['s1'] }, /needs every cut, or give after.*Missing: s5/);
  await no(w, 'shot.set', { id: 's1', play: ['ps1', 'k1'] }, /Both ps1 and k1 in play move c1/);
  await no(w, 'shot.set', { id: 's1', camera: { from: [0, 1, 0], yaw: 10 } }, /not both/);
  await no(w, 'shot.set', { id: 's1', camera: { from: [0, 1, 0], target: [0, 1, 0] } }, /same point/);
  await no(w, 'shot.set', { id: 's1', camera: [{ t: 0 }, { t: 9 }] }, /after the end of the cut/);
  await no(w, 'shot.add', { length: 0 }, /at least 0\.01/);
  await no(w, 'shot.add', { hide: ['s1'] }, /hide\[0\] is/);
  await no(w, 'shot.add', { name: '$x' }, /temporary name/);
  // 빈 그림이면 알린다
  assert.match((await one(w, 'shot.set', { id: 's1', camera: { from: [0, 1.6, 4], target: [0, 1.6, 90] } })).text, /In the picture \(percent\): NOTHING/);
  // 클립의 움직임이 나중에 다른 자세와 겹치게 되는 것도 막는다
  ok(await send(w, [{ op: 'pose.add', as: '$b', input: { character: 'c2' } }, { op: 'shot.set', input: { id: 's2', play: ['k1', '$b'] } }]));
  assert.match(fail(await send(w, [{ op: 'key.set', input: { clip: 'k1', character: 'c2', t: 0, joints: { head: [0, 10, 0] } } }]), 'INVALID_STATE').summary, /In cut s2 both \S+ and \S+ move c2/);
});

test('camera, light, scene, output: 바꾸기와 거절', async () => {
  const w = await scene();
  await one(w, 'camera.set', { from: [6, 3, 8], target: [0, 1, 0], lens: 35, projection: 'orthographic' });
  const [cam] = await ofType(w, 'camera');
  near(TD.eyeOf(cam as never), [6, 3, 8]);
  assert.equal(cam.projection, 'orthographic');
  await one(w, 'camera.set', { yaw: 90 });
  assert.deepEqual([(await ofType(w, 'camera'))[0].yaw, (await ofType(w, 'camera'))[0].distance], [90, cam.distance]);
  await one(w, 'light.set', { yaw: 400, ambient: 0.2 });
  assert.equal((await ofType(w, 'light'))[0].yaw, 40);
  await one(w, 'scene.set', { background: '#26313B', active: { shot: 's2', t: 0.5 } });
  assert.deepEqual([(await ofType(w, 'scene'))[0].background, (await ofType(w, 'scene'))[0].active], ['#26313b', { shot: 's2', t: 0.5 }]);
  await no(w, 'camera.set', { lens: 35, fov: 30 }, /not both/);
  await no(w, 'camera.set', { roll: 10 }, /does not know: roll/);
  await no(w, 'light.set', {}, /at least one/);
  await no(w, 'light.set', { ambient: 3 }, /from 0 to 1/);
  await no(w, 'scene.set', { floor: 'yes' }, /true or false/);
  await no(w, 'scene.set', { active: { shot: 's9' } }, /Cannot find s9/, 'TARGET_NOT_FOUND');
  await no(w, 'output.add', { file: 'first.mp4' }, /such as file-3/);
  await no(w, 'output.add', { file: 'file-9' }, /no file file-9 in this work/, 'TARGET_NOT_FOUND');
  const f = await addFile(w, MP4, 'first cut.mp4');
  const txt = await addFile(w, 'hello', 'notes.txt');
  await no(w, 'output.add', { file: txt, format: 'mp4' }, /is not a mp4 file/);
  const o = await one(w, 'output.add', { file: f, of: { shots: ['s1', 's2'] } }, '$o');
  assert.deepEqual(await get(w, o.id), { name: 'first cut', file: f, format: 'mp4', of: { shots: ['s1', 's2'] } });
  assert.match((await w.reads.readConcept(w.ai, null)).text, new RegExp(`${o.id}[^\\n]*first cut[^\\n]*${f}`));
  // 파일에 담은 컷을 지워도 결과물은 남는다
  await one(w, 'shot.remove', { id: 's1' });
  assert.ok(await get(w, o.id));
  await one(w, 'output.remove', { id: o.id });
});

test('지울 때: 자세, 움직임, 손에 든 것, 컷의 자리를 함께 정리하고 없는 것을 가리키는 값이 남지 않는다', async () => {
  const w = await scene();
  ok(await send(w, [
    { op: 'scene.set', input: { active: { clip: 'k1', t: 1 } } },
    { op: 'shot.set', input: { id: 's4', hide: ['c1', 'pr3', 'pr2'] } },
    { op: 'clip.add', as: '$both', input: { name: 'Both', length: 1 } },
    { op: 'key.set', input: { clip: '$both', t: 0, character: 'c1', joints: { head: [0, 10, 0] }, props: { pr2: { rotation: [0, 5, 0] } } } },
    { op: 'key.set', input: { clip: '$both', t: 0, character: 'c2', joints: { head: [0, 10, 0] } } },
  ]));
  const before = await w.latest();
  const held = TD.mPos(TD.worldAt(TD.index((await w.reads.readConcept(w.ai, null)).body as never), null).props.get('pr3')!);
  const r = await one(w, 'character.remove', { id: 'c1' });
  assert.match(r.text, /Removed c1 "Ann"\. Also removed its poses ps1, ps2; removed the clips that moved only it k1; removed its keys from k2; cuts s1, s2 no longer play them; pr3 stayed where/);
  const all = await view(w);
  assert.deepEqual(['c1', 'ps1', 'ps2', 'k1'].filter((id) => all.has(id)), []);
  assert.equal((await ofType(w, 'clip')).length, 1, '다른 것도 움직이는 클립은 남는다');
  assert.deepEqual((await ofType(w, 'track')).map((t) => t.target.character ?? t.target.prop).sort(), ['c2', 'pr2']);
  assert.deepEqual([(await get(w, 's1'))!.play, (await get(w, 's2'))!.play, (await get(w, 's4'))!.hide, (await ofType(w, 'scene'))[0].active], [[], [], ['pr3', 'pr2'], null]);
  assert.equal((await get(w, 'pr3'))!.attach, null);
  near((await get(w, 'pr3'))!.position as Vec3, held);
  // 되돌리면 모두 돌아온다(코어의 되돌리기가 계약대로 되는지)
  ok(await w.engine.restore(w.ai, { requestId: 'back', base: await w.latest(), to: before }) as never);
  const back = await view(w);
  assert.ok(['c1', 'ps1', 'ps2', 'k1'].every((id) => back.has(id)));
  // 묶음을 지우면 안의 것과 그 키도 지운다
  assert.match((await one(w, 'prop.remove', { id: 'pr1' })).text, /Removed pr1 "Table", pr2 "Top" \(1 of them were inside the others\)\. Their keys in k\d were removed too/);
  assert.deepEqual((await get(w, 's4'))!.hide, ['c1', 'pr3']);
  // 자세와 클립
  assert.match((await one(w, 'pose.remove', { ids: ['ps1', 'ps2'] })).text, /Cuts s1 no longer play it/);
  assert.match((await one(w, 'clip.remove', { id: 'k1' })).text, /Cuts s2 no longer play it/);
  assert.equal((await ofType(w, 'track')).filter((t) => t.clip === 'k1').length, 0);
  await one(w, 'scene.set', { active: { shot: 's5', t: 0 } });
  await one(w, 'shot.remove', { ids: ['s5', 's4'] });
  assert.deepEqual([(await ofType(w, 'scene'))[0].active, (await ofType(w, 'scene'))[0].shots], [null, ['s1', 's2', 's3']]);
  const s = await snap(w);
  assert.deepEqual(call('validate', [s, Object.values(s.records).filter((x) => x.type !== 'instance').map((x) => x.id)]), []);
});

test('한 요청의 여러 조작: 앞에서 만든 이름을 뒤에서 쓰고, 하나라도 틀리면 모두 하지 않는다', async () => {
  const w = await world('sqlite::memory:', [storyboard]);
  const before = await w.latest();
  const good: OperationStep[] = [
    { op: 'character.add', as: '$a', input: { name: 'A' } },
    { op: 'pose.add', as: '$p', input: { character: '$a', joints: { head: { bend: 10 } } } },
    { op: 'pose.reach', input: { pose: '$p', end: 'leftHand', target: [0.2, 1.3, 0.3] } },
    { op: 'clip.add', as: '$k', input: { length: 1, poses: [{ pose: '$p', t: 0 }] } },
    { op: 'key.set', input: { clip: '$k', character: '$a', t: 1, joints: { head: { bend: -10 } }, root: [0, 0, 1] } },
    { op: 'prop.add', as: '$b', input: { shape: 'box', attach: { character: '$a', joint: 'rightHand' }, size: [0.1, 0.1, 0.1] } },
    { op: 'key.set', input: { clip: '$k', t: 0, props: { $b: { rotation: [0, 10, 0] } } } },
    { op: 'shot.add', as: '$s', input: { play: [{ clip: '$k', from: 0.5 }], hide: ['$b'] } },
    { op: 'scene.set', input: { active: { shot: '$s', t: 0.2 } } },
  ];
  fail(await send(w, [...good, { op: 'prop.set', input: { id: '$nope', name: 'x' } }]), 'TARGET_NOT_FOUND');
  fail(await send(w, [...good, { op: 'prop.set', input: { id: '$b', size: 'big' } }]), 'INVALID_INPUT');
  assert.equal(await w.latest(), before);
  const r = ok(await send(w, good));
  const flat = JSON.stringify([...(await view(w)).values()].filter((x) => x.type !== 'instance').map((x) => x.content));
  assert.doesNotMatch(flat, /\$/, '임시 이름이 남지 않는다');
  assert.deepEqual((await ofType(w, 'shot'))[0].play, [{ clip: r.ids.$k, from: 0.5 }]);
  assert.equal((await ofType(w, 'shot'))[0].length, 0.5, '길이를 적지 않으면 남은 클립의 길이다');
});

test('검사: 조작을 거치지 않고 들어온 틀린 record 를 모두 막는다(들이기와 합치기)', async () => {
  const w = await scene();
  const s = await snap(w);
  const broken = (id: string, change: (c: Any) => void) => { const c = structuredClone(s.records[id].content) as Any; change(c); return call('validate', [{ ...s, records: { ...s.records, [id]: { ...s.records[id], content: c } } }, [id]]) as Array<{ level: string; message: string }>; };
  const track = (await ofType(w, 'track')).find((t) => t.channel === 'rotation')!.id;
  const cases: Array<[string, (c: Any) => void, RegExp]> = [
    ['c1', (c) => { c.position = [0, 1]; }, /position/], ['c1', (c) => { c.extra = 1; }, /unknown field/], ['c1', (c) => { c.source = { model: 'm1' }; }, /proportions|joints/],
    ['pr1', (c) => { c.parent = 'pr2'; }, /inside/], ['pr2', (c) => { c.parent = 'c1'; }, /points to c1/], ['pr3', (c) => { c.attach.joint = 'tail'; }, /joint tail/],
    ['ps1', (c) => { c.joints.tail = [0, 0, 1]; }, /joint tail/], ['ps1', (c) => { c.character = 'c7'; }, /does not exist/],
    ['s1', (c) => { c.play = [{ pose: 'ps1' }, { pose: 'ps2' }]; }, /both ps1 and ps2 move c1/], ['s1', (c) => { c.camera[0].t = 9; }, /camera|end/], ['s1', (c) => { c.length = -1; }, /length/],
    [track, (c) => { c.keys = [[5, 0, 0, 0]]; }, /after the end/], [track, (c) => { c.keys.reverse(); }, /keys/], [track, (c) => { c.target = { prop: 'pr9' }; }, /does not exist/],
    // 파일에 둔 모양은 파일 없이 칸의 모양만 본다(새 파일은 아래에서 본다)
    ['m1', (c) => { c.digest = 'x'; }, /digest/], ['m1', (c) => { c.file = 'shape.json'; }, /file is an id/], ['m1', (c) => { c.size = 0; }, /size is the number/],
    ['m1', (c) => { c.parts[0].triangles = 0; }, /triangle count/], ['m1', (c) => { c.mesh = []; }, /./], ['m1', (c) => { delete c.size; }, /./],
  ];
  for (const [id, change, want] of cases) {
    const v = broken(id, change);
    assert.ok(v.length > 0 && v.every((x) => x.level === 'error'), `${id} ${change} 를 막지 못했다`);
    assert.match(v.map((x) => x.message).join('\n'), want);
  }
  assert.deepEqual(broken('c1', () => undefined), []);
  assert.deepEqual(broken('m1', () => undefined), []);
  // 모양 하나하나는 맞아도 모두 합친 크기(size)가 한도를 넘으면 막는다
  const heavy = (size: number) => { const m = { ...s.records.m1, id: 'm50', content: { ...(s.records.m1.content as Any), size } }; return (call('validate', [{ ...s, records: { ...s.records, m50: m } }, ['c1']]) as Array<{ code: string; message: string }>).filter((x) => x.code === 'shapes_too_big').map((x) => x.message); };
  assert.deepEqual(heavy(4800000), []);
  assert.match(heavy(5000000).join(), /one storyboard can have 5,000,000\. Use fewer segments or remove shapes/);
});

test('검사: 이 요청에서 만든 모양 파일은 글을 풀어 부분, 점, 지문, 크기와 견주고, 옛 모양은 글자와 크기만 본다', async () => {
  const w = await scene();
  const s = await snap(w);
  const good = await shapeFileText(w, 'file-1');
  // 코어가 validate 에 건네는 셋째 값(파일 id 마다 글)
  const check = (change: (c: Any) => void, text: string | null = good, id = 'm1') => {
    const c = structuredClone(s.records[id].content) as Any;
    change(c);
    return (call('validate', [{ ...s, records: { ...s.records, [id]: { ...s.records[id], content: c } } }, [id], ...(text === null ? [] : [{ [c.file ?? 'file-1']: text }])]) as Array<{ message: string }>).map((x) => x.message).join('\n');
  };
  const file = (change: (f: Any) => void) => { const f = JSON.parse(good); change(f); return JSON.stringify(f); };
  assert.equal(check(() => undefined), '');
  for (const [text, change, want] of [
    ['{"format":', () => undefined, /the shape file file-1 is not JSON/],
    [file((f) => { f.format = 'other/mesh-9'; }), () => undefined, /is not \{ format: "rawdev\.threejs-storyboard\/mesh-1", digest, parts \}/],
    [file((f) => { f.extra = 1; }), () => undefined, /is not \{ format/],
    [file((f) => { f.digest = '0000000000000000'; }), () => undefined, /the digest in file-1 is not the digest of the shape/],
    [file((f) => { f.parts[0].name = 'lamp'; }), () => undefined, /part 1 in file-1 is "lamp", and the shape has "pole"/],
    [file((f) => { f.parts[0].i = '!!'; }), () => undefined, /the points of part pole in file-1 cannot be read/],
    [file((f) => { f.parts[0].v = 7; }), () => undefined, /are not \{ name, v, i, w\?, n\? \}/],
    [file((f) => { f.parts[0].n = '!!'; }), () => undefined, /the points of part pole in file-1 cannot be read/],
    [file((f) => { f.parts.pop(); }), () => undefined, /have 1 parts, and the shape has 2/],
    [good, (c: Any) => { c.parts[0].triangles += 1; }, /the triangle count of part pole does not match/],
    [good, (c: Any) => { c.parts[1].box[0] -= 0.5; }, /the box of part light does not match its points/],
    [good, (c: Any) => { c.size += 1; }, /size is \d+, and the points in file-1 have \d+ characters/],
    [good, (c: Any) => { c.digest = 'aaaaaaaaaaaaaaaa'; }, /the digest in file-1 is not the digest of the shape/],
  ] as Array<[string, (c: Any) => void, RegExp]>) assert.match(check(change, text), want, `${text.slice(0, 60)} ${change}`);
  // 파일 안의 지문은 맞아도 점이 지문과 다르면 막는다
  assert.match(check((c) => { c.digest = 'aaaaaaaaaaaaaaaa'; }, file((f) => { f.digest = 'aaaaaaaaaaaaaaaa'; })), /the digest does not match the points/);
  // 이 요청에서 만들지 않은 파일(이미 있던 것, 되돌리기)은 다시 풀지 않는다
  assert.equal(check((c) => { c.size += 1; }, null), '');
  // 옛 모양: 점의 글자와 크기, 무게만 본다. 상자를 점과 맞추어 보지는 않는다(만들 때 보았고, 화면은 지문을 본다)
  await inlineModel(w, 'm1');
  const o = await snap(w);
  const old = (change: (c: Any) => void) => { const c = structuredClone(o.records.m1.content) as Any; change(c); return (call('validate', [{ ...o, records: { ...o.records, m1: { ...o.records.m1, content: c } } }, ['m1']]) as Array<{ message: string }>).map((x) => x.message).join(); };
  assert.equal(old(() => undefined), '');
  assert.match(old((c) => { c.mesh[0].i = '!!'; }), /the points of part pole cannot be read/);
  assert.match(old((c) => { c.mesh[0].w = 'AAAA'; }), /weights of part pole/);
  assert.match(old((c) => { c.mesh.pop(); }), /parts and mesh are lists of the same length/);
  assert.match(old((c) => { c.digest = 'x'; }), /digest/);
  assert.match(old((c) => { c.file = 'file-1'; }), /./, 'mesh 와 file 을 함께 둘 수 없다');
  assert.equal(old((c) => { c.parts[0].box[0] -= 0.5; }), '');
});

test('검사: 모양이 많아도(점 4,900,000자쯤) 파일에 둔 모양은 점을 풀지 않아 빠르고, 새 파일만 푼다', async (t) => {
  const w = await scene();
  const s = await snap(w);
  // 14만 자쯤 되는 땅을 만들어 복제한다. 파일의 이름은 코어가 바꾸므로 여기서는 file-50 부터 둔다
  const made = call('plan', [s, { op: 'model.add', input: { code: 'part("g", "#667755"); grid((u, v) => [u * 20, Math.sin(u * 37) * Math.cos(v * 29), v * 20], 100, 100);' } }, { tempNames: [], stepIndex: 0 }]) as Any;
  assert.deepEqual([made.files.length, made.changes[0].after.file, made.files[0].name], [1, '$shape0', '$shape0']);
  const records = { ...s.records };
  const n = Math.floor(4_900_000 / made.changes[0].after.size);
  for (let i = 0; i < n; i += 1) records[`m${60 + i}`] = { ...s.records.m1, id: `m${60 + i}`, content: { ...made.changes[0].after, file: `file-${50 + i}` } };
  const timed = (args: unknown[]) => { const a = performance.now(); const out = call('validate', args); return { out, ms: performance.now() - a }; };
  // 작업을 들이거나 합칠 때처럼 모두 바뀌었어도 파일이 없으면 칸만 본다
  const all = timed([{ ...s, records }, Object.keys(records)]);
  // 모양 하나를 만든 요청: 그 파일 하나를 푼다
  const one = timed([{ ...s, records }, ['m60'], { 'file-50': made.files[0].text }]);
  assert.deepEqual([all.out, one.out], [[], []]);
  t.diagnostic(`모양 ${n}개(점 ${n * made.changes[0].after.size}자): 파일 없이 모두 ${all.ms.toFixed(0)} ms, 새 파일 하나 ${one.ms.toFixed(0)} ms`);
  // 실행기는 호출 하나를 10초에 끊는다. 바쁜 컴퓨터에서도 그 절반 안에 끝나야 한다
  const slow = DEFAULT_LIMITS.timeoutMs / 2;
  assert.ok(all.ms < slow && one.ms < slow, `${all.ms} ${one.ms}`);
  // 한 요청에서 큰 모양을 여럿 만들면 그만큼 푼다. 몇 개까지 2초 안에 드는지 적어 둔다(한도에 걸리면 그 요청은 거절되고 아무것도 바뀌지 않는다)
  for (const k of [5, 10, 20]) {
    const ids = Array.from({ length: k }, (_, i) => `m${60 + i}`);
    try {
      const r = timed([{ ...s, records }, ids, Object.fromEntries(ids.map((_, i) => [`file-${50 + i}`, made.files[0].text]))]);
      t.diagnostic(`새 모양 파일 ${k}개(점 ${k * made.changes[0].after.size}자): ${r.ms.toFixed(0)} ms`);
    } catch (e) {
      t.diagnostic(`새 모양 파일 ${k}개: ${(e as Error).message}`);
    }
  }
});
