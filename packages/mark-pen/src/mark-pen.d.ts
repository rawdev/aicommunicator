// Types for mark-pen.js. The file itself is plain JavaScript so that plugin screens can carry its text as it is.

export type MpPoint = [number, number];

/** One mark as it goes to the AI (payload.marks). Positions are content positions (picture pixels, viewBox units). */
export interface Mark {
  /** Number on the screen, from 1. */
  n: number;
  /** #rrggbb */
  color: string;
  /** Plain English name of the color, such as "red". */
  colorName: string;
  /** Line width in content units. */
  width: number;
  /** pen: drawn freely. polyline: clicked point by point. */
  kind: 'pen' | 'polyline';
  /** The last point joins the first one. */
  closed: boolean;
  points: MpPoint[];
  /** [x, y, w, h] around the points. */
  bbox: [number, number, number, number];
  /** What describeAt said is under the mark. */
  over?: unknown;
}

export interface MarkPenStorage {
  get(): unknown | Promise<unknown>;
  set(value: unknown): unknown;
}

export interface MarkPenOptions {
  host: Element;
  toContent(clientX: number, clientY: number): MpPoint | null;
  toScreen(point: MpPoint): MpPoint;
  describeAt?(points: MpPoint[], mark: Omit<Mark, 'over'>): unknown;
  lang?: string;
  notify?(text: string, bad: boolean): void;
  ignore?(event: PointerEvent): boolean;
  storage?: MarkPenStorage;
  digits?: number;
  buttonClass?: string;
  document?: Document;
  window?: Window | null;
}

export interface MarkPenPrefs {
  color: string;
  width: number;
  mode: 'pen' | 'polyline';
}

export interface MarkPen {
  button(): HTMLElement;
  /** { over: false } leaves out what is under each mark (describeAt is not called). */
  marks(how?: { over?: boolean }): Mark[];
  count(): number;
  summary(): string;
  clear(): void;
  isOn(): boolean;
  setOn(on: boolean): void;
  drawing(): boolean;
  onChange(cb: () => void): () => void;
  redraw(): void;
  setLang(lang: string): void;
  setStorage(storage: MarkPenStorage | null): Promise<void>;
  prefs(): MarkPenPrefs;
  handleKey(e: KeyboardEvent): boolean;
  layer: SVGSVGElement;
  destroy(): void;
}

export const MP_LIMITS: { marks: number; points: number; totalPoints: number };
export const MP_WIDTH: { min: number; max: number; start: number };
export const MP_PALETTE: Array<{ hex: string; name: string }>;
export const MP_KO: Record<string, string>;
export const MP_CLOSE_PX: number;
export function mpText(lang: string, text: string, vars?: Record<string, unknown>): string;
export function mpRound(v: number, digits?: number): number;
export function mpSimplify(points: MpPoint[], eps: number): MpPoint[];
export function mpSimplifyIndexes(points: MpPoint[], eps: number): number[];
export function mpFitIndexes(points: MpPoint[], eps: number, max: number): number[];
export function mpSnap45(from: MpPoint, to: MpPoint): MpPoint;
export function mpBox(points: MpPoint[], digits?: number): [number, number, number, number];
export function mpIsClosed(points: MpPoint[], tol: number): boolean;
export function mpColorName(hex: string): string;
export function mpContrast(hex: string): string;
export function mpTyping(target: unknown): boolean;
export function mpViewStateStorage(call: (method: string, params?: unknown) => Promise<any>, key: string): MarkPenStorage;
export function createMarkPen(opts: MarkPenOptions): MarkPen;
