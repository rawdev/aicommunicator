// 연결 정의와 인증 정보(032 4.2절). 연결은 이 컴퓨터의 파일에만 있고 사람이 파일을 고친다. AI, 가져온 history, 화면의
// 버튼은 연결을 만들지 못한다. 예외는 플러그인 manifest 가 밝힌 https 주소의 HTTP 연결 하나로, 사람이 호스트의 확인 창에서 [연결] 을
// 누를 때만 코어가 파일에 더한다(032 44절, ConnectionBook.add). 인증 정보는 따로 둔 파일에만 있고 DB, history, 내보내기, 응답에 넣지 않는다.
// 이 모듈은 DB 를 모른다. 파일 읽기는 저장 작업 밖에서만 부른다(032 2.2절 "transaction 안에서는 외부를 부르지 않는다").
import fs from 'node:fs';
import path from 'node:path';
import { ownerOnly } from '../data-folder.ts';

/**
 * 연결 하나. 표준 입출력 연결은 이 컴퓨터에서 명령을 실행하는 것이므로 사람이 쓴 파일에서만 온다. messages 는 제조사가 내놓은 메시지
 * 표 파일의 경로이고, 연결 정의 파일이 있는 폴더 기준의 상대 경로다(032 31.3절). 폴더 밖을 가리키지 못한다. clientId 와 scope 는
 * HTTP 연결의 OAuth 에 쓴다(032 31.6절). clientId 를 적으면 동적 등록 없이 그 client 로 승인을 받고, scope 를 적으면 그것을 청한다.
 * paidCallsPerHour 는 비용이 유료나 모름인 보내기와 갱신을 1시간에 몇 번까지 부르는지다(032 31.10절). 빼면 20 이고 0 이면 모두 막는다.
 * relay 가 true 인 표준 입출력 연결은 중개기 연결이다(relay.md 3절 1번). 플러그인 화면만 코어를 거쳐 부르고, 외부 연결(aic.link)과 AI 는 쓰지
 * 못한다. relayCallsPerHour 는 그 중개기를 1시간에 몇 번까지 부르는지다(relay.md 4절 3번). 빼면 1000 이고 0 이면 모두 막는다.
 */
export type ConnectionDef =
  | {
      transport: 'stdio';
      command: string;
      args: string[];
      cwd?: string;
      env?: Record<string, string>;
      title?: string;
      messages?: string;
      paidCallsPerHour?: number;
      relay?: boolean;
      relayCallsPerHour?: number;
    }
  | { transport: 'http'; url: string; title?: string; messages?: string; clientId?: string; scope?: string; paidCallsPerHour?: number };

/** 표준 입출력 연결의 정의. */
export type StdioConnectionDef = Extract<ConnectionDef, { transport: 'stdio' }>;

/** 중개기 연결인가(relay.md 3절 1번). 사람이 표준 입출력 연결에 relay: true 를 적은 것만이다. */
export function isRelayConnection(def: ConnectionDef | undefined): def is StdioConnectionDef & { relay: true } {
  return def?.transport === 'stdio' && def.relay === true;
}

/** 비용이 유료나 모름인 보내기와 갱신의 1시간 한도 기본값(032 31.10절). */
export const DEFAULT_PAID_CALLS_PER_HOUR = 20;

/** 중개기 호출의 1시간 한도 기본값(relay.md 4절 3번). 연결 정의의 relayCallsPerHour 로 바꾼다. */
export const DEFAULT_RELAY_CALLS_PER_HOUR = 1000;

/** 중개기 호출 한도의 위. 사람이 실수로 아주 큰 수를 적어 한도가 없는 것처럼 되지 않게 한다. */
export const MAX_RELAY_CALLS_PER_HOUR = 100_000;

/** 그 중개기 연결의 1시간 호출 한도. 연결 정의의 relayCallsPerHour 이고, 없으면 기본값이다. */
export function relayCallLimit(def: StdioConnectionDef): number {
  return def.relayCallsPerHour ?? DEFAULT_RELAY_CALLS_PER_HOUR;
}

/** 그 연결의 유료 호출 한도. 연결 정의의 paidCallsPerHour 이고, 없으면 기본값이다. */
export function paidCallLimit(def: ConnectionDef): number {
  return def.paidCallsPerHour ?? DEFAULT_PAID_CALLS_PER_HOUR;
}

/** HTTP 연결의 정의. */
export type HttpConnectionDef = Extract<ConnectionDef, { transport: 'http' }>;

/** AI 와 화면에 보이는 연결. 주소, 명령, 인증 정보는 넣지 않는다(032 9절 describe_document). */
export interface ConnectionInfo {
  name: string;
  title: string;
  transport: ConnectionDef['transport'];
}

/** 연결 이름. 인스턴스 record 와 history 에 남으므로 짧은 글자로 둔다. */
export const CONNECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 연결 정의를 읽는 쪽. 부를 때마다 지금의 정의를 돌려준다. 파일이 잘못됐으면 던진다. */
export interface ConnectionBook {
  all(): Map<string, ConnectionDef>;
  /** 연결 정의 파일이 있는 폴더. 메시지 표의 상대 경로를 여기서 푼다. 파일이 없는 정의(시험)는 줄 때만 있다. */
  readonly dir?: string;
  /**
   * 사람이 플러그인 화면의 호스트 확인 창에서 [연결] 을 누른 HTTP 연결 하나를 더한다(032 44.3절 1번). 같은 이름이 이미 있으면 덮지 않고
   * ConnectionNameTakenError 를, 파일이 잘못돼 읽지 못하면 쓰지 않고 ConnectionsFileError 를 던진다. messages 는 메시지 표 파일의 바이트이고,
   * 연결 정의 파일의 폴더 아래 messages/<이름>.json 으로 두고 정의의 messages 에 적는다. 이것이 없는 정의(시험의 정해진 정의)는 더하지 못한다.
   */
  add?(name: string, def: { url: string; title?: string }, messages?: Uint8Array): void;
}

export class ConnectionsFileError extends Error {}

/** 더하려는 연결 이름(이나 그 메시지 표 파일)이 이미 있다(032 44.3절 1번). 사람의 파일을 덮지 않는다. */
export class ConnectionNameTakenError extends Error {}

/** 메시지 표를 복사해 두는 곳. 연결 정의 파일의 폴더 기준 상대 경로다(032 44.2절). */
export function copiedMessagesPath(name: string): string {
  return `messages/${name}.json`;
}

/** 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 쓰다 멈춰도 파일이 반쯤 남지 않는다. */
function writeReplacing(file: string, data: string | Uint8Array): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function isStringMap(v: unknown): v is Record<string, string> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

/** 연결 정의 파일이 있는 폴더 안의 상대 경로인가(032 31.3절). 절대 경로와 폴더 밖으로 나가는 .. 를 받지 않는다. */
export function isInnerPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.trim() === '' || p.includes('\0')) return false;
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p) || /^[A-Za-z]:/.test(p)) return false;
  const norm = path.posix.normalize(p.replace(/\\/g, '/'));
  return norm !== '..' && !norm.startsWith('../') && norm !== '.';
}

/**
 * 호출에 쓰는 정의. 메시지 표의 경로와 유료 호출 한도는 서버에 붙는 방법이 아니므로 뺀다. 연결의 지문과 붙여 둔 연결의 키가 이것을
 * 쓴다. 그래서 표를 더하거나 고치고 한도를 바꿔도 연결이 바뀐 것(connection_changed)이 되지 않는다(032 31.3절, 31.10절).
 */
export function callDef(def: ConnectionDef): ConnectionDef {
  const relayLimit = def.transport === 'stdio' ? def.relayCallsPerHour : undefined;
  if (def.messages === undefined && def.paidCallsPerHour === undefined && relayLimit === undefined) return def;
  const { messages: _messages, paidCallsPerHour: _limit, ...rest } = def;
  // 중개기 호출 한도도 서버에 붙는 방법이 아니므로 뺀다(relay.md 4절 3번)
  if (rest.transport === 'stdio') delete (rest as { relayCallsPerHour?: number }).relayCallsPerHour;
  return rest as ConnectionDef;
}

/** 유료 호출 한도의 위. 사람이 실수로 아주 큰 수를 적어 한도가 없는 것처럼 되지 않게 한다. */
const MAX_PAID_CALLS_PER_HOUR = 10_000;

/** 연결 정의 파일의 글을 읽는다. 모르는 칸이나 잘못된 값이 있으면 그 연결 이름과 함께 던진다. */
export function parseConnections(text: string, where = 'the connection definition'): Map<string, ConnectionDef> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConnectionsFileError(`${where} is not JSON: ${(e as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ConnectionsFileError(`${where} must be an object with a connection for each name`);
  const out = new Map<string, ConnectionDef>();
  for (const [name, value] of Object.entries(raw)) {
    const bad = (why: string) => new ConnectionsFileError(`${name} in ${where}: ${why}`);
    if (!CONNECTION_NAME.test(name)) throw bad('a name must be up to 64 characters of English letters, digits, ., _ and -');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('a connection must be an object');
    const v = value as Record<string, unknown>;
    if (v.title !== undefined && typeof v.title !== 'string') throw bad('title must be text');
    if (v.messages !== undefined && !isInnerPath(v.messages)) throw bad('messages must be a relative path inside the folder of the connection definition file');
    if (v.paidCallsPerHour !== undefined && !(Number.isSafeInteger(v.paidCallsPerHour) && (v.paidCallsPerHour as number) >= 0 && (v.paidCallsPerHour as number) <= MAX_PAID_CALLS_PER_HOUR)) {
      throw bad(`paidCallsPerHour is an integer from 0 to ${MAX_PAID_CALLS_PER_HOUR}. With 0, all sends and updates whose cost is paid or unknown are blocked`);
    }
    // 두 종류의 연결이 함께 갖는 선택 칸.
    const shared = {
      ...(v.messages !== undefined ? { messages: v.messages as string } : {}),
      ...(v.paidCallsPerHour !== undefined ? { paidCallsPerHour: v.paidCallsPerHour as number } : {}),
    };
    if (v.transport === 'stdio') {
      const extra = Object.keys(v).filter((k) => !['transport', 'command', 'args', 'cwd', 'env', 'title', 'messages', 'paidCallsPerHour', 'relay', 'relayCallsPerHour'].includes(k));
      if (extra.length) throw bad(`unknown fields: ${extra.join(', ')}`);
      if (typeof v.command !== 'string' || v.command === '') throw bad('command is required');
      if (v.args !== undefined && !(Array.isArray(v.args) && v.args.every((a) => typeof a === 'string'))) throw bad('args must be a list of text');
      if (v.cwd !== undefined && typeof v.cwd !== 'string') throw bad('cwd must be text');
      if (v.env !== undefined && !isStringMap(v.env)) throw bad('env must be an object of names and text. Keep secrets in the credentials file');
      // 중개기 연결(relay.md 3절 1번). 사람만 이 파일에 적는다
      if (v.relay !== undefined && typeof v.relay !== 'boolean') throw bad('relay must be true or false. true marks a relay that plugin screens call through the core');
      if (v.relayCallsPerHour !== undefined) {
        if (v.relay !== true) throw bad('relayCallsPerHour is only for a relay connection (relay: true)');
        if (!(Number.isSafeInteger(v.relayCallsPerHour) && (v.relayCallsPerHour as number) >= 0 && (v.relayCallsPerHour as number) <= MAX_RELAY_CALLS_PER_HOUR)) {
          throw bad(`relayCallsPerHour is an integer from 0 to ${MAX_RELAY_CALLS_PER_HOUR}. With 0, all calls to this relay are blocked`);
        }
      }
      out.set(name, {
        transport: 'stdio',
        command: v.command,
        args: (v.args as string[] | undefined) ?? [],
        ...(v.cwd !== undefined ? { cwd: v.cwd as string } : {}),
        ...(v.env !== undefined ? { env: v.env as Record<string, string> } : {}),
        ...(v.title !== undefined ? { title: v.title as string } : {}),
        ...shared,
        ...(v.relay === true ? { relay: true } : {}),
        ...(v.relayCallsPerHour !== undefined ? { relayCallsPerHour: v.relayCallsPerHour as number } : {}),
      });
      continue;
    }
    if (v.transport === 'http') {
      // 중개기는 표준 입출력 MCP 서버만이다. 포트를 열고 따로 도는 중개기는 두지 않는다(relay.md 2절 3번)
      if (v.relay !== undefined || v.relayCallsPerHour !== undefined) throw bad('relay is only for stdio connections. A relay is a stdio MCP server that the core runs');
      const extra = Object.keys(v).filter((k) => !['transport', 'url', 'title', 'messages', 'clientId', 'scope', 'paidCallsPerHour'].includes(k));
      if (extra.length) throw bad(`unknown fields: ${extra.join(', ')}. Keep header values in the credentials file`);
      let url: URL;
      try {
        url = new URL(String(v.url));
      } catch {
        throw bad('url is not an address');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw bad('url must be http or https');
      // OAuth 의 client id 와 scope 는 승인 주소에 그대로 실리므로 눈에 보이는 ASCII 의 짧은 글만 받는다(032 31.6절).
      if (v.clientId !== undefined && !(typeof v.clientId === 'string' && /^[\x21-\x7e]{1,256}$/.test(v.clientId))) throw bad('clientId is up to 256 ASCII characters without spaces');
      if (v.scope !== undefined && !(typeof v.scope === 'string' && /^[\x21-\x7e]+( [\x21-\x7e]+)*$/.test(v.scope) && v.scope.length <= 1024)) throw bad('scope is ASCII words separated by single spaces');
      out.set(name, {
        transport: 'http',
        url: url.toString(),
        ...(v.title !== undefined ? { title: v.title as string } : {}),
        ...shared,
        ...(v.clientId !== undefined ? { clientId: v.clientId as string } : {}),
        ...(v.scope !== undefined ? { scope: v.scope as string } : {}),
      });
      continue;
    }
    throw bad('transport must be stdio or http');
  }
  return out;
}

/** 사람이 고치는 연결 정의 파일(data/connections.json). 없으면 연결이 하나도 없다. 부를 때마다 다시 읽는다. */
export class FileConnectionBook implements ConnectionBook {
  constructor(readonly file: string) {}

  get dir(): string {
    return path.dirname(this.file);
  }

  all(): Map<string, ConnectionDef> {
    if (!fs.existsSync(this.file)) return new Map();
    return parseConnections(fs.readFileSync(this.file, 'utf8'), path.basename(this.file));
  }

  /**
   * HTTP 연결 하나를 더한다(032 44.3절 1번). 사람이 쓴 다른 항목은 값 그대로 두고(줄 맞춤만 2칸으로 다시 쓴다) 같은 폴더의 임시 파일에 쓴 뒤
   * 바꿔 넣는다. 지금 파일이 검사를 지나지 못하면 아무것도 쓰지 않고 던진다. 같은 이름이 있거나, 메시지 표 파일 자리에 다른 내용의 파일이
   * 있으면 덮지 않고 던진다. 메시지 표는 정의보다 먼저 쓴다. 정의가 아직 없는 표 파일은 쓰이지 않기 때문이다.
   */
  add(name: string, def: { url: string; title?: string }, messages?: Uint8Array): void {
    const where = path.basename(this.file);
    if (!CONNECTION_NAME.test(name)) throw new ConnectionsFileError(`${name} is not a connection name`);
    const text = fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : '{}';
    if (parseConnections(text, where).has(name)) throw new ConnectionNameTakenError(`Connection ${name} is already in ${where}`);
    const raw = JSON.parse(text) as Record<string, unknown>;
    let rel: string | undefined;
    if (messages) {
      rel = copiedMessagesPath(name);
      const target = path.join(this.dir, ...rel.split('/'));
      if (fs.existsSync(target) && !fs.readFileSync(target).equals(Buffer.from(messages))) {
        throw new ConnectionNameTakenError(`${rel} is already in the folder of ${where} with other content`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeReplacing(target, messages);
    }
    raw[name] = { transport: 'http', url: def.url, ...(def.title !== undefined ? { title: def.title } : {}), ...(rel ? { messages: rel } : {}) };
    const out = `${JSON.stringify(raw, null, 2)}\n`;
    // 쓴 파일이 검사를 지나지 못하면 모든 연결이 멈춘다. 쓰기 전에 같은 검사를 한 번 더 한다
    parseConnections(out, where);
    writeReplacing(this.file, out);
  }
}

/** 정해진 정의. 시험과 연결이 없는 코어에 쓴다. dir 를 주면 메시지 표의 상대 경로를 그 폴더에서 푼다. */
export function fixedConnections(defs: Record<string, ConnectionDef> = {}, dir?: string): ConnectionBook {
  const map = new Map(Object.entries(defs));
  return { all: () => new Map(map), ...(dir !== undefined ? { dir } : {}) };
}

/**
 * AI 와 화면에 보이는 연결 목록. 중개기 연결은 넣지 않는다. 중개기는 플러그인 화면만 부르고 AI 는 부르지 못하며(relay.md 2절 6번), 외부
 * 연결과 따로 계약을 둔다(2절 5번).
 */
export function connectionInfos(book: ConnectionBook): ConnectionInfo[] {
  return [...book.all()].filter(([, d]) => !isRelayConnection(d)).map(([name, d]) => ({ name, title: d.title ?? name, transport: d.transport }));
}

/**
 * 연결 이름마다의 인증 정보(032 4.2절). HTTP 연결은 headers 로, 표준 입출력 연결은 env 로 서버에 건넨다. oauthByStorage 는 코어가 OAuth 로
 * 받아 적는 것이고 열쇠는 저장소 이름이다(032 31.6절, 46.3절). 사람이 쓰지 않고, 연결의 지문과 붙여 둔 연결의 키에 넣지 않는다. oauth 는 저장소마다
 * 나누기 전의 옛 칸이다. 코어가 처음 읽을 때 기본 저장소의 것으로 옮기고 지운다(link/oauth.ts).
 */
export interface ConnectionSecrets {
  headers?: Record<string, string>;
  env?: Record<string, string>;
  oauth?: OAuthSecrets;
  oauthByStorage?: Record<string, OAuthSecrets>;
}

/**
 * 그 저장소의 OAuth 로그인(032 46.3절). 열쇠는 사람이 붙인 저장소 이름이라 객체의 물려받은 칸(__proto__ 같은 것)을 읽지 않도록 자기 칸만 본다.
 * 없으면 undefined 다. 다른 저장소의 것으로 넘어가지 않는다.
 */
export function storageLogin(byStorage: Record<string, OAuthSecrets> | undefined, storage: string): OAuthSecrets | undefined {
  return byStorage && Object.hasOwn(byStorage, storage) ? byStorage[storage] : undefined;
}

/**
 * 저장소 하나의 로그인을 바꾼 oauthByStorage. login 이 없거나 빈 객체면 그 저장소의 것을 지운다. 남은 것이 없으면 undefined 다. 저장소 이름을
 * 열쇠로 쓰므로 대입하지 않고 목록에서 새로 만든다(__proto__ 같은 이름이 객체의 원형을 바꾸지 않게).
 */
export function withStorageLogin(byStorage: Record<string, OAuthSecrets> | undefined, storage: string, login: OAuthSecrets | undefined): Record<string, OAuthSecrets> | undefined {
  const rest = Object.entries(byStorage ?? {}).filter(([name]) => name !== storage);
  const kept = login && Object.keys(login).length > 0 ? [...rest, [storage, login] as const] : rest;
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/**
 * 한 연결의 인증 정보에서 그 저장소의 OAuth 로그인을 읽는다. 옛 oauth 칸이 남아 있으면(아직 옮기지 않음) 기본 저장소의 것으로 본다. 파일을 고치지
 * 않는 도구(aic check-link)가 쓴다. 코어는 읽을 때 옮겨 적는다(link/oauth.ts).
 */
export function oauthForStorage(secrets: ConnectionSecrets | null, storage: string, defaultStorage: string): OAuthSecrets | undefined {
  const login = storageLogin(secrets?.oauthByStorage, storage);
  if (login !== undefined) return login;
  return storage === defaultStorage ? secrets?.oauth : undefined;
}

/**
 * HTTP 연결의 OAuth 로 받은 것(032 31.6절). server 는 토큰을 받을 때의 연결 주소이고, 연결 주소가 바뀌면 그 토큰을 싣지 않는다.
 * redirectUri 는 client 를 등록할 때의 돌아오는 주소이고, 지금 것과 다르면(코어 포트가 바뀜) client 를 다시 등록한다. client 와 tokens 는
 * MCP SDK 가 준 모양 그대로 둔다(SDK 가 적는 issuer 포함). expiresAt 은 access token 이 끝나는 때(밀리초)다.
 */
export interface OAuthSecrets {
  server?: string;
  redirectUri?: string;
  client?: { client_id: string; client_secret?: string; [k: string]: unknown };
  tokens?: { access_token: string; token_type: string; refresh_token?: string; [k: string]: unknown };
  expiresAt?: number;
}

/**
 * 연결의 지문과 붙여 둔 연결의 키에 쓰는 인증 정보. OAuth 로 받은 것(토큰, client 정보)은 뺀다. 토큰이 바뀌어도 다른 연결이 되지 않게
 * 하기 위해서다(032 31.6절). oauth 만 있던 연결은 인증 정보가 없는 연결(null)과 같다. 저장소마다의 로그인(oauthByStorage)도 같다(032 46.3절).
 */
export function withoutOAuth(secrets: ConnectionSecrets | null): ConnectionSecrets | null {
  if (!secrets || (secrets.oauth === undefined && secrets.oauthByStorage === undefined)) return secrets;
  const { oauth: _oauth, oauthByStorage: _byStorage, ...rest } = secrets;
  return Object.keys(rest).length ? rest : null;
}

/** 인증 정보를 읽고 쓰는 작은 인터페이스. 운영체제 보관함은 나중에 이것으로 더한다. */
export interface SecretStore {
  get(connection: string): ConnectionSecrets | null;
  set(connection: string, secrets: ConnectionSecrets): void;
  /** 알려진 모든 비밀값. 오류 글, 로그, 저장하는 응답 원문에서 지울 때 쓴다. */
  values(): string[];
  /** 인증 정보가 있는 모든 이름. 저장소를 지우거나 바꿀 때 그 저장소의 로그인을 모든 연결에서 지우는 데 쓴다(032 46.3절). 없으면 연결 정의의 이름만 본다. */
  names?(): string[];
}

function parseSecrets(text: string, where: string): Record<string, ConnectionSecrets> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // JSON 의 오류 글은 파일의 글 일부를 옮겨 적으므로 비밀값이 실려 나갈 수 있다. 까닭은 적지 않는다.
    throw new ConnectionsFileError(`${where} is not JSON`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ConnectionsFileError(`${where} must be an object with credentials for each connection name`);
  const out: Record<string, ConnectionSecrets> = {};
  for (const [name, value] of Object.entries(raw)) {
    const v = (value ?? {}) as Record<string, unknown>;
    // 값은 글로 적지 않는다. 비밀값이 오류 글에 실려 나가지 않게 하기 위해서다.
    if (typeof value !== 'object' || value === null || (v.headers !== undefined && !isStringMap(v.headers)) || (v.env !== undefined && !isStringMap(v.env))) {
      throw new ConnectionsFileError(`${name} in ${where}: headers and env must be objects of names and text`);
    }
    if (v.oauth !== undefined && !isOAuthSecrets(v.oauth)) throw new ConnectionsFileError(`${name} in ${where}: oauth has the wrong shape. The core writes this field, so do not edit it; delete it to get approval again`);
    if (v.oauthByStorage !== undefined && !(isObject(v.oauthByStorage) && Object.values(v.oauthByStorage).every(isOAuthSecrets))) {
      throw new ConnectionsFileError(`${name} in ${where}: oauthByStorage has the wrong shape. The core writes this field, so do not edit it; delete it to get approval again`);
    }
    out[name] = {
      ...(v.headers ? { headers: v.headers as Record<string, string> } : {}),
      ...(v.env ? { env: v.env as Record<string, string> } : {}),
      ...(v.oauth !== undefined ? { oauth: v.oauth as OAuthSecrets } : {}),
      ...(v.oauthByStorage !== undefined ? { oauthByStorage: v.oauthByStorage as Record<string, OAuthSecrets> } : {}),
    };
  }
  return out;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 코어가 적은 oauth 칸의 모양. 모르는 칸은 SDK 가 준 것이라 그대로 둔다. */
function isOAuthSecrets(v: unknown): v is OAuthSecrets {
  if (!isObject(v)) return false;
  if (v.server !== undefined && typeof v.server !== 'string') return false;
  if (v.redirectUri !== undefined && typeof v.redirectUri !== 'string') return false;
  if (v.expiresAt !== undefined && typeof v.expiresAt !== 'number') return false;
  if (v.client !== undefined && !(isObject(v.client) && typeof v.client.client_id === 'string' && (v.client.client_secret === undefined || typeof v.client.client_secret === 'string'))) return false;
  if (v.tokens !== undefined) {
    const t = v.tokens;
    if (!(isObject(t) && typeof t.access_token === 'string' && typeof t.token_type === 'string' && (t.refresh_token === undefined || typeof t.refresh_token === 'string'))) return false;
  }
  return true;
}

/** 너무 짧은 글은 지우지 않는다. 보통 글을 망가뜨리기 때문이다. 비밀값은 이보다 길게 둔다. */
export const MIN_SECRET_LENGTH = 6;

/**
 * 연결 주소의 물음표 뒤 값은 이보다 짧으면 지우지 않는다(032 31.10절). 그 값에는 project=이름 같은 비밀이 아닌 것도 있어, 짧은 값까지
 * 지우면 오류 글이 쓸모없어지기 때문이다. API 키나 토큰은 이보다 길다.
 */
export const MIN_URL_VALUE_LENGTH = 8;

/**
 * 글 하나의 바꾼 모양들(032 31.10절). 원래 글, 주소용으로 바꾼 모양(encodeURIComponent), base64(끝의 = 이 있는 것과 없는 것), base64url,
 * 그리고 base64 를 주소용으로 바꾼 모양이다. 서버가 받은 값을 이렇게 바꿔 오류 글에 옮겨 적어도 지운다.
 */
function encodedForms(s: string): string[] {
  const b64 = Buffer.from(s, 'utf8').toString('base64');
  return [...new Set([s, encodeURIComponent(s), b64, b64.replace(/=+$/, ''), Buffer.from(s, 'utf8').toString('base64url'), encodeURIComponent(b64)])];
}

/** 잘못된 바이트를 UTF-8 로 풀 때 들어가는 글자(U+FFFD). 이것이 있으면 base64 를 푼 글이 글이 아니다. */
const REPLACEMENT_CHAR = String.fromCharCode(0xfffd);

/** "Basic <base64>" 의 base64 를 푼 "이름:비밀번호" 와 비밀번호. 풀리지 않거나 모양이 아니면 없다. */
function basicParts(token: string): string[] {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(token)) return [];
  const text = Buffer.from(token, 'base64').toString('utf8');
  const at = text.indexOf(':');
  if (at < 0 || /[\x00-\x1f\x7f]/.test(text) || text.includes(REPLACEMENT_CHAR)) return [];
  return [text, text.slice(at + 1)];
}

/**
 * 값 하나에서 지울 글들. "Bearer abc" 처럼 앞에 방식이 붙은 값은 뒤의 토큰도 따로 지우고, "Basic" 이면 base64 를 푼 "이름:비밀번호" 와
 * 비밀번호도 지운다. 너무 짧은 글은 빼고, 남은 글마다 바꾼 모양(encodedForms)을 더한다(032 31.10절).
 */
export function secretForms(value: string): string[] {
  const pieces = [value];
  const m = /^(\S+)\s+(\S+)$/.exec(value.trim());
  if (m) {
    pieces.push(m[2]);
    if (/^basic$/i.test(m[1])) pieces.push(...basicParts(m[2]));
  }
  return [...new Set(pieces.filter((p) => p.length >= MIN_SECRET_LENGTH).flatMap(encodedForms))];
}

/**
 * 연결 주소의 물음표 뒤 값(032 31.10절). 주소에 API 키를 싣는 서버가 있어 오류 글에 주소가 옮겨 적히면 키가 나간다. 값이 8자
 * (MIN_URL_VALUE_LENGTH) 이상인 것만 넣고, 푼 값의 바꾼 모양과 주소에 적힌 그대로의 모양을 함께 넣는다. 비밀이 아닐 수도 있는 값이라
 * 글에서만 지운다(HiddenValues 의 words).
 */
export function urlSecretValues(def: ConnectionDef | undefined): string[] {
  if (def?.transport !== 'http') return [];
  let u: URL;
  try {
    u = new URL(def.url);
  } catch {
    return [];
  }
  const out = new Set<string>();
  for (const [, v] of u.searchParams) if (v.length >= MIN_URL_VALUE_LENGTH) for (const f of encodedForms(v)) out.add(f);
  for (const part of u.search.slice(1).split('&')) {
    const at = part.indexOf('=');
    if (at >= 0 && part.length - at - 1 >= MIN_URL_VALUE_LENGTH) out.add(part.slice(at + 1));
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** OAuth 로 받은 것 가운데 비밀값(032 31.6절). client_id 는 승인 주소에 실리는 공개 값이라 넣지 않는다. */
export function oauthSecretValues(o: OAuthSecrets | undefined): string[] {
  if (!o) return [];
  const t = o.tokens as Record<string, unknown> | undefined;
  const c = o.client as Record<string, unknown> | undefined;
  return [t?.access_token, t?.refresh_token, t?.id_token, c?.client_secret, c?.registration_access_token].filter((x): x is string => typeof x === 'string');
}

function collectValues(all: Record<string, ConnectionSecrets>): string[] {
  const out = new Set<string>();
  for (const s of Object.values(all)) {
    // OAuth 로그인은 모든 저장소의 것을 모은다(032 46.3절 4번). 옮기기 전의 옛 칸도 넣는다
    const logins = [s.oauth, ...Object.values(s.oauthByStorage ?? {})].flatMap(oauthSecretValues);
    for (const v of [...Object.values(s.headers ?? {}), ...Object.values(s.env ?? {}), ...logins]) {
      for (const p of secretForms(v)) out.add(p);
    }
  }
  // 긴 것부터 지워야 짧은 값이 긴 값의 일부를 먼저 지워 긴 값이 남는 일이 없다.
  return [...out].sort((a, b) => b.length - a.length);
}

/** 인증 정보 파일(data/secrets.json). keys.json 처럼 소유자만 읽게 쓴다. 부를 때마다 다시 읽는다. */
export class FileSecretStore implements SecretStore {
  constructor(readonly file: string) {}

  private read(): Record<string, ConnectionSecrets> {
    if (!fs.existsSync(this.file)) return {};
    return parseSecrets(fs.readFileSync(this.file, 'utf8'), path.basename(this.file));
  }

  get(connection: string): ConnectionSecrets | null {
    return this.read()[connection] ?? null;
  }

  /**
   * 그 연결의 것만 바꾸고 다른 연결의 값은 그대로 둔다. 코어가 OAuth 토큰을 적을 때도 쓰므로, 쓰다 멈춰 파일이 반쯤 남지 않게 같은 폴더의
   * 임시 파일에 소유자만 읽게 쓴 뒤 바꿔 넣는다(032 31.6절).
   */
  set(connection: string, secrets: ConnectionSecrets): void {
    this.write({ ...this.read(), [connection]: secrets });
  }

  /** 그 이름의 것을 지운다. 없으면 그대로다(저장소의 접속 주소를 지울 때, 032 2.4절 7번). */
  remove(connection: string): void {
    const all = this.read();
    if (!(connection in all)) return;
    delete all[connection];
    this.write(all);
  }

  private write(all: Record<string, ConnectionSecrets>): void {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    // Windows 에서는 하지 않고, 그 밖에서도 실패하면 경고만 한다. 쓴 것은 그대로다(data-folder.ts)
    ownerOnly(this.file);
  }

  values(): string[] {
    return collectValues(this.read());
  }

  names(): string[] {
    return Object.keys(this.read());
  }
}

/** 메모리 안의 인증 정보. 시험과 인증 정보가 없는 코어에 쓴다. */
export class MemorySecretStore implements SecretStore {
  private readonly all: Record<string, ConnectionSecrets>;

  constructor(initial: Record<string, ConnectionSecrets> = {}) {
    this.all = structuredClone(initial);
  }

  get(connection: string): ConnectionSecrets | null {
    return this.all[connection] ? structuredClone(this.all[connection]) : null;
  }

  set(connection: string, secrets: ConnectionSecrets): void {
    this.all[connection] = structuredClone(secrets);
  }

  remove(connection: string): void {
    delete this.all[connection];
  }

  values(): string[] {
    return collectValues(this.all);
  }

  names(): string[] {
    return Object.keys(this.all);
  }
}

/** 한 연결의 인증 정보에서 지울 값. 호출에 실제로 실은 값을 그 호출의 응답에서 지우는 데 쓴다(Sol C 리뷰 F1). */
export function secretValuesOf(secrets: ConnectionSecrets | null): string[] {
  return secrets ? collectValues({ used: secrets }) : [];
}

/** 지울 값 목록 둘을 합친다. 긴 것부터 지운다. */
export function mergeSecretValues(...lists: ReadonlyArray<readonly string[]>): string[] {
  return [...new Set(lists.flat())].sort((a, b) => b.length - a.length);
}

/**
 * 지울 값(032 31.10절). secrets 는 인증 정보의 값과 그 바꾼 모양이라 어디서나 지운다. words 는 연결 주소의 물음표 뒤 값처럼 비밀이 아닐
 * 수도 있는 값이라 글에서만 지운다. 빈칸 없는 보이는 ASCII 낱말 하나(제조사의 외부 id, 버전, 조각 id, 주소 같은 것)에서는 지우지 않는다.
 * 그 값이 제조사의 식별자에 들어 있어도 기록이 망가지지 않게 하기 위해서다.
 */
export interface HiddenValues {
  secrets: readonly string[];
  words: readonly string[];
}

/** 지울 값. 글의 목록이면 모두 secrets 다. */
export type Hidden = readonly string[] | HiddenValues;

/** 낱말 하나. words 를 지우지 않는 글의 모양이다. */
const ONE_WORD = /^[\x21-\x7e]+$/;

function hiddenValues(h: Hidden): HiddenValues {
  return 'secrets' in h ? h : { secrets: h, words: [] };
}

/** 알려진 비밀값을 지운 글. */
export function redactText(text: string, hidden: Hidden): string {
  const { secrets, words } = hiddenValues(hidden);
  let out = text;
  for (const s of secrets) out = out.split(s).join('[secret]');
  if (words.length > 0 && !ONE_WORD.test(out)) for (const s of words) out = out.split(s).join('[secret]');
  return out;
}

/** 값 안의 모든 글(키 이름 포함)에서 알려진 비밀값을 지운다. 저장하기 전의 응답에 쓴다. */
export function redactValue<T>(value: T, hidden: Hidden): T {
  const h = hiddenValues(hidden);
  if (h.secrets.length === 0 && h.words.length === 0) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return redactText(v, h);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactText(k, h), walk(x)]));
    return v;
  };
  return walk(value) as T;
}
