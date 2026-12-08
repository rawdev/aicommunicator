import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { manageCodexServer } from './codex-server.ts';
import { codexServerDownText } from '../../core/src/host/start-guide.ts';

const exec = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wsModule = createRequire(import.meta.url).resolve('ws');
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-server-'));
  const bin = path.join(dir, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(dir, 'codex.cmd'), '@ECHO off\r\n');
  fs.writeFileSync(path.join(bin, '..', 'package.json'), '{"type":"commonjs"}');
  const state = path.join(dir, 'server.json');
  const launches = path.join(dir, 'launches');
  const js = path.join(bin, 'codex.js');
  fs.writeFileSync(js, `
const fs=require('fs');
if(process.argv[3]==='proxy') {
  let s;try{s=JSON.parse(fs.readFileSync(${JSON.stringify(state)},'utf8'));process.kill(s.pid,0);}catch{process.stderr.write('connection refused (os error 10061)');process.exit(1);}
  const socket=require('net').connect(s.port,'127.0.0.1');
  socket.on('error',()=>process.exit(1));
  process.stdin.pipe(socket);socket.pipe(process.stdout);
  process.stdin.on('end',()=>{socket.destroy();});
} else if(process.argv[3]==='--listen' && process.argv[4]==='unix://') {
  const server=require('http').createServer();
  const wss=new (require(${JSON.stringify(wsModule)}).WebSocketServer)({server});
  wss.on('connection',ws=>ws.on('message',raw=>{
    const m=JSON.parse(String(raw));if(m.id===undefined)return;
    ws.send(JSON.stringify({id:m.id,result:m.id===0?{}:{data:[]}}));
  }));
  server.listen(0,'127.0.0.1',()=>{
    fs.writeFileSync(${JSON.stringify(state)},JSON.stringify({pid:process.pid,port:server.address().port}));
    fs.appendFileSync(${JSON.stringify(launches)},'start\\n');
  });
} else process.exit(2);
`);
  const codex = { command: process.execPath, args: [js], from: 'isolated fake Codex' };
  const count = () => fs.existsSync(launches) ? fs.readFileSync(launches, 'utf8').trim().split('\n').length : 0;
  const pid = () => (JSON.parse(fs.readFileSync(state, 'utf8')) as { pid: number }).pid;
  return { dir, js, codex, count, pid };
}
function alive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }

test('공유 서버를 한 번 시작하고 기존 서버를 재사용하며 자신이 시작한 것만 끈다', async () => {
  const f = fixture();
  const owner = manageCodexServer({ codex: f.codex });
  const other = manageCodexServer({ codex: f.codex });
  try {
    const results = await Promise.all([owner.ensure(), owner.ensure()]);
    assert.ok(results.every((s) => s.status === 'ready'));
    assert.equal(f.count(), 1);
    assert.equal((await other.ensure()).status, 'ready');
    await other.close();
    assert.equal(alive(f.pid()), true, '기존 서버를 다른 AIC가 끄지 않는다');
    assert.equal((await owner.ensure()).status, 'ready');
    assert.equal(f.count(), 1);
  } finally { await other.close(); await owner.close(); }
  assert.equal(alive(f.pid()), false);
});

test('공유 서버가 종료되면 다시 시작할 수 있고 실행 실패는 AIC를 종료시키지 않는다', async () => {
  const f = fixture();
  const server = manageCodexServer({ codex: f.codex });
  try {
    assert.equal((await server.ensure()).status, 'ready');
    const first = f.pid();
    process.kill(first);
    for (let i = 0; i < 40 && alive(first); i++) await sleep(50);
    assert.equal((await server.ensure()).status, 'ready');
    assert.equal(f.count(), 2);
  } finally { await server.close(); }
  const missing = manageCodexServer({ codex: { command: path.join(f.dir, 'missing.exe'), args: [], from: 'missing' } });
  assert.equal((await missing.ensure()).status, 'failed');
  await missing.close();
  const absent = manageCodexServer({ codex: { command: 'codex', args: [], from: 'PATH', hint: 'not installed' } });
  assert.equal((await absent.ensure()).status, 'unavailable');
  await absent.close();
});

test('Codex 를 찾지 못한 글은 까닭과 고치는 방법을 담고, ensure 는 부를 때마다 Codex 를 다시 찾는다', { skip: process.platform !== 'win32' && 'Windows 에서만 찾지 못한 안내를 붙인다' }, async () => {
  const f = fixture();
  const names = ['AIC_CODEX_BIN', 'PATH', 'LOCALAPPDATA'] as const;
  const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  delete process.env.AIC_CODEX_BIN;
  // 이 PC 의 PATH 와 Codex 데스크톱 앱을 찾지 않도록 빈 폴더만 둔다
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-empty-'));
  process.env.LOCALAPPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-local-'));
  const server = manageCodexServer();
  try {
    const absent = await server.ensure();
    assert.equal(absent.status, 'unavailable');
    assert.match(absent.note, /^Codex was not found\. Found neither codex\.exe nor npm's codex\.cmd and codex\.js on PATH, and no codex\.exe from the Codex desktop app under .*\\OpenAI\\Codex\\bin\\<folder>\\codex\.exe\. Set the AIC_CODEX_BIN environment variable to the absolute path of codex\.exe\. Then restart AIC \(aic stop, then aic open in PowerShell from the Start menu\)\. AIC and Claude watch remain available\.$/);
    // AI 가 받는 글은 다시 켜는 방법을 되풀이하지 않는다
    const down = codexServerDownText(absent.note, 'win32');
    assert.equal(down.match(/restart AIC/gi)?.length, 1, down);
    assert.match(down, /AIC and Claude watch remain available\. After that, call start_work again with codex_thread\./);
    // AIC 를 다시 켜지 않아도 다음 ensure 가 새로 찾은 Codex 로 공유 서버를 켠다
    process.env.AIC_CODEX_BIN = path.join(f.dir, 'codex.cmd');
    assert.equal((await server.ensure()).status, 'ready');
  } finally {
    await server.close();
    for (const n of names) { if (before[n] === undefined) delete process.env[n]; else process.env[n] = before[n]; }
  }
});

test('실제 aic start가 서버를 켜고, 재호출로 복구하며, aic stop으로 소유 서버도 끈다', { timeout: 40_000 }, async () => {
  const f = fixture();
  const data = path.join(f.dir, 'aic');
  const cli = path.resolve('packages/cli/src/aic.ts');
  // Windows의 npm .cmd 경로와 Unix의 실행 파일 모두 같은 격리된 가짜 CLI를 부른다.
  let executable = path.join(f.dir, 'codex.cmd');
  if (process.platform !== 'win32') {
    executable = path.join(f.dir, 'codex');
    fs.writeFileSync(executable, '#!/usr/bin/env node\n' + fs.readFileSync(f.js, 'utf8'));
    fs.chmodSync(executable, 0o700);
  }
  const env = { ...process.env, AIC_CODEX_BIN: executable, AIC_NO_BROWSER: '1', AIC_NO_CODEX_SERVER: '' };
  const args = ['--import', 'tsx', cli];
  const child = spawn(process.execPath, [...args, 'start', '--port', '0', '--data', data], { env, stdio: 'ignore', windowsHide: true });
  let serverPid: number | undefined;
  try {
    for (let i = 0; i < 120 && (!fs.existsSync(path.join(data, 'run.json')) || f.count() === 0); i++) await sleep(100);
    const run = JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')) as { url: string };
    const keys = JSON.parse(fs.readFileSync(path.join(data, 'keys.json'), 'utf8')) as { ai: string; human: string };
    assert.equal(f.count(), 1);
    serverPid = f.pid();
    const forbidden = await fetch(run.url + '/api/codex-server', { method: 'POST', headers: { authorization: 'Bearer ' + keys.ai } });
    assert.equal(forbidden.status, 403);
    process.kill(serverPid);
    for (let i = 0; i < 40 && alive(serverPid); i++) await sleep(50);
    const again = await exec(process.execPath, [...args, 'start', '--data', data], { env, windowsHide: true });
    assert.match(again.stdout, /Already running/);
    assert.match(again.stdout, /Codex shared server: ready/);
    assert.equal(f.count(), 2);
    serverPid = f.pid();
    process.kill(serverPid);
    for (let i = 0; i < 40 && alive(serverPid); i++) await sleep(50);
    fs.renameSync(f.js, f.js + '.off');
    try {
      const failed = await exec(process.execPath, [...args, 'start', '--data', data], { env, windowsHide: true });
      assert.match(failed.stdout, /Codex shared server: failed/);
      assert.equal((await fetch(run.url + '/api/start-guide', { headers: { authorization: 'Bearer ' + keys.human } })).ok, true, 'Codex 실패에도 AIC는 계속 응답한다');
    } finally { fs.renameSync(f.js + '.off', f.js); }
    const restored = await exec(process.execPath, [...args, 'start', '--data', data], { env, windowsHide: true });
    assert.match(restored.stdout, /Codex shared server: ready/);
    serverPid = f.pid();
    assert.equal(f.count(), 3);
  } finally {
    await exec(process.execPath, [...args, 'stop', '--data', data], { env, windowsHide: true });
    for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(50);
    if (child.exitCode === null) child.kill();
  }
  assert.equal(serverPid && alive(serverPid), false);
});
