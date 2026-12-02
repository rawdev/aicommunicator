// AIC 외부 연결 도구 넷(aic-link/0.1)의 공개 계약(link-tools.md). 제조사와 AIC 가 함께 쓴다.
// 기준은 schema/ 의 JSON Schema 파일이다. 이 모듈은 그 파일을 읽어 MCP 에 선언할 수 있는 한 덩이로 묶고, 스키마로 적을 수
// 없는 규칙(link-tools.md 3.5절)을 검사하는 함수와 TypeScript 형식을 낸다. 스키마 검사기 자체는 쓰는 쪽이 고른다.
import fs from 'node:fs';

export const PROTOCOL = 'aic-link/0.1';
/** AIC 가 아는 프로토콜 버전들. aic_describe 의 protocols 로 모두 보낸다(link-tools.md 2절 5번). */
export const PROTOCOLS: readonly string[] = [PROTOCOL];
export const FORMAT = 'aic-text/1';

export const TOOLS = ['aic_describe', 'aic_send', 'aic_update', 'aic_observe'] as const;
export type ToolName = (typeof TOOLS)[number];
/** 꼭 있어야 하는 도구. 나머지 둘은 없어도 참여할 수 있다(1절). */
export const REQUIRED_TOOLS: readonly ToolName[] = ['aic_describe', 'aic_send'];

export type LinkErrorCode =
  | 'UNSUPPORTED_PROTOCOL'
  | 'UNSUPPORTED_FORMAT'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'UNSUPPORTED'
  | 'TOO_LARGE'
  | 'AUTH_REQUIRED'
  | 'PAYMENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'TOOL_FAILURE';

export const LINK_ERROR_CODES: readonly LinkErrorCode[] = [
  'UNSUPPORTED_PROTOCOL',
  'UNSUPPORTED_FORMAT',
  'INVALID_REQUEST',
  'NOT_FOUND',
  'UNSUPPORTED',
  'TOO_LARGE',
  'AUTH_REQUIRED',
  'PAYMENT_REQUIRED',
  'RATE_LIMITED',
  'TOOL_FAILURE',
];

/**
 * 제조사가 정하는 식별자의 모양(link-tools.md 2절 7번, 8번, 3.4절의 identifier). 외부 id, version, job, 조각 id, 보고 id, 형식 이름, 고른
 * 프로토콜 버전이 그렇다. 눈에 보이는 ASCII 1자에서 128자이고 빈칸이 없다. AIC 는 이 값을 AI 에게 감싸지 않고 그대로 주므로 여러 줄 글이나
 * 문장이 들어오지 못하게 한다. 스키마 파일의 identifier 와 같은 모양이다.
 */
export const IDENTIFIER = /^[\x21-\x7e]{1,128}$/;

export function isIdentifier(v: unknown): v is string {
  return typeof v === 'string' && IDENTIFIER.test(v);
}

/** TOOL_FAILURE 말고는 모두 "아무것도 적용하지 않았다" 를 약속한다(7절). PAYMENT_REQUIRED 도 아무것도 적용하지 않았다. */
export function appliedNothing(code: LinkErrorCode): boolean {
  return code !== 'TOOL_FAILURE';
}

// 3절 공통 모양

/** 꾸러미 aic-text/1(3.1절). 결과물만 담는다. 실행마다 달라지는 instructions, options 는 도구 입력에 있다. */
export interface BundleSection {
  key: string;
  label: string;
  text: string;
}

export interface Bundle {
  format: 'aic-text/1';
  /** 결과물의 정체. 실행의 id 가 아니다. 실행을 가르는 것은 requestId 다. */
  bundleId: string;
  title: string;
  lang: string;
  basis: { id: string; unconfirmed: boolean };
  sections: BundleSection[];
  material?: string;
}

export interface Piece {
  id: string;
  label?: string;
  link?: string;
}

export type MappingKind = 'whole' | 'split' | 'combined' | 'candidate';

export interface Mapping {
  keys: string[];
  pieces: string[];
  kind: MappingKind;
}

export type KeyResultValue = 'applied' | 'failed' | 'unknown' | 'skipped';

/**
 * 제조사가 보내는 글(032 31.2절 3번, 31.3절). message 는 사람이 읽는 자유 글이고 AIC 는 기록과 사람의 화면에만 둔다. AI 에게 갈 글은
 * 연결의 메시지 표에 미리 등록한 messageId 와 그 값(messageValues)으로 보낸다.
 */
export interface VendorWords {
  message?: string;
  messageId?: string;
  messageValues?: Record<string, unknown>;
}

export interface KeyResult extends VendorWords {
  key: string;
  result: KeyResultValue;
}

export interface Representation {
  externalId: string;
  link?: string;
  label?: string;
}

export type ReportKind = 'edited' | 'removed' | 'created' | 'split' | 'combined' | 'moved' | 'comment';
export type ReportSource = 'human' | 'tool' | 'generator' | 'unknown';

export interface Report {
  id: string;
  kind: ReportKind;
  pieces: string[];
  keys: string[];
  basedOn?: string | null;
  after?: string | null;
  source: ReportSource;
  by?: string;
  at?: string;
  summary: string;
  content?: { text?: string; link?: string };
}

/** PAYMENT_REQUIRED 의 까닭(032 31.2절 1번). */
export type PaymentReason = 'payment_method_required' | 'credits_exhausted' | 'plan_unsupported';
export const PAYMENT_REASONS: readonly PaymentReason[] = ['payment_method_required', 'credits_exhausted', 'plan_unsupported'];

/** 결제 안내. url 은 https 만이고 AIC 는 사람의 화면에만 보인다. AI 에게는 까닭만 간다. */
export interface Payment {
  reason: PaymentReason;
  url?: string;
}

/** 오류 모양(7절). 모든 도구의 출력 스키마에 한 갈래로 들어 있고, isError: true 와 함께 온다. */
export interface LinkError {
  error: LinkErrorCode;
  /** 사람이 읽는 글. AI 에게 가지 않는다. */
  message: string;
  messageId?: string;
  messageValues?: Record<string, unknown>;
  retryAfter?: number;
  /** PAYMENT_REQUIRED 일 때의 까닭과 결제 화면. */
  payment?: Payment;
}

// 4절에서 8절 도구

export interface DescribeInput {
  protocols: string[];
}

export interface Support {
  update: boolean;
  observe: boolean;
  conditionalUpdate: boolean;
  remove?: boolean;
  jobs?: boolean;
  idempotentRequests?: boolean;
  reportKinds?: ReportKind[];
  reportSources?: ReportSource[];
}

export interface Named {
  name: string;
  meaning: string;
}

/** 보내기와 갱신의 비용(032 31.2절 2번). 칸이 없으면 unknown 으로 다룬다. */
export type Cost = 'free' | 'paid' | 'unknown';
export const COSTS: readonly Cost[] = ['free', 'paid', 'unknown'];

export interface DescribeSuccess {
  protocol: string;
  tool: { name: string; version: string };
  formats: string[];
  support: Support;
  meaning: { pieces?: string; mapping?: string; version?: string; done: string };
  objects?: Named[];
  relations?: Named[];
  options?: Record<string, unknown>;
  guide: string;
  unsupported?: string[];
  limits?: { maxBundleBytes?: number; maxSections?: number };
  costs?: { send: Cost; update?: Cost };
}

/** 설명이 밝힌 비용. 칸이 없으면 unknown 이다(032 31.2절 2번). */
export function costsOf(d: Partial<DescribeSuccess> | null | undefined): { send: Cost; update: Cost } {
  const pick = (c: unknown): Cost => (COSTS.includes(c as Cost) ? (c as Cost) : 'unknown');
  return { send: pick(d?.costs?.send), update: pick(d?.costs?.update) };
}

export interface SendInput {
  protocol: string;
  requestId: string;
  bundle: Bundle;
  instructions?: string;
  options?: Record<string, unknown>;
}

export type SendStatus = 'accepted' | 'running' | 'done' | 'partial' | 'failed';

export interface SendSuccess extends VendorWords {
  status: SendStatus;
  job?: string;
  representation?: Representation;
  version?: string;
  pieces?: Piece[];
  mapping?: Mapping[];
  unmappedPieces?: string[];
  missingKeys?: string[];
  results?: KeyResult[];
}

export interface UpdateInput {
  protocol: string;
  requestId: string;
  externalId: string;
  /** null 은 확인 없이 적용하라는 뜻이다. AIC 는 AI 가 명시했을 때만 null 을 보낸다(6절). */
  expectedVersion: string | null;
  bundle: Bundle;
  apply: string[];
  remove: string[];
  instructions?: string;
  options?: Record<string, unknown>;
}

export type UpdateStatus = SendStatus | 'conflict';

export interface UpdateSuccess extends Omit<SendSuccess, 'status'> {
  status: UpdateStatus;
  reports?: Report[];
}

export interface ObserveInput {
  protocol: string;
  externalId: string;
  since?: string | null;
  job?: string;
}

export type JobStatus = UpdateStatus;

export interface ObserveSuccess {
  /** 빼면 true. false 면 아직 표현을 만들지 않았고 version, pieces, mapping 이 없다. */
  created?: boolean;
  job?: { id: string; status: JobStatus; results?: KeyResult[] } & VendorWords;
  version?: string;
  checkedAt: string;
  coverage: { complete: boolean; unchecked?: string[] };
  pieces?: Piece[];
  mapping?: Mapping[];
  unmappedPieces?: string[];
  missingKeys?: string[];
  reports: Report[];
}

export interface ToolOutputs {
  aic_describe: DescribeSuccess;
  aic_send: SendSuccess;
  aic_update: UpdateSuccess;
  aic_observe: ObserveSuccess;
}

/** 오류 모양인가. 성공 모양은 error 칸을 가질 수 없다(3.4절). */
export function isLinkError(value: unknown): value is LinkError {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'error' in value;
}

// 9절 지원 수준

export type SupportLevel = 'send_only' | 'send_observe' | 'round_trip_unguarded' | 'round_trip';

/** 설명 도구가 밝힌 지원으로 정하는 수준(9절). 갱신이 있어도 관찰이나 조건부 쓰기가 없으면 사람의 손질을 덮을 수 있다. */
export function supportLevel(support: Pick<Support, 'update' | 'observe' | 'conditionalUpdate'>): SupportLevel {
  if (!support.update) return support.observe ? 'send_observe' : 'send_only';
  return support.observe && support.conditionalUpdate ? 'round_trip' : 'round_trip_unguarded';
}

export const SUPPORT_LEVEL_TEXT: Readonly<Record<SupportLevel, string>> = {
  send_only: 'Send only. No update and no reports',
  send_observe: 'Send and observe. Updates only as a new representation',
  round_trip_unguarded: 'Round trip. An update can overwrite edits made by the person',
  round_trip: 'Round trip. Does not overwrite edits made by the person',
};

// 스키마 파일

export type JsonSchema = Record<string, unknown>;
export type SchemaName = 'common' | `${ToolName}.input` | `${ToolName}.output`;

/** $id 의 바탕 주소. 이름일 뿐이고 내려받는 곳이 아니다. */
export const SCHEMA_BASE = 'https://aic.invalid/aic-link/0.1/';
const SCHEMA_DIR = new URL('../schema/', import.meta.url);
const files = new Map<SchemaName, JsonSchema>();

/** 스키마 파일 그대로. 정의마다 $id 가 있고, 도구 스키마는 common#/$defs/... 로 공통 정의를 가리킨다(2절 10번). */
export function schemaFile(name: SchemaName): JsonSchema {
  let s = files.get(name);
  if (!s) {
    s = JSON.parse(fs.readFileSync(new URL(`${name}.json`, SCHEMA_DIR), 'utf8')) as JsonSchema;
    files.set(name, s);
  }
  return structuredClone(s);
}

const COMMON_REF = 'common#/$defs/';
const LOCAL_REF = '#/$defs/';
/** 한 덩이로 묶을 때 공통 정의에 붙이는 이름 앞 글자. 도구 자신의 정의(success 같은 것)와 겹치지 않는다. */
const COMMON_PREFIX = 'common.';

/**
 * 공통 정의를 안에 넣은 한 덩이 스키마. common#/$defs/x 를 #/$defs/common.x 로 바꾸고, 쓰인 공통 정의만 옮긴다.
 * $id 와 $schema 는 뺀다. MCP 클라이언트의 검사기는 다른 파일을 내려받지 않으므로 선언하는 스키마는 한 덩이여야 하고,
 * 같은 $id 를 서버마다 다른 내용으로 선언하면 검사기가 앞의 것을 다시 쓸 수 있기 때문이다.
 */
export function bundledSchema(name: Exclude<SchemaName, 'common'>): JsonSchema {
  const common = schemaFile('common').$defs as Record<string, unknown>;
  const out = schemaFile(name);
  delete out.$id;
  delete out.$schema;
  const used: string[] = [];
  const rewrite = (node: unknown, inCommon: boolean): void => {
    if (Array.isArray(node)) {
      for (const n of node) rewrite(n, inCommon);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const o = node as Record<string, unknown>;
    if (typeof o.$ref === 'string') {
      const ref = o.$ref;
      const target = ref.startsWith(COMMON_REF) ? ref.slice(COMMON_REF.length) : inCommon && ref.startsWith(LOCAL_REF) ? ref.slice(LOCAL_REF.length) : null;
      if (target !== null) {
        if (!(target in common)) throw new Error(`Schema ${name} points to a common definition ${target} that does not exist`);
        used.push(target);
        o.$ref = `${LOCAL_REF}${COMMON_PREFIX}${target}`;
      }
    }
    for (const [k, v] of Object.entries(o)) if (k !== '$ref') rewrite(v, inCommon);
  };
  rewrite(out, false);
  const defs = ((out.$defs as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
  const added = new Set<string>();
  while (used.length > 0) {
    const n = used.pop()!;
    if (added.has(n)) continue;
    added.add(n);
    const def = structuredClone(common[n]);
    rewrite(def, true);
    defs[`${COMMON_PREFIX}${n}`] = def;
  }
  if (Object.keys(defs).length > 0) out.$defs = defs;
  return out;
}

/** MCP 의 tools/list 에 그대로 선언하는 입력과 출력 스키마. 출력은 성공 모양과 오류 모양의 oneOf 다(2절 3번). */
export function toolSchemas(tool: ToolName): { inputSchema: JsonSchema; outputSchema: JsonSchema } {
  return { inputSchema: bundledSchema(`${tool}.input`), outputSchema: bundledSchema(`${tool}.output`) };
}

/**
 * 스키마에 없는 칸. 성공 모양은 모르는 칸을 막지 않는다. AIC 는 이런 칸을 버리지 않고 원문에 남기며 AI 읽기에 "알 수 없는 칸"
 * 으로 알린다(032 4.1절). 출력 스키마의 성공 모양을 따라 내려가며 properties 에 없는 칸의 자리를 돌려준다.
 */
export function unknownFields(tool: ToolName, value: unknown): string[] {
  return unknownPlaces(tool, value)
    .map((p) => p.place)
    .sort();
}

/**
 * AI 에게 이름을 옮겨 적어도 되는 칸 이름. 영어 글자로 시작하는 64자까지의 이름이다. 모르는 칸의 이름은 제조사가 정한 글자라 여러 줄 글이나
 * 문장, 주소를 이름으로 보낼 수 있기 때문이다.
 */
export const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * AI 에게 알리는 모르는 칸(032 4.1절, 31.2절). 자리의 모든 칸 이름이 FIELD_NAME 모양인 것(점으로 이은 경로와 [숫자] 포함)만 fields 에
 * 싣고 나머지는 hidden 에 수만 센다. 원문에는 모두 남는다.
 */
export function plainUnknownFields(tool: ToolName, value: unknown): { fields: string[]; hidden: number } {
  const places = unknownPlaces(tool, value);
  const fields = places
    .filter((p) => p.plain)
    .map((p) => p.place)
    .sort();
  return { fields, hidden: places.length - fields.length };
}

function unknownPlaces(tool: ToolName, value: unknown): Array<{ place: string; plain: boolean }> {
  const schema = bundledSchema(`${tool}.output`);
  const defs = (schema.$defs ?? {}) as Record<string, JsonSchema>;
  const out: Array<{ place: string; plain: boolean }> = [];
  const resolve = (s: JsonSchema | undefined): JsonSchema | undefined => {
    let cur = s;
    for (let i = 0; cur && typeof cur.$ref === 'string' && i < 10; i += 1) cur = defs[(cur.$ref as string).slice(LOCAL_REF.length)];
    return cur;
  };
  const walk = (s: JsonSchema | undefined, v: unknown, at: string, plain: boolean): void => {
    const r = resolve(s);
    if (!r) return;
    if (Array.isArray(v)) {
      if (r.items) v.forEach((x, i) => walk(r.items as JsonSchema, x, `${at}[${i}]`, plain));
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    const props = r.properties as Record<string, JsonSchema> | undefined;
    if (!props) return;
    for (const [k, x] of Object.entries(v)) {
      const place = at ? `${at}.${k}` : k;
      if (!Object.hasOwn(props, k)) out.push({ place, plain: plain && FIELD_NAME.test(k) });
      else walk(props[k], x, place, plain);
    }
  };
  if (!isLinkError(value)) walk(defs.success, value, '', true);
  return out;
}

// 3.5절 스키마 밖의 규칙. 문제마다 글 하나를 돌려준다. 빈 목록이면 지킨 것이다.

/**
 * 규칙 검사의 선택. 까닭 글은 기본으로 제조사가 정한 글자(조각 id, 보내지 않은 키, 고른 버전, 응답의 외부 id)를 옮겨 적지 않고 자리
 * (`mapping[0]`)와 수, AIC 가 보낸 키만 적는다. AIC 는 이 글을 AI 에게 주기 때문이다(032 31.2절). detail 이면 제조사가 정한 글자도
 * 옮겨 적는다. 읽는 사람이 제조사 자신인 점검 도구(link-tools.md 11절)가 쓴다.
 */
export interface RuleOptions {
  detail?: boolean;
}

type Shaped = { pieces?: Piece[]; mapping?: Mapping[]; unmappedPieces?: string[]; missingKeys?: string[] };

function repeated(list: readonly string[]): string[] {
  return [...new Set(list.filter((x, i) => list.indexOf(x) !== i))];
}

/**
 * 까닭에 적는 값의 목록. detail 이면 그대로 적는다. 아니면 AIC 가 보낸 키(ours)만 이름을 적고 나머지는 수만 적는다. 제조사가 정한
 * 글자를 AI 에게 옮기지 않기 위해서다.
 */
function listed(values: readonly string[], ours: ReadonlySet<string>, detail: boolean): string {
  const uniq = [...new Set(values)];
  if (detail) return uniq.join(', ');
  const named = uniq.filter((v) => ours.has(v));
  const others = uniq.length - named.length;
  return [...named, ...(others ? [named.length ? `${others} more` : `${others} item(s)`] : [])].join(', ');
}

const NONE: ReadonlySet<string> = new Set();

/**
 * 조각 id 는 겹치지 않고, 대응은 그 응답의 조각과 받은 키만 가리키며 키와 조각의 개수가 3.2절 표를 따른다. keys 는 대응이 가리킬 수
 * 있는 키이고 AIC 가 보낸 키라 까닭에 이름을 적어도 된다.
 */
function checkShape(res: Shaped, keys: readonly string[], keyWord: string, problems: string[], detail: boolean): void {
  const ids = (res.pieces ?? []).map((p) => p.id);
  const twice = repeated(ids);
  if (twice.length) {
    const places = ids.map((id, i) => (ids.indexOf(id) !== i ? `pieces[${i}]` : null)).filter((x) => x !== null);
    problems.push(`Piece ids repeat within one response: ${detail ? twice.join(', ') : places.join(', ')}`);
  }
  const pieceSet = new Set(ids);
  const keySet = new Set(keys);
  const confirmedKeys = new Set<string>();
  const confirmedPieces = new Set<string>();
  (res.mapping ?? []).forEach((m, i) => {
    const where = `mapping[${i}]`;
    const badPieces = m.pieces.filter((p) => !pieceSet.has(p));
    if (badPieces.length) problems.push(`Pieces in ${where} that are not in the pieces of that response: ${listed(badPieces, NONE, detail)}`);
    const badKeys = m.keys.filter((k) => !keySet.has(k));
    if (badKeys.length) problems.push(`Keys in ${where} that are not a ${keyWord}: ${listed(badKeys, keySet, detail)}`);
    if (repeated(m.keys).length || repeated(m.pieces).length) problems.push(`The same key or piece repeats within ${where}`);
    const nk = new Set(m.keys).size;
    const np = new Set(m.pieces).size;
    if (m.kind === 'whole' && !(nk === 1 && np === 1)) problems.push(`${where} is whole but has ${nk} key(s) and ${np} piece(s). whole has one key and one piece`);
    if (m.kind === 'split' && !(nk === 1 && np >= 2)) problems.push(`${where} is split but has ${nk} key(s) and ${np} piece(s). split has one key and two or more pieces`);
    if (m.kind === 'combined' && !(nk >= 2 && np === 1)) problems.push(`${where} is combined but has ${nk} key(s) and ${np} piece(s). combined has two or more keys and one piece`);
    if (m.kind !== 'candidate') {
      for (const k of m.keys) confirmedKeys.add(k);
      for (const p of m.pieces) confirmedPieces.add(p);
    }
  });
  const unmapped = res.unmappedPieces ?? [];
  const strayUnmapped = unmapped.filter((p) => !pieceSet.has(p));
  if (strayUnmapped.length) problems.push(`unmappedPieces that are not in the pieces of that response: ${listed(strayUnmapped, NONE, detail)}`);
  const mappedUnmapped = unmapped.filter((p) => confirmedPieces.has(p));
  if (mappedUnmapped.length) problems.push(`unmappedPieces that are also in a confirmed mapping: ${listed(mappedUnmapped, NONE, detail)}`);
  const missing = res.missingKeys ?? [];
  const strayMissing = missing.filter((k) => !keySet.has(k));
  if (strayMissing.length) problems.push(`missingKeys that are not a ${keyWord}: ${listed(strayMissing, keySet, detail)}`);
  const mappedMissing = missing.filter((k) => confirmedKeys.has(k));
  if (mappedMissing.length) problems.push(`missingKeys that are also in a confirmed mapping: ${listed(mappedMissing, keySet, detail)}`);
}

/** results 의 key 는 그 요청이 다룬 키(allowed)이고 겹치지 않는다. ours 는 AIC 가 보낸 키라 까닭에 이름을 적어도 되는 것이다. */
function checkResults(results: readonly KeyResult[] | undefined, allowed: readonly string[], ours: ReadonlySet<string>, where: string, problems: string[], detail: boolean): void {
  if (!results) return;
  const keys = results.map((r) => r.key);
  const twice = repeated(keys);
  if (twice.length) problems.push(`Keys in ${where} repeat: ${listed(twice, ours, detail)}`);
  const set = new Set(allowed);
  const stray = keys.filter((k) => !set.has(k));
  if (stray.length) problems.push(`Keys in ${where} that the request did not handle: ${listed(stray, ours, detail)}`);
}

/** 보고의 keys 는 그 표현에 보낸 적이 있는 키다(3.4절 report). 서버가 키를 지어내면 AIC 가 보낸 적 없는 글이 키로 남는다. */
function checkReports(reports: readonly Report[] | undefined, known: readonly string[], problems: string[], detail: boolean): void {
  const set = new Set(known);
  (reports ?? []).forEach((r, i) => {
    const stray = r.keys.filter((k) => !set.has(k));
    if (stray.length) problems.push(`Keys in reports[${i}] that were never sent to that representation: ${listed(stray, set, detail)}`);
  });
}

/** aic_describe 의 응답. 고른 버전은 보낸 protocols 가운데 하나이고, jobs 가 true 면 observe 도 true 다. */
export function checkDescribeRules(res: DescribeSuccess, offered: readonly string[], options: RuleOptions = {}): string[] {
  const problems: string[] = [];
  if (!offered.includes(res.protocol)) problems.push(`${options.detail ? `The chosen version ${res.protocol} is` : 'The chosen version is'} not in the protocols sent (${offered.join(', ')})`);
  if (res.support.jobs && !res.support.observe) problems.push('support.jobs is true but support.observe is not true. There must be a way to read the progress');
  return problems;
}

/** aic_send 의 응답. sent 는 보낸 꾸러미의 키다. */
export function checkSendRules(res: SendSuccess, sent: readonly string[], options: RuleOptions = {}): string[] {
  const problems: string[] = [];
  const detail = options.detail === true;
  checkShape(res, sent, 'key of the sent bundle', problems, detail);
  checkResults(res.results, sent, new Set(sent), 'results', problems, detail);
  return problems;
}

/**
 * aic_update 의 응답. known 은 그 표현에 보낸 적이 있는 키와 이번 꾸러미의 키, results 는 apply 와 remove 의 키다.
 * externalId 를 주면 응답의 representation.externalId 가 그것과 같아야 한다(link-tools.md 6절: 갱신은 그 표현을 바꾼다). 응답이 담아 온
 * 보고(conflict 의 그 사이 변화)의 키도 known 가운데 있어야 한다.
 */
export function checkUpdateRules(
  res: UpdateSuccess,
  req: { apply: readonly string[]; remove: readonly string[]; externalId?: string | null },
  known: readonly string[],
  options: RuleOptions = {},
): string[] {
  const problems: string[] = [];
  const detail = options.detail === true;
  if (req.externalId && res.representation && res.representation.externalId !== req.externalId) {
    problems.push(`The external id of the update response${detail ? ` ${res.representation.externalId}` : ''} differs from the external id ${req.externalId} of the updated representation`);
  }
  checkShape(res, known, 'key already sent to that representation', problems, detail);
  checkResults(res.results, [...req.apply, ...req.remove], new Set(known), 'results', problems, detail);
  checkReports(res.reports, known, problems, detail);
  return problems;
}

/** aic_observe 의 응답. known 은 그 표현에 보낸 적이 있는 키다. 보고의 키도 known 가운데 있어야 한다. */
export function checkObserveRules(res: ObserveSuccess, known: readonly string[], options: RuleOptions = {}): string[] {
  const problems: string[] = [];
  const detail = options.detail === true;
  checkShape(res, known, 'key already sent to that representation', problems, detail);
  checkResults(res.job?.results, known, new Set(known), 'job.results', problems, detail);
  checkReports(res.reports, known, problems, detail);
  return problems;
}

/**
 * AIC 가 보내는 aic_update 요청의 규칙(3.5절 끝). apply 와 remove 에 같은 키가 겹치지 않고, apply 는 꾸러미의 키, remove 는
 * 그 표현에 보낸 적이 있는 키이며, 한 목록 안에서도 겹치지 않는다. 어긋난 요청을 받은 서버는 INVALID_REQUEST 로 거절한다.
 */
export function checkUpdateRequest(req: Pick<UpdateInput, 'bundle' | 'apply' | 'remove'>, known: readonly string[]): string[] {
  const problems: string[] = [];
  const bundleKeys = new Set(req.bundle.sections.map((s) => s.key));
  const knownSet = new Set(known);
  for (const [name, list] of [['apply', req.apply], ['remove', req.remove]] as const) {
    const twice = repeated(list);
    if (twice.length) problems.push(`Keys repeat within ${name}: ${twice.join(', ')}`);
  }
  const both = req.apply.filter((k) => req.remove.includes(k));
  if (both.length) problems.push(`apply and remove have the same key: ${[...new Set(both)].join(', ')}`);
  const strayApply = req.apply.filter((k) => !bundleKeys.has(k));
  if (strayApply.length) problems.push(`${strayApply.join(', ')} in apply is not a key of the bundle`);
  const strayRemove = req.remove.filter((k) => !knownSet.has(k));
  if (strayRemove.length) problems.push(`${strayRemove.join(', ')} in remove was never sent to that representation`);
  return problems;
}
