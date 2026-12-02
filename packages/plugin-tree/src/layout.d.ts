// layout.js 의 타입. 계산은 layout.js 에 있다.
import type { SequenceDraw, SequenceWorld } from '@aic/plugin-sdk/sequence';

export interface LayoutInputNode {
  id: string;
  parent: string | null;
  title: string;
}
/** 보이는 노드 한 줄. (x, y) 는 상자의 왼쪽 위다. */
export interface TreeRow {
  id: string;
  depth: number;
  parent: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}
export interface TreeLayout {
  rows: TreeRow[];
  width: number;
  height: number;
}

export const TREE_EDGE_ATTRS: string;
export const TREE_FONT_FAMILY: string;
export const TREE_INDENT: number;
export const TREE_SEQ_SIZE: { width: number; height: number };
export function treeXml(v: string): string;
export function treeLayout(nodes: LayoutInputNode[], rootId: string, folded?: string[]): TreeLayout;
export function treeNodeSvg(r: TreeRow, x: number, y: number, opts?: { family?: string; text?: (v: string) => string }): [string, string];
export function treeEdgeD(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): string;
/** 재생 순서 모듈(@aic/plugin-sdk/sequence)에 줄 배치와 그리기. */
export function treeSequenceParts(nodes: LayoutInputNode[], rootId: string, size?: { width: number; height: number }): { world: SequenceWorld; draw: SequenceDraw };
