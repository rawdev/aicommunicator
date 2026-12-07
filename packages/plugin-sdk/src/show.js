// AI 가 사람의 화면에서 가리켜 보이는 곳(draft_ai_show_on_screen.md 6절). 호스트가 화면에 { aic: 1, event: "show", targets, zoom, id } 를 넘기면
// 화면은 그 record 들을 AI 강조색으로 칠하고, 접힌 곳 뒤면 펴고, 화면 밖이면 옮기고, zoom 이면 그 둘레를 보는 곳에 맞춘다. 사람이 띠를 닫으면
// { aic: 1, event: "show-clear", id } 가 온다. 이 파일은 그 가운데 플러그인을 모르는 부분(메시지 읽기와 보는 곳 계산)이다.
// 이 파일은 타입 없는 보통 JavaScript 다. 화면(ui/index.html)은 플러그인의 build.mjs 가 아래 "show:begin" 과 "show:end" 사이를 화면 파일의
// 같은 표시 사이에 넣어 쓴다(sequence.js 와 같다). 그래서 표시 사이의 글은 import 없이 혼자 돌고, export 는 끝 표시 뒤에 둔다. DOM 을 쓰지 않는다.

// show:begin
/** 보인 곳에 맞출 때의 가장 큰 확대 배율(6절 4번). 화면의 확대 한도가 더 작으면 그것을 쓴다. */
const SHOW_ZOOM_MAX = 4;
/** 보인 곳을 옮기거나 맞출 때 둘레에 남기는 여백(화면 픽셀). */
const SHOW_PADDING = 40;
/** 같은 id 를 다시 받지 않으려고 기억하는 보인 것의 수. */
const SHOW_SEEN_KEPT = 50;
/** 한 번에 받는 record 수와 id 의 길이. 코어의 show_on_screen 한도(200)와 같다. */
const SHOW_LIMITS = { targets: 200, idLength: 200 };

/**
 * 호스트가 넘긴 show 메시지를 읽는다. 모양이 틀렸거나 이미 받은 id 면 null 이다. seen 은 화면이 지니는 배열이고 받은 id 를 여기에 적는다.
 * targets 는 글자인 것만 남기고 같은 것은 한 번만 둔다.
 */
function showRead(d, seen) {
  if (!d || typeof d !== 'object' || d.event !== 'show') return null;
  if (typeof d.id !== 'string' || d.id === '' || d.id.length > SHOW_LIMITS.idLength) return null;
  if (!Array.isArray(d.targets)) return null;
  if (seen.includes(d.id)) return null;
  seen.push(d.id);
  if (seen.length > SHOW_SEEN_KEPT) seen.splice(0, seen.length - SHOW_SEEN_KEPT);
  const targets = [];
  // 화면의 말 바꾸기 함수 t() 를 가리지 않게 t 라는 이름을 쓰지 않는다(html-design 의 lang.test.ts)
  for (const one of d.targets) {
    if (typeof one !== 'string' || one === '' || one.length > SHOW_LIMITS.idLength || targets.includes(one)) continue;
    targets.push(one);
    if (targets.length >= SHOW_LIMITS.targets) break;
  }
  return { id: d.id, targets, zoom: d.zoom === true };
}

/** 사람이 띠를 닫은 show-clear 가 지금 보이는 것(current, showRead 의 결과나 null)을 지우는가. */
function showClears(d, current) {
  return !!current && !!d && typeof d === 'object' && d.event === 'show-clear' && d.id === current.id;
}

/** 배치 좌표의 네모들({ x, y, w, h })을 모두 둘러싼 네모. 없으면 null 이다. */
function showBox(boxes) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of boxes) {
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
    const w = Number.isFinite(b.w) ? Math.max(0, b.w) : 0;
    const h = Number.isFinite(b.h) ? Math.max(0, b.h) : 0;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + w);
    y1 = Math.max(y1, b.y + h);
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * 보인 곳(box, 배치 좌표)을 보이게 하는 보는 곳. view 는 { k, tx, ty }(화면 = 배치 * k + t), size 는 그리는 곳의 { w, h }(화면 픽셀)다.
 * zoom 이면 둘레에 여백을 두고 그 네모를 보는 곳에 맞추고 가운데에 둔다. 배율은 SHOW_ZOOM_MAX 와 opts.max 가운데 작은 것을 넘지 않고 opts.min 보다
 * 작아지지 않는다. zoom 이 아니면 배율을 그대로 두고, 이미 여백 안에 다 보이면 움직이지 않으며, 아니면 그 네모를 가운데로 옮긴다.
 */
function showView(view, box, size, opts) {
  const o = opts || {};
  const pad = Number.isFinite(o.padding) ? o.padding : SHOW_PADDING;
  const W = Math.max(1, size.w);
  const H = Math.max(1, size.h);
  const bw = Math.max(1, box.w);
  const bh = Math.max(1, box.h);
  let k = view.k;
  if (o.zoom) {
    const cap = Math.min(SHOW_ZOOM_MAX, Number.isFinite(o.max) ? o.max : SHOW_ZOOM_MAX);
    k = Math.min(cap, Math.max(1, W - 2 * pad) / bw, Math.max(1, H - 2 * pad) / bh);
    if (Number.isFinite(o.min)) k = Math.max(o.min, k);
  } else {
    const sx0 = box.x * k + view.tx;
    const sy0 = box.y * k + view.ty;
    const inside = sx0 >= pad && sy0 >= pad && sx0 + box.w * k <= W - pad && sy0 + box.h * k <= H - pad;
    if (inside) return { k: view.k, tx: view.tx, ty: view.ty };
  }
  return { k, tx: W / 2 - (box.x + box.w / 2) * k, ty: H / 2 - (box.y + box.h / 2) * k };
}
// show:end

export { SHOW_ZOOM_MAX, SHOW_PADDING, SHOW_SEEN_KEPT, SHOW_LIMITS, showRead, showClears, showBox, showView };
