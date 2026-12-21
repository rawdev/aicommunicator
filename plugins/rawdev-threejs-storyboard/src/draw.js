// 3D 스토리보드의 계산(docs/ko/history/draft_plugin_3d.md 4.2절). 화면과 논리가 같은 이 글을 쓴다. 순수 함수만 두고 시각, 난수, 바뀌는 전역 상태를 쓰지 않는다.
// 장면은 record 의 내용을 종류마다 모은 body(model.ts 의 sceneBody, 화면이 받는 JSON) 하나이고, TD.index(body) 로 찾기 쉽게 만든 뒤 나머지 함수에 준다.
// 약속: 오른손, y 위, x 오른쪽, z 앞(기본 카메라 쪽). 길이 m, 시간 초, 각도 도. 각도 [x, y, z] 는 Rx * Ry * Rz 이고(Three.js 의 'XYZ') 사원수는 [x, y, z, w] 다.
// 행렬은 3x4 를 줄 차례로 적은 12개다([m00, m01, m02, tx, m10, ...]).
// draw:begin
const TD = (() => {
  const RAD = Math.PI / 180;
  const { sin, cos, tan, atan2, asin, acos, abs, min, max, sqrt, hypot, round, floor, ceil, PI } = Math;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const rnd = (v, n) => { const k = 10 ** n; const r = round(v * k) / k; return r === 0 ? 0 : r; };
  const rnd3 = (v, n) => [rnd(v[0], n), rnd(v[1], n), rnd(v[2], n)];

  // --- 벡터 ---
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mulS = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => hypot(a[0], a[1], a[2]);
  const unit = (a) => { const l = len(a); return l > 1e-12 ? mulS(a, 1 / l) : [0, 0, 0]; };
  const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  /** v 와 직각인 방향 하나. 같은 v 면 늘 같다. */
  const perp = (v) => unit(cross(v, abs(v[1]) < 0.9 * len(v) ? [0, 1, 0] : [1, 0, 0]));

  // --- 사원수와 각도 ---
  const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const qMul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const qInv = (q) => [-q[0], -q[1], -q[2], q[3]];
  const qUnit = (q) => { const l = hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
  const qAxis = (axis, deg) => { const h = deg * RAD / 2; const s = sin(h); const u = unit(axis); return [u[0] * s, u[1] * s, u[2] * s, cos(h)]; };
  const qRot = (q, v) => { const u = [q[0], q[1], q[2]]; const t = mulS(cross(u, v), 2); return add(add(v, mulS(t, q[3])), cross(u, t)); };
  /** 각도 [x, y, z] 에서 사원수. */
  const qFrom = (a) => qMul(qMul(qAxis(AXES[0], a[0]), qAxis(AXES[1], a[1])), qAxis(AXES[2], a[2]));
  /** 사원수의 3x3(줄 차례 9개). */
  const qMat = (q) => {
    const [x, y, z, w] = q;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
  };
  /** 직교하는 3x3(줄 차례 9개)에서 사원수. */
  const qFromMat = (m) => {
    const t = m[0] + m[4] + m[8];
    if (t > 0) { const s = sqrt(t + 1) * 2; return qUnit([(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4]); }
    if (m[0] > m[4] && m[0] > m[8]) { const s = sqrt(1 + m[0] - m[4] - m[8]) * 2; return qUnit([s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s]); }
    if (m[4] > m[8]) { const s = sqrt(1 + m[4] - m[0] - m[8]) * 2; return qUnit([(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s]); }
    const s = sqrt(1 + m[8] - m[0] - m[4]) * 2;
    return qUnit([(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s]);
  };
  /** 서로 다른 축 셋의 차례가 x, y, z 를 도는 차례(1)인지 거꾸로(-1)인지. */
  const parity = (i, j) => ((j - i + 3) % 3 === 1 ? 1 : -1);
  /**
   * 사원수를 축 셋의 차례로 나눈 각도(도). order 는 축 번호의 차례(기본 [0, 1, 2] 는 x, y, z)이고 돌려주는 값도 그 차례다. 가운데 각도는 -90~90 이다.
   * BVH 처럼 차례가 다른 파일을 쓸 때도 이것을 쓴다(예: [2, 0, 1] 은 Zrotation Xrotation Yrotation).
   */
  const qEuler = (q, order = [0, 1, 2]) => {
    const [i, j, k] = order;
    const m = qMat(q);
    const e = parity(i, j);
    const s = clamp(e * m[i * 3 + k], -1, 1);
    if (abs(s) > 0.99999999) return [atan2(e * m[k * 3 + j], m[j * 3 + j]) / RAD, s > 0 ? 90 : -90, 0];
    return [atan2(-e * m[j * 3 + k], m[k * 3 + k]) / RAD, asin(s) / RAD, atan2(-e * m[i * 3 + j], m[i * 3 + i]) / RAD];
  };
  /** 두 사원수 사이. 가까운 쪽으로 돈다. */
  const slerp = (a, b, t) => {
    let c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    const g = c < 0 ? -1 : 1;
    c = abs(c);
    if (c > 0.99999) return qUnit([a[0] + (b[0] * g - a[0]) * t, a[1] + (b[1] * g - a[1]) * t, a[2] + (b[2] * g - a[2]) * t, a[3] + (b[3] * g - a[3]) * t]);
    const o = acos(c);
    const s = sin(o);
    const x = sin((1 - t) * o) / s;
    const y = sin(t * o) / s * g;
    return [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y, a[3] * x + b[3] * y];
  };
  /** 두 돌림 사이의 각도(0~180도). */
  const qAngle = (a, b) => { const d = qMul(qInv(a), b); return 2 * atan2(hypot(d[0], d[1], d[2]), abs(d[3])) / RAD; };
  /** a 방향을 b 방향으로 옮기는 가장 짧은 돌림. 둘 다 길이 1 이다. */
  const qBetween = (a, b) => { const d = dot(a, b); return d < -0.999999 ? [...perp(a), 0] : qUnit([...cross(a, b), 1 + d]); };
  /** -180 초과 180 이하로. */
  const wrap = (a) => { const r = a % 360; return r > 180 ? r - 360 : r <= -180 ? r + 360 : r; };
  /**
   * 같은 돌림을 언제나 한 가지로 적은 각도(0.01도, 5.7절 3번). 같은 돌림을 적는 두 방법 가운데 값의 합이 작은 쪽을 고른다. 그래서 [0, 120, 0] 은 그대로이고
   * [180, 60, 180] 이 [0, 120, 0] 이 된다.
   */
  const angles = (a) => {
    const n = (v) => { const r = rnd(wrap(v), 2); return r === -180 ? 180 : r; };
    const [x, y, z] = [n(a[0]), n(a[1]), n(a[2])];
    if (abs(y) === 90) return [n(y > 0 ? x + z : x - z), y, 0];
    const b = [n(x + 180), n(180 - y), n(z + 180)];
    const d = abs(b[0]) + abs(b[1]) + abs(b[2]) - abs(x) - abs(y) - abs(z);
    return d < -1e-9 || (abs(d) <= 1e-9 && abs(y) > 90) ? b : [x, y, z];
  };
  const anglesOf = (q) => angles(qEuler(q));

  // --- 행렬 ---
  const mMul = (a, b) => [
    a[0] * b[0] + a[1] * b[4] + a[2] * b[8], a[0] * b[1] + a[1] * b[5] + a[2] * b[9], a[0] * b[2] + a[1] * b[6] + a[2] * b[10], a[0] * b[3] + a[1] * b[7] + a[2] * b[11] + a[3],
    a[4] * b[0] + a[5] * b[4] + a[6] * b[8], a[4] * b[1] + a[5] * b[5] + a[6] * b[9], a[4] * b[2] + a[5] * b[6] + a[6] * b[10], a[4] * b[3] + a[5] * b[7] + a[6] * b[11] + a[7],
    a[8] * b[0] + a[9] * b[4] + a[10] * b[8], a[8] * b[1] + a[9] * b[5] + a[10] * b[9], a[8] * b[2] + a[9] * b[6] + a[10] * b[10], a[8] * b[3] + a[9] * b[7] + a[10] * b[11] + a[11],
  ];
  /** 크기, 돌림, 옮기기의 차례로 하는 행렬. */
  const mFrom = (p, q, s = [1, 1, 1]) => {
    const m = qMat(q);
    return [m[0] * s[0], m[1] * s[1], m[2] * s[2], p[0], m[3] * s[0], m[4] * s[1], m[5] * s[2], p[1], m[6] * s[0], m[7] * s[1], m[8] * s[2], p[2]];
  };
  const mMove = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
  const mPoint = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
  /** 거꾸로 하는 행렬. 납작해진 것이면 null. */
  const mInv = (m) => {
    const [a, b, c, , d, e, f, , g, h, i] = m;
    const A = e * i - f * h; const B = f * g - d * i; const C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (abs(det) < 1e-18) return null;
    const r = [A / det, (c * h - b * i) / det, (b * f - c * e) / det, 0, B / det, (a * i - c * g) / det, (c * d - a * f) / det, 0, C / det, (b * g - a * h) / det, (a * e - b * d) / det, 0];
    r[3] = -(r[0] * m[3] + r[1] * m[7] + r[2] * m[11]); r[7] = -(r[4] * m[3] + r[5] * m[7] + r[6] * m[11]); r[11] = -(r[8] * m[3] + r[9] * m[7] + r[10] * m[11]);
    return r;
  };
  const mPos = (m) => [m[3], m[7], m[11]];
  /** 행렬을 위치, 돌림(사원수), 크기로 나눈다. 비스듬히 늘어난 것은 가까운 값이 된다. */
  const mSplit = (m) => {
    const c = (i) => [m[i], m[4 + i], m[8 + i]];
    const x = unit(c(0));
    const y = unit(sub(c(1), mulS(x, dot(c(1), x))));
    const z = cross(x, y);
    return { position: mPos(m), q: qFromMat([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]), scale: [len(c(0)), len(c(1)), dot(c(2), z) < 0 ? -len(c(2)) : len(c(2))] };
  };

  // --- 관절의 이름과 돌리는 말(5.3절) ---
  // 말마다 [축, 부호] 이고 차례는 bend, side, twist 다. 돌림 = R(bend) * R(side) * R(twist) 이므로 bend 와 side 가 뼈의 방향을 정하고 twist 는 그 뼈를
  // 중심으로 돈다. 왼쪽의 값이고 오른쪽은 거울에 비춘 것이다. 몸통과 머리는 side 가 왼쪽으로 기울기, twist 가 왼쪽으로 돌기다.
  const TRUNK = [[0, 1], [2, -1], [1, 1]];
  const ARM = [[0, -1], [2, 1], [1, 1]];
  const WORDS = {
    hips: TRUNK, spine: TRUNK, chest: TRUNK, neck: TRUNK, head: TRUNK,
    shoulder: [[1, -1], [2, 1], [0, 1]], upperArm: ARM, lowerArm: ARM, hand: [[2, -1], [0, -1], [1, 1]],
    upperLeg: ARM, lowerLeg: [[0, 1], [2, 1], [1, 1]], foot: [[0, 1], [1, 1], [2, 1]], toes: [[0, 1], [1, 1], [2, 1]],
  };
  const SIDED = ['shoulder', 'upperArm', 'lowerArm', 'hand', 'upperLeg', 'lowerLeg', 'foot', 'toes'];
  // 사람 몸의 흔한 범위(도): bend, side, twist 의 가장 작은 값과 큰 값. 넘어도 막지 않고 알린다
  const RANGE = {
    spine: [-25, 45, -25, 25, -30, 30], chest: [-25, 35, -25, 25, -35, 35], neck: [-45, 45, -35, 35, -50, 50], head: [-45, 45, -30, 30, -50, 50],
    shoulder: [-20, 30, -15, 40, -15, 15], upperArm: [-60, 180, -45, 180, -90, 90], lowerArm: [0, 150, 0, 0, -90, 90], hand: [-75, 85, -35, 25, -15, 15],
    upperLeg: [-30, 130, -30, 60, -50, 50], lowerLeg: [0, 155, 0, 0, -20, 40], foot: [-30, 55, -30, 30, -30, 30], toes: [-65, 45, 0, 0, 0, 0],
  };
  /** 표준 관절 이름이면 { base, right }, 아니면 null. */
  const standardOf = (key) => {
    const m = /^(left|right)([A-Z]\w*)$/.exec(key);
    const base = m ? m[2][0].toLowerCase() + m[2].slice(1) : key;
    return Object.hasOwn(WORDS, base) && SIDED.includes(base) === (m !== null) ? { base, right: m !== null && m[1] === 'right' } : null;
  };
  /** 거울에 비추면 x 를 중심으로 도는 것은 그대로이고 y 와 z 를 중심으로 도는 것은 반대다. */
  const wordAxes = (key) => { const s = standardOf(key); return s && WORDS[s.base].map(([axis, sign]) => [axis, s.right && axis !== 0 ? -sign : sign]); };
  /** 돌리는 말 셋(도)에서 각도 [x, y, z]. 표준 이름이 아니면 null. */
  const fromWords = (key, w) => {
    const ax = wordAxes(key);
    if (!ax) return null;
    const v = [w.bend ?? 0, w.side ?? 0, w.twist ?? 0];
    // 말 하나만 쓴 것은 축 하나의 돌림이라 계산하지 않고 그대로 적는다
    const used = [0, 1, 2].filter((i) => v[i] !== 0);
    if (used.length < 2) { const a = [0, 0, 0]; for (const i of used) a[ax[i][0]] = v[i] * ax[i][1]; return angles(a); }
    let q = [0, 0, 0, 1];
    for (let i = 0; i < 3; i += 1) q = qMul(q, qAxis(AXES[ax[i][0]], v[i] * ax[i][1]));
    return anglesOf(q);
  };
  /** 각도 [x, y, z] 를 돌리는 말로. 같은 돌림을 적는 두 방법 가운데 사람 몸의 범위 안의 것, 둘 다 같으면 값이 작은 것이다. 표준 이름이 아니면 null. */
  const toWords = (key, a) => {
    const ax = wordAxes(key);
    if (!ax) return null;
    const r = RANGE[standardOf(key).base];
    const signed = (v) => v.map((x, i) => rnd(wrap(x * ax[i][1]), 1));
    const over = (v) => (r ? v.reduce((s, x, i) => s + max(0, r[i * 2] - x, x - r[i * 2 + 1]), 0) : 0);
    const size = (v) => abs(v[0]) + abs(v[1]) + abs(v[2]);
    const e = qEuler(qFrom(a), [ax[0][0], ax[1][0], ax[2][0]]);
    let list = [signed(e), signed([e[0] + 180, 180 - e[1], e[2] + 180])];
    if (abs(abs(e[1]) - 90) < 0.01) {
      // 뼈가 bend 의 축과 나란하다(팔을 옆으로 똑바로 든 것). bend 와 twist 가 같은 일을 하므로 twist 가 범위까지 맡고 나머지를 bend 가 맡는다
      const g = e[1] * parity(ax[0][0], ax[1][0]) > 0 ? 1 : -1;
      const all = wrap((e[0] + g * e[2]) * g) * ax[2][1];
      const t = r ? clamp(all, r[4], r[5]) : all;
      list = [signed([(all - t) * ax[2][1] * g, e[1], t * ax[2][1]])];
    }
    const best = list.reduce((p, v) => { const d = over(v) - over(p); return d < -0.5 || (abs(d) <= 0.5 && size(v) < size(p) - 1e-9) ? v : p; });
    return { bend: best[0], side: best[1], twist: best[2] };
  };
  /** 사람 몸의 범위를 넘은 말의 목록. slack 은 봐주는 도. */
  const outOfRange = (key, a, slack = 1) => {
    const s = standardOf(key);
    const r = s && RANGE[s.base];
    if (!r) return [];
    const w = toWords(key, a);
    return ['bend', 'side', 'twist'].flatMap((word, i) => (w[word] < r[i * 2] - slack || w[word] > r[i * 2 + 1] + slack ? [{ word, value: w[word], min: r[i * 2], max: r[i * 2 + 1] }] : []));
  };

  // --- 도형 ---
  /** 고리를 이어 만든 둥근 모양. 고리는 [중심, 축 u, 축 v] 이고 u x v 가 다음 고리 쪽이면 면이 바깥을 본다. 양 끝은 막는다. */
  const loft = (rings, n) => {
    const pos = [];
    const idx = [];
    for (const [c, u, v] of rings) for (let j = 0; j < n; j += 1) { const t = (j + 0.5) / n * 2 * PI; const a = cos(t); const b = sin(t); pos.push(c[0] + u[0] * a + v[0] * b, c[1] + u[1] * a + v[1] * b, c[2] + u[2] * a + v[2] * b); }
    for (let i = 0; i + 1 < rings.length; i += 1) for (let j = 0; j < n; j += 1) { const a = i * n + j; const b = i * n + (j + 1) % n; idx.push(a, b, b + n, a, b + n, a + n); }
    const last = (rings.length - 1) * n;
    for (let j = 1; j + 1 < n; j += 1) idx.push(0, j + 1, j, last, last + j, last + j + 1);
    return { pos, idx };
  };
  /** 볼록한 옆모습 [[z, y]...] 을 x 로 밀어낸 모양. */
  const slab = (outline, half) => {
    const n = outline.length;
    const pos = [];
    const idx = [];
    for (const x of [-half, half]) for (const [z, y] of outline) pos.push(x, y, z);
    for (let j = 0; j < n; j += 1) { const k = (j + 1) % n; idx.push(j, k, k + n, j, k + n, j + n); }
    for (let j = 1; j + 1 < n; j += 1) idx.push(0, j + 1, j, n, n + j, n + j + 1);
    return { pos, idx };
  };
  const BOX_FACES = [[0, 1, 3, 2], [5, 4, 6, 7], [4, 0, 2, 6], [1, 5, 7, 3], [2, 3, 7, 6], [4, 5, 1, 0]];
  const boxMesh = (lo, hi) => {
    const pos = [];
    for (const z of [hi[2], lo[2]]) for (const y of [lo[1], hi[1]]) for (const x of [lo[0], hi[0]]) pos.push(x, y, z);
    return { pos, idx: BOX_FACES.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]) };
  };
  const SEGMENTS = [20, 14, 9, 6, 4];
  /** 소품의 도형을 가운데가 0 인 점과 삼각형으로. 면은 바깥을 본다. */
  const shapeMesh = (p, level = 0) => {
    const n = SEGMENTS[level];
    if (p.shape === 'box') return boxMesh(mulS(p.size, -0.5), mulS(p.size, 0.5));
    if (p.shape === 'plane') { const w = p.size[0] / 2; const d = p.size[1] / 2; return { pos: [-w, 0, d, w, 0, d, w, 0, -d, -w, 0, -d], idx: [0, 1, 2, 0, 2, 3] }; }
    if (p.shape === 'sphere') {
      const rows = max(2, round(n / 2));
      return loft(Array.from({ length: rows + 1 }, (_, i) => { const t = (0.02 + 0.96 * i / rows) * PI; const r = p.radius * sin(t); return [[0, -p.radius * cos(t), 0], [r, 0, 0], [0, 0, -r]]; }), n);
    }
    if (p.shape === 'cylinder' || p.shape === 'cone') {
      const h = p.height / 2;
      const top = p.shape === 'cone' ? p.radius * 0.001 : p.radius;
      return loft([[[0, -h, 0], [p.radius, 0, 0], [0, 0, -p.radius]], [[0, h, 0], [top, 0, 0], [0, 0, -top]]], n);
    }
    return { pos: [], idx: [] };
  };
  const unionBox = (list) => {
    if (!list.length) return null;
    const o = [...list[0]];
    for (const b of list) for (let i = 0; i < 3; i += 1) { o[i] = min(o[i], b[i]); o[i + 3] = max(o[i + 3], b[i + 3]); }
    return o;
  };
  /** 소품 도형의 상자 [x0, y0, z0, x1, y1, z1](자기 공간). 묶음은 null. */
  const shapeBox = (p, model = null) => {
    const b = (x, y, z) => [-x, -y, -z, x, y, z];
    if (p.shape === 'box') return b(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2);
    if (p.shape === 'plane') return b(p.size[0] / 2, 0, p.size[1] / 2);
    if (p.shape === 'sphere') return b(p.radius, p.radius, p.radius);
    if (p.shape === 'cylinder' || p.shape === 'cone') return b(p.radius, p.height / 2, p.radius);
    return p.shape === 'model' && model ? unionBox(model.parts.map((x) => x.box)) : null;
  };
  const corners = (b) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]]);
  /** 납작한 점 목록의 상자. */
  const pointsBox = (pos) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let n = 0; n < pos.length; n += 3) for (let i = 0; i < 3; i += 1) { const v = pos[n + i]; if (v < b[i]) b[i] = v; if (v > b[i + 3]) b[i + 3] = v; }
    return b;
  };

  // --- 마네킹 ---
  // 키 1.7 의 사람. +z 를 보고 서서 팔을 몸 옆에 곧게 내리고 손바닥은 몸을 본다. 위치는 부모에서의 거리다
  const BONES = [
    ['hips', null, [0, 0.92, 0]], ['spine', 'hips', [0, 0.1, 0]], ['chest', 'spine', [0, 0.16, 0]], ['neck', 'chest', [0, 0.24, 0]], ['head', 'neck', [0, 0.09, 0.01]],
    ['Shoulder', 'chest', [0.06, 0.19, 0]], ['UpperArm', 'Shoulder', [0.125, 0, 0]], ['LowerArm', 'UpperArm', [0, -0.28, 0]], ['Hand', 'LowerArm', [0, -0.25, 0]],
    ['UpperLeg', 'hips', [0.09, -0.04, 0]], ['LowerLeg', 'UpperLeg', [0, -0.41, 0]], ['Foot', 'LowerLeg', [0, -0.39, 0]], ['Toes', 'Foot', [0, -0.055, 0.125]],
  ];
  // 부분마다 고리 [y, x 반지름, z 반지름, z 치우침?]. 관절에서 잰 값이다. 부분마다 조금 부풀어 이음매가 보인다
  const RINGS = {
    hips: [[-0.11, 0.07, 0.06], [-0.07, 0.14, 0.1], [0, 0.155, 0.112], [0.06, 0.14, 0.1], [0.095, 0.11, 0.08]],
    spine: [[-0.02, 0.1, 0.075], [0.03, 0.122, 0.088], [0.1, 0.126, 0.09], [0.17, 0.11, 0.08]],
    chest: [[-0.03, 0.11, 0.08], [0.02, 0.145, 0.1], [0.11, 0.165, 0.112], [0.18, 0.15, 0.098], [0.225, 0.09, 0.07], [0.24, 0.045, 0.045]],
    neck: [[-0.02, 0.05, 0.05], [0.04, 0.046, 0.047], [0.1, 0.045, 0.048]],
    head: [[-0.03, 0.025, 0.035, 0.015], [-0.01, 0.052, 0.067, 0.012], [0.035, 0.071, 0.086, 0.006], [0.085, 0.078, 0.096], [0.135, 0.07, 0.087], [0.17, 0.045, 0.057], [0.189, 0.012, 0.016]],
    UpperArm: [[-0.285, 0.033, 0.034], [-0.2, 0.039, 0.041], [-0.08, 0.047, 0.048], [0, 0.051, 0.051], [0.034, 0.04, 0.04], [0.05, 0.016, 0.016]],
    LowerArm: [[-0.255, 0.024, 0.027], [-0.19, 0.029, 0.031], [-0.06, 0.04, 0.042], [0.01, 0.036, 0.037], [0.035, 0.018, 0.018]],
    Hand: [[-0.178, 0.008, 0.017], [-0.14, 0.015, 0.035], [-0.09, 0.019, 0.041], [-0.025, 0.02, 0.034], [0.012, 0.016, 0.02]],
    UpperLeg: [[-0.415, 0.047, 0.052], [-0.28, 0.062, 0.068], [-0.1, 0.08, 0.087], [0.01, 0.078, 0.083], [0.05, 0.03, 0.035]],
    LowerLeg: [[-0.4, 0.031, 0.036], [-0.28, 0.036, 0.041], [-0.1, 0.052, 0.06, -0.006], [0.015, 0.047, 0.052], [0.045, 0.022, 0.026]],
  };
  const CLAVICLE = [[0.01, 0.02], [0.04, 0.045], [0.08, 0.052], [0.115, 0.047], [0.135, 0.025]];
  const FOOT = [[-0.065, -0.08], [-0.072, -0.03], [-0.03, 0.03], [0.035, 0.03], [0.1, -0.02], [0.13, -0.034], [0.13, -0.08]];
  const TOES = [[-0.004, -0.025], [-0.004, 0.021], [0.04, 0.01], [0.062, -0.008], [0.062, -0.025]];
  const NOSE = [0, 0.1, 0.094, -0.013, 0.062, 0.092, 0.013, 0.062, 0.092, 0, 0.064, 0.118];
  /** 마네킹의 비율. height 는 m, 나머지는 보통 사람에 대한 배수다. */
  const PROPORTIONS = { height: 1.7, shoulders: 1, armLength: 1, legLength: 1, build: 1 };
  const proportionsOf = (p) => ({ ...PROPORTIONS, ...(p ?? {}) });
  /** 마네킹의 관절 나무 [[key, parent, [x, y, z]]]. 위치는 캐릭터의 공간에서 쉬는 위치다. 발바닥이 y 0 이고 정수리가 height 다. */
  const mannequinJoints = (proportions) => {
    const p = proportionsOf(proportions);
    const hips = 0.12 + 0.8 * p.legLength;
    const s = p.height / (hips + 0.78);
    const at = {};
    const out = [];
    const put = (key, parent, off) => { at[key] = parent ? add(at[parent], mulS(off, s)) : mulS(off, s); out.push([key, parent, rnd3(at[key], 5)]); };
    for (const [name, parent, off] of BONES.slice(0, 5)) put(name, parent, name === 'hips' ? [0, hips, 0] : off);
    for (const side of ['left', 'right']) {
      for (const [name, parent, off] of BONES.slice(5)) {
        const long = name === 'LowerArm' || name === 'Hand' ? p.armLength : name === 'LowerLeg' || name === 'Foot' ? p.legLength : 1;
        const wide = name === 'Shoulder' || name === 'UpperArm' ? p.shoulders : 1;
        put(side + name, parent === 'chest' || parent === 'hips' ? parent : side + parent, [off[0] * wide * (side === 'right' ? -1 : 1), off[1] * long, off[2]]);
      }
    }
    return out;
  };
  const AROUND = [10, 8, 6];
  /** 마네킹의 몸(bodyParts 의 모양). 부분 이름은 관절 이름과 같고 부분마다 따르는 관절은 하나다. level 0 이 가장 곱고 2 가 거칠며 3 은 부분마다 상자 하나다. 4 는 목, 어깨, 손, 발까지 뺀 것이다(아주 작게 보일 때). */
  const mannequinParts = (proportions, level = 0) => {
    if (level > 2) return mannequinParts(proportions, 2).filter((p) => level < 4 || !/neck|Shoulder|Hand|Foot|Toes/.test(p.name)).map((p) => { const b = pointsBox(p.pos); return { ...p, ...boxMesh(b.slice(0, 3), b.slice(3)) }; });
    const p = proportionsOf(proportions);
    const joints = mannequinJoints(p);
    const at = new Map(joints.map(([key], i) => [key, i]));
    const k = p.height / (0.9 + 0.8 * p.legLength);
    const n = AROUND[level];
    const b = p.build;
    const out = [];
    const part = (key, mesh, mirror = false) => {
      const o = joints[at.get(key)][2];
      const { pos, idx } = mesh;
      for (let i = 0; i < pos.length; i += 3) { pos[i] = (mirror ? -pos[i] : pos[i]) * k + o[0]; pos[i + 1] = pos[i + 1] * k + o[1]; pos[i + 2] = pos[i + 2] * k + o[2]; }
      // 거울에 비추면 면이 안을 보므로 점의 차례를 바꾼다. 네모 하나가 세모 둘로 이어지는 차례(a, b, c, a, c, d)는 지킨다
      if (mirror) for (let i = 0; i < idx.length; i += 3) { if (idx[i + 3] === idx[i] && idx[i + 4] === idx[i + 2] && i + 5 < idx.length) { const t = idx[i + 1]; idx[i + 1] = idx[i + 5]; idx[i + 5] = t; i += 3; } else { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } }
      out.push({ name: key, color: null, joints: [at.get(key)], pos, idx, a: null, b: null, w: null });
    };
    const body = (name, wide, deep, long) => {
      const list = level < 2 ? RINGS[name] : RINGS[name].filter((_, i, all) => i === 0 || i === all.length - 1 || i % 2 === (all.length > 5 ? 1 : 0) || all.length < 5);
      return loft(list.map(([y, rx, rz, cz = 0]) => [[0, y * long, cz], [rx * wide, 0, 0], [0, 0, -rz * deep]]), n);
    };
    for (const key of ['hips', 'spine', 'chest', 'neck', 'head']) {
      const head = key === 'head';
      const mesh = body(key, head ? 1 : key === 'chest' ? b * (1 + p.shoulders) / 2 : b, head ? 1 : b, 1);
      if (head) { const o = mesh.pos.length / 3; mesh.pos.push(...NOSE); mesh.idx.push(o, o + 1, o + 3, o, o + 3, o + 2, o + 1, o + 2, o + 3); }
      part(key, mesh);
    }
    for (const side of ['left', 'right']) {
      const right = side === 'right';
      part(`${side}Shoulder`, loft(CLAVICLE.filter((_, i) => level < 2 || i % 2 === 0).map(([x, r]) => [[x * p.shoulders, 0, 0], [0, r * b, 0], [0, 0, r * b]]), n), right);
      for (const name of ['UpperArm', 'LowerArm', 'Hand']) part(side + name, body(name, b, b, p.armLength), right);
      for (const name of ['UpperLeg', 'LowerLeg']) part(side + name, body(name, b, b, p.legLength), right);
      part(`${side}Foot`, slab(FOOT, 0.04 * sqrt(b)), right);
      part(`${side}Toes`, slab(TOES, 0.037 * sqrt(b)), right);
    }
    return out;
  };
  // 마네킹 몸의 캡슐 [관절, 끝 관절이나 끝까지의 거리, 반지름]. 파고듦을 볼 때만 쓴다
  const CAPSULES = [
    ['hips', [0, 0.02, 0], 0.1], ['spine', [0, 0.12, 0], 0.085], ['chest', [0, 0.14, 0], 0.1], ['head', [0, 0.1, 0.005], 0.075],
    ['UpperArm', 'LowerArm', 0.038], ['LowerArm', 'Hand', 0.03], ['Hand', [0, -0.13, 0], 0.018], ['UpperLeg', 'LowerLeg', 0.055], ['LowerLeg', 'Foot', 0.036], ['Foot', 'Toes', 0.032],
  ];

  // --- 점과 삼각형을 글로(모양의 mesh) ---
  // 한 글자에 5비트씩 적는다(VLQ). 쓰는 글자는 모두 JSON 에서 그대로 1바이트다
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const CODE = Array.from({ length: 128 }, (_, i) => B64.indexOf(String.fromCharCode(i)));
  const packInts = (list) => {
    const out = [];
    for (let n = 0; n < list.length; n += 1) { let v = list[n]; while (v > 31) { out.push(B64[(v & 31) | 32]); v = floor(v / 32); } out.push(B64[v]); }
    return out.join('');
  };
  /** packInts 의 반대. 모르는 글자나 끝나지 않은 수가 있으면 null. 대부분 한 글자가 수 하나라 그때를 먼저 본다. */
  const unpackInts = (text) => {
    const out = [];
    let v = 0;
    let k = 1;
    for (let n = 0, end = text.length; n < end; n += 1) {
      const d = CODE[text.charCodeAt(n)];
      if (!(d >= 0)) return null;
      if (d > 31) { v += (d & 31) * k; k *= 32; if (k > 1e9) return null; } else if (k === 1) out.push(d); else { out.push(v + d * k); v = 0; k = 1; }
    }
    return k === 1 ? out : null;
  };
  /**
   * 부분 하나의 점과 삼각형을 글로. pos 는 1mm 정수, idx 는 점 번호, weights 는 점마다 [부분의 관절 목록에서 a, b, a 의 무게 %] 다.
   * 점의 차례를 삼각형이 처음 쓰는 차례로 바꾸고, 점은 앞 점과의 차이로, 번호는 지금까지 나온 점의 수와의 차이로 적는다. 그래서 이어진 면은 대부분 한 글자다.
   */
  const packPart = (pos, idx, weights, normals) => {
    const order = [];
    const to = new Map();
    const codes = [];
    for (let n = 0; n < idx.length; n += 1) {
      const k = to.get(idx[n]);
      if (k === undefined) { to.set(idx[n], order.length); order.push(idx[n]); codes.push(0); } else codes.push(order.length - k);
    }
    const v = [];
    const last = [0, 0, 0];
    for (const o of order) for (let i = 0; i < 3; i += 1) { const x = pos[o * 3 + i]; const d = x - last[i]; last[i] = x; v.push(d < 0 ? -d * 2 - 1 : d * 2); }
    const out = { v: packInts(v), i: packInts(codes) };
    if (weights) { const w = []; for (const o of order) w.push(weights[o][0], weights[o][1], weights[o][2]); out.w = packInts(w); }
    if (normals) {
      const n = [];
      for (const o of order) for (let k = 0; k < 3; k += 1) n.push(round(clamp(normals[o * 3 + k], -1, 1) * 127) + 127);
      out.n = packInts(n);
    }
    return out;
  };
  /** packPart 의 반대: { pos(m), idx, a, b, w(0~1) }. 모양이 틀리면 null. a 와 b 의 범위는 부르는 쪽이 본다. 큰 모양도 빨리 풀도록 읽은 목록을 그 안에서 바꾼다. */
  const unpackPart = (m) => {
    if (!m || typeof m.v !== 'string' || typeof m.i !== 'string') return null;
    const pos = unpackInts(m.v);
    const idx = unpackInts(m.i);
    if (!pos || !idx || pos.length % 3 || idx.length % 3) return null;
    let x = 0; let y = 0; let z = 0;
    for (let n = 0, end = pos.length; n < end; n += 3) {
      let d = pos[n]; x += d & 1 ? -(d + 1) / 2 : d / 2; pos[n] = x / 1000;
      d = pos[n + 1]; y += d & 1 ? -(d + 1) / 2 : d / 2; pos[n + 1] = y / 1000;
      d = pos[n + 2]; z += d & 1 ? -(d + 1) / 2 : d / 2; pos[n + 2] = z / 1000;
    }
    let top = 0;
    for (let n = 0, end = idx.length; n < end; n += 1) { const d = idx[n]; if (d === 0) { idx[n] = top; top += 1; } else if (d > top) return null; else idx[n] = top - d; }
    const count = pos.length / 3;
    if (top !== count) return null;
    if (m.w === undefined) {
      const normals = m.n === undefined ? null : unpackInts(m.n);
      if (m.n !== undefined && (!normals || normals.length !== pos.length || normals.some((v) => v > 254))) return null;
      return { pos, idx, a: null, b: null, w: null, ...(normals ? { normals: normals.map((v) => (v - 127) / 127) } : {}) };
    }
    const t = typeof m.w === 'string' ? unpackInts(m.w) : null;
    if (!t || t.length !== count * 3) return null;
    const a = []; const b = []; const w = [];
    for (let n = 0; n < t.length; n += 3) { a.push(t[n]); b.push(t[n + 1]); w.push(t[n + 2] / 100); }
    return { pos, idx, a, b, w };
  };
  /**
   * 부분 하나의 글을 풀지 않고 한 번 훑어 { triangles, box(m) } 를 낸다. unpackPart 가 풀 수 없는 것이나, 무게의 관절 번호가 joints 이상이거나 무게가
   * 50~100% 밖이면 null. 작업을 들일 때처럼 모양이 많은 검사에서 쓴다. 목록을 만들지 않아 푸는 것보다 빠르다.
   */
  const measurePart = (m, joints) => {
    if (!m || typeof m.v !== 'string' || typeof m.i !== 'string' || (m.w !== undefined && typeof m.w !== 'string')) return null;
    let v = 0; let k = 1; let axis = 0; let count = 0;
    let x = 0; let y = 0; let z = 0;
    let x0 = Infinity; let y0 = Infinity; let z0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let z1 = -Infinity;
    let text = m.v;
    for (let n = 0, end = text.length; n < end; n += 1) {
      const d = CODE[text.charCodeAt(n)];
      if (!(d >= 0)) return null;
      if (d > 31) { v += (d & 31) * k; k *= 32; if (k > 1e9) return null; continue; }
      if (k === 1) v = d; else { v += d * k; k = 1; }
      const s = v & 1 ? -(v + 1) / 2 : v / 2;
      v = 0;
      if (axis === 0) { x += s; if (x < x0) x0 = x; if (x > x1) x1 = x; axis = 1; } else if (axis === 1) { y += s; if (y < y0) y0 = y; if (y > y1) y1 = y; axis = 2; } else { z += s; if (z < z0) z0 = z; if (z > z1) z1 = z; axis = 0; count += 1; }
    }
    if (k !== 1 || axis !== 0) return null;
    let top = 0; let corners = 0;
    text = m.i;
    for (let n = 0, end = text.length; n < end; n += 1) {
      const d = CODE[text.charCodeAt(n)];
      if (!(d >= 0)) return null;
      if (d > 31) { v += (d & 31) * k; k *= 32; if (k > 1e9) return null; continue; }
      if (k === 1) v = d; else { v += d * k; k = 1; }
      if (v === 0) top += 1; else if (v > top) return null;
      v = 0;
      corners += 1;
    }
    if (k !== 1 || corners % 3 || top !== count) return null;
    if (m.n !== undefined) {
      const normals = typeof m.n === 'string' ? unpackInts(m.n) : null;
      if (!normals || normals.length !== count * 3 || normals.some((x) => x > 254)) return null;
    }
    if (m.w !== undefined) {
      let points = 0;
      text = m.w;
      for (let n = 0, end = text.length; n < end; n += 1) {
        const d = CODE[text.charCodeAt(n)];
        if (!(d >= 0)) return null;
        if (d > 31) { v += (d & 31) * k; k *= 32; if (k > 1e9) return null; continue; }
        if (k === 1) v = d; else { v += d * k; k = 1; }
        if (axis === 2) { if (v < 50 || v > 100) return null; axis = 0; points += 1; } else { if (v >= joints) return null; axis += 1; }
        v = 0;
      }
      if (k !== 1 || axis !== 0 || points !== count) return null;
    }
    return { triangles: corners / 3, box: [x0 / 1000, y0 / 1000, z0 / 1000, x1 / 1000, y1 / 1000, z1 / 1000] };
  };
  /** mesh 의 지문(16자리). 화면이 점을 다시 받아야 하는지 볼 때 쓴다. 속임을 막는 것이 아니다. */
  const meshDigest = (mesh) => {
    const text = mesh.map((m) => `${m.v} ${m.i} ${m.w ?? ''}${m.n === undefined ? '' : ' ' + m.n}`).join('|');
    let a = 0x811c9dc5; let b = 0x1234567;
    for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ (c + i), 0x5bd1e995); b ^= b >>> 15; }
    return [a, b].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  };
  /** 모양 파일의 형식(docs/ko/history/draft_3d_shape_files.md 3.2절). 논리가 plan 에서 파일을 만들고, 화면과 HTML 의 보기와 AI 의 그림이 읽는다. */
  const MESH_FORMAT = 'rawdev.threejs-storyboard/mesh-1';
  /** 모양 파일의 글. 부분의 차례와 이름은 record 의 parts 와 같고, v, i, w 는 mesh 의 글 그대로다. */
  const meshFile = (mesh, parts, digest) => JSON.stringify({ format: MESH_FORMAT, digest, parts: mesh.map((m, n) => ({ name: parts[n].name, ...m })) });
  /**
   * 모양 파일(글, 또는 HTML 에 넣어 이미 풀린 값)에서 그 모양의 mesh 를 꺼낸다. 형식, 파일에 적힌 지문, 부분의 수와 이름이 record(model)와 맞아야 한다.
   * whole 이면 점의 지문도 다시 잰다(화면과 HTML 의 보기. 받은 작업의 파일은 검사를 거치지 않고 들어온다, 5.2절 4번). 맞지 않으면 null 이고 그리는 쪽이 상자로 그린다.
   * 점의 글 자체가 틀린 부분은 modelParts 가 빈 것으로 그린다.
   */
  const fileMesh = (file, model, whole = false) => {
    let f = file;
    if (typeof f === 'string') { try { f = JSON.parse(f); } catch { return null; } }
    if (!f || typeof f !== 'object' || f.format !== MESH_FORMAT || f.digest !== model.digest || !Array.isArray(f.parts) || f.parts.length !== model.parts.length) return null;
    const mesh = [];
    for (let n = 0; n < f.parts.length; n += 1) {
      const p = f.parts[n];
      if (!p || typeof p !== 'object' || p.name !== model.parts[n].name || typeof p.v !== 'string' || typeof p.i !== 'string' || (p.w !== undefined && typeof p.w !== 'string')) return null;
      if (p.n !== undefined && typeof p.n !== 'string') return null;
      mesh.push({ v: p.v, i: p.i, ...(p.w === undefined ? {} : { w: p.w }), ...(p.n === undefined ? {} : { n: p.n }) });
    }
    return whole && meshDigest(mesh) !== model.digest ? null : mesh;
  };

  // --- 장면 ---
  const DEFAULT_CAMERA = { target: [0, 1, 0], yaw: 30, pitch: 12, distance: 5, fov: 40, projection: 'perspective' };
  const DEFAULT_LIGHT = { yaw: 40, pitch: 55, ambient: 0.5 };
  const DEFAULT_SCENE = { background: '#e9ecee', floor: true, active: null };
  /**
   * body 를 찾기 쉽게 만든 것. meshes 는 모양 id 마다의 mesh(부분마다 { v, i, w? })다. 화면은 mesh 를 따로 받아 여기에 넣는다. mesh 가 없는 모양(파일에 둔 모양을
   * 점 없이 부른 논리)은 부분마다 상자로 그리고, 손과 소품의 가까운 점도 부분의 상자로 본다.
   * 만든 관절 나무와 푼 점을 안에(memo) 적어 두므로 같은 body 에는 한 번만 만든다.
   */
  const index = (body, meshes = {}) => {
    const by = (list) => new Map((list ?? []).map((x) => [x.id, x]));
    return {
      meshes,
      characters: by(body.characters), poses: by(body.poses), clips: by(body.clips), props: by(body.props), models: by(body.models), shots: by(body.shots),
      camera: body.camera ?? DEFAULT_CAMERA, light: body.light ?? DEFAULT_LIGHT, scene: body.scene ?? DEFAULT_SCENE, memo: new Map(),
    };
  };
  const memo = (ix, key, make) => { let v = ix.memo.get(key); if (v === undefined) { v = make(); ix.memo.set(key, v); } return v; };
  /**
   * 캐릭터의 관절 나무 [{ key, parent(번호, 뿌리는 -1), at(캐릭터 공간에서 쉬는 위치), offset(부모에서의 거리) }]. 부모가 늘 먼저 온다.
   * 쉬는 자세의 돌림은 모두 0 이다. 파일로 내보낼 때(GLB, BVH)도 이것을 쓴다.
   */
  const jointTree = (ix, characterId) => memo(ix, `joints:${characterId}`, () => {
    const c = ix.characters.get(characterId);
    const list = c.source === 'mannequin' ? mannequinJoints(c.proportions) : (ix.models.get(c.source.model)?.joints ?? []);
    const at = new Map(list.map(([key], i) => [key, i]));
    return list.map(([key, parent, pos]) => { const p = parent === null ? -1 : at.get(parent); return { key, parent: p, at: pos, offset: p < 0 ? pos : sub(pos, list[p][2]) }; });
  });
  /** 관절 이름에서 jointTree 의 번호로(Map). */
  const jointIndex = (ix, characterId) => memo(ix, `index:${characterId}`, () => new Map(jointTree(ix, characterId).map((j, i) => [j.key, i])));
  const modelParts = (ix, modelId) => memo(ix, `mesh:${modelId}`, () => {
    const m = ix.models.get(modelId);
    const mesh = ix.meshes[modelId];
    if (!m || !mesh) return [];
    const at = new Map(m.joints.map(([key], i) => [key, i]));
    return m.parts.map((p, i) => {
      const joints = p.joints.map((k) => at.get(k));
      // 들인 작업이 크면 점을 하나하나 보지 않고 받는다(model.ts 의 recordProblem). 그래서 풀 수 없거나 없는 관절을 따르는 부분은 여기서 빈 것으로 그린다
      const lost = (list) => list !== null && list.some((x) => joints[x] === undefined);
      const got = unpackPart(mesh[i]);
      const u = got && !lost(got.a) && !lost(got.b) ? got : { pos: [], idx: [], a: null, b: null, w: null };
      return { name: p.name, color: p.color, joints, pos: u.pos, idx: u.idx, a: u.a ? u.a.map((x) => joints[x]) : null, b: u.b ? u.b.map((x) => joints[x]) : null, w: u.w, normals: u.normals, surface: p.surface };
    });
  });
  // 코드로 만든 모양을 덜 곱게: 1 부터 4 는 모양의 가장 긴 쪽을 이만큼의 칸으로 나누어 한 칸의 점을 하나로 모으고, 5 는 부분마다 상자 하나다
  const THIN = [0, 44, 30, 20, 13];
  const BOXES = THIN.length;
  const thinParts = (ix, modelId, level) => {
    // 상자는 점을 풀지 않고 만든다
    if (level >= BOXES) {
      return memo(ix, `thin:${modelId}:${level}`, () => {
        const m = ix.models.get(modelId);
        const at = new Map((m?.joints ?? []).map(([key], i) => [key, i]));
        return (m?.parts ?? []).map((p) => ({ name: p.name, color: p.color, joints: p.joints.map((k) => at.get(k)), ...boxMesh(p.box.slice(0, 3), p.box.slice(3)), a: null, b: null, w: null }));
      });
    }
    const parts = modelParts(ix, modelId);
    if (level === 0 || !parts.length) return parts;
    return memo(ix, `thin:${modelId}:${level}`, () => {
      const model = ix.models.get(modelId);
      const areas = memo(ix, `areas:${modelId}`, () => parts.map((p) => areaOf(p.pos, p.idx)));
      const all = unionBox(model.parts.map((p) => p.box));
      const cell = max(all[3] - all[0], all[4] - all[1], all[5] - all[2], 0.001) / THIN[level];
      return parts.map((p, i) => {
        // 얇은 부분(발톱, 난간)이 모여 사라지면 그 부분만 칸을 반으로 줄여 다시 한다. 그래도 사라지면 원래대로 둔다
        for (let c = cell; c > cell / 9; c /= 2) { const x = gather(p, all, c, areas[i]); if (x) return x; }
        return p;
      });
    });
  };
  /** 부분 하나의 점을 크기 cell 의 칸마다 하나로(가운데 값) 모은다. 겉넓이가 원래의 넓이(area)보다 많이 줄면(가는 기둥이 선이 되는 때) null. */
  const gather = (p, all, cell, area) => {
    const to = [];
    const seen = new Map();
    const keep = [];
    const sum = [];
    for (let n = 0; n < p.pos.length; n += 3) {
      const key = round((p.pos[n] - all[0]) / cell) + 1024 * round((p.pos[n + 1] - all[1]) / cell) + 1048576 * round((p.pos[n + 2] - all[2]) / cell);
      let o = seen.get(key);
      if (o === undefined) { o = keep.length; seen.set(key, o); keep.push(n / 3); sum.push(0, 0, 0, 0); }
      sum[o * 4] += p.pos[n]; sum[o * 4 + 1] += p.pos[n + 1]; sum[o * 4 + 2] += p.pos[n + 2]; sum[o * 4 + 3] += 1;
      to.push(o);
    }
    const idx = [];
    for (let n = 0; n < p.idx.length; n += 3) { const a = to[p.idx[n]]; const b = to[p.idx[n + 1]]; const c = to[p.idx[n + 2]]; if (a !== b && b !== c && a !== c) idx.push(a, b, c); }
    const pos = keep.flatMap((_, o) => [sum[o * 4] / sum[o * 4 + 3], sum[o * 4 + 1] / sum[o * 4 + 3], sum[o * 4 + 2] / sum[o * 4 + 3]]);
    if (idx.length < min(36, p.idx.length) || areaOf(pos, idx) < area * 0.72) return null;
    const pick = (list) => (list ? keep.map((n) => list[n]) : null);
    return { ...p, pos, idx, a: pick(p.a), b: pick(p.b), w: pick(p.w) };
  };
  const areaOf = (pos, idx) => {
    let sum = 0;
    for (let n = 0; n < idx.length; n += 3) {
      const i = idx[n] * 3; const j = idx[n + 1] * 3; const k = idx[n + 2] * 3;
      const bx = pos[j] - pos[i]; const by = pos[j + 1] - pos[i + 1]; const bz = pos[j + 2] - pos[i + 2];
      const cx = pos[k] - pos[i]; const cy = pos[k + 1] - pos[i + 1]; const cz = pos[k + 2] - pos[i + 2];
      const x = by * cz - bz * cy; const y = bz * cx - bx * cz; const z = bx * cy - by * cx;
      sum += sqrt(x * x + y * y + z * z);
    }
    return sum;
  };
  /**
   * 캐릭터나 소품의 몸: 부분마다 { name, color(null 이면 record 의 색), joints(관절 번호), pos(m, 쉬는 위치), idx(삼각형의 점 번호), a, b, w }. 점 n 은 관절
   * a[n] 을 w[n] 만큼, b[n] 을 나머지만큼 따른다. a 가 null 이면 부분 전체가 joints[0] 하나를 따른다(관절이 없으면 물체의 변환만 따른다). level 0 이 가장 곱다.
   */
  const bodyParts = (ix, id, level = 0) => memo(ix, `parts:${id}:${level}`, () => {
    const c = ix.characters.get(id);
    if (c) return c.source === 'mannequin' ? mannequinParts(c.proportions, min(4, level)) : thinParts(ix, c.source.model, level);
    const p = ix.props.get(id);
    if (!p || p.shape === 'group') return [];
    if (p.shape === 'model') return thinParts(ix, p.model, level);
    const m = shapeMesh(p, min(4, level));
    return [{ name: null, color: null, joints: [], pos: m.pos, idx: m.idx, a: null, b: null, w: null }];
  });
  const modelOf = (ix, id) => { const c = ix.characters.get(id); const p = ix.props.get(id); const m = c ? c.source.model : p?.shape === 'model' ? p.model : undefined; return m === undefined ? null : ix.models.get(m) ?? null; };
  const trianglesIn = (ix, id) => { const m = modelOf(ix, id); return m ? m.parts.reduce((s, x) => s + x.triangles, 0) : bodyParts(ix, id, 0).reduce((s, x) => s + x.idx.length / 3, 0); };

  // --- 키 사이 값(5.7절) ---
  const EASES = ['linear', 'ease', 'step'];
  const easeAt = (ease, f) => (ease === 'step' ? 0 : ease === 'ease' ? f * f * (3 - 2 * f) : f);
  /** t 의 앞 키, 뒤 키, 그 사이의 비율 [i, j, f]. 이음은 앞 키의 것이다. 첫 키 앞은 첫 키, 마지막 키 뒤는 마지막 키다. */
  const spanAt = (count, t, timeOf, easeOf) => {
    let i = 0;
    while (i + 1 < count && timeOf(i + 1) <= t) i += 1;
    if (i + 1 >= count || t <= timeOf(i)) return [i, i, 0];
    return [i, i + 1, easeAt(easeOf(i), (t - timeOf(i)) / (timeOf(i + 1) - timeOf(i)))];
  };
  /** 트랙의 어느 순간의 값. 돌림은 사원수, 위치는 [x, y, z] 다. */
  const trackAt = (track, t) => {
    const ks = track.keys;
    const [i, j, f] = spanAt(ks.length, t, (n) => ks[n][0], (n) => ks[n][4]);
    const a = ks[i].slice(1, 4);
    if (f === 0) return track.channel === 'rotation' ? qFrom(a) : a;
    const b = ks[j].slice(1, 4);
    return track.channel === 'rotation' ? slerp(qFrom(a), qFrom(b), f) : mix3(a, b, f);
  };
  /**
   * 어느 순간의 값. when 은 { shot, t }, { clip, t }, { pose }, null(쉬는 자세) 가운데 하나다. 돌려주는 것: characters 는 id 마다
   * { joints: Map(관절 이름에서 사원수로), root: 뿌리 관절이 쉬는 위치에서 옮긴 거리 }, props 는 id 마다 { position, q }(클립이 바꾸지 않으면 null). 적히지 않은 것은 쉬는 자세다.
   */
  const poseAt = (ix, when) => {
    const pose = { characters: new Map(), props: new Map() };
    const charOf = (id) => { let c = pose.characters.get(id); if (!c) { c = { joints: new Map(), root: [0, 0, 0] }; pose.characters.set(id, c); } return c; };
    const propOf = (id) => { let c = pose.props.get(id); if (!c) { c = { position: null, q: null }; pose.props.set(id, c); } return c; };
    const addPose = (id) => { const p = ix.poses.get(id); if (!p) return; const c = charOf(p.character); for (const k of Object.keys(p.joints)) c.joints.set(k, qFrom(p.joints[k])); c.root = p.root; };
    const addClip = (id, t) => {
      const clip = ix.clips.get(id);
      if (!clip) return;
      for (const tr of clip.tracks) {
        if (!tr.keys.length) continue;
        const v = trackAt(tr, min(clip.length, t));
        if (tr.target.prop !== undefined) {
          const prop = propOf(tr.target.prop);
          if (tr.channel === 'rotation') prop.q = v;
          else if (tr.channel === 'scale') prop.scale = v;
          else if (tr.channel === 'opacity') prop.opacity = v[0];
          else prop.position = v;
        } else if (tr.channel === 'rotation') charOf(tr.target.character).joints.set(tr.target.joint, v); else charOf(tr.target.character).root = v;
      }
    };
    if (!when) return pose;
    if (when.shot !== undefined) for (const p of ix.shots.get(when.shot)?.play ?? []) { if (p.pose !== undefined) addPose(p.pose); else addClip(p.clip, (p.from ?? 0) + (when.t ?? 0)); } else if (when.clip !== undefined) addClip(when.clip, when.t ?? 0); else if (when.pose !== undefined) addPose(when.pose);
    return pose;
  };
  /** 캐릭터 하나의 어느 순간: rotations 는 jointTree 의 차례로 관절마다 부모에서 잰 돌림(사원수), root 는 뿌리 관절의 위치(캐릭터 공간). 파일로 내보낼 때 시간마다 부른다. */
  const jointsAt = (ix, when, characterId) => {
    const p = poseAt(ix, when).characters.get(characterId);
    const tree = jointTree(ix, characterId);
    return { rotations: tree.map((j) => p?.joints.get(j.key) ?? [0, 0, 0, 1]), root: add(tree[0].offset, p?.root ?? [0, 0, 0]) };
  };
  const localProp = (ix, id, pose) => {
    const p = ix.props.get(id);
    const v = pose.props.get(id);
    return { parent: p.parent, attach: p.attach, position: v?.position ?? p.position, q: v?.q ?? qFrom(p.rotation), scale: v?.scale ?? p.scale };
  };
  /** 소품 하나의 어느 순간의 로컬 변환 { parent, attach, position, q, scale }. 부모 소품이나 붙은 관절에서 잰 값이다. 파일로 내보낼 때 시간마다 부른다. */
  const propAt = (ix, when, id) => localProp(ix, id, poseAt(ix, when));

  // --- 실제 공간 ---
  /** 캐릭터의 실제 변환(base)과 관절마다의 실제 행렬(W), 쉬는 위치의 점을 옮기는 행렬(S). */
  const characterWorld = (ix, id, pose) => {
    const c = ix.characters.get(id);
    const p = pose.characters.get(id);
    const k = c.scale;
    const base = mFrom(c.position, qFrom(c.rotation), [k, k, k]);
    const W = [];
    const S = [];
    for (const j of jointTree(ix, id)) {
      const at = j.parent < 0 && p ? add(j.offset, p.root) : j.offset;
      const q = p?.joints.get(j.key);
      const m = mMul(j.parent < 0 ? base : W[j.parent], q ? mFrom(at, q) : mMove(at[0], at[1], at[2]));
      W.push(m);
      S.push(mMul(m, mMove(-j.at[0], -j.at[1], -j.at[2])));
    }
    return { base, W, S };
  };
  /**
   * 어느 순간의 장면 전체: characters 는 id 마다 characterWorld, props 는 id 마다 행렬, hidden 은 보이지 않는 id 들(감춘 묶음의 아래와 감춘 캐릭터에 붙은 소품까지),
   * camera 는 그 순간의 카메라다(컷이면 컷의 것, 아니면 장면의 기본 시점). 그 순간에 움직이지 않는 것은 쉬는 때의 행렬을 그대로 쓴다(컷이 많아도 빠르게).
   */
  const worldAt = (ix, when) => {
    const pose = poseAt(ix, when);
    const rest = when ? restOf(ix) : null;
    const shot = when?.shot !== undefined ? ix.shots.get(when.shot) : undefined;
    const hidden = new Set(shot?.hide ?? []);
    const characters = new Map();
    for (const c of ix.characters.values()) { characters.set(c.id, rest && !pose.characters.has(c.id) ? rest.characters.get(c.id) : characterWorld(ix, c.id, pose)); if (c.hidden) hidden.add(c.id); }
    const props = new Map();
    const opacity = new Map();
    const visit = (id, depth) => {
      const had = props.get(id);
      if (had) return had;
      const { attach, parent, hidden: gone } = ix.props.get(id);
      let off = hidden.has(id) || gone;
      let up = null;
      let still = rest !== null && !pose.props.has(id);
      if (attach && characters.has(attach.character)) {
        const c = characters.get(attach.character);
        const j = jointIndex(ix, attach.character).get(attach.joint);
        if (j !== undefined) up = c.W[j];
        still = still && c === rest.characters.get(attach.character);
        off = off || hidden.has(attach.character);
      } else if (parent !== null && ix.props.has(parent) && depth < 60) { up = visit(parent, depth + 1); still = still && up === rest.props.get(parent); off = off || hidden.has(parent); }
      let m;
      if (still) m = rest.props.get(id); else { const l = localProp(ix, id, pose); m = mFrom(l.position, l.q, l.scale); if (up) m = mMul(up, m); }
      if (off) hidden.add(id);
      const alpha = (pose.props.get(id)?.opacity ?? 1) * (opacity.get(parent) ?? 1);
      if (alpha < 1) opacity.set(id, alpha);
      if (alpha === 0) hidden.add(id);
      props.set(id, m);
      return m;
    };
    for (const id of ix.props.keys()) visit(id, 0);
    return { when: when ?? null, pose, characters, props, ...(opacity.size ? { opacity } : {}), hidden, camera: cameraForShot(ix, shot, when?.t ?? 0) };
  };
  /** 쉬는 때의 장면. 한 번만 만든다. */
  const restOf = (ix) => memo(ix, 'rest', () => worldAt(ix, null));
  /** 이 순간에도 쉬는 때의 자리에 그대로 있는지. 그러면 한 번 낸 값을 다시 쓴다. */
  const atRest = (ix, world, id) => { const r = restOf(ix); const c = world.characters.get(id); return c ? c === r.characters.get(id) : world.props.get(id) === r.props.get(id); };
  /** 관절의 실제 위치. 없으면 null. */
  const jointPos = (ix, world, characterId, key) => { const i = jointIndex(ix, characterId).get(key); return i === undefined ? null : mPos(world.characters.get(characterId).W[i]); };
  /** 부분의 점을 옮긴다(납작한 목록). frames 는 관절마다의 행렬(S), base 는 관절이 없을 때의 행렬이다. */
  const placePoints = (part, frames, base) => {
    const { pos, a, b, w } = part;
    const out = new Array(pos.length);
    if (!a || !frames) {
      const m = frames && part.joints.length ? frames[part.joints[0]] : base;
      for (let n = 0; n < pos.length; n += 3) { const x = pos[n]; const y = pos[n + 1]; const z = pos[n + 2]; out[n] = m[0] * x + m[1] * y + m[2] * z + m[3]; out[n + 1] = m[4] * x + m[5] * y + m[6] * z + m[7]; out[n + 2] = m[8] * x + m[9] * y + m[10] * z + m[11]; }
      return out;
    }
    for (let n = 0, k = 0; n < pos.length; n += 3, k += 1) {
      const x = pos[n]; const y = pos[n + 1]; const z = pos[n + 2]; const m = frames[a[k]]; const t = w[k];
      let X = m[0] * x + m[1] * y + m[2] * z + m[3]; let Y = m[4] * x + m[5] * y + m[6] * z + m[7]; let Z = m[8] * x + m[9] * y + m[10] * z + m[11];
      if (t < 1) { const o = frames[b[k]]; const s = 1 - t; X = X * t + (o[0] * x + o[1] * y + o[2] * z + o[3]) * s; Y = Y * t + (o[4] * x + o[5] * y + o[6] * z + o[7]) * s; Z = Z * t + (o[8] * x + o[9] * y + o[10] * z + o[11]) * s; }
      out[n] = X; out[n + 1] = Y; out[n + 2] = Z;
    }
    return out;
  };
  /**
   * 어느 순간의 삼각형: 부분마다 { record, part(이름, 소품의 도형은 null), color, joints(관절 번호), points(실제 공간, 납작한 목록), triangles(점 번호), source(bodyParts 의 부분) }.
   * 보이지 않는 것은 넣지 않는다. 삼각형 하나의 관절은 jointOfTriangle(source, 번호) 로 안다.
   */
  const trianglesAt = (ix, when, level = 0) => {
    const world = worldAt(ix, when);
    const out = [];
    const put = (rec, frames, base) => { if (!world.hidden.has(rec.id)) for (const p of bodyParts(ix, rec.id, level)) out.push({ record: rec.id, part: p.name, color: p.color ?? rec.color, joints: p.joints, points: placePoints(p, frames, base), triangles: p.idx, source: p }); };
    for (const c of ix.characters.values()) { const w = world.characters.get(c.id); put(c, w.S, w.base); }
    for (const p of ix.props.values()) put(p, null, world.props.get(p.id));
    return out;
  };
  /** 부분의 삼각형 하나(0부터)를 가장 많이 움직이는 관절의 번호. 관절이 없으면 -1. 화면이 누른 삼각형에서 관절을 찾을 때 쓴다. */
  const jointOfTriangle = (part, n) => {
    if (!part.a) return part.joints[0] ?? -1;
    const sum = new Map();
    const put = (j, v) => sum.set(j, (sum.get(j) ?? 0) + v);
    for (let i = 0; i < 3; i += 1) { const v = part.idx[n * 3 + i]; put(part.a[v], part.w[v]); put(part.b[v], 1 - part.w[v]); }
    let best = -1;
    for (const [j, v] of sum) if (best < 0 || v > sum.get(best)) best = j;
    return best;
  };
  /** 물체 하나를 감싸는 점들(실제 공간). 부분마다 상자의 모서리라 실제보다 조금 크다. */
  const hullPoints = (ix, world, id) => (atRest(ix, world, id) ? memo(ix, `hull:${id}`, () => hullOf(ix, world, id)) : hullOf(ix, world, id));
  const hullOf = (ix, world, id) => {
    const c = ix.characters.get(id);
    if (c) {
      const w = world.characters.get(id);
      const boxes = memo(ix, `boxes:${id}`, () => (c.source === 'mannequin' ? bodyParts(ix, id, 2).map((p) => [p.joints[0], pointsBox(p.pos)]) : (modelOf(ix, id)?.parts ?? []).map((p) => [jointIndex(ix, id).get(p.joints[0]), p.box])));
      return boxes.flatMap(([j, b]) => corners(b).map((x) => mPoint(w.S[j] ?? w.base, x)));
    }
    const p = ix.props.get(id);
    const b = p && shapeBox(p, modelOf(ix, id));
    return b ? corners(b).map((x) => mPoint(world.props.get(id), x)) : [];
  };
  /** 물체 하나의 실제 공간의 상자 [x0, y0, z0, x1, y1, z1]. 묶음은 null. */
  const boundsOf = (ix, world, id) => { const make = () => { const p = hullPoints(ix, world, id); return p.length ? pointsBox(p.flat()) : null; }; return atRest(ix, world, id) ? memo(ix, `bounds:${id}`, make) : make(); };

  // --- 카메라(5.6절) ---
  const ASPECT = 16 / 9;
  const NEAR = 0.05;
  /** 렌즈 mm(가로 36mm, 16:9)와 세로 시야각(도). */
  const fovOfLens = (mm) => 2 * atan2(18 / ASPECT, mm) / RAD;
  const lensOfFov = (fov) => 18 / ASPECT / tan(fov * RAD / 2);
  /** 보는 곳에서 눈 쪽으로 가는 방향. yaw 0 은 +z, 90 은 +x 다. */
  const viewDir = (yaw, pitch) => [sin(yaw * RAD) * cos(pitch * RAD), sin(pitch * RAD), cos(yaw * RAD) * cos(pitch * RAD)];
  const eyeOf = (c) => add(c.target, mulS(viewDir(c.yaw, c.pitch), c.distance));
  /** 눈의 위치와 보는 곳에서 yaw, pitch, distance. */
  const orbitOf = (eye, target) => { const d = sub(eye, target); const l = len(d); return { yaw: atan2(d[0], d[2]) / RAD, pitch: asin(clamp(d[1] / (l || 1), -1, 1)) / RAD, distance: l }; };
  /** 컷의 카메라 키에서 t 의 카메라. yaw 는 가까운 쪽으로 돈다. */
  const cameraAt = (keys, t, logarithmic = false) => {
    const [i, j, f] = spanAt(keys.length, t, (n) => keys[n].t, (n) => keys[n].ease);
    const a = keys[i];
    const b = keys[j];
    return blendCamera(a, b, f, logarithmic && i !== j);
  };
  const blendCamera = (a, b, f, logarithmic) => {
    const m = (x, y) => x + (y - x) * f;
    const distance = logarithmic ? Math.exp(m(Math.log(a.distance), Math.log(b.distance))) : m(a.distance, b.distance);
    return { target: mix3(a.target, b.target, f), yaw: wrap(a.yaw + wrap(b.yaw - a.yaw) * f), pitch: m(a.pitch, b.pitch), distance, fov: m(a.fov, b.fov), roll: m(a.roll, b.roll), projection: 'perspective' };
  };
  const cameraForShot = (ix, shot, t) => {
    const local = (s, at) => s?.camera.length ? cameraAt(s.camera, at, s.zoom === 'log') : { roll: 0, ...ix.camera };
    const to = local(shot, t);
    if (!shot?.transition || t >= shot.transition) return to;
    const order = [...ix.shots.keys()];
    const previous = ix.shots.get(order[order.indexOf(shot.id) - 1]);
    if (!previous) return to;
    const from = local(previous, previous.length);
    if (t <= 0) return from;
    return blendCamera(from, to, easeAt('ease', t / shot.transition), true);
  };
  /**
   * 카메라의 방향: eye, right, up, forward 와 q(Three.js 와 glTF 의 카메라처럼 -z 를 보고 +y 가 위인 물체의 돌림). 옆 방향을 yaw 로 정하므로 pitch 가 90 이어도 흔들리지 않는다.
   */
  const cameraFrame = (c) => {
    const forward = mulS(viewDir(c.yaw, c.pitch), -1);
    let right = [cos(c.yaw * RAD), 0, -sin(c.yaw * RAD)];
    let up = cross(right, forward);
    if (c.roll) { const a = c.roll * RAD; const r = add(mulS(right, cos(a)), mulS(up, sin(a))); up = sub(mulS(up, cos(a)), mulS(right, sin(a))); right = r; }
    return { eye: eyeOf(c), right, up, forward, q: qFromMat([right[0], up[0], -forward[0], right[1], up[1], -forward[1], right[2], up[2], -forward[2]]) };
  };
  /** 컷의 어느 순간의 카메라 { eye, target, q, fov(세로, 도), roll }. 파일로 내보낼 때 시간마다 부른다. */
  const shotCamera = (ix, shotId, t) => {
    const c = cameraForShot(ix, ix.shots.get(shotId), t);
    const f = cameraFrame(c);
    return { eye: f.eye, target: c.target, q: f.q, fov: c.fov, roll: c.roll };
  };
  /** 실제 공간에서 카메라 공간(x 오른쪽, y 위, z 앞으로의 거리)으로 옮기는 행렬 m 과 w x h 의 그림에 놓는 값. */
  const lensOf = (c, w, h) => {
    const f = cameraFrame(c);
    const ortho = c.projection === 'orthographic';
    const k = h / 2 / tan(c.fov * RAD / 2);
    return { m: [...f.right, -dot(f.right, f.eye), ...f.up, -dot(f.up, f.eye), ...f.forward, -dot(f.forward, f.eye)], ortho, k: ortho ? k / c.distance : k, w, h, frame: f };
  };
  const toScreen = (lens, v) => { const s = lens.ortho ? lens.k : lens.k / v[2]; return [lens.w / 2 + v[0] * s, lens.h / 2 - v[1] * s]; };
  /** 실제 공간의 점이 그림의 어디인지 [x, y, 앞으로의 거리]. 카메라 뒤이면 null. */
  const project = (lens, p) => { const v = mPoint(lens.m, p); return !lens.ortho && v[2] < NEAR ? null : [...toScreen(lens, v), v[2]]; };
  /** 물체가 그림에 조금이라도 들어오는지(inFrame 이 null 이 아닌지)만 본다. lens 는 lensOf 의 것이다. 알게 되면 바로 멈추므로 컷과 물체가 많을 때 쓴다. */
  const shows = (ix, world, lens, id, localBoxes) => {
    const hit = (points) => {
      let a = false; let b = false; let c = false; let d = false; let all = true;
      for (const p of points) {
        const q = project(lens, p);
        if (!q) { all = false; continue; }
        a = a || q[0] > 0; b = b || q[0] < lens.w; c = c || q[1] > 0; d = d || q[1] < lens.h;
        if (a && b && c && d) return 1;
      }
      return all ? -1 : 0;
    };
    if (localBoxes) return localBoxes.some((box) => hit(corners(box).map((p) => mPoint(world.props.get(id), p))) >= 0);
    const box = boundsOf(ix, world, id);
    // 감싸는 상자가 온전히 앞에 있고 그림 밖이면 안의 점도 모두 밖이다
    return box !== null && hit(corners(box)) >= 0 && hit(hullPoints(ix, world, id)) === 1;
  };
  /** 물체가 그림에서 차지하는 곳 { x0, x1, y0, y1 }(그림 크기의 %, 왼쪽 위가 0). cut 은 그림 밖으로 나간 부분이 있다는 뜻이다. 보이지 않으면 null. */
  const inFrame = (ix, world, camera, id) => {
    const lens = lensOf(camera, 100 * ASPECT, 100);
    const all = hullPoints(ix, world, id);
    const pts = all.map((p) => project(lens, p)).filter(Boolean);
    if (!pts.length) return null;
    const xs = pts.map((p) => p[0] / ASPECT);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [min(...xs), max(...xs), min(...ys), max(...ys)];
    if (x1 <= 0 || x0 >= 100 || y1 <= 0 || y0 >= 100) return null;
    return { x0: round(max(0, x0)), x1: round(min(100, x1)), y0: round(max(0, y0)), y1: round(min(100, y1)), cut: pts.length < all.length || x0 < -2 || x1 > 102 || y0 < -2 || y1 > 102 };
  };
  const PRESETS = { front: [0, 0], back: [180, 0], right: [90, 0], left: [-90, 0], top: [0, 90], iso: [45, 30] };
  /** 보이는 것이 모두 들어오는 정해진 시점. right 는 +x 에서, left 는 -x 에서 본다. */
  const presetCamera = (ix, world, name) => {
    const all = [...ix.characters.keys(), ...ix.props.keys()].filter((id) => !world.hidden.has(id)).map((id) => boundsOf(ix, world, id)).filter(Boolean);
    const b = unionBox(all) ?? [-1, 0, -1, 1, 2, 1];
    const target = rnd3([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2], 3);
    const [yaw, pitch] = PRESETS[name];
    const c = { target, yaw, pitch, distance: 1, fov: 30, roll: 0, projection: 'perspective' };
    const f = cameraFrame(c);
    const t = tan(c.fov * RAD / 2);
    let d = 0.5;
    for (const p of corners(b)) { const v = sub(p, target); const z = dot(v, f.forward); d = max(d, abs(dot(v, f.up)) / t - z, abs(dot(v, f.right)) / (t * ASPECT) - z); }
    return { ...c, distance: rnd(d * 1.08, 3) };
  };

  // --- 손발을 목표에(pose.reach) ---
  /**
   * 끝 관절(손, 발)이 목표(실제 공간)에 닿도록 그 부모와 조부모의 각도를 낸다. pole 은 팔꿈치나 무릎이 향할 실제 공간의 점이다. 없으면 지금 굽은 쪽이고, 곧으면 사람은 팔꿈치가 뒤,
   * 무릎이 앞이다. 돌려주는 것: joints(바꿀 관절의 각도), at(끝이 놓인 위치), miss(목표와의 거리), reachable(길이가 닿는지), held(사람의 범위에서 멈춘 것). 부모가 둘이 안 되면 null.
   */
  const reach = (ix, pose, characterId, endKey, target, pole = null) => {
    const tree = jointTree(ix, characterId);
    const e = jointIndex(ix, characterId).get(endKey);
    const b = e === undefined ? -1 : tree[e].parent;
    const a = b < 0 ? -1 : tree[b].parent;
    if (a < 0) return null;
    const human = ix.characters.get(characterId).source === 'mannequin';
    const leg = /Foot$/.test(endKey);
    const world = characterWorld(ix, characterId, pose);
    const inv = mInv(world.base);
    const [A, B, C] = [a, b, e].map((i) => mPoint(inv, mPos(world.W[i])));
    const T = mPoint(inv, target);
    const [l1, l2] = [len(tree[b].offset), len(tree[e].offset)];
    if (l1 < 1e-6 || l2 < 1e-6) return null;
    const far = len(sub(T, A));
    const dir = far > 1e-6 ? unit(sub(T, A)) : unit(sub(C, A));
    const d = clamp(far, abs(l1 - l2) + 1e-4, l1 + l2 - 1e-5);
    // 팔꿈치가 향할 쪽: 목표로 가는 선과 직각인 만큼만 쓴다
    const aside = (v) => { const p = sub(v, mulS(dir, dot(v, dir))); return len(p) > 1e-3 ? unit(p) : null; };
    let bend = pole ? aside(sub(mPoint(inv, pole), A)) : null;
    if (!bend && len(cross(unit(sub(B, A)), unit(sub(C, B)))) > 0.05) bend = aside(sub(B, A));
    if (!bend && human) bend = aside(leg ? [0, 0, 1] : [0, -0.35, -1]);
    if (!bend) bend = aside(tree[b].offset) ?? perp(dir);
    const c1 = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
    const elbow = add(A, add(mulS(dir, l1 * c1), mulS(bend, l1 * sqrt(max(0, 1 - c1 * c1)))));
    const u0 = unit(tree[b].offset);
    const v0 = unit(tree[e].offset);
    const u1 = unit(sub(elbow, A));
    const v1 = unit(sub(add(A, mulS(dir, d)), elbow));
    // 굽는 축: 쉬는 자세에서 사람은 팔꿈치가 앞으로, 무릎이 뒤로 굽는다. 코드 모양은 쉬는 자세에서 이미 굽은 쪽이다
    const h0 = human ? (leg ? [1, 0, 0] : [-1, 0, 0]) : cross(u0, v0);
    let h1 = cross(u1, v1);
    if (len(h1) < 1e-4) h1 = cross(u1, mulS(bend, -1));
    const frame = (x, side) => { const z = unit(sub(side, mulS(x, dot(side, x)))); const y = cross(z, x); return qFromMat([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]); };
    const upQ = len(h0) > 0.02 ? qMul(frame(u1, h1), qInv(frame(u0, h0))) : qBetween(u0, u1);
    const parentQ = tree[a].parent < 0 ? [0, 0, 0, 1] : mSplit(mMul(inv, world.W[tree[a].parent])).q;
    let up = anglesOf(qMul(qInv(parentQ), upQ));
    let low = anglesOf(qBetween(v0, unit(qRot(qInv(upQ), v1))));
    const held = [];
    if (human) {
      const hold = (key, value) => {
        const over = outOfRange(key, value, 0.5);
        if (!over.length) return value;
        const w = toWords(key, value);
        for (const o of over) { w[o.word] = clamp(w[o.word], o.min, o.max); held.push({ joint: key, word: o.word, value: w[o.word], wanted: o.value }); }
        return fromWords(key, w);
      };
      up = hold(tree[a].key, up);
      low = hold(tree[b].key, low);
    }
    const was = pose.characters.get(characterId);
    const mine = { joints: new Map(was?.joints ?? []), root: was?.root ?? [0, 0, 0] };
    mine.joints.set(tree[a].key, qFrom(up));
    mine.joints.set(tree[b].key, qFrom(low));
    const got = mPos(characterWorld(ix, characterId, { characters: new Map([[characterId, mine]]), props: new Map() }).W[e]);
    return { joints: { [tree[a].key]: up, [tree[b].key]: low }, at: got, miss: len(sub(got, target)), reachable: far <= l1 + l2 + 1e-4, held };
  };

  // --- 관계(8.1절) ---
  /** 두 선분 사이의 거리. */
  const apart = (p1, q1, p2, q2) => {
    const d1 = sub(q1, p1); const d2 = sub(q2, p2); const r = sub(p1, p2);
    const a = dot(d1, d1); const e = dot(d2, d2); const f = dot(d2, r); const c = dot(d1, r); const b = dot(d1, d2);
    const den = a * e - b * b;
    let s = den > 1e-12 ? clamp((b * f - c * e) / den, 0, 1) : 0;
    let t = e > 1e-12 ? (b * s + f) / e : 0;
    if (t < 0) { t = 0; s = a > 1e-12 ? clamp(-c / a, 0, 1) : 0; } else if (t > 1) { t = 1; s = a > 1e-12 ? clamp((b - c) / a, 0, 1) : 0; }
    return len(sub(add(p1, mulS(d1, s)), add(p2, mulS(d2, t))));
  };
  const capsulesOf = (ix, world, id) => {
    const c = ix.characters.get(id);
    if (c.source !== 'mannequin') return [];
    const at = jointIndex(ix, id);
    const W = world.characters.get(id).W;
    const p = proportionsOf(c.proportions);
    const k = p.height / (0.9 + 0.8 * p.legLength);
    return CAPSULES.flatMap(([name, end, r]) => (/^[A-Z]/.test(name) ? ['left', 'right'] : ['']).map((side) => {
      const i = at.get(side + name);
      return { id, key: side + name, i, a: mPos(W[i]), b: typeof end === 'string' ? mPos(W[at.get(side + end)]) : mPoint(W[i], mulS(end, k)), r: r * k * (name === 'head' ? 1 : p.build) };
    }));
  };
  /** 관절 나무에서 두 관절 사이의 걸음 수. */
  const steps = (tree, i, j) => {
    const up = (n) => { const o = []; for (let k = n; k >= 0; k = tree[k].parent) o.push(k); return o; };
    const a = up(i); const b = up(j);
    const m = a.findIndex((x) => b.includes(x));
    return m + b.indexOf(a[m]);
  };
  /** 마네킹의 몸 부분끼리(이웃이 아닌 것)와 서로 다른 마네킹끼리 파고든 것 [{ a: [캐릭터, 부분], b, depth }]. 2cm 를 넘는 것만이고 깊은 것부터다. */
  const overlaps = (ix, world) => {
    // 부분마다, 사람마다 감싸는 공(가운데 m, 반지름 o)을 먼저 견준다. 사람이 많을 때 떨어져 있는 사람끼리 부분을 모두 견주지 않는다
    const near = (a, b) => { const x = a.m[0] - b.m[0]; const y = a.m[1] - b.m[1]; const z = a.m[2] - b.m[2]; const o = a.o + b.o; return x * x + y * y + z * z < o * o; };
    const people = [...ix.characters.keys()].filter((id) => !world.hidden.has(id)).map((id) => {
      const caps = capsulesOf(ix, world, id).map((c) => ({ ...c, m: mix3(c.a, c.b, 0.5), o: len(sub(c.a, c.b)) / 2 + c.r }));
      const m = caps[0]?.m ?? [0, 0, 0];
      return { caps, m, o: caps.reduce((o, c) => max(o, len(sub(c.m, m)) + c.o), 0) };
    });
    const out = [];
    people.forEach((p, n) => {
      for (let k = n; k < people.length; k += 1) {
        const q = people[k];
        if (k > n && !near(p, q)) continue;
        for (let i = 0; i < p.caps.length; i += 1) {
          for (let j = k > n ? 0 : i + 1; j < q.caps.length; j += 1) {
            const a = p.caps[i]; const b = q.caps[j];
            if (!near(a, b) || (k === n && steps(jointTree(ix, a.id), a.i, b.i) < 3)) continue;
            const depth = a.r + b.r - apart(a.a, a.b, b.a, b.b);
            if (depth > 0.02) out.push({ a: [a.id, a.key], b: [b.id, b.key], depth });
          }
        }
      }
    });
    return out.sort((x, y) => y.depth - x.depth);
  };
  /** 가장 낮은 곳의 높이(y) [{ part, y }]. 마네킹은 두 발과, 발보다 낮은 부분이 있으면 그 부분이다. 코드 모양은 가장 낮은 부분 하나다. */
  const lowest = (ix, world, id) => {
    const c = ix.characters.get(id);
    const w = world.characters.get(id);
    if (c.source === 'mannequin') {
      const feet = [{ part: 'leftFoot', y: Infinity }, { part: 'rightFoot', y: Infinity }];
      let other = { part: '', y: Infinity };
      for (const p of bodyParts(ix, id, 2)) {
        const m = w.S[p.joints[0]];
        let y = Infinity;
        for (let n = 0; n < p.pos.length; n += 3) y = min(y, m[4] * p.pos[n] + m[5] * p.pos[n + 1] + m[6] * p.pos[n + 2] + m[7]);
        const foot = /(Foot|Toes)$/.test(p.name) ? feet[p.name.startsWith('left') ? 0 : 1] : null;
        if (foot) foot.y = min(foot.y, y); else if (y < other.y) other = { part: p.name, y };
      }
      return other.y < min(feet[0].y, feet[1].y) ? [...feet, other] : feet;
    }
    const list = (modelOf(ix, id)?.parts ?? []).map((p) => { const m = w.S[jointIndex(ix, id).get(p.joints[0])] ?? w.base; return { part: p.name, y: min(...corners(p.box).map((x) => mPoint(m, x)[1])) }; });
    return list.length ? [list.reduce((p, x) => (x.y < p.y ? x : p))] : [];
  };
  /** 점 p 에서 세모 a, b, c 위의 가장 가까운 점. */
  const onTriangle = (p, a, b, c) => {
    const ab = sub(b, a); const ac = sub(c, a); const ap = sub(p, a);
    const d1 = dot(ab, ap); const d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b); const d3 = dot(ab, bp); const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const cp = sub(p, c); const d5 = dot(ab, cp); const d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return mix3(a, b, d1 / (d1 - d3));
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return mix3(a, c, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return mix3(b, c, (d4 - d3) / (d4 - d3 + (d5 - d6)));
    const k = 1 / (va + vb + vc);
    return add(a, add(mulS(ab, vb * k), mulS(ac, vc * k)));
  };
  /**
   * 점에서 소품까지 가장 가까운 점과 거리 { at, distance }(실제 공간). 도형은 감싸는 상자로 보고(상자 안이면 거리 0), 코드로 만든 모양은 빈 곳이 많을 수 있어 세모마다 본다.
   * 점(mesh)이 오지 않은 모양(파일에 둔 모양을 plan 과 읽기에서 부를 때, draft_3d_shape_files.md 6.2절)은 부분마다의 상자에서 가장 가까운 것을 본다.
   * 묶음, 납작해진 것, within 보다 먼 것은 null.
   */
  const nearestOn = (ix, world, propId, point, within = Infinity) => {
    const p = ix.props.get(propId);
    const m = world.props.get(propId);
    if (within < Infinity) { const o = boundsOf(ix, world, propId); if (!o || [0, 1, 2].some((i) => o[i] - point[i] > within || point[i] - o[i + 3] > within)) return null; }
    const toBox = (b, inv) => { const l = mPoint(inv, point); const at = mPoint(m, [clamp(l[0], b[0], b[3]), clamp(l[1], b[1], b[4]), clamp(l[2], b[2], b[5])]); return { at, distance: len(sub(at, point)) }; };
    const model = modelOf(ix, propId);
    const b = shapeBox(p, model);
    const inv = b && mInv(m);
    if (!inv) return null;
    const box = toBox(b, inv);
    if (box.distance > within) return null;
    if (!model) return box;
    let best = null;
    if (!ix.meshes[model.id]) {
      for (const part of model.parts) { const d = toBox(part.box, inv); if (d.distance <= within && (!best || d.distance < best.distance)) best = d; }
      return best;
    }
    const parts = modelParts(ix, model.id).map((part, i) => ({ part, d: toBox(model.parts[i].box, inv).distance })).sort((x, y) => x.d - y.d);
    for (const { part, d } of parts) {
      if (d > within || (best && d >= best.distance)) continue;
      const P = placePoints(part, null, m);
      const { idx } = part;
      const pt = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
      for (let n = 0; n < idx.length; n += 3) {
        const at = onTriangle(point, pt(idx[n]), pt(idx[n + 1]), pt(idx[n + 2]));
        const distance = len(sub(at, point));
        if (distance <= within && (!best || distance < best.distance)) best = { at, distance };
      }
    }
    return best;
  };

  // --- 그림(4.3절) ---
  const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const hexOf = (r, g, b) => `#${((1 << 24) | (clamp(round(r), 0, 255) << 16) | (clamp(round(g), 0, 255) << 8) | clamp(round(b), 0, 255)).toString(16).slice(1)}`;
  const mixHex = (a, b, t) => { const x = rgbOf(a); const y = rgbOf(b); return hexOf(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t); };
  const PICK = '#1f6a8c';
  const IDS = ['#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#b07aa1', '#76b7b2', '#edc948', '#9c755f', '#ff9da7', '#8cd17d', '#86bcb6', '#d37295', '#499894', '#b6992d', '#79706e', '#a0cbe8'];
  const MAX_TRIANGLES = 15000;
  /**
   * 그림 하나에서 점을 풀어 쓰는 코드 모양의 글자 수. 넘으면 작게 보이는 것부터 풀지 않고 상자로 그린다(논리 한 번이 2초이던 때 그 안에 들도록 정했다). 칸이 많아 칸마다의 삼각형이
   * 적으면 그만큼 줄이되 LEAST_TEXT 는 남긴다. 작은 칸에서는 어차피 거칠게 그리는데, 푸는 데와 덜 곱게 만드는 데 드는 시간은 같기 때문이다.
   */
  const SHAPE_TEXT = 700000;
  const LEAST_TEXT = 200000;
  const n1 = (v) => { const r = round(v * 10) / 10; return r === 0 ? '0' : String(r); };
  const xml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /**
   * 물체마다 얼마나 곱게 그릴지. 그림에서 작은 것은 처음부터 덜 곱게 그리고, 그래도 budget 을 넘으면 그림의 크기에 견주어 세모가 가장 많은 것부터 한 단계씩
   * 줄인다. 그래도 1.5배를 넘고 코드 모양만으로 budget 을 넘으면 코드 모양을 작게 보이는 것부터 상자로 바꾼다(상자는 무엇인지 알아보기 어려워 마지막에만 쓴다). 물체가 아주 많아 그래도 most 를
   * 넘으면 작게 보이는 것부터 그리지 않는다. 돌려주는 것: { list(그릴 것), total(삼각형의 수), left(그리지 않은 것의 수) }.
   */
  const levelsFor = (ix, world, lens, ids, budget, most) => {
    const list = [];
    for (const id of ids) {
      const v = hullPoints(ix, world, id).map((p) => mPoint(lens.m, p));
      const s = v.filter((p) => lens.ortho || p[2] > NEAR).map((p) => toScreen(lens, p));
      if (!s.length) continue;
      const xs = s.map((p) => p[0]); const ys = s.map((p) => p[1]);
      const whole = s.length === v.length;
      if (whole && (max(...xs) < 0 || min(...xs) > lens.w || max(...ys) < 0 || min(...ys) > lens.h)) continue;
      const size = whole ? max(max(...xs) - min(...xs), max(...ys) - min(...ys)) : lens.w * 2;
      const model = modelOf(ix, id) !== null;
      let level;
      let last = 3;
      if (model) {
        // 한 칸이 3픽셀보다 작아지지 않는 가장 고운 단계
        const fine = size > THIN[1] * 4 ? 0 : THIN.findIndex((v, i) => i > 0 && v * 3 <= size);
        level = fine < 0 ? BOXES - 1 : fine;
        last = BOXES;
      } else {
        // 마네킹은 팔다리가 있어 같은 크기에서 조금 먼저 거칠게 한다. 가장 거친 단계는 크게 보이는 것에는 쓰지 않는다
        const k = ix.characters.has(id) ? 1.5 : 1;
        level = size < 12 * k ? 4 : size < 24 * k ? 3 : size < 80 ? 2 : size < 170 ? 1 : 0;
        if (size < 24 * k) last = 4;
      }
      list.push({ id, size, model, level, last, n: 0 });
    }
    let total = 0;
    const to = (x, level) => { total -= x.n; x.level = level; x.n = bodyParts(ix, x.id, level).reduce((n, p) => n + p.idx.length / 3, 0); total += x.n; };
    list.sort((a, b) => b.size - a.size);
    const used = memo(ix, 'used', () => ({ text: 0 }));
    for (const x of list) {
      const id = x.model ? modelOf(ix, x.id).id : '';
      // 점이 오지 않은 모양은 부분마다 상자 하나로 그린다. 파일에 둔 모양을 글 없이 그릴 때다(HTML 의 멈춘 그림, 그리는 부름의 글 한도를 넘은 파일)
      if (id && !ix.meshes[id]) x.level = BOXES;
      else if (id && !ix.memo.has(`mesh:${id}`)) {
        const text = (ix.meshes[id] ?? []).reduce((s, m) => s + m.v.length + m.i.length + (m.w?.length ?? 0), 0);
        if (used.text > 0 && used.text + text > max(SHAPE_TEXT * budget / MAX_TRIANGLES, LEAST_TEXT)) x.level = BOXES; else used.text += text;
      }
      to(x, x.level);
    }
    // 그림의 크기에 견준 세모의 수가 큰 것부터. 물체가 수백 개일 때 하나씩 고르면 느리므로, 기준을 조금씩 내리며 넘는 것만 한 단계씩 줄인다
    const can = (o) => o.n > 0 && o.level < min(BOXES - 1, o.last);
    let bar = list.reduce((m, o) => (can(o) ? max(m, o.n / o.size) : m), 0);
    while (total > budget && list.some(can)) {
      bar *= 0.9;
      for (const o of list) while (total > budget && can(o) && o.n / o.size > bar) to(o, o.level + 1);
    }
    list.sort((a, b) => a.size - b.size);
    let shapes = list.reduce((n, x) => n + (x.model ? x.n : 0), 0);
    for (const x of list) if (total > budget * 1.5 && shapes > budget && x.model) { shapes -= x.n; to(x, BOXES); shapes += x.n; }
    let left = 0;
    while (total > most && left < list.length) { total -= list[left].n; left += 1; }
    return { list: list.slice(left), total, left };
  };
  /**
   * 물건이 놓이는 넓은 수평면의 높이(바닥이나 부두의 윗면, 넓은 것부터 셋까지). 눈이 위에 있으면 그 면의 아래에 있는 것, 그 면, 그 위에 있는 것의 차례로 칠하면 언제나
   * 맞으므로, 이 높이에서 면을 잘라 층을 나눈다. 깊이만 보고 칠하면 바닥의 큰 면이 그 위에 놓인 상자의 아랫부분을 덮는다.
   */
  const shelves = (ix, world, eyeY) => {
    const out = [];
    for (const p of ix.props.values()) {
      if (world.hidden.has(p.id) || (p.shape !== 'box' && p.shape !== 'plane')) continue;
      const m = world.props.get(p.id);
      if (abs(m[4]) > 1e-6 || abs(m[6]) > 1e-6) continue;
      const box = p.shape === 'box';
      const y = m[7] + (box ? abs(m[5]) * p.size[1] / 2 : 0);
      const area = hypot(m[0], m[8]) * p.size[0] * hypot(m[2], m[10]) * p.size[box ? 2 : 1];
      if (abs(eyeY - y) > 0.01 && !out.some((o) => abs(o.y - y) < 0.002)) out.push({ y, area, above: eyeY > y });
    }
    return out.sort((a, b) => b.area - a.area).slice(0, 3);
  };
  /** 다른 면에 온전히 가린 면을 뺀다. 작은 깊이 그림에 모두 그려 보고, 어느 칸에서도 맨 앞이 아니고 몇 곳을 보아도 가렸으면 뺀다. */
  const hideCovered = (faces, w, h) => {
    // 작은 칸에서도 칸의 수가 너무 많아지지 않게 한다(칸이 12개인 그림에서 이 일이 가장 오래 걸린다)
    const g = max(5, w / 240);
    const W = ceil(w / g);
    const H = ceil(h / g);
    const Z = new Array(W * H).fill(0);
    const I = new Array(W * H).fill(-1);
    // 깊이의 역수로 견준다. 역수는 원근 그림에서 화면을 따라 곧게 변한다
    for (let n = 0; n < faces.length; n += 1) {
      const { xy, z } = faces[n];
      const ax = xy[0] / g; const ay = xy[1] / g; const az = 1 / z[0];
      for (let m = 1; m + 1 < z.length; m += 1) {
        const bx = xy[m * 2] / g - ax; const by = xy[m * 2 + 1] / g - ay; const cx = xy[m * 2 + 2] / g - ax; const cy = xy[m * 2 + 3] / g - ay;
        const det = bx * cy - by * cx;
        if (abs(det) < 1e-9) continue;
        const bz = 1 / z[m] - az; const cz = 1 / z[m + 1] - az;
        const x0 = max(0, floor(ax + min(0, bx, cx))); const x1 = min(W - 1, ceil(ax + max(0, bx, cx)));
        const y0 = max(0, floor(ay + min(0, by, cy))); const y1 = min(H - 1, ceil(ay + max(0, by, cy)));
        const ux = cy / det; const uy = -cx / det; const vx = -by / det; const vy = bx / det;
        const step = ux * bz + vx * cz;
        for (let y = y0; y <= y1; y += 1) {
          const px = x0 + 0.5 - ax; const py = y + 0.5 - ay;
          let u = ux * px + uy * py; let v = vx * px + vy * py; let q = az + u * bz + v * cz; let o = y * W + x0;
          for (let x = x0; x <= x1; x += 1) { if (u >= 0 && v >= 0 && u + v <= 1 && q > Z[o]) { Z[o] = q; I[o] = n; } u += ux; v += vx; q += step; o += 1; }
        }
      }
    }
    const seen = new Array(faces.length).fill(false);
    for (const n of I) if (n >= 0) seen[n] = true;
    return faces.filter(({ xy, z }, n) => {
      if (seen[n]) return true;
      const m = z.length;
      let cx = 0; let cy = 0; let cz = 0;
      for (let i = 0; i < m; i += 1) { cx += xy[i * 2] / m; cy += xy[i * 2 + 1] / m; cz += 1 / z[i] / m; }
      for (let i = -1; i < m; i += 1) {
        const X = (i < 0 ? cx : cx + (xy[i * 2] - cx) * 0.7) / g; const Y = (i < 0 ? cy : cy + (xy[i * 2 + 1] - cy) * 0.7) / g;
        // 그림의 가장자리에 걸친 면은 그림 안의 남은 조각이 보일 수 있으므로 뺀다고 정하지 않는다
        if (X < 0 || Y < 0 || X >= W || Y >= H) return true;
        // 얇은 면은 깊이 그림의 칸에 잡히지 않을 수 있으므로, 그 점을 둘러싼 네 칸 모두의 앞에 무엇이 있을 때만 가린 것으로 본다
        const x = clamp(round(X) - 1, 0, W - 2); const y = clamp(round(Y) - 1, 0, H - 2); const o = y * W + x;
        if ((i < 0 ? cz : cz + (1 / z[i] - cz) * 0.7) >= min(Z[o], Z[o + 1], Z[o + W], Z[o + W + 1]) * 0.985) return true;
      }
      return false;
    });
  };
  /** 면 하나의 길. 한 path 에 든 면들이 겹칠 때 도는 쪽이 다르면 서로 지워 구멍이 나므로(nonzero), 모두 같은 쪽으로 돌게 적는다. */
  const facePath = (xy) => {
    const n = xy.length;
    let turn = 0;
    for (let i = 0; i < n; i += 2) { const j = (i + 2) % n; turn += xy[i] * xy[j + 1] - xy[j] * xy[i + 1]; }
    let s = '';
    for (let i = 0; i < n; i += 2) { const p = turn < 0 ? n - 2 - i : i; s += `${i ? ' ' : 'M'}${n1(xy[p])} ${n1(xy[p + 1])}`; }
    return `${s}z`;
  };
  /**
   * 한 순간을 w x h 의 그림으로(svg 안에 넣을 글). opts: ids(물체마다 한 색으로 밝기 없이), skeleton, labels, highlight({ joints: [[캐릭터, 관절]], props: [id], parts: [[id, 부분]] }),
   * budget(삼각형 수. 이보다 많으면 덜 곱게 그린다), most(이보다 많으면 작은 것을 빼고, 면이 이보다 많아지면 더 나누지 않는다. budget 의 두 배가 기본이다). 먼 면부터 칠한다. 큰 면은 나누어 앞뒤 차례가 틀리지 않게 하고, 다른 면에 온전히 가린 면은 뺀다. 코드 모양은 면의 앞뒤를 믿지 않고 양쪽을 칠한다.
   * 돌려주는 것: { body, triangles(줄인 뒤의 수), faces(적은 면의 수), boxes(상자로 바꾼 모양의 수), left(그리지 않은 물체의 수) }.
   */
  const paint = (ix, world, camera, w, h, opts = {}) => {
    const lens = lensOf(camera, w, h);
    const { ortho, k } = lens;
    const ids = [...ix.characters.keys(), ...ix.props.keys()].filter((id) => !world.hidden.has(id));
    const budget = opts.budget ?? MAX_TRIANGLES;
    const most = opts.most ?? budget * 2;
    const { list, total, left } = levelsFor(ix, world, lens, ids, budget, most);
    const sun = viewDir(ix.light.yaw, ix.light.pitch);
    const [lx, ly, lz] = [dot(lens.frame.right, sun), dot(lens.frame.up, sun), dot(lens.frame.forward, sun)];
    const amb = ix.light.ambient;
    const span = max(32, w / 20);
    const hi = opts.highlight ?? null;
    const faces = [];
    const fills = new Map();
    const fillOf = (rgb, shade) => {
      const q = round(shade * 20);
      const key = rgb * 32 + q;
      let f = fills.get(key);
      if (f === undefined) { f = hexOf(((rgb >> 16) & 255) * q / 20, ((rgb >> 8) & 255) * q / 20, (rgb & 255) * q / 20); fills.set(key, f); }
      return f;
    };
    // 면 하나(카메라 공간의 점 셋이나 넷)를 그림에 놓는다. 큰 면은 긴 쪽의 가운데로 나누어 다시 부르고, 카메라 뒤로 넘어간 것은 끝에 가서 자른다
    const half = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const { eye, right, up, forward } = lens.frame;
    const wide = shelves(ix, world, eye[1]);
    // 지금 그리는 부분이 걸치는 수평면. 부분 전체가 한쪽에 있는 면은 면마다 다시 보지 않는다
    let flat = wide;
    /** 면을 넓은 수평면의 높이에서 자르고, 몇째 층인지와 함께 put 에 넘긴다. */
    const place = (v, fill, depth, from = 0, layer = 0) => {
      for (let n = from; n < flat.length; n += 1) {
        const { y, above } = flat[n];
        const d = [];
        let lo = Infinity; let hi2 = -Infinity;
        for (const p of v) { const q = eye[1] - y + p[0] * right[1] + p[1] * up[1] + p[2] * forward[1]; d.push(q); if (q < lo) lo = q; if (q > hi2) hi2 = q; }
        if (lo > -0.002 && hi2 < 0.002) { layer += 1; continue; }
        if (lo < -0.002 && hi2 > 0.002) {
          const parts = [[], []];
          v.forEach((a, i) => {
            const j = (i + 1) % v.length;
            if (d[i] >= 0) parts[0].push(a);
            if (d[i] <= 0) parts[1].push(a);
            if (d[i] * d[j] < 0) { const c = mix3(a, v[j], d[i] / (d[i] - d[j])); parts[0].push(c); parts[1].push(c); }
          });
          parts.forEach((c, i) => {
            const l = layer + ((i === 0) === above ? 2 : 0);
            if (c.length > 4) { place([c[0], c[3], ...c.slice(4)], fill, depth, n + 1, l); c.length = 4; }
            if (c.length > 2) place(c, fill, depth, n + 1, l);
          });
          return;
        }
        if ((lo + hi2 > 0) === above) layer += 2;
      }
      put(v, fill, depth, layer);
    };
    const put = (v, fill, depth, layer) => {
      const n = v.length;
      const xy = new Array(n * 2);
      let front = 0; let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
      for (let i = 0; i < n; i += 1) {
        const p = v[i];
        if (!ortho && p[2] < NEAR) continue;
        front += 1;
        const s = ortho ? k : k / p[2];
        const x = w / 2 + p[0] * s; const y = h / 2 - p[1] * s;
        xy[i * 2] = x; xy[i * 2 + 1] = y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (front === 0) return;
      if (front === n) {
        if (x1 < 0 || x0 > w || y1 < 0 || y0 > h) return;
        const big = max(x1 - x0, y1 - y0);
        if (big <= span || depth <= 0 || n > 4 || faces.length >= most) {
          let far = 0; let sum = 0;
          const z = new Array(n);
          // 평행 그림은 깊이를 큰 수에 더해 역수로 견주어도 차례가 같게 한다
          for (let i = 0; i < n; i += 1) { const d = ortho ? v[i][2] + 1000 : v[i][2]; z[i] = d; sum += d; if (d > far) far = d; }
          faces.push({ xy, z, fill, layer, key: big > span / 3 ? far : sum / n });
          return;
        }
      } else if (depth <= 0 || faces.length >= most) {
        const c = [];
        for (let i = 0; i < n; i += 1) { const a = v[i]; const b = v[(i + 1) % n]; if (a[2] >= NEAR) c.push(a); if ((a[2] >= NEAR) !== (b[2] >= NEAR)) { const m = mix3(a, b, (NEAR - a[2]) / (b[2] - a[2])); m[2] = NEAR; c.push(m); } }
        if (c.length > 2) put(c, fill, 0, layer);
        return;
      }
      const near = front === n && !ortho;
      const size = (a, b) => (near ? hypot(a[0] / a[2] - b[0] / b[2], a[1] / a[2] - b[1] / b[2]) + abs(a[2] - b[2]) / (a[2] + b[2]) * 0.3 : hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      if (n === 4) {
        const [a, b, c, d] = v;
        if (size(a, b) + size(d, c) >= size(b, c) + size(a, d)) { const m = half(a, b); const o = half(d, c); put([a, m, o, d], fill, depth - 1, layer); put([m, b, c, o], fill, depth - 1, layer); } else { const m = half(b, c); const o = half(a, d); put([a, b, m, o], fill, depth - 1, layer); put([o, m, c, d], fill, depth - 1, layer); }
        return;
      }
      const e = [size(v[0], v[1]), size(v[1], v[2]), size(v[2], v[0])];
      const i = e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2;
      const a = v[i]; const b = v[(i + 1) % 3]; const c = v[(i + 2) % 3]; const m = half(a, b);
      put([a, m, c], fill, depth - 1, layer);
      put([m, b, c], fill, depth - 1, layer);
    };
    for (const o of list) {
      const rec = ix.characters.get(o.id) ?? ix.props.get(o.id);
      const cw = world.characters.get(o.id);
      const frames = cw ? cw.S.map((m) => mMul(lens.m, m)) : null;
      const base = mMul(lens.m, cw ? cw.base : world.props.get(o.id));
      // 앞뒤를 아는 닫힌 도형은 뒷면을 그리지 않는다. 코드 모양도 상자로 그릴 때는 닫혀 있다. 거울처럼 뒤집힌 것은 앞뒤를 바꾸어 본다
      const closed = (!o.model || o.level === BOXES) && rec.shape !== 'plane';
      const turned = base[0] * (base[5] * base[10] - base[6] * base[9]) - base[1] * (base[4] * base[10] - base[6] * base[8]) + base[2] * (base[4] * base[9] - base[5] * base[8]) > 0;
      const picked = hi && cw ? hi.joints.filter(([c]) => c === o.id).map(([, j]) => jointIndex(ix, o.id).get(j)) : [];
      const own = opts.ids ? IDS[ids.indexOf(o.id) % IDS.length] : null;
      for (const part of bodyParts(ix, o.id, o.level)) {
        const P = placePoints(part, frames, base);
        const { idx } = part;
        const plain = own ?? part.color ?? rec.color;
        const rgb = parseInt(plain.slice(1), 16);
        const lit = parseInt(mixHex(plain, PICK, 0.75).slice(1), 16);
        const whole = hi !== null && (hi.props.includes(o.id) || hi.parts.some(([r, name]) => r === o.id && name === part.name));
        const pt = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
        let lo = Infinity; let top = -Infinity;
        if (wide.length) for (let i = 0; i < P.length; i += 3) { const y = eye[1] + P[i] * right[1] + P[i + 1] * up[1] + P[i + 2] * forward[1]; if (y < lo) lo = y; if (y > top) top = y; }
        let layer = 0;
        flat = wide.filter((s) => { const over = lo - s.y > 0.002; if (!over && top - s.y > -0.002) return true; if (over === s.above) layer += 2; return false; });
        for (let n = 0; n < idx.length; n += 3) {
          const tri = n / 3;
          const i0 = idx[n]; const i1 = idx[n + 1]; const i2 = idx[n + 2];
          const ax = P[i0 * 3]; const ay = P[i0 * 3 + 1]; const az = P[i0 * 3 + 2];
          const bx = P[i1 * 3] - ax; const by = P[i1 * 3 + 1] - ay; const bz = P[i1 * 3 + 2] - az;
          const cx = P[i2 * 3] - ax; const cy = P[i2 * 3 + 1] - ay; const cz = P[i2 * 3 + 2] - az;
          let nx = by * cz - bz * cy; let ny = bz * cx - bx * cz; let nz = bx * cy - by * cx;
          // 다음 세모가 같은 면의 나머지 반이면 네모 하나로 그린다
          let i3 = -1;
          if (n + 5 < idx.length && idx[n + 3] === i0 && idx[n + 4] === i2) {
            const j = idx[n + 5];
            const dx = P[j * 3] - ax; const dy = P[j * 3 + 1] - ay; const dz = P[j * 3 + 2] - az;
            const mx = cy * dz - cz * dy; const my = cz * dx - cx * dz; const mz = cx * dy - cy * dx;
            const s = nx * mx + ny * my + nz * mz;
            if (s >= 0 && s * s >= 0.9 * (nx * nx + ny * ny + nz * nz) * (mx * mx + my * my + mz * mz)) { i3 = j; nx += mx; ny += my; nz += mz; n += 3; }
          }
          const l = sqrt(nx * nx + ny * ny + nz * nz);
          if (l < 1e-14) continue;
          // 카메라 공간은 z 가 앞으로 가는 왼손 공간이라 바깥을 보는 면의 법선이 눈의 반대쪽이다(turned 가 아니면)
          const face = ortho ? nz : nx * ax + ny * ay + nz * az;
          if (closed && (turned ? face > 0 : face < 0)) continue;
          const g = (face > 0 ? -1 : 1) / l;
          const shade = own ? 1 : amb + (1 - amb) * max(0, (nx * lx + ny * ly + nz * lz) * g);
          const on = whole || (picked.length > 0 && picked.includes(jointOfTriangle(part, tri)));
          place(i3 < 0 ? [pt(i0), pt(i1), pt(i2)] : [pt(i0), pt(i1), pt(i2), pt(i3)], fillOf(on ? lit : rgb, on && own ? 0.85 : shade), o.model ? 3 : 9, 0, layer);
        }
      }
    }
    const kept = hideCovered(faces, w, h).sort((a, b) => a.layer - b.layer || b.key - a.key);
    const out = [groundText(ix, lens, opts), '<g stroke-width="0.7" stroke-linejoin="bevel">'];
    let d = [];
    kept.forEach((f, i) => { d.push(facePath(f.xy)); if (kept[i + 1]?.fill !== f.fill) { out.push(`<path fill="${f.fill}" stroke="${f.fill}" d="${d.join('')}"/>`); d = []; } });
    // 이웃한 면 사이의 틈이 보이지 않게 같은 색의 가는 선을 두른다
    out.push('</g>');
    if (opts.skeleton || opts.labels || (hi && hi.joints.length)) out.push(bonesText(ix, world, lens, opts));
    return { body: out.join(''), triangles: total, faces: kept.length, boxes: list.filter((x) => x.model && x.level === BOXES).length, left };
  };
  /** 바닥(y 0): 옅은 면과 격자. 카메라가 바닥 아래면 그리지 않는다. */
  const groundText = (ix, lens, opts) => {
    const { eye, forward } = lens.frame;
    if (!ix.scene.floor || opts.ids || eye[1] <= 0.01) return '';
    const bg = ix.scene.background;
    const ink = rgbOf(bg).reduce((a, b) => a + b, 0) < 330 ? '#ffffff' : '#000000';
    const at = (v) => toScreen(lens, v).map((x) => n1(clamp(x, -1e6, 1e6))).join(' ');
    const near = (a, b) => { const m = mix3(a, b, (NEAR - a[2]) / (b[2] - a[2])); m[2] = NEAR; return m; };
    const R = max(60, eye[1] * 60);
    const v = [[-R, R], [R, R], [R, -R], [-R, -R]].map(([x, z]) => mPoint(lens.m, [eye[0] + x, 0, eye[2] + z]));
    const cut = [];
    v.forEach((a, i) => { const b = v[(i + 1) % 4]; if (a[2] >= NEAR) cut.push(a); if ((a[2] >= NEAR) !== (b[2] >= NEAR)) cut.push(near(a, b)); });
    let out = cut.length > 2 ? `<path fill="${mixHex(bg, ink, 0.045)}" d="M${cut.map(at).join(' ')}z"/>` : '';
    // 격자의 가운데는 카메라가 바닥을 보는 곳이고, 멀리서 볼수록 칸이 크다
    const look = min(60, forward[1] < -0.02 ? eye[1] / -forward[1] : 60);
    const step = [0.5, 1, 2, 5, 10].find((s) => s * 12 >= look) ?? 10;
    const n = 12;
    const ox = round((eye[0] + forward[0] * look) / step) * step;
    const oz = round((eye[2] + forward[2] * look) / step) * step;
    const line = [];
    const seg = (a, b) => {
      let p = mPoint(lens.m, a); let q = mPoint(lens.m, b);
      if (p[2] < NEAR && q[2] < NEAR) return;
      if (p[2] < NEAR) p = near(p, q); else if (q[2] < NEAR) q = near(p, q);
      line.push(`M${at(p)} ${at(q)}`);
    };
    for (let i = -n; i <= n; i += 1) { seg([ox + i * step, 0, oz - n * step], [ox + i * step, 0, oz + n * step]); seg([ox - n * step, 0, oz + i * step], [ox + n * step, 0, oz + i * step]); }
    if (line.length) out += `<path fill="none" stroke="${mixHex(bg, ink, 0.13)}" stroke-width="${n1(max(0.5, lens.w / 1400))}" d="${line.join('')}"/>`;
    return out;
  };
  /** 뼈를 선으로, 관절을 점으로, 이름을 글자로. */
  const bonesText = (ix, world, lens, opts) => {
    const s = max(0.6, lens.w / 1000);
    const line = []; const dots = []; const picks = []; const names = [];
    const chosen = new Set((opts.highlight?.joints ?? []).map(([c, j]) => `${c} ${j}`));
    for (const c of ix.characters.values()) {
      if (world.hidden.has(c.id)) continue;
      const pts = world.characters.get(c.id).W.map((m) => project(lens, mPos(m)));
      jointTree(ix, c.id).forEach((j, i) => {
        const p = pts[i];
        if (!p) return;
        const q = j.parent < 0 ? null : pts[j.parent];
        if (opts.skeleton && q) line.push(`M${n1(q[0])} ${n1(q[1])} ${n1(p[0])} ${n1(p[1])}`);
        const on = chosen.has(`${c.id} ${j.key}`);
        if (opts.skeleton || on) (on ? picks : dots).push(`<circle cx="${n1(p[0])}" cy="${n1(p[1])}" r="${n1((on ? 6 : 3.2) * s)}"/>`);
        if (opts.labels) names.push(`<text x="${n1(p[0] + 5 * s)}" y="${n1(p[1] - 4 * s)}">${xml(j.key)}</text>`);
      });
    }
    const path = (color, width) => `<path fill="none" stroke="${color}" stroke-width="${n1(width * s)}" stroke-linecap="round" d="${line.join('')}"/>`;
    let out = line.length ? path('#ffffff', 4) + path('#c2185b', 2) : '';
    if (dots.length) out += `<g fill="#ffffff" stroke="#c2185b" stroke-width="${n1(1.6 * s)}">${dots.join('')}</g>`;
    if (picks.length) out += `<g fill="${PICK}" stroke="#ffffff" stroke-width="${n1(2 * s)}">${picks.join('')}</g>`;
    if (names.length) out += `<g font-family="Arial, sans-serif" font-size="${n1(12 * s)}" fill="#20242a" stroke="#ffffff" stroke-width="${n1(3 * s)}" stroke-linejoin="round" paint-order="stroke">${names.join('')}</g>`;
    return out;
  };

  return Object.freeze({
    EASES, PRESETS, PROPORTIONS, RANGE, MAX_TRIANGLES, ASPECT, DEFAULT_CAMERA, DEFAULT_LIGHT, DEFAULT_SCENE,
    clamp, rnd, rnd3, add, sub, mulS, dot, cross, len, unit, mix3,
    qMul, qInv, qAxis, qRot, qFrom, qEuler, qAngle, slerp, wrap, angles, anglesOf, mMul, mFrom, mPoint, mInv, mPos, mSplit,
    standardOf, fromWords, toWords, outOfRange, proportionsOf, mannequinJoints, mannequinParts, shapeMesh, shapeBox, unionBox, pointsBox,
    packPart, unpackPart, measurePart, meshDigest, MESH_FORMAT, meshFile, fileMesh,
    index, jointTree, jointIndex, bodyParts, modelOf, modelParts, trianglesIn, trackAt, poseAt, jointsAt, propAt, characterWorld, worldAt, jointPos, placePoints, trianglesAt, jointOfTriangle, hullPoints, boundsOf,
    fovOfLens, lensOfFov, eyeOf, orbitOf, cameraAt, cameraFrame, shotCamera, lensOf, project, shows, inFrame, presetCamera,
    reach, overlaps, lowest, nearestOn, mixHex, xml, paint,
  });
})();
// draw:end
export { TD };
