// 상태에서 효과음 목록을 한 번 정리해 둔다. 효과음(sound)은 목록의 차례로, 층(layer)은 효과음마다 차례로, 이름 붙은 시간(mark)은
// 효과음마다 시각 차례로 둔다. 효과음마다 길이와 지문(sfxDigest)도 구한다. 둘 다 소리를 만들지 않고 합성 값만으로 구한다.
// 읽기, 선택 설명, 출력이 모두 이것을 쓴다. 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot } from '@aic/plugin-sdk';
import { sfxDigest, sfxLength, type FilterType, type Point, type SynthEcho, type SynthLayer, type SynthSound, type SynthVibrato, type Wave } from './synth.js';

export interface WavRef {
  /** 화면이 올린 작업의 파일 id(file-7). */
  file: string;
  /** 그 WAV 를 만들 때의 sfxDigest. 지금 지문과 다르면 옛 소리다. */
  digest: string;
}

export interface SoundContent {
  name: string;
  order: string;
  gain: number;
  echo: SynthEcho | null;
  wav: WavRef | null;
}

export interface FilterContent {
  type: FilterType;
  cutoff: Point[];
  q: number;
}

export interface LayerContent {
  sound: string;
  name: string;
  order: string;
  wave: Wave;
  start: number;
  length: number;
  pitch: Point[];
  volume: Point[];
  duty: number;
  harmonics: number[] | null;
  vibrato: SynthVibrato | null;
  filter: FilterContent | null;
  seed: number;
  mute: boolean;
}

export interface MarkContent {
  sound: string;
  name: string;
  from: number;
  /** null 이면 한 순간이다. */
  to: number | null;
}

export interface LayerNode {
  id: string;
  c: LayerContent;
}
export interface MarkNode {
  id: string;
  c: MarkContent;
}
export interface SoundNode {
  id: string;
  c: SoundContent;
  /** 효과음 안의 차례대로. */
  layers: LayerNode[];
  /** 시작 시각, 끝 시각, id 의 차례대로. */
  marks: MarkNode[];
  /** sfxLength. 끈 층은 넣지 않는다. */
  length: number;
  /** sfxDigest. */
  digest: string;
}

export interface Model {
  sounds: SoundNode[];
  byId: Map<string, SoundNode>;
  layerById: Map<string, { layer: LayerNode; sound: SoundNode }>;
  markById: Map<string, { mark: MarkNode; sound: SoundNode }>;
}

const idNumber = (id: string) => Number(id.replace(/\D/g, ''));
export const byIdNumber = (a: { id: string }, b: { id: string }) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const all = (s: StateSnapshot, type: string) => Object.values(s.records).filter((r) => r.type === type);
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);

/** 계산(synth.js)에 넣는 효과음 값. */
export const synthSound = (c: SoundContent): SynthSound => ({ gain: c.gain, echo: c.echo });

/** 계산에 넣는 층 값. id 는 한 층만 그릴 때(opts.only) 쓴다. */
export const synthLayer = (n: LayerNode): SynthLayer => ({
  id: n.id,
  wave: n.c.wave,
  start: n.c.start,
  length: n.c.length,
  pitch: n.c.pitch,
  volume: n.c.volume,
  duty: n.c.duty,
  harmonics: n.c.harmonics,
  vibrato: n.c.vibrato,
  filter: n.c.filter,
  seed: n.c.seed,
  mute: n.c.mute,
});

const markOrder = (a: MarkNode, b: MarkNode) => a.c.from - b.c.from || (a.c.to ?? a.c.from) - (b.c.to ?? b.c.from) || byIdNumber(a, b);

export function buildModel(s: StateSnapshot): Model {
  const sounds: SoundNode[] = all(s, 'sound')
    .sort(byKey)
    .map((r) => ({ id: r.id, c: r.content as SoundContent, layers: [], marks: [], length: 0, digest: '' }));
  const byId = new Map(sounds.map((n) => [n.id, n]));
  const layerById = new Map<string, { layer: LayerNode; sound: SoundNode }>();
  const markById = new Map<string, { mark: MarkNode; sound: SoundNode }>();
  for (const r of all(s, 'layer').sort(byKey)) {
    const sound = byId.get((r.content as LayerContent).sound);
    if (!sound) continue;
    const layer = { id: r.id, c: r.content as LayerContent };
    sound.layers.push(layer);
    layerById.set(r.id, { layer, sound });
  }
  for (const r of all(s, 'mark')) {
    const sound = byId.get((r.content as MarkContent).sound);
    if (!sound) continue;
    const mark = { id: r.id, c: r.content as MarkContent };
    sound.marks.push(mark);
    markById.set(r.id, { mark, sound });
  }
  for (const n of sounds) {
    n.marks.sort(markOrder);
    const layers = n.layers.map(synthLayer);
    n.length = sfxLength(synthSound(n.c), layers);
    n.digest = sfxDigest(synthSound(n.c), layers);
  }
  return { sounds, byId, layerById, markById };
}
