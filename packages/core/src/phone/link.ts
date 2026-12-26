// 휴대폰 앱이 붙는 포트(phone-link.md 1절, 2절, rawdev 2026-12-25). 화면과 MCP 의 서버와 따로 연 http 서버이고 POST /p 하나만 받는다. 코어의 경로는 하나도
// 없고 접속 구분자도 받지 않는다. 메시지는 QR 코드의 비밀 값으로 암호화한 것만 열리므로, 열리지 않는 것과 그 밖의 모든 요청은 빈 403 이다. 사람이 켜면
// 켜진 채로 두어 AIC 를 다시 켜도 이어지고(브라우저로 붙는 내부망 연결은 꺼진다), 끄거나 새 QR 코드를 만들면 들어와 있는 연결을 바로 끊는다.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Socket } from 'node:net';
import { phoneAddresses, phonePeerAllowed } from '../auth/auth.ts';
import { ownerOnly } from '../data-folder.ts';
import { AicError } from '../engine/engine.ts';
import { LanSwitch, type LanView } from '../host/lan.ts';
import { downAad, isPhoneSecret, newPhoneSecret, pack, PHONE_UP, phoneKeys, seal, SEAL_BYTES, unpack, unseal, type PhoneHead, type PhoneKeys } from './message.ts';

/** 처음 켤 때 고르는 포트의 범위. 고른 번호는 QR 코드에 들어가므로 그 뒤로 바꾸지 않는다. */
export const PHONE_PORT_FIRST = 4330;
export const PHONE_PORT_LAST = 4349;
export const PHONE_REQUEST_MAX = 4 * 1024 * 1024;
const HEAD_MAX = 64 * 1024;
/** 메시지 하나의 가장 큰 크기: 가장 큰 몸, 머리, 머리의 길이, 암호에 더해지는 것. */
export const PHONE_MESSAGE_MAX = PHONE_REQUEST_MAX + HEAD_MAX + 4 + SEAL_BYTES;
const SOCKETS_MAX = 16;
const SOCKETS_PER_ADDRESS = 6;
/** 몸을 한꺼번에 읽는 수. 5MB 가까운 메시지가 겹쳐 메모리를 채우지 않게 한다. */
const READING_MAX = 4;
const HEADERS_MS = 10_000;
const MESSAGE_MS = 60_000;
/** 기억하는 nonce 의 수. 넘으면 새 run 을 시작한다. */
const NONCES_MAX = 200_000;
/** 마지막으로 쓴 때를 파일에 적는 간격. */
const USED_SAVE_MS = 10 * 60_000;
/** QR 코드에 넣는 주소의 수. */
const ADDRESSES_MAX = 4;
const FORMAT = 'aic-phone-link/1';

/** phone-link.json. used 는 지금 비밀 값으로 휴대폰이 마지막으로 쓴 때다. */
interface LinkState {
  on: boolean;
  port: number | null;
  secret: string | null;
  /** 휴대폰의 요청을 받는 대화(claude:<번호> 나 codex:<번호>). */
  chat: string | null;
  used: number | null;
}

export interface PhoneAnswer {
  status: number;
  head?: PhoneHead;
  bytes?: Buffer;
}

export interface PhoneLinkOptions {
  /** 데이터 폴더의 phone 폴더. null 이면 메모리에만 둔다. */
  dir: string | null;
  /** 열린 메시지 하나를 처리한다. */
  act: (head: PhoneHead, bytes: Buffer) => PhoneAnswer;
  /** 피할 포트(코어의 것). */
  avoid: () => number;
  /** 켜짐, 주소, 마지막으로 쓴 때처럼 창에 보이는 것이 바뀌었다. */
  onChange: () => void;
  log: (line: string) => void;
  now: () => number;
  /** 시험이 바꿔 넣는다. */
  test?: PhoneLinkTest;
}
export interface PhoneLinkTest {
  addresses?: () => string[];
  host?: (address: string) => string;
  checkMs?: number;
  ports?: [first: number, last: number];
  headersMs?: number;
  messageMs?: number;
  noncesMax?: number;
}

/** phone-link.json 의 비밀 값. 로그에서 가릴 때 쓴다(core-log.ts). 없거나 읽지 못하면 null 이다. */
export function phoneSecretOf(data: string): string | null {
  try {
    const { secret } = JSON.parse(fs.readFileSync(path.join(data, 'phone', 'phone-link.json'), 'utf8')) as { secret?: unknown };
    return isPhoneSecret(secret) ? secret : null;
  } catch {
    return null;
  }
}

/** 파일에 적힌 받는 대화. 앞 글자가 없는 번호는 Codex 를 받기 전에 적은 Claude Code 대화다. 번호의 모양이 아니면 없는 것으로 본다. */
function chatIn(value: unknown): string | null {
  const [, app = 'claude', id] = /^(?:(claude|codex):)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.exec(typeof value === 'string' ? value : '') ?? [];
  return id ? `${app}:${id}` : null;
}

/** 다시 쓰다 멈춰 반만 남지 않게, 같은 폴더의 임시 파일에 소유자만 읽게 쓴 뒤 바꿔 넣는다. */
export function writeOwn(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  ownerOnly(file);
}

export class PhoneLink {
  private state: LinkState = { on: false, port: null, secret: null, chat: null, used: null };
  private keys: PhoneKeys | null = null;
  private run = '';
  private nonces = new Set<string>();
  private usedSaved = 0;
  private readonly lan: LanSwitch;
  private readonly sockets = new Set<Socket>();
  private reading = 0;
  private line: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: PhoneLinkOptions) {
    this.read();
    this.newRun();
    this.lan = new LanSwitch({
      name: 'Phone app connections',
      port: () => this.state.port!,
      server: () => this.server(),
      addresses: () => this.addresses(),
      peerAllowed: phonePeerAllowed,
      onChange: () => this.o.onChange(),
      log: this.o.log,
      host: this.o.test?.host,
      checkMs: this.o.test?.checkMs,
    });
  }

  private get file(): string | null {
    return this.o.dir === null ? null : path.join(this.o.dir, 'phone-link.json');
  }

  private read(): void {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      const port = Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536 ? (raw.port as number) : null;
      if (raw.format !== FORMAT || !isPhoneSecret(raw.secret) || port === null) throw new Error('unknown format');
      this.use({ on: raw.on === true, port, secret: raw.secret, chat: chatIn(raw.chat), used: typeof raw.used === 'number' ? raw.used : null });
      this.usedSaved = this.state.used ?? 0;
    } catch (e) {
      // 글에 파일의 내용을 싣지 않는다. JSON.parse 의 오류에는 비밀 값의 일부가 들어 있을 수 있다
      this.o.log(`phone/phone-link.json could not be read, so the phone app connection is off (${(e as NodeJS.ErrnoException).code ?? 'damaged'}). Turn it on again in the phone window and scan the new QR code`);
    }
  }

  /** 새 상태를 파일에 적은 뒤에 쓴다. 적지 못하면 앞의 상태 그대로다. */
  private save(next: Partial<LinkState>): void {
    const state = { ...this.state, ...next };
    if (this.file) writeOwn(this.file, { format: FORMAT, ...state });
    this.use(state);
  }

  private use(state: LinkState): void {
    if (state.secret !== this.state.secret) this.keys = state.secret === null ? null : phoneKeys(state.secret);
    this.state = state;
  }

  private newRun(): void {
    this.run = randomBytes(16).toString('base64url');
    this.nonces.clear();
  }

  private addresses(): string[] {
    return (this.o.test?.addresses ?? phoneAddresses)().slice(0, ADDRESSES_MAX);
  }

  // ---- 켜고 끄기 ----

  /** 켜 둔 채로 AIC 를 껐으면 다시 연다. 포트를 다른 프로그램이 쓰고 있어도 AIC 는 켜지고, 창이 그것을 보인다. */
  async start(): Promise<void> {
    if (this.state.on) await this.lan.set(true);
  }

  /** 사람이 켜거나 껐다. 처음 켤 때 포트와 비밀 값을 정한다. 끄기는 차례를 기다리지 않고 바로 끊는다. */
  set(on: boolean): Promise<void> {
    if (!on) void this.lan.set(false);
    return this.inTurn(async () => {
      if (on === this.state.on && on === this.lan.on) return;
      if (on) {
        const port = this.state.port ?? (await this.freePort());
        this.save({ on, port, secret: this.state.secret ?? newPhoneSecret() });
        this.newRun();
      } else this.save({ on });
      await this.lan.set(on);
    });
  }

  /**
   * 새 비밀 값. 앞의 QR 코드를 쓴 휴대폰은 모두 바로 끊기고 다시 붙지 못한다. 포트를 다른 프로그램이 쓰고 있으면 번호도 새로 고른다. dropped 는 앞의 비밀
   * 값으로 온 요청을 지운다. 연결을 끊고 비밀 값을 바꾼 뒤, 다시 열기 전에 부른다.
   */
  renew(dropped: () => void): Promise<void> {
    return this.inTurn(async () => {
      if (this.state.port === null) throw new AicError('INVALID_STATE', 'Turn on the phone app connection first', 'phone_link_off');
      const taken = this.lan.view().problems.some((p) => p.code === 'EADDRINUSE');
      const port = taken ? await this.freePort() : this.state.port;
      this.save({ secret: newPhoneSecret(), used: null, port });
      const cut = this.lan.set(false);
      this.newRun();
      dropped();
      await cut;
      await this.lan.set(this.state.on);
      this.o.onChange();
    });
  }

  private inTurn(fn: () => Promise<void>): Promise<void> {
    const turn = this.line.then(fn);
    this.line = turn.catch(() => undefined);
    return turn;
  }

  close(): Promise<void> {
    if (this.state.used !== null && this.state.used !== this.usedSaved) this.saveUsed();
    // 몸을 보내다 만 요청을 기다리면 코어가 꺼지지 않는다(닫는 서버에는 Node 의 시간 한도가 없다). 앱은 모든 것을 다시 보낼 수 있으므로 바로 끊는다
    void this.lan.set(false);
    return this.lan.close();
  }

  /** 4330 부터 차례로 실제로 열어 보고 비어 있는 첫 번호. */
  private async freePort(): Promise<number> {
    const [first, last] = this.o.test?.ports ?? [PHONE_PORT_FIRST, PHONE_PORT_LAST];
    const own = this.addresses().map((a) => this.o.test?.host?.(a) ?? a);
    const hosts = own.length ? own : ['127.0.0.1'];
    for (let port = first; port <= last; port += 1) {
      if (port === this.o.avoid()) continue;
      let free = true;
      for (const host of hosts) free &&= await opens(port, host);
      if (free) return port;
    }
    throw new AicError('INVALID_STATE', `Other programs use all ports from ${first} to ${last}, so the phone app connection could not be turned on. Close one of them and try again`, 'phone_ports_taken');
  }

  // ---- 보기 ----

  view(): LanView & { port: number | null; code: string | null; used: number | null } {
    const lan = this.lan.view();
    // 막 열린 차례가 아니라 정한 차례(192.168 먼저)로 싣는다
    const addresses = this.addresses().filter((a) => lan.addresses.includes(a));
    const { port, secret, used } = this.state;
    return { on: this.state.on, addresses, problems: lan.problems, port, code: addresses.length ? `aicphone:1/${port}/${secret}/${addresses.join(',')}` : null, used };
  }

  get chat(): string | null {
    return this.state.chat;
  }

  /** 요청을 받을 대화. 아직 켠 적이 없으면 포트가 없으므로 메모리에만 둔다. */
  setChat(chat: string | null): void {
    if (this.state.port === null) this.use({ ...this.state, chat });
    else this.save({ chat });
    this.o.onChange();
  }

  // ---- 메시지 ----

  private server(): http.Server {
    const server = http.createServer(
      { headersTimeout: this.o.test?.headersMs ?? HEADERS_MS, requestTimeout: this.o.test?.messageMs ?? MESSAGE_MS, connectionsCheckingInterval: Math.min(1000, (this.o.test?.headersMs ?? HEADERS_MS) / 2), keepAliveTimeout: 30_000 },
      (req, res) => void this.take(req, res).catch(() => res.destroy()),
    );
    server.on('connection', (socket: Socket) => {
      const same = [...this.sockets].filter((s) => s.remoteAddress === socket.remoteAddress).length;
      if (this.sockets.size >= SOCKETS_MAX || same >= SOCKETS_PER_ADDRESS) {
        socket.on('error', () => undefined);
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroySoon();
        return;
      }
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    return server;
  }

  private async take(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // 너무 많아 돌려보낸 연결이다
    if (!this.sockets.has(req.socket)) return void req.socket.destroy();
    const plain = (status: number) => void res.writeHead(status, { connection: 'close', 'content-length': 0 }).end();
    if (req.method !== 'POST' || req.url !== '/p' || req.headers.origin !== undefined) return plain(403);
    if (Number(req.headers['content-length'] ?? 0) > PHONE_MESSAGE_MAX) return plain(413);
    if (this.reading >= READING_MAX) return plain(503);
    let body: Buffer | null;
    this.reading += 1;
    try {
      body = await readBody(req);
    } finally {
      this.reading -= 1;
    }
    if (!body) return plain(413);
    // 읽는 사이에 끄거나 새 QR 코드를 만들었으면 연결이 끊겼다. 아무것도 하지 않는다
    if (req.socket.destroyed || !this.keys) return;
    const keys = this.keys;
    const got = unseal(keys.up, PHONE_UP, body);
    if (!got) return plain(403);
    const nonce = got.nonce.toString('base64');
    if (this.nonces.has(nonce)) return plain(403);
    if (this.nonces.size >= (this.o.test?.noncesMax ?? NONCES_MAX)) this.newRun();
    this.nonces.add(nonce);
    this.wasUsed();
    const { status, head, bytes } = this.answer(unpack(got.plain));
    const sealed = seal(keys.down, downAad(got.nonce), pack({ status, run: this.run, now: this.o.now(), ...head }, bytes));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-length': sealed.length }).end(sealed);
  }

  private answer(m: { head: PhoneHead; bytes: Buffer } | null): PhoneAnswer {
    if (!m || typeof m.head.do !== 'string') return { status: 400, head: { error: 'The message has the wrong form' } };
    if (m.head.run !== this.run) return { status: 412, head: { error: 'Send this again with the run of this answer' } };
    try {
      return this.o.act(m.head, m.bytes);
    } catch (e) {
      // 다른 글에는 이 컴퓨터의 경로가 들어 있을 수 있어 코드만 적는다
      this.o.log(`The phone app's message (${String(m.head.do).slice(0, 20)}) failed: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
      return { status: 500, head: { error: 'AIC on the PC could not do this now' } };
    }
  }

  private wasUsed(): void {
    const first = this.state.used === null;
    this.use({ ...this.state, used: this.o.now() });
    if (first || this.state.used! - this.usedSaved >= USED_SAVE_MS) this.saveUsed();
    if (first) this.o.onChange();
  }

  private saveUsed(): void {
    try {
      this.save({});
      this.usedSaved = this.state.used!;
    } catch (e) {
      this.o.log(`Could not write phone/phone-link.json: ${(e as NodeJS.ErrnoException).code ?? 'unknown'}`);
    }
  }
}

/** 몸을 모두 읽는다. 한도를 넘으면 null 이다. 길이를 적지 않은 몸도 여기서 멈춘다. 도중에 끊기면 던진다. */
function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((done, fail) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (part: Buffer) => {
      size += part.length;
      if (size <= PHONE_MESSAGE_MAX) return void parts.push(part);
      req.pause();
      done(null);
    });
    req.on('end', () => done(Buffer.concat(parts)));
    req.on('error', fail);
    req.on('close', () => fail(new Error('closed')));
  });
}

function opens(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const probe = net.createServer();
    probe.once('error', () => done(false));
    probe.listen(port, host, () => probe.close(() => done(true)));
  });
}
