// 운영체제가 fetch 와 브라우저가 열지 않는 번호를 주어도 코어와 시험의 가짜 서버에 닿는다(ports.ts, tests/ports.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Auth, Engine, openStorage } from '../index.ts';
import { runner } from '../../../../tests/conformance/helpers.ts';
import { blockedPort } from './ports.ts';
import { startCoreServer } from './server.ts';

type Listen = (this: net.Server, ...args: unknown[]) => net.Server;
const proto = net.Server.prototype as unknown as { listen: Listen };

/** 지금 비어 있는 막힌 번호 count 개. 다른 프로그램이 쓰고 있으면 건너뛴다. */
async function blockedFree(count: number): Promise<number[]> {
  const free: number[] = [];
  for (let p = 1024; p < 65536 && free.length < count; p += 1) {
    if (!blockedPort(p)) continue;
    const s = net.createServer();
    const ok = await new Promise<boolean>((r) => s.once('error', () => r(false)).listen(p, '127.0.0.1', () => r(true)));
    if (ok) await new Promise((r) => s.close(r));
    if (ok) free.push(p);
  }
  return free;
}

/** 포트 0 을 달라는 첫 몇 번에 운영체제가 막힌 번호를 준 것처럼 한다. given 은 실제로 준 번호다. */
function giveBlocked(ports: number[]) {
  const before = proto.listen;
  const given: number[] = [];
  proto.listen = function (...args) {
    if (args[0] !== 0 || given.length === ports.length) return before.apply(this, args);
    given.push(ports[given.length]);
    return before.call(this, given.at(-1), ...args.slice(1));
  };
  return { given, restore: () => void (proto.listen = before) };
}

test('막힌 번호에 켠 서버에는 fetch 가 닿지 못한다', async () => {
  const [port] = await blockedFree(1);
  const s = http.createServer((_q, res) => res.end('ok'));
  await new Promise<void>((r) => s.listen(port, '127.0.0.1', r));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), (e: Error) => (e.cause as Error).message === 'bad port');
  await new Promise((r) => s.close(r));
});

test('코어는 포트 0 에 막힌 번호를 받으면 다른 번호로 다시 연다. 고른 번호는 그대로 쓴다', async () => {
  const ports = await blockedFree(3);
  const storage = await openStorage('sqlite::memory:');
  const auth = new Auth(storage);
  await auth.ensureDefaults();
  const plugins = new Map();
  const start = (port: number) => startCoreServer({ engine: new Engine(storage, runner, plugins), auth, plugins, port, log: () => {} });
  const os = giveBlocked(ports.slice(0, 2));
  try {
    const core = await start(0);
    assert.deepEqual(os.given, ports.slice(0, 2), '막힌 번호를 두 번 받았다');
    assert.equal(blockedPort(core.port), false);
    assert.equal(core.url, `http://127.0.0.1:${core.port}`);
    assert.equal((await fetch(`${core.url}/api/home`)).status, 401);
    await core.close();
    const chosen = await start(ports[2]);
    assert.equal(chosen.port, ports[2]);
    await chosen.close();
  } finally {
    os.restore();
    await storage.close();
  }
});

test('시험의 가짜 서버도 막힌 번호를 받으면 다시 연다. 콜백과 listening 은 한 번이고 close 는 닫을 때만 온다', async () => {
  const ports = await blockedFree(2);
  const before = proto.listen;
  const os = giveBlocked(ports);
  const s = http.createServer((_q, res) => res.end('ok'));
  try {
    // tests/ports.mjs 를 지금의 listen 위에 새로 얹는다
    const again = '../../../../tests/ports.mjs?again';
    await import(again);
    const seen: string[] = [];
    s.on('listening', () => seen.push('listening')).on('close', () => seen.push('close'));
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => (seen.push('callback'), r())));
    assert.deepEqual(os.given, ports);
    const { port } = s.address() as net.AddressInfo;
    assert.equal(blockedPort(port), false);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
    assert.deepEqual(seen, ['listening', 'callback', 'close']);
  } finally {
    proto.listen = before;
    if (s.listening) s.close();
  }
});
