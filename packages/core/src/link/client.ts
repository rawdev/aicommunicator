// 제조사 MCP 서버를 부르는 클라이언트(032 4.1절). MCP 공식 SDK 의 Client 로 붙는다. DB 를 모른다. 연결과 인증 정보를 받아
// 도구를 부르고, 받은 것을 검사 전의 원본 그대로 돌려준다. 보내기 전에 막혔는지, 보낸 뒤 응답이 없는지를 가른다(032 4.3절 상태 표).
// HTTP 연결이 인증을 요구하면(401) OAuth 를 맡은 쪽(LinkAuth)에 묻고, 다시 받은 토큰이면 한 번 더 부르고 아니면 승인이 필요하다고
// 돌려준다(032 31.6절). 응답 하나는 4MB 까지만 읽는다(032 31.10절, limit.ts).
import { createHash } from 'node:crypto';
import { canonicalJson } from '@aic/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { LinkActivity, TOOL_ACTIONS } from './activity.ts';
import { callDef, withoutOAuth, type ConnectionDef, type ConnectionSecrets, type HttpConnectionDef, type StdioConnectionDef } from './connections.ts';
import { limitedFetch, RESPONSE_LIMIT_BYTES, ResponseTooLargeError, responseScope, responseTooLargeText } from './limit.ts';
import { DEFAULT_STORAGE } from '../store/routing.ts';

/**
 * 연결 정의와 인증 정보로 MCP 전송을 만든다. 시험은 메모리 안 연결을 돌려주는 것으로 바꾼다. http 는 HTTP 연결에만 주는 것이고, 그
 * fetch 가 OAuth 토큰을 싣고 401 의 안내를 기억한다. 인증 정보에는 OAuth 로 받은 것이 들지 않는다.
 */
export type TransportFactory = (name: string, def: ConnectionDef, secrets: ConnectionSecrets | null, http?: { fetch: FetchLike }) => Transport | Promise<Transport>;

/**
 * 표준 입출력은 명령을 실행하고 env 로, HTTP 는 주소에 헤더를 실어 인증 정보를 건넨다. 인증 정보는 그 연결의 호출에만 실린다. 받는 메시지
 * 하나는 4MB 까지만 읽는다(032 31.10절). 표준 입출력은 MCP SDK 의 읽기 버퍼 한도로, HTTP 는 한도를 둔 fetch 로 한다. LinkClient 가 주는
 * fetch 는 이미 한도를 두었다.
 */
export const defaultTransport: TransportFactory = (_name, def, secrets, http) => {
  if (def.transport === 'stdio') return stdioTransport(def, secrets);
  return new StreamableHTTPClientTransport(new URL(def.url), { requestInit: { headers: { ...secrets?.headers } }, fetch: http ? http.fetch : limitedFetch() });
};

/**
 * 표준 입출력 서버의 전송. 외부 연결은 stderr 를 버린다(ignore). 중개기는 받아 두고(pipe) Relays 가 데이터 폴더의 파일에 적는다(relay.md 13절
 * 15번, rawdev 2026-12-09). pipe 로 받은 쪽은 읽어 주지 않으면 프로세스가 stderr 에 쓰다 멈추므로, 받는 쪽이 늘 읽어야 한다.
 */
export function stdioTransport(def: StdioConnectionDef, secrets: ConnectionSecrets | null, stderr: 'ignore' | 'pipe' = 'ignore'): StdioClientTransport {
  return new StdioClientTransport({
    command: def.command,
    args: def.args,
    ...(def.cwd ? { cwd: def.cwd } : {}),
    env: { ...def.env, ...secrets?.env },
    stderr,
    maxBufferSize: RESPONSE_LIMIT_BYTES,
  });
}

/**
 * 표준 입출력 서버가 보낸 줄 하나가 읽기 버퍼 한도를 넘었다. MCP SDK(1.32)의 ReadBuffer 가 이 글로 오류를 내고 연결을 닫는다. SDK 가
 * 글을 바꾸면 tests/conformance/link-policy.test.ts 의 표준 입출력 시험이 알린다.
 */
export function stdioOverflow(e: unknown): boolean {
  return e instanceof Error && /ReadBuffer exceeded maximum size/.test(e.message);
}

/** 한 호출의 결과. 응답은 검사하지 않은 원본이다. 검사는 check.ts 가 한다. */
export type CallOutcome =
  /**
   * 보내기 전에 연결이 안 됐다(연결 거부, 프로세스 시작 실패). 아무것도 보내지 않았다. message 는 연결의 글이라 HTTP 응답 몸이 섞일 수
   * 있어 AI 에게 주지 않는다(032 31.2절 3번). core 면 코어가 쓴 글(연결 정의 없음 같은 것)이라 AI 에게 보여도 된다.
   */
  | { kind: 'not_sent'; message: string; core?: true }
  /**
   * 보낸 뒤 응답이 없다(시간 한도, 연결 끊김). 외부가 적용했는지 모른다. tooLarge 면 응답이 크기 한도(4MB)를 넘어 읽기를 멈춘 것이다(032
   * 31.10절). 그때 message 는 코어가 쓴 글이다.
   */
  | { kind: 'lost'; message: string; tooLarge?: true }
  /** tools/call 의 결과. */
  | { kind: 'response'; result: unknown }
  /** 도구의 결과 대신 JSON-RPC 오류가 왔다. 도구의 오류는 isError 와 오류 모양으로 와야 하므로 어긋난 응답이다. */
  | { kind: 'rpc_error'; code: number; message: string; data?: unknown }
  /** 서버가 인증을 요구했고 사람의 연결 승인이 필요하다(032 31.6절). 서버는 요청을 받지 않았으므로 아무것도 보내지 않은 것이다. */
  | { kind: 'approval_required' };

/** 401 의 WWW-Authenticate 에서 읽은 것. */
export interface AuthChallenge {
  resourceMetadataUrl?: string;
  scope?: string;
}

/** OAuth 를 맡은 쪽의 답. token 이 null 이면 토큰 없이 부른다. */
export type AuthStep = { kind: 'token'; token: string | null } | { kind: 'approval' } | { kind: 'failed'; message: string };

/**
 * HTTP 연결의 OAuth(032 31.6절). 사람이 인증 정보 파일에 Authorization 헤더를 적은 연결과 표준 입출력 연결에는 쓰지 않는다. 던지지
 * 않고 답의 종류로 돌려준다. 로그인은 (저장소, 연결)마다다(032 46절). storage 는 부른 작업이 있는 저장소의 이름이다.
 */
export interface LinkAuth {
  /** 이 호출에 실을 토큰. 끝날 때가 되었으면 다시 받아 본다. */
  before(storage: string, name: string, def: HttpConnectionDef): Promise<AuthStep>;
  /** 서버가 401 을 주었다. sent 는 실었던 토큰이다. reject 면 실은 토큰을 버리고 승인을 다시 받는다(다시 받은 토큰도 거절된 때). */
  unauthorized(storage: string, name: string, def: HttpConnectionDef, challenge: AuthChallenge, sent: string | null, reject: boolean): Promise<AuthStep>;
  /** 인증 정보를 실은 호출이 응답을 받았다. 기다리던 승인은 지난 것이다. */
  settled(storage: string, name: string): void;
  /** 저장소를 주지 않은 부름(작업 없이 도는 것)이 쓰는 기본 저장소의 이름(032 46.2절 3번). */
  defaultStorage(): string;
}

/** 한 호출의 선택. storage 는 그 호출의 로그인과 HTTP 세션을 고르는 저장소 이름이다. 빼면 기본 저장소다(032 46.2절 3번). */
export interface CallOptions {
  storage?: string;
  timeoutMs?: number;
}

/** 검사하지 않고 받는다. SDK 의 자동 검사는 맞지 않는 응답을 버리므로 원문을 남길 수 없기 때문이다. 검사는 같은 검사기로 따로 한다. */
const RAW_RESULT = z.unknown();

/** 연결 거부처럼 요청이 서버에 닿지 않았음이 분명한 네트워크 오류. */
const UNREACHED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOENT']);

function errorCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i += 1) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function messageOf(e: unknown): string {
  const code = errorCode(e);
  const text = e instanceof Error ? e.message : String(e);
  return code && !text.includes(code) ? `${text} (${code})` : text;
}

/** 서버가 401 로 인증을 요구했다. 서버는 그 요청을 처리하지 않았다. */
function unauthorizedError(e: unknown): boolean {
  return e instanceof StreamableHTTPError && e.code === 401;
}

/** 사람이 인증 정보 파일에 Authorization 헤더를 적었으면 그 값을 쓰고 OAuth 를 하지 않는다. */
function hasAuthorization(secrets: ConnectionSecrets | null): boolean {
  return Object.keys(secrets?.headers ?? {}).some((k) => k.toLowerCase() === 'authorization');
}

/** WWW-Authenticate 의 resource_metadata 와 scope(RFC 9728, MCP 인증 규격). */
function challengeOf(res: Response): AuthChallenge {
  const header = res.headers.get('www-authenticate') ?? '';
  if (!/^bearer\s/i.test(header)) return {};
  const field = (name: string) => new RegExp(`${name}=(?:"([^"]*)"|([^\\s,]+))`).exec(header)?.slice(1).find((x) => x !== undefined);
  const resourceMetadataUrl = field('resource_metadata');
  const scope = field('scope');
  return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
}

/** 한 번 부른 결과. unauthorized 는 안에서만 쓴다. */
type Attempt = CallOutcome | { kind: 'unauthorized' };

/**
 * 연결은 이름마다 하나를 붙여 둔다. 표준 입출력 서버의 작업(job)이 프로세스와 함께 사라지지 않게 하기 위해서다. 같은 이름의 정의나
 * 인증 정보가 바뀌어 새 연결을 붙이면 옛 연결은 닫는다(표준 입출력의 옛 프로세스 포함). 옛 서버가 알림 줄기를 끊어 옛 연결이 스스로
 * 다시 이을 때 새 연결의 토큰을 싣지 않게 하기 위해서다.
 * HTTP 연결은 (저장소, 연결)마다 하나를 붙여 둔다(032 46.4절 3번). 한 세션에 다른 저장소의 토큰이 실리지 않게 하기 위해서다. 표준 입출력 연결은
 * OAuth 가 없어 저장소와 상관없이 이름마다 하나다.
 */
export class LinkClient {
  private readonly clients = new Map<string, Promise<Client>>();
  /** 자리(slot)마다 지금 붙여 둔 연결의 키. 자리는 HTTP 면 (저장소, 연결), 표준 입출력이면 연결 이름이다. */
  private readonly current = new Map<string, string>();
  /**
   * 붙여 둔 연결(이름, 정의, 인증 정보의 키)마다 지금 실을 OAuth 토큰과 마지막 401 의 안내. 토큰은 그 연결이 그 정의의 주소와 같은
   * origin 으로 보내는 요청에만 실린다.
   */
  private readonly bearers = new Map<string, { token: string | null; challenge: AuthChallenge }>();
  /** 표준 입출력 서버의 줄 하나가 읽기 버퍼 한도를 넘어 닫힌 연결(032 31.10절). 그 연결에서 끊긴 요청은 크기 한도로 알린다. */
  private readonly overflowed = new WeakSet<Client>();

  constructor(
    private readonly transports: TransportFactory = defaultTransport,
    readonly timeoutMs = 60_000,
    private readonly auth: LinkAuth | null = null,
    /** 바깥과 주고받는 동안의 표시(external-links.md 11절 6번). 도구 호출마다 시작과 끝을 알린다. */
    readonly activity: LinkActivity = new LinkActivity(),
  ) {}

  /**
   * 정의나 인증 정보가 바뀌면 다른 연결이다. 키에는 인증 정보의 해시만 넣는다. 메시지 표의 경로는 붙는 방법이 아니라 넣지 않는다.
   * OAuth 로 받은 토큰도 넣지 않는다. 토큰을 다시 받아도 같은 연결을 쓰고, 새 토큰은 다음 요청부터 실린다. 앞머리는 자리(slotOf)다.
   */
  private key(slot: string, def: ConnectionDef, secrets: ConnectionSecrets | null): string {
    return `${slot}\n${canonicalJson(callDef(def))}\n${createHash('sha256').update(canonicalJson(withoutOAuth(secrets) ?? {})).digest('hex')}`;
  }

  /** 붙여 둔 연결의 자리. HTTP 는 (저장소, 연결)마다, 표준 입출력은 연결 이름마다다. */
  private slotOf(storage: string, name: string, def: ConnectionDef): string {
    return def.transport === 'http' ? `http\n${storage}\n${name}` : `stdio\n${name}`;
  }

  /** 기본 저장소의 이름. OAuth 를 맡은 쪽이 없으면 정해 둔 이름이다. */
  private defaultStorage(): string {
    return this.auth?.defaultStorage() ?? DEFAULT_STORAGE;
  }

  private bearer(key: string): { token: string | null; challenge: AuthChallenge } {
    let b = this.bearers.get(key);
    if (!b) {
      b = { token: null, challenge: {} };
      this.bearers.set(key, b);
    }
    return b;
  }

  /**
   * 붙여 둔 연결 하나의 fetch. 요청 주소가 그 정의의 주소와 같은 origin 이고 사람이 적은 Authorization 헤더가 없을 때만 지금 토큰을 싣고,
   * 401 이면 WWW-Authenticate 를 기억한다. 받는 응답 하나는 4MB 까지만 읽는다(032 31.10절).
   */
  private fetchFor(key: string, def: HttpConnectionDef): FetchLike {
    const b = this.bearer(key);
    const origin = new URL(def.url).origin;
    return limitedFetch(async (url, init) => {
      const headers = new Headers(init?.headers);
      if (b.token && !headers.has('authorization') && new URL(String(url)).origin === origin) headers.set('authorization', `Bearer ${b.token}`);
      const res = await fetch(url, { ...init, headers });
      if (res.status === 401) b.challenge = challengeOf(res);
      return res;
    });
  }

  /** 같은 자리의 앞 연결을 닫는다. 정의나 인증 정보가 바뀌어 다른 키의 연결을 붙일 때 부른다. */
  private retire(slot: string, key: string): void {
    const old = this.current.get(slot);
    this.current.set(slot, key);
    if (old === undefined || old === key) return;
    const p = this.clients.get(old);
    this.clients.delete(old);
    this.bearers.delete(old);
    p?.then((c) => c.close()).catch(() => {});
  }

  /**
   * 그 저장소의 HTTP 세션을 닫는다(032 46.5절 4번, 46.3절 3번). connection 을 주면 그 연결의 것만이다. 로그아웃하거나 저장소를 지운 뒤 부른다.
   * 다음 호출은 새 세션을 붙이고 지금의 로그인(없으면 토큰 없음)을 싣는다. 표준 입출력 연결은 저장소와 상관없어 닫지 않는다.
   */
  closeLogin(storage: string, connection?: string): void {
    const head = connection === undefined ? `http\n${storage}\n` : `http\n${storage}\n${connection}`;
    for (const [slot, key] of [...this.current]) {
      if (connection === undefined ? !slot.startsWith(head) : slot !== head) continue;
      this.current.delete(slot);
      const p = this.clients.get(key);
      this.clients.delete(key);
      this.bearers.delete(key);
      p?.then((c) => c.close()).catch(() => {});
    }
  }

  private open(key: string, slot: string, name: string, def: ConnectionDef, secrets: ConnectionSecrets | null): Promise<Client> {
    let p = this.clients.get(key);
    if (!p) {
      this.retire(slot, key);
      p = (async () => {
        const client = new Client({ name: 'aic-link', version: '0.1.0' });
        const transport = await this.transports(name, def, withoutOAuth(secrets), def.transport === 'http' ? { fetch: this.fetchFor(key, def) } : undefined);
        // 연결이 닫히면 다음 호출이 다시 붙는다.
        client.onclose = () => {
          if (this.clients.get(key) === p) this.clients.delete(key);
        };
        client.onerror = (e) => {
          if (stdioOverflow(e)) this.overflowed.add(client);
        };
        await client.connect(transport, { timeout: this.timeoutMs });
        return client;
      })();
      this.clients.set(key, p);
      p.catch(() => {
        if (this.clients.get(key) === p) this.clients.delete(key);
      });
    }
    return p;
  }

  /**
   * 도구 하나를 부른다. 던지지 않고 결과의 종류로 돌려준다. HTTP 연결이 401 을 주면 OAuth 를 맡은 쪽에 묻는다. 다시 받은 토큰이면 한 번
   * 더 부르고, 그것도 401 이면 토큰을 버리고 승인을 다시 받는다. 401 은 서버가 요청을 받지 않은 것이므로 다시 불러도 두 번 적용되지 않는다.
   * 로그인과 HTTP 세션은 opts.storage 의 것이다(032 46.2절). 빼면 기본 저장소다.
   * 바깥에 닿으면(연결을 열거나 요청을 보내거나 토큰을 다시 받으면) 호출 하나로 화면에 알린다(external-links.md 11절 6번). 응답을 받았고 그것이
   * 도구의 오류(isError)가 아니면 성공으로 알린다. 기다리는 승인이 있어 바깥에 닿지 않고 끝나면 알리지 않는다.
   */
  call(name: string, def: ConnectionDef, secrets: ConnectionSecrets | null, tool: string, args: Record<string, unknown>, opts: CallOptions = {}): Promise<CallOutcome> {
    return this.activity.track(
      name,
      TOOL_ACTIONS[tool] ?? 'send',
      () => this.callOnce(name, def, secrets, tool, args, opts),
      (out) => out.kind === 'response' && (out.result as { isError?: unknown } | null)?.isError !== true,
    );
  }

  private async callOnce(name: string, def: ConnectionDef, secrets: ConnectionSecrets | null, tool: string, args: Record<string, unknown>, opts: CallOptions): Promise<CallOutcome> {
    const storage = opts.storage ?? this.defaultStorage();
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const manual = hasAuthorization(secrets);
    const oauth = def.transport === 'http' && this.auth && !manual ? this.auth : null;
    const slot = this.slotOf(storage, name, def);
    const key = this.key(slot, def, secrets);
    const b = this.bearer(key);
    if (oauth && def.transport === 'http') {
      const step = await oauth.before(storage, name, def);
      if (step.kind !== 'token') return stepOutcome(step);
      b.token = step.token;
    }
    let out = await this.attempt(key, slot, name, def, secrets, tool, args, timeoutMs);
    if (out.kind === 'unauthorized') {
      if (!oauth || def.transport !== 'http') return { kind: 'not_sent', message: `The server of connection ${name} asked for authentication (HTTP 401). Check the values in the credentials file` };
      const step = await oauth.unauthorized(storage, name, def, b.challenge, b.token, false);
      if (step.kind !== 'token') return stepOutcome(step);
      b.token = step.token;
      out = await this.attempt(key, slot, name, def, secrets, tool, args, timeoutMs);
      if (out.kind === 'unauthorized') {
        const last = await oauth.unauthorized(storage, name, def, b.challenge, b.token, true);
        return last.kind === 'failed' ? stepOutcome(last) : { kind: 'approval_required' };
      }
    }
    if (def.transport === 'http' && (out.kind === 'response' || out.kind === 'rpc_error') && (manual || b.token)) this.auth?.settled(storage, name);
    return out;
  }

  private async attempt(key: string, slot: string, name: string, def: ConnectionDef, secrets: ConnectionSecrets | null, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<Attempt> {
    // 여기서부터 바깥에 닿는다(표준 입출력이면 명령을 실행하고, HTTP 면 연결 주소로 보낸다)
    this.activity.touch();
    let client: Client;
    try {
      client = await this.open(key, slot, name, def, secrets);
    } catch (e) {
      if (unauthorizedError(e)) return { kind: 'unauthorized' };
      return { kind: 'not_sent', message: `Could not connect to connection ${name}: ${messageOf(e)}` };
    }
    // 응답이 크기 한도를 넘으면 한도를 둔 fetch 가 이 요청을 그만두게 한다(032 31.10절).
    const scope = new AbortController();
    try {
      const result = await responseScope.run(scope, () => client.request({ method: 'tools/call', params: { name: tool, arguments: args } }, RAW_RESULT, { timeout: timeoutMs, signal: scope.signal }));
      return { kind: 'response', result };
    } catch (e) {
      // 응답이 크기 한도를 넘어 읽기를 멈췄다. 서버는 요청을 받았으므로 적용했는지 모른다. 연결은 버리고 다시 붙는다.
      if (scope.signal.reason instanceof ResponseTooLargeError || e instanceof ResponseTooLargeError) return this.dropped(key, { kind: 'lost', message: responseTooLargeText(), tooLarge: true });
      // 401 은 서버가 요청을 받지 않은 것이다. 붙여 둔 연결은 그대로 두고 토큰만 바꿔 다시 부른다.
      if (unauthorizedError(e)) return { kind: 'unauthorized' };
      if (e instanceof McpError) {
        // 시간 한도는 연결을 끊지 않는다. 표준 입출력 서버를 죽이면 하던 작업이 반쯤 멈출 수 있기 때문이다.
        if (e.code === ErrorCode.RequestTimeout) return { kind: 'lost', message: `No response within ${timeoutMs}ms` };
        if (e.code === ErrorCode.ConnectionClosed) {
          if (this.overflowed.has(client)) return this.dropped(key, { kind: 'lost', message: responseTooLargeText(), tooLarge: true });
          return this.dropped(key, { kind: 'lost', message: `The connection closed before a response: ${e.message}` });
        }
        return { kind: 'rpc_error', code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) };
      }
      const code = errorCode(e);
      if (code && UNREACHED.has(code)) return this.dropped(key, { kind: 'not_sent', message: `Could not reach connection ${name}: ${messageOf(e)}` });
      return this.dropped(key, { kind: 'lost', message: `Failed after sending: ${messageOf(e)}` });
    }
  }

  /** 전송이 어긋난 연결은 버리고 다음 호출이 다시 붙게 한다. */
  private dropped(key: string, out: CallOutcome): CallOutcome {
    const p = this.clients.get(key);
    this.clients.delete(key);
    p?.then((c) => c.close()).catch(() => {});
    return out;
  }

  async close(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    this.current.clear();
    await Promise.all(all.map((p) => p.then((c) => c.close()).catch(() => {})));
  }
}

/** OAuth 의 답을 호출 결과로. 승인을 준비하지 못한 글은 승인 서버의 응답이 섞일 수 있어 연결의 글로 둔다. */
function stepOutcome(step: Exclude<AuthStep, { kind: 'token' }>): CallOutcome {
  return step.kind === 'approval' ? { kind: 'approval_required' } : { kind: 'not_sent', message: step.message };
}
