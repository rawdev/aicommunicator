// HTTP 연결의 OAuth(032 31.6절, 4.2절). MCP 인증 규격의 OAuth 가운데 AIC 가 붙을 수 있는 조건(link-tools.md 2절 9번)만 하고 MCP SDK 의
// OAuth 클라이언트(auth())로 한다. 코어에 특정 서비스의 코드를 넣지 않는다. 서버가 인증을 요구하면(401) 그 연결 주소의 resource metadata 가
// 가리킨 승인 서버를 찾아 검사하고, 동적 클라이언트 등록(공개 클라이언트, PKCE S256)을 한 뒤 승인 주소를 만들어 프로세스 안에 기억한다.
// 브라우저를 스스로 열지 않는다. 사람이 기본 화면의 [열기] 로 승인하면 코어의 /oauth/callback 으로 돌아오고, 기다리던 요청의 state 와
// iss 를 확인한 뒤에만 토큰을 바꿔 인증 정보 파일의 그 연결 아래에 적는다. client 정보와 토큰은 인증 정보 파일에, PKCE verifier 와
// 기다리는 승인 요청은 프로세스 안에만 둔다.
// 로그인은 (저장소, 연결)마다 하나다(032 46절). client 정보와 토큰은 그 연결 아래 oauthByStorage 의 저장소 이름 칸에 두고, 승인 대기와 한 번에
// 하나인 승인 받기도 (저장소, 연결)마다 둔다. 다른 저장소의 로그인으로 넘어가지 않는다.
// 믿지 않는 MCP 서버가 401 과 metadata 로 코어를 이 컴퓨터나 사설망의 다른 서비스로 부르게 하지 못하도록, 부르는 주소마다 origin 과
// 호스트를 검사한다. 다른 origin 으로 돌려보내는 응답(3xx)은 MCP SDK 가 따라가지 않는다.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import {
  auth,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { LinkActivity } from './activity.ts';
import type { AuthChallenge, AuthStep, LinkAuth } from './client.ts';
import {
  MIN_SECRET_LENGTH,
  oauthSecretValues,
  secretForms,
  storageLogin,
  withStorageLogin,
  type ConnectionSecrets,
  type HttpConnectionDef,
  type OAuthSecrets,
  type SecretStore,
} from './connections.ts';
import { limitedFetch } from './limit.ts';
import { DEFAULT_STORAGE } from '../store/routing.ts';

/** 기다리는 승인 요청의 수명(032 31.6절). 지나면 그 state 로는 토큰을 바꾸지 않는다. */
export const APPROVAL_TTL_MS = 10 * 60 * 1000;
/** 로그아웃의 토큰 철회(승인 서버 찾기 포함)를 기다리는 시간. 넘으면 철회하지 못한 것으로 본다(032 46.5절 4번). */
const REVOKE_TIMEOUT_MS = 10_000;

/**
 * (저장소, 연결) 하나의 열쇠. 승인 대기, 한 번에 하나인 승인 받기, 붙여 둔 HTTP 세션이 이것으로 나뉜다(032 46.4절). 연결 이름과 저장소 이름에는
 * 줄바꿈이 없다(CONNECTION_NAME, 저장소 이름 검사).
 */
export function loginKey(storage: string, connection: string): string {
  return `${storage}\n${connection}`;
}
/** access token 이 끝나기 이만큼 앞이면 미리 다시 받는다. */
const EXPIRY_SKEW_MS = 30_000;
/** 지울 값으로 기억하는 지난 토큰의 수. 다시 받아 파일에서 사라진 토큰이 늦은 응답에 섞여 와도 지운다. */
const KEEP_SEEN = 64;

/** AI 에게 가는 승인 안내. 코어가 쓴 글이고 승인 주소를 넣지 않는다(032 31.6절). */
export const APPROVAL_TEXT = 'Connection approval is needed. The person must approve it on the external connection screen';

/**
 * 기본 화면 읽기의 승인 칸(032 31.6절). url 은 사람 참여자의 화면 읽기에만 싣는다. AI 의 읽기에는 승인이 필요하다는 사실(연결 이름과 때)만
 * 간다. since 는 승인이 필요해진 때다.
 */
export interface LinkApprovalView {
  connection: string;
  /** 승인을 기다리는 로그인의 저장소(032 46.4절). 승인하면 이 저장소의 작업만 그 로그인을 쓴다. */
  storage: string;
  since: string;
  url?: string;
  /** 승인 화면의 호스트. 사람이 [열기] 를 누르기 전에 어디로 가는지 본다. url 이 있을 때만 있다. */
  host?: string;
}

/**
 * 승인 서버의 주소와 끝점으로 받는 주소. https 만 받고, 시험을 위해 127.0.0.1 과 localhost 는 http 도 받는다(032 31.6절). OAuth 를 쓰는
 * 연결 주소와 resource metadata 주소에도 같은 규칙을 쓴다. 토큰이 평문으로 바깥에 나가지 않게 하기 위해서다.
 */
export function oauthUrlAllowed(value: string | URL | undefined): boolean {
  if (value === undefined) return false;
  let u: URL;
  try {
    u = new URL(String(value));
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
}

/** 호스트 이름을 주소들로 푼다. 시험이 바꿔 끼운다. */
export type HostResolver = (host: string) => Promise<string[]>;

const resolveHost: HostResolver = async (host) => (await dns.promises.lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** URL 의 호스트에서 IPv6 의 대괄호를 뗀 것. */
function bareHost(u: URL): string {
  return u.hostname.startsWith('[') && u.hostname.endsWith(']') ? u.hostname.slice(1, -1) : u.hostname;
}

/** 이 컴퓨터를 가리키는 호스트 이름인가(localhost, 그 아래 이름). 주소로 적은 loopback 은 closedAddress 가 본다. */
function loopbackName(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost');
}

/** IPv4 주소를 32비트 수로. */
function ipv4Number(ip: string): number {
  return ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
}

/** IPv4 가 그 망(base/bits) 안인가. */
function inV4(ip: string, base: string, bits: number): boolean {
  const size = 2 ** (32 - bits);
  return Math.floor(ipv4Number(ip) / size) === Math.floor(ipv4Number(base) / size);
}

/** IPv6 주소를 16비트 여덟 마디로. 끝에 IPv4 로 적은 것(::ffff:1.2.3.4)도 푼다. 주소가 아니면 null 이다. */
function ipv6Words(ip: string): number[] | null {
  let s = ip.replace(/%.*$/, '');
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    s = `${s.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const words = halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (words.length !== 8 || !words.every((w) => /^[0-9a-f]{1,4}$/i.test(w))) return null;
  return words.map((w) => parseInt(w, 16));
}

/** 앞 96비트가 IPv4 를 담는 IPv6(::ffff:a.b.c.d 나 ::a.b.c.d)면 그 IPv4. */
function embeddedV4(words: number[]): string | null {
  if (!words.slice(0, 5).every((w) => w === 0) || (words[5] !== 0 && words[5] !== 0xffff)) return null;
  return [words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff].join('.');
}

/** 글자로 적은 IP 주소가 이 컴퓨터(127/8, ::1, 127/8 을 담은 IPv6)인가. 주소가 아니면 false 다. */
export function loopbackAddress(ip: string): boolean {
  const v = net.isIP(ip.replace(/%.*$/, ''));
  if (v === 4) return inV4(ip, '127.0.0.0', 8);
  if (v !== 6) return false;
  const words = ipv6Words(ip);
  if (!words) return false;
  if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return true;
  const v4 = embeddedV4(words);
  return v4 !== null && inV4(v4, '127.0.0.0', 8);
}

/** 바깥(인터넷)이 아닌 IPv4 망. 0.0.0.0/8, 사설(10/8, 172.16/12, 192.168/16), loopback, 링크 로컬이다. */
const CLOSED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
];

/**
 * 글자로 적은 IP 주소가 바깥이 아닌 곳을 가리키는가. CLOSED_V4 와, IPv6 의 ::, ::1, 링크 로컬(fe80::/10), 고유 로컬(fc00::/7), 그리고
 * IPv4 로 적은 IPv6(::ffff:a.b.c.d 와 ::a.b.c.d, 담은 IPv4 와 상관없이)다. 주소가 아니면 false 다.
 */
export function closedAddress(ip: string): boolean {
  const v = net.isIP(ip.replace(/%.*$/, ''));
  if (v === 4) return CLOSED_V4.some(([base, bits]) => inV4(ip, base, bits));
  if (v !== 6) return false;
  const words = ipv6Words(ip);
  if (!words) return false;
  if (embeddedV4(words) !== null) return true;
  return (words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xfe00) === 0xfc00;
}

/** 연결 주소가 이 컴퓨터(loopback)인가. 127.0.0.1, localhost, ::1 같은 것이다. */
function loopbackUrl(u: URL): boolean {
  const host = bareHost(u);
  return loopbackName(host) || loopbackAddress(host);
}

/**
 * OAuth 로 부를 주소(resource metadata, 승인 서버, 끝점)의 호스트 검사. 연결 주소(from)를 기준으로 한다.
 * - loopback 을 가리키는 주소는 연결 주소 자신이 loopback 일 때만 받는다.
 * - 연결 주소가 loopback 이 아니면, 연결 주소와 같은 origin 이 아닌 주소는 바깥이 아닌 곳(CLOSED)을 가리키지 못한다. 글자로 적은 IP 는
 *   바로 보고, 호스트 이름은 풀어서 나온 주소를 모두 본다. 연결 주소와 같은 origin 은 사람이 정한 곳이고 코어가 이미 부르는 곳이라 보지
 *   않는다(사내망의 MCP 서버도 승인을 받을 수 있게).
 * 풀어 본 주소와 실제로 붙는 주소 사이의 틈(DNS 를 다시 풀 때 바뀌는 것)은 막지 못한다. 걸리면 까닭을 던진다.
 */
async function checkHost(target: URL, from: URL, what: string, resolve: HostResolver): Promise<void> {
  const host = bareHost(target);
  const fromLoopback = loopbackUrl(from);
  if (loopbackUrl(target)) {
    must(fromLoopback, `${what} points to this computer (loopback). It is accepted only when the connection address is this computer`);
    return;
  }
  if (fromLoopback || target.origin === from.origin) return;
  if (net.isIP(host) !== 0) {
    must(!closedAddress(host), `${what} points to an address of this computer or a private network`);
    return;
  }
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new SetupError(`Could not resolve the host of ${what} to an address`);
  }
  must(addresses.length > 0, `Could not resolve the host of ${what} to an address`);
  must(!addresses.some(closedAddress), `The host of ${what} resolves to an address of this computer or a private network`);
}

/**
 * 승인 서버 식별자 둘이 같은가. 글자가 정확히 같아야 한다. 승인 서버 metadata 의 issuer 는 찾은 issuer 식별자(resource metadata 의
 * authorization_servers 에 적힌 원문)와 같아야 하고(RFC 8414 3.3절), 돌아온 iss 도 그 식별자와 단순 글자 비교로 같아야 한다(RFC 9207
 * 2.4절). 주소로 고쳐 읽지 않고(대소문자, 기본 포트) 끝의 / 차이도 같은 것으로 보지 않는다. 네트워크 주소의 origin 검사는 discover 가 따로 한다.
 */
export function sameIssuer(a: string, b: string): boolean {
  return a === b;
}

/**
 * 청할 scope(032 31.6절). 연결 정의의 scope 가 있으면 그것만 쓴다. 없으면 401 의 WWW-Authenticate 가 밝힌 scope, 그것도 없으면 resource
 * metadata 의 scopes_supported 를 쓰고, 승인 서버가 offline_access 를 밝혔으면 더한다(다시 받는 토큰이 나오게). 아무것도 없으면 scope 를
 * 보내지 않는다.
 */
export function chooseScope(defScope: string | undefined, challenge: string | undefined, resourceScopes: readonly string[] | undefined, serverScopes: readonly string[] | undefined): string | undefined {
  if (defScope) return defScope;
  const words = (challenge ?? resourceScopes?.join(' ') ?? '').split(/\s+/).filter(Boolean);
  if (serverScopes?.includes('offline_access') && !words.includes('offline_access')) words.push('offline_access');
  return words.length ? [...new Set(words)].join(' ') : undefined;
}

/** 승인을 준비하지 못한 까닭. 승인 서버가 준 글이 섞일 수 있으므로 사람의 화면에만 간다. */
class SetupError extends Error {}

function must(ok: boolean, why: string): void {
  if (!ok) throw new SetupError(why);
}

const randomToken = () => randomBytes(32).toString('base64url');
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** 기다리는 승인 요청 하나. (저장소, 연결)마다 하나다. verifier 와 state 는 프로세스 안에만 있다. */
interface Pending {
  storage: string;
  connection: string;
  /** 이 요청을 만든 때의 로그인 세대. 그 뒤 로그아웃했으면 돌아와도 로그인이 되지 않는다. */
  generation: string;
  state: string;
  verifier: string;
  url: string;
  /** 승인이 필요해진 때. 요청을 새로 만들어도 그대로 둔다. */
  since: string;
  /** 이 요청을 만든 때(밀리초). 10분이 지나면 버린다. */
  createdAt: number;
  /** 승인을 받는 연결의 정의. 정의가 바뀌면 다른 요청이다. */
  serverUrl: string;
  clientId: string | undefined;
  defScope: string | undefined;
  scope: string | undefined;
  redirectUri: string;
  /** 검사를 지난 승인 서버. 토큰은 이 승인 서버의 끝점에서만 바꾼다. */
  discovery: OAuthDiscoveryState;
  /** 돌아온 iss 와 견줄 승인 서버 식별자(metadata 의 issuer). */
  issuer: string;
  /** 승인 서버가 iss 를 꼭 싣는다고 밝혔는가(RFC 9207). 그러면 iss 가 없는 돌아옴을 받지 않는다. */
  issRequired: boolean;
}

/**
 * (저장소, 연결) 하나의 OAuthClientProvider. MCP SDK 의 auth() 가 부른다. client 정보와 토큰은 인증 정보 파일의 그 연결 아래 그 저장소의 칸에
 * 쓰고, 승인 주소와 verifier 는 이 객체에만 둔다. 승인 서버는 미리 검사한 discovery 만 쓴다. 브라우저를 열지 않고 승인 주소를 받아 둔다.
 * 만들 때의 로그인 세대(generation)를 쥐고, 그 사이 로그아웃해 세대가 바뀌었으면 client 정보와 토큰을 적지 않는다(032 46.8절 15번).
 */
class ConnectionProvider implements OAuthClientProvider {
  startedUrl: URL | null = null;
  startedState: string | null = null;
  startedVerifier: string | null = null;
  /** 세대가 바뀌어 쓰기를 버린 적이 있다. 이 승인 받기는 로그인이 되지 않는다. */
  stale = false;

  constructor(
    private readonly owner: LinkOAuth,
    private readonly storage: string,
    private readonly name: string,
    private readonly generation: string,
    private readonly target: { serverUrl: string; clientId: string | undefined },
    private readonly discovery: OAuthDiscoveryState,
    private readonly redirect: string,
    private readonly verifier?: string,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  /** 공개 클라이언트로 등록한다. client secret 없이 PKCE S256 으로 승인을 받는다. */
  get clientMetadata(): OAuthClientMetadata {
    return { redirect_uris: [this.redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_name: 'AIC' };
  }

  state(): string {
    this.startedState = randomToken();
    return this.startedState;
  }

  /** 연결 정의의 clientId 가 있으면 그것을 쓴다. 등록한 돌아오는 주소가 지금 것과 다르면 없는 것으로 보아 다시 등록한다. */
  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.target.clientId) return { client_id: this.target.clientId };
    const o = this.owner.stored(this.storage, this.name);
    if (!o?.client || o.redirectUri !== this.redirect) return undefined;
    return o.client as OAuthClientInformationMixed;
  }

  /** 만들 때의 세대가 지금 세대인가. 아니면 그 사이 로그아웃했거나 저장소를 잊은 것이라 쓰지 않는다. */
  private live(): boolean {
    if (this.owner.generation(this.storage, this.name) === this.generation) return true;
    this.stale = true;
    return false;
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    if (this.target.clientId || !this.live()) return;
    this.owner.update(this.storage, this.name, (o) => ({ ...o, client: info as OAuthSecrets['client'], redirectUri: this.redirect }));
  }

  tokens(): OAuthTokens | undefined {
    const o = this.owner.stored(this.storage, this.name);
    return o?.tokens && o.server === this.target.serverUrl ? (o.tokens as OAuthTokens) : undefined;
  }

  saveTokens(tokens: OAuthTokens): void {
    // 적지 않는 토큰도 이 프로세스가 받은 것이라 지울 값으로 기억한다
    this.owner.seen(tokens);
    if (!this.live()) return;
    const expiresAt = typeof tokens.expires_in === 'number' ? this.owner.now() + tokens.expires_in * 1000 : undefined;
    this.owner.update(this.storage, this.name, (o) => {
      const { expiresAt: _old, ...rest } = o;
      return { ...rest, server: this.target.serverUrl, tokens: tokens as OAuthSecrets['tokens'], ...(expiresAt !== undefined ? { expiresAt } : {}) };
    });
  }

  redirectToAuthorization(url: URL): void {
    this.startedUrl = url;
  }

  saveCodeVerifier(v: string): void {
    this.startedVerifier = v;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new SetupError('The pending approval request has no verifier');
    return this.verifier;
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    // 세대가 바뀌었으면 로그아웃이 이미 지웠다. 새 세대의 것을 건드리지 않는다
    if (!this.live()) return;
    if (scope === 'all' || scope === 'client') this.owner.update(this.storage, this.name, ({ client: _c, redirectUri: _r, ...o }) => o);
    if (scope === 'all' || scope === 'tokens') this.owner.dropTokens(this.storage, this.name);
  }

  /** 미리 검사한 승인 서버. SDK 가 다른 곳을 찾아 나서지 않게 한다. */
  discoveryState(): OAuthDiscoveryState {
    return this.discovery;
  }

  saveDiscoveryState(): void {
    // 검사한 것만 쓴다. SDK 가 보강한 것은 받지 않는다.
  }
}

/**
 * HTTP 연결들의 OAuth. LinkClient 가 호출마다 부르고(LinkAuth), 코어의 HTTP 서버가 돌아오는 주소를 넘긴다. 승인이 필요해지거나 끝나면
 * onChange 로 알린다. 로그인은 (저장소, 연결)마다다(032 46절). 저장소를 받지 않는 부름은 없고, 작업 없이 도는 부름은 부르는 쪽이 기본 저장소를 준다.
 */
export class LinkOAuth implements LinkAuth {
  /** 코어의 /oauth/callback 주소. 코어의 HTTP 서버가 포트를 안 뒤에 정한다. */
  private redirectUri: string | null = null;
  /** 열쇠는 loginKey(저장소, 연결)다. */
  private readonly pending = new Map<string, Pending>();
  private readonly running = new Map<string, Promise<AuthStep>>();
  private readonly spent: string[] = [];
  /**
   * (저장소, 연결)마다의 로그인 세대(032 46.8절 15번). 로그아웃이 올리고, 저장소를 잊으면 그 저장소의 세대(storageGenerations)를 올린다. 승인 받기,
   * 토큰 다시 받기, 돌아온 code 바꾸기는 시작할 때의 세대를 쥐고, 그 사이 세대가 바뀌었으면 받은 것을 적지 않는다. 그래서 로그아웃 뒤에 끝난
   * 바꾸기가 토큰을 다시 적어 로그인된 채 남지 않는다. 프로세스 안에만 둔다.
   */
  private readonly generations = new Map<string, number>();
  private readonly storageGenerations = new Map<string, number>();
  /** 승인이 필요해지거나 끝나거나 승인 요청이 바뀌거나 로그인을 지우면 부른다. */
  onChange: (storage: string, connection: string) => void = () => {};
  /** 사람의 승인이 돌아와 토큰을 적었을 때만 부른다(onChange 다음). 코어가 설명을 한 번 더 읽는다(032 44.4절). */
  onAuthorized: (storage: string, connection: string) => void = () => {};
  /**
   * 기본 저장소의 이름. 옛 oauth 칸을 옮길 곳이고(032 46.3절 2번), 저장소를 주지 않은 LinkClient 의 부름이 쓴다(46.2절 3번). 여러 저장소를 여는
   * 코어는 Links 가 엔진의 것으로 바꾼다.
   */
  defaultStorage: () => string = () => DEFAULT_STORAGE;
  /**
   * 바깥과 주고받는 동안의 표시(external-links.md 11절 6번). 승인 서버와 resource metadata 로 나가는 요청은 모두 fetchFn 을 지나며 이것에
   * 알린다. 도구 호출 안의 요청(토큰 다시 받기, 승인 준비)은 그 호출에 들고, 밖의 것(돌아온 승인의 토큰 바꾸기, 로그아웃의 철회)은 로그인과
   * 로그아웃으로 따로 알린다. Links 가 자기 것으로 바꾼다.
   */
  activity: LinkActivity = new LinkActivity();
  /** 승인 서버와 resource metadata 를 부르는 fetch. 받는 응답 하나는 4MB 까지만 읽는다(032 31.10절). */
  private readonly fetchFn: FetchLike;

  constructor(
    private readonly secrets: SecretStore,
    private readonly clock: () => number = Date.now,
    /**
     * 승인 서버와 resource metadata 를 부르는 fetch. 시험이 주소를 바꿔 끼운다. MCP SDK(1.32)는 이 fetch 로 부를 때 redirect 를 manual 로
     * 두고 같은 origin 안의 돌려보냄만 따라간다. 다른 origin 으로 돌려보내는 응답은 실패로 다룬다(tests/e2e/link-oauth.test.ts 가 본다).
     */
    fetchFn: FetchLike = (url, init) => fetch(url, init),
    /** 승인 서버의 호스트 이름을 주소로 푸는 함수. 시험이 바꿔 끼운다. */
    private readonly resolve: HostResolver = resolveHost,
  ) {
    // 나가는 요청은 빠짐없이 화면의 표시에 든다. 알리는 호출 밖의 요청은 그 요청 하나를 로그인으로 알린다
    this.fetchFn = limitedFetch((url, init) =>
      this.activity.request(
        () => fetchFn(url, init),
        (res) => res.status < 400,
      ),
    );
  }

  /** 코어의 HTTP 서버 주소(http://127.0.0.1:<포트>). 돌아오는 주소는 그 아래 /oauth/callback 이다. */
  setCallbackBase(base: string): void {
    this.redirectUri = `${base.replace(/\/$/, '')}/oauth/callback`;
  }

  get callbackUrl(): string | null {
    return this.redirectUri;
  }

  now(): number {
    return this.clock();
  }

  /** 그 (저장소, 연결)의 지금 로그인 세대. 저장소의 세대와 연결의 세대를 이은 글이다. */
  generation(storage: string, name: string): string {
    return `${this.storageGenerations.get(storage) ?? 0}.${this.generations.get(loginKey(storage, name)) ?? 0}`;
  }

  // 인증 정보 파일의 oauthByStorage 칸

  /**
   * 그 연결의 인증 정보. 옛 oauth 칸(저장소마다 나누기 전)이 있으면 기본 저장소의 것으로 옮겨 적고 옛 칸을 지운다(032 46.3절 2번). 기본 저장소에
   * 이미 로그인이 있으면 그것을 두고 옛 칸만 지운다.
   */
  private entry(name: string): ConnectionSecrets | null {
    const cur = this.secrets.get(name);
    if (cur?.oauth === undefined) return cur;
    const { oauth, oauthByStorage, ...rest } = cur;
    const storage = this.defaultStorage();
    const byStorage = storageLogin(oauthByStorage, storage) !== undefined ? oauthByStorage : withStorageLogin(oauthByStorage, storage, oauth);
    const next: ConnectionSecrets = { ...rest, ...(byStorage ? { oauthByStorage: byStorage } : {}) };
    this.secrets.set(name, next);
    return next;
  }

  /** 그 (저장소, 연결)의 로그인. 없으면 undefined 다. 다른 저장소의 것을 돌려주지 않는다. */
  stored(storage: string, name: string): OAuthSecrets | undefined {
    return storageLogin(this.entry(name)?.oauthByStorage, storage);
  }

  /** 그 (저장소, 연결)의 칸만 바꾼다. 사람이 적은 headers, env 와 다른 저장소, 다른 연결의 값은 그대로 둔다. 바꾼 칸이 비면 지운다. */
  update(storage: string, name: string, change: (o: OAuthSecrets) => OAuthSecrets): void {
    const cur = this.entry(name) ?? {};
    const byStorage = withStorageLogin(cur.oauthByStorage, storage, change({ ...storageLogin(cur.oauthByStorage, storage) }));
    const { oauthByStorage: _old, ...rest } = cur;
    this.secrets.set(name, { ...rest, ...(byStorage ? { oauthByStorage: byStorage } : {}) });
  }

  dropTokens(storage: string, name: string): void {
    if (this.stored(storage, name)?.tokens === undefined) return;
    this.update(storage, name, ({ tokens: _t, expiresAt: _e, ...o }) => o);
  }

  /** 그 (저장소, 연결)에 그 주소로 받은 토큰이 있는가. 외부 연결 화면이 [로그아웃] 을 보일지 정한다(032 46.5절 3번). */
  signedIn(storage: string, name: string, def: HttpConnectionDef): boolean {
    const o = this.stored(storage, name);
    return !!o?.tokens && o.server === def.url;
  }

  /** 이 프로세스가 받은 토큰을 지울 값으로 기억한다. */
  seen(tokens: OAuthTokens | OAuthSecrets['tokens'] | undefined): void {
    for (const v of oauthSecretValues(tokens ? { tokens: tokens as OAuthSecrets['tokens'] } : undefined)) {
      if (v.length < MIN_SECRET_LENGTH || this.spent.includes(v)) continue;
      this.spent.push(v);
      if (this.spent.length > KEEP_SEEN) this.spent.shift();
    }
  }

  /** 지울 값. 지금 파일에 없는 지난 토큰도 들고, 토큰마다 바꾼 모양(주소용, base64)도 든다(032 31.10절). */
  knownValues(): string[] {
    return [...new Set(this.spent.flatMap(secretForms))];
  }

  // LinkAuth

  async before(storage: string, name: string, def: HttpConnectionDef): Promise<AuthStep> {
    try {
      const o = this.stored(storage, name);
      // 토큰은 받을 때의 연결 주소로만 싣는다. 사람이 주소를 바꾸면 다른 서버에 토큰을 보내지 않는다.
      if (!o?.tokens || o.server !== def.url) return { kind: 'token', token: null };
      this.seen(o.tokens);
      if (o.expiresAt !== undefined && this.clock() >= o.expiresAt - EXPIRY_SKEW_MS && o.tokens.refresh_token) return await this.authorize(storage, name, def, {});
      return { kind: 'token', token: o.tokens.access_token };
    } catch (e) {
      return { kind: 'failed', message: `Could not read the OAuth token of connection ${name}: ${(e as Error).message}` };
    }
  }

  async unauthorized(storage: string, name: string, def: HttpConnectionDef, challenge: AuthChallenge, sent: string | null, reject: boolean): Promise<AuthStep> {
    try {
      const o = this.stored(storage, name);
      const now = o?.tokens && o.server === def.url ? o.tokens.access_token : null;
      // 그 사이 다른 호출이 토큰을 다시 받았으면 그것으로 한 번 더 부른다.
      if (!reject && now && now !== sent) return { kind: 'token', token: now };
      if (reject || (sent !== null && now === sent && !o?.tokens?.refresh_token)) this.dropTokens(storage, name);
      return await this.authorize(storage, name, def, challenge);
    } catch (e) {
      return { kind: 'failed', message: `Could not prepare OAuth for connection ${name}: ${(e as Error).message}` };
    }
  }

  settled(storage: string, name: string): void {
    if (this.pending.delete(loginKey(storage, name))) this.onChange(storage, name);
  }

  // 승인 칸

  /** 그 (저장소, 연결)이 사람의 승인을 기다리는가. AI 의 읽기에는 이 사실만 간다. */
  required(storage: string, name: string): boolean {
    return this.pending.has(loginKey(storage, name));
  }

  /**
   * 기본 화면 읽기의 승인 칸. 사람에게는 승인 주소를 싣는다. 요청이 10분을 넘었으면 버리고 같은 승인 서버로 새 state 와 verifier 의 요청을
   * 만들어 싣는다. AI 에게는 주소 없이 사실만 준다.
   */
  approval(storage: string, name: string, forHuman: boolean): LinkApprovalView | null {
    let p = this.pending.get(loginKey(storage, name));
    if (!p) return null;
    if (!forHuman) return { connection: name, storage, since: p.since };
    if (this.clock() - p.createdAt > APPROVAL_TTL_MS) p = this.renew(p);
    return { connection: name, storage, since: p.since, ...(oauthUrlAllowed(p.url) ? { url: p.url, host: new URL(p.url).host } : {}) };
  }

  // 로그아웃과 저장소 지우기(032 46.3절 3번, 46.5절)

  /**
   * 그 (저장소, 연결)의 client 정보, 토큰, 승인 대기를 지운다. 다른 저장소의 로그인과 사람이 적은 headers, env 는 그대로다. 지울 것이 있었으면
   * onChange 로 알린다. 그 뒤 토큰이 그 연결 주소에서 받은 것이고 승인 서버의 metadata 가 revocation_endpoint 를 밝혔으면 토큰 철회를 한 번
   * 부른다(RFC 7009). 철회는 이 컴퓨터의 로그인을 지운 뒤에 하므로 실패하거나 늦어도 로그인은 이미 지워져 있다. 철회했으면 true 다.
   * def 는 이 컴퓨터의 그 연결 정의이고, HTTP 연결이 아니거나 정의가 없으면 null 이다(그때는 철회하지 않는다).
   * 먼저 로그인 세대를 올린다. 그래서 지금 도는 승인 받기, 토큰 다시 받기, code 바꾸기는 끝나도 적지 않고, 다음 호출은 새 세대로 새로 시작한다.
   */
  async disconnect(storage: string, name: string, def: HttpConnectionDef | null): Promise<boolean> {
    this.bump(storage, name);
    const login = this.stored(storage, name);
    const waited = this.pending.delete(loginKey(storage, name));
    if (login !== undefined) this.update(storage, name, () => ({}));
    if (login !== undefined || waited) this.onChange(storage, name);
    const tokens = login?.tokens;
    if (!tokens || !def || login?.server !== def.url || !oauthUrlAllowed(def.url)) return false;
    this.seen(tokens);
    const clientId = def.clientId ?? login.client?.client_id;
    if (!clientId) return false;
    const token = tokens.refresh_token ?? tokens.access_token;
    const hint = tokens.refresh_token ? 'refresh_token' : 'access_token';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), REVOKE_TIMEOUT_MS);
      timer.unref?.();
    });
    // 철회는 로그아웃으로 화면에 알린다. 누가 어느 작업에서 했는지는 부른 쪽(Links.disconnect)이 정한다(external-links.md 11절 6번)
    const revoking = this.activity.track(name, 'logout', () => this.revoke(def, { token, hint, clientId, clientSecret: def.clientId ? undefined : login.client?.client_secret }), (ok) => ok);
    try {
      return await Promise.race([revoking.catch(() => false), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 토큰 철회(RFC 7009). 승인 서버는 승인을 받을 때와 같이 찾아 검사한다(discover). 401 이 알린 resource metadata 주소는 지금 없으므로 연결 주소의
   * 잘 알려진 주소만 본다. 철회 끝점도 다른 끝점처럼 https 이고 승인 서버와 같은 origin 이어야 한다. 다른 곳으로 돌려보내는 응답은 따라가지 않는다.
   */
  private async revoke(def: HttpConnectionDef, t: { token: string; hint: string; clientId: string; clientSecret: string | undefined }): Promise<boolean> {
    const discovery = await this.discover(def, {});
    const endpoint = (discovery.authorizationServerMetadata as { revocation_endpoint?: unknown } | undefined)?.revocation_endpoint;
    if (typeof endpoint !== 'string') return false;
    const body = new URLSearchParams({ token: t.token, token_type_hint: t.hint, client_id: t.clientId });
    if (t.clientSecret) body.set('client_secret', t.clientSecret);
    const res = await this.fetchFn(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString(), redirect: 'manual' });
    await res.arrayBuffer().catch(() => undefined);
    return res.ok;
  }

  /**
   * 그 저장소의 로그인을 모든 연결에서 지운다(032 46.3절 3번, 5번). 저장소를 목록에서 빼거나 그 저장소의 데이터베이스가 바뀌었을 때 부른다. 같은
   * 이름으로 다시 더한 저장소가 옛 계정을 이어받지 않게 한다. names 는 인증 정보 파일의 이름을 읽지 못할 때 볼 연결 이름이다. 토큰 철회는 하지
   * 않는다. 지운 (저장소, 연결)마다 onChange 로 알린다. 저장소의 세대를 올려 그 저장소에서 도는 승인 받기와 토큰 바꾸기가 끝나도 적지 않게 한다.
   */
  forgetStorage(storage: string, names: readonly string[] = []): string[] {
    this.storageGenerations.set(storage, (this.storageGenerations.get(storage) ?? 0) + 1);
    for (const key of [...this.running.keys()]) if (key.startsWith(`${storage}\n`)) this.running.delete(key);
    const all = new Set(names);
    for (const n of this.secrets.names?.() ?? []) all.add(n);
    for (const p of this.pending.values()) if (p.storage === storage) all.add(p.connection);
    const gone: string[] = [];
    for (const name of all) {
      const had = this.stored(storage, name) !== undefined;
      const waited = this.pending.delete(loginKey(storage, name));
      if (had) this.update(storage, name, () => ({}));
      if (had || waited) {
        gone.push(name);
        this.onChange(storage, name);
      }
    }
    return gone;
  }

  /**
   * 그 (저장소, 연결)의 로그인 세대를 올린다(로그아웃). 도는 승인 받기는 한 번에 하나로 묶어 둔 것(running)에서 빼서, 다음 호출이 앞 세대의 끝을
   * 기다리지 않고 새 세대로 시작하게 한다. 앞 세대의 승인 받기는 끝나도 적지 않는다.
   */
  private bump(storage: string, name: string): void {
    const key = loginKey(storage, name);
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.running.delete(key);
  }

  /** 같은 승인 서버, client, scope 로 새 state 와 PKCE verifier 의 요청을 만든다. 앞의 state 는 더 받지 않는다. 바깥을 부르지 않는다. */
  private renew(p: Pending): Pending {
    const verifier = randomToken();
    const state = randomToken();
    const url = new URL(p.url);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    const next: Pending = { ...p, state, verifier, url: url.href, createdAt: this.clock() };
    this.pending.set(loginKey(p.storage, p.connection), next);
    return next;
  }

  /** 받은 state 의 요청. 일정 시간 비교로 모든 요청과 견준다. */
  private byState(state: string): Pending | null {
    const got = digest(state);
    let hit: Pending | null = null;
    for (const p of this.pending.values()) if (timingSafeEqual(got, digest(p.state))) hit = p;
    return hit;
  }

  /**
   * 승인 서버에서 돌아온 것(032 31.6절). 키 없이 열리는 주소이므로 아무것이나 받아 적지 않는다. 받은 state 가 기다리는 요청의 것과 같을
   * 때만 보고, 그 요청은 결과와 상관없이 다시 쓰지 못하게 버린다. 10분이 지났거나, iss 가 기다리던 승인 서버가 아니거나, 승인 서버가 거절했거나,
   * 토큰을 바꾸지 못하면 실패다. 실패하면 새 state 로 승인 칸을 다시 보인다. 모르는 state 는 아무것도 바꾸지 않는다. 토큰은 그 요청이 검사한
   * 승인 서버의 token 끝점에서 PKCE verifier 로만 바꾼다. 토큰은 그 요청의 (저장소, 연결) 칸에만 적는다(032 46.4절 1번).
   * 요청을 만든 뒤나 code 를 바꾸는 사이에 로그아웃했으면(로그인 세대가 바뀜) 받은 토큰을 적지 않고 실패로 끝내며 새 승인 요청도 만들지 않는다.
   */
  async callback(params: URLSearchParams): Promise<boolean> {
    const state = params.get('state');
    if (!state || state.length > 512) return false;
    const p = this.byState(state);
    if (!p) return false;
    const key = loginKey(p.storage, p.connection);
    this.pending.delete(key);
    const live = () => this.generation(p.storage, p.connection) === p.generation;
    const fail = () => {
      // 토큰을 바꾸는 사이 같은 (저장소, 연결)의 새 요청이 생겼으면 그것을 둔다. 로그아웃한 뒤면 새 요청을 만들지 않는다.
      if (!this.pending.has(key) && live()) this.renew(p);
      this.onChange(p.storage, p.connection);
      return false;
    };
    // 로그아웃 앞에 만든 승인 요청은 로그인이 되지 않는다. 로그아웃이 요청을 지우므로 보통은 위에서 모르는 state 로 끝난다
    if (!live()) return fail();
    if (this.clock() - p.createdAt > APPROVAL_TTL_MS) return fail();
    const iss = params.get('iss');
    if (iss !== null ? !sameIssuer(iss, p.issuer) : p.issRequired) return fail();
    const code = params.get('code');
    if (params.has('error') || !code) return fail();
    const provider = new ConnectionProvider(this, p.storage, p.connection, p.generation, { serverUrl: p.serverUrl, clientId: p.clientId }, p.discovery, p.redirectUri, p.verifier);
    try {
      // 사람이 승인 화면에서 돌아온 것이라 사람이 시작한 로그인이다. 어느 작업에도 묶이지 않아 열린 모든 화면에 보인다(external-links.md 11절 6번)
      const result = await this.activity.within({ document: null, by: 'person' }, () =>
        this.activity.track(
          p.connection,
          'login',
          () => auth(provider, { serverUrl: p.serverUrl, authorizationCode: code, ...(p.scope ? { scope: p.scope } : {}), fetchFn: this.fetchFn }),
          (r) => r === 'AUTHORIZED',
        ),
      );
      if (result !== 'AUTHORIZED') return fail();
    } catch {
      return fail();
    }
    // code 를 바꾸는 사이 로그아웃했다. 받은 토큰은 적지 않았다(ConnectionProvider)
    if (provider.stale || !live()) return fail();
    this.onChange(p.storage, p.connection);
    this.onAuthorized(p.storage, p.connection);
    return true;
  }

  // 승인 받기

  /**
   * (저장소, 연결) 하나의 승인 받기는 한 번에 하나다. 같은 연결의 호출이 함께 401 을 받아도 등록과 승인 요청을 두 번 만들지 않는다. 다른 저장소의
   * 승인 받기는 따로 돈다(032 46.4절 2번).
   */
  private authorize(storage: string, name: string, def: HttpConnectionDef, challenge: AuthChallenge): Promise<AuthStep> {
    const key = loginKey(storage, name);
    const running = this.running.get(key);
    if (running) return running;
    // 로그아웃이 이 승인 받기를 running 에서 뺐으면 그 뒤에 새로 시작한 것을 지우지 않는다. 나가는 요청은 이 연결의 것으로 화면에 알린다(보통은
    // 도구 호출 안이라 그 호출에 든다)
    const p: Promise<AuthStep> = this.activity.forConnection(name, () => this.authorizeOnce(storage, name, def, challenge)).finally(() => {
      if (this.running.get(key) === p) this.running.delete(key);
    });
    this.running.set(key, p);
    return p;
  }

  /**
   * 토큰을 다시 받거나 승인 요청을 만든다. refresh token 이 있으면 MCP SDK 의 auth() 가 다시 받고, 실패하면 토큰을 버리고 승인 요청을 만든다.
   * 같은 정의로 기다리는 요청이 있으면 그것을 그대로 쓴다. 사람이 열어 둔 승인 주소를 바꾸지 않기 위해서다.
   * 시작할 때의 로그인 세대를 쥔다. 그 사이 로그아웃했으면 받은 것을 적지 않고(ConnectionProvider), 승인 요청도 만들지 않고 실패로 끝낸다.
   */
  private async authorizeOnce(storage: string, name: string, def: HttpConnectionDef, challenge: AuthChallenge): Promise<AuthStep> {
    if (!oauthUrlAllowed(def.url)) return { kind: 'failed', message: `The address of connection ${name} is not https, so OAuth is not done. This is to avoid sending tokens in plain text` };
    const redirect = this.redirectUri;
    if (!redirect) return { kind: 'failed', message: 'The core\'s HTTP server has not set the return address yet, so approval cannot be received' };
    const generation = this.generation(storage, name);
    const loggedOut = (): AuthStep => ({ kind: 'failed', message: `The person logged out of connection ${name} while its login was being prepared or renewed, so the login was not kept and nothing was sent` });
    const key = loginKey(storage, name);
    const kept = this.pending.get(key);
    const o = this.stored(storage, name);
    const hasTokens = !!o?.tokens && o.server === def.url;
    if (kept && !hasTokens && kept.serverUrl === def.url && kept.clientId === def.clientId && kept.defScope === def.scope && kept.redirectUri === redirect) {
      if (this.clock() - kept.createdAt > APPROVAL_TTL_MS) {
        this.renew(kept);
        this.onChange(storage, name);
      }
      return { kind: 'approval' };
    }
    let discovery: OAuthDiscoveryState;
    try {
      discovery = await this.discover(def, challenge);
    } catch (e) {
      return { kind: 'failed', message: `Could not prepare the approval of connection ${name}: ${(e as Error).message}` };
    }
    const meta = discovery.authorizationServerMetadata!;
    const scope = chooseScope(def.scope, challenge.scope, discovery.resourceMetadata?.scopes_supported, meta.scopes_supported);
    if (this.generation(storage, name) !== generation) return loggedOut();
    const provider = new ConnectionProvider(this, storage, name, generation, { serverUrl: def.url, clientId: def.clientId }, discovery, redirect);
    let result: 'AUTHORIZED' | 'REDIRECT';
    try {
      result = await auth(provider, { serverUrl: def.url, ...(scope ? { scope } : {}), fetchFn: this.fetchFn });
    } catch (e) {
      if (provider.stale || this.generation(storage, name) !== generation) return loggedOut();
      return { kind: 'failed', message: `Could not prepare the approval of connection ${name}: ${(e as Error).message}` };
    }
    // 다시 받거나 등록하는 사이 로그아웃했다. 받은 것은 적지 않았고 승인 요청도 만들지 않는다
    if (provider.stale || this.generation(storage, name) !== generation) return loggedOut();
    if (result === 'AUTHORIZED') {
      const token = this.stored(storage, name)?.tokens?.access_token;
      if (this.pending.delete(key)) this.onChange(storage, name);
      return token ? { kind: 'token', token } : { kind: 'failed', message: `Got the token of connection ${name} again but could not write it` };
    }
    if (!provider.startedUrl || !provider.startedState || !provider.startedVerifier) return { kind: 'failed', message: `Could not make the approval address of connection ${name}` };
    // 다시 받지 못했다. 쓸 수 없는 토큰은 버리고 사람의 승인을 기다린다.
    this.dropTokens(storage, name);
    this.pending.set(key, {
      storage,
      connection: name,
      generation,
      state: provider.startedState,
      verifier: provider.startedVerifier,
      url: provider.startedUrl.href,
      since: kept?.since ?? new Date(this.clock()).toISOString(),
      createdAt: this.clock(),
      serverUrl: def.url,
      clientId: def.clientId,
      defScope: def.scope,
      scope,
      redirectUri: redirect,
      discovery,
      issuer: meta.issuer,
      issRequired: (meta as { authorization_response_iss_parameter_supported?: unknown }).authorization_response_iss_parameter_supported === true,
    });
    this.onChange(storage, name);
    return { kind: 'approval' };
  }

  /**
   * 그 연결의 승인 서버를 찾아 검사한다. resource metadata(RFC 9728)가 가리킨 승인 서버만 쓰고, 연결 주소의 호스트를 승인 서버로 짐작하지
   * 않는다. 승인 서버는 MCP 서버와 다른 호스트여도 된다. 승인 서버의 주소, metadata 의 issuer, 끝점이 모두 https(시험의 loopback 은 http)
   * 여야 하고, metadata 의 issuer 는 그 주소의 글자와 정확히 같아야 하며(sameIssuer), PKCE S256 을 밝혀야 한다. authorization_servers 가
   * 여럿이면 첫 번째만 쓴다. 401 이 알린 resource metadata 주소는 연결 주소와 같은 origin(RFC 9728 의 잘 알려진 주소)이어야 하고,
   * 끝점(authorization, token, registration, revocation 같은 *_endpoint)은 승인 서버와 같은 origin 이어야 한다. 승인 화면만 다른 서비스를
   * 가리키게 해 그 서비스가 내준 code 를 가로채지 못하게 하기 위해서다. 부르는 주소의 호스트는 checkHost 로 본다.
   */
  private async discover(def: HttpConnectionDef, challenge: AuthChallenge): Promise<OAuthDiscoveryState> {
    const from = new URL(def.url);
    let resourceMetadataUrl: URL | undefined;
    if (challenge.resourceMetadataUrl) {
      must(oauthUrlAllowed(challenge.resourceMetadataUrl), 'The resource metadata address is not https');
      resourceMetadataUrl = new URL(challenge.resourceMetadataUrl);
      must(resourceMetadataUrl.origin === from.origin, 'The resource metadata address has a different origin from the connection address. Only the well-known address of the connection address is accepted');
    }
    await checkHost(resourceMetadataUrl ?? from, from, 'the resource metadata address', this.resolve);
    let resourceMetadata;
    try {
      resourceMetadata = await discoverOAuthProtectedResourceMetadata(def.url, { resourceMetadataUrl }, this.fetchFn);
    } catch (e) {
      throw new SetupError(`Could not read the resource metadata of the connection address: ${(e as Error).message}`);
    }
    const server = resourceMetadata.authorization_servers?.[0];
    must(server !== undefined, 'The resource metadata has no authorization server (authorization_servers)');
    must(oauthUrlAllowed(server), `The authorization server address is not https: ${server}`);
    const issuerUrl = new URL(server!);
    await checkHost(issuerUrl, from, 'the authorization server address', this.resolve);
    const meta = await discoverAuthorizationServerMetadata(server!, { fetchFn: this.fetchFn });
    must(meta !== undefined, `Could not read the metadata of authorization server ${server}`);
    must(sameIssuer(meta!.issuer, server!), `The issuer in the authorization server metadata differs from its address (it must exactly match the authorization server text in the resource metadata): ${meta!.issuer}`);
    const endpoints = Object.entries(meta!).filter(([k, v]) => k.endsWith('_endpoint') && v !== undefined);
    for (const [what, value] of endpoints) {
      must(typeof value === 'string' && oauthUrlAllowed(value), `${what} of the authorization server is not https: ${String(value)}`);
      must(new URL(value as string).origin === issuerUrl.origin, `${what} of the authorization server has a different origin from the authorization server: ${String(value)}`);
    }
    must(meta!.code_challenge_methods_supported?.includes('S256') === true, 'The authorization server did not state PKCE S256');
    return { authorizationServerUrl: server!, ...(resourceMetadataUrl ? { resourceMetadataUrl: resourceMetadataUrl.href } : {}), resourceMetadata, authorizationServerMetadata: meta };
  }
}
