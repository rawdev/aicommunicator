// 컷의 작은 그림에 무엇이 들어가는지. 그림을 바꾸는 값만 모아 열쇠를 만들므로, 열쇠가 같으면 다시 그리지 않는다.
import { TD } from '../src/draw.js';
import { readyGlbLinks } from './linked-glb.js';

/** 글만 있는 컷: 아직 자세, 움직임, 카메라가 없다(5.6절 1번). 그림 대신 action 글을 보인다. */
export const isTextOnly = (shot) => !shot.play.length && !shot.camera.length;

/** 32비트 두 개로 줄인 글. 화면 안에서 견주기만 하므로 이 정도면 된다. */
export function shortHash(text) {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519) ^ (b >>> 13); }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** 물체 하나의 생김새를 정하는 값(움직임 빼고). */
const lookOf = (ix, id) => {
  const c = ix.characters.get(id);
  const r = c ?? ix.props.get(id);
  const m = TD.modelOf(ix, id);
  const model = m && [m.digest, m.parts.map((p) => p.color), ix.rough.has(m.id)];
  return c ? [c.source === 'mannequin' ? c.proportions : model, c.color] : [r.shape, r.size, r.radius, r.height, model, r.color];
};
const matrix = (m) => m.map((v) => TD.rnd(v, 3));

/** 컷의 첫 순간 { key, world, camera }. 열쇠에는 카메라, 빛, 배경, 그리고 그 그림에 보이는 물체의 생김새와 행렬이 든다. */
export function firstMoment(ix, shotId) {
  const world = TD.worldAt(ix, { shot: shotId, t: 0 });
  const { camera } = world;
  const lens = TD.lensOf(camera, 160, 90);
  const things = [];
  for (const id of [...ix.characters.keys(), ...ix.props.keys()]) {
    const alpha = world.opacity?.get(id) ?? 1;
    if (world.hidden.has(id) || alpha === 0) continue;
    const prop = ix.props.get(id);
    const glb = prop && readyGlbLinks(prop, ix.linkedGlb);
    const links = glb?.map(({ file, scale = 1, offset = [0, 0, 0] }) => ({ file, scale, offset }));
    const boxes = links?.map(({ file, scale, offset }) => ix.linkedGlb.get(file).bounds.map((v, i) => v * scale + offset[i % 3]));
    if (!TD.shows(ix, world, lens, id, boxes)) continue;
    const c = world.characters.get(id);
    things.push([id, links ? ['glb', links] : lookOf(ix, id), c ? [matrix(c.base), ...c.S.map(matrix)] : matrix(world.props.get(id)), alpha]);
  }
  return { key: shortHash(JSON.stringify([camera, ix.light, ix.scene.background, ix.scene.floor, things])), world, camera };
}
