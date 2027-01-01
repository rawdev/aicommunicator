// 토론의 백그라운드 참가자를 켜는 일(background-ai.ts)의 시험. 실제 claude 는 부르지 않는다. 임시 폴더에 쓴 가짜 프로그램을 AIC_CLAUDE_BIN 으로 준다. 감독 프로세스(aic
// background-run)와 aic bridge --run 은 실제 것이다. 언제 켜고 끄는지는 packages/core/src/turns/background.test.ts 가, 막기는 tests/e2e/turns-background.test.ts 가 본다.
// Codex 에만 있는 것은 background-codex.test.ts 에 있다. 여기서는 이 컴퓨터의 실제 codex 를 부르지 않게 AIC_CODEX_BIN 에 없는 파일을 준다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { secretGlobs, secretName } from '../../core/src/files/secret-names.ts';
import type { BackgroundEnd, BackgroundStart } from '../../core/src/turns/background.ts';
import { RUN_TOOLS } from '../../core/src/turns/background-text.ts';
import { choose } from '../../../tests/e2e/start-helper.ts';
import { startHere } from './app.ts';
import { backgroundRunner, claudeArgs, claudeEnv, emptyFolder, readAuth, resolveClaude, RunOutput } from './background-ai.ts';
import { layout } from './paths.ts';

const l = layout();
const tmp = (name = 'aic-background-ai-') => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const remove = (dir: string) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: string, ok: () => Promise<boolean> | boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(what);
};

/** 가짜 claude. 할 일은 옆의 behave.json 에서 읽고, 받은 것을 calls.jsonl 에 적는다. 환경은 걸러지므로 환경으로 시키지 않는다. */
const FAKE = `
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const here = import.meta.dirname;
const argv = process.argv.slice(2);
const { auth, mode } = JSON.parse(fs.readFileSync(path.join(here, 'behave.json'), 'utf8'));
const note = (v) => fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify(v) + '\\n');
const say = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
if (argv[0] === 'auth') {
  note({ auth: argv, env: process.env, cwd: process.cwd() });
  console.log(JSON.stringify(auth, null, 2));
  process.exit(auth.loggedIn ? 0 : 1);
}
const of = (name) => argv[argv.indexOf(name) + 1];
let prompt = '';
for await (const c of process.stdin) prompt += c;
const files = { mcp: fs.readFileSync(of('--mcp-config'), 'utf8'), settings: fs.readFileSync(of('--settings'), 'utf8') };
const child = mode === 'hang' ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }) : null;
note({ run: argv, env: process.env, cwd: process.cwd(), prompt, files, pid: process.pid, child: child?.pid });
say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'aic', status: mode === 'notools' ? 'failed' : 'connected' }] });
if (mode === 'hang') await new Promise(() => setInterval(() => {}, 1000));
if (mode === 'limit') { say({ type: 'assistant', error: 'rate_limit' }); say({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit \\u00b7 resets 3pm " + process.env.AIC_KEY }); process.exitCode = 1; }
else if (mode === 'login') { say({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in \\u00b7 Please run /login' }); process.exitCode = 1; }
else if (mode === 'crash') { console.error('first line\\nthe last\\u0007line'); process.exitCode = 3; }
else {
  if (mode === 'big') for (let i = 0; i < 60; i += 1) await new Promise((r) => process.stdout.write(JSON.stringify({ type: 'user', text: 'x'.repeat(i === 5 ? 6e6 : 2e5) }) + '\\n', r));
  if (mode === 'answer') {
    const { Client } = await import(${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))});
    const { StdioClientTransport } = await import(${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/stdio.js'))});
    const s = JSON.parse(files.mcp).mcpServers.aic;
    const env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, v.replace(/\\$\\{(\\w+)\\}/g, (_, n) => process.env[n])]));
    const client = new Client({ name: 'claude-code', version: '1' });
    await client.connect(new StdioClientTransport({ command: s.command, args: s.args, env, stderr: 'ignore' }));
    const call = async (name, a = {}) => (await client.callTool({ name, arguments: a })).content.map((c) => c.text ?? '').join('');
    const base = /base_revision for your text: (\\S+?)\\./.exec(await call('read_changes'))[1];
    const tools = (await client.listTools()).tools.map((t) => t.name);
    const out = await call('apply_operation', { request_id: 'bg-' + process.pid, base_revision: base, steps: [{ op: 'log.add', input: { title: 'answer', decided: 'text' } }], turn: { do: 'answer', agree: true } });
    note({ tools, out });
    await client.close();
  }
  say({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
}
`;
const AUTH = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'person@example.com', orgId: 'org-1', subscriptionType: 'max' };

function fake(t: TestContext, mode = 'done') {
  const dir = tmp();
  const bin = path.join(dir, 'claude.mjs');
  fs.writeFileSync(bin, FAKE);
  const behave = (more: Record<string, unknown>) => fs.writeFileSync(path.join(dir, 'behave.json'), JSON.stringify({ auth: AUTH, mode, ...more }));
  behave({});
  const calls = (): any[] => {
    const file = path.join(dir, 'calls.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((x) => JSON.parse(x)) : [];
  };
  const env = { ...process.env, AIC_CLAUDE_BIN: bin, AIC_CODEX_BIN: path.join(dir, 'no-codex.exe'), ANTHROPIC_API_KEY: 'bad', claude_code_x: 'bad', OPENAI_API_KEY: 'bad', CODEX_HOME: 'bad', AIC_HOME: 'bad', AI_AGENT: 'bad', CLAUDE_CONFIG_DIR: path.join(dir, 'config'), KEPT: 'yes' };
  const running = () => calls().filter((c) => c.run);
  t.after(() => {
    for (const c of running()) for (const pid of [c.pid, c.child]) if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    remove(dir);
  });
  return { dir, bin, env, behave, calls, running };
}
const ticket = () => randomBytes(32).toString('hex');
const accountOf = (auth: object) => readAuth(JSON.stringify(auth)).account;
const job = (more: Partial<BackgroundStart> = {}): BackgroundStart => ({ id: randomUUID(), engine: 'claude', url: 'http://127.0.0.1:9/mcp', ticket: ticket(), prompt: '한 줄\nsecond "line"', model: null, effort: null, folder: null, account: accountOf(AUTH), ...more });
const once = (runner: ReturnType<typeof backgroundRunner>, start: BackgroundStart) => new Promise<BackgroundEnd>((r) => runner.start(start, r));

test('Claude Code에 허락한 웹 도구만 제공하고 미리 허락한다. 기본 파일 도구와 명령은 열지 않는다', () => {
  for (const webSearch of [false, true]) for (const webFetch of [false, true]) {
    const policy = { kind: 'task' as const, webSearch, webFetch, files: true };
    const args = claudeArgs({ policy, mcp: 'mcp', settings: 'settings', model: null, effort: null });
    const after = (name: string) => args[args.indexOf(name) + 1];
    const web = [webSearch && 'WebSearch', webFetch && 'WebFetch'].filter(Boolean);
    assert.equal(after('--tools'), web.join(','));
    assert.equal(after('--allowedTools'), ['mcp__aic__submit_result', 'mcp__aic__list_files', 'mcp__aic__read_file', 'mcp__aic__search_files', ...web].join(','));
    assert.equal(after('--permission-mode'), 'dontAsk');
  }
});

test('명령, 환경, 표준 입력, 파일을 정한 대로 주고, 표는 명령줄과 파일에 없고, 끝나면 임시 폴더를 지운다', { timeout: 60_000 }, async (t) => {
  const f = fake(t);
  const folder = tmp();
  t.after(() => remove(folder));
  const runner = backgroundRunner({ layout: l, env: f.env });
  const [a, b] = [job({ folder, policy: { kind: 'discussion', webSearch: true, webFetch: false, files: true } }), job({ model: 'sonnet', effort: 'xhigh' })];
  assert.deepEqual(await Promise.all([once(runner, a), once(runner, b)]), Array(2).fill({ cause: null, note: '' }));
  const runs = f.running();
  assert.equal(runs.length, 2);
  for (const start of [a, b]) {
    const run = runs.find((r) => r.env.AIC_KEY === start.ticket);
    const at = (name: string) => run.run[run.run.indexOf(name) + 1];
    assert.equal(run.prompt, start.prompt);
    const [mcp, settings] = [at('--mcp-config'), at('--settings')];
    assert.deepEqual(run.run, ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--max-turns', '60', '--mcp-config', mcp, '--strict-mcp-config', '--setting-sources', '', '--settings', settings, '--tools', start.folder ? 'WebSearch' : '', '--allowedTools', [...RUN_TOOLS, ...(start.folder ? ['list_files', 'read_file', 'search_files'] : [])].map((x) => `mcp__aic__${x}`).concat(start.folder ? ['WebSearch'] : []).join(','), '--permission-mode', 'dontAsk', ...(start.model ? ['--model', 'sonnet', '--effort', 'xhigh'] : [])]);
    assert.ok(!JSON.stringify([run.run, run.files]).includes(start.ticket));
    assert.deepEqual(JSON.parse(run.files.mcp).mcpServers.aic.env, { AIC_URL: '${AIC_URL}', AIC_KEY: '${AIC_KEY}' });
    assert.deepEqual(JSON.parse(run.files.mcp).mcpServers.aic.args.slice(-2), ['bridge', '--run']);
    for (const name of ['.env', '.mcp.json', '.credentials.json', 'auth.json']) assert.ok(JSON.parse(run.files.settings).permissions.deny.includes(`Read(**/${name})`), name);
    assert.equal(run.env.AIC_URL, start.url);
    assert.ok(!fs.existsSync(path.dirname(mcp)), '임시 폴더를 지운다');
    assert.match(path.basename(run.cwd), /^aic-background-empty-/);
    assert.notEqual(run.cwd, folder);
  }
  for (const c of f.calls()) {
    assert.ok(!Object.values(c.env).includes('bad'), '계정과 접속 구분자의 환경을 뺀다');
    assert.equal(c.env.KEPT, 'yes');
    assert.equal(c.env.CLAUDE_CONFIG_DIR, f.env.CLAUDE_CONFIG_DIR);
    assert.equal(c.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  }
});

test('끝난 까닭: 한도, 로그인, 오류로 끝난 것, 도구가 켜지지 않은 것, 큰 출력. 표는 글에 넣지 않는다', { timeout: 90_000 }, async (t) => {
  const ends = await Promise.all(
    ['limit', 'login', 'crash', 'notools', 'big'].map((mode) => once(backgroundRunner({ layout: l, env: fake(t, mode).env }), job())),
  );
  assert.deepEqual(ends.map((e) => e.cause), ['limit', 'login', 'other', 'other', null]);
  assert.equal(ends[0].note, "You've hit your session limit · resets 3pm ");
  assert.match(ends[1].note, /Not logged in/);
  assert.equal(ends[2].note, 'the last line');
  assert.match(ends[3].note, /AIC tools/);
});

test('켜기 전에 본다: 프로그램이 없거나, 로그인하지 않았거나, 계정이 바뀌었거나, 폴더가 없으면 실행하지 않는다', { timeout: 60_000 }, async (t) => {
  const f = fake(t);
  const none = backgroundRunner({ layout: l, env: { ...f.env, AIC_CLAUDE_BIN: path.join(f.dir, 'none.exe') } });
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const models = [{ id: 'fable', name: 'Fable', efforts }, { id: 'opus', name: 'Opus', efforts }, { id: 'sonnet', name: 'Sonnet', efforts }, { id: 'haiku', name: 'Haiku', efforts }];
  const missing = { ready: false, why: 'missing', pays: 'unknown', account: null };
  assert.deepEqual([await none.status('claude'), await none.status('codex')], [{ engine: 'claude', app: 'Claude Code', readsFiles: true, models, ...missing }, { engine: 'codex', app: 'Codex', readsFiles: true, models: [], ...missing }]);
  assert.equal((await once(none, job())).cause, 'missing');
  let clock = 0;
  const runner = backgroundRunner({ layout: l, env: f.env, now: () => clock });
  const gone = await once(runner, job({ policy: { kind: 'discussion', webSearch: false, webFetch: false, files: true }, folder: path.join(f.dir, 'gone') }));
  assert.equal(gone.cause, 'permission');
  assert.match(gone.note, /folder/);
  // 시작한 뒤에 폴더가 다른 곳으로 이어지는 링크로 바뀌었다
  const [moved, other] = [path.join(f.dir, 'proj'), path.join(f.dir, 'other')];
  fs.mkdirSync(other);
  fs.symlinkSync(other, moved, 'junction');
  assert.match((await once(runner, job({ policy: { kind: 'discussion', webSearch: false, webFetch: false, files: true }, folder: moved }))).note, /leads to another place/);
  // 이메일과 조직이 없는 답에서도 구독에서 API 키로 바뀐 것을 안다
  const bare = { loggedIn: true, authMethod: 'claude.ai' };
  f.behave({ auth: { loggedIn: true, authMethod: 'api_key', apiKeySource: 'x' } });
  assert.equal((await once(runner, job({ account: accountOf(bare) }))).cause, 'account');
  f.behave({ auth: { ...AUTH, email: 'other@example.com' } });
  assert.equal((await once(runner, job())).cause, 'account');
  f.behave({ auth: { loggedIn: false, authMethod: 'none' } });
  assert.equal((await once(runner, job())).cause, 'login');
  assert.equal(f.running().length, 0);
  // 60초 기억하고 fresh 면 다시 본다
  f.behave({});
  const asked = () => f.calls().length;
  const before = asked();
  assert.equal((await runner.status('claude')).why, 'signed_out');
  assert.equal(asked(), before);
  assert.equal((await runner.status('claude', true)).ready, true);
  clock = 61_000;
  f.behave({ auth: 'nothing' });
  assert.equal((await runner.status('claude')).why, 'unchecked');
});

test('멈추면 프로그램과 그 아래의 프로세스가 모두 꺼지고 onEnd 를 한 번 부른다. stopAll 뒤에는 부르지도 켜지도 않는다', { timeout: 60_000 }, async (t) => {
  const f = fake(t, 'hang');
  const runner = backgroundRunner({ layout: l, env: f.env });
  const ends: BackgroundEnd[] = [];
  const [a, b, c] = [job(), job(), job()];
  runner.start(a, (e) => ends.push(e));
  await until('켜진다', () => f.running().length === 1);
  runner.stop(a.id);
  runner.stop(a.id);
  await until('끝난다', () => ends.length > 0);
  const [first] = f.running();
  await until('묶음이 꺼진다', () => !alive(first.pid) && !alive(first.child), 5000);
  assert.ok(!fs.existsSync(path.dirname(first.run[first.run.indexOf('--mcp-config') + 1])));
  runner.start(b, (e) => ends.push(e));
  await until('다시 켜진다', () => f.running().length === 2);
  runner.start(c, (e) => ends.push(e));
  await runner.stopAll();
  const second = f.running()[1];
  await until('묶음이 꺼진다', () => !alive(second.pid) && !alive(second.child), 5000);
  runner.start(job(), (e) => ends.push(e));
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(ends, [{ cause: null, note: '' }]);
  assert.equal(f.running().length, 2);
});

test('코어가 갑자기 죽어도 프로그램과 그 아래의 프로세스와 임시 폴더가 남지 않는다', { timeout: 60_000 }, async (t) => {
  const f = fake(t, 'hang');
  const script = path.join(f.dir, 'core.mts');
  const from = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  fs.writeFileSync(script, `import { backgroundRunner } from ${from('./background-ai.ts')};\nimport { layout } from ${from('./paths.ts')};\nbackgroundRunner({ layout: layout() }).start(${JSON.stringify(job())}, () => {});\nsetInterval(() => {}, 1000);\n`);
  const core = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), script], { env: f.env, stdio: 'ignore', windowsHide: true });
  t.after(() => core.kill('SIGKILL'));
  await until('켜진다', () => f.running().length === 1);
  const [run] = f.running();
  assert.ok(alive(run.pid) && alive(run.child));
  core.kill('SIGKILL');
  await until('묶음이 꺼진다', () => !alive(run.pid) && !alive(run.child), 10_000);
  await until('임시 폴더를 지운다', () => !fs.existsSync(path.dirname(run.run[run.run.indexOf('--mcp-config') + 1])), 5000);
});

test('aic start 로 켠 코어: 도는 중에 다시 켜면 앞의 실행을 끄고 이어 가고, bridge --run 으로 답을 저장한다', { timeout: 120_000 }, async (t) => {
  const f = fake(t, 'hang');
  const data = tmp();
  const kept = { ...process.env };
  delete process.env.AIC_NO_BACKGROUND;
  Object.assign(process.env, { AIC_CLAUDE_BIN: f.bin, AIC_CODEX_BIN: f.env.AIC_CODEX_BIN, AIC_NO_BROWSER: '1' });
  const app = await startHere({ layout: l, port: 0, data });
  const lead = new Client({ name: 'claude-code', version: '1' });
  const watching = new AbortController();
  t.after(async () => {
    watching.abort();
    await lead.close().catch(() => undefined);
    await app.stop();
    for (const name of ['AIC_NO_BACKGROUND', 'AIC_CLAUDE_BIN', 'AIC_CODEX_BIN', 'AIC_NO_BROWSER']) {
      if (kept[name] === undefined) delete process.env[name];
      else process.env[name] = kept[name];
    }
    remove(data);
  });
  const chat = randomUUID();
  await lead.connect(new StreamableHTTPClientTransport(new URL(`${app.core.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${app.core.keys.ai}`, 'x-aic-chat': chat } } }));
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await lead.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0].text);
  const api = async (p: string, body?: unknown) =>
    (await (await fetch(app.core.url + p, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${app.core.keys.human}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()) as any;
  const doc = (await choose(app.core.url, app.core.keys.human, await call('create_document', { title: '토론', plugin: 'aic.process-log' }))).documentId;
  const events = await fetch(`${app.core.url}/api/documents/${doc}/events?chat=${chat}`, { headers: { authorization: `Bearer ${app.core.keys.ai}` }, signal: watching.signal });
  void events.text().catch(() => undefined);
  const asked = await call('apply_operation', {
    document: doc, request_id: 'ask', base_revision: (await api(`/api/documents/${doc}/instances`)).latest, steps: [{ op: 'log.add', input: { title: '첫 글', decided: '글' } }],
    turn: { do: 'ask', topic: '주제', after: 'new', words: ['말씀'], members: ['검토'], rounds: 1, chats: [{ name: '검토', background: 'Claude Code' }] },
  });
  assert.equal(asked.turn?.state, 'waiting', JSON.stringify(asked));
  const turns = async () => (await api(`/api/documents/${doc}/turns`)).turns;
  await until('시작할 수 있다', async () => (await turns()).startable);
  const v = await turns();
  const begun = await api(`/api/documents/${doc}/turns`, { action: 'start', id: v.id, seen: v.seen, pays: v.background.pays, permissions: [{ role: v.members[0].background.role, allow: { webSearch: false, webFetch: false } }] });
  assert.equal(begun.turns?.state, 'running', JSON.stringify(begun));

  await until('켜진다', () => f.running().length === 1);
  f.behave({ mode: 'answer' });
  await app.restart();
  const [first] = f.running();
  await until('앞의 묶음이 꺼진다', () => !alive(first.pid) && !alive(first.child), 5000);
  await until('답을 저장한다', () => f.calls().some((c) => c.out), 30_000);
  const said = f.calls().find((c) => c.out);
  assert.deepEqual(said.tools.sort(), [...RUN_TOOLS].sort());
  assert.equal(JSON.parse(said.out).turn?.state, 'running', said.out);
  const [member] = (await turns()).members;
  assert.equal(member.background.state, 'idle', JSON.stringify(member));
  assert.equal(member.background.runs, 2);
  for (const file of fs.readdirSync(data).filter((x) => /\.(json|jsonl|log)$/.test(x))) {
    const text = fs.readFileSync(path.join(data, file), 'utf8');
    for (const run of f.running()) assert.ok(!text.includes(run.env.AIC_KEY), file);
    assert.ok(!text.includes(AUTH.email), file);
  }
});

test('aic bridge --run 은 주소와 표가 모두 있어야 하고, background-run 은 코어가 켠 것이 아니면 끝난다', { timeout: 60_000 }, async (t) => {
  const data = tmp();
  t.after(() => remove(data));
  fs.writeFileSync(path.join(data, 'keys.json'), JSON.stringify({ human: 'a'.repeat(64), ai: 'b'.repeat(64) }));
  const aic = (args: string[], env: Record<string, string>) => spawnSync(process.execPath, [...l.nodeArgs, ...args], { env: { ...process.env, AIC_URL: '', AIC_KEY: '', AIC_HOME: data, ...env }, encoding: 'utf8', input: '' });
  for (const env of [{ AIC_URL: 'http://127.0.0.1:9/mcp' }, { AIC_KEY: 'c'.repeat(64) }] as Record<string, string>[]) {
    const r = aic(['bridge', '--run'], env);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /needs both AIC_URL and AIC_KEY/);
    assert.ok(!/[bc]{64}/.test(r.stderr));
  }
  assert.deepEqual(fs.readdirSync(data), ['keys.json'], '코어를 켜지 않는다');

  // 대화창의 환경에서 켜져도 대화의 번호를 싣지 않는다
  const heads: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    heads.push(req.headers);
    res.writeHead(401).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const env = { ...process.env, AIC_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, AIC_KEY: 'c'.repeat(64), CLAUDE_CODE_SESSION_ID: randomUUID(), CODEX_THREAD_ID: randomUUID() } as Record<string, string>;
  await assert.rejects(new Client({ name: 'claude-code', version: '1' }).connect(new StdioClientTransport({ command: process.execPath, args: [...l.nodeArgs, 'bridge', '--run'], env, stderr: 'ignore' })));
  assert.equal(heads[0].authorization, `Bearer ${'c'.repeat(64)}`);
  assert.deepEqual(heads.flatMap((h) => Object.keys(h)).filter((h) => h.startsWith('x-')), []);

  const alone = aic(['background-run'], {});
  assert.equal(alone.status, 1);
  assert.match(alone.stderr, /started by AIC itself/);
  assert.doesNotMatch(aic(['help'], {}).stdout, /background-run|bridge --run/);
});

test('resolveClaude: 정한 차례로 찾고, 셸이 필요한 파일과 데스크톱 앱의 별명은 부르지 않는다', () => {
  const win = (files: string[], env: Record<string, string> = {}) => resolveClaude({ Path: 'C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps;.;"C:\\bin";C:\\npm', ...env }, 'win32', { node: 'node.exe', home: 'C:\\Users\\a', exists: (p) => files.includes(p) });
  const pkg = (dir: string) => `${dir}\\node_modules\\@anthropic-ai\\claude-code`;
  assert.equal(win(['C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\claude.exe']), null);
  assert.deepEqual(win(['C:\\bin\\claude.exe', 'C:\\Users\\a\\.local\\bin\\claude.exe']), { command: 'C:\\bin\\claude.exe', args: [] });
  assert.deepEqual(win(['C:\\Users\\a\\.local\\bin\\claude.exe', 'C:\\npm\\claude.cmd', `${pkg('C:\\npm')}\\cli.js`]), { command: 'C:\\Users\\a\\.local\\bin\\claude.exe', args: [] });
  assert.deepEqual(win(['C:\\npm\\claude.cmd', `${pkg('C:\\npm')}\\bin\\claude.exe`]), { command: `${pkg('C:\\npm')}\\bin\\claude.exe`, args: [] });
  const roaming = 'C:\\Users\\a\\AppData\\Roaming\\npm';
  assert.deepEqual(win([`${roaming}\\claude.cmd`, `${pkg(roaming)}\\cli.js`]), { command: 'node.exe', args: [`${pkg(roaming)}\\cli.js`] });
  assert.equal(win(['C:\\npm\\claude.cmd']), null);
  assert.equal(win(['C:\\bin\\claude.exe'], { AIC_CLAUDE_BIN: 'D:\\none.exe' }), null, '정해 준 것이 없으면 다른 것을 쓰지 않는다');
  assert.deepEqual(win([`${pkg('D:\\x')}\\cli.js`], { AIC_CLAUDE_BIN: 'D:\\x\\claude.cmd' }), { command: 'node.exe', args: [`${pkg('D:\\x')}\\cli.js`] });
  const mac = (files: string[]) => resolveClaude({ PATH: '/usr/bin:/bin' }, 'darwin', { home: '/Users/a', exists: (p) => files.includes(p) })?.command;
  assert.equal(mac(['/opt/homebrew/bin/claude', '/Users/a/.local/bin/claude']), '/Users/a/.local/bin/claude');
  assert.equal(mac(['/usr/local/bin/claude', '/opt/homebrew/bin/claude']), '/opt/homebrew/bin/claude');
  assert.equal(mac([]), undefined);
});

test('로그인의 답을 관대하게 읽고, 환경과 출력과 빈 폴더와 거절 규칙의 작은 경우', () => {
  const read = (v: unknown) => readAuth(JSON.stringify(v));
  assert.deepEqual({ ...readAuth(`warning\n${JSON.stringify(AUTH)}\n`), account: null }, { ready: true, why: null, pays: 'plan', account: null });
  assert.ok(!read(AUTH).account!.includes('person'));
  assert.equal(read({ loggedIn: true, authMethod: 'api_key', apiKeySource: 'helper' }).pays, 'key');
  assert.deepEqual({ ...read({ loggedIn: true, authMethod: 'third_party' }), account: null }, { ready: true, why: null, pays: 'unknown', account: null });
  assert.notEqual(read(AUTH).account, read({ ...AUTH, authMethod: 'api_key' }).account, '같은 사람이라도 값을 내는 방법이 바뀌면 다르다');
  for (const v of ['', 'null', '[]', '{"loggedIn":"yes"}']) assert.equal(readAuth(v).why, 'unchecked', v);

  assert.deepEqual(claudeEnv({ Anthropic_X: '1', aic_key: '1', PATH: 'p', Claude_Config_Dir: 'd' }, { AIC_KEY: 'k' }), { PATH: 'p', CLAUDE_CONFIG_DIR: 'd', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', AIC_KEY: 'k' });

  const end = (lines: unknown[], code = 0) => {
    const out = new RunOutput();
    const all = Buffer.from(lines.map((x) => JSON.stringify(x)).join('\n'));
    for (let i = 0; i < all.length; i += 7) out.push(all.subarray(i, i + 7));
    return out.end(code);
  };
  assert.deepEqual(end([{ type: 'assistant' }, { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['최대 횟수'] }], 1), { cause: 'other', note: '최대 횟수' });
  assert.equal(end([{ type: 'result', is_error: false, result: 'You hit your weekly limit' }]).cause, null, '오류가 아니면 AI 의 글로 까닭을 정하지 않는다');
  assert.deepEqual(end([{ type: 'result', is_error: false, permission_denials: [{ tool_name: 'WebFetch', tool_input: { url: 'private' } }] }]), { cause: 'permission', note: 'WebFetch' });
  assert.deepEqual(end([{ type: 'result', is_error: false, permission_denials: [] }]), { cause: null, note: '' });
  assert.match(end([], 9).note, /exit code 9/);

  const root = tmp();
  const first = emptyFolder(root);
  assert.equal(emptyFolder(root).dir, first.dir);
  fs.writeFileSync(path.join(first.dir, 'x'), '');
  const second = emptyFolder(root);
  assert.notEqual(second.dir, first.dir);
  second.remove();
  assert.deepEqual(fs.readdirSync(root), [path.basename(first.dir)]);
  remove(root);

  for (const g of secretGlobs()) assert.ok(secretName(g.replace('*', 'x')), g);
  for (const name of ['.env', '.env.local', '.mcp.json', '.credentials.json', '.git-credentials', 'keys.json', 'id_ed25519_sk', 'server.pem', 'a.key', 'b.pfx', 'c.p12']) assert.ok(secretGlobs().some((g) => (g.includes('*') ? name.startsWith(g.split('*')[0]) && name.endsWith(g.split('*')[1]) : g === name)), name);
});
