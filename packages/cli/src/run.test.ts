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
import { layout } from './paths.ts';
import { readRun, staleRun, status, stop, stopLines, writeRun } from './run.ts';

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
