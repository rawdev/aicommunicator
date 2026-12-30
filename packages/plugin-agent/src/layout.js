// AI Agents 의 책상 배치(설계 초안 9.3절). 책상(역할 하나와 "나")을 3열 2행에 놓고, 선을 책상 사이의 빈 곳으로만 지나게 한다.
// 위치는 저장하지 않고 계획의 역할과 단계만으로 여기서 정한다. 논리(저장하는 HTML)와 화면(ui/index.html)이 같은 글을 쓴다.
// build.mjs 가 아래 "layout:begin" 과 "layout:end" 사이를 화면 파일의 같은 표시 사이에 넣고, logic.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태를 쓰지 않는다. 같은 입력이면 같은 결과다.

// layout:begin
/** 책상의 폭과 높이를 정하는 수. 높이는 맡은 단계의 수로 정한다(화면과 HTML 이 같은 높이를 쓴다). */
const AG_DESK = { w: 220, head: 60, line: 20, foot: 44, gapX: 96, lane: 14, slot: 18 };
function agDeskHeight(steps) {
  return AG_DESK.head + AG_DESK.line * Math.max(1, steps) + AG_DESK.foot;
}

/**
 * 계획에서 책상과 선을 만든다. roles 는 [{ id, part }], steps 는 [{ key, role, number, needs, back }] 이다. "나" 의 책상(id "me")이 마지막이다.
 * 실선(needs)은 두 책상 사이의 같은 방향 선을 하나로 합치고 단계 번호를 모은다. 점선(back)도 같다. 진행하는 책상에서 "나" 로 결론이 간다.
 */
function agGraph(roles, steps) {
  const roleOf = {};
  for (const s of steps) roleOf[s.key] = s.role;
  const desks = roles.map((r) => {
    const mine = steps.filter((s) => s.role === r.id);
    const rank = mine.length ? Math.min(...mine.map((s) => s.number)) : 0;
    return { id: r.id, rank, h: agDeskHeight(mine.length), backs: mine.filter((s) => s.back).length };
  });
  desks.push({ id: 'me', rank: 1000, h: agDeskHeight(1), backs: 0 });
  const links = [];
  const add = (from, to, kind, n) => {
    if (!from || !to || from === to) return;
    let l = links.find((x) => x.from === from && x.to === to && x.kind === kind);
    if (!l) { l = { from, to, kind, steps: [] }; links.push(l); }
    if (n !== null && !l.steps.includes(n)) { l.steps.push(n); l.steps.sort((a, b) => a - b); }
  };
  for (const s of steps) for (const n of s.needs) add(roleOf[n], s.role, 'needs', s.number);
  for (const s of steps) if (s.back) add(s.role, roleOf[s.back.to], 'back', s.number);
  const lead = roles.find((r) => r.part === 'lead');
  if (lead) add(lead.id, 'me', 'result', null);
  return { desks, links };
}

/** 두 선분이 끝점 밖에서 만나는가(정수 좌표). */
function agCross(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const shared = (p, q) => p.x === q.x && p.y === q.y;
  if (shared(a, c) || shared(a, d) || shared(b, c) || shared(b, d)) return false;
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
/** 선분이 다른 점을 지나는가. */
function agThrough(a, b, p) {
  if ((p.x === a.x && p.y === a.y) || (p.x === b.x && p.y === b.y)) return false;
  return (b.x - a.x) * (p.y - a.y) === (b.y - a.y) * (p.x - a.x) && p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
}

/** 놓는 방법 하나의 점수. 엇갈림, 읽는 순서를 거스르는 쌍, 선의 길이 차례로 견준다. */
function agScore(desks, links, cells) {
  const at = {};
  desks.forEach((d, i) => { at[d.id] = { x: (cells[i] % 3) * 10, y: Math.floor(cells[i] / 3) * 10 }; });
  const segs = links.map((l) => [at[l.from], at[l.to]]);
  let cross = 0;
  for (let i = 0; i < segs.length; i += 1) {
    for (let j = i + 1; j < segs.length; j += 1) if (agCross(segs[i][0], segs[i][1], segs[j][0], segs[j][1])) cross += 1;
    for (const d of desks) if (agThrough(segs[i][0], segs[i][1], at[d.id])) cross += 1;
  }
  let inv = 0;
  for (let i = 0; i < desks.length; i += 1) for (let j = 0; j < desks.length; j += 1) if (desks[i].rank < desks[j].rank && cells[i] > cells[j]) inv += 1;
  let len = 0;
  for (const [a, b] of segs) len += Math.abs(a.x - b.x) / 10 + Math.abs(a.y - b.y) / 10;
  return [cross, inv, len];
}
const agBetter = (a, b) => { for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

/** 넓은 화면: 모든 놓는 방법(책상 여섯이면 720가지)을 견주어 가장 좋은 것을 고른다. 같으면 앞의 것이다. "나" 의 책상은 늘 마지막 칸이다(결과가 사람에게 온다). */
function agCells(desks, links) {
  const me = desks.findIndex((d) => d.id === 'me');
  let best = null;
  let bestScore = null;
  const used = [];
  const walk = (i) => {
    if (i === desks.length) {
      if (me >= 0 && used.some((c, k) => k !== me && c > used[me])) return;
      const sc = agScore(desks, links, used);
      if (!best || agBetter(sc, bestScore)) { best = used.slice(); bestScore = sc; }
      return;
    }
    for (let c = 0; c < 6; c += 1) {
      if (used.includes(c)) continue;
      used.push(c);
      walk(i + 1);
      used.pop();
    }
  };
  walk(0);
  return best ?? [];
}

/** 같은 곳에 닿는 선들의 자리. 가운데를 기준으로 slot 만큼 벌린다. */
const agSpread = (i, n, slot) => (i - (n - 1) / 2) * slot;

/**
 * 배치. graph 는 agGraph 의 것, opts.narrow 면 한 열이다. 돌려주는 desks 는 id 에서 { x, y, w, h }, lines 는 [{ from, to, kind, steps, points, label }] 이다.
 * 넓은 화면의 선은 세 가지 길로만 간다: 옆 칸이면 곧게, 다른 행이면 두 행 사이의 빈 곳으로, 같은 행의 두 칸 건너면 바깥 둘레로. 그래서 책상을 지나지 않는다.
 */
function agLayout(graph, opts) {
  const narrow = Boolean(opts && opts.narrow);
  return narrow ? agColumn(graph) : agGrid(graph);
}

function agGrid(graph) {
  const { desks, links } = graph;
  const W = AG_DESK.w;
  const cells = agCells(desks, links);
  const cellOf = {};
  desks.forEach((d, i) => { cellOf[d.id] = cells[i]; });
  const col = (id) => cellOf[id] % 3;
  const row = (id) => Math.floor(cellOf[id] / 3);
  const rowsUsed = [0, 1].filter((r) => desks.some((d) => row(d.id) === r));
  const rowH = [0, 1].map((r) => Math.max(0, ...desks.filter((d) => row(d.id) === r).map((d) => d.h)));
  // 선마다 길의 종류
  const routes = links.map((l) => {
    const [ra, rb, ca, cb] = [row(l.from), row(l.to), col(l.from), col(l.to)];
    if (ra === rb && Math.abs(ca - cb) === 1) return 'h';
    if (ra !== rb && ca === cb) return 'v';
    if (ra !== rb) return 'mid';
    return ra === 0 ? 'top' : 'bottom';
  });
  const lanes = { mid: 0, top: 0, bottom: 0 };
  const laneOf = routes.map((r) => (r === 'mid' || r === 'top' || r === 'bottom' ? lanes[r]++ : 0));
  const M = 24 + AG_DESK.lane * Math.max(lanes.top, lanes.bottom, 1);
  const gapY = rowsUsed.length > 1 ? 48 + AG_DESK.lane * lanes.mid : 0;
  const colsUsed = Math.max(...desks.map((d) => col(d.id))) + 1;
  const rowTop = [M, M + rowH[0] + gapY];
  if (!rowsUsed.includes(0)) rowTop[1] = M;
  const boxes = {};
  for (const d of desks) boxes[d.id] = { x: M + col(d.id) * (W + AG_DESK.gapX), y: rowTop[row(d.id)], w: W, h: d.h };
  // 책상 둘레의 자리. 위아래 변은 열마다, 옆 변은 두 책상의 쌍마다 나눈다
  const touch = {};
  const claim = (key, li) => { (touch[key] = touch[key] || []).push(li); };
  links.forEach((l, i) => {
    const r = routes[i];
    if (r === 'h') claim(`h:${[l.from, l.to].sort().join('|')}`, i);
    else if (r === 'v') claim(`c:${col(l.from)}:mid`, `v${i}`);
    else if (r === 'mid') { claim(`c:${col(l.from)}:mid`, `a${i}`); claim(`c:${col(l.to)}:mid`, `b${i}`); }
    else { claim(`c:${col(l.from)}:${r}:${l.from}`, `a${i}`); claim(`c:${col(l.to)}:${r}:${l.to}`, `b${i}`); }
  });
  const slotOf = (key, li) => { const all = touch[key]; return agSpread(all.indexOf(li), all.length, AG_DESK.slot); };
  const cx = (id) => boxes[id].x + W / 2;
  const lines = links.map((l, i) => {
    const r = routes[i];
    const a = boxes[l.from];
    const b = boxes[l.to];
    let points;
    let label;
    if (r === 'h') {
      const y = rowTop[row(l.from)] + Math.min(a.h, b.h) / 2 + slotOf(`h:${[l.from, l.to].sort().join('|')}`, i);
      const right = a.x < b.x;
      points = [{ x: right ? a.x + W : a.x, y }, { x: right ? b.x : b.x + W, y }];
      // 마주 가는 두 선의 글이 겹치지 않게 위쪽 선은 위에, 아래쪽 선은 아래에 적는다. 되돌아가는 선의 글은 두 줄이라 그만큼 더 비켜야 선을 덮지 않는다
      const two = l.kind === 'back' ? 8 : 0;
      label = { x: (points[0].x + points[1].x) / 2, y: slotOf(`h:${[l.from, l.to].sort().join('|')}`, i) > 0 ? y + 15 + two : y - 5 - two };
    } else if (r === 'v') {
      const x = cx(l.from) + slotOf(`c:${col(l.from)}:mid`, `v${i}`);
      const down = a.y < b.y;
      points = [{ x, y: down ? a.y + a.h : a.y }, { x, y: down ? b.y : b.y + b.h }];
      label = { x: x + 5, y: (points[0].y + points[1].y) / 2 + 4, anchor: 'start' };
    } else if (r === 'mid') {
      const xa = cx(l.from) + slotOf(`c:${col(l.from)}:mid`, `a${i}`);
      const xb = cx(l.to) + slotOf(`c:${col(l.to)}:mid`, `b${i}`);
      const y = rowTop[0] + rowH[0] + 18 + laneOf[i] * AG_DESK.lane;
      const down = a.y < b.y;
      points = [{ x: xa, y: down ? a.y + a.h : a.y }, { x: xa, y }, { x: xb, y }, { x: xb, y: down ? b.y : b.y + b.h }];
      // 되돌아가는 선의 글은 떠나는 곳에 적는다. 같은 책상으로 돌아오는 선이 여럿이어도 글이 겹치지 않는다
      label = l.kind === 'back' ? { x: xa + 5, y: (points[0].y + y) / 2 + 4, anchor: 'start' } : { x: xb + 5, y: (y + points[3].y) / 2 + 4, anchor: 'start' };
    } else {
      const xa = cx(l.from) + slotOf(`c:${col(l.from)}:${r}:${l.from}`, `a${i}`);
      const xb = cx(l.to) + slotOf(`c:${col(l.to)}:${r}:${l.to}`, `b${i}`);
      const top = r === 'top';
      const y = top ? M - 14 - laneOf[i] * AG_DESK.lane : rowTop[1] + rowH[1] + 14 + laneOf[i] * AG_DESK.lane;
      points = [{ x: xa, y: top ? a.y : a.y + a.h }, { x: xa, y }, { x: xb, y }, { x: xb, y: top ? b.y : b.y + b.h }];
      // 되돌아가는 선의 글은 떠나는 곳에 적는다. 같은 책상으로 돌아오는 선이 여럿이어도 글이 겹치지 않는다
      label = l.kind === 'back' ? { x: xa + 5, y: (points[0].y + y) / 2 + 4, anchor: 'start' } : { x: xb + 5, y: (y + points[3].y) / 2 + 4, anchor: 'start' };
    }
    return { from: l.from, to: l.to, kind: l.kind, steps: l.steps, points, label };
  });
  const bottom = rowsUsed.includes(1) ? rowTop[1] + rowH[1] : rowTop[0] + rowH[0];
  return { narrow: false, width: M * 2 + colsUsed * W + (colsUsed - 1) * AG_DESK.gapX, height: bottom + M, desks: boxes, lines };
}

/** 좁은 화면: 한 열에 읽는 차례로 놓는다. 이웃한 아래 책상으로 가는 선은 곧게, 나머지는 왼쪽 둘레로 간다. 되돌아가기는 그리지 않고 책상 안에 글로 적는다. */
function agColumn(graph) {
  const W = AG_DESK.w;
  const order = graph.desks.map((d, i) => ({ d, i })).sort((a, b) => a.d.rank - b.d.rank || a.i - b.i).map((x) => x.d);
  const links = graph.links.filter((l) => l.kind !== 'back');
  const idx = {};
  order.forEach((d, i) => { idx[d.id] = i; });
  const straight = (l) => idx[l.to] === idx[l.from] + 1;
  let lane = 0;
  const laneOf = links.map((l) => (straight(l) ? 0 : lane++));
  const left = 20 + AG_DESK.lane * lane;
  const gap = 40;
  const boxes = {};
  let y = 16;
  // 되돌아가기를 책상 안에 글로 적으므로 그 줄만큼 높다
  for (const d of order) { const h = d.h + AG_DESK.line * d.backs; boxes[d.id] = { x: left, y, w: W, h }; y += h + gap; }
  const sides = {};
  const claim = (key, li) => { (sides[key] = sides[key] || []).push(li); };
  links.forEach((l, i) => {
    if (straight(l)) claim(`v:${l.from}`, `v${i}`);
    else { claim(`l:${l.from}`, `a${i}`); claim(`l:${l.to}`, `b${i}`); }
  });
  const slot = (key, li) => { const all = sides[key]; return agSpread(all.indexOf(li), all.length, AG_DESK.slot); };
  const lines = links.map((l, i) => {
    const a = boxes[l.from];
    const b = boxes[l.to];
    if (straight(l)) {
      const x = a.x + W / 2 + slot(`v:${l.from}`, `v${i}`);
      return { from: l.from, to: l.to, kind: l.kind, steps: l.steps, points: [{ x, y: a.y + a.h }, { x, y: b.y }], label: { x: x + 5, y: a.y + a.h + gap / 2 + 4, anchor: 'start' } };
    }
    const ya = a.y + a.h / 2 + slot(`l:${l.from}`, `a${i}`);
    const yb = b.y + b.h / 2 + slot(`l:${l.to}`, `b${i}`);
    const x = left - 12 - laneOf[i] * AG_DESK.lane;
    return { from: l.from, to: l.to, kind: l.kind, steps: l.steps, points: [{ x: a.x, y: ya }, { x, y: ya }, { x, y: yb }, { x: b.x, y: yb }], label: { x: x + 5, y: yb - 5, anchor: 'start' } };
  });
  return { narrow: true, width: left + W + 16, height: y - gap + 16, desks: boxes, lines };
}
// layout:end

export { AG_DESK, agDeskHeight, agGraph, agLayout };
