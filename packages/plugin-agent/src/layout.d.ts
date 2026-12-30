// layout.js 의 타입. 계산은 layout.js 에 있다.
export interface AgDesk { id: string; rank: number; h: number; backs: number }
export interface AgLink { from: string; to: string; kind: 'needs' | 'back' | 'result'; steps: number[] }
export interface AgGraph { desks: AgDesk[]; links: AgLink[] }
export interface AgPoint { x: number; y: number }
export interface AgBox { x: number; y: number; w: number; h: number }
export interface AgLine extends AgLink { points: AgPoint[]; label: AgPoint & { anchor?: 'start' } }
export interface AgLayout { narrow: boolean; width: number; height: number; desks: Record<string, AgBox>; lines: AgLine[] }
export const AG_DESK: { w: number; head: number; line: number; foot: number; gapX: number; lane: number; slot: number };
export function agDeskHeight(steps: number): number;
export function agGraph(roles: Array<{ id: string; part: string }>, steps: Array<{ key: string; role: string; number: number; needs: string[]; back?: { to: string; times: number } }>): AgGraph;
export function agLayout(graph: AgGraph, opts?: { narrow?: boolean }): AgLayout;
