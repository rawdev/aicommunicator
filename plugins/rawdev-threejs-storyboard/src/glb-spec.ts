// GLB 파일이 glTF 2.0 의 규격을 지키는지 본다. 규격의 규칙을 직접 적은 것이다. 시험(export.test.ts)과 화면에서 실제로 저장한 파일의 확인(check/screen.check.mts)이 함께 쓴다.
import assert from 'node:assert/strict';

type Any = any;
// assert.ok 는 글을 주지 않고 실패하면 소스를 다시 읽어 글을 만드는데, 시험에서는 소스가 한 줄로 바뀌어 돌아 몇 분이 걸린다. 그래서 늘 글을 준다
const ok = (value: unknown, message = '맞지 않는 곳이 있다(아래의 줄 번호)') => assert.ok(value, message);

export interface Gltf { json: Any; bin: Uint8Array; read(i: number): number[][] }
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
export function spec(bytes: Uint8Array): Gltf {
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
