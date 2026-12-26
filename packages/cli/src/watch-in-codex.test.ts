// Codex 안에서 부른 aic watch 와 Codex 의 샌드박스(2026-12-08, 다른 PC 의 Windows 에서 rawdev). Codex 가 끝나면서 깨우는 aic watch 를 돌려 화면에서
// 보낸 것이 대화에 가지 않았고, 샌드박스 계정이 돌린 aic watch --thread 는 그 계정의 집 폴더에서 Codex 의 소켓을 찾다가 실패한 뒤 AI 가 멈췄다.
// 코어가 켠 Codex 공유 서버가 멈춘 뒤에는 aic start 를 다시 하기 전에는 돌아오지 않았다. 실제 aic 명령을 자식 프로세스로 돌리고, 코어는 가짜
// codexWatch 를 준 코어나 가짜 Codex 를 쓰는 코어다. 샌드박스 계정은 USERPROFILE 의 마지막 이름으로 흉내 낸다(data-folder.ts 의 codexSandboxAccount).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AI_ID, Auth, Engine, HUMAN_ID, openStorage } from '../../core/src/index.ts';
import { codexShellNextSteps } from '../../core/src/data-folder.ts';
import { startCoreServer } from '../../core/src/host/server.ts';
import { codexServerDownText, codexWatchNextStep, type CodexWatchStart, type CodexWatchState } from '../../core/src/host/start-guide.ts';
import { runner, story } from '../../../tests/conformance/helpers.ts';
import { startHere } from './app.ts';
import { askCoreToEnsureCodexServer } from './codex-server.ts';
import { layout } from './paths.ts';
import { askCoreForCodexWatch, runCodexWatch } from './watch-codex.ts';
import type { BridgeNotice } from './watch.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const l = layout(here);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aic-in-codex-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const THREAD = '00000000-0000-4000-8000-0000000000d1';

/** aic 를 자식 프로세스로 돌리고 끝 코드와 출력을 준다. 실패해도 던지지 않는다. 바깥의 Codex 와 코어 주소는 물려주지 않는다. */
async function aic(args: string[], env: Record<string, string> = {}) {
  const full: Record<string, string> = { ...(process.env as Record<string, string>), AIC_NO_BROWSER: '1', ...env };
  for (const k of ['CODEX_THREAD_ID', 'AIC_URL', 'AIC_KEY'] as const) if (!(k in env)) delete full[k];
  try {
    const r = await exec(process.execPath, [...l.nodeArgs, ...args], { env: full, cwd: os.tmpdir(), windowsHide: true, timeout: 60_000 });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    const x = e as { code?: unknown; stdout?: string; stderr?: string };
    return { code: typeof x.code === 'number' ? x.code : -1, stdout: x.stdout ?? '', stderr: x.stderr ?? '' };
  }
}
const lines = (text: string) => text.replace(/\r\n/g, '\n').trim().split('\n');

/** codexWatch 를 바꿔 넣은 코어. 주지 않으면 그 일을 못 하는 코어(aic 로 켜지 않은 코어)다. */
async function fakeCore(codexWatch?: (thread: string, port: number) => CodexWatchStart) {
  const store = await openStorage('sqlite::memory:');
  const auth = new Auth(store);
  await auth.ensureDefaults();
  const ai = await auth.issue(AI_ID);
  const human = await auth.issue(HUMAN_ID);
  const plugins = new Map([[story.manifest.id, story]]);
  const server = await startCoreServer({ engine: new Engine(store, runner, plugins), auth, plugins, port: 0, ...(codexWatch ? { session: { codexWatch } } : {}) });
  return {
    url: server.url,
    ai,
    human,
    close: async () => {
      await server.close();
      await store.close();
    },
  };
}

/**
 * 가짜 Codex. app-server --listen 은 공유 서버(HTTP 의 WebSocket)를 켜고 그 주소를 server.json 에 적는다. app-server proxy 는 그 서버가 살아 있으면
 * 바이트를 잇고, 없으면 사람 계정의 Codex 처럼 소켓 연결 거절(10061)로 끝난다. 공유 서버는 known 대화만 안다. broken 파일이 있으면 공유 서버가
 * 켜지지 않는다. 불린 적이 있는지는 calls 파일에 남는다.
 */
function fakeCodex(dir: string, known: string) {
  const state = path.join(dir, 'server.json');
  const launches = path.join(dir, 'launches');
  const calls = path.join(dir, 'calls');
  const broken = path.join(dir, 'broken');
  const bin = path.join(dir, 'node_modules', '@openai', 'codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, '..', 'package.json'), '{"type":"commonjs"}');
  const js = path.join(bin, 'codex.js');
  fs.writeFileSync(js, `
const fs=require('fs');
fs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ')+'\\n');
if(process.argv[3]==='proxy') {
  let s;try{s=JSON.parse(fs.readFileSync(${JSON.stringify(state)},'utf8'));process.kill(s.pid,0);}catch{process.stderr.write('failed to connect to socket (os error 10061)');process.exit(1);}
  const socket=require('net').connect(s.port,'127.0.0.1');
  socket.on('error',()=>process.exit(1));
  process.stdin.pipe(socket);socket.pipe(process.stdout);
  process.stdin.on('end',()=>{socket.destroy();});
} else if(process.argv[3]==='--listen') {
  if(fs.existsSync(${JSON.stringify(broken)})){process.stderr.write('could not open the control socket');process.exit(1);}
  const server=require('http').createServer();
  const wss=new (require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))}).WebSocketServer)({server});
  wss.on('connection',ws=>ws.on('message',raw=>{
    const m=JSON.parse(String(raw));if(m.id===undefined)return;
    const known=${JSON.stringify(known)};
    const result=m.method==='initialize'?{userAgent:'fake-codex'}
      :m.method==='thread/loaded/list'?{data:[known]}
      :m.method==='thread/read'?(m.params.threadId===known?{thread:{id:known,status:{type:'idle'}}}:{thread:null})
      :{};
    ws.send(JSON.stringify({id:m.id,result}));
  }));
  server.listen(0,'127.0.0.1',()=>{
    fs.writeFileSync(${JSON.stringify(state)},JSON.stringify({pid:process.pid,port:server.address().port}));
    fs.appendFileSync(${JSON.stringify(launches)},'start\\n');
  });
} else process.exit(2);
`);
  // Windows 는 npm 의 codex.cmd 옆 codex.js 를 node 로 부르고(resolveCodex), 그 밖은 실행 파일을 그대로 부른다
  let executable = path.join(dir, 'codex.cmd');
  fs.writeFileSync(executable, '@ECHO off\r\n');
  if (process.platform !== 'win32') {
    executable = path.join(dir, 'codex');
    fs.writeFileSync(executable, '#!/usr/bin/env node\n' + fs.readFileSync(js, 'utf8'));
    fs.chmodSync(executable, 0o700);
  }
  const count = () => (fs.existsSync(launches) ? fs.readFileSync(launches, 'utf8').trim().split('\n').length : 0);
  const pid = () => (JSON.parse(fs.readFileSync(state, 'utf8')) as { pid: number }).pid;
  const called = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []);
  return { executable, broken, count, pid, called };
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function killServer(pid: number) {
  process.kill(pid);
  for (let i = 0; i < 60 && alive(pid); i++) await sleep(50);
  assert.equal(alive(pid), false, '가짜 공유 서버가 끝났다');
}

test('POST /api/codex-watch: 키가 있어야 하고, 대화 번호의 모양이면 코어의 codexWatch 를 소문자로 부른다. 그 일을 못 하는 코어는 unavailable 이다', async () => {
  const calls: string[] = [];
  const core = await fakeCore((thread) => {
    calls.push(thread);
    return calls.length === 1 ? { started: true, ready: false, note: 'Checking.' } : { started: false, already: true, ready: true };
  });
  const bare = await fakeCore();
  const post = (url: string, key: string | null, body: unknown) =>
    fetch(`${url}/api/codex-watch`, { method: 'POST', headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(`${core.url}/api/codex-watch`, { headers: { authorization: `Bearer ${core.ai}` } })).status, 405);
    assert.equal((await post(core.url, null, { thread: THREAD })).status, 401);
    // 다른 요청처럼 잘못된 입력은 200 과 ok: false 로 답한다
    const bad = (await (await post(core.url, core.ai, { thread: 'abc' })).json()) as { ok: boolean; error: string };
    assert.deepEqual([bad.ok, bad.error], [false, 'INVALID_INPUT']);
    assert.deepEqual(calls, [], '모양이 틀리면 부르지 않는다');
    // link 는 그 watcher 를 이 대화의 MCP 연결에 이었는지다(rawdev 2026-12-09). MCP 연결이 없으면 none 이다
    assert.deepEqual(await (await post(core.url, core.ai, { thread: THREAD.toUpperCase() })).json(), { ok: true, started: true, ready: false, note: 'Checking.', link: 'none' });
    assert.deepEqual(calls, [THREAD]);
    // 이 컴퓨터의 키면 사람 키도 받는다(aic watch 는 AI 키로 부른다)
    assert.deepEqual(await (await post(core.url, core.human, { thread: THREAD })).json(), { ok: true, started: false, already: true, ready: true, link: 'none' });
    const none = (await (await post(bare.url, bare.ai, { thread: THREAD })).json()) as { ok: boolean; reason: string };
    assert.deepEqual([none.ok, none.reason], [false, 'unavailable']);
  } finally {
    await core.close();
    await bare.close();
  }
});

test('Codex 의 셸(CODEX_THREAD_ID)에서 aic watch 는 기다리지 않고 코어에 그 대화의 watcher 를 켜 달라고 한 뒤 끝난다. 못 하면 1 과 함께 차례로 할 일을 적는다', { timeout: 180_000 }, async () => {
  const calls: string[] = [];
  let answer: CodexWatchStart = { started: true, ready: false, note: 'Checking the Codex connection.' };
  const core = await fakeCore((thread) => {
    calls.push(thread);
    return answer;
  });
  const bare = await fakeCore();
  const next = codexShellNextSteps(THREAD, process.platform);
  try {
    const env = { CODEX_THREAD_ID: THREAD.toUpperCase(), AIC_URL: `${core.url}/mcp`, AIC_KEY: core.ai };
    const first = await aic(['watch'], env);
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(lines(first.stdout), [
      'This is Codex. Asked AIC to wake this conversation through the Codex shared server; you do not need to run aic watch.',
      'Status: Checking the Codex connection.',
      'If you have not done it yet, call start_work with codex_thread set to CODEX_THREAD_ID, so that the watcher follows the work you call tools on.',
    ]);
    assert.deepEqual(calls, [THREAD], '대화 번호는 소문자로 넘긴다');

    answer = { started: false, already: true, ready: true };
    const again = await aic(['watch', '--document', 'doc-1'], env);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(lines(again.stdout)[0], 'This is Codex. AIC is already waking this conversation through the Codex shared server; you do not need to run aic watch.');

    // 코어가 watcher 를 켜지 못했다: 코어의 글과 Codex 의 셸에서 할 일
    answer = { started: false, ready: false, note: 'Could not start aic watch --thread: spawn EPERM.' };
    const failed = await aic(['watch'], env);
    assert.equal(failed.code, 1);
    assert.deepEqual(lines(failed.stdout), ['This is Codex, so aic watch does not wait here. AIC could not start the watcher that wakes this conversation: Could not start aic watch --thread: spawn EPERM.', next]);

    // aic 로 켜지 않은 코어
    const unavailable = await aic(['watch'], { ...env, AIC_URL: bare.url, AIC_KEY: bare.ai });
    assert.equal(unavailable.code, 1);
    assert.match(lines(unavailable.stdout)[0], /AIC could not start the watcher that wakes this conversation: This core cannot start the Codex watcher/);
    assert.equal(lines(unavailable.stdout)[1], next);

    // 코어에 닿지 못했다(rawdev 가 본 것처럼 AI 가 여기서 멈추지 않게, 먼저 start_work, 그다음 aic open, 점검 명령, 돌아가는 방법을 쓰지 말 것)
    const unreachable = await aic(['watch'], { ...env, AIC_URL: 'http://127.0.0.1:1' });
    assert.equal(unreachable.code, 1);
    assert.match(lines(unreachable.stdout)[0], /^This is Codex, so aic watch does not wait here\. It could not reach AIC at http:\/\/127\.0\.0\.1:1 to ask it to wake this conversation/);
    assert.equal(lines(unreachable.stdout)[1], next);
    const said = lines(unreachable.stdout)[1];
    assert.ok(said.indexOf('call start_work') < said.indexOf('aic open') && said.indexOf('aic open') < said.indexOf('--check-codex'), said);
    assert.match(said, /through Codex's approval \(the person approves it\)/);
    assert.match(said, /Do not work around the sandbox by copying files into another user's folder or by pointing USERPROFILE, HOME or CODEX_HOME/);

    // 대화 번호의 모양이 아니면 아무것도 묻지 않는다
    const odd = await aic(['watch'], { ...env, CODEX_THREAD_ID: 'abc' });
    assert.equal(odd.code, 2);
    assert.match(odd.stderr, /This is Codex, but CODEX_THREAD_ID \(abc\) is not a conversation UUID, so nothing was asked/);
    assert.equal(calls.length, 3, '모양이 틀린 것과 닿지 못한 것은 코어를 부르지 않았다');
  } finally {
    await core.close();
    await bare.close();
  }
});

test('POST /api/codex-watch: codex_thread 없이 붙은 Codex 대화가 꼭 하나면 그 MCP 연결에 watcher 를 잇고, watcher 는 그 대화가 일하는 작업을 따른다. 없거나 여럿이면 짐작하지 않는다(rawdev 2026-12-09)', { timeout: 90_000 }, async () => {
  const data = tmp();
  const T = '00000000-0000-4000-8000-0000000000e1';
  const OTHER = '00000000-0000-4000-8000-0000000000e2';
  const stop = new AbortController();
  const sent: BridgeNotice[] = [];
  const logs: string[] = [];
  let watcher = null as Promise<unknown> | null;
  // Codex 의 셸에서 켠 aic watch 가 코어에 부탁하면 코어가 켜는 watcher 를 이 프로세스 안에서 돌린다. T 만 켜고 다른 번호는 켠 것으로만 답한다
  const core = await fakeCore((thread) => {
    if (thread === T) {
      const first = watcher === null;
      watcher ??= runCodexWatch({ url: core.url, key: core.ai, data, thread, signal: stop.signal, log: (l) => { logs.push(l); }, send: async (w, delivery) => { delivery.markPending(); sent.push(w); } });
      return first ? { started: true, ready: true } : { started: false, already: true, ready: true };
    }
    return { started: true, ready: true };
  });
  const clients: Array<{ client: Client; transport: StreamableHTTPClientTransport }> = [];
  const connect = async (name: string) => {
    const client = new Client({ name, version: '0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${core.ai}` } } });
    await client.connect(transport);
    clients.push({ client, transport });
    return { client, transport };
  };
  const call = async (c: Client, tool: string, args: Record<string, unknown>) => JSON.parse(((await c.callTool({ name: tool, arguments: args })) as { content: Array<{ text: string }> }).content[0].text);
  const asPerson = async (p: string, body?: unknown) =>
    (await fetch(`${core.url}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${core.human}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json();
  const ask = async (thread: string) => (await (await fetch(`${core.url}/api/codex-watch`, { method: 'POST', headers: { authorization: `Bearer ${core.ai}`, 'content-type': 'application/json' }, body: JSON.stringify({ thread }) })).json()) as { link?: string };
  const focusOf = async (thread: string) => (await (await fetch(`${core.url}/api/watch-focus?thread=${thread}`, { headers: { authorization: `Bearer ${core.ai}` } })).json()) as { document: string | null; from: string | null };
  const screens: AbortController[] = [];
  const openScreen = async (doc: string) => {
    const ctl = new AbortController();
    const res = await fetch(`${core.url}/api/documents/${doc}/events`, { headers: { authorization: `Bearer ${core.human}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    await reader.read();
    void (async () => {
      for (;;) if ((await reader.read()).done) return;
    })().catch(() => undefined);
    screens.push(ctl);
  };
  const select = async (doc: string, said: string) => {
    const base = (await asPerson(`/api/documents/${doc}/instances`)).latest;
    const r = await asPerson(`/api/documents/${doc}/concept-selections`, { base, role: 'change', said, payload: { format: 'test/1' }, records: [] });
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.selection as string;
  };
  const waitFor = async (fn: () => boolean, what: string) => {
    for (let i = 0; i < 200 && !fn(); i++) await sleep(50);
    assert.ok(fn(), `${what}: ${JSON.stringify(logs)}`);
  };
  try {
    const A = (await asPerson('/api/documents', { title: 'Codex 의 작업', plugin: story.manifest.id })).documentId as string;
    // 연결이 없으면 none, codex_thread 가 없는 Codex 대화가 둘이면 several 이고 어느 쪽에도 잇지 않는다. Codex 가 아닌 대화는 세지 않는다
    assert.equal((await ask(OTHER)).link, 'none');
    const codex = await connect('codex-mcp-client');
    const second = await connect('codex-mcp-client');
    const claude = await connect('claude-code');
    assert.equal((await ask(OTHER)).link, 'several');
    await second.transport.terminateSession();
    await second.client.close();
    // Codex 대화가 codex_thread 없이 A 에서 일한다. Codex 의 셸에서 켠 watcher 를 그 연결에 이으면 바로 A 를 따른다
    await codex.client.callTool({ name: 'read_concept', arguments: { document: A } });
    assert.equal((await ask(T)).link, 'linked');
    assert.deepEqual(await focusOf(T), { ok: true, document: A, from: 'ai' });
    await waitFor(() => logs.some((l) => l.includes(`is working in work ${A}. Watching that work.`)), 'A 를 따름');
    assert.equal((await ask(T)).link, 'known', '이미 이은 대화 번호다');
    // 이은 뒤의 start_work 는 codex_thread 가 없어도 그 대화 번호로 watcher 의 상태를 알린다
    const again = await call(codex.client, 'start_work', { client: 'codex' });
    assert.deepEqual([again.wake.how, again.wake.ready], ['codex_watch', true], JSON.stringify(again.wake));

    // Claude 가 새 작업 B 를 만들고 화면이 B 를 열어도 Codex 의 watcher 는 A 에 머문다. B 의 선택과 Claude 의 시작 결과로 깨지 않는다
    const opened = await call(claude.client, 'create_document', { title: 'Claude 의 작업', plugin: story.manifest.id });
    const B = (await choose(core.url, core.human, opened)).documentId;
    await openScreen(B);
    const sb = await select(B, 'B 를 고쳐');
    const sa = await select(A, 'A 를 고쳐');
    await waitFor(() => sent.some((x) => x.document === A && x.id === sa), 'A 의 선택');
    assert.ok(!sent.some((x) => x.document === B || x.id === opened.start), JSON.stringify(sent));
    assert.ok(!logs.some((l) => l.includes(B)), JSON.stringify(logs));
    await codex.client.callTool({ name: 'read_selection', arguments: { document: A, selection: sa } });
    // Codex 가 B 의 도구를 부르면 B 로 옮긴다
    await codex.client.callTool({ name: 'read_concept', arguments: { document: B } });
    await waitFor(() => logs.some((l) => l.includes(`is working in work ${B}. Watching that work.`)), 'B 로 옮김');
    await waitFor(() => sent.some((x) => x.document === B && x.id === sb), '옮긴 뒤 B 의 선택');
  } finally {
    stop.abort();
    await watcher?.catch(() => undefined);
    for (const s of screens) s.abort();
    for (const c of clients) await c.client.close().catch(() => undefined);
    await core.close();
  }
});

test('askCoreForCodexWatch: 코어가 watcher 를 그 대화에 이었는지에 따라 마지막 줄이 다르다(rawdev 2026-12-09)', async () => {
  const answer = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const last = async (link?: string) => (await askCoreForCodexWatch({ url: 'http://127.0.0.1:9', key: 'k', thread: THREAD, fetch: answer({ ok: true, started: true, ready: true, ...(link ? { link } : {}) }) })).lines.at(-1);
  assert.equal(await last('linked'), 'AIC linked this watcher to the AIC connection of this conversation, so it follows the work you call tools on. If you call start_work again, pass codex_thread set to CODEX_THREAD_ID.');
  assert.equal(await last('known'), 'The watcher follows the work you call tools on.');
  assert.equal(await last('several'), 'Several Codex conversations are connected to AIC without codex_thread, so AIC cannot tell which one is this. Call start_work with codex_thread set to CODEX_THREAD_ID, so that the watcher follows the work you call tools on.');
  for (const link of ['none', undefined]) {
    assert.equal(await last(link), 'If you have not done it yet, call start_work with codex_thread set to CODEX_THREAD_ID, so that the watcher follows the work you call tools on.', String(link));
  }
});

test('askCoreForCodexWatch: 키를 받지 않은 코어와 옛 코어도 무엇이 안 됐는지와 차례로 할 일을 준다', async () => {
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const next = codexShellNextSteps(THREAD, 'win32');
  const refused = await askCoreForCodexWatch({ url: 'http://127.0.0.1:9', key: 'k', thread: THREAD, platform: 'win32', fetch: answer(401, { error: 'A connection ID is required' }) });
  assert.deepEqual(refused, { code: 1, lines: ['This is Codex, so aic watch does not wait here. AIC at http://127.0.0.1:9 did not accept the request (A connection ID is required).', next] });
  const old = await askCoreForCodexWatch({ url: 'http://127.0.0.1:9', key: 'k', thread: THREAD, platform: 'win32', fetch: answer(404, { error: 'Not found' }) });
  assert.equal(old.code, 1);
  assert.match(old.lines[0], /The running core is older/);
  assert.equal(old.lines[1], next);
});

test('Codex 의 샌드박스 계정: --check-codex 와 다른 옵션은 Codex 를 부르지 않고 차례로 할 일과 함께 멈추고, --thread 만 준 것은 사람의 계정으로 도는 코어에 맡긴다', { timeout: 180_000 }, async () => {
  const dir = tmp();
  const codex = fakeCodex(path.join(dir, 'codex'), THREAD);
  const data = path.join(dir, 'data');
  const calls: string[] = [];
  const core = await fakeCore((thread) => {
    calls.push(thread);
    return { started: true, ready: false, note: 'Checking the Codex connection.' };
  });
  try {
    const env = { USERPROFILE: path.join(dir, 'CodexSandboxOffline'), AIC_CODEX_BIN: codex.executable, CODEX_THREAD_ID: THREAD, AIC_URL: core.url, AIC_KEY: core.ai };
    const head = "This ran inside Codex's sandbox (Windows account CodexSandboxOffline), which cannot reach the Codex shared server of the person's account or write the AIC data folder, so";
    const next = codexShellNextSteps(THREAD, process.platform);

    const check = await aic(['watch', '--check-codex', '--data', data], env);
    assert.equal(check.code, 1);
    assert.deepEqual(lines(check.stderr), [`${head} nothing was checked.`, next]);
    for (const args of [['--thread', THREAD, '--remote', 'ws://127.0.0.1:9'], ['--thread', THREAD, '--document', 'doc-1'], ['--thread', THREAD, '--retry-pending']]) {
      const r = await aic(['watch', ...args, '--data', data], env);
      assert.equal(r.code, 1, args.join(' '));
      assert.deepEqual(lines(r.stderr), [`${head} no watcher was started.`, next], args.join(' '));
    }
    assert.deepEqual(codex.called(), [], '샌드박스 계정으로는 Codex 를 부르지 않는다(그 계정의 집 폴더에서 소켓을 찾는다)');
    assert.deepEqual(calls, []);

    const handed = await aic(['watch', '--thread', THREAD, '--data', data], env);
    assert.equal(handed.code, 0, handed.stderr);
    assert.equal(lines(handed.stdout)[0], 'This is Codex. Asked AIC to wake this conversation through the Codex shared server; you do not need to run aic watch.');
    assert.deepEqual(calls, [THREAD]);
    assert.deepEqual(codex.called(), []);
    assert.equal(fs.existsSync(path.join(data, 'codex-watch.sqlite')), false, '샌드박스에서는 watcher 의 기록을 만들지 않는다');
  } finally {
    await core.close();
  }
});

test('Codex 의 셸에서 AI 가 aic watch --thread 를 직접 켰는데 Codex 의 소켓에 닿지 못하면(샌드박스 계정으로 보이지 않을 때), 실패 뒤에 차례로 할 일을 붙인다', { timeout: 120_000 }, async () => {
  const dir = tmp();
  // 공유 서버를 켠 적이 없는 가짜 Codex: proxy 는 소켓 연결 거절로 끝난다(rawdev 가 본 os error 10061)
  const codex = fakeCodex(path.join(dir, 'codex'), THREAD);
  const core = await fakeCore();
  try {
    const r = await aic(['watch', '--thread', THREAD, '--document', 'doc-1', '--data', path.join(dir, 'data')], { CODEX_THREAD_ID: THREAD, AIC_CODEX_BIN: codex.executable, AIC_URL: core.url, AIC_KEY: core.ai });
    assert.equal(r.code, 1, r.stdout);
    assert.ok(codex.called().some((line) => line === 'app-server proxy'), '샌드박스 계정이 아니므로 Codex 를 불러 보았다');
    const said = lines(r.stderr);
    assert.match(said[0], /^Codex connection was not verified; no notification was sent\./);
    assert.equal(said.at(-1), codexShellNextSteps(THREAD, process.platform));
    // 사람이 PowerShell 에서 켠 것(CODEX_THREAD_ID 없음)에는 붙이지 않는다
    const person = await aic(['watch', '--thread', THREAD, '--document', 'doc-1', '--data', path.join(dir, 'data')], { AIC_CODEX_BIN: codex.executable, AIC_URL: core.url, AIC_KEY: core.ai });
    assert.equal(person.code, 1);
    assert.ok(!person.stderr.includes('Do not run aic watch yourself'), person.stderr);
  } finally {
    await core.close();
  }
});

test('데이터 폴더에 쓰지 못하면 aic start, aic open, aic bridge 가 저장소를 열기 전에 한 문단으로 멈춘다. 샌드박스면 밖에서 켜는 방법과 그 뒤에 할 일이다', { timeout: 180_000 }, async () => {
  const dir = tmp();
  // 파일을 데이터 폴더로 주면 그 아래에 아무것도 만들 수 없다
  const file = path.join(dir, 'not-a-folder');
  fs.writeFileSync(file, '');
  const general = `AIC did not start: this program cannot create files in the data folder ${file} (`;
  for (const args of [['start'], ['open', '--print'], ['bridge']]) {
    const r = await aic([...args, '--data', file, '--port', '0']);
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout} ${r.stderr}`);
    assert.ok(r.stderr.includes(general), `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /then start AIC again\./);
  }
  const sandbox = await aic(['bridge', '--data', file, '--port', '0'], { USERPROFILE: path.join(dir, 'CodexSandboxOnline') });
  assert.equal(sandbox.code, 1);
  assert.ok(sandbox.stderr.includes(`AIC did not start: this runs inside Codex's sandbox (it runs commands as the Windows account CodexSandboxOnline), which can only read the AIC data folder ${file} (`), sandbox.stderr);
  assert.match(sandbox.stderr, /Ask the person to run aic open \(or aic start --background\) (in PowerShell from the Start menu|in a terminal outside Codex), or run it outside the sandbox through Codex's approval \(the person approves it\), then call start_work again\./);
  assert.match(sandbox.stderr, /Do not work around the sandbox/);
  assert.deepEqual(fs.readdirSync(dir), ['not-a-folder'], '아무것도 만들지 않았다');
});

test('코어가 켠 Codex 공유 서버가 멈추면 watcher 는 알리기 전에 공유 서버를 한 번 다시 켜고 다시 붙는다. 다시 실패하면 다음 할 일과 함께 알린다(rawdev 2026-12-08)', { timeout: 240_000 }, async () => {
  const dir = tmp();
  const known = '00000000-0000-4000-8000-0000000000f1';
  const unknown = '00000000-0000-4000-8000-0000000000f2';
  const third = '00000000-0000-4000-8000-0000000000f3';
  const codex = fakeCodex(path.join(dir, 'codex'), known);
  const data = path.join(dir, 'data');
  const before = { bin: process.env.AIC_CODEX_BIN, off: process.env.AIC_NO_CODEX_SERVER };
  process.env.AIC_CODEX_BIN = codex.executable;
  delete process.env.AIC_NO_CODEX_SERVER;
  const logged: string[] = [];
  const started = await startHere({ layout: l, port: 0, data, codexServer: true, log: (line) => logged.push(line) });
  const state = async (thread: string): Promise<CodexWatchState | undefined> => {
    const r = (await (await fetch(`${started.core.url}/api/start-guide`, { headers: { authorization: `Bearer ${started.core.keys.human}` } })).json()) as { codexWatches: CodexWatchState[] };
    return r.codexWatches.find((w) => w.thread === thread);
  };
  const until = async (fn: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 600; i++) {
      if (await fn()) return;
      await sleep(100);
    }
    assert.fail(`기다리다 끝남: ${what}\n${logged.join('\n')}`);
  };
  const ask = async (thread: string) =>
    (await (await fetch(`${started.core.url}/api/codex-watch`, { method: 'POST', headers: { authorization: `Bearer ${started.core.keys.ai}`, 'content-type': 'application/json' }, body: JSON.stringify({ thread }) })).json()) as { ok: boolean; started?: boolean; note?: string };
  try {
    assert.equal(codex.count(), 1, 'aic start 가 공유 서버를 켰다');
    await killServer(codex.pid());

    // 1. 공유 서버가 멈췄다: watcher 가 소켓에 닿지 못하면 코어가 공유 서버를 다시 켜고 watcher 를 한 번 더 켠다
    assert.equal((await ask(known)).started, true);
    await until(async () => (await state(known))?.status === 'ready', '다시 켠 공유 서버로 붙음');
    assert.equal(codex.count(), 2, '공유 서버를 한 번 다시 켰다');
    assert.ok(logged.some((line) => line.includes(`Codex watch ${known}: connecting: The Codex connection failed. AIC is checking the Codex shared server and will try once more.`)), logged.join('\n'));

    // 2. 공유 서버는 살아 있는데 다시 실패한다(이 서버가 모르는 대화): 공유 서버를 새로 켜지 않고, 실패를 다음 할 일과 함께 알린다
    await ask(unknown);
    await until(async () => (await state(unknown))?.status === 'failed', '두 번째 실패');
    const failed = (await state(unknown))!;
    assert.match(failed.note, /The selected server did not return this conversation/);
    assert.ok(failed.note.endsWith(codexWatchNextStep(unknown)), failed.note);
    assert.equal(codex.count(), 2);
    assert.equal(logged.filter((line) => line.startsWith(`Codex watch ${unknown}: connecting: The Codex connection failed.`)).length, 1, '다시 켜기는 한 번이다');
    // 실패한 뒤의 start_work(여기서는 같은 일을 하는 요청)는 다시 켜면서 앞의 실패와 다음 할 일을 함께 준다. 실패한 자식이 실제로 끝나기 전에는
    // 이미 켜져 있다고 답하므로 끝날 때까지 다시 묻는다
    let retried: Awaited<ReturnType<typeof ask>> = { ok: false };
    await until(async () => (retried = await ask(unknown)).started === true, '실패한 watcher 가 끝남');
    assert.match(retried.note!, /The previous watcher ended \(failed\): .*did not return this conversation/s);
    assert.ok(retried.note!.includes(codexWatchNextStep(unknown)), retried.note);
    // 다시 켠 것도 한 번 더 해 보고 실패한다. 그 일이 다 끝난 뒤에 다음으로 간다(뒤에서 공유 서버를 켜면 아래의 점검이 흔들린다)
    await until(async () => (await state(unknown))?.status === 'failed', '다시 켠 watcher 의 실패');

    // 3. 공유 서버를 다시 켜지 못한다: 무엇을 해 보았는지와 AIC 를 다시 켜는 방법을 알린다
    await killServer(codex.pid());
    fs.writeFileSync(codex.broken, '');
    await ask(third);
    await until(async () => (await state(third))?.status === 'failed', '공유 서버를 켜지 못함');
    const down = (await state(third))!;
    assert.match(down.note, /^The Codex shared server is not running and AIC could not start it: could not open the control socket/);
    assert.ok(down.note.includes('Restart AIC (aic stop, then aic open'), down.note);
    assert.ok(down.note.endsWith('then call start_work again with codex_thread. Until then, the AI reads what the person sends from the screen with read_selection when the person says so.'), down.note);
    fs.rmSync(codex.broken);

    // 4. 사람이(또는 허락받은 명령이) 돌린 점검: 공유 서버가 답하지 않으면 이 데이터 폴더의 코어에 켜 달라고 한 뒤 다시 점검한다
    const launches = codex.count();
    const check = await aic(['watch', '--check-codex', '--thread', known, '--data', data], { AIC_CODEX_BIN: codex.executable });
    assert.equal(check.code, 0, `${check.stdout}\n${check.stderr}`);
    assert.deepEqual(lines(check.stdout).slice(0, 2), ['AIC checked the Codex shared server: Started by AIC. Live delivery is checked separately.', 'Codex shared server: reachable.']);
    assert.match(check.stdout, new RegExp(`Conversation ${known}: loaded on this server\\.`));
    assert.equal(codex.count(), launches + 1);

    // 5. 이 데이터 폴더로 켠 코어가 없으면 aic open 으로 켜라고 한다
    await killServer(codex.pid());
    const alone = await aic(['watch', '--check-codex', '--thread', known, '--data', path.join(dir, 'empty')], { AIC_CODEX_BIN: codex.executable });
    assert.equal(alone.code, 1);
    const said = lines(alone.stderr);
    assert.match(said[0], /^Codex connection was not verified; no notification was sent\./);
    assert.match(said[1], /^The Codex shared server did not answer, and no AIC core is running for this data folder to start it\. Start AIC with aic open (in PowerShell from the Start menu|in a terminal outside Codex), then run this check again\.$/);
  } finally {
    await started.stop();
    if (before.bin === undefined) delete process.env.AIC_CODEX_BIN;
    else process.env.AIC_CODEX_BIN = before.bin;
    if (before.off !== undefined) process.env.AIC_NO_CODEX_SERVER = before.off;
  }
});

test('askCoreToEnsureCodexServer: 옛 코어, 키를 받지 않음, 공유 서버를 켜지 못함, 켬', async () => {
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const o = { url: 'http://127.0.0.1:9', key: 'k', platform: 'win32' as const };
  assert.deepEqual(await askCoreToEnsureCodexServer({ ...o, url: null }), {
    ready: false,
    line: 'The Codex shared server did not answer, and no AIC core is running for this data folder to start it. Start AIC with aic open in PowerShell from the Start menu, then run this check again.',
  });
  assert.deepEqual(await askCoreToEnsureCodexServer({ ...o, fetch: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch }), await askCoreToEnsureCodexServer({ ...o, key: null }));
  assert.match((await askCoreToEnsureCodexServer({ ...o, fetch: answer(404, { error: 'This core does not manage a Codex shared server' }) })).line, /cannot start the Codex shared server on request .* Restart AIC \(aic stop, then aic open in PowerShell from the Start menu\), then run this check again\.$/);
  assert.match((await askCoreToEnsureCodexServer({ ...o, fetch: answer(403, { error: "The person's connection ID is required" }) })).line, /^AIC did not start the Codex shared server \(The person's connection ID is required\)\. Restart AIC/);
  assert.deepEqual(await askCoreToEnsureCodexServer({ ...o, fetch: answer(200, { ok: true, status: 'failed', note: 'Could not run Codex (ENOENT). AIC remains available; no notification was queued.' }) }), {
    ready: false,
    line: codexServerDownText('Could not run Codex (ENOENT). AIC remains available; no notification was queued.', 'win32'),
  });
  assert.deepEqual(await askCoreToEnsureCodexServer({ ...o, fetch: answer(200, { ok: true, status: 'ready', note: 'Using the existing server. Live delivery is checked separately.' }) }), {
    ready: true,
    line: 'AIC checked the Codex shared server: Using the existing server. Live delivery is checked separately.',
  });
});
