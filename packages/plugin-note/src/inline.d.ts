// inline.js 의 타입. 계산은 inline.js 에 있다.

export type NiToken =
  | { t: 'text'; s: number; e: number; v: string }
  | { t: 'br'; s: number; e: number }
  | { t: 'code'; s: number; e: number; v: string }
  | { t: 'math'; s: number; e: number; tex: string }
  | { t: 'strong' | 'em'; s: number; e: number; c: string; inner: NiToken[] }
  | { t: 'link'; s: number; e: number; inner: NiToken[]; href: string };

export const NI_PUNCT: string;
export function noteInline(text: string): NiToken[];
export function noteInlinePlain(tokens: NiToken[]): string;
export function noteInlineMath(tokens: NiToken[], out?: Array<{ s: number; e: number; tex: string }>): Array<{ s: number; e: number; tex: string }>;
export function noteInlineWiden(tokens: NiToken[], from: number, to: number): [number, number];
