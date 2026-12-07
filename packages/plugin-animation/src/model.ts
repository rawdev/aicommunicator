// 상태에서 그림과 움직임의 모양을 한 번 계산해 둔다. 부품의 묶음 트리, 그리는 차례, 부품마다의 키프레임, 이름표다.
// 어느 순간의 그림(frame)은 그 순간 부품마다의 값, 그림 전체에서의 행렬, 점의 줄, 영역이다. 읽기, 선택 설명, 출력이 모두 이것을 쓴다.
// 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import type { Rect } from '../../image-quad/src/index.ts';
import { apply, boxOf, center, grow, insideFill, nearEdge, outline, stretch, union, UNIT, type CanvasContent, type Mat, type PartContent, type ShapeContent, type Subpath, type Vec } from './geometry.ts';
import { MO_PROPS, moMatrix, moMul, moStateAt, type Ease, type KeyValue, type MotionState, type Prop, type TrackKey, type Tracks } from './motion.js';

export interface KeyContent {
  part: string;
  prop: Prop;
  t: number;
  value: KeyValue;
  ease: Ease;
}
export interface MarkContent {
  name: string;
  from: number;
  to: number;
  note: string;
}

export interface PartNode {
  id: string;
  c: PartContent;
  parent: PartNode | null;
  children: PartNode[];
  /** 그리는 차례(묶음은 안의 부품보다 앞). 클수록 위에 그려진다. */
  z: number;
  /** 몇 겹의 묶음 안에 있는지. 맨 위가 0 이다. */
  depth: number;
  /** 속성마다의 키프레임(시각 차례). 키프레임이 없는 속성은 없다. */
  tracks: Tracks;
  keyCount: number;
}

export interface KeyNode {
  id: string;
  c: KeyContent;
}

export interface Model {
  canvas: { id: string; c: CanvasContent } | null;
  /** 그리는 차례대로 모든 부품. */
  order: PartNode[];
  roots: PartNode[];
  byId: Map<string, PartNode>;
  /** 부품의 그리는 차례, 속성의 차례, 시각의 차례대로 모든 키프레임. 없는 부품을 가리키는 것은 맨 뒤다. */
  keys: KeyNode[];
  keyById: Map<string, KeyNode>;
  marks: Array<{ id: string; c: MarkContent }>;
}

/** 부품의 한 순간. */
export interface Pose {
  st: MotionState;
  own: Mat;
  world: Mat;
  /** 그림 전체에서의 점의 줄. 도형만 있다. */
  outline: Subpath[];
  /** 그림 전체에서의 선 굵기의 반. 선이 없으면 0 이다. */
  half: number;
  /** 차지하는 영역(선 굵기 포함). 빈 묶음은 null 이다. */
  box: Rect | null;
}
export type Frame = Map<string, Pose>;

const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
export const byIdNumber = (a: { id: string }, b: { id: string }) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/**
 * 들이기의 상태(logic.ts 의 stepper)에 붙이는 종류별 record 목록. 부품을 더할 때마다 모든 record 를 훑으면 부품 1000개의 들이기가 실행기의 시간
 * 한도(2초)를 몇 배 넘었다(트리와 같은 방법). stepper 가 record 를 바꿀 때 Object.values 의 차례를 지키며 고친다. 표가 없는 상태(코어가 넘긴 것)는 훑는다.
 */
export const TYPED = new WeakMap<StateSnapshot, Map<string, RecordValue[]>>();
export const all = (s: StateSnapshot, type: string): RecordValue[] => {
  const typed = TYPED.get(s);
  if (!typed) return Object.values(s.records).filter((r) => r.type === type);
  let list = typed.get(type);
  if (!list) typed.set(type, (list = Object.values(s.records).filter((r) => r.type === type)));
  // 부르는 쪽이 정렬해 바꾸므로 사본을 준다
  return list.slice();
};
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);
export const propIndex = (p: string) => (MO_PROPS as readonly string[]).indexOf(p);

export function canvasRecord(s: StateSnapshot): RecordValue | undefined {
  return all(s, 'canvas').sort(byIdNumber)[0];
}

/** 부모 묶음 id 마다 자식 record. 그리는 차례(순서 값)로 정렬한다. */
export function childrenIndex(s: StateSnapshot): Map<string | null, RecordValue[]> {
  const out = new Map<string | null, RecordValue[]>();
  for (const r of all(s, 'part')) {
    const p = (r.content as PartContent).parent;
    const list = out.get(p) ?? [];
    list.push(r);
    out.set(p, list);
  }
  for (const list of out.values()) list.sort(byKey);
  return out;
}

/** 상태에서 그림의 모양을 계산한다. 순환하는 묶음이 있어도 멈춘다(validate 가 막지만 읽기는 실패하지 않게). */
export function buildModel(s: StateSnapshot): Model {
  const cv = canvasRecord(s);
  const canvas = cv ? { id: cv.id, c: cv.content as CanvasContent } : null;
  const kids = childrenIndex(s);
  const order: PartNode[] = [];
  const byId = new Map<string, PartNode>();
  const walk = (r: RecordValue, parent: PartNode | null, depth: number): PartNode => {
    const node: PartNode = { id: r.id, c: r.content as PartContent, parent, children: [], z: order.length, depth, tracks: {}, keyCount: 0 };
    order.push(node);
    byId.set(r.id, node);
    if (node.c.kind === 'group') for (const k of kids.get(r.id) ?? []) if (!byId.has(k.id)) node.children.push(walk(k, node, depth + 1));
    return node;
  };
  const roots = (kids.get(null) ?? []).map((r) => walk(r, null, 0));
  // 부모가 없는 부품(지워진 묶음을 가리키는 것)도 맨 위에 둔다. validate 가 막지만 읽기는 그린다
  for (const r of all(s, 'part').sort(byKey)) if (!byId.has(r.id)) roots.push(walk(r, null, 0));

  const keys: KeyNode[] = all(s, 'key').map((r) => ({ id: r.id, c: r.content as KeyContent }));
  const zOf = (k: KeyNode) => byId.get(k.c.part)?.z ?? Number.MAX_SAFE_INTEGER;
  keys.sort((a, b) => zOf(a) - zOf(b) || propIndex(a.c.prop) - propIndex(b.c.prop) || a.c.t - b.c.t || byIdNumber(a, b));
  for (const k of keys) {
    const node = byId.get(k.c.part);
    if (!node || propIndex(k.c.prop) < 0) continue;
    const list: TrackKey[] = node.tracks[k.c.prop] ?? (node.tracks[k.c.prop] = []);
    list.push({ id: k.id, t: k.c.t, value: k.c.value, ease: k.c.ease });
    node.keyCount += 1;
  }
  const marks = all(s, 'mark').map((r) => ({ id: r.id, c: r.content as MarkContent }));
  marks.sort((a, b) => a.c.from - b.c.from || a.c.to - b.c.to || byIdNumber(a, b));
  return { canvas, order, roots, byId, keys, keyById: new Map(keys.map((k) => [k.id, k])), marks };
}

const shapeOf = (n: PartNode): ShapeContent | null => (n.c.kind === 'shape' ? n.c : null);

/** 부품의 t 초의 상태(키프레임이 없는 속성은 부품에 적힌 값). */
export function stateAt(n: PartNode, t: number): MotionState {
  const sc = shapeOf(n);
  return moStateAt({ place: n.c.place, opacity: n.c.opacity, fill: sc?.fill ?? null, stroke: sc?.stroke ?? null }, n.tracks, t);
}

/** t 초의 그림. 행렬은 위에서 아래로, 영역은 아래에서 위로 정한다. */
export function frameAt(m: Model, t: number): Frame {
  const out: Frame = new Map();
  const visit = (n: PartNode, parentWorld: Mat): Rect | null => {
    const st = stateAt(n, t);
    const own = moMatrix(st);
    const world = moMul(parentWorld, own);
    const pose: Pose = { st, own, world, outline: [], half: 0, box: null };
    out.set(n.id, pose);
    const sc = shapeOf(n);
    if (sc) {
      pose.outline = outline(sc.shape, sc.geo).map((x) => ({ closed: x.closed, pts: x.pts.map((p) => apply(world, p)) }));
      pose.half = st.stroke ? (sc.strokeWidth / 2) * stretch(world) : 0;
      const b = boxOf(pose.outline.flatMap((x) => x.pts));
      pose.box = b ? grow(b, pose.half) : null;
    } else {
      for (const k of n.children) pose.box = union(pose.box, visit(k, world));
    }
    return pose.box;
  };
  for (const r of m.roots) visit(r, UNIT);
  return out;
}

/** 자기 배치를 적용하기 전의 점들(부모 묶음 안의 위치가 되기 전). 묶음은 안의 부품의 t 초의 배치를 적용해 모은다. */
export function innerPoints(n: PartNode, t: number): Vec[] {
  const sc = shapeOf(n);
  if (sc) return outline(sc.shape, sc.geo).flatMap((x) => x.pts);
  return n.children.flatMap((k) => {
    const own = moMatrix(stateAt(k, t));
    return innerPoints(k, t).map((p) => apply(own, p));
  });
}

/** 기준점을 주지 않았을 때의 기준점: 배치를 적용하기 전 영역의 가운데(첫 순간의 모양으로). 비어 있으면 원점이다. */
export function defaultPivot(n: PartNode): Vec {
  const b = boxOf(innerPoints(n, 0));
  return b ? center(b) : [0, 0];
}

/** 움직임이 지나는 곳을 그릴 때 쓰는 점: 기준점이 있으면 기준점, 없으면 배치를 적용하기 전 영역의 가운데다. */
export const anchorOf = (n: PartNode): Vec => n.c.place.pivot ?? defaultPivot(n);

/** 묶음 안에 있으면 바깥쪽으로 감싼 묶음들(가까운 것부터). */
export const groupsOf = (node: PartNode): PartNode[] => {
  const out: PartNode[] = [];
  for (let p = node.parent; p; p = p.parent) out.push(p);
  return out;
};

/** 이 부품과 그 안의 부품 전부(그리는 차례대로). */
export function subtreeOf(n: PartNode): PartNode[] {
  return [n, ...n.children.flatMap(subtreeOf)];
}

/** 자기나 감싼 묶음 가운데 옮김, 돌림, 크기의 키프레임이 있는 것이 있는지. 그림에서 실제로 움직이는 부품이다. */
export const movesInPicture = (n: PartNode): boolean => {
  for (let p: PartNode | null = n; p; p = p.parent) if (p.tracks.move || p.tracks.rotate || p.tracks.scale) return true;
  return false;
};

/** t 초에 그림 단위의 점에 그려진 도형. 맨 위에 그려진 것부터 아래로다. 채움이 있으면 안쪽, 선이 있으면 선 위를 본다. */
export function shapesAt(m: Model, frame: Frame, x: number, y: number): PartNode[] {
  const out: PartNode[] = [];
  for (let i = m.order.length - 1; i >= 0; i -= 1) {
    const n = m.order[i];
    const pose = frame.get(n.id);
    if (n.c.kind !== 'shape' || !pose?.box) continue;
    const b = pose.box;
    if (x < b.x || x > b.x + b.w || y < b.y || y > b.y + b.h) continue;
    const filled = pose.st.fill !== null && n.c.shape !== 'line' && insideFill(pose.outline, x, y);
    if (filled || (pose.st.stroke !== null && nearEdge(pose.outline, x, y, Math.max(pose.half, 0.5)))) out.push(n);
  }
  return out;
}

/** 맨 위 층의 부품(묶음이면 그 묶음). 글자 지도에서 한 물체를 한 글자로 적는 데 쓴다. */
export const rootOf = (n: PartNode): PartNode => {
  let p = n;
  while (p.parent) p = p.parent;
  return p;
};
