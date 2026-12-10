// aic start --lan(install-and-cli.md 12절). 켤 때 알리는 글, run.json 의 lan, aic status 의 망 줄, 이미 --lan 없이 켜진 코어, 뒤에서 켠 코어가
// --lan 을 물려받는지. 다른 컴퓨터에서 붙는 것은 시험에서 할 수 없어 Host 머리글만 바꿔 127.0.0.1 로 붙는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { lanAddresses, lanLines, startHere } from './app.ts';
import { layout } from './paths.ts';
import { readRun } from './run.ts';

// 이 시험이 켜는 코어는 브라우저를 열지 않고 Codex 공유 서버를 다루지 않는다(cli.test.ts 와 같다)
process.env.AIC_NO_BROWSER = '1';
process.env.AIC_NO_CODEX_SERVER = '1';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-lan-'));
const readKeysOf = (data: string) => JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { human: string; ai: string };

/** 127.0.0.1 로 붙고 Host 머리글만 바꿔 보낸다. fetch 는 Host 를 바꾸지 못한다. */
function get(port: number, host: string, key: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/capabilities', headers: { host, authorization: `Bearer ${key}` }, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end();
  });
}

const iface = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4', internal = false) =>
  ({ address, family, internal, netmask: '', mac: '', cidr: null, ...(family === 'IPv6' ? { scopeid: 0 } : {}) }) as os.NetworkInterfaceInfo;

test('이 컴퓨터의 192.168 주소: 다른 망, IPv6, loopback 은 빼고 같은 주소는 한 번만', () => {
  const found = lanAddresses({
    eth: [iface('fe80::1', 'IPv6'), iface('192.168.0.39')],
    wifi: [iface('192.168.1.7'), iface('192.168.0.39')],
    loop: [iface('127.0.0.1', 'IPv4', true), iface('::1', 'IPv6', true)],
    wsl: [iface('172.22.160.1'), iface('10.0.0.5'), iface('192.169.0.1')],
    none: undefined,
  });
  assert.deepEqual(found, ['192.168.0.39', '192.168.1.7']);
  assert.deepEqual(lanAddresses({}), []);
});

test('--lan 의 알리는 글: 주소마다 화면 주소, 경고 한 줄, 다른 컴퓨터의 AI 를 붙이는 방법. AI 키 값은 없다', () => {
  const human = 'h'.repeat(64);
  const one = lanLines(4320, '/data/aic', human, ['192.168.0.39']);
  assert.deepEqual(one, [
    'Network: this computer and 192.168.x.x (started with --lan)',
    `Screen on this network: http://192.168.0.39:4320/#key=${human}`,
    'Warning: anyone on this network who sees the connection ID can read and change your works. Use --lan only on a network you trust.',
    `To connect an AI on another computer, run aic bridge there with AIC_URL=http://192.168.0.39:4320/mcp and AIC_KEY set to the AI's connection ID ("ai") in ${path.join('/data/aic', 'keys.json')} of this computer.`,
  ]);
  const two = lanLines(5000, '/data/aic', human, ['192.168.0.39', '192.168.1.7']);
  assert.equal(two.filter((l) => l.startsWith('Screen on this network: ')).length, 2);
  assert.match(two.at(-1)!, /AIC_URL=http:\/\/192\.168\.0\.39:5000\/mcp \(or another address above\)/);
  // 192.168 주소가 없으면 그렇다고 알리고, 경고와 붙이는 방법은 그대로 적는다(0.0.0.0 에서 받으므로 망에 들어가면 붙는다)
  const none = lanLines(4320, '/data/aic', human, []);
  assert.ok(none.some((l) => l.startsWith('No 192.168 address was found on this computer.')));
  assert.ok(!none.some((l) => l.startsWith('Screen on this network: ')));
  assert.ok(none.some((l) => l.startsWith('Warning: anyone on this network who sees the connection ID')));
  assert.match(none.at(-1)!, /AIC_URL=http:\/\/<192\.168 address of this computer>:4320\/mcp/);
});

test('startHere 에 lan 을 주면 0.0.0.0 에서 받고 run.json 에 lan 을 적는다. 주지 않으면 127.0.0.1 이다', async () => {
  const l = layout(here);
  const data = tmp();
  const started = await startHere({ layout: l, port: 0, data, lan: true, log: () => undefined });
  try {
    assert.equal(started.core.server.address, '0.0.0.0');
    assert.equal(started.info.lan, true);
    assert.equal(readRun(data)?.lan, true);
    assert.equal(readRun(data)?.url, `http://127.0.0.1:${started.info.port}`);
  } finally {
    await started.stop();
  }
  const localData = tmp();
  const local = await startHere({ layout: l, port: 0, data: localData, log: () => undefined });
  try {
    assert.equal(local.core.server.address, '127.0.0.1');
    assert.equal(local.info.lan, undefined);
    assert.equal('lan' in readRun(localData)!, false, '이 컴퓨터만이면 run.json 에 lan 이 없다');
  } finally {
    await local.stop();
  }
});

test('aic start --background --lan: 알리는 글, run.json, Host, aic status, 이미 켜진 코어(install-and-cli.md 12절)', { timeout: 180_000 }, async () => {
  const l = layout(here);
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
  const data = tmp();

  const started = aic('start', '--background', '--lan', '--port', '0', '--data', data);
  assert.equal(started.status, 0, started.stderr);
  const keys = readKeysOf(data);
  try {
    const run = readRun(data);
    assert.ok(run && run.port > 0);
    // 뒤에서 켠 코어가 --lan 을 물려받아 run.json 에 적었다. 이 컴퓨터의 도구가 쓰는 주소는 그대로 127.0.0.1 이다
    assert.equal(run.lan, true);
    assert.equal(run.url, `http://127.0.0.1:${run.port}`);
    assert.match(started.stdout, new RegExp(`Screen: http://127\\.0\\.0\\.1:${run.port}/#key=${keys.human}`));
    assert.match(started.stdout, /\nWarning: anyone on this network who sees the connection ID can read and change your works\. Use --lan only on a network you trust\.\n/);
    assert.match(started.stdout, /\nTo connect an AI on another computer, run aic bridge there with AIC_URL=http:\/\/.+:\d+\/mcp.* and AIC_KEY set to the AI's connection ID \("ai"\) in .+keys\.json of this computer\.\n/);
    for (const a of lanAddresses()) assert.ok(started.stdout.includes(`Screen on this network: http://${a}:${run.port}/#key=${keys.human}`), a);
    if (lanAddresses().length === 0) assert.match(started.stdout, /No 192\.168 address was found on this computer\./);
    assert.ok(!started.stdout.includes(keys.ai), 'AI 키 값은 적지 않는다');
    assert.ok(!started.stderr.includes(keys.ai));

    // Host 192.168.a.b:<port> 를 받고, 이름은 받지 않는다
    assert.equal(await get(run.port, `127.0.0.1:${run.port}`, keys.human), 200);
    assert.equal(await get(run.port, `192.168.1.10:${run.port}`, keys.human), 200);
    assert.equal(await get(run.port, `evil.example:${run.port}`, keys.human), 403);
    // 이 컴퓨터의 192.168 주소로 실제로 붙는다(그 주소가 있을 때)
    const own = lanAddresses()[0];
    if (own) {
      assert.equal((await fetch(`http://${own}:${run.port}/api/capabilities`, { headers: { authorization: `Bearer ${keys.human}` } })).status, 200);
      // 알린 AIC_URL 그대로 aic bridge 가 붙는다. 다른 컴퓨터처럼 이 데이터 폴더를 모르는 빈 폴더로 부른다
      const printed = /AIC_URL=(\S+)/.exec(started.stdout)![1];
      assert.equal(printed, `http://${own}:${run.port}/mcp`);
      const client = new Client({ name: 'lan-test', version: '0' });
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--data', tmp()], env: { ...process.env, AIC_URL: printed, AIC_KEY: keys.ai } as Record<string, string>, cwd: os.tmpdir(), stderr: 'pipe' }));
      try {
        assert.ok((await client.listTools()).tools.some((t) => t.name === 'describe_document'));
      } finally {
        await client.close();
      }
    }

    const st = aic('status', '--data', data);
    assert.match(st.stdout, /\nNetwork: this computer and 192\.168\.x\.x \(started with --lan\)\n/);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, true);

    // 이미 --lan 으로 켜져 있으면 새로 켜지 않고 같은 글을 다시 알린다
    const again = aic('start', '--lan', '--data', data);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /Already running/);
    assert.match(again.stdout, /\nWarning: anyone on this network who sees the connection ID/);
    assert.ok(!again.stdout.includes(keys.ai));
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }
  assert.equal(readRun(data), null);

  // --lan 없이 켜면 이 컴퓨터만이다
  const local = aic('start', '--background', '--port', '0', '--data', data);
  assert.equal(local.status, 0, local.stderr);
  try {
    const run = readRun(data);
    assert.ok(run && run.port > 0);
    assert.equal(run.lan, undefined);
    assert.doesNotMatch(local.stdout, /Warning: anyone on this network/);
    assert.doesNotMatch(local.stdout, /Screen on this network/);
    assert.equal(await get(run.port, `127.0.0.1:${run.port}`, keys.human), 200);
    assert.equal(await get(run.port, `192.168.1.10:${run.port}`, keys.human), 403);
    assert.equal(await get(run.port, `evil.example:${run.port}`, keys.human), 403);
    const own = lanAddresses()[0];
    if (own) await assert.rejects(fetch(`http://${own}:${run.port}/api/capabilities`, { headers: { authorization: `Bearer ${keys.human}` } }), '127.0.0.1 에서만 받는다');
    assert.match(aic('status', '--data', data).stdout, /\nNetwork: this computer only\n/);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, false);

    // 이미 --lan 없이 켜진 코어에 aic start --lan 을 부르면 끄고 다시 켜라고 알린다
    const asked = aic('start', '--lan', '--data', data);
    assert.equal(asked.status, 1);
    assert.match(asked.stdout, /Already running/);
    assert.match(asked.stdout, /It is running without --lan, so only this computer can connect\. To open it to this network, run aic stop and then aic start --lan\./);
    assert.doesNotMatch(asked.stdout, /Warning: anyone on this network/);
    assert.equal(readRun(data)?.lan, undefined, '켜진 코어는 그대로다');
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }
});
