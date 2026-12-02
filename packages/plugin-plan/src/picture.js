// 작업 트리의 움직이는 그림(032 39절, rawdev 2026-11-25 "둘 다 붙이기"). 재생 순서의 공통 모듈(@aic/plugin-sdk/sequence)에 줄 world 와 draw 를 만든다.
// 그림은 화면과 같은 들여 쓴 윤곽이다. 가지마다 상태 표시와 이름이 든 네모 하나이고, 아래 가지는 오른쪽으로 들여 위 가지의 아래에 놓이며 꺾인 선으로 잇는다.
// 맨 위 가지(목표)는 어두운 네모, 답을 기다리는 질문이 있는 가지에는 노란 "? 수" 표시, 접힌 가지에는 네모 안 오른쪽에 "+숨은 수" 를 그린다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(renderOutput 의 움직이는 SVG)와 화면(미리보기와 녹화)이 같은 글을 쓴다.
// build.mjs 가 아래 "picture:begin" 과 "picture:end" 사이를 화면 파일의 같은 표시 사이에 넣고, sequence.test.ts 가 둘이 같은지 본다.
// 시각, 난수, DOM 을 쓰지 않는다. 같은 입력이면 같은 결과다. 글자 너비는 잴 수 없어 글자 종류로 어림한다(마인드맵의 layout.js 와 같은 방법).

// picture:begin
const TP_SIZE = { width: 1280, height: 720 };
const TP_FONT = "system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";
const TP_INDENT = 32;
const TP_GAP = 10;
const TP_ROOT_GAP = 24;
const TP_MAX_TEXT = 420;
const TP_MAX_LINES = 3;
const TP_MARK = 30;
const TP_FOLD = 36;

function tpCharWidth(ch, size) {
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

function tpTextWidth(text, size) {
  let w = 0;
  for (const ch of text) w += tpCharWidth(ch, size);
  return w;
}

/** 낱말 단위로 줄을 나눈다. 낱말 하나가 한 줄보다 길면 글자 단위로 자른다. TP_MAX_LINES 를 넘으면 마지막 줄 끝을 "…" 로 줄인다. */
function tpWrap(title, size, max) {
  const lines = [];
  let line = '';
  let lw = 0;
  const flush = () => {
    lines.push(line);
    line = '';
    lw = 0;
  };
  for (const word of String(title).split(' ')) {
    const piece = line === '' ? word : ` ${word}`;
    const pw = tpTextWidth(piece, size);
    if (line !== '' && lw + pw <= max) {
      line += piece;
      lw += pw;
      continue;
    }
    if (line !== '') flush();
    for (const ch of word) {
      const cw = tpCharWidth(ch, size);
      if (line !== '' && lw + cw > max) flush();
      line += ch;
      lw += cw;
    }
  }
  if (line !== '' || lines.length === 0) lines.push(line);
  if (lines.length <= TP_MAX_LINES) return lines;
  const kept = lines.slice(0, TP_MAX_LINES);
  let last = kept[TP_MAX_LINES - 1];
  while (last.length > 0 && tpTextWidth(`${last}…`, size) > max) last = [...last].slice(0, -1).join('');
  kept[TP_MAX_LINES - 1] = `${last}…`;
  return kept;
}

const tpRound = (v) => Math.round(v * 10) / 10;
const tpXml = (v) => String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 공통 모듈은 "one = two" 나 "a:b" 같은 글을 실행되는 것으로 보고 거절하므로 등호와 쌍점은 문자 참조로 적는다(마인드맵과 같다)
const tpText = (v) => tpXml(v).replace(/=/g, '&#61;').replace(/:/g, '&#58;');

/**
 * 작업 트리의 재생 순서에 줄 world 와 draw.
 * tasks 는 [{ id, parent, title, status: 'todo' | 'doing' | 'done', asks }] 이고 형제의 차례는 목록의 차례다.
 * asks 는 그 가지에 붙은 질문 중 답을 기다리는 것의 수다. 부모가 목록에 없는 가지는 맨 위 가지로 본다.
 * 좌표는 첫 맨 위 가지의 왼쪽 위가 (0, 0) 이다. 아래 가지를 펴거나 접어도 맨 위 가지는 움직이지 않는다.
 */
function taskPictureParts(tasks, size) {
  const byId = new Map();
  for (const t of tasks) if (t && typeof t.id === 'string' && !byId.has(t.id)) byId.set(t.id, t);
  const kids = new Map();
  const roots = [];
  for (const t of byId.values()) {
    const p = typeof t.parent === 'string' && byId.has(t.parent) && t.parent !== t.id ? t.parent : null;
    if (p === null) roots.push(t.id);
    else {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(t.id);
    }
  }
  // 깊이와 크기는 접힌 상태와 상관없이 정한다(공통 모듈은 노드의 크기가 바뀌지 않는다고 본다). 고리가 있으면 처음 만난 곳까지만 그린다
  const info = new Map();
  const parent = new Map();
  const measure = (id, depth, from) => {
    if (info.has(id)) return;
    const t = byId.get(id);
    const fontSize = depth === 0 ? 17 : 14;
    const lineH = Math.round(fontSize * 1.45);
    const padY = depth === 0 ? 10 : 7;
    const lines = tpWrap(t.title === '' ? '…' : t.title, fontSize, TP_MAX_TEXT);
    const textW = Math.max(...lines.map((l) => tpTextWidth(l, fontSize)));
    const asks = Number.isInteger(t.asks) && t.asks > 0 ? t.asks : 0;
    const asksW = asks ? tpTextWidth(`? ${asks}`, 12) + 14 : 0;
    const hasKids = (kids.get(id) || []).length > 0;
    const w = Math.ceil(TP_MARK + textW + 12 + (asks ? asksW + 8 : 0) + (hasKids ? TP_FOLD : 0));
    const h = lines.length * lineH + padY * 2;
    const status = t.status === 'doing' || t.status === 'done' ? t.status : 'todo';
    info.set(id, { depth, fontSize, lineH, padY, lines, textW, asks, asksW, hasKids, w, h, status });
    parent.set(id, from);
    for (const k of kids.get(id) || []) measure(k, depth + 1, id);
  };
  for (const r of roots) measure(r, 0, null);
  const shownKids = (id) => (kids.get(id) || []).filter((k) => parent.get(k) === id);

  const world = {
    viewport: { width: (size && size.width) || TP_SIZE.width, height: (size && size.height) || TP_SIZE.height },
    padding: 32,
    maxScale: 2,
    parentOf: (id) => (parent.has(id) ? parent.get(id) : null),
    layout(folded) {
      const fold = new Set(folded);
      const boxes = {};
      const edges = [];
      let y = 0;
      const walk = (id) => {
        const n = info.get(id);
        boxes[id] = { x: n.depth * TP_INDENT, y, w: n.w, h: n.h };
        y += n.h + TP_GAP;
        if (fold.has(id)) return;
        for (const k of shownKids(id)) {
          edges.push({ id: k, from: id, to: k });
          walk(k);
        }
      };
      roots.forEach((r, i) => {
        if (i > 0) y += TP_ROOT_GAP - TP_GAP;
        walk(r);
      });
      return { boxes, edges };
    },
  };

  const markY = (n) => tpRound(n.padY + n.lineH / 2);
  const draw = {
    background: '#ffffff',
    item(id) {
      const n = info.get(id);
      if (!n) return '';
      const root = n.depth === 0;
      const fill = root ? '#1f2328' : n.status === 'doing' ? '#e2f0f6' : '#ffffff';
      const stroke = root ? '#1f2328' : n.status === 'doing' ? '#1f6a8c' : '#c9ced4';
      const ink = root ? '#ffffff' : n.status === 'done' ? '#5f6771' : '#1f2328';
      const cy = markY(n);
      let mark;
      if (n.status === 'done') mark = `<circle cx="15" cy="${cy}" r="6.5" fill="#1d7a46"/><path d="M11.8 ${tpRound(cy + 0.2)}L14.2 ${tpRound(cy + 2.6)}L18.4 ${tpRound(cy - 2.2)}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
      else if (n.status === 'doing') mark = `<circle cx="15" cy="${cy}" r="6.5" fill="${root ? '#7cc0dd' : '#1f6a8c'}"/><circle cx="15" cy="${cy}" r="2.4" fill="${root ? '#1f2328' : '#ffffff'}"/>`;
      else mark = `<circle cx="15" cy="${cy}" r="5.8" fill="none" stroke="${root ? '#c9ced4' : '#8a929b'}" stroke-width="1.6"/>`;
      const spans = n.lines
        .map((line, i) => `<tspan x="${TP_MARK}" y="${tpRound(n.padY + i * n.lineH + (n.lineH - n.fontSize) / 2 + n.fontSize * 0.82)}">${tpText(line)}</tspan>`)
        .join('');
      const done = n.status === 'done' && !root ? ' text-decoration="line-through"' : '';
      let asks = '';
      if (n.asks) {
        const ax = tpRound(TP_MARK + n.textW + 12);
        asks = `<rect x="${ax}" y="${tpRound(cy - 9)}" width="${tpRound(n.asksW)}" height="18" rx="9" fill="#fff3d6" stroke="#e8c46a"/>`
          + `<text x="${tpRound(ax + n.asksW / 2)}" y="${tpRound(cy + 4)}" text-anchor="middle" font-family="${TP_FONT}" font-size="12" font-weight="600" fill="#7a4d00">? ${n.asks}</text>`;
      }
      return `<rect width="${n.w}" height="${n.h}" rx="${root ? 10 : 7}" fill="${fill}" stroke="${stroke}" stroke-width="${n.status === 'doing' && !root ? 1.8 : 1.2}"/>`
        + mark
        + `<text font-family="${TP_FONT}" font-size="${n.fontSize}"${root ? ' font-weight="600"' : ''} fill="${ink}"${done}>${spans}</text>`
        + asks;
    },
    // 접힌 가지의 네모 안 오른쪽에 그 아래 가지의 수를 작게 그린다(그 몫의 너비는 늘 비워 둔다)
    foldMark(id, hidden) {
      const n = info.get(id);
      if (!n || !n.hasKids) return '';
      const root = n.depth === 0;
      const x = n.w - TP_FOLD + 4;
      const cy = markY(n);
      return `<rect x="${x}" y="${tpRound(cy - 9)}" width="${TP_FOLD - 10}" height="18" rx="9" fill="${root ? '#383d44' : '#f0f1f3'}" stroke="${root ? '#5f6771' : '#c9ced4'}"/>`
        + `<text x="${tpRound(x + (TP_FOLD - 10) / 2)}" y="${tpRound(cy + 4)}" text-anchor="middle" font-family="${TP_FONT}" font-size="11" fill="${root ? '#e6e8eb' : '#5f6771'}">+${hidden}</text>`;
    },
    // 위 가지의 상태 표시 아래에서 내려와 아래 가지의 왼쪽 가운데로 꺾인다. 어느 상태에서나 M 하나와 L 둘이다
    edge(a, b) {
      const x1 = tpRound(a.x + 15);
      const y1 = tpRound(a.y + a.h);
      const y2 = tpRound(b.y + b.h / 2);
      const x2 = tpRound(b.x);
      return `M${x1} ${y1}L${x1} ${y2}L${x2} ${y2}`;
    },
    edgeAttrs() {
      return 'fill="none" stroke="#9aa1a9" stroke-width="1.5" stroke-linejoin="round"';
    },
  };
  return { world, draw };
}
// picture:end

export { TP_SIZE, taskPictureParts };
