// draw.js 의 타입. 그리는 코드는 draw.js 에 있다.
export type Mat = [number, number, number, number, number, number];

/** 모양 하나. 위치는 그 모양이 놓인 곳의 위치다(영역이면 그림판, 조각의 clip 과 holes 면 조각 안쪽). */
export type Shape =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'polygon'; points: [number, number][] }
  | { kind: 'mask'; x: number; y: number; w: number; h: number; key: string; data?: string };

/** 조각에 놓인 모양. m 은 모양의 위치를 조각 안쪽 위치로 옮기는 행렬이고, 그대로면 null 이다. */
export type PlacedShape = Shape & { m: Mat | null };

export interface Adjust {
  hue: number;
  saturate: number;
  brightness: number;
  tint: { color: string; amount: number } | null;
  opacity: number;
}

export interface ScenePiece {
  id: string;
  image: string;
  hidden: boolean;
  /** 조각 안쪽 위치를 그림판 위치로 옮기는 배치 행렬. */
  matrix: Mat;
  clip: PlacedShape[];
  holes: PlacedShape[];
  adjust: Adjust;
}

export interface Scene {
  width: number;
  height: number;
  images: Array<{ id: string; width: number; height: number }>;
  /** 아래에서 위로 그리는 차례. */
  pieces: ScenePiece[];
  /** 그림의 한 부분만 그릴 때의 사각형. 없으면 그림판 전체다. filter 의 영역을 이것으로 둔다. */
  area?: { x: number; y: number; w: number; h: number };
}

/** 그림 파일 id 나 고른 모양의 key 를 주면 href 에 넣을 주소 전체(data: 주소나 asset:<그림 파일 id>)를 돌려준다. */
export type DataOf = (name: string) => string;

export function pdNum(v: number): string;
export function pdMat(m: Mat): string;
export function pdName(s: string): string;
export function pdColor(s: string): string;
export function pdIsIdentity(m: Mat | null | undefined): boolean;
/** #id, asset:<키>, data:image/png|jpeg|gif;base64, 만 그대로 돌려주고 나머지는 빈 글이다. */
export function pdHref(s: string): string;
export function pdShape(s: PlacedShape): string;
export function pdFilterSteps(a: Adjust): string;
export function pdTouches(m: Mat, w: number, h: number, d: { x: number; y: number; w: number; h: number }): boolean;
/** cull 이 참이면 그리는 곳과 겹치지 않는 조각을 넣지 않는다. 파일로 낼 때는 꼭 켠다. */
export function pdParts(scene: Scene, dataOf: DataOf, cull?: boolean): { imageDefs: string; maskDefs: string; pieceDefs: string; body: string };
export function pdSvg(scene: Scene, dataOf: DataOf): string;
