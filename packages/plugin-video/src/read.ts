// AI 가 읽는 글(docs/ko/plugins/video.md 6절, 8절): project 의 글과 화면에서 가리킨 곳의 설명. 시각은 초와 시간 표기(마지막은 장면 번호)를 함께 적고,
// 클립마다 그 아래 원본의 시각, 정지 장면이 있는지, 장면 전환에 원본이 모자란지를 적는다. AI 는 영상을 보지 못하므로 글만 읽고도 조작을 보낼 수 있게 쓴다.
import type { StateSnapshot } from '@aic/plugin-sdk';
import { audioAt, composeAt, vcClipEnd, vcClipLength, vcR3, vcSceneDigest, vcSourceTime, vcTimecode, vcToSource, vcItemAt, type SceneItem } from './compose.js';
import { clipLabel, nearestFrame, renderDigest, sourceLabel, trackLabel, type ClipContent, type FrameContent, type Model, type Node } from './model.ts';
import { handles, shapeProblem } from './ops.ts';
import { AUTO_FRAMES, fmt, isObject, many, MAX_FRAMES, q, sec, span, srcTc, tc } from './values.ts';

export type Star = (id: string) => string;
type Files = StateSnapshot['files'];

export const READ_HEAD = 'Times are seconds. Timecode is HH:MM:SS.FF, where FF is the frame inside that second; "frame N" counts frames from 0. Record ids are in parentheses.';

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}...` : t);
const lenOf = (c: ClipContent) => vcClipLength(c);
const endOf = (c: ClipContent) => vcClipEnd(c);

/** 원본 한 줄. */
export function sourceLine(m: Model, id: string, files: Files, star: Star): string {
  const n = m.sourceById.get(id)!;
  const c = n.c;
  const meta = c.meta;
  const bits: string[] = [];
  if (c.kind === 'image') bits.push(meta?.width && meta.height ? `${meta.width}x${meta.height} picture` : 'picture');
  else if (!meta) bits.push('length and size not known yet: the screen reads them when the person opens the work, then you can place it');
  else {
    if (meta.duration !== null) bits.push(`${sec(meta.duration)} long${meta.fps ? ` (${vcTimecode(meta.duration, meta.fps)})` : ''}`);
    if (meta.width && meta.height) bits.push(`${meta.width}x${meta.height}`);
    if (meta.fps) bits.push(`${fmt(meta.fps)} fps`);
    if (c.kind === 'video') bits.push(meta.hasAudio === true ? 'with sound' : meta.hasAudio === false ? 'no sound' : 'sound unknown');
  }
  const f = files?.[c.file];
  if (f?.originalRemoved) bits.push(`the original of ${c.file} is not on this computer, so the screen cannot play it`);
  const frames = m.framesBySource.get(id) ?? [];
  if (c.kind === 'video') bits.push(frames.length ? `${many(frames.length, 'frame')} captured` : 'no frames captured yet');
  const used = m.clips.filter((x) => x.c.source === id).map((x) => x.id);
  bits.push(used.length ? `used by ${used.length > 8 ? `${used.slice(0, 8).join(', ')} and ${used.length - 8} more` : used.join(', ')}` : 'not on the timeline');
  return `- (${id})${star(id)} ${q(c.name)} ${c.kind}, file ${c.file}${f ? ` (${f.fileName}, ${f.mediaType})` : ''}: ${bits.join('; ')}`;
}

const styleWords = (s: NonNullable<ClipContent['text']>) => {
  const w = [`${fmt(s.size)}px`, s.weight >= 600 ? `weight ${s.weight}` : `weight ${s.weight}`, s.color, s.font];
  if (s.italic) w.push('italic');
  if (s.stroke && s.stroke.width > 0) w.push(`outline ${s.stroke.color} ${fmt(s.stroke.width)}px`);
  if (s.shadow) w.push(`shadow ${s.shadow.color}`);
  if (s.box) w.push(`band ${s.box.color}`);
  if (s.align !== 'center') w.push(`align ${s.align}`);
  if (s.width !== null) w.push(`wraps at ${fmt(s.width)}px`);
  return w.join(', ');
};

const keyWords = (m: Model, target: string) => {
  const byProp = m.keysByTarget.get(target);
  if (!byProp || !byProp.size) return [];
  return [...byProp].map(([prop, list]) => `${prop} keys: ${list.map((k) => `(${k.id}) ${typeof k.c.value === 'number' ? fmt(k.c.value) : JSON.stringify(k.c.value)} at ${sec(k.c.t)}${k === list[list.length - 1] ? '' : ` ${k.c.ease}`}`).join(', ')}`);
};

const regionWords = (r: { shape: string; x: number; y: number; w: number; h: number } | null) => (r ? `${r.shape} x ${fmt(r.x)}, y ${fmt(r.y)}, ${fmt(r.w)}x${fmt(r.h)}` : 'whole clip');

/** 클립 하나의 원본 장면이 처음, 가운데, 끝에 있는지(정지 장면). */
function frameCover(m: Model, c: Node<ClipContent>): string {
  if (!c.c.source) return '';
  const src = m.sourceById.get(c.c.source)?.c;
  if (!src || src.kind !== 'video') return '';
  const len = lenOf(c.c);
  const fps = src.meta?.fps ?? null;
  const tol = Math.max(0.25, fps ? 1 / fps : 0.04);
  const word = (u: number) => {
    const st = vcSourceTime(m.cp, { id: c.id, ...c.c }, u).time;
    if (st === null) return 'none';
    const near = nearestFrame(m, c.c.source!, st);
    return near && near.gap <= tol ? near.frame.id : 'none';
  };
  return `frames: in ${word(0)}, middle ${word(len / 2)}, out ${word(Math.max(0, len - 0.001))}`;
}

/** 클립 한 줄(과 그 아래 줄: 키프레임, 효과). */
export function clipLines(m: Model, c: Node<ClipContent>, star: Star, indent = '  '): string[] {
  const fps = m.p.fps;
  const x = c.c;
  const len = lenOf(x);
  const parts: string[] = [];
  if (!x.source) {
    parts.push(`text ${q(cut(x.text?.value ?? '', 300))}`);
    if (x.text) parts.push(styleWords(x.text));
  } else {
    const src = m.sourceById.get(x.source)?.c;
    if (src?.kind === 'image') parts.push(`${sourceLabel(m, x.source)} picture`);
    else {
      const sf = src?.meta?.fps ?? null;
      parts.push(`${sourceLabel(m, x.source)} source ${srcTc(x.in, sf)} to ${srcTc(x.out, sf)}`);
      if (x.speed !== 1) parts.push(`speed ${fmt(x.speed)}`);
      if (x.reverse) parts.push('reversed (silent)');
      if (x.freeze !== null) parts.push(`frozen on source ${sec(x.freeze)} (silent)`);
    }
    if (x.muted) parts.push('muted');
    else if (x.volume !== 1) parts.push(`volume ${fmt(x.volume)}`);
  }
  const tf = x.transform;
  const place: string[] = [];
  if (tf.x !== null || tf.y !== null) place.push(`center x ${tf.x === null ? 'middle' : fmt(tf.x)}, y ${tf.y === null ? 'middle' : fmt(tf.y)}`);
  if (tf.scale !== 1) place.push(`scale ${fmt(tf.scale)}`);
  if (tf.rotate) place.push(`rotate ${fmt(tf.rotate)}`);
  if (tf.opacity !== 1) place.push(`opacity ${fmt(tf.opacity)}`);
  if (x.source && (tf.crop.left || tf.crop.top || tf.crop.right || tf.crop.bottom)) place.push(`crop left ${fmt(tf.crop.left)}, top ${fmt(tf.crop.top)}, right ${fmt(tf.crop.right)}, bottom ${fmt(tf.crop.bottom)}`);
  if (x.source && tf.fit !== 'contain') place.push(`fit ${tf.fit}`);
  if (place.length) parts.push(place.join(', '));
  if (x.fadeIn) parts.push(`fade in ${sec(x.fadeIn)}`);
  if (x.fadeOut) parts.push(`fade out ${sec(x.fadeOut)}`);
  const cover = frameCover(m, c);
  if (cover) parts.push(cover);
  const out = [`${indent}- (${c.id})${star(c.id)} ${sec(x.start)} to ${sec(vcR3(x.start + len))} (${vcTimecode(x.start, fps)} to ${vcTimecode(x.start + len, fps)}, ${sec(len)}): ${parts.join('; ')}`];
  for (const k of keyWords(m, c.id)) out.push(`${indent}    ${k}`);
  for (const fx of m.effectsByClip.get(c.id) ?? []) {
    out.push(`${indent}    effect (${fx.id})${star(fx.id)} ${fx.c.kind} amount ${fmt(fx.c.amount)}, ${regionWords(fx.c.region)}`);
    for (const k of keyWords(m, fx.id)) out.push(`${indent}      ${k}`);
  }
  return out;
}

/** 장면 전환 한 줄. 쓰이지 않으면 까닭을, 원본이 모자라면 멈춘 시간을 적는다. */
export function transitionLine(m: Model, id: string, star: Star, indent = '  '): string {
  const tr = m.transitionById.get(id)!;
  const bad = m.ix.inactive.find((x) => x.id === id);
  if (bad) return `${indent}- transition (${id})${star(id)} ${tr.c.kind} ${sec(tr.c.length)} between ${tr.c.before} and ${tr.c.after}: NOT USED, ${bad.why}. Move the clips together or remove it`;
  const a = m.clipById.get(tr.c.before)!;
  const b = m.clipById.get(tr.c.after)!;
  const half = m.ix.half.get(id) ?? tr.c.length / 2;
  const notes: string[] = [];
  const hA = handles(m, a.c).tail;
  const hB = handles(m, b.c).head;
  if (hA === null) notes.push(`${a.id}'s source length is unknown, so its last frame may hold`);
  else if (hA < half - 0.0005) notes.push(`${a.id}'s last frame holds for ${sec(half - hA)} (not enough source after its out)`);
  if (hB === null) notes.push(`${b.id}'s source length is unknown, so its first frame may hold`);
  else if (hB < half - 0.0005) notes.push(`${b.id}'s first frame holds for ${sec(half - hB)} (not enough source before its in)`);
  return `${indent}- transition (${id})${star(id)} ${tr.c.kind} ${sec(tr.c.length)} centered on the cut at ${sec(b.c.start)} between ${a.id} and ${b.id} (${sec(b.c.start - half)} to ${sec(b.c.start + half)})${notes.length ? `. ${notes.join('; ')}` : ''}`;
}

export function frameLine(m: Model, f: Node<FrameContent>, star: Star): string {
  const where = f.c.source ? `source ${sourceLabel(m, f.c.source)} at ${srcTc(f.c.at, m.sourceById.get(f.c.source)?.c.meta?.fps ?? null)}` : `timeline at ${tc(f.c.at, m.p.fps)}, ${frameCurrent(m, f) ? 'matches the current edit' : 'OUTDATED: the edit at that moment changed since'}`;
  return `- (${f.id})${star(f.id)} ${f.c.why} frame of ${where}, ${f.c.width}x${f.c.height}, file ${f.c.file}${f.c.region ? ', with the pointed region drawn on it' : ''}`;
}

/** 완성 영상의 정지 장면이 지금 편집과 같은 장면인지. */
export const frameCurrent = (m: Model, f: Node<FrameContent>) => f.c.source !== null || f.c.digest === vcSceneDigest(composeAt(m.cp, f.c.at, m.ix));

/** 줄 하나의 글(줄의 클립과 장면 전환). */
export function trackLines(m: Model, id: string, star: Star): string[] {
  const t = m.trackById.get(id)!;
  const list = m.clipsByTrack.get(id) ?? [];
  const flags = [t.c.hidden ? 'HIDDEN (not drawn)' : '', t.c.muted ? 'MUTED' : '', t.c.volume !== 1 ? `volume ${fmt(t.c.volume)}` : ''].filter(Boolean);
  const out = [`- (${id})${star(id)} ${t.c.kind} track ${q(t.c.name)}${flags.length ? `, ${flags.join(', ')}` : ''}: ${many(list.length, 'clip')}${list.length ? `, ${sec(list[0].c.start)} to ${sec(list.reduce((a, c) => Math.max(a, endOf(c.c)), 0))}` : ''}`];
  for (const c of list) out.push(...clipLines(m, c, star));
  for (const tr of m.transitions) if (m.clipById.get(tr.c.before)?.c.track === id || m.clipById.get(tr.c.after)?.c.track === id) out.push(transitionLine(m, tr.id, star));
  return out;
}

/**
 * 완성 mp4 의 글(4.11절, 10절). 지금 편집과 같은지(만들 때의 지문과 지금의 지문), 누가 어떻게 만들었는지. 화면이 만든 것은 미리 보기와 같은 계산으로
 * 그렸고, AI 가 만든 것은 AI 가 편집을 따라 한 만큼만 같다.
 */
export function renderLines(m: Model, files: Files, star: Star): string[] {
  const r = m.render;
  if (!r) return ['Finished mp4: none yet. Ask the person to press Make MP4 (the film icon) on the screen, or build it yourself if you have a shell with ffmpeg (see the guide).'];
  const c = r.c;
  const f = files?.[c.file];
  const file = f ? `${c.file} (${f.fileName}, ${f.bytes} bytes)` : `${c.file} (not a file of this work any more)`;
  const sound = c.audio === 'none' ? 'no sound' : c.audio === 'aac' ? 'AAC sound' : c.audio === 'opus' ? 'Opus sound' : 'sound not stated';
  const how = c.by === 'screen'
    ? "made by the person's screen with Make MP4: H.264 video with every frame drawn by the same computation as the preview, so it looks like the preview"
    : 'made by you (the AI) with your own tools from the edit text: it matches the preview only as far as you reproduced the edit';
  const state = c.digest === renderDigest(m)
    ? (c.by === 'screen' ? 'UP TO DATE: it matches the current edit' : 'UP TO DATE: the edit has not changed since you recorded it')
    : `OUT OF DATE: the edit changed after it was made. ${c.by === 'screen' ? 'Ask the person to press Make MP4 again' : 'Make it again, or ask the person to press Make MP4'}`;
  return [`Finished mp4 (${r.id})${star(r.id)}: file ${file}, ${c.width}x${c.height} at ${fmt(c.fps)} fps, ${sec(c.duration)}, ${sound}, ${how}. ${state}. The person saves it into the work folder with the save icon on the screen.`];
}

/** project 의 글 전체. */
export function projectText(m: Model, files: Files, star: Star): string {
  const p = m.p;
  const lines: string[] = [];
  lines.push(`Video edit: output ${p.width}x${p.height} at ${fmt(p.fps)} fps, background ${p.background}${p.name ? `, named ${q(p.name)}` : ''}. Length ${tc(m.length, p.fps)}. ${READ_HEAD}`);
  lines.push(...renderLines(m, files, star));
  lines.push('', `Sources (${m.sources.length}):`);
  if (!m.sources.length) lines.push('- none yet. Ask the person to add a video with the + button on the screen, or add a picture file with add_file and then source.add');
  for (const s of m.sources) lines.push(sourceLine(m, s.id, files, star));
  lines.push('', `Tracks from the top (drawn over the ones below) to the bottom (${m.tracks.length}):`);
  if (!m.tracks.length) lines.push('- none yet. clip.add and text.add make one when needed');
  for (const t of [...m.tracks].reverse()) lines.push(...trackLines(m, t.id, star));
  lines.push('', `Marks (${m.marks.length}):`);
  if (!m.marks.length) lines.push('- none');
  for (const mk of m.marks) lines.push(`- (${mk.id})${star(mk.id)} ${q(mk.c.name)} ${mk.c.to === null ? tc(mk.c.from, p.fps) : span(mk.c.from, mk.c.to, p.fps)}${mk.c.note ? `: ${mk.c.note}` : ''}`);
  const autos = m.frames.filter((f) => f.c.why === 'auto').length;
  lines.push('', `Frames: ${m.frames.length} of ${MAX_FRAMES} (${autos} captured automatically, up to ${AUTO_FRAMES}).${autos >= AUTO_FRAMES ? ' Automatic capture has stopped at its limit; remove frames you no longer need with frame.remove so new clips get frames.' : ''} Read them with read_content (views at, from/to, clip, source, frame). Source frames:`);
  const bySrc = [...m.framesBySource].map(([sid, list]) => `${sid} ${list.length} (${list.slice(0, 12).map((f) => `${f.id} ${sec(f.c.at)}`).join(', ')}${list.length > 12 ? ', ...' : ''})`);
  lines.push(bySrc.length ? `- ${bySrc.join('\n- ')}` : '- none');
  if (m.timelineFrames.length) {
    lines.push('Timeline frames (composited by the screen):');
    for (const f of m.timelineFrames.slice(-20)) lines.push(frameLine(m, f, star));
    if (m.timelineFrames.length > 20) lines.push(`- and ${m.timelineFrames.length - 20} older ones`);
  }
  if (m.wants.length) {
    lines.push(`Frame requests waiting for the screen (${m.wants.length}):`);
    for (const w of m.wants) lines.push(`- (${w.id})${star(w.id)} ${w.c.source ? `source ${sourceLabel(m, w.c.source)} at ${sec(w.c.at)}` : `timeline at ${tc(w.c.at, p.fps)}`}${w.c.note ? `: ${w.c.note}` : ''}`);
  }
  return lines.join('\n');
}

// --- 가리킨 곳(aic.video/selection-1) ---

export const SELECTION_FORMAT = 'aic.video/selection-1';

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. 시각은 완성 영상의 초이고 영역은 완성 화면의 픽셀이다. 빈 칸은 뺀다.
 * - at: 사람이 보고 있던 시각(장면의 시작). playing: 보낼 때 재생 중이었는지.
 * - range: 시간 막대에서 고른 구간(장면 단위). regions: 멈춘 장면 위에 그린 모양과 그 시각. 둘 이상의 시각이면 움직임이다.
 * - audio: 소리 파형에서 고른 구간. records: 고른 기록(클립, 줄, 효과, 키프레임, 장면 전환, 표시). frames: 보낼 때 올린 정지 장면.
 * - labels: 그때의 이름(지워진 것을 적을 때).
 */
export interface VideoSelection {
  kind?: typeof SELECTION_FORMAT;
  format?: typeof SELECTION_FORMAT;
  rev?: string;
  at?: number;
  playing?: boolean;
  range?: { from: number; to: number };
  regions?: Array<Record<string, unknown> & { at: number; shape: string }>;
  audio?: { from: number; to: number };
  records?: string[];
  frames?: string[];
  labels?: Record<string, string>;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ids = (v: unknown, max: number) => v === undefined || (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x !== ''));

export function selectionProblem(v: unknown): string | null {
  if (!isObject(v) || (v.kind !== SELECTION_FORMAT && v.format !== SELECTION_FORMAT)) return `The selection kind is not ${SELECTION_FORMAT}`;
  const x = v as VideoSelection;
  if (x.rev !== undefined && typeof x.rev !== 'string') return 'rev of a selection must be text';
  if (x.at !== undefined && !(finite(x.at) && x.at >= 0)) return 'at of a selection is the timeline time in seconds (0 or more)';
  if (x.playing !== undefined && typeof x.playing !== 'boolean') return 'playing of a selection is true or false';
  for (const k of ['range', 'audio'] as const) {
    const r = x[k];
    if (r !== undefined && !(isObject(r) && finite(r.from) && finite(r.to) && r.from >= 0 && r.from <= r.to)) return `${k} of a selection is { from, to } in seconds, from not later than to`;
  }
  if (x.regions !== undefined) {
    if (!Array.isArray(x.regions) || x.regions.length > 16) return 'regions of a selection is a list of up to 16 shapes';
    for (const r of x.regions) {
      if (!isObject(r) || !finite(r.at)) return 'each region has at (timeline seconds)';
      const p = shapeProblem(r);
      if (p) return `region ${p}`;
    }
  }
  if (!ids(x.records, 200)) return 'records of a selection is a list of record ids';
  if (!ids(x.frames, 16)) return 'frames of a selection is a list of frame ids';
  if (x.labels !== undefined && !isObject(x.labels)) return 'labels of a selection is an object from id to text';
  return null;
}

/** 한 순간에 보이는 것을 글로: 클립마다 원본의 시각과 놓인 곳. */
function momentLines(m: Model, t: number, indent: string): string[] {
  const scene = composeAt(m.cp, t, m.ix);
  if (!scene.items.length) return [`${indent}nothing is drawn there (only the background ${m.p.background})`];
  return [...scene.items].reverse().map((it) => `${indent}${itemWords(m, it)}`);
}

export function itemWords(m: Model, it: SceneItem): string {
  const where = `center x ${fmt(it.x + it.offset.x)}, y ${fmt(it.y + it.offset.y)}${it.scale !== 1 ? `, scale ${fmt(it.scale)}` : ''}${it.rotate ? `, rotate ${fmt(it.rotate)}` : ''}${it.opacity < 1 ? `, opacity ${fmt(it.opacity)}` : ''}`;
  const tr = it.transition ? `, in transition ${it.transition.id} ${it.transition.kind} (${it.transition.role === 'out' ? 'leaving' : 'coming in'}, ${Math.round(it.transition.p * 100)}%)` : '';
  const fx = it.effects.length ? `, effects ${it.effects.map((e) => `${e.id} ${e.kind} ${fmt(e.amount)}${e.region ? ` in ${regionWords(e.region)}` : ''}`).join('; ')}` : '';
  if (it.type === 'text') return `text clip ${it.clip} on ${it.track}: ${q(cut(it.text!.value, 120))}, ${where}${tr}${fx}`;
  const src = m.sourceById.get(it.source!)?.c;
  const sf = src?.meta?.fps ?? null;
  const time = it.time === null || it.time === undefined ? 'picture' : `source time ${srcTc(it.time, sf)}${it.held ? ' (HELD: the source has no more frames here, the end frame is shown)' : ''}`;
  return `clip ${it.clip} on ${it.track}: ${sourceLabel(m, it.source!)} ${time}, drawn ${fmt(it.w!)}x${fmt(it.h!)} at ${where}${tr}${fx}`;
}

/** 영역 하나를 글로: 완성 화면의 픽셀과, 그 가운데 아래 클립의 원본 픽셀. */
function regionLine(m: Model, r: Record<string, unknown> & { at: number; shape: string }): string[] {
  const n = (v: unknown) => fmt(Number(v));
  let shape: string;
  let cx: number;
  let cy: number;
  let corners: Array<[number, number]> = [];
  if (r.shape === 'point') {
    shape = `point x ${n(r.x)}, y ${n(r.y)}`;
    cx = Number(r.x);
    cy = Number(r.y);
  } else if (r.shape === 'path') {
    const pts = r.points as Array<[number, number]>;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    shape = `freehand line of ${pts.length} points around x ${fmt(box.x)}, y ${fmt(box.y)}, ${fmt(box.w)}x${fmt(box.h)} (first point ${fmt(pts[0][0])}, ${fmt(pts[0][1])}, last ${fmt(pts[pts.length - 1][0])}, ${fmt(pts[pts.length - 1][1])})`;
    cx = box.x + box.w / 2;
    cy = box.y + box.h / 2;
    corners = [[box.x, box.y], [box.x + box.w, box.y + box.h]];
  } else {
    shape = `${r.shape} x ${n(r.x)}, y ${n(r.y)}, ${n(r.w)}x${n(r.h)}`;
    cx = Number(r.x) + Number(r.w) / 2;
    cy = Number(r.y) + Number(r.h) / 2;
    corners = [[Number(r.x), Number(r.y)], [Number(r.x) + Number(r.w), Number(r.y) + Number(r.h)]];
  }
  const out = [`- at ${tc(r.at, m.p.fps)}: ${shape} (output pixels, frame ${m.p.width}x${m.p.height}, top left is 0, 0)`];
  const scene = composeAt(m.cp, r.at, m.ix);
  const top = vcItemAt(scene, cx, cy);
  if (!top) out.push('  Under its center: only the background');
  else if (top.type === 'text') out.push(`  Under its center: text clip ${top.clip} ${q(cut(top.text!.value, 80))}`);
  else {
    const c = vcToSource(top, cx, cy);
    const ends = corners.map(([x, y]) => vcToSource(top, x, y));
    const src = m.sourceById.get(top.source!)?.c;
    out.push(`  Under its center: clip ${top.clip} (${sourceLabel(m, top.source!)}${top.time !== null && top.time !== undefined ? ` at source ${sec(top.time)}` : ''}), source pixel x ${fmt(c.sx!)}, y ${fmt(c.sy!)}${ends.length === 2 ? `; the shape covers source pixels x ${fmt(Math.min(ends[0].sx!, ends[1].sx!))} to ${fmt(Math.max(ends[0].sx!, ends[1].sx!))}, y ${fmt(Math.min(ends[0].sy!, ends[1].sy!))} to ${fmt(Math.max(ends[0].sy!, ends[1].sy!))}` : ''}${src?.meta?.width ? ` (source ${src.meta.width}x${src.meta.height})` : ' (source size not known yet, so these assume the frame size)'}`);
  }
  return out;
}

const MAX_LINES = 40;

export function describeSelection(s: StateSnapshot, m: Model, input: { selection: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as VideoSelection;
  const fps = m.p.fps;
  const targets: string[] = [];
  const gone: string[] = [];
  const add = (id: string) => { if (!targets.includes(id)) targets.push(id); };
  const lines: string[] = [];
  if (sel.rev) lines.push(`Selected at ${sel.rev}.${typeof input.current === 'string' && input.current !== sel.rev ? ` The edit has changed since then (now ${input.current}); the values below are the current ones.` : ''}`);
  const at = sel.at ?? sel.range?.from ?? 0;
  lines.push(`${sel.playing ? 'The video was PLAYING when the person sent this; the moment is approximate.' : 'Paused.'} The moment the person was looking at: ${tc(at, fps)}. What is drawn there, from the top:`);
  lines.push(...momentLines(m, at, '  '));
  // 구간
  if (sel.range) {
    const { from, to } = sel.range;
    const mid = vcR3((from + to) / 2);
    const last = Math.max(from, vcR3(to - 1 / fps));
    lines.push(`Selected time range: ${span(from, to, fps)}, ${sec(vcR3(to - from))} long, frames ${Math.floor(from * fps + 1e-6)} to ${Math.max(0, Math.ceil(to * fps - 1e-6) - 1)}.`);
    const clips = m.clips.filter((c) => c.c.start < to - 0.0005 && endOf(c.c) > from + 0.0005);
    if (clips.length) {
      lines.push(`Clips in it (${clips.length}):`);
      for (const c of clips.slice(0, MAX_LINES)) {
        add(c.id);
        lines.push(`- ${clipLabel(m, c.id)} on ${trackLabel(m, c.c.track)}, ${sec(c.c.start)} to ${sec(endOf(c.c))}`);
      }
      if (clips.length > MAX_LINES) lines.push(`- and ${clips.length - MAX_LINES} more`);
    } else lines.push('No clips in it.');
    for (const [word, t] of [['first frame', from], ['middle', mid], ['last frame', last]] as const) {
      lines.push(`At its ${word} ${tc(t, fps)}:`);
      lines.push(...momentLines(m, t, '  '));
    }
    const marks = m.marks.filter((x) => x.c.from <= to && from <= (x.c.to ?? x.c.from));
    if (marks.length) lines.push(`Marks in it: ${marks.map((x) => `(${x.id}) ${q(x.c.name)}`).join(', ')}.`);
  }
  // 영역
  const regions = sel.regions ?? [];
  if (regions.length) {
    const times = [...new Set(regions.map((r) => vcR3(r.at)))];
    if (times.length >= 2) lines.push(`MOTION: the person drew the region at ${times.length} different moments, so it shows how something moves (in time order):`);
    else if (sel.range) lines.push(`Region drawn while the range was selected, so it applies to the whole range ${span(sel.range.from, sel.range.to, fps)}:`);
    else lines.push('Region drawn on the paused frame:');
    const sorted = [...regions].sort((a, b) => a.at - b.at);
    for (const r of sorted.slice(0, 16)) lines.push(...regionLine(m, r));
    if (times.length >= 2) {
      const center = (r: Record<string, unknown>) => (r.shape === 'point' ? [Number(r.x), Number(r.y)] : r.shape === 'path' ? (() => { const p = r.points as number[][]; return [p.reduce((a, x) => a + x[0], 0) / p.length, p.reduce((a, x) => a + x[1], 0) / p.length]; })() : [Number(r.x) + Number(r.w) / 2, Number(r.y) + Number(r.h) / 2]);
      const a = center(sorted[0]);
      const b = center(sorted[sorted.length - 1]);
      lines.push(`The center moves ${fmt(b[0] - a[0])} px across and ${fmt(b[1] - a[1])} px down over ${sec(vcR3(sorted[sorted.length - 1].at - sorted[0].at))}. To follow it, key the x and y (or an effect region) at these moments with key.set.`);
    }
  }
  // 소리 구간
  if (sel.audio) {
    const { from, to } = sel.audio;
    lines.push(`Selected sound range: ${span(from, to, fps)} (${sec(vcR3(to - from))}). Sounding there:`);
    const seen = new Map<string, { a: number; b: number; vol: number[] }>();
    const steps = 8;
    for (let i = 0; i <= steps; i += 1) {
      const t = from + ((to - from) * i) / steps;
      for (const a of audioAt(m.cp, Math.min(t, Math.max(from, to - 1e-5)), m.ix)) {
        const x = seen.get(a.clip) ?? { a: a.time, b: a.time, vol: [] };
        x.a = Math.min(x.a, a.time);
        x.b = Math.max(x.b, a.time);
        x.vol.push(a.volume);
        seen.set(a.clip, x);
      }
    }
    if (!seen.size) lines.push('- nothing (no clip with sound plays there, or its track or clip is muted)');
    for (const [clip, x] of seen) {
      add(clip);
      lines.push(`- ${clipLabel(m, clip)}: source ${sec(x.a)} to ${sec(x.b)}, volume ${fmt(Math.min(...x.vol))} to ${fmt(Math.max(...x.vol))}`);
    }
  }
  // 고른 기록
  const recs = [...new Set(sel.records ?? [])];
  if (recs.length) {
    lines.push(`${many(recs.length, 'selected record')}:`);
    const star = () => '';
    for (const id of recs.slice(0, MAX_LINES)) {
      const was = sel.labels?.[id] ? q(sel.labels[id]) : 'name unknown';
      if (m.clipById.has(id)) { add(id); lines.push(...clipLines(m, m.clipById.get(id)!, star, '')); }
      else if (m.trackById.has(id)) { add(id); lines.push(trackLines(m, id, star)[0]); }
      else if (m.effectById.has(id)) { const fx = m.effectById.get(id)!; add(id); lines.push(`- effect (${id}) ${fx.c.kind} amount ${fmt(fx.c.amount)}, ${regionWords(fx.c.region)} on clip ${clipLabel(m, fx.c.clip)}`); }
      else if (m.keyById.has(id)) { const k = m.keyById.get(id)!; add(id); lines.push(`- keyframe (${id}) ${k.c.prop} of ${k.c.target} = ${typeof k.c.value === 'number' ? fmt(k.c.value) : JSON.stringify(k.c.value)} at ${sec(k.c.t)} into the clip, ${k.c.ease}`); }
      else if (m.transitionById.has(id)) { add(id); lines.push(transitionLine(m, id, star, '')); }
      else if (m.markById.has(id)) { const mk = m.markById.get(id)!; add(id); lines.push(`- mark (${id}) ${q(mk.c.name)} ${mk.c.to === null ? tc(mk.c.from, fps) : span(mk.c.from, mk.c.to, fps)}${mk.c.note ? `: ${mk.c.note}` : ''}`); }
      else if (m.sourceById.has(id)) { add(id); lines.push(sourceLine(m, id, s.files, star)); }
      else if (m.frameById.has(id)) { add(id); lines.push(frameLine(m, m.frameById.get(id)!, star)); }
      else { if (!gone.includes(id)) gone.push(id); lines.push(`- (${id}) ${was}: since removed`); }
    }
    if (recs.length > MAX_LINES) lines.push(`- and ${recs.length - MAX_LINES} more`);
  }
  // 보낼 때 올린 정지 장면
  const frames = sel.frames ?? [];
  if (frames.length) {
    const here = frames.filter((f) => m.frameById.has(f));
    for (const f of frames) if (!m.frameById.has(f) && !gone.includes(f)) gone.push(f);
    if (here.length) {
      lines.push(`The screen captured ${here.length === 1 ? 'this frame' : 'these frames'} of what the person saw${regions.length ? ', with the region drawn in red' : ''}. Look at ${here.length === 1 ? 'it' : 'them'} with read_content view { "frame": "<id>" }:`);
      for (const f of here) { add(f); lines.push(frameLine(m, m.frameById.get(f)!, () => '')); }
    }
  }
  // 무엇을 하면 되는지
  if (regions.length && !recs.length) lines.push('To change something in that region, find the clip under it (above), then use key.set for x, y, scale or crop, or effect.add with a region (output pixels) for blur, mosaic and color.');
  else if (sel.range && !recs.length) lines.push('To change only this range, split the clips at its edges with clip.split, or key the values at its first and last frame with key.set.');
  else if (!recs.length && !regions.length && !sel.audio) lines.push('The person pointed at this moment. Read their words for what to change here.');
  return { text: lines.join('\n'), targets, gone };
}
