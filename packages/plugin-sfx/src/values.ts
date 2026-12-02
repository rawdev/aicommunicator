// 효과음의 값: 입력을 읽고 거절하는 것, 저장된 내용이 맞는지 보는 것, 숫자를 글로 적는 것(docs/ko/plugins/sfx.md 4절).
// 거절 글은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 어떤 값을 받는지 적는다. 한도는 소리를 만드는 계산(synth.js)과 같은 값을 쓴다.
import type { CallContext } from '@aic/plugin-sdk';
import type { FilterContent, LayerContent, MarkContent, SoundContent } from './model.ts';
import { SFX_CURVES, SFX_FILTERS, SFX_LIMITS, SFX_SHAPES, SFX_WAVES, type CurveName, type FilterType, type Point, type Shape, type SynthEcho, type SynthVibrato, type Wave } from './synth.js';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

// --- 한도와 기본값 ---

/** 한 화면의 효과음. 소리를 만드는 계산에는 한도가 없지만 그림과 HTML 출력이 1MB 안에 들도록 둔다. */
export const MAX_SOUNDS = 64;
/** 효과음 하나의 이름 붙은 시간. */
export const MAX_MARKS = 32;
/**
 * 한 화면의 층과 곡선의 점을 모두 합한 한도. 논리는 부를 때마다 상태 전체를 받아 읽으므로, 이것이 없으면 효과음 64개에 층 32개씩과
 * 곡선마다 점 256개(점 150만 개)가 한 번 부름의 2초를 넘는다. 이 한도에서 읽기와 그림이 0.5초 안팎이다(logic.test.ts 의 가장 무거운 화면).
 */
export const MAX_LAYERS = 256;
export const MAX_POINTS = 20000;
export const MAX_NAME = 80;
export const DEFAULT_GAIN = 0.8;
export const DEFAULT_DUTY = 0.5;
export const DEFAULT_Q = 0.707;
export const DEFAULT_SEED = 1;
export const DEFAULT_CUTOFF: Point[] = [[0, 1000]];
export const DEFAULT_ECHO = { feedback: 0.3, mix: 0.3 };
export const MAX_SEED = 2147483647;
export const FILE_ID = /^file-[1-9][0-9]*$/;
export const DIGEST = /^[0-9a-f]{8}$/;
/** WAV 파일로 받는 media type. 코어는 확장자 .wav 를 audio/wav 로 적는다(core/src/files/detect.ts). */
export const WAV_TYPES = ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];

// --- 숫자와 글 ---

const roundTo = (v: number, k: number) => {
  const r = Math.round(v * k) / k;
  return r === 0 ? 0 : r;
};
/** 시각, 크기, 비율을 저장할 때의 자릿수(0.1ms). */
export const r4 = (v: number) => roundTo(v, 10000);
/** Hz 를 저장할 때의 자릿수. */
export const r3 = (v: number) => roundTo(v, 1000);
/** 저장한 숫자를 글로 적는다. */
export const fmt = (v: number) => String(r4(v));
/** 계산한 값을 글로 적는다(셋째 자리). */
export const fmt3 = (v: number) => String(r3(v));
export const sec = (t: number) => `${fmt(t)}s`;
export const q = (t: string) => `"${t}"`;
export const many = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Hz 에 가장 가까운 음 이름(A4 = 440 Hz). 5 cent 보다 멀면 얼마나 먼지 붙인다. 16 Hz 아래는 음으로 듣지 않으므로 null 이다. */
export function noteName(hz: number): string | null {
  if (!(hz >= 16) || !Number.isFinite(hz)) return null;
  const midi = 69 + 12 * Math.log2(hz / 440);
  const near = Math.round(midi);
  const cents = Math.round((midi - near) * 100);
  const name = `${NOTE_NAMES[((near % 12) + 12) % 12]}${Math.floor(near / 12) - 1}`;
  return Math.abs(cents) < 5 ? name : `${name} ${cents > 0 ? '+' : ''}${cents} cents`;
}

/** 높이를 Hz 와 음 이름으로. 예: 440 Hz (A4). */
export function hzText(hz: number): string {
  const note = noteName(hz);
  return `${fmt3(hz)} Hz${note ? ` (${note})` : ''}`;
}

// --- 입력 ---

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const got = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v));

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
export function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Fields ${what} does not know: ${extra.join(', ')}. Fields it takes: ${allowed.join(', ')}`);
}

export function numInput(v: unknown, what: string, min: number, max: number, opts: { above?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${what} is a number (write it without quotes). Got: ${got(v)}`);
  if (v < min || v > max || (opts.above && v <= min)) throw new Reject('INVALID_INPUT', `${what} is ${opts.above ? `more than ${min} and up to` : `from ${min} to`} ${max}. Got: ${v}`);
  return v;
}

function textInput(v: unknown, what: string, ctx: CallContext): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text. Got: ${got(v)}`);
  const t = v.trim();
  if (t.length > MAX_NAME) throw new Reject('INVALID_INPUT', `${what} is longer than ${MAX_NAME} characters (${t.length})`);
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new Reject('INVALID_INPUT', `${what} is one line of text without line breaks or control characters`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `"${t}" is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}

/** 이름. need 가 참이면 빈 이름을 받지 않는다. */
export function nameInput(v: unknown, what: string, ctx: CallContext, need: boolean): string {
  const t = textInput(v, what, ctx);
  if (need && t === '') throw new Reject('INVALID_INPUT', `${what} is required: one line of text, 1 to ${MAX_NAME} characters`);
  return t;
}

/** 시각(초). 효과음 하나의 길이 한도 안이다. */
export const timeInput = (v: unknown, what: string) => r4(numInput(v, `${what} (seconds)`, 0, SFX_LIMITS.seconds));

export const gainInput = (v: unknown) => r4(numInput(v, 'gain (overall volume of the sound)', 0, 2));

const CURVE_WORD: Record<CurveName, string> = {
  pitch: 'pitch points are [t, hz] or [t, hz, shape]',
  volume: 'volume points are [t, v] or [t, v, shape]',
  cutoff: 'cutoff points are [t, hz] or [t, hz, shape]',
};
const CURVE_RANGE: Record<CurveName, [number, number]> = { pitch: [SFX_LIMITS.minHz, SFX_LIMITS.maxHz], volume: [0, 4], cutoff: [SFX_LIMITS.minHz, SFX_LIMITS.maxHz] };
export const SHAPE_HELP = `shape is one of ${SFX_SHAPES.join(', ')} and says how the value moves from that point to the next (linear if left out)`;
export const CURVE_HELP = `A curve is a list of up to ${SFX_LIMITS.points} points. t is seconds from the start of the layer (0 to ${SFX_LIMITS.seconds}). Pitch and cutoff hz are ${SFX_LIMITS.minHz} to ${SFX_LIMITS.maxHz}, volume v is 0 to 4. ${SHAPE_HELP}`;

/**
 * 곡선 하나. 점은 [t, 값] 이나 [t, 값, shape] 이다. 시각 차례가 아니어도 받고 시각 차례로 정리해 둔다(같은 시각은 준 차례). shape 이
 * linear 면 빼고 적는다. 그래야 화면과 논리가 같은 값으로 지문(sfxDigest)을 구한다. null 은 빈 곡선이다.
 */
export function curveInput(v: unknown, curve: CurveName): Point[] {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Reject('INVALID_INPUT', `${curve} is a list of points, like [[0, 440], [0.2, 880]]: ${CURVE_WORD[curve]}. Got: ${got(v)}`);
  if (v.length > SFX_LIMITS.points) throw new Reject('INVALID_INPUT', `${curve} has ${v.length} points. A curve has at most ${SFX_LIMITS.points}`);
  const [lo, hi] = CURVE_RANGE[curve];
  const points = v.map((p, i): [Point, number] => {
    const at = `${curve}[${i}]`;
    if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3)) throw new Reject('INVALID_INPUT', `${at} is not a point: ${CURVE_WORD[curve]}. Got: ${got(p)}`);
    const t = r4(numInput(p[0], `t of ${at} (seconds from the layer start)`, 0, SFX_LIMITS.seconds));
    const value = curve === 'volume' ? r4(numInput(p[1], `v of ${at} (volume)`, lo, hi)) : r3(numInput(p[1], `hz of ${at}`, lo, hi));
    const shape = p.length === 3 ? p[2] : 'linear';
    if (typeof shape !== 'string' || !(SFX_SHAPES as readonly string[]).includes(shape)) throw new Reject('INVALID_INPUT', `The third value of ${at} is a shape: ${SHAPE_HELP}. Got: ${got(shape)}`);
    return [shape === 'linear' ? [t, value] : [t, value, shape as Shape], i];
  });
  return points.sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map((x) => x[0]);
}

export function waveInput(v: unknown): Wave {
  if (typeof v !== 'string' || !(SFX_WAVES as readonly string[]).includes(v)) throw new Reject('INVALID_INPUT', `wave is one of ${SFX_WAVES.join(', ')}. Got: ${got(v)}`);
  return v as Wave;
}

export function curveNameInput(v: unknown): CurveName {
  if (typeof v !== 'string' || !(SFX_CURVES as readonly string[]).includes(v)) throw new Reject('INVALID_INPUT', `curve is one of ${SFX_CURVES.join(', ')}. Got: ${got(v)}`);
  return v as CurveName;
}

export function echoInput(v: unknown, base: SynthEcho | null): SynthEcho | null {
  if (v === null) return null;
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `echo is { delay, feedback?, mix? } or null (no echo). Got: ${got(v)}`);
  onlyKeys(v, ['delay', 'feedback', 'mix'], 'echo');
  if (v.delay === undefined && !base) throw new Reject('INVALID_INPUT', 'echo needs delay: seconds between repeats, 0.01 to 1');
  return {
    delay: v.delay === undefined ? base!.delay : r4(numInput(v.delay, 'echo.delay (seconds between repeats)', 0.01, 1)),
    feedback: v.feedback === undefined ? (base?.feedback ?? DEFAULT_ECHO.feedback) : r4(numInput(v.feedback, 'echo.feedback (how much of each repeat comes back)', 0, 0.95)),
    mix: v.mix === undefined ? (base?.mix ?? DEFAULT_ECHO.mix) : r4(numInput(v.mix, 'echo.mix (how loud the repeats are)', 0, 1)),
  };
}

function vibratoInput(v: unknown, base: SynthVibrato | null): SynthVibrato | null {
  if (v === null) return null;
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `vibrato is { rate, depth } or null (no vibrato). Got: ${got(v)}`);
  onlyKeys(v, ['rate', 'depth'], 'vibrato');
  if (!base && (v.rate === undefined || v.depth === undefined)) throw new Reject('INVALID_INPUT', 'A new vibrato needs rate (wobbles per second, 0 to 50) and depth (semitones, 0 to 24)');
  return {
    rate: v.rate === undefined ? base!.rate : r4(numInput(v.rate, 'vibrato.rate (wobbles per second)', 0, 50)),
    depth: v.depth === undefined ? base!.depth : r4(numInput(v.depth, 'vibrato.depth (semitones)', 0, 24)),
  };
}

function filterInput(v: unknown, base: FilterContent | null): FilterContent | null {
  if (v === null) return null;
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `filter is { type, cutoff?, q? } or null (no filter). Got: ${got(v)}`);
  onlyKeys(v, ['type', 'cutoff', 'q'], 'filter');
  if (!base && v.type === undefined) throw new Reject('INVALID_INPUT', `A new filter needs type: ${SFX_FILTERS.join(', ')}`);
  let type = base?.type as FilterType;
  if (v.type !== undefined) {
    if (typeof v.type !== 'string' || !(SFX_FILTERS as readonly string[]).includes(v.type)) throw new Reject('INVALID_INPUT', `filter.type is one of ${SFX_FILTERS.join(', ')}. Got: ${got(v.type)}`);
    type = v.type as FilterType;
  }
  const cutoff = v.cutoff === undefined ? (base?.cutoff ?? DEFAULT_CUTOFF.map((p) => [...p] as Point)) : curveInput(v.cutoff, 'cutoff');
  const qv = v.q === undefined ? (base?.q ?? DEFAULT_Q) : r4(numInput(v.q, 'filter.q (resonance)', 0.1, 20));
  return { type, cutoff, q: qv };
}

function harmonicsInput(v: unknown): number[] | null {
  if (v === null) return null;
  if (!Array.isArray(v) || v.length < 1 || v.length > SFX_LIMITS.harmonics) throw new Reject('INVALID_INPUT', `harmonics is a list of 1 to ${SFX_LIMITS.harmonics} numbers from 0 to 1: the strength of the base tone, then of 2 times, 3 times its pitch and so on. Got: ${got(v)}`);
  const list = v.map((x, i) => r4(numInput(x, `harmonics[${i}]`, 0, 1)));
  if (list.every((x) => x === 0)) throw new Reject('INVALID_INPUT', 'At least one of harmonics must be more than 0, or the layer is silent');
  return list;
}

export function seedInput(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_SEED) throw new Reject('INVALID_INPUT', `seed is a whole number from 0 to ${MAX_SEED}. Got: ${got(v)}`);
  return v;
}

/** 층의 칸(layer.add 와 layer.set 이 받는 칸 가운데 sound, after, layer 를 뺀 것). */
export const LAYER_FIELDS = ['wave', 'length', 'start', 'pitch', 'volume', 'duty', 'harmonics', 'vibrato', 'filter', 'seed', 'name', 'mute'] as const;

export type LayerValues = Omit<LayerContent, 'sound' | 'order'>;

/**
 * 층의 값. base 가 없으면(layer.add) wave 와 length 가 있어야 하고 나머지는 기본값이다. base 가 있으면(layer.set) 준 칸만 바꾼다.
 * vibrato 와 filter 는 준 칸만 바꾸고 null 은 없앤다. 시작과 길이는 합해 효과음 하나의 길이 한도(10초) 안이다.
 */
export function layerValues(input: Record<string, unknown>, ctx: CallContext, base: LayerValues | null): LayerValues {
  if (!base && input.wave === undefined) throw new Reject('INVALID_INPUT', `wave is required: one of ${SFX_WAVES.join(', ')}`);
  if (!base && input.length === undefined) throw new Reject('INVALID_INPUT', `length is required: how long the layer sounds, in seconds (more than 0, start + length up to ${SFX_LIMITS.seconds})`);
  const has = (k: string) => input[k] !== undefined;
  const start = has('start') ? timeInput(input.start, 'start') : (base?.start ?? 0);
  const length = has('length') ? r4(numInput(input.length, 'length (seconds)', 0, SFX_LIMITS.seconds, { above: true })) : base!.length;
  if (length <= 0) throw new Reject('INVALID_INPUT', `length is more than 0 and up to ${SFX_LIMITS.seconds} seconds. Got: ${input.length}`);
  if (r4(start + length) > SFX_LIMITS.seconds) {
    throw new Reject('INVALID_INPUT', `start ${sec(start)} + length ${sec(length)} = ${sec(r4(start + length))}. A layer must end by ${SFX_LIMITS.seconds}s. Make start or length smaller`);
  }
  if (has('mute') && typeof input.mute !== 'boolean') throw new Reject('INVALID_INPUT', `mute is true (the layer is silent and not counted in the length) or false. Got: ${got(input.mute)}`);
  return {
    name: has('name') || !base ? nameInput(input.name, 'name', ctx, false) : base.name,
    wave: has('wave') ? waveInput(input.wave) : base!.wave,
    start,
    length,
    pitch: has('pitch') ? curveInput(input.pitch, 'pitch') : (base?.pitch ?? []),
    volume: has('volume') ? curveInput(input.volume, 'volume') : (base?.volume ?? []),
    duty: has('duty') ? r4(numInput(input.duty, 'duty (the part of each cycle a square wave is up)', 0.05, 0.95)) : (base?.duty ?? DEFAULT_DUTY),
    harmonics: has('harmonics') ? harmonicsInput(input.harmonics) : (base?.harmonics ?? null),
    vibrato: has('vibrato') ? vibratoInput(input.vibrato, base?.vibrato ?? null) : (base?.vibrato ?? null),
    filter: has('filter') ? filterInput(input.filter, base?.filter ?? null) : (base?.filter ?? null),
    seed: has('seed') ? seedInput(input.seed) : (base?.seed ?? DEFAULT_SEED),
    mute: has('mute') ? (input.mute as boolean) : (base?.mute ?? false),
  };
}

// --- 저장된 내용 검사(validate) ---

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const inRange = (v: unknown, lo: number, hi: number): v is number => finite(v) && v >= lo && v <= hi;

function pointsProblem(v: unknown, curve: CurveName): string | null {
  if (!Array.isArray(v) || v.length > SFX_LIMITS.points) return `${curve} is not a list of up to ${SFX_LIMITS.points} points`;
  const [lo, hi] = CURVE_RANGE[curve];
  let last = -Infinity;
  for (const p of v) {
    if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3) || !inRange(p[0], 0, SFX_LIMITS.seconds) || !inRange(p[1], lo, hi)) return `a point of ${curve} is wrong`;
    if (p.length === 3 && !(SFX_SHAPES as readonly unknown[]).includes(p[2])) return `a shape in ${curve} is wrong`;
    if (p[0] < last) return `the points of ${curve} are not in time order`;
    last = p[0];
  }
  return null;
}

function echoProblem(e: unknown): string | null {
  if (e === null) return null;
  return isObject(e) && inRange(e.delay, 0.01, 1) && inRange(e.feedback, 0, 0.95) && inRange(e.mix, 0, 1) ? null : 'echo is wrong';
}

export function soundProblem(c: unknown): string | null {
  if (!isObject(c)) return 'the sound content is not an object';
  const x = c as unknown as SoundContent;
  if (typeof x.name !== 'string' || x.name === '' || x.name.length > MAX_NAME) return `the name is not 1 to ${MAX_NAME} characters`;
  if (typeof x.order !== 'string' || x.order === '') return 'the order is missing';
  if (!inRange(x.gain, 0, 2)) return 'gain is not 0 to 2';
  const e = x.echo === undefined ? 'echo is missing' : echoProblem(x.echo);
  if (e) return e;
  if (x.wav !== null && !(isObject(x.wav) && typeof x.wav.file === 'string' && FILE_ID.test(x.wav.file) && typeof x.wav.digest === 'string' && DIGEST.test(x.wav.digest))) return 'wav is not null or { file, digest }';
  return null;
}

export function layerProblem(c: unknown): string | null {
  if (!isObject(c)) return 'the layer content is not an object';
  const x = c as unknown as LayerContent;
  if (typeof x.sound !== 'string' || x.sound === '') return 'the sound is missing';
  if (typeof x.name !== 'string' || x.name.length > MAX_NAME) return `the name is longer than ${MAX_NAME} characters`;
  if (typeof x.order !== 'string' || x.order === '') return 'the order is missing';
  if (!(SFX_WAVES as readonly unknown[]).includes(x.wave)) return 'the wave is unknown';
  if (!inRange(x.start, 0, SFX_LIMITS.seconds) || !inRange(x.length, 0, SFX_LIMITS.seconds) || x.length <= 0 || x.start + x.length > SFX_LIMITS.seconds + 1e-9) return `start and length must stay within ${SFX_LIMITS.seconds}s`;
  for (const curve of ['pitch', 'volume'] as const) {
    const p = pointsProblem(x[curve], curve);
    if (p) return p;
  }
  if (!inRange(x.duty, 0.05, 0.95)) return 'duty is not 0.05 to 0.95';
  if (x.harmonics !== null && !(Array.isArray(x.harmonics) && x.harmonics.length >= 1 && x.harmonics.length <= SFX_LIMITS.harmonics && x.harmonics.every((h) => inRange(h, 0, 1)))) return 'harmonics is wrong';
  if (x.vibrato !== null && !(isObject(x.vibrato) && inRange(x.vibrato.rate, 0, 50) && inRange(x.vibrato.depth, 0, 24))) return 'vibrato is wrong';
  if (x.filter !== null) {
    if (!isObject(x.filter) || !(SFX_FILTERS as readonly unknown[]).includes(x.filter.type) || !inRange(x.filter.q, 0.1, 20)) return 'filter is wrong';
    const p = pointsProblem(x.filter.cutoff, 'cutoff');
    if (p) return p;
  }
  if (!Number.isInteger(x.seed) || x.seed < 0 || x.seed > MAX_SEED) return 'seed is wrong';
  if (typeof x.mute !== 'boolean') return 'mute is not true or false';
  return null;
}

export function markProblem(c: unknown): string | null {
  if (!isObject(c)) return 'the mark content is not an object';
  const x = c as unknown as MarkContent;
  if (typeof x.sound !== 'string' || x.sound === '') return 'the sound is missing';
  if (typeof x.name !== 'string' || x.name === '' || x.name.length > MAX_NAME) return `the name is not 1 to ${MAX_NAME} characters`;
  if (!inRange(x.from, 0, SFX_LIMITS.seconds)) return `from is not 0 to ${SFX_LIMITS.seconds}`;
  if (x.to !== null && !(inRange(x.to, 0, SFX_LIMITS.seconds) && x.to > x.from)) return 'to is not null or later than from';
  return null;
}
