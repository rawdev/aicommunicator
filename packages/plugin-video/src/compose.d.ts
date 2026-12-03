// compose.js 의 타입. 계산은 compose.js 에 있다.
export type Ease = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold';
export type EffectKind = 'brightness' | 'contrast' | 'saturation' | 'blur' | 'mosaic' | 'grayscale';
export type TransitionKind = 'crossfade' | 'fade-black' | 'fade-white' | 'slide-left' | 'slide-right' | 'slide-up' | 'slide-down' | 'wipe-left' | 'wipe-right';
export type Fit = 'contain' | 'cover' | 'none';
export type SourceKind = 'video' | 'image' | 'audio';
export type TrackKind = 'video' | 'text' | 'audio';

export interface Crop { left: number; top: number; right: number; bottom: number }
/** 효과의 영역. 완성 화면의 픽셀이다. */
export interface Region { shape: 'rect' | 'ellipse'; x: number; y: number; w: number; h: number }
export interface SourceMeta { duration: number | null; width: number | null; height: number | null; fps: number | null; hasAudio: boolean | null }
export interface CpSource { id: string; file: string; name: string; kind: SourceKind; meta: SourceMeta | null }
export interface CpTrack { id: string; kind: TrackKind; name: string; hidden: boolean; muted: boolean; volume: number }
export interface Transform { x: number | null; y: number | null; scale: number; rotate: number; opacity: number; crop: Crop; fit: Fit }
export interface TextStyle {
  value: string;
  font: string;
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  stroke: { color: string; width: number } | null;
  shadow: { color: string; blur: number; x: number; y: number } | null;
  box: { color: string; padding: number } | null;
  align: 'left' | 'center' | 'right';
  width: number | null;
}
export interface CpClip {
  id: string;
  track: string;
  source: string | null;
  start: number;
  in: number;
  out: number;
  speed: number;
  reverse: boolean;
  freeze: number | null;
  transform: Transform;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  text: TextStyle | null;
}
export interface CpKey { id: string; t: number; value: unknown; ease: Ease }
export interface CpEffect { id: string; kind: EffectKind; amount: number; region: Region | null }
export interface CpTransition { id: string; before: string; after: string; kind: TransitionKind; length: number }
/** 합성할 작업. tracks 는 아래(먼저 그림)에서 위 차례, clips 는 아무 차례, keys 는 대상 id 에서 속성마다 시각 차례의 키프레임이다. */
export interface ComposeProject {
  width: number;
  height: number;
  fps: number;
  background: string;
  sources: Record<string, CpSource>;
  tracks: CpTrack[];
  clips: CpClip[];
  keys: Record<string, Record<string, CpKey[]>>;
  effects: Record<string, CpEffect[]>;
  transitions: CpTransition[];
}

export interface ComposeIndex {
  byTrack: Map<string, CpClip[]>;
  clipById: Map<string, CpClip>;
  tin: Map<string, CpTransition>;
  tout: Map<string, CpTransition>;
  half: Map<string, number>;
  inactive: Array<{ id: string; why: string }>;
}

export interface SceneItem {
  type: 'media' | 'text';
  clip: string;
  track: string;
  u: number;
  x: number;
  y: number;
  scale: number;
  rotate: number;
  opacity: number;
  transition: { id: string; kind: TransitionKind; role: 'in' | 'out'; p: number } | null;
  offset: { x: number; y: number };
  wipe: { x: number; y: number; w: number; h: number } | null;
  tint: { color: string; amount: number } | null;
  effects: Array<{ id: string; kind: EffectKind; amount: number; region: Region | null }>;
  text?: TextStyle & { width: number };
  source?: string;
  file?: string | null;
  sourceKind?: SourceKind | null;
  time?: number | null;
  held?: boolean;
  crop?: Crop;
  fit?: Fit;
  srcW?: number;
  srcH?: number;
  sizeKnown?: boolean;
  w?: number;
  h?: number;
}
export interface Scene { t: number; frame: number; width: number; height: number; background: string; items: SceneItem[] }
export interface AudioItem { clip: string; track: string; source: string; time: number; speed: number; volume: number }

export const VC_VERSION: number;
export const VC_EASES: readonly Ease[];
export const VC_BEZIER: Record<string, [number, number, number, number]>;
export const VC_CLIP_PROPS: readonly string[];
export const VC_EFFECT_PROPS: readonly string[];
export const VC_EFFECTS: readonly EffectKind[];
export const VC_TRANSITIONS: readonly TransitionKind[];
export const VC_FITS: readonly Fit[];
export const VC_SHAPES: readonly ('rect' | 'ellipse')[];
export const VC_TOUCH: number;
export const VC_LINE: number;
export const VC_CHAR: number;

export function vcR3(v: number): number;
export function vcR4(v: number): number;
export function vcEase(name: string, u: number): number;
export function vcMix(prop: string, a: any, b: any, e: number): any;
export function vcValueAt(prop: string, keys: Array<{ t: number; value: any; ease: string }> | undefined, t: number): any;
export function vcFrameOf(t: number, fps: number): number;
export function vcFrameTime(k: number, fps: number): number;
export function vcSnap(t: number, fps: number): number;
export function vcTimecode(t: number, fps: number): string;
export function vcClipLength(c: { in: number; out: number; speed: number }): number;
export function vcClipEnd(c: { start: number; in: number; out: number; speed: number }): number;
export function vcTimelineLength(cp: ComposeProject): number;
export function vcSourceSpan(cp: ComposeProject, clip: CpClip): { lo: number; hi: number; fps: number | null; known: boolean } | null;
export function vcSourceTime(cp: ComposeProject, clip: CpClip, u: number): { time: number | null; raw: number | null; held: boolean };
export function vcFade(clip: CpClip, u: number, len: number): number;
export function vcTransitionProblem(tr: CpTransition, a: CpClip | undefined, b: CpClip | undefined): string | null;
export function vcPrepare(cp: ComposeProject): ComposeIndex;
export function vcVisible(clip: CpClip, t: number, ix: ComposeIndex): { u: number; len: number; tr: { id: string; kind: TransitionKind; role: 'in' | 'out'; p: number } | null } | null;
export function vcTransform(cp: ComposeProject, tf: Partial<Transform> | null | undefined): Transform & { x: number; y: number };
export function vcTextStyle(cp: ComposeProject, s: Partial<TextStyle> | null | undefined): TextStyle & { width: number };
export function vcTransitionLook(tr: { kind: TransitionKind; role: 'in' | 'out'; p: number }, W: number, H: number): { show: boolean; offset: { x: number; y: number }; wipe: { x: number; y: number; w: number; h: number } | null; tint: { color: string; amount: number } | null; alpha: number };
export function composeAt(cp: ComposeProject, t: number, ix?: ComposeIndex): Scene;
export function audioAt(cp: ComposeProject, t: number, ix?: ComposeIndex): AudioItem[];
export function vcItemBox(item: SceneItem): { cx: number; cy: number; w: number; h: number; rotate: number };
export function vcToSource(item: SceneItem, x: number, y: number): { fx: number; fy: number; inside: boolean; sx?: number; sy?: number };
export function vcItemAt(scene: Scene, x: number, y: number): SceneItem | null;
export function vcHash(text: string): string;
export function vcSceneDigest(scene: Scene): string;
export function vcMomentDigest(cp: ComposeProject, t: number, ix?: ComposeIndex): string;
export const VC_DIGEST_FIELDS: readonly string[];
export function vcRenderDigest(cp: ComposeProject): string;
export function vcFilter(effects: SceneItem['effects'], scale: number): string;
export function vcWrap(measure: (text: string) => number, text: string, width: number): string[];
export function vcFont(s: TextStyle): string;
export function drawFrame(ctx: unknown, scene: Scene, images: Record<string, unknown> | null, tools?: { scale?: number; canvas?: (w: number, h: number) => unknown; label?: (item: SceneItem) => string }): void;
