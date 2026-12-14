// score.js 의 타입. 계산은 score.js 에 있다.
export interface Part { voice: string; text: string; lyrics?: string }
export interface Bar { id: string; parts: Part[]; start: boolean; end: string; ending: string | null; key: string | null; meter: string | null; tempo: string | null; newLine: boolean }
export interface Voice { id: string; name: string; clef: string; program: number; options: string }
export interface ScoreHead { title: string; composer: string; key: string; meter: string; unit: string; tempo: string; perLine: number; layout: string[]; header: string }
export interface Doc { score: ScoreHead; voices: Voice[]; bars: Bar[] }
export interface Cell { bar: string; voice: string; start: number; end: number; rest: boolean }
export interface Composed { abc: string; map: Cell[]; rows: string[][]; voices: string[] }
export interface ComposeOptions { from?: number; to?: number; voices?: string[]; plain?: boolean; tempo?: string }
/** abcjs 가 읽은 악보. 쓰는 칸만 적는다. */
export interface Tune { lines: any[]; warnings?: string[]; setUpAudio(o: object): any }
export interface Abcjs { parseOnly(abc: string): Tune[]; renderAbc(where: unknown, abc: string, options: object): Tune[]; getMidiFile(abc: unknown, options: object): unknown }
export interface SplitBar { text: string; start: boolean; end: string | null; ending: string | null; key?: string; meter?: string; tempo?: string }
export interface NoteAt { el: any; line: number; staff: number; layer: number; cell: Cell; from: number; to: number; text: string; length: number }
export interface Box { bar: string; voice: string; line: number; staff: number; layer: number; x0: number; x1: number; y0: number; y1: number }
export interface SoundNote { t: number; d: number; pitch: number; velocity: number; bar: string | null; voice: string | null; from: number }

export const ENDS: string[];
export function barLength(meter: string): number;
export function restText(meter: string, unit: string): string;
export function stateAt(doc: Doc): Array<{ key: string; meter: string; tempo: string }>;
export function compose(doc: Doc, opt?: ComposeOptions): Composed;
export function splitBars(text: string): SplitBar[];
export function splitLyrics(text: string): string[];
export function readAbc(A: Abcjs, abc: string): Doc & { left: string[] };
export function cellAt(abc: string, map: Cell[], start: number): { cell: Cell; from: number } | null;
export function notesOf(tune: Tune, composed: Composed): NoteAt[];
export function measure(notes: NoteAt[]): Map<string, { length: number; sung: number }>;
export function warningsOf(tune: Tune, composed: Composed): Array<{ cell: Cell | null; what: string; at: string }>;
export function cellBoxes(tune: Tune, composed: Composed): Box[];
export function soundOf(tune: Tune, composed: Composed): { notes: SoundNote[]; length: number };
