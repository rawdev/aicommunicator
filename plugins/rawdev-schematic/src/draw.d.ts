// draw.js 의 타입. 그리기는 draw.js 에 있다.
import type { Layout, LayoutInput } from './layout.js';

export const SCH_STYLE: string;
export function schEsc(s: unknown): string;
export function schPx(v: number): number;
export function schSvg(circuit: LayoutInput, L: Layout, opts?: { hits?: boolean; title?: string; style?: string; extra?: string }): string;
export function schMarks(L: Layout, ids: string[]): string;
