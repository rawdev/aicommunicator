// 내부망 연결을 켠 채로 연 코어(aic start --lan, install-and-cli.md 12절). 이 컴퓨터의 192.168 주소에서도 받고 192.168.a.b:<port> 의 Host 를 더 받는다. 켜지
// 않았으면 127.0.0.1 에서만 받는다. 도는 동안 켜고 끄는 것은 lan-switch.test.ts 가 본다.
// 다른 컴퓨터에서 붙는 것은 시험에서 할 수 없어, Host 는 127.0.0.1 로 붙어 머리글만 바꾸고, 192.168 밖의 주소는 이 컴퓨터의 다른 주소로
// 붙어 본다(그 주소가 없는 컴퓨터에서는 건너뛴다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { Auth, HUMAN_ID } from '../../packages/core/src/index.ts';
import { startCoreServer } from '../../packages/core/src/host/server.ts';
import { story, world } from '../conformance/helpers.ts';

/** 127.0.0.1 로 붙고 Host 머리글만 바꿔 보낸다. fetch 는 Host 를 바꾸지 못한다. */
function get(port: number, pathname: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });
}

/** 이 컴퓨터의 IPv4 주소 가운데 loopback 이 아닌 것. */
const ownV4 = Object.values(os.networkInterfaces())
  .flatMap((list) => list ?? [])
  .filter((a) => a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const own192 = ownV4.find((a) => a.startsWith('192.168.'));
// 10.x, 172.16~31.x 같은 192.168 밖의 주소(WSL, Hyper-V 의 가상 망 같은 것)
const ownOther = ownV4.find((a) => !a.startsWith('192.168.') && !a.startsWith('127.'));

async function serve(lan: boolean) {
  const w = await world();
  const human = await new Auth(w.storage).issue(HUMAN_ID);
  const server = await startCoreServer({ engine: w.engine, auth: new Auth(w.storage), plugins: new Map([[story.manifest.id, story]]), port: 0, ...(lan ? { lan: true } : {}) });
  return { server, human, close: async () => { await server.close(); await w.storage.close(); } };
}

test('lan 이 아니면 127.0.0.1 에서만 받고, 192.168 의 Host 와 Origin 도 거절한다', async () => {
  const t = await serve(false);
  try {
    assert.equal(t.server.address, '127.0.0.1');
    assert.equal(t.server.url, `http://127.0.0.1:${t.server.port}`);
    const auth = { authorization: `Bearer ${t.human}` };
    assert.equal(await get(t.server.port, '/api/capabilities', { ...auth, host: `127.0.0.1:${t.server.port}` }), 200);
    assert.equal(await get(t.server.port, '/api/capabilities', { ...auth, host: `192.168.1.10:${t.server.port}` }), 403);
    assert.equal(await get(t.server.port, '/api/capabilities', { ...auth, host: `127.0.0.1:${t.server.port}`, origin: `http://192.168.1.10:${t.server.port}` }), 403);
    assert.equal(await get(t.server.port, '/', { host: `192.168.1.10:${t.server.port}` }), 403);
    assert.equal(await get(t.server.port, '/api/capabilities', { ...auth, host: `evil.example:${t.server.port}` }), 403);
  } finally {
    await t.close();
  }
});

test('lan 이면 127.0.0.1 은 그대로 두고, 192.168.a.b:<port> 의 Host 와 Origin 을 받으며, 이름과 다른 망은 거절한다', async () => {
  const t = await serve(true);
  try {
    const port = t.server.port;
    assert.equal(t.server.address, '127.0.0.1');
    assert.equal(t.server.lan().on, true);
    assert.equal(t.server.url, `http://127.0.0.1:${port}`, '이 컴퓨터의 도구가 쓰는 주소는 그대로다');
    const auth = { authorization: `Bearer ${t.human}` };
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `127.0.0.1:${port}` }), 200);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10:${port}` }), 200);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10:${port}`, origin: `http://192.168.1.10:${port}` }), 200);
    assert.equal(await get(port, '/', { host: `192.168.1.10:${port}` }), 200, '다른 컴퓨터의 브라우저가 화면 파일을 받는다');
    // 키가 없으면 Host 를 지나도 받지 않는다
    assert.equal(await get(port, '/api/capabilities', { host: `192.168.1.10:${port}` }), 401);
    // 이름, 다른 포트, 다른 망, https 의 Origin 은 lan 이어도 거절한다
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `evil.example:${port}` }), 403);
    assert.equal(await get(port, '/', { host: `evil.example:${port}` }), 403);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10.evil.example:${port}` }), 403);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10:${port + 1}` }), 403);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `10.0.0.1:${port}` }), 403);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10:${port}`, origin: `https://192.168.1.10:${port}` }), 403);
    assert.equal(await get(port, '/api/capabilities', { ...auth, host: `192.168.1.10:${port}`, origin: 'http://evil.example' }), 403);
    // 외부 연결 로그인의 돌아오는 주소는 lan 이어도 이 컴퓨터의 Host 만 받는다(12절 3번). 이 컴퓨터의 Host 는 state 가 없어 400 이다
    assert.equal(await get(port, '/oauth/callback?state=x&code=y', { host: `192.168.1.10:${port}` }), 403);
    assert.equal(await get(port, '/oauth/callback?state=x&code=y', { host: `127.0.0.1:${port}` }), 400);
  } finally {
    await t.close();
  }
});

test('lan 이면 이 컴퓨터의 192.168 주소로 붙은 연결을 받는다', { skip: own192 ? false : 'no 192.168 address on this computer' }, async () => {
  const t = await serve(true);
  try {
    const res = await fetch(`http://${own192}:${t.server.port}/api/capabilities`, { headers: { authorization: `Bearer ${t.human}` } });
    assert.equal(res.status, 200);
  } finally {
    await t.close();
  }
  // lan 이 아니면 그 주소에서 받지 않는다
  const local = await serve(false);
  try {
    await assert.rejects(fetch(`http://${own192}:${local.server.port}/api/capabilities`, { headers: { authorization: `Bearer ${local.human}` } }));
  } finally {
    await local.close();
  }
});

/** 그 주소로 붙어 요청 한 줄을 보내고, 연결이 닫힐 때까지 받은 바이트 수. */
async function rawRequest(address: string, port: number): Promise<number> {
  const socket = net.connect(port, address);
  const received: Buffer[] = [];
  socket.on('data', (d) => received.push(d));
  socket.on('error', () => undefined);
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()).once('close', () => resolve()));
  socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`, () => undefined);
  await new Promise<void>((resolve) => (socket.destroyed ? resolve() : socket.once('close', () => resolve())));
  return Buffer.concat(received).length;
}

test('lan 이어도 이 컴퓨터의 192.168 밖의 주소(10.x, 172.16.x)에서는 받지 않는다', { skip: ownOther ? false : 'no IPv4 address outside 192.168 on this computer' }, async () => {
  // 대조: 0.0.0.0 에서 받는 보통의 서버는 그 주소로 붙은 요청에 답한다. 아래의 빈 응답이 망이나 방화벽 때문이 아님을 보인다
  const plain = http.createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => plain.listen(0, '0.0.0.0', () => resolve()));
  try {
    const plainPort = (plain.address() as net.AddressInfo).port;
    assert.ok((await rawRequest(ownOther!, plainPort)) > 0, `${ownOther} 로 붙은 연결이 보통의 서버에 닿는다`);
  } finally {
    await new Promise<void>((resolve) => plain.close(() => resolve()));
  }
  const t = await serve(true);
  try {
    assert.equal(await rawRequest(ownOther!, t.server.port), 0, `${ownOther} 로 붙은 연결에 아무것도 답하지 않는다`);
    // 같은 서버가 이 컴퓨터의 연결에는 그대로 답한다
    assert.equal(await get(t.server.port, '/api/capabilities', { authorization: `Bearer ${t.human}`, host: `127.0.0.1:${t.server.port}` }), 200);
  } finally {
    await t.close();
  }
});
