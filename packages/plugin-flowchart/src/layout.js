// 순서도의 종류 이름, 상자 크기와 모양, 층 배치(docs/ko/plugins/flowchart.md 3절, 7절), 접기와 움직이는 SVG 의 배치와 그리기(12절).
// 노드의 위치는 저장하지 않고 노드와 화살표의 차례와 방향만으로 여기서 정한다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(종류 이름 바꾸기와 renderOutput 의 SVG 파일)와 화면(ui/index.html)이 같은 글을 쓴다.
// build.mjs 가 아래 "layout:begin" 과 "layout:end" 사이를 화면 파일의 같은 표시 사이에 넣고, logic.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태, 삼각함수를 쓰지 않는다. 같은 입력이면 같은 결과다(QuickJS 와 브라우저가 같은 수를 낸다).
// 계산은 위에서 아래로 놓는 틀(가로 c 는 층 안의 차례 방향, 세로 m 은 층이 늘어나는 방향)에서 하고, 마지막에 방향대로 돌리거나 뒤집는다.

// layout:begin
/** 화면이 모양을 아는 종류. 다른 이름도 받고, 모르는 종류는 처리 상자에 작은 종류 이름을 붙여 그린다. */
const FC_KINDS = ['start', 'end', 'process', 'decision', 'io', 'subprocess', 'database', 'document', 'manual', 'connector', 'note'];
const FC_DIRECTIONS = ['TB', 'BT', 'LR', 'RL'];
/** 흔한 다른 이름과 Mermaid 의 모양 이름. 저장할 때 왼쪽 이름을 오른쪽 이름으로 바꾼다. */
const FC_ALIASES = {
  begin: 'start', terminal: 'start', stadium: 'start', pill: 'start',
  stop: 'end', finish: 'end',
  step: 'process', action: 'process', task: 'process', rect: 'process', rectangle: 'process', proc: 'process', rounded: 'process', event: 'process',
  if: 'decision', condition: 'decision', choice: 'decision', question: 'decision', diamond: 'decision', diam: 'decision',
  input: 'io', output: 'io', inout: 'io', 'in-out': 'io', 'out-in': 'io', 'lean-r': 'io', 'lean-l': 'io', 'lean-right': 'io', 'lean-left': 'io',
  subroutine: 'subprocess', call: 'subprocess', predefined: 'subprocess', subproc: 'subprocess', 'fr-rect': 'subprocess', 'framed-rectangle': 'subprocess',
  db: 'database', storage: 'database', data: 'database', cyl: 'database', cylinder: 'database',
  doc: 'document', report: 'document',
  'manual-input': 'manual', 'sl-rect': 'manual', 'sloped-rectangle': 'manual', 'trap-t': 'manual',
  circle: 'connector', circ: 'connector', junction: 'connector', 'f-circ': 'connector', 'sm-circ': 'connector', 'small-circle': 'connector', 'dbl-circ': 'connector', 'double-circle': 'connector',
  comment: 'note', odd: 'note', brace: 'note', 'brace-l': 'note', 'brace-r': 'note', braces: 'note',
  hex: 'prepare', hexagon: 'prepare',
};
const FC_KIND_NAME = /^[a-z0-9][a-z0-9-]{0,29}$/;

/** 받은 종류 이름을 저장할 모양으로. 소문자로 바꾸고 빈칸과 _ 는 - 로 바꾼 뒤 흔한 이름을 바꾼다. 틀린 모양이면 null. */
function fcKindName(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const id = Object.prototype.hasOwnProperty.call(FC_ALIASES, key) ? FC_ALIASES[key] : key;
  return FC_KIND_NAME.test(id) ? id : null;
}

const FC_FONT = 14;
const FC_LINE = 19;
const FC_PAD_X = 14;
const FC_PAD_Y = 9;
const FC_TEXT_MAX = 176;
const FC_TEXT_MAX_DECISION = 132;
const FC_MAX_LINES = 10;
const FC_TAG_FONT = 10;
const FC_TAG_H = 14;
const FC_MIN_W = 72;
const FC_MIN_H = 38;
const FC_SKEW = 12;
const FC_BAR = 8;
const FC_CAP = 7;
const FC_WAVE = 5;
const FC_SLOPE = 10;
const FC_FOLD = 10;
const FC_NODE_GAP = 40;
const FC_DUMMY_W = 10;
const FC_DUMMY_GAP = 14;
const FC_LAYER_GAP = 48;
const FC_MARGIN = 28;
const FC_LABEL_FONT = 12;
const FC_LABEL_LINE = 15;
const FC_LABEL_MAX = 150;
const FC_LANE = 18;
const FC_LANE_STEP = 7;
const FC_ARROW = 9;
const FC_CORNER = 6;
const FC_LOOP = 30;
const FC_MAX_DUMMIES = 1500;

function fcCharWidth(ch, size) {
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

function fcTextWidth(text, size) {
  let w = 0;
  for (const ch of text) w += fcCharWidth(ch, size);
  return w;
}

/** 줄 바꿈은 지키고, 한 줄이 max 보다 길면 낱말 단위로 나눈다. 낱말 하나가 한 줄보다 길면 글자 단위로 자른다. */
function fcWrap(text, size, max, maxLines) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    let lw = 0;
    for (const word of para.split(' ')) {
      const piece = line === '' ? word : ` ${word}`;
      const pw = fcTextWidth(piece, size);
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
        const cw = fcCharWidth(ch, size);
        if (line !== '' && lw + cw > max) {
          lines.push(line);
          line = '';
          lw = 0;
        }
        line += ch;
        lw += cw;
      }
    }
    lines.push(line);
  }
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    cut[maxLines - 1] = `${cut[maxLines - 1]}…`;
    return cut;
  }
  return lines;
}

const fcRound = (v) => Math.round(v * 10) / 10;

/** 노드 하나의 그릴 모양과 크기. dy 는 글 덩어리의 가운데가 상자 가운데에서 아래로 떨어진 거리다. */
function fcMeasure(n) {
  const known = FC_KINDS.indexOf(n.kind) >= 0;
  const shape = known ? n.kind : 'process';
  const tag = known ? '' : String(n.kind);
  const label = typeof n.label === 'string' ? n.label : '';
  const lines = label === '' ? [] : fcWrap(label, FC_FONT, shape === 'decision' ? FC_TEXT_MAX_DECISION : FC_TEXT_MAX, FC_MAX_LINES);
  let tw = 0;
  for (const l of lines) tw = Math.max(tw, fcTextWidth(l, FC_FONT));
  tw = Math.ceil(tw);
  const th = lines.length * FC_LINE;
  const base = Math.max(FC_MIN_H, th + 2 * FC_PAD_Y);
  const plain = Math.max(FC_MIN_W, tw + 2 * FC_PAD_X);
  let w = plain;
  let h = base;
  let dy = 0;
  if (shape === 'start' || shape === 'end') w = Math.max(FC_MIN_W, tw + base);
  else if (shape === 'decision') {
    // 글 네모(a x b)가 마름모 안에 꼭 들어가는 크기: 너비 a + 2b, 높이 b + a/2
    const a = Math.max(40, tw + 16);
    const b = Math.max(FC_LINE, th + 6);
    w = Math.max(96, a + 2 * b);
    h = Math.max(56, b + a / 2);
  } else if (shape === 'connector') {
    w = Math.max(30, Math.ceil(Math.sqrt(tw * tw + th * th)) + 12);
    h = w;
  } else if (shape === 'io') w = Math.max(FC_MIN_W, tw + 2 * FC_PAD_X + 2 * FC_SKEW);
  else if (shape === 'subprocess') w = Math.max(FC_MIN_W, tw + 2 * FC_PAD_X + 2 * FC_BAR);
  else if (shape === 'database') {
    h = base + 2 * FC_CAP;
    dy = FC_CAP;
  } else if (shape === 'document') {
    h = base + 2 * FC_WAVE;
    dy = -FC_WAVE;
  } else if (shape === 'manual') {
    h = base + FC_SLOPE;
    dy = FC_SLOPE / 2;
  } else if (shape === 'note') w = Math.max(FC_MIN_W, tw + 2 * FC_PAD_X + FC_FOLD / 2);
  if (tag) {
    h += FC_TAG_H;
    dy += FC_TAG_H / 2;
    w = Math.max(w, Math.ceil(fcTextWidth(tag, FC_TAG_FONT)) + 2 * FC_PAD_X);
  }
  return { shape, tag, lines, w: fcRound(w), h: fcRound(h), dy };
}

/** 화살표 이름의 줄과 크기. 이름이 없으면 null. */
function fcMeasureLabel(label) {
  if (typeof label !== 'string' || label === '') return null;
  const lines = fcWrap(label, FC_LABEL_FONT, FC_LABEL_MAX, 3);
  let w = 0;
  for (const l of lines) w = Math.max(w, fcTextWidth(l, FC_LABEL_FONT));
  return { lines, w: Math.ceil(w) + 8, h: lines.length * FC_LABEL_LINE + 4 };
}

/** 상자의 한 변에서 화살표 끝을 펼 수 있는 반 길이. 0 이면 가운데 한 점에서만 나간다. */
function fcFlat(b, side) {
  const vertical = side === 'top' || side === 'bottom';
  const s = b.shape;
  if (s === 'decision' || s === 'connector') return 0;
  if (s === 'start' || s === 'end') return vertical ? Math.max(0, b.w / 2 - b.h / 2) : 0;
  if (s === 'io') return vertical ? Math.max(0, b.w / 2 - FC_SKEW - 4) : 0;
  if (s === 'database') return vertical ? 0 : Math.max(0, b.h / 2 - 2 * FC_CAP);
  if (s === 'document' && side === 'bottom') return 0;
  if (s === 'manual' && side === 'top') return 0;
  return Math.max(0, (vertical ? b.w : b.h) / 2 - 6);
}

/**
 * 실제 그림에서 상자 가운데로부터 그 변의 테두리 위 한 점까지의 차이. o 는 변을 따라 가운데에서 떨어진 거리이고,
 * 테두리가 둥글거나 기울었으면 그 자리의 테두리를 계산한다. 여러 화살표를 펼 거리는 부르는 쪽이 fcFlat 으로 정한다.
 */
function fcSideOffset(b, side, o) {
  const hw = b.w / 2;
  const hh = b.h / 2;
  const s = b.shape;
  const vertical = side === 'top' || side === 'bottom';
  const half = vertical ? hw : hh;
  const q = Math.max(-(half - 1), Math.min(half - 1, o));
  const sign = side === 'top' || side === 'left' ? -1 : 1;
  // 가운데에서 그 변의 테두리까지의 거리(변과 수직 방향)
  let reach = vertical ? hh : hw;
  if (s === 'decision') reach *= 1 - Math.abs(q) / half;
  else if (s === 'connector') reach = Math.sqrt(Math.max(0, hw * hw - q * q));
  else if ((s === 'start' || s === 'end') && !vertical) reach = hw - hh + Math.sqrt(Math.max(0, hh * hh - q * q));
  else if (s === 'io' && !vertical) reach = hw - FC_SKEW * (0.5 + (side === 'left' ? -q : q) / b.h);
  else if (s === 'database' && vertical) reach = hh - FC_CAP * (1 - Math.sqrt(Math.max(0, 1 - (q * q) / (hw * hw))));
  else if (s === 'manual' && side === 'top') reach = hh - FC_SLOPE * (0.5 - q / b.w);
  else if (s === 'document' && side === 'bottom') reach = hh - FC_WAVE;
  return vertical ? { dx: q, dy: sign * reach } : { dx: sign * reach, dy: q };
}

/** 상자 모양의 path. b 는 그림 단위의 { shape, x, y, w, h }. detail 은 안쪽 선이고 없으면 빈 글이다. */
function fcShapePaths(b) {
  const R = fcRound;
  const x = b.x;
  const y = b.y;
  const w = b.w;
  const h = b.h;
  const rect = (r) => `M${R(x + r)} ${R(y)}H${R(x + w - r)}A${r} ${r} 0 0 1 ${R(x + w)} ${R(y + r)}V${R(y + h - r)}A${r} ${r} 0 0 1 ${R(x + w - r)} ${R(y + h)}H${R(x + r)}A${r} ${r} 0 0 1 ${R(x)} ${R(y + h - r)}V${R(y + r)}A${r} ${r} 0 0 1 ${R(x + r)} ${R(y)}Z`;
  switch (b.shape) {
    case 'start':
    case 'end': {
      const q = R(h / 2);
      return { d: `M${R(x + q)} ${R(y)}H${R(x + w - q)}A${q} ${q} 0 0 1 ${R(x + w - q)} ${R(y + h)}H${R(x + q)}A${q} ${q} 0 0 1 ${R(x + q)} ${R(y)}Z`, detail: '' };
    }
    case 'decision':
      return { d: `M${R(x + w / 2)} ${R(y)}L${R(x + w)} ${R(y + h / 2)}L${R(x + w / 2)} ${R(y + h)}L${R(x)} ${R(y + h / 2)}Z`, detail: '' };
    case 'io':
      return { d: `M${R(x + FC_SKEW)} ${R(y)}H${R(x + w)}L${R(x + w - FC_SKEW)} ${R(y + h)}H${R(x)}Z`, detail: '' };
    case 'subprocess':
      return { d: rect(2), detail: `M${R(x + FC_BAR)} ${R(y)}V${R(y + h)}M${R(x + w - FC_BAR)} ${R(y)}V${R(y + h)}` };
    case 'database': {
      const rx = R(w / 2);
      return {
        d: `M${R(x)} ${R(y + FC_CAP)}A${rx} ${FC_CAP} 0 0 1 ${R(x + w)} ${R(y + FC_CAP)}V${R(y + h - FC_CAP)}A${rx} ${FC_CAP} 0 0 1 ${R(x)} ${R(y + h - FC_CAP)}Z`,
        detail: `M${R(x)} ${R(y + FC_CAP)}A${rx} ${FC_CAP} 0 0 0 ${R(x + w)} ${R(y + FC_CAP)}`,
      };
    }
    case 'document':
      return { d: `M${R(x)} ${R(y)}H${R(x + w)}V${R(y + h - FC_WAVE)}Q${R(x + w * 0.75)} ${R(y + h - 3 * FC_WAVE)} ${R(x + w / 2)} ${R(y + h - FC_WAVE)}T${R(x)} ${R(y + h - FC_WAVE)}Z`, detail: '' };
    case 'manual':
      return { d: `M${R(x)} ${R(y + FC_SLOPE)}L${R(x + w)} ${R(y)}V${R(y + h)}H${R(x)}Z`, detail: '' };
    case 'connector': {
      const q = R(w / 2);
      return { d: `M${R(x)} ${R(y + q)}A${q} ${q} 0 1 0 ${R(x + w)} ${R(y + q)}A${q} ${q} 0 1 0 ${R(x)} ${R(y + q)}Z`, detail: '' };
    }
    case 'note':
      return { d: `M${R(x)} ${R(y)}H${R(x + w - FC_FOLD)}L${R(x + w)} ${R(y + FC_FOLD)}V${R(y + h)}H${R(x)}Z`, detail: `M${R(x + w - FC_FOLD)} ${R(y)}V${R(y + FC_FOLD)}H${R(x + w)}` };
    default:
      return { d: rect(6), detail: '' };
  }
}

/** 상자 안 글의 줄마다 { x, y, text }. y 는 글자의 바탕선이다. 글자는 x 를 가운데로 놓는다. */
function fcTextRows(b) {
  const th = b.lines.length * FC_LINE;
  const top = b.y + b.h / 2 + b.dy - th / 2;
  const x = fcRound(b.x + b.w / 2);
  return b.lines.map((text, i) => ({ x, y: fcRound(top + i * FC_LINE + (FC_LINE - FC_FONT) / 2 + FC_FONT * 0.82), text }));
}

/** 모르는 종류의 작은 이름(상자 왼쪽 위). 아는 종류면 null. */
function fcTagRow(b) {
  return b.tag ? { x: fcRound(b.x + 8), y: fcRound(b.y + 12), text: b.tag } : null;
}

/** 화살표 이름의 줄마다 { x, y, text }. 글자는 x 를 가운데로 놓는다. */
function fcLabelRows(e) {
  if (!e.labelLines || e.labelLines.length === 0) return [];
  const top = e.ly - e.lh / 2 + 2;
  return e.labelLines.map((text, i) => ({ x: e.lx, y: fcRound(top + i * FC_LABEL_LINE + (FC_LABEL_LINE - FC_LABEL_FONT) / 2 + FC_LABEL_FONT * 0.82), text }));
}

/**
 * nodes: [{ id, kind, label }] 만든 차례대로. edges: [{ id, from, to, label, line }] 만든 차례대로. direction: TB, BT, LR, RL.
 * 돌려주는 것: { width, height, direction, nodes, edges }. 위치는 왼쪽 위가 (0, 0) 인 그림 단위다.
 * 노드: { id, kind, shape, tag, lines, dy, layer, x, y, w, h }. 화살표: { id, from, to, label, line, style, back, self, d, arrow, lx, ly, lw, lh, labelLines }.
 * 1 되돌아가는 화살표를 찾아 배치에서만 거꾸로 보고, 2 가장 긴 경로로 층을 나누고, 3 두 층 이상 건너는 화살표에 보이지 않는 점을 넣고,
 * 4 위아래 층의 평균 위치로 층 안의 차례를 정해 교차를 줄이고, 5 차례를 지키며 이웃의 평균에 가깝게 가로 위치를 정하고, 6 선을 긋는다.
 */
function fcLayout(nodes, edges, direction) {
  const dir = FC_DIRECTIONS.indexOf(direction) >= 0 ? direction : 'TB';
  if (!nodes || nodes.length === 0) return { width: 0, height: 0, direction: dir, nodes: [], edges: [] };
  const across = dir === 'LR' || dir === 'RL';
  const N = nodes.length;
  const at = new Map();
  nodes.forEach((n, i) => at.set(n.id, i));
  const box = nodes.map((n, i) => {
    const m = fcMeasure(n);
    return { id: n.id, i, kind: n.kind, shape: m.shape, tag: m.tag, lines: m.lines, dy: m.dy, w: m.w, h: m.h, cw: across ? m.h : m.w, mw: across ? m.w : m.h, layer: 0, x: 0 };
  });
  const list = (edges || []).filter((e) => at.has(e.from) && at.has(e.to));
  const E = list.length;
  const from = list.map((e) => at.get(e.from));
  const to = list.map((e) => at.get(e.to));
  const outOf = box.map(() => []);
  const intoOf = box.map(() => []);
  for (let k = 0; k < E; k += 1) {
    if (from[k] === to[k]) continue;
    outOf[from[k]].push(k);
    intoOf[to[k]].push(k);
  }

  // 1. 되돌아가는 화살표: 시작 노드, 들어오는 화살표가 없는 노드, 나머지의 차례로 깊이 우선으로 돌며 길 위의 노드로 돌아가는 것
  const back = list.map(() => false);
  const seen = box.map(() => 0);
  const rank = box.map(() => 0);
  let ranked = 0;
  const roots = [];
  for (const b of box) if (b.kind === 'start') roots.push(b.i);
  for (const b of box) if (b.kind !== 'start' && intoOf[b.i].length === 0) roots.push(b.i);
  for (const b of box) roots.push(b.i);
  for (const r of roots) {
    if (seen[r]) continue;
    seen[r] = 1;
    rank[r] = ranked;
    ranked += 1;
    const stack = [{ v: r, next: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.next >= outOf[top.v].length) {
        seen[top.v] = 2;
        stack.pop();
        continue;
      }
      const k = outOf[top.v][top.next];
      top.next += 1;
      const t = to[k];
      if (seen[t] === 1) back[k] = true;
      else if (seen[t] === 0) {
        seen[t] = 1;
        rank[t] = ranked;
        ranked += 1;
        stack.push({ v: t, next: 0 });
      }
    }
  }

  // 2. 층: 되돌아가는 화살표를 뒤집은 그래프에서 가장 긴 경로. 들어오는 것이 없는 노드(시작 노드 말고)는 나가는 곳 바로 위로 내린다
  const ups = box.map(() => []);
  const downs = box.map(() => []);
  for (let k = 0; k < E; k += 1) {
    if (from[k] === to[k]) continue;
    const a = back[k] ? to[k] : from[k];
    const b = back[k] ? from[k] : to[k];
    downs[a].push(b);
    ups[b].push(a);
  }
  const need = box.map((b) => ups[b.i].length);
  const topo = [];
  const ready = box.filter((b) => need[b.i] === 0).map((b) => b.i);
  while (ready.length) {
    let pick = 0;
    for (let j = 1; j < ready.length; j += 1) if (rank[ready[j]] < rank[ready[pick]]) pick = j;
    const v = ready.splice(pick, 1)[0];
    topo.push(v);
    for (const w of downs[v]) {
      need[w] -= 1;
      if (need[w] === 0) ready.push(w);
    }
  }
  for (const v of topo) {
    let l = 0;
    for (const u of ups[v]) l = Math.max(l, box[u].layer + 1);
    box[v].layer = l;
  }
  for (let j = topo.length - 1; j >= 0; j -= 1) {
    const v = topo[j];
    if (ups[v].length || !downs[v].length || box[v].kind === 'start') continue;
    let l = Infinity;
    for (const w of downs[v]) l = Math.min(l, box[w].layer - 1);
    box[v].layer = Math.max(box[v].layer, l);
  }
  let L = 1;
  for (const b of box) L = Math.max(L, b.layer + 1);

  // 3. 긴 화살표 나누기. chains[k] 는 위에서 아래로의 항목 번호다(노드는 노드 번호와 같은 항목).
  // 보이지 않는 점은 FC_MAX_DUMMIES 개까지만 넣는다. 그보다 많아지는 화살표는 점 없이 곧장 긋는다(격리 실행기의 시간 한도 안에 끝내려고)
  const items = box.map((b) => ({ node: b.i, layer: b.layer, cw: b.cw, up: [], down: [], tie: rank[b.i], pos: 0, x: 0 }));
  const chains = list.map(() => null);
  let budget = FC_MAX_DUMMIES;
  for (let k = 0; k < E; k += 1) {
    if (from[k] === to[k]) continue;
    const a = back[k] ? to[k] : from[k];
    const b = back[k] ? from[k] : to[k];
    const chain = [a];
    const span = box[b].layer - box[a].layer - 1;
    const split = span <= budget;
    if (split) budget -= span;
    for (let l = box[a].layer + 1; split && l < box[b].layer; l += 1) {
      items.push({ node: -1, layer: l, cw: FC_DUMMY_W, up: [], down: [], tie: rank[b], pos: 0, x: 0 });
      chain.push(items.length - 1);
    }
    chain.push(b);
    for (let j = 0; j + 1 < chain.length; j += 1) {
      items[chain[j]].down.push(chain[j + 1]);
      items[chain[j + 1]].up.push(chain[j]);
    }
    chains[k] = chain;
  }

  // 4. 층 안의 차례. 처음은 깊이 우선으로 본 차례이고, 위아래 이웃의 평균 위치로 몇 번 다시 줄 세워 교차가 가장 적은 것을 쓴다
  const layers = [];
  for (let l = 0; l < L; l += 1) layers.push([]);
  for (let j = 0; j < items.length; j += 1) layers[items[j].layer].push(j);
  const setPos = (row) => row.forEach((j, p) => { items[j].pos = p; });
  for (const row of layers) {
    row.sort((a, b) => items[a].tie - items[b].tie || a - b);
    setPos(row);
  }
  const reorder = (row, side) => {
    const key = new Map();
    for (const j of row) {
      const nb = items[j][side];
      let s = 0;
      for (const q of nb) s += items[q].pos;
      key.set(j, nb.length ? s / nb.length : items[j].pos);
    }
    row.sort((a, b) => key.get(a) - key.get(b) || items[a].pos - items[b].pos || a - b);
    setPos(row);
  };
  const crossings = () => {
    let total = 0;
    for (let l = 0; l + 1 < L; l += 1) {
      const pairs = [];
      for (const j of layers[l]) for (const q of items[j].down) if (items[q].layer === l + 1) pairs.push([items[j].pos, items[q].pos]);
      pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const size = layers[l + 1].length;
      const tree = new Array(size + 1).fill(0);
      let added = 0;
      let g = 0;
      while (g < pairs.length) {
        let h = g;
        while (h < pairs.length && pairs[h][0] === pairs[g][0]) h += 1;
        for (let t = g; t < h; t += 1) {
          let s = 0;
          for (let x = pairs[t][1] + 1; x > 0; x -= x & -x) s += tree[x];
          total += added - s;
        }
        for (let t = g; t < h; t += 1) {
          for (let x = pairs[t][1] + 1; x <= size; x += x & -x) tree[x] += 1;
          added += 1;
        }
        g = h;
      }
    }
    return total;
  };
  let best = layers.map((row) => row.slice());
  let bestCount = crossings();
  for (let round = 0; round < 12 && bestCount > 0; round += 1) {
    if (round % 2 === 0) for (let l = 1; l < L; l += 1) reorder(layers[l], 'up');
    else for (let l = L - 2; l >= 0; l -= 1) reorder(layers[l], 'down');
    const c = crossings();
    if (c < bestCount) {
      bestCount = c;
      best = layers.map((row) => row.slice());
    }
  }
  for (let l = 0; l < L; l += 1) {
    layers[l] = best[l];
    setPos(layers[l]);
  }

  // 5. 가로 위치. 층 안의 차례와 사이 간격을 지키면서 이웃의 평균 위치에 가장 가깝게 놓는다(차례를 지키는 최소 제곱, 이웃한 묶음 합치기)
  const gapOf = (a, b) => (items[a].node < 0 && items[b].node < 0 ? FC_DUMMY_GAP : FC_NODE_GAP);
  const place = (row, want) => {
    const n = row.length;
    if (n === 0) return;
    const off = [0];
    for (let p = 1; p < n; p += 1) off.push(off[p - 1] + (items[row[p - 1]].cw + items[row[p]].cw) / 2 + gapOf(row[p - 1], row[p]));
    const blocks = [];
    for (let p = 0; p < n; p += 1) {
      let blk = { sum: want[p] - off[p], n: 1, start: p };
      while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n > blk.sum / blk.n) {
        const prev = blocks.pop();
        blk = { sum: prev.sum + blk.sum, n: prev.n + blk.n, start: prev.start };
      }
      blocks.push(blk);
    }
    for (const blk of blocks) {
      const y = blk.sum / blk.n;
      for (let p = blk.start; p < blk.start + blk.n; p += 1) items[row[p]].x = y + off[p];
    }
  };
  const wantOf = (row, sides) => row.map((j) => {
    let s = 0;
    let c = 0;
    for (const side of sides) for (const q of items[j][side]) { s += items[q].x; c += 1; }
    return c ? s / c : items[j].x;
  });
  for (const row of layers) place(row, row.map(() => 0));
  for (let round = 0; round < 8; round += 1) {
    for (let l = 1; l < L; l += 1) place(layers[l], wantOf(layers[l], ['up']));
    for (let l = L - 2; l >= 0; l -= 1) place(layers[l], wantOf(layers[l], ['down']));
  }
  for (let l = 0; l < L; l += 1) place(layers[l], wantOf(layers[l], ['up', 'down']));
  for (const b of box) b.x = items[b.i].x;

  // 층의 두께와 층 사이. 화살표 이름이 들어갈 만큼 사이를 둔다(위에서 아래면 이름의 높이, 왼쪽에서 오른쪽이면 너비)
  const labels = list.map((e) => fcMeasureLabel(e.label));
  const thick = new Array(L).fill(0);
  for (const b of box) thick[b.layer] = Math.max(thick[b.layer], b.mw);
  const gap = new Array(L).fill(FC_LAYER_GAP);
  for (let k = 0; k < E; k += 1) {
    if (!labels[k] || from[k] === to[k]) continue;
    const g = back[k] ? box[from[k]].layer - 1 : box[from[k]].layer;
    gap[g] = Math.max(gap[g], across ? labels[k].w + 28 : labels[k].h + 26);
  }
  const top = [];
  let mm = 0;
  for (let l = 0; l < L; l += 1) {
    top.push(mm);
    mm += thick[l] + gap[l];
  }
  const bottom = (l) => top[l] + thick[l];
  const mid = (v) => top[box[v].layer] + thick[box[v].layer] / 2;

  // 6. 선. 끝점은 실제 그림의 변 위에 잡고 위아래 틀로 옮겨 계산한다
  const SIDE = {
    down: { TB: 'bottom', BT: 'top', LR: 'right', RL: 'left' },
    up: { TB: 'top', BT: 'bottom', LR: 'left', RL: 'right' },
    plus: { TB: 'right', BT: 'right', LR: 'bottom', RL: 'bottom' },
    minus: { TB: 'left', BT: 'left', LR: 'top', RL: 'top' },
  };
  const toFrame = (dx, dy) => (dir === 'TB' ? [dx, dy] : dir === 'BT' ? [dx, -dy] : dir === 'LR' ? [dy, dx] : [dy, -dx]);
  const flatOf = (v, where) => fcFlat(box[v], SIDE[where][dir]);
  const port = (v, where, o) => {
    const flip = (where === 'plus' || where === 'minus') && (dir === 'BT' || dir === 'RL');
    const d = fcSideOffset(box[v], SIDE[where][dir], flip ? -o : o);
    const f = toFrame(d.dx, d.dy);
    return { c: box[v].x + f[0], m: mid(v) + f[1] };
  };
  const spread = (n, flat, step) => {
    const s = n > 1 ? Math.min(step, (2 * flat) / (n - 1)) : 0;
    const out = [];
    for (let i = 0; i < n; i += 1) out.push((i - (n - 1) / 2) * s);
    return out;
  };
  const xOf = (j) => items[j].x;
  const outPort = list.map(() => null);
  const inPort = list.map(() => null);
  const sides = list.map(() => null);
  const sideUse = new Map();
  const useSide = (v, where) => {
    const key = `${v}:${where}`;
    sideUse.set(key, (sideUse.get(key) || 0) + 1);
    return key;
  };
  for (let k = 0; k < E; k += 1) {
    if (from[k] === to[k]) {
      sides[k] = { u: 'plus', uKey: useSide(from[k], 'plus') };
      continue;
    }
    if (!back[k]) continue;
    const chain = chains[k];
    const u = from[k];
    const v = to[k];
    const firstX = chain.length > 2 ? xOf(chain[chain.length - 2]) : box[v].x;
    const lastX = chain.length > 2 ? xOf(chain[1]) : box[u].x;
    const su = firstX > box[u].x + 0.5 ? 'plus' : firstX < box[u].x - 0.5 ? 'minus' : 'plus';
    const sv = chain.length > 2 ? (lastX > box[v].x + 0.5 ? 'plus' : lastX < box[v].x - 0.5 ? 'minus' : 'plus') : su;
    sides[k] = { u: su, v: sv, uKey: useSide(u, su), vKey: useSide(v, sv) };
  }
  for (const b of box) {
    const v = b.i;
    const outs = [];
    const ins = [];
    for (const k of outOf[v]) if (!back[k]) outs.push(k);
    for (const k of intoOf[v]) if (!back[k]) ins.push(k);
    outs.sort((a, c) => xOf(chains[a][1]) - xOf(chains[c][1]) || a - c);
    ins.sort((a, c) => xOf(chains[a][chains[a].length - 2]) - xOf(chains[c][chains[c].length - 2]) || a - c);
    if (b.shape === 'decision') {
      // 판단에서 나가는 화살표: 다음 점이 가장 가까운 하나는 아래 꼭짓점, 나머지는 놓인 쪽의 옆 꼭짓점에서 나간다
      let main = -1;
      for (const k of outs) if (main < 0 || Math.abs(xOf(chains[k][1]) - b.x) < Math.abs(xOf(chains[main][1]) - b.x) - 0.5) main = k;
      for (const k of outs) {
        if (k === main) outPort[k] = { where: 'down', o: 0 };
        else {
          const where = xOf(chains[k][1]) < b.x - 0.5 ? 'minus' : 'plus';
          outPort[k] = { where, o: 0, key: useSide(v, where) };
        }
      }
    } else {
      const os = spread(outs.length, flatOf(v, 'down'), 16);
      outs.forEach((k, i) => { outPort[k] = { where: 'down', o: os[i] }; });
    }
    const is = spread(ins.length, flatOf(v, 'up'), 16);
    ins.forEach((k, i) => { inPort[k] = { where: 'up', o: is[i] }; });
  }
  // 한 변을 여럿이 쓰면 변을 따라 조금씩 떨어뜨리고, 옆으로 나가는 거리도 다르게 한다
  const sideNext = new Map();
  const sideSlot = (key, v, where) => {
    const n = sideUse.get(key) || 1;
    const i = sideNext.get(key) || 0;
    sideNext.set(key, i + 1);
    const o = spread(n, flatOf(v, where), 10)[i];
    const lane = Math.min(FC_NODE_GAP - 12, FC_LANE + i * FC_LANE_STEP);
    return { o, lane };
  };

  let minC = Infinity;
  let minM = Infinity;
  let maxC = -Infinity;
  let maxM = -Infinity;
  const grow = (c, m) => {
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (m < minM) minM = m;
    if (m > maxM) maxM = m;
  };
  for (const b of box) {
    grow(b.x - b.cw / 2, mid(b.i) - b.mw / 2);
    grow(b.x + b.cw / 2, mid(b.i) + b.mw / 2);
  }
  const routes = [];
  for (let k = 0; k < E; k += 1) {
    const cmds = [];
    let label = null;
    let tip;
    let base;
    const u = from[k];
    const v = to[k];
    const downGap = (A, B) => {
      const h = (B.m - A.m) / 2;
      cmds.push(['C', { c: A.c, m: A.m + h }, { c: B.c, m: B.m - h }, B]);
      if (!label) label = { c: (A.c + B.c) / 2, m: (A.m + B.m) / 2 };
    };
    if (u === v) {
      // 자기에게 돌아오는 화살표: 오른쪽(가로 + 쪽)에 작은 고리
      const slot = sideSlot(sides[k].uKey, u, 'plus');
      const P0 = port(u, 'plus', slot.o - 8);
      const P1 = port(u, 'plus', slot.o + 8);
      const ext = FC_LOOP + (slot.lane - FC_LANE);
      const C1 = { c: P0.c + ext, m: P0.m - 18 };
      const C2 = { c: P1.c + ext, m: P1.m + 18 };
      cmds.push(['M', P0], ['C', C1, C2, P1]);
      tip = P1;
      const dc = C2.c - P1.c;
      const dm = C2.m - P1.m;
      const len = Math.sqrt(dc * dc + dm * dm) || 1;
      base = { c: P1.c + (dc / len) * FC_ARROW, m: P1.m + (dm / len) * FC_ARROW };
      if (labels[k]) {
        const lc = across ? labels[k].h : labels[k].w;
        label = { c: P0.c + ext * 0.75 + 4 + lc / 2, m: (P0.m + P1.m) / 2 };
      }
    } else if (!back[k]) {
      const chain = chains[k];
      const op = outPort[k];
      const P0 = port(u, op.where, op.o);
      cmds.push(['M', P0]);
      let cur;
      const la = box[u].layer;
      if (op.where === 'down') {
        cur = { c: P0.c, m: bottom(la) };
        if (cur.m > P0.m + 0.01) cmds.push(['L', cur]);
        else cur = P0;
      } else {
        const slot = sideSlot(op.key, u, op.where);
        const sgn = op.where === 'plus' ? 1 : -1;
        const S = { c: box[u].x + sgn * (box[u].cw / 2 + slot.lane), m: P0.m };
        const r = Math.min(FC_CORNER, Math.abs(S.c - P0.c), bottom(la) - P0.m);
        cmds.push(['L', { c: S.c - sgn * r, m: S.m }], ['Q', S, { c: S.c, m: S.m + r }]);
        cur = { c: S.c, m: bottom(la) };
        cmds.push(['L', cur]);
      }
      for (let j = 1; j + 1 < chain.length; j += 1) {
        const d = items[chain[j]];
        downGap(cur, { c: d.x, m: top[d.layer] });
        cur = { c: d.x, m: bottom(d.layer) };
        cmds.push(['L', cur]);
      }
      const P1 = port(v, 'up', inPort[k].o);
      const Eb = { c: P1.c, m: P1.m - FC_ARROW };
      const B = { c: P1.c, m: Math.min(top[box[v].layer], Eb.m) };
      downGap(cur, B);
      if (Eb.m > B.m + 0.01) cmds.push(['L', Eb]);
      tip = P1;
      base = Eb;
    } else {
      // 되돌아가는 화살표: 옆으로 나가 층 사이와 보이지 않는 점을 지나 올라가고, 위 노드의 옆으로 들어간다
      const chain = chains[k];
      const ds = chain.slice(1, -1).reverse();
      const su = sides[k].u;
      const sv = sides[k].v;
      const slotU = sideSlot(sides[k].uKey, u, su);
      const slotV = sideSlot(sides[k].vKey, v, sv);
      const la = box[u].layer;
      const lb = box[v].layer;
      const gu = su === 'plus' ? 1 : -1;
      const gv = sv === 'plus' ? 1 : -1;
      const P0 = port(u, su, slotU.o);
      const S0 = { c: box[u].x + gu * (box[u].cw / 2 + slotU.lane), m: P0.m };
      const r0 = Math.min(FC_CORNER, Math.abs(S0.c - P0.c), P0.m - top[la]);
      cmds.push(['M', P0], ['L', { c: S0.c - gu * r0, m: S0.m }], ['Q', S0, { c: S0.c, m: S0.m - r0 }]);
      let cur = { c: S0.c, m: top[la] };
      cmds.push(['L', cur]);
      const up = (A, B) => {
        const h = (A.m - B.m) / 2;
        cmds.push(['C', { c: A.c, m: A.m - h }, { c: B.c, m: B.m + h }, B]);
        if (!label) label = { c: (A.c + B.c) / 2, m: (A.m + B.m) / 2 };
      };
      for (const j of ds) {
        const d = items[j];
        up(cur, { c: d.x, m: bottom(d.layer) });
        cur = { c: d.x, m: top[d.layer] };
        cmds.push(['L', cur]);
      }
      const P1 = port(v, sv, slotV.o);
      const S1 = { c: box[v].x + gv * (box[v].cw / 2 + slotV.lane), m: P1.m };
      up(cur, { c: S1.c, m: bottom(lb) });
      const r1 = Math.max(0, Math.min(FC_CORNER, bottom(lb) - S1.m, Math.abs(S1.c - P1.c) - FC_ARROW));
      const Eb = { c: P1.c + gv * FC_ARROW, m: P1.m };
      cmds.push(['L', { c: S1.c, m: S1.m + r1 }], ['Q', S1, { c: S1.c - gv * r1, m: S1.m }], ['L', Eb]);
      tip = P1;
      base = Eb;
    }
    for (const cmd of cmds) for (let j = 1; j < cmd.length; j += 1) grow(cmd[j].c, cmd[j].m);
    if (label && labels[k]) {
      const lc = across ? labels[k].h : labels[k].w;
      const lm = across ? labels[k].w : labels[k].h;
      grow(label.c - lc / 2, label.m - lm / 2);
      grow(label.c + lc / 2, label.m + lm / 2);
    }
    routes.push({ cmds, tip, base, label });
  }

  // 방향대로 돌리거나 뒤집는다
  const Wc = maxC - minC + 2 * FC_MARGIN;
  const Wm = maxM - minM + 2 * FC_MARGIN;
  const framed = (p) => {
    const c = p.c - minC + FC_MARGIN;
    const m = p.m - minM + FC_MARGIN;
    return dir === 'TB' ? [c, m] : dir === 'BT' ? [c, Wm - m] : dir === 'LR' ? [m, c] : [Wm - m, c];
  };
  const pt = (p) => {
    const q = framed(p);
    return `${fcRound(q[0])} ${fcRound(q[1])}`;
  };
  const outNodes = box.map((b) => {
    const q = framed({ c: b.x, m: mid(b.i) });
    return { id: b.id, kind: b.kind, shape: b.shape, tag: b.tag, lines: b.lines, dy: b.dy, layer: b.layer, x: fcRound(q[0] - b.w / 2), y: fcRound(q[1] - b.h / 2), w: b.w, h: b.h };
  });
  const isNote = (i) => box[i].kind === 'note';
  const outEdges = list.map((e, k) => {
    const r = routes[k];
    const d = r.cmds.map((cmd) => cmd[0] + cmd.slice(1).map(pt).join(' ')).join('');
    const t = framed(r.tip);
    const s = framed(r.base);
    const dx = t[0] - s[0];
    const dy = t[1] - s[1];
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const line = e.line === 'dotted' || e.line === 'thick' ? e.line : 'solid';
    const hw = line === 'thick' ? 5.5 : 4.5;
    const ax = t[0] - ux * FC_ARROW;
    const ay = t[1] - uy * FC_ARROW;
    const arrow = `${fcRound(t[0])},${fcRound(t[1])} ${fcRound(ax - uy * hw)},${fcRound(ay + ux * hw)} ${fcRound(ax + uy * hw)},${fcRound(ay - ux * hw)}`;
    const lab = labels[k];
    const lp = r.label && lab ? framed(r.label) : null;
    return {
      id: e.id, from: e.from, to: e.to, label: e.label || '', line,
      // 노트에 닿은 화살표는 점선으로 그린다(설계 3절). record 의 line 은 그대로다
      style: line === 'solid' && (isNote(from[k]) || isNote(to[k])) ? 'dotted' : line,
      back: back[k], self: from[k] === to[k], d, arrow,
      lx: lp ? fcRound(lp[0]) : 0, ly: lp ? fcRound(lp[1]) : 0, lw: lab ? lab.w : 0, lh: lab ? lab.h : 0, labelLines: lab ? lab.lines : [],
    };
  });
  return { width: fcRound(across ? Wm : Wc), height: fcRound(across ? Wc : Wm), direction: dir, nodes: outNodes, edges: outEdges };
}

// --- 접기와 재생 순서(docs/ko/plugins/flowchart.md 12절, rawdev 2026-12-02 "녹화 기능 추가해줘") ---
// 상자는 접어도 움직이지 않는다. 위치는 언제나 다 편 배치(fcLayout)의 것이고, 접기는 무엇을 그리는지만 바꾼다.
// 흐름은 앞으로 가는 화살표(되돌아가지 않고 자기에게 돌아오지 않는 것)로만 본다. 앞으로 가는 화살표는 늘 아래 층으로 가므로 고리가 없다.
// 움직이는 SVG 는 논리(renderOutput)와 화면(미리보기)이 같은 글로 만든다. 그래서 둘이 쓰는 world 와 draw 를 여기 둔다(마인드맵과 같다).

/**
 * 배치 결과 m 의 접기. 돌려주는 것은 다음과 같다.
 * - foldable: 앞으로 가는 화살표가 나가는 상자. 접기 표시는 이 상자에만 있다.
 * - parent: 들어오는 앞 화살표가 없는 상자들 위에 보이지 않는 뿌리를 두었을 때의 주인 상자(dominator). 그 상자를 지나지 않고는
 *   닿지 못하는 상자의 바로 위다. 들어오는 것이 없는 상자와, 서로 다른 길로 그 위의 어느 상자도 지나지 않고 닿는 상자는 null 이다.
 * - hidden: 그 상자 하나만 접었을 때 숨는 상자의 수. 주인 나무에서 그 아래에 있는 상자의 수와 같다.
 * - shown(folded): 접힌 id 목록에서 보이는 상자(boxes), 그리는 화살표(edges), 실제로 접힌 상자(folded)의 집합.
 *   들어오는 앞 화살표가 없는 상자에서 시작해, 보이고 접히지 않은 상자에서 나가는 앞 화살표를 따라 닿는 상자가 보인다.
 *   그래서 다른 열린 길로 닿는 상자(합치는 곳)는 보인다. 화살표는 두 끝이 보이고 나가는 상자가 접히지 않았을 때 그린다
 *   (되돌아가는 것과 자기에게 돌아오는 것도 같다). 접을 수 없는 상자의 id 와 모르는 id 는 접히지 않은 것으로 본다.
 */
function fcFold(m) {
  const outOf = new Map();
  const intoOf = new Map();
  for (const n of m.nodes) {
    outOf.set(n.id, []);
    intoOf.set(n.id, []);
  }
  for (const e of m.edges) {
    if (e.back || e.self || !outOf.has(e.from) || !outOf.has(e.to)) continue;
    outOf.get(e.from).push(e);
    intoOf.get(e.to).push(e);
  }
  const foldable = new Set();
  for (const n of m.nodes) if (outOf.get(n.id).length > 0) foldable.add(n.id);
  // 층이 낮은 것부터(앞으로 가는 화살표는 늘 아래 층으로 간다), 같은 층이면 만든 차례. 위 상자가 모두 앞에 온다
  const order = m.nodes.map((n, i) => ({ id: n.id, layer: n.layer, i })).sort((a, b) => a.layer - b.layer || a.i - b.i).map((x) => x.id);
  const parent = new Map();
  const depth = new Map();
  const meet = (a, b) => {
    let x = a;
    let y = b;
    while (x !== y) {
      if (x === null || y === null) return null;
      if (depth.get(x) >= depth.get(y)) x = parent.get(x);
      else y = parent.get(y);
    }
    return x;
  };
  for (const id of order) {
    const from = intoOf.get(id).map((e) => e.from);
    let p = from.length ? from[0] : null;
    for (let i = 1; i < from.length && p !== null; i += 1) p = meet(p, from[i]);
    parent.set(id, p);
    depth.set(id, p === null ? 1 : depth.get(p) + 1);
  }
  const hidden = new Map();
  for (const id of order) hidden.set(id, 0);
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const p = parent.get(order[i]);
    if (p !== null) hidden.set(p, hidden.get(p) + hidden.get(order[i]) + 1);
  }
  const shown = (folded) => {
    const shut = new Set();
    for (const id of folded || []) if (foldable.has(id)) shut.add(id);
    const boxes = new Set();
    const stack = [];
    for (const id of order) {
      if (intoOf.get(id).length === 0) {
        boxes.add(id);
        stack.push(id);
      }
    }
    while (stack.length) {
      const u = stack.pop();
      if (shut.has(u)) continue;
      for (const e of outOf.get(u)) {
        if (boxes.has(e.to)) continue;
        boxes.add(e.to);
        stack.push(e.to);
      }
    }
    const edges = new Set();
    for (const e of m.edges) if (boxes.has(e.from) && boxes.has(e.to) && !shut.has(e.from)) edges.add(e.id);
    return { boxes, edges, folded: shut };
  };
  return { foldable, parent, hidden, shown };
}

/** 접기 표시의 가운데. 흐름이 나가는 쪽 변의 가운데에서 12만큼 밖이다(위에서 아래면 아래 변). b 는 { x, y, w, h } 다. */
function fcFoldSpot(b, direction) {
  if (direction === 'BT') return { x: fcRound(b.x + b.w / 2), y: fcRound(b.y - 12) };
  if (direction === 'LR') return { x: fcRound(b.x + b.w + 12), y: fcRound(b.y + b.h / 2) };
  if (direction === 'RL') return { x: fcRound(b.x - 12), y: fcRound(b.y + b.h / 2) };
  return { x: fcRound(b.x + b.w / 2), y: fcRound(b.y + b.h + 12) };
}

/** 선의 d 를 명령과 점으로. fcLayout 의 선은 M, L, Q, C 와 절대 좌표만 쓴다. */
function fcPathParts(d) {
  const out = [];
  const re = /([A-Za-z])([^A-Za-z]*)/g;
  let hit = re.exec(d);
  while (hit !== null) {
    const body = hit[2].trim();
    const nums = body === '' ? [] : body.split(/[\s,]+/).map(Number);
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
    out.push({ c: hit[1], pts });
    hit = re.exec(d);
  }
  return out;
}

/** 보이는 것(상자, 그리는 화살표의 선과 이름)을 둘러싼 네모에 여백을 더한 것. 접힌 것이 없으면 그림 전체다. 화면이 맞춰 볼 때 쓴다. */
function fcBounds(m, shown) {
  if (!shown || shown.folded.size === 0) return { x: 0, y: 0, w: m.width, h: m.height };
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  const grow = (x, y) => {
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x);
    y2 = Math.max(y2, y);
  };
  for (const n of m.nodes) {
    if (!shown.boxes.has(n.id)) continue;
    grow(n.x, n.y);
    grow(n.x + n.w, n.y + n.h);
  }
  for (const e of m.edges) {
    if (!shown.edges.has(e.id)) continue;
    for (const part of fcPathParts(e.d)) for (const p of part.pts) grow(p[0], p[1]);
    if (e.labelLines.length) {
      grow(e.lx - e.lw / 2, e.ly - e.lh / 2);
      grow(e.lx + e.lw / 2, e.ly + e.lh / 2);
    }
  }
  if (x1 === Infinity) return { x: 0, y: 0, w: m.width, h: m.height };
  return { x: fcRound(x1 - FC_MARGIN), y: fcRound(y1 - FC_MARGIN), w: fcRound(x2 - x1 + 2 * FC_MARGIN), h: fcRound(y2 - y1 + 2 * FC_MARGIN) };
}

/** 움직이는 그림의 기본 크기(픽셀). 슬라이드에 넣기 좋은 16:9 다(마인드맵과 같다). */
const FC_SEQ_SIZE = { width: 1280, height: 720 };
/** 화살표 이름과 접기 표시를 위해 재생 순서에 넣는 가짜 노드의 id 앞 글자. 노드 id(n3)와 겹치지 않고, 재생 순서나 녹화에 적으면 논리가 거절한다. */
const FC_SEQ_PREFIX = 'edge:';
/** 움직이는 그림의 선과 화살표 머리의 색. 흰 바탕과 투명한 바탕(어두운 슬라이드)에서 모두 보이는 중간 회색이다. */
const FC_SEQ_LINE = '#6b7280';
const FC_FONT_FAMILY = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
/** 파일에 그리는 색. 밝은 바탕 하나로 그린다. [채움, 테두리]. 멈춘 SVG 파일(logic.ts)과 움직이는 SVG 가 같이 쓴다. */
const FC_FILE_COLORS = {
  start: ['#e3f4e6', '#3a9a4a'], end: ['#e3f4e6', '#3a9a4a'], process: ['#ffffff', '#4b5563'], decision: ['#fdf3d6', '#b98c00'],
  io: ['#e1edfb', '#2f7fd6'], subprocess: ['#ffffff', '#4b5563'], database: ['#eee6fb', '#8a55d6'], document: ['#dcf3f1', '#1f9c95'],
  manual: ['#fdeedd', '#e07b1f'], connector: ['#ffffff', '#4b5563'], note: ['#fff6c9', '#b9932a'],
};
const FC_UNKNOWN_COLORS = ['#f3f4f6', '#6b7280'];
const fcXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 재생 순서 모듈은 그릴 글에 "on...=" 이나 "javascript:" 꼴이 있으면 실행되는 것으로 보고 거절한다. 글에 그런 꼴이 있어도
// ("one = two") 그려지게 등호와 쌍점을 문자 참조로 적는다. 보이는 글자는 같다(마인드맵과 같다)
const fcSeqText = (v) => fcXml(v).replace(/=/g, '&#61;').replace(/:/g, '&#58;');
/** 화살표 머리. 선은 머리의 밑변에서 끝나고(자기에게 돌아오는 화살표는 끝점에서 끝난다) 머리는 선의 끝 방향을 따른다. */
const fcMarker = (id, half, tip) => `<marker id="${id}" viewBox="0 0 ${FC_ARROW} ${2 * half}" refX="${tip ? FC_ARROW : 0}" refY="${half}" markerWidth="${FC_ARROW}" markerHeight="${2 * half}" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L${FC_ARROW} ${half}L0 ${2 * half}z" fill="${FC_SEQ_LINE}"/></marker>`;

/**
 * 재생 순서 모듈(@aic/plugin-sdk/sequence)에 줄 { world, draw }. m 은 fcLayout 의 결과이고 그 방향 그대로 그린다. size 는 결과 그림의 크기,
 * transparent 가 참이면 흰 배경 네모를 그리지 않는다. fold 는 fcFold(m) 이고 빼면 여기서 만든다(여러 번 부를 때 한 번만 만들려고 받는다).
 * 좌표는 다 편 배치의 그림 단위(왼쪽 위가 0, 0)이고 상자는 어느 상태에서나 같은 곳에 있다.
 * 노드는 상자와, 화살표 하나에 하나인 가짜 노드(id 는 FC_SEQ_PREFIX + 화살표 id)다. 가짜 노드는 이름 있는 화살표마다 하나(이름을 그린다)와,
 * 접을 수 있는데 주인 나무에서 그 아래에 아무것도 없는 상자의 첫 앞 화살표에 하나(그려지는 것은 없고, 모듈이 그 상자의 접기 표시를
 * 그리게 한다)다. 가짜 노드의 위는 화살표가 나가는 상자이고 화살표를 그릴 때만 보인다. 이름이 없는 가짜 노드는 선이 나가는 점의 크기 0 네모다.
 * 선의 d 는 두 끝이 제자리에 있으면 배치의 d 그대로이고, 끝이 위 상자 안으로 들어가 있으면(펴기 전, 접은 뒤) 점마다 두 끝의 옮긴 만큼을
 * 선을 따라 간 거리의 비율로 나눠 옮긴다(처음 점은 나가는 상자만큼, 끝 점은 받는 상자만큼). 그래서 명령은 어느 상태에서나 같고, 선은 꺾이지
 * 않고 줄었다가 상자와 함께 자란다(점의 차례로 나누면 멀리 돌아가는 선이 자라는 동안 지그재그가 되는 것을 headless Edge 사진에서 보았다).
 */
function fcSequenceParts(m, size, transparent, fold) {
  const f = fold || fcFold(m);
  const boxOf = new Map();
  for (const n of m.nodes) boxOf.set(n.id, n);
  const edgeOf = new Map();
  const routes = new Map();
  for (const e of m.edges) {
    edgeOf.set(e.id, e);
    const parts = fcPathParts(e.d);
    // 점마다 선을 따라 간 거리(조절점도 점으로 본다)의 비율. 길이가 0 이면 차례의 비율이다
    const pts = [];
    for (const p of parts) for (const q of p.pts) pts.push(q);
    const run = [0];
    for (let i = 1; i < pts.length; i += 1) {
      const dx = pts[i][0] - pts[i - 1][0];
      const dy = pts[i][1] - pts[i - 1][1];
      run.push(run[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    const total = run[run.length - 1];
    const share = run.map((v, i) => (total > 0 ? v / total : i / Math.max(1, run.length - 1)));
    routes.set(e.id, { parts, share, d: e.d, from: boxOf.get(e.from), to: boxOf.get(e.to) });
  }
  const lower = new Set();
  for (const [, p] of f.parent) if (p !== null) lower.add(p);
  const need = new Set();
  for (const e of m.edges) {
    if (e.labelLines.length === 0) continue;
    need.add(e.id);
    lower.add(e.from);
  }
  for (const id of f.foldable) {
    if (lower.has(id)) continue;
    const e = m.edges.find((x) => x.from === id && !x.back && !x.self);
    if (e) need.add(e.id);
  }
  const pseudo = new Map();
  for (const e of m.edges) {
    if (!need.has(e.id)) continue;
    let box;
    if (e.labelLines.length) box = { x: fcRound(e.lx - e.lw / 2), y: fcRound(e.ly - e.lh / 2), w: e.lw, h: e.lh };
    else {
      const first = routes.get(e.id).parts[0];
      const p = first && first.pts.length ? first.pts[0] : [0, 0];
      box = { x: p[0], y: p[1], w: 0, h: 0 };
    }
    pseudo.set(FC_SEQ_PREFIX + e.id, { edge: e, box });
  }
  const world = {
    viewport: { width: (size && size.width) || FC_SEQ_SIZE.width, height: (size && size.height) || FC_SEQ_SIZE.height },
    padding: 32,
    maxScale: 2,
    parentOf: (id) => (pseudo.has(id) ? pseudo.get(id).edge.from : f.parent.has(id) ? f.parent.get(id) : null),
    layout(folded) {
      const s = f.shown(folded);
      const boxes = {};
      for (const n of m.nodes) if (s.boxes.has(n.id)) boxes[n.id] = { x: n.x, y: n.y, w: n.w, h: n.h };
      for (const [id, p] of pseudo) if (s.edges.has(p.edge.id)) boxes[id] = { x: p.box.x, y: p.box.y, w: p.box.w, h: p.box.h };
      const edges = [];
      for (const e of m.edges) if (s.edges.has(e.id)) edges.push({ id: e.id, from: e.from, to: e.to });
      return { boxes, edges };
    },
  };
  // 상자는 자기 네모의 왼쪽 위를 (0, 0) 으로 그린다
  const atZero = (b) => ({ ...b, x: 0, y: 0 });
  const draw = {
    // 공통 모듈은 background 가 없으면 배경 네모를 그리지 않는다
    ...(transparent ? {} : { background: '#ffffff' }),
    defs: fcMarker('fc-arrow', 4.5, false) + fcMarker('fc-arrow-thick', 5.5, false) + fcMarker('fc-arrow-tip', 4.5, true) + fcMarker('fc-arrow-tip-thick', 5.5, true),
    item(id) {
      const p = pseudo.get(id);
      if (p) {
        const e = p.edge;
        if (e.labelLines.length === 0) return '';
        const rows = fcLabelRows(e).map((r) => `<tspan x="${fcRound(r.x - p.box.x)}" y="${fcRound(r.y - p.box.y)}">${fcSeqText(r.text)}</tspan>`).join('');
        return `<text text-anchor="middle" font-family="${FC_FONT_FAMILY}" font-size="${FC_LABEL_FONT}" fill="#374151" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round">${rows}</text>`;
      }
      const n = boxOf.get(id);
      if (!n) return '';
      const [fill, stroke] = n.tag ? FC_UNKNOWN_COLORS : (FC_FILE_COLORS[n.shape] || FC_UNKNOWN_COLORS);
      const b = atZero(n);
      const shape = fcShapePaths(b);
      let out = `<path d="${shape.d}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
      if (shape.detail) out += `<path d="${shape.detail}" fill="none" stroke="${stroke}" stroke-width="1.2"/>`;
      const tag = fcTagRow(b);
      if (tag) out += `<text x="${tag.x}" y="${tag.y}" font-family="${FC_FONT_FAMILY}" font-size="${FC_TAG_FONT}" fill="#6b7280">${fcSeqText(tag.text)}</text>`;
      const rows = fcTextRows(b);
      if (rows.length) out += `<text text-anchor="middle" font-family="${FC_FONT_FAMILY}" font-size="${FC_FONT}" fill="#111827">${rows.map((r) => `<tspan x="${r.x}" y="${r.y}">${fcSeqText(r.text)}</tspan>`).join('')}</text>`;
      return out;
    },
    // 접힌 상자의 흐름이 나가는 쪽에 화면처럼 동그라미와, 그 상자 하나만 접으면 숨는 상자의 수를 그린다. 숨는 상자가 없으면(나가는 화살표만 숨으면) + 다
    foldMark(id) {
      const n = boxOf.get(id);
      if (!n || !f.foldable.has(id)) return '';
      const c = fcFoldSpot({ x: 0, y: 0, w: n.w, h: n.h }, m.direction);
      const count = f.hidden.get(id) || 0;
      return `<circle cx="${c.x}" cy="${c.y}" r="10" fill="#ffffff" stroke="${FC_SEQ_LINE}" stroke-width="1.2"/>`
        + `<text x="${c.x}" y="${fcRound(c.y + 4)}" text-anchor="middle" font-family="${FC_FONT_FAMILY}" font-size="11" fill="#4b5563">${count > 0 ? count : '+'}</text>`;
    },
    edge(a, b, e) {
      const r = routes.get(e.id);
      const sx = a.x - r.from.x;
      const sy = a.y - r.from.y;
      const tx = b.x - r.to.x;
      const ty = b.y - r.to.y;
      if (sx === 0 && sy === 0 && tx === 0 && ty === 0) return r.d;
      let j = 0;
      const move = (q) => {
        const t = r.share[j];
        j += 1;
        return `${fcRound(q[0] + (1 - t) * sx + t * tx)} ${fcRound(q[1] + (1 - t) * sy + t * ty)}`;
      };
      return r.parts.map((p) => p.c + p.pts.map(move).join(' ')).join('');
    },
    edgeAttrs(e) {
      const le = edgeOf.get(e.id);
      const thick = le.style === 'thick';
      return `fill="none" stroke="${FC_SEQ_LINE}" stroke-width="${thick ? 3 : 1.5}"${le.style === 'dotted' ? ' stroke-dasharray="5 4"' : ''} stroke-linecap="round" stroke-linejoin="round" marker-end="url(#fc-arrow${le.self ? '-tip' : ''}${thick ? '-thick' : ''})"`;
    },
  };
  return { world, draw };
}
// layout:end

export {
  FC_ALIASES, FC_DIRECTIONS, FC_FILE_COLORS, FC_KINDS, FC_SEQ_PREFIX, FC_SEQ_SIZE, FC_UNKNOWN_COLORS,
  fcBounds, fcFold, fcFoldSpot, fcKindName, fcLayout, fcPathParts, fcSequenceParts, fcShapePaths, fcTagRow, fcTextRows, fcLabelRows,
};
