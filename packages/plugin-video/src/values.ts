// 동영상의 값: 입력을 읽고 거절하는 것, 한도, 숫자와 시각을 글로 적는 것(docs/ko/plugins/video.md 4절, 13절).
// 거절 글은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 어떤 값을 받는지 적는다.
import type { CallContext } from '@aic/plugin-sdk';
import { VC_EASES, VC_EFFECTS, VC_FITS, VC_SHAPES, VC_TRANSITIONS, vcFrameOf, vcR3, vcR4, vcTimecode, type Crop, type Ease, type EffectKind, type Fit, type Region, type TextStyle, type TransitionKind } from './compose.js';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY',
    message: string,
  ) {
    super(message);
  }
}

// --- 한도 ---
// 논리는 부를 때마다 상태 전체를 읽고(한 번에 10초, 아래 한도를 정할 때는 2초), 화면은 장면마다 composeAt 을 부른다. 이 한도에서 읽기와 그림이 그 안에 든다
// (logic.test.ts 의 가장 무거운 작업).

export const MAX_SOURCES = 200;
export const MAX_TRACKS = 32;
export const MAX_CLIPS = 2000;
export const MAX_KEYS = 10000;
export const MAX_EFFECTS = 2000;
export const MAX_TRANSITIONS = 2000;
export const MAX_MARKS = 500;
/** 한 작업의 정지 장면. 넘으면 화면이 저절로 뜨기를 멈춘다(7절). */
export const MAX_FRAMES = 400;
/** 저절로 뜨는 정지 장면은 이만큼까지다. 남은 자리는 AI 의 요청(want)과 사람의 선택이 쓴다. */
export const AUTO_FRAMES = 340;
export const MAX_WANTS = 100;
/** captions.add 한 번의 자막 줄. */
export const MAX_CAPTIONS = 500;
/** 한 조작이 지우거나 옮기는 클립. */
export const MAX_BATCH = 500;
export const MAX_NAME = 80;
export const MAX_TEXT = 2000;
export const MAX_NOTE = 500;
/** 완성 영상의 시각(초): 6시간. */
export const MAX_TIME = 21600;
/** 원본의 시각(초): 24시간. */
export const MAX_SOURCE_TIME = 86400;

export const DEFAULT_PROJECT = { name: '', width: 1280, height: 720, fps: 30, background: '#000000' };
export const IMAGE_LENGTH = 5;
export const TEXT_LENGTH = 3;

export const FILE_ID = /^file-[1-9][0-9]*$/;
export const DIGEST = /^[0-9a-f]{8}$/;
/** 정지 장면으로 받는 그림. */
export const FRAME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
/** 완성 파일(render)로 받는 형식. */
export const RENDER_TYPES = ['video/mp4'];
/** 완성 파일의 소리 형식. none 은 소리 트랙이 없는 것이다. */
export const RENDER_AUDIO = ['aac', 'opus', 'none'] as const;

// --- 숫자와 글 ---

export const fmt = (v: number) => String(vcR3(v));
export const sec = (t: number) => `${fmt(t)}s`;
export const q = (t: string) => JSON.stringify(t);
export const many = (n: number, word: string, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;
/** 완성 영상의 시각을 초, 시간 표기, 장면 번호로. 예: 62.5s (00:01:02.15, frame 1875). */
export const tc = (t: number, fps: number) => `${sec(t)} (${vcTimecode(t, fps)}, frame ${Math.max(0, vcFrameOf(t, fps))})`;
/** 원본의 시각. 원본 fps 를 알면 원본의 장면 번호를 붙인다. */
export const srcTc = (t: number, fps: number | null) => (fps ? `${sec(t)} (${vcTimecode(t, fps)}, source frame ${Math.max(0, vcFrameOf(t, fps))})` : sec(t));
export const span = (a: number, b: number, fps: number) => `${sec(a)} to ${sec(b)} (${vcTimecode(a, fps)} to ${vcTimecode(b, fps)})`;

// --- 입력 ---

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const got = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 200) ?? String(v));

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
export function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Reject('INVALID_INPUT', `Fields ${what} does not know: ${extra.join(', ')}. Fields it takes: ${allowed.join(', ')}`);
}

export function numInput(v: unknown, what: string, min: number, max: number, opts: { above?: boolean; integer?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Reject('INVALID_INPUT', `${what} is a number (write it without quotes). Got: ${got(v)}`);
  if (opts.integer && !Number.isInteger(v)) throw new Reject('INVALID_INPUT', `${what} is a whole number. Got: ${v}`);
  if (v < min || v > max || (opts.above && v <= min)) throw new Reject('INVALID_INPUT', `${what} is ${opts.above ? `more than ${min} and up to` : `from ${min} to`} ${max}. Got: ${v}`);
  return v;
}

/** 시각(초, 1ms 로 반올림). */
export const timeInput = (v: unknown, what: string, max = MAX_TIME) => vcR3(numInput(v, `${what} (seconds)`, 0, max));
export const boolInput = (v: unknown, what: string) => {
  if (typeof v !== 'boolean') throw new Reject('INVALID_INPUT', `${what} is true or false. Got: ${got(v)}`);
  return v;
};

function textOf(v: unknown, what: string, ctx: CallContext, max: number, lines: boolean): string {
  if (typeof v !== 'string') throw new Reject('INVALID_INPUT', `${what} must be text. Got: ${got(v)}`);
  const t = lines ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
  if (t.length > max) throw new Reject('INVALID_INPUT', `${what} is longer than ${max} characters (${t.length})`);
  if ((lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(t)) throw new Reject('INVALID_INPUT', `${what} is ${lines ? 'text without control characters (line breaks are fine)' : 'one line of text without line breaks or control characters'}`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다
  if (ctx.tempNames.includes(t)) throw new Reject('INVALID_INPUT', `${q(t)} is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}
/** 이름. need 가 참이면 빈 이름을 받지 않는다. */
export function nameInput(v: unknown, what: string, ctx: CallContext, need: boolean): string {
  if (v === undefined || v === null) {
    if (need) throw new Reject('INVALID_INPUT', `${what} is required: one line of text, 1 to ${MAX_NAME} characters`);
    return '';
  }
  const t = textOf(v, what, ctx, MAX_NAME, false);
  if (need && t === '') throw new Reject('INVALID_INPUT', `${what} is required: one line of text, 1 to ${MAX_NAME} characters`);
  return t;
}
export const noteInput = (v: unknown, what: string, ctx: CallContext) => (v === undefined || v === null ? '' : textOf(v, what, ctx, MAX_NOTE, true));
export function bodyInput(v: unknown, what: string, ctx: CallContext): string {
  const t = textOf(v, what, ctx, MAX_TEXT, true);
  if (t === '') throw new Reject('INVALID_INPUT', `${what} is required: the words to show, 1 to ${MAX_TEXT} characters (line breaks are fine)`);
  return t;
}

const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export function colorInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !COLOR.test(v)) throw new Reject('INVALID_INPUT', `${what} is a color like "#ffffff", "#fff" or "#00000080" (with alpha). Got: ${got(v)}`);
  return v.toLowerCase();
}

const FONT = /^[A-Za-z0-9 ,'"-]{1,80}$/;
export function fontInput(v: unknown): string {
  if (typeof v !== 'string' || !FONT.test(v.trim())) throw new Reject('INVALID_INPUT', `font is a font family such as "sans-serif", "serif", "monospace" or "Arial, sans-serif" (letters, digits, spaces, commas, quotes and -). Got: ${got(v)}`);
  return v.trim();
}

export function easeInput(v: unknown): Ease {
  if (!(VC_EASES as readonly unknown[]).includes(v)) throw new Reject('INVALID_INPUT', `ease is one of ${VC_EASES.join(', ')}. Got: ${got(v)}`);
  return v as Ease;
}
export function fitInput(v: unknown): Fit {
  if (!(VC_FITS as readonly unknown[]).includes(v)) throw new Reject('INVALID_INPUT', `fit is one of ${VC_FITS.join(', ')} (contain shows the whole picture, cover fills the frame, none keeps the source pixels). Got: ${got(v)}`);
  return v as Fit;
}
export function effectKindInput(v: unknown): EffectKind {
  if (!(VC_EFFECTS as readonly unknown[]).includes(v)) throw new Reject('INVALID_INPUT', `kind is one of ${VC_EFFECTS.join(', ')}. Got: ${got(v)}`);
  return v as EffectKind;
}
export function transitionKindInput(v: unknown): TransitionKind {
  if (!(VC_TRANSITIONS as readonly unknown[]).includes(v)) throw new Reject('INVALID_INPUT', `kind is one of ${VC_TRANSITIONS.join(', ')}. Got: ${got(v)}`);
  return v as TransitionKind;
}

/** 효과의 세기. 종류마다 받는 범위와 뜻이 다르다. */
export const EFFECT_RANGE: Record<EffectKind, { min: number; max: number; base: number; words: string }> = {
  brightness: { min: -1, max: 1, base: 0.2, words: '-1 (black) to 1 (twice as bright); 0 changes nothing' },
  contrast: { min: -1, max: 1, base: 0.2, words: '-1 (flat gray) to 1 (twice the contrast); 0 changes nothing' },
  saturation: { min: -1, max: 1, base: 0.3, words: '-1 (no color) to 1 (twice the color); 0 changes nothing' },
  blur: { min: 0, max: 200, base: 8, words: 'blur radius in output pixels, 0 to 200' },
  mosaic: { min: 2, max: 200, base: 16, words: 'block size in output pixels, 2 to 200' },
  grayscale: { min: 0, max: 1, base: 1, words: '0 (color) to 1 (gray)' },
};
export function amountInput(kind: EffectKind, v: unknown): number {
  const r = EFFECT_RANGE[kind];
  return vcR4(numInput(v, `amount of ${kind} (${r.words})`, r.min, r.max));
}

/** 효과의 영역: null 이면 클립 전체, 아니면 완성 화면의 픽셀. */
export function regionInput(v: unknown, what = 'region'): Region | null {
  if (v === null) return null;
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `${what} is null (the whole clip) or { shape: "rect" or "ellipse", x, y, w, h } in output pixels (x, y is the top left). Got: ${got(v)}`);
  onlyKeys(v, ['shape', 'x', 'y', 'w', 'h'], what);
  const shape = v.shape === undefined ? 'rect' : v.shape;
  if (!(VC_SHAPES as readonly unknown[]).includes(shape)) throw new Reject('INVALID_INPUT', `${what}.shape is rect or ellipse. Got: ${got(shape)}`);
  return {
    shape: shape as Region['shape'],
    x: vcR3(numInput(v.x, `${what}.x`, -20000, 20000)),
    y: vcR3(numInput(v.y, `${what}.y`, -20000, 20000)),
    w: vcR3(numInput(v.w, `${what}.w`, 0, 20000, { above: true })),
    h: vcR3(numInput(v.h, `${what}.h`, 0, 20000, { above: true })),
  };
}

/** 잘라 내기: 원본 픽셀로 네 변에서 잘라 낼 만큼. 빠진 변은 base 의 값(없으면 0)이다. */
export function cropInput(v: unknown, base: Crop | null, what = 'crop'): Crop {
  if (!isObject(v)) throw new Reject('INVALID_INPUT', `${what} is { left, top, right, bottom }: source pixels cut from each side (0 or more). Got: ${got(v)}`);
  onlyKeys(v, ['left', 'top', 'right', 'bottom'], what);
  const side = (k: 'left' | 'top' | 'right' | 'bottom') => (v[k] === undefined ? (base ? base[k] : 0) : vcR3(numInput(v[k], `${what}.${k}`, 0, 20000)));
  return { left: side('left'), top: side('top'), right: side('right'), bottom: side('bottom') };
}

/** 키프레임의 값. 속성마다 모양이 다르다. */
export function keyValueInput(prop: string, v: unknown): unknown {
  switch (prop) {
    case 'x':
    case 'y':
      return vcR3(numInput(v, `${prop} (output pixels, the center of the clip)`, -20000, 20000));
    case 'scale':
      return vcR4(numInput(v, 'scale (1 is the fitted size)', 0.01, 20));
    case 'rotate':
      return vcR3(numInput(v, 'rotate (degrees, clockwise)', -3600, 3600));
    case 'opacity':
      return vcR4(numInput(v, 'opacity', 0, 1));
    case 'volume':
      return vcR4(numInput(v, 'volume (1 is as recorded)', 0, 4));
    case 'crop':
      return cropInput(v, null);
    case 'region':
      return regionInput(v);
    default:
      throw new Reject('INVALID_INPUT', `Unknown property ${prop}`);
  }
}

/** 글자 모양. base 가 있으면 준 칸만 바꾼다. */
export const STYLE_FIELDS = ['font', 'size', 'weight', 'italic', 'color', 'stroke', 'shadow', 'box', 'align', 'width'] as const;
export function styleInput(input: Record<string, unknown>, base: TextStyle): TextStyle {
  const s: TextStyle = { ...base };
  if (input.font !== undefined) s.font = fontInput(input.font);
  if (input.size !== undefined) s.size = vcR3(numInput(input.size, 'size (pixels)', 4, 600));
  if (input.weight !== undefined) {
    const w = numInput(input.weight, 'weight', 100, 900, { integer: true });
    if (w % 100 !== 0) throw new Reject('INVALID_INPUT', `weight is 100, 200, ... 900 (400 normal, 700 bold). Got: ${w}`);
    s.weight = w;
  }
  if (input.italic !== undefined) s.italic = boolInput(input.italic, 'italic');
  if (input.color !== undefined) s.color = colorInput(input.color, 'color');
  if (input.stroke !== undefined) {
    if (input.stroke === null) s.stroke = null;
    else {
      if (!isObject(input.stroke)) throw new Reject('INVALID_INPUT', `stroke is null or { color, width } (outline around the letters, width in pixels 0 to 50). Got: ${got(input.stroke)}`);
      onlyKeys(input.stroke, ['color', 'width'], 'stroke');
      s.stroke = { color: input.stroke.color === undefined ? (base.stroke?.color ?? '#000000') : colorInput(input.stroke.color, 'stroke.color'), width: input.stroke.width === undefined ? (base.stroke?.width ?? 3) : vcR3(numInput(input.stroke.width, 'stroke.width', 0, 50)) };
    }
  }
  if (input.shadow !== undefined) {
    if (input.shadow === null) s.shadow = null;
    else {
      if (!isObject(input.shadow)) throw new Reject('INVALID_INPUT', `shadow is null or { color, blur, x, y } (pixels). Got: ${got(input.shadow)}`);
      onlyKeys(input.shadow, ['color', 'blur', 'x', 'y'], 'shadow');
      const b = base.shadow ?? { color: '#000000', blur: 4, x: 0, y: 2 };
      s.shadow = {
        color: input.shadow.color === undefined ? b.color : colorInput(input.shadow.color, 'shadow.color'),
        blur: input.shadow.blur === undefined ? b.blur : vcR3(numInput(input.shadow.blur, 'shadow.blur', 0, 100)),
        x: input.shadow.x === undefined ? b.x : vcR3(numInput(input.shadow.x, 'shadow.x', -200, 200)),
        y: input.shadow.y === undefined ? b.y : vcR3(numInput(input.shadow.y, 'shadow.y', -200, 200)),
      };
    }
  }
  if (input.box !== undefined) {
    if (input.box === null) s.box = null;
    else {
      if (!isObject(input.box)) throw new Reject('INVALID_INPUT', `box is null or { color, padding }: a band behind each line (padding in pixels). Got: ${got(input.box)}`);
      onlyKeys(input.box, ['color', 'padding'], 'box');
      s.box = { color: input.box.color === undefined ? (base.box?.color ?? '#00000099') : colorInput(input.box.color, 'box.color'), padding: input.box.padding === undefined ? (base.box?.padding ?? 8) : vcR3(numInput(input.box.padding, 'box.padding', 0, 200)) };
    }
  }
  if (input.align !== undefined) {
    if (input.align !== 'left' && input.align !== 'center' && input.align !== 'right') throw new Reject('INVALID_INPUT', `align is left, center or right. Got: ${got(input.align)}`);
    s.align = input.align;
  }
  if (input.width !== undefined) s.width = input.width === null ? null : vcR3(numInput(input.width, 'width (pixels where lines wrap)', 16, 7680));
  return s;
}

export const DEFAULT_STYLE: TextStyle = { value: '', font: 'sans-serif', size: 48, weight: 600, italic: false, color: '#ffffff', stroke: null, shadow: { color: '#000000', blur: 4, x: 0, y: 2 }, box: null, align: 'center', width: null };
export const CAPTION_STYLE: TextStyle = { ...DEFAULT_STYLE, size: 40, weight: 600, stroke: { color: '#000000', width: 3 }, shadow: null };
