// 논리에서 쓰는 abcjs. 부르는 시간이 약 0.1초라 필요한 조작과 그림에서만 불러온다(QuickJS 는 부를 때마다 새로 시작한다).
import { installDom } from './dom.js';
import type { Abcjs, Composed, Tune } from './score.js';

// 묶음에서는 esbuild 가 이 require 를 src/abcjs.js 로 바꾼다. 시험처럼 Node 에서 바로 돌릴 때는 없다
declare const require: (name: string) => unknown;
/** 시험이 Node 에서 abcjs 를 넣어 준다. */
export const useAbcjs = (load: () => unknown) => { installDom(globalThis); lib = load() as Abcjs; };
let lib: Abcjs | null = null;
export function abcjs(): Abcjs {
  if (!lib) { installDom(globalThis); lib = require('./abcjs.js') as Abcjs; }
  return lib;
}
export const parse = (c: Composed): Tune => abcjs().parseOnly(c.abc)[0];

interface Svg { attrs: Record<string, string>; ser(): string; querySelector(q: string): Svg; appendChild(n: unknown): void; insertBefore(n: unknown, at: unknown): void; firstChild: unknown; textContent: string; setAttribute(k: string, v: string | number): void }
const doc = () => (globalThis as unknown as { document: { createElement(n: string): Svg; createElementNS(ns: string, n: string): Svg; body: Svg } }).document;

/** 그림을 그려 SVG 요소와 읽은 악보를 준다. */
export function drawAbc(c: Composed, staffwidth: number): { tune: Tune; svg: Svg } {
  const A = abcjs();
  const div = doc().createElement('div');
  doc().body.appendChild(div);
  const tune = A.renderAbc(div, c.abc, { staffwidth })[0];
  return { tune, svg: div.querySelector('svg') };
}
export function node(name: string, attrs: Record<string, string | number>, text?: string): Svg {
  const n = doc().createElementNS('', name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}
