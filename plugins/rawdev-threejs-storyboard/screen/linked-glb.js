import * as THREE from './three.js';
import { accessor, openGlb, placement } from './import-glb.js';

export const linkedFiles = (props) => [...new Set([...props].flatMap((p) => (p.glb ?? []).map((link) => link.file)))];
export const readyGlbLinks = (prop, assets) => prop.glb?.every((link) => assets?.has(link.file)) ? prop.glb : null;
export function linkedGlbBounds(scene) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  return [...box.min.toArray(), ...box.max.toArray()];
}
export const fromGlbBase64 = (data) => Uint8Array.fromBase64?.(data) ?? Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
export function glbBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 0x6000) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000))));
  return chunks.join('');
}

/** Use image data URLs so the work screen and offline viewer need no network or blob CSP allowances. */
export async function decodeLinkedGlb(bytes) {
  const { json, bin } = openGlb(bytes);
  if (json.skins?.length || json.animations?.length || json.cameras?.length || json.extensions?.KHR_lights_punctual) {
    throw new Error('Linked GLBs must contain static props.');
  }
  const required = json.extensionsRequired ?? [];
  if (required.some((name) => !['KHR_materials_unlit', 'KHR_texture_transform', 'KHR_mesh_quantization'].includes(name))) throw new Error('The GLB requires an unsupported extension.');
  const images = new Map();
  const textures = new Map();
  const materials = new Map();
  const filters = { 9728: THREE.NearestFilter, 9729: THREE.LinearFilter, 9984: THREE.NearestMipmapNearestFilter, 9985: THREE.LinearMipmapNearestFilter, 9986: THREE.NearestMipmapLinearFilter, 9987: THREE.LinearMipmapLinearFilter };
  const wraps = { 33071: THREE.ClampToEdgeWrapping, 33648: THREE.MirroredRepeatWrapping, 10497: THREE.RepeatWrapping };
  async function texture(info, color = false) {
    if (!info) return null;
    const key = JSON.stringify([info, color]);
    if (textures.has(key)) return textures.get(key);
    const tex = json.textures?.[info.index];
    const image = json.images?.[tex?.source];
    const view = json.bufferViews?.[image?.bufferView];
    const offset = view?.byteOffset ?? 0;
    if (!image || image.uri !== undefined || !view || view.buffer !== 0 || !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(view.byteLength) || view.byteLength < 1 || offset + view.byteLength > bin.byteLength
        || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)) throw new Error('GLB textures must be embedded PNG, JPEG or WebP images.');
    if (!images.has(tex.source)) {
      const data = new Uint8Array(bin.buffer, bin.byteOffset + offset, view.byteLength);
      const element = document.createElement('img');
      element.src = `data:${image.mimeType};base64,${glbBase64(data)}`;
      await element.decode();
      images.set(tex.source, element);
    }
    const sampler = json.samplers?.[tex.sampler];
    const transform = info.extensions?.KHR_texture_transform;
    const channel = transform?.texCoord ?? info.texCoord ?? 0;
    if (!Number.isInteger(channel) || channel < 0 || channel > 3) throw new Error('The GLB uses an unsupported UV channel.');
    const map = new THREE.Texture(images.get(tex.source));
    map.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    map.flipY = false;
    map.channel = channel;
    map.wrapS = wraps[sampler?.wrapS] ?? THREE.RepeatWrapping;
    map.wrapT = wraps[sampler?.wrapT] ?? THREE.RepeatWrapping;
    map.minFilter = filters[sampler?.minFilter] ?? THREE.LinearMipmapLinearFilter;
    map.magFilter = filters[sampler?.magFilter] ?? THREE.LinearFilter;
    if (transform?.offset) map.offset.fromArray(transform.offset);
    if (transform?.scale) map.repeat.fromArray(transform.scale);
    map.rotation = transform?.rotation ?? 0;
    map.needsUpdate = true;
    textures.set(key, map);
    return map;
  }

  async function materialOf(id, vertexColors) {
    const key = `${id}:${vertexColors}`;
    if (materials.has(key)) return materials.get(key);
    const spec = json.materials?.[id] ?? {};
    const pbr = spec.pbrMetallicRoughness ?? {};
    const factor = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const options = {
      color: new THREE.Color().setRGB(...factor.slice(0, 3)), map: await texture(pbr.baseColorTexture, true), opacity: spec.alphaMode === 'BLEND' || spec.alphaMode === 'MASK' ? factor[3] : 1, vertexColors,
      transparent: spec.alphaMode === 'BLEND', depthWrite: spec.alphaMode !== 'BLEND', alphaTest: spec.alphaMode === 'MASK' ? spec.alphaCutoff ?? .5 : 0,
      side: spec.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    };
    const unlit = spec.extensions?.KHR_materials_unlit;
    const metal = unlit ? null : await texture(pbr.metallicRoughnessTexture);
    const material = unlit ? new THREE.MeshBasicMaterial(options) : new THREE.MeshStandardMaterial({
      ...options, roughness: pbr.roughnessFactor ?? 1, metalness: pbr.metallicFactor ?? 1, roughnessMap: metal, metalnessMap: metal,
      emissive: new THREE.Color().setRGB(...(spec.emissiveFactor ?? [0, 0, 0])), emissiveMap: await texture(spec.emissiveTexture, true),
      emissiveIntensity: spec.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
      normalMap: await texture(spec.normalTexture), normalScale: new THREE.Vector2().setScalar(spec.normalTexture?.scale ?? 1),
      aoMap: await texture(spec.occlusionTexture), aoMapIntensity: spec.occlusionTexture?.strength ?? 1,
    });
    material.userData.alphaMode = spec.alphaMode ?? 'OPAQUE';
    materials.set(key, material);
    return material;
  }

  const attributes = { POSITION: ['position', 'VEC3', 3], NORMAL: ['normal', 'VEC3', 3], TANGENT: ['tangent', 'VEC4', 4],
    TEXCOORD_0: ['uv', 'VEC2', 2], TEXCOORD_1: ['uv1', 'VEC2', 2], TEXCOORD_2: ['uv2', 'VEC2', 2], TEXCOORD_3: ['uv3', 'VEC2', 2] };
  const scene = new THREE.Group();
  let meshes = 0;
  const seen = new Set();
  async function addNode(id, parent) {
    const spec = json.nodes?.[id];
    if (!spec || seen.has(id)) throw new Error('The GLB contains an invalid node hierarchy.');
    seen.add(id);
    const node = new THREE.Group();
    node.name = spec.name ?? '';
    node.matrixAutoUpdate = false;
    node.matrix.copy(placement(spec).matrix);
    parent.add(node);
    for (const primitive of json.meshes?.[spec.mesh]?.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4 || primitive.extensions?.KHR_draco_mesh_compression) throw new Error('Linked GLBs need uncompressed triangle meshes.');
      const geometry = new THREE.BufferGeometry();
      const attr = primitive.attributes ?? {};
      const color = json.accessors?.[attr.COLOR_0]?.type === 'VEC4' ? ['color', 'VEC4', 4] : ['color', 'VEC3', 3];
      let count;
      for (const [semantic, [name, type, dimensions]] of Object.entries({ ...attributes, COLOR_0: color })) {
        if (attr[semantic] === undefined) continue;
        const values = accessor(json, bin, attr[semantic], type, [5120, 5121, 5122, 5123, 5126]);
        if (count !== undefined && count !== values.count) throw new Error('The GLB vertex attributes have different lengths.');
        count = values.count;
        const buffer = new Float32Array(count * dimensions);
        for (let i = 0; i < buffer.length; i += 1) buffer[i] = values.at(Math.floor(i / dimensions), i % dimensions);
        geometry.setAttribute(name, new THREE.BufferAttribute(buffer, dimensions));
      }
      if (!geometry.hasAttribute('position')) throw new Error('The GLB mesh has no vertex positions.');
      const indices = primitive.indices === undefined ? null : accessor(json, bin, primitive.indices, 'SCALAR', [5121, 5123, 5125]);
      if ((indices?.count ?? count) % 3) throw new Error('The GLB has an incomplete triangle.');
      if (indices) {
        const buffer = new Uint32Array(indices.count);
        for (let i = 0; i < buffer.length; i += 1) {
          const index = indices.at(i);
          if (index >= count) throw new Error('The GLB has an invalid index.');
          buffer[i] = index;
        }
        geometry.setIndex(new THREE.BufferAttribute(buffer, 1));
      }
      if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
      const material = await materialOf(primitive.material, geometry.hasAttribute('color'));
      for (const value of Object.values(material)) if (value?.isTexture && !geometry.hasAttribute(value.channel ? `uv${value.channel}` : 'uv')) throw new Error('A GLB texture is missing its UV coordinates.');
      node.add(new THREE.Mesh(geometry, material));
      meshes += 1;
    }
    for (const child of spec.children ?? []) await addNode(child, node);
  }
  try {
    for (const id of json.scenes?.[json.scene ?? 0]?.nodes ?? []) await addNode(id, scene);
    if (!meshes) throw new Error('The GLB contains no renderable mesh.');
  } catch (error) {
    disposeLinkedGlb(scene);
    throw error;
  }
  return scene;
}

export function linkedInstance(source, link) {
  const root = source.clone(true);
  const object = root.children.length === 1 ? root.children[0] : root;
  const levels = object.children.map((child) => [child, /^(?:.*_)?LOD([012])$/i.exec(child.name)]);
  const grouped = !object.isMesh && levels.length > 0 && levels.every(([, match]) => match) && new Set(levels.map(([, match]) => match[1])).size === levels.length;
  const variants = grouped ? new Map(levels.map(([node, match]) => [Number(match[1]), node])) : new Map([[0, root]]);
  const first = Math.min(...variants.keys());
  const group = new THREE.Group();
  group.position.fromArray(link.offset ?? [0, 0, 0]);
  group.scale.setScalar(link.scale ?? 1);
  group.add(root);
  group.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(variants.get(first));
  const materials = new Map();
  const appearance = new Map();
  for (const [level, node] of variants) {
    const info = { textured: false, alpha: 'OPAQUE' };
    node.traverse((child) => {
      if (!child.isMesh) return;
      const copy = (m) => {
        info.textured ||= Boolean(m.map);
        if (m.userData.alphaMode === 'BLEND') info.alpha = 'BLEND';
        else if (m.userData.alphaMode === 'MASK' && info.alpha !== 'BLEND') info.alpha = 'MASK';
        if (!materials.has(m)) {
          const material = m.clone();
          // Legacy storyboard shaders write display RGB directly. Convert these lit GLB materials to the same output.
          material.onBeforeCompile = (shader) => {
            if (m.userData.alphaMode === 'OPAQUE') shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a = opacity;');
            shader.fragmentShader = shader.fragmentShader.replace('#include <colorspace_fragment>', 'gl_FragColor = sRGBTransferOETF( gl_FragColor );');
          };
          material.customProgramCacheKey = () => m.userData.alphaMode;
          materials.set(m, material);
        }
        return materials.get(m);
      };
      child.material = Array.isArray(child.material) ? child.material.map(copy) : copy(child.material);
    });
    appearance.set(level, info);
  }
  return { file: link.file, group, variants, bounds: [...bounds.min.toArray(), ...bounds.max.toArray()], materials, appearance, detail: 1 };
}

export function disposeLinkedGlb(source) {
  const resources = new Set();
  source.traverse((node) => {
    if (!node.isMesh) return;
    resources.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      resources.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) resources.add(value);
    }
  });
  for (const resource of resources) resource.dispose();
}
