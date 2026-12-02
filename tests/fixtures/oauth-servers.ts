// OAuth 시험용 서버 둘(032 31.6절). 가짜 승인 서버(metadata, 동적 등록, authorize, token)와 Bearer 를 요구하는 가짜 MCP 서버를 서로
// 다른 포트에 띄운다. MCP 서버의 도구 넷은 link-server.ts 의 LinkTestServer 를 그대로 쓰고, 이 파일은 그 앞에 인증만 더한다. 받은 요청
// (주소, Authorization, 등록, 토큰 요청)을 남겨 시험이 확인한다. 실제 바깥 서비스에는 붙지 않는다.
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { LinkTestServer } from './link-server.ts';

const b64url = (b: Buffer) => b.toString('base64url');
const sha256 = (s: string) => b64url(createHash('sha256').update(s).digest());
const token = (prefix: string) => `${prefix}-${randomBytes(24).toString('hex')}`;

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: http.ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

const isLoopbackHttp = (u: string) => {
  try {
    const url = new URL(u);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
};

export interface FakeAuthOptions {
  /** metadata 에 덧씌우는 칸(끝점을 바꾸거나 issuer 를 틀리게 하는 시험). base 를 받아 만든다. */
  metadata?: (base: string) => Record<string, unknown>;
  /** metadata 의 scopes_supported. 빼면 read, write, offline_access 다. */
  scopes?: string[];
  /** access token 의 수명(초). */
  expiresIn?: number;
  /** 돌아오는 주소에 싣는 iss. 'omit' 이면 싣지 않고, 글이면 그 값을, 함수면 issuer 를 받아 만든 값을 싣는다. 빼면 issuer 다. */
  iss?: 'omit' | string | ((issuer: string) => string);
  /** 미리 만든 client id. 돌아오는 주소는 loopback http 면 받는다. */
  preregistered?: string[];
  /**
   * 토큰 철회 끝점(RFC 7009, 032 46.5절). 'ok' 면 metadata 에 revocation_endpoint 를 밝히고 받은 토큰을 무른다. 'fail' 이면 밝히되 503 으로 답한다.
   * 빼면 밝히지 않는다.
   */
  revocation?: 'ok' | 'fail';
}

interface Grant {
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource: string | null;
  scope: string | null;
  used: boolean;
}

/** 가짜 승인 서버. 등록, 승인, 토큰 바꾸기를 기억하고 MCP 서버가 토큰을 물으면 답한다. */
export class FakeAuthServer {
  base = '';
  readonly registrations: Array<Record<string, unknown>> = [];
  readonly authorizeRequests: URL[] = [];
  readonly tokenRequests: Array<Record<string, string>> = [];
  /** 받은 토큰 철회 요청의 몸. */
  readonly revocationRequests: Array<Record<string, string>> = [];
  /** 이 서버가 받은 모든 요청의 경로. 거절해야 할 승인 서버가 요청을 받았는지 본다. */
  readonly hits: string[] = [];
  private readonly clients = new Map<string, { redirectUris: string[] }>();
  private readonly grants = new Map<string, Grant>();
  private readonly access = new Map<string, { clientId: string; resource: string | null; revoked: boolean }>();
  private readonly refresh = new Map<string, { clientId: string; resource: string | null; scope: string | null }>();
  /** 다음 refresh_token 요청을 invalid_grant 로 거절한다. */
  failRefresh = false;
  /** 붙잡아 둔 토큰 요청의 수(holdTokens). 몸은 이미 읽었고 답은 놓아 줄 때까지 기다린다. */
  heldTokens = 0;
  private hold: Promise<void> | null = null;
  private server: http.Server | null = null;

  /**
   * 이 뒤의 토큰 요청(code 바꾸기와 다시 받기)을 붙잡는다. 돌려준 함수를 부르면 놓아 주고, 붙잡힌 요청은 그때 처리해 답한다. 토큰을 바꾸는 사이에
   * 일어나는 일(로그아웃)을 시험이 끼워 넣는다.
   */
  holdTokens(): () => void {
    let release = () => {};
    this.hold = new Promise<void>((done) => {
      release = () => {
        this.hold = null;
        done();
      };
    });
    return () => release();
  }

  constructor(readonly options: FakeAuthOptions = {}) {
    for (const id of options.preregistered ?? []) this.clients.set(id, { redirectUris: [] });
  }

  get issuer(): string {
    return this.base;
  }

  metadata(): Record<string, unknown> {
    return {
      issuer: this.base,
      authorization_endpoint: `${this.base}/authorize`,
      token_endpoint: `${this.base}/token`,
      registration_endpoint: `${this.base}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: this.options.scopes ?? ['read', 'write', 'offline_access'],
      authorization_response_iss_parameter_supported: this.options.iss === undefined,
      ...(this.options.revocation ? { revocation_endpoint: `${this.base}/revoke` } : {}),
      ...this.options.metadata?.(this.base),
    };
  }

  /** MCP 서버가 받은 토큰이 이 서버가 내준 살아 있는 access token 인가. */
  valid(accessToken: string): boolean {
    const a = this.access.get(accessToken);
    return !!a && !a.revoked;
  }

  /** 내준 access token 을 모두 무르게 한다. 끝난 토큰을 흉내 낸다. */
  revokeAll(): void {
    for (const a of this.access.values()) a.revoked = true;
  }

  get accessTokens(): string[] {
    return [...this.access.keys()];
  }

  get refreshTokens(): string[] {
    return [...this.refresh.keys()];
  }

  /**
   * 사람이 승인 화면에서 승인한 것. 승인 주소를 따라가 돌아오는 주소(코어의 /oauth/callback 에 code, state, iss 를 단 것)를 돌려준다.
   * 브라우저 대신 시험이 부른다.
   */
  async approve(authorizationUrl: string): Promise<string> {
    const res = await fetch(authorizationUrl, { redirect: 'manual' });
    const location = res.headers.get('location');
    if (res.status !== 302 || !location) throw new Error(`승인 화면이 돌려보내지 않았다: ${res.status} ${await res.text()}`);
    return location;
  }

  async listen(): Promise<string> {
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((e) => sendJson(res, 500, { error: 'server_error', error_description: String(e) }));
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', () => done()));
    this.base = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this.base;
  }

  async close(): Promise<void> {
    const s = this.server;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((done) => s.close(() => done()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.base);
    this.hits.push(url.pathname);
    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') return sendJson(res, 200, this.metadata());
    if (req.method === 'POST' && url.pathname === '/register') {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      this.registrations.push(body);
      const uris = body.redirect_uris as string[];
      if (!Array.isArray(uris) || !uris.every(isLoopbackHttp)) return sendJson(res, 400, { error: 'invalid_redirect_uri' });
      const clientId = `client-${this.registrations.length}`;
      this.clients.set(clientId, { redirectUris: uris });
      return sendJson(res, 201, { ...body, client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), token_endpoint_auth_method: 'none' });
    }
    if (req.method === 'GET' && url.pathname === '/authorize') {
      this.authorizeRequests.push(url);
      const q = url.searchParams;
      const client = this.clients.get(q.get('client_id') ?? '');
      const redirectUri = q.get('redirect_uri') ?? '';
      const allowed = client && (client.redirectUris.length ? client.redirectUris.includes(redirectUri) : isLoopbackHttp(redirectUri));
      if (!allowed || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) {
        return sendJson(res, 400, { error: 'invalid_request' });
      }
      const code = token('code');
      this.grants.set(code, { clientId: q.get('client_id')!, redirectUri, challenge: q.get('code_challenge')!, resource: q.get('resource'), scope: q.get('scope'), used: false });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      if (q.get('state')) back.searchParams.set('state', q.get('state')!);
      const iss = this.options.iss;
      if (iss !== 'omit') back.searchParams.set('iss', typeof iss === 'function' ? iss(this.issuer) : (iss ?? this.issuer));
      res.writeHead(302, { location: back.href });
      res.end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const p = Object.fromEntries(new URLSearchParams(await readBody(req)));
      this.tokenRequests.push(p);
      if (this.hold) {
        this.heldTokens += 1;
        await this.hold;
      }
      if (p.grant_type === 'authorization_code') {
        const g = this.grants.get(p.code ?? '');
        if (!g || g.used || g.clientId !== p.client_id || g.redirectUri !== p.redirect_uri || sha256(p.code_verifier ?? '') !== g.challenge || (g.resource ?? null) !== (p.resource ?? null)) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'code 가 맞지 않다' });
        }
        g.used = true;
        return sendJson(res, 200, this.issue(g.clientId, g.resource, g.scope));
      }
      if (p.grant_type === 'refresh_token') {
        const r = this.refresh.get(p.refresh_token ?? '');
        if (this.failRefresh || !r || r.clientId !== p.client_id) {
          this.failRefresh = false;
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'REFRESH-REFUSED-TEXT' });
        }
        this.refresh.delete(p.refresh_token);
        return sendJson(res, 200, this.issue(r.clientId, r.resource, r.scope));
      }
      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }
    if (req.method === 'POST' && url.pathname === '/revoke' && this.options.revocation) {
      const p = Object.fromEntries(new URLSearchParams(await readBody(req)));
      this.revocationRequests.push(p);
      if (this.options.revocation === 'fail') return sendJson(res, 503, { error: 'temporarily_unavailable' });
      // 다시 받는 토큰을 무르면 그 승인으로 내준 access token 도 무른다(RFC 7009 2.1절의 SHOULD 를 흉내 낸다)
      const r = this.refresh.get(p.token ?? '');
      if (r) {
        this.refresh.delete(p.token);
        for (const a of this.access.values()) if (a.clientId === r.clientId) a.revoked = true;
      }
      const a = this.access.get(p.token ?? '');
      if (a) a.revoked = true;
      res.writeHead(200).end();
      return;
    }
    sendJson(res, 404, { error: 'not_found' });
  }

  /** 토큰을 내준다. scope 에 offline_access 가 있으면 다시 받는 토큰도 준다. */
  private issue(clientId: string, resource: string | null, scope: string | null): Record<string, unknown> {
    const access = token('TEST_ONLY_AT');
    this.access.set(access, { clientId, resource, revoked: false });
    const out: Record<string, unknown> = { access_token: access, token_type: 'Bearer', expires_in: this.options.expiresIn ?? 3600, ...(scope ? { scope } : {}) };
    if (scope?.split(' ').includes('offline_access')) {
      const r = token('TEST_ONLY_RT');
      this.refresh.set(r, { clientId, resource, scope });
      out.refresh_token = r;
    }
    return out;
  }
}

export interface OAuthMcpOptions {
  /** resource metadata 의 authorization_servers 에 적을 주소. 빼면 승인 서버의 주소다(주소를 속이는 시험이 바꾼다). */
  authorizationServer?: string;
  /** resource metadata 의 scopes_supported. */
  scopes?: string[];
  /** 401 의 WWW-Authenticate 에 resource_metadata 를 싣는가. 빼면 싣는다. */
  advertise?: boolean;
}

/**
 * Bearer 를 요구하는 가짜 MCP 서버. 승인 서버가 내준 살아 있는 access token 이 없으면 401 과 WWW-Authenticate 를 주고, 있으면 LinkTestServer
 * 의 도구 넷으로 답한다(상태 없는 모드, 요청마다 서버와 전송을 새로 만든다). resource metadata(RFC 9728)를 낸다.
 */
export class OAuthMcpServer {
  base = '';
  /** 받은 MCP 요청의 주소(물음표 뒤 포함)와 Authorization. */
  readonly requests: Array<{ url: string; authorization: string | null; status: number }> = [];
  private server: http.Server | null = null;

  constructor(
    readonly tool: LinkTestServer,
    readonly authServer: FakeAuthServer,
    readonly options: OAuthMcpOptions = {},
  ) {}

  get resource(): string {
    return `${this.base}/mcp`;
  }

  get metadataUrl(): string {
    return `${this.base}/.well-known/oauth-protected-resource/mcp`;
  }

  async listen(): Promise<string> {
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: 'server_error' });
      });
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', () => done()));
    this.base = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this.base;
  }

  async close(): Promise<void> {
    const s = this.server;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((done) => s.close(() => done()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.base);
    if (req.method === 'GET' && url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return sendJson(res, 200, {
        resource: this.resource,
        authorization_servers: [this.options.authorizationServer ?? this.authServer.base],
        ...(this.options.scopes ? { scopes_supported: this.options.scopes } : {}),
      });
    }
    if (url.pathname !== '/mcp') return sendJson(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const authorization = req.headers.authorization ?? null;
    const bearer = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    const body = JSON.parse(await readBody(req));
    res.setHeader('connection', 'close');
    if (!bearer || !this.authServer.valid(bearer)) {
      this.requests.push({ url: req.url ?? '', authorization, status: 401 });
      const advertise = this.options.advertise !== false;
      return sendJson(res, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer${advertise ? ` resource_metadata="${this.metadataUrl}"` : ''}` });
    }
    this.requests.push({ url: req.url ?? '', authorization, status: 200 });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = this.tool.server();
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
