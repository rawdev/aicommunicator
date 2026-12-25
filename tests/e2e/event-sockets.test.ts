// 화면의 알림 연결을 웹소켓으로 받는 것(packages/core/src/host/socket-events.ts). HTTP 로 연 것과 뜻이 같아야 한다: 같은 알림, 같은 거절, 연결이 열려 있으면
// 사람의 화면이 열려 있다. 브라우저에서 탭 여럿을 여는 확인은 tests/browser/screen-swap.check.mjs 다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import WebSocketClient from 'ws';
import { acceptEventSockets } from '../../packages/core/src/host/socket-events.ts';
import { startCore } from '../../packages/core/src/start.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-event-sockets-'));
let core: Awaited<ReturnType<typeof startCore>>;
let doc = '';
const headers = () => ({ authorization: `Bearer ${core.keys.human}`, 'content-type': 'application/json' });
const port = () => Number(new URL(core.url).port);

before(async () => {
  core = await startCore({ port: 0, data: path.join(tmp, 'data'), language: 'ko', pluginDirs: [path.resolve('packages')], openScreen: () => true, log: () => {}, error: () => {} });
  const made = (await (await fetch(`${core.url}/api/documents`, { method: 'POST', headers: headers(), body: JSON.stringify({ title: '알림', plugin: 'aic.process-log' }) })).json()) as { documentId: string };
  doc = made.documentId;
});
after(async () => {
  await core.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Opened { texts: string[]; code: Promise<number>; close: () => void; ws: WebSocketClient }
function open(first: string | null, at = '/api/events/socket', o: { origin?: string } = {}): Opened {
  const ws = new WebSocketClient(`${core.url.replace('http', 'ws')}${at}`, { origin: o.origin ?? core.url, perMessageDeflate: false });
  const texts: string[] = [];
  ws.on('message', (d) => texts.push(String(d)));
  ws.on('open', () => first !== null && ws.send(first));
  const code = new Promise<number>((r) => {
    ws.on('close', (c) => r(c));
    ws.on('error', () => undefined);
    ws.on('unexpected-response', (_q, res) => {
      r(res.statusCode ?? 0);
      ws.terminate();
    });
  });
  return { texts, code, close: () => ws.close(), ws };
}
const ask = (p: string, key = core.keys.human) => JSON.stringify({ key, path: p });
async function until(what: string, ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`기다리다 끝남: ${what}`);
}
const people = async () => {
  const r = (await (await fetch(`${core.url}/api/documents/${doc}/instances`, { headers: headers() })).json()) as { presence?: unknown[] };
  return JSON.stringify(r.presence ?? []);
};

test('웹소켓으로 연 알림 연결은 HTTP 로 연 것과 같은 글을 받고, 열린 동안 사람의 화면이 열린 것으로 본다', async () => {
  const none = await people();
  const plain = new AbortController();
  const res = await fetch(`${core.url}/api/events`, { headers: headers(), signal: plain.signal });
  const g = open(ask('/api/events'));
  const d = open(ask(`/api/documents/${doc}/events`));
  await until('첫 글', () => g.texts.length >= 2 && d.texts.length >= 2);
  assert.deepEqual(JSON.parse(g.texts[0]!), { status: 200, screen: res.headers.get('x-aic-screen') });
  assert.deepEqual(JSON.parse(d.texts[0]!), { status: 200 });
  assert.equal(g.texts[1], ': connected\n\n');
  await until('붙어 있는 사람', async () => (await people()) !== none);
  await fetch(`${core.url}/api/settings/language`, { method: 'POST', headers: headers(), body: JSON.stringify({ language: 'en' }) });
  await until('설정 알림', () => g.texts.includes('event: settings\ndata: en\n\n'));
  d.close();
  await until('떠난 사람', async () => (await people()) === none);
  plain.abort();
  g.close();
  assert.equal(await g.code, 1000);
});

test('긴 글도 온전히 간다. 길이를 적는 방법이 126 바이트와 65,536 바이트에서 바뀐다', async () => {
  const sizes = [1, 125, 126, 65535, 65536, 300000];
  const server = http.createServer();
  acceptEventSockets(server, () => null, (_req, res) => {
    res.writeHead(200);
    for (const n of sizes) res.write('가'.repeat(n / 3) + 'x'.repeat(n % 3));
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const texts: string[] = [];
  const ws = new WebSocketClient(`ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/api/events/socket`);
  ws.on('message', (d) => texts.push(String(d)));
  ws.on('open', () => ws.send(ask('/api/events')));
  await new Promise((r) => ws.on('close', r));
  server.close();
  assert.deepEqual(texts.slice(1).map((s) => Buffer.byteLength(s)), sizes);
});

test('갑자기 끊긴 화면은 닫힌 것으로 본다', async () => {
  const none = await people();
  const d = open(ask(`/api/documents/${doc}/events`));
  await until('붙어 있는 사람', async () => (await people()) !== none);
  d.ws.terminate();
  await until('떠난 사람', async () => (await people()) === none);
});

test('접속 구분자, 주소, 첫 글이 틀리면 알림을 주지 않는다. 다른 사이트의 화면은 웹소켓을 열지 못한다', async () => {
  const wrong = open(ask('/api/events', 'wrong'));
  await wrong.code;
  assert.deepEqual(wrong.texts.map((t) => JSON.parse(t) as unknown), [{ status: 401 }]);
  for (const first of ['not json', 'null', ask('/api/home'), ask('/mcp'), ask('/api/events?chat=x&wake=inbox'), ask('/api/documents/a/b/events'), 'x'.repeat(9000)]) {
    const o = open(first);
    assert.ok([1002, 1008].includes(await o.code), first.slice(0, 40));
    assert.deepEqual(o.texts, []);
  }
  assert.equal(await open(null, '/api/events/socket', { origin: 'http://evil.example' }).code, 403);
  assert.equal(await open(null, '/api/events').code, 404);
  assert.equal(await open(null, '/mcp').code, 404);
  const ping = open(ask('/api/events'));
  await until('연결', () => ping.texts.length >= 2);
  ping.ws.ping('x');
  assert.equal(await ping.code, 1008, '답할 글을 끝없이 쌓게 하는 PING 은 받지 않는다');
});

test('거절한 웹소켓 요청은 상대가 그대로 두어도 코어가 끊는다', async () => {
  const socket = net.connect({ port: port(), host: '127.0.0.1', allowHalfOpen: true });
  const ended = new Promise((r) => socket.on('close', r));
  socket.on('error', () => undefined);
  socket.write(`GET /x HTTP/1.1\r\nhost: 127.0.0.1:${port()}\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: x\r\n\r\nxx`);
  let got = '';
  socket.on('data', (c) => (got += String(c)));
  await until('거절', () => got.includes('404'));
  const t = Date.now();
  while (Date.now() - t < 4000 && !socket.destroyed) {
    socket.write('x');
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(socket.destroyed, true);
  await ended;
});

test('HTTP/2 로 바꾸자는 요청(h2c)은 보통 요청으로 답하고, 같은 연결의 다음 요청도 받는다', async () => {
  const body = JSON.stringify({ language: 'ko' });
  const socket = net.connect(port(), '127.0.0.1');
  let got = '';
  socket.on('data', (c) => (got += String(c)));
  const line = `host: 127.0.0.1:${port()}\r\nauthorization: Bearer ${core.keys.human}\r\n`;
  const post = `POST /api/settings/language HTTP/1.1\r\n${line}content-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: Upgrade, HTTP2-Settings\r\nupgrade: h2c\r\nhttp2-settings: AAMAAABkAAQAAP__\r\n\r\n`;
  socket.write(post + body.slice(0, 5));
  await new Promise((r) => setTimeout(r, 50));
  socket.write(body.slice(5));
  await until('첫 답', () => got.includes('"language":"ko"'));
  assert.match(got, /^HTTP\/1\.1 200 /);
  got = '';
  socket.write(`GET /api/tips HTTP/1.1\r\n${line}\r\n`);
  await until('다음 답', () => got.includes('"tips"'));
  // Java 의 HttpClient 는 요청마다 붙인다
  const warned: string[] = [];
  const onWarning = (w: Error) => warned.push(w.message);
  process.on('warning', onWarning);
  for (let i = 0; i < 12; i++) {
    got = '';
    socket.write(post + body);
    await until(`${i + 1}번째 답`, () => got.includes('"language":"ko"'));
  }
  await new Promise((r) => setTimeout(r, 20));
  process.off('warning', onWarning);
  assert.deepEqual(warned, []);
  socket.destroy();
});

test('알림 연결이 열려 있어도 코어가 곧 닫힌다', async () => {
  const other = await startCore({ port: 0, data: path.join(tmp, 'other'), language: 'ko', pluginDirs: [path.resolve('packages')], openScreen: () => true, log: () => {}, error: () => {} });
  const ws = new WebSocketClient(`${other.url.replace('http', 'ws')}/api/events/socket`, { origin: other.url });
  const idle = new WebSocketClient(`${other.url.replace('http', 'ws')}/api/events/socket`, { origin: other.url });
  const texts: string[] = [];
  ws.on('message', (d) => texts.push(String(d)));
  ws.on('open', () => ws.send(JSON.stringify({ key: other.keys.human, path: '/api/events' })));
  for (const w of [ws, idle]) w.on('error', () => undefined);
  await until('연결', () => texts.length >= 2 && idle.readyState === 1);
  const t = Date.now();
  await other.close();
  assert.ok(Date.now() - t < 5000, `${Date.now() - t}ms`);
});

// ---- 화면 쪽(host.js 의 openEvents)

const host = fs.readFileSync(new URL('../../packages/host-ui/src/host.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const from = host.indexOf('const SOCKET_WAIT_MS');
const CODE = host.slice(from, host.indexOf('\nasync function listen(doc)', from));

function page(WebSocketClass: unknown, answer: () => unknown = () => new Response('data: 1\n\n', { headers: { 'x-aic-screen': 'h' } })) {
  const fetched: string[] = [];
  const env = vm.createContext({ key: 'k', location: { origin: 'https://a.example' }, WebSocket: WebSocketClass, DOMException, Promise, TextDecoder, setTimeout: (f: () => void, ms: number) => setTimeout(f, ms / 700), clearTimeout, fetch: async (p: string) => (fetched.push(p), answer()) });
  vm.runInContext(`${CODE}\nthis.go = openEvents`, env);
  return { fetched, go: (signal = new AbortController().signal) => (env as { go: (p: string, s: AbortSignal) => Promise<{ screen: string | null; read: () => Promise<string | null> }> }).go('/api/events', signal) };
}
class Fake {
  static last: Fake;
  sent: string[] = [];
  closed = false;
  onopen?: () => void;
  onclose?: (e: { wasClean: boolean }) => void;
  onmessage?: (e: { data: string }) => void;
  constructor(readonly url: string) {
    Fake.last = this;
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.closed = true;
  }
}

test('화면: 웹소켓으로 열고, 먼저 온 글도 차례대로 주며, 끝나면 null 을 준다', async () => {
  const p = page(Fake);
  const opening = p.go();
  const ws = Fake.last;
  assert.equal(ws.url, 'wss://a.example/api/events/socket', '접속 구분자는 주소에 싣지 않는다');
  ws.onopen!();
  assert.deepEqual(ws.sent.map((s) => JSON.parse(s) as unknown), [{ key: 'k', path: '/api/events' }]);
  for (const data of [JSON.stringify({ status: 200, screen: 'h1' }), 'a', 'b']) ws.onmessage!({ data });
  const events = await opening;
  assert.equal(events.screen, 'h1');
  assert.equal(await events.read(), 'a');
  assert.equal(await events.read(), 'b');
  const waiting = events.read();
  ws.onmessage!({ data: 'c' });
  assert.equal(await waiting, 'c');
  const last = events.read();
  ws.onclose!({ wasClean: true });
  assert.equal(await last, null);
  assert.equal(await events.read(), null);
  // 한 번 된 뒤에는 열리지 않아도, 답이 없어도 fetch 로 옮기지 않는다. 옮기면 탭 여럿이 연결 여섯 개를 다시 다 쓴다
  const again = p.go();
  Fake.last.onclose!({ wasClean: false });
  await assert.rejects(again, /did not open/);
  await assert.rejects(p.go(), /did not open/);
  assert.deepEqual(p.fetched, []);
});

test('화면: 끊긴 연결은 이미 온 글을 다 준 뒤 오류를 낸다. 화면이 끊겼다고 바로 알린다', async () => {
  const p = page(Fake);
  const opening = p.go();
  const ws = Fake.last;
  ws.onmessage!({ data: '{"status":200}' });
  const events = await opening;
  const waiting = events.read();
  ws.onmessage!({ data: 'a' });
  ws.onmessage!({ data: 'b' });
  assert.equal(await waiting, 'a');
  ws.onclose!({ wasClean: false });
  assert.equal(await events.read(), 'b');
  await assert.rejects(events.read(), /was cut/);
  const other = page(Fake);
  const o2 = other.go();
  Fake.last.onmessage!({ data: '{"status":200}' });
  const reading = (await o2).read();
  Fake.last.onclose!({ wasClean: false });
  await assert.rejects(reading, /was cut/);
});

test('화면: 웹소켓이 없거나, 열리지 않거나, 답이 없으면 fetch 로 연다. 코어의 거절과 화면의 그만두기는 fetch 로 다시 열지 않는다', async () => {
  const none = page(undefined);
  assert.equal(await (await none.go()).read(), 'data: 1\n\n');
  const shut = page(Fake);
  const a = shut.go();
  Fake.last.onclose!({ wasClean: false });
  assert.equal((await a).screen, 'h');
  const silent = page(Fake);
  await silent.go();
  assert.equal(Fake.last.closed, true);
  for (const p of [none, shut, silent]) assert.deepEqual(p.fetched, ['/api/events']);
  const refused = page(Fake);
  const b = refused.go();
  Fake.last.onmessage!({ data: '{"status":401}' });
  await assert.rejects(b, /401/);
  const stopped = page(Fake);
  const ctl = new AbortController();
  const c = stopped.go(ctl.signal);
  ctl.abort();
  await assert.rejects(c, /aborted/);
  assert.equal(Fake.last.closed, true);
  for (const p of [refused, stopped]) assert.deepEqual(p.fetched, []);
});
