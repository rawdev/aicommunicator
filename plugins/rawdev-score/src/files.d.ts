import type { Abcjs, ComposeOptions, Doc } from './score.js';
export function midiOf(A: Abcjs, doc: Doc, opt?: ComposeOptions): Uint8Array;
export function musicXmlOf(doc: Doc, opt?: ComposeOptions): string;
