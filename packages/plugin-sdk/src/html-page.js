// 혼자 열리는 HTML 파일의 공통 부분(rawdev 2026-12-05). 플러그인의 출력을 파일 하나로 디스크, 메일 첨부, 인터넷 없는 곳에서 연다.
// 파일은 "부분(part)" 들로 이룬다. 부분 하나는 플러그인 하나의 그림 하나다. 멈춘 그림(스크립트가 없을 때 보인다), 그 부분의 JSON 데이터 칸,
// 도구 줄을 한 요소(data-aic-part="플러그인 id") 안에 담는다. 한 쪽에 같은 플러그인이나 다른 플러그인의 부분이 여럿 들 수 있다.
// 플러그인 하나만 내는 HTML 파일은 부분 하나가 창 전체를 쓰는 쪽(fill)이다. 그림 하나만 있는 화면은 html-picture.js 의 그림 부분(img)을 쓴다.
//
// 이 파일은 타입 없는 보통 JavaScript 이고 import 가 없다. 세 곳에서 쓴다.
// - 논리(QuickJS, crypto 와 DOM 이 없다): htmlPart 가 부분 하나의 글을, htmlPage 가 부분과 둘레 글로 쪽 하나를 만든다. 쪽의 CSP 는 든
//   플러그인마다 하나인 고정 스크립트의 sha256 만 허락한다.
// - 브라우저: "htmlview:begin" 과 "htmlview:end" 표시 사이. 플러그인의 build.mjs 가 이 글을 자기 그리기 글과 이어 붙여 고정 스크립트를
//   만든다(@aic/plugin-sdk/html-script). 표시 사이는 import 없이 혼자 돌고, 시각, 난수, 타이머, 바깥 요청을 쓰지 않는다.
// - 표시 사이의 htmlText 는 두 쪽이 같이 쓴다(그림을 그리는 글이 논리와 브라우저에서 같다).
// 고정 스크립트에는 작업의 글이 들지 않는다. 작업의 글은 htmlText 로 바꿔 적은 마크업이나 JSON 데이터 칸(htmlJson)에만 든다.

// htmlview:begin
/** 확대의 한도. 큰 그림은 맞춘 배율보다 더 작게 줄이지는 않는다. */
const HV_ZOOM_MAX = 4;
const HV_ZOOM_MIN = 0.2;
/** 누르기와 끌기를 가르는 거리(픽셀, 가로와 세로의 합). 이보다 덜 움직인 누르기는 누르기다. */
const HV_DRAG = 5;
/** + 와 - 버튼 한 번의 배율. */
const HV_STEP = 1.25;

/** XML 과 HTML 의 글과 속성 값으로 바꿔 적는다. 제어 문자는 뺀다. 속성 값은 늘 큰따옴표로 감싼다. */
const htmlText = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 부분(root) 안의 JSON 데이터 칸을 읽는다. 칸이 없거나 JSON 이 틀리면 null 이다. */
function htmlViewData(root) {
  const el = root && typeof root.querySelector === 'function' ? root.querySelector('script[data-aic-data]') : null;
  if (!el) return null;
  try {
    return JSON.parse(el.textContent);
  } catch (e) {
    return null;
  }
}

/** 부분(root)의 도구 줄 버튼. act 는 htmlPart 의 buttons 에 준 이름이다. 없으면 null 이다. */
function htmlViewButton(root, act) {
  return root.querySelector(`[data-aic-act="${act}"]`);
}

/**
 * 쪽에서 이 플러그인(plugin, 플러그인 id)의 부분을 모두 찾아 하나씩 start(root, win)로 켠다. 고정 스크립트의 끝에서 한 번 부른다.
 * 이미 켠 부분(data-aic-started)은 다시 켜지 않는다. 한 부분이 오류를 내도 다른 부분은 켜고, 오류는 콘솔에 적는다.
 */
function htmlViewParts(doc, win, plugin, start) {
  for (const root of doc.querySelectorAll('[data-aic-part]')) {
    if (root.getAttribute('data-aic-part') !== plugin || root.hasAttribute('data-aic-started')) continue;
    root.setAttribute('data-aic-started', '');
    try {
      start(root, win);
    } catch (e) {
      if (win.console) win.console.error(e);
    }
  }
}

/**
 * 부분 하나의 확대와 옮기기. 무대(data-aic-stage) 안의 svg 의 viewBox 를 바꿔서 한다. 무대의 svg 를 바꿔 그려도(innerHTML) 그대로 돈다.
 * 무대에 svg 가 없고 그림(img)이 있으면 그 그림을 CSS transform 으로 옮기고 키운다(SDK 의 그림 부분, html-picture.js).
 * 휠은 커서 아래 점을, + 와 - 는 무대 가운데를 그대로 두고, 맞춤은 그림 전체를 가운데에 놓는다(맞출 때 fitMax 배보다 키우지 않는다.
 * 키워 채우는 곳은 아래).
 * 끌면 옮기고(HV_DRAG 픽셀 안의 흔들림은 누르기), 두 손가락은 그 사이를 따라 확대한다. 끈 뒤의 click 은 onClick 에 넘기지 않는다.
 * 창 크기가 바뀌면 사람이 확대하거나 옮기지 않았을 때만 다시 맞춘다.
 *
 * 쪽이 부분 하나로 창 전체를 쓰면(body 의 aic-fill) 휠과 한 손가락은 늘 이 부분을 움직인다. 문서 안에 든 부분은 문서를 그대로 내릴 수
 * 있어야 하므로, 사람이 그 부분을 누른 뒤(aic-active)나 Ctrl(맥은 Command)과 함께일 때만 휠로 확대하고, 누르기 전의 한 손가락은
 * 문서를 내린다. 마우스가 부분 밖으로 나가거나 부분 밖을 누르면 다시 문서가 휠을 받는다. 문서 안의 부분 높이는 멈춘 그림의 높이에서
 * 정하고 CSS 가 200 픽셀과 창 높이의 80% 사이로 둔다(--aic-h).
 *
 * 부분이 CSS transform 으로 줄거나 커진 곳(1920 x 1080 페이지를 창에 맞추는 슬라이드)에 있어도 휠, 끌기, 두 손가락은 무대의 픽셀로 잰다.
 * 누르기와 끌기를 가르는 거리는 화면의 픽셀이다. 숨긴 곳(display: none 인 슬라이드)에서 켠 부분은 무대의 크기가 0 이므로, 처음 보일 때
 * 높이를 정하고 맞춘다. 보이게 된 것은 IntersectionObserver 로 알고, 숨긴 것을 보이는 쪽은 문서에 aic-view-shown 이벤트를 보내 그 자리에서
 * 맞추게 할 수 있다(화면에 한 번 틀린 모습이 보이지 않는다). 숨은 동안 무대의 크기가 바뀌었으면 보일 때 다시 맞추고, 창 크기가 바뀔 때
 * 숨은 무대는 건드리지 않는다.
 *
 * 부분이 data-aic-grow 를 가진 요소 안에 있으면(화면을 넣은 발표 자료의 무대) 키워 채운다. 맞출 때 fitMax 대신 zoomMax 배까지 키워 무대를
 * 채우고, 처음 높이(--aic-h)는 그림이 무대보다 좁아도 무대의 너비에 맞춘 그림의 높이다. 너비만 준 곳도 그 너비에 맞는 높이를 얻고, 높이의
 * 한도는 CSS 가 정한다. 그 밖의 부분은 이 모드가 없을 때와 같다.
 *
 * opts.content(): 그림의 네모 { x, y, width, height }(그림 단위, x 와 y 는 빼면 0). 접기 같은 것으로 그림이 바뀌면 다른 값을 낸다.
 * opts.onClick(ev): 끌지 않은 누르기. opts.zoomMin, opts.zoomMax, opts.fitMax: 한도(기본 0.2, 4, 1). 키워 채우는 곳에서는 fitMax 를 쓰지 않는다.
 * 무대가 없으면 null 이다. 켜면 부분을 aic-live 로 바꾸고 도구 줄을 보인다. 그 뒤에 그림을 그리고 fit() 을 부른다.
 * 돌려주는 것: { stage, fit, show, zoomAt, zoomBy, get, set, size }. set 은 보는 곳을 바꿔도 "사람이 움직였다" 로 치지 않는다.
 */
function htmlViewZoom(root, win, opts) {
  const o = opts || {};
  const doc = root.ownerDocument;
  const stage = root.querySelector('[data-aic-stage]');
  const bar = root.querySelector('[data-aic-bar]');
  if (!stage || !doc) return null;
  const zoomMax = o.zoomMax || HV_ZOOM_MAX;
  const zoomMin = o.zoomMin || HV_ZOOM_MIN;
  // 키워 채우는 곳(data-aic-grow 안, 화면을 넣은 발표 자료): 맞출 때 zoomMax 배까지 키우고, 처음 높이는 무대의 너비에 맞춘 그림의 높이다
  const grow = typeof root.closest === 'function' && !!root.closest('[data-aic-grow]');
  const fitMax = grow ? zoomMax : o.fitMax || 1;
  const fill = !!(doc.body && doc.body.classList.contains('aic-fill'));
  let view = { k: 1, tx: 0, ty: 0 };
  // 사람이 확대하거나 옮겼는가. 아니면 창 크기가 바뀔 때 다시 맞춘다
  let touched = false;
  let active = fill;
  // show 가 마지막으로 쓴 무대의 크기. 숨은 동안 바뀌었으면 보일 때 다시 맞춘다
  let shown = null;

  const size = () => ({ w: stage.clientWidth || 800, h: stage.clientHeight || 600 });
  /** 무대가 그려져 크기가 있는가. 숨긴 곳(display: none) 안이면 0 이다. */
  const laid = () => stage.clientWidth > 0;
  // 숨긴 곳에서 켜서 멈춘 그림의 높이를 재지 못했다. 처음 보일 때 정한다
  let pending = !fill && !laid();
  const content = () => (o.content && o.content()) || { width: 0, height: 0 };
  const fitScale = () => {
    const s = size();
    const c = content();
    return c.width ? Math.min(fitMax, s.w / c.width, s.h / c.height) : 1;
  };
  const clampZoom = (k) => Math.min(zoomMax, Math.max(Math.min(zoomMin, fitScale()), k));

  // 무대에 svg 가 있으면 그 viewBox 를, 없고 img 가 있으면 그 CSS transform 을 바꾼다(그림 단위 1 이 img 의 1 픽셀이다)
  function show() {
    const s = size();
    shown = s;
    const svg = stage.querySelector('svg');
    if (svg) {
      svg.setAttribute('viewBox', `${-view.tx / view.k} ${-view.ty / view.k} ${s.w / view.k} ${s.h / view.k}`);
      return;
    }
    const img = stage.querySelector('img');
    if (img && img.style) img.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.k})`;
  }
  function fit() {
    const s = size();
    const c = content();
    const k = fitScale();
    view = { k, tx: (s.w - c.width * k) / 2 - (c.x || 0) * k, ty: (s.h - c.height * k) / 2 - (c.y || 0) * k };
    touched = false;
    show();
  }
  /** 무대의 점(px, py)을 그대로 둔 채 배율을 바꾼다. */
  function zoomAt(factor, px, py) {
    const k = clampZoom(view.k * factor);
    view = { k, tx: px - ((px - view.tx) / view.k) * k, ty: py - ((py - view.ty) / view.k) * k };
    touched = true;
    show();
  }
  const zoomBy = (factor) => {
    const s = size();
    zoomAt(factor, s.w / 2, s.h / 2);
  };
  const activate = (on) => {
    if (fill || active === on) return;
    active = on;
    if (on) root.classList.add('aic-active');
    else root.classList.remove('aic-active');
  };

  // 끌어 옮기기와 두 손가락 확대. 손가락이나 마우스마다 자리를 적는다
  const pointers = new Map();
  let press = null;
  let pinch = null;
  let moved = false;
  // 화면의 배율. getBoundingClientRect 는 transform 을 거친 크기를, offsetWidth 는 거치기 전의 크기를 준다. offsetWidth 는 정수로
  // 반올림하므로 1 픽셀 안의 차이는 transform 이 아니다
  const ratio = (seen, laidOut) => (seen > 0 && laidOut > 0 && Math.abs(seen - laidOut) > 1 ? seen / laidOut : 1);
  /** 포인터의 자리. x 와 y 는 무대의 픽셀, cx 와 cy 는 화면의 픽셀이다. */
  const local = (ev) => {
    const r = stage.getBoundingClientRect();
    const sx = ratio(r.width, stage.offsetWidth);
    const sy = ratio(r.height, stage.offsetHeight);
    return { x: (ev.clientX - r.left) / sx, y: (ev.clientY - r.top) / sy, cx: ev.clientX, cy: ev.clientY };
  };
  const startPress = () => {
    const p = [...pointers.values()][0];
    press = p ? { x: p.x, y: p.y, cx: p.cx, cy: p.cy, tx: view.tx, ty: view.ty } : null;
  };
  const startPinch = () => {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(b.x - a.x, b.y - a.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, k: view.k, tx: view.tx, ty: view.ty };
  };
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    pointers.set(ev.pointerId, local(ev));
    if (pointers.size === 1) {
      moved = false;
      pinch = null;
      startPress();
    } else if (pointers.size === 2) {
      // 두 손가락은 누르기가 아니다
      moved = true;
      press = null;
      startPinch();
    }
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, local(ev));
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const k = clampZoom((pinch.k * (Math.hypot(b.x - a.x, b.y - a.y) || 1)) / pinch.d);
      view = { k, tx: mx - ((pinch.mx - pinch.tx) / pinch.k) * k, ty: my - ((pinch.my - pinch.ty) / pinch.k) * k };
      touched = true;
      show();
      return;
    }
    if (!press) return;
    const p = pointers.get(ev.pointerId);
    const dx = p.x - press.x;
    const dy = p.y - press.y;
    // 손의 흔들림은 화면의 픽셀로 잰다. 페이지가 작게 줄어 있어도 누르기가 끌기로 바뀌지 않는다
    if (!moved && Math.abs(p.cx - press.cx) + Math.abs(p.cy - press.cy) < HV_DRAG) return;
    if (!moved) {
      moved = true;
      stage.classList.add('aic-panning');
      try {
        stage.setPointerCapture(ev.pointerId);
      } catch (e) {
        // 이미 끝난 포인터면 잡지 못한다
      }
    }
    view = { k: view.k, tx: press.tx + dx, ty: press.ty + dy };
    touched = true;
    show();
  });
  const lift = (ev) => {
    if (!pointers.delete(ev.pointerId)) return;
    if (pointers.size === 1) {
      // 두 손가락 가운데 하나를 떼면 남은 손가락으로 이어서 옮긴다
      pinch = null;
      startPress();
    } else if (pointers.size === 0) {
      press = null;
      pinch = null;
      stage.classList.remove('aic-panning');
    }
  };
  stage.addEventListener('pointerup', lift);
  stage.addEventListener('pointercancel', lift);
  // 끌고 난 뒤의 click 은 누르기가 아니다
  stage.addEventListener('click', (ev) => {
    if (moved) {
      moved = false;
      return;
    }
    if (o.onClick) o.onClick(ev);
  });
  stage.addEventListener('wheel', (ev) => {
    // 문서 안의 부분은 누른 뒤나 Ctrl(Command)과 함께일 때만 확대한다. 아니면 문서가 그대로 내려간다
    if (!active && !ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    // 휠 한 칸(약 100)에 1.16배쯤이다. 줄이나 쪽 단위로 오는 값은 픽셀로 바꾸고, 한 번에 1.5배를 넘지 않는다
    const step = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
    const p = local(ev);
    zoomAt(Math.min(1.5, Math.max(1 / 1.5, Math.pow(1.0015, -step))), p.x, p.y);
  }, { passive: false });
  // 문서 안의 부분: 누르면 이 부분이 휠과 한 손가락을 받고, 마우스가 나가거나 밖을 누르면 문서가 받는다
  if (!fill) {
    root.addEventListener('pointerdown', () => activate(true));
    root.addEventListener('pointerleave', (ev) => {
      if (ev.pointerType === 'mouse' && pointers.size === 0) activate(false);
    });
    doc.addEventListener('pointerdown', (ev) => {
      if (!root.contains(ev.target)) activate(false);
    }, true);
  }
  const on = (act, fn) => {
    const b = htmlViewButton(root, act);
    if (b) b.addEventListener('click', fn);
  };
  on('zoom-in', () => zoomBy(HV_STEP));
  on('zoom-out', () => zoomBy(1 / HV_STEP));
  on('fit', fit);
  /**
   * 무대가 보이게 되었거나 크기가 바뀌었을 수 있다. 숨어 있으면 아무것도 하지 않는다. 숨긴 곳에서 켠 부분은 처음 보일 때 멈춘 그림의
   * 높이(그림이 무대의 너비를 넘으면 너비에 맞춘 높이, 키워 채우는 곳은 늘 너비에 맞춘 높이)를 --aic-h 로 정한다. 무대의 크기가 마지막으로 그린 때와 다르면(always 면 같아도)
   * 사람이 움직이지 않았을 때는 다시 맞추고, 움직였으면 배율과 자리를 둔 채 다시 그린다.
   */
  function relayout(always) {
    if (!laid()) return;
    let again = always;
    if (pending) {
      pending = false;
      again = true;
      const c = content();
      if (c.width > 0 && c.height > 0 && root.style && typeof root.style.setProperty === 'function') {
        root.style.setProperty('--aic-h', `${Math.round(((grow ? stage.clientWidth : Math.min(c.width, stage.clientWidth)) * c.height) / c.width)}px`);
      }
    }
    const s = size();
    if (!shown || s.w !== shown.w || s.h !== shown.h) again = true;
    if (!again) return;
    if (!touched) fit();
    else show();
  }
  win.addEventListener('resize', () => relayout(true));
  doc.addEventListener('aic-view-shown', () => relayout(false));
  if (!fill && typeof win.IntersectionObserver === 'function') {
    new win.IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) relayout(false);
    }).observe(root);
  }

  // 문서 안의 부분은 멈춘 그림의 높이를 잰 뒤에 보기를 켠다. 창 전체를 쓰는 부분은 쪽도 함께 바꾼다(CSS 의 aic-live).
  // 키워 채우는 곳은 멈춘 그림(제 너비보다 커지지 않는다) 대신 무대의 너비에 맞춘 그림의 높이를 쓴다
  const first = grow ? content() : null;
  const wide = first && first.width > 0 && first.height > 0 ? (stage.clientWidth * first.height) / first.width : 0;
  const natural = fill || pending ? 0 : Math.round(wide || stage.clientHeight || 0);
  if (natural > 0 && root.style && typeof root.style.setProperty === 'function') root.style.setProperty('--aic-h', `${natural}px`);
  root.classList.add('aic-live');
  if (fill) {
    doc.body.classList.add('aic-live');
    root.classList.add('aic-active');
  }
  if (bar) bar.hidden = false;
  return {
    stage,
    fit,
    show,
    zoomAt,
    zoomBy,
    size,
    get: () => ({ k: view.k, tx: view.tx, ty: view.ty }),
    set(v) {
      view = { k: v.k, tx: v.tx, ty: v.ty };
      show();
    },
  };
}
// htmlview:end

// ---- 논리 쪽: 부분과 쪽의 글 ----

/**
 * <script type="application/json"> 안에 넣는 JSON. <, >, &, U+2028, U+2029 를 \u 꼴로 적어 작업 글의 </script> 나 <!-- 같은 글이
 * script 를 끝내거나 HTML 의 읽기 상태를 바꾸지 못하게 한다. JSON.parse 는 같은 값으로 읽는다.
 */
const htmlJson = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** HTML 주석에 넣는 글. 바꿔 적은 뒤 -- 가 남지 않게 붙은 - 사이에 빈칸을 둔다. */
const htmlComment = (v) => htmlText(v).replace(/-(?=-)/g, '- ');

/** 확대 도구 줄의 버튼 셋. 아이콘은 24 x 24 의 path 하나다. */
const HV_ZOOM_BUTTONS = [
  { act: 'zoom-in', label: 'Zoom in', icon: 'M12 5v14 M5 12h14' },
  { act: 'zoom-out', label: 'Zoom out', icon: 'M5 12h14' },
  { act: 'fit', label: 'Fit to view', icon: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5' },
];

/** 플러그인이 CSP 에 더할 수 있는 지시와 값. 모두 파일 안의 것만 가리킨다(바깥 주소를 열지 않는다). */
const HV_CSP_EXTRA = ['img-src', 'media-src', 'font-src'];
const HV_CSP_SOURCES = ['data:', 'blob:'];

/**
 * 모든 쪽이 쓰는 CSS. 부분의 구조(data-aic-*)와 상태(aic-live, aic-active, aic-panning)만 가리키므로 플러그인의 CSS 와 섞이지 않는다.
 * 스크립트가 없으면(메일 미리보기 같은 곳) 멈춘 그림이 너비에 맞춰 보이고 도구 줄은 숨는다.
 */
const HTML_VIEW_CSS = [
  'body.aic-fill { margin: 0; background: #ffffff; }',
  'body.aic-fill.aic-live { overflow: hidden; }',
  '[data-aic-part] { position: relative; }',
  '[data-aic-stage] > svg, [data-aic-stage] > img { display: block; max-width: 100%; height: auto; }',
  '[data-aic-part].aic-live { height: clamp(200px, var(--aic-h, 480px), 80vh); overflow: hidden; background: #ffffff; border: 1px solid #dcdfe3; border-radius: 8px; }',
  'body.aic-fill [data-aic-part].aic-live { position: fixed; inset: 0; height: auto; border: 0; border-radius: 0; }',
  '[data-aic-part].aic-live > [data-aic-stage] { position: absolute; inset: 0; touch-action: manipulation; cursor: grab; user-select: none; -webkit-user-select: none; }',
  '[data-aic-part].aic-live.aic-active > [data-aic-stage] { touch-action: none; }',
  '[data-aic-part].aic-live > [data-aic-stage].aic-panning { cursor: grabbing; }',
  '[data-aic-part].aic-live > [data-aic-stage] > svg { width: 100%; height: 100%; max-width: none; }',
  // 그림(img)은 제 크기 그대로 무대의 왼쪽 위에 두고 transform 으로만 움직인다. 누르기와 끌기는 무대가 받는다(그림을 끌어 내지 않는다)
  '[data-aic-part].aic-live > [data-aic-stage] > img { position: absolute; left: 0; top: 0; max-width: none; transform-origin: 0 0; pointer-events: none; }',
  '[data-aic-bar] { position: absolute; top: 8px; right: 8px; z-index: 1; display: flex; gap: 2px; padding: 3px; background: rgba(255, 255, 255, .92); border: 1px solid #dcdfe3; border-radius: 8px; box-shadow: 0 1px 6px rgba(0, 0, 0, .12); }',
  '[data-aic-bar][hidden] { display: none; }',
  '[data-aic-bar] button { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #1f2328; cursor: pointer; }',
  '[data-aic-bar] button:hover:not([disabled]) { background: #f0f1f3; }',
  '[data-aic-bar] button[disabled] { opacity: .4; cursor: default; }',
  '[data-aic-bar] button:focus-visible { outline: 2px solid #1f6a8c; outline-offset: 1px; }',
  '[data-aic-bar] svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }',
  '@media print { [data-aic-bar] { display: none; } }',
].join('\n');

const hvFail = (what) => {
  throw new Error(`html-page: ${what}`);
};
const hvString = (v, what) => (typeof v === 'string' ? v : hvFail(`${what} must be a string`));
/** 고정 글(스크립트, CSS, 마크업)에 그 요소를 끝내거나 새 스크립트를 여는 글이 없는지 본다. */
const hvClean = (text, re, what) => (re.test(text) ? hvFail(`${what} must not contain ${re.source}`) : text);
const HV_PLUGIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HV_HASH = /^[A-Za-z0-9+/]{43}=$/;
const HV_ACT = /^[a-z][a-z0-9-]{0,39}$/;
const HV_SCRIPT_BAD = /<\/script|<script|<!--/i;
const HV_STYLE_BAD = /<\/style|<!--/i;
// 부분 안의 JSON 데이터 칸의 여는 태그. htmlJson 의 글에는 < 가 없다
const HV_DATA_OPEN = '<script type="application/json" data-aic-data>';

/**
 * 마크업에서 JSON 데이터 칸을 모두 뺀다. 여는 태그 뒤의 첫 < 가 </script> 로 시작하는 칸만 뺀다.
 * 정규식(/<script ...>[^<]*<\/script>/g)과 결과가 같다. 정규식은 QuickJS 에서 칸의 글자마다 되돌아갈 자리를 쌓아 글자당 12~15바이트를
 * 한 덩어리로 잡으므로, 실행기의 메모리 한도 64MB 에서 페이지 약 5MB 를 넘지 못했다. indexOf 는 그 덩어리가 없다(2026-12-15 측정).
 */
function hvStripData(markup) {
  let out = '';
  let at = 0;
  let from = 0;
  for (;;) {
    const i = markup.indexOf(HV_DATA_OPEN, from);
    if (i < 0) break;
    const lt = markup.indexOf('<', i + HV_DATA_OPEN.length);
    if (lt >= 0 && markup.startsWith('</script>', lt)) {
      out += markup.slice(at, i);
      at = from = lt + '</script>'.length;
    } else from = i + 1;
  }
  return out + markup.slice(at);
}

/** CSP 에 더할 지시를 검사한다. { "media-src": ["blob:"] } 꼴이고 HV_CSP_EXTRA 의 지시와 HV_CSP_SOURCES 의 값만 받는다. */
function hvCspExtra(extra, what) {
  if (extra === undefined || extra === null) return {};
  if (typeof extra !== 'object' || Array.isArray(extra)) hvFail(`${what} must be an object`);
  for (const [name, values] of Object.entries(extra)) {
    if (!HV_CSP_EXTRA.includes(name)) hvFail(`${what} may add only ${HV_CSP_EXTRA.join(', ')}, not ${name}`);
    if (!Array.isArray(values) || values.some((v) => !HV_CSP_SOURCES.includes(v))) hvFail(`${what}["${name}"] may list only ${HV_CSP_SOURCES.join(' and ')}`);
  }
  return extra;
}

/** 쪽의 CSP. hashes 는 든 고정 스크립트의 sha256(base64), extras 는 더할 지시의 목록이다. 같은 입력이면 같은 글이다. */
function htmlCsp(hashes, extras) {
  const unique = [...new Set(hashes)];
  const dirs = [
    ['default-src', ["'none'"]],
    ['script-src', unique.length ? unique.map((h) => `'sha256-${h}'`) : ["'none'"]],
    ['style-src', ["'unsafe-inline'"]],
    ['img-src', ['data:']],
    ['connect-src', ["'none'"]],
    ['form-action', ["'none'"]],
    ['base-uri', ["'none'"]],
  ];
  for (const name of HV_CSP_EXTRA) {
    const wanted = new Set();
    for (const e of extras || []) for (const v of hvCspExtra(e, 'csp')[name] || []) wanted.add(v);
    if (wanted.size === 0) continue;
    const at = dirs.find((d) => d[0] === name);
    const values = HV_CSP_SOURCES.filter((s) => wanted.has(s) || (at && at[1].includes(s)));
    if (at) at[1] = values;
    else dirs.push([name, values]);
  }
  return dirs.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}

function hvButton(b) {
  if (!b || typeof b !== 'object' || !HV_ACT.test(b.act)) hvFail('a button needs an act of lower-case letters, digits and -');
  const label = htmlText(hvString(b.label, `button ${b.act} label`));
  return `<button type="button" data-aic-act="${b.act}" title="${label}" aria-label="${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${htmlText(hvString(b.icon, `button ${b.act} icon`))}"/></svg></button>`;
}

/**
 * 부분 하나. 쪽에 넣을 마크업과, 쪽에 플러그인마다 한 번 넣을 CSS, 고정 스크립트, 그 sha256 을 함께 돌려준다.
 * p.plugin: 플러그인 id. 고정 스크립트의 htmlViewParts 가 이 id 로 부분을 찾는다.
 * p.label: 부분의 이름(스크린 리더가 읽는다). p.barLabel: 도구 줄의 이름(빼면 label).
 * p.buttons: 플러그인의 버튼 [{ act, label, icon }]. act 는 htmlViewButton 으로 찾는 이름, icon 은 24 x 24 의 path d 다.
 * p.zoom: false 면 확대 버튼 셋을 넣지 않는다(확대하지 않는 부분). 버튼이 하나도 없으면 도구 줄을 넣지 않는다.
 * p.content: 무대의 처음 마크업. 스크립트가 없어도 보이는 멈춘 그림이다. 작업의 글은 htmlText 로 바꿔 적어 둔다.
 * p.data: 부분의 JSON 데이터(빼면 데이터 칸이 없다). p.css: 플러그인의 CSS. [data-aic-part="플러그인 id"] 아래로 좁혀 쓴다.
 * p.script, p.hash: 빌드 때 만든 고정 스크립트와 그 sha256(base64). p.csp: 더할 CSP 지시(htmlCsp).
 */
function htmlPart(p) {
  if (!p || typeof p !== 'object') hvFail('htmlPart needs an object');
  const plugin = hvString(p.plugin, 'plugin');
  if (!HV_PLUGIN.test(plugin)) hvFail(`plugin "${plugin}" is not a plugin id`);
  const label = hvString(p.label, 'label');
  const buttons = [...(p.zoom === false ? [] : HV_ZOOM_BUTTONS), ...(p.buttons || [])];
  const acts = buttons.map((b) => b && b.act);
  if (new Set(acts).size !== acts.length) hvFail(`button acts must differ: ${acts.join(', ')}`);
  const content = hvClean(hvString(p.content, 'content'), /<\/?script/i, 'content');
  const lines = [`<section data-aic-part="${plugin}" aria-label="${htmlText(label)}">`];
  if (buttons.length) lines.push(`<div data-aic-bar role="toolbar" aria-label="${htmlText(p.barLabel === undefined ? label : hvString(p.barLabel, 'barLabel'))}" hidden>`, ...buttons.map(hvButton), '</div>');
  lines.push('<div data-aic-stage>', content, '</div>');
  if (p.data !== undefined) lines.push(`<script type="application/json" data-aic-data>${htmlJson(p.data)}</script>`);
  lines.push('</section>');
  return hvCheckPart({ plugin, markup: lines.join('\n'), css: p.css === undefined ? '' : p.css, script: p.script, hash: p.hash, csp: hvCspExtra(p.csp, 'csp') });
}

/** 부분의 모양을 검사한다. htmlPart 가 만들지 않은 부분(예: 코어가 플러그인에게서 받은 것)도 htmlPage 가 이것으로 본다. */
function hvCheckPart(part) {
  if (!part || typeof part !== 'object') hvFail('a part must be an object made by htmlPart');
  const plugin = hvString(part.plugin, 'part.plugin');
  if (!HV_PLUGIN.test(plugin)) hvFail(`part.plugin "${plugin}" is not a plugin id`);
  const markup = hvString(part.markup, `part ${plugin} markup`);
  if (!markup.startsWith(`<section data-aic-part="${plugin}"`) || !markup.endsWith('</section>')) hvFail(`part ${plugin} markup must be one data-aic-part section`);
  hvClean(hvStripData(markup), /<\/?script/i, `part ${plugin} markup outside its data block`);
  hvClean(hvString(part.css, `part ${plugin} css`), HV_STYLE_BAD, `part ${plugin} css`);
  hvClean(hvString(part.script, `part ${plugin} script`), HV_SCRIPT_BAD, `part ${plugin} script`);
  if (!HV_HASH.test(hvString(part.hash, `part ${plugin} hash`))) hvFail(`part ${plugin} hash must be a base64 sha256`);
  hvCspExtra(part.csp, `part ${plugin} csp`);
  return part;
}

/**
 * 혼자 열리는 HTML 쪽 하나. 실행되는 것은 든 플러그인마다 하나인 고정 스크립트뿐이고 CSP 가 그 sha256 만 허락한다. 바깥 주소는 없다.
 * p.title: 쪽의 제목(바꿔 적는다). p.meta: 머리의 주석(만든 플러그인과 기준 같은 것, 바꿔 적고 -- 를 나눈다). p.lang: 빼면 "en".
 * p.body: 차례대로 놓을 것의 목록. 글(이미 안전한 마크업, 스크립트 없음)과 htmlPart 가 만든 부분을 섞는다.
 * p.fill: true 면 부분 하나가 창 전체를 쓴다(플러그인 하나의 HTML 파일). 이때 body 의 부분은 하나여야 한다.
 * p.css: 쪽의 CSS(고정 글). p.csp: 더할 CSP 지시. 부분의 csp 도 모두 더한다.
 * p.script, p.hash: 쪽 자신의 고정 스크립트와 그 sha256(base64). 빼면 없다. 슬라이드의 이동 스크립트처럼 쪽 전체를 다루는 것이고, 빌드 때
 * 만든 것만 준다(작업의 글은 마크업이나 JSON 데이터 칸에 둔다). 부분의 스크립트 뒤에 들어가고 CSP 가 그 sha256 도 허락한다.
 * 같은 플러그인의 부분이 여럿이면 CSS 와 고정 스크립트는 한 번만 넣는다. 같은 플러그인인데 스크립트나 CSS 가 다르면 거절한다.
 */
function htmlPage(p) {
  if (!p || typeof p !== 'object') hvFail('htmlPage needs an object');
  const items = p.body;
  if (!Array.isArray(items)) hvFail('body must be a list of markup strings and parts');
  const parts = items.filter((x) => typeof x !== 'string').map(hvCheckPart);
  for (const x of items) if (typeof x === 'string') hvClean(x, /<\/?script/i, 'body markup');
  if (p.fill && parts.length !== 1) hvFail(`a page that fills the window holds exactly one part, not ${parts.length}`);
  const plugins = new Map();
  for (const part of parts) {
    const seen = plugins.get(part.plugin);
    if (!seen) plugins.set(part.plugin, part);
    else if (seen.script !== part.script || seen.hash !== part.hash || seen.css !== part.css) hvFail(`parts of ${part.plugin} must share one script and one css`);
  }
  const used = [...plugins.values()];
  if ((p.script === undefined) !== (p.hash === undefined)) hvFail('script and hash of the page go together');
  const own = p.script === undefined ? null : { script: hvClean(hvString(p.script, 'script'), HV_SCRIPT_BAD, 'script'), hash: hvString(p.hash, 'hash') };
  if (own && !HV_HASH.test(own.hash)) hvFail('hash must be a base64 sha256');
  const csp = htmlCsp([...used.map((x) => x.hash), ...(own ? [own.hash] : [])], [...parts.map((x) => x.csp), p.csp]);
  const css = [used.length ? HTML_VIEW_CSS : '', ...used.map((x) => x.css), p.css === undefined ? '' : hvClean(hvString(p.css, 'css'), HV_STYLE_BAD, 'css')].filter((x) => x !== '');
  const lines = [
    '<!doctype html>',
    `<html lang="${htmlText(p.lang === undefined ? 'en' : hvString(p.lang, 'lang'))}">`,
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${htmlText(hvString(p.title, 'title'))}</title>`,
  ];
  if (p.meta !== undefined && p.meta !== '') lines.push(`<!-- ${htmlComment(hvString(p.meta, 'meta'))} -->`);
  if (css.length) lines.push(`<style>\n${css.join('\n')}\n</style>`);
  lines.push('</head>', p.fill ? '<body class="aic-fill">' : '<body>');
  for (const x of items) lines.push(typeof x === 'string' ? x : x.markup);
  for (const x of used) lines.push(`<script>${x.script}</script>`);
  if (own) lines.push(`<script>${own.script}</script>`);
  lines.push('</body>', '</html>');
  return `${lines.join('\n')}\n`;
}

export { HTML_VIEW_CSS, HV_CSP_EXTRA, HV_CSP_SOURCES, htmlComment, htmlCsp, htmlJson, htmlPage, htmlPart, htmlText, htmlViewButton, htmlViewData, htmlViewParts, htmlViewZoom };
