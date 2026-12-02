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
