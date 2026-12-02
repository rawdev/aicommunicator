// 어느 순간의 값을 구하는 계산(docs/ko/plugins/animation.md 4절, 8절). 키프레임 사이의 값, 변하는 방식의 곡선, 배치 행렬이다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(읽기, 선택 설명, 출력)와 화면(ui/index.html 의 재생)이 같은 글을 쓴다.
// build.mjs 가 아래 "motion:begin" 과 "motion:end" 사이를 화면 파일의 같은 표시 사이에 넣고, logic.test.ts 가 둘이 같은지 본다.
// 그래서 사람이 화면에서 멈춰 본 순간과 AI 가 읽은 값이 같다. 시각, 난수, 전역 상태를 쓰지 않는다.

// motion:begin
const MO_PROPS = ['move', 'rotate', 'scale', 'opacity', 'fill', 'stroke'];
const MO_EASES = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'];
// CSS 의 같은 이름과 같은 곡선이다(cubic-bezier 의 조절점). 저장한 파일의 재생과 맞추려는 것이다
const MO_BEZIER = { 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };

/** (0,0) 에서 (1,1) 로 가는 3차 곡선에서 가로가 x 인 곳의 세로. 가로가 늘기만 하는 곡선이라 반씩 좁혀 찾는다. */
function moBezier(x1, y1, x2, y2, x) {
  const at = (a, b, u) => 3 * (1 - u) * (1 - u) * u * a + 3 * (1 - u) * u * u * b + u * u * u;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

/** 변하는 방식의 이름과 흐른 비율(0~1)에서 값이 변한 비율(0~1). hold 는 끝에 닿기 전까지 0 이다. */
function moEase(name, u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (name === 'hold') return 0;
  const b = MO_BEZIER[name];
  return b ? moBezier(b[0], b[1], b[2], b[3], u) : u;
}

/** #rgb 나 #rrggbb 를 [r, g, b] 로. 뒤의 투명도 두 자는 읽지 않는다. */
function moRgb(c) {
  const h = c.length === 4 ? c[1] + c[1] + c[2] + c[2] + c[3] + c[3] : c.slice(1, 7);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function moHex(rgb) {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

/** 두 값 사이. e 는 변한 비율이다. 색은 빨강, 초록, 파랑을 따로 잇는다. */
function moMix(prop, a, b, e) {
  if (e <= 0) return a;
  if (e >= 1) return b;
  if (prop === 'move' || prop === 'scale') return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
  if (prop === 'fill' || prop === 'stroke') {
    const x = moRgb(a);
    const y = moRgb(b);
    return moHex([x[0] + (y[0] - x[0]) * e, x[1] + (y[1] - x[1]) * e, x[2] + (y[2] - x[2]) * e]);
  }
  return a + (b - a) * e;
}

/**
 * 한 속성의 키프레임(시각 차례)에서 t 초의 값. 첫 키프레임 앞은 첫 값, 마지막 뒤는 마지막 값, 사이는 앞 키프레임의 ease 로 변한다.
 * 키프레임이 없으면 undefined 다.
 */
function moValueAt(prop, keys, t) {
  if (!keys || keys.length === 0) return undefined;
  if (t <= keys[0].t) return keys[0].value;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.value;
  let i = 0;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i += 1;
  const a = keys[i];
  const b = keys[i + 1];
  return moMix(prop, a.value, b.value, moEase(a.ease, (t - a.t) / (b.t - a.t)));
}

/**
 * 부품의 t 초의 상태. part 는 { place, opacity, fill, stroke } 이고(묶음에는 색이 없다) tracks 는 속성 이름에서 키프레임 목록으로다.
 * 키프레임이 없는 속성은 부품에 적힌 값이다.
 */
function moStateAt(part, tracks, t) {
  const pick = (prop, base) => {
    const v = tracks ? moValueAt(prop, tracks[prop], t) : undefined;
    return v === undefined ? base : v;
  };
  return {
    move: pick('move', part.place.move),
    rotate: pick('rotate', part.place.rotate),
    scale: pick('scale', part.place.scale),
    pivot: part.place.pivot,
    opacity: pick('opacity', part.opacity),
    fill: pick('fill', part.fill === undefined ? null : part.fill),
    stroke: pick('stroke', part.stroke === undefined ? null : part.stroke),
  };
}

/** 상태의 배치를 행렬 [a, b, c, d, e, f] 로. 옮김(기준점으로 옮김(돌림(크기(기준점을 원점으로 옮김(점))))) 이다. */
function moMatrix(st) {
  const p = st.pivot || [0, 0];
  const r = (st.rotate * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const a = cos * st.scale[0];
  const b = sin * st.scale[0];
  const c = -sin * st.scale[1];
  const d = cos * st.scale[1];
  return [a, b, c, d, p[0] + st.move[0] - (a * p[0] + c * p[1]), p[1] + st.move[1] - (b * p[0] + d * p[1])];
}

function moMul(m, k) {
  return [m[0] * k[0] + m[2] * k[1], m[1] * k[0] + m[3] * k[1], m[0] * k[2] + m[2] * k[3], m[1] * k[2] + m[3] * k[3], m[0] * k[4] + m[2] * k[5] + m[4], m[1] * k[4] + m[3] * k[5] + m[5]];
}
// motion:end

export { MO_PROPS, MO_EASES, MO_BEZIER, moEase, moRgb, moHex, moMix, moValueAt, moStateAt, moMatrix, moMul };
