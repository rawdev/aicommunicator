// GLB 와 BVH 쓰기(docs/ko/history/draft_plugin_3d.md 9절 3번). 쓴 파일을 Three.js 의 GLTFLoader 와 BVHLoader 로 다시 읽어 관절, 휜 점, 소품, 카메라의 실제 위치와 방향이 draw.js 의 값과 같은지 본다.
// glTF 2.0 규격의 검사는 이 파일의 spec 에 직접 적었다(gltf-validator 를 쓰지 않는다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { pluginSnapshot } from '../../../packages/core/src/index.ts';
import { toBvh } from './bvh.js';
import { TD, type Character, type Clip, type Index, type Key, type Prop, type SceneBody, type Shot, type Vec3, type When } from './draw.js';
import { toGlb } from './gltf.js';
import { buildScene } from './model.ts';
import { fileName } from './rig.js';
import { harbour, SNAIL } from './scenes.ts';

type Any = any;
// assert.ok 는 글을 주지 않고 실패하면 소스를 다시 읽어 글을 만드는데, 시험 파일이 한 줄로 바뀌어 도는 여기서는 몇 분이 걸린다. 그래서 늘 글을 준다
const ok = (value: unknown, message = '맞지 않는 곳이 있다(아래의 줄 번호)') => assert.ok(value, message);
// three 에는 타입이 들어 있지 않다. 이름을 변수로 주어 any 로 받는다
const load = (name: string): Promise<Any> => import(name);
const THREE = await load('three');
const { GLTFLoader } = await load('three/addons/loaders/GLTFLoader.js');
const { BVHLoader } = await load('three/addons/loaders/BVHLoader.js');

// --- 장면 ---
const made = await harbour(0, 12);
await made.send([{ op: 'model.add', as: '$snail', input: { name: 'Snail', code: SNAIL } }]);
const port = buildScene(pluginSnapshot(await made.w.tx((t) => made.w.engine.history.view(t, made.w.ai.participant)), 'p1'));
const { monster: MONSTER_ID, snail: SNAIL_ID } = made.ids;

const man = (id: string, extra: Partial<Character> = {}): Character => ({ id, name: `Man ${id}`, source: 'mannequin', position: [0, 0, 0], rotation: [0, 0, 0], proportions: TD.proportionsOf(), scale: 1, color: '#b9c2cc', hidden: false, ...extra });
const prop = (id: string, extra: Partial<Prop> = {}): Prop => ({ id, name: `Prop ${id}`, parent: null, attach: null, shape: 'box', size: [1, 0.6, 0.4], position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: '#9aa5ad', hidden: false, ...extra });
const cut = (id: string, extra: Partial<Shot> = {}): Shot => ({ id, name: `Cut ${id}`, action: '', length: 1, play: [], camera: [], hide: [], ...extra });
const eye = (t: number, extra: object = {}) => ({ t, target: [0, 1, 0] as Vec3, yaw: 30, pitch: 10, distance: 6, fov: 40, roll: 0, ease: 'linear' as const, ...extra });
const turn = (character: string, joint: string, keys: Key[]) => ({ id: `${character}${joint}`, target: { character, joint }, channel: 'rotation' as const, keys });
const move = (target: object, channel: 'rotation' | 'position', keys: Key[]) => ({ id: JSON.stringify([target, channel]), target, channel, keys });

/** 어려운 것을 모은 장면: 돌고 커진 캐릭터, 비율이 다른 마네킹, 손에 쥔 소품, 비스듬히 늘어난 묶음, 거울에 비춘 소품, ease 와 step, 한 바퀴를 넘는 돌림, 감춘 것, 30장에 맞지 않는 길이. */
const mixed = (): SceneBody => ({
  models: port.body.models,
  characters: [
    man('c1', { name: '주인공', position: [1, 0, -2], rotation: [10, 35, -5], proportions: { height: 1.9, shoulders: 1.2, armLength: 1.1, legLength: 0.9, build: 1.3 } }),
    man('c2', { name: 'Beast', source: { model: MONSTER_ID }, proportions: null, scale: 3.1, position: [-6, -0.3, 1], rotation: [0, -140, 4] }),
    man('c3', { name: 'Ghost', hidden: true }),
    man('c4', { name: 'Second beast', source: { model: MONSTER_ID }, proportions: null, scale: 0.4, position: [4, 0, 2] }),
  ],
  props: [
    prop('pr1', { name: 'Table', shape: 'group', position: [2, 0.2, 1], rotation: [0, 40, 12], scale: [2, 1, 0.5] }),
    prop('pr2', { name: 'Cup', parent: 'pr1', position: [0.2, 0.9, 0.1], rotation: [25, 30, 5], scale: [1, 1.5, 1] }),
    prop('pr3', { name: 'Ball', attach: { character: 'c1', joint: 'leftHand' }, shape: 'sphere', radius: 0.1, position: [0.02, -0.12, 0.01], rotation: [0, 0, 30], color: '#d08a3c' }),
    prop('pr4', { name: 'Post', shape: 'cylinder', radius: 0.2, height: 1.4, position: [3, 0.7, -1] }),
    prop('pr5', { name: 'Off', shape: 'cone', radius: 0.2, height: 1, hidden: true }),
    prop('pr6', { name: 'Under off', parent: 'pr5' }),
    prop('pr7', { name: 'Floor', shape: 'plane', size: [10, 8], position: [0, 0, 0] }),
    prop('pr8', { name: 'Mirrored snail', shape: 'model', model: SNAIL_ID, position: [0, 1, 3], rotation: [0, 70, 0], scale: [-0.8, 0.8, 0.8] }),
    prop('pr9', { name: 'Collar', attach: { character: 'c2', joint: 'neck' }, shape: 'cylinder', radius: 0.6, height: 0.1 }),
  ],
  poses: [
    { id: 'ps1', name: 'Reach', character: 'c1', joints: { leftUpperArm: [-70, 10, 20], spine: [12, 4, 0], rightLowerLeg: [60, 0, 0] }, root: [0.1, -0.05, 0.2] },
    { id: 'ps2', name: 'Low', character: 'c2', joints: { neck: [0, 0, -20], tail1: [0, 30, 0], tail2: [0, 25, 5], leftShoulder: [0, -12, 40] }, root: [0, -0.2, 0] },
    { id: 'ps3', name: 'Never shown', character: 'c1', joints: { head: [10, 0, 0] }, root: [0, 0, 0] },
  ],
  clips: [
    { id: 'k1', name: 'Spin', length: 2.21, fps: 30, tracks: [
      turn('c1', 'hips', [[0, 0, 0, 0], [0.7, 0, 120, 0], [1.4, 0, -120, 0], [2.21, 0, 0, 0]]),
      turn('c1', 'leftUpperArm', [[0, -20, 0, 10, 'ease'], [1.05, -150, 20, 30, 'ease'], [2.21, 40, 0, 60]]),
      turn('c1', 'leftLowerArm', [[0, 0, 0, 0, 'step'], [0.5, -90, 0, 0, 'step'], [1.2333, -30, 10, 0, 'step'], [2.21, -120, 0, 0]]),
      turn('c1', 'head', [[0.3, 10, 20, 5]]),
      turn('c1', 'leftLowerLeg', [[0, 0, 0, 0], [2.21, 70, 0, 0]]),
      turn('c1', 'rightUpperArm', [[0, 0, 0, 0], [1.1, -60, 0, -40], [2.21, 20, 30, 0]]),
      turn('c1', 'neck', [[0, 0, 0, 0], [2, 0, 0, 0]]),
      move({ character: 'c1', joint: 'hips' }, 'position', [[0, 0, 0, 0], [1, 0.5, 0.2, 1, 'ease'], [2.21, 0, 0, 2]]),
    ] },
    { id: 'k2', name: 'Storyboard', length: 1.5, fps: 24, tracks: [
      turn('c2', 'neck', [[0, 0, 0, 0, 'ease'], [0.8, 0, 30, 25], [1.5, 0, -40, 0]]),
      turn('c2', 'tail1', [[0, 0, -30, 0], [1.5, 0, 45, 10]]),
      turn('c2', 'leftElbow', [[0, 0, 0, 0], [0.4, 0, 0, 40, 'step'], [1, 0, 0, -20]]),
      move({ prop: 'pr4' }, 'position', [[0, 3, 0.7, -1], [0.5, 4, 0.7, -1, 'step'], [1, -2, 2, 0], [1.5, -2, 1, 0]]),
      move({ prop: 'pr1' }, 'rotation', [[0, 0, 40, 12], [0.75, 0, 170, 12], [1.5, 0, -60, 12]]),
      move({ prop: 'pr3' }, 'position', [[0, 0.02, -0.12, 0.01], [1.5, 0.3, -0.12, 0.01]]),
    ] },
    { id: 'k3', name: 'Nothing', length: 1, fps: 30, tracks: [turn('c1', 'neck', [[0, 0, 0, 0], [1, 0, 0, 0]])] },
  ] as Clip[],
  shots: [
    cut('s1', { name: '첫 컷', action: 'He spins.\nThe beast waits.', length: 1.21, play: [{ clip: 'k1', from: 0.35 }, { pose: 'ps2' }], hide: ['pr3', 'pr7'], camera: [eye(0, { ease: 'ease' }), eye(0.6, { yaw: 100, pitch: 40, distance: 9, roll: 15, fov: 30, ease: 'step' }), eye(0.9, { yaw: -170, pitch: -10, target: [2, 1, 0] }), eye(1.21, { yaw: 160, fov: 22 })] }),
    cut('s2', { length: 1.7, play: [{ pose: 'ps1' }, { clip: 'k2', from: 0 }], hide: ['c1', 'pr1'], camera: [eye(0, { yaw: -60, pitch: 89, distance: 12 })] }),
    cut('s3', { name: 'No camera', length: 0.8 }),
    cut('s4', { length: 1, play: [{ clip: 'k2', from: 0.5 }, { clip: 'k1', from: 1.3 }], hide: ['c2'], camera: [eye(0, { target: [0, 0, 0] }), eye(1, { target: [8, 2, -5], yaw: -150 })] }),
  ],
  camera: { target: [0, 1, 0], yaw: 20, pitch: 15, distance: 8, fov: 35, projection: 'orthographic' },
  light: TD.DEFAULT_LIGHT, scene: TD.DEFAULT_SCENE,
});
const hard = TD.index(mixed(), port.ix.meshes);

// --- glTF 2.0 규격 ---
interface Gltf { json: Any; bin: Uint8Array; read(i: number): number[][] }
const SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const BYTES: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
/** 이 플러그인이 쓰는 칸. 규격에 있는 이름만 적었다. */
const FIELDS: Record<string, string[]> = {
  asset: [], scene: [], scenes: ['nodes'], nodes: ['name', 'children', 'translation', 'rotation', 'scale', 'mesh', 'skin', 'camera', 'extras'], meshes: ['name', 'primitives'], materials: ['name', 'pbrMetallicRoughness', 'doubleSided'],
  skins: ['name', 'joints', 'skeleton', 'inverseBindMatrices'], cameras: ['name', 'type', 'perspective', 'orthographic'], animations: ['name', 'channels', 'samplers', 'extras'],
  accessors: ['bufferView', 'byteOffset', 'componentType', 'count', 'type', 'min', 'max'], bufferViews: ['buffer', 'byteOffset', 'byteLength', 'byteStride', 'target'], buffers: ['byteLength'],
};
function open(bytes: Uint8Array): Gltf {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => v.getUint32(at, true);
  assert.deepEqual([u32(0), u32(4), u32(8)], [0x46546c67, 2, bytes.length], 'glTF 표시, 버전, 전체 길이');
  assert.equal(u32(16), 0x4e4f534a, '첫 덩어리는 JSON');
  const size = u32(12);
  assert.equal(size % 4, 0);
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + size)));
  const at = 20 + size;
  if (at === bytes.length) { assert.equal(json.buffers, undefined); return { json, bin: new Uint8Array(), read: () => [] }; }
  assert.equal(u32(at + 4), 0x004e4942, '둘째 덩어리는 BIN');
  assert.equal(u32(at) % 4, 0);
  assert.equal(at + 8 + u32(at), bytes.length, '남는 바이트가 없다');
  const bin = bytes.subarray(at + 8);
  const b = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const get: Record<number, (o: number) => number> = { 5121: (o) => b.getUint8(o), 5123: (o) => b.getUint16(o, true), 5125: (o) => b.getUint32(o, true), 5126: (o) => b.getFloat32(o, true) };
  const read = (i: number) => {
    const a = json.accessors[i];
    const w = json.bufferViews[a.bufferView];
    const n = SIZE[a.type];
    const step = w.byteStride ?? n * BYTES[a.componentType];
    return Array.from({ length: a.count }, (_, k) => Array.from({ length: n }, (_x, c) => get[a.componentType](w.byteOffset + a.byteOffset + k * step + c * BYTES[a.componentType])));
  };
  return { json, bin, read };
}
/** 규격이 꼭 지키라고 한 것과 권한 것을 본다. 쓰이지 않는 것이 남아 있는지도 본다. */
function spec(bytes: Uint8Array): Gltf {
  const g = open(bytes);
  const { json, bin, read } = g;
  assert.equal(json.asset.version, '2.0');
  const list = (k: string): Any[] => json[k] ?? [];
  for (const [k, v] of Object.entries(json)) {
    ok(FIELDS[k], `모르는 칸 ${k}`);
    if (Array.isArray(v)) { ok(v.length > 0, `${k} 는 비어 있으면 적지 않는다`); for (const x of v) for (const f of Object.keys(x)) ok(FIELDS[k].includes(f), `${k} 의 모르는 칸 ${f}`); }
  }
  // 바이트
  if (json.buffers) { assert.equal(json.buffers.length, 1); const d = bin.length - json.buffers[0].byteLength; ok(d >= 0 && d <= 3, `BIN 은 buffer 보다 3바이트까지만 길다: ${d}`); }
  let end = 0;
  for (const v of list('bufferViews')) {
    assert.equal(v.buffer, 0);
    assert.equal(v.byteOffset, end, '겹치거나 비는 곳이 없다');
    end = v.byteOffset + v.byteLength;
    ok(v.byteLength > 0 && end <= json.buffers[0].byteLength);
    if (v.byteStride !== undefined) ok(v.target === 34962 && v.byteStride % 4 === 0 && v.byteStride >= 4 && v.byteStride <= 252);
  }
  const uses = new Map<number, Set<string>>();
  const use = (i: number, how: string) => {
    ok(Number.isInteger(i) && i >= 0 && i < list('accessors').length, `없는 accessor ${i}`);
    uses.set(i, (uses.get(i) ?? new Set()).add(how));
    return { a: json.accessors[i], view: json.bufferViews[json.accessors[i].bufferView] };
  };
  for (const [i, a] of list('accessors').entries()) {
    const v = json.bufferViews[a.bufferView];
    ok(v && SIZE[a.type] && BYTES[a.componentType] && a.count >= 1);
    const w = BYTES[a.componentType];
    const item = SIZE[a.type] * w;
    assert.equal(a.byteOffset % w, 0);
    assert.equal((v.byteOffset + a.byteOffset) % w, 0);
    if (v.target === 34962) ok(a.byteOffset % 4 === 0 && v.byteStride >= item, '정점의 값은 4바이트에 맞춘다');
    ok(a.byteOffset + (v.byteStride ?? item) * (a.count - 1) + item <= v.byteLength, `accessor ${i} 가 bufferView 를 넘는다`);
    const rows = read(i);
    ok(rows.every((r) => r.every(Number.isFinite)));
    assert.equal(a.min === undefined, a.max === undefined);
    if (a.min) for (let c = 0; c < SIZE[a.type]; c += 1) { assert.equal(a.min[c], rows.reduce((m, r) => Math.min(m, r[c]), Infinity)); assert.equal(a.max[c], rows.reduce((m, r) => Math.max(m, r[c]), -Infinity)); }
  }
  // node 의 나무: 부모는 하나, 고리 없음, 모두 장면에서 닿는다
  const parent = new Map<number, number>();
  for (const [i, n] of list('nodes').entries()) {
    if (n.children) { ok(n.children.length > 0); for (const c of n.children) { ok(json.nodes[c] && !parent.has(c), `node ${c} 의 부모가 둘이다`); parent.set(c, i); } }
    if (n.rotation) ok(n.rotation.length === 4 && Math.abs(Math.hypot(...n.rotation) - 1) < 1e-6 && n.rotation.every((x: number) => Math.abs(x) <= 1));
    for (const k of ['translation', 'scale']) if (n[k]) ok(n[k].length === 3 && n[k].every(Number.isFinite));
    assert.equal(typeof n.name, 'string');
    assert.equal(n.skin !== undefined, n.mesh !== undefined && json.meshes[n.mesh].primitives[0].attributes.JOINTS_0 !== undefined, 'skin 과 JOINTS_0 은 함께 있다');
  }
  assert.equal(json.scene, 0);
  const seen = new Set<number>();
  const visit = (i: number) => { ok(!seen.has(i)); seen.add(i); for (const c of json.nodes[i].children ?? []) visit(c); };
  for (const i of json.scenes[0].nodes) { ok(!parent.has(i), '장면의 맨 위 node 는 부모가 없다'); visit(i); }
  assert.equal(seen.size, json.nodes.length);
  const usedBy = (k: string, what: number[]) => assert.deepEqual([...new Set(what)].sort((a, b) => a - b), list(k).map((_, i) => i), `${k} 는 모두 쓰이고 모두 있다`);
  const having = (k: string) => list('nodes').flatMap((n) => (n[k] === undefined ? [] : [n[k]]));
  usedBy('meshes', having('mesh')); usedBy('skins', having('skin')); usedBy('cameras', having('camera'));
  usedBy('materials', list('meshes').flatMap((m) => m.primitives.map((p: Any) => p.material)));
  // 모양
  for (const [mi, m] of list('meshes').entries()) {
    ok(m.primitives.length > 0);
    for (const p of m.primitives) {
      const pos = use(p.attributes.POSITION, 'position');
      ok(pos.view.target === 34962 && pos.a.type === 'VEC3' && pos.a.componentType === 5126 && pos.a.min);
      const idx = use(p.indices, 'index');
      ok(idx.view.target === 34963 && idx.view.byteStride === undefined && idx.a.type === 'SCALAR' && [5123, 5125].includes(idx.a.componentType) && idx.a.count % 3 === 0);
      for (const [k] of read(p.indices)) ok(k < pos.a.count && (idx.a.componentType !== 5123 || k < 65535));
      assert.equal(p.attributes.JOINTS_0 === undefined, p.attributes.WEIGHTS_0 === undefined);
      if (p.attributes.JOINTS_0 === undefined) continue;
      const joint = use(p.attributes.JOINTS_0, 'joint');
      const weight = use(p.attributes.WEIGHTS_0, 'weight');
      ok(joint.a.type === 'VEC4' && [5121, 5123].includes(joint.a.componentType) && weight.a.type === 'VEC4' && weight.a.componentType === 5126 && joint.a.count === pos.a.count && weight.a.count === pos.a.count);
      const most = Math.min(...list('nodes').filter((n) => n.skin !== undefined && n.mesh === mi).map((n) => json.skins[n.skin].joints.length));
      const w = read(p.attributes.WEIGHTS_0);
      read(p.attributes.JOINTS_0).forEach((j, n) => {
        const on = [0, 1, 2, 3].filter((k) => w[n][k] !== 0);
        ok(w[n].every((x) => x >= 0 && x <= 1) && Math.abs(w[n].reduce((a, b) => a + b, 0) - 1) <= 2e-7 * on.length, `무게의 합: ${w[n]}`);
        assert.equal(new Set(on.map((k) => j[k])).size, on.length, '한 점에 같은 관절이 두 번 있지 않다');
        for (let k = 0; k < 4; k += 1) ok(on.includes(k) ? j[k] < most : j[k] === 0, '무게가 없는 칸의 관절은 0');
      });
    }
  }
  for (const s of list('skins')) {
    ok(s.joints.length > 0 && new Set(s.joints).size === s.joints.length && s.joints.every((j: number) => json.nodes[j]));
    const top = (n: number): number[] => (parent.has(n) ? [n, ...top(parent.get(n)!)] : [n]);
    ok(s.joints.every((j: number) => top(j).includes(s.skeleton)), 'skeleton 은 모든 관절의 위에 있다');
    const { a, view } = use(s.inverseBindMatrices, 'bind');
    ok(a.type === 'MAT4' && a.componentType === 5126 && a.count === s.joints.length && view.target === undefined && view.byteStride === undefined);
    for (const m of read(s.inverseBindMatrices)) assert.deepEqual([m[3], m[7], m[11], m[15]], [0, 0, 0, 1]);
  }
  for (const m of list('materials')) { const p = m.pbrMetallicRoughness; ok(p.baseColorFactor.length === 4 && p.baseColorFactor.every((x: number) => x >= 0 && x <= 1) && m.doubleSided === true && p.metallicFactor === 0); }
  for (const c of list('cameras')) {
    assert.deepEqual(Object.keys(c).filter((k) => k === 'perspective' || k === 'orthographic'), [c.type]);
    if (c.type === 'perspective') ok(c.perspective.yfov > 0 && c.perspective.yfov < Math.PI && c.perspective.znear > 0 && c.perspective.aspectRatio > 0);
    else ok(c.orthographic.xmag > 0 && c.orthographic.ymag > 0 && c.orthographic.znear >= 0 && c.orthographic.zfar > c.orthographic.znear);
  }
  // 움직임
  assert.equal(new Set(list('animations').map((a) => a.name)).size, list('animations').length, '움직임의 이름은 저마다 다르다');
  for (const x of list('animations')) {
    ok(x.channels.length > 0 && x.samplers.length > 0);
    assert.equal(new Set(x.channels.map((c: Any) => `${c.target.node} ${c.target.path}`)).size, x.channels.length, '같은 값을 두 채널이 움직이지 않는다');
    assert.deepEqual(x.channels.map((c: Any) => c.sampler).sort((a: number, b: number) => a - b), x.samplers.map((_: Any, i: number) => i));
    for (const c of x.channels) {
      const s = x.samplers[c.sampler];
      const node = json.nodes[c.target.node];
      ok(node && ['translation', 'rotation', 'scale'].includes(c.target.path) && ['LINEAR', 'STEP'].includes(s.interpolation));
      const input = use(s.input, 'motion');
      const output = use(s.output, 'motion');
      ok(input.a.type === 'SCALAR' && input.a.componentType === 5126 && input.a.min && output.a.componentType === 5126 && output.a.count === input.a.count && output.a.type === (c.target.path === 'rotation' ? 'VEC4' : 'VEC3'));
      ok(input.view.target === undefined && output.view.target === undefined);
      const t = read(s.input).map((r) => r[0]);
      ok(t[0] >= 0 && t.every((v, i) => i === 0 || v > t[i - 1]), '시각은 늘 커진다');
      const v = read(s.output);
      if (c.target.path === 'rotation') v.forEach((q, i) => { ok(Math.abs(Math.hypot(...q) - 1) < 1e-6); if (i) ok(q.reduce((m, y, k) => m + y * v[i - 1][k], 0) >= 0, '이웃한 사원수의 부호가 맞다'); });
      // 움직이지 않는 채널은 없다: 값이 바뀌거나, 바뀌지 않아도 node 의 값과 다르다
      const rest: number[] = node[c.target.path] ?? { translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }[c.target.path as 'scale'];
      const sign = c.target.path === 'rotation' && rest.reduce((m, y, k) => m + y * v[0][k], 0) < 0 ? -1 : 1;
      ok(v.some((q) => q.some((y, k) => Math.abs(y * sign - rest[k]) > 1e-7)), `움직이지 않는 채널이 있다: ${x.name} ${node.name} ${c.target.path}`);
    }
  }
  assert.equal(uses.size, list('accessors').length, '쓰이지 않는 accessor 가 없다');
  const views = new Map<number, Set<string>>();
  for (const [i, how] of uses) for (const h of how) views.set(json.accessors[i].bufferView, (views.get(json.accessors[i].bufferView) ?? new Set()).add(h));
  for (const how of views.values()) assert.equal(how.size, 1, '한 bufferView 는 한 가지 일에만 쓴다');
  return g;
}

// --- Three.js 로 다시 읽기 ---
interface Opened { gltf: Any; json: Any; nodes: Any[]; play(name: string | null, t: number): void }
async function reopen(bytes: Uint8Array<ArrayBuffer>): Promise<Opened> {
  const { json } = spec(bytes);
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '');
  const nodes: Any[] = await Promise.all(json.nodes.map((_: Any, i: number) => gltf.parser.getDependency('node', i)));
  let now: { name: string; mixer: Any; action: Any } | null = null;
  return { gltf, json, nodes, play(name, t) {
    // 멈추면 Three.js 가 쉬는 값으로 되돌린다
    if (now && now.name !== name) { now.mixer.stopAllAction(); now = null; }
    if (name !== null) {
      if (!now) {
        const clip = gltf.animations.find((x: Any) => x.name === name);
        ok(clip, `${name} 움직임이 있다`);
        const mixer = new THREE.AnimationMixer(gltf.scene);
        const action = mixer.clipAction(clip);
        action.setLoop(THREE.LoopOnce); action.clampWhenFinished = true;
        now = { name, mixer, action };
      }
      // 끝에 닿으면 Three.js 가 재생을 멈추므로 다시 켠다
      now.action.reset().play();
      now.mixer.setTime(t);
    }
    gltf.scene.updateMatrixWorld(true);
  } };
}
const rows = (m: Any): number[] => { const e = m.elements; return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]]; };
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const TURN = [0, 1, 2, 4, 5, 6, 8, 9, 10];
interface Miss { joint: number; turn: number; prop: number; point: number; eye: number; view: number; hidden: number }
const none = (): Miss => ({ joint: 0, turn: 0, prop: 0, point: 0, eye: 0, view: 0, hidden: 0 });
/**
 * 파일의 지금 모습과 TD 의 when 을 견주어 가장 큰 차이를 miss 에 모은다. joint, prop, point, eye 는 위치의 거리(m), turn 은 관절과 소품의 방향(크기까지 곱한 3x3, 캐릭터는 크기로 나눈다)의 차이,
 * view 는 카메라의 방향(도), hidden 은 감춘 것이 아직 가진 크기(m)다. 점은 파일에 있는 차례와 TD 의 차례가 같다.
 */
function compare(o: Opened, ix: Index, when: When, miss: Miss, points = true) {
  const world = TD.worldAt(ix, when);
  const at = new Map<string, number>();
  const body = new Map<string, number>();
  o.json.nodes.forEach((n: Any, i: number) => { if (n.extras?.record && n.skin === undefined) at.set(n.extras.record, i); if (n.mesh !== undefined) body.set(n.extras.record, i); });
  const vertices = (i: number): Vec3[] => {
    const out: Vec3[] = [];
    const p = new THREE.Vector3();
    // 부분이 여럿이면 node 아래에 부분마다 하나씩 있다. 아래에 딸린 다른 물체(record 가 있다)는 뺀다
    for (const m of [o.nodes[i], ...o.nodes[i].children.filter((x: Any) => !x.userData.record)]) if (m.isMesh) for (let k = 0; k < m.geometry.attributes.position.count; k += 1) { m.getVertexPosition(k, p); p.applyMatrix4(m.matrixWorld); out.push([p.x, p.y, p.z]); }
    return out;
  };
  for (const [id, i] of at) {
    const c = ix.characters.get(id);
    if (ix.shots.has(id)) continue;
    if (world.hidden.has(id)) { if (body.has(id)) { const v = vertices(body.get(id)!); for (const p of v) miss.hidden = Math.max(miss.hidden, gap(p, v[0])); } continue; }
    if (c) {
      const { W } = world.characters.get(id)!;
      const { joints } = o.json.skins[o.json.nodes[body.get(id)!].skin];
      assert.equal(joints.length, W.length);
      W.forEach((w, k) => {
        const m = rows(o.nodes[joints[k]].matrixWorld);
        miss.joint = Math.max(miss.joint, gap(TD.mPos(m), TD.mPos(w)));
        for (const n of TURN) miss.turn = Math.max(miss.turn, Math.abs(m[n] - w[n]) / c.scale);
      });
    } else {
      const m = rows(o.nodes[i].matrixWorld);
      const want = world.props.get(id)!;
      miss.prop = Math.max(miss.prop, gap(TD.mPos(m), TD.mPos(want)));
      for (const n of TURN) miss.turn = Math.max(miss.turn, Math.abs(m[n] - want[n]));
    }
    if (points && body.has(id)) {
      const frames = world.characters.get(id);
      const want = TD.bodyParts(ix, id).flatMap((p) => TD.placePoints(p, frames?.S ?? null, frames?.base ?? world.props.get(id)!));
      const got = vertices(body.get(id)!);
      assert.equal(got.length * 3, want.length, `${id} 의 점의 수`);
      got.forEach((p, n) => { miss.point = Math.max(miss.point, gap(p, want.slice(n * 3, n * 3 + 3))); });
    }
  }
  if (when && 'shot' in when) {
    const want = TD.shotCamera(ix, when.shot, when.t);
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    o.nodes[at.get(when.shot)!].matrixWorld.decompose(p, q, new THREE.Vector3());
    miss.eye = Math.max(miss.eye, gap([p.x, p.y, p.z], want.eye));
    miss.view = Math.max(miss.view, TD.qAngle([q.x, q.y, q.z, q.w], want.q));
  }
}
interface Log { diagnostic(m: string): void }
const within = (t: Log, what: string, miss: Miss, limit: Miss) => {
  t.diagnostic(`${what}: ${Object.entries(miss).map(([k, v]) => `${k} ${v.toExponential(1)}`).join(', ')}`);
  for (const k of Object.keys(miss) as Array<keyof Miss>) ok(miss[k] <= limit[k], `${what}: ${k} 의 차이가 ${miss[k]} 로 ${limit[k]} 를 넘는다`);
};
// 적은 시각에서의 허용 차이: 위치 0.1mm, 방향 0.0001, 카메라의 방향 0.01도. 파일의 값은 32비트 소수다
const TIGHT: Miss = { joint: 1e-4, turn: 1e-4, prop: 1e-4, point: 1e-4, eye: 1e-4, view: 0.01, hidden: 1e-6 };

const glb = toGlb(hard);
const opened = await reopen(glb.bytes);

test('GLB 규격: 어려운 장면과 항구 장면이 glTF 2.0 의 규칙을 지키고 같은 입력에서 같은 바이트가 나온다', () => {
  spec(glb.bytes);
  assert.deepEqual(toGlb(TD.index(mixed(), port.ix.meshes)).bytes, glb.bytes);
  const a = toGlb(port.ix).bytes;
  spec(a);
  assert.deepEqual(toGlb(TD.index(structuredClone(port.body), port.ix.meshes)).bytes, a);
});

test('쉬는 자세: 관절, 휜 점, 소품이 TD 와 같고 이름과 부모가 그대로다', (t) => {
  const miss = none();
  opened.play(null, 0);
  compare(opened, hard, null, miss);
  within(t, '쉬는 자세', miss, TIGHT);
  const { json } = opened;
  const find = (name: string) => json.nodes.findIndex((n: Any) => n.name === name);
  const under = (name: string) => json.nodes.findIndex((n: Any) => n.children?.includes(find(name)));
  assert.equal(under('Cup'), find('Table'));
  assert.equal(json.nodes[under('Ball')].name, 'leftHand');
  assert.equal(json.nodes[under('Collar')].name, 'neck');
  assert.equal(json.nodes[under('hips')].name, '주인공');
  assert.equal(json.nodes[find('주인공 body')].skin, 0);
  // 감춘 것과 그 아래의 것은 없고 알린다
  for (const name of ['Ghost', 'Off', 'Under off']) assert.equal(find(name), -1);
  ok(glb.notes.some((n) => /^Hidden in the scene.*"Ghost", "Off", "Under off"/.test(n)), glb.notes.join('\n'));
  ok(glb.notes.some((n) => /poses by themselves: "Never shown"\./.test(n)), glb.notes.join('\n'));
  // 같은 모양을 쓰는 두 캐릭터는 mesh 하나를 함께 쓰고, 부분마다 이름과 색이 있다
  const beast = json.nodes[find('Beast body')].mesh;
  assert.equal(json.nodes[find('Second beast body')].mesh, beast);
  const parts = port.ix.models.get(MONSTER_ID)!.parts;
  assert.deepEqual(json.meshes[beast].primitives.map((p: Any) => json.materials[p.material].name), parts.map((p) => p.name));
  // 색은 선형으로 적는다. Three.js 로 다시 sRGB 로 바꾸면 처음 색이다
  const color = new THREE.Color().fromArray(json.materials[json.meshes[beast].primitives[1].material].pbrMetallicRoughness.baseColorFactor);
  assert.equal(`#${color.getHexString()}`, parts[1].color);
});

test('클립: 적은 시각과 키의 시각에서 TD 와 같다(ease, step, 한 바퀴를 넘는 돌림, 쥔 소품, 늘어난 묶음 안의 소품)', (t) => {
  for (const [name, id] of [['Spin', 'k1'], ['Storyboard 2', 'k2']] as const) {
    const clip = hard.clips.get(id)!;
    ok(Math.abs(opened.gltf.animations.find((x: Any) => x.name === name).duration - clip.length) < 1e-6, '길이가 클립과 같다');
    const miss = none();
    for (let n = 0; n / 30 <= clip.length; n += 1) { opened.play(name, n / 30); compare(opened, hard, { clip: id, t: n / 30 }, miss, n % 6 === 0); }
    within(t, `${name} 초당 30장`, miss, TIGHT);
    // 키의 시각과 그 바로 앞: step 이 섞이지 않는다
    const keyed = none();
    for (const s of new Set(clip.tracks.flatMap((x) => x.keys.map((k) => k[0])))) for (const d of [-2e-4, 0, 1e-6]) if (s + d >= 0 && s + d <= clip.length) { opened.play(name, s + d); compare(opened, hard, { clip: id, t: s + d }, keyed, false); }
    within(t, `${name} 키의 앞뒤`, keyed, TIGHT);
    // 적은 시각의 사이: 초당 30장 사이를 곧게 이은 것이라 ease 로 빠르게 도는 팔의 끝에서 1mm 남짓 다르다
    const between = none();
    for (let s = 0.0171; s < clip.length; s += 0.0333) { opened.play(name, s); compare(opened, hard, { clip: id, t: s }, between, false); }
    within(t, `${name} 장면 사이`, between, { ...TIGHT, joint: 2e-3, turn: 3e-3, prop: 2e-3 });
  }
  // 움직이지 않는 관절과 클립은 없다
  const spin = opened.json.animations.find((a: Any) => a.name === 'Spin');
  ok(!spin.channels.some((c: Any) => opened.json.nodes[c.target.node].name === 'neck'));
  ok(!opened.json.animations.some((a: Any) => a.name === 'Nothing'));
  ok(glb.notes.some((n) => /move nothing.*"Nothing"/.test(n)));
  // 갑자기 바뀌기만 하는 관절은 바뀌는 순간만 적는다: 0, 0.5, 1.2333, 2.21
  const arm = spin.samplers[spin.channels.find((c: Any) => opened.json.nodes[c.target.node].name === 'leftLowerArm').sampler];
  assert.deepEqual([arm.interpolation, opened.json.accessors[arm.input].count], ['STEP', 4]);
});

test('Storyboard: 컷을 이은 움직임과 카메라가 TD 와 같고, 컷이 바뀌는 순간에 앞뒤가 섞이지 않으며, 감춘 것은 크기가 0 이다', (t) => {
  const starts = [0, 1.21, 2.91, 3.71, 4.71];
  const ids = [...hard.shots.keys()];
  const miss = none();
  for (let k = 0; k <= 141; k += 1) { const s = k / 30; const n = starts.findLastIndex((x) => x <= s); opened.play('Storyboard', s); compare(opened, hard, { shot: ids[n], t: s - starts[n] }, miss, k % 10 === 0); }
  within(t, 'Storyboard 초당 30장', miss, TIGHT);
  const edge = none();
  for (const [n, id] of ids.entries()) {
    const length = starts[n + 1] - starts[n];
    for (const d of [0, 1e-5, length - 2e-5]) { opened.play('Storyboard', starts[n] + d); compare(opened, hard, { shot: id, t: d }, edge); }
  }
  within(t, '컷이 바뀌는 순간', edge, TIGHT);
  ok(Math.abs(opened.gltf.animations[0].duration - 4.71) < 1e-6);
  // 감춘 것: s2 의 주인공, 그리고 주인공이 쥔 공
  opened.play('Storyboard', 2);
  const find = (name: string) => opened.json.nodes.findIndex((n: Any) => n.name === name);
  assert.equal(opened.nodes[find('Ball')].matrixWorld.determinant(), 0);
  const { channels, samplers } = opened.json.animations[0];
  const hide = channels.filter((c: Any) => c.target.path === 'scale');
  assert.deepEqual(hide.map((c: Any) => opened.json.nodes[c.target.node].name).sort(), ['Ball', 'Beast', 'Floor', 'Table', '주인공']);
  ok(hide.every((c: Any) => samplers[c.sampler].interpolation === 'STEP'));
});

test('카메라: 컷마다 번호와 이름, 렌즈, extras. 움직이는 렌즈는 첫 값으로 쓰고 알린다', () => {
  const { json, nodes } = opened;
  const cams = json.nodes.filter((n: Any) => n.camera !== undefined);
  assert.deepEqual(cams.map((n: Any) => n.name), ['shot-1 첫 컷', 'shot-2 Cut s2', 'shot-3 No camera', 'shot-4 Cut s4']);
  assert.deepEqual(cams[0].extras, { record: 's1', shot: 1, start: 0, length: 1.21, action: 'He spins.\nThe beast waits.', fovKeys: [{ t: 0, fov: 40, ease: 'ease' }, { t: 0.6, fov: 30, ease: 'step' }, { t: 0.9, fov: 40, ease: 'linear' }, { t: 1.21, fov: 22, ease: 'linear' }] });
  assert.deepEqual([cams[3].extras.start, cams[3].extras.length, cams[3].extras.fovKeys], [3.71, 1, undefined]);
  assert.equal(glb.notes.filter((n) => /lens moves in cut 1 "첫 컷"/.test(n)).length, 1);
  const three = nodes[json.nodes.indexOf(cams[0])];
  ok(three.isPerspectiveCamera && Math.abs(three.fov - 40) < 1e-9 && Math.abs(three.aspect - 16 / 9) < 1e-9 && three.userData.shot === 1);
  // 카메라가 없는 컷은 장면의 시점을 쓴다. 여기서는 원근이 없다. 보이는 크기가 TD.lensOf 와 같다
  const flat = nodes[json.nodes.indexOf(cams[2])];
  ok(flat.isOrthographicCamera);
  const lens = TD.lensOf({ ...hard.camera, roll: 0 }, 1600, 900);
  ok(Math.abs(flat.top - 450 / lens.k) < 1e-6 && Math.abs(flat.right - 800 / lens.k) < 1e-6);
  // 움직이는 카메라에 비친 점의 곳이 TD 의 그림과 같다
  opened.play('Storyboard', 4.21);
  const cam = nodes[json.nodes.indexOf(cams[3])];
  cam.updateProjectionMatrix();
  const p = new THREE.Vector3(1, 1.5, -2).project(cam);
  const want = TD.project(TD.lensOf(TD.worldAt(hard, { shot: 's4', t: 0.5 }).camera, 1600, 900), [1, 1.5, -2])!;
  ok(Math.hypot((p.x + 1) * 800 - want[0], (1 - p.y) * 450 - want[1]) < 0.5, `${(p.x + 1) * 800} ${(1 - p.y) * 450} ${want}`);
});

test('only 와 shots: 고른 것과 그 아래의 것, 자리를 정하는 위의 것만 들어가고, 모르는 id 와 받지 않은 모양은 거절한다', async (t) => {
  const names = (b: Uint8Array) => spec(b).json.nodes.map((n: Any) => n.name) as string[];
  // 쥔 공만: 손까지의 관절만 있고 몸은 없다
  const ball = toGlb(hard, { only: ['pr3'], shots: [] });
  assert.deepEqual(names(ball.bytes), ['주인공', 'hips', 'spine', 'chest', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'Ball']);
  const one = await reopen(ball.bytes);
  assert.deepEqual(one.json.animations.map((a: Any) => a.name), ['Spin', 'Storyboard 2']);
  let far = 0;
  for (const s of [0, 0.7, 1.4, 2]) { one.play('Spin', s); far = Math.max(far, gap(TD.mPos(rows(one.nodes[8].matrixWorld)), TD.mPos(TD.worldAt(hard, { clip: 'k1', t: s }).props.get('pr3')!))); }
  t.diagnostic(`쥔 공만 내보낸 것의 차이 ${far.toExponential(1)} m`);
  ok(far < 1e-4);
  // 묶음을 고르면 안의 것까지, 감춘 것도 바로 고르면 들어간다
  assert.deepEqual(names(toGlb(hard, { only: ['pr1'], shots: [] }).bytes), ['Table', 'Cup']);
  assert.deepEqual(names(toGlb(hard, { only: ['pr5'], shots: [] }).bytes), ['Off', 'Under off']);
  // 컷을 고르면 그 컷만 이어지고 번호는 전체의 차례다
  const two = spec(toGlb(hard, { only: ['c2'], shots: ['s4', 's2'] }).bytes).json;
  assert.deepEqual(two.nodes.filter((n: Any) => n.camera !== undefined).map((n: Any) => [n.name, n.extras.start]), [['shot-2 Cut s2', 0], ['shot-4 Cut s4', 1.7]]);
  assert.throws(() => toGlb(hard, { only: ['c9'] }), /There is no character or prop c9/);
  assert.throws(() => toGlb(hard, { shots: ['s9'] }), /There is no cut s9/);
  assert.throws(() => toGlb(TD.index(mixed(), {})), /points of "Monster" are not loaded yet/);
  assert.throws(() => toGlb(TD.index({ ...mixed(), characters: [], props: [], shots: [], clips: [] })), /nothing to write/);
  // 멈춘 카메라만 있어도 파일이 된다
  const still = toGlb(TD.index({ ...mixed(), characters: [], props: [], clips: [], poses: [], shots: [cut('s1', { camera: [eye(0)] })] }));
  assert.equal(spec(still.bytes).json.animations, undefined);
  ok(still.notes.some((n) => /Nothing moves in the cuts/.test(n)));
  // 움직이는 것이 첫 컷의 카메라뿐이어도 움직임의 길이는 컷 전체의 길이다
  const pan = toGlb(TD.index({ ...mixed(), characters: [], props: [], clips: [], poses: [], shots: [cut('s1', { camera: [eye(0), eye(1, { yaw: 60 })] }), cut('s2', { length: 2, camera: [eye(0)] })] }));
  assert.equal((await reopen(pan.bytes)).gltf.animations[0].duration, 3);
});

test('항구 장면: 컷마다 TD 와 같고, 크기와 만드는 시간', async (t) => {
  const times = Array.from({ length: 5 }, () => { const i = TD.index(port.body, port.ix.meshes); const a = performance.now(); toGlb(i); return performance.now() - a; }).sort((a, b) => a - b);
  const { bytes, notes } = toGlb(port.ix);
  const o = await reopen(bytes);
  const bin = o.json.buffers[0].byteLength;
  t.diagnostic(`크기 ${(bytes.length / 1024).toFixed(0)} KB(JSON ${((bytes.length - bin) / 1024).toFixed(0)} KB), 만드는 시간 ${times.map((x) => x.toFixed(0)).join(', ')} ms, 컷 ${port.order.length}개 ${port.length}초, node ${o.json.nodes.length}개, 움직임 ${o.json.animations.map((a: Any) => `${a.name}(채널 ${a.channels.length})`).join(', ')}`);
  for (const n of notes) t.diagnostic(`알림: ${n}`);
  const miss = none();
  for (const id of port.order) {
    const start = port.starts.get(id)!;
    const { length } = port.ix.shots.get(id)!;
    // 컷의 처음, 그리고 컷의 가운데와 끝에 가까운 초당 30장의 시각
    for (const s of [start, Math.floor((start + length * 0.5) * 30) / 30, Math.ceil((start + length) * 30 - 1) / 30]) { o.play('Storyboard', s); compare(o, port.ix, { shot: id, t: Math.max(0, s - start) }, miss); }
  }
  within(t, '항구', miss, TIGHT);
  ok(bytes.length < 3e6 && times[2] < 2000);
});

// --- BVH ---
/** BVH 를 Three.js 로 읽어 장마다 관절의 실제 위치(cm 에서 m 로)와 방향을 TD 와 견준다. */
function readBvh(ix: Index, character: string, clip: string) {
  const { text, notes } = toBvh(ix, { character, clip });
  const { skeleton, clip: motion } = new BVHLoader().parse(text);
  const c = ix.characters.get(character)!;
  const tree = TD.jointTree(ix, character);
  const bones = skeleton.bones.filter((b: Any) => b.name !== 'ENDSITE');
  assert.deepEqual(bones.map((b: Any) => b.name).sort(), tree.map((j) => j.key).sort());
  const mixer = new THREE.AnimationMixer(skeleton.bones[0]);
  const action = mixer.clipAction(motion);
  action.setLoop(THREE.LoopOnce); action.clampWhenFinished = true;
  const frames = Number(/Frames: (\d+)/.exec(text)![1]);
  const miss = { joint: 0, turn: 0 };
  for (let f = 0; f < frames; f += 1) {
    action.reset().play();
    mixer.setTime(f / 30);
    skeleton.bones[0].updateMatrixWorld(true);
    const { W } = TD.worldAt(ix, { clip, t: Math.min(ix.clips.get(clip)!.length, f / 30) }).characters.get(character)!;
    tree.forEach((j, i) => {
      const m = rows(bones.find((b: Any) => b.name === j.key).matrixWorld);
      miss.joint = Math.max(miss.joint, gap(TD.mulS(TD.mPos(m), 0.01), TD.mPos(W[i])));
      for (const n of TURN) miss.turn = Math.max(miss.turn, Math.abs(m[n] - W[i][n] / c.scale));
    });
  }
  return { text, notes, miss, frames, bones };
}

test('BVH: 돌고 커진 괴수와 비율이 다른 마네킹의 관절 위치와 방향이 장마다 TD 와 같다', (t) => {
  for (const [character, clip, frames] of [['c1', 'k1', 68], ['c2', 'k2', 46]] as const) {
    const r = readBvh(hard, character, clip);
    t.diagnostic(`${character} ${clip}: 관절 ${r.miss.joint.toExponential(1)} m, 방향 ${r.miss.turn.toExponential(1)}, ${r.frames}장, ${(r.text.length / 1024).toFixed(0)} KB`);
    ok(r.miss.joint < 1e-3 && r.miss.turn < 1e-3, JSON.stringify(r.miss));
    // 2.21초는 30분의 1초에 맞지 않는다. 끝의 자세까지 담도록 한 장이 더 있다
    assert.equal(r.frames, frames);
  }
  const { text, notes, bones } = readBvh(hard, 'c1', 'k1');
  assert.match(text, /^HIERARCHY\nROOT hips\n\{\n {2}OFFSET 0 0 0\n {2}CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n {2}JOINT spine\n/);
  assert.match(text, /\nFrames: 68\nFrame Time: 0\.03333333\n/);
  assert.deepEqual(notes, []);
  // 한 장의 값의 수는 채널의 수와 같고, 이웃한 장의 각도가 한 바퀴를 건너뛰지 않는다
  const lines = text.trimEnd().split('\n');
  const motion = lines.slice(lines.findIndex((l) => l.startsWith('Frame Time')) + 1).map((l) => l.split(' ').map(Number));
  ok(motion.length === 68 && motion.every((l) => l.length === 3 + 21 * 3 && l.every(Number.isFinite)));
  const spin = motion.map((l) => l[5]);
  ok(Math.max(...spin.slice(1).map((v, i) => Math.abs(v - spin[i]))) < 60, '뿌리의 y 각도가 이어진다');
  ok(Math.max(...spin) - Math.min(...spin) > 180, '뿌리가 한쪽으로 계속 돈다');
  // 끝 관절마다 End Site: 머리의 끝은 정수리 쪽이다
  assert.equal(text.match(/End Site/g)!.length, 5);
  const top = bones.find((b: Any) => b.name === 'head').children[0].position;
  ok(top.y > 12 && top.y < 25 && Math.abs(top.x) < 1, `${top.x} ${top.y} ${top.z}`);
});

test('BVH: 이름을 안전하게 바꾸고, 쓸 수 없는 것은 까닭을 말한다', () => {
  const joints = [['big hip', null, [0, 1, 0]], ['arm{1}', 'big hip', [0, 1.5, 0]], ['arm 1 ', 'big hip', [0.5, 1.5, 0]], ['머리', 'arm{1}', [0, 2, 0]]] as never;
  const ix = TD.index({ ...mixed(), props: [], models: [{ id: 'm1', name: 'Odd', joints, parts: [], digest: '' }], characters: [man('c1', { source: { model: 'm1' }, proportions: null }), man('c2')], clips: [
    { id: 'k1', name: 'Wave', length: 0.1, fps: 30, tracks: [turn('c1', 'arm{1}', [[0, 0, 0, 0], [0.1, 30, 0, 0]]), turn('c2', 'head', [[0, 0, 0, 0], [0.1, 30, 0, 0]])] },
    { id: 'k2', name: 'Other', length: 1, fps: 30, tracks: [turn('c2', 'head', [[0, 0, 0, 0], [1, 30, 0, 0]])] },
    { id: 'k3', name: 'Empty', length: 1, fps: 30, tracks: [] },
  ] });
  const { text, notes } = toBvh(ix, { character: 'c1', clip: 'k1' });
  assert.deepEqual([...text.matchAll(/(?:ROOT|JOINT) (.*)/g)].map((m) => m[1]), ['big_hip', 'arm_1_', '머리', 'arm_1__2']);
  assert.match(notes.join('\n'), /also moves "Man c2"[^]*big hip is big_hip, arm\{1\} is arm_1_/);
  // 점이 없는 끝 관절은 부모에서 온 방향으로 반을 더 간다
  assert.match(text, /JOINT 머리\n\s+\{\n\s+OFFSET 0 50 0\n\s+CHANNELS 3 Zrotation Xrotation Yrotation\n\s+End Site\n\s+\{\n\s+OFFSET 0 25 0\n/);
  assert.throws(() => toBvh(ix, { character: 'c1', clip: 'k2' }), /The clip "Other" does not move "Man c1"\. It moves "Man c2"/);
  assert.throws(() => toBvh(ix, { character: 'c1', clip: 'k3' }), /It moves no character/);
  assert.throws(() => toBvh(ix, { character: 'c7', clip: 'k1' }), /There is no character c7/);
  assert.throws(() => toBvh(ix, { character: 'c1', clip: 'k7' }), /There is no clip k7/);
  const bare = TD.index({ ...mixed(), props: [], characters: [man('c1', { name: 'Statue', source: { model: 'm1' }, proportions: null })], models: [{ id: 'm1', name: 'Stone', joints: [], parts: [], digest: '' }] });
  assert.throws(() => toBvh(bare, { character: 'c1', clip: 'k1' }), /"Statue" has no joints/);
});

test('파일 이름: 경로와 Windows 가 막는 글자와 이름을 바꾸고 한글은 지킨다', () => {
  for (const [name, want] of [['Harbour at dawn', 'Harbour at dawn.glb'], ['항구: 1컷/끝?', '항구_ 1컷_끝_.glb'], ['한글'.normalize('NFD'), '한글.glb'], ['  .. ', 'storyboard.glb'], ['CON', '_CON.glb'], ['nul.txt', '_nul.txt.glb'], ['a‮gpj\n', 'a_gpj_.glb'], ['take.GLB', 'take.glb'], ['../../x', '_.._x.glb']]) assert.equal(fileName(name, 'glb'), want);
  for (const name of ['x'.repeat(300), '가'.repeat(300), '\u{1f600}'.repeat(200)]) { const n = fileName(name, 'bvh'); ok([...n].length <= 100 && Buffer.byteLength(n) <= 240 && n.endsWith('.bvh') && !/\p{Cs}/u.test(n), n); }
});
