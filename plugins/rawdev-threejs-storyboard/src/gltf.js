// 장면을 GLB(glTF 2.0 한 파일, 텍스처 없음)로 쓴다(docs/ko/history/draft_plugin_3d.md 9절 3번). 화면에서만 돈다. Blender, Godot, Unity 같은 바깥 도구로 가져가는 데 쓴다.
// 순수 함수다. 시각과 난수를 쓰지 않고 같은 장면에서 같은 바이트를 낸다. 자세, 움직임, 카메라의 값은 모두 draw.js 의 TD 가 계산한 것이고 여기서는 옮겨 적기만 한다.
// 좌표(오른손, y 위, 앞 +z, 카메라는 -z 를 본다)와 단위(m, 초)가 glTF 와 같아서 바꾸지 않는다. 바꾸는 것은 각도(도에서 사원수나 라디안으로)와 색(sRGB 에서 선형으로)뿐이다.
import { TD } from './draw.js';
import { FPS } from './rig.js';

const RAD = Math.PI / 180;
const STILL = [0, 0, 0, 1];
/** 시각을 32비트 소수로. 반올림하지 않고 작은 쪽으로 고른다. 컷이 4.1초에 시작하면 4.1초를 물었을 때 이미 새 컷이어야 한다. */
const down = (t) => (Math.fround(t) <= t ? Math.fround(t) : Math.fround(t * (1 - 2 ** -23)));
// 컷이 바뀌는 순간처럼 값이 갑자기 바뀌는 곳은 바로 앞과 뒤의 두 키로 적는다. 앞 키를 두는 시각이다. 32비트 소수로도 앞뒤가 구별되어야 하므로 시각이 크면 조금 더 앞이다
const before = (t) => Math.fround(t - Math.max(1e-5, t / 2 ** 22));
// 갑자기 바뀌는 시각의 앞뒤 값을 TD 에 물을 때 비키는 거리(초). 적는 시각이 0.0001초 단위라 다른 키를 넘지 않는다
const ASIDE = 1e-7;
// 초당 30장의 시각이 키의 시각과 이보다 가까우면(초) 키의 시각만 적는다
const CLOSE = 1e-3;

const r9 = (list) => list.map((v) => TD.rnd(v, 9));
const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-7);
const listed = (names) => names.slice(0, 6).map((n) => `"${n}"`).join(', ') + (names.length > 6 ? ` and ${names.length - 6} more` : '');

// --- 바이트 ---
// 쓰임마다 bufferView 하나. 규격은 정점의 값, 삼각형의 번호, 뼈의 행렬, 움직임을 한 bufferView 에 섞지 못하게 한다
const VIEWS = [['index', { target: 34963 }], ['position', { target: 34962, byteStride: 12 }], ['normal', { target: 34962, byteStride: 12 }], ['joint', { target: 34962, byteStride: 4 }], ['weight', { target: 34962, byteStride: 16 }], ['bind', {}], ['motion', {}]];
const TYPE_SIZE = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMPONENT = new Map([[Uint8Array, 5121], [Uint16Array, 5123], [Uint32Array, 5125], [Float32Array, 5126]]);
const up4 = (n) => (n + 3) & ~3;

/** accessor 를 모으는 그릇. 값은 형식 있는 배열 그대로 둔다(브라우저가 도는 컴퓨터는 모두 glTF 처럼 작은 바이트가 먼저다). */
const bucket = () => {
  const accessors = [];
  const parts = new Map(VIEWS.map(([name]) => [name, { at: 0, list: [] }]));
  return {
    accessors,
    /** range 를 참으로 주면 min 과 max 를 적는다. 규격이 정점의 위치와 움직임의 시각에 꼭 적으라고 한다. */
    put(view, type, data, range = false) {
      const p = parts.get(view);
      const n = TYPE_SIZE[type];
      const a = { bufferView: view, byteOffset: p.at, componentType: COMPONENT.get(data.constructor), count: data.length / n, type };
      if (range) {
        const lo = new Array(n).fill(Infinity);
        const hi = new Array(n).fill(-Infinity);
        for (let i = 0; i < data.length; i += 1) { const v = data[i]; const k = i % n; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
        a.min = lo; a.max = hi;
      }
      p.list.push([p.at, data]);
      p.at = up4(p.at + data.byteLength);
      accessors.push(a);
      return accessors.length - 1;
    },
    /** 쓰인 bufferView 만 차례로 놓고 바이트를 만든다. accessor 의 bufferView 이름을 번호로 바꾼다. */
    close() {
      const used = VIEWS.filter(([name]) => parts.get(name).at > 0);
      const at = new Map();
      const bufferViews = [];
      let size = 0;
      for (const [name, more] of used) { at.set(name, bufferViews.length); bufferViews.push({ buffer: 0, byteOffset: size, byteLength: parts.get(name).at, ...more }); size += parts.get(name).at; }
      const bytes = new Uint8Array(size);
      for (const [name] of used) for (const [o, data] of parts.get(name).list) bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), bufferViews[at.get(name)].byteOffset + o);
      for (const a of accessors) a.bufferView = at.get(a.bufferView);
      return { bufferViews, bytes };
    },
  };
};

/** JSON 과 바이트를 GLB 로. JSON 은 빈칸으로, 바이트는 0 으로 4바이트에 맞춘다. */
const pack = (json, bin) => {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const size = 12 + 8 + up4(text.length) + (bin.length ? 8 + up4(bin.length) : 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const u32 = (at, v) => view.setUint32(at, v, true);
  u32(0, 0x46546c67); u32(4, 2); u32(8, size);
  u32(12, up4(text.length)); u32(16, 0x4e4f534a);
  out.fill(0x20, 20 + text.length, 20 + up4(text.length));
  out.set(text, 20);
  if (bin.length) { const o = 20 + up4(text.length); u32(o, up4(bin.length)); u32(o + 4, 0x004e4942); out.set(bin, o + 8); }
  return out;
};

// --- 무엇을 넣나 ---
const recordOf = (ix, id) => ix.characters.get(id) ?? ix.props.get(id);
/** 소품이 따라 움직이는 것 { id, joint? }. 없거나 사라진 것이면 null(TD.worldAt 과 같다). */
const upOf = (ix, p) => {
  if (p.attach && ix.characters.has(p.attach.character)) { const joint = TD.jointIndex(ix, p.attach.character).get(p.attach.joint); return joint === undefined ? null : { id: p.attach.character, joint }; }
  return p.parent != null && ix.props.has(p.parent) ? { id: p.parent } : null;
};
/**
 * shown 은 모양을 넣을 것, need 는 거기에 자리를 정하는 위의 것(부모, 손에 쥔 캐릭터)까지 더한 것이다. only 를 주면 그것과 그 아래의 것만 넣는다.
 * record 에서 감춘(hidden) 것은 어느 컷에도 보이지 않으므로 넣지 않는다. only 에 바로 적은 것은 감춘 것이어도 넣는다.
 */
const pick = (ix, only) => {
  for (const id of only ?? []) if (!recordOf(ix, id)) throw new Error(`There is no character or prop ${id} in the scene`);
  const asked = only ? new Set(only) : null;
  const ids = [...ix.characters.keys(), ...ix.props.keys()];
  const memo = new Map();
  const shows = (id) => {
    if (!memo.has(id)) {
      memo.set(id, false);
      const r = recordOf(ix, id);
      const up = ix.props.has(id) ? upOf(ix, r) : null;
      memo.set(id, asked?.has(id) || (!r.hidden && (up ? shows(up.id) : !asked)));
    }
    return memo.get(id);
  };
  const shown = new Set(ids.filter(shows));
  const need = new Set(shown);
  for (const id of need) { const p = ix.props.get(id); const up = p && upOf(ix, p); if (up) need.add(up.id); }
  return { shown, need, left: asked ? [] : ids.filter((id) => !shown.has(id)) };
};

// --- 움직임 ---
/**
 * 한 구간(클립 하나나 컷 하나)에서 값을 적을 시각을 samples 에 더한다: { t(파일의 시각), at(구간의 처음부터 잰, TD 에 물을 시각), jump(바로 앞과 이어지지 않는지), ...what }.
 * start 는 파일에서의 시작이다. 초당 30장의 시각에 키의 시각(keys)을 더해 꺾이는 곳이 무뎌지지 않게 한다. 값이 갑자기 바뀌는 시각(jumps)과 구간의 끝에는 바로 앞의
 * 값을 한 번 더 적는다. 그래서 두 값의 중간이 보이지 않는다. last 는 뒤에 다른 구간이 없는지다.
 */
const addTimes = (samples, what, start, length, keys, jumps, last) => {
  const put = (time, at, jump = false) => {
    const t = down(time);
    if (samples.length && t <= samples[samples.length - 1].t) { if (!jump) return; while (samples.length && t <= samples[samples.length - 1].t) samples.pop(); }
    samples.push({ t, at, jump, ...what });
  };
  const sorted = (list) => [...new Set(list)].sort((a, b) => a - b);
  const edges = [0, ...sorted(jumps.filter((t) => t > 0 && (last ? t <= length : t < length)))];
  edges.forEach((a, i) => {
    put(start + a, a === 0 ? 0 : a + ASIDE, true);
    if (a >= length) return;
    const b = edges[i + 1] ?? length;
    const marks = sorted(keys.filter((t) => t > a && t < b));
    const inside = [...marks];
    let n = 0;
    for (let k = Math.ceil((start + a) * FPS); k / FPS < start + b; k += 1) {
      const t = k / FPS - start;
      while (n < marks.length && marks[n] < t - CLOSE) n += 1;
      if (t - a > CLOSE && b - t > CLOSE && !(marks[n] <= t + CLOSE)) inside.push(t);
    }
    for (const t of sorted(inside)) put(start + t, t);
    if (i + 1 === edges.length && last) put(start + b, b); else put(before(start + b), b - ASIDE);
  });
};
/** 키 목록의 시각을 구간의 처음부터 잰 시각으로. step 으로 멈춘 키의 다음 키에서 값이 갑자기 바뀐다. */
const keyTimes = (count, timeOf, easeOf, from, out) => {
  for (let i = 0; i < count; i += 1) { const t = TD.rnd(timeOf(i) - from, 6); out.keys.push(t); if (i > 0 && easeOf(i - 1) === 'step') out.jumps.push(t); }
};
const clipTimes = (clip, from, out) => { for (const tr of clip.tracks) keyTimes(tr.keys.length, (i) => tr.keys[i][0], (i) => tr.keys[i][4], from, out); };

/** 채널 하나에 시간 차례로 값을 먹이는 그릇. 바뀌지 않는 동안은 적지 않는다. 사원수는 바로 앞과 부호를 맞춘다(q 와 -q 는 같은 돌림이지만 그 사이를 이으면 한 바퀴를 돈다). */
const channel = (node, path, rest, read) => ({ node, path, rest, read, at: [], values: [], held: [], now: null, smooth: false });
const feed = (c, i, value, jump) => {
  const near = c.now ?? c.rest;
  const v = c.path === 'rotation' && near[0] * value[0] + near[1] * value[1] + near[2] * value[2] + near[3] * value[3] < 0 ? value.map((x) => -x) : value;
  const put = (n, x, held) => { c.at.push(n); c.values.push(x); c.held.push(held); };
  if (!c.now) { put(i, v, false); c.now = v; return; }
  if (same(v, c.now)) return;
  if (!jump) c.smooth = true;
  // 멈춰 있다가 바뀌면 멈춘 동안의 끝도 적는다
  if (c.at[c.at.length - 1] !== i - 1) put(i - 1, c.now, true);
  put(i, v, false);
  c.now = v;
};
/** 채널들을 glTF animation 으로. 움직이지 않고 쉬는 값 그대로인 채널은 뺀다. 남는 것이 없으면 null. */
const animationOf = (bin, name, samples, channels, extras) => {
  const end = samples.length - 1;
  const times = new Map();
  const out = { name, channels: [], samplers: [], ...(extras ? { extras } : {}) };
  for (const c of channels) {
    if (!c.now || (c.at.length === 1 && same(c.now, c.rest))) continue;
    // 갑자기 바뀌기만 하는 채널은 STEP 이라 바뀌는 순간만 적으면 된다
    const keep = c.smooth ? c.at.map((_, i) => i) : c.at.map((_, i) => i).filter((i) => !c.held[i]);
    const at = keep.map((i) => c.at[i]);
    const values = keep.map((i) => c.values[i]);
    // 어느 채널이든 처음부터 끝까지 적어 animation 의 길이가 클립과 컷의 길이와 같게 한다(카메라는 자기 컷의 앞뒤에서 멈춰 있다)
    if (at[0] !== 0) { at.unshift(0); values.unshift(values[0]); }
    if (at[at.length - 1] !== end) { at.push(end); values.push(values[values.length - 1]); }
    const key = at.join();
    if (!times.has(key)) times.set(key, bin.put('motion', 'SCALAR', Float32Array.from(at, (i) => samples[i].t), true));
    out.channels.push({ sampler: out.samplers.length, target: { node: c.node, path: c.path } });
    out.samplers.push({ input: times.get(key), interpolation: c.smooth ? 'LINEAR' : 'STEP', output: bin.put('motion', c.path === 'rotation' ? 'VEC4' : 'VEC3', Float32Array.from(values.flat())) });
  }
  return out.channels.length ? out : null;
};

/**
 * 장면을 GLB 로. only 는 넣을 캐릭터와 소품의 id(그 아래의 것도 함께 들어간다), shots 는 카메라와 Storyboard 움직임에 넣을 컷의 id 다. 주지 않으면 모두이고 빈 목록이면 하나도 넣지 않는다.
 * 돌려주는 notes 는 파일에 담지 못했거나 다르게 담은 것을 사람에게 알리는 글이다. 넣을 것이 없거나 모양의 점을 아직 받지 않았으면 던진다.
 *
 * - 캐릭터: 이름과 자리를 가진 node 아래에 관절의 나무가 있고, 몸은 "<이름> body" 라는 node 로 장면의 맨 위에 둔다. 규격이 휘는 메시에 그 node 의 변환을 쓰지 않게 하므로
 *   맨 위에 두어야 어느 도구에서도 두 번 옮겨지지 않는다.
 * - 법선은 적지 않는다. 규격은 법선이 없으면 면마다 한 가지 밝기로 칠하게 하고, 그것이 이 플러그인의 화면과 같다.
 * - 움직임: 클립마다 하나, 컷을 차례로 이은 "Storyboard" 하나. 적지 않은 node 는 쉬는 자세다.
 * - 컷에서 감춘 것은 Storyboard 에서 크기를 0 으로 한다(STEP). glTF 2.0 의 기본 규격에는 보이고 감추는 값이 없고, 크기 0 이 감추는 방법이라고 규격(3.5.3절)이 적어 둔 것이다. 아래에 딸린 것과 쥔 것도 함께 사라진다.
 */
export function toGlb(ix, { only, shots } = {}) {
  const notes = [];
  const bin = bucket();
  const { shown, need, left } = pick(ix, only);
  const order = [...ix.shots.values()];
  for (const id of shots ?? []) if (!ix.shots.has(id)) throw new Error(`There is no cut ${id} in the storyboard`);
  const cuts = order.filter((s) => !shots || shots.includes(s.id));
  if (!shown.size && !cuts.length) throw new Error('There is nothing to write. Add a character, a prop or a cut first');
  if (left.length) notes.push(`Hidden in the scene, so not in the file: ${listed(left.map((id) => recordOf(ix, id).name))}.`);

  const json = { asset: { version: '2.0', generator: 'AiCommunicator rawdev.threejs-storyboard' }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], skins: [], cameras: [], animations: [] };
  const roots = json.scenes[0].nodes;
  /** node 하나. up 이 없으면 장면의 맨 위에 둔다. 쉬는 값과 같은 것(0, 돌지 않음, 1)은 적지 않는다. */
  const addNode = (up, name, { position = [0, 0, 0], q = STILL, scale = [1, 1, 1], ...more } = {}) => {
    const n = { name };
    if (!same(position, [0, 0, 0])) n.translation = r9(position);
    if (!same(q, STILL)) n.rotation = r9(q);
    if (!same(scale, [1, 1, 1])) n.scale = r9(scale);
    json.nodes.push(Object.assign(n, more));
    const i = json.nodes.length - 1;
    if (up === undefined) roots.push(i); else (json.nodes[up].children ??= []).push(i);
    return i;
  };

  // 모양: 부분마다 primitive 와 material 하나. 이름이 부분의 이름이라 다른 도구에서도 부분마다 고르고 색을 바꿀 수 있다. 마네킹은 색이 하나라 하나로 모은다
  const materialOf = (name, color, surface) => {
    const linear = [1, 3, 5].map((i) => { const v = parseInt(color.slice(i, i + 2), 16) / 255; return TD.rnd(v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4, 6); });
    const m = { name, pbrMetallicRoughness: { baseColorFactor: [...linear, 1], metallicFactor: surface?.metallic ?? 0, roughnessFactor: surface?.roughness ?? 1 }, doubleSided: true };
    const use = (name, value) => {
      (m.extensions ??= {})[name] = value;
      const used = json.extensionsUsed ??= [];
      if (!used.includes(name)) used.push(name);
    };
    if (surface) {
      const strength = Math.max(1, ...surface.emissive);
      if (surface.emissive.some(Boolean)) m.emissiveFactor = surface.emissive.map((v) => v / strength);
      if (strength > 1) use('KHR_materials_emissive_strength', { emissiveStrength: strength });
      if (surface.clearcoat > 0) use('KHR_materials_clearcoat', { clearcoatFactor: surface.clearcoat, clearcoatRoughnessFactor: surface.clearcoatRoughness });
    }
    json.materials.push(m);
    return json.materials.length - 1;
  };
  const primitiveOf = (parts, material, skinned) => {
    const count = parts.reduce((s, p) => s + p.pos.length / 3, 0);
    const pos = new Float32Array(count * 3);
    const normals = parts.every((p) => p.normals) ? new Float32Array(count * 3) : null;
    // 규격은 번호의 형식이 담을 수 있는 가장 큰 수(65535)를 쓰지 못하게 한다
    const idx = new (count > 65535 ? Uint32Array : Uint16Array)(parts.reduce((s, p) => s + p.idx.length, 0));
    const joints = new Uint8Array(skinned ? count * 4 : 0); // 관절은 100개까지다(shape.js 의 SHAPE_LIMITS)
    const weights = new Float32Array(skinned ? count * 4 : 0);
    let v = 0;
    let k = 0;
    for (const p of parts) {
      pos.set(p.pos, v * 3);
      if (normals) for (let i = 0; i < p.normals.length; i += 3) {
        const n = p.normals.slice(i, i + 3);
        normals.set(TD.len(n) > 0 ? TD.unit(n) : [0, 1, 0], v * 3 + i);
      }
      for (let n = 0; n < p.idx.length; n += 1) idx[k + n] = p.idx[n] + v;
      k += p.idx.length;
      for (let n = 0; skinned && n < p.pos.length / 3; n += 1) {
        const o = (v + n) * 4;
        const a = p.a ? p.a[n] : p.joints[0];
        const w = p.a && p.b[n] !== a ? p.w[n] : 1;
        joints[o] = a; weights[o] = w;
        // 무게가 0 인 칸의 관절 번호는 0 으로 둔다(규격의 권함)
        if (w < 1) { joints[o + 1] = p.b[n]; weights[o + 1] = 1 - w; }
      }
      v += p.pos.length / 3;
    }
    const attributes = { POSITION: bin.put('position', 'VEC3', pos, true) };
    if (normals) attributes.NORMAL = bin.put('normal', 'VEC3', normals);
    if (skinned) { attributes.JOINTS_0 = bin.put('joint', 'VEC4', joints); attributes.WEIGHTS_0 = bin.put('weight', 'VEC4', weights); }
    return { attributes, indices: bin.put('index', 'SCALAR', idx), material };
  };
  const meshes = new Map();
  /** 물체의 mesh 번호. 같은 모양(model)을 쓰는 것들은 mesh 하나를 함께 쓴다. */
  const meshOf = (id, skinned) => {
    const model = TD.modelOf(ix, id);
    const key = model ? `${model.id} ${skinned}` : id;
    if (!meshes.has(key)) {
      const r = recordOf(ix, id);
      const parts = TD.bodyParts(ix, id, 0);
      if (!parts.length || parts.some((p) => !p.idx.length)) throw new Error(`The points of "${model?.name ?? r.name}" are not loaded yet. Wait until the shape is on the screen and try again`);
      const plain = parts.filter((p) => p.color === null);
      const primitives = [...(plain.length ? [primitiveOf(plain, materialOf(r.name, r.color), skinned)] : []), ...parts.filter((p) => p.color !== null).map((p) => primitiveOf([p], materialOf(p.name, p.color, p.surface), skinned))];
      meshes.set(key, json.meshes.length);
      json.meshes.push({ name: model?.name ?? r.name, primitives });
    }
    return meshes.get(key);
  };

  const nodeAt = new Map();
  const jointNodes = new Map();
  const bodies = [];
  for (const c of ix.characters.values()) {
    if (!need.has(c.id)) continue;
    const tree = TD.jointTree(ix, c.id);
    const top = addNode(undefined, c.name, { position: c.position, q: TD.qFrom(c.rotation), scale: [c.scale, c.scale, c.scale], extras: { record: c.id } });
    nodeAt.set(c.id, top);
    // 몸을 넣지 않고 자리만 필요하면(쥔 소품만 내보낼 때) 그 소품까지의 관절만 둔다
    const on = new Set(shown.has(c.id) ? tree.keys() : []);
    for (const id of need) { const up = ix.props.has(id) ? upOf(ix, ix.props.get(id)) : null; if (up?.id === c.id) for (let j = up.joint; j >= 0; j = tree[j].parent) on.add(j); }
    const at = [];
    tree.forEach((j, i) => { if (on.has(i)) at[i] = addNode(j.parent < 0 ? top : at[j.parent], j.key, { position: j.offset }); });
    jointNodes.set(c.id, at);
    if (!shown.has(c.id)) continue;
    if (!tree.length) { json.nodes[top].mesh = meshOf(c.id, false); continue; }
    // 쉬는 자세의 돌림이 모두 0 이라 뼈의 행렬의 반대는 쉬는 위치만큼 되돌리는 것뿐이다. glTF 의 행렬은 기둥 차례다
    const bind = Float32Array.from(tree.flatMap((j) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.at[0], -j.at[1], -j.at[2], 1]));
    json.skins.push({ name: c.name, joints: at, skeleton: at[0], inverseBindMatrices: bin.put('bind', 'MAT4', bind) });
    bodies.push([`${c.name} body`, { mesh: meshOf(c.id, true), skin: json.skins.length - 1, extras: { record: c.id } }]);
  }
  for (const [name, more] of bodies) addNode(undefined, name, more);
  const addProp = (id) => {
    if (nodeAt.has(id)) return nodeAt.get(id);
    const p = ix.props.get(id);
    const up = upOf(ix, p);
    const parent = !up ? undefined : up.joint === undefined ? addProp(up.id) : jointNodes.get(up.id)[up.joint];
    const n = addNode(parent, p.name, { position: p.position, q: TD.qFrom(p.rotation), scale: p.scale, ...(shown.has(id) && p.shape !== 'group' ? { mesh: meshOf(id, false) } : {}), extras: { record: id } });
    nodeAt.set(id, n);
    return n;
  };
  for (const id of ix.props.keys()) if (need.has(id)) addProp(id);

  // 컷마다 카메라 하나. 번호는 전체의 차례이고, start 는 이 파일의 Storyboard 움직임에서 시작하는 시각이다
  let length = 0;
  const scenes = cuts.map((s) => {
    const start = TD.rnd(length, 4);
    length += s.length;
    const number = order.indexOf(s) + 1;
    const name = `shot-${number} ${s.name}`;
    const first = TD.shotCamera(ix, s.id, 0);
    const extras = { record: s.id, shot: number, start, length: s.length, action: s.action };
    if (s.camera.some((k) => k.fov !== s.camera[0].fov)) {
      extras.fovKeys = s.camera.map((k) => ({ t: k.t, fov: k.fov, ease: k.ease }));
      notes.push(`The lens moves in cut ${number} "${s.name}" (fov ${[...new Set(s.camera.map((k) => TD.rnd(k.fov, 1)))].join(' to ')}). GLB cannot hold a moving lens, so the camera keeps the first one. The keys are in the extras of the camera.`);
    }
    // 카메라가 없는 컷은 장면의 기본 시점으로 본다. 원근이 없는 시점은 그 시점뿐이다
    if (!s.camera.length && ix.camera.projection === 'orthographic') { const ymag = Math.tan(first.fov * RAD / 2) * ix.camera.distance; json.cameras.push({ name, type: 'orthographic', orthographic: { xmag: TD.rnd(ymag * TD.ASPECT, 9), ymag: TD.rnd(ymag, 9), znear: 0, zfar: 100000 } }); } else json.cameras.push({ name, type: 'perspective', perspective: { aspectRatio: TD.ASPECT, yfov: first.fov * RAD, znear: 0.05 } });
    const node = addNode(undefined, name, { position: first.eye, q: first.q, camera: json.cameras.length - 1, extras });
    return { shot: s, start, position: channel(node, 'translation', first.eye), rotation: channel(node, 'rotation', first.q) };
  });

  // 움직이는 채널마다 TD.poseAt 의 결과에서 값을 읽는 방법
  const channelsOf = () => {
    const list = new Map();
    const put = (node, path, rest, read) => { const key = `${node} ${path}`; if (node !== undefined && !list.has(key)) list.set(key, channel(node, path, rest, read)); };
    const joint = (id, key) => { if (need.has(id)) put(jointNodes.get(id)[TD.jointIndex(ix, id).get(key)], 'rotation', STILL, (pose) => pose.characters.get(id)?.joints.get(key) ?? STILL); };
    const root = (id) => { if (!need.has(id)) return; const o = TD.jointTree(ix, id)[0]?.offset; if (o) put(jointNodes.get(id)[0], 'translation', o, (pose) => { const r = pose.characters.get(id)?.root; return r ? TD.add(o, r) : o; }); };
    const prop = (id, path) => {
      if (!need.has(id)) return;
      const p = ix.props.get(id);
      if (path === 'position') put(nodeAt.get(id), 'translation', p.position, (pose) => pose.props.get(id)?.position ?? p.position);
      else if (path === 'scale') put(nodeAt.get(id), 'scale', p.scale, (pose, shot) => shot?.hide.includes(id) ? [0, 0, 0] : pose.props.get(id)?.scale ?? p.scale);
      else if (path === 'rotation') { const q = TD.qFrom(p.rotation); put(nodeAt.get(id), 'rotation', q, (pose) => pose.props.get(id)?.q ?? q); }
    };
    return {
      list,
      clip: (clip) => { for (const { target: t, channel: what } of clip.tracks) if (t.prop !== undefined) prop(t.prop, what); else if (what === 'rotation') joint(t.character, t.joint); else root(t.character); },
      pose: (p) => { for (const key of Object.keys(p.joints)) joint(p.character, key); root(p.character); },
      hide: (id) => { if (!need.has(id)) return; const r = recordOf(ix, id); const rest = ix.characters.has(id) ? [r.scale, r.scale, r.scale] : r.scale; put(nodeAt.get(id), 'scale', rest, (pose, shot) => (shot.hide.includes(id) ? [0, 0, 0] : pose.props.get(id)?.scale ?? rest)); },
    };
  };

  if (cuts.length) {
    const moves = channelsOf();
    const samples = [];
    scenes.forEach(({ shot: s, start }, n) => {
      const out = { keys: [], jumps: [] };
      for (const p of s.play) { if (p.clip !== undefined) { const c = ix.clips.get(p.clip); if (c) { moves.clip(c); clipTimes(c, p.from ?? 0, out); } } else if (ix.poses.has(p.pose)) moves.pose(ix.poses.get(p.pose)); }
      for (const id of s.hide) moves.hide(id);
      keyTimes(s.camera.length, (i) => s.camera[i].t, (i) => s.camera[i].ease, 0, out);
      addTimes(samples, { n }, start, s.length, out.keys, out.jumps, n + 1 === scenes.length);
    });
    samples.forEach(({ at, jump, n }, i) => {
      const { shot: s, position, rotation } = scenes[n];
      const pose = TD.poseAt(ix, { shot: s.id, t: at });
      for (const c of moves.list.values()) feed(c, i, c.read(pose, s), jump);
      const view = TD.shotCamera(ix, s.id, at);
      feed(position, i, view.eye, jump);
      feed(rotation, i, view.q, jump);
    });
    const a = animationOf(bin, 'Storyboard', samples, [...moves.list.values(), ...scenes.flatMap((s) => [s.position, s.rotation])]);
    if (a) json.animations.push(a); else notes.push('Nothing moves in the cuts, so there is no Storyboard animation in the file.');
  }
  const names = new Set(['Storyboard']);
  if ([...ix.clips.values()].some((c) => c.tracks.some((t) => t.channel === 'opacity' && need.has(t.target.prop)))) notes.push('Animated opacity is available in storyboard playback and MP4. This GLB does not include opacity keys.');
  const still = [];
  for (const c of ix.clips.values()) {
    const moves = channelsOf();
    moves.clip(c);
    const out = { keys: [], jumps: [] };
    clipTimes(c, 0, out);
    const samples = [];
    addTimes(samples, null, 0, c.length, out.keys, out.jumps, true);
    if (moves.list.size) samples.forEach(({ at, jump }, i) => { const pose = TD.poseAt(ix, { clip: c.id, t: at }); for (const x of moves.list.values()) feed(x, i, x.read(pose), jump); });
    // 다른 도구는 움직임을 이름으로 찾으므로 이름이 겹치면 번호를 붙인다
    let name = c.name;
    for (let n = 2; names.has(name); n += 1) name = `${c.name} ${n}`;
    const a = animationOf(bin, name, samples, [...moves.list.values()], { record: c.id });
    if (a) { names.add(name); json.animations.push(a); } else still.push(c.name);
  }
  if (still.length && !only) notes.push(`These clips move nothing, so they are not in the file: ${listed(still)}.`);
  const played = new Set(cuts.flatMap((s) => s.play.map((p) => p.pose)));
  const unused = [...ix.poses.values()].filter((p) => shown.has(p.character) && !played.has(p.id));
  if (unused.length) notes.push(`A pose is in the file only as part of a cut. No cut here shows these poses by themselves: ${listed(unused.map((p) => p.name))}.`);

  const { bufferViews, bytes } = bin.close();
  if (bytes.length) Object.assign(json, { accessors: bin.accessors, bufferViews, buffers: [{ byteLength: bytes.length }] });
  // 규격은 빈 목록을 적지 못하게 한다
  for (const k of Object.keys(json)) if (Array.isArray(json[k]) && !json[k].length) delete json[k];
  return { bytes: pack(json, bytes), notes };
}
