// 제조사 점검(032 31.5절, link-tools.md 11절). 제조사가 자기 MCP 서버를 연결 정의에 적고 돌려, 도구 넷의 이름과 선언한 스키마, 버전 고르기,
// 보내기와 3.5절의 규칙, 같은 requestId, 관찰, 갱신과 틀린 expectedVersion 의 conflict, 밝힌 지원과 UNSUPPORTED, 오류 모양과 isError,
// costs, 메시지 표와 응답의 messageId 를 차례로 확인한다. 단계마다 통과, 실패, 건너뜀, 사람이 확인 가운데 하나와 까닭을 적는다.
// 점검의 논리(vendorCheck)는 도구를 부르는 것(VendorCaller)만 받고 연결 정의와 DB 를 모른다. 코어의 Engine 과 Links 를 쓰지 않는다.
// checkLink 는 코어와 같은 연결 정의 파일과 인증 정보 파일을 읽어 붙고, 출력에서 인증 값을 지운다. npm run check:link 와 aic check-link 가
// 이것을 부른다. 제조사의 자유 글은 출력에 그대로 보인다(읽는 것이 제조사 자신과 사람이다). 터미널 제어 글자만 지운다.
import { randomUUID } from 'node:crypto';
import { canonicalJson } from '@aic/protocol';
import {
  checkDescribeRules,
  checkObserveRules,
  checkSendRules,
  checkUpdateRules,
  costsOf,
  FORMAT,
  isLinkError,
  PROTOCOL,
  PROTOCOLS,
  REQUIRED_TOOLS,
  SUPPORT_LEVEL_TEXT,
  supportLevel,
  TOOLS,
  toolSchemas,
  type Bundle,
  type DescribeSuccess,
  type ObserveSuccess,
  type Support,
  type ToolName,
  type ToolOutputs,
} from '@aic/link-protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { z } from 'zod';
import { renderMessage } from '../../../manifest/src/index.ts';
import { bundleText } from './bundle.ts';
import { checkResponse, structuredOf, type Checked } from './check.ts';
import { defaultTransport, type CallOutcome, type TransportFactory } from './client.ts';
import { FileConnectionBook, FileSecretStore, isRelayConnection, mergeSecretValues, oauthForStorage, redactText, secretValuesOf, urlSecretValues, withoutOAuth, type Hidden } from './connections.ts';
import { relayCheck, type RelayCheckResult, type RelayTestCall } from './relay-check.ts';
import { DEFAULT_STORAGE } from '../store/routing.ts';
import { oauthUrlAllowed } from './oauth.ts';
import { readMessageTable, type MessageTableState } from './messages.ts';
import { PERSON_MARK, personFields } from './person.ts';
import { counted } from '../plural.ts';

// 서버를 부르는 것

/** tools/list 에 선언된 도구 하나. 스키마는 서버가 선언한 그대로다. */
export interface ListedTool {
  name: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
}

/** 점검이 서버를 부르는 것. tools/list 와 tools/call 만 한다. 시험은 메모리 안 연결로 만든 것을 준다. */
export interface VendorCaller {
  listTools(): Promise<{ kind: 'ok'; tools: ListedTool[] } | { kind: 'failed'; message: string }>;
  /** LinkClient.call 과 같은 모양의 결과. 응답은 검사하지 않은 원본이다. */
  call(tool: string, args: Record<string, unknown>): Promise<CallOutcome>;
  close(): Promise<void>;
}

function messageOf(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const text = e instanceof Error ? e.message : String(e);
  return typeof code === 'string' && !text.includes(code) ? `${text} (${code})` : text;
}

/** 검사하지 않고 받는다. 원문을 보고 공개 스키마와 선언한 스키마로 따로 검사한다. */
const RAW_RESULT = z.unknown();

/**
 * MCP 전송 하나로 붙는 VendorCaller. LinkClient 는 tools/list 를 하지 않으므로 같은 SDK Client 로 따로 붙는다. 한 연결로 목록과 호출을
 * 모두 해야 표준 입출력 서버의 상태(기억한 requestId, 작업)가 한 프로세스에 남는다. 결과의 종류는 LinkClient.call 과 같게 가른다.
 */
export function mcpCaller(open: () => Transport | Promise<Transport>, timeoutMs = 30_000): VendorCaller {
  let client: Promise<Client> | null = null;
  const connect = () =>
    (client ??= (async () => {
      const c = new Client({ name: 'aic-link-check', version: '0.1.0' });
      await c.connect(await open(), { timeout: timeoutMs });
      return c;
    })());
  return {
    async listTools() {
      let c: Client;
      try {
        c = await connect();
      } catch (e) {
        return { kind: 'failed', message: `Could not connect to the server: ${messageOf(e)}` };
      }
      try {
        const tools: ListedTool[] = [];
        let cursor: string | undefined;
        do {
          const page = await c.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
          tools.push(...page.tools);
          cursor = page.nextCursor;
        } while (cursor && tools.length < 1000);
        return { kind: 'ok', tools };
      } catch (e) {
        return { kind: 'failed', message: `tools/list failed: ${messageOf(e)}` };
      }
    },
    async call(tool, args) {
      let c: Client;
      try {
        c = await connect();
      } catch (e) {
        return { kind: 'not_sent', message: `Could not connect to the server: ${messageOf(e)}` };
      }
      try {
        const result = await c.request({ method: 'tools/call', params: { name: tool, arguments: args } }, RAW_RESULT, { timeout: timeoutMs });
        return { kind: 'response', result };
      } catch (e) {
        if (e instanceof McpError) {
          if (e.code === ErrorCode.RequestTimeout) return { kind: 'lost', message: `No response within ${timeoutMs}ms` };
          if (e.code === ErrorCode.ConnectionClosed) return { kind: 'lost', message: `The connection closed before a response: ${e.message}` };
          return { kind: 'rpc_error', code: e.code, message: e.message };
        }
        return { kind: 'lost', message: `Failed after sending: ${messageOf(e)}` };
      }
    },
    async close() {
      const c = client;
      client = null;
      await c?.then((x) => x.close()).catch(() => {});
    },
  };
}

// 점검

export type StepResult = 'pass' | 'fail' | 'skip' | 'manual';

/** 점검의 단계 하나. manual 은 서버를 다시 켜거나 사람이 도구에서 손봐야 해 자동으로 할 수 없는 것이고, 방법을 까닭에 적는다. */
export interface CheckStep {
  name: string;
  result: StepResult;
  reason: string;
}

export interface VendorCheckOptions {
  /** 쓰는 단계(보내기, 갱신)를 돌린다. 서버에 시험용 표현을 실제로 만든다(--yes). */
  write?: boolean;
  /** 연결의 메시지 표(readMessageTable). 빼면 표가 없는 연결이다. */
  table?: MessageTableState;
  /** 늦은 작업(accepted, running)을 관찰로 기다리는 시간과 간격. */
  jobWaitMs?: number;
  pollMs?: number;
}

/** 서버가 알 수 없는 프로토콜 버전. 버전 고르기와 UNSUPPORTED_PROTOCOL 을 볼 때 보낸다. */
export const CHECK_UNKNOWN_PROTOCOL = 'aic-link/0.0-aic-check';

/** 시험용 꾸러미의 제목. 서버의 사람이 보고 지워도 되는 것임을 알게 한다. */
export const CHECK_BUNDLE_TITLE = 'AIC check: test bundle, safe to delete';

/**
 * 쓰는 단계가 보내는 꾸러미의 round(보내기 0, 갱신 1, 틀린 expectedVersion 2, remove 3, 없는 표현 4, 사람이 고른 설정을 넣은 보내기 5,
 * 같은 requestId 에 다른 내용 9).
 */
const CHECK_ROUNDS = [0, 1, 2, 3, 4, 5, 9];

/** 시험용 꾸러미의 모양. 구간 수와 글의 길이다. short 면 구간 이름과 글을 짧게 한다. */
interface CheckShape {
  sections: number;
  short: boolean;
}

/** 큰 것부터 고르는 차례. 구간 수를 먼저 지키고(3.5절의 규칙을 더 많이 본다) 글을 줄인다. 마지막이 가장 작은 꾸러미다. */
const CHECK_SHAPES: readonly CheckShape[] = [3, 2, 1].flatMap((sections) => [false, true].map((short) => ({ sections, short })));

/** 시험용 꾸러미. 키는 s1 부터 차례로다. round 마다 글이 달라 같은 requestId 에 다른 내용과 갱신을 가른다. */
function checkBundle(id: string, shape: CheckShape, round: number): Bundle {
  return {
    format: FORMAT,
    bundleId: `aic-check-${id}`,
    title: CHECK_BUNDLE_TITLE,
    lang: 'en',
    basis: { id: `aic-check-${id}`, unconfirmed: false },
    sections: Array.from({ length: shape.sections }, (_, i) =>
      shape.short
        ? { key: `s${i + 1}`, label: `S${i + 1}`, text: `Test ${i + 1} r${round}` }
        : { key: `s${i + 1}`, label: `AIC check section ${i + 1}`, text: `Test text ${i + 1} (round ${round}) sent by the AIC vendor check. It can be deleted.` },
    ),
  };
}

/** 꾸러미의 바이트. AIC 의 실제 보내기(links.ts 의 bundleFor)와 같은 글(bundleText)로 잰다. */
function bundleBytes(b: Bundle): number {
  return Buffer.byteLength(bundleText(b), 'utf8');
}

/** 꾸러미가 서버가 밝힌 한도 안인가. AIC 의 실제 보내기와 같이 바이트(maxBundleBytes)와 구간 수(maxSections)를 모두 본다. */
function withinLimits(b: Bundle, limits: DescribeSuccess['limits']): boolean {
  return (limits?.maxBundleBytes === undefined || bundleBytes(b) <= limits.maxBundleBytes) && (limits?.maxSections === undefined || b.sections.length <= limits.maxSections);
}

/**
 * 서버의 limits 안에 드는 가장 큰 시험용 꾸러미의 모양(CHECK_SHAPES 의 차례). 쓰는 단계가 보내는 모든 round 가 들어야 한다. 가장 작은
 * 꾸러미(구간 하나, 짧은 글)도 들지 않으면 null 이다.
 */
function checkShapeFor(id: string, limits: DescribeSuccess['limits']): CheckShape | null {
  return CHECK_SHAPES.find((shape) => CHECK_ROUNDS.every((round) => withinLimits(checkBundle(id, shape, round), limits))) ?? null;
}

const ANNOTATIONS = new Set(['description', 'title', '$comment', 'examples']);
/** 이름마다 스키마를 적는 칸. 그 안의 키는 주석이 아니라 칸 이름이다(예: 꾸러미의 title). */
const SCHEMA_MAPS = new Set(['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas']);
/**
 * 순서에 뜻이 없는 목록 칸(JSON Schema 2020-12 의 required, enum, 목록인 type). 같은 값들이면 차례가 달라도 같은 스키마다. 바깥 SDK 가
 * 스키마를 다시 적으며 차례를 바꿀 수 있기 때문이다. prefixItems 처럼 자리에 뜻이 있는 목록은 여기에 넣지 않고 차례대로 견준다.
 */
const UNORDERED = new Set(['required', 'enum', 'type']);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 두 목록이 차례를 빼면 같은 값들인가. 값마다 정규 JSON 으로 견주므로 빠진 값, 더한 값, 값 종류의 변화(1 과 "1")는 다르다. */
function sameMembers(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  const x = a.map(canonicalJson).sort();
  const y = b.map(canonicalJson).sort();
  return x.every((v, i) => v === y[i]);
}

/**
 * 두 스키마가 처음 다른 곳. 사람이 읽는 주석 칸(description, title, $comment, examples)은 견주지 않는다. 같으면 null 이다. 제조사가 설명을
 * 자기 말로 바꿔도 되지만 검사하는 모양은 공개 스키마와 같아야 한다. AIC 는 공개 스키마로, MCP SDK 클라이언트는 선언한 스키마로 검사하기 때문이다.
 * required, enum, 목록인 type 은 차례를 보지 않는다(UNORDERED). 둘 다 목록일 때만 그렇고, 한쪽만 목록이면(type 의 "string" 과 ["string"])
 * 다르다.
 */
export function schemaDifference(want: unknown, got: unknown, at = '', inMap = false): string | null {
  const place = at || '(root)';
  if (Array.isArray(want) || Array.isArray(got)) {
    if (!Array.isArray(want) || !Array.isArray(got) || want.length !== got.length) return place;
    for (let i = 0; i < want.length; i += 1) {
      const d = schemaDifference(want[i], got[i], `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (isObject(want) && isObject(got)) {
    const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])].filter((k) => inMap || !ANNOTATIONS.has(k)).sort();
    for (const k of keys) {
      const where = at ? `${at}.${k}` : k;
      const [w, g] = [want[k], got[k]];
      if (!inMap && UNORDERED.has(k) && Array.isArray(w) && Array.isArray(g)) {
        if (!sameMembers(w, g)) return where;
        continue;
      }
      const d = schemaDifference(w, g, where, !inMap && SCHEMA_MAPS.has(k));
      if (d) return d;
    }
    return null;
  }
  return want === got ? null : place;
}

interface Asked {
  tool: ToolName;
  outcome: CallOutcome;
  /** 응답을 검사한 결과. 서버에 닿지 못했거나 응답이 없으면 null 이다. */
  checked: Checked<unknown> | null;
}

type Validate = (v: unknown) => { valid: boolean; errorMessage?: string };

/** 규칙 검사의 까닭에 제조사가 정한 글자(조각 id, 보내지 않은 키 같은 것)도 옮겨 적는다. 점검의 출력은 제조사 자신이 읽는다(link-tools.md 11절). */
const DETAIL = { detail: true } as const;

const validator = new AjvJsonSchemaValidator();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function successOf<T>(a: { checked: Checked<T> | null }): T | null {
  return a.checked?.kind === 'success' ? a.checked.value : null;
}

function codeOf(a: Asked): string | null {
  return a.checked?.kind === 'error' ? a.checked.value.error : null;
}

/** 한 호출에 일어난 일. 제조사의 글(message, JSON-RPC 오류 글)도 그대로 옮긴다. */
function said(a: Asked): string {
  const o = a.outcome;
  if (o.kind === 'not_sent') return `could not reach the server: ${o.message}`;
  if (o.kind === 'lost') return `there was no response: ${o.message}`;
  const c = a.checked!;
  if (c.kind === 'invalid') return `it returned a broken response: ${c.problems.join('. ')}${o.kind === 'rpc_error' ? ` (server message: ${o.message})` : ''}`;
  if (c.kind === 'error') return `it refused with error ${c.value.error}${c.value.message ? ` (server message: ${c.value.message})` : ''}`;
  const status = (c.value as { status?: unknown }).status;
  return typeof status === 'string' ? `it returned status ${status}` : 'it returned the success shape';
}

/** 밝힌 지원(what)의 호출이 UNSUPPORTED 로 거절되었으면 그것을 앞에 적는다. */
function saidFor(a: Asked, what: string): string {
  return codeOf(a) === 'UNSUPPORTED' ? `It stated ${what} but refused with UNSUPPORTED. This differs from the stated support` : said(a);
}

/** 오류로 보이는 응답. 오류 모양이거나 isError 가 true 이거나 도구의 결과 대신 JSON-RPC 오류가 온 것이다. */
function looksLikeError(a: Asked): boolean {
  if (a.outcome.kind === 'rpc_error') return true;
  if (a.outcome.kind !== 'response') return false;
  const r = a.outcome.result as { isError?: unknown } | null;
  return (isObject(r) && r.isError === true) || isLinkError(structuredOf(a.outcome));
}

/** 응답 안의 메시지 id 들. 오류 모양과 성공 모양의 칸, 키 결과, 관찰의 job 과 그 결과에 있다(032 31.3절 "응답의 칸"). */
function messageIdsOf(tool: ToolName, content: unknown): Array<{ where: string; id: unknown; values: unknown }> {
  const out: Array<{ where: string; id: unknown; values: unknown }> = [];
  const take = (o: unknown, where: string) => {
    if (isObject(o) && o.messageId !== undefined) out.push({ where, id: o.messageId, values: o.messageValues });
  };
  const results = (list: unknown, where: string) => {
    if (Array.isArray(list)) list.forEach((r, i) => take(r, `${where}[${i}]`));
  };
  if (!isObject(content)) return out;
  take(content, tool);
  results(content.results, `results of ${tool}`);
  if (isObject(content.job)) {
    take(content.job, `job of ${tool}`);
    results(content.job.results, `job.results of ${tool}`);
  }
  return out;
}

function supportText(s: Support): string {
  const on = (['update', 'observe', 'conditionalUpdate', 'remove', 'jobs', 'idempotentRequests'] as const).filter((k) => s[k] === true);
  return on.length ? on.join(', ') : 'none';
}

/**
 * 서버 하나를 점검한다. write 가 없으면 tools/list 와 aic_describe 만 본다. write 면 시험용 꾸러미를 실제로 보내 표현을 만들고 갱신한다.
 * 서버가 support 에서 밝히지 않은 것은 건너뛰고 그렇게 적는다. 던지지 않는다.
 */
export async function vendorCheck(caller: VendorCaller, options: VendorCheckOptions = {}): Promise<CheckStep[]> {
  const steps: CheckStep[] = [];
  const add = (name: string, result: StepResult, reason: string) => {
    steps.push({ name, result, reason });
  };
  const verdict = (name: string, problems: string[], passReason: string, notes: string[] = []) => {
    if (problems.length) add(name, 'fail', [...problems, ...notes].join('. '));
    else add(name, 'pass', [passReason, ...notes].filter((x) => x !== '').join('. '));
  };
  const asked: Asked[] = [];
  /** 서버가 선언한 출력 스키마의 검사기. MCP SDK 클라이언트의 자동 검사와 같은 것이다. */
  const declared = new Map<string, Validate>();
  const id = randomUUID().slice(0, 8);
  const jobWaitMs = options.jobWaitMs ?? 60_000;
  const pollMs = options.pollMs ?? 1000;
  const table: MessageTableState = options.table ?? { kind: 'none' };

  async function ask<K extends ToolName>(tool: K, args: Record<string, unknown>, rules: (v: ToolOutputs[K]) => string[]) {
    const outcome = await caller.call(tool, args);
    let checked: Checked<ToolOutputs[K]> | null = null;
    if (outcome.kind === 'response' || outcome.kind === 'rpc_error') {
      checked = checkResponse(tool, outcome, rules);
      const sdk = declared.get(tool);
      const content = structuredOf(outcome);
      if (sdk && content !== undefined && content !== null) {
        const r = sdk(content);
        if (!r.valid) {
          const p = `Does not match the automatic check of the MCP SDK client (the output schema the server declared): ${r.errorMessage ?? 'reason unknown'}`;
          checked = { kind: 'invalid', problems: [...(checked.kind === 'invalid' ? checked.problems : []), p] };
        }
      }
    }
    const a = { tool, outcome, checked };
    asked.push(a);
    return a;
  }

  // 1. 도구 목록과 선언한 스키마
  const listed = await caller.listTools();
  if (listed.kind === 'failed') {
    add('Connection and tool list', 'fail', listed.message);
    return steps;
  }
  const names = listed.tools.map((t) => t.name);
  {
    const problems: string[] = [];
    const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
    if (twice.length) problems.push(`More than one tool has the same name: ${twice.join(', ')}`);
    for (const t of REQUIRED_TOOLS) if (!names.includes(t)) problems.push(`Required ${t} is missing`);
    for (const t of TOOLS) {
      const tool = listed.tools.find((x) => x.name === t);
      if (!tool) continue;
      const want = toolSchemas(t);
      const inDiff = schemaDifference(want.inputSchema, tool.inputSchema);
      if (inDiff) problems.push(`The input schema of ${t} differs from the public schema (first difference: ${inDiff})`);
      if (tool.outputSchema === undefined) {
        problems.push(`${t} did not declare an output schema. The four tools declare a oneOf of the success shape and the error shape (section 2, item 3)`);
        continue;
      }
      const outDiff = schemaDifference(want.outputSchema, tool.outputSchema);
      if (outDiff) problems.push(`The output schema of ${t} differs from the public schema (first difference: ${outDiff})`);
      try {
        declared.set(t, validator.getValidator(tool.outputSchema as Record<string, unknown>) as Validate);
      } catch (e) {
        problems.push(`The checker could not read the output schema of ${t}: ${messageOf(e)}`);
      }
    }
    const present = TOOLS.filter((t) => names.includes(t));
    verdict('Tool list and declared schemas', problems, `${present.join(', ')} are present, and the declared input and output schemas match the public schema (${PROTOCOL})`);
  }

  // 2. 설명
  const d = await ask('aic_describe', { protocols: [...PROTOCOLS] }, (v) => checkDescribeRules(v, PROTOCOLS, DETAIL));
  const desc: DescribeSuccess | null = successOf(d);
  {
    const name = 'Description (aic_describe)';
    if (!desc || d.checked?.kind !== 'success') add(name, 'fail', said(d));
    else {
      const problems: string[] = [];
      const notes: string[] = [];
      if (!desc.formats.includes(FORMAT)) problems.push(`formats does not include ${FORMAT}. AIC sends only this format`);
      if (desc.support.update && !names.includes('aic_update')) problems.push('support.update is true but tools/list has no aic_update');
      if (desc.support.observe && !names.includes('aic_observe')) problems.push('support.observe is true but tools/list has no aic_observe');
      if (!desc.support.update && names.includes('aic_update')) notes.push('aic_update is in the list but support.update is false, so AIC does not call it');
      if (!desc.support.observe && names.includes('aic_observe')) notes.push('aic_observe is in the list but support.observe is false, so AIC does not call it');
      const unknown = d.checked.unknownFields;
      if (unknown.length) notes.push(`Fields AIC does not know, ${unknown.join(', ')}, stay only in the record and do not reach the AI`);
      verdict(name, problems, `Chose ${desc.protocol}. Stated support: ${supportText(desc.support)}. Level AIC shows: ${SUPPORT_LEVEL_TEXT[supportLevel(desc.support)]}`, notes);
    }
  }

  // 3. 버전 고르기와 UNSUPPORTED_PROTOCOL
  {
    const mixed = [CHECK_UNKNOWN_PROTOCOL, ...PROTOCOLS];
    const both = await ask('aic_describe', { protocols: mixed }, (v) => checkDescribeRules(v, mixed, DETAIL));
    const none = await ask('aic_describe', { protocols: [CHECK_UNKNOWN_PROTOCOL] }, (v) => checkDescribeRules(v, [CHECK_UNKNOWN_PROTOCOL], DETAIL));
    const problems: string[] = [];
    const b = successOf(both);
    if (!b) problems.push(`When sent a version AIC knows together with the unknown version ${CHECK_UNKNOWN_PROTOCOL}, ${said(both)}`);
    else if (!PROTOCOLS.includes(b.protocol)) problems.push(`Sent ${mixed.join(', ')} but it chose ${b.protocol}. It should choose the highest one the server also knows`);
    if (codeOf(none) !== 'UNSUPPORTED_PROTOCOL') problems.push(`When sent only the unknown version ${CHECK_UNKNOWN_PROTOCOL}, it should be UNSUPPORTED_PROTOCOL, but ${said(none)}`);
    verdict('Version choice and UNSUPPORTED_PROTOCOL', problems, `Sent mixed with an unknown version, it chooses ${b?.protocol}, and sent only unknown versions, it refuses with UNSUPPORTED_PROTOCOL`);
  }

  // 4. 비용
  {
    const name = 'Costs (costs)';
    if (!desc) add(name, 'skip', 'Skipped because the description could not be read');
    else if (!desc.costs) {
      add(name, 'pass', 'There is no costs field. AIC treats send and update as unknown, and the AI confirms with the person before sending. It helps to state whether it uses money or credits');
    } else {
      const c = costsOf(desc);
      add(name, 'pass', `send ${c.send}, update ${c.update}${desc.costs.update === undefined && desc.support.update ? ' (update is not stated, so it is treated as unknown)' : ''}`);
    }
  }

  // 사람이 고르는 설정(032 32절, link-tools.md 4절). 표시가 붙은 칸이 첫 버전이 지원하는 모양인지 본다.
  {
    const name = `Settings the person chooses (${PERSON_MARK})`;
    const p = desc ? personFields(desc.options, true) : null;
    if (!desc || !p) add(name, 'skip', 'Skipped because the description could not be read');
    else if (p.marked.length === 0 && p.problems.length === 0) add(name, 'skip', `No field in options has ${PERSON_MARK}. The AI decides all options`);
    else {
      const fields = p.fields.map((f) => `${f.name} (${counted(f.values.length, 'choice key')}${Object.keys(f.labels).length ? `, ${counted(Object.keys(f.labels).length, 'name')}` : ''})`);
      verdict(
        name,
        p.problems,
        `${fields.join(', ')} have the shape of fields the person chooses. AIC puts in options only the values the person chose on the external connection screen, sends without a field that was not chosen, and does not send if the AI put that field in`,
        p.notes,
      );
    }
  }

  // 5. 메시지 표
  {
    const name = 'Message table';
    if (table.kind === 'none') add(name, 'skip', 'The connection definition has no messages. Without a table, the server\'s messages do not reach the AI; only the error code and status do');
    else if (table.kind === 'invalid') add(name, 'fail', `The table did not pass the check, so none of it is used: ${table.problems.join('. ')}`);
    else add(name, 'pass', `Version ${table.version}, ${counted(table.count, 'message')} passed the check`);
  }

  // 6. 쓰는 단계
  let probeProblem: string | null = null;
  if (!options.write) {
    add('Write steps', 'skip', 'Without --yes, send, same requestId, observe, update, wrong expectedVersion, remove and UNSUPPORTED were not run. With --yes, a test representation is actually made on the server');
  } else if (!desc) {
    add('Write steps', 'skip', 'Not run because the description could not be read');
  } else {
    probeProblem = await writeSteps(desc);
  }

  async function writeSteps(desc: DescribeSuccess): Promise<string | null> {
    const support = desc.support;
    const protocol = desc.protocol;
    // 시험용 꾸러미는 서버가 밝힌 limits 안에 들게 한다. AIC 의 실제 보내기도 한도를 넘는 꾸러미는 보내지 않으므로, 넘는 꾸러미의 거절
    // (TOO_LARGE)은 서버의 잘못이 아니다. 가장 작은 꾸러미도 들지 않으면 실패가 아니라 이 한도로는 점검할 수 없다고 적고 건너뛴다.
    const shape = checkShapeFor(id, desc.limits);
    if (!shape) {
      const smallest = bundleBytes(checkBundle(id, CHECK_SHAPES[CHECK_SHAPES.length - 1], 0));
      add(
        'Write steps',
        'skip',
        `Cannot check with these limits. Even the smallest test bundle (1 section, ${smallest} bytes) is over the limits the server stated (maxBundleBytes ${desc.limits?.maxBundleBytes ?? 'none'}, maxSections ${desc.limits?.maxSections ?? 'none'}). AIC also does not send a bundle over the limits. Send, same requestId, observe, update, wrong expectedVersion, remove and UNSUPPORTED were not run`,
      );
      return null;
    }
    const bundleOf = (round: number): Bundle => checkBundle(id, shape, round);
    const keys = bundleOf(0).sections.map((s) => s.key);
    const shrunk = shape.sections < 3 || shape.short;
    /** 만든 시험용 표현과 마지막으로 안 version. */
    let rep: { externalId: string; version: string | null } | null = null;
    const noRep = 'Skipped because the send did not make a representation';

    /** 늦은 작업을 관찰로 기다린다. 끝난 관찰이나 문제 하나를 돌려준다. */
    const waitJob = async (externalId: string, job: string): Promise<{ value: ObserveSuccess } | { problem: string }> => {
      if (!support.observe) return { problem: `Job ${job} has to be waited for by observing, but support.observe is false. If jobs is true, observe is also true (section 3.5)` };
      const until = Date.now() + jobWaitMs;
      for (;;) {
        const o = await ask('aic_observe', { protocol, externalId, job }, (v) => checkObserveRules(v, keys, DETAIL));
        const v = successOf(o);
        if (!v) return { problem: `While observing job ${job}, ${said(o)}` };
        if (!v.job) return { problem: `Observed job ${job} but the response has no job` };
        if (v.job.status !== 'accepted' && v.job.status !== 'running') return { value: v };
        if (Date.now() >= until) return { problem: `Job ${job} did not end within ${jobWaitMs}ms (last status ${v.job.status})` };
        await sleep(pollMs);
      }
    };

    // 보내기와 3.5절의 규칙
    const sendArgs = { protocol, requestId: `aic-check-${id}-send`, bundle: bundleOf(0) };
    const s = await ask('aic_send', sendArgs, (v) => checkSendRules(v, keys, DETAIL));
    const sv = successOf(s);
    const running = sv !== null && (sv.status === 'accepted' || sv.status === 'running');
    /** 첫 보내기가 끝났는가. 바로 끝났거나 기다린 작업이 끝났다. 끝난 뒤 같은 요청은 이때만 본다. */
    let finished = sv !== null && !running;
    // 진행 중인 같은 요청. 첫 보내기가 아직 진행 중일 때, 기다리기 전에 같은 요청을 한 번 더 보낸다(2절 6번 "같은 job 으로 진행 상태").
    const inProgress = running && support.idempotentRequests ? await ask('aic_send', sendArgs, (v) => checkSendRules(v, keys, DETAIL)) : null;
    {
      const problems: string[] = [];
      const notes: string[] = [];
      if (!sv) problems.push(said(s));
      else if (sv.status === 'failed') problems.push('It did not make a representation, with status failed. The check needs a representation to continue');
      else if (sv.status === 'accepted' || sv.status === 'running') {
        if (!support.jobs) problems.push(`support.jobs was not stated, but it returned ${sv.status}`);
        const externalId = sv.representation!.externalId;
        const w = await waitJob(externalId, sv.job!);
        if ('problem' in w) problems.push(w.problem);
        else {
          finished = true;
          if (w.value.job!.status === 'done' || w.value.job!.status === 'partial') {
            rep = { externalId, version: w.value.version ?? null };
            notes.push(`Job ${sv.job} ended as ${w.value.job!.status}`);
          } else problems.push(`Job ${sv.job} ended as ${w.value.job!.status} and did not make a representation`);
        }
      } else {
        rep = { externalId: sv.representation!.externalId, version: sv.version ?? null };
        notes.push(`status ${sv.status}, ${counted(sv.pieces?.length ?? 0, 'piece')}, ${counted(sv.mapping?.length ?? 0, 'mapping')}`);
        if (sv.status === 'partial') notes.push('Some keys were not applied because it is partial');
      }
      if (shrunk) {
        notes.push(`To fit the server's limits (maxBundleBytes ${desc.limits?.maxBundleBytes ?? 'none'}, maxSections ${desc.limits?.maxSections ?? 'none'}), the test bundle was reduced to ${counted(shape.sections, 'section')}${shape.short ? ', short text' : ''} (${bundleBytes(bundleOf(0))} bytes) and sent`);
      }
      const made = rep as { externalId: string } | null;
      verdict('Send (aic_send) and the rules of section 3.5', problems, made ? `Made representation ${made.externalId}. It is a test one titled "${CHECK_BUNDLE_TITLE}", so it can be deleted` : '', notes);
    }

    // 진행 중인 같은 요청
    {
      const name = 'Same request in progress (same content with the same requestId)';
      if (!sv) add(name, 'skip', 'Skipped because the send did not return the success shape');
      else if (!support.idempotentRequests) add(name, 'skip', 'support.idempotentRequests is false. If AIC loses a response, it does not send again and checks with aic_observe');
      else if (!inProgress) add(name, 'skip', `The first send ended right away with status ${sv.status}, so there was no request in progress. This is seen only on servers that return accepted or running`);
      else {
        const av = successOf(inProgress);
        const first = sv.representation?.externalId;
        if (!av) add(name, 'fail', said(inProgress));
        else if (av.representation?.externalId !== first) {
          add(name, 'fail', `It returned ${av.representation?.externalId ?? '(none)'} instead of the first representation ${first ?? '(none)'} (status ${av.status}). It seems to have received the same request twice and made one more representation. For the same request in progress, return the progress with the job of the first request (section 2, item 6)`);
        } else if (av.job !== undefined && av.job !== sv.job) {
          add(name, 'fail', `It returned job ${av.job} instead of job ${sv.job} in progress (status ${av.status}). It seems to have made one more job for the same request. Return the progress with the job of the first request (section 2, item 6)`);
        } else if (av.status === 'accepted' || av.status === 'running') {
          add(name, 'pass', `For the same request sent again while in progress, it returned the same job ${sv.job} and the same representation ${first} (status ${av.status})`);
        } else add(name, 'pass', `The job ended while sending again, and it returned the same representation ${first} and status ${av.status}`);
      }
    }

    // 끝난 뒤 같은 요청
    {
      const name = 'Same request after it ended (same content with the same requestId)';
      if (!sv) add(name, 'skip', 'Skipped because the send did not return the success shape');
      else if (!support.idempotentRequests) add(name, 'skip', 'support.idempotentRequests is false. If AIC loses a response, it does not send again and checks with aic_observe');
      else if (!finished) add(name, 'skip', `Skipped because job ${sv.job ?? ''} of the first send did not end`);
      else {
        const again = await ask('aic_send', sendArgs, (v) => checkSendRules(v, keys, DETAIL));
        const av = successOf(again);
        const first = sv.representation?.externalId;
        if (!av) add(name, 'fail', said(again));
        else if (av.representation?.externalId !== first) {
          add(name, 'fail', `It returned a representation ${av.representation?.externalId ?? '(none)'} different from the first. It seems to have applied the same request twice. Return the first result (section 2, item 6)`);
        } else add(name, 'pass', `For the same request sent again after the first request ended, it returned the same representation ${first ?? '(none)'} as the first (status ${av.status})`);
      }
    }

    // 같은 requestId 에 다른 내용
    {
      const name = 'Different content with the same requestId';
      if (!sv) add(name, 'skip', 'Skipped because the send did not return the success shape');
      else if (!support.idempotentRequests) add(name, 'skip', 'support.idempotentRequests is false, so the server cannot be assumed to remember requestId. Sending different content could make one more representation, so it was not sent');
      else {
        const changed = await ask('aic_send', { ...sendArgs, bundle: bundleOf(9) }, (v) => checkSendRules(v, keys, DETAIL));
        if (codeOf(changed) === 'INVALID_REQUEST') add(name, 'pass', 'It refused with INVALID_REQUEST');
        else if (successOf(changed)) {
          const other = successOf(changed)?.representation?.externalId;
          add(name, 'fail', `It accepted different content with the same requestId. It should refuse with INVALID_REQUEST (section 2, item 6)${other ? `. One more test representation ${other} may have been made` : ''}`);
        } else add(name, 'fail', `It should be INVALID_REQUEST, but ${said(changed)}`);
      }
    }

    // 관찰
    {
      const name = 'Observe (aic_observe)';
      if (!support.observe) add(name, 'skip', 'support.observe is false');
      else if (!rep) add(name, 'skip', noRep);
      else {
        const r: { externalId: string; version: string | null } = rep;
        const o1 = await ask('aic_observe', { protocol, externalId: r.externalId, since: null }, (v) => checkObserveRules(v, keys, DETAIL));
        const o2 = await ask('aic_observe', { protocol, externalId: r.externalId, since: null }, (v) => checkObserveRules(v, keys, DETAIL));
        const v1 = successOf(o1);
        const v2 = successOf(o2);
        const problems: string[] = [];
        const notes: string[] = [];
        if (!v1) problems.push(saidFor(o1, 'support.observe'));
        else if (v1.created === false) problems.push('It is the representation of a finished send, but created is false');
        if (v1 && !v2) problems.push(`On the second observation, ${saidFor(o2, 'support.observe')}`);
        // 같은 보고 id 는 같은 내용이다(3.2절). 한 관찰 안과 두 관찰 사이를 본다.
        const seen = new Map<string, string>();
        for (const rp of [...(v1?.reports ?? []), ...(v2?.reports ?? [])]) {
          const body = canonicalJson(rp);
          const before = seen.get(rp.id);
          if (before !== undefined && before !== body) problems.push(`Report ${rp.id} has different content with the same id. Do not change the content of the same id (section 3.2)`);
          seen.set(rp.id, body);
        }
        if (v1?.version && r.version && v1.version !== r.version) notes.push(`version ${v1.version} differs from ${r.version} in the send response. Check who edited it in the meantime`);
        r.version = v2?.version ?? v1?.version ?? r.version;
        verdict(name, [...new Set(problems)], v1 ? `version ${v1.version ?? '(none)'}, ${counted(v1.pieces?.length ?? 0, 'piece')}, ${counted(v1.mapping?.length ?? 0, 'mapping')}, ${counted(v1.reports.length, 'report')}, coverage.complete ${v1.coverage.complete}` : '', notes);
      }
    }

    // 갱신
    {
      const name = 'Update (aic_update)';
      if (!support.update) add(name, 'skip', 'support.update is false');
      else if (!rep) add(name, 'skip', noRep);
      else {
        const r: { externalId: string; version: string | null } = rep;
        const apply = [keys[0]];
        const args = { protocol, requestId: `aic-check-${id}-update`, externalId: r.externalId, expectedVersion: r.version, bundle: bundleOf(1), apply, remove: [] };
        const u = await ask('aic_update', args, (v) => checkUpdateRules(v, { apply, remove: [], externalId: r.externalId }, keys, DETAIL));
        const uv = successOf(u);
        const problems: string[] = [];
        const notes: string[] = [];
        if (r.version === null) notes.push('The version is unknown, so expectedVersion was sent as null (applied without the check)');
        if (!uv) problems.push(saidFor(u, 'support.update'));
        else {
          let status: string = uv.status;
          let version = uv.version;
          if (status === 'accepted' || status === 'running') {
            if (!support.jobs) problems.push(`support.jobs was not stated, but it returned ${status}`);
            const w = await waitJob(r.externalId, uv.job!);
            if ('problem' in w) problems.push(w.problem);
            else {
              status = w.value.job!.status;
              version = w.value.version;
            }
          }
          if (status === 'done' || status === 'partial') {
            if (version !== undefined && r.version !== null && version === r.version) problems.push(`Changed key ${apply[0]} but version stayed ${version}. When the representation changes, version changes (section 2, item 7)`);
            notes.unshift(`Changed key ${apply[0]}: status ${status}, version ${version ?? '(none)'}`);
            r.version = version ?? r.version;
          } else if (status === 'conflict') problems.push(`Sent the current version ${r.version} as expectedVersion but got conflict`);
          else if (problems.length === 0) problems.push(`It applied nothing, with status ${status}`);
        }
        verdict(name, problems, '', notes);
      }
    }

    // 틀린 expectedVersion 의 conflict
    {
      const name = 'conflict for a wrong expectedVersion';
      if (!support.update) add(name, 'skip', 'support.update is false');
      else if (!support.conditionalUpdate) add(name, 'skip', 'support.conditionalUpdate is false. AIC records updates to this server as "unguarded update"');
      else if (!rep) add(name, 'skip', noRep);
      else {
        const r: { externalId: string; version: string | null } = rep;
        const apply = [keys[0]];
        const wrong = `aic-check-wrong-version-${id}`;
        const args = { protocol, requestId: `aic-check-${id}-conflict`, externalId: r.externalId, expectedVersion: wrong, bundle: bundleOf(2), apply, remove: [] };
        const c = await ask('aic_update', args, (v) => checkUpdateRules(v, { apply, remove: [], externalId: r.externalId }, keys, DETAIL));
        const cv = successOf(c);
        const problems: string[] = [];
        let passReason = '';
        if (!cv) problems.push(saidFor(c, 'support.conditionalUpdate'));
        else if (cv.status === 'conflict') {
          if (r.version !== null && cv.version !== r.version) problems.push(`The conflict version ${cv.version} differs from the current version ${r.version}`);
          passReason = `For a wrong expectedVersion, it applied nothing and returned conflict and the current version ${cv.version} (${counted(cv.reports?.length ?? 0, 'report')})`;
        } else if (cv.status === 'accepted' || cv.status === 'running') {
          const w = await waitJob(r.externalId, cv.job!);
          if ('problem' in w) problems.push(w.problem);
          else if (w.value.job!.status === 'conflict') passReason = 'A queued job ended with conflict when it actually started';
          else {
            problems.push(`support.conditionalUpdate is true, but the job with a wrong expectedVersion ended as ${w.value.job!.status}. It should apply nothing and end with conflict (section 6)`);
            r.version = w.value.version ?? r.version;
          }
        } else {
          problems.push(`support.conditionalUpdate is true, but for a wrong expectedVersion it returned status ${cv.status}. It should apply nothing and return conflict (section 6)`);
          r.version = cv.version ?? r.version;
        }
        verdict(name, problems, passReason);
      }
    }

    // 밝힌 지원과 UNSUPPORTED(remove)
    {
      const name = 'Stated support and UNSUPPORTED (remove)';
      if (!support.update) add(name, 'skip', 'support.update is false, so remove of aic_update cannot be checked');
      else if (!rep) add(name, 'skip', noRep);
      else {
        const r: { externalId: string; version: string | null } = rep;
        const key = keys[keys.length - 1];
        const args = { protocol, requestId: `aic-check-${id}-remove`, externalId: r.externalId, expectedVersion: r.version, bundle: bundleOf(3), apply: [], remove: [key] };
        const x = await ask('aic_update', args, (v) => checkUpdateRules(v, { apply: [], remove: [key], externalId: r.externalId }, keys, DETAIL));
        const xv = successOf(x);
        if (support.remove) {
          const problems: string[] = [];
          if (!xv) problems.push(saidFor(x, 'support.remove'));
          else {
            let status: string = xv.status;
            let mapping = xv.mapping;
            if (status === 'accepted' || status === 'running') {
              const w = await waitJob(r.externalId, xv.job!);
              if ('problem' in w) problems.push(w.problem);
              else {
                status = w.value.job!.status;
                mapping = w.value.mapping;
              }
            }
            if (status === 'done' || status === 'partial') {
              if ((mapping ?? []).some((m) => m.kind !== 'candidate' && m.keys.includes(key))) problems.push(`Removed key ${key} remains in the mapping of the response`);
            } else if (problems.length === 0) problems.push(`support.remove is true, but remove ended with status ${status}`);
          }
          verdict(name, problems, `support.remove is true and key ${key} was removed`);
        } else if (codeOf(x) === 'UNSUPPORTED') add(name, 'pass', 'support.remove was not stated and remove was refused with UNSUPPORTED');
        else if (xv) add(name, 'fail', `support.remove was not stated, but remove was accepted (status ${xv.status}). A feature that is not supported is refused with UNSUPPORTED (section 7)`);
        else add(name, 'fail', `support.remove was not stated, so it should be UNSUPPORTED, but ${said(x)}`);
      }
    }

    // 사람이 고른 설정을 넣은 보내기(032 32절). 고르지 않은 것(칸 없이)의 보내기는 앞의 보내기 단계가 보았다. 사람이 고르는 칸마다 첫 선택
    // 키를 넣어 새 시험용 표현 하나를 만들고, 서버가 받는지 본다.
    {
      const name = 'Send with settings the person chose';
      const fields = personFields(desc.options, true).fields;
      if (fields.length === 0) add(name, 'skip', 'There are no fields the person chooses');
      else {
        const options = Object.fromEntries(fields.map((f) => [f.name, f.values[0]]));
        const given = Object.entries(options).map(([k, v]) => `${k}=${v}`).join(', ');
        const args = { protocol, requestId: `aic-check-${id}-person`, bundle: bundleOf(5), options };
        const ps = await ask('aic_send', args, (v) => checkSendRules(v, keys, DETAIL));
        const pv = successOf(ps);
        if (!pv) add(name, 'fail', `Sent with ${given} in options and ${said(ps)}. AIC puts the values the person chose into options as they are`);
        else if (pv.status === 'failed') add(name, 'fail', `Sent with ${given} in options, and it did not make a representation, with status failed`);
        else add(name, 'pass', `It accepted a send with ${given} in options (status ${pv.status}${pv.representation ? `, test representation ${pv.representation.externalId}` : ''}). That representation can also be deleted`);
      }
    }

    // 없는 표현에 NOT_FOUND. 오류 모양 단계가 함께 본다.
    const missing = `aic-check-missing-${id}`;
    let probe: Asked | null = null;
    if (support.observe) probe = await ask('aic_observe', { protocol, externalId: missing, since: null }, (v) => checkObserveRules(v, [], DETAIL));
    else if (support.update) {
      const apply = [keys[0]];
      const args = { protocol, requestId: `aic-check-${id}-missing`, externalId: missing, expectedVersion: null, bundle: bundleOf(4), apply, remove: [] };
      probe = await ask('aic_update', args, (v) => checkUpdateRules(v, { apply, remove: [], externalId: missing }, keys, DETAIL));
    }
    return probe && codeOf(probe) !== 'NOT_FOUND' ? `Calling ${probe.tool} with a missing externalId ${missing} should give NOT_FOUND, but ${said(probe)}` : null;
  }

  // 7. 오류 모양과 isError. 점검 동안 받은 오류 응답을 모두 본다.
  {
    const name = 'Error shape and isError';
    const errors = asked.filter(looksLikeError);
    const problems = [...new Set(errors.filter((a) => a.checked?.kind !== 'error').map((a) => `${a.tool}: ${said(a)}`))];
    if (probeProblem) problems.push(probeProblem);
    if (errors.length === 0 && problems.length === 0) add(name, 'skip', 'Got no error response');
    else {
      const codes = [...new Set(errors.map(codeOf).filter((c) => c !== null))];
      verdict(name, problems, `All ${errors.length} error responses (${codes.join(', ')}) came with isError: true and the error shape of the public schema`);
    }
  }

  // 8. 응답의 messageId
  {
    const name = 'messageId in responses';
    const found = asked.flatMap((a) => messageIdsOf(a.tool, structuredOf(a.outcome)));
    if (found.length === 0) add(name, 'skip', 'No response had a messageId');
    else {
      const usable = table.kind === 'ok' ? table.table : null;
      const problems = new Set<string>();
      for (const f of found) {
        const r = renderMessage(usable, f.id, f.values);
        if (r.ok) continue;
        if (r.why === 'malformed_id') problems.add(`${f.where}: messageId does not have the shape of a message id (^[a-z][a-z0-9_]{0,63}$)`);
        else if (r.why === 'bad_values') problems.add(`${f.where}: messageValues of ${String(f.id)} do not match the values in the table (missing, extra, or wrong kind)`);
        else if (usable) problems.add(`${f.where}: ${String(f.id)} is not in the message table`);
        else problems.add(`${f.where}: sent ${String(f.id)} but there is no usable message table (${table.kind === 'none' ? 'the connection definition has no messages' : 'the table did not pass the check'})`);
      }
      verdict(name, [...problems], `All ${found.length} messageIds were turned into text by the message table`);
    }
  }

  // 9. 사람이 확인하는 것
  if (desc) {
    const s = desc.support;
    if (s.idempotentRequests) {
      add('Same requestId after restarting the server', 'manual', 'After restarting the server, send aic_send again with the same content as a requestId received before the restart, and check that it returns the same externalId as the first time (section 2, item 6, 24 hours)');
    } else add('Same requestId after restarting the server', 'skip', 'support.idempotentRequests is false');
    if (s.update && s.conditionalUpdate && s.jobs) {
      add('Run-time check of a queued update', 'manual', 'While an update is queued as accepted, have the person edit the representation in the tool, then check with job.status of aic_observe that the job ends with conflict (section 6)');
    } else add('Run-time check of a queued update', 'skip', 'Not all of update, conditionalUpdate and jobs in support are true');
    if (s.observe) {
      add('Report ids and the link between basedOn and after', 'manual', 'Have the person edit the test representation in the tool twice, call aic_observe twice, and check that the same change comes with the same report id and the same content, and that the after of the earlier report links to the basedOn of the next report (section 3.2)');
    } else add('Report ids and the link between basedOn and after', 'skip', 'support.observe is false');
  }
  return steps;
}

// 출력

const MARK: Readonly<Record<StepResult, string>> = { pass: 'pass', fail: 'fail', skip: 'skip', manual: 'check by person' };

/**
 * 터미널에 그대로 내면 안 되는 글자를 지운다. ESC 로 시작하는 제어 열(CSI, OSC), 그 밖의 제어 글자(줄바꿈 포함), 글의 방향을 바꾸는
 * 글자다. 줄바꿈도 빈칸으로 바꿔 서버의 글이 점검의 다른 줄처럼 보이지 않게 한다.
 */
export function terminalSafe(text: string): string {
  return String(text)
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[‎‏‪-‮⁦-⁩]/g, '');
}

/** 단계마다 한 줄과 끝의 셈 한 줄. 제어 글자를 지운 뒤 알려진 비밀값을 지운다. */
export function checkLines(steps: readonly CheckStep[], hidden: Hidden = []): string[] {
  const line = (s: string) => redactText(terminalSafe(s), hidden);
  const out = steps.map((s) => line(`[${MARK[s.result]}] ${s.name}: ${s.reason}`));
  const n = (r: StepResult) => steps.filter((s) => s.result === r).length;
  out.push(`pass ${n('pass')}, fail ${n('fail')}, skip ${n('skip')}, check by person ${n('manual')}`);
  return out;
}

export interface CheckLinkOptions {
  /** 연결 정의 파일의 연결 이름. */
  name: string;
  /** 연결 정의 파일과 인증 정보 파일. 코어가 쓰는 것과 같은 파일이다(기본은 데이터 폴더의 connections.json 과 secrets.json). */
  connections: string;
  secrets: string;
  /**
   * 코어가 받아 둔 OAuth 로그인 가운데 쓸 저장소의 이름(032 46.2절 3번). 점검은 작업 없이 돌므로 기본 저장소의 것이다. 빼면 DEFAULT_STORAGE 다.
   * 부르는 쪽은 data 폴더의 저장소 목록으로 정한다(defaultStorageIn).
   */
  storage?: string;
  /** 쓰는 단계를 돌린다(--yes). */
  write?: boolean;
  /** 중개기 연결(relay: true)이면 이 action 하나를 실제로 부른다(--call, --input). 빼면 tools/list 와 describe 만 본다(relay.md 4절 5번). */
  relayCall?: RelayTestCall;
  /** 시험은 메모리 안 연결을 돌려주는 것으로 바꾼다. */
  transports?: TransportFactory;
  timeoutMs?: number;
  jobWaitMs?: number;
  pollMs?: number;
}

export interface CheckLinkReport {
  steps: CheckStep[];
  /** 사람에게 보일 줄. 인증 값과 터미널 제어 글자를 지웠다. */
  lines: string[];
  /** 실패가 하나라도 있으면 1. */
  code: 0 | 1;
}

/**
 * 연결 정의 파일의 연결 하나를 점검한다(npm run check:link, aic check-link). 연결 정의와 인증 정보는 코어와 같은 파일에서 읽고, 메시지
 * 표도 코어와 같은 방법(readMessageTable)으로 읽는다. 연결 정의가 없거나 파일이 잘못됐으면 던진다.
 */
export async function checkLink(o: CheckLinkOptions): Promise<CheckLinkReport> {
  const book = new FileConnectionBook(o.connections);
  const def = book.all().get(o.name);
  if (!def) throw new Error(`Connection ${o.name} is not in the connection definition file ${o.connections}`);
  const store = new FileSecretStore(o.secrets);
  const secrets = store.get(o.name);
  // 연결 주소의 물음표 뒤 값은 글에서만 지운다(032 31.10절).
  const hidden: Hidden = { secrets: mergeSecretValues(secretValuesOf(secrets), store.values()), words: urlSecretValues(def) };
  const transports = o.transports ?? defaultTransport;
  // 코어가 OAuth 로 받아 둔 토큰이 있으면 그것으로 붙는다(032 31.6절). 점검은 승인을 받거나 토큰을 다시 받지 않는다. 사람이 적은
  // Authorization 헤더가 있으면 그것을 쓰고, 토큰은 받을 때의 연결 주소와 지금 주소가 같을 때만 싣는다. 로그인은 기본 저장소의 것이고 다른
  // 저장소의 것으로 넘어가지 않는다(032 46.2절). 점검은 파일을 고치지 않으므로 옛 oauth 칸은 옮기지 않고 기본 저장소의 것으로 읽는다
  const manual = Object.keys(secrets?.headers ?? {}).some((h) => h.toLowerCase() === 'authorization');
  const storage = o.storage ?? DEFAULT_STORAGE;
  const login = oauthForStorage(secrets, storage, storage);
  const token = def.transport === 'http' && !manual && login?.tokens && login.server === def.url && oauthUrlAllowed(def.url) ? login.tokens.access_token : undefined;
  const plain = withoutOAuth(secrets);
  const used = token ? { ...plain, headers: { ...plain?.headers, Authorization: `Bearer ${token}` } } : plain;
  const caller = mcpCaller(() => transports(o.name, def, used), o.timeoutMs);
  // 중개기 연결은 외부 연결의 도구 넷이 아니라 중개기의 계약을 본다(relay.md 4절 5번). 같은 명령으로 점검한다
  if (isRelayConnection(def)) {
    let result: RelayCheckResult;
    try {
      result = await relayCheck(caller, o.relayCall);
    } finally {
      await caller.close();
    }
    const line = (s: string) => redactText(terminalSafe(s), hidden);
    const head = `Checked relay connection ${o.name} (standard input and output). ${o.relayCall ? `Made a test call of ${o.relayCall.action}` : 'Without --call, only tools/list and the describe were checked'}`;
    return { steps: result.steps, lines: [line(head), ...checkLines(result.steps, hidden), ...result.details.map(line)], code: result.steps.some((s) => s.result === 'fail') ? 1 : 0 };
  }
  let steps: CheckStep[];
  try {
    steps = await vendorCheck(caller, { write: o.write, table: readMessageTable(book, def), jobWaitMs: o.jobWaitMs, pollMs: o.pollMs });
  } finally {
    await caller.close();
  }
  const head = `Checked connection ${o.name} (${def.transport === 'stdio' ? 'standard input and output' : 'HTTP'}). ${o.write ? 'Ran up to the write steps that make a test representation' : 'Without --yes, only tools/list and aic_describe were checked'}`;
  const oauthNote = def.transport === 'http' && !manual ? (token ? 'Connected with the token the core got through OAuth. If the server asks for authentication and refuses, approve again on the core\'s external connection screen, then check' : 'This connection has no OAuth token. If the server asks for authentication, first approve on the core\'s external connection screen, then check') : null;
  const lines = [redactText(terminalSafe(head), hidden), ...(oauthNote ? [oauthNote] : []), ...checkLines(steps, hidden)];
  return { steps, lines, code: steps.some((s) => s.result === 'fail') ? 1 : 0 };
}
