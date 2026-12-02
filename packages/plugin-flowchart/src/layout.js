// 순서도의 종류 이름, 상자 크기와 모양, 층 배치(docs/ko/plugins/flowchart.md 3절, 7절). 노드의 위치는 저장하지 않고 노드와 화살표의 차례와 방향만으로 여기서 정한다.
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
// layout:end

export { FC_ALIASES, FC_DIRECTIONS, FC_KINDS, fcKindName, fcLayout, fcShapePaths, fcTagRow, fcTextRows, fcLabelRows };
