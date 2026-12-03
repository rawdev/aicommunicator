// 동영상의 조작(docs/ko/plugins/video.md 5절, 13절). 사람의 화면은 source.add, source.probe, frame.add, want.fill, mark.*, render.set 만 보내고 나머지는
// AI 가 보낸다(막지는 않는다). 조작마다 입력을 엄격하게 보고, 틀리면 AI 가 고칠 수 있게 받는 값을 적어 거절한다.
// 클립을 옮기거나 지울 때 ripple 을 주면 뒤의 클립을 당기거나 민다. 같은 줄의 클립은 겹치지 않는다(장면 전환은 겹침이 아니라 이음매에 둔다).
import { boundAfterOrder, orderBetween, type CallContext, type StateSnapshot } from '@aic/plugin-sdk';
import type { Change, RecordValue } from '@aic/protocol';
import { VC_CLIP_PROPS, VC_EFFECT_PROPS, VC_TOUCH, vcClipEnd, vcClipLength, vcR3, vcR4, type SourceMeta } from './compose.js';
import { buildModel, byIdNumber, clipLabel, keyOf, renderDigest, sourceLabel, trackLabel, type ClipContent, type EffectContent, type FrameContent, type KeyContent, type MarkContent, type Model, type Node, type ProjectContent, type RenderContent, type SourceContent, type TrackContent, type TransformContent, type TransitionContent, type WantContent } from './model.ts';
import {
  AUTO_FRAMES, boolInput, CAPTION_STYLE, colorInput, cropInput, DEFAULT_STYLE, DIGEST, easeInput, EFFECT_RANGE, amountInput, effectKindInput, FILE_ID, fitInput, FRAME_TYPES, got, IMAGE_LENGTH, isObject, keyValueInput,
  many, MAX_BATCH, MAX_CAPTIONS, MAX_FRAMES, MAX_SOURCE_TIME, MAX_TIME, nameInput, noteInput, bodyInput, numInput, onlyKeys, q, regionInput, Reject, RENDER_AUDIO, RENDER_TYPES, sec, STYLE_FIELDS, styleInput, tc, TEXT_LENGTH, timeInput, transitionKindInput, fmt,
} from './values.ts';

type S = StateSnapshot;
export type Out = { changes: Change[]; summary: string };
export type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

const TYPE_WORD: Record<string, string> = { project: 'the project', source: 'a source', track: 'a track', clip: 'a clip', key: 'a keyframe', effect: 'an effect', transition: 'a transition', mark: 'a mark', frame: 'a frame', want: 'a frame request', render: 'the finished mp4 record' };
const PREFIX: Record<string, string> = { project: 'pj', source: 'src', track: 'tk', clip: 'cl', key: 'ky', effect: 'fx', transition: 'tr', mark: 'mk', frame: 'fr', want: 'wt', render: 'rd' };

/** field 는 id 를 받은 입력 칸의 이름이다. types 가 여럿이면 그 가운데 하나다. */
function need(s: S, v: unknown, types: string | string[], field: string): RecordValue {
  const list = Array.isArray(types) ? types : [types];
  const words = list.map((t) => TYPE_WORD[t] ?? t).join(' or ');
  if (typeof v !== 'string' || v === '') throw new Reject('INVALID_INPUT', `${field} needs the id of ${words}. Got: ${got(v)}`);
  const r = s.records[v];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${list.join(' or ')} ${v} given in ${field}. Check the id with read_concept`);
  if (!list.includes(r.type)) throw new Reject('INVALID_INPUT', `${v} given in ${field} is ${TYPE_WORD[r.type] ?? r.type}, not ${words}`);
  return r;
}

/** 한 조작이 바꾸는 record 들. 같은 record 를 여러 번 고치면 하나로 합친다. */
class Edit {
  private out = new Map<string, Change>();
  constructor(private s: S) {}
  get<C>(id: string): C {
    const c = this.out.get(id);
    if (c) return c.after as C;
    return this.s.records[id].content as C;
  }
  has(id: string) { return this.out.has(id); }
  removed(id: string) { const c = this.out.get(id); return Boolean(c && c.after === null); }
  set(id: string, type: string, after: unknown, moved = false) {
    const prev = this.out.get(id);
    if (prev?.prefix) this.out.set(id, { ...prev, after });
    else this.out.set(id, { id, type, after, ...(moved || prev?.moved ? { moved: true } : {}) });
  }
  add(id: string, type: string, after: unknown) { this.out.set(id, { id, type, prefix: PREFIX[type], after }); }
  remove(id: string, type: string) {
    const prev = this.out.get(id);
    if (prev?.prefix) this.out.delete(id);
    else this.out.set(id, { id, type, after: null });
  }
  changes(): Change[] { return [...this.out.values()]; }
}

// --- 차례 ---

const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder((r.content as { order: string }).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? (r.content as { order: string }).order : keyOf(r)) : undefined);
const ordered = (s: S, type: string, except?: string) => Object.values(s.records).filter((r) => r.type === type && r.id !== except).sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
const endOrder = (list: RecordValue[]) => orderBetween(leftKey(list[list.length - 1]), undefined);
const orderAfter = (list: RecordValue[], i: number) => orderBetween(leftKey(list[i]), rightKey(list[i + 1]));
const orderBefore = (list: RecordValue[], i: number) => orderBetween(leftKey(list[i - 1]), rightKey(list[i]));

// --- 시간 ---

const lenOf = (c: { in: number; out: number; speed: number }) => vcClipLength(c);
const endOf = (c: { start: number; in: number; out: number; speed: number }) => vcClipEnd(c);
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 - VC_TOUCH && b0 < a1 - VC_TOUCH;

/** 원본의 길이(초). 그림이나 아직 모르면 null 이다. */
function sourceDuration(src: SourceContent | null): number | null {
  if (!src || src.kind === 'image') return null;
  return src.meta && typeof src.meta.duration === 'number' ? src.meta.duration : null;
}

/** 클립이 쓰는 원본의 남은 장면(장면 전환의 손잡이). 클립 앞쪽(in 앞)과 뒤쪽(out 뒤)에 완성 영상의 초로 남은 만큼. 모르면 null, 끝이 없으면 Infinity. */
function handles(m: Model, c: ClipContent): { head: number | null; tail: number | null } {
  if (!c.source) return { head: Infinity, tail: Infinity };
  const src = m.sourceById.get(c.source)?.c ?? null;
  if (!src || src.kind === 'image' || c.freeze !== null) return { head: Infinity, tail: Infinity };
  const dur = sourceDuration(src);
  if (dur === null) return { head: null, tail: null };
  const before = c.in / c.speed;
  const after = (dur - c.out) / c.speed;
  return c.reverse ? { head: after, tail: before } : { head: before, tail: after };
}

// --- 클립 기본값 ---

export const DEFAULT_TRANSFORM: TransformContent = { x: null, y: null, scale: 1, rotate: 0, opacity: 1, crop: { left: 0, top: 0, right: 0, bottom: 0 }, fit: 'contain' };
const TRANSFORM_FIELDS = ['x', 'y', 'scale', 'rotate', 'opacity', 'crop', 'fit'] as const;
const CLIP_TIME_FIELDS = ['in', 'out', 'length', 'speed', 'reverse', 'freeze'] as const;
const CLIP_SOUND_FIELDS = ['volume', 'muted', 'fadeIn', 'fadeOut'] as const;

function transformInput(input: Record<string, unknown>, base: TransformContent): TransformContent {
  const t: TransformContent = { ...base, crop: { ...base.crop } };
  if (input.x !== undefined) t.x = input.x === null ? null : vcR3(numInput(input.x, 'x (output pixels, the center of the clip; null for the center of the frame)', -20000, 20000));
  if (input.y !== undefined) t.y = input.y === null ? null : vcR3(numInput(input.y, 'y (output pixels, the center of the clip; null for the center of the frame)', -20000, 20000));
  if (input.scale !== undefined) t.scale = vcR4(numInput(input.scale, 'scale (1 is the fitted size)', 0.01, 20));
  if (input.rotate !== undefined) t.rotate = vcR3(numInput(input.rotate, 'rotate (degrees, clockwise)', -3600, 3600));
  if (input.opacity !== undefined) t.opacity = vcR4(numInput(input.opacity, 'opacity', 0, 1));
  if (input.crop !== undefined) t.crop = cropInput(input.crop, base.crop);
  if (input.fit !== undefined) t.fit = fitInput(input.fit);
  return t;
}

// --- 정리하는 도우미 ---

/** 클립을 지울 때 함께 지울 것: 키프레임, 효과와 그 키프레임, 장면 전환. */
function removeClipWith(e: Edit, m: Model, id: string) {
  for (const list of m.keysByTarget.get(id)?.values() ?? []) for (const k of list) e.remove(k.id, 'key');
  for (const fx of m.effectsByClip.get(id) ?? []) {
    for (const list of m.keysByTarget.get(fx.id)?.values() ?? []) for (const k of list) e.remove(k.id, 'key');
    e.remove(fx.id, 'effect');
  }
  for (const tr of m.transitions) if (tr.c.before === id || tr.c.after === id) e.remove(tr.id, 'transition');
  e.remove(id, 'clip');
}

/**
 * 한 줄(또는 모든 줄)에서 from 이후에 시작하는 클립을 delta 초 옮긴다. except 의 클립은 건너뛴다. all 이면 표시도 옮긴다.
 * from 에 걸쳐 있는(먼저 시작해 from 뒤에 끝나는) 다른 줄의 클립은 옮기지 않는다. 옮긴 클립 수를 낸다.
 */
function shift(e: Edit, m: Model, track: string | null, from: number, delta: number, except: Set<string>): number {
  if (Math.abs(delta) < 0.0005) return 0;
  let n = 0;
  for (const c of m.clips) {
    if (except.has(c.id) || e.removed(c.id)) continue;
    if (track !== null && c.c.track !== track) continue;
    const cur = e.get<ClipContent>(c.id);
    if (cur.start < from - VC_TOUCH) continue;
    const start = vcR3(cur.start + delta);
    if (start < -0.0005) throw new Reject('INVALID_STATE', `Moving the later clips by ${sec(delta)} would put ${clipLabel(m, c.id)} before 0s`);
    e.set(c.id, 'clip', { ...cur, start: Math.max(0, start) }, true);
    n += 1;
  }
  if (track === null) {
    for (const mk of m.marks) {
      const cur = e.has(mk.id) ? e.get<MarkContent>(mk.id) : mk.c;
      if (cur.from < from - VC_TOUCH) continue;
      e.set(mk.id, 'mark', { ...cur, from: Math.max(0, vcR3(cur.from + delta)), to: cur.to === null ? null : Math.max(0, vcR3(cur.to + delta)) });
    }
  }
  return n;
}

/** 줄의 [a, b) 와 겹치는 클립(except 빼고, 이 조작에서 고친 값으로). */
function overlapping(e: Edit, m: Model, track: string, a: number, b: number, except: Set<string>): Node<ClipContent>[] {
  return (m.clipsByTrack.get(track) ?? []).filter((c) => {
    if (except.has(c.id) || e.removed(c.id)) return false;
    const cur = e.get<ClipContent>(c.id);
    if (cur.track !== track) return false;
    return overlaps(a, b, cur.start, endOf(cur));
  });
}

/** 줄에서 겹치면 거절한다. 무엇과 겹치는지, 어떻게 고치는지를 적는다. */
function mustFit(e: Edit, m: Model, track: string, a: number, b: number, except: Set<string>, what: string) {
  const hit = overlapping(e, m, track, a, b, except);
  if (!hit.length) return;
  const words = hit.slice(0, 5).map((c) => { const cur = e.get<ClipContent>(c.id); return `${clipLabel(m, c.id)} at ${sec(cur.start)} to ${sec(endOf(cur))}`; }).join(', ');
  const last = (m.clipsByTrack.get(track) ?? []).filter((c) => !except.has(c.id) && !e.removed(c.id)).reduce((x, c) => Math.max(x, endOf(e.get<ClipContent>(c.id))), 0);
  throw new Reject('INVALID_STATE', `${what} (${sec(a)} to ${sec(b)}) would overlap ${words} on track ${trackLabel(m, track)}. Clips on one track cannot overlap. Give ripple: true to push the later clips, use another track, or start at ${sec(last)} (the end of the track)`);
}

/**
 * 키프레임 목록(시각 차례)에서 [lo, hi] 의 값을 정하는 것만 남긴다: 그 안의 키프레임과, 바로 앞의 하나와 바로 뒤의 하나. 사이의 값은 이웃한 두
 * 키프레임과 앞 키프레임의 ease 로 정해지므로, 이렇게 남기면 [lo, hi] 안의 값이 하나도 바뀌지 않는다(ease 가 있는 구간을 잘라도 그대로다).
 */
function keysFor<K extends { c: { t: number } }>(list: K[], lo: number, hi: number): K[] {
  const inside = list.filter((k) => k.c.t >= lo - 0.0005 && k.c.t <= hi + 0.0005);
  const before = list.filter((k) => k.c.t < lo - 0.0005).pop();
  const after = list.find((k) => k.c.t > hi + 0.0005);
  return [...(before ? [before] : []), ...inside, ...(after ? [after] : [])];
}

/** 바뀐 길이를 클립의 키프레임에 맞춘다: 시각을 shiftBy 만큼 옮기고, 새 길이 [0, len] 의 값을 정하지 않는 것은 지운다(남은 부분의 움직임은 그대로다). */
function fitKeys(e: Edit, m: Model, target: string, shiftBy: number, len: number) {
  for (const list of m.keysByTarget.get(target)?.values() ?? []) {
    const moved = list.map((k) => ({ id: k.id, c: { ...k.c, t: vcR3(k.c.t + shiftBy) } }));
    const keep = new Set(keysFor(moved, 0, len).map((k) => k.id));
    for (const k of moved) {
      if (!keep.has(k.id)) e.remove(k.id, 'key');
      else if (Math.abs(shiftBy) > 0.0005) e.set(k.id, 'key', k.c satisfies KeyContent);
    }
  }
}

// --- 원본 ---

function metaInput(v: unknown, kind: SourceContent['kind'], what: string): SourceMeta {
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `${what} is { duration, width, height, fps, hasAudio }. Got: ${got(v)}`);
  onlyKeys(v, ['duration', 'width', 'height', 'fps', 'hasAudio'], what);
  const dim = (k: 'width' | 'height') => (v[k] === undefined || v[k] === null ? null : numInput(v[k], `${what}.${k} (pixels)`, 1, 16384, { integer: true }));
  const meta: SourceMeta = {
    duration: vcR3(numInput(v.duration, `${what}.duration (seconds)`, 0, MAX_SOURCE_TIME, { above: true })),
    width: kind === 'audio' ? null : dim('width'),
    height: kind === 'audio' ? null : dim('height'),
    fps: kind === 'audio' || v.fps === undefined || v.fps === null ? null : vcR3(numInput(v.fps, `${what}.fps`, 1, 240)),
    hasAudio: v.hasAudio === undefined || v.hasAudio === null ? (kind === 'audio' ? true : null) : boolInput(v.hasAudio, `${what}.hasAudio`),
  };
  return meta;
}
const metaWords = (meta: SourceMeta | null, kind: string) => {
  if (!meta) return 'its length and size are not known yet';
  const parts: string[] = [];
  if (meta.duration !== null) parts.push(sec(meta.duration));
  if (meta.width && meta.height) parts.push(`${meta.width}x${meta.height}`);
  if (meta.fps) parts.push(`${fmt(meta.fps)} fps`);
  if (kind === 'video') parts.push(meta.hasAudio === true ? 'with sound' : meta.hasAudio === false ? 'no sound' : 'sound unknown');
  return parts.join(', ');
};

function sourceKindOf(s: S, file: string): SourceContent['kind'] | null {
  const f = s.files?.[file];
  if (!f) return null;
  const type = f.mediaType.split(';')[0].trim().toLowerCase();
  if (f.kind === 'image') return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return null;
}

// --- 줄 ---

const TRACK_WORD: Record<string, string> = { video: 'Video', text: 'Text', audio: 'Audio' };
function newTrackName(m: Model, kind: string, extra: number) {
  const n = m.tracks.filter((t) => t.c.kind === kind).length + 1 + extra;
  return `${TRACK_WORD[kind]} ${n}`;
}

/** 새 줄(맨 위). 같은 조작에서 새로 만든 줄이 이미 있으면 그 위다. */
function addTrack(e: Edit, m: Model, s: S, tid: string, kind: TrackContent['kind'], name: string, after: string | undefined) {
  const list = ordered(s, 'track');
  const order = after !== undefined ? orderBetween(boundAfterOrder(after), undefined) : endOrder(list);
  e.add(tid, 'track', { kind, name, order, hidden: false, muted: false, volume: 1 } satisfies TrackContent);
  return order;
}

/** 원본의 종류에 맞는 첫 줄. 없으면 새로 만든다(그 id 와 만들었는지). */
function trackFor(e: Edit, m: Model, s: S, kind: 'video' | 'audio' | 'text', tid: string): { id: string; made: boolean } {
  const fit = m.tracks.filter((t) => t.c.kind === kind);
  if (fit.length) return { id: kind === 'text' ? fit[fit.length - 1].id : fit[0].id, made: false };
  addTrack(e, m, s, tid, kind, newTrackName(m, kind, 0), undefined);
  return { id: tid, made: true };
}

function checkTrackFits(m: Model, trackId: string, src: SourceContent | null, made: TrackContent['kind'] | null) {
  const kind = made ?? m.trackById.get(trackId)?.c.kind;
  if (!src) {
    if (kind !== 'text') throw new Reject('INVALID_INPUT', `Text clips go on a text track. ${trackLabel(m, trackId)} is a ${kind} track. Leave track out to use the top text track, or make one with track.add { "kind": "text" }`);
    return;
  }
  if (kind === 'text') throw new Reject('INVALID_INPUT', `${trackLabel(m, trackId)} is a text track, so it only holds text clips. Put video and pictures on a video track and sound on an audio track`);
  if (kind === 'video' && src.kind === 'audio') throw new Reject('INVALID_INPUT', `An audio source goes on an audio track, not on video track ${trackLabel(m, trackId)}`);
  if (kind === 'audio' && src.kind === 'image') throw new Reject('INVALID_INPUT', `A picture goes on a video track, not on audio track ${trackLabel(m, trackId)}`);
}

// --- 클립의 시간 입력 ---

/** clip.add 와 clip.update 의 in, out, length, speed, reverse, freeze. base 가 있으면 준 칸만 바꾼다. */
function timingInput(input: Record<string, unknown>, src: SourceContent | null, base: Pick<ClipContent, 'in' | 'out' | 'speed' | 'reverse' | 'freeze'> | null, what: string) {
  const isImage = !src || src.kind === 'image';
  const dur = sourceDuration(src);
  if (input.length !== undefined && input.out !== undefined) throw new Reject('INVALID_INPUT', 'Give out or length, not both. out is a source time; length is seconds on the timeline');
  let speed = base?.speed ?? 1;
  if (input.speed !== undefined) {
    speed = vcR4(numInput(input.speed, 'speed (1 is normal, 2 twice as fast, 0.5 half)', 0.1, 10));
    if (isImage && speed !== 1) throw new Reject('INVALID_INPUT', `speed does not apply to ${src ? 'a picture' : 'a text clip'}. Change length instead`);
  }
  let start = base?.in ?? 0;
  if (input.in !== undefined) {
    start = timeInput(input.in, 'in', MAX_SOURCE_TIME);
    if (isImage && start !== 0) throw new Reject('INVALID_INPUT', `in is always 0 for ${src ? 'a picture' : 'a text clip'}; give length`);
  }
  let end: number | null = base ? base.out : null;
  if (input.length !== undefined) end = vcR3(start + numInput(input.length, 'length (seconds on the timeline)', 0, MAX_TIME, { above: true }) * speed);
  else if (input.out !== undefined) end = timeInput(input.out, 'out', MAX_SOURCE_TIME);
  else if (base && input.speed !== undefined && !isImage) end = base.out;
  if (end === null) {
    if (src && src.kind === 'image') end = IMAGE_LENGTH;
    else if (dur !== null) end = dur;
    else throw new Reject('INVALID_STATE', `The length of ${src ? JSON.stringify(src.name) : 'this source'} is not known yet (the screen reads it when the person opens the work). Give out (a source time) or length (timeline seconds)`);
  }
  if (!(end > start + 0.0005)) throw new Reject('INVALID_INPUT', `out (${sec(end)}) must be later than in (${sec(start)})`);
  if (dur !== null && end > dur + 0.002) throw new Reject('INVALID_INPUT', `out (${sec(end)}) is after the end of the source (${sec(dur)}). Use out up to ${sec(dur)}`);
  const reverse = input.reverse === undefined ? (base?.reverse ?? false) : boolInput(input.reverse, 'reverse');
  if (reverse && isImage) throw new Reject('INVALID_INPUT', 'reverse only applies to video and sound');
  let freeze = base?.freeze ?? null;
  if (input.freeze !== undefined) {
    freeze = input.freeze === null ? null : timeInput(input.freeze, 'freeze (a source time to hold)', MAX_SOURCE_TIME);
    if (freeze !== null && (isImage || src?.kind === 'audio')) throw new Reject('INVALID_INPUT', 'freeze only applies to video: it holds one source frame');
    if (freeze !== null && dur !== null && freeze > dur) throw new Reject('INVALID_INPUT', `freeze (${sec(freeze)}) is after the end of the source (${sec(dur)})`);
  }
  if (lenOf({ in: start, out: end, speed }) > MAX_TIME) throw new Reject('INVALID_INPUT', `${what} would be longer than ${sec(MAX_TIME)}`);
  return { in: start, out: vcR3(end), speed, reverse, freeze };
}

function fadesInput(input: Record<string, unknown>, base: { fadeIn: number; fadeOut: number }, len: number) {
  const fadeIn = input.fadeIn === undefined ? base.fadeIn : vcR3(numInput(input.fadeIn, 'fadeIn (seconds)', 0, 60));
  const fadeOut = input.fadeOut === undefined ? base.fadeOut : vcR3(numInput(input.fadeOut, 'fadeOut (seconds)', 0, 60));
  if (fadeIn + fadeOut > len + 0.0005) throw new Reject('INVALID_INPUT', `fadeIn (${sec(fadeIn)}) and fadeOut (${sec(fadeOut)}) together are longer than the clip (${sec(len)})`);
  return { fadeIn, fadeOut };
}

/** ripple 입력: true 나 "track" 은 그 줄, "all" 은 모든 줄과 표시, 없거나 false 는 옮기지 않는다. */
function rippleInput(v: unknown): 'track' | 'all' | null {
  if (v === undefined || v === false) return null;
  if (v === true || v === 'track') return 'track';
  if (v === 'all') return 'all';
  throw new Reject('INVALID_INPUT', `ripple is true (or "track") to move the later clips on the same track, "all" to move later clips on every track and the marks, or false. Got: ${got(v)}`);
}

const idList = (v: unknown, field: string, max = MAX_BATCH): string[] => {
  if (!Array.isArray(v) || v.length === 0 || v.length > max || !v.every((x) => typeof x === 'string' && x !== '')) throw new Reject('INVALID_INPUT', `${field} is a list of 1 to ${max} ids. Got: ${got(v)}`);
  return [...new Set(v as string[])];
};

/** 줄 끝의 시각. */
const trackEnd = (e: Edit, m: Model, track: string) => (m.clipsByTrack.get(track) ?? []).filter((c) => !e.removed(c.id)).reduce((x, c) => Math.max(x, endOf(e.get<ClipContent>(c.id))), 0);

/** 새 클립의 자리를 잡는다. ripple 이면 그 시각 뒤의 클립을 민다(그 시각에 걸쳐 있는 클립이 있으면 거절). */
function placeClip(e: Edit, m: Model, track: string, start: number, len: number, ripple: 'track' | 'all' | null, what: string): string {
  if (ripple) {
    const across = overlapping(e, m, track, start, start + 0.0001, new Set()).filter((c) => e.get<ClipContent>(c.id).start < start - VC_TOUCH);
    if (across.length) throw new Reject('INVALID_STATE', `${sec(start)} falls inside ${clipLabel(m, across[0].id)}, so ripple cannot push it. Split it there first with clip.split { "clip": "${across[0].id}", "at": ${fmt(start)} }, or start at its end (${sec(endOf(e.get<ClipContent>(across[0].id)))})`);
    const n = shift(e, m, ripple === 'all' ? null : track, start, len, new Set());
    return n ? `, pushing ${many(n, 'later clip')} by ${sec(len)}` : '';
  }
  mustFit(e, m, track, start, start + len, new Set(), what);
  return '';
}

// --- 키프레임 ---

const PROP_HELP = 'x, y (output pixels, the center), scale, rotate (degrees), opacity (0 to 1), crop ({ left, top, right, bottom } source pixels), volume (0 to 4)';
const EFFECT_PROP_HELP = 'amount, region ({ shape, x, y, w, h } output pixels)';
const valueWords = (prop: string, v: unknown) => (typeof v === 'number' ? fmt(v) : JSON.stringify(v));

/** key.set 의 대상과 그 클립(효과면 효과가 걸린 클립). */
function keyTarget(s: S, m: Model, v: unknown): { r: RecordValue; clip: Node<ClipContent>; props: readonly string[] } {
  const r = need(s, v, ['clip', 'effect'], 'target');
  if (r.type === 'clip') {
    const clip = m.clipById.get(r.id)!;
    const props = clip.c.source ? VC_CLIP_PROPS : VC_CLIP_PROPS.filter((p) => p !== 'crop' && p !== 'volume');
    return { r, clip, props };
  }
  const fx = r.content as EffectContent;
  const clip = m.clipById.get(fx.clip);
  if (!clip) throw new Reject('INVALID_STATE', `Effect ${r.id} belongs to clip ${fx.clip}, which is gone`);
  return { r, clip, props: VC_EFFECT_PROPS };
}

/** 키프레임의 값. 효과의 세기(amount)는 효과의 종류마다 받는 범위가 다르다. */
function keyValue(target: RecordValue | undefined, prop: string, v: unknown): unknown {
  if (prop === 'amount') {
    if (!target || target.type !== 'effect') throw new Reject('INVALID_INPUT', 'amount is a property of an effect');
    return amountInput((target.content as EffectContent).kind, v);
  }
  return keyValueInput(prop, v);
}

/** key.set 과 key.update 의 시각. at 은 클립 안의 초, time 은 완성 영상의 초다. */
function keyTime(input: Record<string, unknown>, clip: Node<ClipContent>, m: Model): number {
  const len = lenOf(clip.c);
  if (input.at !== undefined && input.time !== undefined) throw new Reject('INVALID_INPUT', 'Give at (seconds from the clip start) or time (seconds on the timeline), not both');
  let t: number;
  if (input.time !== undefined) {
    const tl = timeInput(input.time, 'time');
    t = vcR3(tl - clip.c.start);
  } else if (input.at !== undefined) t = timeInput(input.at, 'at');
  else throw new Reject('INVALID_INPUT', `Give at (seconds from the start of clip ${clip.id}, 0 to ${fmt(len)}) or time (seconds on the timeline, ${fmt(clip.c.start)} to ${fmt(endOf(clip.c))})`);
  if (t < -0.0005 || t > len + 0.0005) throw new Reject('INVALID_INPUT', `That moment is outside clip ${clipLabel(m, clip.id)}: at is 0 to ${fmt(len)} (time ${fmt(clip.c.start)} to ${fmt(endOf(clip.c))} on the timeline). Got at ${fmt(t)}`);
  return Math.max(0, Math.min(vcR3(len), t));
}

// --- 정지 장면 ---

function frameFileInput(s: S, v: unknown): { file: string } {
  if (typeof v !== 'string' || !FILE_ID.test(v)) throw new Reject('INVALID_INPUT', `file is the id of a work file such as file-7 (the screen captures the frame and adds the picture). Got: ${got(v)}`);
  const f = s.files?.[v];
  if (!f) throw new Reject('TARGET_NOT_FOUND', `${v} is not a file of this work`);
  const type = f.mediaType.split(';')[0].trim().toLowerCase();
  if (f.kind !== 'image' || !FRAME_TYPES.includes(type)) throw new Reject('INVALID_INPUT', `${v} (${JSON.stringify(f.fileName)}) is ${f.mediaType}. A frame is a picture: ${FRAME_TYPES.join(', ')}`);
  return { file: v };
}
const sizeOf = (input: Record<string, unknown>) => ({ width: numInput(input.width, 'width (pixels of the picture)', 1, 8192, { integer: true }), height: numInput(input.height, 'height (pixels of the picture)', 1, 8192, { integer: true }) });

/** 선택의 영역 모양: 사각형, 점, 손으로 그은 선(완성 화면의 픽셀). 정지 장면에 그려 넣은 모양을 적는다. */
export function shapeProblem(v: unknown): string | null {
  if (!isObject(v)) return 'is { shape, ... }';
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 100000;
  if (v.shape === 'rect' || v.shape === 'ellipse') return n(v.x) && n(v.y) && n(v.w) && n(v.h) ? null : `${v.shape} is { shape, x, y, w, h }`;
  if (v.shape === 'point') return n(v.x) && n(v.y) ? null : 'point is { shape: "point", x, y }';
  if (v.shape === 'path') return Array.isArray(v.points) && v.points.length >= 2 && v.points.length <= 2000 && v.points.every((p) => Array.isArray(p) && p.length === 2 && n(p[0]) && n(p[1])) ? null : 'path is { shape: "path", points: [[x, y], ...] } with 2 to 2000 points';
  return 'shape is rect, ellipse, point or path';
}

function sameSourceFrame(m: Model, source: string, at: number): Node<FrameContent> | null {
  const fps = m.sourceById.get(source)?.c.meta?.fps ?? null;
  const tol = fps ? 0.5 / fps : 0.0015;
  return (m.framesBySource.get(source) ?? []).find((f) => Math.abs(f.c.at - at) < tol) ?? null;
}

/** frame.add 와 want.fill 의 장면 위치(원본이나 완성 영상)와 지문. */
function frameSpot(s: S, m: Model, input: Record<string, unknown>, source: unknown, at: unknown): { source: string | null; at: number; digest: string | null } {
  if (source === undefined || source === null) {
    const t = timeInput(at, 'at (timeline seconds)');
    if (typeof input.digest !== 'string' || !DIGEST.test(input.digest)) throw new Reject('INVALID_INPUT', `A timeline frame needs digest: the moment digest (8 lowercase hex digits) of what the screen composited. Got: ${got(input.digest)}`);
    return { source: null, at: t, digest: input.digest };
  }
  const r = need(s, source, 'source', 'source');
  const dur = sourceDuration(r.content as SourceContent);
  const t = timeInput(at, 'at (source seconds)', MAX_SOURCE_TIME);
  if (dur !== null && t > dur + 0.002) throw new Reject('INVALID_INPUT', `at (${sec(t)}) is after the end of source ${sourceLabel(m, r.id)} (${sec(dur)})`);
  if (input.digest !== undefined) throw new Reject('INVALID_INPUT', 'A source frame has no digest (it does not change when the edit changes). digest is only for timeline frames');
  return { source: r.id, at: t, digest: null };
}

// --- 조작 ---

export const OPERATIONS: Record<string, Handler> = {
  'project.set': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'width', 'height', 'fps', 'background'], 'project.set');
    const m = buildModel(s);
    if (!Object.keys(input).length) throw new Reject('INVALID_INPUT', 'Give at least one of name, width, height, fps and background');
    const c: ProjectContent = { ...m.p };
    if (input.name !== undefined) c.name = nameInput(input.name, 'name', ctx, false);
    for (const k of ['width', 'height'] as const) {
      if (input[k] === undefined) continue;
      const v = numInput(input[k], `${k} (pixels)`, 16, 3840, { integer: true });
      if (v % 2) throw new Reject('INVALID_INPUT', `${k} must be even (H.264 needs even sizes). Got: ${v}`);
      c[k] = v;
    }
    if (input.fps !== undefined) c.fps = vcR3(numInput(input.fps, 'fps (frames per second)', 1, 60));
    if (input.background !== undefined) c.background = colorInput(input.background, 'background');
    const changes: Change[] = m.project ? [{ id: m.project.id, type: 'project', after: c }] : [{ id: id(0), type: 'project', prefix: 'pj', after: c }];
    const words = (['name', 'width', 'height', 'fps', 'background'] as const).filter((k) => input[k] !== undefined).map((k) => `${k} ${k === 'name' ? q(String(c[k])) : c[k]}`);
    return { changes, summary: `Set the output: ${words.join(', ')}. Now ${c.width}x${c.height} at ${fmt(c.fps)} fps${input.fps !== undefined ? '. Clip times stay in seconds' : ''}` };
  },

  'source.add': (s, input, id, ctx) => {
    onlyKeys(input, ['file', 'name', 'kind', 'meta'], 'source.add');
    const m = buildModel(s);
    if (typeof input.file !== 'string' || !FILE_ID.test(input.file)) throw new Reject('INVALID_INPUT', `file is the id of a work file such as file-3 (the person adds the file on the screen, or you add it with add_file). Got: ${got(input.file)}`);
    const f = s.files?.[input.file];
    if (!f) throw new Reject('TARGET_NOT_FOUND', `${input.file} is not a file of this work`);
    const found = sourceKindOf(s, input.file);
    if (!found) throw new Reject('INVALID_INPUT', `${input.file} (${JSON.stringify(f.fileName)}, ${f.mediaType}) is not a video, a picture or a sound. Add an mp4, webm or mov video, a PNG, JPEG or WebP picture, or an mp3, m4a, wav or ogg sound`);
    let kind = found;
    if (input.kind !== undefined) {
      if (input.kind !== 'video' && input.kind !== 'image' && input.kind !== 'audio') throw new Reject('INVALID_INPUT', `kind is video, image or audio. Got: ${got(input.kind)}`);
      if (input.kind !== found && !(found === 'video' && input.kind === 'audio')) throw new Reject('INVALID_INPUT', `${input.file} is ${found === 'image' ? 'a picture' : `a ${found} file`} (${f.mediaType}), so kind cannot be ${input.kind}`);
      kind = input.kind;
    }
    const dup = m.sources.find((x) => x.c.file === input.file);
    if (dup) throw new Reject('INVALID_STATE', `${input.file} is already source ${sourceLabel(m, dup.id)}. Use that id in clip.add`);
    const name = input.name === undefined ? nameInput(f.fileName.slice(0, 80), 'name', ctx, false) || input.file : nameInput(input.name, 'name', ctx, true);
    let meta: SourceMeta | null = null;
    if (kind === 'image') meta = { duration: null, width: f.width ?? null, height: f.height ?? null, fps: null, hasAudio: false };
    if (input.meta !== undefined && input.meta !== null) {
      if (kind === 'image') throw new Reject('INVALID_INPUT', 'A picture takes no meta: its size comes from the file');
      meta = metaInput(input.meta, kind, 'meta');
    }
    const sid = id(0);
    const order = endOrder(ordered(s, 'source'));
    return { changes: [{ id: sid, type: 'source', prefix: 'src', after: { file: input.file, name, kind, meta, order } satisfies SourceContent }], summary: `Added source ${sid} ${q(name)} (${kind}, ${input.file}): ${metaWords(meta, kind)}. Put it on the timeline with clip.add { "source": "${sid}" }` };
  },

  'source.probe': (s, input) => {
    onlyKeys(input, ['source', 'duration', 'width', 'height', 'fps', 'hasAudio'], 'source.probe');
    const r = need(s, input.source, 'source', 'source');
    const c = r.content as SourceContent;
    if (c.kind === 'image') throw new Reject('INVALID_INPUT', `${r.id} is a picture; its size comes from the file`);
    const { source: _s, ...rest } = input;
    const meta = metaInput(rest, c.kind, 'source.probe');
    return { changes: [{ id: r.id, type: 'source', after: { ...c, meta } satisfies SourceContent }], summary: `Read source ${r.id} ${q(c.name)}: ${metaWords(meta, c.kind)}` };
  },

  'source.rename': (s, input, _id, ctx) => {
    onlyKeys(input, ['source', 'name'], 'source.rename');
    const r = need(s, input.source, 'source', 'source');
    const c = r.content as SourceContent;
    const name = nameInput(input.name, 'name', ctx, true);
    return { changes: [{ id: r.id, type: 'source', after: { ...c, name } }], summary: `Renamed source ${r.id} from ${q(c.name)} to ${q(name)}` };
  },

  'source.remove': (s, input) => {
    onlyKeys(input, ['source', 'clips'], 'source.remove');
    const r = need(s, input.source, 'source', 'source');
    const m = buildModel(s);
    if (input.clips !== undefined && input.clips !== 'remove') throw new Reject('INVALID_INPUT', `clips is "remove" (remove the clips that use this source too) or left out. Got: ${got(input.clips)}`);
    const using = m.clips.filter((c) => c.c.source === r.id);
    if (using.length && input.clips !== 'remove') throw new Reject('INVALID_STATE', `Source ${sourceLabel(m, r.id)} is used by ${many(using.length, 'clip')} (${using.slice(0, 10).map((c) => c.id).join(', ')}${using.length > 10 ? ', ...' : ''}). Remove them first, or give clips: "remove" to remove them with the source`);
    const e = new Edit(s);
    for (const c of using) removeClipWith(e, m, c.id);
    const frames = m.framesBySource.get(r.id) ?? [];
    for (const f of frames) e.remove(f.id, 'frame');
    const wants = m.wants.filter((w) => w.c.source === r.id);
    for (const w of wants) e.remove(w.id, 'want');
    e.remove(r.id, 'source');
    return { changes: e.changes(), summary: `Removed source ${sourceLabel(m, r.id)}${using.length ? ` with ${many(using.length, 'clip')}` : ''}, ${many(frames.length, 'frame')} and ${many(wants.length, 'frame request')}. The file ${(r.content as SourceContent).file} stays with the work` };
  },

  'track.add': (s, input, id, ctx) => {
    onlyKeys(input, ['kind', 'name', 'above', 'below'], 'track.add');
    const m = buildModel(s);
    if (input.kind !== 'video' && input.kind !== 'text' && input.kind !== 'audio') throw new Reject('INVALID_INPUT', `kind is video (video and pictures), text (text clips and captions) or audio. Got: ${got(input.kind)}`);
    const name = input.name === undefined ? newTrackName(m, input.kind, 0) : nameInput(input.name, 'name', ctx, true);
    if (input.above !== undefined && input.below !== undefined) throw new Reject('INVALID_INPUT', 'Give above or below, not both');
    const list = ordered(s, 'track');
    let order: string;
    let where = 'on top';
    if (input.above !== undefined || input.below !== undefined) {
      const ref = need(s, input.above ?? input.below, 'track', input.above !== undefined ? 'above' : 'below');
      const i = list.findIndex((x) => x.id === ref.id);
      order = input.above !== undefined ? orderAfter(list, i) : orderBefore(list, i);
      where = `${input.above !== undefined ? 'above' : 'below'} ${trackLabel(m, ref.id)}`;
    } else order = endOrder(list);
    const tid = id(0);
    return { changes: [{ id: tid, type: 'track', prefix: 'tk', after: { kind: input.kind, name, order, hidden: false, muted: false, volume: 1 } satisfies TrackContent }], summary: `Added ${input.kind} track ${tid} ${q(name)} ${where}` };
  },

  'track.update': (s, input, _id, ctx) => {
    onlyKeys(input, ['track', 'name', 'hidden', 'muted', 'volume'], 'track.update');
    const r = need(s, input.track, 'track', 'track');
    const c = r.content as TrackContent;
    if (input.name === undefined && input.hidden === undefined && input.muted === undefined && input.volume === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name, hidden, muted and volume');
    const next: TrackContent = {
      ...c,
      name: input.name === undefined ? c.name : nameInput(input.name, 'name', ctx, true),
      hidden: input.hidden === undefined ? c.hidden : boolInput(input.hidden, 'hidden'),
      muted: input.muted === undefined ? c.muted : boolInput(input.muted, 'muted'),
      volume: input.volume === undefined ? c.volume : vcR4(numInput(input.volume, 'volume (1 is as recorded)', 0, 4)),
    };
    const words = (['name', 'hidden', 'muted', 'volume'] as const).filter((k) => input[k] !== undefined).map((k) => `${k} ${JSON.stringify(next[k])}`);
    return { changes: [{ id: r.id, type: 'track', after: next }], summary: `Changed track ${r.id}: ${words.join(', ')}` };
  },

  'track.move': (s, input) => {
    onlyKeys(input, ['track', 'above', 'below'], 'track.move');
    const r = need(s, input.track, 'track', 'track');
    const m = buildModel(s);
    if ((input.above === undefined) === (input.below === undefined)) throw new Reject('INVALID_INPUT', 'Give above (put it right above that track, so it is drawn over it) or below, one of them');
    const ref = need(s, input.above ?? input.below, 'track', input.above !== undefined ? 'above' : 'below');
    if (ref.id === r.id) throw new Reject('INVALID_INPUT', 'A track cannot be placed relative to itself');
    const list = ordered(s, 'track', r.id);
    const i = list.findIndex((x) => x.id === ref.id);
    const order = input.above !== undefined ? orderAfter(list, i) : orderBefore(list, i);
    return { changes: [{ id: r.id, type: 'track', after: { ...(r.content as TrackContent), order }, moved: true }], summary: `Moved track ${trackLabel(m, r.id)} ${input.above !== undefined ? 'above' : 'below'} ${trackLabel(m, ref.id)}` };
  },

  'track.remove': (s, input) => {
    onlyKeys(input, ['track', 'clips'], 'track.remove');
    const r = need(s, input.track, 'track', 'track');
    const m = buildModel(s);
    if (input.clips !== undefined && input.clips !== 'remove') throw new Reject('INVALID_INPUT', `clips is "remove" or left out. Got: ${got(input.clips)}`);
    const list = m.clipsByTrack.get(r.id) ?? [];
    if (list.length && input.clips !== 'remove') throw new Reject('INVALID_STATE', `Track ${trackLabel(m, r.id)} has ${many(list.length, 'clip')}. Move them away with clip.move, or give clips: "remove" to remove them with the track`);
    const e = new Edit(s);
    for (const c of list) removeClipWith(e, m, c.id);
    e.remove(r.id, 'track');
    return { changes: e.changes(), summary: `Removed track ${trackLabel(m, r.id)}${list.length ? ` with ${many(list.length, 'clip')}` : ''}` };
  },

  'clip.add': (s, input, id) => {
    onlyKeys(input, ['source', 'track', 'start', ...CLIP_TIME_FIELDS, ...TRANSFORM_FIELDS, ...CLIP_SOUND_FIELDS, 'ripple'], 'clip.add');
    const m = buildModel(s);
    const sr = need(s, input.source, 'source', 'source');
    const src = sr.content as SourceContent;
    const e = new Edit(s);
    let track: string;
    let made: TrackContent['kind'] | null = null;
    if (input.track === undefined) {
      const kind = src.kind === 'audio' ? 'audio' : 'video';
      const t = trackFor(e, m, s, kind, id(1));
      track = t.id;
      if (t.made) made = kind;
    } else {
      track = need(s, input.track, 'track', 'track').id;
    }
    checkTrackFits(m, track, src, made);
    const timing = timingInput(input, src, null, 'The clip');
    const len = lenOf(timing);
    const start = input.start === undefined ? vcR3(trackEnd(e, m, track)) : timeInput(input.start, 'start');
    if (start + len > MAX_TIME) throw new Reject('INVALID_INPUT', `The clip would end after ${sec(MAX_TIME)}, the longest timeline`);
    const ripple = rippleInput(input.ripple);
    const pushed = placeClip(e, m, track, start, len, ripple, 'The new clip');
    const transform = transformInput(input, DEFAULT_TRANSFORM);
    const fades = fadesInput(input, { fadeIn: 0, fadeOut: 0 }, len);
    const cid = id(0);
    const clip: ClipContent = {
      track, source: sr.id, start, ...timing, transform,
      volume: input.volume === undefined ? 1 : vcR4(numInput(input.volume, 'volume (1 is as recorded)', 0, 4)),
      muted: input.muted === undefined ? false : boolInput(input.muted, 'muted'),
      ...fades, text: null,
    };
    e.add(cid, 'clip', clip);
    const srcWords = src.kind === 'image' ? 'the picture' : `source ${sec(timing.in)} to ${sec(timing.out)}${timing.speed !== 1 ? ` at speed ${fmt(timing.speed)}` : ''}${timing.reverse ? ', reversed' : ''}${timing.freeze !== null ? `, frozen at ${sec(timing.freeze)}` : ''}`;
    return { changes: e.changes(), summary: `Added clip ${cid} of ${sourceLabel(m, sr.id)} on ${made ? `new track ${track} ${q(newTrackName(m, made, 0))}` : `track ${trackLabel(m, track)}`} at ${sec(start)} to ${sec(start + len)} (${srcWords})${pushed}` };
  },

  'clip.update': (s, input, _id, ctx) => {
    if (input.start !== undefined || input.track !== undefined) throw new Reject('INVALID_INPUT', 'clip.update does not move a clip. Move it with clip.move { clip, start, track }');
    onlyKeys(input, ['clip', ...CLIP_TIME_FIELDS, ...TRANSFORM_FIELDS, ...CLIP_SOUND_FIELDS, 'text', ...STYLE_FIELDS, 'ripple'], 'clip.update');
    const m = buildModel(s);
    const r = need(s, input.clip, 'clip', 'clip');
    const c = r.content as ClipContent;
    const src = c.source ? (m.sourceById.get(c.source)?.c ?? null) : null;
    const fields = Object.keys(input).filter((k) => k !== 'clip' && k !== 'ripple');
    if (!fields.length) throw new Reject('INVALID_INPUT', `Give at least one field to change: ${[...CLIP_TIME_FIELDS, ...TRANSFORM_FIELDS, ...CLIP_SOUND_FIELDS].join(', ')}${c.source ? '' : `, text, ${STYLE_FIELDS.join(', ')}`}`);
    if (c.source && (input.text !== undefined || STYLE_FIELDS.some((k) => input[k] !== undefined))) throw new Reject('INVALID_INPUT', `${r.id} is not a text clip, so it has no text or text style. Add text with text.add`);
    if (!c.source && (['in', 'out', 'speed', 'reverse', 'freeze', 'crop', 'fit', 'volume', 'muted'] as const).some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', `${r.id} is a text clip. It takes length, x, y, scale, rotate, opacity, fadeIn, fadeOut, text and the text style (${STYLE_FIELDS.join(', ')})`);
    const e = new Edit(s);
    const timing = timingInput(input, src, c, `Clip ${r.id}`);
    const len = lenOf(timing);
    const oldEnd = endOf(c);
    const newEnd = c.start + len;
    const ripple = rippleInput(input.ripple);
    let pushed = '';
    if (Math.abs(newEnd - oldEnd) > 0.0005) {
      if (ripple) {
        const n = shift(e, m, ripple === 'all' ? null : c.track, oldEnd, newEnd - oldEnd, new Set([r.id]));
        if (n) pushed = `, moving ${many(n, 'later clip')} by ${sec(newEnd - oldEnd)}`;
      } else if (newEnd > oldEnd) mustFit(e, m, c.track, c.start, newEnd, new Set([r.id]), `Clip ${r.id}`);
    }
    const next: ClipContent = {
      ...c,
      ...timing,
      transform: transformInput(input, c.transform),
      volume: input.volume === undefined ? c.volume : vcR4(numInput(input.volume, 'volume (1 is as recorded)', 0, 4)),
      muted: input.muted === undefined ? c.muted : boolInput(input.muted, 'muted'),
      ...fadesInput(input, c, len),
    };
    if (!c.source) {
      const base = c.text ?? DEFAULT_STYLE;
      next.text = { ...styleInput(input, base), value: input.text === undefined ? base.value : bodyInput(input.text, 'text', ctx) };
    }
    e.set(r.id, 'clip', next);
    const keyed = (TRANSFORM_FIELDS as readonly string[]).concat(['volume']).filter((k) => input[k] !== undefined && m.keysByTarget.get(r.id)?.get(k)?.length);
    return { changes: e.changes(), summary: `Changed clip ${clipLabel(m, r.id)}: ${fields.join(', ')}${Math.abs(newEnd - oldEnd) > 0.0005 ? `. It now runs ${sec(c.start)} to ${sec(newEnd)}` : ''}${pushed}${keyed.length ? `. Note: ${keyed.join(', ')} ${keyed.length === 1 ? 'has' : 'have'} keyframes, which decide the value; change them with key.set` : ''}` };
  },

  'clip.move': (s, input) => {
    onlyKeys(input, ['clip', 'clips', 'start', 'by', 'track', 'ripple', 'close'], 'clip.move');
    const m = buildModel(s);
    const e = new Edit(s);
    if (input.clips !== undefined) {
      if (input.clip !== undefined || input.start !== undefined || input.track !== undefined || input.ripple !== undefined || input.close !== undefined) throw new Reject('INVALID_INPUT', 'With clips (several clips) give only by: seconds to move them all (positive is later)');
      const ids = idList(input.clips, 'clips');
      const by = vcR3(numInput(input.by, 'by (seconds; positive is later)', -MAX_TIME, MAX_TIME));
      const set = new Set<string>();
      for (const x of ids) set.add(need(s, x, 'clip', 'clips').id);
      for (const x of set) {
        const c = e.get<ClipContent>(x);
        const start = vcR3(c.start + by);
        if (start < 0) throw new Reject('INVALID_INPUT', `Moving by ${sec(by)} would put ${clipLabel(m, x)} before 0s (it starts at ${sec(c.start)})`);
        e.set(x, 'clip', { ...c, start }, true);
      }
      for (const x of set) { const c = e.get<ClipContent>(x); mustFit(e, m, c.track, c.start, endOf(c), set, `Clip ${x}`); }
      return { changes: e.changes(), summary: `Moved ${many(set.size, 'clip')} by ${sec(by)}` };
    }
    const r = need(s, input.clip, 'clip', 'clip');
    const c = r.content as ClipContent;
    const len = lenOf(c);
    if (input.start !== undefined && input.by !== undefined) throw new Reject('INVALID_INPUT', 'Give start (the new start) or by (seconds to move), not both');
    let track = c.track;
    if (input.track !== undefined) {
      track = need(s, input.track, 'track', 'track').id;
      checkTrackFits(m, track, c.source ? (m.sourceById.get(c.source)?.c ?? null) : null, null);
    }
    const close = input.close === undefined ? false : boolInput(input.close, 'close');
    const ripple = rippleInput(input.ripple);
    const me = new Set([r.id]);
    let words = '';
    if (close) {
      const n = shift(e, m, c.track, endOf(c), -len, me);
      if (n) words += `, closing the gap (${many(n, 'later clip')} moved ${sec(len)} earlier)`;
    }
    let start = c.start;
    if (input.start !== undefined) start = timeInput(input.start, 'start');
    else if (input.by !== undefined) start = vcR3(c.start + numInput(input.by, 'by (seconds; positive is later)', -MAX_TIME, MAX_TIME));
    else if (input.track === undefined) throw new Reject('INVALID_INPUT', 'Give start, by or track');
    if (start < 0) throw new Reject('INVALID_INPUT', `The new start ${sec(start)} is before 0s`);
    if (start + len > MAX_TIME) throw new Reject('INVALID_INPUT', `The clip would end after ${sec(MAX_TIME)}`);
    if (ripple) {
      const across = overlapping(e, m, track, start, start + 0.0001, me).filter((x) => e.get<ClipContent>(x.id).start < start - VC_TOUCH);
      if (across.length) throw new Reject('INVALID_STATE', `${sec(start)} falls inside ${clipLabel(m, across[0].id)}, so ripple cannot push it. Split it first with clip.split, or move to its end (${sec(endOf(e.get<ClipContent>(across[0].id)))})`);
      const n = shift(e, m, ripple === 'all' ? null : track, start, len, me);
      if (n) words += `, pushing ${many(n, 'later clip')} by ${sec(len)}`;
    } else mustFit(e, m, track, start, start + len, me, `Clip ${r.id}`);
    e.set(r.id, 'clip', { ...c, start, track }, true);
    // 다른 줄로 옮기면 장면 전환은 쓰이지 않게 되므로 지운다
    let gone = 0;
    if (track !== c.track) for (const tr of m.transitions) if (tr.c.before === r.id || tr.c.after === r.id) { e.remove(tr.id, 'transition'); gone += 1; }
    return { changes: e.changes(), summary: `Moved clip ${clipLabel(m, r.id)} to ${sec(start)} to ${sec(start + len)}${track !== c.track ? ` on track ${trackLabel(m, track)}` : ''}${words}${gone ? `. Removed ${many(gone, 'transition')} that joined it to its old neighbors` : ''}` };
  },

  'clip.split': (s, input, id) => {
    onlyKeys(input, ['clip', 'at'], 'clip.split');
    const m = buildModel(s);
    const r = need(s, input.clip, 'clip', 'clip');
    const c = r.content as ClipContent;
    const at = timeInput(input.at, 'at (timeline seconds)');
    const len = lenOf(c);
    const u = vcR3(at - c.start);
    if (!(u > 0.0005 && u < len - 0.0005)) throw new Reject('INVALID_INPUT', `at must be inside clip ${clipLabel(m, r.id)}: after ${sec(c.start)} and before ${sec(endOf(c))}. Got: ${sec(at)}`);
    const e = new Edit(s);
    const cut = vcR3(c.reverse ? c.out - u * c.speed : c.in + u * c.speed);
    const first: ClipContent = c.reverse ? { ...c, in: cut, fadeOut: 0 } : { ...c, out: cut, fadeOut: 0 };
    const second: ClipContent = c.reverse ? { ...c, start: at, out: cut, fadeIn: 0 } : { ...c, start: at, in: cut, fadeIn: 0 };
    // 글자와 그림은 in 이 늘 0 이고 out 이 길이다
    if (c.source === null || m.sourceById.get(c.source)?.c.kind === 'image') { first.in = 0; first.out = u; second.in = 0; second.out = vcR3(len - u); }
    first.fadeIn = Math.min(c.fadeIn, lenOf(first));
    second.fadeOut = Math.min(c.fadeOut, lenOf(second));
    const nid = id(0);
    e.set(r.id, 'clip', first);
    e.add(nid, 'clip', second);
    const next = { k: 1 };
    /**
     * 대상의 키프레임을 u 에서 둘로 나눈다. 앞 클립은 [0, u] 의 값을 정하는 것을, 새 클립은 [u, 길이] 의 값을 정하는 것을 u 만큼 당겨 가진다.
     * 그래서 두 쪽 모두 나누기 전과 같은 값이 보인다(ease 가 있는 구간을 잘라도). 경계 밖의 키프레임 하나는 클립 앞이나 뒤의 시각을 가질 수 있다.
     */
    const splitKeys = (target: string, newTarget: string) => {
      for (const list of m.keysByTarget.get(target)?.values() ?? []) {
        const first = new Set(keysFor(list, 0, u).map((k) => k.id));
        for (const k of list) if (!first.has(k.id)) e.remove(k.id, 'key');
        for (const k of keysFor(list, u, len)) e.add(id(next.k++), 'key', { ...k.c, target: newTarget, t: vcR3(k.c.t - u) } satisfies KeyContent);
      }
    };
    splitKeys(r.id, nid);
    let fxCount = 0;
    for (const fx of m.effectsByClip.get(r.id) ?? []) {
      const fid = id(next.k++);
      e.add(fid, 'effect', { ...fx.c, clip: nid } satisfies EffectContent);
      splitKeys(fx.id, fid);
      fxCount += 1;
    }
    for (const tr of m.transitions) if (tr.c.before === r.id) e.set(tr.id, 'transition', { ...tr.c, before: nid } satisfies TransitionContent);
    return { changes: e.changes(), summary: `Split clip ${clipLabel(m, r.id)} at ${sec(at)}: ${r.id} runs ${sec(c.start)} to ${sec(at)}, new clip ${nid} runs ${sec(at)} to ${sec(endOf(c))}${c.source && m.sourceById.get(c.source)?.c.kind !== 'image' ? ` (source ${sec(second.in)} to ${sec(second.out)})` : ''}${fxCount ? `. Copied ${many(fxCount, 'effect')} to ${nid}` : ''}. Keyframes were split so both parts look as before` };
  },

  'clip.trim': (s, input) => {
    onlyKeys(input, ['clip', 'head', 'tail', 'ripple'], 'clip.trim');
    const m = buildModel(s);
    const r = need(s, input.clip, 'clip', 'clip');
    const c = r.content as ClipContent;
    if (input.head === undefined && input.tail === undefined) throw new Reject('INVALID_INPUT', 'Give head and/or tail: timeline seconds to cut from the start or the end (a negative number extends the clip)');
    const head = input.head === undefined ? 0 : vcR3(numInput(input.head, 'head (seconds cut from the start; negative extends)', -MAX_TIME, MAX_TIME));
    const tail = input.tail === undefined ? 0 : vcR3(numInput(input.tail, 'tail (seconds cut from the end; negative extends)', -MAX_TIME, MAX_TIME));
    const len = lenOf(c);
    const newLen = vcR3(len - head - tail);
    if (!(newLen > 0.0005)) throw new Reject('INVALID_INPUT', `Cutting ${sec(head)} and ${sec(tail)} leaves nothing of clip ${r.id} (${sec(len)} long)`);
    const src = c.source ? (m.sourceById.get(c.source)?.c ?? null) : null;
    const timed = src && src.kind !== 'image';
    let next: ClipContent = { ...c };
    if (timed) {
      const h = handles(m, c);
      if ((head < 0 && h.head === null) || (tail < 0 && h.tail === null)) throw new Reject('INVALID_STATE', `The length of source ${sourceLabel(m, c.source)} is not known yet, so the clip cannot be extended. The screen reads it when the person opens the work`);
      if (head < 0 && -head > (h.head ?? 0) + 0.0005) throw new Reject('INVALID_INPUT', `The source has only ${sec(h.head!)} before this clip's start. head can be down to ${fmt(-(h.head!))}`);
      if (tail < 0 && -tail > (h.tail ?? 0) + 0.0005) throw new Reject('INVALID_INPUT', `The source has only ${sec(h.tail!)} after this clip's end. tail can be down to ${fmt(-(h.tail!))}`);
      if (c.reverse) next = { ...next, out: vcR3(c.out - head * c.speed), in: vcR3(c.in + tail * c.speed) };
      else next = { ...next, in: vcR3(c.in + head * c.speed), out: vcR3(c.out - tail * c.speed) };
      next.in = Math.max(0, next.in);
    } else next = { ...next, in: 0, out: newLen };
    const ripple = rippleInput(input.ripple);
    const e = new Edit(s);
    let words = '';
    if (ripple) {
      // 시작은 그대로 두고 뒤의 클립을 바뀐 길이만큼 당기거나 민다
      const n = shift(e, m, ripple === 'all' ? null : c.track, endOf(c), newLen - len, new Set([r.id]));
      if (n) words = `, moving ${many(n, 'later clip')} by ${sec(newLen - len)}`;
    } else {
      next.start = vcR3(c.start + head);
      if (next.start < 0) throw new Reject('INVALID_INPUT', `Extending the head by ${sec(-head)} would start the clip before 0s. Give ripple: true to keep its start and move the later clips instead`);
    }
    next.fadeIn = Math.min(c.fadeIn, newLen);
    next.fadeOut = Math.min(c.fadeOut, Math.max(0, newLen - next.fadeIn));
    mustFit(e, m, c.track, next.start, next.start + newLen, new Set([r.id]), `Clip ${r.id}`);
    e.set(r.id, 'clip', next);
    fitKeys(e, m, r.id, -head, newLen);
    for (const fx of m.effectsByClip.get(r.id) ?? []) fitKeys(e, m, fx.id, -head, newLen);
    return { changes: e.changes(), summary: `Trimmed clip ${clipLabel(m, r.id)}: now ${sec(next.start)} to ${sec(next.start + newLen)}${timed ? ` (source ${sec(next.in)} to ${sec(next.out)})` : ''}${words}` };
  },

  'clip.remove': (s, input) => {
    onlyKeys(input, ['clip', 'clips', 'ripple'], 'clip.remove');
    const m = buildModel(s);
    if ((input.clip === undefined) === (input.clips === undefined)) throw new Reject('INVALID_INPUT', 'Give clip (one id) or clips (a list of ids)');
    const ids = input.clips !== undefined ? idList(input.clips, 'clips') : [need(s, input.clip, 'clip', 'clip').id];
    for (const x of ids) need(s, x, 'clip', 'clips');
    const ripple = rippleInput(input.ripple);
    const e = new Edit(s);
    const set = new Set(ids);
    const list = ids.map((x) => m.clipById.get(x)!).sort((a, b) => b.c.start - a.c.start);
    let moved = 0;
    for (const c of list) removeClipWith(e, m, c.id);
    if (ripple) for (const c of list) moved += shift(e, m, ripple === 'all' ? null : c.c.track, endOf(c.c), -lenOf(c.c), set);
    return { changes: e.changes(), summary: `Removed ${ids.length === 1 ? `clip ${clipLabel(m, ids[0])}` : many(ids.length, 'clip')}${ripple ? `, closing the ${ids.length === 1 ? 'gap' : 'gaps'}${moved ? ` (later clips moved earlier)` : ''}` : ''}` };
  },

  'text.add': (s, input, id, ctx) => {
    onlyKeys(input, ['text', 'start', 'length', 'track', 'x', 'y', 'scale', 'rotate', 'opacity', 'fadeIn', 'fadeOut', ...STYLE_FIELDS, 'ripple'], 'text.add');
    const m = buildModel(s);
    const value = bodyInput(input.text, 'text', ctx);
    if (input.start === undefined) throw new Reject('INVALID_INPUT', 'start is required: when the text appears (timeline seconds)');
    const start = timeInput(input.start, 'start');
    const len = input.length === undefined ? TEXT_LENGTH : vcR3(numInput(input.length, 'length (seconds)', 0, MAX_TIME, { above: true }));
    const e = new Edit(s);
    let track: string;
    let made = false;
    if (input.track === undefined) {
      const t = trackFor(e, m, s, 'text', id(1));
      track = t.id;
      made = t.made;
    } else track = need(s, input.track, 'track', 'track').id;
    checkTrackFits(m, track, null, made ? 'text' : null);
    const pushed = placeClip(e, m, track, start, len, rippleInput(input.ripple), 'The text clip');
    const style = { ...styleInput(input, DEFAULT_STYLE), value };
    const transform = transformInput(input, DEFAULT_TRANSFORM);
    const cid = id(0);
    e.add(cid, 'clip', { track, source: null, start, in: 0, out: len, speed: 1, reverse: false, freeze: null, transform, volume: 1, muted: false, ...fadesInput(input, { fadeIn: 0, fadeOut: 0 }, len), text: style } satisfies ClipContent);
    return { changes: e.changes(), summary: `Added text clip ${cid} ${q(value.length > 40 ? `${value.slice(0, 40)}...` : value)} on ${made ? `new text track ${track}` : `track ${trackLabel(m, track)}`} at ${sec(start)} to ${sec(start + len)}${pushed}` };
  },

  'captions.add': (s, input, id, ctx) => {
    onlyKeys(input, ['lines', 'track', 'name', 'x', 'y', ...STYLE_FIELDS], 'captions.add');
    const m = buildModel(s);
    if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > MAX_CAPTIONS) throw new Reject('INVALID_INPUT', `lines is a list of 1 to ${MAX_CAPTIONS} captions, each { from, to, text } in timeline seconds. Got: ${Array.isArray(input.lines) ? `${input.lines.length} items` : got(input.lines)}`);
    const lines = input.lines.map((x, i) => {
      const at = `lines[${i}]`;
      if (!isObject(x)) throw new Reject('INVALID_INPUT', `${at} is { from, to, text }`);
      onlyKeys(x, ['from', 'to', 'text'], at);
      const from = timeInput(x.from, `${at}.from`);
      const to = timeInput(x.to, `${at}.to`);
      if (!(to > from + 0.0005)) throw new Reject('INVALID_INPUT', `${at}.to (${sec(to)}) must be later than from (${sec(from)})`);
      return { from, to, text: bodyInput(x.text, `${at}.text`, ctx), i };
    }).sort((a, b) => a.from - b.from || a.i - b.i);
    for (let i = 1; i < lines.length; i += 1) if (overlaps(lines[i - 1].from, lines[i - 1].to, lines[i].from, lines[i].to)) throw new Reject('INVALID_INPUT', `Captions lines[${lines[i - 1].i}] (${sec(lines[i - 1].from)} to ${sec(lines[i - 1].to)}) and lines[${lines[i].i}] (${sec(lines[i].from)} to ${sec(lines[i].to)}) overlap. End one before the next starts`);
    const e = new Edit(s);
    let track: string;
    let made = false;
    if (input.track === undefined) {
      track = id(lines.length);
      addTrack(e, m, s, track, 'text', input.name === undefined ? 'Captions' : nameInput(input.name, 'name', ctx, true), undefined);
      made = true;
    } else {
      if (input.name !== undefined) throw new Reject('INVALID_INPUT', 'name is the name of a new captions track; leave it out when you give track');
      track = need(s, input.track, 'track', 'track').id;
      checkTrackFits(m, track, null, null);
      for (const l of lines) mustFit(e, m, track, l.from, l.to, new Set(), `Caption ${q(l.text.slice(0, 30))}`);
    }
    const style = styleInput(input, CAPTION_STYLE);
    const transform = transformInput({ y: Math.round(m.p.height * 0.88), ...input }, DEFAULT_TRANSFORM);
    lines.forEach((l, k) => e.add(id(k), 'clip', { track, source: null, start: l.from, in: 0, out: vcR3(l.to - l.from), speed: 1, reverse: false, freeze: null, transform, volume: 1, muted: false, fadeIn: 0, fadeOut: 0, text: { ...style, value: l.text } } satisfies ClipContent));
    return { changes: e.changes(), summary: `Added ${many(lines.length, 'caption')} (${id(0)}${lines.length > 1 ? ` to ${id(lines.length - 1)}` : ''}) on ${made ? `new text track ${track}` : `track ${trackLabel(m, track)}`}, ${sec(lines[0].from)} to ${sec(lines[lines.length - 1].to)}` };
  },

  'key.set': (s, input, id) => {
    const m = buildModel(s);
    onlyKeys(input, ['target', 'at', 'time', ...VC_CLIP_PROPS, ...VC_EFFECT_PROPS, 'ease'], 'key.set');
    const { r, clip, props } = keyTarget(s, m, input.target);
    const t = keyTime(input, clip, m);
    const given = [...VC_CLIP_PROPS, ...VC_EFFECT_PROPS].filter((p) => input[p] !== undefined);
    if (!given.length) throw new Reject('INVALID_INPUT', `Give at least one value for that moment: ${r.type === 'clip' ? PROP_HELP : EFFECT_PROP_HELP}. Example: { "target": "${r.id}", "at": ${fmt(t)}, ${r.type === 'clip' ? '"scale": 1.2' : '"amount": 0.5'} }`);
    const wrong = given.filter((p) => !props.includes(p));
    if (wrong.length) throw new Reject('INVALID_INPUT', `${r.id} is ${r.type === 'clip' ? (clip.c.source ? 'a clip' : 'a text clip') : 'an effect'}; its keyframe properties are ${props.join(', ')}. Not: ${wrong.join(', ')}`);
    const ease = input.ease === undefined ? undefined : easeInput(input.ease);
    const e = new Edit(s);
    const words: string[] = [];
    let fresh = 0;
    for (const prop of given) {
      const value = keyValue(r, prop, input[prop]);
      if (prop === 'region' && value === null) throw new Reject('INVALID_INPUT', 'A region keyframe is { shape, x, y, w, h }. To use the whole clip, set the effect region to null with effect.update and remove the region keyframes');
      const old = (m.keysByTarget.get(r.id)?.get(prop) ?? []).find((k) => Math.abs(k.c.t - t) < 0.0005);
      if (old) {
        e.set(old.id, 'key', { ...old.c, value, ease: ease ?? old.c.ease } satisfies KeyContent);
        words.push(`${prop} ${valueWords(prop, value)} (changed ${old.id})`);
      } else {
        const kid = id(fresh);
        fresh += 1;
        e.add(kid, 'key', { target: r.id, prop, t, value, ease: ease ?? 'linear' } satisfies KeyContent);
        words.push(`${prop} ${valueWords(prop, value)} (${kid})`);
      }
    }
    return { changes: e.changes(), summary: `Keyframe of ${r.type === 'clip' ? clipLabel(m, r.id) : `effect ${r.id}`} at ${sec(t)} into the clip (${sec(vcR3(clip.c.start + t))} on the timeline): ${words.join(', ')}${ease ? `, ${ease} until the next keyframe` : ''}` };
  },

  'key.update': (s, input) => {
    onlyKeys(input, ['key', 'at', 'time', 'value', 'ease'], 'key.update');
    const m = buildModel(s);
    const r = need(s, input.key, 'key', 'key');
    const k = r.content as KeyContent;
    if (input.at === undefined && input.time === undefined && input.value === undefined && input.ease === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of at (or time), value and ease');
    const { clip } = keyTarget(s, m, k.target);
    const t = input.at === undefined && input.time === undefined ? k.t : keyTime(input, clip, m);
    if (Math.abs(t - k.t) > 0.0005) {
      const clash = (m.keysByTarget.get(k.target)?.get(k.prop) ?? []).find((x) => x.id !== r.id && Math.abs(x.c.t - t) < 0.0005);
      if (clash) throw new Reject('INVALID_STATE', `${k.target} already has keyframe ${clash.id} for ${k.prop} at ${sec(t)}. Change that one with key.update or remove it first`);
    }
    const value = input.value === undefined ? k.value : keyValue(s.records[k.target], k.prop, input.value);
    const ease = input.ease === undefined ? k.ease : easeInput(input.ease);
    const words: string[] = [];
    if (Math.abs(t - k.t) > 0.0005) words.push(`time ${sec(k.t)} to ${sec(t)}`);
    if (JSON.stringify(value) !== JSON.stringify(k.value)) words.push(`value ${valueWords(k.prop, k.value)} to ${valueWords(k.prop, value)}`);
    if (ease !== k.ease) words.push(`ease ${k.ease} to ${ease}`);
    return { changes: [{ id: r.id, type: 'key', after: { ...k, t, value, ease } satisfies KeyContent }], summary: `Changed keyframe ${r.id} (${k.target} ${k.prop}): ${words.join(', ') || 'nothing changed'}` };
  },

  'key.remove': (s, input) => {
    onlyKeys(input, ['key', 'keys', 'target', 'prop'], 'key.remove');
    const m = buildModel(s);
    const e = new Edit(s);
    let ids: string[];
    if (input.key !== undefined || input.keys !== undefined) {
      if (input.target !== undefined || input.prop !== undefined) throw new Reject('INVALID_INPUT', 'Give key or keys, or target (with prop), not both');
      ids = input.keys !== undefined ? idList(input.keys, 'keys') : [need(s, input.key, 'key', 'key').id];
      for (const x of ids) need(s, x, 'key', 'keys');
    } else if (input.target !== undefined) {
      const t = need(s, input.target, ['clip', 'effect'], 'target');
      const byProp = m.keysByTarget.get(t.id);
      if (input.prop !== undefined && typeof input.prop !== 'string') throw new Reject('INVALID_INPUT', `prop is a property name. Got: ${got(input.prop)}`);
      ids = [...(byProp?.entries() ?? [])].filter(([p]) => input.prop === undefined || p === input.prop).flatMap(([, l]) => l.map((k) => k.id));
      if (!ids.length) throw new Reject('TARGET_NOT_FOUND', `${t.id} has no keyframes${input.prop !== undefined ? ` for ${input.prop}` : ''}${byProp?.size ? `. Its keyframed properties: ${[...byProp.keys()].join(', ')}` : ''}`);
    } else throw new Reject('INVALID_INPUT', 'Give key (one id), keys (a list), or target with an optional prop to remove all its keyframes');
    for (const x of ids) e.remove(x, 'key');
    return { changes: e.changes(), summary: `Removed ${many(ids.length, 'keyframe')}${ids.length <= 5 ? ` (${ids.join(', ')})` : ''}. A property without keyframes goes back to the clip's own value` };
  },

  'effect.add': (s, input, id) => {
    onlyKeys(input, ['clip', 'kind', 'amount', 'region'], 'effect.add');
    const m = buildModel(s);
    const r = need(s, input.clip, 'clip', 'clip');
    if (!(r.content as ClipContent).source) throw new Reject('INVALID_INPUT', `${r.id} is a text clip. Effects go on video and picture clips`);
    const kind = effectKindInput(input.kind);
    const amount = input.amount === undefined ? EFFECT_RANGE[kind].base : amountInput(kind, input.amount);
    const region = input.region === undefined ? null : regionInput(input.region);
    const list = Object.values(s.records).filter((x) => x.type === 'effect' && (x.content as EffectContent).clip === r.id).sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
    const fid = id(0);
    return { changes: [{ id: fid, type: 'effect', prefix: 'fx', after: { clip: r.id, kind, amount, region, order: endOrder(list) } satisfies EffectContent }], summary: `Added ${kind} effect ${fid} (amount ${fmt(amount)}) to clip ${clipLabel(m, r.id)} ${region ? `in ${region.shape} x ${fmt(region.x)}, y ${fmt(region.y)}, ${fmt(region.w)}x${fmt(region.h)}` : 'on the whole clip'}` };
  },

  'effect.update': (s, input) => {
    onlyKeys(input, ['effect', 'kind', 'amount', 'region'], 'effect.update');
    const r = need(s, input.effect, 'effect', 'effect');
    const c = r.content as EffectContent;
    if (input.kind === undefined && input.amount === undefined && input.region === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of kind, amount and region (null for the whole clip)');
    const kind = input.kind === undefined ? c.kind : effectKindInput(input.kind);
    let amount = input.amount === undefined ? c.amount : amountInput(kind, input.amount);
    if (input.amount === undefined && kind !== c.kind) {
      const rg = EFFECT_RANGE[kind];
      if (amount < rg.min || amount > rg.max) amount = rg.base;
    }
    const region = input.region === undefined ? c.region : regionInput(input.region);
    return { changes: [{ id: r.id, type: 'effect', after: { ...c, kind, amount, region } satisfies EffectContent }], summary: `Changed effect ${r.id}: ${kind} amount ${fmt(amount)}, ${region ? `${region.shape} x ${fmt(region.x)}, y ${fmt(region.y)}, ${fmt(region.w)}x${fmt(region.h)}` : 'whole clip'}` };
  },

  'effect.remove': (s, input) => {
    onlyKeys(input, ['effect'], 'effect.remove');
    const m = buildModel(s);
    const r = need(s, input.effect, 'effect', 'effect');
    const e = new Edit(s);
    let n = 0;
    for (const list of m.keysByTarget.get(r.id)?.values() ?? []) for (const k of list) { e.remove(k.id, 'key'); n += 1; }
    e.remove(r.id, 'effect');
    return { changes: e.changes(), summary: `Removed effect ${r.id} (${(r.content as EffectContent).kind})${n ? ` with ${many(n, 'keyframe')}` : ''}` };
  },

  'transition.set': (s, input, id) => {
    onlyKeys(input, ['before', 'after', 'kind', 'length'], 'transition.set');
    const m = buildModel(s);
    const a = need(s, input.before, 'clip', 'before');
    const ac = a.content as ClipContent;
    let b: RecordValue;
    if (input.after === undefined) {
      const next = (m.clipsByTrack.get(ac.track) ?? []).find((c) => c.id !== a.id && Math.abs(c.c.start - endOf(ac)) <= VC_TOUCH);
      if (!next) throw new Reject('INVALID_STATE', `No clip starts where ${clipLabel(m, a.id)} ends (${sec(endOf(ac))}) on its track. A transition joins two clips that touch on the same track; move them together first`);
      b = s.records[next.id];
    } else b = need(s, input.after, 'clip', 'after');
    const bc = b.content as ClipContent;
    const why = bc.track !== ac.track ? `${a.id} and ${b.id} are on different tracks` : Math.abs(endOf(ac) - bc.start) > VC_TOUCH ? `${a.id} ends at ${sec(endOf(ac))} but ${b.id} starts at ${sec(bc.start)}; they must touch` : null;
    if (why) throw new Reject('INVALID_STATE', `${why}. A transition joins two clips that touch on the same track (the cut). Move them together with clip.move first`);
    const old = m.transitions.find((t) => t.c.before === a.id || t.c.after === b.id);
    if (old && !(old.c.before === a.id && old.c.after === b.id)) throw new Reject('INVALID_STATE', `${old.c.before === a.id ? a.id : b.id} already has transition ${old.id} on that side. Remove it first`);
    const kind = input.kind === undefined ? (old ? old.c.kind : 'crossfade') : transitionKindInput(input.kind);
    const length = input.length === undefined ? (old ? old.c.length : 1) : vcR3(numInput(input.length, 'length (seconds; half before the cut, half after)', 0.02, 20));
    const half = length / 2;
    const otherIn = m.transitions.find((t) => t.c.after === a.id);
    const otherOut = m.transitions.find((t) => t.c.before === b.id);
    if (half > lenOf(ac) - (otherIn ? otherIn.c.length / 2 : 0) + 0.0005) throw new Reject('INVALID_INPUT', `length ${sec(length)} is too long: half of it (${sec(half)}) must fit in ${a.id} (${sec(lenOf(ac))}${otherIn ? `, minus half of its other transition ${otherIn.id}` : ''})`);
    if (half > lenOf(bc) - (otherOut ? otherOut.c.length / 2 : 0) + 0.0005) throw new Reject('INVALID_INPUT', `length ${sec(length)} is too long: half of it (${sec(half)}) must fit in ${b.id} (${sec(lenOf(bc))}${otherOut ? `, minus half of its other transition ${otherOut.id}` : ''})`);
    const hA = handles(m, ac).tail;
    const hB = handles(m, bc).head;
    const notes: string[] = [];
    if (hA === null) notes.push(`the length of ${a.id}'s source is not known yet, so its last frame may hold`);
    else if (hA < half - 0.0005) notes.push(`${a.id} has only ${sec(hA)} of source after its out, so its last frame holds for ${sec(half - hA)}`);
    if (hB === null) notes.push(`the length of ${b.id}'s source is not known yet, so its first frame may hold`);
    else if (hB < half - 0.0005) notes.push(`${b.id} has only ${sec(hB)} of source before its in, so its first frame holds for ${sec(half - hB)}`);
    const content: TransitionContent = { before: a.id, after: b.id, kind, length };
    const changes: Change[] = old ? [{ id: old.id, type: 'transition', after: content }] : [{ id: id(0), type: 'transition', prefix: 'tr', after: content }];
    return { changes, summary: `${old ? `Changed transition ${old.id}` : `Added transition ${id(0)}`}: ${kind}, ${sec(length)} centered on the cut at ${sec(bc.start)} between ${a.id} and ${b.id} (${sec(bc.start - half)} to ${sec(bc.start + half)})${notes.length ? `. Note: ${notes.join('; ')}` : ''}` };
  },

  'transition.remove': (s, input) => {
    onlyKeys(input, ['transition'], 'transition.remove');
    const r = need(s, input.transition, 'transition', 'transition');
    const c = r.content as TransitionContent;
    return { changes: [{ id: r.id, type: 'transition', after: null }], summary: `Removed transition ${r.id} (${c.kind}) between ${c.before} and ${c.after}. It is a straight cut now` };
  },

  'mark.add': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'from', 'to', 'note'], 'mark.add');
    const m = buildModel(s);
    if (input.from === undefined) throw new Reject('INVALID_INPUT', 'from is required: the moment, or the start of a range (timeline seconds). Add to for a range');
    const from = timeInput(input.from, 'from');
    const to = input.to === undefined || input.to === null ? null : timeInput(input.to, 'to');
    if (to !== null && to < from) throw new Reject('INVALID_INPUT', `to (${sec(to)}) is earlier than from (${sec(from)})`);
    const name = input.name === undefined ? `Mark ${m.marks.length + 1}` : nameInput(input.name, 'name', ctx, true);
    const content: MarkContent = { name, from, to: to === null || Math.abs(to - from) < 0.0005 ? null : to, note: noteInput(input.note, 'note', ctx) };
    return { changes: [{ id: id(0), type: 'mark', prefix: 'mk', after: content }], summary: `Added mark ${id(0)} ${q(name)} at ${content.to === null ? tcWords(from, m) : `${sec(from)} to ${sec(content.to)}`}` };
  },

  'mark.update': (s, input, _id, ctx) => {
    onlyKeys(input, ['mark', 'name', 'from', 'to', 'note'], 'mark.update');
    const r = need(s, input.mark, 'mark', 'mark');
    const c = r.content as MarkContent;
    if (input.name === undefined && input.from === undefined && input.to === undefined && input.note === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name, from, to (null for one moment) and note');
    const from = input.from === undefined ? c.from : timeInput(input.from, 'from');
    const to = input.to === undefined ? c.to : input.to === null ? null : timeInput(input.to, 'to');
    if (to !== null && to < from) throw new Reject('INVALID_INPUT', `to (${sec(to)}) is earlier than from (${sec(from)})`);
    const next: MarkContent = { name: input.name === undefined ? c.name : nameInput(input.name, 'name', ctx, true), from, to: to === null || Math.abs(to - from) < 0.0005 ? null : to, note: input.note === undefined ? c.note : noteInput(input.note, 'note', ctx) };
    return { changes: [{ id: r.id, type: 'mark', after: next }], summary: `Changed mark ${r.id} ${q(next.name)}: ${next.to === null ? sec(next.from) : `${sec(next.from)} to ${sec(next.to)}`}` };
  },

  'mark.remove': (s, input) => {
    onlyKeys(input, ['mark'], 'mark.remove');
    const r = need(s, input.mark, 'mark', 'mark');
    return { changes: [{ id: r.id, type: 'mark', after: null }], summary: `Removed mark ${r.id} ${q((r.content as MarkContent).name)}` };
  },

  'want.add': (s, input, id, ctx) => {
    onlyKeys(input, ['source', 'at', 'note'], 'want.add');
    const m = buildModel(s);
    if (input.at === undefined) throw new Reject('INVALID_INPUT', 'at is required: the source time (with source) or the timeline time (without source) of the frame you want to see');
    let source: string | null = null;
    let at: number;
    if (input.source !== undefined && input.source !== null) {
      const r = need(s, input.source, 'source', 'source');
      const src = r.content as SourceContent;
      if (src.kind !== 'video') throw new Reject('INVALID_INPUT', `${r.id} is ${src.kind === 'image' ? 'a picture; read it with read_content view { "source": "' + r.id + '" }' : 'a sound, so it has no frames'}`);
      source = r.id;
      at = timeInput(input.at, 'at (source seconds)', MAX_SOURCE_TIME);
      const dur = sourceDuration(src);
      if (dur !== null && at > dur) throw new Reject('INVALID_INPUT', `at (${sec(at)}) is after the end of source ${sourceLabel(m, r.id)} (${sec(dur)})`);
      const have = sameSourceFrame(m, r.id, at);
      if (have) throw new Reject('INVALID_STATE', `Frame ${have.id} already shows source ${r.id} at ${sec(have.c.at)}. Read it with read_content view { "frame": "${have.id}" }`);
    } else {
      at = timeInput(input.at, 'at (timeline seconds)');
      if (at > m.length + 0.0005) throw new Reject('INVALID_INPUT', `at (${sec(at)}) is after the end of the timeline (${sec(m.length)})`);
    }
    const dup = m.wants.find((w) => w.c.source === source && Math.abs(w.c.at - at) < 0.0015);
    if (dup) throw new Reject('INVALID_STATE', `Frame request ${dup.id} already asks for that moment. The screen fills it when the person has the work open`);
    if (m.frames.length >= MAX_FRAMES) throw new Reject('INVALID_STATE', `The work already has ${MAX_FRAMES} frames, the limit. Remove frames you do not need with frame.remove first`);
    return { changes: [{ id: id(0), type: 'want', prefix: 'wt', after: { source, at, note: noteInput(input.note, 'note', ctx) } satisfies WantContent }], summary: `Asked for a ${source ? `frame of source ${sourceLabel(m, source)} at ${sec(at)}` : `composited timeline frame at ${tcWords(at, m)}`} (${id(0)}). The screen captures it when the person has the work open; read it with read_content after the request is gone` };
  },

  'want.remove': (s, input) => {
    onlyKeys(input, ['want'], 'want.remove');
    const r = need(s, input.want, 'want', 'want');
    return { changes: [{ id: r.id, type: 'want', after: null }], summary: `Removed frame request ${r.id}` };
  },

  'want.fill': (s, input, id) => {
    onlyKeys(input, ['want', 'file', 'width', 'height', 'digest'], 'want.fill');
    const m = buildModel(s);
    const r = need(s, input.want, 'want', 'want');
    const w = r.content as WantContent;
    const { file } = frameFileInput(s, input.file);
    const spot = frameSpot(s, m, input, w.source, w.at);
    const fid = id(0);
    return {
      changes: [{ id: fid, type: 'frame', prefix: 'fr', after: { file, ...spot, why: 'want', region: null, ...sizeOf(input) } satisfies FrameContent }, { id: r.id, type: 'want', after: null }],
      summary: `Captured frame ${fid} for request ${r.id}: ${spot.source ? `source ${sourceLabel(m, spot.source)} at ${sec(spot.at)}` : `timeline at ${sec(spot.at)}`}`,
    };
  },

  'frame.add': (s, input, id) => {
    onlyKeys(input, ['file', 'source', 'at', 'digest', 'why', 'region', 'width', 'height'], 'frame.add');
    const m = buildModel(s);
    const { file } = frameFileInput(s, input.file);
    if (input.why !== 'auto' && input.why !== 'selection' && input.why !== 'want') throw new Reject('INVALID_INPUT', `why is auto (captured by the screen on its own), selection (made when the person sent a selection) or want. Got: ${got(input.why)}`);
    const spot = frameSpot(s, m, input, input.source, input.at);
    if (spot.source && input.why === 'auto') {
      const have = sameSourceFrame(m, spot.source, spot.at);
      if (have) throw new Reject('INVALID_STATE', `Frame ${have.id} already shows source ${spot.source} at ${sec(have.c.at)}`);
      const autos = m.frames.filter((f) => f.c.why === 'auto').length;
      if (autos >= AUTO_FRAMES) throw new Reject('INVALID_STATE', `The work already has ${AUTO_FRAMES} automatic frames, the limit for them. Frames requested with want.add still work`);
    }
    let region: unknown = null;
    if (input.region !== undefined && input.region !== null) {
      const list = Array.isArray(input.region) ? input.region : [input.region];
      if (list.length > 16) throw new Reject('INVALID_INPUT', 'region is one shape or a list of up to 16 shapes');
      for (const x of list) { const p = shapeProblem(x); if (p) throw new Reject('INVALID_INPUT', `region ${p}`); }
      region = input.region;
    }
    const fid = id(0);
    return { changes: [{ id: fid, type: 'frame', prefix: 'fr', after: { file, ...spot, why: input.why, region, ...sizeOf(input) } satisfies FrameContent }], summary: `Added frame ${fid} (${input.why}): ${spot.source ? `source ${sourceLabel(m, spot.source)} at ${sec(spot.at)}` : `timeline at ${sec(spot.at)}`}` };
  },

  'frame.remove': (s, input) => {
    onlyKeys(input, ['frame', 'frames'], 'frame.remove');
    if ((input.frame === undefined) === (input.frames === undefined)) throw new Reject('INVALID_INPUT', 'Give frame (one id) or frames (a list of ids)');
    const ids = input.frames !== undefined ? idList(input.frames, 'frames', MAX_FRAMES) : [need(s, input.frame, 'frame', 'frame').id];
    for (const x of ids) need(s, x, 'frame', 'frames');
    return { changes: ids.map((x) => ({ id: x, type: 'frame', after: null })), summary: `Removed ${many(ids.length, 'frame')}. The picture files stay with the work` };
  },

  'render.set': (s, input, id) => {
    onlyKeys(input, ['file', 'by', 'digest', 'width', 'height', 'fps', 'duration', 'audio'], 'render.set');
    const m = buildModel(s);
    if (input.by !== 'screen' && input.by !== 'ai') throw new Reject('INVALID_INPUT', `by is "ai" (you made the mp4 yourself, for example with ffmpeg) or "screen" (the person's screen made it with Make MP4). Got: ${got(input.by)}`);
    if (m.length <= 0) throw new Reject('INVALID_STATE', 'The timeline is empty, so there is no finished video to record. Place clips first');
    const file = renderFileInput(s, m, input.file);
    const now = renderDigest(m);
    const screen = input.by === 'screen';
    let digest: string;
    if (screen) {
      if (typeof input.digest !== 'string' || !DIGEST.test(input.digest)) throw new Reject('INVALID_INPUT', `digest is the render digest of the edit the screen drew (vcRenderDigest, 8 lowercase hex digits). Got: ${got(input.digest)}`);
      digest = input.digest;
    } else {
      if (input.digest !== undefined) throw new Reject('INVALID_INPUT', 'Leave digest out when by is "ai": the logic records the edit as it is now, the edit you made the file from');
      digest = now;
    }
    // 화면은 만든 값을 모두 보낸다. AI 는 모르면 빼고, 그때는 완성 설정과 완성 영상의 길이로 둔다
    const given = (k: string, words: string) => {
      if (input[k] === undefined && screen) throw new Reject('INVALID_INPUT', `${k} is required when by is "screen": ${words}`);
      return input[k] !== undefined;
    };
    const width = given('width', 'pixels of the mp4') ? numInput(input.width, 'width (pixels of the mp4)', 16, 7680, { integer: true }) : m.p.width;
    const height = given('height', 'pixels of the mp4') ? numInput(input.height, 'height (pixels of the mp4)', 16, 7680, { integer: true }) : m.p.height;
    const fps = given('fps', 'frames per second of the mp4') ? vcR3(numInput(input.fps, 'fps (frames per second of the mp4)', 1, 240)) : m.p.fps;
    const duration = given('duration', 'seconds of the mp4') ? vcR3(numInput(input.duration, 'duration (seconds of the mp4)', 0, MAX_TIME, { above: true })) : m.length;
    let audio: RenderContent['audio'] = null;
    if (given('audio', `the sound in it: ${RENDER_AUDIO.join(', ')}`) && input.audio !== null) {
      if (!(RENDER_AUDIO as readonly unknown[]).includes(input.audio)) throw new Reject('INVALID_INPUT', `audio is ${RENDER_AUDIO.join(', ')} (none: no sound track)${screen ? '' : ', or null when you do not know'}. Got: ${got(input.audio)}`);
      audio = input.audio as RenderContent['audio'];
    }
    const content: RenderContent = { file, digest, by: input.by, width, height, fps, duration, audio };
    const changes: Change[] = m.render ? [{ id: m.render.id, type: 'render', after: content }] : [{ id: id(0), type: 'render', prefix: 'rd', after: content }];
    const notes: string[] = [];
    if (!screen && (width !== m.p.width || height !== m.p.height || fps !== m.p.fps)) notes.push(`the output settings are ${m.p.width}x${m.p.height} at ${fmt(m.p.fps)} fps`);
    if (!screen && Math.abs(duration - m.length) > 1 / m.p.fps + 0.0005) notes.push(`the timeline is ${sec(m.length)} long`);
    const old = m.render && m.render.c.file !== file ? `. The previous file ${m.render.c.file} stays with the work` : '';
    const sound = audio === 'none' ? ', no sound' : audio ? `, ${audio === 'aac' ? 'AAC' : 'Opus'} sound` : '';
    return {
      changes,
      summary: `Recorded the finished mp4 ${file}, made by ${screen ? "the person's screen" : 'you'}: ${width}x${height} at ${fmt(fps)} fps, ${sec(duration)}${sound}. ${digest === now ? 'It matches the current edit' : 'It was made from an older edit, so it is out of date'}${notes.length ? `. Note: ${notes.join('; ')}` : ''}${old}${screen ? '' : '. Tell the person the file is ready: they can save it into the work folder with the save icon, and give the full_path from add_file when it had one'}`,
    };
  },

  'render.clear': (s, input) => {
    onlyKeys(input, [], 'render.clear');
    const m = buildModel(s);
    if (!m.render) throw new Reject('INVALID_STATE', 'No finished mp4 is recorded, so there is nothing to clear');
    return { changes: [{ id: m.render.id, type: 'render', after: null }], summary: `Removed the record of the finished mp4 (${m.render.c.file}). The file stays with the work` };
  },
};

/** 완성 mp4 의 파일: 작업의 파일이고 mp4 이며, 원본으로 쓰는 파일이 아니다. 원본이 이 컴퓨터에 없으면 사람이 내려받지 못하므로 받지 않는다. */
function renderFileInput(s: S, m: Model, v: unknown): string {
  if (typeof v !== 'string' || !FILE_ID.test(v)) throw new Reject('INVALID_INPUT', `file is the id of a work file such as file-9: the finished mp4 (the screen adds it with Make MP4; you add your own with add_file). Got: ${got(v)}`);
  const f = s.files?.[v];
  if (!f) throw new Reject('TARGET_NOT_FOUND', `${v} is not a file of this work. Add the mp4 first (write it inside this screen's folder, screen_folder.full_path in describe_document, and add_file it), then send render.set with the file id it gives`);
  const type = f.mediaType.split(';')[0].trim().toLowerCase();
  if (!RENDER_TYPES.includes(type)) throw new Reject('INVALID_INPUT', `${v} (${JSON.stringify(f.fileName)}) is ${f.mediaType}, not an mp4 video. The finished file must be ${RENDER_TYPES.join(', ')}: give it a name that ends in .mp4`);
  if (f.originalRemoved) throw new Reject('INVALID_STATE', `The original of ${v} (${JSON.stringify(f.fileName)}) is not on this computer, so the person could not save it`);
  const src = m.sources.find((x) => x.c.file === v);
  if (src) throw new Reject('INVALID_INPUT', `${v} is the file of source ${sourceLabel(m, src.id)}, not a finished video made from the edit`);
  return v;
}

const tcWords = (t: number, m: Model) => tc(t, m.p.fps);

/** 새 record 들의 자리(조작이 고치지 않는 것)를 위해 내보낸다. */
export { need, byIdNumber, handles };
