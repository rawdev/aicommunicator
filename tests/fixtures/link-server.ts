// 시험용 외부 연결 서버(032 13.1절). 도구 넷을 갖춘 MCP 서버를 같은 프로세스 안에서 띄운다. MCP SDK 의 메모리 안 연결이나 로컬
// HTTP 로 붙는다. 도구 목록에는 공개 스키마(@aic/link-protocol)를 그대로 선언한다. 시험마다 지원 범위와 다음 응답(지연, 유실,
// 일부 성공, 늦은 작업, 어긋난 응답, 오류)을 정하고, 받은 호출과 실제로 적용한 것을 남긴다. G 단계(032 31절)의 칸인 비용(costs),
// 결제 거절(PAYMENT_REQUIRED 와 payment), 미리 등록한 메시지 id 와 값(messageId, messageValues)도 돌려줄 수 있다.
import { createHash } from 'node:crypto';
import http from 'node:http';
import { canonicalJson } from '@aic/protocol';
import {
  checkUpdateRequest,
  PROTOCOL,
  toolSchemas,
  type Bundle,
  type JobStatus,
  type KeyResult,
  type LinkErrorCode,
  type Cost,
  type Mapping,
  type Payment,
  type Piece,
  type Report,
  type ReportKind,
  type ReportSource,
  type SendInput,
  type Support,
  type ToolName,
  type UpdateInput,
  type VendorWords,
} from '@aic/link-protocol';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

export interface LinkServerOptions {
  name?: string;
  support?: Partial<Support>;
  /** 목록에 내는 도구. 빼면 aic_describe, aic_send 와 지원하는 것. */
  tools?: ToolName[];
  /** 서버가 아는 프로토콜 버전. */
  protocols?: string[];
  formats?: string[];
  limits?: { maxBundleBytes?: number; maxSections?: number };
  /**
   * combined 조각이 나타내는 키 가운데 일부만 apply 에 있을 때(link-tools.md 6절). keep 은 다른 키의 내용을 그대로 지킨 채 바꾸고,
   * fail 은 그 키를 failed 로 돌려준다. 빼면 keep 이다.
   */
  combinedUpdate?: 'keep' | 'fail';
  /**
   * 설명이 밝히는 보내기와 갱신의 비용(032 31.2절 2번). 빼면 둘 다 free 다. 유료나 모름인 보내기는 설명 번호가 있어야 가므로(032 31.10절)
   * 비용을 보지 않는 시험이 그대로 돌게 기본을 무료로 둔다. null 이면 costs 칸이 없다(AIC 는 unknown 으로 다룬다).
   */
  costs?: { send: Cost; update?: Cost } | null;
  /** 설명에 덧씌우는 칸(guide, meaning, objects 같은 바깥 글 시험). */
  description?: Record<string, unknown>;
  /** 제조사 점검(032 31.5절)이 잡아야 하는 틀린 행동. */
  faults?: {
    /** 같은 requestId 에 다른 내용의 aic_send 가 와도 거절하지 않고 새로 적용한다(link-tools.md 2절 6번 위반). */
    acceptChangedRequest?: boolean;
    /** 오류 모양을 돌려줄 때 isError 를 싣지 않는다(2절 3번 위반). */
    errorWithoutIsError?: boolean;
    /** options 에 이 칸이 있는 aic_send 와 aic_update 를 INVALID_REQUEST 로 거절한다. 사람이 고르는 칸을 밝히고 받지 못하는 서버다(032 32절). */
    rejectOptions?: string[];
  };
}

/** 오류 모양에 더하는 것. message 를 주면 기본 글 대신 쓴다. */
export type ErrorExtra = VendorWords & { payment?: Payment };

/** 성공 모양의 다음 aic_send 응답. accepted 와 running 은 표현을 아직 만들지 않은 작업이고, finishJob 이 then 대로 끝낸다. */
export interface SendShape {
  kind: 'done' | 'partial' | 'accepted' | 'running' | 'failed';
  /** partial 에서 실패하는 키. */
  fail?: string[];
  /** 표현하지 않는 키. */
  missing?: string[];
  /** 키마다 나눌 조각 수. */
  split?: Record<string, number>;
  /** 한 조각이 함께 나타내는 키들. */
  combine?: string[][];
  /** 대응이 없는 조각의 수. */
  unmapped?: number;
  /** 성공 모양에 더하는 칸(스키마에 없는 칸 시험). */
  extra?: Record<string, unknown>;
  /** 응답의 message. */
  message?: string;
  /** 응답의 메시지 id 와 값(032 31.3절). */
  messageId?: string;
  messageValues?: Record<string, unknown>;
  /** 작업이 끝날 때의 모양. 빼면 done 이다. 끝난 뒤의 관찰은 job 에 then 의 message 와 messageId 를 싣는다. */
  then?: Omit<SendShape, 'kind' | 'then'> & { kind?: 'done' | 'partial' | 'failed' };
}

/** delayMs 만큼 기다리거나, gate 가 풀릴 때까지 기다린 뒤 응답한다. gate 는 시간에 기대지 않고 시험이 응답의 때를 정할 때 쓴다. */
export type SendScript = { delayMs?: number; gate?: Promise<unknown> } & (
  | SendShape
  | ({ kind: 'error'; error: LinkErrorCode; retryAfter?: number; apply?: boolean } & ErrorExtra)
  /** 응답하지 않는다. apply 면 적용한 뒤 응답하지 않는다. 클라이언트가 그만두면 끝난다. */
  | { kind: 'hang'; apply?: boolean; shape?: SendShape }
  /** 이 결과를 그대로 돌려준다. */
  | { kind: 'raw'; result: (externalId: string) => unknown; apply?: boolean }
  /** 도구의 결과 대신 JSON-RPC 오류를 낸다. */
  | { kind: 'throw'; apply?: boolean }
);

export type ObserveScript = { delayMs?: number } & (
  | { kind: 'raw'; result: unknown }
  | ({ kind: 'error'; error: LinkErrorCode; retryAfter?: number } & ErrorExtra)
  | { kind: 'hang' }
  | { kind: 'extra'; extra: Record<string, unknown> }
);

export type DescribeScript = { kind: 'raw'; result: unknown } | ({ kind: 'error'; error: LinkErrorCode; retryAfter?: number } & ErrorExtra);

/**
 * 다음 aic_update 응답. 빼면 apply 다. apply 는 이름 붙은 키만 바꾸고 빼며, fail 의 키는 적용하지 않고 failed 로 돌려준다(일부 성공).
 * accepted 와 running 은 큐에 넣은 작업이고, runJob 이나 finishJob 으로 실제로 시작할 때 버전을 다시 확인한다.
 */
export type UpdateScript = { delayMs?: number; gate?: Promise<unknown> } & (
  | ({ kind: 'apply'; fail?: string[]; extra?: Record<string, unknown>; results?: boolean; failWords?: VendorWords } & VendorWords)
  | { kind: 'accepted' | 'running' }
  | ({ kind: 'failed' } & VendorWords)
  | ({ kind: 'error'; error: LinkErrorCode; retryAfter?: number; apply?: boolean } & ErrorExtra)
  /** 응답하지 않는다. apply 면 적용한 뒤 응답하지 않는다. */
  | { kind: 'hang'; apply?: boolean }
  /** 이 결과를 그대로 돌려준다. apply 면 적용한 뒤다. */
  | { kind: 'raw'; result: (rep: Rep) => unknown; apply?: boolean }
);

interface Job {
  id: string;
  status: JobStatus;
  results?: KeyResult[];
  then: NonNullable<SendShape['then']>;
  /** 큐에서 기다리는 갱신. 실제로 시작할 때 버전을 다시 확인한다(link-tools.md 6절 "확인과 적용은 한 번에"). */
  update?: { input: UpdateInput; requestId: string };
}

/** 서버 쪽 표현 하나. */
export interface Rep {
  externalId: string;
  link: string;
  created: boolean;
  version: string | null;
  /** 지나온 버전들. since 뒤의 보고를 고를 때 쓴다. */
  history: string[];
  sentKeys: string[];
  pieces: Piece[];
  mapping: Mapping[];
  unmapped: string[];
  missing: string[];
  reports: Report[];
  /** 보고마다 만들 때의 history 자리. 같은 버전 글자가 다시 나와도 since 뒤의 보고를 고를 수 있다. */
  reportAt: number[];
  job?: Job;
  /** 키마다 지금 표현에 든 글. 사람의 손질과 갱신이 이것을 바꾼다. 빠진 키는 없다. */
  texts: Record<string, string>;
}

export interface Call {
  tool: string;
  args: Record<string, unknown>;
  headers: Record<string, string>;
  /** 받은 인자의 JSON 글. 다시 보낸 요청의 바이트를 견줄 때 쓴다. */
  raw: string;
}

const text = (o: unknown) => [{ type: 'text' as const, text: JSON.stringify(o) }];
const ok = (structured: Record<string, unknown>) => ({ content: text(structured), structuredContent: structured });
/** 메시지 id 와 값을 정한 것만 옮긴다. */
const words = (w: VendorWords | undefined) => ({
  ...(w?.messageId !== undefined ? { messageId: w.messageId } : {}),
  ...(w?.messageValues !== undefined ? { messageValues: w.messageValues } : {}),
});
const failure = (error: LinkErrorCode, message: string, retryAfter?: number, extra?: ErrorExtra) => {
  const structured = { error, message: extra?.message ?? message, ...(retryAfter !== undefined ? { retryAfter } : {}), ...words(extra), ...(extra?.payment ? { payment: extra.payment } : {}) };
  return { content: text(structured), structuredContent: structured, isError: true };
};
const validator = new AjvJsonSchemaValidator();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LinkTestServer {
  readonly calls: Call[] = [];
  /** 실제로 표현을 만들거나 바꾼 것. 같은 요청이 두 번 적용되지 않았는지 본다. */
  readonly applied: Array<{ requestId: string; externalId: string; keys: string[] }> = [];
  readonly reps = new Map<string, Rep>();
  private readonly sends: SendScript[] = [];
  private readonly updates: UpdateScript[] = [];
  private readonly observes: ObserveScript[] = [];
  private readonly describes: DescribeScript[] = [];
  private readonly requests = new Map<string, { hash: string; result: unknown }>();
  private counter = 0;

  constructor(readonly options: LinkServerOptions = {}) {}

  get support(): Support {
    return { update: false, observe: false, conditionalUpdate: false, ...this.options.support };
  }

  private toolNames(): ToolName[] {
    if (this.options.tools) return this.options.tools;
    return ['aic_describe', 'aic_send', ...(this.support.update ? (['aic_update'] as const) : []), ...(this.support.observe ? (['aic_observe'] as const) : [])];
  }

  private next(prefix: string): string {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  /** 다음 aic_send 응답들. 차례대로 하나씩 쓴다. 없으면 done 이다. */
  nextSend(...scripts: SendScript[]): this {
    this.sends.push(...scripts);
    return this;
  }

  /** 다음 aic_update 응답들. 차례대로 하나씩 쓴다. 없으면 apply 다. */
  nextUpdate(...scripts: UpdateScript[]): this {
    this.updates.push(...scripts);
    return this;
  }

  nextObserve(...scripts: ObserveScript[]): this {
    this.observes.push(...scripts);
    return this;
  }

  nextDescribe(...scripts: DescribeScript[]): this {
    this.describes.push(...scripts);
    return this;
  }

  callsOf(tool: string): Call[] {
    return this.calls.filter((c) => c.tool === tool);
  }

  /** 도구 넷을 갖춘 MCP 서버 하나. 상태는 이 객체가 지니므로 연결마다 새로 만들어도 된다. */
  server(): Server {
    const server = new Server({ name: this.options.name ?? 'aic-test-link', version: '0.1.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.toolNames().map((name) => ({ name, description: `시험용 ${name}`, ...toolSchemas(name) })),
    }));
    // 어긋난 응답도 그대로 내야 하므로 결과의 모양은 검사하지 않는다.
    server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<Record<string, unknown>> => {
      const name = request.params.name;
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(extra.requestInfo?.headers ?? {})) if (typeof v === 'string') headers[k.toLowerCase()] = v;
      this.calls.push({ tool: name, args, headers, raw: JSON.stringify(args) });
      if (!this.toolNames().includes(name as ToolName)) throw new McpError(ErrorCode.InvalidParams, `모르는 도구 ${name}`);
      const input = validator.getValidator(toolSchemas(name as ToolName).inputSchema)(args);
      if (!input.valid) return this.faulty(failure('INVALID_REQUEST', `입력 스키마에 맞지 않는다: ${input.errorMessage}`));
      if (name === 'aic_describe') return this.faulty(this.describe(args));
      if (name === 'aic_send') return this.faulty(await this.send(args as unknown as SendInput, headers, extra.signal));
      if (name === 'aic_observe') return this.faulty(await this.observe(args, extra.signal));
      if (name === 'aic_update') return this.faulty(await this.update(args as unknown as UpdateInput, extra.signal));
      return this.faulty(failure('UNSUPPORTED', `${name} 은 시험용 서버에서 아직 만들지 않았다`));
    });
    return server;
  }

  /** faults.rejectOptions 의 칸이 options 에 있으면 그 거절. 아니면 null 이다. */
  private refusedOption(options: Record<string, unknown> | undefined) {
    const bad = (this.options.faults?.rejectOptions ?? []).filter((k) => options !== undefined && k in options);
    return bad.length ? failure('INVALID_REQUEST', `options 의 ${bad.join(', ')} 를 받지 않는다`) : null;
  }

  /** faults.errorWithoutIsError 면 오류 응답에서 isError 를 뺀다. */
  private faulty(result: unknown): Record<string, unknown> {
    const r = result as Record<string, unknown>;
    if (!this.options.faults?.errorWithoutIsError || r?.isError !== true) return r;
    const { isError: _isError, ...rest } = r;
    return rest;
  }

  /** 메모리 안 연결 한 쌍을 만들어 서버 쪽에 붙이고 클라이언트 쪽을 돌려준다. */
  async connect(): Promise<Transport> {
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    await this.server().connect(serverSide);
    return client;
  }

  /** 로컬 HTTP 로 띄운다. 요청마다 서버와 전송을 새로 만든다(상태 없는 모드). */
  async listen(): Promise<{ url: string; close: () => Promise<void> }> {
    const httpServer = http.createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      // 연결을 다시 쓰지 않게 한다. 서버를 끈 뒤의 요청이 닫힌 소켓 대신 새 연결을 열어 연결 거부를 받게 하기 위해서다.
      res.setHeader('connection', 'close');
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const server = this.server();
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    });
    await new Promise<void>((done) => httpServer.listen(0, '127.0.0.1', () => done()));
    const addr = httpServer.address() as { port: number };
    return {
      url: `http://127.0.0.1:${addr.port}/mcp`,
      close: () =>
        new Promise<void>((done) => {
          httpServer.closeAllConnections();
          httpServer.close(() => done());
        }),
    };
  }

  private describe(args: Record<string, unknown>) {
    const script = this.describes.shift();
    if (script?.kind === 'raw') return script.result;
    if (script?.kind === 'error') return failure(script.error, '설명 거절', script.retryAfter, script);
    const known = this.options.protocols ?? [PROTOCOL];
    const offered = args.protocols as string[];
    const chosen = [...known].reverse().find((p) => offered.includes(p));
    if (!chosen) return failure('UNSUPPORTED_PROTOCOL', `아는 버전: ${known.join(', ')}`);
    return ok({
      protocol: chosen,
      tool: { name: this.options.name ?? 'aic-test-link', version: '0.1.0' },
      formats: this.options.formats ?? ['aic-text/1'],
      support: this.support,
      meaning: { pieces: '키 하나를 조각 하나로 쓴다', version: '표현을 바꿀 때마다 바뀐다', done: '조각을 모두 실제로 만들었다' },
      guide: '시험용 서버다',
      unsupported: ['사람이 지운 조각의 내용은 돌려주지 않는다'],
      ...(this.options.limits ? { limits: this.options.limits } : {}),
      ...(this.options.costs === null ? {} : { costs: this.options.costs ?? { send: 'free', update: 'free' } }),
      ...(this.options.description ?? {}),
    });
  }

  /** 꾸러미의 키로 조각과 대응을 만든다. */
  private shapeOf(keys: string[], shape: Omit<SendShape, 'kind' | 'then'>): Pick<Rep, 'pieces' | 'mapping' | 'unmapped' | 'missing'> {
    const missing = shape.missing ?? [];
    const combined = shape.combine ?? [];
    const pieces: Piece[] = [];
    const mapping: Mapping[] = [];
    const done = new Set<string>();
    for (const group of combined) {
      const id = this.next('pc-');
      pieces.push({ id, label: group.join('+') });
      mapping.push({ keys: group, pieces: [id], kind: 'combined' });
      for (const k of group) done.add(k);
    }
    for (const key of keys) {
      if (done.has(key) || missing.includes(key)) continue;
      const n = shape.split?.[key] ?? 1;
      const ids = Array.from({ length: n }, () => this.next('pc-'));
      ids.forEach((id, i) => pieces.push({ id, label: `${key}-${i + 1}.md`, link: `https://example.test/piece/${id}` }));
      mapping.push({ keys: [key], pieces: ids, kind: n > 1 ? 'split' : 'whole' });
    }
    const unmapped = Array.from({ length: shape.unmapped ?? 0 }, () => this.next('pc-'));
    for (const id of unmapped) pieces.push({ id, label: '대응 없는 조각' });
    return { pieces, mapping, unmapped, missing };
  }

  private successOf(rep: Rep, shape: Omit<SendShape, 'then'>, keys: string[]) {
    const results: KeyResult[] | undefined = shape.kind === 'partial' ? keys.filter((k) => !rep.missing.includes(k)).map((k) => ({ key: k, result: shape.fail?.includes(k) ? 'failed' : 'applied' })) : undefined;
    return {
      status: shape.kind,
      representation: { externalId: rep.externalId, link: rep.link },
      version: rep.version,
      pieces: rep.pieces,
      mapping: rep.mapping,
      ...(rep.unmapped.length ? { unmappedPieces: rep.unmapped } : {}),
      ...(rep.missing.length ? { missingKeys: rep.missing } : {}),
      ...(results ? { results } : {}),
      ...(shape.message ? { message: shape.message } : {}),
      ...words(shape),
      ...(shape.extra ?? {}),
    };
  }

  /** 표현을 만든다(적용). */
  private create(requestId: string, keys: string[], shape: Omit<SendShape, 'then'>, texts: Record<string, string> = {}): Rep {
    const externalId = this.next('r-');
    const version = this.next('v');
    const made = this.shapeOf(keys, shape);
    const kept = Object.fromEntries(Object.entries(texts).filter(([k]) => !made.missing.includes(k)));
    const rep: Rep = { externalId, link: `https://example.test/r/${externalId}`, created: true, version, history: [version], sentKeys: [...keys], reports: [], reportAt: [], texts: kept, ...made };
    this.reps.set(externalId, rep);
    this.applied.push({ requestId, externalId, keys });
    return rep;
  }

  private async send(args: SendInput, _headers: Record<string, string>, signal: AbortSignal) {
    const hash = createHash('sha256').update(canonicalJson(args)).digest('hex');
    const seen = this.requests.get(args.requestId);
    if (seen) {
      // faults.acceptChangedRequest 면 다른 내용도 거절하지 않고 새로 적용한다.
      if (seen.hash !== hash) {
        if (!this.options.faults?.acceptChangedRequest) return failure('INVALID_REQUEST', `requestId ${args.requestId} 에 다른 내용이 왔다`);
      }
      // 같은 requestId 를 가려 주는 서버만 처음 결과를 돌려준다. 그렇지 않은 서버는 다시 적용한다.
      else if (this.support.idempotentRequests) return seen.result;
    }
    const refused = this.refusedOption(args.options);
    if (refused) return refused;
    const script = this.sends.shift() ?? { kind: 'done' };
    if (script.delayMs) await sleep(script.delayMs);
    if (script.gate) await script.gate;
    const keys = (args.bundle as Bundle).sections.map((s) => s.key);
    const texts = Object.fromEntries((args.bundle as Bundle).sections.map((s) => [s.key, s.text]));
    const remember = (result: unknown) => {
      this.requests.set(args.requestId, { hash, result });
      return result;
    };
    switch (script.kind) {
      case 'error': {
        if (script.apply) this.create(args.requestId, keys, { kind: 'done' }, texts);
        return remember(failure(script.error, `${script.error} 시험`, script.retryAfter, script));
      }
      case 'hang': {
        if (script.apply) {
          const rep = this.create(args.requestId, keys, script.shape ?? { kind: 'done' }, texts);
          remember(ok(this.successOf(rep, script.shape ?? { kind: 'done' }, keys)));
        }
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new McpError(ErrorCode.RequestTimeout, '그만뒀다');
      }
      case 'raw': {
        const rep = script.apply ? this.create(args.requestId, keys, { kind: 'done' }, texts) : null;
        return remember(script.result(rep?.externalId ?? 'r-none'));
      }
      case 'throw': {
        if (script.apply) this.create(args.requestId, keys, { kind: 'done' }, texts);
        throw new McpError(ErrorCode.InternalError, '도구 안에서 예외가 났다');
      }
      case 'failed':
        return remember(ok({ status: 'failed', message: script.message ?? '만들지 못했다', ...words(script) }));
      case 'accepted':
      case 'running': {
        const externalId = this.next('r-');
        const job: Job = { id: this.next('j-'), status: script.kind, then: script.then ?? { kind: 'done' } };
        this.reps.set(externalId, { externalId, link: `https://example.test/r/${externalId}`, created: false, version: null, history: [], sentKeys: [...keys], pieces: [], mapping: [], unmapped: [], missing: [], reports: [], reportAt: [], job, texts });
        this.applied.push({ requestId: args.requestId, externalId, keys });
        return remember(ok({ status: script.kind, job: job.id, representation: { externalId }, ...(script.message ? { message: script.message } : {}), ...words(script), ...(script.extra ?? {}) }));
      }
      default: {
        const rep = this.create(args.requestId, keys, script, texts);
        return remember(ok(this.successOf(rep, script, keys)));
      }
    }
  }

  private jobOf(externalId: string): Job {
    const rep = this.reps.get(externalId);
    if (!rep?.job) throw new Error(`${externalId} 에 작업이 없다`);
    return rep.job;
  }

  /**
   * 작업을 running 으로. 큐에서 기다린 갱신은 실제로 시작하는 이때 버전을 다시 확인하고, 다르면 conflict 로 끝난다(link-tools.md 6절
   * "확인과 적용은 한 번에").
   */
  runJob(externalId: string): void {
    const rep = this.reps.get(externalId)!;
    const job = this.jobOf(externalId);
    if (job.update && this.conflicts(rep, job.update.input)) {
      job.status = 'conflict';
      return;
    }
    job.status = 'running';
  }

  /** 작업을 끝낸다. 보내기는 표현을 만들고 버전을 정한다. 갱신은 아직 시작하지 않았으면 시작하며 버전을 확인한 뒤 적용한다. */
  finishJob(externalId: string): void {
    const rep = this.reps.get(externalId)!;
    const job = this.jobOf(externalId);
    if (job.update) {
      if (job.status === 'accepted') this.runJob(externalId);
      if (job.status === 'conflict') return;
      const r = this.applyUpdate(rep, job.update.input);
      job.status = this.statusOf(r.results);
      job.results = r.results;
      return;
    }
    const kind = job.then.kind ?? 'done';
    job.status = kind;
    if (kind === 'failed') return;
    const shape = this.shapeOf(rep.sentKeys, job.then);
    Object.assign(rep, shape, { created: true });
    for (const k of rep.missing) delete rep.texts[k];
    rep.version = this.next('v');
    rep.history.push(rep.version);
    if (kind === 'partial') job.results = rep.sentKeys.filter((k) => !rep.missing.includes(k)).map((k) => ({ key: k, result: job.then.fail?.includes(k) ? 'failed' : 'applied' }));
  }

  // 갱신(aic_update)

  /** 조건부 쓰기를 지원하고 expectedVersion 이 지금 버전과 다른가. */
  private conflicts(rep: Rep, input: UpdateInput): boolean {
    return this.support.conditionalUpdate === true && input.expectedVersion !== null && input.expectedVersion !== rep.version;
  }

  /** since 뒤의 보고. since 를 모르면 모두다. */
  private reportsSince(rep: Rep, since: string | null): Report[] {
    const at = typeof since === 'string' ? rep.history.lastIndexOf(since) : -1;
    return at < 0 ? rep.reports : rep.reports.filter((_, i) => rep.reportAt[i] > at);
  }

  private statusOf(results: KeyResult[]): 'done' | 'partial' | 'failed' {
    const failed = results.some((r) => r.result === 'failed');
    const applied = results.some((r) => r.result === 'applied');
    return !failed ? 'done' : applied ? 'partial' : 'failed';
  }

  /**
   * 이름 붙은 키만 바꾸고 뺀다(link-tools.md 6절). whole 과 split 은 그 키의 모든 조각에, combined 는 그 조각 안의 그 키 몫에
   * 적용한다. combined 의 다른 키가 apply 에 없으면 options.combinedUpdate 대로 그 키의 내용을 지키거나 그 키를 failed 로 한다.
   * 없던 키는 새 조각을 만든다. 뺀 키의 조각은 지우고, combined 에서는 키만 뺀다. 무언가 바뀌면 버전이 바뀐다.
   */
  private applyUpdate(rep: Rep, input: UpdateInput, fail: string[] = [], failWords?: VendorWords): { results: KeyResult[]; changed: boolean } {
    const texts = new Map(input.bundle.sections.map((s) => [s.key, s.text]));
    const results: KeyResult[] = [];
    const done: string[] = [];
    for (const key of input.apply) {
      if (fail.includes(key)) {
        results.push({ key, result: 'failed', message: failWords?.message ?? '시험에서 실패시켰다', ...words(failWords) });
        continue;
      }
      const group = rep.mapping.find((m) => m.kind === 'combined' && m.keys.includes(key));
      if (group && (this.options.combinedUpdate ?? 'keep') === 'fail' && group.keys.some((k) => k !== key && !input.apply.includes(k))) {
        results.push({ key, result: 'failed', message: `조각 ${group.pieces[0]} 이 ${group.keys.join(', ')} 를 함께 나타내 ${key} 만 바꿀 수 없다` });
        continue;
      }
      if (!rep.mapping.some((m) => m.kind !== 'candidate' && m.keys.includes(key))) {
        const id = this.next('pc-');
        rep.pieces.push({ id, label: `${key}-1.md`, link: `https://example.test/piece/${id}` });
        rep.mapping.push({ keys: [key], pieces: [id], kind: 'whole' });
        rep.missing = rep.missing.filter((k) => k !== key);
      }
      rep.texts[key] = texts.get(key)!;
      if (!rep.sentKeys.includes(key)) rep.sentKeys.push(key);
      results.push({ key, result: 'applied' });
      done.push(key);
    }
    for (const key of input.remove) {
      if (fail.includes(key)) {
        results.push({ key, result: 'failed', message: '시험에서 실패시켰다' });
        continue;
      }
      const drop = new Set<string>();
      rep.mapping = rep.mapping.flatMap((m): Mapping[] => {
        if (!m.keys.includes(key)) return [m];
        if (m.keys.length === 1) {
          for (const p of m.pieces) drop.add(p);
          return [];
        }
        const keys = m.keys.filter((k) => k !== key);
        return [{ ...m, keys, kind: keys.length === 1 ? 'whole' : m.kind }];
      });
      rep.pieces = rep.pieces.filter((p) => !drop.has(p.id));
      delete rep.texts[key];
      results.push({ key, result: 'applied' });
      done.push(key);
    }
    if (done.length > 0) {
      rep.version = this.next('v');
      rep.history.push(rep.version);
      this.applied.push({ requestId: input.requestId, externalId: rep.externalId, keys: done });
    }
    return { results, changed: done.length > 0 };
  }

  private updateResult(rep: Rep, results: KeyResult[], script: VendorWords & { extra?: Record<string, unknown>; results?: boolean }) {
    const status = this.statusOf(results);
    if (status === 'failed') return { status, results, message: script.message ?? '아무것도 적용하지 않았다', ...words(script) };
    return {
      status,
      representation: { externalId: rep.externalId, link: rep.link },
      version: rep.version,
      pieces: rep.pieces,
      mapping: rep.mapping,
      ...(rep.unmapped.length ? { unmappedPieces: rep.unmapped } : {}),
      ...(rep.missing.length ? { missingKeys: rep.missing } : {}),
      ...(status === 'partial' || script.results ? { results } : {}),
      ...(script.message ? { message: script.message } : {}),
      ...words(script),
      ...(script.extra ?? {}),
    };
  }

  private conflictOf(rep: Rep, input: UpdateInput) {
    return { status: 'conflict', version: rep.version, reports: this.reportsSince(rep, input.expectedVersion), message: `지금 버전은 ${rep.version} 이다` };
  }

  private async update(args: UpdateInput, signal: AbortSignal) {
    const hash = createHash('sha256').update(canonicalJson(args)).digest('hex');
    const seen = this.requests.get(args.requestId);
    if (seen) {
      if (seen.hash !== hash) return failure('INVALID_REQUEST', `requestId ${args.requestId} 에 다른 내용이 왔다`);
      if (this.support.idempotentRequests) return seen.result;
    }
    const refused = this.refusedOption(args.options);
    if (refused) return refused;
    const script: UpdateScript = this.updates.shift() ?? { kind: 'apply' };
    if (script.delayMs) await sleep(script.delayMs);
    if (script.gate) await script.gate;
    const remember = (result: unknown) => {
      this.requests.set(args.requestId, { hash, result });
      return result;
    };
    const rep = this.reps.get(args.externalId);
    if (!rep || !rep.created) return remember(failure('NOT_FOUND', `표현 ${args.externalId} 이 없다`));
    const problems = checkUpdateRequest(args, [...new Set([...rep.sentKeys, ...args.bundle.sections.map((s) => s.key)])]);
    if (problems.length) return remember(failure('INVALID_REQUEST', problems.join('. ')));
    if (args.remove.length > 0 && !this.support.remove) return remember(failure('UNSUPPORTED', 'remove 를 지원하지 않는다'));
    switch (script.kind) {
      case 'error': {
        if (script.apply) this.applyUpdate(rep, args);
        return remember(failure(script.error, `${script.error} 시험`, script.retryAfter, script));
      }
      case 'hang': {
        if (script.apply) remember(ok(this.updateResult(rep, this.applyUpdate(rep, args).results, {})));
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new McpError(ErrorCode.RequestTimeout, '그만뒀다');
      }
      case 'raw': {
        if (script.apply) this.applyUpdate(rep, args);
        return remember(script.result(rep));
      }
      case 'failed':
        return remember(ok({ status: 'failed', message: script.message ?? '적용하지 못했다', ...words(script) }));
      case 'accepted':
      case 'running': {
        // 받을 때도 확인하고, 큐에서 기다린 뒤 실제로 시작할 때 다시 확인한다.
        if (this.conflicts(rep, args)) return remember(ok(this.conflictOf(rep, args)));
        const job: Job = { id: this.next('j-'), status: script.kind, then: { kind: 'done' }, update: { input: args, requestId: args.requestId } };
        rep.job = job;
        return remember(ok({ status: script.kind, job: job.id, representation: { externalId: rep.externalId } }));
      }
      default: {
        if (this.conflicts(rep, args)) return remember(ok(this.conflictOf(rep, args)));
        return remember(ok(this.updateResult(rep, this.applyUpdate(rep, args, script.fail, script.failWords).results, script)));
      }
    }
  }

  /** 사람이 도구에서 손본다. 버전이 바뀌고 보고가 쌓인다. version 을 주면 바뀐 뒤의 버전 글자를 그것으로 한다. */
  edit(externalId: string, change: { kind: ReportKind; piece?: string; key?: string; text?: string; source?: ReportSource; version?: string; withVersions?: boolean; id?: string }): Report {
    const rep = this.reps.get(externalId)!;
    const before = rep.version;
    const after = change.version ?? this.next('v');
    rep.version = after;
    rep.history.push(after);
    let piece = change.piece;
    if (change.kind === 'created') {
      piece = this.next('pc-');
      rep.pieces.push({ id: piece, label: '사람이 만든 조각' });
      rep.unmapped.push(piece);
    }
    if (change.kind === 'removed' && piece) {
      rep.pieces = rep.pieces.filter((p) => p.id !== piece);
      rep.mapping = rep.mapping.map((m) => ({ ...m, pieces: m.pieces.filter((p) => p !== piece) })).filter((m) => m.pieces.length > 0);
    }
    if (change.kind === 'edited' && change.key && change.text !== undefined) rep.texts[change.key] = change.text;
    if (change.kind === 'removed' && change.key) delete rep.texts[change.key];
    const withVersions = change.withVersions ?? true;
    const report: Report = {
      id: change.id ?? `rp-${createHash('sha256').update(`${change.kind}:${piece}:${after}`).digest('hex').slice(0, 8)}`,
      kind: change.kind,
      pieces: piece ? [piece] : [],
      keys: change.key ? [change.key] : [],
      ...(withVersions ? { basedOn: before, after } : {}),
      source: change.source ?? 'human',
      summary: `${change.kind}${change.key ? ` ${change.key}` : ''}`,
      ...(change.text ? { content: { text: change.text } } : {}),
    };
    rep.reports.push(report);
    rep.reportAt.push(rep.history.length - 1);
    return report;
  }

  /** 이미 보낸 보고와 같은 id 로 다른 내용을 보탠다(제조사 규칙 위반 시험). */
  pushReport(externalId: string, report: Report): void {
    const rep = this.reps.get(externalId)!;
    rep.reports.push(report);
    rep.reportAt.push(rep.history.length - 1);
  }

  private async observe(args: Record<string, unknown>, signal: AbortSignal) {
    const script = this.observes.shift();
    if (script?.delayMs) await sleep(script.delayMs);
    if (script?.kind === 'raw') return script.result;
    if (script?.kind === 'error') return failure(script.error, `${script.error} 시험`, script.retryAfter, script);
    if (script?.kind === 'hang') {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      throw new McpError(ErrorCode.RequestTimeout, '그만뒀다');
    }
    const rep = this.reps.get(args.externalId as string);
    if (!rep) return failure('NOT_FOUND', `표현 ${String(args.externalId)} 이 없다`);
    const checkedAt = new Date().toISOString();
    const job = args.job !== undefined || rep.job ? rep.job : undefined;
    if (args.job !== undefined && rep.job?.id !== args.job) return failure('NOT_FOUND', `작업 ${String(args.job)} 이 없다`);
    // 끝난 작업은 then 의 message 와 메시지 id 를 job 에 싣는다.
    const finished = !!job && ['done', 'partial', 'failed'].includes(job.status);
    const jobWords = job && finished ? { ...(job.then.message ? { message: job.then.message } : {}), ...words(job.then) } : {};
    const jobPart = job ? { job: { id: job.id, status: job.status, ...(job.results ? { results: job.results } : {}), ...jobWords } } : {};
    if (!rep.created) return ok({ created: false, ...jobPart, checkedAt, coverage: { complete: true }, reports: [] });
    // since 뒤의 변화만 보고한다. since 를 모르면 모두다.
    const since = typeof args.since === 'string' ? rep.history.lastIndexOf(args.since) : -1;
    const reports = since < 0 ? rep.reports : rep.reports.filter((_, i) => rep.reportAt[i] > since);
    return ok({
      version: rep.version,
      checkedAt,
      coverage: { complete: true },
      pieces: rep.pieces,
      mapping: rep.mapping,
      ...(rep.unmapped.length ? { unmappedPieces: rep.unmapped } : {}),
      ...(rep.missing.length ? { missingKeys: rep.missing } : {}),
      reports,
      ...jobPart,
      ...(script?.kind === 'extra' ? script.extra : {}),
    });
  }
}
