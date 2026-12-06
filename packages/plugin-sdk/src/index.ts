// 플러그인을 만드는 사람이 쓰는 도우미(017 3.2절). 코어도 시험에서 같은 도우미를 쓴다.
import type { Change, ContentRef, RecordId, RecordValue, Scope, PendingChange, Notice, ErrorCode, GenerationSection, PassedArtifact, PluginContent, PluginOutput, PluginPartOutput, TempName } from '@aic/protocol';

export const SEPARATOR = ' ';
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export function sortKey(order: string, id: RecordId): string {
  return `${order}${SEPARATOR}${id}`;
}

/** 왼쪽 정렬 키 뒤에 어떤 id 를 붙여도 놓이는 새 순서 값의 왼쪽 경계. id 가 아직 임시 이름인 줄에 쓴다. */
export function boundAfterOrder(order: string): string {
  return `${order}!`;
}

function between(lo: string | undefined, hi: string | undefined): string[] {
  const out: string[] = [];
  for (const c of ALPHABET) {
    if ((lo === undefined || c > lo) && (hi === undefined || c < hi)) out.push(c);
  }
  return out;
}

/**
 * 정렬 키 두 개 사이에, 어떤 새 id 를 붙여도 그 사이에 드는 순서 값을 낸다(011 5.2절, 016 4.3절).
 * 공백으로 끝나는 값은 내지 않는다.
 */
export function orderBetween(left?: string, right?: string): string {
  if (left === undefined && right === undefined) return 'V';
  const L = left ?? '';
  const U = right;
  if (U !== undefined && !(L < U)) throw new Error(`orderBetween: 왼쪽 ${L} 이 오른쪽 ${U} 보다 앞이어야 한다`);

  let i = 0;
  while (U !== undefined && i < L.length && i < U.length && L[i] === U[i]) i += 1;
  if (U === undefined) i = 0;

  if (i >= L.length && U !== undefined) {
    // L 이 U 의 접두사다. U 를 따라가며 U 보다 앞에 드는 글자를 찾는다.
    let prefix = U.slice(0, i);
    for (let k = i; k < U.length; k += 1) {
      const uc = U[k];
      const cands = between(undefined, uc);
      if (cands.length > 0) return prefix + cands[cands.length - 1];
      if (prefix !== '' && !prefix.endsWith(SEPARATOR) && uc > SEPARATOR) return prefix;
      prefix += uc;
    }
    throw new Error(`orderBetween: ${L} 과 ${U} 사이에 값을 만들 수 없다`);
  }

  const lc = L[i];
  const uc = U === undefined ? undefined : U[i];
  const cands = between(lc, uc);
  if (cands.length > 0) {
    if (uc === undefined) return L.slice(0, i) + cands[0];
    return L.slice(0, i) + cands[Math.floor(cands.length / 2)];
  }
  // 첫 차이에 넣을 글자가 없다. L 의 글자를 그대로 두고 그 뒤에서 L 보다 커지면 U 보다는 늘 앞이다.
  for (let j = i + 1; j < L.length; j += 1) {
    const up = between(L[j], undefined);
    if (up.length > 0) return L.slice(0, j) + up[0];
  }
  return `${L}V`;
}

// 글 속 표시(011 5.3절). 저장 형식은 글과 표시를 섞은 목록이다.
export type Segment = string | { node: RecordId; text?: string } | { row: RecordId };

export interface ParsedMark {
  mark: { id: string; text: string };
}
export type ParsedSegment = string | ParsedMark;

const MARK = /\[([^\[\]]*)\]\((\$[^\s)]+|[A-Za-z]+\d+)\)/g;

/** `[철수](n1)` 모양의 글을 조각으로 나눈다. 어느 id 가 node 이고 틀인지는 플러그인이 정한다. */
export function parseMarks(text: string): ParsedSegment[] {
  const out: ParsedSegment[] = [];
  let at = 0;
  for (const m of text.matchAll(MARK)) {
    const idx = m.index ?? 0;
    if (idx > at) out.push(text.slice(at, idx));
    out.push({ mark: { id: m[2], text: m[1] } });
    at = idx + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export interface MarkNames {
  node(id: RecordId): string | undefined;
  row(id: RecordId): string | undefined;
}

/** 저장 형식을 AI 와 주고받는 글로 옮긴다. node 표시는 표시 글자가 있으면 그 글자로 쓴다. */
export function formatMarks(segments: Segment[], names: MarkNames): string {
  return segments
    .map((s) => {
      if (typeof s === 'string') return s;
      if ('node' in s) return `[${s.text ?? names.node(s.node) ?? s.node}](${s.node})`;
      return `[${names.row(s.row) ?? s.row}](${s.row})`;
    })
    .join('');
}

/** 표시를 빼고 사람이 읽는 글로 옮긴다. */
export function plainText(segments: Segment[], names: MarkNames): string {
  return segments
    .map((s) => {
      if (typeof s === 'string') return s;
      if ('node' in s) return s.text ?? names.node(s.node) ?? s.node;
      return names.row(s.row) ?? s.row;
    })
    .join('');
}

// 플러그인 계약(017 4.7절)
export interface StateSnapshot {
  records: Record<RecordId, RecordValue>;
  /**
   * 이 인스턴스의 record 가 가리키는 작업 파일의 사실(rawdev 2026-11-25, plugin-guide.md 3.9절). record 의 글 값이 파일 id(file-3)와 똑같은
   * 파일만 든다. 가리키는 파일이 없으면 칸이 없다. project, describeSelection, renderOutput, readContent 가 받는다. plan 도 받는다(rawdev
   * 2026-11-29): 그 인스턴스의 후보 record 가 가리키는 파일과 그 조작 입력에 글 값 전체로 나오는 파일이고, text 와 textOmitted 는 없다.
   * validate 는 받지 않는다.
   */
  files?: Record<string, WorkFileFacts>;
}

/** 플러그인이 받는 작업 파일 하나의 사실. 바이트와 data: 주소는 없다. AI 는 파일을 직접 읽지 않으므로 플러그인이 보일 것을 정한다. */
export interface WorkFileFacts {
  kind: 'image' | 'text' | 'other';
  /** 글 파일은 charset 이 붙는다(예: text/csv; charset=utf-8). */
  mediaType: string;
  bytes: number;
  /** 보이기만 하는 이름. */
  fileName: string;
  /** 10MB 를 넘는 파일. 원본은 변경 기록 밖에 있다. */
  large: boolean;
  /** 원본이 이 컴퓨터에 없다(사람이 지웠거나 가져오기에 실려 오지 않았다). */
  originalRemoved: boolean;
  /** 그림의 원본 크기(px). 그림만이다. */
  width?: number;
  height?: number;
  /** 글 파일의 처음 20,000자(짧으면 전체). 한 번에 건네는 글이 200,000자를 넘으면 뒤의 파일은 빠지고 textOmitted 다. plan 에는 없다. */
  text?: string;
  textOmitted?: true;
}

export interface CallContext {
  tempNames: string[];
  stepIndex: number;
  /**
   * 요청에 건네진 결과물(033 4.1절). 요청의 artifact 칸이 있을 때 plan 에만 온다. 구간은 저장된 대응 순서대로 요청의
   * keys 로 좁힌 것이다. 조작 입력에는 결과물이 들어가지 않으므로 플러그인은 이것만 읽는다.
   */
  artifact?: PassedArtifact;
}

export interface PlanOk {
  changes: Change[];
  summary: string;
}
export interface PlanFail {
  error: ErrorCode;
  summary: string;
}
export type PlanResult = PlanOk | PlanFail;

export interface Violation {
  level: 'error' | 'notice';
  code: string;
  record: RecordId;
  message: string;
  notice?: Notice;
}

export interface OperationDescription {
  op: string;
  input: Record<string, string>;
  summary: string;
  example?: unknown;
  /** 이 조작이 요청에 건넨 결과물(CallContext.artifact)을 쓴다. AI 가 보고 artifact 를 붙이는 안내일 뿐 썼다는 증명이 아니다(033 4.1절). */
  usesArtifact?: boolean;
}

/**
 * AI 가 그림을 읽을 때 받는 보기 조건 하나(032 30절 13번). 조작의 설명과 같은 모양이다. input 의 칸 이름이 이 플러그인이 받는 칸이고,
 * 코어는 여기에 없는 칸 이름이 든 보기 조건을 플러그인에 넘기지 않고 거절한다.
 */
export interface ViewDescription {
  /** 이 보기가 무엇을 보이는지 한 문장. */
  summary: string;
  /**
   * 칸 이름마다 설명 글. 값이 없는 칸(undefined)은 코어가 뺀다. 보기 목록을 타입 없이 따로 선언하면 TypeScript 가 항목마다 없는
   * 칸을 undefined 로 추론하는데, 그런 목록도 그대로 넣을 수 있게 받는다.
   */
  input: Record<string, string | undefined>;
  /** 그대로 보내면 되는 보기 조건. */
  example?: Record<string, unknown>;
}

/**
 * 화면 사이에 넘기는 데이터의 모양 다섯 가지(draft_plugin_exchange.md 3.3절). 코어는 모양과 뼈대(id, children, from, to, 표의 열과 행, 파일의
 * 열쇠)만 보고 칸의 뜻은 읽지 않는다. 플러그인의 칸은 항목에 그대로 둔다.
 */
export type ExchangeShape = 'tree' | 'table' | 'graph' | 'list' | 'file';
export const EXCHANGE_SHAPES: readonly ExchangeShape[] = ['tree', 'table', 'graph', 'list', 'file'];

/** 담지 않은 것(notIncluded)과 들이지 않은 것(dropped) 하나. what 은 사람이 알아볼 영어 낱말이다. */
export interface ExchangeNote {
  what: string;
  count?: number;
  note?: string;
}

/**
 * exportData 가 돌려주고 importData 가 받는 데이터(3.3절). 몸통은 모양마다 다르다.
 * - tree: roots: [{ id, ...칸, children: [...] }]. 나무에 담기지 않는 것은 옆 칸에 둔다(예: links: [{ from, to, label }]). 그 칸의 뜻도 fields 에 적는다.
 * - table: columns: [{ key, name, type, unit? }] 와 rows: [[...]], 또는 큰 표면 rows 대신 rowsFile(작업 파일 id).
 * - graph: nodes: [{ id, ...칸 }], edges: [{ id, from, to, ...칸 }].
 * - list: items: [{ id, ...칸 }].
 * - file: files: [{ key, mediaType, bytes, name, width?, height?, file? }]. file 은 이미 있는 작업 파일 id 이고 바이트는 복사하지 않는다.
 * importData 가 받는 것은 코어가 select 로 자른 뒤의 데이터다.
 */
export interface ExchangeData {
  shape: ExchangeShape;
  /** 칸 이름마다 그 뜻(영어). */
  fields: Record<string, string>;
  notIncluded?: ExchangeNote[];
  [extra: string]: unknown;
}

/** AI 의 들이기 지시(4절). 말은 모든 플러그인이 함께 쓰는 작은 목록이고, 플러그인마다 다른 것은 options 에만 둔다. */
export interface ImportInstructions {
  /** 데이터의 어느 부분인가. 코어가 이것으로 잘라 넘기므로 importData 에는 코어가 쓰지 않은 부분만 남는다(표의 rowsFile 의 rows, where). */
  select?: Record<string, unknown>;
  /** 데이터의 칸에서 대상의 칸으로. */
  map?: Record<string, string>;
  /** 버릴 칸. */
  drop?: string[];
  /** 어디에 넣나(append, under, replace 같은 mode 와 at). */
  place?: { mode: string; at?: string; [k: string]: unknown };
  /** 대상 플러그인만의 선택. */
  options?: Record<string, unknown>;
}

export interface ImportContext extends CallContext {
  /** 미리보기다. 코어는 결과를 저장하지 않는다. 그림(file)의 파일 id 는 자리를 맡은 값이다. */
  preview: boolean;
  /**
   * 같은 원본 화면에서 이 화면으로 앞서 들인 것이 만든 record(데이터 항목 id 나 파일 열쇠 → record id). 지금 상태에 있는 것만이다. 나눠 들일 때
   * 뒤 부분의 선이 앞 부분의 노드를 가리키고, 다시 들일 때 같은 항목을 새로 만들지 않고 고친다(6절, 13절 16번).
   */
  imported: Record<string, RecordId>;
}

/** importData 의 결과. plan 과 같은 changes 와 summary 에 버린 것(dropped)과 항목마다 그것을 담은 record(ids)를 더한다. */
export interface ImportOk {
  changes: Change[];
  summary: string;
  dropped?: ExchangeNote[];
  /** 데이터 항목 id(파일은 열쇠) → 그것을 담은 record(새 record 는 임시 이름, 있던 record 는 그 id). 코어가 원인에 남겨 다음 들이기의 imported 로 준다. */
  ids?: Record<string, RecordId | TempName>;
}

/** exportData 의 범위. null 이면 화면 전체다. selection 은 사람이 보낸 선택의 records 와 payload 그대로다. */
export interface ExportRequest {
  scope: { records?: RecordId[]; selection?: { records: RecordId[]; payload: unknown } } | null;
}

/** describe() 의 data(8.1절). 무엇을 내보내고 무엇을 받는지. describe_document 가 모든 활성 화면에 대해 싣는다. */
export interface DataDeclaration {
  exports?: { shape: ExchangeShape; summary: string; fields: Record<string, string> };
  imports?: Array<{
    shape: ExchangeShape;
    summary: string;
    /** 받는 지시의 말마다 그 뜻(영어). */
    instructions: { select?: string; map?: string; drop?: string; place?: string; options?: string };
    example?: ImportInstructions;
  }>;
}

export interface Description {
  id: string;
  version: string;
  title: string;
  operations: OperationDescription[];
  markGuide: string;
  /** 이 화면에서 무엇을 어디에 적는가. AI 의 도구 설명에 함께 나간다. */
  aiGuide: string;
  /**
   * 그림 읽기(read_image), 내용 읽기(read_content), 화면의 출력 저장(saveOutput 의 view)이 받는 보기 조건. 받지 않으면 뺀다. 빼면 코어가 보기
   * 조건을 거절한다(032 30절 13번, 39절).
   */
  views?: ViewDescription[];
  /** 화면 사이에 넘기는 데이터(draft_plugin_exchange.md 8.1절). 내보내지도 받지도 않으면 뺀다. */
  data?: DataDeclaration;
}

export interface ProjectResult {
  text: string;
  json: unknown;
  scopeLabel: string;
  /** 범위가 있을 때 그 범위가 보여 준 record 의 id. 코어가 범위에 맞는 메모를 고를 때 쓴다(029 5.1절). */
  records?: RecordId[];
}

export interface ProjectFail {
  error: ErrorCode;
  summary: string;
}

/** prepareGeneration 의 결과(030 5절). content 는 그 키 자신의 내용이고, 만든 뒤 바뀌었는지 볼 때 쓴다. */
export interface GenerationPrep {
  material: string;
  sections: Array<GenerationSection & { content: string }>;
  records: RecordId[];
}

export interface SelectionCandidates {
  candidates: Array<{ id: RecordId; label: string; why: string }>;
}

export interface PluginLogic {
  describe(): Description;
  initialize(input: unknown, ctx: CallContext): Change[];
  plan(state: StateSnapshot, op: { op: string; as?: string; input?: Record<string, unknown> }, ctx: CallContext): PlanResult;
  validate(candidate: StateSnapshot, changed: RecordId[]): Violation[];
  project(state: StateSnapshot, scope: Scope | null, mine: PendingChange[]): ProjectResult | ProjectFail;
  extractRefs(record: RecordValue): ContentRef[];
  resolveTarget(state: StateSnapshot, target: { id: RecordId }): { found: boolean; label?: string };
  prepareGeneration(state: StateSnapshot, scope: { targets: RecordId[] | null }, medium: string): GenerationPrep | ProjectFail;
  interpretSelection(state: StateSnapshot, selection: { text: string; targets: RecordId[] }): SelectionCandidates;
  /**
   * 개념 화면에서 가리킨 곳을 AI 가 읽을 글로 옮긴다(032 30절). selection 은 이 플러그인의 화면이 보낸 내용 그대로이고, redrawn 은
   * 수정된 revision 을 그린 뒤 화면이 다시 잰 값이다(없으면 null). current 는 읽는 쪽의 지금 기준 revision 으로, 다시 잰 값이 그보다
   * 앞의 것이면 지금 모양이 아니라고 적을 수 있다. state 는 지금 상태다. targets 는 지금 있는 대상, gone 은 지금
   * 없는 대상이다. 없으면 코어가 선택의 외피(말, 걸친 record)만 돌려준다.
   */
  describeSelection?(state: StateSnapshot, input: { selection: unknown; redrawn: unknown | null; current?: string }): SelectionDescription | ProjectFail;
  /**
   * 작업 상태를 파일 하나로 직렬화한다(032 30절). AI 를 거치지 않는다. state 는 req.revision 의 상태다.
   * req.view 는 AI 가 그림을 읽으며 준 보기 조건이다(032 30절 13번). 사람이 화면에서 saveOutput 에 준 view 도 같은 검사를 거쳐 여기로
   * 온다(032 39절). 없으면 전체를 낸다. 칸 이름은 describe().views 에 밝힌 것만 온다. 보기로 저장할 때 코어는 파일 이름에 아무것도
   * 붙이지 않으므로, 그 보기를 알아볼 fileName 을 플러그인이 주는 것이 좋다.
   * 값이 틀리면 TARGET_NOT_FOUND 나 INVALID_INPUT 으로 거절한다. 모르는 값을 무시하고 전체를 내지 않는다.
   */
  renderOutput?(state: StateSnapshot, req: { format: string; revision: string; view?: Record<string, unknown> }): PluginOutput | ProjectFail;
  /**
   * 다른 화면이 낸 HTML 파일(html-design 의 쪽)에 이 화면을 움직이는 부분 하나로 넣는다(032 30절 15번). 저장할 수 있는 형식이 아니라 코어만
   * 부른다. state 는 req.revision 의 상태이고 req.instance 는 이 화면의 인스턴스 id 다. 한 쪽에 같은 플러그인의 부분이 여럿 들 수 있으므로
   * 문서 전체에 걸리는 이름(svg 의 id, @keyframes)은 instance 를 붙여 겹치지 않게 한다. part 는 SDK 의 htmlPart 가 만든 것 그대로이고,
   * 스크립트는 빌드 때 만든 고정 스크립트 하나다. 없으면 코어는 renderOutput 의 svg 를 그림 부분으로 넣는다.
   */
  renderPart?(state: StateSnapshot, req: { revision: string; instance: RecordId }): PluginPartOutput | ProjectFail;
  /**
   * AI 가 이 화면이 보이는 것을 읽는다(MCP read_content). 글, 그림(SVG), 작업 파일을 차례대로 담은 parts 를 돌려준다. 파일 파트는 파일 id 만
   * 적고, 코어가 그 파일의 줄인 모양을 붙인다. state 의 record 가 가리키는 파일만 실린다. req.view 는 read_image 와 같은 보기 조건이다
   * (describe().views 에 밝힌 칸만 온다). 사람이 화면에 두지 않은 것은 넣지 않는다.
   */
  readContent?(state: StateSnapshot, req: { revision: string; view?: Record<string, unknown> }): PluginContent | ProjectFail;
  /**
   * 화면의 데이터를 AIC 의 모양 하나로 내보낸다(draft_plugin_exchange.md 3.2절). 데이터가 어디로 가는지 모른다. state 는 사람의 화면과 같은 상태다
   * (다른 참여자의 아직 공통에 들지 않은 변경을 얹은 것). 칸의 뜻(fields)과 담지 않은 것(notIncluded)을 함께 적는다. 거절은 { error, summary } 다.
   */
  exportData?(state: StateSnapshot, req: ExportRequest): ExchangeData | ProjectFail;
  /**
   * 데이터와 AI 의 지시로 이 화면의 변경을 만든다(5.2절). plan 처럼 새 record 는 임시 이름과 prefix 로 만들고 코어가 id 를 정한다. 원본 플러그인을
   * 모르고 모양과 fields 와 지시만 본다. 지시의 모르는 칸이나 맞지 않는 값은 받는 칸과 함께 INVALID_INPUT 으로 거절한다.
   */
  importData?(state: StateSnapshot, input: { data: ExchangeData; instructions: ImportInstructions }, ctx: ImportContext): ImportOk | ProjectFail;
}

/** 데이터 모양의 이름인가. */
export function isExchangeShape(value: unknown): value is ExchangeShape {
  return typeof value === 'string' && (EXCHANGE_SHAPES as readonly string[]).includes(value);
}

/** 항목의 뼈대 칸. 칸 바꾸기(mapFields)가 건드리지 않는다. */
export const EXCHANGE_FRAME_KEYS: readonly string[] = ['id', 'children', 'from', 'to'];

/**
 * 데이터 항목 하나의 칸을 지시대로 바꾼다(draft_plugin_exchange.md 4절). drop 의 칸은 빼고, map 에 있는 칸은 그 이름으로 바꾸며, 나머지는 그대로
 * 둔다. 뼈대 칸(id, children, from, to)은 그대로이고, 뼈대 칸의 이름으로 바꾸라는 map 은 따르지 않는다. 두 칸이 같은 이름이 되면 뒤의 칸이
 * 남는다. 새 객체를 돌려주고 받은 항목은 고치지 않는다.
 */
export function mapFields(item: Record<string, unknown>, how: { map?: Record<string, string>; drop?: string[] } = {}, frameKeys: readonly string[] = EXCHANGE_FRAME_KEYS): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const drop = new Set(how.drop ?? []);
  for (const [key, value] of Object.entries(item)) {
    if (frameKeys.includes(key)) {
      out[key] = value;
      continue;
    }
    if (drop.has(key)) continue;
    const to = how.map && Object.prototype.hasOwnProperty.call(how.map, key) && typeof how.map[key] === 'string' ? how.map[key] : key;
    out[frameKeys.includes(to) ? key : to] = value;
  }
  return out;
}

export interface SelectionDescription {
  text: string;
  targets: RecordId[];
  gone: RecordId[];
}

/** 플러그인을 코어 없이 시험하는 도구. 같은 입력을 두 번 넣어 같은 결과인지 본다. */
export function checkDeterministic<T>(run: () => T, serialize: (v: T) => string): boolean {
  return serialize(run()) === serialize(run());
}
