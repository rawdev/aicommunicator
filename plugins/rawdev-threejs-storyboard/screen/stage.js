// 장면을 Three.js 로 그린다. Three.js 는 그리기만 한다. 관절, 소품, 카메라의 행렬은 draw.js(TD)가 계산한 것을 그대로 넣고, record 에 없는 것은 만들지 않는다
// (docs/ko/history/draft_plugin_3d.md 5.7절). 빛과 색의 계산은 AI 의 그림(draw.js 의 paint)과 같은 식이다: 면마다 하나의 밝기, sRGB 값에 바로 곱한다.
import * as THREE from './three.js';
import { TD } from '../src/draw.js';
import { canvasFov } from './look.js';
import { linkedInstance, readyGlbLinks } from './linked-glb.js';
import { jointGroups, keyOf } from './pick.js';

// 색을 바꾸지 않고 적은 값 그대로 그린다(AI 의 그림과 같은 색)
THREE.ColorManagement.enabled = false;

const RAD = Math.PI / 180;
const NEAR = 0.05;
/** 고른 것의 색(정해진 그림의 값). 덧칠은 색의 38% 를 이것으로 바꾼다. */
const TINT = [31 / 255, 125 / 255, 175 / 255, 0.38];
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
const dark = (hex) => { const c = rgb(hex); return c[0] + c[1] + c[2] < 330 / 255; };
/** 멀리 있는 것과 지평선의 색. 장면의 배경색에서 밝은 쪽으로 간다. */
const horizonOf = (bg) => TD.mixHex(bg, '#fffdf6', dark(bg) ? 0.12 : 0.5);

const BODY_VERTEX = `
attribute vec3 tone;
attribute vec3 smoothNormal;
attribute vec4 surface;
attribute vec3 emission;
attribute float coatRoughness;
varying vec3 vTone;
varying vec3 vPlace;
varying vec3 vNormal;
varying vec4 vSurface;
varying vec3 vEmission;
varying float vCoatRoughness;
#include <skinning_pars_vertex>
void main() {
  vec3 transformed = position;
  #include <skinbase_vertex>
  #include <skinning_vertex>
  vec4 p = modelViewMatrix * vec4(transformed, 1.0);
  vTone = tone;
  vPlace = p.xyz;
  vNormal = normalMatrix * smoothNormal;
  vSurface = surface;
  vEmission = emission;
  vCoatRoughness = coatRoughness;
  gl_Position = projectionMatrix * p;
}`;
// 면의 방향은 옆 픽셀과의 차이로 안다. 그래서 언제나 보는 사람 쪽이고, 얇은 면도 양쪽이 같게 보인다
const BODY_FRAGMENT = `
uniform vec3 uSun;
uniform float uAmbient;
uniform vec3 uHorizon;
uniform vec2 uFade;
uniform vec4 uTint;
uniform vec3 uEnvUp;
uniform float uOrtho;
uniform float uOpacity;
uniform float uEmitOnly;
varying vec3 vTone;
varying vec3 vPlace;
varying vec3 vNormal;
varying vec4 vSurface;
varying vec3 vEmission;
varying float vCoatRoughness;
const float PI = 3.14159265;
vec3 srgb(vec3 c) { return mix(1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - .055, 12.92 * c, lessThanEqual(c, vec3(.0031308))); }
vec3 linear(vec3 c) { return mix(pow((c + .055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(.04045))); }
vec3 fresnel(vec3 f0, float cosine) { return f0 + (1.0 - f0) * pow(1.0 - cosine, 5.0); }
float specular(float rough, float nh, float nv, float nl) {
  float a = pow(max(.055, rough), 4.0);
  float d = nh * nh * (a - 1.0) + 1.0;
  float k = pow(rough + 1.0, 2.0) / 8.0;
  return a / max(.000001, PI * d * d * 4.0 * mix(nv, 1.0, k) * mix(nl, 1.0, k));
}
void main() {
  if (uEmitOnly > .5) {
    gl_FragColor = vec4(srgb(vEmission / (1.0 + vEmission)) * uOpacity, uOpacity);
    return;
  }
  vec3 n = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
  float light = uAmbient + 0.08 + (1.0 - uAmbient) * max(0.0, dot(n, uSun));
  vec3 c = min(mix(vTone, uTint.rgb, uTint.a) * light, vec3(1.0));
  if (vSurface.w > .5) {
    if (length(vNormal) > .0001) n = normalize(vNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 view = uOrtho > .5 ? vec3(0.0, 0.0, 1.0) : normalize(-vPlace);
    vec3 h = normalize(view + uSun);
    vec3 base = linear(vTone);
    float metal = vSurface.x;
    float rough = vSurface.y;
    float nl = max(0.0, dot(n, uSun));
    float nv = max(0.0, dot(n, view));
    float nh = max(0.0, dot(n, h));
    float vh = max(0.0, dot(view, h));
    vec3 f0 = mix(vec3(.04), base, metal);
    vec3 f = fresnel(f0, vh);
    float sky = smoothstep(-.45, .65, dot(reflect(-view, n), uEnvUp));
    vec3 environment = mix(vec3(.11,.13,.19), vec3(.72,.85,1.0), sky) * (.12 + uAmbient * .8);
    vec3 lit = base * (1.0 - metal) * (uAmbient * .5 + nl)
      + environment * fresnel(f0, nv)
      + nl * (f * specular(rough, nh, nv, nl) + fresnel(vec3(.04), vh) * specular(vCoatRoughness, nh, nv, nl) * vSurface.z)
      + vEmission;
    c = mix(srgb(lit / (1.0 + lit)), uTint.rgb, uTint.a);
  }
  gl_FragColor = vec4(mix(c, uHorizon, smoothstep(uFade.x, uFade.y, length(vPlace))), uOpacity);
}`;
const SKY_VERTEX = `
uniform vec3 uForward; uniform vec3 uRight; uniform vec3 uUp;
varying vec3 vWay;
void main() { vWay = uForward + uRight * position.x + uUp * position.y; gl_Position = vec4(position.xy, 1.0, 1.0); }`;
const SKY_FRAGMENT = `
uniform vec3 uTop; uniform vec3 uHorizon; uniform float uFlat;
varying vec3 vWay;
void main() { gl_FragColor = vec4(mix(uHorizon, uTop, max(uFlat, smoothstep(0.0, 0.42, abs(normalize(vWay).y)))), 1.0); }`;
const FLOOR_VERTEX = `
varying vec3 vAt; varying vec3 vPlace;
void main() { vAt = (modelMatrix * vec4(position, 1.0)).xyz; vec4 p = viewMatrix * vec4(vAt, 1.0); vPlace = p.xyz; gl_Position = projectionMatrix * p; }`;
const FLOOR_FRAGMENT = `
uniform vec3 uFloor; uniform vec3 uLine; uniform vec3 uHorizon; uniform vec2 uFade; uniform float uStep;
varying vec3 vAt; varying vec3 vPlace;
void main() {
  vec2 g = vAt.xz / uStep;
  vec2 w = max(fwidth(g), vec2(1e-5));
  vec2 d = abs(fract(g - 0.5) - 0.5) / w;
  // 칸이 픽셀보다 작아지는 먼 곳에서는 선을 옅게 해 얼룩지지 않게 한다
  float line = (1.0 - min(min(d.x, d.y), 1.0)) * (1.0 - smoothstep(0.15, 0.5, max(w.x, w.y)));
  gl_FragColor = vec4(mix(mix(uFloor, uLine, line), uHorizon, smoothstep(uFade.x, uFade.y, length(vPlace))), 1.0);
}`;
const MASK_FRAGMENT = 'uniform vec4 uMask; void main() { gl_FragColor = uMask; }';
const FULL_VERTEX = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// 표시한 것의 테두리. mask 의 네 칸은 고른 것 전체, 고른 것 가운데 보이는 곳, 가리킨 것, AI 가 보인 것이다. 고른 것의 가려진 곳은 점선이다
const EDGE_FRAGMENT = `
uniform sampler2D uMask; uniform vec2 uPixel; uniform float uWide;
uniform vec3 uPick; uniform vec3 uShown;
varying vec2 vUv;
void main() {
  vec4 here = texture2D(uMask, vUv);
  vec4 near = vec4(0.0);
  for (int i = 0; i < 12; i += 1) {
    float a = float(i) * 0.5235988;
    near = max(near, texture2D(uMask, vUv + vec2(cos(a), sin(a)) * uPixel * uWide));
  }
  vec4 edge = near * (1.0 - here);
  float dash = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / (uWide * 5.0)));
  float pick = max(edge.g, edge.r * (1.0 - near.g) * dash);
  vec4 c = vec4(uPick, pick);
  c = mix(c, vec4(uPick, 1.0), edge.b * 0.85 * (1.0 - pick));
  c = mix(c, vec4(uShown, 1.0), edge.a);
  if (c.a < 0.01) discard;
  gl_FragColor = c;
}`;

const color3 = () => ({ value: new THREE.Vector3() });
const GLOW_FRAGMENT = `
uniform sampler2D uGlow;
uniform vec2 uStep;
uniform float uStrength;
varying vec2 vUv;
void main() {
  vec3 c = vec3(0.0);
  for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
    vec2 d = vec2(float(x), float(y));
    c += texture2D(uGlow, vUv + uStep * d).rgb * exp(-dot(d,d) / 5.0);
  }
  gl_FragColor = vec4(c * (uStrength / 15.0), 1.0);
}`;

export function lodFor(model, worldMatrix, camera, previous = 1) {
  return lodOfBounds(TD.unionBox(model.parts.map((p) => p.box)), worldMatrix, camera, previous);
}

function lodOfBounds(box, worldMatrix, camera, previous) {
  const center = TD.mPoint(worldMatrix, box.slice(0, 3).map((v, i) => (v + box[i + 3]) * .5));
  const maxScale = Math.max(...[0, 1, 2].map((i) => Math.hypot(worldMatrix[i], worldMatrix[i + 4], worldMatrix[i + 8])));
  const diameter = Math.hypot(...box.slice(0, 3).map((v, i) => box[i + 3] - v)) * maxScale;
  const frame = TD.cameraFrame(camera);
  const depth = camera.projection === 'orthographic' ? camera.distance : TD.dot(TD.sub(center, frame.eye), frame.forward);
  const fraction = diameter / (2 * Math.max(NEAR, depth) * Math.tan(camera.fov * RAD / 2));
  if (fraction > .34 || (previous === 0 && fraction >= .28)) return 0;
  if (fraction < .086 || (previous === 2 && fraction <= .112)) return 2;
  return 1;
}

/**
 * 몸(부분들)을 메시 하나의 점으로. 부분마다 자기 삼각형이 어디부터인지(ranges)를 남긴다. 캐릭터는 점마다 관절 둘과 무게를 적고, 관절이 없는 부분은
 * 마지막 뼈(몸 전체의 변환)를 따른다.
 */
function bodyGeometry(parts, bones) {
  const points = parts.reduce((n, p) => n + p.pos.length / 3, 0);
  const count = parts.reduce((n, p) => n + p.idx.length, 0);
  const pos = new Float32Array(points * 3);
  const idx = new Uint32Array(count);
  const joint = bones ? new Uint16Array(points * 4) : null;
  const weight = bones ? new Float32Array(points * 4) : null;
  const normals = new Float32Array(points * 3);
  const surfaces = new Float32Array(points * 4);
  const emissions = new Float32Array(points * 3);
  const coat = new Float32Array(points);
  const ranges = [];
  let v = 0;
  let i = 0;
  for (const p of parts) {
    const n = p.pos.length / 3;
    pos.set(p.pos, v * 3);
    if (p.normals) normals.set(p.normals, v * 3);
    if (p.surface) {
      const s = p.surface;
      for (let k = v; k < v + n; k += 1) {
        surfaces.set([s.metallic, s.roughness, s.clearcoat, 1], k * 4);
        emissions.set(s.emissive, k * 3);
        coat[k] = s.clearcoatRoughness;
      }
    }
    for (let k = 0; k < p.idx.length; k += 1) idx[i + k] = p.idx[k] + v;
    if (bones) {
      for (let k = 0; k < n; k += 1) {
        const o = (v + k) * 4;
        joint[o] = p.a ? p.a[k] : p.joints[0] ?? bones - 1;
        joint[o + 1] = p.a ? p.b[k] : joint[o];
        weight[o] = p.a ? p.w[k] : 1;
        weight[o + 1] = 1 - weight[o];
      }
    }
    ranges.push({ part: p, from: v, points: n });
    v += n;
    i += p.idx.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('tone', new THREE.BufferAttribute(new Uint8Array(points * 3), 3, true));
  g.setAttribute('smoothNormal', new THREE.BufferAttribute(normals, 3));
  g.setAttribute('surface', new THREE.BufferAttribute(surfaces, 4));
  g.setAttribute('emission', new THREE.BufferAttribute(emissions, 3));
  g.setAttribute('coatRoughness', new THREE.BufferAttribute(coat, 1));
  if (bones) {
    g.setAttribute('skinIndex', new THREE.BufferAttribute(joint, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
  }
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return { geometry: g, ranges };
}

function paintTone(body, own) {
  const at = body.geometry.getAttribute('tone');
  for (const r of body.ranges) {
    const n = parseInt((r.part.color ?? own).slice(1), 16);
    for (let k = r.from; k < r.from + r.points; k += 1) { at.array[k * 3] = (n >> 16) & 255; at.array[k * 3 + 1] = (n >> 8) & 255; at.array[k * 3 + 2] = n & 255; }
  }
  at.needsUpdate = true;
}

const setMat = (to, m) => to.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);

/** 이 브라우저가 WebGL 2 로 그릴 수 있는지. 먼저 물어보고 만든다. Three.js 는 만들지 못하면 콘솔에 오류를 남긴다. */
export function canDraw() {
  const probe = document.createElement('canvas').getContext('webgl2');
  probe?.getExtension('WEBGL_lose_context')?.loseContext();
  return probe !== null;
}

/** 장면 하나를 캔버스 하나에 그린다. WebGL 2 를 켤 수 없으면 만들 때 오류를 던진다. */
export class Stage {
  constructor(canvas, { ratio = 1 } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = true;
    this.ratio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.width = 1;
    this.height = 1;
    this.ix = null;
    this.world = null;
    this.bodies = new Map(); // record id -> { key, tone, geometry, ranges, mesh, bones, m }
    this.marks = { picked: [], hover: [], shown: [] };
    this.marksKey = '';
    this.shared = { uSun: color3(), uAmbient: { value: 0.5 }, uHorizon: color3(), uFade: { value: new THREE.Vector2(100, 1000) }, uEnvUp: color3(), uOrtho: { value: 0 }, uOpacity: { value: 1 }, uEmitOnly: { value: 0 } };
    const body = (tint, more = {}) => new THREE.ShaderMaterial({ uniforms: { ...this.shared, uTint: { value: new THREE.Vector4(...tint) } }, vertexShader: BODY_VERTEX, fragmentShader: BODY_FRAGMENT, side: THREE.DoubleSide, ...more });
    this.plain = body([0, 0, 0, 0]);
    this.tinted = body(TINT, { depthFunc: THREE.LessEqualDepth, depthWrite: false });
    const mask = (r, g, b, a, depthTest) => new THREE.ShaderMaterial({
      uniforms: { uMask: { value: new THREE.Vector4(r, g, b, a) } }, vertexShader: BODY_VERTEX, fragmentShader: MASK_FRAGMENT, side: THREE.DoubleSide, depthTest, depthWrite: false, depthFunc: THREE.LessEqualDepth,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
    });
    this.masks = { all: mask(1, 0, 0, 0, false), seen: mask(0, 1, 0, 0, true), hover: mask(0, 0, 1, 0, true), shown: mask(0, 0, 0, 1, false) };
    this.depthOnly = new THREE.ShaderMaterial({ uniforms: {}, vertexShader: BODY_VERTEX, fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }', side: THREE.DoubleSide, colorWrite: false });

    const full = new THREE.BufferGeometry();
    full.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const still = (mesh) => { mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; return mesh; };
    this.sky = still(new THREE.Mesh(full, new THREE.ShaderMaterial({ uniforms: { uForward: color3(), uRight: color3(), uUp: color3(), uTop: color3(), uHorizon: this.shared.uHorizon, uFlat: { value: 0 } }, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, depthTest: false, depthWrite: false })));
    this.glowScene = new THREE.Scene();
    this.glowTarget = new THREE.WebGLRenderTarget(1, 1);
    this.glow = new THREE.ShaderMaterial({
      uniforms: { uGlow: { value: this.glowTarget.texture }, uStep: { value: new THREE.Vector2() }, uStrength: { value: 0 } },
      vertexShader: FULL_VERTEX, fragmentShader: GLOW_FRAGMENT, blending: THREE.AdditiveBlending, transparent: true, depthTest: false, depthWrite: false,
    });
    this.glowScene.add(still(new THREE.Mesh(full, this.glow)));
    this.sky.renderOrder = -20;
    const square = new THREE.BufferGeometry();
    square.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3));
    square.setIndex([0, 2, 1, 0, 3, 2]);
    // 바닥은 AI 의 그림처럼 언제나 맨 뒤다. 바닥보다 조금 아래로 내려간 발이 가려지지 않는다
    this.floor = still(new THREE.Mesh(square, new THREE.ShaderMaterial({ uniforms: { uFloor: color3(), uLine: color3(), uStep: { value: 1 }, uHorizon: this.shared.uHorizon, uFade: this.shared.uFade }, vertexShader: FLOOR_VERTEX, fragmentShader: FLOOR_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false })));
    this.floor.renderOrder = -10;

    const scene = () => { const s = new THREE.Scene(); s.matrixWorldAutoUpdate = false; return s; };
    this.scene = scene();
    this.scene.add(this.sky, this.floor);
    this.glbAmbient = new THREE.AmbientLight(0xffffff);
    this.glbSun = new THREE.DirectionalLight(0xffffff, 2.6);
    this.scene.add(this.glbAmbient, this.glbSun);
    this.maskScene = scene();
    this.edgeScene = scene();
    this.edge = new THREE.ShaderMaterial({
      uniforms: { uMask: { value: null }, uPixel: { value: new THREE.Vector2() }, uWide: { value: 1.5 }, uPick: color3(), uShown: color3() },
      vertexShader: FULL_VERTEX, fragmentShader: EDGE_FRAGMENT, transparent: true, depthTest: false, depthWrite: false,
    });
    this.edgeScene.add(still(new THREE.Mesh(full, this.edge)));
    this.eyes = { perspective: new THREE.PerspectiveCamera(), orthographic: new THREE.OrthographicCamera() };
    for (const c of Object.values(this.eyes)) { c.matrixAutoUpdate = false; c.matrixWorldAutoUpdate = false; }
    this.maskTarget = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, samples: 4 });
    this.small = null;
  }

  setColors(pick, shown) {
    this.edge.uniforms.uPick.value.set(...rgb(pick));
    this.edge.uniforms.uShown.value.set(...rgb(shown));
  }

  resize(w, h, ratio) {
    this.width = Math.max(1, Math.round(w));
    this.height = Math.max(1, Math.round(h));
    this.ratio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
  }

  /**
   * 읽은 record 로 물체를 맞춘다. 모양(도형의 크기, 코드로 만든 모양의 digest, 사람의 비율)이 같으면 점을 다시 만들지 않고, 색만 바뀌었으면 색만 다시 칠한다.
   */
  setData(ix) {
    this.ix = ix;
    const left = new Set(this.bodies.keys());
    for (const rec of [...ix.characters.values(), ...ix.props.values()]) {
      const person = ix.characters.has(rec.id);
      const model = TD.modelOf(ix, rec.id);
      // rough: 점을 읽지 못해 상자로 그리는 모양(main.js 의 readMeshes)
      const variants = person ? [] : (model?.lods ?? []).map((id) => id && !ix.rough.has(id) ? ix.models.get(id) : null);
      const linked = readyGlbLinks(rec, ix.linkedGlb);
      const key = JSON.stringify([person ? [rec.source, rec.proportions] : [rec.shape, rec.size, rec.radius, rec.height], model && [model.digest, model.joints, ix.rough.has(model.id), variants.map((m) => m?.digest)], linked]);
      left.delete(rec.id);
      let body = this.bodies.get(rec.id);
      if (!body || body.key !== key) {
        this.drop(rec.id);
        const parts = TD.bodyParts(ix, rec.id);
        const joints = person ? TD.jointTree(ix, rec.id).length + 1 : 0;
        body = { key, tone: null, m: null, bones: null, detail: 1, levels: new Map(), ...bodyGeometry(parts, joints) };
        if (person) {
          body.bones = Array.from({ length: joints }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
          body.skeleton = new THREE.Skeleton(body.bones, body.bones.map(() => new THREE.Matrix4()));
        }
        body.mesh = this.meshOf(body, body.geometry, this.plain);
        body.mesh.onBeforeRender = (_r, _s, _c, _g, material) => {
          if (material.uniforms?.uOpacity) {
            material.uniforms.uOpacity.value = body.alpha ?? 1;
            material.uniformsNeedUpdate = true;
          }
        };
        body.mesh.userData.record = rec.id;
        this.scene.add(body.mesh);
        if (linked) {
          body.linked = linked.map((link) => linkedInstance(ix.linkedGlb.get(link.file).scene, link));
          body.glbRoot = new THREE.Group();
          body.glbRoot.matrixAutoUpdate = false;
          body.glbRoot.add(...body.linked.map((part) => part.group));
          body.mesh.layers.disable(0);
          this.scene.add(body.glbRoot);
        }
        this.bodies.set(rec.id, body);
      } else {
        // 같은 점이어도 새로 읽은 부분 목록을 가리키게 한다(누른 부분과 관절을 찾을 때 견준다)
        const parts = TD.bodyParts(ix, rec.id);
        body.ranges.forEach((r, i) => { r.part = parts[i]; });
        body.m = null;
      }
      const tone = JSON.stringify([rec.color, body.ranges.map((r) => r.part.color)]);
      if (body.tone !== tone) { paintTone(body, rec.color); body.tone = tone; }
      body.model = model;
      body.variants = variants;
      body.color = rec.color;
    }
    for (const id of left) this.drop(id);
    const bg = ix.scene.background;
    this.sky.material.uniforms.uTop.value.set(...rgb(bg));
    this.shared.uHorizon.value.set(...rgb(horizonOf(bg)));
    const ink = dark(bg) ? '#ffffff' : '#000000';
    this.floor.material.uniforms.uFloor.value.set(...rgb(TD.mixHex(bg, ink, 0.045)));
    this.floor.material.uniforms.uLine.value.set(...rgb(TD.mixHex(bg, ink, 0.13)));
    this.shared.uAmbient.value = ix.light.ambient;
    this.glow.uniforms.uStrength.value = ix.light.bloom ?? 0;
    const l = ix.light;
    this.sun = [Math.sin(l.yaw * RAD) * Math.cos(l.pitch * RAD), Math.sin(l.pitch * RAD), Math.cos(l.yaw * RAD) * Math.cos(l.pitch * RAD)];
    this.glbAmbient.intensity = .45 + l.ambient * 2;
    this.glbSun.position.fromArray(this.sun);
    this.glbSun.updateMatrixWorld(true);
    this.world = null;
    this.marksKey = '';
  }

  meshOf(body, geometry, material) {
    let mesh;
    if (body.bones) {
      mesh = new THREE.SkinnedMesh(geometry, material);
      mesh.bind(body.skeleton, new THREE.Matrix4());
    } else mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  drop(id) {
    const body = this.bodies.get(id);
    if (!body) return;
    this.scene.remove(body.mesh);
    if (body.glbRoot) {
      this.scene.remove(body.glbRoot);
      for (const part of body.linked) for (const material of part.materials.values()) material.dispose();
    }
    body.geometry.dispose();
    for (const level of body.levels.values()) level.geometry.dispose();
    body.skeleton?.dispose();
    this.bodies.delete(id);
    this.marksKey = '';
  }

  chooseLods(camera, marked, report = true) {
    const active = {};
    const linked = {};
    for (const [id, body] of this.bodies) {
      if (!body.mesh.visible || !body.m || body.alpha === 0) continue;
      if (body.linked) {
        linked[id] = body.linked.map((part) => {
          const wanted = lodOfBounds(part.bounds, body.m, camera, part.detail);
          if (report) part.detail = wanted;
          const i = [...part.variants.keys()].sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || a - b)[0];
          for (const [level, node] of part.variants) node.visible = level === i;
          return { file: part.file, level: i, ...part.appearance.get(i) };
        });
        active[id] = linked[id][0].level;
        continue;
      }
      if (!body.variants.some(Boolean)) continue;
      const wanted = lodFor(body.model, body.m, camera, body.detail);
      if (report) body.detail = wanted;
      const i = wanted === 2 && !body.variants[1] ? 1 : wanted === 1 && !body.variants[0] ? 0 : wanted;
      const model = !marked.has(id) && i > 0 ? body.variants[i - 1] : null;
      active[id] = model ? i : 0;
      if (!model) { body.mesh.geometry = body.geometry; continue; }
      let geometry = body.levels.get(model.id);
      if (!geometry) {
        geometry = bodyGeometry(TD.modelParts(this.ix, model.id), 0);
        body.levels.set(model.id, geometry);
      }
      if (geometry.color !== body.color) { paintTone(geometry, body.color); geometry.color = body.color; }
      body.mesh.geometry = geometry.geometry;
    }
    if (!report) return;
    const status = this.renderer.domElement.dataset;
    for (const [key, values] of [['lod', active], ['linkedGlb', linked]]) {
      if (Object.keys(values).length) {
        const state = JSON.stringify(values);
        if (status[key] !== state) status[key] = state;
      } else if (status[key]) delete status[key];
    }
  }

  /** 어느 순간의 행렬을 넣는다. 그 순간에 움직이지 않은 것은 건너뛴다(worldAt 이 같은 행렬을 다시 준다). */
  setWorld(world) {
    if (this.world === world) return;
    this.world = world;
    for (const [id, body] of this.bodies) {
      body.mesh.visible = !world.hidden.has(id);
      body.alpha = world.opacity?.get(id) ?? 1;
      if (body.glbRoot) {
        body.glbRoot.visible = body.mesh.visible && body.alpha > 0;
        for (const part of body.linked) for (const [original, material] of part.materials) {
          const transparent = original.transparent || body.alpha < 1;
          if (material.transparent !== transparent) { material.transparent = transparent; material.needsUpdate = true; }
          material.opacity = original.opacity * body.alpha;
          material.depthWrite = original.depthWrite && body.alpha === 1;
        }
      }
      if (body.alpha < 1 && !this.fading) {
        this.fading = this.plain.clone();
        Object.assign(this.fading.uniforms, this.shared);
        this.fading.transparent = true;
        this.fading.depthWrite = false;
      }
      body.mesh.material = body.alpha < 1 ? this.fading : this.plain;
      const m = world.characters.get(id) ?? world.props.get(id);
      if (body.m === m) continue;
      body.m = m;
      if (body.bones) {
        m.S.forEach((x, i) => setMat(body.bones[i].matrixWorld, x));
        setMat(body.bones[body.bones.length - 1].matrixWorld, m.base);
      } else {
        setMat(body.mesh.matrixWorld, m);
        if (body.glbRoot) { setMat(body.glbRoot.matrix, m); body.glbRoot.updateMatrixWorld(true); }
      }
    }
    for (const list of Object.values(this.marks)) for (const x of list) this.placeMark(x);
  }

  /** 표시 하나를 치운다. 점은 몸의 것을 같이 쓰므로 떼어 놓고 버린다. 그대로 버리면 몸의 점까지 그래픽 메모리에서 지워진다. */
  dropMark(x) {
    for (const m of x.meshes) m.parent?.remove(m);
    for (const name of Object.keys(x.geometry.attributes)) x.geometry.deleteAttribute(name);
    if (x.whole) x.geometry.setIndex(null);
    x.geometry.dispose();
  }

  placeMark(x) {
    const body = this.bodies.get(x.id);
    for (const mesh of x.meshes) { mesh.visible = Boolean(body) && body.mesh.visible; if (body && !body.bones) mesh.matrixWorld.copy(body.mesh.matrixWorld); }
  }

  /** 고른 것 하나가 덮는 삼각형(점 번호). 관절은 그 관절이 움직이는 면이고, 코드로 만든 부분을 눌렀으면 그 부분 안의 것만이다. whole 이면 물체 전체다. */
  indexOf(item, id, whole) {
    const body = this.bodies.get(id);
    if (whole) return body.geometry.getIndex();
    const j = TD.jointIndex(this.ix, id).get(item.joint);
    const out = [];
    for (const r of body.ranges) {
      if (item.part && r.part.name !== item.part) continue;
      const idx = r.part.a ? jointGroups(r.part)[j] : r.part.joints[0] === j ? r.part.idx : null;
      if (idx) for (const v of idx) out.push(v + r.from);
    }
    return new THREE.BufferAttribute(new Uint32Array(out), 1);
  }

  /**
   * 표시할 것을 정한다. picked 와 hover 는 고른 것(item)의 목록이고 shown 은 AI 가 보인 record id 의 목록이다. 묶음(group)은 그 아래 소품을 모두 표시한다.
   */
  setMarks({ picked, hover, shown }) {
    const key = JSON.stringify([picked, hover, shown]);
    if (key === this.marksKey) return;
    this.marksKey = key;
    for (const list of Object.values(this.marks)) for (const x of list) this.dropMark(x);
    const under = (id) => [id, ...[...this.ix.props.values()].filter((p) => p.parent === id).flatMap((p) => under(p.id))];
    const make = (item, id, whole, uses) => {
      const body = this.bodies.get(id);
      if (!body) return null;
      const g = new THREE.BufferGeometry();
      for (const [name, at] of Object.entries(body.geometry.attributes)) g.setAttribute(name, at);
      g.setIndex(this.indexOf(item, id, whole));
      const meshes = uses.map(([scene, material, order]) => { const m = this.meshOf(body, g, material); m.renderOrder = order; scene.add(m); return m; });
      const mark = { id, geometry: g, meshes, whole };
      this.placeMark(mark);
      return mark;
    };
    const items = (list, uses) => list.flatMap((item) => (item.prop !== undefined ? under(item.prop).map((id) => make(item, id, true, uses)) : [make(item, item.character, false, uses)])).filter(Boolean);
    this.marks = {
      picked: items(picked, [[this.scene, this.tinted, 5], [this.maskScene, this.masks.all, 1], [this.maskScene, this.masks.seen, 1]]),
      hover: items(hover.filter((x) => !picked.some((y) => keyOf(x) === keyOf(y))), [[this.maskScene, this.masks.hover, 1]]),
      shown: shown.flatMap((id) => (this.ix.characters.has(id) ? [make(null, id, true, [[this.maskScene, this.masks.shown, 1]])] : this.ix.props.has(id) ? under(id).map((x) => make(null, x, true, [[this.maskScene, this.masks.shown, 1]])) : [])).filter(Boolean),
    };
  }

  /** 카메라의 값을 Three.js 의 카메라에 넣는다. 위치와 방향은 cameraFrame 의 것이다. */
  eyeFor(camera, frame, w, h) {
    const f = TD.cameraFrame(camera);
    const ortho = camera.projection === 'orthographic';
    const eye = ortho ? this.eyes.orthographic : this.eyes.perspective;
    const far = Math.max(2000, camera.distance * 20);
    const tan = Math.tan(canvasFov(camera, frame, h) * RAD / 2);
    if (ortho) {
      const y = camera.distance * tan;
      Object.assign(eye, { left: -y * w / h, right: y * w / h, top: y, bottom: -y, near: -far, far });
    } else Object.assign(eye, { fov: canvasFov(camera, frame, h), aspect: w / h, near: Math.max(NEAR, camera.distance / 100000), far });
    eye.updateProjectionMatrix();
    eye.matrixWorld.set(f.right[0], f.up[0], -f.forward[0], f.eye[0], f.right[1], f.up[1], -f.forward[1], f.eye[1], f.right[2], f.up[2], -f.forward[2], f.eye[2], 0, 0, 0, 1);
    eye.matrixWorldInverse.copy(eye.matrixWorld).invert();
    this.shared.uSun.value.set(TD.dot(f.right, this.sun), TD.dot(f.up, this.sun), -TD.dot(f.forward, this.sun));
    this.shared.uEnvUp.value.set(f.right[1], f.up[1], -f.forward[1]);
    this.shared.uOrtho.value = ortho ? 1 : 0;
    this.shared.uFade.value.set(Math.max(45, camera.distance * 2.5), Math.max(260, camera.distance * 12));
    const sky = this.sky.material.uniforms;
    sky.uForward.value.set(...f.forward);
    sky.uRight.value.set(...TD.mulS(f.right, tan * w / h));
    sky.uUp.value.set(...TD.mulS(f.up, tan));
    sky.uFlat.value = ortho ? 1 : 0;
    this.floor.visible = this.ix.scene.floor && f.eye[1] > 0.01;
    if (this.floor.visible) {
      const r = Math.max(60, f.eye[1] * 60);
      this.floor.matrixWorld.set(r, 0, 0, f.eye[0], 0, 1, 0, 0, 0, 0, r, f.eye[2], 0, 0, 0, 1);
      const look = Math.min(60, f.forward[1] < -0.02 ? f.eye[1] / -f.forward[1] : 60);
      this.floor.material.uniforms.uStep.value = [0.5, 1, 2, 5, 10].find((s) => s * 12 >= look) ?? 10;
    }
    return eye;
  }

  /** 캔버스에 그린다. frame 은 이 캔버스 안의 16:9 틀이고, marks 가 참이면 고른 표시도 그린다. */
  render(camera, frame, marks = true) {
    const { renderer } = this;
    const eye = this.eyeFor(camera, frame, this.width, this.height);
    this.chooseLods(camera, new Set(marks ? Object.values(this.marks).flat().map((mark) => mark.id) : []));
    const any = marks && Object.values(this.marks).some((l) => l.length);
    if (any) {
      const [w, h] = [Math.round(this.width * this.ratio), Math.round(this.height * this.ratio)];
      if (this.maskTarget.width !== w || this.maskTarget.height !== h) this.maskTarget.setSize(w, h);
      renderer.setRenderTarget(this.maskTarget);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      const hidden = [this.sky, this.floor, ...this.marks.picked.map((x) => x.meshes[0])].map((m) => [m, m.visible]);
      for (const [m] of hidden) m.visible = false;
      this.scene.overrideMaterial = this.depthOnly;
      renderer.render(this.scene, eye);
      this.scene.overrideMaterial = null;
      for (const [m, v] of hidden) m.visible = v;
      renderer.render(this.maskScene, eye);
      renderer.setRenderTarget(null);
    }
    renderer.clear();
    for (const x of this.marks.picked) {
      const body = this.bodies.get(x.id);
      x.meshes[0].visible = marks && !body?.linked && body?.mesh.visible === true;
    }
    renderer.render(this.scene, eye);
    this.renderBloom(eye, this.width * this.ratio, this.height * this.ratio, null);
    if (any) {
      this.edge.uniforms.uMask.value = this.maskTarget.texture;
      this.edge.uniforms.uPixel.value.set(1 / this.maskTarget.width, 1 / this.maskTarget.height);
      this.edge.uniforms.uWide.value = 1.6 * this.ratio;
      renderer.render(this.edgeScene, eye);
    }
  }

  renderBloom(eye, w, h, target) {
    const material = this.glow;
    if (!material.uniforms.uStrength.value) return;
    const gw = Math.max(1, Math.round(w / 4)), gh = Math.max(1, Math.round(h / 4));
    this.glowTarget.setSize(gw, gh);
    material.uniforms.uStep.value.set(1 / gw, 1 / gh);
    const sky = this.sky.visible, floor = this.floor.visible;
    this.sky.visible = this.floor.visible = false;
    const overlays = [...this.marks.picked.map((m) => m.meshes[0]), ...[...this.bodies.values()].flatMap((body) => body.glbRoot ? [body.glbRoot] : [])];
    const tinted = overlays.map((mesh) => [mesh, mesh.visible]);
    for (const [mesh] of tinted) mesh.visible = false;
    this.shared.uEmitOnly.value = 1;
    this.renderer.setRenderTarget(this.glowTarget);
    this.renderer.setClearColor(0, 0);
    this.renderer.clear();
    this.renderer.render(this.scene, eye);
    this.shared.uEmitOnly.value = 0;
    this.sky.visible = sky;
    this.floor.visible = floor;
    for (const [mesh, visible] of tinted) mesh.visible = visible;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.glowScene, eye);
  }

  /** 컷 하나의 작은 그림(ImageData). 같은 renderer 로 화면 밖에 그린다. 다음에 화면을 그리기 전에 지금 순간의 행렬을 다시 넣는다. */
  picture(world, camera, w, h) {
    const { renderer } = this;
    const now = this.world;
    if (!this.small) this.small = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
    if (this.small.width !== w || this.small.height !== h) this.small.setSize(w, h);
    this.setWorld(world);
    const eye = this.eyeFor(camera, { x: 0, y: 0, w, h }, w, h);
    this.chooseLods(camera, new Set(), false);
    for (const x of this.marks.picked) x.meshes[0].visible = false;
    renderer.setRenderTarget(this.small);
    renderer.clear();
    renderer.render(this.scene, eye);
    this.renderBloom(eye, w, h, this.small);
    const px = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(this.small, 0, 0, w, h, px);
    renderer.setRenderTarget(null);
    if (now) this.setWorld(now);
    const out = new ImageData(w, h);
    // WebGL 은 아래 줄부터 준다
    for (let y = 0; y < h; y += 1) out.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
    return out;
  }

  /** 그래픽 메모리에 둔 것을 모두 내놓는다. 그래픽을 잃은 동안 부르면, 되돌아온 뒤에 옛 것을 지우려다 콘솔에 경고가 나지 않는다. 다시 쓸 때는 setData 부터 한다. */
  empty() {
    for (const list of Object.values(this.marks)) for (const x of list) this.dropMark(x);
    this.marks = { picked: [], hover: [], shown: [] };
    for (const id of [...this.bodies.keys()]) this.drop(id);
    this.maskTarget.dispose();
    this.glowTarget.dispose();
    this.small?.dispose();
  }

  dispose() {
    this.empty();
    this.fading?.dispose();
    this.glow.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
