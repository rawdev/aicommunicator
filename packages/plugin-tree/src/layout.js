// 트리 그림의 배치(032 39절). 멈춘 SVG 결과물(논리의 renderOutput)과 재생 순서(@aic/plugin-sdk/sequence)에 주는 배치와 그리기가
// 같은 계산을 쓴다. 한 줄에 노드 하나씩, 트리를 위에서 아래로 읽는 차례대로 들여 쓴다. 접힌 노드 아래는 배치에 들지 않고, 그만큼 아래
// 줄이 위로 올라온다. 이 파일은 타입 없는 보통 JavaScript 다. 논리는 불러 쓰고, 화면(ui/index.html)은 build.mjs 가 아래
// "layout:begin" 과 "layout:end" 사이를 화면 파일의 같은 표시 사이에 넣어 쓴다(마인드맵의 layout.js 와 같다). 그래서 표시 사이의
// 글은 import 없이 혼자 돌고, 시각, 난수, DOM 을 쓰지 않는다. 화면의 다른 이름과 겹치지 않게 이름 앞에 tree 를 붙인다.

// layout:begin
const TREE_MARGIN = 24;
const TREE_INDENT = 28;
const TREE_ROW_GAP = 8;
const TREE_PAD_X = [14, 10];
const TREE_PAD_Y = [9, 6];
const TREE_SIZE = [17, 14];
const TREE_LINE_H = [24, 20];
const TREE_MAX_TEXT = 460;
const TREE_FONT_FAMILY = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
const TREE_EDGE_ATTRS = 'fill="none" stroke="#c3c8d0" stroke-width="1.5"';
/** 움직이는 그림의 기본 크기(픽셀). 슬라이드에 넣기 좋은 16:9 다(마인드맵과 같다). */
const TREE_SEQ_SIZE = { width: 1280, height: 720 };
const treeXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 재생 순서 모듈은 그릴 글에 "on...=" 이나 "javascript:" 꼴이 있으면 실행되는 것으로 보고 거절한다. 노드 이름에 그런 글이
// 있어도("one = two") 그려지게 등호와 쌍점을 문자 참조로 적는다. 보이는 글자는 같다(마인드맵과 같다)
const treeSeqText = (v) => treeXml(v).replace(/=/g, '&#61;').replace(/:/g, '&#58;');
const treeR1 = (v) => Math.round(v * 10) / 10;

function treeCharWidth(ch, size) {
  const c = ch.codePointAt(0);
  const wide = (c >= 0x1100 && c <= 0x11ff) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff)
    || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x1f000;
  if (wide) return size;
  if (c === 32) return size * 0.3;
  if ("iljtfrI.,:;'|!()[]".includes(ch)) return size * 0.36;
  if ('mwMW@%'.includes(ch)) return size * 0.9;
  if (c >= 65 && c <= 90) return size * 0.7;
  return size * 0.58;
}
const treeTextWidth = (t, size) => [...t].reduce((w, ch) => w + treeCharWidth(ch, size), 0);

/** 낱말 단위로 줄을 나눈다. 낱말 하나가 한 줄보다 길면 글자 단위로 자른다. */
function treeWrap(text, size, max) {
  const lines = [];
  let line = '';
  const push = (word) => {
    const next = line === '' ? word : `${line} ${word}`;
    if (treeTextWidth(next, size) <= max) { line = next; return; }
    if (line !== '') lines.push(line);
    line = '';
    for (const ch of word) {
      if (line !== '' && treeTextWidth(line + ch, size) > max) { lines.push(line); line = ''; }
      line += ch;
    }
  };
  for (const w of text.split(/\s+/).filter(Boolean)) push(w);
  if (line !== '' || lines.length === 0) lines.push(line);
  return lines;
}

/**
 * 보이는 노드의 줄. nodes 는 { id, parent, title } 의 목록이고 형제의 차례대로 정렬되어 있어야 한다(논리의 project 가 주는 차례).
 * folded 는 접힌 노드 id 의 목록이다. 접힌 노드는 보이지만 그 아래는 들지 않는다. 결과는 { rows, width, height } 이고
 * 줄마다 { id, depth, parent, x, y, w, h, lines } 다. 뿌리의 왼쪽 위는 언제나 (24, 24) 라 접어도 뿌리는 움직이지 않는다.
 */
function treeLayout(nodes, rootId, folded) {
  const kids = new Map();
  const title = new Map();
  for (const n of nodes) {
    title.set(n.id, n.title);
    if (n.parent === null) continue;
    if (!kids.has(n.parent)) kids.set(n.parent, []);
    kids.get(n.parent).push(n.id);
  }
  const shut = new Set(folded || []);
  const rows = [];
  const seen = new Set();
  let y = TREE_MARGIN;
  const walk = (id, depth, parent) => {
    if (seen.has(id)) return;
    seen.add(id);
    const k = depth === 0 ? 0 : 1;
    const lines = treeWrap(title.get(id), TREE_SIZE[k], TREE_MAX_TEXT);
    const w = Math.max(...lines.map((l) => treeTextWidth(l, TREE_SIZE[k]))) + TREE_PAD_X[k] * 2;
    const h = lines.length * TREE_LINE_H[k] + TREE_PAD_Y[k] * 2;
    rows.push({ id, depth, parent, x: TREE_MARGIN + depth * TREE_INDENT, y, w: treeR1(w), h, lines });
    y += h + TREE_ROW_GAP;
    if (shut.has(id)) return;
    for (const c of kids.get(id) || []) walk(c, depth + 1, id);
  };
  if (title.has(rootId)) walk(rootId, 0, null);
  const width = rows.length ? Math.ceil(Math.max(...rows.map((r) => r.x + r.w)) + TREE_MARGIN) : 2 * TREE_MARGIN;
  const height = Math.ceil(y - TREE_ROW_GAP + TREE_MARGIN);
  return { rows, width, height };
}

/**
 * 노드 하나의 상자와 이름. [rect, text] 두 글을 돌려준다. (x, y) 는 상자의 왼쪽 위다.
 * opts.family 를 주면 text 에 글꼴을 적고(움직이는 그림은 바깥 svg 에 글꼴이 없다), opts.text 로 이름을 적는 방법을 바꾼다.
 */
function treeNodeSvg(r, x, y, opts) {
  const k = r.depth === 0 ? 0 : 1;
  const root = r.depth === 0;
  const esc = (opts && opts.text) || treeXml;
  const family = opts && opts.family ? ` font-family="${opts.family}"` : '';
  const rect = `<rect x="${x}" y="${y}" width="${r.w}" height="${r.h}" rx="${root ? 10 : 7}" fill="${root ? '#1f2937' : r.depth === 1 ? '#eef2f7' : '#ffffff'}" stroke="${root ? '#1f2937' : '#c3c8d0'}" stroke-width="1.2"/>`;
  const spans = r.lines.map((l, i) => `<tspan x="${treeR1(x + TREE_PAD_X[k])}" y="${treeR1(y + TREE_PAD_Y[k] + i * TREE_LINE_H[k] + (TREE_LINE_H[k] - TREE_SIZE[k]) / 2 + TREE_SIZE[k] * 0.82)}">${esc(l)}</tspan>`).join('');
  const text = `<text${family} font-size="${TREE_SIZE[k]}"${root ? ' font-weight="600"' : ''} fill="${root ? '#ffffff' : '#111827'}">${spans}</text>`;
  return [rect, text];
}

/** 부모 상자 a 에서 자식 상자 b 로 가는 이음선의 path d. 부모 상자 아래에서 내려와 자식 상자의 가운데 높이로 꺾인다. 언제나 M, V, H 다. */
function treeEdgeD(a, b) {
  return `M${treeR1(a.x + TREE_INDENT / 2)} ${treeR1(a.y + a.h)}V${treeR1(b.y + b.h / 2)}H${treeR1(b.x)}`;
}

/**
 * 재생 순서 모듈에 줄 { world, draw }. nodes 와 rootId 는 treeLayout 에 주는 것과 같고, size 는 결과 그림의 크기다.
 * 좌표는 멈춘 SVG 와 같다(뿌리의 왼쪽 위가 24, 24). 접힌 집합은 접은 노드의 id 이고, 이음선의 id 는 아래쪽 노드의 id 다.
 * 뿌리를 접으면 그 아래가 모두 들어간다(화면의 접기와 같다). 스티커는 그리지 않는다(멈춘 SVG 결과물과 같다).
 */
function treeSequenceParts(nodes, rootId, size) {
  const parent = new Map();
  for (const n of nodes) parent.set(n.id, n.parent);
  const full = treeLayout(nodes, rootId, []);
  const info = new Map();
  for (const r of full.rows) info.set(r.id, r);
  const world = {
    viewport: { width: (size && size.width) || TREE_SEQ_SIZE.width, height: (size && size.height) || TREE_SEQ_SIZE.height },
    padding: 32,
    maxScale: 2,
    parentOf: (id) => (parent.has(id) && parent.get(id) !== undefined ? parent.get(id) : null),
    layout(folded) {
      const m = folded.length ? treeLayout(nodes, rootId, folded) : full;
      const boxes = {};
      const edges = [];
      for (const r of m.rows) {
        boxes[r.id] = { x: r.x, y: r.y, w: r.w, h: r.h };
        if (r.parent !== null && boxes[r.parent]) edges.push({ id: r.id, from: r.parent, to: r.id });
      }
      return { boxes, edges };
    },
  };
  const draw = {
    background: '#ffffff',
    item(id) {
      const r = info.get(id);
      if (!r) return '';
      return treeNodeSvg(r, 0, 0, { family: TREE_FONT_FAMILY, text: treeSeqText }).join('');
    },
    // 접힌 노드의 상자 오른쪽에 그 아래 노드의 수를 옅게 적는다
    foldMark(id, hidden) {
      const r = info.get(id);
      if (!r) return '';
      return `<text x="${treeR1(r.w + 6)}" y="${treeR1(r.h / 2 + 4)}" font-family="${TREE_FONT_FAMILY}" font-size="11" fill="#9aa1ab">+${hidden}</text>`;
    },
    edge: (a, b) => treeEdgeD(a, b),
    edgeAttrs: () => TREE_EDGE_ATTRS,
  };
  return { world, draw };
}
// layout:end

export { TREE_EDGE_ATTRS, TREE_FONT_FAMILY, TREE_INDENT, TREE_SEQ_SIZE, treeEdgeD, treeLayout, treeNodeSvg, treeSequenceParts, treeXml };
