// sequence.js 의 타입. 계산은 sequence.js 에 있다.
export type SequenceEase = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

/** 배치 좌표의 네모. 왼쪽 위가 (x, y) 다. */
export interface SequenceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 보는 곳. "all" 은 그때 보이는 것 전체, node 는 그 노드(with 를 빼면 "branch"), box 는 배치 좌표의 고정된 네모다. */
export type ViewTarget = 'all' | { node: string; with?: 'node' | 'branch' } | { box: SequenceBox };
/** 검사를 거친 보는 곳. node 대상의 with 가 채워져 있다. */
export type CheckedViewTarget = 'all' | { node: string; with: 'node' | 'branch' } | { box: SequenceBox };

export type SequenceStep =
  | { do: 'unfold' | 'fold'; node: string; seconds?: number; ease?: SequenceEase; together?: boolean }
  | { do: 'view'; target: ViewTarget; seconds?: number; ease?: SequenceEase; together?: boolean }
  | { do: 'wait'; seconds: number };

/** AI 가 쓰고 사람이 고치는 재생 순서. */
export interface Sequence {
  start: { folded?: string[]; view?: ViewTarget };
  steps: SequenceStep[];
  /** 기본 false: 한 번 재생하고 마지막 모습에서 멈춘다. */
  loop?: boolean;
  /** loop 일 때 마지막 모습에서 쉬는 시간(초). 기본 2. */
  hold?: number;
}

export type CheckedStep =
  | { do: 'unfold' | 'fold'; node: string; seconds: number; ease: SequenceEase; together: boolean }
  | { do: 'view'; target: CheckedViewTarget; seconds: number; ease: SequenceEase; together: boolean }
  | { do: 'wait'; seconds: number };

/** 빠진 칸을 채운 재생 순서. 없는 노드를 가리키던 시작 상태의 id 는 빠져 있다(skipped 에 적힌다). */
export interface CheckedSequence {
  start: { folded: string[]; view: CheckedViewTarget };
  steps: CheckedStep[];
  loop: boolean;
  hold: number;
}

/** 지금 없는 노드를 가리켜 건너뛰는 것. step 은 steps 의 차례(0부터)이고, 시작 상태의 것이면 'start' 다. */
export interface SequenceSkip {
  step: number | 'start';
  node: string;
}

export type SequenceFail = { ok: false; error: string };

export type CheckResult = { ok: true; sequence: CheckedSequence; skipped: SequenceSkip[] } | SequenceFail;

/** 선 하나. 플러그인의 다른 칸은 그대로 draw.edge 와 draw.edgeAttrs 에 넘어간다. */
export interface SequenceEdge {
  id: string;
  from: string;
  to: string;
  [field: string]: unknown;
}

export interface SequenceLayout {
  /** 그 접힌 집합에서 보이는 노드의 네모. 접힌 노드 아래의 것은 들지 않는다. */
  boxes: Record<string, SequenceBox>;
  edges: SequenceEdge[];
}

/** 플러그인이 주는 세계. */
export interface SequenceWorld {
  /** 접힌 id 의 집합(정렬한 목록)에서 보이는 것의 배치. 같은 집합이면 같은 결과여야 한다. */
  layout(folded: string[]): SequenceLayout;
  /** 위 노드의 id. 맨 위면 null. */
  parentOf(id: string): string | null;
  /** 결과 그림의 크기(픽셀). */
  viewport: { width: number; height: number };
  /** 보는 곳 둘레의 여백(결과 그림의 픽셀). 기본 24. */
  padding?: number;
  /** 노드 대상과 "all" 의 가장 큰 확대 배율. 기본 3. box 대상에는 쓰지 않는다. */
  maxScale?: number;
}

/** 플러그인이 주는 그리기. 돌려주는 글은 SVG 조각이고 그대로 결과에 들어간다. */
export interface SequenceDraw {
  /** 노드를 자기 네모의 왼쪽 위를 (0, 0) 으로 그린 SVG. 노드의 크기는 상태가 바뀌어도 같다고 본다. */
  item(id: string): string;
  /** 접혀 있을 때만 보이는 표시(노드 좌표). hiddenCount 는 다 편 배치에서 그 아래에 있는 노드의 수다. */
  foldMark?(id: string, hiddenCount: number): string;
  /** 선의 path d. 어느 상태에서나 명령의 수와 종류가 같아야 한다(모양이 이어 바뀌게). */
  edge(from: SequenceBox, to: SequenceBox, edge: SequenceEdge): string;
  /** path 에 붙일 속성 글(예: 'fill="none" stroke="#999" stroke-width="2"'). 빼면 회색 1.5 선이다. */
  edgeAttrs?(edge: SequenceEdge): string;
  /** <defs> 안에 넣을 글. */
  defs?: string;
  /** 배경 색. 빼면 투명하다. */
  background?: string;
}

export interface TimelineRow {
  index: number;
  do: 'unfold' | 'fold' | 'view' | 'wait';
  from: number;
  to: number;
  skipped: boolean;
  /** 이 단계 뒤의 접힌 집합(정렬한 id). */
  folded: string[];
  /** 이 단계의 묶음이 끝난 뒤 화면이 보는 네모(배치 좌표). */
  view: SequenceBox;
}

export type TimelineResult =
  | {
      ok: true;
      /** 한 번 재생하는 길이(초). */
      seconds: number;
      /** loop 면 hold 를 더한 한 바퀴의 길이, 아니면 seconds 와 같다. */
      cycle: number;
      loop: boolean;
      hold: number;
      start: { folded: string[]; view: SequenceBox };
      end: { folded: string[]; view: SequenceBox };
      steps: TimelineRow[];
      skipped: SequenceSkip[];
    }
  | SequenceFail;

export type AnimatedSvgResult =
  | {
      ok: true;
      svg: string;
      width: number;
      height: number;
      /** 한 번 도는 길이(초). loop 면 hold 를 더한 길이다. */
      seconds: number;
      skipped: SequenceSkip[];
    }
  | SequenceFail;

export interface Recording {
  start: { folded?: string[]; view?: ViewTarget };
  events: Array<{ at: number; do: 'unfold' | 'fold'; node: string } | { at: number; do: 'view'; box: SequenceBox }>;
}

export interface Recorder {
  /** at 은 녹화를 시작한 뒤의 밀리초다. 한도를 넘어 더하지 않았으면 false. */
  unfold(at: number, id: string): boolean;
  fold(at: number, id: string): boolean;
  view(at: number, box: SequenceBox): boolean;
  done(): { start: { folded: string[]; view: CheckedViewTarget }; events: Recording['events'] };
}

export const SQ_EASES: readonly SequenceEase[];
export const SQ_SECONDS: { readonly unfold: number; readonly fold: number; readonly view: number };
export const SQ_LIMITS: {
  readonly steps: number;
  readonly seconds: number;
  readonly stepMin: number;
  readonly stepMax: number;
  readonly hold: number;
  readonly idLength: number;
  readonly folded: number;
  readonly events: number;
  readonly coordinate: number;
};
export const SQ_PREFIX: string;
/** AI 에게 주는 안내 글(영어). 플러그인이 자기 설명서와 aiGuide 에 그대로 넣는다. */
export const SEQUENCE_GUIDE: string;
export function checkSequence(sequence: unknown, world?: SequenceWorld): CheckResult;
export function sequenceTimeline(sequence: unknown, world: SequenceWorld): TimelineResult;
export function animatedSvg(sequence: unknown, world: SequenceWorld, draw: SequenceDraw): AnimatedSvgResult;
export function sequenceFromRecording(recording: unknown): { ok: true; sequence: CheckedSequence } | SequenceFail;
export function createRecording(start?: { folded?: string[]; view?: ViewTarget }): Recorder;
