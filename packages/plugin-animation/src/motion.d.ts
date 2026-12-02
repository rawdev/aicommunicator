// motion.js 의 타입. 계산은 motion.js 에 있다.
export type Prop = 'move' | 'rotate' | 'scale' | 'opacity' | 'fill' | 'stroke';
export type Ease = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';
export type KeyValue = number | [number, number] | string;
/** 한 속성의 키프레임 하나(시각 차례로 둔다). */
export interface TrackKey {
  id: string;
  t: number;
  value: KeyValue;
  ease: Ease;
}
export type Tracks = Partial<Record<Prop, TrackKey[]>>;
export interface MotionPart {
  place: { move: [number, number]; rotate: number; scale: [number, number]; pivot: [number, number] | null };
  opacity: number;
  fill?: string | null;
  stroke?: string | null;
}
/** 부품의 한 순간의 상태. */
export interface MotionState {
  move: [number, number];
  rotate: number;
  scale: [number, number];
  pivot: [number, number] | null;
  opacity: number;
  fill: string | null;
  stroke: string | null;
}
export type Mat = [number, number, number, number, number, number];

export const MO_PROPS: readonly Prop[];
export const MO_EASES: readonly Ease[];
export const MO_BEZIER: Record<string, [number, number, number, number]>;
export function moEase(name: string, u: number): number;
export function moRgb(c: string): [number, number, number];
export function moHex(rgb: number[]): string;
export function moMix(prop: Prop, a: KeyValue, b: KeyValue, e: number): KeyValue;
export function moValueAt(prop: Prop, keys: readonly TrackKey[] | undefined, t: number): KeyValue | undefined;
export function moStateAt(part: MotionPart, tracks: Tracks | undefined, t: number): MotionState;
export function moMatrix(st: MotionState): Mat;
export function moMul(m: Mat, k: Mat): Mat;
