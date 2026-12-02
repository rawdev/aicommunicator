// synth.js 의 타입. 계산은 synth.js 에 있다.
export type Wave = 'sine' | 'square' | 'saw' | 'triangle' | 'noise' | 'harmonics';
export type FilterType = 'lowpass' | 'highpass' | 'bandpass';
export type Shape = 'linear' | 'exp' | 'smooth' | 'hold';
export type CurveName = 'pitch' | 'volume' | 'cutoff';
/** 곡선의 점. t 는 층의 시작에서 잰 초다. shape 은 그 점에서 다음 점까지 변하는 방식이고 없으면 linear 다. */
export type Point = [number, number] | [number, number, Shape];
/** sfxSorted 가 내는 점. 넷째는 원래 차례다. */
export type SortedPoint = [number, number, Shape, number];

export interface SynthEcho {
  delay: number;
  feedback: number;
  mix: number;
}
export interface SynthVibrato {
  rate: number;
  depth: number;
}
export interface SynthFilter {
  type: FilterType;
  cutoff: Point[];
  q?: number;
}
/** 효과음 하나의 소리를 바꾸는 값(record 의 다른 칸은 무시한다). */
export interface SynthSound {
  gain?: number | null;
  echo?: SynthEcho | null;
}
/** 층 하나. id 는 opts.only 로 고를 때만 쓴다. */
export interface SynthLayer {
  id?: string;
  wave: Wave;
  start?: number;
  length: number;
  pitch?: Point[] | null;
  volume?: Point[] | null;
  duty?: number | null;
  harmonics?: number[] | null;
  vibrato?: SynthVibrato | null;
  filter?: SynthFilter | null;
  seed?: number | null;
  mute?: boolean;
}
export interface RenderOptions {
  rate?: number;
  only?: string[];
}

export const SFX_VERSION: number;
export const SFX_RATE: number;
export const SFX_WAVES: readonly Wave[];
export const SFX_FILTERS: readonly FilterType[];
export const SFX_SHAPES: readonly Shape[];
export const SFX_CURVES: readonly CurveName[];
export const SFX_LIMITS: {
  seconds: number;
  layers: number;
  points: number;
  harmonics: number;
  minHz: number;
  maxHz: number;
  echoTail: number;
};
export const SFX_DECLICK: number;

export function sfxSorted(points: readonly Point[] | null | undefined): SortedPoint[];
/** logDomain 이 참이면 높이처럼 로그로 잇는다. 점이 없으면 null 이다. */
export function sfxCurveAt(points: readonly SortedPoint[], t: number, logDomain: boolean): number | null;
export function sfxLayerSpan(layer: SynthLayer): [number, number];
export function sfxEchoTail(echo: SynthEcho | null | undefined): number;
export function sfxLength(sound: SynthSound | null | undefined, layers: readonly SynthLayer[]): number;
export function sfxRender(sound: SynthSound | null | undefined, layers: readonly SynthLayer[], opts?: RenderOptions): Float64Array;
export function sfxInt16(samples: ArrayLike<number>): Int16Array;
export function sfxQuantize(samples: ArrayLike<number>): Float32Array;
export function sfxWav(samples: ArrayLike<number>, rate?: number): Uint8Array;
export function sfxReadWav(bytes: Uint8Array): { rate: number; samples: Float32Array } | null;
/** 칸마다 [가장 작은 값, 가장 큰 값, 제곱 평균의 제곱근]. */
export function sfxPeaks(samples: ArrayLike<number>, from: number, to: number, columns: number): Array<[number, number, number]>;
export function sfxPeak(samples: ArrayLike<number>): number;
export function sfxSource(sound: SynthSound | null | undefined, layers: readonly SynthLayer[]): string;
export function sfxDigest(sound: SynthSound | null | undefined, layers: readonly SynthLayer[]): string;
