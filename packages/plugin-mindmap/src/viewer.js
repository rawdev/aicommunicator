// 마인드맵을 그리는 글과, 혼자 열리는 HTML 파일(renderOutput 의 html)의 보기(docs/ko/plugins/mindmap.md 8절).
// 이 파일은 타입 없는 보통 JavaScript 다. SVG 파일(logic.ts 의 svgText)과 HTML 파일이 같은 그리기 함수(mmMapSvg)를 써서 모양이 같다.
// build.mjs 가 layout.js 의 "layout:begin" 과 "layout:end" 사이와 이 파일의 "viewer:begin" 과 "viewer:end" 사이를 이어 붙여 HTML 파일에 넣을
// 고정 스크립트(mmViewerScript)를 만들고, 그 글과 sha256 을 src/viewer-source.js 에 적는다. viewer.test.ts 가 그 파일이 두 원본과 같은지 본다.
// 고정 스크립트에는 작업의 글이 들지 않는다. 그림의 데이터는 HTML 의 <script type="application/json"> 에서 읽는다.
// 표시 사이의 글은 브라우저에서 layout.js 의 표시 사이 글과 함께 돈다. 그 밖의 함수는 논리(QuickJS)와 build.mjs 가 쓴다.
import { layoutMap } from './layout.js';

// viewer:begin
const MV_STROKE = { red: '#d64545', orange: '#e07b1f', yellow: '#b98c00', green: '#3a9a4a', teal: '#1f9c95', blue: '#2f7fd6', purple: '#8a55d6', gray: '#6b7280' };
const MV_TINT = { red: '#fde8e8', orange: '#fdeedd', yellow: '#fbf3cf', green: '#e3f4e6', teal: '#dcf3f1', blue: '#e1edfb', purple: '#eee6fb', gray: '#eceef1' };
const MV_FONT = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
// 접힌 표시는 마인드맵 화면(ui/index.html 의 .toggle)의 밝은 모습과 같다. 바탕은 --map-bg, 선과 글은 --muted 다
const MV_MARK_FILL = '#ffffff';
const MV_MARK_INK = '#5f6771';
/** 확대의 한도. 큰 그림은 창에 맞춘 배율보다 더 작게 줄이지는 않는다. */
const MV_ZOOM_MAX = 4;
const MV_ZOOM_MIN = 0.2;
const mvXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const mvRound = (v) => Math.round(v * 10) / 10;
/** 색 이름으로 표의 값을 찾는다. 표에 없는 이름(Object 의 속성 이름 포함)은 회색이다. */
const mvColor = (table, name) => (Object.prototype.hasOwnProperty.call(table, name) ? table[name] : table.gray);

/** 노드 옆의 동그라미 자리. 가운데 주제는 양쪽에 가지가 있어 아래쪽 가운데, 다른 노드는 바깥쪽 옆이다(화면과 같다). */
function mvMarkAt(n) {
  return {
    cx: mvRound(n.depth === 0 ? n.x + n.w / 2 : n.side === 'left' ? n.x - 10 : n.x + n.w + 10),
    cy: mvRound(n.depth === 0 ? n.y + n.h + 10 : n.y + n.h / 2),
  };
}

/** 접힌 노드의 표시. 동그라미 안에 접혀 보이지 않는 아래 노드의 수를 적는다. */
function mvFoldMark(n) {
  const p = mvMarkAt(n);
  return `<circle cx="${p.cx}" cy="${p.cy}" r="10" fill="${MV_MARK_FILL}" stroke="${MV_MARK_INK}" stroke-width="1.2"/>`
    + `<text x="${p.cx}" y="${mvRound(p.cy + 4)}" text-anchor="middle" font-size="11" fill="${MV_MARK_INK}">${Number(n.hidden)}</text>`;
}

/** 편 노드의 작은 동그라미. 누르면 접힌다는 표시이고, HTML 파일에서는 마우스를 올리거나 초점이 있을 때만 보인다(CSS 의 .mm-open). */
function mvOpenMark(n) {
  const p = mvMarkAt(n);
  return `<circle class="mm-open" cx="${p.cx}" cy="${p.cy}" r="6" fill="${MV_MARK_FILL}" stroke="${MV_MARK_INK}" stroke-width="1.2"/>`;
}

/**
 * 배치 결과(layoutMap)를 SVG 글로 옮긴다. 밝은 바탕 하나로 그리고 스티커는 넣지 않는다(글이 코어의 메모에 있다).
 * opts.xmlns: 독립 SVG 파일이면 SVG 이름공간을 준다. HTML 안의 SVG 는 HTML 이 SVG 로 읽으므로 빼서 파일에 바깥 주소 꼴의 글이 없게 한다.
 * opts.transparent: 흰 배경 네모를 빼서 놓인 곳의 바탕이 비치게 한다.
 * opts.interactive: HTML 파일의 보기. 아래 노드가 있는 노드를 data-node, tabindex, role, aria-expanded, aria-label 을 단 g 로 묶는다.
 * 접힌 노드에는 화면처럼 동그라미와 그 아래 노드의 수를 그린다. 모두 편 그림에는 접힌 노드가 없으므로 SVG 파일은 전과 같다.
 * 작업에서 온 글(노드 이름, 연결선 이름, id)은 모두 mvXml 로 바꿔 적는다. 나머지는 배치가 낸 수와 정해 둔 색이다.
 */
function mmMapSvg(m, opts) {
  const o = opts || {};
  const out = [];
  out.push(`<svg${o.xmlns ? ` xmlns="${o.xmlns}"` : ''} width="${m.width}" height="${m.height}" viewBox="0 0 ${m.width} ${m.height}" font-family="${MV_FONT}">`);
  if (!o.transparent) out.push(`<rect width="${m.width}" height="${m.height}" fill="#ffffff"/>`);
  for (const e of m.edges) out.push(`<path d="${e.d}" fill="none" stroke="${mvColor(MV_STROKE, e.color ?? 'gray')}" stroke-width="${e.depth === 1 ? 3 : 2}" stroke-linecap="round"/>`);
  for (const l of m.links) {
    out.push(`<path d="${l.d}" fill="none" stroke="#6b7280" stroke-width="1.5" stroke-dasharray="5 4"/>`);
    out.push(`<polygon points="${l.arrow}" fill="#6b7280"/>`);
    if (l.label) out.push(`<text x="${l.lx}" y="${l.ly + 4}" text-anchor="middle" font-size="12" fill="#374151" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round">${mvXml(l.label)}</text>`);
  }
  for (const n of m.nodes) {
    const stroke = mvColor(MV_STROKE, n.color ?? 'gray');
    const fill = n.depth === 0 ? '#1f2937' : n.depth === 1 ? mvColor(MV_TINT, n.color ?? 'gray') : '#ffffff';
    const box = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.depth === 0 ? 14 : 8}" fill="${fill}" stroke="${n.depth === 0 ? '#1f2937' : stroke}" stroke-width="${n.depth === 1 ? 2 : 1.5}"/>`;
    const top = n.y + (n.h - n.lines.length * n.lineH) / 2;
    const spans = n.lines.map((line, i) => `<tspan x="${mvRound(n.x + n.w / 2)}" y="${mvRound(top + i * n.lineH + (n.lineH - n.size) / 2 + n.size * 0.82)}">${mvXml(line)}</tspan>`).join('');
    const text = `<text text-anchor="middle" font-size="${n.size}"${n.depth === 0 ? ' font-weight="600"' : ''} fill="${n.depth === 0 ? '#ffffff' : '#111827'}">${spans}</text>`;
    const mark = n.collapsed ? mvFoldMark(n) : '';
    if (o.interactive && n.childCount > 0) {
      const name = mvXml(`${n.collapsed ? 'Unfold' : 'Fold'} ${n.lines.join(' ')}`);
      out.push(`<g class="mm-node" data-node="${mvXml(n.id)}" tabindex="0" role="button" aria-expanded="${n.collapsed ? 'false' : 'true'}" aria-label="${name}">${box}${text}${mark || mvOpenMark(n)}</g>`);
    } else {
      out.push(box);
      out.push(text);
      if (mark) out.push(mark);
    }
  }
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

/**
 * HTML 파일의 보기. 그림 데이터(id="mm-data" 의 JSON)를 읽어 layoutMap 으로 배치하고 mmMapSvg 로 다시 그린다. 확대와 옮기기는 SVG 의
 * viewBox 를 바꿔서 한다. 노드를 누르거나 초점을 둔 노드에서 Enter 나 Space 를 누르면 그 아래를 접거나 펴고, 누른 노드는 화면의 같은 자리에
 * 남는다. 가운데 주제를 접으면 가운데 주제만 남고, [Fold all] 은 가운데 주제를 뺀 아래 노드가 있는 노드를 모두 접는다.
 * doc 과 win 은 document 와 window 다(시험은 가짜를 준다). 데이터가 없거나 틀리면 아무것도 하지 않아 처음의 멈춘 그림이 그대로 남는다.
 */
function mmViewerStart(doc, win) {
  const stage = doc.getElementById('mm-stage');
  const bar = doc.getElementById('mm-bar');
  const source = doc.getElementById('mm-data');
  if (!stage || !bar || !source) return;
  let data;
  try {
    data = JSON.parse(source.textContent);
  } catch (e) {
    return;
  }
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.links)) return;
  const nodes = data.nodes;
  const links = data.links;
  const root = nodes.find((n) => n && n.parent === null);
  if (!root) return;
  const ids = new Set(nodes.map((n) => n.id));
  // 아래 노드가 있는 노드. 이것만 접고 편다
  const parents = new Set(nodes.filter((n) => n.parent !== null && ids.has(n.parent)).map((n) => n.parent));
  const collapsed = new Set();
  let lay = layoutMap(nodes, links, {});
  let view = { k: 1, tx: 0, ty: 0 };
  // 사람이 확대하거나 옮겼는가. 아니면 창 크기가 바뀔 때 다시 맞춘다
  let touched = false;

  const size = () => ({ w: stage.clientWidth || 800, h: stage.clientHeight || 600 });
  const fitScale = () => {
    const s = size();
    return lay.width ? Math.min(1, s.w / lay.width, s.h / lay.height) : 1;
  };
  const clampZoom = (k) => Math.min(MV_ZOOM_MAX, Math.max(Math.min(MV_ZOOM_MIN, fitScale()), k));
  const boxOf = (id) => lay.nodes.find((b) => b.id === id) || null;
  const nodeOf = (target) => (target && typeof target.closest === 'function' ? target.closest('[data-node]') : null);
  const byId = (id) => {
    for (const el of stage.querySelectorAll('[data-node]')) if (el.getAttribute('data-node') === id) return el;
    return null;
  };
  const foldBtn = doc.getElementById('mm-fold');
  const unfoldBtn = doc.getElementById('mm-unfold');

  function fit() {
    const s = size();
    const k = fitScale();
    view = { k, tx: (s.w - lay.width * k) / 2, ty: (s.h - lay.height * k) / 2 };
  }
  function show() {
    const s = size();
    const svg = stage.querySelector('svg');
    if (svg) svg.setAttribute('viewBox', `${-view.tx / view.k} ${-view.ty / view.k} ${s.w / view.k} ${s.h / view.k}`);
  }
  function render() {
    lay = layoutMap(nodes, links, { collapsed: [...collapsed] });
    stage.innerHTML = mmMapSvg(lay, { interactive: true });
    if (foldBtn) foldBtn.disabled = [...parents].every((id) => id === root.id || collapsed.has(id)) && !collapsed.has(root.id);
    if (unfoldBtn) unfoldBtn.disabled = collapsed.size === 0;
  }
  /** 접기를 바꾸고 다시 그린다. anchor 노드는 화면의 같은 자리에 남게 보는 곳을 옮긴다. */
  function refold(change, anchor) {
    const before = boxOf(anchor);
    change();
    render();
    const after = boxOf(anchor);
    if (before && after) view = { k: view.k, tx: view.tx + (before.x - after.x) * view.k, ty: view.ty + (before.y - after.y) * view.k };
    show();
  }
  function toggle(id) {
    if (!parents.has(id) || !boxOf(id)) return;
    refold(() => {
      if (collapsed.has(id)) collapsed.delete(id);
      else collapsed.add(id);
    }, id);
    // 다시 그리면 초점이 사라진다. 같은 노드에 돌려놓아 키보드로 이어서 접고 편다
    const el = byId(id);
    if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
  }
  function foldAll() {
    refold(() => {
      collapsed.clear();
      for (const id of parents) if (id !== root.id) collapsed.add(id);
    }, root.id);
  }
  function unfoldAll() {
    refold(() => collapsed.clear(), root.id);
  }
  /** 화면의 점(px, py)을 그대로 둔 채 배율을 바꾼다. */
  function zoomAt(factor, px, py) {
    const k = clampZoom(view.k * factor);
    view = { k, tx: px - ((px - view.tx) / view.k) * k, ty: py - ((py - view.ty) / view.k) * k };
    touched = true;
    show();
  }
  const zoomCenter = (factor) => {
    const s = size();
    zoomAt(factor, s.w / 2, s.h / 2);
  };

  // 끌어 옮기기와 두 손가락 확대. 손가락이나 마우스마다 자리를 적는다
  const pointers = new Map();
  let press = null;
  let pinch = null;
  let moved = false;
  const local = (ev) => {
    const r = stage.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  const startPress = () => {
    const p = [...pointers.values()][0];
    press = p ? { x: p.x, y: p.y, tx: view.tx, ty: view.ty } : null;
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
    if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    if (!moved) {
      moved = true;
      stage.classList.add('mm-panning');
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
      stage.classList.remove('mm-panning');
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
    const el = nodeOf(ev.target);
    if (el) toggle(el.getAttribute('data-node'));
  });
  stage.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const el = nodeOf(ev.target);
    if (!el) return;
    ev.preventDefault();
    toggle(el.getAttribute('data-node'));
  });
  stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    // 휠 한 칸(약 100)에 1.16배쯤이다. 줄이나 쪽 단위로 오는 값은 픽셀로 바꾸고, 한 번에 1.5배를 넘지 않는다
    const step = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
    const p = local(ev);
    zoomAt(Math.min(1.5, Math.max(1 / 1.5, Math.pow(1.0015, -step))), p.x, p.y);
  }, { passive: false });
  const on = (id, fn) => {
    const b = doc.getElementById(id);
    if (b) b.addEventListener('click', fn);
  };
  on('mm-zoom-in', () => zoomCenter(1.25));
  on('mm-zoom-out', () => zoomCenter(1 / 1.25));
  on('mm-fit', () => {
    touched = false;
    fit();
    show();
  });
  on('mm-fold', foldAll);
  on('mm-unfold', unfoldAll);
  win.addEventListener('resize', () => {
    if (!touched) fit();
    show();
  });

  // 그림이 창 전체를 쓰게 한 뒤(CSS 의 .mm-live) 창 크기를 재고 처음의 멈춘 그림을 누를 수 있는 그림으로 바꾼다
  doc.body.classList.add('mm-live');
  bar.hidden = false;
  render();
  fit();
  show();
}
// viewer:end

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 독립 SVG 파일의 글(renderOutput 의 svg). 여는 태그 다음 줄에 만든 플러그인과 기준을 주석으로 적는다. */
function mmSvgFile(m, meta, transparent) {
  const drawn = mmMapSvg(m, { xmlns: SVG_NS, transparent });
  const at = drawn.indexOf('\n') + 1;
  return `${drawn.slice(0, at)}<!-- ${mvXml(meta).replace(/--/g, '- -')} -->\n${drawn.slice(at)}`;
}

/** HTML 파일에 넣을 고정 스크립트. layout.js 와 이 파일의 표시 사이 글을 그대로 잇는다. build.mjs 가 만들고 viewer.test.ts 가 같은지 본다. */
function mmViewerScript(layoutRegion, viewerRegion) {
  return `\n(function () {\n'use strict';\n${layoutRegion}${viewerRegion}mmViewerStart(document, window);\n})();\n`;
}

/**
 * <script type="application/json"> 안에 넣는 JSON. <, >, &, U+2028, U+2029 를 \u 꼴로 적어 노드 이름의 </script> 나 <!-- 같은 글이
 * script 를 끝내거나 HTML 의 읽기 상태를 바꾸지 못하게 한다. JSON.parse 는 같은 값으로 읽는다.
 */
const mmViewerJson = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** HTML 주석에 넣는 글. 바꿔 적은 뒤 -- 가 남지 않게 붙은 - 사이에 빈칸을 둔다. */
const mvComment = (v) => mvXml(v).replace(/-(?=-)/g, '- ');

// 위쪽 오른쪽의 작은 도구 줄. 아이콘은 마인드맵 화면의 도구 줄과 같다. 스크립트가 돌 때만 보인다
const MV_BAR = [
  '<div id="mm-bar" role="toolbar" aria-label="Mind map view" hidden>',
  '<button type="button" id="mm-zoom-in" title="Zoom in" aria-label="Zoom in"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14 M5 12h14"/></svg></button>',
  '<button type="button" id="mm-zoom-out" title="Zoom out" aria-label="Zoom out"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>',
  '<button type="button" id="mm-fit" title="Fit to window" aria-label="Fit to window"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5"/></svg></button>',
  '<button type="button" id="mm-fold" title="Fold all" aria-label="Fold all"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l5 5 5-5 M7 20l5-5 5 5"/></svg></button>',
  '<button type="button" id="mm-unfold" title="Unfold all" aria-label="Unfold all"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9l5-5 5 5 M7 15l5 5 5-5"/></svg></button>',
  '</div>',
].join('\n');

// 스크립트가 없으면(메일 미리보기 같은 곳) 멈춘 그림이 창 너비에 맞춰 보인다. 스크립트가 돌면 그림이 창 전체를 쓴다
const MV_CSS = [
  'html, body { margin: 0; background: #ffffff; }',
  '#mm-stage > svg { display: block; max-width: 100%; height: auto; }',
  'body.mm-live { overflow: hidden; }',
  'body.mm-live #mm-stage { position: fixed; inset: 0; touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; }',
  'body.mm-live #mm-stage.mm-panning { cursor: grabbing; }',
  'body.mm-live #mm-stage > svg { width: 100%; height: 100%; max-width: none; }',
  '#mm-bar { position: fixed; top: 8px; right: 8px; z-index: 1; display: flex; gap: 2px; padding: 3px; background: rgba(255, 255, 255, .92); border: 1px solid #dcdfe3; border-radius: 8px; box-shadow: 0 1px 6px rgba(0, 0, 0, .12); }',
  '#mm-bar[hidden] { display: none; }',
  '#mm-bar button { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: #1f2328; cursor: pointer; }',
  '#mm-bar button:hover:not([disabled]) { background: #f0f1f3; }',
  '#mm-bar button[disabled] { opacity: .4; cursor: default; }',
  '#mm-bar button:focus-visible { outline: 2px solid #1f6a8c; outline-offset: 1px; }',
  '#mm-bar svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }',
  '.mm-node { cursor: pointer; }',
  '.mm-node:focus { outline: none; }',
  '.mm-node:focus-visible > rect { stroke: #1f6a8c; stroke-width: 3.5; }',
  '.mm-open { opacity: 0; }',
  '.mm-node:hover .mm-open, .mm-node:focus-visible .mm-open { opacity: 1; }',
  '@media print { #mm-bar { display: none; } }',
].join('\n');

/**
 * 혼자 열리는 HTML 파일 하나의 글(renderOutput 의 html). 작업에서 온 글은 세 곳에만 든다. <title> 과 처음의 멈춘 SVG 에는 mvXml 로
 * 바꿔 적고, 그림 데이터는 mmViewerJson 으로 데이터 칸에 적는다. 실행되는 것은 빌드 때 정한 고정 스크립트(script)뿐이고 CSP 가 그
 * sha256(hash, base64)만 허락한다. 바깥 주소는 하나도 없다. 스크립트가 꺼져 있으면 멈춘 SVG 가 모두 편 그림으로 보인다.
 */
function mmViewerHtml(parts) {
  const csp = `default-src 'none'; script-src 'sha256-${parts.hash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  return `${[
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    `<title>${mvXml(parts.title)}</title>`,
    `<!-- ${mvComment(parts.meta)} -->`,
    `<style>\n${MV_CSS}\n</style>`,
    '</head>',
    '<body>',
    MV_BAR,
    '<main id="mm-stage">',
    mmMapSvg(parts.map).trimEnd(),
    '</main>',
    `<script type="application/json" id="mm-data">${mmViewerJson(parts.data)}</script>`,
    `<script>${parts.script}</script>`,
    '</body>',
    '</html>',
  ].join('\n')}\n`;
}

export { mmMapSvg, mmSvgFile, mmViewerHtml, mmViewerJson, mmViewerScript, mmViewerStart };
