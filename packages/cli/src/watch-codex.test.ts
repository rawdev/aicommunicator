// Codex 를 부르는 방법의 시험. Windows 에서 npm 이 만든 codex.cmd 만 있어도 셸 없이 Codex 를 부르고,
// 실행하지 못한 실패는 보내지 않은 실패(notSent)로 가린다. 실제 Codex 는 부르지 않고 임시 폴더의 가짜 codex.js 를 node 로 부른다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCodexConnection, inspectCodexConnection, CodexNotSentError, codexWakeMessage, queueCodexWake, QUEUED_OPEN_LINE, resolveCodex } from './watch-codex.ts';
import { WebSocketServer } from 'ws';
import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import { runCodexWatch } from './watch-codex.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { WatchWake } from './watch.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-codex-'));
const NODE = path.join(os.tmpdir(), 'not-node', 'node.exe');
const THREAD = '00000000-0000-4000-8000-0000000000c1';
const wsModule = createRequire(import.meta.url).resolve('ws');

/** npm 이 설치한 모양을 만든다: codex.cmd 와 node_modules/@openai/codex/bin/codex.js. 돌려주는 것은 codex.js 의 경로다. */
function npmShape(dir: string, script = ''): string {
  fs.writeFileSync(path.join(dir, 'codex.cmd'), '@ECHO off\r\n');
  const pkg = path.join(dir, 'node_modules', '@openai', 'codex');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"type":"commonjs"}');
  const js = path.join(pkg, 'bin', 'codex.js');
  fs.writeFileSync(js, script);
  return js;
}

/**
 * 받은 인수를 옆의 args.json 에 적고(queued.jsonl 에는 부를 때마다 한 줄씩 더한다), stderr 에 글을 쓰고, 정한 코드로 끝나는 가짜 codex.js.
 * 공유 서버의 연결 확인은 부를 때마다 checks.jsonl 에 한 줄을 더한다. after 는 queue 를 부른 뒤(args.json 이 있을 때)의 공유 서버다.
 * loaded 는 그때 대화가 열려 있는지이고, close 면 연결을 받자마자 닫는다.
 */
const recorder = (o: { stderr?: string; code?: number; probeFails?: boolean; loaded?: boolean; after?: { loaded?: boolean; close?: boolean } } = {}) => `
const fs = require('fs');
const path = require('path');
if (process.argv[2] === 'app-server') {
  if (${!!o.probeFails}) { process.stderr.write('failed to connect (os error 10061)'); process.exit(1); }
  const queued = fs.existsSync(path.join(__dirname, 'args.json'));
  const after = ${JSON.stringify(o.after ?? null)};
  const loaded = queued && after && after.loaded !== undefined ? after.loaded : ${o.loaded !== false};
  fs.appendFileSync(path.join(__dirname, 'checks.jsonl'), JSON.stringify({ queued, loaded }) + '\\n');
  const server = require('http').createServer();
  const wss = new (require(${JSON.stringify(wsModule)}).WebSocketServer)({server});
  wss.on('connection', ws => {
    if (queued && after && after.close) { ws.close(); return; }
    ws.on('message', line => {
      const m = JSON.parse(String(line)); if (m.id === undefined) return;
      const result = m.id === 0 ? {} : m.method === 'thread/read' ? {thread:{id:${JSON.stringify(THREAD)},status:{type:loaded ? 'idle' : 'notLoaded'}}} : {data:loaded ? [${JSON.stringify(THREAD)}] : []};
      ws.send(JSON.stringify({id:m.id,result}));
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const socket = require('net').connect(server.address().port, '127.0.0.1');
    process.stdin.pipe(socket); socket.pipe(process.stdout);
    process.stdin.on('end', () => { for(const ws of wss.clients) ws.terminate(); socket.destroy(); server.close(); });
  });
} else {
fs.writeFileSync(path.join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));
fs.appendFileSync(path.join(__dirname, 'queued.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
process.stderr.write(${JSON.stringify(o.stderr ?? '')});
process.exitCode = ${o.code ?? 0};
}
`;

test('resolveCodex: Windows 의 PATH(Path 이름도)에서 codex.exe 를 먼저 찾는다', () => {
  const empty = tmp();
  const withExe = tmp();
  fs.writeFileSync(path.join(withExe, 'codex.exe'), '');
  const r = resolveCodex({ Path: `${empty};"${withExe}"` }, 'win32', { node: NODE });
  assert.equal(r.command, path.join(withExe, 'codex.exe'));
  assert.deepEqual(r.args, []);
  assert.equal(r.hint, undefined);
  // npm 의 codex.cmd 가 앞 폴더에 있어도 codex.exe 가 있으면 그것을 부른다(이름만 주었을 때 Node 가 찾는 것과 같다)
  const npm = tmp();
  npmShape(npm);
  assert.equal(resolveCodex({ PATH: `${npm};${withExe}` }, 'win32', { node: NODE }).command, path.join(withExe, 'codex.exe'));
});

test('resolveCodex: codex.cmd 와 npm 의 codex.js 만 있으면 codex.js 를 node 로 부른다', () => {
  const empty = tmp();
  const npm = tmp();
  const js = npmShape(npm);
  const r = resolveCodex({ PATH: `${empty};${npm}` }, 'win32', { node: NODE });
  assert.equal(r.command, NODE);
  assert.deepEqual(r.args, [js]);
  assert.ok(r.from.includes(js), r.from);
  // 지정하지 않으면 지금 node 로 부른다
  assert.equal(resolveCodex({ PATH: npm }, 'win32').command, process.execPath);
});

test('resolveCodex: 아무것도 찾지 못하면 이름 codex 로 두고 AIC_CODEX_BIN 을 알릴 안내를 붙인다', () => {
  const empty = tmp();
  // codex.cmd 만 있고 codex.js 가 없는 폴더도 찾지 못한 것이다
  const cmdOnly = tmp();
  fs.writeFileSync(path.join(cmdOnly, 'codex.cmd'), '');
  // 이 PC 에 설치된 Codex 데스크톱 앱을 찾지 않도록 LOCALAPPDATA 와 home 을 빈 폴더로 둔다
  const local = tmp();
  for (const env of [{ PATH: `${empty};${cmdOnly}`, LOCALAPPDATA: local }, {}]) {
    const r = resolveCodex(env, 'win32', { node: NODE, home: tmp() });
    assert.equal(r.command, 'codex');
    assert.deepEqual(r.args, []);
    assert.match(r.hint ?? '', /Set the AIC_CODEX_BIN environment variable to the absolute path of codex\.exe/);
    assert.match(r.hint ?? '', /no codex\.exe from the Codex desktop app under .*OpenAI\\Codex\\bin\\<folder>\\codex\.exe/);
  }
  assert.ok(resolveCodex({ LocalAppData: local }, 'win32', { home: tmp() }).hint!.includes(path.join(local, 'OpenAI', 'Codex', 'bin')));
});

/** Codex 데스크톱 앱의 폴더 모양을 파일 없이 흉내 낸다. files 는 경로마다 고친 때(ms)다. */
function fakeDisk(files: Record<string, number>) {
  return {
    exists: (p: string) => p in files,
    list: (dir: string) => {
      const names = new Set<string>();
      for (const f of Object.keys(files)) if (path.dirname(path.dirname(f)) === dir) names.add(path.basename(path.dirname(f)));
      if (!names.size) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return [...names];
    },
    modified: (p: string) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]!; },
  };
}

test('resolveCodex: PATH 에 없으면 Codex 데스크톱 앱의 폴더에서 codex.exe 를 찾고, 해시 폴더가 여럿이면 가장 나중에 고친 것을 쓴다', () => {
  const local = path.join('C:\\', 'Users', 'someone', 'AppData', 'Local');
  const bin = path.join(local, 'OpenAI', 'Codex', 'bin');
  const older = path.join(bin, '01c8f4c53ff523b3', 'codex.exe');
  const newer = path.join(bin, '79f2a96ec42073e9', 'codex.exe');
  const empty = tmp();
  const r = resolveCodex({ PATH: empty, LOCALAPPDATA: local }, 'win32', { node: NODE, ...fakeDisk({ [older]: 1000 }) });
  assert.deepEqual([r.command, r.args, r.hint], [older, [], undefined]);
  assert.equal(r.from, `${older} from the Codex desktop app`);
  // 이름 순서와 상관없이 고친 때가 늦은 것
  assert.equal(resolveCodex({ PATH: empty, LOCALAPPDATA: local }, 'win32', fakeDisk({ [older]: 2000, [newer]: 3000 })).command, newer);
  assert.equal(resolveCodex({ PATH: empty, LOCALAPPDATA: local }, 'win32', fakeDisk({ [older]: 3000, [newer]: 2000 })).command, older);
  // codex.exe 가 없는 해시 폴더는 건너뛴다
  const disk = fakeDisk({ [newer]: 5 });
  const withEmptyFolder = { ...disk, list: () => ['aaaa', '79f2a96ec42073e9'] };
  assert.equal(resolveCodex({ PATH: empty, LOCALAPPDATA: local }, 'win32', withEmptyFolder).command, newer);
  // env 에 LOCALAPPDATA 가 없으면 <home>\AppData\Local 을 본다
  const home = path.join('C:\\', 'Users', 'someone');
  assert.equal(resolveCodex({ PATH: empty }, 'win32', { home, ...fakeDisk({ [newer]: 1 }) }).command, newer);
});

test('resolveCodex: 데스크톱 앱의 codex.exe 가 있어도 PATH 와 AIC_CODEX_BIN 이 먼저다', () => {
  const local = path.join('C:\\', 'Users', 'someone', 'AppData', 'Local');
  const desktop = path.join(local, 'OpenAI', 'Codex', 'bin', '79f2a96ec42073e9', 'codex.exe');
  const onPath = path.join('C:\\', 'tools', 'codex.exe');
  const disk = fakeDisk({ [desktop]: 9, [onPath]: 1 });
  assert.equal(resolveCodex({ PATH: path.dirname(onPath), LOCALAPPDATA: local }, 'win32', disk).command, onPath);
  const bin = path.join('D:\\', 'codex', 'codex.exe');
  const r = resolveCodex({ AIC_CODEX_BIN: bin, PATH: path.dirname(onPath), LOCALAPPDATA: local }, 'win32', disk);
  assert.equal(r.command, bin);
  assert.ok(r.from.includes('AIC_CODEX_BIN'), r.from);
});

test('resolveCodex: AIC_CODEX_BIN 이 있으면 그것을 부르고, .cmd 나 .bat 이면 그 옆의 codex.js 를 찾으며 없으면 보내지 않은 오류다', () => {
  const withExe = tmp();
  fs.writeFileSync(path.join(withExe, 'codex.exe'), '');
  const bin = path.join(tmp(), 'my-codex.exe');
  const r = resolveCodex({ AIC_CODEX_BIN: bin, PATH: withExe }, 'win32', { node: NODE });
  assert.deepEqual([r.command, r.args], [bin, []]);
  assert.ok(r.from.includes('AIC_CODEX_BIN'), r.from);

  const npm = tmp();
  const js = npmShape(npm);
  for (const name of ['codex.cmd', 'CODEX.BAT']) {
    const viaCmd = resolveCodex({ AIC_CODEX_BIN: path.join(npm, name), PATH: withExe }, 'win32', { node: NODE });
    assert.deepEqual([viaCmd.command, viaCmd.args], [NODE, [js]]);
  }

  const lonely = path.join(tmp(), 'codex.cmd');
  assert.throws(
    () => resolveCodex({ AIC_CODEX_BIN: lonely }, 'win32', { node: NODE }),
    (e: unknown) => e instanceof CodexNotSentError && e.notSent && e.message.includes(lonely) && e.message.includes('Set the AIC_CODEX_BIN environment variable'),
  );
});

test('resolveCodex: Windows 가 아니면 PATH 를 뒤지지 않고 codex 를 부른다. AIC_CODEX_BIN 은 그대로 쓴다', () => {
  const withExe = tmp();
  fs.writeFileSync(path.join(withExe, 'codex.exe'), '');
  npmShape(withExe);
  const r = resolveCodex({ PATH: withExe }, 'linux', { node: NODE });
  assert.deepEqual([r.command, r.args, r.hint], ['codex', [], undefined]);
  assert.deepEqual(resolveCodex({ AIC_CODEX_BIN: '/opt/codex.cmd' }, 'linux', { node: NODE }).command, '/opt/codex.cmd');
});

const wake: WatchWake = { kind: 'selection', key: 'k1', id: 'sel " & echo %PATH% $(echo x)', document: 'd1' };

test('queueCodexWake: npm 모양의 가짜 codex.js 를 셸 없이 node 로 불러 queue 인수를 그대로 넘긴다', { timeout: 60_000 }, async () => {
  const npm = tmp();
  const js = npmShape(npm, recorder());
  const codex = resolveCodex({ Path: npm }, 'win32');
  assert.deepEqual([codex.command, codex.args], [process.execPath, [js]]);
  const signal = new AbortController().signal;
  assert.equal(await queueCodexWake({ codex, thread: THREAD, remote: 'unix://', tokenEnv: 'AIC_TEST_TOKEN', signal }, wake), undefined);
  const args = JSON.parse(fs.readFileSync(path.join(path.dirname(js), 'args.json'), 'utf8'));
  // 메시지의 따옴표, &, %PATH%, $( ) 가 셸에 풀리지 않고 한 인수로 그대로 간다
  assert.deepEqual(args, ['queue', '--thread', THREAD, '--message', codexWakeMessage(wake), '--resume', '--remote', 'unix://', '--remote-auth-token-env', 'AIC_TEST_TOKEN']);

  // 대기열에 넣었지만 재개하지 못했다고 하고 대화가 열려 있지 않으면 경고를 돌려준다
  fs.writeFileSync(js, recorder({ stderr: 'warning: could not resume thread', loaded: false }));
  assert.match(String(await queueCodexWake({ codex, thread: THREAD, remote: 'unix://', signal }, wake)), /could not confirm that the conversation resumed/);
});

test('queueCodexWake: 재개하지 못했다고 해도 넣은 뒤 다시 읽은 대화가 열려 있으면 경고 없이 한 줄만 적는다. 닫혀 있거나 다시 읽지 못하면 지금의 경고다', { timeout: 60_000 }, async () => {
  // rawdev 2026-12-09: 대화가 앱에 열려 있어 Codex 가 대기열의 알림을 처리했는데 눈 아이콘이 멈춤으로 보였다
  const WARNING = 'Queued in Codex, but could not confirm that the conversation resumed. If you do not see the notification, open the same conversation yourself.';
  const lines = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const cases: { name: string; fake: Parameters<typeof recorder>[0]; warning: string | undefined; logs: string[]; checks: { queued: boolean; loaded: boolean }[] }[] = [
    { name: '열려 있다', fake: { stderr: 'warning: could not resume thread' }, warning: undefined, logs: [QUEUED_OPEN_LINE],
      checks: [{ queued: false, loaded: true }, { queued: true, loaded: true }] },
    // 넣기 전에는 닫혀 있었어도 넣은 뒤에 열려 있으면 그것을 따른다
    { name: '넣은 뒤에 열렸다', fake: { stderr: 'could not resume thread', loaded: false, after: { loaded: true } }, warning: undefined, logs: [QUEUED_OPEN_LINE],
      checks: [{ queued: false, loaded: false }, { queued: true, loaded: true }] },
    // 넣기 전에 열려 있었어도 넣은 뒤에 닫혀 있으면 지금의 경고다
    { name: '넣은 뒤에 닫혔다', fake: { stderr: 'could not resume thread', after: { loaded: false } }, warning: WARNING, logs: [],
      checks: [{ queued: false, loaded: true }, { queued: true, loaded: false }] },
    { name: '열려 있지 않다', fake: { stderr: 'warning: could not resume thread', loaded: false }, warning: WARNING, logs: [],
      checks: [{ queued: false, loaded: false }, { queued: true, loaded: false }] },
    // 다시 읽는 연결을 공유 서버가 닫는다. 던지지 않고 지금의 경고다
    { name: '다시 읽지 못했다', fake: { stderr: 'warning: could not resume thread', after: { close: true } }, warning: WARNING, logs: [],
      checks: [{ queued: false, loaded: true }, { queued: true, loaded: true }] },
    // 재개 경고가 없으면 다시 읽지 않는다
    { name: '경고 없음', fake: {}, warning: undefined, logs: [], checks: [{ queued: false, loaded: true }] },
  ];
  for (const c of cases) {
    const dir = tmp();
    const js = npmShape(dir, recorder(c.fake));
    const logs: string[] = [];
    const o = { codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, signal: new AbortController().signal };
    const warning = await queueCodexWake(o, wake, (line) => { logs.push(line); });
    assert.equal(warning, c.warning, c.name);
    assert.deepEqual(logs, c.logs, c.name);
    assert.deepEqual(lines(path.join(path.dirname(js), 'queued.jsonl')), [['queue', '--thread', THREAD, '--message', codexWakeMessage(wake), '--resume']], `${c.name}: 한 번만 넣는다`);
    assert.deepEqual(lines(path.join(path.dirname(js), 'checks.jsonl')), c.checks, c.name);
  }
  // log 를 주지 않아도 경고를 돌려주지 않는다
  const dir = tmp();
  npmShape(dir, recorder({ stderr: 'could not resume thread' }));
  assert.equal(await queueCodexWake({ codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, signal: new AbortController().signal }, wake), undefined);
});

test('queueCodexWake: Codex 가 오류로 끝나면 보냈는지 모르는 실패이고, 실행하지 못하면 보내지 않은 실패다. 어느 쪽도 메시지 본문을 오류 글에 넣지 않는다', { timeout: 60_000 }, async () => {
  const npm = tmp();
  const js = npmShape(npm, recorder({ stderr: 'thread not found', code: 3 }));
  const signal = new AbortController().signal;
  const codex = resolveCodex({ Path: npm }, 'win32');
  const failed = await queueCodexWake({ codex, thread: THREAD, remote: 'unix://', signal }, wake).then(() => null, (e: Error) => e);
  assert.ok(failed && !(failed instanceof CodexNotSentError), String(failed));
  assert.equal((failed as { notSent?: boolean }).notSent, undefined);
  assert.match(failed.message, /Could not confirm sending to Codex \(3\)\. thread not found/);
  assert.ok(fs.existsSync(path.join(path.dirname(js), 'args.json')), '가짜 codex.js 가 불렸다');

  // 실행 파일이 없다(ENOENT). 찾지 못한 경우의 안내가 오류 글에 들어간다
  const missing = { ...resolveCodex({ Path: tmp(), LOCALAPPDATA: tmp() }, 'win32'), command: path.join(tmp(), 'gone', 'codex.exe') };
  const notFound = await queueCodexWake({ codex: missing, thread: THREAD, remote: 'unix://', signal }, wake).then(() => null, (e: Error) => e);
  assert.ok(notFound instanceof CodexNotSentError, String(notFound));
  assert.equal(notFound.notSent, true);
  assert.match(notFound.message, /Could not run the Codex connection check \(ENOENT\).*codex on PATH/);
  assert.match(notFound.message, /Set the AIC_CODEX_BIN environment variable to the absolute path of codex\.exe/);

  for (const e of [failed, notFound]) {
    assert.ok(!e.message.includes(codexWakeMessage(wake)) && !e.message.includes(wake.id), e.message);
  }
});

test('queueCodexWake: Windows 에서 .cmd 를 셸 없이 부르면(EINVAL) 보내지 않은 실패다', { skip: process.platform !== 'win32', timeout: 30_000 }, async () => {
  const dir = tmp();
  const cmd = path.join(dir, 'codex.cmd');
  fs.writeFileSync(cmd, '@ECHO off\r\n');
  const e = await queueCodexWake({ codex: { command: cmd, args: [], from: `AIC_CODEX_BIN 의 ${cmd}` }, thread: THREAD, remote: 'unix://', signal: new AbortController().signal }, wake)
    .then(() => null, (error: Error) => error);
  assert.ok(e instanceof CodexNotSentError, String(e));
  assert.match(e.message, /\(EINVAL\)/);
});

test('로컬 기본값은 --remote를 붙이지 않으며, 데스크톱이 소유한 미로딩 대화도 큐에 넣는다', async () => {
  const dir = tmp();
  const js = npmShape(dir, recorder());
  const o = { codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, signal: new AbortController().signal };
  await queueCodexWake(o, wake);
  const argsFile = path.join(path.dirname(js), 'args.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, 'utf8')), ['queue', '--thread', THREAD, '--message', codexWakeMessage(wake), '--resume']);
  fs.unlinkSync(argsFile);
  fs.writeFileSync(js, recorder({ loaded: false }));
  await queueCodexWake(o, wake);
  assert.equal(JSON.parse(fs.readFileSync(argsFile, 'utf8'))[0], 'queue', '다른 프로세스가 소유한 데스크톱 대화의 수신을 막지 않는다');
  fs.unlinkSync(argsFile);
  await assert.rejects(queueCodexWake({ ...o, thread: '00000000-0000-4000-8000-0000000000ff' }, wake), (e: unknown) => e instanceof CodexNotSentError);
  assert.equal(fs.existsSync(argsFile), false, '서버가 대상 대화를 찾지 못하면 미전송이다');
});

test('연결 없음은 queue 전 미전송이고, 복구 뒤 같은 알림을 한 번 큐에 넣는다. 호출 뒤 결과 불명은 별도로 남긴다', async () => {
  const dir = tmp();
  const js = npmShape(dir, recorder({ probeFails: true }));
  const o = { codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, signal: new AbortController().signal };
  const argsFile = path.join(path.dirname(js), 'args.json');
  await assert.rejects(queueCodexWake(o, wake), (e: unknown) => e instanceof CodexNotSentError && /10061/.test(e.message));
  assert.equal(fs.existsSync(argsFile), false);
  fs.writeFileSync(js, recorder());
  await queueCodexWake(o, wake);
  assert.equal(JSON.parse(fs.readFileSync(argsFile, 'utf8'))[0], 'queue');
  fs.writeFileSync(js, recorder({ stderr: 'connection lost after request', code: 3 }));
  await assert.rejects(queueCodexWake(o, wake), (e: unknown) => e instanceof Error && !(e instanceof CodexNotSentError));
});

test('명시한 WebSocket 서버는 인증과 대상 대화를 읽기만으로 확인하고 --remote를 그대로 보낸다', async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => server.once('listening', r));
  const methods: string[] = [];
  let authorization: string | undefined;
  server.on('connection', (ws, req) => {
    authorization = req.headers.authorization;
    ws.on('message', (data) => {
      const m = JSON.parse(String(data));
      methods.push(m.method);
      if (m.id === 0) ws.send(JSON.stringify({ id: 0, result: {} }));
      if (m.id === 1) ws.send(JSON.stringify({ id: 1, result: { thread: { id: THREAD } } }));
    });
  });
  const saved = process.env.AIC_TEST_TOKEN;
  process.env.AIC_TEST_TOKEN = 'test-token';
  try {
    const dir = tmp();
    const js = npmShape(dir, recorder());
    const addr = server.address() as { port: number };
    const remote = `ws://127.0.0.1:${addr.port}`;
    await queueCodexWake({ codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, remote, tokenEnv: 'AIC_TEST_TOKEN', signal: new AbortController().signal }, wake);
    assert.equal(authorization, 'Bearer test-token');
    assert.deepEqual(methods, ['initialize', 'initialized', 'thread/read']);
    const args = JSON.parse(fs.readFileSync(path.join(path.dirname(js), 'args.json'), 'utf8'));
    assert.deepEqual(args.slice(-4), ['--remote', remote, '--remote-auth-token-env', 'AIC_TEST_TOKEN']);
    assert.ok(!args.includes('test-token'));
  } finally {
    if (saved === undefined) delete process.env.AIC_TEST_TOKEN; else process.env.AIC_TEST_TOKEN = saved;
    for (const ws of server.clients) ws.terminate();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('명시한 remote의 연결 거부와 queue 이후 불확실한 실패를 구분한다', async () => {
  const dir = tmp();
  const js = npmShape(dir, recorder({ stderr: 'Error: failed to connect to remote app server\nconnection refused (os error 10061)', code: 1 }));
  const o = { codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, remote: 'unix://custom-socket', signal: new AbortController().signal };
  await assert.rejects(queueCodexWake(o, wake), (e: unknown) => e instanceof CodexNotSentError);
  // 같은 오류여도 기본 queue는 이미 로컬 DB에 썼을 수 있다. 자동으로 다시 보내지 않는다.
  await assert.rejects(queueCodexWake({ ...o, remote: undefined }, wake), (e: unknown) => e instanceof Error && !(e instanceof CodexNotSentError));
  fs.writeFileSync(js, recorder({ stderr: 'remote request response lost', code: 1 }));
  await assert.rejects(queueCodexWake(o, wake), (e: unknown) => e instanceof Error && !(e instanceof CodexNotSentError));
});

test('사전 연결 확인도 인증 값을 공용 평문 WebSocket으로 보내지 않는다', async () => {
  const before = process.env.AIC_TEST_TOKEN;
  process.env.AIC_TEST_TOKEN = 'never-send-this-token';
  try {
    await assert.rejects(checkCodexConnection({ codex: resolveCodex(), thread: THREAD, remote: 'ws://example.invalid:1234', tokenEnv: 'AIC_TEST_TOKEN', signal: new AbortController().signal }), (e: unknown) => e instanceof CodexNotSentError && /Use a wss/.test(e.message) && !e.message.includes('never-send-this-token'));
  } finally {
    if (before === undefined) delete process.env.AIC_TEST_TOKEN; else process.env.AIC_TEST_TOKEN = before;
  }
});

test('연결 전 실패는 --retry-pending을 줘도 기존 pending과 작업 바인딩을 건드리지 않는다', async () => {
  const data = tmp();
  const db = new Database(path.join(data, 'codex-watch.sqlite'));
  db.exec('CREATE TABLE binding (thread TEXT PRIMARY KEY, pid INTEGER, state TEXT NOT NULL)');
  const state = JSON.stringify({ requested: 'old-work', document: 'old-work', pending: wake });
  db.prepare('INSERT INTO binding VALUES (?, NULL, ?)').run(THREAD, state);
  try {
    await assert.rejects(runCodexWatch({ data, thread: THREAD, url: 'http://unused.invalid', key: 'unused', document: 'new-work', retryPending: true,
      log: () => undefined, prepare: async () => { throw new CodexNotSentError('offline'); }, send: async () => { assert.fail('전송하면 안 된다'); } }), /offline/);
    assert.deepEqual(db.prepare('SELECT pid, state FROM binding WHERE thread = ?').get(THREAD), { pid: null, state });
  } finally { db.close(); }
});

test('공유 서버 진단은 대화가 안 올라온 상태도 구분해 읽고 queue하지 않는다', async () => {
  const dir = tmp();
  const js = npmShape(dir, recorder({ loaded: false }));
  const o = { codex: resolveCodex({ Path: dir }, 'win32'), signal: new AbortController().signal };
  assert.deepEqual(await inspectCodexConnection(o), { connected: true, serverAgent: null, thread: null, loaded: null });
  assert.deepEqual(await inspectCodexConnection({ ...o, thread: THREAD }), { connected: true, serverAgent: null, thread: THREAD, loaded: false });
  assert.equal(fs.existsSync(path.join(path.dirname(js), 'args.json')), false);
});

test('aic watch --check-codex는 AIC 키 없이 진단만 하고 감시·바인딩·전송을 만들지 않는다', async () => {
  const dir = tmp();
  const js = npmShape(dir);
  const prefix = process.platform === 'win32' ? '' : '#!/usr/bin/env node\n';
  fs.writeFileSync(js, prefix + recorder({ loaded: false }));
  fs.chmodSync(js, 0o700);
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : js;
  const noData = path.join(dir, 'unused-aic-data');
  const cli = fileURLToPath(new URL('./aic.ts', import.meta.url));
  const exec = promisify(execFile);
  const options = { env: { ...process.env, AIC_CODEX_BIN: bin, AIC_KEY: '', AIC_HOME: noData }, windowsHide: true };
  const a = await exec(process.execPath, ['--import', 'tsx', cli, 'watch', '--check-codex'], options);
  assert.match(a.stdout, /Codex shared server: reachable/);
  assert.match(a.stdout, /No watcher was started and no notification was queued/);
  const b = await exec(process.execPath, ['--import', 'tsx', cli, 'watch', '--check-codex', '--thread', THREAD], options);
  assert.match(b.stdout, /stored, but not loaded on this server/);
  assert.equal(fs.existsSync(noData), false);
  assert.equal(fs.existsSync(path.join(path.dirname(js), 'args.json')), false);
  fs.writeFileSync(js, prefix + recorder({ probeFails: true }));
  await assert.rejects(exec(process.execPath, ['--import', 'tsx', cli, 'watch', '--check-codex'], options), (e: unknown) => /no notification was sent/.test((e as { stderr: string }).stderr));
  assert.equal(fs.existsSync(noData), false);
});

test('설치된 CLI의 명시한 서버 전송: 큐 수신 뒤 재개 실패 경고도 유실 없이 돌려준다', { skip: !process.env.AIC_TEST_CODEX_BIN }, async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => server.once('listening', r));
  let reads = 0;
  const queued: unknown[] = [];
  server.on('connection', (ws) => ws.on('message', (data) => {
    const m = JSON.parse(String(data));
    if (m.id === undefined) return;
    const result = m.method === 'initialize' ? { userAgent: 'aic-test', platformFamily: 'windows', platformOs: 'windows' }
      : m.method === 'thread/read' && reads++ === 0 ? { thread: { id: THREAD } }
      : m.method === 'thread/queue/add' ? (queued.push(m.params), { queuedSubmission: { id: 'aic-test', input: m.params.input ?? [], clientUserMessageId: 'aic-test', responsesapiClientMetadata: null } }) : null;
    ws.send(JSON.stringify(result ? { id: m.id, result } : { id: m.id, error: { code: -32601, message: 'isolated server: resume unavailable' } }));
  }));
  try {
    const warning = await queueCodexWake({ codex: { command: process.env.AIC_TEST_CODEX_BIN!, args: [], from: 'explicit live test executable' }, thread: THREAD, remote: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, signal: new AbortController().signal }, wake);
    assert.equal(queued.length, 1);
    assert.match(String(warning), /could not confirm that the conversation resumed/);
  } finally {
    for (const ws of server.clients) ws.terminate();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
