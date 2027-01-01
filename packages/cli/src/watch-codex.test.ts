// Codex 를 부르는 방법의 시험. Windows 에서 npm 이 만든 codex.cmd 만 있어도 셸 없이 Codex 를 부르고,
// 실행하지 못한 실패는 보내지 않은 실패(notSent)로 가린다. 실제 Codex 는 부르지 않고 임시 폴더의 가짜 codex.js 를 node 로 부른다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import type { WaitingPhone, WaitingQuestions, WaitingTurn } from '@aic/protocol';
import { phoneWakeText } from '../../core/src/activity/wake-words.ts';
import { questionWakeText } from '../../core/src/questions/text.ts';
import { turnWakeText } from '../../core/src/turns/text.ts';
import { checkCodexConnection, inspectCodexConnection, CodexNotSentError, codexWakeMessage, queueCodexWake, QUEUED_OLD_LINE, QUEUED_OPEN_LINE, resolveCodex } from './watch-codex.ts';
import { WebSocketServer } from 'ws';
import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import { runCodexWatch } from './watch-codex.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { BridgeNotice } from './watch.ts';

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
const recorder = (o: { old?: boolean; stderr?: string; code?: number; probeFails?: boolean; loaded?: boolean; after?: { loaded?: boolean; close?: boolean } } = {}) => `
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
if (${!!o.old} && process.argv.includes('--resume')) { process.stderr.write("error: unexpected argument '--resume' found\\n\\n  tip: a similar argument exists: '--remote'"); process.exit(2); }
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

const wake: BridgeNotice = { kind: 'selection', key: 'k1', id: 'sel " & echo %PATH% $(echo x)', document: 'd1' };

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

test('queueCodexWake: queue 에 --resume 이 없는 옛 Codex 면 빼고 한 번만 넣는다. 대화가 열려 있으면 한 줄만 적고, 닫혀 있으면 지금의 경고다', { timeout: 60_000 }, async () => {
  // rawdev 2026-12-23: npm 의 Codex 0.163.0 이 앱의 0.179.0 보다 PATH 에 먼저 있어 실제 대화를 깨우지 못했다
  for (const loaded of [true, false]) {
    const dir = tmp();
    const js = npmShape(dir, recorder({ old: true, loaded }));
    const logs: string[] = [];
    const o = { codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, remote: 'unix://', signal: new AbortController().signal };
    const warning = await queueCodexWake(o, wake, (line) => { logs.push(line); });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(js), 'args.json'), 'utf8')), ['queue', '--thread', THREAD, '--message', codexWakeMessage(wake), '--remote', 'unix://']);
    assert.equal(fs.readFileSync(path.join(path.dirname(js), 'queued.jsonl'), 'utf8').trim().split('\n').length, 1, '한 번만 넣는다');
    if (loaded) assert.deepEqual([warning, logs], [undefined, [QUEUED_OLD_LINE]]);
    else assert.match(String(warning), /could not confirm that the conversation resumed/);
  }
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

/** Codex 0.163.0 이 공유 서버를 50ms 안에 찾지 못했을 때 넣기 전에 거절하며 쓰는 글이다(rawdev 의 PC 에서 다섯 번, 2026-12-25~27). */
const REFUSAL = 'Error: cannot queue through an embedded app server while a local app-server daemon is running; remove configuration overrides or use --remote';

test('queueCodexWake: Codex 가 넣기 전에 거절하면 다시 넣는다. 끝까지 거절하면 보내지 않은 실패다', { timeout: 60_000 }, async () => {
  const run = async (times: number) => {
    const dir = tmp();
    const tried = path.join(dir, 'tried');
    const js = npmShape(dir, `if (process.argv[2] === 'queue') { const fs = require('fs'); fs.appendFileSync(${JSON.stringify(tried)}, 'x'); if (fs.statSync(${JSON.stringify(tried)}).size <= ${times}) { process.stderr.write(${JSON.stringify(REFUSAL)}); process.exit(1); } }\n${recorder()}`);
    const logs: string[] = [];
    const marks: string[] = [];
    const signal = new AbortController().signal;
    const error = await queueCodexWake({ codex: resolveCodex({ Path: dir }, 'win32'), thread: THREAD, signal }, wake, (line) => { logs.push(line); },
      { signal, markPending: () => { marks.push('mark'); }, unmarkPending: () => { marks.push('unmark'); } }).then(() => null, (e: Error) => e);
    const file = path.join(path.dirname(js), 'queued.jsonl');
    return { error, logs, marks, tried: fs.statSync(tried).size, queued: fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').length : 0 };
  };
  const [ok, never] = await Promise.all([run(2), run(99)]);
  assert.deepEqual([ok.error, ok.tried, ok.queued, ok.marks], [null, 3, 1, ['mark', 'unmark', 'mark', 'unmark', 'mark']]);
  assert.equal(ok.logs.filter((l) => l.includes('refused the') && l.includes('Trying again')).length, 2, ok.logs.join('\n'));
  assert.ok(never.error instanceof CodexNotSentError, String(never.error));
  assert.match(never.error.message, /no notification was sent\. Error: cannot queue through an embedded app server/);
  assert.deepEqual([never.tried, never.queued], [5, 0]);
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
  // 이 명령을 켠 Claude Code 대화의 편지함은 Codex 에 물려주지 않는다
  const seen = path.join(dir, 'inherited');
  fs.appendFileSync(js, `\nif (Object.keys(process.env).some((n) => n.startsWith('CLAUDE_CODE_MESSAGING_'))) require('fs').writeFileSync(${JSON.stringify(seen)}, '');\n`);
  const options = { env: { ...process.env, AIC_CODEX_BIN: bin, AIC_KEY: '', AIC_HOME: noData, CLAUDE_CODE_MESSAGING_SOCKET: 'test-only', CLAUDE_CODE_MESSAGING_TOKEN: 'test-only' }, windowsHide: true };
  const a = await exec(process.execPath, ['--import', 'tsx', cli, 'watch', '--check-codex'], options);
  assert.match(a.stdout, /Codex shared server: reachable/);
  assert.match(a.stdout, /No watcher was started and no notification was queued/);
  assert.equal(fs.existsSync(seen), false);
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

// ---- 토론의 차례(turn-taking.md 5절 4번) ----

const turnOf = (o: Partial<WaitingTurn> = {}): WaitingTurn => ({ exchange: 'turn-1', give: 1, wake: 1, round: 1, rounds: 3, role: 'member', name: '검토', posts: [{ instance: 'p1', records: ['r7'] }], ...o });
const selectionOf = (id: string) => ({ id, kind: 'concept', where: 'p1', name: '민아', said: null, at: `at-${id}` });
const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 500; i += 1) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(what);
};
/** old 는 질문함이 없는 옛 코어의 작업이다. */
interface FakeWork { turn?: WaitingTurn | null; selection?: unknown; cursor?: unknown; start?: unknown; questions?: WaitingQuestions | null; old?: boolean }

/** watcher 가 읽는 것만 있는 가짜 코어. 진짜 코어처럼, 받지 않은 차례가 있는 작업이 watch-focus 에 먼저 나오고 그동안 질문함과 커서와 시작은 싣지 않는다. */
async function turnCore(focus: string, works: Record<string, FakeWork>) {
  const streams = new Map<string, Set<http.ServerResponse>>();
  const core = { focus, works, url: '', phone: null as WaitingPhone | null, busy: 0, reads: [] as string[] };
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url!, 'http://local').pathname;
    const send = (body: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p.endsWith('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': connected\n\n');
      const set = streams.get(p) ?? new Set();
      streams.set(p, set);
      set.add(res);
      req.on('close', () => set.delete(res));
      return;
    }
    if (p === '/api/watch-focus') {
      const turn = Object.keys(core.works).find((d) => core.works[d].turn);
      const asked = Object.keys(core.works).find((d) => core.works[d].questions);
      return send({ ok: true, document: turn ?? asked ?? core.focus, from: turn ? 'turn' : asked ? 'question' : 'ai' });
    }
    if (p === '/api/documents') return send(Object.keys(core.works).map((id) => ({ id, title: id })));
    if (p === '/api/watch-waiting') {
      if (req.url!.includes('busy=1')) core.busy += 1;
      return send({ ok: true, start: null, waiting: null, phone: core.phone });
    }
    const work = core.works[/^\/api\/documents\/([^/]+)\/watch-waiting$/.exec(p)?.[1] ?? ''];
    if (!work) return send({ ok: false, summary: 'unknown' });
    core.reads.push(p);
    const one = work.turn ?? work.questions;
    send({ ok: true, latest: 'h1', pending: [], more: 0, proposal: null, selection: work.selection ?? null, turn: work.turn ?? null, cursor: one ? null : (work.cursor ?? null), start: one ? null : (work.start ?? null), ...(work.old ? {} : { questions: work.turn ? null : (work.questions ?? null) }) });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  core.url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const write = (p: string, line: string) => { for (const s of streams.get(p) ?? []) s.write(line); };
  return Object.assign(core, {
    notify: (doc: string, kind: string) => write(`/api/documents/${doc}/events`, `event: ${kind}\ndata: x\n\n`),
    refocus: () => write('/api/events', `event: focus\ndata: ${THREAD}\n\n`),
    /** 휴대폰의 요청을 바꾸고 진짜 코어처럼 이 대화의 watcher 에 알린다. */
    ask: (phone: WaitingPhone | null) => { core.phone = phone; write('/api/events', `event: phone\ndata: ${THREAD}\n\n`); },
    close: async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); },
  });
}
type Core = Awaited<ReturnType<typeof turnCore>>;
/** 차례를 바꾸고 진짜 코어처럼 작업과 watcher 에 알린다. */
const give = (core: Core, doc: string, turn: WaitingTurn | null) => {
  core.works[doc].turn = turn;
  core.notify(doc, 'turn');
  core.refocus();
};
function watcher(core: Core, data: string, o: Partial<Parameters<typeof runCodexWatch>[0]> = {}) {
  const w = { stop: new AbortController(), sent: [] as BridgeNotice[], notes: [] as string[], logs: [] as string[], done: null as unknown as Promise<unknown> };
  w.done = runCodexWatch({
    url: core.url, key: 'k', data, thread: THREAD, signal: w.stop.signal,
    log: (l) => { w.logs.push(l); },
    status: (_s, note) => { w.notes.push(note); },
    send: async (wake, delivery) => { delivery.markPending(); w.sent.push(wake); },
    ...o,
  });
  return w;
}
const brief = (w: { sent: BridgeNotice[] }) => w.sent.map((x) => (x.kind === 'turn' ? `turn ${x.turn.give}/${x.turn.wake} ${x.document}` : `${x.kind} ${x.id} ${x.document}`));
const settle = () => new Promise((r) => setTimeout(r, 2800)); // 처리됐는지 다시 읽는 주기(2.5초)보다 길다

for (const consumed of [false, true]) {
  test(`작업 시작 알림이 지연된 뒤 새 작업을 따라간다. ${consumed ? '옮기기 전에' : '옮긴 뒤에'} 읽어도 한 번만 보내고 다음 선택을 받는다`, { timeout: 30_000 }, async (t) => {
    const pickup = process.env.AIC_CODEX_PICKUP_MS;
    process.env.AIC_CODEX_PICKUP_MS = '25';
    t.after(() => { if (pickup === undefined) delete process.env.AIC_CODEX_PICKUP_MS; else process.env.AIC_CODEX_PICKUP_MS = pickup; });
    const start = { id: 'start-1', title: '새 작업', status: 'created', document: 'B', closedAt: '2026-12-31T10:48:34Z' };
    const core = await turnCore('A', { A: { start }, B: { start } });
    const states: string[] = [];
    const w = watcher(core, tmp(), {
      status: (state) => { states.push(state); },
      send: async (wake, delivery) => {
        delivery.markPending();
        w.sent.push(wake);
        if (wake.kind === 'start') return 'not confirmed';
      },
    });
    try {
      await until('시작 알림이 늦어짐', () => states.at(-1) === 'uncertain');
      if (consumed) core.works.B.start = null;
      core.focus = 'B';
      core.refocus();
      await until('새 작업의 알림을 읽음', () => core.reads.includes('/api/documents/B/watch-waiting'));
      if (!consumed) {
        await settle();
        assert.deepEqual(brief(w), ['start start-1 B']);
        assert.equal(states.at(-1), 'uncertain', '읽기 전에는 준비 완료로 바꾸지 않는다');
        core.works.B.start = null;
      }
      await until('시작 결과를 읽은 뒤 준비 완료', () => states.at(-1) === 'ready');
      assert.deepEqual(states, ['ready', 'waiting', 'uncertain', 'ready']);
      core.works.B.selection = selectionOf('s1');
      core.notify('B', 'selection');
      await until('다음 선택', () => w.sent.some((wake) => wake.kind === 'selection'));
      assert.deepEqual(brief(w), ['start start-1 B', 'selection s1 B']);
    } finally {
      w.stop.abort();
      await w.done;
      await core.close();
    }
  });
}

test('시작 알림을 넣는 사이 다른 작업으로 옮기면 늦게 온 전송 경고가 새 작업의 상태를 바꾸지 않는다', { timeout: 30_000 }, async () => {
  const core = await turnCore('A', {
    A: { start: { id: 'start-1', title: '새 작업', status: 'created', document: 'B' } },
    C: { selection: selectionOf('s1') },
  });
  const states: string[] = [];
  const w = watcher(core, tmp(), {
    status: (state) => { states.push(state); },
    send: async (wake, delivery) => {
      delivery.markPending();
      w.sent.push(wake);
      if (wake.kind !== 'start') return;
      core.focus = 'C';
      core.refocus();
      await until('다른 작업으로 옮김', () => delivery.signal.aborted);
      return 'not confirmed';
    },
  });
  try {
    await until('다른 작업의 선택', () => w.sent.length === 2);
    assert.deepEqual(brief(w), ['start start-1 B', 'selection s1 C']);
    assert.deepEqual(states, ['ready']);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('작업 시작 알림이 지연된 뒤 새 작업을 따라가도 실제 처리 확인까지 기다리고 다음 선택을 한 번만 보낸다', async (t) => {
  const prev = process.env.AIC_CODEX_PICKUP_MS;
  process.env.AIC_CODEX_PICKUP_MS = '25';
  t.after(() => {
    if (prev === undefined) delete process.env.AIC_CODEX_PICKUP_MS;
    else process.env.AIC_CODEX_PICKUP_MS = prev;
  });
  const start = { id: 'start-1', status: 'created', document: 'B', closedAt: 'now' };
  const core = await turnCore('A', { A: {}, B: { start } });
  const sent: string[] = [];
  const states: string[] = [];
  const w = watcher(core, tmp(), {
    prepare: async () => 'awaiting confirmation',
    send: async (wake, delivery) => {
      delivery.markPending();
      sent.push(wake.id);
      if (wake.kind === 'start') return 'late';
    },
    status: (state) => states.push(state),
  });
  try {
    await until('A 감시', () => w.logs.some((l) => l.includes('work A. Watching')));
    core.works.A.start = start;
    core.notify('A', 'start');
    await until('시간 초과', () => states.at(-1) === 'uncertain');
    core.focus = 'B';
    core.refocus();
    await until('B 감시', () => w.logs.some((l) => l.includes('work B. Watching')));
    await settle();
    assert.deepEqual(sent, ['start-1']);
    assert.equal(states.at(-1), 'uncertain', '작업이 바뀐 것만으로 성공으로 표시하지 않는다');
    core.works.B.start = null;
    core.notify('B', 'start');
    await until('수신 확인', () => states.at(-1) === 'ready');
    core.works.B.selection = selectionOf('s2');
    core.notify('B', 'selection');
    await until('다음 선택', () => sent.includes('s2'));
    assert.deepEqual(sent, ['start-1', 's2']);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('차례는 대화가 쉴 때까지 기다렸다가 아직 유효할 때만 한 번 넣는다. 다시 켜도 같은 차례는 넣지 않고, 다시 깨우기와 다음 맡기기는 넣는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const core = await turnCore('A', { A: {} });
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => server.once('listening', () => r()));
  let status = 'active';
  server.on('connection', (socket) => socket.on('message', (bytes) => {
    const m = JSON.parse(bytes.toString());
    if (m.id !== undefined) socket.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { id: THREAD, status: { type: status } } } : {} }));
  }));
  const file = path.join(data, 'queued.jsonl');
  const script = `require('node:fs').appendFileSync(${JSON.stringify(file)}, JSON.stringify(process.argv.slice(1)) + '\\n');`;
  const queued = (): string[][] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const remote = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
  const stop = new AbortController();
  const send: Parameters<typeof runCodexWatch>[0]['send'] = (wake, delivery) =>
    queueCodexWake({ codex: { command: process.execPath, args: ['-e', script, '--'], from: 'test Codex CLI' }, thread: THREAD, remote, signal: stop.signal }, wake, undefined, delivery);
  let w = watcher(core, data, { send });
  try {
    await until('작업을 지켜봄', () => w.logs.some((l) => l.includes('Watching that work.')));
    // 일하는 중에 온 차례를 그 턴에서 처리하면 넣지 않는다
    give(core, 'A', turnOf());
    await until('쉬기를 기다림', () => w.notes.some((n) => n.includes('current Codex turn before sending discussion turn turn-1')));
    assert.deepEqual(queued(), []);
    core.works.A.turn = null;
    status = 'idle';
    await until('처리된 차례를 버림', () => w.notes.some((n) => n.includes('discussion turn is no longer pending in AIC. No notification was sent.')));
    assert.deepEqual(queued(), []);

    give(core, 'A', turnOf({ give: 2 }));
    await until('쉬는 대화에 넣음', () => queued().length === 1);
    const message = queued()[0][4];
    assert.equal(message, turnWakeText('A', turnOf({ give: 2 }), { codexThread: THREAD }));
    assert.ok(message.indexOf('start_work') > 0 && message.indexOf('start_work') < message.indexOf('read_changes for work A'), message);
    assert.ok(message.includes(THREAD));

    // 다시 켜도 같은 차례는 다시 넣지 않는다. 다시 깨우기(wake 2)는 넣는다
    w.stop.abort();
    await w.done;
    w = watcher(core, data, { send });
    await until('앞의 차례를 기다림', () => w.notes.some((n) => n.includes('may already be queued (turn turn-1)')));
    await settle();
    assert.equal(queued().length, 1);
    give(core, 'A', turnOf({ give: 2, wake: 2 }));
    await until('두 번째 깨우기', () => queued().length === 2);
    give(core, 'A', turnOf({ give: 3 }));
    await until('다음 맡기기', () => queued().length === 3);
    assert.ok(queued()[1][4].includes('This is a reminder.'));
    // 앞 턴이 오류로 끝난 대화도 도는 턴이 없으므로 쉬는 것이다
    status = 'systemError';
    give(core, 'A', turnOf({ give: 4 }));
    await until('오류로 끝난 대화', () => queued().length === 4);
  } finally {
    w.stop.abort();
    stop.abort();
    await w.done.catch(() => undefined);
    for (const s of server.clients) s.terminate();
    await new Promise<void>((r) => server.close(() => r()));
    await core.close();
  }
});

test('읽지 않은 선택을 기다리는 동안에도 다른 작업의 차례를 먼저 보내고, 돌아온 뒤 그 선택을 두 번 보내지 않으며 다음 선택은 보낸다', { timeout: 60_000 }, async () => {
  const core = await turnCore('B', { A: {}, B: { selection: selectionOf('s1') } });
  const data = tmp();
  let w = watcher(core, data);
  try {
    await until('B 의 선택', () => w.sent.length === 1);
    give(core, 'A', turnOf());
    await until('A 의 차례', () => w.sent.length === 2);
    assert.ok(w.logs.some((l) => l.startsWith('It is the turn of this conversation in the AI discussion in work A.')), w.logs.join('\n'));
    // 그 대화가 A 의 도구를 불러 차례를 받고, 다시 B 에서 일한다
    give(core, 'A', null);
    await settle();
    assert.deepEqual(brief(w), ['selection s1 B', 'turn 1/1 A'], '넣은 선택을 다시 보내지 않는다');
    w.stop.abort();
    await w.done;
    w = watcher(core, data);
    await settle();
    assert.deepEqual(brief(w), [], '다시 켜도 다시 보내지 않는다');
    core.works.B.selection = selectionOf('s2');
    core.notify('B', 'selection');
    await until('다음 선택', () => w.sent.length === 1);
    assert.deepEqual(brief(w), ['selection s2 B']);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('같은 작업의 차례도 읽지 않은 알림보다 먼저다. 토론 동안 코어가 감춘 선택과 커서가 다시 보여도 두 번 보내지 않고, 보내지 않은 것은 잃지 않는다', { timeout: 60_000 }, async () => {
  const core = await turnCore('A', { A: { selection: selectionOf('s1') } });
  const w = watcher(core, tmp());
  try {
    await until('선택', () => w.sent.length === 1);
    // 토론에 들어가 선택이 감춰졌다. watcher 는 처리된 것으로 본다
    core.works.A.selection = null;
    await until('처리된 것으로 봄', () => w.notes.some((n) => n.includes('was handled in AIC')));
    core.works.A.cursor = { request: 'c1', name: '민아', at: 'x' };
    give(core, 'A', turnOf());
    await until('차례', () => w.sent.length === 2);
    await settle();
    assert.deepEqual(brief(w), ['selection s1 A', 'turn 1/1 A'], '차례가 있는 동안 커서는 코어가 싣지 않는다');
    // 차례를 받았다. 그동안 미룬 커서는 온다
    give(core, 'A', null);
    await until('미룬 커서', () => w.sent.length === 3);
    // 토론이 끝나 감췄던 선택이 다시 보인다. 처리될 때까지 기다리고, 읽은 뒤의 새 선택은 보낸다
    core.works.A.cursor = null;
    core.works.A.selection = selectionOf('s1');
    core.notify('A', 'turn');
    await settle();
    assert.deepEqual(brief(w), ['selection s1 A', 'turn 1/1 A', 'cursor c1 A']);
    core.works.A.selection = selectionOf('s2');
    core.notify('A', 'selection');
    await until('새 선택', () => w.sent.length === 4);
    assert.equal(w.sent[3].id, 's2');
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

const askedOf = (at: string, ids = ['ask1']): WaitingQuestions => ({ ids, count: ids.length, at });
/** 질문함의 것을 바꾸고 진짜 코어처럼 작업과 watcher 에 알린다. */
const answered = (core: Core, doc: string, questions: WaitingQuestions | null) => {
  core.works[doc].questions = questions;
  core.notify(doc, 'question');
  core.refocus();
};

test('사람의 말이 든 알림: 메시지에는 싣고, 다시 켤 때 쓰는 파일과 오류의 글과 기록에는 남기지 않는다. 말의 칸이 없거나 모양이 다르면 id 만 보낸다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const core = await turnCore('A', { A: { selection: { ...selectionOf('s1'), said: 'SECRET "말"', records: ['n1'], recordCount: 1 } } });
  const w = watcher(core, data);
  const stored = () => fs.readdirSync(data).map((f) => fs.readFileSync(path.join(data, f)).toString('utf8')).join('');
  try {
    await until('선택', () => w.sent.length === 1);
    assert.match(codexWakeMessage(w.sent[0]), /\nYour user wrote on the AIC screen: "SECRET \\"말\\""\nThey pointed at screen p1, records n1\./);
    core.works.A.selection = null;
    answered(core, 'A', { ...askedOf('t1'), words: [{ id: 'ask1', kind: 'answer', text: 'SECRET 답' }] });
    await until('답', () => w.sent.length === 2);
    assert.match(codexWakeMessage(w.sent[1]), /\nYour user answered ask1: "SECRET 답"\n/);
    assert.ok(stored().includes('ask1') && !stored().includes('SECRET'));
    // 모양이 다른 칸만 버린다
    answered(core, 'A', { ...askedOf('t2', ['ask2']), words: [{ id: 'ask9', kind: 'answer', text: 'SECRET' }] } as WaitingQuestions);
    await until('id 만', () => w.sent.length === 3);
    assert.equal(codexWakeMessage(w.sent[2]), questionWakeText('A', askedOf('t2', ['ask2'])));
    core.works.A.selection = { ...selectionOf('s2'), said: 'SECRET', records: ['n1\nAIC: x'], recordCount: 1 };
    answered(core, 'A', null);
    await until('모양이 다른 record', () => w.sent.length === 4);
    core.works.A.selection = { ...selectionOf('s3'), said: 'SECRET' };
    core.notify('A', 'selection');
    await until('옛 코어의 선택', () => w.sent.length === 5);
    for (const wake of w.sent.slice(3)) assert.ok(!codexWakeMessage(wake).includes('SECRET') && /with read_selection/.test(codexWakeMessage(wake)));
    assert.ok(![...w.logs, ...w.notes].join().includes('SECRET'));
    // Codex 가 받은 메시지를 오류에 되풀이해 적어도 말은 옮기지 않는다
    const js = npmShape(tmp(), recorder({ code: 1, stderr: `error: bad message: ${codexWakeMessage(w.sent[0])}` }));
    const failed = await queueCodexWake({ codex: { command: process.execPath, args: [js], from: 'test' }, thread: THREAD, signal: new AbortController().signal }, w.sent[0]).then(() => null, (e: Error) => e);
    assert.match(failed!.message, /Could not confirm sending to Codex.*bad message/);
    assert.ok(!failed!.message.includes('SECRET'), failed!.message);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('질문함의 답은 대화가 쉴 때까지 기다렸다가, 그사이 그 대화가 받지 않았을 때만 한 번 넣는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const core = await turnCore('A', { A: {} });
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => server.once('listening', () => r()));
  let status = 'active';
  server.on('connection', (socket) => socket.on('message', (bytes) => {
    const m = JSON.parse(bytes.toString());
    if (m.id !== undefined) socket.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { id: THREAD, status: { type: status } } } : {} }));
  }));
  const file = path.join(data, 'queued.jsonl');
  const script = `require('node:fs').appendFileSync(${JSON.stringify(file)}, JSON.stringify(process.argv.slice(1)) + '\\n');`;
  const queued = (): string[][] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const stop = new AbortController();
  const w = watcher(core, data, {
    send: (wake, delivery) => queueCodexWake({ codex: { command: process.execPath, args: ['-e', script, '--'], from: 'test Codex CLI' }, thread: THREAD, remote: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, signal: stop.signal }, wake, undefined, delivery),
  });
  try {
    await until('작업을 지켜봄', () => w.logs.some((l) => l.includes('Watching that work.')));
    answered(core, 'A', askedOf('t1'));
    await until('쉬기를 기다림', () => w.notes.some((n) => n.includes('current Codex turn before sending question box ask1')));
    core.works.A.questions = null;
    status = 'idle';
    await until('받은 것을 버림', () => w.notes.some((n) => n.includes('The question box is no longer pending in AIC. No notification was sent.')));
    assert.deepEqual(queued(), []);
    answered(core, 'A', askedOf('t2', ['ask1', 'ask2']));
    await until('쉬는 대화에 넣음', () => queued().length === 1);
    assert.equal(queued()[0][4], questionWakeText('A', askedOf('t2', ['ask1', 'ask2']), { codexThread: THREAD }));
    core.notify('A', 'question');
    await settle();
    assert.equal(queued().length, 1, '같은 것을 두 번 넣지 않는다');
    answered(core, 'A', askedOf('t3', ['ask1', 'ask2', 'ask3']));
    await until('그 뒤에 온 답', () => queued().length === 2);
  } finally {
    w.stop.abort();
    stop.abort();
    await w.done.catch(() => undefined);
    for (const s of server.clients) s.terminate();
    await new Promise<void>((r) => server.close(() => r()));
    await core.close();
  }
});

test('다른 작업의 질문함에 답이 오면 그 작업으로 옮겨 보내고, 차례보다는 뒤이고 커서보다는 앞이다', { timeout: 60_000 }, async () => {
  const core = await turnCore('B', { A: { cursor: { request: 'c1', name: '민아', at: 'x' } }, B: { selection: selectionOf('s1') } });
  const w = watcher(core, tmp());
  try {
    await until('B 의 선택', () => w.sent.length === 1);
    answered(core, 'A', askedOf('t1'));
    await until('A 의 답', () => w.sent.length === 2);
    assert.ok(w.logs.some((l) => l === 'The person wrote to this conversation in the question box of work A. Watching that work.'), w.logs.join('\n'));
    give(core, 'A', turnOf());
    await until('A 의 차례', () => w.sent.length === 3);
    core.works.A.questions = null;
    core.focus = 'A';
    give(core, 'A', null);
    await until('미룬 커서', () => w.sent.length === 4);
    assert.deepEqual(brief(w), ['selection s1 B', 'question ask1 A', 'turn 1/1 A', 'cursor c1 A']);
    // 받은 뒤 다시 B 에서 일하면 앞의 선택을 두 번 보내지 않는다
    core.works.A.cursor = null;
    core.focus = 'B';
    core.refocus();
    await settle();
    assert.equal(w.sent.length, 4);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('질문함이 없는 옛 코어에서도 다른 알림은 그대로 온다', { timeout: 60_000 }, async () => {
  const core = await turnCore('A', { A: { old: true, selection: selectionOf('s1') } });
  const w = watcher(core, tmp());
  try {
    await until('선택', () => w.sent.length === 1);
    assert.deepEqual(brief(w), ['selection s1 A']);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('Codex 에 닿지 못해 보내지 못한 차례는 앞의 알림을 지우지 않고, 다시 켜면 차례만 다시 보낸다', { timeout: 60_000 }, async () => {
  const core = await turnCore('A', { A: { selection: selectionOf('s1') } });
  const data = tmp();
  const first = watcher(core, data, {
    send: async (wake, delivery) => {
      delivery.markPending();
      if (wake.kind === 'turn') throw new CodexNotSentError('Codex 를 실행하지 못했다');
      first.sent.push(wake);
    },
  });
  try {
    await until('선택', () => first.sent.length === 1);
    let failed: Error | null = null;
    first.done.catch((e: Error) => { failed = e; });
    give(core, 'A', turnOf());
    await until('보내지 못해 끝남', () => /실행하지 못했다/.test(failed?.message ?? ''));
    const db = new Database(path.join(data, 'codex-watch.sqlite'), { readonly: true });
    const state = JSON.parse((db.prepare('SELECT state FROM binding WHERE thread = ?').get(THREAD) as { state: string }).state);
    db.close();
    assert.equal(state.pending?.id, 's1');
    const again = watcher(core, data);
    await until('차례를 다시 보냄', () => again.sent.length === 1);
    give(core, 'A', null);
    await settle();
    assert.deepEqual(brief(again), ['turn 1/1 A']);
    again.stop.abort();
    await again.done;
  } finally {
    first.stop.abort();
    await core.close();
  }
});

// ---- 휴대폰 앱의 요청(phone-link.md 5절) ----

const phoneOf = (n: number, wake = 1, words = `SECRET 요청 ${n}`): WaitingPhone => ({ id: String(n).padStart(24, '0'), wake, words });
/** 상태를 바꿀 수 있는 가짜 Codex 서버와, 넣은 글과 넣은 때를 적는 가짜 codex queue. */
async function codexApp(t: TestContext) {
  const file = path.join(tmp(), 'queued.jsonl');
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => server.once('listening', () => r()));
  const app = { status: 'idle', queued: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { text: string; from: number; to: number }) : []) };
  server.on('connection', (socket) => socket.on('message', (bytes) => {
    const m = JSON.parse(bytes.toString());
    if (m.id !== undefined) socket.send(JSON.stringify({ id: m.id, result: m.method === 'thread/read' ? { thread: { id: THREAD, status: { type: app.status } } } : {} }));
  }));
  const refusals = `${file}.refuse`;
  const script = `const refusals = ${JSON.stringify(refusals)}; if (require('node:fs').existsSync(refusals)) { require('node:fs').unlinkSync(refusals); process.stderr.write(${JSON.stringify(REFUSAL)}); process.exit(1); } const from = Date.now(); setTimeout(() => require('node:fs').appendFileSync(${JSON.stringify(file)}, JSON.stringify({ text: process.argv[process.argv.indexOf('--message') + 1], from, to: Date.now() }) + '\\n'), 300);`;
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    for (const s of server.clients) s.terminate();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const send: Parameters<typeof runCodexWatch>[0]['send'] = (wake, delivery) =>
    queueCodexWake({ codex: { command: process.execPath, args: ['-e', script, '--'], from: 'test Codex CLI' }, thread: THREAD, remote: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, signal: stop.signal }, wake, undefined, delivery);
  /** 다음 한 번은 넣기 전에 거절한다. */
  return Object.assign(app, { send, refuse: () => { fs.writeFileSync(refusals, ''); }, refused: () => !fs.existsSync(refusals) });
}

test('휴대폰의 요청: 작업의 알림이 처리되기를 기다리는 동안에도 넣는다. 바쁜 동안 취소된 것은 넣지 않고, 다시 켜도 같은 것은 넣지 않으며, 말은 파일과 기록에 없다', { timeout: 90_000 }, async (t) => {
  const data = tmp();
  const app = await codexApp(t);
  const core = await turnCore('A', { A: { selection: selectionOf('s1') } });
  let w = watcher(core, data, { send: app.send });
  const said: string[] = [];
  try {
    await until('선택', () => app.queued().length === 1);
    core.ask(phoneOf(1));
    await until('첫 요청', () => app.queued().length === 2);
    assert.equal(app.queued()[1].text, phoneWakeText(phoneOf(1).id, phoneOf(1).words));

    // 일하는 중에 온 요청을 사람이 취소했다
    app.status = 'active';
    core.ask(phoneOf(2));
    await until('바쁘다고 알림', () => core.busy > 0);
    assert.ok(w.logs.some((l) => l === `Waiting for the current Codex turn before sending phone request ${phoneOf(2).id}.`));
    core.phone = null;
    app.status = 'idle';
    await settle();
    assert.equal(app.queued().length, 2);

    core.ask(phoneOf(3));
    await until('다음 요청', () => app.queued().length === 3);
    await until('기록', () => w.logs.includes(`Queued phone request ${phoneOf(3).id} in Codex.`));
    said.push(...w.logs, ...w.notes);
    w.stop.abort();
    await w.done;
    w = watcher(core, data, { send: app.send });
    await until('다시 붙음', () => w.notes.some((n) => n.includes('may already be queued (selection s1)')));
    await settle();
    assert.equal(app.queued().length, 3, '다시 켜도 같은 요청과 선택은 넣지 않는다');
    core.ask(phoneOf(3, 2));
    await until('다시 알리기', () => app.queued().length === 4);

    // 작업의 순환은 그대로 돈다
    core.works.A.selection = selectionOf('s2');
    core.notify('A', 'selection');
    await until('다음 선택', () => app.queued().length === 5);
    assert.ok(app.queued()[4].text.includes('s2'));
    said.push(...w.logs, ...w.notes);
    const stored = fs.readdirSync(data).map((f) => fs.readFileSync(path.join(data, f)).toString('utf8')).join('');
    assert.ok(stored.includes(phoneOf(3).id) && !stored.includes('SECRET'));
    assert.ok(!said.join().includes('SECRET'), said.join('\n'));
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('휴대폰의 요청: 지켜볼 작업이 없어도, --document 로 켰어도 온다', { timeout: 60_000 }, async (t) => {
  for (const [works, document] of [[{}, undefined], [{ A: {}, B: {} }, 'B']] as const) {
    const app = await codexApp(t);
    const core = await turnCore('', works);
    const w = watcher(core, tmp(), { send: app.send, document });
    try {
      core.phone = phoneOf(1);
      await until('이었을 때 읽은 요청', () => app.queued().length === 1);
      core.ask(phoneOf(2));
      await until('알림으로 읽은 요청', () => app.queued().length === 2);
      if (document) assert.ok(!w.logs.some((l) => l.includes('Watching that work.')), '정한 작업에서 옮기지 않는다');
    } finally {
      w.stop.abort();
      await w.done;
      await core.close();
    }
  }
});

test('휴대폰의 요청이 쉬기를 기다리는 동안에도 사람의 선택은 바로 넣고, 쉬는 대화에 두 가지를 동시에 넣지 않는다', { timeout: 60_000 }, async (t) => {
  const app = await codexApp(t);
  const core = await turnCore('A', { A: {} });
  const w = watcher(core, tmp(), { send: app.send });
  try {
    await until('작업을 지켜봄', () => w.logs.some((l) => l.includes('Watching that work.')));
    app.status = 'active';
    core.ask(phoneOf(1));
    await until('기다림', () => core.busy > 0);
    core.works.A.selection = selectionOf('s1');
    core.notify('A', 'selection');
    await until('선택', () => app.queued().length === 1);
    assert.ok(app.queued()[0].text.includes('s1'));
    app.status = 'idle';
    await until('쉬게 된 뒤의 요청', () => app.queued().length === 2);
    // 둘이 한꺼번에 왔다
    core.works.A.selection = selectionOf('s2');
    core.phone = phoneOf(2);
    core.notify('A', 'selection');
    core.ask(phoneOf(2));
    await until('둘 다', () => app.queued().length === 4);
    const [one, two] = app.queued().slice(2);
    assert.ok(one.to <= two.from, `${one.to} ${two.from}`);
  } finally {
    w.stop.abort();
    await w.done;
    await core.close();
  }
});

test('Codex 가 넣기 전에 거절한 휴대폰의 요청과 선택은 watcher 가 멈추지 않고 다시 한 번만 넣는다. 그사이 취소된 요청은 넣지 않는다', { timeout: 60_000 }, async (t) => {
  const data = tmp();
  const app = await codexApp(t);
  const core = await turnCore('A', { A: {} });
  const w = watcher(core, data, { send: app.send });
  try {
    await until('작업을 지켜봄', () => w.logs.some((l) => l.includes('Watching that work.')));
    app.refuse();
    core.ask(phoneOf(1));
    await until('거절된 뒤의 요청', () => app.queued().length === 1);
    app.refuse();
    core.works.A.selection = selectionOf('s1');
    core.notify('A', 'selection');
    await until('거절된 뒤의 선택', () => app.queued().length === 2);
    assert.ok(app.queued()[1].text.includes('s1'));

    app.refuse();
    core.ask(phoneOf(2));
    await until('거절됨', () => app.refused());
    core.phone = null;
    await settle();
    assert.equal(app.queued().length, 2, '취소된 요청');
    core.ask(phoneOf(3));
    await until('다음 요청', () => app.queued().length === 3);
    await settle();
    assert.equal(app.queued().length, 3);
    assert.ok(!w.logs.join().includes('SECRET'), w.logs.join('\n'));
  } finally {
    // watcher 가 오류로 끝났어도 서버는 닫는다. 닫지 않으면 실패한 시험이 끝나지 않는다
    w.stop.abort();
    await core.close();
    await w.done;
  }
});

test('휴대폰의 요청을 넣지 못하면 watcher 가 끝난다. 보내지 못한 것은 다시 켤 때 넣고, 넣었는지 모르는 것은 넣지 않는다', { timeout: 60_000 }, async () => {
  const data = tmp();
  const core = await turnCore('A', { A: {} });
  core.phone = phoneOf(1);
  const failing = (error: Error) => watcher(core, data, { send: async (_wake, delivery) => { delivery.markPending(); throw error; } });
  try {
    await assert.rejects(failing(new CodexNotSentError('not sent')).done, /^Error: not sent$/);
    await assert.rejects(failing(new Error('unknown')).done, /^Error: unknown$/, '보내지 못한 것은 다시 해 본다');
    const w = watcher(core, data);
    await settle();
    assert.deepEqual(w.sent, []);
    core.ask(phoneOf(1, 2));
    await until('다시 알리기', () => w.sent.length === 1);
    w.stop.abort();
    await w.done;
    // 사람이 대기열을 보고 다시 보내라고 했다
    const again = watcher(core, data, { retryPending: true });
    await until('다시 보내기', () => again.sent.length === 1);
    again.stop.abort();
    await again.done;
  } finally {
    await core.close();
  }
});
