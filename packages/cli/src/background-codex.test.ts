// 토론의 백그라운드 참가자를 Codex 로 켜는 일(background-codex.ts)의 시험. 실제 codex 는 부르지 않는다. 임시 폴더에 쓴 가짜 프로그램을 AIC_CODEX_BIN 으로 준다. 감독
// 프로세스(aic background-run)와 도구를 확인하는 가짜 서버는 실제 것이다. 감독과 끄기의 나머지는 background-ai.test.ts 가 본다.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BackgroundEnd, BackgroundStart } from '../../core/src/turns/background.ts';
import { RUN_TOOLS } from '../../core/src/turns/background-text.ts';
import { backgroundRunner } from './background-ai.ts';
import { cleanCatalog, codexEnv, CodexOutput, findCodex, readCodexAccount, readCodexModels, ToolCheck, toml } from './background-codex.ts';
import { leaveOrKill } from './background-program.ts';
import { layout } from './paths.ts';

const l = layout();

/** 가짜 codex. 할 일은 옆의 behave.json 에서 읽고, 받은 것을 calls.jsonl 에 적는다. 환경은 걸러지므로 환경으로 시키지 않는다. */
const FAKE = `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { gzipSync } from 'node:zlib';
const here = import.meta.dirname;
const argv = process.argv.slice(2);
const b = JSON.parse(fs.readFileSync(path.join(here, 'behave.json'), 'utf8'));
const note = (v) => fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ ...v, argv, env: process.env, cwd: process.cwd(), pid: process.pid }) + '\\n');
const say = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
const forever = () => new Promise(() => setInterval(() => {}, 1000));
if (argv[0] === 'app-server') {
  note({ kind: 'look' });
  if (b.look === 'hang') await forever();
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') { say({ method: 'some/notice', params: {} }); say({ id, result: { userAgent: 'x' } }); }
    if (method === 'account/read') say({ id, result: { account: b.account, requiresOpenaiAuth: true } });
    if (method === 'config/read') say(b.config === null ? { id, error: { code: -32601, message: 'no such method' } } : { id, result: { config: b.config } });
    if (method === 'model/list') say({ id, result: params.cursor ? { data: b.models.slice(1), nextCursor: null } : { data: b.models.slice(0, 1), nextCursor: 'more' } });
  }
  process.exit(0);
}
if (argv[0] === '--version') {
  note({ kind: 'version' });
  if (b.version === null) process.exit(1);
  console.log(b.version);
  process.exit(0);
}
if (argv[0] === 'debug') {
  note({ kind: 'models' });
  if (b.catalog === null) { console.log('not json'); process.exit(0); }
  console.log(JSON.stringify(b.catalog));
  process.exit(0);
}
let prompt = '';
for await (const c of process.stdin) prompt += c;
const setting = (name) => argv.find((a) => a.startsWith(name + '='))?.slice(name.length + 1);
const catalog = JSON.parse(fs.readFileSync(JSON.parse(setting('model_catalog_json')), 'utf8'));
const openai = setting('openai_base_url') !== undefined;
const checking = openai || setting('model_provider') === '"aic_check"';
const login = path.join(process.env.CODEX_HOME, 'auth.json');
note({ kind: openai ? 'openai' : checking ? 'check' : 'run', prompt, catalog, ...(openai ? { login: JSON.parse(fs.readFileSync(login, 'utf8')) } : {}) });
if (checking) {
  if (b.check === 'hang') await forever();
  const url = openai ? JSON.parse(setting('openai_base_url')) : /base_url="([^"]+)"/.exec(setting('model_providers.aic_check'))[1];
  const { status } = await new Promise((r) => http.get(url + '/responses', { headers: { connection: 'Upgrade', upgrade: 'websocket' } }, (res) => { res.resume(); r({ status: res.statusCode }); }));
  if (status !== 426) throw new Error('no websocket');
  const inner = [...(b.inner ?? []), ...((openai ? b.byLogin : b.byHome) ?? [])];
  const input = [{ type: 'message', role: 'user' }];
  if (b.outer) input.unshift({ type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: b.outer.map((name) => ({ type: 'custom', name })) }] });
  const post = async () => {
    const body = JSON.stringify({ model: 'x', ...(b.tools ? { tools: b.tools } : {}), input });
    const res = await fetch(url + '/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: b.check === 'zip' ? gzipSync(body) : body });
    if (!res.ok) { say({ type: 'turn.failed', error: { message: await res.text() } }); process.exit(1); }
    return (await res.text()).split('\\n').filter((x) => x.startsWith('data: ')).map((x) => JSON.parse(x.slice(6))).find((e) => e.item).item;
  };
  const item = await post();
  if (item.type === 'custom_tool_call') {
    note({ kind: 'asked', item });
    input.push(item, { type: 'custom_tool_call_output', call_id: item.call_id, output: [{ type: 'input_text', text: 'Script completed\\nOutput:\\n' }, { type: 'input_text', text: b.inner ? JSON.stringify(inner) : 'ReferenceError' }] });
    await post();
  }
  say({ type: 'turn.completed' });
  process.exit(0);
}
if (b.mode === 'hang') await forever();
say({ type: 'thread.started' });
if (b.mode === 'fail') {
  say({ type: 'error', message: 'Reconnecting' });
  say({ type: 'turn.failed', error: { message: JSON.stringify({ status: 400, error: { message: "The model is gone " + process.env.AIC_KEY } }) } });
  process.exit(1);
}
say({ type: 'turn.completed', usage: {} });
`;
const MODELS = [
  { id: 'gpt-a', model: 'gpt-a', displayName: 'GPT-A', isDefault: true, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
  { id: 'gpt-old', model: 'gpt-old', displayName: 'Old', hidden: true, supportedReasoningEfforts: [] },
  { id: 'gpt-b', model: 'gpt-b', displayName: 'GPT-B', isDefault: false, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }] },
];
const ACCOUNT = { type: 'chatgpt', email: 'person@example.com', planType: 'plus' };
const CATALOG = { models: [{ slug: 'gpt-a', shell_type: 'unified_exec', apply_patch_tool_type: 'freeform', experimental_supported_tools: ['x'], multi_agent_version: 'v2', supports_search_tool: true, kept: 1 }] };
const CLEAN = { outer: ['exec', 'wait', 'request_user_input'], inner: ['clock__curr_time', 'list_mcp_resources', 'read_mcp_resource'] };

function fake(t: TestContext, more: Record<string, unknown> = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-background-codex-')));
  const bin = path.join(dir, 'codex.mjs');
  fs.writeFileSync(bin, FAKE);
  const behave = (v: Record<string, unknown>) => fs.writeFileSync(path.join(dir, 'behave.json'), JSON.stringify({ account: ACCOUNT, models: MODELS, catalog: CATALOG, config: {}, version: 'codex-cli 1.0.0', ...CLEAN, ...v }));
  behave(more);
  const calls = (kind: string): any[] => {
    const file = path.join(dir, 'calls.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((x) => JSON.parse(x)).filter((c) => c.kind === kind) : [];
  };
  const env = { ...process.env, AIC_CODEX_BIN: bin, AIC_CLAUDE_BIN: path.join(dir, 'no-claude.exe'), OPENAI_API_KEY: 'bad', CODEX_THREAD_ID: 'bad', ANTHROPIC_API_KEY: 'bad', CLAUDE_CONFIG_DIR: 'bad', AIC_HOME: 'bad', CODEX_HOME: path.join(dir, 'home'), KEPT: 'yes' };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return { dir, bin, env, behave, calls, runner: backgroundRunner({ layout: l, env }) };
}
const accountOf = (account: unknown) => readCodexAccount({ account }).account;
const job = (more: Partial<BackgroundStart> = {}): BackgroundStart => ({ id: randomUUID(), engine: 'codex', url: 'http://127.0.0.1:9/mcp', ticket: randomBytes(32).toString('hex'), prompt: '한 줄\nsecond "line"', model: null, effort: null, folder: null, account: accountOf(ACCOUNT), ...more });
const once = (runner: ReturnType<typeof backgroundRunner>, start: BackgroundStart) => new Promise<BackgroundEnd>((r) => runner.start(start, r));
const DONE = { cause: null, note: '' };

test('Codex의 웹 설정이나 역할 목록이 달라지면 도구를 다시 확인한다. 웹 전체나 다른 AIC 도구는 허락하지 않는다', { timeout: 90_000 }, async (t) => {
  const f = fake(t);
  const policy = { kind: 'discussion' as const, webSearch: true, webFetch: true, files: false };
  assert.deepEqual(await once(f.runner, job()), DONE);
  const noWeb = await once(f.runner, job({ policy }));
  assert.equal(noWeb.cause, 'permission');
  assert.match(noWeb.note, /web search/);
  f.behave({ inner: ['web__run'] });
  assert.deepEqual(await once(f.runner, job({ policy })), DONE);
  assert.deepEqual(await once(f.runner, job({ policy: { ...policy, files: true }, folder: f.dir })), DONE);
  assert.equal(f.calls('check').length, 4);
  const [none, web, files] = f.calls('run');
  assert.ok(none.argv.includes('web_search="disabled"'));
  assert.ok(web.argv.includes('web_search="live"'));
  assert.ok(!web.argv.some((a: string) => a.includes('read_file')));
  assert.ok(files.argv.some((a: string) => a.includes('read_file')));
  assert.notEqual(files.cwd, f.dir);
  const tools = [{ name: 'web__run' }, { type: 'web_search' }, { name: 'web__post' }, { name: 'mcp__aic__save_file' }, { name: 'mcp__aic__read_file' }];
  for (const on of [true, false]) {
    const probe = new ToolCheck(on ? policy : undefined);
    probe.answer(JSON.stringify({ tools, input: [] }));
    assert.deepEqual(probe.left, [...(on ? [] : ['web__run', 'web_search']), 'web__post', 'mcp__aic__save_file', 'mcp__aic__read_file']);
  }
});

test('검사와 실행에 정한 인자를 주고, 표는 실행의 환경에만 있고, 좋은 검사는 모델과 강도마다 한 번만 한다', { timeout: 90_000 }, async (t) => {
  const f = fake(t);
  const [first, again, other] = [job({ model: 'gpt-b', effort: 'ultra', folder: f.dir }), job({ model: 'gpt-b', effort: 'ultra' }), job()];
  assert.deepEqual(await once(f.runner, first), DONE);
  assert.deepEqual(await once(f.runner, again), DONE);
  assert.deepEqual([f.calls('check').length, f.calls('openai').length], [1, 1]);
  assert.deepEqual(await once(f.runner, other), DONE);
  assert.equal(f.calls('check').length, 2, '모델이 다르면 다시 본다');

  const [run, , plain] = f.calls('run');
  const [check] = f.calls('check');
  const off = ['shell_tool', 'unified_exec', 'view_image', 'apps', 'hooks', 'plugins', 'multi_agent', 'multi_agent_v2', 'browser_use', 'browser_use_external', 'computer_use', 'image_generation', 'in_app_browser', 'goals', 'tool_suggest', 'skill_search', 'sleep_tool', 'remote_plugin', 'worktrees', 'shell_snapshot', 'daemon_auto_start', 'plugin_sharing', 'skill_mcp_dependency_install', 'workspace_dependencies'];
  const catalog = run.argv.find((a: string) => a.startsWith('model_catalog_json='));
  const q = JSON.stringify;
  const head = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', '-C', run.cwd, '-m', 'gpt-b'];
  const shared = [...off.map((x) => `features.${x}=false`), 'approval_policy="never"', 'web_search="disabled"', 'project_doc_max_bytes=0', 'skills.include_instructions=false'];
  const aic = `mcp_servers.aic={command=${q(process.execPath)},args=[${[...l.nodeArgs, 'bridge', '--run'].map((x) => q(x)).join(',')}],env_vars=["AIC_URL","AIC_KEY"],required=true,default_tools_approval_mode="approve",enabled_tools=[${RUN_TOOLS.map((x) => q(x)).join(',')}]}`;
  assert.deepEqual(run.argv, [...head, ...[...shared, catalog, 'model_reasoning_effort="ultra"', aic].flatMap((x) => ['-c', x]), '-']);
  const at = check.argv.indexOf('model_provider="aic_check"');
  assert.deepEqual(check.argv.slice(0, at - 1), run.argv.slice(0, -3), '검사는 aic 의 도구만 빼고 실행과 같다');
  assert.equal(check.argv.length, at + 4);
  // OpenAI 의 서버로도 본다. 사용자의 폴더가 아니라 가짜 로그인만 든 폴더를 주고, 어디로도 나가지 않게 두 주소를 모두 바꾼다
  const [openai] = f.calls('openai');
  const url = JSON.parse(openai.argv.find((a: string) => a.startsWith('chatgpt_base_url=')).slice('chatgpt_base_url='.length));
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.deepEqual(openai.argv.slice(at - 1), ['model_provider="openai"', `openai_base_url="${url}/v1"`, `chatgpt_base_url="${url}"`, 'cli_auth_credentials_store="file"', 'features.enable_request_compression=false'].flatMap((x) => ['-c', x]).concat('-'));
  assert.deepEqual(openai.argv.slice(0, at - 1), check.argv.slice(0, at - 1));
  assert.deepEqual([openai.login.auth_mode, openai.login.tokens.account_id], ['chatgpt', 'aic-check']);
  assert.notEqual(openai.env.CODEX_HOME, f.env.CODEX_HOME);
  assert.ok(!fs.existsSync(openai.env.CODEX_HOME));
  assert.equal(plain.argv[plain.argv.indexOf('-m') + 1], 'gpt-a', '고르지 않으면 기본 모델이다');
  assert.ok(!plain.argv.some((a: string) => a.startsWith('model_reasoning_effort')));

  assert.match(path.basename(run.cwd), /^aic-background-empty-/, '폴더를 주어도 읽지 않는다');
  assert.equal(run.prompt, first.prompt);
  assert.ok(!check.prompt.includes('second'));
  assert.deepEqual(run.catalog, { models: [{ slug: 'gpt-a', shell_type: 'disabled', apply_patch_tool_type: null, experimental_supported_tools: [], multi_agent_version: null, supports_search_tool: false, kept: 1 }] });
  assert.ok(!fs.existsSync(path.dirname(JSON.parse(catalog.slice(catalog.indexOf('=') + 1)))), '임시 폴더를 지운다');
  assert.deepEqual([run.env.AIC_URL, run.env.AIC_KEY], [first.url, first.ticket]);
  assert.ok(!JSON.stringify([run.argv, run.catalog]).includes(first.ticket));
  for (const c of ['look', 'version', 'models', 'openai', 'check', 'run'].flatMap((k) => f.calls(k))) {
    assert.ok(!Object.values(c.env).includes('bad'), '계정과 접속 구분자의 환경을 뺀다');
    assert.equal(c.env.KEPT, 'yes');
    if (c.kind !== 'openai') assert.equal(c.env.CODEX_HOME, f.env.CODEX_HOME);
    if (c.kind !== 'run') assert.equal(c.env.AIC_KEY, undefined);
  }
  assert.equal(f.calls('asked')[0].item.namespace, 'functions');
  // 프로그램이 바뀌면 다시 본다
  fs.appendFileSync(f.bin, '\n// new version\n');
  assert.deepEqual(await once(f.runner, job()), DONE);
  assert.equal(f.calls('check').length, 3);
  // 버전 관리 프로그램이 둔 파일은 그대로인데 Codex 만 바뀌기도 한다
  f.behave({ version: 'codex-cli 1.0.1' });
  assert.deepEqual(await once(f.runner, job()), DONE);
  assert.equal(f.calls('check').length, 4);
});

test('로그인을 두는 곳을 사용자가 정했으면 실행에도 그곳을 준다. 읽지 못하면 확인하지 못한 것이다', { timeout: 60_000 }, async (t) => {
  const f = fake(t, { config: { cli_auth_credentials_store: 'keyring' }, account: { type: 'apiKey' } });
  assert.deepEqual(await once(f.runner, job({ account: accountOf({ type: 'apiKey' }) })), DONE);
  const stores = (kind: string) => f.calls(kind)[0].argv.filter((a: string) => a.startsWith('cli_auth_credentials_store='));
  assert.deepEqual([stores('run'), stores('check'), stores('openai')], [['cli_auth_credentials_store="keyring"'], [], ['cli_auth_credentials_store="file"']]);
  assert.deepEqual(f.calls('openai')[0].login, { auth_mode: 'apikey', OPENAI_API_KEY: 'aic-check' }, '검사의 로그인도 API 키다');
  assert.ok(!('store' in (await f.runner.status('codex'))));
  f.behave({ config: null });
  assert.equal((await f.runner.status('codex', true)).why, 'unchecked');
});

test('도구의 검사: 끄지 못한 도구가 있거나 확인하지 못하면 실행하지 않고, 나쁜 결과는 기억하지 않는다', { timeout: 120_000 }, async (t) => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ outer: ['exec', 'wait', 'shell'] }, /could not turn off.*: shell$/],
    [{ inner: ['read_mcp_resource', 'exec_command'] }, /: exec_command$/],
    [{ inner: ['exec'] }, /: exec$/],
    [{ inner: ['message_user__request_user_input', 'message_user__run'] }, /: message_user__run$/],
    [{ tools: [{ type: 'namespace', name: 'message_user', tools: [{ name: 'request_user_input' }, { name: 'open' }] }] }, /: message_user\.open$/],
    [{ byLogin: ['image_gen__imagegen'] }, /: image_gen__imagegen$/],
    [{ byHome: ['mcp__plugin__run'] }, /: mcp__plugin__run$/],
    [{ version: null }, /could not read the version/],
    [{ outer: null, tools: [{ type: 'function', name: 'update_plan' }, { type: 'web_search' }, { type: 'namespace', name: 'agents', tools: [{ name: 'spawn' }] }] }, /: web_search, agents\.spawn$/],
    [{ inner: null }, /could not check which tools/],
    [{ outer: null }, /could not check which tools/],
    [{ tools: [{ what: 1 }] }, /could not check which tools/],
    [{ check: 'zip' }, /could not check which tools.*could not read the request/],
    [{ check: 'hang' }, /took too long/],
    [{ catalog: null }, /could not read the model list/],
    [{ catalog: { models: [] } }, /could not read the model list/],
  ];
  await Promise.all(
    cases.map(async ([behave, note]) => {
      const f = fake(t, behave);
      const end = await once(f.runner, job());
      assert.equal(end.cause, /could not turn off|could not check which tools/.test(end.note) ? 'permission' : 'other', JSON.stringify(behave));
      assert.match(end.note, note);
      assert.equal(f.calls('run').length, 0, JSON.stringify(behave));
    }),
  );
  const f = fake(t, { inner: ['view_image'] });
  assert.match((await once(f.runner, job())).note, /view_image/);
  assert.match((await once(f.runner, job())).note, /view_image/);
  assert.equal(f.calls('openai').length, 2);
  f.behave({});
  assert.deepEqual(await once(f.runner, job()), DONE);
  // Codex 0.180 은 사용자에게 묻는 도구를 message_user 로 묶는다
  f.behave({ inner: ['message_user__request_user_input', 'message_user__send_message_to_user_async'] });
  assert.deepEqual(await once(f.runner, job({ effort: 'high' })), DONE);
  f.behave({ outer: null, tools: [{ type: 'namespace', name: 'message_user', tools: [{ type: 'function', name: 'request_user_input' }] }] });
  assert.deepEqual(await once(f.runner, job({ effort: 'low' })), DONE);
  // exec 이 없는 모델은 한 번의 요청으로 안다
  f.behave({ outer: null, tools: [{ type: 'function', name: 'update_plan' }] });
  assert.deepEqual(await once(f.runner, job({ model: 'gpt-b' })), DONE);
});

test('로그인과 모델 보기: 쪽을 이어 읽고 숨긴 것을 빼고, 한쪽이 없어도 다른 쪽을 준다. 켜기 전에 다시 본다', { timeout: 90_000 }, async (t) => {
  const f = fake(t);
  const [claude, codex] = [await f.runner.status('claude'), await f.runner.status('codex')];
  assert.equal(claude.why, 'missing');
  assert.deepEqual(codex, {
    engine: 'codex', app: 'Codex', readsFiles: true, ready: true, why: null, pays: 'plan', account: accountOf(ACCOUNT),
    models: [{ id: 'gpt-a', name: 'GPT-A', efforts: ['low', 'high'], isDefault: true }, { id: 'gpt-b', name: 'GPT-B', efforts: ['ultra'] }],
  });
  assert.ok(!JSON.stringify(codex).includes('person'));
  await f.runner.status('codex');
  assert.equal(f.calls('look').length, 1);
  f.behave({ account: { type: 'apiKey' } });
  assert.equal((await f.runner.status('codex', true)).pays, 'key');
  assert.deepEqual(await once(f.runner, job()), { cause: 'account', note: 'The account of Codex changed after the discussion started' });
  f.behave({ account: null });
  assert.equal((await f.runner.status('codex', true)).why, 'signed_out');
  assert.deepEqual(await once(f.runner, job()), { cause: 'login', note: 'Codex is not signed in' });
  f.behave({ models: [] });
  assert.equal((await f.runner.status('codex', true)).why, 'unchecked');
  assert.equal((await once(backgroundRunner({ layout: l, env: { ...f.env, AIC_CODEX_BIN: path.join(f.dir, 'none.exe') } }), job())).cause, 'missing');
  f.behave({ look: 'hang' });
  assert.equal((await f.runner.status('codex', true)).why, 'unchecked');
  assert.equal(f.calls('models').length, 0, '로그인이 다르면 아무것도 실행하지 않는다');
});

test('실패의 글에서 까닭과 안쪽의 글을 꺼내고 표를 지우며, 검사 중에도 도는 중에도 멈출 수 있다', { timeout: 60_000 }, async (t) => {
  const f = fake(t, { mode: 'fail' });
  assert.deepEqual(await once(f.runner, job()), { cause: 'other', note: 'The model is gone ' });

  for (const [behave, kind] of [[{ check: 'hang' }, 'openai'], [{ mode: 'hang' }, 'run']] as const) {
    const g = fake(t, behave);
    const start = job();
    const end = once(g.runner, start);
    while (!g.calls(kind).length) await new Promise((r) => setTimeout(r, 50));
    g.runner.stop(start.id);
    assert.deepEqual(await end, DONE);
    const [{ pid }] = g.calls(kind);
    assert.throws(() => process.kill(pid, 0), '프로그램이 꺼졌다');
    if (kind === 'openai') assert.equal(g.calls('run').length, 0);
  }

  const end = (lines: unknown[], code = 1, error = '') => {
    const out = new CodexOutput();
    out.push(Buffer.from(lines.map((x) => JSON.stringify(x)).join('\n')));
    out.pushError(Buffer.from(error));
    return out.end(code);
  };
  const failed = (message: string) => end([{ type: 'turn.started' }, { type: 'turn.failed', error: { message } }]);
  assert.equal(failed("You've hit your usage limit. Upgrade to Pro or try again later.").cause, 'limit');
  assert.equal(failed('exceeded retry limit, last status: 429 Too Many Requests').cause, 'limit');
  assert.equal(failed('Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.').cause, 'login');
  assert.equal(failed('unexpected status 401 Unauthorized: x').cause, 'login');
  assert.deepEqual(failed(JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'x' model is not supported" } })), { cause: 'other', note: "The 'x' model is not supported" });
  assert.deepEqual(end([{ type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.completed' }], 0), DONE);
  const completed = (item: unknown) => end([{ type: 'item.completed', item }, { type: 'turn.completed' }], 0);
  const error = { message: 'Permission denied: private path' };
  assert.deepEqual(completed({ type: 'web_search', error }), { cause: 'permission', note: 'WebSearch, WebFetch' });
  assert.deepEqual(completed({ type: 'mcp_tool_call', server: 'aic', tool: 'read_file', error }), { cause: 'permission', note: 'mcp__aic__read_file' });
  assert.deepEqual(completed({ type: 'agent_message', text: 'permission denied', error }), DONE);
  assert.deepEqual(completed({ type: 'mcp_tool_call', server: 'aic', tool: 'read_file', result: error }), DONE);
  assert.equal(end([{ type: 'turn.completed' }, { type: 'turn.failed', error: { message: 'late' } }]).note, 'late');
  assert.equal(end([], 1, 'one\nError: aic failed to start\n').note, 'Error: aic failed to start');
  assert.equal(end([{ type: 'item.completed', item: { type: 'agent_message', text: 'usage limit' } }]).note, 'Codex ended with exit code 1', 'AI 의 글로 까닭을 정하지 않는다');
  assert.notEqual(end([], 0).cause, null, '끝났다는 말이 없으면 좋은 끝이 아니다');
});

test('TOML 의 글, 로그인과 모델의 답, 목록 고치기, 도구 모으기, 찾기의 작은 경우', (t) => {
  assert.equal(toml('C:\\a "b"\n\x7f한'), '"C:\\\\a \\"b\\"\\n\\u007f한"');
  assert.deepEqual(codexEnv({ Codex_Home: 'h', CODEX_API_KEY: '1', claude_config_dir: 'c', PATH: 'p' }, { AIC_KEY: 'k' }), { PATH: 'p', CODEX_HOME: 'h', AIC_KEY: 'k' });
  assert.equal(readCodexAccount({ account: { type: 'amazonBedrock' } }).pays, 'unknown');
  assert.notEqual(accountOf(ACCOUNT), accountOf({ ...ACCOUNT, email: 'other@example.com' }));
  assert.notEqual(accountOf(ACCOUNT), accountOf({ ...ACCOUNT, type: 'apiKey' }));
  assert.notEqual(accountOf(ACCOUNT), accountOf({ ...ACCOUNT, planType: 'business' }), '같은 이메일의 회사 구독');
  for (const v of [undefined, null, {}, { account: 'x' }]) assert.equal(readCodexAccount(v).why, 'unchecked');
  assert.deepEqual(readCodexModels({ data: [null, 1, {}, { id: 'only-id' }] }), [{ id: 'only-id', name: 'only-id', efforts: [] }]);
  for (const v of ['', '{}', '{"models":[1]}', '{"models":[]}']) assert.equal(cleanCatalog(v), null, v);

  const check = new ToolCheck();
  assert.equal(check.known, false, '요청이 오지 않았다');
  assert.equal((check.answer(JSON.stringify({ tools: [{ type: 'function', name: 'wait' }, { type: 'namespace', name: 'clock', tools: [{ name: 'sleep' }] }, { type: 'namespace', name: 'mcp__aic__', tools: [{ name: 'read_changes' }] }], input: [] })) as { type: string }).type, 'message');
  assert.deepEqual([check.known, check.left], [true, []]);
  check.answer(JSON.stringify({ tools: [{ name: 'clockwork' }, { name: 'mcp__other__read' }], input: [] }));
  assert.deepEqual(check.left, ['clockwork', 'mcp__other__read']);

  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-find-codex-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const js = path.join(dir, 'codex.js');
  fs.writeFileSync(js, '');
  assert.deepEqual(findCodex({ AIC_CODEX_BIN: js }), { command: process.execPath, args: [js] });
  assert.equal(findCodex({ AIC_CODEX_BIN: path.join(dir, 'none') }), null);
  assert.equal(findCodex({ AIC_CODEX_BIN: dir }), null);
  if (process.platform === 'win32') {
    assert.equal(findCodex({ AIC_CODEX_BIN: path.join(dir, 'codex.cmd') }), null);
    assert.equal(findCodex({ PATH: dir, LOCALAPPDATA: dir }), null);
  }
});

test('입력을 닫으면 끝나는 프로그램에는 끄는 명령을 부르지 않는다. 끝나지 않는 것만 끈다', { timeout: 30_000 }, async () => {
  const open = (code: string) => spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const kills: string[] = [];
  const ending = open('process.stdin.resume(); console.log(1)');
  const staying = open('setInterval(() => {}, 1000); console.log(1)');
  const ended = [ending, staying].map((c) => new Promise((r) => c.once('exit', r)));
  // 켜지는 시간은 재지 않는다
  await Promise.all([ending, staying].map((c) => new Promise((r) => c.stdout.once('data', r))));
  leaveOrKill(ending, { platform: 'win32', wait: 10_000, kill: () => void kills.push('ending') });
  leaveOrKill(staying, { platform: 'win32', wait: 100, kill: (c) => { kills.push('staying'); c.kill(); } });
  await Promise.all(ended);
  // 이미 끝난 것의 번호는 다른 프로세스의 것일 수 있다
  leaveOrKill(ending, { platform: 'win32', wait: 0, kill: () => void kills.push('again') });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(kills, ['staying']);
});

test('감독 프로세스가 끝을 알리지 않고 끝나면, 오류로 죽은 것은 그 줄을 싣고 밖에서 꺼진 것은 종료 코드만 말한다', { timeout: 60_000 }, async (t) => {
  const f = fake(t);
  const [crash, killed] = ['crash', 'killed'].map((name) => path.join(f.dir, `${name}.mjs`));
  fs.writeFileSync(crash, "process.once('message', (m) => { throw new TypeError('broken ' + m.job.start.ticket); });");
  fs.writeFileSync(killed, "process.once('message', () => process.kill(process.pid, 'SIGKILL'));");
  const [a, b] = [crash, killed].map((file) => backgroundRunner({ layout: { ...l, nodeArgs: [file] }, env: f.env }));
  assert.deepEqual(await once(a, job()), { cause: 'other', note: 'The background process of AIC ended unexpectedly (exit code 1, TypeError: broken )' });
  const end = await once(b, job());
  assert.match(end.note, /^The background process of AIC ended unexpectedly \(exit code \w+\)$/);
});
