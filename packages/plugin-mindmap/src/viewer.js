// 마인드맵을 그리는 글과, 혼자 열리는 HTML 파일(renderOutput 의 html)의 보기(docs/ko/plugins/mindmap.md 8절).
// 이 파일은 타입 없는 보통 JavaScript 다. SVG 파일(logic.ts 의 svgText)과 HTML 파일이 같은 그리기 함수(mmMapSvg)를 써서 모양이 같다.
// HTML 파일의 틀(쪽, 부분, CSP, 확대와 옮기기, 도구 줄)은 SDK 의 @aic/plugin-sdk/html-page 가 맡고, 여기에는 마인드맵의 그리기, 접기, 데이터
// 읽기만 둔다. build.mjs 가 layout.js 의 layout, html-page.js 의 htmlview, 이 파일의 viewer 표시 사이 글을 차례로 이어 HTML 파일에 넣을
// 고정 스크립트를 만들고(@aic/plugin-sdk/html-script), 그 글과 sha256 을 src/viewer-source.js 에 적는다. viewer.test.ts 가 같은지 본다.
// 고정 스크립트에는 작업의 글이 들지 않는다. 그림의 데이터는 부분 안의 <script type="application/json"> 에서 읽는다.
// 표시 사이의 글은 브라우저에서 앞의 두 표시 사이 글과 함께 돈다. 그 밖의 함수는 논리(QuickJS)가 쓴다.
import { htmlPage, htmlPart, htmlText, htmlViewButton, htmlViewData, htmlViewZoom } from '@aic/plugin-sdk/html-page';
import { layoutMap } from './layout.js';

// viewer:begin
const MV_STROKE = { red: '#d64545', orange: '#e07b1f', yellow: '#b98c00', green: '#3a9a4a', teal: '#1f9c95', blue: '#2f7fd6', purple: '#8a55d6', gray: '#6b7280' };
const MV_TINT = { red: '#fde8e8', orange: '#fdeedd', yellow: '#fbf3cf', green: '#e3f4e6', teal: '#dcf3f1', blue: '#e1edfb', purple: '#eee6fb', gray: '#eceef1' };
const MV_FONT = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
// 접힌 표시는 마인드맵 화면(ui/index.html 의 .toggle)의 밝은 모습과 같다. 바탕은 --map-bg, 선과 글은 --muted 다
const MV_MARK_FILL = '#ffffff';
const MV_MARK_INK = '#5f6771';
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
 * 작업에서 온 글(노드 이름, 연결선 이름, id)은 모두 htmlText(SDK)로 바꿔 적는다. 나머지는 배치가 낸 수와 정해 둔 색이다.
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
    if (l.label) out.push(`<text x="${l.lx}" y="${l.ly + 4}" text-anchor="middle" font-size="12" fill="#374151" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round">${htmlText(l.label)}</text>`);
  }
  for (const n of m.nodes) {
    const stroke = mvColor(MV_STROKE, n.color ?? 'gray');
    const fill = n.depth === 0 ? '#1f2937' : n.depth === 1 ? mvColor(MV_TINT, n.color ?? 'gray') : '#ffffff';
    const box = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.depth === 0 ? 14 : 8}" fill="${fill}" stroke="${n.depth === 0 ? '#1f2937' : stroke}" stroke-width="${n.depth === 1 ? 2 : 1.5}"/>`;
    const top = n.y + (n.h - n.lines.length * n.lineH) / 2;
    const spans = n.lines.map((line, i) => `<tspan x="${mvRound(n.x + n.w / 2)}" y="${mvRound(top + i * n.lineH + (n.lineH - n.size) / 2 + n.size * 0.82)}">${htmlText(line)}</tspan>`).join('');
    const text = `<text text-anchor="middle" font-size="${n.size}"${n.depth === 0 ? ' font-weight="600"' : ''} fill="${n.depth === 0 ? '#ffffff' : '#111827'}">${spans}</text>`;
    const mark = n.collapsed ? mvFoldMark(n) : '';
    if (o.interactive && n.childCount > 0) {
      const name = htmlText(`${n.collapsed ? 'Unfold' : 'Fold'} ${n.lines.join(' ')}`);
      out.push(`<g class="mm-node" data-node="${htmlText(n.id)}" tabindex="0" role="button" aria-expanded="${n.collapsed ? 'false' : 'true'}" aria-label="${name}">${box}${text}${mark || mvOpenMark(n)}</g>`);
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
 * HTML 파일에서 마인드맵 부분 하나(root, data-aic-part="aic.mindmap")를 켠다. 고정 스크립트의 htmlViewParts 가 쪽의 마인드맵 부분마다 부른다.
 * 부분의 데이터 칸(JSON)을 읽어 layoutMap 으로 배치하고 mmMapSvg 로 다시 그린다. 확대와 옮기기는 SDK 의 htmlViewZoom 이 한다.
 * 노드를 누르거나 초점을 둔 노드에서 Enter 나 Space 를 누르면 그 아래를 접거나 펴고, 누른 노드는 화면의 같은 자리에 남는다.
 * 가운데 주제를 접으면 가운데 주제만 남고, [Fold all] 은 가운데 주제를 뺀 아래 노드가 있는 노드를 모두 접는다.
 * win 은 window 다(시험은 가짜를 준다). 데이터가 없거나 틀리면 아무것도 하지 않아 처음의 멈춘 그림이 그대로 남는다.
 */
function mmViewerStart(part, win) {
  const data = htmlViewData(part);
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
  const boxOf = (id) => lay.nodes.find((b) => b.id === id) || null;
  const nodeOf = (target) => (target && typeof target.closest === 'function' ? target.closest('[data-node]') : null);
  const zoom = htmlViewZoom(part, win, {
    content: () => ({ width: lay.width, height: lay.height }),
    onClick: (ev) => {
      const el = nodeOf(ev.target);
      if (el) toggle(el.getAttribute('data-node'));
    },
  });
  if (!zoom) return;
  const stage = zoom.stage;
  const byId = (id) => {
    for (const el of stage.querySelectorAll('[data-node]')) if (el.getAttribute('data-node') === id) return el;
    return null;
  };
  const foldBtn = htmlViewButton(part, 'fold');
  const unfoldBtn = htmlViewButton(part, 'unfold');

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
    const v = zoom.get();
    if (before && after) zoom.set({ k: v.k, tx: v.tx + (before.x - after.x) * v.k, ty: v.ty + (before.y - after.y) * v.k });
    else zoom.show();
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
  stage.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const el = nodeOf(ev.target);
    if (!el) return;
    ev.preventDefault();
    toggle(el.getAttribute('data-node'));
  });
  if (foldBtn) foldBtn.addEventListener('click', foldAll);
  if (unfoldBtn) unfoldBtn.addEventListener('click', unfoldAll);

  // htmlViewZoom 이 부분을 켠 뒤(창 전체나 정한 높이) 무대의 크기를 재고 처음의 멈춘 그림을 누를 수 있는 그림으로 바꾼다
  render();
  zoom.fit();
}
// viewer:end

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 독립 SVG 파일의 글(renderOutput 의 svg). 여는 태그 다음 줄에 만든 플러그인과 기준을 주석으로 적는다. */
function mmSvgFile(m, meta, transparent) {
  const drawn = mmMapSvg(m, { xmlns: SVG_NS, transparent });
  const at = drawn.indexOf('\n') + 1;
  return `${drawn.slice(0, at)}<!-- ${htmlText(meta).replace(/--/g, '- -')} -->\n${drawn.slice(at)}`;
}

/** HTML 파일의 부분이 쓰는 플러그인 id. 고정 스크립트의 마지막 문장(build.mjs)도 같은 id 로 부분을 찾는다. */
const MM_PART = 'aic.mindmap';

// 도구 줄에서 확대 버튼 셋 뒤에 놓는 마인드맵의 버튼. 아이콘은 마인드맵 화면의 도구 줄과 같다
const MM_BUTTONS = [
  { act: 'fold', label: 'Fold all', icon: 'M7 4l5 5 5-5 M7 20l5-5 5 5' },
  { act: 'unfold', label: 'Unfold all', icon: 'M7 9l5-5 5 5 M7 15l5 5 5-5' },
];

// 마인드맵 부분에만 쓰는 CSS. 쪽과 부분의 틀은 SDK 의 CSS(HTML_VIEW_CSS)가 맡는다. 한 쪽의 다른 부분과 섞이지 않게 이 부분 아래로 좁힌다
const MM_CSS = [
  `[data-aic-part="${MM_PART}"] .mm-node { cursor: pointer; }`,
  `[data-aic-part="${MM_PART}"] .mm-node:focus { outline: none; }`,
  `[data-aic-part="${MM_PART}"] .mm-node:focus-visible > rect { stroke: #1f6a8c; stroke-width: 3.5; }`,
  `[data-aic-part="${MM_PART}"] .mm-open { opacity: 0; }`,
  `[data-aic-part="${MM_PART}"] .mm-node:hover .mm-open, [data-aic-part="${MM_PART}"] .mm-node:focus-visible .mm-open { opacity: 1; }`,
].join('\n');

/**
 * HTML 쪽에 넣는 마인드맵 부분 하나(SDK 의 htmlPart). 작업에서 온 글은 부분의 이름과 처음의 멈춘 SVG 에는 htmlText 로 바꿔 적고, 그림
 * 데이터는 htmlJson 으로 부분의 데이터 칸에 적는다. 스크립트가 꺼져 있으면 멈춘 SVG 가 모두 편 그림으로 보인다.
 * script 와 hash 는 빌드 때 만든 고정 스크립트와 그 sha256(viewer-source.js)이다. 여러 부분을 한 쪽에 넣어도 스크립트는 한 번만 든다.
 */
function mmViewerPart(parts) {
  return htmlPart({
    plugin: MM_PART,
    label: `Mind map: ${parts.title}`,
    barLabel: 'Mind map view',
    buttons: MM_BUTTONS,
    content: mmMapSvg(parts.map).trimEnd(),
    data: parts.data,
    css: MM_CSS,
    script: parts.script,
    hash: parts.hash,
  });
}

/**
 * 혼자 열리는 HTML 파일 하나의 글(renderOutput 의 html). 마인드맵 부분 하나가 창 전체를 쓰는 쪽이다(SDK 의 htmlPage, fill).
 * 작업에서 온 글은 <title>, 부분의 이름, 멈춘 SVG(바꿔 적는다)와 데이터 칸(htmlJson)에만 든다. 실행되는 것은 빌드 때 정한 고정
 * 스크립트(script)뿐이고 CSP 가 그 sha256(hash, base64)만 허락한다. 바깥 주소는 하나도 없다.
 */
function mmViewerHtml(parts) {
  return htmlPage({ title: parts.title, meta: parts.meta, fill: true, body: [mmViewerPart(parts)] });
}

export { MM_PART, mmMapSvg, mmSvgFile, mmViewerHtml, mmViewerPart, mmViewerStart };
