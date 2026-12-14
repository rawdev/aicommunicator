// 논리와 화면이 함께 쓰는 거절과 숫자의 글. 화면에는 모양의 코드를 돌리는 shape.js 가 들어갈 수 없으므로, shape.js 를 부르는 values.ts 와 나눠 둔다.
import { TD } from './draw.js';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY' | 'RESOURCE_LIMIT',
    message: string,
  ) {
    super(message);
  }
}

export const fmt = (v: number, n = 2) => String(TD.rnd(v, n));
export const sec = (t: number) => `${fmt(t, 3)} s`;
export const many = (n: number, word: string, plural = `${word}s`) => `${group(n)} ${n === 1 ? word : plural}`;
/** 1234567 을 1,234,567 로. QuickJS 의 toLocaleString 은 자리를 나누지 않는다. */
export function group(n: number): string {
  const t = String(Math.round(n));
  let out = '';
  for (let i = 0; i < t.length; i += 1) out += (i > 0 && (t.length - i) % 3 === 0 && t[i - 1] !== '-' ? ',' : '') + t[i];
  return out;
}
