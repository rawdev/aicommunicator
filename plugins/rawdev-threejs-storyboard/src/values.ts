// 3D 스토리보드의 값: 입력을 읽고 거절하는 것, 한도, 숫자를 글로 적는 것(docs/ko/history/draft_plugin_3d.md 5절, 6절).
// 거절 글은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 어떤 값을 받는지 적는다.
import type { CallContext } from '@aic/plugin-sdk';
import { TD, type Attach, type Camera, type CameraKey, type Ease, type Vec3, type When, type Words } from './draw.js';
import { COLOR, oneLine } from './shape.js';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY' | 'RESOURCE_LIMIT',
    message: string,
  ) {
    super(message);
  }
}

// --- 한도 ---
// 논리는 부를 때마다 상태 전체를 읽는다(한 번에 2초, 64MB). 이 한도에서 읽기와 그림이 그 안에 든다(logic.test.ts 의 무거운 장면).

export const LIMIT = {
  character: 50, pose: 200, clip: 100, track: 2000, prop: 500, model: 50, shot: 200, output: 100,
  /** 트랙 하나의 키. */
  keys: 2000,
  /** 모든 트랙의 키. */
  allKeys: 60000,
  cameraKeys: 20,
  play: 60,
  /** 모든 모양의 mesh 글자 수. 읽을 때마다 상태에 함께 실리고, 작업을 들일 때는 한 번에 모두 풀어 검사한다. 괴수 하나가 6만 글자쯤이다. */
  meshes: 1000000,
  name: 80,
  action: 1000,
  time: 3600,
  far: 10000,
} as const;

export const FILE_ID = /^file-[1-9][0-9]*$/;

// --- 숫자와 글 ---

export const fmt = (v: number, n = 2) => String(TD.rnd(v, n));
export const pt = (p: readonly number[], n = 2) => p.map((v) => fmt(v, n)).join(',');
export const sec = (t: number) => `${fmt(t, 3)} s`;
export const q = (t: string) => JSON.stringify(t);
export const many = (n: number, word: string, plural = `${word}s`) => `${group(n)} ${n === 1 ? word : plural}`;
/** 1234567 을 1,234,567 로. QuickJS 의 toLocaleString 은 자리를 나누지 않는다. */
export function group(n: number): string {
  const t = String(Math.round(n));
  let out = '';
  for (let i = 0; i < t.length; i += 1) out += (i > 0 && (t.length - i) % 3 === 0 && t[i - 1] !== '-' ? ',' : '') + t[i];
  return out;
}
/** 목록을 앞의 몇 개만 적는다. */
export const some = (list: string[], max: number) => (list.length > max ? `${list.slice(0, max).join(', ')}, and ${list.length - max} more` : list.join(', '));
/** 관절의 돌림: 사람 몸의 말이 있으면 그것과 각도, 없으면 각도만. 0 이면 빈 글. */
export function turnText(key: string, a: readonly number[]): string {
  if (!a[0] && !a[1] && !a[2]) return '';
  const w = key ? TD.toWords(key, a) : null;
  const words = w ? (['bend', 'side', 'twist'] as const).filter((k) => w[k] !== 0).map((k) => `${k} ${fmt(w[k], 1)}`).join(' ') : '';
  return `${words ? `${words} ` : ''}[${a.map((v) => fmt(v)).join(' ')}]`;
}
export const lensText = (fov: number) => `lens ${fmt(TD.lensOfFov(fov), 1)}mm (fov ${fmt(fov, 1)})`;
export const eyeText = (c: Camera | CameraKey) => `from ${pt(TD.eyeOf(c))} looking at ${pt(c.target)}, ${lensText(c.fov)}${c.roll ? `, roll ${fmt(c.roll, 1)}` : ''}`;

// --- 입력 ---

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const got = (v: unknown) => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 200) ?? String(v));
const bad = (message: string) => new Reject('INVALID_INPUT', message);

/** 모르는 칸이 있으면 받는 칸을 알리며 거절한다. AI 가 칸 이름을 잘못 쓴 것을 바로 고치게 하려는 것이다. */
export function onlyKeys(input: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length) throw bad(`Fields ${what} does not know: ${extra.join(', ')}. Fields it takes: ${allowed.join(', ')}`);
}
export function numInput(v: unknown, what: string, min: number, max: number, opts: { above?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${what} is a number (write it without quotes). Got: ${got(v)}`);
  if (v < min || v > max || (opts.above && v <= min)) throw bad(`${what} is ${opts.above ? `more than ${min} and up to` : `from ${min} to`} ${max}. Got: ${v}`);
  return v;
}
export const boolInput = (v: unknown, what: string) => { if (typeof v !== 'boolean') throw bad(`${what} is true or false. Got: ${got(v)}`); return v; };
export const timeInput = (v: unknown, what: string, max: number = LIMIT.time) => TD.rnd(numInput(v, `${what} (seconds)`, 0, max), 4);
const three = (v: unknown, what: string, words: string): number[] => { if (!Array.isArray(v) || v.length !== 3) throw bad(`${what} is ${words}. Got: ${got(v)}`); return v as number[]; };
export const pointInput = (v: unknown, what: string): Vec3 => { const p = three(v, what, 'a point [x, y, z] in meters'); return TD.rnd3(p.map((x, i) => numInput(x, `${'xyz'[i]} of ${what}`, -LIMIT.far, LIMIT.far)), 4); };
export const anglesInput = (v: unknown, what: string): Vec3 => { const p = three(v, what, 'three angles [x, y, z] in degrees'); return TD.angles(p.map((x, i) => numInput(x, `${'xyz'[i]} of ${what}`, -3600, 3600))); };
/** 관절의 돌림: 각도 [x, y, z] 나 돌리는 말 { bend, side, twist }. 저장은 각도 하나다. */
export function turnInput(key: string, v: unknown, what: string): Vec3 {
  if (!isObject(v) && !Array.isArray(v)) throw bad(`${what} is three angles [x, y, z] in degrees, or { bend, side, twist } for human joint names. Got: ${got(v)}`);
  if (!isObject(v)) return anglesInput(v, what);
  onlyKeys(v, ['bend', 'side', 'twist'], what);
  if (!Object.keys(v).length) throw bad(`${what} is { bend, side, twist } with at least one of them, in degrees`);
  const w: Partial<Words> = {};
  for (const k of ['bend', 'side', 'twist'] as const) if (v[k] !== undefined) w[k] = numInput(v[k], `${k} of ${what}`, -3600, 3600);
  const a = TD.fromWords(key, w);
  if (!a) throw bad(`Joint ${key} has no bend, side and twist. Those words work for human joint names such as leftLowerArm. Write its angles as [x, y, z]`);
  return a;
}
export function scaleInput(v: unknown, what: string): Vec3 {
  const p = typeof v === 'number' ? [v, v, v] : three(v, what, 'a number or [x, y, z]');
  return TD.rnd3(p.map((x, i) => { if (typeof x === 'number' && x !== 0 && Math.abs(x) < 0.0001) throw bad(`${'xyz'[i]} of ${what} is too small (${x})`); const n = numInput(x, `${'xyz'[i]} of ${what}`, -1000, 1000); if (n === 0) throw bad(`${'xyz'[i]} of ${what} cannot be 0`); return n; }), 4);
}
/** 길이(m). 0 보다 크다. */
export const sizeInput = (v: unknown, what: string) => { const n = TD.rnd(numInput(v, `${what} (meters)`, 0, LIMIT.far, { above: true }), 4); if (n <= 0) throw bad(`${what} is too small (${String(v)})`); return n; };

function textOf(v: unknown, what: string, ctx: CallContext, max: number, lines: boolean): string {
  if (typeof v !== 'string') throw bad(`${what} must be text. Got: ${got(v)}`);
  const t = lines ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
  if (t.length > max) throw bad(`${what} is longer than ${max} characters (${t.length})`);
  if (!(lines ? t.split('\n') : [t]).every(oneLine)) throw bad(`${what} is ${lines ? 'text without control characters (line breaks are fine)' : 'one line of text without line breaks or control characters'}`);
  // 코어는 내용에서 임시 이름과 똑같은 글을 진짜 id 로 바꾼다. 그런 보통 글은 잘못 바뀌므로 받지 않는다
  if (t.startsWith('$') && !/\s/.test(t)) throw bad(`${what} cannot look like a temporary name (${q(t)})`);
  if (ctx.tempNames.includes(t)) throw bad(`${q(t)} is the same as a temporary name in this request, so it cannot be used as text`);
  return t;
}
export function nameInput(v: unknown, what: string, ctx: CallContext): string {
  const t = textOf(v, what, ctx, LIMIT.name, false);
  if (!t) throw bad(`${what} is one line of text, 1 to ${LIMIT.name} characters`);
  return t;
}
export const actionInput = (v: unknown, ctx: CallContext) => (v === null ? '' : textOf(v, 'action', ctx, LIMIT.action, true));
export function colorInput(v: unknown, what: string): string {
  const t = typeof v === 'string' ? v.toLowerCase() : '';
  const full = /^#[0-9a-f]{3}$/.test(t) ? `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}` : t;
  if (!COLOR.test(full)) throw bad(`${what} is a color like "#8d969e". Got: ${got(v)}`);
  return full;
}
export const easeInput = (v: unknown): Ease => { if (!TD.EASES.includes(v as Ease)) throw bad(`ease is one of ${TD.EASES.join(', ')}. Got: ${got(v)}`); return v as Ease; };
export const attachText = (a: Attach) => `${a.character} ${a.joint}`;
export const whenText = (w: When) => (w === null ? 'the rest pose' : 'shot' in w ? `cut ${w.shot} at ${sec(w.t)}` : 'clip' in w ? `clip ${w.clip} at ${sec(w.t)}` : `pose ${w.pose}`);

const CAMERA_FIELDS = ['target', 'from', 'yaw', 'pitch', 'distance', 'fov', 'lens', 'roll'] as const;
export const CAMERA_KEY_FIELDS = ['t', ...CAMERA_FIELDS, 'ease'] as const;
/**
 * 카메라의 칸. 눈의 위치는 from 이나 yaw, pitch, distance 가운데 한 가지로 적고, 렌즈는 fov(세로, 도)나 lens(mm)로 적는다. 적지 않은 칸은 base 의 값이다.
 * from 이 있고 target 만 바뀌면 눈은 from 이고, target 만 있으면 방향과 거리를 지킨다.
 */
export function cameraInput(v: Record<string, unknown>, what: string, base: Camera): Camera {
  if (v.from !== undefined && (v.yaw !== undefined || v.pitch !== undefined || v.distance !== undefined)) throw bad(`${what}: give the place of the camera as from ([x, y, z]) or as yaw, pitch and distance, not both`);
  if (v.fov !== undefined && v.lens !== undefined) throw bad(`${what}: give fov (degrees, vertical) or lens (mm), not both`);
  const target = v.target === undefined ? base.target : pointInput(v.target, `target of ${what}`);
  let { yaw, pitch, distance } = base;
  if (v.from !== undefined) {
    const eye = pointInput(v.from, `from of ${what}`);
    const o = TD.orbitOf(eye, target);
    if (o.distance < 0.01) throw bad(`${what}: from and target are the same point`);
    ({ yaw, pitch, distance } = o);
  }
  if (v.yaw !== undefined) yaw = numInput(v.yaw, `yaw of ${what}`, -3600, 3600);
  if (v.pitch !== undefined) pitch = numInput(v.pitch, `pitch of ${what}`, -90, 90);
  if (v.distance !== undefined) distance = numInput(v.distance, `distance of ${what} (meters)`, 0.01, LIMIT.far);
  const fov = v.lens !== undefined ? TD.fovOfLens(numInput(v.lens, `lens of ${what} (mm)`, 5, 1200)) : v.fov !== undefined ? numInput(v.fov, `fov of ${what} (degrees, vertical)`, 1, 150) : base.fov;
  const roll = v.roll === undefined ? base.roll : numInput(v.roll, `roll of ${what}`, -180, 180);
  return { target, yaw: TD.rnd(TD.wrap(yaw), 2), pitch: TD.rnd(pitch, 2), distance: TD.rnd(distance, 4), fov: TD.rnd(fov, 2), roll: TD.rnd(roll, 2), projection: base.projection };
}
export const keyOfCamera = (c: Camera, t: number, ease: Ease): CameraKey => ({ t, target: c.target, yaw: c.yaw, pitch: c.pitch, distance: c.distance, fov: c.fov, roll: c.roll, ease });
