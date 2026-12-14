// 캐릭터 하나의 뼈대와 클립 하나를 BVH 글로 쓴다(docs/ko/history/draft_plugin_3d.md 9절 3번). 화면에서만 돈다. 메시는 들어가지 않는다.
// 순수 함수이고 값은 모두 draw.js 의 TD 가 계산한 것이다. 센티미터, 초당 30장이며 축은 바꾸지 않는다(y 위, 앞 +z).
import { TD } from './draw.js';
import { FPS } from './rig.js';

const num = (v) => String(TD.rnd(v, 4));
const line = (list) => list.map(num).join(' ');

/** 뼈 이름에서 BVH 에 쓸 이름으로. 빈칸과 중괄호 같은 글자는 파일의 짜임을 깨므로 _ 로 바꾸고, 같은 이름이 되면 번호를 붙인다. */
const namesOf = (tree) => {
  const used = new Set();
  return tree.map(({ key }) => {
    const base = key.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_') || 'joint';
    let name = base;
    for (let n = 2; used.has(name); n += 1) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
};

/**
 * 끝 관절마다 그 뼈의 끝까지의 거리(m, 크기를 곱하기 전). 그 관절을 가장 많이 따르는 점들의 가운데로 가는 방향에서 가장 먼 곳이다(머리는 정수리, 손은 손끝).
 * 따르는 점이 없으면 부모에서 온 방향으로 반만큼 더 간 곳이다.
 */
const tipsOf = (ix, id, tree) => {
  const parents = new Set(tree.map((j) => j.parent));
  const points = new Map(tree.flatMap((_, i) => (parents.has(i) ? [] : [[i, []]])));
  for (const p of TD.bodyParts(ix, id, 0)) {
    for (let n = 0; n < p.pos.length / 3; n += 1) {
      // a 의 무게가 늘 절반 이상이다
      const list = points.get(p.a ? p.a[n] : p.joints[0]);
      if (list) list.push(p.pos.slice(n * 3, n * 3 + 3));
    }
  }
  return new Map([...points].map(([i, list]) => {
    const { at, offset } = tree[i];
    const from = list.map((p) => TD.sub(p, at));
    const way = TD.unit(from.reduce((s, p) => TD.add(s, p), [0, 0, 0]));
    const far = from.reduce((m, p) => Math.max(m, TD.dot(p, way)), 0);
    if (far > 1e-3) return [i, TD.mulS(way, far)];
    return [i, TD.len(offset) > 1e-3 ? TD.mulS(offset, 0.5) : [0, 0.1, 0]];
  }));
};

/**
 * 사원수를 [z, x, y] 각도로. 채널의 차례(Zrotation Xrotation Yrotation)와 같다: 돌림 = Rz * Rx * Ry.
 * 같은 돌림을 적는 여러 값 가운데 앞 장면의 값에 가장 가까운 것을 고른다. 179도 다음이 -179도가 되면 사이를 잇는 도구에서 한 바퀴를 돈다.
 */
const anglesNear = (q, last) => {
  const [z, x, y] = TD.qEuler(q, [2, 0, 1]);
  const best = [[z, x, y], [z + 180, 180 - x, y + 180]].map((list) => {
    const v = list.map((a, i) => a + 360 * Math.round((last[i] - a) / 360));
    return { v, far: v.reduce((s, a, i) => s + Math.abs(a - last[i]), 0) };
  });
  return best[1].far < best[0].far - 1e-6 ? best[1].v : best[0].v;
};

/**
 * 캐릭터 하나의 클립 하나를 BVH 로. 캐릭터가 장면에서 서 있는 곳, 방향, 크기까지 뿌리에 담으므로 관절의 위치가 장면(그리고 같은 장면의 GLB)과 같다.
 * 뿌리의 OFFSET 은 0 이고 위치 채널이 실제 위치다. 뿌리의 위치를 OFFSET 에 더해 읽는 도구와 그대로 읽는 도구가 있는데, 0 이면 둘이 같아진다.
 * notes 는 사람에게 알리는 글이다. 없는 id, 관절이 없는 캐릭터, 그 캐릭터가 움직이지 않는 클립이면 던진다.
 */
export function toBvh(ix, { character, clip }) {
  const c = ix.characters.get(character);
  const k = ix.clips.get(clip);
  if (!c) throw new Error(`There is no character ${character} in the scene`);
  if (!k) throw new Error(`There is no clip ${clip} in the scene`);
  const tree = TD.jointTree(ix, character);
  if (!tree.length) throw new Error(`"${c.name}" has no joints, so it cannot be a BVH file. Use GLB for it`);
  const others = new Set();
  let moves = false;
  for (const { target: t } of k.tracks) if (t.character === character) moves = true; else if (ix.characters.has(t.character)) others.add(ix.characters.get(t.character).name);
  const named = [...others].map((n) => `"${n}"`).join(', ');
  if (!moves) throw new Error(`The clip "${k.name}" does not move "${c.name}". ${named ? `It moves ${named}` : 'It moves no character'}`);

  const notes = [];
  if (named) notes.push(`The clip also moves ${named}. A BVH file holds one character, so make another file for each.`);
  const names = namesOf(tree);
  const changed = tree.flatMap((j, i) => (j.key === names[i] ? [] : [`${j.key} is ${names[i]}`]));
  if (changed.length) notes.push(`Some joint names are changed for the file: ${changed.join(', ')}.`);

  // 관절의 차례: 글로 적는 차례(부모 다음에 그 아래를 모두)이고 움직임의 값도 같은 차례다
  const size = c.scale * 100;
  const tips = tipsOf(ix, character, tree);
  const kids = tree.map(() => []);
  tree.forEach((j, i) => { if (j.parent >= 0) kids[j.parent].push(i); });
  const order = [];
  const out = ['HIERARCHY'];
  const write = (i, depth) => {
    const pad = '  '.repeat(depth);
    const root = tree[i].parent < 0;
    order.push(i);
    out.push(`${pad}${root ? 'ROOT' : 'JOINT'} ${names[i]}`, `${pad}{`, `${pad}  OFFSET ${line(root ? [0, 0, 0] : TD.mulS(tree[i].offset, size))}`);
    out.push(`${pad}  CHANNELS ${root ? '6 Xposition Yposition Zposition' : '3'} Zrotation Xrotation Yrotation`);
    for (const n of kids[i]) write(n, depth + 1);
    if (!kids[i].length) out.push(`${pad}  End Site`, `${pad}  {`, `${pad}    OFFSET ${line(TD.mulS(tips.get(i), size))}`, `${pad}  }`);
    out.push(`${pad}}`);
  };
  write(0, 0);

  // 클립의 끝이 30분의 1초에 딱 맞지 않으면 그다음 장에 끝의 자세를 적는다
  const frames = Math.ceil(k.length * FPS - 1e-6) + 1;
  out.push('MOTION', `Frames: ${frames}`, `Frame Time: ${(1 / FPS).toFixed(8)}`);
  const turn = TD.qFrom(c.rotation);
  const base = TD.mFrom(c.position, turn, [c.scale, c.scale, c.scale]);
  const last = tree.map(() => [0, 0, 0]);
  for (let f = 0; f < frames; f += 1) {
    const { rotations, root } = TD.jointsAt(ix, { clip, t: Math.min(k.length, f / FPS) }, character);
    const row = [line(TD.mulS(TD.mPoint(base, root), 100))];
    for (const i of order) { last[i] = anglesNear(i === 0 ? TD.qMul(turn, rotations[0]) : rotations[i], last[i]); row.push(line(last[i])); }
    out.push(row.join(' '));
  }
  return { text: `${out.join('\n')}\n`, notes };
}
