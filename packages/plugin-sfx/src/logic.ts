// 효과음의 논리(docs/ko/plugins/sfx.md). QuickJS 안에서 돌아가는 순수 함수들이다.
// 효과음(sound)은 합성 값으로 적는다. 효과음 하나가 층(layer) 여럿으로 되고, 층마다 파형, 시간에 따른 높이 곡선과 크기 곡선, 필터를 적는다.
// 시간에 붙인 이름은 mark 다. 소리를 만드는 계산은 synth.js 하나이고, 화면(재생, WAV 만들기)과 이 논리(파형 그림, 읽기)가 같은 글을 쓴다.
// WAV 는 화면이 만들어 작업의 파일로 올리고 wav.set 으로 효과음에 단다. 논리는 바이트를 만들지 않는다.
//
// 코어 계약(SDK 의 PluginLogic)의 선택 함수 셋도 둔다.
// - describeSelection(state, { selection, redrawn, current }): 화면이 만든 선택 내용(aic.sfx/selection-1)을 AI 가 읽을 글로 옮긴다.
// - renderOutput(state, { format, revision, view }): 파형 그림(svg)이나 재생 버튼이 있는 페이지(html)를 만든다.
// - readContent(state, { revision, view }): 글 한 조각과 효과음마다 파형 그림.
import { boundAfterOrder, orderBetween, type CallContext, type Description, type PlanResult, type PluginLogic, type ProjectResult, type StateSnapshot, type Violation } from '@aic/plugin-sdk';
import type { Change, ContentRef, PendingChange, RecordValue, Scope } from '@aic/protocol';
import { soundsHtml, soundsPart } from './html.ts';
import { all, buildModel, byIdNumber, byKey, keyOf, type LayerContent, type MarkContent, type Model, type SoundContent, type SoundNode } from './model.ts';
import { curveText, layerAt, layerLabel, layerLines, markText, READ_HEAD, soundHead, soundLabel, soundLines, type Star } from './read.ts';
import { jobLayers, planRenders, renderJob, stackSvg, tooLongNote, type Job, type PanelInput } from './render.ts';
import { SAMPLES, sampleById } from './samples.ts';
import { SFX_CURVES, SFX_LIMITS, SFX_RATE, SFX_SHAPES, SFX_WAVES, type CurveName } from './synth.js';
import {
  CURVE_HELP,
  curveInput,
  curveNameInput,
  DEFAULT_GAIN,
  DIGEST,
  echoInput,
  FILE_ID,
  fmt,
  gainInput,
  hzText,
  isObject,
  LAYER_FIELDS,
  layerProblem,
  layerValues,
  many,
  markProblem,
  MAX_LAYERS,
  MAX_MARKS,
  MAX_NAME,
  MAX_POINTS,
  MAX_SOUNDS,
  nameInput,
  onlyKeys,
  q,
  Reject,
  sec,
  soundProblem,
  timeInput,
  WAV_TYPES,
} from './values.ts';

export const PACKAGE_ID = 'aic.sfx';
export const VERSION = '0.1.3';
/** 플러그인 이름. manifest 의 title 과 같다. */
export const TITLE = 'Sound Effects';
export const SELECTION_FORMAT = 'aic.sfx/selection-1';
const SVG_MEDIA = 'image/svg+xml; charset=utf-8';
const HTML_MEDIA = 'text/html; charset=utf-8';

type S = StateSnapshot;
const soundC = (r: RecordValue) => r.content as SoundContent;
const layerC = (r: RecordValue) => r.content as LayerContent;
const markC = (r: RecordValue) => r.content as MarkContent;

// --- 입력 ---

const TYPE_WORD: Record<string, string> = { sound: 'a sound', layer: 'a layer', mark: 'a mark' };

/** field 는 id 를 받은 입력 칸의 이름이다(sound, layer, after 같은 것). */
function need(s: S, id: unknown, type: string, field: string): RecordValue {
  if (typeof id !== 'string' || id === '') throw new Reject('INVALID_INPUT', `${field} needs the id of ${TYPE_WORD[type] ?? type}. Got: ${JSON.stringify(id) ?? 'nothing'}`);
  const r = s.records[id];
  if (!r) throw new Reject('TARGET_NOT_FOUND', `Cannot find ${type} ${id} given in ${field}. Check the id with read_concept`);
  if (r.type !== type) throw new Reject('INVALID_INPUT', `${id} given in ${field} is ${TYPE_WORD[r.type] ?? r.type}, not ${TYPE_WORD[type] ?? type}`);
  return r;
}

const label = (s: S, id: string) => {
  const r = s.records[id];
  const name = r ? (r.content as { name?: string }).name : '';
  return name ? `${id} ${q(name)}` : id;
};

// --- 차례 ---

const leftKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? boundAfterOrder((r.content as { order: string }).order) : keyOf(r)) : undefined);
const rightKey = (r: RecordValue | undefined) => (r ? (r.id.startsWith('$') ? (r.content as { order: string }).order : keyOf(r)) : undefined);
const soundsInOrder = (s: S, except?: string) => all(s, 'sound').filter((r) => r.id !== except).sort(byKey);
const layersInOrder = (s: S, sound: string, except?: string) => all(s, 'layer').filter((r) => layerC(r).sound === sound && r.id !== except).sort(byKey);
const marksOf = (s: S, sound: string) => all(s, 'mark').filter((r) => markC(r).sound === sound).sort(byIdNumber);

/** 목록의 끝. */
const endOrder = (list: RecordValue[]) => orderBetween(leftKey(list[list.length - 1]), undefined);

/**
 * after 칸으로 정하는 차례. 없으면(undefined) missing 이 'end' 면 끝, 'first' 면 맨 앞이다. null 은 맨 앞이다.
 * 아니면 list 안의 그 record 바로 뒤다. list 는 옮기는 record 를 뺀 같은 효과음의 목록이다.
 */
function afterOrder(s: S, list: RecordValue[], after: unknown, type: 'sound' | 'layer', missing: 'end' | 'first', self?: string): { order: string; where: string } {
  if (after === undefined && missing === 'end') return { order: endOrder(list), where: 'at the end' };
  if (after === undefined || after === null) return { order: orderBetween(undefined, rightKey(list[0])), where: 'first' };
  const r = need(s, after, type, 'after');
  if (r.id === self) throw new Reject('INVALID_INPUT', `after is the ${type} to put it right after, so it cannot be ${r.id} itself. Give another ${type}, or null for first`);
  const at = list.findIndex((x) => x.id === r.id);
  if (at < 0) {
    const sound = layerC(r).sound;
    throw new Reject('INVALID_INPUT', `${r.id} given in after is a layer of sound ${sound}, not of this sound. Give a layer of the same sound, or null for first`);
  }
  return { order: orderBetween(leftKey(list[at]), rightKey(list[at + 1])), where: `after ${label(s, r.id)}` };
}

/** 이어 붙이는 새 record 들의 차례 값. 앞의 id 가 아직 임시 이름이라 어떤 id 가 붙어도 그 뒤에 드는 값을 쓴다. */
function nextOrder(prev: string | undefined): string {
  return orderBetween(prev === undefined ? undefined : boundAfterOrder(prev), undefined);
}

/** 조작의 변경을 상태에 얹은 사본. 요약에 바뀐 길이를 적을 때 쓴다. */
function applied(s: S, changes: Change[]): S {
  const records = { ...s.records };
  for (const c of changes) {
    if (c.after === null) delete records[c.id];
    else records[c.id] = { id: c.id, type: c.type, owner: records[c.id]?.owner ?? null, content: c.after };
  }
  return { records, ...(s.files ? { files: s.files } : {}) };
}

const lengthAfter = (s: S, changes: Change[], sound: string) => buildModel(applied(s, changes)).byId.get(sound)?.length ?? 0;
const lengthWords = (t: number) => (t > 0 ? `${sec(t)} long` : 'silent (no layer plays)');

/** sound.add 와 sample.add 의 층 목록. 하나하나가 layer.add 의 input 에서 sound 와 after 를 뺀 것이다. */
function newLayers(v: unknown, sound: string, id: (k: number) => string, k0: number, ctx: CallContext): Change[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > SFX_LIMITS.layers) throw new Reject('INVALID_INPUT', `layers is a list of up to ${SFX_LIMITS.layers} layers, each like the input of layer.add without sound and after. Got: ${Array.isArray(v) ? `${v.length} items` : JSON.stringify(v)}`);
  const out: Change[] = [];
  let prev: string | undefined;
  v.forEach((item, i) => {
    const at = `layers[${i}]`;
    if (!isObject(item)) throw new Reject('INVALID_INPUT', `${at} is an object like the input of layer.add without sound and after, for example { "wave": "square", "length": 0.3 }`);
    if (item.sound !== undefined || item.after !== undefined) throw new Reject('INVALID_INPUT', `${at} has sound or after. The layers go into the new sound in the order of the list, so leave them out`);
    try {
      onlyKeys(item, LAYER_FIELDS, at);
      const values = layerValues(item, ctx, null);
      const order = nextOrder(prev);
      prev = order;
      out.push({ id: id(k0 + i), type: 'layer', prefix: 'ly', after: { sound, order, ...values } satisfies LayerContent });
    } catch (e) {
      if (e instanceof Reject && !e.message.startsWith(at)) throw new Reject(e.code, `${at}: ${e.message}`);
      throw e;
    }
  });
  return out;
}

/** 새 이름 붙은 시간의 시각. to 가 없거나 null 이거나 from 과 같으면 한 순간이다. */
function spanInput(from: unknown, to: unknown, base?: MarkContent): { from: number; to: number | null } {
  const f = from === undefined ? base!.from : timeInput(from, 'from');
  const t = to === undefined ? (base ? base.to : null) : to === null ? null : timeInput(to, 'to');
  if (t !== null && t < f) throw new Reject('INVALID_INPUT', `to (${sec(t)}) is earlier than from (${sec(f)}). For a time range give to later than from; for one moment leave to out or give null`);
  return { from: f, to: t === f ? null : t };
}

function copyName(name: string): string {
  const tail = ' copy';
  return name.length + tail.length <= MAX_NAME ? `${name}${tail}` : `${name.slice(0, MAX_NAME - tail.length)}${tail}`;
}

/** 바뀐 칸의 이름. */
const changedFields = (a: Record<string, unknown>, b: Record<string, unknown>, keys: readonly string[]) => keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

// --- 조작 ---

type Out = { changes: Change[]; summary: string };
type Handler = (s: S, input: Record<string, unknown>, id: (k: number) => string, ctx: CallContext) => Out;

const OPERATIONS: Record<string, Handler> = {
  'sound.add': (s, input, id, ctx) => {
    onlyKeys(input, ['name', 'gain', 'echo', 'after', 'layers'], 'sound.add');
    const name = nameInput(input.name, 'name', ctx, true);
    const gain = input.gain === undefined ? DEFAULT_GAIN : gainInput(input.gain);
    const echo = input.echo === undefined ? null : echoInput(input.echo, null);
    const place = afterOrder(s, soundsInOrder(s), input.after, 'sound', 'end');
    const sid = id(0);
    const changes: Change[] = [{ id: sid, type: 'sound', prefix: 'sd', after: { name, order: place.order, gain, echo, wav: null } satisfies SoundContent }];
    const layers = newLayers(input.layers, sid, id, 1, ctx);
    changes.push(...layers);
    const length = lengthAfter(s, changes, sid);
    return { changes, summary: `Added sound ${sid} ${q(name)} ${place.where}${layers.length ? ` with ${many(layers.length, 'layer')} (${layers.map((c) => c.id).join(', ')})` : ' with no layers yet'}. It is ${lengthWords(length)}` };
  },

  'sound.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['sound', 'name', 'gain', 'echo'], 'sound.set');
    const r = need(s, input.sound, 'sound', 'sound');
    const c = soundC(r);
    if (input.name === undefined && input.gain === undefined && input.echo === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name, gain and echo (null removes the echo)');
    const next: SoundContent = {
      ...c,
      name: input.name === undefined ? c.name : nameInput(input.name, 'name', ctx, true),
      gain: input.gain === undefined ? c.gain : gainInput(input.gain),
      echo: input.echo === undefined ? c.echo : echoInput(input.echo, c.echo),
    };
    const words = changedFields(c as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>, ['name', 'gain', 'echo']);
    const changes: Change[] = [{ id: r.id, type: 'sound', after: next }];
    return { changes, summary: `Changed sound ${label(s, r.id)}: ${words.join(', ') || 'nothing changed'}. It is ${lengthWords(lengthAfter(s, changes, r.id))}` };
  },

  'sound.copy': (s, input, id, ctx) => {
    onlyKeys(input, ['sound', 'name'], 'sound.copy');
    const r = need(s, input.sound, 'sound', 'sound');
    const c = soundC(r);
    const name = input.name === undefined ? copyName(c.name) : nameInput(input.name, 'name', ctx, true);
    const place = afterOrder(s, soundsInOrder(s), r.id, 'sound', 'end');
    const sid = id(0);
    const changes: Change[] = [{ id: sid, type: 'sound', prefix: 'sd', after: { name, order: place.order, gain: c.gain, echo: c.echo ? { ...c.echo } : null, wav: null } satisfies SoundContent }];
    let k = 1;
    let prev: string | undefined;
    for (const l of layersInOrder(s, r.id)) {
      const order = nextOrder(prev);
      prev = order;
      changes.push({ id: id(k), type: 'layer', prefix: 'ly', after: { ...(JSON.parse(JSON.stringify(l.content)) as LayerContent), sound: sid, order } });
      k += 1;
    }
    const layers = k - 1;
    for (const mk of marksOf(s, r.id)) {
      changes.push({ id: id(k), type: 'mark', prefix: 'mk', after: { ...markC(mk), sound: sid } satisfies MarkContent });
      k += 1;
    }
    const marks = k - 1 - layers;
    return { changes, summary: `Copied sound ${label(s, r.id)} to ${sid} ${q(name)} with ${many(layers, 'layer')} and ${many(marks, 'mark')}. The WAV is not copied` };
  },

  'sound.move': (s, input) => {
    onlyKeys(input, ['sound', 'after'], 'sound.move');
    const r = need(s, input.sound, 'sound', 'sound');
    const place = afterOrder(s, soundsInOrder(s, r.id), input.after, 'sound', 'first', r.id);
    return { changes: [{ id: r.id, type: 'sound', after: { ...soundC(r), order: place.order }, moved: true }], summary: `Moved sound ${label(s, r.id)} ${place.where}` };
  },

  'sound.remove': (s, input) => {
    onlyKeys(input, ['sound'], 'sound.remove');
    const r = need(s, input.sound, 'sound', 'sound');
    const layers = layersInOrder(s, r.id);
    const marks = marksOf(s, r.id);
    return {
      changes: [...layers.map((x) => ({ id: x.id, type: 'layer', after: null })), ...marks.map((x) => ({ id: x.id, type: 'mark', after: null })), { id: r.id, type: 'sound', after: null }],
      summary: `Removed sound ${label(s, r.id)} with its ${many(layers.length, 'layer')} and ${many(marks.length, 'mark')}${soundC(r).wav ? `. Its WAV file ${soundC(r).wav!.file} stays in the work` : ''}`,
    };
  },

  'sample.add': (s, input, id, ctx) => {
    onlyKeys(input, ['sample'], 'sample.add');
    const sample = typeof input.sample === 'string' ? sampleById(input.sample) : undefined;
    if (!sample) throw new Reject('INVALID_INPUT', `sample is one of: ${SAMPLES.map((x) => `${x.id} (${x.title})`).join(', ')}. Got: ${JSON.stringify(input.sample) ?? 'nothing'}`);
    const changes: Change[] = [];
    const made: string[] = [];
    let prev = leftKey(soundsInOrder(s).pop());
    let k = 0;
    for (const x of sample.sounds) {
      const sid = id(k);
      k += 1;
      const order = orderBetween(prev, undefined);
      prev = boundAfterOrder(order);
      changes.push({ id: sid, type: 'sound', prefix: 'sd', after: { name: x.name, order, gain: x.gain, echo: x.echo ? { ...x.echo } : null, wav: null } satisfies SoundContent });
      const layers = newLayers(x.layers, sid, id, k, ctx);
      changes.push(...layers);
      k += layers.length;
      for (const mk of x.marks) {
        changes.push({ id: id(k), type: 'mark', prefix: 'mk', after: { sound: sid, name: mk.name, ...spanInput(mk.from, mk.to ?? null) } satisfies MarkContent });
        k += 1;
      }
      made.push(`${sid} ${q(x.name)}`);
    }
    return { changes, summary: `Added the built-in sample ${sample.id} (${sample.title}) version ${sample.version}: ${made.join(', ')}` };
  },

  'layer.add': (s, input, id, ctx) => {
    onlyKeys(input, ['sound', 'after', ...LAYER_FIELDS], 'layer.add');
    const sr = need(s, input.sound, 'sound', 'sound');
    const values = layerValues(input, ctx, null);
    const place = afterOrder(s, layersInOrder(s, sr.id), input.after, 'layer', 'end');
    const lid = id(0);
    const changes: Change[] = [{ id: lid, type: 'layer', prefix: 'ly', after: { sound: sr.id, order: place.order, ...values } satisfies LayerContent }];
    return { changes, summary: `Added layer ${lid}${values.name ? ` ${q(values.name)}` : ''} (${values.wave}, ${sec(values.start)} to ${sec(values.start + values.length)}) to sound ${label(s, sr.id)} ${place.where}. The sound is ${lengthWords(lengthAfter(s, changes, sr.id))}` };
  },

  'layer.set': (s, input, _id, ctx) => {
    if (input.sound !== undefined || input.after !== undefined) {
      throw new Reject('INVALID_INPUT', 'layer.set does not move a layer. Change its place in the sound with layer.move. To put it in another sound, add it there with layer.add and remove this one');
    }
    onlyKeys(input, ['layer', ...LAYER_FIELDS], 'layer.set');
    const r = need(s, input.layer, 'layer', 'layer');
    const c = layerC(r);
    if (!LAYER_FIELDS.some((k) => input[k] !== undefined)) throw new Reject('INVALID_INPUT', `Give at least one field to change: ${LAYER_FIELDS.join(', ')}`);
    const next: LayerContent = { ...c, ...layerValues(input, ctx, c) };
    const words = changedFields(c as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>, LAYER_FIELDS);
    const changes: Change[] = [{ id: r.id, type: 'layer', after: next }];
    return { changes, summary: `Changed layer ${label(s, r.id)} of sound ${label(s, c.sound)}: ${words.join(', ') || 'nothing changed'}. The sound is ${lengthWords(lengthAfter(s, changes, c.sound))}` };
  },

  'layer.move': (s, input) => {
    onlyKeys(input, ['layer', 'after'], 'layer.move');
    const r = need(s, input.layer, 'layer', 'layer');
    const c = layerC(r);
    const place = afterOrder(s, layersInOrder(s, c.sound, r.id), input.after, 'layer', 'first', r.id);
    return { changes: [{ id: r.id, type: 'layer', after: { ...c, order: place.order }, moved: true }], summary: `Moved layer ${label(s, r.id)} ${place.where} in sound ${label(s, c.sound)}. The order of layers does not change the sound` };
  },

  'layer.remove': (s, input) => {
    onlyKeys(input, ['layer'], 'layer.remove');
    const r = need(s, input.layer, 'layer', 'layer');
    const c = layerC(r);
    const changes: Change[] = [{ id: r.id, type: 'layer', after: null }];
    return { changes, summary: `Removed layer ${label(s, r.id)} from sound ${label(s, c.sound)}. The sound is ${lengthWords(lengthAfter(s, changes, c.sound))}` };
  },

  'curve.set': (s, input) => {
    onlyKeys(input, ['layer', 'curve', 'points'], 'curve.set');
    const r = need(s, input.layer, 'layer', 'layer');
    const c = layerC(r);
    const curve = curveNameInput(input.curve);
    if (input.points === undefined) throw new Reject('INVALID_INPUT', `points is required: the whole new curve. ${CURVE_HELP}. [] clears the curve`);
    const points = curveInput(input.points, curve);
    let next: LayerContent;
    if (curve === 'cutoff') {
      if (!c.filter) throw new Reject('INVALID_STATE', `Layer ${r.id} has no filter, so it has no cutoff curve. Add a filter first with layer.set, for example { "layer": "${r.id}", "filter": { "type": "lowpass", "cutoff": [[0, 4000], [0.3, 300]] } }`);
      next = { ...c, filter: { ...c.filter, cutoff: points } };
    } else next = { ...c, [curve]: points };
    const changes: Change[] = [{ id: r.id, type: 'layer', after: next }];
    return { changes, summary: `Set the ${curve} curve of layer ${label(s, r.id)}: ${curveText(points, curve, c.wave === 'noise' && curve === 'pitch')}. The sound is ${lengthWords(lengthAfter(s, changes, c.sound))}` };
  },

  'mark.add': (s, input, id, ctx) => {
    onlyKeys(input, ['sound', 'name', 'from', 'to'], 'mark.add');
    const sr = need(s, input.sound, 'sound', 'sound');
    const name = nameInput(input.name, 'name', ctx, true);
    if (input.from === undefined) throw new Reject('INVALID_INPUT', 'from is required: the moment (seconds from the start of the sound). Add to for a time range');
    const content: MarkContent = { sound: sr.id, name, ...spanInput(input.from, input.to) };
    return { changes: [{ id: id(0), type: 'mark', prefix: 'mk', after: content }], summary: `Added mark ${markText(id(0), content)} to sound ${label(s, sr.id)}` };
  },

  'mark.set': (s, input, _id, ctx) => {
    onlyKeys(input, ['mark', 'name', 'from', 'to'], 'mark.set');
    const r = need(s, input.mark, 'mark', 'mark');
    const c = markC(r);
    if (input.name === undefined && input.from === undefined && input.to === undefined) throw new Reject('INVALID_INPUT', 'Give at least one of name, from and to (to: null makes it one moment)');
    const next: MarkContent = { ...c, name: input.name === undefined ? c.name : nameInput(input.name, 'name', ctx, true), ...spanInput(input.from, input.to, c) };
    return { changes: [{ id: r.id, type: 'mark', after: next }], summary: `Changed mark ${markText(r.id, c)} to ${markText(r.id, next)}` };
  },

  'mark.remove': (s, input) => {
    onlyKeys(input, ['mark'], 'mark.remove');
    const r = need(s, input.mark, 'mark', 'mark');
    return { changes: [{ id: r.id, type: 'mark', after: null }], summary: `Removed mark ${markText(r.id, markC(r))} of sound ${label(s, markC(r).sound)}` };
  },

  'wav.set': (s, input) => {
    onlyKeys(input, ['sound', 'file', 'digest'], 'wav.set');
    const r = need(s, input.sound, 'sound', 'sound');
    const c = soundC(r);
    if (input.file === null) {
      if (input.digest !== undefined && input.digest !== null) throw new Reject('INVALID_INPUT', 'To remove the WAV link give file: null and no digest');
      return { changes: [{ id: r.id, type: 'sound', after: { ...c, wav: null } }], summary: `Removed the WAV link of sound ${label(s, r.id)}${c.wav ? `. File ${c.wav.file} stays in the work` : ' (it had none)'}` };
    }
    const file = input.file;
    if (typeof file !== 'string' || !FILE_ID.test(file)) throw new Reject('INVALID_INPUT', `file is the id of a work file such as file-7 (the screen adds the WAV with Save WAV). Got: ${JSON.stringify(file) ?? 'nothing'}`);
    const f = s.files?.[file];
    if (!f) throw new Reject('TARGET_NOT_FOUND', `${file} is not a file of this work. The screen adds the WAV file first and then sends wav.set with its id`);
    const type = f.mediaType.split(';')[0].trim().toLowerCase();
    if (!WAV_TYPES.includes(type)) throw new Reject('INVALID_INPUT', `${file} (${JSON.stringify(f.fileName)}) is ${f.mediaType}, not a WAV file. Accepted media types: ${WAV_TYPES.join(', ')}. Add the file with a name that ends in .wav`);
    const digest = input.digest;
    if (typeof digest !== 'string' || !DIGEST.test(digest)) throw new Reject('INVALID_INPUT', `digest is the sfxDigest of the sound when the WAV was made: 8 lowercase hex digits such as "aaf7c30b". Got: ${JSON.stringify(digest) ?? 'nothing'}`);
    const now = buildModel(s).byId.get(r.id)!.digest;
    return {
      changes: [{ id: r.id, type: 'sound', after: { ...c, wav: { file, digest } } }],
      summary: `Linked WAV ${file} to sound ${label(s, r.id)}${digest === now ? '. It matches the current sound' : '. It was made from an older version of the sound, so it is out of date'}`,
    };
  },
};

// --- 검사 ---

function refsOf(r: RecordValue): ContentRef[] {
  if (r.type === 'layer') return [{ from: r.id, to: layerC(r).sound, kind: 'sound' }];
  if (r.type === 'mark') return [{ from: r.id, to: markC(r).sound, kind: 'sound' }];
  return [];
}

function validate(candidate: S, changed: string[]): Violation[] {
  const out: Violation[] = [];
  const err = (record: string, code: string, message: string) => out.push({ level: 'error', code, record, message });
  const changedSet = new Set(changed);
  const firstChanged = (list: RecordValue[]) => list.map((x) => x.id).find((x) => changedSet.has(x)) ?? list[0]?.id;
  const sounds = all(candidate, 'sound');
  const layers = all(candidate, 'layer');
  const marks = all(candidate, 'mark');
  if (sounds.length > MAX_SOUNDS) err(firstChanged(sounds)!, 'too_many_sounds', `There can be at most ${MAX_SOUNDS} sounds (there are ${sounds.length}). Remove some first`);
  if (layers.length > MAX_LAYERS) err(firstChanged(layers)!, 'too_many_layers', `There can be at most ${MAX_LAYERS} layers on this screen in all (there are ${layers.length}). Remove layers or sounds first`);
  const points = layers.reduce((a, r) => {
    const c = r.content as Partial<LayerContent> | null;
    const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    return a + count(c?.pitch) + count(c?.volume) + count(c?.filter?.cutoff);
  }, 0);
  if (points > MAX_POINTS) err(firstChanged(layers)!, 'too_many_points', `There can be at most ${MAX_POINTS} curve points on this screen in all (there are ${points}). Use fewer points per curve: a few points with shapes (exp, smooth, hold) usually do`);
  for (const [type, list, max] of [['layer', layers, SFX_LIMITS.layers], ['mark', marks, MAX_MARKS]] as const) {
    const bySound = new Map<string, RecordValue[]>();
    for (const r of list) {
      const sound = (r.content as { sound?: string })?.sound ?? '';
      bySound.set(sound, [...(bySound.get(sound) ?? []), r]);
    }
    for (const [sound, rs] of bySound) {
      if (rs.length > max) err(firstChanged(rs)!, `too_many_${type}s`, `Sound ${sound} has ${rs.length} ${type}s. A sound has at most ${max}`);
    }
  }
  for (const id of changed) {
    const r = candidate.records[id];
    if (!r) continue;
    if (r.type === 'sound') {
      const p = soundProblem(r.content);
      if (p) err(id, 'bad_sound', `${id}: ${p}`);
    } else if (r.type === 'layer' || r.type === 'mark') {
      const p = r.type === 'layer' ? layerProblem(r.content) : markProblem(r.content);
      if (p) {
        err(id, `bad_${r.type}`, `${id}: ${p}`);
        continue;
      }
      const sound = (r.content as { sound: string }).sound;
      const to = candidate.records[sound];
      if (!to) err(id, 'dangling_ref', `Sound ${sound}, which ${r.type} ${id} belongs to, does not exist`);
      else if (to.type !== 'sound') err(id, 'wrong_ref_type', `${sound}, which ${r.type} ${id} belongs to, is not a sound`);
    }
  }
  // 지운 효과음을 남은 층이나 이름 붙은 시간이 가리키면 막는다
  const gone = new Set(changed.filter((x) => !candidate.records[x]));
  if (gone.size) {
    for (const r of [...layers, ...marks]) {
      const sound = (r.content as { sound?: string })?.sound;
      if (!changedSet.has(r.id) && sound && gone.has(sound)) err(r.id, 'dangling_ref', `${r.type} ${r.id} belongs to removed sound ${sound}. sound.remove removes its layers and marks too`);
    }
  }
  return out;
}

// --- 읽기 ---

const noSoundsText = () =>
  [
    'There are no sounds yet. If this response lists changes by other participants that are not yet in the shared history, the person already added sounds on the screen: merge those changes with a request that has no operations, and read again.',
    'Otherwise ask the person what sounds they need. Make a whole sound in one step with sound.add and its layers, or start from a built-in sample with sample.add:',
    ...SAMPLES.map((x) => `- ${x.id} (${x.title}) version ${x.version}: ${x.about}`),
  ].join('\n');

/** project().json: 화면이 그대로 sfxRender 에 넣을 수 있는 합성 값(6절). picks 가 있으면 고른 것만 싣는다. */
export function screenJson(m: Model, picks?: Map<string, { layers: string[] | null; marks: string[] | null }>) {
  const sounds = picks ? m.sounds.filter((n) => picks.has(n.id)) : m.sounds;
  return {
    sounds: sounds.map((n) => {
      const pick = picks?.get(n.id);
      const layers = pick?.layers ? n.layers.filter((l) => pick.layers!.includes(l.id)) : n.layers;
      const marks = pick?.marks ? n.marks.filter((x) => pick.marks!.includes(x.id)) : n.marks;
      return {
        id: n.id,
        name: n.c.name,
        gain: n.c.gain,
        echo: n.c.echo,
        wav: n.c.wav,
        digest: n.digest,
        length: n.length,
        layers: layers.map((l) => ({
          id: l.id,
          name: l.c.name,
          wave: l.c.wave,
          start: l.c.start,
          length: l.c.length,
          pitch: l.c.pitch,
          volume: l.c.volume,
          duty: l.c.duty,
          harmonics: l.c.harmonics,
          vibrato: l.c.vibrato,
          filter: l.c.filter,
          seed: l.c.seed,
          mute: l.c.mute,
        })),
        marks: marks.map((x) => ({ id: x.id, name: x.c.name, from: x.c.from, to: x.c.to })),
      };
    }),
  };
}
export type ScreenJson = ReturnType<typeof screenJson>;

export const MAX_TARGETS = 20;

function project(s: S, scope: Scope | null, mine: PendingChange[]): ProjectResult {
  const starred = new Set(mine.flatMap((p) => p.changes.filter((c) => c.after !== null).map((c) => c.record)));
  const star: Star = (id) => (starred.has(id) ? ' *' : '');
  const m = buildModel(s);
  const ids = scope?.targets?.length ? scope.targets : scope?.target !== undefined ? [scope.target] : [];
  if (ids.length === 0) {
    if (!m.sounds.length) return { text: noSoundsText(), scopeLabel: 'No sounds', json: screenJson(m) };
    const blocks = m.sounds.map((n) => soundLines(n, s.files, star).join('\n'));
    return { text: [`Sound Effects: ${many(m.sounds.length, 'sound')}. ${READ_HEAD}`, ...blocks].join('\n\n'), scopeLabel: 'All sounds', json: screenJson(m) };
  }
  if (ids.length > MAX_TARGETS) throw new Reject('INVALID_INPUT', `You can read at most ${MAX_TARGETS} scope targets at once (got ${ids.length})`);
  // 효과음마다 고른 층과 이름 붙은 시간. null 은 그 효과음 전체다
  const picks = new Map<string, { layers: string[] | null; marks: string[] | null }>();
  const labels: string[] = [];
  for (const id of ids) {
    const sound = m.byId.get(id);
    const layer = m.layerById.get(id);
    const mark = m.markById.get(id);
    const owner = sound ?? layer?.sound ?? mark?.sound;
    if (!owner) throw new Reject('TARGET_NOT_FOUND', `Cannot find scope ${JSON.stringify(id)}. A scope is a sound id (sd1), a layer id (ly2) or a mark id (mk1)`);
    const pick = picks.get(owner.id) ?? { layers: [], marks: [] };
    if (sound) {
      pick.layers = null;
      pick.marks = null;
      labels.push(`sound ${id}`);
    } else if (layer) {
      if (pick.layers) pick.layers.push(id);
      labels.push(`layer ${id}`);
    } else {
      if (pick.marks) pick.marks.push(id);
      labels.push(`mark ${id}`);
    }
    picks.set(owner.id, pick);
  }
  const blocks: string[] = [];
  const records: string[] = [];
  for (const n of m.sounds) {
    const pick = picks.get(n.id);
    if (!pick) continue;
    const whole = pick.layers === null;
    blocks.push(soundLines(n, s.files, star, whole ? undefined : { layers: pick.layers ?? [], marks: pick.marks ?? [] }).join('\n'));
    records.push(n.id, ...(whole ? [...n.layers.map((l) => l.id), ...n.marks.map((x) => x.id)] : [...(pick.layers ?? []), ...(pick.marks ?? [])]));
  }
  return { text: [READ_HEAD, ...blocks].join('\n\n'), scopeLabel: `Read ${labels.join(', ')}`, json: screenJson(m, picks), records: [...new Set(records)] };
}

// --- 선택 설명(sfx.md 9절) ---

/**
 * 화면이 만드는 선택 내용. 호스트와 코어는 뜻을 읽지 않고 보관한다. 시각은 효과음의 처음에서 잰 초다. 빈 칸은 뺀다.
 * - sound: 고른 효과음. 언제나 있다. layers: 고른 층. range: 고른 시간 구간. points: 고른 곡선의 점(index 는 시각 차례로 정리한 곡선의 차례).
 * - mark: 누른 이름 붙은 시간. at: 사람이 보고 있던 재생 위치. playing: 보낼 때 재생 중이었는지.
 * 설계는 종류를 kind 칸에 적는다. 다른 플러그인처럼 format 칸으로 와도 받는다. rev 와 labels(그때의 이름, 지워진 것을 적을 때)는 있어도 된다.
 */
export interface SfxSelection {
  kind?: typeof SELECTION_FORMAT;
  format?: typeof SELECTION_FORMAT;
  rev?: string;
  sound: string;
  layers?: string[];
  range?: { from: number; to: number };
  points?: Array<{ layer: string; curve: CurveName; index: number }>;
  mark?: string;
  at?: number;
  playing?: boolean;
  labels?: Record<string, string>;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const idList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= 2000 && v.every((x) => typeof x === 'string' && x !== ''));

export function selectionProblem(v: unknown): string | null {
  if (!isObject(v) || (v.kind !== SELECTION_FORMAT && v.format !== SELECTION_FORMAT)) return `The selection kind is not ${SELECTION_FORMAT}`;
  const x = v as unknown as SfxSelection;
  if (typeof x.sound !== 'string' || x.sound === '') return 'The selection needs sound (a sound id)';
  if (x.rev !== undefined && typeof x.rev !== 'string') return 'rev of a selection must be text';
  if (!idList(x.layers)) return 'layers of a selection is a list of layer ids';
  if (x.range !== undefined && !(isObject(x.range) && finite(x.range.from) && finite(x.range.to) && x.range.from >= 0 && x.range.from <= x.range.to)) return 'range of a selection is { from, to } in seconds, from not later than to';
  if (x.points !== undefined) {
    if (!Array.isArray(x.points) || x.points.length > 2000) return 'points of a selection is a list';
    for (const p of x.points) {
      if (!isObject(p) || typeof p.layer !== 'string' || p.layer === '' || !(SFX_CURVES as readonly unknown[]).includes(p.curve) || !Number.isInteger(p.index) || (p.index as number) < 0) {
        return `Each item of points is { layer, curve (${SFX_CURVES.join(', ')}), index (a whole number from 0) }`;
      }
    }
  }
  if (x.mark !== undefined && (typeof x.mark !== 'string' || x.mark === '')) return 'mark of a selection is a mark id';
  if (x.at !== undefined && !(finite(x.at) && x.at >= 0)) return 'at of a selection is the play position in seconds (0 or more)';
  if (x.playing !== undefined && typeof x.playing !== 'boolean') return 'playing of a selection is true or false';
  if (x.labels !== undefined && !isObject(x.labels)) return 'labels of a selection is an object from id to text';
  return null;
}

const MAX_SELECTION_LINES = 40;

/** 층의 한 시각의 높이와 크기를 글로. */
function atWords(c: LayerContent, t: number): string {
  const v = layerAt(c, t);
  if (!v) return `${sec(t)} not playing (the layer plays ${sec(c.start)} to ${sec(c.start + c.length)})`;
  return `${sec(t)} pitch ${c.wave === 'noise' ? `${fmt(Math.round(v.hz * 1000) / 1000)} Hz noise rate` : hzText(Math.round(v.hz * 1000) / 1000)}, volume ${fmt(v.volume)}`;
}

function describeSelection(s: S, input: { selection: unknown; redrawn?: unknown; current?: unknown }): { text: string; targets: string[]; gone: string[] } | { error: 'INVALID_INPUT'; summary: string } {
  const problem = selectionProblem(input?.selection);
  if (problem) return { error: 'INVALID_INPUT', summary: problem };
  const sel = input.selection as SfxSelection;
  const m = buildModel(s);
  const targets: string[] = [];
  const gone: string[] = [];
  const add = (id: string) => {
    if (!targets.includes(id)) targets.push(id);
  };
  const lost = (id: string) => {
    if (!gone.includes(id)) gone.push(id);
  };
  const was = (id: string) => (sel.labels?.[id] ? q(sel.labels[id]) : 'name unknown');
  const lines: string[] = [];
  if (sel.rev) lines.push(`Selected at ${sel.rev}.${typeof input.current === 'string' && input.current !== sel.rev ? ` Things have changed since then (now ${input.current}). The values below are the current ones.` : ''}`);
  const n = m.byId.get(sel.sound);
  if (!n) {
    lost(sel.sound);
    for (const id of [...(sel.layers ?? []), ...(sel.mark ? [sel.mark] : [])]) if (!m.layerById.has(id) && !m.markById.has(id)) lost(id);
    lines.push(`The selected sound (${sel.sound}) ${was(sel.sound)} has since been removed. Ask the person what they meant, or read the sounds with read_concept.`);
    return { text: lines.join('\n'), targets, gone };
  }
  add(n.id);
  lines.push(`Selected sound: ${soundHead(n, s.files)}`);
  if (sel.at !== undefined) lines.push(sel.playing ? `The sound was playing when the person sent this. The play position was ${sec(sel.at)}.` : `The play position the person was looking at: ${sec(sel.at)} (paused).`);
  else if (sel.playing) lines.push('The sound was playing when the person sent this.');

  // 이름 붙은 시간
  if (sel.mark) {
    const mk = m.markById.get(sel.mark);
    if (mk && mk.sound.id === n.id) {
      add(mk.mark.id);
      lines.push(`Selected mark: ${markText(mk.mark.id, mk.mark.c)}.`);
    } else {
      lost(sel.mark);
      lines.push(`The selected mark (${sel.mark}) ${was(sel.mark)} has since been removed.`);
    }
  }

  // 고른 층(없으면 구간의 값은 소리 나는 층 모두)
  const picked = [...new Set(sel.layers ?? [])];
  const pickedHere = picked.map((id) => n.layers.find((l) => l.id === id)).filter((l) => l !== undefined);
  for (const id of picked) {
    if (!pickedHere.some((l) => l.id === id)) lost(id);
  }

  // 구간
  if (sel.range) {
    const { from, to } = sel.range;
    const over = n.marks.filter((x) => x.c.from <= to && from <= (x.c.to ?? x.c.from));
    lines.push(`Selected time: from ${sec(from)} to ${sec(to)} (${sec(Math.round((to - from) * 10000) / 10000)} long) of the sound${from >= n.length && n.length > 0 ? `. The sound ends at ${sec(n.length)}, so this is after it` : ''}.${over.length ? ` Marks in it: ${over.map((x) => markText(x.id, x.c)).join(', ')}.` : ''}`);
    const list = pickedHere.length ? pickedHere : n.layers;
    lines.push(`${pickedHere.length ? 'The selected layers' : 'Each layer'} at the start and the end of the range:`);
    for (const l of list.slice(0, MAX_SELECTION_LINES)) {
      add(l.id);
      lines.push(`- ${layerLabel(l)}${l.c.mute ? ' (muted)' : ''}: at ${atWords(l.c, from)}; at ${atWords(l.c, to)}`);
    }
    if (list.length > MAX_SELECTION_LINES) lines.push(`- and ${list.length - MAX_SELECTION_LINES} more`);
  }

  // 고른 층의 자세한 값
  if (picked.length) {
    lines.push(`${many(picked.length, 'selected layer')}:`);
    for (const id of picked.slice(0, MAX_SELECTION_LINES)) {
      const l = pickedHere.find((x) => x.id === id);
      if (l) {
        add(l.id);
        lines.push(...layerLines(l));
      } else lines.push(`- (${id}) ${was(id)} (since removed, or not in this sound)`);
    }
  }

  // 곡선의 점
  if (sel.points?.length) {
    lines.push(`${many(sel.points.length, 'selected curve point')} (index counts from 0 in time order):`);
    for (const p of sel.points.slice(0, MAX_SELECTION_LINES)) {
      const l = n.layers.find((x) => x.id === p.layer);
      if (!l) {
        lost(p.layer);
        lines.push(`- point ${p.index} of the ${p.curve} curve of layer ${p.layer}: the layer has since been removed`);
        continue;
      }
      add(l.id);
      const points = p.curve === 'cutoff' ? (l.c.filter?.cutoff ?? null) : l.c[p.curve];
      if (!points) {
        lines.push(`- point ${p.index} of the cutoff curve of ${layerLabel(l)}: the layer has no filter now`);
        continue;
      }
      const pt = points[p.index];
      if (!pt) {
        lines.push(`- point ${p.index} of the ${p.curve} curve of ${layerLabel(l)}: no longer exists (the curve has ${many(points.length, 'point')} now)`);
        continue;
      }
      const value = p.curve === 'volume' ? fmt(pt[1]) : l.c.wave === 'noise' && p.curve === 'pitch' ? `${fmt(pt[1])} Hz noise rate` : hzText(pt[1]);
      lines.push(`- point ${p.index} of the ${p.curve} curve of ${layerLabel(l)}: [${fmt(pt[0])}, ${fmt(pt[1])}${pt[2] ? `, "${pt[2]}"` : ''}], that is ${value} at ${sec(pt[0])} from the layer start (${sec(l.c.start + pt[0])} of the sound). The whole curve: ${curveText(points, p.curve, l.c.wave === 'noise' && p.curve === 'pitch')}`);
    }
    if (sel.points.length > MAX_SELECTION_LINES) lines.push(`- and ${sel.points.length - MAX_SELECTION_LINES} more`);
  }

  // 무엇에 조작을 보내면 되는지
  if (sel.points?.length) lines.push('To change these points, send curve.set with the whole curve, changing only these points and keeping the others.');
  else if (sel.range) lines.push('To change only this range, change the curve points inside it and keep the points outside. Curve times count from the start of each layer: subtract the layer start from the sound time.');
  else if (pickedHere.length) lines.push(`Send layer.set or curve.set to ${pickedHere.length === 1 ? 'this layer' : 'these layers'} only.`);
  else if (!sel.mark) lines.push('The person selected the whole sound. Change it with sound.set, or its layers with layer.set and curve.set.');
  return { text: lines.join('\n'), targets, gone };
}

// --- 출력(sfx.md 6절, 8절) ---

/** 효과음이 그림에서 차지하는 시간: 소리의 길이와 끈 층까지 넣은 층의 끝 가운데 큰 것. */
const extent = (n: SoundNode) => Math.max(n.length, ...n.layers.map((l) => l.c.start + l.c.length), 0);

const slug = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
const soundSlug = (n: SoundNode) => slug(n.c.name) || n.id;

/** 보기 조건(view). describe().views 에 밝힌 칸만 코어가 넘긴다. 값은 여기서 본다. */
const VIEW_KEYS = ['sound', 'layer', 'from', 'to', 'mark'];
const VIEWS = [
  { summary: 'See one sound: its waveform, a bar per layer with the pitch curve, and the time axis', input: { sound: 'A sound id, such as sd1' }, example: { sound: 'sd1' } },
  { summary: 'See one layer of a sound alone: the waveform of that layer only (with the sound\'s gain and echo; drawn even if it is muted)', input: { sound: 'A sound id', layer: 'A layer id of that sound, such as ly2' }, example: { sound: 'sd1', layer: 'ly1' } },
  { summary: 'See a time range of a sound, larger', input: { sound: 'A sound id', from: 'Start in seconds from the start of the sound. 0 if left out', to: 'End in seconds. The end of the sound if left out' }, example: { sound: 'sd1', from: 0, to: 0.1 } },
  { summary: 'See the time of one mark. A moment mark shows 0.05s on each side of it', input: { sound: 'A sound id', mark: 'A mark id of that sound, such as mk1. Do not give from and to with it' }, example: { sound: 'sd1', mark: 'mk1' } },
];

type ViewPick = { job: Job; from: number; to: number; caption: string; tag: string; focusMark?: string };
type Fail = { error: 'INVALID_INPUT' | 'TARGET_NOT_FOUND'; summary: string };

function viewInput(m: Model, view: Record<string, unknown>): ViewPick | Fail {
  const extra = Object.keys(view).filter((k) => !VIEW_KEYS.includes(k));
  if (extra.length) return { error: 'INVALID_INPUT', summary: `The view does not know: ${extra.join(', ')}. It takes: ${VIEW_KEYS.join(', ')}` };
  const list = () => (m.sounds.length ? m.sounds.slice(0, 30).map((x) => `${x.id} ${q(x.c.name)}`).join(', ') + (m.sounds.length > 30 ? ' and more' : '') : 'none');
  if (view.sound === undefined) return { error: 'INVALID_INPUT', summary: `A view needs sound, a sound id such as sd1. Add layer, from and to, or mark to narrow it. Sounds: ${list()}` };
  if (typeof view.sound !== 'string' || view.sound === '') return { error: 'INVALID_INPUT', summary: `sound is a sound id such as sd1. Got: ${JSON.stringify(view.sound)}` };
  const n = m.byId.get(view.sound);
  if (!n) return { error: 'TARGET_NOT_FOUND', summary: `There is no sound ${view.sound}. Sounds: ${list()}` };
  const end = extent(n);
  const job: Job = { sound: n };
  let from = 0;
  let to = end;
  let caption = '';
  let tag = soundSlug(n);
  let focusMark: string | undefined;
  if (view.layer !== undefined) {
    if (typeof view.layer !== 'string' || view.layer === '') return { error: 'INVALID_INPUT', summary: `layer is a layer id such as ly2. Got: ${JSON.stringify(view.layer)}` };
    const l = n.layers.find((x) => x.id === view.layer);
    if (!l) {
      const other = m.layerById.get(view.layer);
      return { error: 'TARGET_NOT_FOUND', summary: other ? `${view.layer} is a layer of sound ${other.sound.id}, not of ${n.id}. Give sound ${other.sound.id}` : `Sound ${n.id} has no layer ${view.layer}. Its layers: ${n.layers.map((x) => x.id).join(', ') || 'none'}` };
    }
    job.only = l.id;
    caption = `layer ${l.id} only${l.c.mute ? ' (muted in the sound, drawn as if on)' : ''}`;
    tag += `-${slug(l.c.name) || l.id}`;
  }
  if (view.mark !== undefined && (view.from !== undefined || view.to !== undefined)) return { error: 'INVALID_INPUT', summary: 'Give mark or from and to, not both. mark uses the time of the mark' };
  if (view.mark !== undefined) {
    if (typeof view.mark !== 'string' || view.mark === '') return { error: 'INVALID_INPUT', summary: `mark is a mark id such as mk1. Got: ${JSON.stringify(view.mark)}` };
    const mk = n.marks.find((x) => x.id === view.mark);
    if (!mk) {
      const other = m.markById.get(view.mark);
      return { error: 'TARGET_NOT_FOUND', summary: other ? `${view.mark} is a mark of sound ${other.sound.id}, not of ${n.id}` : `Sound ${n.id} has no mark ${view.mark}. Its marks: ${n.marks.map((x) => `${x.id} ${q(x.c.name)}`).join(', ') || 'none'}` };
    }
    from = mk.c.to === null ? Math.max(0, mk.c.from - 0.05) : mk.c.from;
    to = mk.c.to === null ? mk.c.from + 0.05 : mk.c.to;
    caption = [caption, `mark ${q(mk.c.name)} ${mk.c.to === null ? sec(mk.c.from) : `${sec(mk.c.from)}~${sec(mk.c.to)}`}`].filter(Boolean).join(', ');
    tag += `-${slug(mk.c.name) || mk.id}`;
    focusMark = mk.id;
  } else if (view.from !== undefined || view.to !== undefined) {
    if (end === 0) return { error: 'INVALID_INPUT', summary: `Sound ${n.id} has no layers, so it has no time range to see` };
    for (const k of ['from', 'to'] as const) {
      const v = view[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) return { error: 'INVALID_INPUT', summary: `${k} is a number of seconds (for example 0.1). Got: ${JSON.stringify(v)}` };
      if (v !== undefined && ((v as number) < 0 || (v as number) > end)) return { error: 'INVALID_INPUT', summary: `${k} is seconds from 0 to ${fmt(end)} (the end of sound ${n.id}). Got: ${fmt(v as number)}` };
    }
    from = view.from === undefined ? 0 : (view.from as number);
    to = view.to === undefined ? end : (view.to as number);
    if (!(from < to)) return { error: 'INVALID_INPUT', summary: `from (${fmt(from)}) must be earlier than to (${fmt(to)})` };
    caption = [caption, `${sec(from)} to ${sec(to)}`].filter(Boolean).join(', ');
    tag += `-${fmt(from)}s-${fmt(to)}s`;
  }
  return { job, from, to, caption, tag, focusMark };
}

/** 그림 조각들. 표본 수는 함께 그리는 효과음 모두로 정한다(3.1절). */
function panelsOf(picks: Array<{ job: Job; from: number; to: number; caption?: string; focusMark?: string }>, compact: boolean): { panels: PanelInput[]; rate: number } {
  const plan = planRenders(picks.map((p) => p.job));
  const panels = picks.map((p, i): PanelInput => {
    const fits = plan.fits[i];
    const silent = jobLayers(p.job).length === 0;
    return {
      job: p.job,
      rendered: fits && !silent ? renderJob(p.job, plan.rate) : null,
      note: fits ? null : tooLongNote(p.job, plan.heavy[i]),
      from: p.from,
      to: Math.max(p.to, p.from + 0.01),
      compact,
      caption: p.caption,
      focusMark: p.focusMark,
    };
  });
  return { panels, rate: plan.rate };
}

const metaOf = (req: { revision?: string } | undefined, rate?: number) => `${PACKAGE_ID} ${VERSION}${req?.revision ? `; revision ${req.revision}` : ''}${rate ? `; drawn at ${rate} samples per second` : ''}`;

/**
 * 다른 화면이 낸 HTML 쪽(html 디자인의 쪽)에 넣는 부분 하나(코어 032 30절 15번). html 파일과 같은 재생 버튼 부분(html.ts 의 soundsPart)이고,
 * 한 쪽에 효과음 부분이 여럿이어도 고정 스크립트는 하나다. 부분은 문서 전체에 걸리는 이름(id)을 쓰지 않으므로 instance 를 붙일 것이 없다.
 */
function renderPart(s: S, _req: { revision?: string; instance?: string }) {
  const m = buildModel(s);
  if (!m.sounds.length) return { error: 'INVALID_STATE' as const, summary: 'There are no sounds yet. Add one with sound.add or the built-in sample with sample.add' };
  return { ok: true as const, part: soundsPart(m) };
}

function renderOutput(s: S, req: { format?: string; revision?: string; view?: unknown }) {
  const format = req?.format ?? 'svg';
  if (format !== 'svg' && format !== 'html') {
    return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: `${TITLE} output is svg (a waveform picture) or html (a page that plays the sounds). It does not make ${String(req?.format)}. The WAV file is made on the screen with Save WAV` };
  }
  const m = buildModel(s);
  const view = req?.view;
  if (view !== undefined && view !== null) {
    if (!isObject(view)) return { error: 'INVALID_INPUT' as const, summary: `The view is an object like { "sound": "sd1" }. Got: ${JSON.stringify(view)}` };
    if (Object.keys(view).length > 0) {
      if (format !== 'svg') return { error: 'UNSUPPORTED_CAPABILITY' as const, summary: 'A view comes only as svg. html is one page with all the sounds' };
      const v = viewInput(m, view);
      if ('error' in v) return v;
      const { panels, rate } = panelsOf([v], false);
      const basis = { revision: req?.revision ?? null, sound: v.job.sound.id, layer: v.job.only ?? null, from: v.from, to: v.to, mark: v.focusMark ?? null, rate, drawn: panels[0].rendered !== null };
      return { ok: true as const, mediaType: SVG_MEDIA, fileName: `${v.tag}.svg`, content: stackSvg(panels, metaOf(req, rate)), basis };
    }
  }
  if (!m.sounds.length) return { error: 'INVALID_STATE' as const, summary: 'There are no sounds yet. Add one with sound.add or the built-in sample with sample.add' };
  const basis = { revision: req?.revision ?? null, sounds: m.sounds.length, layers: m.sounds.reduce((a, n) => a + n.layers.length, 0) };
  if (format === 'html') return { ok: true as const, mediaType: HTML_MEDIA, fileName: m.sounds.length === 1 ? `${soundSlug(m.sounds[0])}.html` : 'sound-effects.html', content: soundsHtml(m, metaOf(req)), basis };
  const { panels, rate } = panelsOf(
    m.sounds.map((n) => ({ job: { sound: n }, from: 0, to: extent(n) })),
    m.sounds.length > 1,
  );
  return {
    ok: true as const,
    mediaType: SVG_MEDIA,
    fileName: m.sounds.length === 1 ? `${soundSlug(m.sounds[0])}.svg` : 'sound-effects.svg',
    content: stackSvg(panels, metaOf(req, rate)),
    basis: { ...basis, rate, drawn: panels.filter((p) => p.rendered).map((p) => p.job.sound.id) },
  };
}

// --- 내용 읽기(read_content) ---

/** read_content 한 번에 담는 그림(코어의 한도 8). */
export const MAX_PICTURES = 8;

function measuredLine(p: PanelInput): string {
  const n = p.job.sound;
  const who = p.job.only ? `${soundLabel(n)} layer ${p.job.only}` : soundLabel(n);
  if (!p.rendered) return `- ${who}: ${p.note ? `not measured. ${p.note}` : 'silent (no layer plays)'}`;
  const peak = Math.round(p.rendered.peak * 1000) / 1000;
  return `- ${who}: peak ${fmt(peak)}${peak > 1 ? '. CLIPS: the WAV cuts everything above 1, which sounds harsh. Lower gain or the layer volumes' : peak > 0.95 ? ', very close to clipping' : ', no clipping'}`;
}

function readContent(s: S, req: { revision?: string; view?: Record<string, unknown> }) {
  const m = buildModel(s);
  if (!m.sounds.length && !(req?.view && Object.keys(req.view).length)) return { parts: [{ type: 'text' as const, text: noSoundsText() }] };
  let picks: Array<{ job: Job; from: number; to: number; caption?: string; focusMark?: string }>;
  let text: string[];
  if (req?.view && Object.keys(req.view).length) {
    const v = viewInput(m, req.view);
    if ('error' in v) return v;
    picks = [v];
    const n = v.job.sound;
    text = soundLines(n, s.files, undefined, v.job.only ? { layers: [v.job.only] } : undefined);
    if (v.caption) text.push(`The picture shows ${v.caption}.`);
  } else {
    picks = m.sounds.slice(0, MAX_PICTURES).map((n) => ({ job: { sound: n }, from: 0, to: extent(n) }));
    text = [`Sound Effects: ${many(m.sounds.length, 'sound')}. ${READ_HEAD}`, ...m.sounds.map((n) => `\n${soundLines(n, s.files).join('\n')}`)];
  }
  const { panels, rate } = panelsOf(picks, false);
  const measured = panels.some((p) => p.rendered);
  text.push(
    '',
    measured ? `Measured on a render at ${rate} samples per second${rate < SFX_RATE ? ` (the WAV uses ${SFX_RATE}, so the peak can differ a little and high details can differ)` : ''}:` : 'Peaks:',
    ...panels.map(measuredLine),
    `The ${panels.length === 1 ? 'picture' : 'pictures'} below: the waveform on top (light is the peak, dark is the average level; red marks clipping), a bar per layer with its pitch curve (dark line, low to high within that layer) and volume (shaded), and the time axis.`,
  );
  if (m.sounds.length > picks.length && !(req?.view && Object.keys(req.view).length)) text.push(`Only the first ${MAX_PICTURES} sounds have pictures. See another with view { "sound": "${m.sounds[MAX_PICTURES].id}" }.`);
  return {
    parts: [
      { type: 'text' as const, text: text.join('\n') },
      ...panels.map((p) => ({ type: 'svg' as const, svg: stackSvg([p], metaOf(req, rate)), label: `${soundLabel(p.job.sound)}${p.caption ? ` ${p.caption}` : ''}` })),
    ],
  };
}

// --- 안내 ---

const AI_GUIDE = [
  'This screen makes short sound effects for games and apps (jumps, coins, hits, lasers, explosions). A sound is not recorded audio: each sound (sd plus a number) is made from layers (ly plus a number), and the screen computes the audio from them. A layer has a wave (sine, square, saw, triangle, noise, harmonics), a start and a length in seconds, a pitch curve and a volume curve, and optionally a filter (lowpass, highpass, bandpass) with a cutoff curve, vibrato, duty (square only) or harmonics (the strength of each overtone, for the harmonics wave). Layers of one sound play together and add up. Marks (mk plus a number) name a moment or a time range of a sound, so you and the person can say "the landing" instead of numbers.',
  'Curves are lists of points [t, value] or [t, value, shape]. t is seconds from the start of the layer, not of the sound. The shape on a point says how the value moves from that point to the next one: linear (the default), exp (a natural fade; use it for volume), smooth (eases at both ends) or hold (stays, then jumps; for 8-bit arpeggios). So to fade out with exp, put "exp" on the point where the fade starts, not on the last point. Pitch moves evenly in musical pitch between points (each octave takes the same time). Before the first point the value is the first value, after the last point the last value. An empty pitch curve is 440 Hz and an empty volume curve is 1. For noise, the pitch curve is the noise rate: high is hiss, low is a rough rumble.',
  'If there are no sounds, ask the person what they need. Make a whole sound in one step with sound.add and its layers. You can add five built-in retro sounds (Jump, Coin, Hit, Laser, Explosion) with sample.add { "sample": "retro" } as starting points to copy and change.',
  'You cannot hear the sounds. After you make or change a sound, ask the person to play it on the screen and tell you how it sounds, then adjust from their words. When tuning, change one thing at a time.',
  'How to read this screen. read_concept is the main way and costs little: every sound with its length, gain, echo and WAV state, every layer with its curves (pitch in Hz with the nearest note, like 440 Hz (A4)), and the marks. Give scope a sound, layer or mark id to read only that. Use read_image with a view like { "sound": "sd1" } only when you need to see the shape: the loudness over time, where layers overlap, clipping. Add "layer", "from" and "to", or "mark" to narrow it. read_content gives the text, a waveform picture per sound and the measured peak of each sound; use it after big changes or when the person says a sound is too loud or distorted. Do not read a picture after every change. Pictures and peaks are computed at a lowered sample rate so they fit the time limit: the shape is right, but fine high details can differ.',
  'Sound design tips. Start sounds fast: volume from 0 to its level within 0.002 to 0.01s, then fade with exp. Rising pitch slides feel like jumps and power-ups; falling ones like lasers, hits and failures. Coins and pickups are two or three short notes joined with hold. Explosions and hits are noise with a lowpass filter whose cutoff falls, plus a low, falling triangle or sine for weight. Short square waves sound retro; duty 0.125 or 0.25 is thinner and brighter. Layers add up: keep each layer at about 0.3 to 0.5 volume when several play at once, and gain at 0.8 or less, so the sum stays under 1. A sum over 1 clips (the WAV cuts it and it sounds harsh). The text warns when the layers can add up to more than 1.',
  'You cannot make the WAV file. The person presses Save WAV on the screen; the screen makes the WAV from the same settings and links it to the sound with wav.set (that operation is for the screen). The text shows the WAV state of each sound: none, up to date, or out of date (the sound changed after the WAV was made; ask the person to press Save WAV again).',
  'When the person says "this", "here" or "this part", call read_selection first. It says which sound, layers, time range, curve points or mark the person picked, the play position they were at, and each layer\'s pitch and volume at the start and end of a picked range. When a range was picked, change only the curve points inside it.',
  'layer.set changes only the fields you give. curve.set replaces one whole curve, so send every point you want to keep. A point at 0.1s in a layer that starts at 0.2s plays at 0.3s of the sound. sound.copy makes a variation to compare with the original.',
  'Write names in the language the person uses.',
].join(' ');

const LAYER_INPUT: Record<string, string> = {
  wave: `one of ${SFX_WAVES.join(', ')}. Required for layer.add`,
  length: `how long the layer plays, in seconds (more than 0; start + length up to ${SFX_LIMITS.seconds}). Required for layer.add`,
  start: 'when the layer starts, in seconds from the start of the sound. 0 if left out',
  pitch: `pitch curve: points [t, hz] or [t, hz, shape], t in seconds from the layer start, hz ${SFX_LIMITS.minHz} to ${SFX_LIMITS.maxHz}. For noise it is the noise rate. Empty means 440 Hz`,
  volume: 'volume curve: points [t, v] or [t, v, shape], v 0 to 4. Empty means 1. Start at 0 and rise within 0.01s to avoid a click',
  duty: 'square only: the part of each cycle that is up, 0.05 to 0.95. 0.5 if left out',
  harmonics: `harmonics wave only: 1 to ${SFX_LIMITS.harmonics} numbers from 0 to 1, the strength of the base tone, then 2 times, 3 times its pitch and so on`,
  vibrato: '{ rate: wobbles per second 0 to 50, depth: semitones 0 to 24 } or null to remove',
  filter: '{ type: lowpass, highpass or bandpass, cutoff: points [t, hz] like pitch (1000 Hz if left out), q: resonance 0.1 to 20 (0.707 if left out) } or null to remove. layer.set changes only the filter fields you give',
  seed: 'noise only: a whole number that picks the noise pattern, 0 to 2147483647. 1 if left out',
  name: `name of the layer, up to ${MAX_NAME} characters. Optional`,
  mute: 'true makes the layer silent (it is not counted in the length). false if left out',
};

const DESCRIPTION: Description & { views: typeof VIEWS } = {
  id: PACKAGE_ID,
  version: VERSION,
  title: TITLE,
  aiGuide: AI_GUIDE,
  views: VIEWS,
  markGuide: `Names are plain text. Do not use marks inside text. For a sound or layer made in the same request, give "as" a $name and use it in sound, layer and after of later operations. Curve shapes: ${SFX_SHAPES.join(', ')}.`,
  operations: [
    {
      op: 'sound.add',
      input: {
        name: `name of the sound, 1 to ${MAX_NAME} characters. Required`,
        gain: `overall volume, 0 to 2. ${DEFAULT_GAIN} if left out`,
        echo: '{ delay: seconds between repeats 0.01 to 1, feedback: 0 to 0.95 (0.3 if left out), mix: 0 to 1 (0.3 if left out) }. No echo if left out',
        after: 'the sound to put it right after. At the end of the list if left out, first if null',
        layers: `a list of up to ${SFX_LIMITS.layers} layers, each like the input of layer.add without sound and after. Optional`,
      },
      summary: 'Adds a sound, with its layers if you give them',
      example: [
        {
          op: 'sound.add',
          as: '$jump',
          input: {
            name: 'Jump',
            layers: [{ name: 'tone', wave: 'square', length: 0.25, pitch: [[0, 180], [0.2, 640]], volume: [[0, 0], [0.005, 0.45], [0.05, 0.45, 'exp'], [0.25, 0]] }],
          },
        },
        { op: 'mark.add', input: { sound: '$jump', name: 'rise', from: 0, to: 0.2 } },
      ],
    },
    { op: 'sound.set', input: { sound: 'sound id', name: 'new name', gain: 'overall volume 0 to 2', echo: 'echo fields to change, or null to remove the echo' }, summary: 'Changes the name, gain or echo of a sound. Only the fields you give change', example: [{ op: 'sound.set', input: { sound: 'sd1', gain: 0.6, echo: { delay: 0.12, feedback: 0.3, mix: 0.25 } } }] },
    { op: 'sound.copy', input: { sound: 'sound id', name: 'name of the copy. "<name> copy" if left out' }, summary: 'Copies a sound with its layers and marks, right after it. Use it to try a variation. The WAV is not copied', example: [{ op: 'sound.copy', input: { sound: 'sd1', name: 'Jump high' } }] },
    { op: 'sound.move', input: { sound: 'sound id', after: 'the sound to put it right after. First if left out or null' }, summary: 'Changes the place of a sound in the list', example: [{ op: 'sound.move', input: { sound: 'sd3', after: 'sd1' } }] },
    { op: 'sound.remove', input: { sound: 'sound id' }, summary: 'Removes a sound with its layers and marks', example: [{ op: 'sound.remove', input: { sound: 'sd4' } }] },
    { op: 'sample.add', input: { sample: `built-in sample id: ${SAMPLES.map((x) => `${x.id} (${x.title})`).join(', ')}` }, summary: 'Adds the sounds of a built-in sample at the end of the list', example: [{ op: 'sample.add', input: { sample: 'retro' } }] },
    {
      op: 'layer.add',
      input: { sound: 'sound id or $name', after: 'the layer to put it right after. At the end if left out, first if null', ...LAYER_INPUT },
      summary: 'Adds a layer to a sound',
      example: [{ op: 'layer.add', input: { sound: 'sd1', name: 'click', wave: 'noise', length: 0.02, pitch: [[0, 9000]], volume: [[0, 0], [0.001, 0.3, 'exp'], [0.02, 0]] } }],
    },
    {
      op: 'layer.set',
      input: { layer: 'layer id', ...LAYER_INPUT },
      summary: 'Changes the fields you give. vibrato: null and filter: null remove them. To change one curve, curve.set is shorter',
      example: [{ op: 'layer.set', input: { layer: 'ly1', duty: 0.25, vibrato: { rate: 8, depth: 0.3 } } }],
    },
    { op: 'layer.move', input: { layer: 'layer id', after: 'the layer of the same sound to put it right after. First if left out or null' }, summary: 'Changes the place of a layer in its sound. It does not change the sound', example: [{ op: 'layer.move', input: { layer: 'ly4', after: null } }] },
    { op: 'layer.remove', input: { layer: 'layer id' }, summary: 'Removes a layer', example: [{ op: 'layer.remove', input: { layer: 'ly7' } }] },
    {
      op: 'curve.set',
      input: { layer: 'layer id', curve: 'pitch, volume or cutoff (cutoff only when the layer has a filter)', points: `the whole new curve. ${CURVE_HELP}. [] clears it` },
      summary: 'Replaces one curve of a layer. Send every point you want to keep',
      example: [
        { op: 'curve.set', input: { layer: 'ly1', curve: 'pitch', points: [[0, 200], [0.2, 800, 'smooth'], [0.26, 760]] } },
        { op: 'curve.set', input: { layer: 'ly3', curve: 'cutoff', points: [[0, 8000], [0.1, 900]] } },
      ],
    },
    { op: 'mark.add', input: { sound: 'sound id', name: `name, 1 to ${MAX_NAME} characters`, from: 'the moment, or the start of a time range, in seconds from the start of the sound', to: 'the end of a time range. Leave it out for one moment' }, summary: 'Names a moment or a time range of a sound', example: [{ op: 'mark.add', input: { sound: 'sd1', name: 'peak', from: 0.2 } }] },
    { op: 'mark.set', input: { mark: 'mark id', name: 'new name', from: 'new start', to: 'new end, or null for one moment' }, summary: 'Changes a mark. Only the fields you give change', example: [{ op: 'mark.set', input: { mark: 'mk1', to: 0.18 } }] },
    { op: 'mark.remove', input: { mark: 'mark id' }, summary: 'Removes a mark', example: [{ op: 'mark.remove', input: { mark: 'mk7' } }] },
    {
      op: 'wav.set',
      input: { sound: 'sound id', file: 'the work file id of the WAV the screen made (file-7), or null to remove the link', digest: 'the sfxDigest of the sound when the WAV was made (8 hex digits)' },
      summary: 'For the screen: links the WAV file made with Save WAV to a sound. The AI cannot make WAV files',
    },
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

/**
 * 처음 record. 코어는 지금 언제나 {} 를 넘기므로 빈 화면이다. { sample: "retro" } 를 받으면 내장 샘플의 효과음으로 시작한다(5절).
 * 코어가 input 을 넘기지 않아도 AI 와 화면이 같은 샘플을 sample.add 로 더할 수 있다.
 */
function initialize(input: unknown, ctx: { tempNames: string[]; stepIndex: number }) {
  if (!isObject(input) || input.sample === undefined) return [];
  const out = run(() => OPERATIONS['sample.add']({ records: {} }, { sample: input.sample }, (k) => `$~0.${k}`, { tempNames: ctx?.tempNames ?? [], stepIndex: 0 }));
  if ('error' in out) throw new Error(out.summary);
  return out.changes;
}

export interface SfxLogic extends PluginLogic {
  describeSelection: typeof describeSelection;
  renderOutput: typeof renderOutput;
  renderPart: typeof renderPart;
  readContent: typeof readContent;
}

const logic: SfxLogic = {
  describe: () => DESCRIPTION,
  initialize,
  plan(state, op, ctx): PlanResult {
    const handler = OPERATIONS[op.op];
    if (!handler) return { error: 'INVALID_INPUT', summary: `Unknown operation ${op.op}. Operations: ${Object.keys(OPERATIONS).join(', ')}` };
    const id = (k: number) => (k === 0 && op.as ? op.as : `$~${ctx.stepIndex}.${k}`);
    // 코어는 한 요청의 요약을 이어 붙인다. 조작마다 문장으로 끝내야 이어 읽힌다
    return run(() => {
      const input = op.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new Reject('INVALID_INPUT', 'input is an object');
      const out = handler(state, input, id, ctx);
      return { ...out, summary: /[.?!]$/.test(out.summary) ? out.summary : `${out.summary}.` };
    });
  },
  validate,
  project: (state, scope, mine) => run(() => project(state, scope, mine)),
  extractRefs: refsOf,
  prepareGeneration: () => ({ error: 'UNSUPPORTED_CAPABILITY', summary: 'Sound Effects does not make output for the AI to rewrite. Sounds become an SVG picture or an HTML page through renderOutput, and WAV files on the screen' }),
  interpretSelection: () => ({ candidates: [] }),
  resolveTarget(state, target) {
    const r = state.records[target.id];
    if (!r) return { found: false };
    if (r.type === 'sound') return { found: true, label: `sound ${label(state, r.id)}` };
    if (r.type === 'layer') return { found: true, label: `layer ${label(state, r.id)} of sound ${label(state, layerC(r).sound)}` };
    if (r.type === 'mark') return { found: true, label: `mark ${markText(r.id, markC(r))} of sound ${label(state, markC(r).sound)}` };
    return { found: true, label: r.id };
  },
  describeSelection,
  renderOutput,
  renderPart,
  readContent,
};

(globalThis as unknown as { __aicPlugin: PluginLogic }).__aicPlugin = logic;

