// draw.js 의 계산: 각도, 키 사이의 값, 관절 곱하기, 손 닿게 하기, 카메라, 그림(docs/ko/history/draft_plugin_3d.md 4.2, 5.2, 5.6절).
// 숫자로 적은 기준값은 진짜 Three.js(r187)로 같은 것을 계산해 옮긴 것이다. 화면(2단계)이 Three.js 를 쓰므로 둘이 같아야 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TD, type Character, type Clip, type Prop, type SceneBody, type Vec3 } from './draw.js';

const near = (a: readonly number[], b: readonly number[], eps = 1e-5) => { assert.equal(a.length, b.length); a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${JSON.stringify(a)} 와 ${JSON.stringify(b)} 가 다르다`)); };
/** q 와 -q 는 같은 돌림이다. */
const sameTurn = (a: readonly number[], b: readonly number[], eps = 1e-5) => near(a[3] * b[3] + a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0 ? a.map((v) => -v) : a, b, eps);

const man = (extra: Partial<Character> = {}): Character => ({ id: 'c1', name: 'Man', source: 'mannequin', position: [0, 0, 0], rotation: [0, 0, 0], proportions: TD.proportionsOf(), scale: 1, color: '#b9c2cc', hidden: false, ...extra });
const prop = (extra: Partial<Prop> = {}): Prop => ({ id: 'pr1', name: 'Box', parent: null, attach: null, shape: 'box', size: [1, 1, 1], position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#9aa5ad', hidden: false, ...extra });
const body = (extra: Partial<SceneBody> = {}): SceneBody => ({ characters: [], models: [], poses: [], clips: [], props: [], shots: [], camera: TD.DEFAULT_CAMERA, light: TD.DEFAULT_LIGHT, scene: TD.DEFAULT_SCENE, ...extra });

test('각도와 사원수가 Three.js 와 같다', () => {
  for (const [a, q] of [[[30, 40, 50], [0.360042, 0.196628, 0.463827, 0.785221]], [[-120, 15, 170], [-0.009819, 0.861037, 0.483984, 0.155814]], [[0, 90, 0], [0, 0.707107, 0, 0.707107]], [[10, 89.9, -20], [-0.061469, 0.70382, -0.061788, 0.705012]]] as Array<[Vec3, number[]]>) {
    sameTurn(TD.qFrom(a), q);
    // 각도로 적었다 다시 읽어도 같은 돌림이다(y 가 90 이어도)
    sameTurn(TD.qFrom(TD.anglesOf(TD.qFrom(a))), q, 2e-4);
  }
  // 저장할 각도는 0.01 로 고치고 -180 에서 180 사이다
  assert.deepEqual(TD.anglesOf(TD.qFrom([0, 0, 270])), [0, 0, -90]);
});

test('키 사이의 값: 180도를 넘어가도 가까운 쪽으로 돈다, ease 와 step, 끝을 넘은 시각', () => {
  sameTurn(TD.slerp(TD.qFrom([0, 170, 0]), TD.qFrom([0, -170, 0]), 0.5), [0, 1, 0, 0]);
  sameTurn(TD.slerp(TD.qFrom([30, 40, 50]), TD.qFrom([-120, 15, 170]), 0.3), [0.273894, 0.457185, 0.529169, 0.660261]);
  const turn = (keys: unknown[], t: number) => TD.anglesOf(TD.trackAt({ id: 'tr', target: { character: 'c1', joint: 'head' }, channel: 'rotation', keys: keys as never }, t) as never);
  near(turn([[0, 0, 0, 0], [1, 0, 90, 0]], 0.5), [0, 45, 0], 0.01);
  near(turn([[0, 0, 170, 0], [1, 0, -170, 0]], 0.25), [0, 175, 0], 0.02);
  assert.deepEqual(turn([[0, 0, 0, 0, 'step'], [1, 0, 90, 0]], 0.99), [0, 0, 0]);
  const eased = turn([[0, 0, 0, 0, 'ease'], [1, 0, 90, 0]], 0.25)[1];
  assert.ok(eased > 5 && eased < 20, `ease 는 천천히 시작한다: ${eased}`);
  near(turn([[0, 0, 0, 0, 'ease'], [1, 0, 90, 0]], 0.5), [0, 45, 0], 0.01);
  // 첫 키 앞과 마지막 키 뒤는 그 키의 값이다
  assert.deepEqual(turn([[0.5, 0, 30, 0], [1, 0, 90, 0]], 0), [0, 30, 0]);
  assert.deepEqual(turn([[0.5, 0, 30, 0], [1, 0, 90, 0]], 5), [0, 90, 0]);
  const at = TD.trackAt({ id: 'tr', target: { prop: 'pr1' }, channel: 'position', keys: [[0, 0, 0, 0], [2, 4, 0, -2]] }, 0.5);
  near(at, [1, 0, -0.5]);
});

test('관절을 차례로 곱한 실제 위치가 Three.js 와 같다(돌리고 키운 캐릭터)', () => {
  const joints = [['a', null, [0, 1, 0]], ['b', 'a', [0.3, 1.4, 0]], ['c', 'b', [0.8, 1.4, 0.1]], ['d', 'c', [1, 1.3, 0.5]]] as never;
  const ix = TD.index(body({
    characters: [man({ source: { model: 'm1' }, proportions: null, scale: 2, position: [1, 0.5, -2], rotation: [10, 35, -5] })],
    models: [{ id: 'm1', name: 'Arm', joints, parts: [], digest: '' }],
    poses: [{ id: 'ps1', name: 'P', character: 'c1', joints: { a: [20, 0, 0], b: [0, 45, 10], c: [-60, 30, 15] }, root: [0, 0, 0] }],
  }));
  const w = TD.worldAt(ix, { pose: 'ps1' });
  near(TD.jointPos(ix, w, 'c1', 'a')!, [1.142788, 2.479482, -1.752487]);
  near(TD.jointPos(ix, w, 'c1', 'b')!, [1.843019, 3.192637, -1.785433]);
  near(TD.jointPos(ix, w, 'c1', 'c')!, [2.286841, 3.618941, -2.598629]);
  near(TD.jointPos(ix, w, 'c1', 'd')!, [2.863249, 4.195182, -3.017795]);
  // 없는 관절은 null
  assert.equal(TD.jointPos(ix, w, 'c1', 'nope'), null);
});

test('마네킹: 관절 21개, 발은 바닥, 정수리는 키, 돌리는 말', () => {
  const tall = TD.mannequinJoints({ ...TD.proportionsOf(), height: 2 });
  assert.equal(tall.length, 21);
  for (const height of [1.7, 1.1]) {
    const ix = TD.index(body({ characters: [man({ proportions: { ...TD.proportionsOf(), height } })] }));
    const points = TD.trianglesAt(ix, null).flatMap((p) => p.points.filter((_, i) => i % 3 === 1));
    near([Math.min(...points), Math.max(...points)], [0, height], 0.02);
  }
  const ix = TD.index(body({ characters: [man()], poses: [
    { id: 'ps1', name: 'forward', character: 'c1', joints: { leftUpperArm: TD.fromWords('leftUpperArm', { bend: 90 })! }, root: [0, 0, 0] },
    { id: 'ps2', name: 'side', character: 'c1', joints: { leftUpperArm: TD.fromWords('leftUpperArm', { side: 90 })!, rightUpperArm: TD.fromWords('rightUpperArm', { side: 90 })! }, root: [0, 0, 0] },
    { id: 'ps3', name: 'elbow', character: 'c1', joints: { leftLowerArm: TD.fromWords('leftLowerArm', { bend: 90 })!, leftLowerLeg: TD.fromWords('leftLowerLeg', { bend: 90 })! }, root: [0, 0, 0] },
  ] }));
  const at = (pose: string, joint: string) => TD.jointPos(ix, TD.worldAt(ix, { pose }), 'c1', joint)!;
  const s = at('ps1', 'leftUpperArm');
  near(TD.sub(at('ps1', 'leftHand'), s), [0, 0, 0.53], 0.01);      // 앞으로 뻗는다(+z)
  near(TD.sub(at('ps2', 'leftHand'), s), [0.53, 0, 0], 0.01);      // 왼팔은 +x 로
  assert.ok(at('ps2', 'rightHand')[0] < -0.6);                     // 오른팔은 -x 로
  assert.ok(at('ps3', 'leftHand')[2] > 0.2, '팔꿈치는 앞으로 접힌다');
  assert.ok(at('ps3', 'leftFoot')[2] < -0.3, '무릎은 뒤로 접힌다');
  // 말로 바꾸었다가 다시 읽어도 같다
  const w = TD.toWords('leftUpperArm', TD.fromWords('leftUpperArm', { bend: 50, side: 20, twist: -10 })!)!;
  near([w.bend, w.side, w.twist], [50, 20, -10], 0.1);
  assert.deepEqual(TD.outOfRange('leftLowerArm', TD.fromWords('leftLowerArm', { bend: 90 })!), []);
  assert.equal(TD.outOfRange('leftLowerArm', TD.fromWords('leftLowerArm', { bend: -40 })!)[0].word, 'bend');
});

test('손 닿게 하기: 닿는 곳에는 정확히, 먼 곳은 뻗고 모자란 거리를 알린다', () => {
  const ix = TD.index(body({ characters: [man({ position: [1, 0, 0.5], rotation: [0, 40, 0] })], poses: [{ id: 'ps1', name: 'P', character: 'c1', joints: { spine: [10, 5, 0] }, root: [0, 0.02, 0] }] }));
  const state = TD.poseAt(ix, { pose: 'ps1' });
  const shoulder = TD.jointPos(ix, TD.worldAt(ix, { pose: 'ps1' }), 'c1', 'rightUpperArm')!;
  const forward = TD.qRot(TD.qFrom([0, 40, 0]), [0, 0, 1]);
  for (const [reach, down] of [[0.4, -0.1], [0.3, 0.2], [0.45, 0]]) {
    const target = TD.add(shoulder, TD.add(TD.mulS(forward, reach), [0, down, 0]));
    const r = TD.reach(ix, state, 'c1', 'rightHand', target, null)!;
    assert.ok(r.reachable);
    assert.ok(r.miss < 0.005, `닿아야 한다: ${JSON.stringify(r)}`);
    assert.deepEqual(Object.keys(r.joints), ['rightUpperArm', 'rightLowerArm']);
    // 돌려준 각도로 자세를 만들어 보아도 그 자리다
    const ix2 = TD.index(body({ characters: [...ix.characters.values()], poses: [{ id: 'ps1', name: 'P', character: 'c1', joints: { spine: [10, 5, 0], ...r.joints }, root: [0, 0.02, 0] }] }));
    near(TD.jointPos(ix2, TD.worldAt(ix2, { pose: 'ps1' }), 'c1', 'rightHand')!, r.at, 0.002);
    // 팔꿈치는 사람처럼 접힌다
    assert.deepEqual(TD.outOfRange('rightLowerArm', r.joints.rightLowerArm), []);
  }
  const far = TD.reach(ix, state, 'c1', 'rightHand', TD.add(shoulder, TD.mulS(forward, 2)), null)!;
  assert.equal(far.reachable, false);
  assert.ok(far.miss > 1.4);
});

test('카메라: 그림의 자리가 Three.js 와 같다, 기울이기, 렌즈 mm 는 36mm 필름이다', () => {
  const eye: Vec3 = [34, 9, 30];
  const target: Vec3 = [3, 4, 0];
  const cam = { target, ...TD.orbitOf(eye, target), fov: 34, roll: 0, projection: 'perspective' as const };
  near(TD.eyeOf(cam), eye);
  const at = (c: typeof cam, p: Vec3) => TD.project(TD.lensOf(c, 1280, 720), p)!.slice(0, 2);
  near(at(cam, [3, 4, 0]), [640, 360], 0.01);
  near(at(cam, [0, 0, 0]), [586.631, 455.295], 0.01);
  near(at(cam, [12, 1.3, -3.5]), [900.023, 453.247], 0.01);
  // Three.js 의 camera.rotateZ(20도) 와 같다
  near(at({ ...cam, roll: 20 }, [12, 1.3, -3.5]), [852.449, 536.557], 0.01);
  assert.equal(TD.project(TD.lensOf(cam, 1280, 720), [40, 10, 40]), null, '카메라 뒤는 null');
  near([TD.fovOfLens(50), TD.lensOfFov(TD.fovOfLens(35))], [22.9, 35], 0.01);
  // 키 사이의 카메라: yaw 는 가까운 쪽으로 돈다
  const key = { target, pitch: 10, distance: 5, fov: 40, roll: 0, ease: 'linear' as const };
  near([((TD.cameraAt([{ ...key, t: 0, yaw: 170 }, { ...key, t: 1, yaw: -170 }], 0.5).yaw % 360) + 360) % 360], [180], 1e-6);
});

test('소품: 부모와 키우기를 곱한 자리, 관절에 붙인 것, 감춘 묶음', () => {
  const ix = TD.index(body({
    characters: [man()],
    props: [prop({ id: 'pr1', shape: 'group', position: [1, 2, 3], rotation: [0, 30, 0], scale: [2, 1, 0.5], hidden: true }), prop({ id: 'pr2', parent: 'pr1', position: [0.5, 0.5, 1], rotation: [0, 0, 45] }), prop({ id: 'pr3', attach: { character: 'c1', joint: 'leftHand' }, position: [0, -0.1, 0] })],
  }));
  const w = TD.worldAt(ix, null);
  near(TD.mPoint(w.props.get('pr2')!, [1, 0, 0]), [3.34077, 3.207107, 2.225906]);
  near(TD.mPos(w.props.get('pr3')!), TD.add(TD.jointPos(ix, w, 'c1', 'leftHand')!, [0, -0.1, 0]));
  assert.deepEqual([...w.hidden].sort(), ['pr1', 'pr2'], '감춘 묶음 안의 것도 감춘다');
});

test('컷의 어느 순간: 클립의 시작을 더하고, 적히지 않은 캐릭터는 쉬는 자세이고, 컷의 카메라를 쓴다', () => {
  const clip: Clip = { id: 'k1', name: 'Walk', length: 4, fps: 30, tracks: [{ id: 'tr1', target: { character: 'c1', joint: 'hips' }, channel: 'position', keys: [[0, 0, 0, 0], [4, 0, 0, 4]] }, { id: 'tr2', target: { prop: 'pr1' }, channel: 'position', keys: [[0, 0, 0, 0], [4, 8, 0, 0]] }] };
  const shot = { id: 's1', name: 'Cut', action: '', length: 2, play: [{ clip: 'k1', from: 1 }], camera: [{ t: 0, target: [0, 1, 0] as Vec3, yaw: 0, pitch: 0, distance: 5, fov: 40, roll: 0, ease: 'linear' as const }, { t: 2, target: [0, 1, 0] as Vec3, yaw: 90, pitch: 0, distance: 5, fov: 40, roll: 0, ease: 'linear' as const }], hide: ['c2'] };
  const ix = TD.index(body({ characters: [man(), man({ id: 'c2', position: [3, 0, 0] })], props: [prop()], clips: [clip], shots: [shot] }));
  const w = TD.worldAt(ix, { shot: 's1', t: 1 });
  near(TD.sub(TD.jointPos(ix, w, 'c1', 'hips')!, TD.jointPos(ix, TD.worldAt(ix, null), 'c1', 'hips')!), [0, 0, 2]);
  near(TD.mPos(w.props.get('pr1')!), [4, 0, 0]);
  near([w.camera.yaw], [45]);
  assert.ok(w.hidden.has('c2'));
  // 클립보다 늦은 시각은 클립의 끝이다
  near(TD.mPos(TD.worldAt(ix, { shot: 's1', t: 2 }).props.get('pr1')!), [6, 0, 0]);
  assert.equal(TD.worldAt(ix, null).camera.yaw, TD.DEFAULT_CAMERA.yaw);
});

test('움직인 사람이 든 것과 움직인 묶음 안의 것은 따라가고, 움직이지 않은 것은 제자리에 있다', () => {
  const clip: Clip = { id: 'k1', name: 'Move', fps: 30, length: 1, tracks: [{ id: 't1', target: { prop: 'pr3' }, channel: 'position', keys: [[0, 5, 0, 0], [1, 5, 0, 3]] }, { id: 't2', target: { character: 'c1', joint: 'leftUpperArm' }, channel: 'rotation', keys: [[0, 0, 0, 90]] }] };
  const ix = TD.index(body({
    characters: [man(), man({ id: 'c2', position: [-3, 0, 0] })], clips: [clip],
    props: [
      prop({ id: 'pr1', size: [0.2, 0.2, 0.2], position: [0, -0.1, 0], attach: { character: 'c1', joint: 'leftHand' } }), prop({ id: 'pr2', size: [0.2, 0.2, 0.2], position: [0, -0.1, 0], attach: { character: 'c2', joint: 'leftHand' } }),
      prop({ id: 'pr3', shape: 'group', size: undefined, position: [5, 0, 0] }), prop({ id: 'pr4', position: [0, 0.5, 0], parent: 'pr3' }), prop({ id: 'pr5', position: [9, 0.5, 0] }),
    ],
  }));
  const rest = TD.worldAt(ix, null);
  // 쉬는 때의 상자를 먼저 낸다. 움직인 뒤에 이것을 다시 쓰면 안 된다
  const before = ['c1', 'c2', 'pr1', 'pr2', 'pr4', 'pr5'].map((id) => TD.boundsOf(ix, rest, id)!);
  const w = TD.worldAt(ix, { clip: 'k1', t: 1 });
  const after = ['c1', 'c2', 'pr1', 'pr2', 'pr4', 'pr5'].map((id) => TD.boundsOf(ix, w, id)!);
  const hand = TD.jointPos(ix, w, 'c1', 'leftHand')!;
  assert.ok(hand[1] > 1.2, '팔을 옆으로 들었다');
  assert.ok(TD.len(TD.sub(TD.mPos(w.props.get('pr1')!), hand)) < 0.11, '든 것이 손에 있다');
  near(TD.mPos(w.props.get('pr4')!), [5, 0.5, 3]);
  near(after[4], [4.5, 0, 2.5, 5.5, 1, 3.5]);
  for (const i of [1, 3, 5]) assert.deepEqual(after[i], before[i]);
  for (const i of [0, 2]) assert.ok(after[i][3] > before[i][3] + 0.2, `${i} 의 상자가 팔을 따라 넓어진다`);
  near(after[2].slice(0, 3).map((v, i) => (v + after[2][i + 3]) / 2), TD.mPos(w.props.get('pr1')!));
});

// --- 그림 ---

/** 그린 면들. 나중에 적은 것이 위에 놓인다. */
const facesOf = (svg: string) => [...svg.matchAll(/<path fill="(#[0-9a-f]{6})" stroke="#[0-9a-f]{6}" d="([^"]+)"/g)].flatMap(([, fill, d]) => d.split('M').slice(1).map((x) => ({ fill, xy: x.replace('z', '').trim().split(' ').map(Number) })));
const inside = (xy: number[], x: number, y: number) => { let s = 0; const n = xy.length / 2; for (let i = 0; i < n; i += 1) { const j = (i + 1) % n; s += (xy[j * 2] - xy[i * 2]) * (y - xy[i * 2 + 1]) - (xy[j * 2 + 1] - xy[i * 2 + 1]) * (x - xy[i * 2]) >= 0 ? 1 : -1; } return Math.abs(s) === n; };
/** 그림의 한 점에 보이는 색. */
const colorAt = (svg: string, x: number, y: number) => facesOf(svg).filter((f) => inside(f.xy, x, y)).pop()?.fill ?? null;
const front = { target: [0, 1, 0] as Vec3, yaw: 20, pitch: 25, distance: 8, fov: 40, roll: 0, projection: 'perspective' as const };

test('그림: 넓은 바닥이 그 위에 놓인 상자의 아랫부분을 덮지 않는다', () => {
  const ix = TD.index(body({ scene: { background: '#ffffff', floor: false, active: null }, props: [prop({ id: 'pr1', shape: 'plane', size: [60, 60], position: [0, 0, 0], color: '#00ff00' }), prop({ id: 'pr2', size: [4, 1, 1], position: [0, 0.5, 0], rotation: [0, 60, 0], color: '#ff0000' })] }));
  const w = TD.worldAt(ix, null);
  const p = TD.paint(ix, w, front, 640, 360, { ids: true });
  const lens = TD.lensOf(front, 640, 360);
  // 카메라를 보는 옆면의 바닥 가까이를 따라가며 본다
  for (let x = -1.9; x <= 1.9; x += 0.2) for (const y of [0.04, 0.2]) {
    const [sx, sy] = TD.project(lens, TD.mPoint(w.props.get('pr2')!, [x, y - 0.5, 0.5]))!;
    assert.equal(colorAt(p.body, sx, sy), '#f28e2b', `x ${x} y ${y} 에서 상자가 보여야 한다`);
  }
});

test('그림: 겹친 면이 서로 지우지 않게 모두 같은 쪽으로 돌게 적는다', () => {
  const ix = TD.index(body({ characters: [man()] }));
  const p = TD.paint(ix, TD.worldAt(ix, null), front, 640, 360);
  const turn = (xy: number[]) => { let s = 0; for (let i = 0; i < xy.length; i += 2) { const j = (i + 2) % xy.length; s += xy[i] * xy[j + 1] - xy[j] * xy[i + 1]; } return s; };
  const faces = facesOf(p.body);
  assert.ok(faces.length > 200);
  assert.ok(faces.every((f) => turn(f.xy) >= -0.2), '도는 쪽이 다른 면이 있다');
});

test('그림: 삼각형이 많으면 줄이고, 카메라 뒤와 화면 밖의 것은 그리지 않는다', () => {
  const crowd = TD.index(body({ characters: Array.from({ length: 12 }, (_, i) => man({ id: `c${i}`, position: [(i % 4) - 1.5, 0, -Math.floor(i / 4)] })) }));
  const full = TD.paint(crowd, TD.worldAt(crowd, null), front, 1280, 720, { budget: 1e9 });
  const thin = TD.paint(crowd, TD.worldAt(crowd, null), front, 1280, 720, { budget: 6000 });
  assert.ok(full.triangles > 6000 && thin.triangles <= 6000 && thin.faces < full.faces, JSON.stringify([full.triangles, thin.triangles]));
  const away = TD.index(body({ scene: { background: '#ffffff', floor: false, active: null }, props: [prop({ position: [0, 0, 60] }), prop({ id: 'pr2', position: [80, 0, 0] })] }));
  assert.equal(TD.paint(away, TD.worldAt(away, null), front, 640, 360).faces, 0);
  // 카메라를 지나가는 큰 면은 앞쪽만 잘라 그린다
  const under = TD.index(body({ scene: { background: '#ffffff', floor: false, active: null }, props: [prop({ shape: 'plane', size: [100, 100], position: [0, 0, 0] })] }));
  const cut = facesOf(TD.paint(under, TD.worldAt(under, null), front, 640, 360).body);
  assert.ok(cut.length > 3 && cut.every((f) => f.xy.every(Number.isFinite)));
  assert.ok([10, 320, 630].every((x) => cut.some((f) => inside(f.xy, x, 350))), '아래쪽이 끝까지 칠해진다');
});

test('그림: 큰 모양이 많으면 작게 보이는 것부터 점을 풀지 않고 상자로, 물체가 아주 많으면 작게 보이는 것부터 뺀다', () => {
  const scene = { background: '#ffffff', floor: false, active: null };
  const props = Array.from({ length: 50 }, (_, i) => prop({ id: `pr${i}`, position: [(i % 10) - 4.5, 0.5, -i], color: i < 20 ? '#ff0000' : '#0000ff' }));
  const many = TD.index(body({ scene, props }));
  const w = TD.worldAt(many, null);
  const all = TD.paint(many, w, front, 640, 360, { ids: false });
  const some = TD.paint(many, w, front, 640, 360, { most: 250 });
  assert.ok(all.triangles > 500 && all.left === 0 && some.triangles <= 250 && some.left >= 25, JSON.stringify([all.triangles, all.left, some.triangles, some.left]));
  const blue = (b: string) => facesOf(b).filter((f) => /^#0000/.test(f.fill)).length;
  assert.ok(blue(all.body) > 0 && blue(some.body) === 0, '멀리 있는 파란 상자가 빠진다');
  // 모양 하나가 40만 글자쯤이면 하나만 풀고(그림 하나에 70만 자까지), 나머지는 부분의 상자로 그린다
  const rows = 100;
  const pos: number[] = []; const idx: number[] = [];
  for (let z = 0; z <= rows; z += 1) for (let x = 0; x <= rows; x += 1) pos.push(x * 10 - 500, ((x * 7 + z * 13) % 900) * 1000, z * 10 - 500);
  for (let z = 0; z < rows; z += 1) for (let x = 0; x < rows; x += 1) { const a = z * (rows + 1) + x; idx.push(a, a + rows + 1, a + 1, a + 1, a + rows + 1, a + rows + 2); }
  const mesh = [TD.packPart(pos, idx, null)];
  mesh[0].i = mesh[0].i.padEnd(300000, 'A');
  const model = (id: string) => ({ id, name: id, joints: [], parts: [{ name: 'top', color: null, joints: [], triangles: idx.length / 3, box: [-0.5, 0, -0.5, 0.5, 1, 0.5] }] });
  const ix = TD.index(body({ scene, models: ['m1', 'm2', 'm3'].map(model), props: ['m1', 'm2', 'm3'].map((m, i) => prop({ id: `pr${i}`, shape: 'model', model: m, size: undefined, position: [0, 0, -i * 3] })) } as never), { m1: mesh, m2: mesh, m3: mesh });
  const world = TD.worldAt(ix, null);
  assert.equal(TD.paint(ix, world, front, 640, 360).boxes, 2);
  assert.equal(TD.paint(ix, world, front, 320, 180).boxes, 2, '칸이 여럿이어도 이미 푼 모양은 다시 쓴다');
});

test('점의 글: measurePart 는 unpackPart 와 같은 삼각형 수와 상자를 내고, 틀린 글과 무게를 막는다', () => {
  const pos = [0, 0, 0, 1000, 0, 0, 0, 2000, 0, -500, 300, 4000];
  const idx = [0, 1, 2, 0, 2, 3, 1, 3, 2];
  const weights: Array<[number, number, number]> = [[0, 1, 100], [0, 1, 70], [1, 0, 55], [1, 0, 100]];
  const m = TD.packPart(pos, idx, weights);
  const u = TD.unpackPart(m)!;
  assert.deepEqual(TD.measurePart(m, 2), { triangles: u.idx.length / 3, box: TD.pointsBox(u.pos) });
  assert.deepEqual(TD.measurePart(m, 2)!.box, [-0.5, 0, 0, 1, 2, 4]);
  for (const bad of [{ ...m, v: m.v + '!' }, { ...m, i: m.i + 'B' }, { ...m, v: m.v.slice(1) }, { ...m, w: m.w + 'A' }, { ...m, i: 'B' + m.i.slice(1) }]) {
    assert.equal(TD.unpackPart(bad), null, JSON.stringify(bad));
    assert.equal(TD.measurePart(bad, 2), null, JSON.stringify(bad));
  }
  assert.equal(TD.measurePart(m, 1), null, '관절이 둘이 아니면 무게의 관절 번호가 넘친다');
  assert.equal(TD.measurePart(TD.packPart(pos, idx, [[0, 1, 40], [0, 1, 70], [1, 0, 55], [1, 0, 100]]), 2), null, '무게는 50~100% 다');
  // 큰 작업을 들일 때는 뒤의 모양의 점을 하나하나 보지 않는다. 그리는 쪽은 없는 관절을 따르는 부분을 빈 것으로 둔다
  const model = { id: 'm1', name: 'M', joints: [['root', null, [0, 0, 0]], ['tip', 'root', [0, 1, 0]]], parts: [{ name: 'p', color: null, joints: ['root', 'tip'], triangles: 3, box: [-0.5, 0, 0, 1, 2, 4] }], digest: 'x' };
  const parts = (w: Array<[number, number, number]>) => TD.bodyParts(TD.index(body({ models: [model], characters: [man({ source: { model: 'm1' } as never })] } as never), { m1: [TD.packPart(pos, idx, w)] }), 'c1', 0);
  assert.equal(parts(weights)[0].idx.length, 9);
  assert.equal(parts([[0, 1, 100], [0, 5, 70], [1, 0, 55], [1, 0, 100]])[0].idx.length, 0);
});

test('파고듦: 떨어진 사람은 빼고, 뻗은 팔이 옆 사람의 몸에 들어간 것은 찾는다', () => {
  const at = (id: string, x: number, extra: Partial<Character> = {}) => man({ id, position: [x, 0, 0], ...extra });
  const arm = { id: 'ps1', name: 'Arm out', character: 'c1', root: [0, 0, 0] as Vec3, joints: { leftUpperArm: [0, 0, 90] as Vec3 } };
  const found = (list: Character[]) => { const ix = TD.index(body({ characters: list, poses: [arm] })); return TD.overlaps(ix, TD.worldAt(ix, { pose: 'ps1' })).map((o) => `${o.a.join(' ')} > ${o.b.join(' ')}`); };
  assert.deepEqual(found([at('c1', 0), at('c2', 3)]), []);
  const reach = found([at('c1', 0), at('c2', 0.85), at('c3', 5)]);
  assert.ok(reach.length > 0 && reach.every((x) => /^c1 left(LowerArm|Hand) > c2 /.test(x)), reach.join('\n'));
  // 먼저 나온 사람이 뒤에 나온 사람의 팔에 닿아도 같다
  assert.equal(found([at('c2', 0.85), at('c1', 0)]).length, reach.length);
  assert.ok(found([at('c1', 0), at('c2', 0.1)]).some((x) => x === 'c1 chest > c2 chest'));
});
