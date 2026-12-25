// 화면의 알림 연결을 웹소켓으로도 받는다. 브라우저는 한 주소에 HTTP 연결을 여섯 개까지만 연다. 화면 하나가 알림 연결 둘을 계속 쥐므로 AIC 탭을 넷 열면
// 네 번째부터 어떤 요청도 답을 받지 못했다(2026-12-25). 웹소켓은 이 한도에 들지 않는다.
//
// 알림을 만들고 보내는 코드는 하나다. 여기서는 웹소켓을 HTTP 의 요청과 응답처럼 보이게 해서 server.ts 의 같은 처리에 건넨다. 그래서 주소 검사, 접속
// 구분자 확인, "연결이 열려 있으면 사람의 화면이 열려 있다" 는 뜻이 두 방법에서 같다.
//
// 오가는 것: 브라우저가 첫 글로 { key, path } 를 보낸다(브라우저의 웹소켓은 머리글을 붙이지 못하고, 주소에 실으면 기록에 남는다). 코어는 첫 글로
// { status, screen? } 를 보내고, 그 뒤의 글은 text/event-stream 의 글 그대로다. 그 밖에 브라우저가 보내는 글은 없다.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import type { Duplex } from 'node:stream';

export const SOCKET_PATH = '/api/events/socket';
/** 웹소켓으로 여는 알림 연결. 물음표 뒤의 값은 받지 않는다. aic watch 와 aic bridge 의 표시라 화면이 쓰지 않는다. */
const STREAMS = /^\/api\/(?:events|documents\/[^/?#]+\/events)$/;
const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** 브라우저가 보내는 것은 접속 구분자와 주소뿐이다 */
const MAX_IN = 8 * 1024;
/** 첫 글을 기다리는 시간. 플러그인 호출이 주 스레드를 막는 동안(요청 하나에 20초 가까이) 온 글을 놓치지 않게 그보다 길다 */
const FIRST_MS = 30_000;
/** 닫자고 보낸 뒤 상대가 연결을 끊기를 기다리는 시간 */
const CLOSE_MS = 1000;

const TEXT = 1;
const CLOSE = 8;
const PONG = 10;

function frame(op: number, body: Buffer): Buffer {
  const n = body.length;
  const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | op;
  if (n < 126) head[1] = n;
  else if (n < 65536) {
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, body]);
}

/**
 * 받은 바이트에서 프레임 하나를 꺼낸다. 모자라면 null 이다. 브라우저의 프레임은 꼭 가려져(mask) 있다. 나눠 보낸 글과 큰 글은 받을 일이 없어 틀린 것으로 본다.
 */
function readFrame(buf: Buffer): { op: number; body: Buffer; rest: Buffer } | null | 'bad' {
  if (buf.length < 2) return null;
  const op = buf[0] & 0x0f;
  if ((buf[0] & 0xf0) !== 0x80 || !(buf[1] & 0x80)) return 'bad';
  let n = buf[1] & 0x7f;
  let at = 2;
  if (n === 127 || (n > 125 && op >= 8)) return 'bad';
  if (n === 126) {
    if (buf.length < 4) return null;
    n = buf.readUInt16BE(2);
    at = 4;
  }
  if (n > MAX_IN) return 'bad';
  if (buf.length < at + 4 + n) return null;
  const mask = buf.subarray(at, at + 4);
  const body = Buffer.from(buf.subarray(at + 4, at + 4 + n));
  for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
  return { op, body, rest: buf.subarray(at + 4 + n) };
}

/** server.ts 가 알림 연결에 쓰는 만큼의 http.ServerResponse. */
class SocketResponse extends EventEmitter {
  headersSent = false;
  writableEnded = false;
  constructor(private readonly socket: Duplex) {
    super();
    // 응답의 close 는 연결이 끊길 때 온다. HTTP 의 응답과 같다
    socket.once('close', () => this.emit('close'));
  }
  private text(s: string) {
    if (!this.socket.destroyed && this.socket.writable) this.socket.write(frame(TEXT, Buffer.from(s, 'utf8')));
  }
  writeHead(status: number, headers: Record<string, string> = {}): this {
    this.headersSent = true;
    this.text(JSON.stringify({ status, ...(headers['x-aic-screen'] ? { screen: headers['x-aic-screen'] } : {}) }));
    return this;
  }
  write(s: string): boolean {
    if (!this.writableEnded) this.text(s);
    return true;
  }
  /** 거절의 몸(JSON)은 보내지 않는다. 화면은 status 만 본다. */
  end(): this {
    if (this.writableEnded) return this;
    this.writableEnded = true;
    closeSocket(this.socket, 1000);
    return this;
  }
}

function closeSocket(socket: Duplex, code: number): void {
  if (socket.destroyed) return;
  const body = Buffer.alloc(2);
  body.writeUInt16BE(code);
  socket.end(frame(CLOSE, body));
  endSoon(socket);
}

function endSoon(socket: Duplex): void {
  const timer = setTimeout(() => socket.destroy(), CLOSE_MS);
  timer.unref();
  socket.once('close', () => clearTimeout(timer));
}

function parsed(text: string): { key?: unknown; path?: unknown } | null {
  try {
    return JSON.parse(text) as { key?: unknown; path?: unknown } | null;
  } catch {
    return null;
  }
}

/** 여기까지 온 소켓에는 Node 의 시간 한도가 걸리지 않으므로 직접 끊는다. 읽지 않은 글이 있으면 상대가 끊은 것도 알 수 없어 읽어 버린다. */
function refuse(socket: Duplex, line: string): void {
  socket.resume();
  socket.end(`HTTP/1.1 ${line}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
  endSoon(socket);
}

/**
 * 웹소켓이 아닌 Upgrade(HTTP/2 로 바꾸자는 h2c 같은 것)는 못 들은 것으로 하고 보통 요청으로 답한다. Node 는 upgrade 를 듣는 서버에서 그런 요청을 모두
 * 여기로 보내므로, 읽은 것을 Upgrade 만 빼고 되돌려 놓고 처음부터 다시 읽게 한다. Java 의 HttpClient 는 요청마다 h2c 를 붙인다. 새 Node 는
 * shouldUpgradeCallback 으로 가리므로 이것을 쓰지 않는다. Node 26 부터는 몸을 먼저 읽어 버려 이 방법을 쓸 수도 없다.
 */
function asPlainRequest(server: http.Server, req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
  const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (name === 'upgrade' || name === 'http2-settings' || name === 'connection') continue;
    lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
  }
  socket.unshift(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), head]));
  server.emit('connection', socket);
}

/**
 * 웹소켓으로 온 알림 연결을 받는다. allowed 는 다른 요청과 같은 Origin 과 Host 의 검사이고, 거절할 까닭이나 null 을 준다. serve 는 보통 요청을 처리하는 것이다.
 */
export function acceptEventSockets(server: http.Server, allowed: (req: http.IncomingMessage) => string | null | undefined, serve: (req: http.IncomingMessage, res: http.ServerResponse) => void): void {
  const wants = (req: http.IncomingMessage) => /^websocket$/i.test(req.headers.upgrade ?? '');
  // Node 24.9 부터 있다. 앞의 Node 는 보지 않는 칸이다
  (server as { shouldUpgradeCallback?: (req: http.IncomingMessage) => boolean }).shouldUpgradeCallback = wants;
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!wants(req)) return asPlainRequest(server, req, socket, head);
    socket.on('error', () => socket.destroy());
    // http 서버의 소켓은 상대가 끊어도 저절로 닫히지 않는다. 닫지 않으면 없어진 화면이 열린 것으로 남는다
    socket.on('end', () => socket.destroy());
    const nonce = req.headers['sec-websocket-key'];
    if (allowed(req)) return refuse(socket, '403 Forbidden');
    if (req.url !== SOCKET_PATH) return refuse(socket, '404 Not Found');
    if (req.method !== 'GET' || typeof nonce !== 'string' || !nonce || req.headers['sec-websocket-version'] !== '13') return refuse(socket, '400 Bad Request');
    const accept = createHash('sha1').update(nonce + ACCEPT_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);

    let started = false;
    let ended = false;
    const stop = (code: number) => {
      if (ended) return;
      ended = true;
      closeSocket(socket, code);
    };
    const first = setTimeout(() => stop(1008), FIRST_MS);
    first.unref();
    socket.once('close', () => clearTimeout(first));

    const start = (text: string) => {
      clearTimeout(first);
      started = true;
      const ask = parsed(text);
      if (typeof ask?.key !== 'string' || typeof ask.path !== 'string' || !STREAMS.test(ask.path)) return stop(1008);
      // 이 연결의 머리글에 접속 구분자만 더한 요청. close 는 HTTP 의 알림 연결처럼 연결이 끊길 때 온다
      const asked = Object.assign(new EventEmitter(), { method: 'GET', url: ask.path, headers: { ...req.headers, authorization: `Bearer ${ask.key}` }, socket });
      socket.once('close', () => asked.emit('close'));
      return serve(asked as unknown as http.IncomingMessage, new SocketResponse(socket) as unknown as http.ServerResponse);
    };

    let buf: Buffer = head;
    const read = () => {
      while (!ended) {
        const f = readFrame(buf);
        if (f === null) return;
        if (f === 'bad') return stop(1002);
        buf = f.rest;
        if (f.op === CLOSE) return stop(1000);
        // 브라우저는 PING 을 보내지 않는다. 답하면 읽지 않는 상대에게 보낼 글이 끝없이 쌓인다
        if (f.op === TEXT && !started) start(f.body.toString('utf8'));
        else if (f.op !== PONG) return stop(1008);
      }
    };
    socket.on('data', (c: Buffer) => {
      if (ended) return;
      buf = Buffer.concat([buf, c]);
      read();
    });
    read();
  });
}
