// 악보의 값: 입력을 읽고 거절하는 것, 한도, 글로 적는 것(docs/ko/history/draft_plugin_score.md 3절, 4절).
// 거절 글은 AI 가 고쳐 다시 보낼 수 있게 무엇이 틀렸고 어떤 값을 받는지 적는다.
import type { CallContext } from '@aic/plugin-sdk';
import { barLength } from './score.js';
import { signature } from './transpose.ts';

export class Reject extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'TARGET_NOT_FOUND' | 'INVALID_STATE' | 'UNSUPPORTED_CAPABILITY' | 'RESOURCE_LIMIT',
    message: string,
  ) {
    super(message);
  }
}
export const bad = (message: string) => new Reject('INVALID_INPUT', message);

// 뒤의 셋은 마디 수 곱하기 성부 수다. 격리 실행기가 부름 하나를 시간 한도(10초, 이 값을 정할 때는 2초)에서 끊으므로 가사가 있는 곡을 한 번에 읽는 양(sung), 요약에서 살피는 양(checked), 그림 하나의 양(drawn)을 정한다
export const LIMIT = { bars: 600, voices: 12, cell: 2000, lyrics: 2000, total: 200_000, load: 100_000, text: 200, header: 2000, outputs: 100, sung: 800, checked: 300, drawn: 240 };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const q = (s: string) => JSON.stringify(s);
export const got = (v: unknown) => { const t = v === undefined ? 'nothing' : JSON.stringify(v) ?? String(v); return t.length > 120 ? `${t.slice(0, 120)}...` : t; };
export const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
export const some = (l: string[], max = 20) => (l.length > max ? `${l.slice(0, max).join(', ')} and ${l.length - max} more` : l.join(', '));

export function onlyKeys(v: Record<string, unknown>, keys: string[], what: string) {
  const other = Object.keys(v).filter((k) => !keys.includes(k));
  if (other.length) throw bad(`${what} does not take ${other.join(', ')}. It takes: ${keys.join(', ')}`);
}
/** 한 줄 글. 이 요청의 임시 이름과 같은 글은 코어가 id 로 바꾸므로 받지 않는다. */
export function lineInput(v: unknown, what: string, ctx: CallContext | null, max = LIMIT.text): string {
  if (typeof v !== 'string') throw bad(`${what} is text. Got: ${got(v)}`);
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (t.length > max) throw bad(`${what} is at most ${max} characters (got ${t.length})`);
  if (ctx?.tempNames.includes(t)) throw bad(`${what} cannot be the same as a temporary name of this request`);
  return t;
}
export function keyInput(v: unknown, what: string): string {
  const t = lineInput(v, what, null, 60);
  if (!signature(t)) throw bad(`${what} is a key such as C, G, Bb, F#m, D dorian, or none. Got: ${got(v)}`);
  return t;
}
export function meterInput(v: unknown, what: string): string {
  const t = lineInput(v, what, null, 20);
  const n = barLength(t);
  if (t !== 'none' && !(n > 0 && n <= 8)) throw bad(`${what} is a meter such as 4/4, 3/4, 6/8, (2+3)/8, C, C| or none. Got: ${got(v)}`);
  return t;
}
export function unitInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !/^1(\/(1|2|4|8|16|32|64))?$/.test(v)) throw bad(`${what} is the length of a note without a number: 1/4, 1/8, 1/16. Got: ${got(v)}`);
  return v === '1' ? '1/1' : v;
}
export function tempoInput(v: unknown, what: string): string {
  if (typeof v === 'number' && v >= 10 && v <= 400) return `1/4=${Math.round(v * 100) / 100}`;
  if (typeof v !== 'string' || !/^("[^"\n\]]{0,40}"\s*)?(\d{1,2}\/\d{1,2}\s*)*=\s*\d{2,3}(\.\d+)?(\s*"[^"\n\]]{0,40}")?$/.test(v.trim())) throw bad(`${what} is a number of quarter notes in a minute (120) or ABC such as "1/4=120" or "3/8=90". Got: ${got(v)}`);
  const bpm = Number(/=\s*(\d+)/.exec(v)![1]);
  if (bpm < 10 || bpm > 400) throw bad(`${what} is 10 to 400 beats in a minute. Got: ${got(v)}`);
  return v.trim().replace(/\s*=\s*/, '=');
}
export function clefInput(v: unknown, what: string): string {
  if (typeof v !== 'string' || !/^(treble|bass|alto|tenor|soprano|mezzosoprano|baritone|perc|none|[GCF][1-5]?)([+-]8)?$/.test(v)) throw bad(`${what} is treble, bass, alto, tenor or perc, with -8 or +8 behind it if needed (treble-8). Got: ${got(v)}`);
  return v;
}
export function intInput(v: unknown, what: string, a: number, b: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < a || v > b) throw bad(`${what} is a whole number from ${a} to ${b}. Got: ${got(v)}`);
  return v;
}
export const boolInput = (v: unknown, what: string): boolean => { if (typeof v !== 'boolean') throw bad(`${what} is true or false. Got: ${got(v)}`); return v; };

/** 마디 하나의 글에 두지 않는 것. 문제가 없으면 빈 글이다. */
export function cellProblem(t: unknown): string {
  if (typeof t !== 'string') return 'is not text';
  if (t.length > LIMIT.cell) return `is longer than ${LIMIT.cell} characters`;
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'has a line break or a control character';
  if (/\[[VXTLw]:/.test(t) || /%/.test(t.replace(/"[^"]*"/g, ''))) return 'has a field such as [V:] or [L:] or a comment, which belong to the piece';
  return '';
}
export function headerInput(v: unknown, ctx: CallContext): string {
  if (typeof v !== 'string') throw bad(`header is extra ABC header lines as one text. Got: ${got(v)}`);
  const lines = v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const own = lines.filter((l) => /^([XTCMLQKVw]:|%%(score|staves|begin|end|abc|text|center|newpage))/.test(l) || !/^([A-Za-z]:|%%)/.test(l) || ctx.tempNames.includes(l));
  if (own.length) throw bad(`header takes ABC header lines such as "R:waltz", "S:source" or "%%stretchlast 1". Title, composer, key, meter, unit, tempo, voices and layout have their own fields. Not taken: ${some(own.map((l) => q(l.slice(0, 60))), 5)}`);
  const t = lines.join('\n');
  if (t.length > LIMIT.header) throw bad(`header is at most ${LIMIT.header} characters`);
  return t;
}
