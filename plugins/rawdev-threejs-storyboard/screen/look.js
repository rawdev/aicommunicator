// 사람의 시점 계산. 카메라의 값(target, yaw, pitch, distance, fov, roll)과 방향은 모두 draw.js 의 것을 쓰고, 여기서는 손 조작을 그 값으로 바꾸기만 한다.
// DOM 과 Three.js 를 쓰지 않는 순수 함수라 시험이 그대로 부른다(src/screen.test.ts).
import { TD } from '../src/draw.js';

const RAD = Math.PI / 180;
const FAR = 10000;
/** 끌기 1픽셀에 도는 각도. */
const TURN = 0.35;

/** 장면 칸(w x h) 안에 다 들어오는 16:9 의 틀. 가운데에 놓는다. 카메라의 시야각은 언제나 이 틀의 세로에 맞춘다. */
export function fitFrame(w, h) {
  const fw = Math.min(w, h * TD.ASPECT);
  const fh = fw / TD.ASPECT;
  return { x: (w - fw) / 2, y: (h - fh) / 2, w: fw, h: fh };
}

/** 틀의 세로를 높이로 볼 때 1m 앞의 1m 가 몇 픽셀인지. */
const scaleOf = (camera, frame) => frame.h / 2 / Math.tan(camera.fov * RAD / 2);
/** 보는 곳(target)의 깊이에서 1픽셀이 몇 m 인지. */
export const metersPerPixel = (camera, frame) => camera.distance / scaleOf(camera, frame);

/** 칸의 세로 전체의 시야각(도). Three.js 의 카메라에는 이것을 넣는다. */
export const canvasFov = (camera, frame, h) => 2 * Math.atan(Math.tan(camera.fov * RAD / 2) * h / frame.h) / RAD;

/** 칸의 점에서 장면으로 가는 광선 { o, d }. d 의 길이는 1 이다. */
export function rayAt(camera, frame, px, py) {
  const f = TD.cameraFrame(camera);
  const x = px - frame.x - frame.w / 2;
  const y = frame.y + frame.h / 2 - py;
  if (camera.projection === 'orthographic') {
    const s = metersPerPixel(camera, frame);
    return { o: TD.add(f.eye, TD.add(TD.mulS(f.right, x * s), TD.mulS(f.up, y * s))), d: f.forward };
  }
  const k = scaleOf(camera, frame);
  return { o: f.eye, d: TD.unit(TD.add(TD.mulS(f.forward, k), TD.add(TD.mulS(f.right, x), TD.mulS(f.up, y)))) };
}

/** 실제 공간의 점이 칸의 어디인지 [x, y, 앞으로의 거리]. 카메라 뒤이면 null. lens 는 lensFor 의 것이다. */
export const lensFor = (camera, frame) => TD.lensOf(camera, frame.w, frame.h);
export function placeOn(lens, frame, p) {
  const v = TD.project(lens, p);
  return v ? [v[0] + frame.x, v[1] + frame.y, v[2]] : null;
}

/** 중심 둘레로 돌린다. 오른쪽으로 끌면 장면이 오른쪽으로 돈다. */
export const orbit = (camera, dx, dy) => ({ ...camera, yaw: TD.wrap(camera.yaw - dx * TURN), pitch: TD.clamp(camera.pitch + dy * TURN, -90, 90) });

/** 손을 따라 옆으로 옮긴다. 보는 곳의 깊이에 있는 것이 손가락 밑에 머문다. */
export function pan(camera, frame, dx, dy) {
  const s = metersPerPixel(camera, frame);
  const f = TD.cameraFrame(camera);
  return { ...camera, target: TD.add(camera.target, TD.add(TD.mulS(f.right, -dx * s), TD.mulS(f.up, dy * s))) };
}

/** 칸의 점(px, py)이 가리키는 곳을 향해 다가가거나 물러난다. factor 가 1 보다 작으면 다가간다. */
export function zoomAt(camera, frame, factor, px, py) {
  const distance = TD.clamp(camera.distance * factor, 0.05, FAR);
  const r = distance / camera.distance;
  const s = metersPerPixel(camera, frame);
  const f = TD.cameraFrame(camera);
  const at = TD.add(camera.target, TD.add(TD.mulS(f.right, (px - frame.x - frame.w / 2) * s), TD.mulS(f.up, (frame.y + frame.h / 2 - py) * s)));
  return { ...camera, target: TD.add(at, TD.mulS(TD.sub(camera.target, at), r)), distance };
}

/** 점들이 모두 틀 안에 들어오게 target 과 distance 를 정한다. 방향과 렌즈는 그대로다. 점이 없으면 그대로 돌려준다. */
export function fitPoints(camera, points) {
  if (!points.length) return camera;
  const b = TD.pointsBox(points.flat());
  const target = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
  const f = TD.cameraFrame({ ...camera, target });
  const t = Math.tan(camera.fov * RAD / 2);
  // 점 하나만 있어도 너무 가까이 가지 않게 한다
  let d = 0.5;
  for (const p of points) {
    const v = TD.sub(p, target);
    // 원근이 없으면 앞뒤의 깊이는 크기와 상관없다
    const z = camera.projection === 'orthographic' ? 0 : TD.dot(v, f.forward);
    d = Math.max(d, Math.abs(TD.dot(v, f.up)) / t - z, Math.abs(TD.dot(v, f.right)) / (t * TD.ASPECT) - z);
  }
  return { ...camera, target, distance: TD.clamp(d * 1.25, 0.05, FAR) };
}

/**
 * 바다나 들처럼 넓은 바닥(plane)을 감춘 장면. 정해진 시점을 400m 바다에 맞추면 물체가 점이 되므로, 다른 것보다 네 배 넘게 큰 바닥은 맞출 때 빼고 본다.
 * 바닥만 있으면 그대로 본다.
 */
export function withoutGround(ix, world) {
  const size = (id) => { const b = TD.boundsOf(ix, world, id); return b ? Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) : 0; };
  const seen = [...ix.characters.keys(), ...ix.props.keys()].filter((id) => !world.hidden.has(id));
  const planes = seen.filter((id) => ix.props.get(id)?.shape === 'plane');
  const rest = seen.filter((id) => !planes.includes(id) && size(id) > 0);
  if (!planes.length || !rest.length) return world;
  const box = TD.unionBox(rest.map((id) => TD.boundsOf(ix, world, id)));
  const most = Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2]);
  const wide = planes.filter((id) => size(id) > most * 4);
  return wide.length ? { ...world, hidden: new Set([...world.hidden, ...wide]) } : world;
}

/** 정해진 시점(앞, 뒤, 왼쪽, 오른쪽, 위, 비스듬히). 값은 draw.js 의 presetCamera 가 낸다. */
export const presetOf = (ix, world, name) => TD.presetCamera(ix, withoutGround(ix, world), name);

const sameCamera = (a, b) => ['yaw', 'pitch', 'distance', 'fov', 'projection'].every((k) => a[k] === b[k]) && a.target.every((v, i) => v === b.target[i]);
/** 장면의 기본 시점. AI 가 아직 정하지 않았으면(처음 값 그대로면) 그 방향에서 보이는 것이 다 들어오게 맞춘다. */
export function homeCamera(ix, world) {
  const c = { roll: 0, ...ix.camera };
  if (!sameCamera(c, TD.DEFAULT_CAMERA)) return c;
  const w = withoutGround(ix, world);
  const ids = [...ix.characters.keys(), ...ix.props.keys()].filter((id) => !w.hidden.has(id));
  return fitPoints(c, ids.flatMap((id) => TD.hullPoints(ix, w, id)));
}

/**
 * AI 에게 알리는 시점. 컷의 카메라면 그 카메라 그대로다. 자유 시점이면 사람은 틀의 바깥까지 보므로, 칸 전체를 담는 16:9 의 시야각으로 바꾼다.
 * 그래서 이 값으로 그린 AI 의 그림에는 사람이 본 것이 모두 있다.
 */
export function seenCamera(camera, frame, w, h, free) {
  const cover = Math.max(h, w / TD.ASPECT);
  const fov = free ? TD.clamp(2 * Math.atan(Math.tan(camera.fov * RAD / 2) * cover / frame.h) / RAD, 1, 150) : camera.fov;
  return {
    target: TD.rnd3(camera.target, 4), yaw: TD.rnd(TD.wrap(camera.yaw), 2), pitch: TD.rnd(camera.pitch, 2), distance: TD.rnd(camera.distance, 4), fov: TD.rnd(fov, 2),
    ...(camera.roll ? { roll: TD.rnd(camera.roll, 2) } : {}), projection: camera.projection ?? 'perspective',
  };
}
