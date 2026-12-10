// run.ts 의 시험: aic status 와 aic stop 이 낡은 run.json 의 프로세스 번호를 믿지 않는 것(2026-11-30). 며칠 지난 run.json 의 번호로
// 신호를 보내고 run.json 을 지웠는데, 같은 주소에서 답한 코어(소스의 main.ts 로 켠 것)는 그대로 돌았다. 이제 코어가 GET /api/process 로
// 자기 번호를 알리고, aic stop 은 그 번호가 run.json 의 것과 같을 때만 신호를 보낸다.
// 코어 대신 가짜 코어(http 서버)를 쓰고, 신호를 받으면 안 되는 다른 프로그램은 아무 일도 하지 않는 node 프로세스로 둔다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { layout } from './paths.ts';
import { coreUrl, ensureRunning, KeyRefusedError, readRun, startBackground, staleRun, status, stop, stopLines, writeRun } from './run.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-run-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEYS = { human: 'a'.repeat(64), ai: 'b'.repeat(64) };

/** 가짜 코어. 사람 키로 /api/capabilities 에 답한다. pid 를 주면 /api/process 로 알리고, 주지 않으면 그 주소가 없는 옛 코어다. /api/stop 은 받지 않는다. */
async function fakeCore(pid?: number) {
  let stopAsked = 0;
  const server = http.createServer((req, res) => {
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== `Bearer ${KEYS.human}`) return send(401, { error: 'key' });
    if (req.url === '/api/capabilities') return send(200, { edit: true, selection: true, language: 'ko' });
    if (req.url === '/api/process' && pid !== undefined) return send(200, { ok: true, pid });
    if (req.url === '/api/stop' && req.method === 'POST') {
      stopAsked += 1;
      return send(404, { error: '이 코어는 요청으로 끄지 않는다' });
    }
    return send(404, { error: 'none' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    stopAsked: () => stopAsked,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** 신호를 받으면 안 되는 다른 프로그램. 끝나면 exited 가 참이 된다. */
function bystander(): { child: ChildProcess; exited: () => boolean } {
  let exited = false;
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  child.on('exit', () => {
    exited = true;
  });
  return { child, exited: () => exited };
}

/** 그 가짜 코어의 주소와 다른 프로그램의 번호로 run.json 을 쓴 데이터 폴더. */
function dataWith(core: { port: number; url: string }, pid: number): string {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify(KEYS));
  writeRun({ pid, port: core.port, url: core.url, data, version: '0.0.0', startedAt: '2026-11-25T00:00:00.000Z', plugins: [] });
  return data;
}

test('run.json 의 주소에서 다른 프로세스의 코어가 답하면: status 는 run.json 의 번호를 켜진 코어로 보이지 않고, stop 은 신호도 끄는 요청도 보내지 않고 어느 프로세스가 답했는지 알린다', async () => {
  const core = await fakeCore(process.pid);
  const other = bystander();
  try {
    const data = dataWith(core, other.child.pid!);
    const st = await status(data);
    assert.equal(st.running, false, 'run.json 의 코어는 켜져 있지 않다');
    assert.equal(st.answered, process.pid);
    assert.equal(staleRun(st), true);

    const r = await stop(data, 500);
    assert.deepEqual(r, { outcome: 'other-core', pid: process.pid, runPid: other.child.pid, url: core.url });
    assert.equal(core.stopAsked(), 0, 'run.json 에 적힌 코어가 아니므로 끄라고 하지 않는다');
    await sleep(300);
    assert.equal(other.exited(), false, '낡은 run.json 의 번호로 신호를 보내지 않았다');
    assert.equal(readRun(data), null, '낡은 run.json 은 지운다');
    const lines = stopLines(r).join('\n');
    assert.match(lines, new RegExp(`is process ${process.pid}, not process ${other.child.pid} from run\\.json`));
    assert.match(lines, /so it was not stopped/);
    assert.doesNotMatch(lines, /Stopped the core/);
  } finally {
    other.child.kill();
    await core.close();
  }
});

test('프로세스 번호를 알리지 않는 옛 코어가 끄는 요청도 받지 않으면: run.json 의 프로세스인지 확인하지 못했으므로 신호를 보내지 않고 run.json 도 남긴다', async () => {
  const core = await fakeCore();
  const other = bystander();
  try {
    const data = dataWith(core, other.child.pid!);
    const st = await status(data);
    assert.equal(st.running, true, '번호를 알리지 않으면 전처럼 run.json 의 코어로 본다');
    assert.equal(st.answered, null);
    assert.equal(staleRun(st), false);

    const r = await stop(data, 500);
    assert.deepEqual(r, { outcome: 'unconfirmed', runPid: other.child.pid, url: core.url });
    assert.equal(core.stopAsked(), 1, '요청으로는 끄라고 했다');
    await sleep(300);
    assert.equal(other.exited(), false, '확인하지 못한 번호로 신호를 보내지 않았다');
    assert.ok(readRun(data), 'run.json 은 남긴다');
    assert.match(stopLines(r).join('\n'), /No signal was sent/);
  } finally {
    other.child.kill();
    await core.close();
  }
});

test('답한 코어가 알린 번호가 run.json 과 같고 끄는 요청을 받지 않으면 그 번호로 신호를 보낸다', async () => {
  const target = bystander();
  // 그 프로세스가 코어인 것처럼 가짜 코어가 그 번호를 알린다
  const core = await fakeCore(target.child.pid);
  try {
    const data = dataWith(core, target.child.pid!);
    const st = await status(data);
    assert.equal(st.running, true);
    assert.equal(st.answered, target.child.pid);

    const r = await stop(data, 500);
    assert.deepEqual(r, { outcome: 'stopped' });
    assert.equal(core.stopAsked(), 1);
    for (let i = 0; i < 50 && !target.exited(); i += 1) await sleep(100);
    assert.equal(target.exited(), true, '확인한 번호에는 신호를 보낸다');
    assert.equal(readRun(data), null);
  } finally {
    target.child.kill();
    await core.close();
  }
});

test('aic status --json 과 aic stop: 낡은 run.json 이면 어느 프로세스가 답했는지 적고 끄지 않는다', { timeout: 60_000 }, async () => {
  const core = await fakeCore(process.pid);
  const other = bystander();
  const l = layout(here);
  // 가짜 코어가 이 프로세스에서 답해야 하므로 spawnSync 가 아니라 기다리는 동안 이벤트를 도는 execFile 로 부른다
  const aic = async (...args: string[]) => {
    try {
      const r = await promisify(execFile)(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir() });
      return { code: 0, stdout: r.stdout };
    } catch (e) {
      const err = e as { code?: number; stdout?: string };
      return { code: err.code ?? -1, stdout: err.stdout ?? '' };
    }
  };
  try {
    const data = dataWith(core, other.child.pid!);
    const st = await aic('status', '--json', '--data', data);
    assert.equal(st.code, 0);
    const json = JSON.parse(st.stdout) as { running: boolean; pid?: number; stale?: unknown };
    assert.equal(json.running, false);
    assert.equal(json.pid, undefined, 'run.json 의 번호를 켜진 코어의 번호로 적지 않는다');
    assert.deepEqual(json.stale, { runPid: other.child.pid, answeredPid: process.pid, url: core.url });
    const text = await aic('status', '--data', data);
    assert.match(text.stdout, new RegExp(`run\\.json is stale\\. .*is process ${process.pid}, not process ${other.child.pid} from run\\.json`));
    assert.doesNotMatch(text.stdout, /Running \(process/);

    const stopped = await aic('stop', '--data', data);
    assert.equal(stopped.code, 0);
    assert.match(stopped.stdout, /so it was not stopped/);
    assert.doesNotMatch(stopped.stdout, /Stopped the core/);
    await sleep(300);
    assert.equal(other.exited(), false);
    assert.equal(core.stopAsked(), 0);
  } finally {
    other.child.kill();
    await core.close();
  }
});

// 코어가 답하는데 이 데이터 폴더의 키를 거절하면(401, 403) 꺼진 것으로 보지 않고 새 코어를 켜지 않는다(2026-12-08). 다른 PC 에서 Store 판 Claude 의
// bridge 가 실제 폴더의 run.json 이 가리키는 코어(Codex 가 켠 것)에 사본의 keys.json 키로 붙다가 401 을 받았고, 그것을 꺼진 것으로 보아 새 코어를
// 켰는데 그 코어가 손상된 사본을 열다가 끝났다. 가짜 코어는 KEYS 만 받으므로 OTHER 키를 가진 데이터 폴더는 거절당한다.
const OTHER = { human: 'c'.repeat(64), ai: 'd'.repeat(64) };

/** 가짜 코어가 거절하는 키를 가진 데이터 폴더. withRun 이면 그 코어의 주소로 run.json 을 쓴다. */
function refusedData(core: { port: number; url: string }, withRun = true): string {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify(OTHER));
  if (withRun) writeRun({ pid: 999_999, port: core.port, url: core.url, data, version: '0.0.0', startedAt: '2026-12-08T00:00:00.000Z', plugins: [] });
  return data;
}

/** 새 코어를 켜지 않았다. startBackground 는 켜기 전에 core.log 를 열고, 켠 코어는 run.json 을 쓴다. */
function assertNotStarted(data: string, run: string | null) {
  assert.equal(fs.existsSync(path.join(data, 'core.log')), false, '새 코어를 켜지 않았다(core.log 가 없다)');
  const now = fs.existsSync(path.join(data, 'run.json')) ? fs.readFileSync(path.join(data, 'run.json'), 'utf8') : null;
  assert.equal(now, run, 'run.json 은 그대로다');
}

test('키를 거절하는 코어: status 는 refused 이고, ensureRunning, coreUrl, startBackground 는 새 코어를 켜지 않고 그 까닭을 던지며, stop 은 끄지 않고 run.json 을 남긴다', async () => {
  const core = await fakeCore(process.pid);
  const l = layout(here);
  try {
    const data = refusedData(core);
    const run = fs.readFileSync(path.join(data, 'run.json'), 'utf8');
    const st = await status(data);
    assert.deepEqual([st.running, st.refused, st.answered, staleRun(st)], [false, true, null, false]);

    const refused = (e: unknown) => {
      assert.ok(e instanceof KeyRefusedError, String(e));
      assert.equal(e.url, core.url);
      assert.match(e.message, new RegExp(`^The core at ${core.url.replace(/\./g, '\\.')} answers, but it does not accept the connection ID of this data folder \\(.+\\), so a new core was not started\\.`));
      assert.ok(e.message.includes(data), '데이터 폴더의 경로를 적는다');
      assert.match(e.message, /a core started with a different data folder, or a Microsoft Store chat app may be using its own copy of this data folder/);
      assert.match(e.message, /Stop that core where it was started, or make it use the same data folder\./);
      assert.ok(!e.message.includes(OTHER.human) && !e.message.includes(OTHER.ai), '키는 적지 않는다');
      return true;
    };
    await assert.rejects(ensureRunning(l, data, 0), refused);
    await assert.rejects(coreUrl(l, data, 0), refused);
    await assert.rejects(startBackground(l, data, 0), refused);
    assertNotStarted(data, run);

    const r = await stop(data, 500);
    assert.deepEqual(r, { outcome: 'refused', runPid: 999_999, url: core.url, data });
    assert.equal(core.stopAsked(), 0, '거절당한 키로 끄라고 하지 않는다');
    assert.equal(fs.readFileSync(path.join(data, 'run.json'), 'utf8'), run, 'run.json 을 지우지 않는다');
    const lines = stopLines(r).join('\n');
    assert.match(lines, /does not accept the connection ID of this data folder .+, so it was not stopped and run\.json was left as it is\./);
    assert.match(lines, /process 999999 in run\.json/);
    assert.doesNotMatch(lines, /Stopped the core|The core is not running/);
  } finally {
    await core.close();
  }
});

test('run.json 이 없어도 그 포트의 코어가 이 데이터 폴더의 키를 거절하면 coreUrl 과 ensureRunning 은 새 코어를 켜지 않는다', async () => {
  const core = await fakeCore(process.pid);
  const l = layout(here);
  try {
    const data = refusedData(core, false);
    assert.equal((await status(data)).refused, false, 'run.json 이 없으면 status 는 묻지 않는다');
    const direct = (e: unknown) => e instanceof KeyRefusedError && e.url === `http://127.0.0.1:${core.port}`;
    await assert.rejects(coreUrl(l, data, core.port), direct);
    await assert.rejects(ensureRunning(l, data, core.port), direct);
    assertNotStarted(data, null);
  } finally {
    await core.close();
  }
});

test('aic status, stop, open, start, bridge: 키를 거절하는 코어가 답하면 켜진 것으로도 꺼진 것으로도 보이지 않고, 새 코어를 켜지 않고 까닭을 적는다', { timeout: 120_000 }, async () => {
  const core = await fakeCore(process.pid);
  const l = layout(here);
  // 가짜 코어가 이 프로세스에서 답해야 하므로 기다리는 동안 이벤트를 도는 execFile 로 부른다. 잘못해 bridge 가 붙으면 표준 입력을 기다리므로 시간을 둔다
  const env = { ...process.env, AIC_KEY: '', AIC_URL: '', AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '1' };
  const aic = async (...args: string[]) => {
    try {
      const r = await promisify(execFile)(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir(), env, timeout: 60_000 });
      return { code: 0, stdout: r.stdout, stderr: r.stderr };
    } catch (e) {
      const err = e as { code?: number; stdout?: string; stderr?: string };
      return { code: err.code ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    }
  };
  try {
    const data = refusedData(core);
    const run = fs.readFileSync(path.join(data, 'run.json'), 'utf8');
    const port = String(core.port);

    const json = await aic('status', '--json', '--data', data);
    assert.equal(json.code, 0, json.stderr);
    const st = JSON.parse(json.stdout) as { running: boolean; pid?: number; refused?: unknown };
    assert.equal(st.running, false);
    assert.equal(st.pid, undefined, '거절한 코어를 켜진 코어로 적지 않는다');
    assert.deepEqual(st.refused, { runPid: 999_999, url: core.url });
    const text = await aic('status', '--data', data);
    assert.match(text.stdout, new RegExp(`The core at ${core.url.replace(/\./g, '\\.')} \\(process 999999 in run\\.json\\) answers, but it does not accept the connection ID of this data folder\\.`));
    assert.match(text.stdout, /AIC does not start a new core while it answers, and aic stop will not stop it\./);
    assert.doesNotMatch(text.stdout, /Not running\. Start it with/);

    const stopped = await aic('stop', '--data', data);
    assert.equal(stopped.code, 1, '그 코어는 아직 켜져 있다');
    assert.match(stopped.stdout, /so it was not stopped and run\.json was left as it is/);
    assert.equal(core.stopAsked(), 0);

    for (const args of [['open', '--print'], ['start', '--background'], ['start'], ['bridge']]) {
      const r = await aic(...args, '--data', data, '--port', port);
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /answers, but it does not accept the connection ID of this data folder .+, so a new core was not started\./, args.join(' '));
      assert.doesNotMatch(r.stdout, /Screen: |Started in the background/, args.join(' '));
      assertNotStarted(data, run);
    }
  } finally {
    await core.close();
  }
});

test('bridge 가 다시 붙을 때 키를 거절하는 코어가 답하면 새 코어를 켜지 않고 그 까닭을 JSON-RPC 오류로 대화창에 돌려준다', { timeout: 180_000 }, async () => {
  const l = layout(here);
  const data = tmp();
  const env = { ...process.env, AIC_KEY: '', AIC_URL: '', AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '1' } as Record<string, string>;
  const aic = async (...args: string[]) => {
    try {
      return (await promisify(execFile)(process.execPath, [...l.nodeArgs, ...args], { encoding: 'utf8', cwd: os.tmpdir(), env, timeout: 60_000 })).stdout;
    } catch (e) {
      return String((e as { stdout?: string }).stdout ?? e);
    }
  };
  const started = () => (fs.existsSync(path.join(data, 'core.log')) ? fs.readFileSync(path.join(data, 'core.log'), 'utf8').match(/ Core started: /g)?.length ?? 0 : 0);
  // 대화창이 켜며 bridge 를 부른다. 코어가 꺼져 있으므로 bridge 가 뒤에서 켠다
  const client = new Client({ name: 'run-test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--port', '0', '--data', data], env, cwd: os.tmpdir(), stderr: 'pipe' }));
  let core: Awaited<ReturnType<typeof fakeCore>> | null = null;
  try {
    assert.ok((await client.listTools()).tools.length > 0);
    assert.equal(started(), 1, 'bridge 가 코어를 켰다');
    // 그 코어가 꺼지고, run.json 의 주소에서 다른 데이터 폴더의 코어(이 폴더의 키를 거절한다)가 답하게 된다
    assert.match(await aic('stop', '--data', data), /Stopped the core\./);
    core = await fakeCore(process.pid);
    writeRun({ pid: 999_999, port: core.port, url: core.url, data, version: '0.0.0', startedAt: '2026-12-08T00:00:00.000Z', plugins: [] });
    const run = fs.readFileSync(path.join(data, 'run.json'), 'utf8');
    for (let i = 0; i < 2; i += 1) {
      await assert.rejects(client.listTools(), (e: Error) => {
        assert.match(e.message, /Could not send to the AIC core\./);
        assert.match(e.message, /answers, but it does not accept the connection ID of this data folder .+, so a new core was not started\./);
        return true;
      });
    }
    assert.equal(started(), 1, '다시 붙기를 되풀이해도 새 코어를 켜지 않았다');
    assert.equal(fs.readFileSync(path.join(data, 'run.json'), 'utf8'), run, 'run.json 은 그대로다');
  } finally {
    await client.close();
    await core?.close();
    // 위에서 실패했으면 bridge 가 켠 코어가 남아 있을 수 있다
    if (readRun(data)?.pid !== 999_999) await aic('stop', '--data', data);
  }
});
