// 재생 순서(rawdev 2026-11-25). 마인드맵이나 트리처럼 펴고 접는 그림을, 사람이 녹화하고 AI 가 다듬은 단계 목록대로 저절로 움직이는
// SVG 하나로 만든다. 플러그인을 모르는 공통 모듈이다. 무엇이 접혔는지는 플러그인이 정한 id 의 집합이고, 배치와 그리기는 플러그인이
// world 와 draw 로 준다. 단계 사이의 움직임(노드가 어디에서 어디로 가는지, 화면이 어떻게 옮겨 가는지)은 AI 가 아니라 여기서 계산한다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(QuickJS 에 넣는 묶음)는 @aic/plugin-sdk/sequence 로 불러 쓰고, 화면(ui/index.html)은
// 플러그인의 build.mjs 가 아래 "sequence:begin" 과 "sequence:end" 사이를 화면 파일의 같은 표시 사이에 넣어 쓴다(마인드맵의 layout.js 와 같다).
// 그래서 표시 사이의 글은 import 없이 혼자 돌고, export 는 끝 표시 뒤에 둔다. 시각, 난수, 타이머, DOM 을 쓰지 않는다. 같은 입력이면 같은
// 글자가 나온다. 수는 정해진 자릿수로 적고, 거듭제곱과 로그 대신 Math.sqrt 와 사칙연산만 써서 엔진이 달라도 같은 값이 나오게 한다.
//
// 결과 SVG 의 움직임은 SMIL(<animate>, <animateTransform>, <set>)로 적는다. path 의 d 를 바꾸는 방법이 브라우저마다 같은 것은 SMIL 이고,
// 모든 움직임이 한 문서의 같은 시계로 돌게 하려고 위치와 불투명도도 SMIL 로 적는다. 속성의 기본 값은 마지막 모습이다. 움직임을 모르는
// 프로그램(코어의 PNG 그리기, resvg)은 마지막 모습을 그린다. 마지막에 보이지 않는 것은 opacity 가 아니라 display="none" 으로 숨기고
// <set> 으로 재생 동안만 보이게 한다. resvg 는 그림 밖으로 통째로 나간 묶음에 opacity 가 있으면 멈추기 때문이다(opacity="0" 도 그렇다. 확인함).

// sequence:begin
const SQ_EASES = ['linear', 'ease-in', 'ease-out', 'ease-in-out'];
// CSS 의 같은 이름과 같은 곡선이다(cubic-bezier 의 조절점). SMIL 의 keySplines 에 그대로 적는다
const SQ_BEZIER = { 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };
/** 길이를 빼면 쓰는 길이(초). */
const SQ_SECONDS = { unfold: 0.6, fold: 0.6, view: 0.9 };
const SQ_LIMITS = { steps: 200, seconds: 600, stepMin: 0.05, stepMax: 60, hold: 60, idLength: 200, folded: 5000, events: 10000, coordinate: 10000000 };
/** loop 일 때 hold 를 빼면 마지막 모습에서 쉬는 시간(초). */
const SQ_HOLD = 2;
/** 녹화에서 이 사이(초) 안에 이어진 보는 곳 바꾸기는 마지막 것 하나로 합친다. */
const SQ_VIEW_MERGE = 0.4;
/** 녹화에서 사건 사이의 쉼을 wait 로 바꿀 때 한 번의 가장 긴 길이(초). */
const SQ_WAIT_MAX = 3;
/** world.padding 을 빼면 쓰는 보는 곳 둘레의 여백(결과 그림의 픽셀). */
const SQ_PADDING = 24;
/** world.maxScale 을 빼면 쓰는 가장 큰 확대 배율. 노드 대상과 "all" 에만 쓰고, 녹화의 box 는 사람이 본 그대로 둔다. */
const SQ_MAX_SCALE = 3;
/** 모듈이 만드는 클래스 이름의 앞 글자. 플러그인이 준 글과 id 는 바꾸지 않고 넣는다. */
const SQ_PREFIX = 'aicsq-';
const SQ_POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000];

const SQ_GUIDE = `Playback sequence: a mind map or tree that plays by itself, as a list of steps that run one after another.

Shape:
{ "start": { "folded": [ids folded at the start], "view": target },
  "steps": [ step, ... ],
  "loop": false,
  "hold": 2 }
"loop": true plays again from the start after resting "hold" seconds on the last picture. Without it the picture plays once and stays on the last picture.

Steps:
- { "do": "unfold", "node": id } shows what is under that node. The new nodes come out of it and fade in, and the lines grow with them.
- { "do": "fold", "node": id } hides what is under that node. The nodes go back into it and fade out.
- { "do": "view", "target": target } moves the view.
- { "do": "wait", "seconds": n } keeps the picture still.
Unfold, fold and view also take "seconds" (default 0.6 for unfold and fold, 0.9 for view), "ease" ("linear", "ease-in", "ease-out" or "ease-in-out", the default) and "together": true, which starts the step at the same time as the step before it instead of after it ends. Unfold and fold steps that start together move as one change, with the ease of the first and the longest of their lengths. Only one view step may run in such a group.

Targets:
- "all": everything shown at that moment.
- { "node": id, "with": "node" }: that node alone.
- { "node": id, "with": "branch" }: that node and everything shown under it. "branch" is the default.
- { "box": { "x": n, "y": n, "w": n, "h": n } }: a fixed area in layout units, as a recording writes it.
A node target and "all" keep fitting the view when later steps unfold or fold. A box stays where it is.

Limits: at most 200 steps, 600 seconds in all (with "hold"), and 0.05 to 60 seconds for each step. Unknown fields are refused. A step whose node no longer exists is skipped and reported, not refused.

When you turn a person's recording into a sequence:
- Remove what the person opened and closed again right away, and view moves they undid. Keep what they meant to show, in their order.
- Move the view to a node before you unfold it, or give the unfold "together": true right after the view step so the two move as one.
- Replace box targets with node targets wherever a node or a branch covers the same area. A node target still fits after the work changes.
- The more new text a step shows, the longer the wait after it: about one second for every three or four new nodes, so people can read them.
- Most steps take 0.4 to 1.2 seconds. Keep waits between 0.5 and 3 seconds.
- End on the picture that should stay. A printed copy or a still picture shows the last state.`;

/** 정해진 자릿수로 반올림한 수. -0 은 0 이다. */
function sqRound(v, digits) {
  const f = SQ_POW10[digits];
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}
const sqNum = (v, digits) => String(sqRound(v, digits));
const sqEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const sqIsObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sqHas = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sqFinite = (v) => typeof v === 'number' && Number.isFinite(v);
const sqMessage = (e) => (e && typeof e.message === 'string' ? e.message : String(e));

/** 거절 글에 넣는 받은 값. 길면 자른다. */
function sqGot(v) {
  if (v === undefined) return 'nothing';
  let t;
  try {
    t = JSON.stringify(v);
  } catch (e) {
    t = String(v);
  }
  if (t === undefined) t = String(v);
  return t.length > 40 ? `${t.slice(0, 40)}...` : t;
}

/** 받지 않는 칸이 있으면 거절 글. */
function sqExtra(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return `${where} has an unknown field ${sqGot(k)}; the allowed fields are ${allowed.join(', ')}.`;
  }
  return null;
}

function sqIdError(v, where) {
  if (typeof v !== 'string' || v.length === 0 || v.length > SQ_LIMITS.idLength) return `${where} must be a node id, a text of 1 to ${SQ_LIMITS.idLength} characters (got ${sqGot(v)}).`;
  return null;
}

/** 0~1 의 흐른 비율에서 변한 비율. CSS 의 cubic-bezier 와 같은 곡선이고, 가로가 늘기만 하는 곡선이라 반씩 좁혀 찾는다. */
function sqEase(name, u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const b = SQ_BEZIER[name];
  if (!b) return u;
  const at = (p, q, s) => 3 * (1 - s) * (1 - s) * s * p + 3 * (1 - s) * s * s * q + s * s * s;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 48; i += 1) {
    const mid = (lo + hi) / 2;
    if (at(b[0], b[2], mid) < u) lo = mid;
    else hi = mid;
  }
  return at(b[1], b[3], (lo + hi) / 2);
}

/** r 의 e 제곱(0 <= e <= 1). Math.pow 는 엔진마다 끝자리가 다를 수 있어, 거듭 제곱근(Math.sqrt 는 어느 엔진에서나 같다)을 곱해 만든다. */
function sqPow(r, e) {
  if (e <= 0) return 1;
  if (e >= 1) return r;
  let out = 1;
  let root = r;
  let frac = e;
  for (let i = 0; i < 30; i += 1) {
    root = Math.sqrt(root);
    frac *= 2;
    if (frac >= 1) {
      out *= root;
      frac -= 1;
    }
  }
  return out;
}

/** 보는 곳 하나를 검사해 { value } 나 { error } 로. */
function sqTarget(t, where) {
  if (t === 'all') return { value: 'all' };
  const shape = `${where} must be "all", { "node": id, "with": "node" | "branch" } or { "box": { "x", "y", "w", "h" } }`;
  if (!sqIsObj(t)) return { error: `${shape} (got ${sqGot(t)}).` };
  if (sqHas(t, 'node')) {
    const extra = sqExtra(t, ['node', 'with'], where);
    if (extra) return { error: extra };
    const bad = sqIdError(t.node, `${where}.node`);
    if (bad) return { error: bad };
    const w = t.with === undefined ? 'branch' : t.with;
    if (w !== 'node' && w !== 'branch') return { error: `${where}.with must be "node" or "branch" (got ${sqGot(t.with)}).` };
    return { value: { node: t.node, with: w } };
  }
  if (sqHas(t, 'box')) {
    const extra = sqExtra(t, ['box'], where);
    if (extra) return { error: extra };
    const box = sqBox(t.box, `${where}.box`);
    return box.error ? box : { value: { box: box.value } };
  }
  return { error: `${shape} (got ${sqGot(t)}).` };
}

/** 배치 좌표의 네모. 넓이와 높이는 0 보다 크다. */
function sqBox(b, where) {
  if (!sqIsObj(b)) return { error: `${where} must be { "x", "y", "w", "h" } in layout units (got ${sqGot(b)}).` };
  const extra = sqExtra(b, ['x', 'y', 'w', 'h'], where);
  if (extra) return { error: extra };
  for (const k of ['x', 'y', 'w', 'h']) {
    if (!sqFinite(b[k]) || Math.abs(b[k]) > SQ_LIMITS.coordinate) return { error: `${where}.${k} must be a number (got ${sqGot(b[k])}).` };
  }
  if (b.w <= 0 || b.h <= 0) return { error: `${where} must have a width and a height above 0 (got ${sqGot(b)}).` };
  return { value: { x: b.x, y: b.y, w: b.w, h: b.h } };
}

/** 시작 상태 { folded, view } 를 검사한다. 빠진 칸은 접힌 것 없음과 "all" 이다. */
function sqStart(start, where) {
  if (!sqIsObj(start)) return { error: `${where} must be { "folded": [ids], "view": target } (got ${sqGot(start)}).` };
  const extra = sqExtra(start, ['folded', 'view'], where);
  if (extra) return { error: extra };
  const folded = [];
  if (start.folded !== undefined) {
    if (!Array.isArray(start.folded)) return { error: `${where}.folded must be a list of node ids (got ${sqGot(start.folded)}).` };
    if (start.folded.length > SQ_LIMITS.folded) return { error: `${where}.folded has ${start.folded.length} ids; the limit is ${SQ_LIMITS.folded}.` };
    for (let i = 0; i < start.folded.length; i += 1) {
      const bad = sqIdError(start.folded[i], `${where}.folded[${i}]`);
      if (bad) return { error: bad };
      if (!folded.includes(start.folded[i])) folded.push(start.folded[i]);
    }
  }
  const view = start.view === undefined ? { value: 'all' } : sqTarget(start.view, `${where}.view`);
  if (view.error) return view;
  return { value: { folded, view: view.value } };
}

function sqSecondsError(v, where) {
  if (!sqFinite(v) || v < SQ_LIMITS.stepMin || v > SQ_LIMITS.stepMax) return `${where} must be a number of seconds from ${SQ_LIMITS.stepMin} to ${SQ_LIMITS.stepMax} (got ${sqGot(v)}).`;
  return null;
}

/** 단계 하나를 검사해 빠진 칸을 채운 모양으로. */
function sqStep(s, where) {
  if (!sqIsObj(s)) return { error: `${where} must be an object with "do" (got ${sqGot(s)}).` };
  const kind = s.do;
  if (kind === 'wait') {
    const extra = sqExtra(s, ['do', 'seconds'], where);
    if (extra) return { error: extra };
    const bad = sqSecondsError(s.seconds, `${where}.seconds`);
    return bad ? { error: bad } : { value: { do: 'wait', seconds: s.seconds } };
  }
  if (kind !== 'unfold' && kind !== 'fold' && kind !== 'view') return { error: `${where}.do must be "unfold", "fold", "view" or "wait" (got ${sqGot(kind)}).` };
  const extra = sqExtra(s, kind === 'view' ? ['do', 'target', 'seconds', 'ease', 'together'] : ['do', 'node', 'seconds', 'ease', 'together'], where);
  if (extra) return { error: extra };
  const seconds = s.seconds === undefined ? SQ_SECONDS[kind] : s.seconds;
  const badSeconds = sqSecondsError(seconds, `${where}.seconds`);
  if (badSeconds) return { error: badSeconds };
  const ease = s.ease === undefined ? 'ease-in-out' : s.ease;
  if (!SQ_EASES.includes(ease)) return { error: `${where}.ease must be one of ${SQ_EASES.join(', ')} (got ${sqGot(s.ease)}).` };
  if (s.together !== undefined && typeof s.together !== 'boolean') return { error: `${where}.together must be true or false (got ${sqGot(s.together)}).` };
  const together = s.together === true;
  if (kind === 'view') {
    if (s.target === undefined) return { error: `${where} needs a "target".` };
    const t = sqTarget(s.target, `${where}.target`);
    return t.error ? t : { value: { do: 'view', target: t.value, seconds, ease, together } };
  }
  const bad = sqIdError(s.node, `${where}.node`);
  return bad ? { error: bad } : { value: { do: kind, node: s.node, seconds, ease, together } };
}

/** 검사의 본체. ctx 가 있으면(world 를 받았으면) 없는 노드를 가리키는 것을 건너뛸 것으로 적는다. */
function sqCheck(seq, ctx) {
  const fail = (error) => ({ ok: false, error });
  if (!sqIsObj(seq)) return fail(`The sequence must be an object with "start" and "steps" (got ${sqGot(seq)}).`);
  const extra = sqExtra(seq, ['start', 'steps', 'loop', 'hold'], 'The sequence');
  if (extra) return fail(extra);
  if (seq.start === undefined) return fail('The sequence needs "start": { "folded": [ids], "view": target }.');
  const start = sqStart(seq.start, 'start');
  if (start.error) return fail(start.error);
  if (!Array.isArray(seq.steps)) return fail(`The sequence needs "steps", a list of steps (got ${sqGot(seq.steps)}).`);
  if (seq.steps.length > SQ_LIMITS.steps) return fail(`The sequence has ${seq.steps.length} steps; the limit is ${SQ_LIMITS.steps}.`);
  if (seq.loop !== undefined && typeof seq.loop !== 'boolean') return fail(`loop must be true or false (got ${sqGot(seq.loop)}).`);
  const loop = seq.loop === true;
  if (seq.hold !== undefined && (!sqFinite(seq.hold) || seq.hold < 0 || seq.hold > SQ_LIMITS.hold)) return fail(`hold must be a number of seconds from 0 to ${SQ_LIMITS.hold} (got ${sqGot(seq.hold)}).`);
  const hold = seq.hold === undefined ? (loop ? SQ_HOLD : 0) : seq.hold;
  const steps = [];
  for (let i = 0; i < seq.steps.length; i += 1) {
    const s = sqStep(seq.steps[i], `steps[${i}]`);
    if (s.error) return fail(s.error);
    steps.push(s.value);
  }
  // 함께 시작하는 묶음마다 가장 긴 단계가 묶음의 길이다. 한 묶음에 보는 곳 옮기기는 하나만 둔다
  let total = 0;
  let groupLength = 0;
  let groupView = -1;
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!(s.together && i > 0)) {
      total += groupLength;
      groupLength = 0;
      groupView = -1;
    }
    groupLength = Math.max(groupLength, s.seconds);
    if (s.do === 'view') {
      if (groupView >= 0) return fail(`steps[${i}] moves the view together with steps[${groupView}], which also moves the view; keep one of them.`);
      groupView = i;
    }
  }
  total += groupLength + (loop ? hold : 0);
  if (total > SQ_LIMITS.seconds + 1e-9) return fail(`The sequence lasts ${sqNum(total, 2)} seconds${loop ? ' with hold' : ''}; the limit is ${SQ_LIMITS.seconds} seconds.`);

  const skipped = [];
  let folded = start.value.folded;
  let view = start.value.view;
  if (ctx) {
    const known = (id) => ctx.ids.has(id);
    folded = folded.filter((id) => {
      if (!known(id)) skipped.push({ step: 'start', node: id });
      return known(id);
    });
    if (view !== 'all' && view.node !== undefined && !known(view.node)) {
      skipped.push({ step: 'start', node: view.node });
      view = 'all';
    }
    steps.forEach((s, i) => {
      const node = s.do === 'view' ? (s.target === 'all' ? undefined : s.target.node) : s.node;
      if (node !== undefined && !known(node)) skipped.push({ step: i, node });
    });
  }
  return { ok: true, sequence: { start: { folded, view }, steps, loop, hold }, skipped };
}

/**
 * 재생 순서를 검사하고 빠진 칸을 채운 모양으로 돌려준다. 틀리면 { ok: false, error } 이고 error 는 AI 에게 그대로 전하는 영어 한 문장이다.
 * world 를 주면 지금 없는 노드를 가리키는 단계를 skipped 에 적는다(거절하지 않는다. 작업이 바뀌어 노드가 없어질 수 있다).
 */
function checkSequence(sequence, world) {
  try {
    return sqCheck(sequence, world ? sqContext(world) : null);
  } catch (e) {
    return { ok: false, error: sqMessage(e) };
  }
}

/** 플러그인이 준 world 를 감싼다. 배치는 접힌 집합마다 한 번만 부른다. 틀린 world 는 던진다(플러그인의 잘못이다). */
function sqContext(world) {
  if (!sqIsObj(world) || typeof world.layout !== 'function' || typeof world.parentOf !== 'function') throw new Error('world needs layout(folded) and parentOf(id) functions.');
  const vp = world.viewport;
  if (!sqIsObj(vp) || !sqFinite(vp.width) || !sqFinite(vp.height) || vp.width < 1 || vp.height < 1 || vp.width > 65535 || vp.height > 65535) throw new Error('world.viewport must be { width, height } in pixels, from 1 to 65535.');
  const W = vp.width;
  const H = vp.height;
  let pad = world.padding === undefined ? SQ_PADDING : world.padding;
  if (!sqFinite(pad) || pad < 0) throw new Error('world.padding must be a number of pixels, 0 or more.');
  pad = Math.min(pad, Math.max(0, Math.min(W, H) / 2 - 1));
  const maxScale = world.maxScale === undefined ? SQ_MAX_SCALE : world.maxScale;
  if (!sqFinite(maxScale) || maxScale <= 0) throw new Error('world.maxScale must be a number above 0.');
  const cache = new Map();
  const layoutOf = (folded) => {
    const list = folded.slice().sort();
    const key = JSON.stringify(list);
    const known = cache.get(key);
    if (known) return known;
    const raw = world.layout(list);
    if (!sqIsObj(raw) || !sqIsObj(raw.boxes) || !Array.isArray(raw.edges)) throw new Error('world.layout must return { boxes: { id: { x, y, w, h } }, edges: [{ id, from, to }] }.');
    const boxes = new Map();
    const order = [];
    for (const id of Object.keys(raw.boxes)) {
      const b = raw.boxes[id];
      if (!sqIsObj(b) || !['x', 'y', 'w', 'h'].every((k) => sqFinite(b[k])) || b.w < 0 || b.h < 0) throw new Error(`world.layout gave a box for ${sqGot(id)} that is not { x, y, w, h } with numbers.`);
      boxes.set(id, { x: b.x, y: b.y, w: b.w, h: b.h });
      order.push(id);
    }
    const edges = new Map();
    for (const e of raw.edges) {
      if (!sqIsObj(e) || typeof e.id !== 'string' || typeof e.from !== 'string' || typeof e.to !== 'string') throw new Error('world.layout gave an edge that is not { id, from, to } with text.');
      if (edges.has(e.id)) throw new Error(`world.layout gave the edge ${sqGot(e.id)} twice.`);
      if (!boxes.has(e.from) || !boxes.has(e.to)) throw new Error(`world.layout gave the edge ${sqGot(e.id)} between nodes that have no box.`);
      edges.set(e.id, e);
    }
    const L = { boxes, order, edges };
    cache.set(key, L);
    return L;
  };
  const parents = new Map();
  const parent = (id) => {
    if (parents.has(id)) return parents.get(id);
    const p = world.parentOf(id);
    const v = typeof p === 'string' ? p : null;
    parents.set(id, v);
    return v;
  };
  // 위 노드들(가까운 것부터). 고리가 있으면 거기서 멈춘다
  const ancestorCache = new Map();
  const ancestors = (id) => {
    if (ancestorCache.has(id)) return ancestorCache.get(id);
    const out = [];
    const seen = new Set([id]);
    let cur = parent(id);
    while (cur !== null && !seen.has(cur) && out.length < 1000) {
      out.push(cur);
      seen.add(cur);
      cur = parent(cur);
    }
    ancestorCache.set(id, out);
    return out;
  };
  const full = layoutOf([]);
  return { W, H, pad, maxScale, layoutOf, parent, ancestors, full, ids: new Set(full.order) };
}

/** L 에서 보이는 가장 가까운 위 노드의 id. 없으면 null. */
function sqShownAncestor(ctx, L, id) {
  for (const a of ctx.ancestors(id)) if (L.boxes.has(a)) return a;
  return null;
}

function sqUnion(boxes) {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const b of boxes) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return x1 === Infinity ? null : { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** 보는 곳을 그 배치에서의 네모로. limit 는 확대 한도를 쓰는가다(box 대상은 쓰지 않는다). */
function sqTargetBox(ctx, target, L) {
  if (target !== 'all' && target.box) return { box: target.box, limit: false };
  let id = target === 'all' ? null : target.node;
  if (id !== null && !L.boxes.has(id)) id = sqShownAncestor(ctx, L, id);
  if (id === null) return { box: sqUnion(L.boxes.values()) || { x: 0, y: 0, w: ctx.W, h: ctx.H }, limit: true };
  if (target.with === 'node') return { box: L.boxes.get(id), limit: true };
  const list = [];
  for (const other of L.order) if (other === id || ctx.ancestors(other).includes(id)) list.push(L.boxes.get(other));
  return { box: sqUnion(list), limit: true };
}

/** 보는 곳을 화면으로: 가운데(cx, cy)와 배율 s. 비율을 지켜 여백 안에 맞춘다. */
function sqCam(ctx, target, L) {
  const { box, limit } = sqTargetBox(ctx, target, L);
  const w = Math.max(box.w, 1e-6);
  const h = Math.max(box.h, 1e-6);
  let s = Math.min((ctx.W - 2 * ctx.pad) / w, (ctx.H - 2 * ctx.pad) / h);
  if (limit && s > ctx.maxScale) s = ctx.maxScale;
  return { s, cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

/** 화면이 보는 배치 좌표의 네모. */
function sqCamBox(ctx, c) {
  return { x: sqRound(c.cx - ctx.W / (2 * c.s), 2), y: sqRound(c.cy - ctx.H / (2 * c.s), 2), w: sqRound(ctx.W / c.s, 2), h: sqRound(ctx.H / c.s, 2) };
}

/** 화면의 변환 글: 배치의 점 p 가 화면의 (tx, ty) + s * p 에 그려진다. */
function sqCamText(ctx, c) {
  return { t: `${sqNum(ctx.W / 2 - c.s * c.cx, 2)} ${sqNum(ctx.H / 2 - c.s * c.cy, 2)}`, s: sqNum(c.s, 5) };
}

/**
 * 두 보는 곳 사이의 e(0~1) 의 보는 곳. 배율은 같은 비율로 변하게(곱으로) 잇고, 가운데는 두 보는 곳이 공유하는 고정점을 중심으로
 * 늘이고 줄이는 것처럼 옮긴다. 그러면 화면의 모든 점이 곧은 선을 따라 한쪽으로만 가서, 확대하는 대상이 화면 밖으로 튀지 않는다.
 */
function sqCamAt(a, b, e) {
  const r = a.s / b.s;
  if (Math.abs(r - 1) < 1e-6) return { s: a.s + (b.s - a.s) * e, cx: a.cx + (b.cx - a.cx) * e, cy: a.cy + (b.cy - a.cy) * e };
  const rho = sqPow(r, e);
  const fx = (b.cx - r * a.cx) / (1 - r);
  const fy = (b.cy - r * a.cy) / (1 - r);
  return { s: a.s / rho, cx: fx + rho * (a.cx - fx), cy: fy + rho * (a.cy - fy) };
}

const sqSameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/** 재생 순서를 때의 흐름으로 푼다. timeline 과 animatedSvg 가 같은 계산을 쓴다. */
function sqPlan(seq, world) {
  const ctx = sqContext(world);
  const checked = sqCheck(seq, ctx);
  if (!checked.ok) return checked;
  const q = checked.sequence;
  const skip = new Set();
  for (const s of checked.skipped) if (s.step !== 'start') skip.add(s.step);
  let folded = new Set(q.start.folded);
  let target = q.start.view;
  let L = ctx.layoutOf([...folded]);
  let cam = sqCam(ctx, target, L);
  const begin = { folded: [...folded].sort(), layout: L, cam };
  const moves = [];
  const pans = [];
  const rows = [];
  let t = 0;
  let i = 0;
  const skippedRow = (k) => ({ index: k, do: q.steps[k].do, from: sqRound(t, 3), to: sqRound(t, 3), skipped: true, folded: [...folded].sort(), view: sqCamBox(ctx, cam) });
  while (i < q.steps.length) {
    if (skip.has(i)) {
      rows[i] = skippedRow(i);
      i += 1;
      continue;
    }
    // 이 단계와 그 뒤의 together 단계가 함께 시작하는 묶음이다. 건너뛰는 단계는 없는 것으로 본다
    const group = [i];
    let j = i + 1;
    while (j < q.steps.length && (skip.has(j) || q.steps[j].together)) {
      if (skip.has(j)) rows[j] = skippedRow(j);
      else group.push(j);
      j += 1;
    }
    const t0 = t;
    let end = t0;
    const next = new Set(folded);
    const after = {};
    let foldSeconds = 0;
    let foldEase = null;
    let view = null;
    for (const k of group) {
      const s = q.steps[k];
      if (s.do === 'unfold') next.delete(s.node);
      if (s.do === 'fold') next.add(s.node);
      if (s.do === 'unfold' || s.do === 'fold') {
        foldSeconds = Math.max(foldSeconds, s.seconds);
        if (foldEase === null) foldEase = s.ease;
      }
      if (s.do === 'view') view = s;
      end = Math.max(end, t0 + s.seconds);
      after[k] = [...next].sort();
    }
    const changed = !sqSameSet(folded, next);
    const La = changed ? ctx.layoutOf([...next]) : L;
    if (changed) moves.push({ from: t0, to: t0 + foldSeconds, ease: foldEase, before: L, after: La, foldedBefore: folded, foldedAfter: next });
    if (view) {
      target = view.target;
      const nc = sqCam(ctx, target, La);
      pans.push({ from: t0, to: t0 + view.seconds, ease: view.ease, a: cam, b: nc });
      cam = nc;
    } else if (changed && (target === 'all' || target.node !== undefined)) {
      // 노드 대상과 "all" 은 펴고 접는 동안 새 배치를 따라간다
      const nc = sqCam(ctx, target, La);
      const ta = sqCamText(ctx, cam);
      const tb = sqCamText(ctx, nc);
      if (ta.t !== tb.t || ta.s !== tb.s) pans.push({ from: t0, to: t0 + foldSeconds, ease: foldEase, a: cam, b: nc });
      cam = nc;
    }
    const box = sqCamBox(ctx, cam);
    for (const k of group) {
      const s = q.steps[k];
      const to = s.do === 'unfold' || s.do === 'fold' ? t0 + foldSeconds : t0 + s.seconds;
      rows[k] = { index: k, do: s.do, from: sqRound(t0, 3), to: sqRound(to, 3), skipped: false, folded: after[k], view: box };
    }
    t = end;
    folded = next;
    L = La;
    i = j;
  }
  const play = t;
  const cycle = play + (q.loop ? q.hold : 0);
  return { ok: true, ctx, q, skipped: checked.skipped, begin, end: { folded: [...folded].sort(), layout: L, cam }, moves, pans, rows, play, cycle };
}

/**
 * 재생 순서의 때의 흐름. 단계마다 시작과 끝(초), 그 단계 뒤의 접힌 집합(정렬한 id)과 화면이 보는 네모(배치 좌표)를 낸다. 화면이 진행
 * 막대나 단계 목록을 그릴 때 쓴다. seconds 는 한 번 재생하는 길이, cycle 은 loop 일 때 hold 를 더한 길이다.
 */
function sequenceTimeline(sequence, world) {
  try {
    const p = sqPlan(sequence, world);
    if (!p.ok) return p;
    return {
      ok: true,
      seconds: sqRound(p.play, 3),
      cycle: sqRound(p.cycle, 3),
      loop: p.q.loop,
      hold: p.q.hold,
      start: { folded: p.begin.folded, view: sqCamBox(p.ctx, p.begin.cam) },
      end: { folded: p.end.folded, view: sqCamBox(p.ctx, p.end.cam) },
      steps: p.rows,
      skipped: p.skipped,
    };
  } catch (e) {
    return { ok: false, error: sqMessage(e) };
  }
}

// --- 움직이는 SVG ---

/** 한 속성의 값의 흐름. 값은 이미 적은 글이다. 점 사이의 변하는 방식은 앞 점의 e 다. */
function sqTrack(v) {
  return { pts: [{ t: 0, v, e: 'linear' }] };
}

function sqTrackTo(tr, t, v, ease) {
  const pts = tr.pts;
  const last = pts[pts.length - 1];
  if (t <= last.t + 1e-9) {
    // 같은 때의 다른 값은 보이지 않는 동안 자리를 옮긴 것이다. 뒤의 값으로 바꾼다
    last.v = v;
    return;
  }
  if (last.v === v && pts.length >= 2 && pts[pts.length - 2].v === v) {
    last.t = t;
    return;
  }
  last.e = ease;
  pts.push({ t, v, e: 'linear' });
}

function sqTrackMove(tr, from, to, ease, a, b) {
  if (a === b && tr.pts[tr.pts.length - 1].v === a) return;
  sqTrackTo(tr, from, a, 'linear');
  sqTrackTo(tr, to, b, ease);
}

const sqLast = (tr) => tr.pts[tr.pts.length - 1].v;
const sqMoving = (tr) => tr.pts.some((p) => p.v !== tr.pts[0].v);
const sqSpline = (e) => (SQ_BEZIER[e] ? SQ_BEZIER[e].join(' ') : '0 0 1 1');

/** 값의 흐름을 SMIL 요소 하나로. 움직이지 않으면 빈 글이다. */
function sqAnimate(tr, head, cycle, repeat) {
  if (cycle <= 0 || !sqMoving(tr)) return '';
  const pts = tr.pts.slice();
  if (pts[pts.length - 1].t < cycle) pts.push({ t: cycle, v: pts[pts.length - 1].v, e: 'linear' });
  // 비율을 반올림해 같아진 점은 뒤의 것만 남긴다
  const keep = [];
  for (const p of pts) {
    const k = p === pts[pts.length - 1] ? '1' : sqNum(p.t / cycle, 6);
    if (keep.length && keep[keep.length - 1].k === k) keep[keep.length - 1] = { k, v: p.v, e: p.e };
    else keep.push({ k, v: p.v, e: p.e });
  }
  const values = keep.map((p) => p.v).join(';');
  const times = keep.map((p) => p.k).join(';');
  const splines = keep.slice(0, -1).map((p) => p.e);
  const spline = splines.some((e) => e !== 'linear') ? ` calcMode="spline" keySplines="${splines.map(sqSpline).join(';')}"` : '';
  return `<${head} dur="${sqNum(cycle, 3)}s" ${repeat} values="${sqEsc(values)}" keyTimes="${times}"${spline}/>`;
}

/** 플러그인이 준 글에 실행되는 것이 있으면 거절 글. 결과 SVG 에는 스크립트가 없어야 한다. */
function sqUnsafe(text, where) {
  if (typeof text !== 'string') return `${where} must return SVG text (got ${sqGot(text)}).`;
  if (/<\s*\/?\s*(?:[a-z0-9_.-]+:)?(?:script|foreignobject|iframe|embed|object|handler|listener)\b/i.test(text) || /\son[a-z]+\s*=/i.test(text) || /javascript\s*:/i.test(text)) {
    return `${where} returned a script, an embedded document or an event handler; the picture must not run code.`;
  }
  return null;
}

const sqHit = (b, v) => b.x <= v.x + v.w + 1 && b.y <= v.y + v.h + 1 && b.x + b.w >= v.x - 1 && b.y + b.h >= v.y - 1;

/**
 * 재생 순서를 스크립트 없는 움직이는 SVG 하나로. 결과는 { ok, svg, width, height, seconds, skipped } 이고 seconds 는 한 번 도는 길이다
 * (loop 면 hold 를 더한 길이). 틀리면 { ok: false, error }.
 */
function animatedSvg(sequence, world, draw) {
  try {
    if (!sqIsObj(draw) || typeof draw.item !== 'function' || typeof draw.edge !== 'function') return { ok: false, error: 'draw needs item(id) and edge(fromBox, toBox, edge) functions.' };
    const p = sqPlan(sequence, world);
    if (!p.ok) return p;
    return sqWrite(p, draw);
  } catch (e) {
    return { ok: false, error: sqMessage(e) };
  }
}

function sqWrite(p, draw) {
  const ctx = p.ctx;
  const cycle = p.cycle;
  const repeat = p.q.loop ? 'repeatCount="indefinite"' : 'fill="freeze"';
  const layouts = [p.begin.layout, ...p.moves.map((m) => m.after)];
  // 한 번이라도 보이는 노드와 선만 넣는다. 차례는 다 편 배치의 차례이고, 거기 없는 것은 처음 보인 차례로 뒤에 둔다.
  // 그리는 차례는 깊은 노드부터다. 위 노드가 위에 그려져, 펼 때 아래 노드가 위 노드 뒤에서 나오고 접을 때 그 뒤로 들어간다
  const everNodes = new Set();
  const everEdges = new Map();
  for (const L of layouts) {
    for (const id of L.order) everNodes.add(id);
    for (const [id, e] of L.edges) if (!everEdges.has(id)) everEdges.set(id, e);
  }
  const listed = ctx.full.order.filter((id) => everNodes.has(id));
  for (const id of everNodes) if (!ctx.ids.has(id)) listed.push(id);
  const nodeIds = listed.map((id, i) => ({ id, i, depth: ctx.ancestors(id).length })).sort((a, b) => b.depth - a.depth || a.i - b.i).map((x) => x.id);

  const size = (id, L) => ctx.full.boxes.get(id) || L.boxes.get(id);
  /** L 에서의 노드의 네모. 보이지 않으면 보이는 가장 가까운 위 노드의 가운데에 제 크기로 둔다. */
  const boxIn = (L, id) => {
    const real = L.boxes.get(id);
    if (real) return real;
    const a = sqShownAncestor(ctx, L, id);
    const own = size(id, L) || { w: 0, h: 0 };
    const host = a === null ? ctx.full.boxes.get(id) || { x: 0, y: 0, w: 0, h: 0 } : L.boxes.get(a);
    return { x: sqRound(host.x + host.w / 2 - own.w / 2, 2), y: sqRound(host.y + host.h / 2 - own.h / 2, 2), w: own.w, h: own.h };
  };
  const place = (L, id) => {
    const b = boxIn(L, id);
    return `${sqNum(b.x, 2)} ${sqNum(b.y, 2)}`;
  };
  const shapes = new Map();
  const edgeShape = (L, e) => {
    const a = boxIn(L, e.from);
    const b = boxIn(L, e.to);
    const key = `${e.id}\u0000${a.x},${a.y},${a.w},${a.h},${b.x},${b.y},${b.w},${b.h}`;
    if (shapes.has(key)) return shapes.get(key);
    const d = draw.edge({ x: a.x, y: a.y, w: a.w, h: a.h }, { x: b.x, y: b.y, w: b.w, h: b.h }, e);
    if (typeof d !== 'string' || d.length === 0 || /["<>]/.test(d)) throw new Error(`draw.edge must return the text of a path d for ${sqGot(e.id)} (got ${sqGot(d)}).`);
    shapes.set(key, d);
    return d;
  };

  // 펴고 접은 수를 셀 때 쓰는 아래 노드의 수(다 편 배치 기준)
  const below = new Map();
  if (typeof draw.foldMark === 'function') {
    for (const id of ctx.full.order) for (const a of ctx.ancestors(id)) below.set(a, (below.get(a) || 0) + 1);
  }

  const pos = new Map();
  const op = new Map();
  const mark = new Map();
  const ed = new Map();
  const eop = new Map();
  const L0 = p.begin.layout;
  const folded0 = new Set(p.begin.folded);
  for (const id of L0.order) {
    pos.set(id, sqTrack(place(L0, id)));
    op.set(id, sqTrack('1'));
  }
  for (const id of nodeIds) if (below.get(id)) mark.set(id, sqTrack(folded0.has(id) ? '1' : '0'));
  for (const [id, e] of L0.edges) {
    ed.set(id, sqTrack(edgeShape(L0, e)));
    eop.set(id, sqTrack('1'));
  }

  for (const m of p.moves) {
    const ids = [...m.before.order];
    for (const id of m.after.order) if (!m.before.boxes.has(id)) ids.push(id);
    for (const id of ids) {
      const a = place(m.before, id);
      const b = place(m.after, id);
      const oa = m.before.boxes.has(id) ? '1' : '0';
      const ob = m.after.boxes.has(id) ? '1' : '0';
      if (!pos.has(id)) {
        pos.set(id, sqTrack(a));
        op.set(id, sqTrack(oa));
      }
      sqTrackMove(pos.get(id), m.from, m.to, m.ease, a, b);
      sqTrackMove(op.get(id), m.from, m.to, m.ease, oa, ob);
    }
    for (const [id, tr] of mark) {
      const a = m.foldedBefore.has(id) ? '1' : '0';
      const b = m.foldedAfter.has(id) ? '1' : '0';
      sqTrackMove(tr, m.from, m.to, m.ease, a, b);
    }
    const edgeIds = [...m.before.edges.keys()];
    for (const id of m.after.edges.keys()) if (!m.before.edges.has(id)) edgeIds.push(id);
    for (const id of edgeIds) {
      const eb = m.before.edges.get(id);
      const ea = m.after.edges.get(id);
      const a = edgeShape(m.before, eb || ea);
      const b = edgeShape(m.after, ea || eb);
      const oa = eb ? '1' : '0';
      const ob = ea ? '1' : '0';
      if (!ed.has(id)) {
        ed.set(id, sqTrack(a));
        eop.set(id, sqTrack(oa));
      }
      sqTrackMove(ed.get(id), m.from, m.to, m.ease, a, b);
      sqTrackMove(eop.get(id), m.from, m.to, m.ease, oa, ob);
    }
  }
  // 선의 모양이 이어 바뀌려면 어느 상태에서나 path 명령의 수와 종류가 같아야 한다
  for (const [id, tr] of ed) {
    const sig = (d) => d.replace(/[^A-Za-z]/g, '');
    const first = sig(tr.pts[0].v);
    for (const pt of tr.pts) {
      if (sig(pt.v) !== first) throw new Error(`draw.edge must return the same path commands in every state; the edge ${sqGot(id)} gave ${sqGot(first)} and ${sqGot(sig(pt.v))}.`);
    }
  }

  // 화면. 배율이 바뀌는 옮김은 사이 점을 더 찍는다(배율은 곱으로 변하고, 점 사이는 곧게 잇는다)
  const c0 = sqCamText(ctx, p.begin.cam);
  const camT = sqTrack(c0.t);
  const camS = sqTrack(c0.s);
  for (const pan of p.pans) {
    const r = pan.a.s / pan.b.s;
    const ta = sqCamText(ctx, pan.a);
    const tb = sqCamText(ctx, pan.b);
    if (Math.abs(r - 1) < 1e-6) {
      sqTrackMove(camT, pan.from, pan.to, pan.ease, ta.t, tb.t);
      sqTrackMove(camS, pan.from, pan.to, pan.ease, ta.s, tb.s);
      continue;
    }
    let k = 0;
    let q = r < 1 ? 1 / r : r;
    while (q > 2 && k < 20) {
      q /= 2;
      k += 1;
    }
    const n = Math.min(16, 6 + 2 * k);
    sqTrackTo(camT, pan.from, ta.t, 'linear');
    sqTrackTo(camS, pan.from, ta.s, 'linear');
    for (let s = 1; s <= n; s += 1) {
      const u = s / n;
      const c = s === n ? sqCamText(ctx, pan.b) : sqCamText(ctx, sqCamAt(pan.a, pan.b, sqEase(pan.ease, u)));
      const at = pan.from + (pan.to - pan.from) * u;
      sqTrackTo(camT, at, c.t, 'linear');
      sqTrackTo(camS, at, c.s, 'linear');
    }
  }

  // 마지막 모습에서 화면 밖에 통째로 있는 것도 숨긴다(resvg 는 그림 밖의 opacity 가 든 묶음에서 멈춘다. 플러그인의 글에 있을 수 있다)
  const Lend = p.end.layout;
  const viewEnd = sqCamBox(ctx, p.end.cam);
  const unhide = cycle > 0 ? '<set attributeName="display" to="inline"/>' : '';
  const hidden = (shown) => (shown ? '' : ` display="none"`);

  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${sqNum(ctx.W, 2)}" height="${sqNum(ctx.H, 2)}" viewBox="0 0 ${sqNum(ctx.W, 2)} ${sqNum(ctx.H, 2)}">`];
  if (draw.defs !== undefined) {
    const bad = sqUnsafe(draw.defs, 'draw.defs');
    if (bad) return { ok: false, error: bad };
    out.push(`<defs>${draw.defs}</defs>`);
  }
  if (draw.background !== undefined) {
    if (typeof draw.background !== 'string' || !/^[#a-zA-Z0-9(),.%\s-]{1,60}$/.test(draw.background)) return { ok: false, error: `draw.background must be a color such as "#ffffff" (got ${sqGot(draw.background)}).` };
    out.push(`<rect class="${SQ_PREFIX}background" width="${sqNum(ctx.W, 2)}" height="${sqNum(ctx.H, 2)}" fill="${sqEsc(draw.background)}"/>`);
  }
  out.push(`<g class="${SQ_PREFIX}camera" transform="translate(${sqLast(camT)})">${sqAnimate(camT, 'animateTransform attributeName="transform" type="translate"', cycle, repeat)}`);
  out.push(`<g transform="scale(${sqLast(camS)})">${sqAnimate(camS, 'animateTransform attributeName="transform" type="scale"', cycle, repeat)}`);
  out.push(`<g class="${SQ_PREFIX}edges">`);
  for (const [id, e] of everEdges) {
    let attrs = 'fill="none" stroke="#8a8f98" stroke-width="1.5"';
    if (typeof draw.edgeAttrs === 'function') {
      attrs = draw.edgeAttrs(e);
      const bad = sqUnsafe(attrs, `draw.edgeAttrs(${sqGot(id)})`);
      if (bad) return { ok: false, error: bad };
    }
    const last = Lend.edges.get(id);
    const shown = !!last && sqHit(sqUnion([Lend.boxes.get(last.from), Lend.boxes.get(last.to)]), viewEnd);
    const anim = sqAnimate(ed.get(id), 'animate attributeName="d"', cycle, repeat) + sqAnimate(eop.get(id), 'animate attributeName="opacity"', cycle, repeat);
    out.push(`<path class="${SQ_PREFIX}edge" data-edge="${sqEsc(id)}" d="${sqEsc(sqLast(ed.get(id)))}"${attrs ? ` ${attrs}` : ''}${hidden(shown)}>${shown ? '' : unhide}${anim}</path>`);
  }
  out.push('</g>');
  out.push(`<g class="${SQ_PREFIX}nodes">`);
  for (const id of nodeIds) {
    const item = draw.item(id);
    const bad = sqUnsafe(item, `draw.item(${sqGot(id)})`);
    if (bad) return { ok: false, error: bad };
    const box = Lend.boxes.get(id);
    const shown = !!box && sqHit(box, viewEnd);
    const anim = sqAnimate(pos.get(id), 'animateTransform attributeName="transform" type="translate"', cycle, repeat) + sqAnimate(op.get(id), 'animate attributeName="opacity"', cycle, repeat);
    out.push(`<g class="${SQ_PREFIX}node" data-node="${sqEsc(id)}" transform="translate(${sqLast(pos.get(id))})"${hidden(shown)}>${shown ? '' : unhide}${anim}`);
    out.push(item);
    const tr = mark.get(id);
    if (tr && (sqMoving(tr) || sqLast(tr) === '1')) {
      const markup = draw.foldMark(id, below.get(id));
      const badMark = sqUnsafe(markup, `draw.foldMark(${sqGot(id)})`);
      if (badMark) return { ok: false, error: badMark };
      const on = sqLast(tr) === '1';
      out.push(`<g class="${SQ_PREFIX}fold"${hidden(on)}>${on ? '' : unhide}${sqAnimate(tr, 'animate attributeName="opacity"', cycle, repeat)}${markup}</g>`);
    }
    out.push('</g>');
  }
  out.push('</g>', '</g>', '</g>', '</svg>');
  return { ok: true, svg: `${out.join('\n')}\n`, width: ctx.W, height: ctx.H, seconds: sqRound(cycle, 3), skipped: p.skipped };
}

// --- 녹화 ---

/**
 * 녹화를 재생 순서로 기계적으로 바꾼다(AI 가 다듬기 전에도 재생할 수 있게). 0.4초 안에 이어진 보는 곳 바꾸기는 마지막 것 하나로
 * 합치고, 사건 사이의 쉼은 그 단계의 기본 길이를 빼고 wait 로 바꾸되 한 번에 3초를 넘기지 않는다. 처음 사건 앞의 쉼은 버린다.
 * 결과는 { ok, sequence } 나 { ok: false, error } 다.
 */
function sequenceFromRecording(recording) {
  const fail = (error) => ({ ok: false, error });
  if (!sqIsObj(recording)) return fail(`The recording must be { "start", "events" } (got ${sqGot(recording)}).`);
  const extra = sqExtra(recording, ['start', 'events'], 'The recording');
  if (extra) return fail(extra);
  const start = sqStart(recording.start === undefined ? {} : recording.start, 'start');
  if (start.error) return fail(start.error);
  if (!Array.isArray(recording.events)) return fail(`The recording needs "events", a list (got ${sqGot(recording.events)}).`);
  if (recording.events.length > SQ_LIMITS.events) return fail(`The recording has ${recording.events.length} events; the limit is ${SQ_LIMITS.events}.`);
  const events = [];
  for (let i = 0; i < recording.events.length; i += 1) {
    const e = recording.events[i];
    const where = `events[${i}]`;
    if (!sqIsObj(e)) return fail(`${where} must be an object (got ${sqGot(e)}).`);
    if (!sqFinite(e.at) || e.at < 0) return fail(`${where}.at must be a number of milliseconds, 0 or more (got ${sqGot(e.at)}).`);
    if (e.do === 'view') {
      const x = sqExtra(e, ['at', 'do', 'box'], where);
      if (x) return fail(x);
      const box = sqBox(e.box, `${where}.box`);
      if (box.error) return fail(box.error);
      events.push({ at: e.at, do: 'view', box: box.value, i });
    } else if (e.do === 'unfold' || e.do === 'fold') {
      const x = sqExtra(e, ['at', 'do', 'node'], where);
      if (x) return fail(x);
      const bad = sqIdError(e.node, `${where}.node`);
      if (bad) return fail(bad);
      events.push({ at: e.at, do: e.do, node: e.node, i });
    } else return fail(`${where}.do must be "unfold", "fold" or "view" (got ${sqGot(e.do)}).`);
  }
  events.sort((a, b) => a.at - b.at || a.i - b.i);
  // 이어진 보는 곳 바꾸기를 하나로 합친다. 합친 것은 처음 사건의 때에 시작하고 마지막 사건의 때까지 이어진 것으로 본다
  const actions = [];
  for (const e of events) {
    const last = actions[actions.length - 1];
    if (e.do === 'view' && last && last.do === 'view' && (e.at - last.lastAt) / 1000 <= SQ_VIEW_MERGE) {
      last.box = e.box;
      last.lastAt = e.at;
      continue;
    }
    actions.push({ do: e.do, node: e.node, box: e.box, at: e.at, lastAt: e.at });
  }
  const steps = [];
  actions.forEach((a, k) => {
    const seconds = SQ_SECONDS[a.do];
    if (a.do === 'view') steps.push({ do: 'view', target: { box: { x: sqRound(a.box.x, 1), y: sqRound(a.box.y, 1), w: Math.max(sqRound(a.box.w, 1), 0.1), h: Math.max(sqRound(a.box.h, 1), 0.1) } }, seconds });
    else steps.push({ do: a.do, node: a.node, seconds });
    const next = actions[k + 1];
    if (!next) return;
    const rest = sqRound(Math.min(SQ_WAIT_MAX, (next.at - a.lastAt) / 1000 - seconds), 2);
    if (rest >= SQ_LIMITS.stepMin) steps.push({ do: 'wait', seconds: rest });
  });
  const checked = sqCheck({ start: start.value, steps }, null);
  if (!checked.ok) return fail(`The recording cannot be played: ${checked.error}`);
  return { ok: true, sequence: checked.sequence };
}

/**
 * 화면이 쓰는 녹화 도우미. 시각(밀리초)은 화면이 넘긴다(모듈은 시계를 읽지 않는다). 앞 사건보다 이른 시각은 앞 사건의 시각으로 본다.
 * 사건이 한도(10000)를 넘으면 더하지 않고 false 를 돌려준다. done() 은 그때까지의 녹화를 복사해 돌려준다.
 */
function createRecording(start) {
  const s = sqStart(start === undefined ? {} : start, 'start');
  if (s.error) throw new Error(s.error);
  const events = [];
  let last = 0;
  const time = (at) => {
    if (!sqFinite(at) || at < 0) throw new Error(`at must be a number of milliseconds, 0 or more (got ${sqGot(at)}).`);
    last = Math.max(last, sqRound(at, 0));
    return last;
  };
  const add = (e) => {
    if (events.length >= SQ_LIMITS.events) return false;
    events.push(e);
    return true;
  };
  const node = (at, id, kind) => {
    const bad = sqIdError(id, 'node');
    if (bad) throw new Error(bad);
    return add({ at: time(at), do: kind, node: id });
  };
  const copyView = (v) => (v === 'all' ? 'all' : v.box ? { box: { ...v.box } } : { ...v });
  return {
    unfold: (at, id) => node(at, id, 'unfold'),
    fold: (at, id) => node(at, id, 'fold'),
    view(at, box) {
      const b = sqBox(box, 'box');
      if (b.error) throw new Error(b.error);
      return add({ at: time(at), do: 'view', box: { x: sqRound(b.value.x, 1), y: sqRound(b.value.y, 1), w: Math.max(sqRound(b.value.w, 1), 0.1), h: Math.max(sqRound(b.value.h, 1), 0.1) } });
    },
    done: () => ({ start: { folded: s.value.folded.slice(), view: copyView(s.value.view) }, events: events.map((e) => (e.box ? { ...e, box: { ...e.box } } : { ...e })) }),
  };
}

const SEQUENCE_GUIDE = SQ_GUIDE;
// sequence:end

export { SQ_EASES, SQ_SECONDS, SQ_LIMITS, SQ_PREFIX, SEQUENCE_GUIDE, checkSequence, sequenceTimeline, animatedSvg, sequenceFromRecording, createRecording };
