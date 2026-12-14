// 고르기(docs/ko/history/draft_plugin_3d.md 7.3절)와 보낼 내용(7.6절). DOM 과 Three.js 를 쓰지 않는다. 점의 위치와 관절은 draw.js 가 낸 값이다.
// 고른 것 하나(item)는 { character, joint, part } 나 { prop, part } 다. part 는 코드로 만든 모양에서 누른 부분의 이름이고, 없으면 null 이다.
import { TD } from '../src/draw.js';

/** 카메라 앞 이 거리(m)보다 가까운 것은 그리지 않으므로 누르지도 않는다(draw.js 의 NEAR). */
const NEAR = 0.05;
/** 보내는 목록의 한도(src/pick.ts, 코어의 record 수). */
export const MAX_PICKS = 200;

export const keyOf = (item) => (item.prop !== undefined ? item.prop : `${item.character}/${item.joint}`);
export const samePick = (a, b) => Boolean(a && b) && keyOf(a) === keyOf(b);

// --- 누른 점에 있는 것 ---

/** 옮긴 점들을 물체마다 둔다. 그 물체의 행렬이 그대로이면 다시 계산하지 않는다. */
export const newPlaces = () => new Map();
function placesOf(ix, world, id, places) {
  const w = world.characters.get(id);
  const m = w ?? world.props.get(id);
  const parts = TD.bodyParts(ix, id);
  const had = places.get(id);
  if (had && had.m === m && had.parts === parts) return had.list;
  const list = parts.map((part) => {
    const pos = TD.placePoints(part, w ? w.S : null, w ? w.base : m);
    return { part, pos, box: pos.length ? TD.pointsBox(pos) : null };
  });
  places.set(id, { m, parts, list });
  return list;
}

/** 광선이 상자를 지나는지. */
function meets(box, o, d) {
  let a = 0;
  let b = Infinity;
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs(d[i]) < 1e-12) { if (o[i] < box[i] || o[i] > box[i + 3]) return false; continue; }
    const x = (box[i] - o[i]) / d[i];
    const y = (box[i + 3] - o[i]) / d[i];
    a = Math.max(a, Math.min(x, y));
    b = Math.min(b, Math.max(x, y));
  }
  return a <= b;
}

/** 광선이 지나는 삼각형 가운데 가장 가까운 것 { t, n }. 양쪽 면을 다 본다. 없으면 null. */
function nearest(pos, idx, o, d) {
  let best = Infinity;
  let at = -1;
  for (let n = 0; n < idx.length; n += 3) {
    const i = idx[n] * 3; const j = idx[n + 1] * 3; const k = idx[n + 2] * 3;
    const ax = pos[i]; const ay = pos[i + 1]; const az = pos[i + 2];
    const ux = pos[j] - ax; const uy = pos[j + 1] - ay; const uz = pos[j + 2] - az;
    const vx = pos[k] - ax; const vy = pos[k + 1] - ay; const vz = pos[k + 2] - az;
    const px = d[1] * vz - d[2] * vy; const py = d[2] * vx - d[0] * vz; const pz = d[0] * vy - d[1] * vx;
    const det = ux * px + uy * py + uz * pz;
    if (det > -1e-14 && det < 1e-14) continue;
    const sx = o[0] - ax; const sy = o[1] - ay; const sz = o[2] - az;
    const u = (sx * px + sy * py + sz * pz) / det;
    if (u < 0 || u > 1) continue;
    const qx = sy * uz - sz * uy; const qy = sz * ux - sx * uz; const qz = sx * uy - sy * ux;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (v < 0 || u + v > 1) continue;
    const t = (vx * qx + vy * qy + vz * qz) / det;
    if (t > NEAR && t < best) { best = t; at = n / 3; }
  }
  return at < 0 ? null : { t: best, n: at };
}

/** 코드로 만든 모양의 부분이면 그 이름. 사람 모양과 기본 도형에는 부분의 이름이 따로 없다. */
const partOf = (ix, id, part) => (TD.modelOf(ix, id) ? part.name : null);

/**
 * 광선이 지나는 것들을 가까운 차례로 [{ item, at(실제 공간의 점), t }]. 관절이나 소품 하나는 한 번만 나온다(가장 가까운 면).
 * 첫째가 그냥 눌렀을 때 골라질 것이고, 나머지는 Alt 로 누를 때 쓴다.
 */
export function hitsAt(ix, world, places, ray) {
  const found = new Map();
  for (const id of [...ix.characters.keys(), ...ix.props.keys()]) {
    if (world.hidden.has(id)) continue;
    const isProp = ix.props.has(id);
    for (const { part, pos, box } of placesOf(ix, world, id, places)) {
      if (!box || !meets(box, ray.o, ray.d)) continue;
      // 부분 하나가 여러 관절을 따르면(팔 하나의 어깨, 팔꿈치) 관절마다 가장 가까운 것을 따로 본다
      const groups = isProp || !part.a ? [part.idx] : jointGroups(part);
      groups.forEach((idx, g) => {
        if (!idx || !idx.length) return;
        const h = nearest(pos, idx, ray.o, ray.d);
        if (!h) return;
        const item = isProp ? { prop: id, part: partOf(ix, id, part) } : { character: id, joint: TD.jointTree(ix, id)[part.a ? g : part.joints[0] ?? 0].key, part: partOf(ix, id, part) };
        const k = keyOf(item);
        const had = found.get(k);
        if (!had || h.t < had.t) found.set(k, { item, t: h.t, at: TD.add(ray.o, TD.mulS(ray.d, h.t)) });
      });
    }
  }
  return [...found.values()].sort((a, b) => a.t - b.t);
}

const grouped = new WeakMap();
/** 부분의 삼각형을 그것을 움직이는 관절마다 나눈 것. 관절 번호 -> 점 번호 목록. */
export function jointGroups(part) {
  let g = grouped.get(part);
  if (!g) {
    g = [];
    for (let n = 0; n < part.idx.length / 3; n += 1) {
      const j = TD.jointOfTriangle(part, n);
      (g[j] ??= []).push(part.idx[n * 3], part.idx[n * 3 + 1], part.idx[n * 3 + 2]);
    }
    grouped.set(part, g);
  }
  return g;
}

/**
 * Alt 로 누를 때: 같은 점에서 지금 고른 것 바로 뒤의 것. 더 뒤가 없으면 맨 앞으로 돌아온다. 지금 고른 것이 그 점에 없으면 맨 앞의 것 뒤다.
 */
export function behind(hits, current) {
  if (!hits.length) return null;
  const i = current ? hits.findIndex((h) => samePick(h.item, current)) : -1;
  return hits[(Math.max(i, 0) + 1) % hits.length];
}

// --- 고르는 규칙 ---

/** 고른 것: items(고른 차례), base(Shift 의 기준), span(마지막 Shift 가 더한 것의 열쇠). */
export const emptyPick = () => ({ items: [], base: null, span: [] });

/** 두 관절이 뼈를 따라 이어지면 a 부터 b 까지의 관절 이름. 다른 갈래면 null. */
export function bonePath(ix, character, a, b) {
  const tree = TD.jointTree(ix, character);
  const at = TD.jointIndex(ix, character);
  const up = (from, to) => { const out = []; for (let i = at.get(from) ?? -1; i >= 0; i = tree[i].parent) { out.push(tree[i].key); if (tree[i].key === to) return out; } return null; };
  return up(b, a)?.reverse() ?? up(a, b);
}

/** Shift 의 기준부터 누른 것까지. 이을 수 없으면 null. 소품은 목록의 차례(order)다. */
function between(ix, base, item, order) {
  if (base.character !== undefined && base.character === item.character) return bonePath(ix, item.character, base.joint, item.joint)?.map((joint) => ({ character: item.character, joint, part: joint === item.joint ? item.part : null })) ?? null;
  if (base.prop === undefined || item.prop === undefined) return null;
  const [a, b] = [order.indexOf(base.prop), order.indexOf(item.prop)];
  if (a < 0 || b < 0) return null;
  const list = order.slice(Math.min(a, b), Math.max(a, b) + 1);
  return (a <= b ? list : list.reverse()).map((prop) => ({ prop, part: prop === item.prop ? item.part : null }));
}

/**
 * 하나를 누른 뒤의 고른 것. how 는 'one'(그냥), 'toggle'(Ctrl, Cmd), 'span'(Shift) 이다. 파일 목록에서 고르는 것과 같은 규칙이다(novel.md 25절).
 */
export function pickOne(ix, pick, item, how, order) {
  if (how === 'one' || (how === 'span' && !pick.base)) return { items: [item], base: item, span: [] };
  const has = pick.items.some((x) => samePick(x, item));
  if (how === 'toggle') {
    if (has) return { items: pick.items.filter((x) => !samePick(x, item)), base: samePick(pick.base, item) ? null : pick.base, span: [] };
    return { items: [...pick.items, item].slice(-MAX_PICKS), base: item, span: [] };
  }
  // 같은 기준에서 다시 Shift 를 누르면 앞의 사이를 새 사이로 바꾼다. Ctrl 로 고른 것은 남는다
  const kept = pick.items.filter((x) => !pick.span.includes(keyOf(x)));
  const list = between(ix, pick.base, item, order) ?? [item];
  const keys = list.map(keyOf);
  const before = new Set(kept.map(keyOf));
  return { items: [...kept.filter((x) => !keys.includes(keyOf(x))), ...list.map((x) => (samePick(x, pick.base) ? pick.base : x))].slice(-MAX_PICKS), base: pick.base, span: keys.filter((k) => !before.has(k)) };
}

/** 다시 읽은 뒤에도 있는 것만 남긴다. 사라진 것의 수를 함께 준다. */
export function keepPick(ix, pick) {
  const there = (x) => (x.prop !== undefined ? ix.props.has(x.prop) : ix.characters.has(x.character) && TD.jointIndex(ix, x.character).has(x.joint));
  const parts = (x) => { if (!x.part) return x; const m = TD.modelOf(ix, x.prop ?? x.character); return m?.parts.some((p) => p.name === x.part) ? x : { ...x, part: null }; };
  const items = pick.items.filter(there).map(parts);
  return { pick: { items, base: pick.base && there(pick.base) ? pick.base : null, span: pick.span }, gone: pick.items.length - items.length };
}

// --- 이름 ---

/** leftLowerArm 을 left lower arm 으로. 이미 띄어 쓴 이름은 그대로 둔다. */
export const words = (key) => String(key).replace(/[_.]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim();
const nameOf = (ix, id) => (ix.characters.get(id) ?? ix.props.get(id))?.name || id;
/** 부분의 이름. 관절 여럿을 따르는 부분(어깨부터 손까지의 팔)이면 누른 곳의 관절도 적는다. 어느 쪽을 골랐는지 이름만으로 안다. */
function partName(ix, item) {
  const joints = TD.modelOf(ix, item.prop ?? item.character)?.parts.find((p) => p.name === item.part)?.joints ?? [];
  return joints.length > 1 && item.joint ? `${words(item.part)} at the ${words(item.joint)}` : words(item.part);
}
/** 고른 것 하나의 짧은 이름(이름표에 쓴다)과 긴 이름. */
export const shortName = (ix, item) => (item.part ? partName(ix, item) : item.prop !== undefined ? nameOf(ix, item.prop) : words(item.joint));
export const fullName = (ix, item) => {
  const owner = nameOf(ix, item.prop ?? item.character);
  return item.prop !== undefined && !item.part ? owner : `${owner}, ${shortName(ix, item)}`;
};
/** 시간 막대에는 부분이 아니라 움직이는 관절의 이름을 쓴다. */
export const motionName = (ix, item) => (item.prop !== undefined ? nameOf(ix, item.prop) : `${nameOf(ix, item.character)}, ${words(item.joint)}`);

/** 고른 것 여럿을 한 줄로. 셋까지 이름을 적는다. */
export function pickText(ix, items) {
  const names = items.slice(0, 3).map((x) => fullName(ix, x));
  return items.length > 3 ? `${names.join('; ')} and ${items.length - 3} more` : names.join('; ');
}

// --- 보낼 내용 ---

const time = (t) => TD.rnd(t, 4);

/**
 * setPick 과 shareSelection 의 payload(7.6절의 모양, src/pick.ts 가 읽는다)와 records. what 은
 * { pick, watch, now, playing, range, keys, view, point } 다. watch 는 지금 보는 컷, 클립, 자세이고 없으면 null 이다. keys 는 time.js 의 keysToSend 가 만든 것이고,
 * view 는 { camera(look.js 의 seenCamera), cutFov } 다. cutFov 는 사람이 손으로 돌린 시점일 때만 있고, 그 시점을 컷의 카메라로 넣을 때의 시야각이다.
 */
export function payloadOf(what) {
  const { pick, watch, now, playing, range, keys, view, point } = what;
  const joints = pick.items.filter((x) => x.character !== undefined).slice(0, MAX_PICKS);
  const props = pick.items.filter((x) => x.prop !== undefined).slice(0, MAX_PICKS);
  const payload = {
    joints: joints.map(({ character, joint }) => ({ character, joint })),
    props: [...new Set(props.map((x) => x.prop))],
    parts: [...joints, ...props].filter((x) => x.part).map((x) => ({ record: x.prop ?? x.character, part: x.part })),
    shot: watch?.shot ?? null, clip: watch?.clip ?? null, pose: watch?.pose ?? null,
    at: time(now), playing,
    range: range ? range.map(time) : null,
    keys,
    view,
    point: point ? { ...point, at: TD.rnd3(point.at, 3) } : null,
  };
  const records = [...new Set([...joints.map((x) => x.character), ...payload.props, ...[payload.shot, payload.clip, payload.pose].filter(Boolean)])].slice(0, MAX_PICKS);
  return { payload, records };
}

// --- 고른 것의 점과 관절 표시 ---

/** 고른 것 하나를 이루는 점들(실제 공간). 시점을 맞출 때(F) 쓴다. 묶음은 그 아래 소품의 점이다. */
export function pointsOf(ix, world, places, item) {
  if (item.prop !== undefined) return [item.prop, ...[...ix.props.values()].filter((p) => p.parent === item.prop).map((p) => p.id)].flatMap((id) => (id === item.prop ? TD.hullPoints(ix, world, id) : pointsOf(ix, world, places, { prop: id })));
  const j = TD.jointIndex(ix, item.character).get(item.joint);
  const out = [TD.jointPos(ix, world, item.character, item.joint)];
  for (const { part, pos } of placesOf(ix, world, item.character, places)) {
    const idx = part.a ? jointGroups(part)[j] : part.joints[0] === j ? part.idx : null;
    if (idx) for (const v of new Set(idx)) out.push([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]);
  }
  return out.filter(Boolean);
}

/** 관절 표시를 켰을 때 누른 점에서 가장 가까운 관절. near 픽셀 안에 없으면 null. place(p)는 실제 공간의 점을 화면의 [x, y, 거리] 로 바꾼다. */
export function jointNear(ix, world, place, px, py, near = 7) {
  let best = null;
  let most = near;
  for (const c of ix.characters.values()) {
    if (world.hidden.has(c.id)) continue;
    for (const j of TD.jointTree(ix, c.id)) {
      const at = TD.jointPos(ix, world, c.id, j.key);
      const v = place(at);
      if (!v) continue;
      const d = Math.hypot(v[0] - px, v[1] - py);
      if (d <= most) { most = d; best = { item: { character: c.id, joint: j.key, part: null }, at }; }
    }
  }
  return best;
}
