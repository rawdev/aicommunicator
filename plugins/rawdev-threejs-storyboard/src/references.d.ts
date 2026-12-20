import type { ReferenceImage, Shot } from './draw.js';

export function timedReferences(shot: Shot | null | undefined): ReferenceImage[];
export function referenceAt(shot: Shot | null | undefined, time: number): ReferenceImage | null;
export function splitReferences(shot: Shot | Omit<Shot, 'id'>, time: number, round: (time: number) => number): [ReferenceImage[], ReferenceImage[]];
