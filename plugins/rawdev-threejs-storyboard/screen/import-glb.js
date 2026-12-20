// Read the static triangle meshes written by the game editor's Preview GLB export.
import { TD } from '../src/draw.js';
import { Color, LinearSRGBColorSpace, Matrix3, Matrix4, Quaternion, Vector3 } from './three.js';

const COMPONENTS = {
  5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255],
  5122: [2, 'getInt16', 32767], 5123: [2, 'getUint16', 65535],
  5125: [4, 'getUint32'], 5126: [4, 'getFloat32'],
};

export function openGlb(bytes) {
  const view = new DataView(bytes);
  if (view.byteLength < 28 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== view.byteLength) {
    throw new Error('Choose a GLB 2.0 file.');
  }
  const jsonSize = view.getUint32(12, true);
  const binHeader = 20 + jsonSize;
  if (binHeader + 8 > view.byteLength || view.getUint32(16, true) !== 0x4e4f534a || view.getUint32(binHeader + 4, true) !== 0x004e4942) {
    throw new Error('The GLB must contain its geometry in the file.');
  }
  const binSize = view.getUint32(binHeader, true);
  if (binHeader + 8 + binSize > view.byteLength) throw new Error('The GLB geometry is incomplete.');
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, jsonSize)));
  if (json.buffers?.length !== 1 || json.buffers[0].uri !== undefined) throw new Error('The GLB must contain its geometry in one embedded buffer.');
  return { json, bin: new DataView(bytes, binHeader + 8, binSize) };
}

export function accessor(json, bin, id, type, components) {
  const a = json.accessors?.[id];
  const b = json.bufferViews?.[a?.bufferView];
  if (!a || !b || b.buffer !== 0 || a.sparse || b.extensions?.EXT_meshopt_compression || a.type !== type || !components.includes(a.componentType)) {
    throw new Error('The GLB uses mesh data this importer cannot read.');
  }
  const [size, read, normalization] = COMPONENTS[a.componentType];
  const length = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
  const stride = b.byteStride ?? size * length;
  const start = b.byteOffset ?? 0;
  const offset = a.byteOffset ?? 0;
  if (![a.count, start, offset, stride, b.byteLength].every(Number.isSafeInteger)
      || a.count < 1 || offset < 0 || start < 0 || stride < size * length
      || offset + (a.count - 1) * stride + size * length > b.byteLength || start + b.byteLength > bin.byteLength) {
    throw new Error('The GLB has invalid mesh data.');
  }
  return {
    count: a.count,
    at: (i, axis = 0) => {
      const value = bin[read](start + offset + i * stride + axis * size, true);
      return a.normalized && normalization && type !== 'SCALAR' ? Math.max(-1, value / normalization) : value;
    },
  };
}

export function placement(node) {
  const position = new Vector3().fromArray(node.translation ?? [0, 0, 0]);
  const quaternion = new Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]);
  const scale = new Vector3().fromArray(node.scale ?? [1, 1, 1]);
  const matrix = new Matrix4();
  if (node.matrix) matrix.fromArray(node.matrix).decompose(position, quaternion, scale);
  else matrix.compose(position, quaternion, scale);
  if (!matrix.elements.every(Number.isFinite)) throw new Error('The GLB has an invalid object transform.');
  return { matrix, position: position.toArray(), rotation: TD.anglesOf(quaternion.toArray()), scale: scale.toArray() };
}

function meshPart(json, bin, primitive, matrix, name, remaining) {
  if ((primitive.mode ?? 4) !== 4 || primitive.extensions?.KHR_draco_mesh_compression) {
    throw new Error('Preview GLB import needs uncompressed triangle meshes.');
  }
  const vertices = accessor(json, bin, primitive.attributes?.POSITION, 'VEC3', [5120, 5121, 5122, 5123, 5126]);
  const normalId = primitive.attributes?.NORMAL;
  const sourceNormals = normalId === undefined ? null : accessor(json, bin, normalId, 'VEC3', [5120, 5122, 5126]);
  const normalMatrix = sourceNormals ? new Matrix3().getNormalMatrix(matrix) : null;
  const indices = primitive.indices === undefined ? null : accessor(json, bin, primitive.indices, 'SCALAR', [5121, 5123, 5125]);
  const count = indices?.count ?? vertices.count;
  if (count % 3) throw new Error('The GLB has an incomplete triangle.');
  if (count / 3 > remaining) throw new Error('A GLB detail level can have up to 100,000 triangles.');
  const positions = [];
  const normals = sourceNormals ? [] : undefined;
  const triangles = [];
  const mapped = new Map();
  const p = new Vector3();
  for (let i = 0; i < count; i += 1) {
    const index = indices ? indices.at(i) : i;
    if (index >= vertices.count) throw new Error('The GLB has an invalid triangle index.');
    if (!mapped.has(index)) {
      mapped.set(index, positions.length / 3);
      p.set(vertices.at(index), vertices.at(index, 1), vertices.at(index, 2)).applyMatrix4(matrix);
      for (const x of p.toArray()) {
        if (!Number.isFinite(x) || Math.abs(x) > 1000) throw new Error('The GLB has points outside the storyboard model range of 1,000 m.');
        positions.push(Math.round(x * 1000));
      }
      if (normals) {
        if (index >= sourceNormals.count) throw new Error('The GLB has invalid vertex normals.');
        p.set(sourceNormals.at(index), sourceNormals.at(index, 1), sourceNormals.at(index, 2)).applyNormalMatrix(normalMatrix);
        if (![p.x, p.y, p.z].every(Number.isFinite)) throw new Error('The GLB has invalid vertex normals.');
        normals.push(p.x, p.y, p.z);
      }
    }
    triangles.push(mapped.get(index));
  }
  if (matrix.determinant() < 0) for (let i = 0; i < count; i += 3) [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
  const material = json.materials?.[primitive.material];
  const pbr = material?.pbrMetallicRoughness;
  const factor = pbr?.baseColorFactor ?? [1, 1, 1, 1];
  if (factor.length !== 4 || !factor.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error('The GLB has an invalid base color.');
  // The stage disables automatic color management, so convert linear glTF colors explicitly.
  const srgb = new Color().setRGB(...factor.slice(0, 3)).convertLinearToSRGB();
  const color = '#' + srgb.getHexString(LinearSRGBColorSpace);
  const coat = material?.extensions?.KHR_materials_clearcoat;
  const strength = material?.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
  const surface = {
    metallic: pbr?.metallicFactor ?? 1, roughness: pbr?.roughnessFactor ?? 1,
    emissive: (material?.emissiveFactor ?? [0, 0, 0]).map((x) => x * strength),
    clearcoat: coat?.clearcoatFactor ?? 0, clearcoatRoughness: coat?.clearcoatRoughnessFactor ?? 0,
  };
  return { part: { name, color, surface, ...TD.packPart(positions, triangles, null, normals) }, triangles: count / 3 };
}

const cleanName = (value, limit) => Array.from(String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ').trim().replace(/^\$+/, '').trim())
  .reduce((name, c) => name.length + c.length <= limit ? name + c : name, '').trim();

export function previewProps(bytes) {
  const { json, bin } = openGlb(bytes);
  const roots = json.scenes?.[json.scene ?? 0]?.nodes;
  if (!Array.isArray(roots)) throw new Error('The GLB has no scene.');
  const objects = [];
  const visited = new Set();
  let totalSize = 0;
  function partsOf(root, includePlacement) {
    const parts = [];
    let remaining = 100000;
    let size = 0;
    // Keep the root transform on the prop and bake its descendant transforms into the local mesh.
    const pending = [{ id: root, parent: new Matrix4() }];
    while (pending.length) {
      const { id, parent } = pending.pop();
      const child = json.nodes?.[id];
      if (!child || visited.has(id)) throw new Error('The GLB has an invalid scene hierarchy.');
      visited.add(id);
      const matrix = id === root && !includePlacement ? parent : parent.clone().multiply(placement(child).matrix);
      if (child.mesh !== undefined) {
        const primitives = json.meshes?.[child.mesh]?.primitives;
        if (!Array.isArray(primitives)) throw new Error('The GLB has an invalid mesh.');
        for (const primitive of primitives) {
          if (parts.length === 100) throw new Error('One storyboard prop can have up to 100 mesh parts.');
          const n = parts.length + 1;
          const name = cleanName(`${n} ${child.name || 'Part'}`, 40);
          const { part, triangles } = meshPart(json, bin, primitive, matrix, name, remaining);
          remaining -= triangles;
          size += part.v.length + part.i.length + (part.n?.length ?? 0);
          if (size > 1000000 || totalSize + size > 5000000) throw new Error('The GLB exceeds the storyboard mesh storage limit. Export at a lower detail level.');
          parts.push(part);
        }
      }
      for (const childId of (child.children ?? []).slice().reverse()) pending.push({ id: childId, parent: matrix });
    }
    totalSize += size;
    return parts;
  }
  for (const root of roots) {
    const node = json.nodes?.[root];
    if (!node) throw new Error('The GLB has an invalid scene object.');
    const { position, rotation, scale } = placement(node);
    const children = (node.children ?? []).map((id) => ({ id, match: /^(?:.*_)?LOD([012])$/i.exec(json.nodes?.[id]?.name ?? '') }));
    const grouped = node.mesh === undefined && children.length > 0 && children.every((c) => c.match) && new Set(children.map((c) => c.match[1])).size === children.length;
    let parts;
    const lods = [null, null];
    if (grouped) {
      if (visited.has(root)) throw new Error('The GLB has an invalid scene hierarchy.');
      visited.add(root);
      for (const child of children.sort((a, b) => Number(a.match[1]) - Number(b.match[1]))) {
        const level = Number(child.match[1]);
        const mesh = partsOf(child.id, true);
        if (!mesh.length) throw new Error('A GLB detail level has no triangle meshes.');
        if (!parts) parts = mesh; else lods[level - 1] = mesh;
      }
    } else parts = partsOf(root, false);
    if (parts?.length) objects.push({ name: cleanName(node.name, 80) || `Object ${objects.length + 1}`, position, rotation, scale, parts, ...(lods.some(Boolean) ? { lods } : {}) });
  }
  if (!objects.length) throw new Error('The GLB scene has no triangle meshes.');
  return objects;
}
