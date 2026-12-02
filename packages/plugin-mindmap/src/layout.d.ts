// layout.js 의 타입. 계산은 layout.js 에 있다.
export interface LayoutInputNode {
  id: string;
  parent: string | null;
  title: string;
  side: 'left' | 'right' | null;
  color: string | null;
}
export interface LayoutInputLink {
  id: string;
  from: string;
  to: string;
  label: string;
}
export interface LayoutNode {
  id: string;
  parent: string | null;
  depth: number;
  side: 'left' | 'right' | null;
  /** 실제로 그릴 색 이름. 가운데 주제는 null 이다. */
  color: string | null;
  lines: string[];
  size: number;
  lineH: number;
  x: number;
  y: number;
  w: number;
  h: number;
  childCount: number;
  collapsed: boolean;
  /** 접혀서 그리지 않은 아래 노드 수. */
  hidden: number;
}
export interface LayoutEdge {
  /** 아래쪽 노드의 id. */
  id: string;
  depth: number;
  color: string | null;
  d: string;
}
export interface LayoutLink {
  id: string;
  from: string;
  to: string;
  label: string;
  /** 접힌 곳 아래의 끝을 보이는 위 노드에 이어 그렸다. */
  rerouted: boolean;
  d: string;
  arrow: string;
  lx: number;
  ly: number;
}
export interface MapLayout {
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  links: LayoutLink[];
}
export const MM_COLORS: string[];
export const MM_SEQ_SIZE: { width: number; height: number };
/** 배치 결과에서 가운데 주제의 가운데. 재생 순서의 좌표는 이 점이 (0, 0) 이다. */
export function mmSeqOrigin(m: MapLayout): { x: number; y: number };
/** 재생 순서 모듈(@aic/plugin-sdk/sequence)에 줄 배치와 그리기. transparent 가 참이면 흰 배경 네모를 그리지 않는다. */
export function mmSequenceParts(
  nodes: LayoutInputNode[],
  links: LayoutInputLink[],
  size?: { width: number; height: number },
  transparent?: boolean,
):{ world: import('@aic/plugin-sdk/sequence').SequenceWorld; draw: import('@aic/plugin-sdk/sequence').SequenceDraw };
export function layoutMap(nodes: LayoutInputNode[], links: LayoutInputLink[], opts?: { collapsed?: string[] }): MapLayout;
