// 상태에서 동영상 편집을 한 번 정리해 둔다(docs/ko/plugins/video.md 4절). 원본, 줄(아래에서 위 차례), 클립, 키프레임, 효과, 장면 전환,
// 표시, 정지 장면, 장면 요청, 완성 mp4 를 찾기 쉬운 모양으로 두고, 합성 계산(compose.js)에 넣을 작업(cp)과 그 색인(ix)도 만든다.
// 읽기, 선택 설명, 출력, 조작의 요약이 모두 이것을 쓴다. 호출마다 새로 만들고 전역에 두지 않는다.
import { sortKey, type StateSnapshot } from '@aic/plugin-sdk';
import type { RecordValue } from '@aic/protocol';
import { vcPrepare, vcRenderDigest, vcTimelineLength, type ComposeIndex, type ComposeProject, type Crop, type Ease, type EffectKind, type Fit, type Region, type SourceKind, type SourceMeta, type TextStyle, type TrackKind, type TransitionKind } from './compose.js';
import { DEFAULT_PROJECT } from './values.ts';

export interface ProjectContent { name: string; width: number; height: number; fps: number; background: string }
export interface SourceContent { file: string; name: string; kind: SourceKind; meta: SourceMeta | null; order: string }
export interface TrackContent { kind: TrackKind; name: string; order: string; hidden: boolean; muted: boolean; volume: number }
export interface TransformContent { x: number | null; y: number | null; scale: number; rotate: number; opacity: number; crop: Crop; fit: Fit }
export interface ClipContent {
  track: string;
  source: string | null;
  start: number;
  in: number;
  out: number;
  speed: number;
  reverse: boolean;
  freeze: number | null;
  transform: TransformContent;
  volume: number;
  muted: boolean;
  fadeIn: number;
  fadeOut: number;
  text: TextStyle | null;
}
export interface KeyContent { target: string; prop: string; t: number; value: unknown; ease: Ease }
export interface EffectContent { clip: string; kind: EffectKind; amount: number; region: Region | null; order: string }
export interface TransitionContent { before: string; after: string; kind: TransitionKind; length: number }
export interface MarkContent { name: string; from: number; to: number | null; note: string }
export interface FrameContent {
  file: string;
  /** 원본의 장면이면 원본 id, 완성 영상의 장면이면 null. */
  source: string | null;
  /** 원본의 시각, 또는 완성 영상의 시각. */
  at: number;
  /** 완성 영상의 장면이면 그때의 한 순간 지문(vcMomentDigest). */
  digest: string | null;
  why: 'auto' | 'want' | 'selection';
  /** 가리킨 영역을 그려 넣었으면 그 모양. */
  region: unknown | null;
  width: number;
  height: number;
}
export interface WantContent { source: string | null; at: number; note: string }
/** 완성 mp4(4.11절, 하나). digest 는 만들 때의 편집 지문(vcRenderDigest)이고, audio 는 소리의 형식이다(AI 가 만든 파일에서 모르면 null). */
export interface RenderContent {
  file: string;
  digest: string;
  by: 'screen' | 'ai';
  width: number;
  height: number;
  fps: number;
  duration: number;
  audio: 'aac' | 'opus' | 'none' | null;
}

export interface Node<C> { id: string; c: C }

export interface Model {
  project: Node<ProjectContent> | null;
  p: ProjectContent;
  sources: Node<SourceContent>[];
  sourceById: Map<string, Node<SourceContent>>;
  /** 아래(먼저 그림)에서 위 차례. */
  tracks: Node<TrackContent>[];
  trackById: Map<string, Node<TrackContent>>;
  /** 줄 차례, 시작 차례. */
  clips: Node<ClipContent>[];
  clipById: Map<string, Node<ClipContent>>;
  clipsByTrack: Map<string, Node<ClipContent>[]>;
  keyById: Map<string, Node<KeyContent>>;
  /** 대상 id 에서 속성마다 시각 차례의 키프레임. */
  keysByTarget: Map<string, Map<string, Node<KeyContent>[]>>;
  effectById: Map<string, Node<EffectContent>>;
  effectsByClip: Map<string, Node<EffectContent>[]>;
  transitions: Node<TransitionContent>[];
  transitionById: Map<string, Node<TransitionContent>>;
  marks: Node<MarkContent>[];
  markById: Map<string, Node<MarkContent>>;
  frames: Node<FrameContent>[];
  frameById: Map<string, Node<FrameContent>>;
  /** 원본 id 에서 시각 차례의 정지 장면. */
  framesBySource: Map<string, Node<FrameContent>[]>;
  /** 완성 영상의 정지 장면(시각 차례). */
  timelineFrames: Node<FrameContent>[];
  wants: Node<WantContent>[];
  wantById: Map<string, Node<WantContent>>;
  /** 완성 mp4 의 record(없으면 null). */
  render: Node<RenderContent> | null;
  cp: ComposeProject;
  ix: ComposeIndex;
  length: number;
}

const idNumber = (id: string) => Number(id.replace(/\D/g, '')) || 0;
export const byIdNumber = (a: { id: string }, b: { id: string }) => idNumber(a.id) - idNumber(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const all = (s: StateSnapshot, type: string) => Object.values(s.records).filter((r) => r.type === type);
export const keyOf = (r: { id: string; content: unknown }) => sortKey((r.content as { order: string }).order, r.id);
export const byKey = (a: { id: string; content: unknown }, b: { id: string; content: unknown }) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);
const node = <C>(r: RecordValue): Node<C> => ({ id: r.id, c: r.content as C });

export function buildModel(s: StateSnapshot): Model {
  const projectRec = all(s, 'project').sort(byIdNumber)[0];
  const project = projectRec ? node<ProjectContent>(projectRec) : null;
  const p: ProjectContent = { ...DEFAULT_PROJECT, ...(project?.c ?? {}) };
  const sources = all(s, 'source').sort(byKey).map((r) => node<SourceContent>(r));
  const sourceById = new Map(sources.map((n) => [n.id, n]));
  const tracks = all(s, 'track').sort(byKey).map((r) => node<TrackContent>(r));
  const trackById = new Map(tracks.map((n) => [n.id, n]));
  const trackIndex = new Map(tracks.map((n, i) => [n.id, i]));
  const clips = all(s, 'clip')
    .map((r) => node<ClipContent>(r))
    .sort((a, b) => (trackIndex.get(a.c.track) ?? -1) - (trackIndex.get(b.c.track) ?? -1) || a.c.start - b.c.start || byIdNumber(a, b));
  const clipById = new Map(clips.map((n) => [n.id, n]));
  const clipsByTrack = new Map<string, Node<ClipContent>[]>(tracks.map((t) => [t.id, []]));
  for (const c of clips) clipsByTrack.get(c.c.track)?.push(c);
  const keyById = new Map<string, Node<KeyContent>>();
  const keysByTarget = new Map<string, Map<string, Node<KeyContent>[]>>();
  for (const r of all(s, 'key')) {
    const k = node<KeyContent>(r);
    keyById.set(k.id, k);
    const byProp = keysByTarget.get(k.c.target) ?? new Map<string, Node<KeyContent>[]>();
    keysByTarget.set(k.c.target, byProp);
    byProp.set(k.c.prop, [...(byProp.get(k.c.prop) ?? []), k]);
  }
  for (const byProp of keysByTarget.values()) for (const list of byProp.values()) list.sort((a, b) => a.c.t - b.c.t || byIdNumber(a, b));
  const effectById = new Map<string, Node<EffectContent>>();
  const effectsByClip = new Map<string, Node<EffectContent>[]>();
  for (const r of all(s, 'effect').sort(byKey)) {
    const e = node<EffectContent>(r);
    effectById.set(e.id, e);
    effectsByClip.set(e.c.clip, [...(effectsByClip.get(e.c.clip) ?? []), e]);
  }
  const transitions = all(s, 'transition').sort(byIdNumber).map((r) => node<TransitionContent>(r));
  const transitionById = new Map(transitions.map((n) => [n.id, n]));
  const marks = all(s, 'mark')
    .map((r) => node<MarkContent>(r))
    .sort((a, b) => a.c.from - b.c.from || (a.c.to ?? a.c.from) - (b.c.to ?? b.c.from) || byIdNumber(a, b));
  const markById = new Map(marks.map((n) => [n.id, n]));
  const frames = all(s, 'frame')
    .map((r) => node<FrameContent>(r))
    .sort((a, b) => a.c.at - b.c.at || byIdNumber(a, b));
  const frameById = new Map(frames.map((n) => [n.id, n]));
  const framesBySource = new Map<string, Node<FrameContent>[]>();
  const timelineFrames: Node<FrameContent>[] = [];
  for (const f of frames) {
    if (f.c.source === null) timelineFrames.push(f);
    else framesBySource.set(f.c.source, [...(framesBySource.get(f.c.source) ?? []), f]);
  }
  const wants = all(s, 'want').sort(byIdNumber).map((r) => node<WantContent>(r));
  const wantById = new Map(wants.map((n) => [n.id, n]));
  const renderRec = all(s, 'render').sort(byIdNumber)[0];
  const render = renderRec ? node<RenderContent>(renderRec) : null;

  const cp: ComposeProject = {
    width: p.width,
    height: p.height,
    fps: p.fps,
    background: p.background,
    sources: Object.fromEntries(sources.map((n) => [n.id, { id: n.id, file: n.c.file, name: n.c.name, kind: n.c.kind, meta: n.c.meta }])),
    tracks: tracks.map((t) => ({ id: t.id, kind: t.c.kind, name: t.c.name, hidden: t.c.hidden, muted: t.c.muted, volume: t.c.volume })),
    clips: clips.filter((c) => trackById.has(c.c.track)).map((c) => ({ id: c.id, ...c.c })),
    keys: Object.fromEntries(
      [...keysByTarget].map(([target, byProp]) => [target, Object.fromEntries([...byProp].map(([prop, list]) => [prop, list.map((k) => ({ id: k.id, t: k.c.t, value: k.c.value, ease: k.c.ease }))]))]),
    ),
    effects: Object.fromEntries([...effectsByClip].map(([clip, list]) => [clip, list.map((e) => ({ id: e.id, kind: e.c.kind, amount: e.c.amount, region: e.c.region }))])),
    transitions: transitions.map((t) => ({ id: t.id, ...t.c })),
  };
  const ix = vcPrepare(cp);
  return {
    project, p, sources, sourceById, tracks, trackById, clips, clipById, clipsByTrack, keyById, keysByTarget, effectById, effectsByClip,
    transitions, transitionById, marks, markById, frames, frameById, framesBySource, timelineFrames, wants, wantById, render, cp, ix, length: vcTimelineLength(cp),
  };
}

const digests = new WeakMap<Model, string>();
/** 지금 편집의 완성 mp4 지문(vcRenderDigest). 편집 전체를 글로 적어 구하므로 쓸 때만 구하고 모델마다 한 번만 구한다. */
export function renderDigest(m: Model): string {
  let d = digests.get(m);
  if (d === undefined) {
    d = vcRenderDigest(m.cp);
    digests.set(m, d);
  }
  return d;
}

/** 원본의 이름과 id. */
export const sourceLabel = (m: Model, id: string | null) => {
  if (!id) return 'none';
  const n = m.sourceById.get(id);
  return n ? `${id} ${JSON.stringify(n.c.name)}` : id;
};
/** 클립의 짧은 이름. 글자 클립은 글의 앞부분이다. */
export const clipLabel = (m: Model, id: string) => {
  const c = m.clipById.get(id);
  if (!c) return id;
  if (!c.c.source) {
    const v = c.c.text?.value ?? '';
    return `${id} text ${JSON.stringify(v.length > 30 ? `${v.slice(0, 30)}...` : v)}`;
  }
  return `${id} (${sourceLabel(m, c.c.source)})`;
};
export const trackLabel = (m: Model, id: string) => {
  const t = m.trackById.get(id);
  return t ? `${id} ${t.c.kind} ${JSON.stringify(t.c.name)}` : id;
};

/** 원본 위에서 시각 at 에 가장 가까운 정지 장면과 떨어진 정도. */
export function nearestFrame(m: Model, source: string, at: number): { frame: Node<FrameContent>; gap: number } | null {
  const list = m.framesBySource.get(source);
  if (!list || !list.length) return null;
  let lo = 0;
  let hi = list.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (list[mid].c.at <= at) lo = mid;
    else hi = mid;
  }
  const a = list[lo];
  const b = list[hi];
  const best = Math.abs(a.c.at - at) <= Math.abs(b.c.at - at) ? a : b;
  return { frame: best, gap: Math.abs(best.c.at - at) };
}
