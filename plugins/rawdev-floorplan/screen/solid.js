// 지붕 없는 3D 보기. 평면과 같은 solids() 의 상자를 그린다. 고른 층의 아래에 아래층들이 쌓여 있고, 보는 사람 쪽의 바깥벽은 비쳐 보인다.
// 상자는 종류(보통, 비치는 벽, 유리)마다 InstancedMesh 하나로 모아 가구 300개인 층도 몇 번만 그린다. 다시 만들 때 앞의 것은 모두 해제한다.
import * as T from './three.js';
import { core, inside } from '../src/geometry.ts';
import { tone } from '../src/draw.ts';
import { bounds, kindIn, reader, run, SLAB, unit } from '../src/plan.ts';
import { arrivals, heightOf, solids } from '../src/things.ts';

const RAD = Math.PI / 180;
/** 부분의 색, 없으면 가구의 모양의 색, 그것도 없으면 나무색이다 */
const PART = { frame: '#9a7b5d', soft: '#8fa3b5', pillow: '#f7f5f0', top: '#b08a62', leg: '#6f5a45', step: '#d0b99a', leaf: '#6f9a67', screen: '#2b3038', hole: '#6b6459' };
const LOOK = { rug: '#dcc7a8', fridge: '#d9dde0', sink: '#f4f6f7', toilet: '#f4f6f7', bath: '#f4f6f7', shower: '#d5e7ee', stove: '#5b626a', counter: '#d8d2c6', wardrobe: '#c5a580', tv: '#8a6f55', plant: '#a98462' };
const KIND = { wall: '#f3f0ea', door: '#b98d62', glass: '#9fd0e6' };
const colorOf = (s) => (s.kind === 'item' ? PART[s.part] ?? LOOK[s.look] ?? '#b9a184' : KIND[s.kind]);
const MARKS = { sel: ['#2563c9', 0.62], line: ['#2563c9', 0.3], ai: ['#c2255c', 0.6], new: ['#f2b705', 0.6] };

/** 이 브라우저가 WebGL 2 로 그릴 수 있는지. 먼저 물어보고 만든다. Three.js 는 만들지 못하면 콘솔에 오류를 남긴다. */
export function canSolid() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch { return false; }
}

export function makeSolid(app, host, onLost) {
  const gl = new T.WebGLRenderer({ antialias: true, alpha: true });
  gl.setPixelRatio(Math.min(2, devicePixelRatio));
  const canvas = gl.domElement;
  host.replaceChildren(canvas);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(38, 1);
  scene.add(new T.HemisphereLight('#ffffff', '#b8b0a4', 1.85));
  const sun = new T.DirectionalLight('#ffffff', 1.25);
  sun.position.set(-700, 1500, 600);
  scene.add(sun);

  const box = new T.BoxGeometry(1, 1, 1);
  const plain = new T.MeshLambertMaterial();
  const faint = new T.MeshLambertMaterial({ transparent: true, opacity: 0.12, depthWrite: false });
  const glassy = new T.MeshLambertMaterial({ transparent: true, opacity: 0.45, depthWrite: false });
  const ink = new T.LineBasicMaterial({ color: '#4a5460', transparent: true, opacity: 0.35 });

  const look = { yaw: 32, pitch: 48, far: 1900, at: new T.Vector3() };
  let group = null;          // 지금 그린 것 전부
  let boxes = [];            // 상자마다 { s, id, type, mine, z, out, matrix, color }
  let layers = null;         // { solid, faint, glass }: InstancedMesh 와 그 안의 차례(list)
  let plates = [];           // 방의 바닥
  let floorAt = 0;           // 고른 층의 바닥 높이(cm)
  let fade = '';
  let fitted = true;
  let built = '';            // 맞춘 층과 크기

  function clear() {
    if (!group) return;
    scene.remove(group);
    group.traverse((n) => { if (n.isInstancedMesh) n.dispose(); else if (n.geometry && n.geometry !== box) { n.geometry.dispose(); if (n.material !== ink) n.material.dispose(); } });
    group = null;
    boxes = [];
    plates = [];
    layers = null;
  }

  /** 바깥벽이면 밖을 보는 방향 */
  function outward(r, wall) {
    const rooms = r.roomsOf(wall);
    if (rooms.length !== 1) return null;
    const w = r.m.walls[wall];
    const u = unit(w);
    const n = [-u[1], u[0]];
    const c = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
    return inside([c[0] + n[0] * 5, c[1] + n[1] * 5], r.line(rooms[0])) ? [-n[0], -n[1]] : n;
  }

  function build() {
    clear();
    if (!app.reader) { render(); return; }
    group = new T.Group();
    const { house } = app;
    const until = house.order.slice(0, house.order.indexOf(app.floor) + 1);
    const points = [];
    const edge = new T.Matrix4();
    let z = 0;
    for (const f of until) {
      const mine = f === app.floor;
      const r = mine ? app.reader : reader(house.floors[f]);
      const { m } = r;
      const high = m.floor.height;
      for (const id in m.rooms) {
        const g = new T.ShapeGeometry(new T.Shape(r.line(id).map((p) => new T.Vector2(p[0], -p[1]))));
        g.rotateX(-Math.PI / 2);
        const color = new T.Color(tone(m.rooms[id]));
        const plate = new T.Mesh(g, new T.MeshLambertMaterial({ color, side: T.DoubleSide }));
        plate.position.y = z;
        plate.userData = { id, type: 'room', mine, color };
        plates.push(plate);
        group.add(plate);
      }
      for (const s of solids(r, arrivals(house, f))) {
        const type = s.kind === 'item' ? 'item' : s.kind === 'wall' ? 'wall' : 'opening';
        // 위에 층이 있으면 벽을 바닥의 두께만큼 올려 사이가 비지 않게 한다. 벽도 계단도 위층의 바닥보다 조금 낮아야 그 바닥에 비치지 않는다
        const top = high + SLAB - 1 - s.z;
        const h = mine ? s.h : s.kind === 'wall' && s.z + s.h > high - 1 ? top : Math.min(s.h, top);
        const turn = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -s.turn * RAD);
        const matrix = new T.Matrix4().compose(new T.Vector3(s.x, z + s.z + h / 2, s.y), turn, new T.Vector3(s.w, h, s.d));
        boxes.push({ id: s.id, type, mine, glass: s.kind === 'glass', out: mine && s.of ? outward(r, s.of) : null, matrix, color: new T.Color(colorOf(s)) });
        // 가구의 모서리만 선을 긋는다. 면과 같은 곳이면 깜빡이므로 조금 바깥이다
        if (s.kind === 'item') {
          edge.compose(new T.Vector3(s.x, z + s.z + h / 2 + 0.3, s.y), turn, new T.Vector3(s.w + 0.6, h, s.d + 0.6));
          for (const c of EDGES.flat()) points.push(...new T.Vector3(...c).applyMatrix4(edge).toArray());
        }
      }
      if (mine) floorAt = z; else z += high + SLAB;
    }
    const lines = new T.BufferGeometry();
    lines.setAttribute('position', new T.BufferAttribute(new Float32Array(points), 3));
    group.add(new T.LineSegments(lines, ink));
    const make = (material, n) => { const mesh = new T.InstancedMesh(box, material, Math.max(1, n)); mesh.frustumCulled = false; mesh.count = 0; group.add(mesh); return { mesh, list: [] }; };
    const [glass, outer] = [boxes.filter((x) => x.glass).length, boxes.filter((x) => x.out).length];
    layers = { solid: make(plain, boxes.length), faint: make(faint, outer), glass: make(glassy, glass) };
    layers.faint.mesh.renderOrder = 2;
    layers.glass.mesh.renderOrder = 1;
    scene.add(group);
    fade = '';
    const key = `${app.floor} ${JSON.stringify(bounds(app.reader.m))}`;
    if (fitted && built !== key) fit(false);
    built = key;
    paint();
  }

  const facing = (out) => out[0] * Math.sin(look.yaw * RAD) + out[1] * Math.cos(look.yaw * RAD) > 0.12;
  /** 상자를 보통, 비치는 벽, 유리로 나누어 담는다. 보는 방향이 벽 하나를 넘을 때만 다시 한다. */
  function share() {
    for (const l of Object.values(layers)) { l.list = []; l.mesh.count = 0; }
    for (const x of boxes) {
      const l = x.out && facing(x.out) ? layers.faint : x.glass ? layers.glass : layers.solid;
      const n = l.list.length;
      l.mesh.setMatrixAt(n, x.matrix);
      l.mesh.setColorAt(n, x.shown);
      l.list.push(x);
      l.mesh.count = n + 1;
    }
    for (const l of Object.values(layers)) { l.mesh.instanceMatrix.needsUpdate = true; if (l.mesh.instanceColor) l.mesh.instanceColor.needsUpdate = true; l.mesh.boundingSphere = null; l.mesh.boundingBox = null; }
  }
  const fadeKey = () => boxes.map((x) => (x.out ? (facing(x.out) ? 1 : 0) : '')).join('');

  function paint() {
    if (!layers) return;
    const { m } = app.reader;
    const marks = new Map();
    for (const id of app.fresh) marks.set(id, 'new');
    for (const t of app.pick.items) if (t.type === 'wall') for (const id of run(m, t.id)) marks.set(id, 'line');
    for (const id of app.shown?.targets ?? []) marks.set(id, 'ai');
    for (const t of app.pick.items) marks.set(t.id, 'sel');
    const shown = (x, color) => { const k = x.mine ? MARKS[marks.get(x.id)] : null; return k ? color.clone().lerp(new T.Color(k[0]), k[1]) : color; };
    for (const x of boxes) x.shown = shown(x, x.color);
    for (const p of plates) p.material.color.copy(shown(p.userData, p.userData.color));
    fade = fadeKey();
    share();
    render();
  }

  // --- 보는 곳 ---

  const size = () => [host.clientWidth, host.clientHeight];
  function aim() {
    const [y, p] = [look.yaw * RAD, look.pitch * RAD];
    camera.position.set(look.at.x + look.far * Math.cos(p) * Math.sin(y), look.at.y + look.far * Math.sin(p), look.at.z + look.far * Math.cos(p) * Math.cos(y));
    camera.lookAt(look.at);
    // 멀리서 볼수록 가까운 쪽을 잘라, 1cm 떨어진 면의 앞뒤가 바뀌지 않게 한다
    camera.near = Math.max(8, look.far / 60);
    camera.far = look.far * 8 + 5000;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  function render() {
    if (host.hidden) return;
    const [w, h] = size();
    if (!w) return;
    aim();
    if (layers) { const k = fadeKey(); if (k !== fade) { fade = k; share(); } }
    gl.setScissorTest(false);
    gl.render(scene, camera);
    app.placeMarks();
  }
  function resize() {
    const [w, h] = size();
    if (!w || host.hidden) return;
    gl.setSize(w, h, false);
    camera.aspect = w / h;
    // 아래 버튼이 덮는 만큼 그림을 위로 올린다
    camera.setViewOffset(w, h, 0, app.foot() / 2, w, h);
    camera.updateProjectionMatrix();
    if (fitted && app.reader) fit(false);
    render();
  }
  function fit(draw = true) {
    const b = bounds(app.reader.m);
    const high = app.reader.m.floor.height;
    const [w, h] = size();
    const tall = floorAt + high;
    look.at.set((b.x0 + b.x1) / 2, floorAt ? floorAt * 0.75 : 40, (b.y0 + b.y1) / 2);
    // 여덟 모서리가 모두 들어오는 거리를 찾는다
    const t = Math.tan((camera.fov / 2) * RAD);
    const [v, u] = [t * Math.max(0.3, (h - app.foot() - 30) / Math.max(1, h)), t * (w / Math.max(1, h)) * 0.95];
    const [y, p] = [look.yaw * RAD, look.pitch * RAD];
    const front = new T.Vector3(Math.cos(p) * Math.sin(y), Math.sin(p), Math.cos(p) * Math.cos(y));
    const right = new T.Vector3(Math.cos(y), 0, -Math.sin(y));
    const up = new T.Vector3().crossVectors(front, right);
    const corners = [b.x0, b.x1].flatMap((x) => [b.y0, b.y1].flatMap((z) => [0, tall].map((e) => new T.Vector3(x, e, z))));
    // 가까운 쪽이 크게 보여 집이 한쪽으로 쏠린다. 보이는 네모의 가운데로 조금씩 옮기며 맞춘다
    for (let i = 0; i < 4; i += 1) {
      look.far = 300;
      for (const at of corners) { const c = at.clone().sub(look.at); const near = c.dot(front); look.far = Math.max(look.far, near + Math.abs(c.dot(right)) / u, near + Math.abs(c.dot(up)) / v); }
      const seen = corners.map((at) => { const c = at.clone().sub(look.at); const deep_ = look.far - c.dot(front); return [c.dot(right) / deep_, c.dot(up) / deep_]; });
      const half = (k) => ((Math.min(...seen.map((s) => s[k])) + Math.max(...seen.map((s) => s[k]))) / 2) * look.far;
      if (i < 3) look.at.addScaledVector(right, half(0)).addScaledVector(up, half(1));
    }
    look.far *= 1.04;
    fitted = true;
    if (draw) { render(); app.keep(); }
  }
  const moved = () => { fitted = false; render(); app.keep(); };
  const turn = (dx, dy) => { look.yaw -= dx; look.pitch = Math.max(8, Math.min(89, look.pitch + dy)); moved(); };
  const slide = (dx, dy) => {
    const k = (look.far * Math.tan((camera.fov / 2) * RAD) * 2) / Math.max(1, size()[1]);
    const y = look.yaw * RAD;
    look.at.x -= (dx * Math.cos(y) + dy * Math.sin(y)) * k;
    look.at.z -= (-dx * Math.sin(y) + dy * Math.cos(y)) * k;
    moved();
  };
  const zoom = (factor) => { look.far = Math.max(250, Math.min(40000, look.far * factor)); moved(); };

  // --- 손: 끌면 돌리고, 오른쪽 버튼이나 Shift 로 끌면 옮기고, 휠은 크기다. 손가락 둘은 옮기고 크기를 바꾼다 ---

  const ray = new T.Raycaster();
  /** 화면의 점에 있는 것. 비치는 벽은 지나친다. 아래층의 것과 빈 곳은 null 이다 */
  function hitAt(x, y) {
    if (!layers) return null;
    const [w, h] = size();
    ray.setFromCamera(new T.Vector2((x / w) * 2 - 1, 1 - (y / h) * 2), camera);
    const hit = ray.intersectObjects([layers.solid.mesh, layers.glass.mesh, ...plates], false)[0];
    if (!hit) return null;
    const what = hit.instanceId === undefined ? hit.object.userData : Object.values(layers).find((l) => l.mesh === hit.object).list[hit.instanceId];
    if (!what?.mine) return null;
    return { type: what.type, id: what.id, ...(what.type === 'room' ? { at: [hit.point.x, hit.point.z] } : {}) };
  }
  let down = null;
  const fingers = new Map();
  const place = (e) => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const spread = () => { const [a, b] = [...fingers.values()]; return { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], far: Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1])) }; };
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    app.focusScene();
    const at = place(e);
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') fingers.set(e.pointerId, at);
    if (fingers.size === 2) { down = { two: spread() }; return; }
    if (fingers.size > 2) return;
    down = { id: e.pointerId, start: at, at, button: e.button, going: false };
    if (e.pointerType === 'mouse') e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    const at = place(e);
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, at);
    if (down?.two) { const now = spread(); const was = down.two; down.two = now; slide(now.at[0] - was.at[0], now.at[1] - was.at[1]); zoom(was.far / now.far); return; }
    if (!down || e.pointerId !== down.id || (!down.going && Math.hypot(at[0] - down.start[0], at[1] - down.start[1]) < 5)) return;
    const [dx, dy] = [at[0] - down.at[0], at[1] - down.at[1]];
    down.going = true;
    down.at = at;
    if (down.button !== 0 || e.shiftKey) slide(dx, dy); else turn(dx * 0.4, dy * 0.3);
  });
  canvas.addEventListener('pointerup', (e) => {
    fingers.delete(e.pointerId);
    const d = down;
    if (!d || (d.two ? fingers.size > 0 : e.pointerId !== d.id)) return;
    down = null;
    if (!d.two && !d.going && d.button === 0) app.pickOne(hitAt(...d.start), e);
  });
  canvas.addEventListener('pointercancel', (e) => { fingers.delete(e.pointerId); down = null; });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(Math.max(-240, Math.min(240, e.deltaMode ? e.deltaY * 30 : e.deltaY)) * 0.0012)); }, { passive: false });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost(); });

  /** 평면의 점 p 가 바닥에서 z 높이일 때 칸의 어디인지(px). 카메라 뒤면 null */
  function toScreen(p, z = 0) {
    const v = new T.Vector3(p[0], floorAt + z, p[1]).project(camera);
    const [w, h] = size();
    return v.z > 1 ? null : [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
  }
  return {
    draw: build, paint, fit, resize, toScreen, hitAt,
    nudge: (x, y) => turn(-x * 10, y * 6),
    zoom,
    reveal(points, close) { const c = core(points); look.at.x = c[0]; look.at.z = c[1]; if (close) look.far = Math.min(look.far, 900); moved(); },
    /** 표시를 둘 높이. 가구면 그 위, 아니면 문 손잡이쯤이다 */
    heightFor: (id) => { const i = app.reader.m.items[id]; return i ? heightOf(i) + 20 : kindIn(app.reader.m, id) === 'room' ? 5 : 150; },
    state: () => ({ yaw: Math.round(look.yaw), pitch: Math.round(look.pitch), ...(fitted ? {} : { far: Math.round(look.far), at: look.at.toArray().map(Math.round) }) }),
    bring(v) {
      if (![v?.yaw, v?.pitch].every(Number.isFinite)) return;
      look.yaw = v.yaw;
      look.pitch = Math.max(8, Math.min(89, v.pitch));
      if (Number.isFinite(v.far) && Array.isArray(v.at) && v.at.length === 3 && v.at.every(Number.isFinite)) { look.far = v.far; look.at.fromArray(v.at); fitted = false; }
    },
    /** 지금 쥐고 있는 자원의 수 */
    info: () => ({ geometries: gl.info.memory.geometries, textures: gl.info.memory.textures }),
  };
}

/** 크기 1 인 상자의 모서리 열둘 */
const EDGES = [-0.5, 0.5].flatMap((a) => [-0.5, 0.5].flatMap((b) => [[[a, b, -0.5], [a, b, 0.5]], [[a, -0.5, b], [a, 0.5, b]], [[-0.5, a, b], [0.5, a, b]]]));
