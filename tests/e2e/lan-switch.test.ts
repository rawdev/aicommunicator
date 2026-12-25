// 내부망 연결을 코어가 도는 동안 켜고 끄기(install-and-cli.md 12절 1번, packages/core/src/host/lan.ts, rawdev 2026-12-25). 이 컴퓨터(127.0.0.1)의 연결은 켜고
// 끄는 동안 그대로이고, 끄면 내부망으로 들어온 연결만 바로 끊긴다. 192.168 주소가 없는 컴퓨터에서도 돌도록 192.168 주소를 지어내고 실제로는 ::1 에서
// 받게 바꿔 넣는다(lanTest). 실제 192.168 주소로 하는 것은 그 주소가 있을 때만 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import WebSocketClient from 'ws';
import { AI_ID, Auth, HUMAN_ID, lanAddresses } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { story, world } from '../conformance/helpers.ts';

const FAKE = '192.168.7.7';
const own192 = lanAddresses()[0];
type Lan = Parameters<typeof startCoreServer>[0];

async function serve(o: Pick<Lan, 'lan' | 'port' | 'lanAddresses' | 'lanTest' | 'onLanChange'> = {}) {
  const w = await world();
  const auth = new Auth(w.storage);
  const human = await auth.issue(HUMAN_ID);
  const ai = await auth.issue(AI_ID);
  const server = await startCoreServer({
    engine: w.engine,
    auth,
    plugins: new Map([[story.manifest.id, story]]),
    port: 0,
    log: () => undefined,
    lanAddresses: () => [FAKE],
    ...o,
    lanTest: { host: () => '::1', checkMs: 50, ...o.lanTest },
  });
  const network = async (on?: boolean) => {
    const res = await fetch(`${server.url}/api/network`, { headers: { authorization: `Bearer ${human}` }, ...(on === undefined ? {} : { method: 'POST', body: JSON.stringify({ on }) }) });
    assert.equal(res.status, 200);
    return (await res.json()) as { ok: boolean; lan: boolean; addresses: string[]; problems: { address: string; code: string }[]; changed?: boolean };
  };
  return { server, port: server.port, human, ai, network, close: async () => { await server.close(); await w.storage.close(); } };
}

/** at 으로 붙어 Host 머리글을 바꿔 보낸다. */
function send(at: string, port: number, o: { path?: string; host?: string; origin?: string; key?: string; body?: unknown } = {}): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const headers = { ...(o.host ? { host: o.host } : {}), ...(o.origin ? { origin: o.origin } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) };
    const req = http.request({ host: at, port, path: o.path ?? '/api/capabilities', method: o.body === undefined ? 'GET' : 'POST', headers, agent: false }, (res) => {
      let text = '';
      res.on('data', (d) => (text += String(d)));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(o.body === undefined ? undefined : JSON.stringify(o.body));
  });
}

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`기다리다 끝남: ${what}`);
}

/** 날 연결 하나. 받은 글과 닫혔는지를 본다. */
function raw(at: string, port: number, first = '') {
  const socket = net.connect(port, at);
  const seen = { text: '', closed: false, socket };
  socket.on('data', (d) => (seen.text += String(d)));
  socket.on('error', () => undefined);
  socket.on('close', () => (seen.closed = true));
  if (first) socket.write(first);
  return seen;
}

/** 웹소켓으로 여는 알림 연결. */
function events(at: string, port: number, name: string, key: string) {
  const ws = new WebSocketClient(`ws://${net.isIPv6(at) ? `[${at}]` : at}:${port}/api/events/socket`, { headers: { host: `${name}:${port}` }, origin: `http://${name}:${port}` });
  const seen = { texts: [] as string[], closed: false, status: 0, ws };
  ws.on('open', () => ws.send(JSON.stringify({ key, path: '/api/events' })));
  ws.on('message', (d) => seen.texts.push(String(d)));
  ws.on('error', () => undefined);
  ws.on('unexpected-response', (_q, res) => {
    seen.status = res.statusCode ?? 0;
    ws.terminate();
  });
  ws.on('close', () => (seen.closed = true));
  return seen;
}

// at 은 실제로 붙는 주소, name 은 Host 와 Origin 의 주소다
const places = [
  { title: '지어낸 주소', at: '::1', name: FAKE, opts: {}, skip: false as string | false },
  { title: '이 컴퓨터의 실제 192.168 주소', at: own192, name: own192, opts: { lanAddresses, lanTest: { host: (a: string) => a } }, skip: own192 ? false : 'no 192.168 address on this computer' },
];
for (const p of places) {
  test(`켜고 끄는 동안 이 컴퓨터의 알림 연결, 웹소켓, MCP 대화는 그대로이고, 끄면 내부망의 연결만 모두 바로 끊긴다: ${p.title}`, { skip: p.skip, timeout: 60_000 }, async () => {
    const t = await serve(p.opts);
    const line = (key: string) => `host: ${p.name}:${t.port}\r\nauthorization: Bearer ${key}\r\n`;
    const client = new Client({ name: 'lan-switch', version: '1' });
    try {
      // 이 컴퓨터의 것
      const here = { stream: raw('127.0.0.1', t.port, `GET /api/events HTTP/1.1\r\nhost: 127.0.0.1:${t.port}\r\nauthorization: Bearer ${t.human}\r\n\r\n`), ws: events('127.0.0.1', t.port, '127.0.0.1', t.human) };
      const errors: string[] = [];
      client.onerror = (e) => errors.push(e.message);
      client.onclose = () => errors.push('closed');
      const transport = new StreamableHTTPClientTransport(new URL(`${t.server.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${t.ai}` } } });
      await client.connect(transport);
      const session = transport.sessionId;
      await until('이 컴퓨터의 알림 연결', () => here.stream.text.includes(': connected') && here.ws.texts.length >= 2);
      await assert.rejects(send(p.at, t.port), '켜기 전에는 그 주소에서 받지 않는다');

      for (let round = 1; round <= 2; round++) {
        assert.deepEqual(await t.network(true), { ok: true, lan: true, port: t.port, addresses: p.name === FAKE ? [FAKE] : lanAddresses(), problems: [], changed: true });
        const far = {
          stream: raw(p.at, t.port, `GET /api/events HTTP/1.1\r\n${line(t.human)}\r\n`),
          ws: events(p.at, t.port, p.name, t.human),
          // 한 번 답을 받고 쉬는 keep-alive
          idle: raw(p.at, t.port, `GET /api/capabilities HTTP/1.1\r\n${line(t.human)}\r\n`),
          // 아무것도 보내지 않은 연결
          silent: raw(p.at, t.port),
          // 몸을 다 보내지 않아 코어가 기다리는 요청
          asking: raw(p.at, t.port, `POST /api/settings/language HTTP/1.1\r\n${line(t.human)}content-type: application/json\r\ncontent-length: 100\r\n\r\n{"lang`),
        };
        await until('내부망의 연결', () => far.stream.text.includes(': connected') && far.ws.texts.length >= 2 && far.idle.text.includes('HTTP/1.1 200') && !far.silent.socket.connecting);
        await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(Object.entries(far).filter(([, c]) => c.closed), [], '켜져 있는 동안은 열려 있다');

        const from = Date.now();
        assert.deepEqual(await t.network(false), { ok: true, lan: false, port: t.port, addresses: [], problems: [], changed: true });
        await until('모두 끊김', () => Object.values(far).every((c) => c.closed), 1000);
        assert.ok(Date.now() - from < 1000, `${Date.now() - from}ms`);
        await assert.rejects(send(p.at, t.port, { host: `${p.name}:${t.port}`, key: t.human }), /ECONNREFUSED|ECONNRESET/, '새 연결도 되지 않는다');
      }

      assert.deepEqual([here.stream.closed, here.ws.closed], [false, false]);
      assert.ok((await client.listTools()).tools.length > 0);
      assert.equal(transport.sessionId, session, '같은 MCP 대화다');
      assert.deepEqual(errors, []);
      // 열려 있던 연결로 알림도 계속 온다. 켜고 끈 것을 다른 창이 안다
      const told = (s: string) => s.split('event: network\n').length - 1;
      await until('network 알림', () => told(here.stream.text) === 4 && told(here.ws.texts.join('')) === 4);
      here.stream.socket.destroy();
      here.ws.ws.terminate();
    } finally {
      await client.close();
      await t.close();
    }
  });
}

test('켜고 끄기는 이 컴퓨터의 사람만 한다. AI 의 키, 내부망 Host 와 Origin 으로 온 것은 켜져 있어도 거절한다. 꺼져 있으면 내부망 Host 는 어디에도 닿지 못한다', async () => {
  const t = await serve();
  const lanHost = `${FAKE}:${t.port}`;
  const ask = (o: Parameters<typeof send>[2], at = '127.0.0.1') => send(at, t.port, { path: '/api/network', body: { on: true }, host: `127.0.0.1:${t.port}`, ...o });
  try {
    assert.equal((await ask({})).status, 401);
    assert.equal((await ask({ key: t.ai })).status, 403);
    assert.equal((await ask({ key: t.human, host: lanHost })).status, 403);
    assert.equal((await ask({ key: t.human, origin: `http://${lanHost}` })).status, 403);
    assert.equal((await ask({ key: t.human, origin: 'http://evil.example' })).status, 403);
    assert.equal(t.server.lan().on, false, '거절한 요청은 아무것도 바꾸지 않는다');
    // 꺼져 있으면 화면 파일, API, 웹소켓 모두 거절한다(이름 바꿔치기를 막는 확인)
    for (const path of ['/', '/api/capabilities', '/mcp']) assert.equal((await send('127.0.0.1', t.port, { path, host: lanHost, key: t.human })).status, 403, path);
    const shut = events('127.0.0.1', t.port, FAKE, t.human);
    await until('웹소켓의 거절', () => shut.status !== 0);
    assert.equal(shut.status, 403);

    assert.equal((await t.network(true)).lan, true);
    assert.equal((await send('127.0.0.1', t.port, { host: lanHost, key: t.human })).status, 200, '켜져 있으면 받는다');
    assert.equal((await send('127.0.0.1', t.port, { host: `evil.example:${t.port}`, key: t.human })).status, 403);
    for (const at of ['127.0.0.1', '::1']) {
      assert.equal((await ask({ key: t.human, host: lanHost, body: { on: false } }, at)).status, 403, at);
      assert.equal((await ask({ key: t.ai, body: { on: false } }, at)).status, 403, at);
    }
    assert.equal(t.server.lan().on, true);
    for (const body of [{}, { on: 'yes' }, null]) assert.match((await ask({ key: t.human, body })).text, /INVALID_INPUT/);
    assert.equal(t.server.lan().on, true);

    assert.equal((await t.network(false)).lan, false);
    assert.equal((await send('127.0.0.1', t.port, { host: lanHost, key: t.human })).status, 403, '끄면 다시 거절한다');
  } finally {
    await t.close();
  }
});

test('내부망의 주소로 온 사람의 키는 원격이라 켜고 끄지 못한다', { skip: own192 ? false : 'no 192.168 address on this computer' }, async () => {
  const t = await serve({ lan: true, ...places[1].opts });
  try {
    for (const body of [undefined, { on: false }]) {
      const r = await send(own192, t.port, { path: '/api/network', key: t.human, ...(body ? { body } : {}) });
      assert.equal(r.status, 403);
      assert.match(r.text, /local_only/);
    }
    // Host 를 이 컴퓨터의 것으로 적어도 연결한 주소로 가린다
    assert.equal((await send(own192, t.port, { path: '/api/network', key: t.human, host: `127.0.0.1:${t.port}`, body: { on: false } })).status, 403);
    assert.equal(t.server.lan().on, true);
  } finally {
    await t.close();
  }
});

/** 그 주소의 포트를 다른 프로그램처럼 쓴다. */
async function occupy(port: number) {
  const other = net.createServer((s) => s.end('other'));
  await new Promise<void>((resolve, reject) => other.once('error', reject).listen(port, '::1', resolve));
  return { port: (other.address() as net.AddressInfo).port, close: () => new Promise<void>((r) => other.close(() => r())) };
}

test('포트를 열지 못해도 코어는 켜지고 돌며, 까닭을 알리고, 포트가 비면 스스로 연다', async () => {
  // --lan 으로 켤 때 이미 다른 프로그램이 쓴다
  const taken = await occupy(0);
  const told: unknown[] = [];
  const t = await serve({ lan: true, port: taken.port, onLanChange: (v) => void told.push(v) });
  try {
    const busy = { ok: true, lan: true, port: t.port, addresses: [], problems: [{ address: FAKE, code: 'EADDRINUSE' }] };
    assert.deepEqual(await t.network(), busy);
    assert.deepEqual(await t.network(true), { ...busy, changed: false });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(told.length, 1, '다시 시도할 때마다 알리지 않는다');
    await taken.close();
    await until('다시 열기', async () => (await t.network()).addresses.length === 1);
    assert.deepEqual((await t.network()).problems, []);
    assert.equal((await send('::1', t.port, { host: `${FAKE}:${t.port}`, key: t.human })).status, 200);
    assert.equal(told.length, 2);
    // 도는 동안 켤 때
    await t.network(false);
    const again = await occupy(t.port);
    assert.deepEqual(await t.network(true), { ...busy, changed: true });
    assert.deepEqual(await t.network(false), { ok: true, lan: false, port: t.port, addresses: [], problems: [], changed: true });
    await again.close();
  } finally {
    await t.close();
  }
});

test('켜 둔 동안 주소가 바뀌면 서버를 맞춘다. 없어진 주소의 연결은 끊고, 주소가 없거나 망 장치를 읽지 못해도 코어는 돈다', async () => {
  let addresses = () => [] as string[];
  const t = await serve({ lan: true, lanAddresses: () => addresses() });
  const network = async () => (({ lan, addresses: a, problems }) => ({ lan, a, problems }))(await t.network());
  try {
    assert.deepEqual(await network(), { lan: true, a: [], problems: [] });
    addresses = () => [FAKE];
    await until('새 주소', async () => (await network()).a.includes(FAKE));
    const phone = events('::1', t.port, FAKE, t.human);
    await until('연결', () => phone.texts.length >= 2);
    addresses = () => ['192.168.8.8'];
    await until('바뀐 주소', async () => (await network()).a.includes('192.168.8.8'));
    assert.deepEqual((await network()).a, ['192.168.8.8']);
    await until('옛 주소의 연결', () => phone.closed);
    addresses = () => {
      throw new Error('no interfaces');
    };
    await until('주소 없음', async () => (await network()).a.length === 0);
    assert.equal((await network()).lan, true);
    await assert.rejects(send('::1', t.port));
  } finally {
    await t.close();
  }
});

test('빠르게 되풀이하거나 동시에 눌러도 마지막 것이 남고, 켜는 도중에 코어를 꺼도 서버가 남지 않는다', async () => {
  const t = await serve();
  const reach = () => send('::1', t.port, { host: `${FAKE}:${t.port}`, key: t.human }).then((r) => r.status, () => 0);
  try {
    for (let i = 0; i < 15; i++) {
      assert.equal((await t.network(true)).addresses.length, 1, `${i + 1}번째`);
      assert.equal(await reach(), 200);
      assert.equal((await t.network(false)).lan, false);
      assert.equal(await reach(), 0);
    }
    const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => t.network(i % 2 === 0)));
    // 답은 그때의 상태이고, 켜졌다는 답과 연 주소가 어긋나지 않는다
    for (const r of burst) if (!r.lan) assert.deepEqual(r.addresses, []);
    assert.equal(t.server.lan().on, (await t.network()).lan);
    assert.deepEqual((await t.network(true)).addresses, [FAKE]);
    assert.equal(await reach(), 200);
    await t.network(false);
  } finally {
    // 답을 기다리지 않고 켜면서 끈다
    const pressed = t.network(true).catch(() => null);
    await t.close();
    await pressed;
  }
  assert.equal(await reach(), 0);
  const free = await occupy(t.port);
  await free.close();
});
