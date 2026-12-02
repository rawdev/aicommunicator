// layout.js 의 타입. 계산은 layout.js 에 있다.
export interface LayoutInputNode {
  id: string;
  kind: string;
  label: string;
}
export interface LayoutInputEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  line: string;
}
export interface LayoutNode {
  id: string;
  kind: string;
  /** 그릴 모양. 모르는 종류는 process 다. */
  shape: string;
  /** 모르는 종류면 상자 왼쪽 위에 작게 적는 종류 이름. 아는 종류면 빈 글. */
  tag: string;
  lines: string[];
  /** 글 덩어리의 가운데가 상자 가운데에서 아래로 떨어진 거리. */
  dy: number;
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  line: 'solid' | 'dotted' | 'thick';
  /** 실제로 그리는 선. 노트에 닿은 실선은 점선으로 그린다. */
  style: 'solid' | 'dotted' | 'thick';
  /** 되돌아가는 화살표(배치에서 거꾸로 본 것). */
  back: boolean;
  /** 자기에게 돌아오는 화살표. */
  self: boolean;
  d: string;
  arrow: string;
  lx: number;
  ly: number;
  lw: number;
  lh: number;
  labelLines: string[];
}
export interface FlowLayout {
  width: number;
  height: number;
  direction: 'TB' | 'BT' | 'LR' | 'RL';
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}
export const FC_KINDS: string[];
export const FC_DIRECTIONS: string[];
export const FC_ALIASES: Record<string, string>;
export function fcKindName(value: unknown): string | null;
export function fcLayout(nodes: LayoutInputNode[], edges: LayoutInputEdge[], direction: string): FlowLayout;
export function fcShapePaths(b: { shape: string; x: number; y: number; w: number; h: number }): { d: string; detail: string };
export function fcTextRows(b: LayoutNode): Array<{ x: number; y: number; text: string }>;
export function fcTagRow(b: LayoutNode): { x: number; y: number; text: string } | null;
export function fcLabelRows(e: LayoutEdge): Array<{ x: number; y: number; text: string }>;

/** 접힌 집합에서 보이는 것. folded 는 실제로 접힌 상자(접을 수 있는 것만)다. */
export interface FlowShown {
  boxes: Set<string>;
  edges: Set<string>;
  folded: Set<string>;
}
/** 배치 결과의 접기. 흐름은 앞으로 가는 화살표로만 본다. */
export interface FlowFold {
  /** 앞으로 가는 화살표가 나가는 상자. 접기 표시는 이 상자에만 있다. */
  foldable: Set<string>;
  /** 주인 상자(dominator). 들어오는 것이 없는 상자들 위의 보이지 않는 뿌리 바로 아래면 null. */
  parent: Map<string, string | null>;
  /** 그 상자 하나만 접었을 때 숨는 상자의 수. */
  hidden: Map<string, number>;
  shown(folded: Iterable<string>): FlowShown;
}
export const FC_FILE_COLORS: Record<string, [string, string]>;
export const FC_UNKNOWN_COLORS: [string, string];
export const FC_SEQ_SIZE: { width: number; height: number };
/** 화살표 이름과 접기 표시를 위해 재생 순서에 넣는 가짜 노드의 id 앞 글자. */
export const FC_SEQ_PREFIX: string;
export function fcFold(m: FlowLayout): FlowFold;
export function fcFoldSpot(b: { x: number; y: number; w: number; h: number }, direction: string): { x: number; y: number };
export function fcPathParts(d: string): Array<{ c: string; pts: Array<[number, number]> }>;
export function fcBounds(m: FlowLayout, shown: FlowShown | null): { x: number; y: number; w: number; h: number };
/** 재생 순서 모듈(@aic/plugin-sdk/sequence)에 줄 배치와 그리기. transparent 가 참이면 흰 배경 네모를 그리지 않는다. */
export function fcSequenceParts(
  m: FlowLayout,
  size?: { width: number; height: number },
  transparent?: boolean,
  fold?: FlowFold,
): { world: import('@aic/plugin-sdk/sequence').SequenceWorld; draw: import('@aic/plugin-sdk/sequence').SequenceDraw };
