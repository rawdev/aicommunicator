// 같은 저장소의 packages/plugin-video/src/mp4.d.ts 를 그대로 복사했다(MIT).
// mp4.js 의 타입. 읽기와 쓰기는 mp4.js 에 있다.
export interface Mp4Track {
  id: number;
  kind: 'video' | 'audio' | 'other';
  handler: string;
  type: string | null;
  /** WebCodecs 의 codec 글. 모르는 형식이면 null. */
  codec: string | null;
  description: Uint8Array | null;
  /** 색 설명의 번호(colr 상자, 없으면 H.264 SPS 의 VUI). 적혀 있지 않으면 null. */
  color: Mp4Color | null;
  width: number;
  height: number;
  channels: number;
  sampleRate: number;
  timescale: number;
  /** 편집 목록(elst)이 옮긴 시각(초). pts 에 이미 더했다. */
  shift: number;
  count: number;
  offset: Float64Array;
  size: Uint32Array;
  dts: Float64Array;
  cts: Float64Array;
  dur: Float64Array;
  /** 보이는 시각(초). */
  pts: Float64Array;
  key: Uint8Array;
  keys: Int32Array;
  duration: number;
}
/** 색 설명의 번호(ISO/IEC 23091-2). 2 는 정하지 않음이다. */
export interface Mp4Color { primaries: number; transfer: number; matrix: number; fullRange: boolean }
export interface Mp4File { duration: number; timescale: number; tracks: Mp4Track[] }
export interface Mp4Presentation { order: Int32Array; times: Float64Array }
export interface Mp4Muxer {
  setVideoConfig(description: ArrayBufferLike | ArrayBufferView | null | undefined, color?: { primaries?: string | null; transfer?: string | null; matrix?: string | null; fullRange?: boolean | null } | null): void;
  setAudioConfig(description: ArrayBufferLike | ArrayBufferView | null | undefined): void;
  addVideo(bytes: Uint8Array, key: boolean, frame: number): void;
  addAudio(bytes: Uint8Array, frames: number): void;
  readonly bytes: number;
  readonly videoCount: number;
  readonly audioCount: number;
  finish(): Blob;
}

export const MP4_MAX_MOOV: number;
export const MP4_READ_SPAN: number;
export const MP4_PART: number;
export function mp4Open(blob: Blob): Promise<Mp4File>;
export function mp4Presentation(track: Mp4Track): Mp4Presentation;
export function mp4SampleAt(pres: Mp4Presentation, t: number): number;
export function mp4KeyBefore(track: Mp4Track, i: number): number;
export function mp4ReadSamples(blob: Blob, track: Mp4Track, from: number, to: number): Promise<Uint8Array[]>;
export function mp4AnnexB(u: Uint8Array): Uint8Array[];
export function mp4IsAnnexB(u: Uint8Array): boolean;
export function mp4Avcc(nals: Uint8Array[]): Uint8Array;
export function mp4AvcC(sps: Uint8Array, pps: Uint8Array): Uint8Array;
export function mp4Muxer(opts: { video: { width: number; height: number; fps: number }; audio: null | { codec: 'aac' | 'opus'; sampleRate: number; channels: number; bitrate?: number } }): Mp4Muxer;
export function mp4AacConfig(sampleRate: number, channels: number): Uint8Array;
export function mp4AacObjectType(asc: Uint8Array | null): number;
export function mp4Kids(u: Uint8Array, from: number, to: number): Array<{ type: string; at: number; body: number; end: number }>;
export function mp4SpsColor(sps: Uint8Array): Mp4Color | null;
export function mp4ColorInit(c: Mp4Color | null): { primaries?: string; transfer?: string; matrix?: string; fullRange: boolean } | null;
export function mp4Box(type: string, ...parts: Array<Uint8Array | number[]>): Uint8Array;
