// 동영상의 장면을 합성하는 계산(docs/ko/plugins/video.md 3절). 어느 순간에 무엇이 어디에 어떻게 보이고 들리는지를 구한다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(AI 가 읽는 글과 SVG 그림)와 화면(ui/index.html 의 미리 보기와 정지 장면)이 같은 글을 쓴다.
// build.mjs 가 아래 "compose:begin" 과 "compose:end" 사이를 화면 파일의 같은 표시 사이에 넣고, 시험이 둘이 같은지 본다.
// 그래서 사람이 화면에서 멈춰 본 장면과 AI 가 읽은 값이 같다. 시각, 난수, 전역 상태를 쓰지 않는다.
//
// 합성할 작업(cp)의 모양은 compose.d.ts 의 ComposeProject 다. 논리의 model.ts 가 record 에서 만들고, project 의 json 으로 화면에 간다.
// 시각은 초다. 완성 영상의 장면 k 는 k / fps 초이고, 원본의 장면을 고를 때는 원본의 장면 한가운데를 찾는다(원본 fps 를 알 때).

// compose:begin
const VC_VERSION = 1;
const VC_EASES = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'];
// 애니메이션 플러그인과 같은 곡선이다(CSS 의 같은 이름의 cubic-bezier 조절점)
const VC_BEZIER = { 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };
const VC_CLIP_PROPS = ['x', 'y', 'scale', 'rotate', 'opacity', 'crop', 'volume'];
const VC_EFFECT_PROPS = ['amount', 'region'];
const VC_EFFECTS = ['brightness', 'contrast', 'saturation', 'blur', 'mosaic', 'grayscale'];
const VC_TRANSITIONS = ['crossfade', 'fade-black', 'fade-white', 'slide-left', 'slide-right', 'slide-up', 'slide-down', 'wipe-left', 'wipe-right'];
const VC_FITS = ['contain', 'cover', 'none'];
const VC_SHAPES = ['rect', 'ellipse'];
// 같은 줄의 두 클립은 사이가 이만큼(초) 안이면 맞닿았다고 본다. 시각은 1ms 로 반올림해 적으므로 반올림 차이를 넘긴다
const VC_TOUCH = 0.0015;
const VC_EPS = 1e-6;
// 글자 클립의 한 줄 높이(글자 크기에 곱한다)와 글자 폭의 어림(SVG 와 가리키기에서 글자를 재지 못할 때)
const VC_LINE = 1.25;
const VC_CHAR = 0.55;

const vcR3 = (v) => { const r = Math.round(v * 1000) / 1000; return r === 0 ? 0 : r; };
const vcR4 = (v) => { const r = Math.round(v * 10000) / 10000; return r === 0 ? 0 : r; };
const vcClamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** (0,0) 에서 (1,1) 로 가는 3차 곡선에서 가로가 x 인 곳의 세로. 가로가 늘기만 하는 곡선이라 반씩 좁혀 찾는다. */
function vcBezier(x1, y1, x2, y2, x) {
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
function vcEase(name, u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (name === 'hold') return 0;
  const b = VC_BEZIER[name];
  return b ? vcBezier(b[0], b[1], b[2], b[3], u) : u;
}

/** 두 값 사이. e 는 변한 비율이다. 잘라 내기는 네 변을 따로, 영역은 x, y, w, h 를 따로 잇고 모양은 앞의 것을 쓴다. 영역이 null 이면 건너뛴다. */
function vcMix(prop, a, b, e) {
  if (e <= 0) return a;
  if (e >= 1) return b;
  if (prop === 'crop') return { left: a.left + (b.left - a.left) * e, top: a.top + (b.top - a.top) * e, right: a.right + (b.right - a.right) * e, bottom: a.bottom + (b.bottom - a.bottom) * e };
  if (prop === 'region') {
    if (!a || !b) return a;
    return { shape: a.shape, x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, w: a.w + (b.w - a.w) * e, h: a.h + (b.h - a.h) * e };
  }
  return a + (b - a) * e;
}

/**
 * 한 속성의 키프레임(시각 차례)에서 t 초의 값. 첫 키프레임 앞은 첫 값, 마지막 뒤는 마지막 값, 사이는 앞 키프레임의 ease 로 변한다
 * (애니메이션 플러그인과 같은 규칙). 키프레임이 없으면 undefined 다. t 는 클립 안의 초다.
 */
function vcValueAt(prop, keys, t) {
  if (!keys || keys.length === 0) return undefined;
  if (t <= keys[0].t) return keys[0].value;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.value;
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  return vcMix(prop, a.value, b.value, vcEase(a.ease, (t - a.t) / (b.t - a.t)));
}

// ---- 시각과 장면 번호 ----

/**
 * 시각 t 가 든 장면의 번호(0 부터). 시각은 1ms 로 반올림해 적으므로 장면 k 의 시작은 vcR3(k / fps) 다(30 fps 의 장면 31 은 1.033초).
 * 그래서 그 반올림한 시작과 같거나 뒤면 그 장면으로 본다.
 */
function vcFrameOf(t, fps) {
  let k = Math.floor(t * fps + VC_EPS);
  if (vcR3((k + 1) / fps) <= t + 1e-9) k += 1;
  return k;
}
/** 장면 k 가 시작하는 시각(1ms 로 반올림). */
function vcFrameTime(k, fps) {
  return vcR3(k / fps);
}
/** 시각을 그 장면의 시작으로 맞춘다. */
function vcSnap(t, fps) {
  return vcFrameTime(Math.max(0, vcFrameOf(t, fps)), fps);
}
/** 시간 표기 HH:MM:SS.FF. 마지막 FF 는 그 초 안의 장면 번호다. fps 가 정수가 아니어도(29.97) 초마다 0 부터 센다. */
function vcTimecode(t, fps) {
  const k = Math.max(0, vcFrameOf(t, fps));
  const s = Math.floor(k / fps + 1e-9);
  const ff = Math.max(0, k - Math.ceil(s * fps - 1e-9));
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(s % 60)}.${p2(ff)}`;
}

// ---- 클립의 시간 ----

/** 클립이 완성 영상에서 차지하는 길이(초). (out - in) / speed. */
function vcClipLength(c) {
  return (c.out - c.in) / c.speed;
}
function vcClipEnd(c) {
  return c.start + vcClipLength(c);
}
/** 완성 영상의 길이: 모든 클립의 끝 가운데 가장 늦은 것. 빈 작업은 0 이다. */
function vcTimelineLength(cp) {
  let end = 0;
  for (const c of cp.clips) end = Math.max(end, vcClipEnd(c));
  return vcR3(end);
}

/**
 * 원본에서 쓸 수 있는 시간. 원본의 길이를 알면 0 부터 길이까지, 모르면 클립의 in 부터 out 까지다(넘는 곳은 끝 장면을 멈춰 보인다).
 * 그림과 글자는 시간이 없으므로 null 이다.
 */
function vcSourceSpan(cp, clip) {
  const src = clip.source ? cp.sources[clip.source] : null;
  if (!src || src.kind === 'image') return null;
  const meta = src.meta;
  if (meta && typeof meta.duration === 'number' && meta.duration > 0) return { lo: 0, hi: meta.duration, fps: typeof meta.fps === 'number' && meta.fps > 0 ? meta.fps : null, known: true };
  return { lo: clip.in, hi: clip.out, fps: null, known: false };
}

/**
 * 클립 안의 시각 u(초, 장면 전환에서는 0 보다 앞이거나 길이 뒤일 수 있다)에 보이는 원본의 시각.
 * - freeze 가 있으면 그 시각에 멈춘다. reverse 면 out 에서 거꾸로 간다.
 * - 원본 fps 를 알면 그 장면의 한가운데 시각을 낸다(그 장면이 확실히 보이게).
 * - 원본에 남은 장면이 모자라면(장면 전환이 원본의 처음 앞이나 끝 뒤를 쓸 때) 끝 장면에 멈추고 held 를 참으로 둔다.
 * raw 는 반올림하지 않은 시각이다(소리를 맞출 때 쓴다).
 */
function vcSourceTime(cp, clip, u) {
  const span = vcSourceSpan(cp, clip);
  if (!span) return { time: null, raw: null, held: false };
  let raw;
  if (clip.freeze !== null && clip.freeze !== undefined) raw = clip.freeze;
  else if (clip.reverse) raw = clip.out - u * clip.speed - 1e-4;
  else raw = clip.in + u * clip.speed;
  const fps = span.fps;
  const tol = fps ? 0.5 / fps : 0.001;
  const held = !(clip.freeze !== null && clip.freeze !== undefined) && (raw < span.lo - tol || raw > span.hi + tol);
  let time;
  if (fps) {
    const lastK = Math.max(0, Math.ceil(span.hi * fps - VC_EPS) - 1);
    const firstK = Math.max(0, vcFrameOf(span.lo, fps));
    const k = vcClamp(vcFrameOf(raw, fps), firstK, Math.max(firstK, lastK));
    time = (k + 0.5) / fps;
  } else time = vcClamp(raw, span.lo, Math.max(span.lo, span.hi - 0.001));
  return { time: vcR4(time), raw: vcClamp(raw, span.lo, span.hi), held };
}

/** 화면과 소리가 서서히 나타나고 사라지는 비율(0~1). */
function vcFade(clip, u, len) {
  let f = 1;
  if (clip.fadeIn > 0 && u < clip.fadeIn) f = Math.max(0, u / clip.fadeIn);
  if (clip.fadeOut > 0 && u > len - clip.fadeOut) f = Math.min(f, Math.max(0, (len - u) / clip.fadeOut));
  return f;
}

// ---- 줄, 클립, 장면 전환의 색인 ----

/**
 * 장면 전환이 지금 쓰이지 않는 까닭. 두 클립이 같은 줄에 있고 앞 클립의 끝이 뒤 클립의 시작에 맞닿아야 한다. 없으면 null 이다.
 */
function vcTransitionProblem(tr, a, b) {
  if (!a || !b) return 'one of its clips is gone';
  if (a.track !== b.track) return 'its clips are on different tracks';
  if (Math.abs(vcClipEnd(a) - b.start) > VC_TOUCH) return `its clips no longer touch (${a.id} ends at ${vcR3(vcClipEnd(a))}s, ${b.id} starts at ${vcR3(b.start)}s)`;
  return null;
}

/**
 * 합성에 쓰는 색인. 줄마다 시작 차례의 클립, 클립마다 들어오고 나가는 장면 전환과 그 절반 길이, 쓰이지 않는 장면 전환과 까닭이다.
 * 화면은 같은 작업이면 한 번 만들어 둔다. 논리는 부를 때마다 만든다.
 */
function vcPrepare(cp) {
  const byTrack = new Map();
  for (const t of cp.tracks) byTrack.set(t.id, []);
  const clipById = new Map();
  for (const c of cp.clips) {
    clipById.set(c.id, c);
    if (!byTrack.has(c.track)) byTrack.set(c.track, []);
    byTrack.get(c.track).push(c);
  }
  for (const list of byTrack.values()) list.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tin = new Map();
  const tout = new Map();
  const half = new Map();
  const inactive = [];
  for (const tr of cp.transitions) {
    const a = clipById.get(tr.before);
    const b = clipById.get(tr.after);
    const why = vcTransitionProblem(tr, a, b);
    if (why || tout.has(a.id) || tin.has(b.id)) {
      inactive.push({ id: tr.id, why: why || 'another transition already uses this cut' });
      continue;
    }
    tout.set(a.id, tr);
    tin.set(b.id, tr);
  }
  // 이음매를 가운데로 두 클립이 반씩 겹친다. 반이 클립보다 길면 클립 길이까지로 줄인다(논리가 그런 값을 막지만 그려지게 둔다)
  for (const tr of tout.values()) {
    const a = clipById.get(tr.before);
    const b = clipById.get(tr.after);
    half.set(tr.id, Math.max(0, Math.min(tr.length / 2, vcClipLength(a), vcClipLength(b))));
  }
  return { byTrack, clipById, tin, tout, half, inactive };
}

/**
 * 시각 t 에 클립이 보이는지. 보이면 클립 안의 시각 u, 길이, 장면 전환({ id, kind, role: 'in' | 'out', p })을 낸다.
 * 장면 전환이 있으면 앞 클립은 끝 뒤로, 뒤 클립은 시작 앞으로 절반만큼 늘어난다.
 */
function vcVisible(clip, t, ix) {
  const len = vcClipLength(clip);
  const s = clip.start;
  const e = s + len;
  const tIn = ix.tin.get(clip.id);
  const tOut = ix.tout.get(clip.id);
  const hIn = tIn ? ix.half.get(tIn.id) : 0;
  const hOut = tOut ? ix.half.get(tOut.id) : 0;
  if (t < s - hIn - VC_EPS || t >= e + hOut - VC_EPS) return null;
  let tr = null;
  if (tIn && hIn > 0 && t < s + hIn - VC_EPS) tr = { id: tIn.id, kind: tIn.kind, role: 'in', p: vcClamp((t - (s - hIn)) / (2 * hIn), 0, 1) };
  else if (tOut && hOut > 0 && t >= e - hOut - VC_EPS) tr = { id: tOut.id, kind: tOut.kind, role: 'out', p: vcClamp((t - (e - hOut)) / (2 * hOut), 0, 1) };
  return { u: t - s, len, tr };
}

// ---- 한 순간의 장면 ----

/** 클립의 기본 모양. 저장된 값이 빠졌어도 그려지게 채운다. x, y 가 null 이면 완성 화면의 가운데다. */
function vcTransform(cp, tf) {
  const t = tf || {};
  return {
    x: typeof t.x === 'number' ? t.x : cp.width / 2,
    y: typeof t.y === 'number' ? t.y : cp.height / 2,
    scale: typeof t.scale === 'number' ? t.scale : 1,
    rotate: typeof t.rotate === 'number' ? t.rotate : 0,
    opacity: typeof t.opacity === 'number' ? t.opacity : 1,
    crop: t.crop ? { left: t.crop.left || 0, top: t.crop.top || 0, right: t.crop.right || 0, bottom: t.crop.bottom || 0 } : { left: 0, top: 0, right: 0, bottom: 0 },
    fit: VC_FITS.includes(t.fit) ? t.fit : 'contain',
  };
}

/** 글자 클립의 모양을 채운다. width 가 null 이면 완성 화면 폭의 90% 다. */
function vcTextStyle(cp, s) {
  const x = s || {};
  return {
    value: typeof x.value === 'string' ? x.value : '',
    font: typeof x.font === 'string' && x.font ? x.font : 'sans-serif',
    size: typeof x.size === 'number' ? x.size : 48,
    weight: typeof x.weight === 'number' ? x.weight : 600,
    italic: Boolean(x.italic),
    color: typeof x.color === 'string' ? x.color : '#ffffff',
    stroke: x.stroke || null,
    shadow: x.shadow || null,
    box: x.box || null,
    align: x.align === 'left' || x.align === 'right' ? x.align : 'center',
    width: typeof x.width === 'number' ? x.width : Math.round(cp.width * 0.9),
  };
}

/** 장면 전환이 그 클립에 주는 것: 보이는지, 밀림(offset), 닦아 내기(wipe, 완성 화면의 픽셀), 물들임(tint), 투명도 배수. */
function vcTransitionLook(tr, W, H) {
  const out = tr.role === 'out';
  const p = tr.p;
  const look = { show: true, offset: { x: 0, y: 0 }, wipe: null, tint: null, alpha: 1 };
  switch (tr.kind) {
    case 'crossfade': if (!out) look.alpha = p; break;
    case 'fade-black':
    case 'fade-white':
      look.show = out ? p < 0.5 : p >= 0.5;
      look.tint = { color: tr.kind === 'fade-black' ? '#000000' : '#ffffff', amount: vcR4(out ? Math.min(1, 2 * p) : Math.min(1, 2 * (1 - p))) };
      break;
    case 'slide-left': look.offset.x = out ? -p * W : (1 - p) * W; break;
    case 'slide-right': look.offset.x = out ? p * W : -(1 - p) * W; break;
    case 'slide-up': look.offset.y = out ? -p * H : (1 - p) * H; break;
    case 'slide-down': look.offset.y = out ? p * H : -(1 - p) * H; break;
    case 'wipe-left': if (!out) look.wipe = { x: (1 - p) * W, y: 0, w: p * W, h: H }; break;
    case 'wipe-right': if (!out) look.wipe = { x: 0, y: 0, w: p * W, h: H }; break;
    default: break;
  }
  look.offset = { x: vcR3(look.offset.x), y: vcR3(look.offset.y) };
  if (look.wipe) look.wipe = { x: vcR3(look.wipe.x), y: 0, w: vcR3(look.wipe.w), h: H };
  return look;
}

/** 클립 하나가 그 순간 그려지는 모양. 보이지 않으면(장면 전환의 반대쪽 절반) null 이다. */
function vcItem(cp, ix, track, clip, vis) {
  const W = cp.width;
  const H = cp.height;
  const keys = (cp.keys && cp.keys[clip.id]) || {};
  const tf = vcTransform(cp, clip.transform);
  const u = vis.u;
  const val = (prop, base) => { const v = vcValueAt(prop, keys[prop], u); return v === undefined ? base : v; };
  let opacity = vcClamp(val('opacity', tf.opacity), 0, 1) * vcFade(clip, u, vis.len);
  let offset = { x: 0, y: 0 };
  let wipe = null;
  let tint = null;
  let transition = null;
  if (vis.tr) {
    const look = vcTransitionLook(vis.tr, W, H);
    if (!look.show) return null;
    opacity *= look.alpha;
    offset = look.offset;
    wipe = look.wipe;
    tint = look.tint;
    transition = { id: vis.tr.id, kind: vis.tr.kind, role: vis.tr.role, p: vcR4(vis.tr.p) };
  }
  const item = {
    type: clip.source ? 'media' : 'text',
    clip: clip.id,
    track: track.id,
    u: vcR4(u),
    x: vcR3(val('x', tf.x)),
    y: vcR3(val('y', tf.y)),
    scale: vcR4(Math.max(0, val('scale', tf.scale))),
    rotate: vcR3(val('rotate', tf.rotate)),
    opacity: vcR4(vcClamp(opacity, 0, 1)),
    transition,
    offset,
    wipe,
    tint,
    effects: ((cp.effects && cp.effects[clip.id]) || []).map((fx) => {
      const fk = (cp.keys && cp.keys[fx.id]) || {};
      const amount = vcValueAt('amount', fk.amount, u);
      const region = vcValueAt('region', fk.region, u);
      const r = region === undefined ? fx.region : region;
      return { id: fx.id, kind: fx.kind, amount: vcR4(amount === undefined ? fx.amount : amount), region: r ? { shape: r.shape, x: vcR3(r.x), y: vcR3(r.y), w: vcR3(r.w), h: vcR3(r.h) } : null };
    }),
  };
  if (!clip.source) {
    item.text = vcTextStyle(cp, clip.text);
    // 글자 클립은 검게나 희게 물들이지 않고 그만큼 옅어진다
    if (tint) {
      item.opacity = vcR4(vcClamp(opacity * (1 - tint.amount), 0, 1));
      item.tint = null;
    }
    return item;
  }
  const src = cp.sources[clip.source] || null;
  const meta = src ? src.meta : null;
  const sw = meta && meta.width > 0 ? meta.width : W;
  const sh = meta && meta.height > 0 ? meta.height : H;
  const c0 = val('crop', tf.crop);
  const crop = {
    left: vcClamp(vcR3(c0.left), 0, sw - 1),
    top: vcClamp(vcR3(c0.top), 0, sh - 1),
    right: vcClamp(vcR3(c0.right), 0, sw - 1),
    bottom: vcClamp(vcR3(c0.bottom), 0, sh - 1),
  };
  const cw = Math.max(1, sw - crop.left - crop.right);
  const ch = Math.max(1, sh - crop.top - crop.bottom);
  const s0 = tf.fit === 'contain' ? Math.min(W / cw, H / ch) : tf.fit === 'cover' ? Math.max(W / cw, H / ch) : 1;
  const st = vcSourceTime(cp, clip, u);
  item.source = clip.source;
  item.file = src ? src.file : null;
  item.sourceKind = src ? src.kind : null;
  item.time = st.time;
  item.held = st.held;
  item.crop = crop;
  item.fit = tf.fit;
  item.srcW = sw;
  item.srcH = sh;
  item.sizeKnown = Boolean(meta && meta.width > 0 && meta.height > 0);
  item.w = vcR3(cw * s0 * item.scale);
  item.h = vcR3(ch * s0 * item.scale);
  return item;
}

/**
 * 완성 영상의 시각 t 에 보이는 것(장면). 아래 줄부터 위 줄 차례로 클립마다 그리는 모양을 낸다(items). 같은 줄에서 장면 전환 중이면 앞 클립이
 * 먼저다. 소리 줄과 숨긴 줄은 넣지 않는다. ix 는 vcPrepare 의 색인이고 없으면 만든다. 화면은 이 목록을 drawFrame 으로 그린다.
 */
function composeAt(cp, t, ix) {
  const index = ix || vcPrepare(cp);
  const items = [];
  for (const track of cp.tracks) {
    if (track.kind === 'audio' || track.hidden) continue;
    for (const clip of index.byTrack.get(track.id) || []) {
      if (track.kind === 'text' && clip.source) continue;
      const vis = vcVisible(clip, t, index);
      if (!vis) continue;
      const item = vcItem(cp, index, track, clip, vis);
      if (item) items.push(item);
    }
  }
  return { t: vcR4(t), frame: vcFrameOf(t, cp.fps), width: cp.width, height: cp.height, background: cp.background, items };
}

/**
 * 시각 t 에 들리는 것. 소리가 있는(또는 아직 모르는) 원본을 쓴 클립마다 원본의 시각과 소리 크기다. 끈 줄과 끈 클립, 멈춘 클립(freeze),
 * 거꾸로 가는 클립(reverse), 원본이 모자라 멈춘 곳은 소리를 내지 않는다. 크기는 줄 크기 x 클립 크기(키프레임) x 서서히 나타남과 사라짐이고,
 * 장면 전환 동안은 앞 클립이 줄고 뒤 클립이 커진다.
 */
function audioAt(cp, t, ix) {
  const index = ix || vcPrepare(cp);
  const out = [];
  for (const track of cp.tracks) {
    if (track.kind === 'text' || track.muted) continue;
    for (const clip of index.byTrack.get(track.id) || []) {
      if (!clip.source || clip.muted || clip.reverse || (clip.freeze !== null && clip.freeze !== undefined)) continue;
      const src = cp.sources[clip.source];
      if (!src || src.kind === 'image' || (src.meta && src.meta.hasAudio === false)) continue;
      const vis = vcVisible(clip, t, index);
      if (!vis) continue;
      const st = vcSourceTime(cp, clip, vis.u);
      if (st.held) continue;
      const keys = (cp.keys && cp.keys[clip.id]) || {};
      const kv = vcValueAt('volume', keys.volume, vis.u);
      let volume = (typeof track.volume === 'number' ? track.volume : 1) * (kv === undefined ? clip.volume : kv) * vcFade(clip, vis.u, vis.len);
      if (vis.tr) volume *= vis.tr.role === 'out' ? 1 - vis.tr.p : vis.tr.p;
      if (!(volume > 0)) continue;
      out.push({ clip: clip.id, track: track.id, source: clip.source, time: vcR4(st.raw), speed: clip.speed, volume: vcR4(volume) });
    }
  }
  return out;
}

// ---- 가리킨 곳 ----

/** 장면의 한 항목이 완성 화면에서 차지하는 상자(밀림을 넣은 가운데, 폭, 높이, 돌림). 글자는 글자를 재지 않고 어림한다. */
function vcItemBox(item) {
  if (item.type === 'text') {
    const s = item.text;
    const lines = s.value.split('\n');
    const longest = lines.reduce((a, l) => Math.max(a, l.length), 0);
    const w = Math.min(s.width, longest * s.size * VC_CHAR) * item.scale;
    const h = lines.length * s.size * VC_LINE * item.scale;
    return { cx: item.x + item.offset.x, cy: item.y + item.offset.y, w, h, rotate: item.rotate };
  }
  return { cx: item.x + item.offset.x, cy: item.y + item.offset.y, w: item.w, h: item.h, rotate: item.rotate };
}

/** 완성 화면의 점(x, y)이 항목 안의 어디인지. 상자 안의 비율(fx, fy 는 0~1), 안에 드는지, 미디어면 원본의 픽셀(sx, sy)이다. */
function vcToSource(item, x, y) {
  const b = vcItemBox(item);
  const r = (-b.rotate * Math.PI) / 180;
  const dx = x - b.cx;
  const dy = y - b.cy;
  const lx = dx * Math.cos(r) - dy * Math.sin(r);
  const ly = dx * Math.sin(r) + dy * Math.cos(r);
  const fx = b.w > 0 ? lx / b.w + 0.5 : 0;
  const fy = b.h > 0 ? ly / b.h + 0.5 : 0;
  const inside = fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1;
  if (item.type !== 'media') return { fx: vcR4(fx), fy: vcR4(fy), inside };
  const cw = item.srcW - item.crop.left - item.crop.right;
  const ch = item.srcH - item.crop.top - item.crop.bottom;
  return { fx: vcR4(fx), fy: vcR4(fy), inside, sx: vcR3(item.crop.left + fx * cw), sy: vcR3(item.crop.top + fy * ch) };
}

/** 완성 화면의 점 아래 가장 위의 항목(없으면 null). 닦아 내기로 가려진 곳과 투명한 항목은 건너뛴다. */
function vcItemAt(scene, x, y) {
  for (let i = scene.items.length - 1; i >= 0; i -= 1) {
    const it = scene.items[i];
    if (it.opacity <= 0) continue;
    if (it.wipe && !(x >= it.wipe.x && x <= it.wipe.x + it.wipe.w && y >= it.wipe.y && y <= it.wipe.y + it.wipe.h)) continue;
    if (vcToSource(it, x, y).inside) return it;
  }
  return null;
}

// ---- 지문 ----

/**
 * 글의 FNV-1a 32비트 지문(16진수 여덟 자리). 고리 안에서는 부호 있는 32비트로 두고 끝에서 한 번만 부호 없는 값으로 바꾼다(2^32 로 나눈 나머지는
 * 같다). 격리 실행기에서 편집 전체의 지문(vcRenderDigest)을 구할 때 고리 한 번의 일이 줄어 빨라진다.
 */
function vcHash(text) {
  let h = 0x811c9dc5 | 0;
  for (let i = 0, n = text.length; i < n; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 한 순간의 지문. 그 순간의 장면(그리는 값 모두)으로 구하므로 그 순간과 상관없는 편집은 지문을 바꾸지 않는다. */
function vcSceneDigest(scene) {
  const items = scene.items.map((it) => { const { u: _u, ...rest } = it; return rest; });
  return vcHash(JSON.stringify([VC_VERSION, scene.width, scene.height, scene.background, items]));
}
function vcMomentDigest(cp, t, ix) {
  return vcSceneDigest(composeAt(cp, t, ix));
}

/**
 * 완성 mp4 의 지문에 넣는 객체 칸의 이름과 차례(글자 모양, 잘라 내기, 영역, 원본의 알아낸 값). JSON.stringify 에 목록으로 주면 모든 깊이의 객체가
 * 이 차례로만 적힌다(record 를 저장했다 읽은 열쇠 차례가 달라도 같은 글). 클립, 놓임, 키프레임, 효과, 장면 전환은 vcRenderDigest 가 칸을 차례로
 * 늘어놓는다(이름을 적지 않아 글이 짧고 지문이 빨리 나온다). 그림이나 소리를 바꾸는 칸을 더하면 두 곳에 더한다. 없는 칸은 지문에 들지 않는다.
 */
const VC_DIGEST_FIELDS = [
  'left', 'top', 'right', 'bottom', 'shape', 'x', 'y', 'w', 'h',
  'value', 'font', 'size', 'weight', 'italic', 'color', 'stroke', 'shadow', 'box', 'align', 'width', 'blur', 'padding',
  'duration', 'height', 'fps', 'hasAudio',
];
const vcById = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** 객체(id 에서 값)를 열쇠 차례의 [열쇠, 값] 목록으로. 열쇠가 record id 라 칸 이름 목록으로는 적지 못한다. */
const vcPairs = (o) => Object.keys(o || {}).sort().map((k) => [k, o[k]]);

/**
 * 완성 mp4 의 지문(4.11절의 render.digest). 완성 영상을 바꾸는 것 모두로 구한다: 완성 설정, 원본의 파일과 화면이 알아낸 값, 줄의 차례와 숨김과 소리,
 * 클립, 키프레임, 효과, 장면 전환. 원본과 줄의 이름처럼 그림과 소리를 바꾸지 않는 것은 넣지 않는다. 표시, 정지 장면, 장면 요청은 작업(cp)에 없다.
 * 논리(완성 파일이 지금 편집과 같은지)와 화면(만들 때의 지문)이 같은 글로 구한다. 격리 실행기에서 빠르게 구하려고 칸을 이름 없이 차례로 적는다.
 */
function vcRenderDigest(cp) {
  const tf = (t) => (t ? [t.x, t.y, t.scale, t.rotate, t.opacity, t.crop, t.fit] : null);
  const sources = vcPairs(cp.sources).map(([id, s]) => [id, s.file, s.kind, s.meta]);
  const tracks = cp.tracks.map((t) => [t.id, t.kind, t.hidden, t.muted, t.volume]);
  const clips = [...cp.clips].sort(vcById).map((c) => [c.id, c.track, c.source, c.start, c.in, c.out, c.speed, c.reverse, c.freeze, tf(c.transform), c.volume, c.muted, c.fadeIn, c.fadeOut, c.text]);
  const keys = vcPairs(cp.keys).map(([target, byProp]) => [target, vcPairs(byProp).map(([prop, list]) => [prop, list.map((k) => [k.t, k.value, k.ease])])]);
  const effects = vcPairs(cp.effects).map(([clip, list]) => [clip, list.map((e) => [e.kind, e.amount, e.region])]);
  const transitions = [...cp.transitions].sort(vcById).map((t) => [t.id, t.before, t.after, t.kind, t.length]);
  return vcHash(JSON.stringify([VC_VERSION, cp.width, cp.height, cp.fps, cp.background, sources, tracks, clips, keys, effects, transitions], VC_DIGEST_FIELDS));
}

// ---- 캔버스에 그리기(화면만 부른다. 논리에는 캔버스가 없다) ----

/** 효과에서 캔버스의 filter 글. 모자이크는 filter 가 아니라 따로 그린다. scale 은 캔버스 픽셀 / 완성 화면 픽셀이다(흐림의 반지름). */
function vcFilter(effects, scale) {
  const parts = [];
  for (const fx of effects) {
    const a = fx.amount;
    if (fx.kind === 'brightness') parts.push(`brightness(${vcR4(Math.max(0, 1 + a))})`);
    else if (fx.kind === 'contrast') parts.push(`contrast(${vcR4(Math.max(0, 1 + a))})`);
    else if (fx.kind === 'saturation') parts.push(`saturate(${vcR4(Math.max(0, 1 + a))})`);
    else if (fx.kind === 'grayscale') parts.push(`grayscale(${vcR4(vcClamp(a, 0, 1))})`);
    else if (fx.kind === 'blur' && a > 0) parts.push(`blur(${vcR3(a * scale)}px)`);
  }
  return parts.join(' ');
}

/** 영역(완성 화면의 픽셀)의 길을 만든다. */
function vcRegionPath(ctx, r) {
  ctx.beginPath();
  if (r.shape === 'ellipse') ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(0.5, Math.abs(r.w / 2)), Math.max(0.5, Math.abs(r.h / 2)), 0, 0, Math.PI * 2);
  else ctx.rect(r.x, r.y, r.w, r.h);
}

/** 글을 폭 안에서 줄로 나눈다. 줄 바꿈 글자를 따르고, 빈칸으로 나누며, 빈칸 없이 긴 말(한국어 문장)은 글자 단위로 나눈다. */
function vcWrap(measure, text, width) {
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const next = line + w;
      if (line === '' || measure(next.trimEnd()) <= width) line = next;
      else {
        out.push(line.trimEnd());
        line = w.trimStart();
      }
      // 한 말이 폭보다 길면 글자 단위로 나눈다
      while (line.length > 1 && measure(line) > width) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > width) cut -= 1;
        out.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** 글꼴 글. 글꼴 이름에는 논리가 받은 글자(영문, 숫자, 빈칸, 쉼표, 따옴표, -)만 있다. */
function vcFont(s) {
  return `${s.italic ? 'italic ' : ''}${s.weight} ${s.size}px ${s.font}`;
}

function vcDrawText(ctx, it) {
  const s = it.text;
  ctx.translate(it.x + it.offset.x, it.y + it.offset.y);
  if (it.rotate) ctx.rotate((it.rotate * Math.PI) / 180);
  if (it.scale !== 1) ctx.scale(it.scale || 0.0001, it.scale || 0.0001);
  ctx.globalAlpha = vcClamp(it.opacity, 0, 1);
  ctx.font = vcFont(s);
  ctx.textBaseline = 'middle';
  ctx.textAlign = s.align;
  const lines = vcWrap((x) => ctx.measureText(x).width, s.value, s.width);
  const lh = s.size * VC_LINE;
  const top = (-lines.length * lh) / 2 + lh / 2;
  const ax = s.align === 'left' ? -s.width / 2 : s.align === 'right' ? s.width / 2 : 0;
  if (s.box) {
    const pad = typeof s.box.padding === 'number' ? s.box.padding : s.size * 0.25;
    ctx.fillStyle = s.box.color;
    lines.forEach((line, i) => {
      const w = ctx.measureText(line).width;
      const x0 = s.align === 'left' ? ax : s.align === 'right' ? ax - w : -w / 2;
      if (w > 0) ctx.fillRect(x0 - pad, top + i * lh - lh / 2, w + pad * 2, lh);
    });
  }
  if (s.shadow) {
    ctx.shadowColor = s.shadow.color;
    ctx.shadowBlur = s.shadow.blur || 0;
    ctx.shadowOffsetX = s.shadow.x || 0;
    ctx.shadowOffsetY = s.shadow.y || 0;
  }
  lines.forEach((line, i) => {
    const y = top + i * lh;
    if (s.stroke && s.stroke.width > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.stroke.width * 2;
      ctx.strokeStyle = s.stroke.color;
      ctx.strokeText(line, ax, y);
    }
    ctx.fillStyle = s.color;
    ctx.fillText(line, ax, y);
  });
}

/**
 * 미디어 항목 하나. img 는 그릴 것(<video>, <img>, 캔버스)이고 없으면 그 자리에 알림을 그린다. 효과는 영역이 없는 것을 함께 걸고, 영역이 있는
 * 것은 그 영역만 잘라 한 번 더 그린다. 모자이크는 작은 캔버스에 줄였다가 늘린다(tools.canvas 가 있을 때).
 */
function vcDrawMedia(ctx, it, img, tools) {
  const scale = typeof tools.scale === 'number' && tools.scale > 0 ? tools.scale : 1;
  const cw = Math.max(1, it.srcW - it.crop.left - it.crop.right);
  const ch = Math.max(1, it.srcH - it.crop.top - it.crop.bottom);
  const place = () => {
    ctx.translate(it.x + it.offset.x, it.y + it.offset.y);
    if (it.rotate) ctx.rotate((it.rotate * Math.PI) / 180);
  };
  const draw = (effects) => {
    ctx.save();
    place();
    if (!img) {
      ctx.fillStyle = 'rgba(128, 128, 128, 0.35)';
      ctx.fillRect(-it.w / 2, -it.h / 2, it.w, it.h);
      ctx.strokeStyle = 'rgba(220, 60, 60, 0.9)';
      ctx.lineWidth = 2 / scale;
      ctx.beginPath();
      ctx.moveTo(-it.w / 2, -it.h / 2);
      ctx.lineTo(it.w / 2, it.h / 2);
      ctx.moveTo(it.w / 2, -it.h / 2);
      ctx.lineTo(-it.w / 2, it.h / 2);
      ctx.stroke();
      const label = typeof tools.label === 'function' ? tools.label(it) : 'missing';
      if (label) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 ${Math.max(10, Math.round(14 / scale))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, 0);
      }
      ctx.restore();
      return;
    }
    const filter = vcFilter(effects, scale);
    let mosaic = null;
    for (const fx of effects) if (fx.kind === 'mosaic' && fx.amount >= 2) mosaic = fx;
    if (filter && 'filter' in ctx) ctx.filter = filter;
    if (mosaic && typeof tools.canvas === 'function') {
      const bw = Math.max(1, Math.round((it.w * scale) / (mosaic.amount * scale)));
      const bh = Math.max(1, Math.round((it.h * scale) / (mosaic.amount * scale)));
      const small = tools.canvas(bw, bh);
      const sc = small.getContext('2d');
      sc.drawImage(img, it.crop.left, it.crop.top, cw, ch, 0, 0, bw, bh);
      const smooth = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, bw, bh, -it.w / 2, -it.h / 2, it.w, it.h);
      ctx.imageSmoothingEnabled = smooth;
    } else ctx.drawImage(img, it.crop.left, it.crop.top, cw, ch, -it.w / 2, -it.h / 2, it.w, it.h);
    ctx.restore();
  };
  ctx.globalAlpha = vcClamp(it.opacity, 0, 1);
  if (ctx.globalAlpha <= 0) return;
  const whole = it.effects.filter((fx) => !fx.region);
  draw(whole);
  if (img) {
    for (const fx of it.effects) {
      if (!fx.region) continue;
      ctx.save();
      vcRegionPath(ctx, fx.region);
      ctx.clip();
      draw([...whole, fx]);
      ctx.restore();
    }
  }
  if (it.tint && it.tint.amount > 0) {
    ctx.save();
    place();
    ctx.globalAlpha = vcClamp(it.tint.amount, 0, 1);
    ctx.fillStyle = it.tint.color;
    ctx.fillRect(-it.w / 2, -it.h / 2, it.w, it.h);
    ctx.restore();
  }
}

/**
 * 장면을 캔버스 2D 에 그린다. ctx 의 지금 변환이 완성 화면의 픽셀을 캔버스로 옮긴다고 본다(미리 보기는 줄여서 부른다).
 * images 는 클립 id 에서 그릴 것(<video>, <img>, 캔버스)으로의 객체이고, 없는 클립은 알림을 그린다. tools 는 { scale, canvas(w, h), label(item) } 이고
 * 모두 고를 수 있다. scale 은 흐림의 반지름에, canvas 는 모자이크에, label 은 알림 글에 쓴다.
 */
function drawFrame(ctx, scene, images, tools) {
  const tl = tools || {};
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.fillStyle = scene.background;
  ctx.fillRect(0, 0, scene.width, scene.height);
  for (const it of scene.items) {
    ctx.save();
    if (it.wipe) {
      ctx.beginPath();
      ctx.rect(it.wipe.x, it.wipe.y, it.wipe.w, it.wipe.h);
      ctx.clip();
    }
    if (it.type === 'text') {
      if (it.opacity > 0) vcDrawText(ctx, it);
    } else vcDrawMedia(ctx, it, images ? images[it.clip] || null : null, tl);
    ctx.restore();
  }
  ctx.restore();
}
// compose:end

export {
  VC_VERSION, VC_EASES, VC_BEZIER, VC_CLIP_PROPS, VC_EFFECT_PROPS, VC_EFFECTS, VC_TRANSITIONS, VC_FITS, VC_SHAPES, VC_TOUCH, VC_LINE, VC_CHAR,
  vcR3, vcR4, vcEase, vcMix, vcValueAt, vcFrameOf, vcFrameTime, vcSnap, vcTimecode, vcClipLength, vcClipEnd, vcTimelineLength, vcSourceSpan,
  vcSourceTime, vcFade, vcTransitionProblem, vcPrepare, vcVisible, vcTransform, vcTextStyle, vcTransitionLook, composeAt, audioAt, vcItemBox,
  vcToSource, vcItemAt, vcHash, vcSceneDigest, vcMomentDigest, VC_DIGEST_FIELDS, vcRenderDigest, vcFilter, vcWrap, vcFont, drawFrame,
};
