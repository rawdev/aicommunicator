// 여러 프로세스가 함께 코어를 켜도 켜는 것은 하나인지(start-lock.ts, 2026-12-25). 임시 데이터 폴더와 빈 포트만 쓴다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startHere } from './app.ts';
import { layout } from './paths.ts';
import { coreUrl, readKeys, readRun, startBackground, stop, writeRun } from './run.ts';
import { START_LOCK_MAX_AGE_MS, startLockFile, startingPid, takeStartLock } from './start-lock.ts';

process.env.AIC_NO_BROWSER = '1';
process.env.AIC_NO_CODEX_SERVER = '1';
process.env.AIC_NO_CODEX_WATCH = '1';
process.env.AIC_NO_UPDATE_CHECK = '1';

const l = layout(path.dirname(fileURLToPath(import.meta.url)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-start-lock-'));
const count = (data: string, what: RegExp) => (fs.existsSync(path.join(data, 'core.log')) ? fs.readFileSync(path.join(data, 'core.log'), 'utf8').match(what)?.length ?? 0 : 0);

/** 늦게 뜬 프로세스가 코어를 끈 뒤에 새로 켜지 않게, 켠 코어 말고는 모두 끝나기를 기다린 뒤 끈다. */
async function stopAll(data: string): Promise<void> {
  const until = Date.now() + 20_000;
  while (Date.now() < until && count(data, / Core started: /g) - count(data, / Core stopped: /g) > 1) await new Promise((r) => setTimeout(r, 100));
  await stop(data);
}

/** 켜는 중인 다른 프로세스. 표시를 만들고 ms 뒤에 코어를 켜지 못한 채 끝난다. */
async function starter(data: string, ms: number): Promise<{ pid: number; ended: Promise<void> }> {
  const child = spawn(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], process.pid + " x"); setTimeout(() => {}, Number(process.argv[2]))', startLockFile(data), String(ms)], { stdio: 'ignore', windowsHide: true });
  const ended = new Promise<void>((r) => child.once('exit', () => r()));
  while (startingPid(data) !== child.pid && child.exitCode === null) await new Promise((r) => setTimeout(r, 20));
  return { pid: child.pid!, ended };
}

test('표시는 한 프로세스만 얻고, 지우면 다시 얻는다', () => {
  const data = path.join(tmp(), 'new');
  const lock = takeStartLock(data);
  assert.ok(lock, '없는 데이터 폴더는 만든다');
  assert.equal(startingPid(data), process.pid);
  assert.equal(takeStartLock(data), null);
  lock.release();
  lock.release();
  assert.equal(startingPid(data), null);
  const again = takeStartLock(data);
  assert.ok(again);
  // 다른 프로세스의 것이 된 표시는 지우지 않는다
  fs.writeFileSync(startLockFile(data), `${process.pid} other`);
  again.release();
  assert.ok(fs.existsSync(startLockFile(data)));
});

test('끝난 프로세스의 표시, 오래된 표시, 빈 채로 남은 표시는 버린다', async () => {
  const data = tmp();
  const file = startLockFile(data);
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise((r) => gone.once('exit', r));
  fs.writeFileSync(file, `${gone.pid} gone`);
  assert.equal(startingPid(data), null);
  takeStartLock(data)!.release();

  fs.writeFileSync(file, `${process.pid} hung`);
  const old = new Date(Date.now() - START_LOCK_MAX_AGE_MS - 1000);
  fs.utimesSync(file, old, old);
  takeStartLock(data)!.release();

  fs.writeFileSync(file, '');
  assert.equal(takeStartLock(data), null, '방금 만든 빈 파일은 곧 번호를 적을 프로세스의 것이다');
  fs.utimesSync(file, old, old);
  takeStartLock(data)!.release();
  // 컨테이너는 켤 때마다 같은 번호를 받을 수 있다. 이 프로세스가 만들지 않은 표시는 번호가 같아도 켜는 중이 아니다
  fs.writeFileSync(file, `${process.pid} before`);
  assert.equal(startingPid(data), null);
  takeStartLock(data)!.release();
  assert.deepEqual(fs.readdirSync(data), [], '치운 표시가 남지 않는다');
});

test('남은 표시를 여섯이 함께 치워도 하나만 얻는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const code = `const { takeStartLock } = await import(process.argv[1]); console.log('up'); process.stdin.on('data', () => { console.log(takeStartLock(process.argv[2]) ? 'got' : 'no'); }); process.stdin.on('end', () => process.exit(0));`;
  const rounds = 8;
  for (let i = 0; i < rounds; i += 1) {
    fs.writeFileSync(startLockFile(data), '999999999 gone');
    const kids = Array.from({ length: 6 }, () => spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code, pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'start-lock.ts')).href, data], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }));
    const line = (k: (typeof kids)[number]) => new Promise<string>((r) => k.stdout.once('data', (d: Buffer) => r(d.toString('utf8').trim())));
    await Promise.all(kids.map(line));
    const answers = kids.map(line);
    for (const k of kids) k.stdin.write('go');
    assert.equal((await Promise.all(answers)).filter((a) => a === 'got').length, 1);
    await Promise.all(kids.map((k) => new Promise((r) => (k.once('exit', r), k.stdin.end()))));
  }
});

test('표시를 만들 수 없으면 켜기를 막지 않는다', () => {
  const file = path.join(tmp(), 'file');
  fs.writeFileSync(file, '');
  assert.ok(takeStartLock(file));
});

test('여섯이 한꺼번에 켜도 코어는 하나만 올라오고 모두 그 주소를 받는다', { timeout: 180_000 }, async () => {
  const data = tmp();
  try {
    const urls = await Promise.all(Array.from({ length: 6 }, () => coreUrl(l, data, 0)));
    assert.equal(new Set(urls).size, 1, urls.join(', '));
    assert.equal(urls[0], readRun(data)?.url);
    assert.equal(count(data, / Plugins: /g), 1, '플러그인과 저장소를 올린 코어는 하나다');
    assert.equal(count(data, /could not start/g), 0);
    assert.equal(fs.existsSync(startLockFile(data)), false);
  } finally {
    await stopAll(data);
  }
});

test('다른 프로세스가 켜는 동안에는 켜지 않고 기다리며, 그 프로세스가 켜지 못하고 끝나면 켠다', { timeout: 180_000 }, async () => {
  const data = tmp();
  try {
    const other = await starter(data, 11_000);
    let ended = false;
    void other.ended.then(() => (ended = true));
    // 켜는 중이면 보통의 기다림(10초)이 지나도 기다리고, 그 뒤에 켠 코어는 처음부터 다시 기다린다
    const waiting = startBackground(l, data, 0, [], 10_000);
    await new Promise((r) => setTimeout(r, 9000));
    assert.equal(ended, false);
    assert.equal(count(data, / Core started: /g), 0, '기다리는 동안 켜지 않는다');
    await other.ended;
    assert.equal((await waiting).pid, readRun(data)?.pid);
    assert.equal(count(data, / Plugins: /g), 1);
  } finally {
    await stopAll(data);
  }
});

test('켜는 중인 프로세스가 끝나지 않으면 startingMs 뒤에 아직 켜는 중이라고 알리고 새로 켜지 않는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const other = await starter(data, 4000);
  await assert.rejects(startBackground(l, data, 0, [], 200, 1000), /The core is still starting/);
  assert.equal(count(data, / Core started: /g), 0);
  await other.ended;
});

test('터미널의 aic start 는 켜는 중인 코어를 기다린 뒤 이미 켜져 있다고 알린다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const lock = takeStartLock(data)!;
  const child = spawn(process.execPath, [...l.nodeArgs, 'start', '--port', '0', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  try {
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    const exited = new Promise<number | null>((r) => child.once('exit', r));
    while (!out.includes('Waiting for it.') && child.exitCode === null) await new Promise((r) => setTimeout(r, 20));
    assert.match(out, /Another process is already starting AIC for this data folder\. Waiting for it\./);
    // 이 프로세스가 켜는 프로세스다
    const started = await startHere({ layout: l, port: 0, data, log: () => undefined });
    try {
      lock.release();
      assert.equal(await exited, 0);
      assert.match(out, new RegExp(`Already running \\(process ${process.pid}\\)\\.`));
    } finally {
      await started.stop();
    }
  } finally {
    child.kill();
    lock.release();
  }
});

test('막 켜진 코어가 바빠서 답하지 않으면 새로 켜지 않고 기다린다', { timeout: 60_000 }, async () => {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: 'a'.repeat(64), ai: 'b'.repeat(64) }));
  // 연결은 받지만 답하지 않는다
  const busy = net.createServer(() => undefined);
  await new Promise<void>((r) => busy.listen(0, '127.0.0.1', r));
  const port = (busy.address() as net.AddressInfo).port;
  const run = (startedAt: Date) => writeRun({ pid: process.pid, port, url: `http://127.0.0.1:${port}`, data, version: '0', startedAt: startedAt.toISOString(), plugins: [] });
  run(new Date());
  await assert.rejects(startBackground(l, data, 0, [], 1000), /Could not start the core/);
  assert.equal(count(data, / Core started: /g), 0);
  busy.close();
});

test('늘 실패하는 켜기는 기다리던 여럿이 차례로 되풀이하지 않고 까닭을 알린다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const taken = net.createServer((s) => s.destroy());
  await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
  const port = (taken.address() as net.AddressInfo).port;
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => startBackground(l, data, port)));
  taken.close();
  for (const r of results) assert.match(String((r as PromiseRejectedResult).reason), /Another program is already using port|another process is already starting/);
  // 바쁜 컴퓨터에서는 늦게 뜬 프로세스가 앞의 실패를 못 보고 한 번 더 켜 본다. 그만두는 규칙이 없으면 여섯 번이다
  assert.ok(count(data, / Plugins: /g) <= 4, `${count(data, / Plugins: /g)}번 켜 보았다`);
});

test('다시 켜는 동안 붙는 bridge 는 새 코어를 기다리고, 새 코어는 켤 때의 옵션을 그대로 갖는다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const db = path.join(tmp(), 'other.sqlite');
  try {
    const first = await startBackground(l, data, 0, ['--db', `sqlite:${db}`]);
    const res = await fetch(`${first.url}/api/restart`, { method: 'POST', headers: { authorization: `Bearer ${readKeys(data)!.human}` } });
    assert.equal(res.status, 200);
    while (readRun(data)?.pid === first.pid) await new Promise((r) => setTimeout(r, 5));
    const urls = await Promise.all(Array.from({ length: 4 }, () => coreUrl(l, data, 0)));
    assert.equal(new Set(urls).size, 1);
    assert.notEqual(readRun(data)?.pid, first.pid);
    assert.equal(count(data, / Plugins: /g), 2, '앞의 코어와 새 코어뿐이다');
    assert.equal(fs.existsSync(path.join(data, 'aic.sqlite')), false, '새 코어도 --db 의 저장소를 쓴다');
  } finally {
    await stopAll(data);
  }
});

test('aic start --background --lan 이 다른 프로세스가 켜던 코어를 받으면 --lan 이 아니라고 알린다', { timeout: 120_000 }, async () => {
  const data = tmp();
  const lock = takeStartLock(data)!;
  const child = spawn(process.execPath, [...l.nodeArgs, 'start', '--background', '--lan', '--port', '0', '--data', data], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
  const exited = new Promise<number | null>((r) => child.once('exit', r));
  try {
    await new Promise((r) => setTimeout(r, 3000));
    const started = await startHere({ layout: l, port: 0, data, log: () => undefined });
    try {
      lock.release();
      assert.equal(await exited, 1);
      assert.match(out, /Already running \(process \d+\)\.\nIt is running without --lan/);
    } finally {
      await started.stop();
    }
  } finally {
    child.kill();
    lock.release();
  }
});
