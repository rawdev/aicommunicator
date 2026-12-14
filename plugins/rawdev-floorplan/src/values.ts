// 조작에서 온 값을 읽는다. 틀리면 무엇이 왔고 무엇이 되는지 적어 거절한다. 거절하면 아무것도 바뀌지 않는다.
import type { ErrorCode } from '@aic/protocol';
import type { Pt } from './geometry.ts';

export class Reject extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}
export const bad = (text: string) => new Reject('INVALID_INPUT', text);
export const missing = (text: string) => new Reject('TARGET_NOT_FOUND', text);

/** 한도. 시간과 글의 길이를 이 안에서 쟀다(logic.test.ts, README). 좌표는 100m 안이다. */
export const LIMIT = { floors: 10, rooms: 60, walls: 400, openings: 300, items: 300, points: 24, outputs: 30, name: 60, far: 10_000, big: 3000 };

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
export function numberInput(v: unknown, what: string, from: number, to: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${what} must be a number in cm. Got: ${got(v)}`);
  if (v < from || v > to) throw bad(`${what} must be from ${from} to ${to}. Got: ${v}`);
  return Math.round(v * 10) / 10;
}
export function boolInput(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw bad(`${what} is true or false. Got: ${got(v)}`);
  return v;
}
export function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw bad(`${what} is one of ${list.join(', ')}. Got: ${got(v)}`);
  return v as T;
}
/** 이름. 한 줄의 글이고 보이지 않는 제어 글자를 받지 않는다. 쓴 그대로 저장하고, 보일 때 글자로만 넣는다. */
export function nameInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw bad(`${what} must be text. Got: ${got(v)}`);
  const t = v.trim();
  if (t.length > LIMIT.name) throw bad(`${what} is at most ${LIMIT.name} characters (got ${t.length})`);
  if (/[\u0000-\u001f\u007f\u2028\u2029]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(t)) throw bad(`${what} must be one line of plain text`);
  return t;
}
export function colorInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw bad(`${what} is a color like "#e9ede4". Got: ${got(v)}`);
  return v.toLowerCase();
}
export function pointInput(v: unknown, what: string): Pt {
  if (!Array.isArray(v) || v.length !== 2) throw bad(`${what} is a point [x, y] in cm. Got: ${got(v)}`);
  return [numberInput(v[0], `${what} x`, -LIMIT.far, LIMIT.far), numberInput(v[1], `${what} y`, -LIMIT.far, LIMIT.far)];
}
