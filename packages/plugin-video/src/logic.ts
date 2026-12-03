// 동영상의 논리(docs/ko/plugins/video.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 원본 파일은 고치지 않고 편집은 record 로 쌓는다: 완성 설정(project), 원본(source), 줄(track), 클립(clip), 키프레임(key), 효과(effect),
// 장면 전환(transition), 표시(mark), 정지 장면(frame), 장면 요청(want), 완성 mp4(render). 장면을 합성하는 계산은 compose.js 하나이고 화면도 같은 글을 쓴다.
// 완성 mp4 의 바이트는 화면이 만들어(WebCodecs) 작업의 파일로 올리고 render.set 으로 적는다. 논리는 지문으로 지금 편집과 같은지만 본다.
// 논리는 영상을 풀지 못하므로 AI 에게 보이는 그림은 화면이 떠서 올린 정지 장면으로 만든다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection: 화면이 보낸 가리킨 곳(aic.video/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput: 이야기판, 한 순간의 합성, 장면 모음 SVG.
// - readContent: 글과 정지 장면(파일)과 합성 그림.
import type { CallContext, Description, PlanResult, PluginLogic, ProjectResult, StateSnapshot, Violation } from '@aic/plugin-sdk';
import type { ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { composeAt, vcClipEnd, vcPrepare, vcR3, vcSceneDigest, vcTimecode, VC_CLIP_PROPS, VC_EASES, VC_EFFECT_PROPS, VC_EFFECTS, VC_TOUCH, VC_TRANSITIONS } from './compose.js';
import { buildModel, renderDigest, sourceLabel, trackLabel, type ClipContent, type EffectContent, type KeyContent, type Model, type TransitionContent } from './model.ts';
import { OPERATIONS } from './ops.ts';
import { clipLines, describeSelection, frameCurrent, frameLine, itemWords, projectText, READ_HEAD, renderLines, sourceLine, trackLines, transitionLine, type Star } from './read.ts';
import { Assets, clipFrames, momentSvg, sheetSvg, spread, storyboardSvg, timelineOf } from './render.ts';
import { AUTO_FRAMES, DEFAULT_PROJECT, EFFECT_RANGE, fmt, isObject, many, MAX_CLIPS, MAX_EFFECTS, MAX_FRAMES, MAX_KEYS, MAX_MARKS, MAX_SOURCES, MAX_TRACKS, MAX_TRANSITIONS, MAX_WANTS, q, Reject, RENDER_AUDIO, sec, span, srcTc, tc } from './values.ts';

export const PACKAGE_ID = 'aic.video';
export const VERSION = '0.1.3';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Video';
const SVG_MEDIA = 'image/svg+xml; charset=utf-8';

type S = StateSnapshot;

// --- 검사 ---

const CLIP_REF_TYPES = ['clip', 'key', 'effect', 'transition'];

function refsOf(r: RecordValue): ContentRef[] {
  const c = r.content as Record<string, unknown>;
  const out: ContentRef[] = [];
  const ref = (to: unknown, kind: string) => { if (typeof to === 'string' && to) out.push({ from: r.id, to, kind }); };
  if (r.type === 'clip') { ref(c.track, 'track'); ref(c.source, 'source'); }
  else if (r.type === 'key') ref(c.target, 'target');
  else if (r.type === 'effect') ref(c.clip, 'clip');
  else if (r.type === 'transition') { ref(c.before, 'before'); ref(c.after, 'after'); }
  else if (r.type === 'frame' || r.type === 'want') ref(c.source, 'source');
  return out;
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  const byType = new Map<string, RecordValue[]>();
  for (const r of Object.values(candidate.records)) byType.set(r.type, [...(byType.get(r.type) ?? []), r]);
  const list = (t: string) => byType.get(t) ?? [];
  const first = (rs: RecordValue[]) => rs.map((x) => x.id).find((x) => changedSet.has(x)) ?? rs[0]?.id ?? '';
  const limits: Array<[string, number, string]> = [
    ['source', MAX_SOURCES, 'sources'], ['track', MAX_TRACKS, 'tracks'], ['clip', MAX_CLIPS, 'clips'], ['key', MAX_KEYS, 'keyframes'], ['effect', MAX_EFFECTS, 'effects'],
    ['transition', MAX_TRANSITIONS, 'transitions'], ['mark', MAX_MARKS, 'marks'], ['frame', MAX_FRAMES, 'frames'], ['want', MAX_WANTS, 'frame requests'],
  ];
  for (const [type, max, word] of limits) if (list(type).length > max) err(first(list(type)), `too_many_${type}s`, `A video edit can have at most ${max} ${word} (there would be ${list(type).length}). Remove some first`);
  if (list('project').length > 1) err(first(list('project')), 'second_project', 'There is only one project record. Change it with project.set');
  if (list('render').length > 1) err(first(list('render')), 'second_render', 'There is only one finished mp4 record. render.set replaces it');
  const is = (id: unknown, type: string) => typeof id === 'string' && candidate.records[id]?.type === type;
  const touchedTracks = new Set<string>();
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    const c = r.content as Record<string, unknown>;
    if (r.type === 'clip') {
      const clip = c as unknown as ClipContent;
      if (!is(clip.track, 'track')) { err(id, 'dangling_ref', `Clip ${id} is on track ${String(clip.track)}, which does not exist`); continue; }
      if (clip.source !== null && !is(clip.source, 'source')) { err(id, 'dangling_ref', `Clip ${id} uses source ${String(clip.source)}, which does not exist`); continue; }
      const kind = (candidate.records[clip.track].content as { kind: string }).kind;
      const sk = clip.source ? (candidate.records[clip.source].content as { kind: string }).kind : null;
      if ((sk === null) !== (kind === 'text') || (kind === 'video' && sk === 'audio') || (kind === 'audio' && sk === 'image')) err(id, 'wrong_track', `Clip ${id} (${sk ?? 'text'}) cannot be on ${kind} track ${clip.track}`);
      if (!(clip.out > clip.in) || !(clip.speed > 0)) err(id, 'bad_clip', `Clip ${id} has no length`);
      touchedTracks.add(clip.track);
    } else if (r.type === 'key') {
      const k = c as unknown as KeyContent;
      const t = candidate.records[k.target];
      if (!t || (t.type !== 'clip' && t.type !== 'effect')) err(id, 'dangling_ref', `Keyframe ${id} belongs to ${k.target}, which is not a clip or an effect any more`);
      else if (!(t.type === 'clip' ? VC_CLIP_PROPS : VC_EFFECT_PROPS).includes(k.prop)) err(id, 'bad_key', `Keyframe ${id}: ${t.type} has no property ${k.prop}`);
    } else if (r.type === 'effect') {
      if (!is((c as unknown as EffectContent).clip, 'clip')) err(id, 'dangling_ref', `Effect ${id} belongs to clip ${String(c.clip)}, which does not exist`);
    } else if (r.type === 'transition') {
      const tr = c as unknown as TransitionContent;
      if (!is(tr.before, 'clip') || !is(tr.after, 'clip')) err(id, 'dangling_ref', `Transition ${id} joins ${tr.before} and ${tr.after}, and one of them does not exist`);
    } else if (r.type === 'frame' || r.type === 'want') {
      if (c.source !== null && !is(c.source, 'source')) err(id, 'dangling_ref', `${r.type === 'frame' ? 'Frame' : 'Frame request'} ${id} points to source ${String(c.source)}, which does not exist`);
    }
  }
  // 지운 record 를 남은 record 가 가리키면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) {
    for (const r of Object.values(candidate.records)) {
      if (changedSet.has(r.id)) continue;
      for (const ref of refsOf(r)) if (gone.has(ref.to)) err(r.id, 'dangling_ref', `${r.type} ${r.id} points to removed ${ref.to}. Remove or change it in the same request (clip.remove, track.remove and source.remove take what belongs to them)`);
    }
  }
  // 같은 줄의 클립은 겹치지 않는다(고친 클립이 있는 줄만 본다)
  if (touchedTracks.size) {
    const byTrack = new Map<string, Array<{ id: string; a: number; b: number }>>();
    for (const r of list('clip')) {
      const c = r.content as ClipContent;
      if (!touchedTracks.has(c.track)) continue;
      byTrack.set(c.track, [...(byTrack.get(c.track) ?? []), { id: r.id, a: c.start, b: vcClipEnd(c) }]);
    }
    for (const [track, clips] of byTrack) {
      clips.sort((x, y) => x.a - y.a);
      for (let i = 1; i < clips.length; i += 1) {
        const p = clips[i - 1];
        const x = clips[i];
        if (x.a < p.b - VC_TOUCH) err(changedSet.has(x.id) ? x.id : p.id, 'overlap', `Clips ${p.id} (${sec(p.a)} to ${sec(vcR3(p.b))}) and ${x.id} (${sec(x.a)} to ${sec(vcR3(x.b))}) overlap on track ${track}. Clips on one track cannot overlap; move one, put it on another track, or use ripple`);
      }
    }
  }
  return out;
}

// --- 읽기 ---

export const MAX_TARGETS = 20;

/**
 * project().json: 화면이 그대로 composeAt 에 넣는 작업(cp)과 그 밖의 목록. render 는 완성 mp4 의 record 이고, renderDigest 는 지금 편집의 지문이다
 * (render.digest 와 같으면 완성 파일이 지금 편집과 같다). 편집 전체를 적어 구하므로 완성 파일이 있을 때만 구하고, 없으면 null 이다. 화면도 같은
 * 계산(vcRenderDigest)으로 구한다.
 */
export function screenJson(m: Model) {
  return {
    version: 1,
    name: m.p.name,
    cp: m.cp,
    render: m.render ? { id: m.render.id, ...m.render.c } : null,
    renderDigest: m.render ? renderDigest(m) : null,
    sources: m.sources.map((s) => ({ id: s.id, ...s.c })),
    tracks: m.tracks.map((t) => ({ id: t.id, ...t.c })),
    marks: m.marks.map((x) => ({ id: x.id, ...x.c })),
    frames: m.frames.map((f) => ({ id: f.id, ...f.c })),
    wants: m.wants.map((w) => ({ id: w.id, ...w.c })),
    inactive: m.ix.inactive,
    length: m.length,
    limits: { frames: MAX_FRAMES, autoFrames: AUTO_FRAMES },
  };
}
export type ScreenJson = ReturnType<typeof screenJson>;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star: Star = (id) => (starred.has(id) ? ' *' : '');
  const m = buildModel(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (!ids.length) return { text: projectText(m, s.files, star), json: screenJson(m), scopeLabel: 'The whole video edit' };
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `You can read at most ${MAX_TARGETS} scope targets at once (got ${ids.length})`);
  const lines: string[] = [`Video edit: output ${m.p.width}x${m.p.height} at ${fmt(m.p.fps)} fps, length ${tc(m.length, m.p.fps)}. ${READ_HEAD}`];
  const records: string[] = [];
  for (const id of ids) {
    if (m.sourceById.has(id)) { lines.push(sourceLine(m, id, s.files, star)); records.push(id); }
    else if (m.trackById.has(id)) { lines.push(...trackLines(m, id, star)); records.push(id, ...(m.clipsByTrack.get(id) ?? []).map((c) => c.id)); }
    else if (m.clipById.has(id)) { lines.push(`On ${trackLabel(m, m.clipById.get(id)!.c.track)}:`, ...clipLines(m, m.clipById.get(id)!, star, '')); records.push(id); for (const tr of m.transitions) if (tr.c.before === id || tr.c.after === id) { lines.push(transitionLine(m, tr.id, star, '')); records.push(tr.id); } }
    else if (m.effectById.has(id)) { const c = m.clipById.get(m.effectById.get(id)!.c.clip); if (c) lines.push(...clipLines(m, c, star, '')); records.push(id); }
    else if (m.keyById.has(id)) { const k = m.keyById.get(id)!; const c = m.clipById.get(k.c.target) ?? m.clipById.get(m.effectById.get(k.c.target)?.c.clip ?? ''); if (c) lines.push(...clipLines(m, c, star, '')); records.push(id); }
    else if (m.transitionById.has(id)) { lines.push(transitionLine(m, id, star, '')); records.push(id); }
    else if (m.markById.has(id)) { const mk = m.markById.get(id)!; lines.push(`- (${id})${star(id)} mark ${q(mk.c.name)} ${mk.c.to === null ? tc(mk.c.from, m.p.fps) : span(mk.c.from, mk.c.to, m.p.fps)}${mk.c.note ? `: ${mk.c.note}` : ''}`); records.push(id); }
    else if (m.frameById.has(id)) { lines.push(frameLine(m, m.frameById.get(id)!, star)); records.push(id); }
    else if (m.wantById.has(id)) { const w = m.wantById.get(id)!; lines.push(`- (${id})${star(id)} frame request: ${w.c.source ? `source ${sourceLabel(m, w.c.source)} at ${sec(w.c.at)}` : `timeline at ${tc(w.c.at, m.p.fps)}`}`); records.push(id); }
    else if (m.render && m.render.id === id) { lines.push(...renderLines(m, s.files, star)); records.push(id); }
    else throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${JSON.stringify(id)}. A scope is the id of a source (src1), track (tk1), clip (cl1), effect, keyframe, transition, mark, frame, frame request or the finished mp4 record (rd1)`);
  }
  return { text: lines.join('\n'), json: screenJson(m), scopeLabel: `Read ${ids.join(', ')}`, records: [...new Set(records)] };
}

// --- 보기 조건(view) ---

const VIEWS = [
  { summary: 'One moment: what is drawn where, the source time under each clip, and a picture composed from the captured frames (it says how far each frame used is from the wanted source time)', input: { at: 'Timeline time in seconds' }, example: { at: 2 } },
  { summary: 'A time range: the clips in it and pictures of up to 8 moments spread over it. read_image gives a storyboard of the range', input: { from: 'Start, timeline seconds', to: 'End, timeline seconds' }, example: { from: 0, to: 4 } },
  { summary: 'One clip: its values, keyframes and effects, and the captured frames of the part of the source it uses (with their timeline times)', input: { clip: 'A clip id such as cl1' }, example: { clip: 'cl1' } },
  { summary: 'One source: its facts and its captured frames in time order. A picture source shows the picture', input: { source: 'A source id such as src1' }, example: { source: 'src1' } },
  { summary: 'One captured frame at the size it was captured, with the region the person drew if any', input: { frame: 'A frame id such as fr1' }, example: { frame: 'fr1' } },
];
const VIEW_KEYS = ['at', 'from', 'to', 'clip', 'source', 'frame'];

type View = { kind: 'at'; at: number } | { kind: 'range'; from: number; to: number } | { kind: 'clip'; id: string } | { kind: 'source'; id: string } | { kind: 'frame'; id: string };
type Fail = { error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE'; summary: string };

function viewInput(m: Model, view: Record<string, unknown>): View | Fail {
  const keys = Object.keys(view);
  const extra = keys.filter((k) => !VIEW_KEYS.includes(k));
  if (extra.length) return { error: 'INVALID_INPUT', summary: `The view does not know: ${extra.join(', ')}. It takes one of { at }, { from, to }, { clip }, { source }, { frame }` };
  const groups = [keys.includes('at'), keys.includes('from') || keys.includes('to'), keys.includes('clip'), keys.includes('source'), keys.includes('frame')].filter(Boolean).length;
  if (groups !== 1) return { error: 'INVALID_INPUT', summary: `Give one kind of view: { at }, { from, to }, { clip }, { source } or { frame }. Got: ${JSON.stringify(view)}` };
  const num = (k: string) => (typeof view[k] === 'number' && Number.isFinite(view[k] as number) ? (view[k] as number) : null);
  const end = m.length;
  if (keys.includes('at')) {
    const at = num('at');
    if (at === null) return { error: 'INVALID_INPUT', summary: `at is timeline seconds (a number). Got: ${JSON.stringify(view.at)}` };
    if (end <= 0) return { error: 'INVALID_STATE', summary: 'The timeline is empty. Place clips with clip.add or text.add first' };
    if (at < 0 || at > end) return { error: 'INVALID_INPUT', summary: `at is 0 to ${fmt(end)} (the length of the timeline). Got: ${fmt(at)}` };
    return { kind: 'at', at: Math.min(at, Math.max(0, end - 0.001)) };
  }
  if (keys.includes('from') || keys.includes('to')) {
    if (end <= 0) return { error: 'INVALID_STATE', summary: 'The timeline is empty. Place clips with clip.add or text.add first' };
    const from = view.from === undefined ? 0 : num('from');
    const to = view.to === undefined ? end : num('to');
    if (from === null || to === null) return { error: 'INVALID_INPUT', summary: 'from and to are timeline seconds (numbers)' };
    if (from < 0 || to > end + 0.001 || !(from < to)) return { error: 'INVALID_INPUT', summary: `from and to are 0 to ${fmt(end)} with from earlier than to. Got: ${fmt(from)} to ${fmt(to)}` };
    return { kind: 'range', from, to: Math.min(to, end) };
  }
  for (const [k, kind, has, word] of [['clip', 'clip', (x: string) => m.clipById.has(x), 'clips'], ['source', 'source', (x: string) => m.sourceById.has(x), 'sources'], ['frame', 'frame', (x: string) => m.frameById.has(x), 'frames']] as const) {
    if (!keys.includes(k)) continue;
    const v = view[k];
    if (typeof v !== 'string' || v === '') return { error: 'INVALID_INPUT', summary: `${k} is an id such as ${k === 'clip' ? 'cl1' : k === 'source' ? 'src1' : 'fr1'}. Got: ${JSON.stringify(v)}` };
    if (!has(v)) {
      const list = k === 'clip' ? [...m.clipById.keys()] : k === 'source' ? [...m.sourceById.keys()] : [...m.frameById.keys()];
      // 사람의 화면이 방금 올린 것은 합치기 전에는 AI 의 상태에 없다
      return { error: 'TARGET_NOT_FOUND', summary: `There is no ${k} ${v} in your current state. ${word[0].toUpperCase()}${word.slice(1)}: ${list.slice(0, 30).join(', ') || 'none'}${list.length > 30 ? ', ...' : ''}. If the person's screen just added it, merge their changes first (apply_operation with no steps) and read again` };
    }
    return { kind, id: v } as View;
  }
  return { error: 'INVALID_INPUT', summary: 'Unknown view' };
}

/** 장면 하나를 글로: 무엇이 어디에 있고 그 아래 원본의 시각. */
function momentText(m: Model, t: number): string[] {
  const scene = composeAt(m.cp, t, m.ix);
  const lines = [`At ${tc(t, m.p.fps)} (moment digest ${vcSceneDigest(scene)}), from the top:`];
  if (!scene.items.length) lines.push(`- nothing is drawn (background ${m.p.background})`);
  for (const it of [...scene.items].reverse()) lines.push(`- ${itemWords(m, it)}`);
  return lines;
}

const frameLabel = (m: Model, id: string) => {
  const f = m.frameById.get(id)!;
  return f.c.source ? `${f.id} source ${f.c.source} ${sec(f.c.at)}` : `${f.id} timeline ${sec(f.c.at)}`;
};

/** 한 원본의 장면 모음에 붙일 글(그 장면이 완성 영상의 어디에 쓰이는지). */
function sourceFrameLabel(m: Model, f: { id: string; c: { source: string | null; at: number } }) {
  const uses = m.clips.filter((c) => c.c.source === f.c.source).map((c) => ({ c, t: timelineOf(m, c.id, f.c.at) })).filter((x) => x.t !== null);
  return `${f.id} ${sec(f.c.at)}${uses.length ? ` = ${uses.slice(0, 2).map((x) => `${x.c.id}@${sec(x.t!)}`).join(' ')}` : ''}`;
}

const metaOf = (req: { revision?: string } | undefined) => `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}`;
const withMeta = (svg: string, req: { revision?: string } | undefined) => svg.replace('<svg xmlns="http://www.w3.org/2000/svg"', `<svg xmlns="http://www.w3.org/2000/svg" data-made-by="${metaOf(req)}"`);

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  const format = req?.format ?? 'svg';
  if (format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `${TITLE} gives svg pictures only (a storyboard, one composed moment, or a sheet of frames). It does not make ${String(req?.format)}. The finished mp4 is made by the person's screen with Make MP4 (or by you with ffmpeg and render.set); see the guide` };
  const m = buildModel(s);
  const view = req?.view;
  let drawn;
  let fileName = 'storyboard.svg';
  if (view !== undefined && view !== null && !(isObject(view) && Object.keys(view).length === 0)) {
    if (!isObject(view)) return { error: 'INVALID_INPUT' as const, summary: `The view is an object like { "at": 2 }. Got: ${JSON.stringify(view)}` };
    const v = viewInput(m, view);
    if ('error' in v) return v;
    if (v.kind === 'at') { drawn = momentSvg(m, v.at); fileName = `moment-${fmt(v.at)}s.svg`; }
    else if (v.kind === 'range') { drawn = storyboardSvg(m, v.from, v.to); fileName = `storyboard-${fmt(v.from)}s-${fmt(v.to)}s.svg`; }
    else if (v.kind === 'clip') {
      const c = m.clipById.get(v.id)!;
      drawn = c.c.source && m.sourceById.get(c.c.source)?.c.kind === 'video'
        ? sheetSvg(`Frames of clip ${v.id} (${sourceLabel(m, c.c.source)} source ${sec(c.c.in)} to ${sec(c.c.out)}), labels: frame, source time = clip@timeline time`, spread(clipFrames(m, v.id), 48).map((f) => ({ frame: f, label: `${f.id} ${sec(f.c.at)} = ${v.id}@${sec(timelineOf(m, v.id, f.c.at) ?? c.c.start)}` })))
        : storyboardSvg(m, c.c.start, vcClipEnd(c.c));
      fileName = `clip-${v.id}.svg`;
    } else if (v.kind === 'source') {
      const src = m.sourceById.get(v.id)!;
      if (src.c.kind === 'image') {
        const a = new Assets();
        const w = src.c.meta?.width ?? 640;
        const h = src.c.meta?.height ?? 360;
        drawn = { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${a.use(src.c.file)}" width="${w}" height="${h}"/></svg>`, assets: a.list(), notes: [] };
      } else drawn = sheetSvg(`Frames of source ${sourceLabel(m, v.id)}, labels: frame, source time = clip@timeline time`, spread(m.framesBySource.get(v.id) ?? [], 48).map((f) => ({ frame: f, label: sourceFrameLabel(m, f) })));
      fileName = `source-${v.id}.svg`;
    } else {
      const f = m.frameById.get(v.id)!;
      const a = new Assets();
      drawn = { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${f.c.width}" height="${f.c.height}" viewBox="0 0 ${f.c.width} ${f.c.height}"><image href="${a.use(f.c.file)}" width="${f.c.width}" height="${f.c.height}"/></svg>`, assets: a.list(), notes: [] };
      fileName = `frame-${v.id}.svg`;
    }
  } else {
    if (m.length <= 0) return { error: 'INVALID_STATE' as const, summary: 'The timeline is empty. Place clips with clip.add or text.add first, or see a source with view { "source": "src1" }' };
    drawn = storyboardSvg(m, 0, m.length);
  }
  return { ok: true as const, mediaType: SVG_MEDIA, fileName, content: withMeta(drawn.svg, req), ...(drawn.assets.length ? { assets: drawn.assets } : {}) };
}

// --- 내용 읽기(read_content) ---

/** read_content 한 번에 담는 그림(코어의 한도 8). */
export const MAX_PICTURES = 8;
type Part = { type: 'text'; text: string } | { type: 'svg'; svg: string; label?: string } | { type: 'file'; file: string; label?: string };

function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }) {
  const m = buildModel(s);
  const star: Star = () => '';
  const parts: Part[] = [];
  const assets = new Assets();
  const hasView = req?.view && Object.keys(req.view).length > 0;
  if (!hasView) {
    const text = [projectText(m, s.files, star), '', 'To see more: read_content with view { "at": seconds } for one moment, { "from", "to" } for a range, { "clip" }, { "source" } or { "frame" }. read_image takes the same views.'];
    if (m.length > 0) {
      const d = storyboardSvg(m, 0, m.length, assets);
      text.push('', 'The picture below is the storyboard: tracks from the top, each clip with a captured frame from its middle, marks on top.');
      if (d.notes.length) text.push(...d.notes);
      parts.push({ type: 'text', text: text.join('\n') }, { type: 'svg', svg: d.svg, label: 'storyboard' });
    } else parts.push({ type: 'text', text: text.join('\n') });
    return { parts, ...(assets.list().length ? { assets: assets.list() } : {}) };
  }
  const v = viewInput(m, req.view!);
  if ('error' in v) return v;
  const fps = m.p.fps;
  if (v.kind === 'at') {
    const text = momentText(m, v.at);
    const d = momentSvg(m, v.at, 960, assets);
    text.push('', `Picture 1 is that moment composed from the captured frames${d.notes.length ? `: ${d.notes.join('; ')}` : ''}.`);
    parts.push({ type: 'text', text: text.join('\n') }, { type: 'svg', svg: d.svg, label: `moment ${sec(v.at)}` });
    // 그 순간의 원본 장면들(가장 가까운 것)과 그 시각에 화면이 합성한 장면
    const scene = composeAt(m.cp, v.at, m.ix);
    const digest = vcSceneDigest(scene);
    const exact = m.timelineFrames.filter((f) => Math.abs(f.c.at - v.at) < 0.5 / fps);
    for (const f of exact) if (parts.length < 1 + MAX_PICTURES) parts.push({ type: 'file', file: f.c.file, label: `${f.id}: timeline frame at ${sec(f.c.at)} composited by the screen${f.c.digest === digest ? ' (matches the current edit)' : ' (OUTDATED: the edit changed since)'}` });
    const used = new Set<string>();
    for (const it of [...scene.items].reverse()) {
      if (it.type !== 'media' || !it.source || parts.length >= 1 + MAX_PICTURES) continue;
      const src = m.sourceById.get(it.source)?.c;
      if (src?.kind === 'image') { if (!used.has(src.file)) { used.add(src.file); parts.push({ type: 'file', file: src.file, label: `${it.clip}: picture ${src.name}` }); } continue; }
      if (it.time === null || it.time === undefined) continue;
      const list = m.framesBySource.get(it.source) ?? [];
      const near = list.length ? list.reduce((a, f) => (Math.abs(f.c.at - it.time!) < Math.abs(a.c.at - it.time!) ? f : a)) : null;
      if (near && !used.has(near.c.file)) { used.add(near.c.file); parts.push({ type: 'file', file: near.c.file, label: `${it.clip}: ${near.id} source ${sec(near.c.at)} (wanted ${sec(it.time)}, ${sec(vcR3(Math.abs(near.c.at - it.time)))} away)` }); }
    }
    return { parts, ...(assets.list().length ? { assets: assets.list() } : {}) };
  }
  if (v.kind === 'range') {
    const text = [`Range ${span(v.from, v.to, fps)}, ${sec(vcR3(v.to - v.from))} long.`];
    const clips = m.clips.filter((c) => c.c.start < v.to - 0.0005 && vcClipEnd(c.c) > v.from + 0.0005);
    text.push(`Clips in it (${clips.length}):`);
    for (const c of clips.slice(0, 60)) text.push(...clipLines(m, c, star));
    if (clips.length > 60) text.push(`- and ${clips.length - 60} more; narrow the range`);
    const k = Math.max(2, Math.min(MAX_PICTURES, Math.round((v.to - v.from) / 0.5) + 1));
    const times = [...new Set(Array.from({ length: k }, (_, i) => vcR3(Math.min(v.to - 1 / fps, v.from + ((v.to - v.from) * i) / (k - 1)))))].map((t) => Math.max(v.from, t));
    text.push('', `Pictures: the range composed from captured frames at ${times.map((t) => sec(t)).join(', ')}.`);
    const pics: Part[] = [];
    for (const t of times) {
      const d = momentSvg(m, t, 640, assets);
      pics.push({ type: 'svg', svg: d.svg, label: `moment ${sec(t)}` });
      if (d.notes.some((x) => x.includes('no frame'))) text.push(`At ${sec(t)}: ${d.notes.filter((x) => x.includes('no frame')).join('; ')}`);
    }
    parts.push({ type: 'text', text: text.join('\n') }, ...pics);
    return { parts, assets: assets.list() };
  }
  if (v.kind === 'clip') {
    const c = m.clipById.get(v.id)!;
    const text = [`Clip on ${trackLabel(m, c.c.track)}:`, ...clipLines(m, c, star, '')];
    for (const tr of m.transitions) if (tr.c.before === v.id || tr.c.after === v.id) text.push(transitionLine(m, tr.id, star, ''));
    const src = c.c.source ? m.sourceById.get(c.c.source)?.c : null;
    if (src?.kind === 'image') { text.push('', 'The picture below is the source picture.'); parts.push({ type: 'text', text: text.join('\n') }, { type: 'file', file: src.file, label: `${v.id}: picture ${src.name}` }); return { parts }; }
    if (!src || src.kind !== 'video') {
      const d = momentSvg(m, Math.min(vcClipEnd(c.c) - 0.001, c.c.start + 0.001), 960, assets);
      text.push('', 'The picture below is the clip at its start.');
      parts.push({ type: 'text', text: text.join('\n') }, { type: 'svg', svg: d.svg, label: `${v.id} at its start` });
      return { parts, assets: assets.list() };
    }
    const frames = spread(clipFrames(m, v.id), MAX_PICTURES);
    text.push('', frames.length ? `The pictures below are captured frames of the part of the source it uses, in source time order: ${frames.map((f) => `${f.id} source ${srcTc(f.c.at, src.meta?.fps ?? null)}${timelineOf(m, v.id, f.c.at) !== null ? ` (timeline ${sec(timelineOf(m, v.id, f.c.at)!)})` : ''}`).join(', ')}.` : `No frames of this part of the source are captured yet. Ask with want.add { "source": "${c.c.source}", "at": ${fmt(c.c.in)} } and read again when the request is gone.`);
    parts.push({ type: 'text', text: text.join('\n') }, ...frames.map((f) => ({ type: 'file' as const, file: f.c.file, label: `${f.id} source ${sec(f.c.at)}` })));
    return { parts };
  }
  if (v.kind === 'source') {
    const src = m.sourceById.get(v.id)!;
    const text = [sourceLine(m, v.id, s.files, star)];
    if (src.c.kind === 'image') { parts.push({ type: 'text', text: text.join('\n') }, { type: 'file', file: src.c.file, label: `${v.id} ${src.c.name}` }); return { parts }; }
    const all = m.framesBySource.get(v.id) ?? [];
    const frames = spread(all, MAX_PICTURES);
    text.push(`All its frames (${all.length}): ${all.map((f) => sourceFrameLabel(m, f)).join(', ') || 'none yet'}.`);
    if (frames.length) text.push(`Pictures below: ${frames.map((f) => `${f.id} ${sec(f.c.at)}`).join(', ')}. For others use view { "frame": "<id>" }.`);
    parts.push({ type: 'text', text: text.join('\n') }, ...frames.map((f) => ({ type: 'file' as const, file: f.c.file, label: `${f.id} source ${sec(f.c.at)}` })));
    return { parts };
  }
  const f = m.frameById.get(v.id)!;
  const text = [frameLine(m, f, star)];
  if (f.c.region) text.push(`The region the person drew is painted on it in red: ${JSON.stringify(f.c.region)}.`);
  if (f.c.source === null) text.push(...momentText(m, f.c.at).map((l, i) => (i === 0 ? `Now, ${l[0].toLowerCase()}${l.slice(1)}` : l)), frameCurrent(m, f) ? 'The frame matches the current edit.' : 'The edit at that moment has changed since the frame was captured; ask for a new one with want.add if you need to see it now.');
  parts.push({ type: 'text', text: text.join('\n') }, { type: 'file', file: f.c.file, label: frameLabel(m, f.id) });
  return { parts };
}

// --- 안내 ---

const AI_GUIDE = [
  'This screen edits videos (mp4) with the person. The person watches, points and talks; you do the editing with operations. Source files are never changed: the edit is records, and the screen previews it by drawing every frame from them.',
  'You cannot see video. You see it in four ways: the text of read_concept (output settings, sources, tracks, clips with the source time they use, keyframes, effects, transitions, marks, frames); still frames that the person\'s screen captures from the sources (read_content); SVG pictures (read_image: a storyboard by default, or one moment composed from frames with view { "at": seconds }); and what the person pointed at (read_selection).',
  'How a moment is made. Tracks are drawn from the bottom to the top; text tracks hold text clips and captions, audio tracks only sound. A clip puts part of a source (in to out, in source seconds) on the timeline at start; its length on the timeline is (out - in) / speed. reverse plays it backwards (silent), freeze holds one source frame (silent). x and y are the center of the clip in output pixels (null is the middle of the frame); scale 1 fits the picture in the frame (fit contain; cover fills it; none keeps source pixels); crop cuts source pixels from each side. fadeIn and fadeOut fade picture and sound.',
  'Keyframes (key.set) change x, y, scale, rotate, opacity, crop and volume of a clip over time, and amount and region of an effect. at is seconds from the clip start (or give time on the timeline). Between keyframes the value moves with the ease of the earlier keyframe (linear, ease-in, ease-out, ease-in-out, hold); before the first and after the last it stays. key.set sets several properties of one moment at once. Effects: brightness, contrast, saturation, blur, mosaic, grayscale, on the whole clip or in a region (rect or ellipse in output pixels), for example a mosaic over a face that follows it with region keyframes.',
  'A transition sits on the cut between two clips that touch on one track: half of its length before the cut and half after. The clips then use source frames beyond their in and out; if the source has none left there, the end frame holds and the text says so (trim the clips to make room).',
  'Order of work. 1) When the person says "this", "here" or "this part", call read_selection first: it gives the timeline time and timecode, the source time under every clip, the region in output pixels and in source pixels, the selected records, and the ids of frames the screen captured of what the person saw. 2) Look with read_content: view { "frame" } for those frames, { "at" } for a moment, { "clip" } or { "source" } for frames of a clip or a source. A moment without a captured frame shows "no frame": ask for it with want.add (source and source time, or only a timeline time for a frame composited by the screen), then read again after the request is gone; the screen fills requests while the person has the work open. Frames and sources come from the person\'s screen as the person\'s changes: when read_concept says there are changes by other participants not yet in the shared history, merge them first (apply_operation with no steps), or read_content will not find the new frames. 3) Edit. 4) Check: read_image with view { "at" } composes the moment from captured frames; for an exact check ask for a timeline frame with want.add without source. Do not read pictures after every small change; read_concept is cheap.',
  'Timing. Clips on one track cannot overlap. clip.add and text.add without start append at the end of the track; ripple: true pushes the later clips on that track to make room (ripple: "all" moves every track and the marks). clip.remove with ripple closes the gap. clip.split cuts one clip in two; clip.trim cuts or extends its head or tail; clip.move moves it (close: true closes the gap it leaves). Times are seconds rounded to 1 ms; the text shows timecode HH:MM:SS.FF and frame numbers, and a frame starts at frame / fps.',
  'Sources. The person adds video files on the screen. You can add a file yourself with add_file and then source.add with its file id: a video or sound only from inside the work folder, a picture from anywhere. Anything you make yourself for this screen (an mp4, a sound, a picture) you write inside this screen\'s folder first (screen_folder.full_path of this screen in describe_document; read describe_document again after add_instance), never in a temp folder, and then add it with add_file. AIC decides by size where it keeps the file. When the add_file answer has full_path, tell the person that path. A new video\'s length, size, fps and sound are filled in by the screen when it opens the file (source.probe); until then give clip.add an out or a length. Pictures have no source time: give length.',
  'Text. text.add puts one text clip on a text track; captions.add puts many timed lines on a new text track in one step (white with a black outline near the bottom by default). Write text and names in the language the person uses. Marks name a moment or a range; the person adds them too.',
  'The finished mp4. There are two ways to get it. 1) Ask the person to press Make MP4 (the film icon) on the screen. Their screen draws every frame with the same computation as the preview, encodes H.264 video with AAC sound (Opus when the browser has no AAC encoder; no sound track when nothing is audible), adds the file to the work and records it with render.set; the person saves it into the work folder with the save icon. This is the way to prefer. 2) If you have a shell with ffmpeg and the person wants you to, build it yourself from the edit text (read_concept gives every clip with its source times, keyframes, effects, transitions and text), write the .mp4 inside this screen\'s folder (screen_folder.full_path) so add_file accepts it, add it with add_file, send render.set { "file": "<its id>", "by": "ai" } (give width, height, fps, duration and audio if you know them), and tell the person the file is ready: they can save it into the work folder with the save icon, and when the add_file answer has full_path, give that path too. Your file matches the preview only as far as you reproduced the edit (fonts, eases, effects and transitions are drawn by the screen\'s own computation), so say so. read_concept says whether the recorded mp4 is up to date with the current edit and who made it; when it is out of date, make it again the same way. render.clear removes the record (the file stays with the work).',
].join(' ');

const TIME_INPUT = {
  in: 'source time where the clip starts using the source (seconds). 0 if left out. Not for pictures',
  out: 'source time where it stops (seconds, later than in). The end of the source if left out (when its length is known). Give out or length',
  length: 'length on the timeline (seconds) instead of out: out = in + length x speed. Required for pictures (5 if left out)',
  speed: 'playing speed 0.1 to 10 (1 normal). The timeline length is (out - in) / speed',
  reverse: 'true plays the part backwards (no sound)',
  freeze: 'a source time to hold for the whole clip (no sound), or null',
};
const PLACE_INPUT = {
  x: 'center x in output pixels, or null for the middle',
  y: 'center y in output pixels, or null for the middle',
  scale: 'size, 0.01 to 20. 1 fits the frame (see fit)',
  rotate: 'degrees clockwise',
  opacity: '0 to 1',
  crop: '{ left, top, right, bottom } source pixels cut from each side',
  fit: 'contain (whole picture, the default), cover (fill the frame) or none (source pixels as they are)',
};
const SOUND_INPUT = { volume: '0 to 4 (1 as recorded)', muted: 'true silences the clip', fadeIn: 'seconds to fade in from black and silence', fadeOut: 'seconds to fade out' };
const STYLE_INPUT = {
  font: 'font family, "sans-serif" if left out', size: 'pixels, 48 if left out', weight: '100 to 900 (400 normal, 700 bold), 600 if left out', italic: 'true or false', color: 'text color like "#ffffff"',
  stroke: '{ color, width } outline, or null', shadow: '{ color, blur, x, y }, or null', box: '{ color, padding } band behind each line, like { "color": "#00000099" }, or null', align: 'left, center or right', width: 'pixels where lines wrap; 90% of the frame if left out',
};

const DESCRIPTION: Description & { views: typeof VIEWS } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  aiGuide: AI_GUIDE,
  views: VIEWS,
  markGuide: `Names and text are plain text. For a record made in the same request, give "as" a $name and use it in later operations. Eases: ${VC_EASES.join(', ')}. Effects: ${VC_EFFECTS.join(', ')}. Transitions: ${VC_TRANSITIONS.join(', ')}.`,
  operations: [
    { op: 'project.set', input: { name: 'name of the video', width: 'output width in pixels, even, 16 to 3840', height: 'output height in pixels, even, 16 to 3840', fps: 'frames per second, 1 to 60 (29.97 is fine)', background: 'color behind everything, like "#000000"' }, summary: 'Changes the output settings. Clip times stay in seconds', example: [{ op: 'project.set', input: { width: 1920, height: 1080, fps: 30 } }] },
    { op: 'source.add', input: { file: 'work file id (file-3) of a video, picture or sound', name: 'name to show. The file name if left out', kind: 'video, image or audio. Found from the file if left out; "audio" uses only the sound of a video', meta: 'for the screen: { duration, width, height, fps, hasAudio } if already known' }, summary: 'Makes a source from a work file so clips can use it. The person usually does this on the screen', example: [{ op: 'source.add', as: '$logo', input: { file: 'file-4', name: 'Logo' } }] },
    { op: 'source.probe', input: { source: 'source id', duration: 'seconds', width: 'pixels', height: 'pixels', fps: 'frames per second or null', hasAudio: 'true, false or null' }, summary: 'For the screen: records the length, size, fps and sound of a video it opened' },
    { op: 'source.rename', input: { source: 'source id', name: 'new name' }, summary: 'Renames a source' },
    { op: 'source.remove', input: { source: 'source id', clips: '"remove" to remove the clips that use it too. Without it, a used source is not removed' }, summary: 'Removes a source with its frames. The file stays with the work' },
    { op: 'track.add', input: { kind: 'video, text or audio', name: 'name. "Video 2" and so on if left out', above: 'put it right above this track (drawn over it). On top if left out', below: 'put it right below this track' }, summary: 'Adds a track', example: [{ op: 'track.add', input: { kind: 'video', name: 'Overlay' } }] },
    { op: 'track.update', input: { track: 'track id', name: 'new name', hidden: 'true hides the track (not drawn)', muted: 'true silences it', volume: '0 to 4' }, summary: 'Changes a track. Only the fields you give change' },
    { op: 'track.move', input: { track: 'track id', above: 'track to put it right above', below: 'track to put it right below' }, summary: 'Changes the drawing order of tracks', example: [{ op: 'track.move', input: { track: 'tk2', above: 'tk1' } }] },
    { op: 'track.remove', input: { track: 'track id', clips: '"remove" to remove its clips too' }, summary: 'Removes a track' },
    {
      op: 'clip.add',
      input: { source: 'source id', track: 'track id. The lowest video track (or first audio track for sound) if left out; made if there is none', start: 'timeline seconds. The end of the track if left out', ...TIME_INPUT, ...PLACE_INPUT, ...SOUND_INPUT, ripple: 'true pushes the later clips on the track to make room; "all" moves every track and the marks' },
      summary: 'Puts part of a source on the timeline',
      example: [
        { op: 'clip.add', as: '$a', input: { source: 'src1', in: 12, out: 18.5 } },
        { op: 'clip.add', input: { source: 'src1', in: 40, length: 3, speed: 0.5 } },
      ],
    },
    { op: 'clip.update', input: { clip: 'clip id', ...TIME_INPUT, ...PLACE_INPUT, ...SOUND_INPUT, text: 'text clips: the words', ...STYLE_INPUT, ripple: 'true moves the later clips when the length changes' }, summary: 'Changes a clip. Only the fields you give change. It does not move it (clip.move does)', example: [{ op: 'clip.update', input: { clip: 'cl2', scale: 1.2, fadeOut: 0.5 } }] },
    { op: 'clip.move', input: { clip: 'clip id', start: 'new start (timeline seconds)', by: 'seconds to move (positive is later), instead of start', track: 'another track of a fitting kind', ripple: 'true pushes the later clips at the new place', close: 'true closes the gap it leaves (start is then counted after that)', clips: 'several clip ids to move together with by' }, summary: 'Moves a clip in time or to another track', example: [{ op: 'clip.move', input: { clip: 'cl3', start: 10, ripple: true } }] },
    { op: 'clip.split', input: { clip: 'clip id', at: 'timeline seconds inside the clip' }, summary: 'Cuts a clip in two at a moment. Keyframes and effects go to both parts', example: [{ op: 'clip.split', input: { clip: 'cl1', at: 4.5 } }] },
    { op: 'clip.trim', input: { clip: 'clip id', head: 'timeline seconds to cut from the start (negative extends it, using source before its in)', tail: 'seconds to cut from the end (negative extends)', ripple: 'true keeps the start and moves the later clips' }, summary: 'Shortens or extends a clip at its start or end', example: [{ op: 'clip.trim', input: { clip: 'cl2', head: 0.5, ripple: true } }] },
    { op: 'clip.remove', input: { clip: 'clip id', clips: 'several clip ids instead', ripple: 'true closes the gap on that track; "all" on every track' }, summary: 'Removes clips with their keyframes, effects and transitions', example: [{ op: 'clip.remove', input: { clip: 'cl4', ripple: true } }] },
    { op: 'text.add', input: { text: 'the words (line breaks are fine)', start: 'timeline seconds. Required', length: 'seconds, 3 if left out', track: 'text track id. The top text track if left out; made if there is none', x: 'center x, middle if left out', y: 'center y, middle if left out', scale: 'size', rotate: 'degrees', opacity: '0 to 1', fadeIn: 'seconds', fadeOut: 'seconds', ...STYLE_INPUT, ripple: 'true pushes later text clips' }, summary: 'Adds a text clip', example: [{ op: 'text.add', input: { text: 'Chapter 1', start: 0, length: 2.5, size: 72, weight: 700, fadeIn: 0.3, fadeOut: 0.3 } }] },
    { op: 'captions.add', input: { lines: 'list of { from, to, text } in timeline seconds, up to 500, not overlapping', track: 'an existing text track. A new "Captions" track if left out', name: 'name of the new track', x: 'center x', y: 'center y. 88% of the height if left out', ...STYLE_INPUT }, summary: 'Adds many captions at once', example: [{ op: 'captions.add', input: { lines: [{ from: 0.5, to: 2.8, text: 'Hello, everyone.' }, { from: 3, to: 5.2, text: 'Today we cook rice.' }] } }] },
    {
      op: 'key.set',
      input: { target: 'clip id or effect id', at: 'seconds from the clip start', time: 'timeline seconds instead of at', x: 'center x', y: 'center y', scale: 'size', rotate: 'degrees', opacity: '0 to 1', crop: '{ left, top, right, bottom }', volume: '0 to 4', amount: 'effect amount', region: 'effect region { shape, x, y, w, h }', ease: `how the value moves to the next keyframe: ${VC_EASES.join(', ')}. linear for a new keyframe if left out` },
      summary: 'Sets the values of one moment. For each property it changes the keyframe at that time or makes one',
      example: [
        { op: 'key.set', input: { target: 'cl1', at: 0, scale: 1, x: 640, ease: 'ease-in-out' } },
        { op: 'key.set', input: { target: 'cl1', at: 4, scale: 1.3, x: 700 } },
      ],
    },
    { op: 'key.update', input: { key: 'keyframe id', at: 'new seconds from the clip start', time: 'or new timeline seconds', value: 'new value in the shape of its property', ease: 'new ease' }, summary: 'Changes one keyframe' },
    { op: 'key.remove', input: { key: 'keyframe id', keys: 'several ids', target: 'or a clip or effect id: removes its keyframes', prop: 'with target: only this property' }, summary: 'Removes keyframes. Without keyframes a property goes back to the clip\'s own value', example: [{ op: 'key.remove', input: { target: 'cl1', prop: 'scale' } }] },
    { op: 'effect.add', input: { clip: 'video or picture clip id', kind: VC_EFFECTS.join(', '), amount: Object.entries(EFFECT_RANGE).map(([k, r]) => `${k}: ${r.words}`).join('; '), region: 'null for the whole clip, or { shape: "rect" or "ellipse", x, y, w, h } in output pixels' }, summary: 'Adds an effect to a clip', example: [{ op: 'effect.add', as: '$blur', input: { clip: 'cl2', kind: 'mosaic', amount: 20, region: { shape: 'ellipse', x: 520, y: 140, w: 180, h: 220 } } }, { op: 'key.set', input: { target: '$blur', at: 1, region: { shape: 'ellipse', x: 560, y: 150, w: 180, h: 220 } } }] },
    { op: 'effect.update', input: { effect: 'effect id', kind: 'new kind', amount: 'new amount', region: 'new region or null' }, summary: 'Changes an effect' },
    { op: 'effect.remove', input: { effect: 'effect id' }, summary: 'Removes an effect with its keyframes' },
    { op: 'transition.set', input: { before: 'the clip before the cut', after: 'the clip after it. The clip that starts where before ends if left out', kind: `${VC_TRANSITIONS.join(', ')}. crossfade if left out`, length: 'seconds, half before and half after the cut. 1 if left out' }, summary: 'Puts a transition on the cut between two touching clips, or changes it', example: [{ op: 'transition.set', input: { before: 'cl1', kind: 'crossfade', length: 0.8 } }] },
    { op: 'transition.remove', input: { transition: 'transition id' }, summary: 'Removes a transition (a straight cut again)' },
    { op: 'mark.add', input: { name: 'name. "Mark N" if left out', from: 'timeline seconds', to: 'end of a range. One moment if left out', note: 'a note' }, summary: 'Names a moment or a range', example: [{ op: 'mark.add', input: { name: 'Intro', from: 0, to: 5.5 } }] },
    { op: 'mark.update', input: { mark: 'mark id', name: 'new name', from: 'new start', to: 'new end or null', note: 'new note' }, summary: 'Changes a mark' },
    { op: 'mark.remove', input: { mark: 'mark id' }, summary: 'Removes a mark' },
    { op: 'want.add', input: { source: 'video source id for a source frame. Leave it out for a frame of the finished timeline, composited by the screen', at: 'source seconds (with source) or timeline seconds', note: 'why you want it' }, summary: 'Asks the person\'s screen to capture a frame you want to see. It is filled while the work is open', example: [{ op: 'want.add', input: { source: 'src1', at: 33.2 } }, { op: 'want.add', input: { at: 12.4, note: 'check the title position' } }] },
    { op: 'want.remove', input: { want: 'frame request id' }, summary: 'Removes a frame request' },
    { op: 'want.fill', input: { want: 'frame request id', file: 'work file id of the captured picture', width: 'pixels', height: 'pixels', digest: 'timeline frames: the moment digest' }, summary: 'For the screen: answers a frame request with the captured picture' },
    { op: 'frame.add', input: { file: 'work file id of the captured picture', source: 'source id, or leave out for a timeline frame', at: 'source or timeline seconds', digest: 'timeline frames: the moment digest', why: 'auto, selection or want', region: 'the region drawn on it', width: 'pixels', height: 'pixels' }, summary: 'For the screen: records a captured frame' },
    { op: 'frame.remove', input: { frame: 'frame id', frames: 'several ids' }, summary: 'Removes frames (the picture files stay with the work). Use it to make room when the 400 frames are used' },
    {
      op: 'render.set',
      input: { file: 'work file id of the finished .mp4', by: '"ai" when you made the file yourself (for example with ffmpeg); "screen" is used by the person\'s screen (Make MP4)', digest: 'screen only: the render digest of the edit it drew. Leave it out with by "ai": the current edit is recorded', width: 'pixels of the mp4. The output width if left out (by "ai")', height: 'pixels of the mp4. The output height if left out (by "ai")', fps: 'frames per second of the mp4. The output fps if left out (by "ai")', duration: 'seconds of the mp4. The timeline length if left out (by "ai")', audio: `the sound in it: ${RENDER_AUDIO.join(', ')} (none: no sound track), or null when not known (by "ai")` },
      summary: 'Records the finished mp4 of the edit (one; it replaces the previous record, whose file stays with the work). The text then says whether it is up to date with the edit',
      example: [{ op: 'render.set', input: { file: 'file-12', by: 'ai', width: 1280, height: 720, fps: 30, duration: 42.5, audio: 'aac' } }],
    },
    { op: 'render.clear', input: {}, summary: 'Removes the record of the finished mp4. The file stays with the work' },
  ],
};

const run = <T>(f: () => T): T | { error: Reject['code']; summary: string } => {
  try {
    return f();
  } catch (e) {
    if (e instanceof Reject) return { error: e.code, summary: e.message };
    throw e;
  }
};

/** 처음 record: 완성 설정(1280x720, 30 fps, 검은 바탕)과 영상 줄 하나. */
function initialize() {
  return [
    { id: '$~0.0', type: 'project', prefix: 'pj', after: { ...DEFAULT_PROJECT } },
    { id: '$~0.1', type: 'track', prefix: 'tk', after: { kind: 'video', name: 'Video 1', order: 'V', hidden: false, muted: false, volume: 1 } },
  ];
}

export interface VideoLogic extends PluginLogic {
  describeSelection: (state: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }) => ReturnType<typeof describeSelection>;
  renderOutput: typeof renderOutput;
  readContent: typeof readContent;
}

const logic: VideoLogic = {
  describe: () => DESCRIPTION,
  initialize,
  plan(state, op, ctx: CallContext): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. Operations: ${Object.keys(OPERATIONS).join(', ')}` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    return run(() => {
      const input = op.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new Reject('INVALID_INPUT', 'input is an object');
      const out = handler(state, input, id, ctx);
      // 코어는 한 요청의 요약을 이어 붙인다. 조작마다 문장으로 끝내야 이어 읽힌다
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Video does not make text output for the AI to rewrite. It gives svg pictures through renderOutput' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    const c = r.content as Record<string, unknown>;
    const name = typeof c.name === 'string' && c.name ? ` ${JSON.stringify(c.name)}` : '';
    if (r.type === 'clip') return { found: true, label: `clip ${r.id}${(c as unknown as ClipContent).text ? ` text ${JSON.stringify(String((c as unknown as ClipContent).text?.value).slice(0, 40))}` : ''}` };
    return { found: true, label: `${r.type} ${r.id}${name}` };
  },
  describeSelection: (state, input) => describeSelection(state, buildModel(state), input as { selection: unknown; current?: unknown }),
  renderOutput,
  readContent,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;

export { CLIP_REF_TYPES, vcPrepare, vcTimecode, many };
