// 상태에서 그림의 모양을 한 번 계산해 둔다. 그림판, 그림 파일, 그리는 차례대로의 조각과 그 배치 행렬과 차지하는 사각형, 영역이다.
// 읽기(read.ts), 선택 설명, 화면 데이터, SVG 출력이 모두 이것을 쓴다. 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot, type WorkFileFacts } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { makeGrid, piecePath, pieceProblem, smallestPieceContaining, type Grid, type Quadrant, type Rect } from '../../image-quad/src/index.ts';
import {
  center,
  intersect,
  isIdentityTurn,
  mapRect,
  placedBox,
  placeMatrix,
  QUAD_MIN_SIDE,
  shapeBox,
  type Adjust,
  type ImageMime,
  type Mat,
  type Place,
  type PlacedShape,
  type Shape,
} from './shapes.ts';

export interface CanvasContent {
  width: number;
  height: number;
  /** 샘플에서 시작했으면 그 샘플. 아니면 null 이다. */
  source: { sample: string; title: string } | null;
  reason: string;
}

/**
 * 그림 파일 하나. 만든 뒤 바꾸지 않는다. 모양이 둘이다(13.2절). 파일 모양은 file 에 작업의 파일 id 를 두고 바이트는 코어가 지닌다(0.2.0 부터).
 * base64 모양은 data 에 PNG 파일의 base64 를 둔다(0.1.x 의 작업, 내장 샘플, 작업의 파일을 쓸 수 없는 옛 호스트). 둘 가운데 하나만 있다.
 */
export interface ImageContent {
  name: string;
  /** base64 모양은 image/png 뿐이다. */
  mime: ImageMime;
  width: number;
  height: number;
  /** 파일 크기. 파일 모양에서 코어가 사실을 주지 않았으면 입력에서 받은 값이고, 그것도 없으면 0 이다. */
  bytes: number;
  /** PNG 파일의 base64. */
  data?: string;
  /** 작업의 파일 id(file-3 같은 것). */
  file?: string;
}

/** 파일 모양의 그림 파일인가. */
export const isFileImage = (c: ImageContent | null | undefined): c is ImageContent & { file: string } => !!c && typeof c.file === 'string';

export interface PieceContent {
  name: string;
  image: string;
  order: string;
  hidden: boolean;
  place: Place;
  /** 보이는 곳. 모든 모양 안에 드는 곳만 보인다. 비면 그림 파일 전체다. */
  clip: PlacedShape[];
  /** 지운 곳. 하나라도 덮은 곳은 보이지 않는다. */
  holes: PlacedShape[];
  adjust: Adjust;
  /** 어느 조각에서 뗐는지. 읽기에만 쓴다. */
  from: string | null;
}

export interface RegionContent {
  name: string;
  /** 그림판 위치의 모양. */
  shape: Shape;
  note: string;
  /** 화면이 선택을 보내며 저장한 것이면 true. */
  auto: boolean;
}

export const NO_ADJUST: Adjust = { hue: 0, saturate: 1, brightness: 1, tint: null, opacity: 1 };

export interface PieceNode {
  id: string;
  c: PieceContent;
  /** 아래에서 몇 번째인지(0부터). */
  z: number;
  image: { id: string; c: ImageContent } | null;
  /** 조각 안쪽 위치를 그림판 위치로 옮기는 배치 행렬. */
  matrix: Mat;
  /** 조각 안쪽에서 차지하는 사각형. 그림 파일의 사각형과 보이는 곳마다의 사각형이 모두 겹치는 곳이다. 없으면 null. */
  inner: Rect | null;
  /** 그림판에서 차지하는 사각형(6.2절). 투명한 픽셀을 모르므로 어림이다. */
  box: Rect | null;
}

export interface RegionNode {
  id: string;
  c: RegionContent;
  box: Rect;
}

export interface Model {
  canvas: { id: string; c: CanvasContent } | null;
  /** id 번호 차례. */
  images: Array<{ id: string; c: ImageContent }>;
  /** 아래에서 위로 그리는 차례. */
  pieces: PieceNode[];
  byId: Map<string, PieceNode>;
  /** id 번호 차례. */
  regions: RegionNode[];
  grid: Grid;
  /** 코어가 건넨 작업의 파일 사실(StateSnapshot.files). 건네지 않았으면 null 이다(옛 코어이거나 가리키는 파일이 없다). */
  files: Record<string, WorkFileFacts> | null;
}

const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
/** id 번호 차례. 임시 이름($로 시작)은 진짜 id 뒤에 있던 차례대로 둔다. */
export const byIdNumber = (a: { id: string }, b: { id: string }) => {
  const ta = a.id.startsWith('$') ? 1 : 0;
  const tb = b.id.startsWith('$') ? 1 : 0;
  if (ta !== tb) return ta - tb;
  if (ta === 1) return 0;
  return idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};
export const all = (s: StateSnapshot, type: string) => Object.values(s.records).filter((r) => r.type === type);
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);

export function canvasRecord(s: StateSnapshot): RecordValue | undefined {
  return all(s, 'canvas').sort(byIdNumber)[0];
}

export function gridOf(c: { width: number; height: number } | null): Grid {
  return c ? makeGrid(c.width, c.height, QUAD_MIN_SIDE) : makeGrid(1, 1, QUAD_MIN_SIDE);
}

/** 조각 안쪽에서 차지하는 사각형. 그림 파일의 크기를 모르면 null 이다. */
export function innerOf(c: PieceContent, image: ImageContent | null | undefined): Rect | null {
  if (!image) return null;
  let r: Rect | null = { x: 0, y: 0, w: image.width, h: image.height };
  for (const s of c.clip) {
    if (!r) break;
    r = intersect(r, placedBox(s));
  }
  return r;
}

/** 기준점을 주지 않았을 때의 기준점: 조각 안쪽에서 차지하는 사각형의 가운데. 그것도 없으면 그림 파일의 가운데, 그것도 없으면 원점이다. */
export function defaultPivot(c: PieceContent, image: ImageContent | null | undefined): [number, number] {
  const inner = innerOf(c, image);
  if (inner) return center(inner);
  return image ? center({ x: 0, y: 0, w: image.width, h: image.height }) : [0, 0];
}

export function pieceMatrix(c: PieceContent, image: ImageContent | null | undefined): Mat {
  const p = c.place;
  if (isIdentityTurn(p)) return [1, 0, 0, 1, p.move[0], p.move[1]];
  return placeMatrix(p, p.pivot ?? defaultPivot(c, image));
}

/** 상태에서 그림의 모양을 계산한다. 그림 파일이 없는 조각(validate 가 막는다)도 읽기는 실패하지 않게 사각형 없이 둔다. */
export function buildModel(s: StateSnapshot): Model {
  const cv = canvasRecord(s);
  const canvas = cv ? { id: cv.id, c: cv.content as CanvasContent } : null;
  const images = all(s, 'image')
    .sort(byIdNumber)
    .map((r) => ({ id: r.id, c: r.content as ImageContent }));
  const imageOf = new Map(images.map((x) => [x.id, x]));
  const pieces: PieceNode[] = all(s, 'piece')
    .sort(byKey)
    .map((r, z) => {
      const c = r.content as PieceContent;
      const image = imageOf.get(c.image) ?? null;
      const matrix = pieceMatrix(c, image?.c);
      const inner = innerOf(c, image?.c);
      return { id: r.id, c, z, image, matrix, inner, box: inner ? mapRect(matrix, inner) : null };
    });
  const regions = all(s, 'region')
    .sort(byIdNumber)
    .map((r) => ({ id: r.id, c: r.content as RegionContent, box: shapeBox((r.content as RegionContent).shape) }));
  return { canvas, images, pieces, byId: new Map(pieces.map((p) => [p.id, p])), regions, grid: gridOf(canvas?.c ?? null), files: s.files ?? null };
}

/** 부모 구역 안에서의 자리. image-quad 의 QUADRANT_WORD 는 한국어라 이 화면의 영어 글에 맞게 따로 둔다. */
export const SIDE_WORD: Record<Quadrant, string> = { 1: 'top left', 2: 'top right', 3: 'bottom left', 4: 'bottom right' };

/**
 * 구역 id 를 이 그림에서 쓸 수 없으면 까닭과 고치는 방법을 적은 문장, 쓸 수 있으면 null. 검사는 image-quad 의 pieceProblem 그대로다.
 * 그 글은 한국어이고 구역을 "조각" 이라 불러(이 화면에서 조각은 떼어 낸 조각이다) 여기서 영어로 다시 적는다.
 * depth 가 참이면 모양은 맞고 이 그림에 없는 깊은 단계다.
 */
export function sectionProblem(grid: Grid, id: unknown): { depth: boolean; message: string } | null {
  if (!pieceProblem(grid, id)) return null;
  const path = piecePath(id);
  if (!path) {
    return {
      depth: false,
      message: `Section id ${JSON.stringify(id)} has the wrong form. The root is q, and its children are joined with dots, like q.1 (top left), q.2 (top right), q.3 (bottom left), q.4 (bottom right)`,
    };
  }
  return { depth: true, message: `Section ${id} is at level ${path.length}, but the deepest level in this picture is ${grid.depth}` };
}

/** 사각형을 통째로 담는 가장 작은 구역. 그림판 밖으로 나가면 null 이다. */
export function quadOfBox(m: Model, box: Rect | null): string | null {
  if (!box || !m.canvas) return null;
  const inside = box.x >= 0 && box.y >= 0 && box.x + box.w <= m.canvas.c.width && box.y + box.h <= m.canvas.c.height;
  return inside ? smallestPieceContaining(m.grid, box) : null;
}
