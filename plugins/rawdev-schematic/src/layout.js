// 부품 배치와 선 긋기(docs/ko/history/draft_plugin_schematic.md 5절). 위치는 저장하지 않고 부품과 넷만으로 여기서 정한다. at 이 있는 부품만 그 자리에 둔다.
// 이 파일은 타입 없는 보통 JavaScript 다. 논리(그림과 part.move)와 화면(ui/index.html)이 같은 글을 쓴다.
// build.mjs 가 아래 "layout:begin" 과 "layout:end" 사이를 화면 파일의 같은 표시 사이에 넣고, layout.test.ts 가 둘이 같은지 본다.
// 시각, 난수, 전역 상태, 삼각함수를 쓰지 않는다. 같은 입력이면 같은 결과다. 일의 양을 정해 두어(SCH_BUDGET) 어느 컴퓨터에서나 같은 넷이 이름표가 된다.
// 결과는 격자 단위(50 mil)다. 다음 버전의 KiCad 회로도 내보내기가 부품의 자리, 돌림, 선분, 전원 기호, 넷 이름표를 그대로 적는다.
import { SCH_KINDS, schBoxOf, schDown, schIsBox, schNetLabel, schPins, schPlace, schPowerShape, schTextWidth, schUnion, schVolts } from './symbols.js';

// layout:begin
/** 한 열 안에서 부품 사이(격자). */
const SCH_GAP_Y = 3;
/** 열 사이. 선이 지나갈 자리다. 열 사이를 지나는 넷이 많으면 더 벌린다. */
const SCH_GAP_X = 4;
/** 떨어진 회로 사이. */
const SCH_GAP_BLOCK = 6;
/** 이보다 핀이 많은 넷은 선 대신 이름표로 잇는다. */
const SCH_MANY_PINS = 12;
/** 핀들을 둘러싼 네모의 가로와 세로의 합이 이보다 긴 넷은 이름표로 잇는다. */
const SCH_FAR = 90;
/**
 * 선 하나를 찾을 때 둘러보는 칸의 수와, 그림 하나에서 쓰는 모든 칸의 수. 넘으면 그 넷은 이름표가 된다.
 * 격리 실행기(QuickJS)는 칸 하나에 7~8 마이크로초가 들어, 한도까지 써도 0.6초쯤이다(300 부품의 보기 회로는 3만 4천 칸, layout.test.ts).
 */
const SCH_SEARCH = 5000;
const SCH_BUDGET = 80000;
/** 남은 거리의 어림에 곱하는 값. 1 이면 가장 짧은 길을 찾지만 둘러보는 칸이 여섯 배쯤 많아 2 로 둔다(꺾기와 엇갈리기의 값이 있어 길은 거의 같다). */
const SCH_PULL = 2;
/** 선 찾기의 값: 한 칸, 꺾기, 다른 넷과 엇갈리기. */
const SCH_STEP = 1;
const SCH_BEND = 3;
const SCH_CROSS = 6;

/** 글 하나와 그 상자(격자). anchor 는 start, middle, end 다. */
function schText(s, x, y, size, anchor, cls) {
  const w = schTextWidth(s, size);
  const x0 = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
  return { s, x, y, size, anchor, cls, box: { x0, y0: y - size * 0.85, x1: x0 + w, y1: y + size * 0.2 } };
}
/** 부품 번호와 값을 적을 곳. 가로로 놓인 두 핀 부품은 위와 아래, 세로이거나 다른 모양은 오른쪽, 네모 기호는 네모의 위와 아래다. */
function schPartTexts(part, s) {
  const out = [];
  const b = s.body;
  const value = typeof part.value === 'string' ? part.value : '';
  if (schIsBox(part.kind) || part.kind === 'opamp') {
    const tops = s.pins.filter((q) => q.d[1] < 0 && q.x < b.x1);
    const bottoms = s.pins.filter((q) => q.d[1] > 0 && q.x < b.x1);
    // 위와 아래의 핀에 붙는 전원 기호(폭 2.2)를 비켜 첫 핀의 왼쪽에 적는다
    if (tops.length) out.push(schText(part.ref, Math.min(...tops.map((q) => q.x)) - 1.6, b.y0 - 0.6, 1.2, 'end', 'ref'));
    else out.push(schText(part.ref, b.x0, b.y0 - 0.6, 1.2, 'start', 'ref'));
    const below = bottoms.length ? [Math.min(...bottoms.map((q) => q.x)) - 1.6, 'end'] : [b.x0, 'start'];
    if (value) out.push(schText(value, below[0], b.y1 + 1.5, 1.1, below[1], 'val'));
    // 모르는 종류는 네모 아래에 종류 이름을 기울여 적는다
    if (!SCH_KINDS.includes(part.kind)) out.push(schText(part.kind, below[0], b.y1 + (value ? 2.8 : 1.5), 1, below[1], 'kind'));
    return out;
  }
  const flat = s.pins.length === 2 && s.pins.every((q) => q.d[1] === 0);
  if (flat) {
    const cx = (b.x0 + b.x1) / 2;
    out.push(schText(part.ref, cx, b.y0 - 0.5, 1.2, 'middle', 'ref'));
    if (value) out.push(schText(value, cx, b.y1 + 1.4, 1.1, 'middle', 'val'));
    return out;
  }
  const cy = (b.y0 + b.y1) / 2;
  out.push(schText(part.ref, b.x1 + 0.6, cy - 0.25, 1.2, 'start', 'ref'));
  if (value) out.push(schText(value, b.x1 + 0.6, cy + 1.15, 1.1, 'start', 'val'));
  return out;
}
const schShift = (b, x, y) => ({ x0: b.x0 + x, y0: b.y0 + y, x1: b.x1 + x, y1: b.y1 + y });
const schHits = (a, b, pad) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;
/** 두 핀 부품을 놓는 돌림. 정해진 모양이 가로(핀 1 이 왼쪽)인 것과 세로(핀 1 이 위)인 것이 있다. */
function schTurnFor(kind, first, where) {
  const upright = kind === 'voltage-source' || kind === 'current-source' || kind === 'battery';
  if (where === 'left') return upright ? (first ? 270 : 90) : first ? 0 : 180;
  if (where === 'right') return upright ? (first ? 90 : 270) : first ? 180 : 0;
  if (where === 'top') return upright ? (first ? 0 : 180) : first ? 90 : 270;
  return upright ? (first ? 180 : 0) : first ? 270 : 90;
}

/**
 * 회로를 놓고 선을 긋는다. circuit 은 { parts: [{ id, ref, kind, value?, pins?, at?, turn? , nc? }], nets: [{ id, name, pins: ["R1.2"], power? }] } 이고,
 * 두 목록은 만든 차례다(새 부품이 뒤에 오므로 부품 하나를 더해도 앞의 것이 덜 움직인다). opts.route 가 false 면 배치만 한다.
 * 결과의 parts[i] 는 circuit.parts[i] 의 자리, 돌림, 기호, 글, 전원 기호이고, wires 는 넷마다의 선분, dots 는 갈라지는 점, labels 는 넷 이름표다.
 */
function schLayout(circuit, opts) {
  const o = opts || {};
  const parts = circuit.parts;
  const nets = circuit.nets;
  const n = parts.length;
  const refAt = new Map();
  parts.forEach((p, i) => refAt.set(p.ref, i));
  const pinNet = parts.map(() => new Map());
  nets.forEach((net, k) => {
    for (const t of net.pins) {
      const dot = t.indexOf('.');
      const i = dot > 0 ? refAt.get(t.slice(0, dot)) : undefined;
      if (i !== undefined) pinNet[i].set(t.slice(dot + 1), k);
    }
  });
  const power = nets.map((x) => typeof x.power === 'string' && x.power !== '');
  const pins = parts.map(schPins);
  const fixed = parts.map((p) => Array.isArray(p.at) && p.at.length === 2);
  const box = parts.map((p) => schIsBox(p.kind) || p.kind === 'opamp');
  const onNet = nets.map(() => []);
  parts.forEach((p, i) => { for (const q of pins[i]) { const k = pinNet[i].get(q.n); if (k !== undefined) onNet[k].push(i); } });
  const sigOf = parts.map((p, i) => {
    const s = [];
    for (const q of pins[i]) { const k = pinNet[i].get(q.n); if (k !== undefined && !power[k] && !s.includes(k)) s.push(k); }
    return s;
  });

  // --- 나누기: 줄기(main), 넷에 매달린 두 핀 부품(shunt), 전원에만 붙은 것과 어디에도 붙지 않은 것(loose), 자리를 받은 것(fixed) ---
  const role = parts.map((p, i) => {
    if (fixed[i]) return 'fixed';
    if (box[i]) return 'main';
    const s = sigOf[i];
    if (!s.length) return 'loose';
    if (pins[i].length <= 2 && s.length === 1 && pins[i].filter((q) => pinNet[i].get(q.n) === s[0]).length === 1) return 'shunt';
    return 'main';
  });
  // 줄기가 없는 넷에 매달린 것은 첫 것을 줄기로 삼는다
  nets.forEach((net, k) => {
    if (power[k] || onNet[k].some((i) => role[i] === 'main')) return;
    const first = onNet[k].find((i) => role[i] === 'shunt');
    if (first !== undefined) role[first] = 'main';
  });

  // --- 떨어진 회로 ---
  const up = parts.map((_, i) => i);
  const top = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  nets.forEach((net, k) => {
    if (power[k]) return;
    const mains = onNet[k].filter((i) => role[i] === 'main');
    for (let j = 1; j < mains.length; j += 1) { const [a, b] = [top(mains[0]), top(mains[j])]; if (a !== b) up[Math.max(a, b)] = Math.min(a, b); }
  });
  const blocks = new Map();
  parts.forEach((p, i) => { if (role[i] !== 'main') return; const r = top(i); if (!blocks.has(r)) blocks.set(r, []); blocks.get(r).push(i); });

  // --- 열: 입력 단자나 전원에서 넷을 따라 가까운 것부터 오른쪽으로. 네모 기호의 왼쪽 핀에 붙은 것은 왼쪽 열이다 ---
  const col = new Array(n).fill(null);
  const dirIn = new Array(n).fill(1);
  const side = new Array(n).fill(null);
  const turn = parts.map((p) => (typeof p.turn === 'number' ? p.turn : null));
  const freeSides = parts.map((p, i) => p.kind === 'connector' && !pins[i].some((q) => q.side));
  const sidesCache = new Map();
  /** 네모 기호와 op amp 핀의 쪽(돌린 뒤). */
  function sideOf(i, q) {
    const key = `${i} ${side[i]} ${turn[i] ?? 0}`;
    let list = sidesCache.get(key);
    if (!list) {
      list = schPlace(parts[i], 0, 0, turn[i] ?? 0, side[i]).pins.map((x) => (x.d[0] < 0 ? 'left' : x.d[0] > 0 ? 'right' : x.d[1] < 0 ? 'top' : 'bottom'));
      sidesCache.set(key, list);
    }
    return list[q];
  }
  const stepOf = (i, q, root) => {
    if (box[i]) return sideOf(i, q) === 'left' ? -1 : 1;
    return root ? 1 : dirIn[i];
  };
  for (const list of blocks.values()) {
    const score = (i) => (parts[i].kind === 'connector' ? 3 : ['voltage-source', 'battery', 'current-source'].includes(parts[i].kind) ? 2 : 0);
    let root = list[0];
    for (const i of list) if (score(i) > score(root) || (score(i) === score(root) && score(i) === 0 && pins[i].length > pins[root].length)) root = i;
    col[root] = 0;
    if (freeSides[root]) side[root] = 'right';
    const queue = [root];
    for (let h = 0; h < queue.length; h += 1) {
      const i = queue[h];
      pins[i].forEach((q, t) => {
        const k = pinNet[i].get(q.n);
        if (k === undefined || power[k]) return;
        const step = stepOf(i, t, i === root);
        for (const j of onNet[k]) {
          if (j === i || role[j] !== 'main' || col[j] !== null) continue;
          col[j] = col[i] + step;
          dirIn[j] = step;
          if (freeSides[j]) side[j] = step > 0 ? 'left' : 'right';
          queue.push(j);
        }
      });
    }
  }

  // --- 돌림 ---
  const avgCol = (i, q) => {
    const k = pinNet[i].get(q.n);
    if (k === undefined || power[k]) return null;
    const cs = onNet[k].filter((j) => j !== i && col[j] !== null).map((j) => col[j]);
    return cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : null;
  };
  const upright = new Array(n).fill(false);
  parts.forEach((p, i) => {
    if (turn[i] !== null || role[i] !== 'main' || box[i]) return;
    if (pins[i].length !== 2) { turn[i] = 0; return; }
    const a = avgCol(i, pins[i][0]);
    const b = avgCol(i, pins[i][1]);
    const da = a === null ? null : a - col[i];
    const db = b === null ? null : b - col[i];
    if (da !== null && db !== null && da !== 0 && (da > 0) === (db > 0)) { upright[i] = true; turn[i] = schTurnFor(p.kind, true, 'top'); return; }
    turn[i] = schTurnFor(p.kind, (da ?? -1) <= (db ?? 1), 'left');
  });

  // --- 차지하는 네모: 기호, 번호와 값, 전원 기호 ---
  const powerText = (k) => nets[k].name;
  /** 부품 i 를 (x, y) 에 놓은 모습. */
  function viewOf(i, x, y, t) {
    const p = parts[i];
    const s = schPlace(p, x, y, t, side[i]);
    const texts = schPartTexts(p, s);
    const powers = [];
    let foot = s.box;
    for (const q of s.pins) {
      const k = pinNet[i].get(q.n);
      if (k === undefined || !power[k]) continue;
      const ground = schDown(nets[k].power);
      // 옆 핀의 전원 기호와 겹치면 같은 넷은 이름을 한 번만 쓰고, 다른 넷은 줄을 늘려 비킨다
      let g = schPowerShape(q.x, q.y, q.d, powerText(k), ground, 1.2);
      for (let stem = 1.2, tries = 0; tries < 4; tries += 1) {
        const hit = powers.find((o) => schHits(o.box, g.box, 0.1));
        if (!hit) break;
        if (hit.net === k) { g = schPowerShape(q.x, q.y, q.d, '', ground, stem); break; }
        stem += 2;
        g = schPowerShape(q.x, q.y, q.d, powerText(k), ground, stem);
      }
      powers.push({ net: k, pin: q.n, x: q.x, y: q.y, d: q.d, ground, ...g });
      foot = schUnion(foot, g.box);
    }
    for (const t2 of texts) foot = schUnion(foot, t2.box);
    return { s, texts, powers, foot };
  }
  const footCache = new Map();
  const footOf = (i, t) => {
    const key = `${i} ${t} ${side[i]}`;
    if (!footCache.has(key)) footCache.set(key, viewOf(i, 0, 0, t));
    return footCache.get(key);
  };

  // --- 줄기의 자리: 열마다 위에서 아래로. 앞 열에 놓인 짝 핀과 높이를 맞춘다 ---
  const X = new Array(n).fill(0);
  const Y = new Array(n).fill(0);
  const placed = new Array(n).fill(false);
  const pinY = new Map();
  const notePins = (i) => { for (const q of footOf(i, turn[i] ?? 0).s.pins) pinY.set(`${i}:${q.n}`, q.y + Y[i]); };
  parts.forEach((p, i) => {
    if (!fixed[i]) return;
    X[i] = Math.round(p.at[0]);
    Y[i] = Math.round(p.at[1]);
    if (turn[i] === null) turn[i] = 0;
    if (freeSides[i]) side[i] = 'right';
    placed[i] = true;
    notePins(i);
  });
  const want = (i, t) => {
    const v = footOf(i, t);
    const ys = [];
    for (const q of v.s.pins) {
      const k = pinNet[i].get(q.n);
      if (k === undefined || power[k]) continue;
      for (const j of onNet[k]) {
        if (j === i || !placed[j]) continue;
        for (const r of pins[j]) if (pinNet[j].get(r.n) === k) ys.push(pinY.get(`${j}:${r.n}`) - q.y);
      }
    }
    return ys.length ? Math.round(ys.reduce((a, b) => a + b, 0) / ys.length) : null;
  };
  const blockList = [...blocks.values()];
  const slotOf = new Array(n).fill(null);
  for (const list of blockList) {
    // 뿌리(열 0)부터 가까운 열의 차례로 놓아, 먼 열이 가까운 열의 높이에 맞춘다
    const cols = [...new Set(list.map((i) => col[i]))].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
    for (const c of cols) {
      const here = list.filter((i) => col[i] === c);
      for (const i of here) {
        if (!upright[i]) continue;
        // 세로로 놓을 두 핀 부품은 이미 놓인 짝이 높은 핀을 위로 둔다
        const tA = want(i, schTurnFor(parts[i].kind, true, 'top'));
        const tB = want(i, schTurnFor(parts[i].kind, false, 'top'));
        const ys = pins[i].map((q) => { const k = pinNet[i].get(q.n); const js = onNet[k]?.filter((j) => j !== i && placed[j]) ?? []; const v = js.flatMap((j) => pins[j].filter((r) => pinNet[j].get(r.n) === k).map((r) => pinY.get(`${j}:${r.n}`))); return v.length ? Math.min(...v) : null; });
        if (ys[0] !== null && ys[1] !== null && ys[1] < ys[0]) turn[i] = schTurnFor(parts[i].kind, false, 'top');
        else if (tA === null && tB !== null) turn[i] = schTurnFor(parts[i].kind, false, 'top');
      }
      const wanted = here.map((i) => ({ i, y: want(i, turn[i]) }));
      wanted.sort((a, b) => (a.y === null) - (b.y === null) || (a.y ?? 0) - (b.y ?? 0) || a.i - b.i);
      let cursor = null;
      for (const { i, y } of wanted) {
        const f = footOf(i, turn[i]).foot;
        let at = y ?? (cursor === null ? Math.round(-f.y0) : Math.ceil(cursor - f.y0));
        if (cursor !== null) at = Math.max(at, Math.ceil(cursor - f.y0));
        Y[i] = at;
        cursor = at + f.y1 + SCH_GAP_Y;
        placed[i] = true;
        slotOf[i] = c * 2;
        notePins(i);
      }
    }
  }

  // --- 매달린 것: 주인 핀의 옆 칸에서 주인 핀보다 두 칸 아래(접지 쪽) 또는 위(전원 쪽)에 핀을 둔다. 선이 주인 핀에서 곧게 나와 꺾여 들어간다 ---
  const hangs = [];
  parts.forEach((p, i) => {
    if (role[i] !== 'shunt') return;
    const k = sigOf[i][0];
    const hosts = onNet[k].filter((j) => role[j] === 'main' && placed[j]);
    if (!hosts.length) { role[i] = 'loose'; return; }
    const host = hosts.find((j) => box[j]) ?? hosts.reduce((a, b) => (col[b] < col[a] ? b : a));
    const hp = footOf(host, turn[host]).s.pins.find((q) => pinNet[host].get(q.n) === k);
    const t = pins[i].findIndex((q) => pinNet[i].get(q.n) === k);
    const other = pins[i].find((q, j) => j !== t);
    const ok = other && pinNet[i].get(other.n);
    const down = !other || ok === undefined || schDown(nets[ok].power) || !power[ok];
    if (turn[i] === null) turn[i] = pins[i].length === 1 ? (down ? 180 : 0) : schTurnFor(p.kind, t === 0, down ? 'top' : 'bottom');
    const v = footOf(i, turn[i]);
    const sp = v.s.pins.find((q) => q.n === pins[i][t].n);
    Y[i] = Y[host] + hp.y - sp.y + (down ? 2 : -2);
    slotOf[i] = col[host] * 2 + (hp.d[0] < 0 ? -1 : 1);
    hangs.push({ i, host, down, at: Y[host] + hp.y, slot: slotOf[i], away: hp.d[0] < 0 ? -1 : 1, block: top(host) });
    placed[i] = true;
  });
  // 한 칸 안에서 겹치지 않게 작은 칸들로 나눈다. 아래로 늘어진 것은 낮은 핀의 것부터 주인 가까이에 둔다
  const lanes = new Map();
  const laneKey = (h) => `${h.block} ${h.slot}`;
  const sorted = [...hangs].sort((a, b) => (a.down === b.down ? 0 : a.down ? -1 : 1) || (a.down ? b.at - a.at : a.at - b.at) || a.i - b.i);
  const laneOf = new Map();
  for (const h of sorted) {
    const f = footOf(h.i, turn[h.i]).foot;
    // 주인 핀에서 오는 선의 높이까지 차지한다
    const span = [Math.min(Y[h.i] + f.y0, h.at) - 1, Math.max(Y[h.i] + f.y1, h.at) + 1];
    if (!lanes.has(laneKey(h))) lanes.set(laneKey(h), []);
    const list = lanes.get(laneKey(h));
    let lane = list.findIndex((spans) => spans.every((s) => span[1] <= s[0] || span[0] >= s[1]));
    if (lane < 0) { lane = list.length; list.push([]); }
    list[lane].push(span);
    laneOf.set(h.i, lane);
  }

  // --- 가로 자리: 칸(slot)마다 폭을 재고 왼쪽부터 놓는다. 칸 사이를 지나는 넷이 많으면 더 벌린다 ---
  let cursorY = 0;
  const packs = [];
  const footAt = (i) => schShift(footOf(i, turn[i]).foot, X[i], Y[i]);
  for (const list of blockList) {
    const members = [...list, ...hangs.filter((h) => h.block === top(list[0])).map((h) => h.i)];
    const slots = [...new Set(members.map((i) => slotOf[i]))].sort((a, b) => a - b);
    const widthOf = new Map();
    const laneW = new Map();
    for (const s of slots) {
      const inSlot = members.filter((i) => slotOf[i] === s);
      if (s % 2 === 0) { widthOf.set(s, Math.max(...inSlot.map((i) => { const f = footOf(i, turn[i]).foot; return f.x1 - f.x0; }))); continue; }
      const ws = [];
      for (const i of inSlot) { const f = footOf(i, turn[i]).foot; const l = laneOf.get(i); ws[l] = Math.max(ws[l] ?? 0, f.x1 - f.x0); }
      laneW.set(s, ws);
      widthOf.set(s, ws.reduce((a, b) => a + b, 0) + (ws.length - 1) * 2);
    }
    // 칸 사이를 지나는 넷의 수
    const inBlock = new Set(members);
    const spans = [];
    nets.forEach((net, k) => {
      if (power[k]) return;
      let lo = Infinity;
      let hi = -Infinity;
      for (const i of onNet[k]) if (inBlock.has(i)) { lo = Math.min(lo, slotOf[i]); hi = Math.max(hi, slotOf[i]); }
      if (lo < hi) spans.push([lo, hi]);
    });
    const crossing = (s) => spans.filter(([lo, hi]) => lo <= s && hi > s).length;
    let x = 0;
    for (const s of slots) {
      const w = widthOf.get(s);
      const inSlot = members.filter((i) => slotOf[i] === s);
      if (s % 2 === 0) for (const i of inSlot) { const f = footOf(i, turn[i]).foot; X[i] = Math.round(x + w / 2 - (f.x0 + f.x1) / 2); }
      else {
        const ws = laneW.get(s);
        const away = hangs.find((h) => h.i === inSlot[0]).away;
        const starts = [];
        let lx = 0;
        for (let l = 0; l < ws.length; l += 1) { starts[l] = lx; lx += ws[l] + 2; }
        for (const i of inSlot) {
          const l = laneOf.get(i);
          const f = footOf(i, turn[i]).foot;
          const x0 = away > 0 ? x + starts[l] : x + w - starts[l] - ws[l];
          X[i] = Math.round(x0 + ws[l] / 2 - (f.x0 + f.x1) / 2);
        }
      }
      x += w + SCH_GAP_X + Math.min(8, Math.floor(crossing(s) / 2));
    }
    let b = null;
    for (const i of members) b = schUnion(b, footAt(i));
    packs.push({ members, b });
  }
  // 떨어진 회로들은 만든 차례로 왼쪽에서 오른쪽으로 놓고, 폭이 넘치면 아랫줄로 간다. 폭은 그림이 대체로 가로로 긴 네모가 되게 정한다
  const area = packs.reduce((a, p) => a + (p.b.x1 - p.b.x0 + SCH_GAP_BLOCK) * (p.b.y1 - p.b.y0 + SCH_GAP_BLOCK), 0);
  const room = Math.max(80, Math.ceil(Math.sqrt(area) * 1.5), ...packs.map((p) => Math.ceil(p.b.x1 - p.b.x0)));
  let px = 0;
  let rowH = 0;
  for (const p of packs) {
    const w = Math.ceil(p.b.x1 - p.b.x0);
    const h = Math.ceil(p.b.y1 - p.b.y0);
    if (px > 0 && px + w > room) { px = 0; cursorY += rowH + SCH_GAP_BLOCK; rowH = 0; }
    const dx = px - Math.floor(p.b.x0);
    const dy = cursorY - Math.floor(p.b.y0);
    for (const i of p.members) { X[i] += dx; Y[i] += dy; }
    px += w + SCH_GAP_BLOCK;
    rowH = Math.max(rowH, h);
  }
  if (packs.length) cursorY += rowH + SCH_GAP_BLOCK;

  // --- 전원에만 붙은 것과 어디에도 붙지 않은 것: 아래에 한 줄로. 높은 전압의 핀이 위다 ---
  const loose = parts.map((p, i) => i).filter((i) => role[i] === 'loose');
  let lx = 0;
  let rowTop = cursorY;
  rowH = 0;
  for (const i of loose) {
    const p = parts[i];
    if (turn[i] === null) {
      if (pins[i].length === 2) {
        const volt = (q) => { const k = pinNet[i].get(q.n); return k === undefined || !power[k] ? null : schVolts(nets[k].power); };
        const [a, b] = pins[i].map(volt);
        turn[i] = schTurnFor(p.kind, !(a === null ? b !== null : b !== null && b > a), 'top');
      } else turn[i] = 0;
    }
    const f = footOf(i, turn[i]).foot;
    if (lx > 0 && lx + (f.x1 - f.x0) > room) { lx = 0; rowTop += rowH + SCH_GAP_Y; rowH = 0; }
    X[i] = Math.round(lx - f.x0);
    Y[i] = Math.round(rowTop - f.y0);
    lx += Math.ceil(f.x1 - f.x0) + SCH_GAP_X;
    rowH = Math.max(rowH, Math.ceil(f.y1 - f.y0));
    placed[i] = true;
  }

  // --- 자리를 받은 부품과 겹치는 것은 아래로 비킨다 ---
  if (fixed.some(Boolean)) {
    const settled = [];
    parts.forEach((p, i) => { if (fixed[i]) settled.push(footAt(i)); });
    parts.forEach((p, i) => {
      if (fixed[i]) return;
      for (let guard = 0; guard < 400; guard += 1) {
        const f = footAt(i);
        const hit = settled.find((b) => schHits(f, b, 1));
        if (!hit) break;
        Y[i] += Math.ceil(hit.y1 - f.y0 + 1);
      }
      settled.push(footAt(i));
    });
  }

  // --- 놓인 모습 ---
  const out = parts.map((p, i) => {
    const t = turn[i] ?? 0;
    const v = viewOf(i, X[i], Y[i], t);
    return { id: p.id, ref: p.ref, kind: p.kind, x: X[i], y: Y[i], turn: t, side: side[i], fixed: fixed[i], boxed: !!v.s.boxed, box: v.s.box, body: v.s.body, foot: v.foot, pins: v.s.pins.map((q) => ({ ...q, net: pinNet[i].has(q.n) ? pinNet[i].get(q.n) : -1 })), shape: v.s.shape, inner: v.s.texts, texts: v.texts, powers: v.powers };
  });
  const result = { parts: out, wires: [], dots: [], labels: [], labeled: [], work: 0, bounds: null };
  let bounds = null;
  for (const p of out) bounds = schUnion(bounds, p.foot);
  result.bounds = bounds ?? { x0: 0, y0: 0, x1: 20, y1: 10 };
  if (o.route === false) return result;
  schRoute(result, nets, power, o);
  return result;
}

/**
 * 넷을 잇는다. 격자 위의 최단 경로 찾기로 기호를 피해 직각으로 긋고, 꺾기와 다른 넷과의 엇갈림에 값을 더 준다.
 * 핀이 셋 이상이면 이미 이은 것에서 가장 가까운 핀부터 차례로 이어 나무 모양을 만든다. 잇지 못하거나 너무 길거나 핀이 많은 넷은 핀마다 이름표를 붙인다.
 */
function schRoute(L, nets, power, o) {
  const budget = o.budget ?? SCH_BUDGET;
  const ends = nets.map(() => []);
  L.parts.forEach((p, i) => { for (const q of p.pins) if (q.net >= 0 && !power[q.net]) ends[q.net].push({ i, n: q.n, x: q.x, y: q.y, d: q.d }); });
  const labelOf = (k) => {
    for (const e of ends[k]) {
      const g = schNetLabel(e.x, e.y, e.d, nets[k].name);
      L.labels.push({ net: k, part: e.i, pin: e.n, x: e.x, y: e.y, d: e.d, ...g });
    }
    L.labeled.push(k);
  };
  const span = (k) => { const b = schBoxOf(ends[k].map((e) => [e.x, e.y])); return b.x1 - b.x0 + b.y1 - b.y0; };
  const todo = [];
  nets.forEach((net, k) => {
    if (power[k] || !ends[k].length) return;
    if (ends[k].length === 1 || ends[k].length > SCH_MANY_PINS || span(k) > SCH_FAR) labelOf(k);
    else todo.push(k);
  });
  todo.sort((a, b) => ends[a].length - ends[b].length || span(a) - span(b) || a - b);

  // 격자
  let b = L.bounds;
  for (const l of L.labels) b = schUnion(b, l.box);
  const gx = Math.floor(b.x0) - 4;
  const gy = Math.floor(b.y0) - 4;
  const W = Math.ceil(b.x1) - gx + 5;
  const H = Math.ceil(b.y1) - gy + 5;
  const N = W * H;
  // 칸마다의 표. 넷 번호(1부터)는 500 을 넘지 않으므로 16비트로 담는다(300 부품의 그림도 수 MB 다)
  const block = new Uint8Array(N);
  const pinOf = new Int16Array(N);
  const hNet = new Int16Array(N);
  const vNet = new Int16Array(N);
  const node = new Int16Array(N);
  const cell = (x, y) => (y - gy) * W + (x - gx);
  const fill = (bx, pad) => {
    const x0 = Math.max(gx, Math.ceil(bx.x0 - pad));
    const x1 = Math.min(gx + W - 1, Math.floor(bx.x1 + pad));
    const y0 = Math.max(gy, Math.ceil(bx.y0 - pad));
    const y1 = Math.min(gy + H - 1, Math.floor(bx.y1 + pad));
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) block[cell(x, y)] = 1;
  };
  for (const p of L.parts) {
    fill(p.box, 0);
    for (const t of p.texts) fill(t.box, 0.2);
    for (const g of p.powers) fill(g.box, 0.1);
  }
  for (const l of L.labels) fill(l.box, 0.1);
  // 핀 끝: 그 넷만 지나갈 수 있다. 전원 핀과 넷이 없는 핀은 아무도 지나가지 않는다
  for (const p of L.parts) for (const q of p.pins) { const c = cell(q.x, q.y); pinOf[c] = q.net >= 0 && !power[q.net] && !L.labeled.includes(q.net) ? q.net + 1 : -1; block[c] = 0; }

  // 길 찾기의 표는 찾는 창(window) 크기만큼만 둔다(상태 = 창 안의 칸 * 4 + 방향). 찾을 때마다 비우지 않고 차례 번호로 가린다
  let cap = 0;
  let gCost = new Int32Array(0);
  let seen = new Int32Array(0);
  let from = new Int32Array(0);
  const tree = new Int16Array(N);
  const DX = [1, 0, -1, 0];
  const DY = [0, 1, 0, -1];
  const STEP = [1, W, -1, -W];
  let search = 0;
  let work = 0;
  const heapS = [];
  const heapF = [];
  const push = (s, f) => {
    let i = heapS.length;
    heapS.push(s); heapF.push(f);
    while (i > 0) { const p = (i - 1) >> 1; if (heapF[p] <= f) break; heapS[i] = heapS[p]; heapF[i] = heapF[p]; i = p; }
    heapS[i] = s; heapF[i] = f;
  };
  const pop = () => {
    const s = heapS[0];
    const ls = heapS.pop(); const lf = heapF.pop();
    const len = heapS.length;
    if (len) {
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= len) break;
        const r = l + 1;
        const m = r < len && heapF[r] < heapF[l] ? r : l;
        if (heapF[m] >= lf) break;
        heapS[i] = heapS[m]; heapF[i] = heapF[m]; i = m;
      }
      heapS[i] = ls; heapF[i] = lf;
    }
    return s;
  };
  const dirOf = (d) => (d[0] > 0 ? 0 : d[1] > 0 ? 1 : d[0] < 0 ? 2 : 3);

  const edges = nets.map(() => []);
  const marks = nets.map(() => []);
  for (const k of todo) {
    if (work > budget) { labelOf(k); continue; }
    const me = k + 1;
    const stamp = k + 1;
    const pts = ends[k];
    const done = new Array(pts.length).fill(false);
    let first = 0;
    pts.forEach((e, j) => { if (e.x < pts[first].x || (e.x === pts[first].x && e.y < pts[first].y)) first = j; });
    done[first] = true;
    tree[cell(pts[first].x, pts[first].y)] = stamp;
    let tb = { x0: pts[first].x, y0: pts[first].y, x1: pts[first].x, y1: pts[first].y };
    let ok = true;
    for (let left = pts.length - 1; left > 0 && ok; left -= 1) {
      // 이은 핀에서 가장 가까운 핀
      let next = -1;
      let best = Infinity;
      pts.forEach((e, j) => {
        if (done[j]) return;
        for (let m = 0; m < pts.length; m += 1) if (done[m]) { const dd = Math.abs(e.x - pts[m].x) + Math.abs(e.y - pts[m].y); if (dd < best) { best = dd; next = j; } }
      });
      const src = pts[next];
      const wx0 = Math.max(gx, Math.min(tb.x0, src.x) - 10) - gx;
      const wx1 = Math.min(gx + W - 1, Math.max(tb.x1, src.x) + 10) - gx;
      const wy0 = Math.max(gy, Math.min(tb.y0, src.y) - 10) - gy;
      const wy1 = Math.min(gy + H - 1, Math.max(tb.y1, src.y) + 10) - gy;
      const ww = wx1 - wx0 + 1;
      const need = ww * (wy1 - wy0 + 1) * 4;
      if (need > cap) { cap = need; gCost = new Int32Array(cap); seen = new Int32Array(cap); from = new Int32Array(cap); }
      const LSTEP = [1, ww, -1, -ww];
      const global = (lc) => { const lx = lc % ww; return ((lc - lx) / ww + wy0) * W + lx + wx0; };
      search += 1;
      heapS.length = 0; heapF.length = 0;
      const s0 = cell(src.x, src.y);
      const d0 = dirOf(src.d);
      const st0 = ((src.y - gy - wy0) * ww + (src.x - gx - wx0)) * 4 + d0;
      seen[st0] = search; gCost[st0] = 0; from[st0] = -1;
      // 남은 거리의 어림: 이은 것을 둘러싼 네모까지의 거리(격자의 x, y 는 gx, gy 를 뺀 값이다)
      const hOf = (x, y) => Math.max(0, tb.x0 - gx - x, x + gx - tb.x1) + Math.max(0, tb.y0 - gy - y, y + gy - tb.y1);
      push(st0, hOf(src.x - gx, src.y - gy));
      let found = -1;
      let foundDir = 0;
      let spent = 0;
      while (heapS.length && spent < SCH_SEARCH) {
        const st = pop();
        const lc = st >> 2;
        const d = st & 3;
        const g = gCost[st];
        spent += 1;
        const lx = lc % ww;
        const cx = lx + wx0;
        const cy = (lc - lx) / ww + wy0;
        const c = cy * W + cx;
        const other = (hNet[c] && hNet[c] !== me) || (vNet[c] && vNet[c] !== me);
        for (let nd = 0; nd < 4; nd += 1) {
          if (nd === ((d + 2) & 3)) continue;
          if (st === st0 && nd !== d0) continue;
          if (nd !== d && (other || c === s0)) continue;
          const nx = cx + DX[nd];
          const ny = cy + DY[nd];
          if (nx < wx0 || nx > wx1 || ny < wy0 || ny > wy1) continue;
          const c2 = c + STEP[nd];
          if (tree[c2] === stamp) {
            // 이은 것에 닿았다. 남의 선이 지나는 곳에서는 만나지 않는다
            if ((hNet[c2] && hNet[c2] !== me) || (vNet[c2] && vNet[c2] !== me)) continue;
            if (pinOf[c2] === me && c2 !== s0) {
              const pe = pts.find((e) => cell(e.x, e.y) === c2);
              if (pe && dirOf(pe.d) !== ((nd + 2) & 3)) continue;
            }
            found = st;
            foundDir = nd;
            break;
          }
          if (block[c2] || pinOf[c2]) continue;
          if (node[c2] && node[c2] !== me) continue;
          const horiz = nd === 0 || nd === 2;
          if (horiz ? hNet[c2] && hNet[c2] !== me : vNet[c2] && vNet[c2] !== me) continue;
          const cross = horiz ? vNet[c2] && vNet[c2] !== me : hNet[c2] && hNet[c2] !== me;
          const ng = g + SCH_STEP + (nd !== d ? SCH_BEND : 0) + (cross ? SCH_CROSS : 0);
          const ns = (lc + LSTEP[nd]) * 4 + nd;
          if (seen[ns] === search && gCost[ns] <= ng) continue;
          seen[ns] = search; gCost[ns] = ng; from[ns] = st;
          push(ns, ng + SCH_PULL * hOf(nx, ny));
        }
        if (found >= 0) break;
      }
      work += spent;
      if (found < 0) { ok = false; break; }
      // 길을 거꾸로 따라가며 선을 적는다
      const path = [global(found >> 2) + STEP[foundDir]];
      for (let st = found; st >= 0; st = from[st]) path.push(global(st >> 2));
      for (let j = 0; j + 1 < path.length; j += 1) {
        const [a, c] = [path[j], path[j + 1]];
        const lo = Math.min(a, c);
        const horiz = Math.abs(a - c) === 1;
        edges[k].push(lo * 2 + (horiz ? 0 : 1));
        for (const z of [a, c]) {
          if (horiz) { if (!hNet[z]) { hNet[z] = me; marks[k].push(z * 3); } } else if (!vNet[z]) { vNet[z] = me; marks[k].push(z * 3 + 1); }
        }
      }
      for (let j = 0; j < path.length; j += 1) {
        const z = path[j];
        const corner = j === 0 || j === path.length - 1 || path[j + 1] - z !== z - path[j - 1];
        if (corner && !node[z]) { node[z] = me; marks[k].push(z * 3 + 2); }
        if (tree[z] !== stamp) {
          tree[z] = stamp;
          const x = (z % W) + gx;
          const y = (z - (z % W)) / W + gy;
          tb = { x0: Math.min(tb.x0, x), y0: Math.min(tb.y0, y), x1: Math.max(tb.x1, x), y1: Math.max(tb.y1, y) };
        }
      }
      done[next] = true;
    }
    if (!ok) {
      for (const m of marks[k]) { const z = (m - (m % 3)) / 3; const arr = [hNet, vNet, node][m % 3]; if (arr[z] === me) arr[z] = 0; }
      for (let z = 0; z < N; z += 1) if (tree[z] === stamp) tree[z] = 0;
      edges[k] = [];
      labelOf(k);
    }
  }
  L.work = work;

  // 선분과 갈라지는 점. 연결은 늘 선분의 끝에서만 일어나게 나눈다
  nets.forEach((net, k) => {
    if (!edges[k].length) return;
    const nb = new Map();
    const add = (a, bit) => nb.set(a, (nb.get(a) ?? 0) | bit);
    for (const e of new Set(edges[k])) {
      const a = e >> 1;
      if ((e & 1) === 0) { add(a, 1); add(a + 1, 4); } else { add(a, 2); add(a + W, 8); }
    }
    const pinCells = new Set(ends[k].map((e) => cell(e.x, e.y)));
    const deg = (z) => { const m = nb.get(z) ?? 0; return ((m & 1) ? 1 : 0) + ((m & 2) ? 1 : 0) + ((m & 4) ? 1 : 0) + ((m & 8) ? 1 : 0) + (pinCells.has(z) ? 1 : 0); };
    const stop = (z) => { const m = nb.get(z) ?? 0; return deg(z) !== 2 || pinCells.has(z) || !(m === 5 || m === 10); };
    const xy = (z) => [(z % W) + gx, (z - (z % W)) / W + gy];
    const used = new Set();
    const BITS = [[1, 1, 4], [2, W, 8], [4, -1, 1], [8, -W, 2]];
    for (const [z, m] of [...nb.entries()].sort((p, q) => p[0] - q[0])) {
      if (!stop(z)) continue;
      if (deg(z) >= 3) L.dots.push({ net: k, x: xy(z)[0], y: xy(z)[1] });
      for (const [bit, st] of BITS) {
        if (!(m & bit)) continue;
        const key = Math.min(z, z + st) * 2 + (Math.abs(st) === 1 ? 0 : 1);
        if (used.has(key)) continue;
        let w = z;
        for (;;) {
          used.add(Math.min(w, w + st) * 2 + (Math.abs(st) === 1 ? 0 : 1));
          w += st;
          if (stop(w)) break;
        }
        L.wires.push({ net: k, a: xy(z), b: xy(w) });
      }
    }
  });
  let bb = L.bounds;
  for (const l of L.labels) bb = schUnion(bb, l.box);
  L.bounds = bb;
}
// layout:end

export { SCH_BUDGET, SCH_FAR, SCH_MANY_PINS, schLayout, schPartTexts };
