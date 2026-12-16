// layout.js 의 타입. 배치와 선 긋기는 layout.js 에 있다.
import type { Box, Piece, PlacedPin, SymbolPinDef, Text } from './symbols.js';

export interface LayoutInput {
  /** beside 는 옆에 둘 핀("U1.3"). at 이 있으면 쓰지 않는다 */
  parts: { id: string; ref: string; kind: string; value?: string; pins?: SymbolPinDef[]; at?: [number, number]; beside?: string; turn?: number }[];
  nets: { id: string; name: string; pins: string[]; power?: string }[];
}
export interface LayoutPower { net: number; pin: string; x: number; y: number; d: [number, number]; ground: boolean; shape: Piece[]; texts: Text[]; box: Box }
export interface LayoutPart {
  id: string;
  ref: string;
  kind: string;
  /** 기호의 원점(격자) */
  x: number;
  y: number;
  turn: number;
  side: string | null;
  fixed: boolean;
  boxed: boolean;
  /** 핀 끝까지 덮는 네모, 몸통의 네모, 글과 전원 기호까지 덮는 네모 */
  box: Box;
  body: Box;
  foot: Box;
  /** 핀 끝과 그 핀의 넷(circuit.nets 의 차례, 없으면 -1) */
  pins: (PlacedPin & { net: number })[];
  shape: Piece[];
  inner: Text[];
  texts: Text[];
  powers: LayoutPower[];
}
export interface LayoutLabel { net: number; part: number; pin: string; x: number; y: number; d: [number, number]; shape: Piece[]; texts: Text[]; box: Box }
export interface Layout {
  parts: LayoutPart[];
  /** 넷마다의 선분(격자). 이음은 늘 선분의 끝에서만 일어난다 */
  wires: { net: number; a: [number, number]; b: [number, number] }[];
  /** 선 셋 이상이 만나는 점 */
  dots: { net: number; x: number; y: number }[];
  labels: LayoutLabel[];
  /** 선 대신 이름표로 이은 넷 */
  labeled: number[];
  /** 선 찾기에 쓴 일의 양(둘러본 칸의 수) */
  work: number;
  bounds: Box;
}
export const SCH_BUDGET: number;
export const SCH_FAR: number;
export const SCH_MANY_PINS: number;
export function schLayout(circuit: LayoutInput, opts?: { route?: boolean; budget?: number }): Layout;
export function schPartTexts(part: { ref: string; kind: string; value?: string }, s: { pins: PlacedPin[]; body: Box }): Text[];
