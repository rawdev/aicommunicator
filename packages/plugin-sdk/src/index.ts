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
   * validate 는 받지 않는다. 플러그인이 만든 파일(plugin 칸이 있음)에는 text 가 없다. 그림을 그리는 부름(renderOutput 의 format svg)에서만 그
   * 파일의 글 전체가 text 로 온다(draft_3d_shape_files.md 6.2절 2번, 6.4절).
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
  /**
   * 글 파일의 처음 20,000자(짧으면 전체). 한 번에 건네는 글이 200,000자를 넘으면 뒤의 파일은 빠지고 textOmitted 다. plan 에는 없다.
   * 플러그인이 만든 파일(plugin)은 renderOutput 의 svg 에서만 글 전체가 오고, 그 부름 하나에 모두 합쳐 5,000,000자까지다. 넘으면 뒤의 파일은
   * textOmitted 다. 다른 부름에는 text 도 textOmitted 도 없다.
   */
  text?: string;
  textOmitted?: true;
  /**
   * 이 파일을 plan 의 답(PlanOk.files)으로 만든 플러그인의 패키지 id. 사람과 AI 가 넣은 파일에는 없다. 이 파일은 늘 application/json 이고
   * AIC 의 DB 에 있으며, 같은 id 는 늘 같은 바이트다.
   */
  plugin?: string;
}

/**
 * plan 이 함께 내는 새 작업 파일 하나(draft_3d_shape_files.md 4.2절). 모든 플러그인이 쓰는 계약이다. 코어는 같은 저장 작업 안에서 파일을 DB 에
 * 넣고(작업 폴더와 상관없이 blobs), 같은 답의 changes[].after 안에서 name 과 똑같은 글 값을 새 파일 id(file-12)로 바꾼다. 조작의 as 와 같은
 * 생각이다. 플러그인이 만든 같은 바이트의 파일이 이미 있으면 그 id 를 쓴다(사람이 넣은 같은 바이트의 파일과는 다른 id 다). 넣은 파일은 그
 * 요청을 보낸 참여자가 넣은 것으로 적힌다.
 * 코어가 거절하는 것(PLUGIN_FAILURE, 아무것도 저장하지 않는다): name 이 $ 로 시작하는 임시 이름(조작의 as 와 같은 모양)이 아니거나 같은 답에서
 * 겹치거나 조작의 as, record 의 임시 이름과 같은 것, changes 에 한 번도 나오지 않는 name, 이 답의 files 가 밝히지 않은 임시 이름 모양의 글 값
 * ($ 로 시작하고 빈칸이 없는 글 값. 조작의 as, record 의 임시 이름, 조작의 입력에 그대로 있던 글은 된다), 다른 답이 밝힌 name 을 쓴 것, JSON 으로
 * 풀리지 않는 text, UTF-8 로 2MB 를 넘는 text, 짝이 없는 서로게이트가 든 text, 비밀 파일의 이름이 되는 fileName, 모르는 칸. fileName 은 보이기만
 * 하는 이름이고 확장자는 .json 으로 맞춘다. 옛 코어는 이 칸을 모르고 버리므로, 이 칸을 쓰는 플러그인은 manifest 의 requires.aic 에 이 기능이 든
 * AIC 버전을 적는다.
 */
export interface PlanFile {
  /** 임시 이름(예: $f1). 이 답 안에서만 뜻이 있다. */
  name: string;
  /** 파일의 글. JSON 이어야 하고 UTF-8 로 2MB(2,097,152 바이트)까지다. */
  text: string;
  /** 보이기만 하는 이름. 확장자는 .json 으로 바뀐다. */
  fileName: string;
}

/**
 * 함께 작업(joint-work.md)의 글에 코어가 붙이는 사실. AI 가 조작 입력으로 줄 수 없다. change 는 이 글이 넘기는 변경의 번호이고, files 와 screens 는 그 변경에서 바뀐 것(10개까지, 나머지
 * 파일의 수는 more)이다. check 는 확인의 결과, of 는 확인한 변경의 번호다. 종료 코드는 AI 가 적은 값이다.
 */
export interface TurnMade {
  change?: number;
  files?: string[];
  more?: number;
  screens?: string[];
  person?: true;
  check?: 'ok' | 'problems' | 'not_checked';
  of?: number;
  ran?: Array<{ command: string; exit: number }>;
}

export interface CallContext {
  tempNames: string[];
  stepIndex: number;
  /**
   * 요청에 건네진 결과물(033 4.1절). 요청의 artifact 칸이 있을 때 plan 에만 온다. 구간은 저장된 대응 순서대로 요청의
   * keys 로 좁힌 것이다. 조작 입력에는 결과물이 들어가지 않으므로 플러그인은 이것만 읽는다.
   */
  artifact?: PassedArtifact;
  /**
   * 이 요청을 보낸 쪽(turn-taking.md 4절). 요청의 조작을 계산하는 plan 에만 오고 옛 코어에는 없다. 사람이면 그 이름, AI 면 대화창의 이름이고, 번갈아
   * 쓰는 토론의 참가자면 그 참가자 이름이다. app 은 AI 의 대화창 이름이다. AI 들은 접속 구분자 하나를 함께 쓰므로 실수를 막는 표시이지 증명이 아니다.
   */
  writer?: { kind: 'human' | 'ai'; name: string; app?: string };
  /**
   * 요청의 turn 칸을 코어가 검사해 받아들인 것(turn-taking.md 4절). 없으면 토론의 글이 아니다. agree 는 answer 가 진행 대화의 글을 그대로
   * 받아들인다는 표시, agreed 는 이 finish 가 모두의 합의로 끝나는가다. opening 은 사람이 AIC 의 화면에서 시작한 토론에서 진행 대화가 여는 글을 쓰는 첫 give
   * 에만 있다. 그 요청은 토론의 주제를 새로 만들 수 있다.
   * 아래는 코어가 검사를 마친 값이고 AI 가 줄 수 없다. 대화의 번호와 제목은 싣지 않는다. change 도 ask 로 오고, 그때는 고친 것을 얹은 뒤의 값이다.
   * to 는 give 면 차례를 받을 참가자, ask 면 첫 차례를 받을 참가자다(공동 작업에서 진행 대화가 먼저 받으면 빈 목록). task 는 공동 작업의 give 의 일이다.
   * members 는 ask 와 give 에서 빠지지 않은 참가자, rounds 와 jobs 는 ask 의 횟수와 맡은 일이다. hold 는 조용해도 빼지 않는 요청의 ask 에만 있다.
   */
  turn?: {
    do: 'ask' | 'give' | 'answer' | 'finish';
    agree?: boolean;
    agreed?: boolean;
    opening?: true;
    made?: TurnMade;
    to?: string[];
    task?: 'make' | 'check';
    members?: string[];
    rounds?: number;
    jobs?: Array<{ name: string; job: string }>;
    hold?: true;
  };
  /** 이 요청의 마지막 플러그인 조작이다. plan 에만 오고 옛 코어에는 없다. 뒤에 올 조작을 모르는 플러그인이 요청에 빠진 것이 있는지 여기서 본다. */
  lastStep?: true;
  /** 이 요청을 처리하는 때(ISO). 플러그인에는 시계가 없다. */
  at?: string;
}

export interface PlanOk {
  changes: Change[];
  summary: string;
  /** 이 답이 만드는 작업 파일(PlanFile). 빼면 지금까지와 같다. */
  files?: PlanFile[];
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
 * importData 가 받는 것은 코어가 select 로 자르고 map 과 drop 으로 바꾸고 대상의 규정과 견준 뒤의 데이터다. fields 도 대상이 받는 칸 이름으로 바뀐다.
 */
export interface ExchangeData {
  shape: ExchangeShape;
  /** 칸 이름마다 그 뜻(영어). */
  fields: Record<string, string>;
  notIncluded?: ExchangeNote[];
  [extra: string]: unknown;
}

/**
 * map 의 값을 바꾸는 규칙(4절). 칸 이름을 to 로 바꾼 뒤 as 로 값의 종류를 바꾸고, values 로 값을 바꾼다. values 에 없는 값은 else 가 있으면 그 값이
 * 되고, 없으면 그대로 남아 대상의 규정과 견준다. 빈 값(null, '')은 as 와 else 로 바꾸지 않는다. values 에 '' 를 적으면 빈 글은 바꾼다.
 */
export interface MapRule {
  to: string;
  /** 데이터의 값(글로 적은 것)에서 대상의 값으로. */
  values?: Record<string, string | number | boolean>;
  /** values 에 없는 값이 될 값. values 와 함께만 쓴다. */
  else?: string | number | boolean;
  /**
   * 값의 종류를 바꾼다. 바뀌지 않는 값(글 "abc" 를 수로)은 data_not_accepted 로 거절된다. lines 는 글을 줄바꿈(\r\n, \n)에서 나눠 글의 목록으로 하고
   * (끝의 빈 줄 하나는 빼고 가운데의 빈 줄은 빈 글로 둔다, 이미 목록이면 그대로), text 는 글의 목록을 "\n" 으로 이어 한 글로 한다. lines 는 values 와 함께 쓰지 않는다.
   */
  as?: 'text' | 'number' | 'boolean' | 'lines';
}

/**
 * AI 의 들이기 지시(4절). 말은 모든 플러그인이 함께 쓰는 작은 목록이고, 플러그인마다 다른 것은 options 에만 둔다. select, map, drop 은 코어가 쓰고,
 * place 와 options 는 코어가 대상의 규정(ImportDeclaration)과 견준 뒤 importData 에 넘긴다.
 */
export interface ImportInstructions {
  /** 데이터의 어느 부분인가. 코어가 이것으로 자른다. 코어가 쓰지 못한 부분(표의 rowsFile 의 rows, where)만 importData 에 남는다. */
  select?: Record<string, unknown>;
  /** 데이터의 칸 이름에서 대상의 칸 이름으로, 또는 값도 바꾸는 규칙(MapRule)으로. 그래프는 노드와 선에 같은 map 을 쓴다. 표는 열 열쇠를 바꾼다. */
  map?: Record<string, string | MapRule>;
  /** 넣지 않을 데이터의 칸(표는 열 열쇠). 나무 옆의 links 같은 옆 칸의 이름도 된다. */
  drop?: string[];
  /** 어디에 넣나. mode 는 대상이 place 에 밝힌 방법 가운데 하나이고, at 은 그 방법이 받을 때만 준다. */
  place?: { mode: string; at?: string };
  /** 대상 플러그인만의 선택. 대상이 options 에 밝힌 것만 받는다. */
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

/**
 * 받는 칸의 종류(8.1절). text 는 글, number 는 유한한 수, boolean 은 true 나 false, id 는 비지 않은 글(같은 작업의 record, 메모, 작업 파일의 id),
 * ids 는 그런 id 의 목록, texts 는 글의 목록, json 은 코어가 모양을 보지 않는 값이다(그 모양은 about 에 적는다).
 */
export type ImportFieldType = 'text' | 'number' | 'boolean' | 'id' | 'ids' | 'texts' | 'json';
export const IMPORT_FIELD_TYPES: readonly ImportFieldType[] = ['text', 'number', 'boolean', 'id', 'ids', 'texts', 'json'];

/** 받는 칸 하나(8.1절). required 를 빼면 없어도 된다. values 는 text, number, boolean 에만 쓰고, 있으면 그 밖의 값은 받지 않는다. about 은 뜻(영어)이다. */
export interface ImportFieldSpec {
  type: ImportFieldType;
  required?: boolean;
  values?: Array<string | number | boolean>;
  about: string;
}

/** 받는 넣는 방법 하나. at 이 꼭 있어야 하면 'required', 없어도 되면 'optional' 이고, at 을 받지 않으면 뺀다. */
export interface ImportPlaceSpec {
  about: string;
  at?: 'required' | 'optional';
}

/**
 * 받는 쪽의 규정(8.1절, 13절 17번). 플러그인이 받아들이는 데이터와 파일을 정확히 적는다. AI 는 이것만 보고 데이터를 바꾸는 지시를 쓰고, 코어는 지시대로
 * 바꾼 결과를 이것과 견준다. 맞지 않으면 아무것도 들이지 않고 data_not_accepted 로 거절하므로 importData 는 규정에 맞는 데이터만 받는다.
 * - fields: 나무는 노드, 목록은 항목, 그래프는 노드, 표는 열(열 열쇠가 칸 이름)의 칸이다. 뼈대 칸(EXCHANGE_FRAME_KEYS)은 밝히지 않는다.
 * - edgeFields: 그래프의 선의 칸. 그래프에만 쓰고 그래프는 꼭 적는다(받는 칸이 없으면 {}).
 * - columns: 'open' 은 열이 정해지지 않은 표(새 표, at 의 표에 맞추기). 표에만 fields 대신 쓴다. 코어는 map 과 drop 만 하고 열을 견주지 않는다.
 * - files: file 모양에만 쓴다. 받는 형식(mediaTypes)과 한 번에 받는 수(max).
 * - extras: 받는 옆 칸(나무 옆의 links 같은 것)과 그 뜻. 밝히지 않은 옆 칸은 코어가 빼고 dropped 에 적는다.
 * - place: 받는 넣는 방법. 적어도 하나다. options: 받는 선택(required 는 쓰지 않는다). example: 그대로 보내면 되는 지시.
 */
export interface ImportDeclaration {
  shape: ExchangeShape;
  summary: string;
  fields?: Record<string, ImportFieldSpec>;
  edgeFields?: Record<string, ImportFieldSpec>;
  columns?: 'open';
  files?: { mediaTypes: string[]; max?: number };
  extras?: Record<string, string>;
  place: Record<string, ImportPlaceSpec>;
  options?: Record<string, ImportFieldSpec>;
  example?: ImportInstructions;
}

/** describe() 의 data(8.1절). 무엇을 내보내고 무엇을 받는지. describe_document 가 모든 활성 화면에 대해 싣는다. 받는 것은 모양마다 하나다. */
export interface DataDeclaration {
  exports?: { shape: ExchangeShape; summary: string; fields: Record<string, string> };
  imports?: ImportDeclaration[];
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
  /** 작업 폴더의 파일 하나와 맞추기(draft_file_sync.md 5.1절). 없으면 이 화면은 맞추기를 지원하지 않는다. syncText 와 syncFrom 을 함께 낸다. */
  sync?: SyncDeclaration;
}

/** describe() 의 sync(draft_file_sync.md 5.1절). */
export interface SyncDeclaration {
  /** 받는 확장자. 소문자, 점 포함(예: .md). */
  extensions: string[];
  /** 파일 글의 한도(UTF-8 바이트). 코어의 한도(SYNC_MAX_BYTES)보다 크면 코어의 한도를 쓴다. */
  maxBytes: number;
  /** 화면에서 파일로 쓸 수 있는가. 변환에서 잃는 것이 있으면 false 로 두고 가져오기만 한다. */
  write: boolean;
  /** 사람과 AI 가 읽을 한 문장. 무엇이 파일로 가고 무엇이 화면에만 남는지. */
  summary: string;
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
  /**
   * 요청의 마지막 후보 상태를 본다. newFiles 는 이 요청에서 이 인스턴스의 plan 답이 낸 파일(PlanOk.files)의 글이고 열쇠는 파일 id 다. 같은 바이트가
   * 이미 있어 있던 id 를 쓴 파일도 든다. 그런 파일이 없으면 셋째 인자가 없다. 파일은 바뀌지 않으므로(같은 id 는 늘 같은 바이트) 만든 요청에서
   * 한 번 보면 된다. 되돌리기, restore, 다른 요청의 검사에는 오지 않는다(draft_3d_shape_files.md 5.2절).
   */
  validate(candidate: StateSnapshot, changed: RecordId[], newFiles?: Record<string, string>): Violation[];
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
   * 큰 고정 스크립트는 패키지의 ui/ 에 두고 assets 의 { key, bundle } 로 가리키면 코어가 저장할 때 넣는다(html 만, PluginBundleAsset).
   * format 이 svg 인 부름(read_image 의 그림, svg 와 png 저장, 다른 쪽에 넣는 그림)에는 state.files 에 플러그인이 만든 파일의 글 전체가 온다.
   * html 에서는 assets 의 { key, file, as: "json" } 와 데이터 칸(htmlPart 의 data) 안의 글 값 "asset:<키>" 로 그 파일의 JSON 을 넣게 한다.
   * 코어가 내려받을 때와 묶음에 넣을 때 바꾼다(draft_3d_shape_files.md 6.3절).
   */
  renderOutput?(state: StateSnapshot, req: { format: string; revision: string; view?: Record<string, unknown> }): PluginOutput | ProjectFail;
  /**
   * 다른 화면이 낸 HTML 파일(html-design 의 쪽)에 이 화면을 움직이는 부분 하나로 넣는다(032 30절 15번). 저장할 수 있는 형식이 아니라 코어만
   * 부른다. state 는 req.revision 의 상태이고 req.instance 는 이 화면의 인스턴스 id 다. 한 쪽에 같은 플러그인의 부분이 여럿 들 수 있으므로
   * 문서 전체에 걸리는 이름(svg 의 id, @keyframes)은 instance 를 붙여 겹치지 않게 한다. part 는 SDK 의 htmlPart 가 만든 것 그대로이고,
   * 스크립트는 빌드 때 만든 고정 스크립트 하나다. 없으면 코어는 renderOutput 의 svg 를 그림 부분으로 넣는다. 스크립트가 크면 renderOutput 처럼
   * assets 의 { key, bundle } 로 패키지의 파일을 가리킬 수 있다.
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
   * 데이터로 이 화면의 변경을 만든다(5.2절). plan 처럼 새 record 는 임시 이름과 prefix 로 만들고 코어가 id 를 정한다. data 는 코어가 select 로 자르고
   * map 과 drop 으로 바꾸고 describe().data.imports 의 그 모양의 규정과 견준 것이다. 항목에는 밝힌 칸만, 밝힌 종류와 값으로 있고, 받지 않는 옆 칸은
   * 없다. 그래서 원본 플러그인의 칸 이름을 알 필요가 없다. instructions 에는 place 와 options(이미 규정과 견주었다)와, 코어가 쓰지 못한 select(큰 표의
   * rowsFile 의 rows, where)만 남는다. 플러그인은 place.at 의 record 가 있는지처럼 상태를 보아야 아는 것만 검사하고, 맞지 않으면 INVALID_INPUT 으로
   * 거절한다.
   */
  importData?(state: StateSnapshot, input: { data: ExchangeData; instructions: Pick<ImportInstructions, 'select' | 'place' | 'options'> }, ctx: ImportContext): ImportOk | ProjectFail;
  /**
   * 화면 내용을 연결된 파일의 글로 옮긴다(draft_file_sync.md 5.2절). 줄바꿈은 \n 이다. 코어는 파일에 쓸 때와 화면 쪽 해시를 구할 때 쓴다. 파일
   * 시스템을 모르고 결정적이어야 한다. describe().sync 를 밝힌 플러그인만 낸다.
   */
  syncText?(state: StateSnapshot): { text: string } | ProjectFail;
  /**
   * 파일의 글을 이 화면의 변경으로 바꾼다(5.2절). plan 처럼 changes 와 summary 를 돌려준다. text 는 코어가 BOM 을 빼고 줄바꿈을 \n 으로 맞춘 글이다.
   * 바뀐 것이 없으면 빈 changes 를 돌려준다. 이 뒤에 syncText 를 부르면 같은 글이 나오는 것이 좋다. 다르면 코어가 가져오며 바뀐 곳이 있다고 알린다.
   */
  syncFrom?(state: StateSnapshot, input: { text: string }, ctx: CallContext): PlanResult;
}

/** 데이터 모양의 이름인가. */
export function isExchangeShape(value: unknown): value is ExchangeShape {
  return typeof value === 'string' && (EXCHANGE_SHAPES as readonly string[]).includes(value);
}

/**
 * 나무, 목록, 그래프 항목의 뼈대 칸. 코어가 map 과 drop 으로 바꾸지 않고, 받는 쪽의 규정(fields, edgeFields)에 밝힐 수 없다. 칸 이름을 바꾸는 일은
 * 코어가 하므로(draft_plugin_exchange.md 4절) 플러그인에 칸 바꾸기 도우미는 두지 않는다.
 */
export const EXCHANGE_FRAME_KEYS: readonly string[] = ['id', 'children', 'from', 'to'];

export interface SelectionDescription {
  text: string;
  targets: RecordId[];
  gone: RecordId[];
}

// 글의 일부를 정확한 글 찾아 바꾸기로 고치는 도우미. 코어의 core.memo.edit 와 core.intent.edit 가 쓰고, 글을 고치는 플러그인도 쓴다.
export { applyTextEdits, readTextEdits, textEditFailText, textSnippet, TEXT_EDITS_MAX, SNIPPET_AROUND, SNIPPET_MAX } from './text-edits.ts';
export type { TextEdit, TextEditChange, TextEditFailReason, TextEditsFail, TextEditsResult } from './text-edits.ts';

/** 플러그인을 코어 없이 시험하는 도구. 같은 입력을 두 번 넣어 같은 결과인지 본다. */
export function checkDeterministic<T>(run: () => T, serialize: (v: T) => string): boolean {
  return serialize(run()) === serialize(run());
}
