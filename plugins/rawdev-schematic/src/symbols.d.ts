// symbols.js 의 타입. 기호와 계산은 symbols.js 에 있다.
export interface SymbolPinDef { n: string; name?: string; side?: string }
/** 그림과 핀을 찾는 데 쓰는 부품의 모양 */
export interface SymbolPart { ref?: string; kind: string; pins?: SymbolPinDef[] }
export interface Box { x0: number; y0: number; x1: number; y1: number }
/** 모양의 조각. ['l', x, y, ...] 꺾은 선, ['p', ...] 닫힌 선, ['g', ...] 칠한 모양, ['c', x, y, r] 원, ['a', x1, y1, x2, y2, r, sweep] 원호 */
export type Piece = [string, ...number[]];
export interface Text { s: string; x: number; y: number; size: number; anchor: 'start' | 'middle' | 'end'; cls: string; up?: boolean; box?: Box }
export interface PlacedPin { n: string; name?: string; x: number; y: number; d: [number, number] }
export interface Placed { pins: PlacedPin[]; box: Box; body: Box; shape: Piece[]; texts: Text[]; boxed?: boolean }

export const SCH_GRID: number;
export const SCH_KINDS: string[];
export const SCH_ALIASES: Record<string, string>;
export const SCH_FIXED: Record<string, { pins: (PlacedPin & { d: [number, number] })[]; box: [number, number, number, number]; shape: Piece[] }>;
export const SCH_OPAMP_ROLES: Record<string, string[]>;
export function schKindName(value: unknown): string | null;
export function schIsBox(kind: string): boolean;
export function schOpampRole(name: unknown): string | null;
export function schPins(part: SymbolPart): SymbolPinDef[];
export function schPinKey(part: SymbolPart, text: string): string | null;
export function schPinLabel(part: SymbolPart, n: string): string;
export function schTextWidth(text: string, size: number): number;
export function schTurn(x: number, y: number, turn: number): [number, number];
export function schPlace(part: SymbolPart, x: number, y: number, turn: number, side: string | null): Placed;
export function schVolts(power: unknown): number | null;
export function schDown(power: unknown): boolean;
export function schPowerShape(x: number, y: number, d: [number, number], text: string, ground: boolean, stem?: number): { shape: Piece[]; texts: Text[]; box: Box };
export function schNetLabel(x: number, y: number, d: [number, number], text: string): { shape: Piece[]; texts: Text[]; box: Box };
export function schLabelAt(p: [number, number], d: [number, number], s: string, size: number, gap: number): Text & { box: Box };
export function schBoxOf(points: [number, number][]): Box;
export function schUnion(a: Box | null, b: Box | null): Box;
