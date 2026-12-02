// 상태에서 그림의 모양을 한 번 계산해 둔다. 부품의 묶음 트리, 그리는 차례, 그림 전체에서의 행렬과 점의 줄과 영역이다.
// 읽기(read.ts), 선택 설명, SVG 글이 모두 이것을 쓴다. 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { makeGrid, smallestPieceContaining, type Grid, type Rect } from '../../image-quad/src/index.ts';
import {
  apply,
  boxOf,
  center,
  grow,
  isIdentityTurn,
  MIN_PIECE_SIDE,
  mul,
  outline,
  placeMatrix,
  stretch,
  union,
  UNIT,
  type CanvasContent,
  type Mat,
  type NodeContent,
  type PartContent,
  type Place,
  type ShapeContent,
  type Subpath,
  type Vec,
} from './geometry.ts';

export interface PartNode {
  id: string;
  c: PartContent;
  parent: PartNode | null;
  children: PartNode[];
  /** 그리는 차례(묶음은 안의 부품보다 앞). 클수록 위에 그려진다. */
  z: number;
  /** 몇 겹의 묶음 안에 있는지. 맨 위가 0 이다. */
  depth: number;
  /** 자기 배치의 행렬(부모 묶음 안의 위치로). */
  own: Mat;
  /** 그림 전체에서의 행렬. */
  world: Mat;
  /** 그림 전체에서의 점의 줄. 도형만 있다. */
  outline: Subpath[];
  /** 그림 전체에서의 선 굵기의 반. 선이 없으면 0 이다. */
  half: number;
  /** 차지하는 영역(선 굵기 포함). 빈 묶음은 null 이다. */
  box: Rect | null;
  /** 영역의 긴 변. */
  size: number;
  /** 안에 든 도형 수(자기 포함). */
  shapes: number;
}

export interface Model {
  canvas: { id: string; c: CanvasContent } | null;
  grid: Grid;
  /** 그리는 차례대로 모든 부품. */
  order: PartNode[];
  roots: PartNode[];
  byId: Map<string, PartNode>;
  nodes: Array<{ id: string; c: NodeContent }>;
}

const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
export const byIdNumber = (a: { id: string }, b: { id: string }) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const all = (s: StateSnapshot, type: string) => Object.values(s.records).filter((r) => r.type === type);
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);

export function canvasRecord(s: StateSnapshot): RecordValue | undefined {
  return all(s, 'canvas').sort(byIdNumber)[0];
}

export function gridOf(c: CanvasContent | null): Grid {
  return c ? makeGrid(c.width, c.height, MIN_PIECE_SIDE) : makeGrid(1, 1, MIN_PIECE_SIDE);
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

/** 배치를 적용한 점들(부모 묶음 안의 위치). 묶음은 안의 부품 점을 모두 모은다. 기준점을 정할 때 쓴다. */
export function placedPoints(s: StateSnapshot, id: string, kids = childrenIndex(s), guard = new Set<string>()): Vec[] {
  const r = s.records[id];
  if (!r || r.type !== 'part' || guard.has(id)) return [];
  guard.add(id);
  const inner = innerPoints(s, id, kids, guard);
  const c = r.content as PartContent;
  if (inner.length === 0) return [];
  const m = placeMatrix(c.place, c.place.pivot ?? center(boxOf(inner)!));
  return inner.map((p) => apply(m, p));
}

/** 자기 배치를 적용하기 전의 점들. */
export function innerPoints(s: StateSnapshot, id: string, kids = childrenIndex(s), guard = new Set<string>()): Vec[] {
  const c = s.records[id]?.content as PartContent | undefined;
  if (!c) return [];
  if (c.kind === 'shape') return outline(c.shape, c.geo).flatMap((x) => x.pts);
  return (kids.get(id) ?? []).flatMap((k) => placedPoints(s, k.id, kids, guard));
}

/** 기준점을 주지 않았을 때의 기준점: 배치를 적용하기 전 영역의 가운데. 비어 있으면 원점이다. */
export function defaultPivot(s: StateSnapshot, id: string): Vec {
  const b = boxOf(innerPoints(s, id));
  return b ? center(b) : [0, 0];
}

/** 이 부품을 감싼 묶음들의 행렬을 곱한 것(부모 묶음 안의 위치를 그림 전체의 위치로 옮기는 행렬). parent 가 null 이면 단위 행렬이다. */
export function chainMatrix(s: StateSnapshot, parent: string | null): Mat {
  const ids: string[] = [];
  for (let p = parent; p !== null && !ids.includes(p) && s.records[p]?.type === 'part'; p = (s.records[p].content as PartContent).parent) ids.unshift(p);
  const kids = childrenIndex(s);
  return ids.reduce<Mat>((m, id) => mul(m, ownMatrix(s, id, (s.records[id].content as PartContent).place, kids)), UNIT);
}

function ownMatrix(s: StateSnapshot, id: string, place: Place, kids: Map<string | null, RecordValue[]>): Mat {
  if (isIdentityTurn(place)) return [1, 0, 0, 1, place.move[0], place.move[1]];
  const b = boxOf(innerPoints(s, id, kids));
  return placeMatrix(place, place.pivot ?? (b ? center(b) : [0, 0]));
}

/** 상태에서 그림의 모양을 계산한다. 순환하는 묶음이 있어도 멈춘다(validate 가 막지만 읽기는 실패하지 않게). */
export function buildModel(s: StateSnapshot): Model {
  const cv = canvasRecord(s);
  const canvas = cv ? { id: cv.id, c: cv.content as CanvasContent } : null;
  const kids = childrenIndex(s);
  const order: PartNode[] = [];
  const byId = new Map<string, PartNode>();
  const walk = (r: RecordValue, parent: PartNode | null, depth: number): PartNode => {
    const c = r.content as PartContent;
    const node: PartNode = { id: r.id, c, parent, children: [], z: order.length, depth, own: UNIT, world: UNIT, outline: [], half: 0, box: null, size: 0, shapes: 0 };
    order.push(node);
    byId.set(r.id, node);
    if (c.kind === 'group') for (const k of kids.get(r.id) ?? []) if (!byId.has(k.id)) node.children.push(walk(k, node, depth + 1));
    return node;
  };
  const roots = (kids.get(null) ?? []).map((r) => walk(r, null, 0));
  // 부모가 없는 부품(지워진 묶음을 가리키는 것)도 맨 위에 둔다. validate 가 막지만 읽기는 그린다
  for (const r of all(s, 'part').sort(byKey)) if (!byId.has(r.id)) roots.push(walk(r, null, 0));

  // 행렬은 위에서 아래로, 영역은 아래에서 위로 정한다. 기준점이 없는 배치(돌림과 크기가 없는 것)는 기준점이 필요 없다
  const inner = (node: PartNode): Vec[] => (node.c.kind === 'shape' ? outline(node.c.shape, node.c.geo).flatMap((x) => x.pts) : node.children.flatMap((k) => inner(k).map((p) => apply(k.own, p))));
  const setOwn = (node: PartNode) => {
    for (const k of node.children) setOwn(k);
    const p = node.c.place;
    if (isIdentityTurn(p)) node.own = [1, 0, 0, 1, p.move[0], p.move[1]];
    else {
      const b = p.pivot ? null : boxOf(inner(node));
      node.own = placeMatrix(p, p.pivot ?? (b ? center(b) : [0, 0]));
    }
  };
  for (const r of roots) setOwn(r);
  const setWorld = (node: PartNode, m: Mat) => {
    node.world = mul(m, node.own);
    if (node.c.kind === 'shape') {
      const sc = node.c as ShapeContent;
      node.outline = outline(sc.shape, sc.geo).map((x) => ({ closed: x.closed, pts: x.pts.map((p) => apply(node.world, p)) }));
      node.half = sc.stroke ? (sc.strokeWidth / 2) * stretch(node.world) : 0;
      const b = boxOf(node.outline.flatMap((x) => x.pts));
      node.box = b ? grow(b, node.half) : null;
      node.shapes = 1;
    } else {
      for (const k of node.children) setWorld(k, node.world);
      node.box = node.children.reduce<Rect | null>((acc, k) => union(acc, k.box), null);
      node.shapes = node.children.reduce((acc, k) => acc + k.shapes, 0);
    }
    node.size = node.box ? Math.max(node.box.w, node.box.h) : 0;
  };
  for (const r of roots) setWorld(r, UNIT);

  const nodes = all(s, 'node').sort(byIdNumber).map((r) => ({ id: r.id, c: r.content as NodeContent }));
  return { canvas, grid: gridOf(canvas?.c ?? null), order, roots, byId, nodes };
}

/** 부품이 통째로 들어가는 가장 작은 조각. 그림 밖으로 나가면 null 이다. */
export function pieceOfBox(m: Model, box: Rect | null): string | null {
  if (!box || !m.canvas) return null;
  const inside = box.x >= 0 && box.y >= 0 && box.x + box.w <= m.canvas.c.width && box.y + box.h <= m.canvas.c.height;
  return inside ? smallestPieceContaining(m.grid, box) : null;
}

/** 묶음 안에 있으면 바깥쪽으로 감싼 묶음들(가까운 것부터). */
export const groupsOf = (node: PartNode): PartNode[] => {
  const out: PartNode[] = [];
  for (let p = node.parent; p; p = p.parent) out.push(p);
  return out;
};
