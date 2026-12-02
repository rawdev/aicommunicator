// 마인드맵의 배치 계산(docs/ko/plugins/mindmap.md 5절, 8절). 노드의 위치는 저장하지 않고 parent, 차례, side 만으로 여기서 정한다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(renderOutput 의 SVG 파일)와 화면(ui/index.html)이 같은 글을 쓴다.
// build.mjs 가 아래 "layout:begin" 과 "layout:end" 사이를 화면 파일의 같은 표시 사이에 넣고, logic.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태를 쓰지 않는다. 같은 입력이면 같은 결과다. 글자 너비는 브라우저처럼 잴 수 없어 글자 종류로 어림한다.

// layout:begin
const MM_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'gray'];
const MM_FONT = [18, 15, 13];
const MM_MAX_TEXT = [260, 220, 200];
const MM_PAD_X = [18, 14, 10];
const MM_PAD_Y = [12, 8, 6];
const MM_H_GAP = 56;
const MM_V_GAP = 14;
const MM_MARGIN = 32;
const MM_MAX_LINES = 6;

function mmCharWidth(ch, size) {
  const c = ch.codePointAt(0);
  const wide =
    (c >= 0x1100 && c <= 0x11ff) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x1f000;
  if (wide) return size;
  if (c === 32) return size * 0.3;
  if ("iljtfrI.,:;'|!()[]".includes(ch)) return size * 0.36;
  if ('mwMW@%'.includes(ch)) return size * 0.9;
  if (c >= 65 && c <= 90) return size * 0.7;
  return size * 0.58;
}

function mmTextWidth(text, size) {
  let w = 0;
  for (const ch of text) w += mmCharWidth(ch, size);
  return w;
}

/** 낱말 단위로 줄을 나눈다. 낱말 하나가 한 줄보다 길면 글자 단위로 자른다. */
function mmWrap(title, size, max) {
  const lines = [];
  let line = '';
  let lw = 0;
  for (const word of String(title).split(' ')) {
    const piece = line === '' ? word : ` ${word}`;
    const pw = mmTextWidth(piece, size);
    if (line !== '' && lw + pw <= max) {
      line += piece;
      lw += pw;
      continue;
    }
    if (line !== '') {
      lines.push(line);
      line = '';
      lw = 0;
    }
    for (const ch of word) {
      const cw = mmCharWidth(ch, size);
      if (line !== '' && lw + cw > max) {
        lines.push(line);
        line = '';
        lw = 0;
      }
      line += ch;
      lw += cw;
    }
  }
  if (line !== '' || lines.length === 0) lines.push(line);
  if (lines.length > MM_MAX_LINES) {
    const cut = lines.slice(0, MM_MAX_LINES);
    cut[MM_MAX_LINES - 1] = `${cut[MM_MAX_LINES - 1]}…`;
    return cut;
  }
  return lines;
}

const mmRound = (v) => Math.round(v * 10) / 10;

/**
 * nodes: [{ id, parent, title, side, color }] 형제끼리는 놓일 차례대로 들어 있다.
 * links: [{ id, from, to, label }]
 * opts.collapsed: 접어 둔 노드 id 목록(화면과 재생 순서가 쓴다). 접힌 노드의 아래는 그리지 않는다. 가운데 주제도 접힌다.
 * 돌려주는 것: { width, height, nodes, edges, links }. 위치는 왼쪽 위가 (0, 0) 인 그림 단위다.
 */
function layoutMap(nodes, links, opts) {
  const collapsed = new Set((opts && opts.collapsed) || []);
  const byId = new Map();
  const kids = new Map();
  for (const n of nodes) {
    byId.set(n.id, n);
    kids.set(n.id, []);
  }
  let root = null;
  for (const n of nodes) {
    if (n.parent === null) {
      if (!root) root = n;
    } else if (kids.has(n.parent)) kids.get(n.parent).push(n);
  }
  if (!root) return { width: 0, height: 0, nodes: [], edges: [], links: [] };

  const boxes = new Map();
  const order = [];
  const countBelow = (id, seen) => {
    let k = 0;
    for (const c of kids.get(id)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      k += 1 + countBelow(c.id, seen);
    }
    return k;
  };
  const measure = (n, depth, side, color) => {
    const d = Math.min(depth, 2);
    const size = MM_FONT[d];
    const lines = mmWrap(n.title, size, MM_MAX_TEXT[d]);
    let tw = 0;
    for (const l of lines) tw = Math.max(tw, mmTextWidth(l, size));
    const lineH = Math.round(size * 1.35);
    const below = kids.get(n.id);
    const box = {
      id: n.id, parent: n.parent, depth, side, color, lines, size, lineH,
      x: 0, y: 0,
      w: Math.max(depth === 0 ? 96 : 40, Math.ceil(tw) + MM_PAD_X[d] * 2),
      h: lines.length * lineH + MM_PAD_Y[d] * 2,
      childCount: below.length,
      collapsed: below.length > 0 && collapsed.has(n.id),
      hidden: 0,
      span: 0, kidsSpan: 0, kids: [],
    };
    boxes.set(n.id, box);
    order.push(box);
    if (box.collapsed) box.hidden = countBelow(n.id, new Set([n.id]));
    else if (depth > 0) {
      below.forEach((k, i) => {
        const kb = measure(k, depth + 1, side, k.color || color);
        box.kids.push(kb);
        box.kidsSpan += kb.span + (i ? MM_V_GAP : 0);
      });
    }
    box.span = Math.max(box.h, box.kidsSpan);
    return box;
  };
  const place = (box, top, edge) => {
    box.y = top + (box.span - box.h) / 2;
    box.x = box.side === 'left' ? edge - MM_H_GAP - box.w : edge + MM_H_GAP;
    let cur = top + (box.span - box.kidsSpan) / 2;
    const next = box.side === 'left' ? box.x : box.x + box.w;
    for (const k of box.kids) {
      place(k, cur, next);
      cur += k.span + MM_V_GAP;
    }
  };

  const rootBox = measure(root, 0, null, null);
  rootBox.x = -rootBox.w / 2;
  rootBox.y = -rootBox.h / 2;
  const sides = { left: [], right: [] };
  // 가운데 주제를 접으면 양쪽 가지를 모두 그리지 않는다(hidden 은 measure 가 넣었다)
  if (!rootBox.collapsed) kids.get(root.id).forEach((k, i) => {
    const side = k.side === 'left' ? 'left' : 'right';
    sides[side].push(measure(k, 1, side, k.color || MM_COLORS[i % MM_COLORS.length]));
  });
  for (const side of ['right', 'left']) {
    const list = sides[side];
    let total = 0;
    list.forEach((b, i) => { total += b.span + (i ? MM_V_GAP : 0); });
    let cur = -total / 2;
    for (const b of list) {
      place(b, cur, side === 'left' ? rootBox.x : rootBox.x + rootBox.w);
      cur += b.span + MM_V_GAP;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of order) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  const dx = MM_MARGIN - minX;
  const dy = MM_MARGIN - minY;
  for (const b of order) {
    b.x = mmRound(b.x + dx);
    b.y = mmRound(b.y + dy);
  }

  const edges = [];
  for (const b of order) {
    const p = b.parent === null ? null : boxes.get(b.parent);
    if (!p) continue;
    const x1 = mmRound(b.side === 'left' ? p.x : p.x + p.w);
    const x2 = mmRound(b.side === 'left' ? b.x + b.w : b.x);
    const y1 = mmRound(p.y + p.h / 2);
    const y2 = mmRound(b.y + b.h / 2);
    const mx = mmRound((x1 + x2) / 2);
    edges.push({ id: b.id, depth: b.depth, color: b.color, d: `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}` });
  }

  // 접힌 곳 아래의 노드에 닿은 연결선은 보이는 가장 가까운 위 노드에 잇는다
  const shown = (id) => {
    const seen = new Set();
    let cur = id;
    while (typeof cur === 'string' && !seen.has(cur)) {
      if (boxes.has(cur)) return boxes.get(cur);
      seen.add(cur);
      cur = byId.has(cur) ? byId.get(cur).parent : null;
    }
    return null;
  };
  const edgePoint = (box, tx, ty) => {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const vx = tx - cx;
    const vy = ty - cy;
    if (vx === 0 && vy === 0) return { x: cx, y: cy };
    const t = Math.min(vx === 0 ? Infinity : (box.w / 2 + 4) / Math.abs(vx), vy === 0 ? Infinity : (box.h / 2 + 4) / Math.abs(vy));
    return { x: cx + vx * t, y: cy + vy * t };
  };
  const outLinks = [];
  for (const l of links) {
    const a = shown(l.from);
    const b = shown(l.to);
    if (!a || !b || a === b) continue;
    const p1 = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2);
    const p2 = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2);
    const len = Math.sqrt((p2.x - p1.x) ** 2 + (p2.y - p1.y) ** 2);
    if (len < 1) continue;
    const nx = -(p2.y - p1.y) / len;
    const ny = (p2.x - p1.x) / len;
    const bow = Math.min(40, len * 0.18);
    const cx = (p1.x + p2.x) / 2 + nx * bow;
    const cy = (p1.y + p2.y) / 2 + ny * bow;
    const el = Math.sqrt((p2.x - cx) ** 2 + (p2.y - cy) ** 2) || 1;
    const ux = (p2.x - cx) / el;
    const uy = (p2.y - cy) / el;
    const bx = p2.x - ux * 10;
    const by = p2.y - uy * 10;
    outLinks.push({
      id: l.id, from: l.from, to: l.to, label: l.label || '',
      rerouted: a.id !== l.from || b.id !== l.to,
      d: `M${mmRound(p1.x)} ${mmRound(p1.y)} Q${mmRound(cx)} ${mmRound(cy)} ${mmRound(p2.x)} ${mmRound(p2.y)}`,
      arrow: `${mmRound(p2.x)},${mmRound(p2.y)} ${mmRound(bx - uy * 4.5)},${mmRound(by + ux * 4.5)} ${mmRound(bx + uy * 4.5)},${mmRound(by - ux * 4.5)}`,
      lx: mmRound(p1.x * 0.25 + cx * 0.5 + p2.x * 0.25),
      ly: mmRound(p1.y * 0.25 + cy * 0.5 + p2.y * 0.25),
    });
  }

  return {
    width: mmRound(maxX - minX + MM_MARGIN * 2),
    height: mmRound(maxY - minY + MM_MARGIN * 2),
    nodes: order.map((b) => ({
      id: b.id, parent: b.parent, depth: b.depth, side: b.side, color: b.color, lines: b.lines, size: b.size, lineH: b.lineH,
      x: b.x, y: b.y, w: b.w, h: b.h, childCount: b.childCount, collapsed: b.collapsed, hidden: b.hidden,
    })),
    edges,
    links: outLinks,
  };
}

// --- 재생 순서(@aic/plugin-sdk/sequence)에 주는 배치와 그리기 ---
// 움직이는 SVG 는 논리(renderOutput)와 화면(미리보기)이 같은 글로 만든다. 그래서 둘이 쓰는 world 와 draw 를 여기 둔다.

const MM_STROKE = { red: '#d64545', orange: '#e07b1f', yellow: '#b98c00', green: '#3a9a4a', teal: '#1f9c95', blue: '#2f7fd6', purple: '#8a55d6', gray: '#6b7280' };
const MM_TINT = { red: '#fde8e8', orange: '#fdeedd', yellow: '#fbf3cf', green: '#e3f4e6', teal: '#dcf3f1', blue: '#e1edfb', purple: '#eee6fb', gray: '#eceef1' };
const MM_FONT_FAMILY = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
/** 움직이는 그림의 기본 크기(픽셀). 슬라이드에 넣기 좋은 16:9 다. */
const MM_SEQ_SIZE = { width: 1280, height: 720 };
const mmXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 재생 순서 모듈은 그릴 글에 "on...=" 이나 "javascript:" 꼴이 있으면 실행되는 것으로 보고 거절한다. 노드 이름에 그런 글이
// 있어도("one = two") 그려지게 등호와 쌍점을 문자 참조로 적는다. 보이는 글자는 같다
const mmSeqText = (v) => mmXml(v).replace(/=/g, '&#61;').replace(/:/g, '&#58;');

/** 두 노드의 네모 사이를 잇는 연결선의 path d. 언제나 M 과 Q 하나씩이다. */
function mmLinkD(a, b) {
  const point = (box, tx, ty) => {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const vx = tx - cx;
    const vy = ty - cy;
    if (vx === 0 && vy === 0) return { x: cx, y: cy };
    const t = Math.min(vx === 0 ? Infinity : (box.w / 2 + 4) / Math.abs(vx), vy === 0 ? Infinity : (box.h / 2 + 4) / Math.abs(vy));
    return { x: cx + vx * Math.min(t, 1), y: cy + vy * Math.min(t, 1) };
  };
  const p1 = point(a, b.x + b.w / 2, b.y + b.h / 2);
  const p2 = point(b, a.x + a.w / 2, a.y + a.h / 2);
  const len = Math.sqrt((p2.x - p1.x) * (p2.x - p1.x) + (p2.y - p1.y) * (p2.y - p1.y));
  let cx = (p1.x + p2.x) / 2;
  let cy = (p1.y + p2.y) / 2;
  if (len >= 1) {
    const bow = Math.min(40, len * 0.18);
    cx += (-(p2.y - p1.y) / len) * bow;
    cy += ((p2.x - p1.x) / len) * bow;
  }
  return `M${mmRound(p1.x)} ${mmRound(p1.y)} Q${mmRound(cx)} ${mmRound(cy)} ${mmRound(p2.x)} ${mmRound(p2.y)}`;
}

/** 배치 결과에서 가운데 주제의 가운데. 재생 순서의 좌표는 이 점이 (0, 0) 이다. 접어도 가운데 주제는 움직이지 않는다. */
function mmSeqOrigin(m) {
  const r = m.nodes[0];
  return r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : { x: 0, y: 0 };
}

/**
 * 재생 순서 모듈에 줄 { world, draw }. nodes 와 links 는 layoutMap 에 주는 것과 같다. size 는 결과 그림의 크기다.
 * 접힌 집합은 접은 노드의 id 이고, 가지 선의 id 는 아래쪽 노드의 id, 연결선의 id 는 연결선의 id 다.
 * 연결선은 두 끝이 모두 보일 때만 그리고 이름은 그리지 않는다. 스티커도 그리지 않는다(멈춘 SVG 결과물과 같다).
 * transparent 가 참이면 흰 배경 네모를 그리지 않는다. 거짓이거나 없으면 지금처럼 흰 배경이다.
 */
function mmSequenceParts(nodes, links, size, transparent) {
  const parent = new Map();
  for (const n of nodes) parent.set(n.id, n.parent);
  const full = layoutMap(nodes, links, {});
  const info = new Map();
  for (const b of full.nodes) info.set(b.id, b);
  const world = {
    viewport: { width: (size && size.width) || MM_SEQ_SIZE.width, height: (size && size.height) || MM_SEQ_SIZE.height },
    padding: 32,
    maxScale: 2,
    parentOf: (id) => (parent.has(id) ? parent.get(id) : null),
    layout(folded) {
      const m = folded.length ? layoutMap(nodes, links, { collapsed: folded }) : full;
      const o = mmSeqOrigin(m);
      const boxes = {};
      const edges = [];
      for (const b of m.nodes) {
        boxes[b.id] = { x: mmRound(b.x - o.x), y: mmRound(b.y - o.y), w: b.w, h: b.h };
        if (b.parent !== null && boxes[b.parent]) edges.push({ id: b.id, from: b.parent, to: b.id, kind: 'branch' });
      }
      const seen = new Set();
      for (const l of links) {
        if (seen.has(l.id) || boxes[l.id] || !boxes[l.from] || !boxes[l.to] || l.from === l.to) continue;
        seen.add(l.id);
        edges.push({ id: l.id, from: l.from, to: l.to, kind: 'link' });
      }
      return { boxes, edges };
    },
  };
  const draw = {
    // 공통 모듈은 background 가 없으면 배경 네모를 그리지 않는다
    ...(transparent ? {} : { background: '#ffffff' }),
    defs: '<marker id="mm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#6b7280"/></marker>',
    item(id) {
      const n = info.get(id);
      if (!n) return '';
      const stroke = MM_STROKE[n.color || 'gray'] || MM_STROKE.gray;
      const fill = n.depth === 0 ? '#1f2937' : n.depth === 1 ? (MM_TINT[n.color || 'gray'] || MM_TINT.gray) : '#ffffff';
      const top = (n.h - n.lines.length * n.lineH) / 2;
      const spans = n.lines.map((line, i) => `<tspan x="${mmRound(n.w / 2)}" y="${mmRound(top + i * n.lineH + (n.lineH - n.size) / 2 + n.size * 0.82)}">${mmSeqText(line)}</tspan>`).join('');
      return `<rect width="${n.w}" height="${n.h}" rx="${n.depth === 0 ? 14 : 8}" fill="${fill}" stroke="${n.depth === 0 ? '#1f2937' : stroke}" stroke-width="${n.depth === 1 ? 2 : 1.5}"/>`
        + `<text text-anchor="middle" font-family="${MM_FONT_FAMILY}" font-size="${n.size}"${n.depth === 0 ? ' font-weight="600"' : ''} fill="${n.depth === 0 ? '#ffffff' : '#111827'}">${spans}</text>`;
    },
    // 접힌 노드 옆에 화면처럼 작은 동그라미와 그 아래 노드의 수를 그린다. 가운데 주제는 양쪽에 가지가 있어 아래쪽 가운데에 둔다
    foldMark(id, hidden) {
      const n = info.get(id);
      if (!n) return '';
      const cx = n.depth === 0 ? mmRound(n.w / 2) : n.side === 'left' ? -12 : n.w + 12;
      const cy = n.depth === 0 ? mmRound(n.h + 12) : mmRound(n.h / 2);
      return `<circle cx="${cx}" cy="${cy}" r="10" fill="#ffffff" stroke="#6b7280" stroke-width="1.2"/>`
        + `<text x="${cx}" y="${mmRound(cy + 4)}" text-anchor="middle" font-family="${MM_FONT_FAMILY}" font-size="11" fill="#4b5563">${hidden}</text>`;
    },
    edge(a, b, e) {
      if (e.kind === 'link') return mmLinkD(a, b);
      const n = info.get(e.to);
      const left = n && n.side === 'left';
      const x1 = mmRound(left ? a.x : a.x + a.w);
      const x2 = mmRound(left ? b.x + b.w : b.x);
      const y1 = mmRound(a.y + a.h / 2);
      const y2 = mmRound(b.y + b.h / 2);
      const mx = mmRound((x1 + x2) / 2);
      return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
    },
    edgeAttrs(e) {
      if (e.kind === 'link') return 'fill="none" stroke="#6b7280" stroke-width="1.5" stroke-dasharray="5 4" marker-end="url(#mm-arrow)"';
      const n = info.get(e.to);
      return `fill="none" stroke="${MM_STROKE[(n && n.color) || 'gray'] || MM_STROKE.gray}" stroke-width="${n && n.depth === 1 ? 3 : 2}" stroke-linecap="round"`;
    },
  };
  return { world, draw };
}
// layout:end

export { MM_COLORS, MM_SEQ_SIZE, layoutMap, mmSeqOrigin, mmSequenceParts };
