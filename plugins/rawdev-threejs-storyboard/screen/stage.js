// 장면을 Three.js 로 그린다. Three.js 는 그리기만 한다. 관절, 소품, 카메라의 행렬은 draw.js(TD)가 계산한 것을 그대로 넣고, record 에 없는 것은 만들지 않는다
// (docs/ko/history/draft_plugin_3d.md 5.7절). 빛과 색의 계산은 AI 의 그림(draw.js 의 paint)과 같은 식이다: 면마다 하나의 밝기, sRGB 값에 바로 곱한다.
import * as THREE from './three.js';
import { TD } from '../src/draw.js';
import { canvasFov } from './look.js';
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
varying vec3 vTone;
varying vec3 vPlace;
#include <skinning_pars_vertex>
void main() {
  vec3 transformed = position;
  #include <skinbase_vertex>
  #include <skinning_vertex>
  vec4 p = modelViewMatrix * vec4(transformed, 1.0);
  vTone = tone;
  vPlace = p.xyz;
  gl_Position = projectionMatrix * p;
}`;
// 면의 방향은 옆 픽셀과의 차이로 안다. 그래서 언제나 보는 사람 쪽이고, 얇은 면도 양쪽이 같게 보인다
const BODY_FRAGMENT = `
uniform vec3 uSun;
uniform float uAmbient;
uniform vec3 uHorizon;
uniform vec2 uFade;
uniform vec4 uTint;
varying vec3 vTone;
varying vec3 vPlace;
void main() {
  vec3 n = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
  float light = uAmbient + 0.08 + (1.0 - uAmbient) * max(0.0, dot(n, uSun));
  vec3 c = min(mix(vTone, uTint.rgb, uTint.a) * light, vec3(1.0));
  gl_FragColor = vec4(mix(c, uHorizon, smoothstep(uFade.x, uFade.y, length(vPlace))), 1.0);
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
  const ranges = [];
  let v = 0;
  let i = 0;
  for (const p of parts) {
    const n = p.pos.length / 3;
    pos.set(p.pos, v * 3);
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
    this.shared = { uSun: color3(), uAmbient: { value: 0.5 }, uHorizon: color3(), uFade: { value: new THREE.Vector2(100, 1000) } };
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
      const key = JSON.stringify([person ? [rec.source, rec.proportions] : [rec.shape, rec.size, rec.radius, rec.height], model && [model.digest, model.joints, ix.rough.has(model.id)]]);
      left.delete(rec.id);
      let body = this.bodies.get(rec.id);
      if (!body || body.key !== key) {
        this.drop(rec.id);
        const parts = TD.bodyParts(ix, rec.id);
        const joints = person ? TD.jointTree(ix, rec.id).length + 1 : 0;
        body = { key, tone: null, m: null, bones: null, ...bodyGeometry(parts, joints) };
        if (person) {
          body.bones = Array.from({ length: joints }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
          body.skeleton = new THREE.Skeleton(body.bones, body.bones.map(() => new THREE.Matrix4()));
        }
        body.mesh = this.meshOf(body, body.geometry, this.plain);
        body.mesh.userData.record = rec.id;
        this.scene.add(body.mesh);
        this.bodies.set(rec.id, body);
      } else {
        // 같은 점이어도 새로 읽은 부분 목록을 가리키게 한다(누른 부분과 관절을 찾을 때 견준다)
        const parts = TD.bodyParts(ix, rec.id);
        body.ranges.forEach((r, i) => { r.part = parts[i]; });
        body.m = null;
      }
      const tone = JSON.stringify([rec.color, body.ranges.map((r) => r.part.color)]);
      if (body.tone !== tone) { paintTone(body, rec.color); body.tone = tone; }
    }
    for (const id of left) this.drop(id);
    const bg = ix.scene.background;
    this.sky.material.uniforms.uTop.value.set(...rgb(bg));
    this.shared.uHorizon.value.set(...rgb(horizonOf(bg)));
    const ink = dark(bg) ? '#ffffff' : '#000000';
    this.floor.material.uniforms.uFloor.value.set(...rgb(TD.mixHex(bg, ink, 0.045)));
    this.floor.material.uniforms.uLine.value.set(...rgb(TD.mixHex(bg, ink, 0.13)));
    this.shared.uAmbient.value = ix.light.ambient;
    const l = ix.light;
    this.sun = [Math.sin(l.yaw * RAD) * Math.cos(l.pitch * RAD), Math.sin(l.pitch * RAD), Math.cos(l.yaw * RAD) * Math.cos(l.pitch * RAD)];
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
    body.geometry.dispose();
    body.skeleton?.dispose();
    this.bodies.delete(id);
    this.marksKey = '';
  }

  /** 어느 순간의 행렬을 넣는다. 그 순간에 움직이지 않은 것은 건너뛴다(worldAt 이 같은 행렬을 다시 준다). */
  setWorld(world) {
    if (this.world === world) return;
    this.world = world;
    for (const [id, body] of this.bodies) {
      body.mesh.visible = !world.hidden.has(id);
      const m = world.characters.get(id) ?? world.props.get(id);
      if (body.m === m) continue;
      body.m = m;
      if (body.bones) {
        m.S.forEach((x, i) => setMat(body.bones[i].matrixWorld, x));
        setMat(body.bones[body.bones.length - 1].matrixWorld, m.base);
      } else setMat(body.mesh.matrixWorld, m);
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
    } else Object.assign(eye, { fov: canvasFov(camera, frame, h), aspect: w / h, near: NEAR, far });
    eye.updateProjectionMatrix();
    eye.matrixWorld.set(f.right[0], f.up[0], -f.forward[0], f.eye[0], f.right[1], f.up[1], -f.forward[1], f.eye[1], f.right[2], f.up[2], -f.forward[2], f.eye[2], 0, 0, 0, 1);
    eye.matrixWorldInverse.copy(eye.matrixWorld).invert();
    this.shared.uSun.value.set(TD.dot(f.right, this.sun), TD.dot(f.up, this.sun), -TD.dot(f.forward, this.sun));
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
    for (const x of this.marks.picked) x.meshes[0].visible = marks && this.bodies.get(x.id)?.mesh.visible === true;
    renderer.render(this.scene, eye);
    if (any) {
      this.edge.uniforms.uMask.value = this.maskTarget.texture;
      this.edge.uniforms.uPixel.value.set(1 / this.maskTarget.width, 1 / this.maskTarget.height);
      this.edge.uniforms.uWide.value = 1.6 * this.ratio;
      renderer.render(this.edgeScene, eye);
    }
  }

  /** 컷 하나의 작은 그림(ImageData). 같은 renderer 로 화면 밖에 그린다. 다음에 화면을 그리기 전에 지금 순간의 행렬을 다시 넣는다. */
  picture(world, camera, w, h) {
    const { renderer } = this;
    const now = this.world;
    if (!this.small) this.small = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
    if (this.small.width !== w || this.small.height !== h) this.small.setSize(w, h);
    this.setWorld(world);
    const eye = this.eyeFor(camera, { x: 0, y: 0, w, h }, w, h);
    for (const x of this.marks.picked) x.meshes[0].visible = false;
    renderer.setRenderTarget(this.small);
    renderer.clear();
    renderer.render(this.scene, eye);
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
    this.small?.dispose();
  }

  dispose() {
    this.empty();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
