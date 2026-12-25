// aic start --lan 과 aic lan on, off(install-and-cli.md 12절). 켤 때 알리는 글, run.json 의 lan, aic status 의 망 줄, 이미 --lan 없이 켜진 코어, 뒤에서
// 켠 코어가 --lan 을 물려받는지, 도는 동안 켜고 끄기, 다시 시작하면 꺼지는지. 다른 컴퓨터에서 붙는 것은 시험에서 할 수 없어 Host 머리글만 바꿔 127.0.0.1 로 붙는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { lanAddresses } from '../../core/src/auth/auth.ts';
import { lanLines, startHere, switchLan } from './app.ts';
import { layout } from './paths.ts';
import { readRun, runFile, updateRun, writeRun, type RunInfo } from './run.ts';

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

test('내부망을 켰을 때 알리는 글: 주소마다 화면 주소, 받지 못하는 까닭, 경고 한 줄, 다른 컴퓨터의 AI 를 붙이는 방법. AI 키 값은 없다', () => {
  const human = 'h'.repeat(64);
  const one = lanLines({ port: 4320, addresses: ['192.168.0.39'], problems: [] }, '/data/aic', human);
  assert.deepEqual(one, [
    'Network: this computer and 192.168.x.x',
    `Screen on this network: http://192.168.0.39:4320/#key=${human}`,
    'Warning: this connection is not encrypted. Anyone on this network who sees the connection ID can read and change your works. Use it only on a network you trust.',
    'To turn it off while AIC keeps running, run aic lan off. It is also off after you stop AIC and start it again, unless you start it with --lan.',
    `To connect an AI on another computer, run aic bridge there with AIC_URL=http://192.168.0.39:4320/mcp and AIC_KEY set to the AI's connection ID ("ai") in ${path.join('/data/aic', 'keys.json')} of this computer.`,
  ]);
  const two = lanLines({ port: 5000, addresses: ['192.168.0.39', '192.168.1.7'], problems: [] }, '/data/aic', human);
  assert.equal(two.filter((l) => l.startsWith('Screen on this network: ')).length, 2);
  assert.match(two.at(-1)!, /AIC_URL=http:\/\/192\.168\.0\.39:5000\/mcp \(or another address above\)/);
  // 192.168 주소가 없으면 그렇다고 알리고, 경고와 붙이는 방법은 그대로 적는다(켜 둔 동안 주소를 다시 보므로 망에 들어가면 붙는다)
  const none = lanLines({ port: 4320, addresses: [], problems: [] }, '/data/aic', human);
  assert.ok(none.some((l) => l.startsWith('No 192.168 address was found on this computer.')));
  assert.ok(!none.some((l) => l.startsWith('Screen on this network: ')));
  assert.ok(none.some((l) => l.startsWith('Warning: this connection is not encrypted.')));
  assert.match(none.at(-1)!, /AIC_URL=http:\/\/<192\.168 address of this computer>:4320\/mcp/);
  // 포트를 열지 못한 주소는 화면 주소로 보이지 않고 까닭을 적는다
  const busy = lanLines({ port: 4320, addresses: ['192.168.1.7'], problems: [{ address: '192.168.0.39', code: 'EADDRINUSE' }, { address: '192.168.2.2', code: 'EACCES' }] }, '/data/aic', human);
  assert.equal(busy.filter((l) => l.startsWith('Screen on this network: ')).length, 1);
  assert.ok(busy.includes('Could not open 192.168.0.39:4320, because another program is using port 4320 on that address. AIC tries again every few seconds.'));
  assert.ok(busy.includes('Could not open 192.168.2.2:4320 (EACCES). AIC tries again every few seconds.'));
  assert.ok(!busy.some((l) => l.startsWith('No 192.168 address')));
});

test('startHere 에 lan 을 주면 켠 채로 켜지고 run.json 에 lan 을 적는다. 127.0.0.1 의 서버는 그대로다. 주지 않으면 꺼져 있다', async () => {
  const l = layout(here);
  const data = tmp();
  const started = await startHere({ layout: l, port: 0, data, lan: true, log: () => undefined });
  try {
    assert.equal(started.core.server.address, '127.0.0.1');
    assert.equal(started.core.server.lan().on, true);
    assert.deepEqual(started.core.server.lan().addresses, lanAddresses());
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
    assert.deepEqual(local.core.server.lan(), { on: false, addresses: [], problems: [] });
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
    assert.match(started.stdout, /\nWarning: this connection is not encrypted\. Anyone on this network who sees the connection ID can read and change your works\. Use it only on a network you trust\.\n/);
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
    assert.match(st.stdout, /\nNetwork: this computer and 192\.168\.x\.x\n/);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, true);

    // 이미 --lan 으로 켜져 있으면 새로 켜지 않고 같은 글을 다시 알린다
    const again = aic('start', '--lan', '--data', data);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /Already running/);
    assert.match(again.stdout, /\nWarning: this connection is not encrypted\./);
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
    assert.doesNotMatch(local.stdout, /Warning: this connection/);
    assert.doesNotMatch(local.stdout, /Screen on this network/);
    assert.equal(await get(run.port, `127.0.0.1:${run.port}`, keys.human), 200);
    assert.equal(await get(run.port, `192.168.1.10:${run.port}`, keys.human), 403);
    assert.equal(await get(run.port, `evil.example:${run.port}`, keys.human), 403);
    const own = lanAddresses()[0];
    if (own) await assert.rejects(fetch(`http://${own}:${run.port}/api/capabilities`, { headers: { authorization: `Bearer ${keys.human}` } }), '127.0.0.1 에서만 받는다');
    assert.match(aic('status', '--data', data).stdout, /\nNetwork: this computer only\n/);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, false);

    // 이미 이 컴퓨터만 받는 코어에 aic start --lan 을 부르면 aic lan on 을 알린다
    const asked = aic('start', '--lan', '--data', data);
    assert.equal(asked.status, 1);
    assert.match(asked.stdout, /Already running/);
    assert.match(asked.stdout, /It is already running, and only this computer can connect\. To allow connections from this network, run aic lan on\./);
    assert.doesNotMatch(asked.stdout, /Warning: this connection/);
    assert.equal(readRun(data)?.lan, undefined, '켜진 코어는 그대로다');

    // 도는 동안 켠다. 같은 프로세스이고 run.json 과 aic status 가 따라간다
    const on = aic('lan', 'on', '--data', data);
    assert.equal(on.status, 0, on.stderr + on.stdout);
    assert.match(on.stdout, /^Turned on local network connections\.\nNetwork: this computer and 192\.168\.x\.x\n/);
    assert.match(on.stdout, /\nWarning: this connection is not encrypted\./);
    assert.ok(!on.stdout.includes(keys.ai), 'AI 키 값은 적지 않는다');
    for (const a of lanAddresses()) assert.ok(on.stdout.includes(`Screen on this network: http://${a}:${run.port}/#key=${keys.human}`), a);
    assert.deepEqual(readRun(data), { ...run, lan: true }, 'lan 만 바뀐다');
    assert.equal(await get(run.port, `192.168.1.10:${run.port}`, keys.human), 200);
    if (own) assert.equal((await fetch(`http://${own}:${run.port}/api/capabilities`, { headers: { authorization: `Bearer ${keys.human}` } })).status, 200);
    assert.match(aic('status', '--data', data).stdout, /\nNetwork: this computer and 192\.168\.x\.x\n/);
    const live = JSON.parse(aic('status', '--json', '--data', data).stdout) as { lan: boolean; lanAddresses: string[]; lanProblems: unknown[] };
    assert.deepEqual([live.lan, live.lanAddresses, live.lanProblems], [true, lanAddresses(), []]);
    assert.match(aic('lan', 'on', '--data', data).stdout, /^Local network connections are already on\.\n/);

    const off = aic('lan', 'off', '--data', data);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(off.stdout, 'Turned off local network connections. Phones and other computers on this network were disconnected.\n');
    assert.deepEqual(readRun(data), run);
    assert.equal(await get(run.port, `192.168.1.10:${run.port}`, keys.human), 403);
    if (own) await assert.rejects(fetch(`http://${own}:${run.port}/api/capabilities`));
    assert.match(aic('status', '--data', data).stdout, /\nNetwork: this computer only\n/);
    assert.equal(aic('lan', 'off', '--data', data).stdout, 'Local network connections are already off.\n');
    assert.equal(aic('lan', '--data', data).status, 2);
    assert.equal(aic('lan', 'maybe', '--data', data).status, 2);
    // 켠 채로 끈다. 아래에서 꺼진 코어와 다시 켠 코어를 본다
    assert.equal(aic('lan', 'on', '--data', data).status, 0);
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }

  // 꺼진 코어는 켜지 않고 알린다
  const cold = aic('lan', 'on', '--data', data);
  assert.equal(cold.status, 1);
  assert.equal(cold.stdout, 'AIC is not running. To start it with local network connections on, run aic start --lan.\n');
  assert.equal(aic('lan', 'off', '--data', data).status, 0);
  assert.equal(readRun(data), null);
  // 켠 채로 껐어도 다시 켜면 꺼져 있다
  assert.equal(aic('start', '--background', '--port', '0', '--data', data).status, 0);
  try {
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, false);
  } finally {
    assert.match(aic('stop', '--data', data).stdout, /Stopped the core\./);
  }
});

test('명령으로 플러그인을 바꾸어 코어를 새 프로세스로 다시 켤 때: 내부망 연결은 켜져 있었으면 켜진 채, 꺼져 있었으면 꺼진 채다', { timeout: 180_000 }, async () => {
  const data = tmp();
  const l = layout(here);
  const plugin = path.join(tmp(), 'plugin');
  const aic = (...args: string[]) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
  const made = aic('plugin', 'new', 'tester.lan-keep', plugin);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  assert.equal(aic('start', '--background', '--lan', '--port', '0', '--data', data).status, 0);
  try {
    const first = readRun(data)!;
    assert.equal(first.lan, true);
    const installed = aic('plugin', 'install', plugin, '--yes', '--data', data);
    assert.equal(installed.status, 0, installed.stderr + installed.stdout);
    assert.match(installed.stdout, /Restarted the core in the background[^\n]*\nLocal network connections are still on\.\n/);
    const second = readRun(data)!;
    assert.notEqual(second.pid, first.pid, '새 프로세스다');
    assert.equal(second.lan, true);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, true);

    assert.equal(aic('lan', 'off', '--data', data).status, 0);
    const removed = aic('plugin', 'remove', 'tester.lan-keep', '--yes', '--data', data);
    assert.equal(removed.status, 0, removed.stderr + removed.stdout);
    assert.match(removed.stdout, /Restarted the core in the background/);
    assert.doesNotMatch(removed.stdout, /Local network connections/);
    assert.notEqual(readRun(data)!.pid, second.pid);
    assert.equal(JSON.parse(aic('status', '--json', '--data', data).stdout).lan, false);
  } finally {
    aic('stop', '--data', data);
  }
});

test('같은 프로세스에서 다시 켤 때(플러그인을 바꾼 뒤): 내부망 연결은 켜져 있었으면 켜진 채, 꺼져 있었으면 꺼진 채다', { timeout: 120_000 }, async () => {
  const l = layout(here);
  for (const c of [
    { lan: false, press: [], after: false },
    { lan: false, press: [true], after: true },
    { lan: true, press: [], after: true },
    { lan: true, press: [false], after: false },
  ]) {
    const data = tmp();
    const started = await startHere({ layout: l, port: 0, data, lan: c.lan, log: () => undefined });
    try {
      for (const on of c.press) assert.equal((await switchLan(data, on)).code, 0);
      const before = started.core;
      assert.equal(readRun(data)?.lan === true, before.server.lan().on);
      await started.restart();
      assert.notEqual(started.core, before);
      assert.equal(started.core.server.lan().on, c.after, JSON.stringify(c));
      assert.equal(readRun(data)?.lan, c.after ? true : undefined);
      assert.deepEqual(started.core.server.lan().addresses, c.after ? lanAddresses() : []);
      // 다시 켠 코어도 켜고 끌 수 있고 run.json 이 따라간다
      assert.equal((await switchLan(data, !c.after)).code, 0);
      assert.equal(readRun(data)?.lan, c.after ? undefined : true);
    } finally {
      await started.stop();
    }
    assert.equal(fs.existsSync(runFile(data)), false, '끈 뒤 run.json 이 다시 생기지 않는다');
  }
});

test('updateRun: 자기 것만 고치고, 없거나 다른 코어의 run.json 은 두며, 읽는 쪽은 반쯤 쓴 것을 보지 않는다', async () => {
  const data = tmp();
  const mine: RunInfo = { pid: process.pid, port: 1, url: 'http://127.0.0.1:1', data, version: '0', startedAt: '2026-12-25T00:00:00.000Z', plugins: Array.from({ length: 400 }, (_, i) => ({ id: `x.p${i}`, version: '1.0.0' })) };
  assert.equal(await updateRun(mine), false, '없으면 만들지 않는다');
  assert.equal(fs.existsSync(runFile(data)), false);
  const other = { ...mine, pid: mine.pid + 1 };
  writeRun(other);
  assert.equal(await updateRun({ ...mine, lan: true }), false);
  assert.deepEqual(readRun(data), other);
  // 같은 번호를 다시 받은 다른 프로세스의 것
  writeRun({ ...mine, startedAt: '2026-12-24T00:00:00.000Z' });
  assert.equal(await updateRun({ ...mine, lan: true }), false);
  writeRun(mine);
  // 다른 프로세스가 쉬지 않고 읽는 동안 여러 번 고친다
  const reader = spawn(process.execPath, ['-e', `const fs=require('fs');const f=process.argv[1];let n=0,bad=0;const until=Date.now()+1500;console.log('go');while(Date.now()<until){try{JSON.parse(fs.readFileSync(f,'utf8'));n++}catch(e){if(e instanceof SyntaxError)bad++}}console.log(JSON.stringify({n,bad}))`, runFile(data)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  reader.stdout.on('data', (d) => (out += String(d)));
  const ended = new Promise((r) => reader.on('close', r));
  while (!out.includes('go')) await new Promise((r) => setTimeout(r, 10));
  for (let i = 0; i < 40; i++) {
    const { lan: _lan, ...rest } = mine;
    assert.equal(await updateRun(i % 2 ? rest : { ...rest, lan: true }), true);
  }
  await ended;
  const seen = JSON.parse(out.trim().split('\n').at(-1)!) as { n: number; bad: number };
  assert.ok(seen.n > 0);
  assert.equal(seen.bad, 0, '반쯤 쓴 run.json 을 읽지 않는다');
  assert.deepEqual(fs.readdirSync(data), ['run.json'], '옆에 쓴 파일이 남지 않는다');
});

test('aic lan: 살아 있는 코어가 답하지 않으면 꺼진 것으로 보지 않는다. 늦게라도 답하면 끄고, 끝난 프로세스의 run.json 이면 꺼진 것이다', { timeout: 60_000 }, async () => {
  let blocked = true;
  let posts = 0;
  const slow = http.createServer((req, res) => {
    if (blocked) return;
    const send = (body: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/process') return send({ ok: true, pid: process.pid });
    if (req.url === '/api/network' && req.method === 'POST') {
      posts += 1;
      return send({ ok: true, lan: false, port: 1, addresses: [], problems: [], changed: true });
    }
    return send({});
  });
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
  const port = (slow.address() as { port: number }).port;
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: 'h', ai: 'a' }));
  const run: RunInfo = { pid: process.pid, port, url: `http://127.0.0.1:${port}`, data, version: '0', startedAt: new Date().toISOString(), plugins: [], lan: true };
  writeRun(run);
  try {
    const unsure = await switchLan(data, false, 0);
    assert.equal(unsure.code, 1);
    assert.match(unsure.lines[0], /did not answer in time, so it is not known whether/);
    assert.equal(posts, 0);
    setTimeout(() => (blocked = false), 1000);
    assert.equal((await switchLan(data, false)).code, 0);
    assert.equal(posts, 1);
    blocked = true;
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeRun({ ...run, pid: gone });
    assert.match((await switchLan(data, false)).lines[0], /^AIC is not running/);
  } finally {
    slow.closeAllConnections();
    await new Promise<void>((r) => slow.close(() => r()));
  }
});

test('aic status: 내부망 상태를 알리지 못하는 옛 코어가 --lan 으로 켜져 있으면 주소를 찾지 못했다고 하지 않는다', { skip: lanAddresses().length === 0 }, async () => {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: 'h', ai: 'a' }));
  const old = http.createServer((req, res) => {
    const known = req.url === '/api/capabilities';
    res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>((r) => old.listen(0, '127.0.0.1', r));
  const port = (old.address() as { port: number }).port;
  writeRun({ pid: process.pid, port, url: `http://127.0.0.1:${port}`, data, version: '1.28.0', startedAt: new Date().toISOString(), plugins: [], lan: true });
  try {
    const child = spawn(process.execPath, [...layout(here).nodeArgs, 'status', '--data', data], { cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += String(d)));
    await new Promise((r) => child.on('close', r));
    assert.match(out, /Network: this computer and 192\.168\.x\.x/);
    assert.doesNotMatch(out, /No 192\.168 address/);
  } finally {
    old.closeAllConnections();
    await new Promise<void>((r) => old.close(() => r()));
  }
});

test('aic lan: 이 기능을 모르는 옛 코어, 낡은 run.json', async () => {
  // 옛 코어는 GET /api/network 에만 답하고 POST 에는 404 다
  let lan = false;
  let pid = process.pid;
  const old = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/network' && req.method === 'GET') return send(200, { ok: true, lan, port: 1, addresses: [] });
    if (req.url === '/api/process') return send(200, { ok: true, pid });
    if (req.url === '/api/capabilities') return send(200, {});
    return send(404, { error: 'not found' });
  });
  await new Promise<void>((r) => old.listen(0, '127.0.0.1', r));
  const port = (old.address() as { port: number }).port;
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: 'h', ai: 'a' }));
  writeRun({ pid: process.pid, port, url: `http://127.0.0.1:${port}`, data, version: '1.30.0', startedAt: new Date().toISOString(), plugins: [] });
  try {
    assert.deepEqual(await switchLan(data, true), { lines: ['The running AIC is an older version that cannot turn local network connections on while it runs. Run aic stop and then aic start --lan.'], code: 1 });
    assert.deepEqual(await switchLan(data, false), { lines: ['Local network connections are already off.'], code: 0 });
    lan = true;
    assert.deepEqual(await switchLan(data, false), { lines: ['The running AIC is an older version that cannot turn local network connections off while it runs. Run aic stop and then aic start.'], code: 1 });
    pid += 1;
    const stale = await switchLan(data, true);
    assert.equal(stale.code, 1);
    assert.match(stale.lines[0], /so nothing was changed\.$/);
  } finally {
    await new Promise<void>((r) => old.close(() => r()));
  }
});
