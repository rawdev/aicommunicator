// 내부망 연결을 켜고 끄는 것(lan.ts)의 차례. 서버를 여는 도중에 끄거나 코어를 끄는 것처럼 때가 맞아야 하는 것을 여는 데 걸리는 시간을 늘려서 본다.
// 코어와 함께 보는 것은 tests/e2e/lan-switch.test.ts 다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { LanSwitch, type LanOptions, type LanView } from './lan.ts';

const A = '192.168.7.7';

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '::1', r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function make(o: Partial<LanOptions> & { slowMs?: number } = {}) {
  const port = await freePort();
  const made: http.Server[] = [];
  const told: LanView[] = [];
  const { slowMs, ...rest } = o;
  const lan = new LanSwitch({
    port: () => port,
    server: () => {
      const s = http.createServer((_q, res) => res.end('ok'));
      made.push(s);
      if (slowMs) {
        const listen = s.listen.bind(s) as (...a: unknown[]) => http.Server;
        s.listen = ((...a: unknown[]) => (setTimeout(() => listen(...a), slowMs), s)) as typeof s.listen;
      }
      return s;
    },
    addresses: () => [A],
    peerAllowed: () => true,
    host: () => '::1',
    onChange: (v) => void told.push(v),
    checkMs: 30,
    ...rest,
  });
  const reach = () =>
    new Promise<string>((resolve) => {
      http.get({ host: '::1', port, agent: false }, (res) => resolve(String(res.resume().statusCode))).on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
    });
  return { lan, made, told, reach, listening: () => made.filter((s) => s.listening).length };
}

test('서버를 여는 도중에 끄면 바로 꺼진 것이 되고, 다 열린 뒤에 닫는다', async () => {
  const t = await make({ slowMs: 80 });
  const on = t.lan.set(true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(t.made.length, 1, '여는 도중이다');
  const off = t.lan.set(false);
  assert.equal(t.lan.on, false, '차례를 기다리지 않는다');
  assert.deepEqual([await on, await off], Array(2).fill({ on: false, addresses: [], problems: [] }));
  assert.equal(t.listening(), 0);
  assert.equal(await t.reach(), 'ECONNREFUSED');
  assert.deepEqual(t.told, [], '바뀐 것이 없어 알리지 않는다');
  // 여는 도중에 끄고 다시 켜면 켜진 것이 남는다
  t.lan.set(true);
  await new Promise((r) => setTimeout(r, 20));
  t.lan.set(false);
  assert.deepEqual(await t.lan.set(true), { on: true, addresses: [A], problems: [] });
  assert.equal(t.listening(), 1);
  assert.equal(await t.reach(), '200');
  await t.lan.close();
});

test('여는 도중에 코어를 끄면 서버가 남지 않고, 그 뒤에는 켜지지 않는다', async () => {
  const t = await make({ slowMs: 80 });
  void t.lan.set(true);
  await new Promise((r) => setTimeout(r, 20));
  await t.lan.close();
  assert.equal(t.listening(), 0);
  await t.lan.set(true);
  assert.equal(t.listening(), 0);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.made.length, 1, '주소를 다시 보지도 않는다');
  assert.deepEqual(t.told, []);
});

test('코어를 끌 때는 도는 요청이 끝나기를 기다린다', async () => {
  let answer = () => undefined as void;
  const t = await make({
    server: () => http.createServer((_q, res) => (answer = () => void res.end('late'))),
  });
  await t.lan.set(true);
  const got = t.reach();
  const asked = answer;
  while (answer === asked) await new Promise((r) => setTimeout(r, 5));
  const closed = t.lan.close();
  await new Promise((r) => setTimeout(r, 50));
  answer();
  assert.equal(await got, '200');
  await closed;
});

test('받지 않는 상대의 연결은 요청을 읽기 전에 끊는다', async () => {
  let asked = 0;
  const seen: (string | undefined)[] = [];
  const t = await make({ server: () => http.createServer((_q, res) => (asked++, res.end('ok'))), peerAllowed: (a) => (seen.push(a), false) });
  await t.lan.set(true);
  assert.equal(await t.reach(), 'ECONNRESET');
  assert.deepEqual([asked, seen], [0, ['::1']]);
  await t.lan.close();
});

test('연 서버가 오류를 내면 까닭을 알리고 다시 연다. 알리는 일이 실패해도 켜고 끄기는 된다', async () => {
  const lines: string[] = [];
  const t = await make({
    log: (line) => lines.push(line),
    onChange: async () => {
      throw new Error('disk full');
    },
  });
  assert.deepEqual((await t.lan.set(true)).addresses, [A]);
  t.made[0].emit('error', Object.assign(new Error('gone'), { code: 'EADDRNOTAVAIL' }));
  assert.deepEqual(t.lan.view(), { on: true, addresses: [], problems: [{ address: A, code: 'EADDRNOTAVAIL' }] });
  for (let i = 0; i < 100 && t.lan.view().addresses.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(t.lan.view(), { on: true, addresses: [A], problems: [] });
  assert.equal(await t.reach(), '200');
  assert.deepEqual(await t.lan.set(false), { on: false, addresses: [], problems: [] });
  assert.ok(lines.some((l) => l.includes('disk full')));
  await t.lan.close();
});
