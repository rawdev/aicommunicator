// AI 가 코드로 쓴 모양을 한 번 돌려 점과 삼각형으로 만든다(docs/ko/history/draft_plugin_3d.md 5.8절). model.add 와 model.set 의 plan 만 부른다.
// 코드는 QuickJS 안, 이 호출에만 쓰고 버리는 문맥에서 돈다. 네트워크, 파일, 시각, 난수는 처음부터 없고 시간(10초)과 메모리(256MB)의 한도는 코어가 건다.
// 코드가 이 호출의 나머지를 속이지 못하게 하는 것(5.8절 6번):
// 1. 돌리기 전에 닿을 수 있는 내장 객체와 전역을 모두 얼린다(lock). 코드는 JSON, Array.prototype, Math 같은 것을 바꿀 수 없다.
// 2. 코드는 함수의 몸 하나로만 받는다. 함수 밖으로 빠져나가는 글은 문법 오류가 된다(compile).
// 3. 코드가 건넨 값은 그 자리에서 숫자와 글로 한 번만 읽어 베낀다. 코드의 객체를 들고 있지 않는다.
// 4. 첫 거절을 기억해 코드가 try 로 삼켜도 거절한다.
// 결과는 새 문맥에서 도는 validate 가 처음부터 다시 검사한다(model.ts 의 checkModel).
import { TD } from './draw.js';

export const SHAPE_LIMITS = Object.freeze({ code: 20000, triangles: 50000, bytes: 1000000, parts: 100, joints: 100, size: 1000, names: 40 });
export const JOINT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
export const COLOR = /^#[0-9a-f]{6}$/;
/** 제어 글자와 줄바꿈이 없는 한 줄인가. 줄을 나누는 글자 둘(0x2028, 0x2029)도 본다. */
export const oneLine = (text) => { for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i); if (c < 32 || (c > 126 && c < 160) || c === 0x2028 || c === 0x2029) return false; } return true; };
/** 부분의 이름으로 쓸 수 있는가. `$` 로 시작하는 것은 코어의 임시 이름과 헷갈리므로 받지 않는다. */
export const partName = (name) => name.length > 0 && name.length <= SHAPE_LIMITS.names && name.trim() === name && !name.startsWith('$') && oneLine(name);
/** 객체의 열쇠로 쓰면 안 되는 이름(물려받은 칸과 겹친다). */
export const reservedName = (name) => name in {} || name === '__proto__';

/** 코드가 틀렸을 때의 거절. message 는 AI 가 고칠 수 있는 영어 글이고 줄 번호가 들어 있다. */
export class ShapeError extends Error {}

const { freeze, getOwnPropertyDescriptor, getPrototypeOf } = Object;
const { ownKeys } = Reflect;
const evaluate = globalThis.eval;
// 바깥에 닿는 것이 있는 곳(Node, 브라우저)에서는 돌리지 않는다. 시험도 코어의 실행기를 거쳐 부른다
const OUTSIDE = ['process', 'require', 'fetch', 'document', 'window', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'Deno', 'Bun'];

/** 전역에서 닿을 수 있는 것과, 전역에는 없지만 문법으로 닿는 프로토타입을 모두 얼린다. 이 문맥은 이 호출이 끝나면 버려지므로 되돌리지 않는다. */
function lock() {
  const g = globalThis;
  // 입력과 플러그인 논리는 이미 부르는 중이라 더 쓰이지 않는다. 코드가 읽지 못하게 지운다
  for (const k of ownKeys(g)) if (typeof k === 'string' && k.startsWith('__aic')) delete g[k];
  const list = [1].values();
  const seeds = [
    g, getPrototypeOf(list), getPrototypeOf(getPrototypeOf(list)), getPrototypeOf(new Map().entries()), getPrototypeOf(new Set().values()), getPrototypeOf(''[Symbol.iterator]()), getPrototypeOf('a'.matchAll(/a/g)),
    function* () {}, async () => {}, async function* () {}, (function* () {})(), (async function* () {})(), getPrototypeOf(Int8Array),
    getOwnPropertyDescriptor((function () { 'use strict'; return arguments; })(), 'callee')?.get,
  ];
  if (typeof Iterator === 'function') { for (const it of [list.map?.((x) => x), Iterator.from?.({ next: () => ({ done: true, value: 0 }) })]) if (it) seeds.push(getPrototypeOf(it)); }
  const seen = new Set();
  const todo = [];
  const visit = (v) => { if (v !== null && (typeof v === 'object' || typeof v === 'function') && !seen.has(v)) { seen.add(v); todo.push(v); } };
  seeds.forEach(visit);
  while (todo.length) {
    const o = todo.pop();
    visit(getPrototypeOf(o));
    for (const k of ownKeys(o)) { const d = getOwnPropertyDescriptor(o, k); if (d) { visit(d.value); visit(d.get); visit(d.set); } }
  }
  for (const o of seen) freeze(o);
}

// --- 오류의 줄 ---

/** 오류가 난 곳의 줄(AI 의 코드에서, 1부터). 모르면 0. 코드를 감싼 첫 줄을 뺀다. */
const lineOf = (stack, lines) => { const m = typeof stack === 'string' ? /<input>:(\d+)/.exec(stack) : null; return m ? TD.clamp(Number(m[1]) - 1, 1, lines) : 0; };
const at = (line, text) => new ShapeError(`The shape code has an error${line ? ` at line ${line}` : ''}: ${text}`);
/** 코드가 던진 것에서 글 하나를 꺼낸다. 코드가 만든 객체일 수 있으므로 글이 아니면 쓰지 않는다. */
const textOf = (v, k) => { try { const t = v[k]; return typeof t === 'string' ? t : ''; } catch { return ''; } };

const NAMES = ['joint', 'part', 'box', 'ball', 'tube', 'lathe', 'extrude', 'grid', 'tri'];
/**
 * 코드를 함수의 몸으로 만든다. 먼저 돌리지 않고(맨 앞의 throw 0) 문법만 두 모양으로 본다. 화살표 함수의 `}` 뒤에 올 수 있는 글은 클래스의 방법의 `}` 뒤에 올 수
 * 없으므로, 둘 다 맞는 글은 함수 밖으로 빠져나가지 않는다.
 */
function compile(code, lines) {
  for (const text of [`throw 0;(() => {"use strict";\n${code}\n});`, `throw 0;(class{m(){\n${code}\n}});`]) {
    try { evaluate(text); } catch (e) {
      if (e === 0) continue;
      throw at(lineOf(e.stack, lines), `${e.message}. The code is the body of one function`);
    }
  }
  return evaluate(`(function(${NAMES.join(',')}){"use strict";\n${code}\n})`);
}

// --- 도형 ---

/** 고리(점의 수가 같은 닫힌 줄)를 잇는다. 한 점으로 모인 고리는 그대로 꼭지가 된다. capA, capB 는 양 끝을 막는다. */
function rings(list, n, capA, capB) {
  const pos = [];
  const idx = [];
  for (const r of list) pos.push(...r);
  for (let i = 0; i + 1 < list.length; i += 1) for (let j = 0; j < n; j += 1) { const a = i * n + j; const b = i * n + (j + 1) % n; idx.push(a, b, b + n, a, b + n, a + n); }
  const last = (list.length - 1) * n;
  for (let j = 1; j + 1 < n; j += 1) { if (capA) idx.push(0, j + 1, j); if (capB) idx.push(last, last + j, last + j + 1); }
  return [pos, idx];
}

/** 단면 [[x, y]...] 을 세모로 나눈다(귀 자르기). 오목해도 된다. 스스로 엇갈리면 null. */
function triangulate(p) {
  const left = p.map((_, i) => i);
  const out = [];
  const turn = (a, b, c) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[b][1] - p[a][1]) * (p[c][0] - p[a][0]);
  for (let i = 0; i < p.length; i += 1) {
    for (let j = i + 2; j < p.length; j += 1) {
      const a = (i + 1) % p.length; const b = (j + 1) % p.length;
      if (b !== i && turn(i, a, j) * turn(i, a, b) < 0 && turn(j, b, i) * turn(j, b, a) < 0) return null;
    }
  }
  while (left.length > 3) {
    const n = left.length;
    let cut = -1;
    for (let i = 0; i < n && cut < 0; i += 1) {
      const a = left[(i + n - 1) % n]; const b = left[i]; const c = left[(i + 1) % n];
      const t = turn(a, b, c);
      if (t < 0) continue;
      if (t > 1e-12 && left.some((q) => q !== a && q !== b && q !== c && turn(a, b, q) >= 0 && turn(b, c, q) >= 0 && turn(c, a, q) >= 0)) continue;
      cut = i;
      if (t > 1e-12) out.push(a, b, c);
    }
    if (cut < 0) return null;
    left.splice(cut, 1);
  }
  out.push(left[0], left[1], left[2]);
  return out;
}

// --- 무게 ---

/**
 * 점마다 따르는 관절 둘과 무게. 관절에서 자식 관절들까지의 뼈와의 거리로 정하고, 자식이 없으면 부모에서 온 방향으로 같은 길이만큼 이어 본다. 가까울수록 네제곱으로 크게 따른다.
 * 돌려주는 것은 점마다 [부분의 관절 목록에서 a, b, a 의 무게 %] 다.
 */
function weigh(pos, on, joints, kids, soft) {
  const segs = [];
  on.forEach((j, n) => {
    const a = joints[j].at;
    const ends = kids[j].map((k) => joints[k].at);
    if (!ends.length && joints[j].parent >= 0) ends.push(TD.add(a, TD.sub(a, joints[joints[j].parent].at)));
    if (!ends.length) ends.push(a);
    for (const b of ends) { const d = TD.sub(b, a); segs.push([n, a[0], a[1], a[2], d[0], d[1], d[2], 1 / (TD.dot(d, d) || 1)]); }
  });
  const out = [];
  const near = new Array(on.length);
  for (let n = 0; n < pos.length; n += 3) {
    const x = pos[n] / 1000; const y = pos[n + 1] / 1000; const z = pos[n + 2] / 1000;
    near.fill(Infinity);
    for (let s = 0; s < segs.length; s += 1) {
      const g = segs[s];
      const px = x - g[1]; const py = y - g[2]; const pz = z - g[3];
      let t = (px * g[4] + py * g[5] + pz * g[6]) * g[7];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - g[4] * t; const dy = py - g[5] * t; const dz = pz - g[6] * t;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < near[g[0]]) near[g[0]] = d;
    }
    let a = 0; let b = -1;
    for (let k = 1; k < near.length; k += 1) { if (near[k] < near[a]) { b = a; a = k; } else if (b < 0 || near[k] < near[b]) b = k; }
    const wa = 1 / (Math.sqrt(near[a]) + soft) ** 4;
    const wb = 1 / (Math.sqrt(near[b]) + soft) ** 4;
    const w = Math.round(wa / (wa + wb) * 100);
    out.push(w >= 100 ? [a, a, 100] : [a, b, w]);
  }
  return out;
}

/**
 * 코드를 돌려 모양을 만든다. 돌려주는 것: { joints: [[이름, 부모 이름이나 null, [x, y, z]]], parts: [{ name, color, joints, triangles, box }], mesh: [{ v, i, w? }], digest }.
 * 틀리면 ShapeError 를 던진다. 같은 코드면 언제나 같은 결과다.
 */
export function buildShape(code) {
  const L = SHAPE_LIMITS;
  const found = OUTSIDE.find((k) => k in globalThis);
  if (found) throw new Error(`Shape code runs only inside the AIC plugin runner (found ${found})`);
  const lines = code.split('\n').length;
  lock();
  const body = compile(code, lines);

  const joints = [];
  const jointAt = new Map();
  const parts = [];
  const partAt = new Map();
  let cur = null;
  let count = 0;
  let inside = '';
  let failed = '';
  // 첫 거절의 글을 기억한다. 던진 객체는 코드가 잡아 고칠 수 있으므로 끝에서 다시 만든다. 줄 번호는 AI 의 코드에서 우리 함수를 부른 줄이다
  const stop = (text) => { if (!failed) failed = at(lineOf(new Error('x').stack, lines), text).message; throw new ShapeError(failed); };
  const show = (v) => { const t = typeof v; if (t === 'string') return JSON.stringify(v.slice(0, 60)); if (t === 'number' || t === 'boolean' || v === undefined || v === null) return String(v); return Array.isArray(v) ? 'a list' : t === 'function' ? 'a function' : `a value of type ${t}`; };
  const free = (name) => { if (inside) stop(`${name} cannot be called inside the function given to ${inside}. That function only returns ${inside === 'grid' ? 'a point' : 'a radius'}`); };

  // 값은 한 번만 읽어 베낀다. 코드가 준 객체는 읽을 때마다 다른 값을 낼 수 있다
  const num = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) stop(`${what} is not a number (got ${show(v)})`); return v; };
  const coord = (v, what) => { const x = num(v, what); if (x < -L.size || x > L.size) stop(`${what} is ${x}, farther than ${L.size} m. Lengths are in meters`); return x; };
  const list = (v, what, low, high) => { if (!Array.isArray(v)) stop(`${what} is a list (got ${show(v)})`); const n = v.length; if (!(n >= low && n <= high)) stop(`${what} has ${low === high ? low : `${low} to ${high}`} items (got ${n})`); const out = []; for (let i = 0; i < n; i += 1) out.push(v[i]); return out; };
  const point = (v, what) => { if (!Array.isArray(v) || v.length !== 3) stop(`${what} is a point [x, y, z] (got ${show(v)})`); const p = [v[0], v[1], v[2]]; return [coord(p[0], `x of ${what}`), coord(p[1], `y of ${what}`), coord(p[2], `z of ${what}`)]; };
  const above = (v, what) => { const x = coord(v, what); if (x <= 0) stop(`${what} is more than 0 (got ${x})`); return x; };
  const whole = (v, what, low, high, fallback) => { if (v === undefined) return fallback; const x = num(v, what); if (!Number.isInteger(x) || x < low || x > high) stop(`${what} is a whole number from ${low} to ${high} (got ${x})`); return x; };
  const room = (name, more) => { if (count + more > L.triangles) stop(`${name} would make ${count + more} triangles. One shape can have ${L.triangles}. Use fewer segments`); };
  const need = (name) => { free(name); if (!cur) stop(`${name} needs a part first. Start one with part("body", "#8d969e")`); };

  /** 점과 삼각형을 지금 부분에 더한다. 같은 자리(1mm)의 점은 하나로 쓰고, 납작한 삼각형은 뺀다. */
  const put = (name, pos, idx) => {
    const to = [];
    for (let n = 0; n < pos.length; n += 3) {
      const x = Math.round(coord(pos[n], `x of ${name}`) * 1000) + 0; const y = Math.round(coord(pos[n + 1], `y of ${name}`) * 1000) + 0; const z = Math.round(coord(pos[n + 2], `z of ${name}`) * 1000) + 0;
      const key = `${x} ${y} ${z}`;
      let k = cur.at.get(key);
      if (k === undefined) { k = cur.pos.length / 3; cur.at.set(key, k); cur.pos.push(x, y, z); }
      to.push(k);
    }
    room(name, idx.length / 3);
    for (let n = 0; n < idx.length; n += 3) { const a = to[idx[n]]; const b = to[idx[n + 1]]; const c = to[idx[n + 2]]; if (a !== b && b !== c && a !== c) { cur.idx.push(a, b, c); count += 1; } }
  };
  /** 코드가 준 함수를 부른다. 그 안에서 우리 함수를 부르지 못하게 한다. */
  const ask = (name, f, ...args) => { inside = name; try { return f(...args); } finally { inside = ''; } };

  const joint = (name, parent, pos) => {
    free('joint');
    if (typeof name !== 'string' || !JOINT_NAME.test(name) || reservedName(name)) stop(`A joint name is letters, digits and _ and starts with a letter, up to ${L.names} characters (got ${show(name)})`);
    if (jointAt.has(name)) stop(`There are two joints named ${show(name)}. Every joint needs its own name`);
    if (joints.length >= L.joints) stop(`One shape can have ${L.joints} joints`);
    const root = parent === null || parent === undefined;
    if (!root && !jointAt.has(parent)) stop(`Joint ${show(name)} has the parent ${show(parent)}, which is not a joint yet. Joints so far: ${joints.map((j) => j.name).join(', ') || 'none'}`);
    if (root && joints.length) stop(`Joint ${show(name)} has no parent, but ${show(joints[0].name)} is already the root. Only the first joint has no parent`);
    const p = TD.rnd3(point(pos, `the position of joint ${show(name)}`), 4);
    jointAt.set(name, joints.length);
    joints.push({ name, parent: root ? -1 : jointAt.get(parent), at: p });
  };
  const part = (name, color, on) => {
    free('part');
    if (typeof name !== 'string' || !partName(name)) stop(`A part name is 1 to ${L.names} characters on one line, without spaces at the ends, and does not start with $ (got ${show(name)})`);
    const keys = on === undefined || on === null ? null : typeof on === 'string' ? [on] : list(on, `The joints of part ${show(name)}`, 1, L.joints);
    const follow = [];
    for (const k of keys ?? []) {
      if (typeof k !== 'string' || !jointAt.has(k)) stop(`Part ${show(name)} follows the joint ${show(k)}, which does not exist. Joints so far: ${joints.map((j) => j.name).join(', ') || 'none'}`);
      if (!follow.includes(jointAt.get(k))) follow.push(jointAt.get(k));
    }
    const had = partAt.get(name);
    const hex = typeof color === 'string' ? color.toLowerCase() : color;
    if (!(had && color === undefined) && (typeof hex !== 'string' || !COLOR.test(hex))) stop(`The color of part ${show(name)} is written like "#8d969e" (got ${show(color)})`);
    if (had) {
      // 같은 이름을 다시 쓰면 그 부분에 이어서 더한다
      if ((hex !== undefined && hex !== had.color) || (keys && (follow.length !== had.on.length || follow.some((k) => !had.on.includes(k))))) stop(`Part ${show(name)} already exists with another color or other joints. Use another name`);
      cur = had;
      return;
    }
    if (parts.length >= L.parts) stop(`One shape can have ${L.parts} parts`);
    cur = { name, color: hex, on: follow, pos: [], idx: [], at: new Map() };
    parts.push(cur);
    partAt.set(name, cur);
  };
  const box = (center, size) => {
    need('box');
    const c = point(center, 'the center of box');
    const s = typeof size === 'number' ? [size, size, size] : point(size, 'the size of box');
    s.forEach((v, i) => above(v, `${'xyz'[i]} of the size of box`));
    const m = TD.shapeMesh({ shape: 'box', size: s });
    for (let n = 0; n < m.pos.length; n += 1) m.pos[n] += c[n % 3];
    put('box', m.pos, m.idx);
  };
  const ball = (center, radius, around, rows) => {
    need('ball');
    const c = point(center, 'the center of ball');
    const r = typeof radius === 'number' ? [radius, radius, radius] : point(radius, 'the radius of ball');
    r.forEach((v) => above(v, 'the radius of ball'));
    const n = whole(around, 'the third value of ball (points around)', 3, 64, 16);
    const m = whole(rows, 'the fourth value of ball (rows)', 2, 64, Math.max(2, Math.round(n * 0.6)));
    room('ball', n * (m - 1) * 2);
    const out = [];
    for (let i = 0; i <= m; i += 1) { const p = i / m * Math.PI; const ring = []; const s = i === 0 || i === m ? 0 : Math.sin(p); for (let j = 0; j < n; j += 1) { const t = j / n * 2 * Math.PI; ring.push(c[0] + r[0] * s * Math.cos(t), c[1] - r[1] * Math.cos(p), c[2] - r[2] * s * Math.sin(t)); } out.push(ring); }
    put('ball', ...rings(out, n, false, false));
  };
  const tube = (points, radius, around, along) => {
    need('tube');
    const p = list(points, 'The points of tube', 2, 200).map((v, i) => point(v, `point ${i + 1} of tube`)).filter((v, i, all) => i === 0 || TD.len(TD.sub(v, all[i - 1])) > 1e-6);
    if (p.length < 2) stop('The points of tube are all in one place');
    const n = whole(around, 'the third value of tube (points around)', 3, 64, 12);
    const rows = whole(along, 'the fourth value of tube (rings along)', 1, 400, TD.clamp((p.length - 1) * 6, 6, 200));
    room('tube', rows * n * 2);
    if (typeof radius !== 'function') above(radius, 'the radius of tube');
    const dirs = p.slice(1).map((v, i) => TD.unit(TD.sub(v, p[i])));
    // 꺾인 곳에서 고리가 갑자기 돌지 않도록 점마다의 방향을 앞뒤의 평균으로 두고 그 사이를 잇는다
    const tangent = p.map((_, i) => { const t = TD.unit(TD.add(dirs[Math.max(0, i - 1)], dirs[Math.min(dirs.length - 1, i)])); return TD.len(t) > 0 ? t : dirs[Math.min(dirs.length - 1, i)]; });
    const out = [];
    let side = null;
    let ends = [0, 0];
    for (let i = 0; i <= rows; i += 1) {
      const u = i / rows;
      const x = u * (p.length - 1);
      const k = Math.min(p.length - 2, Math.floor(x));
      const f = x - k;
      const c = TD.mix3(p[k], p[k + 1], f);
      const d = TD.unit(TD.mix3(tangent[k], tangent[k + 1], f));
      const r = typeof radius === 'function' ? coord(ask('tube', radius, u), `the radius of tube at u ${TD.rnd(u, 3)}`) : radius;
      if (r < 0) stop(`The radius of tube at u ${TD.rnd(u, 3)} is ${TD.rnd(r, 4)}. It is 0 or more`);
      side = side && TD.len(TD.cross(side, d)) > 1e-6 ? side : Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const e = TD.unit(TD.sub(side, TD.mulS(d, TD.dot(side, d))));
      const g = TD.cross(d, e);
      side = e;
      if (i === 0) ends = [r, r]; else ends[1] = r;
      const ring = [];
      for (let j = 0; j < n; j += 1) { const t = j / n * 2 * Math.PI; const a = r * Math.cos(t); const b = r * Math.sin(t); ring.push(c[0] + e[0] * a + g[0] * b, c[1] + e[1] * a + g[1] * b, c[2] + e[2] * a + g[2] * b); }
      out.push(ring);
    }
    put('tube', ...rings(out, n, ends[0] > 0.0005, ends[1] > 0.0005));
  };
  const lathe = (profile, center, around) => {
    need('lathe');
    const p = list(profile, 'The profile of lathe', 2, 400).map((v, i) => { const q = list(v, `Point ${i + 1} of the profile of lathe`, 2, 2); const r = coord(q[0], `r of point ${i + 1} of lathe`); if (r < 0) stop(`r of point ${i + 1} of lathe is 0 or more (got ${r})`); return [r, coord(q[1], `y of point ${i + 1} of lathe`)]; });
    const c = center === undefined || center === null ? [0, 0, 0] : point(center, 'the center of lathe');
    const n = whole(around, 'the third value of lathe (points around)', 3, 128, 20);
    room('lathe', (p.length - 1) * n * 2);
    put('lathe', ...rings(p.map(([r, y]) => { const ring = []; for (let j = 0; j < n; j += 1) { const t = j / n * 2 * Math.PI; ring.push(c[0] + r * Math.cos(t), c[1] + y, c[2] - r * Math.sin(t)); } return ring; }), n, false, false));
  };
  const extrude = (outline, depth, center) => {
    need('extrude');
    let p = list(outline, 'The outline of extrude', 3, 300).map((v, i) => { const q = list(v, `Point ${i + 1} of the outline of extrude`, 2, 2); return [coord(q[0], `x of point ${i + 1} of extrude`), coord(q[1], `y of point ${i + 1} of extrude`)]; });
    const d = above(depth, 'the depth of extrude') / 2;
    const c = center === undefined || center === null ? [0, 0, 0] : point(center, 'the center of extrude');
    p = p.filter((v, i) => { const w = p[(i + 1) % p.length]; return Math.abs(v[0] - w[0]) + Math.abs(v[1] - w[1]) > 1e-6; });
    if (p.reduce((s, v, i) => { const w = p[(i + 1) % p.length]; return s + v[0] * w[1] - w[0] * v[1]; }, 0) < 0) p.reverse();
    const face = p.length < 3 ? null : triangulate(p);
    if (!face) stop('The outline of extrude crosses itself or has no area. List the corners in order around the shape');
    const n = p.length;
    const pos = [];
    for (const z of [d, -d]) for (const [x, y] of p) pos.push(c[0] + x, c[1] + y, c[2] + z);
    const idx = [...face];
    for (let i = 0; i < face.length; i += 3) idx.push(face[i] + n, face[i + 2] + n, face[i + 1] + n);
    for (let j = 0; j < n; j += 1) { const k = (j + 1) % n; idx.push(j, j + n, k + n, j, k + n, k); }
    put('extrude', pos, idx);
  };
  const grid = (f, nu, nv) => {
    need('grid');
    if (typeof f !== 'function') stop(`The first value of grid is a function (u, v) => [x, y, z] (got ${show(f)})`);
    const a = whole(nu, 'the second value of grid (steps of u)', 1, 1000, 16);
    const b = whole(nv, 'the third value of grid (steps of v)', 1, 1000, 16);
    room('grid', a * b * 2);
    const pos = [];
    const idx = [];
    for (let i = 0; i <= a; i += 1) for (let j = 0; j <= b; j += 1) pos.push(...point(ask('grid', f, i / a, j / b), `the point of grid at u ${TD.rnd(i / a, 3)}, v ${TD.rnd(j / b, 3)}`));
    for (let i = 0; i < a; i += 1) for (let j = 0; j < b; j += 1) { const k = i * (b + 1) + j; const m = k + b + 1; idx.push(k, m, m + 1, k, m + 1, k + 1); }
    put('grid', pos, idx);
  };
  const tri = (a, b, c) => { need('tri'); const p = [a, b, c].map((v, i) => point(v, `corner ${i + 1} of tri`)); room('tri', 1); put('tri', p.flat(), [0, 1, 2]); };

  try {
    body(...[joint, part, box, ball, tube, lathe, extrude, grid, tri].map(freeze));
  } catch (e) {
    if (failed) throw new ShapeError(failed);
    const message = textOf(e, 'message');
    if (/out of memory/.test(message)) throw new ShapeError('The shape code ran out of memory. Make fewer or smaller lists');
    const name = textOf(e, 'name');
    throw at(lineOf(textOf(e, 'stack'), lines), message ? `${name && name !== 'Error' ? `${name.slice(0, 40)}: ` : ''}${message.slice(0, 300)}` : 'it threw something that is not an error');
  }
  if (failed) throw new ShapeError(failed);

  // --- 마무리 ---
  if (!parts.length) throw new ShapeError('The shape code made nothing. Start a part with part("body", "#8d969e") and add box, ball, tube, lathe, extrude, grid or tri');
  const empty = parts.filter((p) => !p.idx.length);
  if (empty.length) throw new ShapeError(`Part ${empty.map((p) => show(p.name)).join(', ')} has no shape. Add one after part(...) or take the part out`);
  const kids = joints.map(() => []);
  joints.forEach((j, i) => { if (j.parent >= 0) kids[j.parent].push(i); });
  const bones = joints.filter((j) => j.parent >= 0).map((j) => TD.len(TD.sub(j.at, joints[j.parent].at)));
  const soft = Math.max(0.002, bones.length ? bones.reduce((a, b) => a + b, 0) / bones.length * 0.02 : 0.02);
  const mesh = [];
  const light = [];
  for (const p of parts) {
    // 관절이 있는 모양에서 관절을 적지 않은 부분은 첫 관절(뿌리)을 따른다
    const on = p.on.length || !joints.length ? p.on : [0];
    mesh.push(TD.packPart(p.pos, p.idx, on.length > 1 ? weigh(p.pos, on, joints, kids, soft) : null));
    light.push({ name: p.name, color: p.color, joints: on.map((j) => joints[j].name), triangles: p.idx.length / 3, box: TD.pointsBox(p.pos).map((v) => v / 1000) });
  }
  const bytes = mesh.reduce((s, m) => s + m.v.length + m.i.length + (m.w?.length ?? 0), 0);
  if (bytes > L.bytes) throw new ShapeError(`The points of the shape take ${bytes} characters. One shape can take ${L.bytes}. Use fewer segments`);
  return { joints: joints.map((j) => [j.name, j.parent < 0 ? null : joints[j.parent].name, j.at]), parts: light, mesh, digest: TD.meshDigest(mesh) };
}
