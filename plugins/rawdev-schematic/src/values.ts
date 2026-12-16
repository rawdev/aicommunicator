// 조작에서 온 값을 읽는다. 틀리면 무엇이 왔고 무엇을 하면 되는지 적어 거절한다. 거절하면 아무것도 바뀌지 않는다.
import type { ErrorCode } from '@aic/protocol';

export class Reject extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}
export const bad = (text: string) => new Reject('INVALID_INPUT', text);
export const missing = (text: string) => new Reject('TARGET_NOT_FOUND', text);

/**
 * 한도(draft_plugin_schematic.md 3.3절). 부품 300, 넷 500, 칩 하나의 핀 200 이다.
 * 300 부품의 그림도 격리 실행기에서 0.5초쯤에 그린다(layout.test.ts). 글의 길이는 부품 번호 16, 값과 이름 40, 풋프린트 80, 메모 200 자다.
 */
export const LIMIT = { parts: 300, nets: 500, pins: 200, netPins: 1000, outputs: 30, ref: 16, name: 40, footprint: 80, note: 200, at: 2000 };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 온 값을 답에 적는 짧은 글 */
export function got(v: unknown): string {
  let t: string;
  try { t = JSON.stringify(v) ?? String(v); } catch { t = String(v); }
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
}
export const some = (l: string[], n = 12) => (l.length > n ? `${l.slice(0, n).join(', ')} and ${l.length - n} more` : l.join(', '));
export const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export function objectInput(v: unknown, what: string): Record<string, unknown> {
  if (!isObject(v)) throw bad(`${what} must be an object. Got: ${got(v)}`);
  return v;
}
/** 모르는 칸은 거절한다. 말없이 버리면 AI 는 된 줄 안다. */
export function onlyKeys(v: Record<string, unknown>, keys: readonly string[], what: string): void {
  const odd = Object.keys(v).filter((k) => !keys.includes(k));
  if (odd.length) throw bad(`${what} does not have ${some(odd)}. Fields: ${keys.join(', ')}`);
}
export function listInput(v: unknown, what: string, most: number): unknown[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw bad(`${what} must be a list. Got: ${got(v)}`);
  if (v.length > most) throw new Reject('RESOURCE_LIMIT', `${what} takes at most ${most} at once (got ${v.length})`);
  return v;
}
export function boolInput(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw bad(`${what} is true or false. Got: ${got(v)}`);
  return v;
}
export function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw bad(`${what} is one of ${list.join(', ')}. Got: ${got(v)}`);
  return v as T;
}
/** 한 줄의 글. 보이지 않는 제어 글자와 짝 없는 서로게이트를 받지 않는다. 쓴 그대로 저장하고, 보일 때 글자로만 넣는다. */
export const ONE_LINE = /[\u0000-\u001f\u007f\u2028\u2029]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
export function textInput(v: unknown, what: string, most: number): string {
  if (typeof v !== 'string' || !v.trim()) throw bad(`${what} must be text. Got: ${got(v)}`);
  const t = v.trim();
  if (t.length > most) throw bad(`${what} is at most ${most} characters (got ${t.length})`);
  if (ONE_LINE.test(t)) throw bad(`${what} must be one line of plain text`);
  return t;
}
/** 부품 번호(R1, U2, J10 처럼). 글자로 시작하고 글자, 숫자, _ 만 쓴다. 점은 핀을 가르는 글자라 받지 않는다. */
export const REF = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;
export function refInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !REF.test(v.trim())) throw bad(`${what} is a reference such as R1, C2 or U1: a letter, then letters, digits or _ (at most ${LIMIT.ref}). Got: ${got(v)}`);
  return v.trim();
}
/** 핀 번호. KiCad 처럼 글자와 숫자로 6 자까지(1, 14, A3). */
export const PIN_NUMBER = /^[A-Za-z0-9]{1,6}$/;
/** 넷 이름. 한 줄의 글이고 쉼표와 따옴표는 받지 않는다(BOM 과 SPICE 의 글에 들어간다). */
export function netNameInput(v: unknown, what: string): string {
  const t = textInput(v, what, LIMIT.name);
  if (/[,"'\s]/.test(t)) throw bad(`${what} has no spaces, commas or quotes, such as VOUT or 3V3_EN. Got: ${got(v)}`);
  return t;
}
/** 전원의 전압. "5V", "3.3V", "-12V", "0V"(접지). */
export const POWER = /^[+-]?\d{1,4}(\.\d{1,3})?V$/;
export function powerInput(v: unknown, what: string): string {
  const t = typeof v === 'string' ? v.trim().replace(/^\+/, '').replace(/v$/, 'V') : '';
  if (!POWER.test(t)) throw bad(`${what} is a voltage such as "5V", "3.3V", "-12V", or "0V" for ground. Got: ${got(v)}`);
  return t === '-0V' ? '0V' : t;
}
export function pointInput(v: unknown, what: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw bad(`${what} is a point [x, y] in grid steps of 1.27 mm, such as [20, 10]. Got: ${got(v)}`);
  const [x, y] = v.map((n) => Math.round(n as number));
  if (Math.abs(x) > LIMIT.at || Math.abs(y) > LIMIT.at) throw bad(`${what} is from -${LIMIT.at} to ${LIMIT.at}. Got: ${got(v)}`);
  return [x, y];
}
export const TURNS = [0, 90, 180, 270] as const;
export type Turn = (typeof TURNS)[number];
export function turnInput(v: unknown, what: string): Turn {
  if (typeof v !== 'number' || !(TURNS as readonly number[]).includes(((v % 360) + 360) % 360)) throw bad(`${what} is 0, 90, 180 or 270 degrees clockwise. Got: ${got(v)}`);
  return (((v % 360) + 360) % 360) as Turn;
}
